// Quotation work as task-like items for Tasks (list and Flow): the three people given an enquiry in
// "Work allocation" (quotation_allocation_v1.sql) and who gave it (quotation_work_v1.sql).
// Each part's status follows the quotation's stage; it is updated on the quotation, not here.
import { STATUS_LABELS } from '@/lib/workflow'

export interface QuotationWorkItem {
  id: string
  kind: 'site_visit' | 'prepare' | 'follow_up'
  kindLabel: string
  link: string
  title: string
  description: string | null
  priority: string
  status: string          // pending · in_progress · review · completed · cancelled (as tasks)
  due_date: string | null
  created_at: string | null
  completed_at: string | null
  assigned_to: string | null
  assigned_by: string | null
  projects: null
  assignee: { full_name: string } | null
  assigner: { full_name: string } | null
  stageLabel: string
  waitingNote?: string
}

type Q = Record<string, unknown> & { id: string; status: string }

const EARLY = ['new', 'sales_review', 'site_details_pending', 'site_visit_scheduled', 'technical_review']
const WORKING = ['site_visit_done', 'drafted', 'more_info_requested', 'rejected']
const FOLLOW = ['approved', 'sent_to_customer', 'customer_accepted', 'advance_pending']
// IST date of a timestamp
const istDate = (t: unknown) => (t ? new Date(new Date(String(t)).getTime() + 330 * 60000).toISOString().slice(0, 10) : null)
const str = (v: unknown) => (v == null || v === '' ? null : String(v))

export function quotationWork(qs: Q[], names: Map<string, string>): QuotationWorkItem[] {
  const out: QuotationWorkItem[] = []
  const person = (id: string | null) => (id ? { full_name: names.get(id) ?? 'Staff' } : null)
  for (const q of qs) {
    const s = q.status
    const who = [q.customer_name, q.city].filter(Boolean).join(', ')
    const description = [q.quotation_number, q.mobile].filter(Boolean).join(' · ') || null
    const priority = q.lead_temperature === 'hot' ? 'high' : q.lead_temperature === 'cold' ? 'low' : 'medium'
    const base = { link: `/staff/quotations/${q.id}`, description, priority, projects: null, stageLabel: STATUS_LABELS[s] ?? s }
    const add = (kind: QuotationWorkItem['kind'], kindLabel: string, to: unknown, by: unknown, at: unknown,
                 status: string, due: string | null, done: unknown, waitingNote?: string) => {
      const assigned_to = str(to)
      if (!assigned_to) return
      const assigned_by = str(by)
      out.push({ ...base, id: `q:${q.id}:${kind}`, kind, kindLabel, title: `${kindLabel} · ${who || 'Customer'}`, status,
        due_date: due, created_at: str(at) ?? str(q.created_at), completed_at: status === 'completed' ? str(done) : null,
        assigned_to, assigned_by, assignee: person(assigned_to), assigner: assigned_by ? person(assigned_by) : null, waitingNote })
    }
    const lost = s === 'cancelled'

    // 1. Site visit & customer meeting
    add('site_visit', 'Site visit', q.assigned_engineer_id, q.engineer_given_by, q.engineer_given_at,
      lost ? 'cancelled' : q.site_visit_done_at || !EARLY.includes(s) ? 'completed' : q.site_visit_at ? 'in_progress' : 'pending',
      istDate(q.site_visit_at), q.site_visit_done_at ?? q.updated_at,
      !q.site_visit_at && EARLY.includes(s) && !lost ? 'No visit date yet' : undefined)

    // 2. Prepare the quotation (until the CEO approves it)
    add('prepare', 'Prepare quotation', q.assigned_sales_id, q.sales_given_by, q.sales_given_at,
      lost ? 'cancelled' : s === 'owner_approval_pending' ? 'review' : FOLLOW.includes(s) || s === 'project_created' ? 'completed'
        : WORKING.includes(s) ? 'in_progress' : 'pending',
      null, q.approved_at ?? q.updated_at,
      s === 'owner_approval_pending' ? 'Waiting for CEO approval' : s === 'rejected' || s === 'more_info_requested' ? 'CEO asked for changes' : undefined)

    // 3. Customer follow-up (starts once the CEO approves)
    add('follow_up', 'Customer follow-up', q.follow_up_manager_id, q.follow_up_given_by, q.follow_up_given_at,
      lost ? 'cancelled' : s === 'project_created' ? 'completed' : FOLLOW.includes(s) && s !== 'approved' ? 'in_progress' : 'pending',
      FOLLOW.includes(s) ? str(q.next_follow_up_date)?.slice(0, 10) ?? null : null, q.updated_at,
      !FOLLOW.includes(s) && !lost && s !== 'project_created' ? 'Starts once the CEO approves the quotation' : undefined)
  }
  return out
}
