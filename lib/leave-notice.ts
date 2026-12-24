import { format, type Locale } from 'date-fns'

type Tr = (text: string, vars?: Record<string, string | number>) => string
const en: Tr = (s, v) => v ? s.replace(/\{(\w+)\}/g, (m, k) => (k in v ? String(v[k]) : m)) : s

// When a leave / permission was applied, and for a permission how long before it starts (leave_applied_time_v1.sql).
// Under 2 hours (or after it started) is short notice.
export const SHORT_NOTICE_MIN = 120
// clock: from useI18n(), so the time reads "காலை 9:10" in Tamil
export const appliedAt = (createdAt: string, locale?: Locale, clock?: (at: Date, opts?: { pad?: boolean }) => string) =>
  clock ? `${format(new Date(createdAt), 'dd MMM', { locale })}, ${clock(new Date(createdAt), { pad: true })}` : format(new Date(createdAt), 'dd MMM, hh:mm a', { locale })
export function permissionNoticeMin(l: { type: string; from_date: string; perm_from?: string | null; created_at: string }): number | null {
  if (l.type !== 'permission' || !l.perm_from) return null
  const start = Date.parse(`${l.from_date}T${l.perm_from.slice(0, 5)}:00+05:30`)
  return Math.floor((start - Date.parse(l.created_at)) / 60000)
}
export const minutesText = (m: number, t: Tr = en) => m < 60 ? t('{n} min', { n: m }) : `${t('{n} h', { n: Math.floor(m / 60) })}${m % 60 ? ` ${t('{n} min', { n: m % 60 })}` : ''}`
export function shortNotice(l: { type: string; from_date: string; perm_from?: string | null; created_at: string }, t: Tr = en): string | null {
  const m = permissionNoticeMin(l)
  if (m == null || m >= SHORT_NOTICE_MIN) return null
  return m < 0 ? t('applied after it started') : t('only {time} before it starts', { time: minutesText(m, t) })
}
