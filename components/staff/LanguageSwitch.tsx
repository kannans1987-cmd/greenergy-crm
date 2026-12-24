'use client'

import { Languages } from 'lucide-react'
import { useLang, type Lang } from '@/lib/i18n'

const OPTIONS: { value: Lang; label: string }[] = [
  { value: 'en', label: 'English' },
  { value: 'ta', label: 'தமிழ்' },
]

// English / தமிழ் toggle. Each option is written in its own language so anyone can find theirs.
export default function LanguageSwitch({ dark = false, compact = false }: { dark?: boolean; compact?: boolean }) {
  const { lang, setLang } = useLang()
  if (compact) {
    const next = lang === 'en' ? 'ta' : 'en'
    return (
      <button onClick={() => setLang(next)} title={next === 'ta' ? 'தமிழுக்கு மாற்று' : 'Switch to English'}
        className={`grid place-items-center w-9 h-9 rounded-xl text-[11px] font-bold ${dark ? 'bg-white/[0.06] text-slate-200 hover:bg-white/10' : 'bg-slate-100 text-slate-700'}`}>
        {next === 'ta' ? 'த' : 'EN'}
      </button>
    )
  }
  return (
    <div role="radiogroup" aria-label="Language / மொழி"
      className={`inline-flex items-center gap-0.5 rounded-xl p-0.5 text-[12px] font-semibold ${dark ? 'bg-white/[0.06] ring-1 ring-white/10' : 'bg-slate-100 ring-1 ring-slate-200'}`}>
      <Languages size={14} className={`mx-1.5 ${dark ? 'text-slate-400' : 'text-slate-500'}`} aria-hidden />
      {OPTIONS.map(o => {
        const on = lang === o.value
        return (
          <button key={o.value} role="radio" aria-checked={on} onClick={() => setLang(o.value)} lang={o.value}
            className={`rounded-lg px-2.5 py-1 transition ${on
              ? 'bg-gradient-to-br from-emerald-400 to-teal-500 text-white shadow'
              : dark ? 'text-slate-300 hover:text-white' : 'text-slate-600 hover:text-slate-900'}`}>
            {o.label}
          </button>
        )
      })}
    </div>
  )
}
