/** Admin › Panel Backups: copies of the panel's own data (settings, users, history). */

import { escapeHtml, formatDate, formatRelativeTime } from './state.js';
import { api, toast } from './api.js';
import { emptyRow } from './admin_pages.js';

const WHY = { daily: 'Every day', manual: 'Made by hand', 'pre-upgrade': 'Before a change of the panel database' };
const byId = (id) => document.getElementById(id);

function size(bytes) {
  const mb = Number(bytes || 0) / 1048576;
  return mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.max(1, Math.round(Number(bytes || 0) / 1024))} KB`;
}

export async function loadPanelBackups() {
  const body = byId('panel-backups-body');
  if (!body) return;
  try {
    const { backups = [] } = await api('/api/system/backups', { noCache: true });
    const total = backups.reduce((sum, b) => sum + Number(b.size || 0), 0);
    byId('panel-backups-strip').innerHTML = [
      [backups.length, 'Backups'],
      [size(total), 'In total'],
      [backups.length ? formatRelativeTime(backups[0].createdAt) : 'Never', 'Last one'],
    ].map(([v, l]) => `<div><strong>${escapeHtml(String(v))}</strong>${l}</div>`).join('');
    body.innerHTML = backups.length ? backups.map((b) => `<tr>
        <td><strong class="mono">${escapeHtml(b.name.replace(/\.dump$/, ''))}</strong></td>
        <td>${escapeHtml(WHY[b.kind] || b.kind)}</td>
        <td class="mono">${size(b.size)}</td>
        <td title="${escapeHtml(formatDate(b.createdAt))}">${escapeHtml(formatRelativeTime(b.createdAt))}</td>
        <td style="text-align: right;"><a class="btn btn-secondary btn-sm" href="/api/system/backups/${encodeURIComponent(b.name)}" download>Download</a></td>
      </tr>`).join('') : emptyRow(5, 'package', 'No backups yet', 'The panel makes one every day.');
  } catch (err) {
    body.innerHTML = `<tr><td colspan="5">${escapeHtml(err.message)}</td></tr>`;
  }
}

byId('panel-backup-now')?.addEventListener('click', async () => {
  const btn = byId('panel-backup-now');
  btn.disabled = true;
  btn.innerHTML = '<span class="btn-spinner"></span> Backing up';
  try {
    await api('/api/system/backups', { method: 'POST', timeoutMs: 600000 });
    toast('The panel was backed up.', 'success');
  } catch (err) {
    toast(`Backup failed: ${err.message}`, 'error', 10000);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Back up now';
    await loadPanelBackups();
  }
});
