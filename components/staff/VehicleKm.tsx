'use client'

// Vehicle km (supabase/vehicle_km_v1.sql, vehicle_km_photo_v1.sql). For people the CEO ticked "Vehicle km" in User Management:
//   · VehicleKmMorning  — after the first clock-in: which vehicle, and a photo of the odometer with its reading.
//   · VehicleKmClockOut — at the last clock-out: a photo of the odometer now and the reading (both readings, with
//                         photos, if the morning step was missed).
//   · VehicleKmMissing  — past days with attendance but no end reading (forgot to mark the last clock-out), up to
//                         7 days back: numbers only, marked "entered later" for the CEO.
// The server reads each photo with AI and fills in the number; staff confirm or correct it. Saving waits until the
// photo is read, and a number that differs from the photo must be confirmed first.
import { useCallback, useEffect, useRef, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { Car, Zap, Footprints, Camera, Loader2, CheckCircle2 } from 'lucide-react'
import { useI18n } from '@/lib/i18n'
import { uploadOdoPhoto, readOdoPhoto } from '@/lib/odo-photo'

export type Vehicle = 'petrol' | 'ev' | 'none'
export interface KmEntry { last: boolean; vehicle?: Vehicle; start?: number; end?: number; startPhoto?: string; endPhoto?: string }
interface DayRow { vehicle: Vehicle; start_km: number | null; end_km: number | null; start_photo: string | null }

export const VEHICLE_LABEL: Record<Vehicle, string> = { petrol: 'Petrol', ev: 'Electric', none: 'No own vehicle' }
const num = (s: string) => (s.trim() === '' ? NaN : Number(s.replace(/,/g, '')))
const km = (n: number) => Number(n).toLocaleString('en-IN', { maximumFractionDigits: 1 })
const istToday = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10)
const addDays = (d: string, n: number) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10) }

/** The latest end reading this person entered (a hint) */
function useLastReading(userId: string | null) {
  const [last, setLast] = useState<{ end_km: number; vehicle: Vehicle; day: string } | null>(null)
  useEffect(() => {
    if (!userId) return
    createClient().from('vehicle_days').select('end_km, vehicle, day').eq('employee_id', userId).not('end_km', 'is', null)
      .order('day', { ascending: false }).limit(1).maybeSingle()
      .then(({ data }) => setLast((data as { end_km: number; vehicle: Vehicle; day: string } | null) ?? null))
  }, [userId])
  return last
}

/** Today's row (the morning step), or null */
function useToday(userId: string | null, refreshKey?: number) {
  const [row, setRow] = useState<DayRow | null | undefined>(undefined)   // undefined = loading
  useEffect(() => {
    if (!userId) return
    createClient().from('vehicle_days').select('vehicle, start_km, end_km, start_photo').eq('employee_id', userId).eq('day', istToday()).maybeSingle()
      .then(({ data, error }) => setRow(error ? null : (data as DayRow | null) ?? null))
  }, [userId, refreshKey])
  return row
}

function VehicleChoice({ value, onChange }: { value: Vehicle | null; onChange: (v: Vehicle) => void }) {
  const { t } = useI18n()
  const opt = (v: Vehicle, Icon: typeof Car) => (
    <button type="button" key={v} onClick={() => onChange(v)} aria-pressed={value === v}
      className={`flex-1 min-w-[6.5rem] flex items-center justify-center gap-1.5 rounded-lg border px-2 py-2 text-sm font-medium ${
        value === v ? 'border-green-600 bg-green-50 text-green-800 ring-1 ring-green-600' : 'border-slate-200 text-slate-600 hover:bg-slate-50'}`}>
      <Icon size={15} /> {t(VEHICLE_LABEL[v])}
    </button>)
  return <div className="flex flex-wrap gap-2">{opt('petrol', Car)}{opt('ev', Zap)}{opt('none', Footprints)}</div>
}

/** What the AI read from the photo, and the typed number the person kept although it differs */
interface PhotoCheck { busy: boolean; read: number | null; kept: string | null }
const NO_CHECK: PhotoCheck = { busy: false, read: null, kept: null }
/** The typed number differs from the photo by 1 km or more (as the database flags it) and was not confirmed */
const differs = (c: PhotoCheck, value: string) => c.read !== null && Number.isFinite(num(value)) && Math.abs(num(value) - c.read) >= 1 && c.kept !== value

