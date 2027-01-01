/**
 * WebDep Predefined Platform Theme Manager (17 Curated Presets)
 * Instant client-side application + localStorage caching + platform default sync.
 */

import { state, escapeHtml } from './state.js';
import { api, toast } from './api.js';

export const THEME_STORAGE_KEY = 'webdep.theme';
// Set while this browser shows the panel's default instead of a theme its user picked.
const FOLLOWS_PANEL_KEY = 'webdep.themeFollowsPanel';
export const DEFAULT_THEME_ID = 'midnight-ink';

// [id, name, category, [canvas, sidebar, card, accent, text]]; the browser bar uses the canvas colour.
const THEME_ROWS = [
  ['midnight-ink', 'Midnight Ink', 'Dark • Cobalt', ['#0b101d', '#070b14', '#111829', '#4f8ef7', '#eef1f7']],
  ['obsidian-carbon', 'Obsidian Carbon', 'OLED • Cyan', ['#090a0d', '#050608', '#111318', '#38bdf8', '#f1f5f9']],
  ['nordic-frost', 'Nordic Frost', 'Dark • Glacier', ['#1a1f29', '#131720', '#222836', '#88c0d0', '#eceff4']],
  ['emerald-terminal', 'Emerald Terminal', 'Dark • Mint', ['#08110e', '#050b09', '#0e1c17', '#34d399', '#ecfdf5']],
  ['catppuccin-mocha', 'Catppuccin Mocha', 'Dark • Mocha', ['#181825', '#11111b', '#1e1e2e', '#89b4fa', '#cdd6f4']],
  ['tokyo-dusk', 'Tokyo Dusk', 'Dark • Indigo', ['#131521', '#0d0f18', '#1a1d2d', '#7aa2f7', '#c0caf5']],
  ['gruvbox-warm', 'Gruvbox Warm', 'Dark • Amber', ['#1b1917', '#141210', '#24211e', '#e09f3e', '#ebdbb2']],
  ['crimson-ember', 'Crimson Ember', 'Dark • Rose', ['#120c0e', '#0b0708', '#1b1215', '#fb7185', '#f8eff1']],
  ['daylight-crisp', 'Daylight Crisp', 'Light • Sapphire', ['#f3f6fb', '#e9eef6', '#ffffff', '#2563eb', '#0f172a']],
  ['paper-espresso', 'Paper Pine', 'Light • Forest', ['#f4f1ea', '#eae5da', '#fcfbf7', '#15803d', '#1c1917']],
  ['sage-mist', 'Sage Mist', 'Dark • Soft Sage', ['#1b201d', '#161a17', '#222925', '#8fb39b', '#d6ddd7']],
  ['lavender-dusk', 'Lavender Dusk', 'Dark • Soft Violet', ['#1c1b22', '#17161c', '#24232c', '#a99bd6', '#dcd9e6']],
  ['harbor-slate', 'Harbor Slate', 'Dark • Soft Teal', ['#192127', '#141b20', '#202a31', '#7fb4bf', '#d3dee3']],
  ['cocoa-ember', 'Cocoa Ember', 'Dark • Soft Amber', ['#1f1b18', '#191613', '#28231f', '#d1a774', '#e3dbd2']],
  ['soft-linen', 'Soft Linen', 'Light • Dimmed', ['#e7e2d8', '#ddd7cb', '#efebe3', '#4f7f7a', '#38342f']],
  ['comic-book', 'Comic Book', 'Light • Ink & Halftone', ['#f2e6c9', '#ffd21f', '#fffaf0', '#1557c0', '#17120f']],
  ['mission-control', 'Mission Control', 'Dark • Flight Console', ['#161c1a', '#33423d', '#2b3733', '#7cc7e8', '#f4ead0']],
];

export const PLATFORM_THEMES = THEME_ROWS.map(([id, name, category, [canvas, sidebar, card, accent, text]]) => ({
  id,
  name,
  category,
  metaColor: canvas,
  preview: { canvas, sidebar, card, accent, text },
}));

export function resolveTheme(themeId) {
  const clean = String(themeId || '').trim().toLowerCase();
  return PLATFORM_THEMES.find((t) => t.id === clean) || PLATFORM_THEMES[0];
}

export function getActiveThemeId() {
  const fromDom = document.documentElement.dataset.theme;
  if (fromDom) return resolveTheme(fromDom).id;
  try {
    const stored = localStorage.getItem(THEME_STORAGE_KEY);
    if (stored) return resolveTheme(stored).id;
  } catch (_) {}
  return DEFAULT_THEME_ID;
}

export function applyTheme(themeId, persistLocal = true) {
  const theme = resolveTheme(themeId);
  document.documentElement.dataset.theme = theme.id;

  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', theme.metaColor);

  if (persistLocal) {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme.id);
    } catch (_) {}
  }
  updateThemePickerUI(theme.id);
  return theme;
}

