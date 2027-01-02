/**
 * WebDep VPS Modules & Language Runtime Readiness Subsystem
 * Displays cross-VPS installation readiness for required tools (unrar, git)
 * and language runners (Node.js, Python, Java, Go, Rust, PHP, Ruby, .NET),
 * and installs or removes modules on each VPS. Nothing is shown as "missing": operators install what they need.
 *
 * The panel looks for new versions once a day and only reports them. A module can have several versions
 * on one server: the Versions window installs, switches and removes them.
 */

import {
  state,
  setHtmlIfChanged,
  escapeHtml,
  jsArg,
  showConfirmDialog,
  nodeLabel,
  openModal,
  closeModal,
  formatRelativeTime,
} from './state.js';
import { api, apiLong, toast } from './api.js';
import { icon } from './icons.js';
import { LOGO } from './tones.js';

let modulesData = null;
const activeInstalls = new Set();

const isDigit = (c) => c >= '0' && c <= '9';

// First "<digits>.<digit>..." run in the text, cut to at most 4 parts. A plain scan instead of a
// regex keeps it linear-time on any input.
function findVersionNumber(s) {
  for (let i = 0; i < s.length; i++) {
    if (!isDigit(s[i])) continue;
    let end = i;
    while (end < s.length && (isDigit(s[end]) || s[end] === '.')) end++;
    const run = s.slice(i, end);
    const dot = run.indexOf('.');
    if (dot > 0 && isDigit(run[dot + 1] || '')) {
      return run.split('.').filter(Boolean).slice(0, 4).join('.');
    }
  }
  return null;
}

// Modules API rows carry the node's own name; show the operator's display name when the node is known.
function moduleNodeLabel(n) {
  const node = (state.nodes || []).find((x) => Number(x.id) === Number(n.nodeId));
  return node ? nodeLabel(node) : (n.name || `Server ${n.nodeId}`);
}

function shortVersion(ver) {
  const s = String(ver || '').trim();
  // A tool that answers with an error text instead of a number: the full text stays in the tooltip.
  if (!/\d/.test(s)) return 'Installed';
  // Tool banners vary ("git version 2.54.0 (Apple Git-157)", 'openjdk version "17.0.18" 2026-01-20',
  // "go version go1.26.0 darwin/arm64"): show just the version number, full text stays in the tooltip.
  const version = findVersionNumber(s);
  if (version) return version;
  // Some releases have no dot: 'openjdk version "25" 2025-09-16'.
  const plain = s.match(/\d+/);
  if (plain && /version/i.test(s)) return plain[0];
  const cleaned = s.replace(/^"|"$/g, '');
  return cleaned.length > 16 ? `${cleaned.slice(0, 15)}…` : cleaned;
}

// Headings on each server. Modules you add yourself are listed with the tools.
const TOOLS = ['unrar', 'git'];
const isDatabase = (m) => m.category === 'database';
const isTool = (m) => m.category === 'custom' || TOOLS.includes(m.id);
const MODULE_GROUPS = [
  ['Languages', (m) => !isDatabase(m) && !isTool(m)],
  ['Databases', isDatabase],
  ['Tools', isTool],
];

// Logo and colour of each module; anything else shows a grey box.
const MODULE_LOGOS = { unrar: 'file-archive', node: 'nodejs', nodejs: 'nodejs', golang: 'go' };
function moduleLook(entry) {
  const name = MODULE_LOGOS[entry.id] || entry.id;
  const known = Boolean(LOGO[name]) || name === 'git';
  const tone = name === 'git' ? '#f0654a' : name === 'file-archive' ? '#d9a05b' : LOGO[name] || '#9aa3b2';
  return { tone, mark: icon(known || name === 'file-archive' ? name : 'package', { size: 34 }) };
}

function setInstallBusy(key, busy) {
  if (busy) activeInstalls.add(key);
  else activeInstalls.delete(key);
}

export async function loadModulesView(force = false) {
  try {
    const res = await api('/api/cluster/modules', force ? { noCache: true } : {});
    if (res && Array.isArray(res.nodes)) {
      modulesData = res;
      renderModulesView();
      renderVersionsModal();
      if (!runs.length || !following) void loadRuns().then(() => { renderModulesView(); renderVersionsModal(); }).catch(() => {});
    }
  } catch (err) {
    console.warn('Failed loading VPS modules:', err);
    const wrap = document.getElementById('modules-matrix-container');
    if (wrap && !modulesData) setHtmlIfChanged(wrap, `<div class="load-error">Could not load the modules: ${escapeHtml(err.message)}</div>`);
  }
}

export async function refreshNodeModules(nodeId, nodeName = '') {
  const busyKey = `refresh:${nodeId}`;
  if (activeInstalls.has(busyKey)) return;
  setInstallBusy(busyKey, true);
  renderModulesView();
  try {
    // Rescan also refreshes the node's package index (up to ~2 minutes) to find updates.
    await apiLong(`/api/cluster/nodes/${nodeId}/modules/refresh`, { method: 'POST', timeoutMs: 180000 });
    await loadModulesView(true);
    toast(`Refreshed modules for ${nodeName || `server ${nodeId}`}`, 'success');
  } catch (err) {
    toast(`Refresh failed: ${err.message}`, 'error');
  } finally {
    setInstallBusy(busyKey, false);
    renderModulesView();
  }
}

