// Tests the database rules in supabase/schema.sql against a real Postgres (PGlite, in memory).
// Run from the tools folder:  node test-sql.mjs
import { PGlite } from '@electric-sql/pglite';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

const schema = await readFile(new URL('../supabase/schema.sql', import.meta.url), 'utf8');
const db = new PGlite();

// Stand-ins for the parts of Supabase the schema relies on.
await db.exec(`
  create role anon nologin; create role authenticated nologin; create role service_role nologin;
  create schema auth;
  create table auth.users (id uuid primary key, email text);
  create function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  grant usage on schema auth to anon, authenticated;
  grant execute on function auth.uid() to anon, authenticated;
`);

const results = [];
async function step(name, fn) {
  try { await fn(); results.push(true); console.log('  ok    ' + name); }
  catch (e) { results.push(false); console.log('  FAIL  ' + name + '\n        ' + String(e.message || e).split('\n').join('\n        ')); }
}

const U = {};
['henri', 'ana', 'ben', 'cleo', 'dev', 'eve'].forEach((n, i) => (U[n] = `00000000-0000-4000-8000-00000000000${i + 1}`));
let now = '';
const et = (s) => `${s} America/New_York`;

// Call an app function as a signed-in user, the way the app does through Supabase.
async function call(user, fn, args = {}) {
  const keys = Object.keys(args);
  const q = `select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) as r`;
  const vals = keys.map((k) => (args[k] !== null && typeof args[k] === 'object' ? JSON.stringify(args[k]) : args[k]));
  await db.exec(`set request.jwt.claim.sub = '${user || ''}'; set app.now = '${now}'; set role authenticated;`);
  try { return (await db.query(q, vals)).rows[0].r; }
  finally { await db.exec('reset role;'); }
}
async function fails(user, fn, args, re) {
  let err;
  try { await call(user, fn, args); } catch (e) { err = e; }
  assert.ok(err, `${fn} should have been refused`);
  assert.match(err.message, re);
}
async function sql(q, params) { await db.exec(`set app.now = '${now}';`); return (await db.query(q, params)).rows; }
const rv = (week, score, submit, x = {}) => ({
  p_week: week, p_score: score, p_favorite_track: x.fav ?? '', p_would_relisten: x.relisten ?? null,
  p_body: x.body ?? '', p_submit: submit,
});

let appleId = 1000;
const by = {};
const album = (title, artist, genre, extra = {}) => ({
  title, artist, genre, year: 2000, country: 'United Kingdom', language: 'English',
  cover_url: 'https://example.com/cover.jpg', apple_id: ++appleId, track_count: 2, duration_ms: 400000,
  tracks: [{ n: 1, name: 'Intro', ms: 200000 }, { n: 2, name: 'Outro', ms: 200000 }], pitch: 'Trust me on this one', ...extra,
});
async function suggest(who, a) { by[a.title] = who; return call(U[who], 'suggest_album', { p: a }); }
const idOf = async (title) => (await call(U.henri, 'get_state')).pool.find((a) => a.title === title)?.id;

console.log('\nFor the Record: database tests\n');

await step('schema loads', () => db.exec(schema));
await step('schema can be run a second time', () => db.exec(schema));
for (const [n, id] of Object.entries(U)) await db.query('insert into auth.users (id, email) values ($1, $2)', [id, `${n}@example.com`]);

await step('no direct table access, internal functions locked', async () => {
  await db.exec(`set request.jwt.claim.sub = '${U.henri}'; set role authenticated;`);
  try {
    await assert.rejects(db.query('select * from public.albums'), /permission denied/);
    await assert.rejects(db.query('select public.open_week(1)'), /permission denied/);
    await assert.rejects(db.query('select public.draw_album(1)'), /permission denied/);
  } finally { await db.exec('reset role;'); }
});
await step('signed-out callers are turned away', () => fails(null, 'get_state', {}, /sign in/));

now = et('2026-12-31 09:00');
await step('first member becomes the admin', async () => {
  const s = await call(U.henri, 'join_club', { p_name: 'Henri', p_time_zone: 'America/New_York' });
  assert.equal(s.joined, true);
  assert.equal(s.me.is_admin, true);
});
await step('others join as members; time zones are checked', async () => {
  let s = await call(U.ana, 'join_club', { p_name: 'Ana', p_time_zone: 'Europe/Berlin' });
  assert.equal(s.me.is_admin, false);
  assert.equal(s.me.time_zone, 'Europe/Berlin');
  s = await call(U.ben, 'join_club', { p_name: 'Ben', p_time_zone: 'Mars/Olympus' });
  assert.equal(s.me.time_zone, 'America/New_York');
  await call(U.cleo, 'join_club', { p_name: 'Cleo', p_time_zone: 'America/New_York' });
  await call(U.dev, 'join_club', { p_name: 'Dev', p_time_zone: 'America/Guayaquil' });
});
await step('names are unique', () => fails(U.eve, 'join_club', { p_name: 'ana' }, /already goes by/));
await step('a non-member only gets the join screen', async () => {
  const s = await call(U.eve, 'get_state');
  assert.equal(s.joined, false);
  assert.equal(s.member_count, 5);
  assert.equal(s.pool, undefined);
});
await step('the club has a size limit', async () => {
  await sql('update club set max_members = 5');
  await fails(U.eve, 'join_club', { p_name: 'Eve' }, /full/);
});

