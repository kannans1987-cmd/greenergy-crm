// Vehicle km Excel export (supabase/vehicle_km_v1.sql → vehicle_km_days): a summary per person for payment,
// and every day with the readings, km, GPS estimate, rate, amount and decision.
import { buildXlsx, excelDate, type XCell, type XStyle, type XValue } from './xlsx-write'

export interface KmDay {
  employee_id: string; full_name: string; designation: string | null; day: string; sessions: number
  first_in: string | null; last_out: string | null; open_session: boolean
  vehicle: 'petrol' | 'ev' | 'none' | null; start_km: number | null; end_km: number | null; km: number | null; gps_km: number | null
  status: 'pending' | 'approved' | 'rejected' | 'missing' | 'not_yet'; approved_km: number | null; rate: number | null; amount: number | null
  entered_late: boolean; flags: string | null; note: string | null
  start_photo?: string | null; end_photo?: string | null; start_read?: number | null; end_read?: number | null   // vehicle_km_photo_v1.sql
}

const MONEY = '"₹"#,##0.00;-"₹"#,##0.00;"–"'
const KM = '#,##0.0'
const HEAD: XStyle = { bold: true, color: 'FFFFFF', bg: '1F6F43', border: true, align: 'center', wrap: true }
const cell = (v: XValue, s: XStyle = {}): XCell => ({ v, s: { border: true, ...s } })
const VEH: Record<string, string> = { petrol: 'Petrol', ev: 'Electric', none: 'No own vehicle' }
const STATUS: Record<string, string> = { pending: 'Waiting for approval', approved: 'Approved', rejected: 'Rejected', missing: 'km missing', not_yet: 'Not yet' }
const dLabel = (d: string, opt: Intl.DateTimeFormatOptions) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-IN', { timeZone: 'UTC', ...opt })
const tm = (iso: string | null) => iso ? new Date(iso).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' }).replace(' ', '').toUpperCase() : ''

