'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { createClient } from '@/lib/supabase/client'
import { NCR_SOURCES, NCR_CATEGORIES, NCR_STATUS, SEVERITY, NCR_SOURCE_LABEL, shrinkPhoto, type CheckItem, type Inspection, type Ncr } from '@/lib/quality'
import { ShieldCheck, Loader2, CheckCircle2, XCircle, Camera, Plus, AlertTriangle } from 'lucide-react'
import { useAutoRefresh } from '@/lib/auto-refresh'
import { useI18n } from '@/lib/i18n'

// Stage inspections (ISO 9001 release) and non-conformance reports on a job card (supabase/quality_v1.sql)
const CARD = 'bg-white rounded-xl border border-slate-100 shadow-sm'
const INPUT = 'w-full px-2 py-1.5 border border-slate-200 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-green-500'

interface StageQ { code: string; name: string; status: string; checklist: CheckItem[]; inspections: Inspection[] }
interface Data { can_inspect: boolean; gated: boolean; stages: StageQ[]; ncrs: Ncr[] }
type Answer = { result: '' | 'pass' | 'fail' | 'na'; note: string }

export default function QualityBox({ projectId }: { projectId: string }) {
  const { t, dfLocale, loc } = useI18n()
  const supabase = createClient()
  const [d, setD] = useState<Data | null>(null)
  const [hidden, setHidden] = useState(false)
  const [open, setOpen] = useState<string | null>(null)           // stage being inspected
  const [answers, setAnswers] = useState<Record<string, Answer>>({})
  const [photos, setPhotos] = useState<string[]>([])
  const [notes, setNotes] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [msg, setMsg] = useState('')
  const [history, setHistory] = useState<string | null>(null)
  const [ncrForm, setNcrForm] = useState<{ stage: string; source: string; category: string; severity: string; description: string; containment: string } | null>(null)

  const load = useCallback(async () => {
    const { data, error } = await supabase.rpc('project_quality', { p_project: projectId })
    if (error) { setHidden(true); return }
    setD(data as Data)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId])
  useEffect(() => { load() }, [load])
  useAutoRefresh(load)

  if (hidden) return null
  if (!d) return <div className={`${CARD} p-5 text-sm text-slate-400 flex items-center gap-2`}><Loader2 size={14} className="animate-spin" /> {t('Quality…')}</div>
  if (d.stages.length === 0 && d.ncrs.length === 0) return null

  const start = (s: StageQ) => {
    setOpen(s.code); setErr(''); setPhotos([]); setNotes('')
    setAnswers(Object.fromEntries(s.checklist.map(i => [i.key, { result: '', note: '' }])))
  }
  const upload = async (files: FileList | null) => {
    if (!files) return
    setBusy(true)
    try {
      const urls: string[] = []
      for (const f of Array.from(files).slice(0, 6)) {
        const blob = await shrinkPhoto(f)
        const path = `quality/${projectId}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.jpg`
        const { error } = await supabase.storage.from('job-card-photos').upload(path, blob, { contentType: 'image/jpeg' })
        if (error) throw new Error(error.message)
        urls.push(supabase.storage.from('job-card-photos').getPublicUrl(path).data.publicUrl)
      }
      setPhotos(p => [...p, ...urls].slice(0, 12))
    } catch (e) { setErr(e instanceof Error ? e.message : 'Photo upload failed') }
    finally { setBusy(false) }
  }
  const submit = async () => {
    if (!open) return
    setBusy(true); setErr('')
    const results = Object.fromEntries(Object.entries(answers).map(([k, a]) => [k, { result: a.result || null, note: a.note || null }]))
    const { data, error } = await supabase.rpc('submit_inspection', { p_project: projectId, p_stage: open, p_results: results, p_photos: photos, p_notes: notes || null })
    setBusy(false)
    if (error) { setErr(error.message); return }
    const r = data as { passed: boolean; failed: number; attempt: number }
    setMsg(r.passed ? t('Passed (attempt {attempt}). The milestone can now be marked done.', { attempt: String(r.attempt) }) : t('{failed} item(s) failed: a non-conformance report was opened. Fix it and inspect again.', { failed: String(r.failed) }))
    setTimeout(() => setMsg(''), 8000)
    setOpen(null); load()
  }
  const addNcr = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!ncrForm) return
    const { error } = await supabase.rpc('raise_ncr', { p_project: projectId, p_stage: ncrForm.stage || null, p_source: ncrForm.source, p_category: ncrForm.category,
      p_severity: ncrForm.severity, p_description: ncrForm.description, p_containment: ncrForm.containment || null, p_ticket: null })
    if (error) { setErr(error.message); return }
    setNcrForm(null); setMsg(t('Non-conformance raised')); setTimeout(() => setMsg(''), 5000); load()
  }

  const stageChip = (s: StageQ) => {
    const last = s.inspections[0]
    if (!last) return <span className="text-[11px] px-2 py-0.5 rounded-full bg-slate-100 text-slate-600">{t('Not inspected')}</span>
    if (last.passed) return <span className="text-[11px] px-2 py-0.5 rounded-full bg-green-100 text-green-800">{last.attempt === 1 ? t('Passed first time') : t('Passed on attempt {attempt}', { attempt: String(last.attempt) })}</span>
    return <span className="text-[11px] px-2 py-0.5 rounded-full bg-red-100 text-red-800">{t('Failed (')}{last.failed}{t(') · re-inspect')}</span>
  }
  const openNcrs = d.ncrs.filter(n => ['open', 'action', 'verify'].includes(n.status))
  const current = d.stages.find(s => s.code === open)
  const answered = current ? current.checklist.every(i => answers[i.key]?.result && (answers[i.key].result !== 'fail' || answers[i.key].note.trim().length >= 3)) : false

  return (
    <section className={`${CARD} print:hidden`}>
      <div className="px-5 py-3 border-b border-slate-100 flex flex-wrap items-center gap-2">
        <ShieldCheck size={16} className="text-green-600" />
        <h3 className="font-semibold text-sm text-slate-900">{t('Quality inspections')}</h3>
        {d.gated && <span className="text-[11px] text-slate-500">{t('a milestone with a checklist is marked done only after it passes')}</span>}
        {openNcrs.length > 0 && <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-red-100 text-red-800">{openNcrs.length} {t('open NCR')}{openNcrs.length === 1 ? '' : 's'}</span>}
        <button onClick={() => setNcrForm(ncrForm ? null : { stage: '', source: 'staff', category: 'workmanship', severity: 'minor', description: '', containment: '' })}
          className="ml-auto flex items-center gap-1 text-xs font-semibold text-red-700"><AlertTriangle size={13} /> {t('Report a problem')}</button>
      </div>
      {msg && <p role="status" className="mx-5 mt-3 text-sm text-green-800 bg-green-50 rounded-lg px-3 py-2">{msg}</p>}
      {err && !open && <p role="alert" className="mx-5 mt-3 text-sm text-red-700">{err}</p>}

      {ncrForm && (
        <form onSubmit={addNcr} className="mx-5 mt-3 p-3 bg-red-50/50 border border-red-100 rounded-lg grid grid-cols-2 md:grid-cols-4 gap-2">
          <label className="text-xs text-slate-500">{t('Found by')}<select className={INPUT} value={ncrForm.source} onChange={e => setNcrForm({ ...ncrForm, source: e.target.value })}>
            {NCR_SOURCES.map(([k, l]) => <option key={k} value={k}>{t(l)}</option>)}</select></label>
          <label className="text-xs text-slate-500">{t('Kind')}<select className={INPUT} value={ncrForm.category} onChange={e => setNcrForm({ ...ncrForm, category: e.target.value })}>
            {NCR_CATEGORIES.map(([k, l]) => <option key={k} value={k}>{t(l)}</option>)}</select></label>
          <label className="text-xs text-slate-500">{t('How serious')}<select className={INPUT} value={ncrForm.severity} onChange={e => setNcrForm({ ...ncrForm, severity: e.target.value })}>
            {Object.entries(SEVERITY).map(([k, [l]]) => <option key={k} value={k}>{t(l)}</option>)}</select></label>
          <label className="text-xs text-slate-500">{t('Stage')}<select className={INPUT} value={ncrForm.stage} onChange={e => setNcrForm({ ...ncrForm, stage: e.target.value })}>
            <option value="">—</option>{d.stages.map(s => <option key={s.code} value={s.code}>{s.name}</option>)}</select></label>
          <label className="text-xs text-slate-500 col-span-2 md:col-span-4">{t('What is wrong (what, where, how much)')}<textarea required minLength={10} rows={2} className={INPUT} value={ncrForm.description} onChange={e => setNcrForm({ ...ncrForm, description: e.target.value })} /></label>
          <label className="text-xs text-slate-500 col-span-2 md:col-span-3">{t('Immediate fix done (containment)')}<input className={INPUT} value={ncrForm.containment} onChange={e => setNcrForm({ ...ncrForm, containment: e.target.value })} placeholder={t('e.g. Damaged panel removed and replaced')} /></label>
          <div className="flex items-end justify-end gap-2"><button type="button" onClick={() => setNcrForm(null)} className="px-3 py-2 text-xs text-slate-600">{t('Cancel')}</button>
            <button className="px-3 py-2 bg-red-600 text-white rounded-lg text-xs font-semibold">{t('Raise NCR')}</button></div>
        </form>
      )}

      <ul className="divide-y divide-slate-100">
        {d.stages.map(s => (
          <li key={s.code} className="px-5 py-2.5">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="flex-1 min-w-[200px]">{s.name}{s.status === 'completed' && <span className="text-[11px] text-slate-400"> {t('· done')}</span>}</span>
              {stageChip(s)}
              {s.inspections.length > 0 && <button onClick={() => setHistory(history === s.code ? null : s.code)} className="text-xs text-slate-500 hover:underline">{s.inspections.length} {t('inspection')}{s.inspections.length === 1 ? '' : 's'}</button>}
              {d.can_inspect && open !== s.code && !(s.inspections[0]?.passed) && <button onClick={() => start(s)} className="px-2.5 py-1 rounded-lg bg-green-600 text-white text-xs font-semibold">{t('Inspect')}</button>}
              {d.can_inspect && open !== s.code && s.inspections[0]?.passed && <button onClick={() => start(s)} className="text-xs text-slate-500 hover:underline">{t('re-inspect')}</button>}
            </div>
            {history === s.code && (
              <ul className="mt-2 space-y-2">
                {s.inspections.map(i => (
                  <li key={i.id} className="text-xs bg-slate-50 rounded-lg p-2">
                    <p className="font-semibold">{i.passed ? <CheckCircle2 size={12} className="inline text-green-600" /> : <XCircle size={12} className="inline text-red-600" />} {t('Attempt')} {i.attempt} · {new Date(i.inspected_at).toLocaleDateString(loc, { day: 'numeric', month: 'short' })} · {i.inspected_by_name} · {i.checked} {t('checked,')} {i.failed} {t('failed')}</p>
                    {i.items.filter(x => x.result === 'fail').map(x => <p key={x.key} className="text-red-700">✗ {t(x.label)}: {t(x.note ?? '')}</p>)}
                    {i.notes && <p className="text-slate-600">{i.notes}</p>}
                    {i.photos.length > 0 && <div className="flex gap-1 mt-1 flex-wrap">{i.photos.map(u => <a key={u} href={u} target="_blank" rel="noopener noreferrer"><img src={u} alt={t('Inspection photo')} className="w-14 h-14 object-cover rounded" /></a>)}</div>}
                  </li>))}
              </ul>
            )}
            {open === s.code && current && (
              <div className="mt-2 p-3 bg-slate-50 rounded-lg space-y-2">
                {current.checklist.map(i => {
                  const a = answers[i.key] ?? { result: '', note: '' }
                  return (
                    <div key={i.key} className="text-sm">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="flex-1 min-w-[220px]">{t(i.label)}{i.critical && <span className="ml-1 text-[10px] px-1 rounded bg-red-100 text-red-700">{t('critical')}</span>}</span>
                        {(['pass', 'fail', 'na'] as const).filter(r => r !== 'na' || !i.critical).map(r => (
                          <button key={r} type="button" onClick={() => setAnswers({ ...answers, [i.key]: { ...a, result: r } })}
                            className={`px-2.5 py-1 rounded-lg text-xs font-semibold border ${a.result === r ? (r === 'pass' ? 'bg-green-600 text-white border-green-600' : r === 'fail' ? 'bg-red-600 text-white border-red-600' : 'bg-slate-600 text-white border-slate-600') : 'bg-white border-slate-200 text-slate-600'}`}>
                            {t(r === 'pass' ? 'Pass' : r === 'fail' ? 'Fail' : 'N/A')}</button>))}
                      </div>
                      {a.result === 'fail' && <input className={`${INPUT} mt-1`} placeholder={t('What is wrong?')} value={a.note} onChange={e => setAnswers({ ...answers, [i.key]: { ...a, note: e.target.value } })} />}
                    </div>)
                })}
                <div className="flex flex-wrap gap-2 items-center pt-1">
                  <label className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-white border border-slate-200 text-xs cursor-pointer"><Camera size={13} /> {t('Photos (')}{photos.length})
                    <input type="file" accept="image/*" multiple capture="environment" className="hidden" onChange={e => upload(e.target.files)} /></label>
                  <input className={`${INPUT} flex-1 min-w-[200px]`} placeholder={t('Remarks (optional)')} value={notes} onChange={e => setNotes(e.target.value)} />
                </div>
                {err && <p role="alert" className="text-sm text-red-700">{err}</p>}
                <div className="flex justify-end gap-2">
                  <button onClick={() => setOpen(null)} className="px-3 py-2 text-xs text-slate-600">{t('Cancel')}</button>
                  <button disabled={busy || !answered} onClick={submit} className="px-4 py-2 bg-green-600 text-white rounded-lg text-xs font-semibold disabled:opacity-40">{t(busy ? 'Saving…' : 'Save inspection')}</button>
                </div>
              </div>
            )}
          </li>
        ))}
      </ul>

      {d.ncrs.length > 0 && (
        <div className="border-t border-slate-100 px-5 py-3">
          <h4 className="text-sm font-semibold text-slate-800 mb-1">{t('Non-conformance reports')}</h4>
          <ul className="space-y-1 text-sm">
            {d.ncrs.map(n => (
              <li key={n.id} className="flex flex-wrap gap-x-2 items-baseline">
                <Link href={`/staff/quality?ncr=${n.id}`} className="font-mono text-xs text-green-700 hover:underline">{n.ncr_number}</Link>
                <span className={`text-[11px] px-1.5 rounded ${SEVERITY[n.severity]?.[1]}`}>{SEVERITY[n.severity]?.[0]}</span>
                <span className="flex-1 min-w-[200px] truncate">{n.description}</span>
                <span className="text-[11px] text-slate-400">{t(NCR_SOURCE_LABEL[n.source])}</span>
                <span className={`text-[11px] px-1.5 rounded ${NCR_STATUS[n.status]?.[1]}`}>{NCR_STATUS[n.status]?.[0]}</span>
              </li>))}
          </ul>
          <Link href="/staff/quality" className="text-xs text-green-700 hover:underline flex items-center gap-1 mt-1"><Plus size={12} /> {t('Root cause and actions on the Quality page')}</Link>
        </div>
      )}
    </section>
  )
}
