/** The window that sets how much an app or database may use. Opened from its Settings and from App Configs. */

import { api } from './api.js';
import { diskToMb, mbToDisk, positiveInt } from './limits_fields.js';
import { openSettingWindow } from './setting_window.js';

/** `limits` in words, as `[[name, value], …]`. */
export function limitRows(limits) {
  const disk = mbToDisk(limits.diskMb);
  return [
    ['CPU', limits.cpu ? `${limits.cpu}%` : 'No limit'],
    ['Memory', limits.memoryMb ? `${limits.memoryMb} MB` : 'No limit'],
    ['Disk', limits.diskMb ? `${disk.value} ${disk.unit}` : 'No limit'],
    ['Backups to keep', limits.backups || 'No limit'],
  ];
}

/** `kind`: 'database', or anything else for an app. `saved` runs after saving, before the window closes. */
export function openLimits({ kind, id, name, limits, saved }) {
  const disk = mbToDisk(limits.diskMb);
  const number = (field, label, value, step, hint = '') => `<div class="form-group"><label class="form-label" for="limit-${field}">${label}</label><input type="number" id="limit-${field}" name="${field}" class="form-control" min="0" step="${step}" value="${value || ''}" placeholder="No limit">${hint ? `<span class="form-hint">${hint}</span>` : ''}</div>`;
  openSettingWindow({
    title: 'Limits',
    text: `How much ${name} may use. Empty means no limit.`,
    body: `<div class="grid-2 tight">
      ${number('cpu', 'CPU (%)', limits.cpu, 10, '100 is one whole core')}
      ${number('memoryMb', 'Memory (MB)', limits.memoryMb, 64)}
      <div class="form-group"><label class="form-label" for="limit-disk">Disk</label><div class="input-row"><input type="number" id="limit-disk" name="disk" class="form-control" min="0" value="${disk.value}" placeholder="No limit"><select name="unit" class="form-control limit-unit" aria-label="Disk size unit"><option ${disk.unit === 'MB' ? 'selected' : ''}>MB</option><option ${disk.unit === 'GB' ? 'selected' : ''}>GB</option></select></div><span class="form-hint">It is stopped if it grows past this</span></div>
      ${number('backups', 'Backups to keep', limits.backups, 1)}
    </div>`,
    save: async (form) => {
      const v = (field) => form.elements[field].value;
      const body = { cpu: positiveInt(v('cpu')), memoryMb: positiveInt(v('memoryMb')), diskMb: diskToMb(v('disk'), v('unit')), backups: positiveInt(v('backups')) };
      const res = await api(`/api/${kind === 'database' ? 'databases' : 'projects'}/${id}/limits`, { method: 'PUT', body, timeoutMs: 600000 });
      await saved();
      return res?.appliesOnRestart ? 'Saved. CPU and memory apply the next time the database starts.' : 'Limits saved.';
    },
  });
}
