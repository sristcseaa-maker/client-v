// Standalone Node server: used for local development and for Render (npm start).
// On Vercel you don't need this file: each file in api/ is deployed as its own function.
import http from 'node:http'
import auth from './api/auth.js'
import rsvp from './api/rsvp.js'
import music from './api/music.js'
import admin from './api/admin.js'
import health from './api/health.js'

const routes = { auth, rsvp, music, admin, health }
// CLIENT_URL = the website address(es) allowed to call this API, comma-separated, e.g. https://wedding-client-v2.vercel.app
const allowed = String(process.env.CLIENT_URL || '').split(',').map((s) => s.trim().replace(/\/+$/, '')).filter(Boolean)
http.createServer(async (req, res) => {
  const origin = req.headers.origin
  if (origin && allowed.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin)
    res.setHeader('Access-Control-Allow-Credentials', 'true')
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Requested-With, Accept, Range')
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
    res.setHeader('Access-Control-Expose-Headers', 'Content-Range, Accept-Ranges, Content-Length')
    res.setHeader('Vary', 'Origin')
  }
  if (req.method === 'OPTIONS') { res.statusCode = 204; return res.end() } // preflight: answered without CORS headers unless the origin is allowed
  const path = new URL(req.url, 'http://x').pathname
  // Render health check / uptime pings (no database call, always fast)
  if (path === '/' || path === '/healthz') { res.setHeader('Content-Type', 'application/json'); return res.end('{"ok":true}') }
  const m = /^\/api\/([a-z]+)\/?$/.exec(path)
  const handler = m && routes[m[1]]
  if (!handler) { res.statusCode = 404; res.setHeader('Content-Type', 'application/json'); return res.end('{"error":"Not found"}') }
  if (req.method === 'POST') {
    const chunks = []; let n = 0
    for await (const c of req) { n += c.length; if (n > 3e6) { res.statusCode = 413; return res.end() } chunks.push(c) }
    try { req.body = JSON.parse(Buffer.concat(chunks).toString()) } catch { req.body = {} }
  }
  handler(req, res)
}).listen(Number(process.env.PORT) || 4000, '0.0.0.0', () => console.log(`API listening on port ${process.env.PORT || 4000}`))
process.on('SIGTERM', () => process.exit(0))
