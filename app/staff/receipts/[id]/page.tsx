'use client'

// Payment receipt for one amount received on a project (advance, before delivery, final …), payment_receipt_v1.sql.
// Print → "Save as PDF", or send the summary on WhatsApp. The CEO can cancel a wrong receipt (the amount is taken off).
import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { ArrowLeft, Printer, MessageSquare, XCircle, Loader2 } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { dmyDash, inrWords } from '@/lib/invoice'
import { whatsappLink } from '@/lib/workflow'
import { useAutoRefresh } from '@/lib/auto-refresh'

interface Receipt { id: string; receipt_number: string | null; payment_id: string; project_id: string; amount: number; mode: string | null
  reference: string | null; received_on: string; recorded_by_name: string | null; created_at: string
  cancelled_at?: string | null; cancel_reason?: string | null }
interface Payment { id: string; milestone_name: string; amount: number; amount_received: number | null; status: string }
interface Project { id: string; job_number: string | null; project_number: string | null; name: string; customer_name: string | null
  customer_mobile: string | null; site_address: string | null; capacity_kwp: number | null; order_value: number | null }

const money = (x: number) => '₹' + Number(x).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const MODE: Record<string, string> = { upi: 'UPI', neft: 'NEFT / RTGS / IMPS', cheque: 'Cheque', cash: 'Cash', subsidy: 'Subsidy (credited by Government)', other: 'Other' }
const BLUE = '#1F3864'

