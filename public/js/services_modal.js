/**
 * WebDep Backend Service Modal & Presets Subsystem
 * Create/edit service dialogs, presets (Lavalink, Discord bots, Python/Node daemons), and GitHub repo binding.
 */

import { state, escapeHtml, openModal, closeModal, isGameServer } from './state.js';
import { readLimitFields, setLimitFieldsVisible, resetLimitFields } from './limits_fields.js';
import { api, toast } from './api.js';
import { initCredentialSelect, credentialForCreate, saveCredentialChoice, selectCredentialForRepo } from './git_connections.js';
import { showGamePicker, hideGamePicker, suggestedPortBase, selectedGame } from './game_picker.js';
import { gameTypeFor } from './games.js';
import { fetchSuggestedPort, refreshSuggestedPort, resetPortField, resetBranchField, lookUpBranches, noteChangedPort, noteDomainProblem } from './create_form.js';

export function setServiceSourceMode(mode) {
  const hiddenInput = document.getElementById('service-source-mode');
  if (hiddenInput) hiddenInput.value = mode;

  const btnManual = document.getElementById('service-source-mode-manual');
  const btnGit = document.getElementById('service-source-mode-git');
  if (btnManual) {
    btnManual.classList.toggle('active', mode === 'manual');
    btnManual.setAttribute('aria-pressed', String(mode === 'manual'));
  }
  if (btnGit) {
    btnGit.classList.toggle('active', mode === 'git');
    btnGit.setAttribute('aria-pressed', String(mode === 'git'));
  }

  const repoGroup = document.getElementById('service-repo-group');
  const branchGroup = document.getElementById('service-branch-group');
  const infoBox = document.getElementById('service-manual-info-box');

  if (mode === 'manual') {
    if (repoGroup) repoGroup.style.display = 'none';
    if (branchGroup) branchGroup.style.display = 'none';
    if (infoBox) infoBox.style.display = 'block';
  } else {
    if (repoGroup) repoGroup.style.display = 'flex';
    if (branchGroup) branchGroup.style.display = 'flex';
    if (infoBox) infoBox.style.display = 'none';
  }
}

const SUBTITLES = {
  service: 'Runs all day and restarts by itself',
  game: 'Pick a game. WebDep installs it for you.',
};

/**
 * The dialog serves both services and game servers. Game mode hides everything that is about
 * services (presets, Git source, domain) and keeps the generated commands behind a toggle.
 */
function setDialogMode(mode, { showCommands = false } = {}) {
  const modal = document.getElementById('modal-service');
  if (!modal) return;
  modal.classList.toggle('is-game-mode', mode === 'game');
  modal.classList.toggle('show-game-cmds', mode === 'game' && showCommands);
  const sub = document.getElementById('modal-service-subtitle');
  if (sub) sub.textContent = SUBTITLES[mode] || SUBTITLES.service;
  const toggle = document.getElementById('service-game-cmds-toggle');
  if (toggle) {
    toggle.setAttribute('aria-expanded', String(showCommands));
    toggle.textContent = showCommands ? 'Hide install & start commands' : 'Show install & start commands';
  }
}

