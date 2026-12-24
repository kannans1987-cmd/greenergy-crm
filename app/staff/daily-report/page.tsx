'use client'

// Daily progress report (supabase/dpr_v1.sql): Sr / Jr Admin Managers, Project Managers and office assistants
// write one each working day (the CEO can choose who); reviewers (the CEO, and whoever the CEO ticks) review them.
import { useCallback, useEffect, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import Header from '@/components/staff/Header'
import { NotebookPen, CheckCircle2, AlertTriangle, Clock, ChevronLeft, ChevronRight, Users, CalendarDays, RotateCcw, ListChecks, UserCog, Search } from 'lucide-react'
import { format } from 'date-fns'
import { dprNeeded, dprReviewer, dprAuto, dprReviewAuto, istToday, addDays, pastDeadline } from '@/lib/dpr'
import { personTitle, type AllocationLevel } from '@/lib/allocation'
import { useAutoRefresh } from '@/lib/auto-refresh'
import { useI18n } from '@/lib/i18n'
import type { Locale } from 'date-fns'

interface Me { id: string; full_name: string; role: string; allocation_level?: string | null; designation?: string | null; dpr_required?: boolean | null; dpr_reviews?: boolean | null; status?: string | null }
interface Report {
  id: string; employee_id: string; report_date: string; work_done: string; followups: string | null; issues: string | null
  plan_tomorrow: string; help_needed: string | null; submitted_at: string; updated_at: string; late: boolean
  review_status: 'ok' | 'redo' | null; review_note: string | null; reviewed_at: string | null
}
interface DayRow {
  employee_id: string; full_name: string; designation: string | null; allocation_level: string | null; report_id: string | null
  submitted_at: string | null; late: boolean | null; review_status: string | null; on_leave: boolean; clocked_in: boolean; before_start: boolean
}
interface MonthRow { employee_id: string; full_name: string; designation: string | null; due: number; on_time: number; late: number; missing: number }
interface DayTask { id: string; title: string; status: string; start_time: string | null; end_time: string | null; completed_at: string | null; projects: { job_number: string | null; customer_name: string | null } | null }

const ROLE_LABELS: Record<string, string> = { admin: 'CEO', task_manager: 'Admin manager', employee: 'Staff' }
const EMPTY = { work_done: '', followups: '', issues: '', plan_tomorrow: '', help_needed: '' }
const dayLabel = (d: string, locale?: Locale) => format(new Date(d + 'T00:00:00'), 'EEE dd MMM yyyy', { locale })
const clock = (t?: string | null) => t ? format(new Date(t), 'h:mm a') : ''
const hm = (t?: string | null) => { if (!t) return ''; const [h, m] = t.split(':').map(Number); return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}` }
const needsDb = (msg: string) => /daily_reports|dpr_|submit_daily_report|schema cache/i.test(msg)
  ? 'The database needs the daily report update first (supabase/dpr_v1.sql).' : msg

export default function DailyReportPage() {
  const supabase = createClient()
  const { t } = useI18n()
  const [me, setMe] = useState<Me | null>(null)
  const [loading, setLoading] = useState(true)
  const [tab, setTab] = useState<'mine' | 'team' | 'month' | 'people'>('mine')
  const [toast, setToast] = useState('')
  const flash = (m: string) => { setToast(m); setTimeout(() => setToast(''), 4000) }

  useEffect(() => {
    supabase.auth.getUser().then(async ({ data: { user } }) => {
      if (!user) return
      const { data } = await supabase.from('profiles').select('*').eq('id', user.id).single()
      const p = data as Me | null
      setMe(p)
      const q = new URLSearchParams(window.location.search)
      if (q.get('tab') === 'team' && dprReviewer(p)) setTab('team')
      else if (q.get('tab') === 'people' && p?.role === 'admin') setTab('people')
      else if (!dprNeeded(p) && dprReviewer(p)) setTab('team')
      setLoading(false)
    })
  }, [])

  if (loading) return <div className="flex items-center justify-center min-h-screen"><div className="w-8 h-8 border-2 border-green-500 border-t-transparent rounded-full animate-spin" /></div>
  const needed = dprNeeded(me), reviewer = dprReviewer(me)

  return (
    <div className="flex flex-col min-h-screen bg-slate-50">
      <Header title="Daily Report" subtitle={reviewer ? "Your report and the team's reports" : 'What you did today and your plan for tomorrow'} />
      <div className="flex-1 p-4 sm:p-6 max-w-4xl mx-auto w-full space-y-4">
        {!needed && !reviewer && (
          <div className="bg-white rounded-xl border border-slate-100 p-6 text-sm text-slate-600">
            {t('Daily reports are not switched on for you. They are for admin managers, Sr / Jr Admin Managers, Project Managers and office assistants. The CEO can switch them on for anyone in User Management.')}
          </div>
        )}
        {(needed || reviewer) && (
          <div className="flex gap-2 flex-wrap">
            {needed && <TabBtn on={tab === 'mine'} onClick={() => setTab('mine')} icon={NotebookPen} label="My report" />}
            {reviewer && <TabBtn on={tab === 'team'} onClick={() => setTab('team')} icon={Users} label="Team by day" />}
            {reviewer && <TabBtn on={tab === 'month'} onClick={() => setTab('month')} icon={CalendarDays} label="Month summary" />}
            {me?.role === 'admin' && <TabBtn on={tab === 'people'} onClick={() => setTab('people')} icon={UserCog} label="Who sends reports" />}
          </div>
        )}
        {needed && tab === 'mine' && me && <MyReport me={me} flash={flash} />}
        {reviewer && tab === 'team' && me && <TeamDay me={me} flash={flash} />}
        {reviewer && tab === 'month' && <MonthView />}
        {me?.role === 'admin' && tab === 'people' && <PeopleView meId={me.id} flash={flash} />}
      </div>
      {toast && <div className="fixed bottom-5 left-1/2 -translate-x-1/2 bg-slate-900 text-white text-sm px-4 py-2.5 rounded-lg shadow-lg z-50 max-w-[90vw]">{t(toast)}</div>}
    </div>
  )
}

function TabBtn({ on, onClick, icon: Icon, label }: { on: boolean; onClick: () => void; icon: React.ElementType; label: string }) {
  const { t } = useI18n()
  return (
    <button onClick={onClick} className={`flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-medium border ${on ? 'bg-green-600 text-white border-green-600' : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'}`}>
      <Icon size={15} /> {t(label)}
    </button>
  )
}

