// Live sky for the dashboard welcome card: the real sun position for the
// office location (it changes with the season), the moon's phase and where
// it is in the sky, and the current weather (Open-Meteo, free, no key).
// Everything is worked out in India time (Asia/Kolkata).

export const SKY_LAT = 11.93   // office area (city level only)
export const SKY_LNG = 79.83

export type SkyPhase = 'night' | 'twilight' | 'dawn' | 'morning' | 'noon' | 'afternoon' | 'dusk'
export type WeatherKind = 'clear' | 'partly' | 'cloudy' | 'fog' | 'drizzle' | 'rain' | 'storm'
export type Weather = { kind: WeatherKind; temp: number | null; cloud: number | null; label: string }

export type Sky = {
  phase: SkyPhase
  minutes: number            // India time, minutes after midnight
  sunrise: number            // minutes
  sunset: number             // minutes
  sun: { x: number; y: number; alt: number } | null   // % position in the card, altitude in degrees
  moon: { x: number; y: number; up: boolean; age: number; lit: number; waxing: boolean; name: string; rises: number } | null
  season: { key: 'winter' | 'summer' | 'swmonsoon' | 'nemonsoon'; label: string }
  fullMoonIn: number         // days until the next full moon (Pournami)
  newMoonIn: number          // days until the next new moon (Amavasai)
}

const RAD = Math.PI / 180
const SYNODIC = 29.530588853
const NEW_MOON_REF = Date.UTC(2000, 0, 6, 18, 14) // a known new moon

/** India time parts for a Date. */
export function istParts(d: Date) {
  const ist = new Date(d.getTime() + 330 * 60000)
  const y = ist.getUTCFullYear(), m = ist.getUTCMonth(), day = ist.getUTCDate()
  const start = Date.UTC(y, 0, 1)
  const doy = Math.floor((Date.UTC(y, m, day) - start) / 86400000) + 1
  return { y, m, day, doy, minutes: ist.getUTCHours() * 60 + ist.getUTCMinutes() + ist.getUTCSeconds() / 60 }
}

/** NOAA solar equations: sunrise, sunset, solar noon (IST minutes) and the sun's altitude now. */
export function solar(d: Date, lat = SKY_LAT, lng = SKY_LNG) {
  const { doy, minutes } = istParts(d)
  const g = (2 * Math.PI / 365) * (doy - 1 + (minutes / 60 - 5.5 - 12) / 24)
  const eqt = 229.18 * (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g) - 0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g))
  const decl = 0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g) - 0.006758 * Math.cos(2 * g)
    + 0.000907 * Math.sin(2 * g) - 0.002697 * Math.cos(3 * g) + 0.00148 * Math.sin(3 * g)
  const la = lat * RAD
  const cosHa = Math.cos(90.833 * RAD) / (Math.cos(la) * Math.cos(decl)) - Math.tan(la) * Math.tan(decl)
  const ha = Math.acos(Math.max(-1, Math.min(1, cosHa))) / RAD
  const sunrise = 720 - 4 * (lng + ha) - eqt + 330
  const sunset = 720 - 4 * (lng - ha) - eqt + 330
  const noon = 720 - 4 * lng - eqt + 330
  // altitude now
  const trueSolar = minutes - 330 + eqt + 4 * lng      // minutes of true solar time
  const hourAngle = (trueSolar / 4 - 180) * RAD
  const alt = Math.asin(Math.sin(la) * Math.sin(decl) + Math.cos(la) * Math.cos(decl) * Math.cos(hourAngle)) / RAD
  const noonAlt = 90 - Math.abs(lat - decl / RAD)
  return { sunrise, sunset, noon, alt, noonAlt, decl: decl / RAD }
}

/** Moon age in days (0 = new, ~14.77 = full) and lit fraction. */
export function moonPhase(d: Date) {
  const days = (d.getTime() - NEW_MOON_REF) / 86400000
  const age = ((days % SYNODIC) + SYNODIC) % SYNODIC
  const lit = (1 - Math.cos(2 * Math.PI * age / SYNODIC)) / 2
  const waxing = age < SYNODIC / 2
  const name =
    age < 1.0 || age > SYNODIC - 1.0 ? 'New moon (Amavasai)'
    : Math.abs(age - SYNODIC / 2) < 1.0 ? 'Full moon (Pournami)'
    : age < 6.4 ? 'Waxing crescent'
    : age < 8.4 ? 'First quarter'
    : age < SYNODIC / 2 ? 'Waxing gibbous'
    : age < 22.1 ? 'Waning gibbous'
    : age < 24.1 ? 'Last quarter'
    : 'Waning crescent'
  const fullMoonIn = ((SYNODIC / 2 - age) + SYNODIC) % SYNODIC
  const newMoonIn = (SYNODIC - age) % SYNODIC
  return { age, lit, waxing, name, fullMoonIn, newMoonIn }
}

