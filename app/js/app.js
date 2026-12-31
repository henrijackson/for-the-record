// For the Record: the app's screens, and what each button does.
// Everything the app shows comes from one call, get_state (see supabase/schema.sql),
// and every action sends back a fresh copy of it.
import { createBackend } from './backend.js';
import { showGate, showJoin } from './gate.js';
import {
  $, $$, html, raw, setHTML, toast, openSheet, closeSheet, sheetBody, sheetIsOpen, initSheet, confirmDialog,
  syncClock, now, fmt, timeLeft, timeUntil, duration, trackTime, score1, plural, initials,
} from './ui.js';
import {
  art, isAppleArt, cleanTitle, searchAlbums, albumTracks, parseSpotify, isShortSpotifyLink, spotifyInfo,
  spotifySearch, spotifyLink, findOnSpotify, spotifyAlbumUrl,
} from './music.js';
import { coverAccent, setAccent, DEFAULT_ACCENT } from './color.js';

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
};

// ---------------------------------------------------------------------------
// Start-up and loading
// ---------------------------------------------------------------------------

const TABS = [
  { id: 'week', label: 'This week', icon: I.week },
  { id: 'catalogue', label: 'Catalogue', icon: I.catalogue },
  { id: 'next', label: 'Up next', icon: I.next },
];
const tabFromHash = () => (TABS.some((t) => `#${t.id}` === location.hash) ? location.hash.slice(1) : 'week');

async function boot() {
  const recovering = /type=recovery/.test(location.hash); // arrived from a password-reset email
  app.tab = tabFromHash();
  initSheet();
  bindEvents();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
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
    if (app.state?.joined && tab !== app.tab) { app.tab = tab; render(); }
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) quietRefresh(20_000); });
  const session = await app.backend.auth.session().catch(() => null);
  if (!session) return gate('in');
  if (recovering) return gate('reset');
  await load();
}

function gate(mode = 'in', note = '') {
  app.state = null;
  app.sig = '';
  closeSheet();
  showGate($('#app'), app.backend, afterSignIn, mode, note);
}
function afterSignIn(message) {
  load().then(() => { if (message) toast(message); });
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
  setHTML(main, app.tab === 'next' ? viewNext(s) : app.tab === 'catalogue' ? viewCatalogue(s) : viewWeek(s));
  for (const t of $$('textarea', main)) grow(t);
  applyAccent();
}

function switchTab(tab) {
  if (!TABS.some((t) => t.id === tab)) return;
  app.tab = tab;
  history.replaceState(history.state, '', `#${tab}`);
  render();
  window.scrollTo(0, 0);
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
  ${a.track_count || a.duration_ms
    ? html`<p class="album-meta">${[a.track_count && plural(a.track_count, 'track'), duration(a.duration_ms)].filter(Boolean).join(' · ')}</p>`
    : ''}`;
const sheetTop = (title) => html`
  <div class="sheet-top ${title ? '' : 'bare'}"><h2>${title}</h2>
    <button type="button" class="icon-btn" data-close aria-label="Close">${I.close}</button></div>`;
const weekly = (iso) => `${new Date(iso).toLocaleDateString(undefined, { weekday: 'long' })} at ${fmt.time(iso)}`;
const findWeek = (id) => [app.state.current, app.state.previous].find((w) => w?.id === id);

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
    ${fresh ? html`
      <button type="button" class="banner" data-act="goto-reveal" data-week="${prev.id}">
        <span class="banner-k">The reveal is in</span>
        <span class="banner-t">Week ${prev.id}: <b>${prev.album.title}</b> ${prev.average == null ? 'got no reviews' : html`scored <b>${score1(prev.average)}</b>`}</span>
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
    </section>`;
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

function revealCard(w) {
  const reviews = w.reviews || [];
  const early = Date.parse(w.revealed_at) < Date.parse(w.ends_at);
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
        <div class="avg">
          <span class="avg-num">${score1(w.average)}</span>
          <span class="avg-label">group score<br>from ${plural(reviews.length, 'review')}</span>
        </div>
        ${scoreStrip(reviews)}
        <ul class="facts">
          ${w.suggester ? html`<li>Suggested by <b>${w.suggester.user_id === me().user_id ? 'you' : w.suggester.name}</b></li>` : ''}
          ${answered.length ? html`<li><b>${again} of ${answered.length}</b> would listen again</li>` : ''}
          ${fav ? html`<li>Favorite track: <b>${fav.name}</b> (${fav.n} votes)</li>` : ''}
        </ul>
        <div class="reviews">${reviews.map(reviewItem)}</div>`
      : html`<p class="muted">Nobody put a review on the record this week.</p>`}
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

