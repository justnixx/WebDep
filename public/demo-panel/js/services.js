/**
 * WebDep Backend Services & Standalone Daemons Subsystem
 * Discord bots, Lavalink audio servers, background python workers, and pipeline status sync.
 */

import { icon } from './icons.js';
import { appStack } from './app_stack.js';
import { accessFact, appCard, cardButton, emptyCard, fact, usageNumbers } from './app_cards.js';
import { cardTones } from './tones.js';
import { state, escapeHtml, formatRelativeTime, setHtmlIfChanged, matchesNodeFilter, getAppNodeLabel, isGameServer, isRestarting } from './state.js';
import { gameForType, gameMarkHtml } from './games.js';
import { loadProjects } from './websites.js';
import { openWebsiteWorkspace } from './workspace.js';
import { consumePendingViewStagger, staggerElements } from './motion_ui.js';

// Re-export the submodule through this module
export * from './services_modal.js';

export async function loadServicesView() {
  if (typeof loadProjects === 'function') {
    await loadProjects();
  }
  renderServicesList();
}

export async function loadGamesView() {
  if (typeof loadProjects === 'function') {
    await loadProjects();
  }
  renderGamesList();
}

export function renderSingleServicePipeline(serviceId, currentStage, currentStatus, detailText = '') {
  const el = document.getElementById(`service-pipeline-${serviceId}`);
  if (!el) return;

  const stages = [
    { key: 'prepare', label: 'Fetch' },
    { key: 'build', label: 'Build' },
    { key: 'deploy', label: 'Deploy' },
    { key: 'health', label: 'Online' },
  ];

  const stageOrder = ['prepare', 'build', 'deploy', 'health'];
  const curIdx = stageOrder.indexOf(currentStage);

  const dotsHtml = stages.map((st, idx) => {
    let cls = 'dot-idle';
    let iconStr = idx + 1;

    if (idx < curIdx) {
      cls = 'dot-done';
      iconStr = icon('check', { size: 12 });
    } else if (idx === curIdx) {
      if (currentStatus === 'building' || currentStatus === 'running' || currentStatus === 'in_progress') {
        cls = 'dot-active';
        iconStr = icon('refresh', { size: 12, cls: 'icon-spin' });
      } else if (currentStatus === 'success') {
        cls = 'dot-done';
        iconStr = icon('check', { size: 12 });
      } else if (currentStatus === 'error' || currentStatus === 'failed') {
        cls = 'dot-error';
        iconStr = icon('x', { size: 12 });
      }
    }

    return `
      <div class="pipeline-step ${cls}">
        <div class="pipeline-dot">${iconStr}</div>
        <span class="pipeline-label">${st.label}</span>
      </div>
    `;
  }).join('<div class="pipeline-pipe"></div>');

  el.innerHTML = `
    <div class="service-pipeline-container">
      <div class="pipeline-stepper-row">${dotsHtml}</div>
      ${detailText ? `<div class="pipeline-detail-text">${escapeHtml(detailText)}</div>` : ''}
    </div>
  `;
}

export function syncServiceCardPipeline(p) {
  const dep = p.deployStatus;
  const isDeploying = dep && (dep.status === 'in_progress' || dep.status === 'building' || dep.status === 'pending');
  const pipeEl = document.getElementById(`service-pipeline-${p.id}`);
  const fluidEl = document.getElementById(`service-fluid-${p.id}`);

  if (isDeploying) {
    if (pipeEl) pipeEl.style.display = 'block';
    renderSingleServicePipeline(p.id, dep.stage || 'prepare', dep.status, dep.message || 'Building service');
    if (fluidEl) {
      fluidEl.style.display = 'block';
      if (window.renderOrganicFluidPipeline) {
        window.renderOrganicFluidPipeline(`service-fluid-canvas-${p.id}`, dep.stage || 'build', 45, dep.status);
      }
    }
  } else {
    if (pipeEl) pipeEl.style.display = 'none';
    if (fluidEl) fluidEl.style.display = 'none';
  }
}

