'use client'

import { useEffect, useState, useCallback } from 'react'
import { createClient } from '@/lib/supabase/client'
import Header from '@/components/staff/Header'
import Avatar from '@/components/staff/Avatar'
import { setStaffPhoto, removeStaffPhoto, announceMyPhoto } from '@/lib/staff-photo'
import { isSalesStaff } from '@/lib/allocation'
import { dprAuto } from '@/lib/dpr'
import { UserCheck, UserX, Shield, Users, Clock, KeyRound, Trash2 } from 'lucide-react'
import { useAutoRefresh } from '@/lib/auto-refresh'
import { useI18n } from '@/lib/i18n'

interface Registration {
  id: string; full_name: string; email: string; phone: string | null
  designation: string | null; department: string | null
  date_of_joining: string | null; created_at: string; status: string
}
interface Employee {
  id: string; full_name: string; email: string; role: string
  designation: string | null; department: string | null; status: string
  price_access: string | null
  quotation_access?: boolean
  quotation_view?: boolean
  invoice_access?: boolean
  attendance_monitor?: boolean   // attendance_monitor_v1.sql
  vehicle_km?: boolean           // vehicle_km_v1.sql
  bdm_team?: boolean
  pm_team?: boolean
  dpr_required?: boolean | null
  intern?: boolean   // intern_v1.sql
  allocation_level?: 'senior' | 'junior' | 'project' | 'bdm' | null
  avatar_url?: string | null
  super_admin?: boolean
}
type Tab = 'pending' | 'employees'
// Age today from a date of birth (yyyy-mm-dd)
const ageOf = (dob?: string) => {
  if (!dob) return null
  const [y, m, d] = dob.split('-').map(Number); const t = new Date()
  return t.getFullYear() - y - ((t.getMonth() + 1 < m || (t.getMonth() + 1 === m && t.getDate() < d)) ? 1 : 0)
}
const ROLE_LABEL: Record<string, string> = {
  employee: 'Staff (sales / field)', office_assistant: 'Office Assistant', accounts_mgr: 'Accounts Manager', intern: 'Intern (under 18 / trainee)', bdm: 'Business Development Manager (BDM)', project_mgr: 'Project Manager', jr_admin: 'Jr Admin Manager', sr_admin: 'Sr Admin Manager',
  task_manager: 'Admin manager (full access)', super_admin: 'Super Admin (all CEO powers)', admin: 'CEO (admin)',
}
// What each role means, shown before the change is confirmed
const ROLE_MEANS: Record<string, string> = {
  employee: 'Works on the tasks, quotations and jobs given to them.',
  office_assistant: 'Staff with the designation Office Assistant: works on the tasks given to them, sends the Daily Report and fills the Office Assistant role checklist (filing, memos, dispatch register, attendance, job cards, vouchers, receipts, welfare documents), reviewed by the Sr Admin.',
  accounts_mgr: 'Staff with the designation Accounts Manager: keeps the accounts (Tally, GST, TDS, payroll, bank and cash), raises invoices, sends the Daily Report and fills the Accounts Manager role checklist, reviewed by you. Does not approve leave, give work to others or review daily reports.',
  intern: 'An intern works on the tasks and jobs given to them, like staff, but cannot give work to others and gets no supplier-price, quotation or invoice access. Anyone under 18 becomes an intern automatically when their date of birth is saved. Change the role when they are taken on as staff.',
  project_mgr: 'Allocates work (tasks, site visits, service jobs) to anyone except a Sr Admin Manager: technicians and site crew, Jr Admin Managers, office assistants and other staff, and keeps work for themselves. Sees and runs every project from enquiry to closing, all quotations (not supplier cost or margin) and team attendance (view only).',
  bdm: 'Runs sales: sees every lead and quotation (not supplier cost or margin), logs enquiries, marks leads hot / cold, and allocates site visits, quotation work, follow-ups and tasks to the sales team (designation such as Sales Executive, BDE, Marketing or Telecaller), to anyone you tick "BDM\'s team" in the Gives work to column, and to themselves. Opens Sales insights and team attendance (view only). Changes to a quotation go to you for approval. Does not approve leave.',
  jr_admin: 'Allocates work (tasks, quotation people, service jobs) to anyone except a Sr Admin Manager. Sees all quotations but not supplier cost or margin; changes to a quotation go to you for approval.',
  sr_admin: 'Allocates work to anyone, and gives the first-level approval of leave (you give the final approval). Sees all quotations but not supplier cost or margin; changes to a quotation go to you for approval.',
  task_manager: 'Full access: sees supplier cost and margin, edits every quotation directly, allocates work to anyone and gives first-level leave approval.',
  super_admin: 'Everything the CEO can do: see everything, approve quotations, change prices and margin, manage users. But: cannot change, deactivate or delete the CEO, cannot make anyone CEO or Super Admin, and every change they make is flagged to you (Super Admin activity). Like the CEO, they do not clock in.',
  admin: 'A CEO (admin) can see everything, approve quotations, change prices and manage all users, including the Super Admin.',
}
// The role as picked in the dropdown (Sr / Jr are staff with an allocation level)
const roleKey = (e: { role: string; allocation_level?: string | null; super_admin?: boolean; intern?: boolean }) =>
  e.role === 'employee' && e.intern ? 'intern'
    : e.role === 'employee' && e.allocation_level === 'senior' ? 'sr_admin' : e.role === 'employee' && e.allocation_level === 'junior' ? 'jr_admin'
    : e.role === 'employee' && e.allocation_level === 'project' ? 'project_mgr'
    : e.role === 'employee' && e.allocation_level === 'bdm' ? 'bdm'
    : e.role === 'admin' && e.super_admin ? 'super_admin'
    : e.role === 'employee' && /^office\s*assistant$/i.test((e as { designation?: string | null }).designation ?? '') ? 'office_assistant'
    : e.role === 'employee' && /^accounts\s*manager$/i.test((e as { designation?: string | null }).designation ?? '') ? 'accounts_mgr' : e.role

