// Continuous improvement: Kaizen (PDCA), RACI and Theory of Constraints (supabase/improve_v1.sql)

export const KZ_AREAS: [string, string][] = [
  ['project', 'Site / installation'], ['sales', 'Sales'], ['store', 'Store & purchase'], ['quality', 'Quality'],
  ['service', 'Service'], ['office', 'Office & accounts'], ['safety', 'Safety'], ['other', 'Other'],
]
export const KZ_AREA_LABEL: Record<string, string> = Object.fromEntries(KZ_AREAS)
export const KZ_BENEFITS: [string, string][] = [
  ['time', 'Saves time'], ['cost', 'Saves money'], ['quality', 'Fewer mistakes'], ['safety', 'Safer'], ['customer', 'Happier customers'], ['other', 'Other'],
]
export const KZ_BENEFIT_LABEL: Record<string, string> = Object.fromEntries(KZ_BENEFITS)
export const KZ_STATUS: Record<string, [string, string]> = {
  submitted: ['New: waiting for review', 'bg-violet-100 text-violet-800'],
  plan:      ['Plan', 'bg-blue-100 text-blue-800'],
  do:        ['Do: being tried', 'bg-amber-100 text-amber-800'],
  check:     ['Check: did it work?', 'bg-cyan-100 text-cyan-800'],
  done:      ['Done: now the standard', 'bg-green-100 text-green-800'],
  rejected:  ['Not taken up', 'bg-slate-100 text-slate-500'],
  parked:    ['Kept for later', 'bg-slate-100 text-slate-600'],
}
export const FOCUS_STEPS: [string, string, string][] = [
  ['exploit', '2. Exploit', 'Get more out of the constraint with what you already have: no idle time, no waiting for papers or material, do it right first time, do the most valuable work first.'],
  ['subordinate', '3. Subordinate', 'Make everything else serve the constraint: do not push in more work than it can finish (the "rope"), prepare work for it in advance, keep a small buffer ready in front of it.'],
  ['elevate', '4. Elevate', 'Only after steps 2–3: add capacity: another person, a tool, a vendor, training, overtime, a different method.'],
]
export const FOCUS_LABEL: Record<string, string> = Object.fromEntries(FOCUS_STEPS.map(([k, l]) => [k, l]))
export const LANE_LABEL: Record<string, string> = { sales: 'Sales funnel', delivery: 'Job delivery', subsidy: 'Subsidy' }

export const RACI_LETTERS: Record<string, [string, string, string]> = {
  R: ['Responsible', 'does the work', 'bg-blue-600 text-white'],
  A: ['Accountable', 'answers for it; only one', 'bg-red-600 text-white'],
  C: ['Consulted', 'asked before', 'bg-amber-200 text-amber-900'],
  I: ['Informed', 'told after', 'bg-slate-200 text-slate-700'],
}
export const RACI_ISSUE: Record<string, string> = {
  no_a: 'Nobody is accountable (A)', many_a: 'More than one A: only one person can answer for it',
  no_r: 'Nobody does the work (R)', old_position: 'Uses a position that no longer exists',
}

export interface Kaizen {
  id: string; kz_number: string; title: string; problem: string; proposal: string; area: string; benefit: string; est_saving: number; effort: string
  toc_ref: string | null; focus_step: string | null; ncr_id: string | null; ncr_number: string | null; status: string; cycle: number
  owner_id: string | null; owner_name: string | null; due_date: string | null; plan_note: string | null; do_note: string | null; check_note: string | null
  effective: boolean | null; actual_saving: number | null; standard_note: string | null; decision_note: string | null; decided_by_name: string | null
  raised_by: string | null; raised_by_name: string | null; created_at: string; done_at: string | null
  votes: number; my_vote: boolean; mine: boolean; overdue: boolean
}
export interface RaciPosition { key: string; label: string; match?: string; level?: string; ceo?: boolean; holders?: string[] }
export interface RaciProcess { id: string; code: string; name: string; area: string; note: string | null; sort_order: number; active: boolean; cells: Record<string, string>; issues: string[]; mine: string[] }
export interface TocStage {
  lane: string; code: string; name: string; ord: number; wip: number; blocked: number; total_days: number; avg_age: number | null; max_age: number | null
  value: number; done: number; arrived: number; per_week: number; queue_days: number | null; growing: boolean; constraints: number; ncrs: number
  items: { id: string; ref: string | null; who: string | null; age: number; blocked?: boolean; kind: 'job' | 'quote' }[]
}