function StatusChip({ r }: { r: Pick<Report, 'late' | 'review_status' | 'submitted_at'> }) {
  const { t } = useI18n()
  return (
    <span className="flex flex-wrap gap-1.5 items-center">
      <span className={`text-[11px] px-2 py-0.5 rounded-full ${r.late ? 'bg-amber-100 text-amber-800' : 'bg-green-100 text-green-700'}`}>
        {t(r.late ? 'Sent late' : 'Sent on time')} · {clock(r.submitted_at)}
      </span>
      {r.review_status === 'ok' && <span className="text-[11px] px-2 py-0.5 rounded-full bg-blue-100 text-blue-700">{t('Reviewed OK')}</span>}
      {r.review_status === 'redo' && <span className="text-[11px] px-2 py-0.5 rounded-full bg-red-100 text-red-700">{t('Sent back')}</span>}
    </span>
  )
}

function ReportBody({ r }: { r: Report }) {
  const { t } = useI18n()
  const rows: [string, string | null][] = [['Work done', r.work_done], ['Calls, visits & follow-ups', r.followups], ['Problems / pending', r.issues],
    ['Plan for tomorrow', r.plan_tomorrow], ['Help needed', r.help_needed]]
  return (
    <dl className="space-y-2 text-sm">
      {rows.filter(([, v]) => v).map(([k, v]) => (
        <div key={k}><dt className="text-xs font-semibold text-slate-500">{t(k)}</dt><dd className="whitespace-pre-wrap text-slate-800">{v}</dd></div>
      ))}
      {r.review_note && <div className="bg-slate-50 rounded-lg px-3 py-2"><dt className="text-xs font-semibold text-slate-500">{t("Reviewer's comment")}</dt><dd className="whitespace-pre-wrap text-slate-800">{r.review_note}</dd></div>}
    </dl>
  )
}

