import { NextRequest, NextResponse } from 'next/server'
import crypto from 'crypto'
import { createAdminClient } from '@/lib/supabase/server'
import { mailConfigured, sendChatAlertEmail, sendChatTranscriptEmail, type ChatLine } from '@/lib/mailer'

// The website's chat assistant (chatbot-app.js) saves conversations here (website_chat_v1.sql).
//   POST (text/plain JSON, so the browser sends it without a pre-flight request; also used by sendBeacon):
//     { token, lang, page, items: [{ r: 'u' | 'b', t }] }            → starts a chat (needs a visitor message)
//     { chat, token, items }                                          → adds to it
//     { chat, token, action: 'idle' }                                 → the page saw 15 quiet minutes
//   GET ?sweep=1 → emails transcripts that are due (Supabase pg_cron, Vercel cron, the staff dashboard).
// Emails: a short alert on the first message; the whole conversation 15 minutes after the last message.

export const dynamic = 'force-dynamic'

const WEBSITE_ORIGINS = ['https://www.greenergypdy.com', 'https://greenergypdy.com', 'http://localhost:8000']
const MAX_ITEMS = 20            // per request
const MAX_USER = 300            // the chat box allows 300 characters
const MAX_BOT = 6000
const NEW_CHATS_PER_IP_HOUR = 12
const ALERTS_PER_HOUR = 40      // a flood of bot chats cannot flood the inbox

function cors(req: NextRequest): Record<string, string> {
  const origin = req.headers.get('origin') ?? ''
  return WEBSITE_ORIGINS.includes(origin)
    ? { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', Vary: 'Origin' }
    : {}
}
export function OPTIONS(req: NextRequest) {
  return new NextResponse(null, { status: 204, headers: cors(req) })
}

const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex')
const sameHash = (a: string, b: string) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b))

// A mobile number or email the visitor chose to type
const PHONE_RE = /(?:\+?91[\s-]*|\b0)?([6-9]\d{4})[\s-]?(\d{5})\b/
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/
function contacts(lines: ChatLine[]) {
  let phone: string | null = null, email: string | null = null
  for (const l of lines) {
    if (l.r !== 'u') continue
    const p = l.t.match(PHONE_RE); if (p) phone = `+91 ${p[1]} ${p[2]}`
    const e = l.t.match(EMAIL_RE); if (e) email = e[0].toLowerCase()
  }
  return { phone, email }
}

function cleanItems(raw: unknown): ChatLine[] {
  if (!Array.isArray(raw)) return []
  const now = new Date().toISOString()
  return raw.slice(0, MAX_ITEMS).flatMap((x): ChatLine[] => {
    if (!x || typeof x !== 'object') return []
    const r = (x as { r?: unknown }).r, t = (x as { t?: unknown }).t
    if ((r !== 'u' && r !== 'b') || typeof t !== 'string') return []
    // Visitor text is kept exactly as typed (only trimmed and length-capped); it is escaped wherever it is shown
    const text = t.replace(/\u0000/g, '').trim().slice(0, r === 'u' ? MAX_USER : MAX_BOT)
    return text ? [{ r, t: text, at: now }] : []
  })
}

type Admin = ReturnType<typeof createAdminClient>
interface Claimed { id: string; started_at: string; lang: string | null; page: string | null; messages: ChatLine[]; contact_phone: string | null; contact_email: string | null; prev_count: number; prev_sent: string | null }

// Email every transcript that is due (15 minutes since the last message); each chat is claimed once
async function sweep(admin: Admin): Promise<number> {
  if (!mailConfigured()) return 0
  const { data, error } = await admin.rpc('website_chats_claim', { p_limit: 10 })
  if (error || !data) return 0
  let sent = 0
  for (const c of data as Claimed[]) {
    try {
      await sendChatTranscriptEmail({ id: c.id, startedAt: c.started_at, lang: c.lang, page: c.page, phone: c.contact_phone, email: c.contact_email,
        lines: c.messages ?? [], update: c.prev_count > 0 })
      sent++
    } catch (err) {
      console.warn('[website-chat] transcript email failed, will retry:', err instanceof Error ? err.message : err)
      await admin.rpc('website_chats_unclaim', { p_id: c.id, p_count: c.prev_count, p_sent: c.prev_sent })
    }
  }
  if (Math.random() < 0.1) await admin.rpc('website_chats_cleanup')   // 180-day privacy clean-up, now and then
  return sent
}

// Harmless to call at any time (each transcript is sent once, only when due), so no key is needed
export async function GET() {
  const sent = await sweep(createAdminClient())
  return NextResponse.json({ ok: true, sent, mail: mailConfigured() })
}

