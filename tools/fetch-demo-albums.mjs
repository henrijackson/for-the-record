// Builds app/js/demo-albums.json: real album details from Apple's free catalog, used only by
// the local demo (when app/js/config.js is empty). Run from the tools folder:
//   NODE_USE_ENV_PROXY=1 node fetch-demo-albums.mjs
import { writeFile } from 'node:fs/promises';

const picks = [
  { title: 'Kid A', artist: 'Radiohead', by: 'Theo', country: 'United Kingdom', language: 'English', pitch: 'The sound of a band deleting itself and starting over.' },
  { title: 'Buena Vista Social Club', artist: 'Buena Vista Social Club', by: 'Maya', country: 'Cuba', language: 'Spanish', pitch: 'Old masters, one room, no rush.' },
  { title: 'Zombie', artist: 'Fela Kuti', by: 'Sam', country: 'Nigeria', language: 'English', pitch: 'Four tracks, all of them about twelve minutes too short.' },
  { title: 'Homogenic', artist: 'Bjork', by: 'Priya', country: 'Iceland', language: 'English', pitch: 'Strings and earthquakes.' },
  { title: 'Motomami', artist: 'Rosalia', by: 'Maya', country: 'Spain', language: 'Spanish', pitch: 'Flamenco went to art school and then to the club.' },
  { title: 'To Pimp a Butterfly', artist: 'Kendrick Lamar', by: 'Henri', country: 'United States', language: 'English', pitch: 'Jazz, funk and a whole argument with America.' },
  { title: 'Ethiopiques, Vol. 4', artist: 'Mulatu Astatke', by: 'Theo', country: 'Ethiopia', language: 'Instrumental', pitch: 'Addis Ababa jazz from the early seventies. Pure atmosphere.' },
  { title: 'Transa', artist: 'Caetano Veloso', by: 'Priya', country: 'Brazil', language: 'Portuguese', pitch: 'Recorded in exile in London, homesick in two languages.' },
  { title: 'Blue', artist: 'Joni Mitchell', by: 'Sam', country: 'Canada', language: 'English', pitch: 'Somehow none of us has sat down with this one.' },
  { title: 'In the Heart of the Moon', artist: 'Ali Farka Toure', by: 'Henri', country: 'Mali', language: 'Instrumental', pitch: 'Guitar and kora having a quiet conversation.' },
  { title: 'Promises', artist: 'Floating Points', by: 'Priya', country: 'United Kingdom', language: 'Instrumental', pitch: 'One idea, held for 46 minutes. Headphones.' },
  { title: 'Hounds of Love', artist: 'Kate Bush', by: 'Sam', country: 'United Kingdom', language: 'English', pitch: 'Side two is a whole other album. Do not skip it.' },
  { title: 'Con Todo El Mundo', artist: 'Khruangbin', by: 'Maya', country: 'United States', language: 'Instrumental', pitch: 'Good on a long drive, better on a short one.' },
  { title: 'DeBI TiRAR MaS FOToS', artist: 'Bad Bunny', by: 'Theo', country: 'Puerto Rico', language: 'Spanish', pitch: 'A new one, and a love letter to Puerto Rico.' },
];

// Lowercase, no accents, letters and digits only: "Björk" and "Bjork" compare equal.
const norm = (x) => String(x || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
// Pick the studio album by the right artist; skip singles, live versions and anniversary reissues.
function best(results, p) {
  const t = norm(p.title), ar = norm(p.artist);
  const scored = results
    .filter((a) => norm(a.artistName).includes(ar) && (a.trackCount || 0) >= 4)
    .map((a) => {
      const c = norm(a.collectionName);
      let s = c === t ? 10 : c.startsWith(t) ? 6 : c.includes(t) ? 3 : -10;
      if (/\b(live|single|karaoke|tribute|cover|instrumental version)\b/.test(c)) s -= 8;
      if (/\b(anniversary|deluxe|expanded|edition)\b/.test(c)) s -= 3;
      if (/\bremaster/.test(c)) s -= 1;
      return { a, s };
    })
    .sort((x, y) => y.s - x.s);
  return scored[0]?.s > 0 ? scored[0].a : null;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function get(url) {
  for (let i = 0; i < 4; i++) {
    const res = await fetch(url);
    if (res.ok) return res.json();
    console.log(`  ${res.status}, waiting…`);
    await sleep(8000 * (i + 1));
  }
  throw new Error(`Gave up on ${url}`);
}

const out = [];
for (const p of picks) {
  const s = await get(`https://itunes.apple.com/search?${new URLSearchParams({ term: `${p.title} ${p.artist}`, entity: 'album', limit: '25', country: 'US' })}`);
  const a = best(s.results || [], p);
  if (!a) { console.log('no match:', p.title, '·', p.artist); await sleep(3200); continue; }
  await sleep(3200);
  const l = await get(`https://itunes.apple.com/lookup?${new URLSearchParams({ id: String(a.collectionId), entity: 'song', country: 'US' })}`);
  const tracks = (l.results || [])
    .filter((r) => r.wrapperType === 'track')
    .sort((x, y) => (x.discNumber - y.discNumber) || (x.trackNumber - y.trackNumber))
    .map((r) => ({ n: r.trackNumber, disc: r.discNumber, name: r.trackName, ms: r.trackTimeMillis || 0 }));
  out.push({
    by: p.by, title: a.collectionName, artist: a.artistName,
    year: a.releaseDate ? Number(a.releaseDate.slice(0, 4)) : null, genre: a.primaryGenreName || '',
    country: p.country, language: p.language,
    cover_url: (a.artworkUrl100 || '').replace(/\/\d+x\d+bb\.(jpg|png)$/, '/600x600bb.jpg'),
    apple_id: a.collectionId, track_count: tracks.length || a.trackCount || null,
    duration_ms: tracks.reduce((t, x) => t + x.ms, 0) || null, tracks, pitch: p.pitch,
  });
  console.log('ok:', a.collectionName, '·', a.artistName, `(${tracks.length} tracks)`);
  await sleep(3200);
}
await writeFile(new URL('../app/js/demo-albums.json', import.meta.url), JSON.stringify(out, null, 1) + '\n');
console.log(`\nWrote ${out.length} albums.`);
