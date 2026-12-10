'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { Loader2, Printer, ArrowLeft } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { inr } from '@/lib/workflow'
import { rupeesInWords } from '@/lib/growth'
import { halves, r2, STATE_NAME, type ProjectInvoice } from '@/lib/invoice'

// Printable GST tax invoice for a project (print → "Save as PDF"). Figures come from the database as issued.
const money = (x: number) => Number(x).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

export default function InvoicePage({ params }: { params: { id: string } }) {
  const supabase = createClient()
  const [i, setI] = useState<ProjectInvoice | null>(null)
  const [terms, setTerms] = useState('')
  const [err, setErr] = useState('')

  useEffect(() => {
    (async () => {
      const [{ data, error }, { data: s }] = await Promise.all([
        supabase.from('project_invoices').select('*').eq('id', params.id).maybeSingle(),
        supabase.from('business_settings').select('data').eq('key', 'invoice').maybeSingle(),
      ])
      if (error || !data) setErr('Invoice not found, or you do not have access.')
      setI(data as ProjectInvoice | null); setTerms(s?.data?.terms ?? '')
    })()
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.id])

  if (err) return <div className="p-10 text-center text-slate-500">{err} <Link href="/staff/invoices" className="text-green-700 underline">Back</Link></div>
  if (!i) return <div className="flex items-center justify-center h-screen"><Loader2 className="animate-spin text-green-600" /></div>

  const co = i.seller ?? {}
  const coCode = (co.gstin ?? '').slice(0, 2) || (co.state?.toLowerCase().startsWith('tamil') ? '33' : '34')
  const g = halves(Number(i.goods_gst)), s = halves(Number(i.service_gst))
  const taxable = r2(Number(i.goods_taxable) + Number(i.service_taxable))
  const date = new Date(i.invoice_date + 'T00:00:00').toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })
  const balance = r2(Number(i.grand_total) - Number(i.received_before))
  const buyerCode = i.customer_gstin?.slice(0, 2)
  const lines = [
    { d: `Solar power generating system — supply of goods (${i.goods_share_pct}% of the contract value)`, code: i.hsn_goods ?? '', qty: '1 set', taxable: Number(i.goods_taxable), rate: Number(i.goods_gst_pct), gst: Number(i.goods_gst), h: g },
    { d: `Installation, testing and commissioning services (${r2(100 - Number(i.goods_share_pct))}% of the contract value)`, code: i.sac_service ?? '', qty: '1 job', taxable: Number(i.service_taxable), rate: Number(i.service_gst_pct), gst: Number(i.service_gst), h: s },
  ]
  const th = 'p-1.5 border border-slate-300 text-[11px] font-semibold bg-slate-50'
  const td = 'p-1.5 border border-slate-300 align-top'

  return (
    <div className="min-h-screen bg-slate-100 print:bg-white py-6 print:py-0">
      <div className="max-w-4xl mx-auto mb-3 flex gap-2 print:hidden px-4">
        <Link href="/staff/invoices" className="px-3 py-2 bg-white rounded-lg text-sm flex items-center gap-1"><ArrowLeft size={14} /> Invoices</Link>
        {i.project_id && <Link href={`/staff/projects/${i.project_id}`} className="px-3 py-2 bg-white rounded-lg text-sm">Project</Link>}
        {i.source === 'recorded' && <span className="self-center text-xs text-amber-800">Old invoice recorded in the CRM: this is a reprint of its details, not a new invoice.</span>}
        <button onClick={() => window.print()} className="ml-auto px-4 py-2 bg-green-600 text-white rounded-lg text-sm font-semibold flex items-center gap-1"><Printer size={14} /> Print / save as PDF</button>
      </div>
      {!co.gstin && <p className="max-w-4xl mx-auto mb-3 px-4 text-xs text-amber-800 print:hidden">Your GSTIN was not set in Business rules → Company details when this invoice was raised. Add it, cancel this invoice and raise it again.</p>}
      <div className="relative max-w-4xl mx-auto bg-white p-8 print:p-0 text-[12px] text-slate-800 shadow print:shadow-none">
        {i.status === 'cancelled' && <div className="absolute inset-0 flex items-center justify-center pointer-events-none"><span className="text-7xl font-black text-red-500/25 -rotate-12">CANCELLED</span></div>}
        <div className="flex items-start justify-between border-b-2 border-green-700 pb-3">
          <div className="flex items-center gap-3">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/logo.png" alt="" className="h-14 w-auto" />
            <div><p className="text-lg font-bold text-green-800">{co.name ?? 'Greenergy Solar Solutions'}</p>
              <p className="text-xs text-slate-600">{co.address}{co.state ? `, ${co.state}` : ''}</p>
              <p className="text-xs text-slate-600">{[co.phone, co.email, co.website].filter(Boolean).join(' · ')}</p>
              {co.gstin && <p className="text-xs font-semibold">GSTIN: {co.gstin} · State: {co.state ?? STATE_NAME[coCode]} ({coCode})</p>}</div>
          </div>
          <div className="text-right"><p className="text-lg font-bold">TAX INVOICE</p><p className="text-[10px] text-slate-500">{i.source === 'recorded' ? 'Copy (recorded from the original)' : 'Original for recipient'}</p></div>
        </div>

        <div className="grid grid-cols-2 border-x border-b border-slate-300">
          <div className="p-2 border-r border-slate-300 space-y-0.5">
            <p>Invoice no.: <b className="font-mono">{i.invoice_number}</b></p>
            <p>Invoice date: <b>{date}</b></p>
            <p>Reverse charge: No</p>
          </div>
          <div className="p-2 space-y-0.5">
            <p>Place of supply: <b>{i.place_state} ({i.place_code})</b></p>
            <p>Category: {i.category === 'domestic' ? 'Domestic (residential)' : 'Commercial'}{i.capacity_kw ? ` · ${i.capacity_kw} kWp` : ''}</p>
          </div>
        </div>
        <div className="border-x border-b border-slate-300 p-2">
          <p className="text-[10px] text-slate-500 uppercase">Bill to</p>
          <p className="font-semibold">{i.customer_name}</p>
          <p>{i.customer_address}</p>
          {i.customer_mobile && <p>Mobile: {i.customer_mobile}</p>}
          <p>GSTIN: {i.customer_gstin ? <b>{i.customer_gstin}</b> : 'Unregistered'}{buyerCode ? ` · State: ${STATE_NAME[buyerCode] ?? ''} (${buyerCode})` : ''}</p>
        </div>

        <p className="mt-3 mb-1 font-semibold">{i.description}</p>
        <table className="w-full border-collapse tabular-nums">
          <thead><tr>
            <th className={`${th} text-left`}>#</th><th className={`${th} text-left`}>Description</th><th className={th}>HSN / SAC</th><th className={th}>Qty</th>
            <th className={`${th} text-right`}>Taxable value (₹)</th>
            {i.intra_state ? <><th className={th} colSpan={2}>CGST</th><th className={th} colSpan={2}>SGST</th></> : <th className={th} colSpan={2}>IGST</th>}
            <th className={`${th} text-right`}>Total (₹)</th>
          </tr></thead>
          <tbody>
            {lines.map((l, n) => (
              <tr key={n}>
                <td className={td}>{n + 1}</td><td className={td}>{l.d}</td><td className={`${td} text-center`}>{l.code}</td><td className={`${td} text-center`}>{l.qty}</td>
                <td className={`${td} text-right`}>{money(l.taxable)}</td>
                {i.intra_state ? <>
                  <td className={`${td} text-center`}>{l.rate / 2}%</td><td className={`${td} text-right`}>{money(l.h.cgst)}</td>
                  <td className={`${td} text-center`}>{l.rate / 2}%</td><td className={`${td} text-right`}>{money(l.h.sgst)}</td>
                </> : <><td className={`${td} text-center`}>{l.rate}%</td><td className={`${td} text-right`}>{money(l.gst)}</td></>}
                <td className={`${td} text-right`}>{money(l.taxable + l.gst)}</td>
              </tr>))}
            <tr className="font-semibold">
              <td className={td} colSpan={4}>Total</td><td className={`${td} text-right`}>{money(taxable)}</td>
              {i.intra_state ? <>
                <td className={td} /><td className={`${td} text-right`}>{money(g.cgst + s.cgst)}</td>
                <td className={td} /><td className={`${td} text-right`}>{money(g.sgst + s.sgst)}</td>
              </> : <><td className={td} /><td className={`${td} text-right`}>{money(Number(i.goods_gst) + Number(i.service_gst))}</td></>}
              <td className={`${td} text-right`}>{money(i.grand_total)}</td>
            </tr>
          </tbody>
        </table>

        <div className="grid grid-cols-2 gap-6 mt-3">
          <div className="space-y-2">
            <p>Amount in words: <b>Rupees {rupeesInWords(Number(i.grand_total))} only</b></p>
            <p className="text-[10px] text-slate-500">GST on a solar power generating system supplied and installed: {i.goods_share_pct}% of the gross value as goods @ {i.goods_gst_pct}%, {r2(100 - Number(i.goods_share_pct))}% as services @ {i.service_gst_pct}%.</p>
            {(co.upi_id || co.bank) && <p>Payment: {[co.upi_id && `UPI ${co.upi_id}`, co.bank].filter(Boolean).join(' · ')}</p>}
          </div>
          <table className="w-full tabular-nums">
            <tbody>
              <tr><td className="py-0.5">Taxable value</td><td className="text-right">₹{money(taxable)}</td></tr>
              {i.intra_state ? <>
                <tr><td className="py-0.5">CGST</td><td className="text-right">₹{money(g.cgst + s.cgst)}</td></tr>
                <tr><td className="py-0.5">SGST</td><td className="text-right">₹{money(g.sgst + s.sgst)}</td></tr>
              </> : <tr><td className="py-0.5">IGST</td><td className="text-right">₹{money(Number(i.goods_gst) + Number(i.service_gst))}</td></tr>}
              <tr className="font-bold border-t border-slate-300"><td className="py-1">Invoice total</td><td className="text-right">{inr(i.grand_total)}</td></tr>
              {Number(i.received_before) > 0 && <>
                <tr><td className="py-0.5">Less: received</td><td className="text-right">₹{money(i.received_before)}</td></tr>
                <tr className="font-semibold"><td className="py-0.5">Balance due</td><td className="text-right">{balance > 0 ? `₹${money(balance)}` : 'Nil (paid in full)'}</td></tr>
              </>}
            </tbody>
          </table>
        </div>

        {terms && <p className="mt-4 text-[10px] text-slate-500">Terms: {terms}</p>}
        <div className="flex justify-between items-end mt-10 text-xs">
          <p className="text-slate-500">This is a computer-generated invoice.{i.status === 'cancelled' ? ` Cancelled: ${i.cancel_reason ?? ''}` : ''}</p>
          <p className="text-center">For {co.name ?? 'Greenergy Solar Solutions'}<br /><br /><br />Authorised signatory</p>
        </div>
      </div>
    </div>
  )
}
