import { NextResponse } from 'next/server'
import { guideUser } from '@/lib/guide/access'

// Who the Guide thinks you are (for the panel header, and for testing). { enabled: false } when it is not on for you.
export const dynamic = 'force-dynamic'

export async function GET() {
  const auth = await guideUser()
  if ('error' in auth) return NextResponse.json({ enabled: false }, { status: auth.status === 401 ? 401 : 200 })
  const ready = !!process.env.ANTHROPIC_API_KEY
  return NextResponse.json({ enabled: ready, name: auth.user.name, role: auth.user.roleTitle, role_key: auth.user.role })
}
