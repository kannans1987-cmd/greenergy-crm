'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import Header from '@/components/staff/Header'
import { createClient } from '@/lib/supabase/client'
import { inr, todayIso } from '@/lib/workflow'
import {
  KZ_AREAS, KZ_AREA_LABEL, KZ_BENEFITS, KZ_BENEFIT_LABEL, KZ_STATUS, FOCUS_STEPS, FOCUS_LABEL, LANE_LABEL, RACI_LETTERS, RACI_ISSUE,
  type Kaizen, type RaciPosition, type RaciProcess, type TocStage,
} from '@/lib/improve'
import { Loader2, Lightbulb, ThumbsUp, Plus, Printer, AlertTriangle, Info, Settings2 } from 'lucide-react'
import { useAutoRefresh } from '@/lib/auto-refresh'
import { useI18n } from '@/lib/i18n'

// Continuous improvement (supabase/improve_v1.sql): Kaizen ideas (PDCA), RACI "who does what", and the
// Theory of Constraints bottleneck finder.
const CARD = 'bg-white rounded-xl border border-slate-100 shadow-sm'
const INPUT = 'w-full px-2 py-1.5 border border-slate-200 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-green-500'
type Tab = 'kaizen' | 'raci' | 'toc'
type Me = { id: string; role: string; allocation_level: string | null }
interface Prefill { title?: string; problem?: string; area?: string; toc_ref?: string; focus_step?: string; ncr?: string }
const dmy = (d: string | null) => d ? new Date(d.length === 10 ? d + 'T00:00:00' : d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : '—'
const needsUpdate = (m: string) => /schema cache|Could not find|does not exist/i.test(m) ? 'This needs the latest database update (supabase/improve_v1.sql). Ask the CEO to run it.' : m

export default function ImprovePage() {
  const { t: tr } = useI18n()
  const supabase = createClient()
  const [me, setMe] = useState<Me | null>(null)
  const [tab, setTab] = useState<Tab>('kaizen')
  const [prefill, setPrefill] = useState<Prefill | null>(null)
  useEffect(() => { (async () => {
    const q = new URLSearchParams(window.location.search)
    const t = q.get('tab'); if (t === 'raci' || t === 'toc' || t === 'kaizen') setTab(t)
    if (q.get('ncr')) setPrefill({ ncr: q.get('ncr')!, area: 'quality', title: q.get('title') ?? '' })
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return
    const { data } = await supabase.from('profiles').select('id, role, allocation_level').eq('id', user.id).single()
    setMe(data)
  })() // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const planner = !!me && (me.role === 'admin' || me.role === 'task_manager' || ['senior', 'junior', 'project'].includes(me.allocation_level ?? ''))
  const flowViewer = planner || me?.allocation_level === 'bdm'
  const go = (t: Tab) => { setTab(t); window.history.replaceState(null, '', `?tab=${t}`) }

  return (
    <div className="flex flex-col min-h-screen bg-slate-50">
      <Header title="Improve" subtitle="Kaizen: small improvements by everyone · RACI: who does what · Bottlenecks: where work waits" />
      <div className="flex-1 p-4 sm:p-6 max-w-7xl mx-auto w-full space-y-4">
        <div className="flex gap-1 bg-white rounded-xl p-1 border border-slate-100 shadow-sm w-fit print:hidden">
          {([['kaizen', 'Kaizen ideas'], ['raci', 'Who does what (RACI)'], ...(flowViewer ? [['toc', 'Bottlenecks']] : [])] as [Tab, string][]).map(([k, l]) =>
            <button key={k} onClick={() => go(k)} className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${tab === k ? 'bg-slate-900 text-white' : 'text-slate-600'}`}>{tr(l)}</button>)}
        </div>
        {me && tab === 'kaizen' && <KaizenTab me={me} planner={planner} prefill={prefill} clearPrefill={() => setPrefill(null)} />}
        {me && tab === 'raci' && <RaciTab />}
        {me && tab === 'toc' && flowViewer && <TocTab onIdea={p => { setPrefill(p); go('kaizen') }} />}
      </div>
    </div>
  )
}

// ═══ Kaizen ═══════════════════════════════════════════════════
function KaizenTab({ me, planner, prefill, clearPrefill }: { me: Me; planner: boolean; prefill: Prefill | null; clearPrefill: () => void }) {
  const { t: tr } = useI18n()
  const supabase = createClient()
  const [filter, setFilter] = useState('active')
  const [rows, setRows] = useState<Kaizen[] | null>(null)
  const [stats, setStats] = useState<{ submitted: number; done: number; in_progress: number; waiting_review: number; saving_month: number; participation_pct: number | null; contributors: number; staff: number; avg_days_to_decide: number | null; top: { name: string; ideas: number; done: number }[] } | null>(null)
  const [err, setErr] = useState('')
  const [openId, setOpenId] = useState<string | null>(null)
  const [people, setPeople] = useState<{ id: string; full_name: string }[]>([])
  const [form, setForm] = useState<{ title: string; problem: string; proposal: string; area: string; benefit: string; saving: string; effort: string; toc_ref: string; focus_step: string; ncr: string } | null>(null)
  const load = useCallback(async () => {
    const [{ data, error }, s] = await Promise.all([supabase.rpc('kaizen_list', { p_status: filter }), supabase.rpc('kaizen_stats', { p_days: 90 })])
    if (error) setErr(needsUpdate(error.message)); else { setErr(''); setRows(data) }
    if (s.data) setStats(s.data)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filter])
  useEffect(() => { load() }, [load])
  useAutoRefresh(load)
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('idea')
    if (id) { setOpenId(id); setFilter('all') }
    supabase.from('profiles').select('id, full_name').eq('status', 'active').order('full_name').then(({ data }) => setPeople(data ?? []))
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useEffect(() => {
    if (prefill) setForm({ title: prefill.title ?? '', problem: prefill.problem ?? '', proposal: '', area: prefill.area ?? 'project', benefit: 'time', saving: '', effort: 'low',
      toc_ref: prefill.toc_ref ?? '', focus_step: prefill.focus_step ?? '', ncr: prefill.ncr ?? '' })
  }, [prefill])
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!form) return
    const { error } = await supabase.rpc('submit_kaizen', { p_title: form.title, p_problem: form.problem, p_proposal: form.proposal, p_area: form.area,
      p_benefit: form.benefit, p_saving: Number(form.saving || 0), p_effort: form.effort, p_toc_ref: form.toc_ref || null, p_focus: form.focus_step || null, p_ncr: form.ncr || null })
    if (error) { setErr(needsUpdate(error.message)); return }
    setForm(null); clearPrefill(); setFilter('active'); load()
  }
  const newForm = () => setForm({ title: '', problem: '', proposal: '', area: 'project', benefit: 'time', saving: '', effort: 'low', toc_ref: '', focus_step: '', ncr: '' })

  return (<>
    {stats && (
      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        <Tile label={tr('Ideas (90 days)')} value={String(stats.submitted)} sub={tr('{waiting_review} waiting for review', { waiting_review: String(stats.waiting_review) })} />
        <Tile label={tr('In progress')} value={String(stats.in_progress)} sub={tr('plan · do · check')} />
        <Tile label={tr('Made standard (90 days)')} value={String(stats.done)} tone="text-green-700" />
        <Tile label={tr('Savings from done ideas')} value={`${inr(stats.saving_month)}/mo`} tone="text-green-700" sub={tr('measured at Check, before GST')} />
        <Tile label={tr('Staff taking part')} value={stats.participation_pct == null ? '—' : `${stats.participation_pct}%`} sub={tr('{contributors} people gave ideas · aim: everyone, one a month', { contributors: String(stats.contributors) })} />
      </div>
    )}
    {stats && stats.top.length > 0 && (
      <div className={`${CARD} px-4 py-2 text-xs text-slate-600 flex flex-wrap gap-x-4 gap-y-1 items-center`}>
        <span className="font-semibold text-slate-800">{tr('Top contributors (90 days):')}</span>
        {stats.top.map(t => <span key={t.name}>{t.name} · {t.ideas} {tr('idea')}{t.ideas === 1 ? '' : 's'}{t.done ? tr(', {done} done', { done: String(t.done) }) : ''}</span>)}
      </div>
    )}
    <div className="flex flex-wrap items-center gap-2">
      <div className="flex gap-1 bg-white rounded-lg border border-slate-100 p-0.5 text-xs">
        {[['active', 'Active'], ['mine', 'Mine'], ['submitted', 'To review'], ['done', 'Done'], ['parked', 'Later'], ['rejected', 'Not taken up'], ['all', 'All']].map(([k, l]) =>
          <button key={k} onClick={() => setFilter(k)} className={`px-2.5 py-1 rounded-md font-semibold ${filter === k ? 'bg-slate-900 text-white' : 'text-slate-600'}`}>{tr(l)}</button>)}
      </div>
      <button onClick={() => form ? setForm(null) : newForm()} className="ml-auto flex items-center gap-1 px-3 py-1.5 rounded-lg bg-green-600 text-white text-xs font-semibold"><Lightbulb size={13} /> {tr('Suggest an improvement')}</button>
    </div>
    {form && (
      <form onSubmit={submit} className={`${CARD} p-4 grid grid-cols-2 md:grid-cols-4 gap-2`}>
        {(form.toc_ref || form.ncr) && <p className="col-span-2 md:col-span-4 text-xs bg-amber-50 text-amber-800 rounded-lg px-3 py-2">
          {form.toc_ref && <>{tr('For the bottleneck')} <b>{form.toc_ref.split(':')[1]?.replace(/_/g, ' ')}</b>{form.focus_step ? ` · ${FOCUS_LABEL[form.focus_step]}` : ''}. </>}
          {form.ncr && <>{tr('Linked to a quality problem report (NCR).')}</>}</p>}
        <label className="text-xs text-slate-500 col-span-2 md:col-span-4">{tr('Short title')}<input required minLength={5} maxLength={120} className={INPUT} value={form.title} onChange={e => setForm({ ...form, title: e.target.value })} placeholder={tr('e.g. Crimping tool in every site kit')} /></label>
        <label className="text-xs text-slate-500 col-span-2">{tr('The problem today')}<textarea required minLength={10} rows={3} className={INPUT} value={form.problem} onChange={e => setForm({ ...form, problem: e.target.value })} placeholder={tr('What goes wrong, how often, what it costs')} /></label>
        <label className="text-xs text-slate-500 col-span-2">{tr('Your idea')}<textarea required minLength={10} rows={3} className={INPUT} value={form.proposal} onChange={e => setForm({ ...form, proposal: e.target.value })} placeholder={tr('What should we do differently?')} /></label>
        <label className="text-xs text-slate-500">{tr('Area')}<select className={INPUT} value={form.area} onChange={e => setForm({ ...form, area: e.target.value })}>{KZ_AREAS.map(([k, l]) => <option key={k} value={k}>{tr(l)}</option>)}</select></label>
        <label className="text-xs text-slate-500">{tr('Main benefit')}<select className={INPUT} value={form.benefit} onChange={e => setForm({ ...form, benefit: e.target.value })}>{KZ_BENEFITS.map(([k, l]) => <option key={k} value={k}>{tr(l)}</option>)}</select></label>
        <label className="text-xs text-slate-500">{tr('Saving ₹ a month (guess, optional)')}<input type="number" min="0" className={INPUT} value={form.saving} onChange={e => setForm({ ...form, saving: e.target.value })} /></label>
        <label className="text-xs text-slate-500">{tr('Effort')}<select className={INPUT} value={form.effort} onChange={e => setForm({ ...form, effort: e.target.value })}><option value="low">{tr('Small: can do this week')}</option><option value="medium">{tr('Medium')}</option><option value="high">{tr('Big: needs money or time')}</option></select></label>
        <div className="col-span-2 md:col-span-4 flex justify-end gap-2"><button type="button" onClick={() => { setForm(null); clearPrefill() }} className="px-3 py-2 text-xs text-slate-600">{tr('Cancel')}</button><button className="px-4 py-2 bg-green-600 text-white rounded-lg text-xs font-semibold">{tr('Submit idea')}</button></div>
      </form>
    )}
    {err && <div className="bg-red-50 border border-red-200 text-red-800 rounded-xl p-3 text-sm">{err}</div>}
    {!rows && !err && <div className="flex justify-center py-10"><Loader2 className="animate-spin text-green-600" /></div>}
    {rows && rows.length === 0 && <p className="text-sm text-slate-400">{tr('No ideas here yet. Every small idea counts: if something wastes your time, suggest a fix.')}</p>}
    <div className="space-y-2">
      {rows?.map(k => <KaizenCard key={k.id} k={k} open={openId === k.id} toggle={() => setOpenId(openId === k.id ? null : k.id)} me={me} planner={planner} people={people} reload={load} />)}
    </div>
    <details className={`${CARD} p-4 text-sm text-slate-600`}>
      <summary className="cursor-pointer font-semibold text-slate-800 flex items-center gap-2"><Info size={15} className="text-green-600" /> {tr('How Kaizen works here')}</summary>
      <ul className="mt-2 list-disc pl-5 space-y-1 text-[13px]">
        <li>{tr('Anyone suggests an improvement: small, cheap, quick ideas are the best. Vote for ideas you like.')}</li>
        <li>{tr('A planner reviews new ideas within a week:')} <b>{tr('Plan')}</b> {tr('(who, by when, how we will know it worked), keep for later, or not taken up (always with the reason).')}</li>
        <li><b>{tr('Do')}</b>{tr(': try it on a small scale.')} <b>{tr('Check')}</b>{tr(': did it work? Measure it.')} <b>{tr('Act')}</b>{tr(': if it worked, make it the standard (checklist, kit list, SOP, training); if not, plan again.')}</li>
      </ul>
    </details>
  </>)
}

function KaizenCard({ k, open, toggle, me, planner, people, reload }: { k: Kaizen; open: boolean; toggle: () => void; me: Me; planner: boolean; people: { id: string; full_name: string }[]; reload: () => void }) {
  const { t } = useI18n()
  const supabase = createClient()
  const [err, setErr] = useState('')
  const [rv, setRv] = useState({ owner: '', due: '', plan: '', note: '' })
  const [note, setNote] = useState('')
  const [eff, setEff] = useState<boolean | null>(null)
  const [saving, setSaving] = useState('')
  const isOwner = k.owner_id === me.id
  const call = async (fn: string, args: Record<string, unknown>) => {
    setErr('')
    const { error } = await supabase.rpc(fn, args)
    if (error) setErr(needsUpdate(error.message)); else { setNote(''); setSaving(''); setEff(null); reload() }
  }
  const step = ['plan', 'do', 'check', 'done'].indexOf(k.status)
  return (
    <div className={`${CARD} ${k.overdue ? 'border-red-200' : ''}`}>
      <div className="px-4 py-3 flex flex-wrap items-center gap-2 text-sm">
        <button onClick={toggle} className="flex-1 min-w-[240px] text-left flex items-center gap-2">
          <span className="font-mono text-xs text-slate-500">{k.kz_number}</span>
          <span className="font-medium truncate">{t(k.title)}</span>
        </button>
        <span className="text-xs text-slate-500">{t(KZ_AREA_LABEL[k.area])} · {k.raised_by_name}</span>
        {k.overdue && <span className="text-[11px] px-1.5 rounded bg-red-600 text-white">{t('overdue')}</span>}
        <span className={`text-[11px] px-2 py-0.5 rounded-full ${KZ_STATUS[k.status]?.[1]}`}>{KZ_STATUS[k.status]?.[0]}{k.cycle > 1 ? t(' · try {cycle}', { cycle: String(k.cycle) }) : ''}</span>
        <button disabled={k.raised_by === me.id || (['done', 'rejected'].includes(k.status) && !k.my_vote)} onClick={() => call('vote_kaizen', { p_id: k.id })}
          title={t(k.raised_by === me.id ? 'Your own idea' : 'Vote')} className={`flex items-center gap-1 text-xs px-2 py-1 rounded-lg border ${k.my_vote ? 'bg-green-600 text-white border-green-600' : 'border-slate-200 text-slate-600'} disabled:opacity-50`}>
          <ThumbsUp size={12} /> {k.votes}</button>
      </div>
      {open && (
        <div className="px-4 pb-4 space-y-3 text-sm border-t border-slate-100 pt-3">
          {step >= 0 && <div className="flex gap-1 text-[11px] font-semibold">{['Plan', 'Do', 'Check', 'Act'].map((s, i) =>
            <span key={s} className={`flex-1 text-center py-1 rounded ${i <= step ? 'bg-green-600 text-white' : 'bg-slate-100 text-slate-400'}`}>{s}</span>)}</div>}
          <div className="grid md:grid-cols-2 gap-3">
            <div><p className="text-xs font-semibold text-slate-500">{t('Problem today')}</p><p className="whitespace-pre-line">{k.problem}</p></div>
            <div><p className="text-xs font-semibold text-slate-500">{t('Idea')}</p><p className="whitespace-pre-line">{k.proposal}</p></div>
          </div>
          <p className="text-xs text-slate-500">{t(KZ_BENEFIT_LABEL[k.benefit])} {t('· effort')} {k.effort}{k.est_saving ? t(' · guessed saving {v1}/mo', { v1: String(inr(k.est_saving)) }) : ''} {t('· suggested')} {dmy(k.created_at)}
            {k.toc_ref && <> {t('· bottleneck:')} {k.toc_ref.split(':')[1]?.replace(/_/g, ' ')}{k.focus_step ? ` (${FOCUS_LABEL[k.focus_step]})` : ''}</>}
            {k.ncr_id && <> · <Link href={`/staff/quality?ncr=${k.ncr_id}`} className="text-green-700 hover:underline">{k.ncr_number}</Link></>}</p>
          {(k.plan_note || k.decision_note) && (
            <div className="bg-slate-50 rounded-lg p-3 text-xs space-y-1">
              {k.decision_note && <p><b>{k.decided_by_name}:</b> {k.decision_note}</p>}
              {k.plan_note && <p className="whitespace-pre-line"><b>{t('Plan:')}</b> {k.plan_note}</p>}
              {k.owner_name && <p><b>{t('Owner:')}</b> {k.owner_name} {t('· due')} {dmy(k.due_date)}</p>}
              {k.do_note && <p><b>{t('Do:')}</b> {k.do_note}</p>}
              {k.check_note && <p><b>{t('Check:')}</b> {t(k.effective ? 'worked' : 'did not work')}. {k.check_note}{k.actual_saving ? t(' · saving {v1}/mo', { v1: String(inr(k.actual_saving)) }) : ''}</p>}
              {k.standard_note && <p><b>{t('Standard:')}</b> {k.standard_note}</p>}
            </div>
          )}

          {['submitted', 'parked'].includes(k.status) && planner && (
            <div className="border border-slate-100 rounded-lg p-3 space-y-2">
              <p className="text-xs font-semibold text-slate-700">{t('Review')}</p>
              <div className="grid grid-cols-2 gap-2">
                <select className={INPUT} value={rv.owner} onChange={e => setRv({ ...rv, owner: e.target.value })}><option value="">{t('Who carries it out…')}</option>{people.map(p => <option key={p.id} value={p.id}>{p.full_name}</option>)}</select>
                <input type="date" min={todayIso()} className={INPUT} value={rv.due} onChange={e => setRv({ ...rv, due: e.target.value })} />
              </div>
              <textarea rows={2} className={INPUT} placeholder={t('Plan: what will be tried, and how we will know it worked')} value={rv.plan} onChange={e => setRv({ ...rv, plan: e.target.value })} />
              <input className={INPUT} placeholder={t('Note to the person (needed if not taken up)')} value={rv.note} onChange={e => setRv({ ...rv, note: e.target.value })} />
              <div className="flex flex-wrap gap-2">
                <button onClick={() => call('review_kaizen', { p_id: k.id, p_decision: 'plan', p_owner: rv.owner || null, p_due: rv.due || null, p_plan: rv.plan, p_note: rv.note })} className="px-3 py-1.5 bg-green-600 text-white rounded-lg text-xs font-semibold">{t('Approve → Plan')}</button>
                {k.status !== 'parked' && <button onClick={() => call('review_kaizen', { p_id: k.id, p_decision: 'parked', p_owner: null, p_due: null, p_plan: null, p_note: rv.note })} className="px-3 py-1.5 bg-slate-200 text-slate-700 rounded-lg text-xs font-semibold">{t('Keep for later')}</button>}
                <button onClick={() => call('review_kaizen', { p_id: k.id, p_decision: 'rejected', p_owner: null, p_due: null, p_plan: null, p_note: rv.note })} className="px-3 py-1.5 text-slate-500 hover:text-red-600 text-xs">{t('Not taken up')}</button>
              </div>
            </div>
          )}
          {k.status === 'plan' && (planner || isOwner) && (
            <div className="flex flex-wrap gap-2 items-end border border-slate-100 rounded-lg p-3">
              <label className="text-xs text-slate-500 flex-1 min-w-[220px]">{t('Do: what are you trying?')}<input className={INPUT} value={note} onChange={e => setNote(e.target.value)} /></label>
              <button onClick={() => call('kaizen_step', { p_id: k.id, p_step: 'do', p_note: note, p_effective: null, p_saving: null })} className="px-3 py-2 bg-amber-500 text-white rounded-lg text-xs font-semibold">{t('Start trying it')}</button>
            </div>
          )}
          {k.status === 'do' && (planner || isOwner) && (
            <div className="flex flex-wrap gap-2 items-end border border-slate-100 rounded-lg p-3">
              <label className="text-xs text-slate-500 flex-1 min-w-[220px]">{t('Check: what was the result?')}<input className={INPUT} value={note} onChange={e => setNote(e.target.value)} placeholder={t('Measure it: time saved, mistakes avoided…')} /></label>
              <div className="flex gap-1 text-xs">
                <button onClick={() => setEff(true)} className={`px-2.5 py-2 rounded-lg border ${eff === true ? 'bg-green-600 text-white border-green-600' : 'border-slate-200'}`}>{t('Worked')}</button>
                <button onClick={() => setEff(false)} className={`px-2.5 py-2 rounded-lg border ${eff === false ? 'bg-red-600 text-white border-red-600' : 'border-slate-200'}`}>{t('Did not work')}</button>
              </div>
              {eff && <label className="text-xs text-slate-500 w-36">{t('Saving ₹ a month')}<input type="number" min="0" className={INPUT} value={saving} onChange={e => setSaving(e.target.value)} /></label>}
              <button onClick={() => call('kaizen_step', { p_id: k.id, p_step: 'check', p_note: note, p_effective: eff, p_saving: Number(saving || 0) })} className="px-3 py-2 bg-cyan-600 text-white rounded-lg text-xs font-semibold">{t('Record result')}</button>
            </div>
          )}
          {k.status === 'check' && planner && (
            <div className="flex flex-wrap gap-2 items-end border border-slate-100 rounded-lg p-3">
              <label className="text-xs text-slate-500 flex-1 min-w-[220px]">{t(k.effective ? 'Act: how does it become the standard?' : 'Act: what to change in the next try?')}
                <input className={INPUT} value={note} onChange={e => setNote(e.target.value)} placeholder={t(k.effective ? 'Checklist, SOP, kit list, training…' : '')} /></label>
              <button onClick={() => call('kaizen_step', { p_id: k.id, p_step: 'act', p_note: note, p_effective: null, p_saving: null })} className={`px-3 py-2 text-white rounded-lg text-xs font-semibold ${k.effective ? 'bg-green-600' : 'bg-blue-600'}`}>{t(k.effective ? 'Make it the standard' : 'Plan again')}</button>
            </div>
          )}
          {k.status === 'check' && !planner && <p className="text-xs text-slate-500">{t('Waiting for a planner to make it the standard.')}</p>}
          {err && <p role="alert" className="text-sm text-red-700">{err}</p>}
        </div>
      )}
    </div>
  )
}

// ═══ RACI ═════════════════════════════════════════════════════
function RaciTab() {
  const { t } = useI18n()
  const supabase = createClient()
  const [m, setM] = useState<{ can_edit: boolean; positions: RaciPosition[]; my_positions: string[]; processes: RaciProcess[] } | null>(null)
  const [err, setErr] = useState('')
  const [newName, setNewName] = useState('')
  const [editPos, setEditPos] = useState<RaciPosition[] | null>(null)
  const load = useCallback(async () => {
    const { data, error } = await supabase.rpc('raci_matrix')
    if (error) setErr(needsUpdate(error.message)); else { setErr(''); setM(data) }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useEffect(() => { load() }, [load])
  useAutoRefresh(load)
  const run = async (fn: string, args: Record<string, unknown>) => {
    const { error } = await supabase.rpc(fn, args)
    if (error) setErr(needsUpdate(error.message)); else { setErr(''); load() }
  }
  const cycle = (p: RaciProcess, key: string) => {
    const order = ['', 'R', 'A', 'C', 'I']
    const next = order[(order.indexOf(p.cells[key] ?? '') + 1) % order.length]
    run('set_raci_cell', { p_process: p.id, p_position: key, p_letter: next || null })
  }
  if (err && !m) return <div className="bg-red-50 border border-red-200 text-red-800 rounded-xl p-4 text-sm">{err}</div>
  if (!m) return <div className="flex justify-center py-16"><Loader2 className="animate-spin text-green-600" /></div>
  const mine = m.processes.filter(p => p.active && p.mine.length > 0)
  const issues = m.processes.filter(p => p.active && p.issues.length > 0)
  return (<>
    <div className="flex flex-wrap gap-2 items-center text-xs">
      {Object.entries(RACI_LETTERS).map(([l, [n, d, c]]) => <span key={l} className="flex items-center gap-1"><span className={`w-6 h-6 rounded flex items-center justify-center font-bold ${c}`}>{t(l)}</span><b>{n}</b> <span className="text-slate-500">{d}</span></span>)}
      <button onClick={() => window.print()} className="ml-auto flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-200 bg-white print:hidden"><Printer size={13} /> {t('Print')}</button>
    </div>
    {mine.length > 0 && (
      <div className={`${CARD} p-4 print:hidden`}>
        <h3 className="font-semibold text-sm mb-2">{t('My responsibilities')}</h3>
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-1.5 text-sm">
          {mine.map(p => <div key={p.id} className="flex items-center gap-2">{p.mine.map(l => <span key={l} className={`w-5 h-5 rounded text-[11px] flex items-center justify-center font-bold ${RACI_LETTERS[l][2]}`}>{t(l)}</span>)}<span>{p.name}</span></div>)}
        </div>
      </div>
    )}
    {m.can_edit && issues.length > 0 && (
      <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 text-xs text-amber-900 print:hidden">
        <p className="font-semibold flex items-center gap-1"><AlertTriangle size={13} /> {t('Fix these:')}</p>
        {issues.map(p => <p key={p.id}>{p.name}: {p.issues.map(i => RACI_ISSUE[i]).join('; ')}</p>)}
      </div>
    )}
    <div className={`${CARD} overflow-x-auto`}>
      <table className="w-full text-sm">
        <thead><tr className="border-b border-slate-100">
          <th className="text-left px-3 py-2 text-xs text-slate-500 font-semibold min-w-[200px]">{t('Process')}</th>
          {m.positions.map(p => <th key={p.key} className={`px-1 py-2 text-[11px] font-semibold align-bottom min-w-[70px] ${m.my_positions.includes(p.key) ? 'text-green-700' : 'text-slate-600'}`}
            title={(p.holders ?? []).join(', ') || t('Nobody holds this position yet: set their designation in Staff')}>
            {t(p.label)}<div className="font-normal text-slate-400">{(p.holders ?? []).length || t('nobody')}</div></th>)}
        </tr></thead>
        <tbody>
          {m.processes.map(p => (
            <tr key={p.id} className={`border-b border-slate-50 ${p.active ? '' : 'opacity-40'}`}>
              <td className="px-3 py-1.5">
                <span className={p.issues.length ? 'text-amber-800' : ''}>{p.name}</span>
                {m.can_edit && <span className="print:hidden">
                  <button onClick={() => { const n = window.prompt(t('Process name'), p.name); if (n) run('save_raci_process', { p_id: p.id, p_name: n, p_area: p.area, p_note: p.note, p_active: p.active, p_sort: p.sort_order }) }} className="ml-2 text-[11px] text-slate-400 hover:text-green-700">{t('rename')}</button>
                  <button onClick={() => run('save_raci_process', { p_id: p.id, p_name: p.name, p_area: p.area, p_note: p.note, p_active: !p.active, p_sort: p.sort_order })} className="ml-1 text-[11px] text-slate-400 hover:text-red-600">{t(p.active ? 'hide' : 'show')}</button>
                </span>}
              </td>
              {m.positions.map(pos => {
                const l = p.cells[pos.key]
                return <td key={pos.key} className="text-center py-1">
                  {m.can_edit
                    ? <button onClick={() => cycle(p, pos.key)} className={`w-7 h-7 rounded font-bold text-xs ${l ? RACI_LETTERS[l][2] : 'border border-dashed border-slate-200 text-slate-300 hover:border-green-400'}`}>{t(l ?? '·')}</button>
                    : l ? <span className={`inline-flex w-7 h-7 rounded font-bold text-xs items-center justify-center ${RACI_LETTERS[l][2]}`}>{t(l)}</span> : null}
                </td>
              })}
            </tr>))}
        </tbody>
      </table>
    </div>
    {m.can_edit && (
      <div className={`${CARD} p-4 space-y-3 print:hidden`}>
        <p className="text-xs text-slate-500">{t('CEO: click a cell to change it (blank → R → A → C → I → blank). Each process needs exactly one A and at least one R.')}</p>
        <div className="flex gap-2">
          <input className={`${INPUT} max-w-sm`} placeholder={t('New process, e.g. Customer complaints')} value={newName} onChange={e => setNewName(e.target.value)} />
          <button onClick={() => { if (newName.trim()) { run('save_raci_process', { p_id: null, p_name: newName, p_area: 'other', p_note: null, p_active: true, p_sort: null }); setNewName('') } }} className="flex items-center gap-1 px-3 py-1.5 bg-slate-900 text-white rounded-lg text-xs font-semibold"><Plus size={13} /> {t('Add process')}</button>
        </div>
        <button onClick={() => setEditPos(editPos ? null : m.positions.map(({ holders: _h, ...p }) => p))} className="font-semibold text-sm flex items-center gap-2"><Settings2 size={15} className="text-green-600" /> {t('Positions (columns)')}</button>
        {editPos && (
          <div className="space-y-1.5">
            <p className="text-[11px] text-slate-500">{t('Staff are placed in a position when their designation contains one of the words (separate words with |), or by their allocation level.')}</p>
            {editPos.map((p, i) => (
              <div key={i} className="grid grid-cols-12 gap-2 items-center">
                <input className={`${INPUT} col-span-3`} value={p.label} onChange={e => { const x = [...editPos]; x[i] = { ...p, label: e.target.value }; setEditPos(x) }} />
                {p.ceo ? <span className="col-span-6 text-xs text-slate-500">{t('The CEO')}</span> : <>
                  <input className={`${INPUT} col-span-4`} placeholder={t('designation words, e.g. store|purchase')} value={p.match ?? ''} onChange={e => { const x = [...editPos]; x[i] = { ...p, match: e.target.value }; setEditPos(x) }} />
                  <select className={`${INPUT} col-span-2`} value={p.level ?? ''} onChange={e => { const x = [...editPos]; x[i] = { ...p, level: e.target.value || undefined }; setEditPos(x) }}>
                    <option value="">{t('no level')}</option><option value="project">{t('Project Manager')}</option><option value="bdm">{t('BDM')}</option><option value="senior">{t('Senior allocator')}</option><option value="junior">{t('Junior allocator')}</option></select></>}
                <button onClick={() => setEditPos(editPos.filter((_, j) => j !== i))} className="col-span-1 text-xs text-slate-400 hover:text-red-600">{t('remove')}</button>
              </div>))}
            <div className="flex gap-3">
              <button onClick={() => setEditPos([...editPos, { key: `pos_${Date.now().toString(36).slice(-6)}`, label: '', match: '' }])} className="text-xs text-green-700 font-semibold">{t('+ Add position')}</button>
              <button onClick={async () => { await run('set_raci_positions', { p_positions: editPos }); setEditPos(null) }} className="px-3 py-1.5 bg-slate-900 text-white rounded-lg text-xs font-semibold">{t('Save positions')}</button>
            </div>
          </div>
        )}
      </div>
    )}
    {err && <div className="bg-red-50 border border-red-200 text-red-800 rounded-xl p-3 text-sm">{err}</div>}
  </>)
}

// ═══ Theory of Constraints ═══════════════════════════════════
function TocTab({ onIdea }: { onIdea: (p: Prefill) => void }) {
  const { t: tr } = useI18n()
  const supabase = createClient()
  const [days, setDays] = useState(30)
  const [d, setD] = useState<{ days: number; stages: TocStage[]; constraint: TocStage | null; lane_constraint: Record<string, string>; sales_visible: boolean; delivery_visible: boolean
    throughput: { won: number | null; commissioned: number; live_jobs: number; on_hold: number }; kaizen: { id: string; kz_number: string; title: string; status: string; focus_step: string | null; toc_ref: string }[] } | null>(null)
  const [err, setErr] = useState('')
  const [openStage, setOpenStage] = useState<string | null>(null)
  useEffect(() => { (async () => {
    const { data, error } = await supabase.rpc('toc_flow', { p_days: days })
    if (error) setErr(needsUpdate(error.message)); else { setErr(''); setD(data) }
  })() // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [days])
  if (err) return <div className="bg-red-50 border border-red-200 text-red-800 rounded-xl p-4 text-sm">{err}</div>
  if (!d) return <div className="flex justify-center py-16"><Loader2 className="animate-spin text-green-600" /></div>
  const c = d.constraint
  const ref = c ? `${c.lane}:${c.code}` : ''
  const linked = d.kaizen.filter(k => k.toc_ref === ref)
  const lanes = ['sales', 'delivery', 'subsidy'].filter(l => d.stages.some(s => s.lane === l))
  return (<>
    <div className="flex flex-wrap gap-2 items-center text-xs">
      {[30, 90].map(n => <button key={n} onClick={() => setDays(n)} className={`px-2.5 py-1 rounded-lg font-semibold ${days === n ? 'bg-slate-900 text-white' : 'bg-white border border-slate-100'}`}>{tr('Last')} {n} {tr('days')}</button>)}
      <span className="text-slate-500 ml-2">{tr('In this period:')} {d.throughput.won != null && <>{d.throughput.won} {tr('orders won ·')} </>}{d.throughput.commissioned} {tr('jobs commissioned ·')} {d.throughput.live_jobs} {tr('live jobs')}{d.throughput.on_hold ? tr(', {on_hold} on hold', { on_hold: String(d.throughput.on_hold) }) : ''}</span>
    </div>

    {c ? (
      <div className="rounded-xl border-2 border-red-300 bg-red-50 p-4 space-y-3">
        <div>
          <p className="text-xs font-semibold text-red-700 uppercase tracking-wide">{tr('1. Identify: the constraint now')}</p>
          <p className="text-lg font-bold text-slate-900">{c.name} <span className="text-sm font-normal text-slate-500">({tr(LANE_LABEL[c.lane])})</span></p>
          <p className="text-sm text-slate-700">{c.wip} {tr(c.lane === 'sales' ? 'quotations' : 'jobs')} {tr('waiting here,')} {c.total_days} {tr('days of waiting in total (oldest')} {c.max_age} {tr('days).')}
            {' '}{c.queue_days != null ? tr('At the current pace ({per_week} a week) this queue takes about {queue_days} days to clear.', { per_week: String(c.per_week), queue_days: String(c.queue_days) }) : tr('Nothing left this stage in the last {days} days.', { days: String(d.days) })}
            {c.growing && ' The queue is growing: more arrive than leave.'}{c.value > 0 && tr(' {v1} (before GST) is waiting here.', { v1: String(inr(c.value)) })}</p>
        </div>
        <div className="grid md:grid-cols-3 gap-2">
          {FOCUS_STEPS.map(([k, l, t]) => (
            <div key={k} className="bg-white rounded-lg p-3 text-xs space-y-2">
              <p className="font-semibold text-slate-800">{tr(l)}</p><p className="text-slate-600">{t}</p>
              <button onClick={() => onIdea({ title: '', problem: `Work waits at "${c.name}": ${c.wip} waiting, oldest ${c.max_age} days.`, area: c.lane === 'sales' ? 'sales' : 'project', toc_ref: ref, focus_step: k })}
                className="text-green-700 font-semibold flex items-center gap-1"><Lightbulb size={12} /> {tr('Suggest an idea')}</button>
              {linked.filter(x => x.focus_step === k).map(x => <p key={x.id} className="text-slate-500">{x.kz_number} {tr(x.title)} · {KZ_STATUS[x.status]?.[0]}</p>)}
            </div>))}
        </div>
        <p className="text-xs text-slate-600"><b>{tr('5. Repeat:')}</b> {tr('when this stage stops being the longest wait, the constraint moves. Check this page every week in the review meeting, and do not let old habits become the new constraint.')}</p>
      </div>
    ) : <div className={`${CARD} p-4 text-sm text-slate-500`}>{tr('No work is waiting anywhere right now.')}</div>}

    {lanes.map(lane => {
      const st = d.stages.filter(s => s.lane === lane)
      const max = Math.max(1, ...st.map(s => s.total_days))
      return (
        <div key={lane} className={`${CARD} p-4`}>
          <h3 className="font-semibold text-sm mb-1">{tr(LANE_LABEL[lane])}</h3>
          <p className="text-[11px] text-slate-500 mb-3">{tr('Bar = days waited in total. Queue = days to clear the waiting work at the current pace (waiting ÷ finished per day).')}</p>
          <div className="space-y-1">
            {st.map(s => {
              const isC = d.lane_constraint[lane] === s.code
              const key = `${lane}:${s.code}`
              return (<div key={key}>
                <button onClick={() => setOpenStage(openStage === key ? null : key)} className={`w-full grid grid-cols-12 gap-2 items-center text-left text-xs px-2 py-1.5 rounded-lg ${isC ? 'bg-red-50 ring-1 ring-red-200' : 'hover:bg-slate-50'}`}>
                  <span className="col-span-4 sm:col-span-3 truncate font-medium">{s.name}</span>
                  <span className="col-span-4 sm:col-span-3"><span className="block h-3 bg-slate-100 rounded"><span className={`block h-3 rounded ${isC ? 'bg-red-500' : 'bg-amber-400'}`} style={{ width: `${s.total_days / max * 100}%` }} /></span></span>
                  <span className="col-span-2 sm:col-span-1 tabular-nums"><b>{s.wip}</b> {tr('waiting')}</span>
                  <span className="hidden sm:block col-span-1 tabular-nums text-slate-500">{s.avg_age != null ? tr('avg {avg_age}d', { avg_age: String(s.avg_age) }) : ''}</span>
                  <span className="hidden sm:block col-span-1 tabular-nums text-slate-500">{s.per_week}{tr('/wk')}</span>
                  <span className={`col-span-2 sm:col-span-1 tabular-nums ${s.growing ? 'text-red-600 font-semibold' : 'text-slate-500'}`}>{s.queue_days != null ? `${s.queue_days}d` : s.wip ? '∞' : ''}{s.growing ? ' ↑' : ''}</span>
                  <span className="hidden sm:flex col-span-2 gap-1 flex-wrap">
                    {s.blocked > 0 && <span className="px-1.5 rounded bg-red-600 text-white">{s.blocked} {tr('blocked')}</span>}
                    {s.constraints > 0 && <span className="px-1.5 rounded bg-amber-100 text-amber-800">{s.constraints} {tr('constraint')}{s.constraints === 1 ? '' : 's'}</span>}
                    {s.ncrs > 0 && <span className="px-1.5 rounded bg-red-100 text-red-800">{s.ncrs} {tr('NCR')}</span>}
                    {s.value > 0 && <span className="text-slate-500">{inr(s.value)}</span>}
                  </span>
                </button>
                {openStage === key && s.items.length > 0 && (
                  <div className="ml-4 my-1 text-xs space-y-0.5">
                    {s.items.map(it => <div key={it.id} className="flex gap-2"><Link href={it.kind === 'job' ? `/staff/projects/${it.id}` : `/staff/quotations/${it.id}`} className="text-green-700 hover:underline">{it.ref ?? '—'}</Link>
                      <span>{it.who}</span><span className="text-slate-500">{it.age} {tr('days')}{tr(it.blocked ? ' · blocked' : '')}</span></div>)}
                  </div>
                )}
              </div>)
            })}
          </div>
        </div>
      )
    })}
    <details className={`${CARD} p-4 text-sm text-slate-600`}>
      <summary className="cursor-pointer font-semibold text-slate-800 flex items-center gap-2"><Info size={15} className="text-green-600" /> {tr('Theory of Constraints in short')}</summary>
      <ul className="mt-2 list-disc pl-5 space-y-1 text-[13px]">
        <li>{tr('The business can only go as fast as its slowest step. An hour lost at the constraint is an hour lost for the whole company; an hour saved anywhere else changes nothing.')}</li>
        <li>{tr('Do not start more jobs than the constraint can finish (the "rope"): extra work in progress only adds waiting, mistakes and cash tied up.')}</li>
        <li>{tr('Keep a small buffer of ready work in front of the constraint so it never waits (material, drawings, approvals ready).')}</li>
      </ul>
    </details>
  </>)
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
