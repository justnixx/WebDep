/**
 * "Game Server" preset in the New Service dialog: a searchable grid of the games in games.js.
 * Picking one fills the service form (name, port, access, memory limit, install and start
 * commands) and shows the game's settings, which rebuild the commands as they change.
 */

import { state, escapeHtml } from './state.js';
import { GAMES, GAME_CATEGORIES, buildGame, supportsArch, gameMarkHtml } from './games.js';
import { icon } from './icons.js';

const byId = (id) => document.getElementById(id);
let category = 'All';
let current = null;
// Names the other presets fill in: replaced when a game is picked, unlike a name typed by hand.
const PRESET_NAMES = new Set(['', 'Lavalink', 'Node.js Service', 'Python Service', 'Queue Worker']);

function nodeArch() {
  const nodes = Array.isArray(state.nodes) ? state.nodes : [];
  const chosen = byId('service-node-id')?.value;
  const node = nodes.find((n) => String(n.id) === String(chosen)) || nodes.find((n) => n.isLocal);
  return { arch: node?.capabilities?.arch || '', os: node?.capabilities?.os || '', name: node?.displayName || node?.name || 'this server' };
}

function cardHtml(g) {
  const { arch } = nodeArch();
  const fits = supportsArch(g, arch);
  return `<button type="button" class="game-card${current?.id === g.id ? ' active' : ''}${fits ? '' : ' unsupported'}" role="option"
      title="${escapeHtml(g.blurb)}${fits ? '' : ' Not for this CPU.'}"
      aria-selected="${current?.id === g.id}" data-game="${escapeHtml(g.id)}">
    <span class="game-card-head"><span class="game-card-icon">${gameMarkHtml(g, 26)}</span><span class="game-card-name">${escapeHtml(g.name)}</span></span>
    <span class="game-card-blurb">${escapeHtml(g.blurb)}</span>
    <span class="game-card-tags">
      <span>${escapeHtml(g.protocol)} ${g.port}</span>
      ${fits ? '' : '<span class="game-tag-warn">Not for this CPU</span>'}
    </span>
  </button>`;
}

function renderGrid() {
  const grid = byId('service-game-grid');
  const cats = byId('service-game-cats');
  if (!grid || !cats) return;
  cats.innerHTML = GAME_CATEGORIES.map((c) => `<button type="button" class="preset-chip${c === category ? ' active' : ''}" role="tab"
      aria-selected="${c === category}" data-game-cat="${escapeHtml(c)}">${escapeHtml(c)}</button>`).join('');
  const q = (byId('service-game-search')?.value || '').trim().toLowerCase();
  const list = GAMES.filter((g) => (category === 'All' || g.category === category)
    && (!q || `${g.name} ${g.blurb} ${g.category}`.toLowerCase().includes(q)));
  const { arch } = nodeArch();
  grid.innerHTML = list.length
    ? list.map((g) => cardHtml(g)).join('') + (list.some((g) => !supportsArch(g, arch)) ? '<p class="game-note">Faded games have no version for the CPU of the chosen server.</p>' : '')
    : '<p class="game-empty">No game matches that search.</p>';
}

function varField(v) {
  const id = `game-var-${v.key}`;
  if (v.type === 'checkbox') {
    return `<label class="game-var game-var--check" for="${id}"><input type="checkbox" id="${id}" data-game-var="${v.key}"${v.required ? ' required' : ''}> <span>${escapeHtml(v.label)}</span></label>`;
  }
  const type = v.type === 'password' ? 'password' : v.type === 'number' ? 'number' : 'text';
  return `<div class="game-var"><label class="form-label" for="${id}">${escapeHtml(v.label)}${v.required ? ' *' : ''}</label>
    <input type="${type}" id="${id}" class="form-control" data-game-var="${v.key}" value="${escapeHtml(v.default ?? '')}"
      ${v.required ? 'required' : ''} autocomplete="${type === 'password' ? 'new-password' : 'off'}">
    ${v.hint ? `<small class="game-var-hint">${escapeHtml(v.hint)}</small>` : ''}</div>`;
}

function readVars() {
  const out = {};
  document.querySelectorAll('#service-game-vars [data-game-var]').forEach((el) => {
    out[el.dataset.gameVar] = el.type === 'checkbox' ? el.checked : el.value;
  });
  return out;
}

