// Web Push, using only Web Crypto, so the same code runs in Supabase Edge Functions (Deno) and in
// Node for the tests. It encrypts a message for one phone (RFC 8291, "aes128gcm" content coding)
// and signs the sender's VAPID header (RFC 8292). Checked against RFC 8291's worked example in
// tools/test-push.mjs.

const te = new TextEncoder();

export function b64uEncode(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function b64uDecode(str) {
  const b64 = String(str).replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
export function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let i = 0;
  for (const p of parts) { out.set(p, i); i += p.length; }
  return out;
}
export async function hmac(key, data) {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, data));
}

// A P-256 key as JWK from its raw public point (65 bytes) and private scalar.
const jwkFor = (publicRaw, privateB64u) => ({
  kty: 'EC', crv: 'P-256', x: b64uEncode(publicRaw.slice(1, 33)), y: b64uEncode(publicRaw.slice(33, 65)), d: privateB64u,
});

// The sender's one-off key pair for a message. The tests pass a fixed one; normally it's new each time.
export async function ecdhKeys(privateB64u, publicB64u) {
  if (!privateB64u) return crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const pub = b64uDecode(publicB64u);
  return {
    privateKey: await crypto.subtle.importKey('jwk', jwkFor(pub, privateB64u), { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']),
    publicKey: await crypto.subtle.importKey('raw', pub, { name: 'ECDH', namedCurve: 'P-256' }, true, []),
  };
}

// The content keys both sides derive (RFC 8291 section 3.4, RFC 8188 section 2.2).
export async function deriveKeys({ ecdhSecret, authSecret, uaPublic, asPublic, salt }) {
  const prkKey = await hmac(authSecret, ecdhSecret);
  const ikm = await hmac(prkKey, concat(te.encode('WebPush: info\0'), uaPublic, asPublic, Uint8Array.of(1)));
  const prk = await hmac(salt, ikm);
  const cek = (await hmac(prk, concat(te.encode('Content-Encoding: aes128gcm\0'), Uint8Array.of(1)))).slice(0, 16);
  const nonce = (await hmac(prk, concat(te.encode('Content-Encoding: nonce\0'), Uint8Array.of(1)))).slice(0, 12);
  return { cek, nonce };
}

// Encrypt a message for one subscription ({ p256dh, auth } as the browser gave them).
export async function encrypt(plaintext, { p256dh, auth }, { salt, keys } = {}) {
  const uaPublic = b64uDecode(p256dh);
  const authSecret = b64uDecode(auth);
  salt = salt || crypto.getRandomValues(new Uint8Array(16));
  keys = keys || (await ecdhKeys());
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', keys.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const ecdhSecret = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, keys.privateKey, 256));
  const { cek, nonce } = await deriveKeys({ ecdhSecret, authSecret, uaPublic, asPublic, salt });
  const key = await crypto.subtle.importKey('raw', cek, { name: 'AES-GCM' }, false, ['encrypt']);
  const data = typeof plaintext === 'string' ? te.encode(plaintext) : plaintext;
  // One record: the message, then the 0x02 delimiter that marks the last record.
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, concat(data, Uint8Array.of(2))));
  const header = new Uint8Array(21);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, 4096); // record size
  header[20] = asPublic.length;
  return concat(header, asPublic, sealed);
}

// The VAPID Authorization header: a JWT signed with the club's key, valid for an hour.
export async function vapidAuthorization(endpoint, { publicKey, privateKey, subject }, now = Date.now()) {
  const pub = b64uDecode(publicKey);
  const key = await crypto.subtle.importKey('jwk', jwkFor(pub, privateKey), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const part = (o) => b64uEncode(te.encode(JSON.stringify(o)));
  const unsigned = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 3600, sub: subject })}`;
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, te.encode(unsigned)));
  return `vapid t=${unsigned}.${b64uEncode(sig)}, k=${publicKey}`;
}

// Send one notification to one phone. Returns the push service's status (201 means delivered to it).
export async function sendPush(sub, payload, vapid, { ttl = 43200, urgency = 'normal', fetchImpl = fetch } = {}) {
  const body = await encrypt(JSON.stringify(payload), sub);
  const res = await fetchImpl(sub.endpoint, {
    method: 'POST',
    headers: {
      Authorization: await vapidAuthorization(sub.endpoint, vapid),
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: String(ttl),
      Urgency: urgency,
    },
    body,
  });
  const text = res.status >= 200 && res.status < 300 ? '' : (await res.text().catch(() => '')).slice(0, 200);
  return { status: res.status, text };
}
