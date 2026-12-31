/**
 * WebDep Deployments Subsystem
 * Git integrations, deployments list view, execution triggers, and modal details
 */

import { icon } from './icons.js';
import {
  state,
  getSelectedProject,
  claimForProject,
  getSelectedDatabase,
  DB_PIPELINE_STAGES,
  paginateAndRender,
  escapeHtml,
  jsArg,
  formatDate,
  formatRelativeTime,
  setHtmlIfChanged,
  openModal,
  showConfirmDialog,
  hasCachedApi,
  isPublicIp,
  renderPublicIpPill,
  setButtonBusy,
  restoreButtonIdle,
} from './state.js';
import { api, toast } from './api.js';
import { formatLogLine } from './logs.js';
import { loadOverview } from './overview.js';
import { loadProjects, renderProjectsList } from './websites.js';

// Re-export Modular Subsystems
export * from './pipeline_engine.js';
export * from './releases.js';
export * from './backups.js';
export * from './env_vars.js';

import { waterPipelines, renderPipelineStages, resetWaterPipeline, recallPipeline } from './pipeline_engine.js';
import { loadAppUsageCards } from './app_usage.js';

// ============================================================================
// View 3: GitHub View
// ============================================================================
async function loadGithubView() {
  const p = getSelectedProject();
  if (!p) return;

  const fetchBtn = document.getElementById('github-fetch-btn');
  if (fetchBtn) fetchBtn.style.display = hasPower('deploy') ? '' : 'none';

  const branchBadge = document.getElementById('github-branch-badge');
  if (branchBadge) branchBadge.textContent = p.branch;

  // Load Commits
  const tbody = document.getElementById('github-commits-table');
  const commitsPath = `/api/projects/${p.id}/commits`;
  const loading = '<tr><td colspan="6" style="text-align: center; padding: 24px;">Loading commits from mirror</td></tr>';
  const isOpen = claimForProject(tbody, p, loading);
  syncFetchButton();
  if (!hasCachedApi(commitsPath)) tbody.innerHTML = loading;
  try {
    const commits = await api(commitsPath, { noCache: true });
    if (!isOpen()) return;
    if (!commits.length) {
      tbody.innerHTML = '<tr><td colspan="6" style="text-align: center; padding: 24px;">No commits found. Click "Fetch Updates" above to sync with GitHub.</td></tr>';
      const bar = document.getElementById('github-commits-pagination');
      if (bar) bar.innerHTML = '';
      return;
    }
    paginateAndRender(commits, 'commits', 'github-commits-pagination', (slice) => {
      tbody.innerHTML = slice.map((c) => {
        const isLive = c.live;
        return `
          <tr>
            <td><span class="sha-pill">${c.shortSha || shortSha(c.sha)}</span></td>
            <td style="max-width: 320px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-weight: 500;">
              ${escapeHtml(c.message)}
            </td>
            <td>${escapeHtml(c.author || 'Unknown')}</td>
            <td>${formatDate(c.date)}</td>
            <td>
              ${isLive ? '<span class="badge badge-success">Live</span>' : c.deployedBefore ? '<span class="badge badge-neutral">Previously deployed</span>' : '<span style="color:var(--text-dim)">-</span>'}
            </td>
            <td>
              ${hasPower('deploy') ? `
                <button class="btn btn-primary btn-sm" onclick="deployProject(${p.id}, ${jsArg(c.sha)})" ${isLive ? 'disabled' : ''}>
                  Deploy Commit
                </button>
              ` : '<span style="color:var(--text-dim); font-size:12px;">Read-only</span>'}
            </td>
          </tr>
        `;
      }).join('');
    });
  } catch (err) {
    if (!isOpen()) return;
    tbody.innerHTML = `<tr><td colspan="6" style="text-align: center; color: var(--danger); padding: 24px;">${escapeHtml(err.message)}</td></tr>`;
  }
}

document.getElementById('github-fetch-btn')?.addEventListener('click', async () => {
  const p = getSelectedProject();
  if (!p) return;
  await fetchProjectUpdates(p.id);
});

/** Apps whose commits are being fetched. Only their own button is busy. */
const fetchingApps = new Set();

