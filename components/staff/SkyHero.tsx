'use client'

// Dashboard welcome card with a live sky: rising sun with clouds in the
// morning, bright sun at noon, sunset colours, and the real moon phase
// with stars after 6 PM. Sun height follows the season, and clouds / rain /
// mist / lightning follow the current weather.
// Preview any look with ?sky=dawn|morning|noon|afternoon|dusk|twilight|night
// and &weather=clear|partly|cloudy|fog|drizzle|rain|storm

import { useEffect, useId, useState, type ReactNode } from 'react'
import { useT } from '@/lib/i18n'
import {
  Sunrise, Sun, Sunset, Moon, MoonStar, CloudSun, CloudMoon, Cloud, Cloudy,
  CloudFog, CloudDrizzle, CloudRain, CloudLightning, Leaf, type LucideIcon,
} from 'lucide-react'
import {
  computeSky, fmtClock, loadWeather, weatherFromCode,
  type Sky, type SkyPhase, type Weather, type WeatherKind,
} from '@/lib/sky'

const GRAD: Record<SkyPhase, string> = {
  dawn:      'bg-gradient-to-t from-amber-300 via-rose-400 to-indigo-600',
  morning:   'bg-gradient-to-t from-sky-200 via-sky-400 to-blue-600',
  noon:      'bg-gradient-to-t from-sky-300 via-sky-500 to-blue-700',
  afternoon: 'bg-gradient-to-t from-amber-200 via-sky-500 to-blue-700',
  dusk:      'bg-gradient-to-t from-orange-400 via-pink-600 to-indigo-800',
  twilight:  'bg-gradient-to-t from-orange-400/80 via-purple-800 to-slate-900',
  night:     'bg-gradient-to-t from-indigo-900 via-slate-900 to-slate-950',
}

const DIM: Partial<Record<WeatherKind, string>> = {
  cloudy: 'bg-slate-500/30', fog: 'bg-slate-300/25', drizzle: 'bg-slate-600/35',
  rain: 'bg-slate-700/45', storm: 'bg-slate-900/55',
}

const PHASE_ICON: Record<SkyPhase, LucideIcon> = {
  dawn: Sunrise, morning: Sun, noon: Sun, afternoon: Sun, dusk: Sunset, twilight: MoonStar, night: Moon,
}

function weatherIcon(k: WeatherKind, day: boolean): LucideIcon {
  return k === 'storm' ? CloudLightning : k === 'rain' ? CloudRain : k === 'drizzle' ? CloudDrizzle
    : k === 'fog' ? CloudFog : k === 'cloudy' ? Cloudy : k === 'partly' ? (day ? CloudSun : CloudMoon)
    : day ? Sun : Moon
}

// fixed star field (same every time)
const STARS = (() => {
  let s = 7
  const r = () => (s = (s * 16807) % 2147483647) / 2147483647
  return Array.from({ length: 46 }, () => ({ x: r() * 100, y: r() * 82, size: r() < 0.15 ? 2.5 : r() < 0.5 ? 1.6 : 1.1, d: 2 + r() * 4, delay: r() * 4 }))
})()

const CLOUD_SPOTS = [
  { top: 6,  left: 42, w: 104, d: 42 },
  { top: 24, left: 80, w: 150, d: 55 },
  { top: 6,  left: 68, w: 96,  d: 60 },
  { top: 34, left: 60, w: 112, d: 48 },
  { top: 12, left: 92, w: 104, d: 38 },
  { top: 30, left: 38, w: 84,  d: 66 },
]

const DROPS = Array.from({ length: 44 }, (_, i) => ({ left: (i * 37) % 100 + (i % 3) * 0.7, d: 0.6 + ((i * 13) % 7) / 10, delay: ((i * 29) % 20) / 10 }))

function CloudShape({ className = '', style }: { className?: string; style?: React.CSSProperties }) {
  return (
    <svg viewBox="0 0 120 60" className={className} style={style} aria-hidden="true">
      <path fill="currentColor" d="M28 52h70c10 0 18-7 18-16s-8-16-18-16c-1 0-2 0-3 .2C92 10 83 3 72 3c-9 0-17 5-21 13-2-1-5-1.5-7-1.5-9 0-16 6.5-17 15C18 30 10 36 10 42c0 6 8 10 18 10z" />
    </svg>
  )
}

