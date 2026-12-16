import { JWT } from 'google-auth-library'
import { getDb } from './db.js'
import { decryptText, encryptText } from './auth.js'
import { HttpError } from './http.js'

export const HEADER = ['Time (IST)', 'Name', 'Guests', 'Attending', 'Message']

/**
 * The server uses ONE Google service account. Each admin shares THEIR sheet with its email, then picks that sheet in the admin panel.
 * Credentials come from (1) the service-account JSON an owner saved in the admin panel (stored encrypted in MongoDB, can be changed or removed at any time),
 * or, when none is saved, (2) GOOGLE_CREDENTIALS_BASE64 / GOOGLE_CLIENT_EMAIL + GOOGLE_PRIVATE_KEY on the server.
 */
function envCreds() {
  const b64 = String(process.env.GOOGLE_CREDENTIALS_BASE64 || '').replace(/\s+/g, '')
  if (b64) {
    try {
      const j = JSON.parse(Buffer.from(b64, 'base64').toString('utf8'))
      if (j.client_email && j.private_key) return { email: j.client_email, key: String(j.private_key).replace(/\\n/g, '\n'), source: 'server' }
      console.error('GOOGLE_CREDENTIALS_BASE64 decoded, but it has no client_email / private_key.')
    } catch { console.error('GOOGLE_CREDENTIALS_BASE64 is not valid base64-encoded JSON.') }
  }
  if (process.env.GOOGLE_CLIENT_EMAIL && process.env.GOOGLE_PRIVATE_KEY) return { email: process.env.GOOGLE_CLIENT_EMAIL, key: process.env.GOOGLE_PRIVATE_KEY.replace(/\\n/g, '\n'), source: 'server' }
  return null
}

/** Parses what an owner pastes (the whole JSON file text, or the same text base64-encoded) and checks it is a service-account key. */
export function parseServiceAccount(input) {
  let text = String(input || '').trim()
  if (!text) throw new HttpError(400, 'Paste the contents of the service-account JSON file.')
  if (!text.startsWith('{')) { try { text = Buffer.from(text.replace(/\s+/g, ''), 'base64').toString('utf8').trim() } catch { /* handled below */ } }
  let j
  try { j = JSON.parse(text) } catch { throw new HttpError(400, 'That is not valid JSON. Open the key file you downloaded from Google Cloud and paste ALL of its text.') }
  if (j?.type !== 'service_account' || !j.client_email || !j.private_key) throw new HttpError(400, 'That JSON is not a Google service-account key (it needs "type": "service_account", "client_email" and "private_key").')
  const key = String(j.private_key).replace(/\\n/g, '\n')
  if (!/BEGIN [A-Z ]*PRIVATE KEY/.test(key)) throw new HttpError(400, 'The private_key in that JSON looks damaged. Download a fresh key from Google Cloud.')
  return { email: String(j.client_email), key, projectId: String(j.project_id || '') }
}

let credCache // { at, value }
async function loadCreds() {
  if (credCache && Date.now() - credCache.at < 15000) return credCache.value
  let value = null
  const d = await (await getDb()).collection('settings').findOne({ _id: 'google' })
  if (d?.box) {
    try { const j = JSON.parse(decryptText(d.box)); value = { email: j.email, key: j.key, projectId: j.projectId || '', source: 'admin', by: d.by, at: d.at } }
    catch (e) { console.error('Saved Google credentials could not be decrypted (did AUTH_SECRET / MONGODB_URI change?):', e?.message) }
  }
  value = value || envCreds()
  credCache = { at: Date.now(), value }
  return value
}
export async function googleStatus() {
  const c = await loadCreds()
  return c ? { configured: true, email: c.email, projectId: c.projectId || '', source: c.source, by: c.by || '', at: c.at || null, serverFallback: c.source === 'admin' && !!envCreds() } : { configured: false, email: '', projectId: '', source: 'none', by: '', at: null, serverFallback: false }
}
export const serviceEmail = async () => (await loadCreds())?.email || ''
export const accountReady = async () => !!(await loadCreds())

/** Checks the key really works (Google issues a token for it) before it is saved. */
async function verifyCreds(c) {
  try { await new JWT({ email: c.email, key: c.key, scopes: SCOPES }).authorize() }
  catch (e) {
    const t = String(e?.message || '')
    console.error('Google credential check failed:', t)
    if (/invalid_grant|Invalid JWT|account not found|deleted/i.test(t)) throw new HttpError(400, 'Google rejected this key (it may be deleted, disabled or its clock is wrong). Create a new key for the service account and paste that.')
    if (/ENOTFOUND|ETIMEDOUT|ECONNREFUSED|network/i.test(t)) throw new HttpError(502, 'Could not reach Google to check the key. Please try again.')
    throw new HttpError(400, 'Google did not accept this key. Download a fresh key and try again.')
  }
}
export async function saveGoogleCreds(input, by) {
  const c = parseServiceAccount(input)
  await verifyCreds(c)
  await (await getDb()).collection('settings').updateOne({ _id: 'google' }, { $set: { box: encryptText(JSON.stringify({ email: c.email, key: c.key, projectId: c.projectId })), email: c.email, by, at: new Date() } }, { upsert: true })
  credCache = undefined; client = undefined
  return { email: c.email }
}
/** Removes the credentials saved in the admin panel (the server's own settings, if any, are used again). */
export async function clearGoogleCreds() {
  await (await getDb()).collection('settings').deleteOne({ _id: 'google' })
  credCache = undefined; client = undefined
}

