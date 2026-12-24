'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { format, formatDistanceToNow } from 'date-fns'
import { createClient } from '@/lib/supabase/client'
import Header from '@/components/staff/Header'
import { MessageCircle, Phone, Mail, CheckCircle, Clock, AlertTriangle } from 'lucide-react'
import { useAutoRefresh } from '@/lib/auto-refresh'
import { useI18n } from '@/lib/i18n'

// Conversations from the website's chat assistant (website_chat_v1.sql). CEO / Super Admin,
// admin manager and Sr Admin Manager. Visitor messages are shown exactly as typed (as text, never as HTML).

interface Line { r: 'u' | 'b'; t: string; at?: string }
interface Chat {
  id: string; started_at: string; last_message_at: string; lang: string | null; page: string | null
  first_message: string | null; message_count: number; contact_phone: string | null; contact_email: string | null
  alert_sent_at: string | null; transcript_sent_at: string | null; transcript_count: number; reviewed_at: string | null
}
const LIST = 'id, started_at, last_message_at, lang, page, first_message, message_count, contact_phone, contact_email, alert_sent_at, transcript_sent_at, transcript_count, reviewed_at'

const waLink = (phone: string) => { const d = phone.replace(/\D/g, ''); return `https://wa.me/${d.length === 10 ? '91' + d : d}` }
const pageName = (p: string | null) => { if (!p) return '—'; try { const u = new URL(p); return (u.pathname.replace(/^\//, '') || 'Home page') + u.hash } catch { return p } }

export default function WebsiteChatsPage() {
  const { t, dfLocale, loc } = useI18n()
  const supabase = createClient()
  const [allowed, setAllowed] = useState<boolean | null>(null)
  const [chats, setChats] = useState<Chat[]>([])
  const [tab, setTab] = useState<'open' | 'all'>('open')
  const [openId, setOpenId] = useState<string | null>(null)
  const [lines, setLines] = useState<Line[] | null>(null)
  const [mail, setMail] = useState<boolean | null>(null)
  const [missing, setMissing] = useState(false)

  const load = useCallback(async () => {
    let q = supabase.from('website_chats').select(LIST).order('started_at', { ascending: false }).limit(300)
    if (tab === 'open') q = q.is('reviewed_at', null)
    const { data, error } = await q
    setMissing(!!error && /website_chats|schema cache|does not exist/i.test(error.message))
    setChats((data as Chat[]) ?? [])
  }, [tab])

  useEffect(() => {
    supabase.auth.getUser().then(async ({ data: { user } }) => {
      if (!user) return
      const { data: p } = await supabase.from('profiles').select('*').eq('id', user.id).single()
      setAllowed(!!p && (p.role === 'admin' || p.role === 'task_manager' || (p.role === 'employee' && p.allocation_level === 'senior')))
    })
    // Sends any transcripts that are due, and tells us whether email is set up
    fetch('/api/website-chat?sweep=1').then(r => r.json()).then(j => setMail(j.mail === true)).catch(() => {})
    const id = new URLSearchParams(window.location.search).get('chat')
    if (id) { setOpenId(id); setTab('all') }
  }, [])
  useEffect(() => { if (allowed) load() }, [allowed, load])
  useAutoRefresh(() => { if (allowed) return load() })

  useEffect(() => {
    if (!openId) { setLines(null); return }
    setLines(null)
    supabase.from('website_chats').select('messages').eq('id', openId).maybeSingle()
      .then(({ data }) => setLines(((data?.messages ?? []) as Line[])))
  }, [openId])

  const review = async (c: Chat, done: boolean) => {
    const { error } = await supabase.from('website_chats').update({ reviewed_at: done ? new Date().toISOString() : null }).eq('id', c.id)
    if (!error) { setChats(cs => tab === 'open' && done ? cs.filter(x => x.id !== c.id) : cs.map(x => x.id === c.id ? { ...x, reviewed_at: done ? new Date().toISOString() : null } : x)); if (done && tab === 'open') setOpenId(null) }
  }

  if (allowed === null) return <div className="flex items-center justify-center h-screen"><div className="w-8 h-8 border-2 border-green-500 border-t-transparent rounded-full animate-spin" /></div>
  if (!allowed) return (<div className="flex flex-col min-h-screen bg-slate-50"><Header title="Website chats" /><p className="p-6 text-sm text-slate-600">{t('Only the CEO, the admin manager and the Sr Admin Manager can see website chats.')}</p></div>)

  const open = chats.find(c => c.id === openId) ?? null
  const status = (c: Chat) => c.transcript_sent_at && c.transcript_count >= c.message_count
    ? { icon: CheckCircle, cls: 'text-green-700', text: `Transcript emailed ${format(new Date(c.transcript_sent_at), 'dd MMM, hh:mm a', { locale: dfLocale })}` }
    : { icon: Clock, cls: 'text-amber-700', text: `Transcript emailed 15 min after the last message (${formatDistanceToNow(new Date(c.last_message_at), { addSuffix: true })})` }

  return (
    <div className="flex flex-col min-h-screen bg-slate-50">
      <Header title="Website chats" subtitle="Conversations from the website's chat assistant, exactly as visitors typed them" />
      <div className="flex-1 p-4 sm:p-6 max-w-6xl mx-auto w-full space-y-4">
        {missing && <p className="text-sm bg-amber-50 border border-amber-200 text-amber-800 rounded-lg px-3 py-2">{t('This needs the latest database update (supabase/website_chat_v1.sql).')}</p>}
        {mail === false && <p className="text-sm bg-amber-50 border border-amber-200 text-amber-800 rounded-lg px-3 py-2 flex gap-2"><AlertTriangle size={16} className="shrink-0 mt-0.5" /> {t('Email is not set up on the CRM server, so chats are saved here but not emailed. In Vercel → Settings → Environment Variables, add GMAIL_USER and GMAIL_APP_PASSWORD.')}</p>}

        <div className="flex gap-1 bg-white border border-slate-200 rounded-lg p-1 w-fit">
          {([['open', 'To review'], ['all', 'All chats']] as const).map(([k, l]) => (
            <button key={k} onClick={() => setTab(k)} className={`px-3 py-1.5 text-xs font-semibold rounded-md ${tab === k ? 'bg-green-600 text-white' : 'text-slate-600 hover:bg-slate-50'}`}>{t(l)}</button>))}
        </div>

        <div className="grid lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-4 items-start">
          {/* list */}
          <div className="bg-white rounded-xl border border-slate-100 shadow-sm divide-y divide-slate-50">
            {chats.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500"><MessageCircle size={26} className="mx-auto mb-2 text-green-600" />{t(tab === 'open' ? 'No chats to review.' : 'No website chats yet.')}</div>
            ) : chats.map(c => (
              <button key={c.id} onClick={() => setOpenId(c.id)} className={`w-full text-left px-4 py-3 hover:bg-slate-50 ${openId === c.id ? 'bg-green-50' : ''}`}>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs text-slate-500">{format(new Date(c.started_at), 'dd MMM yyyy, hh:mm a', { locale: dfLocale })} · {t(c.lang === 'ta' ? 'தமிழ்' : 'English')}</span>
                  <span className="text-[11px] text-slate-400">{Math.ceil(c.message_count / 2)} {t('question')}{c.message_count > 2 ? 's' : ''}</span>
                </div>
                <p lang={c.lang ?? undefined} className="mt-1 text-sm font-medium text-slate-800 line-clamp-2 whitespace-pre-wrap break-words">{c.first_message}</p>
                <div className="mt-1 flex flex-wrap gap-2 text-[11px]">
                  {c.contact_phone && <span className="text-green-700 bg-green-50 rounded-full px-2 py-0.5">📞 {c.contact_phone}</span>}
                  {c.contact_email && <span className="text-green-700 bg-green-50 rounded-full px-2 py-0.5">✉ {c.contact_email}</span>}
                  {c.reviewed_at && <span className="text-slate-500 bg-slate-100 rounded-full px-2 py-0.5">{t('Reviewed')}</span>}
                </div>
              </button>))}
          </div>

          {/* transcript */}
          <div className="bg-white rounded-xl border border-slate-100 shadow-sm lg:sticky lg:top-20">
            {!open ? <p className="p-8 text-center text-sm text-slate-400">{t('Choose a chat to read it.')}</p> : (<>
              <div className="px-5 py-4 border-b border-slate-100 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm font-semibold text-slate-900">{format(new Date(open.started_at), 'EEEE, dd MMM yyyy, hh:mm a', { locale: dfLocale })}</p>
                  {open.reviewed_at
                    ? <button onClick={() => review(open, false)} className="text-xs text-slate-500 hover:underline">{t('Mark as not reviewed')}</button>
                    : <button onClick={() => review(open, true)} className="px-3 py-1.5 text-xs font-semibold bg-slate-800 text-white rounded-lg hover:bg-slate-700">{t('Mark reviewed')}</button>}
                </div>
                <p className="text-xs text-slate-500">{t('Started on')} {pageName(open.page)} · {t(open.lang === 'ta' ? 'Tamil' : 'English')} {t('chat ·')} {open.message_count} {t('messages')}</p>
                {(() => { const s = status(open); const I = s.icon; return <p className={`text-xs flex items-center gap-1 ${s.cls}`}><I size={13} /> {s.text}{t(open.alert_sent_at ? ' · first-message alert emailed' : '')}</p> })()}
                <div className="flex flex-wrap gap-2 pt-1">
                  {open.contact_phone ? <>
                    <a href={`tel:${open.contact_phone.replace(/\s/g, '')}`} className="px-3 py-1.5 text-xs font-semibold border border-slate-200 rounded-lg hover:bg-slate-50 flex items-center gap-1"><Phone size={12} /> {t('Call')} {open.contact_phone}</a>
                    <a href={waLink(open.contact_phone)} target="_blank" rel="noreferrer" className="px-3 py-1.5 text-xs font-semibold bg-green-600 text-white rounded-lg hover:bg-green-700">{t('WhatsApp')}</a>
                  </> : null}
                  {open.contact_email && <a href={`mailto:${open.contact_email}`} className="px-3 py-1.5 text-xs font-semibold border border-slate-200 rounded-lg hover:bg-slate-50 flex items-center gap-1"><Mail size={12} /> {open.contact_email}</a>}
                  {!open.contact_phone && !open.contact_email && <span className="text-xs text-slate-400">{t('The visitor did not share a mobile number or email.')}</span>}
                  <Link href="/staff/quotations/new" className="px-3 py-1.5 text-xs font-semibold border border-slate-200 rounded-lg hover:bg-slate-50">{t('Log as an enquiry')}</Link>
                </div>
              </div>
              <div className="p-4 space-y-2 max-h-[65vh] overflow-y-auto bg-slate-50 rounded-b-xl">
                {lines === null ? <p className="text-sm text-slate-400">{t('Loading…')}</p> : lines.map((l, i) => (
                  <div key={i} className={`flex ${l.r === 'u' ? 'justify-end' : 'justify-start'}`}>
                    <div className={`max-w-[85%] rounded-2xl px-3 py-2 text-sm whitespace-pre-wrap break-words ${l.r === 'u' ? 'bg-green-800 text-white rounded-br-sm' : 'bg-white border border-slate-200 text-slate-800 rounded-bl-sm'}`}>
                      <p className={`text-[10px] mb-0.5 ${l.r === 'u' ? 'text-green-100' : 'text-slate-400'}`}>{t(l.r === 'u' ? 'Visitor' : 'Assistant')}{l.at ? ' · ' + format(new Date(l.at), 'hh:mm a') : ''}</p>
                      {l.t}
                    </div>
                  </div>))}
              </div>
            </>)}
          </div>
        </div>
        <p className="text-xs text-slate-400">{t('Chats are kept for 180 days, then deleted automatically. Visitors see a notice that the chat is saved and shared with the team.')}</p>
      </div>
    </div>
  )
}
