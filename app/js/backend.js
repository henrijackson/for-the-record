// Connects the app to the club's Supabase project, or to the local demo when config.js is empty.
import { SUPABASE_URL, SUPABASE_KEY } from './config.js';

// On this computer, adding ?demo to the address runs the demo even once config.js is filled in.
const localDemo = /^(localhost|127\.0\.0\.1)$/.test(location.hostname) && new URLSearchParams(location.search).has('demo');

export async function createBackend() {
  if (!SUPABASE_URL || !SUPABASE_KEY || localDemo) {
    const { createDemoBackend } = await import('./demo.js');
    return createDemoBackend();
  }
  return createSupabaseBackend(SUPABASE_URL, SUPABASE_KEY);
}

const OFFLINE = "Couldn't reach the club. Check your connection and try again.";

function friendly(message) {
  const m = String(message || '');
  if (/failed to fetch|networkerror|load failed|network request failed/i.test(m)) return OFFLINE;
  if (/jwt expired/i.test(m)) return 'Your sign-in expired. Close and reopen the app, or sign in again.';
  if (/invalid login credentials/i.test(m)) return "That email and password don't match.";
  if (/email not confirmed/i.test(m)) return 'Confirm your email first: look for the link in your inbox.';
  if (/signups? not allowed|signup.*disabled/i.test(m)) return 'New accounts are closed. Ask the club admin to open them.';
  if (/user already registered|already been registered/i.test(m)) return 'There is already an account with that email. Sign in instead.';
  if (/password should be at least/i.test(m)) return 'Use a password of at least 6 characters.';
  if (/unable to validate email|invalid email/i.test(m)) return "That email address doesn't look right.";
  return m || 'Something went wrong. Try again.';
}

function createSupabaseBackend(url, key) {
  const sb = window.supabase.createClient(url, key, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: 'implicit' },
  });
  const check = ({ data, error }) => {
    if (error) throw new Error(friendly(error.message));
    return data;
  };
  return {
    mode: 'live',
    async rpc(fn, args = {}) {
      let res;
      try { res = await sb.rpc(fn, args); } catch (e) { throw new Error(friendly(e.message)); }
      return check(res);
    },
    auth: {
      async session() { return check(await sb.auth.getSession()).session; },
      async signIn(email, password) { check(await sb.auth.signInWithPassword({ email, password })); },
      async signUp(email, password) {
        const data = check(await sb.auth.signUp({ email, password }));
        return { needsConfirm: !data.session };
      },
      async sendReset(email) {
        check(await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname }));
      },
      async setPassword(password) { check(await sb.auth.updateUser({ password })); },
      async signOut() { await sb.auth.signOut(); },
      onChange(cb) { sb.auth.onAuthStateChange((event, session) => cb(event, session)); },
    },
  };
}
