/**
 * WebDep live demo: the two servers of the demo fleet, and the modules on them.
 * Loaded before demo_mock.js, which reads window.__WEBDEP_DEMO_CLUSTER__ to answer /api/cluster/*.
 * Shapes match the real API (src/cluster/models.rs, src/cluster/modules.rs on `develop`).
 */
(() => {
  if (window.__WEBDEP_DEMO_CLUSTER__) return;

  const GB = 1073741824;
  const DAY = 86400000;
  const VERSION = '4.0.5';

  // [id, name, category, required, description, languages]
  const CATALOG = [
    ['unrar', 'UnRAR Extractor', 'archive', true, 'Required on every VPS to extract .rar transfer and backup archives (unrar / unar).', ['Archives', 'App Shift', 'Backups']],
    ['git', 'Git CLI', 'system', true, 'Required to clone, fetch, and deploy GitHub repositories on the VPS.', ['Git Deployments']],
    ['node', 'Node.js & npm', 'language', true, 'JavaScript & TypeScript runtime plus npm for web apps, APIs, and bots.', ['Node.js', 'Next.js', 'React/Vite', 'NestJS']],
    ['python', 'Python 3 + pip & venv', 'language', true, 'Python 3 runtime, pip package manager, and venv virtual environment support.', ['Python', 'FastAPI', 'Django', 'Flask']],
    ['java', 'Java JDK / JRE', 'language', false, 'OpenJDK runtime and compiler for Java backends, Lavalink, and JVM services.', ['Java', 'Spring Boot', 'Lavalink', 'Kotlin']],
    ['go', 'Go Toolchain', 'language', false, 'Go compiler and module toolchain for Go web servers and worker binaries.', ['Go', 'Gin', 'Fiber']],
    ['rust', 'Rust (rustc & cargo)', 'language', false, 'Rust compiler and Cargo package manager for building native Rust services.', ['Rust', 'Axum', 'Actix']],
    ['php', 'PHP & Composer', 'language', false, 'PHP CLI/FPM runtime for PHP sites, Laravel apps, and Composer workflows.', ['PHP', 'Laravel']],
    ['ruby', 'Ruby Runtime', 'language', false, 'Ruby interpreter and Bundler tooling for Ruby, Sinatra, and Rails apps.', ['Ruby', 'Rails']],
    ['postgres', 'PostgreSQL database engine', 'database', false, 'PostgreSQL server tools (initdb, pg_ctl, psql, pg_dump). Needed to run managed databases on this VPS and to move databases onto it.', ['PostgreSQL', 'Managed databases']],
    ['mariadb', 'MariaDB / MySQL database engine', 'database', false, 'MariaDB server and client tools (mariadbd, mariadb-install-db, mariadb, mariadb-dump). Needed to run managed MariaDB / MySQL databases on this VPS.', ['MariaDB', 'MySQL', 'Managed databases']],
    ['redis', 'Redis / Valkey database engine', 'database', false, 'Redis (6 or newer) or Valkey server. Needed to run managed Redis databases on this VPS.', ['Redis', 'Valkey', 'Managed databases']],
    ['dotnet', '.NET SDK / Runtime', 'language', false, '.NET CLI for running C#, F#, and ASP.NET Core applications.', ['C#', '.NET', 'ASP.NET']],
  ].map(([id, name, category, required, description, languages]) => ({ id, name, category, required, description, languages }));

  // Newest first: [line, version, long-term support, released].
  const RELEASES = {
    node: [['26', '26.3.0', false, '2026-12-09'], ['24', '24.12.0', true, '2026-12-02'], ['22', '22.23.4', true, '2026-11-18']],
    python: [['3.14', '3.14.2', false, '2026-12-05'], ['3.13', '3.13.11', false, '2026-12-05'], ['3.12', '3.12.12', false, '2026-10-09']],
    java: [['25', '25.0.1', true, '2026-10-21'], ['21', '21.0.9', true, '2026-10-21'], ['17', '17.0.17', true, '2026-10-21']],
    go: [['1.25', '1.25.5', false, '2026-12-02'], ['1.24', '1.24.11', false, '2026-12-02']],
    rust: [['1.99', '1.99.1', false, '2026-11-26']],
    php: [['8.4', '8.4.16', false, '2026-12-18'], ['8.3', '8.3.29', false, '2026-12-18']],
    ruby: [['3.4', '3.4.8', false, '2026-12-17']],
    postgres: [['18', '18.1', false, '2026-11-13'], ['17', '17.7', false, '2026-11-13'], ['16', '16.11', false, '2026-11-13']],
    mariadb: [['11.8', '11.8.5', true, '2026-11-20']],
    redis: [['8.4', '8.4.0', false, '2026-11-18']],
    dotnet: [['10.0', '10.0.101', true, '2026-12-09'], ['8.0', '8.0.416', true, '2026-11-11']],
  };
  const releases = Object.fromEntries(Object.entries(RELEASES).map(([id, rows]) => [id, rows.map(([line, version, lts, released]) => ({ line, version, lts, released }))]));
  const FALLBACK = { unrar: '7.00', git: '2.43.0' };
  const newest = (id) => releases[id]?.find((r) => r.lts)?.version || releases[id]?.[0]?.version || FALLBACK[id] || '1.0.0';

  const copiesOf = (versions) => Object.fromEntries(Object.entries(versions).map(([id, list]) => [
    id, [].concat(list).map((version, i) => ({ version, source: FALLBACK[id] ? 'system' : 'panel', active: i === 0 })),
  ]));

  const nodes = [
    {
      id: 1, name: 'vps-mumbai-01', displayName: 'Mumbai', region: 'mumbai-IND', tags: [], isLocal: true, status: 'online',
      meshIp: '10.200.0.1', publicIp: '203.0.113.10', nodeVersion: VERSION, createdAt: Date.now() - 210 * DAY,
      capabilities: { os: 'linux', arch: 'x86_64', cpuCores: 8, hasWireguard: true, hasCaddy: true, hasPostgres: true, packageManager: 'apt-get' },
      metrics: { cpuPct: 17, memUsed: 7.4 * GB, memTotal: 16 * GB, diskUsed: 68 * GB, diskTotal: 240 * GB, uptimeS: 41 * 86400 + 4 * 3600 },
      modules: copiesOf({ unrar: '7.00', git: '2.43.0', node: ['24.12.0', '22.23.4'], python: '3.12.12', java: '21.0.9', postgres: '17.7', redis: '8.4.0' }),
      net: { scale: 1, phase: 0, rx: 412 * GB, tx: 689 * GB, history: [] },
    },
    {
      id: 2, name: 'vps-frankfurt-02', displayName: 'Frankfurt', region: 'eu-central', tags: [], isLocal: false, status: 'online',
      meshIp: '10.200.0.2', publicIp: '198.51.100.24', nodeVersion: VERSION, createdAt: Date.now() - 96 * DAY,
      capabilities: { os: 'linux', arch: 'aarch64', cpuCores: 4, hasWireguard: true, hasCaddy: true, hasPostgres: true, packageManager: 'apt-get' },
      metrics: { cpuPct: 23, memUsed: 4.9 * GB, memTotal: 8 * GB, diskUsed: 31 * GB, diskTotal: 80 * GB, uptimeS: 18 * 86400 + 11 * 3600 },
      modules: copiesOf({ unrar: '7.00', git: '2.43.0', node: '24.12.0', python: '3.12.12', java: '21.0.9', go: '1.25.3', mariadb: '11.8.5' }),
      net: { scale: 0.55, phase: 1.7, rx: 148 * GB, tx: 231 * GB, history: [] },
    },
  ];

  const between = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  /** One more second of traffic on a server, and its CPU moves a little. */
  function sample(n, ts = Date.now()) {
    const st = n.net;
    const live = n.status !== 'offline';
    st.phase += 0.45;
    const burst = Math.random() > 0.9 ? 1.6 + Math.random() : 1;
    const inboundBps = live ? Math.round(Math.max(4000, (62000 + Math.sin(st.phase) * 26000 + Math.random() * 18000) * st.scale * burst)) : 0;
    const outboundBps = live ? Math.round(Math.max(7000, (148000 + Math.cos(st.phase * 0.8) * 60000 + Math.random() * 36000) * st.scale * burst)) : 0;
    st.rx += inboundBps;
    st.tx += outboundBps;
    st.history.push({ ts, inboundBps, outboundBps });
    if (st.history.length > 75) st.history.shift();
    n.metrics.cpuPct = between(n.metrics.cpuPct + (Math.random() - 0.5) * 3, 6, 44);
  }

  const networkOf = (n) => {
    const last = n.net.history.at(-1);
    return {
      inboundBps: last.inboundBps, outboundBps: last.outboundBps, interfaceCount: n.isLocal ? 2 : 1,
      totalRxBytes: Math.round(n.net.rx), totalTxBytes: Math.round(n.net.tx), history: [...n.net.history],
    };
  };

  // A little history, so the charts are drawn right away; then one sample a second.
  for (const n of nodes) for (let i = 48; i >= 0; i--) sample(n, Date.now() - i * 1000);
  setInterval(() => { if (!document.hidden) nodes.forEach((n) => sample(n)); }, 1000);

  const shownVersion = (id, v) => ({
    unrar: `UNRAR ${v} freeware`, git: `git version ${v}`, node: `v${v}`, python: `Python ${v}`, java: `openjdk ${v}`, go: `go version go${v} linux`,
    rust: `rustc ${v}`, php: `PHP ${v}`, ruby: `ruby ${v}`, postgres: `postgres (PostgreSQL) ${v}`, mariadb: `mariadbd Ver ${v}-MariaDB`, redis: `Redis server v=${v}`,
  }[id] || v);

  const customModules = [];
  const catalog = () => [...CATALOG, ...customModules.map((c) => ({ id: c.id, name: c.name, category: 'custom', required: false, description: c.description, languages: [] }))];

  function modulesView(n) {
    const list = catalog();
    const modules = list.map((m) => {
      const copies = n.modules[m.id] || [];
      const active = copies.find((c) => c.active);
      const line = active && releases[m.id]?.find((r) => active.version.startsWith(`${r.line}.`));
      return {
        id: m.id, installed: Boolean(active), version: active ? shownVersion(m.id, active.version) : '', binaryPath: active ? `/usr/bin/${m.id}` : '', details: '',
        copies, newRelease: line && line.version !== active.version ? line.version : '',
        latestRelease: releases[m.id] ? newest(m.id) : '', versionChoices: Boolean(releases[m.id]),
      };
    });
    const missing = list.filter((m) => m.required && !n.modules[m.id]?.length).map((m) => m.id);
    return {
      nodeId: n.id, name: n.name, displayName: n.displayName, region: n.region, isLocal: n.isLocal, status: n.status, updatesCheckedAt: Date.now() - 5 * 3600000, os: n.capabilities.os, arch: n.capabilities.arch,
      packageManager: n.capabilities.packageManager, installedCount: modules.filter((m) => m.installed).length, totalCount: list.length,
      requiredMissing: missing, requiredMissingCount: missing.length, allRequiredReady: !missing.length, modules,
    };
  }

  /** Installs, selects or removes one version. Returns what the panel would answer. */
  function changeModule(n, moduleId, action, wanted = '') {
    const copies = n.modules[moduleId] ||= [];
    const version = wanted || newest(moduleId);
    const use = (v) => copies.forEach((c) => { c.active = c.version === v; });
    let message;
    if (action === 'uninstall' || action === 'remove') {
      const left = action === 'uninstall' ? [] : copies.filter((c) => c.version !== wanted);
      if (left.length && !left.some((c) => c.active)) left[0].active = true;
      n.modules[moduleId] = left;
      message = 'Removed';
    } else if (action === 'use') {
      use(version);
      message = `Now using ${version}`;
    } else {
      if (!copies.some((c) => c.version === version)) copies.push({ version, source: releases[moduleId] ? 'panel' : 'system', active: false });
      use(version);
      message = `Installed ${version}`;
    }
    return { moduleId, success: true, alreadyInstalled: false, message, output: '' };
  }

  window.__WEBDEP_DEMO_CLUSTER__ = {
    version: VERSION, nodes, catalog, releases, customModules, modulesView, changeModule, networkOf, newest,
    find: (id) => nodes.find((n) => n.id === Number(id)) || null,
    local: () => nodes.find((n) => n.isLocal),
  };
})();
