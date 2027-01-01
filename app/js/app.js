// For the Record: the app's screens, and what each button does.
// Everything the app shows comes from one call, get_state (see supabase/schema.sql),
// and every action sends back a fresh copy of it.
import { createBackend } from './backend.js';
import { showGate, showJoin } from './gate.js';
import {
  $, $$, html, raw, setHTML, toast, openSheet, closeSheet, sheetBody, sheetIsOpen, initSheet, confirmDialog,
  choiceDialog, syncClock, now, fmt, timeLeft, timeUntil, duration, trackTime, score1, plural, initials,
} from './ui.js';
import {
  art, isAppleArt, cleanTitle, searchAlbums, albumTracks, parseSpotify, isShortSpotifyLink, spotifyInfo,
  spotifySearch, spotifyLink, findOnSpotify, spotifyAlbumUrl, albumFacts,
} from './music.js';
import { coverAccent, setAccent, DEFAULT_ACCENT } from './color.js';
import { pushStatus, enablePush, disablePush, refreshPush } from './push.js';

const app = {
  backend: null,
  state: null,
  sig: '',             // the last state as text, to skip redrawing when nothing changed
  tab: 'week',
  loadedAt: 0,
  sheet: null,         // the open sheet: { kind, render, live }
  poolSort: 'new',
  revealOpen: new Map(), // week id → whether its reveal is expanded under "Last week"
  tracksOpen: false,
  records: null,       // the Records list (get_records), loaded when the tab is opened
  rec: { filter: 'all', sort: 'recent', genre: '', decade: '', country: '' },
  recMoreOpen: false,
  detail: null,        // the album page that's open (get_album_detail)
  logging: null,       // the listen or late review being written on an album page
  weekCache: new Map(), // older weeks opened from Records, for late reviews
  push: '',            // this phone's notifications: 'on', 'off', 'denied', ... (see push.js)
  picking: null,       // the review whose emoji picker is open (its thread key)
  replying: null,      // the review you're writing a reply to (its thread key)
  replyDrafts: new Map(), // thread key → a reply not sent yet
  trash: null,         // your Recently deleted listens (get_deleted_listens), loaded with Settings
};
const isDemo = () => app.backend?.mode === 'demo';
const me = () => app.state.me;

// ---------------------------------------------------------------------------
// Icons
// ---------------------------------------------------------------------------

const svg = (body, cls = 'i') => raw(`<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`);
const I = {
  week: svg('<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2.6"/><path d="M12 5.6a6.4 6.4 0 0 1 6.4 6.4"/>'),
  catalogue: svg('<rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.5"/>'),
  next: svg('<path d="M4 6h12M4 11h12M4 16h6"/><path d="M14.5 14v6.5l5.5-3.25z" fill="currentColor" stroke="none"/>'),
  check: svg('<path d="M5 12.5l4.2 4.2L19 7"/>', 'i i-check'),
  play: svg('<path d="M8 5.5v13l10.5-6.5z" fill="currentColor" stroke="none"/>'),
  note: svg('<path d="M9 18V6.5l10-2V16"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="16.5" cy="16" r="2.5"/>'),
  plus: svg('<path d="M12 5v14M5 12h14"/>'),
  close: svg('<path d="M6 6l12 12M18 6L6 18"/>'),
  search: svg('<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/>'),
  lock: svg('<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>'),
  chevron: svg('<path d="M9 6l6 6-6 6"/>', 'i i-chev'),
  book: svg('<path d="M3 5.5c2.5-1.2 5.5-1.2 9 .7 3.5-1.9 6.5-1.9 9-.7v13c-2.5-1.2-5.5-1.2-9 .7-3.5-1.9-6.5-1.9-9-.7z"/><path d="M12 6.2v13.5"/>'),
  back: svg('<path d="M15 6l-6 6 6 6"/>'),
  ext: svg('<path d="M14 5h5v5M19 5l-8 8M18 14v4a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h4"/>'),
  bell: svg('<path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15z"/><path d="M10 21a2.2 2.2 0 0 0 4 0"/>'),
  smilePlus: svg('<path d="M20.9 12.9A9 9 0 1 1 11.1 3.1"/><path d="M8.5 14.5a4.5 4.5 0 0 0 7 0"/><circle cx="9" cy="10" r="1.1" fill="currentColor" stroke="none"/><circle cx="15" cy="10" r="1.1" fill="currentColor" stroke="none"/><path d="M18.5 2.5v6M15.5 5.5h6"/>'),
  reply: svg('<path d="M20 11.5a8 8 0 0 1-11.7 7.1L4 20l1.2-4A8 8 0 1 1 20 11.5z"/>'),
};

// ---------------------------------------------------------------------------
// Start-up and loading
// ---------------------------------------------------------------------------

const TABS = [
  { id: 'week', label: 'This week', icon: I.week },
  { id: 'records', label: 'Records', icon: I.catalogue },
  { id: 'next', label: 'Up next', icon: I.next },
];
const tabFromHash = () => {
  const h = location.hash.slice(1) === 'catalogue' ? 'records' : location.hash.slice(1); // the old name still works
  return TABS.some((t) => t.id === h) ? h : 'week';
};

async function boot() {
  const recovering = /type=recovery/.test(location.hash); // arrived from a password-reset email
  app.tab = tabFromHash();
  initSheet();
  bindEvents();
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
    navigator.serviceWorker.addEventListener('message', onWorkerMessage);
  }
  try {
    app.backend = await createBackend();
  } catch (e) {
    return fatal(e.message, true);
  }
  if (isDemo()) mountDemoButton();
  app.backend.auth.onChange((event) => {
    if (event === 'PASSWORD_RECOVERY') gate('reset');
    else if (event === 'SIGNED_OUT') gate('in');
  });
  setInterval(tickClocks, 20_000);
  window.addEventListener('hashchange', () => {
    const tab = tabFromHash();
    if (app.state?.joined && tab !== app.tab) switchTab(tab);
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { quietRefresh(20_000); checkPush(); } });
  const session = await app.backend.auth.session().catch(() => null);
  if (!session) return gate('in');
  if (recovering) return gate('reset');
  await load();
  if (app.tab === 'records' && app.state?.joined) loadRecords();
  checkPush({ refresh: true });
}

function gate(mode = 'in', note = '') {
  app.state = null;
  app.sig = '';
  closeSheet();
  showGate($('#app'), app.backend, afterSignIn, mode, note);
}
function afterSignIn(message) {
  load().then(() => { if (message) toast(message); checkPush({ refresh: true }); });
}

async function load() {
  try {
    setState(await app.backend.rpc('get_state'));
  } catch (e) {
    if (/sign in first/i.test(e.message)) return gate('in');
    if (app.state) toast(e.message, 'error');
    else fatal(e.message, true);
  }
}

function fatal(message, retry = false) {
  setHTML($('#app'), html`
    <main class="gate">
      <div class="gate-brand"><div class="gate-disc" aria-hidden="true"><span></span></div><h1>For the Record</h1></div>
      <div class="gate-form">
        <h2>Something's not right</h2>
        <p class="muted">${message}</p>
        ${retry ? html`<button class="btn primary block" type="button" data-act="retry">Try again</button>` : ''}
      </div>
    </main>`);
}

function setState(state) {
  app.state = state;
  app.sig = JSON.stringify({ ...state, now: 0 });
  app.loadedAt = Date.now();
  syncClock(state.now);
  for (const [k, d] of drafts) if (!d.dirty) drafts.delete(k);
  updateDemoButton();
  if (!state.joined) {
    closeSheet();
    showJoin($('#app'), state, app.backend, (next) => {
      setState(next);
      toast(`Welcome to the club, ${next.me.name}.`);
    }, isDemo() ? null : signOut);
    return;
  }
  render();
  if (app.sheet?.live && sheetIsOpen()) setHTML(sheetBody(), app.sheet.render());
}

// Refresh in the background (on a timer, or when the app comes back on screen),
// but never while someone is typing or has a sheet open.
async function quietRefresh(minAge) {
  if (!app.state?.joined || document.hidden || sheetIsOpen() || isTyping()) return;
  if (Date.now() - app.loadedAt < minAge) return;
  app.loadedAt = Date.now();
  try {
    const next = await app.backend.rpc('get_state');
    if (app.tab === 'records') loadRecords();
    if (JSON.stringify({ ...next, now: 0 }) === app.sig) { app.state = next; syncClock(next.now); return; }
    if (!isTyping() && !sheetIsOpen()) setState(next);
  } catch { /* try again on the next tick */ }
}
const isTyping = () => !!document.activeElement?.matches?.('input, textarea, select');

function tickClocks() {
  for (const el of $$('[data-until]')) el.textContent = (el.dataset.fmt === 'until' ? timeUntil : timeLeft)(el.dataset.until);
  const s = app.state;
  if (!s?.joined) return;
  const deadline = s.current && !s.current.revealed_at ? s.current.ends_at : null;
  const passed = [deadline, s.next_week_starts].some((t) => t && Date.parse(t) <= now());
  quietRefresh(passed ? 15_000 : 120_000);
}

// ---------------------------------------------------------------------------
// The frame: top bar, the current tab, the tab bar
// ---------------------------------------------------------------------------

function render() {
  if (!$('#shell')) {
    setHTML($('#app'), html`
      <div id="shell">
        <header class="topbar">
          <div class="brand"><span class="brand-disc" aria-hidden="true"></span><span>For the Record</span></div>
          <button class="avatar" type="button" data-act="settings" aria-label="Settings and the club"></button>
        </header>
        <main id="main"></main>
        <nav class="tabbar" aria-label="Sections">
          ${TABS.map((t) => html`<button type="button" data-act="tab" data-tab="${t.id}">${t.icon}<span>${t.label}</span></button>`)}
        </nav>
      </div>`);
  }
  const s = app.state;
  $('#shell .avatar').textContent = initials(s.me.name);
  for (const b of $$('.tabbar [data-tab]')) {
    if (b.dataset.tab === app.tab) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  }
  const main = $('#main');
  setHTML(main, app.tab === 'next' ? viewNext(s) : app.tab === 'records' ? viewRecords(s) : viewWeek(s));
  for (const t of $$('textarea', main)) grow(t);
  applyAccent();
}

function switchTab(tab) {
  if (!TABS.some((t) => t.id === tab)) return;
  app.tab = tab;
  history.replaceState(history.state, '', `#${tab}`);
  render();
  window.scrollTo(0, 0);
  if (tab === 'records') loadRecords();
}

// Each week's page takes its color from the album cover.
function applyAccent() {
  const pick = () => (app.state?.current?.album || app.state?.previous?.album)?.cover_url;
  const url = pick();
  if (!url) return setAccent(DEFAULT_ACCENT);
  coverAccent(url).then((c) => { if (pick() === url) setAccent(c); });
}

// ---------------------------------------------------------------------------
// Shared pieces
// ---------------------------------------------------------------------------

const thumbUrl = (url) => (isAppleArt(url) ? art(url, 200) : url);
const coverImg = (a, cls, src = a.cover_url, lazy = true) => (src
  ? html`<img class="${cls}" src="${src}" alt="Cover of ${a.title}" ${lazy ? 'loading="lazy"' : ''} decoding="async">`
  : html`<div class="${cls} cover-blank" aria-hidden="true"><span>${initials(a.title)}</span></div>`);
const albumMeta = (a) => html`
  <p class="album-meta">${[a.year, a.genre, a.country, a.language].filter(Boolean).join(' · ')}</p>
  ${a.styles?.length ? html`<p class="album-meta styles">${a.styles.join(' · ')}</p>` : ''}
  ${a.track_count || a.duration_ms
    ? html`<p class="album-meta">${[a.track_count && plural(a.track_count, 'track'), duration(a.duration_ms)].filter(Boolean).join(' · ')}</p>`
    : ''}`;
const sheetTop = (title) => html`
  <div class="sheet-top ${title ? '' : 'bare'}"><h2>${title}</h2>
    <button type="button" class="icon-btn" data-close aria-label="Close">${I.close}</button></div>`;
const weekly = (iso) => `${new Date(iso).toLocaleDateString(undefined, { weekday: 'long' })} at ${fmt.time(iso)}`;
const findWeek = (id) => [app.state.current, app.state.previous, ...app.weekCache.values()].find((w) => w?.id === id);

function sheet(kind, render, { live = false, label = '' } = {}) {
  const entry = { kind, render, live };
  app.sheet = entry;
  return openSheet(render(), { label, onClose: () => { if (app.sheet === entry) app.sheet = null; } });
}

function grow(t) {
  t.style.height = 'auto';
  t.style.height = `${Math.min(t.scrollHeight + 2, 520)}px`;
}

// ---------------------------------------------------------------------------
// This week
// ---------------------------------------------------------------------------

function viewWeek(s) {
  const cur = s.current;
  if (!cur) return viewPreseason(s);
  const prev = s.previous?.album && s.previous.revealed_at ? s.previous : null;
  const fresh = !!prev && now() - Date.parse(prev.revealed_at) < 3 * 864e5;
  return html`
    ${pushCard()}
    ${fresh ? html`
      <button type="button" class="banner" data-act="goto-reveal" data-week="${prev.id}">
        <span class="banner-k">The reveal is in</span>
        <span class="banner-t">Week ${prev.id}: <b>${prev.album.title}</b> ${prev.unlocked === false
          ? 'is out. Add your review to see the scores.'
          : prev.average == null ? 'got no reviews' : html`scored <b>${score1(prev.average)}</b>`}</span>
        ${I.chevron}
      </button>` : ''}
    ${cur.album ? weekWithAlbum(cur, s) : weekWithout(cur, s)}
    ${prev ? lastWeek(prev, fresh) : ''}`;
}

function viewPreseason(s) {
  const n = s.pool.length;
  return html`
    <section class="preseason">
      <div class="disc lg spin" aria-hidden="true"></div>
      <p class="eyebrow">Week 1</p>
      <h1>The first album drops ${fmt.dayLong(s.next_week_starts)}</h1>
      <p class="countdown"><span data-until="${s.next_week_starts}" data-fmt="until">${timeUntil(s.next_week_starts)}</span> · ${fmt.time(s.next_week_starts)}</p>
      <p>Until then, fill the pool. ${n
        ? html`There ${n === 1 ? 'is' : 'are'} <b>${plural(n, 'album')}</b> in it so far, and one gets drawn at random for week 1.`
        : 'It’s empty so far. One album gets drawn from it at random for week 1.'}</p>
      <button class="btn primary" type="button" data-act="suggest">${I.plus}Suggest an album</button>
    </section>
    ${pushCard()}`;
}

function weekWithAlbum(w, s) {
  const revealed = !!w.revealed_at;
  return html`
    ${hero(w)}
    ${revealed
      ? html`
        ${revealCard(w)}
        ${!w.my_review?.submitted_at ? reviewEditor(w, { late: true }) : ''}
        <p class="next-up">Next album: ${fmt.dayTime(s.next_week_starts)}, <span data-until="${s.next_week_starts}" data-fmt="until">${timeUntil(s.next_week_starts)}</span>.</p>`
      : html`${statusCard(w)}${reviewEditor(w)}`}
    ${tracklist(w.album)}`;
}

function weekWithout(w, s) {
  const paused = w.chosen_by === 'paused';
  return html`
    <section class="preseason">
      <div class="disc lg" aria-hidden="true"></div>
      <p class="eyebrow">Week ${w.id} · ${fmt.short(w.starts_at)} – ${fmt.short(w.ends_at)}</p>
      <h1>${paused ? 'Week off' : 'Nothing to draw'}</h1>
      <p>${paused ? 'The club is taking this week off.' : 'The pool was empty when this week started.'}
        The next album drops ${fmt.dayTime(s.next_week_starts)}.</p>
      ${paused ? '' : html`<p>${s.me.is_admin
        ? 'Add a few albums in Up next, then draw one for this week.'
        : 'Add a few albums in Up next, and the admin can draw one for this week.'}</p>`}
      <div class="row-actions center">
        ${paused ? '' : html`<button class="btn ghost" type="button" data-act="tab" data-tab="next">Go to Up next</button>`}
        ${s.me.is_admin ? html`<button class="btn primary" type="button" data-act="redraw">${paused ? 'Draw one anyway' : 'Draw an album now'}</button>` : ''}
      </div>
    </section>`;
}

function hero(w) {
  const a = w.album;
  const big = isAppleArt(a.cover_url) ? art(a.cover_url, 1000) : a.cover_url;
  const how = { lock: 'Locked in by a member', redraw: 'Redrawn by the admin', draw: 'Drawn at random from the pool' }[w.chosen_by];
  return html`
    <section class="hero">
      ${a.cover_url ? html`<img class="hero-bg" src="${a.cover_url}" alt="" aria-hidden="true">` : ''}
      <div class="hero-inner">
        <p class="eyebrow">Week ${w.id} · ${fmt.short(w.starts_at)} – ${fmt.short(w.ends_at)}</p>
        ${coverImg(a, 'cover', big, false)}
        <h1 class="album-title">${a.title}</h1>
        <p class="album-artist">${a.artist}</p>
        ${albumMeta(a)}
        ${a.pitch ? html`<blockquote class="pitch">“${a.pitch}”</blockquote>` : ''}
        <p class="suggester">${suggesterLine(w)}</p>
        <a class="btn spotify" href="${spotifyLink(a)}" target="_blank" rel="noopener">${I.play}${a.spotify_url ? 'Play on Spotify' : 'Find it on Spotify'}</a>
        ${how ? html`<p class="how">${how}</p>` : ''}
      </div>
    </section>`;
}

function suggesterLine(w) {
  if (w.revealed_at) {
    if (!w.suggester) return '';
    return w.suggester.user_id === me().user_id ? 'You suggested this one.' : html`Suggested by <b>${w.suggester.name}</b>`;
  }
  return w.suggested_by_me
    ? 'You suggested this one. Nobody else knows until the reveal.'
    : 'Who suggested it stays secret until the reveal.';
}

function statusCard(w) {
  const done = w.progress.filter((p) => p.submitted).length;
  const total = w.progress.length;
  const waitingOnMe = !w.my_review?.submitted_at && total > 1 && done === total - 1;
  return html`
    <section class="card status">
      <div class="due">
        <p class="label">Reviews due</p>
        <p class="due-when">${fmt.dayTime(w.ends_at)}</p>
        <p class="due-left" data-until="${w.ends_at}">${timeLeft(w.ends_at)}</p>
      </div>
      <div class="who">
        <p class="label">${done} of ${total} on the record${waitingOnMe ? ' · waiting on you' : ''}</p>
        <ul class="chips">${w.progress.map((p) => html`
          <li class="chip ${p.submitted ? 'done' : ''}">${p.submitted ? I.check : html`<span class="dot" aria-hidden="true"></span>`}<span>${p.user_id === me().user_id ? 'You' : p.name}</span><span class="sr">${p.submitted ? ' (done)' : ' (not yet)'}</span></li>`)}
        </ul>
      </div>
      <p class="fine">All reviews are revealed together, as soon as the last one is in or when the week ends.</p>
    </section>`;
}

