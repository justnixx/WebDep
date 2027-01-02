/** "At a glance" on the Overview of an app or database: its facts in one tidy card. */

import { state, escapeHtml, formatRelativeTime, getSelectedDatabase, getSelectedProject, getAppNodeLabel, isGameServer, isProjectOnline, isPublicIp, renderPublicIpPill, setHtmlIfChanged } from './state.js';
import { appStack } from './app_stack.js';
import { engineMeta } from './db_engines.js';
import { gameForType } from './games.js';
import { databaseScope } from './permissions.js';

const REACH = { local: 'Only this server', allowlist: 'Chosen addresses', public: 'Everyone' };
export const reachOf = (app) => REACH[app.accessMode || app.access_mode] || REACH.local;

const resourceOf = (key, id) => (state.overview?.resources || []).find((r) => Number(r[key]) === id);
const code = (text) => `<code>${escapeHtml(text)}</code>`;

function appFacts(p) {
  const r = resourceOf('projectId', p.id);
  const online = isProjectOnline(p, r);
  const uploaded = !p.repo_url || p.repo_url === 'local';
  const domains = (p.domains || []).filter(Boolean);
  const link = (url, text) => `<a href="${escapeHtml(url)}" target="_blank" rel="noopener">${escapeHtml(text)}</a>`;
  const address = domains.length ? domains.map((d) => link(`https://${d}`, d)).join(', ') : p.port && p.project_kind !== 'service' ? link(`http://127.0.0.1:${p.port}`, `127.0.0.1:${p.port}`) : 'None';
  return [
    [domains.length > 1 ? 'Domains' : 'Domain', address],
    ['Type', escapeHtml(isGameServer(p) ? gameForType(p.project_type)?.name || 'Game server' : appStack(p).name)],
    ['Port', p.port || '–'],
    ['Who can reach the port', reachOf(p)],
    ['Code', uploaded ? 'Uploaded files' : `${escapeHtml(p.branch || 'main')} branch`],
    uploaded && p.project_kind === 'service' ? null : ['Live version', !p.deployed_sha ? 'Not deployed' : uploaded ? 'Deployed' : code(window.shortSha(p.deployed_sha))],
    ['Running', online && p.app_started_at ? `Started ${escapeHtml(formatRelativeTime(p.app_started_at))}` : online ? 'Yes' : 'No'],
    online && (p.app_pid || r?.pid) ? ['Process', `PID ${p.app_pid || r.pid}`] : null,
    ['Disk', escapeHtml(p.diskFormatted || r?.diskFormatted || '–')],
    ['Server', escapeHtml(getAppNodeLabel(p.node_id) || 'This server')],
    ['Start command', code(p.start_cmd || 'npm start'), true],
  ];
}

export const databasePid = (d, r) => d.pid || r?.pid || (String(d.containerId || '').startsWith('pid-') ? d.containerId.slice(4) : '');

function databaseFacts(d) {
  const r = resourceOf('databaseId', d.id);
  const running = d.status === 'running';
  const host = d.domain || '127.0.0.1';
  const pid = databasePid(d, r);
  return [
    ['Address', isPublicIp(host) ? `${renderPublicIpPill(host, { label: 'Host' })}:${d.port}` : code(`${host}:${d.port}`)],
    ['Engine', engineMeta(d).label],
    [engineMeta(d).nameLabel || 'Database', code(d.dbName || 'app')],
    ['User', code(d.dbUser || 'app_user')],
    ['Used by', escapeHtml(d.linkedProjectName || 'No app')],
    ['Who can reach it', reachOf(d)],
    ['Running', running && d.startedAt ? `Started ${escapeHtml(formatRelativeTime(d.startedAt))}` : running ? 'Yes' : 'No'],
    running && pid ? ['Process', `PID ${pid}`] : null,
    ['Disk', escapeHtml(d.diskFormatted || r?.diskFormatted || '–')],
    ['Server', escapeHtml(getAppNodeLabel(d.nodeId) || 'This server')],
    ['Connect from a terminal', code(d.psqlCommand || ''), true],
    ['Data folder', code(d.dataDir || ''), true],
  ];
}

export function renderGlance() {
  const box = document.getElementById('app-glance');
  if (!box || state.currentView !== 'deployments') return;
  const isDb = state.selectedEntityKind === 'database';
  const app = isDb ? getSelectedDatabase() : getSelectedProject();
  if (!app) return;
  const facts = (isDb ? databaseFacts(app) : appFacts(app)).filter(Boolean);
  const login = isDb && window.hasAnyPower(['databases_manage', 'env'], databaseScope(app));
  setHtmlIfChanged(box, `
    <div class="card-heading-row"><h2 class="card-heading">At a glance</h2>${login ? `<button type="button" class="btn btn-secondary btn-sm" onclick="showDatabaseDetails(${app.id})">Show login</button>` : ''}</div>
    <dl class="facts">${facts.map(([name, value, wide]) => `<div${wide ? ' class="is-wide"' : ''}><dt>${name}</dt><dd>${value}</dd></div>`).join('')}</dl>`);
}
