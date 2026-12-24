'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { ArrowLeft, Loader2, Printer, CheckCircle, AlertTriangle } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import OngoingJobCardForm from '@/components/staff/OngoingJobCardForm'
import DeleteProjectButton from '@/components/staff/DeleteProjectButton'
import CommissioningChecklist from '@/components/staff/CommissioningChecklist'
import ProjectInvoiceCard from '@/components/staff/ProjectInvoiceCard'
import JobCosting from '@/components/staff/JobCosting'
import CriticalPath from '@/components/staff/CriticalPath'
import QualityBox from '@/components/staff/QualityBox'
import { referralLink, daysBetween } from '@/lib/growth'
import { STAGE_STATUS_LABELS, milestoneProgress, inr, todayIso, isManager, REGION_LABELS, whatsappLink, type Role } from '@/lib/workflow'
import { useAutoRefresh } from '@/lib/auto-refresh'
import { useI18n } from '@/lib/i18n'

interface Stage { id: string; stage_code: string; stage_name: string; phase: string | null; sort_order: number; status: string
  planned_date: string | null; actual_date: string | null; notes: string | null; is_subsidy: boolean; updated_by_name: string | null; updated_at: string }
interface Payment { id: string; milestone_name: string; percentage: number | null; amount: number; status: string; paid_date: string | null; payment_mode: string | null; reference_number: string | null
  due_date: string | null; amount_received?: number | null }
interface Project { id: string; project_number: string; job_number: string | null; name: string; customer_name: string | null; customer_mobile: string | null
  site_address: string | null; capacity_kwp: number | null; project_type: string | null; region: string | null; subsidy_job: boolean; order_value: number | null
  status: string; start_date: string | null; target_commissioning: string | null; notes: string | null; quotation_id: string | null; admin_officer_id: string | null
  legacy_ref?: string | null; onboarded_at?: string | null; referral_code?: string | null; report_token?: string | null }
interface Person { id: string; full_name: string; role: Role }

const INPUT = 'border border-slate-200 rounded-lg px-2.5 py-1.5 text-sm w-full bg-white disabled:bg-slate-50 disabled:text-slate-500'
const CARD = 'bg-white rounded-xl border border-slate-100 shadow-sm'
const PROJECT_STATUS: Record<string, string> = { planning: 'Planning', in_progress: 'In progress', on_hold: 'On hold', completed: 'Completed', cancelled: 'Cancelled' }

