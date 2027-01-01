/**
 * Uptime page: every website, service, database, node and the panel, checked once a minute by
 * the server (src/api/uptime.rs). Users see the apps they can access; admins also see nodes and
 * the panel. New apps and nodes appear on their own after their first check.
 */

import { state, setHtmlIfChanged, escapeHtml } from './state.js';
import { api } from './api.js';
import { appStack } from './app_stack.js';
import { engineMeta } from './db_engines.js';
import { gameForType, gameMarkHtml } from './games.js';
import { icon } from './icons.js';
import { cardTones } from './tones.js';

const GROUPS = [
  { kinds: ['panel', 'node'], title: 'Panel and servers' },
  { kinds: ['website'], title: 'Websites' },
  { kinds: ['service'], title: 'Services' },
  { kinds: ['game'], title: 'Games' },
  { kinds: ['database'], title: 'Databases' },
];

/** Game servers are services whose type is `game:<id>`: list them apart, under their game's name. */
function asDisplayTarget(t) {
  const sub = String(t.sub || '');
  if (t.kind === 'node' && sub === 'Node') return { ...t, sub: 'Server' };
  if (t.kind !== 'service' || !(sub === 'game' || sub.startsWith('game:'))) return t;
  return { ...t, kind: 'game', sub: gameForType(sub)?.name || 'Game server' };
}

const STATE_LABELS = {
  up: 'Up',
  down: 'Down',
  stopped: 'Stopped',
  maintenance: 'Maintenance',
  pending: 'Waiting for the first check',
};

let data = null;
let filter = 'all';
let search = '';

export function pct(value) {
  if (value === null || value === undefined) return '–';
  if (value >= 100) return '100%';
  // Never round a gap up to 100%: 99.996 shows as 99.99%.
  return `${(Math.floor(value * 100) / 100).toFixed(2)}%`;
}

function dotClass(st) {
  if (st === 'up') return 'online';
  if (st === 'down') return 'offline';
  if (st === 'maintenance' || st === 'pending') return 'maintenance';
  return 'idle';
}

function slotClass(value) {
  if (value === null || value === undefined) return 'is-empty';
  if (value >= 99.9) return 'is-up';
  if (value > 0) return 'is-partial';
  return 'is-down';
}

export function ago(ms) {
  if (!ms) return '';
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return `${s}s ago`;
  return `${Math.round(s / 60)}m ago`;
}

export function barHtml(bar) {
  const slots = bar.map((v, i) => {
    const hoursAgo = (bar.length - i) / 2;
    const tip = `${hoursAgo === 0.5 ? 'Last 30 min' : `${hoursAgo - 0.5}–${hoursAgo} h ago`}: ${v === null ? 'no data' : pct(v)}`;
    return `<span class="uptime-slot ${slotClass(v)}" title="${tip}"></span>`;
  });
  return `<div class="uptime-bar" role="img" aria-label="Uptime over the last 24 hours">${slots.join('')}</div>`;
}

const MARK = 120;

/** Logo, colour and page of what is checked. An app that is not in the list yet has only a symbol. */
function lookOf(t, tones) {
  if (t.kind === 'panel') return { mark: icon('zap', { size: MARK, stroke: 1.2 }), tone: '#38b6ff', open: "navigateTo('server-health')" };
  if (t.kind === 'node') return { mark: icon('server', { size: MARK, stroke: 1.2 }), tone: '#ff8a3d', open: "navigateTo('nodes')" };
  if (t.kind === 'database') {
    const db = (state.databases || []).find((d) => Number(d.id) === Number(t.id));
    return { mark: icon(db ? engineMeta(db).icon : 'database', { size: MARK }), tone: tones.databases[t.id] || '#6fa8dc', open: db ? `openDatabaseWorkspace(${db.id}, 'monitor')` : '' };
  }
  const app = (state.projects || []).find((p) => Number(p.id) === Number(t.id));
  if (!app) return { mark: icon('globe', { size: MARK, stroke: 1.2 }), tone: '#5b9bff', open: '' };
  return {
    mark: t.kind === 'game' ? gameMarkHtml(gameForType(app.project_type), MARK) : icon(appStack(app).icon, { size: MARK }),
    tone: tones.projects[t.id] || '#5b9bff',
    open: `openWebsiteWorkspace(${app.id}, 'monitor')`,
  };
}

