'use client'

// Does the BANT / MEDDIC grade predict the win? (supabase/qualification_v1.sql)
// Coverage, win rate by grade, the weakest letters on open deals, and the CEO's on/off switch for the gate.
import { useCallback, useEffect, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { Target } from 'lucide-react'
import { GRADE, type Grade } from '@/lib/qualification'
import { useAutoRefresh } from '@/lib/auto-refresh'
import { useI18n } from '@/lib/i18n'

interface Data {
  total: number; scored: number; complete: number; open: number; open_unqualified: number; bant: number; meddic: number
  grades: { grade: Grade | 'none'; n: number; won: number; lost: number; open: number; win_rate: number | null }[]
  letters: { framework: 'bant' | 'meddic'; letter: string; name: string; pct: number | null }[]
}
const ORDER = ['A', 'B', 'C', 'D', 'none']

export default function QualificationInsights({ from, to, title, isCeo }: { from: string; to: string; title: string; isCeo: boolean }) {
  const { t } = useI18n()
  const supabase = createClient()
  const [d, setD] = useState<Data | null>(null)
  const [gate, setGate] = useState<boolean | null>(null)
  const [err, setErr] = useState('')

  const load = useCallback(async () => {
    const [{ data, error }, s] = await Promise.all([
      supabase.rpc('qualification_insights', { p_from: from, p_to: to }),
      supabase.from('business_settings').select('data').eq('key', 'qualification').maybeSingle(),
    ])
    if (error) { setErr(/function|does not exist/i.test(error.message) ? 'Run supabase/qualification_v1.sql to turn this on.' : error.message); return }
    setErr(''); setD(data as Data); setGate(s.data ? (s.data.data as { gate?: boolean }).gate !== false : null)
  }, [from, to])
  useEffect(() => { load() }, [load])
  useAutoRefresh(load)

  const flip = async () => {
    if (gate === null) return
    if (!window.confirm(t(gate ? 'Allow quotations to go for CEO approval without the BANT / MEDDIC checklist?' : 'Require the BANT / MEDDIC checklist before CEO approval again?'))) return
    const { error } = await supabase.rpc('set_qualification_gate', { p_gate: !gate })
    if (error) setErr(error.message); else load()
  }

  const grades = d ? [...d.grades].sort((a, b) => ORDER.indexOf(a.grade) - ORDER.indexOf(b.grade)) : []
  const maxN = Math.max(1, ...grades.map(g => g.n))
  const weak = d ? [...d.letters].filter(l => l.pct != null).sort((a, b) => (a.pct ?? 0) - (b.pct ?? 0)) : []
  const cover = d && d.total ? Math.round((100 * d.complete) / d.total) : 0

  return (
    <div className="bg-white rounded-xl border border-slate-100 shadow-sm">
      <div className="flex items-center gap-2 px-5 py-3 border-b border-slate-100 flex-wrap">
        <Target size={16} className="text-green-700" />
        <h3 className="font-semibold text-sm">{t('Lead qualification (BANT / MEDDIC) —')} {t(title)}</h3>
        {isCeo && gate !== null && (
          <button onClick={flip} className={`ml-auto text-xs font-semibold px-2.5 py-1 rounded-full ${gate ? 'bg-green-100 text-green-800' : 'bg-slate-100 text-slate-600'}`}
            title={t('Whether the checklist must be complete before a quotation goes for CEO approval')}>
            {t('Required before CEO approval:')} {t(gate ? 'ON' : 'OFF')}</button>
        )}
      </div>
      <div className="p-5 space-y-5">
        {err && <p className="text-sm text-slate-500">{err}</p>}
        {d && (
          <>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              {[
                ['Enquiries', d.total, `${d.bant} BANT · ${d.meddic} MEDDIC`],
                ['Checklist complete', `${cover}%`, `${d.complete} of ${d.total}`],
                ['Open, not qualified', d.open_unqualified, `of ${d.open} open`],
                ['Grade A', grades.find(g => g.grade === 'A')?.n ?? 0, 'qualified leads'],
              ].map(([k, v, s]) => (
                <div key={String(k)} className="rounded-lg bg-slate-50 px-3 py-2">
                  <p className="text-[11px] text-slate-500">{k}</p><p className="text-lg font-bold text-slate-900">{v}</p><p className="text-[11px] text-slate-400">{s}</p>
                </div>
              ))}
            </div>

            <div>
              <p className="text-xs font-semibold text-slate-700 mb-2">{t('Win rate by grade')} <span className="font-normal text-slate-400">{t('(won ÷ won + lost; open leads not counted)')}</span></p>
              <table className="w-full text-xs">
                <thead><tr className="text-left text-slate-500"><th className="py-1 pr-2 font-medium">{t('Grade')}</th><th className="py-1 pr-2 font-medium w-1/3">{t('Leads')}</th><th className="py-1 pr-2 font-medium text-right">{t('Won')}</th><th className="py-1 pr-2 font-medium text-right">{t('Lost')}</th><th className="py-1 pr-2 font-medium text-right">{t('Open')}</th><th className="py-1 font-medium text-right">{t('Win rate')}</th></tr></thead>
                <tbody>
                  {grades.map(g => (
                    <tr key={g.grade} className="border-t border-slate-100">
                      <td className="py-1.5 pr-2">{g.grade === 'none'
                        ? <span className="text-slate-500">{t('Not scored')}</span>
                        : <span className={`px-1.5 py-0.5 rounded font-bold ${GRADE[g.grade].chip}`}>{g.grade} · {t(GRADE[g.grade].label)}</span>}</td>
                      <td className="py-1.5 pr-2"><div className="flex items-center gap-2"><div className="h-2 rounded-r bg-green-600" style={{ width: `${(70 * g.n) / maxN}%`, minWidth: 2 }} /><span className="text-slate-600">{g.n}</span></div></td>
                      <td className="py-1.5 pr-2 text-right text-slate-700">{g.won}</td>
                      <td className="py-1.5 pr-2 text-right text-slate-700">{g.lost}</td>
                      <td className="py-1.5 pr-2 text-right text-slate-500">{g.open}</td>
                      <td className="py-1.5 text-right font-semibold text-slate-900">{g.win_rate == null ? '—' : `${g.win_rate}%`}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="text-[11px] text-slate-400 mt-1">{t('If grade A does not win clearly more often than C and D, the questions or points need changing — tell the CEO.')}</p>
            </div>

            {weak.length > 0 && (
              <div>
                <p className="text-xs font-semibold text-slate-700 mb-2">{t('Where our open deals are weakest')} <span className="font-normal text-slate-400">{t('(average % of points)')}</span></p>
                <div className="flex flex-wrap gap-1.5">
                  {weak.map(l => (
                    <span key={l.framework + l.letter} className={`px-2 py-1 rounded-lg border text-[11px] ${(l.pct ?? 0) >= 75 ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : (l.pct ?? 0) >= 40 ? 'bg-amber-50 border-amber-200 text-amber-800' : 'bg-red-50 border-red-200 text-red-700'}`}>
                      {l.framework.toUpperCase()} · {l.name} <b>{l.pct}%</b>
                    </span>
                  ))}
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}