function syncFetchButton() {
  const btn = document.getElementById('github-fetch-btn');
  if (!btn) return;
  const busy = fetchingApps.has(state.selectedProjectId);
  btn.disabled = busy;
  btn.classList.toggle('loading', busy);
}

async function fetchProjectUpdates(projectId) {
  fetchingApps.add(projectId);
  syncFetchButton();
  toast('Fetching latest commits from GitHub', 'info');
  try {
    const res = await api(`/api/projects/${projectId}/fetch`, { method: 'POST', timeoutMs: 30000 });
    const revLabel = res.sha ? shortSha(res.sha) : 'latest';
    if (res.hasNewCommits) {
      toast(`Fetched new commits (${revLabel}) from GitHub. Ready to deploy.`, 'success');
    } else if (res.needsDeploy) {
      toast(`Already up to date with GitHub (${revLabel}). Ready to deploy.`, 'success');
    } else {
      toast(`Already up to date with GitHub (${revLabel}). Live deployment matches.`, 'success');
    }
    await loadProjects();
    if (state.currentView === 'projects') renderProjectsList();
    if (state.currentView === 'github') await loadGithubView();
    if (state.currentView === 'overview') await loadOverview();
  } catch (err) {
    toast(`Fetch failed: ${err.message}`, 'error');
  } finally {
    fetchingApps.delete(projectId);
    syncFetchButton();
  }
}

// ============================================================================
// View 4: Deployments Pipeline
// ============================================================================
let deploymentPollTimer = null;

