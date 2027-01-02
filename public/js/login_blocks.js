/**
 * Admin › Sign-in Rules: addresses that are blocked because of wrong passwords or endless requests.
 * There can be thousands during an attack, so the server searches, filters and pages.
 */

import { escapeHtml, formatDate, formatRelativeTime, showConfirmDialog } from './state.js';
import { api, toast } from './api.js';
import { icon } from './icons.js';

const PAGE = 25;
const byId = (id) => document.getElementById(id);
const view = { kind: '', q: '', page: 0 };
const picked = new Set();
/** Goes up with each request, so that a late answer to an older search is dropped. */
let turn = 0;
let shown = [];

function timeLeft(until) {
  const minutes = Math.max(1, Math.ceil((until - Date.now()) / 60000));
  if (minutes < 60) return `${minutes} min left`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min left`;
}

function row(b) {
  const complete = b.until == null;
  const why = b.reason === 'requests' ? 'Never stopped sending requests' : `Wrong passwords${b.name ? ` for <b>${escapeHtml(b.name.slice(0, 60))}</b>` : ''}`;
  return `<li class="block-row">
    <label class="block-pick"><input type="checkbox" value="${escapeHtml(b.address)}" ${picked.has(b.address) ? 'checked' : ''} aria-label="Choose ${escapeHtml(b.address)}"></label>
    <span class="block-main"><strong class="mono">${escapeHtml(b.address)}</strong><small>${why}</small></span>
    <span class="block-state"><span class="badge badge-${complete ? 'danger' : 'warning'}">${complete ? 'Whole panel' : 'Sign-in only'}</span>
      <small title="${escapeHtml(formatDate(complete ? b.blockedAt : b.until))}">${complete ? 'Until you unblock it' : timeLeft(b.until)}</small></span>
    <span class="block-when" title="${escapeHtml(formatDate(b.blockedAt))}">${escapeHtml(formatRelativeTime(b.blockedAt))}</span>
    <button type="button" class="btn btn-secondary btn-sm" data-unblock="${escapeHtml(b.address)}">Unblock</button>
  </li>`;
}

function renderPicked() {
  const bar = byId('blocks-picked');
  bar.hidden = picked.size === 0;
  bar.querySelector('span').textContent = `${picked.size} chosen`;
  const all = byId('blocks-page-all');
  if (!all) return;
  const on = shown.filter((b) => picked.has(b.address)).length;
  all.checked = on > 0 && on === shown.length;
  all.indeterminate = on > 0 && on < shown.length;
}

function render(data) {
  shown = data.items;
  const total = data.complete + data.timed;
  byId('blocks-all').hidden = total === 0;
  byId('blocks-kinds').innerHTML = [['', 'All', total], ['complete', 'Whole panel', data.complete], ['timed', 'Sign-in only', data.timed]]
    .map(([kind, name, n]) => `<button type="button" class="pill${view.kind === kind ? ' active' : ''}" data-kind="${kind}" aria-pressed="${view.kind === kind}">${name} (${n})</button>`).join('');
  const list = byId('blocks-list');
  if (shown.length) {
    list.innerHTML = `<label class="block-head"><input type="checkbox" id="blocks-page-all"> Choose all on this page</label><ul class="block-rows">${shown.map(row).join('')}</ul>`;
  } else {
    const [title, text] = total ? ['Nothing found', 'No blocked address matches.'] : ['Nobody is blocked', 'Addresses show up here after five wrong passwords.'];
    list.innerHTML = `<div class="empty-state"><span class="tone-icon tone-icon-lg">${icon('shield', { size: 28 })}</span><h3>${title}</h3><p>${text}</p></div>`;
  }
  const pages = Math.ceil(data.found / PAGE);
  byId('blocks-pages').innerHTML = pages > 1 ? `<span>${view.page * PAGE + 1} to ${view.page * PAGE + shown.length} of ${data.found}</span>
    <span class="blocks-steps"><button type="button" class="btn btn-secondary btn-sm" data-page="${view.page - 1}" ${view.page ? '' : 'disabled'}>Back</button>
    <button type="button" class="btn btn-secondary btn-sm" data-page="${view.page + 1}" ${view.page + 1 < pages ? '' : 'disabled'}>Next</button></span>` : '';
  renderPicked();
}

export async function loadLoginBlocks() {
  if (!byId('blocks-list')) return;
  const mine = ++turn;
  try {
    const data = await api(`/api/login-blocks?${new URLSearchParams(view)}`, { noCache: true });
    if (mine !== turn) return;
    // The last one of a page was unblocked.
    if (!data.items.length && view.page > 0) {
      view.page = Math.max(0, Math.ceil(data.found / PAGE) - 1);
      await loadLoginBlocks();
      return;
    }
    render(data);
  } catch (err) {
    if (mine === turn) byId('blocks-list').innerHTML = `<p class="form-hint blocks-about">${escapeHtml(err.message)}</p>`;
  }
}

async function unblock(body) {
  try {
    const { count } = await api('/api/login-blocks/unblock', { method: 'POST', body });
    toast(count === 1 ? 'The address is unblocked.' : `${count} addresses are unblocked.`, 'success');
    if (body.all) picked.clear();
    else body.addresses.forEach((a) => picked.delete(a));
  } catch (err) {
    toast(err.message, 'error');
  }
  await loadLoginBlocks();
}

byId('blocks-kinds')?.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-kind]');
  if (!btn) return;
  Object.assign(view, { kind: btn.dataset.kind, page: 0 });
  void loadLoginBlocks();
});

let searchTimer = null;
byId('blocks-search')?.addEventListener('input', (e) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    Object.assign(view, { q: e.target.value.trim(), page: 0 });
    void loadLoginBlocks();
  }, 250);
});

byId('blocks-pages')?.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-page]');
  if (!btn) return;
  view.page = Number(btn.dataset.page);
  void loadLoginBlocks();
});

byId('blocks-list')?.addEventListener('change', (e) => {
  const set = (address, on) => (on ? picked.add(address) : picked.delete(address));
  if (e.target.id === 'blocks-page-all') {
    shown.forEach((b) => set(b.address, e.target.checked));
    byId('blocks-list').querySelectorAll('.block-pick input').forEach((c) => { c.checked = e.target.checked; });
  } else if (e.target.closest('.block-pick')) set(e.target.value, e.target.checked);
  renderPicked();
});

byId('blocks-list')?.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-unblock]');
  if (!btn) return;
  btn.disabled = true;
  void unblock({ addresses: [btn.dataset.unblock] });
});

byId('blocks-unblock')?.addEventListener('click', () => void unblock({ addresses: [...picked].slice(0, 200) }));

byId('blocks-all')?.addEventListener('click', async () => {
  const ok = await showConfirmDialog({
    title: 'Unblock all addresses',
    message: 'Every blocked address can use the panel and sign in again, also the ones of an attacker.',
    confirmText: 'Unblock all',
    danger: true,
  });
  if (ok) await unblock({ all: true });
});