export async function installNodeModules(nodeId, moduleIds = [], label = '') {
  const key = `node:${nodeId}:${moduleIds.join(',') || 'required'}`;
  if (activeInstalls.has(key)) return;
  setInstallBusy(key, true);
  showNewRun();
  renderModulesView();
  try {
    const res = await apiLong(`/api/cluster/nodes/${nodeId}/modules/install`, {
      method: 'POST',
      body: { moduleIds },
      timeoutMs: 600000,
    });
    await loadModulesView(true);
    if (window.loadNodes) await window.loadNodes(true);
    if (res?.ok) {
      toast(res.skipped ? 'All target modules already installed' : `Modules installed on ${res.nodeName || 'VPS'}`, 'success');
    } else {
      toast(`Some modules on ${res?.nodeName || 'VPS'} needed attention — see its install log`, 'warning');
    }
  } catch (err) {
    toast(`Install failed: ${err.message}`, 'error');
  } finally {
    setInstallBusy(key, false);
    await loadRuns().catch(() => {});
    renderModulesView();
    renderVersionsModal();
  }
}

export async function uninstallNodeModules(nodeId, moduleId, moduleName = '', nodeName = '') {
  const key = `node:${nodeId}:${moduleId}`;
  if (activeInstalls.has(key)) return;
  const targetLabel = moduleName || moduleId;
  const hostLabel = nodeName || `Server ${nodeId}`;
  const ok = await showConfirmDialog({
    title: `Remove ${targetLabel}?`,
    message: `Remove ${targetLabel} from ${hostLabel}? Apps on this VPS that use it will stop working until it is installed again.`,
    confirmText: 'Remove',
    danger: true,
  });
  if (!ok) return;

  setInstallBusy(key, true);
  showNewRun();
  renderModulesView();
  try {
    const res = await apiLong(`/api/cluster/nodes/${nodeId}/modules/uninstall`, {
      method: 'POST',
      body: { moduleIds: [moduleId] },
      timeoutMs: 600000,
    });
    await loadModulesView(true);
    if (window.loadNodes) await window.loadNodes(true);
    if (res?.ok) {
      toast(`${targetLabel} uninstalled from ${res.nodeName || hostLabel}`, 'success');
    } else {
      toast(`Could not uninstall ${targetLabel} on ${res?.nodeName || hostLabel} — see its install log`, 'warning');
    }
  } catch (err) {
    toast(`Uninstall failed: ${err.message}`, 'error');
  } finally {
    setInstallBusy(key, false);
    await loadRuns().catch(() => {});
    renderModulesView();
    renderVersionsModal();
  }
}

export async function updateNodeModule(nodeId, moduleId, moduleName = '', nodeName = '', version = '') {
  const key = `update:${nodeId}:${moduleId}`;
  if (activeInstalls.has(key)) return;
  const targetLabel = moduleName || moduleId;
  const hostLabel = nodeName || `Server ${nodeId}`;
  const ok = await showConfirmDialog({
    title: `Update ${targetLabel}?`,
    message: `Update ${targetLabel} on ${hostLabel} to ${version || 'the newest version'} with the system package manager? Running apps keep the old version until they restart, and database engines restart during the update.`,
    confirmText: 'Update',
  });
  if (!ok) return;

  setInstallBusy(key, true);
  showNewRun();
  renderModulesView();
  try {
    const res = await apiLong(`/api/cluster/nodes/${nodeId}/modules/update`, {
      method: 'POST',
      body: { moduleIds: [moduleId] },
      timeoutMs: 600000,
    });
    await loadModulesView(true);
    if (res?.ok) {
      toast(res.results?.[0]?.message || `${targetLabel} updated on ${res.nodeName || hostLabel}`, 'success');
    } else {
      toast(`Could not update ${targetLabel} on ${res?.nodeName || hostLabel}. See its install log.`, 'warning');
    }
  } catch (err) {
    toast(`Update failed: ${err.message}`, 'error');
  } finally {
    setInstallBusy(key, false);
    await loadRuns().catch(() => {});
    renderModulesView();
    renderVersionsModal();
  }
}

// ---------------------------------------------------------------------------
// New versions
// ---------------------------------------------------------------------------

/** The version this module can be updated to, or '' when it is up to date. */
function newerVersion(st) {
  return st.installed ? (st.newRelease || st.updateAvailable || '') : '';
}

/** Whether an admin can install that newer version from this page. */
function canUpdate(st) {
  return Boolean(st.installed && (st.updateAvailable || (st.newRelease && st.versionChoices)));
}

function updatesOn(node) {
  return (node.modules || []).filter(canUpdate).length;
}

function renderUpdatesBadge() {
  const badge = document.getElementById('badge-modules-updates');
  if (!badge) return;
  const count = state.user?.isAdmin ? (modulesData?.nodes || []).reduce((sum, n) => sum + updatesOn(n), 0) : 0;
  badge.textContent = String(count);
  badge.style.display = count ? '' : 'none';
  badge.title = count === 1 ? '1 module update available' : `${count} module updates available`;
}

