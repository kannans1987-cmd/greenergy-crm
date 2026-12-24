'use client'

import { useCallback, useEffect, useState } from 'react'
import { Loader2, Save } from 'lucide-react'
import Header from '@/components/staff/Header'
import { createClient } from '@/lib/supabase/client'
import { formatInvoiceNumber, invoiceNumberProblem, fyOf } from '@/lib/invoice'
import { useAutoRefresh } from '@/lib/auto-refresh'
import { useI18n } from '@/lib/i18n'

// The CEO's rules: when a quotation may be approved without the CEO, referral reward, neighbour-group
// discounts, alert timing, and the company details printed on invoices, reports and reminders.

type Row = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
const CARD = 'bg-white rounded-xl border border-slate-100 shadow-sm p-5 space-y-3'
const INPUT = 'border border-slate-200 rounded-lg px-3 py-2 text-sm w-full bg-white'
const F = ({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) =>
  <label className="block"><span className="text-xs font-medium text-slate-600 block mb-1">{label}</span>{children}{hint && <span className="text-[11px] text-slate-400">{hint}</span>}</label>

export default function Rules() {
  const { t: tr } = useI18n()
  const supabase = createClient()
  const [s, setS] = useState<Record<string, Row>>({})
  const [uid, setUid] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [missing, setMissing] = useState(false)
  const [msg, setMsg] = useState<{ t: string; ok: boolean } | null>(null)
  const [nextNo, setNextNo] = useState('')
  const [nextShown, setNextShown] = useState('')

  const load = useCallback(async () => {
    const { data: { user } } = await supabase.auth.getUser()
    setUid(user?.id ?? null)
    const { data, error } = await supabase.from('business_settings').select('key, data')
    setMissing(!!error)
    setS(Object.fromEntries((data ?? []).map((r: Row) => [r.key, r.data])))
    setLoading(false)
    supabase.rpc('next_invoice_number_preview').then(({ data: n, error: e }) => { if (!e && n) setNextShown(n as string) })
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useEffect(() => { load() }, [load])
  useAutoRefresh(load)

  const set = (key: string, k: string, v: unknown) => setS(x => ({ ...x, [key]: { ...(x[key] ?? {}), [k]: v } }))
  async function save(key: string) {
    const { error } = await supabase.from('business_settings').upsert({ key, data: s[key] ?? {}, updated_by: uid, updated_at: new Date().toISOString() })
    setMsg(error ? { t: error.message, ok: false } : { t: 'Saved', ok: true }); setTimeout(() => setMsg(null), 3500)
  }
  const SaveBtn = ({ k }: { k: string }) => <div className="flex justify-end"><button onClick={() => save(k)} className="px-4 py-2 bg-green-600 text-white text-sm font-semibold rounded-lg flex items-center gap-1"><Save size={14} /> {tr('Save')}</button></div>

  if (loading) return <div className="flex items-center justify-center h-screen"><Loader2 className="animate-spin text-green-600" /></div>
  const a = s.auto_approval ?? {}, r = s.referral ?? {}, g = s.group_buy ?? {}, al = s.alerts ?? {}, c = s.company ?? {}, kb = s.kanban ?? {}, lv = s.leave ?? {}, oh = s.office_hours ?? {}, iv = s.invoice ?? {}
  const tiers: { homes: number; discount_pct: number }[] = g.tiers ?? []

  return (
    <div className="flex flex-col min-h-screen bg-slate-50">
      <Header title="Business rules" subtitle="Your decisions, written once, applied every time" />
      {msg && <div role="status" className={`fixed top-16 right-4 z-50 px-4 py-3 rounded-xl shadow-xl text-sm text-white ${msg.ok ? 'bg-green-600' : 'bg-red-600'}`}>{msg.t}</div>}
      <div className="flex-1 p-4 sm:p-6 max-w-3xl mx-auto w-full space-y-5">
        {missing && <p className="text-sm bg-amber-50 text-amber-800 rounded-lg px-3 py-2">{tr('The growth database update has not been run yet (supabase/growth_v1.sql).')}</p>}

        <div className={CARD}>
          <h2 className="font-semibold text-slate-900">{tr('Auto-approval of quotations')}</h2>
          <p className="text-xs text-slate-500">{tr('A quotation submitted by staff is approved at once, without waiting for you, only if')} <b>{tr('all')}</b> {tr('of these hold. It must also be priced from the price list with no extra items, and re-priced after any size change. Everything else still comes to you. You are told about every auto-approval.')}</p>
          <label className="flex items-center gap-2 text-sm font-semibold"><input type="checkbox" checked={!!a.enabled} onChange={e => set('auto_approval', 'enabled', e.target.checked)} /> {tr('Switch on auto-approval')}</label>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <F label={tr('Up to (kW)')}><input className={INPUT} type="number" min="1" step="0.5" value={a.max_kw ?? 10} onChange={e => set('auto_approval', 'max_kw', Number(e.target.value))} /></F>
            <F label={tr('Margin at least (%)')} hint={tr('(price before GST − cost) ÷ price')}><input className={INPUT} type="number" min="0" max="60" step="0.5" value={a.min_margin_pct ?? 15} onChange={e => set('auto_approval', 'min_margin_pct', Number(e.target.value))} /></F>
            <F label={tr('Discount at most (%)')}><input className={INPUT} type="number" min="0" max="30" step="0.5" value={a.max_discount_pct ?? 3} onChange={e => set('auto_approval', 'max_discount_pct', Number(e.target.value))} /></F>
          </div>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={a.domestic_only !== false} onChange={e => set('auto_approval', 'domestic_only', e.target.checked)} /> {tr('Homes (domestic) only: commercial and industrial always come to me')}</label>
          <SaveBtn k="auto_approval" />
        </div>

        <div className={CARD}>
          <h2 className="font-semibold text-slate-900">{tr('Referral reward')}</h2>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <F label={tr('Reward per installed referral (₹)')}><input className={INPUT} type="number" min="0" step="100" value={r.reward_amount ?? 0} onChange={e => set('referral', 'reward_amount', Number(e.target.value))} /></F>
            <div className="sm:col-span-2"><F label={tr('How it is paid (shown to staff)')}><input className={INPUT} value={r.reward_note ?? ''} onChange={e => set('referral', 'reward_note', e.target.value)} /></F></div>
          </div>
          <SaveBtn k="referral" />
        </div>

        <div className={CARD}>
          <h2 className="font-semibold text-slate-900">{tr('Neighbour group discounts')}</h2>
          <p className="text-xs text-slate-500">{tr('Shown on each quotation in a group; staff apply the discount when preparing it (an auto-approval still checks your discount limit).')}</p>
          {tiers.map((t, i) => (
            <div key={i} className="flex items-center gap-2 text-sm">
              <input className={`${INPUT} w-24`} type="number" min="2" value={t.homes} onChange={e => set('group_buy', 'tiers', tiers.map((x, j) => j === i ? { ...x, homes: Number(e.target.value) } : x))} aria-label={tr('Homes')} /> {tr('homes or more →')}
              <input className={`${INPUT} w-24`} type="number" min="0" max="20" step="0.5" value={t.discount_pct} onChange={e => set('group_buy', 'tiers', tiers.map((x, j) => j === i ? { ...x, discount_pct: Number(e.target.value) } : x))} aria-label={tr('Discount %')} /> {tr('% off')}
              <button className="text-xs text-red-600" onClick={() => set('group_buy', 'tiers', tiers.filter((_, j) => j !== i))}>{tr('Remove')}</button>
            </div>))}
          <button className="text-xs font-semibold text-green-700" onClick={() => set('group_buy', 'tiers', [...tiers, { homes: (tiers[tiers.length - 1]?.homes ?? 2) + 2, discount_pct: 0 }])}>{tr('+ Add a tier')}</button>
          <SaveBtn k="group_buy" />
        </div>

        <div className={CARD}>
          <h2 className="font-semibold text-slate-900">{tr('Alerts')}</h2>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <F label={tr('Alert if a lead is not called within (minutes)')}><input className={INPUT} type="number" min="10" max="480" step="5" value={al.first_call_minutes ?? 60} onChange={e => set('alerts', 'first_call_minutes', Number(e.target.value))} /></F>
            <F label={tr('Working day starts (hour)')}><input className={INPUT} type="number" min="0" max="23" value={al.day_start ?? 9} onChange={e => set('alerts', 'day_start', Number(e.target.value))} /></F>
            <F label={tr('Working day ends (hour)')}><input className={INPUT} type="number" min="1" max="24" value={al.day_end ?? 19} onChange={e => set('alerts', 'day_end', Number(e.target.value))} /></F>
          </div>
          <p className="text-[11px] text-slate-400">{tr('A lead that arrives at night is alerted once the working day starts.')}</p>
          <SaveBtn k="alerts" />
        </div>

        <div className={CARD}>
          <h2 className="font-semibold text-slate-900">{tr('Office hours and late marks')}</h2>
          <p className="text-xs text-slate-500">{tr('The first clock-in of the day after the start time plus the grace is marked')} <b>{tr('late')}</b> {tr('(office, site, out on work and service alike). The weekly off day is never late. Leaving before the closing time shows as “left early”. You can excuse a late mark on the Attendance page.')}</p>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <F label={tr('Office starts')}><input className={INPUT} type="time" value={oh.start ?? '09:40'} onChange={e => set('office_hours', 'start', e.target.value)} /></F>
            <F label={tr('Office closes')}><input className={INPUT} type="time" value={oh.end ?? '18:00'} onChange={e => set('office_hours', 'end', e.target.value)} /></F>
            <F label={tr('Grace for late comers (minutes)')} hint={(() => { const [h, m] = String(oh.start ?? '09:40').split(':').map(Number); const t = h * 60 + m + Number(oh.grace_minutes ?? 40); return `On time until ${(Math.floor(t / 60) % 12) || 12}:${String(t % 60).padStart(2, '0')} ${Math.floor(t / 60) < 12 ? 'AM' : 'PM'}` })()}>
              <input className={INPUT} type="number" min="0" max="240" value={oh.grace_minutes ?? 40} onChange={e => set('office_hours', 'grace_minutes', Math.max(0, Math.min(240, Math.round(Number(e.target.value)))))} /></F>
            <F label={tr('Half day: afternoon starts at')} hint={tr('Empty = midway between start and close. A morning half-day leave is on time until this plus the grace.')}>
              <input className={INPUT} type="time" value={oh.half_day_at ?? ''} onChange={e => set('office_hours', 'half_day_at', e.target.value)} /></F>
            <F label={tr('Lunch breaks a day (office staff)')} hint={tr('Clock out for lunch, clock in again at the office. 0 = once a day.')}>
              <input className={INPUT} type="number" min="0" max="3" value={oh.breaks_per_day ?? 1} onChange={e => set('office_hours', 'breaks_per_day', Math.max(0, Math.min(3, Math.round(Number(e.target.value)))))} /></F>
            <F label={tr('Lunch break allowed (minutes)')} hint={tr('Counted from the clock-out (out 1:10 PM → back by 2:10 PM with 60). A longer break is marked in Team attendance.')}>
              <input className={INPUT} type="number" min="0" max="240" step="5" value={oh.lunch_minutes ?? 60} onChange={e => set('office_hours', 'lunch_minutes', Math.max(0, Math.min(240, Math.round(Number(e.target.value)))))} /></F>
          </div>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={oh.notify_staff ?? true} onChange={e => set('office_hours', 'notify_staff', e.target.checked)} /> {tr('Tell the person “Late today”')}</label>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={oh.notify_ceo ?? true} onChange={e => set('office_hours', 'notify_ceo', e.target.checked)} /> {tr('Tell me when someone is late')}</label>
          <SaveBtn k="office_hours" />
        </div>

        <div className={CARD}>
          <h2 className="font-semibold text-slate-900">{tr('Leave policy')}</h2>
          <p className="text-xs text-slate-500">{tr('Applied by the database to every leave: the Sr Admin Manager approves first, then you. Abrupt casual leave and absence without intimation are always loss of pay; sick leave is paid only with a medical certificate.')}</p>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <F label={tr('Casual leave: days of notice needed')}><input className={INPUT} type="number" min="0" max="30" value={lv.notice_days ?? 5} onChange={e => set('leave', 'notice_days', Math.max(0, Math.round(Number(e.target.value))))} /></F>
            <F label={tr('Casual leave: paid days')}><input className={INPUT} type="number" min="0" max="10" value={lv.casual_paid_days ?? 1} onChange={e => set('leave', 'casual_paid_days', Math.max(0, Math.round(Number(e.target.value))))} /></F>
            <F label={tr('…paid days if the reason is genuine')}><input className={INPUT} type="number" min="0" max="10" value={lv.casual_paid_days_genuine ?? 2} onChange={e => set('leave', 'casual_paid_days_genuine', Math.max(0, Math.round(Number(e.target.value))))} /></F>
            <F label={tr('Termination review after (days away)')}><input className={INPUT} type="number" min="3" max="60" value={lv.termination_days ?? 10} onChange={e => set('leave', 'termination_days', Math.max(3, Math.round(Number(e.target.value))))} /></F>
            <F label={tr('Permission: longest (minutes)')}><input className={INPUT} type="number" min="15" max="240" step="15" value={lv.permission_max_minutes ?? 60} onChange={e => set('leave', 'permission_max_minutes', Math.max(15, Math.min(240, Math.round(Number(e.target.value)))))} /></F>
            <F label={tr('Permissions a month (0 = no limit)')}><input className={INPUT} type="number" min="0" max="31" value={lv.permissions_per_month ?? 2} onChange={e => set('leave', 'permissions_per_month', Math.max(0, Math.round(Number(e.target.value))))} /></F>
            <F label={tr('Sick leave can be applied up to (days after)')}><input className={INPUT} type="number" min="0" max="30" value={lv.sick_backdate_days ?? 7} onChange={e => set('leave', 'sick_backdate_days', Math.max(0, Math.round(Number(e.target.value))))} /></F>
            <div><span className="text-xs font-medium text-slate-600 mb-1 block">{tr('Weekly off (not counted as leave)')}</span>
              <div className="flex flex-wrap gap-2 text-xs">{['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d, i) => {
                const off: number[] = Array.isArray(lv.week_off) ? lv.week_off : [0]
                return <label key={d} className="flex items-center gap-1"><input type="checkbox" checked={off.includes(i)} className="accent-green-600"
                  onChange={e => set('leave', 'week_off', e.target.checked ? [...off, i].sort() : off.filter(x => x !== i))} />{d}</label>
              })}</div></div>
          </div>
          <SaveBtn k="leave" />
        </div>

        <div className={CARD}>
          <h2 className="font-semibold text-slate-900">{tr('Task board (Kanban)')}</h2>
          <p className="text-xs text-slate-500">{tr('A WIP limit stops people starting more than they can finish: a new task can go to “Doing” only when there is room. You and the admin manager can go over it for urgent work.')}</p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <F label={tr('Tasks in “Doing” per person (0 = no limit)')}><input className={INPUT} type="number" min="0" max="20" value={kb.wip_per_person ?? 3} onChange={e => set('kanban', 'wip_per_person', Math.max(0, Math.round(Number(e.target.value))))} /></F>
            <F label={tr('Mark a card amber after this many days in one column')}><input className={INPUT} type="number" min="1" max="30" value={kb.aging_days ?? 3} onChange={e => set('kanban', 'aging_days', Math.max(1, Math.round(Number(e.target.value))))} /></F>
          </div>
          <SaveBtn k="kanban" />
        </div>

        <div className={CARD}>
          <h2 className="font-semibold text-slate-900">{tr('Project invoices')}</h2>
          <p className="text-xs text-slate-500">{tr('Tax invoices raised from a project after commissioning, and the monthly register in')} <b>{tr('Invoices & GST')}</b>{tr('. The total is GST-inclusive; GST is worked back out of it with the share and rates below. Set the format first, then the next number so the CRM continues your own series. A GST invoice number has at most 16 characters (letters, digits, / and -); it restarts each financial year.')}</p>
          {(() => {
            const fy = fyOf(new Date()), sample = formatInvoiceNumber(iv.format ?? 'GSS/{FY2}/{N}', fy, Number(nextNo) || 1, Number(iv.digits ?? 4)), bad = invoiceNumberProblem(sample)
            return <>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2"><F label={tr('Number format')} hint={tr('{FY2} = 26-27 · {FY} = 2026-27 · {N} = running number. E.g. GSS/{FY2}/{N} → GSS/26-27/0058')}>
                  <input className={INPUT} value={iv.format ?? 'GSS/{FY2}/{N}'} onChange={e => set('invoice', 'format', e.target.value)} /></F></div>
                <F label={tr('Digits in the running number')}><input className={INPUT} type="number" min="1" max="8" value={iv.digits ?? 4} onChange={e => set('invoice', 'digits', Math.max(1, Math.min(8, Math.round(Number(e.target.value)))))} /></F>
              </div>
              <p className={`text-xs ${bad ? 'text-red-600' : 'text-slate-600'}`}>{tr('Looks like:')} <b className="font-mono">{sample}</b>{bad ? ` — ${bad}` : ''}</p>
              <div className="flex flex-wrap items-end gap-2 bg-slate-50 rounded-lg p-3">
                <F label={tr('Next invoice number for {fy}', { fy: String(fy) })} hint={nextShown ? tr('The next invoice will be {nextShown}', { nextShown: String(nextShown) }) : tr('Your last invoice number + 1 (save the format first)')}>
                  <input className={`${INPUT} w-40`} type="number" min="1" value={nextNo} onChange={e => setNextNo(e.target.value)} placeholder="e.g. 58" /></F>
                <button disabled={!nextNo || !!bad} onClick={async () => {
                  const { data, error } = await supabase.rpc('set_invoice_next_number', { p_next: Number(nextNo), p_fy: fy })
                  if (error) setMsg({ t: error.message, ok: false }); else { setNextShown(data as string); setMsg({ t: `The next invoice will be ${data}`, ok: true }) }
                  setTimeout(() => setMsg(null), 4500)
                }} className="mb-5 px-3 py-2 bg-slate-800 text-white text-sm font-semibold rounded-lg disabled:opacity-40">{tr('Set next number')}</button>
              </div>
            </>
          })()}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <F label={tr('HSN for the system (goods)')} hint={tr('Check with your CA')}><input className={INPUT} value={iv.hsn_goods ?? '8541'} onChange={e => set('invoice', 'hsn_goods', e.target.value.trim())} /></F>
            <F label={tr('SAC for installation (services)')} hint={tr('Check with your CA')}><input className={INPUT} value={iv.sac_service ?? '9954'} onChange={e => set('invoice', 'sac_service', e.target.value.trim())} /></F>
            <F label={tr('Goods share of the total (%)')}><input className={INPUT} type="number" min="0" max="100" value={iv.goods_share_pct ?? 70} onChange={e => set('invoice', 'goods_share_pct', Number(e.target.value))} /></F>
            <F label={tr('GST on goods (%)')}><input className={INPUT} type="number" min="0" max="28" step="0.5" value={iv.goods_gst_pct ?? 5} onChange={e => set('invoice', 'goods_gst_pct', Number(e.target.value))} /></F>
            <F label={tr('GST on services (%)')}><input className={INPUT} type="number" min="0" max="28" step="0.5" value={iv.service_gst_pct ?? 18} onChange={e => set('invoice', 'service_gst_pct', Number(e.target.value))} /></F>
          </div>
          <F label={tr('Terms & Conditions printed on the invoice')}><input className={INPUT} maxLength={400} value={iv.terms ?? ''} onChange={e => set('invoice', 'terms', e.target.value)} /></F>
          <F label={tr('Declaration printed on the invoice')}><input className={INPUT} maxLength={300} value={iv.declaration ?? ''} onChange={e => set('invoice', 'declaration', e.target.value)} /></F>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <F label={tr('Usual mode of payment')} hint={tr('Filled in on new invoices; change it on each invoice if needed')}><input className={INPUT} maxLength={40} value={iv.payment_mode ?? 'NEFT/RTGS'} onChange={e => set('invoice', 'payment_mode', e.target.value)} /></F>
            <F label={tr('Round off item invoices')} hint={tr('Rounds the grand total to the nearest rupee on the invoice maker')}>
              <label className="flex items-center gap-2 text-sm text-slate-700 h-10"><input type="checkbox" checked={iv.round_off !== false} onChange={e => set('invoice', 'round_off', e.target.checked)} /> {tr('Round to the nearest ₹1')}</label>
            </F>
          </div>
          <p className="text-[11px] text-slate-400">{tr('Changing the share or rates affects only invoices raised afterwards; issued invoices keep their figures. Your GSTIN, address and bank details come from Company details below.')}</p>
          <SaveBtn k="invoice" />
        </div>

        <div className={CARD}>
          <h2 className="font-semibold text-slate-900">{tr('Company details')}</h2>
          <p className="text-xs text-slate-500">{tr('Printed on service invoices and commissioning reports, and put into payment reminders.')}</p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {([['name', 'Company name'], ['phone', 'Phone (e.g. +91-9943256109 / +91-413-2916109)'], ['email', 'Email'], ['website', 'Website'], ['state', 'State (for GST)'],
               ['gstin', 'GSTIN'], ['sac', 'SAC code for service invoices (check with your CA)'], ['upi_id', 'UPI ID for payments'],
               ['bank_holder', 'Bank: A/c holder name'], ['bank_name', 'Bank name'], ['bank_account', 'Bank: A/c no.'], ['bank_ifsc', 'Bank: IFSC & branch (e.g. ABCD0001234 | Main Branch)']] as [string, string][]).map(([k, l]) => (
              <F key={k} label={tr(l)}><input className={INPUT} value={c[k] ?? ''} onChange={e => set('company', k, e.target.value)} /></F>))}
            <div className="sm:col-span-2"><F label={tr('Address (printed as you type it: one line per row)')}>
              <textarea rows={3} className={INPUT} value={c.address ?? ''} onChange={e => set('company', 'address', e.target.value)} /></F></div>
          </div>
          {c.bank && !c.bank_account && <p className="text-[11px] text-amber-700">{tr('Old bank line: “')}{c.bank}{tr('”. Split it into the four bank boxes above so it prints in the invoice\'s bank table.')}</p>}
          <SaveBtn k="company" />
        </div>
      </div>
    </div>
  )
}
