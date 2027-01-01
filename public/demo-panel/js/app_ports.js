/** The ports of one app or database, edited in Admin › Port Config. */

import { escapeHtml } from './state.js';
import { api, toast } from './api.js';
import { openSettingWindow } from './setting_window.js';

/** "3105, 3110-3112" as [3105, 3110, 3111, 3112]. */
function portList(text) {
  const out = [];
  for (const part of String(text).split(/[\s,;]+/).filter(Boolean)) {
    const [from, to = from] = part.split('-').map(Number);
    if (!from || !to || to < from || to - from > 100) throw new Error(`"${part}" is not a port or a range like 3110-3112.`);
    for (let p = from; p <= to; p += 1) out.push(p);
  }
  return [...new Set(out)].sort((a, b) => a - b);
}

const base = (app) => `/api/${app.kind === 'database' ? 'databases' : 'projects'}/${app.id}`;

/** Gives the app these extra ports. Ports it had and that are not in the list become free again. */
export async function saveExtraPorts(app, ports) {
  const res = await api(`${base(app)}/extra-ports`, { method: 'PUT', body: { ports: ports.join(',') }, timeoutMs: 600000 });
  if (res?.firewallNote) toast(res.firewallNote, 'warning');
}

/**
 * `app`: { kind, id, name, main, extra }. `free`: free ports of its server, or null when the server
 * has no port range. `ips`: the server's IP addresses, with the app's own in `app.ip`.
 */
export function openAppPorts(app, { free, ips, saved }) {
  const quick = (free || []).slice(0, 14);
  openSettingWindow({
    title: 'Ports',
    text: `The ports ${app.name} listens on`,
    body: `
      <div class="form-group">
        <label class="form-label" for="ports-main">Main port</label>
        <input type="number" id="ports-main" name="main" class="form-control" min="1" max="65535" value="${app.main || ''}" placeholder="Next free port">
        <span class="form-hint">Its domain and firewall follow the port. Empty takes the next free one.</span>
      </div>
      <div class="form-group">
        <label class="form-label" for="ports-extra">More ports</label>
        <input type="text" id="ports-extra" name="extra" class="form-control" value="${escapeHtml(app.extra.join(', '))}" placeholder="3105, 3110-3112" autocomplete="off" ${free ? '' : 'disabled'}>
        <span class="form-hint">${free ? 'For a second service of the same app, such as query or voice. Up to 20. Restart it to use them.' : 'Set a port range for this server first: it is on this page, under Port range.'}</span>
        ${quick.length ? `<div class="port-chips" aria-label="Free ports">${quick.map((p) => `<button type="button" data-port="${p}" aria-pressed="false">${p}</button>`).join('')}</div>` : ''}
      </div>
      ${ips.length && app.kind !== 'database' ? `<div class="form-group">
        <label class="form-label" for="ports-ip">IP address</label>
        <select id="ports-ip" name="ip" class="form-control"><option value="">Every IP</option>${ips.map((a) => `<option value="${escapeHtml(a.ip)}" ${a.ip === app.ip ? 'selected' : ''}>${escapeHtml(a.ip)}${a.label ? ` (${escapeHtml(a.label)})` : ''}</option>`).join('')}</select>
      </div>` : ''}`,
    ready: (form) => {
      const extra = form.elements.extra;
      const chips = [...form.querySelectorAll('[data-port]')];
      const list = () => { try { return portList(extra.value); } catch (_) { return []; } };
      const sync = () => { const on = list(); chips.forEach((c) => c.setAttribute('aria-pressed', String(on.includes(Number(c.dataset.port))))); };
      extra.addEventListener('input', sync);
      chips.forEach((c) => c.addEventListener('click', () => {
        const p = Number(c.dataset.port);
        const now = list();
        extra.value = (now.includes(p) ? now.filter((x) => x !== p) : [...now, p].sort((a, b) => a - b)).join(', ');
        sync();
      }));
      sync();
    },
    save: async (form) => {
      const main = Number(form.elements.main.value) || null;
      const extra = free ? portList(form.elements.extra.value).filter((p) => p !== main) : app.extra;
      const ip = form.elements.ip?.value;
      const notes = [];
      if (main !== app.main) {
        const res = await api(`${base(app)}/port`, { method: 'PUT', body: { port: main }, timeoutMs: 600000 });
        notes.push(res?.linkedAppNeedsRestart ? 'Restart the app that uses this database.' : '');
      }
      if (extra.join() !== app.extra.join()) {
        await saveExtraPorts(app, extra);
        if (app.kind !== 'database' && app.running) notes.push('Restart it to use its new ports.');
      }
      if (ip !== undefined && ip !== (app.ip || '')) await api(`${base(app)}/ip`, { method: 'PUT', body: { ip } });
      await saved();
      return ['Saved.', ...notes].filter(Boolean).join(' ');
    },
  });
}
