// Tests how the app matches albums from Apple's catalog to Spotify's search results, and MusicBrainz lookups.
// Run from the tools folder:  node test-music.mjs
import assert from 'node:assert/strict';
import {
  pickSpotify, findOnSpotify, cleanTitle, pickReleaseGroup, languageName, countryName, pickStyles, albumFacts,
} from '../app/js/music.js';

let passed = 0;
let failed = 0;
async function step(name, fn) {
  try { await fn(); passed++; console.log('  ok    ' + name); }
  catch (e) { failed++; console.log('  FAIL  ' + name + '\n        ' + e.message); }
}
const sp = (id, name, artists, extra = {}) => ({
  id: id.padEnd(22, 'x'), name, artists, type: 'album', release_date: '2000-10-02', total_tracks: 11, image: '', ...extra,
});

console.log('\nFor the Record: Spotify matching tests\n');

await step('an exact title and artist is a confident match', () => {
  const m = pickSpotify([sp('a', 'Kid A Mnesia', ['Radiohead']), sp('b', 'Kid A', ['Radiohead'])], { title: 'Kid A', artist: 'Radiohead', year: 2000, track_count: 11 });
  assert.equal(m.id, 'b'.padEnd(22, 'x'));
  assert.equal(m.confident, true);
});
await step('editions and accents are ignored', () => {
  const m = pickSpotify([sp('c', 'Transa (2012 Remaster)', ['Caetano Veloso'])], { title: 'Transa', artist: 'Caetano Veloso' });
  assert.equal(m?.confident, true);
  const r = pickSpotify([sp('d', 'MOTOMAMI', ['ROSALÍA'])], { title: 'Motomami', artist: 'Rosalia' });
  assert.equal(r?.confident, true);
});
await step('several artists: one matching name is enough', () => {
  const m = pickSpotify([sp('e', 'In the Heart of the Moon', ['Ali Farka Touré', 'Toumani Diabaté'])],
    { title: 'In the Heart of the Moon', artist: 'Ali Farka Touré & Toumani Diabate' });
  assert.equal(m?.confident, true);
});
await step('the wrong artist is never a match', () => {
  assert.equal(pickSpotify([sp('f', 'Mud', ['Kai Wachi'])], { title: 'Mud', artist: 'Remi Wolf' }), null);
});
await step('a longer title is only a guess', () => {
  const m = pickSpotify([sp('g', 'Big Ideas (Bonus Edition) Live', ['Remi Wolf'])], { title: 'Big Ideas', artist: 'Remi Wolf' });
  assert.equal(m?.confident, false);
});
await step('matching track counts break ties', () => {
  const m = pickSpotify([sp('h', 'Blue', ['Joni Mitchell'], { total_tracks: 14 }), sp('i', 'Blue', ['Joni Mitchell'], { total_tracks: 10 })],
    { title: 'Blue', artist: 'Joni Mitchell', track_count: 10 });
  assert.equal(m.id, 'i'.padEnd(22, 'x'));
});
await step('searches with filters first, then plainly', async () => {
  const asked = [];
  const rpc = async (fn, args) => { asked.push(args.p_query); return asked.length === 1 ? [] : [sp('j', 'Mud', ['Remi Wolf'])]; };
  const m = await findOnSpotify(rpc, { title: 'Mud', artist: 'Remi Wolf' });
  assert.deepEqual(asked, ['album:Mud artist:Remi Wolf', 'Mud Remi Wolf']);
  assert.equal(m?.confident, true);
});
await step('cleanTitle keeps ordinary parentheses', () => {
  assert.equal(cleanTitle('Éthiopiques, Vol. 4 (1969-1974)'), 'Éthiopiques, Vol. 4 (1969-1974)');
});

// --- MusicBrainz: country, language and finer genres ---------------------------------------------
console.log('\nFor the Record: MusicBrainz tests\n');
const rg = (id, title, artist, type = 'Album', extra = {}) => ({
  id, title, 'primary-type': type, 'first-release-date': '2022-03-18',
  'artist-credit': [{ name: artist, artist: { id: `artist-${id}`, name: artist } }], ...extra,
});

