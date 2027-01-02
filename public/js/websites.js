/**
 * WebDep Websites / Projects Management Subsystem
 * Hosted websites list, configuration detector, port allocator, and website modal workflows
 */

import { cleanDomainList, fetchSuggestedPort, refreshSuggestedPort, resetPortField, resetBranchField, lookUpBranches, noteChangedPort, noteDomainProblem } from './create_form.js';
import { icon } from './icons.js';
import { appStack } from './app_stack.js';
import { accessFact, appCard, cardButton, emptyCard, fact, usageNumbers } from './app_cards.js';
import { cardTones } from './tones.js';
import { showStepOf } from './steps.js';
import {
  state,
  getSelectedProject,
  setHtmlIfChanged,
  matchesNodeFilter,
  escapeHtml,
  formatRelativeTime,
  openModal,
  closeModal,
  showPromptDialog,
  isProjectOnline,
  isRestarting,
  isProjectMaintenance,
  syncOverviewResourceStatus,
  WEBSITE_WORKSPACE_TABS,
  PRESETS,
  nodeLabel,
  getAppNodeLabel,
  isGameServer,
} from './state.js';
import { api, toast, isPanelReachable } from './api.js';
import { toggleDatabaseAccessIpFields } from './databases_modal.js';
import { readLimitFields, resetLimitFields, setLimitFieldsVisible } from './limits_fields.js';
import { renderWebsiteWorkspaceHeader, navigateTo, openWebsiteWorkspace } from './workspace.js';
import { consumePendingViewStagger, staggerElements } from './motion_ui.js';
import { initCredentialSelect, credentialForCreate, saveCredentialChoice, selectCredentialForRepo } from './git_connections.js';
import { startProject, stopProject } from './workspace_actions.js';

// ============================================================================
// Projects Management
// ============================================================================
async function loadProjects(force = false) {
  try {
    const incoming = await api('/api/projects', force ? { noCache: true } : {});
    const pendingSet = state.pendingLifecycleProjects;
    if (!force && pendingSet && pendingSet.size > 0 && Array.isArray(state.projects)) {
      const prevById = new Map(state.projects.map((p) => [p.id, p]));
      state.projects = (incoming || []).map((p) => {
        if (pendingSet.has(p.id) && prevById.has(p.id)) {
          return { ...p, app_status: prevById.get(p.id).app_status };
        }
        return p;
      });
    } else {
      state.projects = incoming;
    }

    for (const p of state.projects || []) {
      const pid = p.app_status === 'running' ? (p.app_pid ?? p.status?.pid ?? null) : null;
      syncOverviewResourceStatus('project', p.id, p.app_status, pid);
    }

    const websites = (state.projects || []).filter((p) => p.project_kind !== 'service');
    const services = (state.projects || []).filter((p) => p.project_kind === 'service' && !isGameServer(p));
    const games = (state.projects || []).filter((p) => isGameServer(p));

    const badgeEl = document.getElementById('badge-projects-count');
    if (badgeEl) badgeEl.textContent = websites.length;

    const badgeServicesEl = document.getElementById('badge-services-count');
    if (badgeServicesEl) badgeServicesEl.textContent = services.length;
    const badgeGamesEl = document.getElementById('badge-games-count');
    if (badgeGamesEl) badgeGamesEl.textContent = games.length;

    if (state.projects.length > 0 && !state.selectedProjectId) {
      state.selectedProjectId = state.projects[0].id;
    }
    if (typeof renderWebsiteWorkspaceHeader === 'function') {
      renderWebsiteWorkspaceHeader();
    }
    window.leaveMissingEntity?.('project', force);
  } catch (err) {
    // The pill in the header already says when the whole panel is down.
    if (isPanelReachable()) toast(`Failed to load projects: ${err.message}`, 'error');
  }
}

async function loadProjectsView() {
  await loadProjects();
  renderProjectsList();
}

