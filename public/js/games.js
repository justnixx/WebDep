/**
 * Game server catalog for the New Service dialog (like Pterodactyl's "eggs").
 *
 * Every entry is data: default port and protocol, recommended memory, supported CPU architectures,
 * the settings shown as form fields, and functions that build the install and start commands from
 * those settings. `{{PORT}}` is left in the start command; the panel fills in the service's port
 * when it starts the process. The install command runs on every deploy, start and restart, which
 * keeps SteamCMD games on the current version (clients must match the server).
 *
 * Commands are POSIX shell: game servers run on Linux nodes.
 */

import { DEVICONS, icon } from './icons.js';

const STEAMCMD_URL = 'https://steamcdn-a.akamaihd.net/client/installer/steamcmd_linux.tar.gz';

/** Downloads SteamCMD into the app folder once, then installs or updates `appId` in place. */
function steamInstall(appId) {
  return `mkdir -p .steamcmd && { [ -x .steamcmd/steamcmd.sh ] || curl -fsSL ${STEAMCMD_URL} | tar -xz -C .steamcmd; } `
    + `&& .steamcmd/steamcmd.sh +force_install_dir "$PWD" +login anonymous +app_update ${appId} +quit`;
}

// Minecraft jars are fetched with python3 (installed on every WebDep server), with a User-Agent
// that identifies WebDep: PaperMC's API refuses generic ones.
const PY_HTTP = 'import json,urllib.request as u;'
  + 'H={"User-Agent":"WebDep game installer (https://github.com/justnixx/WebDep)"};'
  + 'J=lambda url:json.load(u.urlopen(u.Request(url,headers=H)));'
  + 'G=lambda url,f:open(f,"wb").write(u.urlopen(u.Request(url,headers=H)).read());';

const MC_DOWNLOAD = {
  paper: (v) => `v="${v}";p=J("https://fill.papermc.io/v3/projects/paper");`
    + 'vs=[x for l in p["versions"].values() for x in l if x.replace(".","").isdigit()];'
    + 'v=v if v!="latest" else max(vs,key=lambda s:[int(n) for n in s.split(".")]);'
    + 'bs=J(f"https://fill.papermc.io/v3/projects/paper/versions/{v}/builds");'
    + 'b=max([x for x in bs if x.get("channel")=="STABLE"] or bs,key=lambda x:x["id"]);'
    + 'G(b["downloads"]["server:default"]["url"],"server.jar")',
  purpur: (v) => `v="${v}";p=J("https://api.purpurmc.org/v2/purpur");`
    + 'v=v if v!="latest" else p["versions"][-1];'
    + 'G(f"https://api.purpurmc.org/v2/purpur/{v}/latest/download","server.jar")',
  vanilla: (v) => `v="${v}";m=J("https://piston-meta.mojang.com/mc/game/version_manifest_v2.json");`
    + 'v=v if v!="latest" else m["latest"]["release"];'
    + 'd=J(next(x["url"] for x in m["versions"] if x["id"]==v));'
    + 'G(d["downloads"]["server"]["url"],"server.jar")',
  fabric: (v) => `v="${v}";g=J("https://meta.fabricmc.net/v2/versions/game");`
    + 'v=v if v!="latest" else next(x["version"] for x in g if x["stable"]);'
    + 'l=next(x["version"] for x in J("https://meta.fabricmc.net/v2/versions/loader") if x["stable"]);'
    + 'i=next(x["version"] for x in J("https://meta.fabricmc.net/v2/versions/installer") if x["stable"]);'
    + 'G(f"https://meta.fabricmc.net/v2/versions/loader/{v}/{l}/{i}/server/jar","server.jar")',
};

// Aikar's flags: the standard G1 tuning for Minecraft servers, minus G1RSetUpdatePaddingPercent,
// which newer JDKs removed (Java 25 refuses to start on an unknown option). IgnoreUnrecognizedVMOptions
// keeps a future JDK that drops another tuning flag from refusing to start the server.
const AIKAR = '-XX:+IgnoreUnrecognizedVMOptions -XX:+UseG1GC -XX:+ParallelRefProcEnabled -XX:MaxGCPauseMillis=200 -XX:+UnlockExperimentalVMOptions '
  + '-XX:+DisableExplicitGC -XX:+AlwaysPreTouch -XX:G1NewSizePercent=30 -XX:G1MaxNewSizePercent=40 '
  + '-XX:G1HeapRegionSize=8M -XX:G1ReservePercent=20 -XX:G1HeapWastePercent=5 -XX:G1MixedGCCountTarget=4 '
  + '-XX:InitiatingHeapOccupancyPercent=15 -XX:G1MixedGCLiveThresholdPercent=90 '
  + '-XX:SurvivorRatio=32 -XX:+PerfDisableSharedMem -XX:MaxTenuringThreshold=1';

