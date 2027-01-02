/**
 * WebDep Workspace Router & Controls Subsystem
 * Workspace tabs navigation, breadcrumbs, banner, and direct process lifecycle controls
 */

import { icon } from './icons.js';
import { appStack } from './app_stack.js';
import { cardButton } from './app_cards.js';
import { cardTones } from './tones.js';
import { loadAppHealth, renderAppHealth, renderServerHealth } from './health.js';
import { renderAdminHome } from './home.js';
import { loadPanelBackups } from './panel_backups.js';
import { loadLoginBlocks } from './login_blocks.js';
import { syncPhoneBar } from './nav.js';
import { renderAppTabs } from './app_tabs.js';
import { renderGlance } from './app_glance.js';
import { renderAppSettings } from './app_settings.js';
import { engineMeta } from './db_engines.js';
import { loadAccountsView, syncAdminMenu, guardView, isAdminView } from './accounts.js';
import { databaseScope } from './permissions.js';
import {
  state,
  WEBSITE_WORKSPACE_TABS,
  DATABASE_WORKSPACE_TABS,
  escapeHtml,
  getAppNodeLabel,
  jsArg,
  getSelectedProject,
  getSelectedDatabase,
  isGameServer,
  isProjectOnline,
  isRestarting,
  isProjectMaintenance,
  isDatabaseRunning,
} from './state.js';
import { prefetchWebsiteWorkspace, prefetchDatabaseWorkspace } from './api.js';
import {
  animateViewEnter,
  animateWorkspaceBanner,
  markViewStaggerPending,
  consumePendingViewStagger,
} from './motion_ui.js';
import { loadAppDependencies } from './dependencies.js';
import { gameForType, gameMarkHtml } from './games.js';

let lastBannerEntityKey = null;

// Re-export process controls and lifecycle actions submodule
export * from './workspace_actions.js';

function openWebsiteWorkspace(projectId, tab = null) {
  state.selectedEntityKind = 'project';
  state.selectedProjectId = Number(projectId);
  prefetchWebsiteWorkspace(state.selectedProjectId);
  let targetTab = tab || 'deployments';
  if (targetTab === 'overview') targetTab = 'deployments';
  navigateTo(targetTab, state.selectedProjectId);
}
window.openWebsiteWorkspace = openWebsiteWorkspace;

function openDatabaseWorkspace(dbId, tab = null) {
  state.selectedEntityKind = 'database';
  state.selectedDatabaseId = Number(dbId);
  prefetchDatabaseWorkspace(state.selectedDatabaseId);
  let targetTab = tab || 'deployments';
  if (targetTab === 'overview') targetTab = 'deployments';
  if (!DATABASE_WORKSPACE_TABS.has(targetTab)) targetTab = 'deployments';
  navigateTo(targetTab, `db-${state.selectedDatabaseId}`);
}
window.openDatabaseWorkspace = openDatabaseWorkspace;

function switchWebsiteTab(tab) {
  if (state.selectedEntityKind === 'database') {
    const db = getSelectedDatabase();
    if (!db) {
      navigateTo('databases');
      return;
    }
    const targetTab = DATABASE_WORKSPACE_TABS.has(tab) ? tab : 'deployments';
    navigateTo(targetTab, `db-${db.id}`);
    return;
  }
  const p = getSelectedProject();
  if (!p) {
    navigateTo('projects');
    return;
  }
  navigateTo(tab, p.id);
}
window.switchWebsiteTab = switchWebsiteTab;

