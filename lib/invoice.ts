// Project tax invoices (supabase/project_invoice_v1.sql). The database works out and stores the figures;
// these helpers show the same figures before raising and split each GST amount into CGST / SGST.

export interface ProjectInvoice {
  id: string; invoice_number: string; fy: string; seq: number | null; invoice_date: string; project_id: string | null
  source?: 'crm' | 'recorded'   // recorded = an old invoice entered with its original number (project_invoice_old_v1.sql)
  category: 'domestic' | 'commercial'; customer_name: string; customer_address: string | null; customer_mobile: string | null
  customer_gstin: string | null; place_state: string; place_code: string; intra_state: boolean; description: string
  capacity_kw: number | null; grand_total: number; goods_share_pct: number; goods_gst_pct: number; service_gst_pct: number
  goods_taxable: number; goods_gst: number; service_taxable: number; service_gst: number
  hsn_goods: string | null; sac_service: string | null; received_before: number
  seller: Record<string, string>; status: 'issued' | 'cancelled'; cancel_reason: string | null; cancelled_at: string | null; created_at: string
  // project_invoice_format_v1.sql (print details)
  system_type?: string; ship_name?: string | null; ship_address?: string | null; payment_mode?: string | null
  buyer_order_no?: string | null; dispatched_through?: string | null; bom?: BomLine[]
  // item_invoice_v1.sql (invoice maker: item-wise invoices)
  kind?: 'project' | 'items'; lines?: ItemLine[]; note?: string | null; order_date?: string | null; reverse_charge?: boolean
  round_off?: number; bill_state?: string | null; bill_code?: string | null
}

export const r2 = (x: number) => Math.round((x + Number.EPSILON) * 100) / 100

// GST-inclusive total → 70% goods @ 5% and 30% services @ 18% (GST worked back out, as in the invoice skill)
export function splitInclusive(total: number, sharePct = 70, goodsPct = 5, servicePct = 18) {
  const t = r2(total)
  const gv = r2(t * sharePct / 100)
  const goodsGst = r2(gv / (1 + goodsPct / 100) * goodsPct / 100)
  const serviceGst = r2((t - gv) / (1 + servicePct / 100) * servicePct / 100)
  return { total: t, goodsTaxable: r2(gv - goodsGst), goodsGst, serviceTaxable: r2(t - gv - serviceGst), serviceGst, taxable: r2(t - goodsGst - serviceGst) }
}

// CGST / SGST halves of one GST amount (CGST takes the odd paisa) — the same rule everywhere
export const halves = (gst: number) => { const c = r2(gst / 2); return { cgst: c, sgst: r2(gst - c) } }

export function taxOf(i: Pick<ProjectInvoice, 'intra_state' | 'goods_gst' | 'service_gst'>) {
  const g = halves(Number(i.goods_gst)), s = halves(Number(i.service_gst))
  return i.intra_state
    ? { cgst: r2(g.cgst + s.cgst), sgst: r2(g.sgst + s.sgst), igst: 0 }
    : { cgst: 0, sgst: 0, igst: r2(Number(i.goods_gst) + Number(i.service_gst)) }
}

// GST on the goods part of a solar power generating system on a date (services 18% throughout):
// up to 30 Sep 2021: 5% · 1 Oct 2021 – 21 Sep 2025: 12% · from 22 Sep 2025: 5%  (same as solar_goods_gst_on)
export const solarGoodsGstOn = (d: string) => d < '2021-10-01' ? 5 : d < '2025-09-22' ? 12 : 5
export const PLACES: [string, string][] = [['34', 'Puducherry'], ['33', 'Tamil Nadu'], ['29', 'Karnataka'], ['32', 'Kerala'], ['37', 'Andhra Pradesh'], ['36', 'Telangana']]

export const GSTIN_RE =/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/
export const STATE_NAME: Record<string, string> = { '33': 'Tamil Nadu', '34': 'Puducherry', '29': 'Karnataka', '32': 'Kerala', '37': 'Andhra Pradesh', '36': 'Telangana' }

// "GSS/{FY2}/{N}" → GSS/26-27/0058 (same as invoice_number_format in the database)
export function formatInvoiceNumber(format: string, fy: string, n: number, digits = 4) {
  const [a, b] = fy.split('-')
  return (format?.trim() || 'GSS/{FY2}/{N}').replace('{FY2}', `${a.slice(-2)}-${b}`).replace('{FY}', fy)
    .replace('{N}', String(n).padStart(Math.max(1, Math.min(digits || 4, 8)), '0'))
}
export function invoiceNumberProblem(num: string) {
  if (num.length > 16) return `At most 16 characters allowed ("${num}" has ${num.length}).`
  if (!/^[A-Za-z0-9/-]+$/.test(num)) return 'Only letters, digits, / and - are allowed.'
  if (/^[0/-]/.test(num)) return 'Cannot start with 0, / or -.'
  return null
}
export function fyOf(d: string | Date) {
  const x = typeof d === 'string' ? new Date(d + 'T00:00:00') : d
  const y = x.getMonth() >= 3 ? x.getFullYear() : x.getFullYear() - 1
  return `${y}-${String((y + 1) % 100).padStart(2, '0')}`
}

