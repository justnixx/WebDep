/**
 * What the pages behind the Admin tiles share: each page wears the icon and colour of its tile,
 * lists show apps with their logo, and an empty list says so in a friendly way.
 */

import { state, escapeHtml, isGameServer } from './state.js';
import { icon } from './icons.js';
import { appStack } from './app_stack.js';
import { gameForType, gameMarkHtml } from './games.js';
import { engineMeta } from './db_engines.js';
import { cardTones } from './tones.js';

/** The colour of an app or database, the same as on its card. */
export function appTone(kind, id) {
  const isDb = kind === 'database';
  return cardTones((isDb ? state.databases : state.projects) || [], isDb ? 'database' : 'project')[id] || '#9aa3b2';
}

/** The logo of an app or database in its own colour. `kind`: 'database', or anything else for an app. */
export function appMark(kind, id) {
  const isDb = kind === 'database';
  const list = (isDb ? state.databases : state.projects) || [];
  const app = list.find((x) => Number(x.id) === Number(id));
  if (!app) return `<span class="tone-icon" style="--tone:#9aa3b2">${icon(isDb ? 'database' : 'globe', { size: 20 })}</span>`;
  const mark = isDb ? icon(engineMeta(app).icon, { size: 20 })
    : isGameServer(app) ? gameMarkHtml(gameForType(app.project_type), 20)
      : icon(appStack(app).icon, { size: 20 });
  return `<span class="tone-icon" style="--tone:${appTone(kind, app.id)}">${mark}</span>`;
}

/** Table cell with the logo, the name and a quiet second line. */
export function appCell(kind, id, name, sub = '') {
  return `<span class="table-app">${appMark(kind, id)}<span class="table-app-name"><strong>${escapeHtml(name)}</strong>${sub ? `<small>${escapeHtml(sub)}</small>` : ''}</span></span>`;
}

/** A table with nothing in it: the column names are hidden and this takes their place. */
export function emptyRow(columns, iconName, title, text = '') {
  return `<tr class="empty-row"><td colspan="${columns}"><div class="empty-state"><span class="tone-icon tone-icon-lg">${icon(iconName, { size: 28 })}</span><h3>${escapeHtml(title)}</h3>${text ? `<p>${escapeHtml(text)}</p>` : ''}</div></td></tr>`;
}

// Each page takes the icon and colour of the tile that opens it.
document.querySelectorAll('#nav-group-admin .tile[data-view]').forEach((tile) => {
  const page = document.getElementById(`view-${tile.dataset.view}`);
  const title = page?.querySelector('.view-title-group');
  const mark = tile.querySelector('.tone-icon')?.cloneNode(true);
  if (!title || !mark) return;
  page.style.setProperty('--tone', tile.style.getPropertyValue('--tone'));
  page.classList.add('admin-page');
  mark.classList.add('tone-icon-lg', 'page-mark');
  title.prepend(mark);
});

const engineLogo = document.getElementById('postgres-logo');
if (engineLogo) engineLogo.innerHTML = icon('postgres', { size: 30 });
