'use client'

// Who won the orders in a period, and who helped (supabase/order_credit_v1.sql). Values only for the CEO / admin managers.
import { useEffect, useState } from 'react'
import Link from 'next/link'
import { createClient } from '@/lib/supabase/client'
import { Trophy } from 'lucide-react'

interface P { id: string; name: string; designation: string | null; won: number; kw: number; value: number | null; leads: number; site_visits: number; quotations: number; follow_ups: number }
interface O { quotation_id: string; job_number: string | null; customer: string; kw: number | null; value: number | null; at: string; source: string | null; auto: boolean; won_by: string | null; lead_by: string | null }
const inr = (n: number) => '₹' + Math.round(n).toLocaleString('en-IN')
const kw = (n: number) => `${Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 })} kW`
const MEDAL = ['🥇', '🥈', '🥉']

export default function OrderWins({ from, to, title }: { from: string; to: string; title: string }) {
  const supabase = createClient()
  const [data, setData] = useState<{ people: P[]; orders: O[]; not_credited: number } | null>(null)
  const [err, setErr] = useState('')
  const [showOrders, setShowOrders] = useState(false)
  useEffect(() => {
    supabase.rpc('order_wins', { p_from: from, p_to: to }).then(({ data, error }) => {
      if (error) { setErr(/order_wins|order_credits|schema cache/i.test(error.message) ? 'The database needs the order credit update first (supabase/order_credit_v1.sql).' : error.message); return }
      setData(data as { people: P[]; orders: O[]; not_credited: number })
    })
  }, [from, to])
  const showValue = data?.orders.some(o => o.value !== null) ?? false
  const winners = (data?.people ?? []).filter(p => p.won > 0)

  return (
    <div className="bg-white rounded-xl border border-slate-100 shadow-sm">
      <div className="px-5 py-4 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-semibold text-sm text-slate-900 flex items-center gap-1.5"><Trophy size={15} className="text-amber-500" /> Who won the orders · {title}</h2>
          <p className="text-xs text-slate-500">Orders with a job card in this period, credited to the person who closed them, with who brought the lead, did the site visit, prepared the quotation and followed up. Open a quotation to see its full trail or correct the credit.</p>
        </div>
        {data && data.orders.length > 0 && <button onClick={() => setShowOrders(v => !v)} className="text-xs text-green-700 hover:underline">{showOrders ? 'Hide orders' : `Show the ${data.orders.length} orders`}</button>}
      </div>
      {err && <p className="px-5 py-4 text-sm text-red-600">{err}</p>}
      {data && data.orders.length === 0 && <p className="px-5 py-6 text-sm text-slate-400 text-center">No job cards in this period yet.</p>}
      {data && data.orders.length > 0 && (
        <>
          {winners.length > 0 && (
            <div className="px-5 pt-4 flex flex-wrap gap-2">
              {winners.slice(0, 3).map((p, i) => (
                <div key={p.id} className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 min-w-[10rem]">
                  <p className="text-sm font-bold text-slate-900">{MEDAL[i]} {p.name}</p>
                  <p className="text-xs text-slate-600">{p.won} order{p.won === 1 ? '' : 's'} · {kw(p.kw)}{p.value !== null ? ` · ${inr(p.value)}` : ''}</p>
                </div>
              ))}
            </div>
          )}
          {data.not_credited > 0 && <p className="mx-5 mt-3 text-xs bg-amber-50 text-amber-800 rounded-lg px-3 py-2">{data.not_credited} order{data.not_credited === 1 ? ' has' : 's have'} no one credited (e.g. website enquiries nobody followed up). Open the order and set who won it.</p>}
          <div className="overflow-x-auto mt-3"><table className="w-full text-sm">
            <thead className="bg-slate-50 text-xs text-slate-500"><tr>
              {['Person', 'Orders won', 'kW won', ...(showValue ? ['Value won'] : []), 'Leads brought', 'Site visits', 'Quotations prepared', 'Follow-ups'].map(h => <th key={h} className="text-left px-4 py-2 whitespace-nowrap">{h}</th>)}
            </tr></thead>
            <tbody className="divide-y divide-slate-50">
              {data.people.map(p => (
                <tr key={p.id}>
                  <td className="px-4 py-2"><p className="font-medium text-slate-900">{p.name}</p><p className="text-[11px] text-slate-500">{p.designation ?? ''}</p></td>
                  <td className="px-4 py-2 font-bold tabular-nums">{p.won || '–'}</td>
                  <td className="px-4 py-2 tabular-nums">{p.kw ? kw(p.kw) : '–'}</td>
                  {showValue && <td className="px-4 py-2 tabular-nums">{p.value ? inr(p.value) : '–'}</td>}
                  <td className="px-4 py-2 tabular-nums">{p.leads || '–'}</td>
                  <td className="px-4 py-2 tabular-nums">{p.site_visits || '–'}</td>
                  <td className="px-4 py-2 tabular-nums">{p.quotations || '–'}</td>
                  <td className="px-4 py-2 tabular-nums">{p.follow_ups || '–'}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
          {showOrders && (
            <div className="overflow-x-auto border-t border-slate-100"><table className="w-full text-sm">
              <thead className="bg-slate-50 text-xs text-slate-500"><tr>
                {['Job card', 'Customer', 'kW', ...(showValue ? ['Value'] : []), 'Won by', 'Lead by', 'Date'].map(h => <th key={h} className="text-left px-4 py-2">{h}</th>)}
              </tr></thead>
              <tbody className="divide-y divide-slate-50">
                {data.orders.map(o => (
                  <tr key={o.quotation_id}>
                    <td className="px-4 py-2"><Link href={`/staff/quotations/${o.quotation_id}`} className="text-green-700 hover:underline font-medium">{o.job_number}</Link></td>
                    <td className="px-4 py-2">{o.customer}</td>
                    <td className="px-4 py-2 tabular-nums">{o.kw ? kw(o.kw) : '–'}</td>
                    {showValue && <td className="px-4 py-2 tabular-nums">{o.value ? inr(o.value) : '–'}</td>}
                    <td className="px-4 py-2 font-medium">{o.won_by ?? <span className="text-amber-700">Not credited</span>}{o.won_by && !o.auto && <span className="ml-1 text-[10px] text-slate-400">(set)</span>}</td>
                    <td className="px-4 py-2 text-slate-600">{o.lead_by ?? '—'}</td>
                    <td className="px-4 py-2 text-slate-500 whitespace-nowrap">{new Date(o.at.slice(0, 10) + 'T00:00:00Z').toLocaleDateString('en-IN', { timeZone: 'UTC', day: '2-digit', month: 'short' })}</td>
                  </tr>
                ))}
              </tbody>
            </table></div>
          )}
        </>
      )}
    </div>
  )
}
