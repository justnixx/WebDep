/**
 * WebDep API & Toast Subsystem
 * High-performance network requests, stale-while-revalidate client caching, and toasts
 */

import { state, clientCache, inflightGets, persistCacheToSession, getCacheTtlMs, getCacheEpoch, invalidateClientCache, showLimitDialog } from './state.js';
import { animateToastEnter, animateToastExit } from './motion_ui.js';


let panelReachable = true;

/** Keeps the pill in the header honest: green only while the panel answers. */
function setPanelReachable(reachable) {
  if (reachable === panelReachable) return;
  panelReachable = reachable;
  const dot = document.getElementById('server-status-dot');
  dot?.classList.toggle('online', reachable);
  dot?.classList.toggle('offline', !reachable);
  const text = document.getElementById('server-status-text');
  if (text) text.textContent = reachable ? 'Server Online' : 'Server Offline';
}

export const isPanelReachable = () => panelReachable;

// The text to show for a failed request. Proxies such as Cloudflare answer in place of the panel,
// with an object of their own, when a request runs longer than they allow.
export function failureText(status, data, statusText = '') {
  if (typeof data?.error === 'string' && data.error) return data.error;
  if ([504, 522, 524].includes(status)) {
    return 'The connection was cut because this took long. It may still be running on the server; check again in a few minutes.';
  }
  const text = [data, data?.error?.message, data?.message, data?.detail, data?.title, statusText]
    .find((t) => typeof t === 'string' && t.trim());
  return text || `The request failed (${status}).`;
}

async function networkFetch(path, options = {}) {
  const headers = {
    'Accept': 'application/json',
    ...(options.headers || {}),
  };
  if (state.csrf && options.method && options.method !== 'GET') {
    headers['X-CSRF-Token'] = state.csrf;
  }
  const fetchOpts = { ...options };
  if (fetchOpts.noCache) {
    fetchOpts.cache = 'no-store';
  }
  if (fetchOpts.body && typeof fetchOpts.body === 'object' && !(fetchOpts.body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
    fetchOpts.body = JSON.stringify(fetchOpts.body);
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), fetchOpts.timeoutMs || 15000);

  let res;
  let data;
  try {
    res = await fetch(path, {
      credentials: 'same-origin',
      signal: controller.signal,
      ...fetchOpts,
      headers,
    });
    // Read inside the time limit: an answer cut off halfway must not hold up later refreshes.
    const isJson = (res.headers.get('content-type') || '').includes('application/json');
    data = isJson ? await res.json() : await res.text();
  } catch (err) {
    if (err.name !== 'AbortError') {
      setPanelReachable(false);
      throw new Error('The panel cannot be reached. Check your connection or the server.');
    }
    throw new Error('The server took too long to answer. The change may still be running; reload in a moment.');
  } finally {
    clearTimeout(timeoutId);
  }

  // A reverse proxy in front of a stopped panel answers in its place, without a message.
  setPanelReachable(!([502, 503, 504].includes(res.status) && !data));

  if (
    res.status === 401
    && !path.startsWith('/api/auth/login')
    && !path.startsWith('/api/auth/logout')
    && !path.startsWith('/api/auth/2fa/verify-login')
    && !path.startsWith('/api/auth/passkeys/login/')
  ) {
    invalidateClientCache();
    const loginView = document.getElementById('login-view');
    if (!loginView || loginView.style.display !== 'flex') {
      showLogin();
    }
    throw new Error('Session expired. Please log in again.');
  }

  // The rule was turned on while this user was signed in: show the step instead of failing everywhere.
  if (
    res.status === 403
    && ['password_change_required', 'two_factor_required'].includes(data?.code)
    && document.body.classList.contains('auth-verified')
  ) {
    void window.initAuth?.();
  }

  if (!res.ok) {
    let errorMsg = failureText(res.status, data, res.statusText);
    // Refusals caused by an app limit carry a tag; explain them in a dialog and show the clean text.
    const limit = /^\[app-limit:(\w+)\]\s*/.exec(errorMsg);
    if (limit) {
      errorMsg = errorMsg.slice(limit[0].length);
      void showLimitDialog(limit[1], errorMsg);
    }
    throw Object.assign(new Error(errorMsg), { status: res.status });
  }

  return data;
}

