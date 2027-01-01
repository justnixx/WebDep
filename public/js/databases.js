/**
 * WebDep Managed Databases & Storage Engines Subsystem
 * PostgreSQL, MariaDB and Redis provisioning, connection management, status sync, and lifecycle controls.
 */

import { accessFact, appCard, emptyCard, fact, usageNumbers } from './app_cards.js';
import { cardTones } from './tones.js';
import { icon } from './icons.js';
import { engineMeta } from './db_engines.js';
import {
  state,
  escapeHtml,
  DB_PIPELINE_STAGES,
  syncOverviewResourceStatus,
  formatRelativeTime,
  setHtmlIfChanged,
  forgetRenderedHtml,
  matchesNodeFilter,
  appNodeBadgeHtml,
} from './state.js';
import { api, toast } from './api.js';
import { renderPipelineStages } from './deployments.js';
import { consumePendingViewStagger, staggerElements } from './motion_ui.js';

// Re-export the submodule through this module
export * from './databases_modal.js';
export { DB_PIPELINE_STAGES };

/** Why the last load failed, or empty. */
let loadError = '';

export async function loadDatabases(force = false) {
  if (typeof window.hasAnyPower === 'function' && !window.hasAnyPower(['databases', 'databases_manage']) && !window.canCreate?.('database')) {
    state.databases = [];
    const badge = document.getElementById('badge-databases-count');
    if (badge) badge.textContent = 0;
    return;
  }
  try {
    const list = await api('/api/databases', force ? { noCache: true } : {});
    const incoming = Array.isArray(list) ? list : [];
    loadError = '';
    const pendingSet = state.pendingLifecycleDatabases;
    if (!force && pendingSet && pendingSet.size > 0 && Array.isArray(state.databases)) {
      const prevById = new Map(state.databases.map((d) => [d.id, d]));
      state.databases = incoming.map((d) => {
        if (pendingSet.has(d.id) && prevById.has(d.id)) {
          return { ...d, status: prevById.get(d.id).status };
        }
        return d;
      });
    } else {
      state.databases = incoming;
    }
    for (const d of state.databases) {
      syncOverviewResourceStatus('database', d.id, d.status, d.status === 'running' ? (d.pid ?? null) : null);
    }
    const badge = document.getElementById('badge-databases-count');
    if (badge) badge.textContent = state.databases.length;
    window.leaveMissingEntity?.('database', force);
  } catch (err) {
    // Keep what is on screen: a request that failed doesn't mean the databases are gone.
    console.warn('Failed to load databases:', err);
    loadError = err.message;
  }
}

export function renderSingleDatabasePipeline(dbId, currentStage, currentStatus, detailText = '') {
  const numericId = Number(dbId);
  const targets = [`db-pipeline-track-${dbId}`, `db-pipeline-container-${dbId}`];
  if (
    state.selectedEntityKind === 'database' &&
    Number(state.selectedDatabaseId) === numericId &&
    state.currentView === 'deployments'
  ) {
    targets.push('main-pipeline-track');
  }

  for (const targetId of targets) {
    const el = document.getElementById(targetId);
    if (!el) continue;

    renderPipelineStages(targetId, currentStage, currentStatus, null, DB_PIPELINE_STAGES, `db:${numericId}`);

    if (currentStatus === 'success') {
      const subs = el.querySelectorAll('.water-node-sub');
      if (subs && subs.length > 0) {
        subs[subs.length - 1].textContent = 'Online';
      }
    } else if (detailText) {
      const activeSub = el.querySelector('.water-node-vial.active')?.closest('.water-stage-unit')?.querySelector('.water-node-sub');
      if (activeSub) activeSub.textContent = detailText;
    }

    if (targetId === 'main-pipeline-track') {
      const pBadge = document.getElementById('pipeline-status-badge');
      if (pBadge) {
        if (currentStatus === 'success') {
          pBadge.textContent = 'Online (live)';
          pBadge.className = 'badge badge-success';
        } else if (currentStatus === 'failed') {
          pBadge.textContent = detailText || 'Failed';
          pBadge.className = 'badge badge-danger';
        } else if (currentStatus === 'running') {
          pBadge.textContent = detailText || 'Running';
          pBadge.className = 'badge badge-warning';
        } else {
          pBadge.textContent = 'Idle';
          pBadge.className = 'badge badge-neutral';
        }
      }
    }
  }
}

