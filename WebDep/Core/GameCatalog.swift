import Foundation

/// The game server catalog, the same entries and commands as the website's New Game Server dialog.
/// `{{PORT}}` stays in the start command: the panel fills in the port when it starts the process.
struct GameVar: Identifiable {
    enum Kind { case text, number, password, check }
    let key: String
    let label: String
    var kind: Kind = .text
    var `default` = ""
    var hint: String?
    var required = false
    var raw = false
    var id: String { key }
}

struct Game: Identifiable {
    let id: String
    let name: String
    let category: String
    let icon: String
    let blurb: String
    let proto: String
    let port: Int
    let ramMb: Int
    let arch: [String]
    let runtime: String
    var note: String?
    var vars: [GameVar] = []
    let install: ([String: String]) -> String
    let start: ([String: String]) -> String

    var ramText: String { ramMb >= 1024 ? "\(ramMb / 1024) GB" : "\(ramMb) MB" }

    func supports(arch node: String?) -> Bool {
        guard let node, !node.isEmpty else { return true }
        let a = node.lowercased()
        let norm = a == "amd64" ? "x86_64" : a == "arm64" ? "aarch64" : a
        return arch.contains(norm)
    }

    /// Install and start commands for the values typed in the form.
    func build(_ raw: [String: String]) -> (install: String, start: String) {
        var values: [String: String] = [:]
        for v in vars {
            let value = raw[v.key] ?? v.default
            values[v.key] = v.raw ? value.trimmingCharacters(in: .whitespacesAndNewlines) : Game.clean(value, v.kind)
        }
        return (install(values), start(values))
    }

    /// Values safe to place inside shell commands (no quotes, no expansions).
    static func clean(_ value: String, _ kind: GameVar.Kind) -> String {
        if kind == .check { return value == "1" ? "1" : "" }
        let s = value.trimmingCharacters(in: .whitespacesAndNewlines)
        if kind == .number { return s.filter(\.isNumber) }
        return s.filter { !"\"'`$\\;&|<>\n\r".contains($0) }
    }
}

enum GameCatalog {
    static let steamURL = "https://steamcdn-a.akamaihd.net/client/installer/steamcmd_linux.tar.gz"
    static let steamNote = "Installed and updated with SteamCMD on every start. Needs an x86_64 Linux node with 32-bit libraries (Debian/Ubuntu: apt install lib32gcc-s1)."

    static func steamInstall(_ appId: String) -> String {
        "mkdir -p .steamcmd && { [ -x .steamcmd/steamcmd.sh ] || curl -fsSL \(steamURL) | tar -xz -C .steamcmd; } && .steamcmd/steamcmd.sh +force_install_dir \"$PWD\" +login anonymous +app_update \(appId) +quit"
    }

    static let pyHTTP = #"import json,urllib.request as u;H={"User-Agent":"WebDep game installer (https://github.com/justnixx/WebDep)"};J=lambda url:json.load(u.urlopen(u.Request(url,headers=H)));G=lambda url,f:open(f,"wb").write(u.urlopen(u.Request(url,headers=H)).read());"#

    static func download(_ flavour: String, _ v: String) -> String {
        switch flavour {
        case "paper":
            return #"v="\#(v)";p=J("https://fill.papermc.io/v3/projects/paper");vs=[x for l in p["versions"].values() for x in l if x.replace(".","").isdigit()];v=v if v!="latest" else max(vs,key=lambda s:[int(n) for n in s.split(".")]);bs=J(f"https://fill.papermc.io/v3/projects/paper/versions/{v}/builds");b=max([x for x in bs if x.get("channel")=="STABLE"] or bs,key=lambda x:x["id"]);G(b["downloads"]["server:default"]["url"],"server.jar")"#
        case "purpur":
            return #"v="\#(v)";p=J("https://api.purpurmc.org/v2/purpur");v=v if v!="latest" else p["versions"][-1];G(f"https://api.purpurmc.org/v2/purpur/{v}/latest/download","server.jar")"#
        case "vanilla":
            return #"v="\#(v)";m=J("https://piston-meta.mojang.com/mc/game/version_manifest_v2.json");v=v if v!="latest" else m["latest"]["release"];d=J(next(x["url"] for x in m["versions"] if x["id"]==v));G(d["downloads"]["server"]["url"],"server.jar")"#
        default:
            return #"v="\#(v)";g=J("https://meta.fabricmc.net/v2/versions/game");v=v if v!="latest" else next(x["version"] for x in g if x["stable"]);l=next(x["version"] for x in J("https://meta.fabricmc.net/v2/versions/loader") if x["stable"]);i=next(x["version"] for x in J("https://meta.fabricmc.net/v2/versions/installer") if x["stable"]);G(f"https://meta.fabricmc.net/v2/versions/loader/{v}/{l}/{i}/server/jar","server.jar")"#
        }
    }

