import { NextRequest, NextResponse } from 'next/server'
import Anthropic from '@anthropic-ai/sdk'
import { guideUser } from '@/lib/guide/access'
import { loadKnowledge, personalBlock } from '@/lib/guide/knowledge'
import { GUIDE_RULES, NOT_DOCUMENTED_EN, NOT_DOCUMENTED_TA } from '@/lib/guide/prompt'
import { GUIDE_TOOLS, runGuideTool } from '@/lib/guide/tools'

// Greenergy Guide (docs/crm-chatbot-plan.md, Phase 3). Read-only help chat for signed-in staff.
//   POST { message, history: [{ role: 'user' | 'assistant', text }], conversation_id, page_path, lang }
//   → a stream of JSON lines: { t: 'text', d } … { t: 'tool', name } … { t: 'done', id, status } or { t: 'error', msg }
// The API key lives only in Vercel (ANTHROPIC_API_KEY); the model is CHAT_MODEL (default below).
// Every lookup uses the person's own session, so the Guide sees only what the portal shows them.

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

const DEFAULT_MODEL = 'claude-opus-5-6'
const MAX_MESSAGE = 2000
const MAX_TURNS = 10            // earlier turns sent back to the model
const MAX_TOOL_ROUNDS = 4
const PER_MINUTE = 10
const PER_DAY = 100
// Vercel stops the function at maxDuration and then nothing is logged. Stop the answer before that, keep what
// was written and log it. Tamil answers use several times more tokens than English, so they get here first.
const DEADLINE_MS = 48_000
const LAST_ROUND_MS = 15_000   // don't start another tool round with less time than this left

type Turn = { role: 'user' | 'assistant'; text: string }

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const language = (s: string) => {
  const ta = /[஀-௿]/.test(s), en = /[A-Za-z]{3,}/.test(s)
  return ta && en ? 'mixed' : ta ? 'ta' : 'en'
}

function cleanHistory(raw: unknown): Turn[] {
  if (!Array.isArray(raw)) return []
  const turns = raw.slice(-MAX_TURNS * 2).flatMap((x): Turn[] => {
    const role = (x as Turn)?.role, text = (x as Turn)?.text
    if ((role !== 'user' && role !== 'assistant') || typeof text !== 'string' || !text.trim()) return []
    return [{ role, text: text.slice(0, role === 'user' ? MAX_MESSAGE : 6000) }]
  })
  // Must alternate user / assistant and start with the user
  const out: Turn[] = []
  for (const t of turns) {
    if (!out.length && t.role !== 'user') continue
    if (out.length && out[out.length - 1].role === t.role) out[out.length - 1] = t
    else out.push(t)
  }
  if (out.length && out[out.length - 1].role === 'user') out.pop()
  return out.slice(-MAX_TURNS * 2)
}

