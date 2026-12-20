'use client'

import { useState } from 'react'

// Letter avatars get a friendly gradient picked from the name, so the team is easy to tell apart
const FILLS = ['from-emerald-400 to-teal-600', 'from-sky-400 to-blue-600', 'from-violet-400 to-purple-600', 'from-amber-400 to-orange-600', 'from-pink-400 to-rose-600', 'from-cyan-400 to-sky-600', 'from-lime-400 to-green-600', 'from-indigo-400 to-violet-600']
const fillFor = (name?: string | null) => { let h = 0; for (const c of name ?? '') h = (h * 31 + c.charCodeAt(0)) >>> 0; return FILLS[h % FILLS.length] }

// A staff member's photo, or their first letter when there is none (or it fails to load)
export default function Avatar({ name, url, size = 32, className = '', square = false }: {
  name?: string | null; url?: string | null; size?: number; className?: string; square?: boolean
}) {
  const [broken, setBroken] = useState<string | null>(null)
  const shape = square ? 'rounded-2xl' : 'rounded-full'
  const style = { width: size, height: size, fontSize: Math.max(10, Math.round(size * 0.42)) }
  if (url && broken !== url) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img src={url} alt={name ? `Photo of ${name}` : 'Photo'} width={size} height={size} loading="lazy"
        onError={() => setBroken(url)} style={style}
        className={`${shape} object-cover bg-slate-100 shrink-0 ${className}`} />
    )
  }
  return (
    <div style={style} aria-hidden="true"
      className={`${shape} bg-gradient-to-br ${fillFor(name)} text-white font-bold flex items-center justify-center shrink-0 ${className}`}>
      {name?.trim()?.[0]?.toUpperCase() ?? 'U'}
    </div>
  )
}