function reviewItem(r) {
  return html`
    <article class="review">
      <header>
        <span class="avatar sm" aria-hidden="true">${initials(r.name)}</span>
        <b>${r.user_id === me().user_id ? 'You' : r.name}</b>
        ${r.is_late ? html`<span class="tag">Late</span>` : ''}
        <span class="review-score">${score1(r.score)}</span>
      </header>
      ${r.favorite_track ? html`<p class="review-fav">${I.note}<span>${r.favorite_track}</span></p>` : ''}
      ${r.body ? html`<p class="review-body">${r.body}</p>` : ''}
      ${r.would_relisten != null ? html`<p class="review-again">${r.would_relisten ? 'Would listen again' : 'Wouldn’t listen again'}</p>` : ''}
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
        <span class="lw-score"><b>${score1(w.average)}</b><small>group</small></span>
        ${I.chevron}
      </button>
      ${open ? revealCard(w) : ''}
      ${!w.my_review?.submitted_at ? html`<button type="button" class="btn ghost block" data-act="late-review" data-week="${w.id}">Add a late review</button>` : ''}
    </section>`;
}

// --- Your review ---
// What you type is kept in this browser until it's saved, so nothing is lost if the app closes.

const drafts = new Map();
const draftKey = (weekId) => `ftr-draft:${me().user_id}:${weekId}`;
const round1 = (n) => Math.round(n * 10) / 10;

function getDraft(w) {
  if (drafts.has(w.id)) return drafts.get(w.id);
  const mine = w.my_review;
  let d = {
    score: mine?.score == null ? null : Number(mine.score),
    favorite_track: mine?.favorite_track ?? '',
    would_relisten: mine?.would_relisten ?? null,
    body: mine?.body ?? '',
    dirty: false,
  };
  try {
    const saved = JSON.parse(localStorage.getItem(draftKey(w.id)) || 'null');
    if (saved && (!mine || Date.parse(saved.at) > Date.parse(mine.updated_at))) d = { ...d, ...saved.d, dirty: true };
  } catch { /* nothing saved */ }
  drafts.set(w.id, d);
  return d;
}
function touchDraft(weekId, patch) {
  const d = { ...drafts.get(weekId), ...patch, dirty: true };
  drafts.set(weekId, d);
  try {
    localStorage.setItem(draftKey(weekId), JSON.stringify({
      at: new Date(now()).toISOString(),
      d: { score: d.score, favorite_track: d.favorite_track, would_relisten: d.would_relisten, body: d.body },
    }));
  } catch { /* storage full or blocked */ }
  for (const st of $$(`.editor[data-week="${weekId}"] .editor-status`)) st.textContent = 'Unsaved changes';
}
function clearDraft(weekId) {
  drafts.delete(weekId);
  try { localStorage.removeItem(draftKey(weekId)); } catch { /* fine */ }
}

function editorStatus(w, d) {
  if (d.dirty) return 'Unsaved changes';
  const mine = w.my_review;
  if (!mine) return '';
  return mine.submitted_at
    ? `On the record since ${fmt.dayTime(mine.submitted_at)}`
    : `Draft saved ${fmt.dayTime(mine.updated_at)}`;
}