/** Photo of the odometer + the reading (filled in from the photo, can be corrected) */
function OdoReading({ userId, kind, label, hint, value, onValue, photo, onPhoto, check, onCheck, late }: {
  userId: string | null; kind: 'start' | 'end'; label: string; hint?: string
  value: string; onValue: (v: string) => void; photo: string | null; onPhoto: (path: string | null) => void
  check: PhotoCheck; onCheck: (c: PhotoCheck) => void
  late?: boolean   // morning reading entered at clock-out: the photo shows the evening number, so they are not compared
}) {
  const { t } = useI18n()
  const input = useRef<HTMLInputElement>(null)
  const [preview, setPreview] = useState<string | null>(null)
  const [step, setStep] = useState<'idle' | 'upload' | 'read'>('idle')
  const [msg, setMsg] = useState('')
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview) }, [preview])

  const take = async (file: File | undefined) => {
    if (!file || !userId) return
    let read: number | null = null
    setMsg(''); onPhoto(null); setStep('upload'); onCheck({ busy: true, read: null, kept: null })
    setPreview(URL.createObjectURL(file))
    try {
      const path = await uploadOdoPhoto(createClient(), userId, istToday(), kind, file)
      onPhoto(path); setStep('read')
      const r = await readOdoPhoto(path)
      read = r.reading
      if (r.reading !== null) { onValue(String(r.reading)); setMsg(t('Read from the photo: {n}. Check it matches the odometer.', { n: km(r.reading) })) }
      else setMsg(t('Could not read the number from the photo ({why}). Type the reading.', { why: t(r.note ?? 'not clear') }))
    } catch (e) {
      setPreview(null)
      setMsg('❌ ' + t(e instanceof Error ? e.message : 'Could not save the photo.'))
    } finally {
      setStep('idle'); onCheck({ busy: false, read, kept: null })
      if (input.current) input.current.value = ''
    }
  }

  return (
    <div className="rounded-lg border border-slate-200 bg-white p-2.5 space-y-2">
      <p className="text-xs font-semibold text-slate-600">{label}</p>
      <div className="flex items-center gap-2">
        {preview
          ? <img src={preview} alt="" className="h-16 w-20 shrink-0 rounded-md object-cover border border-slate-200" />
          : <div className="h-16 w-20 shrink-0 rounded-md border border-dashed border-slate-300 bg-slate-50 flex items-center justify-center text-slate-400"><Camera size={20} /></div>}
        <div className="min-w-0 flex-1 space-y-1.5">
          <input ref={input} type="file" accept="image/*" capture="environment" className="sr-only" onChange={e => take(e.target.files?.[0])} />
          <button type="button" onClick={() => input.current?.click()} disabled={step !== 'idle'}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-700 disabled:opacity-50">
            {step !== 'idle' ? <Loader2 size={13} className="animate-spin" /> : photo ? <CheckCircle2 size={13} /> : <Camera size={13} />}
            {step === 'upload' ? t('Saving photo…') : step === 'read' ? t('Reading photo…') : photo ? t('Retake photo') : t('Take odometer photo')}
          </button>
          <input inputMode="decimal" value={value} onChange={e => onValue(e.target.value)} placeholder={hint ?? t('Reading (km)')} aria-label={label}
            className="w-full rounded-lg border border-slate-200 px-3 py-1.5 text-base text-slate-800 focus:border-green-500 focus:outline-none" />
        </div>
      </div>
      {msg && <p className="text-[11px] text-slate-500">{msg}</p>}
      {!late && !check.busy && check.read !== null && differs(check, value) && (
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-2 space-y-2">
          <p className="text-xs font-semibold text-red-700">{t('The photo shows {read}, but you typed {typed}. Use the total (ODO) number, not TRIP.', { read: km(check.read), typed: km(num(value)) })}</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => onValue(String(check.read))} className="rounded-lg bg-green-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-green-700">{t('Use {n}', { n: km(check.read) })}</button>
            <button type="button" onClick={() => onCheck({ ...check, kept: value })} className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-700 hover:bg-slate-50">{t('Keep {n}, I checked it', { n: km(num(value)) })}</button>
          </div>
        </div>
      )}
    </div>
  )
}

