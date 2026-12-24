'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import Header from '@/components/staff/Header'
import { createClient } from '@/lib/supabase/client'
import { inr, STAGES } from '@/lib/workflow'
import { FLAG, CATEGORY_LABEL, indexTone, fmtIndex, type JobSummary } from '@/lib/jobcost'
import { Loader2, Settings2, Info } from 'lucide-react'
import { useAutoRefresh } from '@/lib/auto-refresh'
import { useI18n } from '@/lib/i18n'

// Job costing + Earned Value Management across all job cards (supabase/jobcost_v1.sql).
// For the CEO and staff with "prices and margin" access. Money is in rupees before GST.
const CARD = 'bg-white rounded-xl border border-slate-100 shadow-sm'
const INPUT = 'w-full px-2 py-1.5 border border-slate-200 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-green-500'

interface Settings { labour_rate_hour: number; target_margin_pct: number; cpi_warn: number; spi_warn: number; gst_effective_pct?: number; weights: Record<string, number> }
interface Overview {
  rows: JobSummary[]
  totals: { jobs: number; revenue: number; bac: number; ac: number; ev: number; pv: number; eac: number; cpi: number | null; spi: number | null
    planned_margin: number; forecast_margin: number; estimated_budgets: number; no_costs: number; over_budget: number; behind: number }
  by_category: Record<string, number>
  settings: Settings
}
type Scope = 'active' | 'completed' | 'all'
const FLAG_ORDER: Record<string, number> = { loss: 0, over_budget: 1, behind: 2, no_costs: 3, ok: 4 }

