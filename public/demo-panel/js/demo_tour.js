/**
 * WebDep live demo: guided tour.
 * Walks a first-time visitor through the panel: it opens the right page, spotlights
 * the element and explains it. Runs only in the full demo (not the `?embed=1` inline preview).
 * Restart it any time from the "Tour" button in the bottom-left corner.
 */
(() => {
  if (new URLSearchParams(window.location.search).has('embed')) return;

  const DONE_KEY = 'webdep.demoTourDone';

  const STEPS = [
    {
      title: 'Welcome to WebDep',
      body: 'This is the real WebDep panel with a pretend server behind it: two servers, nine apps and three databases. The tour takes about two minutes. Nothing you do here touches a real server.',
    },
    {
      view: 'overview',
      target: '#nav-group-main',
      mobileTarget: '#mobile-bottom-nav',
      title: 'Getting around',
      body: 'Everything is in this menu: <b>Home</b>, then your <b>Websites</b>, <b>Services</b>, <b>Games</b> and <b>Databases</b>, <b>Uptime</b>, and <b>Admin</b> for servers, people and settings. Press <b>Ctrl K</b> (or <b>⌘ K</b>) to search all of it.',
      mobileBody: 'The pages you need most are down here. <b>More</b> has the rest: <b>Services</b>, <b>Games</b>, <b>Uptime</b>, your account and a search.',
    },
    {
      view: 'overview',
      target: '#home-tiles',
      title: 'What you run',
      body: 'How many of each kind are running, and how many are stopped. Click one to see its list.',
    },
    {
      view: 'overview',
      target: '#overview-single-stats-grid',
      title: 'Your server, live',
      body: 'Processor, memory, disk and network, updated every second. With more than one server, click its name to look at another.',
    },
    {
      view: 'overview',
      target: '#home-panels',
      title: 'What needs you',
      body: 'Anything that wants your attention is listed here: a deploy that failed, a request for an account, a module with a new version. Your last deployments are below it.',
    },
    {
      view: 'projects',
      target: '#projects-cards-container',
      title: 'Websites',
      body: 'Every web app has a card with its address, what it uses, the commit that is live and who can reach it. The small buttons open its logs, files, access and settings, or start and stop it.',
    },
    {
      view: 'projects',
      target: '#add-website-header-btn',
      title: 'Adding a website',
      body: 'Point WebDep at a GitHub repository and pick a branch. It finds a free port, builds the app and puts it online. Push to the branch later and it deploys again by itself. Try it, it works in the demo.',
    },
    {
      workspace: 1,
      target: '#ws-tabs-bar',
      title: 'Inside a website',
      body: '<b>Deploys</b> has the history, releases and rollback. <b>Files</b> is an editor in your browser and holds the .env. <b>Logs</b> streams live. <b>Backups</b>, <b>Health</b>, <b>Access</b> and <b>Settings</b> each have their own tab.',
    },
    {
      workspace: 1,
      target: '#ws-project-actions',
      title: 'Deploy, restart, stop',
      body: 'The rocket deploys the newest commit. Next to it: restart, stop, show a maintenance page, or delete the app.',
    },
    {
      workspace: 1,
      target: '#main-pipeline-track',
      title: 'The pipeline',
      body: 'Each deploy goes through these steps, and you can watch it happen. If a step fails, the version that was running stays online. Press the rocket after the tour to see one.',
    },
    {
      view: 'services',
      target: '#services-cards-container',
      title: 'Services',
      body: 'Apps without a web page: bots, queue workers and APIs that run all day. WebDep starts them again if they crash.',
    },
    {
      view: 'games',
      target: '#games-cards-container',
      title: 'Games',
      body: 'Pick a game such as Minecraft or Valheim from the catalog and WebDep installs the server. Open one and its <b>Console</b> tab takes commands. Try <code>list</code> on Survival World.',
    },
    {
      view: 'databases',
      target: '#databases-cards-container',
      title: 'Databases',
      body: 'PostgreSQL, MariaDB and Redis, each on its own with its own password. Link one to an app and the app gets its <code>DATABASE_URL</code>.',
    },
    {
      view: 'uptime',
      target: '#uptime-groups',
      title: 'Uptime',
      body: 'Every app, database and server is checked once a minute. The bar shows the last 24 hours, half an hour at a time.',
    },
    {
      view: 'admin',
      target: '#nav-group-admin',
      title: 'Admin',
      body: 'Servers, people, limits and the panel itself, one tile each. Only admins see this page. The next steps open a few of them.',
    },
    {
      view: 'nodes',
      target: '#nodes-cards-container',
      title: 'Servers',
      body: 'All your servers, joined by a private WireGuard network. Give one a name, stop new apps from landing on it, or move its apps elsewhere. <b>Add server</b> gives you one command to run on a new VPS.',
    },
    {
      view: 'modules',
      target: '#modules-matrix-container',
      title: 'Modules',
      body: 'The languages and tools on each server: Node.js, Python, Java, Go, PHP, database engines and more. Install, update or switch versions in one click. Try it, it works in the demo.',
    },
    {
      view: 'users',
      target: '#users-list',
      title: 'Users',
      body: 'Give everyone their own account, and choose what each person can do in each app.',
    },
    {
      view: 'account',
      target: '#view-account .account-grid',
      title: 'My Account',
      body: 'Passkeys, two-factor sign-in, your GitHub tokens, and every device you are signed in on.',
    },
    {
      view: 'theme',
      target: '#settings-theme-grid',
      title: 'Make it yours',
      body: 'Sixteen themes for the whole panel, dark and light. Click one after the tour.',
    },
    {
      view: 'overview',
      title: 'Your turn',
      body: 'Deploy an app, stop one, install a module, invite someone. Everything goes back to how it was when you reload. The <b>Tour</b> button starts this again.',
      last: true,
    },
  ];

  // ---------------------------------------------------------------------------
  // Styles
  // ---------------------------------------------------------------------------
  const css = `
  .wd-tour-blocker{position:fixed;inset:0;z-index:9997;background:transparent;cursor:default;touch-action:none}
  .wd-tour-spot{position:fixed;z-index:9998;border-radius:14px;pointer-events:none;
    box-shadow:0 0 0 2px var(--accent,#45b8e0),0 0 0 9999px rgba(3,6,14,.62);
    transition:top .38s cubic-bezier(.22,1,.36,1),left .38s cubic-bezier(.22,1,.36,1),width .38s cubic-bezier(.22,1,.36,1),height .38s cubic-bezier(.22,1,.36,1),opacity .25s}
  .wd-tour-spot.wd-center{width:0!important;height:0!important;top:50%!important;left:50%!important;box-shadow:0 0 0 9999px rgba(3,6,14,.62)}
  .wd-tour-card{position:fixed;z-index:9999;width:min(360px,calc(100vw - 32px));background:var(--bg-card,#16181c);
    color:var(--text-main,#eceae7);border:1px solid var(--border-medium,rgba(255,255,255,.12));border-radius:16px;
    padding:18px 18px 14px;box-shadow:0 24px 60px rgba(0,0,0,.5);font-size:13.5px;line-height:1.55;
    transition:top .38s cubic-bezier(.22,1,.36,1),left .38s cubic-bezier(.22,1,.36,1),opacity .2s,transform .2s}
  .wd-tour-card.wd-enter{opacity:0;transform:translateY(6px)}
  .wd-tour-card h4{margin:0 0 6px;font:400 24px/1.1 var(--font-display,inherit);letter-spacing:.02em;color:var(--text-main,#eceae7)}
  .wd-tour-card p{margin:0;color:var(--text-muted,#a3a9b8)}
  .wd-tour-card p b{color:var(--text-main,#eceae7);font-weight:600}
  .wd-tour-card p code{font-size:12px;padding:1px 5px;border-radius:5px;background:var(--bg-input,rgba(255,255,255,.06))}
  .wd-tour-progress{height:3px;border-radius:3px;background:var(--bg-input,rgba(255,255,255,.08));margin:14px 0 12px;overflow:hidden}
  .wd-tour-progress span{display:block;height:100%;background:var(--accent,#45b8e0);transition:width .35s}
  .wd-tour-foot{display:flex;align-items:center;gap:8px}
  .wd-tour-foot .wd-count{font-size:12px;color:var(--text-muted,#a3a9b8);margin-right:auto}
  .wd-tour-skip{background:none;border:0;color:var(--text-muted,#a3a9b8);font-size:12.5px;cursor:pointer;padding:6px 4px}
  .wd-tour-skip:hover{color:var(--text-main,#eceae7)}
  /* The website's own exit button sits bottom right, whatever its width, so this one is bottom left. */
  .wd-tour-launch{position:fixed;left:16px;bottom:16px;z-index:55;min-height:40px;border-radius:999px;box-shadow:0 10px 28px rgba(0,0,0,.45)}
  /* Room to scroll the last card out from behind both buttons. */
  .content-area{padding-bottom:88px;scroll-padding-top:14px}
  .toast-container{bottom:76px}
  @media (prefers-reduced-motion:reduce){.wd-tour-spot,.wd-tour-card,.wd-tour-progress span{transition:none}}
  @media (max-width:900px){
    /* On phones both buttons get a strip under the menu instead of covering it. */
    #app{height:calc(100dvh - 64px)}
    .content-area{padding-bottom:24px}
    .toast-container{bottom:134px}
    .more-menu{bottom:calc(138px + env(safe-area-inset-bottom,0px));max-height:calc(100dvh - 214px)}
    .wd-tour-launch{bottom:12px}
    .wd-tour-card{left:16px!important;right:16px;width:auto;top:auto!important;bottom:16px}
    .wd-tour-card.wd-high{top:16px!important;bottom:auto}
  }`;

  // ---------------------------------------------------------------------------
  // Tour engine
  // ---------------------------------------------------------------------------
  let index = -1;
  let blocker = null;
  let spot = null;
  let card = null;
  let currentTarget = null;
  let token = 0;

  const isVisible = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden';
  };
  const isNarrow = () => window.matchMedia('(max-width: 900px)').matches;

  function waitFor(selector, timeoutMs = 2500) {
    return new Promise((resolve) => {
      const started = Date.now();
      const tick = () => {
        const el = selector ? document.querySelector(selector) : null;
        if (el && isVisible(el)) return resolve(el);
        if (!selector || Date.now() - started > timeoutMs) return resolve(null);
        setTimeout(tick, 80);
      };
      tick();
    });
  }

  function ensureUi() {
    if (spot) return;
    spot = document.createElement('div');
    spot.className = 'wd-tour-spot wd-center';
    card = document.createElement('div');
    card.className = 'wd-tour-card wd-enter';
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');
    card.setAttribute('aria-live', 'polite');
    // Invisible full-screen layer under the card: while the tour runs, only the card's
    // Back / Skip / Next buttons can be used. Clicks, taps and wheel scrolling elsewhere are swallowed.
    blocker = document.createElement('div');
    blocker.className = 'wd-tour-blocker';
    for (const type of ['click', 'mousedown', 'pointerdown', 'touchstart', 'contextmenu', 'dblclick']) {
      blocker.addEventListener(type, swallow, { passive: false });
    }
    blocker.addEventListener('wheel', swallow, { passive: false });
    blocker.addEventListener('touchmove', swallow, { passive: false });
    document.body.append(blocker, spot, card);
    document.activeElement?.blur?.();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    document.addEventListener('keydown', onKey, true);
  }

  function swallow(e) {
    e.preventDefault();
    e.stopPropagation();
  }

  function teardown() {
    token++;
    blocker?.remove();
    spot?.remove();
    card?.remove();
    blocker = spot = card = currentTarget = null;
    index = -1;
    window.removeEventListener('resize', place);
    window.removeEventListener('scroll', place, true);
    document.removeEventListener('keydown', onKey, true);
  }

  function finish() {
    try { localStorage.setItem(DONE_KEY, '1'); } catch (_) { /* storage blocked */ }
    teardown();
  }

  function onKey(e) {
    if (e.key === 'Escape') {
      swallow(e);
      finish();
      return;
    }
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      swallow(e);
      go(index + (e.key === 'ArrowRight' ? 1 : -1));
      return;
    }
    // Keep keyboard focus inside the tour card: Tab cycles its buttons only.
    if (e.key === 'Tab' && card) {
      const buttons = [...card.querySelectorAll('button')];
      if (!buttons.length) return;
      swallow(e);
      const i = buttons.indexOf(document.activeElement);
      const next = e.shiftKey ? (i <= 0 ? buttons.length - 1 : i - 1) : (i + 1) % buttons.length;
      buttons[next].focus();
      return;
    }
    // Any other key aimed at the page (Enter on a focused panel button, Space to scroll, typing)
    // is blocked; keys pressed on the card's own buttons still work.
    if (!card?.contains(document.activeElement)) swallow(e);
  }

  function place() {
    if (!spot || !card) return;
    const el = currentTarget;
    if (!el || !isVisible(el)) {
      spot.classList.add('wd-center');
      card.classList.remove('wd-high');
      if (!isNarrow()) {
        card.style.left = `${Math.max(16, (window.innerWidth - card.offsetWidth) / 2)}px`;
        card.style.top = `${Math.max(16, (window.innerHeight - card.offsetHeight) / 2)}px`;
      }
      return;
    }
    spot.classList.remove('wd-center');
    card.classList.toggle('wd-high', isNarrow() && el.getBoundingClientRect().top > window.innerHeight / 2);
    const r = el.getBoundingClientRect();
    const pad = 6;
    const top = Math.max(4, r.top - pad);
    const left = Math.max(4, r.left - pad);
    const bottom = Math.min(window.innerHeight - 4, r.bottom + pad);
    const right = Math.min(window.innerWidth - 4, r.right + pad);
    Object.assign(spot.style, { top: `${top}px`, left: `${left}px`, width: `${right - left}px`, height: `${bottom - top}px` });

    if (isNarrow()) return; // the card is a bottom sheet on small screens
    const cw = card.offsetWidth;
    const ch = card.offsetHeight;
    const gap = 14;
    let cx;
    let cy;
    if (window.innerWidth - right > cw + gap * 2) {
      cx = right + gap; // right of the target
      cy = Math.min(Math.max(16, top), window.innerHeight - ch - 16);
    } else if (window.innerHeight - bottom > ch + gap) {
      cx = Math.min(Math.max(16, left), window.innerWidth - cw - 16); // below
      cy = bottom + gap;
    } else if (top > ch + gap) {
      cx = Math.min(Math.max(16, left), window.innerWidth - cw - 16); // above
      cy = top - ch - gap;
    } else {
      cx = Math.max(16, (window.innerWidth - cw) / 2); // overlay the middle for very tall targets
      cy = window.innerHeight - ch - 24;
    }
    card.style.left = `${cx}px`;
    card.style.top = `${cy}px`;
  }

  function render(step) {
    const n = STEPS.length;
    const pct = Math.round(((index + 1) / n) * 100);
    card.innerHTML = `
      <h4>${step.title}</h4>
      <p>${(isNarrow() && step.mobileBody) || step.body}</p>
      <div class="wd-tour-progress"><span style="width:${pct}%"></span></div>
      <div class="wd-tour-foot">
        <span class="wd-count">${index + 1} / ${n}</span>
        ${step.last ? '' : '<button type="button" class="wd-tour-skip" data-act="skip">Skip tour</button>'}
        ${index > 0 ? '<button type="button" class="btn btn-secondary btn-sm" data-act="back">Back</button>' : ''}
        <button type="button" class="btn btn-primary btn-sm" data-act="next">${step.last ? 'Start exploring' : index === 0 ? 'Start the tour' : 'Next'}</button>
      </div>`;
    card.querySelector('[data-act="next"]').onclick = () => (step.last ? finish() : go(index + 1));
    card.querySelector('[data-act="back"]')?.addEventListener('click', () => go(index - 1));
    card.querySelector('[data-act="skip"]')?.addEventListener('click', finish);
    card.querySelector('[data-act="next"]').focus({ preventScroll: true });
  }

  async function go(next) {
    if (next < 0 || next >= STEPS.length) return;
    ensureUi();
    index = next;
    const my = ++token;
    const step = STEPS[next];

    if (step.workspace && typeof window.openWebsiteWorkspace === 'function') {
      window.openWebsiteWorkspace(step.workspace, 'deployments');
    } else if (step.view && typeof window.navigateTo === 'function' && window.state?.currentView !== step.view) {
      window.navigateTo(step.view);
    }

    card.classList.add('wd-enter');
    const selector = isNarrow() && step.mobileTarget ? step.mobileTarget : step.target;
    let el = await waitFor(selector);
    if (!el && step.fallbackTarget) el = await waitFor(step.fallbackTarget, 800);
    if (my !== token) return;

    currentTarget = el;
    render(step);
    // Pages fade in and fill up with data for a moment, so bring the target into view and measure
    // it again until it stays put.
    for (const delay of el ? [60, 340, 500, 900] : [30]) {
      await new Promise((resolve) => { setTimeout(resolve, delay); });
      if (my !== token) return;
      reveal();
      place();
      card.classList.remove('wd-enter');
    }
  }

  /** Scrolls the target into view, unless it is where it should be already. */
  function reveal() {
    const el = currentTarget;
    if (!el) return;
    const r = el.getBoundingClientRect();
    // A list longer than the screen is shown from its top; on phones the card covers the bottom half.
    const tall = isNarrow() || r.height > window.innerHeight * 0.6;
    if (tall ? r.top >= 0 && r.top < window.innerHeight * 0.3 : r.top >= 0 && r.bottom <= window.innerHeight) return;
    el.scrollIntoView({ block: tall ? 'start' : 'center' });
  }

  function addLauncher() {
    if (document.querySelector('.wd-tour-launch')) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-secondary btn-sm wd-tour-launch';
    btn.textContent = 'Tour';
    btn.title = 'Take the guided tour';
    btn.onclick = () => go(0);
    document.body.appendChild(btn);
  }

  function boot() {
    const style = document.createElement('style');
    style.textContent = css;
    document.head.appendChild(style);

    // Start once the visitor is signed in and the dashboard is showing.
    const started = Date.now();
    const waitForApp = () => {
      if (document.body.classList.contains('auth-verified') && typeof window.navigateTo === 'function') {
        addLauncher();
        let done = false;
        try { done = localStorage.getItem(DONE_KEY) === '1'; } catch (_) { /* storage blocked */ }
        if (!done) setTimeout(() => go(0), 900);
        return;
      }
      if (Date.now() - started < 10 * 60 * 1000) setTimeout(waitForApp, 300);
    };
    waitForApp();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
