// The screens before the app: sign in, create an account, reset a password, and pick a name.
import { html, setHTML, $ } from './ui.js';

const brand = html`
  <div class="gate-brand">
    <div class="gate-disc" aria-hidden="true"><span></span></div>
    <h1>For the Record</h1>
    <p>One album a week, front to back, plus a shared diary of everything else you’re listening to.</p>
  </div>`;

const FORMS = {
  in: () => html`
    <form class="gate-form" data-mode="in" novalidate>
      <h2>Sign in</h2>
      <label class="field"><span>Email</span>
        <input name="email" type="email" autocomplete="email" inputmode="email" autocapitalize="none" spellcheck="false" required></label>
      <label class="field"><span>Password</span>
        <input name="password" type="password" autocomplete="current-password" required></label>
      <p class="form-error" role="alert" hidden></p>
      <button class="btn primary block" type="submit">Sign in</button>
      <div class="gate-links">
        <button type="button" class="link" data-go="up">New here? Create an account</button>
        <button type="button" class="link" data-go="forgot">Forgot your password?</button>
      </div>
    </form>`,
  up: () => html`
    <form class="gate-form" data-mode="up" novalidate>
      <h2>Create an account</h2>
      <label class="field"><span>Email</span>
        <input name="email" type="email" autocomplete="email" inputmode="email" autocapitalize="none" spellcheck="false" required></label>
      <label class="field"><span>Password</span>
        <input name="password" type="password" autocomplete="new-password" minlength="6" required>
        <small>At least 6 characters.</small></label>
      <p class="form-error" role="alert" hidden></p>
      <button class="btn primary block" type="submit">Create account</button>
      <div class="gate-links">
        <button type="button" class="link" data-go="in">Already have an account? Sign in</button>
      </div>
    </form>`,
  forgot: () => html`
    <form class="gate-form" data-mode="forgot" novalidate>
      <h2>Reset your password</h2>
      <p class="muted">We'll email you a link. Open it on this phone to choose a new password.</p>
      <label class="field"><span>Email</span>
        <input name="email" type="email" autocomplete="email" inputmode="email" autocapitalize="none" spellcheck="false" required></label>
      <p class="form-error" role="alert" hidden></p>
      <button class="btn primary block" type="submit">Send reset link</button>
      <div class="gate-links">
        <button type="button" class="link" data-go="in">Back to sign in</button>
      </div>
    </form>`,
  reset: () => html`
    <form class="gate-form" data-mode="reset" novalidate>
      <h2>Choose a new password</h2>
      <label class="field"><span>New password</span>
        <input name="password" type="password" autocomplete="new-password" minlength="6" required>
        <small>At least 6 characters.</small></label>
      <p class="form-error" role="alert" hidden></p>
      <button class="btn primary block" type="submit">Save new password</button>
    </form>`,
};

// Sign in, create an account, or reset a password. onSignedIn runs once there's a session.
export function showGate(root, backend, onSignedIn, mode = 'in', note = '') {
  setHTML(root, html`
    <main class="gate">
      ${brand}
      ${note ? html`<p class="gate-note">${note}</p>` : ''}
      ${FORMS[mode]()}
    </main>`);
  const form = $('form', root);
  const error = $('.form-error', form);
  const submit = $('button[type=submit]', form);
  const fail = (msg) => { error.textContent = msg; error.hidden = false; submit.disabled = false; };
  form.addEventListener('click', (e) => {
    const go = e.target.closest('[data-go]');
    if (go) showGate(root, backend, onSignedIn, go.dataset.go);
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    error.hidden = true;
    const email = form.email?.value.trim();
    const password = form.password?.value || '';
    if (form.email && !/^\S+@\S+\.\S+$/.test(email)) return fail('Enter your email address.');
    if (form.password && mode !== 'in' && password.length < 6) return fail('Use a password of at least 6 characters.');
    if (form.password && !password) return fail('Enter your password.');
    submit.disabled = true;
    try {
      if (mode === 'in') {
        await backend.auth.signIn(email, password);
        onSignedIn();
      } else if (mode === 'up') {
        const { needsConfirm } = await backend.auth.signUp(email, password);
        if (needsConfirm) showGate(root, backend, onSignedIn, 'in', 'Check your email for a link to confirm your account, then sign in here.');
        else onSignedIn();
      } else if (mode === 'forgot') {
        await backend.auth.sendReset(email);
        showGate(root, backend, onSignedIn, 'in', 'If that email has an account, a reset link is on its way. Open it on this phone.');
      } else if (mode === 'reset') {
        await backend.auth.setPassword(password);
        onSignedIn('Your new password is saved.');
      }
    } catch (err) {
      fail(err.message);
    }
  });
  (form.email || form.password)?.focus({ preventScroll: true });
}

// After signing in for the first time: pick the name the club will see.
export function showJoin(root, state, backend, onJoined, onSignOut) {
  if (state.full) {
    setHTML(root, html`
      <main class="gate">
        ${brand}
        <div class="gate-form">
          <h2>The club is full</h2>
          <p class="muted">${state.club?.name || 'The club'} already has all its members. If you think that's a mistake, ask the club admin.</p>
          ${onSignOut ? html`<button class="btn ghost block" type="button" data-out>Sign out</button>` : ''}
        </div>
      </main>`);
    $('[data-out]', root)?.addEventListener('click', onSignOut);
    return;
  }
  const first = state.member_count === 0;
  setHTML(root, html`
    <main class="gate">
      ${brand}
      <form class="gate-form" novalidate>
        <h2>What should the club call you?</h2>
        <p class="muted">${first
          ? "You're the first one here, so you'll be the club admin."
          : 'Your name shows next to your reviews once they’re revealed.'}</p>
        <label class="field"><span>Your name</span>
          <input name="name" maxlength="30" autocomplete="given-name" autocapitalize="words" required></label>
        <p class="form-error" role="alert" hidden></p>
        <button class="btn primary block" type="submit">Join the club</button>
        ${onSignOut ? html`<div class="gate-links"><button type="button" class="link" data-out>Sign out</button></div>` : ''}
      </form>
    </main>`);
  const form = $('form', root);
  const error = $('.form-error', form);
  const submit = $('button[type=submit]', form);
  $('[data-out]', root)?.addEventListener('click', onSignOut);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = form.name.value.trim();
    if (!name) { error.textContent = 'Enter your name.'; error.hidden = false; return; }
    submit.disabled = true;
    error.hidden = true;
    try {
      const next = await backend.rpc('join_club', {
        p_name: name, p_time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone || null,
      });
      onJoined(next);
    } catch (err) {
      error.textContent = err.message;
      error.hidden = false;
      submit.disabled = false;
    }
  });
  form.name.focus({ preventScroll: true });
}
