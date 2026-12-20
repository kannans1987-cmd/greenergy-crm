// Last Planner System + Critical Path Method (supabase/planning_v1.sql)

export const CONSTRAINT_KINDS: [string, string][] = [
  ['material', 'Material'], ['design', 'Design / drawing'], ['approval', 'DISCOM / govt approval'], ['payment', 'Customer payment'],
  ['customer', 'Customer / site access'], ['manpower', 'Manpower'], ['equipment', 'Tools / equipment'], ['site', 'Site not ready'],
  ['information', 'Information'], ['other', 'Other'],
]
export const CONSTRAINT_LABEL: Record<string, string> = Object.fromEntries(CONSTRAINT_KINDS)

// Reasons a promise was not kept (the Last Planner "reasons for non-completion")
export const REASONS: [string, string][] = [
  ['material', 'Material not there'], ['previous_work', 'Previous work not finished'], ['manpower', 'People not available'],
  ['equipment', 'Tools / vehicle'], ['weather', 'Weather'], ['customer', 'Customer / site access'], ['approval', 'Approval / inspection'],
  ['design', 'Design / information'], ['payment', 'Payment not received'], ['priority_change', 'Priority changed'], ['other', 'Other'],
]
export const REASON_LABEL: Record<string, string> = Object.fromEntries(REASONS)

export interface CpmStage {
  code: string; name: string; phase: string; status: string; subsidy: boolean; dur: number; base_dur: number; custom: boolean
  deps: string[]; es: string; ef: string; ls: string; lf: string; float: number | null; critical: boolean
  planned: string | null; actual: string | null; slip: number | null
}
export interface Constraint {
  id: string; project_id: string; stage_code: string | null; kind: string; description: string; owner_id: string | null; owner_name?: string | null
  need_by: string | null; status: 'open' | 'cleared'; created_by_name: string | null; created_at: string
  cleared_at: string | null; cleared_by_name: string | null; clear_note: string | null
}
export interface Cpm {
  project_id: string; start: string; finish: string; target: string | null; forecast_commissioning: string | null; days_late: number | null
  stages: CpmStage[]; critical: string[]; can_plan: boolean; constraints: Constraint[]
}
export interface Commitment {
  id: string; week_start: string; day: string; project_id: string | null; stage_code: string | null; description: string
  owner_id: string; crew: string[]; status: 'planned' | 'done' | 'not_done'; reason: string | null; reason_note: string | null
  owner_name: string; crew_names: string[]; job: string | null; customer: string | null; stage_name: string | null; closed_by_name: string | null
}

// "2026-12-21" → "Mon 21 Dec"
export const dayLabel = (iso: string) => new Date(iso + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })
export const shortDay = (iso: string | null) => (iso ? new Date(iso + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : '—')
export const addDays = (iso: string, n: number) => {
  const d = new Date(iso + 'T00:00:00'); d.setDate(d.getDate() + n)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
export const ppcTone = (pct: number | null | undefined, target: number) =>
  pct == null ? 'text-slate-400' : pct >= target ? 'text-green-700' : pct >= target - 20 ? 'text-amber-700' : 'text-red-700'
