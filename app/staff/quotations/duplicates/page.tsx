'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'
import Header from '@/components/staff/Header'
import { AlertTriangle, CheckCircle, GitMerge, Loader2, Search, Trash2, X } from 'lucide-react'
import { STATUS_LABELS, STATUS_COLORS, inr } from '@/lib/workflow'
import { useI18n } from '@/lib/i18n'

// Duplicate enquiries / quotations (supabase/quotation_merge_v1.sql):
// groups with the same mobile or EB number → keep one, merge the others into it, delete, or "not duplicates".
// ?merge=<id> opens "merge this one into another" for any quotation (e.g. a mistyped mobile).

interface Q {
  id: string; quotation_number: string; customer_name: string; mobile: string | null; email: string | null; city: string | null
  status: string; source: string | null; created_at: string; updated_at: string; job_number: string | null
  admin_total_cost: number | null; total_cost_before_subsidy: number | null; admin_capacity_kw: number | null; recommended_capacity_kw: number | null
  follow_up_count: number | null; lead_temperature: string | null; eb_consumer_number: string | null
  assigned_sales: { full_name: string } | null; follow_up_manager: { full_name: string } | null
}
interface Group { key: string; type: string; value: string; ids: string[]; reasons: string[] }

const COLS = `id, quotation_number, customer_name, mobile, email, city, status, source, created_at, updated_at, job_number,
  admin_total_cost, total_cost_before_subsidy, admin_capacity_kw, recommended_capacity_kw, follow_up_count, lead_temperature, eb_consumer_number,
  assigned_sales:assigned_sales_id ( full_name ), follow_up_manager:follow_up_manager_id ( full_name )`
const SOURCE: Record<string, string> = { website: 'Website', phone: 'Phone', walk_in: 'Walk-in', referral: 'Referral', social_media: 'WhatsApp', other: 'Other', justdial: 'Justdial' }
// How far along a quotation is: the one furthest along is suggested to keep
const STAGE = ['cancelled', 'rejected', 'new', 'sales_review', 'site_details_pending', 'site_visit_scheduled', 'site_visit_done', 'technical_review',
  'drafted', 'more_info_requested', 'owner_approval_pending', 'approved', 'sent_to_customer', 'customer_accepted', 'advance_pending', 'project_created']
const rank = (q: Q) => (q.job_number ? 100 : 0) + STAGE.indexOf(q.status)
const fmt = (d: string) => new Date(d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })
const suggestKeep = (qs: Q[]) => [...qs].sort((a, b) => rank(b) - rank(a) || (b.follow_up_count ?? 0) - (a.follow_up_count ?? 0)
  || a.created_at.localeCompare(b.created_at))[0]?.id
const NEEDS_SQL = /quotation_duplicates|merge_quotations|quotation_dup_dismiss|schema cache|does not exist/i