export function openAddServiceModal() {
  document.getElementById('service-form')?.closest('.modal-container')?.classList.toggle('is-editing', false);
  setDialogMode('service');
  const form = document.getElementById('service-form');
  if (form) form.reset();
  resetLimitFields('service');
  setLimitFieldsVisible('service', true);
  const idEl = document.getElementById('service-form-id');
  if (idEl) idEl.value = '';
  const titleEl = document.getElementById('modal-service-title');
  if (titleEl) titleEl.textContent = 'New service';
  const saveBtn = document.getElementById('save-service-submit-btn');
  if (saveBtn) saveBtn.textContent = 'Create service';

  const nameEl = document.getElementById('service-name');
  if (nameEl) nameEl.value = '';
  const slugEl = document.getElementById('service-slug');
  if (slugEl) slugEl.value = '';
  const dirEl = document.getElementById('service-deploy-dir');
  if (dirEl) dirEl.value = '';
  const repoEl = document.getElementById('service-repo');
  if (repoEl) repoEl.value = '';
  resetBranchField('service');
  const instEl = document.getElementById('service-install-cmd');
  if (instEl) instEl.value = '';
  document.getElementById('service-build-cmd').value = '';
  const startEl = document.getElementById('service-start-cmd');
  if (startEl) startEl.value = '';

  resetPortField('service-port');
  const domainInput = document.getElementById('service-domain');
  if (domainInput) domainInput.value = '';
  const accessInput = document.getElementById('service-access-mode');
  if (accessInput) accessInput.value = 'local';
  const ipsInput = document.getElementById('service-allowed-ips');
  if (ipsInput) ipsInput.value = '';

  if (window.toggleDatabaseAccessIpFields) {
    window.toggleDatabaseAccessIpFields('service-access-mode', 'service-allowed-ips-wrap');
  }

  applyServicePreset('lavalink');
  Promise.resolve(window.populateTargetNodeSelect?.('service-node-id', 'service-node-group', null, false))
    .catch((err) => console.warn('Could not load target nodes:', err))
    .finally(() => void refreshSuggestedPort('service-port', 'service-node-id', suggestedPortBase()));
  void initCredentialSelect('service-git-credential');
  openModal('modal-service');
}

/** New Service dialog opened straight on the game catalog (Games page). */
export function openAddGameModal() {
  document.getElementById('service-form')?.closest('.modal-container')?.classList.toggle('is-editing', false);
  openAddServiceModal();
  setDialogMode('game');
  setServiceSourceMode('manual');
  applyServicePreset('game');
  const titleEl = document.getElementById('modal-service-title');
  if (titleEl) titleEl.textContent = 'New game server';
  const saveBtn = document.getElementById('save-service-submit-btn');
  if (saveBtn) saveBtn.textContent = 'Create game server';
}

/** Names the presets fill in; any other name was typed and stays. */
const PRESET_NAMES = ['', 'Lavalink', 'Node.js Service', 'Python Service', 'Queue Worker'];

function fillPresetName(nameInput, name) {
  if (!nameInput || !PRESET_NAMES.includes(nameInput.value)) return;
  nameInput.value = name;
  nameInput.dispatchEvent(new Event('input'));
}

export function applyServicePreset(preset) {
  const hiddenPreset = document.getElementById('service-preset-type');
  if (hiddenPreset) hiddenPreset.value = preset;

  document.querySelectorAll('#service-preset-buttons .preset-chip').forEach((c) => {
    c.classList.toggle('active', c.getAttribute('data-service-preset') === preset);
  });

  const nameInput = document.getElementById('service-name');
  const installInput = document.getElementById('service-install-cmd');
  const startInput = document.getElementById('service-start-cmd');

  if (preset === 'game') {
    showGamePicker();
    return;
  }
  // A name the game catalog filled in goes with the game.
  if (nameInput && selectedGame() && nameInput.value === selectedGame().name) nameInput.value = '';
  hideGamePicker();

  switch (preset) {
    case 'lavalink':
      setServiceSourceMode('manual');
      fillPresetName(nameInput, 'Lavalink');
      if (installInput) installInput.value = '';
      if (startInput) startInput.value = 'java -jar Lavalink.jar';
      break;
    case 'node-service':
    case 'discord-node':
      setServiceSourceMode('git');
      fillPresetName(nameInput, 'Node.js Service');
      if (installInput) installInput.value = 'npm ci';
      if (startInput) startInput.value = 'node index.js';
      break;
    case 'python-service':
    case 'discord-py':
    case 'telegram-py':
      setServiceSourceMode('git');
      fillPresetName(nameInput, 'Python Service');
      if (installInput) installInput.value = 'pip install -r requirements.txt --break-system-packages --ignore-installed';
      if (startInput) startInput.value = 'python3 -u main.py';
      break;
    case 'worker-py':
      setServiceSourceMode('manual');
      fillPresetName(nameInput, 'Queue Worker');
      if (installInput) installInput.value = 'pip install -r requirements.txt --break-system-packages --ignore-installed';
      if (startInput) startInput.value = 'python3 -u worker.py';
      break;
    case 'custom':
      if (nameInput && ['Lavalink', 'Node.js Service', 'Python Service', 'Queue Worker'].includes(nameInput.value)) {
        nameInput.value = '';
        nameInput.dispatchEvent(new Event('input'));
      }
      if (installInput) installInput.value = '';
      if (startInput) startInput.value = '';
      break;
  }
}