await step('members suggest albums', async () => {
  await suggest('henri', album('H-Rock', 'Artist H1', 'Rock'));
  await suggest('henri', album('H-Jazz', 'Artist H2', 'Jazz'));
  await suggest('ana', album('A-Rock', 'Artist A1', 'Rock'));
  await suggest('ana', album('A-Pop', 'Artist A2', 'Pop'));
  await suggest('ben', album('B-Jazz', 'Artist B1', 'Jazz'));
  await suggest('ben', album('B-World', 'Artist B2', 'World'));
  await suggest('cleo', album('C-Pop', 'Artist C1', 'Pop'));
  await suggest('cleo', album('C-Folk', 'Artist C2', 'Folk', { spotify_id: '4m2880jivSbbyEGAKfITCa' }));
  await suggest('dev', album('D-Rock', 'Artist D1', 'Rock'));
  const s = await suggest('dev', album('D-Soul', 'Artist D2', 'Soul'));
  assert.equal(s.pool.length, 10);
  assert.equal(s.pool.find((a) => a.title === 'C-Folk').spotify_url, 'https://open.spotify.com/album/4m2880jivSbbyEGAKfITCa');
});
await step('duplicates and bad input are refused', async () => {
  await fails(U.ben, 'suggest_album', { p: { title: 'h-rock', artist: 'artist h1', year: 2000 } }, /already in the pool/);
  await fails(U.ben, 'suggest_album', { p: album('Other', 'X', 'Rock', { spotify_id: '4m2880jivSbbyEGAKfITCa' }) }, /already in the pool/);
  await fails(U.ben, 'suggest_album', { p: album('Other', 'X', 'Rock', { spotify_id: 'nope' }) }, /Spotify/);
  await fails(U.ben, 'suggest_album', { p: album('Other', 'X', 'Rock', { pitch: 'x'.repeat(201) }) }, /pitch/);
  await fails(U.ben, 'suggest_album', { p: { title: '', artist: 'X' } }, /title and an artist/);
  await fails(U.eve, 'suggest_album', { p: album('Other', 'X', 'Rock') }, /not in the club/);
});
await step('the pool hides who suggested what', async () => {
  const s = await call(U.ana, 'get_state');
  assert.deepEqual(s.pool.filter((a) => a.mine).map((a) => a.title).sort(), ['A-Pop', 'A-Rock']);
  assert.ok(s.pool.every((a) => !('suggested_by' in a) && !('locked_by' in a)));
});
await step('editing suggestions', async () => {
  const id = await idOf('C-Folk');
  let s = await call(U.cleo, 'update_album', { p_album: id, p: { pitch: 'New pitch', country: 'Ireland' } });
  const a = s.pool.find((x) => x.id === id);
  assert.equal(a.pitch, 'New pitch');
  assert.equal(a.country, 'Ireland');
  assert.equal(a.genre, 'Folk');
  await fails(U.ben, 'update_album', { p_album: id, p: { pitch: 'Hijack' } }, /Only whoever suggested it/);
  s = await call(U.henri, 'update_album', { p_album: id, p: { genre: 'Folk Rock' } });
  assert.equal(s.pool.find((x) => x.id === id).genre, 'Folk Rock');
});
await step('"I\'ve heard it" labels', async () => {
  const id = await idOf('B-World');
  let s = await call(U.cleo, 'set_heard', { p_album: id, p_heard: true });
  assert.deepEqual(s.pool.find((x) => x.id === id).heard_by, ['Cleo']);
  assert.equal(s.pool.find((x) => x.id === id).heard_by_me, true);
  s = await call(U.cleo, 'set_heard', { p_album: id, p_heard: false });
  assert.deepEqual(s.pool.find((x) => x.id === id).heard_by, []);
});
await step('locking weeks', async () => {
  const dRock = await idOf('D-Rock'), aRock = await idOf('A-Rock'), hJazz = await idOf('H-Jazz');
  let s = await call(U.dev, 'lock_album', { p_album: dRock, p_starts_on: '2027-01-03' });
  assert.equal(s.pool.find((a) => a.id === dRock).locked_week, 1);
  assert.equal(s.pool.find((a) => a.id === dRock).locked_by_me, true);
  s = await call(U.cleo, 'lock_album', { p_album: aRock, p_starts_on: '2027-01-10' });
  assert.equal(s.upcoming.find((w) => w.week === 2).locked, true);
  await fails(U.cleo, 'lock_album', { p_album: hJazz, p_starts_on: '2027-01-17' }, /already have a week locked/);
  await fails(U.ben, 'lock_album', { p_album: hJazz, p_starts_on: '2027-01-10' }, /already locked that week/);
  await fails(U.ben, 'lock_album', { p_album: aRock, p_starts_on: '2027-01-17' }, /already locked in/);
  await fails(U.ben, 'lock_album', { p_album: hJazz, p_starts_on: '2027-01-12' }, /listed weeks/);
  const benSees = (await call(U.ben, 'get_state')).pool.find((a) => a.id === aRock);
  assert.equal(benSees.locked_by_me, false);
  assert.equal(benSees.locked_week, null, "other people's locks stay a surprise");
});
await step('before week 1 there is no current week', async () => {
  const s = await call(U.henri, 'get_state');
  assert.equal(s.current, null);
  assert.equal(new Date(s.next_week_starts).toISOString(), '2027-01-04T04:00:00.000Z');
  assert.equal(s.upcoming[0].week, 1);
  assert.equal(s.upcoming.length, 12);
});

now = et('2027-01-03 23:00:30');
await step('week 1 opens Sunday at 11pm with the locked album', async () => {
  const s = await call(U.ana, 'get_state');
  assert.equal(s.current.id, 1);
  assert.equal(s.current.chosen_by, 'lock');
  assert.equal(s.current.album.title, 'D-Rock');
  assert.equal(s.current.album.tracks.length, 2);
  assert.equal(new Date(s.current.ends_at).toISOString(), '2027-01-11T04:00:00.000Z');
  assert.equal(s.current.suggester, null);
  assert.equal(s.current.suggested_by_me, false);
  assert.ok(!s.pool.some((a) => a.title === 'D-Rock'));
  assert.equal((await call(U.dev, 'get_state')).current.suggested_by_me, true);
  // Dev's lock is used up, so Dev can lock again.
  await call(U.dev, 'lock_album', { p_album: await idOf('H-Jazz'), p_starts_on: '2027-01-24' });
});
await step('drafts stay private and reviews stay sealed', async () => {
  let s = await call(U.ana, 'save_review', rv(1, 7.25, false, { fav: 'Intro', relisten: true, body: 'Grew on me' }));
  assert.equal(Number(s.current.my_review.score), 7.3);
  assert.equal(s.current.my_review.submitted_at, null);
  s = await call(U.ben, 'save_review', rv(1, 8, true, { fav: 'Outro', relisten: false, body: 'Big fan' }));
  assert.equal(s.current.progress.find((p) => p.name === 'Ben').submitted, true);
  assert.equal(s.current.progress.find((p) => p.name === 'Ana').submitted, false);
  s = await call(U.ana, 'get_state');
  assert.equal(s.current.reviews, null);
  assert.equal(s.current.average, null);
  assert.equal(s.current.my_review.body, 'Grew on me');
});
await step('review rules', async () => {
  await fails(U.cleo, 'save_review', rv(1, null, true), /Add a score/);
  await fails(U.cleo, 'save_review', rv(1, 10.5, false), /0\.0 to 10\.0/);
  await fails(U.cleo, 'save_review', rv(2, 5, false), /no album/);
  const s = await call(U.ben, 'save_review', rv(1, 8.4, false, { body: 'Bigger fan' }));
  assert.equal(Number(s.current.my_review.score), 8.4);
  assert.ok(s.current.my_review.submitted_at, 'editing keeps it on the record');
  await fails(U.ben, 'save_review', rv(1, null, false), /Add a score/);
});
await step('the reveal comes early once everyone is in', async () => {
  for (const who of ['ana', 'cleo', 'dev']) await call(U[who], 'save_review', rv(1, 6, true, { body: who }));
  let s = await call(U.ana, 'get_state');
  assert.equal(s.current.revealed_at, null, 'not yet: Henri is missing');
  s = await call(U.henri, 'save_review', rv(1, 9, true));
  assert.ok(s.current.revealed_at);
  assert.equal(s.current.reviews.length, 5);
  assert.equal(s.current.reviews[0].name, 'Henri');
  assert.equal(Number(s.current.average), 7.1);
  assert.equal(s.current.suggester.name, 'Dev');
  await fails(U.ben, 'save_review', rv(1, 5, false), /locked/);
});