// ── My report: today or yesterday, with my tasks and attendance for that day ──
function MyReport({ me, flash }: { me: Me; flash: (m: string) => void }) {
  const supabase = createClient()
  const { t, dfLocale } = useI18n()
  const today = istToday()
  const [day, setDay] = useState(today)
  const [form, setForm] = useState(EMPTY)
  const [current, setCurrent] = useState<Report | null>(null)
  const [history, setHistory] = useState<Report[]>([])
  const [tasks, setTasks] = useState<DayTask[]>([])
  const [att, setAtt] = useState<{ clock_in_time: string | null; clock_out_time: string | null; total_hours: number | null } | null>(null)
  const [saving, setSaving] = useState(false)
  const [err, setErr] = useState('')
  const [open, setOpen] = useState<string | null>(null)

  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get('date')
    if (q === addDays(today, -1)) setDay(q)
  }, [])

  const load = useCallback(async () => {
    setErr('')
    const { data, error } = await supabase.from('daily_reports').select('*').eq('employee_id', me.id).order('report_date', { ascending: false }).limit(31)
    if (error) { setErr(needsDb(error.message)); return }
    const list = (data ?? []) as Report[]
    setHistory(list)
    const cur = list.find(r => r.report_date === day) ?? null
    setCurrent(cur)
    setForm(cur ? { work_done: cur.work_done, followups: cur.followups ?? '', issues: cur.issues ?? '', plan_tomorrow: cur.plan_tomorrow, help_needed: cur.help_needed ?? '' } : EMPTY)
    // that day's tasks: due that day, finished that day, or still in progress
    const from = new Date(day + 'T00:00:00+05:30').toISOString(), to = new Date(addDays(day, 1) + 'T00:00:00+05:30').toISOString()
    const { data: tk } = await supabase.from('tasks').select('id,title,status,start_time,end_time,completed_at,projects(job_number,customer_name)')
      .eq('assigned_to', me.id).neq('status', 'cancelled')
      .or(`due_date.eq.${day},and(completed_at.gte.${from},completed_at.lt.${to}),status.eq.in_progress`).limit(40)
    setTasks((tk ?? []) as unknown as DayTask[])
    const { data: a } = await supabase.from('attendance').select('clock_in_time,clock_out_time,total_hours').eq('employee_id', me.id).eq('date', day).maybeSingle()
    setAtt(a as typeof att)
  }, [day, me.id])
  useEffect(() => { load() }, [load])
  useAutoRefresh(load)

  const locked = current?.review_status === 'ok'
  const set = (k: keyof typeof EMPTY) => (e: React.ChangeEvent<HTMLTextAreaElement>) => setForm(f => ({ ...f, [k]: e.target.value }))

  const addTasks = () => {
    const done = new Date(day + 'T00:00:00+05:30').getTime()
    const lines = tasks.map(x => {
      const finished = x.completed_at && new Date(x.completed_at).getTime() >= done
      const where = x.projects?.job_number ? ` (${x.projects.job_number}${x.projects.customer_name ? ' · ' + x.projects.customer_name : ''})` : ''
      return `• ${x.title}${where}: ${t(finished || x.status === 'completed' ? 'done' : x.status === 'in_progress' ? 'in progress' : x.status === 'review' ? 'sent for review' : 'not started')}`
    })
    setForm(f => ({ ...f, work_done: (f.work_done.trim() ? f.work_done.trimEnd() + '\n' : '') + lines.join('\n') }))
  }

  const submit = async () => {
    setErr('')
    if (form.work_done.trim().length < 15) { setErr(t('Write what you did today (at least a line).')); return }
    if (form.plan_tomorrow.trim().length < 5) { setErr(t('Write your plan for tomorrow.')); return }
    setSaving(true)
    const { error } = await supabase.rpc('submit_daily_report', { p_date: day, p_work: form.work_done, p_followups: form.followups,
      p_issues: form.issues, p_plan: form.plan_tomorrow, p_help: form.help_needed })
    setSaving(false)
    if (error) { setErr(needsDb(error.message)); return }
    flash(`✅ ${t(current ? 'Report updated' : 'Daily report sent')}`)
    load()
  }

  const box = 'w-full border border-slate-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-green-500 disabled:bg-slate-50 disabled:text-slate-600'
  return (
    <>
      <div className="bg-white rounded-xl border border-slate-100 shadow-sm p-5 space-y-4">
        <div className="flex flex-wrap items-center gap-2 justify-between">
          <div className="flex gap-1.5">
            {[today, addDays(today, -1)].map(d => (
              <button key={d} onClick={() => setDay(d)} className={`px-3 py-1.5 rounded-lg text-sm border ${day === d ? 'bg-slate-900 text-white border-slate-900' : 'bg-white border-slate-200 text-slate-700'}`}>
                {t(d === today ? 'Today' : 'Yesterday')}
              </button>))}
          </div>
          <span className="text-sm text-slate-500">{dayLabel(day, dfLocale)}</span>
        </div>

        {current ? <StatusChip r={current} /> : (
          <p className={`text-xs ${pastDeadline(day) ? 'text-amber-700' : 'text-slate-500'}`}>
            {t(pastDeadline(day) ? 'Past 8:00 PM: this report will be marked late.' : 'Send it by 8:00 PM.')}
          </p>)}
        {current?.review_status === 'redo' && (
          <div className="flex gap-2 bg-red-50 border border-red-100 rounded-lg px-3 py-2 text-sm text-red-800">
            <RotateCcw size={16} className="mt-0.5 shrink-0" /><span><b>{t('Sent back:')}</b> {current.review_note} {t('Correct it and send again.')}</span>
          </div>)}
        {locked && <p className="text-sm text-blue-700">{t('This report has been reviewed')}{current?.review_note ? `: “${current.review_note}”` : '.'} {t('It can no longer be changed.')}</p>}

        <div className="bg-slate-50 rounded-lg p-3 text-sm space-y-2">
          <p className="text-slate-600 flex items-center gap-1.5"><Clock size={14} />
            {att?.clock_in_time ? <>{t('In')} {clock(att.clock_in_time)}{att.clock_out_time ? ` · ${t('Out')} ${clock(att.clock_out_time)}` : ` · ${t('not clocked out yet')}`}{att.total_hours ? ` · ${Number(att.total_hours).toFixed(1)} h` : ''}</> : t('No clock-in for this day')}
          </p>
          <div className="flex items-center justify-between gap-2">
            <p className="text-slate-600 flex items-center gap-1.5"><ListChecks size={14} /> {t('Your tasks for this day:')} {tasks.length}</p>
            {tasks.length > 0 && !locked && <button onClick={addTasks} className="text-xs text-green-700 font-medium hover:underline">{t('Add them to “Work done”')}</button>}
          </div>
          {tasks.length > 0 && (
            <ul className="text-xs text-slate-600 space-y-0.5 pl-5 list-disc">
              {tasks.slice(0, 8).map(x => <li key={x.id}>{x.title}{x.start_time ? ` · ${hm(x.start_time)}${x.end_time ? '–' + hm(x.end_time) : ''}` : ''} · {t(x.status.replace('_', ' '))}</li>)}
              {tasks.length > 8 && <li>{t('and {n} more', { n: tasks.length - 8 })}</li>}
            </ul>)}
        </div>

        <Field label="Work done today *" hint="Tasks finished, quotations, site visits, documents, payments followed up…">
          <textarea rows={6} className={box} value={form.work_done} onChange={set('work_done')} disabled={locked} maxLength={4000} />
        </Field>
        <Field label="Calls, visits & follow-ups" hint="Customers called or met, and the result">
          <textarea rows={3} className={box} value={form.followups} onChange={set('followups')} disabled={locked} maxLength={3000} />
        </Field>
        <Field label="Problems / work pending" hint="What got stuck and why">
          <textarea rows={2} className={box} value={form.issues} onChange={set('issues')} disabled={locked} maxLength={2000} />
        </Field>
        <Field label="Plan for tomorrow *">
          <textarea rows={3} className={box} value={form.plan_tomorrow} onChange={set('plan_tomorrow')} disabled={locked} maxLength={2000} />
        </Field>
        <Field label="Help needed from management">
          <textarea rows={2} className={box} value={form.help_needed} onChange={set('help_needed')} disabled={locked} maxLength={1000} />
        </Field>
        {err && <p className="text-sm text-red-600">{t(err)}</p>}
        {!locked && (
          <button onClick={submit} disabled={saving} className="bg-green-600 hover:bg-green-700 disabled:opacity-50 text-white text-sm font-semibold px-5 py-2.5 rounded-lg">
            {t(saving ? 'Sending…' : current ? 'Update report' : 'Send report')}
          </button>)}
      </div>

      <div className="bg-white rounded-xl border border-slate-100 shadow-sm">
        <h3 className="px-5 py-3 border-b border-slate-100 font-semibold text-sm text-slate-900">{t('My past reports')}</h3>
        {history.length === 0 ? <p className="px-5 py-4 text-sm text-slate-500">{t('No reports yet.')}</p> : (
          <ul className="divide-y divide-slate-100">
            {history.map(r => (
              <li key={r.id} className="px-5 py-3">
                <button onClick={() => setOpen(open === r.id ? null : r.id)} className="w-full flex flex-wrap items-center justify-between gap-2 text-left">
                  <span className="text-sm font-medium text-slate-800">{dayLabel(r.report_date, dfLocale)}</span><StatusChip r={r} />
                </button>
                {open === r.id && <div className="mt-3"><ReportBody r={r} /></div>}
              </li>))}
          </ul>)}
      </div>
    </>
  )
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  const { t } = useI18n()
  return (
    <label className="block">
      <span className="text-sm font-medium text-slate-700">{t(label)}</span>
      {hint && <span className="block text-xs text-slate-400 mb-1">{t(hint)}</span>}
      {children}
    </label>
  )
}

