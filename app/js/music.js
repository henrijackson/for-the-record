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

export async function searchAlbums(term, signal) {
  const url = `${ITUNES}/search?${new URLSearchParams({ term, entity: 'album', limit: '25', country: 'US' })}`;
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(busy(res.status));
  const data = await res.json();
  return (data.results || [])
    .filter((a) => a.collectionId && a.collectionName)
    .map((a) => ({
      apple_id: a.collectionId,
      title: a.collectionName,
      artist: a.artistName || '',
      year: a.releaseDate ? Number(a.releaseDate.slice(0, 4)) : null,
      genre: a.primaryGenreName || '',
      cover_url: art(a.artworkUrl100, 600),
      thumb: art(a.artworkUrl100, 160),
      track_count: a.trackCount || null,
    }));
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

export const spotifySearch = (title, artist) =>
  `https://open.spotify.com/search/${encodeURIComponent(`${cleanTitle(title)} ${artist}`.trim())}/albums`;
export const spotifyLink = (album) => album.spotify_url || spotifySearch(album.title, album.artist);