await step('the matching album: same title and artist, full albums first', () => {
  const album = { title: 'MOTOMAMI +', artist: 'ROSALÍA', year: 2022 };
  const m = pickReleaseGroup([
    rg('ep', 'Motomami', 'Rosalía', 'EP'),
    rg('live', 'MOTOMAMI', 'Rosalía', 'Album', { 'secondary-types': ['Live'] }),
    rg('lp', 'MOTOMAMI', 'Rosalía'),
    rg('other', 'MOTOMAMI', 'Someone Else'),
  ], album);
  assert.equal(m.id, 'lp');
  assert.equal(pickReleaseGroup([rg('x', 'Motomami Tour', 'Rosalía')], album), null);
  assert.equal(pickReleaseGroup([rg('x', 'MOTOMAMI', 'Someone Else')], album), null);
});
await step('language and country names match the app\'s own lists', () => {
  assert.deepEqual(['spa', 'tmh', 'zxx', 'mul', 'cmn', 'fas', 'und', 'xx', ''].map(languageName),
    ['Spanish', 'Tamashek', 'Instrumental', 'Multiple languages', 'Mandarin', 'Farsi', '', '', '']);
  assert.deepEqual(['ML', 'US', 'CD', 'TT', 'PS', 'TR', 'XW', 'usa'].map(countryName),
    ['Mali', 'United States', 'Congo (DRC)', 'Trinidad and Tobago', 'Palestine', 'Turkey', '', '']);
});
await step('finer genres: the most voted, skipping broad ones like "pop"', () => {
  const motomami = [['alternative r&b', 1], ['art pop', 2], ['deconstructed club', 1], ['electro latino', 1],
    ['flamenco', 3], ['neoperreo', 2], ['pop', 3], ['reggaeton', 3]].map(([name, count]) => ({ name, count }));
  assert.deepEqual(pickStyles(motomami, [{ name: 'latin pop', count: 20 }]), ['flamenco', 'reggaeton', 'art pop']);
  // Few votes on the album: the artist's genres help decide.
  const album = [{ name: 'rock and roll', count: 1 }, { name: 'desert blues', count: 1 }];
  const artist = [{ name: 'desert blues', count: 9 }, { name: 'tuareg', count: 3 }, { name: 'world', count: 4 }];
  assert.deepEqual(pickStyles(album, artist), ['desert blues', 'tuareg', 'rock and roll']);
  assert.deepEqual(pickStyles([], []), []);
});

// A stand-in for MusicBrainz that records what was asked.
function fakeMB(routes) {
  const asked = [];
  const fetchImpl = async (url) => {
    asked.push(url);
    const path = new URL(url).pathname.replace('/ws/2/', '');
    const answer = routes[path.startsWith('release-group/') ? 'group' : path.startsWith('artist/') ? 'artist' : 'search'];
    if (typeof answer === 'number') return { ok: false, status: answer, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => answer };
  };
  return { asked, fetchImpl };
}

await step('albumFacts looks up the album, its releases and its artist', async () => {
  const mb = fakeMB({
    search: { 'release-groups': [rg('g1', 'Amassakoul', 'Tinariwen')] },
    group: { genres: [{ name: 'desert blues', count: 1 }], releases: [{ 'text-representation': { language: 'tmh' } },
      { 'text-representation': { language: 'fra' } }, { 'text-representation': { language: 'tmh' } }] },
    artist: { country: 'ML', genres: [{ name: 'desert blues', count: 5 }, { name: 'tishoumaren', count: 2 }] },
  });
  const f = await albumFacts({ title: 'Amassakoul', artist: 'Tinariwen', year: 2004 }, { fetchImpl: mb.fetchImpl, gap: 0 });
  assert.deepEqual(f, { country: 'Mali', language: 'Tamashek', styles: ['desert blues', 'tishoumaren'], found: true });
  assert.equal(mb.asked.length, 3);
  assert.match(mb.asked[0], /query=releasegroup%3A%22Amassakoul%22\+AND\+artist%3A%22Tinariwen%22/);
  assert.match(mb.asked[1], /release-group\/g1\?inc=genres\+releases&fmt=json$/);
  assert.match(mb.asked[2], /artist\/artist-g1\?inc=genres&fmt=json$/);
  // Asked again, it answers from memory.
  await albumFacts({ title: 'Amassakoul', artist: 'Tinariwen' }, { fetchImpl: mb.fetchImpl, gap: 0 });
  assert.equal(mb.asked.length, 3);
});
await step('symbols stay out of the search', async () => {
  const mb = fakeMB({ search: { 'release-groups': [rg('m1', 'MOTOMAMI', 'ROSALÍA')] }, group: { genres: [], releases: [] }, artist: { country: 'ES', genres: [] } });
  const f = await albumFacts({ title: 'MOTOMAMI +', artist: 'ROSALÍA', year: 2022 }, { fetchImpl: mb.fetchImpl, gap: 0 });
  assert.match(mb.asked[0], /query=releasegroup%3A%22MOTOMAMI%22\+AND\+artist%3A%22ROSAL%C3%8DA%22/);
  assert.equal(f.country, 'Spain');
});
await step('an album MusicBrainz doesn\'t know comes back blank', async () => {
  const mb = fakeMB({ search: { 'release-groups': [rg('g2', 'Something Else', 'Nobody')] } });
  const f = await albumFacts({ title: 'Unknown Gem', artist: 'Nobody' }, { fetchImpl: mb.fetchImpl, gap: 0 });
  assert.deepEqual(f, { country: '', language: '', styles: [], found: false });
  assert.equal(mb.asked.length, 1);
});
await step('when MusicBrainz stays busy, it gives up quietly and tries again next time', async () => {
  const busy = fakeMB({ search: 503 });
  assert.equal(await albumFacts({ title: 'Busy Day', artist: 'Someone' }, { fetchImpl: busy.fetchImpl, gap: 0 }), null);
  assert.equal(busy.asked.length, 3);
  const ok = fakeMB({ search: { 'release-groups': [] } });
  assert.equal((await albumFacts({ title: 'Busy Day', artist: 'Someone' }, { fetchImpl: ok.fetchImpl, gap: 0 })).found, false);
  assert.equal(ok.asked.length, 1);
});

console.log(`\n${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
