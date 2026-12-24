'use client'

import { useEffect, useState, useCallback, useRef } from 'react'
import { createClient } from '@/lib/supabase/client'
import Header from '@/components/staff/Header'
import { format } from 'date-fns'
import { Plus, CheckCircle, Clock, AlertCircle, ChevronDown, Trash2, RotateCcw } from 'lucide-react'
import { canAllocate, allocatable, personTitle, LEVEL_TITLE, ALLOCATION_RULE, type AllocationLevel } from '@/lib/allocation'
import TaskBoard from '@/components/staff/TaskBoard'
import TaskFlow from '@/components/staff/TaskFlow'
import { LayoutGrid, List, Network, CalendarClock } from 'lucide-react'
import DayPlan from '@/components/staff/DayPlan'
import { timeRange, overlaps } from '@/lib/task-time'
import { isFieldCrew } from '@/lib/allocation'
import { ROLE_LABELS } from '@/lib/workflow'
import Link from 'next/link'
import { quotationWork, type QuotationWorkItem } from '@/lib/quotation-work'
import { FileText, ExternalLink } from 'lucide-react'
import { useAutoRefresh } from '@/lib/auto-refresh'
import { useI18n } from '@/lib/i18n'

interface Task {
  id: string
  title: string
  description: string | null
  priority: string
  status: string
  due_date: string | null
  due_time: string | null
  completion_notes: string | null
  completed_at: string | null
  projects: { name: string; job_number?: string | null; customer_name?: string | null } | null
  project_id?: string | null
  start_time?: string | null   // working hours that day (task_schedule_v1.sql)
  end_time?: string | null
  site?: string | null         // where, when it is not a project
  assignee: { full_name: string } | null
  assigner: { full_name: string } | null
  assigned_to?: string | null
  assigned_by?: string | null
  created_at?: string | null
  started_at?: string | null
  status_changed_at?: string | null
  blocked?: boolean | null
  blocked_reason?: string | null
  group_id?: string | null   // copies of one task given to several people (task_group_v1.sql)
  confirmed_at?: string | null      // Done tasks: closed by the person who gave it (task_close_v1.sql)
  returned_reason?: string | null   // why the person who gave it sent it back
  returned_at?: string | null
}

// Done and waiting for the person who gave it (undefined before task_close_v1.sql is run: then nothing waits)
const awaitingConfirm = (t: { status: string; confirmed_at?: string | null }) => t.status === 'completed' && t.confirmed_at === null
const isClosed = (t: { status: string; confirmed_at?: string | null }) => t.status === 'completed' && !!t.confirmed_at

interface Profile {
  id: string
  full_name: string
  role: string
  allocation_level?: AllocationLevel
  designation?: string | null
  phone?: string | null
}

interface Project {
  id: string
  name: string
  job_number?: string | null
  customer_name?: string | null
}

const PRIORITY_COLORS: Record<string, string> = {
  high:   'bg-red-100 text-red-700 border-red-200',
  medium: 'bg-amber-100 text-amber-700 border-amber-200',
  low:    'bg-green-100 text-green-700 border-green-200',
}

// One row per person on a group task (task_team_v1.sql): staff see the whole team even though they see only their own copy
interface TeamMember { group_id: string; task_id: string; title: string; due_date: string | null; assigned_to: string | null
  full_name: string | null; designation: string | null; phone: string | null; status: string; blocked: boolean }
