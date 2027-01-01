/**
 * Health: the Health tab of an app, and Admin › Server Health for all servers.
 * Both read the overview the panel already keeps, so they show the same numbers as the home page.
 */

import { state, setHtmlIfChanged, escapeHtml, formatDuration, getSelectedProject, isProjectOnline, isProjectMaintenance, nodeLabel } from './state.js';
import { formatBytesShort } from './app_usage.js';
import { icon } from './icons.js';
import { appStack } from './app_stack.js';
import { isGameServer } from './state.js';
import { gameForType, gameMarkHtml } from './games.js';
import { cardTones } from './tones.js';

const tone = (pct) => (pct >= 85 ? 'rose' : pct >= 65 ? 'amber' : 'green');
const nodes = () => (state.overview?.nodes?.length ? state.overview.nodes : []);

function bars(n) {
  const card = (label, value, pct, sub) => `
    <div class="stat-card">
      <div class="stat-label">${label}<span>${sub}</span></div>
      <div class="stat-value">${value}</div>
      <div class="progress-bar"><div class="progress-fill ${tone(pct)}" style="width: ${Math.min(100, pct)}%;"></div></div>
    </div>`;
  return `<div class="grid-3">
    ${card('CPU', `${Math.round(n.cpuPct || 0)}%`, n.cpuPct || 0, `${n.cpuCores || 1} core${n.cpuCores === 1 ? '' : 's'}`)}
    ${card('Memory', `${n.memPct || 0}%`, n.memPct || 0, `${formatBytesShort(n.memUsed || 0)} of ${formatBytesShort(n.memTotal || 0)}`)}
    ${card('Disk', `${n.diskPct || 0}%`, n.diskPct || 0, `${formatBytesShort(n.diskFree || 0)} free`)}
  </div>`;
}

function appState(p) {
  const r = (state.overview?.resources || []).find((x) => Number(x.projectId ?? x.project_id) === p.id);
  const online = isProjectOnline(p, r);
  const maintenance = isProjectMaintenance(p, r);
  const startedAt = Number(p.app_started_at || 0);
  return {
    r,
    badge: online ? '<span class="badge badge-success">Online</span>' : maintenance ? '<span class="badge badge-warning">Maintenance</span>' : '<span class="badge badge-danger">Stopped</span>',
    online,
    since: online && startedAt ? formatDuration(Math.max(0, (Date.now() - startedAt) / 1000)) : '–',
    disk: r?.diskFormatted || p.diskFormatted || '–',
    sha: p.deployed_sha ? `<span class="sha-pill">${escapeHtml(window.shortSha(p.deployed_sha))}</span>` : 'Not deployed',
    item: (state.overview?.projects || []).find((x) => x.project?.id === p.id),
  };
}

const row = ([label, value]) => `<div class="kv"><span>${label}</span><b>${value}</b></div>`;

export function renderAppHealth() {
  const body = document.getElementById('app-health-body');
  const p = getSelectedProject();
  if (!body || !p) return;
  const s = appState(p);
  const node = nodes().find((n) => Number(n.id) === Number(p.node_id)) || nodes().find((n) => n.isLocal);
  const last = s.item?.lastSuccess || s.item?.last_success;
  setHtmlIfChanged(body, `
    <div class="grid-2">
      <div class="card pad">
        <h2 class="card-heading">This app</h2>
        ${[
          ['Status', s.badge],
          ['Running for', s.since],
          ['Process', s.online && (s.r?.pid || p.app_pid) ? `PID ${s.r?.pid || p.app_pid}` : '–'],
          ['CPU and memory', s.online && s.r ? `${(s.r.cpuPct || 0).toFixed(1)}%, ${escapeHtml(s.r.memoryFormatted || '0 MB')}` : '–'],
          ['Disk', escapeHtml(s.disk)],
          ['Live commit', s.sha],
          ['Last successful deploy', last?.finished_at || last?.started_at ? escapeHtml(window.formatRelativeTime(last.finished_at || last.started_at)) : '–'],
        ].map(row).join('')}
      </div>
      <div class="card pad">
        <h2 class="card-heading">${node ? escapeHtml(nodeLabel(node)) : 'Server'}</h2>
        ${node ? [
          ['Status', node.status === 'online' || node.isLocal ? '<span class="badge badge-success">Online</span>' : `<span class="badge badge-warning">${escapeHtml(node.status)}</span>`],
          ['CPU', `${Math.round(node.cpuPct || 0)}% of ${node.cpuCores || 1} core${node.cpuCores === 1 ? '' : 's'}`],
          ['Memory', `${node.memPct || 0}% of ${formatBytesShort(node.memTotal || 0)}`],
          ['Disk', `${node.diskPct || 0}% used, ${formatBytesShort(node.diskFree || 0)} free`],
          ['Public address', `<span class="mono">${escapeHtml(node.publicIp || '–')}</span>`],
          ['Web server', 'Caddy, with automatic HTTPS'],
        ].map(row).join('') : '<p class="page-note">This server is not in the list right now.</p>'}
      </div>
    </div>`);
}

export function renderServerHealth() {
  const body = document.getElementById('server-health-body');
  if (!body) return;
  const list = nodes();
  const tones = cardTones(state.projects);
  const extra = (n) => (state.nodes || []).find((x) => Number(x.id) === Number(n.id)) || {};
  setHtmlIfChanged(body, `
    ${list.map((n) => {
    const m = extra(n).metrics || {};
    const up = n.status === 'online' || n.isLocal;
    return `<section class="card pad health-server">
        <header><h2 class="card-heading">${escapeHtml(nodeLabel(n))}</h2>${up ? '<span class="badge badge-success">Online</span>' : `<span class="badge badge-danger">${n.status === 'draining' ? 'Frozen' : 'Offline'}</span>`}
        <span class="page-note">${m.uptimeS ? `Up ${formatDuration(m.uptimeS)}` : ''}${n.publicIp ? ` · ${escapeHtml(n.publicIp)}` : ''} · In ${formatBytesShort(n.inboundBps || 0)}/s, out ${formatBytesShort(n.outboundBps || 0)}/s</span></header>
        ${bars(n)}
      </section>`;
  }).join('') || '<p class="page-note">No servers yet.</p>'}
    <div class="card">
      <div class="card-header"><h2 class="card-heading">Apps</h2></div>
      <div class="table-responsive"><table class="table">
        <thead><tr><th>App</th><th>Status</th><th>Running for</th><th>Live commit</th><th>Disk</th></tr></thead>
        <tbody>${(state.projects || []).map((p) => {
    const s = appState(p);
    const mark = isGameServer(p) ? gameMarkHtml(gameForType(p.project_type), 20) : icon(appStack(p).icon, { size: 20 });
    return `<tr class="is-link" onclick="openWebsiteWorkspace(${p.id}, 'monitor')"><td><span class="table-app"><span class="tone-icon" style="--tone:${tones[p.id]}">${mark}</span><strong>${escapeHtml(p.name)}</strong></span></td><td>${s.badge}</td><td>${s.since}</td><td>${s.sha}</td><td class="mono">${escapeHtml(s.disk)}</td></tr>`;
  }).join('') || '<tr><td colspan="5">No apps yet.</td></tr>'}</tbody>
      </table></div>
    </div>`);
}