// Java always has a heap ceiling. With a size typed, it is exactly that; left empty, WebDep sets
// none of its own and Java takes a share of what the server (or the app's memory limit, if one
// was set in App Limits) gives it, instead of its default of a quarter.
function javaHeap(memoryMb) {
  const mb = Number.parseInt(memoryMb, 10);
  return mb > 0 ? `-Xms${mb}M -Xmx${mb}M` : '-XX:MaxRAMPercentage=80';
}

const MC_VARS = [
  { key: 'MC_VERSION', label: 'Minecraft version', default: 'latest', hint: 'A version like 1.21.4, or latest' },
  { key: 'MEMORY', label: 'Memory for Java (MB)', type: 'number', default: '', hint: 'Empty for no cap: Java may use up to 80% of the memory available to the server' },
  { key: 'EULA', label: 'I accept the Minecraft EULA (aka.ms/MinecraftEULA)', type: 'checkbox', required: true },
];

function minecraft(id, name, flavour, blurb, color) {
  return {
    id, name, category: 'Minecraft', glyph: 'cube', color, protocol: 'TCP', port: 25565, ramMb: 4096, arch: ['x86_64', 'aarch64'], runtime: 'Java',
    blurb,
    note: 'Needs Java on the node: Minecraft 26.x needs Java 25, 1.21 needs Java 21. The jar is downloaded once; to update it, delete server.jar in Files and restart.',
    vars: MC_VARS,
    install: (v) => `{ [ -f server.jar ] || python3 -c '${PY_HTTP}${MC_DOWNLOAD[flavour](v.MC_VERSION)}'; }`
      + (v.EULA ? ' && echo eula=true > eula.txt' : ''),
    start: (v) => `java ${javaHeap(v.MEMORY)} ${AIKAR} -jar server.jar nogui --port {{PORT}}`,
  };
}

const NAME = { key: 'SERVER_NAME', label: 'Server name', default: 'WebDep Server' };
const PLAYERS = (n) => ({ key: 'MAX_PLAYERS', label: 'Max players', type: 'number', default: String(n) });
const PASSWORD = { key: 'PASSWORD', label: 'Join password', type: 'password', default: '', hint: 'Empty for an open server' };
const ADMIN = { key: 'ADMIN_PASSWORD', label: 'Admin password', type: 'password', default: '', required: true };
const STEAM_NOTE = 'Installed and updated with SteamCMD on every start. Needs an x86_64 Linux node with 32-bit libraries (Debian/Ubuntu: apt install lib32gcc-s1).';

function steamGame(game) {
  return {
    category: 'Steam',
    arch: ['x86_64'],
    runtime: 'SteamCMD',
    ...game,
    note: game.note ? `${game.note} ${STEAM_NOTE}` : STEAM_NOTE,
    install: () => steamInstall(game.appId),
  };
}

function srcds(id, name, appId, gameDir, map, players, blurb, glyph, color) {
  return steamGame({
    id, name, appId, glyph, color, protocol: 'UDP + TCP', port: 27015, ramMb: 2048, blurb,
    vars: [{ key: 'MAP', label: 'Start map', default: map }, PLAYERS(players)],
    start: (v) => `./srcds_run -game ${gameDir} -console -port {{PORT}} +maxplayers ${v.MAX_PLAYERS} +map ${v.MAP}`,
  });
}