function Buttons({ busy, reading, submitLabel, onSubmit, onCancel }: { busy: boolean; reading?: boolean; submitLabel: string; onSubmit: () => void; onCancel?: () => void }) {
  const { t } = useI18n()
  return (
    <div className="flex gap-2">
      {onCancel && <button type="button" onClick={onCancel} disabled={busy} className="flex-1 rounded-lg border border-slate-200 bg-white py-2.5 text-sm text-slate-600 hover:bg-slate-50">{t('Cancel')}</button>}
      <button type="button" onClick={onSubmit} disabled={busy || reading} className="flex-[2] rounded-lg bg-red-500 py-2.5 text-sm font-bold text-white hover:bg-red-600 disabled:opacity-50">{reading ? t('Reading photo…') : submitLabel}</button>
    </div>
  )
}

/** After the first clock-in: the vehicle and the morning reading with its photo. Hidden once done. */
export function VehicleKmMorning({ userId, clockedInToday, refreshKey, onSaved }: {
  userId: string | null; clockedInToday: boolean; refreshKey?: number; onSaved?: () => void
}) {
  const { t } = useI18n()
  const today = useToday(userId, refreshKey)
  const last = useLastReading(userId)
  const [vehicle, setVehicle] = useState<Vehicle | null>(null)
  const [start, setStart] = useState('')
  const [photo, setPhoto] = useState<string | null>(null)
  const [check, setCheck] = useState<PhotoCheck>(NO_CHECK)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [saved, setSaved] = useState<DayRow | null>(null)
  useEffect(() => { if (last && !vehicle && last.vehicle !== 'none') setVehicle(last.vehicle) }, [last, vehicle])

  const row = saved ?? today
  if (!clockedInToday || row === undefined) return null
  if (row) return (
    <p className="rounded-lg bg-green-50 px-3 py-2 text-xs text-green-800">
      🚗 {t('Morning')}: {t(VEHICLE_LABEL[row.vehicle])}{row.start_km != null ? ` · ${km(row.start_km)} km` : ''}{row.start_photo ? ' 📷' : ''} ✓
    </p>
  )

  const save = async () => {
    setErr('')
    if (!vehicle) return setErr(t('Choose the vehicle you are using today.'))
    const s = num(start)
    if (vehicle !== 'none') {
      if (!photo) return setErr(t('Take a photo of the odometer.'))
      if (!Number.isFinite(s) || s < 0) return setErr(t('Enter the odometer reading.'))
      if (differs(check, start)) return setErr(t('Your number does not match the photo. Choose which one is right.'))
    }
    setBusy(true)
    const { error } = await createClient().rpc('vehicle_day_start', { p_vehicle: vehicle, p_start: vehicle === 'none' ? null : s, p_photo: vehicle === 'none' ? null : photo })
    setBusy(false)
    if (error) return setErr(t(error.message))
    setSaved({ vehicle, start_km: vehicle === 'none' ? null : s, end_km: null, start_photo: vehicle === 'none' ? null : photo })
    onSaved?.()
  }

  return (
    <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-4 space-y-3">
      <p className="text-sm font-semibold text-slate-800">🚗 {t('Vehicle km: morning reading (required)')}</p>
      <VehicleChoice value={vehicle} onChange={setVehicle} />
      {vehicle && vehicle !== 'none' && (
        <OdoReading userId={userId} kind="start" label={t('Odometer now, before you set off')} value={start} onValue={setStart} photo={photo} onPhoto={setPhoto} check={check} onCheck={setCheck}
          hint={last && last.vehicle === vehicle ? t('last: {n}', { n: km(last.end_km) }) : undefined} />
      )}
      {vehicle === 'none' && <p className="text-xs text-slate-500">{t('No km is claimed today (e.g. you went in the company vehicle or with a colleague).')}</p>}
      {err && <p className="text-sm text-red-600">{err}</p>}
      <Buttons busy={busy} reading={vehicle !== 'none' && check.busy} submitLabel={t('Save')} onSubmit={save} />
    </div>
  )
}

