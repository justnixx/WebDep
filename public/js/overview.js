/**
 * WebDep Overview & Real-Time Monitoring Subsystem
 * Resource usage breakdowns, CPU/RAM/Disk metrics, and live workloads table
 */

import { icon } from './icons.js';
import { appStack } from './app_stack.js';
import { cardTones } from './tones.js';
import { engineMeta } from './db_engines.js';
import { gameForType, gameIconName, gameMarkHtml } from './games.js';
import {
  state,
  setHtmlIfChanged,
  escapeHtml,
  matchesNodeFilter,
  getAppNodeLabel,
  nodeLabel,
  getNodeEffectivePublicIp,
  renderPublicIpPill,
  isGameServer,
} from './state.js';
import { api } from './api.js';
import { homeNodeId, renderHome } from './home.js';
import {
  consumePendingViewStagger,
  animateNumberValue,
  animateProgressBar,
  staggerElements,
  animateSectionShow,
} from './motion_ui.js';
import { renderPipelineStages, waterPipelines } from './deployments.js';
import {
  formatBytesShort,
  formatRate,
  setText,
  setElText,
  renderSmoothNetFrame,
} from './app_usage.js';
import {
  OV_NET_WINDOW_MS,
  OV_NET_LAG_MS,
  OV_NET_SVG_W,
  OV_NET_SVG_H,
  OV_NET_TOP,
  OV_NET_BOTTOM,
  OV_NET_Y_ZERO_IN,
  OV_NET_Y_ZERO_OUT,
  OV_NET_POLL_MS,
  createNetChartState,
  normalizeAndMergeNetState,
} from './net_chart.js';

const _ovNetState = createNetChartState();

const OV_NET_CHART_CFG = {
  svgW: OV_NET_SVG_W,
  svgH: OV_NET_SVG_H,
  topPad: OV_NET_TOP,
  yZeroIn: OV_NET_Y_ZERO_IN,
  yZeroOut: OV_NET_Y_ZERO_OUT,
  windowMs: OV_NET_WINDOW_MS,
  lagMs: OV_NET_LAG_MS,
  minRawPeak: 0,
  singleSamplePeakText: 'Peak 0 B/s',
  ids: {
    inArea: 'ov-net-in-area',
    outArea: 'ov-net-out-area',
    inGlow: 'ov-net-in-glow',
    outGlow: 'ov-net-out-glow',
    inLine: 'ov-net-in-line',
    outLine: 'ov-net-out-line',
    inDot: 'ov-net-in-dot',
    outDot: 'ov-net-out-dot',
    crosshair: 'ov-net-crosshair',
    peak: 'ov-net-peak-label',
    inVal: 'overview-net-in-val',
    outVal: 'overview-net-out-val',
  },
};

function stopOverviewNetRaf() {
  if (_ovNetState.rafId !== null && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(_ovNetState.rafId);
  }
  _ovNetState.rafId = null;
  _ovNetState.lastDrawPerf = 0;
}

function stopOverviewNetPoller() {
  if (_ovNetState.pollTimer !== null) {
    clearInterval(_ovNetState.pollTimer);
    _ovNetState.pollTimer = null;
  }
  stopOverviewNetRaf();
}

function resetOverviewNetGraph() {
  _ovNetState.samples = [];
  _ovNetState.lastLiveServerTs = 0;
  _ovNetState.hasDrawnInitial = false;
  _ovNetState.playheadTs = null;
  _ovNetState.hasOffset = false;
}