export default function CostingPage() {
  const { t: tr } = useI18n()
  const supabase = createClient()
  const [scope, setScope] = useState<Scope>('active')
  const [d, setD] = useState<Overview | null>(null)
  const [err, setErr] = useState('')
  const [isCeo, setIsCeo] = useState(false)
  const [loading, setLoading] = useState(true)

  const load = useCallback(async () => {
    setLoading(true)
    const { data: { user } } = await supabase.auth.getUser()
    if (user) {
      const { data: prof } = await supabase.from('profiles').select('role').eq('id', user.id).single()
      setIsCeo(prof?.role === 'admin')
    }
    const { data, error } = await supabase.rpc('job_costing_overview', { p_scope: scope })
    if (error) setErr(/job_costing_overview|schema cache|Could not find the function/i.test(error.message)
      ? 'Job costing needs the latest database update (supabase/jobcost_v1.sql). Ask the CEO to run it.' : error.message)
    else { setErr(''); setD(data as Overview) }
    setLoading(false)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope])
  useEffect(() => { load() }, [load])
  useAutoRefresh(load)

  const t = d?.totals
  const rows = [...(d?.rows ?? [])].sort((a, b) => (FLAG_ORDER[a.flag] - FLAG_ORDER[b.flag]) || ((a.cpi ?? 9) - (b.cpi ?? 9)))
  const pct = (a: number, b: number) => (b > 0 ? `${Math.round((a / b) * 1000) / 10}%` : '—')

  return (
    <div className="flex flex-col min-h-screen bg-slate-50">
      <Header title="Job costing" subtitle="Budget vs actual cost and earned value on every job card · before GST" />
      <div className="flex-1 p-4 sm:p-6 max-w-7xl mx-auto w-full space-y-4">
        <div className="flex gap-1 bg-white rounded-xl p-1 border border-slate-100 shadow-sm w-fit">
          {([['active', 'Running jobs'], ['completed', 'Completed'], ['all', 'All']] as [Scope, string][]).map(([k, l]) => (
            <button key={k} onClick={() => setScope(k)} className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${scope === k ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-50'}`}>{tr(l)}</button>))}
        </div>

        {err && <div className="bg-red-50 border border-red-200 text-red-800 rounded-xl p-4 text-sm">{err}</div>}
        {loading && !d && <div className="flex justify-center py-16"><Loader2 className="animate-spin text-green-600" /></div>}

        {d && t && (<>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <Tile label={tr('Revenue · {jobs} jobs', { jobs: String(t.jobs) })} value={inr(t.revenue)} sub={tr('budget {v1}', { v1: String(inr(t.bac)) })} />
            <Tile label={tr('Spent so far')} value={inr(t.ac)} sub={tr('earned value {v1}', { v1: String(inr(t.ev)) })} />
            <Tile label={tr('CPI · SPI (all jobs)')} value={`${fmtIndex(t.cpi)} · ${fmtIndex(t.spi)}`} tone={indexTone(Math.min(t.cpi ?? 1, t.spi ?? 1), 0.9)}
              sub={tr('cost and schedule efficiency')} />
            <Tile label={tr('Margin: planned → forecast')} value={`${pct(t.planned_margin, t.revenue)} → ${pct(t.forecast_margin, t.revenue)}`}
              tone={t.forecast_margin < t.planned_margin * 0.9 ? 'text-red-700' : 'text-slate-900'} sub={`${inr(t.planned_margin)} → ${inr(t.forecast_margin)}`} />
          </div>

          <div className="flex flex-wrap gap-2 text-xs">
            {t.over_budget > 0 && <span className="px-2.5 py-1 rounded-full bg-red-100 text-red-800 font-semibold">{t.over_budget} {tr('over budget or losing money')}</span>}
            {t.behind > 0 && <span className="px-2.5 py-1 rounded-full bg-amber-100 text-amber-800 font-semibold">{t.behind} {tr('behind the milestone plan')}</span>}
            {t.no_costs > 0 && <span className="px-2.5 py-1 rounded-full bg-slate-200 text-slate-700 font-semibold">{t.no_costs} {tr('with work done but no costs entered')}</span>}
            {t.estimated_budgets > 0 && <span className="px-2.5 py-1 rounded-full bg-blue-100 text-blue-800 font-semibold">{t.estimated_budgets} {tr('budgets estimated (no quotation costing)')}</span>}
          </div>

          <div className={`${CARD} overflow-x-auto`}>
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-xs text-slate-500"><tr>
                {['Job card', 'kW', 'Done', 'Budget', 'Spent', 'Forecast cost', 'CPI', 'SPI', 'Margin plan → forecast', ''].map(h => <th key={h} className="text-left px-3 py-2 whitespace-nowrap">{tr(h)}</th>)}
              </tr></thead>
              <tbody className="divide-y divide-slate-100">
                {rows.length === 0 && <tr><td colSpan={10} className="px-3 py-8 text-center text-slate-400">{tr('No job cards here.')}</td></tr>}
                {rows.map(r => (
                  <tr key={r.project_id} className="hover:bg-slate-50">
                    <td className="px-3 py-2"><Link href={`/staff/projects/${r.project_id}`} className="text-green-700 hover:underline font-medium">{r.job_number ?? r.project_number}</Link>
                      <span className="block text-xs text-slate-500 truncate max-w-[220px]">{r.customer_name ?? r.name}</span></td>
                    <td className="px-3 py-2 tabular-nums">{r.capacity_kwp ?? '—'}</td>
                    <td className="px-3 py-2 tabular-nums">{r.pct_complete}%<span className="block text-[11px] text-slate-400">{tr('plan')} {r.pct_planned}%</span></td>
                    <td className="px-3 py-2 tabular-nums">{inr(r.bac)}{r.bac_source !== 'costing' && <span className="block text-[11px] text-slate-400">{tr(r.bac_source === 'estimate' ? 'estimate' : 'set by CEO')}</span>}</td>
                    <td className="px-3 py-2 tabular-nums">{inr(r.ac)}</td>
                    <td className="px-3 py-2 tabular-nums">{inr(r.eac)}</td>
                    <td className={`px-3 py-2 tabular-nums font-semibold ${indexTone(r.cpi, d.settings.cpi_warn)}`}>{fmtIndex(r.cpi)}</td>
                    <td className={`px-3 py-2 tabular-nums font-semibold ${indexTone(r.spi, d.settings.spi_warn)}`}>{fmtIndex(r.spi)}</td>
                    <td className="px-3 py-2 tabular-nums whitespace-nowrap">{r.planned_margin_pct ?? '—'}% → <b className={(r.forecast_margin_pct ?? 0) < (r.planned_margin_pct ?? 0) - 2 ? 'text-red-700' : ''}>{r.forecast_margin_pct ?? '—'}%</b></td>
                    <td className="px-3 py-2"><span className={`px-2 py-0.5 rounded-full text-[11px] font-semibold whitespace-nowrap ${FLAG[r.flag][1]}`}>{FLAG[r.flag][0]}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {Object.keys(d.by_category).length > 0 && (
            <div className={`${CARD} p-4`}>
              <h3 className="font-semibold text-sm mb-2">{tr('Bills entered, by kind')}</h3>
              <div className="flex flex-wrap gap-2 text-sm">
                {Object.entries(d.by_category).sort((a, b) => b[1] - a[1]).map(([k, v]) => <span key={k} className="px-3 py-1.5 rounded-lg bg-slate-50">{tr(CATEGORY_LABEL[k] ?? k)}: <b>{inr(v)}</b></span>)}
              </div>
              <p className="text-[11px] text-slate-400 mt-2">{tr('Labour from attendance is not in this list; it is added per job card from the hours clocked in at the site.')}</p>
            </div>
          )}

          <details className={`${CARD} p-4 text-sm text-slate-600`}>
            <summary className="cursor-pointer font-semibold text-slate-800 flex items-center gap-2"><Info size={15} className="text-green-600" /> {tr('How to use this (Earned Value Management)')}</summary>
            <ul className="mt-2 list-disc pl-5 space-y-1 text-[13px]">
              <li><b>{tr('Budget (BAC)')}</b> {tr('is the quotation costing’s cost before profit. Jobs without a costing use revenue × (1 − target margin) until the CEO sets a budget.')}</li>
              <li><b>{tr('Spent (AC)')}</b> {tr('= bills entered on the job card + attendance hours at the site × the labour rate. Enter bills the same week they come, or CPI looks better than it is.')}</li>
              <li><b>{tr('Earned value')}</b> {tr('= budget × weighted milestones done.')} <b>{tr('CPI')}</b> {tr('below 1: the work done cost more than planned.')} <b>{tr('SPI')}</b> {tr('below 1: behind the milestone dates.')}</li>
              <li><b>{tr('Weekly:')}</b> {tr('open the red and amber jobs first; ask what caused the overrun (rework, extra material, extra trips) and record the lesson.')}</li>
            </ul>
          </details>

          {isCeo && <SettingsCard s={d.settings} onSaved={load} />}
          {isCeo && <LabourRates />}
        </>)}
      </div>
    </div>
  )
}

function Tile({ label, value, sub, tone = 'text-slate-900' }: { label: string; value: string; sub?: string; tone?: string }) {
  const { t } = useI18n()
  return (
    <div className={`${CARD} px-4 py-3`}>
      <p className="text-xs text-slate-500">{t(label)}</p>
      <p className={`text-xl font-bold tabular-nums ${tone}`}>{value}</p>
      {sub && <p className="text-[11px] text-slate-400">{sub}</p>}
    </div>
  )
}

function SettingsCard({ s, onSaved }: { s: Settings; onSaved: () => void }) {
  const { t } = useI18n()
  const supabase = createClient()
  const [open, setOpen] = useState(false)
  const [v, setV] = useState({ labour_rate_hour: String(s.labour_rate_hour ?? 125), target_margin_pct: String(s.target_margin_pct ?? 20), cpi_warn: String(s.cpi_warn ?? 0.95), spi_warn: String(s.spi_warn ?? 0.9) })
  const [w, setW] = useState<Record<string, string>>(Object.fromEntries(STAGES.map(st => [st.code, String(s.weights?.[st.code] ?? 0)])))
  const [msg, setMsg] = useState<{ t: string; ok: boolean } | null>(null)
  const total = Object.values(w).reduce((a, b) => a + (Number(b) || 0), 0)
  const save = async () => {
    const weights = Object.fromEntries(Object.entries(w).filter(([, x]) => Number(x) > 0).map(([k, x]) => [k, Number(x)]))
    const { error } = await supabase.rpc('set_job_costing_settings', { p_data: {
      labour_rate_hour: Number(v.labour_rate_hour), target_margin_pct: Number(v.target_margin_pct), cpi_warn: Number(v.cpi_warn), spi_warn: Number(v.spi_warn), weights } })
    setMsg(error ? { t: error.message, ok: false } : { t: 'Saved', ok: true })
    if (!error) onSaved()
  }
  return (
    <div className={`${CARD} p-4`}>
      <button onClick={() => setOpen(!open)} className="font-semibold text-sm flex items-center gap-2"><Settings2 size={15} className="text-green-600" /> {t('Settings (CEO)')}</button>
      {open && (<div className="mt-3 space-y-3">
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <label className="text-xs text-slate-500">{t('Labour rate (₹ / hour)')}<input type="number" min="0" className={INPUT} value={v.labour_rate_hour} onChange={e => setV({ ...v, labour_rate_hour: e.target.value })} /></label>
          <label className="text-xs text-slate-500">{t('Target margin % (for estimates)')}<input type="number" min="0" max="80" className={INPUT} value={v.target_margin_pct} onChange={e => setV({ ...v, target_margin_pct: e.target.value })} /></label>
          <label className="text-xs text-slate-500">{t('Warn when CPI below')}<input type="number" step="0.01" min="0.5" max="1.2" className={INPUT} value={v.cpi_warn} onChange={e => setV({ ...v, cpi_warn: e.target.value })} /></label>
          <label className="text-xs text-slate-500">{t('Warn when SPI below')}<input type="number" step="0.01" min="0.5" max="1.2" className={INPUT} value={v.spi_warn} onChange={e => setV({ ...v, spi_warn: e.target.value })} /></label>
        </div>
        <div>
          <p className="text-xs text-slate-500 mb-1">{t('Milestone weights for earned value: how much of the job’s cost each milestone stands for (total')} {total}{t('; only the ratio matters, 0 = not counted).')}</p>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
            {STAGES.map(st => (
              <label key={st.code} className="text-[11px] text-slate-500">{st.name}
                <input type="number" min="0" max="100" className={INPUT} value={w[st.code]} onChange={e => setW({ ...w, [st.code]: e.target.value })} /></label>))}
          </div>
        </div>
        <div className="flex items-center gap-3">
          <button onClick={save} className="px-4 py-2 bg-slate-900 text-white rounded-lg text-xs font-semibold">{t('Save settings')}</button>
          {msg && <span className={`text-xs ${msg.ok ? 'text-green-700' : 'text-red-700'}`}>{msg.t}</span>}
        </div>
      </div>)}
    </div>
  )
}

function LabourRates() {
  const { t } = useI18n()
  const supabase = createClient()
  const [open, setOpen] = useState(false)
  const [rows, setRows] = useState<{ id: string; name: string; designation: string | null; rate: number | null }[] | null>(null)
  const [edit, setEdit] = useState<Record<string, string>>({})
  const [msg, setMsg] = useState('')
  const load = async () => {
    const { data, error } = await supabase.rpc('labour_rate_list')
    if (error) { setMsg(error.message); return }
    setRows(data); setEdit({})
  }
  const save = async (id: string) => {
    const raw = edit[id]
    const { error } = await supabase.rpc('set_labour_rate', { p_employee: id, p_rate: raw === '' ? null : Number(raw) })
    if (error) setMsg(error.message); else { setMsg(t('Saved')); load() }
  }
  return (
    <div className={`${CARD} p-4`}>
      <button onClick={() => { setOpen(!open); if (!rows) load() }} className="font-semibold text-sm flex items-center gap-2"><Settings2 size={15} className="text-green-600" /> {t('Labour rate per person (CEO only)')}</button>
      {open && (<div className="mt-2">
        <p className="text-xs text-slate-500 mb-2">{t('Cost to the company per hour (salary + benefits ÷ working hours). Leave empty to use the company rate. Only you see these.')}</p>
        {msg && <p className="text-xs text-slate-600 mb-2">{msg}</p>}
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-2">
          {(rows ?? []).map(r => (
            <div key={r.id} className="flex items-center gap-2 text-sm">
              <span className="flex-1 truncate">{r.name}<span className="text-[11px] text-slate-400"> {r.designation ?? ''}</span></span>
              <input type="number" min="0" placeholder={t('company')} className={`${INPUT} w-24`} value={edit[r.id] ?? (r.rate ?? '')} onChange={e => setEdit({ ...edit, [r.id]: e.target.value })} />
              {edit[r.id] !== undefined && <button onClick={() => save(r.id)} className="text-xs text-green-700 font-semibold">{t('Save')}</button>}
            </div>))}
        </div>
      </div>)}
    </div>
  )
}
