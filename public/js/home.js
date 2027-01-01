/**
 * Home: the greeting, one server's numbers, the apps by kind, and three short lists (running,
 * deployments, what needs attention). Drawn from the overview answer; uptime adds the percentage.
 */

import { state, setHtmlIfChanged, escapeHtml, formatRelativeTime, isGameServer, isProjectOnline, nodeLabel, releaseVersionLabel } from './state.js';
import { api } from './api.js';
import { icon } from './icons.js';
import { appStack } from './app_stack.js';
import { gameForType, gameMarkHtml } from './games.js';
import { refreshPanelLogs } from './home_logs.js';
import { hasPanelPower, hasAnyPower, isAdmin } from './permissions.js';

const byId = (id) => document.getElementById(id);
const FAILED = new Set(['failed', 'error', 'cancelled', 'canceled']);
let uptime = null;
let uptimeAt = 0;

const time = (d) => d.finished_at || d.finishedAt || d.started_at || d.startedAt || d.created_at || d.createdAt || 0;
const ms = (t) => (t && t < 1e11 ? t * 1000 : t);

/** The server whose numbers and network the home page shows: the opened one, the picked one, or the panel's own. */
export function homeNodeId() {
  const list = state.overview?.nodes || [];
  const wanted = Number(state.overviewInspectNodeId || state.homeNodeId);
  const found = list.find((n) => Number(n.id) === wanted) || list.find((n) => n.isLocal) || list[0];
  return found ? Number(found.id) : null;
}

function renderNode() {
  const list = state.overview?.nodes || [];
  const n = list.find((x) => Number(x.id) === homeNodeId());
  const box = byId('overview-single-stats-grid');
  if (!n || !box) return;
  const full = (state.nodes || []).find((x) => Number(x.id) === Number(n.id)) || {};
  const online = n.isLocal || n.status === 'online';
  box.classList.toggle('is-offline', !online);
  const several = list.length > 1 && !state.overviewInspectNodeId;
  byId('home-node-name').textContent = nodeLabel(n);
  // With several servers the name itself is the menu to pick another one.
  byId('home-node-name').hidden = several;
  setHtmlIfChanged(byId('home-node-pick'), several
    ? `<select class="form-control" id="home-node-select" aria-label="Server to show">${list.map((x) => `<option value="${Number(x.id)}" ${Number(x.id) === Number(n.id) ? 'selected' : ''}>${escapeHtml(nodeLabel(x))}</option>`).join('')}</select>` : '');
  const up = Number(full.metrics?.uptimeS || 0);
  const words = online ? 'Online' : n.status === 'draining' ? 'Frozen' : 'Offline';
  const dot = byId('home-node-dot');
  dot.className = `status-dot ${online ? 'online' : n.status === 'draining' ? 'maintenance' : 'offline'}`;
  dot.title = words;
  dot.setAttribute('aria-label', words);
  byId('home-node-state').textContent = online ? (up ? `Up ${window.formatDuration(up)}` : '') : words;
}

/** What an admin or owner should look at: [tone, title, detail, click]. */
function attention(projects, recent) {
  const out = [];
  const down = new Set();
  for (const t of uptime?.targets || []) {
    if (t.state !== 'down') continue;
    down.add(t.name);
    const app = projects.find((p) => p.name === t.name && t.kind !== 'database');
    const db = (state.databases || []).find((d) => d.name === t.name && t.kind === 'database');
    out.push(['bad', `${t.name} is down`, t.detail || 'It does not answer', app ? `openWebsiteWorkspace(${app.id}, 'logs')` : db ? `openDatabaseWorkspace(${db.id}, 'logs')` : "navigateTo('uptime')"]);
  }
  const seen = new Set();
  for (const d of recent) {
    const pid = d.project_id ?? d.projectId;
    if (seen.has(pid)) continue;
    seen.add(pid);
    const p = projects.find((x) => x.id === pid);
    if (p && FAILED.has(String(d.status)) && !down.has(p.name)) out.push(['bad', `Deploy of ${p.name} failed`, d.error || 'Open it to see the log', `openWebsiteWorkspace(${p.id}, 'deployments')`]);
  }
  for (const d of state.databases || []) {
    if (d.status === 'error' && !down.has(d.name)) out.push(['bad', `${d.name} has an error`, 'The database could not start', `openDatabaseWorkspace(${d.id}, 'logs')`]);
  }
  for (const n of state.overview?.nodes || []) {
    if (!n.isLocal && n.status === 'offline' && !down.has(nodeLabel(n)) && !down.has(n.name)) out.push(['bad', `${nodeLabel(n)} is offline`, 'The panel cannot reach this server', "navigateTo('nodes')"]);
    if ((n.diskPct || 0) >= 75) out.push(['warn', `${nodeLabel(n)}: disk is ${n.diskPct}% full`, 'Old backups and releases can be removed', isAdmin() ? "navigateTo('server-health')" : "navigateTo('overview')"]);
  }
  const requests = Number(byId('badge-requests-count')?.hidden === false ? byId('badge-requests-count').textContent : 0);
  if (requests && hasPanelPower('requests_review')) out.push(['warn', `${requests} request${requests === 1 ? '' : 's'} for an account`, 'Approve or reject', "navigateTo('requests')"]);
  const updates = byId('badge-modules-updates');
  if (isAdmin() && updates && updates.style.display !== 'none' && Number(updates.textContent)) out.push(['warn', `${updates.textContent} module update${updates.textContent === '1' ? '' : 's'}`, 'New versions are out', "navigateTo('modules')"]);
  return out;
}

