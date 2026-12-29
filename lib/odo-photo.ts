// Odometer photos for vehicle km (supabase/vehicle_km_photo_v1.sql): shrink on the phone, upload to the private
// "vehicle-odometer" bucket (folder = the person's id), then ask the server what the photo reads.
import type { SupabaseClient } from '@supabase/supabase-js'

const BUCKET = 'vehicle-odometer'
const MAX_SIDE = 1280   // enough for the digits; a 4 MB phone photo becomes about 150 KB

async function shrink(file: File): Promise<Blob> {
  if (!file.type.startsWith('image/')) throw new Error('Take a photo of the odometer.')
  let img: ImageBitmap
  try { img = await createImageBitmap(file, { imageOrientation: 'from-image' }) }
  catch { throw new Error('This photo cannot be read here. Take it again with the camera.') }
  const scale = Math.min(1, MAX_SIDE / Math.max(img.width, img.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(img.width * scale)
  canvas.height = Math.round(img.height * scale)
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Could not prepare the photo.')
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
  img.close()
  const blob = await new Promise<Blob | null>(r => canvas.toBlob(r, 'image/jpeg', 0.85))
  if (!blob) throw new Error('Could not prepare the photo.')
  return blob
}

/** Upload the photo; returns its path in the bucket */
export async function uploadOdoPhoto(supabase: SupabaseClient, userId: string, day: string, kind: 'start' | 'end', file: File): Promise<string> {
  const blob = await shrink(file)
  const rand = Array.from(crypto.getRandomValues(new Uint8Array(4)), b => b.toString(16).padStart(2, '0')).join('')
  const path = `${userId}/${day}-${kind}-${Date.now().toString(36)}${rand}.jpg`
  const { error } = await supabase.storage.from(BUCKET).upload(path, blob, { contentType: 'image/jpeg', upsert: false })
  if (error) throw new Error(/bucket not found/i.test(error.message)
    ? 'Odometer photos need the latest database update (supabase/vehicle_km_photo_v1.sql). Ask the CEO.'
    : /row-level security|violates/i.test(error.message) ? 'Could not save the photo. Sign in again and retry.' : error.message)
  return path
}

/** What the server's AI read from the photo (null when it could not read it) */
export async function readOdoPhoto(path: string): Promise<{ reading: number | null; note: string | null }> {
  const stop = new AbortController()
  const timer = setTimeout(() => stop.abort(), 35000)   // saving waits for this: never hang on a bad connection
  try {
    const res = await fetch('/api/vehicle/odo-read', { signal: stop.signal, method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path }) })
    const j = await res.json().catch(() => ({})) as { reading?: number | null; note?: string | null; error?: string }
    return { reading: typeof j.reading === 'number' ? j.reading : null, note: j.note ?? j.error ?? null }
  } catch {
    return { reading: null, note: 'Could not read the photo just now. Type the reading.' }
  } finally {
    clearTimeout(timer)
  }
}

/** Short-lived links to show photos (private bucket) */
export async function odoPhotoUrls(supabase: SupabaseClient, paths: string[]): Promise<Record<string, string>> {
  const list = Array.from(new Set(paths.filter(Boolean)))
  if (!list.length) return {}
  const { data } = await supabase.storage.from(BUCKET).createSignedUrls(list, 60 * 60)
  const out: Record<string, string> = {}
  for (const d of data ?? []) if (d.path && d.signedUrl) out[d.path] = d.signedUrl
  return out
}