function ensureOverviewNetDom() {
  if (
    _ovNetState._domReady &&
    _ovNetState._chartEl &&
    _ovNetState._chartEl.isConnected !== false
  ) {
    return _ovNetState._chartEl;
  }
  const chartEl = document.getElementById('overview-net-chart');
  if (!chartEl) return null;
  if (chartEl.querySelector('#ov-net-in-line')) {
    _ovNetState._chartEl = chartEl;
    _ovNetState._domReady = true;
    return chartEl;
  }

  chartEl.innerHTML = `
    <svg class="app-net-svg" viewBox="0 0 ${OV_NET_SVG_W} ${OV_NET_SVG_H}" preserveAspectRatio="none" aria-label="Whole VPS global inbound and outbound network traffic">
      <defs>
        <clipPath id="overview-net-clip">
          <rect x="0" y="0" width="${OV_NET_SVG_W}" height="${OV_NET_SVG_H}"></rect>
        </clipPath>
        <linearGradient id="overviewNetGradIn" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#4cc38a" stop-opacity="0.28"/>
          <stop offset="100%" stop-color="#4cc38a" stop-opacity="0.01"/>
        </linearGradient>
        <linearGradient id="overviewNetGradOut" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#4f8ef7" stop-opacity="0.26"/>
          <stop offset="100%" stop-color="#4f8ef7" stop-opacity="0.01"/>
        </linearGradient>
      </defs>
      <line x1="0" y1="18" x2="${OV_NET_SVG_W}" y2="18" stroke="rgba(238,241,247,0.045)" stroke-dasharray="3 4"/>
      <line x1="0" y1="34" x2="${OV_NET_SVG_W}" y2="34" stroke="rgba(238,241,247,0.045)" stroke-dasharray="3 4"/>
      <line x1="0" y1="${OV_NET_BOTTOM}" x2="${OV_NET_SVG_W}" y2="${OV_NET_BOTTOM}" stroke="rgba(238,241,247,0.08)"/>
      <g clip-path="url(#overview-net-clip)">
        <path id="ov-net-in-area" d="" fill="url(#overviewNetGradIn)"/>
        <path id="ov-net-out-area" d="" fill="url(#overviewNetGradOut)"/>
        <path id="ov-net-in-glow" d="" fill="none" stroke="rgba(76, 195, 138, 0.22)" stroke-width="5" vector-effect="non-scaling-stroke" stroke-linecap="round" stroke-linejoin="round"/>
        <path id="ov-net-out-glow" d="" fill="none" stroke="rgba(79, 142, 247, 0.22)" stroke-width="5" vector-effect="non-scaling-stroke" stroke-linecap="round" stroke-linejoin="round"/>
        <path id="ov-net-in-line" d="" fill="none" stroke="#4cc38a" stroke-width="2" vector-effect="non-scaling-stroke" stroke-linecap="round" stroke-linejoin="round"/>
        <path id="ov-net-out-line" d="" fill="none" stroke="#4f8ef7" stroke-width="1.8" vector-effect="non-scaling-stroke" stroke-linecap="round" stroke-linejoin="round"/>
      </g>
    </svg>
    <div id="ov-net-in-dot" class="app-net-live-marker net-in" style="opacity:0;"></div>
    <div id="ov-net-out-dot" class="app-net-live-marker net-out" style="opacity:0;"></div>
    <div id="ov-net-crosshair" class="app-net-crosshair" style="display:none;"></div>
    <span id="ov-net-peak-label" class="app-net-scale-chip">Peak 0 B/s</span>`;

  chartEl.onmousemove = (ev) => {
    const rect = chartEl.getBoundingClientRect();
    if (!rect.width) return;
    _ovNetState.hoverRatio = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
  };
  chartEl.onmouseleave = () => {
    _ovNetState.hoverRatio = null;
    const cross = document.getElementById('ov-net-crosshair');
    if (cross) cross.style.display = 'none';
  };

  _ovNetState._chartEl = chartEl;
  _ovNetState._domReady = true;
  return chartEl;
}

function getOverviewLabelEls() {
  let els = _ovNetState._labelEls;
  if (!els || (els.inValEl && els.inValEl.isConnected === false)) {
    els = {
      inValEl: document.getElementById('overview-net-in-val'),
      outValEl: document.getElementById('overview-net-out-val'),
      ifaceEl: document.getElementById('overview-net-iface'),
      totalsEl: document.getElementById('overview-net-totals'),
    };
    _ovNetState._labelEls = els;
  }
  return els;
}

function drawOverviewNetFrame(nowPerf = 0) {
  _ovNetState.rafId = null;

  if (state.currentView !== 'overview' || (typeof document !== 'undefined' && document.hidden)) {
    stopOverviewNetRaf();
    return;
  }

  let anyActive = false;
  const singleEl = document.getElementById('overview-single-stats-grid');
  if (!singleEl || singleEl.style.display !== 'none') {
    const chartEl = ensureOverviewNetDom();
    if (chartEl && renderSmoothNetFrame(OV_NET_CHART_CFG, _ovNetState, nowPerf)) {
      _ovNetState.hasDrawnInitial = true;
      if (_ovNetState.samples.length >= 2) anyActive = true;
    }
  }

  if (anyActive) {
    startOverviewNetRaf();
  }
}

function startOverviewNetRaf() {
  if (_ovNetState.rafId !== null || state.currentView !== 'overview') return;
  if (typeof document !== 'undefined' && document.hidden) return;
  if (typeof requestAnimationFrame !== 'function') return;

  if (_ovNetState.samples.length < 2) {
    drawOverviewNetFrame(typeof performance !== 'undefined' ? performance.now() : 0);
    return;
  }
  _ovNetState.rafId = requestAnimationFrame(drawOverviewNetFrame);
}

