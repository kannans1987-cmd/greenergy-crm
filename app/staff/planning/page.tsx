'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import Header from '@/components/staff/Header'
import { createClient } from '@/lib/supabase/client'
import { STAGES, todayIso } from '@/lib/workflow'
import { REASONS, REASON_LABEL, CONSTRAINT_LABEL, dayLabel, shortDay, addDays, ppcTone, type Commitment } from '@/lib/planning'
import { Loader2, ChevronLeft, ChevronRight, Plus, CheckCircle2, XCircle, AlertTriangle, Settings2, Info } from 'lucide-react'
import { useAutoRefresh } from '@/lib/auto-refresh'
import { useI18n } from '@/lib/i18n'

// Last Planner System across all jobs (supabase/planning_v1.sql):
// weekly work plan (promises) · crew load · 6-week look-ahead with constraints · PPC and reasons.
const CARD = 'bg-white rounded-xl border border-slate-100 shadow-sm'
const INPUT = 'w-full px-2 py-1.5 border border-slate-200 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-green-500'
type Tab = 'week' | 'load' | 'ahead' | 'ppc'

interface LoadRow { id: string; name: string; designation: string | null; field: boolean; days: { day: string; promises: number; tasks: number }[] }
interface Week {
  week_start: string; can_plan: boolean; me: string; max_per_day: number; ppc_target: number
  rows: Commitment[]; ppc: { planned: number; done: number; not_done: number; open: number; pct: number | null }; load: LoadRow[]
}
interface AheadRow {
  code: string; name: string; status: string; es: string; ef: string; float: number | null; critical: boolean; dur: number
  project_id: string; job: string | null; customer: string | null; kw: number | null; days_late: number | null
  constraints: { id: string; kind: string; description: string; need_by: string | null; owner_name: string | null; stage_code: string | null }[]
}
interface Ppc {
  target: number; weeks: { week: string; planned: number; done: number; closed: number; pct: number | null }[]
  people: { name: string; closed: number; done: number; pct: number }[]
  jobs: { project_id: string; job: string; customer: string | null; closed: number; done: number; pct: number }[]
  reasons: { reason: string; n: number }[]
}
const monday = (iso: string) => { const d = new Date(iso + 'T00:00:00'); const k = (d.getDay() + 6) % 7; return addDays(iso, -k) }

