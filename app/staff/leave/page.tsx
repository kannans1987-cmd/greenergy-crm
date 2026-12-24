'use client'
import { appliedAt, shortNotice } from '@/lib/leave-notice'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import Header from '@/components/staff/Header'
import { format } from 'date-fns'
import { Calendar, Plus, Clock, CheckCircle, XCircle, AlertTriangle, FileText, Upload, ShieldAlert, Info } from 'lucide-react'
import { useAutoRefresh } from '@/lib/auto-refresh'
import { useI18n, type T } from '@/lib/i18n'
import type { Locale } from 'date-fns'

// Leave policy and two-level approval: Sr Admin Manager → CEO (supabase/leave_policy_v1.sql).
// Permissions too: the Sr Admin Manager forwards them to the CEO (supabase/leave_forward_v1.sql).
// The database works out paid / loss-of-pay days and enforces who decides what; this page explains it.
interface Leave {
  id: string; employee_id: string; type: string; from_date: string; to_date: string; reason: string; status: string
  created_at: string; approved_at: string | null; updated_at?: string | null
  days?: number | null; notice_days?: number | null; paid_days?: number | null; lop_days?: number | null; abrupt?: boolean | null
  genuine?: boolean | null; certificate_path?: string | null; sr_note?: string | null; sr_at?: string | null; ceo_note?: string | null
  termination_review?: boolean | null; explanation_accepted?: boolean | null; show_cause_at?: string | null
  cancelled_at?: string | null; cancelled_by?: string | null; cancel_reason?: string | null
  duration?: 'full' | 'half' | 'permission' | null; half_session?: 'first' | 'second' | null; perm_from?: string | null; perm_to?: string | null
  employee: { full_name: string } | null; sr: { full_name: string } | null; ab?: { full_name: string } | null; sr_by?: string | null
}
interface Me { id: string; role: string; full_name: string; allocation_level?: string | null }
interface Rules { notice_days: number; casual_paid_days: number; casual_paid_days_genuine: number; termination_days: number; sick_backdate_days: number; week_off: number[]
  permission_max_minutes: number; permissions_per_month: number }
const DEFAULT_RULES: Rules = { notice_days: 5, casual_paid_days: 1, casual_paid_days_genuine: 2, termination_days: 10, sick_backdate_days: 7, week_off: [0],
  permission_max_minutes: 60, permissions_per_month: 2 }