// CSV for Excel (UTF-8 with BOM so ₹ and names open correctly)
export function downloadCsv(name: string, rows: (string | number | null | undefined)[][]) {
  const esc = (v: string | number | null | undefined) => {
    const s = v === null || v === undefined ? '' : String(v)
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  const blob = new Blob(['﻿' + rows.map(r => r.map(esc).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob); a.download = name; a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 2000)
}

// ═══ Company invoice layout (project_invoice_format_v1.sql) ═══
export interface BomLine { d: string; hsn: string; qty: string; unit: string }
export const SYSTEM_TYPES = ['On-Grid', 'Hybrid', 'Off-Grid', 'Solar Pump'] as const
export const systemTypeOf = (quotationType?: string | null) =>
  quotationType === 'hybrid' ? 'Hybrid' : quotationType === 'offgrid' ? 'Off-Grid' : quotationType === 'solar_pump' ? 'Solar Pump' : 'On-Grid'

// HSN and unit suggested from the item name (the codes on the company's own invoices); the CEO can change any of them.
// Order matters: "cable tray" / "cable tie" before "cable", "cable" before "inverter" (e.g. "AC cable (inverter to ACDB)"), "earthing strip" before "earth rod".
const HSN_RULES: [RegExp, string, string][] = [
  [/cable\s*tray/i, '73089090', 'Nos'],
  [/cable\s*tie.*\b(ss|steel|stainless)\b|\b(ss|steel|stainless)\b.*cable\s*tie/i, '73269099', 'Nos'],
  [/cable\s*tie/i, '39269099', 'Nos'],
  [/life\s*line|wire\s*rope/i, '73121090', 'Mts'],
  [/cable/i, '85444999', 'Mts'],
  [/structure|mounting/i, '73089090', 'Nos'],
  [/panel|module|topcon|perc|bifacial/i, '85414300', 'Nos'],
  [/inverter|\bpcu\b/i, '85044010', 'Nos'],
  [/mc4|connector/i, '85369090', 'Pairs'],
  [/\bdcdb\b|\bacdb\b|distribution\s*box/i, '85371000', 'Nos'],
  [/conduit/i, '39173990', 'Mts'],
  [/walkway/i, '39259000', 'Mts'],
  [/hand\s*rail/i, '73089090', 'Mts'],
  [/earthing\s*strip|gi\s*strip/i, '73269099', 'Mts'],
  [/lightning|arrester|\bla\b/i, '85354010', 'Nos'],
  [/earth(ing)?\s*rod|electrode/i, '85359090', 'Nos'],
  [/chemical|back\s*fill/i, '38249900', 'Nos'],
  [/clean/i, '84248990', 'Nos'],
  [/extinguisher/i, '84241000', 'Nos'],
  [/cable|wire/i, '85444999', 'Mts'],
]
export function hsnGuess(description: string): { hsn: string; unit: string } {
  const r = HSN_RULES.find(([re]) => re.test(description))
  return r ? { hsn: r[1], unit: r[2] } : { hsn: '', unit: 'Nos' }
}
const UNIT_WORDS: Record<string, string> = { nos: 'Nos', no: 'Nos', set: 'Set', sets: 'Set', m: 'Mts', mtr: 'Mts', mtrs: 'Mts', meter: 'Mts', metre: 'Mts', mts: 'Mts', pair: 'Pairs', pairs: 'Pairs', lot: 'Lot', kg: 'Kg' }
// Quotation line items → bill of materials lines (included items only, no prices)
export function bomFromLineItems(items: { description: string; quantity?: number | null; unit?: string | null; is_included?: boolean | null; is_optional?: boolean | null; category?: string | null }[]): BomLine[] {
  return items.filter(x => x.description?.trim() && x.is_included !== false && !x.is_optional && !/installation|labour|labor|service|transport|freight|subsidy|net\s*meter\s*(fee|charge)/i.test(x.description))
    .map(x => {
      const g = hsnGuess(x.description)
      const u = UNIT_WORDS[String(x.unit ?? '').trim().toLowerCase()] ?? (x.unit?.trim() || g.unit)
      return { d: x.description.trim(), hsn: g.hsn, qty: x.quantity ? String(Number(x.quantity)) : 'As Reqd', unit: u }
    })
}

// 05-Nov-2026
export const dmyDash = (d: string) => {
  const x = new Date(d + 'T00:00:00')
  return `${String(x.getDate()).padStart(2, '0')}-${x.toLocaleString('en-IN', { month: 'short' })}-${x.getFullYear()}`
}
// 18,53,660 → "INR Eighteen Lakh Fifty Three Thousand Six Hundred and Sixty Only"
export function inrWords(amount: number): string {
  const a = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen',
    'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen']
  const b = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety']
  const two = (x: number) => x < 20 ? a[x] : b[Math.floor(x / 10)] + (x % 10 ? ' ' + a[x % 10] : '')
  const words = (n: number): string => {
    if (n === 0) return 'Zero'
    const out: string[] = []
    const crore = Math.floor(n / 10000000); n %= 10000000
    const lakh = Math.floor(n / 100000); n %= 100000
    const thousand = Math.floor(n / 1000); n %= 1000
    const hundred = Math.floor(n / 100); n %= 100
    if (crore) out.push(words(crore) + ' Crore')
    if (lakh) out.push(two(lakh) + ' Lakh')
    if (thousand) out.push(two(thousand) + ' Thousand')
    if (hundred) out.push(a[hundred] + ' Hundred')
    if (n) out.push((out.length ? 'and ' : '') + two(n))
    return out.join(' ')
  }
  const r = r2(Math.abs(amount)), rupees = Math.floor(r), paise = Math.round((r - rupees) * 100)
  return `INR ${words(rupees)}${paise ? ` and ${two(paise)} Paise` : ''} Only`
}

// ═══ Invoice maker: item-wise invoices (item_invoice_v1.sql) ═══
export interface ItemLine { d: string; hsn: string; qty: number | string; unit: string; rate: number | string; gst: number | string; taxable?: number; tax?: number }
export interface MasterItem { id: string; name: string; hsn: string | null; unit: string; rate: number | null; gst_pct: number }
// GST rates offered in the form (the database also accepts the special 0.1 / 0.25 / 1.5 / 3 / 6 / 7.5 rates)
export const GST_RATES = [0, 5, 12, 18, 28, 40]
export const GST_RATE_OK = [0, 0.1, 0.25, 1.5, 3, 5, 6, 7.5, 12, 18, 28, 40]
// Same figures as the database: taxable = qty × rate, tax = taxable × GST %, each rounded to the paisa
export function lineFigures(l: Pick<ItemLine, 'qty' | 'rate' | 'gst'>) {
  const taxable = r2(Number(l.qty || 0) * Number(l.rate || 0))
  const tax = r2(taxable * Number(l.gst || 0) / 100)
  return { taxable, tax, total: r2(taxable + tax) }
}
export const GST_STATES: [string, string][] = [
  ['34', 'Puducherry'], ['33', 'Tamil Nadu'], ['29', 'Karnataka'], ['32', 'Kerala'], ['37', 'Andhra Pradesh'], ['36', 'Telangana'],
  ['01', 'Jammu and Kashmir'], ['02', 'Himachal Pradesh'], ['03', 'Punjab'], ['04', 'Chandigarh'], ['05', 'Uttarakhand'], ['06', 'Haryana'],
  ['07', 'Delhi'], ['08', 'Rajasthan'], ['09', 'Uttar Pradesh'], ['10', 'Bihar'], ['11', 'Sikkim'], ['12', 'Arunachal Pradesh'],
  ['13', 'Nagaland'], ['14', 'Manipur'], ['15', 'Mizoram'], ['16', 'Tripura'], ['17', 'Meghalaya'], ['18', 'Assam'], ['19', 'West Bengal'],
  ['20', 'Jharkhand'], ['21', 'Odisha'], ['22', 'Chhattisgarh'], ['23', 'Madhya Pradesh'], ['24', 'Gujarat'],
  ['26', 'Dadra and Nagar Haveli and Daman and Diu'], ['27', 'Maharashtra'], ['30', 'Goa'], ['31', 'Lakshadweep'],
  ['35', 'Andaman and Nicobar Islands'], ['38', 'Ladakh'],
]
export const stateName = (code?: string | null) => GST_STATES.find(([c]) => c === code)?.[1] ?? STATE_NAME[code ?? ''] ?? ''
// GSTIN format and check digit (same as gstin_ok in the database)
export function gstinOk(g: string) {
  if (!GSTIN_RE.test(g)) return false
  const cs = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ'
  let s = 0
  for (let i = 0; i < 14; i++) { const v = cs.indexOf(g[i]) * (i % 2 === 0 ? 1 : 2); s += Math.floor(v / 36) + (v % 36) }
  return cs[(36 - (s % 36)) % 36] === g[14]
}
