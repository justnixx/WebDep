/**
 * The tabs of an open app or database. Pages that belong together share one tab; the open tab shows
 * them as a second, smaller row. Every page keeps its own address.
 */

import { state, getSelectedDatabase, getSelectedProject, isGameServer, setHtmlIfChanged, DATABASE_WORKSPACE_TABS } from './state.js';
import { icon } from './icons.js';
import { databaseScope } from './permissions.js';

const GROUPS = [
  { name: 'Overview', icon: 'gauge', pages: ['deployments'] },
  { name: 'Deploys', icon: 'rocket', pages: ['history', 'releases', 'rollbacks', 'github'] },
  { name: 'Files', icon: 'folder', pages: ['files', 'env', 'dependencies'] },
  { name: 'Logs', icon: 'terminal', pages: ['logs', 'audit'] },
  { name: 'Backups', icon: 'package', pages: ['backups'] },
  { name: 'Health', icon: 'check-circle', pages: ['monitor'] },
  { name: 'Access', icon: 'user', pages: ['access'] },
  { name: 'Settings', icon: 'settings', pages: ['app-settings'] },
];

const PAGE_NAMES = {
  history: 'History', releases: 'Releases', rollbacks: 'Rollback', github: 'Commits', files: 'Files', env: '.env',
  dependencies: 'Dependencies', logs: 'Logs', audit: 'Activity',
};

const APP_POWERS = {
  logs: ['logs'], files: ['files', 'files_write'], env: ['env'], backups: ['backups'], audit: ['audit', 'activity'], rollbacks: ['deploy'],
  access: ['access_manage'], 'app-settings': ['projects_manage', 'services_manage', 'domains'],
};
const DB_POWERS = {
  deployments: ['databases', 'databases_manage'], monitor: ['databases', 'databases_manage'], logs: ['databases', 'databases_manage', 'logs'],
  files: ['databases', 'databases_manage', 'files', 'files_write'], audit: ['databases', 'databases_manage', 'audit', 'activity'],
  backups: ['databases_manage', 'backups'], access: ['access_manage'], 'app-settings': ['databases_manage', 'env'],
};

const isUploaded = (p) => !p.repo_url || p.repo_url === 'local';

/** Whether this page exists for the open app and the signed-in person may open it. */
function canOpen(page) {
  if (state.selectedEntityKind === 'database') {
    const d = getSelectedDatabase();
    return DATABASE_WORKSPACE_TABS.has(page) && window.hasAnyPower(DB_POWERS[page], d ? databaseScope(d) : undefined);
  }
  const p = getSelectedProject();
  if (!p) return false;
  const isService = p.project_kind === 'service';
  // Nothing is deployed for a service that runs from its uploaded files.
  if (isService && (isUploaded(p) || (p.project_type || '').includes('lavalink')) && ['history', 'releases', 'rollbacks', 'github'].includes(page)) return false;
  if (page === 'github' && isUploaded(p)) return false;
  if (page === 'env' && isService) return false;
  return !APP_POWERS[page] || window.hasAnyPower(APP_POWERS[page]);
}

export function renderAppTabs() {
  const bar = document.getElementById('ws-tabs-bar');
  const row = document.getElementById('ws-subtabs');
  if (!bar || !row) return;
  const game = state.selectedEntityKind !== 'database' && isGameServer(getSelectedProject());
  const groups = GROUPS.map((g) => ({ ...g, pages: g.pages.filter(canOpen) })).filter((g) => g.pages.length);
  const open = groups.find((g) => g.pages.includes(state.currentView));
  const tabName = (g) => (g.name === 'Logs' && game ? 'Console' : g.name);
  setHtmlIfChanged(bar, groups.map((g) => `<button type="button" class="ws-tab-item${g === open ? ' active' : ''}" ${g === open ? 'aria-current="page"' : ''} onclick="switchWebsiteTab('${g.pages[0]}')">${icon(g.icon, { size: 17, stroke: 1.8 })}<span>${tabName(g)}</span></button>`).join(''));
  row.hidden = !open || open.pages.length < 2;
  setHtmlIfChanged(row, row.hidden ? '' : open.pages.map((page) => `<button type="button" class="pill${page === state.currentView ? ' active' : ''}" onclick="switchWebsiteTab('${page}')">${page === 'logs' && game ? 'Console' : PAGE_NAMES[page]}</button>`).join(''));
}
