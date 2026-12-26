// Tamil for the staff portal (lib/i18n.tsx). Key = the English text exactly as it is in the code.
// Everyday Tamil: work words staff already say in English (Task, Job Card, Inverter, kW, Quotation…)
// stay in English. Keep {placeholders} as they are. A missing line simply shows the English.
// In development, window.__crmMissingTamil lists English text shown on screen without Tamil yet.
import { COMMON, COMMON_PATTERNS } from './ta/common'
import { DASHBOARD } from './ta/dashboard'
import { TASKS } from './ta/tasks'
import { ATTENDANCE } from './ta/attendance'
import { LEAVE } from './ta/leave'
import { DPR } from './ta/daily-report'
import { PROFILE } from './ta/profile'
import { WORK_1 } from './ta/work-1'
import { WORK_2 } from './ta/work-2'
import { WORK_3 } from './ta/work-3'
import { WORK_4 } from './ta/work-4'
import { MILESTONES, MILESTONE_PATTERNS } from './ta/milestones'
import { MANAGE_1 } from './ta/manage-1'
import { MANAGE_2 } from './ta/manage-2'
import { MANAGE_3 } from './ta/manage-3'
import { ERRORS, ERROR_PATTERNS } from './ta/errors'
import { GUIDE } from './ta/guide'
import { VEHICLE, VEHICLE_PATTERNS } from './ta/vehicle'

export const TA: Record<string, string> = {
  ...COMMON, ...DASHBOARD, ...TASKS, ...ATTENDANCE, ...LEAVE, ...DPR, ...PROFILE,
  ...WORK_1, ...WORK_2, ...WORK_3, ...WORK_4, ...MILESTONES, ...MANAGE_1, ...MANAGE_2, ...MANAGE_3, ...ERRORS, ...GUIDE, ...VEHICLE,
}

// [English pattern, Tamil replacement with $1, $2…] for text that has names or numbers inside
export const TA_PATTERNS: [RegExp, string][] = [...COMMON_PATTERNS, ...MILESTONE_PATTERNS, ...ERROR_PATTERNS, ...VEHICLE_PATTERNS]
