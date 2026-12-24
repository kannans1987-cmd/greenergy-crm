'use client'

// CEO: add attendance for a day someone could not clock in / out (phone, GPS or app problem).
// The database checks everything again (add_attendance, supabase/attendance_manual_v1.sql).
import { useEffect, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { useI18n } from '@/lib/i18n'

interface Props {
  person: { id: string; full_name: string }
  day: string                 // yyyy-mm-dd
  hasAbsence?: boolean        // an absence is recorded for that day
  onClose: () => void
  onSaved: (msg: string) => void
}

const istToday = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10)
const addDays = (d: string, n: number) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10) }
const at = (day: string, t: string) => new Date(`${day}T${t}:00+05:30`).toISOString()

export default function AddAttendance({ person, day: initialDay, hasAbsence, onClose, onSaved }: Props) {
  const { t } = useI18n()
  const supabase = createClient()
  const today = istToday()
  const [day, setDay] = useState(initialDay)
  const [inT, setInT] = useState('09:30')
  const [outT, setOutT] = useState('18:00')
  const [where, setWhere] = useState<'office' | 'site' | 'outside'>('site')
  const [project, setProject] = useState('')
  const [status, setStatus] = useState<'present' | 'half_day'>('present')
  const [reason, setReason] = useState('')
  const [cancelAbsence, setCancelAbsence] = useState(!!hasAbsence)
  const [showAbsence, setShowAbsence] = useState(!!hasAbsence)
  const [excuse, setExcuse] = useState(false)
  const [merge, setMerge] = useState(false)
  const [showMerge, setShowMerge] = useState(false)
  const [projects, setProjects] = useState<{ id: string; label: string }[]>([])
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    supabase.from('projects').select('id,name,job_number,customer_name').not('status', 'in', '(completed,cancelled)').order('created_at', { ascending: false }).limit(200)
      .then(({ data }) => setProjects(((data ?? []) as { id: string; name: string; job_number: string | null; customer_name: string | null }[])
        .map(p => ({ id: p.id, label: [p.job_number, p.customer_name || p.name].filter(Boolean).join(' · ') }))))
  }, [])

  const save = async () => {
    setErr('')
    if (!day || day > today) { setErr(t('Choose today or a past day.')); return }
    if (!inT) { setErr(t('Enter the clock-in time.')); return }
    if (!outT && day !== today) { setErr(t('Enter the clock-out time.')); return }
    if (reason.trim().length < 5) { setErr(t('Write why you are adding it (e.g. "Phone GPS not working").')); return }
    // A clock-out earlier than the clock-in is taken as after midnight
    const outDay = outT && outT <= inT ? addDays(day, 1) : day
    setBusy(true)
    const { data, error } = await supabase.rpc('add_attendance', {
      p_employee: person.id, p_day: day, p_clock_in: at(day, inT), p_clock_out: outT ? at(outDay, outT) : null,
      p_work_type: where, p_project: where === 'site' && project ? project : null, p_status: status, p_reason: reason,
      p_cancel_absence: cancelAbsence, p_excuse_late: excuse, p_merge_open: merge,
    })
    setBusy(false)
    if (error) {
      const m = /add_attendance|schema cache/i.test(error.message) ? 'The database needs the attendance update first (supabase/attendance_manual_v1.sql).' : error.message
      if (/absence is recorded/i.test(m)) setShowAbsence(true)
      if (/^SAME DAY:/.test(m)) { setShowMerge(true); setErr(m.replace(/^SAME DAY:\s*/, '')); return }
      setErr(m); return
    }
    const res = data as { late_minutes?: number; merged?: boolean } | null
    const late = res?.late_minutes ?? 0
    onSaved(`✅ Attendance ${res?.merged ? 'set' : 'added'} for ${person.full_name}${late > 0 && !excuse ? ` (marked ${late} min late)` : ''}`)
  }

  const box = 'w-full border border-slate-200 rounded-lg px-3 py-2 text-sm'
  return (
    <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4" onClick={onClose}>
      <div className="bg-white rounded-xl shadow-xl w-full max-w-md p-5 space-y-3 max-h-[92vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
        <div>
          <h3 className="font-semibold text-slate-900">{t('Add attendance:')} {person.full_name}</h3>
          <p className="text-xs text-slate-500">{t('For a day they worked but could not clock in or out (phone, GPS or app problem). They will be told.')}</p>
        </div>
        <label className="block"><span className="text-xs font-medium text-slate-600">{t('Day')}</span>
          <input type="date" value={day} max={today} min={addDays(today, -90)} onChange={e => setDay(e.target.value)} className={box} /></label>
        <div className="grid grid-cols-2 gap-3">
          <label className="block"><span className="text-xs font-medium text-slate-600">{t('Clock-in')}</span>
            <input type="time" value={inT} onChange={e => setInT(e.target.value)} className={box} /></label>
          <label className="block"><span className="text-xs font-medium text-slate-600">{t('Clock-out')}{t(day === today ? ' (blank = still working)' : '')}</span>
            <input type="time" value={outT} onChange={e => setOutT(e.target.value)} className={box} /></label>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {([['09:30', '18:00', 'Full day 9:30–6'], ['07:00', '19:30', '7 AM–7:30 PM'], ['09:30', '13:30', 'Morning'], ['14:00', '18:00', 'Afternoon']] as const).map(([a, b, l]) => (
            <button key={l} type="button" onClick={() => { setInT(a); setOutT(b); setStatus(l === 'Morning' || l === 'Afternoon' ? 'half_day' : 'present') }}
              className="text-xs border border-slate-200 rounded-full px-2.5 py-1 hover:bg-slate-50">{t(l)}</button>))}
        </div>
        <div className="grid grid-cols-2 gap-3">
          <label className="block"><span className="text-xs font-medium text-slate-600">{t('Where they worked')}</span>
            <select value={where} onChange={e => setWhere(e.target.value as typeof where)} className={box}>
              <option value="site">{t('Site / service job')}</option>
              <option value="office">{t('Office')}</option>
              <option value="outside">{t('Out on work')}</option>
            </select></label>
          <label className="block"><span className="text-xs font-medium text-slate-600">{t('Working status')}</span>
            <select value={status} onChange={e => setStatus(e.target.value as typeof status)} className={box}>
              <option value="present">{t('Full day (present)')}</option>
              <option value="half_day">{t('Half day')}</option>
            </select></label>
        </div>
        {where === 'site' && (
          <label className="block"><span className="text-xs font-medium text-slate-600">{t('Project (optional)')}</span>
            <select value={project} onChange={e => setProject(e.target.value)} className={box}>
              <option value="">{t('Not linked to a project')}</option>
              {projects.map(p => <option key={p.id} value={p.id}>{t(p.label)}</option>)}
            </select></label>)}
        <label className="block"><span className="text-xs font-medium text-slate-600">{t('Reason *')}</span>
          <textarea rows={2} value={reason} onChange={e => setReason(e.target.value)} maxLength={300} placeholder={t('e.g. Phone GPS not working, was at the Lawspet site all day')} className={box} /></label>
        <label className="flex items-center gap-2 text-sm text-slate-700"><input type="checkbox" checked={excuse} onChange={e => setExcuse(e.target.checked)} className="accent-green-600" /> {t('Don\'t count a late clock-in (excuse it)')}</label>
        {showAbsence && (
          <label className="flex items-start gap-2 text-sm text-amber-800 bg-amber-50 rounded-lg px-3 py-2">
            <input type="checkbox" checked={cancelAbsence} onChange={e => setCancelAbsence(e.target.checked)} className="accent-green-600 mt-0.5" />
            <span>{t('An absence is recorded for that day.')} <b>{t('Cancel the recorded absence')}</b> {t('and count the day as worked.')}</span>
          </label>)}
        {showMerge && (
          <label className="flex items-start gap-2 text-sm text-amber-800 bg-amber-50 rounded-lg px-3 py-2">
            <input type="checkbox" checked={merge} onChange={e => setMerge(e.target.checked)} className="accent-green-600 mt-0.5" />
            <span><b>{t('Use these times for that session')}</b>{t(': change their existing session that day to these times, instead of adding a second one.')}</span>
          </label>)}
        {err && <p className="text-sm text-red-600">{err}</p>}
        <div className="flex gap-2 pt-1">
          <button onClick={save} disabled={busy} className="bg-green-600 hover:bg-green-700 disabled:opacity-50 text-white text-sm font-semibold px-4 py-2 rounded-lg">{t(busy ? 'Saving…' : 'Add attendance')}</button>
          <button onClick={onClose} className="text-sm text-slate-600 px-3">{t('Cancel')}</button>
        </div>
      </div>
    </div>
  )
}
