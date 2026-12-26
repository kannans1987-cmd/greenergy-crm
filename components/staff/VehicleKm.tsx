'use client'

// Vehicle km (supabase/vehicle_km_v1.sql). For people the CEO ticked "Vehicle km" in User Management:
//   · VehicleKmClockOut — at the last clock-out of the day: which vehicle, the morning reading and the reading now.
//   · VehicleKmMissing  — days with attendance but no readings (forgot to mark the last clock-out), up to 7 days back.
import { useCallback, useEffect, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { Car, Zap, Footprints } from 'lucide-react'
import { useI18n } from '@/lib/i18n'

export type Vehicle = 'petrol' | 'ev' | 'none'
export interface KmEntry { last: boolean; vehicle?: Vehicle; start?: number; end?: number }

export const VEHICLE_LABEL: Record<Vehicle, string> = { petrol: 'Petrol', ev: 'Electric', none: 'No own vehicle' }
const num = (s: string) => (s.trim() === '' ? NaN : Number(s.replace(/,/g, '')))
const km = (n: number) => Number(n).toLocaleString('en-IN', { maximumFractionDigits: 1 })
const istToday = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10)
const addDays = (d: string, n: number) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10) }

/** The latest reading this person entered (a hint for the morning reading) */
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

function Readings({ userId, busy, submitLabel, onSubmit, onCancel }: {
  userId: string | null; busy: boolean; submitLabel: string; onSubmit: (e: { vehicle: Vehicle; start?: number; end?: number }) => void; onCancel: () => void
}) {
  const { t } = useI18n()
  const last = useLastReading(userId)
  const [vehicle, setVehicle] = useState<Vehicle | null>(null)
  const [start, setStart] = useState('')
  const [end, setEnd] = useState('')
  const [err, setErr] = useState('')
  useEffect(() => { if (last && !vehicle && last.vehicle !== 'none') setVehicle(last.vehicle) }, [last, vehicle])

  const s = num(start), e = num(end)
  const dist = Number.isFinite(s) && Number.isFinite(e) && e >= s ? e - s : null
  const submit = () => {
    setErr('')
    if (!vehicle) return setErr(t('Choose the vehicle you used today.'))
    if (vehicle === 'none') return onSubmit({ vehicle })
    if (!Number.isFinite(s) || !Number.isFinite(e)) return setErr(t('Enter both odometer readings.'))
    if (s < 0 || e < 0) return setErr(t('Check the odometer readings.'))
    if (e < s) return setErr(t('The reading now must be more than the starting reading.'))
    onSubmit({ vehicle, start: s, end: e })
  }
  const opt = (v: Vehicle, Icon: typeof Car) => (
    <button type="button" key={v} onClick={() => setVehicle(v)} aria-pressed={vehicle === v}
      className={`flex-1 min-w-[6.5rem] flex items-center justify-center gap-1.5 rounded-lg border px-2 py-2 text-sm font-medium ${
        vehicle === v ? 'border-green-600 bg-green-50 text-green-800 ring-1 ring-green-600' : 'border-slate-200 text-slate-600 hover:bg-slate-50'}`}>
      <Icon size={15} /> {t(VEHICLE_LABEL[v])}
    </button>)

  return (
    <div className="space-y-3">
      <div>
        <p className="text-xs font-semibold text-slate-600 mb-1.5">{t('Vehicle used today')}</p>
        <div className="flex flex-wrap gap-2">{opt('petrol', Car)}{opt('ev', Zap)}{opt('none', Footprints)}</div>
      </div>
      {vehicle && vehicle !== 'none' && (
        <div className="grid grid-cols-2 gap-2">
          <label className="text-xs font-semibold text-slate-600">
            {t('Odometer at start (morning)')}
            <input inputMode="decimal" value={start} onChange={ev => setStart(ev.target.value)} placeholder={last && last.vehicle === vehicle ? t('last: {n}', { n: km(last.end_km) }) : '0'}
              className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-base font-normal text-slate-800 focus:border-green-500 focus:outline-none" />
          </label>
          <label className="text-xs font-semibold text-slate-600">
            {t('Odometer now')}
            <input inputMode="decimal" value={end} onChange={ev => setEnd(ev.target.value)} placeholder="0"
              className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-base font-normal text-slate-800 focus:border-green-500 focus:outline-none" />
          </label>
          <p className="col-span-2 text-sm text-slate-700">{dist !== null ? <>🚗 <strong>{km(dist)} km</strong> {t('today')}</> : <span className="text-slate-400">{t('Office → site → office, the whole day')}</span>}</p>
        </div>
      )}
      {vehicle === 'none' && <p className="text-xs text-slate-500">{t('No km is claimed today (e.g. you went in the company vehicle or with a colleague).')}</p>}
      {err && <p className="text-sm text-red-600">{err}</p>}
      <div className="flex gap-2">
        <button type="button" onClick={onCancel} disabled={busy} className="flex-1 rounded-lg border border-slate-200 py-2.5 text-sm text-slate-600 hover:bg-slate-50">{t('Cancel')}</button>
        <button type="button" onClick={submit} disabled={busy} className="flex-[2] rounded-lg bg-red-500 py-2.5 text-sm font-bold text-white hover:bg-red-600 disabled:opacity-50">{submitLabel}</button>
      </div>
    </div>
  )
}