// ── Team by day: who sent, who is late or missing; read and review ──
function TeamDay({ me, flash }: { me: Me; flash: (m: string) => void }) {
  const supabase = createClient()
  const { t } = useI18n()
  const today = istToday()
  const [day, setDay] = useState(today)
  const [rows, setRows] = useState<DayRow[]>([])
  const [reports, setReports] = useState<Record<string, Report>>({})
  const [open, setOpen] = useState<string | null>(null)
  const [note, setNote] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    setErr('')
    const { data, error } = await supabase.rpc('dpr_day', { p_date: day })
    if (error) { setErr(needsDb(error.message)); setRows([]); return }
    setRows((data ?? []) as DayRow[])
    const { data: rs } = await supabase.from('daily_reports').select('*').eq('report_date', day)
    setReports(Object.fromEntries(((rs ?? []) as Report[]).map(r => [r.employee_id, r])))
  }, [day])
  useEffect(() => { load() }, [load])
  useAutoRefresh(load)

  const sunday = new Date(day + 'T00:00:00').getDay() === 0
  const state = (r: DayRow): [string, string] => {
    if (r.report_id) return r.late ? ['Late', 'bg-amber-100 text-amber-800'] : ['Sent', 'bg-green-100 text-green-700']
    if (r.on_leave) return ['On leave', 'bg-slate-100 text-slate-600']
    if (r.before_start) return ['Before reports began', 'bg-slate-100 text-slate-500']
    if (sunday) return ['Sunday', 'bg-slate-100 text-slate-500']
    if (!pastDeadline(day)) return ['Not yet (due 8 PM)', 'bg-slate-100 text-slate-600']
    return ['Missing', 'bg-red-100 text-red-700']
  }
  const count = (s: string) => rows.filter(r => state(r)[0] === s).length

  const review = async (id: string, status: 'ok' | 'redo') => {
    setBusy(true)
    const { error } = await supabase.rpc('review_daily_report', { p_report: id, p_status: status, p_note: note })
    setBusy(false)
    if (error) { flash(`❌ ${t(needsDb(error.message))}`); return }
    flash(status === 'ok' ? `✅ ${t('Marked reviewed')}` : `↩️ ${t('Sent back for correction')}`)
    setNote(''); setOpen(null); load()
  }

  return (
    <div className="bg-white rounded-xl border border-slate-100 shadow-sm">
      <div className="px-5 py-3 border-b border-slate-100 flex flex-wrap items-center gap-2 justify-between">
        <div className="flex items-center gap-1">
          <button onClick={() => setDay(addDays(day, -1))} className="p-1.5 rounded hover:bg-slate-100" aria-label={t('Previous day')}><ChevronLeft size={16} /></button>
          <input type="date" value={day} max={today} onChange={e => e.target.value && setDay(e.target.value)} className="border border-slate-200 rounded px-2 py-1 text-sm" />
          <button onClick={() => setDay(addDays(day, 1))} disabled={day >= today} className="p-1.5 rounded hover:bg-slate-100 disabled:opacity-30" aria-label={t('Next day')}><ChevronRight size={16} /></button>
          {day !== today && <button onClick={() => setDay(today)} className="text-xs text-green-700 ml-1 hover:underline">{t('Today')}</button>}
        </div>
        <div className="flex flex-wrap gap-1.5 text-[11px]">
          <span className="px-2 py-0.5 rounded-full bg-green-100 text-green-700">{t('Sent')} {count('Sent')}</span>
          <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800">{t('Late')} {count('Late')}</span>
          <span className="px-2 py-0.5 rounded-full bg-red-100 text-red-700">{t('Missing')} {count('Missing')}</span>
          <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-600">{t('On leave')} {count('On leave')}</span>
        </div>
      </div>
      {err && <p className="px-5 py-3 text-sm text-red-600">{t(err)}</p>}
      {!err && rows.length === 0 && <p className="px-5 py-4 text-sm text-slate-500">{t('Nobody needs to send a daily report yet. Set designations or switch it on in User Management.')}</p>}
      <ul className="divide-y divide-slate-100">
        {rows.map(r => {
          const [label, cls] = state(r)
          const rep = reports[r.employee_id]
          return (
            <li key={r.employee_id} className="px-5 py-3">
              <button onClick={() => { setOpen(open === r.employee_id ? null : r.employee_id); setNote('') }} disabled={!rep}
                className="w-full flex flex-wrap items-center justify-between gap-2 text-left disabled:cursor-default">
                <span>
                  <span className="text-sm font-medium text-slate-900">{r.full_name}</span>
                  <span className="text-xs text-slate-500 ml-2">{t(personTitle({ role: 'employee', allocation_level: r.allocation_level as AllocationLevel, designation: r.designation }, ROLE_LABELS))}</span>
                  {!r.clocked_in && !r.on_leave && !sunday && <span className="text-[11px] text-slate-400 ml-2">· {t('no clock-in')}</span>}
                </span>
                <span className="flex items-center gap-1.5">
                  {rep && <span className="text-[11px] text-slate-400">{clock(rep.submitted_at)}</span>}
                  <span className={`text-[11px] px-2 py-0.5 rounded-full ${cls}`}>{t(label)}</span>
                  {r.review_status === 'ok' && <CheckCircle2 size={15} className="text-blue-600" aria-label={t('Reviewed')} />}
                  {r.review_status === 'redo' && <RotateCcw size={14} className="text-red-600" aria-label={t('Sent back')} />}
                </span>
              </button>
              {open === r.employee_id && rep && (
                <div className="mt-3 space-y-3">
                  <ReportBody r={rep} />
                  {rep.employee_id !== me.id && rep.review_status !== 'ok' && (
                    <div className="space-y-2 border-t border-slate-100 pt-3">
                      <textarea rows={2} value={note} onChange={e => setNote(e.target.value)} maxLength={1000} placeholder={t('Comment (needed to send back)')}
                        className="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm" />
                      <div className="flex gap-2">
                        <button onClick={() => review(rep.id, 'ok')} disabled={busy} className="bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-sm px-4 py-2 rounded-lg">{t('OK, reviewed')}</button>
                        <button onClick={() => review(rep.id, 'redo')} disabled={busy || !note.trim()} className="bg-white border border-red-200 text-red-700 hover:bg-red-50 disabled:opacity-40 text-sm px-4 py-2 rounded-lg">{t('Send back to correct')}</button>
                      </div>
                    </div>)}
                </div>)}
            </li>)
        })}
      </ul>
    </div>
  )
}