function tracklist(a) {
  const tracks = a.tracks || [];
  if (!tracks.length) return '';
  const discs = new Set(tracks.map((t) => t.disc || 1)).size > 1;
  let lastDisc = 0;
  return html`
    <details class="card tracks" ${app.tracksOpen ? 'open' : ''}>
      <summary><h2>Tracklist</h2><span class="fine">${plural(tracks.length, 'track')}${a.duration_ms ? ` · ${duration(a.duration_ms)}` : ''}</span>${I.chevron}</summary>
      <ol>${tracks.map((t) => {
        const head = discs && t.disc !== lastDisc ? html`<li class="disc-head">Disc ${t.disc}</li>` : '';
        lastDisc = t.disc;
        return html`${head}<li><span class="tn">${t.n}</span><span class="tt">${t.name}</span><span class="td">${trackTime(t.ms)}</span></li>`;
      })}</ol>
    </details>`;
}

// --- The reveal ---
// Everyone can read the reviews; scores show once you've given yours (w.unlocked).

function revealCard(w) {
  const reviews = w.reviews || [];
  const before = w.heard_before || [];
  const early = Date.parse(w.revealed_at) < Date.parse(w.ends_at);
  const unlocked = w.unlocked !== false;
  const answered = reviews.filter((r) => r.would_relisten != null);
  const again = answered.filter((r) => r.would_relisten).length;
  const fav = topFavorite(reviews);
  return html`
    <section class="card reveal" id="reveal-${w.id}">
      <div class="card-head"><h2>The reveal</h2><span class="seal on">On the record</span></div>
      <p class="fine">${early
        ? `Everyone was in, so it was revealed early: ${fmt.dayTime(w.revealed_at)}.`
        : `Revealed ${fmt.dayTime(w.revealed_at)}.`}</p>
      ${reviews.length ? html`
        ${unlocked ? html`
          <div class="avg">
            <span class="avg-num">${score1(w.average)}</span>
            <span class="avg-label">group score<br>from ${plural(reviews.length, 'review')}</span>
          </div>
          ${scoreStrip(reviews)}`
        : html`<p class="locked-note">${I.lock}<span>The scores unlock once you’ve put in your own review. Everyone’s words are below.</span></p>`}
        <ul class="facts">
          ${w.suggester ? html`<li>Suggested by <b>${w.suggester.user_id === me().user_id ? 'you' : w.suggester.name}</b></li>` : ''}
          ${unlocked && answered.length ? html`<li><b>${again} of ${answered.length}</b> would listen again</li>` : ''}
          ${fav ? html`<li>Favorite track: <b>${fav.name}</b> (${fav.n} votes)</li>` : ''}
        </ul>
        <div class="reviews">${reviews.map((r) => reviewItem(r))}</div>`
      : html`<p class="muted">Nobody put a review on the record this week.</p>`}
      ${before.length ? html`
        <h3 class="sub-title">Heard before the club</h3>
        <div class="reviews">${before.map((r) => reviewItem(r, { tag: 'Heard before', when: r.listened_on }))}</div>` : ''}
    </section>`;
}

function topFavorite(reviews) {
  const counts = new Map();
  for (const r of reviews) if (r.favorite_track) counts.set(r.favorite_track, (counts.get(r.favorite_track) || 0) + 1);
  let best = null;
  for (const [name, n] of counts) if (!best || n > best.n) best = { name, n };
  return best && best.n > 1 ? best : null;
}

// Everyone's scores on a 0–10 line. Scores close together stack upward.
function scoreStrip(reviews) {
  const sorted = [...reviews].sort((a, b) => a.score - b.score);
  const rows = [];
  const dots = sorted.map((r) => {
    let lv = 0;
    while ((rows[lv] || []).some((x) => Math.abs(x - r.score) < 0.75)) lv++;
    (rows[lv] ||= []).push(Number(r.score));
    return { r, lv };
  });
  return html`
    <div class="strip" style="--rows:${rows.length}" role="img" aria-label="${sorted.map((r) => `${r.name} ${score1(r.score)}`).join(', ')}">
      <div class="strip-line"></div>
      ${dots.map(({ r, lv }) => html`<span class="strip-dot" style="left:${(Number(r.score) * 10).toFixed(1)}%;--lv:${lv}" title="${r.name}: ${score1(r.score)}">${initials(r.name)}</span>`)}
      <span class="strip-tick" style="left:0%">0</span><span class="strip-tick" style="left:50%">5</span><span class="strip-tick" style="left:100%">10</span>
    </div>`;
}

// One review or listen. A null score means it's hidden from you for now.
function reviewItem(r, { tag = '', when = '' } = {}) {
  const date = when ? (/^\d{4}-\d{2}-\d{2}$/.test(when) ? fmt.date(when) : fmt.short(when)) : '';
  return html`
    <article class="review">
      <header>
        <span class="avatar sm" aria-hidden="true">${initials(r.name)}</span>
        <b>${r.user_id === me().user_id ? 'You' : r.name}</b>
        ${date ? html`<span class="when">${date}</span>` : ''}
        ${r.is_late ? html`<span class="tag">Late</span>` : ''}
        ${tag ? html`<span class="tag">${tag}</span>` : ''}
        ${r.score == null
          ? html`<span class="score-lock">${I.lock}hidden</span>`
          : html`<span class="review-score">${score1(r.score)}</span>`}
      </header>
      ${r.favorite_track ? html`<p class="review-fav">${I.note}<span>${r.favorite_track}</span></p>` : ''}
      ${r.body ? html`<p class="review-body">${r.body}</p>` : ''}
      ${r.would_relisten != null ? html`<p class="review-again">${r.would_relisten ? 'Would listen again' : 'Wouldn’t listen again'}</p>` : ''}
      ${threadBlock(r.thread, r.user_id === me().user_id ? '' : r.name)}
    </article>`;
}

function lastWeek(w, fresh) {
  const open = app.revealOpen.has(w.id) ? app.revealOpen.get(w.id) : fresh;
  return html`
    <section class="last-week" id="last-${w.id}">
      <h2 class="section-title">Last week</h2>
      <button type="button" class="lw-row" data-act="toggle-reveal" data-week="${w.id}" aria-expanded="${String(open)}">
        ${coverImg(w.album, 'thumb', thumbUrl(w.album.cover_url))}
        <span class="lw-text"><b>${w.album.title}</b><span>${w.album.artist} · week ${w.id}</span></span>
        ${w.unlocked === false
          ? html`<span class="lw-score locked">${I.lock}<small>locked</small></span>`
          : html`<span class="lw-score"><b>${score1(w.average)}</b><small>group</small></span>`}
        ${I.chevron}
      </button>
      ${open ? revealCard(w) : ''}
      ${!w.my_review?.submitted_at ? html`<button type="button" class="btn ghost block" data-act="late-review" data-week="${w.id}">Add a late review</button>` : ''}
    </section>`;
}

// --- Replies and reactions ---
// Under every review you can read: emoji reactions (any emoji; the same one again takes yours back)
// and replies. A "thread" is one review's replies and reactions, named by its week (a club review)
// or album (a listen) plus its author. Each change sends back the whole thread, which replaces every
// copy of it on screen: the same review can be on This week and on its album page at once.

const threadKey = (t) => `${t.week ?? ''}|${t.album ?? ''}|${t.author}`;
const boxKey = (box) => `${box.dataset.week}|${box.dataset.album}|${box.dataset.author}`;
const threadArgs = (t) => ({ p_week: t.week, p_album: t.album, p_author: t.author });
const reactedBy = (x) => cap(joinNames(x.who.map((w) => (w.user_id === me().user_id ? 'you' : w.name))));

function threadBlock(t, name) {
  if (!t?.open) return '';
  const key = threadKey(t);
  const picking = app.picking === key;
  return html`
    <div class="thread" data-week="${t.week ?? ''}" data-album="${t.album ?? ''}" data-author="${t.author}">
      <div class="reacts">
        ${t.reactions.map((x) => html`<button type="button" class="react ${x.mine ? 'on' : ''}" data-act="react" data-emoji="${x.emoji}"
          aria-pressed="${String(x.mine)}" title="${reactedBy(x)}" aria-label="${x.emoji} from ${reactedBy(x)}"><span>${x.emoji}</span><span class="n">${x.count}</span></button>`)}
        <button type="button" class="react add" data-act="react-pick" aria-expanded="${String(picking)}" aria-label="React with an emoji">${I.smilePlus}</button>
        <button type="button" class="reply-btn" data-act="reply-open">${I.reply}Reply</button>
      </div>
      ${picking ? emojiPicker() : ''}
      ${t.replies.length ? html`<ul class="replies">${t.replies.map(replyItem)}</ul>` : ''}
      ${app.replying === key ? replyForm(key, name) : ''}
    </div>`;
}

function emojiPicker() {
  const used = clubEmoji().slice(0, 8);
  return html`
    <div class="emoji-pick">
      <input class="emoji-input" type="text" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false"
        enterkeyhint="done" placeholder="Pick any emoji" aria-label="Pick any emoji from your keyboard">
      ${used.length ? html`<div class="emoji-used"><span>Used lately</span>${used.map((e) => html`
        <button type="button" class="react quick" data-act="react-add" data-emoji="${e}" aria-label="React with ${e}">${e}</button>`)}</div>` : ''}
    </div>`;
}

function replyItem(r) {
  const mine = r.user_id === me().user_id;
  return html`
    <li class="reply">
      <span class="avatar xs" aria-hidden="true">${initials(r.name)}</span>
      <div>
        <p class="reply-head"><b>${mine ? 'You' : r.name}</b><span class="when">${ago(r.at)}</span>
          ${mine ? html`<button type="button" class="link quiet" data-act="reply-delete" data-id="${r.id}">Delete</button>` : ''}</p>
        <p class="reply-body">${r.body}</p>
      </div>
    </li>`;
}

function replyForm(key, name) {
  const label = name ? `Reply to ${name}` : 'Reply';
  return html`
    <form class="reply-form">
      <textarea name="reply" rows="2" maxlength="1000" placeholder="${label}…" aria-label="${label}">${app.replyDrafts.get(key) || ''}</textarea>
      <div class="reply-actions">
        <button type="button" class="link quiet" data-act="reply-cancel">Cancel</button>
        <button type="submit" class="btn primary sm">Send</button>
      </div>
    </form>`;
}

function ago(iso) {
  const min = Math.floor((now() - Date.parse(iso)) / 60000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  if (min < 24 * 60) return `${Math.floor(min / 60)} hr ago`;
  return fmt.short(iso);
}

// Every review on screen that has a thread: this week, last week, older weeks, and the open album page.
function threadHolders() {
  const out = [];
  const add = (x) => { if (x?.thread) out.push(x); };
  for (const w of [app.state?.current, app.state?.previous, ...app.weekCache.values()]) {
    for (const r of [...(w?.reviews || []), ...(w?.heard_before || [])]) add(r);
  }
  const d = app.detail;
  if (d) { for (const e of d.entries || []) add(e); add(d.my_listen); add(d.week?.my_review); }
  return out;
}
function threadOf(el) {
  const box = el.closest('.thread');
  if (!box) return null;
  const key = boxKey(box);
  return threadHolders().map((h) => h.thread).find((t) => threadKey(t) === key) || null;
}
// The emoji used most on screen, offered first in the picker.
function clubEmoji() {
  const counts = new Map();
  for (const h of threadHolders()) for (const x of h.thread.reactions) counts.set(x.emoji, (counts.get(x.emoji) || 0) + x.count);
  return [...counts].sort((a, b) => b[1] - a[1]).map(([e]) => e);
}

function patchThread(t) {
  const key = threadKey(t);
  for (const h of threadHolders()) if (threadKey(h.thread) === key) h.thread = t;
  if (app.state) app.sig = JSON.stringify({ ...app.state, now: 0 });
  redrawThreads();
}
function redrawThreads() {
  if (!app.state?.joined) return;
  render();
  refreshRecordSheet();
}
function focusThread(key, sel, inSheet) {
  const root = inSheet && sheetIsOpen() ? sheetBody() : $('#main');
  const box = $$('.thread', root).find((b) => boxKey(b) === key);
  const field = box && $(sel, box);
  if (!field) return;
  field.focus({ preventScroll: true });
  field.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

// Changes to one thread go to the server one at a time, in the order they were made.
const threadQueue = new Map();
function sendThread(t, call, { before } = {}) {
  const key = threadKey(t);
  const run = (threadQueue.get(key) || Promise.resolve()).then(async () => {
    try {
      const next = await call();
      before?.();
      patchThread(next);
      return true;
    } catch (e) {
      toast(e.message, 'error');
      return false;
    }
  });
  threadQueue.set(key, run);
  return run;
}

// Your reaction shows straight away; the server's answer then replaces it.
function reacted(t, emoji) {
  const mine = me();
  const reactions = t.reactions.map((x) => ({ ...x, who: [...x.who] }));
  const x = reactions.find((r) => r.emoji === emoji);
  if (x?.mine) Object.assign(x, { count: x.count - 1, mine: false, who: x.who.filter((w) => w.user_id !== mine.user_id) });
  else if (x) Object.assign(x, { count: x.count + 1, mine: true, who: [...x.who, { user_id: mine.user_id, name: mine.name }] });
  else reactions.push({ emoji, count: 1, mine: true, who: [{ user_id: mine.user_id, name: mine.name }] });
  return { ...t, reactions: reactions.filter((r) => r.count > 0) };
}
async function toggleReaction(t, emoji, { addOnly = false } = {}) {
  app.picking = null;
  if (addOnly && t.reactions.some((x) => x.emoji === emoji && x.mine)) return redrawThreads();
  patchThread(reacted(t, emoji));
  const ok = await sendThread(t, () => app.backend.rpc('toggle_reaction', { ...threadArgs(t), p_emoji: emoji }));
  if (!ok) reloadThreads();
}
async function reloadThreads() {
  await load();
  const d = app.detail;
  if (!d || app.sheet?.kind !== 'record' || !sheetIsOpen()) return;
  try {
    app.detail = await app.backend.rpc('get_album_detail', { p_album: d.id });
    refreshRecordSheet();
  } catch { /* the album page catches up the next time it opens */ }
}

// The emoji picker is a text box: the phone's emoji keyboard is the picker. The first emoji typed wins.
const EMOJI = /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u;
function firstEmoji(text) {
  const parts = typeof Intl.Segmenter === 'function'
    ? Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text), (s) => s.segment)
    : Array.from(text);
  return parts.find((g) => EMOJI.test(g) && [...g].length <= 16) || null;
}
function pickedEmoji(input) {
  const emoji = firstEmoji(input.value);
  if (!emoji) return;
  const t = threadOf(input);
  input.value = '';
  input.blur();
  if (t) toggleReaction(t, emoji, { addOnly: true });
}

async function sendReply(form) {
  const t = threadOf(form);
  if (!t) return;
  const body = form.elements.reply.value.trim();
  if (!body) return toast('Write something first.', 'error');
  const btn = $('button[type=submit]', form);
  btn.disabled = true;
  const key = threadKey(t);
  const ok = await sendThread(t, () => app.backend.rpc('add_reply', { ...threadArgs(t), p_body: body }), {
    before: () => {
      app.replyDrafts.delete(key);
      if (app.replying === key) app.replying = null;
      if (form.contains(document.activeElement)) document.activeElement.blur();
    },
  });
  if (!ok) btn.disabled = false;
}

// Press and hold a reaction to see who used it. (A tap adds or takes back yours.)
const hold = { timer: 0, shown: false };
function bindHold() {
  document.addEventListener('pointerdown', (e) => {
    clearTimeout(hold.timer);
    hold.shown = false;
    const chip = e.target.closest?.('.react[data-act=react]');
    if (!chip) return;
    hold.timer = setTimeout(() => { hold.shown = true; toast(`${chip.dataset.emoji} ${chip.title}`); }, 450);
  });
  for (const type of ['pointerup', 'pointercancel']) document.addEventListener(type, () => clearTimeout(hold.timer));
  document.addEventListener('contextmenu', (e) => { if (e.target.closest?.('.react')) e.preventDefault(); });
}

// --- Your review, and your own listens ---
// What you type is kept in this browser until it's saved, so nothing is lost if the app closes.
// Drafts are keyed "w:<week>" for club reviews and "l:<album>" (or "l:new") for your own listens.

const drafts = new Map();
const draftKey = (key) => `ftr-draft:${me().user_id}:${key}`;
const round1 = (n) => Math.round(n * 10) / 10;

function draftFor(key, mine) {
  if (drafts.has(key)) return drafts.get(key);
  let d = {
    score: mine?.score == null ? null : Number(mine.score),
    favorite_track: mine?.favorite_track ?? '',
    would_relisten: mine?.would_relisten ?? null,
    body: mine?.body ?? '',
    dirty: false,
  };
  try {
    const saved = JSON.parse(localStorage.getItem(draftKey(key)) || 'null');
    if (saved && (!mine || Date.parse(saved.at) > Date.parse(mine.updated_at))) d = { ...d, ...saved.d, dirty: true };
  } catch { /* nothing saved */ }
  drafts.set(key, d);
  return d;
}
const getDraft = (w) => draftFor(`w:${w.id}`, w.my_review);

function touchDraft(key, patch) {
  const d = { ...drafts.get(key), ...patch, dirty: true };
  drafts.set(key, d);
  try {
    localStorage.setItem(draftKey(key), JSON.stringify({
      at: new Date(now()).toISOString(),
      d: { score: d.score, favorite_track: d.favorite_track, would_relisten: d.would_relisten, body: d.body },
    }));
  } catch { /* storage full or blocked */ }
  for (const st of $$(`.editor[data-key="${key}"] .editor-status`)) st.textContent = 'Unsaved changes';
}
function clearDraft(key) {
  drafts.delete(key);
  try { localStorage.removeItem(draftKey(key)); } catch { /* fine */ }
}

function editorStatus(w, d) {
  if (d.dirty) return 'Unsaved changes';
  const mine = w.my_review;
  if (!mine) return '';
  return mine.submitted_at
    ? `On the record since ${fmt.dayTime(mine.submitted_at)}`
    : `Draft saved ${fmt.dayTime(mine.updated_at)}`;
}

