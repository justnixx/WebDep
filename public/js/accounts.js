/**
 * Accounts: sign-up requests, forced password change, My account, the admin panel
 * (users, requests, audit), and the per-app Permissions tab.
 */

import {
  state,
  AUDIT_ACTION_META,
  setHtmlIfChanged,
  openModal,
  closeModal,
  escapeHtml,
  showConfirmDialog,
  showPromptDialog,
  showCopyDialog,
  formatRelativeTime,
  formatDate,
  getSelectedProject,
  getSelectedDatabase,
} from './state.js';
import { api, toast } from './api.js';
import { emptyRow } from './admin_pages.js';
import { openSettingWindow } from './setting_window.js';
import {
  APP_POWER_CATALOG,
  PANEL_ACCOUNT_POWERS,
  powerLabel,
  isAdmin,
  hasPanelPower,
  hasPower,
  databaseScope,
} from './permissions.js';

const ADMIN_VIEWS = [
  'nodes', 'modules', 'ips', 'moves', 'users', 'requests', 'limits', 'admin-audit',
  'panel-update', 'signin-rules', 'deploy-defaults', 'theme', 'panel-database', 'panel-backups', 'server-health', 'restart-panel',
];
const USER_LIST_POWERS = ['users_view', 'users_create', 'users_edit', 'requests_review'];

const nav = (view, param) => window.navigateTo?.(view, param);
const byId = (id) => document.getElementById(id);

function initials(u) {
  const src = (u.displayName || u.display_name || u.username || '?').trim();
  const parts = src.split(/\s+/).filter(Boolean);
  return ((parts.length > 1 ? parts[0][0] + parts[1][0] : src.slice(0, 2)) || '?').toUpperCase();
}

function personCell(u, sub) {
  const name = u.displayName || u.display_name || u.username;
  return `<div class="acct-person">
    <span class="acct-avatar" aria-hidden="true">${escapeHtml(initials(u))}</span>
    <span style="min-width:0">
      <div class="acct-person-name">${escapeHtml(name)}</div>
      <div class="acct-person-sub">${sub}</div>
    </span>
  </div>`;
}

function roleLabel(u) {
  if (u.isMainAdmin) return 'Main admin';
  if (u.isAdmin) return 'Admin';
  return 'User';
}

// ============================================================================
// Admin panel visibility
// ============================================================================
function adminViewAllowed(view) {
  switch (view) {
    case 'users': return USER_LIST_POWERS.some((p) => hasPanelPower(p));
    case 'requests': return hasPanelPower('requests_review');
    case 'nodes':
    case 'modules': return hasPanelPower('system_manage');
    case 'ips':
    case 'moves':
    case 'limits': return isAdmin();
    case 'panel-update': return hasPanelPower('system_manage');
    case 'signin-rules':
    case 'deploy-defaults': return hasPanelPower('settings_manage');
    case 'theme':
    case 'restart-panel': return hasPanelPower('settings_manage') || hasPanelPower('system_manage');
    case 'panel-database':
    case 'panel-backups': return isAdmin();
    case 'server-health': return hasPanelPower('system_manage') || hasPanelPower('monitor');
    case 'admin-audit': return hasPanelPower('audit');
    default: return false;
  }
}

/** The Admin page itself or one of its pages. */
export function isAdminView(view) {
  return view === 'admin' || ADMIN_VIEWS.includes(view);
}

/** First admin view this user may open, or null when the admin panel is not for them. */
export function firstAdminView() {
  return ADMIN_VIEWS.find(adminViewAllowed) || null;
}

/** Shows the Admin entry, and on the Admin page only the tiles this user may open. */
export function syncAdminMenu() {
  if (!state.user) return;
  const entry = document.querySelector('[data-admin-enter]');
  if (entry) entry.hidden = !firstAdminView();
  ADMIN_VIEWS.forEach((v) => {
    const el = document.querySelector(`#nav-group-admin .nav-item[data-view="${v}"]`);
    if (el) el.hidden = !adminViewAllowed(v);
  });
}

/** Called after sign-in: name, menus, request badge. */
export function applyAccountChrome() {
  if (!state.user) return;
  const button = byId('user-profile-snippet');
  if (button) button.title = `My Account: ${state.user.displayName || state.user.username} (${roleLabel(state.user)})`;
  const avatar = byId('current-user-avatar');
  if (avatar) avatar.textContent = initials(state.user);
  syncAdminMenu();
  void refreshRequestBadge();
}

byId('user-profile-snippet')?.addEventListener('click', () => nav('account'));

async function refreshRequestBadge() {
  const badges = [byId('badge-requests-count'), byId('badge-admin-requests'), byId('badge-more')];
  if (!state.user || !hasPanelPower('requests_review')) {
    badges.forEach((b) => { if (b) b.hidden = true; });
    return;
  }
  try {
    const list = await api('/api/requests', { noCache: true });
    const n = Array.isArray(list) ? list.filter((r) => r.status === 'pending').length : 0;
    badges.forEach((b) => {
      if (!b) return;
      b.textContent = String(n);
      b.hidden = n === 0;
    });
  } catch (_) { /* badge is best-effort */ }
}
setInterval(() => { if (!document.hidden && state.user) void refreshRequestBadge(); }, 30_000);

// ============================================================================
// Sign-in page: self-registration
// ============================================================================
function showLoginStep(step) {
  const forms = { login: byId('login-form'), register: byId('login-register-form'), status: byId('login-request-status'), reset: byId('login-reset-form') };
  Object.entries(forms).forEach(([k, el]) => { if (el) el.style.display = k === step ? 'block' : 'none'; });
  const mfa = byId('login-2fa-form');
  if (mfa && step !== 'login') mfa.style.display = 'none';
  const sub = document.querySelector('.login-card-header-text p');
  if (sub) sub.textContent = { register: 'Request an account', status: 'Account request', reset: 'Set a new password' }[step] || 'Sign in to your VPS workspace';
}

/** Full status screen for an account request: 'sent', 'pending', or 'declined'. */
function showRequestStatus(kind, username) {
  const declined = kind === 'declined';
  const who = username ? `<strong>${escapeHtml(username)}</strong>` : 'your account';
  const title = byId('login-request-title');
  const text = byId('login-request-text');
  const box = byId('login-request-status');
  if (title) title.textContent = declined ? 'Request declined' : kind === 'sent' ? 'Request sent' : 'Request under review';
  if (text) {
    text.innerHTML = declined
      ? `An admin declined the account request for ${who}. Contact your administrator if you think this is a mistake.`
      : `The account request for ${who} is with the admins. You can sign in to the panel once it's approved. Until then, the panel stays locked.`;
  }
  if (box) box.classList.toggle('is-declined', declined);
  const steps = byId('login-request-steps');
  if (steps) steps.hidden = declined;
  setLoginNotice('');
  showLoginStep('status');
}

byId('login-request-back')?.addEventListener('click', () => {
  const pw = byId('login-password');
  if (pw) pw.value = '';
  showLoginStep('login');
});

/** The sign-in step on screen: the password form, or the 2FA code form after it. */
function visibleLoginForm() {
  const mfa = byId('login-2fa-form');
  return mfa && mfa.style.display !== 'none' && mfa.offsetParent !== null ? mfa : byId('login-form');
}

function setLoginNotice(text, kind = 'warning') {
  let el = byId('login-notice');
  if (!text) {
    el?.remove();
    return;
  }
  const form = visibleLoginForm();
  if (!el || el.parentElement !== form) {
    el?.remove();
    el = document.createElement('p');
    el.id = 'login-notice';
    el.setAttribute('role', 'alert');
    form?.prepend(el);
  }
  el.className = `login-notice is-${kind}`;
  el.textContent = text;
}

let lockTimer = null;
const LOCK_BUTTONS = ['login-btn', 'login-2fa-btn', 'login-passkey-btn'];

/** Ends the countdown and turns the sign-in buttons back on. */
function clearLoginLock() {
  clearInterval(lockTimer);
  lockTimer = null;
  LOCK_BUTTONS.map(byId).filter(Boolean).forEach((b) => { b.disabled = false; });
}

// The pause is per username: typing another one may sign in, so unlock the form for it.
byId('login-username')?.addEventListener('input', () => {
  if (lockTimer) {
    clearLoginLock();
    setLoginNotice('');
  }
});

/** Sign-in paused after too many wrong tries: count down, keep the buttons off until it ends. */
function showLoginLock(seconds) {
  clearInterval(lockTimer);
  const buttons = LOCK_BUTTONS.map(byId).filter(Boolean);
  const end = Date.now() + seconds * 1000;
  const tick = () => {
    const left = Math.max(0, Math.ceil((end - Date.now()) / 1000));
    if (left === 0) {
      clearLoginLock();
      setLoginNotice('You can sign in again now. Check your username and password carefully.', 'success');
      return;
    }
    const mm = Math.floor(left / 60);
    const ss = String(left % 60).padStart(2, '0');
    buttons.forEach((b) => { b.disabled = true; });
    setLoginNotice(`Too many wrong attempts, so sign-in is paused for your security. Try again in ${mm}:${ss}.`, 'error');
  };
  tick();
  lockTimer = setInterval(tick, 1000);
  // The form's own handler re-enables its button when the request ends: lock it again after that.
  setTimeout(tick, 0);
}

