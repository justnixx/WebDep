/**
 * "Connect the WebDep app": the page the iOS app opens in a secure sheet to sign in with a passkey.
 * It signs in (or reuses the browser's session), asks the panel for a one-time code that only the
 * app can redeem (the app keeps the secret behind `challenge`), and hands the code back to the app.
 * The device token itself never appears in a link.
 */

const params = new URLSearchParams(location.search);
const challenge = params.get('challenge') || '';
const returnState = params.get('state') || '';
const deviceName = (params.get('name') || 'iPhone').replace(/[\u0000-\u001f]/g, '').slice(0, 60) || 'iPhone';
const APP = 'webdep://';

const $ = (id) => document.getElementById(id);
const title = $('title');
const lead = $('lead');
const primary = $('primary');
const secondary = $('secondary');
const msg = $('msg');

let csrf = '';
let signedInHere = false;

const say = (text, ok = false) => { msg.textContent = text; msg.className = ok ? 'ok' : ''; };

const b64uToBytes = (s) => {
  const pad = '='.repeat((4 - (s.length % 4)) % 4);
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + pad);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
};
const bytesToB64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replaceAll('=', '');

async function json(path, opts = {}) {
  const res = await fetch(path, {
    credentials: 'same-origin',
    ...opts,
    headers: { Accept: 'application/json', ...(opts.body ? { 'Content-Type': 'application/json' } : {}), ...(csrf && opts.method === 'POST' ? { 'X-CSRF-Token': csrf } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `Request failed (${res.status})`), { status: res.status });
  return data;
}

function show(buttons, heading, text) {
  title.textContent = heading;
  lead.textContent = text;
  for (const [el, label, handler] of buttons) {
    el.hidden = false;
    el.textContent = label;
    el.onclick = handler;
  }
  for (const el of [primary, secondary]) if (!buttons.some(([b]) => b === el)) el.hidden = true;
}

function backToApp(query) { location.href = `${APP}${query}`; }

async function passkeySignIn() {
  if (!window.isSecureContext || !window.PublicKeyCredential || !navigator.credentials?.get) {
    say('Passkeys need a secure (https) address.');
    return;
  }
  primary.disabled = true;
  say('');
  try {
    const start = await json('/api/auth/passkeys/login/start', { method: 'POST', body: { username: null } });
    const assertion = await navigator.credentials.get({
      publicKey: {
        challenge: b64uToBytes(start.challenge),
        rpId: start.rpId || location.hostname,
        allowCredentials: (start.allowCredentials || []).map((id) => ({ type: 'public-key', id: b64uToBytes(id) })),
        userVerification: 'preferred',
        timeout: 60000,
      },
    });
    if (!assertion?.response) throw new Error('Passkey sign-in was cancelled.');
    const res = await json('/api/auth/passkeys/login/finish', {
      method: 'POST',
      body: {
        challengeId: start.challengeId,
        credentialId: bytesToB64u(assertion.rawId),
        authenticatorData: bytesToB64u(assertion.response.authenticatorData),
        clientDataJSON: bytesToB64u(assertion.response.clientDataJSON),
        signature: bytesToB64u(assertion.response.signature),
        userHandle: assertion.response.userHandle ? bytesToB64u(assertion.response.userHandle) : null,
      },
    });
    csrf = res.csrf || '';
    signedInHere = true;
    if (res.twoFactorRequired || res.user?.mustChangePassword) {
      await json('/api/auth/logout', { method: 'POST' }).catch(() => {});
      show([[secondary, 'Close', () => backToApp('cancelled')]], 'Finish setup first', 'Open the panel in a browser to finish setting up your account, then try again.');
      return;
    }
    offerConnect(res.user);
  } catch (err) {
    say(err.name === 'NotAllowedError' ? 'Passkey sign-in was cancelled.' : (err.message || 'Passkey sign-in failed.'));
  } finally {
    primary.disabled = false;
  }
}

function offerConnect(user) {
  const who = user?.displayName || user?.username || 'your account';
  show(
    [
      [primary, 'Connect', connect],
      [secondary, 'Cancel', cancel],
    ],
    'Connect the WebDep app?',
    `Signed in as ${who}. “${deviceName}” will be able to manage this panel until you remove it in My sessions.`,
  );
}

async function cancel() {
  if (signedInHere) await json('/api/auth/logout', { method: 'POST' }).catch(() => {});
  backToApp('cancelled');
}

async function connect() {
  primary.disabled = true;
  say('');
  try {
    const { code } = await json('/api/auth/device-pair/code', { method: 'POST', body: { name: deviceName, challenge } });
    // Leave no browser session behind if this page created it.
    if (signedInHere) await json('/api/auth/logout', { method: 'POST' }).catch(() => {});
    say('Connected. Returning to the app…', true);
    backToApp(`paired?code=${encodeURIComponent(code)}&state=${encodeURIComponent(returnState)}`);
  } catch (err) {
    primary.disabled = false;
    say(err.message || 'Could not connect the app.');
  }
}

async function init() {
  if (!/^[A-Za-z0-9_-]{43}$/.test(challenge) || !/^[A-Za-z0-9_-]{8,64}$/.test(returnState)) {
    show([], 'Open this from the app', 'This page is only for signing in to the WebDep iPhone app. Start from the app.');
    return;
  }
  try {
    const me = await json('/api/auth/me');
    csrf = me.csrf || '';
    offerConnect(me.user);
    secondary.textContent = 'Cancel';
  } catch {
    show(
      [
        [primary, 'Sign in with passkey', passkeySignIn],
        [secondary, 'Cancel', () => backToApp('cancelled')],
      ],
      'Sign in to connect the app',
      'Use a passkey you already made on this panel. Face ID or Touch ID will ask you to confirm.',
    );
  }
}

init().catch((err) => say(err.message || 'Could not load this page.'));
