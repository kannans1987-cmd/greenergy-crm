import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'

// Lists active staff profiles, used by assignment dropdowns (e.g. quotation
// sales/engineer assignment). An optional ?role=a,b,c filter is accepted for
// forward-compatibility with a richer role model; today's 3-role enum means
// callers generally omit it and just pick from all active staff.
export async function GET(req: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const url = new URL(req.url)
  if (url.searchParams.get('me')) {
    const { data: p } = await supabase.from('profiles').select('*').eq('id', user.id).single()
    const me = p ? { id: p.id, full_name: p.full_name, role: p.role, phone: p.phone, quotation_access: p.quotation_access === true, quotation_view: p.quotation_view === true,
      allocation_level: p.role === 'employee' && ['senior', 'junior', 'project', 'bdm'].includes(p.allocation_level) ? p.allocation_level : null } : null
    return NextResponse.json({ me })
  }
  const roleParam = url.searchParams.get('role')

  let q = supabase
    .from('profiles')
    .select('id, full_name, email, phone, role, designation, status')
    .eq('status', 'active')
    .order('full_name', { ascending: true })

  if (roleParam) {
    const roles = roleParam.split(',').map(r => r.trim()).filter(Boolean)
    if (roles.length > 0) q = q.in('role', roles)
  }

  const { data, error } = await q
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  // Sr / Jr Admin Manager (allocation_levels_v1.sql); read separately so the list works before that update
  const { data: levels } = await supabase.from('profiles').select('id, allocation_level').not('allocation_level', 'is', null)
  const lv = new Map((levels ?? []).map((x: { id: string; allocation_level: string }) => [x.id, x.allocation_level]))
  // BDM's team (bdm_team_v1.sql); also read separately, so the list works before that update
  const { data: team } = await supabase.from('profiles').select('id').eq('bdm_team', true)
  const inTeam = new Set((team ?? []).map((x: { id: string }) => x.id))
  // PM's team (pm_team_v1.sql); also read separately
  const { data: pmt } = await supabase.from('profiles').select('id').eq('pm_team', true)
  const inPm = new Set((pmt ?? []).map((x: { id: string }) => x.id))
  return NextResponse.json({ profiles: (data ?? []).map(p => ({ ...p, allocation_level: lv.get(p.id) ?? null, bdm_team: inTeam.has(p.id), pm_team: inPm.has(p.id) })) })
}