/** Refreshes the "Create account" link on the sign-in page. */
export async function refreshRegistrationLink() {
  const hint = byId('login-register-hint');
  if (!hint) return;
  try {
    const res = await fetch('/api/auth/registration', { credentials: 'same-origin' });
    const data = res.ok ? await res.json() : { enabled: false };
    hint.hidden = !data.enabled;
  } catch (_) {
    hint.hidden = true;
  }
}

/** Login errors that explain a request's status get a persistent notice. */
/**
 * Shows a sign-in failure where it stays visible, above the form (a toast was too easy to miss).
 * Returns true when the message was shown here. An empty message clears the notice.
 */
export function noteLoginError(message) {
  const msg = message || '';
  if (/waiting for admin approval|was declined/i.test(msg)) {
    showRequestStatus(/declined/i.test(msg) ? 'declined' : 'pending', byId('login-username')?.value.trim());
    return true;
  }
  if (!msg) {
    if (!lockTimer) setLoginNotice('');
    return false;
  }
  const lock = /in (\d+) seconds|\((\d+) seconds remaining\)|Locked for (\d+) seconds/i.exec(msg);
  if (lock) {
    showLoginLock(Number(lock[1] || lock[2] || lock[3]));
    return true;
  }
  setLoginNotice(msg, 'error');
  return true;
}

byId('login-register-link')?.addEventListener('click', () => {
  setLoginNotice('');
  showLoginStep('register');
  byId('register-name')?.focus();
});
byId('register-back-btn')?.addEventListener('click', () => showLoginStep('login'));

byId('login-register-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = byId('register-btn');
  const body = {
    displayName: byId('register-name')?.value.trim() || '',
    email: byId('register-email')?.value.trim() || '',
    username: byId('register-username')?.value.trim() || '',
    password: byId('register-password')?.value || '',
  };
  if (body.password.length < 8) {
    toast('Password must be at least 8 characters.', 'warning');
    return;
  }
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Checking you are not a bot';
  }
  try {
    Object.assign(body, await solveRegistrationChallenge());
    if (btn) btn.textContent = 'Sending';
    await api('/api/auth/register', { method: 'POST', body });
    byId('login-register-form')?.reset();
    const user = byId('login-username');
    if (user) user.value = body.username;
    showRequestStatus('sent', body.username);
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = 'Send request';
    }
  }
});

/** Proof of work: find a nonce so SHA-256("<challenge>:<nonce>") starts with N zero bits. */
async function solveRegistrationChallenge() {
  const res = await fetch('/api/auth/register/challenge', { credentials: 'same-origin' });
  if (!res.ok) throw new Error('Could not start the bot check. Try again later.');
  const { challenge, difficulty } = await res.json();
  const enc = new TextEncoder();
  const zeroBits = (bytes) => {
    let bits = 0;
    for (const b of bytes) {
      if (b === 0) { bits += 8; continue; }
      bits += Math.clz32(b) - 24;
      break;
    }
    return bits;
  };
  for (let nonce = 0; nonce < 50_000_000; nonce += 1) {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(`${challenge}:${nonce}`)));
    if (zeroBits(digest) >= difficulty) return { challenge, nonce: String(nonce) };
  }
  throw new Error('The bot check took too long. Try again.');
}

// ============================================================================
// Password reset links (?reset=<token>)
// ============================================================================
// Read once at load: the sign-in screen tidies the URL before it is shown.
let pendingResetToken = (() => {
  try { return new URLSearchParams(window.location.search).get('reset') || ''; } catch (_) { return ''; }
})();

export function hasResetToken() {
  return Boolean(pendingResetToken);
}

function resetTokenFromUrl() {
  return pendingResetToken;
}

/** Shows the reset form when the page was opened from a reset link. */
export function maybeShowResetForm() {
  if (!resetTokenFromUrl()) return false;
  showLoginStep('reset');
  setTimeout(() => byId('reset-password')?.focus(), 50);
  return true;
}

function clearResetFromUrl() {
  pendingResetToken = '';
  try { window.history.replaceState({}, '', window.location.pathname); } catch (_) { /* ignore */ }
}

byId('login-reset-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const pw = byId('reset-password')?.value || '';
  const confirm = byId('reset-password-confirm')?.value || '';
  if (pw.length < 8) return toast('Password must be at least 8 characters.', 'warning');
  if (pw !== confirm) return toast("The passwords don't match.", 'warning');
  const btn = byId('reset-btn');
  if (btn) btn.disabled = true;
  try {
    const res = await api('/api/auth/reset', { method: 'POST', body: { token: resetTokenFromUrl(), password: pw } });
    clearResetFromUrl();
    byId('login-reset-form')?.reset();
    showLoginStep('login');
    const user = byId('login-username');
    if (user && res.username) user.value = res.username;
    setLoginNotice('Password set. Sign in with your new password.', 'success');
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    if (btn) btn.disabled = false;
  }
  return undefined;
});
byId('reset-back-btn')?.addEventListener('click', () => {
  clearResetFromUrl();
  showLoginStep('login');
  // Back to the panel for someone who was signed in when they opened the link.
  void window.initAuth?.();
});

// ============================================================================
// Required two-factor setup
// ============================================================================
let twoFactorResolve = null;
let twoFactorTimer = null;

/** Blocks until the user has an authenticator set up (when the admin requires it). */
export function requireTwoFactorSetup() {
  const overlay = byId('force-2fa-overlay');
  if (!overlay) return Promise.resolve();
  overlay.hidden = false;
  const login = byId('login-view');
  if (login) login.style.display = 'none';
  return new Promise((resolve) => { twoFactorResolve = resolve; });
}

/** Ends both first sign-in steps because the user is signed out. */
export function endForcedSteps() {
  ['force-password-overlay', 'force-2fa-overlay'].forEach((id) => { if (byId(id)) byId(id).hidden = true; });
  clearInterval(twoFactorTimer);
  byId('modal-change-password')?.classList.remove('is-setup-only');
  // Whoever waits for these steps sees that nobody is signed in and stops. Left waiting, the
  // sign-in button would stay disabled.
  const waiting = [forcedResolve, twoFactorResolve];
  forcedResolve = null;
  twoFactorResolve = null;
  waiting.forEach((done) => done?.());
}

byId('force-2fa-start')?.addEventListener('click', () => {
  const modal = byId('modal-change-password');
  byId('force-2fa-overlay').hidden = true;
  modal?.classList.add('is-setup-only');
  window.openSecurityModal?.('2fa');
  clearInterval(twoFactorTimer);
  // Wait until the window is closed, not until two-factor is on: it still shows the recovery codes.
  twoFactorTimer = setInterval(async () => {
    if (modal?.classList.contains('active')) return;
    clearInterval(twoFactorTimer);
    modal?.classList.remove('is-setup-only');
    try {
      const me = await api('/api/auth/me', { noCache: true });
      if (me.user?.totpEnabled) {
        state.user = me.user;
        state.csrf = me.csrf;
        state.twoFactorRequired = false;
        const done = twoFactorResolve;
        twoFactorResolve = null;
        done?.();
        return;
      }
    } catch (_) { /* shown again below */ }
    if (twoFactorResolve) byId('force-2fa-overlay').hidden = false;
  }, 300);
});

byId('force-2fa-logout')?.addEventListener('click', async () => {
  try { await api('/api/auth/logout', { method: 'POST' }); } catch (_) { /* ignore */ }
  window.showLogin?.();
});

// ============================================================================
// Forced password change (accounts created with a temporary password)
// ============================================================================
let forcedResolve = null;

/** Blocks until the user replaces their temporary password. */
export function requirePasswordChange() {
  const overlay = byId('force-password-overlay');
  if (!overlay) return Promise.resolve();
  byId('force-password-form')?.reset();
  const err = byId('force-pw-error');
  if (err) err.hidden = true;
  overlay.hidden = false;
  const login = byId('login-view');
  if (login) login.style.display = 'none';
  setTimeout(() => byId('force-pw-current')?.focus(), 50);
  return new Promise((resolve) => { forcedResolve = resolve; });
}

