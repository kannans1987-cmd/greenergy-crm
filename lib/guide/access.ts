// Greenergy Guide: who may use it, and as which role. Server only.
import { createClient } from '@/lib/supabase/server'
import { guideRole, GUIDE_ROLE_TITLE, type GuideRole } from './role'

export interface GuideUser { id: string; name: string; role: GuideRole; roleTitle: string; seesDrafts: boolean }

// Who sees the Guide: every active staff member by default. To limit it again, set GUIDE_PILOT_EMAILS in Vercel
// to a comma-separated list of staff emails (the CEO and Super Admin always see it).
function inPilot(email: string | null, isAdmin: boolean) {
  const list = (process.env.GUIDE_PILOT_EMAILS ?? '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean)
  if (!list.length) return true
  return list.includes('all') || isAdmin || (!!email && list.includes(email.toLowerCase()))
}

export async function guideUser(): Promise<{ supabase: Awaited<ReturnType<typeof createClient>>; user: GuideUser } | { status: number; error: string }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { status: 401, error: 'Unauthorized' }
  const { data: p } = await supabase.from('profiles').select('*').eq('id', user.id).single()
  if (!p || p.status !== 'active') return { status: 403, error: 'Your staff account is not active.' }
  const isAdmin = p.role === 'admin'
  if (!inPilot(p.email ?? user.email ?? null, isAdmin)) return { status: 403, error: 'The Guide is not switched on for you yet.' }
  const { data: rw } = await supabase.from('business_settings').select('data').eq('key', 'role_work').maybeSingle()
  const role = guideRole(p, (rw?.data as { people?: Record<string, string> } | null)?.people)
  const roleTitle = role === 'staff' && p.designation ? p.designation : GUIDE_ROLE_TITLE[role]
  return { supabase, user: { id: p.id, name: p.full_name, role, roleTitle, seesDrafts: isAdmin } }
}
