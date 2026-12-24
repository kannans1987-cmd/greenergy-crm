'use client'

// Who won this order, and the trail of everyone who worked on it (supabase/order_credit_v1.sql).
// The credit is set automatically when the job card is created; the CEO / admin manager can correct it with a reason.
import { useCallback, useEffect, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { Trophy, Pencil, X } from 'lucide-react'
import { useAutoRefresh } from '@/lib/auto-refresh'
import { useI18n } from '@/lib/i18n'

interface Step { step: string; who: string | null; given_by?: string | null; at: string | null; detail?: string | null }
interface Trail {
  has_job_card: boolean; job_number: string | null
  credit: { won_by: string | null; won_by_name: string | null; lead_by: string | null; lead_by_name: string | null; auto: boolean; note: string | null; set_by_name: string | null; set_at: string } | null
  steps: Step[]; people: { id: string; name: string }[]
}
const LABEL: Record<string, string> = {
  enquiry: 'Enquiry logged', site_visit: 'Site visit', quotation: 'Quotation prepared', follow_up: 'Follow-ups',
  hot: 'Marked HOT', accepted: 'Customer accepted', job_card: 'Job card created',
}
const SOURCE: Record<string, string> = { website: 'Website', walk_in: 'Walk-in', referral: 'Referral', phone: 'Phone', social_media: 'Social media', other: 'Other' }
const when = (t: string | null) => t ? new Date(t).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : ''

export default function OrderCredit({ quotationId, canEdit, staff }: { quotationId: string; canEdit: boolean; staff: { id: string; full_name: string }[] }) {
  const { t: tr } = useI18n()
  const supabase = createClient()
  const [t, setT] = useState<Trail | null>(null)
  const [edit, setEdit] = useState(false)
  const [form, setForm] = useState({ won: '', lead: '', note: '' })
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    const { data, error } = await supabase.rpc('order_trail', { p_quotation: quotationId })
    if (!error && data) setT(data as Trail)
  }, [quotationId])
  useEffect(() => { load() }, [load])
  useAutoRefresh(load)
  if (!t) return null

  const save = async () => {
    setErr(''); setBusy(true)
    const { error } = await supabase.rpc('set_order_credit', { p_quotation: quotationId, p_won_by: form.won || null, p_lead_by: form.lead || null, p_note: form.note })
    setBusy(false)
    if (error) { setErr(error.message); return }
    setEdit(false); load()
  }
  // the people on this order first, then everyone else
  const onOrder = new Set(t.people.map(p => p.id))
  const options = [...t.people.map(p => ({ id: p.id, full_name: p.name })), ...staff.filter(s => !onOrder.has(s.id))]
  const c = t.credit

  return (
    <div className="bg-white rounded-xl border border-slate-100 shadow-sm">
      <div className="flex items-center gap-2 px-5 py-3 border-b border-slate-100">
        <Trophy size={16} className="text-amber-500" /><h3 className="font-semibold text-sm">{tr('Who won this order')}</h3>
        {canEdit && t.has_job_card && !edit && (
          <button onClick={() => { setForm({ won: c?.won_by ?? '', lead: c?.lead_by ?? '', note: '' }); setEdit(true) }}
            className="ml-auto flex items-center gap-1 text-xs text-green-700 hover:underline"><Pencil size={12} /> {tr('Change')}</button>
        )}
      </div>
      <div className="p-5 space-y-4">
        {t.has_job_card ? (
          <div className="flex flex-wrap gap-3">
            <div className="rounded-lg bg-amber-50 border border-amber-200 px-4 py-2.5 min-w-[12rem]">
              <p className="text-[11px] font-semibold text-amber-800 uppercase tracking-wide">{tr('🏆 Won by')}</p>
              <p className="text-base font-bold text-slate-900">{c?.won_by_name ?? tr('Not credited yet')}</p>
              {c && <p className="text-[11px] text-slate-500">{c.auto ? tr('Set automatically at job card') : tr('Set by {v1} · {v2}', { v1: String(c.set_by_name ?? '—'), v2: String(when(c.set_at)) })}</p>}
            </div>
            <div className="rounded-lg bg-slate-50 border border-slate-200 px-4 py-2.5 min-w-[12rem]">
              <p className="text-[11px] font-semibold text-slate-600 uppercase tracking-wide">{tr('Lead brought by')}</p>
              <p className="text-base font-semibold text-slate-900">{c?.lead_by_name ?? '—'}</p>
            </div>
            {c?.note && <p className="text-xs text-slate-600 self-center">“{c.note}”</p>}
          </div>
        ) : (
          <p className="text-xs text-slate-500">{tr('The order is credited automatically when the job card is created: to the person following up the customer, else whoever logged the most follow-ups, else the person who prepared the quotation.')}</p>
        )}

        {edit && (
          <div className="border border-green-200 bg-green-50/40 rounded-lg p-3 space-y-2 text-sm">
            <div className="flex items-center justify-between"><p className="font-semibold">{tr('Change the credit')}</p><button onClick={() => setEdit(false)} aria-label={tr('Close')}><X size={15} /></button></div>
            <div className="flex flex-wrap gap-3">
              <label className="text-xs text-slate-600">{tr('Won by')}
                <select value={form.won} onChange={e => setForm({ ...form, won: e.target.value })} className="block mt-1 border border-slate-200 rounded px-2 py-1.5 text-sm min-w-[12rem]">
                  <option value="">{tr('Choose…')}</option>
                  {options.map(p => <option key={p.id} value={p.id}>{p.full_name}{onOrder.has(p.id) ? ' ★' : ''}</option>)}
                </select></label>
              <label className="text-xs text-slate-600">{tr('Lead brought by')}
                <select value={form.lead} onChange={e => setForm({ ...form, lead: e.target.value })} className="block mt-1 border border-slate-200 rounded px-2 py-1.5 text-sm min-w-[12rem]">
                  <option value="">{tr('— (website / walk-in)')}</option>
                  {options.map(p => <option key={p.id} value={p.id}>{p.full_name}{onOrder.has(p.id) ? ' ★' : ''}</option>)}
                </select></label>
            </div>
            <input value={form.note} onChange={e => setForm({ ...form, note: e.target.value })} maxLength={300} placeholder={tr('Reason (required), e.g. closed the deal at the site meeting')}
              className="w-full border border-slate-200 rounded px-2 py-1.5" />
            <p className="text-[11px] text-slate-500">{tr('★ = worked on this order. The person credited is told; the change is kept in the audit log.')}</p>
            {err && <p className="text-xs text-red-600">{err}</p>}
            <button onClick={save} disabled={busy} className="bg-green-600 hover:bg-green-700 text-white text-xs px-4 py-1.5 rounded-lg disabled:opacity-50">{tr('Save')}</button>
          </div>
        )}

        <ol className="relative border-l-2 border-slate-100 ml-2 space-y-3">
          {t.steps.map(s => {
            const done = !!(s.who || s.at)
            return (
              <li key={s.step} className="ml-4">
                <span className={`absolute -left-[7px] w-3 h-3 rounded-full ${done ? 'bg-green-500' : 'bg-slate-200'}`} />
                <p className={`text-sm ${done ? 'text-slate-900 font-medium' : 'text-slate-400'}`}>{tr(LABEL[s.step] ?? s.step)}
                  {s.who && <span className="font-semibold"> · {s.who}</span>}</p>
                <p className="text-xs text-slate-500">
                  {[s.step === 'enquiry' && s.detail ? (SOURCE[s.detail.split(' · ')[0]] ?? s.detail.split(' · ')[0]) + (s.detail.includes(' · ') ? ' · ' + s.detail.split(' · ').slice(1).join(' · ') : '') : s.step !== 'enquiry' ? s.detail : null,
                    s.given_by ? `given by ${s.given_by}` : null, when(s.at)].filter(Boolean).join(' · ') || (done ? '' : tr('Not yet'))}
                </p>
              </li>
            )
          })}
        </ol>
      </div>
    </div>
  )
}
