/**
 * Uptime page: every website, service, database, node and the panel, checked once a minute by
 * the server (src/api/uptime.rs). Users see the apps they can access; admins also see nodes and
 * the panel. New apps and nodes appear on their own after their first check.
 */

import { setHtmlIfChanged, escapeHtml } from './state.js';
import { api } from './api.js';
import { gameForType } from './games.js';

const GROUPS = [
  { kinds: ['panel', 'node'], title: 'Panel and servers' },
  { kinds: ['website'], title: 'Websites' },
  { kinds: ['service'], title: 'Services' },
  { kinds: ['game'], title: 'Game servers' },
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
  pending: 'Waiting for first check',
};

let data = null;
let filter = 'all';
let search = '';

export function pct(value) {
  if (value === null || value === undefined) return '—';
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

function rowHtml(t) {
  const label = STATE_LABELS[t.state] || t.state;
  const detail = t.state === 'down' && t.detail ? t.detail : '';
  const latency = t.latencyMs !== null && t.latencyMs !== undefined ? `${t.latencyMs} ms` : '';
  const meta = [escapeHtml(t.sub || ''), latency, ago(t.lastCheckedAt)].filter(Boolean).join(' · ');
  return `
    <div class="uptime-row">
      <div class="uptime-name">
        <span class="status-dot ${dotClass(t.state)}" aria-hidden="true"></span>
        <div style="min-width:0">
          <div class="uptime-title">${escapeHtml(t.name)}</div>
          <div class="uptime-meta">${meta}</div>
        </div>
      </div>
      <div class="uptime-state uptime-state-${escapeHtml(t.state)}" title="${escapeHtml(detail)}">${escapeHtml(label)}${detail ? `<div class="uptime-detail">${escapeHtml(detail)}</div>` : ''}</div>
      ${barHtml(t.bar || [])}
      <div class="uptime-pcts">
        <span title="Last 24 hours"><small>24h</small>${pct(t.uptime24h)}</span>
        <span title="Last 7 days"><small>7d</small>${pct(t.uptime7d)}</span>
        <span title="Last 30 days"><small>30d</small>${pct(t.uptime30d)}</span>
      </div>
    </div>`;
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

  const sections = GROUPS.map((g) => {
    const rows = shown.filter((t) => g.kinds.includes(t.kind));
    if (!rows.length) return '';
    return `
      <div class="uptime-group">
        <div class="uptime-group-title">${g.title} <span>${rows.length}</span></div>
        <div class="uptime-list">${rows.map(rowHtml).join('')}</div>
      </div>`;
  }).join('');

  const empty = targets.length
    ? 'Nothing matches your search or filter.'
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