async function loadDatabaseOverviewSection(db) {
  if (deploymentPollTimer) {
    clearTimeout(deploymentPollTimer);
    deploymentPollTimer = null;
  }

  const depTitle = document.getElementById('deployments-view-title');
  const depDesc = document.getElementById('deployments-view-desc');
  if (depTitle) depTitle.textContent = 'Overview';
  if (depDesc) {
    depDesc.textContent = `Live PostgreSQL cluster metrics, runtime lifecycle, and endpoint details for ${db.name}`;
  }

  const depRecordsCard = document.getElementById('deployments-records-card');
  const dbDetailsCard = document.getElementById('db-overview-details-card');
  if (depRecordsCard) depRecordsCard.style.display = 'none';
  if (dbDetailsCard) dbDetailsCard.style.display = '';

  void loadAppUsageCards({ kind: 'database', id: db.id, name: db.name });

  const isRunning = db.status === 'running';
  const isStarting = db.status === 'starting';
  const isStopping = db.status === 'stopping';
  const isError = db.status === 'error';

  const badge = document.getElementById('pipeline-status-badge');
  let stage = 'sandbox';
  let stageStatus = 'idle';
  if (isRunning) {
    stage = 'healthy';
    stageStatus = 'success';
    if (badge) { badge.textContent = 'Online (live)'; badge.className = 'badge badge-success'; }
  } else if (isStarting) {
    stage = 'spawning';
    stageStatus = 'running';
    if (badge) { badge.textContent = 'Starting engine'; badge.className = 'badge badge-warning'; }
  } else if (isStopping) {
    stage = 'spawning';
    stageStatus = 'running';
    if (badge) { badge.textContent = 'Stopping engine'; badge.className = 'badge badge-warning'; }
  } else if (isError) {
    stage = 'spawning';
    stageStatus = 'failed';
    if (badge) { badge.textContent = 'Error'; badge.className = 'badge badge-danger'; }
  } else {
    if (badge) { badge.textContent = 'Stopped'; badge.className = 'badge badge-danger'; }
  }
  renderPipelineStages('main-pipeline-track', stage, stageStatus, null, DB_PIPELINE_STAGES, `db:${db.id}`);
  if (isRunning) {
    const subs = document.getElementById('main-pipeline-track')?.querySelectorAll('.water-node-sub');
    if (subs && subs.length > 0) subs[subs.length - 1].textContent = 'Online';
  }

  const accessMode = db.accessMode || db.access_mode || 'local';
  const accessBadge = document.getElementById('db-overview-access-badge');
  if (accessBadge) {
    if (accessMode === 'public') {
      accessBadge.textContent = 'Public internet';
      accessBadge.className = 'badge badge-warning';
    } else if (accessMode === 'allowlist') {
      accessBadge.textContent = 'IP whitelist';
      accessBadge.className = 'badge badge-info';
    } else {
      accessBadge.textContent = 'Localhost only';
      accessBadge.className = 'badge badge-neutral';
    }
  }

  const body = document.getElementById('db-overview-details-body');
  if (body) {
    const hostOrDomain = db.domain ? db.domain : (db.host || '127.0.0.1');
    const dbName = db.dbName || db.db_name || 'app';
    const dbUser = db.dbUser || db.db_user || 'app_user';
    const linkedName = db.linkedProjectName || db.linked_project_name || 'Standalone Cluster';
    const dataDir = db.dataDir || db.data_dir || `data/databases/db-${db.id}`;
    const psqlCmd = db.psqlCommand || db.psql_command || `psql -h ${hostOrDomain} -p ${db.port || 5432} -U ${dbUser} -d ${dbName}`;
    const canCreds = typeof window.hasAnyPower === 'function' ? window.hasAnyPower(['databases_manage', 'env']) : false;
    const canManage = typeof window.hasPower === 'function' ? window.hasPower('databases_manage') : false;

    const nextHtml = `
      <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 12px; margin-bottom: 12px;">
        <div style="background: var(--bg-alt); border: 1px solid var(--border-subtle); border-radius: var(--radius-sm); padding: 10px 12px;">
          <div style="font-size: 11px; color: var(--text-dim); margin-bottom: 4px;">Host / Endpoint</div>
          <div style="font-family: var(--font-mono); font-size: 12.5px; color: var(--text-main); font-weight: 600; display: flex; align-items: center; gap: 4px; flex-wrap: wrap;">${isPublicIp(hostOrDomain) ? `${renderPublicIpPill(hostOrDomain, { label: 'Host' })}:${db.port || 5432}` : `${escapeHtml(hostOrDomain)}:${db.port || 5432}`}</div>
        </div>
        <div style="background: var(--bg-alt); border: 1px solid var(--border-subtle); border-radius: var(--radius-sm); padding: 10px 12px;">
          <div style="font-size: 11px; color: var(--text-dim); margin-bottom: 4px;">Database Name</div>
          <div style="font-family: var(--font-mono); font-size: 12.5px; color: var(--text-main); font-weight: 600;">${escapeHtml(dbName)}</div>
        </div>
        <div style="background: var(--bg-alt); border: 1px solid var(--border-subtle); border-radius: var(--radius-sm); padding: 10px 12px;">
          <div style="font-size: 11px; color: var(--text-dim); margin-bottom: 4px;">Database User</div>
          <div style="font-family: var(--font-mono); font-size: 12.5px; color: var(--text-main); font-weight: 600;">${escapeHtml(dbUser)}</div>
        </div>
        <div style="background: var(--bg-alt); border: 1px solid var(--border-subtle); border-radius: var(--radius-sm); padding: 10px 12px;">
          <div style="font-size: 11px; color: var(--text-dim); margin-bottom: 4px;">Linked Application</div>
          <div style="font-size: 12.5px; color: var(--text-main); font-weight: 600;">${escapeHtml(linkedName)}</div>
        </div>
      </div>
      <div style="display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; background: var(--bg-alt); border: 1px solid var(--border-subtle); border-radius: var(--radius-sm); padding: 8px 12px;">
        <div style="min-width: 0; flex: 1 1 260px;">
          <div style="font-size: 11px; color: var(--text-dim); margin-bottom: 2px;">PostgreSQL CLI Command &bull; Data Dir: <code style="overflow-wrap: anywhere;">${escapeHtml(dataDir)}</code></div>
          <code style="font-size: 12px; color: var(--text-main); word-break: break-all;">${escapeHtml(psqlCmd)}</code>
        </div>
        <div style="display: flex; gap: 6px; flex-shrink: 0;">
          ${canCreds ? `<button class="btn btn-secondary btn-sm" onclick="showDatabaseDetails(${db.id})" title="Connection Strings &amp; Credentials">Creds</button>` : ''}
          <button class="btn btn-secondary btn-sm" onclick="switchWebsiteTab('logs')">Logs</button>
          <button class="btn btn-secondary btn-sm" onclick="switchWebsiteTab('files')">Files</button>
        </div>
      </div>
    `;
    setHtmlIfChanged(body, nextHtml);
  }
}

