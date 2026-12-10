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