export const GAMES = [
  minecraft('minecraft-paper', 'Minecraft: Paper', 'paper', 'Fast, plugin-ready Minecraft server. Best for most servers.', '#2f6fd6'),
  minecraft('minecraft-purpur', 'Minecraft: Purpur', 'purpur', 'Paper fork with extra gameplay settings.', '#9b4dca'),
  minecraft('minecraft-fabric', 'Minecraft: Fabric', 'fabric', 'Lightweight mod loader for Fabric mods.', '#a07d4c'),
  minecraft('minecraft-vanilla', 'Minecraft: Vanilla', 'vanilla', 'The official server from Mojang.', '#3f9a3f'),

  steamGame({
    id: 'palworld', noConsole: 'Palworld has no console input; use its REST API or RCON.', glyph: 'paw', color: '#1fa4d6', name: 'Palworld', appId: 2394010, protocol: 'UDP', port: 8211, ramMb: 16384,
    blurb: 'Co-op creature survival. Restart it every few hours: its memory use keeps growing.',
    vars: [PLAYERS(16)],
    start: (v) => `./PalServer.sh -port={{PORT}} -players=${v.MAX_PLAYERS} -useperfthreads -NoAsyncLoadingThread -UseMultithreadForDS`,
  }),
  steamGame({
    id: 'valheim', glyph: 'axe', color: '#7a5230', name: 'Valheim', appId: 896660, protocol: 'UDP', port: 2456, ramMb: 4096,
    blurb: 'Viking survival. Uses the port and the next one (add it under App Configs > extra ports).',
    note: 'The password needs at least 5 characters and must not contain the server name.',
    vars: [NAME, { key: 'WORLD', label: 'World name', default: 'Dedicated' }, { ...PASSWORD, required: true, hint: 'At least 5 characters' }],
    start: (v) => `export SteamAppId=892970 LD_LIBRARY_PATH="./linux64:$LD_LIBRARY_PATH" && ./valheim_server.x86_64 -nographics -batchmode `
      + `-name "${v.SERVER_NAME}" -port {{PORT}} -world "${v.WORLD}" -password "${v.PASSWORD}" -public 1`,
  }),
  steamGame({
    id: 'cs2', glyph: 'crosshair', color: '#e0a030', name: 'Counter-Strike 2', appId: 730, protocol: 'UDP + TCP', port: 27015, ramMb: 4096,
    blurb: 'Competitive shooter. Public servers need a Game Server Login Token.',
    note: 'Create a token at steamcommunity.com/dev/managegameservers (app ID 730).',
    vars: [{ key: 'MAP', label: 'Start map', default: 'de_dust2' }, PLAYERS(10), { key: 'GSLT', label: 'Game Server Login Token', type: 'password', default: '' }],
    start: (v) => `./game/cs2.sh -dedicated -console -usercon -port {{PORT}} +map ${v.MAP} -maxplayers ${v.MAX_PLAYERS}`
      + (v.GSLT ? ` +sv_setsteamaccount ${v.GSLT}` : ''),
  }),
  steamGame({
    id: 'rust', noConsole: 'Rust reads commands over RCON (rcon.web), not its console.', glyph: 'nut', color: '#c8452c', name: 'Rust', appId: 258550, protocol: 'UDP', port: 28015, ramMb: 12288,
    blurb: 'Hardcore multiplayer survival. Large maps need a lot of memory.',
    vars: [NAME, PLAYERS(50), { key: 'WORLD_SIZE', label: 'World size', type: 'number', default: '3500' },
      { key: 'SEED', label: 'Map seed', type: 'number', default: '12345' }, { key: 'RCON_PASSWORD', label: 'RCON password', type: 'password', default: '', required: true }],
    start: (v) => `export LD_LIBRARY_PATH="$PWD/RustDedicated_Data/Plugins/x86_64:$LD_LIBRARY_PATH" && ./RustDedicated -batchmode -nographics `
      + `+server.port {{PORT}} +server.hostname "${v.SERVER_NAME}" +server.maxplayers ${v.MAX_PLAYERS} +server.worldsize ${v.WORLD_SIZE} `
      + `+server.seed ${v.SEED} +server.identity webdep +rcon.web 1 +rcon.password "${v.RCON_PASSWORD}"`,
  }),
  steamGame({
    id: 'ark-se', noConsole: 'ARK reads commands over RCON, not its console.', glyph: 'leaf', color: '#3f8a3a', name: 'ARK: Survival Evolved', appId: 376030, protocol: 'UDP', port: 7777, ramMb: 8192,
    blurb: 'Dinosaur survival. Also uses query port 27015.',
    vars: [{ key: 'MAP', label: 'Map', default: 'TheIsland' }, NAME, PLAYERS(20), PASSWORD, ADMIN],
    start: (v) => `./ShooterGame/Binaries/Linux/ShooterGameServer "${v.MAP}?listen?SessionName=${v.SERVER_NAME}?Port={{PORT}}`
      + `?MaxPlayers=${v.MAX_PLAYERS}?ServerPassword=${v.PASSWORD}?ServerAdminPassword=${v.ADMIN_PASSWORD}" -server -log`,
  }),
  steamGame({
    id: 'project-zomboid', glyph: 'skull', color: '#7a2e2e', name: 'Project Zomboid', appId: 380870, protocol: 'UDP', port: 16261, ramMb: 4096,
    blurb: 'Zombie survival sandbox. Settings live in Zomboid/Server after the first start.',
    vars: [ADMIN],
    start: (v) => `./start-server.sh -servername webdep -port {{PORT}} -adminpassword "${v.ADMIN_PASSWORD}"`,
  }),
  steamGame({
    id: '7dtd', glyph: 'seven', color: '#a3361f', name: '7 Days to Die', appId: 294420, protocol: 'UDP + TCP', port: 26900, ramMb: 8192,
    blurb: 'Survival horde crafting. Edit serverconfig.xml in Files for everything else.',
    vars: [NAME, PLAYERS(8)],
    start: (v) => `export LD_LIBRARY_PATH=. && ./7DaysToDieServer.x86_64 -configfile=serverconfig.xml -quit -batchmode -nographics -dedicated `
      + `-ServerPort={{PORT}} -ServerName="${v.SERVER_NAME}" -ServerMaxPlayerCount=${v.MAX_PLAYERS}`,
  }),
  steamGame({
    id: 'satisfactory', noConsole: 'Satisfactory is managed from the game client, not a console.', glyph: 'factory', color: '#e8902a', name: 'Satisfactory', appId: 1690800, protocol: 'UDP + TCP', port: 7777, ramMb: 12288,
    blurb: 'Factory building. Claim the server and set its password from the game client.',
    vars: [],
    start: () => './FactoryServer.sh -Port={{PORT}} -log -unattended',
  }),
  steamGame({
    id: 'squad', noConsole: 'Squad reads commands over RCON, not its console.', glyph: 'crosshair', color: '#5f7334', name: 'Squad', appId: 403240, protocol: 'UDP', port: 7787, ramMb: 8192,
    blurb: 'Large-scale tactical shooter. Also uses a query port.',
    vars: [{ key: 'QUERY_PORT', label: 'Query port', type: 'number', default: '27165' }, PLAYERS(80)],
    start: (v) => `./SquadGameServer.sh Port={{PORT}} QueryPort=${v.QUERY_PORT} FIXEDMAXPLAYERS=${v.MAX_PLAYERS} RANDOM=NONE`,
  }),
  srcds('gmod', "Garry's Mod", 4020, 'garrysmod', 'gm_construct', 16, 'Physics sandbox with endless game modes.', 'wrench', '#1f6feb'),
  srcds('tf2', 'Team Fortress 2', 232250, 'tf', 'ctf_2fort', 24, 'Class-based team shooter.', 'flag', '#b8383b'),
  srcds('l4d2', 'Left 4 Dead 2', 222860, 'left4dead2', 'c1m1_hotel', 8, 'Co-op zombie shooter.', 'medcross', '#9c1f1f'),
  srcds('css', 'Counter-Strike: Source', 232330, 'cstrike', 'de_dust2', 16, 'The classic Source-engine Counter-Strike.', 'crosshair', '#c9772a'),

  {
    id: 'factorio', glyph: 'gear', color: '#d98a24', name: 'Factorio', category: 'Other', protocol: 'UDP', port: 34197, ramMb: 2048, arch: ['x86_64'], runtime: 'None',
    blurb: 'Factory automation. Creates a world on the first start.',
    note: 'The headless server is downloaded once from factorio.com.',
    vars: [],
    install: () => '[ -x bin/x64/factorio ] || { curl -fsSL -o factorio.tar.xz https://factorio.com/get-download/stable/headless/linux64 '
      + '&& tar -xJf factorio.tar.xz --strip-components=1 && rm factorio.tar.xz; }; [ -f saves/world.zip ] || ./bin/x64/factorio --create saves/world.zip',
    start: () => './bin/x64/factorio --start-server saves/world.zip --port {{PORT}}',
  },

  {
    id: 'steamcmd-custom', glyph: 'gamepad', color: '#33415c', name: 'Other SteamCMD game', category: 'Other', protocol: 'UDP', port: 27015, ramMb: 4096, arch: ['x86_64'], runtime: 'SteamCMD',
    blurb: 'Any dedicated server on Steam that allows anonymous download. Find the app ID on SteamDB.',
    note: STEAM_NOTE,
    vars: [{ key: 'APP_ID', label: 'Steam app ID', type: 'number', default: '', required: true },
      { key: 'START', label: 'Start command', default: '', required: true, hint: 'Use {{PORT}} where the port goes', raw: true }],
    install: (v) => steamInstall(v.APP_ID || '0'),
    start: (v) => v.START,
  },
];