export async function POST(req: NextRequest) {
  const started = Date.now()
  const auth = await guideUser()
  if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status })
  const { supabase, user } = auth
  // Refused before answering: not in chat_logs, so leave a line in the Vercel logs
  const refuse = (error: string, status: number) => {
    console.warn('guide chat refused', status, error, user.role)
    return NextResponse.json({ error }, { status })
  }

  const body = await req.json().catch(() => null) as Record<string, unknown> | null
  const message = typeof body?.message === 'string' ? body.message.replace(/\u0000/g, '').trim() : ''
  if (!message) return refuse('Type a question.', 400)
  if (message.length > MAX_MESSAGE) return NextResponse.json({ error: `Questions can be up to ${MAX_MESSAGE} characters.` }, { status: 400 })
  const history = cleanHistory(body?.history)
  const conversationId = typeof body?.conversation_id === 'string' && UUID_RE.test(body.conversation_id) ? body.conversation_id : null
  const pagePath = typeof body?.page_path === 'string' && body.page_path.startsWith('/staff') ? body.page_path.slice(0, 200) : null
  const lang: 'en' | 'ta' = body?.lang === 'ta' ? 'ta' : 'en'

  const apiKey = process.env.ANTHROPIC_API_KEY
  if (!apiKey) return refuse('The Guide is not switched on yet.', 503)

  const { data: usage, error: usageError } = await supabase.rpc('chat_usage')
  if (usageError) return refuse('The Guide is not set up yet.', 503)   // 002_chat_logs.sql
  const used = (Array.isArray(usage) ? usage[0] : usage) as { last_minute: number; today: number } | null
  if ((used?.last_minute ?? 0) >= PER_MINUTE) return refuse('Too many questions in a minute. Please wait a little.', 429)
  if ((used?.today ?? 0) >= PER_DAY) return refuse('You have reached today\'s limit of questions. Please try again tomorrow.', 429)

  let knowledge
  try { knowledge = await loadKnowledge(supabase, user.seesDrafts) }
  catch { return refuse('The Guide is not set up yet.', 503) }   // 001_help_tables.sql
  const personal = await personalBlock(supabase, knowledge, user.role, lang)

  const now = new Date()
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(now)
  const time = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'long', hour: 'numeric', minute: '2-digit' }).format(now)
  const system: Anthropic.TextBlockParam[] = [
    { type: 'text', text: `${GUIDE_RULES}\n\n${knowledge.core}`, cache_control: { type: 'ephemeral' } },
    { type: 'text', text: `<user>\nname: ${user.name}\nrole: ${user.roleTitle} (role_key ${user.role})\nportal language: ${lang === 'ta' ? 'Tamil' : 'English'}\n</user>\n\n${personal}`, cache_control: { type: 'ephemeral' } },
    { type: 'text', text: `<request>\ntoday: ${today} (${time}, India time)\npage: ${pagePath ?? 'unknown'}\n</request>` },
  ]
  const messages: Anthropic.MessageParam[] = [
    ...history.map(t => ({ role: t.role, content: t.text })),
    { role: 'user', content: message },
  ]

  const model = process.env.CHAT_MODEL || DEFAULT_MODEL
  const client = new Anthropic({ apiKey })
  const enc = new TextEncoder()

  const stream = new ReadableStream({
    async start(controller) {
      const send = (o: object) => controller.enqueue(enc.encode(JSON.stringify(o) + '\n'))
      let answer = '', status = 'ok'
      const tools: string[] = []
      const tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
      const stop = new AbortController()
      const timer = setTimeout(() => stop.abort(), Math.max(1000, DEADLINE_MS - (Date.now() - started)))
      const late = lang === 'ta' || language(message) !== 'en'
        ? '\n\n(பதில் நீண்ட நேரம் எடுத்ததால் நின்றுவிட்டது. "தொடரவும்" என்று கேளுங்கள், அல்லது கேள்வியைச் சுருக்கமாகக் கேளுங்கள்.)'
        : '\n\n(The answer took too long and was cut short. Ask me to continue, or ask a shorter question.)'
      try {
        for (let round = 0; ; round++) {
          if (answer && !answer.endsWith('\n')) { answer += '\n\n'; send({ t: 'text', d: '\n\n' }) }
          const s = client.messages.stream({
            model, max_tokens: 2000, output_config: { effort: 'low' },
            system, messages, tools: GUIDE_TOOLS,
          }, { signal: stop.signal })
          s.on('text', d => { answer += d; send({ t: 'text', d }) })
          const res = await s.finalMessage()
          tokens.input += res.usage.input_tokens
          tokens.output += res.usage.output_tokens
          tokens.cacheRead += res.usage.cache_read_input_tokens ?? 0
          tokens.cacheWrite += res.usage.cache_creation_input_tokens ?? 0

          if (res.stop_reason === 'tool_use' && round < MAX_TOOL_ROUNDS && Date.now() - started < DEADLINE_MS - LAST_ROUND_MS) {
            const calls = res.content.filter((b): b is Anthropic.ToolUseBlock => b.type === 'tool_use')
            calls.forEach(c => { tools.push(c.name); send({ t: 'tool', name: c.name }) })
            const results = await Promise.all(calls.map(async c => ({
              type: 'tool_result' as const, tool_use_id: c.id,
              content: await runGuideTool(supabase, user.id, c.name, (c.input ?? {}) as Record<string, unknown>, today)
                .catch(() => 'Could not read that right now.'),
            })))
            messages.push({ role: 'assistant', content: res.content })
            messages.push({ role: 'user', content: results })   // all results in one message
            continue
          }
          if (res.stop_reason === 'tool_use') {   // still looking things up after MAX_TOOL_ROUNDS rounds
            const msg = lang === 'ta' ? 'இதை முழுதாகப் பார்க்க முடியவில்லை. கேள்வியைச் சுருக்கமாகக் கேளுங்கள்.' : "I couldn't finish looking that up. Please ask a shorter question."
            answer += msg; send({ t: 'text', d: msg })
          } else if (res.stop_reason === 'refusal') {
            status = 'refused'
            const msg = lang === 'ta' ? 'மன்னிக்கவும், இதற்கு என்னால் உதவ முடியாது.' : "Sorry, I can't help with that."
            answer += msg; send({ t: 'text', d: msg })
          } else if (res.stop_reason === 'max_tokens') {
            status = 'max_tokens'
            const msg = lang === 'ta' ? '\n\n(பதில் நீளமாக இருந்ததால் நின்றுவிட்டது. இன்னும் கேளுங்கள்.)' : '\n\n(The answer was cut short. Ask me to continue.)'
            answer += msg; send({ t: 'text', d: msg })
          }
          break
        }
        if (status === 'ok' && (answer.includes(NOT_DOCUMENTED_EN) || answer.includes(NOT_DOCUMENTED_TA))) status = 'not_documented'
      } catch (e) {
        if (stop.signal.aborted) {   // ran out of time: keep the partial answer
          status = 'max_tokens'
          answer += late; send({ t: 'text', d: late })
        } else {
          status = 'error'
          const overloaded = e instanceof Anthropic.APIError && (e.status === 429 || e.status === 529)
          console.error('guide chat failed', e instanceof Anthropic.APIError ? `${e.status} ${e.message}` : e)
          send({ t: 'error', msg: overloaded ? 'The assistant is busy. Please try again in a minute.' : "Couldn't reach the assistant. Please try again." })
        }
      } finally {
        clearTimeout(timer)
      }
      const { data: logId, error: logError } = await supabase.rpc('chat_log_add', {
        p_conversation_id: conversationId, p_question: message, p_answer: answer, p_language: language(message),
        p_role_key: user.role, p_page_path: pagePath, p_model: model, p_tools_used: tools,
        p_input_tokens: tokens.input, p_output_tokens: tokens.output, p_cache_read_tokens: tokens.cacheRead,
        p_cache_write_tokens: tokens.cacheWrite, p_latency_ms: Date.now() - started, p_status: status,
      })
      if (logError) console.error('guide chat log failed', logError.message)
      if (status !== 'error') send({ t: 'done', id: logId ?? null, status })
      controller.close()
    },
  })

  return new Response(stream, { headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' } })
}