async function loadDeploymentsView() {
  if (state.selectedEntityKind === 'database') {
    const db = getSelectedDatabase();
    if (db) {
      await loadDatabaseOverviewSection(db);
    }
    return;
  }

  const depRecordsCard = document.getElementById('deployments-records-card');
  const dbDetailsCard = document.getElementById('db-overview-details-card');
  if (depRecordsCard) depRecordsCard.style.display = '';
  if (dbDetailsCard) dbDetailsCard.style.display = 'none';

  const p = getSelectedProject();
  const query = p ? `?project=${p.id}&limit=50` : '?limit=50';
  const tbody = document.getElementById('deployments-table-body');
  const drawPipeline = (stage, status, depId = null) => {
    renderPipelineStages('main-pipeline-track', stage, status, depId, undefined, p ? `project:${p.id}` : null);
  };

  const isService = p && p.project_kind === 'service';
  const depTitle = document.getElementById('deployments-view-title');
  const depDesc = document.getElementById('deployments-view-desc');
  if (depTitle) {
    depTitle.textContent = 'Overview';
  }
  if (depDesc) {
    depDesc.textContent = isService
      ? 'Live resource usage, service lifecycle pipeline, and recent deployment records'
      : 'Live resource usage, deployment pipeline, and recent deployment records';
  }

  if (p) recallPipeline('main-pipeline-track', `project:${p.id}`);

  // Load 4 app usage cards (CPU, RAM, Network Inbound/Outbound graph, Disk) concurrently
  void loadAppUsageCards(p);

  try {
    const deployments = await api(`/api/deployments${query}`, { noCache: true });
    if (p && getSelectedProject()?.id !== p.id) return; // another app was opened meanwhile

    const active = deployments.find((d) => d.status === 'running' || d.status === 'pending' || d.status === 'in_progress');
    state.activeDeployment = active || null;
    const badge = document.getElementById('pipeline-status-badge');
    const latest = deployments.length ? deployments[0] : null;

    if (active) {
      if (badge) {
        const kindLabel = active.kind ? active.kind.charAt(0).toUpperCase() + active.kind.slice(1).toLowerCase() : 'Deploy';
        const stageLabel = active.stage ? active.stage.replace(/_/g, ' ').toLowerCase() : 'running';
        badge.textContent = `${kindLabel} (${stageLabel})`;
        badge.className = 'badge badge-warning';
      }
      drawPipeline(active.stage, active.status, active.id);
      showCancelButton(active);

      // Auto-poll while deployment is in flight so the UI updates live in real-time
      if (deploymentPollTimer) clearTimeout(deploymentPollTimer);
      deploymentPollTimer = setTimeout(() => {
        if (state.currentView === 'deployments') {
          void loadDeploymentsView();
        }
      }, 1500);
    } else {
      showCancelButton(null);
      if (deploymentPollTimer) {
        clearTimeout(deploymentPollTimer);
        deploymentPollTimer = null;
      }
      // Re-enable any deploy buttons that were in "Deploying" spinner state
      const btns = document.querySelectorAll(`button[onclick*="deployProject"]`);
      btns.forEach((b) => {
        if (b.disabled && b.getAttribute('aria-busy') === 'true') restoreButtonIdle(b, 'Deploy');
      });

      if (latest) {
        const pWater = waterPipelines['main-pipeline-track'];
        if (latest.status === 'success') {
          if (pWater && pWater.isLooping && pWater.currentProgress < 6.95 && pWater.lastDeploymentId === latest.id) {
            if (badge) {
              badge.textContent = 'Finalizing deployment';
              badge.className = 'badge badge-warning';
            }
            drawPipeline('health_checking', 'success', latest.id);
          } else {
            if (badge) {
              badge.textContent = 'Deployed (live)';
              badge.className = 'badge badge-success';
            }
            drawPipeline('health_checking', 'success', latest.id);
          }
        } else if (latest.status === 'cancelled') {
          if (badge) {
            badge.textContent = 'Cancelled';
            badge.className = 'badge badge-neutral';
          }
          drawPipeline(latest.stage, 'cancelled', latest.id);
        } else if (latest.status === 'failed') {
          if (badge) {
            const stageLabel = latest.stage ? latest.stage.replace(/_/g, ' ').toLowerCase() : 'error';
            badge.textContent = `Failed (${stageLabel})`;
            badge.className = 'badge badge-danger';
          }
          drawPipeline(latest.stage, 'failed', latest.id);
        } else {
          if (badge) {
            badge.textContent = 'Idle';
            badge.className = 'badge badge-neutral';
          }
          drawPipeline('idle', 'idle');
        }
      } else if (p && p.app_status === 'running') {
        if (badge) {
          badge.textContent = 'Online (live)';
          badge.className = 'badge badge-success';
        }
        drawPipeline('health_checking', 'success', null);
      } else {
        if (badge) {
          badge.textContent = 'Idle';
          badge.className = 'badge badge-neutral';
        }
        drawPipeline('idle', 'idle');
      }
    }

    const countBadge = document.getElementById('deployments-count-badge');
    if (countBadge) {
      countBadge.textContent = `${deployments.length} kept`;
    }

    if (!deployments.length) {
      const emptyDesc = isService
        ? 'Service is supervised and managed via daemon lifecycle. New builds or rollbacks will appear here.'
        : 'No deployments triggered yet. Deploy from GitHub or click Deploy to record build history.';
      tbody.innerHTML = `
        <tr class="deployments-empty-row">
          <td colspan="7">
            <div class="deployments-empty-state">
              <div class="deployments-empty-icon">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
                  <path d="M12 2L2 7l10 5 10-5-10-5z"></path>
                  <path d="M2 17l10 5 10-5"></path>
                  <path d="M2 12l10 5 10-5"></path>
                </svg>
              </div>
              <div class="deployments-empty-title">No deployment records yet</div>
              <div class="deployments-empty-desc">${emptyDesc}</div>
            </div>
          </td>
        </tr>
      `;
      const bar = document.getElementById('deployments-pagination');
      if (bar) bar.innerHTML = '';
      return;
    }

    paginateAndRender(deployments, 'deployments', 'deployments-pagination', (slice) => {
      setHtmlIfChanged(tbody, slice.map((d) => renderDeploymentRow(d, false)).join(''));
    });
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="7" style="text-align: center; color: var(--danger); padding: 24px;">${escapeHtml(err.message)}</td></tr>`;
  }
}

/** Deployments someone asked to cancel, until they have ended. */
const cancelling = new Set();
// Once the new version goes live it can't be stopped any more.
const canCancel = (d) => isDeploymentActive(d) && !['deploying', 'health_checking'].includes(d.stage) && hasPower('deploy');

/** The Cancel button next to the pipeline's status. */
function showCancelButton(d) {
  const btn = document.getElementById('pipeline-cancel-btn');
  if (!btn) return;
  btn.hidden = !d || !canCancel(d);
  if (btn.hidden) return;
  btn.disabled = cancelling.has(d.id);
  btn.textContent = btn.disabled ? 'Cancelling' : 'Cancel';
  btn.onclick = () => void cancelDeployment(d.id);
}

async function cancelDeployment(depId) {
  const ok = await showConfirmDialog({
    title: `Stop deployment #${depId}`,
    message: 'The build stops and the app keeps the version it runs now.',
    confirmText: 'Stop deployment',
    danger: true,
  });
  if (!ok) return;
  cancelling.add(depId);
  try {
    await api(`/api/deployments/${depId}/cancel`, { method: 'POST' });
    toast(`Deployment #${depId} is being cancelled.`, 'info');
  } catch (err) {
    toast(err.message, 'error');
    cancelling.delete(depId);
  }
  if (state.currentView === 'deployments') await loadDeploymentsView();
}

