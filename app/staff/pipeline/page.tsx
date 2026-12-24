'use client'

// Pipeline review: the weekly review, the weighted forecast and sales KPIs / velocity
// (supabase/pipeline_forecast_v1.sql). For the CEO, admin managers and the Business Development Manager.
import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { Loader2, CheckCircle2, AlertTriangle } from 'lucide-react'
import Header from '@/components/staff/Header'
import { createClient } from '@/lib/supabase/client'
import { isManager } from '@/lib/workflow'
import { lostLabel, SOURCE_LABELS } from '@/lib/growth'
import { STAGES, STAGE_LABEL, SEGMENT_LABEL, lakh, monthName, shortDate, type DealRow } from '@/lib/pipeline'
import { useAutoRefresh } from '@/lib/auto-refresh'
import { useI18n } from '@/lib/i18n'

type Tab = 'week' | 'forecast' | 'kpis'
const CARD = 'bg-white rounded-xl border border-slate-100 shadow-sm'
const TH = 'py-1.5 pr-3 font-medium text-slate-500 text-left'
const TD = 'py-1.5 pr-3'

interface Review {
  today: string; week_start: string; week_end: string; stale_days: Record<string, number>
  stale: DealRow[]; overdue: DealRow[]; closing: DealRow[]; slipped: DealRow[]; no_date: DealRow[]; losses: DealRow[]; wins: DealRow[]
  summary: { open: number; value: number; weighted: number; closing_weighted: number }
  review: { week_start: string; notes: string; done_by_name: string; done_at: string } | null
  past_reviews: { week_start: string; notes: string; done_by_name: string; done_at: string }[]
}
interface Bucket { n: number; value?: number; weighted: number }
interface Forecast {
  today: string; month: string; probs: Record<string, number>; stale_days: Record<string, number>; close_days: number; price_per_kw: number
  calibrated_at: string | null
  target: { min: number; max: number; won: number; days_in_month: number; day_of_month: number }
  totals: { n: number; value: number; weighted: number; expected_jobs: number; estimated: number }
  stages: { stage: string; prob: number; n: number; value: number; weighted: number }[]
  months: { month: string; n: number; value: number; weighted: number; expected_jobs: number; segments: Record<string, Bucket> }[]
  slipped: Bucket; no_date: Bucket; later: Bucket; segments: Record<string, Bucket>
  calibration: { months_of_history: number; closed: number; ready: boolean; stages: { stage: string; reached: number; won: number; rate: number | null }[] }
  top: { id: string; number: string; customer: string; stage: string; value: number; prob: number; weighted: number; close: string; hot: boolean; grade: string | null }[]
}
interface Kpis {
  won: number; lost: number; win_rate: number | null; won_value: number; avg_deal: number | null; per_kw: number | null
  avg_cycle: number | null; median_cycle: number | null; open: number; open_value: number; velocity_day: number | null
  by_source: { source: string; leads: number; won: number; lost: number; open: number; win_rate: number | null; won_value: number }[]
  lost_reasons: { code: string; n: number }[]
  trend: { month: string; won: number; lost: number; value: number; per_kw: number | null; cycle: number | null }[]
  people: { id: string; name: string; open: number; open_value: number; weighted: number; won: number; lost: number; won_value: number; overdue: number }[]
}

function Tile({ k, v, s, tone }: { k: string; v: string; s?: string; tone?: string }) {
  return <div className={`rounded-xl px-4 py-3 ${tone ?? 'bg-white border border-slate-100 shadow-sm'}`}>
    <p className="text-[11px] text-slate-500">{k}</p><p className="text-xl font-bold text-slate-900 tabular-nums">{v}</p>{s && <p className="text-[11px] text-slate-500">{s}</p>}</div>
}

