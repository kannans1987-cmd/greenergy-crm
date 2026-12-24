'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { Download, Loader2, FilePlus2, Package } from 'lucide-react'
import Header from '@/components/staff/Header'
import { createClient } from '@/lib/supabase/client'
import { inr, isManager } from '@/lib/workflow'
import { halves, r2, downloadCsv, type ProjectInvoice } from '@/lib/invoice'
import PastInvoiceForm, { type PickProject } from '@/components/staff/PastInvoiceForm'
import { useAutoRefresh } from '@/lib/auto-refresh'
import { useI18n } from '@/lib/i18n'

// Monthly invoice register for the GST return: project tax invoices (project_invoice_v1.sql) and service / AMC
// invoices (service_v1.sql), with the GSTR-1 style summaries: B2B, B2C large (inter-state, unregistered, over
// ₹1 lakh), B2C others by place of supply and rate, HSN summary (B2B and B2C) and documents issued.

type Row = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
interface Line {
  no: string; date: string; kind: 'Project' | 'Service' | 'AMC'; customer: string; gstin: string | null; pos: string; posCode: string
  desc: string; total: number; cancelled: boolean; reason?: string | null; link: string; old?: boolean; items?: boolean
  // one entry per tax rate on the invoice
  parts: { code: string; rate: number; taxable: number; cgst: number; sgst: number; igst: number }[]
}
const B2CL_LIMIT = 100000   // rule 59(4): inter-state supplies to unregistered persons above ₹1 lakh, invoice-wise (from 1 Aug 2024)
const money = (x: number) => Number(x).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const sum = (xs: number[]) => r2(xs.reduce((a, b) => a + b, 0))
const dmy = (d: string) => new Date(d + 'T00:00:00').toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })
const istDay = (ts: string) => new Date(new Date(ts).getTime() + 330 * 60000).toISOString().slice(0, 10)
const STATE_OF: Record<string, [string, string]> = { puducherry: ['Puducherry', '34'], tamilnadu: ['Tamil Nadu', '33'] }

