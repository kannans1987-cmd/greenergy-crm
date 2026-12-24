'use client'

// BANT / MEDDIC lead qualification on a quotation (supabase/qualification_v1.sql).
// The people working on the quotation fill it in; the database scores it and keeps every save.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useAutoRefresh } from '@/lib/auto-refresh'
import { createClient } from '@/lib/supabase/client'
import { Target, Pencil, X, AlertTriangle, History, Loader2 } from 'lucide-react'
import {
  evaluate, FRAMEWORK_LABEL, FRAMEWORK_MEANS, GRADE,
  type Framework, type QEval, type QQuestion, type Grade,
} from '@/lib/qualification'
import { useI18n } from '@/lib/i18n'

interface Form {
  framework: Framework; default_framework: Framework; chosen: boolean
  answers: Record<string, string>; notes: Record<string, string>; next_step: string | null
  eval: QEval; updated_at: string | null; updated_by_name: string | null; qualified_at: string | null
  can_edit: boolean; can_switch: boolean; gate: boolean
  questions: QQuestion[]; log: { framework: Framework; score: number | null; grade: Grade | null; complete: boolean; by: string | null; at: string }[]
}
const when = (t: string | null) => t ? new Date(t).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: 'numeric', minute: '2-digit' }) : ''
const EDITABLE = ['new', 'sales_review', 'site_details_pending', 'site_visit_scheduled', 'site_visit_done', 'technical_review', 'drafted', 'more_info_requested']

function Ring({ score, grade }: { score: number | null; grade: Grade | null }) {
  const { t } = useI18n()
  const pct = score ?? 0, r = 22, c = 2 * Math.PI * r
  return (
    <svg width="58" height="58" viewBox="0 0 58 58" role="img" aria-label={score == null ? t('Not scored') : t('Score {score} of 100', { score: String(score) })}>
      <circle cx="29" cy="29" r={r} fill="none" stroke="#e2e8f0" strokeWidth="6" />
      {score != null && <circle cx="29" cy="29" r={r} fill="none" stroke={grade ? GRADE[grade].ring : '#94a3b8'} strokeWidth="6" strokeLinecap="round"
        strokeDasharray={`${(c * pct) / 100} ${c}`} transform="rotate(-90 29 29)" />}
      <text x="29" y="33" textAnchor="middle" fontSize="14" fontWeight="700" fill="#0f172a">{score ?? '–'}</text>
    </svg>
  )
}

function Letters({ ev }: { ev: QEval }) {
  const { t } = useI18n()
  return (
    <div className="flex flex-wrap gap-1.5">
      {Object.entries(ev.letters).filter(([, l]) => l.max > 0).map(([k, l]) => {
        const p = l.max ? l.score / l.max : 0
        const tone = l.answered === 0 ? 'bg-slate-50 text-slate-400 border-slate-200'
          : p >= 0.75 ? 'bg-emerald-50 text-emerald-800 border-emerald-200' : p >= 0.4 ? 'bg-amber-50 text-amber-800 border-amber-200' : 'bg-red-50 text-red-700 border-red-200'
        return (
          <span key={k} className={`px-2 py-1 rounded-lg border text-[11px] ${tone}`} title={t('{name}: {score} of {max}', { name: String(l.name), score: String(l.score), max: String(l.max) })}>
            <b className="mr-1">{k === 'DC' || k === 'DP' ? 'D' : k}</b>{l.name} <span className="opacity-70">{l.answered ? `${l.score}/${l.max}` : '—'}</span>
          </span>
        )
      })}
    </div>
  )
}