function Deals({ title, hint, rows, extra, empty }: { title: string; hint?: string; rows: DealRow[]; extra?: (r: DealRow) => React.ReactNode; empty: string }) {
  const { t } = useI18n()
  return (
    <div className={CARD}>
      <div className="px-5 py-3 border-b border-slate-100 flex items-baseline gap-2 flex-wrap">
        <h3 className="font-semibold text-sm">{t(title)}</h3><span className={`text-xs font-bold ${rows.length ? 'text-amber-700' : 'text-slate-400'}`}>{rows.length}</span>
        {hint && <span className="text-[11px] text-slate-400">{t(hint)}</span>}
      </div>
      {rows.length === 0 ? <p className="px-5 py-4 text-sm text-slate-400">{empty}</p> : (
        <div className="overflow-x-auto"><table className="w-full text-xs">
          <thead><tr className="border-b border-slate-100"><th className={`${TH} pl-5`}>{t('Customer')}</th><th className={TH}>{t('Stage')}</th><th className={`${TH} text-right`}>{t('Value')}</th><th className={`${TH} text-right`}>{t('Chance')}</th><th className={TH}>{t('Owner')}</th><th className={TH}>{t('Detail')}</th></tr></thead>
          <tbody>{rows.map(r => (
            <tr key={r.id} className="border-b border-slate-50 hover:bg-slate-50">
              <td className={`${TD} pl-5`}><Link href={`/staff/quotations/${r.id}`} className="font-medium text-green-800 hover:underline">{r.customer}</Link>
                <span className="block text-[10px] text-slate-400 font-mono">{r.number}{r.hot ? ' · 🔥' : ''}{r.grade ? t(' · grade {grade}', { grade: String(r.grade) }) : ''}</span></td>
              <td className={`${TD} text-slate-600`}>{t(STAGE_LABEL[r.stage] ?? r.stage)}</td>
              <td className={`${TD} text-right tabular-nums`}>{lakh(r.value)}</td>
              <td className={`${TD} text-right tabular-nums text-slate-600`}>{r.prob}%</td>
              <td className={`${TD} text-slate-600`}>{r.owner ?? '—'}</td>
              <td className={`${TD} text-slate-700`}>{extra?.(r)}</td>
            </tr>))}</tbody>
        </table></div>
      )}
    </div>
  )
}