// ============================================================================
// View 2: Hosted Websites (Projects)
// ============================================================================
function renderProjectsList() {
  const container = document.getElementById('projects-cards-container');
  if (!container) return;

  const websites = (state.projects || []).filter((p) => p.project_kind !== 'service');

  // Update filter pill counts
  const countAll = websites.length;
  const countRunning = websites.filter((p) => p.app_status === 'running').length;
  const countStopped = countAll - countRunning;
  const elAll = document.getElementById('filter-count-all');
  const elRunning = document.getElementById('filter-count-running');
  const elStopped = document.getElementById('filter-count-stopped');
  if (elAll) elAll.textContent = countAll;
  if (elRunning) elRunning.textContent = countRunning;
  if (elStopped) elStopped.textContent = countStopped;

  // Sync active pill state
  document.querySelectorAll('#projects-status-filters .pill').forEach((btn) => {
    btn.classList.toggle('active', btn.getAttribute('data-filter') === state.projectStatusFilter);
  });

  const resByProjId = new Map();
  for (const r of (state.overview?.resources || [])) {
    const pid = r.projectId ?? r.project_id;
    if (pid != null) resByProjId.set(pid, r);
  }

  const search = (document.getElementById('projects-search-input')?.value || '').toLowerCase();
  const filtered = websites.filter((p) => {
    if (!matchesNodeFilter(p)) return false;
    const resItem = resByProjId.get(p.id);
    const isOnline = isProjectOnline(p, resItem) || isRestarting(p);
    if (state.projectStatusFilter === 'running' && !isOnline) return false;
    if (state.projectStatusFilter === 'stopped' && isOnline) return false;
    return p.name.toLowerCase().includes(search) ||
      p.slug.toLowerCase().includes(search) ||
      (p.domains && p.domains.some((d) => d.toLowerCase().includes(search)));
  });

  if (!filtered.length) {
    const searching = Boolean(websites.length);
    setHtmlIfChanged(container, emptyCard(
      searching ? 'Nothing found' : 'No websites yet',
      searching ? 'No website matches your search or filter.' : 'Add your first website and deploy it to this server.',
      !searching && window.canCreate('website') ? '<button class="btn btn-primary" onclick="openAddWebsiteModal()">New website</button>' : '',
    ));
    return;
  }

  // Cards already on screen (return visit, background refresh) must not be faded in again:
  // the view itself fades in on navigation, and re-animating them looked like a second load.
  const hadCards = Boolean(container.querySelector('.project-card'));
  const tones = cardTones(state.projects);
  setHtmlIfChanged(container, filtered.map((p) => {
    const resItem = resByProjId.get(p.id);
    const isOnline = isProjectOnline(p, resItem);
    const isMaintenance = isProjectMaintenance(p, resItem);
    const restarting = isRestarting(p);
    const scope = { projectId: p.id };
    const sha = p.deployed_sha || p.deployedSha;
    const manual = !p.repo_url || p.repo_url === 'local';
    const disk = p.diskFormatted || p.disk_formatted || resItem?.diskFormatted || resItem?.disk_formatted;
    const domains = (p.domains || []).filter(Boolean);
    const stack = appStack(p);
    const open = `openWebsiteWorkspace(${p.id}, 'deployments')`;
    return appCard({
      domId: `project-card-${p.id}`,
      kind: 'website',
      tone: tones[p.id],
      open,
      mark: icon(stack.icon, { size: 28 }),
      name: p.name,
      sub: stack.name,
      node: getAppNodeLabel(p.node_id),
      lead: domains.length
        ? `${icon('globe', { size: 15 })}<a href="https://${escapeHtml(domains[0])}" target="_blank" rel="noopener" onclick="event.stopPropagation()">${escapeHtml(domains[0])}</a>${domains.length > 1 ? `<small>and ${domains.length - 1} more</small>` : ''}`
        : `${icon('globe', { size: 15 })}<small>No domain yet</small>`,
      dot: restarting ? 'restarting' : isOnline ? 'online' : isMaintenance ? 'maintenance' : 'offline',
      status: restarting ? 'Restarting' : isOnline ? 'Online' : isMaintenance ? 'Maintenance' : 'Stopped',
      facts: [
        manual
          ? fact('folder', 'Uploaded files', 'Files are uploaded in the Files tab')
          : fact('git-branch', `${p.branch || 'main'}${sha ? ` · ${shortSha(sha)}` : ''}`, 'Branch and live commit'),
        p.port ? fact('', `Port ${p.port}`) : '',
        accessFact(p.access_mode, p.allowed_ips),
      ],
      foot: isOnline ? (p.app_started_at ? `Started ${formatRelativeTime(p.app_started_at)}` : 'Running') : restarting ? 'Restarting' : 'Not running',
      numbers: usageNumbers(resItem, isOnline, disk),
      actions: [
        hasPower('logs', scope) && cardButton('terminal', 'Logs', `openWebsiteWorkspace(${p.id}, 'logs')`),
        hasAnyPower(['files', 'files_write'], scope) && cardButton('folder', 'Files', `openWebsiteWorkspace(${p.id}, 'files')`),
        hasAnyPower(['access_manage'], scope) && cardButton('user', 'Access', `openWebsiteWorkspace(${p.id}, 'access')`),
        hasPower('projects_manage', scope) && cardButton('settings', 'Settings', `openWebsiteWorkspace(${p.id}, 'app-settings')`),
        hasPower('process', scope) && (restarting
          ? cardButton('busy', 'Restarting', '', { off: true })
          : isOnline
          ? cardButton('stop', 'Stop', `stopProject(${p.id})`, { tone: 'stop' })
          : cardButton('start', 'Start', `startProject(${p.id})`, { tone: 'start' })),
      ].filter(Boolean).join(''),
    });
  }).join(''));

  if (consumePendingViewStagger('projects') && !hadCards) {
    staggerElements(container.querySelectorAll('.project-card'), { y: 12 });
  }
}

