'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { ArrowLeft, Loader2, Plus, Trash2, Upload } from 'lucide-react'
import Header from '@/components/staff/Header'
import { createClient } from '@/lib/supabase/client'
import { GST_RATES, GST_RATE_OK, type MasterItem } from '@/lib/invoice'

// Materials list for the invoice maker (item_invoice_v1.sql): picking an item on an invoice fills HSN, unit, rate and GST.
// Import: paste rows copied from Excel (Item name | HSN/SAC | Unit | Rate | GST %), or choose a CSV file.
const INPUT = 'w-full border border-slate-200 rounded px-2 py-1 text-sm bg-white'
const EMPTY = { name: '', hsn: '', unit: 'Nos', rate: '', gst_pct: '18' }

// "5%", "0.05", "18" → 5 / 5 / 18
const gstOf = (v: string) => { const n = Number(String(v).replace(/[%\s]/g, '')); return n > 0 && n < 1 ? Math.round(n * 1000) / 10 : n }
const numOf = (v: string) => Number(String(v).replace(/[₹,\s]/g, ''))

// One row of text → cells (tab from Excel, else CSV with quotes)
function cells(line: string): string[] {
  if (line.includes('\t')) return line.split('\t').map(x => x.trim())
  const out: string[] = []; let cur = '', q = false
  for (let k = 0; k < line.length; k++) {
    const ch = line[k]
    if (q) { if (ch === '"' && line[k + 1] === '"') { cur += '"'; k++ } else if (ch === '"') q = false; else cur += ch }
    else if (ch === '"') q = true; else if (ch === ',') { out.push(cur.trim()); cur = '' } else cur += ch
  }
  out.push(cur.trim()); return out
}

