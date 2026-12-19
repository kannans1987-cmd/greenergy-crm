// A small .xlsx writer with no library: an .xlsx file is a zip of XML files. Supports several sheets, cell colours,
// bold / italic / coloured text, number formats (money, dates, hours), borders, merged cells, column widths,
// row heights, frozen header rows, filters and landscape fit-to-width printing. Strings are written inline, and
// the zip is stored (not compressed), which keeps the code short; report files stay small anyway.

export interface XStyle {
  bold?: boolean; italic?: boolean; size?: number; color?: string   // text colour 'RRGGBB'
  bg?: string                                                       // fill colour 'RRGGBB'
  fmt?: string                                                      // Excel number format, e.g. '"₹"#,##0.00'
  align?: 'left' | 'center' | 'right'; valign?: 'top' | 'center'; wrap?: boolean
  border?: boolean                                                  // thin grey border on all sides
}
export type XValue = string | number | null | undefined
export type XCell = XValue | { v: XValue; s?: XStyle }
export interface XSheet {
  name: string
  rows: XCell[][]
  cols?: number[]                       // column widths (characters)
  heights?: Record<number, number>      // 0-based row index → height in points
  merges?: string[]                     // e.g. 'A1:F1'
  freeze?: { rows?: number; cols?: number }
  filter?: string                       // e.g. 'A4:Q40'
  tab?: string                          // tab colour 'RRGGBB'
  landscape?: boolean
}

export const colName = (i: number) => { let s = ''; for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + (n - 1) % 26) + s; return s }
export const ref = (r: number, c: number) => colName(c) + (r + 1)
// Excel date serial for 'YYYY-MM-DD' (use with fmt 'dd-mmm-yyyy')
export const excelDate = (d: string) => (Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) - Date.UTC(1899, 11, 30)) / 86400000

const esc = (s: string) => s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

class Styles {
  fonts = ['<font><sz val="11"/><color rgb="FF1F2937"/><name val="Calibri"/><family val="2"/></font>']
  fills = ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>']
  borders = ['<border><left/><right/><top/><bottom/><diagonal/></border>',
    '<border>' + ['left', 'right', 'top', 'bottom'].map(e => `<${e} style="thin"><color rgb="FFD5DBE1"/></${e}>`).join('') + '<diagonal/></border>']
  fmts = new Map<string, number>()
  xfs: string[] = ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>']
  keys = new Map<string, number>([['{}', 0]])

  private idx(list: string[], xml: string) { const i = list.indexOf(xml); if (i >= 0) return i; list.push(xml); return list.length - 1 }

  id(s?: XStyle): number {
    if (!s) return 0
    const key = JSON.stringify(s)
    const hit = this.keys.get(key); if (hit !== undefined) return hit
    const font = this.idx(this.fonts, `<font>${s.bold ? '<b/>' : ''}${s.italic ? '<i/>' : ''}<sz val="${s.size ?? 11}"/><color rgb="FF${s.color ?? '1F2937'}"/><name val="Calibri"/><family val="2"/></font>`)
    const fill = s.bg ? this.idx(this.fills, `<fill><patternFill patternType="solid"><fgColor rgb="FF${s.bg}"/><bgColor indexed="64"/></patternFill></fill>`) : 0
    let fmt = 0
    if (s.fmt) { fmt = this.fmts.get(s.fmt) ?? 164 + this.fmts.size; this.fmts.set(s.fmt, fmt) }
    const align = s.align || s.wrap || s.valign ? `<alignment${s.align ? ` horizontal="${s.align}"` : ''} vertical="${s.valign ?? 'center'}"${s.wrap ? ' wrapText="1"' : ''}/>` : '<alignment vertical="center"/>'
    this.xfs.push(`<xf numFmtId="${fmt}" fontId="${font}" fillId="${fill}" borderId="${s.border ? 1 : 0}" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">${align}</xf>`)
    this.keys.set(key, this.xfs.length - 1)
    return this.xfs.length - 1
  }

  xml() {
    const fm = Array.from(this.fmts).map(([code, id]) => `<numFmt numFmtId="${id}" formatCode="${esc(code)}"/>`).join('')
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
      + (fm ? `<numFmts count="${this.fmts.size}">${fm}</numFmts>` : '')
      + `<fonts count="${this.fonts.length}">${this.fonts.join('')}</fonts>`
      + `<fills count="${this.fills.length}">${this.fills.join('')}</fills>`
      + `<borders count="${this.borders.length}">${this.borders.join('')}</borders>`
      + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
      + `<cellXfs count="${this.xfs.length}">${this.xfs.join('')}</cellXfs>`
      + '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>'
  }
}