function updateOverviewNetwork(net, opts = {}) {
  if (!net || typeof net !== 'object') return;
  const { inBps, outBps, updated } = normalizeAndMergeNetState(_ovNetState, net, opts);

  if (updated) {
    const { inValEl, outValEl, ifaceEl, totalsEl } = getOverviewLabelEls();
    if (_ovNetState.hoverRatio === null) {
      setElText(inValEl, formatRate(inBps));
      setElText(outValEl, formatRate(outBps));
    }

    const ifaces = Number(net.interfaceCount ?? net.interface_count ?? 0);
    setElText(
      ifaceEl,
      ifaces > 0 ? `${ifaces} network card${ifaces === 1 ? '' : 's'}` : 'Whole server'
    );

    const rxTotal = Number(net.totalRxBytes ?? net.total_rx_bytes ?? 0);
    const txTotal = Number(net.totalTxBytes ?? net.total_tx_bytes ?? 0);
    setElText(totalsEl, `↓ ${formatBytesShort(rxTotal)}  ↑ ${formatBytesShort(txTotal)}`);
  }

  ensureOverviewNetDom();
  if (!_ovNetState.hasDrawnInitial) {
    drawOverviewNetFrame(typeof performance !== 'undefined' ? performance.now() : 0);
  } else {
    startOverviewNetRaf();
  }
}

async function fetchOverviewNetwork() {
  if (_ovNetState.pollInFlight || !state.user || !state.csrf || state.currentView !== 'overview') return;
  if (typeof document !== 'undefined' && document.hidden) return;
  _ovNetState.pollInFlight = true;
  _ovNetState.lastFetchAt = Date.now();
  try {
    const scopeParam = String(netNodeId() ?? 'all');
    if (_ovNetState.lastScopeParam !== scopeParam) {
      _ovNetState.lastScopeParam = scopeParam;
      resetOverviewNetGraph();
    }
    const nodeParam = encodeURIComponent(scopeParam);
    const net = await api(`/api/overview/network?nodeId=${nodeParam}`, { noCache: true });
    if (net && typeof net === 'object') {
      updateOverviewNetwork(net, { fromSnapshot: false });
    }
  } catch {
    // Keep last rendered global VPS network graph silently on transient network glitches
  } finally {
    _ovNetState.pollInFlight = false;
  }
}

function ensureOverviewNetPoller() {
  if (!state.user || !state.csrf || state.currentView !== 'overview') {
    stopOverviewNetPoller();
    return;
  }
  startOverviewNetRaf();
  if (_ovNetState.lastLiveServerTs === 0 && !_ovNetState.pollInFlight) {
    void fetchOverviewNetwork();
  }
  if (_ovNetState.pollTimer !== null) return;
  _ovNetState.pollTimer = setInterval(() => {
    if (!state.user || !state.csrf || state.currentView !== 'overview') {
      stopOverviewNetPoller();
      return;
    }
    if (typeof document !== 'undefined' && document.hidden) {
      stopOverviewNetRaf();
      return;
    }
    startOverviewNetRaf();
    if (Date.now() - _ovNetState.lastFetchAt >= OV_NET_POLL_MS - 120) {
      void fetchOverviewNetwork();
    }
  }, OV_NET_POLL_MS);
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      stopOverviewNetRaf();
    } else if (state.currentView === 'overview') {
      startOverviewNetRaf();
    }
  });
}

// The engine of a database row. The server sends it with the row (row ids look like "database-5").
function rowEngine(r) {
  const dbId = Number(r.databaseId ?? r.database_id);
  const db = (state.databases || []).find((d) => Number(d.id) === dbId);
  return engineMeta(db || r.projectType || r.project_type);
}

function getWorkloadIconInfo(r) {
  if (r.kind === 'database') {
    const meta = rowEngine(r);
    return { name: meta.icon, color: 'var(--text-main)', typeName: meta.label };
  }
  if (r.kind === 'panel') {
    return { name: 'zap', color: 'var(--text-main)', typeName: 'The panel itself' };
  }

  const pId = r.projectId ?? r.project_id;
  const p = (state.projects || []).find((x) => String(x.id) === String(pId))
    || (state.overview?.projects || []).map((x) => x.project).find((x) => x && String(x.id) === String(pId))
    || {};

  const app = {
    project_kind: r.kind === 'service' ? 'service' : p.project_kind,
    project_type: r.projectType || r.project_type || p.project_type || '',
    start_cmd: r.startCmd || r.start_cmd || p.start_cmd || '',
    build_cmd: p.build_cmd,
    install_cmd: p.install_cmd,
  };
  const type = app.project_type.toLowerCase();
  if (app.project_kind === 'service' && (type === 'game' || type.startsWith('game:'))) {
    const game = gameForType(type);
    return { name: gameIconName(game), color: 'var(--text-main)', typeName: game ? game.name : 'Game Server', isGame: true, game };
  }
  const stack = appStack(app);
  return { name: stack.icon, color: 'var(--text-main)', typeName: stack.name };
}

