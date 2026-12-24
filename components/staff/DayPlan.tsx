'use client'

// Day plan (task_schedule_v1.sql): for one day, every site with its team and their working hours,
// people booked at two places at the same time, and field staff with nothing planned.
import { useState } from 'react'
import { format } from 'date-fns'
import { MapPin, AlertTriangle, UserX, ChevronLeft, ChevronRight, Clock } from 'lucide-react'
import { isFieldCrew } from '@/lib/allocation'
import { timeText, overlaps } from '@/lib/task-time'
import { useI18n } from '@/lib/i18n'

export interface PlanTask {
  id: string; title: string; status: string; due_date: string | null; start_time?: string | null; end_time?: string | null
  site?: string | null; project_id?: string | null; assigned_to?: string | null
  projects?: { name: string; job_number?: string | null; customer_name?: string | null } | null
  assignee?: { full_name: string } | null
}
export interface PlanPerson { id: string; full_name: string; designation?: string | null; phone?: string | null }

const STATUS: Record<string, [string, string]> = {
  pending: ['To do', 'bg-slate-100 text-slate-600'], in_progress: ['Doing', 'bg-blue-50 text-blue-700'], review: ['Review', 'bg-violet-50 text-violet-700'],
  completed: ['Done', 'bg-green-50 text-green-700'],
}
const istToday = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10)
const shift = (d: string, n: number) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10) }