/** Shown when a "Vehicle km" person presses Clock Out. askLast: they may clock in again today (field staff, lunch). */
export function VehicleKmClockOut({ userId, askLast, nextLabel, busy, onDone, onCancel }: {
  userId: string | null; askLast: boolean; nextLabel: string; busy: boolean; onDone: (e: KmEntry) => void; onCancel: () => void
}) {
  const { t } = useI18n()
  const [isLast, setIsLast] = useState<boolean | null>(askLast ? null : true)
  return (
    <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-4 space-y-3">
      {isLast === null ? <>
        <p className="text-sm font-semibold text-slate-800">{t('Is this your last clock-out today?')}</p>
        <div className="flex flex-col gap-2 sm:flex-row">
          <button type="button" onClick={() => setIsLast(true)} className="flex-1 rounded-lg bg-slate-900 py-2.5 text-sm font-semibold text-white hover:bg-slate-800">{t('Yes, done for the day')}</button>
          <button type="button" onClick={() => onDone({ last: false })} disabled={busy} className="flex-1 rounded-lg border border-slate-300 bg-white py-2.5 text-sm text-slate-700 hover:bg-slate-50">{t(nextLabel)}</button>
        </div>
        <button type="button" onClick={onCancel} className="text-xs text-slate-500 underline">{t('Cancel')}</button>
      </> : <>
        <p className="text-sm font-semibold text-slate-800">🚗 {t('Vehicle km for today (required)')}</p>
        <Evening userId={userId} busy={busy} onCancel={onCancel} onSubmit={e => onDone({ last: true, ...e })} />
      </>}
    </div>
  )
}