// Search filter binding
document.getElementById('projects-search-input')?.addEventListener('input', renderProjectsList);

// Status filter pill bindings
document.querySelectorAll('#projects-status-filters .pill').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.projectStatusFilter = btn.getAttribute('data-filter') || 'all';
    renderProjectsList();
  });
});


// ============================================================================
// Add Website Workflow Modal
// ============================================================================
async function populateTargetNodeSelect(selectId, groupId, selectedNodeId = null, isEdit = false) {
  const select = document.getElementById(selectId);
  const group = document.getElementById(groupId);
  if (!select || !group) return;

  let nodes = Array.isArray(state.nodes) ? state.nodes : [];
  if (!nodes.length) {
    try {
      const list = await api('/api/cluster/nodes');
      if (Array.isArray(list)) {
        state.nodes = list;
        nodes = list;
      }
    } catch {
      nodes = [];
    }
  }

  const eligible = nodes.filter((n) => n.isLocal || n.status !== 'offline' || String(n.id) === String(selectedNodeId));
  if (!eligible.length) {
    group.style.display = 'none';
    select.innerHTML = '';
    return;
  }

  group.style.display = 'block';
  const localNode = eligible.find((n) => n.isLocal);
  const defaultId = selectedNodeId != null && selectedNodeId !== ''
    ? String(selectedNodeId)
    : (state.selectedNodeFilter && state.selectedNodeFilter !== 'all'
      ? String(state.selectedNodeFilter)
      : String(localNode ? localNode.id : eligible[0].id));

  select.innerHTML = eligible
    .map((n) => {
      const roleTag = n.isLocal ? 'this panel' : (n.meshIp || n.region || 'server');
      const statusTag = n.status && n.status !== 'online' ? ` · ${n.status}` : '';
      return `<option value="${escapeHtml(String(n.id))}">${escapeHtml(nodeLabel(n))} (${escapeHtml(roleTag)}${escapeHtml(statusTag)})</option>`;
    })
    .join('');

  select.value = eligible.some((n) => String(n.id) === defaultId) ? defaultId : String(eligible[0].id);
  select.disabled = Boolean(isEdit);
}
window.populateTargetNodeSelect = populateTargetNodeSelect;

