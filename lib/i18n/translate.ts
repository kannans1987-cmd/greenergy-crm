// The translator itself, shared by the browser (lib/i18n.tsx) and server-rendered pages (lib/i18n/server.ts).
import { ta as dfTa, enIN as dfEn } from 'date-fns/locale'
import type { Locale } from 'date-fns'
import { TA, TA_PATTERNS } from './ta'
import type { Lang } from './lang'

export type Vars = Record<string, string | number>
export type T = (text: string, vars?: Vars) => string

const missing = new Set<string>()

const fill = (s: string, vars?: Vars) => vars ? s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m)) : s

// English keys write plurals as "day(s)": after filling, "1 day(s)" → "1 day", "3 day(s)" → "3 days"
const plural = (s: string) => s.includes('(s)') ? s.replace(/(\d+(?:\.\d+)?)(\D*?)\(s\)/g, (_, n, mid) => `${n}${mid}${Number(n) === 1 ? '' : 's'}`) : s

export function translate(lang: Lang, text: string, vars?: Vars): string {
  if (lang === 'en' || !text) return plural(fill(text, vars))
  const hit = TA[text]
  if (hit !== undefined) return fill(hit, vars)
  // messages with names or numbers in them (mostly from the database)
  // ($t1 in the Tamil = translate what group 1 caught, e.g. a milestone name)
  for (const [re, out] of TA_PATTERNS) {
    const m = re.exec(text)
    if (m) return out.replace(/\$(t?)(\d)/g, (_, tr, i) => (tr ? translate(lang, m[+i] ?? '') : m[+i] ?? ''))
  }
  // In development, window.__crmMissingTamil lists English shown without Tamil yet
  if (process.env.NODE_ENV !== 'production' && typeof window !== 'undefined' && /[a-z]/i.test(text) && !missing.has(text)) {
    missing.add(text)
    ;(window as unknown as { __crmMissingTamil?: string[] }).__crmMissingTamil = Array.from(missing)
  }
  return plural(fill(text, vars))
}

export const intlLocale = (lang: Lang) => (lang === 'ta' ? 'ta-IN' : 'en-IN')
export const dateFnsLocale = (lang: Lang): Locale => (lang === 'ta' ? dfTa : dfEn)
