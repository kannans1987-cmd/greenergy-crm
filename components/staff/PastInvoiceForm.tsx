'use client'

import { useState } from 'react'
import { Loader2 } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { inr, todayIso } from '@/lib/workflow'
import { GSTIN_RE, PLACES, r2, solarGoodsGstOn, splitInclusive } from '@/lib/invoice'
import { useI18n } from '@/lib/i18n'

// Record an invoice already issued outside the CRM (paper, Tally, Excel) with its ORIGINAL number and date
// (project_invoice_old_v1.sql). It goes into the monthly register of its own month.
export interface PickProject {
  id: string; job_number: string | null; project_number: string | null; customer_name: string | null; site_address: string | null
  customer_mobile: string | null; region: string | null; capacity_kwp: number | null; project_type: string | null; order_value: number | null
}
const INPUT = 'border border-slate-200 rounded-lg px-2.5 py-1.5 text-sm w-full bg-white'

export default function PastInvoiceForm({ project, projects, onDone, onClose }: {
  project?: PickProject; projects?: PickProject[]; onDone: (msg: string) => void; onClose: () => void
}) {
  const { t } = useI18n()
  const supabase = createClient()
  const from = (p?: PickProject) => ({
    projectId: p?.id ?? '', name: p?.customer_name ?? '', address: p?.site_address ?? '', mobile: p?.customer_mobile ?? '',
    place: p?.region === 'tamilnadu' ? '33' : '34', category: p?.project_type && p.project_type !== 'residential' ? 'commercial' : 'domestic',
    capacity: p?.capacity_kwp ? String(p.capacity_kwp) : '', total: p?.order_value ? String(p.order_value) : '',
  })
  const [f, setF] = useState({ number: '', date: '', gstin: '', description: '', share: '70', goodsPct: '', servicePct: '18',
    exact: false, goodsGst: '', serviceGst: '', received: '', ...from(project) })
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const set = (k: keyof typeof f, v: string | boolean) => setF(x => ({ ...x, [k]: v }))

  const goodsPct = f.goodsPct !== '' ? Number(f.goodsPct) : f.date ? solarGoodsGstOn(f.date) : 5
  const sp = splitInclusive(Number(f.total) || 0, Number(f.share) || 0, goodsPct, Number(f.servicePct) || 0)
  const gg = f.exact && f.goodsGst !== '' ? Number(f.goodsGst) : sp.goodsGst
  const sg = f.exact && f.serviceGst !== '' ? Number(f.serviceGst) : sp.serviceGst
  const gstin = f.gstin.replace(/\s/g, '').toUpperCase()
  const gstinOk = !gstin || GSTIN_RE.test(gstin)
  const long = f.number.replace(/\s/g, '').length > 16

  async function save() {
    if (!gstinOk) return setErr(t('The GSTIN is not valid: 15 characters, e.g. 34ABCDE1234F1Z5.'))
    setBusy(true); setErr('')
    const { data, error } = await supabase.rpc('record_past_invoice', {
      p_number: f.number, p_date: f.date, p_total: Number(f.total), p_name: f.name, p_address: f.address,
      p_project: f.projectId || null, p_gstin: gstin || null, p_place_code: f.place, p_category: f.category,
      p_description: f.description || null, p_capacity: f.capacity ? Number(f.capacity) : null, p_mobile: f.mobile || null,
      p_share: Number(f.share), p_goods_pct: goodsPct, p_service_pct: Number(f.servicePct),
      p_goods_gst: f.exact && f.goodsGst !== '' ? Number(f.goodsGst) : null, p_service_gst: f.exact && f.serviceGst !== '' ? Number(f.serviceGst) : null,
      p_received: f.received ? Number(f.received) : null })
    setBusy(false)
    if (error) return setErr(/record_past_invoice|schema cache/i.test(error.message) ? 'The database needs the old-invoice update first (supabase/project_invoice_old_v1.sql).' : error.message)
    const d = data as { invoice_number: string; in_series: boolean }
    onDone(`Recorded ${d.invoice_number}${d.in_series ? ' — your CRM series continues after it' : ''}`)
  }

  return (
    <div className="p-5 space-y-3 border-t border-slate-100 bg-amber-50/30">
      <div><h3 className="font-semibold text-sm">{t('Record an old invoice')}</h3>
        <p className="text-xs text-slate-500">{t('For an invoice you already issued (paper, Tally, Excel). Type its')} <b>{t('original number and date')}</b> {t('and the figures as printed; it appears in the register of that month. The goods GST rate is filled in from the date (5% up to 30 Sep 2021, 12% from 1 Oct 2021 to 21 Sep 2025, 5% from 22 Sep 2025); change it if your invoice used another rate.')}</p></div>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        {projects && (
          <label className="text-xs text-slate-600 sm:col-span-3">{t('Project')} <span className="text-slate-400">{t('(optional: leave empty for a customer not in the CRM)')}</span>
            <select className={INPUT} value={f.projectId} onChange={e => { const p = projects.find(x => x.id === e.target.value); setF(x => ({ ...x, ...from(p) })) }}>
              <option value="">{t('— no project / customer not in the CRM —')}</option>
              {projects.map(p => <option key={p.id} value={p.id}>{p.customer_name ?? '—'} · {p.job_number ?? p.project_number ?? t('no job card')}{p.capacity_kwp ? t(' · {capacity_kwp} kW', { capacity_kwp: String(p.capacity_kwp) }) : ''}</option>)}
            </select></label>)}
        <label className="text-xs text-slate-600">{t('Invoice number (as printed)')}<input className={`${INPUT} font-mono uppercase`} maxLength={30} value={f.number} onChange={e => set('number', e.target.value)} placeholder={t('e.g. GSS/25-26/0142')} />
          {long && <span className="text-[11px] text-amber-700">{t('Over 16 characters: the GST portal may refuse it.')}</span>}</label>
        <label className="text-xs text-slate-600">{t('Invoice date')}<input type="date" className={INPUT} min="2017-07-01" max={todayIso()} value={f.date} onChange={e => set('date', e.target.value)} /></label>
        <label className="text-xs text-slate-600">{t('Total incl. GST (₹)')}<input type="number" min="1" step="0.01" className={INPUT} value={f.total} onChange={e => set('total', e.target.value)} /></label>
        <label className="text-xs text-slate-600 sm:col-span-2">{t('Bill to (name as on the invoice)')}<input className={INPUT} maxLength={120} value={f.name} onChange={e => set('name', e.target.value)} /></label>
        <label className="text-xs text-slate-600">{t('Customer GSTIN')} <span className="text-slate-400">{t('(if any)')}</span>
          <input className={`${INPUT} uppercase ${gstinOk ? '' : 'border-red-400'}`} maxLength={20} value={f.gstin} onChange={e => set('gstin', e.target.value)} /></label>
        <label className="text-xs text-slate-600 sm:col-span-2">{t('Billing address')}<input className={INPUT} maxLength={300} value={f.address} onChange={e => set('address', e.target.value)} /></label>
        <label className="text-xs text-slate-600">{t('Place of supply (site state)')}<select className={INPUT} value={f.place} onChange={e => set('place', e.target.value)}>
          {PLACES.map(([c, n]) => <option key={c} value={c}>{c} · {n}</option>)}</select></label>
        <label className="text-xs text-slate-600">{t('Category')}<select className={INPUT} value={f.category} onChange={e => set('category', e.target.value)}>
          <option value="domestic">{t('Domestic (home)')}</option><option value="commercial">{t('Commercial / industrial')}</option></select></label>
        <label className="text-xs text-slate-600">{t('Capacity (kWp)')}<input type="number" min="0" step="0.01" className={INPUT} value={f.capacity} onChange={e => set('capacity', e.target.value)} /></label>
        <label className="text-xs text-slate-600">{t('Mobile')}<input className={INPUT} maxLength={20} value={f.mobile} onChange={e => set('mobile', e.target.value)} /></label>
        <label className="text-xs text-slate-600 sm:col-span-3">{t('Description')} <span className="text-slate-400">{t('(optional)')}</span><input className={INPUT} maxLength={300} value={f.description} onChange={e => set('description', e.target.value)} /></label>
        <label className="text-xs text-slate-600">{t('Goods share (%)')}<input type="number" min="0" max="100" className={INPUT} value={f.share} onChange={e => set('share', e.target.value)} /></label>
        <label className="text-xs text-slate-600">{t('GST on goods (%)')} {f.goodsPct === '' && f.date && <span className="text-slate-400">{t('· rate on that date')}</span>}
          <input type="number" min="0" max="28" step="0.5" className={INPUT} value={f.goodsPct !== '' ? f.goodsPct : String(goodsPct)} onChange={e => set('goodsPct', e.target.value)} /></label>
        <label className="text-xs text-slate-600">{t('GST on services (%)')}<input type="number" min="0" max="28" step="0.5" className={INPUT} value={f.servicePct} onChange={e => set('servicePct', e.target.value)} /></label>
      </div>
      <label className="flex items-center gap-2 text-xs text-slate-700"><input type="checkbox" className="accent-green-600" checked={f.exact} onChange={e => set('exact', e.target.checked)} />
        {t('The GST amounts on my old invoice are different — let me type them exactly')}</label>
      {f.exact && <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
        <label className="text-xs text-slate-600">{t('GST on goods (₹)')}<input type="number" min="0" step="0.01" className={INPUT} value={f.goodsGst} placeholder={sp.goodsGst.toFixed(2)} onChange={e => set('goodsGst', e.target.value)} /></label>
        <label className="text-xs text-slate-600">{t('GST on services (₹)')}<input type="number" min="0" step="0.01" className={INPUT} value={f.serviceGst} placeholder={sp.serviceGst.toFixed(2)} onChange={e => set('serviceGst', e.target.value)} /></label>
      </div>}
      <label className="block text-xs text-slate-600 sm:w-1/3">{t('Received before this invoice (₹, optional)')}<input type="number" min="0" step="0.01" className={INPUT} value={f.received} onChange={e => set('received', e.target.value)} /></label>
      <div className="bg-white rounded-lg p-3 text-xs grid grid-cols-2 sm:grid-cols-4 gap-2 tabular-nums border border-slate-100">
        <div><p className="text-slate-500">{t('Taxable value')}</p><b>{inr(r2(sp.total - gg - sg))}</b></div>
        <div><p className="text-slate-500">{t('GST')} {goodsPct}{t('% on')} {f.share}%</p><b>₹{gg.toFixed(2)}</b></div>
        <div><p className="text-slate-500">{t('GST')} {f.servicePct}{t('% on')} {100 - (Number(f.share) || 0)}%</p><b>₹{sg.toFixed(2)}</b></div>
        <div><p className="text-slate-500">{t('Grand total')}</p><b>{inr(sp.total)}</b></div>
        <p className="col-span-2 sm:col-span-4 text-slate-500">{gstin ? 'B2B' : 'B2C'} · {t(f.place === '34' ? 'CGST + SGST' : 'IGST')} {t('(company in Puducherry)')}</p>
      </div>
      {err && <p className="text-xs text-red-600">{err}</p>}
      <div className="flex justify-end gap-2">
        <button onClick={onClose} className="px-3 py-1.5 text-xs text-slate-500">{t('Close')}</button>
        <button onClick={save} disabled={busy || !f.number.trim() || !f.date || !(Number(f.total) > 0) || !f.name.trim() || !f.address.trim() || !gstinOk}
          className="px-4 py-2 bg-amber-600 text-white rounded-lg text-sm font-semibold disabled:opacity-50">
          {busy && <Loader2 size={14} className="animate-spin inline mr-1" />}{t('Record old invoice')}</button>
      </div>
    </div>
  )
}
