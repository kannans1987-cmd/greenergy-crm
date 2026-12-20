'use client'

import { useEffect, useState } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import Link from 'next/link'
import {
  LayoutDashboard, CheckSquare, MapPin, Briefcase,
  FileText, Calendar, Users, BarChart3, Settings,
  LogOut, ChevronLeft, ChevronRight, Bell,
  ClipboardList, UserCheck, Gauge, TrendingUp, IndianRupee, Wrench, Gift, SlidersHorizontal, ShieldCheck, MessageCircle, Receipt, NotebookPen, ClipboardCheck, LineChart, Calculator, CalendarCheck, Lightbulb } from 'lucide-react'
import Image from 'next/image'
import { createClient } from '@/lib/supabase/client'
import Avatar from '@/components/staff/Avatar'
import { PHOTO_EVENT } from '@/lib/staff-photo'
import { dprNeeded, dprReviewer } from '@/lib/dpr'
import { roleWorkVisible } from '@/lib/role-work'

type Role = 'admin' | 'task_manager' | 'employee'

interface NavItem {
  label: string
  href:  string
  icon:  React.ElementType
  adminOnly?: boolean
  managerOnly?: boolean
  bdmToo?: boolean        // also the Business Development Manager (bdm_v1.sql)
  priceEditors?: boolean   // CEO, or staff the CEO gave price-list access
  ceoOnly?: boolean        // the CEO, not a Super Admin (super_admin_v1.sql)
  chatViewers?: boolean    // CEO, admin manager, Sr Admin Manager (website_chat_v1.sql)
  invoiceToo?: boolean     // also staff the CEO gave invoice access (invoice_access_v1.sql)
  dpr?: boolean            // staff who write daily reports, and their reviewers (dpr_v1.sql)
  roleWork?: boolean       // key-role checklists, their reviewers and the CEO (role_work_v1.sql)
  marginViewers?: boolean  // the CEO, or staff with "prices and margin" access (jobcost_v1.sql)
}

const NAV_ITEMS: NavItem[] = [
  { label: 'Dashboard',        href: '/staff/dashboard',      icon: LayoutDashboard },
  { label: 'My Tasks',         href: '/staff/tasks',          icon: CheckSquare },
  { label: 'Attendance',       href: '/staff/attendance',     icon: MapPin },
  { label: 'Daily Report',     href: '/staff/daily-report',   icon: NotebookPen,  dpr: true },
  { label: 'Role Checklist',   href: '/staff/role-work',      icon: ClipboardCheck, roleWork: true },
  { label: 'Quotations',       href: '/staff/quotations',     icon: ClipboardList },
  { label: 'Projects & Milestones', href: '/staff/projects',  icon: Briefcase },
  { label: 'Job Cards',        href: '/staff/job-cards',      icon: FileText },
  { label: 'Service & AMC',    href: '/staff/service',        icon: Wrench },
  { label: 'Weekly planning',  href: '/staff/planning',       icon: CalendarCheck },
  { label: 'Quality',          href: '/staff/quality',        icon: ShieldCheck },
  { label: 'Improve',          href: '/staff/improve',        icon: Lightbulb },
  { label: 'Leave',            href: '/staff/leave',          icon: Calendar },
  // CEO and admin manager
  { label: 'Control room',     href: '/staff/control',        icon: Gauge,        managerOnly: true },
  { label: 'Website chats',    href: '/staff/website-chats',  icon: MessageCircle, chatViewers: true },
  { label: 'Sales insights',   href: '/staff/insights',       icon: TrendingUp,   managerOnly: true, bdmToo: true },
  { label: 'Pipeline review',  href: '/staff/pipeline',       icon: LineChart,    managerOnly: true, bdmToo: true },
  { label: 'Money & subsidy',  href: '/staff/money',          icon: IndianRupee,  managerOnly: true },
  { label: 'Job costing',      href: '/staff/costing',        icon: Calculator,   marginViewers: true },
  { label: 'Invoices & GST',   href: '/staff/invoices',       icon: Receipt,      managerOnly: true, invoiceToo: true },
  { label: 'Referrals & groups', href: '/staff/growth',       icon: Gift,         managerOnly: true },
  // Manager/Admin extras
  { label: 'Admin Dashboard',  href: '/staff/admin',          icon: BarChart3,    adminOnly: true },
  { label: 'User Management',  href: '/staff/admin/users',    icon: UserCheck,    adminOnly: true },
  { label: 'All Projects',     href: '/staff/admin/projects',          icon: ClipboardList, adminOnly: true },
  { label: 'Price List',       href: '/staff/price-list',              icon: Settings,      priceEditors: true },
  { label: 'Pricing Settings', href: '/staff/admin/pricing',           icon: Settings,      adminOnly: true },
  { label: 'Reports',          href: '/staff/admin/reports',           icon: BarChart3,     adminOnly: true },
  { label: 'Business rules',   href: '/staff/admin/rules',             icon: SlidersHorizontal, adminOnly: true },
  { label: 'Super Admin activity', href: '/staff/admin/super-activity', icon: ShieldCheck,   ceoOnly: true },
]