// The score, favorite track, "listen again?" and review fields, shared by club reviews and listens.
function editorFields(d, tracks) {
  const known = tracks.some((t) => t.name === d.favorite_track);
  return html`
    <div class="score">
      <div class="score-row">
        <button type="button" class="step" data-act="score-step" data-d="-0.1" aria-label="Lower the score by 0.1">−</button>
        <input class="score-input" name="score" inputmode="decimal" autocomplete="off" enterkeyhint="done"
          value="${d.score == null ? '' : score1(d.score)}" placeholder="–" aria-label="Your score, from 0.0 to 10.0">
        <button type="button" class="step" data-act="score-step" data-d="0.1" aria-label="Raise the score by 0.1">+</button>
      </div>
      <input class="score-range ${d.score == null ? 'unset' : ''}" name="score_range" type="range" min="0" max="10" step="0.1"
        value="${d.score ?? 5}" aria-label="Score slider">
      <div class="score-scale" aria-hidden="true"><span>0</span><span>5</span><span>10</span></div>
    </div>
    <label class="field"><span>Favorite track</span>
      ${tracks.length ? html`
        <select name="favorite_track">
          <option value="">Pick one…</option>
          ${!known && d.favorite_track ? html`<option selected>${d.favorite_track}</option>` : ''}
          ${tracks.map((t) => html`<option ${t.name === d.favorite_track ? 'selected' : ''}>${t.name}</option>`)}
        </select>`
      : html`<input name="favorite_track" maxlength="200" autocomplete="off" value="${d.favorite_track}">`}
    </label>
    <div class="field"><span>Would you listen to it again?</span>
      <div class="seg" role="group" aria-label="Would you listen to it again?">
        <button type="button" data-act="relisten" data-v="yes" aria-pressed="${String(d.would_relisten === true)}">Yes</button>
        <button type="button" data-act="relisten" data-v="no" aria-pressed="${String(d.would_relisten === false)}">No</button>
      </div>
    </div>
    <label class="field"><span>Your review</span>
      <textarea name="body" rows="4" maxlength="5000" placeholder="What stayed with you? What didn’t land?">${d.body}</textarea>
    </label>`;
}

function reviewEditor(w, { late = false } = {}) {
  const d = getDraft(w);
  const submitted = !!w.my_review?.submitted_at;
  return html`
    <section class="card editor" data-key="w:${w.id}" data-week="${w.id}" id="editor-${w.id}">
      <div class="card-head">
        <h2>${late ? 'Add a late review' : 'Your review'}</h2>
        <span class="seal ${submitted ? 'on' : ''}">${submitted ? 'On the record' : 'Off the record'}</span>
      </div>
      ${editorFields(d, w.album?.tracks || [])}
      <p class="editor-status" aria-live="polite">${editorStatus(w, d)}</p>
      <div class="row-actions">
        ${submitted
          ? html`<button type="button" class="btn primary" data-act="save-review" data-submit="1">Save changes</button>`
          : html`
            ${late ? '' : html`<button type="button" class="btn ghost" data-act="save-review" data-submit="0">Save draft</button>`}
            <button type="button" class="btn primary" data-act="save-review" data-submit="1">${late ? 'Add it to the record' : 'Put it on the record'}</button>`}
      </div>
      <p class="fine">${late
        ? 'The reviews are already out, so yours is added and marked late. It unlocks the scores for you.'
        : submitted
          ? 'You can still change it until the reveal.'
          : 'Nobody sees it until the reveal. You can still edit it after putting it on the record.'}</p>
    </section>`;
}

// Your own listen of an album, outside the club's weekly album. app.logging says which album.
function listenEditor(lg) {
  const d = draftFor(lg.key, lg.existing);
  return html`
    <section class="card editor listen-editor" data-key="${lg.key}">
      <div class="card-head">
        <h2>${lg.existing ? 'Your listen' : 'Log your listen'}</h2>
        ${lg.inPool && !lg.withdraw ? html`<span class="seal">Only you</span>` : ''}
      </div>
      ${editorFields(d, lg.album?.tracks || [])}
      <p class="editor-status" aria-live="polite">${d.dirty ? 'Unsaved changes' : ''}</p>
      <div class="row-actions">
        ${lg.isNew ? html`<button type="button" class="btn ghost" data-act="save-later">Save for later instead</button>` : ''}
        <button type="button" class="btn primary" data-act="save-listen">${lg.existing ? 'Save changes' : 'Log it'}</button>
      </div>
      <p class="fine">${lg.withdraw
        ? 'Logging it takes it out of the pool. Everyone can read your review; your score shows once they’ve logged theirs.'
        : lg.inPool
          ? 'It’s waiting in the pool, so only you see this until the club plays it. You’ll be marked as having heard it.'
          : 'Everyone can read your review. Your score shows to others once they’ve logged theirs.'}</p>
    </section>`;
}

function parseScore(text) {
  const t = String(text).trim().replace(',', '.');
  if (!t) return null;
  const n = Number(t);
  if (!Number.isFinite(n)) return undefined; // half-typed: leave it alone
  return Math.min(10, Math.max(0, round1(n)));
}
function syncScore(ed, v, setText) {
  const input = $('.score-input', ed);
  const range = $('.score-range', ed);
  if (setText) input.value = v == null ? '' : score1(v);
  if (v == null) range.classList.add('unset');
  else { range.value = String(v); range.classList.remove('unset'); }
}
function editorInput(ed, t) {
  const key = ed.dataset.key;
  if (!drafts.has(key)) return;
  if (t.name === 'score') {
    const v = parseScore(t.value);
    if (v === undefined) return;
    touchDraft(key, { score: v });
    syncScore(ed, v, false);
  } else if (t.name === 'score_range') {
    const v = round1(Number(t.value));
    touchDraft(key, { score: v });
    syncScore(ed, v, true);
  } else if (t.name === 'favorite_track') {
    touchDraft(key, { favorite_track: t.value });
  } else if (t.name === 'body') {
    touchDraft(key, { body: t.value });
    grow(t);
  }
}