export function renderDatabasePipeline(stage, status, detailText = '') {
  renderSingleDatabasePipeline('track', stage, status, detailText);
}

export async function loadDatabasesView() {
  await loadDatabases();
  renderDatabasesList();
}

export function renderDatabasesList() {
  const container = document.getElementById('databases-cards-container');
  if (!container) return;

  const list = state.databases || [];
  if (!state.databaseStatusFilter) state.databaseStatusFilter = 'all';

  const countAll = list.length;
  const countRunning = list.filter((d) => d.status === 'running').length;
  const countStopped = countAll - countRunning;

  const badge = document.getElementById('badge-databases-count');
  if (badge) {
    badge.textContent = countAll;
  }

  const elAll = document.getElementById('databases-filter-count-all');
  const elRunning = document.getElementById('databases-filter-count-running');
  const elStopped = document.getElementById('databases-filter-count-stopped');
  if (elAll) elAll.textContent = countAll;
  if (elRunning) elRunning.textContent = countRunning;
  if (elStopped) elStopped.textContent = countStopped;

  document.querySelectorAll('#databases-status-filters .pill').forEach((btn) => {
    btn.classList.toggle('active', btn.getAttribute('data-filter') === state.databaseStatusFilter);
  });

  const q = (document.getElementById('databases-search-input')?.value || '').toLowerCase().trim();
  const filter = state.databaseStatusFilter || 'all';

  const filtered = list.filter((d) => {
    if (!matchesNodeFilter(d)) return false;
    const isOnline = d.status === 'running';
    if (filter === 'running' && !isOnline) return false;
    if (filter === 'stopped' && isOnline) return false;
    if (!q) return true;
    return (d.name || '').toLowerCase().includes(q) ||
      (d.domain || '').toLowerCase().includes(q) ||
      (d.host || '').toLowerCase().includes(q) ||
      String(d.port || '').includes(q) ||
      (d.db_name || '').toLowerCase().includes(q) ||
      (d.db_user || '').toLowerCase().includes(q);
  });

  if (!list.length && loadError) {
    setHtmlIfChanged(container, `<div class="load-error">Could not load databases: ${escapeHtml(loadError)}</div>`);
    return;
  }

  if (!filtered.length) {
    const searching = Boolean(list.length);
    setHtmlIfChanged(container, emptyCard(
      searching ? 'Nothing found' : 'No databases yet',
      searching ? 'No database matches your search or filter.' : 'Create a PostgreSQL, MySQL, MariaDB or Redis database. Each one runs on its own.',
      !searching && window.canCreate('database') ? '<button class="btn btn-primary" onclick="openCreateDatabaseModal()">New database</button>' : '',
    ));
    return;
  }

  const resByDbId = new Map();
  for (const r of (state.overview?.resources || [])) {
    const did = r.databaseId ?? r.database_id;
    if (did != null) resByDbId.set(did, r);
  }

  // Cards already on screen (return visit, background refresh) must not be faded in again:
  // the view itself fades in on navigation, and re-animating them looked like a second load.
  const hadCards = Boolean(container.querySelector('.project-card'));
  const tones = cardTones(list, 'database');
  const STATUS = { running: ['online', 'Online'], starting: ['maintenance', 'Starting'], stopping: ['maintenance', 'Stopping'], error: ['offline', 'Error'] };
  setHtmlIfChanged(container, filtered.map((d) => {
    const isRunning = d.status === 'running';
    const busy = d.status === 'starting' || d.status === 'stopping';
    const [dot, status] = STATUS[d.status] || ['offline', 'Stopped'];
    const engine = engineMeta(d);
    const dbName = d.dbName || d.db_name || 'app';
    const dbUser = d.dbUser || d.db_user || 'app_user';
    const host = d.domain || d.host || '127.0.0.1';
    const resItem = resByDbId.get(d.id);
    const disk = d.diskFormatted || d.disk_formatted || resItem?.diskFormatted || resItem?.disk_formatted;
    const containerId = d.containerId || d.container_id || '';
    const linked = d.linkedProjectName || d.linked_project_name;
    const startedAt = d.startedAt || d.started_at;
    const scope = { databaseId: d.id, linkedProjectId: d.linkedProjectId ?? d.linked_project_id ?? null };
    return appCard({
      domId: `database-card-${d.id}`,
      kind: 'database',
      tone: tones[d.id],
      open: `openDatabaseWorkspace(${d.id}, 'deployments')`,
      mark: icon(engine.icon, { size: 28 }),
      name: d.name,
      sub: engine.label,
      lead: d.domain || linked ? `${d.domain ? `<span>${escapeHtml(d.domain)}</span>` : ''}${linked ? `<small>Used by ${escapeHtml(linked)}</small>` : ''}` : '',
      dot,
      dotId: `db-card-status-dot-${d.id}`,
      status,
      statusId: `db-card-status-badge-${d.id}`,
      command: d.psqlCommand || d.psql_command || `${engine.cli} -h ${host} -p ${d.port || engine.port} -U ${dbUser} -d ${dbName}`,
      pid: isRunning ? (d.pid || resItem?.pid || (containerId.startsWith('pid-') ? Number(containerId.slice(4)) : null)) : null,
      facts: [
        appNodeBadgeHtml(d.nodeId),
        fact('', `Port ${d.port || engine.port}`),
        accessFact(d.accessMode || d.access_mode, d.allowedIps || d.allowed_ips),
        isRunning && startedAt ? fact('clock', `Started ${formatRelativeTime(startedAt)}`) : '',
      ],
      numbers: usageNumbers(resItem, isRunning, disk),
      actions: `
        ${hasAnyPower(['databases', 'databases_manage'], scope) ? `
          <button class="btn ${isRunning ? 'btn-danger' : 'btn-success'} btn-sm" id="btn-db-toggle-${d.id}" onclick="toggleDatabaseState(${d.id})" ${busy ? 'disabled' : ''} title="${isRunning ? 'Stop database' : 'Start database'}"><span>${isRunning ? 'Stop' : busy ? status : 'Start'}</span></button>
          <button class="btn btn-secondary btn-sm" onclick="openDatabaseWorkspace(${d.id}, 'files')" title="Files of the database (read only)">Files</button>
          <button class="btn btn-secondary btn-sm" onclick="openDatabaseWorkspace(${d.id}, 'logs')">Logs</button>` : ''}
        ${hasAnyPower(['databases_manage', 'env'], scope) ? `<button class="btn btn-secondary btn-sm btn-icon" onclick="showDatabaseDetails(${d.id})" title="Connection details" aria-label="Connection details">${icon('key', { size: 14 })}</button>` : ''}`,
    });
  }).join(''));

  if (consumePendingViewStagger('databases') && !hadCards) {
    staggerElements(container.querySelectorAll('.project-card'), { y: 12 });
  }
}

