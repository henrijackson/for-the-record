// Phone notifications: turning them on and off for this phone, and telling the club where to send
// them. The club's sender (supabase/functions/notify) sends them; sw.js shows them.
import { SUPABASE_URL, VAPID_PUBLIC_KEY } from './config.js';

const SENDER = SUPABASE_URL ? `${SUPABASE_URL.replace(/\/+$/, '')}/functions/v1/notify` : '';

const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent)
  || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = () => window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true;

// What this phone can do: 'ok', 'unconfigured' (the club has no notification key), 'ios-install'
// (an iPhone that isn't running the app from its home screen) or 'unsupported'.
export function pushSupport() {
  if (!VAPID_PUBLIC_KEY || !SENDER) return 'unconfigured';
  if ('serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window) return 'ok';
  return isIOS() && !isStandalone() ? 'ios-install' : 'unsupported';
}

function keyBytes(b64u) {
  const b64 = b64u.replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4)), (c) => c.charCodeAt(0));
}
// Was this subscription made with the club's current key? (If the key ever changes, old ones stop working.)
function madeWithOurKey(sub) {
  const key = sub.options?.applicationServerKey;
  if (!key) return true; // the browser doesn't say: assume so
  const a = new Uint8Array(key);
  const b = keyBytes(VAPID_PUBLIC_KEY);
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

async function registration() {
  const reg = await navigator.serviceWorker.getRegistration();
  if (!reg) await navigator.serviceWorker.register('sw.js');
  const timeout = new Promise((_, fail) => setTimeout(
    () => fail(new Error('The app’s background helper didn’t start. Close the app, open it again, and try once more.')), 10_000));
  return Promise.race([navigator.serviceWorker.ready, timeout]);
}
async function currentSubscription() {
  const reg = await navigator.serviceWorker.getRegistration();
  return reg ? reg.pushManager.getSubscription() : null;
}

// This phone's state: 'on', 'off', 'denied', or one of pushSupport()'s answers.
export async function pushStatus() {
  const support = pushSupport();
  if (support !== 'ok') return support;
  if (Notification.permission === 'denied') return 'denied';
  try {
    const sub = await currentSubscription();
    return sub && Notification.permission === 'granted' ? 'on' : 'off';
  } catch {
    return 'off';
  }
}

async function subscribe(reg) {
  return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(VAPID_PUBLIC_KEY) });
}
function save(rpc, sub) {
  const j = sub.toJSON();
  return rpc('save_push_subscription', {
    p: { endpoint: j.endpoint, p256dh: j.keys?.p256dh, auth: j.keys?.auth, user_agent: navigator.userAgent },
    p_sender_url: SENDER,
  });
}

// Call this straight from a tap: an iPhone only asks for permission when the tap started it.
export async function enablePush(rpc) {
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') return permission === 'denied' ? 'denied' : 'off';
  const reg = await registration();
  let sub = await reg.pushManager.getSubscription();
  if (sub && !madeWithOurKey(sub)) { await sub.unsubscribe().catch(() => {}); sub = null; }
  if (!sub) sub = await subscribe(reg);
  await save(rpc, sub);
  return 'on';
}

export async function disablePush(rpc) {
  const sub = await currentSubscription();
  if (sub) {
    await rpc('delete_push_subscription', { p_endpoint: sub.endpoint }).catch(() => {});
    await sub.unsubscribe().catch(() => {});
  }
  return 'off';
}

// Each time the app opens: re-send this phone's address (push services change it now and then).
// From the admin's phone this also tells the club where its sender is.
export async function refreshPush(rpc) {
  if (pushSupport() !== 'ok' || Notification.permission !== 'granted') return;
  let sub = await currentSubscription();
  if (!sub) return;
  if (!madeWithOurKey(sub)) {
    await sub.unsubscribe().catch(() => {});
    sub = await subscribe(await registration());
  }
  await save(rpc, sub);
}
