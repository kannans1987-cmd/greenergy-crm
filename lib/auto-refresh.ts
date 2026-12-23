'use client'

import { useEffect, useRef } from 'react'

// Fired by components/staff/AutoRefresh every 5 minutes and when the tab
// regains focus. Pages that load their data in the browser subscribe with
// useAutoRefresh(load); server-rendered pages are covered by router.refresh().
export const AUTO_REFRESH_EVENT = 'crm:auto-refresh'

export interface AutoRefreshDetail {
  waitFor: (p: Promise<unknown>) => void
}

/**
 * Re-runs `load` (the page's existing loader) on each auto-refresh, in place:
 * no spinner, no remount, so filters, open tabs and scroll position stay put.
 * AutoRefresh holds refreshes back while someone has unsaved input, so a
 * loader that resets form state never wipes what they typed.
 */
export function useAutoRefresh(load: () => unknown) {
  const ref = useRef(load)
  useEffect(() => { ref.current = load })

  useEffect(() => {
    const on = (e: Event) => {
      const run = Promise.resolve().then(() => ref.current())
        .catch(err => console.error('Auto-refresh failed', err))
      ;(e as CustomEvent<AutoRefreshDetail>).detail?.waitFor(run)
    }
    window.addEventListener(AUTO_REFRESH_EVENT, on)
    return () => window.removeEventListener(AUTO_REFRESH_EVENT, on)
  }, [])
}
