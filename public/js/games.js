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

const MC_VARS = [
  { key: 'MC_VERSION', label: 'Minecraft version', default: 'latest', hint: 'A version like 1.21.4, or latest' },
  { key: 'MEMORY', label: 'Memory for Java (MB)', type: 'number', default: '4096' },
  { key: 'EULA', label: 'I accept the Minecraft EULA (aka.ms/MinecraftEULA)', type: 'checkbox', required: true },
];

function minecraft(id, name, flavour, blurb) {
  return {
    id, name, category: 'Minecraft', protocol: 'TCP', port: 25565, ramMb: 4096, arch: ['x86_64', 'aarch64'], runtime: 'Java',
    blurb,
    note: 'Needs Java on the node: Minecraft 26.x needs Java 25, 1.21 needs Java 21. The jar is downloaded once; to update it, delete server.jar in Files and restart.',
    vars: MC_VARS,
    install: (v) => `{ [ -f server.jar ] || python3 -c '${PY_HTTP}${MC_DOWNLOAD[flavour](v.MC_VERSION)}'; }`
      + (v.EULA ? ' && echo eula=true > eula.txt' : ''),
    start: (v) => `java -Xms${v.MEMORY}M -Xmx${v.MEMORY}M ${AIKAR} -jar server.jar nogui --port {{PORT}}`,
    memoryLimitMb: (v) => Number(v.MEMORY) + 1024,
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

function srcds(id, name, appId, gameDir, map, players, blurb) {
  return steamGame({
    id, name, appId, protocol: 'UDP + TCP', port: 27015, ramMb: 2048, blurb,
    vars: [{ key: 'MAP', label: 'Start map', default: map }, PLAYERS(players)],
    start: (v) => `./srcds_run -game ${gameDir} -console -port {{PORT}} +maxplayers ${v.MAX_PLAYERS} +map ${v.MAP}`,
  });
}

export const GAMES = [
  minecraft('minecraft-paper', 'Minecraft: Paper', 'paper', 'Fast, plugin-ready Minecraft server. Best for most servers.'),
  minecraft('minecraft-purpur', 'Minecraft: Purpur', 'purpur', 'Paper fork with extra gameplay settings.'),
  minecraft('minecraft-fabric', 'Minecraft: Fabric', 'fabric', 'Lightweight mod loader for Fabric mods.'),
  minecraft('minecraft-vanilla', 'Minecraft: Vanilla', 'vanilla', 'The official server from Mojang.'),

  steamGame({
    id: 'palworld', name: 'Palworld', appId: 2394010, protocol: 'UDP', port: 8211, ramMb: 16384,
    blurb: 'Co-op creature survival. Restart it every few hours: its memory use keeps growing.',
    vars: [PLAYERS(16)],
    start: (v) => `./PalServer.sh -port={{PORT}} -players=${v.MAX_PLAYERS} -useperfthreads -NoAsyncLoadingThread -UseMultithreadForDS`,
  }),
  steamGame({
    id: 'valheim', name: 'Valheim', appId: 896660, protocol: 'UDP', port: 2456, ramMb: 4096,
    blurb: 'Viking survival. Uses the port and the next one (add it under App Configs > extra ports).',
    note: 'The password needs at least 5 characters and must not contain the server name.',
    vars: [NAME, { key: 'WORLD', label: 'World name', default: 'Dedicated' }, { ...PASSWORD, required: true, hint: 'At least 5 characters' }],
    start: (v) => `export SteamAppId=892970 LD_LIBRARY_PATH="./linux64:$LD_LIBRARY_PATH" && ./valheim_server.x86_64 -nographics -batchmode `
      + `-name "${v.SERVER_NAME}" -port {{PORT}} -world "${v.WORLD}" -password "${v.PASSWORD}" -public 1`,
  }),
  steamGame({
    id: 'cs2', name: 'Counter-Strike 2', appId: 730, protocol: 'UDP + TCP', port: 27015, ramMb: 4096,
    blurb: 'Competitive shooter. Public servers need a Game Server Login Token.',
    note: 'Create a token at steamcommunity.com/dev/managegameservers (app ID 730).',
    vars: [{ key: 'MAP', label: 'Start map', default: 'de_dust2' }, PLAYERS(10), { key: 'GSLT', label: 'Game Server Login Token', type: 'password', default: '' }],
    start: (v) => `./game/cs2.sh -dedicated -console -usercon -port {{PORT}} +map ${v.MAP} -maxplayers ${v.MAX_PLAYERS}`
      + (v.GSLT ? ` +sv_setsteamaccount ${v.GSLT}` : ''),
  }),
  steamGame({
    id: 'rust', name: 'Rust', appId: 258550, protocol: 'UDP', port: 28015, ramMb: 12288,
    blurb: 'Hardcore multiplayer survival. Large maps need a lot of memory.',
    vars: [NAME, PLAYERS(50), { key: 'WORLD_SIZE', label: 'World size', type: 'number', default: '3500' },
      { key: 'SEED', label: 'Map seed', type: 'number', default: '12345' }, { key: 'RCON_PASSWORD', label: 'RCON password', type: 'password', default: '', required: true }],
    start: (v) => `export LD_LIBRARY_PATH="$PWD/RustDedicated_Data/Plugins/x86_64:$LD_LIBRARY_PATH" && ./RustDedicated -batchmode -nographics `
      + `+server.port {{PORT}} +server.hostname "${v.SERVER_NAME}" +server.maxplayers ${v.MAX_PLAYERS} +server.worldsize ${v.WORLD_SIZE} `
      + `+server.seed ${v.SEED} +server.identity webdep +rcon.web 1 +rcon.password "${v.RCON_PASSWORD}"`,
  }),
  steamGame({
    id: 'ark-se', name: 'ARK: Survival Evolved', appId: 376030, protocol: 'UDP', port: 7777, ramMb: 8192,
    blurb: 'Dinosaur survival. Also uses query port 27015.',
    vars: [{ key: 'MAP', label: 'Map', default: 'TheIsland' }, NAME, PLAYERS(20), PASSWORD, ADMIN],
    start: (v) => `./ShooterGame/Binaries/Linux/ShooterGameServer "${v.MAP}?listen?SessionName=${v.SERVER_NAME}?Port={{PORT}}`
      + `?MaxPlayers=${v.MAX_PLAYERS}?ServerPassword=${v.PASSWORD}?ServerAdminPassword=${v.ADMIN_PASSWORD}" -server -log`,
  }),
  steamGame({
    id: 'project-zomboid', name: 'Project Zomboid', appId: 380870, protocol: 'UDP', port: 16261, ramMb: 4096,
    blurb: 'Zombie survival sandbox. Settings live in Zomboid/Server after the first start.',
    vars: [ADMIN],
    start: (v) => `./start-server.sh -servername webdep -port {{PORT}} -adminpassword "${v.ADMIN_PASSWORD}"`,
  }),
  steamGame({
    id: '7dtd', name: '7 Days to Die', appId: 294420, protocol: 'UDP + TCP', port: 26900, ramMb: 8192,
    blurb: 'Survival horde crafting. Edit serverconfig.xml in Files for everything else.',
    vars: [NAME, PLAYERS(8)],
    start: (v) => `export LD_LIBRARY_PATH=. && ./7DaysToDieServer.x86_64 -configfile=serverconfig.xml -quit -batchmode -nographics -dedicated `
      + `-ServerPort={{PORT}} -ServerName="${v.SERVER_NAME}" -ServerMaxPlayerCount=${v.MAX_PLAYERS}`,
  }),
  steamGame({
    id: 'satisfactory', name: 'Satisfactory', appId: 1690800, protocol: 'UDP + TCP', port: 7777, ramMb: 12288,
    blurb: 'Factory building. Claim the server and set its password from the game client.',
    vars: [],
    start: () => './FactoryServer.sh -Port={{PORT}} -log -unattended',
  }),
  steamGame({
    id: 'squad', name: 'Squad', appId: 403240, protocol: 'UDP', port: 7787, ramMb: 8192,
    blurb: 'Large-scale tactical shooter. Also uses a query port.',
    vars: [{ key: 'QUERY_PORT', label: 'Query port', type: 'number', default: '27165' }, PLAYERS(80)],
    start: (v) => `./SquadGameServer.sh Port={{PORT}} QueryPort=${v.QUERY_PORT} FIXEDMAXPLAYERS=${v.MAX_PLAYERS} RANDOM=NONE`,
  }),
  srcds('gmod', "Garry's Mod", 4020, 'garrysmod', 'gm_construct', 16, 'Physics sandbox with endless game modes.'),
  srcds('tf2', 'Team Fortress 2', 232250, 'tf', 'ctf_2fort', 24, 'Class-based team shooter.'),
  srcds('l4d2', 'Left 4 Dead 2', 222860, 'left4dead2', 'c1m1_hotel', 8, 'Co-op zombie shooter.'),
  srcds('css', 'Counter-Strike: Source', 232330, 'cstrike', 'de_dust2', 16, 'The classic Source-engine Counter-Strike.'),

  {
    id: 'factorio', name: 'Factorio', category: 'Other', protocol: 'UDP', port: 34197, ramMb: 2048, arch: ['x86_64'], runtime: 'None',
    blurb: 'Factory automation. Creates a world on the first start.',
    note: 'The headless server is downloaded once from factorio.com.',
    vars: [],
    install: () => '[ -x bin/x64/factorio ] || { curl -fsSL -o factorio.tar.xz https://factorio.com/get-download/stable/headless/linux64 '
      + '&& tar -xJf factorio.tar.xz --strip-components=1 && rm factorio.tar.xz; }; [ -f saves/world.zip ] || ./bin/x64/factorio --create saves/world.zip',
    start: () => './bin/x64/factorio --start-server saves/world.zip --port {{PORT}}',
  },

  {
    id: 'steamcmd-custom', name: 'Other SteamCMD game', category: 'Other', protocol: 'UDP', port: 27015, ramMb: 4096, arch: ['x86_64'], runtime: 'SteamCMD',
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

/** Install and start commands, memory limit, for a game and its form values. */
export function buildGame(game, raw) {
  const values = {};
  for (const v of game.vars) {
    const value = raw[v.key] ?? (v.type === 'checkbox' ? false : v.default ?? '');
    values[v.key] = v.raw ? String(value).trim() : cleanValue(value, v.type);
  }
  return {
    install: game.install(values),
    start: game.start(values),
    memoryLimitMb: game.memoryLimitMb ? game.memoryLimitMb(values) : game.ramMb,
  };
}

/** Whether `game` runs on a node reporting `arch` (unknown architectures are not blocked). */
export function supportsArch(game, arch) {
  if (!arch) return true;
  const a = String(arch).toLowerCase();
  const norm = a === 'amd64' ? 'x86_64' : a === 'arm64' ? 'aarch64' : a;
  return game.arch.includes(norm);
}

export const GAME_CATEGORIES = ['All', ...new Set(GAMES.map((g) => g.category))];