byId('force-password-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const current = byId('force-pw-current')?.value || '';
  const next = byId('force-pw-next')?.value || '';
  const confirm = byId('force-pw-confirm')?.value || '';
  const err = byId('force-pw-error');
  const fail = (msg) => { if (err) { err.textContent = msg; err.hidden = false; } };
  if (next.length < 8) return fail('New password must be at least 8 characters.');
  if (next !== confirm) return fail("The new passwords don't match.");
  const btn = byId('force-pw-save');
  if (btn) btn.disabled = true;
  try {
    await api('/api/auth/password', { method: 'POST', body: { current, next, revokeOtherSessions: true } });
    const me = await api('/api/auth/me', { noCache: true });
    state.user = me.user;
    state.csrf = me.csrf;
    state.twoFactorRequired = Boolean(me.twoFactorRequired);
    byId('force-password-overlay').hidden = true;
    toast('Password updated.', 'success');
    const done = forcedResolve;
    forcedResolve = null;
    done?.();
  } catch (ex) {
    fail(ex.message);
  } finally {
    if (btn) btn.disabled = false;
  }
});

byId('force-pw-logout')?.addEventListener('click', async () => {
  try { await api('/api/auth/logout', { method: 'POST' }); } catch (_) { /* ignore */ }
  window.showLogin?.();
});

// ============================================================================
// My account
// ============================================================================
function appName(scope, id) {
  if (id === '*') return scope === 'databases' ? 'All databases' : 'All websites and services';
  if (scope === 'databases') {
    const d = (state.databases || []).find((x) => String(x.id) === String(id));
    return d ? d.name : `Database #${id}`;
  }
  const p = (state.projects || []).find((x) => String(x.id) === String(id));
  return p ? `${p.name}${p.project_kind === 'service' ? ' (service)' : ''}` : `App #${id}`;
}

function appKind(scope, id) {
  if (scope === 'databases') return id === '*' ? 'all-databases' : 'database';
  if (id === '*') return 'all-projects';
  const p = (state.projects || []).find((x) => String(x.id) === String(id));
  return p && p.project_kind === 'service' ? 'service' : 'website';
}

function chips(powers, kind) {
  if (!powers.length) return '<span class="acct-muted">Can open it, no actions</span>';
  if (powers.includes('*')) return '<span class="acct-chip">Everything</span>';
  return powers.map((p) => `<span class="acct-chip">${escapeHtml(powerLabel(p, kind))}</span>`).join('');
}

function renderMyAccess() {
  const body = byId('account-access-body');
  if (!body || !state.user) return;
  // Admins have access to everything: the card would only state the obvious.
  const card = byId('account-access-card');
  if (card) card.style.display = isAdmin() ? 'none' : '';
  if (isAdmin()) return;
  const a = state.user.access || { panel: [], projects: {}, databases: {} };
  const rows = [];
  const panel = (a.panel || []).filter((p) => PANEL_ACCOUNT_POWERS.includes(p));
  if (panel.length) {
    rows.push(`<div class="acct-scope"><div class="acct-scope-title">Admin panel</div><div class="acct-chip-row">${chips(panel, '')}</div></div>`);
  }
  for (const scope of ['projects', 'databases']) {
    for (const [id, powers] of Object.entries(a[scope] || {})) {
      const kind = appKind(scope, id);
      rows.push(`<div class="acct-scope"><div class="acct-scope-title">${escapeHtml(appName(scope, id))}</div><div class="acct-chip-row">${chips(powers, kind)}</div></div>`);
    }
  }
  body.innerHTML = rows.length
    ? rows.join('')
    : '<p class="page-note">You don\'t have access to any apps yet. Ask an admin to give you access.</p>';
}

function describeAgent(ua) {
  const s = String(ua || '');
  if (!s) return 'Unknown device';
  const browser = /Edg\//.test(s) ? 'Edge' : /Chrome\//.test(s) ? 'Chrome' : /Firefox\//.test(s) ? 'Firefox' : /Safari\//.test(s) ? 'Safari' : 'Browser';
  const os = /Windows/.test(s) ? 'Windows' : /Android/.test(s) ? 'Android' : /iPhone|iPad/.test(s) ? 'iOS' : /Mac OS/.test(s) ? 'macOS' : /Linux/.test(s) ? 'Linux' : '';
  return os ? `${browser} on ${os}` : browser;
}

function sessionRows(list, current, revokeAttr) {
  if (!list.length) return '<p class="page-note">No active sessions.</p>';
  return list.map((s) => `<div class="line-item">
    <div><strong>${escapeHtml(describeAgent(s.userAgent))}</strong>${s.ref === current ? ' <span class="badge badge-success">This device</span>' : ''}
      <p title="Signed in ${escapeHtml(formatDate((s.createdAt || 0) * 1000))}">${escapeHtml(s.ip || 'Unknown address')} · ${escapeHtml(formatRelativeTime((s.lastActiveAt || 0) * 1000))}</p></div>
    ${s.ref === current ? '' : `<button type="button" class="btn btn-secondary btn-sm" ${revokeAttr}="${escapeHtml(s.ref)}">Sign out</button>`}
  </div>`).join('');
}

const SESSIONS_SHOWN = 3;
let allSessions = false;
async function loadMySessions() {
  const body = byId('account-sessions-body');
  if (!body) return;
  try {
    const res = await api('/api/auth/sessions', { noCache: true });
    const mine = (res.sessions || []).sort((a, b) => (b.ref === res.current) - (a.ref === res.current));
    state.activeSessions = mine.length || 1;
    window.renderSecurityStatusSummary?.();
    body.innerHTML = sessionRows(allSessions ? mine : mine.slice(0, SESSIONS_SHOWN), res.current, 'data-my-session')
      + (mine.length > SESSIONS_SHOWN && !allSessions ? `<button type="button" class="btn btn-secondary btn-sm" data-all-sessions>Show all ${mine.length}</button>` : '');
  } catch (err) {
    body.innerHTML = `<p class="acct-muted">${escapeHtml(err.message)}</p>`;
  }
}

byId('account-sessions-body')?.addEventListener('click', async (e) => {
  if (e.target.closest('[data-all-sessions]')) { allSessions = true; await loadMySessions(); return; }
  const b = e.target.closest('[data-my-session]');
  if (!b) return;
  try {
    await api(`/api/auth/sessions/${encodeURIComponent(b.getAttribute('data-my-session'))}`, { method: 'DELETE' });
    toast('Signed out that session.', 'success');
    await loadMySessions();
  } catch (err) { toast(err.message, 'error'); }
});

let sessionsUser = null;
async function openUserSessions(user) {
  sessionsUser = user;
  byId('user-sessions-title').textContent = `Sessions of ${user.displayName || user.username}`;
  const body = byId('user-sessions-body');
  body.innerHTML = '<p class="acct-muted">Loading</p>';
  openModal('modal-user-sessions');
  try {
    const res = await api(`/api/users/${user.id}/sessions`, { noCache: true });
    body.innerHTML = sessionRows(res.sessions || [], null, 'data-user-session');
  } catch (err) {
    body.innerHTML = `<p class="acct-muted">${escapeHtml(err.message)}</p>`;
  }
}

byId('user-sessions-body')?.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-user-session]');
  if (!b || !sessionsUser) return;
  try {
    await api(`/api/users/${sessionsUser.id}/sessions/${encodeURIComponent(b.getAttribute('data-user-session'))}`, { method: 'DELETE' });
    toast('Signed out that session.', 'success');
    await openUserSessions(sessionsUser);
  } catch (err) { toast(err.message, 'error'); }
});

byId('user-sessions-revoke-all')?.addEventListener('click', async () => {
  if (!sessionsUser) return;
  const ok = await showConfirmDialog({ title: 'Sign out everywhere', message: `Sign ${sessionsUser.username} out on every device? They can sign in again.`, confirmText: 'Sign out everywhere', danger: true });
  if (!ok) return;
  try {
    const res = await api(`/api/users/${sessionsUser.id}/sessions`, { method: 'DELETE' });
    toast(`Signed out ${res.revoked || 0} session(s).`, 'success');
    await openUserSessions(sessionsUser);
  } catch (err) { toast(err.message, 'error'); }
});

function loadAccountView() {
  const u = state.user;
  if (!u) return;
  const text = (id, v) => { const el = byId(id); if (el) el.textContent = v; };
  text('account-avatar', initials(u));
  text('account-name', u.displayName || u.username);
  text('account-role', roleLabel(u));
  text('account-facts', [
    `@${u.username}`,
    u.email || 'No email yet',
    `Last sign-in ${u.lastLoginAt ? formatRelativeTime(u.lastLoginAt) : 'never'}`,
    u.created_at ? `Member since ${formatDate(u.created_at)}` : '',
  ].filter(Boolean).join(' · '));
  window.renderSecurityStatusSummary?.();
  window.loadPasskeysList?.().catch(() => {});
  renderMyAccess();
  void loadMySessions();
  window.loadMyGitConnections?.();
}