/** True when nobody picked a theme in this browser, so it shows whatever the panel default is. */
export function followsPanelTheme() {
  try {
    return localStorage.getItem(FOLLOWS_PANEL_KEY) === '1' || !localStorage.getItem(THEME_STORAGE_KEY);
  } catch (_) {
    return true;
  }
}

function setFollowsPanel(follows) {
  try {
    if (follows) localStorage.setItem(FOLLOWS_PANEL_KEY, '1');
    else localStorage.removeItem(FOLLOWS_PANEL_KEY);
  } catch (_) {}
}

/** Records the panel's default theme and shows it unless this browser has its own choice. */
export function setPanelTheme(themeId) {
  state.platformTheme = resolveTheme(themeId).id;
  if (followsPanelTheme()) {
    setFollowsPanel(true);
    applyTheme(state.platformTheme);
  } else {
    updateThemePickerUI();
  }
}

export async function syncThemeFromServer() {
  try {
    const res = await fetch('/api/theme', { credentials: 'same-origin', cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    if (data && data.theme) setPanelTheme(data.theme);
  } catch (_) {}
}

/** My Account: a theme for this browser only. */
export function selectMyTheme(themeId) {
  setFollowsPanel(false);
  const theme = applyTheme(themeId);
  toast(`Your theme is now "${theme.name}"`, 'success');
}

function useDefaultTheme() {
  setFollowsPanel(true);
  const theme = applyTheme(state.platformTheme || DEFAULT_THEME_ID);
  toast(`Using the panel default, "${theme.name}"`, 'success');
}

/** Platform Settings: the default for everyone without their own choice. Shown here as well. */
export async function selectPlatformTheme(themeId) {
  const theme = resolveTheme(themeId);
  try {
    await api('/api/settings', { method: 'PUT', body: { panel_theme: theme.id } });
  } catch (err) {
    toast(`Could not save the default theme: ${err.message}`, 'error');
    return;
  }
  setFollowsPanel(true);
  setPanelTheme(theme.id);
  toast(`"${theme.name}" is now the panel default`, 'success');
}

function markActiveTheme(grid, activeId) {
  grid?.querySelectorAll('.theme-swatch-card').forEach((card) => {
    const isMatch = card.getAttribute('data-theme-id') === activeId;
    card.classList.toggle('active', isMatch);
    card.setAttribute('aria-pressed', isMatch ? 'true' : 'false');
  });
}

export function updateThemePickerUI(activeId = getActiveThemeId()) {
  const mine = resolveTheme(activeId);
  const panel = resolveTheme(state.platformTheme || DEFAULT_THEME_ID);
  const follows = followsPanelTheme();

  const badge = document.getElementById('settings-active-theme-badge');
  if (badge) badge.textContent = panel.name;
  const note = document.getElementById('account-theme-note');
  if (note) {
    note.textContent = follows
      ? `Using the panel default (${panel.name}). Pick a theme to use your own in this browser.`
      : `${mine.name}, only for you in this browser. The panel default is ${panel.name}.`;
  }
  const useDefault = document.getElementById('account-theme-default-btn');
  if (useDefault) useDefault.hidden = follows;

  markActiveTheme(document.getElementById('settings-theme-grid'), panel.id);
  markActiveTheme(document.getElementById('account-theme-grid'), mine.id);
}

function fillThemeGrid(gridId, onPick) {
  const grid = document.getElementById(gridId);
  if (!grid || grid.dataset.rendered) return;
  grid.innerHTML = PLATFORM_THEMES.map((t) => {
    const p = t.preview;
    return `
      <button type="button" class="theme-swatch-card" data-theme-id="${escapeHtml(t.id)}" aria-pressed="false">
        <span class="theme-thumb" style="background:${p.canvas};" aria-hidden="true">
          <span class="theme-thumb-side" style="background:${p.sidebar};"></span>
          <span class="theme-thumb-main">
            <span class="theme-thumb-title" style="background:${p.text};"></span>
            <span class="theme-thumb-card" style="background:${p.card};"><span style="background:${p.accent};"></span></span>
          </span>
        </span>
        <span class="theme-swatch-label">
          <span class="theme-swatch-text">
            <span class="theme-swatch-name">${escapeHtml(t.name)}</span>
            <span class="theme-swatch-kind">${escapeHtml(t.category)}</span>
          </span>
          <span class="theme-swatch-check" aria-hidden="true">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>
          </span>
        </span>
      </button>`;
  }).join('');
  grid.addEventListener('click', (e) => {
    const id = e.target.closest('.theme-swatch-card')?.getAttribute('data-theme-id');
    if (id) void onPick(id);
  });
  grid.dataset.rendered = 'true';
}

export function renderThemePicker() {
  fillThemeGrid('settings-theme-grid', selectPlatformTheme);
  fillThemeGrid('account-theme-grid', selectMyTheme);
  updateThemePickerUI();
}

document.getElementById('account-theme-default-btn')?.addEventListener('click', useDefaultTheme);

// Expose helpers for inline handlers if needed
window.selectPlatformTheme = selectPlatformTheme;
window.resetPlatformTheme = () => selectPlatformTheme(DEFAULT_THEME_ID);