function cardHtml(t, tones) {
  const look = lookOf(t, tones);
  const label = STATE_LABELS[t.state] || t.state;
  const down = t.state === 'down';
  const about = down
    ? t.detail || 'Does not answer'
    : [t.state === 'up' ? '' : label, t.lastCheckedAt ? `Checked ${ago(t.lastCheckedAt)}` : '', t.latencyMs != null ? `${t.latencyMs || '< 1'} ms` : ''].filter(Boolean).join(' · ');
  const dot = `<span class="status-dot ${dotClass(t.state)}" role="img" aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}"></span>`;
  return `
    <article class="uptime-card-big${down ? ' is-down' : ''}${look.open ? ' is-link' : ''}" style="--tone:${look.tone}" ${look.open ? `onclick="${look.open}"` : ''}>
      <span class="app-card-mark" aria-hidden="true">${look.mark}</span>
      <h3>${dot}${look.open ? `<button type="button" onclick="event.stopPropagation();${look.open}">${escapeHtml(t.name)}</button>` : `<span>${escapeHtml(t.name)}</span>`}</h3>
      <p title="${escapeHtml(about)}">${escapeHtml(about)}</p>
      <div class="uptime-day"><strong>${pct(t.uptime24h)}</strong>last 24 hours</div>
      ${barHtml(t.bar || [])}
      <div class="uptime-ends"><span>7 days <b>${pct(t.uptime7d)}</b></span><span>30 days <b>${pct(t.uptime30d)}</b></span></div>
    </article>`;
}

function setCount(id, n) {
  const el = document.getElementById(id);
  if (el) el.textContent = String(n);
}

function updateBadge(targets) {
  const badge = document.getElementById('badge-uptime-down');
  if (!badge) return;
  const down = targets.filter((t) => t.state === 'down').length;
  badge.textContent = String(down);
  badge.hidden = down === 0;
  badge.classList.toggle('nav-badge-danger', down > 0);
}

export function renderUptime() {
  const root = document.getElementById('uptime-groups');
  if (!root || !data) return;
  const targets = (data.targets || []).map(asDisplayTarget);
  setCount('uptime-count-all', targets.length);
  setCount('uptime-count-up', targets.filter((t) => t.state === 'up').length);
  setCount('uptime-count-down', targets.filter((t) => t.state === 'down').length);
  updateBadge(targets);

  const q = search.trim().toLowerCase();
  const shown = targets.filter((t) => (filter === 'all' || t.state === filter)
    && (!q || t.name.toLowerCase().includes(q) || (t.sub || '').toLowerCase().includes(q)));

  const tones = { projects: cardTones(state.projects || []), databases: cardTones(state.databases || [], 'database') };
  const sections = GROUPS.map((g) => {
    // What is down comes first.
    const cards = shown.filter((t) => g.kinds.includes(t.kind)).sort((a, b) => (b.state === 'down') - (a.state === 'down'));
    if (!cards.length) return '';
    return `<h2 class="section-title">${g.title}</h2><div class="uptime-grid">${cards.map((t) => cardHtml(t, tones)).join('')}</div>`;
  }).join('');

  const empty = targets.length
    ? (filter === 'down' && !q ? 'Nothing is down. Everything that should run answers.' : 'Nothing matches your search or filter.')
    : 'Nothing to show yet. Websites, services and databases you can access appear here after their first check.';
  setHtmlIfChanged(root, sections || `<div class="uptime-empty"><p>${empty}</p></div>`);
}

export async function loadUptimeView() {
  try {
    data = await api('/api/uptime');
    renderUptime();
  } catch (err) {
    const root = document.getElementById('uptime-groups');
    if (root && !data) root.innerHTML = `<div class="uptime-empty"><p>Could not load uptime: ${escapeHtml(err.message)}</p></div>`;
  }
}

document.getElementById('uptime-state-filters')?.addEventListener('click', (e) => {
  const pill = e.target.closest('.pill[data-filter]');
  if (!pill) return;
  filter = pill.dataset.filter;
  document.querySelectorAll('#uptime-state-filters .pill').forEach((p) => p.classList.toggle('active', p === pill));
  renderUptime();
});

document.getElementById('uptime-search-input')?.addEventListener('input', (e) => {
  search = e.target.value;
  renderUptime();
});

window.loadUptimeView = loadUptimeView;
