<div align="center">

<img src="docs/images/banner.svg" alt="WebDep: your own private PaaS, on your own servers" width="100%">

Host websites, backend services and databases on your own servers, from one simple panel.

[![Latest release](https://img.shields.io/github/v/release/justnixx/WebDep?style=flat-square&label=release&color=2563eb)](https://github.com/justnixx/WebDep/releases/latest)
[![Build](https://img.shields.io/github/actions/workflow/status/justnixx/WebDep/release.yml?branch=main&style=flat-square&label=build)](https://github.com/justnixx/WebDep/actions/workflows/release.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-22c55e?style=flat-square)](LICENSE)

<img src="docs/images/overview.png" alt="WebDep home page: how many websites, services, games and databases run, one server with its CPU, memory, disk and live network, and the last deployments" width="900">

</div>

> [!IMPORTANT]
> **This is the `develop` branch: the beta channel.** Every push publishes a [pre-release](https://github.com/justnixx/WebDep/releases) (`vX.Y.Z-beta.N`) that may contain unfinished work. For a server you depend on, use the stable [`main`](../../tree/main) branch.

## What you get

- **Deploy from Git** with live build stages, health checks and one-click rollback, by hand or on every push.
- **Databases** in a few clicks: PostgreSQL, MySQL / MariaDB and Redis / Valkey, with backups.
- **Free HTTPS** for every domain, handled for you.
- **Game servers in one click.** Minecraft, Palworld, Valheim, Counter-Strike 2, Factorio and more, with a live console.
- **Many servers, one panel.** Add a server with one copied command and move apps between them.
- **Server tools kept current.** Install Node.js, Python, Java, Git and more on each server, and update them with one click.
- **Safe by default.** Each app runs in its own sandbox with its own limits; two-factor sign-in, passkeys and brute-force lockout protect the panel.
- **Teams.** Add users, decide exactly what each one can do, and see everything in the audit log.
- **Uptime page** that checks everything every minute, and a health page for every app and server.

One small Rust program. No Docker needed. Runs on Linux (x86_64, ARM64).

## Install

On a Linux server, run:

```bash
curl -fsSL https://raw.githubusercontent.com/justnixx/WebDep/main/install.sh | sudo bash
```

A menu opens. Press Enter for **Install Both**, then answer its questions:

- **Panel address:** a domain such as `panel.yourdomain.com` gives the panel HTTPS. Point its DNS A record at the server first, with ports 80 and 443 open. Press Enter to use the server's IP.
- **Admin username and password:** choose your own. Press Enter at the password to get a generated one, shown once at the end.

Then:

1. Open the address the installer shows at the end.
2. Sign in with the username and password you chose.
3. Click your round logo at the top right to open **My Account** and turn on two-factor sign-in there.

> [!TIP]
> The panel refuses plain `http://` from other computers. Without a domain, open an SSH tunnel from your computer, `ssh -N -L 4600:127.0.0.1:4600 root@YOUR_SERVER_IP`, and use `http://localhost:4600`. To add a domain with HTTPS afterwards, run `sudo bash start.sh --service --domain panel.yourdomain.com` in the WebDep folder.

The installer also sets up [Caddy](https://caddyserver.com), which serves your domains with HTTPS. If another web server already uses port 80 or 443, it skips Caddy and tells you.

<details>
<summary><b>Other ways to install</b></summary>

<br>

The same command also updates WebDep, shows its status and uninstalls it.

**Without the menu**, for scripts:

```bash
curl -fsSL https://raw.githubusercontent.com/justnixx/WebDep/main/install.sh | sudo bash -s -- both --domain panel.yourdomain.com
```

`--domain` is optional. The username is `admin` and the password is generated. Until the first sign-in you can read it with `sudo grep ^ADMIN_ /opt/webdep/.env`; after that the file only keeps its hash.

**Dashboard only** (the server hosts no apps):

```bash
curl -fsSL https://raw.githubusercontent.com/justnixx/WebDep/main/install.sh | sudo bash -s -- core
```

**From a checkout:**

```bash
git clone https://github.com/justnixx/WebDep.git webdep && cd webdep && sudo ./start.sh --service
```

| Installer option | Meaning |
| :--- | :--- |
| `--dir /path` | Install somewhere other than `/opt/webdep` |
| `--branch <name>` | Install another Git branch (default `main`) |
| `--name`, `--region`, `--public-ip` | Server name, region label and public IP |
| `--uninstall` | Opens a menu: services only, save data, everything, or everything with Caddy |
| `--uninstall all --yes` | Uninstall without questions (`services`, `save-data`, `all`, `all-caddy`) |

</details>

## Try the beta

Install as usual, then in the panel open **Admin › Panel Update** and set the channel to **Beta**. **Update all** under **Admin › Servers** then offers beta releases. Switch back to **Stable** at any time; you move to the next stable release when it is newer than your beta.

> [!NOTE]
> Betas are built for **ARM64** servers only. On x86_64, build the beta from source.

To build from source, clone this branch:

```bash
git clone --branch develop https://github.com/justnixx/WebDep.git webdep && cd webdep && sudo ./start.sh --service
```

Report problems with the beta in [issues](https://github.com/justnixx/WebDep/issues) and include the version shown in **Admin › Panel Update**, such as `v4.0.6 beta 6`.

## Contributing to this branch

- Open pull requests against `develop`. CI does not check these, so run the tests locally first.
- A push to `develop` builds Linux `aarch64` only and publishes the next beta, without running the tests. Add `[skip ci]` to documentation-only commits.
- When a beta is ready, a pull request from `develop` to `main` runs the tests, frontend checks and all release builds. Merging it publishes a stable release. Nothing is pushed to `main` directly. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Branches

| Branch | What it holds | Who it is for |
| :--- | :--- | :--- |
| [`main`](../../tree/main) | The panel, stable. Every push publishes a stable release | Everyone. The installer uses this by default |
| [`develop`](../../tree/develop) | The panel, beta. Every push publishes a beta pre-release | People who want new features early, and contributors |
| [`ios`](../../tree/ios) | The iPhone app only, with its own history. No panel code and no workflows | Anyone building the iOS app |
| [`website`](../../tree/website) | The project website and live demo, deployed to GitHub Pages | Anyone changing the site |

Work for the panel goes through `develop` and is promoted to `main` when it is ready. The `ios` and `website` branches never merge into the panel branches.

## How it works

The first server runs the panel. Every server, including the first, runs a small worker that builds and runs your apps. Caddy gives each one HTTPS, and servers talk to each other over a private WireGuard network.

<p align="center">
  <img src="docs/images/architecture.svg" alt="Admins and users sign in to the panel on Web-Core, VPS 1. Visitors reach Caddy on each server, which serves the websites and services there. Every Web-Node connects to Web-Core over WebSocket, servers talk over a WireGuard mesh, and every website, service and database runs in its own sandbox." width="100%">
</p>

## Add another server

1. In the panel, open **Admin › Servers** and click **Add server**.
2. Enter a name and the new server's public IP, then click **Generate command**.
3. Paste that command on the new server. It shows up as **Online** under **Servers**.

> [!NOTE]
> If your provider has its own firewall (AWS, Oracle, Hetzner, DigitalOcean and others), open TCP `80`, `443` and UDP `51820` on every server. Nothing else is needed: servers join through the panel's `https://` address and send apps to each other only over WireGuard.

## Screenshots

| An open app | Settings |
| :---: | :---: |
| <img src="docs/images/workspace.png" alt="A website with its CPU, memory, network and disk, its facts at a glance, and tabs for deploys, files, logs, backups, health, access and settings" width="440"> | <img src="docs/images/settings.png" alt="Settings of an app as cards: general, address, code, commands, variables and limits" width="440"> |
| **File editor** | **Uptime** |
| <img src="docs/images/files.png" alt="Browser file editor showing a syntax-highlighted server.js" width="440"> | <img src="docs/images/uptime.png" alt="Uptime page with a card for the panel, every server and every app: a 24-hour bar and the 7 and 30 day numbers" width="440"> |
| **Game servers** | **Databases** |
| <img src="docs/images/games-page.png" alt="Games page with Valheim, Palworld and Minecraft servers as cards with their logos, ports and usage" width="440"> | <img src="docs/images/databases.png" alt="Databases page with PostgreSQL and Redis databases as cards, the apps that use them, their ports and usage" width="440"> |

<p align="center">
  <img src="docs/images/admin.png" alt="Admin page with a card for servers, modules, ports, moves, users, requests, limits, audit, updates, sign-in rules, deploy defaults and theme" width="900">
</p>

## Learn more

<details>
<summary><b>A tour of the panel</b></summary>

<br>

| Menu | What it's for |
| :--- | :--- |
| **Home** | What runs, one server with live numbers, the last deployments, what needs you, and the panel's own log |
| **Websites** | Web apps with domains, HTTPS and maintenance mode |
| **Services** | Always-on processes: APIs, workers, bots, Lavalink |
| **Games** | Game servers from a catalog, with their logos and a live console |
| **Databases** | PostgreSQL, MySQL / MariaDB and Redis / Valkey |
| **Uptime** | Up or down for everything, with 24-hour, 7-day and 30-day history |
| **Admin** | Servers, modules, ports, moves, users, requests, limits, audit and everything about the panel itself |
| **Your round logo** | My Account: profile, password, passkeys, two-factor sign-in, Git tokens and signed-in devices |

Every app and database opens on its own page with tabs:

| Tab | What's in it |
| :--- | :--- |
| **Overview** | Live usage, the facts at a glance and the running deploy |
| **Deploys** | History, releases, rollback and commits (websites and services from Git) |
| **Files** | The file editor, `.env` and the installed packages |
| **Logs** | Live output with a console to send commands, and who did what |
| **Backups** | Make, schedule and restore backups |
| **Health** | Checks, process and uptime |
| **Access** | Who can use the app, and what each person can do |
| **Settings** | Name, domain, port, code, commands and limits, each on its own card |

You see only the tabs you have permission for. Databases and games leave out what they don't need.

<img src="docs/images/pipeline.svg" alt="A deploy moving through seven live stages, then going live" width="100%">

| Runtime | Example start command |
| :--- | :--- |
| Node.js | `npm start` |
| Python | `python -m uvicorn main:app --port {{PORT}}` |
| Go | `./app` |
| Rust | `./target/release/server` |
| Java | `java -jar app.jar` |
| Static sites | built files are served directly |

</details>

<details>
<summary><b>Deploy on every push</b></summary>

<br>

1. Open the app's **Settings**. On the **Code** card, turn on **Deploy on every push**.
2. Press **Webhook for GitHub**, copy the address and create a secret. Open the panel through its HTTPS domain for this: GitHub must be able to reach the address.
3. On GitHub, open the repository's **Settings › Webhooks › Add webhook**. Paste the address and the secret, and keep "Just the push event".

A green tick on GitHub means it works. Only pushes to the app's own branch are deployed.

</details>

<details>
<summary><b>Users and permissions</b></summary>

<br>

<img src="docs/images/permissions.svg" alt="Admins can use every app; a user can use only the apps and permissions they were given, anything else is refused, and every change is audited" width="100%">

- People request an account on the sign-in page; an admin approves it. Admins can also create accounts directly.
- The main admin can make other users admins. Everyone else starts with no access.
- On the **Access** tab of each app, choose who can use it and what they can do: logs, files, deploy, start and stop, backups, environment, domains, settings.
- Creating websites, services and databases are separate permissions. Whoever creates an app owns it.
- You can require two-factor sign-in, limit sign-ups to your email domains, and end anyone's sessions. Every change is audited.

</details>

<details>
<summary><b>Moving apps between servers</b></summary>

<br>

Open **Admin › Move Apps** and choose the app and the server it should go to. Only admins can move apps.

<img src="docs/images/move.svg" alt="An app is checked, packed and sent over the WireGuard mesh, started and health-checked on the target, then traffic switches over" width="100%">

1. **Preflight:** the target gets a free port ready.
2. **Transfer:** the app is packed and sent straight to the target.
3. **Warm start:** the target starts it and checks it is healthy. If not, nothing changes.
4. **DNS cutover:** traffic moves to the target and the old copy is removed.

Databases move the same way while they keep running. The target server needs that database's module in **Admin › Modules**.

</details>

<details>
<summary><b>Backups and updates</b></summary>

<br>

<img src="docs/images/backups.svg" alt="A backup packs the app into a checksummed archive and adds it to the list; a restore puts a backup back in place" width="100%">

- **Update** from **Admin › Servers › Update all**, or run the install line again. Your data and `.env` are kept.
- **Panel backups** (settings, users, history) are made every day and before every update. Download or delete them, and choose how many to keep, in **Admin › Panel Backups**.
- **App backups** hold all files and environment variables. A restore replaces the files and keeps the old ones for 24 hours.
- **Database backups** are taken while the database runs; a failed restore leaves it as it was.

> [!CAUTION]
> Back up `data/master.key` together with `data/control-pg/`. Without the key, saved secrets can't be decrypted.

Versions 3.0.12 and older can't be updated in place; install fresh instead. See [UPGRADING.md](docs/UPGRADING.md).

</details>

<details>
<summary><b>Apps keep running when the panel restarts</b></summary>

<br>

Apps start through a small log relay. When the panel restarts or updates, your apps keep running and their logs wait in memory (up to 1,000 lines) until the panel is back.

<img src="docs/images/relay.svg" alt="The panel restarts while the app keeps running; the relay holds its output and hands it over when the panel reconnects" width="100%">

Set `WEBDEP_LOG_RELAY=0` to turn it off.

</details>

<details>
<summary><b>Game servers</b></summary>

<br>

<img src="docs/images/games.svg" alt="Pick a game such as Minecraft, Palworld, Valheim, Counter-Strike 2 or Factorio; a command typed in the console reaches the running server and its reply appears in the logs" width="100%">

Open **Games › New Game Server**, pick a game and choose its port. WebDep downloads the server (SteamCMD for Steam games, the official jar for Minecraft), keeps it updated and runs it 24/7. Your firewall ports are opened for the game's protocol, TCP and UDP.

Type commands such as `op Steve` or `whitelist add Steve` in the **Logs** tab's console: they go straight to the running server. Games start with no memory limit unless you set one.

</details>

<details>
<summary><b>Security</b></summary>

<br>

<img src="docs/images/security.svg" alt="Sandbox per app, apps kept away from the cloud metadata service and Caddy's admin API, brute-force lockout, encrypted two-factor secrets, passkeys locked to the panel's address and an HTTPS-only panel" width="100%">

- **Sign-in:** five wrong passwords block the address they came from: for 10 minutes, then 30 minutes, 1, 6, 12 and 24 hours if it goes on. After that, or when an address never stops sending requests, it is blocked from the whole panel until an admin lifts it. Accounts are never blocked, so nobody can keep you out of yours. Admins see every blocked address in **Admin › Sign-in Rules**. Two-factor codes, recovery codes and passkeys are supported. An answer never tells which accounts exist.
- **Permissions:** the server checks every action, for every app. People can only give others what they have themselves, and losing access works at once, also for somebody who is signed in.
- **Floods:** one address can hold only 128 connections, slow ones are closed, and password checks can't slow the rest of the panel down. People who come through your domain keep a share of their own.
- **GitHub webhooks:** only signed pushes to the app's own branch are deployed, each one once.
- **Never unencrypted:** the panel refuses plain `http://` from other computers, servers join only through an `https://` address, apps move between servers only over WireGuard, and databases you open to others accept only encrypted (TLS) connections. Repositories and notification addresses must be encrypted too.
- **Secrets at rest:** environment variables, GitHub tokens, webhook secrets and two-factor secrets are encrypted, recovery codes and sessions are stored only as fingerprints, and `.env` keeps the admin password as a hash once you've signed in.
- **Apps can't escape:** besides the sandbox, apps can't reach your cloud provider's metadata service or Caddy's admin API.
- **Closed port:** with the panel behind a domain, set `HOST=127.0.0.1` and its own port isn't reachable at all.

These limits stop a few computers from taking the panel down. A large attack from thousands of computers fills the server's network line before WebDep sees it, so it has to be stopped in front of the server: use your provider's DDoS protection or a service such as Cloudflare for your domains.

</details>

<details>
<summary><b>Sandboxes and limits</b></summary>

<br>

<img src="docs/images/sandbox.svg" alt="Websites, services and databases each run in their own sandbox and cannot reach each other; one that goes over its disk limit is stopped" width="100%">

On Linux, where WebDep always runs as root, every website, service and database runs in its own sandbox: it sees only its own folder, runs as an unprivileged user and can't see other processes. Set `WEBDEP_ISOLATE_APPS=0` to turn it off.

You can give each app limits for CPU, memory, disk and number of backups in **Admin › App Configs**. An app that goes over its disk limit is stopped, and its owners are told why.

</details>

<details>
<summary><b>Configuration</b></summary>

<br>

<img src="docs/images/config.svg" alt="Settings typed into a .env file, such as the port, data folder, admin, sandboxes and log relay, are picked up by WebDep" width="100%">

WebDep reads `.env` from its folder.

| Variable | Default | What it does |
| :--- | :--- | :--- |
| `PORT` | `4600` | Panel port |
| `HOST` | `0.0.0.0` | Address the panel listens on |
| `DATA_DIR` | `./data` | Where everything is stored |
| `ADMIN_USERNAME` / `ADMIN_PASSWORD` | asked by the installer | Main admin sign-in |
| `ADMIN_RESET_2FA` | `false` | Set `true` once to reset the main admin's two-factor sign-in |
| `SESSION_TTL_S` | `604800` | Longest session, in seconds |
| `SESSION_IDLE_TIMEOUT_S` | `1800` | Sign out after inactivity (`0` turns it off) |
| `DATABASE_URL` | built in | Use your own PostgreSQL for the panel |
| `WEBDEP_MANAGE_FIREWALL` | `true` | Set `false` to stop WebDep changing firewall rules |
| `WEBDEP_ISOLATE_APPS` | on | Set `0` to turn off sandboxes |
| `WEBDEP_LOG_RELAY` | on | Set `0` to turn off the log relay |

Every setting, the command-line flags and the data folder layout are in the [reference](docs/GUIDE.md#reference).

</details>

<details>
<summary><b>Development</b></summary>

<br>

<img src="docs/images/release.svg" alt="Merging into main runs the tests and SonarCloud, builds the Linux binaries and publishes a release, bumping the version" width="100%">

```bash
cargo test --locked
cargo clippy --tests
```

Merging a pull request into `main` runs the tests and the SonarCloud check, then builds and publishes a release. Put `[minor]` or `[major]` in the commit message for a bigger version bump, or start it with `docs:` to skip the release ([details](docs/GUIDE.md#how-releases-are-made)). To try several servers on one computer, see [this walkthrough](docs/GUIDE.md#practise-with-three-processes-on-one-computer). See [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md).

</details>

---

<div align="center">

MIT licensed. If WebDep helps you, a ⭐ is appreciated.

</div>
