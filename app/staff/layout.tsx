import { cookies } from 'next/headers'
import Sidebar from '@/components/staff/Sidebar'
import TargetBanner from '@/components/staff/TargetBanner'
import AutoRefresh from '@/components/staff/AutoRefresh'
import GuideWidget from '@/components/staff/GuideWidget'
import { LangProvider } from '@/lib/i18n'
import { LANG_COOKIE, isLang, type Lang } from '@/lib/i18n/lang'
import { createClient } from '@/lib/supabase/server'

export default async function StaffLayout({ children }: { children: React.ReactNode }) {
  // English / Tamil (lib/i18n.tsx). Read here so the first paint is already in the right language:
  // the language saved on the account (language_v1.sql) wins, else this device's cookie.
  const cookieLang = cookies().get(LANG_COOKIE)?.value
  let userId: string | null = null
  let saved: Lang | null | undefined
  try {
    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (user) {
      userId = user.id
      const { data, error } = await supabase.from('profiles').select('language').eq('id', user.id).maybeSingle()
      if (!error && data) saved = isLang((data as { language?: unknown }).language) ? (data as { language: Lang }).language : null
    }
  } catch { /* signed out, or the database is unreachable: the cookie decides */ }
  const initial: Lang = saved ?? (isLang(cookieLang) ? cookieLang : 'en')

  return (
    <LangProvider initial={initial} userId={userId} saved={saved}>
      {/* translate="no": the portal translates itself; stop Chrome / Google Translate re-translating it */}
      <div className="staff-shell notranslate flex min-h-screen" translate="no">
        <Sidebar />
        <main className="flex-1 overflow-x-hidden min-w-0">
          <TargetBanner />
          {children}
        </main>
        <AutoRefresh />
        <GuideWidget />
      </div>
    </LangProvider>
  )
}