export default function PlanningPage() {
  const { t: tr } = useI18n()
  const supabase = createClient()
  const [tab, setTab] = useState<Tab>('week')
  const [week, setWeek] = useState(monday(todayIso()))
  const [w, setW] = useState<Week | null>(null)
  const [err, setErr] = useState('')
  const [isCeo, setIsCeo] = useState(false)
  const [msg, setMsg] = useState<{ t: string; ok: boolean } | null>(null)
  const say = (t: string, ok = true) => { setMsg({ t, ok }); setTimeout(() => setMsg(null), 6000) }
  const [prefill, setPrefill] = useState<{ day: string; project: string; stage: string } | null>(null)

  const load = useCallback(async () => {
    const { data, error } = await supabase.rpc('weekly_plan', { p_week: week })
    if (error) { setErr(/weekly_plan|schema cache|Could not find the function/i.test(error.message) ? 'Weekly planning needs the latest database update (supabase/planning_v1.sql). Ask the CEO to run it.' : error.message); return }
    setErr(''); setW(data as Week)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [week])
  useEffect(() => { load() }, [load])
  useAutoRefresh(load)
  useEffect(() => { (async () => {
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return
    const { data } = await supabase.from('profiles').select('role').eq('id', user.id).single()
    setIsCeo(data?.role === 'admin')
  })() // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const tabs: [Tab, string][] = [['week', 'Weekly work plan'], ['load', 'Crew load'], ...(w?.can_plan ? [['ahead', 'Look-ahead'] as [Tab, string]] : []), ['ppc', 'PPC & reasons']]

  return (
    <div className="flex flex-col min-h-screen bg-slate-50">
      <Header title="Weekly planning" subtitle="Last Planner: look ahead, clear constraints, promise only what can be done, learn from what was not" />
      {msg && <div role="status" className={`fixed top-16 right-4 z-50 max-w-sm px-4 py-3 rounded-xl shadow-xl text-sm text-white ${msg.ok ? 'bg-green-600' : 'bg-red-600'}`}>{msg.t}</div>}
      <div className="flex-1 p-4 sm:p-6 max-w-7xl mx-auto w-full space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex gap-1 bg-white rounded-xl p-1 border border-slate-100 shadow-sm overflow-x-auto">
            {tabs.map(([k, l]) => <button key={k} onClick={() => setTab(k)} className={`px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap ${tab === k ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-50'}`}>{tr(l)}</button>)}
          </div>
          {(tab === 'week' || tab === 'load') && (
            <div className="flex items-center gap-1 ml-auto bg-white rounded-xl border border-slate-100 shadow-sm px-1">
              <button onClick={() => setWeek(addDays(week, -7))} className="p-1.5" aria-label={tr('Previous week')}><ChevronLeft size={16} /></button>
              <span className="text-xs font-semibold px-1">{tr('Week of')} {shortDay(week)}</span>
              <button onClick={() => setWeek(addDays(week, 7))} className="p-1.5" aria-label={tr('Next week')}><ChevronRight size={16} /></button>
              {week !== monday(todayIso()) && <button onClick={() => setWeek(monday(todayIso()))} className="text-xs text-green-700 px-2">{tr('This week')}</button>}
            </div>
          )}
        </div>

        {err && <div className="bg-red-50 border border-red-200 text-red-800 rounded-xl p-4 text-sm">{err}</div>}
        {!w && !err && <div className="flex justify-center py-16"><Loader2 className="animate-spin text-green-600" /></div>}

        {w && tab === 'week' && <WeekPlan w={w} reload={load} say={say} prefill={prefill} clearPrefill={() => setPrefill(null)} />}
        {w && tab === 'load' && <CrewLoad w={w} />}
        {w && tab === 'ahead' && <LookAhead onPlan={(day, project, stage) => { setPrefill({ day, project, stage }); setWeek(monday(day < todayIso() ? todayIso() : day)); setTab('week') }} />}
        {w && tab === 'ppc' && <PpcReport />}
        {isCeo && <PlanningSettings />}
      </div>
    </div>
  )
}

// ── Weekly work plan ───────────────────────────────────────────
function WeekPlan({ w, reload, say, prefill, clearPrefill }: { w: Week; reload: () => void; say: (t: string, ok?: boolean) => void
  prefill: { day: string; project: string; stage: string } | null; clearPrefill: () => void }) {
  const { t: tr } = useI18n()
  const supabase = createClient()
  const days = Array.from({ length: 7 }, (_, i) => addDays(w.week_start, i))
  const [form, setForm] = useState<{ day: string; project: string; stage: string; description: string; owner: string; crew: string[] } | null>(null)
  const [jobs, setJobs] = useState<{ id: string; job_number: string | null; project_number: string | null; customer_name: string | null }[]>([])
  const [stages, setStages] = useState<{ stage_code: string; stage_name: string }[]>([])
  const [formErr, setFormErr] = useState('')
  const [closing, setClosing] = useState<{ id: string; reason: string; note: string } | null>(null)
  const today = todayIso()

  const openForm = useCallback(async (init?: { day: string; project: string; stage: string }) => {
    if (!jobs.length) {
      const { data } = await supabase.from('projects').select('id, job_number, project_number, customer_name')
        .in('status', ['planning', 'in_progress', 'on_hold']).not('job_number', 'is', null).order('job_number')
      setJobs(data ?? [])
    }
    setFormErr('')
    setForm({ day: init?.day ?? (days.find(d => d >= today) ?? days[0]), project: init?.project ?? '', stage: init?.stage ?? '', description: '', owner: '', crew: [] })
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobs.length, w.week_start])
  useEffect(() => { if (prefill && w.can_plan) { openForm(prefill); clearPrefill() } }, [prefill, w.can_plan, openForm, clearPrefill])
  useEffect(() => { (async () => {
    if (!form?.project) { setStages([]); return }
    const { data } = await supabase.from('project_stage_history').select('stage_code, stage_name, sort_order').eq('project_id', form.project)
      .not('status', 'in', '(completed,skipped)').order('sort_order')
    setStages(data ?? [])
  })() // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form?.project])

  const add = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!form) return
    setFormErr('')
    const { error } = await supabase.rpc('add_commitment', { p_day: form.day, p_project: form.project || null, p_stage: form.stage || null,
      p_description: form.description, p_owner: form.owner, p_crew: form.crew })
    if (error) { setFormErr(error.message); return }
    say(tr('Added to the plan — they have been told'))
    setForm({ ...form, description: '', stage: '', crew: [] }); reload()
  }
  const close = async (id: string, done: boolean, reason?: string, note?: string) => {
    const { error } = await supabase.rpc('close_commitment', { p_id: id, p_done: done, p_reason: reason ?? null, p_note: note ?? null })
    if (error) say(error.message, false); else { setClosing(null); reload() }
  }
  const mayClose = (k: Commitment) => w.can_plan || k.owner_id === w.me || k.crew.includes(w.me)
  const people = w.load

  return (<>
    <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
      <Tile label={tr('PPC this week')} value={w.ppc.pct == null ? '—' : `${w.ppc.pct}%`} tone={ppcTone(w.ppc.pct, w.ppc_target)} sub={tr('target {ppc_target}% · promises kept ÷ closed', { ppc_target: String(w.ppc_target) })} />
      <Tile label={tr('Promised')} value={String(w.ppc.planned)} sub={tr('{open} still open', { open: String(w.ppc.open) })} />
      <Tile label={tr('Done')} value={String(w.ppc.done)} tone="text-green-700" />
      <Tile label={tr('Not done')} value={String(w.ppc.not_done)} tone={w.ppc.not_done ? 'text-red-700' : 'text-slate-900'} />
    </div>

    {w.can_plan && (form ? (
      <form onSubmit={add} className={`${CARD} p-4 space-y-2`}>
        <h3 className="font-semibold text-sm">{tr('Add a promise')}</h3>
        <div className="grid grid-cols-2 md:grid-cols-6 gap-2">
          <label className="text-xs text-slate-500">{tr('Day')}<select className={INPUT} value={form.day} onChange={e => setForm({ ...form, day: e.target.value })}>
            {days.map(d => <option key={d} value={d}>{dayLabel(d)}</option>)}</select></label>
          <label className="text-xs text-slate-500 md:col-span-2">{tr('Job card')}<select className={INPUT} value={form.project} onChange={e => setForm({ ...form, project: e.target.value, stage: '' })}>
            <option value="">{tr('No job card (office / service)')}</option>{jobs.map(j => <option key={j.id} value={j.id}>{j.job_number ?? j.project_number} · {j.customer_name}</option>)}</select></label>
          <label className="text-xs text-slate-500 md:col-span-3">{tr('Milestone')}<select className={INPUT} value={form.stage} disabled={!form.project} onChange={e => setForm({ ...form, stage: e.target.value })}>
            <option value="">—</option>{stages.map(s => <option key={s.stage_code} value={s.stage_code}>{s.stage_name}</option>)}</select></label>
          <label className="text-xs text-slate-500 col-span-2 md:col-span-6">{tr('What will be done')}<input required minLength={5} className={INPUT} value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} placeholder={tr('e.g. Erect structure on east roof, 12 legs')} /></label>
          <label className="text-xs text-slate-500 md:col-span-2">{tr('Who promises it')}<select required className={INPUT} value={form.owner} onChange={e => setForm({ ...form, owner: e.target.value })}>
            <option value="">{tr('Choose…')}</option>{people.map(p => <option key={p.id} value={p.id}>{p.name}{p.designation ? ` · ${p.designation}` : ''}</option>)}</select></label>
          <label className="text-xs text-slate-500 col-span-2 md:col-span-4">{tr('Crew (Ctrl/⌘-click for several)')}
            <select multiple className={`${INPUT} h-20`} value={form.crew} onChange={e => setForm({ ...form, crew: Array.from(e.target.selectedOptions).map(o => o.value) })}>
              {people.filter(p => p.id !== form.owner).map(p => {
                const n = p.days.find(d => d.day === form.day)?.promises ?? 0
                return <option key={p.id} value={p.id}>{p.name}{tr(p.field ? ' (field)' : '')} · {n} {tr('that day')}</option>
              })}</select></label>
        </div>
        {formErr && <p role="alert" className="text-sm text-red-800 bg-red-50 border border-red-200 rounded-lg px-3 py-2 flex gap-2"><AlertTriangle size={15} className="shrink-0 mt-0.5" /> {formErr}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={() => setForm(null)} className="px-3 py-2 text-xs text-slate-600">{tr('Close')}</button>
          <button className="px-4 py-2 bg-green-600 text-white rounded-lg text-xs font-semibold">{tr('Add promise')}</button>
        </div>
      </form>
    ) : <button onClick={() => openForm()} className="flex items-center gap-2 px-4 py-2 bg-green-600 text-white rounded-xl text-sm font-semibold"><Plus size={16} /> {tr('Add a promise')}</button>)}

    <div className="grid md:grid-cols-2 xl:grid-cols-3 gap-3">
      {days.map(d => {
        const rows = w.rows.filter(r => r.day === d)
        if (!rows.length && d !== today) return null
        return (
          <div key={d} className={`${CARD} ${d === today ? 'ring-2 ring-green-500' : ''}`}>
            <p className="px-4 py-2 border-b border-slate-100 text-xs font-semibold text-slate-700">{dayLabel(d)}{tr(d === today ? ' · today' : '')}</p>
            {!rows.length && <p className="px-4 py-3 text-xs text-slate-400">{tr('Nothing promised.')}</p>}
            <ul className="divide-y divide-slate-100">
              {rows.map(k => (
                <li key={k.id} className="px-4 py-2.5 text-sm">
                  <div className="flex gap-2 items-start">
                    {k.status === 'done' ? <CheckCircle2 size={16} className="text-green-600 shrink-0 mt-0.5" /> : k.status === 'not_done' ? <XCircle size={16} className="text-red-600 shrink-0 mt-0.5" /> : <span className="w-4 h-4 rounded-full border-2 border-slate-300 shrink-0 mt-0.5" />}
                    <div className="flex-1 min-w-0">
                      <p className={k.status === 'done' ? 'text-slate-500' : ''}>{k.description}</p>
                      <p className="text-[11px] text-slate-500">{k.owner_name}{k.crew_names.length ? ` + ${k.crew_names.join(', ')}` : ''}
                        {k.job && <> · <Link href={`/staff/projects/${k.project_id}`} className="text-green-700 hover:underline">{k.job}</Link> {k.customer}</>}{k.stage_name ? ` · ${k.stage_name}` : ''}</p>
                      {k.status === 'not_done' && <p className="text-[11px] text-red-700">{tr('Not done:')} {tr(REASON_LABEL[k.reason ?? ''] ?? k.reason)}{k.reason_note ? ` — ${k.reason_note}` : ''}</p>}
                    </div>
                  </div>
                  {k.status === 'planned' && mayClose(k) && (closing?.id === k.id ? (
                    <div className="mt-2 flex flex-wrap gap-2 items-center">
                      <select className={`${INPUT} w-auto`} value={closing.reason} onChange={e => setClosing({ ...closing, reason: e.target.value })}>
                        <option value="">{tr('Why not done?')}</option>{REASONS.map(([v, l]) => <option key={v} value={v}>{tr(l)}</option>)}</select>
                      <input className={`${INPUT} flex-1 min-w-[140px]`} placeholder={tr('Detail (what exactly)')} value={closing.note} onChange={e => setClosing({ ...closing, note: e.target.value })} />
                      <button disabled={!closing.reason} onClick={() => close(k.id, false, closing.reason, closing.note)} className="px-3 py-1.5 bg-red-600 text-white rounded-lg text-xs font-semibold disabled:opacity-40">{tr('Save')}</button>
                      <button onClick={() => setClosing(null)} className="text-xs text-slate-500">{tr('Cancel')}</button>
                    </div>
                  ) : (
                    <div className="mt-1.5 flex gap-2 pl-6">
                      <button onClick={() => close(k.id, true)} className="px-2.5 py-1 rounded-lg bg-green-50 text-green-700 text-xs font-semibold">{tr('Done')}</button>
                      {k.day <= today && <button onClick={() => setClosing({ id: k.id, reason: '', note: '' })} className="px-2.5 py-1 rounded-lg bg-red-50 text-red-700 text-xs font-semibold">{tr('Not done')}</button>}
                    </div>
                  ))}
                </li>))}
            </ul>
          </div>
        )
      })}
    </div>
    <details className={`${CARD} p-4 text-sm text-slate-600`}>
      <summary className="cursor-pointer font-semibold text-slate-800 flex items-center gap-2"><Info size={15} className="text-green-600" /> {tr('How the weekly plan works (Last Planner)')}</summary>
      <ul className="mt-2 list-disc pl-5 space-y-1 text-[13px]">
        <li><b>{tr('Look ahead')}</b> {tr('6 weeks and clear constraints (material, approvals, payment, site access) before the work comes up.')}</li>
        <li>{tr('Every week, the planners make')} <b>{tr('promises')}</b> {tr('with the people who will do the work. Only promise work that is ready: the CRM refuses a milestone that still has an open constraint.')}</li>
        <li>{tr('At most')} {w.max_per_day || tr('any number of')} {tr('promises per person per day, so nobody is overloaded while others wait (Lean levelling).')}</li>
        <li>{tr('At the end of each day, mark each promise')} <b>{tr('Done')}</b> {tr('or')} <b>{tr('Not done')}</b> {tr('with the reason.')} <b>{tr('PPC')}</b> {tr('(promises kept ÷ closed) shows how reliable the plan is; the reasons show what to fix first.')}</li>
      </ul>
    </details>
  </>)
}

// ── Crew load ──────────────────────────────────────────────────
function CrewLoad({ w }: { w: Week }) {
  const { t } = useI18n()
  const days = Array.from({ length: 7 }, (_, i) => addDays(w.week_start, i))
  const [fieldOnly, setFieldOnly] = useState(true)
  const rows = w.load.filter(p => !fieldOnly || p.field)
  return (
    <div className={`${CARD} overflow-x-auto`}>
      <div className="px-4 py-2 flex items-center gap-3 text-xs border-b border-slate-100">
        <label className="flex items-center gap-1"><input type="checkbox" checked={fieldOnly} onChange={e => setFieldOnly(e.target.checked)} /> {t('Field crew only')}</label>
        <span className="text-slate-500">{t('promises + tasks per day · red = at the limit (')}{w.max_per_day}{t(') · amber = nothing planned')}</span>
      </div>
      <table className="w-full text-sm">
        <thead className="bg-slate-50 text-xs text-slate-500"><tr><th className="text-left px-3 py-2">{t('Person')}</th>{days.map(d => <th key={d} className="px-2 py-2 text-center whitespace-nowrap">{dayLabel(d)}</th>)}</tr></thead>
        <tbody className="divide-y divide-slate-100">
          {rows.length === 0 && <tr><td colSpan={8} className="px-3 py-6 text-center text-slate-400">{t('No one here.')}</td></tr>}
          {rows.map(p => (
            <tr key={p.id}>
              <td className="px-3 py-1.5 whitespace-nowrap">{p.name}<span className="text-[11px] text-slate-400"> {p.designation ?? ''}</span></td>
              {p.days.map(d => {
                const full = w.max_per_day > 0 && d.promises >= w.max_per_day
                const idle = d.promises + d.tasks === 0 && new Date(d.day + 'T00:00:00').getDay() !== 0
                return <td key={d.day} className={`px-2 py-1.5 text-center tabular-nums text-xs ${full ? 'bg-red-50 text-red-700 font-semibold' : idle ? 'bg-amber-50 text-amber-700' : ''}`}>
                  {d.promises || d.tasks ? <>{d.promises}{d.tasks ? <span className="text-slate-400"> +{d.tasks}t</span> : null}</> : '·'}</td>
              })}
            </tr>))}
        </tbody>
      </table>
    </div>
  )
}

// ── Look-ahead ─────────────────────────────────────────────────
function LookAhead({ onPlan }: { onPlan: (day: string, project: string, stage: string) => void }) {
  const { t } = useI18n()
  const supabase = createClient()
  const [d, setD] = useState<{ weeks: number; rows: AheadRow[] } | null>(null)
  const [err, setErr] = useState('')
  const [readyOnly, setReadyOnly] = useState<'all' | 'ready' | 'blocked'>('all')
  useEffect(() => { (async () => {
    const { data, error } = await supabase.rpc('lookahead', { p_weeks: null })
    if (error) setErr(error.message); else setD(data)
  })() // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const groups = useMemo(() => {
    const out: Record<string, AheadRow[]> = {}
    for (const r of d?.rows ?? []) {
      const ready = r.constraints.length === 0
      if (readyOnly === 'ready' && !ready) continue
      if (readyOnly === 'blocked' && ready) continue
      const k = monday(r.es < todayIso() ? todayIso() : r.es)
      ;(out[k] ||= []).push(r)
    }
    return Object.entries(out).sort(([a], [b]) => a.localeCompare(b))
  }, [d, readyOnly])
  if (err) return <div className="bg-red-50 border border-red-200 text-red-800 rounded-xl p-4 text-sm">{err}</div>
  if (!d) return <div className="flex justify-center py-16"><Loader2 className="animate-spin text-green-600" /></div>
  const blocked = d.rows.filter(r => r.constraints.length).length
  return (<>
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <span className="text-slate-600">{d.rows.length} {t('milestones start in the next')} {d.weeks} {t('weeks ·')} <b className="text-amber-700">{blocked} {t('not ready')}</b></span>
      <div className="ml-auto flex gap-1 bg-white rounded-lg border border-slate-100 p-0.5">
        {([['all', 'All'], ['ready', 'Ready'], ['blocked', 'Not ready']] as const).map(([k, l]) => <button key={k} onClick={() => setReadyOnly(k)} className={`px-2.5 py-1 rounded-md font-semibold ${readyOnly === k ? 'bg-slate-900 text-white' : 'text-slate-600'}`}>{t(l)}</button>)}
      </div>
    </div>
    {groups.length === 0 && <p className="text-sm text-slate-400">{t('Nothing here.')}</p>}
    {groups.map(([wk, rows]) => (
      <div key={wk} className={CARD}>
        <p className="px-4 py-2 border-b border-slate-100 text-xs font-semibold text-slate-700">{t('Week of')} {shortDay(wk)}</p>
        <ul className="divide-y divide-slate-100">
          {rows.map(r => (
            <li key={r.project_id + r.code} className="px-4 py-2.5 text-sm flex flex-wrap gap-x-3 gap-y-1 items-start">
              <div className="flex-1 min-w-[220px]">
                <p>{r.critical && <AlertTriangle size={12} className="inline text-red-600 mr-1" />}<b>{r.name}</b>
                  <span className="text-xs text-slate-500"> · <Link href={`/staff/projects/${r.project_id}`} className="text-green-700 hover:underline">{r.job}</Link> {r.customer}{r.kw ? t(' · {kw} kW', { kw: String(r.kw) }) : ''}</span></p>
                <p className="text-[11px] text-slate-500">{shortDay(r.es)}–{shortDay(r.ef)} · {r.dur} {t('days ·')} {r.critical ? <span className="text-red-600 font-semibold">{t('critical')}</span> : t('float {v1}', { v1: String(r.float ?? '—') })}
                  {t(r.status === 'in_progress' ? ' · running' : '')}{r.days_late && r.days_late > 0 ? <span className="text-red-600"> {t('· job')} {r.days_late} {t('days late')}</span> : null}</p>
                {r.constraints.map(k => <p key={k.id} className="text-[11px] text-amber-800">⛔ {t(CONSTRAINT_LABEL[k.kind] ?? k.kind)}: {k.description}{k.owner_name ? ` · ${k.owner_name}` : ''}{k.need_by ? t(' · by {v1}', { v1: String(shortDay(k.need_by)) }) : ''}{t(!k.stage_code ? ' (whole job)' : '')}</p>)}
              </div>
              {r.constraints.length === 0
                ? <button onClick={() => onPlan(r.es < todayIso() ? todayIso() : r.es, r.project_id, r.code)} className="px-2.5 py-1 rounded-lg bg-green-50 text-green-700 text-xs font-semibold">{t('Ready · plan it')}</button>
                : <Link href={`/staff/projects/${r.project_id}`} className="px-2.5 py-1 rounded-lg bg-amber-50 text-amber-800 text-xs font-semibold">{t('Not ready · clear constraints')}</Link>}
            </li>))}
        </ul>
      </div>
    ))}
  </>)
}

// ── PPC and reasons ────────────────────────────────────────────
function PpcReport() {
  const { t } = useI18n()
  const supabase = createClient()
  const [d, setD] = useState<Ppc | null>(null)
  const [weeks, setWeeks] = useState(12)
  useEffect(() => { (async () => {
    const { data } = await supabase.rpc('ppc_report', { p_weeks: weeks })
    setD(data)
  })() // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [weeks])
  if (!d) return <div className="flex justify-center py-16"><Loader2 className="animate-spin text-green-600" /></div>
  const totalNot = d.reasons.reduce((a, r) => a + r.n, 0)
  let run = 0
  return (<>
    <div className="flex items-center gap-2 text-xs">
      <span className="text-slate-600">{t('Last')}</span>
      {[4, 12, 26].map(n => <button key={n} onClick={() => setWeeks(n)} className={`px-2.5 py-1 rounded-lg font-semibold ${weeks === n ? 'bg-slate-900 text-white' : 'bg-white border border-slate-100'}`}>{n} {t('weeks')}</button>)}
      <span className="ml-auto text-slate-500">{t('Target PPC')} {d.target}%</span>
    </div>
    <div className={`${CARD} p-4`}>
      <h3 className="font-semibold text-sm mb-3">{t('PPC by week')}</h3>
      {d.weeks.length === 0 ? <p className="text-sm text-slate-400">{t('No promises yet.')}</p> : (
        <div className="flex items-end gap-2 h-40 border-b border-slate-200 relative">
          <div className="absolute left-0 right-0 border-t border-dashed border-green-400" style={{ bottom: `${d.target}%` }} title={t('target {target}%', { target: String(d.target) })} />
          {d.weeks.map(x => (
            <div key={x.week} className="flex-1 flex flex-col items-center justify-end h-full min-w-[24px]" title={t('{done} of {closed} closed promises kept ({planned} made)', { done: String(x.done), closed: String(x.closed), planned: String(x.planned) })}>
              <span className={`text-[10px] font-semibold ${ppcTone(x.pct, d.target)}`}>{x.pct ?? '—'}</span>
              <div className={`w-full rounded-t ${x.pct == null ? 'bg-slate-200' : x.pct >= d.target ? 'bg-green-500' : x.pct >= d.target - 20 ? 'bg-amber-400' : 'bg-red-400'}`} style={{ height: `${x.pct ?? 2}%` }} />
              <span className="text-[10px] text-slate-400 mt-1 whitespace-nowrap">{shortDay(x.week)}</span>
            </div>))}
        </div>
      )}
    </div>
    <div className="grid md:grid-cols-3 gap-3">
      <div className={`${CARD} p-4`}>
        <h3 className="font-semibold text-sm mb-2">{t('Why promises were not kept')}</h3>
        {d.reasons.length === 0 ? <p className="text-xs text-slate-400">{t('None yet.')}</p> : d.reasons.map(r => {
          run += r.n
          return (
            <div key={r.reason} className="mb-1.5">
              <div className="flex justify-between text-xs"><span>{t(REASON_LABEL[r.reason] ?? r.reason)}</span><span className="tabular-nums text-slate-500">{r.n} · {Math.round(run / totalNot * 100)}{t('% cum.')}</span></div>
              <div className="h-2 bg-slate-100 rounded"><div className="h-2 rounded bg-red-400" style={{ width: `${r.n / d.reasons[0].n * 100}%` }} /></div>
            </div>)
        })}
        {d.reasons.length > 0 && <p className="text-[11px] text-slate-400 mt-2">{t('Fix the top one or two first: they usually cause most of the misses (Pareto).')}</p>}
      </div>
      <div className={`${CARD} p-4`}>
        <h3 className="font-semibold text-sm mb-2">{t('By person')}</h3>
        <table className="w-full text-xs"><tbody>{d.people.map(p => <tr key={p.name}><td className="py-1">{p.name}</td><td className="py-1 text-right tabular-nums text-slate-500">{p.done}/{p.closed}</td><td className={`py-1 text-right tabular-nums font-semibold ${ppcTone(p.pct, d.target)}`}>{p.pct}%</td></tr>)}</tbody></table>
        {d.people.length === 0 && <p className="text-xs text-slate-400">{t('None yet.')}</p>}
      </div>
      <div className={`${CARD} p-4`}>
        <h3 className="font-semibold text-sm mb-2">{t('By job card')}</h3>
        <table className="w-full text-xs"><tbody>{d.jobs.map(j => <tr key={j.project_id}><td className="py-1"><Link href={`/staff/projects/${j.project_id}`} className="text-green-700 hover:underline">{j.job}</Link> <span className="text-slate-400">{j.customer}</span></td><td className="py-1 text-right tabular-nums text-slate-500">{j.done}/{j.closed}</td><td className={`py-1 text-right tabular-nums font-semibold ${ppcTone(j.pct, d.target)}`}>{j.pct}%</td></tr>)}</tbody></table>
        {d.jobs.length === 0 && <p className="text-xs text-slate-400">{t('None yet.')}</p>}
      </div>
    </div>
  </>)
}

// ── CEO settings ───────────────────────────────────────────────
function PlanningSettings() {
  const { t } = useI18n()
  const supabase = createClient()
  const [open, setOpen] = useState(false)
  const [s, setS] = useState<{ lookahead_weeks: string; ppc_target: string; max_per_person_day: string; cpm: Record<string, { dur: number; deps: string[] }> } | null>(null)
  const [dur, setDur] = useState<Record<string, string>>({})
  const [msg, setMsg] = useState<{ t: string; ok: boolean } | null>(null)
  const load = async () => {
    const { data } = await supabase.from('business_settings').select('data').eq('key', 'planning').maybeSingle()
    const x = data?.data ?? {}
    setS({ lookahead_weeks: String(x.lookahead_weeks ?? 6), ppc_target: String(x.ppc_target ?? 80), max_per_person_day: String(x.max_per_person_day ?? 3), cpm: x.cpm ?? {} })
    setDur(Object.fromEntries(Object.entries(x.cpm ?? {}).map(([k, v]) => [k, String((v as { dur: number }).dur)])))
  }
  const save = async () => {
    if (!s) return
    const cpm = Object.fromEntries(Object.entries(s.cpm).map(([k, v]) => [k, { dur: Number(dur[k] ?? v.dur), deps: v.deps }]))
    const { error } = await supabase.rpc('set_planning_settings', { p_data: { lookahead_weeks: Number(s.lookahead_weeks), ppc_target: Number(s.ppc_target), max_per_person_day: Number(s.max_per_person_day), cpm } })
    setMsg(error ? { t: error.message, ok: false } : { t: 'Saved', ok: true })
  }
  return (
    <div className={`${CARD} p-4`}>
      <button onClick={() => { setOpen(!open); if (!s) load() }} className="font-semibold text-sm flex items-center gap-2"><Settings2 size={15} className="text-green-600" /> {t('Planning settings (CEO)')}</button>
      {open && s && (<div className="mt-3 space-y-3">
        <div className="grid grid-cols-3 gap-3 max-w-xl">
          <label className="text-xs text-slate-500">{t('Look-ahead (weeks)')}<input type="number" min="1" max="12" className={INPUT} value={s.lookahead_weeks} onChange={e => setS({ ...s, lookahead_weeks: e.target.value })} /></label>
          <label className="text-xs text-slate-500">{t('PPC target %')}<input type="number" min="10" max="100" className={INPUT} value={s.ppc_target} onChange={e => setS({ ...s, ppc_target: e.target.value })} /></label>
          <label className="text-xs text-slate-500">{t('Promises per person a day (0 = no limit)')}<input type="number" min="0" max="10" className={INPUT} value={s.max_per_person_day} onChange={e => setS({ ...s, max_per_person_day: e.target.value })} /></label>
        </div>
        <div>
          <p className="text-xs text-slate-500 mb-1">{t('Default milestone durations (calendar days) for the critical path. Change them for one job on its job card.')}</p>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
            {STAGES.filter(st => s.cpm[st.code]).map(st => (
              <label key={st.code} className="text-[11px] text-slate-500">{st.name}
                <input type="number" min="0" max="365" className={INPUT} value={dur[st.code] ?? ''} onChange={e => setDur({ ...dur, [st.code]: e.target.value })} /></label>))}
          </div>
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
