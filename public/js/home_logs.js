/** Home › Panel logs: the last lines the panel wrote itself. Only for people who may manage the system. */

import { copyTextToClipboard, escapeHtml, state } from './state.js';
import { api } from './api.js';
import { hasPanelPower } from './permissions.js';

const byId = (id) => document.getElementById(id);
const KEEP = 1000;
const EVERY_MS = 5000;
const SHOWS = { '': () => true, warn: (l) => l.level !== 'info', error: (l) => l.level === 'error' };
let lines = [];
let level = '';
let owner = null;
let askedAt = 0;

const two = (n) => String(n).padStart(2, '0');
function when(ts) {
  const d = new Date(ts);
  const clock = `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
  return d.toDateString() === new Date().toDateString() ? clock : `${d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })} ${clock}`;
}

const shown = () => lines.filter((l) => SHOWS[level](l));

function draw() {
  const box = byId('home-logs-body');
  // Stays at the newest line, unless someone scrolled up to read.
  const atEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 30;
  box.innerHTML = shown().map((l) => `<div class="log-line"><span class="log-ts">${when(l.ts)}</span><span class="log-chan" title="${escapeHtml(l.part)}">${escapeHtml(l.part)}</span><span class="log-lvl-${l.level}">${escapeHtml(l.message)}</span></div>`).join('')
    || `<p>${level === 'error' ? 'No errors since the panel started.' : level ? 'No warnings since the panel started.' : 'Nothing written yet.'}</p>`;
  box.tabIndex = 0; // So the keyboard can scroll it.
  if (atEnd) box.scrollTop = box.scrollHeight;
}

/** Called each time Home is drawn; asks the panel at most every few seconds. */
export async function refreshPanelLogs() {
  const allowed = hasPanelPower('system_manage');
  byId('home-logs').hidden = !allowed;
  if (owner !== state.user?.id) { owner = state.user?.id; lines = []; askedAt = 0; draw(); }
  if (!allowed || Date.now() - askedAt < EVERY_MS - 500) return;
  askedAt = Date.now();
  try {
    const fresh = await api(`/api/panel/logs?after=${lines.at(-1)?.id || 0}`, { noCache: true });
    const last = lines.at(-1)?.id || 0;
    const added = fresh.filter((l) => l.id > last);
    if (!added.length && lines.length) return;
    lines = [...lines, ...added].slice(-KEEP);
    draw();
  } catch (_) { /* the next round tries again */ }
}

setInterval(() => {
  if (state.user && state.currentView === 'overview' && !document.hidden) void refreshPanelLogs();
}, EVERY_MS);

byId('home-logs-level')?.addEventListener('click', (e) => {
  const pill = e.target.closest('[data-level]');
  if (!pill) return;
  level = pill.dataset.level;
  byId('home-logs-level').querySelectorAll('.pill').forEach((b) => b.classList.toggle('active', b === pill));
  draw();
  byId('home-logs-body').scrollTop = byId('home-logs-body').scrollHeight;
});

byId('home-logs-copy')?.addEventListener('click', () => {
  void copyTextToClipboard(shown().map((l) => `${new Date(l.ts).toISOString()} ${l.level.toUpperCase()} ${l.part}: ${l.message}`).join('\n'), 'Panel logs copied');
});
