/**
 * The card of an app or database on the list pages: one layout for websites, services, games and
 * databases. Each list decides what its cards say; this module only draws them.
 */

import { icon } from './icons.js';
import { escapeHtml } from './state.js';

/** Small label with an icon in the card's details row. `text` is plain text. */
export function fact(iconName, text, title = '') {
  return `<span class="card-fact"${title ? ` title="${escapeHtml(title)}"` : ''}>${iconName ? icon(iconName, { size: 13 }) : ''}${escapeHtml(text)}</span>`;
}

/** Who can reach the port: `local`, `allowlist` (with the number of addresses) or `public`. */
export function accessFact(mode, allowedIps = '') {
  if (mode === 'public') return `<span class="card-fact is-open">${icon('globe', { size: 13 })}Everyone</span>`;
  if (mode === 'allowlist' || mode === 'allowed_ips') {
    const count = String(allowedIps || '').split(/[,;\n]/).filter((x) => x.trim()).length;
    return fact('shield', count ? `${count} address${count === 1 ? '' : 'es'}` : 'Chosen addresses');
  }
  return fact('lock', 'This server only');
}

const STATUS_CLASS = { online: 'badge-success', maintenance: 'badge-warning', offline: 'badge-danger' };

/**
 * `mark`, `facts`, `lead` and `actions` are ready HTML; everything else is plain text.
 * `dot`: online, maintenance or offline. `numbers`: [[value, label], …].
 */
export function appCard({ domId, kind, tone, open, mark, name, sub, lead = '', dot, status, statusId = '', dotId = '', command = '', pid = null, facts = [], numbers = [], actions = '' }) {
  return `
    <div class="project-card app-card ${kind}-card" id="${domId}" style="--tone:${tone}" onclick="${open}">
      <div class="app-card-head">
        <span class="tone-icon tone-icon-lg">${mark}</span>
        <div class="app-card-name">
          <h2>${escapeHtml(name)}</h2>
          <span title="${escapeHtml(sub)}">${escapeHtml(sub)}</span>
        </div>
        <span class="status-dot ${dot}" ${dotId ? `id="${dotId}"` : ''} hidden></span>
        <span class="badge ${STATUS_CLASS[dot]}" ${statusId ? `id="${statusId}"` : ''}>${escapeHtml(status)}</span>
      </div>
      ${lead ? `<div class="app-card-lead">${lead}</div>` : ''}
      ${command ? `<div class="app-card-cmd" title="${escapeHtml(command)}"><code>${escapeHtml(command)}</code>${pid ? `<small>PID ${pid}</small>` : ''}</div>` : ''}
      <div class="app-card-facts">${facts.filter(Boolean).join('')}</div>
      ${numbers.length ? `<div class="app-card-numbers">${numbers.map(([v, l]) => `<span><b>${escapeHtml(v)}</b>${escapeHtml(l)}</span>`).join('')}</div>` : ''}
      <div class="app-card-actions" onclick="event.stopPropagation()">
        ${actions}
        <button class="btn btn-secondary btn-sm app-card-open" onclick="${open}">Open ${icon('chevron-right', { size: 13 })}</button>
      </div>
    </div>`;
}

/** What an empty list says. */
export function emptyCard(title, text, action = '') {
  return `<div class="empty-card"><h2>${escapeHtml(title)}</h2><p>${escapeHtml(text)}</p>${action}</div>`;
}

/** CPU, memory and disk of a running app, as the last overview measured them. */
export function usageNumbers(resource, running, disk) {
  const out = [];
  if (running && resource) {
    out.push([`${(resource.cpuPct || 0).toFixed(1)}%`, 'CPU'], [resource.memoryFormatted || '0 MB', 'memory']);
  }
  if (disk) out.push([disk, 'disk']);
  return out;
}
