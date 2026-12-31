// Tests the notification sender (supabase/functions/notify): the encryption against RFC 8291's
// worked example, the VAPID signature, and a full run with a pretend database and push service.
// Run from the tools folder:  node test-push.mjs
import assert from 'node:assert/strict';
import {
  encrypt, ecdhKeys, deriveKeys, b64uDecode, b64uEncode, concat, vapidAuthorization,
} from '../supabase/functions/notify/webpush.js';
import { handle } from '../supabase/functions/notify/index.ts';

let passed = 0;
let failed = 0;
async function step(name, fn) {
  try { await fn(); passed++; console.log('  ok    ' + name); }
  catch (e) { failed++; console.log('  FAIL  ' + name + '\n        ' + (e.stack || e.message).split('\n').slice(0, 4).join('\n        ')); }
}
const td = new TextDecoder();

// The receiving phone's side of RFC 8291, to check that what we send can be read.
async function decrypt(body, uaKeys, authSecret) {
  const salt = body.slice(0, 16);
  const idlen = body[20];
  const asPublic = body.slice(21, 21 + idlen);
  const uaPublic = new Uint8Array(await crypto.subtle.exportKey('raw', uaKeys.publicKey));
  const asKey = await crypto.subtle.importKey('raw', asPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const ecdhSecret = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: asKey }, uaKeys.privateKey, 256));
  const { cek, nonce } = await deriveKeys({ ecdhSecret, authSecret, uaPublic, asPublic, salt });
  const key = await crypto.subtle.importKey('raw', cek, { name: 'AES-GCM' }, false, ['decrypt']);
  const padded = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce }, key, body.slice(21 + idlen)));
  assert.equal(padded[padded.length - 1], 2, 'ends with the last-record delimiter');
  return td.decode(padded.slice(0, -1));
}
async function newPhone() {
  const keys = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const authSecret = crypto.getRandomValues(new Uint8Array(16));
  const p256dh = b64uEncode(new Uint8Array(await crypto.subtle.exportKey('raw', keys.publicKey)));
  return { keys, authSecret, p256dh, auth: b64uEncode(authSecret) };
}
async function newVapid() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const publicKey = b64uEncode(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)));
  const { d } = await crypto.subtle.exportKey('jwk', pair.privateKey);
  return { publicKey, privateKey: d, subject: 'https://example.com/club/', verifyKey: pair.publicKey };
}

console.log('\nFor the Record: notification sender tests\n');

await step('encryption matches the worked example in RFC 8291, appendix A', async () => {
  const asPublic = 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8';
  const keys = await ecdhKeys('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw', asPublic);
  const body = await encrypt('When I grow up, I want to be a watermelon', {
    p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
    auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  }, { salt: b64uDecode('DGv6ra1nlYgDCS1FRnbzlw'), keys });
  const expected = concat(
    b64uDecode('DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8'),
    b64uDecode('8pfeW0KbunFT06SuDKoJH9Ql87S1QUrdirN6GcG7sFz1y1sqLgVi1VhjVkHsUoEsbI_0LpXMuGvnzQ'),
  );
  assert.equal(b64uEncode(body), b64uEncode(expected));
});

await step('a phone can read what we send it', async () => {
  const phone = await newPhone();
  const body = await encrypt(JSON.stringify({ title: 'New album: Kid A' }), phone);
  assert.deepEqual(JSON.parse(await decrypt(body, phone.keys, phone.authSecret)), { title: 'New album: Kid A' });
});

await step('the VAPID header is a valid ES256 JWT for the push service', async () => {
  const vapid = await newVapid();
  const header = await vapidAuthorization('https://web.push.apple.com/QGuQyavXutnMH3vxxxxx', vapid);
  const m = header.match(/^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/);
  assert.ok(m, header);
  assert.equal(m[4], vapid.publicKey);
  const claims = JSON.parse(td.decode(b64uDecode(m[2])));
  assert.equal(claims.aud, 'https://web.push.apple.com');
  assert.equal(claims.sub, vapid.subject);
  const left = claims.exp - Date.now() / 1000;
  assert.ok(left > 3500 && left <= 3600, 'valid for an hour');
  const ok = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, vapid.verifyKey,
    b64uDecode(m[3]), new TextEncoder().encode(`${m[1]}.${m[2]}`));
  assert.equal(ok, true, 'the signature checks out');
});