export function openEditServiceModal(id) {
  document.getElementById('service-form')?.closest('.modal-container')?.classList.toggle('is-editing', true);
  const p = state.projects.find((x) => x.id === id);
  if (!p) return;
  setLimitFieldsVisible('service', false);
  hideGamePicker();
  // Game servers are stored as `game:<id>` (see isGameServer).
  const isGame = isGameServer(p);
  // Editing a game server: its commands are what there is to edit, so show them.
  setDialogMode(isGame ? 'game' : 'service', { showCommands: isGame });

  const idEl = document.getElementById('service-form-id');
  if (idEl) idEl.value = p.id;
  const titleEl = document.getElementById('modal-service-title');
  if (titleEl) titleEl.textContent = isGame ? 'Game server settings' : 'Service settings';
  const saveBtn = document.getElementById('save-service-submit-btn');
  if (saveBtn) saveBtn.textContent = 'Save';

  const nameEl = document.getElementById('service-name');
  if (nameEl) nameEl.value = p.name || '';
  const slugEl = document.getElementById('service-slug');
  if (slugEl) slugEl.value = p.slug || '';
  resetBranchField('service', p.branch || 'main');
  const repoEl = document.getElementById('service-repo');
  if (repoEl) repoEl.value = p.repo_url === 'local' ? '' : (p.repo_url || '');
  const dirEl = document.getElementById('service-deploy-dir');
  if (dirEl) dirEl.value = p.deploy_dir || '';
  const instEl = document.getElementById('service-install-cmd');
  if (instEl) instEl.value = p.install_cmd || '';
  document.getElementById('service-build-cmd').value = p.build_cmd || '';
  const startEl = document.getElementById('service-start-cmd');
  if (startEl) startEl.value = p.start_cmd || '';

  const autoDeploy = document.getElementById('service-auto-deploy');
  if (autoDeploy) autoDeploy.checked = Boolean(p.auto_deploy);

  const isLocal = !p.repo_url || p.repo_url === 'local';
  setServiceSourceMode(isLocal ? 'manual' : 'git');

  const portInput = document.getElementById('service-port');
  if (portInput) portInput.value = p.port || '';
  const domainInput = document.getElementById('service-domain');
  if (domainInput) domainInput.value = (p.domains && p.domains[0]) || '';
  const accessInput = document.getElementById('service-access-mode');
  if (accessInput) accessInput.value = p.access_mode || 'local';
  const ipsInput = document.getElementById('service-allowed-ips');
  if (ipsInput) ipsInput.value = p.allowed_ips || '';

  if (window.toggleDatabaseAccessIpFields) {
    window.toggleDatabaseAccessIpFields('service-access-mode', 'service-allowed-ips-wrap');
  }

  const pt = p.project_type || 'custom';
  document.querySelectorAll('#service-preset-buttons .preset-chip').forEach((c) => {
    c.classList.toggle('active', c.getAttribute('data-service-preset') === pt);
  });

  if (window.populateTargetNodeSelect) {
    window.populateTargetNodeSelect('service-node-id', 'service-node-group', p.node_id, true);
  }
  void initCredentialSelect('service-git-credential', p.id);
  openModal('modal-service');
}