// ============================================================================
// View 1: Overview & Live Resource Consumption
// ============================================================================
const _ovDomCache = {
  els: null,
};

function getOverviewDomEls() {
  const cached = _ovDomCache.els;
  if (cached && cached.badgeWeb && cached.badgeWeb.isConnected !== false) {
    return cached;
  }
  const els = {
    badgeWeb: document.getElementById('badge-projects-count'),
    badgeSvc: document.getElementById('badge-services-count'),
    badgeGames: document.getElementById('badge-games-count'),
    badgeDb: document.getElementById('badge-databases-count'),
    cpuBar: document.getElementById('stat-cpu-bar'),
    cpuMeta: document.getElementById('stat-cpu-meta'),
    memBar: document.getElementById('stat-mem-bar'),
    memMeta: document.getElementById('stat-mem-meta'),
    diskBar: document.getElementById('stat-disk-bar'),
    resPanelUsage: document.getElementById('res-panel-usage'),
    resWorkloadsUsage: document.getElementById('res-workloads-usage'),
    resSystemUsage: document.getElementById('res-system-usage'),
    resFreeMem: document.getElementById('res-free-memory'),
    resCountBadge: document.getElementById('res-workloads-count-badge'),
    actBox: document.getElementById('overview-active-deployment-box'),
    actName: document.getElementById('active-dep-project-name'),
    actKind: document.getElementById('active-dep-kind'),
  };
  _ovDomCache.els = els;
  return els;
}

function getEffectiveOverviewNodeId() {
  const inspectId = Number(state.overviewInspectNodeId);
  return Number.isInteger(inspectId) && inspectId > 0 ? inspectId : null;
}

/** The server whose network the chart draws: the home page always shows exactly one. */
function netNodeId() {
  return getEffectiveOverviewNodeId() || homeNodeId();
}

function getEffectiveOverviewNodeParam() {
  const inspectId = getEffectiveOverviewNodeId();
  return inspectId ? String(inspectId) : 'all';
}

function renderIpPillHtml(node) {
  const pubIp = getNodeEffectivePublicIp(node);
  return pubIp ? renderPublicIpPill(pubIp, { label: 'IP' }) : '';
}

function renderHostedPillsInnerHtml(node) {
  const websites = Number(node?.websiteCount ?? node?.projectCount ?? 0);
  const services = Number(node?.serviceCount ?? 0);
  const dbs = Number(node?.databaseCount ?? 0);
  return `
    <span class="overview-hosted-pill ${websites > 0 ? 'has-items' : ''}"><span class="overview-hosted-pill-dot web"></span>${websites} Website${websites === 1 ? '' : 's'}</span>
    <span class="overview-hosted-pill ${services > 0 ? 'has-items' : ''}"><span class="overview-hosted-pill-dot svc"></span>${services} Service${services === 1 ? '' : 's'}</span>
    <span class="overview-hosted-pill ${dbs > 0 ? 'has-items' : ''}"><span class="overview-hosted-pill-dot db"></span>${dbs} Database${dbs === 1 ? '' : 's'}</span>
  `;
}

