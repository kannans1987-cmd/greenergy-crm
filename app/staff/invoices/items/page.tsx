'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { ArrowLeft, Loader2, Plus, Trash2, Upload } from 'lucide-react'
import Header from '@/components/staff/Header'
import { createClient } from '@/lib/supabase/client'
import { GST_RATES, type MasterItem } from '@/lib/invoice'
import { planImport, gstOf, numOf } from '@/lib/material-import'
import { readXlsx, type SheetText } from '@/lib/xlsx-lite'
import { useAutoRefresh } from '@/lib/auto-refresh'
import { useI18n } from '@/lib/i18n'

// Materials list for the invoice maker (item_invoice_v1.sql): picking an item on an invoice fills HSN, unit, rate and GST.
// Import: paste rows copied from Excel, or choose an .xlsx / CSV file. Columns are found by their headings
// (Item name, HSN/SAC, Unit, Rate excl. GST, GST %); other columns, blank rows and totals are ignored.
const INPUT = 'w-full border border-slate-200 rounded px-2 py-1 text-sm bg-white'
const EMPTY = { name: '', hsn: '', unit: 'Nos', rate: '', gst_pct: '18' }

export default function MaterialsPage() {
  const { t: tr } = useI18n()
  const supabase = createClient()
  const [rows, setRows] = useState<MasterItem[] | null>(null)
  const [err, setErr] = useState('')
  const [msg, setMsg] = useState('')
  const [add, setAdd] = useState(EMPTY)
  const [q, setQ] = useState('')
  const [paste, setPaste] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ ok: boolean; text: string; skipped: string[] } | null>(null)
  const [book, setBook] = useState<{ file: string; sheets: SheetText[]; pick: number } | null>(null)
  const plan = useMemo(() => (paste && paste.trim() ? planImport(paste) : null), [paste])

  const load = useCallback(async () => {
    const { data, error } = await supabase.from('invoice_items').select('*').order('name')
    if (error) setErr(/invoice_items|schema cache/i.test(error.message) ? 'The materials list needs the database update first (supabase/item_invoice_v1.sql, in RUN-IN-SUPABASE.sql).' : error.message)
    else setRows((data ?? []) as MasterItem[])
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useEffect(() => { load() }, [load])
  useAutoRefresh(load)

  const say = (t: string) => { setMsg(t); setTimeout(() => setMsg(''), 5000) }
  const clean = (x: { name: string; hsn: string; unit: string; rate: string; gst_pct: string }) => ({
    name: x.name.trim(), hsn: x.hsn.replace(/\s/g, '') || null, unit: x.unit.trim() || 'Nos',
    rate: x.rate.trim() === '' ? null : numOf(x.rate), gst_pct: gstOf(x.gst_pct),
  })

  async function addOne() {
    const r = clean(add)
    if (!r.name) return say(tr('Enter the item name.'))
    const { data, error } = await supabase.from('invoice_items').insert(r).select().single()
    if (error) return say('❌ ' + (/duplicate|unique/i.test(error.message) ? `"${r.name}" is already in the list.` : error.message))
    setRows(p => [...(p ?? []), data as MasterItem].sort((a, b) => a.name.localeCompare(b.name))); setAdd(EMPTY); say(tr('✅ Added'))
  }
  async function saveField(it: MasterItem, patch: Partial<MasterItem>) {
    const { error } = await supabase.from('invoice_items').update(patch).eq('id', it.id)
    if (error) { say('❌ ' + error.message); load(); return }
    setRows(p => (p ?? []).map(x => x.id === it.id ? { ...x, ...patch } : x))
  }
  async function remove(it: MasterItem) {
    if (!window.confirm(tr('Remove "{name}" from the materials list? Invoices already issued keep it.', { name: String(it.name) }))) return
    const { error } = await supabase.from('invoice_items').delete().eq('id', it.id)
    if (error) return say('❌ ' + error.message)
    setRows(p => (p ?? []).filter(x => x.id !== it.id))
  }

  // Choosing a file: .xlsx is read here (the sheet with the most items is picked), CSV / text is read as is
  async function chooseFile(f: File) {
    setResult(null); setBook(null)
    if (/\.xls$/i.test(f.name)) return setResult({ ok: false, skipped: [], text: `"${f.name}" is an old Excel 97-2003 file. Open it in Excel, choose File → Save As → Excel Workbook (.xlsx) or CSV, and choose that file.` })
    if (/\.(xlsx|xlsm)$/i.test(f.name)) {
      try {
        const sheets = (await readXlsx(await f.arrayBuffer())).filter(x => x.text.trim())
        if (!sheets.length) return setResult({ ok: false, skipped: [], text: 'That workbook has no filled sheets.' })
        const score = (x: SheetText) => planImport(x.text).items.length + (/material|item|rate/i.test(x.name) ? 0.5 : 0)
        const pick = sheets.reduce((best, x, k) => score(x) > score(sheets[best]) ? k : best, 0)
        setBook({ file: f.name, sheets, pick }); setPaste(sheets[pick].text)
      } catch { setResult({ ok: false, skipped: [], text: `Could not read "${f.name}". Open it in Excel and save it again as .xlsx or CSV, or copy the rows and paste them in the box.` }) }
      return
    }
    setPaste(await f.text())
  }

  // Import: existing names are updated, new names added; rows with a problem are listed and left out
  async function importNow() {
    if (!plan) return
    if (!plan.items.length) return setResult({ ok: false, skipped: plan.bad, text: 'No items found. The sheet needs a heading row with Item name and HSN/SAC (or GST %) columns, or the columns in this order: Item name, HSN/SAC, Unit, Rate excl. GST, GST %.' })
    setBusy(true); setResult(null)
    const have = new Map((rows ?? []).map(x => [x.name.trim().toLowerCase(), x]))
    const fresh = plan.items.filter(r => !have.has(r.name.toLowerCase()))
    const upd = plan.items.filter(r => have.has(r.name.toLowerCase()))
    let fail = ''
    for (let k = 0; k < fresh.length && !fail; k += 200) {
      const { error } = await supabase.from('invoice_items').insert(fresh.slice(k, k + 200)); if (error) fail = error.message
    }
    for (const r of upd) { if (fail) break; const { error } = await supabase.from('invoice_items').update(r).eq('id', have.get(r.name.toLowerCase())!.id); if (error) fail = error.message }
    setBusy(false); load()
    if (fail) return setResult({ ok: false, skipped: plan.bad, text: '❌ Not saved: ' + fail })
    setPaste(null); setBook(null)
    setResult({ ok: true, skipped: plan.bad, text: `✅ ${fresh.length} added, ${upd.length} updated.` })
  }

  if (err) return <div className="p-10 text-center text-slate-500">{err} <Link href="/staff/invoices" className="text-green-700 underline">{tr('Back')}</Link></div>
  const shown = (rows ?? []).filter(x => !q.trim() || x.name.toLowerCase().includes(q.trim().toLowerCase()) || (x.hsn ?? '').includes(q.trim()))

  return (
    <div className="flex flex-col min-h-screen bg-slate-50">
      <Header title="Materials list" subtitle="Items for invoices: picking one fills HSN, unit, rate and GST" />
      <div className="flex-1 p-4 sm:p-6 max-w-5xl mx-auto w-full space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <Link href="/staff/invoices" className="px-3 py-2 bg-white border border-slate-200 rounded-lg text-sm flex items-center gap-1"><ArrowLeft size={14} /> {tr('Invoices')}</Link>
          <Link href="/staff/invoices/new" className="px-3 py-2 bg-white border border-slate-200 rounded-lg text-sm">{tr('New invoice')}</Link>
          <input value={q} onChange={e => setQ(e.target.value)} placeholder={tr('Search name or HSN')} className="ml-auto border border-slate-200 rounded-lg px-3 py-2 text-sm w-56" />
          <button onClick={() => { setPaste(''); setBook(null); setResult(null) }} className="px-4 py-2 bg-green-600 text-white rounded-lg text-sm font-semibold flex items-center gap-1.5"><Upload size={14} /> {tr('Import from Excel')}</button>
        </div>
        {msg && <p className="text-sm bg-slate-800 text-white rounded-lg px-3 py-2">{msg}</p>}
        {result && (
          <div className={`text-sm rounded-lg px-3 py-2 border ${result.ok ? 'bg-green-50 border-green-200 text-green-900' : 'bg-amber-50 border-amber-200 text-amber-900'}`}>
            <div className="flex items-start gap-2"><p className="flex-1">{result.text}</p><button onClick={() => setResult(null)} className="text-xs underline">{tr('Close')}</button></div>
            {result.skipped.length > 0 && <>
              <p className="mt-1 font-semibold text-xs">{tr('Skipped')} {result.skipped.length} {tr('row')}{result.skipped.length > 1 ? 's' : ''}{tr('; fix them in the sheet and import again (or add them below):')}</p>
              <ul className="text-xs list-disc pl-5 max-h-40 overflow-auto">{result.skipped.map((t, k) => <li key={k}>{t}</li>)}</ul></>}
          </div>)}

        {paste !== null && (
          <div className="bg-white rounded-xl border border-green-200 shadow-sm p-4 space-y-2 text-sm">
            <p className="font-semibold">{tr('Import from Excel')}</p>
            <p className="text-xs text-slate-600"><b>{tr('Choose your Excel file')}</b> {tr('(.xlsx or .csv), or copy the rows in Excel (')}<b>{tr('Ctrl+C')}</b>{tr(') and paste them in the box (')}<b>{tr('Ctrl+V')}</b>{tr('). Keep the heading row: the columns are found by their headings')} <b>{tr('Item Name, HSN/SAC, Unit, Rate excl. GST, GST %')}</b>{tr('; other columns (Si.no, Qty, Amount…), blank rows and totals are ignored. An item already in the list is updated.')}</p>
            <textarea rows={8} value={paste} onChange={e => setPaste(e.target.value)} className={`${INPUT} font-mono text-xs`} placeholder={tr('Growatt 3.3 kW On-Grid Inverter\t85044090\tNos\t17500\t5%')} aria-label={tr('Rows copied from Excel')} />
            <div className="flex flex-wrap items-center gap-2">
              <label className="px-3 py-1.5 border border-green-300 bg-green-50 text-green-800 rounded-lg text-xs font-semibold cursor-pointer">{tr('Choose Excel / CSV file')}
                <input type="file" accept=".xlsx,.xlsm,.xls,.csv,.txt,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className="hidden" onChange={async e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) await chooseFile(f) }} /></label>
              {book && book.sheets.length > 1 && (
                <select value={book.pick} onChange={e => { const k = Number(e.target.value); setBook({ ...book, pick: k }); setPaste(book.sheets[k].text) }} className="border border-slate-200 rounded px-2 py-1 text-xs" aria-label={tr('Sheet')}>
                  {book.sheets.map((x, k) => <option key={k} value={k}>{tr('Sheet:')} {x.name}</option>)}</select>)}
              {plan && <span className={`text-xs ${plan.items.length ? 'text-green-700' : 'text-amber-700'}`}>{plan.items.length} {tr('item')}{plan.items.length === 1 ? '' : 's'} {tr('found')}{plan.bad.length ? tr(', {length} with a problem', { length: String(plan.bad.length) }) : ''}</span>}
              <button onClick={() => setPaste(null)} className="ml-auto px-3 py-1.5 text-xs text-slate-500">{tr('Close')}</button>
              <button onClick={importNow} disabled={busy || !plan} className="px-4 py-2 bg-green-600 text-white rounded-lg text-sm font-semibold disabled:opacity-50">{busy && <Loader2 size={13} className="inline animate-spin mr-1" />}{tr('Import')}{plan && plan.items.length ? tr(' {length} items', { length: String(plan.items.length) }) : ''}</button>
            </div>
            {plan && plan.items.length > 0 && (
              <div className="max-h-56 overflow-auto border border-slate-100 rounded">
                <table className="w-full text-xs"><thead className="bg-slate-50 text-slate-500 sticky top-0"><tr>
                  <th className="text-left px-2 py-1">{tr('Item name')}</th><th className="text-left px-2 py-1">{tr('HSN/SAC')}</th><th className="text-left px-2 py-1">{tr('Unit')}</th><th className="text-right px-2 py-1">{tr('Rate excl. GST')}</th><th className="text-right px-2 py-1">{tr('GST %')}</th></tr></thead>
                  <tbody>{plan.items.map((r, k) => <tr key={k} className="border-t border-slate-100">
                    <td className="px-2 py-1">{r.name}{(rows ?? []).some(x => x.name.trim().toLowerCase() === r.name.toLowerCase()) && <span className="ml-1 text-[10px] text-blue-600">{tr('(update)')}</span>}</td>
                    <td className="px-2 py-1 font-mono">{r.hsn ?? ''}</td><td className="px-2 py-1">{r.unit}</td>
                    <td className="px-2 py-1 text-right">{r.rate ?? ''}</td><td className="px-2 py-1 text-right">{r.gst_pct}%</td></tr>)}</tbody></table>
              </div>)}
            {plan && plan.bad.length > 0 && <ul className="text-xs text-amber-800 list-disc pl-5 max-h-24 overflow-auto">{plan.bad.map((t, k) => <li key={k}>{tr('Will skip:')} {t}</li>)}</ul>}
          </div>)}

        <div className="bg-white rounded-xl border border-slate-100 shadow-sm overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-xs text-slate-500"><tr>
              <th className="text-left px-3 py-2">{tr('Item name')}</th><th className="text-left px-3 py-2 w-32">{tr('HSN/SAC')}</th><th className="text-left px-3 py-2 w-24">{tr('Unit')}</th>
              <th className="text-left px-3 py-2 w-32">{tr('Rate ₹ (excl. GST)')}</th><th className="text-left px-3 py-2 w-24">{tr('GST %')}</th><th className="w-10" /></tr></thead>
            <tbody>
              <tr className="bg-green-50/40 border-b border-slate-100">
                <td className="px-2 py-1.5"><input className={INPUT} value={add.name} onChange={e => setAdd({ ...add, name: e.target.value })} placeholder={tr('New item name')} aria-label={tr('New item name')} /></td>
                <td className="px-2"><input className={`${INPUT} font-mono`} value={add.hsn} onChange={e => setAdd({ ...add, hsn: e.target.value })} placeholder="85044090" aria-label={tr('HSN')} /></td>
                <td className="px-2"><input className={INPUT} value={add.unit} onChange={e => setAdd({ ...add, unit: e.target.value })} aria-label={tr('Unit')} /></td>
                <td className="px-2"><input className={INPUT} inputMode="decimal" value={add.rate} onChange={e => setAdd({ ...add, rate: e.target.value })} aria-label={tr('Rate')} /></td>
                <td className="px-2"><select className={INPUT} value={add.gst_pct} onChange={e => setAdd({ ...add, gst_pct: e.target.value })} aria-label={tr('GST')}>{GST_RATES.map(r => <option key={r} value={r}>{r}%</option>)}</select></td>
                <td className="px-2"><button onClick={addOne} aria-label={tr('Add item')} className="p-1.5 rounded bg-green-600 text-white"><Plus size={14} /></button></td>
              </tr>
              {!rows ? <tr><td colSpan={6} className="py-8 text-center"><Loader2 className="inline animate-spin text-green-600" /></td></tr>
                : shown.length === 0 ? <tr><td colSpan={6} className="py-8 text-center text-slate-400">{tr(rows.length ? 'No item matches.' : 'No items yet. Add one above or import from Excel.')}</td></tr>
                : shown.map(it => (
                <tr key={it.id} className="border-t border-slate-50">
                  <td className="px-2 py-1"><input className={INPUT} defaultValue={it.name} onBlur={e => e.target.value.trim() && e.target.value.trim() !== it.name && saveField(it, { name: e.target.value.trim() })} aria-label={tr('Item name')} /></td>
                  <td className="px-2"><input className={`${INPUT} font-mono`} defaultValue={it.hsn ?? ''} onBlur={e => e.target.value.trim() !== (it.hsn ?? '') && saveField(it, { hsn: e.target.value.trim() || null })} aria-label={tr('HSN')} /></td>
                  <td className="px-2"><input className={INPUT} defaultValue={it.unit} onBlur={e => e.target.value.trim() !== it.unit && saveField(it, { unit: e.target.value.trim() || 'Nos' })} aria-label={tr('Unit')} /></td>
                  <td className="px-2"><input className={INPUT} inputMode="decimal" defaultValue={it.rate ?? ''} onBlur={e => { const v = e.target.value.trim() === '' ? null : numOf(e.target.value); if (v !== it.rate) saveField(it, { rate: v }) }} aria-label={tr('Rate')} /></td>
                  <td className="px-2"><select className={INPUT} defaultValue={String(Number(it.gst_pct))} onChange={e => saveField(it, { gst_pct: Number(e.target.value) })} aria-label={tr('GST')}>
                    {Array.from(new Set([...GST_RATES, Number(it.gst_pct)])).map(r => <option key={r} value={r}>{r}%</option>)}</select></td>
                  <td className="px-2"><button onClick={() => remove(it)} aria-label={tr('Remove {name}', { name: String(it.name) })} className="p-1.5 text-slate-300 hover:text-red-600"><Trash2 size={14} /></button></td>
                </tr>))}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-slate-400">{rows?.length ?? 0} {tr('items. Changes save when you leave a box. Rates are excl. GST. Check HSN and GST % with your CA.')}</p>
      </div>
    </div>
  )
}
