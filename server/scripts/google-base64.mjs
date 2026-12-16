// Usage: node scripts/google-base64.mjs path/to/service-account.json
// Prints ONE line: the whole JSON as base64. Paste it as GOOGLE_CREDENTIALS_BASE64 (Render -> Environment). Never commit the JSON file.
import { readFileSync } from 'node:fs'
const f = process.argv[2]
if (!f) { console.error('Usage: node scripts/google-base64.mjs path/to/service-account.json'); process.exit(1) }
const j = JSON.parse(readFileSync(f, 'utf8'))
if (!j.client_email || !j.private_key) { console.error('That file is not a service-account key.'); process.exit(1) }
console.log(Buffer.from(JSON.stringify(j)).toString('base64'))
