'use client'

import { useEffect, useState, useCallback } from 'react'
import { createClient } from '@/lib/supabase/client'
import Header from '@/components/staff/Header'
import Link from 'next/link'
import { Plus, Briefcase, MapPin, Calendar, FileText, X, Loader2, ChevronRight } from 'lucide-react'
import { format } from 'date-fns'
import { useAutoRefresh } from '@/lib/auto-refresh'
import { useI18n } from '@/lib/i18n'

interface Project {
  id: string; project_number: string; name: string; customer_name: string | null
  site_address: string | null; project_type: string | null; capacity_kwp: number | null
  start_date: string | null; expected_completion: string | null; status: string
}
interface Employee { id: string; full_name: string; role?: string; designation?: string | null }
// The database action that assigns a person and creates their job card (project_team_v1.sql)
const assignError = (msg: string) => /assign_to_project|schema cache|Could not find the function/i.test(msg)
  ? 'This needs the latest database update (supabase/project_team_v1.sql).' : msg

const STATUS_COLORS: Record<string, string> = {
  planning: 'bg-slate-100 text-slate-600', in_progress: 'bg-blue-100 text-blue-700',
  on_hold: 'bg-amber-100 text-amber-700', completed: 'bg-green-100 text-green-700',
  cancelled: 'bg-red-100 text-red-600',
}
const PROJECT_TYPES = ['residential','commercial','industrial','street_light','solar_pump','hybrid']

