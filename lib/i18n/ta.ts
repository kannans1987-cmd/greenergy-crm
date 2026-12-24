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
import { ERRORS, ERROR_PATTERNS } from './ta/errors'

export const TA: Record<string, string> = {
  ...COMMON, ...DASHBOARD, ...TASKS, ...ATTENDANCE, ...LEAVE, ...DPR, ...PROFILE, ...ERRORS,
}

// [English pattern, Tamil replacement with $1, $2…] for text that has names or numbers inside
export const TA_PATTERNS: [RegExp, string][] = [...COMMON_PATTERNS, ...ERROR_PATTERNS]