export default function Sidebar() {
  const pathname = usePathname()
  const router   = useRouter()
  const supabase = createClient()

  const [collapsed,  setCollapsed]  = useState(false)
  const [mobileOpen, setMobileOpen] = useState(false)
  const [rolePeople, setRolePeople] = useState<Record<string, string> | null>(null)
  const [profile,    setProfile]    = useState<{ id?: string; full_name: string; role: Role; designation?: string; price_access?: string | null; avatar_url?: string | null; super_admin?: boolean; allocation_level?: string | null; invoice_access?: boolean; dpr_required?: boolean | null; dpr_reviews?: boolean | null } | null>(null)

  useEffect(() => {
    supabase.auth.getUser().then(({ data: { user } }) => {
      if (!user) return
      supabase.from('business_settings').select('data').eq('key', 'role_work').maybeSingle()
        .then(({ data }) => setRolePeople(((data?.data as { people?: Record<string, string> } | null)?.people) ?? {}))
      supabase.from('profiles').select('*').eq('id', user.id).single()
        .then(({ data }) => { if (data) setProfile(data as { id?: string; full_name: string; role: Role; designation?: string; price_access?: string | null; avatar_url?: string | null; super_admin?: boolean; allocation_level?: string | null; invoice_access?: boolean; dpr_required?: boolean | null; dpr_reviews?: boolean | null }) })
    })
  }, [])
  useEffect(() => {
    const on = (e: Event) => setProfile(p => p ? { ...p, avatar_url: (e as CustomEvent<string | null>).detail } : p)
    window.addEventListener(PHOTO_EVENT, on)
    return () => window.removeEventListener(PHOTO_EVENT, on)
  }, [])

  const handleSignOut = async () => {
    await supabase.auth.signOut()
    router.push('/staff/login')
    router.refresh()
  }

  const role: Role = profile?.role ?? 'employee'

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
    pathname === href || (href !== '/staff/dashboard' && href !== '/staff/admin' && pathname.startsWith(href + '/'))

  const sidebarContent = (
    <div className={`flex flex-col h-full bg-slate-900 text-white transition-all duration-300 ${collapsed ? 'w-16' : 'w-64'}`}>
      {/* Logo / Brand */}
      <div className={`flex items-center gap-3 px-4 py-4 border-b border-slate-700/50 bg-white ${collapsed ? 'justify-center' : ''}`}>
        {collapsed ? (
          <Image src="/logo.png" alt="Greenergy" width={32} height={32} className="rounded" />
        ) : (
          <Image src="/logo.png" alt="Greenergy Solar Solutions" width={130} height={55} />
        )}
      </div>

      {/* Collapse toggle (desktop) */}
      <button
        onClick={() => setCollapsed(!collapsed)}
        className="hidden lg:flex items-center justify-center absolute -right-3 top-16 w-6 h-6 bg-slate-700 border border-slate-600 rounded-full text-slate-300 hover:text-white hover:bg-slate-600 transition z-10"
        style={{ position: 'absolute', right: collapsed ? -12 : -12 }}
      >
        {collapsed ? <ChevronRight size={12} /> : <ChevronLeft size={12} />}
      </button>

      {/* Navigation */}
      <nav className="flex-1 overflow-y-auto py-4 px-2 space-y-0.5">
        {visibleItems.map(item => {
          const Icon   = item.icon
          const active = isActive(item.href)
          return (
            <Link
              key={item.href}
              href={item.href}
              onClick={() => setMobileOpen(false)}
              className={`flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-all duration-150 group
                ${active
                  ? 'bg-green-600 text-white shadow-lg shadow-green-900/30'
                  : 'text-slate-400 hover:text-white hover:bg-slate-800'
                }`}
              title={collapsed ? item.label : undefined}
            >
              <Icon size={18} className="shrink-0" />
              {!collapsed && <span className="truncate">{item.label}</span>}
            </Link>
          )
        })}
      </nav>

      {/* User info + sign out */}
      <div className="border-t border-slate-700/50 p-3">
        {!collapsed && profile && (
          <Link href="/staff/profile" onClick={() => setMobileOpen(false)} className="flex items-center gap-3 mb-3 px-1 rounded-lg hover:bg-slate-800 py-1">
            <Avatar name={profile.full_name} url={profile.avatar_url} size={36} />
            <div className="overflow-hidden">
              <p className="text-white text-xs font-semibold truncate">{profile.full_name}</p>
              <p className="text-slate-400 text-[10px]">{profile.role === 'admin' ? (profile.super_admin ? 'Super Admin' : 'CEO') : profile.role === 'task_manager' ? 'Admin manager' : (profile.designation || 'Staff')}</p>
            </div>
          </Link>
        )}
        <button
          onClick={handleSignOut}
          className={`flex items-center gap-3 w-full px-3 py-2 rounded-lg text-sm text-slate-400 hover:text-red-400 hover:bg-slate-800 transition ${collapsed ? 'justify-center' : ''}`}
          title={collapsed ? 'Sign Out' : undefined}
        >
          <LogOut size={16} className="shrink-0" />
          {!collapsed && <span>Sign Out</span>}
        </button>
      </div>
    </div>
  )

  return (
    <>
      {/* Desktop sidebar */}
      <div className="hidden lg:block h-screen sticky top-0 relative">
        {sidebarContent}
      </div>

      {/* Mobile hamburger */}
      <button
        onClick={() => setMobileOpen(true)}
        className="lg:hidden fixed top-4 left-4 z-40 w-10 h-10 bg-slate-900 rounded-lg flex items-center justify-center text-white shadow-lg"
      >
        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" />
        </svg>
      </button>

      {/* Mobile sidebar overlay */}
      {mobileOpen && (
        <div className="lg:hidden fixed inset-0 z-50 flex">
          <div className="relative flex">
            {sidebarContent}
          </div>
          <div className="flex-1 bg-black/60 backdrop-blur-sm" onClick={() => setMobileOpen(false)} />
        </div>
      )}
    </>
  )
}
