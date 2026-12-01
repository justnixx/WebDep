/**
 * App workspace › Dependencies tab: packages from package.json / requirements.txt with the version
 * installed in the folder the app runs from (GET /api/projects/:id/dependencies, read-only).
 */

import { escapeHtml, getSelectedProject } from './state.js';
import { api } from './api.js';

function statusBadge(dep) {
  if (!dep.installed) return '<span class="badge badge-warning">Not installed</span>';
  return `<span class="badge badge-success">${escapeHtml(dep.installed)}</span>`;
}

function groupHtml(g) {
  const missing = g.packages.filter((d) => !d.installed).length;
  const rows = g.packages.map((d) => `<tr>
    <td>${escapeHtml(d.name)}${d.dev ? ' <span class="acct-muted">dev</span>' : ''}</td>
    <td><code>${escapeHtml(d.wanted)}</code></td>
    <td>${statusBadge(d)}</td>
  </tr>`).join('');
  return `<div style="margin-bottom: 18px;">
    <div style="display: flex; justify-content: space-between; align-items: baseline; margin-bottom: 6px;">
      <strong>${escapeHtml(g.file)}</strong>
      <span class="acct-muted">${g.packages.length} ${g.packages.length === 1 ? 'package' : 'packages'}${missing ? `, ${missing} not installed` : ''}</span>
    </div>
    ${g.note ? `<p class="acct-muted">${escapeHtml(g.note)}</p>` : ''}
    ${g.packages.length ? `<div class="table-responsive"><table class="table">
      <colgroup><col style="width: 40%"><col style="width: 35%"><col style="width: 25%"></colgroup>
      <thead><tr><th>Package</th><th>Requested</th><th>Installed</th></tr></thead>
      <tbody>${rows}</tbody></table></div>` : '<p class="acct-muted">No packages listed.</p>'}
  </div>`;
}

export async function loadAppDependencies(project) {
  const body = document.getElementById('app-deps-body');
  const badge = document.getElementById('app-deps-badge');
  if (!body || !project) return;
  body.dataset.projectId = String(project.id);
  body.innerHTML = '<p class="acct-muted">Reading installed packages</p>';
  if (badge) badge.textContent = '';
  try {
    const report = await api(`/api/projects/${project.id}/dependencies`, { noCache: true });
    if (body.dataset.projectId !== String(project.id)) return; // another app was opened meanwhile
    const groups = report.groups || [];
    const total = groups.reduce((n, g) => n + g.packages.length, 0);
    const missing = groups.reduce((n, g) => n + g.packages.filter((d) => !d.installed).length, 0);
    if (badge) {
      badge.textContent = groups.length ? (missing ? `${missing} of ${total} missing` : `${total} installed`) : '';
      badge.className = `badge ${missing ? 'badge-warning' : 'badge-neutral'}`;
    }
    body.innerHTML = groups.length
      ? groups.map(groupHtml).join('')
      : '<p class="acct-muted">No package.json or requirements.txt in this app\'s folder.</p>';
  } catch (err) {
    body.innerHTML = `<p class="acct-muted">${escapeHtml(err.message)}</p>`;
  }
}

document.getElementById('app-deps-refresh')?.addEventListener('click', () => {
  void loadAppDependencies(getSelectedProject());
});
