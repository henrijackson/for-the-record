// Small helpers shared by every screen: safe HTML, sheets, dialogs, toasts and time formatting.

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

// ---------------------------------------------------------------------------
// Safe HTML. Everything interpolated into html`` is escaped unless it is itself
// the result of html`` (or raw()), so names, reviews and album titles can't inject markup.
// ---------------------------------------------------------------------------

class Safe { constructor(s) { this.s = s; } toString() { return this.s; } }
const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ESC[c]);
export const raw = (s) => new Safe(String(s ?? ''));

function part(v) {
  if (v == null || v === false) return '';
  if (v instanceof Safe) return v.s;
  if (Array.isArray(v)) return v.map(part).join('');
  return esc(v);
}
export function html(strings, ...values) {
  let out = strings[0];
  for (let i = 0; i < values.length; i++) out += part(values[i]) + strings[i + 1];
  return new Safe(out);
}
export const setHTML = (el, content) => { el.innerHTML = String(content); };

// ---------------------------------------------------------------------------
// Toasts
// ---------------------------------------------------------------------------

let toastTimer;
// A message at the bottom of the screen. With an action ({ label, run }), it carries a button
// (like Undo) and stays up for 10 seconds.
export function toast(message, kind = '', { action } = {}) {
  const el = $('#toast');
  el.textContent = message;
  if (action) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'toast-act';
    b.textContent = action.label;
    b.addEventListener('click', () => {
      clearTimeout(toastTimer);
      el.classList.remove('show');
      action.run();
    }, { once: true });
    el.append(b);
  }
  el.className = `toast show ${kind}${action ? ' has-act' : ''}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), action ? 10000 : kind === 'error' ? 5200 : 2800);
}

// ---------------------------------------------------------------------------
// Bottom sheets. One at a time. On Android the back button closes the sheet.
// ---------------------------------------------------------------------------

let sheetClose = null;
export function openSheet(content, { onClose, label = '' } = {}) {
  const wrap = $('#sheet');
  const body = $('.sheet-body', wrap);
  const wasOpen = !wrap.hidden;
  if (wasOpen && sheetClose) sheetClose();
  sheetClose = onClose || null;
  setHTML(body, content);
  $('.sheet', wrap).setAttribute('aria-label', label);
  wrap.hidden = false;
  body.scrollTop = 0;
  requestAnimationFrame(() => wrap.classList.add('open'));
  document.body.classList.add('locked');
  if (!wasOpen) history.pushState({ sheet: true }, '');
  return body;
}
export const sheetBody = () => $('#sheet .sheet-body');
export const sheetIsOpen = () => !$('#sheet').hidden;

function hideSheet() {
  const wrap = $('#sheet');
  if (wrap.hidden) return;
  wrap.classList.remove('open');
  document.body.classList.remove('locked');
  const done = sheetClose;
  sheetClose = null;
  setTimeout(() => { if (!wrap.classList.contains('open')) { wrap.hidden = true; setHTML($('.sheet-body', wrap), ''); } }, 220);
  if (done) done();
}
export function closeSheet() {
  if ($('#sheet').hidden) return;
  if (history.state?.sheet) history.back(); // popstate below does the hiding
  else hideSheet();
}
window.addEventListener('popstate', () => hideSheet());

export function initSheet() {
  const wrap = $('#sheet');
  wrap.addEventListener('click', (e) => {
    if (e.target.closest('[data-close]') || e.target === $('.sheet-backdrop', wrap)) closeSheet();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!$('#dialog').hidden) return; // the dialog handles its own Escape
    closeSheet();
  });
}

// ---------------------------------------------------------------------------
// Confirm dialog (sits above sheets). Resolves true or false.
// ---------------------------------------------------------------------------

export function confirmDialog({ title, body = '', ok = 'OK', cancel = 'Cancel', danger = false }) {
  return new Promise((resolve) => {
    const wrap = $('#dialog');
    setHTML(wrap, html`
      <div class="dialog" role="alertdialog" aria-modal="true" aria-labelledby="dlg-title">
        <h2 id="dlg-title">${title}</h2>
        ${body ? html`<p>${body}</p>` : ''}
        <div class="dialog-actions">
          <button type="button" class="btn ghost" data-v="0">${cancel}</button>
          <button type="button" class="btn ${danger ? 'danger' : 'primary'}" data-v="1">${ok}</button>
        </div>
      </div>`);
    wrap.hidden = false;
    const finish = (v) => {
      wrap.hidden = true;
      setHTML(wrap, '');
      document.removeEventListener('keydown', onKey, true);
      resolve(v);
    };
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); finish(false); } };
    document.addEventListener('keydown', onKey, true);
    wrap.onclick = (e) => {
      const b = e.target.closest('button[data-v]');
      if (b) finish(b.dataset.v === '1');
      else if (e.target === wrap) finish(false);
    };
    $('button[data-v="1"]', wrap).focus();
  });
}

// A dialog with several choices (stacked buttons). Resolves the chosen value, or null.
export function choiceDialog({ title, body = '', choices, cancel = 'Cancel' }) {
  return new Promise((resolve) => {
    const wrap = $('#dialog');
    setHTML(wrap, html`
      <div class="dialog" role="alertdialog" aria-modal="true" aria-labelledby="dlg-title">
        <h2 id="dlg-title">${title}</h2>
        ${body ? html`<p>${body}</p>` : ''}
        <div class="choice-list">
          ${choices.map((c) => html`<button type="button" class="btn ${c.kind || 'ghost'}" data-v="${c.value}">${c.label}</button>`)}
          <button type="button" class="btn quiet" data-v="">${cancel}</button>
        </div>
      </div>`);
    wrap.hidden = false;
    const finish = (v) => {
      wrap.hidden = true;
      setHTML(wrap, '');
      document.removeEventListener('keydown', onKey, true);
      resolve(v || null);
    };
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); finish(null); } };
    document.addEventListener('keydown', onKey, true);
    wrap.onclick = (e) => {
      const b = e.target.closest('button[data-v]');
      if (b) finish(b.dataset.v);
      else if (e.target === wrap) finish(null);
    };
    $('button[data-v]', wrap)?.focus();
  });
}

// ---------------------------------------------------------------------------
// Time. The server sends its clock with every state, so countdowns stay right
// even if a phone's clock is off (and in the demo, where the clock can be moved).
// ---------------------------------------------------------------------------

let skew = 0;
export const syncClock = (serverNowIso) => { if (serverNowIso) skew = Date.parse(serverNowIso) - Date.now(); };
export const now = () => Date.now() + skew;

const d = (iso) => (iso instanceof Date ? iso : new Date(iso));
export const fmt = {
  day: (iso) => d(iso).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }),
  dayLong: (iso) => d(iso).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' }),
  short: (iso) => d(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }),
  time: (iso) => d(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }),
  dayTime: (iso) => `${fmt.day(iso)} · ${fmt.time(iso)}`,
  // A date-only value like "2027-01-17" (a week's start date), shown without time zone shifts.
  date: (ymd) => new Date(`${ymd}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }),
};

