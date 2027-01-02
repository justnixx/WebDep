/**
 * Card colours. Every card takes its colour from its own logo, and no two cards share one:
 * a second Next.js app gets a neighbouring colour. Also the "colour strength" setting, which each
 * browser keeps for itself.
 */

import { gameForType } from './games.js';
import { isGameServer } from './state.js';
import { appStack } from './app_stack.js';

export const LOGO = {
  python: '#5b9bff', nodejs: '#5fbf4a', java: '#ff7a59', go: '#35d3ee', rust: '#d9a07a', ruby: '#ff5c5c', dotnet: '#a778ff',
  postgres: '#6fa8dc', mariadb: '#35b5c9', mysql: '#4aa3c7', redis: '#ff6b5c', nextjs: '#c9d1dc', vitejs: '#b06bff', php: '#8b93ff',
  javascript: '#f0db4f', typescript: '#4a9fd8', react: '#5fd4f4', vuejs: '#4fc08d', svelte: '#ff6a3d', nuxt: '#3ddc97', angular: '#e5484d',
  astro: '#ff7e33', bun: '#f3d9b1', deno: '#9fb3c8', kotlin: '#b48cff', elixir: '#a07bc4', dart: '#3cc4f0', lua: '#6c7bff',
  docker: '#3d9ae8', bash: '#7fc97f', nginx: '#35b56a', cpu: '#ff9a5c', terminal: '#9aa3b2', globe: '#5b9bff', discord: '#7d87f7',
};
const GAME = { minecraft: '#74c044', palworld: '#4fc3f7', valheim: '#c08a5a', cs2: '#e0a030', rust: '#d9734a', ark: '#5fb0a0', zomboid: '#c25a5a', satisfactory: '#f09a3a', factorio: '#d98a24', '7dtd': '#d4583a', squad: '#9aa86a' };

function hueOf(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  const l = (max + min) / 2;
  const h = !d ? 210 : max === r ? ((g - b) / d + 6) % 6 * 60 : max === g ? ((b - r) / d + 2) * 60 : ((r - g) / d + 4) * 60;
  return { h, s: d ? d / (1 - Math.abs(2 * l - 1)) : 0, l };
}

function baseColour(app, kind) {
  if (kind === 'database') return LOGO[app.engine] || LOGO.postgres;
  if (isGameServer(app)) {
    const id = gameForType(app.project_type)?.id || '';
    return GAME[Object.keys(GAME).find((k) => id.startsWith(k) || id.includes(k))] || '#3fce72';
  }
  return LOGO[appStack(app).icon] || LOGO.globe;
}

/** `{ id: colour }` for a list of apps. The oldest app of a kind keeps its logo's own colour. */
export function cardTones(list, kind = 'project') {
  const used = [];
  const out = {};
  for (const app of [...(list || [])].sort((a, b) => a.id - b.id)) {
    const { h, s, l } = hueOf(baseColour(app, kind));
    let hue = h;
    let sat = s;
    // Nothing closer than 16 degrees to a card that already has a colour.
    for (let i = 1; i < 22 && used.some((u) => Math.abs(((u - hue + 540) % 360) - 180) < 16 && sat > 0.2); i += 1) {
      hue = (h + (i % 2 ? 1 : -1) * Math.ceil(i / 2) * 17 + 360) % 360;
      sat = Math.max(sat, 0.5);
    }
    if (sat <= 0.2 && used.includes(-1)) { hue = (used.length * 47) % 360; sat = 0.5; }
    used.push(sat <= 0.2 ? -1 : hue);
    out[app.id] = `hsl(${Math.round(hue)} ${Math.round(Math.min(sat, 0.85) * 100)}% ${Math.round(Math.max(0.58, Math.min(l, 0.8)) * 100)}%)`;
  }
  return out;
}

// ---------- Colour strength ----------
const KEY = 'webdep.colour';
const DEFAULT = 60;

export function colourStrength() {
  let saved = null;
  try { saved = localStorage.getItem(KEY); } catch (_) { /* storage blocked */ }
  const n = Number(saved);
  return saved === null || !Number.isFinite(n) ? DEFAULT : Math.max(0, Math.min(100, n));
}

function setColourStrength(value) {
  document.documentElement.style.setProperty('--colour', String(value / 100));
  try { localStorage.setItem(KEY, String(value)); } catch (_) { /* works for this page view */ }
  document.querySelectorAll('[data-colour-range]').forEach((el) => { el.value = String(value); });
  document.querySelectorAll('[data-colour-value]').forEach((el) => { el.textContent = `${value}%`; });
}

document.querySelectorAll('[data-colour-strength]').forEach((box, i) => {
  box.innerHTML = `
    <div class="colour-text">
      <h2 class="card-heading">Colour strength</h2>
      <p class="page-note">How strong the colours of cards, icons and buttons are. Only for this browser.</p>
    </div>
    <div class="colour-control">
      <div class="colour-ends"><label for="colour-range-${i}">Calm</label><strong data-colour-value></strong><span>Bright</span></div>
      <input type="range" id="colour-range-${i}" data-colour-range min="0" max="100" step="5" aria-label="Colour strength">
      <div class="colour-samples" aria-hidden="true">${['#5b9bff', '#a778ff', '#3fce72', '#f4d03f', '#ff6b6b'].map((c) => `<span class="tone-icon" style="--tone:${c}"></span>`).join('')}</div>
      <button type="button" class="btn btn-secondary btn-sm" data-colour-reset>Back to default</button>
    </div>`;
  box.querySelector('[data-colour-range]').addEventListener('input', (e) => setColourStrength(Number(e.target.value)));
  box.querySelector('[data-colour-reset]').addEventListener('click', () => setColourStrength(DEFAULT));
});
setColourStrength(colourStrength());
