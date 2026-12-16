// Run:  npm run check      (reads server/.env). Checks MongoDB, sign-up/sign-in (auth) and song storage without starting the server.
import { ObjectId } from 'mongodb'
import { getDb, dbName } from '../api/_lib/db.js'
import { signToken, readToken, hashPassword, checkPassword } from '../api/_lib/auth.js'
import { storageTest } from '../api/_lib/music.js'

const line = (ok, label, extra = '') => console.log(`${ok ? '  OK ' : ' FAIL'}  ${label}${extra ? '  ' + extra : ''}`)
let bad = 0
const step = async (label, fn) => {
  try { const extra = await fn(); line(true, label, extra || '') }
  catch (e) { bad++; line(false, label, e?.message || String(e)) }
}

console.log('\nWedding server check\n')
await step('MONGODB_URI is set', () => { if (!process.env.MONGODB_URI && !process.env.MONGODB_URL) throw new Error('missing: add MONGODB_URI to server/.env') })
await step('Database name (taken from MONGODB_URI)', () => `using "${dbName()}"`)
await step('Session key (AUTH_SECRET or derived from MONGODB_URI)', () => { if ((process.env.AUTH_SECRET || '').length < 24 && !process.env.MONGODB_URI && !process.env.MONGODB_URL) throw new Error('add MONGODB_URI (or a 24+ character AUTH_SECRET)') })

let db
await step('MongoDB connection (ping)', async () => { const t = Date.now(); db = await getDb(); await db.command({ ping: 1 }); return `${Date.now() - t} ms` })
if (db) {
  await step('MongoDB can write (sign-up needs this)', async () => {
    const c = db.collection('settings')
    await c.updateOne({ _id: 'healthcheck' }, { $set: { at: new Date() } }, { upsert: true }); await c.deleteOne({ _id: 'healthcheck' })
  })
  await step('Admin accounts', async () => {
    const n = await db.collection('users').countDocuments({}); const s = await db.collection('settings').findOne({ _id: 'signup' })
    return n === 0 ? 'none yet: the first sign-up at /admin becomes the owner' : `${n} account(s); sign-up is ${s?.open === true ? 'visible' : 'hidden'}`
  })
  // Full sign-up -> sign-in -> wrong password -> session check on a throw-away account, which is always deleted afterwards.
  await step('Sign-up and sign-in round trip (temporary test account)', async () => {
    const users = db.collection('users'), email = `check-${Date.now()}@example.invalid`
    let id
    try {
      id = (await users.insertOne({ email, name: 'Check', passHash: await hashPassword('Test-pass-1'), role: 'admin', createdAt: new Date() })).insertedId
      const u = await users.findOne({ email })
      if (!u || !(await checkPassword('Test-pass-1', u.passHash))) throw new Error('could not sign in with the right password')
      if (await checkPassword('wrong-pass', u.passHash)) throw new Error('a wrong password was accepted')
      const d = readToken(signToken(u._id))
      if (!d || String(d.uid) !== String(u._id) || !(await users.findOne({ _id: new ObjectId(d.uid) }))) throw new Error('session check failed')
      return 'account created, signed in, session verified, wrong password rejected'
    } finally { if (id) await users.deleteOne({ _id: id }) }
  })
  await step('Supabase keys are set (SUPABASE_URL, SUPABASE_SECRET_KEY)', () => { if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SECRET_KEY) throw new Error('missing: add SUPABASE_URL and SUPABASE_SECRET_KEY to server/.env') })
  await step('Song storage in Supabase (audio write + read back)', async () => { const r = await storageTest(); return `${r.songs} song(s) stored` })
}
await step('Sign-in session token works', () => { if (readToken(signToken('check'))?.uid !== 'check') throw new Error('token round trip failed') })
await step('Tampered session token is rejected', () => { const t = signToken('check'); if (readToken(t.slice(0, -2) + 'xx')) throw new Error('a forged token was accepted') })

console.log(bad ? `\n${bad} problem(s) found. Fix the FAIL lines above and run again.\n` : '\nAll good: MongoDB (sign-in, RSVPs) and Supabase (music) are ready.\n')
process.exit(bad ? 1 : 0)
