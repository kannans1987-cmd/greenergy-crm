// The staff menu: one place for every page's label, icon, colour and group.
// Used by the sidebar, the page header (icon tile) and the mobile tab bar.
// Colour classes are written out in full so Tailwind keeps them.
import {
  LayoutDashboard, ListTodo, Fingerprint, NotebookPen, ClipboardCheck, Palmtree,
  FileSignature, FolderKanban, HardHat, Wrench,
  CalendarCheck, ShieldCheck, Lightbulb,
  Gauge, MessagesSquare, TrendingUp, LineChart, BadgeIndianRupee, Calculator, Receipt, Gift,
  PieChart, UserCog, FolderOpen, Tags, BadgePercent, BarChart3, SlidersHorizontal, ShieldAlert,
  UserRound,
} from 'lucide-react'

export type NavGroup = 'work' | 'sales' | 'excellence' | 'manage' | 'admin'

export const GROUP_LABEL: Record<NavGroup, string> = {
  work:       'My work',
  sales:      'Sales & delivery',
  excellence: 'Plan & improve',
  manage:     'Management',
  admin:      'CEO & admin',
}

// soft: the tile at rest (dark sidebar); tile: the gradient when active / in the header
export interface Tone { soft: string; tile: string; text: string; ring: string }
const T = {
  emerald: { soft: 'bg-emerald-400/15 text-emerald-300', tile: 'from-emerald-400 to-green-600',  text: 'text-emerald-600', ring: 'shadow-emerald-500/40' },
  sky:     { soft: 'bg-sky-400/15 text-sky-300',         tile: 'from-sky-400 to-blue-600',       text: 'text-sky-600',     ring: 'shadow-sky-500/40' },
  teal:    { soft: 'bg-teal-400/15 text-teal-300',       tile: 'from-teal-400 to-cyan-600',      text: 'text-teal-600',    ring: 'shadow-teal-500/40' },
  amber:   { soft: 'bg-amber-400/15 text-amber-300',     tile: 'from-amber-400 to-orange-500',   text: 'text-amber-600',   ring: 'shadow-amber-500/40' },
  lime:    { soft: 'bg-lime-400/15 text-lime-300',       tile: 'from-lime-400 to-green-500',     text: 'text-lime-600',    ring: 'shadow-lime-500/40' },
  pink:    { soft: 'bg-pink-400/15 text-pink-300',       tile: 'from-pink-400 to-rose-500',      text: 'text-pink-600',    ring: 'shadow-pink-500/40' },
  violet:  { soft: 'bg-violet-400/15 text-violet-300',   tile: 'from-violet-400 to-purple-600',  text: 'text-violet-600',  ring: 'shadow-violet-500/40' },
  blue:    { soft: 'bg-blue-400/15 text-blue-300',       tile: 'from-blue-400 to-indigo-600',    text: 'text-blue-600',    ring: 'shadow-blue-500/40' },
  orange:  { soft: 'bg-orange-400/15 text-orange-300',   tile: 'from-orange-400 to-red-500',     text: 'text-orange-600',  ring: 'shadow-orange-500/40' },
  cyan:    { soft: 'bg-cyan-400/15 text-cyan-300',       tile: 'from-cyan-400 to-sky-600',       text: 'text-cyan-600',    ring: 'shadow-cyan-500/40' },
  indigo:  { soft: 'bg-indigo-400/15 text-indigo-300',   tile: 'from-indigo-400 to-violet-600',  text: 'text-indigo-600',  ring: 'shadow-indigo-500/40' },
  yellow:  { soft: 'bg-yellow-300/15 text-yellow-200',   tile: 'from-yellow-300 to-amber-500',   text: 'text-amber-500',   ring: 'shadow-yellow-500/40' },
  rose:    { soft: 'bg-rose-400/15 text-rose-300',       tile: 'from-rose-400 to-pink-600',      text: 'text-rose-600',    ring: 'shadow-rose-500/40' },
  green:   { soft: 'bg-green-400/15 text-green-300',     tile: 'from-green-400 to-emerald-600',  text: 'text-green-600',   ring: 'shadow-green-500/40' },
  slate:   { soft: 'bg-slate-300/15 text-slate-200',     tile: 'from-slate-500 to-slate-700',    text: 'text-slate-600',   ring: 'shadow-slate-500/40' },
  red:     { soft: 'bg-red-400/15 text-red-300',         tile: 'from-red-400 to-rose-600',       text: 'text-red-600',     ring: 'shadow-red-500/40' },
} satisfies Record<string, Tone>

