// Album details from Apple's free catalog search, and Spotify links.
// Both answer straight from the browser, with no account or key.

const ITUNES = 'https://itunes.apple.com';

// Apple artwork URLs end in "/100x100bb.jpg"; any size up to 3000 can be asked for.
export function art(url, size = 600) {
  if (!url) return '';
  return url.replace(/\/\d+x\d+(bb)?\.(jpg|jpeg|png|webp)$/i, `/${size}x${size}bb.jpg`);
}
export const isAppleArt = (url) => /^https:\/\/is\d+-ssl\.mzstatic\.com\//.test(url || '');

// "Transa (2012 Remaster)" → "Transa"; "Zombie - Single" → "Zombie".
export function cleanTitle(title) {
  return String(title || '')
    .replace(/\s*[([][^)\]]*\b(remaster(ed)?|deluxe|expanded|anniversary|edition|bonus track)s?\b[^)\]]*[)\]]/gi, '')
    .replace(/\s*[([]\s*(feat\.?|featuring|with)\s[^)\]]*[)\]]/gi, '')
    .replace(/\s+-\s+(single|ep)$/i, '')
    .trim();
}

const busy = (status) => (status === 403 || status === 429
  ? "Apple's search is busy right now. Try again in a minute."
  : "Couldn't reach Apple's search. Check your connection.");

// Lowercase, no accents, letters and digits only: "Björk" and "bjork" compare equal.
const norm = (x) => String(x || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/[^a-z0-9]+/g, ' ').trim();

// 0 = album, 1 = EP, 2 = single, going by the labels Apple puts on titles. Three tracks or fewer counts as an EP.
const kindOf = (title, tracks) => (/\s-\s*single$/i.test(title) ? 2 : /\s-\s*ep$/i.test(title) || (tracks && tracks <= 3) ? 1 : 0);

// One album from any of Apple's answers. Song results describe the album they're on.
function toAlbum(r) {
  const title = r.collectionName;
  return {
    apple_id: r.collectionId,
    title,
    artist: (r.wrapperType === 'track' && r.collectionArtistName) || r.artistName || '',
    artist_id: r.artistId || null,
    year: r.releaseDate ? Number(r.releaseDate.slice(0, 4)) : null,
    released: r.releaseDate || '',
    genre: r.primaryGenreName || '',
    cover_url: art(r.artworkUrl100, 600),
    thumb: art(r.artworkUrl100, 160),
    track_count: r.trackCount || null,
    kind: kindOf(title, r.trackCount),
    cleaned: r.collectionExplicitness === 'cleaned',
  };
}

const searches = new Map(); // query → results, so retyping a search doesn't ask Apple again
const discographies = new Map(); // artist id → their albums

// Apple's album search misses a lot (new releases especially, and often an artist's best-known albums),
// so this also searches songs and keeps the albums they come from, and when the search names an artist,
// it looks up that artist's whole discography. Albums come first, then EPs; singles only if nothing else.
export async function searchAlbums(term, signal) {
  const q = norm(term);
  if (searches.has(q)) return searches.get(q);
  const get = async (path, params) => {
    const res = await fetch(`${ITUNES}/${path}?${new URLSearchParams({ country: 'US', ...params })}`, { signal });
    if (!res.ok) throw new Error(busy(res.status));
    return (await res.json()).results || [];
  };
  const [byAlbum, bySong] = await Promise.all([
    get('search', { term, entity: 'album', limit: '100' }),
    get('search', { term, entity: 'song', limit: '100' }),
  ]);
  const found = [...byAlbum, ...bySong].filter((r) => r.collectionId && r.collectionName).map(toAlbum);

  // Did the search name an artist? Take the longest artist name that appears, word for word, in it.
  let artist = null;
  for (const r of [...byAlbum, ...bySong]) {
    const name = norm(r.artistName);
    if (name && r.artistId && ` ${q} `.includes(` ${name} `) && (!artist || name.length > artist.name.length)) {
      artist = { id: r.artistId, name };
    }
  }
  let theirs = [];
  if (artist) {
    try {
      if (!discographies.has(artist.id)) {
        const list = await get('lookup', { id: String(artist.id), entity: 'album', limit: '200' });
        discographies.set(artist.id, list.filter((r) => r.wrapperType === 'collection' && r.collectionId).map(toAlbum));
      }
      // The words that aren't the artist's name have to start words in the album title ("remi wolf mud" → "Mud").
      // An exact title match comes first, then albums before EPs, newest first.
      const rest = ` ${q} `.replace(` ${artist.name} `, ' ').trim().split(' ').filter(Boolean);
      const exact = (a) => (rest.length && norm(cleanTitle(a.title)) === rest.join(' ') ? 0 : 1);
      theirs = discographies.get(artist.id)
        .filter((a) => { const words = norm(a.title).split(' '); return rest.every((w) => words.some((t) => t.startsWith(w))); })
        .sort((x, y) => exact(x) - exact(y) || x.kind - y.kind || y.released.localeCompare(x.released));
    } catch (e) {
      if (e.name === 'AbortError') throw e; // otherwise, show what the searches found
    }
  }

  // One entry per album: prefer the plain edition ("Juno" over "Juno (Deluxe)") and the explicit one.
  const better = (a, b) => (a.title === cleanTitle(a.title)) - (b.title === cleanTitle(b.title)) || b.cleaned - a.cleaned;
  const out = [];
  const index = new Map();
  for (const a of [...theirs, ...found.sort((x, y) => x.kind - y.kind)]) {
    const key = `${norm(cleanTitle(a.title))}|${norm(a.artist)}`;
    if (!index.has(key)) { index.set(key, out.length); out.push(a); }
    else if (better(a, out[index.get(key)]) > 0) out[index.get(key)] = a;
  }
  const full = out.filter((a) => a.kind < 2);
  const results = (full.length ? full : out).slice(0, 40);
  searches.set(q, results);
  return results;
}