byId('account-edit')?.addEventListener('click', () => openSettingWindow({
  title: 'Edit profile',
  text: 'Your username stays the same.',
  body: `
    <div class="form-group"><label class="form-label" for="profile-name">Full name</label>
      <input type="text" id="profile-name" name="name" class="form-control" maxlength="80" value="${escapeHtml(state.user.displayName || '')}"></div>
    <div class="form-group"><label class="form-label" for="profile-email">Email</label>
      <input type="email" id="profile-email" name="email" class="form-control" placeholder="Email address" value="${escapeHtml(state.user.email || '')}">
      <span class="form-hint">Used for password reset links and notifications.</span></div>`,
  save: async (form) => {
    const updated = await api('/api/auth/profile', { method: 'PATCH', body: { displayName: form.elements.name.value, email: form.elements.email.value } });
    state.user = { ...state.user, ...updated, access: updated.access || state.user.access };
    applyAccountChrome();
    loadAccountView();
    return 'Profile saved.';
  },
}));

// ============================================================================
// Admin: users
// ============================================================================
let usersCache = [];

function accessSummary(u) {
  if (u.isAdmin || u.isMainAdmin) return '<span class="acct-muted">Full access</span>';
  const a = u.access || {};
  const projects = Object.keys(a.projects || {});
  const dbs = Object.keys(a.databases || {});
  const panel = (a.panel || []).filter((p) => PANEL_ACCOUNT_POWERS.includes(p));
  const parts = [];
  if (projects.includes('*')) parts.push('All websites and services');
  else if (projects.length) parts.push(`${projects.length} website${projects.length === 1 ? '' : 's'}/service${projects.length === 1 ? '' : 's'}`);
  if (dbs.includes('*')) parts.push('All databases');
  else if (dbs.length) parts.push(`${dbs.length} database${dbs.length === 1 ? '' : 's'}`);
  if (panel.length) parts.push(`${panel.length} panel permission${panel.length === 1 ? '' : 's'}`);
  return parts.length ? escapeHtml(parts.join(', ')) : '<span class="acct-muted">No access yet</span>';
}

function canEditUser(u) {
  if (u.isMainAdmin) return Boolean(state.user?.isMainAdmin);
  if (u.isAdmin) return Boolean(state.user?.isMainAdmin) || u.id === state.user?.id;
  if (u.id === state.user?.id) return isAdmin();
  return hasPanelPower('users_edit') || hasPower('access_manage');
}

const PRESENCE = { online: ['badge-success', 'Online'], idle: ['badge-warning', 'Idle'] };

function renderUsers() {
  const box = byId('users-list');
  if (!box) return;
  const q = (byId('users-search-input')?.value || '').trim().toLowerCase();
  const list = usersCache.filter((u) => !q
    || [u.username, u.displayName, u.email].some((v) => (v || '').toLowerCase().includes(q)));
  if (!list.length) {
    setHtmlIfChanged(box, `<div class="card empty-state"><h3>${q ? 'Nobody found' : 'No users yet'}</h3><p>${q ? 'Try another name or email address.' : ''}</p></div>`);
    return;
  }
  const row = (name, value) => `<div class="kv"><span>${name}</span><b>${value}</b></div>`;
  setHtmlIfChanged(box, `<div class="setting-grid">${list.map((u) => {
    const [cls, word] = u.disabled ? ['badge-danger', 'Disabled'] : PRESENCE[u.presence] || ['badge-neutral', 'Offline'];
    const edit = canEditUser(u);
    return `<section class="setting-card user-card${u.isMainAdmin ? ' is-main-admin' : ''}${edit ? ' is-link' : ''}" ${edit ? `onclick="openUserEditor(${u.id})"` : ''}>
      <header>${personCell(u, `@${escapeHtml(u.username)}`)}<span class="badge ${cls}">${word}</span></header>
      ${row('Role', roleLabel(u))}
      ${row('Access', accessSummary(u))}
      ${row('Email', u.email ? escapeHtml(u.email) : 'None')}
      ${row('Two-factor sign-in', u.totpEnabled ? 'On' : 'Off')}
      ${row('Last sign-in', u.lastLoginAt ? escapeHtml(formatRelativeTime(u.lastLoginAt)) : 'Never')}
      ${edit ? '<div class="setting-card-more"><button type="button" class="btn btn-secondary btn-sm">Edit</button></div>' : ''}
    </section>`;
  }).join('')}</div>`);
}

async function loadUsersView() {
  const createBtn = byId('users-create-btn');
  if (createBtn) createBtn.hidden = !hasPanelPower('users_create');
  const box = byId('users-list');
  if (box && !usersCache.length) box.innerHTML = '<p class="page-note">Loading</p>';
  try {
    usersCache = await api('/api/users', { noCache: true });
    renderUsers();
  } catch (err) {
    if (box) box.innerHTML = `<p class="page-note">${escapeHtml(err.message)}</p>`;
  }
}

byId('users-search-input')?.addEventListener('input', renderUsers);
byId('users-create-btn')?.addEventListener('click', () => openUserEditor(null));
setInterval(() => {
  if (state.currentView === 'users' && !document.hidden && !byId('modal-user-editor')?.classList.contains('active')) {
    void loadUsersView();
  }
}, 15_000);

// ---------------------------------------------------------------------------
// User editor (create and edit)
// ---------------------------------------------------------------------------
let editor = null;

/** Apps the actor may hand out access to, grouped by kind. */
function grantableApps() {
  const admin = isAdmin();
  const groups = { website: [], service: [], database: [] };
  for (const p of state.projects || []) {
    if (admin || hasPower('access_manage', { projectId: p.id })) {
      groups[p.project_kind === 'service' ? 'service' : 'website'].push({ scope: 'project', id: p.id, name: p.name, kind: p.project_kind === 'service' ? 'service' : 'website' });
    }
  }
  for (const d of state.databases || []) {
    if (admin || hasPower('access_manage', databaseScope(d))) {
      groups.database.push({ scope: 'database', id: d.id, name: d.name, kind: 'database' });
    }
  }
  return groups;
}

/** Powers the actor may give on one app (admins: all). */
function actorGrantable(app) {
  const catalog = APP_POWER_CATALOG[app.kind] || [];
  if (isAdmin()) return catalog;
  const scope = app.scope === 'database' ? { databaseId: app.id } : { projectId: app.id };
  return catalog.filter((p) => hasPower(p, scope));
}

function existingPowers(user, app) {
  if (!user) return null;
  const map = (user.access || {})[app.scope === 'database' ? 'databases' : 'projects'] || {};
  const key = app.id === 'all' ? '*' : String(app.id);
  return Object.prototype.hasOwnProperty.call(map, key) ? map[key] : null;
}

function powerChecks(app, selected, allowed, name) {
  const catalog = APP_POWER_CATALOG[app.kind] || [];
  return `<div class="acct-power-grid">${catalog.map((p) => {
    const ok = allowed.includes(p);
    return `<label class="acct-check ${ok ? '' : 'is-locked'}" title="${ok ? '' : "You can only give permissions you have yourself"}">
      <input type="checkbox" data-power-of="${name}" value="${p}" ${selected.includes(p) ? 'checked' : ''} ${ok ? '' : 'disabled'}>
      ${escapeHtml(powerLabel(p, app.kind))}
    </label>`;
  }).join('')}</div>`;
}

function appRow(app, user, added = false) {
  const name = `${app.scope}:${app.id}`;
  const current = added ? [] : existingPowers(user, app);
  const allowed = actorGrantable(app);
  const lockedRow = current && current.some((p) => !allowed.includes(p) && p !== '*') && !isAdmin();
  const has = current !== null;
  const summary = has ? (current.length ? current.map((p) => powerLabel(p, app.kind)).join(', ') : 'Can open it') : '';
  return `<div class="acct-app-row" data-app-row="${name}">
    <div class="acct-app-row-head">
      <label class="acct-check ${lockedRow ? 'is-locked' : ''}">
        <input type="checkbox" data-app-toggle="${name}" ${has ? 'checked' : ''} ${lockedRow ? 'disabled' : ''}>
        ${escapeHtml(app.name)}
      </label>
      <span class="acct-app-summary" data-app-summary="${name}">${escapeHtml(summary)}</span>
      <button type="button" class="btn btn-secondary btn-xs" data-app-open="${name}" ${has ? '' : 'hidden'}>${added ? 'Close' : 'Edit'}</button>
    </div>
    <div class="acct-app-row-body" data-app-body="${name}" ${added ? '' : 'hidden'}>
      ${powerChecks(app, current || [], lockedRow ? [] : allowed, name)}
    </div>
  </div>`;
}

