/**
 * Dropdowns in the panel's own look. The browser draws the list of a <select> itself and ignores
 * the theme, so the list is drawn here instead. The <select> stays the real field: it keeps its
 * value and sends the same events, and no other code has to know about this.
 *
 * A text field can have the same list as suggestions, see `setSuggestions`. Anything else can still
 * be typed there: a click shows all of them, typing leaves the ones that match.
 */

let menu = null;
let field = null;
let active = -1;
let typed = '';
let typedAt = 0;

const usable = (el) => el instanceof HTMLSelectElement && !el.multiple && !el.disabled;
const suggestions = new WeakMap();
const suggests = (el) => el instanceof HTMLInputElement && !el.disabled && !el.readOnly && Boolean(suggestions.get(el)?.length);
/** What was typed since the suggestions opened; empty shows all of them. */
let filter = '';

function options() {
  if (field instanceof HTMLSelectElement) return [...field.options].filter((o) => !o.hidden);
  const now = field.value.trim();
  return suggestions.get(field)
    .filter((name) => name.toLowerCase().includes(filter))
    .map((name) => ({ value: name, textContent: name, selected: name === now, disabled: false }));
}

/** Gives a text field a list to pick from. An empty list makes it a plain field again. */
export function setSuggestions(input, names) {
  if (field === input) close();
  suggestions.set(input, names);
  input.classList.toggle('has-suggestions', names.length > 0);
  input.autocomplete = 'off';
  if (names.length) {
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-autocomplete', 'list');
    input.setAttribute('aria-expanded', 'false');
  } else {
    for (const name of ['role', 'aria-autocomplete', 'aria-expanded']) input.removeAttribute(name);
  }
}

function close() {
  if (!menu) return;
  menu.remove();
  if (suggests(field)) field.setAttribute('aria-expanded', 'false');
  else field.removeAttribute('aria-expanded');
  field.removeAttribute('aria-controls');
  field.removeAttribute('aria-activedescendant');
  menu = null;
  field = null;
  filter = '';
}

function mark(index, scroll = true) {
  const rows = [...menu.children];
  if (!rows[index] || rows[index].disabled) return;
  active = index;
  rows.forEach((row, i) => row.classList.toggle('is-active', i === index));
  if (suggests(field)) field.setAttribute('aria-activedescendant', rows[index].id);
  if (scroll) rows[index].scrollIntoView({ block: 'nearest' });
}

