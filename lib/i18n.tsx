'use client'

// English / Tamil for the staff portal.
// The English text in the code is the key: t('Clock in') shows the Tamil from lib/i18n/ta.ts, or the
// English itself when there is no Tamil for it yet, so nothing ever shows blank. {name} in the text is
// filled from vars: t('{n} days', { n: 3 }).
// The choice is kept in the crm_lang cookie (so the server renders the right language, no flash) and on
// the person's profile (profiles.language, language_v1.sql) so it follows them to other devices.
// Only the portal's own words are translated. What staff type, customer documents and emails stay as they are.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { ta as dfTa, enIN as dfEn } from 'date-fns/locale'
import type { Locale } from 'date-fns'
import { createClient } from '@/lib/supabase/client'
import { TA, TA_PATTERNS } from '@/lib/i18n/ta'
import { LANG_COOKIE, isLang, type Lang } from '@/lib/i18n/lang'

export { LANG_COOKIE, isLang, type Lang }
export type Vars = Record<string, string | number>
export type T = (text: string, vars?: Vars) => string

const PENDING = 'crm_lang_pending'   // chosen on the sign-in page, saved to the account after sign-in
const missing = new Set<string>()

const fill = (s: string, vars?: Vars) => vars ? s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m)) : s

// English keys write plurals as "day(s)": after filling, "1 day(s)" → "1 day", "3 day(s)" → "3 days"
const plural = (s: string) => s.includes('(s)') ? s.replace(/(\d+(?:\.\d+)?)(\D*?)\(s\)/g, (_, n, mid) => `${n}${mid}${Number(n) === 1 ? '' : 's'}`) : s

export function translate(lang: Lang, text: string, vars?: Vars): string {
  if (lang === 'en' || !text) return plural(fill(text, vars))
  const hit = TA[text]
  if (hit !== undefined) return fill(hit, vars)
  // messages with names or numbers in them (mostly from the database)
  for (const [re, out] of TA_PATTERNS) {
    if (re.test(text)) return text.replace(re, out)
  }
  if (process.env.NODE_ENV !== 'production' && typeof window !== 'undefined' && /[a-z]/i.test(text) && !missing.has(text)) {
    missing.add(text)
    ;(window as unknown as { __crmMissingTamil?: string[] }).__crmMissingTamil = Array.from(missing)
  }
  return plural(fill(text, vars))
}

export const intlLocale = (lang: Lang) => (lang === 'ta' ? 'ta-IN' : 'en-IN')
export const dateFnsLocale = (lang: Lang): Locale => (lang === 'ta' ? dfTa : dfEn)

interface Ctx { lang: Lang; setLang: (l: Lang) => void }
const LangContext = createContext<Ctx>({ lang: 'en', setLang: () => {} })

function writeCookie(l: Lang) {
  document.cookie = `${LANG_COOKIE}=${l}; path=/; max-age=${60 * 60 * 24 * 365}; samesite=lax`
}

// The staff layout (server) reads who is signed in and their saved language and passes them in, so the
// browser makes no extra sign-in calls (extra auth calls at page start fought over Supabase's session lock).
//   userId: signed-in person, or null on the sign-in pages
//   saved:  profiles.language; null = not chosen yet; undefined = unknown (language_v1.sql not run yet)
export function LangProvider({ initial, userId, saved, children }: {
  initial: Lang; userId: string | null; saved?: Lang | null; children: React.ReactNode
}) {
  const router = useRouter()
  const [lang, setLangState] = useState<Lang>(initial)
  const langRef = useRef(lang)
  langRef.current = lang
  const userRef = useRef(userId)
  userRef.current = userId

  const apply = useCallback((l: Lang) => {
    if (l === langRef.current) return
    writeCookie(l)
    setLangState(l)
    router.refresh()   // server-rendered pages read the cookie
  }, [router])

  useEffect(() => { document.documentElement.lang = lang }, [lang])
  // This device remembers what the account says (another device may have changed it)
  useEffect(() => { writeCookie(langRef.current) }, [])

  // Once per signed-in person: save a choice made on the sign-in page, or the first choice, to the account
  const synced = useRef<string | null>(null)
  useEffect(() => {
    if (!userId || synced.current === userId || saved === undefined) return
    synced.current = userId
    let pending: string | null = null
    try { pending = sessionStorage.getItem(PENDING); sessionStorage.removeItem(PENDING) } catch { /* private mode */ }
    const want = isLang(pending) ? pending : saved === null ? langRef.current : null
    if (want && want !== saved) createClient().from('profiles').update({ language: want }).eq('id', userId).then(() => {})
  }, [userId, saved])

  const setLang = useCallback((l: Lang) => {
    apply(l)
    const id = userRef.current
    if (id) createClient().from('profiles').update({ language: l }).eq('id', id).then(() => {})
    else try { sessionStorage.setItem(PENDING, l) } catch { /* private mode */ }
  }, [apply])

  const value = useMemo(() => ({ lang, setLang }), [lang, setLang])
  return <LangContext.Provider value={value}>{children}</LangContext.Provider>
}

export const useLang = () => useContext(LangContext)

/** t('English text', vars) in the person's language */
export function useT(): T {
  const { lang } = useContext(LangContext)
  return useCallback((text: string, vars?: Vars) => translate(lang, text, vars), [lang])
}

/** Everything a page needs: t, the language, and locales for dates and numbers */
export function useI18n() {
  const { lang, setLang } = useContext(LangContext)
  const t = useCallback((text: string, vars?: Vars) => translate(lang, text, vars), [lang])
  return { t, lang, setLang, loc: intlLocale(lang), dfLocale: dateFnsLocale(lang) }
}