// The "Update to 4.1.0" pill. A click opens the versions, or updates directly when the package
// manager is the only choice.
function updatePill(n, entry, st, label, isMainAdmin) {
  if (!canUpdate(st)) return '';
  const version = st.versionChoices ? newerVersion(st) : st.updateAvailable;
  const title = `Update available: ${entry.name} ${version}`;
  if (!isMainAdmin || !isNodeReachable(n)) {
    return `<span class="modules-update-btn is-static" title="${escapeHtml(title)}">Update to ${escapeHtml(version)}</span>`;
  }
  const updating = activeInstalls.has(`update:${n.nodeId}:${entry.id}`);
  const onClick = st.versionChoices
    ? `window.openModuleVersions(${n.nodeId}, ${jsArg(entry.id)})`
    : `window.updateNodeModule(${n.nodeId}, ${jsArg(entry.id)}, ${jsArg(entry.name)}, ${jsArg(label)}, ${jsArg(st.updateAvailable)})`;
  return `<button type="button" class="modules-update-btn" ${updating ? 'disabled' : ''} title="${escapeHtml(title)}" onclick="${onClick}">${updating ? 'Updating…' : `Update to ${escapeHtml(version)}`}</button>`;
}

// One quiet line under the installed version: the newest version, or that this is it.
function latestLine(n, st) {
  if (!st.latestRelease && !st.updateAvailable) return '';
  const newer = newerVersion(st);
  if (!st.installed) return `<div class="modules-latest">Latest ${escapeHtml(st.latestRelease)}</div>`;
  if (!newer) {
    // No number to compare (a tool that does not answer its version question).
    const known = /\d/.test(st.version || '');
    return `<div class="modules-latest">${known ? 'Up to date' : `Latest ${escapeHtml(st.latestRelease)}`}</div>`;
  }
  if (canUpdate(st)) {
    if (st.versionChoices) return `<div class="modules-latest is-new">Latest ${escapeHtml(newer)}</div>`;
    // Only the package manager's version can be installed here, which can be older than the newest.
    const title = st.newRelease ? `The newest release is ${st.newRelease}; this server's packages offer ${st.updateAvailable}.` : '';
    return `<div class="modules-latest is-new" title="${escapeHtml(title)}">Packages offer ${escapeHtml(st.updateAvailable)}</div>`;
  }
  const fromPackages = ['apt-get', 'dnf', 'yum', 'apk'].includes(n.packageManager);
  const why = fromPackages ? "This server's package source does not offer it yet." : 'Update it the way it was installed.';
  return `<div class="modules-latest is-new" title="${escapeHtml(`${newer} is out. ${why}`)}">${escapeHtml(newer)} is out${fromPackages ? ', not in packages yet' : ''}</div>`;
}

const isNodeReachable = (n) => Boolean(n.isLocal || n.status === 'online' || n.status === 'draining');

let versionsTarget = null;

// Here the chosen version is for new databases; each existing one keeps a version that can read its data.
const ENGINES = ['postgres', 'mariadb', 'redis'];
// Compiled on the server, which can take a while.
const COMPILED = ['git', 'php', 'ruby', 'redis', 'unrar'];
// Apps install packages per version line, such as 3.14.
const PACKAGES_PER_LINE = { python: 'Python', ruby: 'Ruby' };
// Database engines keep their full name ("MariaDB / MySQL"); other built-in modules show their first word.
const shortName = (entry) => {
  if (entry.category === 'custom') return entry.name;
  return entry.category === 'database' ? entry.name.replace(/ database engine$/i, '') : entry.name.split(' ')[0];
};
// One change per module at a time. Different modules can be changed side by side.
const isChangingVersion = (nodeId, moduleId) => [...activeInstalls].some((k) => k.startsWith(`version:${nodeId}:${moduleId}:`))
  || isRunGoing(nodeId, moduleId);
const versionLine = (v) => String(v || '').split('.').slice(0, 2).join('.');

export function openModuleVersions(nodeId, moduleId) {
  versionsTarget = { nodeId: Number(nodeId), moduleId };
  const input = document.getElementById('module-version-input');
  if (input) {
    input.value = '';
    input.placeholder = VERSION_EXAMPLES[moduleId] || '';
  }
  const hint = document.getElementById('module-version-hint');
  if (hint) {
    hint.textContent = moduleId === 'postgres'
      ? 'Enter a main version, such as 16. Its newest update is installed.'
      : 'Use this to go back to an older version. Enter its full number.';
  }
  renderVersionsModal();
  openModal('modal-module-versions');
}

// "2026-12-25" as "Dec 2026"
function formatRelease(day) {
  const d = new Date(`${day}T00:00:00`);
  return Number.isNaN(d.getTime()) ? day : d.toLocaleDateString('en', { month: 'short', year: 'numeric' });
}

