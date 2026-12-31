// Tests how the app matches albums from Apple's catalog to Spotify's search results.
// Run from the tools folder:  node test-music.mjs
import assert from 'node:assert/strict';
import { pickSpotify, findOnSpotify, cleanTitle } from '../app/js/music.js';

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

console.log(`\n${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