// Bind modal listeners
document.querySelectorAll('#service-preset-buttons .preset-chip').forEach((chip) => {
  chip.addEventListener('click', () => {
    const preset = chip.getAttribute('data-service-preset');
    if (!preset) return;
    applyServicePreset(preset);
    if (!document.getElementById('service-form-id')?.value) void refreshSuggestedPort('service-port', 'service-node-id', suggestedPortBase());
  });
});

document.getElementById('service-name')?.addEventListener('input', (e) => {
  if (!document.getElementById('service-form-id')?.value) {
    const slug = e.target.value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
    const slugEl = document.getElementById('service-slug');
    if (slugEl) slugEl.value = slug;
    const dirEl = document.getElementById('service-deploy-dir');
    if (dirEl) dirEl.value = slug ? `./data/services/${slug}` : '';
  }
});

document.getElementById('service-browse-github-repos-btn')?.addEventListener('click', async () => {
  const sel = document.getElementById('service-github-repos-select');
  const input = document.getElementById('service-repo');
  if (!sel || !input) return;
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
          selectCredentialForRepo('service-git-credential', selected.credential_id);
          const brEl = document.getElementById('service-branch');
          if (brEl && brEl.dataset.touched !== '1') brEl.value = selected.default_branch || 'main';
          void lookUpBranches('service');
          const nameEl = document.getElementById('service-name');
          if (nameEl && !nameEl.value) {
            const shortName = selected.full_name.split('/')[1] || selected.full_name;
            nameEl.value = shortName;
            nameEl.dispatchEvent(new Event('input'));
          }
        }
      }
    };
  } catch (err) {
    toast(`Could not load repos: ${err.message}`, 'warning');
  }
});