function renderVersionsModal() {
  const body = document.getElementById('module-versions-body');
  if (!versionsTarget || !body) return;
  const { nodeId, moduleId } = versionsTarget;
  const node = (modulesData?.nodes || []).find((n) => Number(n.nodeId) === nodeId);
  const entry = (modulesData?.catalog || []).find((c) => c.id === moduleId);
  const st = (node?.modules || []).find((m) => m.id === moduleId);
  if (!node || !entry || !st) return;

  const title = document.getElementById('module-versions-title');
  if (title) title.textContent = shortName(entry);
  const look = moduleLook(entry);
  const mark = document.getElementById('module-versions-mark');
  if (mark) setHtmlIfChanged(mark, look.mark);
  const sub = document.getElementById('module-versions-sub');
  if (sub) sub.textContent = `Versions on ${moduleNodeLabel(node)}`;
  body.closest('.modal-container')?.style.setProperty('--tone', look.tone);

  const copies = Array.isArray(st.copies) ? st.copies : [];
  const busy = isChangingVersion(nodeId, moduleId)
    || activeInstalls.has(`node:${nodeId}:${moduleId}`)
    || activeInstalls.has(`update:${nodeId}:${moduleId}`);
  const off = busy ? 'disabled' : '';
  const otherButton = document.getElementById('module-version-install');
  if (otherButton) otherButton.disabled = busy;
  const act = (action, version, shown) => `window.changeModuleVersion(${nodeId}, ${jsArg(moduleId)}, ${jsArg(version)}, ${jsArg(action)}, ${jsArg(shown)})`;
  const working = (action, version, text, busyText) => (activeInstalls.has(`version:${nodeId}:${moduleId}:${action}:${version}`) ? busyText : text);

  const engine = ENGINES.includes(moduleId);
  const inUse = engine ? 'For new databases' : 'In use';
  // rustup's copy is always found ahead of the system's, so switching to that one can't work.
  const byHand = copies.some((c) => c.source === 'manual');
  const installedRows = copies.map((c) => {
    const target = c.source === 'panel' ? c.version : c.source;
    const shown = c.version || shortVersion(st.version);
    const canUpgrade = (c.source === 'system' || moduleId === 'postgres') && c.active && st.updateAvailable;
    // Ubuntu and Debian need their own Python.
    const keep = (moduleId === 'python' && c.source === 'system');
    const origin = moduleId === 'postgres' ? 'System package' : { system: 'From the system packages', manual: 'Installed by hand (rustup)' }[c.source] || 'Installed by the panel';
    return `
      <li class="module-version-row${c.active ? ' is-active' : ''}">
        <div class="module-version-info">
          <strong class="module-version-number">${escapeHtml(shown)}</strong>
          <span class="module-version-note">${c.active ? `<b>${inUse}</b> &middot; ` : ''}${origin}</span>
        </div>
        <div class="module-version-actions">
          ${canUpgrade ? `<button type="button" class="btn btn-secondary btn-sm" ${off} onclick="window.updateNodeModule(${nodeId}, ${jsArg(moduleId)}, ${jsArg(entry.name)}, ${jsArg(moduleNodeLabel(node))}, ${jsArg(st.updateAvailable)})">Update to ${escapeHtml(st.updateAvailable)}</button>` : ''}
          ${c.active || (c.source === 'system' && byHand) ? '' : `<button type="button" class="btn btn-secondary btn-sm" ${off} onclick="${act('use', target, shown)}">${working('use', target, 'Use', 'Switching…')}</button>`}
          ${keep ? '' : `<button type="button" class="btn btn-secondary btn-sm modules-uninstall-btn" ${off} onclick="${act('remove', target, shown)}">${working('remove', target, 'Remove', 'Removing…')}</button>`}
        </div>
      </li>`;
  });
  // A copy the panel did not install and no package owns, such as rustup or nvm.
  if (st.installed && !copies.some((c) => c.active)) {
    installedRows.unshift(`
      <li class="module-version-row is-active">
        <div class="module-version-info">
          <strong class="module-version-number">${escapeHtml(shortVersion(st.version))}</strong>
          <span class="module-version-note"><b>In use</b> &middot; Installed by hand: ${escapeHtml(st.binaryPath || '')}</span>
        </div>
      </li>`);
  }

  const releases = Array.isArray(modulesData?.releases?.[moduleId]) ? modulesData.releases[moduleId] : [];
  const have = new Set(copies.filter((c) => c.source === 'panel').map((c) => c.version));
  const box = (number, note, button) => `<li class="module-version-box"><strong class="module-version-number">${number}</strong><span class="module-version-note">${note}</span>${button}</li>`;
  const availableRows = releases.filter((r) => !have.has(r.version)).map((r) => box(
    escapeHtml(r.version),
    r.version === st.latestRelease ? '<b>Recommended</b>' : [r.lts ? 'Long-term support' : '', r.released ? escapeHtml(formatRelease(r.released)) : ''].filter(Boolean)[0] || '&nbsp;',
    `<button type="button" class="btn btn-secondary btn-sm" ${off} title="${r.released ? `Released ${escapeHtml(r.released)}` : ''}" onclick="${act('install', r.version, r.version)}">${working('install', r.version, 'Install', 'Installing…')}</button>`,
  ));
  if (!st.installed) {
    availableRows.push(box(
      'System',
      'This server\'s packages',
      `<button type="button" class="btn btn-secondary btn-sm" ${off} onclick="window.installNodeModules(${nodeId}, [${jsArg(moduleId)}], ${jsArg(`Install ${entry.name}`)})">${activeInstalls.has(`node:${nodeId}:${moduleId}`) ? 'Installing…' : 'Install'}</button>`,
    ));
  }

  setHtmlIfChanged(body, `
    <h4 class="module-versions-heading">On this server</h4>
    ${installedRows.length ? `<ul class="module-versions-list">${installedRows.join('')}</ul>` : '<p class="module-versions-empty">Not installed yet.</p>'}
    <h4 class="module-versions-heading">You can install</h4>
    ${availableRows.length ? `<ul class="module-versions-grid">${availableRows.join('')}</ul>` : `<p class="module-versions-empty">${releases.length ? 'Every current version is installed.' : 'The version list has not been read yet. Click Rescan on the server.'}</p>`}
    <p class="module-versions-empty">${engine
    ? 'New databases use the chosen version. Existing ones keep a version that can read their data, and a version that is still needed can\'t be removed.'
    : 'Running apps keep their version until they restart. Old versions stay until you remove them.'}${COMPILED.includes(moduleId) ? ' This module is compiled on the server, which can take several minutes.' : ''}</p>`);
}

