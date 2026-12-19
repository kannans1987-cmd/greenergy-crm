'use client'

// Weekly / monthly attendance report with early clock-in and late clock-out flags and the welfare amount
// for those days (supabase/attendance_welfare_v1.sql). Team viewers see everyone; other staff see themselves.
// Only the CEO sanctions amounts and edits the welfare rules.
import { useCallback, useEffect, useMemo, useState } from 'react'
import AddAttendance from '@/components/staff/AddAttendance'
import { createClient } from '@/lib/supabase/client'
import { CalendarRange, ChevronLeft, ChevronRight, Download, Settings2, UsersRound, Sunrise, Moon, AlarmClock, IndianRupee } from 'lucide-react'

interface Day {
  employee_id: string; full_name: string; designation: string | null; attendance_mode: string; day: string
  first_in: string | null; last_out: string | null; open_session: boolean; sessions: number; worked_minutes: number
  late_minutes: number; late_excused: boolean; early_in: boolean; late_out: boolean; week_off: boolean
  leave_type: string | null; leave_half: boolean; eligible: number
  welfare_parts: string | null; field_staff: boolean; half_day?: boolean; manual?: boolean
  sanction_status: 'sanctioned' | 'rejected' | null; sanction_amount: number | null; sanction_note: string | null
}
// Meal welfare (attendance_welfare_v2.sql)
interface Rules {
  enabled: boolean; field_only: boolean
  breakfast_before: string; breakfast_amount: number; lunch_amount: number
  daily_in_by: string; daily_out_from: string; daily_amount: number; half_amount: number; half_dinner_amount: number
  dinner_after: string; dinner_amount: number; weekoff_amount: number; staff?: string[] | null
}
const DEFAULT_RULES: Rules = { enabled: true, field_only: true, breakfast_before: '07:30', breakfast_amount: 50, lunch_amount: 100,
  daily_in_by: '11:30', daily_out_from: '18:00', daily_amount: 47, half_amount: 23.5, half_dinner_amount: 23.5, dinner_after: '19:00', dinner_amount: 50, weekoff_amount: 0 }
const TIMES = ['breakfast_before', 'daily_in_by', 'daily_out_from', 'dinner_after'] as const
const AMOUNTS = ['breakfast_amount', 'lunch_amount', 'daily_amount', 'half_amount', 'half_dinner_amount', 'dinner_amount', 'weekoff_amount'] as const