function renderInspectNodeTopbar(nodes) {
  const topbar = document.getElementById('overview-inspect-topbar');
  const inspectId = getEffectiveOverviewNodeId();

  if (!inspectId) {
    if (topbar) {
      topbar.style.display = 'none';
      setHtmlIfChanged(topbar, '');
    }
    return;
  }

  if (!topbar) return;

  const list = Array.isArray(nodes) ? nodes : [];
  const n = list.find((item) => Number(item.id) === inspectId);
  const isUp = n ? (n.isLocal || n.status === 'online') : true;
  const isDraining = n && n.status === 'draining';
  const statusDot = isUp ? 'online' : isDraining ? 'maintenance' : 'offline';
  const isCore = n ? Boolean(n.isLocal) : false;
  const roleBadge = n
    ? `<span class="overview-role-pill ${isCore ? 'is-core' : 'is-worker'}">${isCore ? 'Core' : 'Worker'}</span>`
    : '';
  const nameLabel = n ? nodeLabel(n) : `VPS ${inspectId}`;
  const ipPillHtml = n ? renderIpPillHtml(n) : '';
  const hostedHtml = n ? renderHostedPillsInnerHtml(n) : '';

  const html = `
    <div class="overview-inspect-topbar-left">
      <button type="button" class="overview-back-btn" onclick="window.navigateTo('overview')">&larr; All servers</button>
      <span class="status-dot ${statusDot}"></span>
      <span class="overview-node-name">${escapeHtml(nameLabel)}</span>
      ${roleBadge}
      ${ipPillHtml}
    </div>
    <div class="overview-hosted-pills">
      ${hostedHtml}
    </div>
  `;
  topbar.style.display = 'flex';
  setHtmlIfChanged(topbar, html);
}

function renderResourceBreakdown(resources) {
  const box = document.getElementById('home-usage-list');
  if (!box) return;
  const list = resources || state.overview?.resources || [];
  const filter = state.resourceFilter || 'all';
  const inspectId = getEffectiveOverviewNodeId();
  const nodeScoped = inspectId
    ? list.filter((r) => Number(r?.nodeId ?? r?.node_id ?? 0) === inspectId)
    : list.filter((r) => matchesNodeFilter(r));
  const filtered = filter === 'all' ? nodeScoped.filter((r) => r.kind !== 'panel') : nodeScoped.filter((r) => (filter === 'game' || filter === 'service'
    ? r.kind === 'service' && Boolean(getWorkloadIconInfo(r).isGame) === (filter === 'game')
    : r.kind === filter));

  if (!filtered.length) {
    let emptyMsg = 'No active workloads found.';
    let emptyAction = '';
    if (filter === 'website') {
      emptyMsg = 'No hosted websites created yet.';
      emptyAction = window.canCreate('website') ? '<button class="btn btn-primary btn-sm" style="margin-top: 10px;" onclick="openAddWebsiteModal()">+ Add Website</button>' : '';
    } else if (filter === 'service') {
      emptyMsg = 'No backend services created yet.';
      emptyAction = window.canCreate('service') ? '<button class="btn btn-primary btn-sm" style="margin-top: 10px;" onclick="openAddServiceModal()">+ Add Service</button>' : '';
    } else if (filter === 'game') {
      emptyMsg = 'No game servers created yet.';
      emptyAction = window.canCreate('service') ? '<button class="btn btn-primary btn-sm" style="margin-top: 10px;" onclick="openAddGameModal()">+ Add Game Server</button>' : '';
    } else if (filter === 'database') {
      emptyMsg = 'No managed databases created yet.';
      emptyAction = hasAnyPower(['databases', 'databases_manage']) ? '<button class="btn btn-primary btn-sm" style="margin-top: 10px;" onclick="navigateTo(\'databases\')">Go to Databases &rarr;</button>' : '';
    } else if (filter === 'all') {
      emptyMsg = 'No workloads created yet. Deploy websites, backend services or databases to monitor their live resource usage.';
      const btns = [
        window.canCreate('website') ? '<button class="btn btn-primary btn-sm" onclick="openAddWebsiteModal()">+ Add Website</button>' : '',
        window.canCreate('service') ? '<button class="btn btn-secondary btn-sm" onclick="openAddServiceModal()">+ Add Service</button>' : '',
        hasAnyPower(['databases', 'databases_manage']) ? '<button class="btn btn-secondary btn-sm" onclick="navigateTo(\'databases\')">Go to Databases &rarr;</button>' : '',
      ].filter(Boolean).join('');
      emptyAction = btns ? `<div style="margin-top: 12px; display: flex; gap: 8px; justify-content: center;">${btns}</div>` : '';
    }
    setHtmlIfChanged(box, `<div class="empty-state"><p>${emptyMsg}</p>${emptyAction}</div>`);
    return;
  }

  const projById = new Map();
  for (const item of (state.overview?.projects || [])) {
    if (item && item.project) projById.set(item.project.id, item.project);
  }
  for (const x of (state.projects || [])) {
    if (x) projById.set(x.id, x);
  }

  const tones = cardTones(state.projects);
  const dbTones = cardTones(state.databases, 'database');
  const meter = (label, value, pct, warm, hot) => `<div class="usage-meter"><small>${label}</small><b>${escapeHtml(value)}</b><i class="${pct > hot ? 'is-hot' : pct > warm ? 'is-warm' : ''}" style="--p:${Math.min(100, Math.max(0, pct)).toFixed(1)}%"></i></div>`;
  setHtmlIfChanged(box, filtered.map((r) => {
    const live = r.status === 'running';
    const pausing = r.status === 'maintenance';
    const restarting = r.status === 'restarting';
    const info = getWorkloadIconInfo(r);
    const pId = r.projectId ?? r.project_id;
    const p = (pId != null && projById.get(pId)) || {};
    const dbId = r.databaseId ?? r.database_id;
    const pid = r.pid || p.app_pid || p.status?.pid;
    const status = restarting ? 'Restarting' : live ? 'Running' : pausing ? 'Maintenance' : 'Stopped';
    const about = [
      r.kind === 'panel' ? 'The panel itself' : '',
      r.domain ? `<a href="https://${escapeHtml(r.domain)}" target="_blank" rel="noopener" onclick="event.stopPropagation()">${escapeHtml(r.domain)}</a>` : '',
      /^[0-9a-f]{7,}$/.test(r.commitSha || '') ? shortSha(r.commitSha) : '',
      escapeHtml(getAppNodeLabel(r.nodeId ?? r.node_id)),
    ].filter(Boolean).join(' · ');
    const open = pId
      ? `openWebsiteWorkspace(${pId})`
      : r.kind === 'database'
        ? (dbId ? `openDatabaseWorkspace(${dbId}, 'deployments')` : "navigateTo('databases')")
        : "navigateTo('admin')";
    return `
      <div class="usage-row" id="res-row-${escapeHtml(String(r.id))}" style="--tone:${(r.kind === 'database' ? dbTones[dbId] : tones[pId]) || 'var(--accent)'}" onclick="${open}">
        <span class="usage-mark" role="img" aria-label="${escapeHtml(info.typeName)}" title="${escapeHtml(info.typeName)}">${info.isGame ? gameMarkHtml(info.game, 30) : icon(info.name, { size: 30 })}</span>
        <div class="usage-name">
          <button type="button" onclick="event.stopPropagation();${open}"><span class="status-dot ${restarting ? 'restarting' : live ? 'online' : pausing ? 'maintenance' : 'offline'}" role="img" aria-label="${status}" title="${status}"></span>${escapeHtml(r.name)}</button>
          <p>${about}</p>
        </div>
        <p class="usage-port">${r.port ? `<span>Port ${r.port}</span>` : ''}${pid ? `<span>PID ${pid}</span>` : ''}</p>
        ${meter('CPU', live ? `${(r.cpuPct || 0).toFixed(1)}%` : '–', live ? r.cpuPct || 0 : 0, 15, 40)}
        ${meter('Memory', live ? r.memoryFormatted || '0 MB' : '–', live ? r.memoryPct || 0 : 0, 15, 30)}
        ${meter('Disk', r.diskFormatted || '0 MB', r.diskPct || 0, 5, 20)}
      </div>`;
  }).join(''));
}

