'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import Link from 'next/link'
import { LogOut, ChevronLeft, ChevronRight, Search, X, Menu, Sparkles } from 'lucide-react'
import Image from 'next/image'
import { createClient } from '@/lib/supabase/client'
import Avatar from '@/components/staff/Avatar'
import { PHOTO_EVENT } from '@/lib/staff-photo'
import { dprNeeded, dprReviewer } from '@/lib/dpr'
import { roleWorkVisible } from '@/lib/role-work'
import { NAV_ITEMS, GROUP_LABEL, type NavGroup, type NavItem } from '@/components/staff/nav'
import LanguageSwitch from '@/components/staff/LanguageSwitch'
import { useT } from '@/lib/i18n'

type Role = 'admin' | 'task_manager' | 'employee'
type Profile = { id?: string; full_name: string; role: Role; designation?: string; price_access?: string | null; avatar_url?: string | null; super_admin?: boolean; allocation_level?: string | null; invoice_access?: boolean; dpr_required?: boolean | null; dpr_reviews?: boolean | null }

const GROUPS: NavGroup[] = ['work', 'sales', 'excellence', 'manage', 'admin']
const COLLAPSE_KEY = 'staff-sidebar-collapsed'
const AUTH_PAGES = ['/staff/login', '/staff/register', '/staff/forgot-password', '/staff/reset-password']

