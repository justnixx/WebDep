/**
 * App workspace › Dependencies tab: packages from package.json / requirements.txt with the version
 * installed in the folder the app runs from (GET /api/projects/:id/dependencies, read-only).
 */

import { escapeHtml, getSelectedProject } from './state.js';
import { api } from './api.js';
import { icon } from './icons.js';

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
  const tool = g.file.endsWith('.json') ? ['nodejs', '#5fbf4a'] : ['python', '#5b9bff'];
  return `<section class="card">
    <div class="card-header deps-head"><span class="tone-icon" style="--tone:${tool[1]}">${icon(tool[0], { size: 21 })}</span>
      <div><h2 class="card-heading">${escapeHtml(g.file)}</h2><p>${g.packages.length} ${g.packages.length === 1 ? 'package' : 'packages'}</p></div>
      <span class="badge ${missing ? 'badge-warning' : 'badge-success'}">${missing ? `${missing} not installed` : 'All installed'}</span></div>
    ${g.note ? `<p class="page-note deps-note">${escapeHtml(g.note)}</p>` : ''}
    ${g.packages.length ? `<div class="table-responsive"><table class="table">
      <colgroup><col style="width: 40%"><col style="width: 35%"><col style="width: 25%"></colgroup>
      <thead><tr><th>Package</th><th>Requested</th><th>Installed</th></tr></thead>
      <tbody>${rows}</tbody></table></div>` : '<p class="page-note deps-note">No packages listed.</p>'}
  </section>`;
}

export async function loadAppDependencies(project) {
  const body = document.getElementById('app-deps-body');
  if (!body || !project) return;
  body.dataset.projectId = String(project.id);
  body.innerHTML = '<p class="card pad page-note">Reading installed packages</p>';
  try {
    const report = await api(`/api/projects/${project.id}/dependencies`, { noCache: true });
    if (body.dataset.projectId !== String(project.id)) return; // another app was opened meanwhile
    const groups = report.groups || [];
    body.innerHTML = groups.length
      ? groups.map(groupHtml).join('')
      : `<div class="card empty-state"><span class="tone-icon tone-icon-lg" style="--tone:#9aa3b2">${icon('package', { size: 28 })}</span><h3>No packages found</h3><p>This app has no package.json or requirements.txt. ${project.project_kind === 'service' ? 'When you add one, its packages are listed here.' : 'When you add one and deploy, its packages are listed here.'}</p></div>`;
  } catch (err) {
    body.innerHTML = `<p class="card pad page-note">${escapeHtml(err.message)}</p>`;
  }
}

document.getElementById('app-deps-refresh')?.addEventListener('click', () => {
  void loadAppDependencies(getSelectedProject());
});