function filterResourceBreakdown(filter) {
  state.resourceFilter = filter;
  document.querySelectorAll('#resource-filter-pills .pill').forEach((btn) => {
    btn.classList.toggle('active', btn.getAttribute('data-res-filter') === filter);
  });
  renderResourceBreakdown();
  staggerElements(document.querySelectorAll('#home-usage-list .usage-row'), { y: 8 });
}

/**
 * The server sorts by memory. Apps that use about the same would swap places every few seconds, so
 * the order on screen only changes when one clearly uses more than the one above it.
 */
let shownOrder = [];
function steadyOrder(list) {
  const rank = new Map(shownOrder.map((id, i) => [id, i]));
  const group = (r) => (r.status === 'running' ? 0 : 1);
  const mem = (r) => Number(r.memoryBytes || 0);
  const out = [...list].sort((a, b) => group(a) - group(b) || (rank.get(a.id) ?? 1e6) - (rank.get(b.id) ?? 1e6) || mem(b) - mem(a));
  for (let pass = 0; pass < out.length; pass += 1) {
    let moved = false;
    for (let i = 1; i < out.length; i += 1) {
      if (group(out[i]) === group(out[i - 1]) && mem(out[i]) > mem(out[i - 1]) * 1.25 + 5e6) {
        [out[i - 1], out[i]] = [out[i], out[i - 1]];
        moved = true;
      }
    }
    if (!moved) break;
  }
  shownOrder = out.map((r) => r.id);
  return out;
}