now = et('2027-01-10 23:00:30');
await step('week 2 opens with the locked album; week 1 becomes last week', async () => {
  const s = await call(U.henri, 'get_state');
  assert.equal(s.current.id, 2);
  assert.equal(s.current.album.title, 'A-Rock');
  assert.equal(s.current.chosen_by, 'lock');
  assert.equal(s.previous.id, 1);
  assert.equal(s.previous.reviews.length, 5);
});
await step('the deadline reveals whoever is in; late reviews are marked and counted', async () => {
  for (const who of ['henri', 'ana', 'ben']) await call(U[who], 'save_review', rv(2, 5, true));
  now = et('2027-01-17 22:59');
  let s = await call(U.cleo, 'get_state');
  assert.equal(s.current.id, 2);
  assert.equal(s.current.revealed_at, null);
  now = et('2027-01-17 23:00:10');
  s = await call(U.cleo, 'get_state');
  assert.equal(s.current.id, 3);
  assert.equal(new Date(s.previous.revealed_at).toISOString(), '2027-01-18T04:00:00.000Z');
  assert.equal(s.previous.reviews.length, 3);
  s = await call(U.cleo, 'save_review', rv(2, 9, true));
  assert.equal(s.previous.reviews.find((r) => r.name === 'Cleo').is_late, true);
  assert.equal(Number(s.previous.average), 6);
  await fails(U.cleo, 'save_review', rv(2, 1, true), /locked/);
});
await step("week 3 is drawn at random, skipping last week's suggester and genre", async () => {
  const s = await call(U.henri, 'get_state');
  assert.equal(s.current.chosen_by, 'draw');
  assert.notEqual(by[s.current.album.title], 'ana');
  assert.notEqual(s.current.album.genre, 'Rock');
});
await step('the draw is random within the rules, and relaxes genre first, then suggester', async () => {
  const picks = new Set();
  for (let i = 0; i < 60; i++) {
    const [r] = await sql('select a.title, a.genre from albums a where a.id = (select public.draw_album(3))');
    assert.notEqual(by[r.title], 'ana');
    assert.notEqual(r.genre, 'Rock');
    picks.add(r.title);
  }
  assert.ok(picks.size >= 3, `only ever picked ${[...picks]}`);
  await db.exec('begin');
  try {
    await db.query(`delete from albums a where not exists (select 1 from weeks w where w.album_id = a.id) and a.title not in ('H-Rock', 'A-Pop')`);
    for (let i = 0; i < 20; i++) {
      const [r] = (await db.query('select title as t from albums where id = (select public.draw_album(3))')).rows;
      assert.equal(r.t, 'H-Rock', 'same genre beats same suggester');
    }
    await db.query(`delete from albums where title = 'H-Rock'`);
    assert.equal((await db.query('select title as t from albums where id = (select public.draw_album(3))')).rows[0].t, 'A-Pop');
    await db.query(`delete from albums where title = 'A-Pop'`);
    assert.equal((await db.query('select public.draw_album(3) as id')).rows[0].id, null);
  } finally { await db.exec('rollback'); }
});
// The draws are random, so these pick whatever is still unlocked in the pool.
const anyFree = async () => (await sql(`select a.id from albums a
  where not exists (select 1 from weeks w where w.album_id = a.id)
    and not exists (select 1 from locks l where l.album_id = a.id) limit 1`))[0].id;