export default function Sidebar() {
  const pathname = usePathname()
  const router   = useRouter()
  const supabase = createClient()
  const t = useT()

  const [collapsed,  setCollapsed]  = useState(false)
  const [mobileOpen, setMobileOpen] = useState(false)
  const [query,      setQuery]      = useState('')
  const [rolePeople, setRolePeople] = useState<Record<string, string> | null>(null)
  const [profile,    setProfile]    = useState<Profile | null>(null)
  const searchRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    try { setCollapsed(localStorage.getItem(COLLAPSE_KEY) === '1') } catch { /* private mode */ }
    supabase.auth.getUser().then(({ data: { user } }) => {
      if (!user) return
      supabase.from('business_settings').select('data').eq('key', 'role_work').maybeSingle()
        .then(({ data }) => setRolePeople(((data?.data as { people?: Record<string, string> } | null)?.people) ?? {}))
      supabase.from('profiles').select('*').eq('id', user.id).single()
        .then(({ data }) => { if (data) setProfile(data as Profile) })
    })
  }, [])
  useEffect(() => {
    const on = (e: Event) => setProfile(p => p ? { ...p, avatar_url: (e as CustomEvent<string | null>).detail } : p)
    window.addEventListener(PHOTO_EVENT, on)
    return () => window.removeEventListener(PHOTO_EVENT, on)
  }, [])
  // Ctrl+K / ⌘K jumps to the menu search
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        if (window.innerWidth < 1024) setMobileOpen(true)
        setCollapsed(false)
        setTimeout(() => searchRef.current?.focus(), 50)
      }
    }
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  }, [])
  useEffect(() => { setMobileOpen(false); setQuery('') }, [pathname])

  const toggleCollapsed = () => setCollapsed(c => {
    try { localStorage.setItem(COLLAPSE_KEY, c ? '0' : '1') } catch { /* ignore */ }
    return !c
  })

  const handleSignOut = async () => {
    await supabase.auth.signOut()
    router.push('/staff/login')
    router.refresh()
  }

  const role: Role = profile?.role ?? 'employee'
  const roleLabel = !profile ? '' : profile.role === 'admin' ? (profile.super_admin ? 'Super Admin' : 'CEO') : profile.role === 'task_manager' ? t('Admin manager') : (profile.designation || t('Staff'))

  const visibleItems = NAV_ITEMS.filter(item => {
    if (item.dpr && !dprNeeded(profile) && !dprReviewer(profile)) return false
    if (item.roleWork && !roleWorkVisible(profile, rolePeople)) return false
    if (item.adminOnly   && role !== 'admin') return false
    if (item.ceoOnly     && (role !== 'admin' || profile?.super_admin)) return false
    if (item.chatViewers && role === 'employee' && profile?.allocation_level !== 'senior') return false
    if (item.managerOnly && role === 'employee' && !(item.bdmToo && profile?.allocation_level === 'bdm') && !(item.invoiceToo && profile?.invoice_access)) return false
    if (item.priceEditors && role !== 'admin' && !profile?.price_access) return false
    if (item.marginViewers && role !== 'admin' && profile?.price_access !== 'prices_and_margin') return false
    return true
  })

  const isActive = (href: string) =>
    pathname === href || (href !== '/staff/dashboard' && href !== '/staff/admin' && !!pathname?.startsWith(href + '/'))

  const q = query.trim().toLowerCase()
  const grouped = useMemo(() => GROUPS.map(g => ({
    group: g,
    items: visibleItems.filter(i => i.group === g && (!q || i.label.toLowerCase().includes(q) || t(i.label).toLowerCase().includes(q))),
  })).filter(g => g.items.length > 0), [visibleItems, q, t])

  const wide = !collapsed || mobileOpen   // the mobile drawer is always full width

  const navLink = (item: NavItem) => {
    const Icon = item.icon
    const active = isActive(item.href)
    return (
      <Link
        key={item.href}
        href={item.href}
        onClick={() => setMobileOpen(false)}
        title={!wide ? t(item.label) : undefined}
        aria-current={active ? 'page' : undefined}
        className={`group relative flex items-center gap-3 rounded-xl text-[13px] font-medium transition-all duration-200
          ${wide ? 'px-2 py-1.5' : 'justify-center p-1.5'}
          ${active ? 'bg-white/[0.09] text-white ring-1 ring-white/10' : 'text-slate-300/80 hover:text-white hover:bg-white/[0.05]'}`}
      >
        {active && <span className="absolute -left-2 top-1/2 -translate-y-1/2 h-6 w-1 rounded-r-full bg-gradient-to-b from-emerald-300 to-teal-400" />}
        <span className={`grid place-items-center w-8 h-8 shrink-0 rounded-lg transition-all duration-200
          ${active ? `bg-gradient-to-br ${item.tone.tile} text-white shadow-lg ${item.tone.ring}` : `${item.tone.soft} group-hover:scale-110`}`}>
          <Icon size={16} strokeWidth={2.2} />
        </span>
        {wide && <span className="truncate">{t(item.label)}</span>}
      </Link>
    )
  }

  const sidebarContent = (
    <div className={`relative flex flex-col h-full text-white transition-[width] duration-300 overflow-hidden
      bg-gradient-to-b from-[#0b2a22] via-[#0b1f2a] to-[#0a1424] ${wide ? 'w-[17rem]' : 'w-[4.5rem]'}`}>
      {/* soft glow */}
      <div className="pointer-events-none absolute -top-24 -left-16 w-64 h-64 rounded-full bg-emerald-500/20 blur-3xl" />
      <div className="pointer-events-none absolute bottom-10 -right-20 w-56 h-56 rounded-full bg-sky-500/10 blur-3xl" />

      {/* Logo */}
      <div className={`relative px-3 pt-4 pb-3 ${wide ? '' : 'flex justify-center'}`}>
        <Link href="/staff/dashboard" className={`flex items-center justify-center rounded-2xl bg-white shadow-lg shadow-black/20 ring-1 ring-white/40 ${wide ? 'px-4 py-2.5' : 'p-1.5'}`}>
          {wide
            ? <Image src="/logo-web.png" alt="Greenergy Solar Solutions" width={160} height={93} priority />
            : <Image src="/logo-mark.png" alt="Greenergy" width={36} height={36} className="object-contain" />}
        </Link>
        {mobileOpen && (
          <button onClick={() => setMobileOpen(false)} aria-label={t('Close menu')}
            className="lg:hidden absolute top-4 right-3 grid place-items-center w-8 h-8 rounded-lg bg-white/10 text-white">
            <X size={16} />
          </button>)}
      </div>

      {/* Search */}
      {wide ? (
        <div className="relative px-3 pb-2">
          <Search size={14} className="absolute left-6 top-1/2 -translate-y-[calc(50%+4px)] text-slate-400" />
          <input ref={searchRef} data-autorefresh-ignore value={query} onChange={e => setQuery(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Escape') { setQuery(''); (e.target as HTMLInputElement).blur() }
              if (e.key === 'Enter' && grouped[0]?.items[0]) { router.push(grouped[0].items[0].href); setMobileOpen(false) }
            }}
            placeholder={t('Find a page…')} aria-label={t('Find a page')}
            className="w-full rounded-xl bg-white/[0.06] border border-white/10 pl-8 pr-12 py-2 text-[13px] text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-400/50 focus:bg-white/[0.09] transition" />
          <kbd className="hidden lg:block absolute right-5 top-1/2 -translate-y-[calc(50%+4px)] text-[10px] text-slate-400 border border-white/15 rounded px-1.5 py-0.5 font-sans">Ctrl K</kbd>
        </div>
      ) : (
        <button onClick={() => { toggleCollapsed(); setTimeout(() => searchRef.current?.focus(), 80) }} title={t('Find a page (Ctrl K)')}
          className="mx-auto mb-2 grid place-items-center w-9 h-9 rounded-xl bg-white/[0.06] text-slate-300 hover:text-white hover:bg-white/10">
          <Search size={15} />
        </button>
      )}

      {/* Navigation */}
      <nav className="relative flex-1 overflow-y-auto staff-nav-scroll px-3 pb-4 space-y-4">
        {grouped.length === 0 && <p className="px-2 py-6 text-center text-xs text-slate-400">{t('No page called “{q}”.', { q: query })}</p>}
        {grouped.map(({ group, items }) => (
          <div key={group}>
            {wide
              ? <p className="px-2 pt-2 pb-1.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-emerald-200/40">{t(GROUP_LABEL[group])}</p>
              : <div className="mx-auto my-2 h-px w-8 bg-white/10" />}
            <div className="space-y-0.5">
              {items.map(navLink)}
            </div>
          </div>
        ))}
      </nav>

      {/* User card + sign out */}
      <div className="relative border-t border-white/10 p-3 bg-black/10">
        {profile && wide && (
          <Link href="/staff/profile" onClick={() => setMobileOpen(false)}
            className="flex items-center gap-3 mb-2 p-2 rounded-xl hover:bg-white/[0.06] transition">
            <span className="relative">
              <Avatar name={profile.full_name} url={profile.avatar_url} size={38} className="ring-2 ring-emerald-400/60" />
              <span className="absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full bg-emerald-400 border-2 border-[#0a1424]" />
            </span>
            <span className="min-w-0">
              <span className="block text-white text-[13px] font-semibold truncate">{profile.full_name}</span>
              <span className="inline-flex items-center gap-1 mt-0.5 text-[10px] font-medium text-emerald-200 bg-emerald-400/10 border border-emerald-300/20 rounded-full px-2 py-px">
                <Sparkles size={9} /> {roleLabel}
              </span>
            </span>
          </Link>
        )}
        {profile && !wide && (
          <Link href="/staff/profile" title={`${profile.full_name} · ${roleLabel}`} className="flex justify-center mb-2">
            <Avatar name={profile.full_name} url={profile.avatar_url} size={34} className="ring-2 ring-emerald-400/60" />
          </Link>
        )}
        <div className={`mb-2 ${wide ? 'px-1' : 'flex justify-center'}`}>{wide ? <LanguageSwitch dark /> : <LanguageSwitch dark compact />}</div>
        <button
          onClick={handleSignOut}
          className={`flex items-center gap-3 w-full px-3 py-2 rounded-xl text-[13px] text-slate-300/80 hover:text-rose-300 hover:bg-rose-500/10 transition ${wide ? '' : 'justify-center'}`}
          title={!wide ? t('Sign Out') : undefined}
        >
          <LogOut size={16} className="shrink-0" />
          {wide && <span>{t('Sign Out')}</span>}
        </button>
      </div>
    </div>
  )

  // Mobile tab bar: the four pages field staff use most, plus the full menu
  const tabs = ['/staff/dashboard', '/staff/tasks', '/staff/attendance', '/staff/leave']
    .map(h => NAV_ITEMS.find(i => i.href === h)!).filter(Boolean)

  // Sign-in, register and password pages have no menu
  if (AUTH_PAGES.some(p => pathname?.startsWith(p))) return null

  return (
    <>
      {/* Desktop sidebar */}
      <div className="hidden lg:block h-screen sticky top-0 z-30">
        {sidebarContent}
        <button
          onClick={toggleCollapsed}
          aria-label={collapsed ? t('Expand menu') : t('Collapse menu')}
          className="absolute -right-3 top-20 z-40 grid place-items-center w-6 h-6 rounded-full bg-white text-slate-600 shadow-md ring-1 ring-slate-200 hover:text-emerald-600 hover:scale-110 transition"
        >
          {collapsed ? <ChevronRight size={13} /> : <ChevronLeft size={13} />}
        </button>
      </div>

      {/* Mobile drawer */}
      {mobileOpen && (
        <div className="lg:hidden fixed inset-0 z-50 flex">
          <div className="relative flex animate-slideInLeft">{sidebarContent}</div>
          <div className="flex-1 bg-slate-950/60 backdrop-blur-sm animate-fadeInFast" onClick={() => setMobileOpen(false)} />
        </div>
      )}

      {/* Mobile tab bar */}
      <nav aria-label={t('Quick menu')}
        className="staff-tabbar lg:hidden fixed bottom-0 inset-x-0 z-40 border-t border-slate-200/70 bg-white/85 backdrop-blur-xl shadow-[0_-8px_24px_-12px_rgba(15,23,42,0.18)] pb-[env(safe-area-inset-bottom)]">
        <div className="grid grid-cols-5 max-w-lg mx-auto">
          {tabs.map(item => {
            const Icon = item.icon
            const active = isActive(item.href)
            return (
              <Link key={item.href} href={item.href} aria-current={active ? 'page' : undefined}
                className="flex flex-col items-center gap-0.5 py-2 text-[10px] font-semibold">
                <span className={`grid place-items-center w-9 h-7 rounded-full transition-all ${active ? `bg-gradient-to-br ${item.tone.tile} text-white shadow-md ${item.tone.ring}` : 'text-slate-500'}`}>
                  <Icon size={17} strokeWidth={2.2} />
                </span>
                <span className={`max-w-full truncate px-0.5 ${active ? item.tone.text : 'text-slate-500'}`}>{t(item.short ?? item.label)}</span>
              </Link>
            )
          })}
          <button onClick={() => setMobileOpen(true)} className="flex flex-col items-center gap-0.5 py-2 text-[10px] font-semibold text-slate-500">
            <span className="grid place-items-center w-9 h-7 rounded-full"><Menu size={18} /></span>
            {t('Menu')}
          </button>
        </div>
      </nav>
    </>
  )
}
