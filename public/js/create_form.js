/**
 * Port and branch fields of the create dialogs (websites, services, games, databases).
 * Ports always come from the server, which checks the machine; branches come from the repository.
 * Whatever the user typed stays, also when they switch to another type.
 */

import { api, toast } from './api.js';
import { credentialForCreate } from './git_connections.js';

const byId = (id) => document.getElementById(id);

// ============================================================================
// Port
// ============================================================================

/** "https://A.com/x, b.com" as ["a.com", "b.com"]. */
export function cleanDomainList(text) {
  return String(text || '').split(/[\n,;]+/)
    .map((d) => d.trim().replace(/^https?:\/\//i, '').split('/')[0].trim().toLowerCase())
    .filter(Boolean);
}

/**
 * Asks the server for the port a new app or database should use: the node's open ports one by one,
 * skipping used ones and ones something already listens on. Returns the port, or null after
 * telling the user that no port is available.
 */
export async function fetchSuggestedPort(nodeId, base = 3000) {
  const q = new URLSearchParams({ base: String(base) });
  if (nodeId) q.set('nodeId', String(nodeId));
  try {
    const res = await api(`/api/ports/suggest?${q}`, { noCache: true });
    return Number(res.port) || null;
  } catch (err) {
    if (!window.handleNoFreePort?.(err)) toast(`No port available: ${err.message}`, 'error');
    return null;
  }
}

/** Empties the port field for a new dialog and forgets what was typed or picked before. */
export function resetPortField(inputId) {
  const input = byId(inputId);
  if (!input) return;
  input.value = '';
  input.title = '';
  delete input.dataset.typed;
  delete input.dataset.pickedFor;
}

/**
 * Fills the port field with a free port. A typed port stays, and so does one already picked for
 * the same node and starting point, so switching types doesn't change it for no reason.
 */
export async function refreshSuggestedPort(inputId, nodeSelectId, base) {
  const input = byId(inputId);
  if (!input || (input.dataset.typed === '1' && input.value)) return;
  const nodeId = nodeSelectId ? Number(byId(nodeSelectId)?.value || 0) : 0;
  const wanted = `${nodeId}:${base}`;
  if (input.dataset.pickedFor === wanted) return;
  input.dataset.pickedFor = wanted;
  const port = await fetchSuggestedPort(nodeId, base);
  // Typed, reopened or switched again while waiting: a newer choice counts.
  if (input.dataset.pickedFor !== wanted || input.dataset.typed === '1') return;
  if (port) {
    input.value = String(port);
    input.title = 'Chosen automatically: this port is free on the node';
  } else {
    delete input.dataset.pickedFor;
  }
}

for (const id of ['website-port', 'service-port', 'db-create-port']) {
  byId(id)?.addEventListener('input', (e) => {
    e.target.dataset.typed = e.target.value ? '1' : '';
    delete e.target.dataset.pickedFor;
  });
}

/** Tells the user when the server had to give an app another port than the one they asked for. */
export function noteChangedPort(asked, saved) {
  if (asked && saved && Number(asked) !== Number(saved)) {
    toast(`Port ${asked} was already in use, so port ${saved} was assigned.`, 'warning', 8000);
  }
}

/** The app was created, but the web server did not take its domain. */
export function noteDomainProblem(created) {
  if (!created.caddyError) return;
  toast(`The domain does not work yet. Caddy says: ${created.caddyError}. Fix it, then save the domain again in Settings > Address.`, 'error', 15000);
}

// ============================================================================
// Branch
// ============================================================================

const lookups = new Map();

function setBranchNote(branchEl, text) {
  let note = byId(`${branchEl.id}-note`);
  if (!note) {
    note = document.createElement('div');
    note.id = `${branchEl.id}-note`;
    note.className = 'acct-muted';
    note.style.cssText = 'font-size: 11px; margin-top: 4px;';
    note.setAttribute('role', 'status');
    branchEl.insertAdjacentElement('afterend', note);
  }
  note.textContent = text;
}

function setBranchChoices(branchEl, branches) {
  let list = byId(`${branchEl.id}-list`);
  if (!list) {
    list = document.createElement('datalist');
    list.id = `${branchEl.id}-list`;
    branchEl.insertAdjacentElement('afterend', list);
    branchEl.setAttribute('list', list.id);
  }
  list.replaceChildren(...branches.map((name) => new Option(name, name)));
}

/** Prepares the branch field when a dialog opens. A saved app's branch counts as typed. */
export function resetBranchField(prefix, savedBranch = null) {
  const branchEl = byId(`${prefix}-branch`);
  if (!branchEl) return;
  branchEl.value = savedBranch || 'main';
  branchEl.dataset.touched = savedBranch ? '1' : '';
  lookups.set(prefix, (lookups.get(prefix) || 0) + 1);
  setBranchChoices(branchEl, []);
  setBranchNote(branchEl, '');
}

/** Reads the repository's branches, and uses its default one unless the user typed a branch. */
export async function lookUpBranches(prefix) {
  const branchEl = byId(`${prefix}-branch`);
  const repoUrl = byId(`${prefix}-repo`)?.value.trim() || '';
  if (!branchEl) return;
  const turn = (lookups.get(prefix) || 0) + 1;
  lookups.set(prefix, turn);
  setBranchNote(branchEl, '');
  if (!/^https?:\/\/[^/]+\/[^/]+\/[^/]+/i.test(repoUrl)) {
    setBranchChoices(branchEl, []);
    return;
  }
  let found;
  try {
    found = await api('/api/git/branches', {
      method: 'POST',
      body: { repoUrl, credentialId: credentialForCreate(`${prefix}-git-credential`) },
    });
  } catch (_) {
    // Private repository without a token, or a typing mistake: creating the app explains it.
    if (lookups.get(prefix) === turn) setBranchChoices(branchEl, []);
    return;
  }
  if (lookups.get(prefix) !== turn) return;
  setBranchChoices(branchEl, found.branches);
  if (branchEl.dataset.touched !== '1') {
    if (found.default) branchEl.value = found.default;
  } else if (found.branches.length && !found.branches.includes(branchEl.value.trim())) {
    setBranchNote(branchEl, `This repository has no branch "${branchEl.value.trim()}".`);
  }
}

for (const prefix of ['website', 'service']) {
  byId(`${prefix}-branch`)?.addEventListener('input', (e) => {
    e.target.dataset.touched = e.target.value.trim() ? '1' : '';
    setBranchNote(e.target, '');
  });
  let timer = null;
  byId(`${prefix}-repo`)?.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => void lookUpBranches(prefix), 600);
  });
  byId(`${prefix}-git-credential`)?.addEventListener('change', () => void lookUpBranches(prefix));
}

window.refreshSuggestedPort = refreshSuggestedPort;