export default function MaterialsPage() {
  const supabase = createClient()
  const [rows, setRows] = useState<MasterItem[] | null>(null)
  const [err, setErr] = useState('')
  const [msg, setMsg] = useState('')
  const [add, setAdd] = useState(EMPTY)
  const [q, setQ] = useState('')
  const [paste, setPaste] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    const { data, error } = await supabase.from('invoice_items').select('*').order('name')
    if (error) setErr(/invoice_items|schema cache/i.test(error.message) ? 'The materials list needs the database update first (supabase/item_invoice_v1.sql, in RUN-IN-SUPABASE.sql).' : error.message)
    else setRows((data ?? []) as MasterItem[])
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useEffect(() => { load() }, [load])

  const say = (t: string) => { setMsg(t); setTimeout(() => setMsg(''), 5000) }
  const clean = (x: { name: string; hsn: string; unit: string; rate: string; gst_pct: string }) => ({
    name: x.name.trim(), hsn: x.hsn.replace(/\s/g, '') || null, unit: x.unit.trim() || 'Nos',
    rate: x.rate.trim() === '' ? null : numOf(x.rate), gst_pct: gstOf(x.gst_pct),
  })

  async function addOne() {
    const r = clean(add)
    if (!r.name) return say('Enter the item name.')
    const { data, error } = await supabase.from('invoice_items').insert(r).select().single()
    if (error) return say('❌ ' + (/duplicate|unique/i.test(error.message) ? `"${r.name}" is already in the list.` : error.message))
    setRows(p => [...(p ?? []), data as MasterItem].sort((a, b) => a.name.localeCompare(b.name))); setAdd(EMPTY); say('✅ Added')
  }
  async function saveField(it: MasterItem, patch: Partial<MasterItem>) {
    const { error } = await supabase.from('invoice_items').update(patch).eq('id', it.id)
    if (error) { say('❌ ' + error.message); load(); return }
    setRows(p => (p ?? []).map(x => x.id === it.id ? { ...x, ...patch } : x))
  }
  async function remove(it: MasterItem) {
    if (!window.confirm(`Remove "${it.name}" from the materials list? Invoices already issued keep it.`)) return
    const { error } = await supabase.from('invoice_items').delete().eq('id', it.id)
    if (error) return say('❌ ' + error.message)
    setRows(p => (p ?? []).filter(x => x.id !== it.id))
  }

  // Import: header row is skipped if it has no number in the rate column; existing names are updated
  async function importText(text: string) {
    const lines = text.split(/\r?\n/).map(l => l.replace(/^﻿/, '')).filter(l => l.trim())
    const parsed = lines.map(cells).filter(c => c[0])
    const data = parsed.filter((c, k) => !(k === 0 && /name|item|description/i.test(c[0]) && isNaN(numOf(c[3] ?? ''))))
    if (!data.length) return say('Nothing to import. Copy the rows from Excel: Item name, HSN/SAC, Unit, Rate, GST %.')
    const bad: string[] = []
    const good = data.map(c => ({ name: c[0].trim(), hsn: (c[1] ?? '').replace(/\s|\.0+$/g, '') || null, unit: (c[2] ?? '').trim() || 'Nos',
        rate: (c[3] ?? '').trim() === '' ? null : numOf(c[3]), gst_pct: (c[4] ?? '').trim() === '' ? 18 : gstOf(c[4]) }))
      .filter(r => {
        const why = r.hsn && !/^\d{4,8}$/.test(r.hsn) ? 'HSN' : r.rate !== null && (isNaN(r.rate) || r.rate < 0) ? 'rate' : !GST_RATE_OK.includes(r.gst_pct) ? 'GST %' : ''
        if (why) bad.push(`${r.name} (${why})`); return !why
      })
    setBusy(true)
    const have = new Map((rows ?? []).map(x => [x.name.trim().toLowerCase(), x]))
    const seen = new Set<string>()
    const fresh = good.filter(r => { const k = r.name.toLowerCase(); if (have.has(k) || seen.has(k)) return false; seen.add(k); return true })
    const upd = good.filter(r => have.has(r.name.toLowerCase()))
    let fail = ''
    if (fresh.length) { const { error } = await supabase.from('invoice_items').insert(fresh); if (error) fail = error.message }
    for (const r of upd) { const { error } = await supabase.from('invoice_items').update(r).eq('id', have.get(r.name.toLowerCase())!.id); if (error) fail = error.message }
    setBusy(false); setPaste(null); load()
    say(fail ? '❌ ' + fail : `✅ ${fresh.length} added, ${upd.length} updated${bad.length ? `. Skipped (check): ${bad.slice(0, 6).join(', ')}${bad.length > 6 ? '…' : ''}` : ''}`)
  }

  if (err) return <div className="p-10 text-center text-slate-500">{err} <Link href="/staff/invoices" className="text-green-700 underline">Back</Link></div>
  const shown = (rows ?? []).filter(x => !q.trim() || x.name.toLowerCase().includes(q.trim().toLowerCase()) || (x.hsn ?? '').includes(q.trim()))

  return (
    <div className="flex flex-col min-h-screen bg-slate-50">
      <Header title="Materials list" subtitle="Items for invoices: picking one fills HSN, unit, rate and GST" />
      <div className="flex-1 p-4 sm:p-6 max-w-5xl mx-auto w-full space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <Link href="/staff/invoices" className="px-3 py-2 bg-white border border-slate-200 rounded-lg text-sm flex items-center gap-1"><ArrowLeft size={14} /> Invoices</Link>
          <Link href="/staff/invoices/new" className="px-3 py-2 bg-white border border-slate-200 rounded-lg text-sm">New invoice</Link>
          <input value={q} onChange={e => setQ(e.target.value)} placeholder="Search name or HSN" className="ml-auto border border-slate-200 rounded-lg px-3 py-2 text-sm w-56" />
          <button onClick={() => setPaste('')} className="px-4 py-2 bg-green-600 text-white rounded-lg text-sm font-semibold flex items-center gap-1.5"><Upload size={14} /> Import from Excel</button>
        </div>
        {msg && <p className="text-sm bg-slate-800 text-white rounded-lg px-3 py-2">{msg}</p>}

        {paste !== null && (
          <div className="bg-white rounded-xl border border-green-200 shadow-sm p-4 space-y-2 text-sm">
            <p className="font-semibold">Import from Excel</p>
            <p className="text-xs text-slate-600">In Excel, open the <b>Materials</b> sheet, select the rows (columns: <b>Item name, HSN/SAC, Unit, Rate excl. GST, GST %</b>), press <b>Ctrl+C</b>, then click in the box below and press <b>Ctrl+V</b>. Or choose the sheet saved as a CSV file. A header row is skipped; an item already in the list is updated.</p>
            <textarea rows={8} value={paste} onChange={e => setPaste(e.target.value)} className={`${INPUT} font-mono text-xs`} placeholder={'Growatt 3.3 kW On-Grid Inverter\t85044090\tNos\t17500\t5%'} aria-label="Rows copied from Excel" />
            <div className="flex flex-wrap items-center gap-2">
              <label className="px-3 py-1.5 border border-slate-200 rounded-lg text-xs cursor-pointer">Choose a CSV file
                <input type="file" accept=".csv,text/csv" className="hidden" onChange={async e => { const f = e.target.files?.[0]; if (f) setPaste(await f.text()); e.target.value = '' }} /></label>
              <span className="text-xs text-slate-400">{paste.trim() ? `${paste.split(/\r?\n/).filter(l => l.trim()).length} rows` : ''}</span>
              <button onClick={() => setPaste(null)} className="ml-auto px-3 py-1.5 text-xs text-slate-500">Close</button>
              <button onClick={() => importText(paste)} disabled={busy || !paste.trim()} className="px-4 py-2 bg-green-600 text-white rounded-lg text-sm font-semibold disabled:opacity-50">{busy && <Loader2 size={13} className="inline animate-spin mr-1" />}Import</button>
            </div>
          </div>)}

        <div className="bg-white rounded-xl border border-slate-100 shadow-sm overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-xs text-slate-500"><tr>
              <th className="text-left px-3 py-2">Item name</th><th className="text-left px-3 py-2 w-32">HSN/SAC</th><th className="text-left px-3 py-2 w-24">Unit</th>
              <th className="text-left px-3 py-2 w-32">Rate ₹ (excl. GST)</th><th className="text-left px-3 py-2 w-24">GST %</th><th className="w-10" /></tr></thead>
            <tbody>
              <tr className="bg-green-50/40 border-b border-slate-100">
                <td className="px-2 py-1.5"><input className={INPUT} value={add.name} onChange={e => setAdd({ ...add, name: e.target.value })} placeholder="New item name" aria-label="New item name" /></td>
                <td className="px-2"><input className={`${INPUT} font-mono`} value={add.hsn} onChange={e => setAdd({ ...add, hsn: e.target.value })} placeholder="85044090" aria-label="HSN" /></td>
                <td className="px-2"><input className={INPUT} value={add.unit} onChange={e => setAdd({ ...add, unit: e.target.value })} aria-label="Unit" /></td>
                <td className="px-2"><input className={INPUT} inputMode="decimal" value={add.rate} onChange={e => setAdd({ ...add, rate: e.target.value })} aria-label="Rate" /></td>
                <td className="px-2"><select className={INPUT} value={add.gst_pct} onChange={e => setAdd({ ...add, gst_pct: e.target.value })} aria-label="GST">{GST_RATES.map(r => <option key={r} value={r}>{r}%</option>)}</select></td>
                <td className="px-2"><button onClick={addOne} aria-label="Add item" className="p-1.5 rounded bg-green-600 text-white"><Plus size={14} /></button></td>
              </tr>
              {!rows ? <tr><td colSpan={6} className="py-8 text-center"><Loader2 className="inline animate-spin text-green-600" /></td></tr>
                : shown.length === 0 ? <tr><td colSpan={6} className="py-8 text-center text-slate-400">{rows.length ? 'No item matches.' : 'No items yet. Add one above or import from Excel.'}</td></tr>
                : shown.map(it => (
                <tr key={it.id} className="border-t border-slate-50">
                  <td className="px-2 py-1"><input className={INPUT} defaultValue={it.name} onBlur={e => e.target.value.trim() && e.target.value.trim() !== it.name && saveField(it, { name: e.target.value.trim() })} aria-label="Item name" /></td>
                  <td className="px-2"><input className={`${INPUT} font-mono`} defaultValue={it.hsn ?? ''} onBlur={e => e.target.value.trim() !== (it.hsn ?? '') && saveField(it, { hsn: e.target.value.trim() || null })} aria-label="HSN" /></td>
                  <td className="px-2"><input className={INPUT} defaultValue={it.unit} onBlur={e => e.target.value.trim() !== it.unit && saveField(it, { unit: e.target.value.trim() || 'Nos' })} aria-label="Unit" /></td>
                  <td className="px-2"><input className={INPUT} inputMode="decimal" defaultValue={it.rate ?? ''} onBlur={e => { const v = e.target.value.trim() === '' ? null : numOf(e.target.value); if (v !== it.rate) saveField(it, { rate: v }) }} aria-label="Rate" /></td>
                  <td className="px-2"><select className={INPUT} defaultValue={String(Number(it.gst_pct))} onChange={e => saveField(it, { gst_pct: Number(e.target.value) })} aria-label="GST">
                    {Array.from(new Set([...GST_RATES, Number(it.gst_pct)])).map(r => <option key={r} value={r}>{r}%</option>)}</select></td>
                  <td className="px-2"><button onClick={() => remove(it)} aria-label={`Remove ${it.name}`} className="p-1.5 text-slate-300 hover:text-red-600"><Trash2 size={14} /></button></td>
                </tr>))}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-slate-400">{rows?.length ?? 0} items. Changes save when you leave a box. Rates are excl. GST. Check HSN and GST % with your CA.</p>
      </div>
    </div>
  )
}
