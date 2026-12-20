'use client'

import { useEffect, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import Header from '@/components/staff/Header'
import Link from 'next/link'
import Avatar from '@/components/staff/Avatar'
import { appliedAt, shortNotice } from '@/lib/leave-notice'
import { format } from 'date-fns'
import { dprNeeded, dprReviewer, istToday, addDays } from '@/lib/dpr'
import {
  MapPin, Clock, TrendingUp, AlertCircle, Calendar, Sunrise, Sun, Moon, Camera,
  ListTodo, HardHat, Fingerprint, Palmtree, Timer, Gauge, Users, ArrowRight, PartyPopper, Zap,
} from 'lucide-react'

interface Task {
  id: string
  title: string
  priority: string
  status: string
  due_date: string | null
  projects: { name: string } | null
}

interface AttendanceRecord {
  id: string
  clock_in_time: string
  clock_out_time: string | null
  total_hours: number | null
  attendance_status: string
  session_no?: number | null
  late_minutes?: number | null
  late_excused?: boolean | null
}

// Leave / permission requests the CEO or Sr Admin Manager follows (leave_forward_v1.sql)
interface LeaveRow {
  id: string; employee_id: string; type: string; status: string; from_date: string; to_date: string
  duration?: string | null; half_session?: string | null; perm_from?: string | null; perm_to?: string | null
  sr_by?: string | null; ceo_note?: string | null; sr_note?: string | null; sr_at?: string | null; approved_at?: string | null
  updated_at?: string | null; created_at: string; employee: { full_name: string } | null
}
const t12 = (t?: string | null) => { if (!t) return ''; const [h, m] = t.split(':').map(Number); return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}` }
const leaveWhat = (l: LeaveRow) => {
  const d = format(new Date(l.from_date + 'T00:00:00'), 'dd MMM') + (l.to_date !== l.from_date ? ' – ' + format(new Date(l.to_date + 'T00:00:00'), 'dd MMM') : '')
  if (l.type === 'permission') return `Permission ${d}, ${t12(l.perm_from)}–${t12(l.perm_to)}`
  const kind = { casual: 'Casual leave', sick: 'Sick leave', earned: 'Earned leave', absence: 'Absent' }[l.type] ?? 'Leave'
  return `${kind}${l.duration === 'half' ? ` (half day, ${l.half_session === 'first' ? 'morning' : 'afternoon'})` : ''} ${d}`
}

// Birthdays (birthday_v1.sql): turning is only filled in for the CEO and the person themselves
interface Birthday { employee_id: string; full_name: string; designation: string | null; avatar_url: string | null; birthday: string; days_away: number; turning: number | null }

interface JobCard {
  id: string
  job_card_number: string
  total_manhours: number
  status: string
  projects: { name: string } | null
}

function StatCard({ icon: Icon, label, value, color, href }: {
  icon: React.ElementType; label: string; value: string | number; color: string; href?: string
}) {
  const content = (
    <div className="relative overflow-hidden bg-white rounded-2xl border border-slate-100 p-5 shadow-sm hover:shadow-md hover:-translate-y-0.5 transition-all duration-200 group h-full">
      <div className={`pointer-events-none absolute -top-8 -right-8 w-24 h-24 rounded-full bg-gradient-to-br ${color} opacity-[0.12] group-hover:opacity-20 transition`} />
      <div className="relative flex items-center justify-between mb-3">
        <div className={`w-11 h-11 rounded-xl bg-gradient-to-br ${color} flex items-center justify-center shadow-lg shadow-slate-900/10`}>
          <Icon size={19} className="text-white" strokeWidth={2.2} />
        </div>
        {href && (
          <ArrowRight size={15} className="text-slate-300 group-hover:text-emerald-600 group-hover:translate-x-0.5 transition" />
        )}
      </div>
      <p className="relative staff-title text-2xl font-extrabold text-slate-900 tabular-nums">{value}</p>
      <p className="relative text-xs font-medium text-slate-500 mt-0.5">{label}</p>
    </div>
  )
  return href ? <Link href={href}>{content}</Link> : content
}

function PriorityBadge({ priority }: { priority: string }) {
  const cls: Record<string, string> = {
    high:   'bg-red-100 text-red-700',
    medium: 'bg-amber-100 text-amber-700',
    low:    'bg-green-100 text-green-700',
  }
  return (
    <span className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase tracking-wide ${cls[priority] ?? 'bg-slate-100 text-slate-600'}`}>
      {priority}
    </span>
  )
}

function StatusDot({ status }: { status: string }) {
  const cls: Record<string, string> = {
    pending:     'bg-slate-400',
    in_progress: 'bg-amber-500',
    completed:   'bg-green-500',
    review:      'bg-blue-500',
    cancelled:   'bg-red-400',
  }
  return <span className={`inline-block w-2 h-2 rounded-full ${cls[status] ?? 'bg-slate-300'}`} />
}

