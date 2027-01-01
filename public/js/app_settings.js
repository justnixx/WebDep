/**
 * Settings of an open app, game or database: one card per topic with its current values. A card
 * opens a window with just those fields. Websites and services use the same form as when they are
 * created, showing only the step the card is about, so there is one place that checks and saves.
 */

import { state, escapeHtml, getAppNodeLabel, getSelectedDatabase, getSelectedProject, isGameServer, setHtmlIfChanged } from './state.js';
import { api } from './api.js';
import { icon } from './icons.js';
import { reachOf } from './app_glance.js';
import { databaseScope, hasAnyPower, hasPower, isAdmin } from './permissions.js';
import { limitRows, openLimits } from './limit_window.js';
import { accessFields, openSettingWindow, readAccess, watchAccess } from './setting_window.js';
import { openDatabaseAddress, openDatabaseLink } from './db_settings.js';
import { renderPushDeploys } from './push_deploys.js';
import { cleanDomainList } from './create_form.js';

const byId = (id) => document.getElementById(id);
const TONE = { blue: '#45b8e0', violet: '#a778ff', grey: '#9aa3b2', green: '#4ade80', amber: '#e3b341', orange: '#ff9a5c', pink: '#f472b6' };

/** Opens the app's form with only one of its steps. `hide` names a part that has its own card. */
function editStep(p, step, title, text, hide = '') {
  const service = p.project_kind === 'service';
  const modal = byId(service ? 'modal-service' : 'modal-website');
  modal.dataset.only = step;
  modal.dataset.hide = hide;
  if (service) window.openEditServiceModal(p.id);
  else void window.openEditWebsiteModal(p.id);
  byId(service ? 'modal-service-title' : 'modal-website-title').textContent = title;
  byId(service ? 'modal-service-subtitle' : 'modal-website-subtitle').textContent = text;
}

// ---------- Address ----------
/** Domains, port and who can reach it: everything about the address of an app. */
function openAddress(p, { manage, domains }) {
  const before = (p.domains || []).filter(Boolean);
  const saved = { mode: p.access_mode || 'local', ips: p.allowed_ips };
  const game = isGameServer(p);
  openSettingWindow({
    title: 'Address',
    text: game ? `Where and by whom ${p.name} can be joined` : `Where and by whom ${p.name} can be reached`,
    body: `
      <div class="domain-and-port">
        <div class="form-group">
          <label class="form-label" for="setting-domain">Domains</label>
          <input type="text" id="setting-domain" name="domains" class="form-control" placeholder="example.com, www.example.com" autocomplete="off" spellcheck="false" value="${escapeHtml(before.join(', '))}" ${domains || manage ? '' : 'disabled'}>
        </div>
        <div class="form-group">
          <label class="form-label" for="setting-port">Port</label>
          <input type="number" id="setting-port" name="port" class="form-control" min="1" max="65535" value="${p.port || ''}" ${manage ? '' : 'disabled'}>
        </div>
        <span class="form-hint">For a domain, add an A record that points to this server's public IP address. HTTPS is set up and renewed by itself.</span>
      </div>
      ${manage ? accessFields(saved) : ''}
      ${domains ? '<details class="more-details"><summary>Web server config (Caddyfile)</summary><textarea class="form-control mono" rows="7" readonly data-caddy aria-label="Web server config">Loading</textarea></details>' : ''}`,
    ready: (form) => {
      if (manage) watchAccess(form);
      const config = form.querySelector('[data-caddy]');
      form.querySelector('details')?.addEventListener('toggle', async () => {
        try {
          config.value = (await api(`/api/projects/${p.id}/caddy`, { noCache: true })).config || 'None yet';
        } catch (err) { config.value = err.message; }
      }, { once: true });
    },
    save: async (form) => {
      const access = manage ? readAccess(form, saved) : null;
      if (manage && !access) return false;
      const list = cleanDomainList(form.elements.domains.value);
      const port = Number(form.elements.port.value);
      const newDomains = list.join() !== before.join();
      const change = {};
      if (manage && port && port !== Number(p.port)) change.port = port;
      if (access?.changed) Object.assign(change, { access_mode: access.mode, allowed_ips: access.ips });
      if (newDomains && !domains) change.domains = list;
      if (Object.keys(change).length) await api(`/api/projects/${p.id}`, { method: 'PUT', body: change });
      // After the port, so the web server sends visitors to the new one. This also applies its config.
      // Saving the same domains again is how to retry after the web server refused them.
      const again = !newDomains && !Object.keys(change).length && list.length > 0;
      if (domains && (newDomains || change.port || again)) await api(`/api/projects/${p.id}/caddy/apply`, { method: 'POST', body: { domains: list } });
      if (!newDomains && !Object.keys(change).length && !(domains && again)) return '';
      await window.loadProjects(true);
      return change.port && p.app_status === 'running' ? 'Saved. Restart it to use the new port.' : 'Saved.';
    },
  });
}