const TYPE_LABEL: Record<string, string> = { casual: 'Casual leave', sick: 'Sick leave', earned: 'Earned leave', absence: 'Absent without intimation', permission: 'Permission' }
// "09:40:00" → "9:40 AM"
const t12 = (t?: string | null) => { if (!t) return ''; const [h, m] = t.split(':').map(Number); return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}` }
const addMin = (t: string, n: number) => { const [h, m] = t.split(':').map(Number); const x = Math.min(23 * 60 + 59, h * 60 + m + n); return `${String(Math.floor(x / 60)).padStart(2, '0')}:${String(x % 60).padStart(2, '0')}` }
const minsBetween = (a: string, b: string) => { const [h1, m1] = a.split(':').map(Number), [h2, m2] = b.split(':').map(Number); return h2 * 60 + m2 - (h1 * 60 + m1) }
const HALF: Record<string, string> = { first: 'half day, morning (first half)', second: 'half day, afternoon (second half)' }
const leaveTitle = (l: { type: string; duration?: string | null; half_session?: string | null }, t: T) =>
  l.type === 'permission' ? t('Permission') : `${t(TYPE_LABEL[l.type] ?? l.type)}${l.duration === 'half' ? ` · ${t(HALF[l.half_session ?? ''] ?? 'half day')}` : ''}`
const STATUS: Record<string, [string, string]> = {
  pending:     ['With the Sr Admin Manager', 'bg-amber-100 text-amber-800'],
  sr_approved: ['With the CEO', 'bg-blue-100 text-blue-800'],
  approved:    ['Approved', 'bg-green-100 text-green-700'],
  rejected:    ['Rejected', 'bg-red-100 text-red-700'],
  cancelled:   ['Cancelled', 'bg-slate-100 text-slate-500'],
}
const INPUT = 'w-full px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-green-500'
const CARD = 'bg-white rounded-xl border border-slate-100 shadow-sm'
const SELECT = '*,employee:employee_id(full_name),sr:sr_by(full_name),ab:approved_by(full_name)'
const iso = (d: Date) => format(d, 'yyyy-MM-dd')
const dmy = (s: string, locale?: Locale) => format(new Date(s + 'T00:00:00'), 'dd MMM', { locale })

function workingDays(from: string, to: string, off: number[]) {
  let n = 0
  for (let d = new Date(from + 'T00:00:00'); d <= new Date(to + 'T00:00:00'); d.setDate(d.getDate() + 1)) if (!off.includes(d.getDay())) n++
  return n
}

export default function LeavePage() {
  const supabase = createClient()
  const { t, dfLocale } = useI18n()
  const [me, setMe] = useState<Me | null>(null)
  const [rules, setRules] = useState<Rules>(DEFAULT_RULES)
  const [office, setOffice] = useState({ start: '09:40', end: '18:00' })
  const [leaves, setLeaves] = useState<Leave[]>([])
  const [loading, setLoading] = useState(true)
  const [tab, setTab] = useState<'mine' | 'decide' | 'forwarded' | 'all' | 'absences' | 'month'>('mine')
  const [msg, setMsg] = useState<{ t: string; ok: boolean } | null>(null)
  const say = (text: string, ok = true) => { setMsg({ t: text, ok }); setTimeout(() => setMsg(null), 6000) }

  const ceo = me?.role === 'admin'
  const first = me?.role === 'task_manager' || (me?.role === 'employee' && me?.allocation_level === 'senior')
  const reviewer = ceo || first

  const load = useCallback(async () => {
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return
    const [{ data: prof }, { data: st }, { data: ls }, { data: oh }] = await Promise.all([
      supabase.from('profiles').select('*').eq('id', user.id).single(),
      supabase.from('business_settings').select('data').eq('key', 'leave').maybeSingle(),
      supabase.from('leaves').select(SELECT).order('from_date', { ascending: false }).limit(500),
      supabase.from('business_settings').select('data').eq('key', 'office_hours').maybeSingle(),
    ])
    const hm = (v: unknown, d: string) => typeof v === 'string' && /^\d{1,2}:\d{2}/.test(v) ? v.slice(0, 5).padStart(5, '0') : d
    setOffice({ start: hm(oh?.data?.start, '09:40'), end: hm(oh?.data?.end, '18:00') })
    setMe(prof as Me)
    if (st?.data) setRules({ ...DEFAULT_RULES, ...st.data })
    setLeaves((ls as unknown as Leave[]) ?? [])
    setLoading(false)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useEffect(() => { load() }, [load])
  useAutoRefresh(load)
  useEffect(() => { if (reviewer) setTab('decide') }, [reviewer])
  useEffect(() => {
    if (!me || ceo) return
    if (new URLSearchParams(window.location.search).get('apply') === 'permission') openForm('permission')
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [me, ceo])

  const mine = leaves.filter(l => l.employee_id === me?.id)
  const toDecide = leaves.filter(l => l.employee_id !== me?.id && (ceo ? ['pending', 'sr_approved'].includes(l.status) : first && l.status === 'pending'))
  const reviews = leaves.filter(l => l.termination_review)
  // Sr Admin Manager: what they forwarded to the CEO, and what the CEO decided on the team's requests
  const forwarded = leaves.filter(l => l.employee_id !== me?.id && l.type !== 'absence' && (l.sr_by === me?.id || (l.status !== 'pending' && !l.sr_by && ['approved', 'rejected'].includes(l.status))))
  const withCeo = forwarded.filter(l => l.status === 'sr_approved').length

  // ── Apply ──
  const [form, setForm] = useState({ kind: 'full' as 'full' | 'half' | 'permission', type: 'casual', from: '', to: '', reason: '', half: 'first', pfrom: '', pto: '' })
  const blankForm = { kind: 'full' as const, type: 'casual', from: '', to: '', reason: '', half: 'first', pfrom: '', pto: '' }
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const today = iso(new Date())
  const permsThisMonth = (day: string) => mine.filter(l => l.type === 'permission' && !['rejected', 'cancelled'].includes(l.status) && l.from_date.slice(0, 7) === day.slice(0, 7)).length
  const permIssue = useMemo(() => {
    if (form.kind !== 'permission') return ''
    if (!form.from || !form.pfrom || !form.pto) return t('Choose the day and the time.')
    const m = minsBetween(form.pfrom, form.pto)
    if (m <= 0) return t('The end time must be after the start time.')
    if (m > rules.permission_max_minutes) return t('A permission can be at most {n} minutes. For longer, apply for a half day.', { n: rules.permission_max_minutes })
    if (form.from < today) return t('A permission is applied for today or a later day.')
    if (rules.week_off.includes(new Date(form.from + 'T00:00:00').getDay())) return t('That day is a weekly off — choose a working day.')
    if (form.pfrom < office.start || form.pto > office.end) return t('A permission must be inside office hours ({from} – {to}).', { from: t12(office.start), to: t12(office.end) })
    const clash = mine.find(l => !['rejected', 'cancelled'].includes(l.status) && l.from_date <= form.from && l.to_date >= form.from
      && (l.duration !== 'permission' || ((l.perm_from ?? '').slice(0, 5) < form.pto && form.pfrom < (l.perm_to ?? '').slice(0, 5))))
    if (clash && clash.duration !== 'half') return t(clash.type === 'permission' ? 'You already have a permission at that time.' : 'You already have leave on that day.')
    if (rules.permissions_per_month > 0 && permsThisMonth(form.from) >= rules.permissions_per_month) return t('You have already used {n} permission(s) this month. Apply for a half day instead.', { n: rules.permissions_per_month })
    return ''
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form, rules, leaves, office, t])
  const preview = useMemo(() => {
    if (form.kind === 'permission' || !form.from || !form.to || form.to < form.from) return null
    const days = workingDays(form.from, form.kind === 'half' ? form.from : form.to, rules.week_off) * (form.kind === 'half' ? 0.5 : 1)
    const notice = Math.round((new Date(form.from + 'T00:00:00').getTime() - new Date(today + 'T00:00:00').getTime()) / 86400000)
    if (form.type === 'sick') return { days, notice, abrupt: false, paid: file ? days : 0, paidIfGenuine: file ? days : 0 }
    const abrupt = notice < rules.notice_days
    return { days, notice, abrupt, paid: abrupt ? 0 : Math.min(days, rules.casual_paid_days), paidIfGenuine: abrupt ? 0 : Math.min(days, rules.casual_paid_days_genuine) }
  }, [form, rules, file, today])

  const upload = async (f: File) => {
    if (f.size > 5 * 1024 * 1024) throw new Error(t('The certificate must be under 5 MB (a phone photo is fine).'))
    const path = `${me!.id}/${Date.now()}-${f.name.replace(/[^a-zA-Z0-9.]/g, '_').slice(-60)}`
    const { error } = await supabase.storage.from('leave-documents').upload(path, f, { contentType: f.type || undefined })
    if (error) throw new Error(/bucket|not found/i.test(error.message) ? 'Certificate upload needs the latest database update (leave_policy_v1.sql).' : error.message)
    return path
  }

  const apply = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!me) return
    setBusy(true); setFormErr('')
    try {
      const certificate_path = form.kind !== 'permission' && form.type === 'sick' && file ? await upload(file) : null
      const perm = form.kind === 'permission'
      const { error } = await supabase.from('leaves').insert({
        employee_id: me.id, type: perm ? 'permission' : form.type, from_date: form.from, to_date: form.kind === 'full' ? form.to : form.from,
        reason: form.reason.trim(), status: 'pending',
        ...(form.kind === 'half' ? { duration: 'half', half_session: form.half } : {}),
        ...(perm ? { duration: 'permission', perm_from: form.pfrom, perm_to: form.pto } : {}),
        ...(certificate_path ? { certificate_path } : {}),
      })
      if (error) throw new Error(/duration|half_session|perm_from|permission/i.test(error.message) && /column|check constraint|schema cache/i.test(error.message)
        ? t('Half days and permissions need the latest database update (supabase/leave_short_v1.sql). Ask the CEO to run it.') : t(error.message))
      say(t(perm ? 'Permission applied. The Sr Admin Manager forwards it to the CEO for approval.' : 'Leave applied. The Sr Admin Manager forwards it to the CEO for approval.'))
      setForm(blankForm); setFile(null); setShowForm(false)
      load()
    } catch (err) { const m = t(err instanceof Error ? err.message : 'Could not apply.'); setFormErr(m); say(m, false) }
    finally { setBusy(false) }
  }
  const [showForm, setShowForm] = useState(false)
  const [formErr, setFormErr] = useState('')
  const openForm = (kind: 'full' | 'permission') => {
    setForm({ ...blankForm, kind }); setFile(null); setFormErr(''); setShowForm(true); setTab('mine')
  }

  // ── Applicant actions ──
  const attach = async (l: Leave, f: File) => {
    try {
      const path = await upload(f)
      const { error } = await supabase.from('leaves').update({ certificate_path: path }).eq('id', l.id)
      if (error) throw new Error(error.message)
      say(t('Certificate attached — the sick days are now paid.')); load()
    } catch (err) { say(t(err instanceof Error ? err.message : 'Could not attach.'), false) }
  }
  const withdraw = async (l: Leave) => {
    const what = l.type === 'permission' ? 'permission' : 'leave'
    let upd: Record<string, unknown> = { status: 'cancelled' }
    if (l.status === 'approved') {
      // Approved: cancel it yourself before it starts, with a reason (leave_cancel_v1.sql)
      const reason = window.prompt(`${t(what === 'leave' ? 'Cancel your approved leave ({days})?' : 'Cancel your approved permission ({days})?', { days: dmy(l.from_date, dfLocale) + (l.to_date !== l.from_date ? ' – ' + dmy(l.to_date, dfLocale) : '') })}
