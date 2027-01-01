/**
 * Overview header: one sentence on how things stand, what needs a look, and the last deployments.
 * Everything comes from the /api/overview response the page already loads.
 */

import { state, setHtmlIfChanged, escapeHtml, formatRelativeTime, shortSha } from './state.js';
import { canCreate } from './permissions.js';

const ATTENTION_MAX = 5;
const RECENT_MAX = 5;
const DISK_WARN_PCT = 85;

const DEPLOY_STATUS = {
  success: { dot: 'online', label: 'Deployed' },
  failed: { dot: 'offline', label: 'Failed' },
  cancelled: { dot: '', label: 'Cancelled' },
  running: { dot: 'building', label: 'In progress' },
  pending: { dot: 'building', label: 'Queued' },
};

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Everything worth a look, most urgent first. */
function attentionItems(data, workloads) {
  const urgent = [];
  const notes = [];

  const diskPct = Number(data.monitor?.disk?.pct) || 0;
  if (diskPct >= DISK_WARN_PCT) {
    urgent.push({ dot: 'offline', title: 'Disk is almost full', detail: `${Math.round(diskPct)}% used`, open: '' });
  }

  // `recent` is newest first, so the first entry per app is its latest deployment.
  const seen = new Set();
  const failed = new Set();
  for (const d of data.recent || []) {
    if (seen.has(d.project_id)) continue;
    seen.add(d.project_id);
    if (d.status === 'failed') {
      failed.add(d.project_id);
      urgent.push({
        dot: 'offline',
        title: d.project_name || `App ${d.project_id}`,
        detail: d.error ? `Last deploy failed: ${d.error}` : 'Last deploy failed',
        open: `openWebsiteWorkspace(${Number(d.project_id)})`,
      });
    }
  }

  const projects = new Map((data.projects || []).filter((x) => x?.project).map((x) => [x.project.id, x.project]));
  for (const r of workloads) {
    // A failed deploy already has its own line above.
    if (r.status === 'running' || failed.has(r.projectId)) continue;
    const open = r.projectId
      ? `openWebsiteWorkspace(${Number(r.projectId)})`
      : r.databaseId ? `openDatabaseWorkspace(${Number(r.databaseId)})` : '';
    const p = projects.get(r.projectId);
    if (r.status === 'error') urgent.push({ dot: 'offline', title: r.name, detail: 'Stopped with an error', open });
    else if (r.status === 'maintenance') notes.push({ dot: 'maintenance', title: r.name, detail: 'Visitors see the maintenance page', open });
    else if (p && p.project_kind !== 'service' && !p.deployed_sha) notes.push({ dot: '', title: r.name, detail: 'Not deployed yet', open });
    else notes.push({ dot: '', title: r.name, detail: 'Stopped', open });
  }
  return [...urgent, ...notes];
}

function rowHtml({ dot, title, detail, meta = '', open }) {
  const body = `
    <span class="status-dot ${dot}"></span>
    <span class="pulse-row-text">
      <span class="pulse-row-title">${escapeHtml(title)}</span>
      <span class="pulse-row-detail" title="${escapeHtml(detail)}">${escapeHtml(detail)}</span>
    </span>
    ${meta ? `<span class="pulse-row-meta">${escapeHtml(meta)}</span>` : ''}`;
  return open
    ? `<button type="button" class="pulse-row" onclick="${open}">${body}</button>`
    : `<div class="pulse-row">${body}</div>`;
}

function headline(workloads) {
  if (!workloads.length) {
    return canCreate('website') || canCreate('service')
      ? 'Nothing is hosted here yet. Add a website or service to get started.'
      : 'No apps are shared with you yet. Ask an admin for access.';
  }
  const running = workloads.filter((r) => r.status === 'running').length;
  if (running === workloads.length) {
    return running === 1 ? 'Your app is running.' : `All ${running} apps and databases are running.`;
  }
  return `${running} of ${plural(workloads.length, 'app')} and databases running.`;
}

function renderActions() {
  const host = document.getElementById('overview-actions');
  if (!host) return;
  setHtmlIfChanged(host, [
    canCreate('service') ? '<button type="button" class="btn btn-secondary" onclick="openAddServiceModal()">New service</button>' : '',
    canCreate('website') ? '<button type="button" class="btn btn-primary" onclick="openAddWebsiteModal()">New website</button>' : '',
  ].join(''));
}

/** `inspecting`: one VPS is open, which has its own header and stats instead. */
export function renderOverviewPulse(data, inspecting) {
  const root = document.getElementById('overview-pulse');
  if (!root) return;
  root.hidden = inspecting;
  if (inspecting) return;

  const workloads = (data.resources || state.overview?.resources || []).filter((r) => r.kind !== 'panel');
  document.getElementById('overview-headline').textContent = headline(workloads);
  renderActions();
  root.querySelector('.overview-pulse-grid').hidden = workloads.length === 0;

  const items = attentionItems(data, workloads);
  const more = items.length - ATTENTION_MAX;
  document.getElementById('overview-attention-count').textContent = String(items.length);
  setHtmlIfChanged(document.getElementById('overview-attention'), items.length
    ? items.slice(0, ATTENTION_MAX).map(rowHtml).join('')
      + (more > 0 ? `<div class="pulse-more">${more} more in the list below</div>` : '')
    : '<div class="pulse-empty">Nothing needs a look right now.</div>');

  const recent = (data.recent || []).slice(0, RECENT_MAX);
  setHtmlIfChanged(document.getElementById('overview-recent'), recent.length
    ? recent.map((d) => {
      const s = DEPLOY_STATUS[d.status] || { dot: '', label: d.status };
      return rowHtml({
        dot: s.dot,
        title: d.project_name || `App ${d.project_id}`,
        detail: [s.label, d.sha ? shortSha(d.sha) : '', d.actor ? `by ${d.actor}` : ''].filter(Boolean).join(' · '),
        meta: formatRelativeTime(d.finished_at || d.started_at),
        open: `openWebsiteWorkspace(${Number(d.project_id)})`,
      });
    }).join('')
    : '<div class="pulse-empty">No deployments yet. They show up here as soon as you deploy.</div>');
}
