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

// Clock times. English "9:10 AM". Tamil the everyday way, the part of the day first: "காலை 9:10".
// (Intl's ta-IN still prints AM/PM, and date-fns prints the formal முற்பகல் / பிற்பகல் after the time.)
//   காலை 4:00–11:59 · மதியம் 12:00–15:59 · மாலை 16:00–18:59 · இரவு 19:00–3:59
const TA_PERIOD = (h: number) => (h >= 4 && h < 12 ? 'காலை' : h >= 12 && h < 16 ? 'மதியம்' : h >= 16 && h < 19 ? 'மாலை' : 'இரவு')
/** A clock time from a Date (the device's time zone), an ISO time string, "HH:mm[:ss]" or minutes after midnight */
export function clockText(lang: Lang, at: Date | string | number | null | undefined, opts?: { pad?: boolean }): string {
  if (at === null || at === undefined || at === '') return ''
  let h: number, m: number
  if (typeof at === 'number') { const x = ((Math.round(at) % 1440) + 1440) % 1440; h = Math.floor(x / 60); m = x % 60 }
  else if (typeof at === 'string' && /^\d{1,2}:\d{2}(:\d{2})?$/.test(at)) { [h, m] = at.split(':').map(Number) }
  else { const d = at instanceof Date ? at : new Date(at); if (isNaN(d.getTime())) return ''; h = d.getHours(); m = d.getMinutes() }
  const h12 = h % 12 || 12
  const mm = String(m).padStart(2, '0')
  if (lang === 'ta') return `${TA_PERIOD(h)} ${h12}:${mm}`
  return `${opts?.pad ? String(h12).padStart(2, '0') : h12}:${mm} ${h < 12 ? 'AM' : 'PM'}`
}

export const intlLocale = (lang: Lang) => (lang === 'ta' ? 'ta-IN' : 'en-IN')
export const dateFnsLocale = (lang: Lang): Locale => (lang === 'ta' ? dfTa : dfEn)
