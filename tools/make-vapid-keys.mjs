// Makes the club's notification keys (VAPID, RFC 8292). Run once, from the tools folder:
//   node make-vapid-keys.mjs https://<your-username>.github.io/for-the-record/
// The public key goes into app/js/config.js. The private key goes into .secrets/vapid.env, which git
// ignores, ready for `npx supabase secrets set --env-file ../.secrets/vapid.env`. It is never printed.
// It refuses to replace existing keys (phones would have to turn notifications on again) unless you add --force.
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';

const subject = process.argv.slice(2).find((a) => !a.startsWith('--'));
if (!subject || !/^(https:\/\/|mailto:)/.test(subject)) {
  console.error('Give the app\'s web address (https://...) or a mailto: address, for push services to contact.');
  process.exit(1);
}
const ENV = new URL('../.secrets/vapid.env', import.meta.url);
const CONFIG = new URL('../app/js/config.js', import.meta.url);
if (existsSync(ENV) && !process.argv.includes('--force')) {
  console.error('.secrets/vapid.env already exists. Add --force to replace the keys.');
  process.exit(1);
}

const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const pub = Buffer.from(await crypto.subtle.exportKey('raw', pair.publicKey)).toString('base64url');
const { d } = await crypto.subtle.exportKey('jwk', pair.privateKey);
// Check the pair works before saving it.
const data = new TextEncoder().encode('check');
const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, data);
if (!(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pair.publicKey, sig, data))) throw new Error('Key check failed.');

await mkdir(new URL('../.secrets/', import.meta.url), { recursive: true });
await writeFile(ENV, `VAPID_PUBLIC_KEY=${pub}\nVAPID_PRIVATE_KEY=${d}\nVAPID_SUBJECT=${subject}\n`, { mode: 0o600 });

let cfg = await readFile(CONFIG, 'utf8');
const line = `export const VAPID_PUBLIC_KEY = '${pub}';`;
cfg = /export const VAPID_PUBLIC_KEY = '[^']*';/.test(cfg)
  ? cfg.replace(/export const VAPID_PUBLIC_KEY = '[^']*';/, line)
  : `${cfg.trimEnd()}\n\n// The public half of the club's notification key (made by tools/make-vapid-keys.mjs).\n${line}\n`;
await writeFile(CONFIG, cfg);
console.log('Public key written to app/js/config.js:', pub);
console.log('Private key saved to .secrets/vapid.env (not shown).');