await step('cancelling a lock', async () => {
  const id = await anyFree();
  let s = await call(U.cleo, 'lock_album', { p_album: id, p_starts_on: '2027-02-07' });
  assert.equal(s.pool.find((a) => a.id === id).locked_week, 6);
  s = await call(U.cleo, 'cancel_lock');
  assert.equal(s.pool.find((a) => a.id === id).locked_week, null);
});
await step('only the admin can redraw, pause or remove', async () => {
  await fails(U.ben, 'admin_redraw', {}, /admin/);
  await fails(U.ben, 'admin_set_paused', { p_starts_on: '2027-01-31', p_paused: true }, /admin/);
  await fails(U.ben, 'remove_album', { p_album: await anyFree() }, /admin/);
});
await step('the admin can redraw before anyone has submitted', async () => {
  const before = (await call(U.henri, 'get_state')).current.album.title;
  await call(U.ana, 'save_review', rv(3, 4, false));
  const s = await call(U.henri, 'admin_redraw');
  assert.notEqual(s.current.album.title, before);
  assert.equal(s.current.chosen_by, 'redraw');
  assert.ok(s.pool.some((a) => a.title === before), 'the old album goes back in the pool');
  assert.equal((await call(U.ana, 'get_state')).current.my_review, null, 'drafts for the old album are cleared');
  await call(U.ben, 'save_review', rv(3, 7, true));
  await fails(U.henri, 'admin_redraw', {}, /on the record/);
});
await step('pausing a week releases its lock and leaves it empty', async () => {
  let s = await call(U.henri, 'admin_set_paused', { p_starts_on: '2027-01-24', p_paused: true });
  const w4 = s.upcoming.find((w) => w.week === 4);
  assert.equal(w4.paused, true);
  assert.equal(w4.locked, false);
  assert.equal((await call(U.dev, 'get_state')).pool.find((a) => a.title === 'H-Jazz').locked_week, null);
  await fails(U.dev, 'lock_album', { p_album: await idOf('H-Jazz'), p_starts_on: '2027-01-24' }, /taking that week off/);
  now = et('2027-01-24 23:05');
  s = await call(U.henri, 'get_state');
  assert.equal(s.current.id, 4);
  assert.equal(s.current.album, null);
  assert.equal(s.current.chosen_by, 'paused');
  await fails(U.ana, 'save_review', rv(4, 5, true), /no album/);
});
await step('played albums stay in the catalogue', async () => {
  const [w1] = await sql('select album_id from weeks where id = 1');
  await fails(U.henri, 'remove_album', { p_album: w1.album_id }, /stay in the catalogue/);
});
await step('weeks nobody opened are skipped, and daylight saving keeps 11pm', async () => {
  now = et('2027-03-15 09:00');
  const s = await call(U.henri, 'get_state');
  assert.equal(s.current.id, 11);
  assert.equal(s.previous.id, 4);
  assert.equal(new Date(s.current.starts_at).toISOString(), '2027-03-15T03:00:00.000Z');
  assert.equal(new Date(s.current.ends_at).toISOString(), '2027-03-22T03:00:00.000Z');
  const weeks = await sql('select id, revealed_at is not null as revealed from weeks order by id');
  assert.deepEqual(weeks.map((w) => w.id), [1, 2, 3, 4, 11]);
  assert.ok(weeks.filter((w) => w.id < 11).every((w) => w.revealed));
});
await step('an empty pool leaves the week empty until the admin draws', async () => {
  let s = await call(U.henri, 'get_state');
  for (const a of s.pool) s = await call(U.henri, 'remove_album', { p_album: a.id });
  assert.equal(s.pool.length, 0);
  now = et('2027-03-21 23:01');
  s = await call(U.henri, 'get_state');
  assert.equal(s.current.id, 12);
  assert.equal(s.current.chosen_by, 'empty');
  assert.equal(s.current.album, null);
  await suggest('ana', album('Fresh', 'New Artist', 'Ambient'));
  s = await call(U.henri, 'admin_redraw');
  assert.equal(s.current.album.title, 'Fresh');
});

