// BANT / MEDDIC lead qualification (supabase/qualification_v1.sql). The database holds the questions and
// does the scoring; this file only has labels and the same maths for a live preview while filling in.

export type Framework = 'bant' | 'meddic'
export interface QOption { v: string; label: string; pts: number; flag?: string }
export interface QQuestion {
  framework: Framework; key: string; letter: string; letter_name: string
  question: string; help: string | null; note_prompt: string | null; options: QOption[]; required: boolean
}
export interface QLetter { name: string; score: number; max: number; answered: number; questions: number }
export interface QEval {
  framework: Framework; score: number | null; grade: Grade | null; complete: boolean
  missing: string[]; flags: string[]; letters: Record<string, QLetter>; answered: number
}
export type Grade = 'A' | 'B' | 'C' | 'D'

export const FRAMEWORK_LABEL: Record<Framework, string> = { bant: 'BANT', meddic: 'MEDDIC' }
export const FRAMEWORK_MEANS: Record<Framework, string> = {
  bant: 'Budget · Authority · Need · Timeline — for homes and small jobs',
  meddic: 'Metrics · Economic buyer · Decision criteria · Decision process · Identify pain · Champion — for commercial, industrial, institution and 30 kW+ jobs',
}

export const GRADE: Record<Grade, { label: string; tip: string; chip: string; ring: string }> = {
  A: { label: 'Qualified', tip: 'Push to close — give it priority', chip: 'bg-emerald-100 text-emerald-800', ring: '#059669' },
  B: { label: 'Good', tip: 'Close the gaps shown below', chip: 'bg-sky-100 text-sky-800', ring: '#0284c7' },
  C: { label: 'Weak', tip: 'Qualify more before spending a lot of time', chip: 'bg-amber-100 text-amber-800', ring: '#d97706' },
  D: { label: 'Not qualified', tip: 'Re-check the need and the decision maker, or close it', chip: 'bg-red-100 text-red-700', ring: '#dc2626' },
}

export const gradeFor = (s: number | null): Grade | null =>
  s == null ? null : s >= 75 ? 'A' : s >= 50 ? 'B' : s >= 25 ? 'C' : 'D'

// Same maths as qual_evaluate() in the database — for the preview only
export function evaluate(framework: Framework, questions: QQuestion[], answers: Record<string, string>): QEval {
  let pts = 0, max = 0, done = 0
  const missing: string[] = [], flags: string[] = [], letters: Record<string, QLetter> = {}
  for (const q of questions.filter(x => x.framework === framework)) {
    const opt = q.options.find(o => o.v === answers[q.key])
    const qmax = Math.max(0, ...q.options.map(o => o.pts))
    const got = opt?.pts ?? 0
    if (!opt && q.required) missing.push(q.question)
    if (opt) done++
    if (opt?.flag) flags.push(opt.flag)
    pts += got; max += qmax
    const l = letters[q.letter] ?? { name: q.letter_name, score: 0, max: 0, answered: 0, questions: 0 }
    letters[q.letter] = { ...l, score: l.score + got, max: l.max + qmax, answered: l.answered + (opt ? 1 : 0), questions: l.questions + 1 }
  }
  const score = done === 0 ? null : max === 0 ? 0 : Math.round((100 * pts) / max)
  return { framework, score, grade: gradeFor(score), complete: done > 0 && missing.length === 0, missing, flags, letters, answered: done }
}