function openAddWebsiteModal() {
  document.getElementById('website-form')?.closest('.modal-container')?.classList.toggle('is-editing', false);
  const form = document.getElementById('website-form');
  if (form) form.reset();
  resetBranchField('website');
  resetPortField('website-port');
  const idInput = document.getElementById('website-form-id');
  if (idInput) idInput.value = '';
  resetLimitFields('website');
  setLimitFieldsVisible('website', true);
  const titleEl = document.getElementById('modal-website-title');
  if (titleEl) titleEl.textContent = 'New website';
  const submitBtn = document.getElementById('save-website-submit-btn');
  if (submitBtn) submitBtn.textContent = 'Create website';
  const slugInput = document.getElementById('website-slug');
  if (slugInput) {
    slugInput.value = '';
    slugInput.readOnly = false;
  }
  const detectBtn = document.getElementById('website-detect-btn');
  if (detectBtn) detectBtn.style.display = 'none';

  const accessInput = document.getElementById('website-access-mode');
  if (accessInput) accessInput.value = 'local';
  const ipsInput = document.getElementById('website-allowed-ips');
  if (ipsInput) ipsInput.value = '';
  if (typeof toggleDatabaseAccessIpFields === 'function') {
    toggleDatabaseAccessIpFields('website-access-mode', 'website-allowed-ips-wrap');
  } else if (window.toggleDatabaseAccessIpFields) {
    window.toggleDatabaseAccessIpFields('website-access-mode', 'website-allowed-ips-wrap');
  }

  // Apply default preset (node)
  applyPreset('node');

  populateTargetNodeSelect('website-node-id', 'website-node-group', null, false)
    .catch((err) => console.warn('Could not load target nodes:', err))
    .finally(() => void refreshSuggestedPort('website-port', 'website-node-id', 3000));
  void initCredentialSelect('website-git-credential');
  openModal('modal-website');
}
window.openAddWebsiteModal = openAddWebsiteModal;

async function openEditWebsiteModal(projectId) {
  document.getElementById('website-form')?.closest('.modal-container')?.classList.toggle('is-editing', true);
  const p = state.projects.find((x) => x.id === projectId);
  if (!p) return;

  const form = document.getElementById('website-form');
  if (form) form.reset();
  document.getElementById('website-form-id').value = String(p.id);
  setLimitFieldsVisible('website', false);
  document.getElementById('modal-website-title').textContent = `Settings of ${p.name}`;
  document.getElementById('save-website-submit-btn').textContent = 'Save';

  document.getElementById('website-name').value = p.name || '';
  document.getElementById('website-slug').value = p.slug || '';
  document.getElementById('website-slug').readOnly = true;
  document.getElementById('website-repo').value = p.repo_url === 'local' ? '' : (p.repo_url || '');
  void initCredentialSelect('website-git-credential', p.id);
  resetBranchField('website', p.branch || 'main');
  document.getElementById('website-domains').value = (p.domains || []).join(', ');
  document.getElementById('website-port').value = p.port || '';
  const accessInput = document.getElementById('website-access-mode');
  if (accessInput) accessInput.value = p.access_mode || 'local';
  const ipsInput = document.getElementById('website-allowed-ips');
  if (ipsInput) ipsInput.value = p.allowed_ips || '';
  if (typeof toggleDatabaseAccessIpFields === 'function') {
    toggleDatabaseAccessIpFields('website-access-mode', 'website-allowed-ips-wrap');
  } else if (window.toggleDatabaseAccessIpFields) {
    window.toggleDatabaseAccessIpFields('website-access-mode', 'website-allowed-ips-wrap');
  }

  const cleanDeployDir = (!p.deploy_dir || p.deploy_dir.includes('/var/www/') || p.deploy_dir.includes('\\var\\www\\'))
    ? `./data/sites/${p.slug}`
    : p.deploy_dir;
  document.getElementById('website-deploy-dir').value = cleanDeployDir;
  document.getElementById('website-deploy-method').value = p.deploy_method || 'managed';
  document.getElementById('website-health-url').value = p.health_url || '';
  document.getElementById('website-install-cmd').value = p.install_cmd || '';
  document.getElementById('website-build-cmd').value = p.build_cmd || '';
  document.getElementById('website-start-cmd').value = p.start_cmd || '';
  document.getElementById('website-auto-deploy').checked = Boolean(p.auto_deploy);

  const detectBtn = document.getElementById('website-detect-btn');
  if (detectBtn) detectBtn.style.display = 'inline-flex';

  document.querySelectorAll('#preset-buttons .preset-chip').forEach((c) => {
    c.classList.toggle('active', c.getAttribute('data-type') === p.project_type);
  });

  populateTargetNodeSelect('website-node-id', 'website-node-group', p.node_id, true)
    .catch((err) => console.warn('Could not load target nodes:', err));
  openModal('modal-website');
}
window.openEditWebsiteModal = openEditWebsiteModal;