export async function POST(req: NextRequest) {
  const headers = cors(req)
  if (!headers['Access-Control-Allow-Origin']) return NextResponse.json({ error: 'Not allowed' }, { status: 403 })
  const raw = await req.text()
  if (raw.length > 120_000) return NextResponse.json({ error: 'Too large' }, { status: 413, headers })
  let body: Record<string, unknown>
  try { body = JSON.parse(raw) } catch { return NextResponse.json({ error: 'Bad request' }, { status: 400, headers }) }

  const token = typeof body.token === 'string' && /^[a-f0-9]{32,64}$/.test(body.token) ? body.token : null
  if (!token) return NextResponse.json({ error: 'Bad request' }, { status: 400, headers })
  const admin = createAdminClient()
  const chatId = typeof body.chat === 'string' && /^[0-9a-f-]{36}$/.test(body.chat) ? body.chat : null

  // The visitor's page saw 15 quiet minutes: send what is due
  if (body.action === 'idle') {
    await sweep(admin)
    return NextResponse.json({ ok: true }, { headers })
  }

  const items = cleanItems(body.items)
  if (!items.length) return NextResponse.json({ ok: true, chat: chatId }, { headers })

  if (!chatId) {
    // A chat starts with the visitor's first message (opening the window saves nothing)
    const firstUser = items.find((i) => i.r === 'u')
    if (!firstUser) return NextResponse.json({ error: 'A chat starts with a visitor message.' }, { status: 400, headers })
    const ip = (req.headers.get('x-forwarded-for') ?? '').split(',')[0].trim() || 'unknown'
    const ipHash = sha('greenergy-chat:' + ip)
    const since = new Date(Date.now() - 3600_000).toISOString()
    const { count: recent } = await admin.from('website_chats').select('id', { count: 'exact', head: true }).eq('ip_hash', ipHash).gte('started_at', since)
    if ((recent ?? 0) >= NEW_CHATS_PER_IP_HOUR) return NextResponse.json({ error: 'Too many chats. Please call +91 99432 56109.' }, { status: 429, headers })

    const page = typeof body.page === 'string' && WEBSITE_ORIGINS.some((o) => (body.page as string).startsWith(o)) ? (body.page as string).slice(0, 300) : null
    const { phone, email } = contacts(items)
    const { data: row, error } = await admin.from('website_chats').insert({
      token_hash: sha(token),
      lang: body.lang === 'ta' ? 'ta' : 'en',
      page,
      user_agent: (req.headers.get('user-agent') ?? '').slice(0, 300),
      ip_hash: ipHash,
      first_message: firstUser.t,
      messages: items,
      message_count: items.length,
      contact_phone: phone,
      contact_email: email,
    }).select('id, started_at').single()
    if (error || !row) {
      console.error('[website-chat] could not save:', error?.message)
      return NextResponse.json({ error: /website_chats/.test(error?.message ?? '') ? 'Chat saving is not set up yet.' : 'Could not save.' }, { status: 503, headers })
    }

    // Short alert to the inbox (limited per hour, so bots cannot flood it)
    if (mailConfigured()) {
      const { count: alerts } = await admin.from('website_chats').select('id', { count: 'exact', head: true }).not('alert_sent_at', 'is', null).gte('alert_sent_at', since)
      if ((alerts ?? 0) < ALERTS_PER_HOUR) {
        try {
          await sendChatAlertEmail({ id: row.id, startedAt: row.started_at, lang: body.lang === 'ta' ? 'ta' : 'en', page, phone, email, lines: items })
          await admin.from('website_chats').update({ alert_sent_at: new Date().toISOString() }).eq('id', row.id)
        } catch (err) { console.warn('[website-chat] alert email failed:', err instanceof Error ? err.message : err) }
      }
    }
    await sweep(admin)   // others whose 15 minutes are up
    return NextResponse.json({ ok: true, chat: row.id }, { headers })
  }

  // Adding to a chat: only the browser tab that started it holds the token
  const { data: chat } = await admin.from('website_chats').select('id, token_hash').eq('id', chatId).maybeSingle()
  if (!chat || !sameHash(chat.token_hash, sha(token))) return NextResponse.json({ error: 'Unknown chat', restart: true }, { status: 404, headers })
  const { phone, email } = contacts(items)
  const { data: count, error } = await admin.rpc('website_chat_append', { p_id: chatId, p_items: items, p_phone: phone, p_email: email })
  if (error) return NextResponse.json({ error: 'Could not save.' }, { status: 503, headers })
  if (count == null) return NextResponse.json({ ok: true, chat: chatId, full: true }, { headers })   // 200-message limit reached
  await sweep(admin)
  return NextResponse.json({ ok: true, chat: chatId }, { headers })
}