export default function ProjectsPage() {
  const { t: tr, dfLocale, loc } = useI18n()
  const supabase = createClient()
  const [projects,  setProjects]  = useState<Project[]>([])
  const [employees, setEmployees] = useState<Employee[]>([])
  const [loading,   setLoading]   = useState(true)
  const [showForm,  setShowForm]  = useState(false)
  const [creating,  setCreating]  = useState(false)
  const [toast,     setToast]     = useState('')
  const [form, setForm] = useState({
    name: '', customer_name: '', site_address: '', project_type: 'residential',
    capacity_kwp: '', start_date: '', expected_completion: '', notes: '', assignees: [] as string[],
  })

  // Job card creation modal state
  const [jobCardModal, setJobCardModal] = useState<{ project: Project } | null>(null)
  const [onProject, setOnProject] = useState<Set<string>>(new Set())        // already assigned to this project
  const [openCards, setOpenCards] = useState<Record<string, string>>({})     // employee → open job card number
  const [loadingProjEmps, setLoadingProjEmps] = useState(false)
  const [jobCardError, setJobCardError] = useState('')
  const [jobCardForm, setJobCardForm] = useState({ employee_id: '', role_in_project: '', start_date: '' })
  const [creatingJobCard, setCreatingJobCard] = useState(false)

  const showToast = (msg: string) => { setToast(msg); setTimeout(() => setToast(''), 3500) }

  // Any active staff member can be given a job card; people already on the project are listed first
  const openJobCardModal = async (project: Project) => {
    setJobCardModal({ project })
    setJobCardError('')
    setJobCardForm({ employee_id: '', role_in_project: '', start_date: project.start_date ?? new Date().toISOString().slice(0, 10) })
    setLoadingProjEmps(true)
    const [{ data: pe }, { data: jc }] = await Promise.all([
      supabase.from('project_employees').select('employee_id').eq('project_id', project.id).is('released_date', null),
      supabase.from('job_cards').select('employee_id, job_card_number, status').eq('project_id', project.id).neq('status', 'completed'),
    ])
    setOnProject(new Set(((pe ?? []) as { employee_id: string }[]).map(x => x.employee_id)))
    setOpenCards(Object.fromEntries(((jc ?? []) as { employee_id: string; job_card_number: string }[]).map(x => [x.employee_id, x.job_card_number])))
    setLoadingProjEmps(false)
  }

  // Assigns the person to the project and creates their job card in one step (the database checks who may)
  const handleCreateJobCard = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!jobCardModal || !jobCardForm.employee_id) return
    setCreatingJobCard(true); setJobCardError('')
    const { data, error } = await supabase.rpc('assign_to_project', {
      p_project: jobCardModal.project.id,
      p_employee: jobCardForm.employee_id,
      p_role: jobCardForm.role_in_project.trim() || null,
      p_start: jobCardForm.start_date || null,
    })
    setCreatingJobCard(false)
    if (error) { setJobCardError(assignError(error.message)); return }
    const who = employees.find(x => x.id === jobCardForm.employee_id)?.full_name ?? 'Staff'
    showToast(tr('✅ Job card {v1} created for {who}', { v1: String(data ?? ''), who: String(who) }))
    setJobCardModal(null)
  }

  const loadData = useCallback(async () => {
    const [{ data: proj }, { data: emps }] = await Promise.all([
      supabase.from('projects').select('*').order('created_at', { ascending: false }),
      supabase.from('profiles').select('id,full_name,role,designation').eq('status','active').order('full_name'),
    ])
    if (proj) setProjects(proj as Project[])
    if (emps) setEmployees(emps as Employee[])
    setLoading(false)
  }, [])

  useEffect(() => { loadData() }, [loadData])
  useAutoRefresh(loadData)

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault(); setCreating(true)
    const { data: { user } } = await supabase.auth.getUser()

    const { data: newProj, error } = await supabase.from('projects').insert({
      name: form.name, customer_name: form.customer_name || null,
      site_address: form.site_address || null, project_type: form.project_type,
      capacity_kwp: form.capacity_kwp ? parseFloat(form.capacity_kwp) : null,
      start_date: form.start_date || null, expected_completion: form.expected_completion || null,
      notes: form.notes || null, status: 'planning', created_by: user?.id,
    }).select().single()

    if (error || !newProj) { showToast(tr('❌ Failed to create project')); setCreating(false); return }

    let notAssigned = 0
    for (const eid of form.assignees) {
      const { error: aErr } = await supabase.rpc('assign_to_project', {
        p_project: (newProj as Project).id, p_employee: eid, p_role: null, p_start: form.start_date || null })
      if (aErr) { notAssigned++; console.warn('[projects] assign failed:', aErr.message) }
    }

    showToast(notAssigned
      ? tr('⚠ Project {project_number} created, but {notAssigned} of {length} people could not be assigned. Use "Create Job Card" to add them.', { project_number: String((newProj as Project).project_number), notAssigned: String(notAssigned), length: String(form.assignees.length) })
      : tr('✅ Project {project_number} created{v2}', { project_number: String((newProj as Project).project_number), v2: String(form.assignees.length ? ` — ${form.assignees.length} job card${form.assignees.length > 1 ? 's' : ''} created` : '') }))
    setProjects(prev => [newProj as Project, ...prev])
    setForm({ name:'', customer_name:'', site_address:'', project_type:'residential', capacity_kwp:'', start_date:'', expected_completion:'', notes:'', assignees:[] })
    setShowForm(false); setCreating(false)
  }

  const toggleAssignee = (id: string) =>
    setForm(prev => ({ ...prev, assignees: prev.assignees.includes(id) ? prev.assignees.filter(a => a !== id) : [...prev.assignees, id] }))

  const handleStatusChange = async (id: string, status: string) => {
    await supabase.from('projects').update({ status }).eq('id', id)
    setProjects(prev => prev.map(p => p.id === id ? { ...p, status } : p))
  }

  return (
    <div className="flex flex-col min-h-screen bg-slate-50">
      <Header title="Projects" subtitle="Create and manage solar installation projects" />
      {toast && <div className="fixed top-4 right-4 z-50 bg-slate-900 text-white px-5 py-3 rounded-xl shadow-xl text-sm">{toast}</div>}

      {/* Create Job Card Modal */}
      {jobCardModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 backdrop-blur-sm">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md overflow-hidden">
            <div className="bg-gradient-to-br from-green-600 to-green-700 px-6 py-5 flex items-start justify-between gap-3">
              <div>
                <p className="text-green-100 text-xs mb-0.5">{tr('Create Job Card for')}</p>
                <h3 className="text-white font-bold text-base leading-tight">{jobCardModal.project.name}</h3>
                <p className="text-green-100 text-xs font-mono mt-0.5">{jobCardModal.project.project_number}</p>
              </div>
              <button onClick={() => setJobCardModal(null)} className="text-white/70 hover:text-white transition mt-0.5">
                <X size={20} />
              </button>
            </div>

            <form onSubmit={handleCreateJobCard} className="p-6 space-y-4">
              <div>
                <label className="text-xs font-medium text-slate-600 mb-1.5 block">
                  {tr('Assign Employee')} <span className="text-red-400">*</span>
                </label>
                {loadingProjEmps ? (
                  <div className="flex items-center gap-2 text-sm text-slate-400 py-2">
                    <Loader2 size={14} className="animate-spin" /> {tr('Loading employees…')}
                  </div>
                ) : (() => {
                  const staffList = employees.filter(x => x.role !== 'admin')
                  const label = (x: Employee) => `${x.full_name}${x.designation ? ' · ' + x.designation : ''}${openCards[x.id] ? ` — has job card ${openCards[x.id]}` : ''}`
                  const onP = staffList.filter(x => onProject.has(x.id)), rest = staffList.filter(x => !onProject.has(x.id))
                  return (<>
                    <select
                      required
                      value={jobCardForm.employee_id}
                      onChange={e => { setJobCardForm(p => ({ ...p, employee_id: e.target.value })); setJobCardError('') }}
                      className="w-full px-3 py-2.5 border border-slate-200 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-green-500"
                    >
                      <option value="">{tr('Select employee…')}</option>
                      {onP.length > 0 && <optgroup label={tr('Already on this project')}>
                        {onP.map(x => <option key={x.id} value={x.id} disabled={!!openCards[x.id]}>{label(x)}</option>)}</optgroup>}
                      <optgroup label={tr(onP.length ? 'Other staff (added to the project)' : 'Staff (added to the project)')}>
                        {rest.map(x => <option key={x.id} value={x.id} disabled={!!openCards[x.id]}>{label(x)}</option>)}</optgroup>
                    </select>
                    <p className="text-[11px] text-slate-400 mt-1">{tr('Choosing someone adds them to this project and creates their job card.')}</p>
                  </>)
                })()}
              </div>

              <div>
                <label className="text-xs font-medium text-slate-600 mb-1.5 block">{tr('Role in Project')}</label>
                <input
                  type="text"
                  value={jobCardForm.role_in_project}
                  onChange={e => setJobCardForm(p => ({ ...p, role_in_project: e.target.value }))}
                  placeholder={tr('e.g. Panel Installer, Electrician, Supervisor')}
                  className="w-full px-3 py-2.5 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-green-500"
                />
              </div>

              <div>
                <label className="text-xs font-medium text-slate-600 mb-1.5 block">{tr('Start Date')}</label>
                <input
                  type="date"
                  value={jobCardForm.start_date}
                  onChange={e => setJobCardForm(p => ({ ...p, start_date: e.target.value }))}
                  className="w-full px-3 py-2.5 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-green-500"
                />
              </div>

              {jobCardError && <p role="alert" className="text-sm text-red-700 bg-red-50 border border-red-100 rounded-lg px-3 py-2">{jobCardError}</p>}
              <div className="flex gap-2 justify-end pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setJobCardModal(null)}
                  className="px-4 py-2 text-sm text-slate-600 hover:bg-slate-100 rounded-lg transition"
                >
                  {tr('Cancel')}
                </button>
                <button
                  type="submit"
                  disabled={creatingJobCard || loadingProjEmps || !jobCardForm.employee_id}
                  className="px-5 py-2 bg-green-600 text-white text-sm font-semibold rounded-lg hover:bg-green-700 disabled:opacity-50 transition flex items-center gap-2"
                >
                  {creatingJobCard && <Loader2 size={14} className="animate-spin" />}
                  {tr(creatingJobCard ? 'Creating…' : 'Create Job Card')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <div className="flex-1 p-4 sm:p-6 max-w-7xl mx-auto w-full space-y-5">
        <div className="flex justify-between items-center">
          <p className="text-sm text-slate-500">{projects.length} {tr('projects total')}</p>
          <button onClick={() => setShowForm(!showForm)}
            className="flex items-center gap-2 px-4 py-2 bg-green-600 text-white rounded-xl text-sm font-semibold hover:bg-green-700 transition shadow-sm">
            <Plus size={16} /> {tr('New Project')}
          </button>
        </div>

        {showForm && (
          <div className="bg-white rounded-xl border border-slate-100 shadow-sm p-6">
            <h3 className="font-bold text-slate-900 mb-5">{tr('Create New Project')}</h3>
            <form onSubmit={handleCreate} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <input required value={form.name} onChange={e => setForm(p => ({ ...p, name: e.target.value }))}
                  placeholder={tr('Project name *')} className="px-4 py-2.5 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-green-500" />
                <input value={form.customer_name} onChange={e => setForm(p => ({ ...p, customer_name: e.target.value }))}
                  placeholder={tr('Customer name')} className="px-4 py-2.5 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-green-500" />
                <input value={form.site_address} onChange={e => setForm(p => ({ ...p, site_address: e.target.value }))}
                  placeholder={tr('Site address')} className="sm:col-span-2 px-4 py-2.5 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-green-500" />
                <select value={form.project_type} onChange={e => setForm(p => ({ ...p, project_type: e.target.value }))}
                  className="px-4 py-2.5 border border-slate-200 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-green-500">
                  {PROJECT_TYPES.map(t => <option key={t} value={t}>{t.replace('_',' ').replace(/\b\w/g,l=>l.toUpperCase())}</option>)}
                </select>
                <input type="number" step="0.1" value={form.capacity_kwp}
                  onChange={e => setForm(p => ({ ...p, capacity_kwp: e.target.value }))}
                  placeholder={tr('Capacity (kWp)')} className="px-4 py-2.5 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-green-500" />
                <div><label className="text-xs text-slate-500 mb-1 block">{tr('Start Date')}</label>
                  <input type="date" value={form.start_date} onChange={e => setForm(p => ({ ...p, start_date: e.target.value }))}
                    className="w-full px-4 py-2.5 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-green-500" /></div>
                <div><label className="text-xs text-slate-500 mb-1 block">{tr('Expected Completion')}</label>
                  <input type="date" value={form.expected_completion} onChange={e => setForm(p => ({ ...p, expected_completion: e.target.value }))}
                    className="w-full px-4 py-2.5 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-green-500" /></div>
              </div>
              <div>
                <label className="text-sm font-medium text-slate-700 mb-2 block">
                  {tr('Assign Employees')} <span className="text-xs text-green-600 font-normal">{tr('(Job cards auto-created for each)')}</span>
                </label>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 max-h-40 overflow-y-auto border border-slate-100 rounded-lg p-2">
                  {employees.map(emp => (
                    <label key={emp.id} className="flex items-center gap-2 cursor-pointer p-2 rounded-lg hover:bg-slate-50">
                      <input type="checkbox" checked={form.assignees.includes(emp.id)} onChange={() => toggleAssignee(emp.id)} className="rounded accent-green-600" />
                      <span className="text-xs text-slate-700 truncate">{emp.full_name}</span>
                    </label>
                  ))}
                </div>
              </div>
              <div className="flex gap-2 justify-end">
                <button type="button" onClick={() => setShowForm(false)} className="px-4 py-2 text-sm text-slate-600 hover:bg-slate-100 rounded-lg">{tr('Cancel')}</button>
                <button type="submit" disabled={creating} className="px-5 py-2 bg-green-600 text-white text-sm rounded-lg hover:bg-green-700 disabled:opacity-50 transition">
                  {tr(creating ? 'Creating…' : 'Create Project')}
                </button>
              </div>
            </form>
          </div>
        )}

        {loading ? (
          <div className="flex justify-center py-16"><div className="w-8 h-8 border-2 border-green-500 border-t-transparent rounded-full animate-spin" /></div>
        ) : projects.length === 0 ? (
          <div className="bg-white rounded-xl border border-slate-100 p-16 text-center">
            <Briefcase size={40} className="mx-auto mb-3 text-slate-300" />
            <p className="text-slate-400 text-sm">{tr('No projects yet. Create your first project!')}</p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {projects.map(proj => (
              <div key={proj.id} className="bg-white rounded-xl border border-slate-100 shadow-sm hover:shadow-md transition p-5">
                <div className="flex items-start justify-between gap-2 mb-3">
                  <div>
                    <p className="text-xs text-slate-400 font-mono">{proj.project_number}</p>
                    <h4 className="font-bold text-slate-900 text-sm mt-0.5">{proj.name}</h4>
                  </div>
                  <select value={proj.status} onChange={e => handleStatusChange(proj.id, e.target.value)}
                    className={`text-[10px] font-semibold px-2 py-1 rounded-full border-0 focus:outline-none cursor-pointer ${STATUS_COLORS[proj.status]}`}>
                    {['planning','in_progress','on_hold','completed','cancelled'].map(s => (
                      <option key={s} value={s}>{s.replace('_',' ')}</option>
                    ))}
                  </select>
                </div>
                {proj.customer_name && <p className="text-xs text-slate-600 mb-1">👤 {proj.customer_name}</p>}
                {proj.site_address && (
                  <p className="text-xs text-slate-500 flex items-start gap-1 mb-1">
                    <MapPin size={10} className="shrink-0 mt-0.5" /> {proj.site_address}
                  </p>
                )}
                <div className="flex items-center gap-3 mt-3 text-xs text-slate-500">
                  {proj.capacity_kwp && <span>⚡ {proj.capacity_kwp} {tr('kWp')}</span>}
                  {proj.project_type && <span className="capitalize">{proj.project_type.replace('_',' ')}</span>}
                </div>
                {(proj.start_date || proj.expected_completion) && (
                  <div className="flex items-center gap-1 mt-2 text-xs text-slate-400">
                    <Calendar size={10} />
                    {proj.start_date && format(new Date(proj.start_date), 'dd MMM yy', { locale: dfLocale })}
                    {proj.expected_completion && ` → ${format(new Date(proj.expected_completion), 'dd MMM yy', { locale: dfLocale })}`}
                  </div>
                )}

                <div className="flex items-center gap-2 mt-4 pt-4 border-t border-slate-100">
                  <Link
                    href={`/staff/projects/${proj.id}`}
                    className="flex-1 flex items-center justify-center gap-1.5 py-2 bg-emerald-50 text-emerald-700 text-xs font-semibold rounded-lg hover:bg-emerald-100 transition"
                  >
                    {tr('Milestones')} <ChevronRight size={11} />
                  </Link>
                  <Link
                    href={`/staff/job-cards?project=${proj.id}`}
                    className="flex-1 flex items-center justify-center gap-1.5 py-2 bg-slate-50 text-slate-600 text-xs font-semibold rounded-lg hover:bg-slate-100 transition"
                  >
                    <FileText size={12} /> {tr('View Jobs')} <ChevronRight size={11} />
                  </Link>
                  <button
                    onClick={() => openJobCardModal(proj)}
                    className="flex-1 flex items-center justify-center gap-1.5 py-2 bg-green-50 text-green-700 text-xs font-semibold rounded-lg hover:bg-green-100 transition"
                  >
                    <Plus size={12} /> {tr('Add Job Card')}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
