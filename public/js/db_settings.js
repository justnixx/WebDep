/** The windows behind a database's setting cards. */

import { escapeHtml, getNodeEffectivePublicIp, showConfirmDialog, state } from './state.js';
import { api, toast } from './api.js';
import { hasPower, isAdmin } from './permissions.js';
import { accessFields, openSettingWindow, readAccess, watchAccess } from './setting_window.js';

const reload = () => window.loadDatabases?.(true);

/** Domain, port and who can reach it: everything about the address of a database. */
export function openDatabaseAddress(d) {
  const node = (state.nodes || []).find((n) => (d.nodeId ? Number(n.id) === Number(d.nodeId) : n.isLocal));
  const ip = node ? getNodeEffectivePublicIp(node) : '';
  const admin = isAdmin();
  const saved = { mode: d.accessMode || 'local', ips: d.allowedIps };
  openSettingWindow({
    title: 'Address',
    text: `Where and by whom ${d.name} can be reached`,
    body: `
      <div class="domain-and-port">
        <div class="form-group">
          <label class="form-label" for="setting-domain">Domain</label>
          <input type="text" id="setting-domain" name="domain" class="form-control" placeholder="db.example.com" autocomplete="off" spellcheck="false" value="${escapeHtml(d.domain || '')}">
        </div>
        <div class="form-group">
          <label class="form-label" for="setting-port">Port</label>
          <input type="number" id="setting-port" name="port" class="form-control" min="1" max="65535" value="${d.port}" ${admin ? '' : 'disabled title="Only an admin can change the port"'}>
        </div>
        <span class="form-hint">For a domain, add an A record that points to ${ip ? `<code>${escapeHtml(ip)}</code>` : "this server's public IP address"}. With Cloudflare, choose "DNS only".</span>
      </div>
      ${accessFields({ ...saved, note: ' They can only connect encrypted (TLS).', warning: 'Anyone can try to sign in, but only encrypted (TLS). Use a long password, or choose addresses instead.' })}`,
    ready: watchAccess,
    save: async (form) => {
      const access = readAccess(form, saved);
      if (!access) return false;
      const domain = form.elements.domain.value.trim();
      const port = Number(form.elements.port.value);
      const newPort = admin && port && port !== Number(d.port);
      const opening = access.changed && access.mode === 'public';
      const restarts = (access.changed || newPort) && d.status === 'running';
      if (opening || restarts) {
        const ok = await showConfirmDialog({
          title: opening ? 'Open the database to everyone' : 'Restart the database',
          message: [
            opening ? `Anyone on the internet will be able to try to sign in to "${d.name}".` : '',
            access.changed && access.mode !== 'local' ? 'Programs outside this server must connect with encryption (TLS). The address under Show login already asks for it.' : '',
            restarts ? 'The database restarts to use the new address. Apps lose their connection for a few seconds.' : '',
          ].filter(Boolean).join('\n\n'),
          confirmText: restarts ? 'Save and restart' : 'Save',
          danger: opening,
        });
        if (!ok) return false;
      }
      const timeoutMs = 600000; // a restart can take a while
      let message = '';
      if (access.changed || domain !== (d.domain || '')) {
        const res = await api(`/api/databases/${d.id}/access`, { method: 'PUT', body: { accessMode: access.mode, allowedIps: access.ips, domain }, timeoutMs });
        if (res.firewallNote) toast(`The firewall could not be changed: ${res.firewallNote}`, 'warning');
        message = 'Saved.';
      }
      if (newPort) {
        const res = await api(`/api/databases/${d.id}/port`, { method: 'PUT', body: { port }, timeoutMs });
        message = res.linkedAppNeedsRestart ? 'Saved. Restart the app that uses it, so it finds the new port.' : 'Saved.';
      }
      await reload();
      return message;
    },
  });
}

export function openDatabaseLink(d) {
  const apps = (state.projects || []).filter((p) => p.id === d.linkedProjectId || hasPower('env', { projectId: p.id }));
  openSettingWindow({
    title: 'Used by',
    text: 'The app that gets the login of this database',
    body: `
      <div class="form-group">
        <label class="form-label" for="db-link-app">App</label>
        <select id="db-link-app" name="app" class="form-control">
          <option value="">No app</option>
          ${apps.map((p) => `<option value="${p.id}" ${p.id === d.linkedProjectId ? 'selected' : ''}>${escapeHtml(p.name)}</option>`).join('')}
        </select>
        <span class="form-hint">The connection address, user and password are written into the app's variables. Choosing another app or "No app" removes them from the old one. Restart the app to use them.</span>
      </div>`,
    save: async (form) => {
      const next = Number(form.elements.app.value) || null;
      if (next === (d.linkedProjectId || null)) return '';
      // The old app must not keep the login.
      if (d.linkedProjectId) await api(`/api/databases/${d.id}/unlink`, { method: 'POST', body: {} });
      if (next) await api(`/api/databases/${d.id}/link`, { method: 'POST', body: { projectId: next } });
      await reload();
      return next ? 'Saved. Restart the app to use the login.' : 'Saved. The login was removed from the app.';
    },
  });
}