async function saveReview(el) {
  const ed = el.closest('.editor');
  const weekId = Number(ed.dataset.week);
  const w = findWeek(weekId);
  if (!w) return toast('That week is over.', 'error');
  const key = `w:${weekId}`;
  const d = getDraft(w);
  const wasIn = !!w.my_review?.submitted_at;
  const late = !!w.revealed_at;
  const submit = el.dataset.submit === '1' || wasIn;
  if (submit && d.score == null) {
    toast('Add a score first.', 'error');
    $('.score-input', ed)?.focus();
    return;
  }
  if (submit && !wasIn && !late) {
    const others = w.progress.filter((p) => p.user_id !== me().user_id);
    if (others.length && others.every((p) => p.submitted)) {
      const ok = await confirmDialog({
        title: 'You’re the last one in',
        body: 'Putting your review on the record reveals everyone’s reviews right away. After that, reviews can’t be changed.',
        ok: 'Reveal them all',
      });
      if (!ok) return;
    }
  }
  el.disabled = true;
  let next;
  try {
    next = await app.backend.rpc('save_review', {
      p_week: weekId, p_score: d.score, p_favorite_track: d.favorite_track || '',
      p_would_relisten: d.would_relisten, p_body: d.body || '', p_submit: submit,
    });
  } catch (e) {
    el.disabled = false;
    return toast(e.message, 'error');
  }
  clearDraft(key);
  const fromRecords = app.sheet?.kind === 'record' && app.detail;
  const after = [next.current, next.previous].find((x) => x?.id === weekId);
  if (late && !fromRecords) closeSheet();
  setState(next);
  if (fromRecords) {
    app.logging = null;
    loadRecords();
    await openRecord(app.detail.id);
    return toast('Added to the record, marked late. The scores are unlocked.');
  }
  if (late) toast('Added to the record, marked late.');
  else if (after?.revealed_at) {
    toast('Everyone’s in. The reviews are out!');
    $(`#reveal-${weekId}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } else if (wasIn) toast('Changes saved.');
  else if (submit) toast('It’s on the record. Nobody sees it until the reveal.');
  else toast('Draft saved. Only you can see it.');
}

function openLateReview(weekId) {
  const w = findWeek(weekId);
  if (!w?.album) return;
  sheet('late', () => html`${sheetTop(`Week ${w.id}: ${w.album.title}`)}${reviewEditor(w, { late: true })}`, { label: 'Late review' });
  for (const t of $$('textarea', sheetBody())) grow(t);
}

// ---------------------------------------------------------------------------
// Records: every album the club has listened to, club picks and everyone's own listens
// ---------------------------------------------------------------------------

const REC_FILTERS = [['all', 'All'], ['club', 'Club picks'], ['mine', 'Mine'], ['notyet', 'Not heard yet'], ['saved', 'Saved']];
const notYet = (r) => !r.unlocked && !r.sealed && r.listeners.length > 0;
const decadeOf = (year) => (year ? `${Math.floor(year / 10) * 10}s` : '');
const fold = (x) => String(x || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const sameAlbum = (x, a) => (!!a.apple_id && x.apple_id === a.apple_id)
  || (fold(x.title) === fold(cleanTitle(a.title)) && fold(x.artist) === fold(a.artist));
const findInPool = (a) => app.state.pool.find((x) => sameAlbum(x, a));
const findInRecords = (a) => (app.records || []).find((x) => sameAlbum(x, a));

function joinNames(names) {
  if (names.length <= 1) return names.join('');
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  if (names.length === 3) return `${names[0]}, ${names[1]} and ${names[2]}`;
  return `${names[0]}, ${names[1]} and ${names.length - 2} others`;
}
const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1);

async function loadRecords() {
  try {
    app.records = await app.backend.rpc('get_records');
  } catch (e) {
    if (!app.records) app.records = [];
    toast(e.message, 'error');
  }
  if (app.tab === 'records' && app.state?.joined && !isTyping()) render();
}

function recPasses(r, filter) {
  if (filter === 'club') return r.status === 'club';
  if (filter === 'mine') return r.unlocked;
  if (filter === 'notyet') return notYet(r);
  if (filter === 'saved') return r.saved;
  return true;
}

function sortRecords(list, sort) {
  const by = (k) => (a, b) => (b[k] == null) - (a[k] == null) || Number(b[k]) - Number(a[k]);
  if (sort === 'group') return [...list].sort(by('average'));
  if (sort === 'mine') return [...list].sort(by('mine'));
  return list; // already newest first
}

function viewRecords() {
  const all = app.records;
  const head = html`
    <section class="page-head rec-head">
      <h1>Records</h1>
      <button type="button" class="btn primary sm" data-act="log">${I.plus}Log a listen</button>
    </section>`;
  if (!all) return html`${head}<p class="empty">Loading the records…</p>`;
  const f = app.rec;
  const list = sortRecords(all.filter((r) => recPasses(r, f.filter)
    && (!f.genre || r.genre === f.genre) && (!f.decade || decadeOf(r.year) === f.decade)
    && (!f.country || r.country === f.country)), f.sort);
  return html`
    ${head}
    <div class="chip-row rec-chips" role="group" aria-label="Show">
      ${REC_FILTERS.map(([k, label]) => {
        const n = k === 'notyet' ? all.filter(notYet).length : k === 'saved' ? all.filter((r) => r.saved).length : 0;
        return html`<button type="button" class="chip-btn" data-act="rec-filter" data-v="${k}" aria-pressed="${String(f.filter === k)}">${label}${n ? html`<span class="chip-n">${n}</span>` : ''}</button>`;
      })}
    </div>
    ${all.length ? recFilterBar(all) : ''}
    ${recStrip(list, f.filter)}
    ${list.length ? html`<ul class="pool-list">${list.map(recordRow)}</ul>` : html`<p class="empty">${recEmpty(all)}</p>`}`;
}

// --- Scores at a glance, and the stats page ---

const mean = (xs) => (xs.length ? xs.reduce((t, x) => t + x, 0) / xs.length : null);
const bins = (xs) => { const b = Array(11).fill(0); for (const x of xs) b[Math.min(Math.floor(Number(x)), 10)] += 1; return b; };

// A 0–10 chart: one bar per whole score, your share of each bar in the accent color.
function histBars(mine, total, cls) {
  const max = Math.max(...total, 1);
  const label = `Scores from 0 to 10: ${total.join(', ')}${mine.some(Boolean) ? `; yours: ${mine.join(', ')}` : ''}`;
  return html`<span class="hist ${cls}" role="img" aria-label="${label}">${total.map((t, i) => html`
    <span class="hb${t ? '' : ' none'}" style="height:${Math.max(cls === 'mini' ? 8 : 3, Math.round((t / max) * 100))}%">${t
      ? html`<span class="hb-you" style="height:${Math.round((mine[i] / t) * 100)}%"></span>` : ''}</span>`)}</span>`;
}

// The slim strip at the top of Records: the average and spread of the scores you may see in this view.
// Your own scores always count; anyone else's once you've scored the album yourself.
function recStrip(list, filter) {
  if (filter === 'notyet' || filter === 'saved') {
    return list.length ? html`<p class="rec-strip-note">Scores show once you’ve heard these.</p>` : '';
  }
  const mine = list.filter((r) => r.unlocked && r.mine != null).map((r) => Number(r.mine));
  const others = filter === 'mine' ? [] : list.flatMap((r) => (r.scores || []).map(Number));
  const every = [...mine, ...others];
  if (!every.length) return '';
  const showYou = filter !== 'mine' && mine.length > 0 && others.length > 0;
  return html`
    <button type="button" class="rec-strip" data-act="stats" data-scope="${filter === 'club' ? 'club' : 'all'}" aria-label="Open stats">
      <span class="rs-text">
        <span class="rs-top"><b>${score1(mean(every))}</b><small>${filter === 'mine' ? 'your average' : 'average'}</small></span>
        <small>${filter === 'mine' ? plural(mine.length, 'score') : plural(every.length, 'score')}${showYou
          ? html` · <span class="you">you ${score1(mean(mine))}</span>` : ''}</small>
      </span>
      <span class="rs-chart"><small>0</small>${histBars(bins(mine), bins(every), 'mini')}<small>10</small></span>
      ${I.chevron}
    </button>`;
}

async function openStats(scope = 'all') {
  app.statsScope = scope;
  sheet('stats', statsSheet, { label: 'Stats' });
  await loadStats();
}
async function loadStats() {
  const scope = app.statsScope;
  try {
    const st = await app.backend.rpc('get_stats', { p_scope: scope });
    if (app.statsScope === scope) app.stats = st;
  } catch (e) {
    return toast(e.message, 'error');
  }
  if (app.sheet?.kind === 'stats' && sheetIsOpen()) setHTML(sheetBody(), statsSheet());
}

const hoursMinutes = (min) => duration(Number(min) * 60000) || '0 min';
const signed = (x) => `${x > 0 ? '+' : x < 0 ? '−' : ''}${Math.abs(x).toFixed(1)}`;
const OTHER_LANGUAGES = ['Instrumental', 'Multiple languages'];

function statsSheet() {
  const scope = app.statsScope || 'all';
  const st = app.stats?.scope === scope ? app.stats : null;
  return html`
    <div class="stats">
      ${sheetTop('Stats')}
      <div class="chip-row" role="group" aria-label="Which listening">
        ${[['all', 'All listening'], ['club', 'Club picks']].map(([k, label]) => html`
          <button type="button" class="chip-btn" data-act="stats-scope" data-v="${k}" aria-pressed="${String(scope === k)}">${label}</button>`)}
      </div>
      ${st ? html`${statsScores(st)}${statsMe(st)}${statsFavorites(st)}${statsVariety(st)}${statsMembers(st)}${statsClub(st)}`
        : html`<p class="empty">Adding it all up…</p>`}
    </div>`;
}

function statsScores(st) {
  const sc = st.scores;
  if (!sc.n) {
    return html`<div class="stats-card"><p class="fine">No scores yet. ${st.scope === 'club'
      ? 'Review this week’s album, and the club’s scores land here after the reveal.'
      : 'Log a listen or review this week’s album, and your scores land here.'}</p></div>`;
  }
  const others = sc.n > sc.my_n;
  return html`
    <div class="stats-card">
      <div class="sc-head">
        <b>${score1(sc.avg)}</b><span>average · ${plural(sc.n, 'score')}</span>
        ${others && sc.my_n ? html`<span class="sc-you">you <b>${score1(sc.my_avg)}</b></span>` : ''}
      </div>
      ${histBars(sc.my_hist, sc.hist, 'big')}
      <div class="hist-labels" aria-hidden="true">${Array.from({ length: 11 }, (_, i) => html`<span>${i}</span>`)}</div>
      ${others ? html`<div class="hist-legend"><span><i class="k-you"></i>You</span><span><i class="k-rest"></i>Everyone else</span></div>` : ''}
      <p class="fine">Everyone else’s scores count once you’ve scored the album yourself.</p>
    </div>`;
}

function statsMe(st) {
  const m = st.me;
  const sc = st.scores;
  const diff = sc.my_n && sc.n > sc.my_n ? Number(sc.my_avg) - Number(sc.avg) : null;
  const tile = (label, value, sub) => html`<div class="tile"><small>${label}</small><b>${value}</b><span>${sub}</span></div>`;
  const rec = st.record;
  return html`
    <h3 class="stats-h">Your numbers</h3>
    <div class="tiles two">
      ${tile('Albums', m.albums, st.scope === 'club' ? 'club picks' : `${m.club} club · ${m.own} your own`)}
      ${tile('Time listened', hoursMinutes(m.minutes), `${plural(Number(m.tracks), 'track')}${m.no_length ? ` · ${m.no_length} without a length` : ''}`)}
      ${tile('Your average', score1(sc.my_avg), diff == null ? plural(sc.my_n, 'score')
        : Math.abs(diff) < 0.05 ? 'same as the club' : `${Math.abs(diff).toFixed(1)} ${diff < 0 ? 'under' : 'over'} the club`)}
      ${tile('Would listen again', m.relisten_answered ? `${Math.round((m.relisten_yes / m.relisten_answered) * 100)}%` : '–',
        m.relisten_answered ? `${m.relisten_yes} of ${m.relisten_answered}` : 'not answered yet')}
    </div>
    ${rec.weeks ? html`<p class="fine stats-line">Club weeks: you reviewed <b>${rec.reviewed} of ${rec.weeks}</b>${rec.late
      ? `, ${rec.late} of them late` : ''}.</p>` : ''}`;
}

function statsFavorites(st) {
  if (!st.top.length) return '';
  const row = (a) => html`<li><button type="button" class="stat-row" data-act="record" data-id="${a.id}">
    <b class="sr-score">${score1(a.score)}</b><span><span>${a.title}</span><small>${a.artist}</small></span></button></li>`;
  return html`
    <h3 class="stats-h">Your favorites</h3>
    <ul class="stat-list">${st.top.map(row)}</ul>
    ${st.bottom.length ? html`<h3 class="stats-h sub">Least favorites</h3><ul class="stat-list">${st.bottom.map(row)}</ul>` : ''}`;
}

function statsVariety(st) {
  const v = st.variety.mine;
  if (!v.albums) return '';
  const langs = v.languages.filter((x) => !OTHER_LANGUAGES.includes(x.name));
  const list = (items) => items.map((x) => `${x.name} ${x.n}`).join(' · ');
  const club = st.variety.club;
  const clubLangs = club.languages.filter((x) => !OTHER_LANGUAGES.includes(x.name)).length;
  const maxGenre = Math.max(...v.genres.map((g) => g.n), 1);
  return html`
    <h3 class="stats-h">Variety</h3>
    <div class="tiles three">
      <div class="tile"><b>${langs.length}</b><span>${langs.length === 1 ? 'language' : 'languages'}</span></div>
      <div class="tile"><b>${v.countries.length}</b><span>${v.countries.length === 1 ? 'country' : 'countries'}</span></div>
      <div class="tile"><b>${v.decades.length}</b><span>${v.decades.length === 1 ? 'decade' : 'decades'}</span></div>
    </div>
    ${v.genres.length ? html`<ul class="genre-bars">${v.genres.slice(0, 6).map((g) => html`
      <li><span>${g.name}</span><span class="gb"><span style="width:${Math.round((g.n / maxGenre) * 100)}%"></span></span><small>${g.n}</small></li>`)}</ul>` : ''}
    ${v.styles.length ? html`<p class="fine stats-line"><b>Finer genres:</b> ${list(v.styles.slice(0, 8))}</p>` : ''}
    ${v.languages.length ? html`<p class="fine stats-line"><b>Languages:</b> ${list(v.languages)}</p>` : ''}
    ${v.countries.length ? html`<p class="fine stats-line"><b>Countries:</b> ${list(v.countries)}</p>` : ''}
    ${v.decades.length ? html`<p class="fine stats-line"><b>Decades:</b> ${list(v.decades)}</p>` : ''}
    ${club.albums > v.albums ? html`<p class="fine stats-line">The whole club: ${plural(club.albums, 'album')}, ${plural(clubLangs, 'language')},
      ${club.countries.length} ${club.countries.length === 1 ? 'country' : 'countries'}.</p>` : ''}`;
}

function statsMembers(st) {
  if (!st.members.length) return '';
  return html`
    <h3 class="stats-h">You and the others</h3>
    <ul class="stat-members">${st.members.map((m) => html`
      <li>
        <span class="avatar sm" aria-hidden="true">${initials(m.name)}</span>
        <div>
          <p class="sm-name"><b>${m.name}</b>${m.match != null ? html`<span class="match">${m.match}% match</span>` : ''}</p>
          <p class="fine">${[plural(m.albums, 'album'), m.minutes ? hoursMinutes(m.minutes) : '', m.languages ? plural(m.languages, 'language') : ''].filter(Boolean).join(' · ')}</p>
          <p class="fine">${m.shared
            ? html`${plural(m.shared, 'album')} in common · ${m.name} ${score1(m.their_avg)}, you ${score1(m.my_avg)}${m.shared < 3 ? ' · the match shows at 3' : ''}`
            : 'No albums in common yet.'}</p>
          ${m.far && m.shared >= 2 && Number(m.far.theirs) !== Number(m.far.mine) ? html`<p class="fine">Furthest apart on
            <button type="button" class="link" data-act="record" data-id="${m.far.id}">${m.far.title}</button>:
            ${score1(m.far.theirs)} against your ${score1(m.far.mine)}.</p>` : ''}
        </div>
      </li>`)}
    </ul>`;
}

function statsClub(st) {
  const c = st.club;
  const hidden = st.record.weeks - c.weeks;
  if (!c.weeks) {
    return html`<h3 class="stats-h">The club</h3><p class="fine">${st.record.weeks
      ? 'Fills in once you’ve reviewed a club week: the others’ scores stay hidden until you have.'
      : 'Fills in after the first reveal.'}</p>`;
  }
  const meId = me().user_id;
  const pick = (w) => html`<li><button type="button" class="stat-row" data-act="record" data-id="${w.id}">
    <b class="sr-score">${score1(w.avg)}</b><span><span>${w.title}</span><small>${w.artist} · week ${w.week}</small></span></button></li>`;
  const critics = c.critics;
  const harsh = critics.length > 1 && Number(critics[0].diff) < 0 ? critics[0] : null;
  const kind = critics.length > 1 && Number(critics[critics.length - 1].diff) > 0 ? critics[critics.length - 1] : null;
  const who = (x) => (x.user_id === meId ? 'You' : x.name);
  const mine = critics.find((x) => x.user_id === meId);
  const best = c.suggesters.length > 1 ? c.suggesters[0] : null;
  return html`
    <h3 class="stats-h">The club</h3>
    <h3 class="stats-h sub">Best picks</h3>
    <ul class="stat-list">${c.best.map(pick)}</ul>
    ${c.worst.length ? html`<h3 class="stats-h sub">Least loved</h3><ul class="stat-list">${c.worst.map(pick)}</ul>` : ''}
    <ul class="stat-facts">
      ${c.divisive && Number(c.divisive.hi) > Number(c.divisive.lo) ? html`<li><small>Most divisive</small>
        <span><button type="button" class="link" data-act="record" data-id="${c.divisive.id}">${c.divisive.title}</button>,
          from ${score1(c.divisive.lo)} to ${score1(c.divisive.hi)}</span></li>` : ''}
      ${harsh ? html`<li><small>Harshest critic</small><span>${who(harsh)}, ${Math.abs(harsh.diff).toFixed(1)} under the group</span></li>` : ''}
      ${kind ? html`<li><small>Most generous</small><span>${who(kind)}, ${Math.abs(kind.diff).toFixed(1)} over the group</span></li>` : ''}
      ${mine && mine !== harsh && mine !== kind ? html`<li><small>You</small><span>${signed(Number(mine.diff))} against the group</span></li>` : ''}
      ${best ? html`<li><small>Best suggester</small><span>${who(best)}, ${score1(best.avg)} average over ${plural(best.weeks, 'week')}</span></li>` : ''}
    </ul>
    ${hidden > 0 ? html`<p class="fine stats-line">Counts the ${plural(c.weeks, 'week')} you’ve reviewed. Add a late review to any
      other week and it joins in.</p>` : ''}`;
}

function recFilterBar(all) {
  const f = app.rec;
  const values = (key) => [...new Set(all.map((r) => (key === 'decade' ? decadeOf(r.year) : r[key])).filter(Boolean))].sort();
  const active = [f.genre, f.decade, f.country].filter(Boolean).length + (f.sort !== 'recent' ? 1 : 0);
  const select = (name, label, options) => html`
    <label class="field compact"><span>${label}</span>
      <select name="${name}" data-rec="${name}">${options.map(([v, l]) => html`<option value="${v}" ${v === f[name] ? 'selected' : ''}>${l}</option>`)}</select></label>`;
  return html`
    <details class="rec-more" ${app.recMoreOpen ? 'open' : ''}>
      <summary>Sort and filter${active ? ` · ${active}` : ''}${I.chevron}</summary>
      <div class="rec-selects">
        ${select('sort', 'Sort by', [['recent', 'Most recent'], ['group', 'Group score'], ['mine', 'Your score']])}
        ${select('genre', 'Genre', [['', 'Any genre'], ...values('genre').map((v) => [v, v])])}
        ${select('decade', 'Decade', [['', 'Any decade'], ...values('decade').map((v) => [v, v])])}
        ${select('country', 'Country', [['', 'Anywhere'], ...values('country').map((v) => [v, v])])}
      </div>
      ${active ? html`<button type="button" class="link" data-act="rec-clear">Clear sorting and filters</button>` : ''}
    </details>`;
}

function recEmpty(all) {
  const f = app.rec;
  if (!all.length) return 'Nothing here yet. Log an album you’ve listened to, and the club’s picks land here after each reveal.';
  if (f.genre || f.decade || f.country) return 'Nothing matches those filters.';
  return {
    club: 'The club’s picks show up here after each reveal.',
    mine: 'Albums you’ve reviewed or logged show up here.',
    notyet: 'You’re all caught up: you’ve heard everything the others have logged.',
    saved: 'Nothing saved yet. Open an album and tap Save for later, or save one while logging.',
  }[f.filter] || 'Nothing here yet.';
}

function recordRow(r) {
  const meId = me().user_id;
  const others = r.listeners.filter((l) => l.user_id !== meId).map((l) => l.name);
  const names = r.listeners.map((l) => (l.user_id === meId ? 'you' : l.name));
  let sub;
  if (r.status === 'club') {
    sub = html`<span class="badge mine">Club · week ${r.week}</span>`;
  } else if (r.status === 'pool') {
    sub = r.unlocked ? 'In the pool · only you see your review' : `In the pool · ${joinNames(others)} heard it`;
  } else if (!r.listeners.length) {
    sub = 'Saved for later';
  } else {
    sub = cap(joinNames(names));
  }
  let right = '';
  if (r.status === 'pool' && r.unlocked) right = html`<span class="rec-score"><b>${score1(r.mine)}</b><small>only you</small></span>`;
  else if (r.sealed) right = html`<span class="rec-score locked">${I.lock}<small>sealed</small></span>`;
  else if (!r.unlocked && r.listeners.length) right = html`<span class="rec-score locked">${I.lock}<small>listen to see</small></span>`;
  else if (r.unlocked && r.status === 'club') right = html`<span class="rec-score"><b>${score1(r.average)}</b><small>group · you ${score1(r.mine)}</small></span>`;
  else if (r.unlocked) {
    right = html`<span class="rec-score"><b>${score1(r.mine)}</b><small>${r.listeners.length > 1 ? `yours · avg ${score1(r.average)}` : 'yours'}</small></span>`;
  }
  return html`<li>
    <button type="button" class="pool-row rec-row" data-act="record" data-id="${r.id}">
      ${coverImg(r, 'thumb', thumbUrl(r.cover_url))}
      <span class="pr-text"><b>${r.title}</b><span>${r.artist}</span><span class="pr-meta">${sub}</span></span>
      ${right}
    </button></li>`;
}

// --- One album's page ---

async function openRecord(id) {
  if (!(sheetIsOpen() && app.sheet?.kind === 'record')) {
    sheet('record', () => html`${sheetTop('')}<p class="empty">Loading…</p>`, { label: 'Album' });
  }
  let d;
  try {
    d = await app.backend.rpc('get_album_detail', { p_album: id });
  } catch (e) {
    closeSheet();
    return toast(e.message, 'error');
  }
  app.detail = d;
  if (app.logging && app.logging.albumId !== d.id && app.logging.key !== `w:${d.week?.id}`) app.logging = null;
  sheet('record', () => recordSheet(app.detail), { label: d.title });
  for (const t of $$('textarea', sheetBody())) grow(t);
}
function refreshRecordSheet() {
  if (app.sheet?.kind !== 'record' || !sheetIsOpen() || !app.detail) return;
  setHTML(sheetBody(), recordSheet(app.detail));
  for (const t of $$('textarea', sheetBody())) grow(t);
}

function recordSheet(d) {
  const club = d.status === 'club';
  return html`
    <div class="album-sheet record-sheet">
      ${sheetTop('')}
      <div class="as-head">
        ${coverImg(d, 'as-cover', d.cover_url, false)}
        <div><h2 class="album-title sm">${d.title}</h2><p class="album-artist">${d.artist}</p>${albumMeta(d)}
          ${me().is_admin || (d.added_by_me && !club)
            ? html`<button type="button" class="link as-edit" data-act="edit-record">Edit details</button>` : ''}</div>
      </div>
      <div class="badge-row">
        ${club ? html`<span class="badge mine">Club pick · week ${d.week.id}</span>` : ''}
        ${club && d.week.suggester ? html`<span class="badge plain">Suggested by ${d.week.suggester.user_id === me().user_id ? 'you' : d.week.suggester.name}</span>` : ''}
        ${d.status === 'pool' ? html`<span class="badge">In the pool</span>` : ''}
      </div>
      <a class="btn spotify block" href="${spotifyLink(d)}" target="_blank" rel="noopener">${I.play}${d.spotify_url ? 'Open on Spotify' : 'Find it on Spotify'}</a>
      ${club ? clubPart(d) : listenPart(d)}
      ${othersPart(d)}
    </div>`;
}

function myEntry(m) {
  return html`
    <div class="my-entry">
      <span class="my-score">${score1(m.score)}</span>
      <div>
        ${m.favorite_track ? html`<p class="review-fav">${I.note}<span>${m.favorite_track}</span></p>` : ''}
        ${m.body ? html`<p class="review-body">${m.body}</p>` : ''}
        ${m.would_relisten != null ? html`<p class="review-again">${m.would_relisten ? 'Would listen again' : 'Wouldn’t listen again'}</p>` : ''}
      </div>
    </div>`;
}

function weekFromDetail(d) {
  const w = {
    id: d.week.id, starts_at: d.week.starts_at, ends_at: d.week.ends_at, revealed_at: d.week.revealed_at,
    album: { title: d.title, tracks: d.tracks || [] }, my_review: d.week.my_review, progress: [],
  };
  app.weekCache.set(w.id, w);
  return w;
}

function clubPart(d) {
  const w = d.week;
  if (!w.revealed_at) {
    return html`<div class="as-section"><p class="fine">This is the club’s album this week. Review it on This week.</p>
      <button type="button" class="btn ghost" data-act="tab" data-tab="week">Go to This week</button></div>`;
  }
  if (w.my_review?.submitted_at) {
    return html`<div class="as-section"><h3>Your review${w.my_review.is_late ? ' (late)' : ''}</h3>${myEntry(w.my_review)}
      ${threadBlock(w.my_review.thread, '')}
      ${w.average != null ? html`<p class="fine">Group score <b>${score1(w.average)}</b>.</p>` : ''}</div>`;
  }
  if (app.logging?.key === `w:${w.id}`) return reviewEditor(weekFromDetail(d), { late: true });
  return html`<div class="as-section"><h3>You haven’t reviewed this one</h3>
    <p class="fine">Add a late review to see everyone’s scores. It’s marked late.</p>
    <button type="button" class="btn primary" data-act="rec-late">Add your review</button></div>`;
}

function listenPart(d) {
  if (app.logging && app.logging.albumId === d.id) return listenEditor(app.logging);
  if (d.my_listen) {
    return html`<div class="as-section"><h3>Your listen <span class="when">${fmt.date(d.my_listen.listened_on)}</span></h3>${myEntry(d.my_listen)}
      ${d.status === 'pool' ? html`<p class="locked-note">${I.lock}<span>Only you see this until the club plays it.</span></p>` : ''}
      ${threadBlock(d.my_listen.thread, '')}
      <div class="row-actions">
        <button type="button" class="btn ghost" data-act="rec-edit">Edit</button>
        <button type="button" class="btn danger-ghost" data-act="rec-delete">Delete</button>
      </div></div>`;
  }
  return html`<div class="as-section">
    <button type="button" class="btn primary block" data-act="rec-log">I’ve listened: log it</button>
    <p class="fine center">${(d.entries || []).length ? 'Give your score first. Theirs show up after.' : 'Everyone can read your review; your score shows once they’ve logged theirs.'}</p>
    ${d.status !== 'pool' ? html`<button type="button" class="toggle" data-act="rec-save" aria-pressed="${String(!!d.saved)}">${d.saved ? html`${I.check}Saved for later` : 'Save for later'}</button>` : ''}
  </div>`;
}

function othersPart(d) {
  if (d.sealed) {
    const names = d.heard_by || [];
    if (!names.length) return '';
    return html`<div class="as-section"><p class="locked-note">${I.lock}<span>${joinNames(names)} ${names.length === 1 ? 'has' : 'have'} heard it.
      ${d.status === 'club' ? 'Their reviews come out with this week’s reveal.' : 'Their reviews stay sealed until the club plays it.'}</span></p></div>`;
  }
  const entries = d.entries || [];
  if (!entries.length) {
    return d.status === 'club' ? '' : html`<div class="as-section"><p class="fine">Nobody else has logged this one yet.</p></div>`;
  }
  return html`<div class="as-section">
    <h3>${d.status === 'club' ? 'The club’s reviews' : 'Everyone else'}</h3>
    ${d.unlocked ? '' : html`<p class="locked-note">${I.lock}<span>Scores show once you’ve given yours.</span></p>`}
    <div class="reviews">${entries.map((e) => reviewItem(e, {
      tag: e.heard_before ? 'Heard before' : '',
      when: e.kind === 'listen' ? e.listened_on : '',
    }))}</div>
  </div>`;
}

// --- Logging a listen: search, then the pool check, then the form ---

function openLog() {
  Object.assign(sug, { q: '', results: [], picked: null, mode: 'log' });
  app.logging = null;
  sheet('log', logSearch, { label: 'Log a listen' });
  setTimeout(() => $('.suggest input[name=q]')?.focus(), 260);
}

function logSearch() {
  return html`
    <div class="suggest">
      ${sheetTop('Log a listen')}
      <p class="fine">What did you listen to? Everyone can read your review; your score shows once they’ve logged theirs.</p>
      <label class="searchbox">${I.search}<input type="search" name="q" value="${sug.q}" placeholder="Artist and album, e.g. remi wolf mud"
        autocomplete="off" autocapitalize="none" spellcheck="false" enterkeyhint="search" aria-label="Search Apple’s music catalog"></label>
      <div class="results" aria-live="polite">${resultsList()}</div>
    </div>`;
}

async function pickForLog(a) {
  const known = findInRecords(a);
  if (known && (known.status === 'club' || known.unlocked)) return openRecord(known.id);
  const pool = findInPool(a);
  if (pool) return poolCheck(pool);
  if (known) {
    await openRecord(known.id);
    return startListen(app.detail);
  }
  const box = $('.suggest .results');
  if (box) setHTML(box, html`<p class="fine">Getting the tracklist…</p>`);
  const t = await albumTracks(a.apple_id).catch(() => ({ tracks: [], track_count: null, duration_ms: null }));
  const payload = {
    title: cleanTitle(a.title) || a.title, artist: a.artist, year: a.year, genre: a.genre, cover_url: a.cover_url,
    apple_id: a.apple_id, track_count: t.track_count || a.track_count, duration_ms: t.duration_ms, tracks: t.tracks || [],
  };
  app.logging = {
    key: 'l:new', isNew: true, payload, album: payload, existing: null, inPool: false, withdraw: false,
    spotify: app.state.spotify ? findOnSpotify(rpc, payload).catch(() => null) : null,
    facts: albumFacts(payload).then((f) => { addFacts(payload, f); return f; }).catch(() => null),
  };
  sheet('log', newListenSheet, { label: 'Log a listen' });
}

// What MusicBrainz found for an album about to be logged, shown on the open sheet.
function addFacts(payload, f) {
  if (!f) return;
  payload.facts_checked = true;
  if (!f.found) return;
  payload.country ||= f.country;
  payload.language ||= f.language;
  if (!payload.styles?.length) payload.styles = f.styles;
  const meta = app.sheet?.kind === 'log' && app.logging?.payload === payload && $('.album-sheet .as-meta');
  if (meta) setHTML(meta, albumMeta(payload));
}

// Details that arrive after the album was saved go in quietly, filling blanks only.
const WAITING = Symbol('still waiting');
const later = (ms) => new Promise((r) => setTimeout(() => r(WAITING), ms));
function fillLater(facts, albumId) {
  facts.then((f) => (f && albumId ? rpc('fill_album_facts', { p_album: albumId, p: f }) : null)).catch(() => {});
}

function newListenSheet() {
  const lg = app.logging;
  if (!lg) return '';
  return html`
    <div class="album-sheet">
      ${sheetTop('')}
      <div class="as-head">
        ${coverImg(lg.album, 'as-cover', lg.album.cover_url, false)}
        <div><h2 class="album-title sm">${lg.album.title}</h2><p class="album-artist">${lg.album.artist}</p><div class="as-meta">${albumMeta(lg.album)}</div></div>
      </div>
      ${listenEditor(lg)}
    </div>`;
}

function startListen(d, { withdraw = false } = {}) {
  app.logging = {
    key: `l:${d.id}`, albumId: d.id, album: d, existing: d.my_listen, inPool: d.status === 'pool', withdraw, isNew: false,
  };
  refreshRecordSheet();
}

// Guardrail 1: an album waiting in the pool. Bring the club along, take it out if it's yours, or log it anyway.
async function poolCheck(pool) {
  const s = app.state;
  const myLock = s.pool.find((x) => x.locked_by_me);
  const free = s.upcoming.filter((w) => !w.locked && !w.paused);
  const choices = [];
  if (!pool.locked_by_me && free.length) {
    choices.push({ value: 'lock', kind: 'primary', label: myLock ? `Move my lock to it (week ${free[0].week})` : `Lock it in for week ${free[0].week}` });
  }
  if (pool.mine) choices.push({ value: 'withdraw', label: 'Take it out of the pool and log it' });
  choices.push({ value: 'anyway', label: 'Log it anyway' });
  const choice = await choiceDialog({
    title: 'It’s waiting in the club’s pool',
    body: html`If you listen now, you’ll hear it before the club does, so you could bring the club along instead.
      ${pool.locked_by_me ? html`<br><br>It’s already your lock for week ${pool.locked_week}.` : ''}
      <br><br>If you log it anyway, you’re marked as having heard it, and only you see your review until the club plays it.`,
    choices,
  });
  if (!choice) return;
  if (choice === 'lock') {
    try {
      if (myLock) await app.backend.rpc('cancel_lock');
      const next = await app.backend.rpc('lock_album', { p_album: pool.id, p_starts_on: free[0].starts_on });
      setState(next);
      closeSheet();
      toast(`Locked in for week ${free[0].week}. The club listens with you.`);
    } catch (e) {
      toast(e.message, 'error');
    }
    return;
  }
  await openRecord(pool.id);
  startListen(app.detail, { withdraw: choice === 'withdraw' });
}

async function saveListen(el) {
  const lg = app.logging;
  if (!lg) return;
  const d = drafts.get(lg.key);
  if (d?.score == null) {
    toast('Add a score first.', 'error');
    $('.listen-editor .score-input')?.focus();
    return;
  }
  el.disabled = true;
  let lateFacts = null;
  if (lg.isNew) {
    // Give the Spotify link and MusicBrainz's details a few seconds to arrive.
    const [m, f] = await Promise.all([lg.spotify, lg.facts].map((p) => (p ? Promise.race([p, later(3000)]) : null)));
    if (m && m !== WAITING && m.confident) lg.payload.spotify_id = m.id;
    if (f === WAITING) lateFacts = lg.facts;
  }
  let res;
  try {
    res = await app.backend.rpc('log_listen', {
      p_album: lg.albumId || null, p: lg.albumId ? null : lg.payload,
      p_score: d.score, p_favorite_track: d.favorite_track || '', p_would_relisten: d.would_relisten,
      p_body: d.body || '', p_withdraw: !!lg.withdraw,
    });
  } catch (e) {
    el.disabled = false;
    return toast(e.message, 'error');
  }
  clearDraft(lg.key);
  if (lateFacts) fillLater(lateFacts, res.album_id);
  app.records = res.records;
  app.logging = null;
  if (lg.inPool || lg.withdraw) load(); // the pool changed: a heard label, or an album taken out
  await openRecord(res.album_id);
  if (app.tab === 'records') render();
  toast(lg.existing ? 'Saved.' : lg.inPool && !lg.withdraw ? 'Logged. Only you see it until the club plays it.' : 'Logged.');
}

// ---------------------------------------------------------------------------
// Up next: the pool, locks and suggestions
// ---------------------------------------------------------------------------

function viewNext(s) {
  const myLock = s.pool.find((a) => a.locked_by_me);
  const pool = app.poolSort === 'mine' ? s.pool.filter((a) => a.mine)
    : app.poolSort === 'az' ? [...s.pool].sort((a, b) => a.artist.localeCompare(b.artist) || a.title.localeCompare(b.title))
      : s.pool;
  return html`
    <section class="page-head">
      <h1>Up next</h1>
      <p>Every ${weekly(s.next_week_starts)}, one album is drawn at random from the pool. Anyone can also lock one album in for a week of their choice.</p>
    </section>
    <button type="button" class="btn primary block" data-act="suggest">${I.plus}Suggest an album</button>
    <section class="card weeks">
      <div class="card-head"><h2>Coming up</h2></div>
      <ol class="week-list">
        ${s.upcoming.slice(0, 6).map((w) => html`
          <li class="${w.paused ? 'off' : ''}">
            <span class="wk">Week ${w.week}</span>
            <span class="wd">${fmt.day(w.starts_at)}</span>
            <span class="ws">${w.paused ? 'Week off'
              : w.locked ? html`${I.lock}${myLock?.locked_on === w.starts_on ? 'Your lock' : 'Locked in'}`
                : 'Random draw'}</span>
          </li>`)}
      </ol>
      <p class="fine">${myLock
        ? html`You locked <b>${myLock.title}</b> for week ${myLock.locked_week}. <button type="button" class="link" data-act="album" data-id="${myLock.id}">Change</button>`
        : 'You haven’t used your lock. Open any album below to lock it in for a week.'}</p>
    </section>
    <section class="pool">
      <div class="pool-head">
        <h2 class="section-title">The pool <span class="count">${s.pool.length}</span></h2>
        <div class="seg sm" role="group" aria-label="Sort the pool">
          ${[['new', 'Newest'], ['az', 'A–Z'], ['mine', 'Yours']].map(([k, l]) => html`
            <button type="button" data-act="pool-sort" data-v="${k}" aria-pressed="${String(app.poolSort === k)}">${l}</button>`)}
        </div>
      </div>
      ${pool.length
        ? html`<ul class="pool-list">${pool.map(poolRow)}</ul>`
        : html`<p class="empty">${app.poolSort === 'mine' && s.pool.length
          ? 'None of your suggestions are waiting in the pool.'
          : 'Nothing in the pool yet. Suggest the first album!'}</p>`}
    </section>`;
}

function poolRow(a) {
  const heard = a.heard_by || [];
  return html`<li>
    <button type="button" class="pool-row" data-act="album" data-id="${a.id}">
      ${coverImg(a, 'thumb', thumbUrl(a.cover_url))}
      <span class="pr-text">
        <b>${a.title}</b>
        <span>${a.artist}${a.year ? ` · ${a.year}` : ''}</span>
        <span class="pr-tags">
          ${a.mine ? html`<span class="badge mine">Yours</span>` : ''}
          ${a.locked_by_me ? html`<span class="badge mine">${I.lock}Week ${a.locked_week}</span>` : ''}
          ${heard.length ? html`<span class="badge">Heard by ${heard.length === 1 ? heard[0] : heard.length}</span>` : ''}
          ${a.genre ? html`<span class="badge plain">${a.genre}</span>` : ''}
        </span>
      </span>
      ${I.chevron}
    </button></li>`;
}

function openAlbum(id) {
  const find = () => app.state.pool.find((x) => x.id === id);
  if (!find()) return toast('That album isn’t in the pool any more.', 'error');
  sheet('album', () => {
    const a = find();
    return a ? albumSheet(a) : html`${sheetTop('')}<p class="empty">That album isn’t in the pool any more.</p>`;
  }, { live: true, label: 'Album' });
}

function albumSheet(a) {
  const s = app.state;
  const myLock = s.pool.find((x) => x.locked_by_me);
  const free = s.upcoming.filter((w) => !w.locked && !w.paused);
  const canEdit = a.mine || s.me.is_admin;
  const heard = a.heard_by || [];
  const lockedWeek = s.upcoming.find((w) => w.week === a.locked_week);
  return html`
    <div class="album-sheet">
      ${sheetTop('')}
      <div class="as-head">
        ${coverImg(a, 'as-cover', a.cover_url, false)}
        <div>
          <h2 class="album-title sm">${a.title}</h2>
          <p class="album-artist">${a.artist}</p>
          ${albumMeta(a)}
        </div>
      </div>
      ${a.pitch ? html`<blockquote class="pitch left">“${a.pitch}”</blockquote>` : ''}
      <p class="fine">${a.mine ? 'You suggested this. Nobody else knows until its reveal.' : 'Who suggested it stays secret until its reveal.'}</p>
      <a class="btn spotify block" href="${spotifyLink(a)}" target="_blank" rel="noopener">${I.play}${a.spotify_url ? 'Open on Spotify' : 'Find it on Spotify'}</a>

      <div class="as-section">
        <h3>Heard it before?</h3>
        <p class="fine">It stays in the draw either way. The label just tells everyone.</p>
        <button type="button" class="toggle" data-act="heard" data-id="${a.id}" aria-pressed="${String(!!a.heard_by_me)}">${a.heard_by_me ? I.check : ''}I’ve heard it</button>
        ${heard.length ? html`<p class="fine">Heard by ${heard.join(', ')}</p>` : ''}
      </div>

      <div class="as-section">
        <h3>Lock it in</h3>
        ${a.locked_by_me ? html`
          <p>Locked in for <b>week ${a.locked_week}</b>${lockedWeek ? `, which starts ${fmt.dayTime(lockedWeek.starts_at)}` : ''}.</p>
          <button type="button" class="btn ghost" data-act="cancel-lock">Cancel my lock</button>`
        : myLock ? html`
          <p class="fine">You’ve used your lock on <b>${myLock.title}</b> (week ${myLock.locked_week}). Cancel that one to lock this instead.</p>
          <button type="button" class="btn ghost" data-act="cancel-lock">Cancel my other lock</button>`
        : free.length ? html`
          <p class="fine">Guarantee this album for a week of your choice. You get one lock at a time. Others see that the week is taken, not which album.</p>
          <div class="lock-row">
            <select name="lock_week" aria-label="Week to lock">${free.map((w) => html`<option value="${w.starts_on}">Week ${w.week} · ${fmt.day(w.starts_at)}</option>`)}</select>
            <button type="button" class="btn primary" data-act="lock" data-id="${a.id}">${I.lock}Lock it in</button>
          </div>`
        : html`<p class="fine">Every upcoming week is already taken.</p>`}
      </div>

      ${canEdit ? html`
        <div class="as-section row-actions">
          <button type="button" class="btn ghost" data-act="edit-album" data-id="${a.id}">Edit details</button>
          ${s.me.is_admin ? html`<button type="button" class="btn danger-ghost" data-act="remove-album" data-id="${a.id}">Remove from the pool</button>` : ''}
        </div>` : ''}
    </div>`;
}

const GENRES = ['Afrobeat', 'Alternative', 'Ambient', 'Blues', 'Bossa Nova', 'Classical', 'Country', 'Dance', 'Dub',
  'Electronic', 'Experimental', 'Folk', 'Funk', 'Gospel', 'Hip-Hop/Rap', 'House', 'Indie Pop', 'Indie Rock', 'Jazz',
  'K-Pop', 'Latin', 'Metal', 'MPB', 'Pop', 'Post-Punk', 'Punk', 'R&B/Soul', 'Reggae', 'Reggaeton', 'Rock', 'Salsa',
  'Shoegaze', 'Singer/Songwriter', 'Soundtrack', 'Techno', 'World'];
const COUNTRIES = ['Argentina', 'Australia', 'Austria', 'Belgium', 'Benin', 'Brazil', 'Canada', 'Cape Verde', 'Chile',
  'China', 'Colombia', 'Congo (DRC)', 'Cuba', 'Czechia', 'Denmark', 'Dominican Republic', 'Egypt', 'Estonia', 'Ethiopia',
  'Finland', 'France', 'Germany', 'Ghana', 'Greece', 'Guinea', 'Haiti', 'Hungary', 'Iceland', 'India', 'Indonesia',
  'Iran', 'Ireland', 'Israel', 'Italy', 'Jamaica', 'Japan', 'Kenya', 'Lebanon', 'Mali', 'Mexico', 'Mongolia', 'Morocco',
  'Netherlands', 'New Zealand', 'Niger', 'Nigeria', 'Norway', 'Pakistan', 'Palestine', 'Peru', 'Philippines', 'Poland',
  'Portugal', 'Puerto Rico', 'Romania', 'Russia', 'Senegal', 'Serbia', 'South Africa', 'South Korea', 'Spain', 'Sweden',
  'Switzerland', 'Syria', 'Taiwan', 'Tanzania', 'Thailand', 'Trinidad and Tobago', 'Tunisia', 'Turkey', 'Ukraine',
  'United Kingdom', 'United States', 'Uruguay', 'Venezuela', 'Vietnam', 'Zimbabwe'];
const LANGUAGES = ['Arabic', 'Bambara', 'Bengali', 'Cantonese', 'Catalan', 'Danish', 'Dutch', 'English', 'Farsi',
  'Finnish', 'French', 'German', 'Greek', 'Haitian Creole', 'Hebrew', 'Hindi', 'Icelandic', 'Igbo', 'Indonesian',
  'Instrumental', 'Italian', 'Japanese', 'Korean', 'Mandarin', 'Multiple languages', 'Norwegian', 'Polish',
  'Portuguese', 'Punjabi', 'Romanian', 'Russian', 'Spanish', 'Swahili', 'Swedish', 'Tagalog', 'Tamil', 'Thai',
  'Turkish', 'Ukrainian', 'Urdu', 'Vietnamese', 'Wolof', 'Yoruba', 'Zulu'];

function datalists() {
  const pool = app.state.pool;
  const merge = (base, key) => [...new Set([...pool.map((a) => a[key]).filter(Boolean), ...base])].sort((a, b) => a.localeCompare(b));
  const options = (list) => list.map((v) => html`<option value="${v}"></option>`);
  return html`
    <datalist id="dl-genres">${options(merge(GENRES, 'genre'))}</datalist>
    <datalist id="dl-countries">${options(merge(COUNTRIES, 'country'))}</datalist>
    <datalist id="dl-languages">${options(merge(LANGUAGES, 'language'))}</datalist>`;
}

function detailFields(a, pitchLabel) {
  return html`
    <label class="field"><span>Genre</span><input name="genre" maxlength="60" list="dl-genres" autocomplete="off" value="${a.genre || ''}"></label>
    <label class="field"><span>Finer genres <small>up to 3, with commas</small></span>
      <input name="styles" maxlength="130" autocomplete="off" autocapitalize="none" value="${(a.styles || []).join(', ')}" placeholder="e.g. desert blues, tishoumaren">
      <small class="facts-status"></small></label>
    <div class="two">
      <label class="field"><span>Country</span><input name="country" maxlength="60" list="dl-countries" autocomplete="off" value="${a.country || ''}" placeholder="e.g. Mali"></label>
      <label class="field"><span>Language</span><input name="language" maxlength="60" list="dl-languages" autocomplete="off" value="${a.language || ''}" placeholder="e.g. French"></label>
    </div>
    ${pitchLabel ? html`<label class="field"><span>${pitchLabel} <small class="counter">${(a.pitch || '').length}/200</small></span>
      <input name="pitch" maxlength="200" autocomplete="off" value="${a.pitch || ''}" placeholder="Why this one? One line."></label>` : ''}`;
}

// "Desert Blues, tishoumaren" → ['desert blues', 'tishoumaren'].
function readStyles(value) {
  const list = [...new Set(String(value || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean))];
  if (list.length > 3) return { error: 'Up to three finer genres, please.' };
  if (list.some((x) => x.length > 40)) return { error: 'Keep each finer genre to 40 characters or fewer.' };
  return { styles: list };
}

const factsSay = (form, text, cls = '') => {
  const el = $('.facts-status', form);
  if (el) { el.textContent = text; el.className = `facts-status ${cls}`; }
};
// Fill in what MusicBrainz knows about a suggestion, leaving anything already typed alone.
function showFacts(form, f, appleId) {
  if (!form?.isConnected || sug.picked?.apple_id !== appleId) return;
  if (!f) return factsSay(form, 'Couldn’t reach MusicBrainz just now. Type them, or leave them for later.');
  const el = form.elements;
  let filled = 0;
  const put = (input, value) => { if (value && !input.value.trim()) { input.value = value; filled += 1; } };
  if (f.found) {
    put(el.country, f.country);
    put(el.language, f.language);
    put(el.styles, f.styles.join(', '));
  }
  factsSay(form, filled ? '✓ Country, language and finer genres from MusicBrainz. Change anything that’s off.'
    : f.found ? '' : 'MusicBrainz doesn’t know this one. Type them if you like.', filled ? 'ok' : '');
}

const SPOTIFY_HINT = 'In Spotify: Share → Copy link to album';
const spotifyField = (value = '') => html`
  <label class="field"><span>Spotify link <small>optional</small></span>
    <input name="spotify" inputmode="url" autocomplete="off" autocapitalize="none" spellcheck="false"
      value="${value}" placeholder="https://open.spotify.com/album/…">
    <small class="sp-status">${value ? '' : SPOTIFY_HINT}</small></label>`;

// --- Spotify links, found automatically once the club's Spotify app is connected (state.spotify) ---

const spForms = new WeakMap(); // form → { ticket, filled, guess, timer }
const spOf = (form) => { if (!spForms.has(form)) spForms.set(form, {}); return spForms.get(form); };
const rpc = (fn, args) => app.backend.rpc(fn, args);

function spSay(form, content, cls = '') {
  const status = $('.sp-status', form);
  if (!status) return;
  if (typeof content === 'string') status.textContent = content;
  else setHTML(status, content);
  status.className = `sp-status ${cls}`;
}

// Look the album up on Spotify and fill in its link, unless someone has typed a link of their own.
async function lookUpSpotify(form, album, { force = false } = {}) {
  if (!app.state?.spotify || !form?.isConnected || !album.title || !album.artist) return;
  const st = spOf(form);
  const input = form.elements.spotify;
  const ours = () => !!st.filled && input.value.trim() === st.filled;
  if (input.value.trim() && !ours() && !force) return;
  const ticket = (st.ticket = (st.ticket || 0) + 1);
  spSay(form, 'Looking for it on Spotify…');
  let match;
  try {
    match = await findOnSpotify(rpc, album);
  } catch (e) {
    if (ticket === st.ticket) spSay(form, `Couldn’t look it up on Spotify. ${e.message}`, 'bad');
    return;
  }
  if (ticket !== st.ticket || !form.isConnected) return;
  if (match?.confident) return useSpotify(form, match);
  if (ours()) { input.value = ''; st.filled = null; }
  st.guess = match || null;
  if (match) {
    spSay(form, html`Closest on Spotify: <b>${match.name}</b> · ${match.names}${match.release_date ? ` (${match.release_date.slice(0, 4)})` : ''}.
      <button type="button" class="link" data-act="sp-use">Use it</button>`);
  } else {
    spSay(form, 'Not found on Spotify. Paste a link if you have one.');
  }
}

function useSpotify(form, m) {
  const st = spOf(form);
  st.filled = spotifyAlbumUrl(m.id);
  st.guess = null;
  form.elements.spotify.value = st.filled;
  spSay(form, `✓ Found on Spotify: ${m.name} · ${m.names}`, 'ok');
  if (form.classList.contains('suggest-form') && sug.picked) {
    sug.spotify = { id: m.id, title: m.name, cover_url: m.image || '' };
    if (sug.picked.manual && m.image) {
      sug.picked.cover_url = m.image;
      setHTML($('.sf-cover', form), html`<img src="${m.image}" alt="">`);
    }
  }
}

// In the suggestion form, look again shortly after the title or artist changes.
function queueSpotifyLookup(form) {
  const st = spOf(form);
  clearTimeout(st.timer);
  st.timer = setTimeout(() => {
    const f = form.elements;
    lookUpSpotify(form, {
      title: f.title.value.trim(), artist: f.artist.value.trim(),
      year: Number(f.year.value) || null, track_count: sug.picked?.track_count || null,
    });
  }, 900);
}

function editForm(a, from = 'album') {
  return html`
    <form class="edit-form" data-id="${a.id}" data-from="${from}" novalidate>
      ${sheetTop('Edit details')}
      <p class="fine">${a.title} · ${a.artist}</p>
      ${detailFields(a, from === 'record' && a.status !== 'pool' ? '' : 'Pitch')}
      ${spotifyField(a.spotify_url || '')}
      <div class="sp-links">
        ${app.state.spotify ? html`<button type="button" class="link" data-act="sp-find" data-id="${a.id}">Look it up automatically</button>` : ''}
        <a class="link sp-find" href="${spotifySearch(a.title, a.artist)}" target="_blank" rel="noopener">Find it on Spotify ${I.ext}</a>
      </div>
      <p class="form-error" role="alert" hidden></p>
      <div class="row-actions">
        <button type="button" class="btn ghost" data-act="${from === 'record' ? 'record' : 'album'}" data-id="${a.id}">Cancel</button>
        <button type="submit" class="btn primary">Save</button>
      </div>
      ${datalists()}
    </form>`;
}

function formError(form, message) {
  const el = $('.form-error', form);
  el.textContent = message;
  el.hidden = false;
  el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

async function submitEdit(form) {
  const f = form.elements;
  const spRaw = f.spotify.value.trim();
  const spotifyId = spRaw ? parseSpotify(spRaw) : '';
  if (spRaw && !spotifyId) return formError(form, 'That doesn’t look like a Spotify album link. Leave it empty if you can’t find one.');
  const st = readStyles(f.styles.value);
  if (st.error) return formError(form, st.error);
  const p = { genre: f.genre.value.trim(), country: f.country.value.trim(), language: f.language.value.trim(), styles: st.styles, spotify_id: spotifyId };
  if (f.pitch) p.pitch = f.pitch.value.trim();
  const btn = $('button[type=submit]', form);
  btn.disabled = true;
  try {
    const next = await app.backend.rpc('update_album', { p_album: form.dataset.id, p });
    setState(next);
    if (form.dataset.from === 'record') {
      await loadRecords();
      await openRecord(form.dataset.id);
    } else {
      openAlbum(form.dataset.id);
    }
    toast('Saved.');
  } catch (e) {
    btn.disabled = false;
    formError(form, e.message);
  }
}

// --- Suggesting an album: search Apple's catalog, or enter it by hand ---

const sug = { q: '', results: [], picked: null, timer: 0, ctrl: null, spTimer: 0, spotify: null, tracks: null, facts: null };

function openSuggest() {
  Object.assign(sug, { q: '', results: [], picked: null, spotify: null, tracks: null, mode: 'suggest' });
  sheet('suggest', suggestSearch, { label: 'Suggest an album' });
  setTimeout(() => $('.suggest input[name=q]')?.focus(), 260);
}

function suggestSearch() {
  return html`
    <div class="suggest">
      ${sheetTop('Suggest an album')}
      <p class="fine">Nobody finds out who suggested what until that album’s reveal.</p>
      <label class="searchbox">${I.search}<input type="search" name="q" value="${sug.q}" placeholder="Artist and album, e.g. remi wolf mud"
        autocomplete="off" autocapitalize="none" spellcheck="false" enterkeyhint="search" aria-label="Search Apple’s music catalog"></label>
      <div class="results" aria-live="polite">${resultsList()}</div>
      <button type="button" class="link" data-act="suggest-manual">Can’t find it? Enter it by hand</button>
    </div>`;
}

// Search results. Suggesting skips albums already in the pool; logging allows them (with a check).
function resultsList() {
  if (!sug.results.length) return '';
  const logging = sug.mode === 'log';
  return html`<ul class="pool-list">${sug.results.map((a, i) => {
    const inPool = !!findInPool(a);
    const known = logging ? findInRecords(a) : null;
    const badge = known?.status === 'club' ? `Club · week ${known.week}`
      : known?.unlocked ? 'Logged'
        : inPool ? 'In the pool' : '';
    return html`<li>
      <button type="button" class="pool-row" data-act="${logging ? 'log-pick' : 'suggest-pick'}" data-i="${i}" ${!logging && inPool ? 'disabled' : ''}>
        <img class="thumb" src="${a.thumb}" alt="" loading="lazy" decoding="async">
        <span class="pr-text"><b>${a.title}</b><span>${a.artist}</span>
          <span class="pr-meta">${[a.year, a.kind === 1 ? 'EP' : '', a.track_count && plural(a.track_count, 'track')].filter(Boolean).join(' · ')}</span></span>
        ${badge ? html`<span class="badge">${badge}</span>` : I.chevron}
      </button></li>`;
  })}</ul>`;
}

function queueSearch(q) {
  sug.q = q;
  clearTimeout(sug.timer);
  sug.ctrl?.abort();
  const box = $('.suggest .results');
  if (q.trim().length < 2) {
    sug.results = [];
    if (box) setHTML(box, '');
    return;
  }
  sug.timer = setTimeout(() => runSearch(q.trim()), 600);
}

async function runSearch(q) {
  const box = $('.suggest .results');
  if (!box) return;
  setHTML(box, html`<p class="fine">Searching…</p>`);
  const ctrl = (sug.ctrl = new AbortController());
  try {
    const list = await searchAlbums(q, ctrl.signal);
    if (ctrl.signal.aborted) return;
    sug.results = list;
    setHTML(box, list.length ? resultsList() : html`<p class="fine">No albums found. Try the artist’s name with the album title, or enter it by hand.</p>`);
  } catch (e) {
    if (e.name !== 'AbortError') setHTML(box, html`<p class="form-error">${e.message}</p>`);
  }
}

const tracksLine = (p) => (p.track_count || p.duration_ms
  ? [p.track_count && plural(p.track_count, 'track'), duration(p.duration_ms)].filter(Boolean).join(' · ')
  : 'Loading the tracklist…');

function suggestForm() {
  const p = sug.picked;
  return html`
    <form class="suggest-form" novalidate>
      ${sheetTop(p.manual ? 'Add an album by hand' : 'Add it to the pool')}
      <div class="sf-album">
        <div class="sf-cover">${p.cover_url ? html`<img src="${p.cover_url}" alt="">` : html`<div class="cover-blank"><span>?</span></div>`}</div>
        <div class="sf-text">
          ${p.manual
            ? html`<p class="fine">${app.state.spotify ? 'Type the album and artist, and the cover and Spotify link fill in.' : 'Paste its Spotify link below and the cover fills in.'}</p>`
            : html`<p class="fine sf-tracks">${tracksLine(p)}</p>`}
          <button type="button" class="link" data-act="suggest-back">${p.manual ? 'Search instead' : 'Pick a different album'}</button>
        </div>
      </div>
      <label class="field"><span>Album</span><input name="title" maxlength="200" autocomplete="off" value="${p.title}" required></label>
      <div class="two">
        <label class="field"><span>Artist</span><input name="artist" maxlength="200" autocomplete="off" value="${p.artist}" required></label>
        <label class="field year"><span>Year</span><input name="year" inputmode="numeric" maxlength="4" autocomplete="off" value="${p.year || ''}"></label>
      </div>
      ${detailFields({ genre: p.genre }, 'Your pitch')}
      ${spotifyField()}
      <div class="sp-links"><a class="link sp-find" href="${spotifySearch(p.title, p.artist)}" target="_blank" rel="noopener">Find it on Spotify ${I.ext}</a></div>
      <p class="form-error" role="alert" hidden></p>
      <button type="submit" class="btn primary block">Add to the pool</button>
      ${datalists()}
    </form>`;
}

function pickAlbum(a) {
  sug.picked = { ...a, title: cleanTitle(a.title) || a.title, manual: false, tracks: [] };
  sug.spotify = null;
  const appleId = a.apple_id;
  sug.tracks = albumTracks(appleId)
    .then((t) => {
      if (sug.picked?.apple_id !== appleId) return;
      Object.assign(sug.picked, t);
      const line = $('.suggest-form .sf-tracks');
      if (line) line.textContent = tracksLine(sug.picked);
    })
    .catch(() => {
      const line = $('.suggest-form .sf-tracks');
      if (line && sug.picked?.apple_id === appleId) line.textContent = plural(sug.picked.track_count || 0, 'track');
    });
  sheet('suggest', suggestForm, { label: 'Suggest an album' });
  const form = $('.suggest-form');
  lookUpSpotify(form, {
    title: sug.picked.title, artist: sug.picked.artist, year: sug.picked.year, track_count: sug.picked.track_count,
  });
  factsSay(form, 'Looking up the country, language and finer genres…');
  sug.facts = albumFacts({ title: sug.picked.title, artist: sug.picked.artist, year: sug.picked.year })
    .then((f) => { showFacts(form, f, appleId); return f; })
    .catch(() => null);
}

function queueSpotifyCheck(form, input) {
  clearTimeout(sug.spTimer);
  sug.spTimer = setTimeout(() => checkSpotify(form, input), 400);
}

async function checkSpotify(form, input) {
  const status = $('.sp-status', form);
  const v = input.value.trim();
  const say = (text, cls = '') => { status.textContent = text; status.className = `sp-status ${cls}`; };
  const isSuggest = form.classList.contains('suggest-form');
  if (isSuggest) sug.spotify = null;
  if (!v) return say(SPOTIFY_HINT);
  if (isShortSpotifyLink(v)) return say('That’s a short link. Open it in Spotify, then use Share → Copy link to album.', 'bad');
  const id = parseSpotify(v);
  if (!id) return say('That doesn’t look like a Spotify album link.', 'bad');
  say('Checking with Spotify…');
  const info = await spotifyInfo(id);
  if (input.value.trim() !== v) return; // it changed while we waited
  if (!info) return say('Link added. Spotify didn’t confirm it, but it looks right.', 'ok');
  say(`✓ Spotify: ${info.title}`, 'ok');
  if (isSuggest && sug.picked) {
    sug.spotify = { id, ...info };
    if (sug.picked.manual && info.cover_url) {
      sug.picked.cover_url = info.cover_url;
      setHTML($('.sf-cover', form), html`<img src="${info.cover_url}" alt="">`);
    }
    if (sug.picked.manual && !form.elements.title.value.trim() && info.title) form.elements.title.value = info.title;
  }
}

async function submitSuggestion(form) {
  const p = sug.picked;
  if (!p) return;
  const f = form.elements;
  const title = f.title.value.trim();
  const artist = f.artist.value.trim();
  const year = f.year.value.trim();
  if (!title || !artist) return formError(form, 'Add the album title and the artist.');
  if (year && !/^\d{4}$/.test(year)) return formError(form, 'The year should look like 1997.');
  const spRaw = f.spotify.value.trim();
  const spotifyId = spRaw ? parseSpotify(spRaw) : null;
  if (spRaw && !spotifyId) return formError(form, 'That doesn’t look like a Spotify album link. Leave it empty if you can’t find one.');
  if (readStyles(f.styles.value).error) return formError(form, readStyles(f.styles.value).error);
  const btn = $('button[type=submit]', form);
  btn.disabled = true;
  btn.textContent = 'Adding…';
  const factsWait = sug.facts;
  const [, facts] = await Promise.all([
    sug.tracks ? Promise.race([sug.tracks, new Promise((r) => setTimeout(r, 4000))]) : null,
    factsWait ? Promise.race([factsWait, later(3000)]) : null,
  ]);
  const album = {
    title, artist, year: year ? Number(year) : null,
    genre: f.genre.value.trim(), country: f.country.value.trim(), language: f.language.value.trim(), pitch: f.pitch.value.trim(),
    styles: readStyles(f.styles.value).styles || [], facts_checked: !!facts && facts !== WAITING,
    cover_url: p.cover_url || sug.spotify?.cover_url || '',
    spotify_id: spotifyId, apple_id: p.apple_id || null,
    track_count: p.track_count || null, duration_ms: p.duration_ms || null, tracks: p.tracks || [],
  };
  try {
    const next = await app.backend.rpc('suggest_album', { p: album });
    if (facts === WAITING) {
      const added = next.pool.find((x) => (album.apple_id && x.apple_id === album.apple_id) || (x.title === title && x.artist === artist));
      if (added) fillLater(factsWait, added.id);
    }
    closeSheet();
    setState(next);
    toast(`${title} is in the pool. Nobody knows it was you.`);
  } catch (e) {
    btn.disabled = false;
    btn.textContent = 'Add to the pool';
    formError(form, e.message);
  }
}

// ---------------------------------------------------------------------------
// Settings, the club, and admin tools
// ---------------------------------------------------------------------------

// The club's rules, written from the settings the club actually runs on.
function rulesSheet() {
  const s = app.state;
  const local = weekly(s.next_week_starts);
  const sameZone = Intl.DateTimeFormat().resolvedOptions().timeZone === s.club.time_zone;
  const clubTime = new Date(s.next_week_starts).toLocaleString(undefined, {
    weekday: 'long', hour: 'numeric', minute: '2-digit', timeZone: s.club.time_zone,
  });
  const city = (s.club.time_zone.split('/').pop() || '').replace(/_/g, ' ');
  const when = sameZone ? `every ${local}` : `every ${clubTime} ${city} time, which is ${local} for you`;
  const admin = s.members.find((m) => m.is_admin);
  const adminIs = !admin ? 'The admin' : admin.user_id === s.me.user_id ? 'You’re the club’s admin, so you' : `${admin.name} is the club’s admin, and`;
  const items = [
    ['What’s the idea?', html`
      <p>Two things in one app.</p>
      <p><b>The weekly album.</b> One album a week, listened to front to back by the whole club. During the week
      everyone scores it and writes a review. Reviews stay off the record until the reveal, so nobody’s opinion sways
      anyone else’s.</p>
      <p><b>Everything else you listen to.</b> In <b>Records</b>, log any album you hear on your own, with a score and a
      review, and share it with the club. You can see what everyone else has been playing too: their reviews are there
      to read, and their scores show once you’ve logged the album yourself. It’s the club’s shared listening diary, and
      a good place to find your next favorite, or your next suggestion for the pool.</p>`],
    ['When does a week start and end?', html`
      <p>The week changes over ${when}. At that moment last week’s reviews are revealed, if they weren’t already, and
      the next album is drawn. You have until the next changeover to listen and review.</p>
      <p>Times in the app are always shown in your phone’s time zone.</p>`],
    ['How is the album chosen?', html`
      <p>By lottery, from the pool in <b>Up next</b>. To keep things varied, the draw avoids last week’s suggester and
      last week’s genre whenever there’s something else to pick.</p>
      <p>The lottery favors fresh ears: every member who has already heard an album lowers its odds, and once most of
      the club has heard one, it only comes up when nothing else is left.</p>
      <p>A locked album beats the lottery (next question).</p>`],
    ['Can I make sure an album comes up?', html`
      <p>Yes: lock it in. Open any album in <b>Up next</b> and choose a week. Everyone gets one lock at a time, and you
      can cancel it whenever you like before that week starts.</p>
      <p>Others see that the week is taken, but not which album, or who locked it.</p>`],
    ['How do I suggest an album?', html`
      <p>In <b>Up next</b>, tap <b>Suggest an album</b> and search for it. The artist plus the album title works best,
      like “remi wolf mud”. Add a one-line pitch, the country and the language, and it’s in the pool.</p>
      <p>${s.spotify ? 'The Spotify link fills itself in when the app can find it.' : 'You can paste its Spotify link too.'}
      An album that’s already in the pool, or that the club has already played, can’t be added again.</p>`],
    ['Does anyone know I suggested it?', html`
      <p>Not until that album’s reveal. Until then only you can see it’s yours, and you can edit its details while it
      waits in the pool.</p>`],
    ['What if I’ve heard an album before?', html`
      <p>Open it in <b>Up next</b> and tap <b>I’ve heard it</b>. It stays in the draw, with lower odds: the label lets
      everyone know.</p>`],
    ['What’s in Records?', html`
      <p>Every album anyone in the club has listened to: the club’s weekly picks, and everyone’s own listens. Filter by
      <b>Club picks</b>, <b>Mine</b> (everything you’ve heard), <b>Not heard yet</b> (what others have logged that you
      haven’t), and <b>Saved</b> (albums you’re keeping for later). Tap any album to see everyone’s reviews.</p>`],
    ['Where are the stats?', html`
      <p>At the top of <b>Records</b>, a strip shows the average and spread of the scores in the list you’re looking at:
      all of them, the club’s picks, or only yours. Tap it for the full stats: your albums, hours and tracks, your
      favorites, how varied your listening is (genres, decades, countries, languages), how your taste compares with each
      member’s, and the club’s best, worst and most divisive picks.</p>
      <p>Stats follow the same rule as everything else: someone else’s score only counts once you’ve scored that album
      yourself. So a club week you skipped joins your stats when you add a late review.</p>`],
    ['Where do country, language and finer genres come from?', html`
      <p>When you pick an album, the app looks it up on MusicBrainz, a free music encyclopedia written by its users. It
      fills in the artist’s country, the language of the lyrics, and up to three finer genres (like desert blues or
      neoperreo), next to Apple’s broader genre. Anything you type wins, and whoever added an album can fix its details
      from its page.</p>`],
    ['Can I log albums I listen to on my own?', html`
      <p>Yes: in <b>Records</b>, tap <b>Log a listen</b>, find the album, and score and review it just like a club week.
      Everyone can read what you wrote.</p>
      <p>If it’s an album waiting in the pool, the app checks first. You can lock it in so the club listens with you,
      take it out of the pool if you suggested it, or log it anyway. Then you’re marked as having heard it, and only
      you see your review until the club plays it.</p>`],
    ['What if I delete a listen by mistake?', html`
      <p>Tap <b>Undo</b> on the message that pops up. After that, it waits in <b>Settings</b> under <b>Recently
      deleted</b> for 30 days. Restoring it brings it back as it was: its date, score and review, and the replies and
      reactions on it.</p>`],
    ['Why are some scores hidden?', html`
      <p>You see an album’s scores once you’ve given yours: a review on the record for a club week, or your own logged
      listen. Written reviews are always there to read, to tempt you. That way nobody’s number sways yours.</p>`],
    ['How do reviews work?', html`
      <ul><li>Score it from 0.0 to 10.0.</li><li>Pick a favorite track, and say whether you’d listen again.</li>
      <li>Write as much or as little as you like.</li></ul>
      <p>Save a draft whenever you like: only you can see it. When you’re ready, put it on the record. You can still
      change it until the reveal.</p>`],
    ['When are reviews revealed?', html`
      <p>All at once, never one by one: as soon as everyone has put a review on the record, or when the week ends,
      whichever comes first. The reveal shows every score and review, the group score, and who suggested the album.
      After that, reviews can’t be changed.</p>`],
    ['Can we talk about the reviews?', html`
      <p>Yes. Under any review you can read, tap <b>Reply</b> to answer it, or the smiley to react with any emoji from
      your keyboard. Tap someone’s reaction to add yours too, and tap it again to take yours back. Press and hold a
      reaction to see who used it.</p>
      <p>Club reviews open up for replies at the reveal. Listens in Records open up straight away, except listens of
      an album waiting in the pool, which open once the club plays it. You can delete your own replies.</p>`],
    ['What if I miss a week?', html`
      <p>No harm done. You can still add a late review: for last week’s album under <b>Last week</b> on
      <b>This week</b>, or for any earlier pick from its page in <b>Records</b>. It’s marked late and counts toward the
      group score. You can read everyone’s reviews meanwhile, but their scores stay hidden until you’ve added yours.</p>
      <p>The early reveal waits for everyone, so a week you’re behind on is revealed at the deadline instead.</p>`],
    ['What does the admin do?', html`
      <p>${adminIs} can redraw this week’s album (only until someone puts a review on the record), take a week off
      (no album that week, and any lock on it is cancelled), and remove albums from the pool.</p>
      <p>The admin can’t see anyone’s reviews before the reveal, or who suggested what.</p>`],
    ['What if the pool runs out?', html`
      <p>Then that week starts without an album. Add a few suggestions, and the admin can draw one for the week.</p>`],
    ['Who sees what?', html`
      <ul><li><b>Your drafts:</b> only you.</li>
      <li><b>Your club review:</b> everyone, after the reveal. Your score only to people who’ve given theirs.</li>
      <li><b>Your own listens:</b> everyone can read them; your score shows once they’ve logged theirs. A listen of an
      album in the pool: only you, until the club plays it.</li>
      <li><b>Who suggested an album:</b> everyone, after its reveal.</li>
      <li><b>Your lock:</b> only you. Others see that the week is taken.</li>
      <li><b>Your saved albums:</b> only you.</li>
      <li><b>Stats:</b> each person sees their own page, built only from the scores they’re allowed to see.</li>
      <li><b>Your Recently deleted listens:</b> only you.</li>
      <li><b>“I’ve heard it” labels:</b> everyone.</li>
      <li><b>Replies and reactions:</b> everyone, with your name on them.</li></ul>`],
    ['What notifications will I get?', html`
      <p>Once you turn them on in <b>Settings</b>, three kinds:</p>
      <ul><li><b>New album:</b> when each week’s album is drawn, ${weekly(s.next_week_starts)} for you. It also says when
      last week’s reviews are out.</li>
      <li><b>Everyone’s in:</b> when the whole club has put a review on the record early, so the reviews are out.</li>
      <li><b>Last call:</b> ${lastCallDay(s.next_week_starts)} at 10 AM, only if your review isn’t on the record yet.</li></ul>
      <p>Nothing arrives between midnight and 8 AM your time: it waits for the morning. Logging a listen, replying and
      reacting don’t notify anyone.</p>
      <p>On iPhone, notifications need iOS 16.4 or later, and the app has to be on your home screen and opened from
      there.</p>`],
    ['How does the app update?', html`
      <p>By itself. Every time you open it, it checks for a newer version, so new features show up the next time you
      open it.</p>
      <p>If something looks out of date, close the app completely (swipe it away in the app switcher, don’t just go back
      to the home screen) and open it again. Still old? Open the club’s link in Safari (Chrome on Android), pull down
      to refresh, then close and reopen the app.</p>`],
  ];
  return html`
    <div class="rules">
      ${sheetTop('How the club works')}
      <button type="button" class="link back" data-act="settings">${I.back}Settings</button>
      <div class="faqs">${items.map(([q, a], i) => html`
        <details class="faq" ${i === 0 ? 'open' : ''}><summary>${q}${I.chevron}</summary><div class="faq-body">${a}</div></details>`)}
      </div>
    </div>`;
}

// ---------------------------------------------------------------------------
// Notifications (push.js turns them on and off; sw.js shows them)
// ---------------------------------------------------------------------------

// Check this phone's notifications. On opening the app, also re-send its address to the club.
async function checkPush({ refresh = false } = {}) {
  if (!app.backend) return;
  const before = app.push;
  app.push = isDemo() ? app.push || 'off' : await pushStatus(); // the demo only pretends
  if (refresh && app.push === 'on') refreshPush(rpc).catch(() => {});
  if (app.push !== before) redraw();
}
function redraw() {
  if (!app.state?.joined) return;
  if (!isTyping()) render();
  if (app.sheet?.live && sheetIsOpen()) setHTML(sheetBody(), app.sheet.render());
}
// Messages from sw.js: a notification arrived, or one was tapped while the app was open.
function onWorkerMessage(e) {
  const m = e.data || {};
  if (m.kind === 'refresh') quietRefresh(0);
  if (m.kind === 'open') {
    const tab = new URL(m.url || './', location.href).hash.slice(1);
    if (app.state?.joined && tab && tab !== app.tab) switchTab(tab);
    load();
  }
}

// The day of the last call: 10 AM on the deadline's day, or the day before if the deadline is earlier.
function lastCallDay(iso) {
  const due = new Date(iso);
  const at = new Date(due);
  at.setHours(10, 0, 0, 0);
  if (at >= due) at.setDate(at.getDate() - 1);
  return at.toLocaleDateString(undefined, { weekday: 'long' });
}

const pushAskKey = () => `ftr-push-ask:${me().user_id}`;
function pushCard() {
  if (!['off', 'ios-install'].includes(app.push)) return '';
  try { if (localStorage.getItem(pushAskKey())) return ''; } catch { /* private browsing: show it */ }
  return html`
    <section class="card push-card">
      <span class="push-icon" aria-hidden="true">${I.bell}</span>
      <div>
        <h2>Get a nudge when the album drops</h2>
        <p class="fine">${app.push === 'ios-install'
          ? 'On iPhone, notifications work once the app is on your home screen. In Safari, tap Share, then Add to Home Screen, and open it from there.'
          : 'A notification when each new album is drawn and when the reviews come out early, plus a last call if your review isn’t in yet.'}</p>
        <div class="row-actions">
          ${app.push === 'off' ? html`<button type="button" class="btn primary sm" data-act="push-on">Turn on</button>` : ''}
          <button type="button" class="btn quiet sm" data-act="push-later">Not now</button>
        </div>
      </div>
    </section>`;
}

function notifySection(s) {
  const what = html`<p class="fine">One when each new album is drawn, one when everyone’s in and the reviews come out
    early, and a last call on ${lastCallDay(s.next_week_starts)} at 10 AM if your review isn’t on the record yet.
    Nothing arrives between midnight and 8 AM: it waits for the morning.</p>`;
  let body;
  switch (app.push) {
    case 'unconfigured':
      body = html`<p class="fine">Notifications aren’t set up for this club yet.</p>`;
      break;
    case 'ios-install':
      body = html`${what}<p class="fine"><b>On iPhone, they only work from the home screen.</b> Add the app (see below),
        open it from there, then turn them on here.</p>`;
      break;
    case 'unsupported':
      body = html`<p class="fine">This browser can’t show the club’s notifications. On iPhone, update to iOS 16.4 or later
        and open the app from your home screen. On Android, use Chrome.</p>`;
      break;
    case 'denied':
      body = html`${what}<p class="fine"><b>Notifications are blocked for this app.</b> On iPhone, open Settings, then
        Notifications, then The Record, and turn on Allow Notifications. On Android, hold the app’s icon, tap App info,
        then Notifications. Then come back here.</p>`;
      break;
    case 'on':
      body = html`<p class="fine"><b>On for this phone.</b></p>${what}
        <div class="row-actions">
          <button type="button" class="btn ghost" data-act="push-test">Send a test</button>
          <button type="button" class="btn ghost" data-act="push-off">Turn off</button>
        </div>`;
      break;
    case 'off':
      body = html`${what}<button type="button" class="btn primary block notify-on" data-act="push-on">${I.bell}Turn on notifications</button>`;
      break;
    default:
      body = html`<p class="fine">Checking this phone…</p>`;
  }
  return html`<h3>Notifications</h3>${body}`;
}

async function turnOnPush(el) {
  if (isDemo()) { app.push = 'on'; toast('Notifications are on. (The demo doesn’t really send any.)'); return redraw(); }
  el.disabled = true;
  let result = '';
  try {
    result = await enablePush(rpc); // asks for permission first thing, while the tap still counts
  } catch (e) {
    toast(`Couldn’t turn on notifications: ${e.message || 'try again.'}`, 'error');
  }
  el.disabled = false;
  app.push = result || (await pushStatus());
  if (result === 'on') {
    toast('Notifications are on for this phone.');
    await load();
  } else if (result === 'denied') {
    toast('Notifications are blocked for this app. Settings shows how to allow them.', 'error');
  }
  redraw();
}
async function turnOffPush(el) {
  if (isDemo()) { app.push = 'off'; toast('Notifications are off for this phone.'); return redraw(); }
  el.disabled = true;
  try {
    app.push = await disablePush(rpc);
    toast('Notifications are off for this phone.');
  } catch (e) {
    toast(e.message, 'error');
  }
  el.disabled = false;
  redraw();
}
async function sendTestPush(el) {
  if (isDemo()) return toast('The demo doesn’t send notifications. In the club’s app, a test arrives in a few seconds.');
  el.disabled = true;
  try {
    const r = await rpc('send_test_push');
    toast(r?.sender
      ? 'Test sent. It should arrive in a few seconds.'
      : 'Not sent yet: the club’s notifications aren’t connected. The admin connects them by turning on notifications.');
  } catch (e) {
    toast(e.message, 'error');
  }
  setTimeout(() => { el.disabled = false; }, 3000);
}

function settingsSheet() {
  const s = app.state;
  const tz = (Intl.DateTimeFormat().resolvedOptions().timeZone || '').replace(/_/g, ' ');
  return html`
    <div class="settings">
      ${sheetTop('Settings')}
      <button type="button" class="row-link" data-act="rules">
        <span class="row-icon">${I.book}</span>
        <span><b>How the club works</b><small>The idea, the draw, deadlines, and what happens if you miss a week</small></span>
        ${I.chevron}
      </button>
      <form class="name-form" novalidate>
        <label class="field"><span>Your name</span>
          <span class="inline"><input name="name" maxlength="30" autocomplete="off" value="${s.me.name}"><button class="btn ghost" type="submit">Save</button></span>
        </label>
      </form>
      <p class="fine">New albums arrive every ${weekly(s.next_week_starts)}. Times show in your phone’s time zone${tz ? ` (${tz})` : ''}.</p>

      ${notifySection(s)}

      ${trashSection()}

      <h3>The club</h3>
      <ul class="members">${s.members.map((m) => html`
        <li><span class="avatar sm" aria-hidden="true">${initials(m.name)}</span><span>${m.name}${m.user_id === s.me.user_id ? ' (you)' : ''}</span>${m.is_admin ? html`<span class="tag">Admin</span>` : ''}</li>`)}
      </ul>

      ${s.me.is_admin ? adminSection(s) : ''}

      <h3>Put it on your home screen</h3>
      <p class="fine"><b>iPhone:</b> open the club’s link in Safari, tap Share, then Add to Home Screen.<br>
        <b>Android:</b> open it in Chrome, tap ⋮, then Add to Home screen or Install app.</p>
      ${isDemo() ? '' : html`<button type="button" class="btn ghost block" data-act="sign-out">Sign out</button>`}
    </div>`;
}

// Your deleted listens from the last 30 days. Only shown when there are some.
function trashSection() {
  const list = app.trash || [];
  if (!list.length) return '';
  return html`
    <h3>Recently deleted</h3>
    <p class="fine">Listens you’ve deleted wait here for 30 days. Restoring one brings it back as it was, replies and
      reactions included.</p>
    <ul class="trash">${list.map((t) => html`
      <li>
        ${coverImg(t, 'trash-cover')}
        <span><b>${t.title}</b><small>${t.artist} · ${score1(t.score)} · deleted ${fmt.short(t.deleted_at)}</small></span>
        <button type="button" class="btn ghost sm" data-act="trash-restore" data-id="${t.id}">Restore</button>
      </li>`)}
    </ul>`;
}
// Fetched each time Settings opens, and after a restore.
async function loadTrash() {
  try {
    app.trash = await app.backend.rpc('get_deleted_listens');
  } catch {
    return; // not worth an error: Settings works without it
  }
  if (app.sheet?.kind === 'settings' && sheetIsOpen() && !isTyping()) setHTML(sheetBody(), app.sheet.render());
}
// The Undo on "Listen deleted": bring it straight back.
async function undoDelete(id, title) {
  try {
    app.records = await app.backend.rpc('restore_listen', { p_album: id });
  } catch (e) {
    return toast(e.message, 'error');
  }
  app.trash = null;
  if (app.tab === 'records' && !isTyping()) render();
  await openRecord(id);
  toast(`Your listen of ${title} is back.`);
}

function adminSection(s) {
  const cur = s.current;
  let redraw;
  if (!cur) redraw = html`<p class="fine">You can swap the album once week 1 has started.</p>`;
  else if (cur.revealed_at) redraw = html`<p class="fine">This week’s reviews are already out, so its album stays.</p>`;
  else if (cur.progress.some((p) => p.submitted)) redraw = html`<p class="fine">Someone already put a review on the record, so this week’s album stays.</p>`;
  else {
    redraw = html`
      <p class="fine">${cur.album
        ? `Swap ${cur.album.title} for another random album. It goes back in the pool, and any drafts for it are cleared.`
        : 'Draw an album for this week.'}</p>
      <button type="button" class="btn ghost" data-act="redraw">${cur.album ? 'Redraw this week' : 'Draw an album now'}</button>`;
  }
  return html`
    <h3>Admin</h3>
    <div class="admin-block"><h4>This week’s album</h4>${redraw}</div>
    <div class="admin-block">
      <h4>Album details</h4>
      ${factsBlock()}
    </div>
    <div class="admin-block">
      <h4>Spotify links</h4>
      ${s.spotify
        ? html`<p class="fine">Connected: new suggestions get their Spotify link automatically.${missingLinks(s).length
            ? ` ${plural(missingLinks(s).length, 'album')} still ${missingLinks(s).length === 1 ? 'has' : 'have'} no link.` : ''}</p>
          ${missingLinks(s).length ? html`<button type="button" class="btn ghost" data-act="sp-backfill">Find the missing links</button>` : ''}`
        : html`<p class="fine">Not connected yet, so links have to be pasted by hand.</p>`}
    </div>
    ${isDemo() ? '' : html`<div class="admin-block">
      <h4>Notifications</h4>
      <p class="fine">${s.push_ready
        ? 'Connected, so the club’s notifications go out.'
        : 'Not connected yet. Turning on notifications on your own phone (under Notifications, above) connects them for the whole club.'}</p>
    </div>`}
    <div class="admin-block">
      <h4>Weeks off</h4>
      <p class="fine">A week off gets no album. Taking a week off cancels any lock on it.</p>
      <ul class="week-toggles">${s.upcoming.map((w) => html`
        <li><span>Week ${w.week} <small>${fmt.day(w.starts_at)}</small></span>
          <button type="button" class="toggle sm" data-act="pause" data-on="${w.starts_on}" data-paused="${w.paused ? '1' : '0'}"
            aria-pressed="${String(w.paused)}">${w.paused ? html`${I.check}Week off` : 'Take off'}</button></li>`)}
      </ul>
    </div>
    <p class="fine">To remove an album from the pool, open it in Up next.</p>`;
}

// Albums missing a country, language or finer genres. Fetched when an admin opens Settings.
function factsBlock() {
  const list = app.missingFacts;
  if (!list) return html`<p class="fine">Checking for albums without a country, language or finer genres…</p>`;
  if (!list.length) return html`<p class="fine">Every album has its country, language and finer genres, or MusicBrainz was asked in the last 30 days.</p>`;
  return html`<p class="fine">${plural(list.length, 'album')} ${list.length === 1 ? 'is' : 'are'} missing a country, language or
    finer genres. MusicBrainz can fill in the blanks; nothing anyone typed is changed.</p>
    <button type="button" class="btn ghost" data-act="facts-backfill">Fill them in from MusicBrainz</button>`;
}
async function loadMissingFacts() {
  if (!me()?.is_admin) return;
  try {
    app.missingFacts = await app.backend.rpc('albums_missing_facts');
  } catch {
    return;
  }
  if (app.sheet?.kind === 'settings' && sheetIsOpen() && !isTyping()) setHTML(sheetBody(), app.sheet.render());
}

// Albums the admin can give a link to: the pool, this week's and last week's.
const missingLinks = (s) => [...s.pool, s.current?.album, s.previous?.album].filter((a) => a && !a.spotify_id);

async function signOut() {
  closeSheet();
  drafts.clear();
  if (app.push === 'on') await disablePush(rpc).catch(() => {});
  app.push = '';
  await app.backend.auth.signOut();
  gate('in');
}

// ---------------------------------------------------------------------------
// The local demo's controls (only when config.js is empty)
// ---------------------------------------------------------------------------

function mountDemoButton() {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'demo-fab';
  b.dataset.act = 'demo';
  document.body.append(b);
  document.body.classList.add('demo');
  updateDemoButton();
}
function updateDemoButton() {
  const b = $('.demo-fab');
  if (!b || !isDemo()) return;
  const dm = app.backend.demo;
  const who = dm.people.find((p) => p.id === dm.user)?.name || '';
  b.textContent = `Demo · ${who}${dm.shifted() ? ` · ${fmt.day(dm.now())}` : ''}`;
}

function demoSheet() {
  const dm = app.backend.demo;
  const cur = app.state?.joined ? app.state.current : null;
  const canReview = !!(cur?.album && !cur.revealed_at && cur.progress.some((p) => !p.submitted && p.user_id !== dm.user));
  return html`
    <div class="demo-sheet">
      ${sheetTop('Demo controls')}
      <p class="fine">This copy of the app runs on made-up members, inside this browser. Nothing here reaches anyone.</p>
      <h3>Be someone else</h3>
      <div class="chip-row">${dm.people.map((p) => html`
        <button type="button" class="chip-btn" data-act="demo-user" data-id="${p.id}" aria-pressed="${String(p.id === dm.user)}">${p.name}</button>`)}
      </div>
      <h3>Move the clock</h3>
      <p class="fine">Demo time: <b>${fmt.dayTime(dm.now())}</b>${dm.shifted() ? '' : ' (real time)'}</p>
      <div class="chip-row">
        <button type="button" class="chip-btn" data-act="demo-advance" data-ms="3600000">+1 hour</button>
        <button type="button" class="chip-btn" data-act="demo-advance" data-ms="86400000">+1 day</button>
        <button type="button" class="chip-btn" data-act="demo-changeover">To the next changeover</button>
      </div>
      <h3>The other members</h3>
      <div class="chip-row">
        <button type="button" class="chip-btn" data-act="demo-review" data-all="0" ${canReview ? '' : 'disabled'}>One more reviews</button>
        <button type="button" class="chip-btn" data-act="demo-review" data-all="1" ${canReview ? '' : 'disabled'}>Everyone else reviews</button>
      </div>
      <h3>Start over</h3>
      <button type="button" class="btn danger-ghost" data-act="demo-reset">Reset the demo</button>
    </div>`;
}

async function demoStep(fn, message) {
  try {
    const said = await fn();
    await load();
    if (app.tab === 'records' || app.records) await loadRecords();
    if (sheetIsOpen() && app.sheet?.kind === 'demo') setHTML(sheetBody(), demoSheet());
    const text = typeof message === 'function' ? message(said) : message;
    if (text) toast(text);
  } catch (e) {
    toast(e.message, 'error');
  }
}

// ---------------------------------------------------------------------------
// Buttons, typing and forms
// ---------------------------------------------------------------------------

const ACTIONS = {
  retry: () => location.reload(),
  tab: (el) => switchTab(el.dataset.tab),
  settings: () => { sheet('settings', settingsSheet, { live: true, label: 'Settings' }); loadTrash(); loadMissingFacts(); },
  stats: (el) => openStats(el.dataset.scope || 'all'),
  'stats-scope': (el) => {
    if (app.statsScope === el.dataset.v) return;
    app.statsScope = el.dataset.v;
    if (app.sheet?.kind === 'stats') setHTML(sheetBody(), statsSheet());
    loadStats();
  },
  'edit-record': () => { if (app.detail) sheet('edit', () => editForm(app.detail, 'record'), { label: 'Edit details' }); },
  'facts-backfill': async (el) => {
    const list = app.missingFacts || [];
    if (!list.length) return;
    el.disabled = true;
    let filled = 0;
    let busy = 0;
    let busyInARow = 0;
    for (const [i, a] of list.entries()) {
      el.textContent = `Looking up ${i + 1} of ${list.length}…`;
      const f = await albumFacts(a).catch(() => null);
      if (!f) {
        busy += 1;
        busyInARow += 1;
        if (busyInARow >= 3) break; // MusicBrainz is overloaded: stop for now
        continue;
      }
      busyInARow = 0;
      try {
        await app.backend.rpc('fill_album_facts', { p_album: a.id, p: f });
        if (f.found && (f.country || f.language || f.styles.length)) filled += 1;
      } catch (e) {
        toast(e.message, 'error');
        break;
      }
    }
    el.disabled = false;
    el.textContent = 'Fill them in from MusicBrainz';
    app.missingFacts = null;
    await load();
    loadRecords();
    loadMissingFacts();
    toast(`${filled ? `Added details to ${plural(filled, 'album')}.` : 'MusicBrainz had nothing new to add.'}${busyInARow >= 3
      ? ' MusicBrainz is busy, so the rest can wait: try again later.' : busy ? ` ${plural(busy, 'album')} couldn’t be looked up; try again later.` : ''}`);
  },
  rules: () => sheet('rules', rulesSheet, { label: 'How the club works' }),
  'push-on': (el) => turnOnPush(el),
  'push-off': (el) => turnOffPush(el),
  'push-test': (el) => sendTestPush(el),
  'push-later': () => {
    try { localStorage.setItem(pushAskKey(), String(Date.now())); } catch { /* private browsing */ }
    render();
  },
  suggest: () => openSuggest(),
  album: (el) => openAlbum(el.dataset.id),
  'pool-sort': (el) => { app.poolSort = el.dataset.v; render(); },

  'toggle-reveal': (el) => {
    app.revealOpen.set(Number(el.dataset.week), el.getAttribute('aria-expanded') !== 'true');
    render();
  },
  'goto-reveal': (el) => {
    const id = Number(el.dataset.week);
    app.revealOpen.set(id, true);
    render();
    $(`#last-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  },
  'late-review': (el) => openLateReview(Number(el.dataset.week)),

  // Replies and reactions
  react: (el) => {
    if (hold.shown) { hold.shown = false; return; } // that was a press-and-hold to see who
    const t = threadOf(el);
    if (t) toggleReaction(t, el.dataset.emoji);
  },
  'react-add': (el) => { const t = threadOf(el); if (t) toggleReaction(t, el.dataset.emoji, { addOnly: true }); },
  // Both check where the tap was before redrawing: the redraw replaces the button that was tapped.
  'react-pick': (el) => {
    const t = threadOf(el);
    if (!t) return;
    const key = threadKey(t);
    const inSheet = !!el.closest('#sheet');
    app.picking = app.picking === key ? null : key;
    redrawThreads();
    if (app.picking) focusThread(key, '.emoji-input', inSheet);
  },
  'reply-open': (el) => {
    const t = threadOf(el);
    if (!t) return;
    const inSheet = !!el.closest('#sheet');
    app.replying = threadKey(t);
    app.picking = null;
    redrawThreads();
    focusThread(app.replying, '.reply-form textarea', inSheet);
  },
  'reply-cancel': () => {
    app.replyDrafts.delete(app.replying);
    app.replying = null;
    redrawThreads();
  },
  'reply-delete': async (el) => {
    const t = threadOf(el);
    if (!t) return;
    const ok = await confirmDialog({ title: 'Delete your reply?', body: 'It’s gone for everyone.', ok: 'Delete', danger: true });
    if (ok) sendThread(t, () => app.backend.rpc('delete_reply', { p_id: Number(el.dataset.id) }));
  },

  'score-step': (el) => {
    const ed = el.closest('.editor');
    const key = ed.dataset.key;
    const d = drafts.get(key);
    if (!d) return;
    const v = d.score == null ? 5 : Math.min(10, Math.max(0, round1(d.score + Number(el.dataset.d))));
    touchDraft(key, { score: v });
    syncScore(ed, v, true);
  },
  relisten: (el) => {
    const ed = el.closest('.editor');
    const key = ed.dataset.key;
    if (!drafts.has(key)) return;
    const v = el.dataset.v === 'yes';
    const next = drafts.get(key).would_relisten === v ? null : v;
    touchDraft(key, { would_relisten: next });
    for (const b of $$('[data-act=relisten]', ed)) b.setAttribute('aria-pressed', String(next !== null && next === (b.dataset.v === 'yes')));
  },
  'save-review': (el) => saveReview(el),

  // Records
  log: () => openLog(),
  'log-pick': (el) => { const a = sug.results[Number(el.dataset.i)]; if (a) pickForLog(a); },
  record: (el) => openRecord(el.dataset.id),
  'rec-filter': (el) => { app.rec.filter = el.dataset.v; render(); },
  'rec-clear': () => { Object.assign(app.rec, { sort: 'recent', genre: '', decade: '', country: '' }); render(); },
  'rec-log': () => {
    const d = app.detail;
    if (!d) return;
    const pool = d.status === 'pool' && app.state.pool.find((x) => x.id === d.id);
    if (pool) return poolCheck(pool);
    startListen(d);
  },
  'rec-edit': () => { if (app.detail) startListen(app.detail); },
  'rec-late': () => {
    const d = app.detail;
    if (!d?.week) return;
    weekFromDetail(d);
    app.logging = { key: `w:${d.week.id}` };
    refreshRecordSheet();
  },
  'rec-delete': async (el) => {
    const d = app.detail;
    if (!d) return;
    const talk = d.my_listen?.thread;
    const withTalk = talk?.replies.length || talk?.reactions.length ? ', replies and reactions included' : '';
    const ok = await confirmDialog({
      title: 'Delete your listen?',
      body: `It waits in Recently deleted in Settings for 30 days${withTalk}, in case you change your mind.`,
      ok: 'Delete', danger: true,
    });
    if (!ok) return;
    el.disabled = true;
    try {
      app.records = await app.backend.rpc('delete_listen', { p_album: d.id });
    } catch (e) {
      el.disabled = false;
      return toast(e.message, 'error');
    }
    clearDraft(`l:${d.id}`);
    app.trash = null;
    if (app.records.some((r) => r.id === d.id)) await openRecord(d.id);
    else closeSheet();
    if (app.tab === 'records') render();
    toast('Listen deleted.', '', { action: { label: 'Undo', run: () => undoDelete(d.id, d.title) } });
  },
  'trash-restore': async (el) => {
    const t = app.trash?.find((x) => x.id === Number(el.dataset.id));
    if (!t) return;
    if (t.logged_again) {
      const ok = await confirmDialog({
        title: 'Swap your listens?',
        body: `You’ve logged ${t.title} again since. Restoring brings this one back and moves the one you have now to Recently deleted.`,
        ok: 'Restore',
      });
      if (!ok) return;
    }
    el.disabled = true;
    try {
      app.records = await app.backend.rpc('restore_listen', { p_album: t.album_id, p_id: t.id });
    } catch (e) {
      el.disabled = false;
      return toast(e.message, 'error');
    }
    if (app.tab === 'records' && !isTyping()) render();
    toast(`${t.title} is back in Records.`);
    await loadTrash();
  },
  'rec-save': async (el) => {
    const d = app.detail;
    if (!d) return;
    el.disabled = true;
    try {
      const res = await app.backend.rpc('set_saved', { p_album: d.id, p: null, p_saved: !d.saved });
      app.records = res.records;
      d.saved = !d.saved;
    } catch (e) {
      el.disabled = false;
      return toast(e.message, 'error');
    }
    refreshRecordSheet();
    if (app.tab === 'records') render();
    toast(d.saved ? 'Saved for later.' : 'Taken off your saved list.');
  },
  'save-later': async (el) => {
    const lg = app.logging;
    if (!lg?.payload) return;
    el.disabled = true;
    try {
      const res = await app.backend.rpc('set_saved', { p_album: null, p: lg.payload, p_saved: true });
      app.records = res.records;
    } catch (e) {
      el.disabled = false;
      return toast(e.message, 'error');
    }
    clearDraft(lg.key);
    app.logging = null;
    closeSheet();
    if (app.tab === 'records') render();
    toast('Saved for later. It’s under Saved in Records.');
  },
  'save-listen': (el) => saveListen(el),

  heard: async (el) => {
    const a = app.state.pool.find((x) => x.id === el.dataset.id);
    if (a) await act(el, 'set_heard', { p_album: a.id, p_heard: !a.heard_by_me });
  },
  lock: async (el) => {
    const sel = $('select[name=lock_week]', sheetBody());
    if (!sel?.value) return;
    const next = await act(el, 'lock_album', { p_album: el.dataset.id, p_starts_on: sel.value });
    const a = next?.pool.find((x) => x.id === el.dataset.id);
    if (a) toast(`Locked in for week ${a.locked_week}. Nobody else knows which album.`);
  },
  'cancel-lock': async (el) => { if (await act(el, 'cancel_lock')) toast('Lock cancelled. You can use it again.'); },
  'edit-album': (el) => {
    const a = app.state.pool.find((x) => x.id === el.dataset.id);
    if (a) sheet('edit', () => editForm(a), { label: 'Edit details' });
  },
  'remove-album': async (el) => {
    const a = app.state.pool.find((x) => x.id === el.dataset.id);
    if (!a) return;
    const ok = await confirmDialog({
      title: `Remove ${a.title}?`,
      body: 'It leaves the pool, along with any lock or “heard it” labels on it. It can be suggested again later.',
      ok: 'Remove', danger: true,
    });
    if (ok && await act(el, 'remove_album', { p_album: a.id })) { closeSheet(); toast('Removed from the pool.'); }
  },

  redraw: async (el) => {
    const cur = app.state.current;
    const ok = await confirmDialog(cur?.album
      ? { title: 'Redraw this week?', body: `${cur.album.title} goes back in the pool and another album is drawn at random. Any drafts for it are cleared.`, ok: 'Redraw' }
      : { title: 'Draw an album now?', body: 'A random album from the pool becomes this week’s album.', ok: 'Draw' });
    if (!ok) return;
    const next = await act(el, 'admin_redraw');
    if (next?.current?.album) toast(`This week: ${next.current.album.title}`);
  },
  pause: async (el) => {
    const paused = el.dataset.paused === '1';
    if (await act(el, 'admin_set_paused', { p_starts_on: el.dataset.on, p_paused: !paused })) toast(paused ? 'That week is back on.' : 'Week off.');
  },
  'sign-out': () => signOut(),

  'suggest-pick': (el) => { const a = sug.results[Number(el.dataset.i)]; if (a) pickAlbum(a); },
  'sp-use': (el) => {
    const form = el.closest('form');
    const guess = form && spOf(form).guess;
    if (guess) useSpotify(form, guess);
  },
  'sp-find': (el) => {
    const form = el.closest('form');
    const a = [...app.state.pool, app.state.current?.album, app.state.previous?.album, app.detail].find((x) => x?.id === el.dataset.id);
    if (form && a) lookUpSpotify(form, a, { force: true });
  },
  'sp-backfill': async (el) => {
    const albums = missingLinks(app.state);
    if (!albums.length) return toast('Every album already has a Spotify link.');
    el.disabled = true;
    let found = 0;
    let next = null;
    for (const [i, a] of albums.entries()) {
      el.textContent = `Looking up ${i + 1} of ${albums.length}…`;
      try {
        const m = await findOnSpotify(rpc, a);
        if (m?.confident) {
          next = await app.backend.rpc('update_album', { p_album: a.id, p: { spotify_id: m.id } });
          found++;
        }
      } catch (e) {
        if (!/already has that Spotify link/.test(e.message)) { toast(e.message, 'error'); break; }
      }
    }
    if (next) setState(next);
    el.disabled = false;
    el.textContent = 'Find the missing links';
    const left = albums.length - found;
    toast(found
      ? `Added Spotify links to ${plural(found, 'album')}.${left ? ` ${left} more need a link pasted by hand.` : ''}`
      : 'No sure matches on Spotify, so nothing was changed.');
  },
  'suggest-manual': () => {
    sug.picked = { manual: true, title: '', artist: '', year: null, genre: '', cover_url: '' };
    sug.spotify = null;
    sug.tracks = null;
    sug.facts = null;
    sheet('suggest', suggestForm, { label: 'Add an album by hand' });
  },
  'suggest-back': () => {
    sug.picked = null;
    sug.tracks = null;
    sheet('suggest', suggestSearch, { label: 'Suggest an album' });
  },

  demo: () => sheet('demo', demoSheet, { label: 'Demo controls' }),
  'demo-user': async (el) => {
    const dm = app.backend.demo;
    dm.setUser(el.dataset.id);
    drafts.clear();
    app.revealOpen.clear();
    app.records = null;
    app.weekCache.clear();
    closeSheet();
    await load();
    if (app.tab === 'records') loadRecords();
    toast(`You’re now ${dm.people.find((p) => p.id === el.dataset.id)?.name}.`);
  },
  'demo-advance': (el) => demoStep(() => app.backend.demo.advance(Number(el.dataset.ms))),
  'demo-changeover': () => {
    if (!app.state?.joined) return toast('Join the club first.', 'error');
    return demoStep(() => app.backend.demo.toChangeover(app.state), 'It’s just after the Sunday changeover.');
  },
  'demo-review': (el) => demoStep(
    () => app.backend.demo.othersReview(app.state, el.dataset.all === '1'),
    (names) => `${names.join(', ')} put ${names.length === 1 ? 'a review' : 'reviews'} on the record.`,
  ),
  'demo-reset': async () => {
    const ok = await confirmDialog({
      title: 'Reset the demo?', body: 'All demo reviews, suggestions and locks are wiped, and the clock goes back to now.', ok: 'Reset', danger: true,
    });
    if (!ok) return;
    closeSheet();
    drafts.clear();
    app.revealOpen.clear();
    await demoStep(() => app.backend.demo.reset(), 'Demo reset.');
  },
};

// Run an app function, then show the club as it now stands.
async function act(el, fn, args = {}) {
  if (el) el.disabled = true;
  try {
    const next = await app.backend.rpc(fn, args);
    setState(next);
    return next;
  } catch (e) {
    toast(e.message, 'error');
    return null;
  } finally {
    if (el) el.disabled = false;
  }
}

function bindEvents() {
  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-act]');
    if (!el || el.disabled) return;
    const fn = ACTIONS[el.dataset.act];
    if (!fn) return;
    e.preventDefault();
    fn(el, e);
  });
  document.addEventListener('input', (e) => {
    const t = e.target;
    if (t.classList.contains('emoji-input')) return pickedEmoji(t);
    if (t.name === 'reply' && t.closest('.reply-form')) {
      const box = t.closest('.thread');
      if (box) app.replyDrafts.set(boxKey(box), t.value);
      return grow(t);
    }
    const ed = t.closest('.editor');
    if (ed) return editorInput(ed, t);
    if (t.name === 'q' && t.closest('.suggest')) return queueSearch(t.value);
    const form = t.closest('.suggest-form, .edit-form');
    if (!form) return;
    if (t.name === 'spotify') queueSpotifyCheck(form, t);
    if (t.name === 'pitch') { const c = $('.counter', form); if (c) c.textContent = `${t.value.length}/200`; }
    if ((t.name === 'title' || t.name === 'artist') && form.classList.contains('suggest-form')) {
      const find = $('.sp-find', form);
      if (find) find.href = spotifySearch(form.elements.title.value, form.elements.artist.value);
      queueSpotifyLookup(form);
    }
  });
  document.addEventListener('change', (e) => {
    const t = e.target;
    if (t.dataset?.rec) { app.rec[t.dataset.rec] = t.value; render(); return; } // Records sort and filters
    const ed = t.closest('.editor');
    if (!ed) return;
    if (t.name === 'score') {
      const d = drafts.get(ed.dataset.key);
      t.value = d?.score == null ? '' : score1(d.score);
    } else if (t.name === 'favorite_track') {
      editorInput(ed, t);
    }
  });
  document.addEventListener('submit', (e) => {
    const form = e.target;
    if (form.classList.contains('suggest-form')) { e.preventDefault(); submitSuggestion(form); }
    else if (form.classList.contains('edit-form')) { e.preventDefault(); submitEdit(form); }
    else if (form.classList.contains('reply-form')) { e.preventDefault(); sendReply(form); }
    else if (form.classList.contains('name-form')) {
      e.preventDefault();
      const name = form.elements.name.value.trim();
      if (!name) return toast('Enter your name.', 'error');
      act($('button[type=submit]', form), 'join_club', {
        p_name: name, p_time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone || null,
      }).then((next) => { if (next) toast('Name saved.'); });
    }
  });
  // Return in the emoji box: there's nothing to send, so say how to pick one.
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || !e.target.classList?.contains('emoji-input')) return;
    e.preventDefault();
    if (!firstEmoji(e.target.value)) toast('Switch your keyboard to emoji, then tap one.');
  });
  bindHold();
  // Keep the tracklist open or closed across refreshes.
  document.addEventListener('toggle', (e) => {
    if (e.target.matches?.('details.tracks')) app.tracksOpen = e.target.open;
    if (e.target.matches?.('details.rec-more')) app.recMoreOpen = e.target.open;
  }, true);
}

boot();