await step("Spotify lookups are for members, and say when Spotify isn't set up", async () => {
  await fails(U.eve, 'spotify_albums', { p_query: 'kid a radiohead' }, /not in the club/);
  await fails(U.ana, 'spotify_albums', { p_query: 'kid a radiohead' }, /isn't connected/);
  assert.equal((await call(U.ana, 'get_state')).spotify, false);
  await db.exec(`set request.jwt.claim.sub = '${U.ana}'; set role authenticated;`);
  try {
    await assert.rejects(db.query('select * from public.spotify_token'), /permission denied/);
    await assert.rejects(db.query('select public.spotify_access_token()'), /permission denied/);
  } finally { await db.exec('reset role;'); }
});

// --- Records: listens outside the weekly album ---------------------------------------------
const listen = (score, x = {}) => ({
  p_score: score, p_favorite_track: x.fav ?? '', p_would_relisten: x.relisten ?? null, p_body: x.body ?? '', p_withdraw: x.withdraw ?? false,
});
const rec = async (who, title) => (await call(U[who], 'get_records')).find((a) => a.title === title);

await step('your own listens: written reviews show, scores wait until you have listened', async () => {
  const r = await call(U.ana, 'log_listen', { p_album: null, p: album('Solo One', 'Artist S', 'Jazz'), ...listen(8, { body: 'Late-night record', relisten: true }) });
  const id = r.album_id;
  assert.ok(id);
  assert.ok(!(await call(U.ana, 'get_state')).pool.some((a) => a.id === id), 'a personal listen stays out of the pool');
  let row = await rec('ben', 'Solo One');
  assert.equal(row.status, 'personal');
  assert.equal(row.unlocked, false);
  assert.equal(row.average, null);
  assert.deepEqual(row.listeners.map((l) => l.name), ['Ana']);
  let d = await call(U.ben, 'get_album_detail', { p_album: id });
  assert.equal(d.entries[0].body, 'Late-night record');
  assert.equal(d.entries[0].score, null);
  assert.equal(d.entries[0].would_relisten, null);
  await call(U.ben, 'log_listen', { p_album: id, p: null, ...listen(6) });
  d = await call(U.ben, 'get_album_detail', { p_album: id });
  assert.equal(Number(d.entries[0].score), 8);
  assert.equal(Number(d.my_listen.score), 6);
  row = await rec('ben', 'Solo One');
  assert.equal(Number(row.average), 7);
  assert.equal(Number(row.mine), 6);
});
await step('logging an album from the pool seals it and marks you as having heard it', async () => {
  await suggest('cleo', album('Pool Gem', 'Artist P', 'Folk'));
  const id = await idOf('Pool Gem');
  await call(U.ana, 'log_listen', { p_album: id, p: null, ...listen(9, { body: 'Do not skip track two' }) });
  const s = await call(U.ben, 'get_state');
  assert.deepEqual(s.pool.find((a) => a.id === id).heard_by, ['Ana']);
  const row = await rec('ben', 'Pool Gem');
  assert.equal(row.status, 'pool');
  assert.equal(row.sealed, true);
  const d = await call(U.ben, 'get_album_detail', { p_album: id });
  assert.deepEqual(d.entries, []);
  assert.deepEqual(d.heard_by, ['Ana']);
  assert.equal(Number((await rec('ana', 'Pool Gem')).mine), 9, 'you still see your own');
});
await step('only the suggester can take an album out of the pool by logging it', async () => {
  const id = await idOf('Pool Gem');
  await fails(U.ben, 'log_listen', { p_album: id, p: null, ...listen(5, { withdraw: true }) }, /Only whoever suggested it/);
  await call(U.cleo, 'log_listen', { p_album: id, p: null, ...listen(7, { withdraw: true }) });
  assert.ok(!(await call(U.ben, 'get_state')).pool.some((a) => a.id === id));
  const d = await call(U.ben, 'get_album_detail', { p_album: id });
  assert.equal(d.status, 'personal');
  assert.equal(d.entries.length, 2, 'out of the pool, the listens are no longer sealed');
  assert.ok(d.entries.every((e) => e.score === null), 'but the scores still wait for Ben');
});
await step('suggesting an album someone logged for themselves puts it in the pool', async () => {
  const solo = await rec('dev', 'Solo One');
  const s = await call(U.dev, 'suggest_album', { p: { title: 'Solo One', artist: 'Artist S', year: 2000, pitch: 'Ana and Ben loved it' } });
  const inPool = s.pool.find((a) => a.id === solo.id);
  assert.ok(inPool, 'it joined the pool');
  assert.equal(inPool.mine, true);
  assert.equal(inPool.pitch, 'Ana and Ben loved it');
  await fails(U.ana, 'suggest_album', { p: { title: 'Solo One', artist: 'Artist S', year: 2000 } }, /already in the pool/);
});
await step('removing a pool album that someone logged keeps their listen', async () => {
  await suggest('dev', album('Gem Two', 'Artist G', 'Soul'));
  const id = await idOf('Gem Two');
  await call(U.ana, 'log_listen', { p_album: id, p: null, ...listen(5) });
  await call(U.henri, 'remove_album', { p_album: id });
  assert.ok(!(await call(U.henri, 'get_state')).pool.some((a) => a.id === id));
  assert.equal((await rec('ana', 'Gem Two')).status, 'personal');
});
await step('the draw leaves out albums most of the club has heard', async () => {
  await db.exec('begin');
  try {
    const [x] = (await db.query("select id from albums where title = 'Solo One'")).rows;
    await db.query('delete from albums a where a.in_pool and a.id <> $1 and not exists (select 1 from weeks w where w.album_id = a.id)', [x.id]);
    await db.query('insert into heard (album_id, user_id) values ($1, $2) on conflict do nothing', [x.id, U.cleo]);
    const [y] = (await db.query("insert into albums (title, artist, genre, in_pool) values ('Fresh Ears', 'Artist F', 'Ambient', true) returning id")).rows;
    for (let i = 0; i < 20; i++) {
      assert.equal((await db.query('select public.draw_album(99) as id')).rows[0].id, y.id, 'three of five have heard Solo One');
    }
    await db.query('delete from albums where id = $1', [y.id]);
    assert.equal((await db.query('select public.draw_album(99) as id')).rows[0].id, x.id, 'unless nothing else is left');
  } finally { await db.exec('rollback'); }
});
await step('club scores stay hidden until you have put in your own review', async () => {
  await call(U.ana, 'save_review', rv(12, 8.5, true, { body: 'Ambient done right', relisten: true }));
  now = et('2027-03-28 23:01');
  let s = await call(U.ben, 'get_state');
  assert.equal(s.previous.id, 12);
  assert.equal(s.previous.unlocked, false);
  assert.equal(s.previous.reviews[0].body, 'Ambient done right');
  assert.equal(s.previous.reviews[0].score, null);
  assert.equal(s.previous.reviews[0].would_relisten, null);
  assert.equal(s.previous.average, null);
  s = await call(U.ana, 'get_state');
  assert.equal(Number(s.previous.reviews[0].score), 8.5);
  assert.equal(Number(s.previous.average), 8.5);
  s = await call(U.ben, 'save_review', rv(12, 6.5, true));
  assert.equal(s.previous.unlocked, true);
  assert.equal(Number(s.previous.average), 7.5);
  const d = await call(U.ben, 'get_album_detail', { p_album: s.previous.album.id });
  assert.equal(Number(d.week.average), 7.5);
  await fails(U.ben, 'log_listen', { p_album: s.previous.album.id, p: null, ...listen(5) }, /club's album in week 12/);
});
await step('saving albums for later', async () => {
  let r = await call(U.ben, 'set_saved', { p_album: null, p: album('Later One', 'Artist L', 'Pop'), p_saved: true });
  const row = r.records.find((a) => a.title === 'Later One');
  assert.equal(row.saved, true);
  assert.ok(!(await call(U.ana, 'get_records')).some((a) => a.title === 'Later One'), 'saves are private');
  r = await call(U.ben, 'set_saved', { p_album: row.id, p: null, p_saved: false });
  assert.equal((await sql("select count(*)::int as n from albums where title = 'Later One'"))[0].n, 0, 'unsaved and unheard, it is forgotten');
});
await step('records tables and helpers are locked away', async () => {
  await db.exec("set request.jwt.claim.sub = '" + U.ana + "'; set role authenticated;");
  try {
    await assert.rejects(db.query('select * from public.listens'), /permission denied/);
    await assert.rejects(db.query('select * from public.saved'), /permission denied/);
    await assert.rejects(db.query("select public.find_or_add_album('{}'::jsonb, null)"), /permission denied/);
    await assert.rejects(db.query('select * from public.album_entries(null)'), /permission denied/);
  } finally { await db.exec('reset role;'); }
  await fails(U.eve, 'get_records', {}, /not in the club/);
});

// --- Phone notifications ---------------------------------------------------------------------
const pushKeys = (n) => ({ endpoint: 'https://push.example.com/' + n, p256dh: 'B' + 'x'.repeat(86), auth: 'a'.repeat(22) });
const outbox = (where = 'true') => sql(
  'select o.id, o.kind, o.week_id, o.title, o.body, o.send_after, o.sent_at, m.display_name as name ' +
  'from push_outbox o join members m on m.user_id = o.user_id where ' + where + ' order by o.id');
const asSender = async (q) => {
  await db.exec("set app.now = '" + now + "'; set role service_role;");
  try { return (await db.query(q)).rows; } finally { await db.exec('reset role;'); }
};

await step('turning notifications on: members only, sane keys, and only the admin says where the sender is', async () => {
  await fails(U.eve, 'save_push_subscription', { p: pushKeys('eve'), p_sender_url: null }, /not in the club/);
  await fails(U.ana, 'save_push_subscription', { p: { ...pushKeys('ana'), endpoint: 'http://insecure.example.com' }, p_sender_url: null }, /address/);
  await fails(U.ana, 'save_push_subscription', { p: { ...pushKeys('ana'), auth: 'short' }, p_sender_url: null }, /key/);
  let r = await call(U.ana, 'save_push_subscription', { p: pushKeys('ana'), p_sender_url: 'https://abcdefgh.supabase.co/functions/v1/notify' });
  assert.equal(r.sender, false, 'Ana is not the admin');
  r = await call(U.henri, 'save_push_subscription', { p: pushKeys('henri'), p_sender_url: 'https://evil.example.com/functions/v1/notify' });
  assert.equal(r.sender, false, 'not a Supabase function address');
  r = await call(U.henri, 'save_push_subscription', { p: pushKeys('henri'), p_sender_url: 'https://abcdefgh.supabase.co/functions/v1/notify' });
  assert.equal(r.sender, true);
  assert.equal((await call(U.ana, 'get_state')).push_ready, true);
  await call(U.ben, 'join_club', { p_name: 'Ben', p_time_zone: 'Europe/Paris' }); // Ben moves to Paris
  await call(U.ben, 'save_push_subscription', { p: pushKeys('ben'), p_sender_url: null });
  await suggest('cleo', album('Spring One', 'Artist Q', 'Pop'));
  await suggest('dev', album('Spring Two', 'Artist R', 'Funk'));
});
await step('the Sunday changeover queues the new album, held until 8 AM for anyone asleep', async () => {
  now = et('2027-04-04 23:01');
  await call(U.cleo, 'get_state');
  const rows = await outbox("o.kind = 'album'");
  assert.deepEqual(rows.map((r) => r.name).sort(), ['Ana', 'Ben', 'Henri'], 'only people with notifications on');
  const henri = rows.find((r) => r.name === 'Henri'); // New York
  assert.match(henri.title, /^New album: Spring/);
  assert.match(henri.body, /^Artist [QR]\. Reviews are due Sunday at 11:00 PM\. Last week’s reviews are out too\.$/);
  assert.equal(new Date(henri.send_after).toISOString(), '2027-04-05T03:01:00.000Z', '11:01 PM in New York: right away');
  assert.match(rows.find((r) => r.name === 'Ana').body, /Monday at 5:00 AM/, 'Ana is in Berlin');
  const ben = rows.find((r) => r.name === 'Ben');
  assert.match(ben.body, /Reviews are due Monday at 5:00 AM\./);
  assert.equal(new Date(ben.send_after).toISOString(), '2027-04-05T06:00:00.000Z', '5 AM in Paris: wait until 8');
  await call(U.cleo, 'get_state');
  assert.equal((await outbox("o.kind = 'album'")).length, 3, 'no doubles');
});
await step('an early reveal tells everyone except the last one in', async () => {
  now = et('2027-04-06 21:30');
  for (const who of ['ana', 'ben', 'cleo', 'dev']) await call(U[who], 'save_review', rv(14, 7, true));
  assert.equal((await outbox("o.kind = 'reveal'")).length, 0);
  await call(U.henri, 'save_review', rv(14, 8, true));
  const rows = await outbox("o.kind = 'reveal' and o.week_id = 14");
  assert.deepEqual(rows.map((r) => r.name).sort(), ['Ana', 'Ben']);
  assert.equal(rows[0].title, 'Everyone’s in');
  assert.equal(new Date(rows.find((r) => r.name === 'Ben').send_after).toISOString(), '2027-04-07T06:00:00.000Z');
});
await step('the last call: 10 AM on the last day before the deadline, only if your review is not in', async () => {
  now = et('2027-04-11 23:05');
  const s = await call(U.ana, 'get_state');
  assert.equal(s.current.id, 15);
  assert.ok(s.current.album, 'week 15 has an album');
  await call(U.ana, 'save_review', rv(15, 6, true));
  now = et('2027-04-18 03:59');
  await sql('select public.queue_last_calls()');
  assert.equal((await outbox("o.kind = 'last_call'")).length, 0);
  now = et('2027-04-18 04:01'); // 10:01 AM in Paris; Ben's deadline there is 5 AM Monday
  await sql('select public.queue_last_calls()');
  let rows = await outbox("o.kind = 'last_call'");
  assert.deepEqual(rows.map((r) => r.name), ['Ben']);
  assert.match(rows[0].title, /^Last call: Spring/);
  assert.match(rows[0].body, /^Your review is due Monday at 5:00 AM\./);
  now = et('2027-04-18 10:01');
  await sql('select public.queue_last_calls()');
  await sql('select public.queue_last_calls()');
  rows = await outbox("o.kind = 'last_call'");
  assert.deepEqual(rows.map((r) => r.name).sort(), ['Ben', 'Henri'], 'once each, and nothing for Ana');
  assert.match(rows.find((r) => r.name === 'Henri').body, /due Sunday at 11:00 PM/);
});
await step('test notifications: on demand, one at a time', async () => {
  await fails(U.cleo, 'send_test_push', {}, /Turn on notifications/);
  await call(U.ana, 'send_test_push');
  await fails(U.ana, 'send_test_push', {}, /One test at a time/);
  const tests = await outbox("o.kind = 'test'");
  assert.deepEqual(tests.map((t) => t.name), ['Ana']);
});
await step('the sender collects what is due once, and reports back', async () => {
  now = et('2027-04-18 10:02');
  await fails(U.ana, 'push_claim', { p_limit: 5 }, /permission denied/);
  const [{ r: jobs }] = await asSender('select public.push_claim(100) as r');
  assert.ok(jobs.length >= 5);
  assert.ok(jobs.every((j) => j.endpoint && j.p256dh && j.auth && j.title));
  assert.deepEqual((await asSender('select public.push_claim(100) as r'))[0].r, [], 'each is handed out once');
  const ids = [...new Set(jobs.map((j) => j.id))].join(',');
  await asSender("select public.push_done(array[" + ids + "]::bigint[], array['https://push.example.com/ben']::text[], array['https://push.example.com/ana']::text[])");
  assert.equal((await sql("select count(*)::int as n from push_subscriptions where endpoint like '%/ben'"))[0].n, 0, 'a phone that is gone is forgotten');
  assert.ok((await sql("select last_ok_at from push_subscriptions where endpoint like '%/ana'"))[0].last_ok_at);
  assert.equal((await sql('select count(*)::int as n from push_outbox where id in (' + ids + ') and sent_at is null'))[0].n, 0);
});
await step('turning notifications off, and the tables stay locked', async () => {
  await call(U.ana, 'delete_push_subscription', { p_endpoint: 'https://push.example.com/ana' });
  assert.equal((await sql("select count(*)::int as n from push_subscriptions where endpoint like '%/ana'"))[0].n, 0);
  await db.exec("set request.jwt.claim.sub = '" + U.ana + "'; set role authenticated;");
  try {
    await assert.rejects(db.query('select * from public.push_outbox'), /permission denied/);
    await assert.rejects(db.query('select * from public.push_subscriptions'), /permission denied/);
    await assert.rejects(db.query('select public.kick_push()'), /permission denied/);
  } finally { await db.exec('reset role;'); }
});

// --- Replies and reactions ---------------------------------------------------------------------
const about = (week, albumId, author) => ({ p_week: week, p_album: albumId, p_author: author });
const albumOf = async (title) => (await sql('select id from albums where title = $1', [title]))[0].id;
const weekAs = async (user, id) => {
  await db.exec("set request.jwt.claim.sub = '" + user + "'");
  return (await sql('select public.week_json($1) as w', [id]))[0].w;
};

await step('replies and reactions wait for the reveal', async () => {
  const cur = (await call(U.ben, 'get_state')).current;
  assert.equal(cur.revealed_at, null);
  assert.ok(cur.progress.find((p) => p.user_id === U.ana).submitted, 'Ana is in');
  await fails(U.ben, 'add_reply', { ...about(cur.id, null, U.ana), p_body: 'Sneak peek?' }, /still sealed/);
  await fails(U.ben, 'toggle_reaction', { ...about(cur.id, null, U.ana), p_emoji: '🔥' }, /still sealed/);
  await fails(U.ben, 'add_reply', { ...about(cur.id, null, U.eve), p_body: 'Hello?' }, /isn't there/);
  await fails(U.eve, 'add_reply', { ...about(12, null, U.ana), p_body: 'Let me in' }, /not in the club/);
  await fails(null, 'toggle_reaction', { ...about(12, null, U.ana), p_emoji: '🔥' }, /sign in/);
});
await step('after the reveal: reply, and react with any emoji; the same one again takes it back', async () => {
  const ana12 = about(12, null, U.ana);
  let t = await call(U.ben, 'add_reply', { ...ana12, p_body: '  Agreed, track two!\n' });
  assert.equal(t.open, true);
  assert.deepEqual(t.replies.map((r) => [r.name, r.body]), [['Ben', 'Agreed, track two!']]);
  await call(U.cleo, 'toggle_reaction', { ...ana12, p_emoji: '🔥' });
  await call(U.ben, 'toggle_reaction', { ...ana12, p_emoji: '🔥' });
  t = await call(U.ben, 'toggle_reaction', { ...ana12, p_emoji: '🫶🏽' });
  assert.deepEqual(t.reactions.map((x) => [x.emoji, x.count, x.mine]), [['🔥', 2, true], ['🫶🏽', 1, true]]);
  assert.deepEqual(t.reactions[0].who.map((w) => w.name), ['Cleo', 'Ben']);
  t = await call(U.ben, 'toggle_reaction', { ...ana12, p_emoji: '🔥' });
  assert.deepEqual(t.reactions.map((x) => [x.emoji, x.count, x.mine]), [['🔥', 1, false], ['🫶🏽', 1, true]]);
  for (const bad of ['', 'lol', '🔥 🔥', '🔥\n', '🔥'.repeat(17)]) {
    await fails(U.ben, 'toggle_reaction', { ...ana12, p_emoji: bad }, /one emoji/);
  }
  await fails(U.ben, 'add_reply', { ...ana12, p_body: ' \n ' }, /Write something/);
  await fails(U.ben, 'add_reply', { ...ana12, p_body: 'x'.repeat(1001) }, /1,000/);
  await fails(U.ben, 'add_reply', { p_week: 12, p_album: await albumOf('Pool Gem'), p_author: U.ana, p_body: 'Both?' }, /isn't there/);
});
await step('everyone sees the conversation, even before the scores unlock for them', async () => {
  const w = await weekAs(U.dev, 12);
  assert.equal(w.unlocked, false);
  const ana = w.reviews.find((r) => r.user_id === U.ana);
  assert.equal(ana.score, null);
  assert.equal(ana.thread.replies[0].body, 'Agreed, track two!');
  assert.deepEqual(ana.thread.reactions.map((x) => [x.emoji, x.mine]), [['🔥', false], ['🫶🏽', false]]);
  const d = await call(U.dev, 'get_album_detail', { p_album: w.album.id });
  assert.equal(d.entries.find((e) => e.user_id === U.ana).thread.replies.length, 1);
  const own = await call(U.ana, 'get_album_detail', { p_album: w.album.id });
  assert.equal(own.week.my_review.thread.open, true);
  assert.equal(own.week.my_review.thread.replies[0].name, 'Ben', 'you see the replies to your own review');
});
await step('you can delete your own replies, and only yours', async () => {
  const reply = (await weekAs(U.ben, 12)).reviews.find((r) => r.user_id === U.ana).thread.replies[0];
  await fails(U.ana, 'delete_reply', { p_id: reply.id }, /only delete your own/);
  const t = await call(U.ben, 'delete_reply', { p_id: reply.id });
  assert.deepEqual(t.replies, []);
  await fails(U.ben, 'delete_reply', { p_id: reply.id }, /already gone/);
});
await step('listens: open ones take replies and reactions, pool ones stay sealed, and they go with the listen', async () => {
  await suggest('cleo', album('Still Sealed', 'Artist Q', 'Drone'));
  const sealed = await idOf('Still Sealed');
  await call(U.ana, 'log_listen', { p_album: sealed, p: null, ...listen(7) });
  await fails(U.ben, 'toggle_reaction', { ...about(null, sealed, U.ana), p_emoji: '👀' }, /still sealed/);
  await fails(U.ana, 'add_reply', { ...about(null, sealed, U.ana), p_body: 'Note to self' }, /still sealed/);
  const gem = await albumOf('Pool Gem'); // out of the pool, so Ana's and Cleo's listens are open
  await call(U.dev, 'add_reply', { ...about(null, gem, U.ana), p_body: 'Adding this to my list' });
  await call(U.ana, 'toggle_reaction', { ...about(null, gem, U.ana), p_emoji: '🙏' });
  const d = await call(U.dev, 'get_album_detail', { p_album: gem });
  const anas = d.entries.find((e) => e.user_id === U.ana).thread;
  assert.deepEqual([anas.replies[0].body, anas.reactions[0].emoji], ['Adding this to my list', '🙏']);
  const own = (await call(U.ana, 'get_album_detail', { p_album: gem })).my_listen.thread;
  assert.deepEqual([own.open, own.replies.length, own.reactions[0].mine], [true, 1, true]);
  await call(U.ana, 'delete_listen', { p_album: gem });
  const [left] = await sql('select (select count(*) from replies where album_id = $1)::int as r, (select count(*) from reactions where album_id = $1)::int as x', [gem]);
  assert.deepEqual(left, { r: 0, x: 0 });
});
await step('the reply and reaction tables are locked away', async () => {
  await db.exec("set request.jwt.claim.sub = '" + U.ana + "'; set role authenticated;");
  try {
    await assert.rejects(db.query('select * from public.replies'), /permission denied/);
    await assert.rejects(db.query('select * from public.reactions'), /permission denied/);
    await assert.rejects(db.query('select public.thread_json(12, null, null)'), /permission denied/);
    await assert.rejects(db.query('select public.check_thread(12, null, null)'), /permission denied/);
  } finally { await db.exec('reset role;'); }
});

await step('a deleted listen waits in Recently deleted, and Undo brings it back exactly as it was', async () => {
  const gem = await albumOf('Pool Gem');
  // Ana deleted her Pool Gem listen above, with Dev's reply and her own reaction on it.
  const [gone] = await call(U.ana, 'get_deleted_listens');
  assert.deepEqual([gone.title, Number(gone.score), gone.replies, gone.reactions, gone.logged_again], ['Pool Gem', 9, 1, 1, false]);
  assert.deepEqual(await call(U.ben, 'get_deleted_listens'), [], 'only you see yours');
  await fails(U.ben, 'restore_listen', { p_album: gem }, /isn't there any more/);
  const [{ listen: was }] = await sql('select listen from deleted_listens where id = $1', [gone.id]);
  await call(U.ana, 'restore_listen', { p_album: gem });
  const [back] = await sql('select to_jsonb(l) as l from listens l where album_id = $1 and user_id = $2', [gem, U.ana]);
  assert.deepEqual(back.l, was, 'same score, review, date and times');
  const own = (await call(U.ana, 'get_album_detail', { p_album: gem })).my_listen.thread;
  assert.deepEqual([own.replies[0].body, own.replies[0].name, own.reactions[0].emoji], ['Adding this to my list', 'Dev', '🙏']);
  assert.deepEqual(await call(U.ana, 'get_deleted_listens'), []);
  await fails(U.ana, 'restore_listen', { p_album: gem }, /isn't there any more/);
});
await step('restoring after logging the album again swaps the two, so nothing is lost', async () => {
  const gem = await albumOf('Pool Gem');
  await call(U.ana, 'delete_listen', { p_album: gem });
  await call(U.ana, 'log_listen', { p_album: gem, p: null, ...listen(3) });
  const [old] = await call(U.ana, 'get_deleted_listens');
  assert.deepEqual([Number(old.score), old.logged_again], [9, true]);
  await call(U.ana, 'restore_listen', { p_album: gem, p_id: old.id });
  const [row] = await sql('select score::float as s from listens where album_id = $1 and user_id = $2', [gem, U.ana]);
  assert.equal(row.s, 9);
  const trash = await call(U.ana, 'get_deleted_listens');
  assert.deepEqual(trash.map((t) => [Number(t.score), t.logged_again]), [[3, true]]);
});
await step('after 30 days a deleted listen is gone for good, and so is an album nobody needs', async () => {
  const { album_id: id } = await call(U.ben, 'log_listen', { p_album: null, p: album('Lonely Record', 'Artist Z', 'Folk'), ...listen(6) });
  await call(U.ben, 'delete_listen', { p_album: id });
  const albums = async () => (await sql('select count(*)::int as n from albums where id = $1', [id]))[0].n;
  assert.equal(await albums(), 1, 'the album waits with the deleted listen');
  const keep = now;
  const daysOn = async (n) => (await sql('select ($1::timestamptz + make_interval(days => $2))::text as t', [keep, n]))[0].t;
  try {
    now = await daysOn(20);
    await call(U.ana, 'delete_listen', { p_album: await albumOf('Pool Gem') }); // her 9.0, restored above
    now = await daysOn(31);
    assert.deepEqual(await call(U.ben, 'get_deleted_listens'), [], 'hidden once the 30 days are up');
    await fails(U.ben, 'restore_listen', { p_album: id }, /isn't there any more/);
    await sql('select public.purge_deleted_listens()');
    const ana = await call(U.ana, 'get_deleted_listens');
    assert.deepEqual(ana.map((t) => Number(t.score)), [9], 'a deletion from 11 days ago stays; her 31-day-old one goes');
  } finally { now = keep; }
  assert.equal((await sql('select count(*)::int as n from deleted_listens where album_id = $1', [id]))[0].n, 0);
  assert.equal(await albums(), 0, 'then the album is forgotten');
});
await step('the check-in works without signing in, and only counts', async () => {
  await db.exec("set request.jwt.claim.sub = ''; set role anon;");
  try {
    await db.query('select public.check_in()');
    await db.query('select public.check_in()');
    await assert.rejects(db.query('select * from public.check_ins'), /permission denied/);
    await assert.rejects(db.query('select public.get_deleted_listens()'), /permission denied/);
    await assert.rejects(db.query('select public.get_state()'), /permission denied/);
  } finally { await db.exec('reset role;'); }
  assert.equal((await sql('select total::int as n from check_ins'))[0].n, 2);
});
await step('Recently deleted is locked away too', async () => {
  await db.exec(`set request.jwt.claim.sub = '${U.ana}'; set role authenticated;`);
  try {
    await assert.rejects(db.query('select * from public.deleted_listens'), /permission denied/);
    await assert.rejects(db.query('select public.trash_listen(null, null)'), /permission denied/);
    await assert.rejects(db.query('select public.purge_deleted_listens()'), /permission denied/);
  } finally { await db.exec('reset role;'); }
});

const failed = results.filter((ok) => !ok).length;
console.log(`\n${results.length - failed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