async function detectProjectConfiguration() {
  const id = document.getElementById('website-form-id').value;
  if (!id) return;
  toast('Analyzing repository for build and start commands', 'info');
  try {
    const res = await api(`/api/projects/${id}/detect`, { method: 'POST' });
    if (res.install) document.getElementById('website-install-cmd').value = res.install;
    if (res.build) document.getElementById('website-build-cmd').value = res.build;
    if (res.start) document.getElementById('website-start-cmd').value = res.start;
    if (res.type) {
      document.querySelectorAll('#preset-buttons .preset-chip').forEach((c) => {
        c.classList.toggle('active', c.getAttribute('data-type') === res.type);
      });
    }
    toast(`Detected ${res.type} application configuration.`, 'success');
  } catch (err) {
    toast(`Detection failed: ${err.message}`, 'error');
  }
}
window.detectProjectConfiguration = detectProjectConfiguration;

document.getElementById('website-node-id')?.addEventListener('change', () => {
  if (!document.getElementById('website-form-id')?.value) void refreshSuggestedPort('website-port', 'website-node-id', 3000);
});

function applyPreset(type) {
  const conf = PRESETS[type] || PRESETS.node;
  document.querySelectorAll('#preset-buttons .preset-chip').forEach((c) => {
    c.classList.toggle('active', c.getAttribute('data-type') === type);
  });

  // {{PORT}} is resolved to the site's port at deploy time, so it stays correct if the port changes.
  const healthUrl = conf.health_url || '';

  document.getElementById('website-deploy-method').value = conf.deploy_method || 'managed';
  document.getElementById('website-install-cmd').value = conf.install_cmd || '';
  document.getElementById('website-build-cmd').value = conf.build_cmd || '';
  document.getElementById('website-start-cmd').value = conf.start_cmd || '';
  document.getElementById('website-health-url').value = healthUrl;
}

// Preset chips click
document.querySelectorAll('#preset-buttons .preset-chip').forEach((chip) => {
  chip.addEventListener('click', () => {
    applyPreset(chip.getAttribute('data-type'));
    if (!document.getElementById('website-form-id')?.value) void refreshSuggestedPort('website-port', 'website-node-id', 3000);
  });
});

