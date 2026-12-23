'use client'

import { useCallback, useEffect, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { inr, todayIso } from '@/lib/workflow'
import { COST_CATEGORIES, CATEGORY_LABEL, FLAG, BAC_SOURCE, indexTone, fmtIndex, type CostLine, type JobSummary, type CostCategory } from '@/lib/jobcost'
import { Calculator, Plus, Loader2, Info } from 'lucide-react'
import { useAutoRefresh } from '@/lib/auto-refresh'

// Job costing + earned value on a job card (supabase/jobcost_v1.sql).
// Budget, margin and CPI / SPI only for the CEO and staff with "prices and margin" access;
// managers, Project Managers and the job's admin officer can enter costs and see the lines they entered.
const CARD = 'bg-white rounded-xl border border-slate-100 shadow-sm'
const INPUT = 'w-full px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-green-500'

interface Data { full: boolean; can_enter: boolean; summary: JobSummary | null; lines: CostLine[]; labour_people: { name: string; hours: number; days: number }[] | null }

export default function JobCosting({ projectId, isCeo }: { projectId: string; isCeo: boolean }) {
  const supabase = createClient()
  const [d, setD] = useState<Data | null>(null)
  const [hidden, setHidden] = useState(false)
  const [open, setOpen] = useState(false)
  const [form, setForm] = useState({ category: 'material' as CostCategory, description: '', qty: '1', unit: '', rate: '', date: todayIso(), vendor: '', bill: '' })
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [note, setNote] = useState('')
  const [budget, setBudget] = useState<{ amount: string; note: string } | null>(null)
  const [showVoided, setShowVoided] = useState(false)

  const load = useCallback(async () => {
    const { data, error } = await supabase.rpc('job_costing', { p_project: projectId })
    if (error) { setHidden(true); return }   // no access, or the database update is not run yet
    setD(data as Data)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId])
  useEffect(() => { load() }, [load])
  useAutoRefresh(load)

  if (hidden) return null
  if (!d) return <div className={`${CARD} p-5 text-sm text-slate-400 flex items-center gap-2`}><Loader2 size={14} className="animate-spin" /> Job costing…</div>

  const s = d.summary
  const amount = Number(form.qty || 0) * Number(form.rate || 0)
  const add = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setErr('')
    const { error } = await supabase.rpc('add_job_cost', {
      p_project: projectId, p_category: form.category, p_description: form.description, p_qty: Number(form.qty), p_unit: form.unit || null,
      p_rate: Number(form.rate), p_date: form.date, p_vendor: form.vendor || null, p_bill: form.bill || null })
    setBusy(false)
    if (error) { setErr(error.message); return }
    setForm({ ...form, description: '', qty: '1', unit: '', rate: '', vendor: '', bill: '' })
    setNote(`Added ${inr(amount)}`); setTimeout(() => setNote(''), 4000)
    load()
  }
  const voidLine = async (l: CostLine) => {
    const reason = window.prompt(`Void "${l.description}" (${inr(l.amount)})?\nIt stays in the record, struck out. Why?`)
    if (reason === null) return
    const { error } = await supabase.rpc('void_job_cost', { p_id: l.id, p_reason: reason })
    if (error) setErr(error.message); else load()
  }
  const saveBudget = async (clear = false) => {
    if (!budget && !clear) return
    const { error } = await supabase.rpc('set_job_budget', { p_project: projectId, p_amount: clear ? null : Number(budget!.amount), p_note: clear ? null : budget!.note })
    if (error) { setErr(error.message); return }
    setBudget(null); load()
  }

  const lines = d.lines.filter(l => showVoided || !l.voided_at)
  const voidedCount = d.lines.filter(l => l.voided_at).length
  const cats = Array.from(new Set([...Object.keys(s?.planned ?? {}), ...Object.keys(s?.by_category ?? {}), ...(s?.labour?.cost ? ['labour'] : [])]))

  return (
    <section className={`${CARD} print:hidden`}>
      <div className="px-5 py-3 border-b border-slate-100 flex flex-wrap items-center gap-2">
        <Calculator size={16} className="text-green-600" />
        <h3 className="font-semibold text-sm text-slate-900">Job costing &amp; earned value</h3>
        {s && <span className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${FLAG[s.flag][1]}`}>{FLAG[s.flag][0]}</span>}
        <span className="text-[11px] text-slate-400">before GST</span>
        {d.can_enter && <button onClick={() => setOpen(!open)} className="ml-auto flex items-center gap-1 px-3 py-1.5 text-xs font-semibold rounded-lg bg-green-600 text-white hover:bg-green-700"><Plus size={13} /> Add a cost</button>}
      </div>

      {s && (
        <div className="p-5 space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <Tile label="Revenue" value={inr(s.revenue)} sub="sold price before GST" />
            <Tile label="Budget (BAC)" value={inr(s.bac)} sub={BAC_SOURCE[s.bac_source]} />
            <Tile label="Spent so far (AC)" value={inr(s.ac)} sub={`${s.labour.hours} h labour from attendance`} />
            <Tile label="Forecast final cost (EAC)" value={inr(s.eac)} sub={s.per_kw_cost ? `${inr(s.per_kw_cost)} per kW` : ''} />
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <Tile label="Work done" value={`${s.pct_complete}%`} sub={`planned by today: ${s.pct_planned}%`} />
            <Tile label="CPI (cost)" value={fmtIndex(s.cpi)} tone={indexTone(s.cpi)} sub={s.cpi == null ? 'no costs yet' : s.cpi >= 1 ? 'within budget' : `₹${Math.round(100 - s.cpi * 100)} over per ₹100 of work`} />
            <Tile label="SPI (schedule)" value={fmtIndex(s.spi)} tone={indexTone(s.spi, 0.9)} sub={s.spi == null ? 'nothing planned yet' : s.spi >= 1 ? 'on or ahead of plan' : 'behind the milestone plan'} />
            <Tile label="Margin: planned → forecast" value={`${s.planned_margin_pct ?? '—'}% → ${s.forecast_margin_pct ?? '—'}%`}
              tone={(s.forecast_margin_pct ?? 0) < (s.planned_margin_pct ?? 0) - 2 ? 'text-red-700' : 'text-slate-900'} sub={`${inr(s.planned_margin)} → ${inr(s.forecast_margin)}`} />
          </div>

          {cats.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="text-xs text-slate-500 bg-slate-50"><tr>{['Cost', 'Planned', 'Actual', 'Difference'].map(h => <th key={h} className="text-left px-3 py-1.5">{h}</th>)}</tr></thead>
                <tbody className="divide-y divide-slate-100">
                  {cats.map(c => {
                    const actual = (s.by_category[c] ?? 0) + (c === 'labour' ? s.labour.cost : 0)
                    const plan = s.planned[c]
                    return <tr key={c}><td className="px-3 py-1.5">{CATEGORY_LABEL[c] ?? c}{c === 'labour' && s.labour.cost > 0 ? <span className="text-[11px] text-slate-400"> (incl. {inr(s.labour.cost)} from attendance)</span> : null}</td>
                      <td className="px-3 py-1.5 tabular-nums">{plan != null ? inr(plan) : '—'}</td><td className="px-3 py-1.5 tabular-nums">{inr(actual)}</td>
                      <td className={`px-3 py-1.5 tabular-nums ${plan != null && actual > plan ? 'text-red-700 font-semibold' : 'text-slate-500'}`}>{plan != null ? (actual > plan ? '+' : '') + inr(actual - plan).replace('₹-', '−₹') : ''}</td></tr>
                  })}
                </tbody>
              </table>
            </div>
          )}

          {d.labour_people && d.labour_people.length > 0 && (
            <p className="text-xs text-slate-500"><b>Labour from attendance:</b> {d.labour_people.map(x => `${x.name} ${x.hours} h (${x.days} day${x.days === 1 ? '' : 's'})`).join(' · ')}</p>
          )}

          <details className="text-xs text-slate-500">
            <summary className="cursor-pointer flex items-center gap-1"><Info size={12} /> How these numbers work</summary>
            <ul className="mt-1 list-disc pl-5 space-y-0.5">
              <li><b>Earned value (EV)</b> = budget × weighted share of milestones done ({inr(s.ev)}). <b>Planned value (PV)</b> = budget × milestones whose planned date has passed ({inr(s.pv)}).</li>
              <li><b>CPI</b> = EV ÷ AC: below 1 means the work done cost more than budgeted. <b>SPI</b> = EV ÷ PV: below 1 means behind the milestone plan.</li>
              <li><b>Forecast final cost</b> = spent + remaining budget ÷ CPI (the rest of the job is assumed to go the way it has so far).</li>
              <li>Labour from attendance = hours clocked in at this site × the hourly rate (Job costing page). Enter material, transport and fee bills here as they come.</li>
            </ul>
          </details>

          {isCeo && (budget ? (
            <div className="flex flex-wrap gap-2 items-end bg-slate-50 rounded-lg p-3">
              <label className="text-xs text-slate-500">Budget (₹ before GST)<input type="number" min="0" className={INPUT} value={budget.amount} onChange={e => setBudget({ ...budget, amount: e.target.value })} /></label>
              <label className="text-xs text-slate-500 flex-1 min-w-[200px]">Why set by hand<input className={INPUT} value={budget.note} onChange={e => setBudget({ ...budget, note: e.target.value })} placeholder="e.g. Scope reduced to 3 kW" /></label>
              <button onClick={() => saveBudget()} className="px-3 py-2 bg-slate-900 text-white rounded-lg text-xs font-semibold">Save budget</button>
              <button onClick={() => setBudget(null)} className="px-3 py-2 text-xs text-slate-600">Cancel</button>
            </div>
          ) : (
            <p className="text-xs"><button onClick={() => setBudget({ amount: String(Math.round(s.bac)), note: '' })} className="text-green-700 hover:underline">Set the budget by hand</button>
              {s.bac_source === 'manual' && <> · {s.budget_note} · <button onClick={() => saveBudget(true)} className="text-green-700 hover:underline">use the quotation costing again</button></>}</p>
          ))}
        </div>
      )}

      {open && d.can_enter && (
        <form onSubmit={add} className="mx-5 mb-4 p-4 rounded-lg bg-slate-50 space-y-2">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <label className="text-xs text-slate-500">Kind<select className={INPUT} value={form.category} onChange={e => setForm({ ...form, category: e.target.value as CostCategory })}>
              {COST_CATEGORIES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
            <label className="text-xs text-slate-500 col-span-2 sm:col-span-3">What for<input required minLength={3} className={INPUT} value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} placeholder="e.g. DC cable 4 sq mm, 100 m" /></label>
            <label className="text-xs text-slate-500">Quantity<input required type="number" min="0.01" step="any" className={INPUT} value={form.qty} onChange={e => setForm({ ...form, qty: e.target.value })} /></label>
            <label className="text-xs text-slate-500">Unit<input className={INPUT} value={form.unit} onChange={e => setForm({ ...form, unit: e.target.value })} placeholder="m, nos, trip" /></label>
            <label className="text-xs text-slate-500">Rate (₹ before GST)<input required type="number" min="0" step="any" className={INPUT} value={form.rate} onChange={e => setForm({ ...form, rate: e.target.value })} /></label>
            <label className="text-xs text-slate-500">Date<input required type="date" max={todayIso()} className={INPUT} value={form.date} onChange={e => setForm({ ...form, date: e.target.value })} /></label>
            <label className="text-xs text-slate-500 col-span-2">Supplier / paid to<input className={INPUT} value={form.vendor} onChange={e => setForm({ ...form, vendor: e.target.value })} /></label>
            <label className="text-xs text-slate-500 col-span-2">Bill / voucher no.<input className={INPUT} value={form.bill} onChange={e => setForm({ ...form, bill: e.target.value })} /></label>
          </div>
          {err && <p role="alert" className="text-sm text-red-700">{err}</p>}
          <div className="flex items-center gap-2 justify-end">
            {note && <span className="text-xs text-green-700 mr-auto">{note}</span>}
            <span className="text-sm text-slate-600">Amount: <b>{inr(amount)}</b></span>
            <button type="button" onClick={() => setOpen(false)} className="px-3 py-2 text-xs text-slate-600">Close</button>
            <button disabled={busy} className="px-4 py-2 bg-green-600 text-white rounded-lg text-xs font-semibold disabled:opacity-50">{busy ? 'Saving…' : 'Add cost'}</button>
          </div>
        </form>
      )}
      {!open && err && <p role="alert" className="mx-5 mb-3 text-sm text-red-700">{err}</p>}

      {d.lines.length > 0 ? (
        <div className="border-t border-slate-100">
          <div className="px-5 py-2 flex items-center text-xs text-slate-500">
            <span>{d.full ? 'Cost lines' : 'Cost lines you entered'}</span>
            {voidedCount > 0 && <button onClick={() => setShowVoided(!showVoided)} className="ml-auto text-green-700 hover:underline">{showVoided ? 'Hide' : 'Show'} {voidedCount} voided</button>}
          </div>
          <ul className="divide-y divide-slate-100 text-sm">
            {lines.map(l => (
              <li key={l.id} className={`px-5 py-2 flex flex-wrap gap-x-3 gap-y-0.5 items-baseline ${l.voided_at ? 'opacity-50 line-through' : ''}`}>
                <span className="text-xs text-slate-400 w-16">{l.cost_date.slice(8, 10)}/{l.cost_date.slice(5, 7)}</span>
                <span className="text-[11px] px-1.5 rounded bg-slate-100 text-slate-600">{CATEGORY_LABEL[l.category]}</span>
                <span className="flex-1 min-w-[160px]">{l.description}<span className="text-xs text-slate-400"> · {l.qty} {l.unit ?? ''} × {inr(l.rate)}{l.vendor ? ` · ${l.vendor}` : ''}{l.bill_ref ? ` · ${l.bill_ref}` : ''} · {l.entered_by_name}</span>
                  {l.voided_at && <span className="block text-xs no-underline">Voided by {l.voided_by_name}: {l.void_reason}</span>}</span>
                <span className="tabular-nums font-semibold">{inr(l.amount)}</span>
                {!l.voided_at && <button onClick={() => voidLine(l)} className="text-xs text-slate-400 hover:text-red-600 no-underline">void</button>}
              </li>
            ))}
          </ul>
        </div>
      ) : !s && <p className="px-5 py-4 text-sm text-slate-500">No costs entered yet. Add material, transport and fee bills as they come.</p>}
    </section>
  )
}

function Tile({ label, value, sub, tone = 'text-slate-900' }: { label: string; value: string; sub?: string; tone?: string }) {
  return (
    <div className="rounded-lg bg-slate-50 px-3 py-2">
      <p className="text-[11px] text-slate-500">{label}</p>
      <p className={`text-lg font-bold tabular-nums ${tone}`}>{value}</p>
      {sub && <p className="text-[11px] text-slate-400 leading-tight">{sub}</p>}
    </div>
  )
}