function choose(index) {
  const el = field;
  const option = options()[index];
  close();
  el.focus({ preventScroll: true });
  if (!option || option.disabled || el.value === option.value) return;
  el.value = option.value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

/** Below the field, or above it when there is more room. Long lists scroll inside. */
function place() {
  const box = field.getBoundingClientRect();
  // Without the part a phone's keyboard covers.
  const below = (window.visualViewport?.height ?? window.innerHeight) - box.bottom - 14;
  const above = box.top - 14;
  menu.style.minWidth = `${Math.max(box.width, 150)}px`;
  menu.style.maxWidth = `${Math.max(box.width, Math.min(420, window.innerWidth - 20))}px`;
  const up = below < Math.min(menu.scrollHeight, 240) && above > below;
  menu.style.maxHeight = `${Math.min(320, up ? above : below)}px`;
  menu.style.left = `${Math.max(10, Math.min(box.left, window.innerWidth - menu.offsetWidth - 10))}px`;
  menu.style.top = `${up ? box.top - menu.offsetHeight - 6 : box.bottom + 6}px`;
}

function open(el, typedText = '') {
  close();
  field = el;
  filter = typedText.trim().toLowerCase();
  active = -1;
  if (suggests(el) && !options().length) {
    field = null;
    return;
  }
  field.focus({ preventScroll: true });
  field.setAttribute('aria-expanded', 'true');
  menu = document.createElement('div');
  menu.className = 'select-menu';
  menu.id = 'select-menu';
  menu.setAttribute('role', 'listbox');
  menu.append(...options().map((option, i) => {
    const row = document.createElement('button');
    row.type = 'button';
    row.id = `select-menu-${i}`;
    row.tabIndex = -1;
    row.disabled = option.disabled;
    row.setAttribute('role', 'option');
    row.setAttribute('aria-selected', String(option.selected));
    row.textContent = option.textContent.trim();
    return row;
  }));
  document.body.append(menu);
  place();
  const selected = options().findIndex((o) => o.selected);
  if (!suggests(el)) {
    mark(Math.max(0, selected));
    return;
  }
  el.setAttribute('aria-controls', menu.id);
  // Nothing is marked while typing, so Enter never replaces what was typed.
  if (!filter) mark(selected);
}

document.addEventListener('click', (e) => { if (suggests(e.target) && field !== e.target) open(e.target); });
document.addEventListener('input', (e) => {
  // Not for a value that was picked from the list or filled in by the page.
  if (e.isTrusted && suggests(e.target)) open(e.target, e.target.value);
});

// Taking these events away keeps the browser from opening its own list.
document.addEventListener('mousedown', (e) => {
  if (menu?.contains(e.target)) {
    e.preventDefault();
    return;
  }
  if (field && field === e.target && suggests(field)) return;
  const el = e.target.closest?.('select');
  if (!usable(el) || e.button !== 0) {
    close();
    return;
  }
  e.preventDefault();
  // Chosen with the mouse or a finger: no keyboard ring around the field afterwards.
  el.dataset.pointer = '';
  if (field === el) close();
  else open(el);
}, true);

let touch = null;
document.addEventListener('touchstart', (e) => {
  const t = e.touches[0];
  touch = { x: t.clientX, y: t.clientY };
}, { passive: true, capture: true });
document.addEventListener('touchend', (e) => {
  const el = e.target.closest?.('select');
  const t = e.changedTouches[0];
  if (!usable(el) || !touch || Math.hypot(t.clientX - touch.x, t.clientY - touch.y) > 10) return;
  e.preventDefault();
  el.dataset.pointer = '';
  if (field === el) close();
  else open(el);
}, { passive: false, capture: true });
document.addEventListener('focusout', (e) => { if (e.target instanceof HTMLSelectElement) delete e.target.dataset.pointer; });

document.addEventListener('click', (e) => {
  const row = menu && e.target.closest?.('.select-menu button');
  if (row) choose([...menu.children].indexOf(row));
});
document.addEventListener('mousemove', (e) => {
  const row = menu && e.target.closest?.('.select-menu button');
  if (row) mark([...menu.children].indexOf(row), false);
});

document.addEventListener('keydown', (e) => {
  if (e.target instanceof HTMLSelectElement) delete e.target.dataset.pointer;
  if (!menu) {
    if (suggests(e.target) && e.key === 'ArrowDown') {
      e.preventDefault();
      open(e.target);
      return;
    }
    if (usable(e.target) && !e.ctrlKey && !e.metaKey && ['Enter', ' ', 'ArrowDown', 'ArrowUp'].includes(e.key)) {
      e.preventDefault();
      e.stopPropagation();
      open(e.target);
    }
    return;
  }
  if (e.key === 'Tab') {
    close();
    return;
  }
  // In a text field the other keys go on writing, and Enter without a marked row is the form's.
  if (suggests(field) && !(['Escape', 'ArrowDown', 'ArrowUp'].includes(e.key) || (e.key === 'Enter' && active >= 0))) return;
  // Escape closes only the list, not the window it is in.
  e.stopPropagation();
  const count = menu.children.length;
  const step = (from, by) => {
    for (let i = from + by; i >= 0 && i < count; i += by) if (!menu.children[i].disabled) return i;
    return active;
  };
  if (e.key === 'Escape') close();
  else if (e.key === 'Enter' || e.key === ' ') choose(active);
  else if (e.key === 'ArrowDown') mark(step(active, 1));
  else if (e.key === 'ArrowUp') mark(step(active, -1));
  else if (e.key === 'Home') mark(step(-1, 1));
  else if (e.key === 'End') mark(step(count, -1));
  else if (e.key.length === 1) {
    typed = Date.now() - typedAt < 800 ? typed + e.key.toLowerCase() : e.key.toLowerCase();
    typedAt = Date.now();
    const hit = [...menu.children].findIndex((row) => !row.disabled && row.textContent.toLowerCase().startsWith(typed));
    if (hit >= 0) mark(hit);
  } else return;
  e.preventDefault();
}, true);

/** A phone's keyboard moves and resizes the page when a text field gets the focus: its list stays. */
function moved() {
  if (!menu) return;
  if (suggests(field)) place();
  else close();
}
document.addEventListener('scroll', (e) => { if (!menu?.contains(e.target)) moved(); }, true);
window.addEventListener('resize', moved);
window.visualViewport?.addEventListener('resize', moved);
document.addEventListener('focusout', (e) => { if (menu && field === e.target && suggests(field)) close(); });
window.addEventListener('blur', close);