function renderDeploymentRow(d, isOverview = false) {
  let badgeClass = 'badge-neutral';
  const isRunning = d.status === 'running' || d.status === 'pending' || d.status === 'in_progress';
  if (d.status === 'success') badgeClass = 'badge-success';
  else if (d.status === 'failed') badgeClass = 'badge-danger';
  else if (isRunning) badgeClass = 'badge-warning';

  const sha = d.sha ? `<span class="sha-pill">${shortSha(d.sha)}</span>` : '<span style="color:var(--text-dim)">--</span>';
  const duration = d.finished_at && d.started_at ? `${Math.round((d.finished_at - d.started_at) / 1000)}s` : (isRunning ? 'Running' : '--');
  const rawKind = d.kind || 'deploy';
  const kindLabel = rawKind.charAt(0).toUpperCase() + rawKind.slice(1).toLowerCase().replace(/_/g, ' ');
  const rawStatus = d.status || '';
  const statusLabel = rawStatus ? rawStatus.charAt(0).toUpperCase() + rawStatus.slice(1).toLowerCase().replace(/_/g, ' ') : '';
  const secondCol = isOverview
    ? `<td><strong>${escapeHtml(d.project_name || 'Website')}</strong></td>`
    : `<td><span class="badge badge-neutral">${escapeHtml(kindLabel)}</span></td>`;

  return `
    <tr>
      <td><strong>#${d.id}</strong></td>
      ${secondCol}
      <td>${sha}</td>
      <td>${duration}</td>
      <td><span class="badge ${badgeClass}">${escapeHtml(statusLabel)}</span></td>
      <td><span style="font-size:12px; color:var(--text-muted);">${formatRelativeTime(d.started_at)}</span></td>
      <td>
        ${hasPower('logs') ? `<button class="btn btn-secondary btn-sm" onclick="openDeploymentDetails(${d.id})">Logs</button>` : (canCancel(d) ? '' : '<span style="color:var(--text-dim); font-size:11.5px;">--</span>')}
        ${canCancel(d) ? `<button class="btn btn-danger btn-sm" onclick="cancelDeployment(${d.id})" ${cancelling.has(d.id) ? 'disabled' : ''}>${cancelling.has(d.id) ? 'Cancelling' : 'Cancel'}</button>` : ''}
      </td>
    </tr>
  `;
}