function MoonDisc({ lit, waxing, size }: { lit: number; waxing: boolean; size: number }) {
  const id = useId().replace(/:/g, '')
  const r = 24, c = 28
  const rx = Math.abs(1 - 2 * lit) * r
  const gibbous = lit > 0.5
  // lit limb on the right while waxing, left while waning (as seen from India)
  const limb = waxing ? `M${c} ${c - r} A${r} ${r} 0 0 1 ${c} ${c + r}` : `M${c} ${c - r} A${r} ${r} 0 0 0 ${c} ${c + r}`
  const sweep = waxing ? (gibbous ? 1 : 0) : (gibbous ? 0 : 1)
  const d = `${limb} A${rx} ${r} 0 0 ${sweep} ${c} ${c - r} Z`
  return (
    <svg width={size} height={size} viewBox="0 0 56 56" aria-hidden="true">
      <defs><clipPath id={`m${id}`}><path d={d} /></clipPath></defs>
      <circle cx={c} cy={c} r={r} fill="#ffffff" fillOpacity="0.07" stroke="#ffffff" strokeOpacity="0.12" />
      {lit > 0.01 && (
        <g clipPath={`url(#m${id})`}>
          <circle cx={c} cy={c} r={r} fill="#fef9c3" />
          <circle cx={20} cy={20} r={5} fill="#e7e5e4" fillOpacity="0.55" />
          <circle cx={35} cy={33} r={6.5} fill="#e7e5e4" fillOpacity="0.45" />
          <circle cx={24} cy={38} r={3.5} fill="#e7e5e4" fillOpacity="0.5" />
          <circle cx={38} cy={18} r={3} fill="#e7e5e4" fillOpacity="0.45" />
        </g>)}
    </svg>
  )
}

function SolarFarm({ night }: { night: boolean }) {
  // a gentle hill with a row of solar panels on the horizon
  return (
    <svg viewBox="0 0 400 46" preserveAspectRatio="xMaxYMax meet" aria-hidden="true"
      className={`pointer-events-none absolute bottom-0 right-0 w-[70%] sm:w-[52%] ${night ? 'text-black/45' : 'text-black/20'}`}>
      <path fill="currentColor" d="M0 46 C70 30 140 26 220 30 S350 22 400 26 V46 Z" />
      {[150, 196, 242, 288, 334].map((x, i) => (
        <g key={x} fill="currentColor">
          <polygon points={`${x},${24 - (i % 2)} ${x + 34},${17 - (i % 2)} ${x + 38},${21 - (i % 2)} ${x + 4},${28 - (i % 2)}`} />
          <rect x={x + 17} y={22} width="2" height="9" />
        </g>
      ))}
    </svg>
  )
}

export type SkyInfo = { GreetIcon: LucideIcon; chips: ReactNode; sky: Sky; weather: Weather | null }

