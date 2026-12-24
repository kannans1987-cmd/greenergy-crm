'use client'

import { useCallback, useEffect, useRef, useState, useTransition } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { format } from 'date-fns'
import { RefreshCw } from 'lucide-react'
import { AUTO_REFRESH_EVENT, type AutoRefreshDetail } from '@/lib/auto-refresh'
import { useI18n } from '@/lib/i18n'

const AUTH_PAGES = ['/staff/login', '/staff/register', '/staff/forgot-password', '/staff/reset-password']

const REFRESH_EVERY_MS = 5 * 60 * 1000
// focus and visibilitychange fire together when a tab regains focus
const MIN_GAP_MS = 2_000
// a refresh held back by unsaved input is retried this often
const HELD_RETRY_MS = 30_000

type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement

const NOT_INPUT = new Set(['hidden', 'button', 'submit', 'reset', 'image', 'file', 'search'])

function snapshot(el: Field) {
  return el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio') ? String(el.checked) : el.value
}

/**
 * Keeps CRM data fresh without a full page reload: every 5 minutes, and as
 * soon as the tab regains focus, it calls router.refresh() (server-rendered
 * pages) and fires AUTO_REFRESH_EVENT (pages that load in the browser, via
 * useAutoRefresh). Shows a small "Last updated" time.
 *
 * Never loses unsaved input: when someone focuses a field we note its value,
 * and while any field still on screen differs from that, refreshes are held
 * (shown as "paused") and retried every 30 seconds. Submitting a form, or
 * closing the dialog the fields were in, or leaving the page releases it.
 * Add data-autorefresh-ignore to a field that shouldn't count.
 */
export default function AutoRefresh() {
  const router = useRouter()
  const { t, dfLocale } = useI18n()
  const pathname = usePathname()
  const [routerPending, startTransition] = useTransition()
  const [pagesLoading, setPagesLoading] = useState(false)
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null)
  const [heldAt, setHeldAt] = useState<number | null>(null)

  const fields = useRef(new Map<Field, string>())
  const lastRefreshAt = useRef(0)
  const refreshing = useRef(false)
  const off = AUTH_PAGES.some(p => pathname?.startsWith(p))

  const hasUnsavedInput = useCallback(() => {
    let dirty = false
    fields.current.forEach((start, el) => {
      if (!el.isConnected) fields.current.delete(el)
      else if (snapshot(el) !== start) dirty = true
    })
    return dirty
  }, [])

  const refresh = useCallback(() => {
    if (off || document.visibilityState === 'hidden') return
    if (hasUnsavedInput()) { setHeldAt(Date.now()); return }
    const now = Date.now()
    if (now - lastRefreshAt.current < MIN_GAP_MS) return
    lastRefreshAt.current = now
    setHeldAt(null)
    refreshing.current = true

    const waits: Promise<unknown>[] = []
    window.dispatchEvent(new CustomEvent<AutoRefreshDetail>(AUTO_REFRESH_EVENT, { detail: { waitFor: p => waits.push(p) } }))
    setPagesLoading(true)
    Promise.allSettled(waits).then(() => setPagesLoading(false))
    startTransition(() => router.refresh())
  }, [off, hasUnsavedInput, router])

  // A new page loads its own data fresh
  useEffect(() => {
    fields.current.clear()
    setHeldAt(null)
    lastRefreshAt.current = Date.now()
    setLastUpdated(new Date())
  }, [pathname])

  useEffect(() => {
    if (refreshing.current && !routerPending && !pagesLoading) {
      refreshing.current = false
      setLastUpdated(new Date())
    }
  }, [routerPending, pagesLoading])

  // Restarts after every refresh: always 5 minutes since the data on screen
  useEffect(() => {
    if (off || !lastUpdated) return
    const t = setTimeout(refresh, heldAt ? HELD_RETRY_MS : REFRESH_EVERY_MS)
    return () => clearTimeout(t)
  }, [off, lastUpdated, heldAt, refresh])

  useEffect(() => {
    const onFocus = () => refresh()
    const onVisible = () => { if (document.visibilityState === 'visible') refresh() }
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [refresh])

  useEffect(() => {
    const onFocusIn = (e: FocusEvent) => {
      const el = e.target
      if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement)) return
      if (el instanceof HTMLInputElement && NOT_INPUT.has(el.type)) return
      if (el.closest('[data-autorefresh-ignore]') || fields.current.has(el)) return
      fields.current.set(el, snapshot(el))
    }
    const onSubmit = (e: Event) => {
      const form = e.target
      if (!(form instanceof HTMLFormElement)) return
      fields.current.forEach((_, el) => { if (form.contains(el)) fields.current.delete(el) })
    }
    document.addEventListener('focusin', onFocusIn, true)
    document.addEventListener('submit', onSubmit, true)
    return () => {
      document.removeEventListener('focusin', onFocusIn, true)
      document.removeEventListener('submit', onSubmit, true)
    }
  }, [])

  // Rendered after mount only, so server and browser HTML match
  if (off || !lastUpdated) return null
  const busy = routerPending || pagesLoading
  const held = heldAt !== null && !busy

  return (
    <div
      data-testid="last-updated"
      title={held ? t('Auto-refresh is paused while you have unsaved changes') : t('Refreshes every 5 minutes and when you come back to this tab')}
      className="fixed right-3 bottom-[calc(4.25rem+env(safe-area-inset-bottom))] lg:bottom-3 z-30 pointer-events-auto select-none inline-flex items-center gap-1.5 rounded-full border border-slate-200/70 bg-white/85 backdrop-blur px-2.5 py-1 text-[11px] text-slate-500 shadow-sm print:hidden"
    >
      <RefreshCw size={11} className={busy ? 'animate-spin text-emerald-600' : 'text-slate-400'} />
      {busy ? t('Refreshing…') : t('Last updated {time}', { time: format(lastUpdated, 'h:mm a', { locale: dfLocale }) })}
      {held && <span className="text-amber-600">· {t('paused (unsaved changes)')}</span>}
    </div>
  )
}