// ── Month summary: due, on time, late, missing per person; click a name to read that month's reports ──
function MonthView() {
  const supabase = createClient()
  const { t, dfLocale } = useI18n()
  const [month, setMonth] = useState(istToday().slice(0, 7))
  const [rows, setRows] = useState<MonthRow[]>([])
  const [err, setErr] = useState('')
  const [who, setWho] = useState<MonthRow | null>(null)
  const [list, setList] = useState<Report[]>([])

  useEffect(() => {
    setErr(''); setWho(null)
    supabase.rpc('dpr_month', { p_month: month + '-01' }).then(({ data, error }) => {
      if (error) { setErr(needsDb(error.message)); setRows([]) } else setRows((data ?? []) as MonthRow[])
    })
  }, [month])

  const pick = async (r: MonthRow) => {
    setWho(r)
    const end = addDays(addDays(month + '-01', 32).slice(0, 7) + '-01', -1)
    const { data } = await supabase.from('daily_reports').select('*').eq('employee_id', r.employee_id)
      .gte('report_date', month + '-01').lte('report_date', end).order('report_date', { ascending: false })
    setList((data ?? []) as Report[])
  }

  return (
    <>
      <div className="bg-white rounded-xl border border-slate-100 shadow-sm">
        <div className="px-5 py-3 border-b border-slate-100 flex items-center justify-between gap-2">
          <h3 className="font-semibold text-sm text-slate-900">{t('Month summary')}</h3>
          <input type="month" value={month} max={istToday().slice(0, 7)} onChange={e => e.target.value && setMonth(e.target.value)} className="border border-slate-200 rounded px-2 py-1 text-sm" />
        </div>
        {err && <p className="px-5 py-3 text-sm text-red-600">{t(err)}</p>}
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr className="text-xs text-slate-500 border-b border-slate-100">
              <th className="text-left font-medium px-5 py-2">{t('Staff')}</th><th className="font-medium px-2 py-2 text-right">{t('Working days')}</th>
              <th className="font-medium px-2 py-2 text-right">{t('On time')}</th><th className="font-medium px-2 py-2 text-right">{t('Late')}</th>
              <th className="font-medium px-2 py-2 text-right">{t('Missing')}</th><th className="font-medium px-5 py-2 text-right">{t('Sent')}</th>
            </tr></thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map(r => {
                const pct = r.due ? Math.round(100 * Math.min(r.due, r.on_time + r.late) / r.due) : null
                return (
                  <tr key={r.employee_id} className={who?.employee_id === r.employee_id ? 'bg-green-50' : ''}>
                    <td className="px-5 py-2"><button onClick={() => pick(r)} className="text-left font-medium text-slate-900 hover:text-green-700 hover:underline">{r.full_name}</button>
                      {r.designation && <span className="block text-[11px] text-slate-400">{r.designation}</span>}</td>
                    <td className="px-2 py-2 text-right tabular-nums">{r.due}</td>
                    <td className="px-2 py-2 text-right tabular-nums">{r.on_time}</td>
                    <td className="px-2 py-2 text-right tabular-nums">{r.late}</td>
                    <td className={`px-2 py-2 text-right tabular-nums ${r.missing ? 'text-red-700 font-semibold' : ''}`}>{r.missing}</td>
                    <td className="px-5 py-2 text-right tabular-nums">{pct === null ? '—' : `${pct}%`}</td>
                  </tr>)
              })}
            </tbody>
          </table>
        </div>
        <p className="px-5 py-2 text-[11px] text-slate-400 flex items-center gap-1"><AlertTriangle size={12} /> {t('Sundays, approved full-day leave and days before reports began are not counted. Today counts after 8 PM.')}</p>
      </div>
      {who && (
        <div className="bg-white rounded-xl border border-slate-100 shadow-sm">
          <h3 className="px-5 py-3 border-b border-slate-100 font-semibold text-sm text-slate-900">{who.full_name}: {t('reports this month')} ({list.length})</h3>
          {list.length === 0 ? <p className="px-5 py-4 text-sm text-slate-500">{t('No reports this month.')}</p> : (
            <ul className="divide-y divide-slate-100">
              {list.map(r => (
                <li key={r.id} className="px-5 py-3 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2"><span className="text-sm font-medium">{dayLabel(r.report_date, dfLocale)}</span><StatusChip r={r} /></div>
                  <ReportBody r={r} />
                </li>))}
            </ul>)}
        </div>)}
    </>
  )
}

