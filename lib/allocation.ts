// Work allocation levels (supabase/allocation_levels_v1.sql, project_manager_v1.sql). The database enforces the same rules.
//   senior  — "Sr Admin Manager": allocates work to anyone in the organisation
//   junior  — "Jr Admin Manager": allocates work to anyone except a Sr Admin Manager
//   project — "Project Manager": allocates work to site crew, Jr Admin Managers and people ticked "PM's team" (never a Sr) (pm_team_v1.sql)
//   bdm     — "Business Development Manager": allocates work to the sales team (by designation) and themselves (bdm_v1.sql)
export type AllocationLevel = 'senior' | 'junior' | 'project' | 'bdm' | null | undefined
export const LEVEL_TITLE: Record<'senior' | 'junior' | 'project' | 'bdm', string> = {
  senior: 'Sr Admin Manager', junior: 'Jr Admin Manager', project: 'Project Manager', bdm: 'Business Development Manager',
}
export const LEVELS = ['senior', 'junior', 'project', 'bdm'] as const
export const isLevel = (v: unknown): v is 'senior' | 'junior' | 'project' | 'bdm' => typeof v === 'string' && (LEVELS as readonly string[]).includes(v)

interface Person { id: string; role?: string | null; allocation_level?: AllocationLevel; status?: string | null; designation?: string | null; bdm_team?: boolean | null; pm_team?: boolean | null }

const isMgr = (role?: string | null) => role === 'admin' || role === 'task_manager'
// Site crew, by designation (same rule as is_field_crew in the database, pm_team_v1.sql)
export const isFieldCrew = (designation?: string | null) => /technician|helper|electrician|wire ?man|installer|fitter|welder|plumber|site ?(engineer|supervisor)/i.test(designation ?? '')
// Sales team, by designation (same rule as is_sales_staff in the database)
export const isSalesStaff = (designation?: string | null) => /sales|business\s*dev|\bbde\b|marketing|tele\s*-?\s*call|customer\s*relation/i.test(designation ?? '')

export const canAllocate = (role?: string | null, level?: AllocationLevel) => isMgr(role) || isLevel(level)

// The people this person may give work to. `selfId` lets a Project Manager keep work for themselves.
export function allocatable<T extends Person>(people: T[], role?: string | null, level?: AllocationLevel, selfId?: string | null): T[] {
  if (!canAllocate(role, level)) return []
  return people.filter(p => {
    if ((p.status ?? 'active') !== 'active') return false
    if (isMgr(role) || level === 'senior') return true
    const pSenior = p.role === 'employee' && p.allocation_level === 'senior'
    if (level === 'project') {
      return p.id === selfId || (p.role === 'employee' && !pSenior && (p.allocation_level === 'junior' || !!p.pm_team || isFieldCrew(p.designation)))
    }
    // bdm_team_v1.sql: anyone the CEO ticked "BDM's team" (never a Sr)
    if (level === 'bdm') return p.id === selfId || (p.role === 'employee' && ((!!p.bdm_team && !pSenior) || (!p.allocation_level && isSalesStaff(p.designation))))
    return !pSenior
  })
}

// "Sr Admin Manager", "Project Manager", "Admin manager", "Staff" … for lists
export function personTitle(p: { role?: string | null; allocation_level?: AllocationLevel; designation?: string | null }, roleLabels: Record<string, string>) {
  if (p.role === 'employee' && isLevel(p.allocation_level)) return LEVEL_TITLE[p.allocation_level]
  if (p.role === 'employee' && p.designation) return p.designation
  return roleLabels[p.role ?? ''] ?? p.role ?? ''
}

export const ALLOCATION_RULE = {
  senior: 'Can allocate work to anyone in the organisation.',
  junior: 'Can allocate work to anyone except a Sr Admin Manager.',
  project: 'Can allocate work to Solar Technicians, Helpers, Electricians and other site crew, Jr Admin Managers, and people the CEO ticked "PM\'s team" (not a Sr Admin Manager).',
  bdm: 'Can allocate work to the sales team (Sales Executive, BDE, Marketing, Telecaller …), to people the CEO ticked "BDM\'s team", and to themselves.',
}