export default function ProjectDetailPage({ params }: { params: { id: string } }) {
  const { t: tr } = useI18n()
  const supabase = createClient()
  const [me, setMe] = useState<{ id: string; role: Role; invoice_access?: boolean; allocation_level?: string | null } | null>(null)
  const [p, setP] = useState<Project | null>(null)
  const [stages, setStages] = useState<Stage[]>([])
  const [payments, setPayments] = useState<Payment[]>([])
  // Numbered receipts for the money received (payment_receipt_v1.sql)
  const [receipts, setReceipts] = useState<{ id: string; payment_id: string; receipt_number: string | null; amount: number; received_on: string; mode: string | null; cancelled_at?: string | null }[]>([])
  const [team, setTeam] = useState<{ job_card_number: string; id: string; profiles: { full_name: string } | null; current_stage: number | null }[]>([])
  const [staff, setStaff] = useState<Person[]>([])
  const [changed, setChanged] = useState<Set<string>>(new Set())
  const [msg, setMsg] = useState<{ t: string; ok: boolean } | null>(null)
  const [saving, setSaving] = useState(false)
  const [loading, setLoading] = useState(true)
  const [teamIds, setTeamIds] = useState<string[]>([])
  const [hasAmc, setHasAmc] = useState<boolean | null>(null)
  const [commissioned, setCommissioned] = useState(false)
  const [payForm, setPayForm] = useState<{ id: string; amount: string; mode: string; ref: string; date: string } | null>(null)
  // Closing the job card (project_closure_v1.sql): what is still needed; null before that update
  const [closure, setClosure] = useState<string[] | null>(null)
  const [savedStatus, setSavedStatus] = useState<string>('')
  const [failed, setFailed] = useState<Record<string, string>>({})
  // Add a person to the team (creates their job card); the database checks who may give work to whom
  const [addWho, setAddWho] = useState('')
  const [addRole, setAddRole] = useState('')
  const [adding, setAdding] = useState(false)
  const [addMsg, setAddMsg] = useState<{ t: string; ok: boolean } | null>(null)
  const addToTeam = async () => {
    if (!addWho) return
    setAdding(true); setAddMsg(null)
    const { data, error } = await supabase.rpc('assign_to_project', { p_project: params.id, p_employee: addWho, p_role: addRole.trim() || null, p_start: null })
    setAdding(false)
    if (error) { setAddMsg({ t: /assign_to_project|schema cache|Could not find the function/i.test(error.message) ? 'This needs the latest database update (supabase/project_team_v1.sql).' : error.message, ok: false }); return }
    setAddMsg({ t: `Job card ${data ?? ''} created for ${staff.find(x => x.id === addWho)?.full_name ?? 'them'} — they have been told.`, ok: true })
    setAddWho(''); setAddRole(''); load()
  }

  const load = useCallback(async () => {
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return
    const [{ data: prof }, { data: proj }, { data: st }, { data: pay }, { data: jc }, { data: ppl }] = await Promise.all([
      supabase.from('profiles').select('*').eq('id', user.id).single(),
      supabase.from('projects').select('*').eq('id', params.id).maybeSingle(),
      supabase.from('project_stage_history').select('*').eq('project_id', params.id).order('sort_order'),
      supabase.from('project_payments').select('*').eq('project_id', params.id).order('created_at'),
      supabase.from('job_cards').select('id, job_card_number, current_stage, profiles:employee_id ( full_name )').eq('project_id', params.id),
      supabase.from('profiles').select('id, full_name, role').eq('status', 'active').order('full_name'),
    ])
    setMe(prof as { id: string; role: Role; invoice_access?: boolean; allocation_level?: string | null }); setP(proj as Project | null); setStages((st ?? []) as Stage[])
    setPayments((pay ?? []) as Payment[]); setTeam((jc ?? []) as unknown as typeof team); setStaff((ppl ?? []) as Person[])
    setChanged(new Set()); setFailed({}); setSavedStatus((proj as Project | null)?.status ?? ''); setLoading(false)
    supabase.rpc('project_closure_missing', { p_project: params.id }).then(({ data, error }) => setClosure(error ? null : (data as string[]) ?? []))
    supabase.from('payment_receipts').select('*').eq('project_id', params.id).order('received_on').order('created_at')
      .then(({ data }) => setReceipts((data ?? []) as typeof receipts))
    const [{ data: pe }, amc] = await Promise.all([
      supabase.from('project_employees').select('employee_id').eq('project_id', params.id).is('released_date', null),
      supabase.from('service_contracts').select('id').eq('project_id', params.id).eq('status', 'active').limit(1),
    ])
    setTeamIds((pe ?? []).map((x: { employee_id: string }) => x.employee_id))
    setHasAmc(amc.error ? null : (amc.data ?? []).length > 0)
    setCommissioned(((st ?? []) as Stage[]).some(x => x.stage_code === 'commissioning' && x.status === 'completed'))
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.id])
  useEffect(() => { load() }, [load])
  useAutoRefresh(load)

  if (loading) return <div className="flex items-center justify-center h-screen"><Loader2 className="animate-spin text-green-600" /></div>
  if (!p || !me) return <div className="p-10 text-center text-slate-500">{tr('Project not found, or you do not have access to it.')} <Link href="/staff/projects" className="text-green-700 underline">{tr('Back')}</Link></div>

  const ceo = me.role === 'admin'
  // The Project Manager works on every project like its officer (project_manager_access_v1.sql)
  const canTrack = isManager(me.role) || p.admin_officer_id === me.id || me.allocation_level === 'project'
  const prog = milestoneProgress(stages)
  const today = todayIso()
  const say = (t: string, ok = true) => { setMsg({ t, ok }); setTimeout(() => setMsg(null), 4500) }
  const editStage = (id: string, k: keyof Stage, v: string) => {
    setStages(s => s.map(x => x.id === id ? { ...x, [k]: v || null } as Stage : x))
    setChanged(c => new Set(c).add(id))
  }

  // Saves every changed milestone on its own (one refused milestone does not stop the others), then the
  // project's own details ('project' in the change list is not a milestone). Refused ones stay marked.
  async function saveAll() {
    setSaving(true)
    const bad: Record<string, string> = {}
    for (const id of Array.from(changed)) {
      if (id === 'project') continue
      const st = stages.find(x => x.id === id)
      if (!st) continue
      const { error } = await supabase.from('project_stage_history')
        .update({ status: st.status, planned_date: st.planned_date, actual_date: st.actual_date, notes: st.notes }).eq('id', id)
      if (error) bad[id] = error.message
    }
    let projectError = ''
    if (changed.has('project') && canTrack) {
      const { error } = await supabase.from('projects').update({
        status: p!.status, start_date: p!.start_date, target_commissioning: p!.target_commissioning, notes: p!.notes,
        customer_name: p!.customer_name?.trim() || null, customer_mobile: p!.customer_mobile?.trim() || null,
        site_address: p!.site_address?.trim() || null, capacity_kwp: p!.capacity_kwp,
      }).eq('id', p!.id)
      if (error) projectError = error.message
    }
    setSaving(false)
    const nBad = Object.keys(bad).length + (projectError ? 1 : 0)
    if (!nBad) { say(tr('Saved')); await load(); return }
    // Keep what failed on screen (with the reason); everything else is saved
    const keep = new Set([...Object.keys(bad), ...(projectError ? ['project'] : [])])
    setChanged(keep); setFailed(bad)
    if (projectError) setP(x => x ? { ...x, status: savedStatus } : x)
    supabase.rpc('project_closure_missing', { p_project: params.id }).then(({ data, error }) => { if (!error) setClosure((data as string[]) ?? []) })
    say(projectError ? projectError.replace(/^.*?The job card cannot be closed yet\./, 'The job card cannot be closed yet.') : tr('{nBad} milestone{v2} could not be saved — see the red notes. Everything else is saved.', { nBad: String(nBad), v2: String(nBad > 1 ? 's' : '') }), false)
  }

  async function appoint(officer: string) {
    const { error } = await supabase.from('projects').update({ admin_officer_id: officer || null }).eq('id', p!.id)
    if (error) return say(error.message, false)
    if (officer) await supabase.from('notifications').insert({ user_id: officer, type: 'project', title: 'You are the administrative officer for a job card',
      message: `${p!.job_number ?? p!.project_number} · ${p!.customer_name ?? ''}`, link: `/staff/projects/${p!.id}` })
    say(tr(officer ? 'Officer appointed' : 'Officer removed')); load()
  }

  const left = (x: Payment) => Number(x.amount) - Number(x.amount_received ?? 0)
  async function recordPayment() {
    if (!payForm) return
    const { data, error } = await supabase.rpc('record_payment', { p_payment: payForm.id, p_amount: Number(payForm.amount), p_mode: payForm.mode,
      p_ref: payForm.ref, p_date: payForm.date })
    if (error) {
      // Before growth_v1.sql: fall back to marking the whole payment paid
      if (/record_payment|schema cache|Could not find/i.test(error.message)) {
        const { error: e2 } = await supabase.from('project_payments').update({ status: 'paid', paid_date: payForm.date, reference_number: payForm.ref || null }).eq('id', payForm.id)
        if (e2) return say(e2.message, false)
      } else return say(error.message, false)
    }
    const d = data as { due?: number; receipt_number?: string } | null
    const rc = d?.receipt_number ? ` Receipt ${d.receipt_number} is ready below.` : ''
    say(d && d.due ? tr('Received. {v1} still due on this payment.{rc}', { v1: String(inr(d.due)), rc: String(rc) }) : tr('Payment recorded.{rc}', { rc: String(rc) })); setPayForm(null); load()
  }

  let phase = ''
  return (
    <div className="flex flex-col min-h-screen bg-slate-50">
      <div className="bg-white border-b border-slate-200 px-4 sm:px-6 py-3 print:border-0">
        <div className="max-w-7xl mx-auto flex items-center gap-3 flex-wrap">
          <Link href="/staff/projects" className="p-2 hover:bg-slate-100 rounded-lg print:hidden" aria-label={tr('Back to projects')}><ArrowLeft size={18} /></Link>
          <div><p className="text-xs text-slate-400 font-mono">{p.project_number}</p>
            <h1 className="font-bold text-slate-900">{p.job_number ?? tr('Project')} · {p.customer_name}</h1>
            {p.legacy_ref && <p className="text-xs text-slate-500">{tr('Old job card:')} {p.legacy_ref}</p>}</div>
          <span className="px-2.5 py-1 rounded-full text-[11px] font-bold bg-slate-100">{PROJECT_STATUS[p.status] ?? p.status}</span>
          {ceo && !p.job_number && !p.quotation_id && <span className="ml-auto"><DeleteProjectButton id={p.id} label={`${p.project_number} · ${p.customer_name ?? p.name}`} /></span>}
          <button onClick={() => window.print()} className={`${ceo && !p.job_number && !p.quotation_id ? "" : "ml-auto "}flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-slate-100 print:hidden`}><Printer size={13} /> {tr('Print job card')}</button>
        </div>
      </div>

      {msg && <div role="status" className={`fixed top-16 right-4 z-50 px-4 py-3 rounded-xl shadow-xl text-sm text-white flex gap-2 ${msg.ok ? 'bg-green-600' : 'bg-red-600'}`}>{msg.ok ? <CheckCircle size={15} /> : <AlertTriangle size={15} />}{msg.t}</div>}

      <div className="flex-1 p-4 sm:p-6 max-w-7xl mx-auto w-full space-y-5">
        {!p.job_number && isManager(me.role) && (
          <div className={`${CARD} p-5 border-amber-200 print:hidden`}>
            <h2 className="font-semibold text-sm text-amber-900">{tr('This project has no numbered job card yet')}</h2>
            <p className="text-xs text-slate-500 mb-4">{tr('It was started before the CRM or without a quotation. Fill in what you know and the CRM issues the job card, marks the milestones already finished and records the payment received so far.')}</p>
            <OngoingJobCardForm project={p} role={me.role} onDone={() => { say(tr('Job card created')); load() }} />
          </div>
        )}
        <div className={`${CARD} p-5 grid grid-cols-2 md:grid-cols-4 gap-4 text-sm`}>
          <div><p className="text-xs text-slate-400">{tr('System')}</p><p className="font-semibold">{p.capacity_kwp ?? '—'} {tr('kW')} {p.project_type ?? ''}</p></div>
          <div><p className="text-xs text-slate-400">{tr('Order value (incl. GST)')}</p><p className="font-semibold">{inr(p.order_value)}</p></div>
          <div><p className="text-xs text-slate-400">{tr('Customer')}</p><p className="font-semibold">{p.customer_mobile ?? '—'}</p><p className="text-xs text-slate-500">{p.site_address}</p></div>
          <div><p className="text-xs text-slate-400">{tr('Region · subsidy')}</p><p className="font-semibold">{tr(REGION_LABELS[p.region as 'puducherry'] ?? '—')} · {tr(p.subsidy_job ? 'Subsidy job' : 'No subsidy')}</p>
            {p.quotation_id && <Link href={`/staff/quotations/${p.quotation_id}`} className="text-xs text-green-700 hover:underline print:hidden">{tr('View quotation')}</Link>}</div>
          <div className="col-span-2 md:col-span-4">
            <div className="flex items-center gap-3"><div className="flex-1 max-w-md h-2 bg-slate-100 rounded-full overflow-hidden"><div className="h-full bg-green-600" style={{ width: `${prog.pct}%` }} /></div>
              <b>{prog.pct}%</b><span className="text-xs text-slate-500">{prog.done} {tr('of')} {prog.total} {tr('milestones')}{prog.overdue ? <span className="text-red-600"> · {prog.overdue} {tr('overdue')}</span> : null}</span></div>
          </div>
        </div>

        <div className={`${CARD} p-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3`}>
          <label className="block"><span className="text-xs font-medium text-slate-600">{tr('Administrative officer (appointed by CEO)')}</span>
            <select className={INPUT} disabled={!ceo} value={p.admin_officer_id ?? ''} onChange={e => appoint(e.target.value)}>
              <option value="">{tr('— not appointed —')}</option>{staff.map(s => <option key={s.id} value={s.id}>{s.full_name}</option>)}</select></label>
          <label className="block"><span className="text-xs font-medium text-slate-600">{tr('Project status')}</span>
            <select className={INPUT} disabled={!canTrack} value={p.status} onChange={e => { setP({ ...p, status: e.target.value }); setChanged(c => new Set(c).add('project')) }}>
              {Object.entries(PROJECT_STATUS).map(([k, v]) => {
                const blocked = k === 'completed' && savedStatus !== 'completed' && !!closure && closure.length > 0
                return <option key={k} value={k} disabled={blocked}>{tr(v)}{tr(blocked ? ' (see the closure list)' : '')}</option>
              })}</select></label>
          <label className="block"><span className="text-xs font-medium text-slate-600">{tr('Order date')}</span>
            <input type="date" className={INPUT} disabled={!canTrack} value={p.start_date ?? ''} onChange={e => { setP({ ...p, start_date: e.target.value || null }); setChanged(c => new Set(c).add('project')) }} /></label>
          <label className="block"><span className="text-xs font-medium text-slate-600">{tr('Target commissioning')}</span>
            <input type="date" className={INPUT} disabled={!canTrack} value={p.target_commissioning ?? ''} onChange={e => { setP({ ...p, target_commissioning: e.target.value || null }); setChanged(c => new Set(c).add('project')) }} /></label>
          {!p.admin_officer_id && <p className="sm:col-span-2 lg:col-span-4 text-xs text-amber-700 bg-amber-50 rounded-lg px-3 py-2">{tr('No administrative officer yet —')} {tr(ceo ? 'appoint one above.' : 'the CEO appoints one.')}</p>}
          {/* Customer & system details (needed to close the job card) */}
          <label className="block"><span className="text-xs font-medium text-slate-600">{tr('Customer name')}</span>
            <input className={INPUT} disabled={!canTrack} value={p.customer_name ?? ''} maxLength={120} onChange={e => { setP({ ...p, customer_name: e.target.value }); setChanged(c => new Set(c).add('project')) }} /></label>
          <label className="block"><span className="text-xs font-medium text-slate-600">{tr('Customer mobile')}</span>
            <input className={INPUT} type="tel" disabled={!canTrack} value={p.customer_mobile ?? ''} maxLength={20} onChange={e => { setP({ ...p, customer_mobile: e.target.value }); setChanged(c => new Set(c).add('project')) }} /></label>
          <label className="block"><span className="text-xs font-medium text-slate-600">{tr('Site address')}</span>
            <input className={INPUT} disabled={!canTrack} value={p.site_address ?? ''} maxLength={300} onChange={e => { setP({ ...p, site_address: e.target.value }); setChanged(c => new Set(c).add('project')) }} /></label>
          <label className="block"><span className="text-xs font-medium text-slate-600">{tr('Capacity (kWp)')}</span>
            <input className={INPUT} type="number" min="0" step="0.01" disabled={!canTrack} value={p.capacity_kwp ?? ''} onChange={e => { setP({ ...p, capacity_kwp: e.target.value === '' ? null : Number(e.target.value) }); setChanged(c => new Set(c).add('project')) }} /></label>
        </div>

        {/* Closing the job card: what is still needed (the database checks the same list) */}
        {closure && savedStatus !== 'completed' && savedStatus !== 'cancelled' && (
          <div className={`${CARD} p-5 ${closure.length ? 'border-amber-200' : 'border-green-200'}`}>
            <h2 className="font-semibold text-sm">{closure.length ? tr('Closing the job card · {length} thing{v2} still needed', { length: String(closure.length), v2: String(closure.length > 1 ? 's' : '') }) : tr('Ready to close the job card')}</h2>
            {closure.length ? (<>
              <p className="text-xs text-slate-500 mt-1 mb-3">{tr('Update anything at any time. To mark the project')} <b>{tr('Completed')}</b>{tr(', every item below must be recorded first. First service, the maintenance contract and decommissioning come after handover and do not hold up closure.')}</p>
              <ul className="grid sm:grid-cols-2 gap-x-6 gap-y-1 text-sm">{closure.map(m => <li key={m} className="flex gap-2 text-slate-700"><span className="text-amber-600" aria-hidden="true">○</span>{tr(m)}</li>)}</ul>
            </>) : <p className="text-xs text-green-800 mt-1">{tr('All closure details are recorded. Set')} <b>{tr('Project status')}</b> {tr('to')} <b>{tr('Completed')}</b> {tr('and press Save; the team\'s job cards close with it.')}</p>}
          </div>)}

        <div className={CARD}>
          <div className="px-5 py-4 border-b border-slate-100"><h2 className="font-semibold text-sm">{tr('Cradle-to-grave milestones')}</h2>
            <p className="text-xs text-slate-500">{tr('From order to end of life. Planned dates are suggested from the order date — change them to the real schedule.')}{tr(!canTrack ? ' Only the appointed officer and managers can update.' : '')}</p></div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-xs text-slate-500"><tr>{['Milestone', 'Status', 'Planned', 'Actual', 'Note'].map(h => <th key={h} className="text-left px-3 py-2">{tr(h)}</th>)}</tr></thead>
              <tbody>
                {stages.map(s => {
                  const late = !['completed', 'skipped'].includes(s.status) && !!s.planned_date && s.planned_date < today
                  const head = s.phase && s.phase !== phase ? <tr key={s.id + 'h'} className="bg-green-50"><td colSpan={5} className="px-3 py-1.5 text-xs font-bold text-green-800">{(phase = s.phase)}</td></tr> : null
                  return [head, (
                    <tr key={s.id} className={`border-t border-slate-50 ${s.status === 'skipped' ? 'text-slate-400' : ''} ${late || failed[s.id] ? 'bg-red-50/40' : ''}`}>
                      <td className="px-3 py-2">{tr(s.stage_name)}{late && <span className="ml-2 text-[10px] font-bold text-red-600">{tr('OVERDUE')}</span>}
                        {s.updated_by_name && <p className="text-[10px] text-slate-400">{s.updated_by_name}</p>}
                        {failed[s.id] && <p className="text-[11px] font-medium text-red-600 mt-0.5">{tr('Not saved:')} {failed[s.id]}</p>}</td>
                      <td className="px-3 py-2 w-36"><select className={INPUT} disabled={!canTrack} value={s.status} onChange={e => editStage(s.id, 'status', e.target.value)} aria-label={tr('Status')}>
                        {Object.entries(STAGE_STATUS_LABELS).map(([k, v]) => <option key={k} value={k}>{tr(v)}</option>)}</select></td>
                      <td className="px-3 py-2 w-36"><input type="date" className={INPUT} disabled={!canTrack} value={s.planned_date ?? ''} onChange={e => editStage(s.id, 'planned_date', e.target.value)} aria-label={tr('Planned date')} /></td>
                      <td className="px-3 py-2 w-36"><input type="date" className={INPUT} disabled={!canTrack} value={s.actual_date ?? ''} onChange={e => editStage(s.id, 'actual_date', e.target.value)} aria-label={tr('Actual date')} /></td>
                      <td className="px-3 py-2"><input className={INPUT} disabled={!canTrack} value={s.notes ?? ''} maxLength={300} onChange={e => editStage(s.id, 'notes', e.target.value)} aria-label={tr('Note')} /></td>
                    </tr>)]
                })}
              </tbody>
            </table>
          </div>
          {canTrack && <div className="px-5 py-4 border-t border-slate-100 flex justify-end print:hidden">
            <button onClick={saveAll} disabled={saving || changed.size === 0} className="px-4 py-2 bg-green-600 text-white text-sm font-semibold rounded-lg disabled:opacity-50">
              {saving && <Loader2 size={14} className="animate-spin inline mr-1" />}{tr('Save')} {changed.size ? `(${changed.size})` : ''}</button></div>}
        </div>

        {p.job_number && <CommissioningChecklist projectId={p.id} canWork={canTrack || teamIds.includes(me.id)} isCeo={ceo} isMgr={isManager(me.role)}
          customerName={p.customer_name} customerMobile={p.customer_mobile} reportToken={p.report_token ?? null} referralCode={p.referral_code ?? null} />}

        {/* Critical path + constraints (planning_v1.sql); hides itself until that update is run */}
        {p.job_number && !['completed', 'cancelled'].includes(p.status) && <CriticalPath projectId={p.id} />}

        {/* Quality inspections + NCRs (quality_v1.sql); hides itself until that update is run */}
        {p.job_number && p.status !== 'cancelled' && <QualityBox projectId={p.id} />}

        {/* Job costing + earned value (jobcost_v1.sql); hides itself for people without access */}
        {p.status !== 'cancelled' && <JobCosting projectId={p.id} isCeo={ceo} />}

        {(isManager(me.role) || me.invoice_access) && p.status !== 'cancelled' && <ProjectInvoiceCard projectId={p.id} ready={commissioned || savedStatus === 'completed'}
          customerName={p.customer_name} siteAddress={p.site_address} projectType={p.project_type} orderValue={p.order_value} region={p.region}
          hasJobCard={!!p.job_number} isCeo={ceo} pick={{ id: p.id, job_number: p.job_number, project_number: p.project_number, customer_name: p.customer_name,
            site_address: p.site_address, customer_mobile: p.customer_mobile, region: p.region, capacity_kwp: p.capacity_kwp, project_type: p.project_type, order_value: p.order_value }} />}

        {isManager(me.role) && (p.referral_code || (commissioned && hasAmc === false)) && (
          <div className={`${CARD} p-4 flex flex-wrap items-center gap-3 text-sm print:hidden`}>
            {commissioned && hasAmc === false && <><span className="font-semibold text-blue-800">{tr('No maintenance contract yet.')}</span>
              <Link href={`/staff/service?tab=amc&new_amc=${p.id}`} className="px-3 py-1.5 bg-blue-600 text-white rounded-lg text-xs font-semibold">{tr('Offer an AMC')}</Link></>}
            {p.referral_code && <span className="ml-auto text-xs text-slate-600">{tr('Referral code')} <b className="font-mono">{p.referral_code}</b> ·{' '}
              <button className="text-green-700 hover:underline" onClick={() => { navigator.clipboard?.writeText(referralLink(p.referral_code!)); say(tr('Referral link copied')) }}>{tr('copy link')}</button>
              {p.customer_mobile && <> · <a className="text-green-700 hover:underline" target="_blank" rel="noopener noreferrer" href={whatsappLink(p.customer_mobile, `Dear ${p.customer_name ?? ''}, thank you for choosing Greenergy Solar Solutions! If friends or neighbours ask about solar, please share your personal link: ${referralLink(p.referral_code)}`)}>{tr('send to customer')}</a></>}</span>}
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <div className={CARD}>
            <div className="px-5 py-4 border-b border-slate-100"><h2 className="font-semibold text-sm">{tr('Payment schedule')}</h2>
              <p className="text-xs text-slate-500">{tr('Due dates follow the milestones. Part payments are recorded as they come; each one gets a numbered receipt (🧾) to print or send on WhatsApp.')}</p></div>
            <ul className="divide-y divide-slate-50 text-sm">
              {payments.map(x => (
                <li key={x.id} className="px-5 py-3 space-y-2">
                  <div className="flex items-center gap-3">
                    <div className="flex-1"><p className="font-medium">{x.milestone_name}</p>
                      <p className={`text-xs ${x.status !== 'paid' && x.due_date && x.due_date < today ? 'text-red-600 font-semibold' : 'text-slate-500'}`}>
                        {x.status === 'paid' ? tr('Paid {v1}{v2}', { v1: String(x.paid_date ?? ''), v2: String(x.reference_number ? ' · ' + x.reference_number : '') })
                          : `${x.status === 'partial' ? `Part paid ${inr(x.amount_received)} · ${inr(left(x))} due` : 'Pending'}${x.due_date ? ` · due ${x.due_date}${x.due_date < today ? ` (${daysBetween(x.due_date)} days late)` : ''}` : ''}`}</p></div>
                    <b>{inr(x.amount)}</b>
                    {isManager(me.role) && x.status !== 'paid' && x.status !== 'waived' && <button onClick={() => setPayForm({ id: x.id, amount: String(Math.round(left(x))), mode: 'upi', ref: '', date: today })} className="text-xs font-semibold text-green-700 hover:underline print:hidden">{tr('Record payment')}</button>}
                    {isManager(me.role) && x.status !== 'paid' && p.customer_mobile && <a target="_blank" rel="noopener noreferrer" className="text-xs text-slate-600 hover:underline print:hidden"
                      href={whatsappLink(p.customer_mobile, `Dear ${p.customer_name ?? ''}, a gentle reminder from Greenergy Solar Solutions: ${inr(left(x))} for "${x.milestone_name}" on your solar project ${p.job_number ?? ''} is due${x.due_date ? ' on ' + x.due_date : ''}. Thank you!`)}>{tr('Remind')}</a>}
                  </div>
                  {receipts.filter(rc => rc.payment_id === x.id).length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {receipts.filter(rc => rc.payment_id === x.id).map(rc => (
                        <Link key={rc.id} href={`/staff/receipts/${rc.id}`}
                          className={`text-[11px] px-2 py-0.5 rounded-full border ${rc.cancelled_at ? 'border-red-200 text-red-500 line-through' : 'border-green-200 text-green-700 bg-green-50 hover:bg-green-100'}`}
                          title={tr(rc.cancelled_at ? 'Cancelled receipt' : 'Open the receipt to print or send it')}>
                          🧾 {rc.receipt_number ?? tr('Receipt')} · {inr(rc.amount)} · {rc.received_on}
                        </Link>))}
                    </div>
                  )}
                  {payForm?.id === x.id && (
                    <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 items-end bg-slate-50 rounded-lg p-2 print:hidden">
                      <label className="text-xs">{tr('Amount (₹)')}<input className={INPUT} type="number" min="1" value={payForm.amount} onChange={e => setPayForm({ ...payForm, amount: e.target.value })} /></label>
                      <label className="text-xs">{tr('Mode')}<select className={INPUT} value={payForm.mode} onChange={e => setPayForm({ ...payForm, mode: e.target.value })}>
                        {['upi', 'neft', 'cheque', 'cash', 'subsidy', 'other'].map(m => <option key={m} value={m}>{m.toUpperCase()}</option>)}</select></label>
                      <label className="text-xs">{tr('Reference')}<input className={INPUT} value={payForm.ref} onChange={e => setPayForm({ ...payForm, ref: e.target.value })} placeholder={tr('UTR / cheque no.')} /></label>
                      <label className="text-xs">{tr('Received on')}<input className={INPUT} type="date" max={today} value={payForm.date} onChange={e => setPayForm({ ...payForm, date: e.target.value })} /></label>
                      <div className="flex gap-1"><button className="px-3 py-1.5 bg-green-600 text-white rounded-lg text-xs font-semibold" onClick={recordPayment}>{tr('Save')}</button>
                        <button className="px-2 py-1.5 text-xs text-slate-500" onClick={() => setPayForm(null)}>{tr('Cancel')}</button></div>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </div>
          <div className={CARD}>
            <div className="px-5 py-4 border-b border-slate-100"><h2 className="font-semibold text-sm">{tr('Field job cards (team)')}</h2>
              <p className="text-xs text-slate-500">{tr('Created when a team member is assigned to the project. Materials, manpower, expenses and tests are recorded there.')}</p></div>
            <ul className="divide-y divide-slate-50 text-sm">
              {team.length === 0 ? <li className="px-5 py-4 text-slate-400">{tr('No team assigned yet')}{tr(canTrack ? ' — add someone below.' : ' (All Projects → assign employees).')}</li> : team.map(t => (
                <li key={t.id} className="px-5 py-3 flex justify-between"><Link href={`/staff/job-cards/${t.id}`} className="text-green-700 hover:underline font-mono text-xs">{t.job_card_number}</Link>
                  <span>{t.profiles?.full_name ?? '—'}</span></li>
              ))}
            </ul>
            {canTrack && !['completed', 'cancelled'].includes(savedStatus) && (
              <div className="px-5 py-4 border-t border-slate-100 space-y-2 print:hidden">
                <p className="text-xs font-semibold text-slate-600">{tr('Add to the team')}</p>
                <div className="flex gap-2 flex-wrap">
                  <select className={`${INPUT} sm:w-56`} value={addWho} onChange={e => { setAddWho(e.target.value); setAddMsg(null) }} aria-label={tr('Person')}>
                    <option value="">{tr('Choose a person…')}</option>
                    {staff.filter(x => x.role !== 'admin' && !teamIds.includes(x.id)).map(x => <option key={x.id} value={x.id}>{x.full_name}</option>)}
                  </select>
                  <input className={`${INPUT} sm:w-48`} value={addRole} maxLength={60} onChange={e => setAddRole(e.target.value)} placeholder={tr('Role, e.g. Panel installer')} aria-label={tr('Role in project')} />
                  <button onClick={addToTeam} disabled={!addWho || adding}
                    className="px-3 py-1.5 rounded-lg bg-green-600 text-white text-sm font-semibold hover:bg-green-700 disabled:opacity-50">{tr(adding ? 'Adding…' : 'Add + job card')}</button>
                </div>
                {me.allocation_level === 'project' && <p className="text-[11px] text-slate-400">{tr('As Project Manager you can add anyone except the Sr Admin Manager, and yourself.')}</p>}
                {addMsg && <p role="status" className={`text-xs ${addMsg.ok ? 'text-green-700' : 'text-red-700'}`}>{addMsg.t}</p>}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
