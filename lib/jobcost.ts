// Job costing + Earned Value Management (supabase/jobcost_v1.sql). Money is in rupees before GST.

export type CostCategory = 'material' | 'labour' | 'transport' | 'subcontract' | 'liaison' | 'other'
export const COST_CATEGORIES: [CostCategory, string][] = [
  ['material', 'Material'], ['labour', 'Labour (paid outside attendance)'], ['transport', 'Transport'],
  ['subcontract', 'Subcontract / civil'], ['liaison', 'DISCOM / liaison fees'], ['other', 'Other'],
]
export const CATEGORY_LABEL: Record<string, string> = {
  material: 'Material', labour: 'Labour', transport: 'Transport', subcontract: 'Subcontract', liaison: 'DISCOM / liaison', other: 'Other',
}

export interface CostLine {
  id: string; project_id: string; category: CostCategory; description: string; qty: number; unit: string | null; rate: number; amount: number
  cost_date: string; vendor: string | null; bill_ref: string | null; entered_by_name: string | null; created_at: string
  voided_at: string | null; voided_by_name: string | null; void_reason: string | null
}

export interface JobSummary {
  project_id: string; project_number: string | null; job_number: string | null; name: string; customer_name: string | null; status: string
  capacity_kwp: number | null; start_date: string | null; target: string | null; completed_on: string | null
  revenue: number; bac: number; bac_source: 'costing' | 'estimate' | 'manual'; budget_note: string | null; planned: Record<string, number>
  ac: number; by_category: Record<string, number>; labour: { hours: number; cost: number; people: number }
  pct_complete: number; pct_planned: number; ev: number; pv: number; cpi: number | null; spi: number | null
  cv: number; sv: number; eac: number; etc: number; vac: number
  planned_margin: number; planned_margin_pct: number | null; forecast_margin: number; forecast_margin_pct: number | null
  per_kw_cost: number | null; flag: 'ok' | 'no_costs' | 'over_budget' | 'behind' | 'loss'
}

export const FLAG: Record<JobSummary['flag'], [string, string]> = {
  ok:          ['On track', 'bg-green-100 text-green-800'],
  no_costs:    ['No costs entered', 'bg-slate-100 text-slate-700'],
  over_budget: ['Over budget', 'bg-red-100 text-red-800'],
  behind:      ['Behind plan', 'bg-amber-100 text-amber-800'],
  loss:        ['Heading for a loss', 'bg-red-600 text-white'],
}
export const BAC_SOURCE: Record<JobSummary['bac_source'], string> = {
  costing: 'from the quotation costing', estimate: 'estimated from the target margin (no costing)', manual: 'set by the CEO',
}

// CPI / SPI colour: 1 or more is good, slightly below is a warning, well below is bad
export const indexTone = (v: number | null, warn = 0.95) =>
  v == null ? 'text-slate-400' : v >= 1 ? 'text-green-700' : v >= warn ? 'text-amber-700' : 'text-red-700'
export const fmtIndex = (v: number | null) => (v == null ? '—' : v.toFixed(2))