/** Tamil Nadu / Puducherry seasons. */
export function seasonOf(month: number): Sky['season'] {
  if (month <= 1) return { key: 'winter', label: 'Winter' }
  if (month <= 4) return { key: 'summer', label: 'Summer' }
  if (month <= 8) return { key: 'swmonsoon', label: 'South-west monsoon' }
  return { key: 'nemonsoon', label: 'North-east monsoon' }
}

/** Position on the card: x 58% (east, rising) → 90% (west, setting); y from altitude. */
function arc(frac: number, altDeg: number) {
  const x = 58 + Math.max(0, Math.min(1, frac)) * 32
  const y = 88 - Math.max(-6, Math.min(90, altDeg)) / 90 * 80
  return { x, y }
}

export function computeSky(d: Date, override?: SkyPhase | null): Sky {
  const p = istParts(d)
  const s = solar(d)
  const m = moonPhase(d)
  let t = p.minutes

  // Phase. "Night" (moon) starts at 6 PM, or 20 min after sunset if that is earlier.
  const nightStart = Math.min(18 * 60, s.sunset + 20)
  let phase: SkyPhase =
    t < s.sunrise - 30 || t >= nightStart + 45 ? 'night'
    : t >= nightStart ? 'twilight'
    : t < s.sunrise + 60 ? 'dawn'
    : t < 11 * 60 ? 'morning'
    : t < 15 * 60 ? 'noon'
    : t < s.sunset - 60 ? 'afternoon'
    : 'dusk'

  // Preview: pretend the clock is at a typical time for that phase.
  if (override) {
    phase = override
    t = { night: 22 * 60, twilight: nightStart + 15, dawn: s.sunrise + 15, morning: 9 * 60, noon: s.noon, afternoon: 15.5 * 60, dusk: s.sunset - 25 }[override]
  }
  const dd = override ? new Date(d.getTime() + (t - p.minutes) * 60000) : d
  const alt = override ? solar(dd).alt : s.alt

  const day = phase !== 'night' && phase !== 'twilight'
  const sun = day ? { ...arc((t - s.sunrise) / (s.sunset - s.sunrise), Math.max(alt, 14)), alt } : null

  // Moon: rises ~ sunrise + age × 50 min, stays up ~12.4 h, highest in the middle.
  const rises = (s.sunrise + m.age * 50.5) % 1440
  const since = ((t - rises) % 1440 + 1440) % 1440
  const upFor = 745
  const up = since < upFor && m.lit > 0.03
  const moonAlt = up ? Math.sin(Math.PI * since / upFor) * Math.min(85, s.noonAlt) : 0
  const moon = !day
    ? { ...arc(since / upFor, Math.max(moonAlt, 10)), x: 66 + Math.min(1, since / upFor) * 26, up, age: m.age, lit: m.lit, waxing: m.waxing, name: m.name, rises }
    : null

  return {
    phase, minutes: t, sunrise: s.sunrise, sunset: s.sunset, sun, moon,
    season: seasonOf(p.m), fullMoonIn: m.fullMoonIn, newMoonIn: m.newMoonIn,
  }
}

export function fmtClock(min: number) {
  const mm = ((Math.round(min) % 1440) + 1440) % 1440
  const h = Math.floor(mm / 60), m = mm % 60
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`
}

/** WMO weather code → our kinds. */
export function weatherFromCode(code: number, cloud: number | null, temp: number | null): Weather {
  const k: [WeatherKind, string] =
    code >= 95 ? ['storm', 'Thunderstorm']
    : code >= 80 ? ['rain', 'Rain showers']
    : code >= 61 ? ['rain', 'Rain']
    : code >= 51 ? ['drizzle', 'Drizzle']
    : code >= 45 ? ['fog', 'Mist']
    : code === 3 ? ['cloudy', 'Cloudy']
    : code === 2 ? ['partly', 'Partly cloudy']
    : code === 1 ? ['partly', 'Mostly clear']
    : ['clear', 'Clear sky']
  return { kind: k[0], label: k[1], temp, cloud }
}

const CACHE_KEY = 'staff-sky-weather'

/** Current weather, cached for 20 minutes. Returns null if offline or blocked. */
export async function loadWeather(): Promise<Weather | null> {
  try {
    const c = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null')
    if (c && Date.now() - c.t < 20 * 60000) return c.w
  } catch { /* ignore */ }
  try {
    const ctl = new AbortController()
    const timer = setTimeout(() => ctl.abort(), 6000)
    const r = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${SKY_LAT}&longitude=${SKY_LNG}&current=temperature_2m,weather_code,cloud_cover&timezone=Asia%2FKolkata`, { signal: ctl.signal })
    clearTimeout(timer)
    if (!r.ok) return null
    const j = await r.json()
    const cur = j?.current
    if (!cur || typeof cur.weather_code !== 'number') return null
    const w = weatherFromCode(cur.weather_code, cur.cloud_cover ?? null, typeof cur.temperature_2m === 'number' ? Math.round(cur.temperature_2m) : null)
    try { localStorage.setItem(CACHE_KEY, JSON.stringify({ t: Date.now(), w })) } catch { /* ignore */ }
    return w
  } catch { return null }
}
