/** Admin › Panel Backups: copies of the panel's own data (settings, users, history). */

import { escapeHtml, formatDate, formatRelativeTime, showConfirmDialog } from './state.js';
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
    const { backups = [], keepDaily, keepManual } = await api('/api/system/backups', { noCache: true });
    // What is being typed stays.
    if (!byId('panel-backups-keep').contains(document.activeElement)) {
      byId('panel-backups-daily').value = keepDaily ?? '';
      byId('panel-backups-manual').value = keepManual ?? '';
    }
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
        <td style="text-align: right; white-space: nowrap;"><a class="btn btn-secondary btn-sm" href="/api/system/backups/${encodeURIComponent(b.name)}" download>Download</a>
          <button type="button" class="btn btn-danger btn-sm" data-delete="${escapeHtml(b.name)}">Delete</button></td>
      </tr>`).join('') : emptyRow(5, 'package', 'No backups yet', 'The panel makes one every day.');
  } catch (err) {
    body.innerHTML = `<tr><td colspan="5">${escapeHtml(err.message)}</td></tr>`;
  }
}

byId('panel-backups-body')?.addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-delete]');
  if (!btn) return;
  const name = btn.dataset.delete;
  const ok = await showConfirmDialog({
    title: 'Delete panel backup',
    message: `Delete ${name.replace(/\.dump$/, '')} for good? This cannot be undone.`,
    confirmText: 'Delete Backup',
    danger: true,
  });
  if (!ok) return;
  btn.disabled = true;
  try {
    await api(`/api/system/backups/${encodeURIComponent(name)}`, { method: 'DELETE' });
    toast('Panel backup deleted.', 'info');
  } catch (err) {
    toast(`Delete failed: ${err.message}`, 'error');
  }
  await loadPanelBackups();
});

byId('panel-backups-keep')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = e.target.querySelector('[type="submit"]');
  btn.disabled = true;
  try {
    await api('/api/settings', {
      method: 'PUT',
      body: { db_backup_keep: byId('panel-backups-daily').value, db_manual_backup_keep: byId('panel-backups-manual').value },
    });
    toast('Saved.', 'success');
  } catch (err) {
    toast(`Save failed: ${err.message}`, 'error');
  } finally {
    btn.disabled = false;
  }
});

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