export default function EmployeeDashboard() {
  const supabase = createClient()
  const [userId,      setUserId]      = useState<string | null>(null)
  const [profile,     setProfile]     = useState<{ full_name: string; designation?: string | null; avatar_url?: string | null; intern?: boolean } | null>(null)
  // CEO, admin manager, Sr / Jr Admin Manager: everyone's face with today's status
  const [team,        setTeam]        = useState<{ id: string; full_name: string; designation: string | null; avatar_url: string | null; state: 'in' | 'done' | 'leave' | 'perm' | 'out' }[]>([])
  const [tasks,       setTasks]       = useState<Task[]>([])
  const [attendance,  setAttendance]  = useState<AttendanceRecord | null>(null)
  const [todayHours,  setTodayHours]  = useState(0)
  const [lateToday,   setLateToday]   = useState(0)
  const [isCeo,       setIsCeo]       = useState(false)   // the CEO does not clock in
  const [isMgr,       setIsMgr]       = useState(false)
  const [saOpen,      setSaOpen]      = useState(0)       // CEO: Super Admin changes not yet reviewed
  const [isSuper,     setIsSuper]     = useState(false)
  const [jobCards,    setJobCards]    = useState<JobCard[]>([])
  const [monthHours,  setMonthHours]  = useState(0)
  const [leaveRole,   setLeaveRole]   = useState<'ceo' | 'sr' | null>(null)
  const [leaveRows,   setLeaveRows]   = useState<LeaveRow[]>([])
  const [loading,     setLoading]     = useState(true)
  const [birthdays,   setBirthdays]   = useState<Birthday[]>([])
  const [noDob,       setNoDob]       = useState(false)   // ask me to add my date of birth
  const [dprDue,      setDprDue]      = useState<'today' | 'yesterday' | null>(null)   // my daily report not sent (dpr_v1.sql)
  const [dprToReview, setDprToReview] = useState(0)
  const [roleDue,     setRoleDue]     = useState<{ open: number; overdue: number; review: number } | null>(null)   // role checklist (role_work_v1.sql)

  const today = format(new Date(), 'yyyy-MM-dd')

  useEffect(() => {
    const load = async () => {
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) return
      setUserId(user.id)

      const [
        { data: prof },
        { data: todayTasks },
        { data: todayAtt },
        { data: cards },
        { data: attMonth },
      ] = await Promise.all([
        supabase.from('profiles').select('*').eq('id', user.id).single(),
        supabase.from('tasks').select('id,title,priority,status,due_date,projects(name)')
          .eq('assigned_to', user.id).neq('status', 'completed').neq('status', 'cancelled')
          .order('due_date', { ascending: true }).limit(5),
        supabase.from('attendance').select('*').eq('employee_id', user.id).eq('date', today).order('clock_in_time'),
        supabase.from('job_cards').select('id,job_card_number,total_manhours,status,projects(name)')
          .eq('employee_id', user.id).eq('status', 'active').limit(3),
        supabase.from('attendance').select('total_hours')
          .eq('employee_id', user.id)
          .gte('date', format(new Date(), 'yyyy-MM-01')),
      ])

      if (prof) {
        // Daily report: remind me after 5 PM (or the next morning, while yesterday can still be sent); reviewers see how many wait
        const td = istToday(), yd = addDays(td, -1)
        if (dprNeeded(prof)) {
          Promise.all([
            supabase.from('daily_reports').select('report_date').eq('employee_id', user.id).in('report_date', [td, yd]),
            supabase.from('business_settings').select('data').eq('key', 'dpr').maybeSingle(),
          ]).then(([{ data, error }, { data: cfg }]) => {
            if (error) return
            const sent = new Set((data ?? []).map((r: { report_date: string }) => r.report_date))
            const start = (cfg?.data as { start_date?: string } | null)?.start_date ?? td
            const h = new Date(Date.now() + 330 * 60000).getUTCHours()
            setDprDue(!sent.has(td) && h >= 17 ? 'today'
              : !sent.has(yd) && yd >= start && new Date(yd + 'T00:00:00').getDay() !== 0 ? 'yesterday' : null)
          })
        }
        if (dprReviewer(prof)) {
          supabase.from('daily_reports').select('id', { count: 'exact', head: true }).is('review_status', null).neq('employee_id', user.id).gte('report_date', addDays(td, -2))
            .then(({ count, error }) => { if (!error) setDprToReview(count ?? 0) })
        }
        // Role checklist: daily items still open (after 5 PM), weekly / monthly items overdue, and entries waiting for my review
        Promise.all([supabase.rpc('my_role_work'), supabase.rpc('role_review_queue')]).then(([{ data: m, error }, { data: q }]) => {
          if (error) return
          const mm = m as { work_role: string | null; checks?: { frequency: string; due_date: string; entry: unknown }[] } | null
          const checks = mm?.work_role ? mm.checks ?? [] : []
          const h = new Date(Date.now() + 330 * 60000).getUTCHours()
          const sunday = new Date(td + 'T00:00:00').getDay() === 0
          const open = !sunday && h >= 17 ? checks.filter(c => c.frequency === 'daily' && !c.entry).length : 0
          const overdue = checks.filter(c => c.frequency !== 'daily' && !c.entry && c.due_date <= td).length
          const review = ((q as unknown[] | null) ?? []).length
          if (open || overdue || review) setRoleDue({ open, overdue, review })
        })
        // Birthdays: send today's alerts (each goes once), then list them. CEO looks 30 days ahead, staff 7.
        const ceo = (prof as { role?: string }).role === 'admin'
        supabase.rpc('birthday_alerts').then(() => {}, () => {})
        supabase.rpc('upcoming_birthdays', { p_days: ceo ? 30 : 7 }).then(({ data, error }) => { if (!error) setBirthdays((data as Birthday[] | null) ?? []) })
        supabase.from('staff_birthdays').select('employee_id').eq('employee_id', user.id).maybeSingle()
          .then(({ data, error }) => setNoDob(!error && !data))
      }
      if (prof)        { setProfile(prof as unknown as { full_name: string }); setIsCeo((prof as { role?: string }).role === 'admin')
        const mgr = ['admin', 'task_manager'].includes((prof as { role?: string }).role ?? '')
        setIsMgr(mgr)
        if (mgr) supabase.rpc('run_scheduled_alerts').then(() => {}, () => {})   // due alerts (no-op if sent recently)
        if (mgr) fetch('/api/website-chat?sweep=1').catch(() => {})   // website chat transcripts that are due (website_chat_v1.sql)
        const p = prof as { role?: string; allocation_level?: string | null; super_admin?: boolean }
        setIsSuper(p.role === 'admin' && !!p.super_admin)
        if (p.role === 'admin' && !p.super_admin) {
          supabase.from('super_admin_changes').select('id', { count: 'exact', head: true }).is('reviewed_at', null)
            .then(({ count, error }) => { if (!error) setSaOpen(count ?? 0) })
        }
        const lr = p.role === 'admin' ? 'ceo' as const : (p.role === 'task_manager' || (p.role === 'employee' && p.allocation_level === 'senior')) ? 'sr' as const : null
        setLeaveRole(lr)
        if (lr) {
          const since = format(new Date(Date.now() - 30 * 86400000), 'yyyy-MM-dd')
          supabase.from('leaves').select('id,employee_id,type,status,from_date,to_date,duration,half_session,perm_from,perm_to,sr_by,sr_at,sr_note,ceo_note,approved_at,updated_at,created_at,employee:employee_id(full_name)')
            .neq('employee_id', user.id).neq('type', 'absence').gte('to_date', since).order('created_at', { ascending: false }).limit(200)
            .then(({ data }) => setLeaveRows((data as unknown as LeaveRow[] | null) ?? []))
        }
        if (mgr || (p.role === 'employee' && p.allocation_level)) {
          const [{ data: people }, { data: att }, { data: lv }] = await Promise.all([
            supabase.from('profiles').select('*').eq('status', 'active').neq('role', 'admin').order('full_name'),
            supabase.from('attendance').select('employee_id, clock_out_time').eq('date', today),
            supabase.rpc('team_leave_on', { p_date: today }),
          ])
          const rows = (att as { employee_id: string; clock_out_time: string | null }[] | null) ?? []
          const lvs = (lv as { employee_id: string; type: string }[] | null) ?? []
          const onLeave = new Set(lvs.filter(l => l.type !== 'permission').map(l => l.employee_id))
          const onPerm = new Set(lvs.filter(l => l.type === 'permission').map(l => l.employee_id))
          setTeam(((people as { id: string; full_name: string; designation: string | null; avatar_url: string | null }[] | null) ?? []).map(x => {
            const mine = rows.filter(r => r.employee_id === x.id)
            const state = mine.some(r => !r.clock_out_time) ? 'in' as const : mine.length ? 'done' as const : onLeave.has(x.id) ? 'leave' as const : onPerm.has(x.id) ? 'perm' as const : 'out' as const
            return { id: x.id, full_name: x.full_name, designation: x.designation, avatar_url: x.avatar_url, state }
          }))
        }
      }
      if (todayTasks)  setTasks(todayTasks as unknown as Task[])
      if (todayAtt) {
        // Site / O&M staff can have several sessions a day: show the open one, else the last one
        const rs = todayAtt as unknown as AttendanceRecord[]
        setAttendance(rs.find(r => r.clock_in_time && !r.clock_out_time) ?? rs[rs.length - 1] ?? null)
        setTodayHours(rs.reduce((t, r) => t + Number(r.total_hours ?? 0), 0))
        const first = rs.find(r => (r.session_no ?? 1) === 1)
        setLateToday(first && !first.late_excused ? Number(first.late_minutes ?? 0) : 0)
      }
      if (cards)       setJobCards(cards as unknown as JobCard[])
      if (attMonth) {
        const total = (attMonth as { total_hours: number | null }[])
          .reduce((s, r) => s + (r.total_hours ?? 0), 0)
        setMonthHours(Math.round(total * 10) / 10)
      }

      setLoading(false)
    }
    load()
  }, [])

  const isClockedIn   = !!attendance?.clock_in_time && !attendance?.clock_out_time
  const pendingTasks  = tasks.filter(t => t.status === 'pending').length
  const inProgressTasks = tasks.filter(t => t.status === 'in_progress').length

  const hour = new Date().getHours()
  const greeting = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening'
  const GreetIcon = hour < 12 ? Sunrise : hour < 17 ? Sun : Moon

  if (loading) {
    return (
      <div className="flex items-center justify-center h-screen">
        <div className="flex flex-col items-center gap-3"><div className="w-10 h-10 rounded-full border-[3px] border-emerald-200 border-t-emerald-500 animate-spin" /><p className="text-xs text-slate-400">Getting your day ready…</p></div>
      </div>
    )
  }

  return (
    <div className="flex flex-col min-h-screen bg-slate-50">
      <Header
        title="Dashboard"
        subtitle={format(new Date(), 'EEEE, dd MMMM yyyy')}
      />

      <div className="flex-1 p-4 sm:p-6 space-y-6 max-w-6xl mx-auto w-full">

        {/* Welcome, with my photo */}
        <div className="relative overflow-hidden rounded-3xl p-5 sm:p-6 text-white shadow-xl shadow-emerald-900/15 bg-gradient-to-br from-emerald-600 via-teal-600 to-sky-700">
          {/* sun and light */}
          <div className="pointer-events-none absolute -top-16 -right-10 w-56 h-56 rounded-full bg-gradient-to-br from-amber-200 to-yellow-400 opacity-30 blur-2xl" />
          <svg className="pointer-events-none absolute -top-10 right-4 sm:right-10 w-44 h-44 text-amber-200/40 animate-spinSlow" viewBox="0 0 100 100" aria-hidden="true">
            {Array.from({ length: 12 }).map((_, i) => <line key={i} x1="50" y1="6" x2="50" y2="20" stroke="currentColor" strokeWidth="3" strokeLinecap="round" transform={`rotate(${i * 30} 50 50)`} />)}
            <circle cx="50" cy="50" r="18" fill="currentColor" />
          </svg>
          <div className="pointer-events-none absolute -bottom-20 -left-10 w-64 h-64 rounded-full bg-white/10 blur-2xl" />
          <div className="pointer-events-none absolute inset-0 opacity-[0.07]" style={{ backgroundImage: 'linear-gradient(115deg, transparent 0 46%, #fff 46% 48%, transparent 48% 100%)', backgroundSize: '28px 28px' }} />

          <div className="relative flex items-center gap-4">
            <Link href="/staff/profile" title={profile?.avatar_url ? 'My profile' : 'Add your photo'} className="shrink-0">
              <Avatar name={profile?.full_name} url={profile?.avatar_url} size={76} square className="border-4 border-white/80 shadow-xl" />
            </Link>
            <div className="min-w-0">
              <p className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-emerald-50/90 bg-white/15 rounded-full px-2.5 py-0.5">
                <GreetIcon size={12} /> {greeting}, {profile?.full_name?.split(' ')[0] ?? 'there'} 👋
              </p>
              <p className="staff-title text-xl sm:text-2xl font-extrabold truncate mt-1">{profile?.full_name}</p>
              <p className="text-sm text-white/85 truncate">{isSuper ? 'Super Admin' : isCeo ? 'CEO' : (profile?.designation || 'Greenergy team') + (profile?.intern ? ' · Intern' : '')}</p>
              <div className="flex flex-wrap items-center gap-2 mt-2.5">
                {!isCeo && (
                  <span className={`inline-flex items-center gap-1.5 text-[11px] font-semibold rounded-full px-2.5 py-1 ${isClockedIn ? 'bg-white text-emerald-700' : 'bg-amber-300 text-amber-950'}`}>
                    <span className={`w-1.5 h-1.5 rounded-full ${isClockedIn ? 'bg-emerald-500 animate-pulse' : 'bg-amber-700'}`} />
                    {isClockedIn ? 'Clocked in' : attendance?.clock_out_time ? 'Day done' : 'Not clocked in'}
                  </span>)}
                <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold rounded-full px-2.5 py-1 bg-white/15">
                  <ListTodo size={12} /> {pendingTasks + inProgressTasks} open task{pendingTasks + inProgressTasks === 1 ? '' : 's'}
                </span>
                {!profile?.avatar_url && (
                  <Link href="/staff/profile" className="inline-flex items-center gap-1.5 text-[11px] font-semibold bg-white/20 hover:bg-white/30 rounded-full px-2.5 py-1"><Camera size={12} /> Add your photo</Link>
                )}
              </div>
            </div>
          </div>
        </div>

        <BirthdayPanel rows={birthdays} meId={userId} isCeo={isCeo} noDob={noDob} />

        {dprDue && (
          <Link href={dprDue === 'yesterday' ? `/staff/daily-report?date=${addDays(istToday(), -1)}` : '/staff/daily-report'}
            className="block rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900 hover:bg-amber-100">
            📝 <b>{dprDue === 'today' ? "Send today's daily report" : "Yesterday's daily report was not sent"}</b>{dprDue === 'today' ? ' (due by 8:00 PM)' : '. You can still send it today'} → Daily Report
          </Link>)}
        {roleDue && (roleDue.open > 0 || roleDue.overdue > 0) && (
          <Link href="/staff/role-work" className="block rounded-xl border border-orange-200 bg-orange-50 p-4 text-sm text-orange-900 hover:bg-orange-100">
            ✅ <b>Role checklist:</b>{roleDue.open > 0 && ` ${roleDue.open} item${roleDue.open > 1 ? 's' : ''} for today not filled (due by 8:00 PM)`}{roleDue.open > 0 && roleDue.overdue > 0 && ' ·'}{roleDue.overdue > 0 && ` ${roleDue.overdue} weekly / monthly item${roleDue.overdue > 1 ? 's' : ''} due or overdue`} → Role Checklist
          </Link>
        )}
        {roleDue && roleDue.review > 0 && (
          <Link href="/staff/role-work?tab=review" className="block rounded-xl border border-blue-200 bg-blue-50 p-4 text-sm text-blue-900 hover:bg-blue-100">
            🔎 <b>{roleDue.review} checklist item{roleDue.review > 1 ? 's' : ''}</b> waiting for your review → Role Checklist
          </Link>
        )}
        {dprToReview > 0 && (
          <Link href="/staff/daily-report?tab=team" className="block rounded-xl border border-blue-200 bg-blue-50 p-4 text-sm text-blue-900 hover:bg-blue-100">
            📋 <b>{dprToReview} daily report{dprToReview > 1 ? 's' : ''}</b> waiting for your review → Daily Report
          </Link>)}

        {saOpen > 0 && (
          <Link href="/staff/admin/super-activity" className="block rounded-xl border border-indigo-200 bg-indigo-50 p-4 text-sm text-indigo-900 hover:bg-indigo-100">
            🛡️ <b>{saOpen} change{saOpen > 1 ? 's' : ''} by the Super Admin</b> to review → Super Admin activity
          </Link>
        )}

        {leaveRole && <LeaveTracker role={leaveRole} rows={leaveRows} today={today} />}

        {/* Team today (CEO, admin manager, Sr / Jr Admin Manager) */}
        {team.length > 0 && (
          <div className="bg-white rounded-xl border border-slate-100 shadow-sm p-5">
            <div className="flex items-center justify-between mb-4">
              <h3 className="font-semibold text-slate-900 text-sm">
                Team today · {team.filter(t => t.state === 'in').length} working now
              </h3>
              <Link href="/staff/attendance" className="text-xs text-green-600 hover:text-green-700">Attendance →</Link>
            </div>
            <div className="grid grid-cols-3 sm:grid-cols-5 lg:grid-cols-8 gap-4">
              {team.map(t => {
                const dot = { in: 'bg-green-500', done: 'bg-slate-400', leave: 'bg-blue-500', perm: 'bg-violet-500', out: 'bg-amber-400' }[t.state]
                const label = { in: 'Working', done: 'Clocked out', leave: 'On leave', perm: 'Permission', out: 'Not in yet' }[t.state]
                return (
                  <div key={t.id} className="flex flex-col items-center text-center" title={`${t.full_name} · ${label}`}>
                    <div className="relative">
                      <Avatar name={t.full_name} url={t.avatar_url} size={56} className={t.state === 'out' || t.state === 'leave' ? 'opacity-60' : ''} />
                      <span className={`absolute bottom-0 right-0 w-3.5 h-3.5 rounded-full border-2 border-white ${dot}`} />
                    </div>
                    <p className="mt-1.5 text-xs font-medium text-slate-800 leading-tight line-clamp-2">{t.full_name}</p>
                    <p className="text-[10px] text-slate-400">{label}</p>
                  </div>
                )
              })}
            </div>
          </div>
        )}

        {/* Attendance status banner (staff only) */}
        {!isCeo && (
        <div className={`rounded-xl p-4 flex items-center justify-between ${isClockedIn ? 'bg-green-50 border border-green-200' : 'bg-amber-50 border border-amber-200'}`}>
          <div className="flex items-center gap-3">
            <span className={`grid place-items-center w-10 h-10 rounded-xl text-white shadow-md bg-gradient-to-br ${isClockedIn ? 'from-emerald-400 to-teal-600 shadow-emerald-500/30' : 'from-amber-400 to-orange-500 shadow-amber-500/30'}`}><MapPin size={18} /></span>
            <div>
              <p className={`text-sm font-semibold ${isClockedIn ? 'text-green-800' : 'text-amber-800'}`}>
                {isClockedIn
                  ? `Clocked in at ${format(new Date(attendance!.clock_in_time), 'hh:mm a')}`
                  : attendance?.clock_out_time
                    ? `Clocked out — ${todayHours.toFixed(1)} hrs worked today`
                    : 'Not clocked in today'}
              </p>
              <p className={`text-xs ${isClockedIn ? 'text-green-600' : 'text-amber-600'}`}>
                {lateToday > 0 ? `Late today by ${lateToday} min` : isClockedIn ? 'Your attendance is being tracked' : 'Remember to clock in when you reach the office or site'}
              </p>
            </div>
          </div>
          <Link
            href="/staff/attendance"
            className={`px-4 py-2 rounded-lg text-xs font-semibold transition ${isClockedIn ? 'bg-green-600 text-white hover:bg-green-700' : 'bg-amber-500 text-white hover:bg-amber-600'}`}
          >
            {isClockedIn ? 'Clock Out' : 'Clock In'}
          </Link>
        </div>
        )}

        {/* Stat cards */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <StatCard icon={AlertCircle}  label="Pending Tasks"   value={pendingTasks}     color="from-amber-400 to-orange-500" href="/staff/tasks" />
          <StatCard icon={TrendingUp}   label="In Progress"     value={inProgressTasks}  color="from-sky-400 to-blue-600" href="/staff/tasks" />
          <StatCard icon={Clock}        label="Hours This Month" value={`${monthHours}h`} color="from-emerald-400 to-teal-600" />
          <StatCard icon={HardHat}      label="Active Job Cards" value={jobCards.length}  color="from-violet-400 to-purple-600" href="/staff/job-cards" />
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Today's Tasks */}
          <div className="bg-white rounded-xl border border-slate-100 shadow-sm">
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
              <h3 className="font-semibold text-slate-900 text-sm flex items-center gap-2">
                <span className="grid place-items-center w-8 h-8 rounded-lg bg-gradient-to-br from-sky-400 to-blue-600 text-white shadow-md shadow-sky-500/30"><ListTodo size={15} /></span> My Active Tasks
              </h3>
              <Link href="/staff/tasks" className="text-xs text-green-600 hover:text-green-700">View all →</Link>
            </div>
            <div className="divide-y divide-slate-50">
              {tasks.length === 0 ? (
                <div className="p-6 text-center text-slate-400 text-sm">
                  <PartyPopper size={26} className="mx-auto mb-2 text-amber-400" />No pending tasks! You&apos;re all caught up.
                </div>
              ) : tasks.map(task => (
                <div key={task.id} className="px-5 py-3.5 hover:bg-slate-50 transition">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-start gap-2 min-w-0">
                      <StatusDot status={task.status} />
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-slate-800 truncate">{task.title}</p>
                        {task.projects && (
                          <p className="text-xs text-slate-400 truncate">{task.projects.name}</p>
                        )}
                      </div>
                    </div>
                    <PriorityBadge priority={task.priority} />
                  </div>
                  {task.due_date && (
                    <p className="text-xs text-slate-400 mt-1 ml-4 flex items-center gap-1">
                      <Calendar size={10} /> Due {format(new Date(task.due_date), 'dd MMM')}
                    </p>
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* Active Job Cards */}
          <div className="bg-white rounded-xl border border-slate-100 shadow-sm">
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
              <h3 className="font-semibold text-slate-900 text-sm flex items-center gap-2">
                <span className="grid place-items-center w-8 h-8 rounded-lg bg-gradient-to-br from-orange-400 to-red-500 text-white shadow-md shadow-orange-500/30"><HardHat size={15} /></span> Active Job Cards
              </h3>
              <Link href="/staff/job-cards" className="text-xs text-green-600 hover:text-green-700">View all →</Link>
            </div>
            <div className="divide-y divide-slate-50">
              {jobCards.length === 0 ? (
                <div className="p-6 text-center text-slate-400 text-sm">
                  No active job cards. You will be assigned to projects by your manager.
                </div>
              ) : jobCards.map(jc => (
                <div key={jc.id} className="px-5 py-4 hover:bg-slate-50 transition">
                  <p className="text-sm font-semibold text-slate-800">{jc.projects?.name ?? 'Unknown Project'}</p>
                  <p className="text-xs text-slate-400 mt-0.5">{jc.job_card_number}</p>
                  <div className="flex items-center gap-4 mt-2">
                    <span className="text-xs text-slate-600 flex items-center gap-1">
                      <Clock size={10} /> {jc.total_manhours.toFixed(1)} hrs logged
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Quick Actions */}
        <div className="bg-white rounded-xl border border-slate-100 shadow-sm p-5">
          <h3 className="font-semibold text-slate-900 text-sm mb-4 flex items-center gap-2"><span className="grid place-items-center w-8 h-8 rounded-lg bg-gradient-to-br from-amber-400 to-orange-500 text-white shadow-md shadow-amber-500/30"><Zap size={15} /></span> Quick Actions</h3>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {[
              isCeo
                ? { label: 'Team Attendance', href: '/staff/attendance', icon: Users, color: 'from-teal-400 to-cyan-600' }
                : { label: 'Clock In / Out', href: '/staff/attendance', icon: Fingerprint, color: 'from-emerald-400 to-teal-600' },
              ...(isMgr ? [{ label: 'Control room', href: '/staff/control', icon: Gauge, color: 'from-rose-400 to-pink-600' },
                { label: 'Sales insights', href: '/staff/insights', icon: TrendingUp, color: 'from-green-400 to-emerald-600' }] : []),
              { label: 'View Tasks',     href: '/staff/tasks',       icon: ListTodo, color: 'from-sky-400 to-blue-600' },
              { label: 'Job Cards',      href: '/staff/job-cards',   icon: HardHat, color: 'from-orange-400 to-red-500' },
              ...(isCeo
                ? [{ label: 'Leave approvals', href: '/staff/leave', icon: Palmtree, color: 'from-pink-400 to-rose-500' }]
                : [{ label: 'Apply Leave',    href: '/staff/leave',       icon: Palmtree, color: 'from-pink-400 to-rose-500' },
                   { label: 'Permission (hours)', href: '/staff/leave?apply=permission', icon: Timer, color: 'from-violet-400 to-purple-600' }]),
            ].map(action => {
              const AIcon = action.icon
              return (
              <Link
                key={action.href}
                href={action.href}
                className="group flex flex-col items-center justify-center gap-2.5 p-4 rounded-2xl border border-slate-100 bg-gradient-to-b from-white to-slate-50/80 hover:shadow-md hover:-translate-y-0.5 hover:border-slate-200 transition-all duration-200 text-center"
              >
                <span className={`grid place-items-center w-12 h-12 rounded-2xl bg-gradient-to-br ${action.color} text-white shadow-lg shadow-slate-900/10 group-hover:scale-110 group-hover:rotate-3 transition-transform duration-200`}>
                  <AIcon size={21} strokeWidth={2.2} />
                </span>
                <span className="text-xs font-semibold text-slate-700">{action.label}</span>
              </Link>
            )})}
          </div>
        </div>

      </div>
    </div>
  )
}

// CEO / Sr Admin Manager: leave and permission requests at a glance, with the CEO's latest decisions
function LeaveTracker({ role, rows, today }: { role: 'ceo' | 'sr'; rows: LeaveRow[]; today: string }) {
  // CEO: forwarded ones first, then those still with the Sr Admin Manager (a permission can be approved straight away)
  const mine = role === 'ceo'
    ? rows.filter(l => l.status === 'sr_approved').concat(rows.filter(l => l.status === 'pending'))
    : rows.filter(l => l.status === 'pending')
  const other = rows.filter(l => l.status === (role === 'ceo' ? 'pending' : 'sr_approved'))
  const weekAgo = Date.now() - 7 * 86400000
  const decided = rows.filter(l => ['approved', 'rejected'].includes(l.status) && new Date(l.updated_at ?? l.approved_at ?? l.created_at).getTime() >= weekAgo)
    .sort((a, b) => (b.updated_at ?? '').localeCompare(a.updated_at ?? '')).slice(0, 6)
  const todayOff = rows.filter(l => l.status === 'approved' && l.from_date <= today && l.to_date >= today)
  if (!mine.length && !other.length && !decided.length && !todayOff.length) return null
  const chip = (l: LeaveRow) => l.status === 'approved' ? ['Approved', 'bg-green-100 text-green-700'] : l.status === 'rejected'
    ? [!l.ceo_note && l.sr_at ? 'Rejected by Sr' : 'Rejected by CEO', 'bg-red-100 text-red-700'] : l.status === 'sr_approved' ? ['With the CEO', 'bg-blue-100 text-blue-800'] : ['With the Sr Admin Manager', 'bg-amber-100 text-amber-800']
  return (
    <div className="bg-white rounded-xl border border-slate-100 shadow-sm p-5 space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="font-semibold text-slate-900 text-sm">Leave &amp; permission requests</h3>
        <Link href="/staff/leave" className="text-xs text-green-600 hover:text-green-700">Open Leave →</Link>
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-center">
        {([
          [role === 'ceo' ? 'For your approval' : 'To check & forward', mine.length, mine.length ? 'text-amber-600' : 'text-slate-400'],
          [role === 'ceo' ? 'Still with the Sr Admin Mgr' : 'Forwarded, with the CEO', other.length, 'text-blue-600'],
          ['Decided this week', decided.length, 'text-slate-700'],
          ['Off / permission today', todayOff.length, 'text-violet-600'],
        ] as const).map(([label, n, cls]) => (
          <Link key={label} href="/staff/leave" className="rounded-lg bg-slate-50 hover:bg-slate-100 px-2 py-3">
            <p className={`text-2xl font-bold tabular-nums ${cls}`}>{n}</p><p className="text-[11px] text-slate-500 mt-0.5">{label}</p>
          </Link>))}
      </div>
      {mine.length > 0 && (
        <div>
          <p className="text-xs font-semibold text-amber-700 mb-1.5">{role === 'ceo' ? 'Waiting for your approval' : 'Waiting for you to forward to the CEO'}</p>
          <ul className="space-y-1">{mine.slice(0, 5).map(l => (
            <li key={l.id} className="text-sm text-slate-700"><b>{l.employee?.full_name}</b> · {leaveWhat(l)}{role === 'ceo' && l.status === 'pending' && <span className="text-xs text-slate-400"> (not forwarded yet)</span>}
              <span className="block text-xs text-slate-500">🕒 Applied {appliedAt(l.created_at)}{shortNotice(l) && <span className="ml-1.5 text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-red-100 text-red-700">⚡ Short notice: {shortNotice(l)}</span>}</span></li>))}</ul>
        </div>
      )}
      {decided.length > 0 && (
        <div>
          <p className="text-xs font-semibold text-slate-500 mb-1.5">Latest decisions</p>
          <ul className="space-y-1.5">{decided.map(l => { const [c, cls] = chip(l); return (
            <li key={l.id} className="text-sm text-slate-700 flex flex-wrap items-center gap-x-2">
              <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full ${cls}`}>{c}</span>
              <span><b>{l.employee?.full_name}</b> · {leaveWhat(l)}</span>
              {(l.ceo_note || (l.status === 'rejected' && l.sr_note)) && <span className="text-xs text-slate-500">— “{l.ceo_note || l.sr_note}”</span>}
            </li>) })}</ul>
        </div>
      )}
      {todayOff.length > 0 && (
        <p className="text-xs text-slate-600"><b>Today:</b> {todayOff.map(l => `${l.employee?.full_name} (${l.type === 'permission' ? `permission ${t12(l.perm_from)}–${t12(l.perm_to)}` : l.duration === 'half' ? 'half day' : 'leave'})`).join(', ')}</p>
      )}
    </div>
  )
}

// Birthdays today (everyone), coming up (CEO: 30 days with age, staff: 7 days), and my own
function BirthdayPanel({ rows, meId, isCeo, noDob }: { rows: Birthday[]; meId: string | null; isCeo: boolean; noDob: boolean }) {
  const mine = rows.find(r => r.employee_id === meId && r.days_away === 0)
  const today = rows.filter(r => r.days_away === 0 && r.employee_id !== meId)
  const soon = rows.filter(r => r.days_away > 0)
  const first = (n: string) => n.split(' ')[0]
  if (!mine && !today.length && !soon.length && !noDob) return null
  const when = (r: Birthday) => r.days_away === 1 ? 'Tomorrow' : `${format(new Date(r.birthday + 'T00:00:00'), 'EEE dd MMM')} · in ${r.days_away} days`
  return (
    <div className="space-y-3">
      {mine && (
        <div className="rounded-2xl p-5 bg-gradient-to-r from-pink-500 to-amber-400 text-white shadow-sm">
          <p className="text-xl font-bold">🎉 Happy birthday, {first(mine.full_name)}! 🎂</p>
          <p className="text-sm text-white/90 mt-1">Wishing you a wonderful year ahead, from all of us at Greenergy.</p>
        </div>
      )}
      {today.length > 0 && (
        <div className="rounded-xl border border-pink-200 bg-pink-50 p-4">
          <p className="text-sm font-semibold text-pink-900 mb-3">🎂 Birthday today. Wish them!</p>
          <div className="flex flex-wrap gap-4">
            {today.map(r => (
              <div key={r.employee_id} className="flex items-center gap-3">
                <Avatar name={r.full_name} url={r.avatar_url} size={48} />
                <div>
                  <p className="text-sm font-semibold text-slate-900">{r.full_name}</p>
                  <p className="text-xs text-slate-500">{r.designation ?? 'Greenergy team'}{isCeo && r.turning ? ` · turns ${r.turning}` : ''}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
      {soon.length > 0 && (
        <div className="bg-white rounded-xl border border-slate-100 shadow-sm p-4">
          <p className="text-sm font-semibold text-slate-900 mb-2">🎈 Coming up {isCeo ? '(next 30 days)' : 'this week'}</p>
          <ul className="divide-y divide-slate-50">
            {soon.map(r => (
              <li key={r.employee_id} className="py-2 flex items-center gap-3">
                <Avatar name={r.full_name} url={r.avatar_url} size={32} />
                <span className="text-sm text-slate-800 min-w-0 flex-1 truncate">
                  <b>{r.full_name}</b>{r.designation ? <span className="text-slate-500"> · {r.designation}</span> : null}
                  {isCeo && r.turning ? <span className="text-slate-500"> · turns {r.turning}</span> : null}
                </span>
                <span className={`text-xs font-semibold whitespace-nowrap ${r.days_away <= 3 ? 'text-pink-700' : 'text-slate-500'}`}>{when(r)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {noDob && !isCeo && (
        <Link href="/staff/profile" className="block text-xs text-slate-500 hover:text-green-700">🎂 Add your date of birth in My Profile so the team can wish you →</Link>
      )}
    </div>
  )
}
