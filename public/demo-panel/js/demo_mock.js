/**
 * WebDep live demo: a fake panel server that lives in the page.
 *
 * It answers every /api/* request of the real panel interface (fetch and EventSource) from memory,
 * so the demo needs no server. Changes work until the page is reloaded. The answers have the shapes
 * of the real API (the Serialize structs under src/ on `develop`): times are milliseconds, projects
 * are snake_case, databases and everything about servers camelCase.
 *
 * The files next to this one are the panel's own, copied without changes except for asset paths.
 */
(() => {
  if (window.__WEBDEP_DEMO_MOCK__) return;
  window.__WEBDEP_DEMO_MOCK__ = true;

  const cluster = window.__WEBDEP_DEMO_CLUSTER__;
  const nativeFetch = window.fetch.bind(window);
  const MIN = 60000;
  const HOUR = 60 * MIN;
  const DAY = 24 * HOUR;
  const MB = 1048576;
  const GB = 1073741824;
  const ago = (ms) => Date.now() - ms;
  // Sessions, file dates and join tokens are what the server sends in seconds.
  const seconds = (ms) => Math.floor(ms / 1000);
  const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
  const randomHex = (n) => Array.from({ length: n }, () => Math.floor(Math.random() * 16).toString(16)).join('');
  const clone = (x) => JSON.parse(JSON.stringify(x));

  let lastId = 500;
  const newId = () => ++lastId;

  // ---------------------------------------------------------------------------
  // Addresses
  // The panel puts /projects, /overview and so on in the address bar. The demo lives in a folder of
  // the website, so here these become #/projects: a reload stays in the demo, and Back works,
  // because the panel's router also reads addresses after a #.
  // ---------------------------------------------------------------------------
  const HOME = window.location.pathname;
  const params = new URLSearchParams(window.location.search);
  const routeUrl = (url) => {
    if (url === undefined || url === null) return url;
    const text = String(url);
    if (!text.startsWith('/') || text.startsWith(HOME)) return text;
    const base = HOME + window.location.search;
    return text === '/' ? base : `${base}#${text}`;
  };
  const nativePush = window.history.pushState.bind(window.history);
  const nativeReplace = window.history.replaceState.bind(window.history);
  window.history.replaceState = (data, title, url) => nativeReplace(data, title, routeUrl(url));
  window.history.pushState = (data, title, url) => {
    const to = routeUrl(url);
    // Opening the page that is already open must not add a step to the browser's Back button.
    const same = to && new URL(to, window.location.href).href === window.location.href;
    (same ? nativeReplace : nativePush)(data, title, to);
  };

  // `?embed=1`: the website shows the panel already signed in, and switches pages by posting
  // { type: 'webdep-demo:navigate', view } to this frame.
  let signedIn = params.has('embed');
  if (signedIn) {
    window.addEventListener('message', (e) => {
      if (e.origin !== window.location.origin || e.data?.type !== 'webdep-demo:navigate') return;
      window.navigateTo?.(String(e.data.view || 'overview'));
    });
    const startView = params.get('view');
    const open = () => {
      if (window.navigateTo && document.body?.classList.contains('auth-verified')) window.navigateTo(startView);
      else setTimeout(open, 150);
    };
    if (startView) setTimeout(open, 150);
  }

  // ---------------------------------------------------------------------------
  // Apps and databases. The .example addresses can never belong to a real site.
  // ---------------------------------------------------------------------------
  const PROJECT_DEFAULTS = {
    project_kind: 'website', project_type: 'node', branch: 'main', repo_url: 'local', deploy_method: 'managed', install_cmd: '', build_cmd: '', start_cmd: '',
    health_url: '', health_timeout_s: 30, stability_s: 5, auto_deploy: false, current_release_id: null, deployed_sha: null, last_poll_at: null,
    app_status: 'stopped', app_pid: null, app_started_at: null, domains: [], ssl_email: '', access_mode: 'local', allowed_ips: '', node_id: 1, placement_version: 1,
    bind_ip: '', cpu_limit: 0, memory_limit_mb: 0, disk_limit_mb: 0, backup_limit: 0, git_credential_id: null, extraPorts: [],
  };
  // What an app uses while it runs: [CPU %, memory in MB, disk in MB].
  const usage = {};

  function makeProject(p, [cpu, memory, disk]) {
    usage[`p${p.id}`] = { cpu, memory, disk };
    const project = { ...clone(PROJECT_DEFAULTS), created_at: ago(90 * DAY), updated_at: ago(DAY), ...p };
    project.deploy_dir ||= `./data/${project.project_kind === 'service' ? 'services' : 'sites'}/${project.slug}`;
    project.assigned_port = project.port;
    return project;
  }

  const npm = { install_cmd: 'npm ci', build_cmd: 'npm run build' };
  const projects = [
    makeProject({
      id: 1, name: 'Payments API', slug: 'payments-api', project_type: 'node', repo_url: 'https://github.com/acme-example/payments-api', ...npm, start_cmd: 'node dist/server.js',
      health_url: 'http://127.0.0.1:{{PORT}}/healthz', port: 3000, domains: ['api.acme.example'], app_status: 'running', app_pid: 69928, app_started_at: ago(14 * MIN),
      deployed_sha: 'a15d04e91f8c30b4a2c7d5b1e0f39a86c4d27b10', auto_deploy: true, git_credential_id: 1, node_id: 1, memory_limit_mb: 512, backup_limit: 7,
    }, [1.8, 142, 318]),
    makeProject({
      id: 2, name: 'Acme Storefront', slug: 'acme-storefront', project_type: 'nextjs', repo_url: 'https://github.com/acme-example/storefront', ...npm, start_cmd: 'npx next start -p {{PORT}}',
      port: 4000, domains: ['shop.acme.example', 'www.acme.example'], app_status: 'running', app_pid: 21212, app_started_at: ago(3 * HOUR),
      deployed_sha: '8f3c91a20e12d4b8871f6c0ad95be3724c81f0e6', auto_deploy: true, git_credential_id: 1, node_id: 2,
    }, [3.4, 286, 742]),
    makeProject({
      id: 3, name: 'Marketing Docs', slug: 'marketing-docs', project_type: 'vite', repo_url: 'https://github.com/acme-example/docs-site', ...npm, start_cmd: 'npx vite preview --port {{PORT}}',
      port: 3001, domains: ['docs.acme.example'], app_status: 'running', app_pid: 48177, app_started_at: ago(2 * DAY),
      deployed_sha: '5e21b0f4a199e7710ac83d6b2f40e95d17c6a8b3', auto_deploy: true, node_id: 1,
    }, [0.2, 64, 156]),
    makeProject({
      id: 9, name: 'Team Wiki', slug: 'team-wiki', project_type: 'django', repo_url: 'https://github.com/acme-example/wiki', install_cmd: 'pip install -r requirements.txt', start_cmd: 'gunicorn wiki.wsgi --bind 0.0.0.0:{{PORT}}',
      port: 3004, domains: ['wiki.acme.example'], deployed_sha: 'c40b7712de9a1180f6e25b3d8a947c0f12e6db85', access_mode: 'allowlist', allowed_ips: '203.0.113.50, 203.0.113.51', node_id: 1,
    }, [0.5, 118, 203]),
    makeProject({
      id: 4, name: 'Email Queue Worker', slug: 'email-queue-worker', project_kind: 'service', project_type: 'node-service', repo_url: 'https://github.com/acme-example/email-worker', ...npm, start_cmd: 'node dist/worker.js',
      port: 4001, app_status: 'running', app_pid: 20340, app_started_at: ago(22 * HOUR), deployed_sha: 'f72a11c331ab9f02118d4e6c7b5093af2e81d6c4', git_credential_id: 1, node_id: 2,
    }, [0.6, 88, 121]),
    makeProject({
      id: 6, name: 'Support Bot', slug: 'support-bot', project_kind: 'service', project_type: 'discord-python', repo_url: 'https://github.com/acme-example/support-bot', install_cmd: 'pip install -r requirements.txt', start_cmd: 'python bot.py',
      port: 3003, app_status: 'running', app_pid: 50911, app_started_at: ago(6 * DAY), deployed_sha: '2b9e07fd14c6a3580e7b91d2f4ca6038e5d17b49', auto_deploy: true, node_id: 1,
    }, [0.4, 96, 84]),
    makeProject({
      id: 5, name: 'Analytics Aggregator', slug: 'analytics-aggregator', project_kind: 'service', project_type: 'python-service', repo_url: 'https://github.com/acme-example/analytics', install_cmd: 'pip install -r requirements.txt', start_cmd: 'python aggregate.py',
      port: 3002, deployed_sha: '99bc10277e45f12a086d3c0eb97f5142a8cd06e1', node_id: 1,
    }, [2.1, 210, 97]),
    makeProject({
      id: 7, name: 'Survival World', slug: 'survival-world', project_kind: 'service', project_type: 'game:minecraft-paper', start_cmd: 'java -Xms3072M -Xmx3072M -jar server.jar nogui --port {{PORT}}',
      port: 25565, access_mode: 'public', app_status: 'running', app_pid: 22764, app_started_at: ago(4 * DAY), memory_limit_mb: 4096, node_id: 2,
    }, [14.2, 2870, 1940]),
    makeProject({
      id: 8, name: 'Viking Friday', slug: 'viking-friday', project_kind: 'service', project_type: 'game:valheim', start_cmd: './valheim_server.x86_64 -nographics -batchmode -name "Viking Friday" -port {{PORT}} -world "Dedicated" -public 1',
      port: 2456, access_mode: 'public', app_status: 'running', app_pid: 53108, app_started_at: ago(29 * HOUR), memory_limit_mb: 6144, node_id: 1, extraPorts: [2457],
    }, [8.7, 2410, 3120]),
  ];

  const ENGINE = {
    postgres: { scheme: 'postgresql', log: 'postgresql.log', cli: (d) => `psql "postgresql://${d.dbUser}@${host(d)}:${d.port}/${d.dbName}"` },
    mariadb: { scheme: 'mysql', log: 'mariadb.log', cli: (d) => `mariadb -h ${host(d)} -P ${d.port} -u ${d.dbUser} -p ${d.dbName}` },
    redis: { scheme: 'redis', log: 'redis.log', cli: (d) => `redis-cli -h ${host(d)} -p ${d.port} --user ${d.dbUser} --askpass` },
  };
  function host(d) { return d.domain || '127.0.0.1'; }

  function makeDatabase(d, [cpu, memory, disk]) {
    usage[`d${d.id}`] = { cpu, memory, disk };
    return {
      engine: 'postgres', dbPassword: 'demo-password', isSuperuser: false, accessMode: 'local', allowedIps: '', domain: '', status: 'running', startedAt: ago(9 * DAY),
      linkedProjectId: null, nodeId: 1, createdAt: ago(80 * DAY), updatedAt: ago(9 * DAY), limits: { cpu: 0, memoryMb: 0, diskMb: 0, backups: 0 }, extraPorts: [], ...d,
    };
  }
  const databases = [
    makeDatabase({ id: 1, name: 'acme-prod-db', dbName: 'acme_prod', dbUser: 'acme', port: 5432, pid: 3988, linkedProjectId: 1, nodeId: 1, limits: { cpu: 0, memoryMb: 1024, diskMb: 20480, backups: 14 } }, [0.9, 186, 2310]),
    makeDatabase({ id: 2, name: 'storefront-db', engine: 'mariadb', dbName: 'storefront', dbUser: 'shop', port: 4002, pid: 1820, linkedProjectId: 2, nodeId: 2, startedAt: ago(18 * DAY) }, [0.7, 224, 860]),
    makeDatabase({ id: 3, name: 'session-cache', engine: 'redis', dbName: '0', dbUser: 'default', port: 3005, pid: 4120, nodeId: 1, startedAt: ago(41 * DAY) }, [0.2, 22, 14]),
  ];

  const findProject = (id) => projects.find((p) => p.id === Number(id)) || fail(404, 'App not found');
  const findDatabase = (id) => databases.find((d) => d.id === Number(id)) || fail(404, 'Database not found');
  const isRunning = (p) => p.app_status === 'running';
  const kindOf = (p) => (p.project_kind === 'service' ? 'service' : 'website');
  const newPid = () => Math.floor(20000 + Math.random() * 50000);

  const bytesText = (b) => (b >= GB ? `${(b / GB).toFixed(2)} GB` : b >= MB ? `${(b / MB).toFixed(1)} MB` : b >= 1024 ? `${Math.round(b / 1024)} KB` : `${b} B`);
  const usageOf = (key) => usage[key] || (usage[key] = { cpu: 0.3, memory: 48, disk: 36 });
  const diskText = (key) => bytesText(usageOf(key).disk * MB);

  const projectView = (p) => ({ ...p, diskFormatted: diskText(`p${p.id}`) });
  function databaseView(d) {
    const { limits, extraPorts, pid, ...rest } = d;
    const address = `${ENGINE[d.engine].scheme}://${d.dbUser}:${d.dbPassword}@`;
    return {
      ...rest,
      containerId: d.status === 'running' ? `pid-${pid}` : null,
      dataDir: `./data/databases/${d.name}`,
      linkedProjectName: projects.find((p) => p.id === d.linkedProjectId)?.name || null,
      internalUrl: `${address}127.0.0.1:${d.port}/${d.dbName}`,
      externalUrl: `${address}${d.domain || cluster.find(d.nodeId).publicIp}:${d.port}/${d.dbName}`,
      psqlCommand: ENGINE[d.engine].cli(d),
      diskFormatted: diskText(`d${d.id}`),
    };
  }

  // ---------------------------------------------------------------------------
  // People
  // ---------------------------------------------------------------------------
  const NO_ACCESS = { panel: [], projects: {}, databases: {} };
  const makeUser = (u) => ({
    email: '', displayName: '', role: 'user', isAdmin: u.role === 'admin', isMainAdmin: false, disabled: false, totpEnabled: false, presence: 'offline',
    mustChangePassword: false, created_at: ago(60 * DAY), lastLoginAt: null, access: clone(NO_ACCESS), ...u,
  });
  const users = [
    makeUser({ id: 1, username: 'admin', displayName: 'Alex Morgan', email: 'alex@acme.example', role: 'admin', isMainAdmin: true, totpEnabled: true, presence: 'online', created_at: ago(210 * DAY), lastLoginAt: ago(2 * MIN) }),
    makeUser({ id: 2, username: 'priya', displayName: 'Priya Shah', email: 'priya@acme.example', role: 'admin', totpEnabled: true, presence: 'online', created_at: ago(150 * DAY), lastLoginAt: ago(3 * HOUR) }),
    makeUser({
      id: 3, username: 'jonas', displayName: 'Jonas Weber', email: 'jonas@acme.example', presence: 'idle', created_at: ago(96 * DAY), lastLoginAt: ago(26 * HOUR),
      access: { panel: ['create_websites'], projects: { 1: ['logs', 'files', 'deploy', 'process', 'env'], 2: ['logs', 'files', 'files_write', 'deploy', 'process', 'env', 'domains'], 3: ['logs', 'deploy'] }, databases: { 2: ['databases', 'backups'] } },
    }),
    makeUser({ id: 4, username: 'mei', displayName: 'Mei Tanaka', email: 'mei@acme.example', created_at: ago(40 * DAY), lastLoginAt: ago(5 * DAY), access: { panel: [], projects: { 7: ['logs', 'files', 'files_write', 'process', 'backups'], 8: ['logs', 'process'] }, databases: {} } }),
    makeUser({ id: 5, username: 'contractor', displayName: 'Sam Rivera', email: 'sam@agency.example', disabled: true, created_at: ago(120 * DAY), lastLoginAt: ago(71 * DAY), access: { panel: [], projects: { 3: ['logs', 'files'] }, databases: {} } }),
  ];
  const me = users[0];
  const requests = [
    { id: 1, email: 'lena@acme.example', username: 'lena', displayName: 'Lena Fischer', status: 'pending', reason: null, ip: '198.51.100.77', createdAt: ago(4 * HOUR), reviewedBy: null, reviewedAt: null },
    { id: 2, email: 'mei@acme.example', username: 'mei', displayName: 'Mei Tanaka', status: 'approved', reason: null, ip: '203.0.113.88', createdAt: ago(41 * DAY), reviewedBy: 'admin', reviewedAt: ago(40 * DAY) },
    { id: 3, email: 'promo@spam.example', username: 'bestdeals', displayName: 'Best Deals', status: 'rejected', reason: 'Not a team member', ip: '192.0.2.14', createdAt: ago(52 * DAY), reviewedBy: 'priya', reviewedAt: ago(51 * DAY) },
  ];
  const session = (ref, ip, userAgent, created, active, device = false) => ({ ref, ip, userAgent, createdAt: seconds(ago(created)), lastActiveAt: seconds(ago(active)), expiresAt: seconds(Date.now() + 6 * DAY), device });
  const sessions = {
    1: [
      session('demo', '203.0.113.50', navigator.userAgent, 2 * MIN, 0),
      session('a91f', '203.0.113.50', 'WebDep/1.4 (iPhone; iOS 19.2)', 12 * DAY, 5 * HOUR, true),
      session('c27e', '198.51.100.9', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36', 3 * DAY, 28 * HOUR),
    ],
    2: [session('b310', '203.0.113.51', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.1 Safari/605.1.15', 3 * HOUR, 4 * MIN)],
    3: [session('d5c8', '198.51.100.31', 'Mozilla/5.0 (X11; Linux x86_64; rv:145.0) Gecko/20100101 Firefox/145.0', 26 * HOUR, 40 * MIN)],
  };
  const passkeys = [{ id: 1, userId: 1, credentialId: 'demo', name: 'MacBook Touch ID', alg: -7, signCount: 31, createdAt: ago(120 * DAY), lastUsedAt: ago(DAY) }];
  const gitCredentials = [
    { id: 1, label: 'Work account', tokenHint: '••••a91F', githubLogin: 'acme-deployer', createdAt: ago(120 * DAY), lastUsedAt: ago(30 * MIN) },
  ];
  const credentialView = (c) => ({ ...c, projects: projects.filter((p) => p.git_credential_id === c.id).map((p) => p.name) });

  // ---------------------------------------------------------------------------
  // Commits, deployments, releases
  // ---------------------------------------------------------------------------
  // [message, author, age], newest first. The sha of the live one comes from the app.
  const COMMITS = {
    1: [
      ['Check the signature of payment webhooks', 'jonas', 16 * MIN], ['Keep 40 database connections at most', 'priya', 26 * HOUR],
      ['Answer 422 when the amount is missing', 'jonas', 3 * DAY], ['Retry a payout that timed out', 'priya', 6 * DAY], ['Add /healthz', 'jonas', 12 * DAY],
    ],
    2: [['Stream the product list', 'jonas', 3 * HOUR + 4 * MIN], ['Show stock on the product page', 'jonas', 2 * DAY], ['Smaller images on phones', 'priya', 5 * DAY]],
    3: [['Upgrade to the new docs theme', 'jonas', 50 * MIN], ['Explain how refunds work', 'priya', 2 * DAY], ['Fix broken links', 'jonas', 9 * DAY]],
    4: [['Wait longer between retries', 'priya', 22 * HOUR], ['Log the message id', 'jonas', 8 * DAY]],
    5: [['Group events by hour', 'priya', 14 * DAY], ['First version', 'priya', 30 * DAY]],
    6: [['Answer in the thread, not the channel', 'mei', 6 * DAY], ['Add /status command', 'mei', 15 * DAY]],
    9: [['Import the old handbook', 'priya', 20 * DAY], ['First version', 'priya', 34 * DAY]],
  };
  // Marketing Docs: the newest commit failed to build, so the one before it is still live.
  const LIVE_COMMIT = { 3: 1 };
  const commits = {};
  for (const [pid, rows] of Object.entries(COMMITS)) {
    const app = findProject(pid);
    commits[pid] = rows.map(([message, author, age], i) => ({ sha: i === (LIVE_COMMIT[pid] || 0) ? app.deployed_sha : randomHex(40), message, author, date: ago(age) }));
  }
  const shortSha = (sha) => String(sha || '').slice(0, 7);

  const deployments = [];
  const releases = [];
  const deployLogs = {};

  const STEPS = [['pending', 'Waiting for its turn'], ['fetching', 'git fetch origin'], ['pulling', 'Checked out the commit'], ['installing', ''], ['building', ''], ['deploying', 'Switched to the new release'], ['health_checking', 'The app answers. It is live.']];
  const stepText = (p, stage, sha) => ({
    fetching: `git fetch origin ${p.branch}`, pulling: `Checked out ${shortSha(sha)}`, installing: p.install_cmd || 'Nothing to install', building: p.build_cmd || 'Nothing to build',
    deploying: `Started ${shortSha(sha)} on port ${p.port}`,
  }[stage] || STEPS.find(([s]) => s === stage)?.[1] || stage);
  function logStep(dep, p, stage, message = stepText(p, stage, dep.sha), level = 'info', ts = Date.now()) {
    (deployLogs[dep.id] ||= []).push({ id: newId(), project_id: p.id, deployment_id: dep.id, channel: 'deploy', level, message: `[${stage}] ${message}`, ts });
  }

  function addRelease(p, commit, deploymentId, ts, ok = true) {
    const release = {
      id: newId(), project_id: p.id, sha: commit.sha, short_sha: shortSha(commit.sha), message: commit.message, author: commit.author, committed_at: commit.date, dir: '',
      status: ok ? 'succeeded' : 'failed', build_status: ok ? 'success' : 'failed', health_status: ok ? 'ok' : 'unknown', deployment_id: deploymentId, created_at: ts, deployed_at: ok ? ts : null, available: ok,
    };
    releases.unshift(release);
    return release;
  }

  let deploymentNumber = 100;
  function addDeployment(p, commit, fields) {
    const dep = {
      id: ++deploymentNumber, project_id: p.id, project_name: p.name, release_id: null, from_release_id: p.current_release_id, kind: 'deploy', status: 'success', stage: 'health_checking',
      sha: commit.sha, trigger: 'github', actor: commit.author, error: null, started_at: commit.date + MIN, finished_at: commit.date + MIN + 42000 + Math.round(Math.random() * 50000), ...fields,
    };
    deployments.unshift(dep);
    return dep;
  }

  // The history, oldest first.
  const history = Object.entries(commits).flatMap(([pid, list]) => list.map((commit, i) => ({ p: findProject(pid), commit, i }))).sort((a, b) => a.commit.date - b.commit.date);
  for (const { p, commit, i } of history) {
    const failed = i < (LIVE_COMMIT[p.id] || 0);
    const dep = addDeployment(p, commit, failed ? { status: 'failed', stage: 'building', error: 'The build stopped with exit code 1' } : {});
    let at = dep.started_at;
    for (const [stage] of STEPS) {
      logStep(dep, p, stage, undefined, 'info', at);
      at += 6000;
      if (failed && stage === 'building') {
        logStep(dep, p, stage, 'error: Cannot find module "@acme/docs-theme"', 'error', at);
        logStep(dep, p, stage, `The build failed. ${shortSha(p.deployed_sha)} stays live.`, 'error', at + 1000);
        break;
      }
    }
    const release = addRelease(p, commit, dep.id, dep.finished_at, !failed);
    dep.release_id = release.id;
    if (!failed) p.current_release_id = release.id;
  }

  const isActive = (d) => d.status === 'running' || d.status === 'pending';
  const activeDeployment = (p) => deployments.find((d) => d.project_id === p.id && isActive(d)) || null;
  const commitOf = (p, sha) => (commits[p.id] || []).find((c) => c.sha === sha) || { sha: sha || p.deployed_sha || randomHex(40), message: 'Uploaded files', author: me.username, date: Date.now() };

  /** Runs a deployment step by step, the way a real one looks on the pipeline. */
  function startDeployment(p, commit, { kind = 'deploy', release = null } = {}) {
    if (activeDeployment(p)) fail(409, `${p.name} is being deployed already.`);
    const dep = addDeployment(p, commit, { kind, status: 'running', stage: 'pending', trigger: 'manual', actor: me.username, started_at: Date.now(), finished_at: null, release_id: release?.id || null });
    audit(`${kind}.start`, { project: p, detail: `Started ${kind} #${dep.id} (${shortSha(commit.sha)})` });
    logStep(dep, p, 'pending');
    const todo = STEPS.slice(1).map(([stage]) => stage).filter((stage) => !(kind === 'rollback' && ['fetching', 'pulling', 'installing', 'building'].includes(stage)));
    const timer = setInterval(() => {
      if (!isActive(dep)) { clearInterval(timer); return; }
      const stage = todo.shift();
      if (stage) {
        dep.stage = stage;
        logStep(dep, p, stage);
        return;
      }
      clearInterval(timer);
      dep.status = 'success';
      dep.finished_at = Date.now();
      dep.release_id = (release || addRelease(p, commit, dep.id, dep.finished_at)).id;
      Object.assign(p, { deployed_sha: commit.sha, current_release_id: dep.release_id });
      setAppState(p, 'running');
      audit(`${kind}.success`, { project: p, detail: `${kind === 'rollback' ? 'Rolled back to' : 'Deployed'} ${shortSha(commit.sha)}` });
      panelLog('info', 'deployer', `${kind} #${dep.id} of ${p.name} finished`);
    }, 1100);
    return dep;
  }

  // ---------------------------------------------------------------------------
  // Logs and activity
  // ---------------------------------------------------------------------------
  const auditLog = [];
  function audit(action, { project = null, database = null, target = '', detail = '', actor = me.username, ts = Date.now(), ip = '203.0.113.50' } = {}) {
    auditLog.unshift({ id: 0, projectId: project?.id ?? null, ts, actor, action, target: project?.name || (database ? `DB #${database.id}` : target || null), detail, ip });
    auditLog.sort((a, b) => b.ts - a.ts);
    auditLog.forEach((row, i) => { row.id = auditLog.length - i; });
  }
  for (const d of deployments) {
    audit(d.status === 'failed' ? 'deploy.failed' : 'deploy.success', { project: findProject(d.project_id), actor: d.actor, ts: d.finished_at, detail: d.error || `Deployed ${shortSha(d.sha)} from a push to main`, ip: '' });
  }
  const [api1, shop, , , , bot, , world] = projects;
  audit('auth.login', { target: 'admin', detail: 'User signed in', ts: ago(2 * MIN) });
  audit('backup.create', { project: world, actor: 'schedule', detail: 'Scheduled backup', ts: ago(7 * HOUR), ip: '' });
  audit('env.set', { project: api1, actor: 'priya', detail: 'Saved DB_POOL_SIZE', ts: ago(27 * HOUR), ip: '203.0.113.51' });
  audit('access.update', { project: shop, actor: 'priya', detail: 'Changed what jonas can do', ts: ago(2 * DAY), ip: '203.0.113.51' });
  audit('project.restart', { project: bot, actor: 'mei', detail: 'Restarted', ts: ago(6 * DAY), ip: '198.51.100.12' });
  audit('database.access', { database: databases[0], actor: 'admin', detail: 'Only this server can connect', ts: ago(8 * DAY) });
  audit('database.restart', { database: databases[0], actor: 'admin', detail: 'Restarted', ts: ago(9 * DAY) });
  audit('database.create', { database: databases[1], actor: 'priya', detail: 'Created storefront-db (MariaDB)', ts: ago(80 * DAY), ip: '203.0.113.51' });
  audit('cluster.node.rename', { target: 'vps-frankfurt-02', detail: 'Renamed to Frankfurt', ts: ago(95 * DAY) });

  const panelLogs = [];
  function panelLog(level, part, message, ts = Date.now()) {
    panelLogs.push({ id: panelLogs.length + 1, ts, level, part, message });
  }
  panelLog('info', 'main', `WebDep ${cluster.version} started`, ago(26 * HOUR));
  panelLog('info', 'cluster', 'Frankfurt is connected (10.200.0.2)', ago(26 * HOUR - 4000));
  panelLog('info', 'maintenance', 'The panel database was backed up', ago(9 * HOUR));
  panelLog('info', 'backups', 'Scheduled backup of Survival World finished', ago(7 * HOUR));
  panelLog('warn', 'deployer', 'Deploy of Marketing Docs failed in building. The old version stays live', ago(48 * MIN));
  panelLog('info', 'deployer', 'Deploy of Payments API finished', ago(14 * MIN));
  panelLog('info', 'uptime', `${projects.length + databases.length + 3} checks done, all up`, ago(MIN));
  setInterval(() => { if (!document.hidden) panelLog('info', 'uptime', `${projects.length + databases.length + cluster.nodes.length + 1} checks done, all up`); }, MIN);

  // What each app writes, over and over: the live log picks a line every few seconds.
  const web = (...paths) => paths.map((p) => `GET ${p} 200 in ${Math.floor(2 + Math.random() * 40)} ms`);
  const APP_LINES = {
    1: ['POST /v1/payments 201 in 38 ms', 'GET /healthz 200 in 1 ms', 'POST /v1/webhooks 200 in 6 ms', 'GET /v1/payments/pay_8231 200 in 9 ms', 'Payout batch done: 14 sent, 0 failed'],
    2: web('/', '/products/linen-shirt', '/cart', '/api/stock', '/products'),
    3: web('/', '/guides/refunds', '/guides/start', '/search?q=invoice'),
    4: ['Sent order-confirmation to 1 address', 'Queue: 3 waiting, 2 working', 'Sent weekly-digest to 412 addresses', 'Retry 1 of 5 for message 88213'],
    6: ['Answered /status in #support', 'Opened ticket 1042', 'Heartbeat 41 ms', 'Closed ticket 1039'],
    7: ['[Server thread/INFO]: Steve_Builds joined the game', '[Server thread/INFO]: <Steve_Builds> who took my diamonds', '[Server thread/INFO]: redstone_rae has made the advancement [Hot Stuff]', '[Server thread/INFO]: Saved the game', '[Server thread/INFO]: There are 6 of a max of 20 players online'],
    8: ['Got connection SteamID 7656119xxxxxxxxxx', 'Zonesystem Start 42', 'World saved ( 48.2ms )', 'Connections 4 ZDOS:181204 sent:0 recv:212'],
  };
  const linesOf = (p) => APP_LINES[p.id] || [`${p.name} listens on port ${p.port}`, 'GET / 200 in 4 ms', 'GET /healthz 200 in 1 ms'];
  const appLogs = {};
  const streams = new Set();
  function appLog(p, message, level = 'info', ts = Date.now()) {
    const entry = { id: newId(), project_id: p.id, deployment_id: null, channel: 'app', level, message, ts };
    const list = appLogs[p.id] ||= [];
    list.push(entry);
    if (list.length > 400) list.shift();
    streams.forEach((s) => { if (s.projectId === p.id) s.send([entry]); });
  }
  function seedAppLog(p) {
    appLogs[p.id] = [];
    const lines = linesOf(p);
    const end = isRunning(p) ? 0 : 2 * DAY;
    for (let i = 24; i > 0; i--) appLog(p, lines[(i * 7) % lines.length], 'info', ago(end + i * 11000));
    if (!isRunning(p)) appLog(p, 'Stopped', 'warn', ago(end));
  }
  projects.forEach(seedAppLog);
  setInterval(() => {
    if (document.hidden) return;
    for (const s of streams) {
      const p = projects.find((x) => x.id === s.projectId);
      if (p && isRunning(p)) { const lines = linesOf(p); appLog(p, lines[Math.floor(Math.random() * lines.length)]); }
    }
  }, 3500);

  function setAppState(p, status) {
    p.app_status = status;
    p.app_pid = status === 'running' ? newPid() : null;
    p.app_started_at = status === 'running' ? Date.now() : null;
    appLog(p, status === 'running' ? `Started ${p.name} on port ${p.port}` : status === 'maintenance' ? 'The maintenance page is shown' : 'Stopped', status === 'running' ? 'info' : 'warn');
  }

  const DB_LOG = {
    postgres: ['database system is ready to accept connections', 'checkpoint starting: time', 'checkpoint complete: wrote 84 buffers (0.5%)', 'automatic vacuum of table "acme_prod.public.payments": index scans: 1'],
    mariadb: ['ready for connections', 'InnoDB: Buffer pool(s) load completed', 'Event Scheduler: Loaded 0 events'],
    redis: ['Ready to accept connections tcp', '100 changes in 300 seconds. Saving...', 'Background saving terminated with success', 'DB saved on disk'],
  };
  function databaseLog(d) {
    const lines = DB_LOG[d.engine];
    const entries = Array.from({ length: 18 }, (_, i) => ({ id: d.id * 1000 + i, ts: Math.floor(Date.now() / (5 * MIN)) * 5 * MIN - (18 - i) * 5 * MIN, level: 'info', channel: d.engine, message: `LOG:  ${lines[i % lines.length]}` }));
    if (d.status !== 'running') entries.push({ id: d.id * 1000 + 99, ts: d.updatedAt, level: 'warn', channel: d.engine, message: 'LOG:  database system is shut down' });
    return { entries, logs: entries.map((e) => e.message).join('\n') };
  }

  // ---------------------------------------------------------------------------
  // Files, variables, dependencies, backups
  // ---------------------------------------------------------------------------
  const tree = (files) => Object.fromEntries(Object.entries(files).map(([path, content]) => [path, { content, modified: ago(HOUR + Math.random() * 20 * DAY) }]));
  const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
  const nodeFiles = (name, start) => ({
    'README.md': `# ${name}\n\nDeployed with WebDep on every push to \`main\`.\n`,
    'package.json': json({ name, version: '2.4.1', type: 'module', scripts: { build: 'tsc -p tsconfig.json', start } }),
    'tsconfig.json': json({ compilerOptions: { target: 'ES2022', module: 'NodeNext', outDir: 'dist', strict: true } }),
    '.gitignore': 'node_modules\ndist\n.env\n',
  });
  const files = {
    p1: tree({
      ...nodeFiles('payments-api', 'node dist/server.js'),
      'src/server.ts': `import http from "node:http";\nimport { verifyWebhook } from "./webhooks.js";\n\nconst port = Number(process.env.PORT ?? 3000);\n\nconst server = http.createServer((req, res) => {\n  if (req.url === "/healthz") {\n    res.writeHead(200, { "content-type": "application/json" });\n    return res.end(JSON.stringify({ status: "ok" }));\n  }\n  if (req.method === "POST" && req.url === "/v1/webhooks") {\n    const ok = verifyWebhook(req.headers["x-signature"]);\n    return res.writeHead(ok ? 200 : 401).end();\n  }\n  res.writeHead(404).end("Not found");\n});\n\nserver.listen(port, () => console.log(\`Listening on port \${port}\`));\n`,
      'src/webhooks.ts': 'import crypto from "node:crypto";\n\nexport function verifyWebhook(signature?: string | string[]) {\n  if (typeof signature !== "string") return false;\n  const secret = process.env.WEBHOOK_SECRET ?? "";\n  const wanted = crypto.createHmac("sha256", secret).digest("hex");\n  return signature.length === wanted.length && crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(wanted));\n}\n',
    }),
    p2: tree({
      ...nodeFiles('storefront', 'next start'), 'next.config.ts': 'export default { images: { formats: ["image/avif"] } };\n',
      'app/page.tsx': 'import { ProductGrid } from "@/components/product-grid";\n\nexport default function Home() {\n  return <ProductGrid featured />;\n}\n',
      'components/product-grid.tsx': 'export function ProductGrid({ featured }: { featured?: boolean }) {\n  return <section data-featured={featured} />;\n}\n',
    }),
    p3: tree({ ...nodeFiles('docs-site', 'vite preview'), 'index.html': '<!doctype html>\n<title>Acme docs</title>\n<div id="root"></div>\n', 'guides/refunds.md': '# Refunds\n\nRefunds arrive in 3 to 5 days.\n' }),
    p4: tree({ ...nodeFiles('email-worker', 'node dist/worker.js'), 'src/worker.ts': 'import { Worker } from "bullmq";\n\nnew Worker("email", async (job) => {\n  await send(job.data);\n});\n' }),
    p5: tree({ 'aggregate.py': 'import schedule\n\n\ndef run():\n    print("Grouping events")\n\n\nschedule.every().hour.do(run)\n', 'requirements.txt': 'pandas>=2.2\nschedule\n' }),
    p6: tree({ 'bot.py': 'import discord\n\nbot = discord.Bot()\n\n\n@bot.slash_command()\nasync def status(ctx):\n    await ctx.respond("Everything works.")\n', 'requirements.txt': 'py-cord>=2.6\n' }),
    p7: tree({
      'server.properties': 'motd=Survival World\nmax-players=20\ndifficulty=normal\nview-distance=10\nwhite-list=false\n', 'eula.txt': 'eula=true\n', 'ops.json': json([{ name: 'redstone_rae', level: 4 }]),
      'plugins/EssentialsX/config.yml': 'ops-name-color: "4"\nteleport-cooldown: 0\n', 'server.jar': '', 'world/level.dat': '', 'logs/latest.log': '[Server thread/INFO]: Done (12.4s)! For help, type "help"\n',
    }),
    p8: tree({ 'start_server.sh': '#!/bin/bash\nexport SteamAppId=892970\n', 'worlds_local/Dedicated.db': '', 'worlds_local/Dedicated.fwl': '', 'adminlist.txt': '// List admin players ID ONE per line\n' }),
    p9: tree({ 'manage.py': '#!/usr/bin/env python\nimport os, sys\n', 'requirements.txt': 'django>=5.1\ngunicorn\n', 'wiki/settings.py': 'DEBUG = False\nALLOWED_HOSTS = ["wiki.acme.example"]\n' }),
    d1: tree({ 'postgresql.conf': "listen_addresses = '127.0.0.1'\nport = 5432\nmax_connections = 100\nshared_buffers = 128MB\n", 'pg_hba.conf': 'host all all 127.0.0.1/32 scram-sha-256\n', PG_VERSION: '17\n', 'base/16384/2619': '' }),
    d2: tree({ 'my.cnf': '[mariadbd]\nport = 4002\nbind-address = 127.0.0.1\n', 'mysql/db.frm': '', ibdata1: '' }),
    d3: tree({ 'redis.conf': 'port 3005\nbind 127.0.0.1\nsave 300 100\n', 'dump.rdb': '' }),
  };
  // Folders that were made by hand and have nothing in them yet end in a slash.
  const filesOf = (key) => (files[key] ||= tree({ 'README.md': '# New app\n\nUpload your files here, or connect a repository.\n' }));
  const SIZES = { 'server.jar': 52 * MB, 'world/level.dat': 2810, 'worlds_local/Dedicated.db': 61 * MB, 'dump.rdb': 3 * MB, ibdata1: 12 * MB };

  function listFiles(all, folder) {
    const prefix = folder ? `${folder}/` : '';
    const entries = new Map();
    for (const [path, f] of Object.entries(all)) {
      if (!path.startsWith(prefix) || path === prefix) continue;
      const [name, ...rest] = path.slice(prefix.length).split('/');
      const isDir = rest.length > 0;
      const modified = Math.max(f.modified, (entries.get(name)?.modified || 0) * 1000);
      entries.set(name, { name, is_dir: isDir, size: isDir ? 0 : SIZES[path] || f.content.length, modified: seconds(modified) });
    }
    return [...entries.values()].sort((a, b) => b.is_dir - a.is_dir || a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
  }
  const under = (path) => (key) => key === path || key.startsWith(`${path}/`);

  const env = {
    1: [['NODE_ENV', 'production'], ['DATABASE_URL', 'postgresql://acme:demo-password@127.0.0.1:5432/acme_prod', true], ['DB_POOL_SIZE', '40'], ['WEBHOOK_SECRET', 'demo-webhook-secret', true], ['PAYOUT_CURRENCY', 'EUR']],
    2: [['NEXT_PUBLIC_API_URL', 'https://api.acme.example'], ['SESSION_SECRET', 'demo-session-secret', true], ['DATABASE_URL', 'mysql://shop:demo-password@127.0.0.1:4002/storefront', true]],
    3: [['VITE_SEARCH', 'on']],
    9: [['DJANGO_SECRET_KEY', 'demo-secret-key', true], ['DJANGO_DEBUG', '0']],
  };
  for (const pid of Object.keys(env)) env[pid] = env[pid].map(([key, value, secret = false]) => ({ key, value, is_secret: secret }));
  const envOf = (id) => (env[id] ||= []);
  const parseDotenv = (text) => String(text || '').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#') && l.includes('=')).map((l) => {
    const at = l.indexOf('=');
    return { key: l.slice(0, at).replace(/^export /, '').trim(), value: l.slice(at + 1).trim().replace(/^(["'])(.*)\1$/, '$2') };
  });
  function setEnv(id, { key, value, is_secret: secret = true }) {
    const row = envOf(id).find((v) => v.key === key);
    if (row) Object.assign(row, { value, is_secret: secret });
    else envOf(id).push({ key, value, is_secret: secret });
  }

  const dep = (name, wanted, installed, dev = false) => ({ name, wanted, installed, dev });
  const DEPENDENCIES = {
    1: ['npm', 'package.json', [dep('pg', '^8.16.0', '8.16.3'), dep('pino', '^9.9.0', '9.9.5'), dep('zod', '^4.1.0', '4.1.13'), dep('typescript', '^5.9.0', '5.9.3', true), dep('vitest', '^3.2.0', '3.2.4', true)]],
    2: ['npm', 'package.json', [dep('next', '^16.0.0', '16.0.10'), dep('react', '^19.2.0', '19.2.3'), dep('react-dom', '^19.2.0', '19.2.3'), dep('mysql2', '^3.15.0', '3.15.3'), dep('tailwindcss', '^4.1.0', '4.1.18', true)]],
    3: ['npm', 'package.json', [dep('react', '^19.2.0', '19.2.3'), dep('@acme/docs-theme', '^2.0.0', null), dep('vite', '^7.2.0', '7.2.7', true)]],
    4: ['npm', 'package.json', [dep('bullmq', '^5.60.0', '5.66.1'), dep('nodemailer', '^7.0.0', '7.0.11'), dep('ioredis', '^5.8.0', '5.8.2')]],
    5: ['pip', 'requirements.txt', [dep('pandas', '>=2.2', '2.3.3'), dep('schedule', 'any', '1.2.2')]],
    6: ['pip', 'requirements.txt', [dep('py-cord', '>=2.6', '2.6.1')]],
    9: ['pip', 'requirements.txt', [dep('django', '>=5.1', '5.2.9'), dep('gunicorn', 'any', '23.0.0')]],
  };

  const backups = {};
  const schedules = {};
  function makeBackup(key, { ts, note = '', locked = false, createdBy = 'admin', status = 'complete' }) {
    const isDb = key.startsWith('d');
    return {
      id: newId(), ts, kind: isDb ? 'database-dump' : 'full-snapshot', size: Math.round(usageOf(key).disk * MB * 0.38), note, path: '', releaseId: null, storageMode: 'local', coreBackupPath: '',
      sourceNodeId: null, status, error: '', checksumSha256: randomHex(64), fileCount: isDb ? 1 : 1200, locked, createdBy, completedAt: ts + 40000, finishedAt: ts + 40000, format: isDb ? 'dump' : 'archive',
    };
  }
  const nextAt = (hour, day = null) => {
    const at = new Date();
    at.setHours(hour, 0, 0, 0);
    if (at <= new Date()) at.setDate(at.getDate() + 1);
    while (day !== null && at.getDay() !== day) at.setDate(at.getDate() + 1);
    return at.getTime();
  };
  for (const key of ['p1', 'p2', 'p7', 'p8', 'd1', 'd2']) {
    schedules[key] = { everyDays: 1, keep: 7, nextRunAt: nextAt(3), lastRunAt: nextAt(3) - DAY, lastError: '' };
    backups[key] = [
      ...[1, 2, 3].map((d) => makeBackup(key, { ts: nextAt(3) - d * DAY, note: 'Scheduled backup', createdBy: 'schedule' })),
      makeBackup(key, { ts: ago(19 * DAY), note: 'Before the big update', locked: true }),
    ];
  }
  const backupsOf = (key) => (backups[key] ||= []);
  const findBackup = (key, id) => backupsOf(key).find((b) => b.id === Number(id)) || fail(404, 'Backup not found');
  const panelBackup = (kind, ts) => ({ name: `${kind}-${new Date(ts).toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-')}.dump`, size: Math.round((3.1 + Math.random() * 0.4) * MB), createdAt: ts, kind });
  const panelBackups = [1, 2, 3, 4, 5, 6, 7].map((d) => panelBackup('daily', nextAt(4) - d * DAY));
  panelBackups.push(panelBackup('pre-upgrade', ago(33 * DAY)));

  // ---------------------------------------------------------------------------
  // Settings, ports, moves, modules
  // ---------------------------------------------------------------------------
  const settings = {
    panel_theme: 'charcoal', min_free_mb: '500', default_retention: '10', step_timeout_s: '7200', deploy_timeout_s: '14400', deploy_concurrency: '2',
    registration_email_domains: 'acme.example', require_2fa: 'admins', allow_registration: 'true',
  };
  let updateChannel = 'stable';
  let updateRepo = 'https://github.com/justnixx/WebDep';

  const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
  const pools = {
    1: { min: 3000, max: 3011, ports: new Set([2456, 2457, ...range(3000, 3011), 5432]), closed: new Set([3011]), public: new Set([2456, 2457]), ips: [{ id: 1, ip: '203.0.113.10', label: 'Main' }, { id: 2, ip: '203.0.113.11', label: 'Mail' }] },
    2: { min: 4000, max: 4009, ports: new Set([...range(4000, 4009), 25565]), closed: new Set(), public: new Set([25565]), ips: [{ id: 3, ip: '198.51.100.24', label: 'Main' }] },
  };
  const poolOf = (nid) => pools[Number(nid)] || fail(404, 'Server not found');

  function portUsers(nid) {
    const out = new Map();
    const add = (port, kind, app, role, running) => port && out.set(port, { kind, id: app.id, name: app.name, role, running, access: app.access_mode || app.accessMode });
    for (const p of projects) if (p.node_id === nid) { add(p.port, kindOf(p), p, 'main', isRunning(p)); p.extraPorts.forEach((x) => add(x, kindOf(p), p, 'extra', isRunning(p))); }
    for (const d of databases) if (d.nodeId === nid) { add(d.port, 'database', d, 'main', d.status === 'running'); d.extraPorts.forEach((x) => add(x, 'database', d, 'extra', d.status === 'running')); }
    return out;
  }
  function freePort(nid) {
    const pool = poolOf(nid);
    const used = portUsers(Number(nid));
    return [...pool.ports].sort((a, b) => a - b).find((p) => p >= pool.min && !pool.closed.has(p) && !used.has(p));
  }
  function poolView(nid) {
    const pool = poolOf(nid);
    const used = portUsers(nid);
    const all = [...new Set([...pool.ports, ...used.keys()])].sort((a, b) => a - b);
    return {
      firewallManaged: true, firewallNote: null,
      pool: {
        nodeId: nid, portMin: pool.min, portMax: pool.max, firewall: { state: 'ok', error: null, syncedAt: ago(20 * MIN) },
        ports: all.map((port) => ({ port, open: !pool.closed.has(port), public: pool.public.has(port), manual: port < pool.min || port > pool.max, inPool: pool.ports.has(port), usedBy: used.get(port) || null })),
      },
    };
  }
  const portList = (text) => String(text || '').split(/[\s,]+/).filter(Boolean).flatMap((part) => {
    const [a, b] = part.split('-').map(Number);
    return range(a, b || a).filter((p) => p >= 1024 && p <= 65535);
  });
  function checkPort(app, nid, port) {
    if (!(port >= 1024 && port <= 65535)) fail(400, 'Choose a port between 1024 and 65535.');
    const user = portUsers(nid).get(port);
    if (user && user.id !== app.id) fail(400, `Port ${port} is already used by ${user.name}.`);
    if (!poolOf(nid).ports.has(port)) fail(400, `Port ${port} is not one of this server's ports. Add it in Admin, Ports first.`);
  }

  const migrations = [];
  const databaseMoves = {};
  const moduleRuns = [
    { id: 'run-1', nodeId: 1, nodeName: 'vps-mumbai-01', title: 'Install Node.js & npm 24.12.0', moduleIds: ['node'], actor: 'admin', startedAt: ago(9 * DAY), finishedAt: ago(9 * DAY) + 38000, status: 'done', text: 'Downloading Node.js 24.12.0\nChecking the download\nUnpacking\nnode v24.12.0 is in use\nDone.\n' },
  ];
  const enrollTokens = [];

  const nodeView = (n) => {
    const { modules, net, ...rest } = n;
    const network = cluster.networkOf(n);
    const apps = projects.filter((p) => p.node_id === n.id);
    return {
      ...rest, lastSeenAt: ago(2000), updatedAt: ago(2000), wgPubkey: '', wgEndpoint: `${n.publicIp}:51820`,
      metrics: { ...n.metrics, rxBytesSec: network.inboundBps, txBytesSec: network.outboundBps, totalRxBytes: network.totalRxBytes, totalTxBytes: network.totalTxBytes, interfaceCount: network.interfaceCount },
      projectCount: apps.length, databaseCount: databases.filter((d) => d.nodeId === n.id).length, gameCount: apps.filter((p) => p.project_type.startsWith('game')).length,
    };
  };
  const pctOf = (part, all) => Math.round((part / all) * 100);
  const nodeSummary = (n) => {
    const m = n.metrics;
    const net = cluster.networkOf(n);
    const v = nodeView(n);
    const services = projects.filter((p) => p.node_id === n.id && p.project_kind === 'service').length;
    return {
      id: n.id, name: n.name, displayName: n.displayName, region: n.region, status: n.status, isLocal: n.isLocal, meshIp: n.meshIp, publicIp: n.publicIp, cpuCores: n.capabilities.cpuCores,
      cpuPct: Math.round(m.cpuPct), memUsed: m.memUsed, memTotal: m.memTotal, memFree: m.memTotal - m.memUsed, memPct: pctOf(m.memUsed, m.memTotal), diskUsed: m.diskUsed, diskTotal: m.diskTotal, diskFree: m.diskTotal - m.diskUsed,
      diskPct: pctOf(m.diskUsed, m.diskTotal), inboundBps: net.inboundBps, outboundBps: net.outboundBps, totalRxBytes: net.totalRxBytes, totalTxBytes: net.totalTxBytes, interfaceCount: net.interfaceCount, netHistory: net.history,
      projectCount: v.projectCount, websiteCount: v.projectCount - services, serviceCount: services, databaseCount: v.databaseCount,
    };
  };
  const findNode = (id) => cluster.find(id) || fail(404, 'Server not found');

  // ---------------------------------------------------------------------------
  // Overview, usage, uptime
  // ---------------------------------------------------------------------------
  const wobble = (v) => Math.max(0.1, Math.round((v + (Math.random() - 0.5) * v * 0.3) * 10) / 10);

  function resource(key, running, node, fields) {
    const u = usageOf(key);
    const memory = running ? u.memory * MB : 0;
    return {
      id: key, cpuPct: running ? wobble(u.cpu) : 0, memoryBytes: memory, memoryFormatted: running ? bytesText(memory) : '0 MB', memoryPct: Math.round((memory / node.metrics.memTotal) * 1000) / 10,
      diskBytes: u.disk * MB, diskFormatted: bytesText(u.disk * MB), diskPct: Math.round(((u.disk * MB) / node.metrics.diskTotal) * 1000) / 10,
      projectId: null, databaseId: null, nodeId: node.id, commitSha: null, domain: null, ...fields,
    };
  }
  usage.panel = { cpu: 0.3, memory: 24, disk: 61 };

  function overview(nodeId) {
    const focus = cluster.find(nodeId) || cluster.local();
    const here = (nid) => !cluster.find(nodeId) || nid === focus.id;
    const resources = [
      ...(here(1) ? [resource('panel', true, cluster.local(), { name: 'WebDep', kind: 'panel', status: 'running', pid: 1482, port: 4600 })] : []),
      ...projects.filter((p) => here(p.node_id)).map((p) => resource(`p${p.id}`, isRunning(p), cluster.find(p.node_id), {
        name: p.name, kind: kindOf(p), status: p.app_status, pid: p.app_pid, port: p.port, projectId: p.id, commitSha: p.deployed_sha, domain: p.domains[0] || null, projectType: p.project_type, startCmd: p.start_cmd,
      })),
      ...databases.filter((d) => here(d.nodeId)).map((d) => resource(`d${d.id}`, d.status === 'running', cluster.find(d.nodeId), {
        name: d.name, kind: 'database', status: d.status, pid: d.status === 'running' ? d.pid : null, port: d.port, databaseId: d.id,
      })),
    ];
    const apps = resources.filter((r) => r.kind !== 'panel');
    const sum = (key) => apps.reduce((total, r) => total + r[key], 0);
    const m = focus.metrics;
    const overhead = Math.max(0.6 * GB, m.memUsed - apps.filter((r) => r.nodeId === focus.id).reduce((t, r) => t + r.memoryBytes, 0));
    return {
      projects: projects.map((p) => {
        const r = resources.find((x) => x.projectId === p.id);
        return {
          project: projectView(p), active: activeDeployment(p), behind: 0, ahead: 0, lastSuccess: deployments.find((d) => d.project_id === p.id && d.status === 'success') || null,
          app: { running: isRunning(p), pid: p.app_pid, startedAt: p.app_started_at, cpuPct: r?.cpuPct ?? null, memoryBytes: r?.memoryBytes ?? null, memoryFormatted: r?.memoryFormatted ?? null, diskBytes: r?.diskBytes ?? null, diskFormatted: r?.diskFormatted ?? null },
        };
      }),
      resources,
      summary: {
        totalManagedMemory: sum('memoryBytes'), totalManagedMemoryFormatted: bytesText(sum('memoryBytes')), totalManagedCpu: Math.round(sum('cpuPct') * 10) / 10, totalManagedDisk: sum('diskBytes'), totalManagedDiskFormatted: bytesText(sum('diskBytes')),
        panelMemory: 24 * MB, panelMemoryFormatted: '24.0 MB', panelCpu: 0.3, panelDisk: 61 * MB, panelDiskFormatted: '61.0 MB', systemOverheadMemory: overhead, systemOverheadMemoryFormatted: bytesText(overhead), systemOverheadCpu: 2.1,
        runningWorkloadsCount: apps.filter((r) => r.status === 'running').length, totalWorkloadsCount: apps.length,
      },
      recent: deployments.slice(0, 25),
      monitor: {
        cpu: { pct: Math.round(m.cpuPct), cores: focus.capabilities.cpuCores }, memory: { total: m.memTotal, used: m.memUsed, free: m.memTotal - m.memUsed, pct: pctOf(m.memUsed, m.memTotal) },
        disk: { total: m.diskTotal, used: m.diskUsed, free: m.diskTotal - m.diskUsed, pct: pctOf(m.diskUsed, m.diskTotal) }, uptime_s: m.uptimeS, processes: [],
      },
      network: cluster.networkOf(focus),
      nodes: cluster.nodes.map(nodeSummary), nodeCount: cluster.nodes.length, nodeLabel: focus.name,
    };
  }

  function usageView(key, app, running, node, kind, status) {
    const u = usageOf(key);
    const net = cluster.networkOf(node);
    const share = running ? Math.min(0.6, 0.08 + u.cpu / 30) : 0;
    const part = (s) => ({ ts: s.ts, inboundBps: Math.round(s.inboundBps * share), outboundBps: Math.round(s.outboundBps * share) });
    const m = node.metrics;
    return {
      projectId: app.id, projectKind: kind, status, running, port: app.port,
      cpu: { percent: running ? wobble(u.cpu) : 0, hostCores: node.capabilities.cpuCores, activePids: running ? 1 + (app.id % 3) : 0 },
      ram: { bytes: running ? u.memory * MB : 0, formatted: running ? bytesText(u.memory * MB) : '0 B', hostTotalBytes: m.memTotal, hostTotalFormatted: bytesText(m.memTotal), percentOfHost: running ? Math.round(((u.memory * MB) / m.memTotal) * 1000) / 10 : 0 },
      disk: { bytes: u.disk * MB, formatted: bytesText(u.disk * MB), vpsTotalBytes: m.diskTotal, vpsFreeBytes: m.diskTotal - m.diskUsed, vpsFreeFormatted: bytesText(m.diskTotal - m.diskUsed), percentOfVps: Math.round(((u.disk * MB) / m.diskTotal) * 1000) / 10 },
      network: { ...part(net), totalRxBytes: running ? Math.round(u.disk * MB * 1.7) : 0, totalTxBytes: running ? Math.round(u.disk * MB * 3.1) : 0, interfaceCount: 1, history: net.history.map(part) },
    };
  }

  // Half hours of the last day with a gap: [slot, percent]. The rest was up.
  const GAPS = { 'website-3': [[19, 86.7]], 'service-4': [[7, 93.3], [8, 60]], 'service-8': [[30, 0], [31, 46.7]], 'node-2': [[7, 96.7]] };
  function uptime() {
    const row = (kind, id, name, sub, nodeId, status, latencyMs) => {
      const gaps = new Map(GAPS[`${kind}-${id}`] || []);
      const stopped = status === 'stopped';
      const bar = Array.from({ length: 48 }, (_, i) => (stopped ? null : gaps.get(i) ?? 100));
      const day = stopped ? null : bar.reduce((a, b) => a + b, 0) / 48;
      const over = (days) => (stopped ? 99.9 : 100 - (100 - day) / days);
      return { kind, id, name, sub, nodeId, state: status, detail: '', latencyMs: status === 'up' ? latencyMs : null, lastCheckedAt: ago(Date.now() % MIN), uptime24h: day, uptime7d: over(7), uptime30d: over(30), bar };
    };
    const stateOf = (status) => (status === 'running' ? 'up' : status === 'maintenance' ? 'maintenance' : 'stopped');
    return {
      computedAt: Date.now(), intervalS: 60,
      targets: [
        row('panel', 0, 'WebDep panel', cluster.version, null, 'up', 1),
        ...cluster.nodes.map((n) => row('node', n.id, n.displayName || n.name, n.isLocal ? 'Main server' : 'Node', n.id, n.status === 'offline' ? 'down' : 'up', n.isLocal ? 0 : 118)),
        ...projects.map((p) => row(kindOf(p), p.id, p.name, p.project_type, p.node_id, stateOf(p.app_status), 4 + p.id * 3)),
        ...databases.map((d) => row('database', d.id, d.name, d.engine, d.nodeId, stateOf(d.status), 1)),
      ],
    };
  }

  // ---------------------------------------------------------------------------
  // Requests
  // ---------------------------------------------------------------------------
  class ApiError extends Error {
    constructor(status, message) { super(message); this.status = status; }
  }
  function fail(status, message) { throw new ApiError(status, message); }
  const notInDemo = (what) => () => fail(400, `${what} is switched off in the demo.`);

  const routes = [];
  /** `path` may hold :names. The handler gets { id, …names, q, body } and returns what is sent as JSON. */
  function on(method, path, handler) {
    const names = [];
    const pattern = path.replace(/:(\w+)/g, (_, name) => { names.push(name); return '([^/]+)'; });
    routes.push({ method, re: new RegExp(`^${pattern}$`), names, handler });
  }
  const ok = () => ({ ok: true });

  // ----- Signing in -----
  const login = () => ({ user: me, csrf: 'demo', twoFactorRequired: false, activeSessions: sessions[1].length, passkeyCount: passkeys.length });
  const signIn = () => { signedIn = true; return login(); };
  on('GET', '/api/theme', () => ({ theme: settings.panel_theme }));
  on('GET', '/api/auth/me', login);
  on('POST', '/api/auth/login', signIn);
  on('POST', '/api/auth/2fa/verify-login', signIn);
  on('POST', '/api/auth/logout', () => { signedIn = false; return ok(); });
  on('POST', '/api/auth/presence', () => ({ ok: true, presence: 'online' }));
  on('GET', '/api/auth/registration', () => ({ enabled: settings.allow_registration === 'true' }));
  on('GET', '/api/auth/register/challenge', () => ({ challenge: 'demo', difficulty: 1 }));
  on('POST', '/api/auth/register', ({ body }) => {
    requests.unshift({ id: newId(), email: body.email, username: body.username, displayName: body.displayName || body.username, status: 'pending', reason: null, ip: '203.0.113.50', createdAt: Date.now(), reviewedBy: null, reviewedAt: null });
    return { ok: true, message: 'Your request was sent. An admin will look at it.' };
  });
  on('PATCH', '/api/auth/profile', ({ body }) => Object.assign(me, { displayName: String(body.displayName || '').trim(), email: String(body.email || '').trim() }));
  on('POST', '/api/auth/password', notInDemo('Changing the password'));
  on('POST', '/api/auth/reset', notInDemo('Changing the password'));
  on('GET', '/api/auth/sessions', () => ({ current: 'demo', sessions: sessions[1] }));
  on('DELETE', '/api/auth/sessions/:ref', ({ ref }) => { sessions[1] = sessions[1].filter((s) => s.ref !== ref || ref === 'demo'); return ok(); });
  on('POST', '/api/auth/sessions/revoke-others', () => { const revoked = sessions[1].length - 1; sessions[1].length = 1; return { ok: true, revoked }; });
  on('GET', '/api/auth/passkeys', () => ({ passkeys }));
  on('POST', '/api/auth/passkeys/register/start', notInDemo('Adding a passkey'));
  on('POST', '/api/auth/passkeys/login/start', notInDemo('Signing in with a passkey'));
  on('DELETE', '/api/auth/passkeys/:id', ({ id }) => { passkeys.splice(passkeys.findIndex((p) => p.id === Number(id)), 1); return ok(); });
  on('POST', '/api/auth/2fa/setup', () => ({ secret: 'DEMODEMODEMODEMO', otpauthUrl: 'otpauth://totp/WebDep:admin?secret=DEMODEMODEMODEMO&issuer=WebDep', account: 'admin', issuer: 'WebDep' }));
  on('POST', '/api/auth/2fa/enable', () => { me.totpEnabled = true; return { ok: true, backupCodes: range(1, 8).map(() => `${randomHex(4)}-${randomHex(4)}`) }; });
  on('POST', '/api/auth/2fa/disable', () => { me.totpEnabled = false; return ok(); });

  // ----- People -----
  const findUser = (id) => users.find((u) => u.id === Number(id)) || fail(404, 'User not found');
  on('GET', '/api/users', () => users);
  on('POST', '/api/users', ({ body }) => {
    if (users.some((u) => u.username === body.username)) fail(409, 'This username is taken.');
    const user = makeUser({ id: newId(), username: body.username, email: body.email, displayName: body.displayName, role: body.role, mustChangePassword: body.mustChangePassword, created_at: Date.now() });
    user.access.panel = body.panelPowers || [];
    for (const g of body.grants || []) user.access[`${g.scope}s`][g.id === 'all' ? '*' : g.id] = g.powers;
    users.push(user);
    audit('user.create', { target: user.username, detail: 'Created the account' });
    return user;
  });
  on('PUT', '/api/users/:id', ({ id, body }) => {
    const user = findUser(id);
    const { panelPowers, password, ...fields } = body;
    Object.assign(user, fields);
    if (fields.role) user.isAdmin = fields.role === 'admin';
    if (panelPowers) user.access.panel = panelPowers;
    audit('user.update', { target: user.username, detail: 'Changed the account' });
    return user;
  });
  on('DELETE', '/api/users/:id', ({ id }) => { const user = findUser(id); users.splice(users.indexOf(user), 1); audit('user.delete', { target: user.username, detail: 'Removed the account' }); return { ok: true, lostRepoAccess: [] }; });
  on('POST', '/api/users/:id/reset-2fa', ({ id }) => { findUser(id).totpEnabled = false; return ok(); });
  on('POST', '/api/users/:id/reset-link', () => ({ token: `demo-${randomHex(12)}`, expiresAt: Date.now() + DAY }));
  on('GET', '/api/users/:id/sessions', ({ id }) => ({ sessions: sessions[id] || [] }));
  on('DELETE', '/api/users/:id/sessions', ({ id }) => { const revoked = (sessions[id] || []).length; sessions[id] = []; return { ok: true, revoked }; });
  on('DELETE', '/api/users/:id/sessions/:ref', ({ id, ref }) => { sessions[id] = (sessions[id] || []).filter((s) => s.ref !== ref); return ok(); });

  const findRequest = (id) => requests.find((r) => r.id === Number(id)) || fail(404, 'Request not found');
  const review = (r, status, reason = null) => Object.assign(r, { status, reason, reviewedBy: me.username, reviewedAt: Date.now() });
  on('GET', '/api/requests', ({ q }) => requests.filter((r) => (q.get('status') || 'pending') !== 'pending' || r.status === 'pending'));
  on('POST', '/api/requests/:id/approve', ({ id }) => {
    const r = review(findRequest(id), 'approved');
    const user = makeUser({ id: newId(), username: r.username, email: r.email, displayName: r.displayName, created_at: Date.now() });
    users.push(user);
    audit('account.approve', { target: r.username, detail: 'Approved the request' });
    return { ok: true, userId: user.id };
  });
  on('POST', '/api/requests/:id/reject', ({ id, body }) => { review(findRequest(id), 'rejected', body.reason || null); return ok(); });
  on('DELETE', '/api/requests/:id', ({ id }) => { requests.splice(requests.indexOf(findRequest(id)), 1); return ok(); });

  const POWERS = {
    website: ['logs', 'files', 'files_write', 'deploy', 'process', 'backups', 'env', 'domains', 'projects_manage', 'activity', 'access_manage', 'app_delete'],
    service: ['logs', 'files', 'files_write', 'deploy', 'process', 'backups', 'env', 'services_manage', 'activity', 'access_manage', 'app_delete'],
    database: ['databases', 'env', 'databases_manage', 'backups', 'activity', 'access_manage', 'app_delete'],
  };
  on('GET', '/api/access/:scope/:id', ({ scope, id, q }) => {
    const isDb = scope === 'database';
    const app = isDb ? findDatabase(id) : findProject(id);
    const kind = isDb ? 'database' : kindOf(app);
    const powersOf = (u) => u.access[`${scope}s`]?.[id];
    const person = ({ id: uid, username, displayName, email }) => ({ id: uid, username, displayName, email });
    const people = users.filter((u) => !u.isAdmin && !u.disabled);
    const text = (q.get('q') || '').toLowerCase();
    return {
      scope, id: Number(id), name: app.name, kind, catalog: POWERS[kind], grantable: [...POWERS[kind]].sort(),
      users: people.filter(powersOf).map((u) => ({ ...person(u), powers: powersOf(u), viaAll: false, editable: true })),
      candidates: text ? people.filter((u) => !powersOf(u) && `${u.username} ${u.displayName} ${u.email}`.toLowerCase().includes(text)).map(person) : [],
    };
  });
  on('PUT', '/api/access/:scope/:id/:user', ({ scope, id, user, body }) => { findUser(user).access[`${scope}s`][id] = body.powers || []; return ok(); });
  on('DELETE', '/api/access/:scope/:id/:user', ({ scope, id, user }) => { delete findUser(user).access[`${scope}s`][id]; return ok(); });

  on('GET', '/api/git-credentials', () => gitCredentials.map(credentialView));
  on('POST', '/api/git-credentials', ({ body }) => {
    if (!String(body.token || '').trim()) fail(400, 'Paste a GitHub token first.');
    const c = { id: newId(), label: body.label || 'GitHub token', tokenHint: `••••${String(body.token).slice(-4)}`, githubLogin: 'acme-deployer', createdAt: Date.now(), lastUsedAt: null };
    gitCredentials.push(c);
    return credentialView(c);
  });
  on('DELETE', '/api/git-credentials/:id', ({ id }) => {
    const i = gitCredentials.findIndex((c) => c.id === Number(id));
    if (i < 0) fail(404, 'Token not found');
    const unlinkedApps = credentialView(gitCredentials[i]).projects;
    gitCredentials.splice(i, 1);
    projects.forEach((p) => { if (p.git_credential_id === Number(id)) p.git_credential_id = null; });
    return { ok: true, unlinkedApps };
  });
  const gitAccess = (p) => {
    const c = gitCredentials.find((x) => x.id === p.git_credential_id);
    return c ? { linked: true, owner: me.username, mine: true, label: c.label, credentialId: c.id } : { linked: false, owner: '', mine: false };
  };
  on('GET', '/api/projects/:id/git-access', ({ id }) => gitAccess(findProject(id)));
  on('PUT', '/api/projects/:id/git-access', ({ id, body }) => { const p = findProject(id); p.git_credential_id = body.credentialId ?? null; return gitAccess(p); });
  on('GET', '/api/github/repos', () => projects.filter((p) => p.repo_url !== 'local').map((p) => ({ full_name: p.repo_url.replace('https://github.com/', ''), clone_url: `${p.repo_url}.git`, private: p.git_credential_id === 1, default_branch: 'main', token_label: 'Work account', credential_id: 1 })));
  on('POST', '/api/git/branches', () => ({ default: 'main', branches: ['main', 'develop', 'next'] }));

  // ----- Home and uptime -----
  on('GET', '/api/overview', ({ q }) => overview(q.get('nodeId')));
  on('GET', '/api/overview/network', ({ q }) => ({
    ...cluster.networkOf(cluster.find(q.get('nodeId')) || cluster.local()),
    perNode: Object.fromEntries(cluster.nodes.map((n) => [n.id, cluster.networkOf(n)])),
  }));
  on('GET', '/api/uptime', uptime);
  on('GET', '/api/panel/logs', ({ q }) => panelLogs.filter((l) => l.id > Number(q.get('after') || 0)));
  on('GET', '/api/audit', ({ q }) => {
    const [pid, did] = [q.get('projectId'), q.get('databaseId')];
    const [actor, text] = [(q.get('actor') || '').toLowerCase(), (q.get('q') || '').toLowerCase()];
    return auditLog.filter((r) => (!pid || r.projectId === Number(pid)) && (!did || r.target === `DB #${did}`) && (!actor || r.actor.toLowerCase().includes(actor))
      && (!text || `${r.action} ${r.target} ${r.detail}`.toLowerCase().includes(text)) && (!q.get('before') || r.id < Number(q.get('before')))).slice(0, Number(q.get('limit')) || 100);
  });

  // ----- Websites, services and games -----
  on('GET', '/api/projects', () => projects.map(projectView));
  on('POST', '/api/projects', ({ body }) => {
    if (projects.some((p) => p.slug === body.slug)) fail(409, 'An app with this folder name exists already.');
    const nid = Number(body.node_id) || 1;
    const p = makeProject({ ...body, id: newId(), node_id: nid, port: Number(body.port) || freePort(nid) || null, repo_url: body.repo_url || 'local', created_at: Date.now(), updated_at: Date.now() }, [0.4, 72, 41]);
    checkPort(p, nid, p.port);
    projects.push(p);
    audit('project.create', { project: p, detail: 'Created' });
    if (p.repo_url !== 'local') {
      commits[p.id] = [{ sha: randomHex(40), message: 'First version', author: me.username, date: ago(HOUR) }];
      startDeployment(p, commits[p.id][0]);
    }
    return projectView(p);
  });
  on('PUT', '/api/projects/:id', ({ id, body }) => {
    const p = findProject(id);
    if (body.port && Number(body.port) !== p.port) checkPort(p, p.node_id, Number(body.port));
    Object.assign(p, body, { id: p.id, updated_at: Date.now() });
    audit('project.update', { project: p, detail: 'Changed the settings' });
    return projectView(p);
  });
  on('DELETE', '/api/projects/:id', ({ id }) => {
    const p = findProject(id);
    audit('project.delete', { target: p.name, detail: 'Deleted' });
    projects.splice(projects.indexOf(p), 1);
    databases.forEach((d) => { if (d.linkedProjectId === p.id) d.linkedProjectId = null; });
    for (const list of [deployments, releases]) for (let i = list.length - 1; i >= 0; i--) if (list[i].project_id === p.id) list.splice(i, 1);
    return ok();
  });
  on('GET', '/api/projects/:id/usage', ({ id }) => { const p = findProject(id); return usageView(`p${p.id}`, p, isRunning(p), cluster.find(p.node_id), kindOf(p), p.app_status); });
  for (const action of ['start', 'restart', 'stop']) {
    on('POST', `/api/projects/:id/${action}`, async ({ id }) => {
      const p = findProject(id);
      if (p.repo_url !== 'local' && !p.deployed_sha) fail(400, `'${p.name}' has not been deployed yet. Deploy it first.`);
      await wait(action === 'restart' ? 2200 : 700);
      setAppState(p, action === 'stop' ? 'stopped' : 'running');
      audit(`project.${action}`, { project: p, detail: { start: 'Started', restart: 'Restarted', stop: 'Stopped' }[action] });
      return { ok: true, pid: p.app_pid };
    });
  }
  on('POST', '/api/projects/:id/maintenance', ({ id }) => {
    const p = findProject(id);
    setAppState(p, p.app_status === 'maintenance' ? 'running' : 'maintenance');
    return { ...projectView(p), maintenance: p.app_status === 'maintenance', pid: p.app_pid };
  });
  on('POST', '/api/projects/:id/console', async ({ id, body }) => {
    const p = findProject(id);
    if (!isRunning(p)) fail(400, 'The app is not running.');
    appLog(p, `> ${body.command}`);
    await wait(250);
    const word = String(body.command).replace(/^\//, '').split(' ')[0];
    appLog(p, p.project_type.startsWith('game:minecraft') ? { list: '[Server thread/INFO]: There are 2 of a max of 20 players online: Steve_Builds, redstone_rae', say: `[Server thread/INFO]: [Server] ${String(body.command).replace(/^\/?say /, '')}` }[word] || '[Server thread/INFO]: Done' : 'Done');
    return ok();
  });
  on('GET', '/api/projects/:id/caddy', ({ id }) => { const p = findProject(id); return { domains: p.domains, config: p.domains.length ? `${p.domains.join(', ')} {\n\tencode zstd gzip\n\treverse_proxy 127.0.0.1:${p.port}\n}\n` : '' }; });
  on('POST', '/api/projects/:id/caddy/apply', ({ id, body }) => { const p = findProject(id); p.domains = body.domains || p.domains; return ok(); });
  on('GET', '/api/projects/:id/dependencies', ({ id }) => { const d = DEPENDENCIES[id]; return { groups: d ? [{ manager: d[0], file: d[1], packages: d[2], note: null }] : [] }; });
  on('POST', '/api/projects/:id/detect', ({ id }) => { const p = findProject(id); return { type: p.project_type, install: p.install_cmd, build: p.build_cmd, start: p.start_cmd }; });
  on('POST', '/api/projects/:id/webhook-secret/rotate', () => ({ webhookSecret: `demo-${randomHex(24)}` }));

  on('GET', '/api/projects/:id/commits', ({ id }) => {
    const p = findProject(id);
    return (commits[p.id] || []).map((c) => ({ ...c, shortSha: shortSha(c.sha), live: c.sha === p.deployed_sha, deployedBefore: releases.some((r) => r.project_id === p.id && r.sha === c.sha && r.status === 'succeeded') }));
  });
  on('POST', '/api/projects/:id/fetch', async ({ id }) => {
    const p = findProject(id);
    await wait(600);
    const sha = commits[p.id]?.[0]?.sha || p.deployed_sha || '';
    return { status: 'up_to_date', sha, hasNewCommits: false, needsDeploy: sha !== p.deployed_sha };
  });
  on('POST', '/api/projects/:id/deploy', ({ id, body }) => { const p = findProject(id); return { deploymentId: startDeployment(p, commitOf(p, body.sha || commits[p.id]?.[0]?.sha)).id }; });
  on('GET', '/api/deployments', ({ q }) => deployments.filter((d) => !q.get('project') || d.project_id === Number(q.get('project'))).slice(0, Number(q.get('limit')) || 200));
  on('GET', '/api/deployments/:id', ({ id }) => ({ deployment: deployments.find((d) => d.id === Number(id)) || fail(404, 'Deployment not found'), logs: deployLogs[id] || [] }));
  on('POST', '/api/deployments/:id/cancel', ({ id }) => {
    const d = deployments.find((x) => x.id === Number(id)) || fail(404, 'Deployment not found');
    if (isActive(d)) Object.assign(d, { status: 'cancelled', finished_at: Date.now(), error: `Cancelled by ${me.username}` });
    return ok();
  });
  const releaseView = (r) => ({ ...r, live: projects.some((p) => p.current_release_id === r.id) });
  const findRelease = (id) => releases.find((r) => r.id === Number(id)) || fail(404, 'Release not found');
  on('GET', '/api/projects/:id/releases', ({ id }) => releases.filter((r) => r.project_id === Number(id)).map(releaseView));
  on('POST', '/api/projects/:id/releases', ({ id, body }) => {
    const p = findProject(id);
    return { releaseId: addRelease(p, { ...commitOf(p, p.deployed_sha), message: body.note || 'Made by hand', author: me.username }, null, Date.now()).id };
  });
  on('DELETE', '/api/projects/:id/releases/:release', ({ release }) => { releases.splice(releases.indexOf(findRelease(release)), 1); return ok(); });
  on('POST', '/api/projects/:id/rollback', ({ id, body }) => { const release = findRelease(body.releaseId); return { deploymentId: startDeployment(findProject(id), commitOf(findProject(id), release.sha), { kind: 'rollback', release }).id }; });

  on('GET', '/api/logs', ({ q }) => appLogs[q.get('project')] || []);
  const masked = (v) => ({ ...v, value: v.is_secret ? '********' : v.value });
  on('GET', '/api/projects/:id/env', ({ id }) => envOf(id).map(masked));
  on('PUT', '/api/projects/:id/env', ({ id, body }) => {
    const old = body.previous_key && body.previous_key !== body.key && envOf(id).find((v) => v.key === body.previous_key);
    if (old) old.key = body.key;
    setEnv(id, body);
    audit('env.set', { project: findProject(id), detail: `Saved ${body.key}` });
    return ok();
  });
  on('POST', '/api/projects/:id/env/bulk', ({ id, body }) => {
    const items = body.items || parseDotenv(body.content).map((v) => ({ ...v, is_secret: body.is_secret }));
    if (body.replace_all) env[id] = [];
    items.forEach((v) => setEnv(id, v));
    return { count: items.length };
  });
  on('GET', '/api/projects/:id/env/raw', ({ id }) => ({ content: envOf(id).map((v) => `${v.key}=${v.value}`).join('\n') }));
  on('POST', '/api/projects/:id/env/reveal', ({ id, body }) => ({ values: Object.fromEntries(envOf(id).filter((v) => v.is_secret && (!body.key || v.key === body.key)).map((v) => [v.key, v.value])) }));
  on('DELETE', '/api/projects/:id/env/:key', ({ id, key }) => { env[id] = envOf(id).filter((v) => v.key !== key); return ok(); });

  // ----- Databases -----
  on('GET', '/api/databases', () => databases.map(databaseView));
  on('GET', '/api/databases/:id', ({ id }) => databaseView(findDatabase(id)));
  on('POST', '/api/databases', async ({ body }) => {
    const nid = Number(body.nodeId) || 1;
    await wait(2600);
    const d = makeDatabase({
      id: newId(), name: body.name, engine: body.engine, dbName: body.dbName, dbUser: body.dbUser, dbPassword: body.dbPassword || 'demo-password', port: Number(body.port) || freePort(nid), isSuperuser: Boolean(body.isSuperuser),
      accessMode: body.accessMode || 'local', allowedIps: body.allowedIps || '', domain: body.domain || '', nodeId: nid, pid: newPid(), startedAt: Date.now(), createdAt: Date.now(), updatedAt: Date.now(),
      limits: { cpu: 0, memoryMb: 0, diskMb: 0, backups: 0, ...body.limits },
    }, [0.3, 38, 42]);
    databases.push(d);
    audit('database.create', { database: d, detail: `Created ${d.name}` });
    return databaseView(d);
  });
  on('DELETE', '/api/databases/:id', ({ id }) => { const d = findDatabase(id); databases.splice(databases.indexOf(d), 1); audit('database.delete', { target: d.name, detail: 'Deleted' }); return ok(); });
  for (const action of ['start', 'restart', 'stop']) {
    on('POST', `/api/databases/:id/${action}`, async ({ id }) => {
      const d = findDatabase(id);
      await wait(action === 'restart' ? 2200 : 700);
      const running = action !== 'stop';
      Object.assign(d, { status: running ? 'running' : 'stopped', pid: running ? newPid() : null, startedAt: running ? Date.now() : null, updatedAt: Date.now() });
      audit(`database.${action}`, { database: d, detail: { start: 'Started', restart: 'Restarted', stop: 'Stopped' }[action] });
      return databaseView(d);
    });
  }
  on('GET', '/api/databases/:id/usage', ({ id }) => { const d = findDatabase(id); return usageView(`d${d.id}`, d, d.status === 'running', cluster.find(d.nodeId), 'database', d.status); });
  on('GET', '/api/databases/:id/logs', ({ id }) => databaseLog(findDatabase(id)));
  on('PUT', '/api/databases/:id/access', ({ id, body }) => { Object.assign(findDatabase(id), { accessMode: body.accessMode, allowedIps: body.allowedIps || '', domain: body.domain || '' }); return { ok: true, restarted: true, firewallNote: null }; });
  on('POST', '/api/databases/:id/link', ({ id, body }) => {
    const [d, p] = [findDatabase(id), findProject(body.projectId)];
    d.linkedProjectId = p.id;
    setEnv(p.id, { key: 'DATABASE_URL', value: databaseView(d).internalUrl, is_secret: true });
    return { ok: true, message: `Database linked to ${kindOf(p)} '${p.name}' and credentials injected!` };
  });
  on('POST', '/api/databases/:id/unlink', ({ id }) => { findDatabase(id).linkedProjectId = null; return { ok: true, message: 'Unlinked' }; });
  on('POST', '/api/databases/:id/move', ({ id, body }) => {
    const [d, target] = [findDatabase(id), findNode(body.nodeId)];
    databaseMoves[id] = { state: 'running', step: 'Copying the data', message: '', nodeId: target.id };
    setTimeout(() => {
      Object.assign(d, { nodeId: target.id, port: freePort(target.id) || d.port });
      databaseMoves[id] = { state: 'done', step: 'Moved', message: '', nodeId: target.id };
    }, 4000);
    return { started: true };
  });
  on('GET', '/api/databases/:id/move-status', ({ id }) => ({ status: databaseMoves[id] || null }));

  // ----- Files, backups, limits and ports: the same for apps and databases -----
  for (const [base, letter, find] of [['projects', 'p', findProject], ['databases', 'd', findDatabase]]) {
    const at = `/api/${base}/:id`;
    const nodeOf = (app) => app.node_id ?? app.nodeId;
    on('GET', `${at}/files`, ({ id, q }) => ({ path: q.get('path') || '', entries: listFiles(filesOf(letter + id), q.get('path') || '') }));
    on('GET', `${at}/files/content`, ({ id, q }) => {
      const path = q.get('path');
      const f = filesOf(letter + id)[path] || fail(404, 'File not found');
      if (SIZES[path] || /\.(jar|dat|db|fwl|rdb|frm)$/.test(path)) fail(400, 'This is not a text file.');
      return { path, content: f.content };
    });
    on('PUT', `${at}/files/content`, ({ id, body }) => { filesOf(letter + id)[body.path] = { content: String(body.content ?? ''), modified: Date.now() }; return ok(); });
    on('POST', `${at}/files/mkdir`, ({ id, body }) => { filesOf(letter + id)[`${body.path}/`] = { content: '', modified: Date.now() }; return ok(); });
    on('POST', `${at}/files/upload`, ({ id, q, body }) => {
      const folder = q.get('path') ? `${q.get('path')}/` : '';
      const sent = body instanceof FormData ? body.getAll('file') : [];
      sent.forEach((f) => { filesOf(letter + id)[folder + f.name] = { content: 'Uploaded in the demo. The file itself stayed on your computer.\n', modified: Date.now() }; });
      return { ok: true, uploaded: sent.length };
    });
    on('DELETE', `${at}/files`, ({ id, q }) => { const all = filesOf(letter + id); Object.keys(all).filter(under(q.get('path'))).forEach((k) => delete all[k]); return ok(); });
    on('POST', `${at}/files/rename`, ({ id, body }) => {
      const all = filesOf(letter + id);
      for (const k of Object.keys(all).filter(under(body.old_path))) { all[body.new_path + k.slice(body.old_path.length)] = all[k]; delete all[k]; }
      return ok();
    });

    on('GET', `${at}/backups`, ({ id }) => {
      const items = [...backupsOf(letter + id)].sort((a, b) => b.ts - a.ts);
      return letter === 'd' ? { items, limit: find(id).limits.backups } : items;
    });
    on('POST', `${at}/backup`, ({ id, body }) => {
      const b = makeBackup(letter + id, { ts: Date.now(), note: body.note, status: 'running' });
      backupsOf(letter + id).push(b);
      setTimeout(() => Object.assign(b, { status: 'complete', completedAt: Date.now(), finishedAt: Date.now() }), 2500);
      return { backupId: b.id, status: 'running', storageMode: 'local' };
    });
    on('POST', `${at}/backups/restore`, async ({ id, body }) => { findBackup(letter + id, body.backupId); await wait(1200); return { status: 'complete', backupId: body.backupId }; });
    on('GET', `${at}/backups/restore-status`, () => ({ state: 'idle' }));
    on('PUT', `${at}/backups/:backup/lock`, ({ id, backup, body }) => { findBackup(letter + id, backup).locked = Boolean(body.locked); return { ok: true, locked: body.locked }; });
    on('DELETE', `${at}/backups/:backup`, ({ id, backup }) => { const list = backupsOf(letter + id); list.splice(list.indexOf(findBackup(letter + id, backup)), 1); return ok(); });
    on('GET', `${at}/backup-schedule`, ({ id }) => schedules[letter + id] || null);
    on('PUT', `${at}/backup-schedule`, ({ id, body }) => { schedules[letter + id] = { everyDays: body.everyDays, keep: body.keep, nextRunAt: body.firstRunAt, lastRunAt: null, lastError: '' }; return schedules[letter + id]; });
    on('DELETE', `${at}/backup-schedule`, ({ id }) => { delete schedules[letter + id]; return ok(); });

    on('PUT', `${at}/limits`, ({ id, body }) => {
      const app = find(id);
      const limits = { cpu: body.cpu || 0, memoryMb: body.memoryMb || 0, diskMb: body.diskMb || 0, backups: body.backups || 0 };
      if (letter === 'd') { app.limits = limits; return { limits, appliesOnRestart: limits.cpu > 0 || limits.memoryMb > 0 }; }
      return Object.assign(app, { cpu_limit: limits.cpu, memory_limit_mb: limits.memoryMb, disk_limit_mb: limits.diskMb, backup_limit: limits.backups });
    });
    on('PUT', `${at}/port`, ({ id, body }) => {
      const app = find(id);
      const port = Number(body.port) || freePort(nodeOf(app)) || fail(400, 'This server has no free port left.');
      checkPort(app, nodeOf(app), port);
      app.port = port;
      return letter === 'd' ? { ...databaseView(app), linkedAppNeedsRestart: Boolean(app.linkedProjectId) } : projectView(app);
    });
    on('PUT', `${at}/extra-ports`, ({ id, body }) => {
      const app = find(id);
      const list = portList(body.ports);
      list.forEach((p) => checkPort(app, nodeOf(app), p));
      app.extraPorts = list;
      return { ok: true, extraPorts: list, firewallNote: null };
    });
    on('PUT', `${at}/ip`, ({ id, body }) => { find(id).bind_ip = body.ip || ''; return ok(); });
  }
  const limitsOf = (p) => ({ cpu: p.cpu_limit, memoryMb: p.memory_limit_mb, diskMb: p.disk_limit_mb, backups: p.backup_limit });
  on('GET', '/api/limits', () => ({
    limits: [
      ...projects.map((p) => ({ kind: kindOf(p), id: p.id, name: p.name, nodeId: p.node_id, port: p.port, extraPorts: p.extraPorts, ...limitsOf(p) })),
      ...databases.map((d) => ({ kind: 'database', id: d.id, name: d.name, nodeId: d.nodeId, port: d.port, extraPorts: d.extraPorts, ...d.limits })),
    ],
    enforcement: { works: true, method: 'cgroup', reason: '' }, isolation: { requested: true, active: true, reason: '' },
  }));
  on('GET', '/api/limit-events', () => ({ events: [], latestId: 0 }));
  on('GET', '/api/ports/suggest', ({ q }) => ({ port: freePort(q.get('nodeId') || 1) || fail(409, 'This server has no free port left.'), source: 'pool', skippedBusy: [] }));

  // ----- Servers -----
  on('GET', '/api/cluster/nodes', () => cluster.nodes.map(nodeView));
  on('GET', '/api/cluster/nodes/:id', ({ id }) => nodeView(findNode(id)));
  on('PATCH', '/api/cluster/nodes/:id', ({ id, body }) => { const n = findNode(id); n.displayName = String(body.displayName || '').slice(0, 40); return nodeView(n); });
  on('DELETE', '/api/cluster/nodes/:id', notInDemo('Removing a server'));
  on('POST', '/api/cluster/nodes/:id/drain', ({ id, body }) => { const n = findNode(id); n.status = body.drain === false ? 'online' : 'draining'; return nodeView(n); });
  on('POST', '/api/cluster/nodes/:id/evacuate', notInDemo('Moving every app at once'));
  on('GET', '/api/cluster/panel-info', () => ({ suggestedPanelUrl: 'https://panel.acme.example', requestUrl: 'https://panel.acme.example', publicIp: '203.0.113.10', lanIp: '', port: 4600, repoSlug: 'justnixx/WebDep' }));
  on('GET', '/api/cluster/enroll-tokens', () => enrollTokens);
  on('POST', '/api/cluster/enroll-tokens', ({ body }) => {
    const token = `wdjoin_demo_${randomHex(12)}`;
    const t = { id: newId(), label: body.label, region: body.region || 'default', tags: [], createdBy: 1, expiresAt: seconds(Date.now()) + (Number(body.ttlSeconds) || 900), usedAt: null, usedNodeId: null, createdAt: seconds(Date.now()) };
    enrollTokens.unshift(t);
    const args = `--node --join https://panel.acme.example --token ${token} --name "${body.label}"`;
    return {
      ...t, token, coreUrl: 'https://panel.acme.example', targetPublicIp: body.targetPublicIp || '', joinCommand: `webdep ${args}`, serviceCommand: `sudo bash start.sh --service ${args}`,
      freshVpsCommand: `curl -fsSL https://raw.githubusercontent.com/justnixx/WebDep/main/install.sh | sudo bash -s -- ${args}`,
    };
  });
  on('DELETE', '/api/cluster/enroll-tokens/:id', ({ id }) => { enrollTokens.splice(enrollTokens.findIndex((t) => t.id === Number(id)), 1); return { ok: true, deletedId: Number(id) }; });
  on('POST', '/api/cluster/fleet-update', notInDemo('Updating'));

  on('GET', '/api/cluster/nodes/:id/ports', ({ id }) => poolView(Number(id)));
  on('POST', '/api/cluster/nodes/:id/ports', ({ id, body }) => { portList(body.ports).forEach((p) => { poolOf(id).ports.add(p); poolOf(id).closed.delete(p); }); return poolView(Number(id)); });
  on('PATCH', '/api/cluster/nodes/:id/ports', ({ id, body }) => {
    for (const p of portList(body.ports)) {
      if (body.open !== undefined) poolOf(id).closed[body.open ? 'delete' : 'add'](p);
      if (body.public !== undefined) poolOf(id).public[body.public ? 'add' : 'delete'](p);
    }
    return poolView(Number(id));
  });
  const dropPorts = (id, list) => {
    const used = portUsers(Number(id));
    const busy = list.find((p) => used.has(p));
    if (busy) fail(400, `Port ${busy} is used by ${used.get(busy).name}. Give it another port first.`);
    list.forEach((p) => poolOf(id).ports.delete(p));
    return poolView(Number(id));
  };
  on('POST', '/api/cluster/nodes/:id/ports/remove', ({ id, body }) => dropPorts(id, portList(body.ports)));
  on('DELETE', '/api/cluster/nodes/:id/ports/:port', ({ id, port }) => dropPorts(id, [Number(port)]));
  on('PUT', '/api/cluster/nodes/:id/port-range', ({ id, body }) => {
    const [min, max] = [Number(body.min), Number(body.max)];
    if (!(min >= 1024 && max <= 65535 && min <= max)) fail(400, 'Use ports between 1024 and 65535, lowest first.');
    if (max - min > 2000) fail(400, 'Choose at most 2000 ports in the demo.');
    const pool = poolOf(id);
    const keep = [...pool.ports].filter((p) => p < pool.min || p > pool.max);
    Object.assign(pool, { min, max, ports: new Set([...keep, ...range(min, max)]) });
    return poolView(Number(id));
  });
  on('POST', '/api/cluster/nodes/:id/firewall-sync', ({ id }) => poolView(Number(id)));
  const ipsView = (id) => ({ ips: poolOf(id).ips.map((x) => ({ ...x, apps: projects.filter((p) => p.bind_ip === x.ip).map((p) => ({ id: p.id, name: p.name })) })) });
  on('GET', '/api/cluster/nodes/:id/ips', ({ id }) => ipsView(id));
  on('POST', '/api/cluster/nodes/:id/ips', ({ id, body }) => { if (!body.ip) fail(400, 'Enter an IP address.'); poolOf(id).ips.push({ id: newId(), ip: String(body.ip), label: String(body.label || '') }); return ipsView(id); });
  on('DELETE', '/api/cluster/nodes/:id/ips/:ip', ({ id, ip }) => { poolOf(id).ips = poolOf(id).ips.filter((x) => x.id !== Number(ip)); return ipsView(id); });

  on('GET', '/api/projects/:id/migrations', ({ id }) => migrations.filter((m) => m.projectId === Number(id)));
  on('POST', '/api/projects/:id/move', async ({ id, body }) => {
    const [p, to] = [findProject(id), findNode(body.targetNodeId)];
    const from = cluster.find(p.node_id);
    if (from === to) fail(400, 'The app is on this server already.');
    if (p.project_type === 'game:valheim' && to.capabilities.arch !== 'x86_64') fail(400, 'This game has no version for the CPU of that server.');
    const port = freePort(to.id) || fail(409, 'That server has no free port left.');
    const m = {
      id: newId(), projectId: p.id, projectName: p.name, projectSlug: p.slug, fromNodeId: from.id, fromNodeName: from.name, toNodeId: to.id, toNodeName: to.name, stage: 'preflight', status: 'running', fromIp: from.publicIp, toIp: to.publicIp,
      targetPort: port, domains: p.domains, cutoverMode: 'auto', dnsVerified: true, dnsVerifiedAt: Date.now(), transferBytes: 0, initiatedBy: me.username, notes: '', error: null, startedAt: Date.now(), finishedAt: null,
    };
    migrations.unshift(m);
    for (const stage of ['packing', 'transferring', 'starting', 'cutting_over', 'cleaning_source']) {
      await wait(900);
      m.stage = stage;
      if (stage === 'transferring') m.transferBytes = usageOf(`p${p.id}`).disk * MB;
    }
    await wait(900);
    Object.assign(m, { stage: 'completed', status: 'completed', finishedAt: Date.now() });
    Object.assign(p, { node_id: to.id, port });
    audit('project.update', { project: p, detail: `Moved to ${to.displayName || to.name}` });
    return m;
  });

  // ----- Modules -----
  const modulesAnswer = () => ({ catalog: cluster.catalog(), nodes: cluster.nodes.map(cluster.modulesView), customModules: cluster.customModules, releases: cluster.releases, releasesCheckedAt: ago(5 * HOUR) });
  on('GET', '/api/cluster/modules', modulesAnswer);
  async function changeModules(nodeId, ids, action, version = '') {
    const n = findNode(nodeId);
    const names = ids.map((id) => cluster.catalog().find((m) => m.id === id)?.name || id).join(', ');
    const title = `${{ install: 'Install', uninstall: 'Remove', remove: 'Remove', use: 'Use', update: 'Update' }[action]} ${names} ${version}`.trim();
    const run = { id: `run-${newId()}`, nodeId: n.id, nodeName: n.name, title, moduleIds: ids, actor: me.username, startedAt: Date.now(), finishedAt: 0, status: 'running', text: `${title}\n` };
    moduleRuns.unshift(run);
    for (const line of action === 'install' || action === 'update' ? ['Downloading', 'Checking the download', 'Unpacking'] : ['Working']) {
      await wait(700);
      run.text += `${line}\n`;
    }
    const results = ids.map((id) => cluster.changeModule(n, id, action === 'update' ? 'install' : action, version || (action === 'update' ? cluster.modulesView(n).modules.find((m) => m.id === id)?.newRelease : '')));
    run.text += `${results.map((r) => r.message).join('\n')}\nDone.\n`;
    Object.assign(run, { status: 'done', finishedAt: Date.now() });
    return { ok: true, nodeId: n.id, nodeName: n.displayName || n.name, skipped: false, results, node: cluster.modulesView(n) };
  }
  for (const action of ['install', 'uninstall', 'update']) on('POST', `/api/cluster/nodes/:id/modules/${action}`, ({ id, body }) => changeModules(id, body.moduleIds || [], action));
  on('POST', '/api/cluster/nodes/:id/modules/version', ({ id, body }) => changeModules(id, [body.moduleId], body.action, body.version));
  on('POST', '/api/cluster/nodes/:id/modules/refresh', async ({ id }) => { await wait(600); return { ok: true, node: cluster.modulesView(findNode(id)) }; });
  on('GET', '/api/cluster/modules/logs', () => ({ runs: moduleRuns.map(({ text, ...run }) => run) }));
  on('GET', '/api/cluster/modules/logs/:run', ({ run, q }) => {
    const r = moduleRuns.find((x) => x.id === run) || fail(404, 'Log not found');
    return { text: r.text.slice(Number(q.get('from')) || 0), next: r.text.length, skipped: false, running: r.status === 'running', status: r.status };
  });
  on('POST', '/api/cluster/custom-modules', ({ body }) => {
    const old = cluster.customModules.find((c) => c.id === body.id);
    if (old) return Object.assign(old, body);
    const c = { ...body, id: `custom-${newId()}` };
    cluster.customModules.push(c);
    return c;
  });
  on('DELETE', '/api/cluster/custom-modules/:id', ({ id }) => { cluster.customModules.splice(cluster.customModules.findIndex((c) => c.id === id), 1); return ok(); });

  // ----- The panel itself -----
  on('GET', '/api/settings', () => settings);
  on('PUT', '/api/settings', ({ body }) => { for (const [k, v] of Object.entries(body)) settings[k] = String(v); return ok(); });
  on('POST', '/api/cache/clear', () => ({ ok: true, stats: {} }));
  on('GET', '/api/system/version', () => ({
    current_commit: '', current_branch: 'main', commit_message: '', remote_commit: null, remote_url: updateRepo, has_update: false, update_in_progress: false, ready_to_restart: false, current_version: cluster.version, current_release_tag: `v${cluster.version}`,
    remote_version: cluster.version, remote_tag: `v${cluster.version}`, release_name: `v${cluster.version}`, release_url: null, asset_name: null, asset_size_bytes: null, published_at: null, update_source: 'release', check_error: null, channel: updateChannel, current_is_beta: false, is_downgrade: false,
  }));
  on('GET', '/api/system/update/status', () => ({ status: 'idle', step: '', progress: 0, logs: [], error: null, started_at: null, finished_at: null }));
  on('PUT', '/api/system/update/channel', ({ body }) => { updateChannel = body.channel; return { ok: true, channel: updateChannel }; });
  on('POST', '/api/system/update/repo', ({ body }) => { updateRepo = body.repo || updateRepo; return { ok: true, remote_url: updateRepo }; });
  on('POST', '/api/system/update', notInDemo('Updating'));
  on('POST', '/api/system/restart', notInDemo('Restarting the panel'));
  on('GET', '/api/system/postgres', () => ({ managed: true, version: 17, targets: [], blockedTarget: null, lastResult: null, oldCopies: [] }));
  on('POST', '/api/system/postgres/upgrade', notInDemo('Moving the panel database'));
  const keepManual = () => Number(settings.db_manual_backup_keep ?? 20);
  on('GET', '/api/system/backups', () => ({ backups: panelBackups, keepDaily: Number(settings.db_backup_keep ?? 7), keepManual: keepManual() }));
  on('POST', '/api/system/backups', async () => {
    await wait(900);
    const b = panelBackup('manual', Date.now());
    panelBackups.unshift(b);
    for (const old of panelBackups.filter((x) => x.kind === 'manual').slice(keepManual())) panelBackups.splice(panelBackups.indexOf(old), 1);
    return b;
  });
  on('DELETE', '/api/system/backups/:name', ({ name }) => {
    const i = panelBackups.findIndex((b) => b.name === decodeURIComponent(name));
    if (i < 0) fail(404, 'Backup not found');
    panelBackups.splice(i, 1);
    return ok();
  });

  const PUBLIC = /^\/api\/(theme|auth\/(login|logout|register|registration|reset|2fa\/verify-login|passkeys\/login))/;
  const reply = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

  async function answer(method, url, rawBody) {
    if (!signedIn && !PUBLIC.test(url.pathname)) return reply({ error: 'Unauthorized. Please sign in.' }, 401);
    let body = rawBody || {};
    if (typeof rawBody === 'string') { try { body = JSON.parse(rawBody); } catch (_) { body = {}; } }
    for (const r of routes) {
      const m = r.method === method && r.re.exec(url.pathname);
      if (!m) continue;
      const named = Object.fromEntries(r.names.map((name, i) => [name, decodeURIComponent(m[i + 1])]));
      try {
        return reply((await r.handler({ ...named, q: url.searchParams, body })) ?? null);
      } catch (err) {
        if (err instanceof ApiError) return reply({ error: err.message }, err.status);
        throw err;
      }
    }
    // Listed here, so a newer panel that calls something the demo does not know is easy to spot.
    (window.__demoUnhandled ||= new Set()).add(`${method} ${url.pathname.replace(/\/\d+/g, '/:id')}`);
    return reply({ error: 'This is not part of the demo.' }, 404);
  }

  const demoOrigin = window.location.origin;
  window.fetch = (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input?.url || String(input), window.location.href);
    if (url.origin !== demoOrigin) return nativeFetch(input, init);
    if (url.pathname === '/healthz') return Promise.resolve(new Response('ok', { headers: { 'X-WebDep-Boot': 'demo', 'X-WebDep-Version': cluster.version } }));
    if (!url.pathname.startsWith('/api/')) return nativeFetch(input, init);
    return answer((init.method || 'GET').toUpperCase(), url, init.body);
  };

  // Live logs
  window.EventSource = class {
    constructor(url) {
      this.url = url;
      this.readyState = 1;
      this.projectId = Number(new URL(url, window.location.href).searchParams.get('project'));
      streams.add(this);
    }

    send(entries) { this.onmessage?.({ data: JSON.stringify(entries) }); }

    addEventListener() { /* the demo never takes access away */ }

    removeEventListener() { /* see above */ }

    close() { this.readyState = 2; streams.delete(this); }
  };

  // Downloads are plain links to the server, and there is none. This also catches the links the
  // panel makes and clicks itself, which are not always part of the page.
  const noDownload = () => window.toast?.('Downloads are switched off in the demo.', 'info');
  const isServerLink = (href) => { try { const u = new URL(href, window.location.href); return u.origin === demoOrigin && u.pathname.startsWith('/api/'); } catch (_) { return false; } };
  const nativeClick = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function click() { return isServerLink(this.href) ? noDownload() : nativeClick.call(this); };
  const nativeOpen = window.open.bind(window);
  window.open = (url, ...rest) => (url && isServerLink(url) ? (noDownload(), null) : nativeOpen(url, ...rest));
  document.addEventListener('click', (e) => {
    const link = e.target.closest?.('a[href]');
    if (!link) return;
    const url = new URL(link.href, window.location.href);
    if (isServerLink(link.href)) { e.preventDefault(); noDownload(); }
    else if (url.origin !== demoOrigin && (/\.example$|^127\.0\.0\.1$/.test(url.hostname) || url.pathname.startsWith('/acme-example'))) { e.preventDefault(); window.toast?.('The apps in this demo are not real, so their addresses do not open.', 'info'); }
  }, true);

  // ---------------------------------------------------------------------------
  // Sign-in page: the demo account is filled in, and the passkey button signs in right away.
  // ---------------------------------------------------------------------------
  function prepareLogin() {
    const view = document.getElementById('login-view');
    const fill = () => {
      if (!view || view.style.display !== 'flex') return;
      for (const [id, value] of [['login-username', 'admin'], ['login-password', 'demo-password']]) {
        const input = document.getElementById(id);
        if (input && !input.value) input.value = value;
      }
    };
    if (view) new MutationObserver(() => setTimeout(fill, 0)).observe(view, { attributes: true, attributeFilter: ['style'] });
    setTimeout(fill, 0);
    document.getElementById('login-passkey-btn')?.addEventListener('click', async (e) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      await window.applyAuthSuccess?.(signIn());
    }, true);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', prepareLogin);
  else prepareLogin();
})();