// Browse GitHub Repos button
document.getElementById('browse-github-repos-btn')?.addEventListener('click', async () => {
  const sel = document.getElementById('github-repos-select');
  const input = document.getElementById('website-repo');
  try {
    toast('Fetching visible GitHub repositories', 'info');
    const repos = await api('/api/github/repos');
    if (!repos.length) {
      toast("Your GitHub tokens can't see any repositories.", 'info');
      return;
    }
    sel.innerHTML = '<option value="">-- Choose a repository --</option>' +
      repos.map((r) => {
        const prefix = r.token_label ? `[${escapeHtml(r.token_label)}] ` : '';
        return `<option value="${escapeHtml(r.clone_url)}">${prefix}${escapeHtml(r.full_name)} (${r.private ? 'Private' : 'Public'})</option>`;
      }).join('');
    sel.style.display = 'block';
    sel.onchange = () => {
      if (sel.value) {
        input.value = sel.value;
        const selected = repos.find((r) => r.clone_url === sel.value);
        if (selected) {
          selectCredentialForRepo('website-git-credential', selected.credential_id);
          const branchEl = document.getElementById('website-branch');
          if (branchEl.dataset.touched !== '1') branchEl.value = selected.default_branch || 'main';
          void lookUpBranches('website');
          if (!document.getElementById('website-name').value) {
            const shortName = selected.full_name.split('/')[1] || selected.full_name;
            document.getElementById('website-name').value = shortName;
            document.getElementById('website-name').dispatchEvent(new Event('input'));
          }
        }
      }
    };
  } catch (err) {
    toast(`Could not load repos: ${err.message}`, 'warning');
  }
});

// Auto-derive slug and deploy dir
document.getElementById('website-name')?.addEventListener('input', (e) => {
  const name = e.target.value;
  const slugInput = document.getElementById('website-slug');
  const dirInput = document.getElementById('website-deploy-dir');
  if (!document.getElementById('website-form-id').value) {
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
    slugInput.value = slug;
    dirInput.value = slug ? `./data/sites/${slug}` : '';
  }
});

// Submit Add/Edit Website Form
document.getElementById('save-website-submit-btn')?.addEventListener('click', async (e) => {
  e.preventDefault();

  const id = document.getElementById('website-form-id')?.value;
  const name = document.getElementById('website-name')?.value.trim() || '';
  if (!name) {
    toast('Please enter a name for the website.', 'warning');
    showStepOf(document.getElementById('website-name'));
    document.getElementById('website-name')?.focus();
    return;
  }

  let slug = document.getElementById('website-slug')?.value.trim();
  if (!slug) {
    slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'site-' + Date.now();
  }

  let deployDir = document.getElementById('website-deploy-dir')?.value.trim();
  if (!deployDir) {
    deployDir = `./data/sites/${slug}`;
  }

  let repoUrl = document.getElementById('website-repo')?.value.trim() || '';
  if (!repoUrl) {
    repoUrl = 'local';
  }

  const portInput = document.getElementById('website-port');
  let port = portInput?.value ? Number(portInput.value) : Number.NaN;
  if (!port || Number.isNaN(port) || port < 1 || port > 65535) {
    port = await fetchSuggestedPort(Number(document.getElementById('website-node-id')?.value || 0), 3000);
    if (!port) return;
    if (portInput) portInput.value = port;
  }

  const startInput = document.getElementById('website-start-cmd');
  let startCmd = startInput?.value.trim() || '';
  if (!startCmd) {
    startCmd = 'node server.js';
    if (startInput) startInput.value = startCmd;
  }

  const domainsStr = document.getElementById('website-domains')?.value || '';
  const domains = cleanDomainList(domainsStr);
  const accessMode = document.getElementById('website-access-mode')?.value || 'local';
  const allowedIps = document.getElementById('website-allowed-ips')?.value.trim() || '';
  const selectedNodeVal = document.getElementById('website-node-id')?.value;
  const projectType = document.querySelector('#preset-buttons .preset-chip.active')?.getAttribute('data-type') || 'node';

  const payload = {
    name,
    slug,
    project_type: projectType,
    repo_url: repoUrl,
    branch: document.getElementById('website-branch')?.value.trim() || 'main',
    domains,
    port,
    access_mode: accessMode,
    allowed_ips: allowedIps,
    deploy_dir: deployDir,
    deploy_method: document.getElementById('website-deploy-method')?.value || 'managed',
    // A loopback health URL always targets this site's own port: store it as {{PORT}} so a changed
    // port (or one picked from a preset) can never leave the check probing a stale port.
    health_url: (document.getElementById('website-health-url')?.value.trim() || '')
      .replace(/^(https?:\/\/(?:127\.0\.0\.1|localhost)):\d+/i, '$1:{{PORT}}'),
    install_cmd: document.getElementById('website-install-cmd')?.value.trim() || '',
    build_cmd: document.getElementById('website-build-cmd')?.value.trim() || '',
    start_cmd: startCmd,
    auto_deploy: Boolean(document.getElementById('website-auto-deploy')?.checked),
  };
  if (!id && selectedNodeVal) {
    payload.node_id = Number(selectedNodeVal);
  }
  if (!id) {
    payload.git_credential_id = credentialForCreate('website-git-credential');
    const l = readLimitFields('website');
    Object.assign(payload, { cpu_limit: l.cpu, memory_limit_mb: l.memoryMb, disk_limit_mb: l.diskMb, backup_limit: l.backups });
  }

  const submitBtn = document.getElementById('save-website-submit-btn');
  const oldText = submitBtn ? submitBtn.textContent : '';
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.innerHTML = '<span class="btn-spinner"></span> Saving';
  }

  try {
    if (id) {
      const saved = await api(`/api/projects/${id}`, { method: 'PUT', body: payload });
      await saveCredentialChoice(id, 'website-git-credential');
      toast(saved?.git_credential_id == null && document.getElementById('website-git-credential')?.dataset.initial === 'other'
        ? "Website updated. The repository changed, so the other user's token was unlinked."
        : 'Website updated.', 'success');
    } else {
      const res = await api('/api/projects', { method: 'POST', body: payload });
      toast(`Website "${payload.name}" created.`, 'success');
      noteChangedPort(payload.port, (res.project || res).port);
      noteDomainProblem(res);
      state.selectedProjectId = res.project ? res.project.id : res.id;
    }
    closeModal('modal-website');
    await loadProjects();
    renderProjectsList();
    if (typeof WEBSITE_WORKSPACE_TABS !== 'undefined' && WEBSITE_WORKSPACE_TABS.has(state.currentView)) {
      renderWebsiteWorkspaceHeader();
    }
  } catch (err) {
    if (window.handleNoFreePort?.(err)) return;
    toast(`Save failed: ${err.message}`, 'error');
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.textContent = oldText;
    }
  }
});

