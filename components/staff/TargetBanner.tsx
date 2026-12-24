'use client'

// Monthly business target banner at the top of every staff page (supabase/business_target_v1.sql).
// Achievement = projects that got a numbered job card this month. Minimum and stretch (maximum) targets are set
// by the CEO. Everyone sees the progress, the pace needed and this month's job cards, to push for more business.
import { useCallback, useEffect, useState } from 'react'
import { usePathname } from 'next/navigation'
import Link from 'next/link'
import { createClient } from '@/lib/supabase/client'
import { Target, ChevronDown, ChevronUp, Trophy, Flame, Rocket, TrendingUp, Settings2, X } from 'lucide-react'
import { useI18n, type T } from '@/lib/i18n'

interface Job { id: string; job_number: string; customer: string; kw: number | null; type: string | null; at: string; won_by?: string | null }
interface Progress {
  month: string; today: string; days_in_month: number; day_of_month: number
  min: number; max: number; enabled: boolean; message: string
  count: number; kw: number; last_month: number; best_month: number; jobs: Job[]
  accepted: number; hot: number; sent: number
  leaders?: { name: string; won: number }[]   // order_credit_v1.sql
}

const HIDE_ON = ['/staff/login', '/staff/register', '/staff/forgot-password', '/staff/reset-password']
const monthName = (m: string, loc: string) => new Date(m + 'T00:00:00Z').toLocaleDateString(loc, { timeZone: 'UTC', month: 'long' })
const ago = (iso: string, t: T) => {
  const ms = Date.now() - new Date(iso.replace(' ', 'T') + (/[zZ+]/.test(iso.slice(10)) ? '' : '+05:30')).getTime()
  const h = Math.floor(ms / 3600000)
  return h < 1 ? t('just now') : h < 24 ? t('{n}h ago', { n: h }) : t('{n}d ago', { n: Math.floor(h / 24) })
}
const dayLabel = (iso: string, loc: string) => new Date(iso.slice(0, 10) + 'T00:00:00Z').toLocaleDateString(loc, { timeZone: 'UTC', day: '2-digit', month: 'short' })
const kwText = (n: number) => `${Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 })} kW`

type Stage = 'start' | 'behind' | 'onpace' | 'min' | 'max'
function stageOf(p: Progress): Stage {
  if (p.count >= p.max) return 'max'
  if (p.count >= p.min) return 'min'
  if (p.count === 0) return 'start'
  const expected = p.min * p.day_of_month / p.days_in_month
  return p.count >= Math.floor(expected) ? 'onpace' : 'behind'
}
const THEME: Record<Stage, string> = {
  start:  'from-sky-700 via-sky-600 to-emerald-600',
  behind: 'from-orange-600 via-amber-600 to-yellow-500',
  onpace: 'from-emerald-700 via-green-600 to-lime-500',
  min:    'from-green-700 via-emerald-600 to-teal-500',
  max:    'from-violet-700 via-fuchsia-600 to-amber-500',
}

function headline(p: Progress, s: Stage, t: T) {
  const daysLeft = Math.max(p.days_in_month - p.day_of_month, 0)
  const need = Math.max(p.min - p.count, 0)
  const weeks = Math.max(daysLeft / 7, 1)
  const perWeek = Math.ceil(need / weeks)
  switch (s) {
    case 'start':  return t("Fresh month, fresh start! Every quotation we send today can become a job card this month. Let's open the scoreboard! 🚀")
    case 'behind': return t("{need} more job card(s) to hit the minimum of {min}, in {days} day(s). That's about {week} a week. Call every hot lead today! 🔥", { need, min: p.min, days: daysLeft, week: perWeek })
    case 'onpace': return t("Great pace, team! {need} more to reach {min}, then let's go for {max}. Keep the follow-ups going! 💪", { need, min: p.min, max: p.max })
    case 'min':    return t("🎉 Minimum target achieved! Now let's push for the maximum of {max}. Only {left} to go!", { max: p.max, left: p.max - p.count })
    case 'max':    return t("🏆 Outstanding! We hit the maximum target of {max}. Every extra job card now is a bonus. Let's set a new record!", { max: p.max })
  }
}