${t('The CEO and the Sr Admin Manager will be told. You can then apply for another date.')}

${t('Why are you cancelling it?')}`)
      if (reason === null) return
      if (reason.trim().length < 3) { say(t('Write why you are cancelling it.'), false); return }
      upd = { status: 'cancelled', cancel_reason: reason.trim() }
    } else if (!window.confirm(t(what === 'leave' ? 'Withdraw this leave request?' : 'Withdraw this permission request?'))) return
    const { error } = await supabase.from('leaves').update(upd).eq('id', l.id)
    if (error) say(/cancel_reason|column|schema cache/i.test(error.message) ? t('Cancelling an approved leave needs the latest database update (leave_cancel_v1.sql). Ask the CEO to run it.') : t(error.message), false)
    else { say(l.status === 'approved' ? t(what === 'leave' ? 'Leave cancelled — the CEO and the Sr Admin Manager have been told. You can apply for another date now.' : 'Permission cancelled — the CEO and the Sr Admin Manager have been told. You can apply for another date now.') : t('Withdrawn')); load() }
  }

  const openCert = async (l: Leave) => {
    const { data, error } = await supabase.storage.from('leave-documents').createSignedUrl(l.certificate_path!, 120)
    if (error || !data) say(t(error?.message ?? 'Could not open the certificate.'), false); else window.open(data.signedUrl, '_blank', 'noopener')
  }

  // ── Reviewer actions ──
  const decide = async (l: Leave, approve: boolean, genuine: boolean, note: string, explained: boolean) => {
    const upd: Record<string, unknown> = ceo
      ? { status: approve ? 'approved' : 'rejected', genuine, ceo_note: note || null, ...(explained ? { explanation_accepted: true } : {}) }
      : { status: approve ? 'sr_approved' : 'rejected', ...(l.type === 'permission' ? {} : { genuine }), sr_note: note || null }
    const { error } = await supabase.from('leaves').update(upd).eq('id', l.id)
    if (error) say(t(error.message), false)
    else { say(t(approve ? (ceo ? 'Approved — they and the Sr Admin Manager have been told' : 'Forwarded to the CEO — you will be told when the CEO decides') : 'Rejected — they have been told')); load() }
  }
  const review = async (l: Leave, what: 'explained' | 'show_cause') => {
    const note = what === 'explained' ? window.prompt('What explanation did you accept? (e.g. hospital discharge summary seen)') : null
    if (what === 'explained' && !note?.trim()) return
    const { error } = await supabase.from('leaves').update(what === 'explained' ? { explanation_accepted: true, ceo_note: note!.trim() } : { show_cause_at: new Date().toISOString() }).eq('id', l.id)
    if (error) say(error.message, false); else { say(what === 'explained' ? 'Explanation accepted — the review is closed (the days stay unpaid)' : 'Show-cause notice recorded'); load() }
  }

  if (loading) return <div className="flex items-center justify-center h-screen"><div className="w-8 h-8 border-2 border-green-500 border-t-transparent rounded-full animate-spin" /></div>

  const tabs: [typeof tab, string, number?][] = [
    ['mine', t('My leave')],
    ...(reviewer ? [['decide', t(ceo ? 'To approve' : 'To forward'), toDecide.length], ...(first && !ceo ? [['forwarded', t('Forwarded to CEO'), withCeo]] : []), ['all', t('All leave')], ['absences', t('Absences')], ['month', t('Month summary')]] as [typeof tab, string, number?][] : []),
  ]

  return (
    <div className="flex flex-col min-h-screen bg-slate-50">
      <Header title="Leave" subtitle={reviewer ? (ceo ? 'Final approval, absences and loss of pay' : 'Check requests and forward them to the CEO; follow the CEO’s decision') : 'Apply for leave and follow it'} />
      {msg && <div role="status" className={`fixed top-16 right-4 z-50 max-w-sm px-4 py-3 rounded-xl shadow-xl text-sm text-white ${msg.ok ? 'bg-green-600' : 'bg-red-600'}`}>{t(msg.t)}</div>}
      <div className="flex-1 p-4 sm:p-6 max-w-5xl mx-auto w-full space-y-4">

        {reviewer && reviews.length > 0 && (
          <div className="bg-red-50 border border-red-200 rounded-xl p-4 space-y-2">
            <p className="font-semibold text-red-800 text-sm flex items-center gap-2"><ShieldAlert size={16} /> {t('Termination review')}</p>
            <p className="text-xs text-red-700">{t('Absent without intimation for more than {n} days. Ask for a written explanation. If none is acceptable, issue a show-cause notice and follow due process before any decision.', { n: rules.termination_days })}</p>
            {reviews.map(l => (
              <div key={l.id} className="bg-white rounded-lg border border-red-100 px-3 py-2 flex flex-wrap items-center gap-2 text-sm">
                <span><b>{l.employee?.full_name}</b> · {dmy(l.from_date)} – {dmy(l.to_date)} · {l.reason}</span>
                {l.show_cause_at && <span className="text-xs text-red-700">show-cause issued {format(new Date(l.show_cause_at), 'dd MMM')}</span>}
                {ceo && <span className="ml-auto flex gap-2">
                  {!l.show_cause_at && <button onClick={() => review(l, 'show_cause')} className="px-2.5 py-1 text-xs rounded-lg bg-red-600 text-white font-semibold">Show-cause notice issued</button>}
                  <button onClick={() => review(l, 'explained')} className="px-2.5 py-1 text-xs rounded-lg bg-white border border-slate-200 font-semibold">Explanation accepted</button>
                </span>}
              </div>
            ))}
          </div>
        )}

        <div className="flex items-center gap-2 flex-wrap">
          <div className="flex gap-1 bg-white rounded-xl p-1 border border-slate-100 shadow-sm overflow-x-auto">
            {tabs.map(([k, label, n]) => (
              <button key={k} onClick={() => setTab(k)} className={`px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap ${tab === k ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-50'}`}>
                {label}{n ? <span className="ml-1 px-1.5 rounded-full bg-red-500 text-white text-[10px]">{n}</span> : null}
              </button>
            ))}
          </div>
          {!ceo && <div className="ml-auto flex gap-2">
            <button onClick={() => showForm && form.kind === 'permission' ? setShowForm(false) : openForm('permission')} className="flex items-center gap-2 px-4 py-2 bg-violet-600 text-white rounded-xl text-sm font-semibold hover:bg-violet-700"><Clock size={16} /> {t('Permission (hours)')}</button>
            <button onClick={() => showForm && form.kind !== 'permission' ? setShowForm(false) : openForm('full')} className="flex items-center gap-2 px-4 py-2 bg-green-600 text-white rounded-xl text-sm font-semibold hover:bg-green-700"><Plus size={16} /> {t('Leave / half day')}</button>
          </div>}
        </div>

        <Policy rules={rules} />

        {showForm && !ceo && (
          <form onSubmit={apply} className={`${CARD} p-5 space-y-3`}>
            <h3 className="font-semibold text-sm flex items-center gap-2">{form.kind === 'permission' ? <Clock size={16} className="text-violet-600" /> : <Calendar size={16} className="text-green-600" />} {t(form.kind === 'permission' ? 'Apply for permission' : 'Apply for leave')}</h3>
            <div className="flex gap-1 bg-slate-100 rounded-xl p-1 w-fit" role="radiogroup" aria-label={t('What do you need')}>
              {([['full', t('Full day(s)')], ['half', t('Half day')], ['permission', t('Permission (up to {n} min)', { n: rules.permission_max_minutes })]] as const).map(([k, label]) => (
                <button key={k} type="button" role="radio" aria-checked={form.kind === k}
                  onClick={() => setForm({ ...form, kind: k, to: k === 'full' ? form.to : form.from, pfrom: '', pto: '' })}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${form.kind === k ? 'bg-white shadow text-slate-900' : 'text-slate-500'}`}>{label}</button>))}
            </div>
            {form.kind === 'permission' ? (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <label className="block"><span className="text-xs text-slate-500 mb-1 block">{t('Day')}</span>
                  <input type="date" required className={INPUT} value={form.from} min={today} onChange={e => setForm({ ...form, from: e.target.value, to: e.target.value })} /></label>
                <label className="block"><span className="text-xs text-slate-500 mb-1 block">{t('From')}</span>
                  <input type="time" required className={INPUT} value={form.pfrom} min={office.start} max={office.end} onChange={e => { const v = e.target.value; const end = v ? addMin(v, rules.permission_max_minutes) : ''; setForm({ ...form, pfrom: v, pto: end && end > office.end ? office.end : end }) }} /></label>
                <label className="block"><span className="text-xs text-slate-500 mb-1 block">{t('To')}</span>
                  <input type="time" required className={INPUT} value={form.pto} min={form.pfrom || office.start} max={office.end} onChange={e => setForm({ ...form, pto: e.target.value })} /></label>
              </div>
            ) : (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <label className="block"><span className="text-xs text-slate-500 mb-1 block">{t('Type')}</span>
                <select className={INPUT} value={form.type} onChange={e => { setForm({ ...form, type: e.target.value }); setFile(null) }}>
                  <option value="casual">{t('Casual leave')}</option><option value="sick">{t('Sick leave')}</option></select></label>
              {form.kind === 'half' ? (<>
              <label className="block"><span className="text-xs text-slate-500 mb-1 block">{t('Day')}</span>
                <input type="date" required className={INPUT} value={form.from}
                  min={form.type === 'sick' ? iso(new Date(Date.now() - rules.sick_backdate_days * 86400000)) : today}
                  onChange={e => setForm({ ...form, from: e.target.value, to: e.target.value })} /></label>
              <label className="block"><span className="text-xs text-slate-500 mb-1 block">{t('Which half')}</span>
                <select className={INPUT} value={form.half} onChange={e => setForm({ ...form, half: e.target.value })}>
                  <option value="first">{t('Morning (first half)')}</option><option value="second">{t('Afternoon (second half)')}</option></select></label>
              </>) : (<>
              <label className="block"><span className="text-xs text-slate-500 mb-1 block">{t('First day')}</span>
                <input type="date" required className={INPUT} value={form.from}
                  min={form.type === 'sick' ? iso(new Date(Date.now() - rules.sick_backdate_days * 86400000)) : today}
                  onChange={e => setForm({ ...form, from: e.target.value, to: form.to && form.to >= e.target.value ? form.to : e.target.value })} /></label>
              <label className="block"><span className="text-xs text-slate-500 mb-1 block">{t('Last day')}</span>
                <input type="date" required className={INPUT} value={form.to} min={form.from || today} onChange={e => setForm({ ...form, to: e.target.value })} /></label>
              </>)}
            </div>)}
            <textarea required rows={2} className={INPUT} value={form.reason} onChange={e => setForm({ ...form, reason: e.target.value })}
              placeholder={t(form.kind === 'permission' ? 'e.g. Bank work for the home loan' : form.type === 'sick' ? 'e.g. Viral fever, advised rest by the doctor' : 'e.g. Sister’s wedding in Chennai')} />
            {form.kind === 'permission' && (
              <div className={`rounded-lg px-3 py-2 text-sm ${permIssue && form.pfrom ? 'bg-red-50 text-red-800' : 'bg-blue-50 text-blue-900'}`}>
                {permIssue && form.pfrom ? permIssue : <>
                  {form.pfrom && form.pto ? <b>{t12(form.pfrom)} – {t12(form.pto)} ({t('{n} min', { n: minsBetween(form.pfrom, form.pto) })})</b> : <>{t('Up to {n} minutes, inside office hours ({from} – {to}).', { n: rules.permission_max_minutes, from: t12(office.start), to: t12(office.end) })}</>}
                  {' '}{t('Not counted as leave or loss of pay. The Sr Admin Manager forwards it to the CEO for approval.')}
                  {rules.permissions_per_month > 0 && form.from && <> {t('Used this month: {a} of {b}.', { a: permsThisMonth(form.from), b: rules.permissions_per_month })}</>}
                  {form.pfrom && <span className="block text-xs mt-0.5">{t('If it covers the start of the day, you are not marked late until it ends.')}</span>}
                </>}
              </div>
            )}
            {form.kind !== 'permission' && form.type === 'sick' && (
              <label className="block"><span className="text-xs text-slate-500 mb-1 block">{t('Medical certificate (photo or PDF) — needed for paid sick leave; you can also attach it later')}</span>
                <input type="file" accept="image/*,application/pdf" onChange={e => setFile(e.target.files?.[0] ?? null)} className="text-sm" /></label>
            )}
            {preview && (
              <div className={`rounded-lg px-3 py-2 text-sm ${preview.paid === preview.days ? 'bg-green-50 text-green-800' : preview.paid === 0 ? 'bg-red-50 text-red-800' : 'bg-amber-50 text-amber-900'}`}>
                <b>{form.kind === 'half' ? t(form.half === 'first' ? 'Half day (morning) = ½ day' : 'Half day (afternoon) = ½ day') : t('{n} working day(s)', { n: preview.days })}</b>
                {form.type === 'casual' && <> · {t('applied {n} day(s) before', { n: preview.notice })}</>}
                {' → '}
                {form.type === 'sick'
                  ? (file ? <>{t('all paid (certificate attached)')}</> : <>{t('loss of pay unless you attach a medical certificate')}</>)
                  : preview.abrupt
                    ? <>{t('less than {n} days’ notice:', { n: rules.notice_days })} <b>{t('all {n} day(s) loss of pay', { n: preview.days })}</b></>
                    : <>{t('{n} paid', { n: preview.paid })}{preview.paidIfGenuine > preview.paid ? ` (${t('up to {n} if the reason is accepted as genuine', { n: preview.paidIfGenuine })})` : ''}, {preview.days - preview.paidIfGenuine > 0 ? t('at least {n} loss of pay', { n: preview.days - preview.paidIfGenuine }) : t('no loss of pay')}</>}
                {preview.days > rules.termination_days && <span className="block text-xs mt-1">{t('More than {n} days: the CEO needs a proper explanation before approving.', { n: rules.termination_days })}</span>}
              </div>
            )}
            {formErr && <p role="alert" className="rounded-lg px-3 py-2 text-sm bg-red-50 text-red-800 border border-red-200 flex gap-2"><AlertTriangle size={16} className="shrink-0 mt-0.5" /> {t('Not applied:')} {formErr}</p>}
            <div className="flex gap-2 justify-end">
              <button type="button" onClick={() => setShowForm(false)} className="px-4 py-2 text-sm text-slate-600 hover:bg-slate-100 rounded-lg">{t('Cancel')}</button>
              <button type="submit" disabled={busy || (form.kind === 'permission' ? !!permIssue : (!preview || preview.days === 0))} className="px-5 py-2 bg-green-600 text-white text-sm rounded-lg font-semibold disabled:opacity-50">{t(busy ? 'Applying…' : 'Apply')}</button>
            </div>
          </form>
        )}

        {tab === 'mine' && <List items={mine} me={me} rules={rules} empty={t('You have not applied for leave yet.')} onAttach={attach} onWithdraw={withdraw} onCert={openCert} />}
        {tab === 'decide' && <List items={toDecide} me={me} rules={rules} empty={t('Nothing waiting for you.')} decider={{ ceo: !!ceo, decide }} onCert={openCert} />}
        {tab === 'forwarded' && <Forwarded items={forwarded} me={me} rules={rules} onCert={openCert} />}
        {tab === 'all' && <List items={leaves} me={me} rules={rules} empty={t('No leave yet.')} showName onCert={openCert} />}
        {tab === 'absences' && reviewer && <Absences supabase={supabase} onDone={load} say={say} />}
        {tab === 'month' && reviewer && <Month supabase={supabase} />}
      </div>
    </div>
  )
}

function Policy({ rules }: { rules: Rules }) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  return (
    <div className={`${CARD} px-4 py-3 text-sm`}>
      <button onClick={() => setOpen(!open)} className="flex items-center gap-2 font-semibold text-slate-700"><Info size={15} className="text-green-600" /> {t('Leave rules')}</button>
      {open && (
        <ul className="mt-2 list-disc pl-5 space-y-1 text-slate-600 text-[13px]">
          <li><b>{t('Casual leave')}</b> {t('applied at least {a} days before: {b} day paid; up to {c} days paid if the reason is accepted as genuine. From day {d} onwards: loss of pay.', { a: rules.notice_days, b: rules.casual_paid_days, c: rules.casual_paid_days_genuine, d: rules.casual_paid_days_genuine + 1 })}</li>
          <li><b>{t('Abrupt casual leave')}</b> {t('(less than {n} days’ notice) and absence without intimation: loss of pay for every day.', { n: rules.notice_days })}</li>
          <li><b>{t('Sick leave')}</b> {t('is paid only with a medical certificate. It can be applied up to {n} days after it started; attach the certificate as soon as you have it.', { n: rules.sick_backdate_days })}</li>
          <li><b>{t('More than {n} days', { n: rules.termination_days })}</b> {t('away without a proper explanation starts the termination process (written explanation, then a show-cause notice).')}</li>
          <li><b>{t('Half-day leave')}</b> {t('(casual or sick, morning or afternoon) counts as ½ day; the same paid / loss-of-pay rules apply. With a morning half day you are on time until the afternoon starts.')}</li>
          <li><b>{t('Permission')}</b> {t('(everyone except the CEO and Super Admin; use the “Permission (hours)” button): up to {n} minutes inside office hours.', { n: rules.permission_max_minutes })}{rules.permissions_per_month > 0 ? ` ${t('At most {n} a month.', { n: rules.permissions_per_month })}` : ''} {t('It is not leave or loss of pay. The Sr Admin Manager forwards it to the CEO, who approves it. A permission at the start of the day means you are not marked late until it ends.')}</li>
          <li><b>{t('Approval:')}</b> {t('leave and permission requests go to the Sr Admin Manager, who forwards them to the CEO for the final approval. Weekly offs are not counted.')}</li>
          <li><b>{t('Changed your plan?')}</b> {t('Withdraw a request that is still waiting, or cancel an approved leave, half day or permission yourself until it starts (say why). The CEO and the Sr Admin Manager are told, and you can apply for another date. A leave that has already started can only be cancelled by the CEO.')}</li>
        </ul>
      )}
    </div>
  )
}

function List({ items, me, rules, empty, showName, decider, onAttach, onWithdraw, onCert }: {
  items: Leave[]; me: Me | null; rules: Rules; empty: string; showName?: boolean
  decider?: { ceo: boolean; decide: (l: Leave, approve: boolean, genuine: boolean, note: string, explained: boolean) => void }
  onAttach?: (l: Leave, f: File) => void; onWithdraw?: (l: Leave) => void; onCert: (l: Leave) => void
}) {
  if (!items.length) return <div className={`${CARD} p-10 text-center text-sm text-slate-400`}><Calendar size={36} className="mx-auto mb-2 text-slate-200" />{empty}</div>
  return <div className="space-y-3">{items.map(l => <LeaveCard key={l.id} l={l} me={me} rules={rules} showName={showName || !!decider} decider={decider} onAttach={onAttach} onWithdraw={onWithdraw} onCert={onCert} />)}</div>
}

function LeaveCard({ l, me, rules, showName, decider, onAttach, onWithdraw, onCert }: {
  l: Leave; me: Me | null; rules: Rules; showName?: boolean
  decider?: { ceo: boolean; decide: (l: Leave, approve: boolean, genuine: boolean, note: string, explained: boolean) => void }
  onAttach?: (l: Leave, f: File) => void; onWithdraw?: (l: Leave) => void; onCert: (l: Leave) => void
}) {
  const { t, dfLocale, clock } = useI18n()
  const [genuine, setGenuine] = useState(!!l.genuine)
  const [note, setNote] = useState('')
  const [explained, setExplained] = useState(!!l.explanation_accepted)
  const [s, cls] = STATUS[l.status] ?? [l.status, 'bg-slate-100']
  const days = Number(l.days ?? workingDays(l.from_date, l.to_date, rules.week_off))
  const perm = l.type === 'permission'
  const long = days > rules.termination_days && !(l.type === 'sick' && l.certificate_path)
  const mineOpen = l.employee_id === me?.id && ['pending', 'sr_approved'].includes(l.status)
  // Approved and not started yet (a permission today: before its start time) → the person can cancel it
  const nowIst = new Date(Date.now() + 330 * 60000).toISOString()
  const todayIst = nowIst.slice(0, 10)
  const canCancel = l.employee_id === me?.id && l.status === 'approved' && l.type !== 'absence' &&
    (l.from_date > todayIst || (l.from_date === todayIst && (l.type !== 'permission' || (l.perm_from ?? '') > nowIst.slice(11, 16))))
  const waitingSr = decider?.ceo && l.status === 'pending'
  return (
    <div className={`${CARD} p-4 space-y-2`}>
      <div className="flex items-start gap-3 flex-wrap">
        {l.status === 'approved' ? <CheckCircle size={18} className="text-green-500 mt-0.5" /> : l.status === 'rejected' ? <XCircle size={18} className="text-red-400 mt-0.5" /> : l.type === 'absence' ? <AlertTriangle size={18} className="text-red-500 mt-0.5" /> : <Clock size={18} className="text-amber-500 mt-0.5" />}
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-slate-900">{showName && l.employee ? `${l.employee.full_name} · ` : ''}{leaveTitle(l, t)}
            <span className={`ml-2 align-middle text-[10px] font-semibold px-2 py-0.5 rounded-full ${l.type === 'absence' ? 'bg-red-100 text-red-700' : cls}`}>{t(l.type === 'absence' ? 'Recorded' : s)}</span></p>
          <p className="text-xs text-slate-500">{dmy(l.from_date, dfLocale)}{l.to_date !== l.from_date ? ` – ${dmy(l.to_date, dfLocale)}` : ''} · {perm ? `${t12(l.perm_from)} – ${t12(l.perm_to)}` : days === 0.5 ? t('½ day') : t('{n} day(s)', { n: days })}
            {l.notice_days != null && l.type !== 'absence' && !perm && <> · {l.notice_days >= 0 ? t('applied {n} day(s) before', { n: l.notice_days }) : t('applied {n} day(s) after it started', { n: Math.abs(l.notice_days) })}</>}</p>
          {l.type !== 'absence' && (
            <p className="text-xs text-slate-600 mt-0.5 flex items-center gap-2 flex-wrap">
              <span>🕒 {t('Applied')} <b>{appliedAt(l.created_at, dfLocale, clock)}</b></span>
              {shortNotice(l) && <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-red-100 text-red-700">⚡ {t('Short notice:')} {shortNotice(l, t)}</span>}
            </p>)}
        </div>
        {l.paid_days != null && !perm && <p className="text-xs text-right"><span className="text-green-700 font-semibold">{t('{n} paid', { n: l.paid_days })}</span>{' · '}<span className={Number(l.lop_days) > 0 ? 'text-red-600 font-semibold' : 'text-slate-500'}>{t('{n} loss of pay', { n: l.lop_days ?? 0 })}</span>
          {l.abrupt && <span className="block text-[10px] text-red-600">{t('less than {n} days’ notice', { n: rules.notice_days })}</span>}
          {l.genuine && !l.abrupt && l.type !== 'sick' && <span className="block text-[10px] text-slate-500">{t('reason accepted as genuine')}</span>}</p>}
      </div>
      <p className="text-sm text-slate-700 bg-slate-50 rounded-lg px-3 py-2">{l.reason}</p>
      {l.type === 'sick' && (
        <div className="flex items-center gap-2 text-xs flex-wrap">
          {l.certificate_path ? <button onClick={() => onCert(l)} className="flex items-center gap-1 text-green-700 hover:underline"><FileText size={13} /> {t('Medical certificate')}</button>
            : <span className="text-red-600">{t('No medical certificate — the days are loss of pay until one is attached.')}</span>}
          {onAttach && l.employee_id === me?.id && ['pending', 'sr_approved', 'approved'].includes(l.status) && (
            <label className="flex items-center gap-1 text-slate-600 cursor-pointer hover:text-slate-900"><Upload size={13} /> {t(l.certificate_path ? 'Replace certificate' : 'Attach certificate')}
              <input type="file" accept="image/*,application/pdf" className="hidden" onChange={e => e.target.files?.[0] && onAttach(l, e.target.files[0])} /></label>
          )}
        </div>
      )}
      {l.type !== 'absence' && <Trail l={l} />}
      {mineOpen && onWithdraw && <button onClick={() => onWithdraw(l)} className="text-xs text-slate-500 hover:text-red-600">{t('Withdraw')}</button>}
      {canCancel && onWithdraw && <button onClick={() => onWithdraw(l)} className="px-3 py-1.5 text-xs font-semibold rounded-lg border border-red-200 text-red-700 hover:bg-red-50">
        {t(l.type === 'permission' ? 'Cancel this permission' : 'Cancel this leave')}</button>}

      {decider && (
        <div className="border-t border-slate-100 pt-3 space-y-2">
          {waitingSr && <p className="text-xs text-amber-700">{t(perm ? 'Not yet forwarded by the Sr Admin Manager. You can approve or reject this permission now; they will be told.' : 'Waiting for the Sr Admin Manager. You can reject it now; you approve after the Sr Admin Manager forwards it (unless it is their own leave or there is none).')}</p>}
          {l.type === 'casual' && !l.abrupt && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={genuine} onChange={e => setGenuine(e.target.checked)} className="accent-green-600" />
            {t('Reason is genuine — pay up to {n} days', { n: rules.casual_paid_days_genuine })}</label>}
          {decider.ceo && long && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={explained} onChange={e => setExplained(e.target.checked)} className="accent-green-600" />
            {t('Proper explanation received for more than {n} days (write it in the note)', { n: rules.termination_days })}</label>}
          <input className={INPUT} value={note} onChange={e => setNote(e.target.value)} placeholder={t(decider.ceo ? 'Note (needed to reject or to accept an explanation) — the person and the Sr Admin Manager see it' : 'Note for the CEO (needed to reject)')} />
          <div className="flex gap-2">
            <button onClick={() => decider.decide(l, true, genuine, note.trim(), explained)} className="flex-1 py-2 bg-green-600 text-white text-xs font-semibold rounded-lg hover:bg-green-700">
              {t(decider.ceo ? 'Approve (final)' : 'Forward to CEO →')}</button>
            <button onClick={() => decider.decide(l, false, genuine, note.trim(), false)} className="flex-1 py-2 bg-red-500 text-white text-xs font-semibold rounded-lg hover:bg-red-600">{t('Reject')}</button>
          </div>
        </div>
      )}
    </div>
  )
}

type SB = ReturnType<typeof createClient>

// Working days with no clock-in and no leave: confirm and record as absence (loss of pay)
function Absences({ supabase, onDone, say }: { supabase: SB; onDone: () => void; say: (t: string, ok?: boolean) => void }) {
  const { t, dfLocale } = useI18n()
  const [rows, setRows] = useState<{ employee_id: string; full_name: string; day: string }[] | null>(null)
  const [err, setErr] = useState('')
  const load = useCallback(async () => {
    const { data, error } = await supabase.rpc('unexplained_absences', { p_days: 14 })
    if (error) setErr(/unexplained_absences|Could not find/i.test(error.message) ? 'This needs the latest database update (leave_policy_v1.sql).' : error.message)
    else setRows(data ?? [])
  }, [supabase])
  useEffect(() => { load() }, [load])
  useAutoRefresh(load)

  // Group each person's consecutive days into one absence
  const groups = useMemo(() => {
    const out: { employee_id: string; full_name: string; from: string; to: string; n: number }[] = []
    for (const r of rows ?? []) {
      const g = out[out.length - 1]
      const next = g && g.employee_id === r.employee_id && (new Date(r.day).getTime() - new Date(g.to).getTime()) / 86400000 <= 2
      if (next) { g.to = r.day; g.n++ } else out.push({ employee_id: r.employee_id, full_name: r.full_name, from: r.day, to: r.day, n: 1 })
    }
    return out
  }, [rows])

  const record = async (g: (typeof groups)[number]) => {
    const reason = window.prompt(`Record ${g.full_name} as absent without intimation, ${dmy(g.from)}${g.to !== g.from ? ' – ' + dmy(g.to) : ''}? It is loss of pay and they are told.\n\nWhat happened? (e.g. did not come, phone switched off)`)
    if (!reason?.trim()) return
    const { error } = await supabase.from('leaves').insert({ employee_id: g.employee_id, type: 'absence', from_date: g.from, to_date: g.to, reason: reason.trim(), status: 'approved' })
    if (error) say(error.message, false); else { say('Absence recorded'); load(); onDone() }
  }

  if (err) return <p className="text-sm text-amber-700">{t(err)}</p>
  if (!rows) return <p className="text-sm text-slate-400">{t('Loading…')}</p>
  return (
    <div className={`${CARD} divide-y divide-slate-50`}>
      <p className="px-4 py-3 text-xs text-slate-500">{t('Working days in the last 14 days with no clock-in and no leave. Check first (holiday, site work without clock-in, phone trouble) — record only real absences.')}</p>
      {groups.length === 0 ? <p className="px-4 py-8 text-center text-sm text-slate-400">{t('Everyone either clocked in or was on leave.')}</p> : groups.map(g => (
        <div key={g.employee_id + g.from} className="px-4 py-3 flex items-center gap-3 flex-wrap text-sm">
          <span><b>{g.full_name}</b> · {dmy(g.from, dfLocale)}{g.to !== g.from ? ` – ${dmy(g.to, dfLocale)}` : ''} · {t('{n} day(s) without clock-in or leave', { n: g.n })}</span>
          <button onClick={() => record(g)} className="ml-auto px-3 py-1.5 text-xs rounded-lg bg-red-600 text-white font-semibold">{t('Record as absence (loss of pay)')}</button>
        </div>
      ))}
    </div>
  )
}

// Paid and loss-of-pay days per person for payroll
function Month({ supabase }: { supabase: SB }) {
  const { t } = useI18n()
  const [month, setMonth] = useState(format(new Date(), 'yyyy-MM'))
  const [rows, setRows] = useState<{ full_name: string; casual_paid: number; sick_paid: number; lop: number; absences: number; pending: number; permissions?: number }[] | null>(null)
  const [err, setErr] = useState('')
  useEffect(() => {
    supabase.rpc('leave_month_summary', { p_month: month + '-01' }).then(({ data, error }) => {
      if (error) setErr(/leave_month_summary|Could not find/i.test(error.message) ? 'This needs the latest database update (leave_policy_v1.sql).' : error.message)
      else { setErr(''); setRows(data ?? []) }
    })
  }, [month, supabase])
  return (
    <div className={CARD}>
      <div className="px-4 py-3 flex items-center gap-3 border-b border-slate-100"><p className="text-sm font-semibold">{t('Leave and loss of pay for payroll')}</p>
        <input type="month" value={month} onChange={e => setMonth(e.target.value)} className="ml-auto text-sm border border-slate-200 rounded-lg px-2 py-1" aria-label={t('Month')} /></div>
      {err ? <p className="p-4 text-sm text-amber-700">{t(err)}</p> : !rows ? <p className="p-4 text-sm text-slate-400">{t('Loading…')}</p> : (
        <div className="overflow-x-auto"><table className="w-full text-sm">
          <thead className="bg-slate-50 text-xs text-slate-500"><tr>{['Name', 'Casual paid', 'Sick paid', 'Loss of pay', 'of which absent', 'Permissions', 'Not yet decided'].map(h => <th key={h} className="text-left px-4 py-2">{t(h)}</th>)}</tr></thead>
          <tbody className="divide-y divide-slate-50">
            {rows.length === 0 ? <tr><td colSpan={7} className="px-4 py-6 text-center text-slate-400">{t('No leave this month.')}</td></tr> : rows.map(r => (
              <tr key={r.full_name}><td className="px-4 py-2 font-medium">{r.full_name}</td><td className="px-4 py-2 tabular-nums">{r.casual_paid}</td><td className="px-4 py-2 tabular-nums">{r.sick_paid}</td>
                <td className={`px-4 py-2 tabular-nums ${r.lop ? 'text-red-600 font-semibold' : ''}`}>{r.lop}</td><td className="px-4 py-2 tabular-nums">{r.absences}</td><td className="px-4 py-2 tabular-nums">{r.permissions ?? ''}</td>
                <td className="px-4 py-2 tabular-nums text-amber-700">{r.pending || ''}</td></tr>))}
          </tbody>
        </table></div>
      )}
      <p className="px-4 py-2 text-[11px] text-slate-400">{t('Days are working days (weekly off excluded); a half day counts 0.5. A leave’s paid days are its first days; the rest are loss of pay. Permissions are approved ones, not leave.')}</p>
    </div>
  )
}

const when = (x: string | null | undefined, locale: Locale) => x ? format(new Date(x), 'dd MMM, hh:mm a', { locale }) : ''
// Applied → forwarded by the Sr Admin Manager → decided by the CEO
function Trail({ l }: { l: Leave }) {
  const { t, dfLocale } = useI18n()
  const w = (x?: string | null) => when(x, dfLocale)
  const srRejected = l.status === 'rejected' && !!l.sr_at && !l.ceo_note
  const steps: [string, string, string][] = [['bg-slate-300', `${t('Applied')} ${w(l.created_at)}`, '']]
  if (l.sr_at) steps.push([srRejected ? 'bg-red-500' : 'bg-blue-500',
    `${t(srRejected ? 'Rejected by {name}' : 'Forwarded to the CEO by {name}', { name: l.sr?.full_name ?? t('the Sr Admin Manager') })} · ${w(l.sr_at)}`, l.sr_note ?? ''])
  else if (l.status === 'pending') steps.push(['bg-amber-400', t('Waiting for the Sr Admin Manager to forward it'), ''])
  if (l.status === 'sr_approved') steps.push(['bg-amber-400', t('Waiting for the CEO’s approval'), ''])
  if (l.status === 'approved') steps.push(['bg-green-500', `${t('Approved by {name}', { name: l.ab?.full_name ?? t('the CEO') })} · ${w(l.approved_at)}`, l.ceo_note ?? ''])
  if (l.status === 'rejected' && !srRejected) steps.push(['bg-red-500', `${t('Rejected by the CEO')} · ${w(l.updated_at)}`, l.ceo_note ?? ''])
  if (l.status === 'cancelled') steps.push(['bg-slate-400', `${t(l.cancelled_by && l.cancelled_by !== l.employee_id ? 'Cancelled by the CEO' : l.cancelled_by && l.approved_at ? 'Cancelled by them after approval' : l.approved_at ? 'Cancelled' : 'Withdrawn')} · ${w(l.cancelled_at ?? l.updated_at)}`, l.cancel_reason ?? l.ceo_note ?? ''])
  return (
    <ol className="text-xs text-slate-600 space-y-1 border-l border-slate-200 ml-1 pl-3">
      {steps.map(([dot, text, n], i) => (
        <li key={i} className="relative"><span className={`absolute -left-[17px] top-1 w-2 h-2 rounded-full ${dot}`} />{text}{n && <span className="text-slate-500"> — “{n}”</span>}</li>))}
    </ol>
  )
}

// Sr Admin Manager: everything forwarded to the CEO, by what the CEO did with it
function Forwarded({ items, me, rules, onCert }: { items: Leave[]; me: Me | null; rules: Rules; onCert: (l: Leave) => void }) {
  const { t } = useI18n()
  const [f, setF] = useState<'sr_approved' | 'approved' | 'rejected' | 'all'>('sr_approved')
  const n = (k: string) => items.filter(l => k === 'all' || l.status === k).length
  const shown = items.filter(l => f === 'all' || l.status === f)
    .sort((a, b) => (b.updated_at ?? b.created_at).localeCompare(a.updated_at ?? a.created_at))
  return (
    <div className="space-y-3">
      <div className="flex gap-1 flex-wrap">
        {([['sr_approved', 'With the CEO'], ['approved', 'Approved by CEO'], ['rejected', 'Rejected'], ['all', 'All']] as const).map(([k, label]) => (
          <button key={k} onClick={() => setF(k)} className={`px-3 py-1.5 rounded-full text-xs font-semibold border ${f === k ? 'bg-slate-900 text-white border-slate-900' : 'bg-white text-slate-600 border-slate-200'}`}>{t(label)} ({n(k)})</button>))}
      </div>
      <List items={shown} me={me} rules={rules} showName empty={t(f === 'sr_approved' ? 'Nothing is waiting with the CEO.' : 'Nothing here yet.')} onCert={onCert} />
    </div>
  )
}