// Delete Project
async function deleteProject(id) {
  const delProj = (state.projects || []).find((x) => x.id === id);
  if (!delProj) return;
  const delIsService = delProj.project_kind === 'service';
  const delNoun = delIsService ? 'service' : 'website';
  const delNounCap = delIsService ? 'Service' : 'Website';
  const name = delProj.name;
  const typed = await showPromptDialog({
    title: `Delete ${delNoun} "${name}"`,
    message: `This stops the ${delNoun} and permanently removes its files, settings, releases, and data. It can't be undone.\n\nType "${name}" to confirm:`,
    placeholder: 'Type the name to confirm',
    confirmText: `Delete ${delNoun}`,
    danger: true,
  });
  if (typed === null) return;
  if (typed.trim() !== name) {
    toast(`The name didn't match, so nothing was deleted.`, 'warning');
    return;
  }

  try {
    await api(`/api/projects/${id}`, { method: 'DELETE', body: { confirm: delProj.slug } });
    toast(`${delNounCap} "${name}" deleted.`, 'success');
    if (state.selectedProjectId === id) state.selectedProjectId = null;
    await loadProjects();
    navigateTo(isGameServer(delProj) ? 'games' : delIsService ? 'services' : 'projects');
  } catch (err) {
    toast(`Delete failed: ${err.message}`, 'error');
  }
}
window.deleteProject = deleteProject;



window.loadProjects = loadProjects;
window.loadProjectsView = loadProjectsView;
window.renderProjectsList = renderProjectsList;
window.getSelectedProject = getSelectedProject;

export {
  loadProjects,
  loadProjectsView,
  renderProjectsList,
  getSelectedProject,
  openAddWebsiteModal,
  openEditWebsiteModal,
  detectProjectConfiguration,
  deleteProject,
};