function renderEditor() {
  const { user } = editor;
  const isNew = !user;
  const me = state.user;
  const canRole = Boolean(me?.isMainAdmin) && !(user && user.isMainAdmin);
  const targetIsAdmin = Boolean(user && (user.isAdmin || user.isMainAdmin));
  const groups = grantableApps();
  editor.apps = [...groups.website, ...groups.service, ...groups.database];
  // Older setups may hold an every-app grant: keep showing it so it can be edited or removed.
  if (isAdmin()) {
    [
      { scope: 'project', id: 'all', name: 'All websites and services', kind: 'all-projects' },
      { scope: 'database', id: 'all', name: 'All databases', kind: 'all-databases' },
    ].forEach((a) => { if (existingPowers(user, a) !== null) editor.apps.unshift(a); });
  }
  editor.rows = editor.apps.filter((a) => existingPowers(user, a) !== null);
  editor.added = new Set();
  const panelHeld = (user?.access?.panel || []);
  const panelAllowed = PANEL_ACCOUNT_POWERS.filter((p) => hasPanelPower(p));
  const canEditProfile = isNew || isAdmin() || hasPanelPower('users_edit');

  const step = (title, html, note = '') => `<section class="step" data-title="${title}">${note ? `<p class="form-note">${note}</p>` : ''}${html}</section>`;

  const profile = `<div class="acct-grid-2">
      <div class="form-group"><label class="form-label" for="ue-name">Full name</label>
        <input id="ue-name" class="form-control" maxlength="80" value="${escapeHtml(user?.displayName || '')}" ${canEditProfile ? '' : 'disabled'}></div>
      <div class="form-group"><label class="form-label" for="ue-email">Email</label>
        <input id="ue-email" type="email" class="form-control" value="${escapeHtml(user?.email || '')}" placeholder="Email address" ${canEditProfile ? '' : 'disabled'}></div>
      <div class="form-group"><label class="form-label" for="ue-username">Username</label>
        <input id="ue-username" class="form-control" value="${escapeHtml(user?.username || '')}" ${isNew ? '' : 'disabled'} autocomplete="off"></div>
      <div class="form-group"><label class="form-label" for="ue-password">${isNew ? 'Temporary password' : 'Reset password'}</label>
        <div style="display:flex;gap:6px"><input id="ue-password" type="text" class="form-control" autocomplete="new-password" placeholder="${isNew ? 'At least 8 characters' : 'Leave blank to keep'}" ${canEditProfile ? '' : 'disabled'}>
        <button type="button" class="btn btn-secondary btn-sm" id="ue-generate" ${canEditProfile ? '' : 'disabled'}>Generate</button></div></div>
    </div>
    <label class="acct-check"><input type="checkbox" id="ue-must-change" ${isNew || user?.mustChangePassword ? 'checked' : ''} ${canEditProfile && !(user?.isMainAdmin) ? '' : 'disabled'}> Must change password at next sign-in</label>`;

  const role = canRole ? `<label class="acct-check acct-admin-toggle">
      <input type="checkbox" id="ue-make-admin" ${targetIsAdmin ? 'checked' : ''}>
      <span><strong>Make admin</strong><small>Full access to every website, service, database, and setting. Admins can't make or remove other admins; only the main admin can.</small></span>
    </label>` : '';

  const panel = step('Panel', `<div class="acct-power-grid">${PANEL_ACCOUNT_POWERS.map((p) => {
    const ok = panelAllowed.includes(p);
    return `<label class="acct-check ${ok ? '' : 'is-locked'}"><input type="checkbox" data-panel-power value="${p}" ${panelHeld.includes(p) ? 'checked' : ''} ${ok ? '' : 'disabled'}> ${escapeHtml(powerLabel(p))}</label>`;
  }).join('')}</div>`, 'Account tools, and which kinds of app this person can create (they own what they create). Servers, modules and the panel itself stay admin only.');

  const apps = step('Apps', `
      <div class="acct-search">
        <input type="search" id="ue-app-search" class="form-control" placeholder="Add access: type a website, service, or database name" autocomplete="off" aria-label="Find an app to give access to">
        <div id="ue-app-results" class="acct-search-results" role="listbox" hidden></div>
      </div>
      <div id="ue-app-rows" class="acct-app-rows">${editor.rows.map((a) => appRow(a, user)).join('')}</div>
      <p class="acct-muted" id="ue-app-empty" ${editor.rows.length ? 'hidden' : ''}>No app access yet. Search above to add some.</p>`,
    'Add an app, then tick what this person can do there. Untick the app to take it away.');

  byId('user-editor-title').textContent = isNew ? 'Create account' : `Edit ${user.displayName || user.username}`;
  const own = !isNew && user.id === me?.id;
  const manage = !isNew && isAdmin() && (me?.isMainAdmin || !user.isAdmin);
  const tool = (id, name, text, button, cls = 'btn-secondary') => `<div class="switch-row"><span><strong>${name}</strong><small>${text}</small></span><button type="button" class="btn ${cls} btn-sm" id="${id}">${button}</button></div>`;
  const tools = [
    manage && !user.isMainAdmin ? tool('ue-reset-link', 'Password reset link', 'Works once, for 24 hours', 'Create link') : '',
    !isNew && isAdmin() && (me?.isMainAdmin || !user.isAdmin || own) ? tool('ue-sessions', 'Sessions', 'Where this person is signed in', 'Show') : '',
    manage && user.totpEnabled ? tool('ue-reset-2fa', 'Two-factor sign-in', 'For someone who lost their authenticator app', 'Turn off') : '',
    manage && !user.isMainAdmin && !own ? tool('ue-delete', 'Delete account', 'Removes the person and their permissions', 'Delete', 'btn-danger') : '',
  ].join('');
  const disabled = !isNew && !user.isMainAdmin && !own
    ? `<label class="switch-row"><span><strong>Account disabled</strong><small>Signs the person out and keeps them out</small></span><input type="checkbox" class="acct-switch" id="ue-disabled" ${user.disabled ? 'checked' : ''} ${canEditProfile ? '' : 'disabled'}></label>` : '';

  byId('user-editor-body').innerHTML = `<div class="steps">${step('Details', profile + role
    + `<p class="form-note" id="ue-admin-note" ${targetIsAdmin ? '' : 'hidden'}>Admins have full access to every app and setting.</p>`)}
    <div id="ue-access-wrap" class="step-group" ${targetIsAdmin ? 'hidden' : ''}>${panel}${apps}</div>
    ${tools || disabled ? step('Account', `<div class="ruled-rows">${disabled}${tools}</div>`) : ''}</div>`;
  byId('user-editor-save').textContent = isNew ? 'Create account' : 'Save';
}

export function openUserEditor(userId) {
  const user = userId ? usersCache.find((u) => u.id === userId) : null;
  if (userId && !user) return;
  editor = { user, apps: [] };
  renderEditor();
  const body = byId('user-editor-body');
  if (body) body.scrollTop = 0;
  openModal('modal-user-editor');
}
window.openUserEditor = openUserEditor;

byId('user-editor-body')?.addEventListener('change', (e) => {
  const t = e.target;
  if (t.matches('[data-app-toggle]')) {
    const name = t.getAttribute('data-app-toggle');
    openAppRow(t.checked ? name : null);
  }
  if (t.matches('[data-power-of], [data-app-toggle]')) {
    const name = t.getAttribute('data-power-of') || t.getAttribute('data-app-toggle');
    const app = editor?.apps.find((a) => `${a.scope}:${a.id}` === name);
    const on = document.querySelector(`[data-app-toggle="${name}"]`)?.checked;
    const powers = Array.from(document.querySelectorAll(`[data-power-of="${name}"]:checked`)).map((c) => c.value);
    const sum = document.querySelector(`[data-app-summary="${name}"]`);
    if (sum && app) sum.textContent = on ? (powers.length ? powers.map((p) => powerLabel(p, app.kind)).join(', ') : 'Can open it') : '';
  }
  if (t.id === 'ue-make-admin') {
    const admin = t.checked;
    byId('ue-access-wrap').hidden = admin;
    byId('ue-admin-note').hidden = !admin;
  }
});

/** One app's permissions are open at a time, so the window stays small with many apps. */
function openAppRow(name) {
  document.querySelectorAll('#ue-app-rows [data-app-row]').forEach((row) => {
    const own = row.getAttribute('data-app-row');
    const on = row.querySelector('[data-app-toggle]').checked;
    row.querySelector('[data-app-body]').hidden = own !== name;
    const btn = row.querySelector('[data-app-open]');
    btn.hidden = !on;
    btn.textContent = own === name ? 'Close' : 'Edit';
  });
}

const KIND_LABEL = { website: 'Website', service: 'Service', database: 'Database' };

function renderAppSearch(q) {
  const box = byId('ue-app-results');
  if (!box || !editor) return;
  const query = q.trim().toLowerCase();
  if (!query) {
    box.hidden = true;
    box.innerHTML = '';
    return;
  }
  const shown = new Set(editor.rows.map((a) => `${a.scope}:${a.id}`));
  const hits = editor.apps
    .filter((a) => a.id !== 'all' && !shown.has(`${a.scope}:${a.id}`) && a.name.toLowerCase().includes(query))
    .slice(0, 8);
  box.innerHTML = hits.length
    ? hits.map((a) => `<button type="button" class="acct-search-item" role="option" data-ue-add="${a.scope}:${a.id}">
        <span class="acct-person-name" style="flex:1">${escapeHtml(a.name)}</span>
        <span class="badge badge-neutral">${KIND_LABEL[a.kind] || a.kind}</span>
        <span class="acct-search-add">Add</span>
      </button>`).join('')
    : '<p class="acct-search-empty">No matching app you can give access to.</p>';
  box.hidden = false;
}

