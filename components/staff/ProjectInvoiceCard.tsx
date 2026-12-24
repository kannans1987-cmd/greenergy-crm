'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { Loader2, Receipt } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { inr, todayIso } from '@/lib/workflow'
import { splitInclusive, GSTIN_RE, bomFromLineItems, systemTypeOf, type BomLine, type ProjectInvoice } from '@/lib/invoice'
import PastInvoiceForm, { type PickProject } from '@/components/staff/PastInvoiceForm'
import { useAutoRefresh } from '@/lib/auto-refresh'
import { useI18n } from '@/lib/i18n'

// Tax invoice for a finished project (project_invoice_v1.sql): CEO and admin manager, after commissioning.
// A project without a job card can be invoiced once confirmed as commissioned, and an invoice already issued
// outside the CRM can be recorded with its original number (project_invoice_old_v1.sql).
interface Props {
  projectId: string; ready: boolean; customerName: string | null; siteAddress: string | null
  projectType: string | null; orderValue: number | null; region: string | null
  hasJobCard: boolean; isCeo: boolean; pick: PickProject
}
const INPUT = 'border border-slate-200 rounded-lg px-2.5 py-1.5 text-sm w-full bg-white'

export default function ProjectInvoiceCard(props: Props) {
  const { t, dfLocale, loc } = useI18n()
  const supabase = createClient()
  const [list, setList] = useState<ProjectInvoice[] | null>(null)
  const [missing, setMissing] = useState(false)
  const [cfg, setCfg] = useState<Record<string, number>>({})
  const [next, setNext] = useState<string>('')
  const [f, setF] = useState<{ date: string; name: string; address: string; gstin: string; category: string; total: string; description: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [past, setPast] = useState(false)
  const [confirmDone, setConfirmDone] = useState(false)
  const [note, setNote] = useState('')
  const legacy = !props.hasJobCard && !props.ready   // no job card: invoiced once confirmed as commissioned

  const load = useCallback(async () => {
    const [{ data, error }, { data: s }] = await Promise.all([
      supabase.from('project_invoices').select('*').eq('project_id', props.projectId).order('created_at', { ascending: false }),
      supabase.from('business_settings').select('data').eq('key', 'invoice').maybeSingle(),
    ])
    setMissing(!!error && /project_invoices|schema cache/i.test(error.message))
    setList((data ?? []) as ProjectInvoice[]); setCfg((s?.data ?? {}) as Record<string, number>)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.projectId])
  useEffect(() => { load() }, [load])
  useAutoRefresh(load)

  const open = async () => {
    setErr('')
    setF({ date: todayIso(), name: props.customerName ?? '', address: props.siteAddress ?? '', gstin: '',
      category: props.projectType && props.projectType !== 'residential' ? 'commercial' : 'domestic',
      total: props.orderValue ? String(props.orderValue) : '', description: '' })
    const { data } = await supabase.rpc('next_invoice_number_preview', { p_date: todayIso() })
    setNext((data as string) ?? '')
  }

  async function raise() {
    if (!f) return
    const gstin = f.gstin.replace(/\s/g, '').toUpperCase()
    if (gstin && !GSTIN_RE.test(gstin)) return setErr(t('The GSTIN is not valid: 15 characters, e.g. 34ABCDE1234F1Z5.'))
    if (!window.confirm(t('Raise tax invoice {next} for {v2} to {name}?\n\nAn issued invoice cannot be edited; a wrong one is cancelled and raised again with a new number.', { next: String(next), v2: String(inr(Number(f.total))), name: String(f.name) }))) return
    setBusy(true); setErr('')
    const { data, error } = await supabase.rpc('raise_project_invoice', {
      p_project: props.projectId, p_date: f.date, p_total: Number(f.total), p_name: f.name, p_address: f.address,
      p_gstin: gstin || null, p_category: f.category, p_description: f.description || null, ...(legacy ? { p_confirm_done: confirmDone } : {}) })
    if (error) { setBusy(false); return setErr(error.message) }
    const id = (data as { id: string } | null)?.id
    if (id) await fillPrintDetails(id)
    setBusy(false); setF(null); await load()
    if (id) window.open(`/staff/invoices/${id}`, '_blank')
  }

  // Print details from the quotation: system type and bill of materials with suggested HSN (project_invoice_format_v1.sql).
  // Best effort: the invoice is already issued; anything missing can be filled in on the invoice page.
  async function fillPrintDetails(id: string) {
    const { data: p } = await supabase.from('projects').select('quotation_id').eq('id', props.projectId).maybeSingle()
    let bom: BomLine[] = [], system_type = 'On-Grid'
    if (p?.quotation_id) {
      const [{ data: li }, { data: q }] = await Promise.all([
        supabase.from('quotation_line_items').select('description, quantity, unit, is_included, is_optional, category').eq('quotation_id', p.quotation_id).order('sort_order'),
        supabase.from('quotation_requests').select('system_type').eq('id', p.quotation_id).maybeSingle(),
      ])
      bom = bomFromLineItems((li ?? []) as Parameters<typeof bomFromLineItems>[0]); system_type = systemTypeOf(q?.system_type)
    }
    await supabase.rpc('update_invoice_details', { p_id: id, p_d: { system_type, bom, payment_mode: (cfg as unknown as Record<string, string>).payment_mode || 'NEFT/RTGS' } })
  }

  async function cancel(i: ProjectInvoice) {
    const reason = window.prompt(t('Cancel invoice {invoice_number}?\nThe number stays used and shows as cancelled in the monthly register. Then raise a corrected invoice.\n\nReason:', { invoice_number: String(i.invoice_number) }))
    if (reason === null) return
    const { error } = await supabase.rpc('cancel_project_invoice', { p_id: i.id, p_reason: reason })
    if (error) return window.alert(error.message)
    load()
  }

  async function removeRecord(i: ProjectInvoice) {
    const reason = window.prompt(t('Delete the record of old invoice {invoice_number}?\nUse this only if it was typed in wrongly; then record it again. The deletion is kept in the audit log.\n\nReason:', { invoice_number: String(i.invoice_number) }))
    if (reason === null) return
    const { error } = await supabase.rpc('delete_recorded_invoice', { p_id: i.id, p_reason: reason })
    if (error) return window.alert(error.message)
    load()
  }

  if (list === null) return null
  if (missing) return <div className="bg-white rounded-xl border border-amber-200 p-4 text-xs text-amber-800 print:hidden">{t('Tax invoices need the database update first (supabase/project_invoice_v1.sql).')}</div>
  const live = list.find(i => i.status === 'issued')
  const sp = f ? splitInclusive(Number(f.total) || 0, cfg.goods_share_pct ?? 70, cfg.goods_gst_pct ?? 5, cfg.service_gst_pct ?? 18) : null
  const gstinOk = !f?.gstin.trim() || GSTIN_RE.test(f.gstin.replace(/\s/g, '').toUpperCase())

  return (
    <div className="bg-white rounded-xl border border-slate-100 shadow-sm print:hidden">
      <div className="px-5 py-4 border-b border-slate-100 flex items-center gap-2">
        <Receipt size={16} className="text-green-700" />
        <div className="flex-1"><h2 className="font-semibold text-sm">{t('Tax invoice')}</h2>
          <p className="text-xs text-slate-500">{t('For your accounts and the monthly GST return. GST is worked back out of the total:')} {cfg.goods_share_pct ?? 70}{t('% goods @')} {cfg.goods_gst_pct ?? 5}%, {100 - (cfg.goods_share_pct ?? 70)}{t('% services @')} {cfg.service_gst_pct ?? 18}%.</p></div>
        {!f && !past && <button onClick={() => { setPast(true); setNote('') }} className="px-3 py-1.5 border border-amber-300 text-amber-800 rounded-lg text-xs font-semibold">{t('Record an old invoice')}</button>}
        {!live && !f && !past && (props.ready || legacy) && <button onClick={() => { setConfirmDone(false); open() }} className="px-3 py-1.5 bg-green-600 text-white rounded-lg text-xs font-semibold">{t('Raise invoice')}</button>}
      </div>
      {!live && !f && !past && !props.ready && !legacy && <p className="px-5 py-3 text-xs text-slate-500">{t('The invoice can be raised once the milestone')} <b>{t('Commissioning certificate issued')}</b> {t('is Done. Already invoiced outside the CRM? Use')} <b>{t('Record an old invoice')}</b>.</p>}
      {note && <p className="px-5 py-2 text-xs text-green-800 bg-green-50">{note}</p>}
      {past && <PastInvoiceForm project={props.pick} onClose={() => setPast(false)} onDone={m => { setPast(false); setNote(m); load() }} />}
      {list.length > 0 && (
        <ul className="divide-y divide-slate-50 text-sm">
          {list.map(i => (
            <li key={i.id} className={`px-5 py-3 flex flex-wrap items-center gap-3 ${i.status === 'cancelled' ? 'text-slate-400' : ''}`}>
              <span className="font-mono text-xs">{i.invoice_number}</span>
              <span className="text-xs">{new Date(i.invoice_date + 'T00:00:00').toLocaleDateString(loc, { day: '2-digit', month: 'short', year: 'numeric' })}</span>
              <span className="text-xs">{i.customer_gstin ? `B2B · ${i.customer_gstin}` : 'B2C'} · {i.category}</span>
              {i.source === 'recorded' && <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-100 text-amber-800">{t('Old invoice (recorded)')}</span>}
              <b className={i.status === 'cancelled' ? 'line-through' : ''}>{inr(i.grand_total)}</b>
              {i.status === 'cancelled' ? <span className="text-xs">{t('Cancelled:')} {i.cancel_reason}</span> : <>
                <Link href={`/staff/invoices/${i.id}`} target="_blank" className="ml-auto text-xs font-semibold text-green-700 hover:underline">{t('View / print')}</Link>
                {i.source === 'recorded'
                  ? props.isCeo && <button onClick={() => removeRecord(i)} className="text-xs text-red-600 hover:underline">{t('Delete record')}</button>
                  : <button onClick={() => cancel(i)} className="text-xs text-red-600 hover:underline">{t('Cancel')}</button>}</>}
            </li>))}
        </ul>)}
      {f && sp && (
        <div className="p-5 space-y-3 border-t border-slate-100">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <label className="text-xs text-slate-600">{t('Invoice date')}<input type="date" className={INPUT} max={todayIso()} value={f.date} onChange={e => setF({ ...f, date: e.target.value })} /></label>
            <label className="text-xs text-slate-600">{t('Total incl. GST (₹)')}<input type="number" min="1" step="0.01" className={INPUT} value={f.total} onChange={e => setF({ ...f, total: e.target.value })} /></label>
            <label className="text-xs text-slate-600">{t('Category')}<select className={INPUT} value={f.category} onChange={e => setF({ ...f, category: e.target.value })}>
              <option value="domestic">{t('Domestic (home)')}</option><option value="commercial">{t('Commercial / industrial')}</option></select></label>
            <label className="text-xs text-slate-600 sm:col-span-2">{t('Bill to (name as it should appear)')}<input className={INPUT} maxLength={120} value={f.name} onChange={e => setF({ ...f, name: e.target.value })} /></label>
            <label className="text-xs text-slate-600">{t('Customer GSTIN')} <span className="text-slate-400">{t('(only if registered)')}</span>
              <input className={`${INPUT} uppercase ${gstinOk ? '' : 'border-red-400'}`} maxLength={20} placeholder={t('e.g. 34ABCDE1234F1Z5')} value={f.gstin} onChange={e => setF({ ...f, gstin: e.target.value })} /></label>
            <label className="text-xs text-slate-600 sm:col-span-3">{t('Billing address')}<input className={INPUT} maxLength={300} value={f.address} onChange={e => setF({ ...f, address: e.target.value })} /></label>
            <label className="text-xs text-slate-600 sm:col-span-3">{t('Description')} <span className="text-slate-400">{t('(empty = “Design, supply, installation, testing and commissioning of … kWp grid-connected solar power generating system”)')}</span>
              <input className={INPUT} maxLength={300} value={f.description} onChange={e => setF({ ...f, description: e.target.value })} /></label>
          </div>
          <div className="bg-slate-50 rounded-lg p-3 text-xs grid grid-cols-2 sm:grid-cols-4 gap-2 tabular-nums">
            <div><p className="text-slate-500">{t('Taxable value')}</p><b>{inr(sp.taxable)}</b></div>
            <div><p className="text-slate-500">{t('GST')} {cfg.goods_gst_pct ?? 5}{t('% on')} {cfg.goods_share_pct ?? 70}%</p><b>₹{sp.goodsGst.toFixed(2)}</b></div>
            <div><p className="text-slate-500">{t('GST')} {cfg.service_gst_pct ?? 18}{t('% on')} {100 - (cfg.goods_share_pct ?? 70)}%</p><b>₹{sp.serviceGst.toFixed(2)}</b></div>
            <div><p className="text-slate-500">{t('Grand total')}</p><b>{inr(sp.total)}</b></div>
            <p className="col-span-2 sm:col-span-4 text-slate-500">{t(f.gstin.trim() ? 'B2B (customer has a GSTIN)' : 'B2C (no GSTIN)')} {t('· place of supply')} {t(props.region === 'tamilnadu' ? 'Tamil Nadu → IGST' : 'Puducherry → CGST + SGST')}{next ? <> {t('· number')} <b className="font-mono">{next}</b></> : null}</p>
          </div>
          {err && <p className="text-xs text-red-600">{err}</p>}
          <div className="flex justify-end gap-2">
            <button onClick={() => setF(null)} className="px-3 py-1.5 text-xs text-slate-500">{t('Close')}</button>
            {legacy && <label className="mr-auto flex items-center gap-2 text-xs text-slate-700"><input type="checkbox" className="accent-green-600" checked={confirmDone} onChange={e => setConfirmDone(e.target.checked)} />
              {t('This project has no job card: I confirm the system is already installed and commissioned')}</label>}
            <button onClick={raise} disabled={busy || (legacy && !confirmDone) || !gstinOk || !(Number(f.total) > 0) || !f.name.trim() || !f.address.trim()} className="px-4 py-2 bg-green-600 text-white rounded-lg text-sm font-semibold disabled:opacity-50">
              {busy && <Loader2 size={14} className="animate-spin inline mr-1" />}{t('Raise tax invoice')}</button>
          </div>
        </div>)}
    </div>
  )
}
