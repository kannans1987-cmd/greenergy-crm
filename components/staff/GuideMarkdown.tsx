'use client'

import Link from 'next/link'
import { Fragment, type ReactNode } from 'react'

// Safe Markdown for Greenergy Guide answers (plan §10): built as React elements, never as HTML, so nothing
// in an answer can run or load. Bold, italics, `code`, lists, short tables, headings and line breaks only.
// Links work only to the CRM's own /staff pages; any other link shows as plain text. No images.

const INLINE = /(`[^`\n]+`|\*\*[^*\n]+\*\*|__[^_\n]+__|\*[^*\n]+\*|_[^_\n]+_|\[[^\]\n]+\]\([^)\s]+\))/g

function inline(text: string, key: string): ReactNode[] {
  return text.split(INLINE).map((part, i) => {
    const k = `${key}-${i}`
    if (!part) return null
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) return <code key={k} className="rounded bg-slate-100 px-1 py-0.5 text-[0.85em]">{part.slice(1, -1)}</code>
    if ((part.startsWith('**') && part.endsWith('**') || part.startsWith('__') && part.endsWith('__')) && part.length > 4) return <strong key={k} className="font-semibold text-slate-900">{inline(part.slice(2, -2), k)}</strong>
    if ((part.startsWith('*') && part.endsWith('*') || part.startsWith('_') && part.endsWith('_')) && part.length > 2) return <em key={k}>{part.slice(1, -1)}</em>
    const link = part.match(/^\[([^\]]+)\]\(([^)\s]+)\)$/)
    if (link) {
      const href = link[2]
      return /^\/staff(\/[\w\-/?=&.%]*)?$/.test(href)
        ? <Link key={k} href={href} className="text-emerald-700 underline underline-offset-2">{link[1]}</Link>
        : <Fragment key={k}>{link[1]}</Fragment>
    }
    return <Fragment key={k}>{part}</Fragment>
  })
}

const cells = (line: string) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim())
const isTableSep = (line: string) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line)

export default function GuideMarkdown({ text }: { text: string }) {
  const lines = text.replace(/\r/g, '').split('\n')
  const out: ReactNode[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    const key = `b${i}`
    if (!line.trim()) { i++; continue }

    if (line.trim().startsWith('|') && i + 1 < lines.length && isTableSep(lines[i + 1])) {
      const head = cells(line)
      const rows: string[][] = []
      i += 2
      while (i < lines.length && lines[i].trim().startsWith('|')) rows.push(cells(lines[i++]))
      out.push(
        <div key={key} className="my-2 overflow-x-auto">
          <table className="w-full border-collapse text-[0.85em]">
            <thead><tr>{head.map((c, j) => <th key={j} className="border border-slate-200 bg-slate-50 px-2 py-1 text-left font-semibold">{inline(c, `${key}h${j}`)}</th>)}</tr></thead>
            <tbody>{rows.map((r, ri) => <tr key={ri}>{r.map((c, j) => <td key={j} className="border border-slate-200 px-2 py-1 align-top">{inline(c, `${key}r${ri}c${j}`)}</td>)}</tr>)}</tbody>
          </table>
        </div>)
      continue
    }

    const numbered = /^\s*\d+[.)]\s+/, bullet = /^\s*[-*•]\s+/
    if (numbered.test(line) || bullet.test(line)) {
      const ordered = numbered.test(line)
      const re = ordered ? numbered : bullet
      const items: string[] = []
      while (i < lines.length && re.test(lines[i])) {
        let item = lines[i++].replace(re, '')
        // a wrapped or indented line continues the item
        while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !numbered.test(lines[i]) && !bullet.test(lines[i])) item += ' ' + lines[i++].trim()
        items.push(item)
      }
      const List = ordered ? 'ol' : 'ul'
      out.push(<List key={key} className={`my-1.5 space-y-1 pl-5 ${ordered ? 'list-decimal' : 'list-disc'}`}>{items.map((it, j) => <li key={j}>{inline(it, `${key}i${j}`)}</li>)}</List>)
      continue
    }

    const heading = line.match(/^\s*#{1,6}\s+(.*)$/)
    if (heading) { out.push(<p key={key} className="mt-2 mb-1 font-semibold text-slate-900">{inline(heading[1], key)}</p>); i++; continue }

    const para: string[] = []
    while (i < lines.length && lines[i].trim() && !numbered.test(lines[i]) && !bullet.test(lines[i]) && !/^\s*#{1,6}\s/.test(lines[i]) && !lines[i].trim().startsWith('|')) para.push(lines[i++])
    if (!para.length) { para.push(lines[i++]) }
    out.push(<p key={key} className="my-1.5">{para.map((p, j) => <Fragment key={j}>{j > 0 && <br />}{inline(p, `${key}p${j}`)}</Fragment>)}</p>)
  }
  return <div className="break-words leading-relaxed">{out}</div>
}
