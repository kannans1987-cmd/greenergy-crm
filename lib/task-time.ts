// Working hours on tasks (task_schedule_v1.sql)

// "09:00:00" → "9:00 AM"
export function timeText(t?: string | null) {
  if (!t) return ''
  const [h, m] = t.split(':').map(Number)
  if (!Number.isFinite(h)) return ''
  return `${h % 12 || 12}:${String(m || 0).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`
}

// "9:00 AM – 1:30 PM", or "from 9:00 AM" without an end
export const timeRange = (s?: string | null, e?: string | null) => (s ? (e ? `${timeText(s)} – ${timeText(e)}` : `from ${timeText(s)}`) : '')

// Two windows on the same day overlap (a task with no end is treated as one hour long)
const mins = (t: string) => { const [h, m] = t.split(':').map(Number); return h * 60 + (m || 0) }
export function overlaps(a: { start_time?: string | null; end_time?: string | null }, b: { start_time?: string | null; end_time?: string | null }) {
  if (!a.start_time || !b.start_time) return false
  const as = mins(a.start_time), ae = a.end_time ? mins(a.end_time) : as + 60
  const bs = mins(b.start_time), be = b.end_time ? mins(b.end_time) : bs + 60
  return as < be && bs < ae
}