export function timeLeft(untilIso) {
  const ms = Date.parse(untilIso) - now();
  if (ms <= 0) return 'due now';
  const min = Math.floor(ms / 60000);
  const h = Math.floor(min / 60);
  const days = Math.floor(h / 24);
  if (days >= 2) return `${days} days left`;
  if (days === 1) return `1 day, ${h - 24} hr left`;
  if (h >= 1) return `${h} hr ${min % 60} min left`;
  return `${Math.max(min, 1)} min left`;
}
export function timeUntil(untilIso) {
  const ms = Date.parse(untilIso) - now();
  if (ms <= 0) return 'any moment now';
  const min = Math.floor(ms / 60000);
  const h = Math.floor(min / 60);
  const days = Math.floor(h / 24);
  if (days >= 2) return `in ${days} days`;
  if (days === 1) return `in 1 day, ${h - 24} hr`;
  if (h >= 1) return `in ${h} hr ${min % 60} min`;
  return `in ${Math.max(min, 1)} min`;
}

export function duration(ms) {
  if (!ms) return '';
  const min = Math.round(ms / 60000);
  if (min < 60) return `${min} min`;
  return `${Math.floor(min / 60)} hr ${min % 60} min`;
}
export function trackTime(ms) {
  if (!ms) return '';
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
export const score1 = (n) => (n == null || n === '' ? '–' : Number(n).toFixed(1));
export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const initials = (name) => String(name || '?').trim().slice(0, 1).toUpperCase();
