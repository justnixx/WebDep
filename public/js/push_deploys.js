/**
 * App › Settings › Deploy on every push: the address and secret GitHub needs to tell the panel
 * about new commits. Turning it on or off is part of the app's own settings above it.
 */

import { escapeHtml, showConfirmDialog, showCopyDialog } from './state.js';
import { api, toast } from './api.js';

export function renderPushDeploys(host, project, allowed) {
  if (!host) return;
  const fromGit = project.repo_url && project.repo_url !== 'local';
  host.hidden = !allowed || !fromGit;
  if (host.hidden) return;
  const url = `${window.location.origin}/api/webhooks/github/${project.slug}`;
  const key = `${project.id}:${Boolean(project.auto_deploy)}`;
  if (host.dataset.key === key) return;
  host.dataset.key = key;
  host.innerHTML = `
    <div class="card pad">
      <div class="card-heading-row"><h2 class="card-heading">Deploy on every push</h2>${project.auto_deploy ? '<span class="badge badge-success">On</span>' : '<span class="badge badge-neutral">Off</span>'}</div>
      <p class="page-note">${project.auto_deploy
    ? 'New commits are deployed as soon as GitHub reports them.'
    : 'Turn on "Deploy on every push" in the settings above to deploy new commits by themselves.'} In GitHub, open the repository's Settings, then Webhooks, and add this address with content type application/json.</p>
      <label class="form-label" for="push-url">Webhook address</label>
      <div class="input-row"><input type="text" id="push-url" class="form-control mono" readonly value="${escapeHtml(url)}"><button type="button" class="btn btn-secondary" data-push-copy>Copy</button></div>
      <button type="button" class="btn btn-secondary" data-push-secret>Create a new secret</button>
      <span class="form-hint">GitHub signs every message with the secret. A new one replaces the old one.</span>
    </div>`;
  host.querySelector('[data-push-copy]').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(url);
      toast('Address copied.', 'success');
    } catch (_) {
      host.querySelector('#push-url').select();
      toast('Press Ctrl C to copy the address.', 'info');
    }
  });
  host.querySelector('[data-push-secret]').addEventListener('click', async () => {
    const ok = await showConfirmDialog({
      title: 'Create a new secret',
      message: 'The secret that GitHub uses now stops working. Paste the new one into the webhook on GitHub.',
      confirmText: 'Create secret',
    });
    if (!ok) return;
    try {
      const res = await api(`/api/projects/${project.id}/webhook-secret/rotate`, { method: 'POST' });
      await showCopyDialog({ title: 'Webhook secret', message: 'Paste this into the "Secret" field of the webhook on GitHub. It is shown only once.', value: res.webhook_secret || res.webhookSecret });
    } catch (err) {
      toast(err.message, 'error');
    }
  });
}