/** Values safe to place inside the shell commands above (no quotes, no expansions). */
export function cleanValue(v, type) {
  if (type === 'checkbox') return Boolean(v);
  const s = String(v ?? '').trim();
  if (type === 'number') return s.replace(/[^0-9]/g, '');
  return s.replace(/["'`$\\;&|<>\n\r]/g, '');
}

/** Install and start commands for a game and its form values. Memory limits are only ever set by hand. */
export function buildGame(game, raw) {
  const values = {};
  for (const v of game.vars) {
    const value = raw[v.key] ?? (v.type === 'checkbox' ? false : v.default ?? '');
    values[v.key] = v.raw ? String(value).trim() : cleanValue(value, v.type);
  }
  return {
    install: game.install(values),
    start: game.start(values),
  };
}

/** Whether `game` runs on a node reporting `arch` (unknown architectures are not blocked). */
export function supportsArch(game, arch) {
  if (!arch) return true;
  const a = String(arch).toLowerCase();
  const norm = a === 'amd64' ? 'x86_64' : a === 'arm64' ? 'aarch64' : a;
  return game.arch.includes(norm);
}

// Original icons (not the games' trademarked logos): a coloured tile with a simple symbol, drawn
// on a 24px grid like the panel's other icons.
const GLYPHS = {
  cube: '<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M12 12l8-4.5M12 12v9M12 12L4 7.5"/>',
  paw: '<circle cx="7.4" cy="9.2" r="1.5"/><circle cx="10.6" cy="6.4" r="1.5"/><circle cx="14.4" cy="6.6" r="1.5"/><circle cx="17.3" cy="9.8" r="1.5"/>'
    + '<path d="M8.6 16.6c0-2.6 1.8-4.6 3.9-4.6s3.9 2 3.9 4.6c0 1.6-1.3 2.4-2.6 2L12.5 18l-1.3.6c-1.3.4-2.6-.4-2.6-2z"/>',
  axe: '<path d="M5 20L14.5 10.5"/><path d="M12.5 6.5c2.2-2.2 5.7-2.6 7.5-1-1.6 1.8-1.2 5.3-3.4 7.5z"/>',
  crosshair: '<circle cx="12" cy="12" r="6.5"/><path d="M12 3v4.5M12 16.5V21M3 12h4.5M16.5 12H21"/>',
  nut: '<path d="M12 3.5l7.4 4.25v8.5L12 20.5l-7.4-4.25v-8.5z"/><circle cx="12" cy="12" r="3"/>',
  leaf: '<path d="M5 19c0-8 5-13 14-14 0 9-5 14-13 14z"/><path d="M5 19l8-8"/>',
  skull: '<path d="M12 4c-4 0-7 2.8-7 6.5 0 2.3 1.1 3.8 2.5 4.7V18h9v-2.8c1.4-.9 2.5-2.4 2.5-4.7C19 6.8 16 4 12 4z"/>'
    + '<circle cx="9.3" cy="11" r="1.3"/><circle cx="14.7" cy="11" r="1.3"/><path d="M10.5 18v2M13.5 18v2"/>',
  seven: '<path d="M6.5 5.5h11L11 19"/><path d="M9 12.5h6"/>',
  factory: '<path d="M3.5 20V10.5l5 3v-3l5 3V6h4v14z"/><path d="M3 20h18"/>',
  gear: '<circle cx="12" cy="12" r="3.2"/><path d="M12 3.5v3M12 17.5v3M3.5 12h3M17.5 12h3M6 6l2.1 2.1M15.9 15.9 18 18M6 18l2.1-2.1M15.9 8.1 18 6"/>',
  wrench: '<path d="M14.5 5.5a4 4 0 0 0-5 5L4 16l4 4 5.5-5.5a4 4 0 0 0 5-5l-2.5 2.5-2.5-.5-.5-2.5z"/>',
  flag: '<path d="M6 21V4"/><path d="M6 4h11l-2.5 4L17 12H6"/>',
  medcross: '<path d="M10 4.5h4v5.5h5.5v4H14v5.5h-4V14H4.5v-4H10z"/>',
  gamepad: '<path d="M6 12h4M8 10v4"/><circle cx="15" cy="13" r=".6"/><circle cx="17.5" cy="10.8" r=".6"/><rect width="18" height="11" x="3" y="6.5" rx="3"/>',
};

/** Icon name for a game, usable with icon() from icons.js anywhere in the panel. */
export function gameIconName(game) {
  return game ? `game-${game.id}` : 'gamepad';
}

// Registered with the panel's coloured icons (the same table as the language logos), 128px viewBox.
for (const g of GAMES) {
  DEVICONS[gameIconName(g)] = `<rect width="128" height="128" rx="30" fill="${g.color}"/>`
    + `<g transform="translate(16 16) scale(4)" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${GLYPHS[g.glyph]}</g>`;
}

/** Game type stored on a game server (`project_type`): `game:<catalog id>`. Plain `game` is from v3.6.5-3.6.8. */
export function gameTypeFor(game) {
  return `game:${game.id}`;
}

/** The catalog entry of a game server, from its stored type; null for older `game` servers or unknown ids. */
export function gameForType(projectType) {
  const id = String(projectType || '').split(':')[1];
  return GAMES.find((g) => g.id === id) || null;
}

// Official images, loaded from where they are published (not copied into WebDep). The panel's CSP
// allows exactly these hosts for images (src/api/common.rs); any image that fails gives way to the
// game's own icon tile.
// * Square marks: Dashboard Icons (dashboardicons.com, homarr-labs/dashboard-icons on jsDelivr),
//   or the project's own logo where Dashboard Icons has none (Paper, Purpur). Rust (the game),
//   ARK and Squad have no square logo there, so they keep their tiles.
const DASHBOARD_ICONS = 'https://cdn.jsdelivr.net/gh/homarr-labs/dashboard-icons';
const MARKS = {
  'minecraft-vanilla': `${DASHBOARD_ICONS}/svg/minecraft.svg`,
  'minecraft-fabric': `${DASHBOARD_ICONS}/png/fabricmc.png`,
  'minecraft-paper': 'https://assets.papermc.io/brand/papermc_logo.256.png',
  'minecraft-purpur': 'https://purpurmc.org/docs/images/purpur-small.png',
  palworld: `${DASHBOARD_ICONS}/png/palworld.png`,
  valheim: `${DASHBOARD_ICONS}/png/valheim.png`,
  cs2: `${DASHBOARD_ICONS}/png/counter-strike-2.png`,
  'project-zomboid': `${DASHBOARD_ICONS}/svg/project-zomboid.svg`,
  '7dtd': `${DASHBOARD_ICONS}/png/7-days-to-die.png`,
  satisfactory: `${DASHBOARD_ICONS}/png/satisfactory.png`,
  gmod: `${DASHBOARD_ICONS}/svg/garrys-mod.svg`,
  tf2: `${DASHBOARD_ICONS}/png/team-fortress-2.png`,
  l4d2: `${DASHBOARD_ICONS}/png/left-4-dead-2.png`,
  css: `${DASHBOARD_ICONS}/png/counter-strike-global-offensive.png`,
  factorio: `${DASHBOARD_ICONS}/png/factorio.png`,
  'steamcmd-custom': `${DASHBOARD_ICONS}/svg/steam.svg`,
};
for (const g of GAMES) g.mark = MARKS[g.id] || null;

/** Square mark for a game: its logo when it has one, else its icon tile. */
export function gameMarkHtml(game, size) {
  const tile = icon(gameIconName(game), { size });
  if (!game?.mark) return tile;
  // A logo that fails to load gives way to the icon tile next to it.
  return `<img class="game-mark-img" src="${game.mark}" width="${size}" height="${size}" alt="" loading="lazy" referrerpolicy="no-referrer"`
    + ` onerror="this.nextElementSibling.hidden=false;this.remove()"><span hidden>${tile}</span>`;
}

export const GAME_CATEGORIES = ['All', ...new Set(GAMES.map((g) => g.category))];
