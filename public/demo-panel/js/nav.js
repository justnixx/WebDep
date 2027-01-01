/**
 * Getting around: the "More" sheet on phones and the search window (Ctrl K / Cmd K).
 * Both list exactly the pages the top menu and the Admin page show to this user.
 */

import { state, escapeHtml, openModal, closeModal, isGameServer } from './state.js';
import { icon } from './icons.js';
import { appStack } from './app_stack.js';
import { engineMeta } from './db_engines.js';
import { gameForType, gameMarkHtml } from './games.js';

const byId = (id) => document.getElementById(id);
const go = (view) => window.navigateTo?.(view);

/** Pages this user may open: [view, name, svg, badge, tone]. */
function pages() {
  return [...document.querySelectorAll('#nav-group-main .nav-item, #nav-group-admin .nav-item')]
    .filter((el) => !el.hidden && el.style.display !== 'none')
    .map((el) => {
      const badge = el.querySelector('.nav-badge-alert');
      return {
        view: el.dataset.view,
        name: el.querySelector('b, span:not(.nav-badge):not(.tone-icon)').textContent.trim(),
        svg: el.querySelector('svg').outerHTML,
        badge: badge && !badge.hidden && badge.style.display !== 'none' ? badge.textContent : '',
        tone: el.style.getPropertyValue('--tone'),
        admin: el.classList.contains('tile'),
      };
    });
}

// ---------- More ----------
function closeMore() {
  byId('more-menu').hidden = true;
  byId('more-backdrop').hidden = true;
  byId('more-open').setAttribute('aria-expanded', 'false');
}

function openMore() {
  const list = pages();
  const row = (p) => `<button type="button" class="more-item" data-more="${p.view}" ${p.tone ? `style="--tone:${p.tone}"` : ''} ${state.currentView === p.view ? 'aria-current="page"' : ''}>${p.svg}<span>${escapeHtml(p.name)}</span>${p.badge ? `<span class="nav-badge nav-badge-alert">${escapeHtml(p.badge)}</span>` : ''}</button>`;
  byId('more-menu').innerHTML = `
    <div class="more-grid">${list.filter((p) => !p.admin).map(row).join('')}</div>
    <p class="eyebrow">You</p>
    <div class="more-grid">
      <button type="button" class="more-item" data-more="account">${icon('user', { size: 20 })}<span>My Account</span></button>
      <button type="button" class="more-item" data-more-search>${icon('search', { size: 20 })}<span>Search</span></button>
      <button type="button" class="more-item" data-more-logout>${icon('log-out', { size: 20 })}<span>Sign out</span></button>
    </div>
    <p class="more-credit">Built by <strong>Just nixx</strong></p>`;
  byId('more-menu').hidden = false;
  byId('more-backdrop').hidden = false;
  byId('more-open').setAttribute('aria-expanded', 'true');
}

byId('more-open')?.addEventListener('click', () => (byId('more-menu').hidden ? openMore() : closeMore()));
byId('more-backdrop')?.addEventListener('click', closeMore);
byId('more-menu')?.addEventListener('click', (e) => {
  const btn = e.target.closest('button');
  if (!btn) return;
  closeMore();
  if (btn.dataset.more) go(btn.dataset.more);
  else if ('moreSearch' in btn.dataset) openPalette();
  else if ('moreLogout' in btn.dataset) byId('logout-btn')?.click();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !byId('more-menu').hidden) closeMore();
});
window.addEventListener('popstate', closeMore);

/** The phone bar has room for five: people without the Admin page get Services instead. */
export function syncPhoneBar() {
  const admin = !document.querySelector('[data-admin-enter]')?.hidden;
  const bar = byId('mobile-bottom-nav');
  const item = (view) => bar?.querySelector(`[data-mobile-view="${view}"]`);
  if (item('admin')) item('admin').hidden = !admin;
  if (item('services')) item('services').hidden = admin;
}

// ---------- Search ----------
let hits = [];
let at = 0;

function entries() {
  const out = pages().map((p) => ({ name: p.name, sub: 'Page', mark: p.svg, run: () => go(p.view) }));
  out.push({ name: 'My Account', sub: 'Page', mark: icon('user', { size: 20 }), run: () => go('account') });
  for (const p of state.projects || []) {
    const game = isGameServer(p) ? gameForType(p.project_type) : null;
    out.push({
      name: p.name,
      sub: isGameServer(p) ? 'Game server' : p.project_kind === 'service' ? 'Service' : 'Website',
      extra: `${p.slug || ''} ${(p.domains || []).join(' ')} ${p.port || ''}`,
      mark: isGameServer(p) ? gameMarkHtml(game, 20) : icon(appStack(p).icon, { size: 20 }),
      run: () => window.openWebsiteWorkspace?.(p.id),
    });
  }
  for (const d of state.databases || []) {
    out.push({ name: d.name, sub: engineMeta(d).label, extra: `${d.port || ''} ${d.domain || ''}`, mark: icon(engineMeta(d).icon, { size: 20 }), run: () => window.openDatabaseWorkspace?.(d.id) });
  }
  return out;
}

function renderPalette() {
  const q = byId('palette-input').value.trim().toLowerCase();
  hits = entries().filter((x) => !q || `${x.name} ${x.sub} ${x.extra || ''}`.toLowerCase().includes(q))
    .sort((a, b) => Number(b.name.toLowerCase().startsWith(q)) - Number(a.name.toLowerCase().startsWith(q))).slice(0, 8);
  at = Math.min(at, Math.max(0, hits.length - 1));
  byId('palette-results').innerHTML = hits.length
    ? hits.map((x, i) => `<button type="button" class="palette-item" role="option" aria-selected="${i === at}" data-hit="${i}"><span class="palette-mark">${x.mark}</span><strong>${escapeHtml(x.name)}</strong><small>${escapeHtml(x.sub)}</small></button>`).join('')
    : '<p class="palette-empty">Nothing found.</p>';
}

export function openPalette() {
  if (!state.user || !document.body.classList.contains('auth-verified')) return;
  byId('palette-input').value = '';
  at = 0;
  renderPalette();
  openModal('modal-palette');
  setTimeout(() => byId('palette-input').focus(), 30);
}

function pick(i) {
  const hit = hits[i];
  if (!hit) return;
  closeModal('modal-palette');
  hit.run();
}

byId('palette-open')?.addEventListener('click', openPalette);
byId('palette-input')?.addEventListener('input', () => { at = 0; renderPalette(); });
byId('palette-input')?.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    at = hits.length ? (at + (e.key === 'ArrowDown' ? 1 : hits.length - 1)) % hits.length : 0;
    renderPalette();
  } else if (e.key === 'Enter') {
    e.preventDefault();
    pick(at);
  }
});
byId('palette-results')?.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-hit]');
  if (btn) pick(Number(btn.dataset.hit));
});
byId('modal-palette')?.addEventListener('mousedown', (e) => { if (e.target.id === 'modal-palette') closeModal('modal-palette'); });
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    if (!document.querySelector('.modal-overlay.active')) openPalette();
  }
});
byId('brand-home')?.addEventListener('click', () => go('overview'));