export default function Qualification({ quotationId, status }: { quotationId: string; status: string }) {
  const { t } = useI18n()
  const supabase = createClient()
  const [f, setF] = useState<Form | null>(null)
  const [edit, setEdit] = useState(false)
  const [fw, setFw] = useState<Framework>('bant')
  const [ans, setAns] = useState<Record<string, string>>({})
  const [notes, setNotes] = useState<Record<string, string>>({})
  const [next, setNext] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const [showLog, setShowLog] = useState(false)

  const load = useCallback(async () => {
    const { data, error } = await supabase.rpc('qualification_form', { p_quotation: quotationId })
    if (!error && data) setF(data as Form)
  }, [quotationId])
  useEffect(() => { load() }, [load, status])
  useAutoRefresh(load)

  const preview = useMemo(() => f ? evaluate(fw, f.questions, ans) : null, [f, fw, ans])
  if (!f) return null

  const open = () => {
    setFw(f.framework); setAns({ ...f.answers }); setNotes({ ...f.notes }); setNext(f.next_step ?? ''); setErr(''); setEdit(true)
  }
  const save = async () => {
    setErr(''); setBusy(true)
    const keep = new Set(f.questions.filter(q => q.framework === fw).map(q => q.key))
    const pick = (o: Record<string, string>) => Object.fromEntries(Object.entries(o).filter(([k, v]) => keep.has(k) && v))
    const { error } = await supabase.rpc('save_qualification', {
      p_quotation: quotationId, p_answers: pick(ans), p_notes: pick(notes), p_next_step: next,
      p_framework: fw !== f.framework ? fw : null,
    })
    setBusy(false)
    if (error) { setErr(error.message); return }
    setEdit(false); load()
  }

  const ev = f.eval
  const g = ev.grade ? GRADE[ev.grade] : null
  const mustFill = f.gate && !ev.complete && EDITABLE.includes(status)
  const qs = f.questions.filter(q => q.framework === fw)
  const groups = qs.reduce<{ letter: string; name: string; items: QQuestion[] }[]>((acc, q) => {
    const last = acc[acc.length - 1]
    if (last && last.letter === q.letter) last.items.push(q); else acc.push({ letter: q.letter, name: q.letter_name, items: [q] })
    return acc
  }, [])

  return (
    <div className={`bg-white rounded-xl border shadow-sm ${mustFill ? 'border-amber-300' : 'border-slate-100'}`}>
      <div className="flex items-center gap-2 px-5 py-3 border-b border-slate-100 flex-wrap">
        <Target size={16} className="text-green-700" />
        <h3 className="font-semibold text-sm">{t('Lead qualification')}</h3>
        <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 text-[11px] font-bold" title={FRAMEWORK_MEANS[f.framework]}>{t(FRAMEWORK_LABEL[f.framework])}</span>
        {f.can_edit && !edit && (
          <button onClick={open} className="ml-auto flex items-center gap-1 text-xs font-semibold text-green-700 hover:underline">
            <Pencil size={12} /> {t(ev.answered ? 'Update' : 'Fill in the checklist')}</button>
        )}
      </div>

      {!edit && (
        <div className="p-5 space-y-3">
          {mustFill && (
            <p className="flex items-start gap-2 text-xs bg-amber-50 text-amber-800 rounded-lg px-3 py-2">
              <AlertTriangle size={14} className="shrink-0 mt-0.5" />
              {t('Fill in the')} {t(FRAMEWORK_LABEL[f.framework])} {t('checklist before sending this quotation for CEO approval.')}
            </p>
          )}
          {ev.answered === 0 ? (
            <p className="text-sm text-slate-500">{t('Not filled in yet.')} {FRAMEWORK_MEANS[f.framework]}.</p>
          ) : (
            <>
              <div className="flex items-center gap-4 flex-wrap">
                <Ring score={ev.score} grade={ev.grade} />
                <div className="min-w-0">
                  {g && <p className="flex items-center gap-2"><span className={`px-2 py-0.5 rounded-full text-xs font-bold ${g.chip}`}>{t('Grade')} {ev.grade} · {t(g.label)}</span>
                    {!ev.complete && <span className="text-[11px] text-amber-700 font-semibold">{t('incomplete')}</span>}</p>}
                  {g && <p className="text-xs text-slate-500 mt-1">{t(g.tip)}</p>}
                </div>
              </div>
              <Letters ev={ev} />
              {ev.flags.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {ev.flags.map(x => <span key={x} className="px-2 py-0.5 rounded-full bg-red-50 text-red-700 text-[11px] font-semibold">⚠ {x}</span>)}
                </div>
              )}
              {ev.missing.length > 0 && (
                <p className="text-xs text-slate-500"><b className="text-slate-700">{t('Still to answer:')}</b> {ev.missing.join(' · ')}</p>
              )}
              {f.next_step && <p className="text-xs"><b className="text-slate-700">{t('Next step:')}</b> <span className="text-slate-600">{f.next_step}</span></p>}
              <p className="text-[11px] text-slate-400 flex items-center gap-2 flex-wrap">
                {f.updated_by_name && <>{t('Updated by')} {f.updated_by_name} · {when(f.updated_at)}</>}
                {f.log.length > 1 && <button onClick={() => setShowLog(!showLog)} className="flex items-center gap-1 text-slate-500 hover:text-green-700">
                  <History size={11} /> {t(showLog ? 'Hide' : 'Show')} {t('history')}</button>}
              </p>
              {showLog && (
                <ul className="text-[11px] text-slate-500 space-y-0.5 border-t border-slate-100 pt-2">
                  {f.log.map((l, i) => <li key={i}>{when(l.at)} · {l.by ?? '—'} · {t(FRAMEWORK_LABEL[l.framework])} {l.score ?? '–'}/100{l.grade ? ` · ${l.grade}` : ''}{t(l.complete ? '' : ' (incomplete)')}</li>)}
                </ul>
              )}
            </>
          )}
        </div>
      )}

      {edit && preview && (
        <div className="p-5 space-y-5">
          <div className="flex items-center gap-3 flex-wrap sticky top-14 z-10 bg-white/95 backdrop-blur py-2 -mt-2 border-b border-slate-100">
            <Ring score={preview.score} grade={preview.grade} />
            <div className="text-xs">
              {preview.grade ? <span className={`px-2 py-0.5 rounded-full font-bold ${GRADE[preview.grade].chip}`}>{t('Grade')} {preview.grade} · {t(GRADE[preview.grade].label)}</span> : <span className="text-slate-400">{t('Answer to see the score')}</span>}
              <p className="text-slate-500 mt-1">{preview.answered} {t('of')} {qs.length} {t('answered')}{t(preview.complete ? ' · complete' : '')}</p>
            </div>
            {f.can_switch && (
              <label className="ml-auto text-xs text-slate-600 flex items-center gap-1.5">{t('Checklist')}
                <select value={fw} onChange={e => setFw(e.target.value as Framework)} className="border border-slate-200 rounded-lg px-2 py-1 text-xs">
                  <option value="bant">{t('BANT (homes, small)')}</option>
                  <option value="meddic">{t('MEDDIC (C&I, 30 kW+)')}</option>
                </select>
              </label>
            )}
          </div>
          <p className="text-xs text-slate-500">{FRAMEWORK_MEANS[fw]}{t('. Answer what you know today; update it after each call or visit.')}</p>

          {groups.map(gr => (
            <fieldset key={gr.letter} className="space-y-3">
              <legend className="text-xs font-bold text-green-800 uppercase tracking-wide mb-1">
                <span className="inline-flex w-6 h-6 rounded-full bg-green-100 text-green-800 items-center justify-center mr-1.5">{gr.letter === 'DC' || gr.letter === 'DP' ? 'D' : gr.letter === 'CO' ? '+' : gr.letter}</span>{gr.name}
              </legend>
              {gr.items.map(q => (
                <div key={q.key} className="pl-7">
                  <p className="text-sm font-medium text-slate-800">{q.question}{q.required && <span className="text-red-500"> *</span>}</p>
                  {q.help && <p className="text-[11px] text-slate-500 mb-1.5">{t(q.help)}</p>}
                  <div className="grid sm:grid-cols-2 gap-1.5" role="radiogroup" aria-label={q.question}>
                    {q.options.map(o => {
                      const on = ans[q.key] === o.v
                      return (
                        <button key={o.v} type="button" role="radio" aria-checked={on}
                          onClick={() => setAns(a => ({ ...a, [q.key]: on ? '' : o.v }))}
                          className={`text-left text-xs px-3 py-2 rounded-lg border transition ${on ? 'border-green-600 bg-green-50 text-green-900 font-semibold' : 'border-slate-200 hover:border-slate-300 text-slate-700'}`}>
                          {t(o.label)}{o.flag && <span className="text-red-500"> ⚠</span>}
                        </button>
                      )
                    })}
                  </div>
                  {q.note_prompt && (
                    <input value={notes[q.key] ?? ''} maxLength={500} onChange={e => setNotes(n => ({ ...n, [q.key]: e.target.value }))}
                      placeholder={q.note_prompt + ' (optional)'} className="mt-1.5 w-full border border-slate-200 rounded-lg px-3 py-1.5 text-xs" />
                  )}
                </div>
              ))}
            </fieldset>
          ))}

          <label className="block">
            <span className="text-xs font-semibold text-slate-700">{t('Next step to move this lead forward')}</span>
            <input value={next} maxLength={500} onChange={e => setNext(e.target.value)} placeholder={t('e.g. Meet the son on Sunday with the savings sheet')}
              className="mt-1 w-full border border-slate-200 rounded-lg px-3 py-2 text-sm" />
          </label>

          {err && <p className="text-xs text-red-600">{err}</p>}
          <div className="flex gap-2">
            <button onClick={save} disabled={busy} className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-green-700 text-white text-sm font-semibold hover:bg-green-800 disabled:opacity-50">
              {busy && <Loader2 size={14} className="animate-spin" />} {t('Save checklist')}</button>
            <button onClick={() => setEdit(false)} className="flex items-center gap-1 px-3 py-2 rounded-lg text-sm text-slate-600 hover:bg-slate-100"><X size={14} /> {t('Cancel')}</button>
          </div>
        </div>
      )}
    </div>
  )
}
