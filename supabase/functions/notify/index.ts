// @ts-nocheck
// For the Record: sends the phone notifications waiting in the club's database (public.push_outbox).
// The database calls this whenever it queues something, and its 5-minute timer calls it too.
//
// Secrets it needs (set with `supabase secrets set`): VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT.
// It's deployed with JWT checks off, because the database calls it without signing in. That's safe:
// it never takes instructions from the request, it only sends what the database has queued.
import { sendPush } from './webpush.js';

const delivered = (status) => status >= 200 && status < 300;

// Supabase hands every function the project's keys. The new-style secret keys come as a JSON
// dictionary (SUPABASE_SECRET_KEYS); the older service_role key is retired in 2027, so it's the fallback.
export function serviceKey(env) {
  try {
    const keys = JSON.parse(env.SUPABASE_SECRET_KEYS || '{}');
    const key = keys && (keys.default || Object.values(keys)[0]);
    if (typeof key === 'string' && key) return key;
  } catch { /* not JSON: fall through */ }
  return env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SECRET_KEY;
}

export async function handle(env, fetchImpl = fetch) {
  const key = serviceKey(env);
  if (!env.SUPABASE_URL || !key) throw new Error('Missing the Supabase address or service key.');
  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY) throw new Error('Missing the VAPID keys (see SETUP.md).');
  const headers = { apikey: key, 'Content-Type': 'application/json' };
  if (key.split('.').length === 3) headers.Authorization = `Bearer ${key}`; // the classic service_role key is a JWT
  const rpc = async (fn, args) => {
    const res = await fetchImpl(`${env.SUPABASE_URL}/rest/v1/rpc/${fn}`, { method: 'POST', headers, body: JSON.stringify(args) });
    const text = await res.text();
    if (!res.ok) throw new Error(`${fn} failed (${res.status}): ${text.slice(0, 200)}`);
    return text ? JSON.parse(text) : null;
  };
  const vapid = { publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY, subject: env.VAPID_SUBJECT || 'https://example.com/' };

  const jobs = (await rpc('push_claim', { p_limit: 100 })) || [];
  const results = await Promise.all(jobs.map(async (j) => {
    try {
      const r = await sendPush(
        { endpoint: j.endpoint, p256dh: j.p256dh, auth: j.auth },
        { title: j.title, body: j.body, url: j.url, tag: j.kind },
        vapid, { ttl: j.kind === 'test' ? 600 : 43200, fetchImpl },
      );
      return { j, ...r };
    } catch (e) {
      return { j, status: 0, text: String(e?.message || e) };
    }
  }));

  // A notification is done once any of the person's phones took it, or all of them refused it
  // for good (a 4xx other than "slow down"). Anything else is tried again later.
  const sent = [];
  for (const id of new Set(jobs.map((j) => j.id))) {
    const rs = results.filter((r) => r.j.id === id);
    if (rs.some((r) => delivered(r.status)) || rs.every((r) => r.status >= 400 && r.status < 500 && r.status !== 429)) sent.push(id);
  }
  const gone = results.filter((r) => r.status === 404 || r.status === 410).map((r) => r.j.endpoint);
  const ok = results.filter((r) => delivered(r.status)).map((r) => r.j.endpoint);
  if (jobs.length) await rpc('push_done', { p_sent: sent, p_gone: gone, p_ok: ok });
  return {
    claimed: jobs.length,
    delivered: ok.length,
    gone: gone.length,
    problems: results.filter((r) => !delivered(r.status)).map((r) => `${r.status} ${r.text}`.trim()),
  };
}

if (globalThis.Deno) {
  Deno.serve(async () => {
    try {
      return Response.json(await handle(Deno.env.toObject()));
    } catch (e) {
      console.error(e);
      return new Response(String(e?.message || e), { status: 500 });
    }
  });
}
