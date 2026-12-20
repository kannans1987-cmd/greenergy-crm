// Weighted forecast, KPIs and weekly review (supabase/pipeline_forecast_v1.sql) — labels and formatting only.

export const STAGES = ['enquiry', 'site_visit', 'visited', 'preparing', 'ceo', 'with_customer', 'accepted'] as const
export type Stage = typeof STAGES[number]

export const STAGE_LABEL: Record<string, string> = {
  enquiry: 'Enquiry', site_visit: 'Site visit planned', visited: 'Site visit done', preparing: 'Preparing quotation',
  ceo: 'CEO approval / approved', with_customer: 'With customer', accepted: 'Accepted (advance pending)',
  won: 'Won', lost: 'Lost',
}
export const SEGMENT_LABEL: Record<string, string> = { home: 'Home', ci: 'Commercial / industrial', agri: 'Agriculture' }

// ₹ in lakh for big numbers, full rupees for small ones
export const lakh = (n: number | null | undefined) => {
  if (n == null || !Number.isFinite(Number(n))) return '—'
  const v = Number(n)
  if (Math.abs(v) >= 10000000) return `₹${(v / 10000000).toFixed(2)} Cr`
  if (Math.abs(v) >= 100000) return `₹${(v / 100000).toFixed(2)} L`
  return '₹' + Math.round(v).toLocaleString('en-IN')
}
export const monthName = (d: string) => new Date(d + 'T00:00:00').toLocaleDateString('en-IN', { month: 'short', year: 'numeric' })
export const shortDate = (d: string | null) => d ? new Date(d.length === 10 ? d + 'T00:00:00' : d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : '—'

export interface DealRow {
  id: string; number: string; customer: string; status: string; stage: string; value: number; prob: number; weighted: number
  owner: string | null; close: string | null; slips: number; follow_up: string | null; days_in_stage: number; idle_days: number
  hot: boolean; grade: string | null
  days_overdue?: number; reason?: string | null; note?: string | null; lost_at?: string; lost_by?: string | null
  job_number?: string | null; won_at?: string
}
