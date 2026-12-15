// Materials list import (app/staff/invoices/items): turns rows pasted from Excel, a CSV file or an .xlsx sheet
// into items. Columns are found by their headings anywhere in the sheet (e.g. "Item Name", "HSN/SAC", "Unit",
// "Rate excl. GST", "GST %"), so extra columns (Si.no, Qty, Amount …), several header rows, blank rows and a
// Total row are fine. With no heading row at all, the columns are taken in order: name, HSN, unit, rate, GST %.

export type ImportItem = { name: string; hsn: string | null; unit: string; rate: number | null; gst_pct: number }
export type ImportPlan = { items: ImportItem[]; bad: string[]; columns: string }

import { GST_RATE_OK as GST_OK } from './invoice'

export const numOf = (v: string) => Number(String(v).replace(/[₹,\s]/g, ''))
// "5%", "0.05", "18" → 5 / 5 / 18
export const gstOf = (v: string) => { const n = Number(String(v).replace(/[%\s]/g, '')); return n > 0 && n < 1 ? Math.round(n * 1000) / 10 : n }

// One line → cells: tab-separated (copied from Excel) or CSV with quotes
// A quote only starts a quoted cell at the start of the cell, so a name like 5" pipe typed as-is stays intact.
export function cells(line: string): string[] {
  const sep = line.includes('\t') ? '\t' : ','
  const out: string[] = []; let cur = '', q = false, start = true
  for (let k = 0; k < line.length; k++) {
    const ch = line[k]
    if (q) {
      if (ch === '"' && line[k + 1] === '"') { cur += '"'; k++ }
      else if (ch === '"') q = false
      else cur += ch
    } else if (ch === '"' && start && cur.trim() === '') { q = true; cur = '' }
    else if (ch === sep) { out.push(cur.trim()); cur = ''; start = true; continue }
    else cur += ch
    start = start && ch === ' '
  }
  out.push(cur.trim()); return out
}

// Split text into lines; a line break inside a quoted cell stays in that cell (as a space)
function lines(text: string): string[] {
  const out: string[] = []; let cur = '', q = false, start = true
  const t = text.replace(/^﻿/, '')
  for (let k = 0; k < t.length; k++) {
    const ch = t[k]
    if (q) {
      if (ch === '"' && t[k + 1] === '"') { cur += '""'; k++; continue }
      if (ch === '"') q = false
      cur += ch === '\n' || ch === '\r' ? ' ' : ch; continue
    }
    if (ch === '\n' || ch === '\r') { if (cur.trim()) out.push(cur); cur = ''; start = true; continue }
    if (ch === '"' && start) q = true
    start = ch === ',' || ch === '\t' || (start && ch === ' ')
    cur += ch
  }
  if (cur.trim()) out.push(cur)
  return out
}

type Cols = { name: number; hsn: number; unit: number; rate: number; gst: number; incl: boolean }

const find = (h: string[], re: RegExp, not?: RegExp) => h.findIndex(x => re.test(x) && !(not && not.test(x)))

// A heading row has an item-name column and an HSN or GST column
function header(c: string[]): Cols | null {
  const h = c.map(x => x.toLowerCase().replace(/\s+/g, ' ').trim())
  let name = find(h, /^(item ?name|item|items|material|material name|product|product name|name|description of goods)$/)
  if (name < 0) name = find(h, /particular|description|item/, /hsn|code|no\.?$/)
  const hsn = find(h, /hsn|sac/)
  let rate = find(h, /(rate|price|value)/, /incl|with gst|amount|%/)
  const exclRate = find(h, /(rate|price|value).*(excl|before|without|w\/o)|taxable|basic/)
  if (exclRate >= 0) rate = exclRate
  let incl = false
  if (rate < 0) { rate = find(h, /(rate|price).*(incl|with gst)|mrp/); incl = rate >= 0 }
  const gst = h.findIndex((x, k) => k !== rate && /gst|tax|igst/.test(x) && !/excl|incl|before|without|with gst|amount|amt|value|no\b|number|gstin/.test(x))
  const unit = find(h, /^(unit|units|uom|unit of measure)$/)
  if (name < 0 || (hsn < 0 && gst < 0)) return null
  return { name, hsn, unit, rate, gst, incl }
}

const cell = (c: string[], k: number) => (k >= 0 ? c[k] ?? '' : '').trim()

export function planImport(text: string): ImportPlan {
  const rows = lines(text).map(cells)
  const hasHeader = rows.some(r => header(r))
  let cols: Cols | null = hasHeader ? null : { name: 0, hsn: 1, unit: 2, rate: 3, gst: 4, incl: false }
  const byName = new Map<string, ImportItem>()
  const bad: string[] = []
  let columns = hasHeader ? '' : 'columns in order: name, HSN, unit, rate, GST %'
  for (const r of rows) {
    const h = header(r)
    if (h) { cols = h; if (!columns) columns = 'columns found by their headings'; continue }
    if (!cols) continue                                        // rows above the first heading row
    const name = cell(r, cols.name).replace(/\s+/g, ' ')
    if (!name || /^(s\.?\s?no|si\.?\s?no|sl\.?\s?no)$/i.test(name)) continue
    if (/^(sub ?total|grand total|total)\b/i.test(name)) continue
    const hsnRaw = cell(r, cols.hsn), rateRaw = cell(r, cols.rate), gstRaw = cell(r, cols.gst)
    if (!hsnRaw && !rateRaw && !gstRaw && r.filter(x => x.trim()).length < 2) continue  // a stray note
    const hsn = hsnRaw.replace(/\s|\.0+$/g, '') || null
    const gst_pct = gstRaw === '' ? 18 : gstOf(gstRaw)
    let rate = rateRaw === '' ? null : Math.round(numOf(rateRaw) * 100) / 100
    if (rate !== null && cols.incl && GST_OK.includes(gst_pct)) rate = Math.round(rate / (1 + gst_pct / 100) * 100) / 100
    const why = name.length > 160 ? `name is longer than 160 letters`
      : hsn && !/^\d{4,8}$/.test(hsn) ? `HSN "${hsn}" should be 4 to 8 digits`
      : rate !== null && (isNaN(rate) || rate < 0) ? `rate "${rateRaw}" is not a number`
      : !GST_OK.includes(gst_pct) ? `GST "${gstRaw}" is not a GST rate` : ''
    if (why) { bad.push(`${name}: ${why}`); continue }
    byName.set(name.toLowerCase(), { name, hsn, unit: cell(r, cols.unit) || 'Nos', rate, gst_pct })   // a repeated name: the last row wins
  }
  return { items: Array.from(byName.values()), bad, columns }
}