export function syncDatabaseCardState(id, status) {
  const isRunning = status === 'running';
  const isStarting = status === 'starting';
  const isStopping = status === 'stopping';
  const isError = status === 'error';

  const cardDot = document.getElementById(`db-card-status-dot-${id}`);
  if (cardDot) {
    cardDot.className = `status-dot ${isRunning ? 'online' : (isStarting || isStopping) ? 'maintenance' : 'offline'}`;
  }

  const cardBadge = document.getElementById(`db-card-status-badge-${id}`);
  if (cardBadge) {
    if (isRunning) {
      cardBadge.textContent = 'Online';
      cardBadge.className = 'badge badge-success';
    } else if (isStarting) {
      cardBadge.textContent = 'Starting';
      cardBadge.className = 'badge badge-warning';
    } else if (isStopping) {
      cardBadge.textContent = 'Stopping';
      cardBadge.className = 'badge badge-warning';
    } else if (isError) {
      cardBadge.textContent = 'Error';
      cardBadge.className = 'badge badge-danger';
    } else {
      cardBadge.textContent = 'Stopped';
      cardBadge.className = 'badge badge-danger';
    }
  }

  const toggleBtn = document.getElementById(`btn-db-toggle-${id}`);
  forgetRenderedHtml(cardBadge || toggleBtn);
  if (toggleBtn) {
    toggleBtn.disabled = isStarting || isStopping;
    const span = toggleBtn.querySelector('span') || toggleBtn;
    if (isRunning) {
      span.textContent = 'Stop';
      toggleBtn.title = 'Stop Database';
      toggleBtn.className = 'btn btn-danger btn-sm';
    } else if (isStarting) {
      span.innerHTML = '<span class="btn-spinner"></span> Starting';
      toggleBtn.title = 'Starting Database';
      toggleBtn.className = 'btn btn-secondary btn-sm';
    } else if (isStopping) {
      span.innerHTML = '<span class="btn-spinner"></span> Stopping';
      toggleBtn.title = 'Stopping Database';
      toggleBtn.className = 'btn btn-secondary btn-sm';
    } else {
      span.textContent = 'Start';
      toggleBtn.title = 'Start Database';
      toggleBtn.className = 'btn btn-success btn-sm';
    }
  }

  if (state.selectedEntityKind === 'database' && Number(state.selectedDatabaseId) === Number(id)) {
    state.lastWsBannerSig = null;
    if (typeof window.renderWebsiteWorkspaceHeader === 'function') {
      window.renderWebsiteWorkspaceHeader();
    }
  }

  if (isRunning) {
    renderSingleDatabasePipeline(id, 'healthy', 'success', 'Online');
  } else if (isStarting) {
    renderSingleDatabasePipeline(id, 'spawning', 'running', 'Starting');
  } else if (isStopping) {
    renderSingleDatabasePipeline(id, 'spawning', 'running', 'Stopping');
  } else if (isError) {
    renderSingleDatabasePipeline(id, 'spawning', 'failed', 'Error');
  } else {
    renderSingleDatabasePipeline(id, 'sandbox', 'idle', 'Idle');
  }
}

