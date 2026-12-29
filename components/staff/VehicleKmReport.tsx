'use client'

// Vehicle km on the Attendance report (supabase/vehicle_km_v1.sql): each day's vehicle, odometer readings, km,
// the odometer photos and what the AI read from them (vehicle_km_photo_v1.sql), a GPS estimate, and the amount at the CEO's per-km rate (petrol / electric). The CEO sets the rates, approves
// (or approves fewer km), rejects with a reason, and enters missing days. Team viewers see everyone; others see themselves.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { useAutoRefresh } from '@/lib/auto-refresh'
import { useI18n } from '@/lib/i18n'
import { Car, Download, Settings2 } from 'lucide-react'
import { downloadBlob } from '@/lib/xlsx-write'
import { vehicleKmWorkbook, type KmDay } from '@/lib/vehicle-km-xlsx'
import { VEHICLE_LABEL, type Vehicle } from './VehicleKm'
import { odoPhotoUrls } from '@/lib/odo-photo'

interface Rates { petrol_rate: number | null; ev_rate: number | null; max_day_km: number }
const DEFAULT_RATES: Rates = { petrol_rate: null, ev_rate: null, max_day_km: 400 }
const km = (n: number | null | undefined) => n == null ? '–' : Number(n).toLocaleString('en-IN', { maximumFractionDigits: 1 })
const rupee = (n: number) => '₹' + Number(n).toLocaleString('en-IN', { minimumFractionDigits: Number(n) % 1 ? 2 : 0, maximumFractionDigits: 2 })
const STATUS: Record<string, [string, string]> = {
  pending: ['Waiting for approval', 'bg-amber-100 text-amber-800'], approved: ['Approved', 'bg-green-100 text-green-700'],
  rejected: ['Rejected', 'bg-slate-100 text-slate-500'], missing: ['km missing', 'bg-red-100 text-red-700'], not_yet: ['Not yet', 'bg-slate-50 text-slate-400'],
}
// GPS is a straight line between clock-in / clock-out points: roads are longer, so only a big gap is worth a look
export const gpsGap = (d: KmDay) => d.km != null && d.gps_km != null && d.km > 15 && d.km > d.gps_km * 2.5 + 10

