// Builds the colour-coded attendance + meal welfare Excel workbook from the attendance report's rows.
// Sheets: Summary (totals per person with highlight tiles), Calendar (one coloured cell per person per day),
// Daily detail (every day with filters) and Rules (the welfare rules in force and the colour key).
import { buildXlsx, excelDate, ref, type XCell, type XSheet, type XStyle, type XValue } from '@/lib/xlsx-write'

export interface AttDay {
  employee_id: string; full_name: string; designation: string | null; day: string
  first_in: string | null; last_out: string | null; open_session: boolean; sessions: number; worked_minutes: number
  late_minutes: number; late_excused: boolean; early_in: boolean; late_out: boolean; week_off: boolean
  leave_type: string | null; leave_half: boolean; eligible: number
  welfare_parts: string | null; half_day?: boolean; manual?: boolean
  sanction_status: 'sanctioned' | 'rejected' | null; sanction_amount: number | null; sanction_note: string | null
}
export interface AttRules {
  enabled: boolean; field_only: boolean; breakfast_before: string; breakfast_amount: number; lunch_amount: number
  daily_in_by: string; daily_out_from: string; daily_amount: number; half_amount: number; half_dinner_amount: number
  dinner_after: string; dinner_amount: number; weekoff_amount: number
}

// colours
const C = {
  brand: '14532D', head: '166534', sub: '475569', zebra: 'F8FAFC', total: 'E2E8F0',
  present: ['DCFCE7', '166534'], half: ['EDE9FE', '5B21B6'], leave: ['FEF3C7', '92400E'], absent: ['FEE2E2', 'B91C1C'],
  off: ['F1F5F9', '64748B'], late: ['FFEDD5', 'C2410C'], early: ['FEF9C3', '854D0E'], dinner: ['E0E7FF', '3730A3'],
  sanctioned: ['DCFCE7', '166534'], pending: ['FEF3C7', '92400E'], rejected: ['F1F5F9', '64748B'], open: ['FEE2E2', 'B91C1C'],
} as const
const MONEY = '"₹"#,##0.00;-"₹"#,##0.00;"–"'
const HOURS = '[h]:mm'
const DATE = 'dd-mmm-yyyy'