export default function DuplicatesPage() {
  const { t: tr } = useI18n()
  const supabase = useMemo(() => createClient(), [])
  const router = useRouter()
  const [allowed, setAllowed] = useState<boolean | null>(null)
  const [groups, setGroups] = useState<Group[]>([])
  const [byId, setById] = useState<Record<string, Q>>({})
  const [keep, setKeep] = useState<Record<string, string>>({})
  const [skip, setSkip] = useState<Record<string, boolean>>({})   // entries left out of a merge
  const [busy, setBusy] = useState('')
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null)
  const [needsSql, setNeedsSql] = useState(false)
  const [loading, setLoading] = useState(true)
  // Manual merge (?merge=<id>)
  const [mergeId, setMergeId] = useState<string | null>(null)
  const [mergeQ, setMergeQ] = useState<Q | null>(null)
  const [term, setTerm] = useState('')
  const [found, setFound] = useState<Q[]>([])

  const load = useCallback(async () => {
    setLoading(true)
    const { data, error } = await supabase.rpc('quotation_duplicates')
    if (error) {
      if (NEEDS_SQL.test(error.message)) setNeedsSql(true)
      else setMsg({ text: error.message, ok: false })
      setGroups([]); setLoading(false); return
    }
    // The same people can match on both mobile and EB number: show them once
    const seen = new Map<string, Group>()
    for (const g of (data ?? []) as { match_type: string; match_value: string; match_key: string; ids: string[] }[]) {
      const sig = [...g.ids].sort().join(',')
      const reason = g.match_type === 'mobile' ? `same mobile ${g.match_value}` : `same EB number ${g.match_value}`
      const had = seen.get(sig)
      if (had) had.reasons.push(reason)
      else seen.set(sig, { key: g.match_key, type: g.match_type, value: g.match_value, ids: g.ids, reasons: [reason] })
    }
    const gs = Array.from(seen.values())
    const ids = Array.from(new Set(gs.flatMap(g => g.ids)))
    const rows: Record<string, Q> = {}
    for (let i = 0; i < ids.length; i += 100) {
      const { data: qs } = await supabase.from('quotation_requests').select(COLS).in('id', ids.slice(i, i + 100))
      for (const q of (qs ?? []) as unknown as Q[]) rows[q.id] = q
    }
    setById(rows)
    setGroups(gs.filter(g => g.ids.filter(id => rows[id]).length > 1))
    setKeep(k => { const n = { ...k }; for (const g of gs) if (!n[g.key] || !g.ids.includes(n[g.key])) n[g.key] = suggestKeep(g.ids.map(id => rows[id]).filter(Boolean)) ?? g.ids[0]; return n })
    setLoading(false)
  }, [supabase])

  useEffect(() => {
    (async () => {
      const { data: { user } } = await supabase.auth.getUser()
      const { data: me } = await supabase.from('profiles').select('*').eq('id', user?.id ?? '').maybeSingle()
      const ok = !!me && (me.role === 'admin' || !!me.quotation_access)
      setAllowed(ok)
      if (!ok) { setLoading(false); return }
      const m = new URLSearchParams(window.location.search).get('merge')
      if (m) {
        setMergeId(m)
        const { data: q } = await supabase.from('quotation_requests').select(COLS).eq('id', m).maybeSingle()
        if (q) { const qq = q as unknown as Q; setMergeQ(qq); setTerm((qq.mobile ?? '').replace(/\D/g, '').slice(-10) || qq.customer_name) }
      }
      load()
    })()
  }, [supabase, load])

  // Search for the quotation to keep (manual merge)
  useEffect(() => {
    if (!mergeId) return
    const t = term.trim()
    if (t.length < 3) { setFound([]); return }
    const h = setTimeout(async () => {
      const digits = t.replace(/\D/g, '')
      const like = `%${t.replace(/[%,()]/g, ' ')}%`
      const or = [`quotation_number.ilike.${like}`, `job_number.ilike.${like}`, `customer_name.ilike.${like}`]
      if (digits.length >= 6) or.push(`mobile.ilike.%${digits.slice(-8)}%`)
      const { data } = await supabase.from('quotation_requests').select(COLS).or(or.join(',')).neq('id', mergeId).order('updated_at', { ascending: false }).limit(15)
      setFound((data ?? []) as unknown as Q[])
    }, 300)
    return () => clearTimeout(h)
  }, [term, mergeId, supabase])

  const say = (text: string, ok = true) => setMsg({ text, ok })
  const errText = (e: { message: string }) => NEEDS_SQL.test(e.message) ? 'The database update for merging (quotation_merge_v1.sql) has not been run yet.' : e.message

  const mergeInto = async (keepQ: Q, dups: Q[], reason: string) => {
    const done: string[] = []
    for (const d of dups) {
      const { error } = await supabase.rpc('merge_quotations', { p_keep: keepQ.id, p_dup: d.id, p_reason: reason || null })
      if (error) { say(`${done.length ? `Merged ${done.join(', ')}. ` : ''}${d.quotation_number}: ${errText(error)}`, false); return false }
      done.push(d.quotation_number)
    }
    say(tr('Merged {v1} into {v2}. Their comments, follow-ups and history are now on it.', { v1: String(done.join(', ')), v2: String(keepQ.job_number ?? keepQ.quotation_number) }))
    return true
  }

  const mergeGroup = async (g: Group) => {
    const k = byId[keep[g.key]]
    const dups = g.ids.filter(id => id !== k?.id && !skip[g.key + id] && byId[id]).map(id => byId[id])
    if (!k || !dups.length) { say(tr('Tick at least one entry to merge.'), false); return }
    const blocked = dups.find(d => d.job_number || d.status === 'project_created')
    if (blocked) { say(tr('{quotation_number} has a job card. Keep that one instead (choose "Keep this" on it).', { quotation_number: String(blocked.quotation_number) }), false); return }
    const reason = window.prompt(tr('Merge {v1} into {v2} ({customer_name})?\n\nTheir comments, follow-ups, stage history and documents move to {quotation_number}. Its empty details (email, address, bill, roof, site visit…) are filled from them. Prices and stage of {quotation_number2} stay as they are. The merged entries are then removed (a copy is kept in the audit log).\n\nReason (optional):', { v1: String(dups.map(d => d.quotation_number).join(', ')), v2: String(k.job_number ?? k.quotation_number), customer_name: String(k.customer_name), quotation_number: String(k.quotation_number), quotation_number2: String(k.quotation_number) }), 'Duplicate entry')
    if (reason === null) return
    setBusy(g.key)
    if (await mergeInto(k, dups, reason.trim())) await load()
    setBusy('')
  }

  const remove = async (q: Q, g?: Group) => {
    const reason = window.prompt(tr('Delete {quotation_number} for {customer_name}?\n\nThis cannot be undone. Its follow-ups, comments and uploaded files are deleted too. (To keep its history, use Merge instead.)\n\nReason:', { quotation_number: String(q.quotation_number), customer_name: String(q.customer_name) }), 'Duplicate entry')
    if (reason === null) return
    if (!reason.trim()) { say(tr('Please give a short reason for deleting.'), false); return }
    setBusy(g?.key ?? q.id)
    const r = await fetch(`/api/quotations/${q.id}`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reason: reason.trim() }) })
    const data = await r.json().catch(() => ({}))
    if (!r.ok) say(data.error ?? 'Could not delete.', false)
    else { say(tr('{quotation_number} deleted', { quotation_number: String(q.quotation_number) })); await load() }
    setBusy('')
  }

  const dismiss = async (g: Group) => {
    if (!window.confirm(tr('These are different customers ({v1})?\n\nThe group will be hidden. It shows again only if another entry with the same {v2} is added.', { v1: String(g.reasons.join(', ')), v2: String(g.type === 'mobile' ? 'mobile' : 'EB number') }))) return
    setBusy(g.key)
    const { error } = await supabase.rpc('quotation_dup_dismiss', { p_key: g.key })
    if (error) say(errText(error), false)
    else { say(tr('Marked as not duplicates')); setGroups(gs => gs.filter(x => x.key !== g.key)) }
    setBusy('')
  }

  const mergeManual = async (k: Q) => {
    if (!mergeQ) return
    if (mergeQ.job_number || mergeQ.status === 'project_created') { say(tr('{quotation_number} has a job card, so it cannot be merged away. Open {quotation_number2} and merge that one into it instead.', { quotation_number: String(mergeQ.quotation_number), quotation_number2: String(k.quotation_number) }), false); return }
    const reason = window.prompt(tr('Merge {quotation_number} ({customer_name}) into {v3} ({customer_name2})?\n\n{quotation_number2}\'s comments, follow-ups and history move to {quotation_number22}, its empty details are filled in, and {quotation_number222} is then removed (a copy is kept in the audit log).\n\nReason (optional):', { quotation_number: String(mergeQ.quotation_number), customer_name: String(mergeQ.customer_name), v3: String(k.job_number ?? k.quotation_number), customer_name2: String(k.customer_name), quotation_number2: String(mergeQ.quotation_number), quotation_number22: String(k.quotation_number), quotation_number222: String(mergeQ.quotation_number) }), 'Duplicate entry')
    if (reason === null) return
    setBusy('manual')
    if (await mergeInto(k, [mergeQ], reason.trim())) { router.push(`/staff/quotations/${k.id}`); return }
    setBusy('')
  }

  const card = (q: Q, opts: { kept?: boolean; group?: Group; pick?: () => void; action?: React.ReactNode }) => (
    <div key={q.id} className={`rounded-xl border p-3 text-sm ${opts.kept ? 'border-green-500 bg-green-50/40 ring-1 ring-green-500' : 'border-slate-200 bg-white'}`}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <Link href={`/staff/quotations/${q.id}`} target="_blank" className="font-mono text-xs font-semibold text-green-700 hover:underline">{q.job_number ?? q.quotation_number}</Link>
          <p className="font-semibold text-slate-800 truncate">{q.customer_name}</p>
          <p className="text-xs text-slate-500">{q.mobile ?? '—'}{q.city ? ` · ${q.city}` : ''}{q.email ? ` · ${q.email}` : ''}</p>
        </div>
        <span className={`px-2 py-0.5 rounded-full text-[11px] font-semibold whitespace-nowrap ${STATUS_COLORS[q.status] ?? 'bg-slate-100'}`}>{tr(STATUS_LABELS[q.status] ?? q.status)}</span>
      </div>
      <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-0.5 text-xs text-slate-600">
        <dt className="text-slate-400">{tr('Logged')}</dt><dd>{fmt(q.created_at)}{q.source ? ` · ${SOURCE[q.source] ?? q.source}` : ''}</dd>
        <dt className="text-slate-400">{tr('Last change')}</dt><dd>{fmt(q.updated_at)}</dd>
        <dt className="text-slate-400">{tr('Size · price')}</dt><dd>{q.admin_capacity_kw ?? q.recommended_capacity_kw ?? '—'} {tr('kW ·')} {inr(q.admin_total_cost ?? q.total_cost_before_subsidy)}</dd>
        <dt className="text-slate-400">{tr('Follow-ups')}</dt><dd>{q.follow_up_count ?? 0}{q.lead_temperature ? ` · ${q.lead_temperature}` : ''}</dd>
        <dt className="text-slate-400">{tr('People')}</dt><dd className="truncate">{q.assigned_sales?.full_name ?? '—'} · {q.follow_up_manager?.full_name ?? '—'}</dd>
        {q.eb_consumer_number && <><dt className="text-slate-400">{tr('EB no.')}</dt><dd>{q.eb_consumer_number}</dd></>}
      </dl>
      {opts.group && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {opts.kept
            ? <span className="text-xs font-semibold text-green-700 flex items-center gap-1"><CheckCircle size={13} /> {tr('Keeping this one')}</span>
            : <>
                <button onClick={opts.pick} className="text-xs font-semibold px-2.5 py-1 rounded-lg border border-slate-200 hover:bg-slate-50">{tr('Keep this')}</button>
                <label className="text-xs flex items-center gap-1 text-slate-600">
                  <input type="checkbox" checked={!skip[opts.group.key + q.id]} onChange={e => setSkip(s => ({ ...s, [opts.group!.key + q.id]: !e.target.checked }))} /> {tr('merge into kept')}
                </label>
              </>}
          {!q.job_number && q.status !== 'project_created' && (
            <button onClick={() => remove(q, opts.group)} disabled={!!busy} className="ml-auto text-xs text-red-600 flex items-center gap-1 hover:underline disabled:opacity-40"><Trash2 size={12} /> {tr('Delete')}</button>)}
        </div>
      )}
      {opts.action}
    </div>
  )

  return (
    <div className="flex flex-col min-h-screen bg-slate-50">
      <Header title="Duplicate enquiries" subtitle="Same customer entered twice? Keep one and merge the others into it, or delete" />
      <div className="flex-1 p-4 sm:p-6 max-w-6xl mx-auto w-full space-y-4">
        <Link href="/staff/quotations" className="text-sm text-green-700 hover:underline">{tr('← Quotations')}</Link>

        {allowed === false && <p className="bg-white border border-slate-100 rounded-xl p-6 text-sm text-slate-600">{tr('Only the CEO, or staff the CEO gave “Quotations: edit & delete”, can merge or delete quotations.')}</p>}
        {needsSql && <p className="bg-amber-50 border border-amber-200 rounded-xl p-4 text-sm text-amber-800"><AlertTriangle size={15} className="inline mr-1" />{tr('The database update for duplicates (')}<b>{tr('quotation_merge_v1.sql')}</b>{tr(') has not been run yet. Run it in Supabase → SQL Editor, then reload this page.')}</p>}
        {msg && (
          <div role="status" className={`flex items-start gap-2 rounded-xl p-3 text-sm border ${msg.ok ? 'bg-green-50 border-green-100 text-green-800' : 'bg-red-50 border-red-100 text-red-700'}`}>
            <span className="flex-1">{msg.text}</span><button onClick={() => setMsg(null)} aria-label={tr('Close')}><X size={14} /></button>
          </div>)}

        {allowed && mergeId && mergeQ && (
          <section className="bg-white rounded-xl border border-slate-100 shadow-sm p-4 space-y-3">
            <h2 className="font-semibold text-slate-900 flex items-center gap-2"><GitMerge size={16} /> {tr('Merge this one into another quotation')}</h2>
            <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
              <div>
                <p className="text-xs font-semibold text-slate-500 uppercase tracking-wide mb-1">{tr('Will be merged away')}</p>
                {card(mergeQ, {})}
              </div>
              <div>
                <p className="text-xs font-semibold text-slate-500 uppercase tracking-wide mb-1">{tr('Into (the one to keep)')}</p>
                <div className="relative mb-2">
                  <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                  <input value={term} onChange={e => setTerm(e.target.value)} placeholder={tr('Quotation no., job no., name or mobile')} aria-label={tr('Find the quotation to keep')}
                    className="w-full pl-8 pr-3 py-2 border border-slate-200 rounded-lg text-sm" />
                </div>
                <div className="grid gap-2 sm:grid-cols-2 max-h-[420px] overflow-y-auto">
                  {found.length === 0 ? <p className="text-xs text-slate-400 p-2">{tr(term.trim().length < 3 ? 'Type at least 3 letters or digits.' : 'No other quotation found.')}</p>
                    : found.map(k => card(k, { action: (
                      <button onClick={() => mergeManual(k)} disabled={!!busy}
                        className="mt-2 w-full text-xs font-semibold px-3 py-1.5 rounded-lg bg-green-600 text-white hover:bg-green-700 disabled:opacity-50 flex items-center justify-center gap-1">
                        {busy === 'manual' ? <Loader2 size={12} className="animate-spin" /> : <GitMerge size={12} />} {tr('Merge')} {mergeQ.quotation_number} {tr('into this')}</button>) }))}
                </div>
              </div>
            </div>
          </section>
        )}

        {allowed && (
          <section className="space-y-3">
            <div className="flex items-baseline justify-between gap-2">
              <h2 className="font-semibold text-slate-900">{tr('Possible duplicates')} {loading ? '' : `(${groups.length})`}</h2>
              <p className="text-xs text-slate-500">{tr('Found by the same mobile number (any format) or the same EB consumer number.')}</p>
            </div>
            {loading ? <div className="flex justify-center py-12"><Loader2 className="animate-spin text-green-600" /></div>
              : groups.length === 0 ? <p className="bg-white border border-slate-100 rounded-xl p-10 text-center text-sm text-slate-400">{tr(needsSql ? '' : 'No duplicates found. 👍')}</p>
              : groups.map(g => {
                const qs = g.ids.map(id => byId[id]).filter(Boolean)
                const k = byId[keep[g.key]]
                const n = qs.filter(q => q.id !== k?.id && !skip[g.key + q.id]).length
                return (
                  <div key={g.key} className="bg-white rounded-xl border border-slate-100 shadow-sm p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-sm text-slate-700"><b>{qs.length} {tr('entries')}</b> · {g.reasons.join(' · ')}</p>
                      <div className="flex gap-2">
                        <button onClick={() => dismiss(g)} disabled={!!busy} className="text-xs font-semibold px-3 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 disabled:opacity-40">{tr('Not duplicates')}</button>
                        <button onClick={() => mergeGroup(g)} disabled={!!busy || !n} className="text-xs font-semibold px-3 py-1.5 rounded-lg bg-green-600 text-white hover:bg-green-700 disabled:opacity-40 flex items-center gap-1">
                          {busy === g.key ? <Loader2 size={12} className="animate-spin" /> : <GitMerge size={12} />} {tr('Merge')} {n} {tr('into')} {k?.job_number ?? k?.quotation_number}</button>
                      </div>
                    </div>
                    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                      {qs.map(q => card(q, { group: g, kept: q.id === k?.id, pick: () => setKeep(s => ({ ...s, [g.key]: q.id })) }))}
                    </div>
                  </div>
                )
              })}
          </section>
        )}
      </div>
    </div>
  )
}
