/**
 * Database › Settings › Address: who can reach the database, and its own domain. New access rules
 * restart a running database, so that is said (and asked) before saving.
 */

import { escapeHtml, getNodeEffectivePublicIp, setBtnLoading, showConfirmDialog, state } from './state.js';
import { api, toast } from './api.js';

const saved = (d) => ({
  mode: d.accessMode || d.access_mode || 'local',
  ips: d.allowedIps || d.allowed_ips || '',
  domain: d.domain || '',
});

const tidy = (list) => String(list).split(/[,;\n]/).map((x) => x.trim()).filter(Boolean).join(', ');

function dnsHint(d) {
  const nodes = state.nodes || [];
  const nodeId = d.nodeId ?? d.node_id;
  const node = nodes.find((n) => (nodeId ? Number(n.id) === Number(nodeId) : n.isLocal));
  const ip = node ? getNodeEffectivePublicIp(node) : '';
  return `At your domain provider, add an A record for this name that points to ${ip ? `<code>${escapeHtml(ip)}</code>` : "this server's public IP address"}. With Cloudflare, choose "DNS only".`;
}

export function renderDatabaseAccess(host, d, allowed) {
  if (!host) return;
  if (!allowed) {
    host.innerHTML = '<p class="acct-muted">You do not have permission to change this database’s settings.</p>';
    return;
  }
  const now = saved(d);
  // Redrawn only when the saved values change, so nothing is lost while someone types.
  const key = JSON.stringify([d.id, now]);
  const current = host.querySelector('#db-access-form');
  if (current?.dataset.key === key) return;

  const option = (value, label) => `<option value="${value}"${now.mode === value ? ' selected' : ''}>${label}</option>`;
  const redis = d.engine === 'redis';
  host.innerHTML = `
    <form class="card pad" id="db-access-form" novalidate>
      <div class="card-heading-row"><h2 class="card-heading">Address</h2></div>
      <div class="form-group">
        <label class="form-label" for="db-access-mode">Who can reach it</label>
        <select id="db-access-mode" class="form-control">
          ${option('local', 'Only this server (safest)')}
          ${option('allowlist', 'Chosen addresses')}
          ${option('public', 'Everyone')}
        </select>
        <span class="form-hint">Your apps on this server and on your other servers in the panel can always use it.</span>
      </div>
      <div class="form-group" id="db-access-ips-wrap">
        <label class="form-label" for="db-access-ips">Allowed addresses</label>
        <textarea id="db-access-ips" class="form-control" rows="2" placeholder="IP addresses or ranges, such as 203.0.113.9">${escapeHtml(now.ips)}</textarea>
        <span class="form-hint">Separate them with commas or new lines.${redis ? ' Redis leaves this list to the server\'s firewall (ufw), so the firewall must be on.' : ''}</span>
      </div>
      <p class="page-note" id="db-access-open-note">Anyone on the internet can try to sign in. Use a long password, or choose addresses instead.</p>
      <div class="form-group">
        <label class="form-label" for="db-access-domain">Domain <span class="acct-muted">(optional)</span></label>
        <input type="text" id="db-access-domain" class="form-control" placeholder="db.example.com" autocomplete="off" spellcheck="false" value="${escapeHtml(now.domain)}">
        <span class="form-hint">Used in the outside connection address, together with port ${Number(d.port) || ''}. <span id="db-access-dns">${dnsHint(d)}</span></span>
        <span class="form-hint" id="db-access-domain-note">The domain does not open the database by itself: outside programs also need "Chosen addresses" or "Everyone".</span>
      </div>
      <button type="submit" class="btn btn-primary" id="db-access-save">Save</button>
    </form>`;

  const form = host.querySelector('#db-access-form');
  form.dataset.key = key;
  const mode = form.querySelector('#db-access-mode');
  const ips = form.querySelector('#db-access-ips');
  const domain = form.querySelector('#db-access-domain');
  const sync = () => {
    form.querySelector('#db-access-ips-wrap').hidden = mode.value !== 'allowlist';
    form.querySelector('#db-access-open-note').hidden = mode.value !== 'public';
    form.querySelector('#db-access-domain-note').hidden = mode.value !== 'local' || !domain.value.trim();
  };
  mode.addEventListener('change', sync);
  domain.addEventListener('input', sync);
  sync();

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const next = { mode: mode.value, ips: mode.value === 'allowlist' ? tidy(ips.value) : '', domain: domain.value.trim() };
    if (next.mode === 'allowlist' && !next.ips) {
      toast('Enter at least one IP address that may reach the database.', 'warning');
      ips.focus();
      return;
    }
    const rulesChange = next.mode !== now.mode || next.ips !== tidy(now.ips);
    if (!rulesChange && next.domain === now.domain) {
      toast('Nothing to change.', 'info');
      return;
    }
    const opening = next.mode === 'public' && now.mode !== 'public';
    const restarts = rulesChange && d.status === 'running';
    if (opening || restarts) {
      const ok = await showConfirmDialog({
        title: opening ? 'Open the database to everyone' : 'Change who can reach it',
        message: [
          opening ? `Anyone on the internet will be able to try to sign in to "${d.name}".` : '',
          restarts ? 'The database restarts to use the new rules. Apps lose their connection for a few seconds.' : '',
        ].filter(Boolean).join('\n\n'),
        confirmText: restarts ? 'Save and restart' : 'Save',
        danger: opening,
      });
      if (!ok) return;
    }
    const btn = form.querySelector('#db-access-save');
    setBtnLoading(btn, true, 'Save');
    try {
      const res = await api(`/api/databases/${d.id}/access`, {
        method: 'PUT',
        body: { accessMode: next.mode, allowedIps: next.ips, domain: next.domain },
        timeoutMs: 600000, // a restart can take a while
      });
      toast(res.restarted ? 'Saved. The database restarted with the new rules.' : 'Saved.', 'success');
      if (res.firewallNote) toast(`The firewall could not be changed: ${res.firewallNote}`, 'warning');
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      setBtnLoading(btn, false, 'Save');
      await window.loadDatabases?.();
      window.renderCurrentView?.();
    }
  });
}
