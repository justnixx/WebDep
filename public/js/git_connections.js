/**
 * Git connections: each user's own GitHub tokens (My account) and the "Access via" picker in the
 * website/service modals. Tokens are private: nobody else, admins included, sees or uses them.
 * Rules are enforced by the server (src/git_credentials.rs); this file only reflects them.
 */

import { escapeHtml, showConfirmDialog, formatRelativeTime } from './state.js';
import { api, toast } from './api.js';

const byId = (id) => document.getElementById(id);
const NO_TOKEN = '';
const OTHERS_TOKEN = 'other';

// ============================================================================
// "Access via" picker in the website / service modals
// ============================================================================

/**
 * Fills the picker with "Public repository" plus the caller's own tokens. When editing an app
 * linked to someone else's token, that link is shown as a kept-as-is choice.
 */
export async function initCredentialSelect(selectId, projectId = null) {
  const sel = byId(selectId);
  const hint = byId(`${selectId}-hint`);
  if (!sel) return;
  sel.innerHTML = '<option value="">Public repository (no token)</option>';
  sel.dataset.initial = NO_TOKEN;
  let mine = [];
  try {
    mine = await api('/api/git-credentials', { noCache: true });
  } catch (_) {
    mine = [];
  }
  let access = null;
  if (projectId) {
    try {
      access = await api(`/api/projects/${projectId}/git-access`, { noCache: true });
    } catch (_) {
      access = null;
    }
  }
  if (access?.linked && !access.mine) {
    sel.insertAdjacentHTML('beforeend', `<option value="${OTHERS_TOKEN}">${escapeHtml(access.owner || 'Another user')}'s token (kept)</option>`);
  }
  sel.insertAdjacentHTML('beforeend', mine.map((c) => {
    const who = c.githubLogin ? ` · ${c.githubLogin}` : '';
    return `<option value="${c.id}">My token: ${escapeHtml(c.label)}${escapeHtml(who)} (${escapeHtml(c.tokenHint)})</option>`;
  }).join(''));
  const initial = access?.linked ? (access.mine ? String(access.credentialId) : OTHERS_TOKEN) : NO_TOKEN;
  sel.value = initial;
  sel.dataset.initial = initial;
  if (hint) {
    hint.textContent = mine.length
      ? 'Private repositories need one of your tokens. Others who can deploy this app pull with it, for this repository only.'
      : 'Private repository? Add your GitHub token under My account > Git connections.';
  }
}

/** Value for `git_credential_id` when creating an app. */
export function credentialForCreate(selectId) {
  const v = byId(selectId)?.value || NO_TOKEN;
  return /^\d+$/.test(v) ? Number(v) : null;
}

/** After editing an app: link or unlink only when the user changed the picker. */
export async function saveCredentialChoice(projectId, selectId) {
  const sel = byId(selectId);
  if (!sel || sel.value === sel.dataset.initial || sel.value === OTHERS_TOKEN) return;
  await api(`/api/projects/${projectId}/git-access`, {
    method: 'PUT',
    body: { credentialId: /^\d+$/.test(sel.value) ? Number(sel.value) : null },
  });
}

/** A repository picked from "Browse repos" selects the token that can read it. */
export function selectCredentialForRepo(selectId, credentialId) {
  const sel = byId(selectId);
  if (sel && credentialId && sel.querySelector(`option[value="${credentialId}"]`)) sel.value = String(credentialId);
}

// ============================================================================
// My account > Git connections
// ============================================================================

function credentialRows(list) {
  if (!list.length) {
    return '<p class="acct-muted">No GitHub tokens yet. Add one to deploy your private repositories.</p>';
  }
  return `<div class="table-responsive"><table class="table acct-table"><thead><tr>
    <th>Token</th><th>GitHub account</th><th>Used by</th><th>Last used</th><th></th>
  </tr></thead><tbody>${list.map((c) => `<tr>
    <td>${escapeHtml(c.label)} <span class="acct-muted">${escapeHtml(c.tokenHint)}</span></td>
    <td>${escapeHtml(c.githubLogin || '-')}</td>
    <td>${c.projects.length ? escapeHtml(c.projects.join(', ')) : '<span class="acct-muted">No apps</span>'}</td>
    <td>${c.lastUsedAt ? escapeHtml(formatRelativeTime(c.lastUsedAt)) : 'Never'}</td>
    <td style="text-align:right"><button type="button" class="btn btn-danger btn-sm" data-git-delete="${c.id}"
      data-git-label="${escapeHtml(c.label)}" data-git-apps="${escapeHtml(c.projects.join(', '))}">Delete</button></td>
  </tr>`).join('')}</tbody></table></div>`;
}

export async function loadMyGitConnections() {
  const body = byId('account-git-body');
  if (!body) return;
  try {
    const list = await api('/api/git-credentials', { noCache: true });
    body.innerHTML = credentialRows(list);
  } catch (err) {
    body.innerHTML = `<p class="acct-muted">${escapeHtml(err.message)}</p>`;
  }
}

async function deleteCredential(btn) {
  const id = btn.getAttribute('data-git-delete');
  const label = btn.getAttribute('data-git-label') || 'this token';
  const apps = btn.getAttribute('data-git-apps');
  const appsLine = apps ? ` These apps will no longer be able to pull from their repository until a token is linked again: ${apps}.` : '';
  const ok = await showConfirmDialog({
    title: 'Delete token',
    message: `Remove the token "${label}" from WebDep?${appsLine} This does not revoke it on GitHub.`,
    confirmText: 'Delete',
    danger: true,
  });
  if (!ok) return;
  try {
    await api(`/api/git-credentials/${id}`, { method: 'DELETE' });
    toast('Token deleted.', 'success');
    await loadMyGitConnections();
  } catch (err) {
    toast(err.message, 'error');
  }
}

byId('account-git-body')?.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-git-delete]');
  if (btn) void deleteCredential(btn);
});

byId('account-git-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const tokenEl = byId('account-git-token');
  const labelEl = byId('account-git-label');
  const btn = byId('account-git-add');
  if (!tokenEl?.value.trim()) {
    toast('Paste a GitHub token first.', 'warning');
    return;
  }
  if (btn) btn.disabled = true;
  try {
    const c = await api('/api/git-credentials', {
      method: 'POST',
      body: { label: labelEl?.value || '', token: tokenEl.value },
    });
    tokenEl.value = '';
    if (labelEl) labelEl.value = '';
    toast(`Token added${c.githubLogin ? ` for GitHub user ${c.githubLogin}` : ''}.`, 'success');
    await loadMyGitConnections();
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    if (btn) btn.disabled = false;
  }
});

window.loadMyGitConnections = loadMyGitConnections;