// Deploy button trigger
async function deployProject(projectId, sha = null) {
  // Never fall back to another app when this one isn't in the list yet: that deployed the wrong app.
  const p = projectId
    ? state.projects.find((x) => x.id === Number(projectId)) || { id: Number(projectId), name: `app #${projectId}` }
    : getSelectedProject();
  if (!p) return;

  const btns = document.querySelectorAll(`button[onclick*="deployProject(${p.id})"]`);
  btns.forEach((b) => {
    setButtonBusy(b, 'Deploying');
  });

  resetWaterPipeline('main-pipeline-track', `project:${p.id}`);
  const badge = document.getElementById('pipeline-status-badge');
  if (badge) {
    badge.textContent = 'Starting deployment';
    badge.className = 'badge badge-warning';
  }

  try {
    if (p.project_kind === 'service' && typeof window.renderSingleServicePipeline === 'function') {
      window.renderSingleServicePipeline(p.id, 'source', 'running', 'Deploy (source)');
    }
    const res = await api(`/api/projects/${p.id}/deploy`, { method: 'POST', body: sha ? { sha } : {} });
    toast(`Deployment #${res.deploymentId} started for ${p.name}`, 'success');
    if (typeof window.navigateTo === 'function') {
      window.navigateTo('deployments', p.id);
    }
  } catch (err) {
    if (p.project_kind === 'service' && typeof window.renderSingleServicePipeline === 'function') {
      window.renderSingleServicePipeline(p.id, 'source', 'failed', 'Deploy failed');
    }
    toast(`Deployment failed to start: ${err.message}`, 'error');
    btns.forEach((b) => restoreButtonIdle(b, 'Deploy'));
  }
}

// Deployment Details Modal
const isDeploymentActive = (d) => ['running', 'pending', 'in_progress'].includes(d.status);
/** Goes up each time the dialog opens, so an earlier deployment's late answer is dropped. */
let detailsTurn = 0;