function parseOverviewNodeParam(param) {
  if (param === null || param === undefined) return null;
  const raw = String(param).trim();
  const match = /^vps(\d+)$/i.exec(raw) || /^(\d+)$/.exec(raw);
  if (!match) return null;
  const id = Number(match[1]);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function navigateTo(viewName, entityParam = null) {
  if (!state.user || !state.csrf || state.pendingMfaToken) {
    showLogin();
    return;
  }
  // The one settings page became a page per topic under Admin.
  if (viewName === 'settings') viewName = 'admin';
  state.currentView = viewName;

  if (viewName === 'overview') {
    const inspectNodeId = parseOverviewNodeParam(entityParam);
    state.overviewInspectNodeId = inspectNodeId;
    state.selectedEntityKind = 'project';
    const routeParam = inspectNodeId ? `vps${inspectNodeId}` : null;
    const targetPath = routeParam ? `/overview/${routeParam}` : '/overview';
    const curPath = window.location.pathname || '/';
    if (curPath !== targetPath || window.location.hash) {
      try {
        window.history.pushState({ view: 'overview', param: routeParam }, '', targetPath);
      } catch (_) { }
    }
    renderCurrentView();
    return;
  }
  state.overviewInspectNodeId = null;

  if (typeof entityParam === 'string' && entityParam.startsWith('db-')) {
    const dbId = Number(entityParam.slice(3));
    if (dbId) {
      state.selectedEntityKind = 'database';
      state.selectedDatabaseId = dbId;
    }
  } else if (entityParam !== null && entityParam !== undefined) {
    state.selectedEntityKind = 'project';
    state.selectedProjectId = Number(entityParam);
  } else if (!WEBSITE_WORKSPACE_TABS.has(viewName)) {
    // Switching back to a top-level view clears database workspace scope
    state.selectedEntityKind = 'project';
  }

  let routeParam = entityParam;
  if (!routeParam && WEBSITE_WORKSPACE_TABS.has(viewName) && state.selectedEntityKind === 'database' && state.selectedDatabaseId) {
    routeParam = `db-${state.selectedDatabaseId}`;
  }
  const targetPath = routeParam ? `/${viewName}/${routeParam}` : `/${viewName}`;
  const curPath = window.location.pathname || '/';
  if (curPath !== targetPath || window.location.hash) {
    try {
      window.history.pushState({ view: viewName, param: routeParam ?? null }, '', targetPath);
    } catch (_) { }
  }
  renderCurrentView();
}
window.navigateTo = navigateTo;

function trimEdgeSlashes(path) {
  let start = 0;
  let end = path.length;
  while (start < end && path.charCodeAt(start) === 47) start += 1;
  while (end > start && path.charCodeAt(end - 1) === 47) end -= 1;
  return path.slice(start, end);
}

function handleHashRoute() {
  if (!state.user || !state.csrf || state.pendingMfaToken) {
    resetCleanUrl();
    showLogin();
    return;
  }

  let rawPath = '';
  if (window.location.hash && window.location.hash.startsWith('#/')) {
    rawPath = window.location.hash.slice(2);
  } else {
    rawPath = trimEdgeSlashes(window.location.pathname || '/');
  }

  const parts = (rawPath || 'overview').split('/').filter(Boolean);
  let view = parts[0] || 'overview';
  if (view === 'settings') view = 'admin';

  let routeParam = parts[1] || null;
  if (view === 'overview') {
    state.selectedEntityKind = 'project';
    const inspectNodeId = parseOverviewNodeParam(routeParam);
    state.overviewInspectNodeId = inspectNodeId;
    routeParam = inspectNodeId ? `vps${inspectNodeId}` : null;
  } else if (routeParam && routeParam.startsWith('db-')) {
    state.overviewInspectNodeId = null;
    const dbId = Number(routeParam.slice(3));
    state.selectedEntityKind = 'database';
    if (dbId) state.selectedDatabaseId = dbId;
    if (!DATABASE_WORKSPACE_TABS.has(view)) view = 'deployments';
  } else {
    state.overviewInspectNodeId = null;
    state.selectedEntityKind = 'project';
    const pid = routeParam ? Number(routeParam) : null;
    if (pid) state.selectedProjectId = pid;
  }

  if (!document.getElementById(`view-${view}`)) {
    view = 'overview';
    routeParam = null;
  }

  const canonicalPath = routeParam ? `/${view}/${routeParam}` : `/${view}`;
  if ((window.location.pathname || '/') !== canonicalPath || window.location.hash) {
    try {
      window.history.replaceState({ view, param: routeParam }, '', canonicalPath);
    } catch (_) { }
  }

  state.currentView = view;
  renderCurrentView();
}
window.handleHashRoute = handleHashRoute;

window.addEventListener('popstate', handleHashRoute);
window.addEventListener('hashchange', handleHashRoute);
window.addEventListener('pageshow', (e) => {
  if (e.persisted && (!state.user || !state.csrf)) {
    void initAuth();
  }
});

/** Names the browser tab after what is open. */
function updateBreadcrumbs() {
  const inside = WEBSITE_WORKSPACE_TABS.has(state.currentView);
  const open = inside ? (state.selectedEntityKind === 'database' ? getSelectedDatabase() : getSelectedProject()) : null;
  const title = document.querySelector(`#view-${state.currentView} h1`);
  const heading = title?.dataset.page || title?.textContent.trim();
  const name = open?.name || (state.currentView === 'overview' ? '' : heading);
  document.title = name ? `${name} · WebDep` : 'WebDep — VPS Manager';
}

/** Logo and colour of the open app, the same as on its card. */
function paintHero(tone, mark) {
  const hero = document.getElementById('ws-hero');
  const box = document.getElementById('ws-project-icon');
  document.getElementById('website-workspace-banner')?.style.setProperty('--tone', tone);
  if (hero && box && box.dataset.mark !== mark) {
    box.dataset.mark = mark;
    box.innerHTML = mark;
  }
}

function renderDatabaseWorkspaceHeader(banner) {
  const d = getSelectedDatabase();
  if (!d) {
    banner.style.display = 'none';
    return;
  }

  banner.style.display = 'block';
  const resItem = (state.overview?.resources || []).find((x) => (x.databaseId === d.id || x.database_id === d.id));
  const isRunning = isDatabaseRunning(d, resItem);
  const restarting = isRestarting(d);
  const isStarting = d.status === 'starting';
  const isStopping = d.status === 'stopping';
  const isError = d.status === 'error';

  const dot = document.getElementById('ws-status-dot');
  if (dot) dot.className = `status-dot ${restarting ? 'restarting' : isRunning ? 'online' : (isStarting || isStopping) ? 'maintenance' : 'offline'}`;

  const title = document.getElementById('ws-project-title');
  if (title) title.textContent = d.name;

  paintHero(cardTones(state.databases, 'database')[d.id], icon(engineMeta(d).icon, { size: 30 }));

  const backCrumb = document.querySelector('.ws-back-crumb');
  if (backCrumb) {
    backCrumb.setAttribute('onclick', "navigateTo('databases')");
    backCrumb.setAttribute('title', 'Back to Databases');
    const s = backCrumb.querySelector('span');
    if (s) s.textContent = 'Databases';
  }

  const badge = document.getElementById('ws-status-badge');
  if (badge) {
    if (restarting) {
      badge.className = 'badge badge-restarting';
      badge.textContent = 'Restarting';
    } else if (isRunning) {
      badge.className = 'badge badge-success';
      badge.textContent = 'Online';
    } else if (isStarting) {
      badge.className = 'badge badge-warning';
      badge.textContent = 'Starting';
    } else if (isStopping) {
      badge.className = 'badge badge-warning';
      badge.textContent = 'Stopping';
    } else if (isError) {
      badge.className = 'badge badge-danger';
      badge.textContent = 'Error';
    } else {
      badge.className = 'badge badge-danger';
      badge.textContent = 'Stopped';
    }
  }

  const sig = `db:${d.id}:${d.status}:${d.domain || ''}:${d.nodeId || ''}:${d.linkedProjectName || ''}`;
  if (state.lastWsBannerSig !== sig) {
    state.lastWsBannerSig = sig;
    paintMeta([
      `<span>${engineMeta(d).label}</span>`,
      d.domain ? `<span>${escapeHtml(d.domain)}</span>` : '',
      d.linkedProjectName ? `<span>Used by ${escapeHtml(d.linkedProjectName)}</span>` : '',
      d.nodeId && getAppNodeLabel(d.nodeId) ? `<span>${escapeHtml(getAppNodeLabel(d.nodeId))}</span>` : '',
    ]);
    const scope = databaseScope(d);
    const busy = restarting || isStarting || isStopping;
    const control = window.hasAnyPower(['databases', 'databases_manage'], scope);
    document.getElementById('ws-project-actions').innerHTML = [
      window.hasAnyPower(['databases_manage', 'env'], scope) && cardButton('key', 'Show login', `showDatabaseDetails(${d.id})`, { tone: 'main' }),
      control && (isRunning || busy) && cardButton(restarting ? 'busy' : 'restart', restarting ? 'Restarting' : 'Restart', `restartDatabase(${d.id})`, { off: busy, tone: 'restart' }),
      control && !restarting && cardButton(busy ? 'busy' : isRunning ? 'stop' : 'start', busy ? (isStarting ? 'Starting' : 'Stopping') : isRunning ? 'Stop' : 'Start', `toggleDatabaseState(${d.id})`, { id: `ws-btn-db-toggle-${d.id}`, off: busy, tone: isRunning ? 'stop' : 'start' }),
      window.hasPower('app_delete', scope) && cardButton('trash', 'Delete', `deleteDatabase(${d.id}, ${jsArg(d.name)})`, { tone: 'delete' }),
    ].filter(Boolean).join('');
  }
  renderAppTabs();
  centreTabs(`db:${d.id}`);
  renderGlance();
  renderAppSettings();
}

/** The short line under the name. Everything else about the app is in "At a glance" on its Overview. */
function paintMeta(parts) {
  const line = document.getElementById('ws-project-links');
  if (line) line.innerHTML = parts.filter(Boolean).join('');
}

function centreTabs(key) {
  const tab = `${key}:${state.currentView}`;
  if (state.lastCenteredWsTab === tab) return;
  const centre = () => { if (centerActiveWebsiteTab(true)) state.lastCenteredWsTab = tab; };
  requestAnimationFrame(() => { centre(); setTimeout(centre, 80); });
}

function renderWebsiteWorkspaceHeader() {
  const banner = document.getElementById('website-workspace-banner');
  if (!banner) return;

  const isInsideCard = WEBSITE_WORKSPACE_TABS.has(state.currentView);
  if (!isInsideCard) {
    lastBannerEntityKey = null;
    banner.style.display = 'none';
    return;
  }

  const triggerBannerMotion = (key) => {
    if (!key || banner.style.display === 'none') return;
    if (key !== lastBannerEntityKey) {
      lastBannerEntityKey = key;
      animateWorkspaceBanner(banner);
    }
  };

  if (state.selectedEntityKind === 'database') {
    renderDatabaseWorkspaceHeader(banner);
    triggerBannerMotion(state.selectedDatabaseId ? `db:${state.selectedDatabaseId}` : null);
    return;
  }

  const p = getSelectedProject();
  if (!p) {
    lastBannerEntityKey = null;
    banner.style.display = 'none';
    return;
  }

  banner.style.display = 'block';
  triggerBannerMotion(`project:${p.id}`);
  const resItem = (state.overview?.resources || []).find((x) => (x.projectId === p.id || x.project_id === p.id));
  const isOnline = isProjectOnline(p, resItem);
  const isMaintenance = isProjectMaintenance(p, resItem);
  const restarting = isRestarting(p);
  const isService = p.project_kind === 'service';

  const dot = document.getElementById('ws-status-dot');
  if (dot) dot.className = `status-dot ${restarting ? 'restarting' : isOnline ? 'online' : isMaintenance ? 'maintenance' : 'offline'}`;

  const title = document.getElementById('ws-project-title');
  if (title) title.textContent = p.name;

  paintHero(cardTones(state.projects)[p.id], isGameServer(p) ? gameMarkHtml(gameForType(p.project_type), 38) : icon(appStack(p).icon, { size: 30 }));

  const backCrumb = document.querySelector('.ws-back-crumb');
  if (backCrumb) {
    if (isService) {
      const game = isGameServer(p);
      backCrumb.setAttribute('onclick', game ? "navigateTo('games')" : "navigateTo('services')");
      backCrumb.setAttribute('title', game ? 'Back to Games' : 'Back to Services');
      const s = backCrumb.querySelector('span');
      if (s) s.textContent = game ? 'Games' : 'Services';
    } else {
      backCrumb.setAttribute('onclick', "navigateTo('projects')");
      backCrumb.setAttribute('title', 'Back to Websites');
      const s = backCrumb.querySelector('span');
      if (s) s.textContent = 'Websites';
    }
  }

  const badge = document.getElementById('ws-status-badge');
  if (badge) {
    if (restarting) {
      badge.className = 'badge badge-restarting';
      badge.textContent = 'Restarting';
    } else if (isOnline) {
      badge.className = 'badge badge-success';
      badge.textContent = 'Online';
    } else if (isMaintenance) {
      badge.className = 'badge badge-warning';
      badge.textContent = 'Maintenance';
    } else {
      badge.className = 'badge badge-danger';
      badge.textContent = 'Stopped';
    }
  }

  const domains = (p.domains || []).filter(Boolean);
  const sig = `${p.id}:${p.app_status}:${isOnline ? 1 : 0}:${isMaintenance ? 1 : 0}:${p.deployed_sha ? 1 : 0}:${domains.join(',')}:${p.project_type}:${p.repo_url || ''}:${p.node_id}`;
  if (state.lastWsBannerSig !== sig) {
    state.lastWsBannerSig = sig;
    const game = isGameServer(p) ? gameForType(p.project_type) : null;
    paintMeta([
      `<span>${escapeHtml(isGameServer(p) ? game?.name || 'Game server' : appStack(p).name)}</span>`,
      domains.length ? `<a class="ws-meta-link" href="https://${escapeHtml(domains[0])}" target="_blank" rel="noopener">${escapeHtml(domains[0])}</a>` : '',
      getAppNodeLabel(p.node_id) ? `<span>${escapeHtml(getAppNodeLabel(p.node_id))}</span>` : '',
    ]);

    const localSource = !p.repo_url || p.repo_url === 'local';
    const canDeploy = hasPower('deploy') && (!isService || !localSource);
    // Websites must be deployed once before they can start; manual services run from their files directly.
    const neverDeployed = !isService && !p.deployed_sha;
    const canProcess = hasPower('process');
    document.getElementById('ws-project-actions').innerHTML = [
      canDeploy && cardButton('rocket', localSource ? 'Deploy the files uploaded in the Files tab' : 'Deploy the latest commit', `deployProject(${p.id})`, { tone: 'main' }),
      canProcess && (isOnline || restarting) && cardButton(restarting ? 'busy' : 'restart', restarting ? 'Restarting' : 'Restart', `restartProject(${p.id})`, { off: restarting, tone: 'restart' }),
      canProcess && !restarting && (isOnline || isMaintenance
        ? cardButton('stop', 'Stop', `stopProject(${p.id})`, { tone: 'stop' })
        : cardButton('start', neverDeployed ? 'Deploy this website once before starting it' : 'Start', `startProject(${p.id})`, { off: neverDeployed, tone: 'start' })),
      canProcess && !isService && cardButton('wrench', isMaintenance ? 'End maintenance: visitors see the maintenance page now' : 'Show visitors a maintenance page', `toggleMaintenanceMode(${p.id})`, { off: restarting, tone: isMaintenance ? 'maintenance is-on' : 'maintenance' }),
      hasPower('app_delete') && cardButton('trash', 'Delete', `deleteProject(${p.id})`, { tone: 'delete' }),
    ].filter(Boolean).join('');
  }
  renderAppTabs();
  centreTabs(p.id);
  renderGlance();
  renderAppSettings();
}

function centerActiveWebsiteTab(smooth = true) {
  const tabsBar = document.getElementById('ws-tabs-bar');
  if (!tabsBar || tabsBar.clientWidth === 0) return false;
  const activeBtn = tabsBar.querySelector('.ws-tab-item.active');
  if (!activeBtn || activeBtn.offsetWidth === 0) return false;

  const barRect = tabsBar.getBoundingClientRect();
  const btnRect = activeBtn.getBoundingClientRect();
  const delta = (btnRect.left + btnRect.width / 2) - (barRect.left + barRect.width / 2);
  const maxScroll = Math.max(0, tabsBar.scrollWidth - tabsBar.clientWidth);
  const targetLeft = Math.min(maxScroll, Math.max(0, tabsBar.scrollLeft + delta));

  if (Math.abs(tabsBar.scrollLeft - targetLeft) > 2) {
    tabsBar.scrollTo({
      left: targetLeft,
      behavior: smooth ? 'smooth' : 'auto',
    });
  }
  return true;
}
// Resize fires many times per frame while dragging; measure and scroll once per frame.
let resizeCenterQueued = false;
window.addEventListener('resize', () => {
  if (resizeCenterQueued) return;
  resizeCenterQueued = true;
  requestAnimationFrame(() => {
    resizeCenterQueued = false;
    centerActiveWebsiteTab(false);
  });
}, { passive: true });


/**
 * Leaves the pages of an app or database that no longer exists. Called after the list was loaded: a
 * list from the cache may simply be too old to know it, so that one is loaded again first.
 */
function leaveMissingEntity(kind, listIsFresh) {
  if (!state.user || !WEBSITE_WORKSPACE_TABS.has(state.currentView) || state.selectedEntityKind !== kind) return;
  const isDb = kind === 'database';
  const id = isDb ? state.selectedDatabaseId : state.selectedProjectId;
  if (!id || (isDb ? getSelectedDatabase() : getSelectedProject())) return;
  if (!listIsFresh) {
    void (isDb ? window.loadDatabases : window.loadProjects)?.(true);
    return;
  }
  if (isDb) state.selectedDatabaseId = null;
  else state.selectedProjectId = null;
  toast(`This ${isDb ? 'database' : 'app'} no longer exists, or you don't have access to it.`, 'warning');
  navigateTo(isDb ? 'databases' : 'projects');
}
window.leaveMissingEntity = leaveMissingEntity;

function renderCurrentView() {
  leaveMissingEntity(state.selectedEntityKind, false);
  state.currentView = guardView(state.currentView);
  syncAdminMenu();
  syncPhoneBar();
  updateBreadcrumbs();
  renderWebsiteWorkspaceHeader();

  // Close SSE log stream when leaving the logs view so it never holds browser sockets open
  if (state.currentView !== 'logs' && state.logEventSource) {
    state.logEventSource.close();
    state.logEventSource = null;
  }
  if (state.currentView !== 'overview' && typeof window.stopOverviewNetPoller === 'function') {
    window.stopOverviewNetPoller();
  }

  // Mark where we are in the menus (highlight 'projects', 'services', or 'databases' when inside a workspace)
  const isInsideCard = WEBSITE_WORKSPACE_TABS.has(state.currentView);
  let activeMenuView = isAdminView(state.currentView) ? 'admin' : state.currentView;
  if (isInsideCard) {
    if (state.selectedEntityKind === 'database') {
      activeMenuView = 'databases';
    } else {
      const curP = getSelectedProject();
      activeMenuView = isGameServer(curP) ? 'games' : (curP && curP.project_kind === 'service') ? 'services' : 'projects';
    }
  }
  document.querySelectorAll('.nav-item, .user-snippet[data-view]').forEach((item) => {
    const here = item.getAttribute('data-view') === activeMenuView;
    item.classList.toggle('active', here);
    if (here) item.setAttribute('aria-current', 'page'); else item.removeAttribute('aria-current');
  });
  document.querySelectorAll('#mobile-bottom-nav .mobile-nav-item[data-mobile-view]').forEach((item) => {
    item.classList.toggle('active', item.getAttribute('data-mobile-view') === activeMenuView);
  });

  // Switch view section visibility
  const activeSection = document.getElementById(`view-${state.currentView}`);
  const isViewChange = Boolean(activeSection && !activeSection.classList.contains('active'));

  document.querySelectorAll('.view-section').forEach((sec) => {
    sec.classList.remove('active');
  });

  if (activeSection) {
    activeSection.classList.add('active');
    if (isViewChange) {
      animateViewEnter(activeSection);
      markViewStaggerPending(state.currentView);
    }
  }

  // Load relevant view data
  switch (state.currentView) {
    case 'overview': void loadOverview(); break;
    case 'projects': void loadProjectsView(); void loadOverview().then(() => window.renderProjectsList()); break;
    case 'services': void loadServicesView(); void loadOverview().then(() => window.renderServicesList()); break;
    case 'games': void window.loadGamesView(); void loadOverview().then(() => window.renderGamesList()); break;
    case 'databases': void loadDatabasesView(); void loadOverview().then(() => window.renderDatabasesList()); break;
    case 'uptime': if (window.loadUptimeView) void window.loadUptimeView(); break;
    case 'github': void loadGithubView(); break;
    case 'deployments':
    case 'history': void loadDeploymentsView(); break;
    case 'dependencies': void loadAppDependencies(getSelectedProject()); break;
    case 'releases': void loadReleasesView(); break;
    case 'backups': void loadBackupsView(); break;
    case 'rollbacks': void loadRollbacksView(); break;
    case 'logs': void loadLogsView(); break;
    case 'env': void loadEnvView(); break;
    case 'files': void loadFilesView(); break;
    case 'monitor': renderAppHealth(); void loadAppHealth(); break;
    case 'admin': renderAdminHome(); void window.loadNodes?.().then(renderAdminHome); break;
    case 'server-health': renderServerHealth(); void Promise.all([loadOverview(), window.loadDatabases?.()]).then(renderServerHealth); break;
    case 'panel-backups': void loadPanelBackups(); break;
    case 'signin-rules': void loadLoginBlocks();
    // falls through
    case 'panel-update':
    case 'deploy-defaults':
    case 'theme':
    case 'panel-database':
    case 'restart-panel':
      // Settings content is static: the view fade is its only entrance (a second card stagger on
      // top of it made the page jitter).
      consumePendingViewStagger(state.currentView);
      void loadSettingsView();
      break;
    case 'audit': void loadAuditView(); break;
    case 'nodes': if (window.loadNodesView) void window.loadNodesView(); break;
    case 'modules': if (window.loadModulesView) void window.loadModulesView(); break;
    case 'ips': if (window.loadIpsView) void window.loadIpsView(); break;
    case 'moves': if (window.loadMovesView) void window.loadMovesView(); break;
    case 'limits': if (window.loadLimitsView) void window.loadLimitsView(); break;
    case 'account':
    case 'users':
    case 'requests':
    case 'admin-audit':
    case 'access':
      loadAccountsView(state.currentView);
      break;
    case 'app-settings': renderAppSettings(); break;
  }
}



window.renderWebsiteWorkspaceHeader = renderWebsiteWorkspaceHeader;
window.updateBreadcrumbs = updateBreadcrumbs;
window.centerActiveWebsiteTab = centerActiveWebsiteTab;
window.renderCurrentView = renderCurrentView;

export {
  openWebsiteWorkspace,
  openDatabaseWorkspace,
  switchWebsiteTab,
  navigateTo,
  handleHashRoute,
  updateBreadcrumbs,
  renderWebsiteWorkspaceHeader,
  centerActiveWebsiteTab,
  renderCurrentView,
};
