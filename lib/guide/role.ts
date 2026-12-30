// Greenergy Guide: which role guide a person follows (docs/chatbot-phase0-report.md §4).
// Worked out from the database only, never from anything the browser sends.
import { isFieldCrew, isSalesStaff } from '@/lib/allocation'
import { workRoleAuto, type WorkRole } from '@/lib/role-work'

export type GuideRole = 'ceo' | 'super_admin' | 'admin_manager' | 'sr_admin' | 'jr_admin' | 'project_manager'
  | 'accounts_manager' | 'bdm' | 'office_assistant' | 'field_crew' | 'sales_staff' | 'intern' | 'staff'

export const KEY_ROLES: GuideRole[] = ['sr_admin', 'jr_admin', 'project_manager', 'office_assistant', 'accounts_manager']

export const GUIDE_ROLE_TITLE: Record<GuideRole, string> = {
  ceo: 'CEO', super_admin: 'Super Admin', admin_manager: 'Admin manager', sr_admin: 'Sr Admin Manager',
  jr_admin: 'Jr Admin Manager', project_manager: 'Project Manager', bdm: 'Business Development Manager',
  office_assistant: 'Office Assistant', accounts_manager: 'Accounts Manager', field_crew: 'Site crew', sales_staff: 'Sales staff', intern: 'Intern', staff: 'Staff',
}

export interface GuideProfile {
  id: string; role: string | null; super_admin?: boolean | null; allocation_level?: string | null
  designation?: string | null; intern?: boolean | null
}

/** people = business_settings 'role_work' .people (the CEO's choice of Role Checklist per person; 'auto' / 'none') */
export function guideRole(p: GuideProfile, people?: Record<string, string> | null): GuideRole {
  if (p.role === 'admin') return p.super_admin ? 'super_admin' : 'ceo'
  if (p.role === 'task_manager') return 'admin_manager'
  const chosen = people?.[p.id]
  const work: WorkRole | null = chosen && chosen !== 'auto' && chosen !== 'none'
    ? chosen as WorkRole
    : chosen === 'none' ? null : workRoleAuto(p.role, p.allocation_level, p.designation)
  if (work) return work
  if (p.allocation_level === 'bdm') return 'bdm'
  if (p.intern) return 'intern'
  if (isFieldCrew(p.designation)) return 'field_crew'
  if (isSalesStaff(p.designation)) return 'sales_staff'
  return 'staff'
}