export default function SkyHero({ children, className = '' }: { children: (info: SkyInfo) => ReactNode; className?: string }) {
  const t = useT()
  const [override, setOverride] = useState<{ sky: SkyPhase | null; weather: WeatherKind | null }>({ sky: null, weather: null })
  const [now, setNow] = useState(() => new Date())
  const [weather, setWeather] = useState<Weather | null>(null)

  useEffect(() => {
    const q = new URLSearchParams(window.location.search)
    const sk = q.get('sky') as SkyPhase | null
    const wk = q.get('weather') as WeatherKind | null
    setOverride({ sky: sk && sk in GRAD ? sk : null, weather: wk && ['clear', 'partly', 'cloudy', 'fog', 'drizzle', 'rain', 'storm'].includes(wk) ? wk : null })
    let alive = true
    const pull = () => loadWeather().then(w => { if (alive && w) setWeather(w) })
    pull()
    const tick = setInterval(() => setNow(new Date()), 60000)
    const wx = setInterval(pull, 20 * 60000)
    return () => { alive = false; clearInterval(tick); clearInterval(wx) }
  }, [])

  const sky = computeSky(now, override.sky)
  const w: Weather | null = override.weather
    ? { ...weatherFromCode({ clear: 0, partly: 2, cloudy: 3, fog: 45, drizzle: 53, rain: 63, storm: 95 }[override.weather], null, weather?.temp ?? null) }
    : weather
  const kind: WeatherKind = w?.kind ?? (sky.season.key === 'nemonsoon' || sky.season.key === 'swmonsoon' ? 'partly' : 'clear')
  const day = sky.sun !== null
  const night = !day
  const wet = kind === 'rain' || kind === 'drizzle' || kind === 'storm'
  const overcast = wet || kind === 'cloudy' || kind === 'fog'

  // how many clouds: weather first; mornings always get a few drifting past the sun
  let nClouds = kind === 'clear' ? 1 : kind === 'partly' ? 3 : 5
  if ((sky.phase === 'dawn' || sky.phase === 'morning') && nClouds < 3) nClouds = 3
  if (night && kind === 'clear') nClouds = 0
  const cloudTone =
    wet ? 'text-slate-300/85' : kind === 'cloudy' || kind === 'fog' ? 'text-slate-100/80'
    : night ? 'text-slate-300/20' : sky.phase === 'dawn' || sky.phase === 'dusk' ? 'text-rose-100/80'
    : sky.phase === 'twilight' ? 'text-purple-200/30' : 'text-white/90'

  const sunLook =
    sky.phase === 'dawn' ? { core: 'from-amber-100 to-orange-400', glow: 'bg-orange-300/60', size: 'w-16 h-16 sm:w-20 sm:h-20', rays: false }
    : sky.phase === 'dusk' ? { core: 'from-amber-200 to-red-500', glow: 'bg-orange-400/60', size: 'w-16 h-16 sm:w-20 sm:h-20', rays: false }
    : sky.phase === 'noon' ? { core: 'from-white to-yellow-200', glow: 'bg-yellow-100/70', size: 'w-12 h-12 sm:w-14 sm:h-14', rays: true }
    : sky.phase === 'afternoon' ? { core: 'from-yellow-50 to-amber-300', glow: 'bg-amber-200/60', size: 'w-12 h-12 sm:w-16 sm:h-16', rays: true }
    : { core: 'from-yellow-50 to-amber-300', glow: 'bg-yellow-200/60', size: 'w-12 h-12 sm:w-16 sm:h-16', rays: true }
  // summer sun is fiercer, winter sun softer
  const sunBoost = sky.season.key === 'summer' ? 'scale-110' : sky.season.key === 'winter' ? 'scale-95' : ''

  const GreetIcon = PHASE_ICON[sky.phase]
  const WIcon = weatherIcon(kind, day)
  const chipCls = 'inline-flex items-center gap-1.5 text-[11px] font-semibold rounded-full px-2.5 py-1 bg-white/15 backdrop-blur-sm'
  const moonNote = sky.moon
    ? !sky.moon.up
      ? t('Moon rises {time}', { time: fmtClock(sky.moon.rises) })
      : sky.moon.name.includes('(')
        ? t(sky.moon.name)
        : `${t(sky.moon.name)} · ${Math.round(sky.moon.lit * 100)}%`
    : null
  const lunarDay =
    sky.fullMoonIn < 0.6 || sky.fullMoonIn > 28.9 ? t('Pournami today')
    : sky.newMoonIn < 0.6 || sky.newMoonIn > 28.9 ? t('Amavasai today')
    : sky.fullMoonIn <= 5 ? t('Pournami in {n} day(s)', { n: Math.ceil(sky.fullMoonIn) })
    : sky.newMoonIn <= 5 ? t('Amavasai in {n} day(s)', { n: Math.ceil(sky.newMoonIn) })
    : null

  const chips = (
    <>
      <span className={chipCls} title={w ? `${t('Weather now')}${w.cloud != null ? ` · ${t('{n}% cloud', { n: w.cloud })}` : ''}` : t('Weather not available right now')}>
        <WIcon size={12} /> {w?.temp != null ? `${w.temp}°C · ` : ''}{t(w?.label ?? (night ? 'Night sky' : 'Sky'))}
      </span>
      {day && (
        <span className={chipCls} title={`${t('Sunrise')} ${fmtClock(sky.sunrise)} · ${t('Sunset')} ${fmtClock(sky.sunset)}`}>
          {sky.phase === 'dawn' ? <><Sunrise size={12} /> {t('Sunrise')} {fmtClock(sky.sunrise)}</> : <><Sunset size={12} /> {t('Sunset')} {fmtClock(sky.sunset)}</>}
        </span>)}
      {moonNote && <span className={chipCls}><MoonStar size={12} /> {moonNote}</span>}
      {night && lunarDay && !moonNote?.includes('(') && <span className={chipCls}>{lunarDay}</span>}
      <span className={`${chipCls} hidden sm:inline-flex`} title={t('Season')}><Leaf size={12} /> {t(sky.season.label)}</span>
    </>
  )

  return (
    <div className={`relative overflow-hidden rounded-3xl text-white shadow-xl shadow-slate-900/20 ${className}`}>
      {/* sky */}
      <div className={`absolute inset-0 ${GRAD[sky.phase]} transition-colors duration-1000`} />
      {DIM[kind] && <div className={`absolute inset-0 ${DIM[kind]}`} />}

      {/* stars + shooting star */}
      {night && (
        <div className="pointer-events-none absolute inset-0" aria-hidden="true">
          {STARS.map((s, i) => (
            <span key={i} className="sky-twinkle absolute rounded-full bg-white"
              style={{ left: `${s.x}%`, top: `${s.y}%`, width: s.size, height: s.size, ['--d' as string]: `${s.d}s`, animationDelay: `${s.delay}s`, opacity: sky.phase === 'twilight' || overcast ? 0.35 : undefined }} />
          ))}
          {sky.phase === 'night' && !overcast && (
            <span className="sky-shoot absolute right-[18%] top-[14%] h-[1.5px] w-16 rounded-full bg-gradient-to-l from-white to-transparent" />)}
        </div>)}

      {/* sun */}
      {sky.sun && (
        <div className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2" style={{ left: `${sky.sun.x}%`, top: `${sky.sun.y}%` }} aria-hidden="true">
          <div className={`sky-glow absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-44 h-44 rounded-full ${sunLook.glow} blur-2xl ${overcast ? 'opacity-40' : ''}`} />
          {sunLook.rays && !overcast && (
            <svg className="absolute left-1/2 top-1/2 -ml-[52px] -mt-[52px] w-[104px] h-[104px] text-yellow-100/70 animate-spinSlow" viewBox="0 0 100 100">
              {Array.from({ length: 12 }).map((_, i) => <line key={i} x1="50" y1="4" x2="50" y2="16" stroke="currentColor" strokeWidth="3" strokeLinecap="round" transform={`rotate(${i * 30} 50 50)`} />)}
            </svg>)}
          <div className={`relative ${sunLook.size} ${sunBoost} rounded-full bg-gradient-to-br ${sunLook.core} shadow-[0_0_40px_10px_rgba(253,224,71,0.45)] ${overcast ? 'opacity-60' : ''}`} />
        </div>)}

      {/* moon */}
      {sky.moon?.up && (
        <div className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2" style={{ left: `${sky.moon.x}%`, top: `${sky.moon.y}%` }} aria-hidden="true"
          title={sky.moon.name}>
          <div className="sky-glow absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-yellow-50/25 blur-2xl"
            style={{ width: 60 + sky.moon.lit * 80, height: 60 + sky.moon.lit * 80, opacity: overcast ? 0.3 : 0.5 + sky.moon.lit / 2 }} />
          <div className={`relative ${overcast ? 'opacity-60' : ''}`}><MoonDisc lit={sky.moon.lit} waxing={sky.moon.waxing} size={58} /></div>
        </div>)}

      {/* clouds (the first one drifts across the sun) */}
      <div className="pointer-events-none absolute inset-0" aria-hidden="true">
        {CLOUD_SPOTS.slice(0, nClouds).map((c, i) => {
          const near = i === 0 && ((sky.sun && (sky.phase === 'dawn' || sky.phase === 'morning' || overcast)) || (sky.moon?.up && kind !== 'clear'))
          const at = near ? (sky.sun ?? sky.moon)! : null
          return (
            <div key={i} className="absolute" style={{ top: `${at ? at.y + 3 : c.top}%`, left: `${at ? at.x - 7 : c.left}%` }}>
              <CloudShape className={`sky-drift drop-shadow-sm ${cloudTone}`} style={{ width: c.w, ['--d' as string]: `${c.d}s`, animationDelay: `-${i * 7}s` }} />
            </div>
          )
        })}
      </div>

      {/* mist */}
      {kind === 'fog' && (
        <div className="pointer-events-none absolute inset-0" aria-hidden="true">
          <div className="sky-mist absolute -left-1/4 bottom-4 h-12 w-[150%] rounded-full bg-white/30 blur-xl" />
          <div className="sky-mist absolute -left-1/4 bottom-16 h-10 w-[150%] rounded-full bg-white/20 blur-xl" style={{ animationDelay: '-9s' }} />
        </div>)}

      {/* rain */}
      {wet && (
        <div className="pointer-events-none absolute inset-0" aria-hidden="true">
          {DROPS.slice(0, kind === 'drizzle' ? 22 : 44).map((d, i) => (
            <span key={i} className={`sky-rain absolute -top-10 w-px rounded-full bg-gradient-to-b from-transparent ${kind === 'drizzle' ? 'h-3 to-white/50' : 'h-5 to-white/70'}`}
              style={{ left: `${d.left}%`, ['--d' as string]: `${kind === 'drizzle' ? d.d + 0.5 : d.d}s`, animationDelay: `${d.delay}s` }} />
          ))}
        </div>)}
      {kind === 'storm' && <div className="sky-flash pointer-events-none absolute inset-0 bg-white" aria-hidden="true" />}

      <SolarFarm night={night} />

      {/* keeps the text easy to read on any sky */}
      <div className="pointer-events-none absolute inset-0 bg-gradient-to-r from-slate-950/40 via-slate-950/10 to-transparent" />

      <div className="relative p-5 sm:p-6">{children({ GreetIcon, chips, sky, weather: w })}</div>
    </div>
  )
}
