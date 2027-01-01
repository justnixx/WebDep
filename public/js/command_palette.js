/**
 * Search (Ctrl/Cmd+K): jump to an app, one of its sections, a page, an action or a theme.
 * Lists only what the signed-in user can open; the server still enforces every rule.
 */

import { state, escapeHtml, isGameServer } from './state.js';
import { canCreate, hasPower } from './permissions.js';
import { PLATFORM_THEMES, selectMyTheme } from './themes.js';
import { navigateTo, openWebsiteWorkspace, openDatabaseWorkspace } from './workspace.js';

const MAX_RESULTS = 40;
const APP_SECTIONS = [
  ['logs', 'Logs', ['logs']],
  ['files', 'Files', ['files', 'files_write']],
  ['env', 'Environment', ['env']],
  ['backups', 'Backups', ['backups']],
  ['app-settings', 'Settings', ['projects_manage', 'services_manage', 'domains']],
];

let dialog;
let input;
let list;
let shown = [];
let active = 0;

/** `deep` entries only appear once something is typed, so the first view stays short. */
function buildEntries() {
  const out = [];
  for (const p of state.projects || []) {
    const isService = p.project_kind === 'service';
    const kind = isGameServer(p) ? 'Game' : isService ? 'Service' : 'Website';
    out.push({ group: 'Apps', label: p.name, hint: kind, extra: (p.domains || []).join(' '), run: () => openWebsiteWorkspace(p.id) });
    for (const [tab, label, powers] of APP_SECTIONS) {
      if ((tab === 'env' && isService) || !powers.some((w) => hasPower(w, { projectId: p.id }))) continue;
      out.push({ group: 'App sections', label: `${p.name} › ${label}`, hint: kind, deep: true, run: () => openWebsiteWorkspace(p.id, tab) });
    }
  }
  for (const d of state.databases || []) {
    out.push({ group: 'Apps', label: d.name, hint: 'Database', run: () => openDatabaseWorkspace(d.id) });
  }

  if (canCreate('website')) out.push({ group: 'Actions', label: 'New website', hint: 'Create', run: () => window.openAddWebsiteModal?.() });
  if (canCreate('service')) out.push({ group: 'Actions', label: 'New service', hint: 'Create', run: () => window.openAddServiceModal?.() });
  if (canCreate('database')) out.push({ group: 'Actions', label: 'New database', hint: 'Create', run: () => window.openCreateDatabaseModal?.() });

  // The sidebar already knows which pages this user may open.
  document.querySelectorAll('.sidebar .nav-item[data-view]').forEach((item) => {
    if (item.hidden || item.style.display === 'none') return;
    const admin = Boolean(item.closest('#nav-group-admin'));
    const label = item.querySelector('span:not(.nav-badge)')?.textContent.trim();
    if (label) out.push({ group: 'Pages', label, hint: admin ? 'Admin' : '', run: () => navigateTo(item.dataset.view) });
  });
  out.push({ group: 'Pages', label: 'My Account', hint: 'Profile, security, theme', run: () => navigateTo('account') });

  for (const t of PLATFORM_THEMES) {
    out.push({ group: 'Themes', label: `Theme: ${t.name}`, hint: t.category, deep: true, run: () => selectMyTheme(t.id) });
  }
  return out;
}

function search(query) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const entries = buildEntries();
  if (!words.length) return entries.filter((e) => !e.deep).slice(0, MAX_RESULTS);
  return entries.filter((e) => {
    const text = `${e.label} ${e.hint} ${e.extra || ''}`.toLowerCase();
    return words.every((w) => text.includes(w));
  }).slice(0, MAX_RESULTS);
}

function setActive(index) {
  if (!shown.length) return;
  active = (index + shown.length) % shown.length;
  list.querySelectorAll('.cmdk-item').forEach((el, i) => {
    el.setAttribute('aria-selected', String(i === active));
    if (i === active) el.scrollIntoView({ block: 'nearest' });
  });
  input.setAttribute('aria-activedescendant', `cmdk-item-${active}`);
}

function render() {
  shown = search(input.value);
  let group = '';
  list.innerHTML = shown.map((e, i) => {
    const head = e.group === group ? '' : `<div class="cmdk-group" role="presentation">${escapeHtml(e.group)}</div>`;
    group = e.group;
    return `${head}<div class="cmdk-item" role="option" id="cmdk-item-${i}" data-index="${i}" aria-selected="false">
      <span class="cmdk-label">${escapeHtml(e.label)}</span><span class="cmdk-hint">${escapeHtml(e.hint || '')}</span></div>`;
  }).join('') || `<div class="cmdk-empty">Nothing matches "${escapeHtml(input.value.trim())}".</div>`;
  input.removeAttribute('aria-activedescendant');
  list.scrollTop = 0;
  setActive(0);
}

function runEntry(index) {
  const entry = shown[index];
  if (!entry) return;
  dialog.close();
  entry.run();
}

function createDialog() {
  dialog = document.createElement('dialog');
  dialog.className = 'cmdk';
  dialog.setAttribute('aria-label', 'Search');
  dialog.innerHTML = `
    <input type="text" class="cmdk-input" placeholder="Search apps, pages, actions" autocomplete="off" spellcheck="false"
      role="combobox" aria-expanded="true" aria-controls="cmdk-list" aria-label="Search apps, pages and actions">
    <div class="cmdk-list" id="cmdk-list" role="listbox" aria-label="Results"></div>
    <div class="cmdk-foot"><span><kbd>↑</kbd> <kbd>↓</kbd> move</span><span><kbd>Enter</kbd> open</span><span><kbd>Esc</kbd> close</span></div>`;
  document.body.append(dialog);
  input = dialog.querySelector('.cmdk-input');
  list = dialog.querySelector('.cmdk-list');

  input.addEventListener('input', render);
  dialog.addEventListener('keydown', (e) => {
    // Keep Escape from also closing a window underneath.
    e.stopPropagation();
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); dialog.close(); return; }
    if (e.isComposing) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive(active + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(active - 1); }
    else if (e.key === 'Enter') { e.preventDefault(); runEntry(active); }
  });
  list.addEventListener('click', (e) => {
    const item = e.target.closest('.cmdk-item');
    if (item) runEntry(Number(item.dataset.index));
  });
  // A click outside the box lands on the dialog element itself.
  dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });
}

export function openCommandPalette() {
  // Not while signed out, or while the panel is asking for a new password or 2FA.
  if (!state.user || !state.csrf || state.pendingMfaToken || document.querySelector('.acct-force-overlay:not([hidden])')) return;
  if (!dialog) createDialog();
  if (dialog.open) return;
  input.value = '';
  dialog.showModal();
  render();
  // Databases load on first use; add them to the results when they arrive.
  if (!state.databases?.length) {
    void Promise.resolve(window.loadDatabases?.()).then(() => { if (dialog.open && state.databases?.length) render(); }).catch(() => {});
  }
}

document.getElementById('command-palette-btn')?.addEventListener('click', openCommandPalette);
const isMac = /Mac|iPhone|iPad/.test(navigator.platform || '');
const hint = document.getElementById('command-palette-hint');
if (hint && isMac) hint.textContent = '⌘ K';
document.addEventListener('keydown', (e) => {
  if (!(isMac ? e.metaKey : e.ctrlKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'k') return;
  e.preventDefault();
  openCommandPalette();
});
