// The local demo. It runs the club's real database rules (supabase/schema.sql) inside the
// browser with PGlite, a copy of Postgres, so the whole app can be tried without a Supabase
// project: five made-up members, real albums, and a clock you can move forward.
// The demo keeps its data in this browser between visits. Use one tab at a time.
import { cleanTitle } from './music.js';

const PGLITE_SOURCES = [
  '/tools/node_modules/@electric-sql/pglite/dist/index.js', // the local test server
  'https://cdn.jsdelivr.net/npm/@electric-sql/pglite@0.6.4/dist/index.js',
];
const SCHEMA_URL = '../supabase/schema.sql';
// ?demo=scratch runs a throwaway demo in memory, so a second tab doesn't disturb the saved one.
const SCRATCH = new URLSearchParams(location.search).get('demo') === 'scratch';
const DB_NAME = SCRATCH ? undefined : 'idb://for-the-record-demo';
const KEY = SCRATCH ? 'ftr-scratch-' : 'ftr-demo-';
// For testing the Spotify lookups without Spotify: ?demo=scratch&fakespotify answers searches
// with the demo's own albums, under made-up Spotify ids.
const FAKE_SPOTIFY = SCRATCH && new URLSearchParams(location.search).has('fakespotify');

export const PEOPLE = [
  { name: 'Henri', tz: 'America/New_York' },
  { name: 'Maya', tz: 'Europe/Paris' },
  { name: 'Sam', tz: 'America/New_York' },
  { name: 'Theo', tz: 'America/Chicago' },
  { name: 'Priya', tz: 'America/New_York' },
  { name: 'Someone new', tz: 'America/New_York', joins: false },
].map((p, i) => ({ ...p, id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}` }));

// Stand-ins for the parts of Supabase the schema relies on: its roles and auth.uid().
const AUTH_STUB = `
  do $$ begin
    if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
    if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
    if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin; end if;
  end $$;
  create schema if not exists auth;
  create table if not exists auth.users (id uuid primary key, email text);
  create or replace function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  grant usage on schema auth to anon, authenticated;
  grant execute on function auth.uid() to anon, authenticated;
`;

const LINES = [
  'Took two listens, but the back half really opened up for me.',
  'The production is gorgeous. I kept turning it up.',
  "Not really my thing, but I get why people love it.",
  'Perfect for a late-night walk. The sequencing is spot on.',
  'A couple of tracks dragged. The highs are very high, though.',
  "I'd never have picked this myself, which is exactly why I'm glad we did.",
  'Front to back, no skips.',
  'The opener alone is worth it.',
  '',
];

async function loadPGlite() {
  for (const src of PGLITE_SOURCES) {
    try { return (await import(src)).PGlite; } catch { /* try the next source */ }
  }
  throw new Error("The demo database couldn't load. Start the local test server (see README) and reload.");
}

export async function createDemoBackend() {
  const PGlite = await loadPGlite();
  const db = await PGlite.create(DB_NAME);
  const schema = await (await fetch(SCHEMA_URL, { cache: 'no-store' })).text();

  if (SCRATCH) { localStorage.removeItem(`${KEY}offset`); localStorage.removeItem(`${KEY}user`); }
  let offset = Number(localStorage.getItem(`${KEY}offset`)) || 0;
  let user = localStorage.getItem(`${KEY}user`) || PEOPLE[0].id;
  if (!PEOPLE.some((p) => p.id === user)) user = PEOPLE[0].id;
  const nowIso = () => new Date(Date.now() + offset).toISOString();
  const setOffset = (ms) => { offset = ms; localStorage.setItem(`${KEY}offset`, String(ms)); };

  // Call an app function as one of the demo members, the way Supabase would for a signed-in phone.
  async function rpcAs(uid, fn, args = {}) {
    const keys = Object.keys(args);
    const q = `select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) as r`;
    const vals = keys.map((k) => (args[k] !== null && typeof args[k] === 'object' ? JSON.stringify(args[k]) : args[k]));
    return db.transaction(async (tx) => {
      await tx.query("select set_config('request.jwt.claim.sub', $1, true), set_config('app.now', $2, true)", [uid, nowIso()]);
      await tx.exec('set local role authenticated');
      return (await tx.query(q, vals)).rows[0].r;
    });
  }

  async function install() {
    await db.exec(AUTH_STUB);
    await db.exec(schema);
  }

  async function seed() {
    for (const p of PEOPLE) {
      await db.query('insert into auth.users (id, email) values ($1, $2) on conflict do nothing',
        [p.id, `${p.name.toLowerCase().replace(/\W/g, '')}@example.com`]);
    }
    for (const p of PEOPLE.filter((x) => x.joins !== false)) {
      await rpcAs(p.id, 'join_club', { p_name: p.name, p_time_zone: p.tz });
    }
    const albums = await (await fetch('js/demo-albums.json', { cache: 'no-store' })).json();
    const byName = Object.fromEntries(PEOPLE.map((p) => [p.name, p.id]));
    for (const a of albums) {
      const { by, ...album } = a;
      await rpcAs(byName[by] || PEOPLE[0].id, 'suggest_album', { p: { ...album, title: cleanTitle(album.title) } });
    }
    const ids = Object.fromEntries((await db.query('select title, id from public.albums')).rows.map((r) => [r.title, r.id]));
    const heard = [['Maya', 'Kid A'], ['Henri', 'Blue'], ['Theo', 'Blue']];
    for (const [who, title] of heard) {
      if (ids[title]) await rpcAs(byName[who], 'set_heard', { p_album: ids[title], p_heard: true });
    }
    // A couple of listens outside the club, so Records has something in it: Sam took his own
    // suggestion out of the pool to listen now, and Theo couldn't wait for Kid A (sealed for the others).
    const listens = [
      ['Sam', 'Blue', 8.4, 'A Case of You', true, 'Why did nobody make me do this sooner.', true],
      ['Theo', 'Kid A', 9.2, 'Idioteque', true, 'Couldn’t wait. Sorry.', false],
    ];
    for (const [who, title, score, fav, again, body, withdraw] of listens) {
      if (!ids[title]) continue;
      await rpcAs(byName[who], 'log_listen', {
        p_album: ids[title], p: null, p_score: score, p_favorite_track: fav, p_would_relisten: again, p_body: body, p_withdraw: withdraw,
      });
    }
    // Albums heard outside the club, with the details MusicBrainz adds, so the stats have something to show.
    const own = (title, artist, year, genre, country, language, styles, tracks, minutes) => ({
      title, artist, year, genre, country, language, styles, track_count: tracks, duration_ms: minutes * 60000,
      tracks: [], cover_url: '', facts_checked: true,
    });
    const firsts = [
      ['Henri', own('Blonde', 'Frank Ocean', 2016, 'R&B/Soul', 'United States', 'English', ['alternative r&b', 'art pop'], 17, 60), 9.1, 'Self Control', true],
      ['Henri', own('MOTOMAMI', 'ROSALÍA', 2022, 'Latin', 'Spain', 'Spanish', ['flamenco', 'reggaeton', 'art pop'], 16, 42), 7.8, 'SAOKO', true],
      ['Maya', own('Homogenic', 'Björk', 1997, 'Electronic', 'Iceland', 'English', ['art pop', 'trip hop'], 10, 43), 9, 'Jóga', true],
      ['Sam', own('Amassakoul', 'Tinariwen', 2004, 'World', 'Mali', 'Tamashek', ['desert blues', 'tishoumaren'], 11, 55), 7.4, '', null],
      ['Priya', own('Juno', 'Remi Wolf', 2022, 'Alternative', 'United States', 'English', ['funk pop', 'indie pop'], 13, 41), 6.2, 'Quiet on Set', false],
    ];
    for (const [who, album, score, fav, again] of firsts) {
      await rpcAs(byName[who], 'log_listen', {
        p_album: null, p: album, p_score: score, p_favorite_track: fav, p_would_relisten: again, p_body: '', p_withdraw: false,
      });
    }
    const all = Object.fromEntries((await db.query('select title, id from public.albums')).rows.map((r) => [r.title, r.id]));
    const seconds = [['Maya', 'MOTOMAMI', 8.6], ['Maya', 'Blonde', 8.2], ['Theo', 'Blonde', 8], ['Henri', 'Homogenic', 6.9], ['Henri', 'Juno', 7]];
    for (const [who, title, score] of seconds) {
      await rpcAs(byName[who], 'log_listen', {
        p_album: all[title], p: null, p_score: score, p_favorite_track: '', p_would_relisten: null, p_body: '', p_withdraw: false,
      });
    }
  }

  await install();
  if ((await db.query('select count(*)::int as n from public.members')).rows[0].n === 0) await seed();

  const randomReview = (album) => {
    const score = Math.min(10, Math.max(3, Math.round((6.8 + (Math.random() + Math.random() + Math.random() - 1.5) * 2.4) * 10) / 10));
    const tracks = album?.tracks || [];
    return {
      p_score: score,
      p_favorite_track: tracks.length ? tracks[Math.floor(Math.random() * tracks.length)].name : '',
      p_would_relisten: score >= 6.5 ? Math.random() < 0.85 : Math.random() < 0.25,
      p_body: LINES[Math.floor(Math.random() * LINES.length)],
    };
  };

  const fakeAlbums = FAKE_SPOTIFY ? await (await fetch('js/demo-albums.json', { cache: 'no-store' })).json() : [];
  const fold = (x) => String(x || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const fakeSpotify = (query) => {
    const q = ` ${fold(String(query).replace(/\b(album|artist):/g, ' '))} `;
    return fakeAlbums
      .filter((a) => fold(cleanTitle(a.title)).split(' ').every((w) => q.includes(` ${w} `)))
      .map((a) => ({
        id: `${fold(a.title).replace(/ /g, '')}${'x'.repeat(22)}`.slice(0, 22), name: cleanTitle(a.title), artists: [a.artist.split(' & ')[0]],
        type: 'album', release_date: `${a.year}-01-01`, total_tracks: a.track_count, image: a.cover_url,
      }));
  };

  return {
    mode: 'demo',
    rpc: async (fn, args) => {
      if (FAKE_SPOTIFY && fn === 'spotify_albums') return fakeSpotify(args.p_query);
      const result = await rpcAs(user, fn, args);
      if (FAKE_SPOTIFY && result?.joined) result.spotify = true;
      return result;
    },
    auth: {
      session: async () => ({ user: { id: user } }),
      signIn: async () => {}, signUp: async () => ({ needsConfirm: false }),
      sendReset: async () => {}, setPassword: async () => {}, signOut: async () => {},
      onChange: () => {},
    },
    demo: {
      people: PEOPLE,
      get user() { return user; },
      setUser(id) { user = id; localStorage.setItem(`${KEY}user`, id); },
      now: () => new Date(Date.now() + offset),
      shifted: () => Math.abs(offset) > 60_000,
      advance(ms) { setOffset(offset + ms); },
      // Move the clock to just after the next Sunday changeover.
      toChangeover(state) { setOffset(Date.parse(state.next_week_starts) + 60_000 - Date.now()); },
      // Other members put reviews on the record for the current week: one of them, or all.
      async othersReview(state, all) {
        const week = state.current;
        if (!week?.album) throw new Error('There is no album this week.');
        if (week.revealed_at) throw new Error('This week is already revealed.');
        const waiting = week.progress.filter((p) => !p.submitted && p.user_id !== user);
        if (!waiting.length) throw new Error('Everyone else is already on the record.');
        const who = all ? waiting : [waiting[Math.floor(Math.random() * waiting.length)]];
        for (const p of who) {
          await rpcAs(p.user_id, 'save_review', { p_week: week.id, ...randomReview(week.album), p_submit: true });
        }
        return who.map((p) => p.name);
      },
      async reset() {
        await db.exec(`drop schema if exists public cascade; create schema public;
          grant usage on schema public to public; drop schema if exists auth cascade;`);
        setOffset(0);
        user = PEOPLE[0].id;
        localStorage.setItem(`${KEY}user`, user);
        Object.keys(localStorage).filter((k) => k.startsWith('ftr-draft:')).forEach((k) => localStorage.removeItem(k));
        await install();
        await seed();
      },
    },
  };
}