await step('a full run: claim, send, and report back to the database', async () => {
  const vapid = await newVapid();
  const happy = await newPhone();
  const gone = await newPhone();
  const flaky = await newPhone();
  const jobs = [
    { id: 1, kind: 'album', title: 'New album: Kid A', body: 'Radiohead.', url: './#week', endpoint: 'https://push.example.com/happy', ...happy },
    { id: 2, kind: 'album', title: 'New album: Kid A', body: 'Radiohead.', url: './#week', endpoint: 'https://push.example.com/gone', ...gone },
    { id: 3, kind: 'test', title: 'For the Record', body: 'Notifications work.', url: './', endpoint: 'https://push.example.com/flaky', ...flaky },
  ].map(({ keys, authSecret, ...j }) => j);
  const calls = [];
  const delivered = [];
  const fakeFetch = async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/rest/v1/rpc/push_claim')) return new Response(JSON.stringify(jobs));
    if (url.endsWith('/rest/v1/rpc/push_done')) return new Response(null, { status: 204 });
    if (url.endsWith('/happy')) {
      assert.equal(init.headers['Content-Encoding'], 'aes128gcm');
      assert.match(init.headers.Authorization, /^vapid t=/);
      delivered.push(JSON.parse(await decrypt(new Uint8Array(init.body), happy.keys, happy.authSecret)));
      return new Response('', { status: 201 });
    }
    if (url.endsWith('/gone')) return new Response('expired', { status: 410 });
    return new Response('try later', { status: 503 });
  };
  const env = {
    SUPABASE_URL: 'https://abcdefgh.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'eyJ.a.b',
    VAPID_PUBLIC_KEY: vapid.publicKey, VAPID_PRIVATE_KEY: vapid.privateKey, VAPID_SUBJECT: vapid.subject,
  };
  const result = await handle(env, fakeFetch);
  assert.equal(result.claimed, 3);
  assert.equal(result.delivered, 1);
  assert.deepEqual(delivered, [{ title: 'New album: Kid A', body: 'Radiohead.', url: './#week', tag: 'album' }]);
  const claim = calls.find((c) => c.url.endsWith('push_claim'));
  assert.equal(claim.init.headers.Authorization, 'Bearer eyJ.a.b');
  const done = JSON.parse(calls.find((c) => c.url.endsWith('push_done')).init.body);
  assert.deepEqual(done.p_sent.sort(), [1, 2], 'delivered, or gone for good; the 503 waits for a retry');
  assert.deepEqual(done.p_gone, ['https://push.example.com/gone']);
  assert.deepEqual(done.p_ok, ['https://push.example.com/happy']);
});

await step('with nothing queued, it just says so', async () => {
  const vapid = await newVapid();
  const result = await handle({
    SUPABASE_URL: 'https://abcdefgh.supabase.co', SUPABASE_SECRET_KEYS: JSON.stringify({ default: 'sb_secret_x' }),
    SUPABASE_SERVICE_ROLE_KEY: 'eyJ.legacy.key',
    VAPID_PUBLIC_KEY: vapid.publicKey, VAPID_PRIVATE_KEY: vapid.privateKey,
  }, async (url, init) => {
    assert.equal(init.headers.apikey, 'sb_secret_x', 'the new-style secret key wins over the legacy one');
    assert.equal(init.headers.Authorization, undefined, 'new-style secret keys go in apikey only');
    return new Response('[]');
  });
  assert.equal(result.claimed, 0);
});

console.log(`\n${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
