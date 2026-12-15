import { format } from 'date-fns'

// When a leave / permission was applied, and for a permission how long before it starts (leave_applied_time_v1.sql).
// Under 2 hours (or after it started) is short notice.
export const SHORT_NOTICE_MIN = 120
export const appliedAt = (createdAt: string) => format(new Date(createdAt), 'dd MMM, hh:mm a')
export function permissionNoticeMin(l: { type: string; from_date: string; perm_from?: string | null; created_at: string }): number | null {
  if (l.type !== 'permission' || !l.perm_from) return null
  const start = Date.parse(`${l.from_date}T${l.perm_from.slice(0, 5)}:00+05:30`)
  return Math.floor((start - Date.parse(l.created_at)) / 60000)
}
export const minutesText = (m: number) => m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`
export function shortNotice(l: { type: string; from_date: string; perm_from?: string | null; created_at: string }): string | null {
  const m = permissionNoticeMin(l)
  if (m == null || m >= SHORT_NOTICE_MIN) return null
  return m < 0 ? 'applied after it started' : `only ${minutesText(m)} before it starts`
}
