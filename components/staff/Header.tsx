'use client'

import { useEffect, useRef, useState } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { formatDistanceToNow } from 'date-fns'
import { Bell, ChevronDown, CalendarDays, BellOff } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import Link from 'next/link'
import Avatar from '@/components/staff/Avatar'
import { PHOTO_EVENT } from '@/lib/staff-photo'
import { navFor } from '@/components/staff/nav'
import { format } from 'date-fns'
import { useAutoRefresh } from '@/lib/auto-refresh'
import { useI18n } from '@/lib/i18n'

interface Note { id: string; title: string; message: string | null; link: string | null; is_read: boolean | null; created_at: string }

interface Props {
  title: string
  subtitle?: string
}

export default function Header({ title, subtitle }: Props) {
  const supabase = createClient()
  const { t, dfLocale } = useI18n()
  const [profile, setProfile] = useState<{ full_name: string; role: string; avatar_url?: string | null } | null>(null)
  const [unread,  setUnread]  = useState(0)
  // The bell opens the latest notifications (leave decisions, approvals, alerts)
  const [open,    setOpen]    = useState(false)
  const [items,   setItems]   = useState<Note[] | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const router = useRouter()
  const page = navFor(usePathname())
  const PageIcon = page?.icon
  const loadItems = async () => {
    const { data } = await supabase.from('notifications').select('id,title,message,link,is_read,created_at')
      .order('created_at', { ascending: false }).limit(25)
    setItems((data as Note[] | null) ?? [])
  }
  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [open])
  const openNote = async (n: Note) => {
    if (!n.is_read) {
      await supabase.from('notifications').update({ is_read: true }).eq('id', n.id)
      setUnread(u => Math.max(0, u - 1)); setItems(xs => xs?.map(x => x.id === n.id ? { ...x, is_read: true } : x) ?? null)
    }
    if (n.link) { setOpen(false); router.push(n.link) }
  }
  const readAll = async () => {
    const ids = (items ?? []).filter(x => !x.is_read).map(x => x.id)
    const { data: { user } } = await supabase.auth.getUser()
    if (user) await supabase.from('notifications').update({ is_read: true }).eq('user_id', user.id).eq('is_read', false)
    if (ids.length || unread) { setUnread(0); setItems(xs => xs?.map(x => ({ ...x, is_read: true })) ?? null) }
  }

  useEffect(() => {
    supabase.auth.getUser().then(({ data: { user } }) => {
      if (!user) return
      supabase.from('profiles').select('full_name,role,avatar_url').eq('id', user.id).single()
        .then(({ data }) => { if (data) setProfile(data as { full_name: string; role: string; avatar_url: string | null }) })
      supabase.from('notifications').select('id', { count: 'exact', head: true })
        .eq('user_id', user.id).eq('is_read', false)
        .then(({ count }) => setUnread(count ?? 0))
    })
  }, [])
  // keep the bell's count current along with the page
  useAutoRefresh(async () => {
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return
    const { count } = await supabase.from('notifications').select('id', { count: 'exact', head: true })
      .eq('user_id', user.id).eq('is_read', false)
    setUnread(count ?? 0)
  })
  useEffect(() => {
    const on = (e: Event) => setProfile(p => p ? { ...p, avatar_url: (e as CustomEvent<string | null>).detail } : p)
    window.addEventListener(PHOTO_EVENT, on)
    return () => window.removeEventListener(PHOTO_EVENT, on)
  }, [])

  return (
    <header className="sticky top-0 z-20 bg-white/75 backdrop-blur-xl backdrop-saturate-150 border-b border-slate-200/60 shadow-[0_1px_0_rgba(255,255,255,0.6),0_8px_24px_-16px_rgba(15,23,42,0.18)]">
      <div className="h-[3px] bg-gradient-to-r from-emerald-400 via-teal-400 via-40% to-amber-300" />
      <div className="px-4 sm:px-6 py-3 flex items-center justify-between gap-3">
      <div className="flex items-center gap-3 min-w-0">
        {PageIcon && (
          <span className={`hidden sm:grid place-items-center w-10 h-10 shrink-0 rounded-xl bg-gradient-to-br ${page!.tone.tile} text-white shadow-lg ${page!.tone.ring}`}>
            <PageIcon size={19} strokeWidth={2.2} />
          </span>
        )}
        <div className="min-w-0">
          <h1 className="staff-title text-base sm:text-lg font-bold text-slate-900 truncate">{t(title)}</h1>
          {subtitle && <p className="text-xs text-slate-500 mt-0.5 truncate">{t(subtitle)}</p>}
        </div>
      </div>

      <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
        <span className="hidden md:inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 bg-slate-100/80 border border-slate-200/70 rounded-full px-3 py-1.5">
          <CalendarDays size={13} className="text-emerald-600" /> {format(new Date(), 'EEE, dd MMM', { locale: dfLocale })}
        </span>
        {/* Notifications */}
        <div className="relative" ref={box}>
        <button onClick={() => { setOpen(!open); if (!open) loadItems() }} aria-label={t('Notifications')} aria-expanded={open}
          className={`relative grid place-items-center w-10 h-10 rounded-xl transition ${open ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200' : 'text-slate-500 hover:text-slate-800 hover:bg-slate-100'}`}>
          <Bell size={18} />
          {unread > 0 && (
            <span className="absolute top-1 right-1 min-w-[1.1rem] h-[1.1rem] px-1 bg-gradient-to-br from-rose-500 to-red-600 text-white text-[9px] font-bold rounded-full flex items-center justify-center ring-2 ring-white shadow"><span className="absolute inset-0 rounded-full bg-rose-500 animate-ping opacity-40" />
              <span className="relative">{unread > 9 ? '9+' : unread}</span>
            </span>
          )}
        </button>
        {open && (
          <div className="absolute right-0 mt-2 w-[22rem] max-w-[calc(100vw-2rem)] bg-white/95 backdrop-blur-xl border border-slate-200/80 rounded-2xl shadow-2xl shadow-slate-900/15 z-50 overflow-hidden animate-popIn origin-top-right">
            <div className="flex items-center justify-between px-4 py-3 border-b border-slate-100 bg-gradient-to-r from-emerald-50 to-sky-50">
              <p className="text-sm font-semibold text-slate-900">{t('Notifications')}</p>
              {unread > 0 && <button onClick={readAll} className="text-xs text-green-700 hover:underline">{t('Mark all read')}</button>}
            </div>
            <div className="max-h-[26rem] overflow-y-auto divide-y divide-slate-50">
              {!items ? <p className="px-4 py-6 text-center text-xs text-slate-400">{t('Loading…')}</p>
                : items.length === 0 ? <div className="px-4 py-8 text-center text-xs text-slate-400"><BellOff size={22} className="mx-auto mb-2 text-slate-300" />{t('You are all caught up.')}</div>
                : items.map(n => (
                  <button key={n.id} onClick={() => openNote(n)} className={`w-full text-left px-4 py-2.5 hover:bg-slate-50 ${n.is_read ? '' : 'bg-green-50/60'}`}>
                    <p className={`text-[13px] leading-snug ${n.is_read ? 'text-slate-700' : 'text-slate-900 font-semibold'}`}>{!n.is_read && <span className="inline-block w-1.5 h-1.5 rounded-full bg-green-600 mr-1.5 align-middle" />}{t(n.title)}</p>
                    {n.message && <p className="text-xs text-slate-500 mt-0.5 line-clamp-2">{n.message}</p>}
                    <p className="text-[10px] text-slate-400 mt-0.5">{formatDistanceToNow(new Date(n.created_at), { addSuffix: true, locale: dfLocale })}</p>
                  </button>))}
            </div>
          </div>
        )}
        </div>

        {/* User menu */}
        <Link href="/staff/profile" className="flex items-center gap-2 pl-1 pr-2 sm:pr-3 py-1 rounded-full border border-transparent hover:border-slate-200 hover:bg-white transition">
          <Avatar name={profile?.full_name} url={profile?.avatar_url} size={32} className="ring-2 ring-emerald-400/70 ring-offset-1" />
          <span className="text-sm font-medium text-slate-700 hidden sm:block">{profile?.full_name ?? t('Loading…')}</span>
          <ChevronDown size={14} className="text-slate-400 hidden sm:block" />
        </Link>
      </div>
      </div>
    </header>
  )
}