export default function PipelinePage() {
  const { t: tr } = useI18n()
  const supabase = createClient()
  const [ok, setOk] = useState<boolean | null>(null)
  const [isCeo, setIsCeo] = useState(false)
  const [tab, setTab] = useState<Tab>('week')
  const [rv, setRv] = useState<Review | null>(null)
  const [fc, setFc] = useState<Forecast | null>(null)
  const [kp, setKp] = useState<Kpis | null>(null)
  const [days, setDays] = useState(90)
  const [err, setErr] = useState('')
  const [notes, setNotes] = useState('')
  const [busy, setBusy] = useState(false)
  const [cfg, setCfg] = useState<{ probs: Record<string, string>; stale: Record<string, string>; close: string; price: string } | null>(null)

  useEffect(() => {
    (async () => {
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) return setOk(false)
      const { data: me } = await supabase.from('profiles').select('role, allocation_level').eq('id', user.id).single()
      setIsCeo(me?.role === 'admin')
      setOk(isManager(me?.role) || me?.allocation_level === 'bdm')
    })()
  }, [])

  const fail = (m: string) => setErr(/function|does not exist/i.test(m) ? 'Run supabase/pipeline_forecast_v1.sql in Supabase to turn this page on.' : m)
  const loadWeek = useCallback(async () => {
    const { data, error } = await supabase.rpc('pipeline_review', {})
    if (error) return fail(error.message)
    setRv(data as Review); setNotes((data as Review).review?.notes ?? '')
  }, [])
  const loadForecast = useCallback(async () => {
    const { data, error } = await supabase.rpc('sales_forecast', { p_months: 4 })
    if (error) return fail(error.message)
    setFc(data as Forecast)
  }, [])
  const loadKpis = useCallback(async () => {
    const to = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10)
    const from = new Date(Date.now() + 330 * 60000 - days * 86400000).toISOString().slice(0, 10)
    const { data, error } = await supabase.rpc('sales_kpis', { p_from: from, p_to: to })
    if (error) return fail(error.message)
    setKp(data as Kpis)
  }, [days])
  useEffect(() => {
    if (!ok) return
    setErr('')
    if (tab === 'week') loadWeek(); else if (tab === 'forecast') loadForecast(); else loadKpis()
  }, [ok, tab, loadWeek, loadForecast, loadKpis])
  useAutoRefresh(() => { if (ok) return tab === 'week' ? loadWeek() : tab === 'forecast' ? loadForecast() : loadKpis() })

  const saveReview = async () => {
    if (!rv) return
    setBusy(true)
    const { error } = await supabase.rpc('save_pipeline_review', { p_week: rv.today, p_notes: notes })
    setBusy(false)
    if (error) return setErr(error.message)
    loadWeek()
  }
  const openCfg = (useReal = false) => {
    if (!fc) return
    const real = Object.fromEntries(fc.calibration.stages.map(s => [s.stage, s.rate]))
    setCfg({
      probs: Object.fromEntries(STAGES.map(s => [s, String(useReal && real[s] != null ? real[s] : fc.probs[s] ?? 0)])),
      stale: Object.fromEntries(STAGES.map(s => [s, String(fc.stale_days[s] ?? 7)])),
      close: String(fc.close_days ?? 30), price: String(fc.price_per_kw ?? 55000),
    })
  }
  const saveCfg = async (calibrated: boolean) => {
    if (!cfg) return
    setBusy(true)
    const num = (o: Record<string, string>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Number(v)]))
    const { error } = await supabase.rpc('set_forecast_settings', { p_probs: num(cfg.probs), p_stale: num(cfg.stale),
      p_close_days: Number(cfg.close), p_price: Number(cfg.price), p_calibrated: calibrated })
    setBusy(false)
    if (error) return setErr(error.message)
    setCfg(null); loadForecast()
  }

  if (ok === null) return <div className="flex items-center justify-center h-screen"><Loader2 className="animate-spin text-green-600" /></div>
  if (!ok) return <div className="p-10 text-center text-slate-500">{tr('The pipeline review is for the CEO, the admin managers and the Business Development Manager.')}</div>

  const tabs: [Tab, string][] = [['week', 'This week'], ['forecast', 'Forecast'], ['kpis', 'KPIs & velocity']]
  return (
    <div className="flex flex-col min-h-screen bg-slate-50">
      <Header title="Pipeline review" subtitle="Weekly review · weighted forecast · win rate, deal size and sales velocity" />
      <div className="flex-1 p-4 sm:p-6 max-w-6xl mx-auto w-full space-y-5">
        <div className="flex gap-1 bg-white border border-slate-100 rounded-xl p-1 w-fit shadow-sm" role="tablist">
          {tabs.map(([k, l]) => (
            <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)}
              className={`px-4 py-1.5 rounded-lg text-sm font-semibold ${tab === k ? 'bg-green-700 text-white' : 'text-slate-600 hover:bg-slate-100'}`}>{tr(l)}</button>
          ))}
        </div>
        {err && <p className="text-sm text-red-600 bg-red-50 rounded-lg px-4 py-2">{err}</p>}

        {/* ── THIS WEEK ── */}
        {tab === 'week' && (!rv ? <Loader2 className="animate-spin text-green-600" /> : (
          <>
            <p className="text-sm text-slate-600">{tr('Week of')} <b>{shortDate(rv.week_start)}</b> – {shortDate(rv.week_end)}{tr('. Go through each list with the team, agree the next step for every deal, then record the review below.')}</p>
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <Tile k="Open deals" v={String(rv.summary.open)} s={`${lakh(rv.summary.value)} before GST`} />
              <Tile k="Weighted pipeline" v={lakh(rv.summary.weighted)} s="value × win chance" />
              <Tile k="Weighted, closing this month" v={lakh(rv.summary.closing_weighted)} />
              <Tile k="This week's review" v={rv.review ? 'Done' : 'Not yet'} s={rv.review ? `${rv.review.done_by_name} · ${shortDate(rv.review.done_at)}` : 'record it below'}
                tone={rv.review ? 'bg-emerald-50 border border-emerald-200' : 'bg-amber-50 border border-amber-200'} />
            </div>
            <Deals title={tr('Follow-ups overdue')} rows={rv.overdue} empty={tr('No overdue follow-ups. 👏')}
              extra={r => <span className="text-red-600 font-semibold">{r.days_overdue} {tr('day')}{r.days_overdue === 1 ? '' : 's'} {tr('late')}</span>} />
            <Deals title={tr('Stale deals')} hint={tr('stuck in a stage longer than the limit')} rows={rv.stale} empty={tr('Nothing stuck.')}
              extra={r => <span>{r.days_in_stage} {tr('days in stage (limit')} {rv.stale_days[r.stage] ?? '—'}{tr(') · last touched')} {r.idle_days}{tr('d ago')}</span>} />
            <Deals title={tr('Closing this month')} hint={tr('by weighted value')} rows={rv.closing} empty={tr('No deals expected to close this month — set close dates on quotations with customers.')}
              extra={r => <span>{tr('closes')} {shortDate(r.close)} {tr('· weighted')} {lakh(r.weighted)}{r.slips ? tr(' · moved {slips}×', { slips: String(r.slips) }) : ''}</span>} />
            <Deals title={tr('Close date has passed')} hint={tr('still open — win it, lose it or move the date')} rows={rv.slipped} empty={tr('None.')}
              extra={r => <span className="text-red-600">{tr('was')} {shortDate(r.close)}{r.slips ? tr(' · moved {slips}×', { slips: String(r.slips) }) : ''}</span>} />
            <Deals title={tr('With the customer but no close date')} rows={rv.no_date} empty={tr('Every quotation with a customer has a close date.')}
              extra={() => <span className="text-amber-700">{tr('open it and set a close date')}</span>} />
            <Deals title={tr('New losses (last 7 days)')} rows={rv.losses} empty={tr('No losses this week.')}
              extra={r => <span><b>{lostLabel(r.reason ?? null)}</b>{r.note ? ` — ${r.note}` : ''}{r.lost_by ? ` · ${r.lost_by}` : ''}</span>} />
            <Deals title={tr('Wins (last 7 days)')} rows={rv.wins} empty={tr('No job cards this week yet.')}
              extra={r => <span className="text-emerald-700 font-semibold">{r.job_number ?? tr('job card')} · {shortDate(r.won_at ?? null)}</span>} />

            <div className={`${CARD} p-5 space-y-3`}>
              <h3 className="font-semibold text-sm flex items-center gap-2">{rv.review ? <CheckCircle2 size={16} className="text-emerald-600" /> : <AlertTriangle size={16} className="text-amber-600" />} {tr('Record this week\'s review')}</h3>
              <textarea value={notes} onChange={e => setNotes(e.target.value)} rows={3} maxLength={3000}
                placeholder={tr('Main decisions: which deals to push, which to drop, who does what by when')}
                className="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm" />
              <button onClick={saveReview} disabled={busy} className="px-4 py-2 rounded-lg bg-green-700 text-white text-sm font-semibold hover:bg-green-800 disabled:opacity-50">
                {tr(rv.review ? 'Update review notes' : 'Mark review done')}</button>
              {rv.past_reviews.length > 0 && (
                <ul className="text-xs text-slate-600 space-y-1 border-t border-slate-100 pt-3">
                  {rv.past_reviews.map(p => <li key={p.week_start}><b>{tr('Week of')} {shortDate(p.week_start)}</b> · {p.done_by_name}: {p.notes}</li>)}
                </ul>
              )}
            </div>
          </>
        ))}

        {/* ── FORECAST ── */}
        {tab === 'forecast' && (!fc ? <Loader2 className="animate-spin text-green-600" /> : (() => {
          const thisMonth = fc.months[0]
          const expected = Math.round((fc.target.won + (thisMonth?.expected_jobs ?? 0)) * 10) / 10
          const status = expected >= fc.target.max ? ['bg-emerald-50 border-emerald-200', 'On track for the maximum'] : expected >= fc.target.min ? ['bg-sky-50 border-sky-200', 'On track for the minimum'] : ['bg-amber-50 border-amber-200', `Short of the minimum by ${Math.max(0, Math.ceil(fc.target.min - expected))}`]
          const maxW = Math.max(1, ...fc.months.map(m => m.weighted))
          return (
            <>
              <div className={`rounded-xl border p-5 ${status[0]}`}>
                <p className="text-xs text-slate-600">{monthName(fc.month)} {tr('· job cards')}</p>
                <p className="text-3xl font-bold text-slate-900 tabular-nums">{expected} <span className="text-base font-semibold text-slate-600">{tr('expected')}</span></p>
                <p className="text-sm text-slate-700">{fc.target.won} {tr('won so far +')} {thisMonth?.expected_jobs ?? 0} {tr('expected from')} {thisMonth?.n ?? 0} {tr('deals due to close this month · target')} {fc.target.min}–{fc.target.max} · <b>{status[1]}</b></p>
                <p className="text-[11px] text-slate-500 mt-1">{tr('Expected = Σ win chance of each deal with a close date this month. Deals without a close date are not counted.')}</p>
              </div>
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <Tile k="Open pipeline" v={lakh(fc.totals.value)} s={`${fc.totals.n} deals, before GST`} />
                <Tile k="Weighted forecast" v={lakh(fc.totals.weighted)} s="Σ value × win chance" />
                <Tile k="Close date passed" v={String(fc.slipped.n)} s={`${lakh(fc.slipped.weighted)} weighted`} />
                <Tile k="No close date" v={String(fc.no_date.n)} s={`${lakh(fc.no_date.weighted)} weighted`} />
              </div>

              <div className={`${CARD} p-5`}>
                <h3 className="font-semibold text-sm mb-3">{tr('Forecast by expected close month')}</h3>
                <div className="overflow-x-auto"><table className="w-full text-xs">
                  <thead><tr className="border-b border-slate-100"><th className={TH}>{tr('Month')}</th><th className={`${TH} text-right`}>{tr('Deals')}</th><th className={`${TH} text-right`}>{tr('Value')}</th><th className={`${TH} w-1/3`}>{tr('Weighted')}</th><th className={`${TH} text-right`}>{tr('Expected job cards')}</th><th className={TH}>{tr('Home · C&I · Agri (weighted)')}</th></tr></thead>
                  <tbody>
                    {fc.months.map(m => (
                      <tr key={m.month} className="border-b border-slate-50">
                        <td className={`${TD} font-medium`}>{monthName(m.month)}</td>
                        <td className={`${TD} text-right tabular-nums`}>{m.n}</td>
                        <td className={`${TD} text-right tabular-nums`}>{lakh(m.value)}</td>
                        <td className={TD}><div className="flex items-center gap-2"><span className="h-2.5 rounded-r bg-green-700" style={{ width: `${(70 * m.weighted) / maxW}%`, minWidth: m.weighted ? 2 : 0 }} /><span className="tabular-nums font-semibold">{lakh(m.weighted)}</span></div></td>
                        <td className={`${TD} text-right tabular-nums font-semibold`}>{m.expected_jobs}</td>
                        <td className={`${TD} text-slate-600`}>{['home', 'ci', 'agri'].map(s => lakh(m.segments[s]?.weighted ?? 0)).join(' · ')}</td>
                      </tr>
                    ))}
                    <tr className="text-slate-500"><td className={TD}>{tr('Later')}</td><td className={`${TD} text-right`}>{fc.later.n}</td><td className={TD} /><td className={TD}>{lakh(fc.later.weighted)}</td><td className={TD} /><td className={TD} /></tr>
                  </tbody>
                </table></div>
                <p className="text-[11px] text-slate-400 mt-2">{tr('Whole pipeline:')} {Object.entries(fc.segments).map(([k, b]) => `${SEGMENT_LABEL[k] ?? k} ${b.n} deals, ${lakh(b.weighted)} weighted`).join(' · ') || '—'}.
                  {fc.totals.estimated > 0 && tr(' {estimated} deal values are estimated at {v2}/kW until priced.', { estimated: String(fc.totals.estimated), v2: String(lakh(fc.price_per_kw)) })}</p>
              </div>

              <div className="grid lg:grid-cols-2 gap-5">
                <div className={`${CARD} p-5`}>
                  <h3 className="font-semibold text-sm mb-3">{tr('Pipeline by stage')}</h3>
                  <table className="w-full text-xs">
                    <thead><tr className="border-b border-slate-100"><th className={TH}>{tr('Stage')}</th><th className={`${TH} text-right`}>{tr('Win chance')}</th><th className={`${TH} text-right`}>{tr('Deals')}</th><th className={`${TH} text-right`}>{tr('Value')}</th><th className={`${TH} text-right`}>{tr('Weighted')}</th></tr></thead>
                    <tbody>{fc.stages.map(s => (
                      <tr key={s.stage} className="border-b border-slate-50"><td className={TD}>{tr(STAGE_LABEL[s.stage])}</td><td className={`${TD} text-right`}>{s.prob}%</td>
                        <td className={`${TD} text-right tabular-nums`}>{s.n}</td><td className={`${TD} text-right tabular-nums`}>{lakh(s.value)}</td><td className={`${TD} text-right tabular-nums font-semibold`}>{lakh(s.weighted)}</td></tr>))}</tbody>
                  </table>
                </div>
                <div className={`${CARD} p-5`}>
                  <h3 className="font-semibold text-sm mb-3">{tr('Biggest deals due this month')}</h3>
                  {fc.top.length === 0 ? <p className="text-sm text-slate-400">{tr('No close dates this month yet.')}</p> : (
                    <ul className="text-xs divide-y divide-slate-50">{fc.top.map(t => (
                      <li key={t.id} className="py-1.5 flex items-center gap-2">
                        <Link href={`/staff/quotations/${t.id}`} className="font-medium text-green-800 hover:underline truncate">{t.customer}</Link>
                        <span className="text-slate-400">{t.hot ? '🔥' : ''}{t.grade ? ` ${t.grade}` : ''}</span>
                        <span className="ml-auto tabular-nums text-slate-600">{lakh(t.value)} × {t.prob}% = <b className="text-slate-900">{lakh(t.weighted)}</b></span>
                        <span className={`w-14 text-right ${t.close < fc.today ? 'text-red-600' : 'text-slate-500'}`}>{shortDate(t.close)}</span>
                      </li>))}</ul>
                  )}
                </div>
              </div>

              <div className={`${CARD} p-5 space-y-3`}>
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="font-semibold text-sm">{tr('Are the win chances right?')}</h3>
                  <span className={`text-[11px] px-2 py-0.5 rounded-full ${fc.calibration.ready ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-100 text-slate-600'}`}>
                    {fc.calibration.ready ? tr('Enough history to recalibrate') : tr('{months_of_history} of 6 months of history · {closed} closed deals (need 10)', { months_of_history: String(fc.calibration.months_of_history), closed: String(fc.calibration.closed) })}</span>
                  {fc.calibrated_at && <span className="text-[11px] text-slate-400">{tr('last set from real history')} {shortDate(fc.calibrated_at)}</span>}
                  {isCeo && !cfg && <span className="ml-auto flex gap-2">
                    <button onClick={() => openCfg(false)} className="text-xs font-semibold text-green-700 hover:underline">{tr('Edit settings')}</button>
                    <button onClick={() => openCfg(true)} disabled={!fc.calibration.ready} title={tr(fc.calibration.ready ? '' : 'Wait for 6 months and 10 closed deals')}
                      className="text-xs font-semibold px-2.5 py-1 rounded-lg bg-green-700 text-white disabled:opacity-40">{tr('Use real win rates')}</button></span>}
                </div>
                <table className="w-full text-xs">
                  <thead><tr className="border-b border-slate-100"><th className={TH}>{tr('Stage reached')}</th><th className={`${TH} text-right`}>{tr('Chance used now')}</th><th className={`${TH} text-right`}>{tr('Closed deals that reached it (12 months)')}</th><th className={`${TH} text-right`}>{tr('Won')}</th><th className={`${TH} text-right`}>{tr('Real win rate')}</th></tr></thead>
                  <tbody>{fc.calibration.stages.map(s => (
                    <tr key={s.stage} className="border-b border-slate-50"><td className={TD}>{tr(STAGE_LABEL[s.stage])}</td><td className={`${TD} text-right`}>{fc.probs[s.stage]}%</td>
                      <td className={`${TD} text-right tabular-nums`}>{s.reached}</td><td className={`${TD} text-right tabular-nums`}>{s.won}</td>
                      <td className={`${TD} text-right font-semibold ${s.rate != null && Math.abs(s.rate - fc.probs[s.stage]) >= 15 ? 'text-amber-700' : ''}`}>{s.rate == null ? '—' : `${s.rate}%`}</td></tr>))}</tbody>
                </table>
                <p className="text-[11px] text-slate-400">{tr('Start with the default chances. After 6 months, compare them with the real win rate of deals that reached each stage and use the real numbers (amber = more than 15 points apart).')}</p>
                {cfg && (
                  <div className="border-t border-slate-100 pt-3 space-y-3">
                    <div className="overflow-x-auto"><table className="text-xs">
                      <thead><tr><th className={TH}>{tr('Stage')}</th><th className={TH}>{tr('Win chance %')}</th><th className={TH}>{tr('Stale after (days)')}</th></tr></thead>
                      <tbody>{STAGES.map(s => (
                        <tr key={s}><td className={TD}>{tr(STAGE_LABEL[s])}</td>
                          <td className={TD}><input type="number" min={0} max={100} value={cfg.probs[s]} onChange={e => setCfg({ ...cfg, probs: { ...cfg.probs, [s]: e.target.value } })} className="w-20 border border-slate-200 rounded px-2 py-1" aria-label={tr('{v1} win chance', { v1: String(STAGE_LABEL[s]) })} /></td>
                          <td className={TD}><input type="number" min={1} max={90} value={cfg.stale[s]} onChange={e => setCfg({ ...cfg, stale: { ...cfg.stale, [s]: e.target.value } })} className="w-20 border border-slate-200 rounded px-2 py-1" aria-label={tr('{v1} stale days', { v1: String(STAGE_LABEL[s]) })} /></td></tr>))}</tbody>
                    </table></div>
                    <div className="flex flex-wrap gap-4 text-xs text-slate-600">
                      <label>{tr('Default close date after sharing (days)')} <input type="number" value={cfg.close} onChange={e => setCfg({ ...cfg, close: e.target.value })} className="ml-1 w-20 border border-slate-200 rounded px-2 py-1" /></label>
                      <label>{tr('₹ per kW for unpriced deals (before GST)')} <input type="number" value={cfg.price} onChange={e => setCfg({ ...cfg, price: e.target.value })} className="ml-1 w-28 border border-slate-200 rounded px-2 py-1" /></label>
                    </div>
                    <div className="flex gap-2">
                      <button onClick={() => saveCfg(false)} disabled={busy} className="px-4 py-2 rounded-lg bg-green-700 text-white text-sm font-semibold disabled:opacity-50">{tr('Save')}</button>
                      {fc.calibration.ready && <button onClick={() => saveCfg(true)} disabled={busy} className="px-4 py-2 rounded-lg bg-emerald-50 text-emerald-800 text-sm font-semibold border border-emerald-200">{tr('Save as recalibrated')}</button>}
                      <button onClick={() => setCfg(null)} className="px-3 py-2 rounded-lg text-sm text-slate-600 hover:bg-slate-100">{tr('Cancel')}</button>
                    </div>
                  </div>
                )}
              </div>
            </>
          )
        })())}

        {/* ── KPIs ── */}
        {tab === 'kpis' && (
          <>
            <div className="flex gap-1 flex-wrap">
              {[['30 days', 30], ['90 days', 90], ['6 months', 182], ['12 months', 365]].map(([l, d]) => (
                <button key={l} onClick={() => setDays(Number(d))} className={`px-3 py-1 rounded-full text-xs font-semibold ${days === d ? 'bg-green-700 text-white' : 'bg-white border border-slate-200 text-slate-600'}`}>{tr(String(l))}</button>
              ))}
            </div>
            {!kp ? <Loader2 className="animate-spin text-green-600" /> : (
              <>
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                  <Tile k="Win rate" v={kp.win_rate == null ? '—' : `${kp.win_rate}%`} s={`${kp.won} won · ${kp.lost} lost`} />
                  <Tile k="Average deal" v={lakh(kp.avg_deal)} s={`${lakh(kp.won_value)} won, before GST`} />
                  <Tile k="Average ₹ per kW" v={kp.per_kw ? lakh(kp.per_kw) : '—'} s="won deals, before GST" />
                  <Tile k="Sales cycle" v={kp.avg_cycle == null ? '—' : `${kp.avg_cycle} days`} s={kp.median_cycle == null ? 'enquiry → job card' : `median ${kp.median_cycle} days · enquiry → job card`} />
                </div>
                <div className="rounded-xl border border-green-200 bg-green-50 p-5">
                  <p className="text-xs text-green-900 font-semibold">{tr('Sales velocity')}</p>
                  <p className="text-3xl font-bold text-slate-900 tabular-nums">{kp.velocity_day == null ? '—' : tr('{v1} / day', { v1: String(lakh(kp.velocity_day)) })}
                    {kp.velocity_day != null && <span className="text-base font-semibold text-slate-600"> · {lakh(kp.velocity_day * 30)} {tr('/ month')}</span>}</p>
                  <p className="text-sm text-slate-700 mt-1">{kp.open} {tr('open deals ×')} {lakh(kp.avg_deal)} {tr('average deal ×')} {kp.win_rate ?? '—'}{tr('% win rate ÷')} {kp.avg_cycle ?? '—'} {tr('days')}</p>
                  <p className="text-[11px] text-slate-500 mt-1">{tr('To raise it: more qualified deals, a bigger average deal (₹/kW, batteries, upgrades), a higher win rate, or a shorter cycle (faster site visits and approvals).')}</p>
                </div>

                <div className={`${CARD} p-5`}>
                  <h3 className="font-semibold text-sm mb-3">{tr('Last 6 months')}</h3>
                  <div className="overflow-x-auto"><table className="w-full text-xs">
                    <thead><tr className="border-b border-slate-100"><th className={TH}>{tr('Month')}</th><th className={`${TH} text-right`}>{tr('Won')}</th><th className={`${TH} text-right`}>{tr('Lost')}</th><th className={`${TH} text-right`}>{tr('Win rate')}</th><th className={`${TH} text-right`}>{tr('Value won')}</th><th className={`${TH} text-right`}>{tr('₹ / kW')}</th><th className={`${TH} text-right`}>{tr('Cycle (days)')}</th></tr></thead>
                    <tbody>{kp.trend.map(t => (
                      <tr key={t.month} className="border-b border-slate-50"><td className={TD}>{monthName(t.month)}</td><td className={`${TD} text-right`}>{t.won}</td><td className={`${TD} text-right`}>{t.lost}</td>
                        <td className={`${TD} text-right font-semibold`}>{t.won + t.lost ? `${Math.round((100 * t.won) / (t.won + t.lost))}%` : '—'}</td>
                        <td className={`${TD} text-right tabular-nums`}>{lakh(t.value)}</td><td className={`${TD} text-right tabular-nums`}>{t.per_kw ? lakh(t.per_kw) : '—'}</td><td className={`${TD} text-right`}>{t.cycle ?? '—'}</td></tr>))}</tbody>
                  </table></div>
                </div>

                <div className="grid lg:grid-cols-2 gap-5">
                  <div className={`${CARD} p-5`}>
                    <h3 className="font-semibold text-sm mb-3">{tr('By lead source')} <span className="font-normal text-slate-400">{tr('(enquiries in the period)')}</span></h3>
                    <table className="w-full text-xs">
                      <thead><tr className="border-b border-slate-100"><th className={TH}>{tr('Source')}</th><th className={`${TH} text-right`}>{tr('Leads')}</th><th className={`${TH} text-right`}>{tr('Won')}</th><th className={`${TH} text-right`}>{tr('Lost')}</th><th className={`${TH} text-right`}>{tr('Win rate')}</th><th className={`${TH} text-right`}>{tr('Value won')}</th></tr></thead>
                      <tbody>{kp.by_source.map(s => (
                        <tr key={s.source} className="border-b border-slate-50"><td className={TD}>{tr(SOURCE_LABELS[s.source] ?? s.source)}</td><td className={`${TD} text-right`}>{s.leads}</td><td className={`${TD} text-right`}>{s.won}</td><td className={`${TD} text-right`}>{s.lost}</td>
                          <td className={`${TD} text-right font-semibold`}>{s.win_rate == null ? '—' : `${s.win_rate}%`}</td><td className={`${TD} text-right tabular-nums`}>{lakh(s.won_value)}</td></tr>))}</tbody>
                    </table>
                  </div>
                  <div className={`${CARD} p-5`}>
                    <h3 className="font-semibold text-sm mb-3">{tr('Why deals were lost')} <span className="font-normal text-slate-400">{tr('(lost in the period)')}</span></h3>
                    {kp.lost_reasons.length === 0 ? <p className="text-sm text-slate-400">{tr('No losses in this period.')}</p> : (
                      <ul className="space-y-2">{kp.lost_reasons.map(r => {
                        const max = Math.max(...kp.lost_reasons.map(x => x.n))
                        return <li key={r.code} className="grid grid-cols-[minmax(0,10rem)_1fr_auto] items-center gap-3 text-xs">
                          <span className="text-slate-700 truncate">{r.code === 'not_given' ? tr('Reason not given') : lostLabel(r.code)}</span>
                          <span className="h-2.5 bg-slate-100 rounded-r"><span className="block h-2.5 bg-green-700 rounded-r" style={{ width: `${(100 * r.n) / max}%` }} /></span>
                          <span className="font-semibold tabular-nums">{r.n}</span></li>
                      })}</ul>
                    )}
                  </div>
                </div>

                <div className={`${CARD} p-5`}>
                  <h3 className="font-semibold text-sm mb-3">{tr('By person')} <span className="font-normal text-slate-400">{tr('(follow-up person, else the quotation preparer)')}</span></h3>
                  <div className="overflow-x-auto"><table className="w-full text-xs">
                    <thead><tr className="border-b border-slate-100"><th className={TH}>{tr('Person')}</th><th className={`${TH} text-right`}>{tr('Open deals')}</th><th className={`${TH} text-right`}>{tr('Open value')}</th><th className={`${TH} text-right`}>{tr('Weighted')}</th><th className={`${TH} text-right`}>{tr('Won')}</th><th className={`${TH} text-right`}>{tr('Lost')}</th><th className={`${TH} text-right`}>{tr('Win rate')}</th><th className={`${TH} text-right`}>{tr('Follow-ups late')}</th></tr></thead>
                    <tbody>{kp.people.map(p => (
                      <tr key={p.id} className="border-b border-slate-50"><td className={`${TD} font-medium`}>{p.name}</td><td className={`${TD} text-right`}>{p.open}</td>
                        <td className={`${TD} text-right tabular-nums`}>{lakh(p.open_value)}</td><td className={`${TD} text-right tabular-nums font-semibold`}>{lakh(p.weighted)}</td>
                        <td className={`${TD} text-right`}>{p.won}</td><td className={`${TD} text-right`}>{p.lost}</td>
                        <td className={`${TD} text-right`}>{p.won + p.lost ? `${Math.round((100 * p.won) / (p.won + p.lost))}%` : '—'}</td>
                        <td className={`${TD} text-right ${p.overdue ? 'text-red-600 font-semibold' : ''}`}>{p.overdue}</td></tr>))}</tbody>
                  </table></div>
                </div>
              </>
            )}
          </>
        )}
      </div>
    </div>
  )
}
