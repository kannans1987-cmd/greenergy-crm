'use client'

import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { formatDistanceToNow } from 'date-fns'
import { Bell, User, ChevronDown } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import Link from 'next/link'
import Avatar from '@/components/staff/Avatar'
import { PHOTO_EVENT } from '@/lib/staff-photo'

interface Note { id: string; title: string; message: string | null; link: string | null; is_read: boolean | null; created_at: string }

interface Props {
  title: string
  subtitle?: string
}

export default function Header({ title, subtitle }: Props) {
  const supabase = createClient()
  const [profile, setProfile] = useState<{ full_name: string; role: string; avatar_url?: string | null } | null>(null)
  const [unread,  setUnread]  = useState(0)
  // The bell opens the latest notifications (leave decisions, approvals, alerts)
  const [open,    setOpen]    = useState(false)
  const [items,   setItems]   = useState<Note[] | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const router = useRouter()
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
  useEffect(() => {
    const on = (e: Event) => setProfile(p => p ? { ...p, avatar_url: (e as CustomEvent<string | null>).detail } : p)
    window.addEventListener(PHOTO_EVENT, on)
    return () => window.removeEventListener(PHOTO_EVENT, on)
  }, [])

  return (
    <header className="sticky top-0 z-20 bg-white border-b border-slate-200 px-6 py-4 flex items-center justify-between shadow-sm">
      <div className="lg:pl-0 pl-12">
        <h1 className="text-lg font-bold text-slate-900">{title}</h1>
        {subtitle && <p className="text-xs text-slate-500 mt-0.5">{subtitle}</p>}
      </div>

      <div className="flex items-center gap-3">
        {/* Notifications */}
        <div className="relative" ref={box}>
        <button onClick={() => { setOpen(!open); if (!open) loadItems() }} aria-label="Notifications" aria-expanded={open}
          className="relative p-2 text-slate-500 hover:text-slate-700 hover:bg-slate-100 rounded-lg transition">
          <Bell size={18} />
          {unread > 0 && (
            <span className="absolute top-1 right-1 w-4 h-4 bg-red-500 text-white text-[9px] font-bold rounded-full flex items-center justify-center">
              {unread > 9 ? '9+' : unread}
            </span>
          )}
        </button>
        {open && (
          <div className="absolute right-0 mt-2 w-[22rem] max-w-[calc(100vw-2rem)] bg-white border border-slate-200 rounded-xl shadow-xl z-50 overflow-hidden">
            <div className="flex items-center justify-between px-4 py-2.5 border-b border-slate-100">
              <p className="text-sm font-semibold text-slate-900">Notifications</p>
              {unread > 0 && <button onClick={readAll} className="text-xs text-green-700 hover:underline">Mark all read</button>}
            </div>
            <div className="max-h-[26rem] overflow-y-auto divide-y divide-slate-50">
              {!items ? <p className="px-4 py-6 text-center text-xs text-slate-400">Loading…</p>
                : items.length === 0 ? <p className="px-4 py-6 text-center text-xs text-slate-400">No notifications yet.</p>
                : items.map(n => (
                  <button key={n.id} onClick={() => openNote(n)} className={`w-full text-left px-4 py-2.5 hover:bg-slate-50 ${n.is_read ? '' : 'bg-green-50/60'}`}>
                    <p className={`text-[13px] leading-snug ${n.is_read ? 'text-slate-700' : 'text-slate-900 font-semibold'}`}>{!n.is_read && <span className="inline-block w-1.5 h-1.5 rounded-full bg-green-600 mr-1.5 align-middle" />}{n.title}</p>
                    {n.message && <p className="text-xs text-slate-500 mt-0.5 line-clamp-2">{n.message}</p>}
                    <p className="text-[10px] text-slate-400 mt-0.5">{formatDistanceToNow(new Date(n.created_at), { addSuffix: true })}</p>
                  </button>))}
            </div>
          </div>
        )}
        </div>

        {/* User menu */}
        <Link href="/staff/profile" className="flex items-center gap-2 px-3 py-2 rounded-lg hover:bg-slate-100 transition">
          <Avatar name={profile?.full_name} url={profile?.avatar_url} size={28} />
          <span className="text-sm font-medium text-slate-700 hidden sm:block">{profile?.full_name ?? 'Loading…'}</span>
          <ChevronDown size={14} className="text-slate-400 hidden sm:block" />
        </Link>
      </div>
    </header>
  )
}
