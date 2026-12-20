import Sidebar from '@/components/staff/Sidebar'
import TargetBanner from '@/components/staff/TargetBanner'

export default function StaffLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="staff-shell flex min-h-screen">
      <Sidebar />
      <main className="flex-1 overflow-x-hidden min-w-0">
        <TargetBanner />
        {children}
      </main>
    </div>
  )
}