/** Shown when a "Vehicle km" person presses Clock Out. askLast: they may clock in again today (field staff, lunch). */
export function VehicleKmClockOut({ userId, askLast, nextLabel, busy, onDone, onCancel }: {
  userId: string | null; askLast: boolean; nextLabel: string; busy: boolean; onDone: (e: KmEntry) => void; onCancel: () => void
}) {
  const { t } = useI18n()
  const [last, setLast] = useState<boolean | null>(askLast ? null : true)
  return (
    <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-4 space-y-3">
      {last === null ? <>
        <p className="text-sm font-semibold text-slate-800">{t('Is this your last clock-out today?')}</p>
        <div className="flex flex-col gap-2 sm:flex-row">
          <button type="button" onClick={() => setLast(true)} className="flex-1 rounded-lg bg-slate-900 py-2.5 text-sm font-semibold text-white hover:bg-slate-800">{t('Yes, done for the day')}</button>
          <button type="button" onClick={() => onDone({ last: false })} disabled={busy} className="flex-1 rounded-lg border border-slate-300 bg-white py-2.5 text-sm text-slate-700 hover:bg-slate-50">{t(nextLabel)}</button>
        </div>
        <button type="button" onClick={onCancel} className="text-xs text-slate-500 underline">{t('Cancel')}</button>
      </> : <>
        <p className="text-sm font-semibold text-slate-800">🚗 {t('Vehicle km for today (required)')}</p>
        <Readings userId={userId} busy={busy} submitLabel={t('Clock Out')} onCancel={onCancel} onSubmit={e => onDone({ last: true, ...e })} />
      </>}
    </div>
  )
}

interface MissDay { day: string }
/** Days in the last week with attendance but no readings: enter them (marked "entered later" for the CEO) */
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
      supabase.from('vehicle_days').select('day').eq('employee_id', userId).gte('day', from),
    ])
    if (error) { setDays([]); return }
    const have = new Set((veh ?? []).map((v: { day: string }) => v.day))
    const miss = Array.from(new Set((att ?? []).map((a: { date: string }) => a.date))).filter(d => !have.has(d)).sort().reverse()
    setDays(miss.map(day => ({ day })))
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
            <span className="text-slate-700">{label(d.day)}</span>
            {open !== d.day && <button type="button" onClick={() => setOpen(d.day)} className="text-xs font-semibold text-green-700 underline">{t('Enter km')}</button>}
          </div>
          {open === d.day && <div className="mt-2"><Readings userId={userId} busy={busy} submitLabel={t('Save')} onCancel={() => setOpen(null)} onSubmit={e => save(d.day, e)} /></div>}
        </div>
      ))}
      {msg && <p className="text-xs text-slate-600">{msg}</p>}
    </div>
  )
}