    static let aikar = "-XX:+IgnoreUnrecognizedVMOptions -XX:+UseG1GC -XX:+ParallelRefProcEnabled -XX:MaxGCPauseMillis=200 -XX:+UnlockExperimentalVMOptions -XX:+DisableExplicitGC -XX:+AlwaysPreTouch -XX:G1NewSizePercent=30 -XX:G1MaxNewSizePercent=40 -XX:G1HeapRegionSize=8M -XX:G1ReservePercent=20 -XX:G1HeapWastePercent=5 -XX:G1MixedGCCountTarget=4 -XX:InitiatingHeapOccupancyPercent=15 -XX:G1MixedGCLiveThresholdPercent=90 -XX:SurvivorRatio=32 -XX:+PerfDisableSharedMem -XX:MaxTenuringThreshold=1"

    static func javaHeap(_ memory: String?) -> String {
        if let mb = Int(memory ?? ""), mb > 0 { return "-Xms\(mb)M -Xmx\(mb)M" }
        return "-XX:MaxRAMPercentage=80"
    }

    static let mcVars = [
        GameVar(key: "MC_VERSION", label: "Minecraft version", default: "latest", hint: "A version like 1.21.4, or latest"),
        GameVar(key: "MEMORY", label: "Memory for Java (MB)", kind: .number, hint: "Empty for no cap: Java may use up to 80% of the memory available to the server"),
        GameVar(key: "EULA", label: "I accept the Minecraft EULA (aka.ms/MinecraftEULA)", kind: .check, required: true),
    ]

    static func minecraft(_ id: String, _ name: String, _ flavour: String, _ blurb: String) -> Game {
        Game(id: id, name: name, category: "Minecraft", icon: "cube.fill", blurb: blurb, proto: "TCP", port: 25565, ramMb: 4096,
             arch: ["x86_64", "aarch64"], runtime: "Java",
             note: "Needs Java on the node: Minecraft 26.x needs Java 25, 1.21 needs Java 21. The jar is downloaded once; to update it, delete server.jar in Files and restart.",
             vars: mcVars,
             install: { v in
                 "{ [ -f server.jar ] || python3 -c '\(pyHTTP)\(download(flavour, v["MC_VERSION"] ?? "latest"))'; }" + (v["EULA"] == "1" ? " && echo eula=true > eula.txt" : "")
             },
             start: { v in "java \(javaHeap(v["MEMORY"])) \(aikar) -jar server.jar nogui --port {{PORT}}" })
    }

    static func steam(_ id: String, _ name: String, icon: String, appId: Int, proto: String, port: Int, ram: Int, blurb: String, note: String? = nil, vars: [GameVar] = [], start: @escaping ([String: String]) -> String) -> Game {
        Game(id: id, name: name, category: "Steam", icon: icon, blurb: blurb, proto: proto, port: port, ramMb: ram, arch: ["x86_64"], runtime: "SteamCMD",
             note: note.map { "\($0) \(steamNote)" } ?? steamNote, vars: vars,
             install: { _ in steamInstall(String(appId)) }, start: start)
    }

    static let serverName = GameVar(key: "SERVER_NAME", label: "Server name", default: "WebDep Server")
    static func players(_ n: Int) -> GameVar { GameVar(key: "MAX_PLAYERS", label: "Max players", kind: .number, default: String(n)) }
    static let password = GameVar(key: "PASSWORD", label: "Join password", kind: .password, hint: "Empty for an open server")
    static let admin = GameVar(key: "ADMIN_PASSWORD", label: "Admin password", kind: .password, required: true)

    static func srcds(_ id: String, _ name: String, _ appId: Int, _ dir: String, _ map: String, _ max: Int, _ blurb: String) -> Game {
        steam(id, name, icon: "scope", appId: appId, proto: "UDP + TCP", port: 27015, ram: 2048, blurb: blurb,
              vars: [GameVar(key: "MAP", label: "Start map", default: map), players(max)],
              start: { v in "./srcds_run -game \(dir) -console -port {{PORT}} +maxplayers \(v["MAX_PLAYERS"] ?? "") +map \(v["MAP"] ?? "")" })
    }