byId('user-editor-body')?.addEventListener('input', (e) => {
  if (e.target.id === 'ue-app-search') renderAppSearch(e.target.value);
});

byId('user-editor-body')?.addEventListener('keydown', (e) => {
  if (e.target.id === 'ue-app-search' && e.key === 'Escape') {
    e.target.value = '';
    renderAppSearch('');
  }
});

byId('user-editor-body')?.addEventListener('click', (e) => {
  const add = e.target.closest('[data-ue-add]');
  if (add && editor) {
    const key = add.getAttribute('data-ue-add');
    const app = editor.apps.find((a) => `${a.scope}:${a.id}` === key);
    if (!app) return;
    editor.rows.push(app);
    editor.added.add(key);
    byId('ue-app-rows')?.insertAdjacentHTML('beforeend', appRow(app, editor.user, true));
    byId('ue-app-empty').hidden = true;
    openAppRow(key);
    const input = byId('ue-app-search');
    if (input) {
      input.value = '';
      input.focus();
    }
    renderAppSearch('');
    return;
  }
  const open = e.target.closest('[data-app-open]');
  if (open) {
    openAppRow(open.textContent === 'Close' ? null : open.getAttribute('data-app-open'));
    return;
  }
  if (e.target.id !== 'ue-generate') return;
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(14));
  byId('ue-password').value = Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
  askForOwnPassword();
});

// A password an admin sets is a temporary one, unless they untick the box afterwards.
function askForOwnPassword() {
  const box = byId('ue-must-change');
  if (box && !box.disabled) box.checked = true;
}

byId('user-editor-body')?.addEventListener('change', (e) => {
  if (e.target.id === 'ue-password' && e.target.value.trim()) askForOwnPassword();
});

byId('user-editor-body')?.addEventListener('click', async (e) => {
  const user = editor?.user;
  if (!user) return;
  if (e.target.id === 'ue-sessions') {
    void openUserSessions(user);
    return;
  }
  if (e.target.id === 'ue-reset-link') {
    try {
      const res = await api(`/api/users/${user.id}/reset-link`, { method: 'POST' });
      const url = `${window.location.origin}/?reset=${encodeURIComponent(res.token)}`;
      await showCopyDialog({
        title: 'Password reset link',
        message: `Send this link to ${user.username}. It works once, for 24 hours, and replaces any earlier link.`,
        value: url,
      });
    } catch (err) { toast(err.message, 'error'); }
    return;
  }
  if (e.target.id === 'ue-delete') {
    const ok = await showConfirmDialog({
      title: 'Delete account',
      message: `Delete ${user.username}'s account? They are signed out and lose all access. This can't be undone.`,
      confirmText: 'Delete account',
      danger: true,
    });
    if (!ok) return;
    try {
      await api(`/api/users/${user.id}`, { method: 'DELETE' });
      closeModal('modal-user-editor');
      toast(`Deleted ${user.username}.`, 'success');
      await loadUsersView();
    } catch (err) { toast(err.message, 'error'); }
  }
  if (e.target.id === 'ue-reset-2fa') {
    const ok = await showConfirmDialog({ title: 'Reset 2FA', message: `Turn off two-factor authentication for ${user.username}? They can set it up again from My Account.`, confirmText: 'Reset 2FA', danger: true });
    if (!ok) return;
    try {
      await api(`/api/users/${user.id}/reset-2fa`, { method: 'POST' });
      toast(`2FA reset for ${user.username}.`, 'success');
      await loadUsersView();
      openUserEditor(user.id);
    } catch (err) { toast(err.message, 'error'); }
  }
});

function collectAppSelections() {
  return (editor?.rows || []).map((app) => {
    const name = `${app.scope}:${app.id}`;
    const toggle = document.querySelector(`[data-app-toggle="${name}"]`);
    const on = Boolean(toggle?.checked);
    const powers = Array.from(document.querySelectorAll(`[data-power-of="${name}"]:checked`)).map((c) => c.value);
    return { app, on, powers, locked: Boolean(toggle?.disabled) };
  });
}

const sameSet = (a, b) => a.length === b.length && a.every((x) => b.includes(x));

byId('user-editor-save')?.addEventListener('click', async () => {
  if (!editor) return;
  const { user } = editor;
  const isNew = !user;
  const btn = byId('user-editor-save');
  const val = (id) => byId(id)?.value ?? '';
  const adminBox = byId('ue-make-admin');
  const role = adminBox ? (adminBox.checked ? 'admin' : 'user') : undefined;
  const password = val('ue-password').trim();
  const panelPowers = Array.from(document.querySelectorAll('[data-panel-power]:checked')).map((c) => c.value);
  const selections = collectAppSelections();

  if (isNew && password.length < 8) {
    toast('Temporary password must be at least 8 characters.', 'warning');
    return;
  }
  if (!isNew && password && password.length < 8) {
    toast('New password must be at least 8 characters.', 'warning');
    return;
  }

  btn.disabled = true;
  try {
    if (isNew) {
      const body = {
        username: val('ue-username').trim(),
        email: val('ue-email').trim(),
        displayName: val('ue-name').trim(),
        password,
        mustChangePassword: Boolean(byId('ue-must-change')?.checked),
        role: role || 'user',
        panelPowers: role === 'admin' ? [] : panelPowers,
        grants: role === 'admin' ? [] : selections.filter((s) => s.on).map((s) => ({ scope: s.app.scope, id: s.app.id, powers: s.powers })),
      };
      await api('/api/users', { method: 'POST', body });
      toast(`Account created for ${body.username}.`, 'success');
    } else {
      const body = {};
      if (!byId('ue-name')?.disabled) {
        body.displayName = val('ue-name').trim();
        body.email = val('ue-email').trim();
        body.mustChangePassword = Boolean(byId('ue-must-change')?.checked);
        if (password) body.password = password;
        if (byId('ue-disabled')) body.disabled = Boolean(byId('ue-disabled').checked);
      }
      if (role) body.role = role;
      const targetAdmin = role ? role === 'admin' : Boolean(user.isAdmin || user.isMainAdmin);
      if (!targetAdmin && !byId('ue-access-wrap')?.hidden) {
        const before = user.access?.panel || [];
        const next = panelPowers;
        if (!sameSet(before.filter((p) => p !== '*'), next)) body.panelPowers = next;
      }
      if (Object.keys(body).length) {
        await api(`/api/users/${user.id}`, { method: 'PUT', body });
      }
      if (!targetAdmin) {
        for (const s of selections) {
          if (s.locked) continue;
          const before = existingPowers(user, s.app);
          const path = `/api/access/${s.app.scope}/${s.app.id}/${user.id}`;
          if (!s.on && before !== null) {
            await api(path, { method: 'DELETE' });
          } else if (s.on && (before === null || !sameSet(before, s.powers))) {
            await api(path, { method: 'PUT', body: { powers: s.powers } });
          }
        }
      }
      toast(`Saved ${user.username}.`, 'success');
    }
    closeModal('modal-user-editor');
    await loadUsersView();
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    btn.disabled = false;
  }
});

// ============================================================================
// Admin: requests
// ============================================================================
let requestsFilter = 'pending';