document.getElementById('save-service-submit-btn')?.addEventListener('click', async (e) => {
  e.preventDefault();
  const form = document.getElementById('service-form');
  if (!form || !form.reportValidity()) return;

  const submitBtn = document.getElementById('save-service-submit-btn');
  const originalText = submitBtn ? submitBtn.textContent : 'Save';
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.innerHTML = '<span class="status-dot online" style="display:inline-block; margin-right:6px;"></span> Saving';
  }

  const id = document.getElementById('service-form-id')?.value;
  const name = document.getElementById('service-name')?.value.trim() || '';
  const startCmd = document.getElementById('service-start-cmd')?.value.trim() || '';
  let slug = document.getElementById('service-slug')?.value.trim() || '';
  if (!slug) {
    slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
  }

  let projectType = 'custom';
  const scLower = startCmd.toLowerCase();
  // Game mode covers creating from the catalog and editing an existing game server: both stay games.
  if (document.getElementById('modal-service')?.classList.contains('is-game-mode')) {
    // `game:<catalog id>` remembers which game it is (icon, name); editing keeps the stored type.
    const existing = id ? state.projects.find((x) => String(x.id) === String(id))?.project_type : '';
    projectType = existing?.startsWith('game') ? existing : (selectedGame() ? gameTypeFor(selectedGame()) : 'game');
  } else if (scLower.includes('lavalink') || scLower.includes('.jar')) {
    projectType = 'lavalink';
  } else if (scLower.includes('python') || scLower.includes('.py')) {
    projectType = 'python';
  } else if (scLower.includes('node') || scLower.includes('.js')) {
    projectType = 'node';
  }

  const sourceMode = document.getElementById('service-source-mode')?.value || 'manual';
  const repoVal = document.getElementById('service-repo')?.value.trim() || '';
  const isManual = sourceMode === 'manual' || !repoVal;

  const portVal = document.getElementById('service-port')?.value.trim();
  const domainVal = document.getElementById('service-domain')?.value.trim();
  const accessMode = document.getElementById('service-access-mode')?.value || 'local';
  const allowedIps = document.getElementById('service-allowed-ips')?.value.trim() || '';
  const selectedNodeVal = document.getElementById('service-node-id')?.value;

  const svcPort = portVal ? Number(portVal) : await fetchSuggestedPort(Number(selectedNodeVal || 0), 8000);
  if (!svcPort) return;

  const saved = id ? state.projects.find((x) => x.id === Number(id)) : null;
  const payload = {
    name,
    slug,
    repo_url: isManual ? 'local' : repoVal,
    branch: isManual ? 'local' : (document.getElementById('service-branch')?.value.trim() || 'main'),
    project_kind: 'service',
    project_type: projectType,
    deploy_method: 'managed',
    deploy_dir: document.getElementById('service-deploy-dir')?.value.trim() || `./data/services/${slug}`,
    install_cmd: document.getElementById('service-install-cmd')?.value.trim() || '',
    build_cmd: document.getElementById('service-build-cmd').value.trim(),
    start_cmd: startCmd,
    port: svcPort,
    // The form has room for one domain: the others of a service with several are kept.
    domains: [...new Set([domainVal, ...(saved?.domains || []).slice(1)].filter(Boolean))],
    access_mode: accessMode,
    allowed_ips: allowedIps,
    auto_deploy: !isManual && Boolean(document.getElementById('service-auto-deploy')?.checked),
  };
  if (!id && selectedNodeVal) {
    payload.node_id = Number(selectedNodeVal);
  }
  if (!id) {
    payload.health_url = '';
    payload.git_credential_id = isManual ? null : credentialForCreate('service-git-credential');
    const l = readLimitFields('service');
    Object.assign(payload, { cpu_limit: l.cpu, memory_limit_mb: l.memoryMb, disk_limit_mb: l.diskMb, backup_limit: l.backups });
  }

  try {
    let targetId = id;
    if (id) {
      const res = await api(`/api/projects/${id}`, { method: 'PUT', body: payload });
      if (!isManual) await saveCredentialChoice(id, 'service-git-credential');
      toast(res?.git_credential_id == null && document.getElementById('service-git-credential')?.dataset.initial === 'other'
        ? "Service updated. The repository changed, so the other user's token was unlinked."
        : 'Service updated.', 'success');
    } else {
      const res = await api('/api/projects', { method: 'POST', body: payload });
      targetId = res.project ? res.project.id : res.id;
      noteChangedPort(payload.port, (res.project || res).port);
      noteDomainProblem(res);
      toast(`${projectType === 'game' ? 'Game server' : 'Service'} "${payload.name}" created.`, 'success');
      state.selectedProjectId = targetId;
    }
    closeModal('modal-service');
    if (window.loadProjects) await window.loadProjects();
    if (id) {
      // An edit (from the app's Settings tab): stay on the page and show the saved values.
      if (window.renderCurrentView) window.renderCurrentView();
    } else if (isManual) {
      toast(`Service "${payload.name}" ready. Upload files in the Files tab.`, 'info');
      if (window.openWebsiteWorkspace) window.openWebsiteWorkspace(targetId, 'files');
    } else {
      if (window.navigateTo) window.navigateTo('services');
    }
  } catch (err) {
    if (window.handleNoFreePort?.(err)) return;
    toast(`Save failed: ${err.message}`, 'error');
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.textContent = originalText;
    }
  }
});

// Bind globals for inline HTML event handlers
window.setServiceSourceMode = setServiceSourceMode;
window.openAddGameModal = openAddGameModal;

document.getElementById('service-game-cmds-toggle')?.addEventListener('click', () => {
  const modal = document.getElementById('modal-service');
  setDialogMode('game', { showCommands: !modal?.classList.contains('show-game-cmds') });
});
window.openAddServiceModal = openAddServiceModal;
window.applyServicePreset = applyServicePreset;
window.openEditServiceModal = openEditServiceModal;


document.getElementById('service-node-id')?.addEventListener('change', () => {
  if (!document.getElementById('service-form-id')?.value) void refreshSuggestedPort('service-port', 'service-node-id', suggestedPortBase());
});
