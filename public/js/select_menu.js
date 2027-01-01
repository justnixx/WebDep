/**
 * Dropdowns in the panel's own look. The browser draws the list of a <select> itself and ignores
 * the theme, so the list is drawn here instead. The <select> stays the real field: it keeps its
 * value and sends the same events, and no other code has to know about this.
 */

let menu = null;
let field = null;
let active = -1;
let typed = '';
let typedAt = 0;

const usable = (el) => el instanceof HTMLSelectElement && !el.multiple && !el.disabled;
const options = () => [...field.options].filter((o) => !o.hidden);

function close() {
  if (!menu) return;
  menu.remove();
  field.removeAttribute('aria-expanded');
  menu = null;
  field = null;
}

function mark(index, scroll = true) {
  const rows = [...menu.children];
  if (!rows[index] || rows[index].disabled) return;
  active = index;
  rows.forEach((row, i) => row.classList.toggle('is-active', i === index));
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
  const below = window.innerHeight - box.bottom - 14;
  const above = box.top - 14;
  menu.style.minWidth = `${Math.max(box.width, 150)}px`;
  menu.style.maxWidth = `${Math.max(box.width, Math.min(420, window.innerWidth - 20))}px`;
  const up = below < Math.min(menu.scrollHeight, 240) && above > below;
  menu.style.maxHeight = `${Math.min(320, up ? above : below)}px`;
  menu.style.left = `${Math.max(10, Math.min(box.left, window.innerWidth - menu.offsetWidth - 10))}px`;
  menu.style.top = `${up ? box.top - menu.offsetHeight - 6 : box.bottom + 6}px`;
}

function open(el) {
  close();
  field = el;
  field.focus({ preventScroll: true });
  field.setAttribute('aria-expanded', 'true');
  menu = document.createElement('div');
  menu.className = 'select-menu';
  menu.setAttribute('role', 'listbox');
  menu.append(...options().map((option) => {
    const row = document.createElement('button');
    row.type = 'button';
    row.tabIndex = -1;
    row.disabled = option.disabled;
    row.setAttribute('role', 'option');
    row.setAttribute('aria-selected', String(option.selected));
    row.textContent = option.textContent.trim();
    return row;
  }));
  document.body.append(menu);
  place();
  mark(Math.max(0, options().findIndex((o) => o.selected)));
}

// Taking these events away keeps the browser from opening its own list.
document.addEventListener('mousedown', (e) => {
  if (menu?.contains(e.target)) {
    e.preventDefault();
    return;
  }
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

document.addEventListener('scroll', (e) => { if (menu && !menu.contains(e.target)) close(); }, true);
window.addEventListener('resize', close);
window.addEventListener('blur', close);