// ── CEO: choose who sends a daily report. Ticked = must send. "Auto" follows the designation / level rule. ──
interface Person { id: string; full_name: string; role: string; designation: string | null; allocation_level: string | null; dpr_required: boolean | null; dpr_reviews: boolean | null; intern: boolean | null; super_admin: boolean | null }
function PeopleView({ meId, flash }: { meId: string; flash: (m: string) => void }) {
  const supabase = createClient()
  const [people, setPeople] = useState<Person[]>([])
  const [find, setFind] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [err, setErr] = useState('')

  useEffect(() => {
    supabase.from('profiles').select('*').eq('status', 'active').order('full_name').then(({ data, error }) => {
      if (error) { setErr(error.message); return }
      setPeople(((data ?? []) as Person[]).filter(p => p.role !== 'admin' && p.id !== meId).map(p => ({ ...p, dpr_required: p.dpr_required ?? null, dpr_reviews: p.dpr_reviews ?? null })))
    })
  }, [])

  const save = async (p: Person, value: boolean | null, field: 'dpr_required' | 'dpr_reviews' = 'dpr_required') => {
    setBusy(p.id)
    const res = await fetch('/api/auth/staff-manage', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_id: p.id, action: field, value }) })
    const j = await res.json().catch(() => ({}))
    setBusy(null)
    if (!res.ok) { flash(`❌ ${j.error ?? 'Failed'}`); return }
    setPeople(prev => prev.map(x => x.id === p.id ? { ...x, [field]: value } : x))
    if (field === 'dpr_reviews') {
      const on = value ?? dprReviewAuto(p.role, p.allocation_level)
      flash(on ? `✅ ${p.full_name} can now read and review everyone's daily reports` : `${p.full_name} no longer reviews daily reports`)
      return
    }
    const on = value ?? dprAuto(p.role, p.allocation_level, p.designation)
    flash(on ? `✅ ${p.full_name} sends a daily report` : `${p.full_name} does not send daily reports`)
  }

  const shown = people.filter(p => !find.trim() || (p.full_name + ' ' + (p.designation ?? '')).toLowerCase().includes(find.trim().toLowerCase()))
  const sending = people.filter(p => dprNeeded({ ...p, status: 'active' })).length
  const reviewing = people.filter(p => dprReviewer({ ...p, status: 'active' })).length

  return (
    <div className="bg-white rounded-xl border border-slate-100 shadow-sm">
      <div className="px-5 py-3 border-b border-slate-100 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold text-sm text-slate-900">Who sends a daily report <span className="text-xs text-slate-400 font-normal">({sending} send · {reviewing} review, plus you)</span></h3>
          <label className="flex items-center gap-1.5 border border-slate-200 rounded-lg px-2 py-1">
            <Search size={14} className="text-slate-400" />
            <input value={find} onChange={e => setFind(e.target.value)} placeholder="Find staff" className="text-sm outline-none w-36" />
          </label>
        </div>
        <p className="text-xs text-slate-500"><b>Sends</b>: must send a report each working day. <b>Reviews</b>: can read everyone&apos;s reports, mark them OK or send them back (never their own), and sees the team and month views.
          <b> Auto</b> follows their post: admin managers, Sr / Jr Admin Managers, Project Managers and office assistants send; admin managers and Sr Admin Managers review. Your tick overrides that. You always review.</p>
      </div>
      {err && <p className="px-5 py-3 text-sm text-red-600">{err}</p>}
      <ul className="divide-y divide-slate-100">
        {shown.map(p => {
          const auto = dprAuto(p.role, p.allocation_level, p.designation)
          const on = p.dpr_required ?? auto
          const rAuto = dprReviewAuto(p.role, p.allocation_level)
          const rOn = p.dpr_reviews ?? rAuto
          return (
            <li key={p.id} className="px-5 py-2.5 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-3 min-w-0">
                <label className="flex flex-col items-center text-[10px] text-slate-500 cursor-pointer w-12">
                  <input type="checkbox" checked={on} disabled={busy === p.id} onChange={e => save(p, e.target.checked)}
                    className="w-4 h-4 accent-green-600" aria-label={`Sends daily report: ${p.full_name}`} />Sends
                </label>
                <label className="flex flex-col items-center text-[10px] text-slate-500 cursor-pointer w-12">
                  <input type="checkbox" checked={rOn} disabled={busy === p.id} onChange={e => save(p, e.target.checked, 'dpr_reviews')}
                    className="w-4 h-4 accent-blue-600" aria-label={`Reviews daily reports: ${p.full_name}`} />Reviews
                </label>
                <span className="min-w-0">
                  <span className="text-sm font-medium text-slate-900">{p.full_name}</span>
                  <span className="text-xs text-slate-500 ml-2">{personTitle({ role: p.role, allocation_level: p.allocation_level as AllocationLevel, designation: p.designation, intern: p.intern }, ROLE_LABELS)}</span>
                </span>
              </div>
              <span className="flex flex-col items-end gap-1 text-[11px]">
                <span className="flex items-center gap-2"><span className="text-slate-400">Sends:</span>
                {p.dpr_required === null
                  ? <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-500">Auto</span>
                  : <>
                      <span className={`px-2 py-0.5 rounded-full ${p.dpr_required ? 'bg-green-100 text-green-700' : 'bg-slate-100 text-slate-600'}`}>Set by you</span>
                      <button onClick={() => save(p, null)} disabled={busy === p.id} className="text-green-700 hover:underline">Back to auto ({auto ? 'sends' : 'does not send'})</button>
                    </>}
                </span>
                <span className="flex items-center gap-2"><span className="text-slate-400">Reviews:</span>
                {p.dpr_reviews === null
                  ? <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-500">Auto</span>
                  : <>
                      <span className={`px-2 py-0.5 rounded-full ${p.dpr_reviews ? 'bg-blue-100 text-blue-700' : 'bg-slate-100 text-slate-600'}`}>Set by you</span>
                      <button onClick={() => save(p, null, 'dpr_reviews')} disabled={busy === p.id} className="text-green-700 hover:underline">Back to auto ({rAuto ? 'reviews' : 'does not review'})</button>
                    </>}
                </span>
              </span>
            </li>)
        })}
        {shown.length === 0 && !err && <li className="px-5 py-4 text-sm text-slate-500">No staff found.</li>}
      </ul>
    </div>
  )
}
