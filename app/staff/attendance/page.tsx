'use client'

import { useEffect, useState, useCallback } from 'react'
import { createClient } from '@/lib/supabase/client'
import Header from '@/components/staff/Header'
import { format, differenceInMinutes } from 'date-fns'
import { getBestFix, coarseHelp, COARSE_M, type Fix } from '@/lib/geo'
import Avatar from '@/components/staff/Avatar'
import AttendanceReport from '@/components/staff/AttendanceReport'
import AddAttendance from '@/components/staff/AddAttendance'
import { VehicleKmMorning, VehicleKmClockOut, VehicleKmMissing, type KmEntry } from '@/components/staff/VehicleKm'
import { MapPin, Clock, CheckCircle, AlertTriangle, LogIn, LogOut, Building2, HardHat, Users, Settings, Trash2, Smartphone, Wrench, Car } from 'lucide-react'
import { useAutoRefresh } from '@/lib/auto-refresh'
import { useI18n } from '@/lib/i18n'

// Office staff clock in at the office (GPS must be inside the office radius — the database checks it).
// Site staff clock in on their project. Managers see everyone's day; the CEO sets the office location.

interface Project { id: string; name: string; project_number: string }
interface Office { id: string; name: string; lat: number; lng: number; radius_m: number; active: boolean }
interface AttendanceRecord {
  id: string
  employee_id: string
  date: string
  session_no?: number | null
  work_type: 'office' | 'site' | 'outside' | 'anywhere' | null
  clock_in_time: string
  clock_out_time: string | null
  clock_in_address: string | null
  clock_in_lat: number | null
  clock_in_lng: number | null
  clock_in_distance_m: number | null
  clock_out_distance_m: number | null
  is_location_mismatch: boolean | null
  total_hours: number | null
  attendance_status: string
  projects: { name: string } | null
  office_locations?: { name: string } | null
  service_ticket_id?: string | null
  purpose?: Purpose | null
  purpose_note?: string | null
  quotation_id?: string | null
  late_minutes?: number | null        // attendance_late_v1.sql: first clock-in after start + grace
  late_excused?: boolean | null
  late_excuse_note?: string | null
  corrected_at?: string | null        // attendance_correct_v1.sql: the CEO corrected a time
  correction_note?: string | null
}
// "Out on work" (attendance_outside_v1.sql): away from the office on company work
type Purpose = 'site_visit' | 'eb_office' | 'purchase' | 'bank_govt' | 'other'
const PURPOSES: [Purpose, string][] = [
  ['site_visit', 'Site visit / survey'], ['eb_office', 'EB office / net meter'],
  ['purchase', 'Supplier / purchase'], ['bank_govt', 'Bank / govt office'], ['other', 'Other work'],
]
const purposeLabel = (p?: string | null) => PURPOSES.find(([k]) => k === p)?.[1] ?? 'Out on work'
interface Lead { id: string; quotation_number: string | null; customer_name: string; city: string | null }
interface Ticket { id: string; ticket_number: string; customer_name: string; site_address: string | null; kind: string }
interface Staff { id: string; full_name: string; designation: string | null; role: string; attendance_mode?: 'office' | 'field' | 'anywhere' | null; avatar_url?: string | null }
type Mode = 'office' | 'field' | 'anywhere'

const SELECT = '*,projects(name),office_locations(name)'


function distanceM(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const r = (d: number) => (d * Math.PI) / 180
  const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lng - a.lng) / 2) ** 2
  return 2 * 6371000 * Math.asin(Math.sqrt(h))
}

// Office hours (Business rules → Office hours). "09:40" → minutes after midnight / "9:40 AM"
interface Hours { start: string; end: string; grace: number; half?: string; breaks?: number; lunch?: number }
const DEFAULT_HOURS: Hours = { start: '09:40', end: '18:00', grace: 40 }
// Leave, half day or permission on the Team attendance day (team_leave_on, leave_short_v1.sql)
interface LeaveDay { employee_id: string; type: string; status: string; duration?: string | null; half_session?: string | null; perm_from?: string | null; perm_to?: string | null }
const t12 = (t?: string | null) => { if (!t) return ''; const [h, m] = t.split(':').map(Number); return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}` }
const hm = (t: string) => { const m = /^(\d{1,2}):(\d{2})/.exec(t); return m ? +m[1] * 60 + +m[2] : 0 }
const hmLabel = (mins: number) => { const h = Math.floor(mins / 60) % 24, m = mins % 60; return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}` }
// Minutes after midnight in India time
const istMinutes = (iso: string) => { const d = new Date(new Date(iso).getTime() + 330 * 60000); return d.getUTCHours() * 60 + d.getUTCMinutes() }

const mapLink = (lat: number, lng: number) => `https://www.google.com/maps?q=${lat},${lng}`

// The street address is a nice-to-have: give up after 6 s and keep the coordinates
async function reverseGeocode(lat: number, lng: number): Promise<string> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 6000)
  try {
    const res = await fetch(`https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lng}&format=json`, { headers: { 'Accept-Language': 'en' }, signal: ctrl.signal })
    const data = await res.json()
    return data.display_name ?? `${lat.toFixed(5)}, ${lng.toFixed(5)}`
  } catch {
    return `${lat.toFixed(5)}, ${lng.toFixed(5)}`
  } finally { clearTimeout(timer) }
}

// Same rule as the database (attendance_forgot_v1.sql): an open session is "current" if it is from
// today or started under 8 hours ago (a shift past midnight). Older open sessions were forgotten.
const isCurrentSession = (r: { date: string; clock_in_time: string }, today: string) =>
  r.date === today || Date.now() - new Date(r.clock_in_time).getTime() < 8 * 3600 * 1000

// A phone left open for hours can lose its sign-in without showing it; the server then refuses
// clock-in / out as "not signed in" (401, "permission denied for function …", "JWT expired").
const SIGNED_OUT = 'Your sign-in has expired on this phone, so this was not saved. Tap "Sign in again" below, then clock in / out again.'
const isAuthError = (status: number | undefined, msg: string) =>
  status === 401 || /permission denied for function|JWT expired|invalid JWT|JWT.*(invalid|malformed)|not authenticated|Please sign in again/i.test(msg)

function friendly(msg: string) {
  if (isAuthError(undefined, msg)) return SIGNED_OUT
  if (/p_purpose|p_quotation|attendance_purpose|purpose_note/i.test(msg))
    return '“Out on work” needs the latest database update (attendance_outside_v1.sql). Ask the CEO to run it, or clock in at the office / a project site for now.'
  if (/attendance_one_per_day|attendance_session_per_day|duplicate key/i.test(msg)) return 'You have already clocked in. Refresh the page.'
  if (/schema cache|Could not find the function|does not exist/i.test(msg)
      && /work_type|office_location|clock_in_accuracy|clock_out_accuracy|trusted_devices|attendance_clock|register_attendance/i.test(msg))
    return 'The attendance database update has not been run yet. Ask the CEO to run supabase/attendance_devices_v1.sql in Supabase.'
  return msg
}

// ── Trusted phone ──
// This phone's id + secret live only on the phone (browser storage, with a cookie as a backup).
// The database keeps a hash of the secret, so the id alone cannot be used from another phone.
type DeviceKey = { id: string; secret: string }
interface Device { id: string; employee_id: string; label: string | null; status: string; created_at: string; last_used_at: string | null; employee?: { full_name: string } | null }
const DEVICE_KEY = 'gss-attendance-device'

function readDeviceKey(): DeviceKey | null {
  try {
    const raw = localStorage.getItem(DEVICE_KEY)
      ?? decodeURIComponent(document.cookie.split('; ').find(c => c.startsWith(DEVICE_KEY + '='))?.split('=')[1] ?? '')
    const k = raw ? JSON.parse(raw) : null
    if (k?.id && k?.secret) { saveDeviceKey(k); return k }
  } catch { /* nothing stored */ }
  return null
}

function saveDeviceKey(k: DeviceKey) {
  const v = JSON.stringify(k)
  try { localStorage.setItem(DEVICE_KEY, v) } catch { /* private mode */ }
  document.cookie = `${DEVICE_KEY}=${encodeURIComponent(v)}; max-age=${400 * 86400}; path=/; samesite=strict; secure`
  navigator.storage?.persist?.().catch(() => {})
}

function newSecret() {
  const b = new Uint8Array(32)
  crypto.getRandomValues(b)
  return Array.from(b, x => x.toString(16).padStart(2, '0')).join('')
}

function isPhone() {
  const ua = navigator.userAgent
  return /Android|iPhone|iPod|Mobile/i.test(ua) && !/iPad|Tablet/i.test(ua)
}

async function phoneLabel() {
  const ua = navigator.userAgent
  const browser = /CriOS|Chrome/i.test(ua) ? 'Chrome' : /FxiOS|Firefox/i.test(ua) ? 'Firefox' : /SamsungBrowser/i.test(ua) ? 'Samsung Internet' : /Safari/i.test(ua) ? 'Safari' : 'Browser'
  if (/iPhone/i.test(ua)) return `iPhone · ${browser}`
  let model = ''
  try {
    const uad = (navigator as unknown as { userAgentData?: { getHighEntropyValues(h: string[]): Promise<{ model?: string }> } }).userAgentData
    model = (await uad?.getHighEntropyValues(['model']))?.model ?? ''
  } catch { /* not available */ }
  if (!model) model = ua.match(/Android [\d.]+; ([^;)]+)/)?.[1]?.trim() ?? ''
  return `${model && model !== 'K' ? model : 'Android phone'} · ${browser}`
}

