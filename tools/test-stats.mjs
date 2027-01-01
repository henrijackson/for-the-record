// Tests the stats and album details rules in supabase/schema.sql against a real Postgres (PGlite, in memory).
// Run from the tools folder:  node test-stats.mjs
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
['henri', 'ana', 'ben', 'cleo', 'eve'].forEach((n, i) => (U[n] = `00000000-0000-4000-8000-00000000000${i + 1}`));
let now = '';
const et = (s) => `${s} America/New_York`;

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
const rv = (week, score, x = {}) => ({
  p_week: week, p_score: score, p_favorite_track: '', p_would_relisten: x.relisten ?? null, p_body: x.body ?? '', p_submit: true,
});
const listen = (score, x = {}) => ({
  p_score: score, p_favorite_track: '', p_would_relisten: x.relisten ?? null, p_body: x.body ?? '', p_withdraw: false,
});
let appleId = 5000;
const album = (title, genre, year, country, language, extra = {}) => ({
  title, artist: `Artist of ${title}`, genre, year, country, language,
  cover_url: 'https://example.com/cover.jpg', apple_id: ++appleId, track_count: 2, duration_ms: 400000,
  tracks: [{ n: 1, name: 'Intro', ms: 200000 }, { n: 2, name: 'Outro', ms: 200000 }], pitch: '', ...extra,
});
const poolId = async (title) => (await call(U.henri, 'get_state')).pool.find((a) => a.title === title)?.id;
const recOf = async (who, title) => (await call(U[who], 'get_records')).find((a) => a.title === title);
const stats = (who, scope = 'all') => call(U[who], 'get_stats', { p_scope: scope });
const member = (s, name) => s.members.find((m) => m.name === name);

console.log('\nFor the Record: stats tests\n');

await step('schema loads', () => db.exec(schema));
for (const [n, id] of Object.entries(U)) await db.query('insert into auth.users (id, email) values ($1, $2)', [id, `${n}@example.com`]);

now = et('2026-12-31 09:00');
const ids = {};
await step('the club sets up: suggestions, locks and personal listens', async () => {
  for (const [n, name] of [['henri', 'Henri'], ['ana', 'Ana'], ['ben', 'Ben'], ['cleo', 'Cleo']]) {
    await call(U[n], 'join_club', { p_name: name, p_time_zone: 'America/New_York' });
  }
  await call(U.ana, 'suggest_album', { p: album('Club One', 'Rock', 1997, 'United Kingdom', 'English') });
  await call(U.ben, 'suggest_album', { p: album('Club Two', 'World', 2004, 'Mali', 'Tamashek', { styles: ['Desert Blues'] }) });
  await call(U.ana, 'suggest_album', { p: album('Pool Gem', 'Pop', 2022, 'Spain', 'Spanish', { styles: ['flamenco', 'neoperreo'] }) });
  await call(U.cleo, 'suggest_album', { p: album('Filler', 'Folk', 1971, 'United States', 'English') });
  for (const t of ['Club One', 'Club Two', 'Pool Gem', 'Filler']) ids[t] = await poolId(t);
  await call(U.henri, 'lock_album', { p_album: ids['Club One'], p_starts_on: '2027-01-03' });
  await call(U.ben, 'lock_album', { p_album: ids['Club Two'], p_starts_on: '2027-01-10' });
  await call(U.ana, 'lock_album', { p_album: ids.Filler, p_starts_on: '2027-01-17' });

  await call(U.henri, 'log_listen', { p_album: null, p: album('Solo A', 'Jazz', 1963, 'Brazil', 'Portuguese',
    { styles: ['bossa nova'], duration_ms: 1800000, track_count: 8 }), ...listen(7.5, { relisten: false }) });
  ids['Solo A'] = (await recOf('henri', 'Solo A')).id;
  await call(U.ana, 'log_listen', { p_album: ids['Solo A'], p: null, ...listen(8.5) });
  await call(U.ben, 'log_listen', { p_album: null, p: album('Solo B', 'Rock', 2010, '', ''), ...listen(3) });
  ids['Solo B'] = (await recOf('ben', 'Solo B')).id;
  // Pool Gem is still waiting in the pool, so these listens stay sealed.
  await call(U.cleo, 'log_listen', { p_album: ids['Pool Gem'], p: null, ...listen(10) });
  await call(U.henri, 'log_listen', { p_album: ids['Pool Gem'], p: null, ...listen(6.5, { relisten: true }) });
});

await step('two club weeks are played and revealed; Cleo skips week 1, Ben skips week 2', async () => {
  now = et('2027-01-03 23:00:30');
  assert.equal((await call(U.henri, 'get_state')).current.album.title, 'Club One');
  await call(U.henri, 'save_review', rv(1, 8, { relisten: true }));
  await call(U.ana, 'save_review', rv(1, 5));
  await call(U.ben, 'save_review', rv(1, 9));
  now = et('2027-01-10 23:00:30');
  assert.equal((await call(U.henri, 'get_state')).current.album.title, 'Club Two');
  await call(U.henri, 'save_review', rv(2, 5));
  await call(U.ana, 'save_review', rv(2, 7));
  await call(U.cleo, 'save_review', rv(2, 4));
  now = et('2027-01-17 23:00:30');
  const s = await call(U.henri, 'get_state');
  assert.equal(s.current.album.title, 'Filler');
  assert.ok(s.previous.revealed_at);
});