const VERSION_EXAMPLES = {
  node: '20.18.1', java: '21.0.3', go: '1.22.5', rust: '1.89.0', dotnet: '8.0.404', python: '3.12.4', ruby: '3.3.5',
  php: '8.3.10', git: '2.47.1', unrar: '7.1.6', mariadb: '11.4.4', redis: '7.2.4', postgres: '16',
};

// Installs the version typed under "Install another version", or switches to it when it is here.
export function installOtherVersion() {
  const input = document.getElementById('module-version-input');
  if (!versionsTarget || !input) return;
  const { nodeId, moduleId } = versionsTarget;
  const version = input.value.trim().replace(/^v/i, '');
  if (!/^\d+(\.\d+)*$/.test(version)) {
    toast(`Enter a version number such as ${VERSION_EXAMPLES[moduleId] || '1.2.3'}`, 'error');
    input.focus();
    return;
  }
  const node = (modulesData?.nodes || []).find((n) => Number(n.nodeId) === nodeId);
  const copies = (node?.modules || []).find((m) => m.id === moduleId)?.copies || [];
  const here = copies.find((c) => c.source === 'panel' && c.version === version);
  if (here?.active) {
    toast(`${version} is already in use`, 'info');
    return;
  }
  void changeModuleVersion(nodeId, moduleId, version, here ? 'use' : 'install');
}

export async function changeModuleVersion(nodeId, moduleId, version, action, shown = version) {
  const key = `version:${nodeId}:${moduleId}:${action}:${version}`;
  if (isChangingVersion(nodeId, moduleId)) return;
  const node = (modulesData?.nodes || []).find((n) => Number(n.nodeId) === Number(nodeId));
  const st = (node?.modules || []).find((m) => m.id === moduleId);
  const name = shortName((modulesData?.catalog || []).find((c) => c.id === moduleId) || { name: moduleId });
  const host = node ? moduleNodeLabel(node) : `Server ${nodeId}`;
  const copies = st?.copies || [];
  const removing = copies.find((c) => (c.source === 'panel' ? c.version : c.source) === version);
  const last = copies.length < 2;
  const engine = ENGINES.includes(moduleId);
  const use = engine ? 'for new databases' : 'for new starts and deployments';
  const kept = engine ? ' Existing databases stay on their version.' : '';
  const compiled = COMPILED.includes(moduleId) ? ' It is compiled on the server, which can take several minutes and some processor time.' : '';
  const now = copies.find((c) => c.active)?.version || (st?.installed ? shortVersion(st.version) : '');
  const packages = PACKAGES_PER_LINE[moduleId] && now && versionLine(now) !== versionLine(shown)
    ? ` Deploy your ${PACKAGES_PER_LINE[moduleId]} apps again afterwards: their packages were installed for ${versionLine(now)} and are not found by ${versionLine(shown)}.` : '';
  const listed = (modulesData?.releases?.[moduleId] || []).some((r) => r.version === version || (moduleId === 'postgres' && r.line === version));
  const texts = {
    install: {
      title: `Install ${name} ${shown}?`,
      message: `Install ${name} ${shown} on ${host} and use it ${use}? ${st?.installed ? 'The version you have now stays installed, and you can switch back.' : 'You can remove it at any time.'}${kept}${packages}${compiled}${listed ? '' : ' It is not on the list of current releases, so it may no longer get security fixes.'}`,
      confirmText: 'Install',
    },
    use: {
      title: `Use ${name} ${shown}?`,
      message: `Use ${name} ${shown} on ${host} ${use}?${engine ? kept : ` Running apps change when they restart.${packages}`}`,
      confirmText: 'Use this version',
    },
    remove: version === 'manual' ? {
      title: `Remove rustup and ${name} ${shown}?`,
      message: `This runs rustup's own uninstaller on ${host}. It deletes every Rust version rustup installed and its .cargo folder, with the tools and settings in it. This cannot be undone.${last ? ' It is the only Rust here: apps that need it will stop working.' : ' The other Rust versions in this list stay.'}`,
      confirmText: 'Remove rustup',
      danger: true,
    } : {
      title: `Remove ${name} ${shown}?`,
      message: `Remove ${name} ${shown} from ${host}? ${
        engine ? 'This is refused while a database still needs it.'
          : removing?.active && last ? 'It is the only version here: apps that need it will stop working.'
          : removing?.active ? 'It is in use now. Another installed version takes over, and running apps should be restarted.'
            : 'Apps still running on it should be restarted first.'}`,
      confirmText: 'Remove',
      danger: true,
    },
  };
  if (!(await showConfirmDialog(texts[action]))) return;

  setInstallBusy(key, true);
  showNewRun();
  renderModulesView();
  renderVersionsModal();
  try {
    const res = await apiLong(`/api/cluster/nodes/${nodeId}/modules/version`, {
      method: 'POST',
      body: { moduleId, version, action },
      timeoutMs: 3600000,
    });
    const message = res?.results?.[0]?.message || '';
    toast(res?.ok ? `${name}: ${message}` : message || `Could not change ${name}`, res?.ok ? 'success' : 'error');
    await loadModulesView(true);
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    setInstallBusy(key, false);
    await loadRuns().catch(() => {});
    renderModulesView();
    renderVersionsModal();
  }
}

