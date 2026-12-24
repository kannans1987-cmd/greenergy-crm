'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import Header from '@/components/staff/Header'
import { createClient } from '@/lib/supabase/client'
import { inr, todayIso, STAGES } from '@/lib/workflow'
import { NCR_STATUS, SEVERITY, NCR_SOURCE_LABEL, NCR_CATEGORY_LABEL, NCR_CATEGORIES, CAUSES, CAUSE_LABEL, NCR_SOURCES, type Ncr, type CheckItem } from '@/lib/quality'
import { Loader2, Settings2, Info, Plus } from 'lucide-react'
import { useAutoRefresh } from '@/lib/auto-refresh'
import { useI18n } from '@/lib/i18n'

// Quality (supabase/quality_v1.sql): non-conformance reports with 5-Whys and verification (ISO 9001 10.2),
// and the Six Sigma dashboard (first-time-right, DPMO / sigma, p-chart, Pareto, cost of poor quality).
const CARD = 'bg-white rounded-xl border border-slate-100 shadow-sm'
const INPUT = 'w-full px-2 py-1.5 border border-slate-200 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-green-500'
type Tab = 'ncr' | 'dash'
const stageName = (c: string | null) => STAGES.find(s => s.code === c)?.name ?? c ?? ''

interface Dash {
  inspections: number; ftr: { first: number; passed: number; pct: number | null }; ftr_by_stage: { stage: string; first: number; passed: number; pct: number }[]
  opportunities: number; defects: number; dpmo: number | null; sigma: number | null; failed_items: { label: string; n: number }[]
  pchart: { month: string; n: number; d: number; p: number; ucl: number; lcl: number; out: boolean }[]; pbar: number | null
  ncr: { raised: number; open: number; overdue: number; closed: number; avg_days_to_close: number | null; reopened: number; copq: number }
  by_category: { k: string; n: number }[]; by_cause: { k: string; n: number }[]; by_source: { k: string; n: number }[]
  escaped: { tickets: number; jobs: number }; commissioned: number
}

