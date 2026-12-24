'use client'

// Key roles: duties and the daily / weekly / monthly checklist with proof (supabase/role_work_v1.sql).
// Tabs: My checklist · To review · Tracker (day / month, every person) · Setup (CEO: who follows which role, items).
import { useCallback, useEffect, useMemo, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import Header from '@/components/staff/Header'
import { ClipboardCheck, ListChecks, Users, Settings2, CheckCircle2, XCircle, MinusCircle, ChevronDown, ChevronRight,
  ChevronLeft, AlertTriangle, RotateCcw, Lock, Plus, Save } from 'lucide-react'
import { ROLE_LABEL, ROLES, REVIEWER_LABEL, WEEKDAYS, type WorkRole } from '@/lib/role-work'
import { istToday, addDays } from '@/lib/dpr'
import { useAutoRefresh } from '@/lib/auto-refresh'
import { useI18n } from '@/lib/i18n'

type Status = 'done' | 'na' | 'not_done'
interface Entry { id: string; status: Status; proof: string | null; note: string | null; done_on: string; late: boolean; submitted_at: string; review_status: 'ok' | 'redo' | null; review_note: string | null }
interface Check { id: string; title: string; proof: string | null; reviewer: string; frequency: 'daily' | 'weekly' | 'monthly'; due_day: number | null; period: string; due_date: string; entry: Entry | null }
interface Mine { work_role: WorkRole | null; date: string; today: string; duties: { id: string; title: string }[]; checks: Check[] }
interface QItem { id: string; name: string; designation: string | null; title: string; proof_hint: string | null; reviewer: string; frequency: string; done_on: string; status: Status; proof: string | null; note: string | null; late: boolean; submitted_at: string }
interface TItem { item_id: string; title: string; proof_hint: string | null; reviewer: string; frequency: string; due_date: string; entry: Entry | null }
interface TPerson { employee_id: string; name: string; designation: string | null; work_role: WorkRole; on_leave: boolean; sunday: boolean; before_start: boolean; items: TItem[] }
interface MDay { day: string; state: 'future' | 'before' | 'off' | 'leave' | 'work'; done: number; not_done: number; ok: number }
interface MPerson { employee_id: string; name: string; designation: string | null; work_role: WorkRole; daily_items: number; days: MDay[]; periodic: { title: string; frequency: string; period: string; due_date: string; status: Status | null; proof: string | null; review_status: string | null }[] }
interface Me { id: string; role: string; designation?: string | null; super_admin?: boolean }

const fmt = (d: string, o: Intl.DateTimeFormatOptions) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-IN', { timeZone: 'UTC', ...o })
const dayLabel = (d: string) => fmt(d, { weekday: 'short', day: '2-digit', month: 'short' })
const clock = (t: string) => new Date(t).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' })
const past8pm = (d: string) => Date.now() > new Date(d + 'T20:00:00+05:30').getTime()
const needsDb = (m: string) => /role_|work_role|schema cache|does not exist/i.test(m) ? 'The database needs the role checklist update first (supabase/role_work_v1.sql).' : m
const FREQ: Record<string, string> = { daily: 'Daily', weekly: 'This week', monthly: 'This month' }
const dueText = (c: { frequency: string; due_date: string }) => c.frequency === 'daily' ? '' : `due ${fmt(c.due_date, { weekday: c.frequency === 'weekly' ? 'short' : undefined, day: '2-digit', month: 'short' })}`

function StatusPill({ e }: { e: Entry | null }) {
  const { t } = useI18n()
  if (!e) return <span className="text-[11px] px-2 py-0.5 rounded-full bg-slate-100 text-slate-500">{t('Not filled')}</span>
  const m = { done: ['Done', 'bg-green-100 text-green-700'], na: ['N/A', 'bg-slate-100 text-slate-600'], not_done: ['Not done', 'bg-red-100 text-red-700'] }[e.status]
  return (
    <span className="flex gap-1 flex-wrap">
      <span className={`text-[11px] px-2 py-0.5 rounded-full ${m[1]}`}>{m[0]}</span>
      {e.late && <span className="text-[11px] px-2 py-0.5 rounded-full bg-amber-100 text-amber-800">{t('late')}</span>}
      {e.review_status === 'ok' && <span className="text-[11px] px-2 py-0.5 rounded-full bg-blue-100 text-blue-700">{t('Reviewed OK')}</span>}
      {e.review_status === 'redo' && <span className="text-[11px] px-2 py-0.5 rounded-full bg-red-100 text-red-700">{t('Sent back')}</span>}
    </span>
  )
}

export default function RoleWorkPage() {
  const { t: tr } = useI18n()
  const supabase = createClient()
  const [me, setMe] = useState<Me | null>(null)
  const [mine, setMine] = useState<Mine | null>(null)
  const [canTrack, setCanTrack] = useState(false)
  const [queueCount, setQueueCount] = useState(0)
  const [tab, setTab] = useState<'mine' | 'review' | 'track' | 'setup'>('mine')
  const [loading, setLoading] = useState(true)
  const [toast, setToast] = useState('')
  const [dbErr, setDbErr] = useState('')
  const flash = (m: string) => { setToast(m); setTimeout(() => setToast(''), 4500) }

  useEffect(() => {
    supabase.auth.getUser().then(async ({ data: { user } }) => {
      if (!user) return
      const { data } = await supabase.from('profiles').select('id,role,designation,super_admin').eq('id', user.id).single()
      setMe(data as Me)
      const [{ data: m, error }, { data: q }, { error: tErr }] = await Promise.all([
        supabase.rpc('my_role_work'), supabase.rpc('role_review_queue'), supabase.rpc('role_tracker', { p_date: istToday() }),
      ])
      if (error) { setDbErr(needsDb(error.message)); setLoading(false); return }
      const mm = m as Mine
      setMine(mm); setQueueCount(((q as unknown[]) ?? []).length); setCanTrack(!tErr)
      setTab(mm.work_role ? 'mine' : !tErr ? 'track' : 'review')
      const t = new URLSearchParams(window.location.search).get('tab')
      if (t === 'review' || t === 'track' || t === 'setup') setTab(t)
      setLoading(false)
    })
  }, [])

  if (loading) return <div className="flex items-center justify-center min-h-screen"><div className="w-8 h-8 border-2 border-green-500 border-t-transparent rounded-full animate-spin" /></div>
  const isCeo = me?.role === 'admin'

  return (
    <div className="flex flex-col min-h-screen bg-slate-50">
      <Header title="Role Checklist" subtitle="Duties and daily checks for each key role, with proof and review" />
      <div className="flex-1 p-4 sm:p-6 max-w-5xl mx-auto w-full space-y-4">
        {dbErr && <div className="bg-amber-50 border border-amber-200 text-amber-800 text-sm rounded-xl p-4">{dbErr}</div>}
        {!dbErr && (
          <div className="flex gap-2 flex-wrap">
            {mine?.work_role && <Tab on={tab === 'mine'} onClick={() => setTab('mine')} icon={ClipboardCheck} label={tr('My checklist')} />}
            {(queueCount > 0 || canTrack) && <Tab on={tab === 'review'} onClick={() => setTab('review')} icon={ListChecks} label={tr('To review{v1}', { v1: String(queueCount ? ` (${queueCount})` : '') })} />}
            {canTrack && <Tab on={tab === 'track'} onClick={() => setTab('track')} icon={Users} label={tr('Tracker')} />}
            {isCeo && <Tab on={tab === 'setup'} onClick={() => setTab('setup')} icon={Settings2} label={tr('Roles & items')} />}
          </div>
        )}
        {!dbErr && !mine?.work_role && !canTrack && queueCount === 0 && (
          <div className="bg-white rounded-xl border border-slate-100 p-6 text-sm text-slate-600">{tr('No role checklist is set for you. The CEO assigns them to the Sr / Jr Admin managers, Project manager and Office assistant.')}</div>
        )}
        {tab === 'mine' && mine?.work_role && <MyChecklist flash={flash} />}
        {tab === 'review' && <ReviewQueue flash={flash} onCount={setQueueCount} />}
        {tab === 'track' && canTrack && <Tracker flash={flash} />}
        {tab === 'setup' && isCeo && <Setup flash={flash} />}
      </div>
      {toast && <div className="fixed bottom-5 left-1/2 -translate-x-1/2 bg-slate-900 text-white text-sm px-4 py-2.5 rounded-lg shadow-lg z-50 max-w-[90vw]">{toast}</div>}
    </div>
  )
}

function Tab({ on, onClick, icon: Icon, label }: { on: boolean; onClick: () => void; icon: React.ElementType; label: string }) {
  const { t } = useI18n()
  return <button onClick={onClick} className={`flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-medium border ${on ? 'bg-green-600 text-white border-green-600' : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'}`}><Icon size={15} /> {t(label)}</button>
}

// ── My checklist ──
function MyChecklist({ flash }: { flash: (m: string) => void }) {
  const { t } = useI18n()
  const supabase = createClient()
  const today = istToday()
  const [day, setDay] = useState(today)
  const [data, setData] = useState<Mine | null>(null)
  const [draft, setDraft] = useState<Record<string, { status: Status | ''; proof: string; note: string }>>({})
  const [showDuties, setShowDuties] = useState(false)
  const [saving, setSaving] = useState(false)
  const [err, setErr] = useState('')

  const load = useCallback(async () => {
    const { data: m, error } = await supabase.rpc('my_role_work', { p_date: day })
    if (error) { setErr(needsDb(error.message)); return }
    const mm = m as Mine
    setData(mm)
    const d: typeof draft = {}
    for (const c of mm.checks) d[c.id] = { status: c.entry?.status ?? '', proof: c.entry?.proof ?? '', note: c.entry?.note ?? '' }
    setDraft(d)
  }, [day])
  useEffect(() => { load() }, [load])
  useAutoRefresh(load)

  if (!data) return err ? <p className="text-sm text-red-600">{err}</p> : null
  const groups = (['daily', 'weekly', 'monthly'] as const).map(f => [f, data.checks.filter(c => c.frequency === f)] as const).filter(([, l]) => l.length)
  const daily = data.checks.filter(c => c.frequency === 'daily')
  const filled = daily.filter(c => draft[c.id]?.status).length
  const changed = data.checks.filter(c => {
    const d = draft[c.id]; const e = c.entry
    return d && d.status && (!e || e.status !== d.status || (e.proof ?? '') !== d.proof.trim() || (e.note ?? '') !== d.note.trim())
  })
  const set = (id: string, patch: Partial<{ status: Status | ''; proof: string; note: string }>) => setDraft(s => ({ ...s, [id]: { ...s[id], ...patch } }))

  const save = async () => {
    setErr(''); setSaving(true)
    const items = changed.map(c => ({ item_id: c.id, status: draft[c.id].status, proof: draft[c.id].proof, note: draft[c.id].note }))
    const { data: n, error } = await supabase.rpc('save_role_checks', { p_date: day, p_items: items })
    setSaving(false)
    if (error) { setErr(needsDb(error.message)); return }
    flash(t('✅ Saved {n} item{v2}', { n: String(n), v2: String(n === 1 ? '' : 's') })); load()
  }

  return (
    <div className="space-y-4">
      <div className="bg-white rounded-xl border border-slate-100 p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-xs text-slate-500">{t('My role')}</p>
          <p className="font-semibold text-slate-900">{t(ROLE_LABEL[data.work_role!])}</p>
          <button onClick={() => setShowDuties(v => !v)} className="text-xs text-green-700 hover:underline flex items-center gap-1 mt-0.5">
            {showDuties ? <ChevronDown size={13} /> : <ChevronRight size={13} />} {t('My duties (')}{data.duties.length})
          </button>
        </div>
        <div className="flex items-center gap-2">
          <button onClick={() => setDay(today)} className={`px-3 py-1.5 rounded-lg text-sm border ${day === today ? 'bg-slate-900 text-white border-slate-900' : 'bg-white border-slate-200'}`}>{t('Today')}</button>
          <button onClick={() => setDay(addDays(today, -1))} className={`px-3 py-1.5 rounded-lg text-sm border ${day !== today ? 'bg-slate-900 text-white border-slate-900' : 'bg-white border-slate-200'}`}>{t('Yesterday')}</button>
        </div>
        <div className="text-right">
          <p className="text-2xl font-bold text-slate-900">{filled}<span className="text-sm text-slate-400"> / {daily.length}</span></p>
          <p className="text-xs text-slate-500">{t('daily checks filled ·')} {dayLabel(day)}</p>
        </div>
      </div>
      {showDuties && (
        <ol className="bg-white rounded-xl border border-slate-100 p-4 list-decimal list-inside space-y-1 text-sm text-slate-700">
          {data.duties.map(d => <li key={d.id}>{t(d.title)}</li>)}
        </ol>
      )}
      {past8pm(day) && filled < daily.length && <p className="text-xs bg-amber-50 text-amber-800 border border-amber-200 rounded-lg px-3 py-2">{t('It is past 8 PM: items filled now are marked late.')}</p>}

      {groups.map(([f, list]) => (
        <div key={f} className="bg-white rounded-xl border border-slate-100 overflow-hidden">
          <p className="px-4 py-2.5 bg-slate-50 text-xs font-semibold text-slate-600 uppercase tracking-wide">{FREQ[f]}{f !== 'daily' && ' · do once, by the due date'}</p>
          <div className="divide-y divide-slate-100">
            {list.map((c, i) => {
              const d = draft[c.id] ?? { status: '', proof: '', note: '' }
              const locked = c.entry?.review_status === 'ok'
              const overdue = c.frequency !== 'daily' && !c.entry && day > c.due_date
              return (
                <div key={c.id} className={`px-4 py-3 ${c.entry?.review_status === 'redo' ? 'bg-red-50/50' : ''}`}>
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="flex-1 min-w-[220px]">
                      <p className="text-sm font-medium text-slate-900">{f === 'daily' ? `${i + 1}. ` : ''}{t(c.title)}</p>
                      <p className="text-xs text-slate-500 mt-0.5">{t('Proof:')} {c.proof ?? '—'} {t('· Reviewed by')} {t(REVIEWER_LABEL[c.reviewer] ?? c.reviewer)}
                        {c.frequency !== 'daily' && <span className={`ml-1 ${overdue ? 'text-red-600 font-semibold' : ''}`}>· {dueText(c)}{t(overdue ? ' (overdue)' : '')}</span>}</p>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {locked ? <span className="text-xs text-blue-700 flex items-center gap-1"><Lock size={12} /> {t('Reviewed OK')}</span> : (
                        ([['done', 'Done', CheckCircle2, 'bg-green-600 border-green-600'], ['na', 'N/A', MinusCircle, 'bg-slate-600 border-slate-600'], ['not_done', 'Not done', XCircle, 'bg-red-600 border-red-600']] as const).map(([s, l, Icon, on]) => (
                          <button key={s} onClick={() => set(c.id, { status: d.status === s ? '' : s })}
                            className={`flex items-center gap-1 text-xs px-2.5 py-1.5 rounded-lg border ${d.status === s ? `${on} text-white` : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'}`}>
                            <Icon size={13} /> {t(l)}
                          </button>
                        ))
                      )}
                    </div>
                  </div>
                  {c.entry?.review_status === 'redo' && c.entry.review_note && <p className="mt-1.5 text-xs text-red-700"><RotateCcw size={11} className="inline mr-1" />{t('Sent back:')} {c.entry.review_note}</p>}
                  {!locked && d.status === 'done' && (
                    <input value={d.proof} onChange={e => set(c.id, { proof: e.target.value })} placeholder={t('Proof: {v1}', { v1: String(c.proof ?? 'reference numbers') })}
                      className="mt-2 w-full border border-slate-200 rounded-lg px-3 py-1.5 text-sm" />
                  )}
                  {!locked && (d.status === 'not_done' || d.status === 'na') && (
                    <input value={d.note} onChange={e => set(c.id, { note: e.target.value })} placeholder={t(d.status === 'not_done' ? 'Why not done, and when it will be done (required)' : 'Note (optional), e.g. no material sent today')}
                      className="mt-2 w-full border border-slate-200 rounded-lg px-3 py-1.5 text-sm" />
                  )}
                  {locked && c.entry && <p className="mt-1 text-xs text-slate-600">{c.entry.status === 'done' ? t('Proof: {proof}', { proof: String(c.entry.proof) }) : c.entry.note}</p>}
                </div>
              )
            })}
          </div>
        </div>
      ))}
      {err && <p className="text-sm text-red-600">{err}</p>}
      <div className="sticky bottom-3 flex justify-end">
        <button onClick={save} disabled={saving || !changed.length} className="flex items-center gap-1.5 bg-green-600 hover:bg-green-700 disabled:opacity-40 text-white text-sm font-medium px-5 py-2.5 rounded-lg shadow-lg">
          <Save size={15} /> {saving ? t('Saving…') : t('Save checklist{v1}', { v1: String(changed.length ? ` (${changed.length})` : '') })}
        </button>
      </div>
    </div>
  )
}

