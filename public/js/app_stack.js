/**
 * WebDep App Stack
 * Which language or framework an app runs on: one rule set for the icon and name shown on every page.
 */

import { icon } from './icons.js';

const LABELS = {
  nodejs: 'Node.js', javascript: 'JavaScript', typescript: 'TypeScript', express: 'Express', vitejs: 'Vite',
  react: 'React', vuejs: 'Vue', svelte: 'Svelte', nextjs: 'Next.js', nuxt: 'Nuxt', angular: 'Angular', astro: 'Astro',
  bun: 'Bun', deno: 'Deno', python: 'Python', java: 'Java', kotlin: 'Kotlin', go: 'Go', rust: 'Rust', php: 'PHP',
  ruby: 'Ruby', dotnet: '.NET', elixir: 'Elixir', dart: 'Dart', lua: 'Lua', docker: 'Docker', bash: 'Shell', nginx: 'nginx',
};

// Stacks without a logo of their own in icons.js.
const ICONS = { express: 'nodejs' };

// Template and type names an app can be saved with.
const TYPES = {
  node: 'nodejs', 'node-service': 'nodejs', 'discord-node': 'nodejs', js: 'javascript', ts: 'typescript',
  vite: 'vitejs', vue: 'vuejs', next: 'nextjs', 'next.js': 'nextjs', 'python-service': 'python', 'discord-python': 'python',
  'telegram-python': 'python', django: 'python', flask: 'python', fastapi: 'python', lavalink: 'java', golang: 'go',
  laravel: 'php', rails: 'ruby', csharp: 'dotnet',
};

const ON_NODE = ['express', 'nextjs', 'nuxt', 'vitejs', 'react', 'vuejs', 'svelte', 'angular', 'astro', 'javascript', 'typescript'];

// Whole words only, most telling first: "npx vite preview" is Vite before it is Node.js.
const word = (names) => new RegExp(`(?:^|[\\s/\\\\;&|(])(?:${names})(?:\\.exe|\\.cmd)?(?=$|[\\s;&|)@])`);
const file = (exts) => new RegExp(`[\\w\\-*]\\.(?:${exts})(?=$|[\\s;&|)'":])`);
const COMMANDS = [
  ['docker', word('docker|docker-compose|podman')],
  ['nextjs', word('next')],
  ['nuxt', word('nuxt|nuxi')],
  ['astro', word('astro')],
  ['angular', word('ng')],
  ['vitejs', word('vite')],
  ['deno', word('deno')],
  ['bun', word('bun|bunx')],
  ['typescript', word('tsx|ts-node|ts-node-dev|tsc')],
  ['typescript', file('ts|mts|cts')],
  ['nodejs', word('node|nodejs|npm|npx|yarn|pnpm|pm2|nodemon')],
  ['nodejs', file('js|mjs|cjs')],
  ['python', word('python[\\d.]*|py|pip[\\d.]*|uvicorn|gunicorn|flask|django-admin|celery|poetry|pipenv|uv|streamlit|hypercorn|daphne')],
  ['python', file('py')],
  ['kotlin', word('kotlin|kotlinc')],
  ['java', word('java|mvn|mvnw|gradle|gradlew')],
  ['java', file('jar|war')],
  ['go', word('go')],
  ['go', file('go')],
  ['rust', word('cargo|rustc')],
  ['php', word('php[\\d.]*|composer|artisan')],
  ['php', file('php')],
  ['ruby', word('ruby|rails|puma|bundle|rake|rackup|sidekiq|unicorn')],
  ['ruby', file('rb|ru')],
  ['dotnet', word('dotnet')],
  ['elixir', word('elixir|mix|iex')],
  ['dart', word('dart')],
  ['lua', word('lua|luajit')],
  ['lua', file('lua')],
  ['nginx', word('nginx')],
  ['bash', word('bash|sh|zsh')],
  ['bash', file('sh')],
];

function fromCommand(cmd) {
  const text = (cmd || '').toLowerCase();
  return COMMANDS.find(([, rule]) => rule.test(text))?.[0] || '';
}

function fromType(type) {
  const t = (type || '').toLowerCase();
  const id = TYPES[t] || t;
  return LABELS[id] ? id : '';
}

/** Language or framework id, or '' when nothing tells. */
export function stackId(app) {
  const type = fromType(app.project_type);
  const runs = fromCommand(app.start_cmd);
  // "npm start" only says Node.js; the template, or what the build uses, can say more.
  if (runs === 'nodejs') {
    if (ON_NODE.includes(type)) return type;
    const built = fromCommand(app.build_cmd);
    return ON_NODE.includes(built) ? built : 'nodejs';
  }
  // A shell script or a compiled file: the build says what is inside.
  if (!runs || runs === 'bash') return type || fromCommand(app.build_cmd) || fromCommand(app.install_cmd) || runs;
  return runs;
}

/** `{ icon, name }` for an app that is not a game server. */
export function appStack(app) {
  const service = app.project_kind === 'service';
  const type = (app.project_type || '').toLowerCase();
  if (type.includes('lavalink')) return { icon: 'java', name: 'Lavalink Server' };
  const id = stackId(app);
  if (id) return { icon: ICONS[id] || id, name: `${LABELS[id]} ${service ? 'Service' : 'App'}` };
  if (service) return type.includes('worker') ? { icon: 'cpu', name: 'Queue Worker' } : { icon: 'terminal', name: 'Backend Service' };
  return { icon: 'globe', name: type === 'custom' ? 'Custom App' : 'Website' };
}

/** Logos on the template buttons of the create windows. */
export function addPresetIcons() {
  document.querySelectorAll('.preset-chip[data-icon]').forEach((chip) => {
    if (!chip.querySelector('svg')) chip.insertAdjacentHTML('afterbegin', icon(chip.dataset.icon, { size: 15 }));
  });
}
