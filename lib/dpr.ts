// Daily progress reports (supabase/dpr_v1.sql). Same rules as dpr_auto / dpr_needed / dpr_reviewer in the database.
const DESIG = /(office\s*(assistant|admin|executive)|project\s*manager|(^|[^a-z])accounts\s*manager|(^|[^a-z])(sr|senior|jr|junior)\.?\s*(admin\s*)?manager)/i

export const dprAuto = (role?: string | null, level?: string | null, designation?: string | null) =>
  role === 'task_manager' || role === 'employee' && (['senior', 'junior', 'project'].includes(level ?? '') || DESIG.test(designation ?? ''))

interface P { role?: string | null; allocation_level?: string | null; designation?: string | null; dpr_required?: boolean | null; dpr_reviews?: boolean | null; status?: string | null }

// Must write a daily report: the CEO's choice in User Management, else automatic
export const dprNeeded = (p?: P | null) =>
  !!p && (p.status ?? 'active') === 'active' && (p.dpr_required ?? dprAuto(p.role, p.allocation_level, p.designation))

// Reviews everyone's reports: the CEO always; others as the CEO chose, else admin manager / Sr Admin Manager
export const dprReviewAuto = (role?: string | null, level?: string | null) => role === 'task_manager' || (role === 'employee' && level === 'senior')
export const dprReviewer = (p?: P | null) =>
  !!p && (p.status ?? 'active') === 'active' && (p.role === 'admin' || (p.dpr_reviews ?? dprReviewAuto(p.role, p.allocation_level)))

// Today in India, as yyyy-mm-dd
export const istToday = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10)
export const addDays = (d: string, n: number) => {
  const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10)
}
// Reports are due by 8:00 PM IST
export const pastDeadline = (d: string) => Date.now() > new Date(d + 'T20:00:00+05:30').getTime()