function Evening({ userId, busy, onSubmit, onCancel }: {
  userId: string | null; busy: boolean; onSubmit: (e: Omit<KmEntry, 'last'>) => void; onCancel: () => void
}) {
  const { t } = useI18n()
  const today = useToday(userId)
  const last = useLastReading(userId)
  const [vehicle, setVehicle] = useState<Vehicle | null>(null)
  const [changing, setChanging] = useState(false)
  const [start, setStart] = useState(''), [end, setEnd] = useState('')
  const [startPhoto, setStartPhoto] = useState<string | null>(null), [endPhoto, setEndPhoto] = useState<string | null>(null)
  const [startCheck, setStartCheck] = useState<PhotoCheck>(NO_CHECK), [endCheck, setEndCheck] = useState<PhotoCheck>(NO_CHECK)
  const [err, setErr] = useState('')
  useEffect(() => {
    if (today === undefined || vehicle) return
    if (today) setVehicle(today.vehicle)
    else if (last && last.vehicle !== 'none') setVehicle(last.vehicle)
  }, [today, last, vehicle])
  // What the AI read from the morning photo (undefined = loading, null = nothing to compare)
  const [morningRead, setMorningRead] = useState<number | null | undefined>(undefined)
  const [keepStart, setKeepStart] = useState(false)
  useEffect(() => {
    if (today === undefined) return
    if (!today?.start_photo) { setMorningRead(null); return }
    createClient().from('vehicle_odo_reads').select('reading').eq('path', today.start_photo).maybeSingle()
      .then(({ data }) => { const r = (data as { reading: number | null } | null)?.reading; setMorningRead(r == null ? null : Number(r)) })
  }, [today])
  if (today === undefined) return <p className="text-xs text-slate-500"><Loader2 size={12} className="inline animate-spin" /> {t('Loading…')}</p>

  // The morning step was done with this vehicle and a photo: only the reading now is needed
  const morning = !changing && today && today.vehicle === vehicle && today.vehicle !== 'none' && today.start_km != null && today.start_photo ? today : null
  // The saved morning number differs from its photo (e.g. TRIP typed, or a missed decimal point): the ODO in the photo is used
  const morningOdo = morning && morningRead != null && Math.abs(morningRead - Number(morning.start_km)) >= 1 ? morningRead : null
  const fixStart = morningOdo !== null && !keepStart
  const s = morning ? (fixStart ? morningOdo : Number(morning.start_km)) : num(start), e = num(end)
  const dist = Number.isFinite(s) && Number.isFinite(e) && e >= s ? e - s : null

  const submit = () => {
    setErr('')
    if (!vehicle) return setErr(t('Choose the vehicle you used today.'))
    if (vehicle === 'none') return onSubmit({ vehicle })
    if (!morning && !startPhoto) return setErr(t('Take a photo of the odometer for the morning reading too.'))
    if (!endPhoto) return setErr(t('Take a photo of the odometer now.'))
    if (!Number.isFinite(s) || !Number.isFinite(e)) return setErr(t('Enter both odometer readings.'))
    if (s < 0 || e < 0) return setErr(t('Check the odometer readings.'))
    if (e < s) return setErr(t('The reading now must be more than the starting reading.'))
    if (differs(endCheck, end)) return setErr(t('Your number does not match the photo. Choose which one is right.'))
    onSubmit({ vehicle, start: morning && !fixStart ? undefined : s, end: e, startPhoto: morning ? undefined : startPhoto ?? undefined, endPhoto })
  }

  return (
    <div className="space-y-3">
      {morning ? (
        <p className="rounded-lg bg-white/80 px-3 py-2 text-xs text-slate-700">
          {t('Morning')}: <b>{t(VEHICLE_LABEL[morning.vehicle])}</b> · {km(s)} km 📷{' '}
          <button type="button" onClick={() => setChanging(true)} className="ml-1 text-slate-500 underline">{t('I used a different vehicle')}</button>
          {morningOdo !== null && <span className="mt-1 block font-medium text-amber-800">
            {t(fixStart ? 'You entered {typed} this morning, but the ODO in the photo is {read}. {read} is used.' : 'Your number {typed} is used. The ODO in the photo is {read}.', { typed: km(Number(morning.start_km)), read: km(morningOdo) })}{' '}
            <button type="button" onClick={() => setKeepStart(!keepStart)} className="font-normal underline">{t(fixStart ? 'The photo was read wrongly' : 'Use {n}', { n: km(morningOdo) })}</button>
          </span>}
        </p>
      ) : (
        <div>
          <p className="text-xs font-semibold text-slate-600 mb-1.5">{t('Vehicle used today')}</p>
          <VehicleChoice value={vehicle} onChange={setVehicle} />
        </div>
      )}
      {vehicle && vehicle !== 'none' && <>
        {!morning && (
          <OdoReading userId={userId} kind="start" label={t('Odometer at start (morning)')} value={start} onValue={setStart} photo={startPhoto} onPhoto={setStartPhoto} check={startCheck} onCheck={setStartCheck} late
            hint={last && last.vehicle === vehicle ? t('last: {n}', { n: km(last.end_km) }) : undefined} />
        )}
        {!morning && <p className="text-[11px] text-amber-700">{t('The morning photo was not taken. Photograph the odometer now and type the morning reading; the CEO will see it was taken at clock-out.')}</p>}
        <OdoReading userId={userId} kind="end" label={t('Odometer now')} value={end} onValue={setEnd} photo={endPhoto} onPhoto={setEndPhoto} check={endCheck} onCheck={setEndCheck} />
        <p className="text-sm text-slate-700">{dist !== null ? <>🚗 <strong>{km(dist)} km</strong> {t('today')}</> : <span className="text-slate-400">{t('Office → site → office, the whole day')}</span>}</p>
      </>}
      {vehicle === 'none' && <p className="text-xs text-slate-500">{t('No km is claimed today (e.g. you went in the company vehicle or with a colleague).')}</p>}
      {err && <p className="text-sm text-red-600">{err}</p>}
      <Buttons busy={busy} reading={vehicle !== 'none' && ((morning ? morningRead === undefined : startCheck.busy) || endCheck.busy)} submitLabel={t('Clock Out')} onSubmit={submit} onCancel={onCancel} />
    </div>
  )
}