    static let all: [Game] = [
        minecraft("minecraft-paper", "Minecraft: Paper", "paper", "Fast, plugin-ready Minecraft server. Best for most servers."),
        minecraft("minecraft-purpur", "Minecraft: Purpur", "purpur", "Paper fork with extra gameplay settings."),
        minecraft("minecraft-fabric", "Minecraft: Fabric", "fabric", "Lightweight mod loader for Fabric mods."),
        minecraft("minecraft-vanilla", "Minecraft: Vanilla", "vanilla", "The official server from Mojang."),
        steam("palworld", "Palworld", icon: "pawprint.fill", appId: 2394010, proto: "UDP", port: 8211, ram: 16384,
              blurb: "Co-op creature survival. Restart it every few hours: its memory use keeps growing.", vars: [players(16)],
              start: { v in "./PalServer.sh -port={{PORT}} -players=\(v["MAX_PLAYERS"] ?? "") -useperfthreads -NoAsyncLoadingThread -UseMultithreadForDS" }),
        steam("valheim", "Valheim", icon: "flame.fill", appId: 896660, proto: "UDP", port: 2456, ram: 4096,
              blurb: "Viking survival. Uses the port and the next one (add it under App Configs, extra ports).",
              note: "The password needs at least 5 characters and must not contain the server name.",
              vars: [serverName, GameVar(key: "WORLD", label: "World name", default: "Dedicated"), GameVar(key: "PASSWORD", label: "Join password", kind: .password, hint: "At least 5 characters", required: true)],
              start: { v in "export SteamAppId=892970 LD_LIBRARY_PATH=\"./linux64:$LD_LIBRARY_PATH\" && ./valheim_server.x86_64 -nographics -batchmode -name \"\(v["SERVER_NAME"] ?? "")\" -port {{PORT}} -world \"\(v["WORLD"] ?? "")\" -password \"\(v["PASSWORD"] ?? "")\" -public 1" }),
        steam("cs2", "Counter-Strike 2", icon: "scope", appId: 730, proto: "UDP + TCP", port: 27015, ram: 4096,
              blurb: "Competitive shooter. Public servers need a Game Server Login Token.",
              note: "Create a token at steamcommunity.com/dev/managegameservers (app ID 730).",
              vars: [GameVar(key: "MAP", label: "Start map", default: "de_dust2"), players(10), GameVar(key: "GSLT", label: "Game Server Login Token", kind: .password)],
              start: { v in "./game/cs2.sh -dedicated -console -usercon -port {{PORT}} +map \(v["MAP"] ?? "") -maxplayers \(v["MAX_PLAYERS"] ?? "")" + ((v["GSLT"] ?? "").isEmpty ? "" : " +sv_setsteamaccount \(v["GSLT"] ?? "")") }),
        steam("rust", "Rust", icon: "gearshape.fill", appId: 258550, proto: "UDP", port: 28015, ram: 12288,
              blurb: "Hardcore multiplayer survival. Large maps need a lot of memory.",
              vars: [serverName, players(50), GameVar(key: "WORLD_SIZE", label: "World size", kind: .number, default: "3500"), GameVar(key: "SEED", label: "Map seed", kind: .number, default: "12345"), GameVar(key: "RCON_PASSWORD", label: "RCON password", kind: .password, required: true)],
              start: { v in "export LD_LIBRARY_PATH=\"$PWD/RustDedicated_Data/Plugins/x86_64:$LD_LIBRARY_PATH\" && ./RustDedicated -batchmode -nographics +server.port {{PORT}} +server.hostname \"\(v["SERVER_NAME"] ?? "")\" +server.maxplayers \(v["MAX_PLAYERS"] ?? "") +server.worldsize \(v["WORLD_SIZE"] ?? "") +server.seed \(v["SEED"] ?? "") +server.identity webdep +rcon.web 1 +rcon.password \"\(v["RCON_PASSWORD"] ?? "")\"" }),
        steam("ark-se", "ARK: Survival Evolved", icon: "leaf.fill", appId: 376030, proto: "UDP", port: 7777, ram: 8192,
              blurb: "Dinosaur survival. Also uses query port 27015.",
              vars: [GameVar(key: "MAP", label: "Map", default: "TheIsland"), serverName, players(20), password, admin],
              start: { v in "./ShooterGame/Binaries/Linux/ShooterGameServer \"\(v["MAP"] ?? "")?listen?SessionName=\(v["SERVER_NAME"] ?? "")?Port={{PORT}}?MaxPlayers=\(v["MAX_PLAYERS"] ?? "")?ServerPassword=\(v["PASSWORD"] ?? "")?ServerAdminPassword=\(v["ADMIN_PASSWORD"] ?? "")\" -server -log" }),
        steam("project-zomboid", "Project Zomboid", icon: "figure.walk", appId: 380870, proto: "UDP", port: 16261, ram: 4096,
              blurb: "Zombie survival sandbox. Settings live in Zomboid/Server after the first start.", vars: [admin],
              start: { v in "./start-server.sh -servername webdep -port {{PORT}} -adminpassword \"\(v["ADMIN_PASSWORD"] ?? "")\"" }),
        steam("7dtd", "7 Days to Die", icon: "moon.fill", appId: 294420, proto: "UDP + TCP", port: 26900, ram: 8192,
              blurb: "Survival horde crafting. Edit serverconfig.xml in Files for everything else.", vars: [serverName, players(8)],
              start: { v in "export LD_LIBRARY_PATH=. && ./7DaysToDieServer.x86_64 -configfile=serverconfig.xml -quit -batchmode -nographics -dedicated -ServerPort={{PORT}} -ServerName=\"\(v["SERVER_NAME"] ?? "")\" -ServerMaxPlayerCount=\(v["MAX_PLAYERS"] ?? "")" }),
        steam("satisfactory", "Satisfactory", icon: "hammer.fill", appId: 1690800, proto: "UDP + TCP", port: 7777, ram: 12288,
              blurb: "Factory building. Claim the server and set its password from the game client.",
              start: { _ in "./FactoryServer.sh -Port={{PORT}} -log -unattended" }),
        steam("squad", "Squad", icon: "scope", appId: 403240, proto: "UDP", port: 7787, ram: 8192,
              blurb: "Large-scale tactical shooter. Also uses a query port.",
              vars: [GameVar(key: "QUERY_PORT", label: "Query port", kind: .number, default: "27165"), players(80)],
              start: { v in "./SquadGameServer.sh Port={{PORT}} QueryPort=\(v["QUERY_PORT"] ?? "") FIXEDMAXPLAYERS=\(v["MAX_PLAYERS"] ?? "") RANDOM=NONE" }),
        srcds("gmod", "Garry's Mod", 4020, "garrysmod", "gm_construct", 16, "Physics sandbox with endless game modes."),
        srcds("tf2", "Team Fortress 2", 232250, "tf", "ctf_2fort", 24, "Class-based team shooter."),
        srcds("l4d2", "Left 4 Dead 2", 222860, "left4dead2", "c1m1_hotel", 8, "Co-op zombie shooter."),
        srcds("css", "Counter-Strike: Source", 232330, "cstrike", "de_dust2", 16, "The classic Source-engine Counter-Strike."),
        Game(id: "factorio", name: "Factorio", category: "Other", icon: "gearshape.2.fill", blurb: "Factory automation. Creates a world on the first start.",
             proto: "UDP", port: 34197, ramMb: 2048, arch: ["x86_64"], runtime: "None", note: "The headless server is downloaded once from factorio.com.",
             install: { _ in "[ -x bin/x64/factorio ] || { curl -fsSL -o factorio.tar.xz https://factorio.com/get-download/stable/headless/linux64 && tar -xJf factorio.tar.xz --strip-components=1 && rm factorio.tar.xz; }; [ -f saves/world.zip ] || ./bin/x64/factorio --create saves/world.zip" },
             start: { _ in "./bin/x64/factorio --start-server saves/world.zip --port {{PORT}}" }),
        Game(id: "steamcmd-custom", name: "Other SteamCMD game", category: "Other", icon: "gamecontroller.fill",
             blurb: "Any dedicated server on Steam that allows anonymous download. Find the app ID on SteamDB.",
             proto: "UDP", port: 27015, ramMb: 4096, arch: ["x86_64"], runtime: "SteamCMD", note: steamNote,
             vars: [GameVar(key: "APP_ID", label: "Steam app ID", kind: .number, required: true), GameVar(key: "START", label: "Start command", hint: "Use {{PORT}} where the port goes", required: true, raw: true)],
             install: { v in steamInstall((v["APP_ID"] ?? "").isEmpty ? "0" : (v["APP_ID"] ?? "0")) }, start: { v in v["START"] ?? "" }),
    ]

    static var categories: [String] { ["All"] + Array(NSOrderedSet(array: all.map(\.category))) as! [String] }
}
