// Quality: ISO 9001 inspections + NCRs, Six Sigma figures (supabase/quality_v1.sql)

export const NCR_SOURCES: [string, string][] = [
  ['staff', 'Found by staff'], ['customer', 'Customer complaint'], ['service', 'Service visit'], ['supplier', 'Supplier / material'], ['audit', 'Internal audit'],
]
export const NCR_SOURCE_LABEL: Record<string, string> = { ...Object.fromEntries(NCR_SOURCES), inspection: 'Failed inspection' }
export const NCR_CATEGORIES: [string, string][] = [
  ['workmanship', 'Workmanship'], ['material', 'Material'], ['supplier', 'Supplier'], ['design', 'Design'], ['electrical', 'Electrical'],
  ['structural', 'Structural'], ['waterproofing', 'Waterproofing / leak'], ['documentation', 'Documentation'], ['safety', 'Safety'], ['other', 'Other'],
]
export const NCR_CATEGORY_LABEL: Record<string, string> = Object.fromEntries(NCR_CATEGORIES)
export const SEVERITY: Record<string, [string, string]> = {
  minor: ['Minor', 'bg-slate-100 text-slate-700'], major: ['Major', 'bg-amber-100 text-amber-800'], critical: ['Critical', 'bg-red-600 text-white'],
}
// Ishikawa 6M
export const CAUSES: [string, string][] = [
  ['man', 'Man (people, skill, training)'], ['method', 'Method (procedure, kit list)'], ['material', 'Material (parts, supplier)'],
  ['machine', 'Machine (tools, equipment)'], ['measurement', 'Measurement (testing, gauges)'], ['environment', 'Environment (site, weather)'],
]
export const CAUSE_LABEL: Record<string, string> = Object.fromEntries(CAUSES.map(([k, l]) => [k, l.split(' (')[0]]))
export const NCR_STATUS: Record<string, [string, string]> = {
  open: ['Open: find the root cause', 'bg-red-100 text-red-800'],
  action: ['Action in progress', 'bg-amber-100 text-amber-800'],
  verify: ['Waiting for verification', 'bg-blue-100 text-blue-800'],
  closed: ['Closed', 'bg-green-100 text-green-800'],
  cancelled: ['Cancelled', 'bg-slate-100 text-slate-500'],
}

export interface CheckItem { key: string; label: string; critical: boolean; result?: 'pass' | 'fail' | 'na'; note?: string | null }
export interface Inspection {
  id: string; project_id: string; stage_code: string; attempt: number; items: CheckItem[]; passed: boolean; checked: number; failed: number
  photos: string[]; notes: string | null; ncr_id: string | null; inspected_by_name: string | null; inspected_at: string
}
export interface Ncr {
  id: string; ncr_number: string; project_id: string | null; stage_code: string | null; source: string; category: string; severity: string
  description: string; containment: string | null; status: string; whys: string[]; root_cause: string | null; cause_category: string | null
  corrective_action: string | null; preventive_action: string | null; owner_id: string | null; owner_name?: string | null; due_date: string | null
  action_note: string | null; rework_cost: number; verified_by_name: string | null; verify_note: string | null; closed_at: string | null
  reopened: number; cancel_reason: string | null; raised_by: string | null; raised_by_name: string | null; created_at: string
  job?: string | null; customer?: string | null; stage_name?: string | null; overdue?: boolean; mine?: boolean
}

// Phone photos are large: shrink to 1600 px JPEG before upload
export async function shrinkPhoto(file: File): Promise<Blob> {
  if (!file.type.startsWith('image/')) return file
  try {
    const bmp = await createImageBitmap(file)
    const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height))
    const c = document.createElement('canvas'); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k)
    c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height)
    return await new Promise(r => c.toBlob(b => r(b ?? file), 'image/jpeg', 0.82))
  } catch { return file }
}
