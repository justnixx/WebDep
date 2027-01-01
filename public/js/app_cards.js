/**
 * The card of an app or database on the list pages: one layout for websites, services, games and
 * databases. Each list decides what its cards say; this module only draws them.
 */

import { icon } from './icons.js';
import { escapeHtml } from './state.js';

/** Small label with an icon in the card's details row. `text` is plain text. */
export function fact(iconName, text, title = '') {
  return `<span${title ? ` title="${escapeHtml(title)}"` : ''}>${iconName ? icon(iconName, { size: 13 }) : ''}${escapeHtml(text)}</span>`;
}

/** Who can reach the port: `local`, `allowlist` (with the number of addresses) or `public`. */
export function accessFact(mode, allowedIps = '') {
  if (mode === 'public') return `<span class="is-open">${icon('globe', { size: 13 })}Everyone</span>`;
  if (mode === 'allowlist' || mode === 'allowed_ips') {
    const count = String(allowedIps || '').split(/[,;\n]/).filter((x) => x.trim()).length;
    return fact('shield', count ? `${count} address${count === 1 ? '' : 'es'}` : 'Chosen addresses');
  }
  return fact('lock', 'This server only');
}

const STATUS_CLASS = { online: 'badge-success', maintenance: 'badge-warning', offline: 'badge-danger' };
const GLYPHS = {
  stop: '<path d="M12 3v9"/><path d="M6.3 7a8 8 0 1 0 11.4 0"/>',
  start: '<path d="M7 4v16l13-8z"/>',
  restart: '<path d="M21 12a9 9 0 1 1-2.64-6.36L21 8"/><path d="M21 3v5h-5"/>',
};

/** Small button with only a symbol. `glyph` is `start`, `stop`, `restart`, `busy` or an icon name; `name` says what it does. */
export function cardButton(glyph, name, call, { id = '', off = false, tone = '' } = {}) {
  const svg = glyph === 'busy' ? '<span class="btn-spinner"></span>' : GLYPHS[glyph]
    ? `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${GLYPHS[glyph]}</svg>`
    : icon(glyph, { size: 17, stroke: 1.8 });
  return `<button type="button" class="btn-icon card-btn${tone ? ` is-${tone}` : ''}" ${id ? `id="${id}"` : ''} onclick="${call}" title="${escapeHtml(name)}" aria-label="${escapeHtml(name)}" ${off ? 'disabled' : ''}>${svg}</button>`;
}

/**
 * `mark`, `facts`, `lead` and `actions` are ready HTML; everything else is plain text.
 * `dot`: online, maintenance or offline. `numbers`: [[value, label, percent], …], empty while stopped.
 */
export function appCard({ domId, kind, tone, open, mark, name, sub, node = '', lead = '', dot, status, statusId = '', dotId = '', facts = [], numbers = [], foot = '', actions = '' }) {
  return `
    <article class="project-card app-card ${kind}-card" id="${domId}" style="--tone:${tone}" onclick="${open}">
      <div class="app-card-head">
        <span class="tone-icon tone-icon-lg">${mark}</span>
        <div class="app-card-name">
          <h2><button type="button" onclick="event.stopPropagation();${open}">${escapeHtml(name)}</button></h2>
          <span title="${escapeHtml(sub)}">${escapeHtml(sub)}${node ? ` · ${escapeHtml(node)}` : ''}</span>
        </div>
        <span class="status-dot ${dot}" ${dotId ? `id="${dotId}"` : ''} hidden></span>
        <span class="badge ${STATUS_CLASS[dot]}" ${statusId ? `id="${statusId}"` : ''}>${escapeHtml(status)}</span>
      </div>
      <div class="app-card-lead">${lead}</div>
      <div class="app-card-numbers">${numbers.map(([v, l, pct]) => `<div><small>${escapeHtml(l)}</small><b>${escapeHtml(v)}</b><i style="--p:${Math.min(100, Math.max(0, pct || 0)).toFixed(1)}%"></i></div>`).join('')}</div>
      <div class="app-card-facts">${facts.filter(Boolean).join('')}</div>
      <div class="app-card-foot">
        <p>${escapeHtml(foot)}</p>
        <div class="app-card-actions" onclick="event.stopPropagation()">${actions}</div>
      </div>
    </article>`;
}

/** What an empty list says. */
export function emptyCard(title, text, action = '') {
  return `<div class="empty-card"><h2>${escapeHtml(title)}</h2><p>${escapeHtml(text)}</p>${action}</div>`;
}

/** CPU, memory and disk of an app, as the last overview measured them. Stopped apps use only disk. */
export function usageNumbers(resource, running, disk) {
  const live = running && resource;
  return [
    [live ? `${(resource.cpuPct || 0).toFixed(1)}%` : '–', 'CPU', live ? resource.cpuPct : 0],
    [live ? resource.memoryFormatted || '0 MB' : '–', 'Memory', live ? resource.memoryPct : 0],
    [disk || '–', 'Disk', resource?.diskPct],
  ];
}