function renderDeploymentMeta(d) {
  const status = d.status || '';
  const statusLabel = status.charAt(0).toUpperCase() + status.slice(1).toLowerCase().replace(/_/g, ' ');
  const badgeClass = { success: 'badge-success', failed: 'badge-danger' }[status] || 'badge-warning';
  const stage = isDeploymentActive(d) && d.stage ? ` (${d.stage.replace(/_/g, ' ')})` : '';
  const seconds = d.started_at ? Math.max(0, Math.round(((d.finished_at || Date.now()) - d.started_at) / 1000)) : null;
  return `
    <div class="dep-details-meta-row">
      <div><strong>Status:</strong> <span class="badge ${badgeClass}">${escapeHtml(statusLabel + stage)}</span></div>
      <div><strong>Commit:</strong> ${d.sha ? `<span class="sha-pill">${shortSha(d.sha)}</span>` : '--'}</div>
      <div><strong>Started:</strong> ${formatDate(d.started_at)}</div>
      <div><strong>Duration:</strong> ${seconds === null ? '--' : `${seconds}s`}</div>
    </div>
    ${d.error ? `<div class="dep-details-error">${escapeHtml(d.error)}</div>` : ''}
  `;
}

/** Adds the lines that aren't shown yet, and follows them unless the user scrolled up to read. */
function appendDeploymentLogs(logsDiv, logs, lastId) {
  const fresh = logs.filter((l) => l.id > lastId);
  if (!fresh.length) return lastId;
  const following = lastId === 0 || logsDiv.scrollHeight - logsDiv.scrollTop - logsDiv.clientHeight < 40;
  if (lastId === 0) logsDiv.innerHTML = '';
  logsDiv.insertAdjacentHTML('beforeend', fresh.map((l) => formatLogLine(l)).join(''));
  if (following) logsDiv.scrollTop = logsDiv.scrollHeight;
  return fresh[fresh.length - 1].id;
}

/** Shows a deployment's details and log, and keeps both current until it has finished. */
async function openDeploymentDetails(depId) {
  const turn = ++detailsTurn;
  const title = document.getElementById('dep-details-title');
  const meta = document.getElementById('dep-details-meta');
  const logsDiv = document.getElementById('dep-details-logs');
  const note = (text) => { logsDiv.innerHTML = `<span style="color:var(--text-dim)">${escapeHtml(text)}</span>`; };

  title.textContent = `Deployment #${depId} Details`;
  setHtmlIfChanged(meta, '<span style="color:var(--text-dim)">Loading deployment record</span>');
  note('Fetching logs');
  openModal('modal-dep-details');

  let lastId = 0;
  let loaded = false;
  let wasActive = false;
  const isOpen = () => turn === detailsTurn && document.getElementById('modal-dep-details').classList.contains('active');

  const refresh = async () => {
    let active = true;
    try {
      const { deployment, logs } = await api(`/api/deployments/${depId}`, { noCache: true });
      if (turn !== detailsTurn) return;
      loaded = true;
      active = isDeploymentActive(deployment);
      setHtmlIfChanged(meta, renderDeploymentMeta(deployment));
      lastId = appendDeploymentLogs(logsDiv, logs || [], lastId);
      if (!lastId) note(active ? 'Waiting for the first log line' : 'No log output recorded for this deployment.');
    } catch (err) {
      if (turn !== detailsTurn) return;
      // A missed update is tried again; only a first load that fails is shown.
      if (!loaded) {
        setHtmlIfChanged(meta, `<span style="color:var(--danger);">${escapeHtml(err.message)}</span>`);
        note('The log could not be loaded.');
        return;
      }
    }
    // Once more after it finished: its last lines may be saved just after its status.
    const again = active || wasActive;
    wasActive = active;
    if (again) setTimeout(() => { if (isOpen()) void refresh(); }, 1500);
  };
  await refresh();
}

// Window bindings
window.loadGithubView = loadGithubView;
window.fetchProjectUpdates = fetchProjectUpdates;
window.loadDeploymentsView = loadDeploymentsView;
window.renderDeploymentRow = renderDeploymentRow;
window.deployProject = deployProject;
window.cancelDeployment = cancelDeployment;
window.openDeploymentDetails = openDeploymentDetails;

export {
  loadGithubView,
  fetchProjectUpdates,
  loadDeploymentsView,
  renderDeploymentRow,
  deployProject,
  openDeploymentDetails,
  renderPipelineStages,
};