export default function AttendancePage() {
  const supabase = createClient()
  const { t, dfLocale } = useI18n()
  const formatHHMM = (minutes: number) => t('{h}h {m}m', { h: Math.floor(minutes / 60), m: minutes % 60 })
  const lateText = (m: number) => m >= 60 ? t('{h}h {m}m', { h: Math.floor(m / 60), m: m % 60 }) : t('{n} min', { n: m })
  const fmtT = (x: string) => format(new Date(x), 'hh:mm a')

  const [userId,          setUserId]          = useState<string | null>(null)
  const [role,            setRole]            = useState<string>('employee')
  const [allocLevel,      setAllocLevel]      = useState<string | null>(null)
  const [monitor,         setMonitor]         = useState(false)   // attendance_monitor_v1.sql
  const [vehicleKm,       setVehicleKm]       = useState(false)   // vehicle_km_v1.sql: readings at the last clock-out
  const [kmAsk,           setKmAsk]           = useState(false)
  const [kmKey,           setKmKey]           = useState(0)
  const [projects,        setProjects]        = useState<Project[]>([])
  const [offices,         setOffices]         = useState<Office[]>([])
  const [workType,        setWorkType]        = useState<'office' | 'site' | 'service' | 'outside' | 'anywhere'>('office')
  const [purpose,         setPurpose]         = useState<Purpose | ''>('')
  const [purposeNote,     setPurposeNote]     = useState('')
  const [selectedLead,    setSelectedLead]    = useState('')
  const [outProject,      setOutProject]      = useState('')
  const [leads,           setLeads]           = useState<Lead[]>([])
  const [allProjects,     setAllProjects]     = useState<Project[]>([])
  const [tickets,         setTickets]         = useState<Ticket[]>([])
  const [selectedTicket,  setSelectedTicket]  = useState('')
  const [selectedProject, setSelectedProject] = useState('')
  const [todayRecs,       setTodayRecs]       = useState<AttendanceRecord[]>([])
  const [mode,            setMode]            = useState<Mode>('office')
  const [history,         setHistory]         = useState<AttendanceRecord[]>([])
  const [loading,         setLoading]         = useState(false)
  const [pageLoading,     setPageLoading]     = useState(true)
  const [status,          setStatus]          = useState('')
  const [statusType,      setStatusType]      = useState<'success'|'error'|'info'>('info')
  const [elapsed,         setElapsed]         = useState('')

  // Managers: team view
  const [teamDate, setTeamDate] = useState(() => {
    const d = typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('date') : null
    return d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : format(new Date(), 'yyyy-MM-dd')
  })
  const [pastOpen,  setPastOpen]  = useState<AttendanceRecord | null>(null)
  const [forgotten, setForgotten] = useState<(AttendanceRecord & { employee?: { full_name: string } | null })[]>([])
  const [staff,    setStaff]    = useState<Staff[]>([])
  const [teamRows, setTeamRows] = useState<AttendanceRecord[]>([])
  const [modeMsg,  setModeMsg]  = useState('')
  const [hours,    setHours]    = useState<Hours>(DEFAULT_HOURS)
  const [monthLate, setMonthLate] = useState<Record<string, number>>({})
  const [lateMsg,  setLateMsg]  = useState('')
  // Who is on leave that day (team_leave_on, attendance_view_v1.sql) and names of leads in "Out on work" sessions
  const [teamLeave, setTeamLeave] = useState<Map<string, LeaveDay[]>>(new Map())
  // CEO: add attendance for someone who could not clock in (attendance_manual_v1.sql)
  const [addFor, setAddFor] = useState<{ id: string; full_name: string; absence: boolean } | null>(null)
  const [reportKey, setReportKey] = useState(0)
  const [leadNames, setLeadNames] = useState<Record<string, string>>({})
  const [teamAt,    setTeamAt]    = useState<Date | null>(null)

  // CEO: office settings
  const [officeMsg,  setOfficeMsg]  = useState('')
  const [officeBusy, setOfficeBusy] = useState(false)
  const [manual,     setManual]     = useState('')

  // Trusted phone
  const [deviceKey,  setDeviceKey]  = useState<DeviceKey | null>(null)
  const [myDevices,  setMyDevices]  = useState<Device[]>([])
  const [allDevices, setAllDevices] = useState<Device[]>([])
  const [onPhone,    setOnPhone]    = useState(true)
  const [devBusy,    setDevBusy]    = useState(false)
  const [devMsg,     setDevMsg]     = useState('')

  const today     = format(new Date(), 'yyyy-MM-dd')
  const isManager = role === 'admin' || role === 'task_manager'
  // Sr / Jr Admin Manager, or an attendance monitor the CEO chose: see the team's attendance, read only
  // (attendance_view_v1.sql, attendance_monitor_v1.sql)
  const seesTeam  = isManager || (role === 'employee' && (!!allocLevel || monitor))
  const isCeo     = role === 'admin'
  const activeOffices = offices.filter(o => o.active)

  // What this phone is, for this person
  const thisDevice   = deviceKey ? myDevices.find(d => d.id === deviceKey.id) : undefined
  const approvedElse = myDevices.find(d => d.status === 'approved' && d.id !== deviceKey?.id)
  const phoneState: 'ceo' | 'computer' | 'approved' | 'pending' | 'none' =
    isCeo ? 'ceo' : !onPhone ? 'computer' : thisDevice?.status === 'approved' ? 'approved' : thisDevice?.status === 'pending' ? 'pending' : 'none'
  const canClock = phoneState === 'approved'

  const loadDevices = useCallback(async (uid: string, ceo: boolean) => {
    const { data } = await supabase.from('trusted_devices').select('id,employee_id,label,status,created_at,last_used_at')
      .eq('employee_id', uid).order('created_at', { ascending: false })
    setMyDevices((data as Device[]) ?? [])
    if (ceo) {
      const { data: all } = await supabase.from('trusted_devices')
        .select('id,employee_id,label,status,created_at,last_used_at,employee:profiles!trusted_devices_employee_id_fkey(full_name)')
        .in('status', ['pending', 'approved']).order('created_at', { ascending: false })
      setAllDevices((all as unknown as Device[]) ?? [])
    }
  }, [])

  useEffect(() => { setDeviceKey(readDeviceKey()); setOnPhone(isPhone()) }, [])

  const registerPhone = async () => {
    if (approvedElse && !window.confirm(t('Your approved attendance phone is "{label}". Register THIS phone instead? Once the CEO approves it, the old phone stops working for attendance.', { label: approvedElse.label ?? '' }))) return
    setDevBusy(true); setDevMsg('')
    try {
      const secret = newSecret()
      const label = await phoneLabel()
      const { data, error } = await supabase.rpc('register_attendance_device', { p_secret: secret, p_label: label })
      if (error) throw new Error(friendly(error.message))
      const k = { id: data as string, secret }
      saveDeviceKey(k); setDeviceKey(k)
      setDevMsg(`✅ ${t('Sent to the CEO for approval. You can clock in from this phone once it is approved.')}`)
      if (userId) loadDevices(userId, isCeo)
    } catch (err: unknown) {
      setDevMsg(`❌ ${t(err instanceof Error ? err.message : 'Failed')}`)
    } finally { setDevBusy(false) }
  }

  const decideDevice = async (d: Device, s: 'approved' | 'rejected' | 'revoked') => {
    const who = d.employee?.full_name ?? 'this person'
    const q = s === 'approved' ? `Approve "${d.label}" as the attendance phone of ${who}? Any other phone of theirs stops working for attendance.`
      : s === 'revoked' ? `Remove "${d.label}" from ${who}? They cannot clock in until a new phone is approved.`
      : `Reject "${d.label}" from ${who}?`
    if (!window.confirm(q)) return
    const { error } = await supabase.rpc('decide_attendance_device', { p_id: d.id, p_status: s })
    setDevMsg(error ? `❌ ${friendly(error.message)}` : `✅ ${who}: phone ${s}`)
    if (userId) loadDevices(userId, true)
  }

  // Today's sessions (office staff: at most one; site / O&M staff: one per visit)
  const pastCurrent = pastOpen && isCurrentSession(pastOpen, today) ? pastOpen : null
  const pastForgot  = pastOpen && !pastCurrent ? pastOpen : null
  const openRec     = todayRecs.find(r => r.clock_in_time && !r.clock_out_time) ?? pastCurrent
  const lastRec     = todayRecs[todayRecs.length - 1] ?? null
  const todayRecord = openRec ?? lastRec
  const todayHours  = todayRecs.reduce((t, r) => t + Number(r.total_hours ?? 0), 0)
  const multi       = mode === 'field' || mode === 'anywhere'
  // Office staff: clock out for lunch and clock in again at the office (attendance_lunch_v1.sql)
  const breaksPerDay = Math.max(0, Math.min(3, Math.round(hours.breaks ?? 1)))
  const lunchMin     = hours.lunch ?? 60
  // The lunch break is counted from the clock-out: back by clock-out + the allowed minutes
  const backBy       = (out: string) => hmLabel(istMinutes(out) + lunchMin)
  const lunchText    = lunchMin % 60 === 0 ? t('{n} hr', { n: lunchMin / 60 }) : t('{n} min', { n: lunchMin })
  const nowIst       = istMinutes(new Date().toISOString())
  const onBreak      = !multi && !openRec && !!lastRec?.clock_out_time && lastRec.date === today
    && todayRecs.length <= breaksPerDay && nowIst < hm(hours.end)
  useEffect(() => { if (onBreak) setWorkType('office') }, [onBreak])

  useEffect(() => {
    if (!todayRecord?.clock_in_time || todayRecord.clock_out_time) return
    const tick = () => setElapsed(formatHHMM(differenceInMinutes(new Date(), new Date(todayRecord.clock_in_time))))
    tick()
    const interval = setInterval(tick, 30000)
    return () => clearInterval(interval)
  }, [todayRecord])

  const loadOffices = useCallback(async () => {
    const { data } = await supabase.from('office_locations').select('*').order('created_at')
    setOffices((data as Office[]) ?? [])
  }, [])

  const loadData = useCallback(async (uid: string) => {
    const [{ data: me }, { data: myProjects }, { data: todayAtt }, { data: hist }] = await Promise.all([
      supabase.from('profiles').select('*').eq('id', uid).single(),
      supabase.from('project_employees').select('projects(id,name,project_number)').eq('employee_id', uid).is('released_date', null),
      supabase.from('attendance').select(SELECT).eq('employee_id', uid).eq('date', today).order('clock_in_time'),
      supabase.from('attendance').select(SELECT).eq('employee_id', uid).order('date', { ascending: false }).order('clock_in_time', { ascending: false }).limit(20),
    ])
    if (me?.role) setRole(me.role)
    setAllocLevel(me?.allocation_level ?? null)
    setMonitor(!!me?.attendance_monitor)
    setVehicleKm(me?.vehicle_km === true)
    const m: Mode = me?.attendance_mode === 'field' ? 'field' : me?.attendance_mode === 'anywhere' ? 'anywhere' : 'office'
    setMode(m)
    if (m === 'field') setWorkType(w => w === 'office' ? 'site' : w)
    if (m === 'anywhere') setWorkType(w => w === 'office' ? 'anywhere' : w)
    loadDevices(uid, me?.role === 'admin')
    const proj = ((myProjects ?? []) as unknown as { projects: Project | null }[]).map(r => r.projects).filter(Boolean) as Project[]
    setProjects(proj)
    setTodayRecs((todayAtt as AttendanceRecord[]) ?? [])
    const { data: po } = await supabase.from('attendance').select(SELECT).eq('employee_id', uid).lt('date', today)
      .is('clock_out_time', null).order('clock_in_time', { ascending: false }).limit(1)
    setPastOpen(((po as AttendanceRecord[]) ?? [])[0] ?? null)
    setHistory((hist as AttendanceRecord[]) ?? [])
    // Service jobs given to this person (service_v1.sql); none before that update
    const { data: tk } = await supabase.from('service_tickets').select('id, ticket_number, customer_name, site_address, kind')
      .eq('assigned_to', uid).in('status', ['open', 'assigned', 'in_progress']).order('due_date')
    setTickets((tk as Ticket[]) ?? [])
    // For "Out on work": open leads and projects this person can see (the database limits the list)
    const [{ data: ld }, { data: pj }] = await Promise.all([
      supabase.from('quotation_requests').select('id, quotation_number, customer_name, city')
        .not('status', 'in', '(project_created,cancelled,rejected)').order('created_at', { ascending: false }).limit(300),
      supabase.from('projects').select('id, name, project_number').order('created_at', { ascending: false }).limit(300),
    ])
    setLeads((ld as Lead[]) ?? [])
    setAllProjects((pj as Project[]) ?? [])
    await loadOffices()
    const { data: oh } = await supabase.from('business_settings').select('data').eq('key', 'office_hours').maybeSingle()
    if (oh?.data) setHours({ start: String(oh.data.start ?? DEFAULT_HOURS.start), end: String(oh.data.end ?? DEFAULT_HOURS.end), grace: Number(oh.data.grace_minutes ?? DEFAULT_HOURS.grace), half: oh.data.half_day_at ? String(oh.data.half_day_at) : undefined,
      breaks: oh.data.breaks_per_day != null ? Number(oh.data.breaks_per_day) : undefined, lunch: oh.data.lunch_minutes != null ? Number(oh.data.lunch_minutes) : undefined })
    setPageLoading(false)
  }, [today, loadOffices, loadDevices])

  const loadTeam = useCallback(async (date: string) => {
    const [{ data: people }, { data: rows }] = await Promise.all([
      supabase.from('profiles').select('*').eq('status', 'active').neq('role', 'admin').order('full_name'),
      supabase.from('attendance').select(SELECT).eq('date', date).order('clock_in_time'),
    ])
    setStaff((people as Staff[]) ?? [])
    const list = (rows as AttendanceRecord[]) ?? []
    setTeamRows(list)
    setTeamAt(new Date())
    // Leave on that day (before the database update: nothing, the table still works)
    const { data: lv } = await supabase.rpc('team_leave_on', { p_date: date })
    const byP = new Map<string, LeaveDay[]>()
    for (const l of (lv as LeaveDay[] | null) ?? []) byP.set(l.employee_id, [...(byP.get(l.employee_id) ?? []), l])
    setTeamLeave(byP)
    // Late marks this month up to that day (not excused); nothing before the database update
    const { data: lm } = await supabase.from('attendance').select('employee_id').gt('late_minutes', 0).eq('late_excused', false)
      .gte('date', date.slice(0, 8) + '01').lte('date', date)
    const cnt: Record<string, number> = {}
    for (const r of (lm as { employee_id: string }[] | null) ?? []) cnt[r.employee_id] = (cnt[r.employee_id] ?? 0) + 1
    setMonthLate(cnt)
    const qids = Array.from(new Set(list.map(r => r.quotation_id).filter(Boolean))) as string[]
    if (qids.length) {
      const { data: qs } = await supabase.from('quotation_requests').select('id, customer_name').in('id', qids)
      setLeadNames(Object.fromEntries(((qs as { id: string; customer_name: string }[] | null) ?? []).map(q => [q.id, q.customer_name])))
    }
    const { data: fg } = await supabase.from('attendance').select(SELECT).lt('date', format(new Date(), 'yyyy-MM-dd'))
      .is('clock_out_time', null).order('clock_in_time')
    setForgotten((fg as AttendanceRecord[]) ?? [])
  }, [])

  useEffect(() => {
    supabase.auth.getUser().then(({ data: { user } }) => {
      if (!user) return
      setUserId(user.id)
      loadData(user.id)
    })
  }, [loadData])

  useEffect(() => { if (seesTeam) loadTeam(teamDate) }, [seesTeam, teamDate, loadTeam])
  useAutoRefresh(() => Promise.all([userId ? loadData(userId) : null, seesTeam ? loadTeam(teamDate) : null]))
  useEffect(() => {
    if (!seesTeam || teamDate !== format(new Date(), 'yyyy-MM-dd')) return
    const t = setInterval(() => { if (document.visibilityState === 'visible') loadTeam(teamDate) }, 120000)
    return () => clearInterval(t)
  }, [seesTeam, teamDate, loadTeam])
  const shiftDay = (n: number) => {
    const d = new Date(teamDate + 'T12:00:00'); d.setDate(d.getDate() + n)
    const v = format(d, 'yyyy-MM-dd')
    if (v <= format(new Date(), 'yyyy-MM-dd')) setTeamDate(v)
  }

  const say = (msg: string, type: 'success'|'error'|'info') => { setStatus(msg); setStatusType(type) }

  // Keeps the sign-in fresh: before clocking in / out, and whenever the phone comes back to this page
  const [signedOut, setSignedOut] = useState(false)
  const ensureSignedIn = async () => {
    const { data: { session } } = await supabase.auth.getSession()
    if (session && (session.expires_at ?? 0) * 1000 - Date.now() > 120_000) return true
    const { data, error } = await supabase.auth.refreshSession()
    const ok = !error && !!data.session
    if (!ok) setSignedOut(true)
    return ok
  }
  // Calls the database; if it refuses because the sign-in lapsed, refreshes once and tries again
  const rpcSignedIn = async (fn: string, args: Record<string, unknown>) => {
    let res = await supabase.rpc(fn, args)
    if (res.error && isAuthError(res.status, res.error.message)) {
      const { data } = await supabase.auth.refreshSession()
      if (data.session) res = await supabase.rpc(fn, args)
      if (res.error && isAuthError(res.status, res.error.message)) setSignedOut(true)
    }
    return res
  }
  const signInAgain = async () => {
    await supabase.auth.signOut({ scope: 'local' }).catch(() => {})
    window.location.href = '/staff/login?next=/staff/attendance'
  }
  useEffect(() => {
    const onShow = () => { if (document.visibilityState === 'visible') ensureSignedIn() }
    document.addEventListener('visibilitychange', onShow)
    window.addEventListener('pageshow', onShow)
    return () => { document.removeEventListener('visibilitychange', onShow); window.removeEventListener('pageshow', onShow) }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // A note is needed unless the session names a lead / project (and always for "Other work")
  const outsideNeedsNote = purpose === 'other' || (purpose === 'site_visit' ? !selectedLead : !outProject)

  const handleClockIn = async () => {
    if (workType === 'site' && !selectedProject) { say(t('Please select the project / site before clocking in.'), 'error'); return }
    if (workType === 'service' && !selectedTicket) { say(t('Choose the service job you are at.'), 'error'); return }
    if (workType === 'outside' && !purpose) { say(t('Choose what you are going out for.'), 'error'); return }
    if (workType === 'outside' && outsideNeedsNote && purposeNote.trim().length < 3) { say(t('Write where you are going and why.'), 'error'); return }
    if (workType === 'office' && activeOffices.length === 0) {
      say(t('The office location has not been set yet. Ask the CEO to set it (Attendance → Office location).'), 'error'); return
    }
    setLoading(true)
    say(t('Getting your GPS location… keep the phone still for a few seconds.'), 'info')
    try {
      if (!(await ensureSignedIn())) throw new Error(SIGNED_OUT)
      const fix = await getBestFix()
      if (workType === 'office') {
        const here = { lat: fix.latitude, lng: fix.longitude }
        const nearest = activeOffices.map(o => ({ o, d: distanceM(here, o) })).sort((a, b) => a.d - b.d)[0]
        if (nearest.d > nearest.o.radius_m + Math.min(fix.accuracy, 100)) {
          if (fix.accuracy >= COARSE_M) throw new Error(coarseHelp(fix.accuracy))
          throw new Error(t('You are about {d} m from {office} (GPS accuracy ±{acc} m). Office clock-in works within {r} m. Go to the office, or stand near a window / outside for a better signal, and try again.', { d: Math.round(nearest.d), office: nearest.o.name, acc: fix.accuracy, r: nearest.o.radius_m }))
        }
      }
      say(t('Capturing address…'), 'info')
      const address = await reverseGeocode(fix.latitude, fix.longitude)
      const { data: newId, error } = await rpcSignedIn('attendance_clock_in', {
        p_device:    deviceKey?.id ?? null,
        p_secret:    deviceKey?.secret ?? null,
        p_work_type: workType === 'office' ? 'office' : workType === 'outside' ? 'outside' : workType === 'anywhere' ? 'anywhere' : 'site',
        p_project:   workType === 'site' ? selectedProject : workType === 'outside' && purpose !== 'site_visit' && outProject ? outProject : null,
        p_lat:       fix.latitude,
        p_lng:       fix.longitude,
        p_accuracy:  fix.accuracy,
        p_address:   address,
        // only sent for a service job, so clock-in keeps working before service_v1.sql is run
        ...(workType === 'service' ? { p_ticket: selectedTicket } : {}),
        // only sent for "Out on work", so the other choices keep working before attendance_outside_v1.sql is run
        ...(workType === 'anywhere' ? { p_note: purposeNote.trim() || null } : {}),
        ...(workType === 'outside' ? {
          p_purpose: purpose, p_note: purposeNote.trim() || null,
          p_quotation: purpose === 'site_visit' && selectedLead ? selectedLead : null,
        } : {}),
      })
      if (error) throw new Error(friendly(error.message))
      const { data } = await supabase.from('attendance').select(SELECT).eq('id', newId as string).single()
      const rec = data as AttendanceRecord
      setTodayRecs(rs => [...rs.filter(r => r.id !== rec.id), rec])
      const late = Number(rec.late_minutes ?? 0)
      const prevOut = !multi ? todayRecs.filter(r => r.id !== rec.id && r.clock_out_time).map(r => r.clock_out_time!).sort().pop() : undefined
      const brk = prevOut ? Math.max(0, Math.round((new Date(rec.clock_in_time).getTime() - new Date(prevOut).getTime()) / 60000)) : 0
      say(t('Clocked in at {time}', { time: format(new Date(rec.clock_in_time), 'hh:mm a') })
        + (prevOut ? ` · ${t('welcome back, {brk} break', { brk: lateText(brk) })}${brk > lunchMin ? ` (${t('{over} over the {lunch}', { over: lateText(brk - lunchMin), lunch: lunchText })})` : ''}` : '')
        + (multi && (rec.session_no ?? 1) > 1 ? ` (${t('session {n}', { n: rec.session_no ?? 1 })})` : '')
        + (rec.work_type === 'office' && rec.clock_in_distance_m != null ? ` · ${t('{n} m from the office', { n: rec.clock_in_distance_m })}` : '')
        + (late > 0 ? ` · ${t('Late today by {late} (office starts {start}, on time until {until}).', { late: lateText(late), start: hmLabel(hm(hours.start)), until: hmLabel(hm(hours.start) + hours.grace) })}` : ''), late > 0 ? 'error' : 'success')
      if (seesTeam) loadTeam(teamDate)
      setPurpose(''); setPurposeNote(''); setSelectedLead(''); setOutProject('')
    } catch (err: unknown) {
      say(t(err instanceof Error ? err.message : 'Clock-in failed'), 'error')
    } finally {
      setLoading(false)
    }
  }

  const handleClockOut = async (km?: KmEntry) => {
    if (!openRec) return
    const breakLeft = !multi && todayRecs.length <= breaksPerDay
    // Vehicle km: the form below asks first (last clock-out of the day → vehicle and readings)
    if (vehicleKm && !km) { setKmAsk(true); return }
    if (!km && !window.confirm(multi
      ? t('Clock out of this session? You can clock in again when you reach the next site.')
      : breakLeft ? t('Clock out now?\n\nGoing for lunch: you have {lunch}, counted from now (back by {back}). Clock in again at the office when you are back.\nLeaving for the day: that is fine too.', { lunch: lunchText, back: hmLabel(nowIst + lunchMin) })
      : t('Clock out now? You cannot clock in again today.'))) return
    setLoading(true)
    say(t('Getting your GPS location…'), 'info')
    try {
      if (!(await ensureSignedIn())) throw new Error(SIGNED_OUT)
      let fix: Fix | null = null
      try { fix = await getBestFix() } catch (e) {
        if (!window.confirm(`${t(e instanceof Error ? e.message : 'No location')}\n\n${t('Clock out without location? It will be marked for the CEO to check.')}`)) throw e
      }
      const address = fix ? await reverseGeocode(fix.latitude, fix.longitude) : null
      const { data: recId, error } = await rpcSignedIn('attendance_clock_out', {
        p_device:   deviceKey?.id ?? null,
        p_secret:   deviceKey?.secret ?? null,
        p_lat:      fix?.latitude ?? null,
        p_lng:      fix?.longitude ?? null,
        p_accuracy: fix?.accuracy ?? null,
        p_address:  address,
        ...(vehicleKm && km ? { p_last: km.last, p_vehicle: km.vehicle ?? null, p_odo_start: km.start ?? null, p_odo_end: km.end ?? null,
          p_start_photo: km.startPhoto ?? null, p_end_photo: km.endPhoto ?? null } : {}),
      })
      if (error) throw new Error(friendly(error.message))
      setKmAsk(false)
      if (km?.last) setKmKey(k => k + 1)
      const { data } = await supabase.from('attendance').select(SELECT).eq('id', recId as string).single()
      const rec = data as AttendanceRecord
      setTodayRecs(rs => rs.map(r => r.id === rec.id ? rec : r))
      say(multi
        ? t('Clocked out. This session: {h} hrs. Clock in again at the next site.', { h: Number(rec.total_hours ?? 0).toFixed(1) })
        : breakLeft ? t('Clocked out at {time}. This session: {h} hrs. Enjoy your lunch — back by {back}, then clock in again at the office.', { time: fmtT(rec.clock_out_time!), h: Number(rec.total_hours ?? 0).toFixed(1), back: backBy(rec.clock_out_time!) })
        : t('Clocked out. Total: {h} hrs worked.', { h: Number(rec.total_hours ?? 0).toFixed(1) }), 'success')
      loadData(userId!)
      if (seesTeam) loadTeam(teamDate)
    } catch (err: unknown) {
      say(t(err instanceof Error ? err.message : 'Clock-out failed'), 'error')
    } finally {
      setLoading(false)
    }
  }

  // ── CEO: set a forgotten clock-out, or correct a wrong clock-in / clock-out (attendance_correct_v1.sql) ──
  const [fixMsg, setFixMsg] = useState('')
  const [fix, setFix] = useState<{ r: AttendanceRecord; who: string; inT: string; outT: string; nextDay: boolean; reason: string; err: string; busy: boolean } | null>(null)
  const istHM = (t: string) => new Date(t).toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  const istDay = (t: string) => new Date(t).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
  const fixClockOut = (r: AttendanceRecord, who: string) => setFix({
    r, who, inT: istHM(r.clock_in_time), outT: r.clock_out_time ? istHM(r.clock_out_time) : '',
    nextDay: !!r.clock_out_time && istDay(r.clock_out_time) > r.date, reason: '', err: '', busy: false,
  })
  const saveFix = async () => {
    if (!fix) return
    const { r, who } = fix
    const day = format(new Date(r.date + 'T12:00:00'), 'dd MMM')
    const err = (e: string) => setFix(f => f && { ...f, err: e, busy: false })
    if (!/^\d{2}:\d{2}$/.test(fix.inT)) return err('Enter the clock-in time.')
    if (!/^\d{2}:\d{2}$/.test(fix.outT)) return err('Enter the clock-out time.')
    const inAt = new Date(`${r.date}T${fix.inT}:00+05:30`)
    const outDate = fix.nextDay ? format(new Date(new Date(r.date + 'T12:00:00').getTime() + 86400000), 'yyyy-MM-dd') : r.date
    const outAt = new Date(`${outDate}T${fix.outT}:00+05:30`)
    const inChanged = inAt.getTime() !== new Date(r.clock_in_time).getTime()
    const outChanged = !r.clock_out_time || outAt.getTime() !== new Date(r.clock_out_time).getTime()
    if (!inChanged && !outChanged) return err('Nothing changed.')
    if (outAt <= inAt) return err(`The clock-out must be after the clock-in (${fix.inT}). If they left after midnight, tick "next day".`)
    if (outAt.getTime() > Date.now() + 60000) return err('That time has not happened yet.')
    if ((inChanged || r.clock_out_time) && fix.reason.trim().length < 3) return err('Say why the time is corrected (they will see it).')
    setFix(f => f && { ...f, err: '', busy: true })
    const { error } = await supabase.rpc('correct_attendance', {
      p_id: r.id, p_clock_in: inAt.toISOString(), p_clock_out: outAt.toISOString(), p_reason: fix.reason.trim() || null })
    if (error && /correct_attendance|schema cache|does not exist/i.test(error.message)) {
      // The database update has not been run yet: a forgotten clock-out can still be filled the old way
      if (!r.clock_out_time && !inChanged) {
        const { error: e2 } = await supabase.from('attendance').update({ clock_out_time: outAt.toISOString() }).eq('id', r.id)
        if (e2) return err(e2.message)
      } else return err('Correcting a time needs the database update (RUN-IN-SUPABASE.sql, attendance_correct_v1). Run it in Supabase first.')
    } else if (error) return err(error.message.replace(/^.*?: /, ''))
    const hrs = ((outAt.getTime() - inAt.getTime()) / 3600000).toFixed(1)
    setFixMsg(`✅ ${who}, ${day}: ${format(inAt, 'hh:mm a')} → ${format(outAt, 'hh:mm a')}${fix.nextDay ? ' (next day)' : ''} · ${hrs} h${r.clock_out_time || inChanged ? ` · ${who.split(' ')[0]} has been notified` : ''}`)
    setFix(null)
    loadTeam(teamDate)
  }

  // CEO: remove a session clocked by mistake (remove_attendance, attendance_manual_v1.sql)
  const removeFix = async () => {
    if (!fix) return
    const { r, who } = fix
    if (fix.reason.trim().length < 5) { setFix(f => f && { ...f, err: 'Write why this session is removed in "Reason" (e.g. "Clocked in again by mistake").' }); return }
    if (!window.confirm(`Remove ${who}'s session on ${format(new Date(r.date + 'T12:00:00'), 'dd MMM')} (in at ${fmtT(r.clock_in_time)})? The old times stay in the audit log.`)) return
    setFix(f => f && { ...f, err: '', busy: true })
    const { error } = await supabase.rpc('remove_attendance', { p_id: r.id, p_reason: fix.reason.trim() })
    if (error) {
      const m = /remove_attendance|schema cache|does not exist/i.test(error.message) ? 'Removing a session needs the database update (RUN-IN-SUPABASE.sql). Run it in Supabase first.' : error.message
      setFix(f => f && { ...f, err: m, busy: false }); return
    }
    setFixMsg(`✅ ${who}: session on ${format(new Date(r.date + 'T12:00:00'), 'dd MMM')} removed · ${who.split(' ')[0]} has been notified`)
    setFix(null)
    loadTeam(teamDate)
  }

  // ── CEO: excuse a late mark (attendance_late_v1.sql) ──
  const excuseLate = async (r: AttendanceRecord, who: string) => {
    if (r.late_excused) {
      if (!window.confirm(`Take back the excuse for ${who}? The late mark counts again.`)) return
      const { error } = await supabase.rpc('excuse_late', { p_attendance: r.id, p_excused: false, p_note: null })
      setLateMsg(error ? `❌ ${error.message}` : `${who}: late mark counts again`)
    } else {
      const note = window.prompt(`Excuse the late mark of ${who} (${lateText(Number(r.late_minutes))} late)?\n\nReason (they will see it), e.g. "EB office visit first":`)
      if (!note) return
      const { error } = await supabase.rpc('excuse_late', { p_attendance: r.id, p_excused: true, p_note: note })
      setLateMsg(error ? `❌ ${error.message}` : `✅ ${who}: late mark excused`)
    }
    loadTeam(teamDate)
  }

  // ── CEO: attendance type per person ──
  const changeMode = async (p: Staff, m: Mode) => {
    const { error } = await supabase.from('profiles').update({ attendance_mode: m }).eq('id', p.id)
    if (error) setModeMsg(/attendance_mode|schema cache/i.test(error.message)
      ? '❌ The database update for site / O&M attendance has not been run yet (supabase/attendance_multi_v1.sql).' : `❌ ${error.message}`)
    else setModeMsg(`✅ ${p.full_name}: ${m === 'field' ? 'can clock in and out several times a day' : m === 'anywhere' ? 'can clock in from anywhere (location recorded, no distance limit), several times a day' : breaksPerDay > 0 ? `clocks in at the office, with ${breaksPerDay} lunch break${breaksPerDay > 1 ? 's' : ''} a day` : 'clocks in once a day'}`)
    loadTeam(teamDate)
  }

  // ── CEO: office location ──
  const saveOffice = async (lat: number, lng: number, existing?: Office) => {
    if (existing) {
      const { error } = await supabase.from('office_locations').update({ lat, lng, updated_at: new Date().toISOString() }).eq('id', existing.id)
      if (error) throw new Error(friendly(error.message))
      setOfficeMsg(`✅ ${existing.name} moved to ${lat.toFixed(6)}, ${lng.toFixed(6)}`)
    } else {
      const name = window.prompt('Name of this office:', activeOffices.length ? 'Branch office' : 'Head office')
      if (!name) { setOfficeMsg(''); return }
      const { error } = await supabase.from('office_locations').insert({ name, lat, lng, radius_m: 200, created_by: userId })
      if (error) throw new Error(friendly(error.message))
      setOfficeMsg(`✅ ${name} saved. Staff can now clock in within 200 m of it.`)
    }
    await loadOffices()
  }

  const officeHere = async (existing?: Office) => {
    setOfficeBusy(true); setOfficeMsg('Getting your GPS location… stand still for a few seconds.')
    try {
      const fix = await getBestFix()
      if (fix.accuracy > 60 && !window.confirm(`GPS accuracy is only ±${fix.accuracy} m right now. Save anyway? (Standing near a window or just outside the door gives a better reading.)`)) {
        setOfficeMsg(''); return
      }
      await saveOffice(fix.latitude, fix.longitude, existing)
    } catch (err: unknown) {
      setOfficeMsg(`❌ ${err instanceof Error ? err.message : 'Failed'}`)
    } finally { setOfficeBusy(false) }
  }

  const officeManual = async () => {
    const m = manual.match(/(-?\d{1,2}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)/)
    if (!m) { setOfficeMsg('❌ Paste the coordinates like 11.958123, 79.812345 (Google Maps: long-press the office → copy the numbers shown).'); return }
    setOfficeBusy(true)
    try { await saveOffice(parseFloat(m[1]), parseFloat(m[2])); setManual('') }
    catch (err: unknown) { setOfficeMsg(`❌ ${err instanceof Error ? err.message : 'Failed'}`) }
    finally { setOfficeBusy(false) }
  }

  const setRadius = async (o: Office, radius: number) => {
    if (!Number.isFinite(radius) || radius < 30 || radius > 5000) { setOfficeMsg('❌ Radius must be between 30 and 5000 metres.'); return }
    const { error } = await supabase.from('office_locations').update({ radius_m: Math.round(radius), updated_at: new Date().toISOString() }).eq('id', o.id)
    setOfficeMsg(error ? `❌ ${friendly(error.message)}` : `✅ ${o.name}: clock-in allowed within ${Math.round(radius)} m`)
    loadOffices()
  }

  const removeOffice = async (o: Office) => {
    if (!window.confirm(`Remove ${o.name}? Staff will no longer be able to clock in there.`)) return
    const { error } = await supabase.from('office_locations').update({ active: false }).eq('id', o.id)
    setOfficeMsg(error ? `❌ ${friendly(error.message)}` : `${o.name} removed`)
    loadOffices()
  }

  const isClockedIn  = !!openRec
  // Office staff: the day is complete after the last allowed clock-out (or after closing time).
  // Site / O&M staff can always start another session.
  const isClockedOut = !openRec && !multi && !!lastRec?.clock_out_time && !onBreak
  const leadName = (id?: string | null) => (id && leadNames[id]) || leads.find(x => x.id === id)?.customer_name || t('lead')
  const placeOf = (r: AttendanceRecord) =>
    r.work_type === 'office' ? `🏢 ${r.office_locations?.name ?? t('Office')}`
      : r.work_type === 'anywhere' ? `📍 ${r.purpose_note || (r.clock_in_address ? r.clock_in_address.split(',').slice(0, 2).join(',') : t('Anywhere'))}`
      : r.work_type === 'outside' ? `🚗 ${t(purposeLabel(r.purpose))}${r.quotation_id ? ' · ' + leadName(r.quotation_id) : ''}${r.projects?.name ? ' · ' + r.projects.name : ''}${r.purpose_note ? ' · ' + r.purpose_note : ''}`
      : r.service_ticket_id ? `🔧 ${t('Service job')}${r.projects?.name ? ' · ' + r.projects.name : ''}` : (r.projects?.name ?? '—')

  if (pageLoading) {
    return (
      <div className="flex items-center justify-center h-screen">
        <div className="w-8 h-8 border-2 border-green-500 border-t-transparent rounded-full animate-spin" />
      </div>
    )
  }

  const byEmp = new Map<string, AttendanceRecord[]>()
  for (const r of teamRows) byEmp.set(r.employee_id, [...(byEmp.get(r.employee_id) ?? []), r])
  const endMin     = hm(hours.end)
  const LEAVE_LABEL: Record<string, string> = { casual: 'Casual leave', sick: 'Sick leave', earned: 'Earned leave', absence: 'Absent (recorded)', permission: 'Permission' }
  const halfMin = hours.half ? hm(hours.half) : Math.round((hm(hours.start) + hm(hours.end)) / 2)
  const leaveText = (l: LeaveDay) => l.type === 'permission' ? `${t('Permission')} ${t12(l.perm_from)} – ${t12(l.perm_to)}`
    : `${t(LEAVE_LABEL[l.type] ?? 'Leave')}${l.duration === 'half' ? ` · ${t(l.half_session === 'first' ? 'half day, morning' : 'half day, afternoon')}` : ''}`
  const leaveChips = (id: string) => (teamLeave.get(id) ?? []).map((l, i) => (
    <span key={i} className={`inline-block mt-1 mr-1 text-[11px] rounded-full px-2 py-0.5 ${l.type === 'permission' ? 'bg-violet-50 text-violet-700' : l.type === 'absence' ? 'bg-red-50 text-red-700' : 'bg-blue-50 text-blue-700'}`}>
      {leaveText(l)}{l.status === 'approved' ? '' : ` · ${t(l.status === 'sr_approved' ? 'forwarded, with the CEO' : 'with the Sr Admin Manager')}`}</span>))
  // When the person's day ends (for "left early"): an approved afternoon half day or a permission to the close
  const endFor = (id: string) => {
    let e = endMin
    for (const l of teamLeave.get(id) ?? []) {
      if (l.status !== 'approved') continue
      if (l.duration === 'half' && l.half_session === 'second') e = Math.min(e, halfMin)
      if (l.type === 'permission' && l.perm_from && l.perm_to && hm(l.perm_to) >= endMin) e = Math.min(e, hm(l.perm_from))
    }
    return e
  }
  const fullDayOff = (id: string) => (teamLeave.get(id) ?? []).some(l => l.type !== 'permission')
  const teamIn     = staff.filter(p => (byEmp.get(p.id) ?? []).some(r => !r.clock_out_time && isCurrentSession(r, today))).length
  const teamCame   = staff.filter(p => byEmp.has(p.id)).length
  const teamOnLeave = staff.filter(p => !byEmp.has(p.id) && fullDayOff(p.id)).length
  const teamPerm    = staff.filter(p => (teamLeave.get(p.id) ?? []).some(l => l.type === 'permission' || l.duration === 'half')).length
  const teamForgot = staff.filter(p => (byEmp.get(p.id) ?? []).some(r => !r.clock_out_time && !isCurrentSession(r, today))).length
  const teamNotIn  = staff.length - teamCame - teamOnLeave
  // Office staff out between sessions today (lunch / break), with how long so far
  const breakSince = (p: Staff): string | null => {
    const rs = byEmp.get(p.id) ?? []
    if (teamDate !== today || (p.attendance_mode ?? 'office') !== 'office' || !rs.length || rs.length > breaksPerDay) return null
    if (!rs.every(r => r.clock_out_time) || nowIst >= endFor(p.id)) return null
    return rs[rs.length - 1].clock_out_time!
  }
  const teamBreak  = staff.filter(p => breakSince(p)).length
  const teamLate   = staff.filter(p => (byEmp.get(p.id) ?? []).some(r => Number(r.late_minutes ?? 0) > 0 && !r.late_excused)).length
  const myLate     = todayRecs.find(r => (r.session_no ?? 1) === 1 && Number(r.late_minutes ?? 0) > 0)
  const runFor = (r: AttendanceRecord) => formatHHMM(Math.max(0, differenceInMinutes(new Date(), new Date(r.clock_in_time))))

  return (
    <div className="flex flex-col min-h-screen bg-slate-50">
      <Header title="Attendance" subtitle={isCeo ? 'Team attendance, phones and office location' : 'GPS Clock-In / Clock-Out'} />

      <div className="flex-1 p-4 sm:p-6 max-w-4xl mx-auto w-full space-y-6">

        {/* Trusted phone */}
        {phoneState !== 'ceo' && (
          <div className={`rounded-2xl border p-4 flex items-start gap-3 ${
            phoneState === 'approved' ? 'bg-green-50 border-green-100' : phoneState === 'pending' ? 'bg-blue-50 border-blue-100' : 'bg-amber-50 border-amber-200'}`}>
            <Smartphone size={22} className={`shrink-0 mt-0.5 ${phoneState === 'approved' ? 'text-green-600' : phoneState === 'pending' ? 'text-blue-600' : 'text-amber-600'}`} />
            <div className="flex-1 text-sm space-y-2">
              {phoneState === 'approved' && (
                <p className="text-green-800"><b>{t('This is your approved attendance phone')}</b> ({thisDevice?.label}).</p>
              )}
              {phoneState === 'pending' && (
                <p className="text-blue-800"><b>{t('Waiting for the CEO to approve this phone')}</b> ({thisDevice?.label}). {t('You can clock in here once it is approved.')}</p>
              )}
              {phoneState === 'computer' && (
                <p className="text-amber-800"><b>{t('Attendance can only be marked from your registered mobile phone.')}</b> {t('Open the CRM on your phone to clock in or out.')}</p>
              )}
              {phoneState === 'none' && (<>
                <p className="text-amber-800">
                  <b>{t(approvedElse ? 'This is not your approved attendance phone.' : 'Register this phone for attendance.')}</b>{' '}
                  {approvedElse
                    ? t('Your approved phone is "{label}". If you changed phones, register this one and the CEO will approve it.', { label: approvedElse.label ?? '' })
                    : t('You can only clock in from one phone, approved by the CEO. Do this on the phone you carry to work every day.')}
                </p>
                <button onClick={registerPhone} disabled={devBusy}
                  className="px-4 py-2 bg-green-600 text-white rounded-lg text-sm font-semibold hover:bg-green-700 disabled:opacity-50">
                  {t(devBusy ? 'Registering…' : 'Register this phone')}
                </button>
                <p className="text-xs text-amber-700">{t('Always open the CRM in the same browser on this phone. Clearing the browser’s history / website data means registering again.')}</p>
              </>)}
              {devMsg && !isCeo && <p className="text-slate-700">{devMsg}</p>}
            </div>
          </div>
        )}

        {!isCeo && pastForgot && (
          <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900 flex gap-3">
            <AlertTriangle size={20} className="shrink-0 text-amber-600 mt-0.5" />
            <p>
              <b>{t('You did not clock out on {day}', { day: format(new Date(pastForgot.date + 'T12:00:00'), 'dd MMM', { locale: dfLocale }) })}</b> ({t('clocked in at {time}', { time: fmtT(pastForgot.clock_in_time) })}).
              {' '}{t('The CEO has been told and will set the time you left. You can clock in for today as normal.')}
            </p>
          </div>
        )}

        {/* Clock-in card (staff only: the CEO does not clock in) */}
        {!isCeo && (
        <div className="bg-white rounded-2xl border border-slate-100 shadow-sm overflow-hidden">
          <div className={`p-4 flex items-center gap-3 ${isClockedIn ? 'bg-green-600' : isClockedOut ? 'bg-slate-700' : 'bg-amber-500'}`}>
            <MapPin size={20} className="text-white shrink-0" />
            <div>
              <p className="text-white font-semibold text-sm">
                {isClockedIn ? `${t('Clocked In')}${multi ? ` · ${t('session {n}', { n: openRec!.session_no ?? 1 })}` : ''} — ${t('{time} so far', { time: elapsed || '…' })}`
                  : isClockedOut ? t('Day Complete — {h} hrs worked', { h: todayHours.toFixed(1) })
                  : onBreak ? t('On a break · {h} hrs worked so far today', { h: todayHours.toFixed(1) })
                  : multi && todayRecs.length ? t('Not clocked in · {h} hrs today in {n} session(s)', { h: todayHours.toFixed(1), n: todayRecs.length })
                  : t('Not Clocked In Today')}
              </p>
              <p className="text-white/70 text-xs">
                {isClockedIn ? `${t('Since {time}', { time: fmtT(openRec!.clock_in_time) })} · ${placeOf(openRec!)}`
                  : isClockedOut ? `${fmtT(lastRec!.clock_in_time)} → ${fmtT(lastRec!.clock_out_time!)}`
                  : onBreak ? (nowIst - istMinutes(lastRec!.clock_out_time!) > lunchMin
                      ? t('Out since {time} · {over} past your {lunch} lunch — clock in at the office', { time: fmtT(lastRec!.clock_out_time!), over: lateText(nowIst - istMinutes(lastRec!.clock_out_time!) - lunchMin), lunch: lunchText })
                      : t('Out at {time} · {lunch} lunch, back by {back}', { time: fmtT(lastRec!.clock_out_time!), lunch: lunchText, back: backBy(lastRec!.clock_out_time!) }))
                  : multi && todayRecs.length ? t('Clock in again when you reach the next site')
                  : format(new Date(), 'EEEE, dd MMMM yyyy', { locale: dfLocale })}
              </p>
            </div>
          </div>

          <div className="p-6 space-y-5">
            {myLate && (
              <p className={`text-sm rounded-xl p-3 border ${myLate.late_excused ? 'bg-slate-50 border-slate-100 text-slate-600' : 'bg-red-50 border-red-100 text-red-700'}`}>
                {myLate.late_excused
                  ? <>{t('Late today')} ({lateText(Number(myLate.late_minutes))}) · <b>{t('excused')}</b>{myLate.late_excuse_note ? `: ${myLate.late_excuse_note}` : ''}</>
                  : <><b>{t('Late today')}</b> {t('by {late}: clocked in at {time}, office starts {start} (on time until {until}).', { late: lateText(Number(myLate.late_minutes)), time: fmtT(myLate.clock_in_time), start: hmLabel(hm(hours.start)), until: hmLabel(hm(hours.start) + hours.grace) })}</>}
              </p>
            )}
            {!isClockedOut && (
              <>
                {!isClockedIn && (
                  <>
                    <div>
                      <p className="block text-sm font-medium text-slate-700 mb-1.5">{t(onBreak ? 'Back from your break? Clock in again at the office' : multi && todayRecs.length ? 'Where are you now?' : 'Where are you working today?')}</p>
                      <div className={`grid gap-2 grid-cols-2 ${(tickets.length ? 1 : 0) + (mode === 'anywhere' ? 1 : 0) === 1 ? 'sm:grid-cols-4' : (tickets.length && mode === 'anywhere') ? 'sm:grid-cols-5' : 'sm:grid-cols-3'}`}>
                        {([...(mode === 'anywhere' ? [['anywhere', 'Where I am now', MapPin]] as const : []), ['office', 'At the office', Building2], ['site', 'Project site', HardHat], ['outside', 'Out on work', Car], ...(tickets.length ? [['service', 'Service job', Wrench]] as const : [])] as const).filter(([v]) => !onBreak || v === 'office').map(([v, label, Icon]) => (
                          <button key={v} type="button" onClick={() => { setWorkType(v); setStatus('') }}
                            className={`flex items-center justify-center gap-2 py-3 rounded-xl border text-sm font-semibold transition ${
                              workType === v ? 'border-green-600 bg-green-50 text-green-800' : 'border-slate-200 text-slate-600 hover:bg-slate-50'}`}>
                            <Icon size={18} /> {t(label)}
                          </button>
                        ))}
                      </div>
                    </div>

                    {workType === 'anywhere' ? (
                      <div className="space-y-2">
                        <label htmlFor="anywhere-note" className="block text-sm font-medium text-slate-700">{t('Where / what are you working on?')} <span className="text-slate-400 font-normal">({t('optional')})</span></label>
                        <input id="anywhere-note" value={purposeNote} onChange={e => setPurposeNote(e.target.value)} maxLength={300}
                          placeholder={t('e.g. Villianur site, then supplier visit')}
                          className="w-full px-4 py-2.5 border border-slate-200 rounded-xl text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-green-500" />
                        <p className="text-xs text-slate-500 bg-slate-50 border border-slate-100 rounded-lg p-3">
                          📍 {t('You can clock in from any place. Your GPS location and address are saved with the time, so the CEO can see where you were. Clock out when you finish; you can clock in again later today.')}
                        </p>
                      </div>
                    ) : workType === 'outside' ? (
                      <div className="space-y-3">
                        <div>
                          <p className="block text-sm font-medium text-slate-700 mb-1.5">{t('Going out for')} <span className="text-red-500">*</span></p>
                          <div className="flex flex-wrap gap-2">
                            {PURPOSES.map(([k, label]) => (
                              <button key={k} type="button" onClick={() => { setPurpose(k); setStatus('') }}
                                className={`px-3 py-2 rounded-lg border text-sm font-medium ${purpose === k ? 'border-green-600 bg-green-50 text-green-800' : 'border-slate-200 text-slate-600 hover:bg-slate-50'}`}>
                                {t(label)}
                              </button>
                            ))}
                          </div>
                        </div>
                        {purpose === 'site_visit' && (
                          <div>
                            <label className="block text-sm font-medium text-slate-700 mb-1.5">{t('For which lead?')} <span className="text-slate-400 font-normal">({t('optional')})</span></label>
                            <select value={selectedLead} onChange={e => setSelectedLead(e.target.value)}
                              className="w-full px-4 py-2.5 border border-slate-200 rounded-xl text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-green-500 bg-white">
                              <option value="">— {t('Not in the list / new customer')} —</option>
                              {leads.map(l => <option key={l.id} value={l.id}>{l.customer_name}{l.city ? ' · ' + l.city : ''}{l.quotation_number ? ' · ' + l.quotation_number : ''}</option>)}
                            </select>
                          </div>
                        )}
                        {purpose && purpose !== 'site_visit' && purpose !== 'other' && allProjects.length > 0 && (
                          <div>
                            <label className="block text-sm font-medium text-slate-700 mb-1.5">{t('For which project?')} <span className="text-slate-400 font-normal">({t('optional')})</span></label>
                            <select value={outProject} onChange={e => setOutProject(e.target.value)}
                              className="w-full px-4 py-2.5 border border-slate-200 rounded-xl text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-green-500 bg-white">
                              <option value="">— {t('General / several projects')} —</option>
                              {allProjects.map(p => <option key={p.id} value={p.id}>{p.project_number} — {p.name}</option>)}
                            </select>
                          </div>
                        )}
                        {purpose && (
                          <div>
                            <label className="block text-sm font-medium text-slate-700 mb-1.5">
                              {t('Where and what')} {outsideNeedsNote ? <span className="text-red-500">*</span> : <span className="text-slate-400 font-normal">({t('optional')})</span>}
                            </label>
                            <input value={purposeNote} onChange={e => setPurposeNote(e.target.value)} maxLength={300}
                              placeholder={t(purpose === 'eb_office' ? 'e.g. EB Lawspet – net meter file of Ravi' : purpose === 'site_visit' ? 'e.g. Survey at Muthialpet, new enquiry' : 'e.g. Inverter pickup from supplier, Villianur')}
                              className="w-full px-4 py-2.5 border border-slate-200 rounded-xl text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-green-500" />
                          </div>
                        )}
                        <p className="text-xs text-slate-500">{t(multi ? 'Your GPS location is recorded at clock-in and clock-out. Clock out when this work is done, then clock in again at the next place.' : 'Your GPS location is recorded at clock-in and clock-out. Clock out when this work is done.')}</p>
                        {!multi && <p className="text-xs text-amber-700 bg-amber-50 border border-amber-100 rounded-lg p-2">{t(breaksPerDay > 0 ? 'After you clock out of this, you can clock in again only at the office (e.g. after lunch).' : 'Your attendance is once a day, so this will be your only session today.')} {t('If you move between the office and outside work, ask the CEO to set your attendance type to “Field · several a day”.')}</p>}
                      </div>
                    ) : workType === 'service' ? (
                      <div>
                        <label className="block text-sm font-medium text-slate-700 mb-1.5">{t('Which service job?')} <span className="text-red-500">*</span></label>
                        <select value={selectedTicket} onChange={e => setSelectedTicket(e.target.value)}
                          className="w-full px-4 py-2.5 border border-slate-200 rounded-xl text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-green-500 bg-white">
                          <option value="">— {t('Choose the job')} —</option>
                          {tickets.map(k => <option key={k.id} value={k.id}>{k.ticket_number} · {k.customer_name}{k.site_address ? ' · ' + k.site_address.slice(0, 40) : ''}</option>)}
                        </select>
                        <p className="text-xs text-slate-500 mt-1">{t('Your time here is counted on this job. Clock out when you leave the customer.')}</p>
                      </div>
                    ) : workType === 'office' ? (
                      activeOffices.length === 0 ? (
                        <p className="text-sm text-amber-700 bg-amber-50 border border-amber-100 rounded-lg p-3">
                          ⚠ {t('The office location has not been set yet.')} {t(isCeo ? 'Set it below in “Office location” (do it while you are at the office).' : 'Ask the CEO to set it.')}
                        </p>
                      ) : (
                        <p className="text-xs text-slate-500 bg-slate-50 border border-slate-100 rounded-lg p-3">
                          {t('You must be at the office to clock in:')} {activeOffices.map(o => `${o.name} (${t('within {n} m', { n: o.radius_m })})`).join(', ')}.
                        </p>
                      )
                    ) : (
                      <div>
                        <label className="block text-sm font-medium text-slate-700 mb-1.5">{t('Select Project / Site')} <span className="text-red-500">*</span></label>
                        {projects.length === 0 ? (
                          <p className="text-sm text-amber-600 bg-amber-50 border border-amber-100 rounded-lg p-3">
                            ⚠ {t('You are not assigned to any project. Choose “At the office”, or ask your manager to assign you.')}
                          </p>
                        ) : (
                          <select value={selectedProject} onChange={e => setSelectedProject(e.target.value)}
                            className="w-full px-4 py-2.5 border border-slate-200 rounded-xl text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-green-500 bg-white">
                            <option value="">— {t('Choose project/site')} —</option>
                            {projects.map(p => <option key={p.id} value={p.id}>{p.project_number} — {p.name}</option>)}
                          </select>
                        )}
                      </div>
                    )}
                  </>
                )}

                {isClockedIn && openRec?.clock_in_address && (
                  <div className="bg-green-50 border border-green-100 rounded-xl p-4">
                    <p className="text-sm text-green-800 font-medium">{placeOf(openRec)}</p>
                    <p className="text-xs text-green-600 mt-1 flex items-start gap-1">
                      <MapPin size={10} className="mt-0.5 shrink-0" /> {openRec.clock_in_address}
                    </p>
                  </div>
                )}

                {(multi || todayRecs.length > 1 || onBreak) && todayRecs.length > 0 && (
                  <div className="border border-slate-100 rounded-xl divide-y divide-slate-50">
                    <p className="px-4 py-2 text-xs font-semibold text-slate-500 uppercase tracking-wide">{t('Today’s sessions')}</p>
                    {todayRecs.map(r => (
                      <div key={r.id} className="px-4 py-2 flex items-center justify-between gap-3 text-sm">
                        <div className="min-w-0">
                          <p className="text-slate-800 truncate">{r.session_no ?? 1}. {placeOf(r)}</p>
                          <p className="text-xs text-slate-500">{fmtT(r.clock_in_time)} → {r.clock_out_time ? fmtT(r.clock_out_time) : <span className="text-amber-600">{t('now')}</span>}</p>
                        </div>
                        <span className="font-semibold text-slate-700 shrink-0">{r.total_hours != null ? `${Number(r.total_hours).toFixed(1)}h` : '…'}</span>
                      </div>
                    ))}
                  </div>
                )}

                {status && (
                  <div className={`flex items-start gap-2 p-3 rounded-xl text-sm ${
                    statusType === 'success' ? 'bg-green-50 text-green-700 border border-green-100'
                    : statusType === 'error' ? 'bg-red-50 text-red-700 border border-red-100'
                    : 'bg-blue-50 text-blue-700 border border-blue-100'}`}>
                    <span className="mt-0.5 shrink-0">
                      {statusType === 'success' ? <CheckCircle size={16} /> : statusType === 'error' ? <AlertTriangle size={16} /> : <Clock size={16} />}
                    </span>
                    {t(status)}
                  </div>
                )}
                {signedOut && (
                  <button onClick={signInAgain}
                    className="w-full py-3 rounded-xl text-sm font-semibold bg-slate-900 text-white hover:bg-slate-800">
                    {t('Sign in again')}
                  </button>
                )}

                {vehicleKm && !kmAsk && (
                  <VehicleKmMorning userId={userId} clockedInToday={todayRecs.some(r => !!r.clock_in_time)} refreshKey={kmKey} />
                )}
                {isClockedIn && kmAsk && (
                  <VehicleKmClockOut userId={userId} busy={loading}
                    askLast={multi || todayRecs.length <= breaksPerDay}
                    nextLabel={multi ? 'No, going to the next site' : 'No, going for lunch'}
                    onDone={km => handleClockOut(km)} onCancel={() => setKmAsk(false)} />
                )}
                {!(isClockedIn && kmAsk) && <button
                  onClick={isClockedIn ? () => handleClockOut() : handleClockIn}
                  disabled={loading || !canClock || (!isClockedIn && workType === 'site' && !selectedProject) || (!isClockedIn && workType === 'service' && !selectedTicket) || (!isClockedIn && workType === 'outside' && (!purpose || (outsideNeedsNote && purposeNote.trim().length < 3))) || (!isClockedIn && workType === 'office' && activeOffices.length === 0)}
                  className={`w-full py-4 rounded-xl font-bold text-white text-lg transition-all disabled:opacity-50 flex items-center justify-center gap-3 shadow-lg ${
                    isClockedIn ? 'bg-red-500 hover:bg-red-600 shadow-red-200' : 'bg-green-600 hover:bg-green-700 shadow-green-200'}`}>
                  {loading ? <div className="w-6 h-6 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                    : isClockedIn ? <><LogOut size={22} /> {t('Clock Out')}</> : <><LogIn size={22} /> {t('Clock In')}</>}
                </button>}
                {vehicleKm && <VehicleKmMissing userId={userId} refreshKey={kmKey} />}

                <p className="text-xs text-slate-400 text-center">📍 {t('Your GPS location is recorded when you clock in and out. Allow “Location” when the phone asks.')}</p>
                <p className="text-xs text-slate-500 text-center">🕘 {t('Office hours')} {hmLabel(hm(hours.start))} – {hmLabel(hm(hours.end))} · {t('on time until')} {hmLabel(hm(hours.start) + hours.grace)}</p>
              </>
            )}

            {isClockedOut && (
              <div className="text-center py-4">
                <CheckCircle size={40} className="text-green-500 mx-auto mb-3" />
                <p className="text-slate-800 font-semibold">{t('Great work today!')}</p>
                <p className="text-slate-500 text-sm mt-1">
                  {t('You worked')} <strong>{t('{h} hours', { h: todayHours.toFixed(1) })}</strong> · {placeOf(lastRec!)}
                </p>
                {status && <p className="text-green-600 text-sm mt-2">{t(status)}</p>}
              </div>
            )}
          </div>
        </div>

        )}

        {/* CEO: sessions nobody clocked out of */}
        {isCeo && forgotten.length > 0 && (
          <div className="bg-amber-50 rounded-xl border border-amber-200 p-4 space-y-2">
            <h3 className="font-semibold text-amber-900 text-sm flex items-center gap-2"><AlertTriangle size={16} /> {t('Forgot to clock out')}</h3>
            {forgotten.map(r => {
              const who = staff.find(p => p.id === r.employee_id)?.full_name ?? 'Staff'
              return (
                <div key={r.id} className="flex flex-wrap items-center justify-between gap-2 bg-white rounded-lg border border-amber-100 px-3 py-2 text-sm">
                  <span><b>{who}</b> · {format(new Date(r.date + 'T12:00:00'), 'dd MMM', { locale: dfLocale })} · {t('clocked in at {time}', { time: fmtT(r.clock_in_time) })} · {placeOf(r)}</span>
                  <button onClick={() => fixClockOut(r, who)} className="px-3 py-1.5 bg-amber-600 text-white rounded-lg text-xs font-semibold hover:bg-amber-700">{t('Set clock-out time')}</button>
                </div>
              )
            })}
          </div>
        )}
        {isCeo && fixMsg && (
          <div className="flex items-start justify-between gap-2 bg-white rounded-xl border border-slate-200 px-4 py-3 text-sm text-slate-700">
            <span>{fixMsg}</span><button onClick={() => setFixMsg('')} aria-label="Close" className="text-slate-400 hover:text-slate-600">✕</button>
          </div>
        )}

        {/* CEO: set / correct the times of one session */}
        {fix && (
          <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onClick={() => !fix.busy && setFix(null)}>
            <div className="bg-white rounded-xl shadow-xl w-full max-w-md p-5 space-y-4" onClick={e => e.stopPropagation()} role="dialog" aria-label="Correct attendance time">
              <div>
                <h3 className="font-semibold text-slate-900">{fix.r.clock_out_time ? 'Correct attendance time' : 'Set clock-out time'}</h3>
                <p className="text-sm text-slate-500">{fix.who} · {format(new Date(fix.r.date + 'T12:00:00'), 'EEE dd MMM yyyy')} · {placeOf(fix.r)}</p>
                {fix.r.clock_out_time && <p className="text-xs text-slate-400 mt-1">Now recorded: {fmtT(fix.r.clock_in_time)} → {fmtT(fix.r.clock_out_time)} ({Number(fix.r.total_hours ?? 0).toFixed(1)} h)</p>}
              </div>
              <div className="grid grid-cols-2 gap-3">
                <label className="text-xs font-medium text-slate-600">Clock in
                  <input type="time" value={fix.inT} onChange={e => setFix({ ...fix, inT: e.target.value, err: '' })}
                    className="mt-1 w-full border border-slate-200 rounded-lg px-3 py-2 text-sm" /></label>
                <label className="text-xs font-medium text-slate-600">Clock out
                  <input type="time" value={fix.outT} onChange={e => setFix({ ...fix, outT: e.target.value, err: '' })} autoFocus
                    className="mt-1 w-full border border-slate-200 rounded-lg px-3 py-2 text-sm" /></label>
              </div>
              <label className="flex items-center gap-2 text-xs text-slate-600">
                <input type="checkbox" checked={fix.nextDay} onChange={e => setFix({ ...fix, nextDay: e.target.checked, err: '' })} />
                Clock-out was after midnight (next day)</label>
              <label className="block text-xs font-medium text-slate-600">Reason {fix.r.clock_out_time ? '(required, they will see it)' : '(optional)'}
                <input value={fix.reason} onChange={e => setFix({ ...fix, reason: e.target.value, err: '' })} maxLength={300}
                  placeholder={fix.r.clock_out_time ? 'e.g. Typed 21:45 by mistake, she left at 18:30' : 'e.g. Forgot to clock out, left at 18:30'}
                  className="mt-1 w-full border border-slate-200 rounded-lg px-3 py-2 text-sm" /></label>
              {fix.err && <p className="text-sm text-red-600">❌ {fix.err}</p>}
              {/overlaps their other session/i.test(fix.err) && (
                <p className="text-xs text-slate-600 bg-slate-50 rounded-lg px-3 py-2">That day already has another session covering those hours. If this clock-in
                  {!fix.r.clock_out_time ? ` (at ${fmtT(fix.r.clock_in_time)})` : ''} was a mistake, write the reason above and use <b>Remove this session</b>. If they really worked after it, keep the clock-in and set only the clock-out.</p>)}
              <div className="flex justify-end gap-2">
                <button onClick={removeFix} disabled={fix.busy} className="mr-auto px-3 py-2 text-sm text-red-700 border border-red-200 rounded-lg hover:bg-red-50 disabled:opacity-50">Remove this session</button>
                <button onClick={() => setFix(null)} disabled={fix.busy} className="px-4 py-2 text-sm border border-slate-200 rounded-lg hover:bg-slate-50">Cancel</button>
                <button onClick={saveFix} disabled={fix.busy} className="px-4 py-2 text-sm bg-green-600 text-white rounded-lg font-semibold hover:bg-green-700 disabled:opacity-50">
                  {fix.busy ? 'Saving…' : 'Save'}</button>
              </div>
              <p className="text-[11px] text-slate-400">Hours, overtime and the late mark are recalculated. {fix.who.split(' ')[0]} gets a notification, and the old time is kept in the audit log.</p>
            </div>
          </div>
        )}

        {/* Managers, Sr / Jr Admin Manager: everyone's attendance for a day (only the CEO changes anything) */}
        {seesTeam && (
          <div className="bg-white rounded-xl border border-slate-100 shadow-sm">
            <div className="px-5 py-4 border-b border-slate-100 flex flex-wrap items-center justify-between gap-3">
              <h3 className="font-semibold text-slate-900 text-sm flex items-center gap-2">
                <Users size={16} className="text-green-600" /> {t('Team attendance · {a} of {b} came in', { a: teamCame, b: staff.length })}
                {!isManager && <span className="text-[11px] font-normal text-slate-500 bg-slate-100 rounded-full px-2 py-0.5">{t('View only')}</span>}
              </h3>
              <div className="flex items-center gap-1">
                <button onClick={() => shiftDay(-1)} aria-label={t('Previous day')} className="px-2 py-1 text-sm border border-slate-200 rounded-lg hover:bg-slate-50">‹</button>
                <input type="date" value={teamDate} max={today} onChange={e => e.target.value && setTeamDate(e.target.value)}
                  aria-label={t('Day to show')} className="text-sm border border-slate-200 rounded-lg px-2 py-1" />
                <button onClick={() => shiftDay(1)} disabled={teamDate >= today} aria-label={t('Next day')} className="px-2 py-1 text-sm border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-40">›</button>
                {teamDate !== today && <button onClick={() => setTeamDate(today)} className="px-2 py-1 text-xs border border-slate-200 rounded-lg hover:bg-slate-50">{t('Today')}</button>}
                <button onClick={() => loadTeam(teamDate)} className="px-2 py-1 text-xs border border-slate-200 rounded-lg hover:bg-slate-50">{t('Refresh')}</button>
              </div>
            </div>
            <div className="px-5 py-2.5 border-b border-slate-100 flex flex-wrap gap-2 text-xs">
              {teamDate === today && <span className="rounded-full bg-green-50 text-green-800 px-2.5 py-1">● {t('Working now:')} <b>{teamIn}</b></span>}
              <span className="rounded-full bg-slate-100 text-slate-700 px-2.5 py-1">{t('Came in:')} <b>{teamCame}</b></span>
              <span className="rounded-full bg-red-50 text-red-700 px-2.5 py-1">{t('Late:')} <b>{teamLate}</b></span>
              <span className="rounded-full bg-blue-50 text-blue-800 px-2.5 py-1">{t('On leave:')} <b>{teamOnLeave}</b></span>
              {teamBreak > 0 && <span className="rounded-full bg-sky-50 text-sky-800 px-2.5 py-1">{t('On a break:')} <b>{teamBreak}</b></span>}
              {teamPerm > 0 && <span className="rounded-full bg-violet-50 text-violet-800 px-2.5 py-1">{t('Half day / permission:')} <b>{teamPerm}</b></span>}
              <span className="rounded-full bg-amber-50 text-amber-800 px-2.5 py-1">{t('Not in:')} <b>{teamNotIn}</b></span>
              {teamForgot > 0 && <span className="rounded-full bg-red-50 text-red-700 px-2.5 py-1">{t('Forgot to clock out:')} <b>{teamForgot}</b></span>}
              {teamAt && teamDate === today && <span className="text-slate-400 py-1">{t('Updated {time} · refreshes every 2 min', { time: format(teamAt, 'hh:mm a') })}</span>}
              <span className="text-slate-400 py-1">{t('Office')} {hmLabel(hm(hours.start))} – {hmLabel(endMin)} · {t('late after')} {hmLabel(hm(hours.start) + hours.grace)}</span>
            </div>
            {lateMsg && <p className="px-5 py-2 text-sm text-slate-700 border-b border-slate-100">{t(lateMsg)}</p>}
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 border-b border-slate-100">
                  <tr>{['Name', 'Where', 'In', 'Out', 'Hours', ''].map(h => (
                    <th key={h} className="text-left px-4 py-3 text-xs font-semibold text-slate-500 uppercase tracking-wide">{h && t(h)}</th>))}</tr>
                </thead>
                <tbody className="divide-y divide-slate-50">
                  {staff.map(p => {
                    const rs = byEmp.get(p.id) ?? []
                    const dayTotal = rs.reduce((s, r) => s + Number(r.total_hours ?? 0), 0)
                    const pMode: Mode = p.attendance_mode === 'field' ? 'field' : p.attendance_mode === 'anywhere' ? 'anywhere' : 'office'
                    const nameCell = (
                      <td className="px-4 py-3 align-top" rowSpan={Math.max(rs.length, 1) + (rs.length > 1 ? 1 : 0)}>
                        <div className="flex items-center gap-2.5">
                          <Avatar name={p.full_name} url={p.avatar_url} size={36} />
                          <div>
                            <p className="font-medium text-slate-800">{p.full_name}</p>
                            {p.designation && <p className="text-xs text-slate-400">{p.designation}</p>}
                            {(monthLate[p.id] ?? 0) > 0 && <p className="text-[11px] text-red-600">{t('Late {n}× this month', { n: monthLate[p.id] })}</p>}
                            {rs.length > 0 && leaveChips(p.id)}
                          </div>
                        </div>
                        {isCeo ? (
                          <select value={pMode} onChange={e => changeMode(p, e.target.value as Mode)} aria-label={`Attendance type of ${p.full_name}`}
                            className="mt-1 text-xs border border-slate-200 rounded-md px-1.5 py-0.5 bg-white text-slate-600">
                            <option value="office">{t(breaksPerDay > 0 ? 'Office · lunch break' : 'Office · once a day')}</option>
                            <option value="field">{t('Field · several a day')}</option>
                            <option value="anywhere">{t('Anywhere · no location limit')}</option>
                          </select>
                        ) : pMode !== 'office' && <p className="text-[11px] text-slate-400">{t(pMode === 'field' ? 'Field · several a day' : 'Anywhere · no location limit')}</p>}
                        {isCeo && (
                          <button onClick={() => setAddFor({ id: p.id, full_name: p.full_name, absence: (teamLeave.get(p.id) ?? []).some(l => l.type === 'absence') })}
                            className="block mt-1 text-xs text-green-700 underline">{t(rs.length ? '+ Add a session' : '+ Add attendance')}</button>)}
                      </td>
                    )
                    if (rs.length === 0) return (
                      <tr key={p.id} className="hover:bg-slate-50">
                        {nameCell}
                        <td colSpan={5} className="px-4 py-3 text-xs align-top">
                          {!fullDayOff(p.id) && <span className="text-slate-400 mr-2">{t('Not clocked in')}</span>}
                          {leaveChips(p.id)}</td>
                      </tr>
                    )
                    return [
                      ...rs.map((r, i) => (
                        <tr key={r.id} className="hover:bg-slate-50">
                          {i === 0 && nameCell}
                          <td className="px-4 py-3 text-slate-600">
                            {rs.length > 1 && <span className="text-xs text-slate-400 mr-1">{r.session_no ?? i + 1}.</span>}
                            {placeOf(r)}
                            {r.work_type === 'office' && r.clock_in_distance_m != null && <span className="block text-xs text-slate-400">{t('{n} m from office', { n: r.clock_in_distance_m })}</span>}
                          </td>
                          <td className="px-4 py-3 text-slate-600">{fmtT(r.clock_in_time)}
                            {i > 0 && pMode === 'office' && rs[i - 1].clock_out_time && (() => {
                              const gap = Math.max(0, Math.round((new Date(r.clock_in_time).getTime() - new Date(rs[i - 1].clock_out_time!).getTime()) / 60000))
                              return <span className={`block text-xs ${gap > lunchMin ? 'text-amber-600 font-semibold' : 'text-slate-400'}`}>
                                {t('after a {gap} break', { gap: lateText(gap) })}{gap > lunchMin ? ` · ${t('{over} over', { over: lateText(gap - lunchMin) })}` : ''}</span>
                            })()}
                            {Number(r.late_minutes ?? 0) > 0 && (
                              <span className={`block text-xs ${r.late_excused ? 'text-slate-400' : 'text-red-600 font-semibold'}`} title={r.late_excuse_note ?? undefined}>
                                {t('Late')} {lateText(Number(r.late_minutes))}{r.late_excused ? ` · ${t('excused')}` : ''}
                                {isCeo && <button onClick={() => excuseLate(r, p.full_name)} className="ml-1 font-normal text-green-700 underline">{t(r.late_excused ? 'Undo' : 'Excuse')}</button>}
                              </span>)}
                          </td>
                          <td className="px-4 py-3 text-slate-600">
                            {r.clock_out_time ? <>{fmtT(r.clock_out_time)}{istDay(r.clock_out_time) > r.date && <span className="text-xs text-slate-400"> ({t('next day')})</span>}
                              {isCeo && <button onClick={() => fixClockOut(r, p.full_name)} className="block mt-0.5 text-xs text-green-700 underline">{t('Correct time')}</button>}</>
                              : isCurrentSession(r, today) ? <span className="text-amber-500 text-xs">{t('Working…')}{isCeo && <button onClick={() => fixClockOut(r, p.full_name)} className="block mt-0.5 text-green-700 underline">{t('Set clock-out')}</button>}</span> : (
                              <span className="text-xs text-red-600">{t('Forgot to clock out')}{isCeo && <button onClick={() => fixClockOut(r, p.full_name)} className="block mt-0.5 text-green-700 underline">{t('Set time')}</button>}</span>)}
                            {r.corrected_at && <span className="block text-[11px] text-violet-600" title={r.correction_note ?? undefined}>✎ {t('corrected by the CEO')}{r.correction_note ? ` · ${r.correction_note}` : ''}</span>}
                            {r.is_location_mismatch && <span className="block text-xs text-red-500">⚠ {r.clock_out_distance_m != null ? t('clocked out {n} m away', { n: r.clock_out_distance_m }) : t('clocked out away from the office')}</span>}
                            {r.clock_out_time && i === rs.length - 1 && breakSince(p) && (() => {
                              const out = Math.max(0, nowIst - istMinutes(r.clock_out_time))
                              return <span className={`block text-xs ${out > lunchMin ? 'text-amber-600 font-semibold' : 'text-sky-700'}`}>{t('On a break')} · {t('{time} so far', { time: lateText(out) })} · {out > lunchMin ? t('{over} over', { over: lateText(out - lunchMin) }) : t('back by {time}', { time: backBy(r.clock_out_time) })}</span>
                            })()}
                            {r.clock_out_time && i === rs.length - 1 && !breakSince(p) && rs.every(x => x.clock_out_time) && r.date === format(new Date(r.clock_out_time), 'yyyy-MM-dd')
                              && istMinutes(r.clock_out_time) < endFor(p.id) && (
                              <span className="block text-xs text-amber-600">{t('Left {time} early', { time: lateText(endFor(p.id) - istMinutes(r.clock_out_time)) })}</span>)}
                          </td>
                          <td className="px-4 py-3 font-semibold text-slate-800">{r.total_hours != null ? `${Number(r.total_hours).toFixed(1)}h`
                            : !r.clock_out_time && isCurrentSession(r, today) ? <span className="text-xs font-normal text-amber-600">{t('{time} so far', { time: runFor(r) })}</span> : '—'}</td>
                          <td className="px-4 py-3">
                            {r.clock_in_lat != null && r.clock_in_lng != null && (
                              <a href={mapLink(r.clock_in_lat, r.clock_in_lng)} target="_blank" rel="noreferrer" className="text-xs text-green-700 hover:underline">{t('Map')}</a>)}
                          </td>
                        </tr>
                      )),
                      ...(rs.length > 1 ? [(
                        <tr key={`${p.id}-total`} className="bg-slate-50/60">
                          <td colSpan={3} className="px-4 py-2 text-xs text-slate-500">{t('Day total · {n} sessions', { n: rs.length })}</td>
                          <td className="px-4 py-2 font-bold text-slate-900">{dayTotal.toFixed(1)}h</td>
                          <td />
                        </tr>
                      )] : []),
                    ]
                  })}
                </tbody>
              </table>
            </div>
            {isCeo && (
              <p className="px-5 py-3 border-t border-slate-100 text-xs text-slate-500">
                <b>Attendance type:</b> “Office” staff clock in once a day{breaksPerDay > 0 ? <>, and may clock out for lunch and clock in again at the office ({breaksPerDay} break{breaksPerDay > 1 ? 's' : ''} a day, {lunchMin} min allowed; a longer break is marked)</> : ''}. “Site / O&amp;M” staff (installation, operation &amp; maintenance) clock in and out at every site they visit; their day total is the sum of the sessions.
                {modeMsg && <span className="block mt-1 text-slate-700">{modeMsg}</span>}
              </p>
            )}
          </div>
        )}

        {/* Weekly / monthly report, early / late flags and welfare (attendance_welfare_v1.sql): everyone sees it, staff only their own */}
        <AttendanceReport key={reportKey} isCeo={isCeo} seesTeam={seesTeam} />
        {isCeo && addFor && (
          <AddAttendance person={addFor} day={teamDate} hasAbsence={addFor.absence} onClose={() => setAddFor(null)}
            onSaved={m => { setAddFor(null); setLateMsg(m); loadTeam(teamDate); setReportKey(k => k + 1) }} />)}

        {/* CEO: attendance phones */}
        {isCeo && (
          <div className="bg-white rounded-xl border border-slate-100 shadow-sm p-5 space-y-3">
            <h3 className="font-semibold text-slate-900 text-sm flex items-center gap-2">
              <Smartphone size={16} className="text-green-600" /> Attendance phones
              {allDevices.some(d => d.status === 'pending') && (
                <span className="text-xs bg-amber-100 text-amber-800 rounded-full px-2 py-0.5">{allDevices.filter(d => d.status === 'pending').length} waiting</span>)}
            </h3>
            <p className="text-xs text-slate-500">Each person can clock in only from the one phone you approve here. Approve a phone only when you know it is theirs (for example, they registered it in front of you).</p>
            {allDevices.length === 0 ? <p className="text-sm text-slate-400">No phones registered yet.</p> : (
              <div className="divide-y divide-slate-50">
                {allDevices.map(d => (
                  <div key={d.id} className="py-2.5 flex flex-wrap items-center justify-between gap-2">
                    <div className="text-sm">
                      <p className="font-medium text-slate-800">{d.employee?.full_name ?? '—'}</p>
                      <p className="text-xs text-slate-500">{d.label} · registered {format(new Date(d.created_at), 'dd MMM, hh:mm a')}
                        {d.last_used_at && ` · last used ${format(new Date(d.last_used_at), 'dd MMM')}`}</p>
                    </div>
                    {d.status === 'pending' ? (
                      <div className="flex gap-2">
                        <button onClick={() => decideDevice(d, 'approved')} className="px-3 py-1.5 text-xs bg-green-600 text-white rounded-lg hover:bg-green-700">Approve</button>
                        <button onClick={() => decideDevice(d, 'rejected')} className="px-3 py-1.5 text-xs border border-slate-200 rounded-lg hover:bg-slate-50">Reject</button>
                      </div>
                    ) : (
                      <div className="flex items-center gap-2">
                        <span className="text-xs text-green-700 bg-green-50 rounded-full px-2 py-0.5">Approved</span>
                        <button onClick={() => decideDevice(d, 'revoked')} className="px-3 py-1.5 text-xs text-red-600 border border-red-100 rounded-lg hover:bg-red-50">Remove</button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
            {devMsg && <p className="text-sm text-slate-700">{devMsg}</p>}
          </div>
        )}

        {/* CEO: office location */}
        {isCeo && (
          <div className="bg-white rounded-xl border border-slate-100 shadow-sm p-5 space-y-4">
            <h3 className="font-semibold text-slate-900 text-sm flex items-center gap-2">
              <Settings size={16} className="text-green-600" /> Office location
            </h3>
            {activeOffices.length === 0 && (
              <p className="text-sm text-slate-600">Stand inside the office with your phone and press <b>Set office location here</b>. Staff can then clock in within the radius.</p>
            )}
            {activeOffices.map(o => (
              <div key={o.id} className="border border-slate-100 rounded-xl p-3 flex flex-wrap items-center gap-3 justify-between">
                <div>
                  <p className="font-medium text-slate-800 text-sm">{o.name}</p>
                  <a href={mapLink(o.lat, o.lng)} target="_blank" rel="noreferrer" className="text-xs text-green-700 hover:underline">
                    {o.lat.toFixed(6)}, {o.lng.toFixed(6)} · view on map</a>
                </div>
                <div className="flex items-center gap-2 text-sm">
                  <label className="text-xs text-slate-500" htmlFor={`r-${o.id}`}>Radius (m)</label>
                  <input id={`r-${o.id}`} type="number" defaultValue={o.radius_m} min={30} max={5000} step={10}
                    onBlur={e => { const v = Number(e.target.value); if (v !== o.radius_m) setRadius(o, v) }}
                    className="w-20 border border-slate-200 rounded-lg px-2 py-1" />
                  <button onClick={() => officeHere(o)} disabled={officeBusy}
                    className="px-3 py-1.5 text-xs border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-50">Move to where I am</button>
                  <button onClick={() => removeOffice(o)} aria-label={`Remove ${o.name}`} className="p-1.5 text-red-500 hover:bg-red-50 rounded-lg"><Trash2 size={14} /></button>
                </div>
              </div>
            ))}
            <div className="flex flex-wrap gap-2">
              <button onClick={() => officeHere()} disabled={officeBusy}
                className="px-4 py-2 text-sm bg-green-600 text-white rounded-lg hover:bg-green-700 disabled:opacity-50 flex items-center gap-2">
                <MapPin size={14} /> {activeOffices.length ? 'Add another office here' : 'Set office location here'}
              </button>
              <input value={manual} onChange={e => setManual(e.target.value)} placeholder="or paste coordinates, e.g. 11.958123, 79.812345"
                aria-label="Office coordinates" className="flex-1 min-w-[220px] text-sm border border-slate-200 rounded-lg px-3 py-2" />
              <button onClick={officeManual} disabled={officeBusy || !manual}
                className="px-4 py-2 text-sm border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-50">Save coordinates</button>
            </div>
            {officeMsg && <p className="text-sm text-slate-700">{officeMsg}</p>}
            <p className="text-xs text-slate-400">Indoors, phone GPS can be 20–80 m off, so 150–250 m is a sensible radius. The distance check is done on the server, and clock-in / clock-out times are the server’s clock, not the phone’s.</p>
          </div>
        )}

        {/* My history (staff only) */}
        {!isCeo && (
        <div className="bg-white rounded-xl border border-slate-100 shadow-sm">
          <div className="px-5 py-4 border-b border-slate-100">
            <h3 className="font-semibold text-slate-900 text-sm flex items-center gap-2">
              <Clock size={16} className="text-green-600" /> {t('My recent attendance')}
            </h3>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 border-b border-slate-100">
                <tr>{['Date', 'Where', 'Clock In', 'Clock Out', 'Hours'].map(h => (
                  <th key={h} className="text-left px-4 py-3 text-xs font-semibold text-slate-500 uppercase tracking-wide">{t(h)}</th>))}</tr>
              </thead>
              <tbody className="divide-y divide-slate-50">
                {history.length === 0 ? (
                  <tr><td colSpan={5} className="text-center py-8 text-slate-400 text-sm">{t('No attendance records yet')}</td></tr>
                ) : history.map(rec => (
                  <tr key={rec.id} className="hover:bg-slate-50 transition">
                    <td className="px-4 py-3 font-medium text-slate-800">{format(new Date(rec.date), 'dd MMM yyyy', { locale: dfLocale })}
                      {(rec.session_no ?? 1) > 1 && <span className="block text-xs font-normal text-slate-400">{t('session {n}', { n: rec.session_no ?? 1 })}</span>}</td>
                    <td className="px-4 py-3 text-slate-600 truncate max-w-[160px]">{placeOf(rec)}</td>
                    <td className="px-4 py-3 text-slate-600">{rec.clock_in_time ? format(new Date(rec.clock_in_time), 'hh:mm a') : '—'}
                      {Number(rec.late_minutes ?? 0) > 0 && <span className={`block text-xs ${rec.late_excused ? 'text-slate-400' : 'text-red-600'}`}>{t('Late')} {lateText(Number(rec.late_minutes))}{rec.late_excused ? ` · ${t('excused')}` : ''}</span>}</td>
                    <td className="px-4 py-3 text-slate-600">{rec.clock_out_time ? format(new Date(rec.clock_out_time), 'hh:mm a') : isCurrentSession(rec, today) ? <span className="text-amber-500 text-xs">{t('In progress…')}</span> : <span className="text-red-600 text-xs">{t('Forgot to clock out')}</span>}
                      {rec.corrected_at && <span className="block text-[11px] text-violet-600">✎ {t('corrected by the CEO')}{rec.correction_note ? ` · ${rec.correction_note}` : ''}</span>}</td>
                    <td className="px-4 py-3 font-semibold text-slate-800">{rec.total_hours != null ? `${Number(rec.total_hours).toFixed(1)}h` : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        )}
      </div>
    </div>
  )
}