// ── Review queue ──
function ReviewQueue({ flash, onCount }: { flash: (m: string) => void; onCount: (n: number) => void }) {
  const { t } = useI18n()
  const supabase = createClient()
  const [rows, setRows] = useState<QItem[] | null>(null)
  const [notes, setNotes] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const load = useCallback(async () => {
    const { data, error } = await supabase.rpc('role_review_queue')
    if (error) { flash('❌ ' + needsDb(error.message)); return }
    const r = (data ?? []) as QItem[]; setRows(r); onCount(r.length)
  }, [])
  useEffect(() => { load() }, [load])
  useAutoRefresh(load)
  const review = async (ids: string[], status: 'ok' | 'redo') => {
    setBusy(true)
    for (const id of ids) {
      const { error } = await supabase.rpc('review_role_check', { p_id: id, p_status: status, p_note: notes[id] ?? '' })
      if (error) { setBusy(false); flash('❌ ' + error.message); load(); return }
    }
    setBusy(false); flash(status === 'ok' ? t('✅ {length} marked OK', { length: String(ids.length) }) : 'Sent back'); load()
  }
  const groups = useMemo(() => {
    const m = new Map<string, QItem[]>()
    for (const r of rows ?? []) { const k = `${r.name}|${r.done_on}`; if (!m.has(k)) m.set(k, []); m.get(k)!.push(r) }
    return Array.from(m.entries())
  }, [rows])
  if (!rows) return null
  if (!rows.length) return <div className="bg-white rounded-xl border border-slate-100 p-6 text-sm text-slate-500">{t('Nothing waiting for your review. 👍')}</div>
  return (
    <div className="space-y-4">
      {groups.map(([k, list]) => (
        <div key={k} className="bg-white rounded-xl border border-slate-100 overflow-hidden">
          <div className="px-4 py-2.5 bg-slate-50 flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm font-semibold text-slate-800">{list[0].name} <span className="font-normal text-slate-500">· {list[0].designation ?? ''} · {dayLabel(list[0].done_on)}</span></p>
            <button disabled={busy} onClick={() => review(list.filter(r => r.status !== 'not_done').map(r => r.id), 'ok')}
              className="text-xs bg-green-600 hover:bg-green-700 text-white px-3 py-1.5 rounded-lg disabled:opacity-50">{t('OK all done / N/A (')}{list.filter(r => r.status !== 'not_done').length})</button>
          </div>
          <div className="divide-y divide-slate-100">
            {list.map(r => (
              <div key={r.id} className="px-4 py-3 text-sm">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex-1 min-w-[220px]">
                    <p className="font-medium text-slate-900">{t(r.title)}</p>
                    <p className="text-xs text-slate-500">{t('Expected proof:')} {r.proof_hint ?? '—'} · {FREQ[r.frequency]} {t('· sent')} {clock(r.submitted_at)}</p>
                    <div className="mt-1 flex items-center gap-2 flex-wrap"><StatusPill e={{ status: r.status, late: r.late, review_status: null } as Entry} />
                      <span className="text-slate-700">{r.status === 'done' ? t('Proof: {proof}', { proof: String(r.proof) }) : r.note ?? ''}</span></div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <input value={notes[r.id] ?? ''} onChange={e => setNotes(s => ({ ...s, [r.id]: e.target.value }))} placeholder={t('Comment (needed to send back)')} className="border border-slate-200 rounded-lg px-2 py-1 text-xs w-48" />
                    <button disabled={busy} onClick={() => review([r.id], 'ok')} className="text-xs bg-blue-600 hover:bg-blue-700 text-white px-2.5 py-1.5 rounded-lg disabled:opacity-50">{t('OK')}</button>
                    <button disabled={busy} onClick={() => review([r.id], 'redo')} className="text-xs border border-red-200 text-red-700 hover:bg-red-50 px-2.5 py-1.5 rounded-lg disabled:opacity-50">{t('Send back')}</button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  )
}

// ── Tracker: day and month ──
function Tracker({ flash }: { flash: (m: string) => void }) {
  const { t } = useI18n()
  const [view, setView] = useState<'day' | 'month'>('day')
  return (
    <div className="space-y-3">
      <div className="flex gap-1.5">
        <button onClick={() => setView('day')} className={`px-3 py-1.5 rounded-lg text-sm border ${view === 'day' ? 'bg-slate-900 text-white border-slate-900' : 'bg-white border-slate-200'}`}>{t('By day')}</button>
        <button onClick={() => setView('month')} className={`px-3 py-1.5 rounded-lg text-sm border ${view === 'month' ? 'bg-slate-900 text-white border-slate-900' : 'bg-white border-slate-200'}`}>{t('Month')}</button>
      </div>
      {view === 'day' ? <TrackerDay flash={flash} /> : <TrackerMonth />}
    </div>
  )
}

function personStats(p: TPerson, day: string) {
  const daily = p.items.filter(i => i.frequency === 'daily')
  const expected = !p.on_leave && !p.sunday && !p.before_start
  const done = daily.filter(i => i.entry && i.entry.status !== 'not_done').length
  const notDone = daily.filter(i => i.entry?.status === 'not_done').length
  const missing = expected && (day < istToday() || past8pm(day)) ? daily.filter(i => !i.entry).length : 0
  const overdue = p.items.filter(i => i.frequency !== 'daily' && i.due_date < day && (!i.entry || i.entry.status === 'not_done')).length
  const toReview = p.items.filter(i => i.entry && !i.entry.review_status).length
  return { daily: daily.length, done, notDone, missing, overdue, toReview, expected }
}

function TrackerDay({ flash }: { flash: (m: string) => void }) {
  const { t } = useI18n()
  const supabase = createClient()
  const [day, setDay] = useState(istToday())
  const [rows, setRows] = useState<TPerson[] | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const [err, setErr] = useState('')
  const load = useCallback(async () => {
    const { data, error } = await supabase.rpc('role_tracker', { p_date: day })
    if (error) { setErr(needsDb(error.message)); return }
    setRows((data ?? []) as TPerson[])
  }, [day])
  useEffect(() => { load() }, [load])
  useAutoRefresh(load)
  const review = async (id: string, status: 'ok' | 'redo') => {
    const note = status === 'redo' ? prompt(t('What needs to be corrected?')) ?? '' : ''
    if (status === 'redo' && !note.trim()) return
    const { error } = await supabase.rpc('review_role_check', { p_id: id, p_status: status, p_note: note })
    if (error) { flash('❌ ' + error.message); return }
    load()
  }
  const totals = (rows ?? []).reduce((a, p) => { const s = personStats(p, day); return { missing: a.missing + s.missing, notDone: a.notDone + s.notDone, overdue: a.overdue + s.overdue, toReview: a.toReview + s.toReview } }, { missing: 0, notDone: 0, overdue: 0, toReview: 0 })

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <button onClick={() => setDay(addDays(day, -1))} className="p-1.5 rounded hover:bg-slate-200" aria-label={t('Previous day')}><ChevronLeft size={16} /></button>
        <input type="date" value={day} max={istToday()} onChange={e => e.target.value && setDay(e.target.value)} className="border border-slate-200 rounded-lg px-2 py-1 text-sm" />
        <button onClick={() => setDay(addDays(day, 1))} disabled={day >= istToday()} className="p-1.5 rounded hover:bg-slate-200 disabled:opacity-30" aria-label={t('Next day')}><ChevronRight size={16} /></button>
        <span className="text-sm text-slate-600">{dayLabel(day)}</span>
      </div>
      {err && <p className="text-sm text-red-600">{err}</p>}
      {rows && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {[['Missing items', totals.missing, 'bg-red-50 text-red-700'], ['Not done', totals.notDone, 'bg-orange-50 text-orange-700'],
            ['Weekly / monthly overdue', totals.overdue, 'bg-amber-50 text-amber-800'], ['Waiting for review', totals.toReview, 'bg-blue-50 text-blue-700']].map(([l, v, c]) => (
            <div key={l as string} className={`rounded-xl px-4 py-3 ${c}`}><p className="text-xs font-medium opacity-80">{t(String(l))}</p><p className="text-2xl font-bold">{v}</p></div>
          ))}
        </div>
      )}
      {rows?.length === 0 && <p className="text-sm text-slate-500">{t('Nobody has a role checklist yet. Set them in "Roles & items".')}</p>}
      {rows?.map(p => {
        const s = personStats(p, day)
        const pct = s.daily ? Math.round((s.done / s.daily) * 100) : 0
        const isOpen = open === p.employee_id
        return (
          <div key={p.employee_id} className="bg-white rounded-xl border border-slate-100 overflow-hidden">
            <button onClick={() => setOpen(isOpen ? null : p.employee_id)} className="w-full px-4 py-3 flex flex-wrap items-center gap-3 text-left hover:bg-slate-50">
              {isOpen ? <ChevronDown size={16} className="text-slate-400" /> : <ChevronRight size={16} className="text-slate-400" />}
              <div className="flex-1 min-w-[180px]">
                <p className="font-semibold text-slate-900 text-sm">{p.name}</p>
                <p className="text-xs text-slate-500">{t(ROLE_LABEL[p.work_role])}{p.designation ? ` · ${p.designation}` : ''}</p>
              </div>
              {!s.expected ? <span className="text-xs px-2 py-1 rounded-full bg-slate-100 text-slate-600">{t(p.on_leave ? 'On leave' : p.sunday ? 'Sunday' : 'Before start')}</span> : (
                <div className="w-40">
                  <div className="h-2 rounded-full bg-slate-100 overflow-hidden"><div className={`h-full ${pct === 100 ? 'bg-green-500' : pct >= 60 ? 'bg-amber-400' : 'bg-red-400'}`} style={{ width: `${pct}%` }} /></div>
                  <p className="text-[11px] text-slate-500 mt-0.5">{s.done} / {s.daily} {t('daily done')}</p>
                </div>
              )}
              <div className="flex gap-1 flex-wrap">
                {s.missing > 0 && <span className="text-[11px] px-2 py-0.5 rounded-full bg-red-100 text-red-700">{s.missing} {t('missing')}</span>}
                {s.notDone > 0 && <span className="text-[11px] px-2 py-0.5 rounded-full bg-orange-100 text-orange-700">{s.notDone} {t('not done')}</span>}
                {s.overdue > 0 && <span className="text-[11px] px-2 py-0.5 rounded-full bg-amber-100 text-amber-800">{s.overdue} {t('overdue')}</span>}
                {s.toReview > 0 && <span className="text-[11px] px-2 py-0.5 rounded-full bg-blue-100 text-blue-700">{s.toReview} {t('to review')}</span>}
              </div>
            </button>
            {isOpen && (
              <div className="border-t border-slate-100 divide-y divide-slate-100">
                {p.items.map(i => {
                  const overdue = i.frequency !== 'daily' && i.due_date < day && !i.entry
                  return (
                    <div key={i.item_id} className={`px-4 py-2.5 text-sm flex flex-wrap items-start gap-3 ${!i.entry && s.expected && i.frequency === 'daily' && s.missing ? 'bg-red-50/40' : overdue ? 'bg-amber-50/50' : ''}`}>
                      <div className="flex-1 min-w-[220px]">
                        <p className="text-slate-900">{t(i.title)}</p>
                        <p className="text-xs text-slate-500">{FREQ[i.frequency]}{i.frequency !== 'daily' ? ` · ${dueText(i)}` : ''} {t('· Reviewed by')} {t(REVIEWER_LABEL[i.reviewer] ?? i.reviewer)}</p>
                        {i.entry && <p className="text-xs text-slate-700 mt-0.5">{i.entry.status === 'done' ? t('Proof: {proof}', { proof: String(i.entry.proof) }) : i.entry.note ?? ''}{i.entry.review_note ? t(' · Reviewer: {review_note}', { review_note: String(i.entry.review_note) }) : ''}</p>}
                      </div>
                      <div className="flex items-center gap-1.5">
                        {overdue ? <span className="text-[11px] px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 flex items-center gap-1"><AlertTriangle size={11} /> {t('Overdue')}</span> : <StatusPill e={i.entry} />}
                        {i.entry && !i.entry.review_status && (
                          <>
                            <button onClick={() => review(i.entry!.id, 'ok')} className="text-[11px] bg-blue-600 text-white px-2 py-1 rounded">{t('OK')}</button>
                            <button onClick={() => review(i.entry!.id, 'redo')} className="text-[11px] border border-red-200 text-red-700 px-2 py-1 rounded">{t('Send back')}</button>
                          </>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}

function TrackerMonth() {
  const { t } = useI18n()
  const supabase = createClient()
  const [month, setMonth] = useState(istToday().slice(0, 7) + '-01')
  const [rows, setRows] = useState<MPerson[] | null>(null)
  const [err, setErr] = useState('')
  useEffect(() => {
    supabase.rpc('role_tracker_month', { p_month: month }).then(({ data, error }) => {
      if (error) { setErr(needsDb(error.message)); return }
      setRows((data ?? []) as MPerson[])
    })
  }, [month])
  const shift = (n: number) => { const [y, m] = month.split('-').map(Number); setMonth(new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 10)) }
  const cellColor = (d: MDay, total: number) => {
    if (d.state === 'future' || d.state === 'before') return 'bg-white text-slate-300'
    if (d.state === 'off') return 'bg-slate-100 text-slate-400'
    if (d.state === 'leave') return 'bg-amber-100 text-amber-800'
    const pct = total ? d.done / total : 0
    if (d.day === istToday() && !past8pm(d.day) && pct < 1) return 'bg-sky-50 text-sky-700'
    return pct >= 1 ? 'bg-green-500 text-white' : pct >= 0.6 ? 'bg-green-200 text-green-900' : pct > 0 ? 'bg-orange-200 text-orange-900' : 'bg-red-200 text-red-800'
  }
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <button onClick={() => shift(-1)} className="p-1.5 rounded hover:bg-slate-200" aria-label={t('Previous month')}><ChevronLeft size={16} /></button>
        <span className="text-sm font-medium min-w-[8rem] text-center">{fmt(month, { month: 'long', year: 'numeric' })}</span>
        <button onClick={() => shift(1)} disabled={month >= istToday().slice(0, 7) + '-01'} className="p-1.5 rounded hover:bg-slate-200 disabled:opacity-30" aria-label={t('Next month')}><ChevronRight size={16} /></button>
      </div>
      {err && <p className="text-sm text-red-600">{err}</p>}
      <div className="bg-white rounded-xl border border-slate-100 overflow-x-auto">
        <table className="text-xs w-full">
          <thead><tr className="bg-slate-50 text-slate-500">
            <th className="text-left px-3 py-2 sticky left-0 bg-slate-50 min-w-[160px]">{t('Person')}</th>
            {rows?.[0]?.days.map(d => <th key={d.day} className="px-0.5 py-2 font-medium w-7">{Number(d.day.slice(8))}</th>)}
            <th className="px-2 py-2">{t('Score')}</th>
          </tr></thead>
          <tbody>
            {rows?.map(p => {
              const work = p.days.filter(d => d.state === 'work' && (d.day < istToday() || past8pm(d.day)))
              const score = work.length && p.daily_items ? Math.round(work.reduce((a, d) => a + Math.min(d.done / p.daily_items, 1), 0) / work.length * 100) : null
              return (
                <tr key={p.employee_id} className="border-t border-slate-100">
                  <td className="px-3 py-2 sticky left-0 bg-white"><p className="font-semibold text-slate-800">{p.name}</p><p className="text-[10px] text-slate-500">{t(ROLE_LABEL[p.work_role])}</p></td>
                  {p.days.map(d => (
                    <td key={d.day} className="px-0.5 py-1">
                      <div title={`${dayLabel(d.day)}: ${d.state === 'work' ? `${d.done}/${p.daily_items} done, ${d.not_done} not done, ${d.ok} reviewed OK` : d.state}`}
                        className={`w-6 h-6 rounded flex items-center justify-center text-[10px] font-semibold ${cellColor(d, p.daily_items)}`}>
                        {d.state === 'work' && d.day <= istToday() ? d.done : d.state === 'leave' ? 'L' : ''}
                      </div>
                    </td>
                  ))}
                  <td className={`px-2 py-2 text-center font-bold ${score === null ? 'text-slate-300' : score >= 90 ? 'text-green-700' : score >= 60 ? 'text-amber-700' : 'text-red-700'}`}>{score === null ? '–' : `${score}%`}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <p className="text-[11px] text-slate-500">{t('Each box shows daily items done that day. 🟩 all done · light green 60%+ · 🟧 some · 🟥 none · grey Sunday · L leave. Score = average daily completion on working days.')}</p>
      {rows?.some(p => p.periodic.length) && (
        <div className="bg-white rounded-xl border border-slate-100 overflow-hidden">
          <p className="px-4 py-2.5 bg-slate-50 text-xs font-semibold text-slate-600 uppercase tracking-wide">{t('Weekly and monthly items due this month')}</p>
          <div className="divide-y divide-slate-100">
            {rows.flatMap(p => p.periodic.map((x, k) => {
              const overdue = !x.status && x.due_date < istToday()
              return (
                <div key={p.employee_id + k} className={`px-4 py-2 text-sm flex flex-wrap items-center gap-3 ${overdue ? 'bg-red-50/50' : ''}`}>
                  <span className="w-24 text-xs text-slate-500">{fmt(x.due_date, { day: '2-digit', month: 'short' })}</span>
                  <span className="w-36 text-xs font-medium text-slate-700">{p.name}</span>
                  <span className="flex-1 min-w-[200px] text-slate-800">{t(x.title)}</span>
                  {overdue ? <span className="text-[11px] px-2 py-0.5 rounded-full bg-red-100 text-red-700">{t('Overdue')}</span>
                    : <StatusPill e={x.status ? { status: x.status, review_status: x.review_status, late: false } as Entry : null} />}
                </div>
              )
            }))}
          </div>
        </div>
      )}
    </div>
  )
}

// ── Setup (CEO): who follows which role, and the items ──
interface PersonRow { id: string; name: string; designation: string | null; role: string; auto: WorkRole | null; override: string | null; work_role: WorkRole | null }
interface Item { id: string; role_key: WorkRole; kind: 'duty' | 'check'; sort: number; title: string; proof: string | null; reviewer: string | null; frequency: 'daily' | 'weekly' | 'monthly'; due_day: number | null; active: boolean }
const BLANK: Omit<Item, 'id' | 'role_key'> = { kind: 'check', sort: 50, title: '', proof: '', reviewer: 'sr_admin', frequency: 'daily', due_day: null, active: true }

function Setup({ flash }: { flash: (m: string) => void }) {
  const { t } = useI18n()
  const supabase = createClient()
  const [people, setPeople] = useState<PersonRow[]>([])
  const [items, setItems] = useState<Item[]>([])
  const [role, setRole] = useState<WorkRole>('sr_admin')
  const [edit, setEdit] = useState<(Partial<Item> & { id?: string }) | null>(null)
  const [showAll, setShowAll] = useState(false)
  const load = useCallback(async () => {
    const [{ data: p, error }, { data: it }] = await Promise.all([
      supabase.rpc('role_people'), supabase.from('role_items').select('*').order('sort'),
    ])
    if (error) { flash('❌ ' + needsDb(error.message)); return }
    setPeople((p ?? []) as PersonRow[]); setItems((it ?? []) as Item[])
  }, [])
  useEffect(() => { load() }, [load])
  useAutoRefresh(load)

  const setWho = async (id: string, v: string) => {
    const { error } = await supabase.rpc('set_work_role', { p_user: id, p_role: v })
    if (error) { flash('❌ ' + error.message); return }
    flash(t('✅ Saved')); load()
  }
  const saveItem = async () => {
    if (!edit) return
    const e = { ...BLANK, ...edit }
    const { error } = await supabase.rpc('save_role_item', { p_id: edit.id ?? null, p_role: role, p_kind: e.kind, p_title: e.title, p_proof: e.proof ?? '',
      p_reviewer: e.kind === 'check' ? e.reviewer : null, p_frequency: e.kind === 'check' ? e.frequency : 'daily',
      p_due_day: e.frequency === 'daily' || e.kind === 'duty' ? null : e.due_day, p_sort: e.sort, p_active: e.active })
    if (error) { flash('❌ ' + error.message); return }
    flash(t('✅ Item saved')); setEdit(null); load()
  }
  const roleItems = items.filter(i => i.role_key === role && (showAll || i.active))
  const shown = people.filter(p => p.work_role || p.override || showAll)

  return (
    <div className="space-y-5">
      <div className="bg-white rounded-xl border border-slate-100 overflow-hidden">
        <div className="px-4 py-3 bg-slate-50 flex items-center justify-between">
          <p className="text-sm font-semibold text-slate-800">{t('Who follows which role checklist')}</p>
          <label className="text-xs text-slate-600 flex items-center gap-1.5"><input type="checkbox" checked={showAll} onChange={e => setShowAll(e.target.checked)} /> {t('Show all staff and switched-off items')}</label>
        </div>
        <div className="divide-y divide-slate-100">
          {shown.map(p => (
            <div key={p.id} className="px-4 py-2.5 flex flex-wrap items-center gap-3 text-sm">
              <div className="flex-1 min-w-[180px]"><p className="font-medium text-slate-900">{p.name}</p><p className="text-xs text-slate-500">{p.designation ?? '—'}</p></div>
              <select value={p.override ?? 'auto'} onChange={e => setWho(p.id, e.target.value)} className="border border-slate-200 rounded-lg px-2 py-1.5 text-sm">
                <option value="auto">{t('Automatic')}{p.auto ? ` (${ROLE_LABEL[p.auto]})` : t(' (none)')}</option>
                {ROLES.map(r => <option key={r} value={r}>{t(ROLE_LABEL[r])}</option>)}
                <option value="none">{t('No checklist')}</option>
              </select>
            </div>
          ))}
          {!shown.length && <p className="px-4 py-3 text-sm text-slate-500">{t('Nobody matches a role automatically. Tick "Show all staff" to choose.')}</p>}
        </div>
      </div>

      <div className="bg-white rounded-xl border border-slate-100 overflow-hidden">
        <div className="px-4 py-3 bg-slate-50 flex flex-wrap items-center gap-2 justify-between">
          <div className="flex gap-1.5 flex-wrap">
            {ROLES.map(r => <button key={r} onClick={() => { setRole(r); setEdit(null) }} className={`px-3 py-1.5 rounded-lg text-xs border ${role === r ? 'bg-slate-900 text-white border-slate-900' : 'bg-white border-slate-200'}`}>{t(ROLE_LABEL[r])}</button>)}
          </div>
          <button onClick={() => setEdit({ ...BLANK })} className="flex items-center gap-1 text-xs bg-green-600 hover:bg-green-700 text-white px-3 py-1.5 rounded-lg"><Plus size={13} /> {t('Add item')}</button>
        </div>
        {edit && <ItemForm edit={edit} setEdit={setEdit} onSave={saveItem} />}
        {(['check', 'duty'] as const).map(k => (
          <div key={k}>
            <p className="px-4 pt-3 pb-1 text-xs font-semibold text-slate-500 uppercase tracking-wide">{t(k === 'check' ? 'Checklist items' : 'Duties')}</p>
            <div className="divide-y divide-slate-100">
              {roleItems.filter(i => i.kind === k).sort((a, b) => (a.frequency === b.frequency ? 0 : a.frequency === 'daily' ? -1 : b.frequency === 'daily' ? 1 : a.frequency === 'weekly' ? -1 : 1) || a.sort - b.sort).map(i => (
                <div key={i.id} className={`px-4 py-2 flex flex-wrap items-start gap-3 text-sm ${i.active ? '' : 'opacity-50'}`}>
                  <div className="flex-1 min-w-[220px]">
                    <p className="text-slate-900">{t(i.title)}</p>
                    {k === 'check' && <p className="text-xs text-slate-500">{FREQ[i.frequency]}{i.frequency === 'weekly' && i.due_day ? ` · ${WEEKDAYS[i.due_day - 1]}` : i.frequency === 'monthly' && i.due_day ? t(' · by {due_day}', { due_day: String(i.due_day) }) : ''} {t('· Proof:')} {i.proof ?? '—'} {t('· Reviewed by')} {t(REVIEWER_LABEL[i.reviewer ?? ''] ?? '—')}</p>}
                  </div>
                  <button onClick={() => setEdit(i)} className="text-xs text-green-700 hover:underline">{t('Edit')}</button>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

function ItemForm({ edit, setEdit, onSave }: { edit: Partial<Item>; setEdit: (e: Partial<Item> | null) => void; onSave: () => void }) {
  const { t } = useI18n()
  const e = { ...BLANK, ...edit }
  const up = (p: Partial<Item>) => setEdit({ ...edit, ...p })
  return (
    <div className="m-4 border border-green-200 bg-green-50/40 rounded-lg p-3 space-y-2 text-sm">
      <div className="flex flex-wrap gap-2">
        <select value={e.kind} onChange={x => up({ kind: x.target.value as Item['kind'] })} className="border border-slate-200 rounded px-2 py-1">
          <option value="check">{t('Checklist item')}</option><option value="duty">{t('Duty')}</option>
        </select>
        {e.kind === 'check' && (
          <>
            <select value={e.frequency} onChange={x => up({ frequency: x.target.value as Item['frequency'], due_day: x.target.value === 'weekly' ? 6 : x.target.value === 'monthly' ? 10 : null })} className="border border-slate-200 rounded px-2 py-1">
              <option value="daily">{t('Daily')}</option><option value="weekly">{t('Weekly')}</option><option value="monthly">{t('Monthly')}</option>
            </select>
            {e.frequency === 'weekly' && <select value={e.due_day ?? 6} onChange={x => up({ due_day: Number(x.target.value) })} className="border border-slate-200 rounded px-2 py-1">{WEEKDAYS.map((w, i) => <option key={w} value={i + 1}>{w}</option>)}</select>}
            {e.frequency === 'monthly' && <label className="flex items-center gap-1 text-xs">{t('due by day')} <input type="number" min={1} max={31} value={e.due_day ?? 10} onChange={x => up({ due_day: Number(x.target.value) })} className="w-16 border border-slate-200 rounded px-2 py-1" /></label>}
            <select value={e.reviewer ?? ''} onChange={x => up({ reviewer: x.target.value })} className="border border-slate-200 rounded px-2 py-1">
              {Object.entries(REVIEWER_LABEL).map(([k, v]) => <option key={k} value={k}>{t('Reviewed by')} {v}</option>)}
            </select>
          </>
        )}
        <label className="flex items-center gap-1 text-xs">{t('Order')} <input type="number" value={e.sort} onChange={x => up({ sort: Number(x.target.value) })} className="w-16 border border-slate-200 rounded px-2 py-1" /></label>
        <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={e.active} onChange={x => up({ active: x.target.checked })} /> {t('Active')}</label>
      </div>
      <textarea value={e.title} onChange={x => up({ title: x.target.value })} rows={2} placeholder={t(e.kind === 'check' ? 'What must be done' : 'Duty')} className="w-full border border-slate-200 rounded px-2 py-1.5" />
      {e.kind === 'check' && <input value={e.proof ?? ''} onChange={x => up({ proof: x.target.value })} placeholder={t('Proof to show (e.g. receipt numbers)')} className="w-full border border-slate-200 rounded px-2 py-1.5" />}
      <div className="flex gap-2">
        <button onClick={onSave} className="bg-green-600 hover:bg-green-700 text-white text-xs px-4 py-1.5 rounded-lg">{t('Save')}</button>
        <button onClick={() => setEdit(null)} className="text-xs border border-slate-200 px-3 py-1.5 rounded-lg bg-white">{t('Cancel')}</button>
      </div>
    </div>
  )
}