export default function ReceiptPage({ params }: { params: { id: string } }) {
  const supabase = createClient()
  const [r, setR] = useState<Receipt | null>(null)
  const [pay, setPay] = useState<Payment | null>(null)
  const [proj, setProj] = useState<Project | null>(null)
  const [all, setAll] = useState<Receipt[]>([])
  const [payments, setPayments] = useState<Payment[]>([])
  const [co, setCo] = useState<Record<string, string>>({})
  const [ceo, setCeo] = useState(false)
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return
    const { data: rc, error } = await supabase.from('payment_receipts').select('*').eq('id', params.id).maybeSingle()
    if (error || !rc) { setErr(error?.message ?? 'Receipt not found, or you cannot see this project.'); setLoading(false); return }
    const rec = rc as Receipt
    const [{ data: me }, { data: pr }, { data: ps }, { data: rs }, { data: c }] = await Promise.all([
      supabase.from('profiles').select('*').eq('id', user.id).single(),
      supabase.from('projects').select('*').eq('id', rec.project_id).maybeSingle(),
      supabase.from('project_payments').select('*').eq('project_id', rec.project_id).order('created_at'),
      supabase.from('payment_receipts').select('*').eq('project_id', rec.project_id).order('received_on').order('created_at'),
      supabase.from('business_settings').select('data').eq('key', 'company').maybeSingle(),
    ])
    const m = me as { role?: string; super_admin?: boolean } | null
    setCeo(m?.role === 'admin' && !m?.super_admin)
    setR(rec); setProj(pr as Project | null); setPayments((ps ?? []) as Payment[]); setAll((rs ?? []) as Receipt[])
    setPay(((ps ?? []) as Payment[]).find(x => x.id === rec.payment_id) ?? null)
    setCo(((c?.data ?? {}) as Record<string, string>)); setLoading(false)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.id])
  useEffect(() => { load() }, [load])
  useAutoRefresh(load)

  if (loading) return <div className="flex items-center justify-center h-screen"><Loader2 className="animate-spin text-green-600" /></div>
  if (err || !r || !proj) return <div className="p-8 text-sm text-red-600">{err || 'Receipt not found.'}</div>

  const cancelled = !!r.cancelled_at
  // Totals up to and including this receipt (cancelled receipts do not count)
  const live = all.filter(x => !x.cancelled_at)
  const upTo = live.filter(x => x.received_on < r.received_on || (x.received_on === r.received_on && x.created_at <= r.created_at))
  const receivedTill = upTo.reduce((a, x) => a + Number(x.amount), 0)
  const orderValue = Number(proj.order_value) || payments.reduce((a, x) => a + Number(x.amount), 0)
  const balance = Math.max(orderValue - receivedTill, 0)
  const addr = (t?: string | null) => String(t ?? '').split(/\n/).map(x => x.trim()).filter(Boolean)
  const job = proj.job_number ?? proj.project_number ?? ''
  const towards = `${pay?.milestone_name ?? 'Payment'}${job ? ` — Job card ${job}` : ''}${proj.capacity_kwp ? `, ${proj.capacity_kwp} kW solar power plant` : ''}`
  const coName = co.name || 'Greenergy Solar Solutions'

  const waText = `Dear ${proj.customer_name ?? 'Customer'},\nThank you! We have received ${money(r.amount)} on ${dmyDash(r.received_on)} by ${MODE[r.mode ?? ''] ?? 'payment'}`
    + `${r.reference ? ` (Ref: ${r.reference})` : ''} towards ${towards}.\nReceipt No: ${r.receipt_number ?? ''}\nTotal received so far: ${money(receivedTill)}`
    + `${orderValue ? `\nBalance: ${money(balance)}` : ''}\n— ${coName}`

  async function cancel() {
    const why = window.prompt(`Cancel receipt ${r!.receipt_number}? Its ${money(r!.amount)} will be taken off "${pay?.milestone_name ?? 'the payment'}".\n\nReason:`)
    if (!why || !why.trim()) return
    setBusy(true)
    const { error } = await supabase.rpc('cancel_payment_receipt', { p_receipt: r!.id, p_reason: why.trim() })
    setBusy(false)
    if (error) { window.alert(error.message); return }
    load()
  }

  const C = 'border border-black px-2 py-1'
  return (
    <div className="min-h-screen bg-slate-100 print:bg-white">
      <div className="max-w-[210mm] mx-auto flex items-center gap-2 flex-wrap px-4 py-3 print:hidden">
        <Link href={`/staff/projects/${proj.id}`} className="flex items-center gap-1 text-sm text-slate-600 hover:text-slate-900"><ArrowLeft size={15} /> Back to the project</Link>
        <span className="ml-auto" />
        {!cancelled && proj.customer_mobile && <a target="_blank" rel="noopener noreferrer" href={whatsappLink(proj.customer_mobile, waText)}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-green-600 text-white text-xs font-semibold hover:bg-green-700"><MessageSquare size={13} /> Send on WhatsApp</a>}
        <button onClick={() => window.print()} className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 text-white text-xs font-semibold"><Printer size={13} /> Print / Save PDF</button>
        {ceo && !cancelled && <button onClick={cancel} disabled={busy} className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-red-200 text-red-600 text-xs font-semibold hover:bg-red-50 disabled:opacity-50"><XCircle size={13} /> Cancel receipt</button>}
      </div>
      {cancelled && <p className="max-w-[210mm] mx-auto mb-2 px-4 text-sm text-red-700 print:hidden">Cancelled {dmyDash(r.cancelled_at!.slice(0, 10))}{r.cancel_reason ? `: ${r.cancel_reason}` : ''}. This amount no longer counts.</p>}

      <div className="relative max-w-[210mm] mx-auto bg-white p-6 print:p-0 shadow print:shadow-none text-[12px] leading-snug text-black" style={{ fontFamily: 'Calibri, Carlito, Arial, sans-serif' }}>
        {cancelled && <div className="absolute inset-0 flex items-center justify-center pointer-events-none z-10"><span className="text-7xl font-black text-red-500/25 -rotate-12">CANCELLED</span></div>}
        <div className="border border-black">
          {/* Company */}
          <div className="relative flex items-start gap-3 p-3 border-b border-black min-h-[90px]">
            <div className="flex-1">
              <p className="text-[18px] font-bold text-green-700">{coName}</p>
              {addr(co.address).map((l, n) => <p key={n}>{l}</p>)}
              {co.gstin && <p>GSTIN : {co.gstin}</p>}
              <p className="text-[11px]">{[co.phone && `Ph : ${co.phone}`, co.email && `E-mail : ${co.email}`].filter(Boolean).join('  |  ')}</p>
            </div>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/logo.png" alt="" className="h-[64px] w-auto" />
          </div>
          <p className="text-center text-[18px] font-bold py-1.5 border-b border-black tracking-wide" style={{ color: BLUE }}>PAYMENT RECEIPT</p>

          <table className="w-full border-collapse">
            <tbody>
              <tr><td className={`${C} w-1/2`}>Receipt No. : <b>{r.receipt_number ?? '—'}</b></td><td className={C}>Date : <b>{dmyDash(r.received_on)}</b></td></tr>
              <tr><td className={C} colSpan={2}>
                <p>Received with thanks from</p>
                <p className="font-bold text-[13px]">{proj.customer_name ?? '—'}</p>
                {addr(proj.site_address).map((l, n) => <p key={n}>{l}</p>)}
                {proj.customer_mobile && <p>Mobile : {proj.customer_mobile}</p>}
              </td></tr>
              <tr><td className={C} colSpan={2}>The sum of <b>{inrWords(Number(r.amount))}</b></td></tr>
              <tr><td className={C} colSpan={2}>Towards : <b>{towards}</b></td></tr>
              <tr><td className={C}>Mode of payment : <b>{MODE[r.mode ?? ''] ?? r.mode ?? '—'}</b></td><td className={C}>Reference : <b>{r.reference ?? '—'}</b></td></tr>
            </tbody>
          </table>

          <div className="flex items-stretch border-t border-black">
            <div className="flex-1 p-3 space-y-1">
              <p className="font-bold" style={{ color: BLUE }}>Payment position after this receipt</p>
              <table className="text-[12px]"><tbody>
                {orderValue > 0 && <tr><td className="pr-6">Order value</td><td className="text-right">{money(orderValue)}</td></tr>}
                <tr><td className="pr-6">Received till date (incl. this)</td><td className="text-right">{money(receivedTill)}</td></tr>
                {orderValue > 0 && <tr className="font-bold"><td className="pr-6">Balance</td><td className="text-right">{money(balance)}</td></tr>}
              </tbody></table>
            </div>
            <div className="w-[40%] border-l border-black flex flex-col items-center justify-center p-3">
              <p className="text-[11px]">Amount received</p>
              <p className="text-[24px] font-bold">{money(r.amount)}</p>
            </div>
          </div>

          {/* Earlier receipts on this job */}
          {live.length > 1 && (
            <table className="w-full border-collapse border-t border-black text-[11px]">
              <thead><tr className="bg-slate-100 print:bg-transparent"><th className={`${C} text-left`}>Receipt No.</th><th className={`${C} text-left`}>Date</th><th className={`${C} text-left`}>Towards</th><th className={`${C} text-right`}>Amount</th></tr></thead>
              <tbody>{upTo.map(x => (
                <tr key={x.id} className={x.id === r.id ? 'font-bold' : ''}><td className={C}>{x.receipt_number}</td><td className={C}>{dmyDash(x.received_on)}</td>
                  <td className={C}>{payments.find(p => p.id === x.payment_id)?.milestone_name ?? ''}</td><td className={`${C} text-right`}>{money(x.amount)}</td></tr>))}
              </tbody>
            </table>
          )}

          <div className="flex justify-between items-end p-3 border-t border-black min-h-[90px]">
            <p className="text-[10.5px] max-w-[60%]">This receipt acknowledges the money received. It is not a tax invoice; GST is charged in the tax invoice.
              {r.mode === 'cheque' ? ' Cheque payments are subject to realisation.' : ''}</p>
            <div className="text-right">
              <p>For <b>{coName}</b></p>
              <p className="mt-10">Authorised Signatory</p>
            </div>
          </div>
        </div>
        <p className="text-center text-[10px] text-slate-500 mt-1">Recorded by {r.recorded_by_name ?? '—'} · This is a computer-generated receipt.</p>
      </div>
    </div>
  )
}
