/**
 * Health: the Health tab of an app, and Admin › Server Health for all servers.
 * Both read the overview the panel already keeps, so they show the same numbers as the home page.
 */

import { state, setHtmlIfChanged, escapeHtml, formatDuration, formatRelativeTime, getAppNodeLabel, getSelectedDatabase, getSelectedProject, isGameServer, isProjectOnline, isRestarting, isProjectMaintenance, nodeLabel } from './state.js';
import { api } from './api.js';
import { icon } from './icons.js';
import { engineMeta } from './db_engines.js';
import { ago, barHtml, pct } from './uptime.js';
import { databasePid } from './app_glance.js';
import { formatBytesShort } from './app_usage.js';
import { appCell, emptyRow } from './admin_pages.js';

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
    badge: isRestarting(p) ? '<span class="badge badge-restarting">Restarting</span>' : online ? '<span class="badge badge-success">Online</span>' : maintenance ? '<span class="badge badge-warning">Maintenance</span>' : '<span class="badge badge-danger">Stopped</span>',
    online,
    since: online && startedAt ? formatDuration(Math.max(0, (Date.now() - startedAt) / 1000)) : '–',
    disk: r?.diskFormatted || p.diskFormatted || '–',
    sha: p.deployed_sha ? `<span class="sha-pill">${escapeHtml(window.shortSha(p.deployed_sha))}</span>` : 'Not deployed',
    item: (state.overview?.projects || []).find((x) => x.project?.id === p.id),
  };
}

const DB_STATES = { running: ['success', 'Online'], starting: ['warning', 'Starting'], restarting: ['restarting', 'Restarting'], stopping: ['warning', 'Stopping'], error: ['danger', 'Error'] };

function databaseRow(d, server) {
  const r = (state.overview?.resources || []).find((x) => Number(x.databaseId ?? x.database_id) === Number(d.id));
  const [colour, label] = DB_STATES[d.status] || ['danger', 'Stopped'];
  const startedAt = Number(d.startedAt || d.started_at || 0);
  const since = d.status === 'running' && startedAt ? formatDuration(Math.max(0, (Date.now() - startedAt) / 1000)) : '–';
  return `<tr class="is-link" onclick="openDatabaseWorkspace(${d.id}, 'monitor')"><td>${appCell('database', d.id, d.name, server)}</td><td><span class="badge badge-${colour}">${label}</span></td><td>${since}</td><td>${d.port || '–'}</td><td class="mono">${escapeHtml(d.diskFormatted || d.disk_formatted || r?.diskFormatted || '–')}</td></tr>`;
}

// What the page asked the server for, and for which app.
let extra = { key: '', uptime: null, backups: null };

const openApp = () => {
  const isDb = state.selectedEntityKind === 'database';
  const app = isDb ? getSelectedDatabase() : getSelectedProject();
  return app ? { isDb, app, key: `${isDb ? 'databases' : 'projects'}/${app.id}` } : null;
};

/** Reads usage, uptime and backups, then draws the page again. */
export async function loadAppHealth() {
  const open = openApp();
  if (!open) return;
  const kind = open.isDb ? 'database' : open.app.project_kind === 'service' ? 'service' : 'website';
  const [, uptime, backups] = await Promise.all([
    window.loadOverview?.(),
    api('/api/uptime').catch(() => null),
    api(`/api/${open.key}/backups`).catch(() => null),
  ]);
  extra = {
    key: open.key,
    uptime: (uptime?.targets || []).find((t) => t.kind === kind && Number(t.id) === open.app.id) || null,
    backups: Array.isArray(backups) ? backups : backups?.items || null,
  };
  renderAppHealth();
}

const check = (ok, name, note) => `<li class="${ok === null ? 'is-idle' : ok ? 'is-ok' : 'is-bad'}">${icon(ok === null ? 'clock' : ok ? 'check-circle' : 'x-circle', { size: 20, stroke: 1.8 })}<span>${name}</span><small>${note}</small></li>`;

function checks({ online, since, known, answers, last }) {
  const t = known.uptime;
  const backup = (known.backups || []).find((b) => b.status === 'complete' || !b.status);
  return [
    check(online, online ? 'Running' : 'Not running', online ? `for ${since}` : 'Start it from the top of this page'),
    !t || t.state === 'pending' ? check(null, answers, 'Waiting for the first check')
      : t.state === 'up' ? check(true, answers, `Checked ${ago(t.lastCheckedAt)}`)
        : check(online ? false : null, answers, t.state === 'down' ? escapeHtml(t.detail || 'No answer') : 'Not checked while it is stopped'),
    last,
    known.backups ? check(backup ? true : null, 'Last backup', backup ? escapeHtml(formatRelativeTime(backup.finishedAt || backup.createdAt || backup.created_at)) : 'None yet') : '',
  ].join('');
}

