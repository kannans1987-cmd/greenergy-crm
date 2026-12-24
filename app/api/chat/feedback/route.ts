import { NextRequest, NextResponse } from 'next/server'
import { guideUser } from '@/lib/guide/access'

// 👍 / 👎 on a Guide answer: POST { id, rating: 1 | -1, comment? } (chat_feedback_set checks it is your own answer)
export const dynamic = 'force-dynamic'

export async function POST(req: NextRequest) {
  const auth = await guideUser()
  if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status })
  const body = await req.json().catch(() => null) as { id?: unknown; rating?: unknown; comment?: unknown } | null
  const id = Number(body?.id), rating = Number(body?.rating)
  if (!Number.isInteger(id) || id <= 0 || (rating !== 1 && rating !== -1)) return NextResponse.json({ error: 'Bad request' }, { status: 400 })
  const comment = typeof body?.comment === 'string' ? body.comment.slice(0, 500) : null
  const { error } = await auth.supabase.rpc('chat_feedback_set', { p_chat_log_id: id, p_rating: rating, p_comment: comment })
  if (error) return NextResponse.json({ error: 'Could not save.' }, { status: 400 })
  return NextResponse.json({ ok: true })
}