export async function toggleDatabaseState(id) {
  const numId = Number(id);
  const currentDb = (state.databases || []).find((d) => d.id === numId);
  if (!currentDb) return;

  const isCurrentlyRunning = currentDb.status === 'running';
  state.pendingLifecycleDatabases?.add(numId);

  if (!isCurrentlyRunning) {
    currentDb.status = 'starting';
    syncOverviewResourceStatus('database', numId, 'starting');
    syncDatabaseCardState(numId, 'starting');

    const startPromise = api(`/api/databases/${numId}/start`, { method: 'POST', timeoutMs: 25000 });

    renderSingleDatabasePipeline(numId, 'sandbox', 'running', 'Checking port');
    const stageTimers = [
      setTimeout(() => renderSingleDatabasePipeline(numId, 'initdb', 'running', 'Data cluster'), 1400),
      setTimeout(() => renderSingleDatabasePipeline(numId, 'security', 'running', 'Security rules'), 2800),
      setTimeout(() => renderSingleDatabasePipeline(numId, 'spawning', 'running', 'Spawning engine'), 4200),
    ];

    try {
      const updatedDb = await startPromise;
      stageTimers.forEach(clearTimeout);
      const latestDb = (state.databases || []).find((d) => d.id === numId) || currentDb;
      if (updatedDb && updatedDb.id) {
        Object.assign(latestDb, updatedDb);
      }
      latestDb.status = updatedDb?.status || 'running';
      if (!latestDb.startedAt && !latestDb.started_at) {
        latestDb.startedAt = Date.now();
      }
      syncOverviewResourceStatus('database', numId, latestDb.status, latestDb.pid ?? null);
      syncDatabaseCardState(numId, latestDb.status);

      toast(`${engineMeta(latestDb).label} database '${latestDb.name || '#' + numId}' is online.`, 'success');
    } catch (err) {
      stageTimers.forEach(clearTimeout);
      currentDb.status = 'error';
      syncOverviewResourceStatus('database', numId, 'error', null);
      syncDatabaseCardState(numId, 'error');
      renderSingleDatabasePipeline(numId, 'spawning', 'failed', 'Start failed');
      toast(`Failed to start database: ${err.message}`, 'error');
    }
  } else {
    currentDb.status = 'stopping';
    syncOverviewResourceStatus('database', numId, 'stopping');
    syncDatabaseCardState(numId, 'stopping');
    renderSingleDatabasePipeline(numId, 'spawning', 'running', 'Stopping engine');

    try {
      const updatedDb = await api(`/api/databases/${numId}/stop`, { method: 'POST', timeoutMs: 15000 });
      const latestDb = (state.databases || []).find((d) => d.id === numId) || currentDb;
      if (updatedDb && updatedDb.id) {
        Object.assign(latestDb, updatedDb);
      }
      latestDb.status = updatedDb?.status || 'stopped';
      latestDb.startedAt = null;
      latestDb.started_at = null;
      syncOverviewResourceStatus('database', numId, latestDb.status, null);
      syncDatabaseCardState(numId, latestDb.status);
      renderSingleDatabasePipeline(numId, 'sandbox', 'idle', 'Idle');
      toast(`Database '${latestDb.name || '#' + numId}' stopped.`, 'info');
    } catch (err) {
      currentDb.status = 'error';
      syncOverviewResourceStatus('database', numId, 'error', null);
      syncDatabaseCardState(numId, 'error');
      renderSingleDatabasePipeline(numId, 'spawning', 'failed', 'Stop failed');
      toast(`Failed to stop database: ${err.message}`, 'error');
    }
  }

  state.pendingLifecycleDatabases?.delete(numId);
  await loadDatabases(true);
  if (state.currentView === 'databases') {
    renderDatabasesList();
  }
  if (state.selectedEntityKind === 'database' && Number(state.selectedDatabaseId) === numId) {
    state.lastWsBannerSig = null;
    if (typeof window.renderWebsiteWorkspaceHeader === 'function') window.renderWebsiteWorkspaceHeader();
    if (state.currentView === 'deployments' && typeof window.loadDeploymentsView === 'function') {
      void window.loadDeploymentsView();
    }
  }
}

