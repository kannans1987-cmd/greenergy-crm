'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { Loader2, Printer, ArrowLeft, Pencil, Plus, Trash2 } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { SYSTEM_TYPES, bomFromLineItems, systemTypeOf, hsnGuess, type BomLine, type ProjectInvoice } from '@/lib/invoice'
import InvoiceSheet from '@/components/staff/InvoiceSheet'
import { useAutoRefresh } from '@/lib/auto-refresh'

// The company's tax invoice layout (print → "Save as PDF"). Amounts come from the database as issued;
// print details (ship to, mode of payment, bill of materials …) can be filled in here (project_invoice_format_v1.sql).
const INPUT = 'border border-slate-200 rounded px-2 py-1 text-sm w-full bg-white'
type Details = { system_type: string; ship_name: string; ship_address: string; payment_mode: string; buyer_order_no: string; dispatched_through: string; bom: BomLine[] }

export default function InvoicePage({ params }: { params: { id: string } }) {
  const supabase = createClient()
  const [i, setI] = useState<ProjectInvoice | null>(null)
  const [cfg, setCfg] = useState<Record<string, string>>({})
  const [err, setErr] = useState('')
  const [edit, setEdit] = useState<Details | null>(null)
  const [saving, setSaving] = useState(false)
  const [msg, setMsg] = useState('')
  const [quotationId, setQuotationId] = useState<string | null>(null)
  const [copy, setCopy] = useState('ORIGINAL FOR RECIPIENT')

  const load = useCallback(async () => {
    const [{ data, error }, { data: s }] = await Promise.all([
      supabase.from('project_invoices').select('*').eq('id', params.id).maybeSingle(),
      supabase.from('business_settings').select('data').eq('key', 'invoice').maybeSingle(),
    ])
    if (error || !data) setErr('Invoice not found, or you do not have access.')
    setI(data as ProjectInvoice | null); setCfg((s?.data ?? {}) as Record<string, string>)
    if (data?.project_id) {
      const { data: p } = await supabase.from('projects').select('quotation_id').eq('id', data.project_id).maybeSingle()
      setQuotationId(p?.quotation_id ?? null)
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.id])
  useEffect(() => { load() }, [load])
  useAutoRefresh(load)

  if (err) return <div className="p-10 text-center text-slate-500">{err} <Link href="/staff/invoices" className="text-green-700 underline">Back</Link></div>
  if (!i) return <div className="flex items-center justify-center h-screen"><Loader2 className="animate-spin text-green-600" /></div>

  const co = i.seller ?? {}
  const sys = i.system_type || 'On-Grid'
  const bom = i.bom ?? []
  const startEdit = () => setEdit({ system_type: sys, ship_name: i.ship_name ?? '', ship_address: i.ship_address ?? '', payment_mode: i.payment_mode ?? cfg.payment_mode ?? 'NEFT/RTGS',
    buyer_order_no: i.buyer_order_no ?? '', dispatched_through: i.dispatched_through ?? '', bom: bom.map(b => ({ ...b })) })
  async function fillFromQuotation() {
    if (!quotationId || !edit) return
    const [{ data: li }, { data: q }] = await Promise.all([
      supabase.from('quotation_line_items').select('description, quantity, unit, is_included, is_optional, category').eq('quotation_id', quotationId).order('sort_order'),
      supabase.from('quotation_requests').select('system_type').eq('id', quotationId).maybeSingle(),
    ])
    const rows = bomFromLineItems((li ?? []) as Parameters<typeof bomFromLineItems>[0])
    setEdit({ ...edit, bom: rows.length ? rows : edit.bom, system_type: q?.system_type ? systemTypeOf(q.system_type) : edit.system_type })
    setMsg(rows.length ? `${rows.length} items taken from the quotation. Check the HSN codes and quantities, then Save.` : 'The quotation has no item list.')
  }
  async function save() {
    if (!edit) return
    setSaving(true); setMsg('')
    const { error } = await supabase.rpc('update_invoice_details', { p_id: i!.id, p_d: edit })
    setSaving(false)
    if (error) return setMsg(/update_invoice_details|schema cache/i.test(error.message) ? 'The database needs the invoice format update first (supabase/project_invoice_format_v1.sql).' : error.message)
    setEdit(null); setMsg('Saved'); load()
  }
  const setRow = (n: number, k: keyof BomLine, v: string) => edit && setEdit({ ...edit, bom: edit.bom.map((b, j) => j === n ? { ...b, [k]: v } : b) })


  return (
    <div className="min-h-screen bg-slate-100 print:bg-white py-6 print:py-0">
      <style>{'@page { size: A4; margin: 8mm } @media print { body { -webkit-print-color-adjust: exact; print-color-adjust: exact } }'}</style>
      <div className="max-w-[210mm] mx-auto mb-3 flex flex-wrap gap-2 print:hidden px-2">
        <Link href="/staff/invoices" className="px-3 py-2 bg-white rounded-lg text-sm flex items-center gap-1"><ArrowLeft size={14} /> Invoices</Link>
        {i.project_id && <Link href={`/staff/projects/${i.project_id}`} className="px-3 py-2 bg-white rounded-lg text-sm">Project</Link>}
        {i.status === 'issued' && !edit && i.kind !== 'items' && <button onClick={startEdit} className="px-3 py-2 bg-white rounded-lg text-sm flex items-center gap-1"><Pencil size={13} /> Edit print details</button>}
        <select value={copy} onChange={e => setCopy(e.target.value)} aria-label="Copy" className="ml-auto px-2 py-2 bg-white rounded-lg text-sm">
          {['ORIGINAL FOR RECIPIENT', 'DUPLICATE FOR TRANSPORTER', 'TRIPLICATE FOR SUPPLIER', ''].map(c => <option key={c} value={c}>{c ? c.charAt(0) + c.slice(1).toLowerCase() : 'No copy label'}</option>)}
        </select>
        <button onClick={() => window.print()} className=" px-4 py-2 bg-green-600 text-white rounded-lg text-sm font-semibold flex items-center gap-1"><Printer size={14} /> Print / save as PDF</button>
        {i.source === 'recorded' && <p className="w-full text-xs text-amber-800">Old invoice recorded in the CRM: this is a reprint of its details.</p>}
        {!co.gstin && <p className="w-full text-xs text-amber-800">Your GSTIN was not in Business rules → Company details when this invoice was raised.</p>}
        {(!co.bank_account && !co.bank) && <p className="w-full text-xs text-amber-800">Add your bank details in Business rules → Company details so they print on new invoices.</p>}
        {msg && <p className="w-full text-xs text-green-800">{msg}</p>}
      </div>

      {edit && (
        <div className="max-w-[210mm] mx-auto mb-4 bg-white rounded-xl shadow p-4 space-y-3 print:hidden text-sm">
          <p className="font-semibold">Print details <span className="text-xs font-normal text-slate-500">— amounts, number, date and customer stay as issued</span></p>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <label className="text-xs text-slate-600">System type<select className={INPUT} value={edit.system_type} onChange={e => setEdit({ ...edit, system_type: e.target.value })}>
              {SYSTEM_TYPES.map(t => <option key={t}>{t}</option>)}</select></label>
            <label className="text-xs text-slate-600">Mode of payment<input className={INPUT} maxLength={40} value={edit.payment_mode} onChange={e => setEdit({ ...edit, payment_mode: e.target.value })} /></label>
            <label className="text-xs text-slate-600">Buyer&apos;s order no.<input className={INPUT} maxLength={60} value={edit.buyer_order_no} onChange={e => setEdit({ ...edit, buyer_order_no: e.target.value })} /></label>
            <label className="text-xs text-slate-600">Dispatched through<input className={INPUT} maxLength={60} value={edit.dispatched_through} onChange={e => setEdit({ ...edit, dispatched_through: e.target.value })} /></label>
            <label className="text-xs text-slate-600 col-span-2">Ship to (consignee) name <span className="text-slate-400">— empty = same as bill to</span><input className={INPUT} maxLength={120} value={edit.ship_name} onChange={e => setEdit({ ...edit, ship_name: e.target.value })} /></label>
            <label className="text-xs text-slate-600 col-span-2">Ship to address (one line per row)<textarea rows={3} className={INPUT} maxLength={300} value={edit.ship_address} onChange={e => setEdit({ ...edit, ship_address: e.target.value })} /></label>
          </div>
          <div>
            <div className="flex items-center gap-2 mb-1"><p className="text-xs font-semibold text-slate-700">Bill of materials (included in the value; no prices)</p>
              {quotationId && <button onClick={fillFromQuotation} className="text-xs text-green-700 font-semibold hover:underline">Fill from the quotation</button>}</div>
            <table className="w-full text-xs"><thead><tr className="text-slate-500"><th className="text-left">Item</th><th className="text-left w-28">HSN</th><th className="text-left w-20">Qty</th><th className="text-left w-20">Unit</th><th className="w-6" /></tr></thead>
              <tbody>{edit.bom.map((b, n) => (
                <tr key={n}>
                  <td className="pr-1 py-0.5"><input className={INPUT} maxLength={120} value={b.d} onChange={e => setRow(n, 'd', e.target.value)}
                    onBlur={e => { if (!b.hsn && e.target.value.trim()) { const x = hsnGuess(e.target.value); setEdit(ed => ed && ({ ...ed, bom: ed.bom.map((r, j) => j === n ? { ...r, hsn: x.hsn, unit: r.unit || x.unit } : r) })) } }} /></td>
                  <td className="pr-1"><input className={`${INPUT} font-mono`} maxLength={10} value={b.hsn} onChange={e => setRow(n, 'hsn', e.target.value)} /></td>
                  <td className="pr-1"><input className={INPUT} maxLength={12} value={b.qty} onChange={e => setRow(n, 'qty', e.target.value)} placeholder="As Reqd" /></td>
                  <td className="pr-1"><input className={INPUT} maxLength={10} value={b.unit} onChange={e => setRow(n, 'unit', e.target.value)} /></td>
                  <td><button onClick={() => setEdit({ ...edit, bom: edit.bom.filter((_, j) => j !== n) })} aria-label="Remove line" className="text-red-500"><Trash2 size={13} /></button></td>
                </tr>))}</tbody></table>
            <button onClick={() => setEdit({ ...edit, bom: [...edit.bom, { d: '', hsn: '', qty: '', unit: 'Nos' }] })} className="mt-1 text-xs font-semibold text-green-700 flex items-center gap-1"><Plus size={12} /> Add item</button>
            <p className="text-[11px] text-slate-400">The HSN is suggested from the item name when you leave the box; check it with your CA.</p>
          </div>
          <div className="flex justify-end gap-2"><button onClick={() => setEdit(null)} className="px-3 py-1.5 text-xs text-slate-500">Close</button>
            <button onClick={save} disabled={saving} className="px-4 py-2 bg-green-600 text-white rounded-lg text-sm font-semibold disabled:opacity-50">{saving && <Loader2 size={13} className="inline animate-spin mr-1" />}Save</button></div>
        </div>)}

      <InvoiceSheet i={i} cfg={cfg} copy={copy} />
    </div>
  )
}
