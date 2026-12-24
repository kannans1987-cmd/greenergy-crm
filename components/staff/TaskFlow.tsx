'use client'

import { useMemo, useState } from 'react'
import { Download, X } from 'lucide-react'
import Link from 'next/link'
import type { BoardTask } from './TaskBoard'
import { useI18n } from '@/lib/i18n'

// A task, or quotation work (site visit / preparing / follow-up, lib/quotation-work.ts) that links to its quotation
type FlowTask = BoardTask & { link?: string; kindLabel?: string; stageLabel?: string; waitingNote?: string }

// Flow view: who gave tasks (left) → who has them (right). A line's thickness and number = tasks
// between the two people. Click a person or a line to see those tasks in the table below.
// Uses only tasks the viewer may already read (RLS: managers / Sr / Jr Admin Managers see all).
// Quotation work given in a quotation's Work allocation is included, with a link to the quotation.

type Filter = 'open' | 'pending' | 'in_progress' | 'review' | 'overdue' | 'all'
const FILTERS: [Filter, string][] = [
  ['open', 'Not finished'], ['pending', 'To do'], ['in_progress', 'Doing'], ['review', 'Review'], ['overdue', 'Overdue'], ['all', 'All (incl. done)'],
]
const OPEN = new Set(['pending', 'in_progress', 'review'])
const STATUS_LABEL: Record<string, string> = { pending: 'To do', in_progress: 'Doing', review: 'Review', completed: 'Done', cancelled: 'Cancelled' }
const STATUS_CHIP: Record<string, string> = {
  pending: 'bg-slate-100 text-slate-700', in_progress: 'bg-blue-50 text-blue-700', review: 'bg-violet-50 text-violet-700',
  completed: 'bg-green-50 text-green-700', cancelled: 'bg-slate-50 text-slate-400',
}
const PRIORITY_CHIP: Record<string, string> = { high: 'text-red-700', medium: 'text-amber-700', low: 'text-green-700' }
const NONE = '—'
const DAY = 86400000
const todayStr = () => { const d = new Date(Date.now() + 330 * 60000); return d.toISOString().slice(0, 10) }
const isOverdue = (t: FlowTask, today: string) => OPEN.has(t.status) && !!t.due_date && t.due_date < today
const ageDays = (t: FlowTask) => (t.created_at ? Math.max(0, Math.floor((Date.now() - new Date(t.created_at).getTime()) / DAY)) : null)
const fmtDate = (d: string | null, loc: string) => { if (!d) return ''; const [y, m, dd] = d.split('-').map(Number); return new Date(y, m - 1, dd).toLocaleDateString(loc, { day: '2-digit', month: 'short' }) }
const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s)

interface Node { id: string; name: string; count: number; overdue: number; y: number }
interface Edge { from: string; to: string; count: number; overdue: number }
type Sel = { from?: string; to?: string } | null

const W = 920, NODE_W = 250, NODE_H = 52, ROW = 66, X_R = W - NODE_W

