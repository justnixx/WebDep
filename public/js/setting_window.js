/** The small window a setting card opens: a few fields and Save. */

import { closeModal, escapeHtml, openModal, setBtnLoading } from './state.js';
import { toast } from './api.js';

const byId = (id) => document.getElementById(id);
let onSave = null;

/**
 * `body` is ready HTML. `save(form)` returns the message to show, or false to keep the window open.
 * Without `save` the window only shows something.
 */
export function openSettingWindow({ title, text = '', body, save = null, saveText = 'Save', ready = null }) {
  byId('setting-title').textContent = title;
  byId('setting-text').textContent = text;
  byId('setting-form').innerHTML = body;
  onSave = save;
  const btn = byId('setting-save');
  btn.hidden = !save;
  btn.textContent = saveText;
  btn.dataset.text = saveText;
  byId('setting-cancel').textContent = save ? 'Cancel' : 'Close';
  ready?.(byId('setting-window'));
  openModal('modal-setting');
}

byId('setting-window')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!onSave) return;
  const btn = byId('setting-save');
  setBtnLoading(btn, true, btn.dataset.text);
  try {
    const message = await onSave(e.target);
    if (message === false) return;
    closeModal('modal-setting');
    if (message) toast(message, 'success');
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    setBtnLoading(btn, false, btn.dataset.text);
  }
});

const CHOICES = [
  ['local', 'Only this server', 'The safest. Your apps, your other servers and your domain still reach it.'],
  ['allowlist', 'Chosen addresses', 'Only the IP addresses you enter.'],
  ['public', 'Everyone', 'Anyone on the internet can reach the port.'],
];

/** "Who can reach the port" with its address list. `note` is shown under the list, `warning` with "Everyone". */
export function accessFields({ mode, ips, note = '', warning = '' }) {
  return `
    <fieldset class="form-group access-pick"><legend class="form-label">Who can reach the port</legend>
      ${CHOICES.map(([value, name, text]) => `<label><input type="radio" name="access" value="${value}" ${mode === value ? 'checked' : ''}><span><strong>${name}</strong><small>${text}</small></span></label>`).join('')}
    </fieldset>
    <div class="form-group" data-access="allowlist">
      <label class="form-label" for="setting-ips">Allowed addresses</label>
      <textarea id="setting-ips" name="ips" class="form-control" rows="2" placeholder="203.0.113.9, 198.51.100.0/24">${escapeHtml(ips || '')}</textarea>
      <span class="form-hint">Separate them with commas or new lines.${note}</span>
    </div>
    ${warning ? `<p class="page-note is-warning" data-access="public">${warning}</p>` : ''}`;
}

/** Shows only the fields of the chosen access. */
export function watchAccess(form) {
  const sync = () => form.querySelectorAll('[data-access]').forEach((el) => { el.hidden = el.dataset.access !== form.elements.access.value; });
  form.addEventListener('change', sync);
  sync();
}

const tidy = (list) => String(list || '').split(/[,;\n]/).map((x) => x.trim()).filter(Boolean).join(', ');

/** `{ mode, ips, changed }`, or null (with a message) when the address list is missing. */
export function readAccess(form, saved) {
  const mode = form.elements.access.value;
  const ips = mode === 'allowlist' ? tidy(form.elements.ips.value) : '';
  if (mode === 'allowlist' && !ips) {
    toast('Enter at least one IP address that may reach the port.', 'warning');
    form.elements.ips.focus();
    return null;
  }
  return { mode, ips, changed: mode !== saved.mode || (mode === 'allowlist' && ips !== tidy(saved.ips)) };
}