const LEAVE: Record<string, string> = { casual: 'Casual leave', sick: 'Sick leave', earned: 'Earned leave', absence: 'Absent (marked)', permission: 'Permission' }
const LEAVE_SHORT: Record<string, string> = { casual: 'CL', sick: 'SL', earned: 'EL', absence: 'Absent', permission: 'Perm' }
const tm = (iso: string | null) => iso ? new Date(iso).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' }).replace(' ', '').toUpperCase() : ''
const t12 = (t: string) => { const [h, m] = t.split(':').map(Number); return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}` }
const hm = (m: number) => `${Math.floor(m / 60)}h ${String(Math.round(m % 60)).padStart(2, '0')}m`
const rs = (n: number) => '₹' + Number(n).toLocaleString('en-IN', { minimumFractionDigits: Number(n) % 1 ? 2 : 0, maximumFractionDigits: 2 })
const dLabel = (d: string, opt: Intl.DateTimeFormatOptions) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-IN', { timeZone: 'UTC', ...opt })

type Kind = 'present' | 'half' | 'leave' | 'off' | 'absent' | 'upcoming'
const kindOf = (d: AttDay, today: string): Kind =>
  d.first_in ? (d.half_day || d.leave_half ? 'half' : 'present') : d.leave_type ? 'leave' : d.week_off ? 'off' : d.day >= today ? 'upcoming' : 'absent'
const STATUS: Record<Kind, string> = { present: 'Present', half: 'Half day', leave: 'Leave', off: 'Week off', absent: 'Absent', upcoming: '–' }
const statusColour = (k: Kind) => k === 'present' ? C.present : k === 'half' ? C.half : k === 'leave' ? C.leave : k === 'absent' ? C.absent : C.off
const isLate = (d: AttDay) => d.late_minutes > 0 && !d.late_excused
const decision = (d: AttDay) => d.sanction_status ?? (d.eligible > 0 ? 'pending' : null)

// style helpers
const cell = (v: XValue, s: XStyle): XCell => ({ v, s })
const base = (extra: XStyle = {}, zebra = false): XStyle => ({ border: true, ...(zebra ? { bg: C.zebra } : {}), ...extra })
const tint = ([bg, color]: readonly [string, string], extra: XStyle = {}): XStyle => ({ border: true, bg, color, ...extra })
const header = (align: XStyle['align'] = 'center'): XStyle => ({ bold: true, color: 'FFFFFF', bg: C.head, border: true, align, wrap: true })

interface Person { id: string; name: string; designation: string; days: AttDay[] }
interface Tot { present: number; half: number; leave: number; absent: number; off: number; minutes: number; workDays: number
  late: number; lateMin: number; early: number; dinner: number; eligible: number; sanctioned: number; pending: number; rejected: number; open: number }
function totals(days: AttDay[], today: string): Tot {
  const t: Tot = { present: 0, half: 0, leave: 0, absent: 0, off: 0, minutes: 0, workDays: 0, late: 0, lateMin: 0, early: 0, dinner: 0, eligible: 0, sanctioned: 0, pending: 0, rejected: 0, open: 0 }
  for (const d of days) {
    const k = kindOf(d, today)
    if (k === 'present') t.present += 1
    if (k === 'half') { t.present += 0.5; t.half++; if (d.leave_half) t.leave += 0.5 }
    if (k === 'leave') t.leave += d.leave_half ? 0.5 : 1
    if (k === 'absent') t.absent++
    if (k === 'off') t.off++
    if (d.first_in) t.workDays++
    t.minutes += d.worked_minutes
    if (isLate(d)) { t.late++; t.lateMin += d.late_minutes }
    if (d.early_in) t.early++
    if (d.late_out) t.dinner++
    if (d.open_session) t.open++
    t.eligible += Number(d.eligible)
    if (d.sanction_status === 'sanctioned') t.sanctioned += Number(d.sanction_amount ?? 0)
    if (d.sanction_status === 'rejected') t.rejected++
    if (!d.sanction_status && d.eligible > 0) t.pending += Number(d.eligible)
  }
  return t
}

function titleRows(title: string, subtitle: string, width: number, rows: XCell[][], merges: string[], heights: Record<number, number>) {
  rows.push([cell(title, { bold: true, size: 16, color: 'FFFFFF', bg: C.brand, valign: 'center' }), ...Array(width - 1).fill(cell(null, { bg: C.brand }))])
  rows.push([cell(subtitle, { italic: true, color: C.sub, bg: 'ECFDF5' }), ...Array(width - 1).fill(cell(null, { bg: 'ECFDF5' }))])
  merges.push(`A1:${ref(0, width - 1)}`, `A2:${ref(1, width - 1)}`)
  heights[0] = 30; heights[1] = 20
}

export function attendanceWorkbook(opts: { rows: AttDay[]; from: string; to: string; view: 'week' | 'month'; today: string; rules: AttRules; company?: string }): Blob {
  const { rows, from, to, view, today, rules } = opts
  const company = opts.company ?? 'Greenergy'
  const map = new Map<string, Person>()
  for (const d of rows) {
    if (!map.has(d.employee_id)) map.set(d.employee_id, { id: d.employee_id, name: d.full_name, designation: d.designation ?? '', days: [] })
    map.get(d.employee_id)!.days.push(d)
  }
  const people = Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name))
  for (const p of people) p.days.sort((a, b) => a.day.localeCompare(b.day))
  const dates: string[] = []
  for (let d = from; d <= to; d = new Date(Date.parse(d + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10)) dates.push(d)
  const period = view === 'week'
    ? `Week ${dLabel(from, { day: '2-digit', month: 'short' })} – ${dLabel(to, { day: '2-digit', month: 'short', year: 'numeric' })}`
    : dLabel(from, { month: 'long', year: 'numeric' })
  const made = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' })
  const subtitle = `${view === 'week' ? 'Weekly' : 'Monthly'} report · ${period} · ${people.length} staff · Downloaded ${made}`
  const all = totals(rows, today)

  // ---------- Summary ----------
  const sumHead = ['#', 'Name', 'Designation', 'Present days', 'Half days', 'Leave days', 'Absent days', 'Week offs', 'Hours worked',
    'Avg hours / working day', 'Late arrivals', 'Late minutes', 'Breakfast days (early in)', 'Dinner days (late out)', 'Not clocked out',
    'Welfare eligible', 'Sanctioned', 'Pending', 'Rejected days']
  const W = sumHead.length
  const sRows: XCell[][] = []; const sMerges: string[] = []; const sH: Record<number, number> = {}
  titleRows(`${company} — Attendance & Meal Welfare Summary`, subtitle, W, sRows, sMerges, sH)
  sRows.push([])
  // highlight tiles: label row + value row, each tile 3 columns wide
  const tiles: [string, string | number, readonly [string, string], string?][] = [
    ['Present days', all.present, C.present], ['Absent days', all.absent, C.absent], ['Late arrivals', all.late, C.late],
    ['Welfare eligible', all.eligible, C.leave, MONEY], ['Sanctioned', all.sanctioned, C.sanctioned, MONEY], ['Pending sanction', all.pending, C.pending, MONEY],
  ]
  const labelRow: XCell[] = [], valueRow: XCell[] = []
  tiles.forEach(([label, value, col, fmt], i) => {
    const c0 = 1 + i * 3
    while (labelRow.length < c0) { labelRow.push(null); valueRow.push(null) }
    labelRow.push(cell(label, { bold: true, color: col[1], bg: col[0], align: 'center', size: 10 }), cell(null, { bg: col[0] }), cell(null, { bg: col[0] }))
    valueRow.push(cell(value, { bold: true, size: 18, color: col[1], bg: col[0], align: 'center', fmt }), cell(null, { bg: col[0] }), cell(null, { bg: col[0] }))
    sMerges.push(`${ref(3, c0)}:${ref(3, c0 + 2)}`, `${ref(4, c0)}:${ref(4, c0 + 2)}`)
  })
  sRows.push(labelRow, valueRow); sH[3] = 18; sH[4] = 30
  sRows.push([])
  const hRow = sRows.length
  sRows.push(sumHead.map((h, i) => cell(h, header(i === 1 || i === 2 ? 'left' : 'center')))); sH[hRow] = 32
  people.forEach((p, i) => {
    const t = totals(p.days, today); const z = i % 2 === 1
    const n = (v: number, warn?: readonly [string, string], fmt?: string): XCell => cell(v, v > 0 && warn ? tint(warn, { align: 'center', bold: true, fmt }) : base({ align: 'center', fmt }, z))
    sRows.push([
      cell(i + 1, base({ align: 'center', color: C.sub }, z)), cell(p.name, base({ bold: true }, z)), cell(p.designation, base({ color: C.sub }, z)),
      n(t.present, C.present), n(t.half, C.half), n(t.leave, C.leave), n(t.absent, C.absent), n(t.off),
      cell(t.minutes / 1440, base({ align: 'center', fmt: HOURS }, z)),
      cell(t.workDays ? t.minutes / t.workDays / 1440 : 0, base({ align: 'center', fmt: HOURS }, z)),
      n(t.late, C.late), n(t.lateMin, C.late), n(t.early, C.early), n(t.dinner, C.dinner), n(t.open, C.open),
      cell(t.eligible, base({ fmt: MONEY, align: 'right', bold: true }, z)),
      cell(t.sanctioned, t.sanctioned > 0 ? tint(C.sanctioned, { fmt: MONEY, align: 'right', bold: true }) : base({ fmt: MONEY, align: 'right' }, z)),
      cell(t.pending, t.pending > 0 ? tint(C.pending, { fmt: MONEY, align: 'right', bold: true }) : base({ fmt: MONEY, align: 'right' }, z)),
      n(t.rejected, C.rejected),
    ])
  })
  const tot: XStyle = { bold: true, bg: C.total, border: true, align: 'center' }
  sRows.push([cell(null, tot), cell('TOTAL', { ...tot, align: 'left' }), cell(`${people.length} staff`, { ...tot, align: 'left' }),
    cell(all.present, tot), cell(all.half, tot), cell(all.leave, tot), cell(all.absent, tot), cell(all.off, tot),
    cell(all.minutes / 1440, { ...tot, fmt: HOURS }), cell(all.workDays ? all.minutes / all.workDays / 1440 : 0, { ...tot, fmt: HOURS }),
    cell(all.late, tot), cell(all.lateMin, tot), cell(all.early, tot), cell(all.dinner, tot), cell(all.open, tot),
    cell(all.eligible, { ...tot, fmt: MONEY, align: 'right' }), cell(all.sanctioned, { ...tot, fmt: MONEY, align: 'right' }),
    cell(all.pending, { ...tot, fmt: MONEY, align: 'right' }), cell(all.rejected, tot)])
  sRows.push([])
  sRows.push([cell('Coloured numbers need attention: red = absent / not clocked out, orange = late arrivals, amber = welfare waiting for sanction. See the Calendar and Daily detail sheets for each day.', { italic: true, color: C.sub })])
  sMerges.push(`A${sRows.length}:${ref(sRows.length - 1, W - 1)}`)
  const summary: XSheet = { name: 'Summary', rows: sRows, merges: sMerges, heights: sH, tab: C.head, freeze: { rows: hRow + 1, cols: 2 },
    cols: [5, 24, 22, 10, 9, 9, 9, 9, 11, 12, 10, 10, 13, 13, 11, 14, 14, 14, 10] }

  // ---------- Calendar ----------
  const calHead = ['Name', 'Designation', ...dates.map(d => `${dLabel(d, { weekday: 'short' })}\n${dLabel(d, { day: '2-digit', month: 'short' })}`),
    'Present', 'Absent', 'Leave', 'Welfare eligible', 'Sanctioned']
  const CW = calHead.length
  const cRows: XCell[][] = []; const cMerges: string[] = []; const cH: Record<number, number> = {}
  titleRows(`${company} — Attendance Calendar`, subtitle, CW, cRows, cMerges, cH)
  cRows.push([])
  const cHead = cRows.length
  cRows.push(calHead.map((h, i) => cell(h, header(i < 2 ? 'left' : 'center')))); cH[cHead] = 32
  people.forEach((p, i) => {
    const byDay = new Map(p.days.map(d => [d.day, d])); const t = totals(p.days, today); const z = i % 2 === 1
    const row: XCell[] = [cell(p.name, base({ bold: true, valign: 'center' }, z)), cell(p.designation, base({ color: C.sub, wrap: true }, z))]
    for (const date of dates) {
      const d = byDay.get(date)
      if (!d) { row.push(cell(null, base({}, z))); continue }
      const k = kindOf(d, today)
      const st: XStyle = { align: 'center', wrap: true, size: 9 }
      if (k === 'present' || k === 'half') {
        const out = d.open_session && !d.last_out ? 'no clock-out' : tm(d.last_out)
        const marks = [isLate(d) ? `late ${d.late_minutes}m` : '', d.eligible > 0 ? rs(d.eligible) : ''].filter(Boolean).join(' · ')
        const text = `${tm(d.first_in)} – ${out}${d.worked_minutes ? "\n" + hm(d.worked_minutes) : ""}${k === 'half' ? ' (½ day)' : ''}${marks ? '\n' + marks : ''}`
        const col = d.open_session && !d.last_out ? C.open : isLate(d) ? C.late : k === 'half' ? C.half : C.present
        row.push(cell(text, tint(col, st)))
      } else if (k === 'leave') row.push(cell(`${d.leave_half ? '½ ' : ''}${LEAVE_SHORT[d.leave_type!] ?? 'Leave'}`, tint(C.leave, { ...st, bold: true })))
      else if (k === 'absent') row.push(cell('ABSENT', tint(C.absent, { ...st, bold: true })))
      else if (k === 'off') row.push(cell('Week off', tint(C.off, st)))
      else row.push(cell(null, base({}, z)))
    }
    row.push(cell(t.present, tint(C.present, { align: 'center', bold: true })), cell(t.absent, t.absent ? tint(C.absent, { align: 'center', bold: true }) : base({ align: 'center' }, z)),
      cell(t.leave, t.leave ? tint(C.leave, { align: 'center', bold: true }) : base({ align: 'center' }, z)),
      cell(t.eligible, base({ fmt: MONEY, align: 'right', bold: true }, z)), cell(t.sanctioned, base({ fmt: MONEY, align: 'right' }, z)))
    cH[cRows.length] = 46
    cRows.push(row)
  })
  cRows.push([])
  const keyRow: XCell[] = [cell('Colour key:', { bold: true })]
  for (const [label, col] of [['Present', C.present], ['Came late', C.late], ['Half day', C.half], ['Leave', C.leave], ['Absent', C.absent], ['No clock-out', C.open], ['Week off', C.off]] as const)
    keyRow.push(cell(label, tint(col, { align: 'center', bold: true, size: 9 })))
  cRows.push(keyRow)
  const calendar: XSheet = { name: 'Calendar', rows: cRows, merges: cMerges, heights: cH, tab: '2563EB', freeze: { rows: cHead + 1, cols: 2 },
    cols: [22, 18, ...dates.map(() => (view === 'week' ? 17 : 14)), 9, 9, 9, 13, 13] }

  // ---------- Daily detail ----------
  const dHead = ['Name', 'Designation', 'Date', 'Day', 'Status', 'First in', 'Last out', 'Hours worked', 'Sessions', 'Late by (min)',
    'Breakfast (early in)', 'Dinner (late out)', 'Leave', 'Welfare eligible', 'Welfare made up of', 'Decision', 'Sanctioned', 'Remarks']
  const DW = dHead.length
  const dRows: XCell[][] = []; const dMerges: string[] = []; const dH: Record<number, number> = {}
  titleRows(`${company} — Daily Attendance Detail`, subtitle + ' · Use the ▼ filters on the header row to pick a person, status or decision', DW, dRows, dMerges, dH)
  dRows.push([])
  const dHeadRow = dRows.length
  dRows.push(dHead.map((h, i) => cell(h, header(i < 2 ? 'left' : 'center')))); dH[dHeadRow] = 32
  people.forEach((p, i) => {
    const z = i % 2 === 1
    for (const d of p.days) {
      const k = kindOf(d, today); const dec = decision(d)
      const remarks = [d.manual ? 'Added by CEO' : '', d.late_excused && d.late_minutes > 0 ? 'Late excused' : '',
        d.open_session && !d.last_out ? 'Did not clock out' : '', d.sanction_note ?? ''].filter(Boolean).join(' · ')
      dRows.push([
        cell(p.name, base({ bold: true }, z)), cell(p.designation, base({ color: C.sub }, z)),
        cell(excelDate(d.day), base({ fmt: DATE, align: 'center' }, z)), cell(dLabel(d.day, { weekday: 'short' }), base({ align: 'center', color: C.sub }, z)),
        cell(k === 'upcoming' ? '–' : STATUS[k], k === 'upcoming' ? base({ align: 'center' }, z) : tint(statusColour(k), { align: 'center', bold: true })),
        cell(tm(d.first_in), isLate(d) ? tint(C.late, { align: 'center', bold: true }) : base({ align: 'center' }, z)),
        d.open_session && !d.last_out && d.first_in ? cell('Not clocked out', tint(C.open, { align: 'center', italic: true })) : cell(tm(d.last_out), base({ align: 'center' }, z)),
        cell(d.worked_minutes ? d.worked_minutes / 1440 : null, base({ align: 'center', fmt: HOURS }, z)),
        cell(d.sessions || null, base({ align: 'center', color: C.sub }, z)),
        cell(isLate(d) ? d.late_minutes : null, isLate(d) ? tint(C.late, { align: 'center', bold: true }) : base({ align: 'center' }, z)),
        d.early_in ? cell('✔ Yes', tint(C.early, { align: 'center', bold: true })) : cell(null, base({}, z)),
        d.late_out ? cell('✔ Yes', tint(C.dinner, { align: 'center', bold: true })) : cell(null, base({}, z)),
        d.leave_type ? cell((LEAVE[d.leave_type] ?? d.leave_type) + (d.leave_half ? ' (half)' : ''), tint(C.leave, { align: 'center' })) : cell(null, base({}, z)),
        cell(d.eligible > 0 ? Number(d.eligible) : null, base({ fmt: MONEY, align: 'right', bold: d.eligible > 0 }, z)),
        cell(d.welfare_parts ?? '', base({ color: C.sub, size: 10 }, z)),
        dec ? cell(dec === 'sanctioned' ? 'Sanctioned' : dec === 'rejected' ? 'Rejected' : 'Pending',
          tint(dec === 'sanctioned' ? C.sanctioned : dec === 'rejected' ? C.rejected : C.pending, { align: 'center', bold: true })) : cell(null, base({}, z)),
        cell(d.sanction_status === 'sanctioned' ? Number(d.sanction_amount ?? 0) : null, base({ fmt: MONEY, align: 'right' }, z)),
        cell(remarks, base({ color: C.sub, size: 10 }, z)),
      ])
    }
  })
  const detail: XSheet = { name: 'Daily detail', rows: dRows, merges: dMerges, heights: dH, tab: 'D97706', freeze: { rows: dHeadRow + 1, cols: 1 },
    filter: `${ref(dHeadRow, 0)}:${ref(Math.max(dRows.length - 1, dHeadRow), DW - 1)}`,
    cols: [22, 20, 13, 6, 11, 10, 14, 10, 8, 9, 11, 11, 14, 12, 30, 12, 12, 30] }

  // ---------- Rules ----------
  const rRows: XCell[][] = []; const rMerges: string[] = []; const rH: Record<number, number> = {}
  titleRows(`${company} — Meal Welfare Rules used in this report`, `${rules.enabled ? 'Welfare is ON' : 'Welfare is OFF'} · ${rules.field_only ? 'Field staff only' : 'All staff'}`, 3, rRows, rMerges, rH)
  rRows.push([])
  rRows.push([cell('Meal / allowance', header('left')), cell('When it is given', header('left')), cell('Amount', header('right'))])
  const rule = (a: string, b: string, n: number, col: readonly [string, string]) =>
    rRows.push([cell(a, tint(col, { bold: true })), cell(b, base({ wrap: true })), cell(n, base({ fmt: MONEY, align: 'right', bold: true }))])
  rule('Breakfast', `Clock in before ${t12(rules.breakfast_before)}`, rules.breakfast_amount, C.early)
  rule('Lunch', `Came for breakfast and clocked out at or after ${t12(rules.daily_out_from)}`, rules.lunch_amount, C.present)
  rule('Normal day allowance', `Clock in by ${t12(rules.daily_in_by)} (after breakfast time) and clock out at or after ${t12(rules.daily_out_from)}`, rules.daily_amount, C.present)
  rule('Late comer allowance', `Clock in after ${t12(rules.daily_in_by)} and clock out at or after ${t12(rules.daily_out_from)}`, rules.half_amount, C.late)
  rule('Dinner', `Clock out after ${t12(rules.dinner_after)}`, rules.dinner_amount, C.dinner)
  rule('Dinner (late comer)', `Came after ${t12(rules.daily_in_by)} and clocked out after ${t12(rules.dinner_after)}`, rules.half_dinner_amount, C.dinner)
  if (rules.weekoff_amount > 0) rule('Working on week off', 'Extra for working on the weekly off day', rules.weekoff_amount, C.off)
  rRows.push([])
  rRows.push([cell('Colours used in this workbook', header('left')), cell('Meaning', header('left')), cell(null, header())])
  for (const [label, col, meaning] of [
    ['Present', C.present, 'Worked a full day'], ['Half day', C.half, 'Half day worked or half-day leave'], ['Came late', C.late, 'Clocked in after the allowed time (not excused)'],
    ['Leave', C.leave, 'Approved leave'], ['Absent', C.absent, 'No attendance and no leave'], ['Not clocked out', C.open, 'Forgot to clock out — please correct'],
    ['Breakfast', C.early, 'Early clock-in'], ['Dinner', C.dinner, 'Late clock-out'], ['Pending', C.pending, 'Welfare waiting for CEO sanction'],
    ['Sanctioned', C.sanctioned, 'Welfare approved by CEO'], ['Week off', C.off, 'Weekly off day'],
  ] as const) rRows.push([cell(label, tint(col, { bold: true })), cell(meaning, base()), cell(null, base())])
  const rulesSheet: XSheet = { name: 'Rules', rows: rRows, merges: rMerges, heights: rH, tab: '7C3AED', landscape: false, cols: [26, 70, 14] }

  return buildXlsx([summary, calendar, detail, rulesSheet])
}