export default function TaskFlow({ tasks }: { tasks: FlowTask[] }) {
  const { t: tr, loc } = useI18n()
  const [filter, setFilter] = useState<Filter>('open')
  const [sel, setSel] = useState<Sel>(null)
  const today = todayStr()

  const shown = useMemo(() => tasks.filter(t =>
    filter === 'all' ? true : filter === 'open' ? OPEN.has(t.status) : filter === 'overdue' ? isOverdue(t, today) : t.status === filter), [tasks, filter, today])

  const { left, right, edges, height } = useMemo(() => {
    const nameOf = new Map<string, string>()
    const L = new Map<string, { count: number; overdue: number }>(), R = new Map<string, { count: number; overdue: number }>()
    const E = new Map<string, Edge>()
    for (const t of shown) {
      const f = t.assigned_by ?? NONE, to = t.assigned_to ?? NONE
      nameOf.set('L' + f, t.assigner?.full_name ?? tr('Not recorded'))
      nameOf.set('R' + to, t.assignee?.full_name ?? tr('Not assigned yet'))
      const od = isOverdue(t, today) ? 1 : 0
      const l = L.get(f) ?? { count: 0, overdue: 0 }; l.count++; l.overdue += od; L.set(f, l)
      const r = R.get(to) ?? { count: 0, overdue: 0 }; r.count++; r.overdue += od; R.set(to, r)
      const k = f + '>' + to
      const e = E.get(k) ?? { from: f, to, count: 0, overdue: 0 }; e.count++; e.overdue += od; E.set(k, e)
    }
    const n = Math.max(L.size, R.size, 1)
    const height = n * ROW
    // Left: most tasks given first. Right: ordered by where their tasks come from (fewer crossings).
    const leftArr = Array.from(L.entries()).sort((a, b) => b[1].count - a[1].count || (nameOf.get('L' + a[0]) ?? '').localeCompare(nameOf.get('L' + b[0]) ?? ''))
    const leftIdx = new Map(leftArr.map(([id], i) => [id, i]))
    const bary = (id: string) => {
      let s = 0, w = 0
      for (const e of Array.from(E.values())) if (e.to === id) { s += (leftIdx.get(e.from) ?? 0) * e.count; w += e.count }
      return w ? s / w : 0
    }
    const rightArr = Array.from(R.entries()).sort((a, b) => bary(a[0]) - bary(b[0]) || b[1].count - a[1].count)
    const place = (arr: [string, { count: number; overdue: number }][], side: 'L' | 'R'): Node[] => {
      const slot = height / Math.max(arr.length, 1)
      return arr.map(([id, v], i) => ({ id, name: nameOf.get(side + id) ?? '', count: v.count, overdue: v.overdue, y: i * slot + (slot - NODE_H) / 2 }))
    }
    return { left: place(leftArr, 'L'), right: place(rightArr, 'R'), edges: Array.from(E.values()).sort((a, b) => a.count - b.count), height }
  }, [shown, today, tr])

  const maxEdge = Math.max(1, ...edges.map(e => e.count))
  const lY = new Map(left.map(n => [n.id, n.y + NODE_H / 2])), rY = new Map(right.map(n => [n.id, n.y + NODE_H / 2]))
  const active = (e: Edge) => !sel || ((sel.from === undefined || sel.from === e.from) && (sel.to === undefined || sel.to === e.to))
  const nodeActive = (side: 'L' | 'R', id: string) => !sel || edges.some(e => active(e) && (side === 'L' ? e.from === id : e.to === id))

  const rows = useMemo(() => shown
    .filter(t => !sel || ((sel.from === undefined || (t.assigned_by ?? NONE) === sel.from) && (sel.to === undefined || (t.assigned_to ?? NONE) === sel.to)))
    .sort((a, b) => Number(isOverdue(b, today)) - Number(isOverdue(a, today)) || (a.due_date ?? '9999').localeCompare(b.due_date ?? '9999') || (a.created_at ?? '').localeCompare(b.created_at ?? '')),
  [shown, sel, today])

  const selName = (side: 'L' | 'R', id?: string) => id === undefined ? null : (side === 'L' ? left : right).find(n => n.id === id)?.name ?? ''
  const selTitle = !sel ? tr('All tasks shown above')
    : sel.from !== undefined && sel.to !== undefined ? `${tr('Given by')} ${selName('L', sel.from)} → ${selName('R', sel.to)}`
    : sel.from !== undefined ? `${tr('Given by')} ${selName('L', sel.from)}` : `${tr('With')} ${selName('R', sel.to)}`

  const csv = () => {
    const q = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`
    const lines = [['Task', 'Type', 'Given by', 'Given to', 'Status', 'Priority', 'Due', 'Overdue', 'Days since given', 'Project / quotation stage', 'Blocked'].map(q).join(',')]
    for (const t of rows) lines.push([t.title, t.link ? `Quotation · ${t.kindLabel}` : 'Task', t.assigner?.full_name ?? '', t.assignee?.full_name ?? 'Not assigned', STATUS_LABEL[t.status] ?? t.status, t.priority,
      t.due_date ?? '', isOverdue(t, today) ? 'yes' : '', ageDays(t) ?? '', t.projects?.name ?? t.stageLabel ?? '', t.blocked ? (t.blocked_reason || 'yes') : ''].map(q).join(','))
    const url = URL.createObjectURL(new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }))
    const a = document.createElement('a'); a.href = url; a.download = `tasks-flow-${today}.csv`; a.click(); URL.revokeObjectURL(url)
  }

  const nodeBox = (n: Node, side: 'L' | 'R') => {
    const x = side === 'L' ? 0 : X_R
    const on = side === 'L' ? sel?.from === n.id && sel?.to === undefined : sel?.to === n.id && sel?.from === undefined
    const dim = !nodeActive(side, n.id)
    return (
      <g key={side + n.id} transform={`translate(${x},${n.y})`} opacity={dim ? 0.35 : 1} className="cursor-pointer"
        role="button" tabIndex={0} aria-label={`${n.name}: ${n.count} ${tr(side === 'L' ? 'given' : 'with them')}${n.overdue ? `, ${n.overdue} ${tr('overdue')}` : ''}`}
        onClick={() => setSel(on ? null : side === 'L' ? { from: n.id } : { to: n.id })}
        onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSel(on ? null : side === 'L' ? { from: n.id } : { to: n.id }) } }}>
        <title>{`${n.name} · ${n.count} ${tr(side === 'L' ? 'given' : 'with them')}${n.overdue ? ` · ${n.overdue} ${tr('overdue')}` : ''}`}</title>
        <rect width={NODE_W} height={NODE_H} rx={10} fill="#fff" stroke={on ? '#15803d' : '#e2e8f0'} strokeWidth={on ? 2 : 1} />
        <rect x={side === 'L' ? NODE_W - 4 : 0} width={4} height={NODE_H} rx={2} fill={side === 'L' ? '#64748b' : '#16a34a'} />
        <text x={14} y={22} fontSize={14} fontWeight={600} fill="#0f172a">{cut(n.name, 26)}</text>
        <text x={14} y={40} fontSize={12} fill="#475569">
          {n.count} {tr(side === 'L' ? 'given' : 'with them')}
          {n.overdue > 0 && <tspan fill="#b91c1c" fontWeight={600}>{` · ${n.overdue} ${tr('overdue')}`}</tspan>}
        </text>
      </g>
    )
  }

  return (
    <div className="space-y-4">
      <div className="bg-white rounded-xl border border-slate-100 shadow-sm">
        <div className="px-4 py-3 border-b border-slate-100 flex flex-wrap items-center gap-2 justify-between">
          <div>
            <h3 className="font-semibold text-slate-900 text-sm">{tr('Who gave work → who has it')}</h3>
            <p className="text-xs text-slate-500">{tr('Tasks and quotation work (site visit, preparing, follow-up). Click a person or a line to see that work below. Thicker line = more.')}</p>
          </div>
          <div className="flex flex-wrap gap-1" role="group" aria-label={tr('Which tasks')}>
            {FILTERS.map(([k, label]) => (
              <button key={k} onClick={() => { setFilter(k); setSel(null) }} aria-pressed={filter === k}
                className={`px-2.5 py-1 rounded-lg text-xs font-semibold border ${filter === k ? 'bg-slate-900 text-white border-slate-900' : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'}`}>{tr(label)}</button>
            ))}
          </div>
        </div>

        {shown.length === 0 ? (
          <p className="p-10 text-center text-sm text-slate-400">{tr('No work here.')}</p>
        ) : (
          <div className="overflow-x-auto p-4">
            <div className="flex justify-between text-[11px] font-semibold uppercase tracking-wide text-slate-500 mb-2" style={{ minWidth: 680 }}>
              <span>{tr('Given by')} ({left.length})</span><span>{tr('Given to')} ({right.length})</span>
            </div>
            <svg viewBox={`0 0 ${W} ${height}`} width="100%" style={{ minWidth: 680, maxHeight: Math.max(height, 120) }} role="img"
              aria-label={tr('Task flow: {n} tasks from {a} people to {b} people. The same data is in the table below.', { n: shown.length, a: left.length, b: right.length })}>
              {edges.map(e => {
                const y1 = lY.get(e.from) ?? 0, y2 = rY.get(e.to) ?? 0
                const x1 = NODE_W, x2 = X_R, mx = (x1 + x2) / 2
                const w = 2 + (e.count / maxEdge) * 12
                const on = active(e)
                const picked = sel?.from === e.from && sel?.to === e.to
                const d = `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`
                const label = `${e.count}${e.overdue ? ` · ${e.overdue} ${tr('late')}` : ''}`
                const lw = 10 + label.length * 7
                return (
                  <g key={e.from + '>' + e.to} className="cursor-pointer" opacity={on ? 1 : 0.12}
                    onClick={() => setSel(picked ? null : { from: e.from, to: e.to })}>
                    <title>{`${left.find(n => n.id === e.from)?.name} → ${right.find(n => n.id === e.to)?.name}: ${e.count}${e.overdue ? `, ${e.overdue} ${tr('overdue')}` : ''}`}</title>
                    <path d={d} fill="none" stroke="transparent" strokeWidth={Math.max(w, 16)} />
                    <path d={d} fill="none" stroke={e.overdue ? '#dc2626' : '#16a34a'} strokeOpacity={picked ? 0.9 : 0.45} strokeWidth={w} strokeLinecap="round" />
                    <rect x={mx - lw / 2} y={(y1 + y2) / 2 - 10} width={lw} height={20} rx={10} fill="#fff" stroke={e.overdue ? '#fecaca' : '#e2e8f0'} />
                    <text x={mx} y={(y1 + y2) / 2 + 4} textAnchor="middle" fontSize={12} fontWeight={600} fill={e.overdue ? '#b91c1c' : '#334155'}>{label}</text>
                  </g>
                )
              })}
              {left.map(n => nodeBox(n, 'L'))}
              {right.map(n => nodeBox(n, 'R'))}
            </svg>
            <p className="mt-2 text-[11px] text-slate-500" style={{ minWidth: 680 }}>
              <span className="inline-block w-3 h-1.5 rounded bg-green-600/50 align-middle mr-1" />{tr('on time')} ·
              <span className="inline-block w-3 h-1.5 rounded bg-red-600/50 align-middle mx-1" />{tr('has an overdue task (the number says how many)')}
            </p>
          </div>
        )}
      </div>

      <div className="bg-white rounded-xl border border-slate-100 shadow-sm">
        <div className="px-4 py-3 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <h3 className="font-semibold text-slate-900 text-sm truncate">{selTitle}</h3>
            <span className="text-xs text-slate-500 shrink-0">{tr('{n} task(s)', { n: rows.length })}</span>
            {sel && <button onClick={() => setSel(null)} className="text-xs text-green-700 underline flex items-center gap-0.5 shrink-0"><X size={12} /> {tr('Show all')}</button>}
          </div>
          <button onClick={csv} disabled={!rows.length} className="px-3 py-1.5 text-xs font-semibold border border-slate-200 rounded-lg hover:bg-slate-50 flex items-center gap-1 disabled:opacity-40">
            <Download size={13} /> {tr('Download (Excel / CSV)')}
          </button>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 border-b border-slate-100">
              <tr>{['Task', 'Given by', 'Given to', 'Status', 'Priority', 'Due', 'Waiting'].map(h => (
                <th key={h} className="text-left px-4 py-2.5 text-xs font-semibold text-slate-500 uppercase tracking-wide whitespace-nowrap">{tr(h)}</th>))}</tr>
            </thead>
            <tbody className="divide-y divide-slate-50">
              {rows.map(t => {
                const od = isOverdue(t, today), age = ageDays(t)
                return (
                  <tr key={t.id} className="hover:bg-slate-50 align-top">
                    <td className="px-4 py-2.5 min-w-[220px]">
                      {t.link
                        ? <Link href={t.link} className="font-medium text-slate-800 hover:text-green-700 hover:underline">{t.kindLabel ? tr(t.kindLabel) + t.title.slice(t.kindLabel.length) : t.title}</Link>
                        : <p className="font-medium text-slate-800">{t.title}</p>}
                      {t.link && <p className="text-xs"><span className="text-violet-700 font-semibold">{tr('Quotation')}</span><span className="text-slate-400"> · {tr(t.stageLabel ?? '')}{t.waitingNote ? ` · ${tr(t.waitingNote)}` : ''}</span></p>}
                      {t.projects?.name && <p className="text-xs text-slate-400">{t.projects.name}</p>}
                      {t.blocked && <p className="text-xs text-red-600">{tr('Blocked')}{t.blocked_reason ? `: ${t.blocked_reason}` : ''}</p>}
                      {t.description && <p className="text-xs text-slate-500 line-clamp-2">{t.description}</p>}
                    </td>
                    <td className="px-4 py-2.5 text-slate-600 whitespace-nowrap">{t.assigner?.full_name ?? '—'}</td>
                    <td className="px-4 py-2.5 text-slate-600 whitespace-nowrap">{t.assignee?.full_name ?? <span className="text-amber-700">{tr('Not assigned')}</span>}</td>
                    <td className="px-4 py-2.5"><span className={`text-xs rounded-full px-2 py-0.5 whitespace-nowrap ${STATUS_CHIP[t.status] ?? 'bg-slate-100'}`}>{tr(STATUS_LABEL[t.status] ?? t.status)}</span></td>
                    <td className={`px-4 py-2.5 text-xs font-semibold capitalize ${PRIORITY_CHIP[t.priority] ?? ''}`}>{tr(t.priority)}</td>
                    <td className="px-4 py-2.5 whitespace-nowrap">{t.due_date
                      ? <span className={od ? 'text-red-700 font-semibold' : 'text-slate-600'}>{fmtDate(t.due_date, loc)}{od ? ` · ${tr('overdue')}` : ''}</span>
                      : <span className="text-slate-400 text-xs">{tr('no date')}</span>}</td>
                    <td className="px-4 py-2.5 text-slate-600 whitespace-nowrap">{age == null ? '' : t.status === 'completed' ? tr('done') : age === 0 ? tr('today') : tr('{n} day(s)', { n: age })}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}