export interface NavItem {
  label: string
  short?: string          // mobile tab bar label
  href:  string
  icon:  React.ElementType
  tone:  Tone
  group: NavGroup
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

export const NAV_ITEMS: NavItem[] = [
  { label: 'Dashboard',        short: 'Home',   href: '/staff/dashboard',    icon: LayoutDashboard, tone: T.emerald, group: 'work' },
  { label: 'My Tasks',         short: 'Tasks',  href: '/staff/tasks',        icon: ListTodo,        tone: T.sky,     group: 'work' },
  { label: 'Attendance',       short: 'Attend', href: '/staff/attendance',   icon: Fingerprint,     tone: T.teal,    group: 'work' },
  { label: 'Daily Report',     href: '/staff/daily-report', icon: NotebookPen,    tone: T.amber,  group: 'work', dpr: true },
  { label: 'Role Checklist',   href: '/staff/role-work',    icon: ClipboardCheck, tone: T.lime,   group: 'work', roleWork: true },
  { label: 'Leave',            short: 'Leave',  href: '/staff/leave',        icon: Palmtree,        tone: T.pink,    group: 'work' },

  { label: 'Quotations',       href: '/staff/quotations',   icon: FileSignature,  tone: T.violet, group: 'sales' },
  { label: 'Projects & Milestones', href: '/staff/projects', icon: FolderKanban,  tone: T.blue,   group: 'sales' },
  { label: 'Job Cards',        href: '/staff/job-cards',    icon: HardHat,        tone: T.orange, group: 'sales' },
  { label: 'Service & AMC',    href: '/staff/service',      icon: Wrench,         tone: T.cyan,   group: 'sales' },

  { label: 'Weekly planning',  href: '/staff/planning',     icon: CalendarCheck,  tone: T.indigo,  group: 'excellence' },
  { label: 'Quality',          href: '/staff/quality',      icon: ShieldCheck,    tone: T.emerald, group: 'excellence' },
  { label: 'Improve',          href: '/staff/improve',      icon: Lightbulb,      tone: T.yellow,  group: 'excellence' },

  // CEO and admin manager
  { label: 'Control room',     href: '/staff/control',       icon: Gauge,            tone: T.rose,   group: 'manage', managerOnly: true },
  { label: 'Website chats',    href: '/staff/website-chats', icon: MessagesSquare,   tone: T.sky,    group: 'manage', chatViewers: true },
  { label: 'Sales insights',   href: '/staff/insights',      icon: TrendingUp,       tone: T.green,  group: 'manage', managerOnly: true, bdmToo: true },
  { label: 'Pipeline review',  href: '/staff/pipeline',      icon: LineChart,        tone: T.violet, group: 'manage', managerOnly: true, bdmToo: true },
  { label: 'Money & subsidy',  href: '/staff/money',         icon: BadgeIndianRupee, tone: T.amber,  group: 'manage', managerOnly: true },
  { label: 'Job costing',      href: '/staff/costing',       icon: Calculator,       tone: T.teal,   group: 'manage', marginViewers: true },
  { label: 'Invoices & GST',   href: '/staff/invoices',      icon: Receipt,          tone: T.orange, group: 'manage', managerOnly: true, invoiceToo: true },
  { label: 'Referrals & groups', href: '/staff/growth',      icon: Gift,             tone: T.pink,   group: 'manage', managerOnly: true },

  // CEO / Super Admin
  { label: 'Admin Dashboard',  href: '/staff/admin',                icon: PieChart,          tone: T.blue,    group: 'admin', adminOnly: true },
  { label: 'User Management',  href: '/staff/admin/users',          icon: UserCog,           tone: T.indigo,  group: 'admin', adminOnly: true },
  { label: 'All Projects',     href: '/staff/admin/projects',       icon: FolderOpen,        tone: T.cyan,    group: 'admin', adminOnly: true },
  { label: 'Price List',       href: '/staff/price-list',           icon: Tags,              tone: T.amber,   group: 'admin', priceEditors: true },
  { label: 'Pricing Settings', href: '/staff/admin/pricing',        icon: BadgePercent,      tone: T.lime,    group: 'admin', adminOnly: true },
  { label: 'Reports',          href: '/staff/admin/reports',        icon: BarChart3,         tone: T.emerald, group: 'admin', adminOnly: true },
  { label: 'Business rules',   href: '/staff/admin/rules',          icon: SlidersHorizontal, tone: T.slate,   group: 'admin', adminOnly: true },
  { label: 'Super Admin activity', href: '/staff/admin/super-activity', icon: ShieldAlert,   tone: T.red,     group: 'admin', ceoOnly: true },
]

// Pages that are not in the menu but still get a header tile
const EXTRA: NavItem[] = [
  { label: 'My profile', href: '/staff/profile',  icon: UserRound, tone: T.emerald, group: 'work' },
  { label: 'Receipts',   href: '/staff/receipts', icon: Receipt,   tone: T.orange,  group: 'manage' },
]

// The menu entry a path belongs to (longest matching href wins)
export function navFor(pathname: string | null | undefined): NavItem | null {
  if (!pathname) return null
  let best: NavItem | null = null
  for (const it of [...NAV_ITEMS, ...EXTRA]) {
    if (pathname === it.href || pathname.startsWith(it.href + '/')) {
      if (!best || it.href.length > best.href.length) best = it
    }
  }
  return best
}