function uptimeCard(t) {
  return `<div class="card pad uptime-card">
    <h2 class="card-heading">Uptime</h2>
    ${t ? `<div class="uptime-figures">${[['Today', t.uptime24h], ['7 days', t.uptime7d], ['30 days', t.uptime30d]].map(([l, v]) => `<div><strong>${pct(v)}</strong>${l}</div>`).join('')}</div>
      ${barHtml(t.bar || [])}<div class="uptime-ends"><span>24 hours ago</span><span>Now</span></div>` : '<p class="page-note">The first check is still to come. It is checked once a minute.</p>'}
  </div>`;
}

export function renderAppHealth() {
  const body = document.getElementById('app-health-body');
  const open = openApp();
  if (!body || !open) return;
  const known = extra.key === open.key ? extra : { uptime: null, backups: null };
  let facts;
  let list;
  if (open.isDb) {
    const d = open.app;
    const r = (state.overview?.resources || []).find((x) => Number(x.databaseId) === d.id);
    const online = d.status === 'running';
    const since = online && d.startedAt ? formatDuration(Math.max(0, (Date.now() - d.startedAt) / 1000)) : '–';
    list = checks({ online, since, known, answers: 'Accepts connections', last: d.status === 'error' ? check(false, 'Last start', 'Failed. See the logs') : '' });
    facts = [
      ['Status', isRestarting(d) ? '<span class="badge badge-restarting">Restarting</span>' : online ? '<span class="badge badge-success">Online</span>' : `<span class="badge badge-danger">${d.status === 'error' ? 'Error' : 'Stopped'}</span>`],
      ['Engine', engineMeta(d).label],
      ['Process', online && databasePid(d, r) ? `PID ${databasePid(d, r)}` : '–'],
      ['CPU and memory', online && r ? `${(r.cpuPct || 0).toFixed(1)}%, ${escapeHtml(r.memoryFormatted || '0 MB')}` : '–'],
      ['Disk', escapeHtml(d.diskFormatted || r?.diskFormatted || '–')],
      ['Answer time', known.uptime?.latencyMs != null ? `${known.uptime.latencyMs} ms` : '–'],
    ];
  } else {
    const p = open.app;
    const s = appState(p);
    const done = s.item?.lastSuccess || s.item?.last_success;
    const doneAt = done?.finished_at || done?.started_at;
    list = checks({ online: s.online, since: s.since, known, answers: 'Answers on its port', last: p.deployed_sha || doneAt ? check(true, 'Last successful deploy', doneAt ? escapeHtml(formatRelativeTime(doneAt)) : 'Live') : '' });
    facts = [
      ['Status', s.badge],
      ['Process', s.online && (s.r?.pid || p.app_pid) ? `PID ${s.r?.pid || p.app_pid}` : '–'],
      ['CPU and memory', s.online && s.r ? `${(s.r.cpuPct || 0).toFixed(1)}%, ${escapeHtml(s.r.memoryFormatted || '0 MB')}` : '–'],
      ['Disk', escapeHtml(s.disk)],
      ['Live commit', s.sha],
      ['Answer time', known.uptime?.latencyMs != null ? `${known.uptime.latencyMs} ms` : '–'],
    ];
  }
  const what = open.isDb ? 'database' : isGameServer(open.app) ? 'game server' : open.app.project_kind === 'service' ? 'service' : 'website';
  setHtmlIfChanged(body, `
    <div class="grid-2">
      <div class="card pad"><h2 class="card-heading">Checks</h2><ul class="check-list">${list}</ul></div>
      <div class="card pad"><h2 class="card-heading">This ${what}</h2>${facts.map(([name, value]) => `<div class="kv"><span>${name}</span><b>${value}</b></div>`).join('')}</div>
    </div>
    ${uptimeCard(known.uptime)}`);
}

export function renderServerHealth() {
  const body = document.getElementById('server-health-body');
  if (!body) return;
  const list = nodes();
  // The server is only worth a line when there is more than one.
  const server = (id) => (list.length > 1 ? getAppNodeLabel(id) : '');
  const live = (n) => (state.nodes || []).find((x) => Number(x.id) === Number(n.id)) || {};
  setHtmlIfChanged(body, `
    ${list.map((n) => {
    const m = live(n).metrics || {};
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
    return `<tr class="is-link" onclick="openWebsiteWorkspace(${p.id}, 'monitor')"><td>${appCell('project', p.id, p.name, server(p.node_id))}</td><td>${s.badge}</td><td>${s.since}</td><td>${s.sha}</td><td class="mono">${escapeHtml(s.disk)}</td></tr>`;
  }).join('') || emptyRow(5, 'box', 'No apps yet', 'Everything that runs on your servers is listed here.')}</tbody>
      </table></div>
    </div>
    <div class="card">
      <div class="card-header"><h2 class="card-heading">Databases</h2></div>
      <div class="table-responsive"><table class="table">
        <thead><tr><th>Database</th><th>Status</th><th>Running for</th><th>Port</th><th>Disk</th></tr></thead>
        <tbody>${(state.databases || []).map((d) => databaseRow(d, server(d.nodeId ?? d.node_id))).join('') || emptyRow(5, 'database', 'No databases yet', 'Databases you create are listed here.')}</tbody>
      </table></div>
    </div>`);
}