function reviewEditor(w, { late = false } = {}) {
  const d = getDraft(w);
  const submitted = !!w.my_review?.submitted_at;
  const tracks = w.album?.tracks || [];
  const known = tracks.some((t) => t.name === d.favorite_track);
  return html`
    <section class="card editor" data-week="${w.id}" id="editor-${w.id}">
      <div class="card-head">
        <h2>${late ? 'Add a late review' : 'Your review'}</h2>
        <span class="seal ${submitted ? 'on' : ''}">${submitted ? 'On the record' : 'Off the record'}</span>
      </div>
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
      </label>
      <p class="editor-status" aria-live="polite">${editorStatus(w, d)}</p>
      <div class="row-actions">
        ${submitted
          ? html`<button type="button" class="btn primary" data-act="save-review" data-submit="1">Save changes</button>`
          : html`
            ${late ? '' : html`<button type="button" class="btn ghost" data-act="save-review" data-submit="0">Save draft</button>`}
            <button type="button" class="btn primary" data-act="save-review" data-submit="1">${late ? 'Add it to the record' : 'Put it on the record'}</button>`}
      </div>
      <p class="fine">${late
        ? 'The reviews are already out, so yours is added and marked late.'
        : submitted
          ? 'You can still change it until the reveal.'
          : 'Nobody sees it until the reveal. You can still edit it after putting it on the record.'}</p>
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
  const id = Number(ed.dataset.week);
  if (!drafts.has(id)) return;
  if (t.name === 'score') {
    const v = parseScore(t.value);
    if (v === undefined) return;
    touchDraft(id, { score: v });
    syncScore(ed, v, false);
  } else if (t.name === 'score_range') {
    const v = round1(Number(t.value));
    touchDraft(id, { score: v });
    syncScore(ed, v, true);
  } else if (t.name === 'favorite_track') {
    touchDraft(id, { favorite_track: t.value });
  } else if (t.name === 'body') {
    touchDraft(id, { body: t.value });
    grow(t);
  }
}

async function saveReview(el) {
  const ed = el.closest('.editor');
  const weekId = Number(ed.dataset.week);
  const w = findWeek(weekId);
  if (!w) return toast('That week is over.', 'error');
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
  clearDraft(weekId);
  const after = [next.current, next.previous].find((x) => x?.id === weekId);
  if (late) closeSheet();
  setState(next);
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
// Catalogue (filters and sorting arrive with the first reveal)
// ---------------------------------------------------------------------------

function viewCatalogue(s) {
  const firstEnd = new Date(Date.parse(s.club.first_week_starts) + 7 * 864e5).toISOString();
  const anyRevealed = s.previous?.revealed_at || s.current?.revealed_at;
  return html`
    <section class="page-head"><h1>Catalogue</h1></section>
    <section class="empty-state">
      <div class="stack" aria-hidden="true"><span></span><span></span><span></span></div>
      ${anyRevealed ? html`
        <h2>The full catalogue is on its way</h2>
        <p>It will list every album the club has finished, filtered by genre, decade and country, and sorted by the group’s score or yours. Until then, last week’s reveal is on This week.</p>`
      : html`
        <h2>Nothing on the record yet</h2>
        <p>Every album the club finishes lands here after its reveal, with everyone’s scores. You’ll be able to filter by genre, decade and country, and sort by the group’s score or yours.</p>
        <p class="fine">The first reveal is ${fmt.dayTime(firstEnd)} at the latest.</p>`}
    </section>`;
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
    <div class="two">
      <label class="field"><span>Country</span><input name="country" maxlength="60" list="dl-countries" autocomplete="off" value="${a.country || ''}" placeholder="e.g. Mali"></label>
      <label class="field"><span>Language</span><input name="language" maxlength="60" list="dl-languages" autocomplete="off" value="${a.language || ''}" placeholder="e.g. French"></label>
    </div>
    <label class="field"><span>${pitchLabel} <small class="counter">${(a.pitch || '').length}/200</small></span>
      <input name="pitch" maxlength="200" autocomplete="off" value="${a.pitch || ''}" placeholder="Why this one? One line."></label>`;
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

function editForm(a) {
  return html`
    <form class="edit-form" data-id="${a.id}" novalidate>
      ${sheetTop('Edit details')}
      <p class="fine">${a.title} · ${a.artist}</p>
      ${detailFields(a, 'Pitch')}
      ${spotifyField(a.spotify_url || '')}
      <div class="sp-links">
        ${app.state.spotify ? html`<button type="button" class="link" data-act="sp-find" data-id="${a.id}">Look it up automatically</button>` : ''}
        <a class="link sp-find" href="${spotifySearch(a.title, a.artist)}" target="_blank" rel="noopener">Find it on Spotify ${I.ext}</a>
      </div>
      <p class="form-error" role="alert" hidden></p>
      <div class="row-actions">
        <button type="button" class="btn ghost" data-act="album" data-id="${a.id}">Cancel</button>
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
  const btn = $('button[type=submit]', form);
  btn.disabled = true;
  try {
    const next = await app.backend.rpc('update_album', {
      p_album: form.dataset.id,
      p: { genre: f.genre.value.trim(), country: f.country.value.trim(), language: f.language.value.trim(), pitch: f.pitch.value.trim(), spotify_id: spotifyId },
    });
    setState(next);
    openAlbum(form.dataset.id);
    toast('Saved.');
  } catch (e) {
    btn.disabled = false;
    formError(form, e.message);
  }
}

// --- Suggesting an album: search Apple's catalog, or enter it by hand ---

const sug = { q: '', results: [], picked: null, timer: 0, ctrl: null, spTimer: 0, spotify: null, tracks: null };

function openSuggest() {
  Object.assign(sug, { q: '', results: [], picked: null, spotify: null, tracks: null });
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

function resultsList() {
  if (!sug.results.length) return '';
  return html`<ul class="pool-list">${sug.results.map((a, i) => {
    const inPool = app.state.pool.some((x) => x.apple_id === a.apple_id);
    return html`<li>
      <button type="button" class="pool-row" data-act="suggest-pick" data-i="${i}" ${inPool ? 'disabled' : ''}>
        <img class="thumb" src="${a.thumb}" alt="" loading="lazy" decoding="async">
        <span class="pr-text"><b>${a.title}</b><span>${a.artist}</span>
          <span class="pr-meta">${[a.year, a.kind === 1 ? 'EP' : '', a.track_count && plural(a.track_count, 'track')].filter(Boolean).join(' · ')}</span></span>
        ${inPool ? html`<span class="badge">In the pool</span>` : I.chevron}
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
  lookUpSpotify($('.suggest-form'), {
    title: sug.picked.title, artist: sug.picked.artist, year: sug.picked.year, track_count: sug.picked.track_count,
  });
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
  const btn = $('button[type=submit]', form);
  btn.disabled = true;
  btn.textContent = 'Adding…';
  if (sug.tracks) await Promise.race([sug.tracks, new Promise((r) => setTimeout(r, 4000))]);
  const album = {
    title, artist, year: year ? Number(year) : null,
    genre: f.genre.value.trim(), country: f.country.value.trim(), language: f.language.value.trim(), pitch: f.pitch.value.trim(),
    cover_url: p.cover_url || sug.spotify?.cover_url || '',
    spotify_id: spotifyId, apple_id: p.apple_id || null,
    track_count: p.track_count || null, duration_ms: p.duration_ms || null, tracks: p.tracks || [],
  };
  try {
    const next = await app.backend.rpc('suggest_album', { p: album });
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
      <p>One album a week, listened to front to back. During the week everyone scores it and writes a review. Reviews stay
      off the record until the reveal, so nobody’s opinion sways anyone else’s.</p>`],
    ['When does a week start and end?', html`
      <p>The week changes over ${when}. At that moment last week’s reviews are revealed, if they weren’t already, and
      the next album is drawn. You have until the next changeover to listen and review.</p>
      <p>Times in the app are always shown in your phone’s time zone.</p>`],
    ['How is the album chosen?', html`
      <p>By lottery, from the pool in <b>Up next</b>. To keep things varied, the draw avoids last week’s suggester and
      last week’s genre whenever there’s something else to pick.</p>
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
      <p>Open it in <b>Up next</b> and tap <b>I’ve heard it</b>. It stays in the draw: the label just lets everyone know.</p>`],
    ['How do reviews work?', html`
      <ul><li>Score it from 0.0 to 10.0.</li><li>Pick a favorite track, and say whether you’d listen again.</li>
      <li>Write as much or as little as you like.</li></ul>
      <p>Save a draft whenever you like: only you can see it. When you’re ready, put it on the record. You can still
      change it until the reveal.</p>`],
    ['When are reviews revealed?', html`
      <p>All at once, never one by one: as soon as everyone has put a review on the record, or when the week ends,
      whichever comes first. The reveal shows every score and review, the group score, and who suggested the album.
      After that, reviews can’t be changed.</p>`],
    ['What if I miss a week?', html`
      <p>No harm done. You can still add a late review for last week’s album, under <b>Last week</b> on
      <b>This week</b>. It’s marked late and counts toward the group score.</p>
      <p>The early reveal waits for everyone, so a week you’re behind on is revealed at the deadline instead.</p>`],
    ['What does the admin do?', html`
      <p>${adminIs} can redraw this week’s album (only until someone puts a review on the record), take a week off
      (no album that week, and any lock on it is cancelled), and remove albums from the pool.</p>
      <p>The admin can’t see anyone’s reviews before the reveal, or who suggested what.</p>`],
    ['What if the pool runs out?', html`
      <p>Then that week starts without an album. Add a few suggestions, and the admin can draw one for the week.</p>`],
    ['Who sees what?', html`
      <ul><li><b>Your drafts:</b> only you.</li><li><b>Your review:</b> everyone, after the reveal.</li>
      <li><b>Who suggested an album:</b> everyone, after its reveal.</li>
      <li><b>Your lock:</b> only you. Others see that the week is taken.</li>
      <li><b>“I’ve heard it” labels:</b> everyone.</li></ul>`],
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
      <h4>Spotify links</h4>
      ${s.spotify
        ? html`<p class="fine">Connected: new suggestions get their Spotify link automatically.${missingLinks(s).length
            ? ` ${plural(missingLinks(s).length, 'album')} still ${missingLinks(s).length === 1 ? 'has' : 'have'} no link.` : ''}</p>
          ${missingLinks(s).length ? html`<button type="button" class="btn ghost" data-act="sp-backfill">Find the missing links</button>` : ''}`
        : html`<p class="fine">Not connected yet, so links have to be pasted by hand.</p>`}
    </div>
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

// Albums the admin can give a link to: the pool, this week's and last week's.
const missingLinks = (s) => [...s.pool, s.current?.album, s.previous?.album].filter((a) => a && !a.spotify_id);

async function signOut() {
  closeSheet();
  drafts.clear();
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
  settings: () => sheet('settings', settingsSheet, { live: true, label: 'Settings' }),
  rules: () => sheet('rules', rulesSheet, { label: 'How the club works' }),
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

  'score-step': (el) => {
    const ed = el.closest('.editor');
    const id = Number(ed.dataset.week);
    const d = drafts.get(id);
    if (!d) return;
    const v = d.score == null ? 5 : Math.min(10, Math.max(0, round1(d.score + Number(el.dataset.d))));
    touchDraft(id, { score: v });
    syncScore(ed, v, true);
  },
  relisten: (el) => {
    const ed = el.closest('.editor');
    const id = Number(ed.dataset.week);
    if (!drafts.has(id)) return;
    const v = el.dataset.v === 'yes';
    const next = drafts.get(id).would_relisten === v ? null : v;
    touchDraft(id, { would_relisten: next });
    for (const b of $$('[data-act=relisten]', ed)) b.setAttribute('aria-pressed', String(next !== null && next === (b.dataset.v === 'yes')));
  },
  'save-review': (el) => saveReview(el),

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
    const a = [...app.state.pool, app.state.current?.album, app.state.previous?.album].find((x) => x?.id === el.dataset.id);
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
    closeSheet();
    await load();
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
    const ed = t.closest('.editor');
    if (!ed) return;
    if (t.name === 'score') {
      const d = drafts.get(Number(ed.dataset.week));
      t.value = d?.score == null ? '' : score1(d.score);
    } else if (t.name === 'favorite_track') {
      editorInput(ed, t);
    }
  });
  document.addEventListener('submit', (e) => {
    const form = e.target;
    if (form.classList.contains('suggest-form')) { e.preventDefault(); submitSuggestion(form); }
    else if (form.classList.contains('edit-form')) { e.preventDefault(); submitEdit(form); }
    else if (form.classList.contains('name-form')) {
      e.preventDefault();
      const name = form.elements.name.value.trim();
      if (!name) return toast('Enter your name.', 'error');
      act($('button[type=submit]', form), 'join_club', {
        p_name: name, p_time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone || null,
      }).then((next) => { if (next) toast('Name saved.'); });
    }
  });
  // Keep the tracklist open or closed across refreshes.
  document.addEventListener('toggle', (e) => {
    if (e.target.matches?.('details.tracks')) app.tracksOpen = e.target.open;
  }, true);
}

boot();
