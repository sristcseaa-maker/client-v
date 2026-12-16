import { createClient } from '@supabase/supabase-js'
import { HttpError } from './http.js'

// Supabase stores ONLY the song audio files (Storage bucket "wedding-music"). Everything else (sign-in, RSVPs, sheet link,
// Google credentials, song titles and the playlist) is in MongoDB. The SECRET key is server-only (Render), never the client.
const clean = (v) => String(v || '').replace(/\s+/g, '').replace(/^["']+|["']+$/g, '')
export const supabaseUrl = () => clean(process.env.SUPABASE_URL).replace(/\/+$/, '')
const secretKey = () => clean(process.env.SUPABASE_SECRET_KEY)
export const supabaseReady = () => !!(supabaseUrl() && secretKey())
export const MUSIC_BUCKET = 'wedding-music'

export function getSb() {
  if (!supabaseReady()) throw new HttpError(500, 'Music storage is not set up: add SUPABASE_URL and SUPABASE_SECRET_KEY to the server settings.')
  if (!globalThis.__sb) globalThis.__sb = createClient(supabaseUrl(), secretKey(), { auth: { persistSession: false, autoRefreshToken: false } })
  return globalThis.__sb
}

export const publicSongUrl = (path) => `${supabaseUrl()}/storage/v1/object/public/${MUSIC_BUCKET}/${encodeURIComponent(path)}`

export function explainSbError(e) {
  const t = `${e?.statusCode || ''} ${e?.code || ''} ${e?.message || ''}`
  if (/Invalid API key|JWT|apikey|unauthor|signature/i.test(t)) return 'Supabase rejected SUPABASE_SECRET_KEY. Copy it again from Supabase > Project Settings > API Keys.'
  if (/fetch failed|ENOTFOUND|ECONNREFUSED|ETIMEDOUT/i.test(t)) return 'Cannot reach Supabase. Check SUPABASE_URL.'
  if (/exceeded the maximum allowed size|too large|413/i.test(t)) return 'Supabase refused the file as too large (the free plan allows up to 50 MB per file).'
  return 'Supabase storage request failed.'
}

/** Makes sure the public music bucket exists (created once per server instance). */
let bucketReady
export function ensureBucket() {
  if (!bucketReady) {
    bucketReady = (async () => {
      const sb = getSb()
      const got = await sb.storage.getBucket(MUSIC_BUCKET)
      if (got.error) {
        const made = await sb.storage.createBucket(MUSIC_BUCKET, { public: true })
        if (made.error && !/already exists/i.test(made.error.message)) throw made.error
      } else if (!got.data.public) {
        const up = await sb.storage.updateBucket(MUSIC_BUCKET, { public: true })
        if (up.error) throw up.error
      }
    })().catch((e) => { bucketReady = undefined; console.error('Supabase bucket error:', e?.message); throw new HttpError(503, explainSbError(e)) })
  }
  return bucketReady
}