export default function TargetBanner() {
  const pathname = usePathname()
  const supabase = createClient()
  const { t, loc } = useI18n()
  const [p, setP] = useState<Progress | null>(null)
  const [open, setOpen] = useState(false)
  const [isCeo, setIsCeo] = useState(false)
  const [edit, setEdit] = useState(false)
  const [form, setForm] = useState({ min: '30', max: '50', message: '', enabled: true })
  const [err, setErr] = useState('')
  const hidden = HIDE_ON.some(h => pathname?.startsWith(h))

  const load = useCallback(async () => {
    const { data, error } = await supabase.rpc('business_target')
    if (error || !data) { setP(null); return }
    setP(data as Progress)
  }, [])

  useEffect(() => {
    if (hidden) return
    supabase.auth.getUser().then(async ({ data: { user } }) => {
      if (!user) return
      const { data } = await supabase.from('profiles').select('role,super_admin').eq('id', user.id).single()
      const me = data as { role: string; super_admin?: boolean } | null
      setIsCeo(me?.role === 'admin' && !me?.super_admin)
      load()
    })
    setOpen(sessionStorage.getItem('gss-target-open') === '1')
    const t = setInterval(load, 5 * 60000)
    const onFocus = () => load()
    window.addEventListener('focus', onFocus)
    return () => { clearInterval(t); window.removeEventListener('focus', onFocus) }
  }, [hidden, load])

  if (hidden || !p || (!p.enabled && !isCeo)) return null

  const s = stageOf(p)
  const toggle = () => { const v = !open; setOpen(v); sessionStorage.setItem('gss-target-open', v ? '1' : '0') }
  const scale = Math.max(p.max, p.count, 1)
  const pct = Math.min(p.count / scale * 100, 100)
  const minPct = p.min / scale * 100
  const pacePct = Math.min(p.min * p.day_of_month / p.days_in_month / scale * 100, 100)
  const record = p.best_month > 0 && p.count > p.best_month
  const latest = p.jobs[0]
  const Icon = s === 'max' ? Trophy : s === 'min' ? TrendingUp : s === 'behind' ? Flame : s === 'start' ? Rocket : Target

  const save = async () => {
    setErr('')
    const { error } = await supabase.rpc('set_business_target', { p_min: Number(form.min), p_max: Number(form.max), p_message: form.message, p_enabled: form.enabled })
    if (error) { setErr(error.message); return }
    setEdit(false); load()
  }

  return (
    <div className={`bg-gradient-to-r ${THEME[s]} text-white shadow-md ${!p.enabled ? 'opacity-60' : ''}`}>
      <div className="pl-16 lg:pl-6 pr-4 lg:pr-6 py-3">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          {/* score */}
          <div className="flex items-center gap-3 shrink-0">
            <div className="w-11 h-11 rounded-full bg-white/20 flex items-center justify-center ring-2 ring-white/40"><Icon size={22} /></div>
            <div className="leading-tight">
              <p className="text-[11px] uppercase tracking-wider text-white/85 font-semibold">{t('{month} target · {min}–{max} projects', { month: monthName(p.month, loc), min: p.min, max: p.max })}</p>
              <p className="text-2xl font-extrabold">
                {p.count}<span className="text-base font-semibold text-white/80"> / {p.count >= p.min ? p.max : p.min} {t('job cards')}</span>
                {record && <span className="ml-2 text-xs align-middle bg-white/25 rounded-full px-2 py-0.5">🏅 {t('New record')}</span>}
              </p>
            </div>
          </div>

          {/* progress bar */}
          <div className="flex-1 min-w-[220px]">
            <div className="relative h-3.5 rounded-full bg-white/25 overflow-hidden">
              <div className="absolute inset-y-0 left-0 rounded-full bg-white transition-all duration-700" style={{ width: `${pct}%` }} />
              {p.count < p.min && <div title={t('Where we should be today')} className="absolute inset-y-0 w-0.5 bg-slate-900/50" style={{ left: `${pacePct}%` }} />}
            </div>
            <div className="relative h-4 text-[10px] text-white/90 font-semibold">
              <span className="absolute left-0">0</span>
              <span className="absolute -translate-x-1/2" style={{ left: `${minPct}%` }}>▲ {t('Min')} {p.min}</span>
              <span className="absolute right-0">{t('Max')} {p.max} 🏆</span>
            </div>
          </div>

          <button onClick={toggle} className="flex items-center gap-1 text-xs font-semibold bg-white/20 hover:bg-white/30 rounded-lg px-3 py-1.5 shrink-0">
            {open ? <>{t('Hide')} <ChevronUp size={14} /></> : <>{t("This month's wins")} <ChevronDown size={14} /></>}
          </button>
        </div>

        <p className="mt-1 text-sm font-medium">{headline(p, s, t)}</p>
        {p.message && <p className="mt-0.5 text-sm font-semibold text-white">📣 {p.message}</p>}
        {latest && !open && (
          <p className="mt-0.5 text-xs text-white/85">{t('Latest win:')} <b>{latest.job_number}</b> · {latest.customer}{latest.kw ? ` · ${kwText(latest.kw)}` : ''}{latest.won_by ? <> · {t('won by')} <b>{latest.won_by}</b></> : ''} · {ago(latest.at, t)} 👏</p>
        )}
        {!p.enabled && <p className="text-xs mt-1">{t('Banner is switched off for staff (only you see it).')}</p>}

        {open && (
          <div className="mt-3 bg-white text-slate-800 rounded-xl p-4 shadow-inner">
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 mb-4">
              {[
                ['This month', `${p.count}`, 'bg-green-50 text-green-800'],
                ['Capacity won', kwText(p.kw), 'bg-emerald-50 text-emerald-800'],
                ['Last month', `${p.last_month}`, 'bg-slate-50 text-slate-700'],
                ['Best month', `${Math.max(p.best_month, p.count)}`, 'bg-violet-50 text-violet-800'],
                ['Accepted, no job card yet', `${p.accepted}`, 'bg-amber-50 text-amber-800'],
                ['Hot leads open', `${p.hot}`, 'bg-orange-50 text-orange-800'],
              ].map(([l, v, c]) => (
                <div key={l} className={`rounded-lg px-3 py-2 ${c}`}>
                  <p className="text-[11px] font-medium opacity-80">{t(l)}</p>
                  <p className="text-lg font-bold">{v}</p>
                </div>
              ))}
            </div>
            {(p.accepted > 0 || p.hot > 0 || p.sent > 0) && p.count < p.max && (
              <p className="text-xs text-slate-600 mb-3">
                🔑 {t('The next job cards are already in the pipeline: {a} accepted quotation(s) waiting for a job card, {h} hot lead(s) and {s} quotation(s) with customers.', { a: p.accepted, h: p.hot, s: p.sent })} <Link href="/staff/quotations" className="text-green-700 font-semibold hover:underline">{t('Follow them up')} →</Link>
              </p>
            )}
            {!!p.leaders?.length && (
              <div className="flex flex-wrap items-center gap-2 mb-3">
                <span className="text-xs font-semibold text-slate-500 uppercase tracking-wide">🏆 {t('Top closers this month')}</span>
                {p.leaders.map((l, i) => (
                  <span key={l.name} className={`text-xs rounded-full px-2.5 py-1 font-semibold ${i === 0 ? 'bg-amber-100 text-amber-900' : 'bg-slate-100 text-slate-700'}`}>{['🥇', '🥈', '🥉'][i] ?? '⭐'} {l.name} · {l.won}</span>
                ))}
              </div>
            )}
            <p className="text-xs font-semibold text-slate-500 uppercase tracking-wide mb-1.5">🏁 {t('{month} achievements: projects that got a job card', { month: monthName(p.month, loc) })}</p>
            {p.jobs.length === 0 ? (
              <p className="text-sm text-slate-500">{t('No job cards yet this month. Be the first to bring one in! 🚀')}</p>
            ) : (
              <div className="max-h-64 overflow-y-auto divide-y divide-slate-100 border border-slate-100 rounded-lg">
                {p.jobs.map((j, i) => (
                  <div key={j.id} className="flex items-center gap-3 px-3 py-2 text-sm">
                    <span className="w-7 h-7 shrink-0 rounded-full bg-green-100 text-green-800 text-xs font-bold flex items-center justify-center">{p.jobs.length - i}</span>
                    <span className="font-semibold text-slate-900 whitespace-nowrap">{j.job_number}</span>
                    <span className="flex-1 truncate text-slate-700">{j.customer}</span>
                    {j.won_by && <span className="text-xs bg-amber-50 text-amber-900 rounded px-1.5 py-0.5 whitespace-nowrap" title={t('Won by')}>🏆 {j.won_by}</span>}
                    {j.kw ? <span className="text-xs bg-emerald-50 text-emerald-800 rounded px-1.5 py-0.5 whitespace-nowrap">{kwText(j.kw)}</span> : null}
                    {j.type && <span className="hidden sm:inline text-xs text-slate-500 capitalize">{j.type.replace('_', ' ')}</span>}
                    <span className="text-xs text-slate-400 whitespace-nowrap">{dayLabel(j.at, loc)}</span>
                  </div>
                ))}
              </div>
            )}

            {isCeo && !edit && (
              <button onClick={() => { setForm({ min: String(p.min), max: String(p.max), message: p.message, enabled: p.enabled }); setEdit(true) }}
                className="mt-3 flex items-center gap-1 text-xs border border-slate-200 rounded-lg px-3 py-1.5 hover:bg-slate-50"><Settings2 size={13} /> {t('Set targets & message (CEO)')}</button>
            )}
            {isCeo && edit && (
              <div className="mt-3 border border-slate-200 rounded-lg p-3 space-y-2">
                <div className="flex items-center justify-between"><p className="text-sm font-semibold">{t('Monthly target')}</p><button onClick={() => setEdit(false)} aria-label={t('Close')}><X size={16} /></button></div>
                <div className="flex flex-wrap gap-3">
                  <label className="text-xs text-slate-600">{t('Minimum projects')}<input type="number" min={1} value={form.min} onChange={e => setForm({ ...form, min: e.target.value })} className="block mt-1 w-28 border border-slate-200 rounded px-2 py-1 text-sm" /></label>
                  <label className="text-xs text-slate-600">{t('Maximum (stretch)')}<input type="number" min={1} value={form.max} onChange={e => setForm({ ...form, max: e.target.value })} className="block mt-1 w-28 border border-slate-200 rounded px-2 py-1 text-sm" /></label>
                  <label className="text-xs text-slate-600 flex items-end gap-1.5 pb-1"><input type="checkbox" checked={form.enabled} onChange={e => setForm({ ...form, enabled: e.target.checked })} /> {t('Show the banner to all staff')}</label>
                </div>
                <label className="block text-xs text-slate-600">{t('Message of the month (optional, everyone sees it)')}
                  <input maxLength={200} value={form.message} onChange={e => setForm({ ...form, message: e.target.value })} placeholder={t("e.g. Every site visit is a future job card. Let's close 30+ this month!")} className="block mt-1 w-full border border-slate-200 rounded px-2 py-1 text-sm" />
                </label>
                {err && <p className="text-xs text-red-600">{t(err)}</p>}
                <button onClick={save} className="text-xs bg-green-600 hover:bg-green-700 text-white rounded-lg px-4 py-1.5">{t('Save')}</button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