export default function QualityPage() {
  const { t } = useI18n()
  const supabase = createClient()
  const [tab, setTab] = useState<Tab>('ncr')
  const [me, setMe] = useState<{ id: string; role: string; allocation_level: string | null } | null>(null)
  useEffect(() => { (async () => {
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return
    const { data } = await supabase.from('profiles').select('id, role, allocation_level').eq('id', user.id).single()
    setMe(data)
  })() // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const planner = !!me && (me.role === 'admin' || me.role === 'task_manager' || ['senior', 'junior', 'project'].includes(me.allocation_level ?? ''))
  useEffect(() => { if (planner && !new URLSearchParams(window.location.search).get('ncr')) setTab('dash') }, [planner])

  return (
    <div className="flex flex-col min-h-screen bg-slate-50">
      <Header title="Quality" subtitle="ISO 9001: inspect, record what went wrong, fix the root cause, check it worked · Six Sigma: measure it" />
      <div className="flex-1 p-4 sm:p-6 max-w-7xl mx-auto w-full space-y-4">
        <div className="flex gap-1 bg-white rounded-xl p-1 border border-slate-100 shadow-sm w-fit">
          {planner && <button onClick={() => setTab('dash')} className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${tab === 'dash' ? 'bg-slate-900 text-white' : 'text-slate-600'}`}>{t('Dashboard')}</button>}
          <button onClick={() => setTab('ncr')} className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${tab === 'ncr' ? 'bg-slate-900 text-white' : 'text-slate-600'}`}>{t('Non-conformances')}</button>
        </div>
        {tab === 'dash' && planner && <Dashboard />}
        {tab === 'ncr' && me && <NcrList me={me} planner={planner} />}
        {me?.role === 'admin' && <QualitySettings />}
      </div>
    </div>
  )
}

// ── Dashboard ──────────────────────────────────────────────────
function Dashboard() {
  const { t } = useI18n()
  const supabase = createClient()
  const [days, setDays] = useState(90)
  const [d, setD] = useState<Dash | null>(null)
  const [err, setErr] = useState('')
  useEffect(() => { (async () => {
    const from = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10)
    const { data, error } = await supabase.rpc('quality_dashboard', { p_from: from, p_to: todayIso() })
    if (error) setErr(/quality_dashboard|schema cache|Could not find/i.test(error.message) ? 'Quality needs the latest database update (supabase/quality_v1.sql). Ask the CEO to run it.' : error.message)
    else setD(data)
  })() // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [days])
  if (err) return <div className="bg-red-50 border border-red-200 text-red-800 rounded-xl p-4 text-sm">{err}</div>
  if (!d) return <div className="flex justify-center py-16"><Loader2 className="animate-spin text-green-600" /></div>
  const maxP = Math.max(0.05, ...d.pchart.map(x => Math.max(x.p, x.ucl)))
  const sigmaTone = d.sigma == null ? 'text-slate-400' : d.sigma >= 4 ? 'text-green-700' : d.sigma >= 3 ? 'text-amber-700' : 'text-red-700'
  return (<>
    <div className="flex gap-1 text-xs">{[30, 90, 365].map(n => <button key={n} onClick={() => setDays(n)} className={`px-2.5 py-1 rounded-lg font-semibold ${days === n ? 'bg-slate-900 text-white' : 'bg-white border border-slate-100'}`}>{t('Last')} {n} {t('days')}</button>)}</div>
    <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
      <Tile label={t('First-time-right')} value={d.ftr.pct == null ? '—' : `${d.ftr.pct}%`} sub={t('{passed} of {first} stages passed the first inspection', { passed: String(d.ftr.passed), first: String(d.ftr.first) })} tone={d.ftr.pct == null ? 'text-slate-400' : d.ftr.pct >= 90 ? 'text-green-700' : d.ftr.pct >= 75 ? 'text-amber-700' : 'text-red-700'} />
      <Tile label={t('Sigma level')} value={d.sigma == null ? '—' : `${d.sigma}σ`} tone={sigmaTone} sub={d.dpmo == null ? t('no inspections yet') : t('{v1} defects per million checks ({defects} of {opportunities})', { v1: String(d.dpmo.toLocaleString('en-IN')), defects: String(d.defects), opportunities: String(d.opportunities) })} />
      <Tile label={t('Open NCRs')} value={String(d.ncr.open)} tone={d.ncr.overdue ? 'text-red-700' : 'text-slate-900'} sub={t('{overdue} overdue · {raised} raised, {closed} closed in period', { overdue: String(d.ncr.overdue), raised: String(d.ncr.raised), closed: String(d.ncr.closed) })} />
      <Tile label={t('Cost of poor quality')} value={inr(d.ncr.copq)} sub={t('rework recorded on NCRs · avg {v1} days to close', { v1: String(d.ncr.avg_days_to_close ?? '—') })} />
    </div>
    <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
      <Tile label={t('Inspections')} value={String(d.inspections)} />
      <Tile label={t('Escaped defects')} value={String(d.escaped.tickets)} tone={d.escaped.tickets ? 'text-red-700' : 'text-green-700'} sub={t('installation-fix / breakdown tickets within a year of commissioning ({jobs} jobs)', { jobs: String(d.escaped.jobs) })} />
      <Tile label={t('Jobs commissioned')} value={String(d.commissioned)} />
      <Tile label={t('NCRs reopened')} value={String(d.ncr.reopened)} sub={t('action was not effective the first time')} />
    </div>

    <div className={`${CARD} p-4`}>
      <h3 className="font-semibold text-sm">{t('Defect rate by month (p-chart)')}</h3>
      <p className="text-[11px] text-slate-500 mb-3">{t('Failed checklist items ÷ items checked. Dashed lines: 3σ control limits around the average (')}{d.pbar != null ? (d.pbar * 100).toFixed(1) + '%' : '—'}{t('). A red point is outside the limits: something unusual happened that month; find out what.')}</p>
      {d.pchart.length === 0 ? <p className="text-sm text-slate-400">{t('No inspections in the last 12 months.')}</p> : (
        <div className="flex items-end gap-3 h-44 border-b border-l border-slate-200 pl-2">
          {d.pchart.map(x => (
            <div key={x.month} className="flex-1 h-full relative min-w-[30px]" title={t('{d} failed of {n} checked', { d: String(x.d), n: String(x.n) })}>
              <div className="absolute left-0 right-0 border-t border-dashed border-red-300" style={{ bottom: `${x.ucl / maxP * 100}%` }} />
              {x.lcl > 0 && <div className="absolute left-0 right-0 border-t border-dashed border-red-300" style={{ bottom: `${x.lcl / maxP * 100}%` }} />}
              <div className={`absolute left-1/2 -translate-x-1/2 w-3 h-3 rounded-full ${x.out ? 'bg-red-600' : 'bg-blue-600'}`} style={{ bottom: `calc(${x.p / maxP * 100}% - 6px)` }} />
              <span className="absolute -bottom-5 left-1/2 -translate-x-1/2 text-[10px] text-slate-400 whitespace-nowrap">{x.month.slice(5)}/{x.month.slice(2, 4)}</span>
              <span className="absolute left-1/2 -translate-x-1/2 text-[10px] text-slate-600" style={{ bottom: `calc(${x.p / maxP * 100}% + 8px)` }}>{(x.p * 100).toFixed(1)}%</span>
            </div>))}
        </div>
      )}
      <div className="h-5" />
    </div>

    <div className="grid md:grid-cols-3 gap-3">
      <Pareto title={t('Most failed checklist items')} rows={d.failed_items.map(x => ({ k: x.label, n: x.n }))} />
      <Pareto title={t('NCRs by kind')} rows={d.by_category.map(x => ({ k: NCR_CATEGORY_LABEL[x.k] ?? x.k, n: x.n }))} />
      <Pareto title={t('Root causes (6M)')} rows={d.by_cause.map(x => ({ k: CAUSE_LABEL[x.k] ?? x.k, n: x.n }))} />
    </div>
    {d.ftr_by_stage.length > 0 && (
      <div className={`${CARD} p-4`}>
        <h3 className="font-semibold text-sm mb-2">{t('First-time-right by stage')}</h3>
        <div className="grid sm:grid-cols-2 lg:grid-cols-5 gap-2">
          {d.ftr_by_stage.map(s => <div key={s.stage} className="rounded-lg bg-slate-50 px-3 py-2"><p className="text-[11px] text-slate-500">{stageName(s.stage)}</p>
            <p className={`text-lg font-bold ${s.pct >= 90 ? 'text-green-700' : s.pct >= 75 ? 'text-amber-700' : 'text-red-700'}`}>{s.pct}%</p><p className="text-[11px] text-slate-400">{s.passed} {t('of')} {s.first}</p></div>)}
        </div>
      </div>
    )}
    <details className={`${CARD} p-4 text-sm text-slate-600`}>
      <summary className="cursor-pointer font-semibold text-slate-800 flex items-center gap-2"><Info size={15} className="text-green-600" /> {t('How to read this')}</summary>
      <ul className="mt-2 list-disc pl-5 space-y-1 text-[13px]">
        <li><b>{t('First-time-right')}</b>{t(': stages that passed their first inspection. Every re-inspection is rework: time, travel and cost.')}</li>
        <li><b>{t('Sigma level')}</b>{t(': each checklist item checked is an opportunity for a defect. 3σ ≈ 67,000 defects per million; 4σ ≈ 6,200; 6σ = 3.4. A good installer aims for 4σ or better.')}</li>
        <li><b>{t('Pareto')}</b>{t(': the top two or three items usually cause most of the problems. Fix those first (training, kit list, method).')}</li>
        <li><b>{t('Escaped defects')}</b> {t('reached the customer: installation-fix or breakdown service tickets within a year of commissioning.')}</li>
      </ul>
    </details>
  </>)
}

function Pareto({ title, rows }: { title: string; rows: { k: string; n: number }[] }) {
  const { t } = useI18n()
  const tot = rows.reduce((a, r) => a + r.n, 0); let run = 0
  return (
    <div className={`${CARD} p-4`}>
      <h3 className="font-semibold text-sm mb-2">{t(title)}</h3>
      {rows.length === 0 ? <p className="text-xs text-slate-400">{t('None yet.')}</p> : rows.map(r => {
        run += r.n
        return <div key={r.k} className="mb-1.5"><div className="flex justify-between text-xs gap-2"><span className="truncate">{r.k}</span><span className="tabular-nums text-slate-500 whitespace-nowrap">{r.n} · {Math.round(run / tot * 100)}%</span></div>
          <div className="h-2 bg-slate-100 rounded"><div className="h-2 rounded bg-red-400" style={{ width: `${r.n / rows[0].n * 100}%` }} /></div></div>
      })}
    </div>
  )
}

// ── NCRs ───────────────────────────────────────────────────────
function NcrList({ me, planner }: { me: { id: string; role: string }; planner: boolean }) {
  const { t } = useI18n()
  const supabase = createClient()
  const [status, setStatus] = useState('open')
  const [rows, setRows] = useState<Ncr[] | null>(null)
  const [err, setErr] = useState('')
  const [openId, setOpenId] = useState<string | null>(null)
  const [people, setPeople] = useState<{ id: string; full_name: string }[]>([])
  const [newForm, setNewForm] = useState<{ source: string; category: string; severity: string; description: string; containment: string } | null>(null)
  const load = useCallback(async () => {
    const { data, error } = await supabase.rpc('ncr_list', { p_status: status })
    if (error) setErr(/ncr_list|schema cache|Could not find/i.test(error.message) ? 'Quality needs the latest database update (supabase/quality_v1.sql). Ask the CEO to run it.' : error.message)
    else { setErr(''); setRows(data) }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status])
  useEffect(() => { load() }, [load])
  useAutoRefresh(load)
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('ncr')
    if (id) { setOpenId(id); setStatus(t('all')) }
    supabase.from('profiles').select('id, full_name').eq('status', 'active').order('full_name').then(({ data }) => setPeople(data ?? []))
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const raise = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!newForm) return
    const { error } = await supabase.rpc('raise_ncr', { p_project: null, p_stage: null, p_source: newForm.source, p_category: newForm.category, p_severity: newForm.severity,
      p_description: newForm.description, p_containment: newForm.containment || null, p_ticket: null })
    if (error) { setErr(error.message); return }
    setNewForm(null); load()
  }
  return (<>
    <div className="flex flex-wrap items-center gap-2">
      <div className="flex gap-1 bg-white rounded-lg border border-slate-100 p-0.5 text-xs">
        {[['open', 'Open'], ['verify', 'To verify'], ['closed', 'Closed'], ['all', 'All']].map(([k, l]) => <button key={k} onClick={() => setStatus(k)} className={`px-2.5 py-1 rounded-md font-semibold ${status === k ? 'bg-slate-900 text-white' : 'text-slate-600'}`}>{t(l)}</button>)}
      </div>
      <button onClick={() => setNewForm(newForm ? null : { source: 'staff', category: 'workmanship', severity: 'minor', description: '', containment: '' })} className="ml-auto flex items-center gap-1 px-3 py-1.5 rounded-lg bg-red-600 text-white text-xs font-semibold"><Plus size={13} /> {t('Report a problem (not on a job)')}</button>
    </div>
    <p className="text-[11px] text-slate-500">{t('Problems on a job are reported from its job card. Here: office, supplier, store or process problems.')}</p>
    {newForm && (
      <form onSubmit={raise} className={`${CARD} p-3 grid grid-cols-2 md:grid-cols-3 gap-2`}>
        <label className="text-xs text-slate-500">{t('Found by')}<select className={INPUT} value={newForm.source} onChange={e => setNewForm({ ...newForm, source: e.target.value })}>{NCR_SOURCES.map(([k, l]) => <option key={k} value={k}>{t(l)}</option>)}</select></label>
        <label className="text-xs text-slate-500">{t('Kind')}<select className={INPUT} value={newForm.category} onChange={e => setNewForm({ ...newForm, category: e.target.value })}>{NCR_CATEGORIES.map(([k, l]) => <option key={k} value={k}>{t(l)}</option>)}</select></label>
        <label className="text-xs text-slate-500">{t('How serious')}<select className={INPUT} value={newForm.severity} onChange={e => setNewForm({ ...newForm, severity: e.target.value })}>{Object.entries(SEVERITY).map(([k, [l]]) => <option key={k} value={k}>{t(l)}</option>)}</select></label>
        <label className="text-xs text-slate-500 col-span-2 md:col-span-3">{t('What is wrong')}<textarea required minLength={10} rows={2} className={INPUT} value={newForm.description} onChange={e => setNewForm({ ...newForm, description: e.target.value })} /></label>
        <label className="text-xs text-slate-500 col-span-2">{t('Immediate fix done')}<input className={INPUT} value={newForm.containment} onChange={e => setNewForm({ ...newForm, containment: e.target.value })} /></label>
        <div className="flex items-end justify-end gap-2"><button type="button" onClick={() => setNewForm(null)} className="px-3 py-2 text-xs text-slate-600">{t('Cancel')}</button><button className="px-3 py-2 bg-red-600 text-white rounded-lg text-xs font-semibold">{t('Raise NCR')}</button></div>
      </form>
    )}
    {err && <div className="bg-red-50 border border-red-200 text-red-800 rounded-xl p-3 text-sm">{err}</div>}
    {!rows && !err && <div className="flex justify-center py-10"><Loader2 className="animate-spin text-green-600" /></div>}
    {rows && rows.length === 0 && <p className="text-sm text-slate-400">{t('Nothing here.')}</p>}
    <div className="space-y-2">
      {rows?.map(n => <NcrCard key={n.id} n={n} open={openId === n.id} toggle={() => setOpenId(openId === n.id ? null : n.id)} me={me} planner={planner} people={people} reload={load} />)}
    </div>
  </>)
}

function NcrCard({ n, open, toggle, me, planner, people, reload }: { n: Ncr; open: boolean; toggle: () => void; me: { id: string; role: string }; planner: boolean
  people: { id: string; full_name: string }[]; reload: () => void }) {
  const { t, dfLocale, loc } = useI18n()
  const supabase = createClient()
  const [err, setErr] = useState('')
  const [a, setA] = useState({ whys: ['', '', '', '', ''], root: '', cause: '', category: n.category, corrective: '', preventive: '', owner: '', due: '' })
  const [done, setDone] = useState({ note: '', cost: '' })
  const [vnote, setVnote] = useState('')
  const isOwner = n.owner_id === me.id
  useEffect(() => {
    if (open) setA({ whys: [...n.whys, '', '', '', '', ''].slice(0, 5), root: n.root_cause ?? '', cause: n.cause_category ?? '', category: n.category,
      corrective: n.corrective_action ?? '', preventive: n.preventive_action ?? '', owner: n.owner_id ?? '', due: n.due_date ?? '' })
  }, [open, n])
  const call = async (fn: string, args: Record<string, unknown>) => {
    setErr('')
    const { error } = await supabase.rpc(fn, args)
    if (error) setErr(error.message); else reload()
  }
  return (
    <div className={`${CARD} ${n.overdue ? 'border-red-200' : ''}`}>
      <button onClick={toggle} className="w-full text-left px-4 py-3 flex flex-wrap items-center gap-2 text-sm">
        <span className="font-mono text-xs text-slate-500">{n.ncr_number}</span>
        <span className={`text-[11px] px-1.5 rounded ${SEVERITY[n.severity]?.[1]}`}>{SEVERITY[n.severity]?.[0]}</span>
        <span className="flex-1 min-w-[220px] truncate">{n.description}</span>
        {n.job && <span className="text-xs text-slate-500">{n.job} {n.customer}</span>}
        {n.overdue && <span className="text-[11px] px-1.5 rounded bg-red-600 text-white">{t('overdue')}</span>}
        <span className={`text-[11px] px-2 py-0.5 rounded-full ${NCR_STATUS[n.status]?.[1]}`}>{NCR_STATUS[n.status]?.[0]}</span>
      </button>
      {open && (
        <div className="px-4 pb-4 space-y-3 text-sm border-t border-slate-100 pt-3">
          <p className="text-xs text-slate-500">{t(NCR_SOURCE_LABEL[n.source])} · {t(NCR_CATEGORY_LABEL[n.category])} {t('· raised by')} {n.raised_by_name} {t('on')} {new Date(n.created_at).toLocaleDateString(loc, { day: 'numeric', month: 'short' })}
            {n.project_id && <> · <Link href={`/staff/projects/${n.project_id}`} className="text-green-700 hover:underline">{n.job}</Link>{n.stage_name ? ` · ${n.stage_name}` : ''}</>}</p>
          <p>{n.description}</p>
          {n.containment && <p className="text-xs"><b>{t('Immediate fix:')}</b> {n.containment}</p>}
          {n.root_cause && (
            <div className="bg-slate-50 rounded-lg p-3 text-xs space-y-1">
              {n.whys.map((w, i) => <p key={i}><b>{t('Why')} {i + 1}:</b> {w}</p>)}
              <p><b>{t('Root cause:')}</b> {n.root_cause} <span className="text-slate-500">({t(CAUSE_LABEL[n.cause_category ?? ''] ?? n.cause_category)})</span></p>
              <p><b>{t('Corrective action:')}</b> {n.corrective_action}</p>
              {n.preventive_action && <p><b>{t('Preventive action:')}</b> {n.preventive_action}</p>}
              <p><b>{t('Owner:')}</b> {n.owner_name ?? '—'} {t('· due')} {n.due_date ? new Date(n.due_date + 'T00:00:00').toLocaleDateString(loc, { day: 'numeric', month: 'short' }) : '—'}{n.reopened ? t(' · reopened {reopened}×', { reopened: String(n.reopened) }) : ''}</p>
              {n.action_note && <p><b>{t('Done:')}</b> {n.action_note}{n.rework_cost ? t(' · rework cost {v1}', { v1: String(inr(n.rework_cost)) }) : ''}</p>}
              {n.verify_note && <p><b>{n.status === 'closed' ? t('Verified by {verified_by_name}', { verified_by_name: String(n.verified_by_name) }) : t('Not effective')}:</b> {n.verify_note}</p>}
            </div>
          )}
          {n.cancel_reason && <p className="text-xs text-slate-500">{t('Cancelled:')} {n.cancel_reason}</p>}

          {['open', 'action'].includes(n.status) && (planner || isOwner) && (
            <div className="space-y-2 border border-slate-100 rounded-lg p-3">
              <p className="text-xs font-semibold text-slate-700">{t('5-Whys → root cause → action')}</p>
              {a.whys.map((w, i) => <input key={i} className={INPUT} placeholder={i === 0 ? t('Why did it happen?') : t('Why? ({v1})', { v1: String(i + 1) })} value={w}
                onChange={e => { const x = [...a.whys]; x[i] = e.target.value; setA({ ...a, whys: x }) }} />)}
              <input className={INPUT} placeholder={t('Root cause (the last why you can act on)')} value={a.root} onChange={e => setA({ ...a, root: e.target.value })} />
              <div className="grid grid-cols-2 gap-2">
                <select className={INPUT} value={a.cause} onChange={e => setA({ ...a, cause: e.target.value })}><option value="">{t('Cause category (6M)…')}</option>{CAUSES.map(([k, l]) => <option key={k} value={k}>{t(l)}</option>)}</select>
                <select className={INPUT} value={a.category} onChange={e => setA({ ...a, category: e.target.value })}>{NCR_CATEGORIES.map(([k, l]) => <option key={k} value={k}>{t(l)}</option>)}</select>
              </div>
              <textarea rows={2} className={INPUT} placeholder={t('Corrective action: what will be done so it does not happen again')} value={a.corrective} onChange={e => setA({ ...a, corrective: e.target.value })} />
              <input className={INPUT} placeholder={t('Preventive action on other jobs (optional)')} value={a.preventive} onChange={e => setA({ ...a, preventive: e.target.value })} />
              <div className="grid grid-cols-2 gap-2">
                <select className={INPUT} value={a.owner} onChange={e => setA({ ...a, owner: e.target.value })}><option value="">{t('Action owner…')}</option>{people.map(p => <option key={p.id} value={p.id}>{p.full_name}</option>)}</select>
                <input type="date" min={todayIso()} className={INPUT} value={a.due} onChange={e => setA({ ...a, due: e.target.value })} />
              </div>
              <button onClick={() => call('ncr_analyse', { p_id: n.id, p_whys: a.whys, p_root: a.root, p_cause: a.cause, p_category: a.category, p_corrective: a.corrective,
                p_preventive: a.preventive || null, p_owner: a.owner || null, p_due: a.due || null })} className="px-3 py-1.5 bg-slate-900 text-white rounded-lg text-xs font-semibold">{t('Save root cause and action')}</button>
            </div>
          )}
          {n.status === 'action' && (planner || isOwner) && (
            <div className="flex flex-wrap gap-2 items-end border border-slate-100 rounded-lg p-3">
              <label className="text-xs text-slate-500 flex-1 min-w-[200px]">{t('What was done')}<input className={INPUT} value={done.note} onChange={e => setDone({ ...done, note: e.target.value })} /></label>
              <label className="text-xs text-slate-500 w-36">{t('Rework cost ₹ (before GST)')}<input type="number" min="0" className={INPUT} value={done.cost} onChange={e => setDone({ ...done, cost: e.target.value })} /></label>
              <button onClick={() => call('ncr_action_done', { p_id: n.id, p_note: done.note, p_rework_cost: Number(done.cost || 0) })} className="px-3 py-2 bg-green-600 text-white rounded-lg text-xs font-semibold">{t('Action done')}</button>
            </div>
          )}
          {n.status === 'verify' && planner && (!isOwner || me.role === 'admin') && (
            <div className="flex flex-wrap gap-2 items-end border border-slate-100 rounded-lg p-3">
              <label className="text-xs text-slate-500 flex-1 min-w-[200px]">{t('How you checked it worked')}<input className={INPUT} value={vnote} onChange={e => setVnote(e.target.value)} placeholder={t('e.g. Saw the new kit list and 20 tubes in store')} /></label>
              <button onClick={() => call('ncr_verify', { p_id: n.id, p_effective: true, p_note: vnote })} className="px-3 py-2 bg-green-600 text-white rounded-lg text-xs font-semibold">{t('Effective · close')}</button>
              <button onClick={() => call('ncr_verify', { p_id: n.id, p_effective: false, p_note: vnote })} className="px-3 py-2 bg-amber-500 text-white rounded-lg text-xs font-semibold">{t('Not effective · redo')}</button>
            </div>
          )}
          {n.status === 'verify' && isOwner && me.role !== 'admin' && <p className="text-xs text-slate-500">{t('Waiting for someone else to verify your action.')}</p>}
          <Link href={`/staff/improve?tab=kaizen&ncr=${n.id}&title=${encodeURIComponent(('Prevent: ' + n.description).slice(0, 110))}`} className="inline-block text-xs text-green-700 font-semibold hover:underline mr-3">{t('Suggest an improvement (Kaizen)')}</Link>
          {['open', 'action', 'verify'].includes(n.status) && (me.role === 'admin' || me.role === 'task_manager') && (
            <button onClick={() => { const r = window.prompt(t('Why cancel this NCR? (it stays in the record)')); if (r !== null) call('ncr_cancel', { p_id: n.id, p_reason: r }) }} className="text-xs text-slate-400 hover:text-red-600">{t('Cancel NCR')}</button>
          )}
          {err && <p role="alert" className="text-sm text-red-700">{err}</p>}
        </div>
      )}
    </div>
  )
}

// ── CEO settings ───────────────────────────────────────────────
function QualitySettings() {
  const { t } = useI18n()
  const supabase = createClient()
  const [open, setOpen] = useState(false)
  const [s, setS] = useState<{ gate: boolean; applies_from: string; ncr_due_days: number; checklists: Record<string, CheckItem[]> } | null>(null)
  const [stage, setStage] = useState('structure_work')
  const [msg, setMsg] = useState<{ t: string; ok: boolean } | null>(null)
  const load = async () => {
    const { data } = await supabase.from('business_settings').select('data').eq('key', 'quality').maybeSingle()
    if (data?.data) setS(data.data)
  }
  const save = async () => {
    if (!s) return
    const { error } = await supabase.rpc('set_quality_settings', { p_data: { gate: s.gate, applies_from: s.applies_from, ncr_due_days: s.ncr_due_days, checklists: s.checklists } })
    setMsg(error ? { t: error.message, ok: false } : { t: 'Saved', ok: true })
  }
  const list = s?.checklists[stage] ?? []
  const setList = (l: CheckItem[]) => s && setS({ ...s, checklists: { ...s.checklists, [stage]: l } })
  return (
    <div className={`${CARD} p-4`}>
      <button onClick={() => { setOpen(!open); if (!s) load() }} className="font-semibold text-sm flex items-center gap-2"><Settings2 size={15} className="text-green-600" /> {t('Quality settings (CEO)')}</button>
      {open && s && (<div className="mt-3 space-y-3 text-sm">
        <div className="flex flex-wrap gap-4 items-end">
          <label className="flex items-center gap-2"><input type="checkbox" checked={s.gate} onChange={e => setS({ ...s, gate: e.target.checked })} /> {t('Milestones need a passed inspection before they are marked done')}</label>
          <label className="text-xs text-slate-500">{t('for jobs started from')}<input type="date" className={INPUT} value={s.applies_from} onChange={e => setS({ ...s, applies_from: e.target.value })} /></label>
          <label className="text-xs text-slate-500 w-32">{t('NCR due in (days)')}<input type="number" min="1" max="30" className={INPUT} value={s.ncr_due_days} onChange={e => setS({ ...s, ncr_due_days: Number(e.target.value) })} /></label>
        </div>
        <div>
          <div className="flex items-center gap-2 mb-2"><span className="text-xs text-slate-500">{t('Checklist for')}</span>
            <select className={`${INPUT} w-auto`} value={stage} onChange={e => setStage(e.target.value)}>
              {STAGES.filter(st => st.code !== 'commissioning').map(st => <option key={st.code} value={st.code}>{st.name}{s.checklists[st.code]?.length ? ` (${s.checklists[st.code].length})` : ''}</option>)}</select></div>
          {list.map((it, i) => (
            <div key={i} className="flex gap-2 items-center mb-1">
              <input className={INPUT} value={it.label} onChange={e => { const l = [...list]; l[i] = { ...it, label: e.target.value }; setList(l) }} />
              <label className="text-xs flex items-center gap-1 whitespace-nowrap"><input type="checkbox" checked={it.critical} onChange={e => { const l = [...list]; l[i] = { ...it, critical: e.target.checked }; setList(l) }} /> {t('critical')}</label>
              <button onClick={() => setList(list.filter((_, j) => j !== i))} className="text-xs text-slate-400 hover:text-red-600">{t('remove')}</button>
            </div>))}
          <button onClick={() => setList([...list, { key: `item_${Date.now().toString(36)}`, label: '', critical: false }])} className="text-xs text-green-700 font-semibold">{t('+ Add item')}</button>
          <p className="text-[11px] text-slate-400 mt-1">{t('Commissioning keeps its own checklist (photos, test values, customer signature). Empty a list to remove the inspection for that stage.')}</p>
        </div>
        <div className="flex items-center gap-3"><button onClick={save} className="px-4 py-2 bg-slate-900 text-white rounded-lg text-xs font-semibold">{t('Save settings')}</button>
          {msg && <span className={`text-xs ${msg.ok ? 'text-green-700' : 'text-red-700'}`}>{msg.t}</span>}</div>
      </div>)}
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
