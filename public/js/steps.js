/**
 * Long windows are split into short steps, so nothing has to scroll. A window lists its steps as
 * `.steps > .step[data-title]`; this module adds the row of step names and the Back / Next buttons.
 * A step without anything to fill in (hidden by another choice) leaves the row.
 * Inside an app's Settings tab the same form is shown in full, without steps.
 */

const current = new WeakMap();

const rootOf = (modal) => modal.querySelector('.steps');

function shown(el, root) {
  for (let node = el; node && node !== root; node = node.parentElement) {
    if (node.hidden || getComputedStyle(node).display === 'none') return false;
  }
  return true;
}

function titleOf(step, modal) {
  if (modal.classList.contains('is-game-mode') && step.dataset.titleGame) return step.dataset.titleGame;
  return step.dataset.title;
}

function usable(modal) {
  const root = rootOf(modal);
  return [...root.querySelectorAll('.step')].filter((s) => titleOf(s, modal) !== '-'
    && shown(s.parentElement, root)
    && [...s.querySelectorAll('input:not([type="hidden"]), select, textarea, button, .step-content')].some((el) => shown(el, s)));
}

function footerButtons(modal) {
  const footer = modal.querySelector('.modal-footer');
  if (!footer || rootOf(modal).dataset.steps === 'view') return {};
  let back = footer.querySelector('.step-back');
  if (!back) {
    footer.insertAdjacentHTML('afterbegin', '<button type="button" class="btn btn-secondary step-back">Back</button>');
    back = footer.querySelector('.step-back');
    const main = footer.querySelector('.btn-primary');
    main?.insertAdjacentHTML('beforebegin', '<button type="button" class="btn btn-secondary step-next">Next</button>');
    back.addEventListener('click', () => move(modal, -1));
    footer.querySelector('.step-next')?.addEventListener('click', () => move(modal, 1));
  }
  return { back, next: footer.querySelector('.step-next') };
}

/** Draws the row of steps again and keeps the open one, or the first when it is gone. */
export function refreshSteps(modal) {
  const root = rootOf(modal);
  if (!root || modal.querySelector('.modal-container.is-embedded')) return;
  const steps = usable(modal);
  if (!steps.length) return;
  let open = current.get(modal);
  if (!steps.includes(open)) [open] = steps;
  current.set(modal, open);

  let row = modal.querySelector('.step-tabs');
  if (!row) {
    row = document.createElement('div');
    row.className = 'step-tabs';
    row.setAttribute('role', 'tablist');
    modal.querySelector('.modal-body').before(row);
    row.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-step]');
      if (btn) showStep(modal, usable(modal)[Number(btn.dataset.step)]);
    });
  }
  const names = steps.map((s) => titleOf(s, modal));
  if (row.dataset.names !== names.join('|')) {
    row.dataset.names = names.join('|');
    row.replaceChildren(...names.map((name, i) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.step = String(i);
      btn.setAttribute('role', 'tab');
      btn.textContent = name;
      return btn;
    }));
  }
  row.hidden = steps.length < 2;
  const at = steps.indexOf(open);
  [...row.children].forEach((b, i) => b.setAttribute('aria-selected', String(i === at)));
  root.querySelectorAll('.step').forEach((s) => s.classList.toggle('is-open', s === open));
  const { back, next } = footerButtons(modal);
  if (back) back.hidden = at === 0;
  if (next) next.hidden = at === steps.length - 1;
}

export function showStep(modal, step) {
  if (!step) return;
  current.set(modal, step);
  refreshSteps(modal);
}

/** A form shown in full on a page: hides the headings of steps that have nothing to fill in. */
export function hideEmptySteps(box) {
  box?.querySelectorAll('.step').forEach((s) => {
    s.classList.toggle('is-empty', ![...s.querySelectorAll('input:not([type="hidden"]), select, textarea')].some((el) => shown(el, s)));
  });
}

function move(modal, by) {
  const steps = usable(modal);
  showStep(modal, steps[steps.indexOf(current.get(modal)) + by]);
}

/** Opens the step of a field, so a message about it never points at something hidden. */
export function showStepOf(field) {
  const step = field?.closest('.step');
  const modal = field?.closest('.modal-overlay');
  if (step && modal) showStep(modal, step);
}

function watch(modal) {
  new MutationObserver(() => {
    if (!modal.classList.contains('active')) {
      current.delete(modal);
      return;
    }
    refreshSteps(modal);
  }).observe(modal, { attributes: true, attributeFilter: ['class'] });
  // A choice can show or hide fields: look again after its own handler ran.
  for (const type of ['click', 'change']) modal.addEventListener(type, () => setTimeout(() => modal.classList.contains('active') && refreshSteps(modal)));
  // Before saving: go to the first field that must be filled in. Each form still does its own check.
  modal.addEventListener('click', (e) => {
    const save = e.target.closest('.modal-footer .btn-primary');
    if (!save || !rootOf(modal) || modal.querySelector('.is-embedded')) return;
    const root = rootOf(modal);
    const empty = [...root.querySelectorAll('input, select, textarea')]
      .find((el) => !el.disabled && shown(el, root) && !el.checkValidity());
    if (!empty) return;
    showStepOf(empty);
    if (save.type === 'submit') {
      e.preventDefault();
      empty.reportValidity();
    }
  }, true);
}

document.querySelectorAll('.modal-overlay').forEach((modal) => {
  if (rootOf(modal) || modal.id === 'modal-user-editor') watch(modal);
});
