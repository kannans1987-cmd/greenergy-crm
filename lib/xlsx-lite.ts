// A small .xlsx reader with no library: an .xlsx file is a zip of XML files. It reads the cell values of every
// sheet and returns each sheet as tab-separated text (cells with a tab, quote or line break are quoted, as Excel
// does when copying). Unzipping uses the browser's DecompressionStream. Old .xls files (Excel 97-2003) are not
// zip files: open them in Excel and save as .xlsx or CSV.

export type SheetText = { name: string; text: string }

const u16 = (b: DataView, o: number) => b.getUint16(o, true)
const u32 = (b: DataView, o: number) => b.getUint32(o, true)

async function unzip(buf: ArrayBuffer): Promise<Map<string, () => Promise<string>>> {
  const v = new DataView(buf)
  let eocd = -1
  for (let o = buf.byteLength - 22; o >= Math.max(0, buf.byteLength - 66000); o--) if (u32(v, o) === 0x06054b50) { eocd = o; break }
  if (eocd < 0) throw new Error('not-zip')
  const count = u16(v, eocd + 10)
  let p = u32(v, eocd + 16)
  const files = new Map<string, () => Promise<string>>()
  const dec = new TextDecoder()
  for (let k = 0; k < count && u32(v, p) === 0x02014b50; k++) {
    const method = u16(v, p + 10), size = u32(v, p + 20), nameLen = u16(v, p + 28)
    const extra = u16(v, p + 30), comment = u16(v, p + 32), local = u32(v, p + 42)
    const name = dec.decode(new Uint8Array(buf, p + 46, nameLen))
    const start = local + 30 + u16(v, local + 26) + u16(v, local + 28)
    const data = new Uint8Array(buf, start, size)
    files.set(name, async () => {
      if (method === 0) return dec.decode(data)
      if (method !== 8) throw new Error('zip-method')
      const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw' as CompressionFormat))
      return new Response(stream).text()
    })
    p += 46 + nameLen + extra + comment
  }
  return files
}

const unxml = (s: string) => s
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
const attr = (tag: string, a: string) => (tag.match(new RegExp(`\\b${a}="([^"]*)"`)) ?? [])[1]
const texts = (xml: string) => Array.from(xml.matchAll(/<(?:\w+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?t>/g)).map(m => unxml(m[1])).join('')
const colNo = (ref: string) => { let n = 0; for (const ch of ref.replace(/\d+$/, '')) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1 }
const tsvCell = (s: string) => /[\t"\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
// 16666.666666667 → 16666.67 (rates); 0.18 stays 0.18
const tidy = (n: string) => { const x = Number(n); return isFinite(x) && n.includes('.') ? String(Math.round(x * 1e6) / 1e6) : n }

export async function readXlsx(buf: ArrayBuffer): Promise<SheetText[]> {
  const files = await unzip(buf)
  const get = async (n: string) => { const f = files.get(n); return f ? f() : '' }
  const shared = Array.from((await get('xl/sharedStrings.xml')).matchAll(/<(?:\w+:)?si>([\s\S]*?)<\/(?:\w+:)?si>/g))
    .map(m => texts(m[1].replace(/<(?:\w+:)?rPh[\s\S]*?<\/(?:\w+:)?rPh>/g, '')))
  const rels = new Map(Array.from((await get('xl/_rels/workbook.xml.rels')).matchAll(/<Relationship\b[^>]*>/g))
    .map(m => [attr(m[0], 'Id') ?? '', (attr(m[0], 'Target') ?? '').replace(/^\/?(xl\/)?/, 'xl/')]))
  const sheets = Array.from((await get('xl/workbook.xml')).matchAll(/<(?:\w+:)?sheet\b[^>]*>/g))
    .map(m => ({ name: unxml(attr(m[0], 'name') ?? 'Sheet'), path: rels.get(attr(m[0], 'r:id') ?? '') ?? '' }))
    .filter(s => files.has(s.path))
  const out: SheetText[] = []
  for (const s of sheets) {
    const xml = await get(s.path)
    const lines: string[] = []
    for (const row of Array.from(xml.matchAll(/<(?:\w+:)?row\b[^>]*>([\s\S]*?)<\/(?:\w+:)?row>/g))) {
      const cells: string[] = []
      for (const c of Array.from(row[1].matchAll(/<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g))) {
        const ref = attr(c[1], 'r'), t = attr(c[1], 't'), body = c[2] ?? ''
        const raw = (body.match(/<(?:\w+:)?v>([\s\S]*?)<\/(?:\w+:)?v>/) ?? [])[1]
        let val = t === 's' ? shared[Number(raw)] ?? '' : t === 'inlineStr' ? texts(body) : raw !== undefined ? unxml(raw) : ''
        if (!t || t === 'n') val = tidy(val)
        const at = ref ? colNo(ref) : cells.length
        while (cells.length < at) cells.push('')
        cells[at] = val.trim()
      }
      lines.push(cells.map(tsvCell).join('\t'))
    }
    out.push({ name: s.name, text: lines.join('\n') })
  }
  return out
}