const SCOPES = ['https://www.googleapis.com/auth/spreadsheets']
let client, clientFor
async function auth() {
  const c = await loadCreds()
  if (!c) throw new HttpError(500, 'No Google service account is set up yet. An owner can add it in Admin > Google Sheet.')
  const id = c.email + c.key.length
  if (!client || clientFor !== id) { client = new JWT({ email: c.email, key: c.key, scopes: SCOPES }); clientFor = id }
  return client
}

/** Accepts a full Google Sheets link or a bare sheet id. */
export function parseSheetId(input) {
  const s = String(input || '').trim()
  const m = /\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/.exec(s)
  const id = m ? m[1] : s
  if (!/^[a-zA-Z0-9_-]{20,100}$/.test(id)) throw new HttpError(400, 'Paste the full Google Sheet link (or its ID).')
  return id
}

async function call(id, path, { method = 'GET', params, data } = {}) {
  const c = await auth() // config errors surface as-is, not as a network error
  try {
    return (await c.request({ url: `https://sheets.googleapis.com/v4/spreadsheets/${id}${path}`, method, params, data })).data
  } catch (e) {
    const status = e?.response?.status, msg = String(e?.response?.data?.error?.message || e.message)
    console.error('Google Sheets error:', status, msg)
    if (/has not been used in project|is disabled|SERVICE_DISABLED/i.test(msg)) throw new HttpError(502, "The Google Sheets API is not switched on for the service account's Google Cloud project.")
    if (status === 404) throw new HttpError(400, 'That sheet was not found. Check the link.')
    if (status === 403) throw new HttpError(400, `No access to that sheet. Share it with ${await serviceEmail()} as Editor, then try again.`)
    throw new HttpError(502, 'Could not reach Google Sheets. Please try again.')
  }
}

export async function inspectSheet(id) {
  const d = await call(id, '', { params: { fields: 'properties.title,sheets.properties.title' } })
  return { title: d.properties?.title || 'Untitled sheet', tabs: (d.sheets || []).map((s) => s.properties.title) }
}

// ---- which sheet receives RSVPs: chosen in the admin panel, stored in the settings collection ----
export async function loadConfig() {
  const c = await (await getDb()).collection('settings').findOne({ _id: 'sheet' })
  return c?.sheetId ? { sheetId: c.sheetId, tab: c.tab || 'Sheet1', title: c.title || '' } : null
}
export async function saveConfig({ sheetId, tab, title }, by) {
  await (await getDb()).collection('settings').updateOne({ _id: 'sheet' }, { $set: { sheetId, tab, title, by, at: new Date() } }, { upsert: true })
}
export async function clearConfig() { await (await getDb()).collection('settings').deleteOne({ _id: 'sheet' }) }
export const sheetUrl = (cfg) => `https://docs.google.com/spreadsheets/d/${cfg.sheetId}/edit`

const range = (cfg, r) => encodeURIComponent(`'${cfg.tab.replace(/'/g, "''")}'!${r}`)
const append = (cfg, r, values) => call(cfg.sheetId, `/values/${range(cfg, r)}:append`, { method: 'POST', params: { valueInputOption: 'RAW', insertDataOption: 'INSERT_ROWS' }, data: { values } })

export async function appendRsvp(cfg, { name, guests, attending, message }) {
  const first = await call(cfg.sheetId, `/values/${range(cfg, 'A1:A1')}`)
  if (!first.values?.length) await append(cfg, 'A1', [HEADER])
  const time = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })
  await append(cfg, 'A:E', [[time, name, guests, attending, message]]) // RAW: guest text is never treated as a formula
}

export async function readRsvps(cfg) {
  const rows = (await call(cfg.sheetId, `/values/${range(cfg, 'A:E')}`)).values || []
  if (rows[0]?.[0] === HEADER[0]) rows.shift()
  return rows
    .filter((r) => r.some((c) => String(c || '').trim()))
    .map((r) => ({ time: r[0] || '', name: r[1] || '', guests: r[2] || '', attending: r[3] || '', message: r[4] || '' }))
    .reverse() // newest first
}

/** Appends many RSVP rows at once (header written once). Used to copy RSVPs from MongoDB into the sheet. */
export async function appendRsvps(cfg, rows) {
  if (!rows.length) return
  const first = await call(cfg.sheetId, `/values/${range(cfg, 'A1:A1')}`)
  if (!first.values?.length) await append(cfg, 'A1', [HEADER])
  await append(cfg, 'A:E', rows.map((r) => [r.time, r.name, r.guests, r.attending, r.message])) // RAW: guest text is never treated as a formula
}