export default function InvoiceRegister() {
  const { t, dfLocale, loc } = useI18n()
  const supabase = createClient()
  const now = new Date(Date.now() + 330 * 60000)
  const [month, setMonth] = useState(now.toISOString().slice(0, 7))
  const [lines, setLines] = useState<Line[] | null>(null)
  const [role, setRole] = useState<string | null>(null)
  const [missing, setMissing] = useState(false)
  const [pickList, setPickList] = useState<PickProject[] | null>(null)
  const [note, setNote] = useState('')
  async function openPast() {
    setNote('')
    const { data } = await supabase.from('projects').select('id, job_number, project_number, customer_name, site_address, customer_mobile, region, capacity_kwp, project_type, order_value')
      .neq('status', 'cancelled').order('customer_name').limit(2000)
    setPickList((data ?? []) as PickProject[])
  }

  const load = useCallback(async () => {
    setLines(null)
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return
    const { data: me } = await supabase.from('profiles').select('*').eq('id', user.id).single()
    setRole(me ? (isManager(me.role) || me.invoice_access ? 'ok' : 'no') : null)   // invoice_access_v1.sql: staff the CEO gave invoice access
    const [y, m] = month.split('-').map(Number)
    const from = `${month}-01`, to = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10)
    // service invoices carry a timestamp: take the month in Indian time
    const fromTs = new Date(`${from}T00:00:00+05:30`).toISOString(), toTs = new Date(`${to}T00:00:00+05:30`).toISOString()
    const [pi, st, sc, co] = await Promise.all([
      supabase.from('project_invoices').select('*').gte('invoice_date', from).lt('invoice_date', to).order('fy').order('seq'),
      supabase.from('service_tickets').select('*').not('invoice_number', 'is', null).gte('invoiced_at', fromTs).lt('invoiced_at', toTs),
      supabase.from('service_contracts').select('*').not('invoice_number', 'is', null).gte('invoiced_at', fromTs).lt('invoiced_at', toTs),
      supabase.from('business_settings').select('data').eq('key', 'company').maybeSingle(),
    ])
    setMissing(!!pi.error && /project_invoices|schema cache/i.test(pi.error.message))
    const coState = String(co.data?.data?.state ?? 'Puducherry').toLowerCase()
    const sac = String(co.data?.data?.sac || '9987')

    const out: Line[] = ((pi.data ?? []) as ProjectInvoice[]).map(i => {
      const g = halves(Number(i.goods_gst)), s = halves(Number(i.service_gst))
      if (i.kind === 'items') {
        // invoice maker (item_invoice_v1.sql): one part per HSN / SAC and rate
        const m = new Map<string, { code: string; rate: number; taxable: number; tax: number }>()
        ;(i.lines ?? []).forEach(l => { const k = `${l.hsn}|${l.gst}`, x = m.get(k) ?? { code: l.hsn, rate: Number(l.gst), taxable: 0, tax: 0 }
          m.set(k, { ...x, taxable: r2(x.taxable + Number(l.taxable)), tax: r2(x.tax + Number(l.tax)) }) })
        return {
          no: i.invoice_number, date: i.invoice_date, kind: 'Project' as const, items: true, customer: i.customer_name, gstin: i.customer_gstin,
          pos: i.place_state, posCode: i.place_code, desc: i.description, total: Number(i.grand_total), cancelled: i.status === 'cancelled',
          reason: i.cancel_reason, link: `/staff/invoices/${i.id}`,
          parts: Array.from(m.values()).map(p => { const h = halves(p.tax)
            return { code: p.code, rate: p.rate, taxable: p.taxable, cgst: i.intra_state ? h.cgst : 0, sgst: i.intra_state ? h.sgst : 0, igst: i.intra_state ? 0 : p.tax } }),
        }
      }
      return {
        no: i.invoice_number, date: i.invoice_date, kind: 'Project', customer: i.customer_name, gstin: i.customer_gstin,
        pos: i.place_state, posCode: i.place_code, desc: i.description, total: Number(i.grand_total), cancelled: i.status === 'cancelled',
        reason: i.cancel_reason, link: `/staff/invoices/${i.id}`, old: i.source === 'recorded',
        parts: [
          { code: i.hsn_goods ?? '', rate: Number(i.goods_gst_pct), taxable: Number(i.goods_taxable),
            cgst: i.intra_state ? g.cgst : 0, sgst: i.intra_state ? g.sgst : 0, igst: i.intra_state ? 0 : Number(i.goods_gst) },
          { code: i.sac_service ?? '', rate: Number(i.service_gst_pct), taxable: Number(i.service_taxable),
            cgst: i.intra_state ? s.cgst : 0, sgst: i.intra_state ? s.sgst : 0, igst: i.intra_state ? 0 : Number(i.service_gst) },
        ],
      }
    })
    const svc = (d: Row, kind: 'Service' | 'AMC') => {
      const taxable = Number(kind === 'AMC' ? d.fee : d.charge_amount), rate = Number(d.gst_pct)
      const [pos, code] = STATE_OF[d.region] ?? STATE_OF.puducherry
      const intra = pos.toLowerCase() === coState
      const tax = r2(taxable * rate / 100), h = halves(tax)
      out.push({
        no: d.invoice_number, date: istDay(d.invoiced_at), kind, customer: d.customer_name, gstin: null, pos, posCode: code,
        desc: kind === 'AMC' ? `AMC ${d.contract_number ?? ''}` : `Service ${d.ticket_number ?? ''}`, total: r2(taxable + tax), cancelled: false,
        link: kind === 'AMC' ? `/staff/service/invoice?type=amc&id=${d.id}` : `/staff/service/invoice?type=ticket&id=${d.id}`,
        parts: [{ code: sac, rate, taxable, cgst: intra ? h.cgst : 0, sgst: intra ? h.sgst : 0, igst: intra ? 0 : tax }],
      })
    }
    ;(st.data ?? []).forEach(d => svc(d, 'Service'))
    ;(sc.data ?? []).forEach(d => svc(d, 'AMC'))
    out.sort((a, b) => a.date.localeCompare(b.date) || a.no.localeCompare(b.no))
    setLines(out)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [month])
  useEffect(() => { load() }, [load])
  useAutoRefresh(load)

  const v = useMemo(() => {
    if (!lines) return null
    const live = lines.filter(l => !l.cancelled)
    const tot = (ls: Line[], k: 'taxable' | 'cgst' | 'sgst' | 'igst') => sum(ls.flatMap(l => l.parts.map(p => p[k])))
    const b2b = live.filter(l => l.gstin)
    const b2c = live.filter(l => !l.gstin)
    const inter = (l: Line) => l.parts.some(p => p.igst > 0)
    const b2cl = b2c.filter(l => inter(l) && l.total > B2CL_LIMIT)
    const b2cs = b2c.filter(l => !b2cl.includes(l))
    const group = <K extends string>(ls: Line[], key: (l: Line, p: Line['parts'][number]) => K) => {
      const m = new Map<K, { taxable: number; cgst: number; sgst: number; igst: number; value: number }>()
      ls.forEach(l => l.parts.forEach(p => {
        const k = key(l, p), x = m.get(k) ?? { taxable: 0, cgst: 0, sgst: 0, igst: 0, value: 0 }
        m.set(k, { taxable: r2(x.taxable + p.taxable), cgst: r2(x.cgst + p.cgst), sgst: r2(x.sgst + p.sgst), igst: r2(x.igst + p.igst),
          value: r2(x.value + p.taxable + p.cgst + p.sgst + p.igst) })
      }))
      return Array.from(m.entries()).sort((a, b) => a[0].localeCompare(b[0]))
    }
    // documents issued: per series (everything before the running number)
    const series = new Map<string, string[]>()
    lines.forEach(l => { const k = `${l.kind === 'Project' ? 'Project' : 'Service'}|${l.no.replace(/\d+$/, '')}`; series.set(k, [...(series.get(k) ?? []), l.no]) })
    const docs = Array.from(series.entries()).map(([k, nos]) => {
      const sorted = [...nos].sort()
      return { kind: k.split('|')[0], from: sorted[0], to: sorted[sorted.length - 1], total: nos.length, cancelled: lines.filter(l => nos.includes(l.no) && l.cancelled).length }
    })
    return {
      live, b2b, b2cl, b2cs, docs,
      totals: { n: live.length, taxable: tot(live, 'taxable'), cgst: tot(live, 'cgst'), sgst: tot(live, 'sgst'), igst: tot(live, 'igst'), value: sum(live.map(l => l.total)) },
      b2csSum: group(b2cs, (l, p) => `${l.posCode} ${l.pos}|${p.rate}`),
      hsnB2b: group(b2b, (_, p) => `${p.code || '—'}|${p.rate}`),
      hsnB2c: group(b2c, (_, p) => `${p.code || '—'}|${p.rate}`),
    }
  }, [lines])

  function exportCsv() {
    if (!lines || !v) return
    const label = new Date(month + '-01T00:00:00').toLocaleDateString(loc, { month: 'long', year: 'numeric' })
    const gst = (l: Line, rate: number) => sum(l.parts.filter(p => p.rate === rate).map(p => p.cgst + p.sgst + p.igst))
    const rows: (string | number | null)[][] = [
      [`Invoice register — ${label}`], [],
      ['Invoice number', 'Date', 'Type', 'Customer name', 'Customer GSTIN', 'B2B / B2C', 'Place of supply', 'Description',
        'Amount (taxable)', 'GST @ 5%', 'GST @ other rates', 'CGST', 'SGST', 'IGST', 'Grand total', 'Status'],
      ...lines.map(l => [l.no, l.date, l.kind, l.customer, l.gstin ?? '', l.gstin ? 'B2B' : 'B2C', `${l.posCode}-${l.pos}`, l.desc,
        sum(l.parts.map(p => p.taxable)), gst(l, 5), sum(l.parts.filter(p => p.rate !== 5).map(p => p.cgst + p.sgst + p.igst)),
        sum(l.parts.map(p => p.cgst)), sum(l.parts.map(p => p.sgst)), sum(l.parts.map(p => p.igst)),
        l.cancelled ? 0 : l.total, l.cancelled ? `Cancelled: ${l.reason ?? ''}` : 'Issued']),
      ['Total (issued)', '', '', '', '', '', '', '', v.totals.taxable, '', '', v.totals.cgst, v.totals.sgst, v.totals.igst, v.totals.value, `${v.totals.n} invoices`],
      [], ['B2B invoices (GSTR-1 table 4A)'], ['GSTIN', 'Customer', 'Invoice number', 'Date', 'Invoice value', 'Place of supply', 'Rate %', 'Taxable value', 'IGST', 'CGST', 'SGST'],
      ...v.b2b.flatMap(l => l.parts.map(p => [l.gstin, l.customer, l.no, l.date, l.total, `${l.posCode}-${l.pos}`, p.rate, p.taxable, p.igst, p.cgst, p.sgst])),
      [], ['B2C large: inter-state, unregistered, over ₹1 lakh (table 5)'], ['Invoice number', 'Date', 'Invoice value', 'Place of supply', 'Rate %', 'Taxable value', 'IGST'],
      ...v.b2cl.flatMap(l => l.parts.map(p => [l.no, l.date, l.total, `${l.posCode}-${l.pos}`, p.rate, p.taxable, p.igst])),
      [], ['B2C others (table 7)'], ['Place of supply', 'Rate %', 'Taxable value', 'IGST', 'CGST', 'SGST'],
      ...v.b2csSum.map(([k, x]) => [k.split('|')[0], Number(k.split('|')[1]), x.taxable, x.igst, x.cgst, x.sgst]),
      [], ['HSN summary — B2B (table 12)'], ['HSN / SAC', 'Rate %', 'Taxable value', 'IGST', 'CGST', 'SGST', 'Total value'],
      ...v.hsnB2b.map(([k, x]) => [k.split('|')[0], Number(k.split('|')[1]), x.taxable, x.igst, x.cgst, x.sgst, x.value]),
      [], ['HSN summary — B2C (table 12)'], ['HSN / SAC', 'Rate %', 'Taxable value', 'IGST', 'CGST', 'SGST', 'Total value'],
      ...v.hsnB2c.map(([k, x]) => [k.split('|')[0], Number(k.split('|')[1]), x.taxable, x.igst, x.cgst, x.sgst, x.value]),
      [], ['Documents issued (table 13)'], ['Series', 'From', 'To', 'Total', 'Cancelled', 'Net issued'],
      ...v.docs.map(d => [d.kind, d.from, d.to, d.total, d.cancelled, d.total - d.cancelled]),
    ]
    downloadCsv(`invoice-register-${month}.csv`, rows)
  }

  if (role === 'no') return <div className="p-10 text-center text-slate-500">{t('Only the CEO, the admin manager and staff given invoice access see invoices.')}</div>
  const TH = 'text-left px-3 py-2 font-medium whitespace-nowrap'
  const Sum = ({ title, rows, head }: { title: string; head: string; rows: [string, { taxable: number; cgst: number; sgst: number; igst: number; value: number }][] }) => (
    <div className="bg-white rounded-xl border border-slate-100 shadow-sm overflow-x-auto">
      <h3 className="px-4 py-3 font-semibold text-sm border-b border-slate-100">{t(title)}</h3>
      {rows.length === 0 ? <p className="px-4 py-3 text-xs text-slate-400">{t('None this month.')}</p> : (
        <table className="w-full text-xs tabular-nums"><thead className="bg-slate-50 text-slate-500"><tr>
          <th className={TH}>{head}</th><th className={TH}>{t('Rate')}</th><th className={`${TH} text-right`}>{t('Taxable')}</th><th className={`${TH} text-right`}>{t('IGST')}</th><th className={`${TH} text-right`}>{t('CGST')}</th><th className={`${TH} text-right`}>{t('SGST')}</th></tr></thead>
          <tbody>{rows.map(([k, x]) => <tr key={k} className="border-t border-slate-50"><td className="px-3 py-1.5">{k.split('|')[0]}</td><td className="px-3 py-1.5">{k.split('|')[1]}%</td>
            <td className="px-3 py-1.5 text-right">{money(x.taxable)}</td><td className="px-3 py-1.5 text-right">{money(x.igst)}</td><td className="px-3 py-1.5 text-right">{money(x.cgst)}</td><td className="px-3 py-1.5 text-right">{money(x.sgst)}</td></tr>)}</tbody>
        </table>)}
    </div>)

  return (
    <div className="flex flex-col min-h-screen bg-slate-50">
      <Header title="Invoices & GST" subtitle="Monthly invoice register for your accounts and GST return" />
      <div className="flex-1 p-4 sm:p-6 max-w-7xl mx-auto w-full space-y-5">
        <div className="flex flex-wrap items-center gap-3">
          <label className="text-sm text-slate-600 flex items-center gap-2">{t('Month')}
            <input type="month" value={month} max={now.toISOString().slice(0, 7)} onChange={e => e.target.value && setMonth(e.target.value)} className="border border-slate-200 rounded-lg px-2.5 py-1.5 text-sm bg-white" /></label>
          <Link href="/staff/invoices/new" className="ml-auto px-4 py-2 bg-slate-900 text-white rounded-lg text-sm font-semibold flex items-center gap-1.5"><FilePlus2 size={14} /> {t('New invoice')}</Link>
          <Link href="/staff/invoices/items" className="px-4 py-2 border border-slate-300 bg-white text-slate-700 rounded-lg text-sm font-semibold flex items-center gap-1.5"><Package size={14} /> {t('Materials list')}</Link>
          <button onClick={openPast} disabled={missing} className=" px-4 py-2 border border-amber-300 text-amber-800 bg-white rounded-lg text-sm font-semibold disabled:opacity-50">{t('Record an old invoice')}</button>
          <button onClick={exportCsv} disabled={!lines} className="px-4 py-2 bg-green-600 text-white rounded-lg text-sm font-semibold flex items-center gap-1.5 disabled:opacity-50"><Download size={14} /> {t('Download for Excel')}</button>
        </div>
        {note && <p className="text-sm bg-green-50 text-green-800 rounded-lg px-3 py-2">{note}</p>}
        {pickList && <div className="bg-white rounded-xl border border-amber-200 shadow-sm">
          <PastInvoiceForm projects={pickList} onClose={() => setPickList(null)} onDone={m => { setPickList(null); setNote(m); load() }} /></div>}
        {missing && <p className="text-sm bg-amber-50 text-amber-800 rounded-lg px-3 py-2">{t('Project invoices need the database update first (supabase/project_invoice_v1.sql). Service invoices are shown below.')}</p>}
        <p className="text-xs text-slate-500"><b>{t('New invoice')}</b> {t('makes an item-wise tax invoice for any buyer (materials, labour, spares …) in the same number series. Raise a project invoice from the project page (Projects & Milestones → open the project → Tax invoice), once commissioning is done; a project without a job card can be invoiced there too. Invoices issued before the CRM:')} <b>{t('Record an old invoice')}</b> {t('with the original number and date; it shows in the month of its date. Cancelled invoices stay listed and count in “Documents issued”.')}</p>

        {!lines || !v ? <div className="flex justify-center py-10"><Loader2 className="animate-spin text-green-600" /></div> : (<>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            {([['Invoices', String(v.totals.n)], ['Taxable value', inr(v.totals.taxable)], ['CGST', inr(v.totals.cgst)], ['SGST', inr(v.totals.sgst)], ['IGST', inr(v.totals.igst)], ['Invoice value', inr(v.totals.value)]] as [string, string][]).map(([k, x]) =>
              <div key={k} className="bg-white rounded-xl border border-slate-100 shadow-sm p-3"><p className="text-xs text-slate-500">{k}</p><p className="font-bold text-slate-900 tabular-nums">{x}</p></div>)}
          </div>

          <div className="bg-white rounded-xl border border-slate-100 shadow-sm overflow-x-auto">
            <table className="w-full text-xs tabular-nums">
              <thead className="bg-slate-50 text-slate-500"><tr>
                {['Invoice number', 'Date', 'Customer', 'GSTIN', 'Place of supply'].map(h => <th key={h} className={TH}>{t(h)}</th>)}
                {['Amount', 'GST @ 5%', 'GST @ other rates', 'CGST', 'SGST', 'IGST', 'Grand total'].map(h => <th key={h} className={`${TH} text-right`}>{t(h)}</th>)}
              </tr></thead>
              <tbody>
                {lines.length === 0 && <tr><td colSpan={12} className="px-3 py-6 text-center text-slate-400">{t('No invoices in this month.')}</td></tr>}
                {lines.map(l => {
                  const g5 = sum(l.parts.filter(p => p.rate === 5).map(p => p.cgst + p.sgst + p.igst))
                  const g18 = sum(l.parts.filter(p => p.rate !== 5).map(p => p.cgst + p.sgst + p.igst))
                  return (
                    <tr key={l.kind + l.no} className={`border-t border-slate-50 ${l.cancelled ? 'text-slate-400 line-through' : ''}`}>
                      <td className="px-3 py-1.5 font-mono"><Link href={l.link} target="_blank" className="text-green-700 hover:underline">{l.no}</Link>
                        <span className="ml-1 text-[10px] text-slate-400 no-underline">{l.items ? t('Items') : l.kind}{t(l.old ? ' · old' : '')}</span></td>
                      <td className="px-3 py-1.5 whitespace-nowrap">{dmy(l.date)}</td>
                      <td className="px-3 py-1.5">{l.customer}{l.cancelled && <span className="block text-[10px] no-underline">{t('Cancelled:')} {l.reason}</span>}</td>
                      <td className="px-3 py-1.5 font-mono">{l.gstin ?? <span className="text-slate-400">B2C</span>}</td>
                      <td className="px-3 py-1.5">{l.posCode}-{l.pos}</td>
                      <td className="px-3 py-1.5 text-right">{money(sum(l.parts.map(p => p.taxable)))}</td>
                      <td className="px-3 py-1.5 text-right">{g5 ? money(g5) : '—'}</td>
                      <td className="px-3 py-1.5 text-right">{g18 ? money(g18) : '—'}</td>
                      <td className="px-3 py-1.5 text-right">{money(sum(l.parts.map(p => p.cgst)))}</td>
                      <td className="px-3 py-1.5 text-right">{money(sum(l.parts.map(p => p.sgst)))}</td>
                      <td className="px-3 py-1.5 text-right">{money(sum(l.parts.map(p => p.igst)))}</td>
                      <td className="px-3 py-1.5 text-right font-semibold">{money(l.total)}</td>
                    </tr>)
                })}
              </tbody>
            </table>
          </div>

          <div className="grid lg:grid-cols-2 gap-5">
            <Sum title={t('B2C others (GSTR-1 table 7): by place of supply and rate')} head="Place of supply" rows={v.b2csSum} />
            <div className="bg-white rounded-xl border border-slate-100 shadow-sm p-4 text-xs space-y-1">
              <h3 className="font-semibold text-sm mb-2">{t('Return checklist')}</h3>
              <p><b>{t('B2B (table 4A):')}</b> {v.b2b.length} {t('invoice')}{v.b2b.length === 1 ? '' : 's'} {t('to customers with a GSTIN — entered invoice by invoice.')}</p>
              <p><b>{t('B2C large (table 5):')}</b> {v.b2cl.length} {t('— inter-state (IGST) to unregistered customers above ₹1 lakh, invoice by invoice.')}</p>
              <p><b>{t('B2C others (table 7):')}</b> {v.b2cs.length} {t('invoice')}{v.b2cs.length === 1 ? '' : 's'}{t(', entered as the totals on the left.')}</p>
              <p><b>{t('Documents issued (table 13):')}</b> {v.docs.map(d => `${d.kind} ${d.from}${d.to !== d.from ? ' to ' + d.to : ''} (${d.total}, cancelled ${d.cancelled})`).join(' · ') || t('none')}</p>
              {lines.some(l => l.no.length > 16) && <p className="text-amber-700"><b>{t('Note:')}</b> {t('some invoice numbers are longer than 16 characters, which the GST portal does not accept. Ask Claude to shorten the service invoice series.')}</p>}
              <p className="text-slate-400 pt-1">{t('The download has every section ready to copy into the GST portal or give to your accountant.')}</p>
            </div>
            <Sum title={t('HSN summary — B2B (table 12)')} head="HSN / SAC" rows={v.hsnB2b} />
            <Sum title={t('HSN summary — B2C (table 12)')} head="HSN / SAC" rows={v.hsnB2c} />
          </div>
        </>)}
      </div>
    </div>
  )
}