export default function DayPlan({ tasks, people }: { tasks: PlanTask[]; people: PlanPerson[] }) {
  const { t: tr, dfLocale } = useI18n()
  const [day, setDay] = useState(istToday())
  const todays = tasks.filter(t => t.due_date === day && t.status !== 'cancelled')

  // Group by place: the project, else the typed site, else "No site given"
  const groups = new Map<string, { label: string; sub: string; rows: PlanTask[] }>()
  for (const t of todays) {
    const key = t.project_id ? 'p:' + t.project_id : t.site ? 's:' + t.site.trim().toLowerCase() : 'none'
    const label = t.projects ? (t.projects.customer_name ?? t.projects.name) : t.site ?? tr('No site given')
    const sub = t.projects?.job_number ?? (t.site ? tr('Typed site') : '')
    if (!groups.has(key)) groups.set(key, { label, sub, rows: [] })
    groups.get(key)!.rows.push(t)
  }
  const byStart = (a: PlanTask, b: PlanTask) => (a.start_time ?? '99').localeCompare(b.start_time ?? '99')
  const list = Array.from(groups.entries()).map(([k, g]) => ({ k, ...g, rows: g.rows.sort(byStart) }))
    .sort((a, b) => (a.k === 'none' ? 1 : 0) - (b.k === 'none' ? 1 : 0) || byStart(a.rows[0], b.rows[0]))

  // Someone booked at two places at overlapping times
  const clash = new Set<string>()
  for (const a of todays) for (const b of todays)
    if (a.id < b.id && a.assigned_to && a.assigned_to === b.assigned_to && overlaps(a, b)) { clash.add(a.id); clash.add(b.id) }

  const busy = new Set(todays.map(t => t.assigned_to).filter(Boolean) as string[])
  const free = people.filter(p => isFieldCrew(p.designation) && !busy.has(p.id))
  const noTime = todays.filter(t => !t.start_time).length

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 flex-wrap bg-white rounded-xl border border-slate-100 shadow-sm px-4 py-3">
        <button onClick={() => setDay(shift(day, -1))} aria-label={tr('Previous day')} className="p-1.5 rounded-lg hover:bg-slate-100"><ChevronLeft size={16} /></button>
        <input type="date" value={day} onChange={e => e.target.value && setDay(e.target.value)} aria-label={tr('Day')}
          className="px-3 py-1.5 border border-slate-200 rounded-lg text-sm" />
        <button onClick={() => setDay(shift(day, 1))} aria-label={tr('Next day')} className="p-1.5 rounded-lg hover:bg-slate-100"><ChevronRight size={16} /></button>
        {day !== istToday() && <button onClick={() => setDay(istToday())} className="text-xs font-semibold text-green-700 hover:underline">{tr('Today')}</button>}
        <p className="text-sm font-semibold text-slate-800 ml-2">{format(new Date(day + 'T00:00:00'), 'EEEE, dd MMM yyyy', { locale: dfLocale })}</p>
        <p className="text-xs text-slate-500 ml-auto">{tr('{n} site(s)', { n: list.filter(g => g.k !== 'none').length })} · {tr('{n} people working', { n: busy.size })}</p>
      </div>

      {clash.size > 0 && (
        <p className="flex items-center gap-2 text-sm bg-red-50 border border-red-200 text-red-800 rounded-xl px-4 py-2.5">
          <AlertTriangle size={15} className="shrink-0" /> {tr('Someone is booked at two places at the same time. The clashing rows are marked red below.')}
        </p>
      )}
      {noTime > 0 && <p className="text-xs text-amber-700">{tr('{n} task(s) on this day have no time (given before times were needed, or to office staff).', { n: noTime })}</p>}

      {list.length === 0 ? (
        <div className="bg-white rounded-xl border border-slate-100 p-10 text-center text-sm text-slate-400">{tr('Nothing planned for this day.')}</div>
      ) : list.map(g => (
        <div key={g.k} className="bg-white rounded-xl border border-slate-100 shadow-sm">
          <div className="px-4 py-2.5 border-b border-slate-100 flex items-center gap-2 flex-wrap">
            <MapPin size={15} className={g.k === 'none' ? 'text-slate-400' : 'text-emerald-600'} />
            <p className="font-semibold text-sm text-slate-900">{g.label}</p>
            {g.sub && <span className="text-xs font-mono text-slate-400">{g.sub}</span>}
            <span className="ml-auto text-xs text-slate-500">👥 {new Set(g.rows.map(r => r.assigned_to)).size} · {(() => {
              const s = g.rows.map(r => r.start_time).filter(Boolean).sort()[0], e = g.rows.map(r => r.end_time).filter(Boolean).sort().slice(-1)[0]
              return s ? `${timeText(s)}${e ? ' – ' + timeText(e) : ''}` : tr('no time')
            })()}</span>
          </div>
          <ul className="divide-y divide-slate-50">
            {g.rows.map(t => {
              const [label, cls] = STATUS[t.status] ?? [t.status, 'bg-slate-100 text-slate-600']
              const who = people.find(p => p.id === t.assigned_to)
              return (
                <li key={t.id} className={`px-4 py-2 flex items-center gap-3 flex-wrap text-sm ${clash.has(t.id) ? 'bg-red-50' : ''}`}>
                  <span className={`w-32 shrink-0 text-xs font-semibold flex items-center gap-1 ${t.start_time ? 'text-slate-700' : 'text-amber-600'}`}>
                    <Clock size={11} /> {t.start_time ? `${timeText(t.start_time)}${t.end_time ? ' – ' + timeText(t.end_time) : ''}` : tr('No time')}</span>
                  <span className="font-medium text-slate-900">{t.assignee?.full_name ?? tr('Not given to anyone')}</span>
                  {who?.designation && <span className="text-xs text-slate-400">{who.designation}</span>}
                  <span className="text-xs text-slate-500 truncate">· {t.title}</span>
                  <span className={`ml-auto px-1.5 py-0.5 rounded-full text-[10px] font-semibold ${cls}`}>{tr(label)}</span>
                  {clash.has(t.id) && <span className="text-[10px] font-semibold text-red-700">{tr('Clash')}</span>}
                  {who?.phone && <a href={`tel:${who.phone.replace(/\s+/g, '')}`} className="text-xs text-green-700 hover:underline">📞</a>}
                </li>
              )
            })}
          </ul>
        </div>
      ))}

      {free.length > 0 && (
        <div className="bg-white rounded-xl border border-dashed border-slate-200 px-4 py-3">
          <p className="text-xs font-semibold text-slate-600 flex items-center gap-1.5 mb-1.5"><UserX size={13} /> {tr('Field staff with nothing planned')} ({free.length})</p>
          <p className="text-sm text-slate-700">{free.map(p => `${p.full_name}${p.designation ? ` (${p.designation})` : ''}`).join(', ')}</p>
        </div>
      )}
    </div>
  )
}
