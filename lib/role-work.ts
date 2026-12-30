// Key-role checklists (supabase/role_work_v1.sql). Same automatic rule as work_role_auto in the database.
export type WorkRole = 'sr_admin' | 'jr_admin' | 'project_manager' | 'office_assistant' | 'accounts_manager'
export const ROLE_LABEL: Record<WorkRole, string> = {
  sr_admin: 'Sr Admin cum Accounts Manager', jr_admin: 'Jr Admin Manager', project_manager: 'Project Manager', office_assistant: 'Office Assistant',
  accounts_manager: 'Accounts Manager',
}
export const ROLES = Object.keys(ROLE_LABEL) as WorkRole[]
export const REVIEWER_LABEL: Record<string, string> = {
  ceo: 'CEO', super_admin: 'Super admin', ceo_super: 'CEO & Super admin', auditor: 'Auditor',
  sr_admin: 'Sr Admin', project_manager: 'Project manager', jr_admin: 'Jr Admin',
}
export const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

export function workRoleAuto(role?: string | null, level?: string | null, designation?: string | null): WorkRole | null {
  if (!['employee', 'task_manager'].includes(role ?? '')) return null
  const d = designation ?? ''
  if (/office\s*(assistant|admin|executive)/i.test(d)) return 'office_assistant'
  if (level === 'project' || /project\s*manager/i.test(d)) return 'project_manager'
  if (level === 'senior' || /(^|[^a-z])(sr|senior)\.?\s*(admin|accounts?)/i.test(d)) return 'sr_admin'
  if (level === 'junior' || /(^|[^a-z])(jr|junior)\.?\s*admin/i.test(d)) return 'jr_admin'
  if (/(^|[^a-z])accounts\s*manager/i.test(d)) return 'accounts_manager'   // accounts_manager_v1.sql
  return null
}

// Sidebar: show "Role Checklist" to people with a role, reviewers, auditors and the CEO
export function roleWorkVisible(p: { id?: string; role?: string | null; allocation_level?: string | null; designation?: string | null } | null,
                                people: Record<string, string> | null | undefined) {
  if (!p) return false
  if (p.role === 'admin' || /audit/i.test(p.designation ?? '')) return true
  const ov = p.id ? people?.[p.id] : undefined
  if (ov === 'none') return false
  return !!(ov && ov !== 'auto' ? ov : workRoleAuto(p.role, p.allocation_level, p.designation))
}