/** The logo of an app, without a box. */
function appMark(p) {
  if (!p) return icon('box', { size: 24 });
  return isGameServer(p) ? gameMarkHtml(gameForType(p.project_type), 24) : icon(appStack(p).icon, { size: 24 });
}

const line = ([tone, title, detail, click, right = '', id = '', mark = '']) => `<button type="button" ${id ? `id="${escapeHtml(id)}"` : ''} class="home-line is-${tone}" onclick="${click}">${mark ? `<span class="home-line-mark">${mark}</span>` : ''}<span><b><i></i>${escapeHtml(title)}</b><small>${escapeHtml(detail)}</small></span>${right ? `<em>${escapeHtml(right)}</em>` : ''}</button>`;

function panel(title, id, mark, tone, lines, empty) {
  return `<section class="home-panel" id="${id}" style="--tone:${tone}"><span class="corner-mark" aria-hidden="true">${icon(mark, { stroke: 1.2 })}</span><h2>${title}</h2>${lines.length ? lines.map(line).join('') : `<p class="home-empty">${empty}</p>`}</section>`;
}

export function renderHome() {
  const data = state.overview;
  if (!data || !byId('home-tiles')) return;
  const projects = state.projects || [];
  const resources = data.resources || [];
  const recent = data.recent || [];
  const databases = state.databases || [];
  const nodes = data.nodes || [];
  const inspecting = Boolean(state.overviewInspectNodeId);
  document.getElementById('view-overview').classList.toggle('is-inspecting', inspecting);

  const onlineNodes = nodes.filter((n) => n.isLocal || n.status === 'online').length;
  byId('home-eyebrow').textContent = nodes.length > 1 ? `${onlineNodes} of ${nodes.length} servers online` : 'Your server is online';
  byId('home-name').textContent = state.user?.displayName || state.user?.username || '';
  renderNode();
  void refreshPanelLogs();

  const byRes = new Map(resources.filter((r) => r.projectId != null).map((r) => [Number(r.projectId), r]));
  const running = (p) => isProjectOnline(p, byRes.get(p.id));
  const building = new Set((data.projects || []).filter((x) => x.active).map((x) => x.project.id));
  const kinds = [
    ['projects', 'Websites', '#4d8dff', projects.filter((p) => p.project_kind !== 'service')],
    ['services', 'Services', '#8b5cff', projects.filter((p) => p.project_kind === 'service' && !isGameServer(p))],
    ['games', 'Games', '#2fd072', projects.filter(isGameServer)],
  ];
  const kind = (view, name, tone, total, on, busy) => {
    const off = total - on;
    const dot = !total ? '' : busy ? 'building' : off ? 'maintenance' : 'online';
    const text = !total ? 'None yet' : busy ? `running, ${busy} deploying` : off ? `running, ${off} stopped` : 'running';
    return `<button type="button" class="home-kind" style="--tone:${tone}" onclick="navigateTo('${view}')">
      <span class="corner-mark" aria-hidden="true">${document.querySelector(`#nav-group-main [data-view="${view}"] svg`)?.outerHTML || ''}</span>
      <span class="home-kind-name">${name}</span>
      <span class="home-kind-count">${total ? `<strong>${on}</strong>` : ''}<span>${dot ? `<i class="status-dot ${dot}"></i>` : ''}${text}</span></span>
    </button>`;
  };
  const dbOn = databases.filter((d) => d.status === 'running').length;
  const canDb = hasAnyPower(['databases', 'databases_manage']) || databases.length;
  setHtmlIfChanged(byId('home-tiles'), kinds.map(([view, name, tone, list]) => kind(view, name, tone, list.length, list.filter(running).length, list.filter((p) => building.has(p.id)).length)).join('')
    + (canDb ? kind('databases', 'Databases', '#f2d21b', databases.length, dbOn, 0) : ''));

  const needs = attention(projects, recent);
  const name = (id) => projects.find((p) => p.id === id)?.name || `App ${id}`;
  // "Needs you" is only there when something does.
  setHtmlIfChanged(byId('home-panels'), [
    needs.length ? panel('Needs you', 'home-needs', 'alert-triangle', '#ff5340', needs.slice(0, 4), '') : '',
    panel('Last deployments', 'home-deploys', 'rocket', '#ff5cc8', recent.slice(0, needs.length ? 3 : 5).map((d) => {
      const pid = d.project_id ?? d.projectId;
      const bad = FAILED.has(String(d.status));
      return [bad ? 'bad' : 'ok', name(pid), `${d.kind === 'rollback' ? 'Rollback' : bad ? 'Failed deploy' : 'Deploy'} by ${d.actor || 'the panel'}`, `openWebsiteWorkspace(${pid}, 'deployments')`, time(d) ? formatRelativeTime(time(d)) : '', `home-dep-${d.id}`, appMark(projects.find((p) => p.id === pid))];
    }), 'No deployments yet.'),
  ].join(''));

  if (Date.now() - uptimeAt > 60_000) {
    uptimeAt = Date.now();
    api('/api/uptime').then((res) => { uptime = res; if (state.currentView === 'overview') renderHome(); }).catch(() => { /* the percentage stays empty */ });
  }
}

byId('home-node-pick')?.addEventListener('change', (e) => {
  state.homeNodeId = Number(e.target.value);
  window.resetOverviewNetGraph?.();
  void window.loadOverview?.();
});

// ---------- The table of everything that runs: folded away until it is asked for ----------
const USAGE_KEY = 'webdep.homeUsage';

function showUsage(open, remember = true) {
  byId('home-usage').classList.toggle('is-folded', !open);
  byId('home-usage-toggle').setAttribute('aria-expanded', String(open));
  if (!remember) return;
  try { localStorage.setItem(USAGE_KEY, open ? '1' : '0'); } catch (_) { /* works for this page view */ }
}

byId('home-usage-toggle')?.addEventListener('click', () => showUsage(byId('home-usage').classList.contains('is-folded')));
let usageOpen = null;
try { usageOpen = localStorage.getItem(USAGE_KEY); } catch (_) { /* storage blocked */ }
if (byId('home-usage')) showUsage(usageOpen === '1', false);

/** Short facts on the tiles of the Admin page. */
export function renderAdminHome() {
  const nodes = state.nodes || [];
  const online = nodes.filter((n) => n.status === 'online' || n.isLocal).length;
  const requests = byId('badge-requests-count');
  const waiting = requests && !requests.hidden ? Number(requests.textContent) : 0;
  const sub = (view, text, warn = false) => {
    const el = document.querySelector(`[data-admin-sub="${view}"]`);
    if (!el) return;
    el.textContent = text;
    el.classList.toggle('is-warn', warn);
  };
  if (nodes.length) sub('nodes', `${online} of ${nodes.length} online`, online < nodes.length);
  if (hasPanelPower('requests_review')) sub('requests', waiting ? `${waiting} waiting for an answer` : 'Nobody is waiting', waiting > 0);
  const updates = byId('badge-modules-updates');
  const count = updates && updates.style.display !== 'none' ? Number(updates.textContent) : 0;
  sub('modules', count ? `${count} update${count === 1 ? '' : 's'} available` : 'Languages and tools', count > 0);
  const version = nodes.find((n) => n.isLocal)?.nodeVersion;
  if (version) sub('panel-update', `Installed: ${releaseVersionLabel(version)}`);
  const apps = (state.projects || []).length;
  setHtmlIfChanged(byId('admin-strip'), [
    [nodes.length ? online : '–', 'Servers online', 'nodes'], [apps, 'Apps', 'limits'],
    [(state.databases || []).length, 'Databases', 'limits'], [waiting, 'Waiting for you', 'requests'],
  ].map(([v, l, to]) => `<button type="button" onclick="navigateTo('${to}')"><strong>${v}</strong>${l}</button>`).join(''));
}