await step('Records lists the other scores you may see, and nothing sealed or unheard', async () => {
  const recs = await call(U.henri, 'get_records');
  const of = (t) => recs.find((r) => r.title === t);
  assert.deepEqual(of('Club One').scores.map(Number), [9, 5]);
  assert.deepEqual(of('Club Two').scores.map(Number), [7, 4]);
  assert.deepEqual(of('Solo A').scores.map(Number), [8.5]);
  assert.deepEqual(of('Pool Gem').scores, [], 'sealed: still in the pool');
  assert.deepEqual(of('Solo B').scores, [], 'Henri has not heard it');
  assert.deepEqual(of('Club Two').styles, ['desert blues']);
  assert.deepEqual(of('Club One').styles, []);
  // Cleo skipped week 1, so its scores wait for her.
  assert.deepEqual((await recOf('cleo', 'Club One')).scores, []);
});

await step("your numbers: albums, time, tracks, average, would-listen-again", async () => {
  const s = await stats('henri');
  assert.equal(s.scope, 'all');
  assert.deepEqual(
    { albums: s.me.albums, club: s.me.club, own: s.me.own, minutes: Number(s.me.minutes), tracks: Number(s.me.tracks) },
    { albums: 4, club: 2, own: 2, minutes: 50, tracks: 14 });
  assert.equal(Number(s.scores.my_avg), 6.8);
  assert.equal(s.me.relisten_yes, 2);
  assert.equal(s.me.relisten_answered, 3);
  assert.deepEqual(s.top.map((a) => a.title), ['Club One', 'Solo A', 'Pool Gem', 'Club Two']);
  assert.deepEqual(s.bottom, [], 'with four albums they are all in the top five');
  assert.deepEqual(s.record, { weeks: 2, reviewed: 2, late: 0 });
});

await step('the score chart counts only scores you may see', async () => {
  const s = await stats('henri');
  assert.equal(s.scores.n, 9);
  assert.equal(Number(s.scores.avg), 6.7);
  assert.deepEqual(s.scores.hist, [0, 0, 0, 0, 1, 2, 1, 2, 2, 1, 0]);
  assert.deepEqual(s.scores.my_hist, [0, 0, 0, 0, 0, 1, 1, 1, 1, 0, 0]);
  assert.equal(s.scores.hist[3], 0, "Ben's 3.0 for Solo B stays hidden");
  assert.equal(s.scores.hist[10], 0, "Cleo's sealed 10.0 stays hidden");
});

await step('club picks only', async () => {
  const s = await stats('henri', 'club');
  assert.equal(s.scope, 'club');
  assert.deepEqual([s.me.albums, s.me.club, s.me.own, Number(s.me.minutes)], [2, 2, 0, 13]);
  assert.equal(s.scores.n, 6);
  assert.equal(Number(s.scores.avg), 6.3);
  assert.equal(Number(s.scores.my_avg), 6.5);
  assert.deepEqual(s.top.map((a) => a.title), ['Club One', 'Club Two']);
});

await step('each member next to you: shared albums, averages, taste match', async () => {
  const s = await stats('henri');
  assert.deepEqual(s.members.map((m) => m.name), ['Ana', 'Ben', 'Cleo']);
  const ana = member(s, 'Ana');
  assert.deepEqual([ana.albums, ana.languages, ana.shared, Number(ana.their_avg), Number(ana.my_avg), ana.match], [3, 3, 3, 6.8, 6.8, 80]);
  assert.deepEqual([ana.far.title, Number(ana.far.theirs), Number(ana.far.mine)], ['Club One', 5, 8]);
  const ben = member(s, 'Ben');
  assert.deepEqual([ben.albums, ben.shared, Number(ben.their_avg), ben.match], [2, 1, 9, null]);
  const cleo = member(s, 'Cleo');
  assert.deepEqual([cleo.albums, cleo.shared, Number(cleo.their_avg)], [2, 1, 4]);
  assert.equal(cleo.far.title, 'Club Two');
  assert.ok(!JSON.stringify(s.members).includes('Pool Gem'), 'nothing about sealed albums');
});