export function renderModulesView() {
  renderUpdatesBadge();
  const data = modulesData;
  const wrap = document.getElementById('modules-matrix-container');
  if (!wrap) return;

  if (!data) {
    setHtmlIfChanged(wrap, '<p class="card pad page-note">Looking for modules on your servers</p>');
    return;
  }

  const catalog = Array.isArray(data.catalog) ? data.catalog : [];
  const nodes = Array.isArray(data.nodes) ? data.nodes : [];
  const isMainAdmin = Boolean(state.user?.isAdmin);
  const addBtn = document.getElementById('modules-add-btn');
  if (addBtn) addBtn.style.display = isMainAdmin ? '' : 'none';

  if (!nodes.length) {
    setHtmlIfChanged(wrap, '<p class="card pad page-note">No servers yet.</p>');
    return;
  }

  const nodeCardsHtml = nodes
    .map((n) => {
      const isReachable = isNodeReachable(n);
      const label = moduleNodeLabel(n);
      const scanBusy = activeInstalls.has(`refresh:${n.nodeId}`);

      const tile = (entry) => {
          const st = (n.modules || []).find((m) => m.id === entry.id) || { installed: false, version: '' };
          const busy = activeInstalls.has(`node:${n.nodeId}:${entry.id}`);
          let action = '';
          if (st.installed) {
            action = `
              ${isMainAdmin && isReachable && st.versionChoices ? `
                <button type="button" class="btn btn-secondary btn-sm modules-versions-btn"
                  onclick="window.openModuleVersions(${n.nodeId}, ${jsArg(entry.id)})">${isChangingVersion(n.nodeId, entry.id) ? 'Working…' : 'Versions'}</button>` : isMainAdmin && isReachable ? `
                <button type="button" class="btn btn-secondary btn-sm modules-uninstall-btn" ${busy ? 'disabled' : ''}
                  onclick="window.uninstallNodeModules(${n.nodeId}, ${jsArg(entry.id)}, ${jsArg(entry.name)}, ${jsArg(label)})">
                  ${busy ? 'Removing…' : 'Remove'}
                </button>` : ''}
            `;
          } else if (isMainAdmin && isReachable) {
            action = `
              <button type="button" class="btn btn-secondary btn-sm" ${busy ? 'disabled' : ''}
                onclick="${st.versionChoices
    ? `window.openModuleVersions(${n.nodeId}, ${jsArg(entry.id)})`
    : `window.installNodeModules(${n.nodeId}, [${jsArg(entry.id)}], ${jsArg(`Install ${entry.name} on ${label}`)})`}">
                ${busy || isChangingVersion(n.nodeId, entry.id) ? 'Installing…' : 'Install'}
              </button>`;
          } else {
            action = '';
          }
          const isCustom = entry.category === 'custom';
          const update = updatePill(n, entry, st, label, isMainAdmin);
          const tileName = shortName(entry);
          const look = moduleLook(entry);
          return `
            <div class="modules-tile${st.installed ? ' is-installed' : ''}" style="--tone:${look.tone}" title="${escapeHtml(entry.description || entry.name)}">
              <div class="modules-tile-top">
                ${look.mark}
                <span class="modules-tile-name"><strong>${escapeHtml(tileName)}</strong>${update || latestLine(n, st) || '<div class="modules-latest">&nbsp;</div>'}</span>
                ${isCustom ? `<span class="modules-custom-tag">Custom</span>${isMainAdmin ? `<button type="button" class="modules-edit-btn" title="Edit ${escapeHtml(entry.name)}" aria-label="Edit ${escapeHtml(entry.name)}" onclick="window.openCustomModuleEditor(${jsArg(entry.id)})"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg></button>` : ''}` : ''}
              </div>
              <div class="modules-tile-status">
                ${st.installed ? `<span class="module-version" title="${escapeHtml(st.version || '')}">${escapeHtml(shortVersion(st.version))}</span>` : ''}
                ${action || (st.installed ? '' : '<span class="modules-latest">Not installed</span>')}
              </div>
            </div>
          `;
      };
      const groups = MODULE_GROUPS.map(([title, has]) => {
        const list = catalog.filter(has);
        return list.length ? `<h3 class="modules-group">${title}</h3><div class="modules-node-grid">${list.map(tile).join('')}</div>` : '';
      }).join('');

      return `
        <section class="card modules-node-card">
          <div class="modules-node-header">
            <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
              <span class="status-dot ${isReachable ? 'online' : 'offline'}"></span>
              <strong>${escapeHtml(label)}</strong>
              <span class="modules-node-meta" style="font-family:var(--font-mono);">${escapeHtml(n.os || '?')}/${escapeHtml(n.arch || '?')}</span>
              <span class="modules-node-meta">${updateSummary(n)}</span>
            </div>
            ${isReachable ? `
              <button type="button" class="btn btn-secondary btn-sm" ${scanBusy ? 'disabled' : ''}
                onclick="window.refreshNodeModules(${n.nodeId}, ${jsArg(label)})">${scanBusy ? '...' : 'Rescan'}</button>
            ` : '<span class="badge badge-danger" style="font-size:10px;">Offline</span>'}
          </div>
          ${groups}
        </section>
      `;
    })
    .join('');

  setHtmlIfChanged(wrap, `<div class="modules-fleet-list">${nodeCardsHtml}</div>`);
}

// "2 updates available · checked 3h ago"
function updateSummary(n) {
  const count = updatesOn(n);
  const checked = Math.min(...[n.updatesCheckedAt, modulesData?.releasesCheckedAt].map((t) => Number(t) || 0));
  const found = count ? `<strong class="modules-updates-found">${count} update${count === 1 ? '' : 's'} available</strong>` : (checked ? 'No updates to install' : '');
  const when = checked ? `checked ${escapeHtml(formatRelativeTime(checked))}` : 'first version check is still to come';
  return [found, when].filter(Boolean).join(' · ');
}