export default function VehicleKmReport({ from, to, view, isCeo, seesTeam }: { from: string; to: string; view: 'week' | 'month'; isCeo: boolean; seesTeam: boolean }) {
  const supabase = createClient()
  const { t, loc } = useI18n()
  const [rows, setRows] = useState<KmDay[] | null>(null)
  const [rates, setRates] = useState<Rates>(DEFAULT_RATES)
  const [draft, setDraft] = useState({ petrol: '', ev: '', max: '400' })
  const [showRates, setShowRates] = useState(false)
  const [who, setWho] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  const [edit, setEdit] = useState<Record<string, { km?: string; note?: string; vehicle?: Vehicle; start?: string; end?: string; set?: boolean }>>({})
  const [needsDb, setNeedsDb] = useState(false)
  const [photos, setPhotos] = useState<Record<string, string>>({})   // path → short-lived link (private bucket)

  const load = useCallback(async () => {
    const [{ data, error }, { data: cfg }] = await Promise.all([
      supabase.rpc('vehicle_km_days', { p_from: from, p_to: to }),
      supabase.from('business_settings').select('data').eq('key', 'vehicle_km').maybeSingle(),
    ])
    if (error) { setNeedsDb(/vehicle_km_days|schema cache|does not exist/i.test(error.message)); setRows([]); return }
    setNeedsDb(false)
    const list = (data ?? []) as KmDay[]
    setRows(list)
    odoPhotoUrls(supabase, list.flatMap(d => [d.start_photo ?? '', d.end_photo ?? ''])).then(setPhotos)
    const r = { ...DEFAULT_RATES, ...((cfg?.data as Partial<Rates> | null) ?? {}) }
    setRates(r); setDraft({ petrol: r.petrol_rate == null ? '' : String(r.petrol_rate), ev: r.ev_rate == null ? '' : String(r.ev_rate), max: String(r.max_day_km ?? 400) })
  }, [from, to])   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load() }, [load])
  useAutoRefresh(load)

  const people = useMemo(() => {
    const m = new Map<string, KmDay[]>()
    for (const r of rows ?? []) { if (!m.has(r.employee_id)) m.set(r.employee_id, []); m.get(r.employee_id)!.push(r) }
    return Array.from(m.values())
  }, [rows])
  useEffect(() => { if (!seesTeam && people.length === 1) setWho(people[0][0].employee_id) }, [people, seesTeam])

  if (needsDb) return isCeo ? <p className="text-xs text-slate-400">{t('Vehicle km: run supabase/vehicle_km_v1.sql in Supabase to switch it on.')}</p> : null
  if (!rows || (!rows.length && !isCeo)) return null

  const flash = (m: string) => { setMsg(m); setTimeout(() => setMsg(''), 4000) }
  const dLabel = (d: string) => new Date(d + 'T00:00:00Z').toLocaleDateString(loc, { timeZone: 'UTC', weekday: 'short', day: '2-digit', month: 'short' })
  const sum = (ds: KmDay[]) => ds.reduce((s, d) => {
    if (d.vehicle === 'petrol') s.petrol += Number(d.approved_km ?? d.km ?? 0)
    if (d.vehicle === 'ev') s.ev += Number(d.approved_km ?? d.km ?? 0)
    if (d.status === 'approved') s.paid += Number(d.amount ?? 0)
    if (d.status === 'pending') { s.pending++; s.due += Number(d.amount ?? 0) }
    if (d.status === 'missing') s.missing++
    return s
  }, { petrol: 0, ev: 0, paid: 0, due: 0, pending: 0, missing: 0 })
  const total = sum(rows)

  const saveRates = async () => {
    const p = draft.petrol.trim() === '' ? null : Number(draft.petrol), e = draft.ev.trim() === '' ? null : Number(draft.ev), mx = Number(draft.max)
    if ((p != null && !(p >= 0 && p <= 100)) || (e != null && !(e >= 0 && e <= 100))) { flash('Rates must be between ₹0 and ₹100 per km.'); return }
    if (!(mx >= 10 && mx <= 2000)) { flash('The daily limit must be between 10 and 2000 km.'); return }
    const { data: { user } } = await supabase.auth.getUser()
    const { error } = await supabase.from('business_settings').upsert({ key: 'vehicle_km', data: { petrol_rate: p, ev_rate: e, max_day_km: Math.round(mx) }, updated_by: user?.id, updated_at: new Date().toISOString() })
    if (error) { flash('❌ ' + error.message); return }
    flash('✅ Vehicle km rates saved. Days already approved keep their rate.'); setShowRates(false); load()
  }
  const decide = async (d: KmDay, status: 'approved' | 'rejected' | 'pending') => {
    const key = d.employee_id + d.day, e = edit[key] ?? {}
    const kmIn = e.km?.trim() ? Number(e.km) : null
    if (status === 'approved' && kmIn != null && !(kmIn >= 0 && kmIn <= Number(d.km))) { flash(`Approve between 0 and ${km(d.km)} km.`); return }
    if (status === 'rejected' && !(e.note ?? '').trim()) { flash('Write a reason to reject.'); return }
    setBusy(true)
    const { error } = await supabase.rpc('vehicle_day_decide', { p_employee: d.employee_id, p_day: d.day, p_status: status, p_km: kmIn, p_note: e.note?.trim() || null })
    setBusy(false)
    if (error) { flash('❌ ' + error.message); return }
    flash(status === 'approved' ? '✅ Approved' : status === 'rejected' ? 'Rejected' : 'Back to waiting'); load()
  }
  const approveAll = async () => {
    const due = (who ? rows.filter(r => r.employee_id === who) : rows).filter(d => d.status === 'pending' && !d.flags && !gpsGap(d))
    if (!due.length) { flash('Nothing to approve: days with a warning must be checked one by one.'); return }
    if (!confirm(`Approve ${due.length} day(s) at the km entered? Days with a warning are left for you to check.`)) return
    setBusy(true)
    for (const d of due) {
      const { error } = await supabase.rpc('vehicle_day_decide', { p_employee: d.employee_id, p_day: d.day, p_status: 'approved', p_km: null, p_note: null })
      if (error) { setBusy(false); flash('❌ ' + error.message); load(); return }
    }
    setBusy(false); flash(`✅ Approved ${due.length} day(s)`); load()
  }
  const setReadings = async (d: KmDay) => {
    const key = d.employee_id + d.day, e = edit[key] ?? {}
    if (!e.vehicle) { flash('Choose the vehicle.'); return }
    if ((e.note ?? '').trim().length < 3) { flash('Say why you are entering or changing these readings.'); return }
    setBusy(true)
    const { error } = await supabase.rpc('vehicle_day_submit', { p_day: d.day, p_employee: d.employee_id, p_vehicle: e.vehicle,
      p_start: e.vehicle === 'none' ? null : Number(e.start), p_end: e.vehicle === 'none' ? null : Number(e.end), p_note: e.note!.trim() })
    setBusy(false)
    if (error) { flash('❌ ' + error.message); return }
    setEdit({ ...edit, [key]: {} }); flash('✅ Readings saved'); load()
  }
  // Typed numbers that differ from the photos (e.g. TRIP instead of ODO): save what the AI read from both photos
  const photoFix = (d: KmDay) => d.status !== 'approved' && (d.vehicle === 'petrol' || d.vehicle === 'ev') && d.start_read != null && d.end_read != null
    && Number(d.end_read) >= Number(d.start_read)
    && (Math.abs(Number(d.start_read) - Number(d.start_km)) >= 1 || Math.abs(Number(d.end_read) - Number(d.end_km)) >= 1)
  const applyPhotos = async (d: KmDay) => {
    setBusy(true)
    const { error } = await supabase.rpc('vehicle_day_submit', { p_day: d.day, p_employee: d.employee_id, p_vehicle: d.vehicle,
      p_start: Number(d.start_read), p_end: Number(d.end_read), p_note: `ODO from the photos (typed ${km(d.start_km)} → ${km(d.end_km)})` })
    setBusy(false)
    if (error) { flash('❌ ' + error.message); return }
    flash('✅ Readings saved'); load()
  }
  const exportXlsx = () => downloadBlob(vehicleKmWorkbook({ rows: who ? rows.filter(r => r.employee_id === who) : rows, from, to, view, rates }), `vehicle-km-${from}-to-${to}.xlsx`)
  const set = (key: string, v: Partial<NonNullable<typeof edit[string]>>) => setEdit({ ...edit, [key]: { ...edit[key], ...v } })
  const rateText = (v: number | null) => v == null ? t('not set') : `${rupee(v)}/km`

  const shown = who ? people.filter(p => p[0].employee_id === who) : people
  return (
    <div className="border-t-4 border-slate-100">
      <div className="px-5 py-4 border-b border-slate-100 flex flex-wrap items-center gap-3">
        <Car size={18} className="text-green-700" />
        <h3 className="font-semibold text-slate-800">{t('Vehicle km')}</h3>
        <span className="text-xs text-slate-500">{t('Petrol')} {rateText(rates.petrol_rate)} · {t('Electric')} {rateText(rates.ev_rate)}</span>
        <span className="ml-auto flex flex-wrap gap-2">
          {isCeo && <button onClick={() => setShowRates(s => !s)} className="text-xs border border-slate-200 rounded-lg px-2.5 py-1.5 hover:bg-slate-50 flex items-center gap-1"><Settings2 size={13} /> {t('Rates')}</button>}
          {isCeo && total.pending > 0 && <button onClick={approveAll} disabled={busy} className="text-xs bg-green-600 text-white rounded-lg px-2.5 py-1.5 hover:bg-green-700 disabled:opacity-50">{t('Approve all without warnings')}</button>}
          {rows.length > 0 && <button onClick={exportXlsx} className="text-xs border border-slate-200 rounded-lg px-2.5 py-1.5 hover:bg-slate-50 flex items-center gap-1"><Download size={13} /> Excel</button>}
        </span>
      </div>

      {isCeo && showRates && (
        <div className="px-5 py-4 bg-slate-50 border-b border-slate-100 flex flex-wrap items-end gap-3 text-sm">
          <label className="text-xs text-slate-600">{t('Petrol ₹ per km')}<input inputMode="decimal" value={draft.petrol} onChange={e => setDraft({ ...draft, petrol: e.target.value })} placeholder={t('not set')} className="mt-1 block w-28 border border-slate-200 rounded px-2 py-1.5" /></label>
          <label className="text-xs text-slate-600">{t('Electric ₹ per km')}<input inputMode="decimal" value={draft.ev} onChange={e => setDraft({ ...draft, ev: e.target.value })} placeholder={t('not set')} className="mt-1 block w-28 border border-slate-200 rounded px-2 py-1.5" /></label>
          <label className="text-xs text-slate-600">{t('Most km in a day')}<input inputMode="numeric" value={draft.max} onChange={e => setDraft({ ...draft, max: e.target.value })} className="mt-1 block w-24 border border-slate-200 rounded px-2 py-1.5" /></label>
          <button onClick={saveRates} className="bg-green-600 text-white rounded-lg px-3 py-1.5 text-sm hover:bg-green-700">{t('Save')}</button>
          <p className="w-full text-xs text-slate-500">{t('A day is paid at the rate on the day you approve it. Leave a rate empty until you decide it.')}</p>
        </div>
      )}

      <div className="px-5 py-3 grid grid-cols-2 sm:grid-cols-5 gap-3 text-sm border-b border-slate-100">
        <div><p className="text-xs text-slate-500">{t('Petrol km')}</p><p className="font-semibold">{km(total.petrol)}</p></div>
        <div><p className="text-xs text-slate-500">{t('Electric km')}</p><p className="font-semibold">{km(total.ev)}</p></div>
        <div><p className="text-xs text-slate-500">{t('Approved')}</p><p className="font-semibold text-green-700">{rupee(total.paid)}</p></div>
        <div><p className="text-xs text-slate-500">{t('Waiting')}</p><p className="font-semibold text-amber-700">{total.pending} · {rupee(total.due)}</p></div>
        <div><p className="text-xs text-slate-500">{t('km missing')}</p><p className={`font-semibold ${total.missing ? 'text-red-600' : ''}`}>{total.missing}</p></div>
      </div>

      {!rows.length && <p className="px-5 py-4 text-sm text-slate-500">{t('No vehicle km in this period. Tick "Vehicle km" for a person in User Management to start.')}</p>}

      {seesTeam && people.length > 1 && (
        <div className="px-5 py-2 flex flex-wrap gap-1.5 border-b border-slate-100">
          <button onClick={() => setWho(null)} className={`text-xs rounded-full px-2.5 py-1 ${!who ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-600'}`}>{t('Everyone')}</button>
          {people.map(p => { const s = sum(p); return (
            <button key={p[0].employee_id} onClick={() => setWho(p[0].employee_id)} className={`text-xs rounded-full px-2.5 py-1 ${who === p[0].employee_id ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-600'}`}>
              {p[0].full_name} · {km(s.petrol + s.ev)} km{s.missing ? ` · ${s.missing}⚠` : ''}
            </button>) })}
        </div>
      )}

      {shown.map(p => (
        <div key={p[0].employee_id}>
          {(seesTeam && !who) && <p className="px-5 pt-3 text-sm font-semibold text-slate-700">{p[0].full_name}{p[0].designation ? <span className="font-normal text-slate-400"> · {p[0].designation}</span> : null}</p>}
          <ul className="divide-y divide-slate-50">
            {p.map(d => {
              const key = d.employee_id + d.day, e = edit[key] ?? {}
              const [sl, sc] = STATUS[d.status] ?? [d.status, 'bg-slate-100']
              return (
                <li key={key} className="px-5 py-2.5 text-sm flex flex-wrap items-center gap-x-4 gap-y-1.5">
                  <span className="w-28 text-slate-700">{dLabel(d.day)}</span>
                  {d.vehicle ? <span className="text-slate-700">
                    {t(VEHICLE_LABEL[d.vehicle as Vehicle] ?? d.vehicle)}
                    {d.vehicle !== 'none' && <> · {km(d.start_km)} → {km(d.end_km)} = <strong>{km(d.km)} km</strong></>}
                    {d.approved_km != null && d.status === 'approved' && Number(d.approved_km) !== Number(d.km) && <span className="text-green-700"> ({t('approved {n} km', { n: km(d.approved_km) })})</span>}
                  </span> : <span className="text-slate-400">{d.sessions ? t('{n} sessions', { n: d.sessions }) : ''}</span>}
                  {(d.start_photo || d.end_photo) && <span className="flex items-center gap-1">
                    {([['start', d.start_photo, d.start_read, d.start_km], ['end', d.end_photo, d.end_read, d.end_km]] as const).map(([k, path, read, typed]) => path && photos[path] ? (
                      <a key={k} href={photos[path]} target="_blank" rel="noreferrer"
                        title={`${t(k === 'start' ? 'Morning photo' : 'Evening photo')}: ${read == null ? t('the AI could not read it') : t('the AI read {n}', { n: km(read) })}`}
                        className={`relative block h-9 w-12 overflow-hidden rounded border ${read != null && typed != null && Math.abs(Number(read) - Number(typed)) >= 1 ? 'border-red-400' : 'border-slate-200'}`}>
                        <img src={photos[path]} alt="" className="h-full w-full object-cover" />
                        <span className="absolute bottom-0 left-0 bg-black/60 px-0.5 text-[8px] leading-tight text-white">{k === 'start' ? 'AM' : 'PM'}</span>
                      </a>) : null)}
                  </span>}
                  {d.vehicle && d.vehicle !== 'none' && !d.start_photo && !d.end_photo && d.end_km != null && <span className="text-[11px] px-1.5 rounded bg-slate-100 text-slate-500">{t('no photo')}</span>}
                  {d.gps_km != null && d.vehicle !== 'none' && <span className={`text-[11px] px-1.5 rounded ${gpsGap(d) ? 'bg-red-50 text-red-700' : 'bg-slate-50 text-slate-500'}`} title={t('Straight line from the office through each clock-in and clock-out and back. Roads are longer.')}>GPS ≈ {km(d.gps_km)} km</span>}
                  {d.flags && <span className="text-[11px] px-1.5 rounded bg-red-50 text-red-700">⚠ {d.flags}</span>}
                  {d.entered_late && <span className="text-[11px] px-1.5 rounded bg-blue-50 text-blue-700">{t('entered later')}</span>}
                  <span className="ml-auto flex flex-wrap items-center gap-2">
                    {d.amount != null && d.status !== 'missing' && d.vehicle !== 'none' && <span className="text-xs text-slate-600">{rupee(Number(d.amount))}</span>}
                    {d.amount == null && d.vehicle && d.vehicle !== 'none' && <span className="text-[11px] text-slate-400">{t('rate not set')}</span>}
                    <span className={`text-xs px-2 py-0.5 rounded-full ${sc}`}>{t(sl)}{d.note && d.status === 'rejected' ? ` · ${d.note}` : ''}</span>
                    {isCeo && d.status === 'pending' && <>
                      {d.vehicle !== 'none' && <input inputMode="decimal" value={e.km ?? ''} onChange={ev => set(key, { km: ev.target.value })} placeholder={`${km(d.km)} km`} aria-label="km to approve" className="w-20 border border-slate-200 rounded px-2 py-0.5 text-sm" />}
                      <input value={e.note ?? ''} onChange={ev => set(key, { note: ev.target.value })} placeholder="Note (needed to reject)" maxLength={300} className="w-36 border border-slate-200 rounded px-2 py-0.5 text-xs" />
                      <button onClick={() => decide(d, 'approved')} disabled={busy} className="text-xs bg-green-600 hover:bg-green-700 text-white px-2.5 py-1 rounded disabled:opacity-50">Approve</button>
                      <button onClick={() => decide(d, 'rejected')} disabled={busy} className="text-xs border border-red-200 text-red-700 px-2.5 py-1 rounded hover:bg-red-50 disabled:opacity-50">Reject</button>
                    </>}
                    {isCeo && (d.status === 'approved' || d.status === 'rejected') && <button onClick={() => decide(d, 'pending')} disabled={busy} className="text-xs text-green-700 hover:underline">Undo</button>}
                    {isCeo && photoFix(d) && <button onClick={() => applyPhotos(d)} disabled={busy} className="text-xs border border-amber-300 bg-amber-50 text-amber-800 px-2.5 py-1 rounded hover:bg-amber-100 disabled:opacity-50">Use ODO from photos: {km(d.start_read)} → {km(d.end_read)}</button>}
                    {isCeo && d.status !== 'not_yet' && <button onClick={() => set(key, { set: !e.set })} className="text-xs text-slate-500 hover:underline">{d.status === 'missing' ? 'Enter km' : 'Change'}</button>}
                  </span>
                  {isCeo && e.set && (
                    <div className="w-full flex flex-wrap items-center gap-2 rounded-lg bg-slate-50 p-2">
                      <select value={e.vehicle ?? ''} onChange={ev => set(key, { vehicle: ev.target.value as Vehicle })} className="border border-slate-200 rounded px-2 py-1 text-xs">
                        <option value="">Vehicle…</option><option value="petrol">Petrol</option><option value="ev">Electric</option><option value="none">No own vehicle</option>
                      </select>
                      {e.vehicle && e.vehicle !== 'none' && <>
                        <input inputMode="decimal" value={e.start ?? ''} onChange={ev => set(key, { start: ev.target.value })} placeholder="Start reading" className="w-28 border border-slate-200 rounded px-2 py-1 text-xs" />
                        <input inputMode="decimal" value={e.end ?? ''} onChange={ev => set(key, { end: ev.target.value })} placeholder="End reading" className="w-28 border border-slate-200 rounded px-2 py-1 text-xs" />
                      </>}
                      <input value={e.note ?? ''} onChange={ev => set(key, { note: ev.target.value })} placeholder="Reason (they can see it)" maxLength={300} className="w-48 border border-slate-200 rounded px-2 py-1 text-xs" />
                      <button onClick={() => setReadings(d)} disabled={busy} className="text-xs bg-slate-800 text-white px-2.5 py-1 rounded disabled:opacity-50">Save readings</button>
                    </div>
                  )}
                </li>)
            })}
          </ul>
        </div>
      ))}
      {msg && <div className="fixed bottom-5 left-1/2 -translate-x-1/2 bg-slate-900 text-white text-sm px-4 py-2.5 rounded-lg shadow-lg z-50">{t(msg)}</div>}
    </div>
  )
}