const istToday = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10)
const addDays = (d: string, n: number) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10) }
const dow = (d: string) => new Date(d + 'T00:00:00Z').getUTCDay()
const weekStart = (d: string) => addDays(d, -((dow(d) + 6) % 7))   // Monday
const monthEnd = (m: string) => addDays(addDays(m + '-01', 32).slice(0, 7) + '-01', -1)
const tm = (iso: string | null) => iso ? new Date(iso).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' }).replace(' ', '') : ''
const hrs = (m: number) => `${Math.floor(m / 60)}h ${String(Math.round(m % 60)).padStart(2, '0')}m`
const t12 = (t: string) => { const [h, m] = t.split(':').map(Number); return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}` }
const dLabel = (d: string, opt: Intl.DateTimeFormatOptions) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-IN', { timeZone: 'UTC', ...opt })
const rupee = (n: number) => '₹' + Number(n).toLocaleString('en-IN', { minimumFractionDigits: Number(n) % 1 ? 2 : 0, maximumFractionDigits: 2 })
const LEAVE: Record<string, string> = { casual: 'CL', sick: 'SL', earned: 'EL', absence: 'Absent' }
const needsDb = (m: string) => /attendance_days|welfare|schema cache|does not exist/i.test(m) ? 'The database needs the attendance report update first (supabase/attendance_welfare_v1.sql).' : m

type Kind = 'present' | 'leave' | 'off' | 'absent' | 'today' | 'none'
const kind = (d: Day, today: string): Kind =>
  d.first_in ? 'present' : d.leave_type ? 'leave' : d.week_off ? 'off' : d.day >= today ? 'today' : 'absent'
const paid = (d: Day) => d.sanction_status === 'sanctioned' ? Number(d.sanction_amount ?? 0) : 0
const pending = (d: Day) => !d.sanction_status && d.eligible > 0 ? Number(d.eligible) : 0

interface Sum { present: number; absent: number; leave: number; off: number; minutes: number; lateIn: number; early: number; lateOut: number; eligible: number; sanctioned: number; pending: number }
function summarise(days: Day[], today: string): Sum {
  const s: Sum = { present: 0, absent: 0, leave: 0, off: 0, minutes: 0, lateIn: 0, early: 0, lateOut: 0, eligible: 0, sanctioned: 0, pending: 0 }
  for (const d of days) {
    const k = kind(d, today)
    if (k === 'present') s.present += d.leave_half || d.half_day ? 0.5 : 1
    if (k === 'leave') s.leave += d.leave_half ? 0.5 : 1
    if (k === 'present' && d.leave_half) s.leave += 0.5
    if (k === 'off') s.off++
    if (k === 'absent') s.absent++
    s.minutes += d.worked_minutes
    if (d.late_minutes > 0 && !d.late_excused) s.lateIn++
    if (d.early_in) s.early++
    if (d.late_out) s.lateOut++
    s.eligible += Number(d.eligible)
    s.sanctioned += paid(d)
    s.pending += pending(d)
  }
  return s
}

export default function AttendanceReport({ isCeo, seesTeam }: { isCeo: boolean; seesTeam: boolean }) {
  const supabase = createClient()
  const today = istToday()
  const [view, setView] = useState<'week' | 'month'>('week')
  const [anchor, setAnchor] = useState(today)
  const [rows, setRows] = useState<Day[]>([])
  const [rules, setRules] = useState<Rules>(DEFAULT_RULES)
  const [draft, setDraft] = useState<Rules>(DEFAULT_RULES)
  const [showRules, setShowRules] = useState(false)
  const [showPick, setShowPick] = useState(false)
  const [pick, setPick] = useState<Set<string>>(new Set())
  const [addFor, setAddFor] = useState<Day | null>(null)   // CEO: add attendance for a missed day
  const [showAll, setShowAll] = useState(false)          // ignore the CEO's chosen staff for now
  const [who, setWho] = useState<string | null>(null)
  const [err, setErr] = useState('')
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState(false)
  const [amounts, setAmounts] = useState<Record<string, string>>({})
  const [notes, setNotes] = useState<Record<string, string>>({})

  const from = view === 'week' ? weekStart(anchor) : anchor.slice(0, 7) + '-01'
  const to = view === 'week' ? addDays(from, 6) : monthEnd(anchor.slice(0, 7))
  const dates = useMemo(() => { const out: string[] = []; for (let d = from; d <= to; d = addDays(d, 1)) out.push(d); return out }, [from, to])

  const load = useCallback(async () => {
    setErr('')
    const [{ data, error }, { data: cfg }] = await Promise.all([
      supabase.rpc('attendance_days', { p_from: from, p_to: to }),
      supabase.from('business_settings').select('data').eq('key', 'welfare').maybeSingle(),
    ])
    if (error) { setErr(needsDb(error.message)); setRows([]); return }
    setRows((data ?? []) as Day[])
    const r = { ...DEFAULT_RULES, ...((cfg?.data as Partial<Rules> | null) ?? {}) }
    setRules(r); setDraft(r); setPick(new Set(r.staff ?? []))
  }, [from, to])
  useEffect(() => { load() }, [load])

  // The CEO's chosen staff (welfare setting 'staff'; empty = everyone). Team viewers can still show everyone.
  const chosen = useMemo(() => new Set(rules.staff ?? []), [rules.staff])
  const filtering = seesTeam && chosen.size > 0 && !showAll
  const allPeople = useMemo(() => {
    const m = new Map<string, Day[]>()
    for (const r of rows) { if (!m.has(r.employee_id)) m.set(r.employee_id, []); m.get(r.employee_id)!.push(r) }
    return Array.from(m.values())
  }, [rows])
  const people = useMemo(() => filtering ? allPeople.filter(p => chosen.has(p[0].employee_id)) : allPeople, [allPeople, filtering, chosen])
  const shownRows = useMemo(() => people.flat(), [people])
  useEffect(() => { if (!seesTeam && people.length === 1) setWho(people[0][0].employee_id) }, [people, seesTeam])
  const total = useMemo(() => summarise(shownRows, today), [shownRows, today])

  const move = (n: number) => {
    if (view === 'week') setAnchor(addDays(anchor, 7 * n))
    else { const [y, m] = anchor.split('-').map(Number); const d = new Date(Date.UTC(y, m - 1 + n, 1)); setAnchor(d.toISOString().slice(0, 10)) }
  }
  const canNext = to < today

  const flash = (m: string) => { setMsg(m); setTimeout(() => setMsg(''), 4000) }
  const decide = async (d: Day, reject: boolean) => {
    const key = d.employee_id + d.day
    const amt = reject ? 0 : Number(amounts[key] ?? d.eligible)
    if (!reject && !(amt > 0)) { flash('Enter an amount above 0, or use Reject.'); return }
    if (reject && !(notes[key] ?? '').trim()) { flash('Write a reason to reject.'); return }
    setBusy(true)
    const { error } = await supabase.rpc('sanction_welfare', { p_employee: d.employee_id, p_day: d.day, p_amount: amt, p_note: notes[key] ?? '' })
    setBusy(false)
    if (error) { flash('❌ ' + needsDb(error.message)); return }
    flash(reject ? 'Rejected' : `✅ ${rupee(amt)} sanctioned`); load()
  }
  const undo = async (d: Day) => {
    setBusy(true)
    const { error } = await supabase.rpc('clear_welfare', { p_employee: d.employee_id, p_day: d.day })
    setBusy(false)
    if (error) { flash('❌ ' + error.message); return }
    load()
  }
  const sanctionAll = async () => {
    if (!confirm(`Sanction ${rupee(total.pending)} for every pending day from ${dLabel(from, { day: '2-digit', month: 'short' })} to ${dLabel(to, { day: '2-digit', month: 'short' })}, at the eligible amount?`)) return
    setBusy(true)
    if (filtering) {
      // only the chosen staff: one day at a time
      const due = shownRows.filter(d => pending(d) > 0)
      let n = 0
      for (const d of due) {
        const { error } = await supabase.rpc('sanction_welfare', { p_employee: d.employee_id, p_day: d.day, p_amount: Number(d.eligible), p_note: '' })
        if (error) { setBusy(false); flash('❌ ' + needsDb(error.message)); load(); return }
        n++
      }
      setBusy(false); flash(`✅ Sanctioned ${n} day${n === 1 ? '' : 's'}`); load(); return
    }
    const { data, error } = await supabase.rpc('sanction_welfare_all', { p_from: from, p_to: to })
    setBusy(false)
    if (error) { flash('❌ ' + needsDb(error.message)); return }
    flash(`✅ Sanctioned ${data} day${data === 1 ? '' : 's'}`); load()
  }
  const savePick = async () => {
    const staff = pick.size ? Array.from(pick) : null
    const { data: { user } } = await supabase.auth.getUser()
    const { error } = await supabase.from('business_settings').upsert({ key: 'welfare', data: { ...rules, staff }, updated_by: user?.id, updated_at: new Date().toISOString() })
    if (error) { flash('❌ ' + error.message); return }
    flash(staff ? `✅ The report now shows ${staff.length} chosen staff` : '✅ The report shows everyone'); setShowPick(false); setShowAll(false); load()
  }
  const saveRules = async () => {
    if (TIMES.some(k => !/^\d{2}:\d{2}$/.test(draft[k]))) { flash('Set all the times.'); return }
    const clean: Rules = { ...draft, staff: rules.staff ?? null }
    for (const k of AMOUNTS) clean[k] = Math.round(Math.max(0, Math.min(5000, Number(draft[k]) || 0)) * 100) / 100
    const { data: { user } } = await supabase.auth.getUser()
    const { error } = await supabase.from('business_settings').upsert({ key: 'welfare', data: clean, updated_by: user?.id, updated_at: new Date().toISOString() })
    if (error) { flash('❌ ' + error.message); return }
    flash('✅ Welfare rules saved'); setShowRules(false); load()
  }

  const csv = () => {
    const head = ['Name', 'Designation', 'Date', 'Day', 'Status', 'First in', 'Last out', 'Hours', 'Late in (min)', 'Early in', 'Late out', 'Leave', 'Eligible', 'Made up of', 'Decision', 'Sanctioned', 'Note']
    const lines = shownRows.map(d => [d.full_name, d.designation ?? '', d.day, dLabel(d.day, { weekday: 'short' }), kind(d, today), tm(d.first_in), d.open_session ? 'not clocked out' : tm(d.last_out),
      (d.worked_minutes / 60).toFixed(2), d.late_excused ? 0 : d.late_minutes, d.early_in ? 'yes' : '', d.late_out ? 'yes' : '',
      d.leave_type ? (LEAVE[d.leave_type] ?? d.leave_type) + (d.leave_half ? ' (half)' : '') : '', d.eligible, d.welfare_parts ?? '', d.sanction_status ?? (d.eligible > 0 ? 'pending' : ''),
      d.sanction_amount ?? '', d.sanction_note ?? ''])
    const text = [head, ...lines].map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\r\n')
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob(['\ufeff' + text], { type: 'text/csv' }))
    a.download = `attendance-${from}-to-${to}.csv`; a.click(); URL.revokeObjectURL(a.href)
  }

  const Cell = ({ d }: { d: Day }) => {
    const k = kind(d, today)
    if (k === 'leave') return <span className="text-[11px] text-slate-500">{d.leave_half ? '½ ' : ''}{LEAVE[d.leave_type!] ?? 'Leave'}</span>
    if (k === 'off') return <span className="text-[11px] text-slate-400">Off</span>
    if (k === 'absent') return <span className="text-[11px] font-semibold text-red-600">A</span>
    if (k === 'today') return <span className="text-[11px] text-slate-300">–</span>
    return (
      <span className="block leading-tight">
        <span className="text-[11px] text-slate-700 whitespace-nowrap">{tm(d.first_in)}–{d.open_session && !d.last_out ? '?' : tm(d.last_out)}</span>
        <span className="block text-[10px] text-slate-400">{hrs(d.worked_minutes)}</span>
        <span className="flex gap-0.5 justify-center mt-0.5">
          {d.early_in && <span title="Early clock-in (breakfast)" className="text-[10px] px-1 rounded bg-amber-100 text-amber-800">E</span>}
          {d.late_out && <span title="Late clock-out (dinner)" className="text-[10px] px-1 rounded bg-indigo-100 text-indigo-800">L</span>}
          {d.late_minutes > 0 && !d.late_excused && <span title={`Came late by ${d.late_minutes} min`} className="text-[10px] px-1 rounded bg-red-100 text-red-700">⏰</span>}
        </span>
        {d.eligible > 0 && <span title={d.welfare_parts ?? ''} className={`block text-[10px] font-medium ${d.sanction_status === 'sanctioned' ? 'text-green-700' : d.sanction_status === 'rejected' ? 'text-slate-400 line-through' : 'text-amber-700'}`}>
          {rupee(d.sanction_status === 'sanctioned' ? Number(d.sanction_amount) : d.eligible)}</span>}
      </span>
    )
  }

  const btn = (on: boolean) => `px-3 py-1.5 rounded-lg text-sm border ${on ? 'bg-slate-900 text-white border-slate-900' : 'bg-white border-slate-200 text-slate-700'}`
  const sel = who ? people.find(p => p[0].employee_id === who) ?? null : null

  return (
    <div className="bg-white rounded-xl border border-slate-100 shadow-sm">
      <div className="px-5 py-4 border-b border-slate-100 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold text-slate-900 text-sm flex items-center gap-2"><CalendarRange size={16} className="text-green-600" /> Attendance report {seesTeam ? '' : '(mine)'}</h3>
          <div className="flex gap-1.5">
            <button className={btn(view === 'week')} onClick={() => setView('week')}>Weekly</button>
            <button className={btn(view === 'month')} onClick={() => setView('month')}>Monthly</button>
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1">
            <button onClick={() => move(-1)} className="p-1.5 rounded hover:bg-slate-100" aria-label="Previous"><ChevronLeft size={16} /></button>
            <span className="text-sm font-medium text-slate-800 min-w-[11rem] text-center">
              {view === 'week' ? `${dLabel(from, { day: '2-digit', month: 'short' })} – ${dLabel(to, { day: '2-digit', month: 'short', year: 'numeric' })}` : dLabel(from, { month: 'long', year: 'numeric' })}
            </span>
            <button onClick={() => move(1)} disabled={!canNext} className="p-1.5 rounded hover:bg-slate-100 disabled:opacity-30" aria-label="Next"><ChevronRight size={16} /></button>
            {!(today >= from && today <= to) && <button onClick={() => setAnchor(today)} className="text-xs text-green-700 ml-1 hover:underline">This {view}</button>}
          </div>
          <div className="flex flex-wrap gap-2">
            {isCeo && total.pending > 0 && <button onClick={sanctionAll} disabled={busy} className="flex items-center gap-1 text-xs bg-green-600 hover:bg-green-700 text-white px-3 py-1.5 rounded-lg disabled:opacity-50"><IndianRupee size={13} /> Sanction all pending ({rupee(total.pending)})</button>}
            <button onClick={csv} disabled={!shownRows.length} className="flex items-center gap-1 text-xs border border-slate-200 px-3 py-1.5 rounded-lg hover:bg-slate-50 disabled:opacity-40"><Download size={13} /> Download (Excel)</button>
            {isCeo && <button onClick={() => setShowRules(v => !v)} className="flex items-center gap-1 text-xs border border-slate-200 px-3 py-1.5 rounded-lg hover:bg-slate-50"><Settings2 size={13} /> Welfare rules</button>}
            {isCeo && <button onClick={() => { setPick(new Set(rules.staff ?? [])); setShowPick(v => !v) }} className="flex items-center gap-1 text-xs border border-slate-200 px-3 py-1.5 rounded-lg hover:bg-slate-50"><UsersRound size={13} /> Choose staff{chosen.size ? ` (${chosen.size})` : ''}</button>}
          </div>
        </div>
        <p className="text-xs text-slate-500 flex flex-wrap gap-x-3 gap-y-1">
          {rules.enabled ? <>
            <span className="w-full text-slate-600">Welfare{rules.field_only ? ' (field staff)' : ' (everyone)'}:</span>
            <span className="flex items-center gap-1"><Sunrise size={13} className="text-amber-600" /><b>E</b> in before {t12(rules.breakfast_before)}: Breakfast {rupee(rules.breakfast_amount)}, + Lunch {rupee(rules.lunch_amount)} if out at {t12(rules.daily_out_from)} or later</span>
            <span>In by {t12(rules.daily_in_by)} and out at {t12(rules.daily_out_from)} or later: Daily {rupee(rules.daily_amount)}</span>
            <span className="flex items-center gap-1"><Moon size={13} className="text-indigo-600" /><b>L</b> out after {t12(rules.dinner_after)}: + Dinner {rupee(rules.dinner_amount)}</span>
            <span>In after {t12(rules.daily_in_by)}: Half {rupee(rules.half_amount)} if out at {t12(rules.daily_out_from)} or later, + {rupee(rules.half_dinner_amount)} after {t12(rules.dinner_after)}</span>
            {rules.weekoff_amount > 0 && <span>Worked on the weekly off: + {rupee(rules.weekoff_amount)}</span>}
          </> : <span>Welfare amounts are switched off.</span>}
          <span className="flex items-center gap-1"><AlarmClock size={13} className="text-red-600" />⏰ came late</span>
          <span><b className="text-red-600">A</b> absent · CL / SL / EL leave</span>
        </p>
        {seesTeam && chosen.size > 0 && (
          <p className="text-xs text-slate-600 flex flex-wrap items-center gap-2">
            {showAll ? <>Showing all staff.</> : <>Showing the <b>{chosen.size}</b> staff {isCeo ? 'you chose' : 'the CEO chose'}{allPeople.length > people.length ? ` (of ${allPeople.length})` : ''}. Totals, download and sanctioning cover only them.</>}
            <button onClick={() => setShowAll(v => !v)} className="text-green-700 hover:underline">{showAll ? 'Show only the chosen staff' : 'Show all staff'}</button>
          </p>)}
        {isCeo && showPick && (
          <div className="bg-slate-50 rounded-lg p-3 space-y-2 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs text-slate-600">Tick the staff to include in the weekly / monthly report and welfare calculation. None ticked = everyone.</span>
              <span className="flex gap-3 text-xs">
                <button onClick={() => setPick(new Set(allPeople.map(p => p[0].employee_id)))} className="text-green-700 hover:underline">Tick all</button>
                <button onClick={() => setPick(new Set())} className="text-slate-600 hover:underline">Clear</button>
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-1 max-h-72 overflow-y-auto">
              {allPeople.map(p => { const id = p[0].employee_id; return (
                <label key={id} className="flex items-center gap-2 px-2 py-1 rounded hover:bg-white cursor-pointer">
                  <input type="checkbox" checked={pick.has(id)} onChange={e => { const n = new Set(pick); if (e.target.checked) n.add(id); else n.delete(id); setPick(n) }} className="accent-green-600" />
                  <span className="truncate">{p[0].full_name}{p[0].designation ? <span className="text-[11px] text-slate-400"> · {p[0].designation}</span> : null}</span>
                </label>) })}
            </div>
            <div className="flex gap-2">
              <button onClick={savePick} className="bg-green-600 hover:bg-green-700 text-white text-sm px-4 py-1.5 rounded-lg">Save ({pick.size || 'everyone'})</button>
              <button onClick={() => setShowPick(false)} className="text-sm text-slate-600 px-3">Cancel</button>
            </div>
          </div>)}
        {isCeo && showRules && (
          <div className="bg-slate-50 rounded-lg p-3 grid grid-cols-2 sm:grid-cols-3 gap-3 text-sm">
            <label className="col-span-2 sm:col-span-3 flex items-center gap-2"><input type="checkbox" checked={draft.enabled} onChange={e => setDraft({ ...draft, enabled: e.target.checked })} className="accent-green-600" /> Pay welfare amounts</label>
            <label className="col-span-2 sm:col-span-3 flex items-center gap-2"><input type="checkbox" checked={draft.field_only} onChange={e => setDraft({ ...draft, field_only: e.target.checked })} className="accent-green-600" /> Field staff only (field designations and “Site / O&amp;M” attendance type)</label>
            <p className="col-span-2 sm:col-span-3 text-xs font-semibold text-slate-700 mt-1">Early start (breakfast and lunch)</p>
            <label className="block"><span className="text-xs text-slate-600">Clock-in before</span><input type="time" value={draft.breakfast_before} onChange={e => setDraft({ ...draft, breakfast_before: e.target.value })} className="w-full border border-slate-200 rounded px-2 py-1" /></label>
            <label className="block"><span className="text-xs text-slate-600">Breakfast (₹)</span><input type="number" min={0} max={5000} step={0.5} value={draft.breakfast_amount} onChange={e => setDraft({ ...draft, breakfast_amount: Number(e.target.value) })} className="w-full border border-slate-200 rounded px-2 py-1" /></label>
            <label className="block"><span className="text-xs text-slate-600">Lunch (₹), if they stay till the day-end time</span><input type="number" min={0} max={5000} step={0.5} value={draft.lunch_amount} onChange={e => setDraft({ ...draft, lunch_amount: Number(e.target.value) })} className="w-full border border-slate-200 rounded px-2 py-1" /></label>
            <p className="col-span-2 sm:col-span-3 text-xs font-semibold text-slate-700 mt-1">Normal day (daily allowance)</p>
            <label className="block"><span className="text-xs text-slate-600">Clock-in by</span><input type="time" value={draft.daily_in_by} onChange={e => setDraft({ ...draft, daily_in_by: e.target.value })} className="w-full border border-slate-200 rounded px-2 py-1" /></label>
            <label className="block"><span className="text-xs text-slate-600">Day end: clock-out at or after</span><input type="time" value={draft.daily_out_from} onChange={e => setDraft({ ...draft, daily_out_from: e.target.value })} className="w-full border border-slate-200 rounded px-2 py-1" /></label>
            <label className="block"><span className="text-xs text-slate-600">Daily allowance (₹)</span><input type="number" min={0} max={5000} step={0.5} value={draft.daily_amount} onChange={e => setDraft({ ...draft, daily_amount: Number(e.target.value) })} className="w-full border border-slate-200 rounded px-2 py-1" /></label>
            <p className="col-span-2 sm:col-span-3 text-xs font-semibold text-slate-700 mt-1">Late comer (clock-in after {t12(draft.daily_in_by || '11:30')})</p>
            <label className="block"><span className="text-xs text-slate-600">Half allowance (₹), if they stay till the day end</span><input type="number" min={0} max={5000} step={0.5} value={draft.half_amount} onChange={e => setDraft({ ...draft, half_amount: Number(e.target.value) })} className="w-full border border-slate-200 rounded px-2 py-1" /></label>
            <label className="block"><span className="text-xs text-slate-600">Extra (₹) if they leave after the dinner time (instead of dinner)</span><input type="number" min={0} max={5000} step={0.5} value={draft.half_dinner_amount} onChange={e => setDraft({ ...draft, half_dinner_amount: Number(e.target.value) })} className="w-full border border-slate-200 rounded px-2 py-1" /></label>
            <span className="hidden sm:block" />
            <p className="col-span-2 sm:col-span-3 text-xs font-semibold text-slate-700 mt-1">Late evening (dinner)</p>
            <label className="block"><span className="text-xs text-slate-600">Clock-out after</span><input type="time" value={draft.dinner_after} onChange={e => setDraft({ ...draft, dinner_after: e.target.value })} className="w-full border border-slate-200 rounded px-2 py-1" /></label>
            <label className="block"><span className="text-xs text-slate-600">Dinner (₹)</span><input type="number" min={0} max={5000} step={0.5} value={draft.dinner_amount} onChange={e => setDraft({ ...draft, dinner_amount: Number(e.target.value) })} className="w-full border border-slate-200 rounded px-2 py-1" /></label>
            <label className="block"><span className="text-xs text-slate-600">Worked on weekly off (₹)</span><input type="number" min={0} max={5000} step={0.5} value={draft.weekoff_amount} onChange={e => setDraft({ ...draft, weekoff_amount: Number(e.target.value) })} className="w-full border border-slate-200 rounded px-2 py-1" /></label>
            <p className="col-span-2 sm:col-span-3 text-[11px] text-slate-500">Early start: Breakfast, and Lunch if they stay till the day end. Otherwise the daily allowance if they come by the “clock-in by” time and stay till the day end. Dinner is added when they leave after the dinner time. Example: 7:00 AM to 7:15 PM = {rupee(draft.breakfast_amount + draft.lunch_amount + draft.dinner_amount)}; 9:45 AM to 6:00 PM = {rupee(draft.daily_amount)}; 9:45 AM to 7:30 PM = {rupee(draft.daily_amount + draft.dinner_amount)}; 11:45 AM to 6:00 PM = {rupee(draft.half_amount)}; 11:45 AM to 7:30 PM = {rupee(draft.half_amount + draft.half_dinner_amount)}. Changes apply to days not yet sanctioned.</p>
            <div className="col-span-2 sm:col-span-3 flex gap-2">
              <button onClick={saveRules} className="bg-green-600 hover:bg-green-700 text-white text-sm px-4 py-1.5 rounded-lg">Save rules</button>
              <button onClick={() => { setDraft(rules); setShowRules(false) }} className="text-sm text-slate-600 px-3">Cancel</button>
            </div>
          </div>)}
      </div>

      {err && <p className="px-5 py-3 text-sm text-red-600">{err}</p>}

      {!err && (
        <div className="overflow-x-auto">
          {view === 'week' ? (
            <table className="w-full text-sm">
              <thead><tr className="text-[11px] text-slate-500 border-b border-slate-100">
                <th className="text-left font-medium px-4 py-2 sticky left-0 bg-white">Staff</th>
                {dates.map(d => <th key={d} className={`font-medium px-1.5 py-2 text-center ${d === today ? 'text-green-700' : ''}`}>{dLabel(d, { weekday: 'short' })}<span className="block font-normal">{dLabel(d, { day: '2-digit' })}</span></th>)}
                <th className="font-medium px-2 py-2 text-right">Days</th><th className="font-medium px-2 py-2 text-right">Hours</th>
                <th className="font-medium px-2 py-2 text-right" title="Early in / late out / came late">E / L / ⏰</th>
                <th className="font-medium px-3 py-2 text-right">Welfare</th>
              </tr></thead>
              <tbody className="divide-y divide-slate-100">
                {people.map(p => {
                  const s = summarise(p, today)
                  return (
                    <tr key={p[0].employee_id} className={who === p[0].employee_id ? 'bg-green-50' : ''}>
                      <td className="px-4 py-2 sticky left-0 bg-inherit"><button onClick={() => setWho(who === p[0].employee_id ? null : p[0].employee_id)} className="text-left font-medium text-slate-900 hover:text-green-700 hover:underline whitespace-nowrap">{p[0].full_name}</button>
                        {p[0].designation && <span className="block text-[10px] text-slate-400 whitespace-nowrap">{p[0].designation}</span>}</td>
                      {dates.map(dt => { const d = p.find(x => x.day === dt); return <td key={dt} className="px-1.5 py-2 text-center align-top">{d ? <Cell d={d} /> : <span className="text-[11px] text-slate-200">–</span>}</td> })}
                      <td className="px-2 py-2 text-right tabular-nums">{s.present}</td>
                      <td className="px-2 py-2 text-right tabular-nums whitespace-nowrap">{hrs(s.minutes)}</td>
                      <td className="px-2 py-2 text-right tabular-nums">{s.early} / {s.lateOut} / {s.lateIn}</td>
                      <td className="px-3 py-2 text-right tabular-nums whitespace-nowrap">{rupee(s.sanctioned)}{s.pending > 0 && <span className="block text-[10px] text-amber-700">+{rupee(s.pending)} pending</span>}</td>
                    </tr>)
                })}
              </tbody>
            </table>
          ) : (
            <table className="w-full text-sm">
              <thead><tr className="text-[11px] text-slate-500 border-b border-slate-100">
                <th className="text-left font-medium px-4 py-2">Staff</th>
                <th className="font-medium px-2 py-2 text-right">Present</th><th className="font-medium px-2 py-2 text-right">Absent</th>
                <th className="font-medium px-2 py-2 text-right">Leave</th><th className="font-medium px-2 py-2 text-right">Off</th>
                <th className="font-medium px-2 py-2 text-right">Hours</th><th className="font-medium px-2 py-2 text-right">Avg / day</th>
                <th className="font-medium px-2 py-2 text-right">Came late</th><th className="font-medium px-2 py-2 text-right">Early in</th><th className="font-medium px-2 py-2 text-right">Late out</th>
                <th className="font-medium px-2 py-2 text-right">Eligible</th><th className="font-medium px-2 py-2 text-right">Sanctioned</th><th className="font-medium px-4 py-2 text-right">Pending</th>
              </tr></thead>
              <tbody className="divide-y divide-slate-100">
                {people.map(p => {
                  const s = summarise(p, today)
                  return (
                    <tr key={p[0].employee_id} className={who === p[0].employee_id ? 'bg-green-50' : ''}>
                      <td className="px-4 py-2"><button onClick={() => setWho(who === p[0].employee_id ? null : p[0].employee_id)} className="text-left font-medium text-slate-900 hover:text-green-700 hover:underline">{p[0].full_name}</button>
                        {p[0].designation && <span className="block text-[10px] text-slate-400">{p[0].designation}</span>}</td>
                      <td className="px-2 py-2 text-right tabular-nums">{s.present}</td>
                      <td className={`px-2 py-2 text-right tabular-nums ${s.absent ? 'text-red-600 font-semibold' : ''}`}>{s.absent}</td>
                      <td className="px-2 py-2 text-right tabular-nums">{s.leave}</td>
                      <td className="px-2 py-2 text-right tabular-nums">{s.off}</td>
                      <td className="px-2 py-2 text-right tabular-nums whitespace-nowrap">{hrs(s.minutes)}</td>
                      <td className="px-2 py-2 text-right tabular-nums whitespace-nowrap">{s.present ? hrs(s.minutes / s.present) : '–'}</td>
                      <td className="px-2 py-2 text-right tabular-nums">{s.lateIn}</td>
                      <td className="px-2 py-2 text-right tabular-nums">{s.early}</td>
                      <td className="px-2 py-2 text-right tabular-nums">{s.lateOut}</td>
                      <td className="px-2 py-2 text-right tabular-nums">{rupee(s.eligible)}</td>
                      <td className="px-2 py-2 text-right tabular-nums text-green-700">{rupee(s.sanctioned)}</td>
                      <td className={`px-4 py-2 text-right tabular-nums ${s.pending ? 'text-amber-700' : ''}`}>{rupee(s.pending)}</td>
                    </tr>)
                })}
              </tbody>
            </table>
          )}
          {people.length > 1 && (
            <p className="px-5 py-2 border-t border-slate-100 text-xs text-slate-600 flex flex-wrap gap-x-4">
              <span>Total: <b>{hrs(total.minutes)}</b></span><span>Early in {total.early}</span><span>Late out {total.lateOut}</span><span>Came late {total.lateIn}</span>
              <span>Welfare sanctioned <b className="text-green-700">{rupee(total.sanctioned)}</b></span>{total.pending > 0 && <span>Pending <b className="text-amber-700">{rupee(total.pending)}</b></span>}
            </p>)}
          {people.length === 0 && <p className="px-5 py-4 text-sm text-slate-500">No staff to show.</p>}
        </div>
      )}

      {sel && (
        <div className="border-t border-slate-100">
          <h4 className="px-5 py-3 text-sm font-semibold text-slate-900">{sel[0].full_name}: day by day{seesTeam && <button onClick={() => setWho(null)} className="ml-2 text-xs font-normal text-slate-500 hover:underline">close</button>}</h4>
          <ul className="divide-y divide-slate-100">
            {sel.filter(d => kind(d, today) !== 'today' || d.first_in).map(d => {
              const k = kind(d, today), key = d.employee_id + d.day
              return (
                <li key={d.day} className="px-5 py-2.5 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-sm">
                  <span className="w-28 text-slate-700">{dLabel(d.day, { weekday: 'short', day: '2-digit', month: 'short' })}</span>
                  {k === 'present' ? <span className="text-slate-700">{tm(d.first_in)} – {d.open_session && !d.last_out ? <span className="text-amber-600">not clocked out</span> : tm(d.last_out)} · {hrs(d.worked_minutes)}{d.sessions > 1 ? ` · ${d.sessions} sessions` : ''}</span>
                    : <span className={k === 'absent' ? 'text-red-600 font-medium' : 'text-slate-500'}>{k === 'absent' ? 'Absent' : k === 'off' ? 'Weekly off' : k === 'leave' ? `${d.leave_half ? 'Half day ' : ''}${LEAVE[d.leave_type!] ?? 'Leave'}` : ''}</span>}
                  {isCeo && (k === 'absent' || k === 'off' || (k === 'leave' && d.leave_type === 'absence')) && (
                    <button onClick={() => setAddFor(d)} className="text-xs text-green-700 underline">Add attendance (couldn&apos;t clock in)</button>)}
                  {d.half_day && <span className="text-[11px] px-1.5 rounded bg-slate-100 text-slate-600">Half day</span>}
                  {d.manual && <span className="text-[11px] px-1.5 rounded bg-blue-50 text-blue-700" title="Added by the CEO">Added by CEO</span>}
                  <span className="flex gap-1">
                    {d.early_in && <span className="text-[11px] px-1.5 rounded bg-amber-100 text-amber-800">Early in</span>}
                    {d.late_out && <span className="text-[11px] px-1.5 rounded bg-indigo-100 text-indigo-800">Late out</span>}
                    {d.late_minutes > 0 && <span className={`text-[11px] px-1.5 rounded ${d.late_excused ? 'bg-slate-100 text-slate-500' : 'bg-red-100 text-red-700'}`}>Came late {d.late_minutes} min{d.late_excused ? ' (excused)' : ''}</span>}
                  </span>
                  {(d.eligible > 0 || d.sanction_status) && (
                    <span className="ml-auto flex flex-wrap items-center gap-2">
                      {d.sanction_status ? <>
                        <span className={`text-xs px-2 py-0.5 rounded-full ${d.sanction_status === 'sanctioned' ? 'bg-green-100 text-green-700' : 'bg-slate-100 text-slate-500'}`}>
                          {d.sanction_status === 'sanctioned' ? `${rupee(Number(d.sanction_amount))} sanctioned` : 'Rejected'}{d.sanction_note ? ` · ${d.sanction_note}` : ''}</span>
                        {isCeo && <button onClick={() => undo(d)} disabled={busy} className="text-xs text-green-700 hover:underline">Undo</button>}
                      </> : isCeo ? <>
                        <span className="text-xs text-amber-700">Eligible {rupee(d.eligible)}{d.welfare_parts ? ` (${d.welfare_parts})` : ''}</span>
                        <input type="number" min={0} max={5000} step={0.5} value={amounts[key] ?? String(d.eligible)} onChange={e => setAmounts({ ...amounts, [key]: e.target.value })}
                          className="w-20 border border-slate-200 rounded px-2 py-0.5 text-sm" aria-label="Amount" />
                        <input value={notes[key] ?? ''} onChange={e => setNotes({ ...notes, [key]: e.target.value })} placeholder="Note (needed to reject)" maxLength={300}
                          className="w-40 border border-slate-200 rounded px-2 py-0.5 text-xs" />
                        <button onClick={() => decide(d, false)} disabled={busy} className="text-xs bg-green-600 hover:bg-green-700 text-white px-2.5 py-1 rounded disabled:opacity-50">Sanction</button>
                        <button onClick={() => decide(d, true)} disabled={busy} className="text-xs border border-red-200 text-red-700 px-2.5 py-1 rounded hover:bg-red-50 disabled:opacity-50">Reject</button>
                      </> : <span className="text-xs text-amber-700">Eligible {rupee(d.eligible)}{d.welfare_parts ? ` (${d.welfare_parts})` : ''} · waiting for the CEO</span>}
                    </span>)}
                </li>)
            })}
          </ul>
        </div>)}
      {isCeo && addFor && (
        <AddAttendance person={{ id: addFor.employee_id, full_name: addFor.full_name }} day={addFor.day} hasAbsence={addFor.leave_type === 'absence'}
          onClose={() => setAddFor(null)} onSaved={m => { setAddFor(null); flash(m); load() }} />)}
      {msg && <div className="fixed bottom-5 left-1/2 -translate-x-1/2 bg-slate-900 text-white text-sm px-4 py-2.5 rounded-lg shadow-lg z-50">{msg}</div>}
    </div>
  )
}