export default function UserManagementPage() {
  const { t: tr, dfLocale, loc } = useI18n()
  const supabase = createClient()
  const [tab,       setTab]      = useState<Tab>('pending')
  const [pending,   setPending]  = useState<Registration[]>([])
  const [employees, setEmployees]= useState<Employee[]>([])
  const [loading,   setLoading]  = useState(true)
  const [actionId,  setActionId] = useState<string | null>(null)
  const [rejectId,  setRejectId] = useState<string | null>(null)
  const [rejectNote,setRejectNote]=useState('')
  const [toast,     setToast]    = useState('')
  // "Login link" dialog: correct the email if needed, then email / copy / WhatsApp a set-password link
  const [access,    setAccess]   = useState<{ emp: Employee; email: string; busy: boolean; link?: string; emailed?: boolean; sentTo?: string; error?: string } | null>(null)

  const [meId,      setMeId]     = useState<string | null>(null)
  const [dobs,      setDobs]     = useState<Map<string, string>>(new Map())
  const [toDelete,  setToDelete] = useState<Employee | null>(null)
  const [deleting,  setDeleting] = useState(false)

  const showToast = (msg: string) => { setToast(msg); setTimeout(() => setToast(''), 4000) }
  // CEO: set or remove anyone's photo
  const [photoBusy, setPhotoBusy] = useState<string | null>(null)
  const handlePhoto = async (emp: Employee, file?: File | null) => {
    if (!file) return
    setPhotoBusy(emp.id)
    try {
      const url = await setStaffPhoto(supabase, emp.id, file)
      setEmployees(prev => prev.map(e => e.id === emp.id ? { ...e, avatar_url: url } : e))
      if (emp.id === meId) announceMyPhoto(url)
      showToast(tr('✅ Photo saved for {full_name}', { full_name: String(emp.full_name) }))
    } catch (err: unknown) { showToast(`❌ ${err instanceof Error ? err.message : 'Could not save the photo'}`) }
    finally { setPhotoBusy(null) }
  }
  const handleRemovePhoto = async (emp: Employee) => {
    if (!window.confirm(tr('Remove the photo of {full_name}?', { full_name: String(emp.full_name) }))) return
    setPhotoBusy(emp.id)
    try {
      await removeStaffPhoto(supabase, emp.id)
      setEmployees(prev => prev.map(e => e.id === emp.id ? { ...e, avatar_url: null } : e))
      if (emp.id === meId) announceMyPhoto(null)
      showToast(tr('Photo removed for {full_name}', { full_name: String(emp.full_name) }))
    } catch (err: unknown) { showToast(`❌ ${err instanceof Error ? err.message : 'Failed'}`) }
    finally { setPhotoBusy(null) }
  }

  // Role, status and delete go through the server (CEO only), which also blocks or unblocks the login
  const manage = async (body: Record<string, unknown>) => {
    const res = await fetch('/api/auth/staff-manage', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error ?? 'Failed')
    return data
  }

  const loadData = useCallback(async () => {
    supabase.auth.getUser().then(({ data }) => setMeId(data.user?.id ?? null))
    const [{ data: regs }, { data: emps }] = await Promise.all([
      supabase.from('employee_registrations').select('*').eq('status','pending').order('created_at'),
      supabase.from('profiles').select('*').order('full_name'),
    ])
    if (regs) setPending(regs as Registration[])
    if (emps) setEmployees(emps as Employee[])
    // Dates of birth (birthday_v1.sql); the CEO sees everyone's
    supabase.from('staff_birthdays').select('employee_id,date_of_birth').then(({ data }) =>
      setDobs(new Map(((data as { employee_id: string; date_of_birth: string }[] | null) ?? []).map(b => [b.employee_id, b.date_of_birth]))))
    setLoading(false)
  }, [])

  useEffect(() => { loadData() }, [loadData])
  useAutoRefresh(loadData)

  const handleApprove = async (reg: Registration) => {
    setActionId(reg.id)
    try {
      const res  = await fetch('/api/auth/approve', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ registration_id: reg.id }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error ?? 'Approval failed')
      if (data.link) setAccess({ emp: { id: '', full_name: reg.full_name, email: reg.email, role: 'employee', designation: null, department: null, status: 'active', price_access: null },
        email: reg.email, busy: false, link: data.link, emailed: data.emailed, sentTo: reg.email })
      else showToast(tr('✅ Invite sent to {email}', { email: String(reg.email) }))
      setPending(prev => prev.filter(r => r.id !== reg.id))
    } catch (err: unknown) {
      showToast(`❌ ${err instanceof Error ? err.message : 'Failed'}`)
    } finally { setActionId(null) }
  }

  const handleReject = async () => {
    if (!rejectId) return
    setActionId(rejectId)
    try {
      const res = await fetch('/api/auth/approve', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ registration_id: rejectId, reject: true, reason: rejectNote }),
      })
      if (!res.ok) throw new Error('Rejection failed')
      showToast(tr('Registration rejected.'))
      setPending(prev => prev.filter(r => r.id !== rejectId))
    } catch (err: unknown) {
      showToast(`❌ ${err instanceof Error ? err.message : 'Failed'}`)
    } finally { setActionId(null); setRejectId(null); setRejectNote('') }
  }

  // Who may edit the supplier price list (and optionally the margin) besides the CEO
  const handlePriceAccess = async (id: string, value: string) => {
    const price_access = value || null
    const { error } = await supabase.from('profiles').update({ price_access }).eq('id', id)
    if (error) { showToast(error.message); return }
    setEmployees(prev => prev.map(e => e.id === id ? { ...e, price_access } : e))
    showToast(tr(price_access ? 'Price list access given' : 'Price list access removed'))
  }

  // "Quotations: edit & delete" — see and edit every quotation, delete wrong ones
  const handleQuotationAccess = async (emp: Employee, on: boolean) => {
    try {
      await manage({ user_id: emp.id, action: 'quotation_access', value: on })
      setEmployees(prev => prev.map(e => e.id === emp.id ? { ...e, quotation_access: on } : e))
      showToast(on ? tr('✅ {full_name} can now edit and delete quotations', { full_name: String(emp.full_name) }) : tr('{full_name} can no longer delete quotations', { full_name: String(emp.full_name) }))
    } catch (err: unknown) { showToast(`❌ ${err instanceof Error ? err.message : 'Failed'}`) }
  }

  // "Invoices" — raise, record, cancel and see project invoices and the GST register (invoice_access_v1.sql)
  const handleInvoiceAccess = async (emp: Employee, on: boolean) => {
    try {
      await manage({ user_id: emp.id, action: 'invoice_access', value: on })
      setEmployees(prev => prev.map(e => e.id === emp.id ? { ...e, invoice_access: on } : e))
      showToast(on ? tr('✅ {full_name} can now raise and see invoices (they sign out and in once)', { full_name: String(emp.full_name) }) : tr('{full_name} no longer has invoice access', { full_name: String(emp.full_name) }))
    } catch (err: unknown) { showToast(`❌ ${err instanceof Error ? err.message : 'Failed'}`) }
  }

  // "Attendance: view all" — see everyone's attendance, read only (attendance_monitor_v1.sql)
  const handleAttendanceMonitor = async (emp: Employee, on: boolean) => {
    try {
      await manage({ user_id: emp.id, action: 'attendance_monitor', value: on })
      setEmployees(prev => prev.map(e => e.id === emp.id ? { ...e, attendance_monitor: on } : e))
      showToast(on ? tr('✅ {full_name} can now see everyone\'s attendance (view only)', { full_name: String(emp.full_name) }) : tr('{full_name} no longer sees everyone\'s attendance', { full_name: String(emp.full_name) }))
    } catch (err: unknown) { showToast(`❌ ${err instanceof Error ? err.message : 'Failed'}`) }
  }

  // "Vehicle km": odometer readings at the last clock-out of the day (vehicle_km_v1.sql)
  const handleVehicleKm = async (emp: Employee, on: boolean) => {
    try {
      await manage({ user_id: emp.id, action: 'vehicle_km', value: on })
      setEmployees(prev => prev.map(e => e.id === emp.id ? { ...e, vehicle_km: on } : e))
      showToast(on ? tr('✅ {full_name} will enter vehicle km at the last clock-out each day', { full_name: String(emp.full_name) }) : tr('{full_name} no longer enters vehicle km', { full_name: String(emp.full_name) }))
    } catch (err: unknown) { showToast(`❌ ${err instanceof Error ? err.message : 'Failed'}`) }
  }

  // "Quotations: view all" — see every quotation and log enquiries; changes need the CEO's approval
  const handleQuotationView = async (emp: Employee, on: boolean) => {
    try {
      await manage({ user_id: emp.id, action: 'quotation_view', value: on })
      setEmployees(prev => prev.map(e => e.id === emp.id ? { ...e, quotation_view: on } : e))
      showToast(on ? tr('✅ {full_name} can now see all quotations and log enquiries (changes need your approval)', { full_name: String(emp.full_name) }) : tr('{full_name} now sees only their own quotations', { full_name: String(emp.full_name) }))
    } catch (err: unknown) { showToast(`❌ ${err instanceof Error ? err.message : 'Failed'}`) }
  }

  // Daily report: '' automatic, 'yes' required, 'no' not required
  const handleDpr = async (emp: Employee, v: string) => {
    const value = v === 'yes' ? true : v === 'no' ? false : null
    try {
      await manage({ user_id: emp.id, action: 'dpr_required', value })
      setEmployees(prev => prev.map(e => e.id === emp.id ? { ...e, dpr_required: value } : e))
      showToast(value === true ? tr('✅ {full_name} must now send a daily report', { full_name: String(emp.full_name) }) : value === false ? tr('{full_name} does not send daily reports', { full_name: String(emp.full_name) }) : tr('{full_name}: daily report set to automatic', { full_name: String(emp.full_name) }))
    } catch (err: unknown) { showToast(`❌ ${err instanceof Error ? err.message : 'Failed'}`) }
  }

  const handleBdmTeam = async (emp: Employee, on: boolean) => {
    try {
      await manage({ user_id: emp.id, action: 'bdm_team', value: on })
      setEmployees(prev => prev.map(e => e.id === emp.id ? { ...e, bdm_team: on } : e))
      showToast(on ? tr('✅ The BDM can now give work to {full_name}', { full_name: String(emp.full_name) }) : tr('{full_name} removed from the BDM\'s team', { full_name: String(emp.full_name) }))
    } catch (err: unknown) { showToast(`❌ ${err instanceof Error ? err.message : 'Failed'}`) }
  }

  // Super Admin signed in: the CEO's (and other Super Admins') rows are read only, and CEO / Super Admin cannot be given
  // CEO: set or clear anyone's date of birth
  const handleDob = async (emp: Employee, value: string) => {
    const { error } = await supabase.rpc('set_birthday', { p_employee: emp.id, p_dob: value || null })
    if (error) { showToast('❌ ' + (error.message.includes('set_birthday') ? 'Run the birthday SQL in Supabase first.' : error.message)); return }
    setDobs(prev => { const m = new Map(prev); if (value) m.set(emp.id, value); else m.delete(emp.id); return m })
    const a = ageOf(value)
    if (a != null && a < 18 && emp.role === 'employee' && !emp.allocation_level && !emp.intern)
      setEmployees(prev => prev.map(e => e.id === emp.id ? { ...e, intern: true, price_access: null, quotation_access: false, quotation_view: false, invoice_access: false } : e))
    showToast(value ? tr('🎂 Date of birth saved for {full_name}', { full_name: String(emp.full_name) }) : tr('Date of birth removed for {full_name}', { full_name: String(emp.full_name) }))
  }

  const meSuper = !!employees.find(e => e.id === meId)?.super_admin
  const lockedRow = (emp: Employee) => meSuper && emp.role === 'admin' && emp.id !== meId

  // Designation: shown everywhere; "Solar Technician" / "Helper" make the person part of the Project Manager's crew
  const handleDesignation = async (emp: Employee) => {
    const d = window.prompt(tr('Designation of {full_name}\n(e.g. Solar Technician, Helper, Sales Executive, Accountant)', { full_name: String(emp.full_name) }), emp.designation ?? '')
    if (d === null || d.trim() === (emp.designation ?? '')) return
    try {
      const data = await manage({ user_id: emp.id, action: 'designation', value: d })
      setEmployees(prev => prev.map(e => e.id === emp.id ? { ...e, designation: data.designation ?? null } : e))
      showToast(`✅ ${emp.full_name}: ${data.designation ?? 'no designation'}`)
    } catch (err: unknown) { showToast(`❌ ${err instanceof Error ? err.message : 'Failed'}`) }
  }

  const handleRoleChange = async (emp: Employee, role: string) => {
    const cur = roleKey(emp)
    if (role === cur) return
    if (!window.confirm(tr('Change the role of {full_name} from "{v2}" to "{v3}"?\n\n{v4}', { full_name: String(emp.full_name), v2: String(ROLE_LABEL[cur] ?? cur), v3: String(ROLE_LABEL[role]), v4: String(ROLE_MEANS[role] ?? '') }))) {
      setEmployees(prev => [...prev]) // put the dropdown back
      return
    }
    try {
      await manage({ user_id: emp.id, action: 'role', role })
      const lv = role === 'sr_admin' ? 'senior' as const : role === 'jr_admin' ? 'junior' as const : role === 'project_mgr' ? 'project' as const : role === 'bdm' ? 'bdm' as const : null
      const title = lv === 'senior' ? 'Sr Admin Manager' : lv === 'junior' ? 'Jr Admin Manager' : lv === 'project' ? 'Project Manager' : lv === 'bdm' ? 'Business Development Manager' : null
      setEmployees(prev => prev.map(e => e.id === emp.id ? {
        ...e, role: lv || role === 'intern' || role === 'office_assistant' || role === 'accounts_mgr' ? 'employee' : role === 'super_admin' ? 'admin' : role, allocation_level: lv, super_admin: role === 'super_admin', intern: role === 'intern',
        ...(role === 'intern' ? { price_access: null, quotation_access: false, quotation_view: false, invoice_access: false } : {}),
        ...(role === 'accounts_mgr' ? { invoice_access: true, dpr_reviews: null } : {}),
        designation: role === 'office_assistant' ? 'Office Assistant' : role === 'accounts_mgr' ? 'Accounts Manager' : title ?? (['Sr Admin Manager', 'Jr Admin Manager', 'Business Development Manager', 'Accounts Manager'].includes(e.designation ?? '') ? (role === 'task_manager' ? 'Admin Manager' : null) : e.designation),
      } : e))
      showToast(tr('✅ {full_name} is now {v2}', { full_name: String(emp.full_name), v2: String(ROLE_LABEL[role]) }))
    } catch (err: unknown) { showToast(`❌ ${err instanceof Error ? err.message : 'Failed'}`) }
  }

  const handleStatusToggle = async (emp: Employee) => {
    const newStatus = emp.status === 'active' ? 'inactive' : 'active'
    if (newStatus === 'inactive' && !window.confirm(tr('Deactivate {full_name}? They will not be able to sign in until you activate them again.', { full_name: String(emp.full_name) }))) return
    try {
      await manage({ user_id: emp.id, action: 'status', status: newStatus })
      setEmployees(prev => prev.map(e => e.id === emp.id ? { ...e, status: newStatus } : e))
      showToast(tr('{full_name} is now {newStatus}', { full_name: String(emp.full_name), newStatus: String(newStatus) }))
    } catch (err: unknown) { showToast(`❌ ${err instanceof Error ? err.message : 'Failed'}`) }
  }

  const handleDelete = async () => {
    if (!toDelete) return
    setDeleting(true)
    try {
      const data = await manage({ user_id: toDelete.id, action: 'delete' })
      if (data.deleted) {
        setEmployees(prev => prev.filter(e => e.id !== toDelete.id))
        showToast(tr('🗑 {full_name} has been deleted', { full_name: String(toDelete.full_name) }))
      } else {
        setEmployees(prev => prev.map(e => e.id === toDelete.id ? { ...e, status: 'inactive', price_access: null } : e))
        showToast(tr('{full_name} has been removed: login blocked, their records kept', { full_name: String(toDelete.full_name) }))
      }
      setToDelete(null)
    } catch (err: unknown) { showToast(`❌ ${err instanceof Error ? err.message : 'Failed'}`) }
    finally { setDeleting(false) }
  }

  const handleLoginLink = async () => {
    if (!access) return
    setAccess({ ...access, busy: true, error: undefined })
    try {
      const res = await fetch('/api/auth/staff-access', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ user_id: access.emp.id, new_email: access.email }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error ?? 'Failed')
      setAccess(a => a && { ...a, busy: false, link: data.link, emailed: data.emailed, sentTo: data.email })
      if (data.email !== access.emp.email) setEmployees(prev => prev.map(e => e.id === access.emp.id ? { ...e, email: data.email } : e))
    } catch (err: unknown) {
      setAccess(a => a && { ...a, busy: false, error: err instanceof Error ? err.message : 'Failed' })
    }
  }

  const waText = (a: NonNullable<typeof access>) =>
    `Hello ${a.emp.full_name}, here is your Greenergy staff login link. Open it within 1 hour to set your password, then sign in with ${a.sentTo}:
${a.link}`

  return (
    <div className="flex flex-col min-h-screen bg-slate-50">
      <Header title="User Management" subtitle="Approve registrations and manage employee access" />

      {toast && (
        <div className="fixed top-4 right-4 z-50 bg-slate-900 text-white px-5 py-3 rounded-xl shadow-xl text-sm">
          {toast}
        </div>
      )}

      {/* Login link modal */}
      {access && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl p-6 w-full max-w-md shadow-xl">
            <h3 className="font-bold text-slate-900 mb-1">{tr('Login link for')} {access.emp.full_name}</h3>
            {!access.link ? (<>
              <p className="text-sm text-slate-500 mb-4">{tr('Check the login email is spelt correctly (you can correct it here), then create a one-time link to set a password.')}</p>
              <label className="block text-xs font-semibold text-slate-600 mb-1">{tr('Login email')}</label>
              <input type="email" value={access.email} onChange={e => setAccess({ ...access, email: e.target.value })}
                className="w-full border border-slate-200 rounded-lg p-2.5 text-sm mb-2 focus:outline-none focus:ring-2 focus:ring-green-500" />
              {access.email.trim().toLowerCase() !== access.emp.email.toLowerCase() && (
                <p className="text-xs text-amber-700 mb-2">{tr('The login email will change from')} {access.emp.email} {tr('to')} {access.email.trim().toLowerCase()}.</p>)}
              {access.error && <p className="text-xs text-red-600 mb-2">⚠ {access.error}</p>}
              <div className="flex gap-2 justify-end mt-3">
                <button onClick={() => setAccess(null)} className="px-4 py-2 text-sm text-slate-600 hover:bg-slate-100 rounded-lg transition">{tr('Cancel')}</button>
                <button onClick={handleLoginLink} disabled={access.busy}
                  className="px-4 py-2 text-sm bg-green-600 text-white rounded-lg hover:bg-green-700 disabled:opacity-50 transition">
                  {tr(access.busy ? 'Creating…' : 'Create login link')}</button>
              </div>
            </>) : (<>
              <p className={`text-sm mb-3 ${access.emailed ? 'text-green-700' : 'text-amber-700'}`}>
                {access.emailed ? tr('✅ Emailed to {sentTo}. You can also send it on WhatsApp.', { sentTo: String(access.sentTo) }) : tr('Email is not set up, so send this link to {sentTo} on WhatsApp.', { sentTo: String(access.sentTo) })}
              </p>
              <textarea readOnly rows={3} value={access.link} onFocus={e => e.target.select()}
                className="w-full border border-slate-200 rounded-lg p-2.5 text-xs text-slate-600 mb-2 resize-none" />
              <p className="text-xs text-slate-500 mb-4">{tr('Works once, for 1 hour. They choose a password, then sign in with')} {access.sentTo}.</p>
              <div className="flex flex-wrap gap-2 justify-end">
                <button onClick={() => { navigator.clipboard.writeText(access.link!); showToast(tr('Link copied')) }}
                  className="px-4 py-2 text-sm border border-slate-200 text-slate-700 rounded-lg hover:bg-slate-50 transition">{tr('Copy link')}</button>
                <a href={`https://wa.me/?text=${encodeURIComponent(waText(access))}`} target="_blank" rel="noreferrer"
                  className="px-4 py-2 text-sm bg-green-600 text-white rounded-lg hover:bg-green-700 transition">{tr('WhatsApp')}</a>
                <button onClick={() => setAccess(null)} className="px-4 py-2 text-sm text-slate-600 hover:bg-slate-100 rounded-lg transition">{tr('Close')}</button>
              </div>
            </>)}
          </div>
        </div>
      )}

      {/* Delete modal */}
      {toDelete && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl p-6 w-full max-w-md shadow-xl">
            <h3 className="font-bold text-slate-900 mb-2">{tr('Delete')} {toDelete.full_name}?</h3>
            <p className="text-sm text-slate-600 mb-2">{toDelete.email} · {tr(ROLE_LABEL[toDelete.role] ?? toDelete.role)}</p>
            <ul className="text-sm text-slate-500 list-disc pl-5 space-y-1 mb-5">
              <li>{tr('They can no longer sign in, straight away.')}</li>
              <li>{tr('If they have no work in the CRM yet, the account is deleted completely.')}</li>
              <li>{tr('If quotations, tasks, attendance or projects carry their name, those records are')} <b>{tr('kept')}</b> {tr('and the login is blocked for good (shown as inactive).')}</li>
            </ul>
            <div className="flex gap-2 justify-end">
              <button onClick={() => setToDelete(null)} className="px-4 py-2 text-sm text-slate-600 hover:bg-slate-100 rounded-lg transition">{tr('Cancel')}</button>
              <button onClick={handleDelete} disabled={deleting}
                className="px-4 py-2 text-sm bg-red-600 text-white rounded-lg hover:bg-red-700 disabled:opacity-50 transition">
                {tr(deleting ? 'Deleting…' : 'Delete user')}</button>
            </div>
          </div>
        </div>
      )}

      {/* Reject modal */}
      {rejectId && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl p-6 w-full max-w-sm shadow-xl">
            <h3 className="font-bold text-slate-900 mb-2">{tr('Reject Registration')}</h3>
            <p className="text-sm text-slate-500 mb-4">{tr('Optional reason (logged internally):')}</p>
            <textarea rows={3} value={rejectNote} onChange={e => setRejectNote(e.target.value)}
              placeholder={tr('Reason for rejection…')}
              className="w-full border border-slate-200 rounded-lg p-3 text-sm mb-4 focus:outline-none focus:ring-2 focus:ring-red-400 resize-none" />
            <div className="flex gap-2 justify-end">
              <button onClick={() => { setRejectId(null); setRejectNote('') }}
                className="px-4 py-2 text-sm text-slate-600 hover:bg-slate-100 rounded-lg transition">{tr('Cancel')}</button>
              <button onClick={handleReject} disabled={!!actionId}
                className="px-4 py-2 text-sm bg-red-600 text-white rounded-lg hover:bg-red-700 disabled:opacity-50 transition">{tr('Reject')}</button>
            </div>
          </div>
        </div>
      )}

      <div className="flex-1 p-4 sm:p-6 max-w-6xl mx-auto w-full space-y-5">
        {/* Tabs */}
        <div className="flex gap-1 bg-white rounded-xl p-1 border border-slate-100 shadow-sm w-fit">
          {([['pending','Pending Approvals'], ['employees','All Employees']] as [Tab, string][]).map(([t, label]) => (
            <button key={t} onClick={() => setTab(t)}
              className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-semibold transition ${tab === t ? 'bg-slate-900 text-white' : 'text-slate-500 hover:text-slate-700'}`}>
              {t === 'pending' ? <Clock size={14} /> : <Users size={14} />}
              {tr(label)}
              {t === 'pending' && pending.length > 0 && (
                <span className="bg-red-500 text-white text-[10px] font-bold w-4 h-4 rounded-full flex items-center justify-center">{pending.length}</span>
              )}
              {t === 'employees' && <span className="opacity-50 text-xs">({employees.length})</span>}
            </button>
          ))}
        </div>

        {loading ? (
          <div className="flex justify-center py-20">
            <div className="w-8 h-8 border-2 border-green-500 border-t-transparent rounded-full animate-spin" />
          </div>
        ) : tab === 'pending' ? (
          <div className="bg-white rounded-xl border border-slate-100 shadow-sm overflow-hidden">
            {pending.length === 0 ? (
              <div className="text-center py-16 text-slate-400">
                <UserCheck size={40} className="mx-auto mb-3 opacity-30" />
                <p className="text-sm font-medium">{tr('No pending registrations')}</p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 border-b border-slate-100">
                    <tr>
                      {['Name','Email','Phone','Designation','Department','Requested','Actions'].map(h => (
                        <th key={h} className="text-left px-4 py-3 text-xs font-semibold text-slate-500 uppercase tracking-wide whitespace-nowrap">{tr(h)}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-50">
                    {pending.map(reg => (
                      <tr key={reg.id} className="hover:bg-slate-50 transition">
                        <td className="px-4 py-4 font-semibold text-slate-900 whitespace-nowrap">{reg.full_name}</td>
                        <td className="px-4 py-4 text-slate-600">{reg.email}</td>
                        <td className="px-4 py-4 text-slate-600">{reg.phone ?? '—'}</td>
                        <td className="px-4 py-4 text-slate-600 whitespace-nowrap">{reg.designation ?? '—'}</td>
                        <td className="px-4 py-4 text-slate-600 whitespace-nowrap">{reg.department ?? '—'}</td>
                        <td className="px-4 py-4 text-slate-400 text-xs whitespace-nowrap">
                          {new Date(reg.created_at).toLocaleDateString(loc,{day:'numeric',month:'short',year:'numeric'})}
                        </td>
                        <td className="px-4 py-4">
                          <div className="flex items-center gap-2">
                            <button onClick={() => handleApprove(reg)} disabled={actionId === reg.id}
                              className="flex items-center gap-1.5 px-3 py-1.5 bg-green-600 text-white text-xs font-semibold rounded-lg hover:bg-green-700 disabled:opacity-50 transition">
                              {actionId === reg.id
                                ? <div className="w-3 h-3 border border-white/30 border-t-white rounded-full animate-spin" />
                                : <UserCheck size={13} />}
                              {tr('Approve')}
                            </button>
                            <button onClick={() => setRejectId(reg.id)} disabled={!!actionId}
                              className="flex items-center gap-1.5 px-3 py-1.5 bg-red-50 text-red-600 text-xs font-semibold rounded-lg hover:bg-red-100 border border-red-100 disabled:opacity-50 transition">
                              <UserX size={13} /> {tr('Reject')}
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        ) : (
          <div className="bg-white rounded-xl border border-slate-100 shadow-sm overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 border-b border-slate-100">
                  <tr>
                    {['Name','Email','Designation','Role','Allocates work','Price list access','Quotations','Status','Actions'].map(h => (
                      <th key={h} className="text-left px-4 py-3 text-xs font-semibold text-slate-500 uppercase tracking-wide whitespace-nowrap">{tr(h)}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-50">
                  {employees.map(emp => (
                    <tr key={emp.id} className="hover:bg-slate-50 transition">
                      <td className="px-4 py-4">
                        <div className="flex items-center gap-3">
                          <label className={`relative shrink-0 ${lockedRow(emp) ? 'pointer-events-none' : 'cursor-pointer'}`} title={emp.avatar_url ? tr('Change the photo of {full_name}', { full_name: String(emp.full_name) }) : tr('Add a photo of {full_name}', { full_name: String(emp.full_name) })}>
                            <Avatar name={emp.full_name} url={emp.avatar_url} size={40} className={photoBusy === emp.id ? 'opacity-40' : ''} />
                            {!emp.avatar_url && <span className="absolute -bottom-1 -right-1 w-4 h-4 rounded-full bg-white border border-slate-200 text-[10px] leading-none flex items-center justify-center text-slate-600">+</span>}
                            <input type="file" accept="image/*" className="sr-only" disabled={photoBusy === emp.id}
                              onChange={e => { handlePhoto(emp, e.target.files?.[0]); e.target.value = '' }} aria-label={tr('Photo of {full_name}', { full_name: String(emp.full_name) })} />
                          </label>
                          <div>
                            <p className="font-semibold text-slate-900 whitespace-nowrap">{emp.full_name}</p>
                            {emp.role === 'admin' && <p className={`text-[10px] font-semibold ${emp.super_admin ? 'text-indigo-600' : 'text-purple-600'}`}>{tr(emp.super_admin ? 'SUPER ADMIN' : 'CEO')}</p>}
                            {emp.role === 'employee' && emp.intern && <p className="text-[10px] font-semibold text-sky-700">{tr('INTERN')}</p>}
                            {(() => { const a = ageOf(dobs.get(emp.id)); return a != null && a < 18 && !emp.intern
                              ? <p className="text-[10px] font-semibold text-red-600" title={tr('Under 18: set the Role to Intern')}>{tr('⚠ Under 18 (')}{a}{tr('): make Intern')}</p> : null })()}
                            <label className="mt-0.5 flex items-center gap-1 text-[11px] text-slate-500" title={tr('Date of birth: everyone is reminded on the day, you get an advance alert. Co-workers never see the year.')}>
                              🎂
                              <input type="date" key={dobs.get(emp.id) ?? 'none'} defaultValue={dobs.get(emp.id) ?? ''} disabled={lockedRow(emp)}
                                onBlur={e => { if (e.target.value !== (dobs.get(emp.id) ?? '')) handleDob(emp, e.target.value) }} aria-label={tr('Date of birth of {full_name}', { full_name: String(emp.full_name) })}
                                className="text-[11px] bg-transparent border border-slate-200 rounded px-1 py-0.5 text-slate-700 disabled:border-transparent" />
                            </label>
                            {(emp.role === 'employee' || emp.role === 'task_manager') && !lockedRow(emp) && (
                              <label className="mt-1 flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer whitespace-nowrap" title={tr('Enter the vehicle used (petrol / electric) and the odometer readings at the last clock-out of the day. Paid per km at the rates on the Attendance report.')}>
                                <input type="checkbox" checked={!!emp.vehicle_km} onChange={e => handleVehicleKm(emp, e.target.checked)}
                                  className="accent-green-600" aria-label={tr('Vehicle km for {full_name}', { full_name: String(emp.full_name) })} />
                                {tr('Vehicle km')}
                              </label>
                            )}
                            {emp.avatar_url && !lockedRow(emp) && <button onClick={() => handleRemovePhoto(emp)} className="text-[11px] text-slate-400 hover:text-red-600">{tr('Remove photo')}</button>}
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-4 text-slate-600">{emp.email}</td>
                      <td className="px-4 py-4 text-slate-600 whitespace-nowrap">
                        {lockedRow(emp) || emp.id === meId ? (emp.designation ?? "—") : (
                          <button onClick={() => handleDesignation(emp)} title={tr('Change the designation (e.g. Solar Technician, Helper)')} className="hover:text-green-700 hover:underline text-left">
                            {emp.designation ?? <span className="text-slate-400">{tr('Add…')}</span>}
                          </button>)}
                      </td>
                      <td className="px-4 py-4">
                        <div className="flex items-center gap-1">
                          <Shield size={12} className={emp.role === 'admin' ? 'text-purple-500' : emp.role === 'task_manager' ? 'text-blue-500' : emp.allocation_level ? 'text-green-600' : 'text-slate-400'} />
                          <select value={roleKey(emp)} onChange={e => handleRoleChange(emp, e.target.value)} disabled={emp.id === meId || lockedRow(emp)} title={ROLE_MEANS[roleKey(emp)]}
                            aria-label={tr('Role of {full_name}', { full_name: String(emp.full_name) })}
                            className="text-xs bg-transparent text-slate-700 border border-slate-200 rounded px-1 py-0.5 focus:outline-none cursor-pointer disabled:cursor-default disabled:border-transparent">
                            <option value="employee">{tr('Staff (sales / field)')}</option>
                            <option value="office_assistant">{tr('Office Assistant')}</option>
                            <option value="accounts_mgr">{tr('Accounts Manager')}</option>
                            <option value="intern">{tr('Intern (under 18 / trainee)')}</option>
                            <option value="bdm">{tr('Business Development Manager (BDM)')}</option>
                            <option value="project_mgr">{tr('Project Manager')}</option>
                            <option value="jr_admin">{tr('Jr Admin Manager')}</option>
                            <option value="sr_admin">{tr('Sr Admin Manager')}</option>
                            <option value="task_manager">{tr('Admin manager (full access)')}</option>
                            <option value="super_admin" disabled={meSuper}>{tr('Super Admin (all CEO powers)')}</option>
                            <option value="admin" disabled={meSuper}>{tr('CEO (admin)')}</option>
                          </select>
                        </div>
                      </td>
                      <td className="px-4 py-4">
                        <span className="text-xs text-slate-600">{
                          tr(emp.role === 'admin' || emp.role === 'task_manager' || emp.allocation_level === 'senior' ? 'Anyone'
                          : emp.allocation_level === 'junior' ? 'Anyone except Sr Admin Manager'
                          : emp.allocation_level === 'project' ? 'Anyone except Sr Admin Manager'
                          : emp.allocation_level === 'bdm' ? 'Sales team and self' : '—')}</span>
                        {emp.role === 'employee' && !emp.allocation_level && isSalesStaff(emp.designation) && (
                          <span className="block text-[10px] text-slate-400">{tr('Sales team · BDM can give work')}</span>)}
                        {emp.role === 'employee' && emp.allocation_level !== 'senior' && emp.allocation_level !== 'bdm' && !lockedRow(emp) && (
                          <label className="mt-1 flex items-center gap-1.5 text-[11px] text-slate-600 cursor-pointer whitespace-nowrap" title={tr('The Business Development Manager can give this person work')}>
                            <input type="checkbox" checked={!!emp.bdm_team} onChange={e => handleBdmTeam(emp, e.target.checked)}
                              className="accent-green-600" aria-label={tr('BDM\'s team: {full_name}', { full_name: String(emp.full_name) })} />
                            {tr('BDM\'s team')}
                          </label>)}
                        {emp.role !== 'admin' && !lockedRow(emp) && (
                          <label className="mt-1 flex items-center gap-1.5 text-[11px] text-slate-600 whitespace-nowrap" title={tr('Daily progress report. Automatic: admin manager, Sr / Jr Admin Manager, Project Manager, office assistant')}>
                            {tr('Daily report')}
                            <select value={emp.dpr_required === true ? 'yes' : emp.dpr_required === false ? 'no' : ''} onChange={e => handleDpr(emp, e.target.value)}
                              className="text-[11px] bg-transparent border border-slate-200 rounded px-1 py-0.5" aria-label={tr('Daily report for {full_name}', { full_name: String(emp.full_name) })}>
                              <option value="">{tr('Auto (')}{tr(dprAuto(emp.role, emp.allocation_level, emp.designation) ? 'yes' : 'no')})</option>
                              <option value="yes">{tr('Required')}</option>
                              <option value="no">{tr('Not required')}</option>
                            </select>
                          </label>)}
                      </td>
                      <td className="px-4 py-4">
                        {emp.role === 'admin' ? <span className="text-xs text-slate-500">{tr('Full (CEO)')}</span> : emp.intern ? <span className="text-xs text-slate-400">{tr('None (intern)')}</span> : (
                          <select value={emp.price_access ?? ''} onChange={e => handlePriceAccess(emp.id, e.target.value)} aria-label={tr('Price list access for {full_name}', { full_name: String(emp.full_name) })}
                            className="text-xs bg-transparent text-slate-700 border border-slate-200 rounded px-1 py-0.5 cursor-pointer">
                            <option value="">{tr('None')}</option>
                            <option value="prices">{tr('Supplier prices')}</option>
                            <option value="prices_and_margin">{tr('Prices & margin')}</option>
                          </select>
                        )}
                      </td>
                      <td className="px-4 py-4">
                        {emp.role === 'admin' ? <span className="text-xs text-slate-500">{tr('Full (CEO)')}</span> : emp.intern ? <span className="text-xs text-slate-400">{tr('Own work only (intern)')}</span> : (
                          <label className="flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer whitespace-nowrap" title={tr('See and edit every quotation, and delete wrong ones')}>
                            <input type="checkbox" checked={!!emp.quotation_access} onChange={e => handleQuotationAccess(emp, e.target.checked)}
                              className="accent-green-600" aria-label={tr('Quotations edit and delete for {full_name}', { full_name: String(emp.full_name) })} />
                            {tr('Edit & delete')}
                          </label>
                        )}
                        {emp.role === 'employee' && !emp.intern && !emp.quotation_access && (
                          <label className="mt-1 flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer whitespace-nowrap" title={tr('See every quotation and log phone enquiries. Changes are sent to you for approval.')}>
                            <input type="checkbox" checked={!!emp.quotation_view} onChange={e => handleQuotationView(emp, e.target.checked)}
                              className="accent-green-600" aria-label={tr('Quotations view all for {full_name}', { full_name: String(emp.full_name) })} />
                            {tr('View all · changes need you')}
                          </label>
                        )}
                        {emp.role === 'employee' && !emp.intern && !lockedRow(emp) && (
                          <label className="mt-1 flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer whitespace-nowrap" title={tr('Raise, record and cancel project invoices and see the monthly GST register. The number series stays with you.')}>
                            <input type="checkbox" checked={!!emp.invoice_access} onChange={e => handleInvoiceAccess(emp, e.target.checked)}
                              className="accent-green-600" aria-label={tr('Invoices for {full_name}', { full_name: String(emp.full_name) })} />
                            {tr('Invoices')}
                          </label>
                        )}
                        {emp.role === 'employee' && !emp.intern && !emp.allocation_level && !lockedRow(emp) && (
                          <label className="mt-1 flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer whitespace-nowrap" title={tr('See everyone\'s attendance, leave and late marks, and the monthly attendance report. View only: corrections stay with you.')}>
                            <input type="checkbox" checked={!!emp.attendance_monitor} onChange={e => handleAttendanceMonitor(emp, e.target.checked)}
                              className="accent-green-600" aria-label={tr('Attendance view all for {full_name}', { full_name: String(emp.full_name) })} />
                            {tr('Attendance · view all')}
                          </label>
                        )}
                      </td>
                      <td className="px-4 py-4">
                        <span className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-semibold ${emp.status === 'active' ? 'bg-green-100 text-green-700' : 'bg-slate-100 text-slate-500'}`}>
                          {emp.status}
                        </span>
                      </td>
                      <td className="px-4 py-4">
                        {emp.id === meId ? <span className="text-xs text-slate-400">{tr('You')}</span> : lockedRow(emp) ? <span className="text-xs text-slate-400">{tr('Only the CEO can change')}</span> : (
                        <div className="flex items-center gap-2">
                        <button onClick={() => setAccess({ emp, email: emp.email, busy: false })} title={tr('Correct the login email or send a set-password link')}
                          className="flex items-center gap-1 px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-100 transition whitespace-nowrap">
                          <KeyRound size={12} /> {tr('Login link')}
                        </button>
                        <button onClick={() => handleStatusToggle(emp)}
                          className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition ${emp.status === 'active' ? 'bg-red-50 text-red-600 hover:bg-red-100 border border-red-100' : 'bg-green-50 text-green-600 hover:bg-green-100 border border-green-100'}`}>
                          {tr(emp.status === 'active' ? 'Deactivate' : 'Activate')}
                        </button>
                        <button onClick={() => setToDelete(emp)} title={tr('Delete {full_name}', { full_name: String(emp.full_name) })} aria-label={tr('Delete {full_name}', { full_name: String(emp.full_name) })}
                          className="p-1.5 rounded-lg text-red-500 hover:bg-red-50 border border-transparent hover:border-red-100 transition">
                          <Trash2 size={14} />
                        </button>
                        </div>)}
                      </td>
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
