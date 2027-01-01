/**
 * WebDep — Frontend Application Controller (Modular ES6 Entrypoint)
 * Single-Page Reactive Client for Self-Hosted Multi-Website Deployment Platform
 */

// Core Services & Shared Reactive State
import './js/icons.js';
import './js/touch_labels.js';
import { state, WEBSITE_WORKSPACE_TABS } from './js/state.js';
import {
  animateModalClose,
  initGlobalMotionInteractions,
} from './js/motion_ui.js';
import { syncThemeFromServer } from './js/themes.js';
import { initAuth } from './js/auth.js';

// Domain Views & Subsystems
import { loadOverview } from './js/overview.js';
import { loadProjects, renderProjectsList } from './js/websites.js';
import { renderServicesList, renderGamesList } from './js/services.js';
import { navigateTo, renderWebsiteWorkspaceHeader } from './js/workspace.js';
import { loadDatabases, renderDatabasesList } from './js/databases.js';
import { loadDeploymentsView, loadReleasesView, loadBackupsView, loadRollbacksView } from './js/deployments.js';
import { loadAppHealth, renderServerHealth } from './js/health.js';

// Explorer & Logs Subsystems (Initialize listeners & exports)
import './js/files.js';
import './js/logs.js';
import './js/cluster.js';
import './js/modules.js';
import './js/uptime.js';
import './js/app_limits.js';
import { startLimitAlerts } from './js/limit_alerts.js';
import './js/tones.js';
import './js/steps.js';
import './js/nav.js';
import './js/select_menu.js';
import './js/panel_backups.js';
import './js/table_cards.js';
import './js/accounts.js';
import './js/app_settings.js';
import './js/admin_pages.js';
import './js/git_connections.js';
import { addPresetIcons } from './js/app_stack.js';

addPresetIcons();

// ============================================================================
// Global Polling & Live Updates (Low Resource & Page Visibility Aware)
// ============================================================================
let pollInFlight = false;
const CARD_LISTS = new Set(['projects', 'services', 'games', 'databases']);

async function pollTick() {
  if (pollInFlight || document.hidden || state.filesOpenPath) return;
  // Not before sign-in, nor during the first sign-in steps.
  if (!document.body.classList.contains('auth-verified')) return;
  pollInFlight = true;
  try {
    if (state.currentView === 'overview') {
      await loadOverview();
      return;
    }

    // Keep the menu's counts (databases, projects, services & nodes) up-to-date on non-overview tabs
    await Promise.all([
      loadProjects().catch(() => {}),
      loadDatabases().catch(() => {}),
      window.loadNodes ? window.loadNodes().catch(() => {}) : Promise.resolve()
    ]);

    // The cards show CPU, memory and disk from the overview.
    if (CARD_LISTS.has(state.currentView)) await loadOverview();

    if (state.currentView === 'nodes') {
      if (window.loadNodesView) await window.loadNodesView();
    } else if (state.currentView === 'modules') {
      if (window.loadModulesView) await window.loadModulesView();
    } else if (state.currentView === 'uptime') {
      if (window.loadUptimeView) await window.loadUptimeView();
    } else if (state.currentView === 'services') {
      renderServicesList();
    } else if (state.currentView === 'games') {
      renderGamesList();
    } else if (state.currentView === 'projects') {
      renderProjectsList();
    } else if (state.currentView === 'deployments' || state.currentView === 'history') {
      renderWebsiteWorkspaceHeader();
      await loadDeploymentsView();
    } else if (state.currentView === 'monitor') {
      renderWebsiteWorkspaceHeader();
      await loadAppHealth();
    } else if (state.currentView === 'server-health') {
      await loadOverview();
      renderServerHealth();
    } else if (state.currentView === 'releases') {
      renderWebsiteWorkspaceHeader();
      await loadReleasesView();
    } else if (state.currentView === 'backups') {
      renderWebsiteWorkspaceHeader();
      await loadBackupsView();
    } else if (state.currentView === 'rollbacks') {
      renderWebsiteWorkspaceHeader();
      await loadRollbacksView();
    } else if (state.currentView === 'databases') {
      renderDatabasesList();
    } else if (WEBSITE_WORKSPACE_TABS.has(state.currentView)) {
      renderWebsiteWorkspaceHeader();
    }
  } finally {
    pollInFlight = false;
  }
}