// ---------- Limits ----------
// Apps carry their limits; those of databases are only in the admin's list.
let dbLimits = new Map();

async function loadDatabaseLimits() {
  const { limits = [] } = await api('/api/limits', { noCache: true });
  dbLimits = new Map(limits.filter((l) => l.kind === 'database').map((l) => [l.id, l]));
  renderAppSettings();
}

const limitsOf = (kind, app) => (kind === 'database'
  ? dbLimits.get(app.id) || { cpu: 0, memoryMb: 0, diskMb: 0, backups: 0 }
  : { cpu: app.cpu_limit || 0, memoryMb: app.memory_limit_mb || 0, diskMb: app.disk_limit_mb || 0, backups: app.backup_limit || 0 });

function limitsCard(kind, app) {
  const limits = limitsOf(kind, app);
  const saved = kind === 'database' ? loadDatabaseLimits : () => window.loadProjects(true);
  return {
    id: 'limits', title: 'Limits', text: 'How much it may use', icon: 'gauge', tone: TONE.orange,
    rows: limitRows(limits),
    open: isAdmin() ? () => openLimits({ kind, id: app.id, name: app.name, limits, saved }) : null,
    words: 'ram processor storage',
  };
}

// ---------- Cards ----------
function appCards(p) {
  const service = p.project_kind === 'service';
  const game = isGameServer(p);
  const manage = hasPower(service ? 'services_manage' : 'projects_manage');
  const domainsPower = hasPower('domains');
  const uploaded = !p.repo_url || p.repo_url === 'local';
  const domains = (p.domains || []).filter(Boolean);
  return [
    {
      id: 'general', title: 'General', text: 'Name and server', icon: game ? 'gamepad' : 'globe', tone: TONE.blue,
      rows: [['Name', p.name], ['Server', getAppNodeLabel(p.node_id) || 'This server']],
      open: manage ? () => editStep(p, service ? 'Basics' : 'Type', 'General', 'The name shown in the panel', 'port') : null,
      words: 'rename title',
    },
    {
      id: 'address', title: 'Address', text: game ? 'Where and who can join' : 'Domain, port and access', icon: 'shield', tone: TONE.green,
      rows: [
        ...(domains.length ? domains.slice(0, 2).map((d, i) => [i ? 'And' : 'Domain', d]) : [['Domain', 'None yet']]),
        domains.length > 2 ? ['More domains', domains.length - 2] : null,
        ['Port', p.port || '–'],
        ['Who can reach the port', reachOf(p)],
        p.access_mode === 'allowlist' ? ['Allowed addresses', p.allowed_ips || 'None'] : null,
      ].filter(Boolean),
      open: manage || domainsPower ? () => openAddress(p, { manage, domains: domainsPower }) : null,
      words: 'dns ssl https certificate caddy caddyfile url website firewall ip whitelist allowlist public local open access',
    },
    {
      id: 'code', title: uploaded ? 'Files' : 'Code', text: uploaded ? 'You upload the files yourself' : 'Where it comes from', icon: uploaded ? 'folder' : 'github', tone: TONE.violet,
      rows: uploaded
        ? [['Source', 'Uploaded files'], ['GitHub', 'Not connected']]
        : [['Repository', p.repo_url.replace(/^https?:\/\/(www\.)?github\.com\//, '').replace(/\.git$/, '')], ['Branch', p.branch || 'main'], ['Deploy on every push', p.auto_deploy ? 'On' : 'Off']],
      open: !manage ? null : service && uploaded ? () => window.switchWebsiteTab('files') : () => editStep(p, 'Source', 'Code', `Where the code of ${p.name} comes from`),
      button: service && uploaded ? 'Open' : 'Edit',
      extra: !uploaded && manage && hasPower('deploy') ? [['webhook', 'Webhook for GitHub', () => openSettingWindow({
        title: 'Webhook', text: 'GitHub uses it to tell the panel about new commits', body: '<div id="push-webhook"></div>',
        ready: (form) => renderPushDeploys(form.querySelector('#push-webhook'), p),
      })]] : [],
      words: 'git github repo repository token push auto deploy webhook secret source',
    },
    {
      id: 'commands', title: 'Commands', text: game ? 'How the server installs and starts' : 'How it installs, builds and starts', icon: 'terminal', tone: TONE.grey,
      rows: [['Install', p.install_cmd || 'None'], ['Build', p.build_cmd || 'None'], ['Start', p.start_cmd || 'npm start']],
      open: manage ? () => editStep(p, 'Commands', 'Commands', 'Used at the next deploy or start') : null,
      words: 'npm java memory version players run detect',
    },
    !service && hasPower('env') ? {
      id: 'env', title: 'Variables', text: 'Keys and passwords of the app', icon: 'key', tone: TONE.pink,
      rows: [['File', '.env'], ['Shown to', 'People with the permission']], open: () => window.switchWebsiteTab('env'), button: 'Open', words: 'environment secret env',
    } : null,
    limitsCard('project', p),
  ];
}

function databaseCards(d) {
  const scope = databaseScope(d);
  const manage = hasPower('databases_manage', scope);
  const login = hasAnyPower(['databases_manage', 'env'], scope);
  return [
    {
      id: 'login', title: 'Login', text: 'Address, user and password', icon: 'key', tone: TONE.blue,
      rows: [['Database', d.dbName || 'app'], ['User', d.dbUser || 'app_user'], ['Password', '••••••••']],
      open: login ? () => window.showDatabaseDetails(d.id) : null, button: 'Show', words: 'credentials connection url string',
    },
    {
      id: 'link', title: 'Used by', text: 'The app that gets the login', icon: 'box', tone: TONE.green,
      rows: [['App', d.linkedProjectName || 'None'], ['Login added to', d.linkedProjectName ? "the app's variables" : '–']],
      open: manage ? () => openDatabaseLink(d) : null, words: 'link connect website service env',
    },
    {
      id: 'address', title: 'Address', text: 'Domain, port and access', icon: 'shield', tone: TONE.amber,
      rows: [['Domain', d.domain || 'None'], ['Port', d.port], ['Who can reach it', reachOf(d)], d.accessMode === 'allowlist' ? ['Allowed addresses', d.allowedIps] : null].filter(Boolean),
      open: manage ? () => openDatabaseAddress(d) : null, words: 'dns host firewall ip whitelist allowlist public local open outside',
    },
    isAdmin() ? limitsCard('database', d) : null,
  ];
}

let find = '';
let shown = [];
const hit = (text) => {
  const t = String(text);
  const at = find ? t.toLowerCase().indexOf(find) : -1;
  return at < 0 ? escapeHtml(t) : `${escapeHtml(t.slice(0, at))}<mark>${escapeHtml(t.slice(at, at + find.length))}</mark>${escapeHtml(t.slice(at + find.length))}`;
};

const cardHtml = (c) => `
  <section class="setting-card${c.open ? ' is-link' : ''}" style="--tone:${c.tone}" ${c.open ? `data-setting="${c.id}"` : ''}>
    <header><span class="tone-icon">${icon(c.icon, { size: 21 })}</span><div><h3>${hit(c.title)}</h3><p>${hit(c.text)}</p></div>${c.open ? `<button type="button" class="btn btn-secondary btn-sm" aria-label="${escapeHtml(`${c.button || 'Edit'}: ${c.title}`)}">${c.button || 'Edit'}</button>` : ''}</header>
    ${c.rows.map(([name, value]) => `<div class="kv"><span>${hit(name)}</span><b title="${escapeHtml(String(value))}">${hit(value)}</b></div>`).join('')}
    ${c.extra?.length ? `<div class="setting-card-more">${c.extra.map(([id, text]) => `<button type="button" class="btn btn-secondary btn-sm" data-setting-extra="${id}">${text}</button>`).join('')}</div>` : ''}
  </section>`;

export function renderAppSettings() {
  const box = byId('app-settings-cards');
  if (!box || state.currentView !== 'app-settings') return;
  const isDb = state.selectedEntityKind === 'database';
  const app = isDb ? getSelectedDatabase() : getSelectedProject();
  if (!app) return;
  const key = `${isDb ? 'db' : 'app'}:${app.id}`;
  if (box.dataset.app !== key) {
    box.dataset.app = key;
    find = '';
    byId('app-settings-find').value = '';
    if (isDb && isAdmin()) loadDatabaseLimits().catch(() => { /* the card says "No limit" until then */ });
  }
  shown = (isDb ? databaseCards(app) : appCards(app)).filter(Boolean);
  const match = (c) => !find || [c.title, c.text, c.words, ...c.rows.flat(), ...(c.extra || []).map((x) => x[1])].join(' ').toLowerCase().includes(find);
  const cards = shown.filter(match);
  setHtmlIfChanged(box, (cards.length && `<div class="setting-grid">${cards.map(cardHtml).join('')}</div>`)
    || `<div class="empty-state"><h3>Nothing found</h3><p>Try another word, like port, domain or memory.</p></div>`);
}
window.renderAppSettings = renderAppSettings;

byId('app-settings-find')?.addEventListener('input', (e) => {
  find = e.target.value.trim().toLowerCase();
  renderAppSettings();
});

byId('app-settings-cards')?.addEventListener('click', (e) => {
  const extra = e.target.closest('[data-setting-extra]');
  if (extra) {
    shown.flatMap((c) => c.extra || []).find(([id]) => id === extra.dataset.settingExtra)?.[2]();
    return;
  }
  const card = e.target.closest('[data-setting]');
  if (card) shown.find((c) => c.id === card.dataset.setting)?.open?.();
});
