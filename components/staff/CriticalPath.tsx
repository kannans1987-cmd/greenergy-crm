'use client'

import { useCallback, useEffect, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { CONSTRAINT_KINDS, CONSTRAINT_LABEL, shortDay, type Cpm, type CpmStage } from '@/lib/planning'
import { GitBranch, Loader2, AlertTriangle, CheckCircle2, Plus, Info } from 'lucide-react'
import { useAutoRefresh } from '@/lib/auto-refresh'
import { useI18n } from '@/lib/i18n'

// Critical path (CPM) and the constraints log on a job card (supabase/planning_v1.sql)
const CARD = 'bg-white rounded-xl border border-slate-100 shadow-sm'
const INPUT = 'w-full px-2 py-1.5 border border-slate-200 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-green-500'
const DAY = 86400000
const t = (iso: string) => new Date(iso + 'T00:00:00').getTime()

export default function CriticalPath({ projectId }: { projectId: string }) {
  const { t: tr } = useI18n()
  const supabase = createClient()
  const [c, setC] = useState<Cpm | null>(null)
  const [hidden, setHidden] = useState(false)
  const [edit, setEdit] = useState<{ code: string; dur: string; deps: string[] } | null>(null)
  const [msg, setMsg] = useState<{ t: string; ok: boolean } | null>(null)
  const [people, setPeople] = useState<{ id: string; full_name: string }[]>([])
  const [kForm, setKForm] = useState<{ stage: string; kind: string; description: string; owner: string; need_by: string } | null>(null)
  const [showCleared, setShowCleared] = useState(false)
  const [showAll, setShowAll] = useState(false)

  const load = useCallback(async () => {
    const { data, error } = await supabase.rpc('project_cpm', { p_project: projectId })
    if (error) { setHidden(true); return }
    setC(data as Cpm)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId])
  useEffect(() => { load() }, [load])
  useAutoRefresh(load)
  const say = (t: string, ok = true) => { setMsg({ t, ok }); setTimeout(() => setMsg(null), 5000) }

  if (hidden) return null
  if (!c) return <div className={`${CARD} p-5 text-sm text-slate-400 flex items-center gap-2`}><Loader2 size={14} className="animate-spin" /> {tr('Critical path…')}</div>
  if (c.stages.length === 0) return null

  const name = (code: string) => c.stages.find(s => s.code === code)?.name ?? code
  const open = c.constraints.filter(k => k.status === 'open')
  const lo = t(c.start), hi = Math.max(t(c.finish), ...c.stages.map(s => t(s.ef)))
  const span = Math.max(DAY, hi - lo)
  const stages = showAll ? c.stages : c.stages.filter(s => !s.subsidy || s.status !== 'skipped')

  const saveStage = async (reset = false) => {
    if (!edit) return
    const { error } = await supabase.rpc('set_stage_plan', { p_project: projectId, p_code: edit.code,
      p_dur: reset ? null : Number(edit.dur), p_deps: reset ? null : edit.deps })
    if (error) { say(error.message, false); return }
    setEdit(null); say(tr('Plan updated')); load()
  }
  const applyDates = async () => {
    if (!window.confirm(tr('Copy the forecast finish dates into the planned dates of every open milestone?'))) return
    const { data, error } = await supabase.rpc('apply_cpm_dates', { p_project: projectId })
    if (error) say(error.message, false); else { say(tr('{data} planned dates updated — refresh to see them in the milestone list', { data: String(data) })); load() }
  }
  const openKForm = async () => {
    if (!people.length) {
      const { data } = await supabase.from('profiles').select('id, full_name').eq('status', 'active').order('full_name')
      setPeople(data ?? [])
    }
    setKForm({ stage: c.stages.find(s => !['completed', 'skipped'].includes(s.status))?.code ?? '', kind: 'material', description: '', owner: '', need_by: '' })
  }
  const addK = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!kForm) return
    const { error } = await supabase.rpc('add_constraint', { p_project: projectId, p_stage: kForm.stage || null, p_kind: kForm.kind,
      p_description: kForm.description, p_owner: kForm.owner || null, p_need_by: kForm.need_by || null })
    if (error) { say(error.message, false); return }
    setKForm(null); say(tr('Constraint added')); load()
  }
  const clearK = async (id: string) => {
    const note = window.prompt(tr('How was it cleared? (e.g. "Steel delivered, checked")'))
    if (note === null) return
    const { error } = await supabase.rpc('clear_constraint', { p_id: id, p_note: note })
    if (error) say(error.message, false); else load()
  }

  const bar = (s: CpmStage) => {
    const left = ((t(s.es) - lo) / span) * 100
    const width = Math.max(1.2, ((t(s.ef) - t(s.es)) / span) * 100)
    const tone = s.status === 'completed' ? 'bg-green-500' : s.status === 'skipped' ? 'bg-slate-200' : s.critical ? 'bg-red-500' : 'bg-blue-400'
    const slack = s.float && s.float > 0 ? (s.float * DAY / span) * 100 : 0
    return (
      <div className="relative h-3 bg-slate-50 rounded">
        <div className={`absolute top-0 h-3 rounded ${tone}`} style={{ left: `${left}%`, width: `${width}%` }} />
        {slack > 0 && <div className="absolute top-1 h-1 bg-blue-200 rounded" style={{ left: `${left + width}%`, width: `${slack}%` }} />}
      </div>
    )
  }

  return (
    <section className={`${CARD} print:hidden`}>
      <div className="px-5 py-3 border-b border-slate-100 flex flex-wrap items-center gap-2">
        <GitBranch size={16} className="text-green-600" />
        <h3 className="font-semibold text-sm text-slate-900">{tr('Critical path & constraints')}</h3>
        {c.forecast_commissioning && <span className="text-xs text-slate-600">{tr('Commissioning forecast')} <b>{shortDay(c.forecast_commissioning)}</b>{c.target ? <> {tr('· target')} {shortDay(c.target)}</> : null}</span>}
        {c.days_late != null && (c.days_late > 0
          ? <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-red-100 text-red-800">{c.days_late} {tr('days late')}</span>
          : <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-green-100 text-green-800">{c.days_late === 0 ? tr('on target') : tr('{v1} days to spare', { v1: String(-c.days_late) })}</span>)}
        {open.length > 0 && <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-100 text-amber-800">{open.length} {tr('open constraint')}{open.length === 1 ? '' : 's'}</span>}
        {c.can_plan && <button onClick={applyDates} className="ml-auto px-3 py-1.5 text-xs font-semibold rounded-lg bg-slate-900 text-white">{tr('Use forecast as planned dates')}</button>}
      </div>
      {msg && <p role="status" className={`mx-5 mt-3 text-sm ${msg.ok ? 'text-green-700' : 'text-red-700'}`}>{msg.t}</p>}

      <div className="p-5 space-y-1.5">
        <div className="flex items-center gap-3 text-[11px] text-slate-500 mb-2 flex-wrap">
          <span className="flex items-center gap-1"><i className="w-3 h-2 rounded bg-red-500 inline-block" /> {tr('critical (no float)')}</span>
          <span className="flex items-center gap-1"><i className="w-3 h-2 rounded bg-blue-400 inline-block" /> {tr('has float')}</span>
          <span className="flex items-center gap-1"><i className="w-3 h-2 rounded bg-green-500 inline-block" /> {tr('done')}</span>
          <span>{shortDay(c.start)} → {shortDay(c.finish)}</span>
          <button onClick={() => setShowAll(!showAll)} className="ml-auto text-green-700 hover:underline">{tr(showAll ? 'Hide skipped subsidy steps' : 'Show all')}</button>
        </div>
        {stages.map(s => (
          <div key={s.code}>
            <div className="grid grid-cols-12 gap-2 items-center text-xs">
              <div className="col-span-12 sm:col-span-4 truncate" title={s.name}>
                {s.critical && <AlertTriangle size={11} className="inline text-red-600 mr-1" />}
                {s.status === 'completed' && <CheckCircle2 size={11} className="inline text-green-600 mr-1" />}
                <span className={s.status === 'skipped' ? 'text-slate-400 line-through' : ''}>{s.name}</span>
              </div>
              <div className="col-span-7 sm:col-span-5">{bar(s)}</div>
              <div className="col-span-5 sm:col-span-3 text-right tabular-nums text-slate-600 whitespace-nowrap">
                {s.status === 'skipped' ? tr('skipped') : <>{shortDay(s.es)}–{shortDay(s.ef)} · {s.dur}d{s.float != null && <span className={s.float === 0 ? ' text-red-600 font-semibold' : ''}> {tr('· float')} {s.float}</span>}</>}
                {c.can_plan && s.status !== 'skipped' && s.status !== 'completed' && <button onClick={() => setEdit({ code: s.code, dur: String(s.base_dur), deps: s.deps })} className="ml-2 text-green-700 hover:underline">{tr('edit')}</button>}
              </div>
            </div>
            {edit?.code === s.code && (
              <div className="mt-1 mb-2 p-3 bg-slate-50 rounded-lg flex flex-wrap gap-3 items-end text-xs">
                <label className="text-slate-500">{tr('Days')}<input type="number" min="0" max="365" className={`${INPUT} w-20`} value={edit.dur} onChange={e => setEdit({ ...edit, dur: e.target.value })} /></label>
                <label className="text-slate-500 flex-1 min-w-[220px]">{tr('Waits for (Ctrl/⌘-click to choose several)')}
                  <select multiple className={`${INPUT} h-24`} value={edit.deps} onChange={e => setEdit({ ...edit, deps: Array.from(e.target.selectedOptions).map(o => o.value) })}>
                    {c.stages.slice(0, c.stages.findIndex(x => x.code === s.code)).map(x => <option key={x.code} value={x.code}>{x.name}</option>)}
                  </select></label>
                <button onClick={() => saveStage()} className="px-3 py-2 bg-green-600 text-white rounded-lg font-semibold">{tr('Save')}</button>
                {s.custom && <button onClick={() => saveStage(true)} className="px-3 py-2 text-slate-600">{tr('Back to default')}</button>}
                <button onClick={() => setEdit(null)} className="px-3 py-2 text-slate-600">{tr('Cancel')}</button>
              </div>
            )}
            {s.deps.length > 0 && edit?.code !== s.code && s.critical && <p className="text-[10px] text-slate-400 sm:pl-0 pl-1">{tr('waits for')} {s.deps.map(name).join(', ')}{s.slip ? tr(' · {v1} its planned date', { v1: String(s.slip > 0 ? `${s.slip} days after` : `${-s.slip} days before`) }) : ''}</p>}
          </div>
        ))}
        <details className="text-xs text-slate-500 pt-2">
          <summary className="cursor-pointer flex items-center gap-1"><Info size={12} /> {tr('How the critical path works')}</summary>
          <p className="mt-1">{tr('Each milestone takes some days and waits for earlier ones. Done milestones use their real dates; open ones cannot start before today.')} <b>{tr('Float')}</b> {tr('is how many days a milestone can slip without delaying the job. Red milestones have no float: a day lost there is a day lost on commissioning. Subsidy credits are tracked but never drive the critical path.')}</p>
        </details>
      </div>

      <div className="border-t border-slate-100 px-5 py-3">
        <div className="flex items-center gap-2 mb-2">
          <h4 className="text-sm font-semibold text-slate-800">{tr('Constraints (make-ready)')}</h4>
          <span className="text-[11px] text-slate-400">{tr('what must be in place before the work can start')}</span>
          <button onClick={() => kForm ? setKForm(null) : openKForm()} className="ml-auto flex items-center gap-1 text-xs font-semibold text-green-700"><Plus size={13} /> {tr('Add')}</button>
        </div>
        {kForm && (
          <form onSubmit={addK} className="grid grid-cols-2 sm:grid-cols-6 gap-2 mb-3 p-3 bg-slate-50 rounded-lg">
            <label className="text-xs text-slate-500 col-span-2">{tr('Milestone')}<select className={INPUT} value={kForm.stage} onChange={e => setKForm({ ...kForm, stage: e.target.value })}>
              <option value="">{tr('Whole job')}</option>{c.stages.filter(s => !['completed', 'skipped'].includes(s.status)).map(s => <option key={s.code} value={s.code}>{s.name}</option>)}</select></label>
            <label className="text-xs text-slate-500">{tr('Kind')}<select className={INPUT} value={kForm.kind} onChange={e => setKForm({ ...kForm, kind: e.target.value })}>
              {CONSTRAINT_KINDS.map(([k, l]) => <option key={k} value={k}>{tr(l)}</option>)}</select></label>
            <label className="text-xs text-slate-500 col-span-2 sm:col-span-3">{tr('What is missing')}<input required minLength={5} className={INPUT} value={kForm.description} onChange={e => setKForm({ ...kForm, description: e.target.value })} placeholder={tr('e.g. Inverter not yet delivered by distributor')} /></label>
            <label className="text-xs text-slate-500 col-span-2">{tr('Owner (clears it)')}<select className={INPUT} value={kForm.owner} onChange={e => setKForm({ ...kForm, owner: e.target.value })}>
              <option value="">{tr('Me')}</option>{people.map(p => <option key={p.id} value={p.id}>{p.full_name}</option>)}</select></label>
            <label className="text-xs text-slate-500">{tr('Needed by')}<input type="date" className={INPUT} value={kForm.need_by} onChange={e => setKForm({ ...kForm, need_by: e.target.value })} /></label>
            <div className="col-span-2 sm:col-span-3 flex items-end justify-end gap-2">
              <button type="button" onClick={() => setKForm(null)} className="px-3 py-2 text-xs text-slate-600">{tr('Cancel')}</button>
              <button className="px-4 py-2 bg-green-600 text-white rounded-lg text-xs font-semibold">{tr('Add constraint')}</button>
            </div>
          </form>
        )}
        {c.constraints.length === 0 ? <p className="text-xs text-slate-400">{tr('None. Before promising work in the weekly plan, note anything missing here (material, approval, payment, site access).')}</p> : (
          <ul className="space-y-1 text-sm">
            {c.constraints.filter(k => showCleared || k.status === 'open').map(k => (
              <li key={k.id} className={`flex flex-wrap gap-x-2 items-baseline ${k.status === 'cleared' ? 'text-slate-400' : ''}`}>
                <span className={`text-[11px] px-1.5 rounded ${k.status === 'open' ? 'bg-amber-100 text-amber-800' : 'bg-slate-100'}`}>{tr(CONSTRAINT_LABEL[k.kind] ?? k.kind)}</span>
                <span className="flex-1 min-w-[180px]">{k.description}
                  <span className="text-xs text-slate-400"> · {k.stage_code ? name(k.stage_code) : tr('whole job')} · {k.owner_name ?? '—'}{k.need_by ? tr(' · by {v1}', { v1: String(shortDay(k.need_by)) }) : ''}</span>
                  {k.status === 'cleared' && <span className="block text-xs">{tr('Cleared by')} {k.cleared_by_name}: {k.clear_note}</span>}</span>
                {k.status === 'open' && <button onClick={() => clearK(k.id)} className="text-xs text-green-700 font-semibold">{tr('Cleared')}</button>}
              </li>))}
          </ul>
        )}
        {c.constraints.some(k => k.status === 'cleared') && <button onClick={() => setShowCleared(!showCleared)} className="mt-1 text-xs text-green-700 hover:underline">{tr(showCleared ? 'Hide' : 'Show')} {tr('cleared')}</button>}
      </div>
    </section>
  )
}