function startPolling() {
  if (state.overviewTimer) clearInterval(state.overviewTimer);
  state.overviewTimer = setInterval(pollTick, 4500);
  startLimitAlerts();
}
window.startPolling = startPolling;

// Low-power background mode: instantly resume fresh data when user re-focuses tab
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    void pollTick();
  }
});

window.addEventListener('beforeunload', () => {
  if (state.logEventSource) {
    state.logEventSource.close();
    state.logEventSource = null;
  }
});


// Top menu and the tiles of the Admin page
document.querySelectorAll('.nav-item').forEach((item) => {
  item.addEventListener('click', () => {
    const view = item.getAttribute('data-view');
    if (view) navigateTo(view);
  });
});



document.querySelectorAll('[data-close-modal]').forEach((btn) => {
  btn.addEventListener('click', (e) => {
    const modal = e.target.closest('.modal-overlay');
    if (modal) animateModalClose(modal);
  });
});

// ---------- Action menus (".menu-wrap" > [data-menu-toggle] + ".menu") ----------
function closeAllMenus(except = null) {
  document.querySelectorAll('.menu-wrap.open').forEach((wrap) => {
    if (wrap === except) return;
    wrap.classList.remove('open');
    wrap.querySelector('[data-menu-toggle]')?.setAttribute('aria-expanded', 'false');
  });
}

document.addEventListener('click', (e) => {
  const toggle = e.target.closest('[data-menu-toggle]');
  if (toggle) {
    const wrap = toggle.closest('.menu-wrap');
    const willOpen = !wrap.classList.contains('open');
    closeAllMenus(wrap);
    wrap.classList.toggle('open', willOpen);
    toggle.setAttribute('aria-expanded', String(willOpen));
    if (willOpen) {
      // Keep the menu inside the viewport on narrow screens.
      const menu = wrap.querySelector('.menu');
      if (menu) {
        menu.classList.remove('menu-left');
        const r = menu.getBoundingClientRect();
        if (r.left < 8) menu.classList.add('menu-left');
        menu.querySelector('.menu-item:not([disabled])')?.focus({ preventScroll: true });
      }
    }
    return;
  }
  if (e.target.closest('.menu .menu-item')) {
    closeAllMenus();
    return;
  }
  if (!e.target.closest('.menu')) closeAllMenus();
});

document.addEventListener('keydown', (e) => {
  const menu = e.target.closest?.('.menu-wrap.open .menu');
  if (!menu || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
  const items = [...menu.querySelectorAll('.menu-item:not([disabled])')];
  const idx = items.indexOf(document.activeElement);
  const next = e.key === 'ArrowDown' ? (idx + 1) % items.length : (idx - 1 + items.length) % items.length;
  items[next]?.focus();
  e.preventDefault();
});

window.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  const openMenu = document.querySelector('.menu-wrap.open');
  if (openMenu) {
    closeAllMenus();
    openMenu.querySelector('[data-menu-toggle]')?.focus();
    return;
  }
  // Close only the dialog on top (the last one opened in DOM order wins when stacked).
  const open = [...document.querySelectorAll('.modal-overlay.active')];
  const top = open.sort((a, b) => (Number(getComputedStyle(a).zIndex) || 0) - (Number(getComputedStyle(b).zIndex) || 0)).pop();
  if (top) animateModalClose(top);
});


// Strip single-shot hard-reload cache-buster query param if returning from self-update
try {
  const curUrl = new URL(window.location.href);
  if (curUrl.searchParams.has('_updated')) {
    curUrl.searchParams.delete('_updated');
    const cleanUrl = curUrl.pathname + (curUrl.search || '') + (curUrl.hash || '');
    window.history.replaceState(window.history.state, '', cleanUrl || '/');
  }
} catch (_) {}

// Start application
initGlobalMotionInteractions();
void syncThemeFromServer();
void initAuth();
