/** Admin › App Configs: CPU, memory, disk and backup limits of every app and database. */

import { escapeHtml, getAppNodeLabel, setHtmlIfChanged } from './state.js';
import { api } from './api.js';
import { appMark, appTone } from './admin_pages.js';
import { limitRows, openLimits } from './limit_window.js';

const KIND_TEXT = { website: 'Website', service: 'Service', database: 'Database' };
let rows = [];
let problem = '';
let loaded = false;

const byId = (id) => document.getElementById(id);
const note = (id, text) => {
  const el = byId(id);
  if (!el) return;
  el.hidden = !text;
  el.textContent = text;
};

function card(r) {
  const server = getAppNodeLabel(r.nodeId);
  return `<section class="setting-card is-link" style="--tone:${appTone(r.kind, r.id)}" data-limits="${r.kind}:${r.id}">
    <header>${appMark(r.kind, r.id)}<div><h3>${escapeHtml(r.name)}</h3><p>${KIND_TEXT[r.kind] || escapeHtml(r.kind)}${server ? ` · ${escapeHtml(server)}` : ''}</p></div><button type="button" class="btn btn-secondary btn-sm" aria-label="Edit the limits of ${escapeHtml(r.name)}">Edit</button></header>
    ${limitRows(r).map(([name, value]) => `<div class="kv"><span>${name}</span><b${value === 'No limit' ? ' class="is-unset"' : ''}>${value}</b></div>`).join('')}
  </section>`;
}

function render() {
  const box = byId('limits-list');
  if (!box) return;
  const q = (byId('limits-search')?.value || '').trim().toLowerCase();
  const list = rows.filter((r) => !q || [r.name, KIND_TEXT[r.kind], getAppNodeLabel(r.nodeId)].some((v) => String(v || '').toLowerCase().includes(q)));
  const empty = problem ? ['Could not load the apps', problem] : !loaded ? ['Loading', ''] : q ? ['Nothing found', 'Try another name, type or server.'] : ['No apps yet', 'Create a website, service or database. Its limits are set here.'];
  setHtmlIfChanged(box, list.length
    ? `<div class="setting-grid">${list.map(card).join('')}</div>`
    : `<div class="card empty-state"><h3>${empty[0]}</h3><p>${escapeHtml(empty[1])}</p></div>`);
}

export async function loadLimitsView() {
  try {
    const res = await api('/api/limits', { noCache: true });
    rows = res.limits || [];
    loaded = true;
    problem = '';
    const e = res.enforcement;
    note('limits-banner', e && !e.works ? `CPU and memory limits are not enforced on this server: ${e.reason}. Disk and backup limits still work.` : '');
    const i = res.isolation;
    note('isolation-banner', !i || i.active ? ''
      : i.requested ? `App isolation cannot be used on this server: ${i.reason}. Apps run without it.`
        : 'App isolation is turned off (WEBDEP_ISOLATE_APPS=0): apps run as the same server user as the panel. Remove that setting to give each app its own namespaces, a private view of the file system and an unprivileged user.');
  } catch (err) {
    problem = err.message;
  }
  render();
}

byId('limits-search')?.addEventListener('input', render);
byId('limits-list')?.addEventListener('click', (e) => {
  const key = e.target.closest('[data-limits]')?.dataset.limits;
  const r = rows.find((x) => `${x.kind}:${x.id}` === key);
  if (r) openLimits({ kind: r.kind, id: r.id, name: r.name, limits: r, saved: loadLimitsView });
});

window.loadLimitsView = loadLimitsView;