/** Numbers only: past days entered later */
function LateReadings({ userId, busy, onSubmit, onCancel }: {
  userId: string | null; busy: boolean; onSubmit: (e: { vehicle: Vehicle; start?: number; end?: number }) => void; onCancel: () => void
}) {
  const { t } = useI18n()
  const last = useLastReading(userId)
  const [vehicle, setVehicle] = useState<Vehicle | null>(null)
  const [start, setStart] = useState(''), [end, setEnd] = useState('')
  const [err, setErr] = useState('')
  const s = num(start), e = num(end)
  const submit = () => {
    setErr('')
    if (!vehicle) return setErr(t('Choose the vehicle you used today.'))
    if (vehicle === 'none') return onSubmit({ vehicle })
    if (!Number.isFinite(s) || !Number.isFinite(e)) return setErr(t('Enter both odometer readings.'))
    if (s < 0 || e < 0) return setErr(t('Check the odometer readings.'))
    if (e < s) return setErr(t('The reading now must be more than the starting reading.'))
    onSubmit({ vehicle, start: s, end: e })
  }
  return (
    <div className="space-y-3">
      <VehicleChoice value={vehicle} onChange={setVehicle} />
      {vehicle && vehicle !== 'none' && (
        <div className="grid grid-cols-2 gap-2">
          <label className="text-xs font-semibold text-slate-600">
            {t('Odometer at start (morning)')}
            <input inputMode="decimal" value={start} onChange={ev => setStart(ev.target.value)} placeholder={last && last.vehicle === vehicle ? t('last: {n}', { n: km(last.end_km) }) : '0'}
              className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-base font-normal text-slate-800 focus:border-green-500 focus:outline-none" />
          </label>
          <label className="text-xs font-semibold text-slate-600">
            {t('Odometer at the end of the day')}
            <input inputMode="decimal" value={end} onChange={ev => setEnd(ev.target.value)} placeholder="0"
              className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-base font-normal text-slate-800 focus:border-green-500 focus:outline-none" />
          </label>
        </div>
      )}
      {err && <p className="text-sm text-red-600">{err}</p>}
      <Buttons busy={busy} submitLabel={t('Save')} onSubmit={submit} onCancel={onCancel} />
    </div>
  )
}

interface MissDay { day: string; start: number | null }
/** Past days in the last week with attendance but no end reading: enter them (marked "entered later" for the CEO) */
export function VehicleKmMissing({ userId, refreshKey }: { userId: string | null; refreshKey?: number }) {
  const { t, loc } = useI18n()
  const supabase = createClient()
  const [days, setDays] = useState<MissDay[]>([])
  const [open, setOpen] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')

  const load = useCallback(async () => {
    if (!userId) return
    const today = istToday(), from = addDays(today, -7)
    const [{ data: att }, { data: veh, error }] = await Promise.all([
      supabase.from('attendance').select('date').eq('employee_id', userId).gte('date', from).lt('date', today).not('clock_in_time', 'is', null),
      supabase.from('vehicle_days').select('day, vehicle, start_km, end_km').eq('employee_id', userId).gte('day', from),
    ])
    if (error) { setDays([]); return }
    const rows = new Map(((veh ?? []) as { day: string; vehicle: Vehicle; start_km: number | null; end_km: number | null }[]).map(v => [v.day, v]))
    const miss = Array.from(new Set((att ?? []).map((a: { date: string }) => a.date)))
      .filter(d => { const v = rows.get(d); return !v || (v.vehicle !== 'none' && v.end_km == null) })
      .sort().reverse()
    setDays(miss.map(day => ({ day, start: rows.get(day)?.start_km ?? null })))
  }, [userId, refreshKey])   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load() }, [load])

  if (!days.length && !msg) return null
  const label = (d: string) => new Date(d + 'T00:00:00Z').toLocaleDateString(loc, { timeZone: 'UTC', weekday: 'short', day: '2-digit', month: 'short' })
  const save = async (day: string, e: { vehicle: Vehicle; start?: number; end?: number }) => {
    setBusy(true)
    const { error } = await supabase.rpc('vehicle_day_submit', { p_day: day, p_vehicle: e.vehicle, p_start: e.start ?? null, p_end: e.end ?? null })
    setBusy(false)
    if (error) { setMsg('❌ ' + t(error.message)); return }
    setMsg('✅ ' + t('Saved for {day}. The CEO will check it.', { day: label(day) })); setOpen(null); load()
  }
  return (
    <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 space-y-2">
      {days.length > 0 && <p className="text-sm font-semibold text-amber-900">🚗 {t('Vehicle km missing')}</p>}
      {days.map(d => (
        <div key={d.day} className="rounded-lg bg-white/70 p-2">
          <div className="flex items-center justify-between gap-2 text-sm">
            <span className="text-slate-700">{label(d.day)}{d.start != null && <span className="text-xs text-slate-500"> · {t('morning')} {km(d.start)} km</span>}</span>
            {open !== d.day && <button type="button" onClick={() => setOpen(d.day)} className="text-xs font-semibold text-green-700 underline">{t('Enter km')}</button>}
          </div>
          {open === d.day && <div className="mt-2"><LateReadings userId={userId} busy={busy} onCancel={() => setOpen(null)} onSubmit={e => save(d.day, e)} /></div>}
        </div>
      ))}
      {msg && <p className="text-xs text-slate-600">{msg}</p>}
    </div>
  )
}
