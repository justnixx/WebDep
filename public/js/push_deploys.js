/**
 * App › Settings › Code › Webhook: the address and secret GitHub needs to tell the panel
 * about new commits. Turning it on or off is on the Code card.
 */

import { escapeHtml, showConfirmDialog, showCopyDialog } from './state.js';
import { api, toast } from './api.js';

export function renderPushDeploys(host, project) {
  const { protocol, hostname } = window.location;
  const privateHost = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[|.*\.local$)/i.test(hostname);
  const url = `${window.location.origin}/api/webhooks/github/${project.slug}`;
  host.innerHTML = `
    <p class="page-note">${project.auto_deploy
    ? 'New commits are deployed as soon as GitHub reports them.'
    : 'Deploy on every push is off. Turn it on under Code to deploy new commits by themselves.'}</p>
    <p class="page-note">In GitHub, open the repository's Settings, then Webhooks, and add this address and secret. Only pushes to the branch ${escapeHtml(project.branch || 'main')} are deployed.</p>
    ${privateHost ? '<p class="page-note is-warning">GitHub cannot reach this address. Open the panel through its public domain and come back here.</p>' : protocol !== 'https:' ? '<p class="page-note is-warning">This address is not encrypted. Open the panel through its domain with HTTPS before you copy it.</p>' : ''}
    <div class="form-group"><label class="form-label" for="push-url">Webhook address</label>
    <div class="input-row"><input type="text" id="push-url" class="form-control mono" readonly value="${escapeHtml(url)}"><button type="button" class="btn btn-secondary" data-push-copy>Copy</button></div></div>
    <div class="form-group"><span class="form-label">Secret</span>
    <div><button type="button" class="btn btn-secondary" data-push-secret>Create a new secret</button></div>
    <span class="form-hint">GitHub signs every message with the secret. A new one replaces the old one.</span></div>`;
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