async function api(path, options = {}) {
  const method = (options.method || 'GET').toUpperCase();

  // Any mutation immediately invalidates client cache so subsequent reads are 100% fresh
  if (method !== 'GET') {
    const result = await networkFetch(path, options);
    invalidateClientCache();
    return result;
  }

  const ttl = options.noCache ? 0 : getCacheTtlMs(path);
  const now = Date.now();

  if (ttl > 0 && clientCache.has(path)) {
    const entry = clientCache.get(path);
    const age = now - entry.ts;
    if (age <= ttl) {
      // Fresh cache hit -> 0ms instant return
      return entry.data;
    }
    if (age <= ttl * 6) {
      // Stale-While-Revalidate -> return cached data in 0ms and refresh silently in background
      if (!inflightGets.has(path)) {
        const bgEpoch = getCacheEpoch();
        const bgPromise = networkFetch(path, options)
          .then((fresh) => {
            if (getCacheEpoch() === bgEpoch) {
              clientCache.set(path, { data: fresh, ts: Date.now(), ttl });
              persistCacheToSession();
            }
            return fresh;
          })
          .catch(() => {})
          .finally(() => inflightGets.delete(path));
        inflightGets.set(path, bgPromise);
      }
      return entry.data;
    }
  }

  // Deduplicate concurrent identical GET requests unless caller explicitly bypassed cache
  if (!options.noCache && inflightGets.has(path)) {
    return inflightGets.get(path);
  }

  const reqEpoch = getCacheEpoch();
  const reqPromise = networkFetch(path, options)
    .then((data) => {
      if (ttl > 0 && getCacheEpoch() === reqEpoch) {
        clientCache.set(path, { data, ts: Date.now(), ttl });
        persistCacheToSession();
      }
      return data;
    })
    .finally(() => {
      if (inflightGets.get(path) === reqPromise) {
        inflightGets.delete(path);
      }
    });

  if (!options.noCache) {
    inflightGets.set(path, reqPromise);
  }
  return reqPromise;
}

function prefetchWebsiteWorkspace(projectId) {
  const pid = Number(projectId);
  if (!pid) return;
  const endpoints = [
    `/api/deployments?project=${pid}&limit=200`,
    `/api/projects/${pid}/commits`,
    `/api/projects/${pid}/releases`,
    `/api/audit?projectId=${pid}&limit=500`,
  ];
  if (typeof window.hasPower === 'function' ? window.hasPower('env', { projectId: pid }) : false) endpoints.push(`/api/projects/${pid}/env`);

  // Run non-blocking background warm-up
  setTimeout(() => {
    for (const url of endpoints) {
      if (!clientCache.has(url)) {
        api(url).catch(() => {});
      }
    }
  }, 10);
}

function prefetchDatabaseWorkspace(dbId) {
  const did = Number(dbId);
  if (!did) return;
  const endpoints = [
    `/api/databases/${did}/files?path=`,
    `/api/audit?databaseId=${did}&limit=500`,
  ];
  setTimeout(() => {
    for (const url of endpoints) {
      if (!clientCache.has(url)) {
        api(url).catch(() => {});
      }
    }
  }, 10);
}
window.prefetchDatabaseWorkspace = prefetchDatabaseWorkspace;

// ============================================================================
// Toasts
// ============================================================================
export function toast(message, type = 'info', duration = 4000) {
  const container = document.getElementById('toast-container');
  if (!container) return;
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.textContent = message;
  container.appendChild(el);
  animateToastEnter(el);
  setTimeout(() => {
    animateToastExit(el);
  }, duration);
}



window.networkFetch = networkFetch;
window.api = api;
window.prefetchWebsiteWorkspace = prefetchWebsiteWorkspace;
window.toast = toast;

// For work that can take minutes. The panel answers with a task id when it is not done soon, so no
// proxy cuts the request off, and the result is asked for until it is there.
export async function apiLong(path, options = {}) {
  let res = await api(path, options);
  let lost = 0;
  while (res?.taskId) {
    try {
      res = await api(`/api/tasks/${encodeURIComponent(res.taskId)}`, { noCache: true, timeoutMs: 40000 });
      lost = 0;
    } catch (err) {
      // A failed task and a lost connection both end up here; only the second is worth another try.
      if (err.status && ![502, 503, 504, 522, 524].includes(err.status)) throw err;
      lost += 1;
      if (lost > 10) throw err;
      await new Promise((resolve) => setTimeout(resolve, 3000));
    }
  }
  invalidateClientCache();
  return res;
}

export { networkFetch, api, prefetchWebsiteWorkspace, prefetchDatabaseWorkspace };