async function loadOverview() {
  try {
    const scopeParam = getEffectiveOverviewNodeParam();
    const nodeParam = encodeURIComponent(scopeParam);
    const data = await api(`/api/overview?nodeId=${nodeParam}`);
    if (Array.isArray(data.resources)) data.resources = steadyOrder(data.resources);
    state.overview = data;
    if (Array.isArray(data.projects)) {
      state.projects = data.projects.map((x) => x.project);
      if (state.projects.length > 0 && !state.selectedProjectId) {
        state.selectedProjectId = state.projects[0].id;
      }
    }

    const els = getOverviewDomEls();

    // Server Stats & Sidebar Counts
    const m = data.monitor || {};
    let webCount = 0;
    let svcCount = 0;
    let gameCount = 0;
    const dataProjects = Array.isArray(data.projects) ? data.projects : [];
    for (let i = 0; i < dataProjects.length; i++) {
      const p = dataProjects[i]?.project;
      if (!p) continue;
      // Game servers are stored as `game:<id>` (see isGameServer), counted apart from services.
      if (isGameServer(p)) gameCount++;
      else if (p.project_kind === 'service') svcCount++;
      else webCount++;
    }

    // Keep the menu's counts updated immediately without extra network calls
    setElText(els.badgeWeb, String(webCount));
    setElText(els.badgeSvc, String(svcCount));
    setElText(els.badgeGames, String(gameCount));
    if (els.badgeDb) {
      let dbCountFromResources = 0;
      if (Array.isArray(data.resources)) {
        for (let i = 0; i < data.resources.length; i++) {
          if (data.resources[i]?.kind === 'database') dbCountFromResources++;
        }
      }
      const dbCountFromState = Array.isArray(state.databases) ? state.databases.length : 0;
      setElText(els.badgeDb, String(Math.max(dbCountFromResources, dbCountFromState)));
    }

    // The answer carries one server's network: this one's only when it is the one on screen.
    const shownNode = netNodeId();
    const answered = getEffectiveOverviewNodeId() || (data.nodes || []).find((n) => n.isLocal)?.id;
    if (_ovNetState.lastScopeParam !== String(shownNode ?? 'all')) {
      resetOverviewNetGraph();
      _ovNetState.lastScopeParam = String(shownNode ?? 'all');
    }
    if (data.network && (shownNode === null || Number(answered) === shownNode)) {
      updateOverviewNetwork(data.network, { fromSnapshot: true });
    }
    ensureOverviewNetPoller();

    // Another server than the panel's own was picked: its numbers come from the server list.
    const other = shownNode !== null && Number(answered) !== shownNode && (data.nodes || []).find((n) => Number(n.id) === shownNode);
    if (other) {
      m.cpu = { pct: other.cpuPct || 0, cores: other.cpuCores || 1 };
      m.memory = { pct: other.memPct || 0, used: other.memUsed || 0, total: other.memTotal || 0 };
      m.disk = { pct: other.diskPct || 0, free: other.diskFree || 0, total: other.diskTotal || 0 };
    }
    const cpuPct = m.cpu?.pct || 0;
    const cpuCores = m.cpu?.cores || 1;
    animateNumberValue('stat-cpu-pct', cpuPct, (v) => `${Math.round(v)}%`);
    const cpuBar = els.cpuBar;
    if (cpuBar) {
      const nextCls = `progress-fill ${cpuPct > 80 ? 'rose' : cpuPct > 50 ? 'amber' : 'green'}`;
      if (cpuBar.className !== nextCls) cpuBar.className = nextCls;
      animateProgressBar(cpuBar, cpuPct);
    }
    setElText(els.cpuMeta, `${cpuCores} core${cpuCores === 1 ? '' : 's'}`);

    const memPct = m.memory?.pct || 0;
    const usedMb = ((m.memory?.used || 0) / 1048576).toFixed(0);
    const totalMb = ((m.memory?.total || 0) / 1048576).toFixed(0);
    animateNumberValue('stat-mem-pct', memPct, (v) => `${Math.round(v)}%`);
    const memBar = els.memBar;
    if (memBar) {
      const nextCls = `progress-fill ${memPct > 85 ? 'rose' : memPct > 65 ? 'amber' : 'green'}`;
      if (memBar.className !== nextCls) memBar.className = nextCls;
      animateProgressBar(memBar, memPct);
    }
    setElText(els.memMeta, `${usedMb} of ${totalMb} MB`);

    if (m.disk) {
      const diskPct = Math.min(100, Math.max(0, Number(m.disk.pct) || 0));
      const freeGb = Number((m.disk.free / 1073741824).toFixed(1));
      const totalGb = (m.disk.total / 1073741824).toFixed(1);
      animateNumberValue('stat-disk-free', freeGb, (v) => `${v.toFixed(1)} GB`);
      const diskBar = els.diskBar;
      if (diskBar) {
        const nextCls = `progress-fill ${diskPct > 85 ? 'rose' : diskPct > 70 ? 'amber' : 'green'}`;
        if (diskBar.className !== nextCls) diskBar.className = nextCls;
        animateProgressBar(diskBar, diskPct);
      }
      setText('stat-disk-meta', `of ${totalGb} GB, ${diskPct}% used`);
    }

    // Active resource summary bar
    const sum = data.summary || {};
    setElText(els.resPanelUsage, `${sum.panelMemoryFormatted || '--'} · ${(sum.panelCpu || 0).toFixed(1)}% CPU`);
    setElText(els.resWorkloadsUsage, `${sum.totalManagedMemoryFormatted || '--'} · ${(sum.totalManagedCpu || 0).toFixed(1)}% CPU`);
    setElText(els.resSystemUsage, `${sum.systemOverheadMemoryFormatted || '--'} · ${(sum.systemOverheadCpu || 0).toFixed(1)}% CPU`);
    if (els.resFreeMem) {
      const totalMbInt = Math.round((m.memory?.total || 0) / 1048576);
      const usedMbInt = Math.round((m.memory?.used || 0) / 1048576);
      const availMb = Math.max(0, totalMbInt - usedMbInt);
      setElText(els.resFreeMem, `${availMb} MB available`);
    }
    setElText(els.resCountBadge, `${sum.runningWorkloadsCount || 0} of ${sum.totalWorkloadsCount || 0} running`);

    // Render per-VPS separate capacity comparison cards or single-VPS inspect view
    renderInspectNodeTopbar(data.nodes);
    renderHome();
    // The view itself fades in on navigation (animateViewEnter). Only rows that appear for the
    // first time (table still showing its placeholder) get their own entrance; re-animating rows
    // that are already on screen made the Overview look like it loaded twice.
    const hadRows = Boolean(document.querySelector('#home-usage-list .usage-row'));
    renderResourceBreakdown(data.resources);
    if (consumePendingViewStagger('overview') && !hadRows) {
      staggerElements(document.querySelectorAll('#home-usage-list .usage-row'), { y: 8 });
    }

    // Keep service pipelines synchronized with live telemetry & deployments
    if (state.currentView === 'services' || state.currentView === 'games') {
      (state.projects || []).filter((p) => p.project_kind === 'service').forEach((p) => {
        if (typeof syncServiceCardPipeline === 'function') syncServiceCardPipeline(p);
      });
    }

    // Active deployment box (check inline style instead of getComputedStyle to avoid forced reflow)
    const active = dataProjects.find((x) => x.active);
    const actBox = els.actBox;
    const wasActBoxHidden = actBox && (actBox.style.display === 'none' || actBox.style.display === '');
    const pOverview = waterPipelines['overview-pipeline-track'];
    if (active && active.active) {
      if (actBox) {
        if (actBox.style.display !== 'block') actBox.style.display = 'block';
        if (wasActBoxHidden) animateSectionShow(actBox);
      }
      setElText(els.actName, active.project.name);
      const kindRaw = active.active.kind || 'deploy';
      setElText(els.actKind, kindRaw.charAt(0).toUpperCase() + kindRaw.slice(1).toLowerCase());
      renderPipelineStages('overview-pipeline-track', active.active.stage, active.active.status, active.active.id, undefined, `project:${active.project.id}`);
    } else if (pOverview && pOverview.isLooping && pOverview.currentProgress < 6.95) {
      if (actBox) {
        if (actBox.style.display !== 'block') actBox.style.display = 'block';
        if (wasActBoxHidden) animateSectionShow(actBox);
      }
      setElText(els.actKind, 'Deployed');
      renderPipelineStages('overview-pipeline-track', 'health_checking', 'success', pOverview.lastDeploymentId, undefined, pOverview.owner);
    } else if (actBox && actBox.style.display !== 'none') {
      actBox.style.display = 'none';
    }

  } catch (err) {
    console.error('Overview load error:', err);
  }
}



window.loadOverview = loadOverview;
window.filterResourceBreakdown = filterResourceBreakdown;
window.stopOverviewNetPoller = stopOverviewNetPoller;
window.resetOverviewNetGraph = resetOverviewNetGraph;

export {
  loadOverview,
  renderResourceBreakdown,
  filterResourceBreakdown,
  updateOverviewNetwork,
  stopOverviewNetPoller,
  resetOverviewNetGraph,
};