export async function restartDatabase(id) {
  const numId = Number(id);
  const currentDb = (state.databases || []).find((d) => d.id === numId);
  if (!currentDb) return;

  state.pendingLifecycleDatabases?.add(numId);
  currentDb.status = 'starting';
  syncOverviewResourceStatus('database', numId, 'starting');
  syncDatabaseCardState(numId, 'starting');
  renderSingleDatabasePipeline(numId, 'spawning', 'running', 'Restarting engine');

  try {
    const updatedDb = await api(`/api/databases/${numId}/restart`, { method: 'POST', timeoutMs: 25000 });
    const latestDb = (state.databases || []).find((d) => d.id === numId) || currentDb;
    if (updatedDb && updatedDb.id) {
      Object.assign(latestDb, updatedDb);
    }
    latestDb.status = updatedDb?.status || 'running';
    if (!updatedDb?.startedAt && !updatedDb?.started_at) {
      latestDb.startedAt = Date.now();
    }
    syncOverviewResourceStatus('database', numId, latestDb.status, latestDb.pid ?? null);
    syncDatabaseCardState(numId, latestDb.status);
    toast(`${engineMeta(latestDb).label} database '${latestDb.name || '#' + numId}' restarted.`, 'success');
  } catch (err) {
    currentDb.status = 'error';
    syncOverviewResourceStatus('database', numId, 'error', null);
    syncDatabaseCardState(numId, 'error');
    renderSingleDatabasePipeline(numId, 'spawning', 'failed', 'Restart failed');
    toast(`Failed to restart database: ${err.message}`, 'error');
  }

  state.pendingLifecycleDatabases?.delete(numId);
  await loadDatabases(true);
  if (state.currentView === 'databases') {
    renderDatabasesList();
  }
  if (state.selectedEntityKind === 'database' && Number(state.selectedDatabaseId) === numId) {
    state.lastWsBannerSig = null;
    if (typeof window.renderWebsiteWorkspaceHeader === 'function') window.renderWebsiteWorkspaceHeader();
    if (state.currentView === 'deployments' && typeof window.loadDeploymentsView === 'function') {
      void window.loadDeploymentsView();
    }
  }
}

// Bind search and status filters
document.getElementById('databases-search-input')?.addEventListener('input', renderDatabasesList);
document.querySelectorAll('#databases-status-filters .pill').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.databaseStatusFilter = btn.getAttribute('data-filter') || 'all';
    renderDatabasesList();
  });
});

window.loadDatabases = loadDatabases;
window.loadDatabasesView = loadDatabasesView;
window.renderDatabasesList = renderDatabasesList;
window.renderSingleDatabasePipeline = renderSingleDatabasePipeline;
window.renderDatabasePipeline = renderDatabasePipeline;
window.syncDatabaseCardState = syncDatabaseCardState;
window.toggleDatabaseState = toggleDatabaseState;
window.restartDatabase = restartDatabase;