// ---------------------------------------------------------------------------
// Install logs: kept on the server, followed live while a run goes on
// ---------------------------------------------------------------------------
const RUNS_SHOWN = 10;
const RUN_BADGES = { running: ['badge-info', 'Running'], done: ['badge-success', 'Done'], failed: ['badge-danger', 'Failed'], interrupted: ['badge-warning', 'Interrupted'] };
let runs = [];
let allRunsShown = false;
// What is open: run id -> { next: where the next part starts, text }.
const openRuns = new Map();
let following = null;

const isRunGoing = (nodeId, moduleId) => runs.some((r) => r.status === 'running' && Number(r.nodeId) === Number(nodeId)
  && r.moduleIds.some((id) => id.split('@')[0] === moduleId));

function runTook(r) {
  const s = Math.max(0, Math.round(((r.finishedAt || Date.now()) - r.startedAt) / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

async function loadRuns() {
  if (!state.user?.isAdmin) return;
  const before = new Set(runs.filter((r) => r.status === 'running').map((r) => r.id));
  const list = (await api('/api/cluster/modules/logs', { noCache: true }))?.runs;
  if (!Array.isArray(list)) return;
  const known = new Set(runs.map((r) => r.id));
  const first = !runs.length;
  runs = list;
  for (const r of runs) {
    // A run opens by itself when it starts, or when the page is opened while it goes on.
    if (r.status === 'running' && (first || !known.has(r.id)) && !openRuns.has(r.id)) openRuns.set(r.id, { next: 0, text: '' });
  }
  renderRuns();
  // The last lines of a run that just ended.
  for (const id of before) {
    if (openRuns.has(id) && runs.find((r) => r.id === id)?.status !== 'running') void readRun(id).catch(() => {});
  }
  if (runs.some((r) => r.status === 'running')) follow();
  return [...before].some((id) => runs.find((r) => r.id === id)?.status !== 'running');
}

function renderRuns() {
  const card = document.getElementById('modules-install-log-card');
  const list = document.getElementById('module-runs');
  if (!card || !list) return;
  card.style.display = runs.length && state.user?.isAdmin ? '' : 'none';
  const shown = allRunsShown ? runs : runs.slice(0, RUNS_SHOWN);
  const rows = shown.map((r) => {
    let row = list.querySelector(`[data-run="${CSS.escape(r.id)}"]`);
    if (!row) {
      row = document.createElement('li');
      row.className = 'module-run';
      row.dataset.run = r.id;
      row.innerHTML = '<button type="button" class="module-run-head"></button>';
    }
    const [badge, word] = RUN_BADGES[r.status] || ['', r.status];
    const head = row.firstElementChild;
    const node = moduleNodeLabel({ nodeId: r.nodeId, name: r.nodeName });
    setHtmlIfChanged(head, `<span class="badge ${badge}">${escapeHtml(word)}</span>
      <span class="module-run-title">${escapeHtml(r.title)}</span>
      <span class="module-run-meta">on ${escapeHtml(node)} by ${escapeHtml(r.actor)}</span>
      <span class="module-run-meta" title="${escapeHtml(new Date(r.startedAt).toLocaleString())}">${escapeHtml(formatRelativeTime(r.startedAt))} · ${r.status === 'interrupted' ? 'the panel stopped' : runTook(r)}</span>`);
    const open = openRuns.has(r.id);
    head.setAttribute('aria-expanded', String(open));
    let body = row.querySelector('.module-run-body');
    if (open && !body) {
      body = document.createElement('div');
      body.className = 'module-run-body';
      body.innerHTML = `<pre tabindex="0"></pre><a class="btn btn-secondary btn-sm" href="/api/cluster/modules/logs/${encodeURIComponent(r.id)}?download=1" download>Download full log</a>`;
      body.firstElementChild.textContent = openRuns.get(r.id).text;
      row.append(body);
    } else if (!open && body) {
      body.remove();
    }
    return row;
  });
  // Rows that are already in place are not touched, so a selection or scroll position survives.
  rows.forEach((row, i) => { if (list.children[i] !== row) list.insertBefore(row, list.children[i] || null); });
  while (list.children.length > rows.length) list.lastElementChild.remove();
  const more = document.getElementById('module-runs-more');
  if (more) more.style.display = runs.length > shown.length ? '' : 'none';
}

/** Reads what was added to an open log. Returns whether its run still goes on. */
async function readRun(id) {
  const log = openRuns.get(id);
  if (!log) return true;
  // A part that is being read now may have been asked for before the last lines were written.
  if (log.reading) { log.again = true; return true; }
  log.reading = true;
  try {
    const part = await api(`/api/cluster/modules/logs/${encodeURIComponent(id)}?from=${log.next}`, { noCache: true });
    const cut = part.skipped ? '[Earlier output is left out here. Download the full log to see it.]\n' : '';
    log.next = part.next;
    if (part.text || cut) {
      const pre = document.querySelector(`[data-run="${CSS.escape(id)}"] pre`);
      // Follow the end, unless someone scrolled up to read.
      const atEnd = !pre || pre.scrollHeight - pre.scrollTop - pre.clientHeight < 40;
      log.text += cut + part.text;
      if (pre) {
        pre.append(cut + part.text);
        if (atEnd) pre.scrollTop = pre.scrollHeight;
      }
    }
    return part.running;
  } finally {
    log.reading = false;
    if (log.again) {
      log.again = false;
      void readRun(id).catch(() => {});
    }
  }
}

// One round per second while something runs and the page is in view.
function follow() {
  if (following) return;
  following = setTimeout(async () => {
    following = null;
    const going = runs.filter((r) => r.status === 'running');
    if (!going.length) return;
    const view = document.getElementById('view-modules');
    if (!document.hidden && view?.offsetParent !== null) {
      try {
        const still = await Promise.all(going.map((r) => (openRuns.has(r.id) ? readRun(r.id) : true)));
        renderRuns();
        // Closed runs are asked about less often, through the list.
        followRounds += 1;
        if (still.includes(false) || followRounds % 5 === 0) {
          if (await loadRuns()) await loadModulesView(true);
        }
      } catch (_) { /* the next round tries again */ }
    }
    if (runs.some((r) => r.status === 'running')) follow();
  }, 1000);
}
let followRounds = 0;

// A run that was just started shows up as soon as the server has written its first line.
function showNewRun() {
  setTimeout(() => void loadRuns().catch(() => {}), 500);
}

document.getElementById('module-runs')?.addEventListener('click', (e) => {
  const id = e.target.closest('.module-run-head')?.parentElement.dataset.run;
  if (!id) return;
  if (openRuns.has(id)) {
    openRuns.delete(id);
  } else {
    openRuns.set(id, { next: 0, text: '' });
    readRun(id).catch((err) => toast(`Could not read the log: ${err.message}`, 'error'));
  }
  renderRuns();
});
document.getElementById('module-runs-more')?.addEventListener('click', () => {
  allRunsShown = true;
  renderRuns();
});

// ---------------------------------------------------------------------------
// Custom modules (admins add tools the built-in list doesn't have)
// ---------------------------------------------------------------------------
const PKG_KEYS = ['apt', 'dnf', 'apk', 'pacman'];
const splitWords = (v) => String(v || '').split(/[\s,]+/).map((x) => x.trim()).filter(Boolean);

export function openCustomModuleEditor(id = '') {
  const defs = Array.isArray(modulesData?.customModules) ? modulesData.customModules : [];
  const def = id ? defs.find((d) => d.id === id) : null;
  const set = (elId, v) => { const el = document.getElementById(elId); if (el) el.value = v || ''; };
  set('cm-id', def?.id);
  set('cm-name', def?.name);
  set('cm-command', def?.command);
  set('cm-version', (def?.versionArgs || []).join(' '));
  set('cm-desc', def?.description);
  PKG_KEYS.forEach((k) => set(`cm-pkg-${k}`, ((def?.packages || {})[k] || []).join(' ')));
  const title = document.getElementById('custom-module-title');
  if (title) title.textContent = def ? `Edit ${def.name}` : 'Add module';
  const del = document.getElementById('cm-delete');
  if (del) del.style.display = def ? '' : 'none';
  openModal('modal-custom-module');
  setTimeout(() => document.getElementById('cm-name')?.focus(), 60);
}

document.getElementById('cm-save')?.addEventListener('click', async () => {
  const val = (elId) => document.getElementById(elId)?.value || '';
  const packages = {};
  PKG_KEYS.forEach((k) => {
    const words = splitWords(val(`cm-pkg-${k}`));
    if (words.length) packages[k] = words;
  });
  const body = {
    id: val('cm-id'),
    name: val('cm-name').trim(),
    command: val('cm-command').trim(),
    versionArgs: splitWords(val('cm-version')),
    description: val('cm-desc').trim(),
    packages,
  };
  if (!body.name || !body.command) {
    toast('Enter a name and a check command.', 'warning');
    return;
  }
  if (!Object.keys(packages).length) {
    toast('Add package names for at least one package manager.', 'warning');
    return;
  }
  const btn = document.getElementById('cm-save');
  if (btn) btn.disabled = true;
  try {
    const saved = await api('/api/cluster/custom-modules', { method: 'POST', body });
    closeModal('modal-custom-module');
    toast(`${saved.name} added to the module list. Install it on any VPS.`, 'success');
    await loadModulesView(true);
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    if (btn) btn.disabled = false;
  }
});

document.getElementById('cm-delete')?.addEventListener('click', async () => {
  const id = document.getElementById('cm-id')?.value;
  const name = document.getElementById('cm-name')?.value || 'this module';
  if (!id) return;
  const ok = await showConfirmDialog({
    title: 'Remove custom module',
    message: `Remove ${name} from the module list? Servers that already installed it keep it; remove it there first if you want it gone.`,
    confirmText: 'Remove from list',
    danger: true,
  });
  if (!ok) return;
  try {
    await api(`/api/cluster/custom-modules/${encodeURIComponent(id)}`, { method: 'DELETE' });
    closeModal('modal-custom-module');
    toast(`${name} removed from the list.`, 'success');
    await loadModulesView(true);
  } catch (err) {
    toast(err.message, 'error');
  }
});

window.openCustomModuleEditor = openCustomModuleEditor;
window.loadModulesView = loadModulesView;
window.refreshNodeModules = refreshNodeModules;
window.installNodeModules = installNodeModules;
window.uninstallNodeModules = uninstallNodeModules;
window.updateNodeModule = updateNodeModule;
window.openModuleVersions = openModuleVersions;
window.installOtherVersion = installOtherVersion;
window.changeModuleVersion = changeModuleVersion;