const TEAM_STATUS: Record<string, [string, string]> = {
  pending: ['To do', 'bg-slate-100 text-slate-600'], in_progress: ['Doing', 'bg-blue-50 text-blue-700'], review: ['Review', 'bg-violet-50 text-violet-700'],
  completed: ['Done', 'bg-green-50 text-green-700'], cancelled: ['Cancelled', 'bg-slate-50 text-slate-400'],
}
function TeamList({ team, meId }: { team: TeamMember[]; meId?: string }) {
  const { t } = useI18n()
  return (
    <ul className="space-y-1">
      {team.map(m => {
        const [label, cls] = TEAM_STATUS[m.status] ?? [m.status, 'bg-slate-100 text-slate-600']
        return (
          <li key={m.task_id} className="flex items-center gap-2 text-xs flex-wrap">
            <span className="font-medium text-slate-800">{m.full_name ?? t('Not given to anyone')}{m.assigned_to === meId ? ` (${t('you')})` : ''}</span>
            {m.designation && <span className="text-slate-400">· {m.designation}</span>}
            <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-semibold ${cls}`}>{t(label)}{m.blocked ? ` · ${t('blocked')}` : ''}</span>
            {m.phone && m.assigned_to !== meId && <a href={`tel:${m.phone.replace(/\s+/g, '')}`} onClick={e => e.stopPropagation()} className="text-green-700 hover:underline">📞 {m.phone}</a>}
          </li>
        )
      })}
    </ul>
  )
}

const STATUS_OPTIONS = ['pending', 'in_progress', 'completed', 'review', 'cancelled']

// One status for a team card: done when everyone is done, doing once anyone has started
const teamStatus = (copies: { status: string }[]) => {
  const open = copies.filter(c => c.status !== 'cancelled')
  if (!open.length) return 'cancelled'
  if (open.every(c => c.status === 'completed')) return 'completed'
  if (open.some(c => ['in_progress', 'review', 'completed'].includes(c.status))) return 'in_progress'
  return 'pending'
}

function TaskCard({ task, onUpdate, canEdit, canConfirm, onConfirm, onSendBack, onDelete, picking, picked, onPick, team, meId, copies }: {
  task: Task
  onUpdate: (id: string, status: string, notes?: string) => void
  canEdit: boolean
  canConfirm: boolean                  // the person who gave it, or the CEO / admin manager
  onConfirm: (list: Task[]) => void    // Confirm & close
  onSendBack: (list: Task[]) => void   // back to To do, with a reason
  onDelete?: (task: Task) => void   // CEO only
  picking?: boolean                 // CEO choosing several tasks to delete
  picked?: boolean
  onPick?: () => void
  team?: TeamMember[]               // everyone who got a copy of this task (task_team_v1.sql)
  meId?: string
  copies?: Task[]                   // giver / manager: every copy of a team task, shown as one card
}) {
  const { t, dfLocale } = useI18n()
  const isGroup = !!copies && copies.length > 1
  const status = isGroup ? teamStatus(copies!) : task.status
  const list = isGroup ? copies! : [task]
  const waiting = list.filter(awaitingConfirm)
  const closed = list.every(c => c.status === 'cancelled' || isClosed(c)) && list.some(isClosed)
  const sentBack = !isGroup && task.status !== 'completed' && task.returned_at && task.returned_reason ? task.returned_reason : null
  const [expanded, setExpanded] = useState(false)
  const [notes,    setNotes]    = useState(task.completion_notes ?? '')
  const [updating, setUpdating] = useState(false)

  const handleStatusChange = async (newStatus: string) => {
    setUpdating(true)
    if (isGroup) {
      if (!window.confirm(t('Set "{status}" for the whole team ({n} people)?', { status: t(newStatus.replace('_', ' ')), n: copies!.length }))) { setUpdating(false); return }
      for (const c of copies!) await onUpdate(c.id, newStatus, notes || undefined)
    } else await onUpdate(task.id, newStatus, notes || undefined)
    setUpdating(false)
  }

  return (
    <div className={`bg-white rounded-xl border shadow-sm transition-all ${
      picked ? 'border-red-300 ring-1 ring-red-200' :
      status === 'completed' ? 'border-green-100 opacity-75' :
      status === 'in_progress' ? 'border-blue-100' : 'border-slate-100'
    }`}>
      <div
        className="p-4 cursor-pointer flex items-start justify-between gap-3"
        onClick={() => (picking ? onPick?.() : setExpanded(!expanded))}
      >
        <div className="flex items-start gap-3 min-w-0 flex-1">
          {picking && (
            <input type="checkbox" checked={!!picked} onChange={() => onPick?.()} onClick={e => e.stopPropagation()}
              aria-label={t('Choose "{title}" to delete', { title: task.title })} className="mt-1 w-4 h-4 accent-red-600 shrink-0" />
          )}
          <div className="mt-0.5">
            {status === 'completed'
              ? <CheckCircle size={18} className="text-green-500 shrink-0" />
              : status === 'in_progress'
                ? <Clock size={18} className="text-blue-500 shrink-0" />
                : <AlertCircle size={18} className="text-amber-500 shrink-0" />
            }
          </div>
          <div className="min-w-0">
            <p className={`text-sm font-semibold text-slate-900 ${status === 'completed' ? 'line-through text-slate-500' : ''}`}>
              {task.title}
            </p>
            <div className="flex items-center gap-2 mt-1 flex-wrap">
              <span className={`inline-flex text-[10px] font-semibold px-2 py-0.5 rounded-full border ${PRIORITY_COLORS[task.priority] ?? 'bg-slate-100 text-slate-600 border-slate-200'}`}>
                {t(task.priority).toUpperCase()}
              </span>
              {waiting.length > 0 && (
                <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200">
                  {isGroup ? t('{n} waiting for confirmation', { n: waiting.length }) : t('Waiting for confirmation')}</span>
              )}
              {closed && <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-green-50 text-green-800 border border-green-200">🔒 {t('Closed')}</span>}
              {sentBack && <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-red-50 text-red-700 border border-red-200">{t('Sent back')}</span>}
              {team && team.length > 1 && (
                <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-violet-50 text-violet-700 border border-violet-100" title={`${t('Team:')} ${team.map(m => m.full_name ?? '—').join(', ')}`}>👥 {t('Team of {n}', { n: team.length })}</span>
              )}
              {task.projects && (
                <span className="text-xs text-slate-400 truncate">{task.projects.name}</span>
              )}
              {team && team.length > 1 && (
                <span className="text-xs text-violet-700 truncate">{isGroup
                  ? <>{t('Given to')} {team.map(m => (m.full_name ?? '—').split(' ')[0]).join(', ')}{(() => { const done = team.filter(m => m.status === 'completed').length; return done ? ` · ${t('{done}/{n} done', { done, n: team.length })}` : '' })()}</>
                  : <>{t('with')} {team.filter(m => m.task_id !== task.id).map(m => (m.full_name ?? '—').split(' ')[0]).join(', ')}</>}</span>
              )}
              {task.due_date && (
                <span className="text-xs text-slate-400">
                  {task.start_time ? '' : `${t('Due')} `}{format(new Date(task.due_date), 'dd MMM', { locale: dfLocale })}
                </span>
              )}
              {task.start_time && <span className="text-xs font-semibold text-slate-600">🕘 {timeRange(task.start_time, task.end_time)}</span>}
              {task.site && !task.projects && <span className="text-xs text-slate-500 truncate">📍 {task.site}</span>}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          {onDelete && !picking && (
            <button onClick={e => { e.stopPropagation(); onDelete(task) }} aria-label={t('Delete "{title}"', { title: task.title })} title={t('Delete task (CEO)')}
              className="p-1 rounded-lg text-slate-300 hover:text-red-600 hover:bg-red-50 transition"><Trash2 size={15} /></button>
          )}
          {!picking && <ChevronDown
            size={16}
            className={`text-slate-400 transition-transform ${expanded ? 'rotate-180' : ''}`}
          />}
        </div>
      </div>

      {expanded && !picking && (
        <div className="border-t border-slate-100 p-4 space-y-3">
          {task.description && (
            <p className="text-sm text-slate-600">{task.description}</p>
          )}
          {team && team.length > 1 && (
            <div className="bg-violet-50/50 border border-violet-100 rounded-lg px-3 py-2">
              <p className="text-xs font-semibold text-violet-800 mb-1">👥 {t(isGroup ? 'Team for this task' : 'Your team for this task')}{task.due_date ? ` · ${format(new Date(task.due_date + 'T00:00:00'), 'dd MMM', { locale: dfLocale })}` : ''}</p>
              <TeamList team={team} meId={meId} />
            </div>
          )}
          {(task.assigner || task.assignee) && (
            <p className="text-xs text-slate-400">{isGroup ? t('Given to {n} people', { n: copies!.length }) : task.assignee ? `${t('Assigned to:')} ${task.assignee.full_name}` : ''}{task.assignee && task.assigner ? ' · ' : ''}{task.assigner ? `${t('Assigned by:')} ${task.assigner.full_name}` : ''}</p>
          )}

          {sentBack && (
            <p className="text-xs bg-red-50 border border-red-100 text-red-800 rounded-lg px-3 py-2">
              <b>{t('Sent back:')}</b> {sentBack}</p>
          )}
          {waiting.length > 0 && (canConfirm ? (
            <div className="bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 space-y-2">
              <p className="text-xs text-amber-900">{isGroup
                ? t('{n} of the team marked their copy Done. Check the work, then close it or send it back.', { n: waiting.length })
                : t('{name} marked this Done. Check the work, then close it or send it back.', { name: task.assignee?.full_name ?? t('The person doing it') })}</p>
              <div className="flex flex-wrap gap-2">
                <button onClick={() => onConfirm(waiting)} className="px-3 py-1.5 bg-green-600 text-white text-xs font-semibold rounded-lg hover:bg-green-700">
                  ✓ {t('Confirm & close')}{isGroup ? ` (${waiting.length})` : ''}</button>
                <button onClick={() => onSendBack(waiting)} className="px-3 py-1.5 text-xs font-semibold rounded-lg border border-red-200 text-red-700 hover:bg-red-50">
                  ↩ {t('Send back')}</button>
              </div>
            </div>
          ) : (
            <p className="text-xs bg-amber-50 border border-amber-200 text-amber-900 rounded-lg px-3 py-2">
              {t('Done. Waiting for {name} to confirm and close it.', { name: task.assigner?.full_name ?? t('the person who gave it') })}</p>
          ))}
          {closed && !canConfirm && (
            <p className="text-xs bg-green-50 border border-green-200 text-green-800 rounded-lg px-3 py-2">
              🔒 {t('Confirmed and closed. Ask the person who gave it if it needs to be reopened.')}</p>
          )}

          {canEdit && status !== 'cancelled' && (
            <>
              <div>
                <label className="text-xs font-medium text-slate-600 mb-1 block">{t(isGroup ? 'Update status for the whole team' : 'Update Status')}</label>
                <div className="flex flex-wrap gap-2">
                  {STATUS_OPTIONS.filter(s => s !== 'cancelled').map(s => (
                    <button
                      key={s}
                      onClick={() => handleStatusChange(s)}
                      disabled={updating || (!isGroup && status === s)}
                      className={`px-3 py-1 text-xs font-medium rounded-lg transition ${
                        status === s
                          ? 'bg-slate-800 text-white'
                          : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                      } disabled:opacity-50`}
                    >
                      {t(s.replace('_', ' '))}
                    </button>
                  ))}
                </div>
              </div>

              {!isGroup && (task.status === 'in_progress' || task.status === 'completed' || task.status === 'review') && (
                <div>
                  <label className="text-xs font-medium text-slate-600 mb-1 block">{t('Completion Notes')}</label>
                  <textarea
                    rows={2}
                    value={notes}
                    onChange={e => setNotes(e.target.value)}
                    placeholder={t('Add notes about what was done…')}
                    className="w-full text-sm border border-slate-200 rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-green-500 resize-none"
                  />
                  <button
                    onClick={() => handleStatusChange(task.status)}
                    disabled={updating}
                    className="mt-1 px-3 py-1.5 bg-green-600 text-white text-xs rounded-lg hover:bg-green-700 disabled:opacity-50 transition"
                  >
                    {t('Save Notes')}
                  </button>
                </div>
              )}
            </>
          )}

          {onDelete && (
            <div className="pt-2 border-t border-slate-100 flex justify-end">
              <button onClick={() => onDelete(task)}
                className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg text-red-600 border border-red-200 hover:bg-red-50 transition">
                <Trash2 size={12} /> {isGroup ? t('Delete for all {n}', { n: copies!.length }) : t('Delete task')}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

export default function TasksPage() {
  const supabase = createClient()
  const { t, dfLocale } = useI18n()
  const [profile,   setProfile]   = useState<Profile | null>(null)
  const [tasks,     setTasks]     = useState<Task[]>([])
  const [employees, setEmployees] = useState<Profile[]>([])
  const [projects,  setProjects]  = useState<Project[]>([])
  const [loading,   setLoading]   = useState(true)
  const [showCreate,setShowCreate]= useState(false)
  const [activeTab, setActiveTab] = useState<'to_confirm'|'pending'|'in_progress'|'completed'|'all'>('pending')
  // ?tab=to_confirm from the "please confirm" alert
  useEffect(() => { if (new URLSearchParams(window.location.search).get('tab') === 'to_confirm') setActiveTab('to_confirm') }, [])
  const [whose,     setWhose]     = useState<'all' | 'mine' | 'given'>('all')
  // Quotation work (site visit, preparing, follow-up) from Work allocation on each quotation
  const [qwork,     setQwork]     = useState<QuotationWorkItem[]>([])
  const [kind,      setKind]      = useState<'both' | 'tasks' | 'quotation'>('both')
  // Kanban board or list (remembered on this device; ?view=board from notifications)
  const [view, setView] = useState<'list' | 'board' | 'flow' | 'day'>('list')
  const [kanban, setKanban] = useState<{ wip: number; aging: number }>({ wip: 3, aging: 3 })
  useEffect(() => {
    const v = new URLSearchParams(window.location.search).get('view') ?? localStorage.getItem('gss-task-view')
    if (v === 'board' || v === 'list' || v === 'flow' || v === 'day') setView(v)
  }, [])
  const switchView = (v: 'list' | 'board' | 'flow' | 'day') => { setView(v); try { localStorage.setItem('gss-task-view', v) } catch { /* private mode */ } }

  // Create task form
  const [newTask, setNewTask] = useState({
    title: '', description: '', assigned_to: '',
    project_id: '', priority: 'medium', due_date: '', due_time: '',
    start_time: '', end_time: '', site: '',
  })
  const [creating, setCreating] = useState(false)
  const creatingRef = useRef(false)
  // Assign to several people at once
  const [assignees,  setAssignees]  = useState<string[]>([])
  const [pickSearch, setPickSearch] = useState('')
  const pickable = employees.filter(e => !pickSearch.trim() || e.full_name.toLowerCase().includes(pickSearch.trim().toLowerCase()))
  const [notice,   setNotice]   = useState('')
  useEffect(() => { if (!notice) return; const t = setTimeout(() => setNotice(''), 4500); return () => clearTimeout(t) }, [notice])

  // Teams on group tasks; reloaded whenever the task list changes
  const [teams, setTeams] = useState<Map<string, TeamMember[]>>(new Map())
  useEffect(() => {
    if (!tasks.some(t => t.group_id)) { setTeams(new Map()); return }
    supabase.rpc('task_team').then(({ data, error }) => {
      if (error) return   // before task_team_v1.sql
      const m = new Map<string, TeamMember[]>()
      for (const r of (data ?? []) as TeamMember[]) m.set(r.group_id, [...(m.get(r.group_id) ?? []), r])
      setTeams(m)
    })
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tasks])

  const loadTasks = useCallback(async (uid: string, role: string) => {
    let q = supabase.from('tasks').select(
      // '*' so the Kanban fields (kanban_v1.sql) come along once they exist
      '*,projects(name,job_number,customer_name),assignee:assigned_to(full_name),assigner:assigned_by(full_name)'
    ).order('created_at', { ascending: false })

    if (role === 'employee') q = q.or(`assigned_to.eq.${uid},assigned_by.eq.${uid}`)

    const { data } = await q
    if (data) setTasks(data as unknown as Task[])
    setLoading(false)
  }, [])

  const loadQuotationWork = useCallback(async (uid: string, all: boolean) => {
    let q = supabase.from('quotation_requests').select('*').order('created_at', { ascending: false }).limit(400)
    if (!all) q = q.or(`assigned_engineer_id.eq.${uid},assigned_sales_id.eq.${uid},follow_up_manager_id.eq.${uid}`)
    const { data } = await q
    const rows = (data ?? []) as (Record<string, unknown> & { id: string; status: string })[]
    const ids = new Set<string>()
    for (const r of rows) for (const k of ['assigned_engineer_id', 'assigned_sales_id', 'follow_up_manager_id', 'engineer_given_by', 'sales_given_by', 'follow_up_given_by'])
      if (r[k]) ids.add(String(r[k]))
    const names = new Map<string, string>()
    if (ids.size) {
      const { data: ps } = await supabase.from('profiles').select('id,full_name').in('id', Array.from(ids))
      for (const x of (ps ?? []) as { id: string; full_name: string }[]) names.set(x.id, x.full_name)
    }
    const items = quotationWork(rows, names)
    setQwork(all ? items : items.filter(i => i.assigned_to === uid || i.assigned_by === uid))
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const init = async () => {
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) return

      // '*' so this works before the allocation_level column exists
      const { data: prof } = await supabase.from('profiles').select('*').eq('id', user.id).single()
      if (prof) setProfile(prof as Profile)

      const role = (prof as Profile)?.role ?? 'employee'
      const level = (prof as Profile)?.allocation_level ?? null
      const { data: kb } = await supabase.from('business_settings').select('data').eq('key', 'kanban').maybeSingle()
      if (kb?.data) setKanban({ wip: Number(kb.data.wip_per_person ?? 3), aging: Number(kb.data.aging_days ?? 3) })
      // Sr / Jr Admin Managers see every task, like managers
      await loadTasks(user.id, canAllocate(role, level) ? 'manager' : role)
      loadQuotationWork(user.id, canAllocate(role, level))

      if (canAllocate(role, level)) {
        const [emps, { data: proj }] = await Promise.all([
          fetch('/api/profiles').then(r => r.ok ? r.json() : { profiles: [] }).catch(() => ({ profiles: [] })),
          // open jobs, including new ones still in planning
          supabase.from('projects').select('id,name,job_number,customer_name').not('status', 'in', '(completed,cancelled)').order('created_at', { ascending: false }),
        ])
        setEmployees(allocatable((emps.profiles ?? []) as Profile[], role, level, user.id))
        if (proj) setProjects(proj as Project[])
      }
    }
    init()
  }, [loadTasks])
  useAutoRefresh(() => {
    if (!profile) return
    const all = canAllocate(profile.role, profile.allocation_level ?? null)
    return Promise.all([loadTasks(profile.id, all ? 'manager' : profile.role), loadQuotationWork(profile.id, all)])
  })

  const handleUpdateTask = async (id: string, status: string, notes?: string) => {
    const updates: Record<string, unknown> = { status, updated_at: new Date().toISOString() }
    if (notes)                    updates.completion_notes = notes
    if (status === 'completed')   updates.completed_at     = new Date().toISOString()

    const { data, error } = await supabase.from('tasks').update(updates).eq('id', id).select('id')
    if (error || !data?.length) { setNotice(error?.message ?? t('Only the person doing the task, the person who gave it, or a manager can change it.')); return }
    setTasks(prev => prev.map(t => t.id === id ? { ...t, status, completion_notes: notes ?? t.completion_notes } : t))
  }

  // Board: move a card (the database checks the WIP limit and who may move it)
  const moveCard = async (task: Task, status: string) => {
    const updates: Record<string, unknown> = { status, updated_at: new Date().toISOString() }
    if (status === 'completed') updates.completed_at = new Date().toISOString()
    const { data, error } = await supabase.from('tasks').update(updates).eq('id', task.id).select('*,projects(name,job_number,customer_name),assignee:assigned_to(full_name),assigner:assigned_by(full_name)')
    if (error || !data?.length) { setNotice(error?.message ?? t('Only the person doing the task, the person who gave it, or a manager can move it.')); return false }
    setTasks(prev => prev.map(x => x.id === task.id ? data[0] as unknown as Task : x))
    return true
  }
  // Done tasks: the person who gave it closes them, or sends them back to To do with a reason (task_close_v1.sql)
  const TASK_COLS = '*,projects(name,job_number,customer_name),assignee:assigned_to(full_name),assigner:assigned_by(full_name)'
  const putBack = (rows: Task[]) => { const m = new Map(rows.map(r => [r.id, r])); setTasks(prev => prev.map(x => m.get(x.id) ?? x)) }
  const confirmTasks = async (list: Task[]) => {
    const ids = list.filter(awaitingConfirm).map(x => x.id)
    if (!ids.length) return
    const { data, error } = await supabase.from('tasks').update({ confirmed_at: new Date().toISOString() }).in('id', ids).select(TASK_COLS)
    if (error || !data?.length) { setNotice(error?.message ?? t('Only the person who gave the task, or a manager, can confirm and close it.')); return }
    putBack(data as unknown as Task[])
    setNotice(ids.length > 1 ? t('{n} tasks confirmed and closed', { n: ids.length }) : t('Task confirmed and closed'))
  }
  const sendBackTasks = async (list: Task[]) => {
    const ids = list.filter(x => x.status === 'completed').map(x => x.id)
    if (!ids.length) return
    const reason = window.prompt(t('What still needs to be done? (the person doing it is told)'))?.trim()
    if (!reason) return
    // To do, not Doing: the doer's limit on tasks in Doing would refuse it
    const { data, error } = await supabase.from('tasks').update({ status: 'pending', returned_reason: reason, returned_at: new Date().toISOString() }).in('id', ids).select(TASK_COLS)
    if (error || !data?.length) { setNotice(error?.message ?? t('Could not change it.')); return }
    putBack(data as unknown as Task[])
    setNotice(t('Sent back — the person doing it has been told'))
  }

  const blockCard = async (task: Task, blocked: boolean, reason?: string) => {
    const { data, error } = await supabase.from('tasks').update({ blocked, blocked_reason: blocked ? reason : null }).eq('id', task.id)
      .select('*,projects(name,job_number,customer_name),assignee:assigned_to(full_name),assigner:assigned_by(full_name)')
    if (error || !data?.length) {
      setNotice(/blocked/.test(error?.message ?? '') && /column|schema/.test(error?.message ?? '') ? t('Flagging blocked needs the latest database update (kanban_v1.sql). Ask the CEO to run it.')
        : error?.message ?? t('Could not change it.')); return false
    }
    setTasks(prev => prev.map(x => x.id === task.id ? data[0] as unknown as Task : x))
    setNotice(t(blocked ? 'Flagged blocked — the person who gave it has been told' : 'Unblocked'))
    return true
  }

  // CEO only (the database refuses anyone else); a copy is kept in the audit log
  const UNDO_NOTE = 'You can bring it back from "Recently deleted" for 30 days.'
  const handleDeleteTask = async (task: Task, copies?: Task[]) => {
    const list = copies && copies.length > 1 ? copies : [task]
    const names = list.map(t => t.assignee?.full_name).filter(Boolean) as string[]
    const who = names.length ? ` given to ${names.join(', ')}` : ''
    const open = list.some(t => t.assignee && !['completed', 'cancelled'].includes(t.status))
    if (!window.confirm(`Delete the task "${task.title}"${who}?

${open ? (names.length > 1 ? 'They will each be told it was removed. ' : 'They will be told it was removed. ') : ''}${UNDO_NOTE}`)) return
    const { data, error } = await supabase.from('tasks').delete().in('id', list.map(t => t.id)).select('id')
    if (error || !data?.length) {
      setNotice(error?.message ?? 'Could not delete. The database update for deleting tasks may not have been run yet (supabase/task_delete_v1.sql).')
      return
    }
    const gone = new Set((data as { id: string }[]).map(d => d.id))
    setTasks(prev => prev.filter(t => !gone.has(t.id)))
    setNotice(`Task "${task.title}" deleted${list.length > 1 ? ` for ${gone.size} people` : ''}`)
    if (showDeleted) loadDeleted()
  }

  // CEO: choose several wrong tasks and delete them together
  const [picking, setPicking] = useState(false)
  const [picked,  setPicked]  = useState<Set<string>>(new Set())
  const togglePick = (id: string) => setPicked(prev => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n })
  const togglePickMany = (ids: string[]) => setPicked(prev => {
    const n = new Set(prev); const all = ids.every(id => n.has(id))
    ids.forEach(id => (all ? n.delete(id) : n.add(id))); return n
  })
  const stopPicking = () => { setPicking(false); setPicked(new Set()) }
  const deletePicked = async () => {
    const chosen = tasks.filter(t => picked.has(t.id))
    if (!chosen.length) return
    const open = chosen.filter(t => t.assigned_to && !['completed', 'cancelled'].includes(t.status)).length
    if (!window.confirm(`Delete ${chosen.length} task${chosen.length > 1 ? 's' : ''}?

${chosen.slice(0, 8).map(t => `• ${t.title}${t.assignee ? ` (${t.assignee.full_name})` : ''}`).join('\n')}${chosen.length > 8 ? `\n…and ${chosen.length - 8} more` : ''}

${open ? `${open} person${open > 1 ? 's' : ''} will be told their task was removed. ` : ''}${UNDO_NOTE}`)) return
    const { data, error } = await supabase.from('tasks').delete().in('id', chosen.map(t => t.id)).select('id')
    if (error || !data?.length) { setNotice(error?.message ?? 'Could not delete. The database update for deleting tasks may not have been run yet (supabase/task_delete_v1.sql).'); return }
    const gone = new Set((data as { id: string }[]).map(d => d.id))
    setTasks(prev => prev.filter(t => !gone.has(t.id)))
    setNotice(`${gone.size} task${gone.size > 1 ? 's' : ''} deleted`)
    stopPicking()
    if (showDeleted) loadDeleted()
  }

  // CEO: tasks deleted in the last 30 days, with Restore
  type DeletedTask = { audit_id: string; task_id: string; title: string; status: string; priority: string; due_date: string | null
    assigned_to_name: string | null; assigned_by_name: string | null; deleted_by_name: string | null; deleted_at: string }
  const [showDeleted, setShowDeleted] = useState(false)
  const [deleted,     setDeleted]     = useState<DeletedTask[] | null>(null)
  const [deletedErr,  setDeletedErr]  = useState('')
  const [restoring,   setRestoring]   = useState<string | null>(null)
  const loadDeleted = async () => {
    const { data, error } = await supabase.rpc('deleted_tasks', { p_days: 30 })
    if (error) {
      setDeletedErr(/deleted_tasks|function|schema cache/i.test(error.message)
        ? 'Run the database update supabase/task_delete_v2.sql once to see and restore deleted tasks.' : error.message)
      setDeleted([]); return
    }
    setDeletedErr(''); setDeleted((data ?? []) as DeletedTask[])
  }
  const restoreTask = async (d: DeletedTask) => {
    setRestoring(d.audit_id)
    const { error } = await supabase.rpc('restore_deleted_task', { p_audit_id: d.audit_id })
    setRestoring(null)
    if (error) { setNotice(error.message); return }
    setNotice(`Task "${d.title}" is back${d.assigned_to_name && !['completed', 'cancelled'].includes(d.status) ? ` — ${d.assigned_to_name} has been told` : ''}`)
    if (profile) await loadTasks(profile.id, profile.role)
    loadDeleted()
  }

  const handleCreateTask = async (e: React.FormEvent) => {
    e.preventDefault()
    if (creatingRef.current) return   // a second tap while the first is still saving
    creatingRef.current = true
    setCreating(true)
    const done = () => { creatingRef.current = false; setCreating(false) }
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) { done(); return }

    // One copy per person, all in one insert (all or nothing); copies share group_id (task_group_v1.sql)
    const people: (string | null)[] = assignees.length ? assignees : [null]
    const groupId = people.length > 1 ? crypto.randomUUID() : null

    // Field staff: the day, working hours and the site are required (the database checks this too)
    const nameOf = (id: string) => employees.find(x => x.id === id)?.full_name ?? 'someone'
    const field = assignees.filter(id => isFieldCrew(employees.find(x => x.id === id)?.designation))
    if (field.length && (!newTask.due_date || !newTask.start_time || !newTask.end_time || (!newTask.project_id && !newTask.site.trim()))) {
      setNotice(t('{names}: field staff — choose the day, start time, end time and the project or site.', { names: field.map(nameOf).join(', ') }))
      done(); return
    }
    if (newTask.start_time && newTask.end_time && newTask.end_time <= newTask.start_time) { setNotice(t('The end time must be after the start time.')); done(); return }
    // Clash: someone ticked is already booked at an overlapping time that day
    if (newTask.due_date && newTask.start_time) {
      const busy = tasks.filter(t => t.assigned_to && assignees.includes(t.assigned_to) && t.due_date === newTask.due_date
        && !['completed', 'cancelled'].includes(t.status) && overlaps(t, { start_time: newTask.start_time, end_time: newTask.end_time || null }))
      if (busy.length && !window.confirm(`${t('Time clash on {day}:', { day: format(new Date(newTask.due_date + 'T00:00:00'), 'dd MMM', { locale: dfLocale }) })}

${busy.slice(0, 6).map(x => `• ${nameOf(x.assigned_to!)}: "${x.title}" ${timeRange(x.start_time, x.end_time)}${x.projects ? ' @ ' + (x.projects.customer_name ?? x.projects.name) : x.site ? ' @ ' + x.site : ''}`).join('\n')}

${t('OK: book anyway. Cancel: go back and change the time or the people.')}`)) { done(); return }
    }

    // Heads-up only: someone ticked already has an open task with the same name on the same day.
    // A team can be given more than one task, so the giver decides.
    const norm = (x: string) => x.trim().toLowerCase().replace(/\s+/g, ' ')
    const same = assignees.length ? tasks.filter(t => t.assigned_to && assignees.includes(t.assigned_to) && norm(t.title) === norm(newTask.title)
      && (t.due_date ?? '') === (newTask.due_date || '') && !['completed', 'cancelled'].includes(t.status)) : []
    if (same.length) {
      const nm = (id: string) => employees.find(x => x.id === id)?.full_name ?? same.find(t => t.assigned_to === id)?.assignee?.full_name ?? 'someone'
      const have = Array.from(new Set(same.map(t => t.assigned_to!)))
      const on = newTask.due_date ? ` (${format(new Date(newTask.due_date + 'T00:00:00'), 'dd MMM', { locale: dfLocale })})` : ''
      if (!window.confirm(`${t('Just to let you know: {names} already given "{title}"', { names: have.map(nm).join(', '), title: newTask.title.trim() })}${on}.

${t('OK: give this task as well')}${people.length > 1 ? ` (${t('to all {n} ticked, as a new team task', { n: people.length })})` : ''}.
${t('Cancel: go back.')}`)) { done(); return }
    }
    const rows = (withGroup: boolean) => people.map(who => ({
      title:        newTask.title,
      description:  newTask.description || null,
      assigned_to:  who,
      project_id:   newTask.project_id  || null,
      priority:     newTask.priority,
      due_date:     newTask.due_date    || null,
      due_time:     newTask.start_time  || newTask.due_time || null,
      ...(newTask.start_time || newTask.end_time || newTask.site.trim()
        ? { start_time: newTask.start_time || null, end_time: newTask.end_time || null, site: newTask.site.trim() || null } : {}),
      assigned_by:  user.id,
      status:       'pending',
      ...(withGroup && groupId ? { group_id: groupId } : {}),
    }))
    const cols = '*,projects(name,job_number,customer_name),assignee:assigned_to(full_name),assigner:assigned_by(full_name)'
    let { data, error } = await supabase.from('tasks').insert(rows(true)).select(cols)
    if (error && /group_id/.test(error.message)) ({ data, error } = await supabase.from('tasks').insert(rows(false)).select(cols))   // before task_group_v1.sql

    if (error && /start_time|end_time|site/.test(error.message) && /column|schema/.test(error.message)) error.message = t('Working hours need the latest database update (supabase/task_schedule_v1.sql). Ask the CEO to run it.')
    if (error) setNotice(people.length > 1 ? `${t('No tasks were created:')} ${t(error.message)}` : error.message)
    if (!error && data) {
            const names = (people.filter(Boolean) as string[]).map(id => employees.find(x => x.id === id)?.full_name ?? '').filter(Boolean)
      setNotice(names.length === 0 ? t('Task created (not given to anyone yet)')
        : names.length === 1 ? t('Task given to {name} — they have been notified', { name: names[0] })
        : t('Task given to {n} people ({names}) — each has their own copy and has been notified', { n: names.length, names: names.slice(0, 4).join(', ') + (names.length > 4 ? '…' : '') }))
      setTasks(prev => [...(data as unknown as Task[]), ...prev])
      setNewTask({ title: '', description: '', assigned_to: '', project_id: '', priority: 'medium', due_date: '', due_time: '', start_time: '', end_time: '', site: '' })
      setAssignees([]); setPickSearch('')
      setShowCreate(false)
    }
    done()
  }

  const byWhose = <T extends { assigned_to?: string | null; assigned_by?: string | null }>(t: T) =>
    whose === 'mine' ? t.assigned_to === profile?.id : whose === 'given' ? t.assigned_by === profile?.id : true
  const shownTasks = kind === 'quotation' ? [] : tasks
  const shownWork = kind === 'tasks' ? [] : qwork
  // The person who gave it, the CEO and the admin manager confirm and close Done tasks
  const canConfirmTask = (x: { assigned_by?: string | null }) => profile?.role === 'admin' || profile?.role === 'task_manager' || (!!x.assigned_by && x.assigned_by === profile?.id)
  const toConfirm = (x: { status: string; confirmed_at?: string | null; assigned_by?: string | null }) => awaitingConfirm(x) && canConfirmTask(x)
  const byTab = (t: { status: string; confirmed_at?: string | null; assigned_by?: string | null }) =>
    activeTab === 'all' || (activeTab === 'to_confirm' ? toConfirm(t) : t.status === activeTab)
  const filteredTasks = shownTasks.filter(byWhose).filter(byTab)
  // A team task given to several people is one card for the giver and managers (each worker still sees their own copy).
  // It shows under a tab when any copy is in that state.
  const listItems: { task: Task; copies?: Task[] }[] = []
  {
    const seen = new Set<string>()
    const mineShown = shownTasks.filter(byWhose)
    for (const t of filteredTasks) {
      if (!t.group_id) { listItems.push({ task: t }); continue }
      if (seen.has(t.group_id)) continue
      seen.add(t.group_id)
      const all = mineShown.filter(x => x.group_id === t.group_id)
      listItems.push(all.length > 1 ? { task: all.find(x => x.assigned_to === profile?.id) ?? t, copies: all } : { task: t })
    }
  }
  const filteredWork = shownWork.filter(byWhose).filter(byTab)
    .sort((a, b) => (a.due_date ?? '9999').localeCompare(b.due_date ?? '9999') || (b.created_at ?? '').localeCompare(a.created_at ?? ''))

  // CEO, admin manager, Sr / Jr Admin Manager give tasks
  const isManager = canAllocate(profile?.role, profile?.allocation_level)
  const fullManager = profile?.role === 'admin' || profile?.role === 'task_manager'
  const isCeo = profile?.role === 'admin'   // the database also refuses deletes and restores from anyone else
  const countable = [...shownTasks.filter(byWhose), ...shownWork.filter(byWhose)]
  // A team task counts once, like its card
  const cardCount = (rows: { id: string; group_id?: string | null }[]) => new Set(rows.map(t => t.group_id ?? t.id)).size
  const counts = {
    to_confirm:  cardCount(shownTasks.filter(byWhose).filter(toConfirm)),
    pending:     cardCount(countable.filter(t => t.status === 'pending')),
    in_progress: cardCount(countable.filter(t => t.status === 'in_progress')),
    completed:   cardCount(countable.filter(t => t.status === 'completed')),
    all:         cardCount(countable),
  }

  if (loading) return (
    <div className="flex items-center justify-center h-screen">
      <div className="w-8 h-8 border-2 border-green-500 border-t-transparent rounded-full animate-spin" />
    </div>
  )

  return (
    <div className="flex flex-col min-h-screen bg-slate-50">
      <Header title="Tasks" subtitle={isManager ? (profile?.role === 'employee' && profile?.allocation_level ? `${t(LEVEL_TITLE[profile.allocation_level])} · ${t(ALLOCATION_RULE[profile.allocation_level])}` : 'Assign and manage team tasks') : 'Your assigned tasks'} />

      <div className={`flex-1 p-4 sm:p-6 mx-auto w-full space-y-5 ${view !== 'list' && view !== 'day' ? 'max-w-7xl' : 'max-w-4xl'}`}>

        {/* Tabs + Create button */}
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex gap-1 bg-white rounded-xl p-1 border border-slate-100 shadow-sm" role="group" aria-label={t('View')}>
            <button onClick={() => switchView('list')} aria-pressed={view === 'list'} className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1 ${view === 'list' ? 'bg-slate-900 text-white' : 'text-slate-500'}`}><List size={13} /> {t('List')}</button>
            <button onClick={() => switchView('board')} aria-pressed={view === 'board'} className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1 ${view === 'board' ? 'bg-slate-900 text-white' : 'text-slate-500'}`}><LayoutGrid size={13} /> {t('Board')}</button>
            {isManager && <button onClick={() => switchView('day')} aria-pressed={view === 'day'} className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1 ${view === 'day' ? 'bg-slate-900 text-white' : 'text-slate-500'}`}><CalendarClock size={13} /> {t('Day plan')}</button>}
            {isManager && <button onClick={() => switchView('flow')} aria-pressed={view === 'flow'} className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1 ${view === 'flow' ? 'bg-slate-900 text-white' : 'text-slate-500'}`}><Network size={13} /> {t('Flow')}</button>}
          </div>
          {view === 'list' && <div className="flex gap-1 bg-white rounded-xl p-1 border border-slate-100 shadow-sm flex-wrap">
            {(counts.to_confirm > 0 || activeTab === 'to_confirm') && (
              <button onClick={() => setActiveTab('to_confirm')}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition ${activeTab === 'to_confirm' ? 'bg-amber-600 text-white' : 'text-amber-700 bg-amber-50 hover:bg-amber-100'}`}>
                {t('To confirm')} <span className="ml-1 opacity-70">({counts.to_confirm})</span>
              </button>
            )}
            {(['pending', 'in_progress', 'completed', 'all'] as const).map(tab => (
              <button
                key={tab}
                onClick={() => setActiveTab(tab)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition ${
                  activeTab === tab ? 'bg-slate-900 text-white' : 'text-slate-500 hover:text-slate-700'
                }`}
              >
                {t(tab.replace('_', ' '))} <span className="ml-1 opacity-60">({counts[tab]})</span>
              </button>
            ))}
          </div>}

          {qwork.length > 0 && (
            <select value={kind} onChange={e => setKind(e.target.value as 'both' | 'tasks' | 'quotation')} aria-label={t('Which work')}
              className="px-3 py-2 border border-slate-200 rounded-xl text-xs font-semibold bg-white text-slate-600">
              <option value="both">{t('Tasks + quotation work')}</option><option value="tasks">{t('Tasks only')}</option><option value="quotation">{t('Quotation work only')}</option>
            </select>
          )}
          {isManager && (
            <select value={whose} onChange={e => setWhose(e.target.value as 'all' | 'mine' | 'given')} aria-label={t('Whose tasks')}
              className="px-3 py-2 border border-slate-200 rounded-xl text-xs font-semibold bg-white text-slate-600">
              <option value="all">{t("Everyone's tasks")}</option><option value="mine">{t('For me')}</option><option value="given">{t('Given by me')}</option>
            </select>
          )}
          {isManager && (
            <button
              onClick={() => setShowCreate(!showCreate)}
              className="flex items-center gap-2 px-4 py-2 bg-green-600 text-white rounded-xl text-sm font-semibold hover:bg-green-700 transition shadow-sm"
            >
              <Plus size={16} /> {t('Assign Task')}
            </button>
          )}
          {isCeo && (
            <div className="flex gap-2">
              {view === 'list' && (
                <button onClick={() => (picking ? stopPicking() : setPicking(true))} aria-pressed={picking}
                  className={`flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold border transition ${picking ? 'bg-red-50 border-red-200 text-red-700' : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'}`}>
                  <Trash2 size={13} /> {t(picking ? 'Stop choosing' : 'Choose to delete')}
                </button>
              )}
              <button onClick={() => { const v = !showDeleted; setShowDeleted(v); if (v) loadDeleted() }} aria-pressed={showDeleted}
                className={`flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold border transition ${showDeleted ? 'bg-slate-900 border-slate-900 text-white' : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'}`}>
                <RotateCcw size={13} /> {t('Recently deleted')}
              </button>
            </div>
          )}
        </div>

        {isCeo && picking && view === 'list' && (
          <div className="sticky top-2 z-10 flex items-center gap-3 flex-wrap bg-red-50 border border-red-200 rounded-xl px-4 py-2.5 text-sm">
            <span className="text-red-800 font-semibold">{t('{n} chosen', { n: picked.size })}</span>
            <span className="text-red-700/80 text-xs">{t('Tick the wrong tasks below, then delete them together.')}</span>
            <button onClick={() => setPicked(new Set(filteredTasks.map(t => t.id)))} className="text-xs font-semibold text-red-700 hover:underline">{t('Choose all shown')} ({filteredTasks.length})</button>
            {picked.size > 0 && <button onClick={() => setPicked(new Set())} className="text-xs font-semibold text-slate-600 hover:underline">{t('Clear')}</button>}
            <button onClick={deletePicked} disabled={!picked.size}
              className="ml-auto flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-red-600 text-white text-xs font-semibold hover:bg-red-700 disabled:opacity-40">
              <Trash2 size={13} /> {t('Delete {n} chosen', { n: picked.size || '' })}
            </button>
          </div>
        )}

        {isCeo && showDeleted && (
          <div className="bg-white rounded-xl border border-slate-200 shadow-sm">
            <div className="flex items-center justify-between px-4 py-3 border-b border-slate-100">
              <div>
                <p className="text-sm font-semibold text-slate-800">{t('Recently deleted tasks')}</p>
                <p className="text-xs text-slate-500">{t('The last 30 days. Restore puts a task back exactly as it was and tells the person doing it.')}</p>
              </div>
              <button onClick={() => setShowDeleted(false)} className="text-xs text-slate-500 hover:text-slate-800">{t('Close')}</button>
            </div>
            {deletedErr ? <p className="px-4 py-3 text-sm text-amber-700">{t(deletedErr)}</p>
              : deleted === null ? <p className="px-4 py-3 text-sm text-slate-400">{t('Loading…')}</p>
              : deleted.length === 0 ? <p className="px-4 py-3 text-sm text-slate-400">{t('No tasks deleted in the last 30 days.')}</p>
              : (
                <ul className="divide-y divide-slate-100">
                  {deleted.map(d => (
                    <li key={d.audit_id} className="flex items-center gap-3 px-4 py-2.5">
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-medium text-slate-800 truncate">{d.title}</p>
                        <p className="text-xs text-slate-500">
                          {d.assigned_to_name ? `${t('For')} ${d.assigned_to_name}` : t('Not given to anyone')}
                          {d.assigned_by_name ? ` · ${t('from')} ${d.assigned_by_name}` : ''} · {t('was')} {t(d.status.replace('_', ' '))}
                          {' · '}{t('deleted')} {format(new Date(d.deleted_at), 'dd MMM, h:mm a', { locale: dfLocale })}{d.deleted_by_name ? ` · ${d.deleted_by_name}` : ''}
                        </p>
                      </div>
                      <button onClick={() => restoreTask(d)} disabled={restoring === d.audit_id}
                        className="flex items-center gap-1 px-3 py-1.5 text-xs font-semibold rounded-lg text-green-700 border border-green-200 hover:bg-green-50 disabled:opacity-50 shrink-0">
                        <RotateCcw size={12} /> {t(restoring === d.audit_id ? 'Restoring…' : 'Restore')}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
          </div>
        )}

        {/* Create Task Form */}
        {showCreate && isManager && (
          <div className="bg-white rounded-xl border border-slate-100 shadow-sm p-5">
            <h3 className="font-semibold text-slate-900 text-sm mb-4">{t('Create & Assign Task')}</h3>
            <form onSubmit={handleCreateTask} className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="sm:col-span-2">
                  <input
                    required value={newTask.title}
                    onChange={e => setNewTask(p => ({ ...p, title: e.target.value }))}
                    placeholder={t('Task title *')}
                    className="w-full px-4 py-2.5 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-green-500"
                  />
                </div>
                <div className="sm:col-span-2">
                  <textarea
                    rows={2} value={newTask.description}
                    onChange={e => setNewTask(p => ({ ...p, description: e.target.value }))}
                    placeholder={t('Description (optional)')}
                    className="w-full px-4 py-2.5 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-green-500 resize-none"
                  />
                </div>
                {/* Assign to: one or several people; one copy of the task is made for each */}
                <div className="sm:col-span-2 border border-slate-200 rounded-lg">
                  <div className="flex items-center gap-2 px-3 py-2 border-b border-slate-100 flex-wrap">
                    <span className="text-xs font-semibold text-slate-600">{t('Assign to')}</span>
                    <span className="text-xs text-slate-400">{assignees.length === 0 ? t('nobody yet — tick one or more') : `${t('{n} chosen', { n: assignees.length })}${assignees.length > 1 ? ` · ${t('each gets their own copy')}` : ''}`}</span>
                    <input value={pickSearch} onChange={e => setPickSearch(e.target.value)} placeholder={t('Search…')} aria-label={t('Search people')}
                      className="ml-auto w-36 px-2 py-1 border border-slate-200 rounded-md text-xs focus:outline-none focus:ring-2 focus:ring-green-500" />
                    <button type="button" onClick={() => setAssignees(a => Array.from(new Set([...a, ...pickable.map(e => e.id)])))}
                      className="text-xs font-semibold text-green-700 hover:underline">{t('Choose all shown')}</button>
                    {assignees.length > 0 && <button type="button" onClick={() => setAssignees([])} className="text-xs text-slate-500 hover:underline">{t('Clear')}</button>}
                  </div>
                  <div className="max-h-48 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 gap-x-3 px-3 py-2">
                    {pickable.map(e => (
                      <label key={e.id} className="flex items-center gap-2 py-1 text-sm cursor-pointer">
                        <input type="checkbox" className="w-4 h-4 accent-green-600" checked={assignees.includes(e.id)}
                          onChange={ev => setAssignees(a => ev.target.checked ? [...a, e.id] : a.filter(x => x !== e.id))} />
                        <span className="truncate">{e.full_name}{e.id === profile?.id ? ` (${t('you')})` : ''} <span className="text-xs text-slate-400">· {t(personTitle(e, ROLE_LABELS))}</span></span>
                      </label>
                    ))}
                    {pickable.length === 0 && <p className="text-xs text-slate-400 py-1">{t('No one matches.')}</p>}
                  </div>
                  {profile?.role === 'employee' && (profile.allocation_level === 'bdm') && (
                    <p className="px-3 pb-2 text-[11px] text-slate-400">{t('Someone missing? Ask the CEO to tick “BDM’s team” for them.')}</p>)}
                  {assignees.length > 1 && (
                    <p className={`px-3 pb-2 text-[11px] ${newTask.due_date ? 'text-violet-700' : 'text-amber-700'}`}>
                      {newTask.due_date
                        ? `👥 ${t('They will work as a team on {day}: each is told who the others are and sees them under “Your team today”.', { day: format(new Date(newTask.due_date + 'T00:00:00'), 'dd MMM', { locale: dfLocale }) })}`
                        : `👥 ${t('Pick the day (date box below) so the team sees each other under “Your team today” on that day.')}`}
                    </p>)}
                </div>
                <select value={newTask.project_id} onChange={e => setNewTask(p => ({ ...p, project_id: e.target.value }))}
                  className="px-4 py-2.5 border border-slate-200 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-green-500">
                  <option value="">{t('Link to project…')}</option>
                  {projects.map(p => <option key={p.id} value={p.id}>{p.job_number ? `${p.job_number} · ${p.customer_name ?? p.name}` : p.name}</option>)}
                </select>
                <select value={newTask.priority} onChange={e => setNewTask(p => ({ ...p, priority: e.target.value }))}
                  className="px-4 py-2.5 border border-slate-200 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-green-500">
                  <option value="high">{t('High Priority')}</option>
                  <option value="medium">{t('Medium Priority')}</option>
                  <option value="low">{t('Low Priority')}</option>
                </select>
                <input type="date" value={newTask.due_date} aria-label={t('Day')}
                  onChange={e => setNewTask(p => ({ ...p, due_date: e.target.value }))}
                  className="px-4 py-2.5 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-green-500"
                />
                {(() => {
                  const field = assignees.filter(id => isFieldCrew(employees.find(x => x.id === id)?.designation))
                  const need = field.length > 0
                  const star = need ? <span className="text-red-600"> *</span> : null
                  return (
                    <div className={`sm:col-span-2 rounded-lg border px-3 py-2.5 space-y-2 ${need ? 'border-amber-200 bg-amber-50/50' : 'border-slate-200'}`}>
                      <p className="text-xs font-semibold text-slate-600 flex items-center gap-1.5"><CalendarClock size={13} /> {t('Working hours and site')}
                        <span className="font-normal text-slate-500">{need
                          ? `· ${t('required: {names} — field staff', { names: field.map(id => employees.find(x => x.id === id)?.full_name.split(' ')[0]).join(', ') })}`
                          : `· ${t('optional for office work')}`}</span></p>
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                        <label className="text-[11px] text-slate-500">{t('Start')}{star}<input type="time" value={newTask.start_time} required={need}
                          onChange={e => setNewTask(p => ({ ...p, start_time: e.target.value }))}
                          className="mt-0.5 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white" /></label>
                        <label className="text-[11px] text-slate-500">{t('End')}{star}<input type="time" value={newTask.end_time} required={need} min={newTask.start_time || undefined}
                          onChange={e => setNewTask(p => ({ ...p, end_time: e.target.value }))}
                          className="mt-0.5 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white" /></label>
                        <label className="text-[11px] text-slate-500 col-span-2">{t('Site / location')}{need && !newTask.project_id ? star : null}
                          <input value={newTask.site} maxLength={160} required={need && !newTask.project_id}
                            placeholder={t(newTask.project_id ? 'Project chosen above (add a note if needed)' : 'e.g. Lawspet, near bus stand — or choose a project')}
                            onChange={e => setNewTask(p => ({ ...p, site: e.target.value }))}
                            className="mt-0.5 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white" /></label>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {[['Full day', '09:00', '18:00'], ['Morning', '09:00', '13:00'], ['Afternoon', '14:00', '18:00']].map(([l, a, b]) => (
                          <button key={l} type="button" onClick={() => setNewTask(p => ({ ...p, start_time: a, end_time: b }))}
                            className="text-[11px] px-2 py-0.5 rounded-full border border-slate-200 bg-white text-slate-600 hover:bg-slate-100">{t(l)} {a}–{b}</button>))}
                      </div>
                    </div>
                  )
                })()}
              </div>
              <div className="flex gap-2 justify-end">
                <button type="button" onClick={() => setShowCreate(false)}
                  className="px-4 py-2 text-sm text-slate-600 hover:bg-slate-100 rounded-lg transition">
                  {t('Cancel')}
                </button>
                <button type="submit" disabled={creating}
                  className="px-5 py-2 bg-green-600 text-white text-sm rounded-lg hover:bg-green-700 transition disabled:opacity-50">
                  {t(creating ? 'Creating…' : 'Create Task')}
                </button>
              </div>
            </form>
          </div>
        )}

        {/* Your team today: group tasks of mine that fall on today (task_team_v1.sql) */}
        {(() => {
          const today = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10)
          const mine = tasks.filter(t => t.group_id && t.assigned_to === profile?.id && t.due_date === today && !['completed', 'cancelled'].includes(t.status))
          if (!mine.length) return null
          return (
            <div className="bg-violet-50 border border-violet-200 rounded-xl p-4 space-y-3">
              <p className="text-sm font-semibold text-violet-900">👥 {t('Your team today')} · {format(new Date(today + 'T00:00:00'), 'EEE dd MMM', { locale: dfLocale })}</p>
              {mine.map(x => (
                <div key={x.id} className="bg-white rounded-lg border border-violet-100 px-3 py-2">
                  <p className="text-sm font-semibold text-slate-800">{x.title}{x.projects?.name ? <span className="font-normal text-slate-500"> · {x.projects.customer_name ?? x.projects.name}</span> : x.site ? <span className="font-normal text-slate-500"> · 📍 {x.site}</span> : null}</p>
                  {x.start_time && <p className="text-xs font-semibold text-violet-800">🕘 {timeRange(x.start_time, x.end_time)}</p>}
                  {x.assigner && <p className="text-[11px] text-slate-400 mb-1">{t('Given by')} {x.assigner.full_name}</p>}
                  <TeamList team={teams.get(x.group_id!) ?? []} meId={profile?.id} />
                </div>
              ))}
            </div>
          )
        })()}

        {notice && <p role="status" className="text-sm bg-slate-800 text-white rounded-lg px-4 py-2">{t(notice)}</p>}

        {view === 'board' && qwork.length > 0 && kind !== 'tasks' && (
          <p className="text-xs text-slate-500">{t("The board shows tasks only. Quotation work moves with the quotation's stage: see it in List or Flow.")}</p>
        )}
        {view === 'board' && (
          <TaskBoard tasks={tasks.filter(t => whose === 'mine' ? t.assigned_to === profile?.id : whose === 'given' ? t.assigned_by === profile?.id : true)}
            meId={profile?.id} fullManager={fullManager} wip={kanban.wip} agingDays={kanban.aging}
            onMove={(t, s) => moveCard(t as Task, s)} onBlock={(t, b, r) => blockCard(t as Task, b, r)}
            canConfirm={canConfirmTask} onConfirm={t => confirmTasks([t as Task])} onSendBack={t => sendBackTasks([t as Task])}
            onDelete={isCeo ? t => handleDeleteTask(t as Task) : undefined}
            teamOf={t => { const g = (t as Task).group_id; return g ? (teams.get(g) ?? []).filter(m => m.task_id !== t.id).map(m => m.full_name ?? '—') : undefined }} />
        )}

        {view === 'day' && isManager && (
          <DayPlan tasks={tasks.filter(byWhose)} people={employees} />
        )}

        {view === 'flow' && isManager && (
          <TaskFlow tasks={[...shownTasks, ...shownWork].filter(byWhose)} />
        )}

        {/* Task list */}
        <div className={`space-y-3 ${view === 'board' || ((view === 'flow' || view === 'day') && isManager) ? 'hidden' : ''}`}>
          {filteredWork.map(w => <QuotationWorkCard key={w.id} w={w} />)}
          {filteredTasks.length === 0 && filteredWork.length === 0 ? (
            <div className="bg-white rounded-xl border border-slate-100 p-10 text-center">
              <p className="text-slate-400 text-sm">{t('No tasks found.')} ({t(activeTab === 'to_confirm' ? 'To confirm' : activeTab.replace('_', ' '))})</p>
            </div>
          ) : listItems.map(({ task, copies }) => (
            <TaskCard
              key={task.id}
              task={task}
              copies={copies}
              onUpdate={handleUpdateTask}
              canEdit={canConfirmTask(task) || (task.assigned_to === profile?.id && !isClosed(task))}
              canConfirm={canConfirmTask(task)}
              onConfirm={confirmTasks}
              onSendBack={sendBackTasks}
              onDelete={isCeo ? t => handleDeleteTask(t, copies) : undefined}
              picking={isCeo && picking}
              picked={copies ? copies.every(c => picked.has(c.id)) : picked.has(task.id)}
              onPick={() => copies ? togglePickMany(copies.map(c => c.id)) : togglePick(task.id)}
              team={task.group_id ? (teams.get(task.group_id) ?? tasks.filter(t => t.group_id === task.group_id).map(t => ({ group_id: t.group_id!, task_id: t.id, title: t.title, due_date: t.due_date, assigned_to: t.assigned_to ?? null, full_name: t.assignee?.full_name ?? null, designation: null, phone: null, status: t.status, blocked: !!t.blocked }))) : undefined}
              meId={profile?.id}
            />
          ))}
        </div>
      </div>
    </div>
  )
}

// Site visit / preparing / follow-up given on a quotation: progress is made on the quotation itself
const Q_STATUS: Record<string, [string, string]> = {
  pending: ['To do', 'bg-slate-100 text-slate-700'], in_progress: ['Doing', 'bg-blue-50 text-blue-700'], review: ['With the CEO', 'bg-violet-50 text-violet-700'],
  completed: ['Done', 'bg-green-50 text-green-700'], cancelled: ['Lost', 'bg-slate-50 text-slate-400'],
}
function QuotationWorkCard({ w }: { w: QuotationWorkItem }) {
  const { t, dfLocale } = useI18n()
  const today = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10)
  const late = !!w.due_date && w.due_date < today && ['pending', 'in_progress'].includes(w.status)
  const [label, cls] = Q_STATUS[w.status] ?? [w.status, 'bg-slate-100']
  return (
    <Link href={w.link} className="block bg-white rounded-xl border border-slate-100 border-l-4 border-l-violet-400 shadow-sm p-4 hover:shadow-md transition">
      <div className="flex items-start gap-3">
        <FileText size={18} className="text-violet-500 mt-0.5 shrink-0" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            <p className="font-semibold text-slate-900 text-sm">{t(w.kindLabel)}{w.title.slice(w.kindLabel.length)}</p>
            <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-violet-50 text-violet-700">{t('Quotation')}</span>
            <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full ${cls}`}>{t(label)}</span>
            {w.priority === 'high' && <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-orange-100 text-orange-700">{t('Hot lead')}</span>}
          </div>
          <p className="text-xs text-slate-500 mt-0.5">{w.description}{w.description ? ' · ' : ''}{t('Stage:')} {t(w.stageLabel)}</p>
          <p className="text-xs text-slate-500 mt-1">
            {t('Given to')} <b className="text-slate-700">{w.assignee?.full_name}</b>
            {w.assigner ? <> · {t('by')} <b className="text-slate-700">{w.assigner.full_name}</b></> : null}
            {w.created_at ? <> · {format(new Date(w.created_at), 'dd MMM', { locale: dfLocale })}</> : null}
            {w.due_date ? <span className={late ? 'text-red-600 font-semibold' : ''}> · {t(w.kind === 'site_visit' ? 'visit' : 'next follow-up')} {format(new Date(w.due_date + 'T00:00:00'), 'dd MMM', { locale: dfLocale })}{late ? ` (${t('overdue')})` : ''}</span> : null}
            {w.waitingNote ? <span className="text-amber-700"> · {t(w.waitingNote)}</span> : null}
          </p>
        </div>
        <ExternalLink size={14} className="text-slate-300 shrink-0 mt-1" aria-label={t('Open the quotation')} />
      </div>
    </Link>
  )
}