await step('the club: best and worst picks, most divisive, critics, suggesters', async () => {
  const c = (await stats('henri')).club;
  assert.equal(c.weeks, 2);
  assert.deepEqual(c.best.map((w) => [w.title, Number(w.avg)]), [['Club One', 7.3]]);
  assert.deepEqual(c.worst.map((w) => [w.title, Number(w.avg)]), [['Club Two', 5.3]]);
  assert.deepEqual([c.divisive.title, Number(c.divisive.lo), Number(c.divisive.hi)], ['Club One', 5, 9]);
  assert.deepEqual(c.critics.map((x) => [x.name, Number(x.diff), x.weeks]), [['Cleo', -1.3, 1], ['Ana', -0.3, 2], ['Henri', 0.2, 2], ['Ben', 1.7, 1]]);
  assert.deepEqual(c.suggesters.map((x) => [x.name, Number(x.avg), x.weeks]), [['Ana', 7.3, 1], ['Ben', 5.3, 1]]);
});

await step('variety: genres, finer genres, decades, countries and languages', async () => {
  const v = (await stats('henri')).variety;
  assert.equal(v.mine.albums, 4);
  assert.deepEqual(v.mine.decades.map((d) => d.name), ['1960s', '1990s', '2000s', '2020s']);
  assert.deepEqual(v.mine.languages.map((d) => d.name).sort(), ['English', 'Portuguese', 'Spanish', 'Tamashek']);
  assert.deepEqual(v.mine.countries.map((d) => d.name).sort(), ['Brazil', 'Mali', 'Spain', 'United Kingdom']);
  assert.deepEqual(v.mine.styles.map((d) => d.name).sort(), ['bossa nova', 'desert blues', 'flamenco', 'neoperreo']);
  assert.equal(v.club.albums, 5);
});

await step('skipped club weeks stay out until you add a late review', async () => {
  let s = await stats('cleo');
  assert.equal(s.club.weeks, 1);
  assert.deepEqual(s.record, { weeks: 2, reviewed: 1, late: 0 });
  assert.equal(member(s, 'Henri').shared, 1);
  await call(U.cleo, 'save_review', rv(1, 6.5));
  s = await stats('cleo');
  assert.equal(s.club.weeks, 2);
  assert.deepEqual(s.record, { weeks: 2, reviewed: 2, late: 1 });
  assert.equal(member(s, 'Henri').shared, 2);
});

await step('stats need a member and a known view', async () => {
  await fails(U.eve, 'get_stats', { p_scope: 'all' }, /not in the club/);
  await fails(U.henri, 'get_stats', { p_scope: 'friends' }, /no stats view/);
});

await step('finer genres are checked and tidied', async () => {
  await fails(U.ben, 'suggest_album', { p: album('Bad One', 'Rock', 2001, '', '', { styles: 'rock' }) }, /should be a list/);
  await fails(U.ben, 'suggest_album', { p: album('Bad Two', 'Rock', 2001, '', '', { styles: ['a', 'b', 'c', 'd'] }) }, /three/);
  await fails(U.ben, 'suggest_album', { p: album('Bad Three', 'Rock', 2001, '', '', { styles: ['x'.repeat(41)] }) }, /40 characters/);
  await call(U.henri, 'update_album', { p_album: ids['Club One'], p: { styles: [' Art Rock ', 'art rock', 'Britpop'] } });
  assert.deepEqual((await recOf('henri', 'Club One')).styles, ['art rock', 'britpop']);
});

await step('album details from MusicBrainz fill blanks and never overwrite', async () => {
  let missing = await call(U.henri, 'albums_missing_facts');
  assert.deepEqual(missing.map((a) => a.title), ['Filler', 'Solo B']);
  await fails(U.ana, 'albums_missing_facts', {}, /admin/);
  await call(U.ana, 'fill_album_facts', { p_album: ids['Solo B'], p: { country: 'Brazil', styles: ['MPB'] } });
  await call(U.ana, 'fill_album_facts', { p_album: ids['Solo B'], p: { country: 'Chile', language: 'Portuguese', styles: ['samba'] } });
  const b = await recOf('ben', 'Solo B');
  assert.deepEqual([b.country, b.language, b.styles], ['Brazil', 'Portuguese', ['mpb']]);
  await call(U.ana, 'fill_album_facts', { p_album: ids.Filler, p: {} });
  missing = await call(U.henri, 'albums_missing_facts');
  assert.deepEqual(missing, [], 'checked albums wait 30 days before being asked again');
});

await step('logging a known album fills in what it was missing', async () => {
  const p = album('Solo C', 'Soul', 1972, '', '');
  await call(U.cleo, 'log_listen', { p_album: null, p, ...listen(7) });
  await call(U.ben, 'log_listen', { p_album: null, p: { ...p, country: 'United States', language: 'English', styles: ['Funk'] }, ...listen(6) });
  const c = await recOf('ben', 'Solo C');
  assert.deepEqual([c.country, c.language, c.styles, c.listeners.length], ['United States', 'English', ['funk'], 2]);
});

await step('an album nothing was found for is asked about again after 30 days', async () => {
  now = et('2027-02-18 09:00');
  const missing = await call(U.henri, 'albums_missing_facts');
  assert.deepEqual(missing.map((a) => a.title), ['Filler']);
});

const failed = results.filter((r) => !r).length;
console.log(`\n${results.length - failed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