/** Rebuilds the install/start commands from the current settings. */
function rebuild() {
  if (!current) return;
  const built = buildGame(current, readVars());
  const install = byId('service-install-cmd');
  const start = byId('service-start-cmd');
  if (install) install.value = built.install;
  if (start) start.value = built.start;
}

function checkArch() {
  const warn = byId('service-game-warn');
  if (!warn || !current) return;
  const { arch, os, name } = nodeArch();
  const problems = [];
  if (!supportsArch(current, arch)) {
    problems.push(`${current.name} has no build for ${arch} CPUs, so it can't run on ${name}. Pick an ${current.arch.join(' or ')} server.`);
  }
  if (os && os !== 'linux') problems.push(`Game servers run on Linux nodes; ${name} reports ${os}.`);
  warn.textContent = problems.join(' ');
  warn.style.display = problems.length ? '' : 'none';
}

function selectGame(id) {
  const game = GAMES.find((g) => g.id === id);
  if (!game) return;
  const previous = current;
  current = game;

  const nameEl = byId('service-name');
  if (nameEl && (PRESET_NAMES.has(nameEl.value) || nameEl.value === previous?.name)) {
    nameEl.value = game.name;
    nameEl.dispatchEvent(new Event('input'));
  }
  window.setServiceSourceMode?.('manual');
  // Ask the panel, like every other preset: a free port from the node's port pool when it has
  // one, otherwise the game's usual port (or the next free one after it).
  if (!byId('service-form-id')?.value) void window.refreshSuggestedPort?.('service-port', 'service-node-id', game.port);
  const access = byId('service-access-mode');
  if (access) {
    access.value = 'public';
    window.toggleDatabaseAccessIpFields?.('service-access-mode', 'service-allowed-ips-wrap');
  }

  byId('service-game-panel').style.display = '';
  byId('service-game-title').innerHTML = `${gameMarkHtml(game, 22)} <span>${escapeHtml(game.name)}</span>`;
  byId('service-game-meta').textContent = `${game.protocol} port ${game.port} · ${game.runtime} · ${game.ramMb >= 1024 ? `${game.ramMb / 1024} GB` : `${game.ramMb} MB`} RAM recommended`;
  byId('service-game-note').textContent = game.note || '';
  byId('service-game-vars').innerHTML = game.vars.map((v) => varField(v)).join('');
  rebuild();
  checkArch();
  renderGrid();
}

/** The catalog entry picked in the dialog, or null. */
export function selectedGame() {
  return current;
}

/** Base for the suggested port: the picked game's usual port, else the services default. */
export function suggestedPortBase() {
  return current ? current.port : 8000;
}

export function showGamePicker() {
  byId('service-game-picker').style.display = '';
  // Drop the previous preset's commands: nothing can be created until a game is picked.
  if (!current) {
    for (const id of ['service-install-cmd', 'service-build-cmd', 'service-start-cmd']) {
      const el = byId(id);
      if (el) el.value = '';
    }
    const nameEl = byId('service-name');
    if (nameEl && PRESET_NAMES.has(nameEl.value)) {
      nameEl.value = '';
      nameEl.dispatchEvent(new Event('input'));
    }
  }
  renderGrid();
}

/** Leaves game mode: other presets and the edit dialog never show the catalog. */
export function hideGamePicker() {
  current = null;
  const picker = byId('service-game-picker');
  const panel = byId('service-game-panel');
  if (picker) picker.style.display = 'none';
  if (panel) panel.style.display = 'none';
  const vars = byId('service-game-vars');
  if (vars) vars.innerHTML = '';
}

byId('service-game-grid')?.addEventListener('click', (e) => {
  const card = e.target.closest('[data-game]');
  if (card) selectGame(card.dataset.game);
});
byId('service-game-cats')?.addEventListener('click', (e) => {
  const chip = e.target.closest('[data-game-cat]');
  if (!chip) return;
  category = chip.dataset.gameCat;
  renderGrid();
});
byId('service-game-search')?.addEventListener('input', renderGrid);
byId('service-game-vars')?.addEventListener('input', rebuild);
byId('service-game-vars')?.addEventListener('change', rebuild);
byId('service-node-id')?.addEventListener('change', () => {
  checkArch();
  if (byId('service-game-picker')?.style.display !== 'none') renderGrid();
});