export function vehicleKmWorkbook(opts: { rows: KmDay[]; from: string; to: string; view: 'week' | 'month'; rates: { petrol_rate: number | null; ev_rate: number | null }; company?: string }): Blob {
  const { rows, from, to, view, rates } = opts
  const company = opts.company ?? 'Greenergy'
  const period = view === 'week'
    ? `Week ${dLabel(from, { day: '2-digit', month: 'short' })} – ${dLabel(to, { day: '2-digit', month: 'short', year: 'numeric' })}`
    : dLabel(from, { month: 'long', year: 'numeric' })
  const made = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' })
  const rateText = (r: number | null) => r == null ? 'not set' : `₹${r}/km`
  const subtitle = `${period} · Rates: Petrol ${rateText(rates.petrol_rate)}, Electric ${rateText(rates.ev_rate)} · Downloaded ${made}`

  // ---------- Summary per person ----------
  const people = new Map<string, KmDay[]>()
  for (const r of rows) { if (!people.has(r.employee_id)) people.set(r.employee_id, []); people.get(r.employee_id)!.push(r) }
  const sumHead = ['#', 'Name', 'Designation', 'Days with km', 'Petrol km', 'Electric km', 'Approved km', 'Approved ₹', 'Waiting days', 'Waiting ₹ (at today\'s rate)', 'Rejected days', 'km missing days', 'Days with a warning']
  const sRows: XCell[][] = [
    [cell(`${company} — Vehicle km`, { bold: true, size: 14, border: false })],
    [cell(subtitle, { italic: true, color: '64748B', border: false })], [],
    sumHead.map((h, i) => cell(h, { ...HEAD, align: i === 1 || i === 2 ? 'left' : 'center' })),
  ]
  let n = 0
  const tot = { days: 0, petrol: 0, ev: 0, appKm: 0, appRs: 0, wait: 0, waitRs: 0, rej: 0, miss: 0, warn: 0 }
  for (const ds of Array.from(people.values()).sort((a, b) => a[0].full_name.localeCompare(b[0].full_name))) {
    const s = { days: 0, petrol: 0, ev: 0, appKm: 0, appRs: 0, wait: 0, waitRs: 0, rej: 0, miss: 0, warn: 0 }
    for (const d of ds) {
      const k = Number(d.km ?? 0)
      if (d.vehicle && d.vehicle !== 'none') s.days++
      if (d.vehicle === 'petrol') s.petrol += k
      if (d.vehicle === 'ev') s.ev += k
      if (d.status === 'approved') { s.appKm += Number(d.approved_km ?? 0); s.appRs += Number(d.amount ?? 0) }
      if (d.status === 'pending') { s.wait++; s.waitRs += Number(d.amount ?? 0) }
      if (d.status === 'rejected') s.rej++
      if (d.status === 'missing') s.miss++
      if (d.flags) s.warn++
    }
    for (const k of Object.keys(tot) as (keyof typeof tot)[]) tot[k] += s[k]
    sRows.push([cell(++n, { align: 'center' }), cell(ds[0].full_name, { bold: true }), cell(ds[0].designation ?? ''),
      cell(s.days, { align: 'center' }), cell(s.petrol, { fmt: KM }), cell(s.ev, { fmt: KM }), cell(s.appKm, { fmt: KM }),
      cell(s.appRs, { fmt: MONEY, bold: true, color: '166534' }), cell(s.wait, { align: 'center' }), cell(s.waitRs, { fmt: MONEY }),
      cell(s.rej, { align: 'center' }), cell(s.miss, { align: 'center', color: s.miss ? 'B91C1C' : undefined }), cell(s.warn, { align: 'center' })])
  }
  const T: XStyle = { bold: true, bg: 'F1F5F9' }
  sRows.push([cell('', T), cell('Total', T), cell('', T), cell(tot.days, { ...T, align: 'center' }), cell(tot.petrol, { ...T, fmt: KM }), cell(tot.ev, { ...T, fmt: KM }),
    cell(tot.appKm, { ...T, fmt: KM }), cell(tot.appRs, { ...T, fmt: MONEY }), cell(tot.wait, { ...T, align: 'center' }), cell(tot.waitRs, { ...T, fmt: MONEY }),
    cell(tot.rej, { ...T, align: 'center' }), cell(tot.miss, { ...T, align: 'center' }), cell(tot.warn, { ...T, align: 'center' })])

  // ---------- Every day ----------
  const dHead = ['Name', 'Date', 'Day', 'Clock-ins', 'First in', 'Last out', 'Vehicle', 'Start reading', 'End reading', 'km', 'GPS estimate km',
    'Start photo reads', 'End photo reads', 'Status', 'Approved km', 'Rate ₹/km', 'Amount', 'Entered later', 'Warning', 'Note']
  const dRows: XCell[][] = [
    [cell(`${company} — Vehicle km, day by day`, { bold: true, size: 14, border: false })],
    [cell(subtitle, { italic: true, color: '64748B', border: false })], [],
    dHead.map(h => cell(h, HEAD)),
  ]
  for (const d of [...rows].sort((a, b) => a.full_name.localeCompare(b.full_name) || a.day.localeCompare(b.day))) {
    const red = d.status === 'missing' || !!d.flags
    dRows.push([cell(d.full_name), cell(excelDate(d.day), { fmt: 'dd-mmm-yyyy' }), cell(dLabel(d.day, { weekday: 'short' })), cell(d.sessions, { align: 'center' }),
      cell(tm(d.first_in)), cell(d.open_session && !d.last_out ? 'not clocked out' : tm(d.last_out)), cell(d.vehicle ? VEH[d.vehicle] : ''),
      cell(d.start_km, { fmt: KM }), cell(d.end_km, { fmt: KM }), cell(d.km, { fmt: KM, bold: true }), cell(d.gps_km, { fmt: KM, color: '64748B' }),
      cell(d.start_photo ? d.start_read ?? 'not readable' : d.vehicle && d.vehicle !== 'none' ? 'no photo' : '', { fmt: KM, color: '64748B' }),
      cell(d.end_photo ? d.end_read ?? 'not readable' : d.vehicle && d.vehicle !== 'none' ? 'no photo' : '', { fmt: KM, color: '64748B' }),
      cell(STATUS[d.status] ?? d.status, { color: red ? 'B91C1C' : d.status === 'approved' ? '166534' : undefined }),
      cell(d.approved_km, { fmt: KM }), cell(d.rate, { fmt: MONEY }), cell(d.amount, { fmt: MONEY }),
      cell(d.entered_late ? 'Yes' : ''), cell(d.flags ?? '', { color: 'B91C1C' }), cell(d.note ?? '')])
  }

  return buildXlsx([
    { name: 'Summary', rows: sRows, cols: [5, 26, 22, 11, 11, 11, 12, 13, 10, 16, 10, 12, 12], freeze: { rows: 4 }, heights: { 3: 32 }, merges: ['A1:M1', 'A2:M2'], tab: '1F6F43', landscape: true },
    { name: 'Day by day', rows: dRows, cols: [24, 12, 6, 9, 9, 12, 14, 12, 12, 9, 11, 13, 13, 18, 11, 10, 12, 10, 34, 30], freeze: { rows: 4, cols: 1 }, heights: { 3: 32 },
      merges: ['A1:T1', 'A2:T2'], filter: `A4:T${dRows.length}`, landscape: true },
  ])
}