// The tracklist and running time for one Apple album.
export async function albumTracks(appleId) {
  const url = `${ITUNES}/lookup?${new URLSearchParams({ id: String(appleId), entity: 'song', country: 'US' })}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(busy(res.status));
  const data = await res.json();
  const tracks = (data.results || [])
    .filter((r) => r.wrapperType === 'track')
    .sort((x, y) => (x.discNumber - y.discNumber) || (x.trackNumber - y.trackNumber))
    .map((r) => ({ n: r.trackNumber, disc: r.discNumber, name: r.trackName, ms: r.trackTimeMillis || 0 }));
  return {
    tracks,
    track_count: tracks.length || null,
    duration_ms: tracks.reduce((t, x) => t + x.ms, 0) || null,
  };
}

// Accepts https://open.spotify.com/album/<id>?si=..., .../intl-de/album/<id>, or spotify:album:<id>.
export function parseSpotify(text) {
  const m = String(text || '').match(/album[/:]([A-Za-z0-9]{22})/);
  return m ? m[1] : null;
}
export const isShortSpotifyLink = (text) => /spotify\.link\/|spotify\.app\.link\//i.test(String(text || ''));

// Spotify's public preview: the album's name and cover, to confirm a pasted link.
export async function spotifyInfo(id) {
  try {
    const res = await fetch(`https://open.spotify.com/oembed?url=${encodeURIComponent(`https://open.spotify.com/album/${id}`)}`);
    if (!res.ok) return null;
    const j = await res.json();
    return { title: j.title || '', cover_url: /^https:\/\//.test(j.thumbnail_url || '') ? j.thumbnail_url : '' };
  } catch {
    return null;
  }
}

export const spotifyAlbumUrl = (id) => `https://open.spotify.com/album/${id}`;

// "Ali Farka Touré & Toumani Diabate" → "Ali Farka Touré", for Spotify's artist filter.
const firstArtist = (artist) => String(artist || '').split(/\s*(?:,|&|\+|\bfeat\.?|\bfeaturing\b|\bwith\b|\bx\b)\s*/i)[0].trim();

// The Spotify album that matches an album from Apple's catalog, if any. "confident" means the
// titles are the same (ignoring editions like "Deluxe" or "Remastered") and an artist matches.
export function pickSpotify(items, album) {
  const title = norm(cleanTitle(album.title));
  const artist = ` ${norm(album.artist)} `;
  let best = null;
  for (const it of items || []) {
    const name = norm(cleanTitle(it.name));
    if (!name || !title) continue;
    const exact = name === title;
    if (!exact && !name.startsWith(`${title} `) && !title.startsWith(`${name} `)) continue;
    const artists = (Array.isArray(it.artists) ? it.artists : [it.artists]).map(norm).filter(Boolean);
    if (!artists.some((x) => artist.includes(` ${x} `) || ` ${x} `.includes(artist))) continue;
    let score = exact ? 100 : 50;
    if (album.track_count && it.total_tracks === album.track_count) score += 10;
    if (album.year && String(it.release_date || '').startsWith(String(album.year))) score += 5;
    if (it.type === 'album') score += 3;
    if (!best || score > best.score) best = { ...it, artists, names: (Array.isArray(it.artists) ? it.artists : [it.artists]).join(', '), score, confident: exact };
  }
  return best;
}

// Search Spotify through the club's database: first with Spotify's album and artist filters, then plainly.
export async function findOnSpotify(rpc, album) {
  const title = cleanTitle(album.title) || album.title;
  if (!title || !album.artist) return null;
  let guess = null;
  for (const q of [`album:${title} artist:${firstArtist(album.artist)}`, `${title} ${album.artist}`]) {
    const match = pickSpotify(await rpc('spotify_albums', { p_query: q }), album);
    if (match?.confident) return match;
    guess ||= match;
  }
  return guess;
}

export const spotifySearch = (title, artist) =>
  `https://open.spotify.com/search/${encodeURIComponent(`${cleanTitle(title)} ${artist}`.trim())}/albums`;
export const spotifyLink = (album) => album.spotify_url || spotifySearch(album.title, album.artist);