/** The two card lists built from services: Services (daemons, bots, workers) and Games. */
const SERVICE_LISTS = {
  services: {
    match: (p) => p.project_kind === 'service' && !isGameServer(p),
    filterKey: 'serviceStatusFilter',
    emptyTitle: 'No services yet',
    emptySearch: 'No services match your search or filter.',
    emptyHint: 'Add a bot, a worker or an API that runs all day.',
    addCall: 'openAddServiceModal()',
    addLabel: 'New service',
  },
  games: {
    match: isGameServer,
    filterKey: 'gameStatusFilter',
    emptyTitle: 'No game servers yet',
    emptySearch: 'No game servers match your search or filter.',
    emptyHint: 'Pick a game from the catalog: Minecraft, Palworld, Valheim, Counter-Strike 2 and more.',
    addCall: 'openAddGameModal()',
    addLabel: 'New game server',
  },
};

export function renderServicesList() {
  renderServiceCards('services');
}

export function renderGamesList() {
  renderServiceCards('games');
}

function renderServiceCards(list) {
  const cfg = SERVICE_LISTS[list];
  const container = document.getElementById(`${list}-cards-container`);
  if (!container) return;

  const allProjects = state.projects || [];
  const services = allProjects.filter((p) => cfg.match(p));

  if (!state[cfg.filterKey]) state[cfg.filterKey] = 'all';

  const countAll = services.length;
  const countRunning = services.filter((p) => p.app_status === 'running' || p.status?.running).length;
  const countStopped = countAll - countRunning;

  const elAll = document.getElementById(`${list}-filter-count-all`);
  const elRunning = document.getElementById(`${list}-filter-count-running`);
  const elStopped = document.getElementById(`${list}-filter-count-stopped`);
  if (elAll) elAll.textContent = countAll;
  if (elRunning) elRunning.textContent = countRunning;
  if (elStopped) elStopped.textContent = countStopped;

  document.querySelectorAll(`#${list}-status-filters .pill`).forEach((btn) => {
    btn.classList.toggle('active', btn.getAttribute('data-filter') === state[cfg.filterKey]);
  });

  const q = (document.getElementById(`${list}-search-input`)?.value || '').toLowerCase().trim();
  const filter = state[cfg.filterKey] || 'all';

  const filtered = services.filter((s) => {
    if (!matchesNodeFilter(s)) return false;
    const isOnline = s.app_status === 'running' || s.status?.running || isRestarting(s);
    if (filter === 'running' && !isOnline) return false;
    if (filter === 'stopped' && isOnline) return false;
    if (!q) return true;
    return (s.name || '').toLowerCase().includes(q) ||
      (s.slug || '').toLowerCase().includes(q) ||
      (s.start_cmd || '').toLowerCase().includes(q) ||
      (s.project_type || '').toLowerCase().includes(q);
  });

  if (!filtered.length) {
    const searching = Boolean(services.length);
    setHtmlIfChanged(container, emptyCard(
      searching ? 'Nothing found' : cfg.emptyTitle,
      searching ? cfg.emptySearch : cfg.emptyHint,
      !searching && window.canCreate('service') ? `<button class="btn btn-primary" onclick="${cfg.addCall}">${cfg.addLabel}</button>` : '',
    ));
    return;
  }

  const resByProjId = new Map();
  for (const r of (state.overview?.resources || [])) {
    const pid = r.projectId ?? r.project_id;
    if (pid != null) resByProjId.set(pid, r);
  }

  // Cards already on screen (return visit, background refresh) must not be faded in again:
  // the view itself fades in on navigation, and re-animating them looked like a second load.
  const hadCards = Boolean(container.querySelector('.project-card'));
  const tones = cardTones(state.projects);
  setHtmlIfChanged(container, filtered.map((p) => {
    const resItem = resByProjId.get(p.id);
    const restarting = isRestarting(p);
    const isOnline = !restarting && (p.app_status === 'running' || p.status?.running);
    const isBuilding = p.deployStatus?.status === 'in_progress' || p.deployStatus?.status === 'building';
    const isGame = isGameServer(p);
    const game = isGame ? gameForType(p.project_type) : null;
    const stack = isGame ? { name: game ? game.name : 'Game server' } : appStack(p);
    const manual = !p.repo_url || p.repo_url === 'local' || (p.project_type || '').toLowerCase().includes('lavalink');
    const sha = p.deployed_sha || p.deployedSha;
    const disk = p.diskFormatted || p.disk_formatted || resItem?.diskFormatted || resItem?.disk_formatted;
    const domains = (p.domains || []).filter(Boolean);
    const scope = { projectId: p.id };
    return appCard({
      domId: `service-card-${p.id}`,
      kind: isGame ? 'game' : 'service',
      tone: tones[p.id],
      open: `openWebsiteWorkspace(${p.id}, 'deployments')`,
      mark: isGame ? gameMarkHtml(game, 34) : icon(stack.icon, { size: 28 }),
      name: p.name,
      sub: stack.name,
      node: getAppNodeLabel(p.node_id),
      lead: domains.length
        ? `${icon('globe', { size: 15 })}<a href="https://${escapeHtml(domains[0])}" target="_blank" rel="noopener" onclick="event.stopPropagation()">${escapeHtml(domains[0])}</a>${domains.length > 1 ? `<small>and ${domains.length - 1} more</small>` : ''}`
        : `${icon('server', { size: 15 })}<span>Port ${p.port || '–'}</span>`,
      dot: restarting ? 'restarting' : isBuilding ? 'building' : isOnline ? 'online' : 'offline',
      status: restarting ? 'Restarting' : isBuilding ? 'Building' : isOnline ? 'Online' : 'Stopped',
      facts: [
        manual
          ? fact('folder', sha ? `Uploaded files · ${shortSha(sha)}` : 'Uploaded files', 'Files are uploaded in the Files tab')
          : fact('git-branch', `${p.branch || 'main'}${sha ? ` · ${shortSha(sha)}` : ''}`, 'Branch and live commit'),
        domains.length && p.port ? fact('', `Port ${p.port}`) : '',
        accessFact(p.access_mode, p.allowed_ips),
      ],
      foot: isOnline ? (p.app_started_at ? `Started ${formatRelativeTime(p.app_started_at)}` : 'Running') : restarting ? 'Restarting' : 'Not running',
      numbers: usageNumbers(resItem, isOnline, disk),
      actions: [
        hasPower('logs', scope) && cardButton('terminal', isGame ? 'Console' : 'Logs', `openWebsiteWorkspace(${p.id}, 'logs')`),
        hasAnyPower(['files', 'files_write'], scope) && cardButton('folder', 'Files', `openWebsiteWorkspace(${p.id}, 'files')`),
        hasAnyPower(['access_manage'], scope) && cardButton('user', 'Access', `openWebsiteWorkspace(${p.id}, 'access')`),
        hasPower('services_manage', scope) && cardButton('settings', 'Settings', `openWebsiteWorkspace(${p.id}, 'app-settings')`),
        hasPower('process', scope) && (restarting
          ? cardButton('busy', 'Restarting', '', { off: true })
          : isOnline
          ? cardButton('stop', 'Stop', `stopProject(${p.id})`, { tone: 'stop' })
          : cardButton('start', 'Start', `startProject(${p.id})`, { tone: 'start' })),
      ].filter(Boolean).join(''),
    });
  }).join(''));

  filtered.forEach(syncServiceCardPipeline);
  if (consumePendingViewStagger(list) && !hadCards) {
    staggerElements(container.querySelectorAll('.project-card'), { y: 12 });
  }
}

// Bind search and status filters of both lists
for (const list of Object.keys(SERVICE_LISTS)) {
  document.getElementById(`${list}-search-input`)?.addEventListener('input', () => renderServiceCards(list));
  document.querySelectorAll(`#${list}-status-filters .pill`).forEach((btn) => {
    btn.addEventListener('click', () => {
      state[SERVICE_LISTS[list].filterKey] = btn.getAttribute('data-filter') || 'all';
      renderServiceCards(list);
    });
  });
}

window.loadServicesView = loadServicesView;
window.loadGamesView = loadGamesView;
window.renderServicesList = renderServicesList;
window.renderGamesList = renderGamesList;
window.renderSingleServicePipeline = renderSingleServicePipeline;
window.syncServiceCardPipeline = syncServiceCardPipeline;