async function loadRequestsView() {
  const tbody = byId('requests-list-body');
  if (!tbody) return;
  try {
    const list = await api(`/api/requests?status=${requestsFilter}`, { noCache: true });
    if (!list.length) {
      tbody.innerHTML = requestsFilter === 'pending'
        ? emptyRow(5, 'check-circle', 'Nobody is waiting', 'New requests for an account show up here for you to approve.')
        : emptyRow(5, 'clock', 'No requests yet', 'Every approved and rejected request is kept here.');
    } else {
      tbody.innerHTML = list.map((r) => {
        const statusBadge = r.status === 'pending'
          ? '<span class="badge badge-warning">Pending</span>'
          : r.status === 'approved'
            ? `<span class="badge badge-success">Approved</span>${r.reviewedBy ? `<div class="acct-muted">by ${escapeHtml(r.reviewedBy)}</div>` : ''}`
            : `<span class="badge badge-danger">Rejected</span>${r.reason ? `<div class="acct-muted">${escapeHtml(r.reason)}</div>` : ''}`;
        const actions = r.status === 'pending'
          ? `<button class="btn btn-primary btn-sm" onclick="approveAccountRequest(${r.id})">Approve</button>
             <button class="btn btn-secondary btn-sm" onclick="rejectAccountRequest(${r.id})">Reject</button>`
          : (isAdmin() ? `<button class="btn btn-secondary btn-sm" onclick="deleteAccountRequest(${r.id})">Remove</button>` : '');
        return `<tr>
          <td>${personCell({ displayName: r.displayName, username: r.username }, `@${escapeHtml(r.username)}`)}</td>
          <td>${escapeHtml(r.email)}</td>
          <td title="${escapeHtml(formatDate(r.createdAt))}">${escapeHtml(formatRelativeTime(r.createdAt))}${r.ip && r.ip !== 'unknown' ? `<div class="acct-muted">${escapeHtml(r.ip)}</div>` : ''}</td>
          <td>${statusBadge}</td>
          <td><div class="acct-actions">${actions}</div></td>
        </tr>`;
      }).join('');
    }
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="5" class="acct-empty">${escapeHtml(err.message)}</td></tr>`;
  }
  void refreshRequestBadge();
}

byId('requests-filter')?.addEventListener('click', (e) => {
  const b = e.target.closest('[data-requests-filter]');
  if (!b) return;
  requestsFilter = b.getAttribute('data-requests-filter');
  document.querySelectorAll('#requests-filter .pill').forEach((p) => p.classList.toggle('active', p === b));
  void loadRequestsView();
});

window.approveAccountRequest = async (id) => {
  try {
    const res = await api(`/api/requests/${id}/approve`, { method: 'POST' });
    await loadRequestsView();
    const canSetAccess = isAdmin() || hasPower('access_manage');
    if (canSetAccess && res.userId) {
      const ok = await showConfirmDialog({
        title: 'Account created',
        message: 'The account exists now but has no access yet. Give them access to apps?',
        confirmText: 'Set access',
      });
      if (ok) {
        usersCache = await api('/api/users', { noCache: true });
        openUserEditor(res.userId);
      }
    } else {
      toast('Request approved. The account is ready.', 'success');
    }
  } catch (err) { toast(err.message, 'error'); }
};

window.rejectAccountRequest = async (id) => {
  const reason = await showPromptDialog({
    title: 'Reject request',
    message: 'Optional: why is this request rejected? Only reviewers see the reason.',
    placeholder: 'Reason (optional)',
    confirmText: 'Reject',
    danger: true,
  });
  if (reason === null || reason === undefined || reason === false) return;
  try {
    await api(`/api/requests/${id}/reject`, { method: 'POST', body: { reason: String(reason || '') } });
    toast('Request rejected.', 'success');
    await loadRequestsView();
  } catch (err) { toast(err.message, 'error'); }
};

window.deleteAccountRequest = async (id) => {
  try {
    await api(`/api/requests/${id}`, { method: 'DELETE' });
    await loadRequestsView();
  } catch (err) { toast(err.message, 'error'); }
};

// ============================================================================
// Admin: audit
// ============================================================================
const AUDIT_PAGE = 200;
let auditCache = [];
let auditSeq = 0;

function auditFilterQuery() {
  const params = new URLSearchParams();
  const actor = (byId('admin-audit-actor')?.value || '').trim();
  const q = (byId('admin-audit-search')?.value || '').trim();
  if (actor) params.set('actor', actor);
  if (q) params.set('q', q);
  return params;
}

/** Plain words for an action. One without a label of its own is read from its code. */
function actionLabel(action) {
  const words = String(action || '').split(/[._]/).filter(Boolean).join(' ');
  return AUDIT_ACTION_META[action]?.label || words.charAt(0).toUpperCase() + words.slice(1);
}

/** "DB #2" becomes the database's name while it exists. */
function targetName(target) {
  const id = /^DB #(\d+)$/.exec(target || '')?.[1];
  return (id && (state.databases || []).find((d) => d.id === Number(id))?.name) || target || '';
}

function renderAdminAudit() {
  const tbody = byId('admin-audit-body');
  if (!tbody) return;
  const list = auditCache;
  tbody.innerHTML = list.length ? list.map((r) => `<tr>
      <td class="nowrap" title="${escapeHtml(formatDate(r.ts))}">${escapeHtml(formatRelativeTime(r.ts))}</td>
      <td><span class="audit-actor-pill"><span class="audit-actor-dot">${escapeHtml((r.actor || 'system').slice(0, 2).toUpperCase())}</span>${escapeHtml(r.actor || 'system')}</span></td>
      <td><span class="badge ${AUDIT_ACTION_META[r.action]?.cls || 'badge-neutral'}" title="${escapeHtml(r.action || '')}">${escapeHtml(actionLabel(r.action))}</span></td>
      <td>${escapeHtml(targetName(r.target || r.projectName))}</td>
      <td class="acct-muted">${escapeHtml(r.detail || '')}</td>
    </tr>`).join('') : emptyRow(5, 'search', 'Nothing found', 'Actions in the panel are listed here. Try another search.');
}

/** Loads the first page (or, with `more`, the next page) of the panel-wide audit log. */
async function loadAdminAuditView(more = false) {
  const seq = ++auditSeq;
  const params = auditFilterQuery();
  params.set('limit', String(AUDIT_PAGE));
  if (more && auditCache.length) params.set('before', String(auditCache[auditCache.length - 1].id));
  try {
    const rows = await api(`/api/audit?${params}`, { noCache: true });
    if (seq !== auditSeq) return;
    const page = Array.isArray(rows) ? rows : [];
    auditCache = more ? auditCache.concat(page) : page;
    renderAdminAudit();
    const btn = byId('admin-audit-more');
    if (btn) btn.hidden = page.length < AUDIT_PAGE;
  } catch (err) {
    const tbody = byId('admin-audit-body');
    if (tbody) tbody.innerHTML = `<tr><td colspan="5" class="acct-empty">${escapeHtml(err.message)}</td></tr>`;
  }
}

let auditFilterTimer = null;
for (const id of ['admin-audit-search', 'admin-audit-actor']) {
  byId(id)?.addEventListener('input', () => {
    clearTimeout(auditFilterTimer);
    auditFilterTimer = setTimeout(() => void loadAdminAuditView(), 300);
  });
}
byId('admin-audit-more')?.addEventListener('click', () => void loadAdminAuditView(true));
byId('admin-audit-export')?.addEventListener('click', () => {
  void downloadFile(`/api/audit/export?${auditFilterQuery()}`, 'webdep-audit.csv');
});

/** Downloads an authenticated GET response as a file. */
async function downloadFile(url, fallbackName) {
  try {
    const res = await fetch(url, { credentials: 'same-origin' });
    if (!res.ok) throw new Error((await res.text()) || `Download failed (${res.status})`);
    const blob = await res.blob();
    const href = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = href;
    a.download = fallbackName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(href), 1000);
  } catch (err) { toast(err.message, 'error'); }
}

// ============================================================================
// App Permissions tab (websites, services, databases)
// ============================================================================
let accessView = null;

function currentApp() {
  if (state.selectedEntityKind === 'database') {
    const d = getSelectedDatabase();
    return d ? { scope: 'database', id: d.id, name: d.name } : null;
  }
  const p = getSelectedProject();
  return p ? { scope: 'project', id: p.id, name: p.name } : null;
}

/** Whether the Permissions tab should show for the app in view. */
export function canManageCurrentAppAccess() {
  return isAdmin() || hasPower('access_manage');
}

async function loadAccessView() {
  const body = byId('access-view-body');
  const app = currentApp();
  if (!body) return;
  if (!app) {
    body.innerHTML = '<p class="acct-muted">Open a website, service, or database first.</p>';
    return;
  }
  const title = byId('access-view-title');
  if (title) title.textContent = 'Access';
  // Never leave another app's people on screen under this app's name.
  const key = `${app.scope}:${app.id}`;
  if (body.dataset.app !== key) {
    body.dataset.app = key;
    body.innerHTML = '<p class="acct-muted">Loading permissions</p>';
  }
  const isOpen = () => {
    const now = currentApp();
    return now && `${now.scope}:${now.id}` === key;
  };
  try {
    const view = await api(`/api/access/${app.scope}/${app.id}`, { noCache: true });
    if (isOpen()) renderAccessView(view);
  } catch (err) {
    if (!isOpen()) return;
    body.innerHTML = `<p class="acct-muted">${escapeHtml(err.message)}</p>`;
  }
}

function renderAccessView(view) {
  accessView = view;
  const body = byId('access-view-body');
  const kindWord = view.kind === 'database' ? 'database' : view.kind;
  const note = byId('access-view-subtitle');
  if (note) note.textContent = isAdmin() ? 'Admins can always use every app' : 'You can give others only the permissions you have';
  const cards = view.users.map((u) => {
    const names = u.powers.map((p) => powerLabel(p, view.kind));
    const summary = names.length ? names.slice(0, 3).join(', ') + (names.length > 3 ? ` and ${names.length - 3} more` : '') : 'Can open it, nothing else';
    const actions = u.viaAll
      ? `<p class="person-note">From access to every ${view.scope === 'database' ? 'database' : 'app'}. Change it in Admin, Users.</p>`
      : u.editable
        ? `<button type="button" class="btn btn-secondary" data-access-edit="${u.id}">Edit</button>
           <button type="button" class="btn btn-danger" data-access-remove="${u.id}">Remove</button>`
        : '<p class="person-note">Locked: this person has permissions you do not have.</p>';
    return `<section class="card person-card">
      <div class="person-head">${personCell(u, `@${escapeHtml(u.username || '')}`)}<span class="badge badge-neutral" title="Permissions">${u.powers.length} of ${view.catalog.length}</span></div>
      <p class="person-powers" title="${escapeHtml(names.join(', '))}">${escapeHtml(summary)}</p>
      <div class="person-actions">${actions}</div>
    </section>`;
  }).join('');
  body.innerHTML = cards ? `<div class="person-grid">${cards}</div>` : `<div class="empty-card"><h2>Only admins</h2><p>Nobody else can use this ${kindWord} yet. Add a person to share it.</p></div>`;
  body.dataset.scope = view.scope;
  body.dataset.id = String(view.id);
}

function accessPath(userId) {
  const body = byId('access-view-body');
  return `/api/access/${body.dataset.scope}/${body.dataset.id}/${userId}`;
}

// ---------- The window over the page: pick a person, tick what they can do ----------
let accessEdit = null;

function accessChecks(powers, editable) {
  return `<div class="acct-power-grid">${accessView.catalog.map((p) => {
    const ok = editable && accessView.grantable.includes(p);
    return `<label class="acct-check ${ok ? '' : 'is-locked'}" title="${ok ? '' : 'You can only give permissions you have yourself'}">
      <input type="checkbox" data-access-power value="${p}" ${powers.includes(p) ? 'checked' : ''} ${ok ? '' : 'disabled'}>
      ${escapeHtml(powerLabel(p, accessView.kind))}
    </label>`;
  }).join('')}</div>`;
}

/** Opens the window for a person who has access, or without one to add somebody. */
function openAccessEdit(user) {
  if (!accessView) return;
  accessEdit = { user: user || null, isNew: !user };
  byId('access-edit-title').textContent = user ? user.displayName || user.username : 'Add person';
  byId('access-edit-sub').textContent = user ? `What this person can do in ${currentApp()?.name || 'this app'}` : `Who can use ${currentApp()?.name || 'this app'}?`;
  byId('access-edit-save').textContent = user ? 'Save' : 'Add';
  byId('access-edit-body').innerHTML = `${user ? '' : `<div class="acct-search" id="access-pick">
      <input type="search" id="access-search" class="form-control" placeholder="Type a name, username or email" autocomplete="off" aria-label="Find a person to add">
      <div id="access-search-results" class="acct-search-results is-inline" role="listbox" hidden></div>
    </div>`}${accessChecks(user ? user.powers : [], true)}`;
  openModal('modal-access-edit');
  if (!user) setTimeout(() => byId('access-search')?.focus(), 60);
}

byId('access-add-btn')?.addEventListener('click', () => openAccessEdit(null));
const tickAll = (on) => document.querySelectorAll('#access-edit-body [data-access-power]:not(:disabled)').forEach((c) => { c.checked = on; });
byId('access-edit-all')?.addEventListener('click', () => tickAll(true));
byId('access-edit-none')?.addEventListener('click', () => tickAll(false));

byId('access-edit-save')?.addEventListener('click', async () => {
  if (!accessEdit) return;
  if (!accessEdit.user) {
    toast('Choose a person first.', 'warning');
    byId('access-search')?.focus();
    return;
  }
  const powers = [...document.querySelectorAll('#access-edit-body [data-access-power]:checked')].map((c) => c.value);
  const btn = byId('access-edit-save');
  btn.disabled = true;
  try {
    await api(accessPath(accessEdit.user.id), { method: 'PUT', body: { powers } });
    closeModal('modal-access-edit');
    toast(accessEdit.isNew ? `${accessEdit.user.displayName || accessEdit.user.username} can use this app now.` : 'Permissions saved.', 'success');
    await loadAccessView();
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    btn.disabled = false;
  }
});

byId('access-view-body')?.addEventListener('click', async (e) => {
  const edit = e.target.closest('[data-access-edit]');
  if (edit) {
    openAccessEdit(accessView?.users.find((u) => u.id === Number(edit.getAttribute('data-access-edit'))));
    return;
  }
  const remove = e.target.closest('[data-access-remove]');
  if (!remove) return;
  const user = accessView?.users.find((u) => u.id === Number(remove.getAttribute('data-access-remove')));
  if (!user) return;
  const ok = await showConfirmDialog({ title: `Remove ${user.displayName || user.username}?`, message: 'This person can no longer open this app. Their account stays.', confirmText: 'Remove', danger: true });
  if (!ok) return;
  try {
    await api(accessPath(user.id), { method: 'DELETE' });
    toast('Access removed.', 'success');
    await loadAccessView();
  } catch (err) { toast(err.message, 'error'); }
});

let accessSearchTimer = null;
let accessSearchSeq = 0;
let accessFound = [];

async function runAccessSearch(q) {
  const box = byId('access-search-results');
  const body = byId('access-view-body');
  if (!box || !body) return;
  const seq = ++accessSearchSeq;
  if (q.length < 2) {
    box.hidden = true;
    box.innerHTML = '';
    return;
  }
  try {
    const view = await api(`/api/access/${body.dataset.scope}/${body.dataset.id}?q=${encodeURIComponent(q)}`, { noCache: true });
    if (seq !== accessSearchSeq) return;
    accessFound = view.candidates.slice(0, 5);
    box.innerHTML = accessFound.length
      ? accessFound.map((c) => `<button type="button" class="acct-search-item" role="option" data-access-pick="${c.id}">
          ${personCell(c, `@${escapeHtml(c.username)}${c.email ? ` &middot; ${escapeHtml(c.email)}` : ''}`)}
          <span class="acct-search-add">Choose</span>
        </button>`).join('')
      : '<p class="acct-search-empty">No matching person without access to this app.</p>';
  } catch (err) {
    box.innerHTML = `<p class="acct-search-empty">${escapeHtml(err.message)}</p>`;
  }
  box.hidden = false;
}

byId('access-edit-body')?.addEventListener('input', (e) => {
  if (e.target.id !== 'access-search') return;
  clearTimeout(accessSearchTimer);
  const q = e.target.value.trim();
  accessSearchTimer = setTimeout(() => void runAccessSearch(q), 250);
});

byId('access-edit-body')?.addEventListener('click', (e) => {
  if (e.target.closest('[data-access-other]')) {
    openAccessEdit(null);
    return;
  }
  const pick = e.target.closest('[data-access-pick]');
  if (!pick) return;
  const user = accessFound.find((c) => c.id === Number(pick.getAttribute('data-access-pick')));
  if (!user) return;
  accessEdit.user = user;
  byId('access-pick').innerHTML = `<div class="person-picked">${personCell(user, `@${escapeHtml(user.username)}`)}<button type="button" class="btn btn-secondary btn-sm" data-access-other>Change</button></div>`;
});

// ============================================================================
// Platform settings: self-registration toggle
// ============================================================================
export async function loadRegistrationSetting() {
  const box = byId('setting-allow-registration');
  const card = byId('settings-accounts-card');
  if (card) card.hidden = !hasPanelPower('settings_manage');
  if (!box || !hasPanelPower('settings_manage')) return;
  try {
    const res = await api('/api/auth/registration', { noCache: true });
    box.checked = Boolean(res.enabled);
    const s = await api('/api/settings', { noCache: true });
    const domains = byId('setting-registration-domains');
    if (domains) domains.value = s.registration_email_domains || '';
    const tfa = byId('setting-require-2fa');
    if (tfa) tfa.value = s.require_2fa || 'off';
  } catch (_) { /* leave as is */ }
}

byId('setting-accounts-save')?.addEventListener('click', async () => {
  const body = {
    registration_email_domains: byId('setting-registration-domains')?.value.trim() || '',
    require_2fa: byId('setting-require-2fa')?.value || 'off',
  };
  try {
    await api('/api/settings', { method: 'PUT', body });
    toast('Account rules saved.', 'success');
  } catch (err) { toast(err.message, 'error'); }
});

byId('setting-allow-registration')?.addEventListener('change', async (e) => {
  const on = e.target.checked;
  try {
    await api('/api/settings', { method: 'PUT', body: { allow_registration: on ? 'true' : 'false' } });
    toast(on ? 'Self-registration is on.' : 'Self-registration is off.', 'success');
  } catch (err) {
    e.target.checked = !on;
    toast(err.message, 'error');
  }
});

// ============================================================================
// View router hook
// ============================================================================
export function loadAccountsView(view) {
  switch (view) {
    case 'account': loadAccountView(); break;
    case 'users': void loadUsersView(); break;
    case 'requests': void loadRequestsView(); break;
    case 'admin-audit': void loadAdminAuditView(); break;
    case 'access': void loadAccessView(); break;
    default: break;
  }
}

/** Sends people away from admin views they may not open (deep links, revoked powers). */
export function guardView(view) {
  if (view === 'admin') return firstAdminView() ? view : 'overview';
  if (isAdminView(view) && !adminViewAllowed(view)) return 'overview';
  if (view === 'access' && !canManageCurrentAppAccess()) return 'deployments';
  return view;
}