function sheetXml(sh: XSheet, st: Styles) {
  const rows = sh.rows.map((row, r) => {
    const cells = row.map((cell, c) => {
      const o = cell !== null && typeof cell === 'object' ? cell : { v: cell }
      const s = st.id(o.s); const at = `r="${ref(r, c)}"${s ? ` s="${s}"` : ''}`
      if (o.v === null || o.v === undefined || o.v === '') return s ? `<c ${at}/>` : ''
      if (typeof o.v === 'number' && isFinite(o.v)) return `<c ${at}><v>${o.v}</v></c>`
      return `<c ${at} t="inlineStr"><is><t xml:space="preserve">${esc(String(o.v))}</t></is></c>`
    }).join('')
    const h = sh.heights?.[r]
    return `<row r="${r + 1}"${h ? ` ht="${h}" customHeight="1"` : ''}>${cells}</row>`
  }).join('')
  const fr = sh.freeze?.rows ?? 0, fc = sh.freeze?.cols ?? 0
  const pane = fr || fc ? `<pane${fc ? ` xSplit="${fc}"` : ''}${fr ? ` ySplit="${fr}"` : ''} topLeftCell="${ref(fr, fc)}" activePane="${fr && fc ? 'bottomRight' : fr ? 'bottomLeft' : 'topRight'}" state="frozen"/>` : ''
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
    + `<sheetPr>${sh.tab ? `<tabColor rgb="FF${sh.tab}"/>` : ''}<pageSetUpPr fitToPage="1"/></sheetPr>`
    + `<sheetViews><sheetView showGridLines="0" workbookViewId="0">${pane}</sheetView></sheetViews>`
    + '<sheetFormatPr defaultRowHeight="15"/>'
    + (sh.cols?.length ? `<cols>${sh.cols.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>` : '')
    + `<sheetData>${rows}</sheetData>`
    + (sh.filter ? `<autoFilter ref="${sh.filter}"/>` : '')
    + (sh.merges?.length ? `<mergeCells count="${sh.merges.length}">${sh.merges.map(m => `<mergeCell ref="${m}"/>`).join('')}</mergeCells>` : '')
    + '<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/>'
    + `<pageSetup paperSize="9" orientation="${sh.landscape === false ? 'portrait' : 'landscape'}" fitToWidth="1" fitToHeight="0"/>`
    + '</worksheet>'
}

// --- zip (stored) ---
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0 } return t })()
const crc32 = (b: Uint8Array) => { let c = 0xFFFFFFFF; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0 }

function zip(files: { name: string; data: string }[]): Uint8Array<ArrayBuffer> {
  const enc = new TextEncoder()
  const parts: Uint8Array[] = []; const central: Uint8Array[] = []
  let offset = 0
  for (const f of files) {
    const name = enc.encode(f.name), data = enc.encode(f.data), crc = crc32(data)
    const local = new Uint8Array(30 + name.length); const lv = new DataView(local.buffer)
    lv.setUint32(0, 0x04034b50, true); lv.setUint16(4, 20, true); lv.setUint16(8, 0, true)
    lv.setUint16(10, 0, true); lv.setUint16(12, 0x21, true)   // time / date (1980-01-01)
    lv.setUint32(14, crc, true); lv.setUint32(18, data.length, true); lv.setUint32(22, data.length, true)
    lv.setUint16(26, name.length, true); local.set(name, 30)
    const cen = new Uint8Array(46 + name.length); const cv = new DataView(cen.buffer)
    cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true)
    cv.setUint16(12, 0, true); cv.setUint16(14, 0x21, true)
    cv.setUint32(16, crc, true); cv.setUint32(20, data.length, true); cv.setUint32(24, data.length, true)
    cv.setUint16(28, name.length, true); cv.setUint32(42, offset, true); cen.set(name, 46)
    parts.push(local, data); central.push(cen)
    offset += local.length + data.length
  }
  const cenSize = central.reduce((a, b) => a + b.length, 0)
  const end = new Uint8Array(22); const ev = new DataView(end.buffer)
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, files.length, true); ev.setUint16(10, files.length, true)
  ev.setUint32(12, cenSize, true); ev.setUint32(16, offset, true)
  const all = [...parts, ...central, end]
  const out = new Uint8Array(all.reduce((a, b) => a + b.length, 0))
  let p = 0; for (const a of all) { out.set(a, p); p += a.length }
  return out
}

const safeName = (n: string, used: Set<string>) => {
  let s = n.replace(/[\[\]:*?/\\]/g, ' ').slice(0, 31) || 'Sheet'
  for (let i = 2; used.has(s.toLowerCase()); i++) s = s.slice(0, 28) + ' ' + i
  used.add(s.toLowerCase()); return s
}

export function buildXlsx(sheets: XSheet[]): Blob {
  const st = new Styles(); const used = new Set<string>()
  const names = sheets.map(s => safeName(s.name, used))
  const sheetFiles = sheets.map((s, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: sheetXml(s, st) }))
  const ct = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'
    + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
    + '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
    + sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')
    + '</Types>'
  const rels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'
  const filters = sheets.map((s, i) => s.filter ? `<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">'${names[i].replace(/'/g, "''")}'!${s.filter.replace(/([A-Z]+)(\d+)/g, '$$$1$$$2')}</definedName>` : '').join('')
  const wb = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
    + `<sheets>${names.map((n, i) => `<sheet name="${esc(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets>`
    + (filters ? `<definedNames>${filters}</definedNames>` : '') + '</workbook>'
  const wbRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')
    + `<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`
  const bytes = zip([
    { name: '[Content_Types].xml', data: ct }, { name: '_rels/.rels', data: rels },
    { name: 'xl/workbook.xml', data: wb }, { name: 'xl/_rels/workbook.xml.rels', data: wbRels },
    ...sheetFiles, { name: 'xl/styles.xml', data: st.xml() },   // styles last: the sheets register them
  ])
  return new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
}

export function downloadBlob(blob: Blob, filename: string) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob); a.download = filename
  document.body.appendChild(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}
