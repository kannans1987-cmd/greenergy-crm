import { NextRequest, NextResponse } from 'next/server'
import Anthropic from '@anthropic-ai/sdk'
import { createClient, createAdminClient } from '@/lib/supabase/server'

// Vehicle km photos (supabase/vehicle_km_photo_v1.sql). POST { path } after the phone uploads an odometer photo
// to the private "vehicle-odometer" bucket → { reading, note }.
// The AI only suggests the number: staff confirm or correct it, and the database flags a typed number that
// differs from what is saved here. Saved with the service key, so the phone cannot change what the AI read.
// The model is ODO_MODEL in Vercel (default below); the key is the Guide's ANTHROPIC_API_KEY.

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 30

const BUCKET = 'vehicle-odometer'
const DEFAULT_MODEL = 'claude-sonnet-5-5'
const PER_10_MIN = 20

// The answer's JSON shape (structured output: Sonnet 5.5 and later reject a forced tool call)
const FORMAT: Anthropic.JSONOutputFormat = {
  type: 'json_schema',
  schema: {
    type: 'object',
    properties: {
      odometer_km: { type: ['number', 'null'], description: 'The total distance (ODO) exactly as shown, in km, including a decimal digit if the display shows one. null if no ODO reading can be read with confidence.' },
      shows: { type: 'string', enum: ['odo', 'trip_only', 'no_odometer', 'unclear'], description: 'What the photo shows.' },
      note: { type: 'string', description: 'A few words if something is wrong, e.g. "blurred", "glare on the display", "last digit half-turned". Empty if the reading is clear.' },
    },
    required: ['odometer_km', 'shows', 'note'],
    additionalProperties: false,
  },
}

const PROMPT = `This photo should show the instrument display of a two-wheeler or car in India, taken to record its odometer.
Read the TOTAL distance (ODO), not the trip meter (TRIP A/B), speed, fuel, range, battery or clock.
- Digital displays: ODO is usually labelled "ODO" and is the larger number of the two.
- Mechanical (rolling drum) odometers: if the last drum is between two digits, take the lower digit. A last drum of a
  different colour is the tenths digit: include it as the decimal.
- Never guess a digit you cannot see. If you cannot read the whole ODO number with confidence, give null and say why.`

const NOTE_LABEL: Record<string, string> = { trip_only: 'shows the trip meter, not ODO', no_odometer: 'no odometer in the photo', unclear: 'not clear' }

export async function POST(req: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Please sign in again.' }, { status: 401 })

  const body = await req.json().catch(() => null) as { path?: unknown } | null
  const path = typeof body?.path === 'string' ? body.path : ''
  if (!/^[0-9a-f-]{36}\/[\w.-]{1,120}\.jpg$/i.test(path) || path.split('/')[0] !== user.id) {
    return NextResponse.json({ error: 'That is not your photo.' }, { status: 400 })
  }
  const { data: me } = await supabase.from('profiles').select('vehicle_km, status').eq('id', user.id).single()
  if (!me || me.status !== 'active' || !me.vehicle_km) return NextResponse.json({ error: 'Vehicle km is not switched on for you.' }, { status: 403 })

  const admin = createAdminClient()
  const { data: done } = await admin.from('vehicle_odo_reads').select('reading, note').eq('path', path).maybeSingle()
  if (done) return NextResponse.json({ reading: done.reading, note: done.note })   // already read

  const since = new Date(Date.now() - 10 * 60000).toISOString()
  const { count } = await admin.from('vehicle_odo_reads').select('path', { count: 'exact', head: true }).eq('employee_id', user.id).gte('created_at', since)
  if ((count ?? 0) >= PER_10_MIN) return NextResponse.json({ reading: null, note: 'Too many photos just now. Type the reading.' })

  const apiKey = process.env.ANTHROPIC_API_KEY
  if (!apiKey) return NextResponse.json({ reading: null, note: 'Photo reading is not switched on. Type the reading.' })

  const { data: file, error: dlError } = await admin.storage.from(BUCKET).download(path)
  if (dlError || !file) return NextResponse.json({ error: 'The photo was not found. Take it again.' }, { status: 404 })
  const image = Buffer.from(await file.arrayBuffer()).toString('base64')

  const model = process.env.ODO_MODEL || DEFAULT_MODEL
  let reading: number | null = null, note: string | null = null
  try {
    const res = await new Anthropic({ apiKey }).messages.create({
      model, max_tokens: 2000,   // includes the model's thinking
      output_config: { effort: 'low', format: FORMAT },
      messages: [{ role: 'user', content: [
        { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: image } },
        { type: 'text', text: PROMPT },
      ] }],
    })
    if (res.stop_reason !== 'end_turn') throw new Error(`stopped early: ${res.stop_reason}`)
    const text = res.content.find((b): b is Anthropic.TextBlock => b.type === 'text')?.text ?? ''
    const out = JSON.parse(text) as { odometer_km?: unknown; shows?: string; note?: string }
    const n = typeof out.odometer_km === 'number' && Number.isFinite(out.odometer_km) && out.odometer_km >= 0 && out.odometer_km <= 9999999 ? out.odometer_km : null
    reading = out.shows === 'odo' && n !== null ? Math.round(n * 10) / 10 : null
    note = [reading === null ? NOTE_LABEL[out.shows ?? ''] : null, out.note?.trim() || null].filter(Boolean).join('; ').slice(0, 200) || null
  } catch (e) {
    console.error('odometer read failed', e instanceof Anthropic.APIError ? `${e.status} ${e.message}` : e)
    return NextResponse.json({ reading: null, note: 'Could not read the photo just now. Type the reading.' })
  }

  const { error } = await admin.from('vehicle_odo_reads').upsert({ path, employee_id: user.id, reading, note, model })
  if (error) console.error('odometer read not saved', error.message)
  return NextResponse.json({ reading, note })
}
