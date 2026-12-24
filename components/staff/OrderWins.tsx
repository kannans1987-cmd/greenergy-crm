'use client'

// Who won the orders in a period, and who helped (supabase/order_credit_v1.sql). Values only for the CEO / admin managers.
import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { createClient } from '@/lib/supabase/client'
import { Trophy, Pencil, X } from 'lucide-react'
import { useAutoRefresh } from '@/lib/auto-refresh'
import { useI18n } from '@/lib/i18n'

interface P { id: string; name: string; designation: string | null; won: number; kw: number; value: number | null; leads: number; site_visits: number; quotations: number; follow_ups: number }
interface O { quotation_id: string; job_number: string | null; customer: string; kw: number | null; value: number | null; at: string; source: string | null; auto: boolean; won_by: string | null; lead_by: string | null; won_by_id?: string | null; why?: string | null }
const inr = (n: number) => '₹' + Math.round(n).toLocaleString('en-IN')
const kw = (n: number) => `${Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 })} kW`
const MEDAL = ['🥇', '🥈', '🥉']

export default function OrderWins({ from, to, title }: { from: string; to: string; title: string }) {
  const { t, dfLocale, loc } = useI18n()
  const supabase = createClient()
  const [data, setData] = useState<{ people: P[]; orders: O[]; not_credited: number; can_edit?: boolean } | null>(null)
  const [err, setErr] = useState('')
  const [showOrders, setShowOrders] = useState(false)
  // CEO / admin manager: correct who won, many orders at once (order_credit_v2.sql)
  const [fix, setFix] = useState(false)
  const [only, setOnly] = useState<string | null>(null)        // show only orders won by this person
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [to2, setTo2] = useState('')
  const [why, setWhy] = useState('')
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [staff, setStaff] = useState<{ id: string; full_name: string }[]>([])
  const load = useCallback(() => {
    supabase.rpc('order_wins', { p_from: from, p_to: to }).then(({ data, error }) => {
      if (error) { setErr(/order_wins|order_credits|schema cache/i.test(error.message) ? 'The database needs the order credit update first (supabase/order_credit_v1.sql).' : error.message); return }
      setData(data as { people: P[]; orders: O[]; not_credited: number; can_edit?: boolean })
    })
  }, [from, to])
  useEffect(() => { load() }, [load])
  useAutoRefresh(load)
  useEffect(() => {
    if (!fix || staff.length) return
    supabase.from('profiles').select('id, full_name').eq('status', 'active').order('full_name').then(({ data }) => setStaff(data ?? []))
  }, [fix])
  const canFix = !!data?.can_edit && data.orders.some(o => 'won_by_id' in o)
  const shown = (data?.orders ?? []).filter(o => !only || (only === 'none' ? !o.won_by_id : o.won_by_id === only))
  const startFix = (personId?: string | null) => { setFix(true); setShowOrders(true); setOnly(personId ?? null); setPicked(new Set()); setMsg(null) }
  const togglePick = (id: string) => setPicked(p => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n })
  const applyFix = async () => {
    setMsg(null)
    if (!to2) { setMsg({ ok: false, text: 'Choose who actually won these orders.' }); return }
    if (why.trim().length < 3) { setMsg({ ok: false, text: 'Add a short reason (it is kept in the audit log).' }); return }
    setBusy(true)
    const { data: n, error } = await supabase.rpc('set_order_credits_bulk', { p_quotations: Array.from(picked), p_won_by: to2, p_note: why.trim() })
    setBusy(false)
    if (error) { setMsg({ ok: false, text: /set_order_credits_bulk|schema cache/i.test(error.message) ? 'Run the database update first (order_credit_v2.sql in RUN-IN-SUPABASE.sql).' : error.message }); return }
    setMsg({ ok: true, text: `${n} order${n === 1 ? '' : 's'} re-credited. The banner, leaderboard and this table now show the right person.` })
    setPicked(new Set()); setWhy(''); load()
  }
  const showValue = data?.orders.some(o => o.value !== null) ?? false
  const winners = (data?.people ?? []).filter(p => p.won > 0)

  return (
    <div className="bg-white rounded-xl border border-slate-100 shadow-sm">
      <div className="px-5 py-4 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-semibold text-sm text-slate-900 flex items-center gap-1.5"><Trophy size={15} className="text-amber-500" /> {t('Who won the orders ·')} {t(title)}</h2>
          <p className="text-xs text-slate-500">{t('Orders with a job card in this period, credited to the person who closed them, with who brought the lead, did the site visit, prepared the quotation and followed up. Open a quotation to see its full trail or correct the credit.')}</p>
        </div>
        <div className="flex items-center gap-3">
          {canFix && !fix && <button onClick={() => startFix()} className="inline-flex items-center gap-1 text-xs font-semibold text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1 hover:bg-amber-100"><Pencil size={12} /> {t('Correct who won')}</button>}
          {fix && <button onClick={() => { setFix(false); setOnly(null); setPicked(new Set()) }} className="inline-flex items-center gap-1 text-xs text-slate-600 hover:underline"><X size={12} /> {t('Done correcting')}</button>}
          {data && data.orders.length > 0 && <button onClick={() => setShowOrders(v => !v)} className="text-xs text-green-700 hover:underline">{showOrders ? t('Hide orders') : t('Show the {length} orders', { length: String(data.orders.length) })}</button>}
        </div>
      </div>
      {err && <p className="px-5 py-4 text-sm text-red-600">{err}</p>}
      {data && data.orders.length === 0 && <p className="px-5 py-6 text-sm text-slate-400 text-center">{t('No job cards in this period yet.')}</p>}
      {data && data.orders.length > 0 && (
        <>
          {winners.length > 0 && (
            <div className="px-5 pt-4 flex flex-wrap gap-2">
              {winners.slice(0, 3).map((p, i) => (
                <div key={p.id} className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 min-w-[10rem]">
                  <p className="text-sm font-bold text-slate-900">{MEDAL[i]} {p.name}</p>
                  <p className="text-xs text-slate-600">{p.won} {t('order')}{p.won === 1 ? '' : 's'} · {kw(p.kw)}{p.value !== null ? ` · ${inr(p.value)}` : ''}</p>
                </div>
              ))}
            </div>
          )}
          {data.not_credited > 0 && <p className="mx-5 mt-3 text-xs bg-amber-50 text-amber-800 rounded-lg px-3 py-2">{data.not_credited} {t('order')}{t(data.not_credited === 1 ? ' has' : 's have')} {t('no one credited (e.g. website enquiries nobody followed up). Open the order and set who won it.')}</p>}
          <div className="overflow-x-auto mt-3"><table className="w-full text-sm">
            <thead className="bg-slate-50 text-xs text-slate-500"><tr>
              {['Person', 'Orders won', 'kW won', ...(showValue ? ['Value won'] : []), 'Leads brought', 'Site visits', 'Quotations prepared', 'Follow-ups'].map(h => <th key={h} className="text-left px-4 py-2 whitespace-nowrap">{t(h)}</th>)}
            </tr></thead>
            <tbody className="divide-y divide-slate-50">
              {data.people.map(p => (
                <tr key={p.id}>
                  <td className="px-4 py-2"><p className="font-medium text-slate-900">{p.name}</p><p className="text-[11px] text-slate-500">{p.designation ?? ''}</p>
                    {canFix && p.won > 0 && <button onClick={() => startFix(p.id)} className="text-[11px] text-amber-700 hover:underline">{t('Check')} {p.won === 1 ? t('this order') : t('these {won} orders', { won: String(p.won) })} →</button>}</td>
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
          {showOrders && fix && (
            <div className="border-t border-amber-200 bg-amber-50/60 px-5 py-3 space-y-2 text-sm">
              <p className="font-semibold text-slate-900">{t('Correct who won')}</p>
              <p className="text-xs text-slate-600">{t('Tick the orders that were credited to the wrong person, choose who really closed them, give a reason and press')} <b>{t('Re-credit')}</b>{t('. “Why” shows how the portal chose the person automatically. Each change goes in the audit log; the new person is told.')}</p>
              <div className="flex flex-wrap items-end gap-2">
                <label className="text-xs text-slate-600">{t('Show')}
                  <select value={only ?? ''} onChange={e => { setOnly(e.target.value || null); setPicked(new Set()) }} className="block mt-1 border border-slate-200 rounded-lg px-2 py-1.5 text-sm bg-white">
                    <option value="">{t('All orders')}</option>
                    {data.people.filter(p => p.won > 0).map(p => <option key={p.id} value={p.id}>{t('Won by')} {p.name} ({p.won})</option>)}
                    {data.not_credited > 0 && <option value="none">{t('Not credited (')}{data.not_credited})</option>}
                  </select></label>
                <label className="text-xs text-slate-600">{t('Actually won by')}
                  <select value={to2} onChange={e => setTo2(e.target.value)} className="block mt-1 border border-slate-200 rounded-lg px-2 py-1.5 text-sm bg-white min-w-[12rem]">
                    <option value="">{t('Choose…')}</option>
                    {staff.map(p => <option key={p.id} value={p.id}>{p.full_name}</option>)}
                  </select></label>
                <label className="text-xs text-slate-600 flex-1 min-w-[14rem]">{t('Reason')}
                  <input value={why} onChange={e => setWhy(e.target.value)} maxLength={300} placeholder={t('e.g. closed by the BDM at the site meeting')}
                    className="block w-full mt-1 border border-slate-200 rounded-lg px-2 py-1.5 text-sm bg-white" /></label>
                <button onClick={applyFix} disabled={busy || picked.size === 0} className="bg-green-600 hover:bg-green-700 text-white text-xs font-semibold px-4 py-2 rounded-lg disabled:opacity-50">
                  {busy ? t('Saving…') : t('Re-credit {v1} order{v2}', { v1: String(picked.size || ''), v2: String(picked.size === 1 ? '' : 's') })}</button>
              </div>
              {msg && <p className={`text-xs ${msg.ok ? 'text-emerald-700' : 'text-red-600'}`}>{msg.text}</p>}
            </div>
          )}
          {showOrders && (
            <div className="overflow-x-auto border-t border-slate-100"><table className="w-full text-sm">
              <thead className="bg-slate-50 text-xs text-slate-500"><tr>
                {fix && <th className="px-3 py-2 w-8"><input type="checkbox" aria-label={t('Tick all shown')} checked={shown.length > 0 && shown.every(o => picked.has(o.quotation_id))}
                  onChange={e => setPicked(e.target.checked ? new Set(shown.map(o => o.quotation_id)) : new Set())} /></th>}
                {['Job card', 'Customer', 'kW', ...(showValue ? ['Value'] : []), 'Won by', ...(canFix ? ['Why'] : []), 'Lead by', 'Date'].map(h => <th key={h} className="text-left px-4 py-2">{t(h)}</th>)}
              </tr></thead>
              <tbody className="divide-y divide-slate-50">
                {shown.map(o => (
                  <tr key={o.quotation_id} className={picked.has(o.quotation_id) ? 'bg-amber-50/70' : ''}>
                    {fix && <td className="px-3 py-2"><input type="checkbox" aria-label={t('Tick {v1}', { v1: String(o.job_number ?? '') })} checked={picked.has(o.quotation_id)} onChange={() => togglePick(o.quotation_id)} /></td>}
                    <td className="px-4 py-2"><Link href={`/staff/quotations/${o.quotation_id}`} className="text-green-700 hover:underline font-medium">{o.job_number}</Link></td>
                    <td className="px-4 py-2">{o.customer}</td>
                    <td className="px-4 py-2 tabular-nums">{o.kw ? kw(o.kw) : '–'}</td>
                    {showValue && <td className="px-4 py-2 tabular-nums">{o.value ? inr(o.value) : '–'}</td>}
                    <td className="px-4 py-2 font-medium">{o.won_by ?? <span className="text-amber-700">{t('Not credited')}</span>}{o.won_by && !o.auto && <span className="ml-1 text-[10px] text-slate-400">{t('(set)')}</span>}</td>
                    {canFix && <td className="px-4 py-2 text-xs text-slate-500 max-w-[14rem]">{o.auto ? <span className="inline-block rounded bg-slate-100 px-1.5 py-0.5">{t('Auto:')} {o.why ?? t('automatic')}</span> : (o.why ?? t('Set by a manager'))}</td>}
                    <td className="px-4 py-2 text-slate-600">{o.lead_by ?? '—'}</td>
                    <td className="px-4 py-2 text-slate-500 whitespace-nowrap">{new Date(o.at.slice(0, 10) + 'T00:00:00Z').toLocaleDateString(loc, { timeZone: 'UTC', day: '2-digit', month: 'short' })}</td>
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
