# Panel guide

- **Finding your way**: the top menu has Home, Websites, Services, Games, Databases, Uptime and,
  for admins, **Admin**: one page with a card for every server, people and panel setting. Your round
  logo at the top right opens **My Account**. `Ctrl K` (`Cmd K` on a Mac) searches all pages and apps. On
  a phone the menu is at the bottom; **More** shows the rest.
- **Home** shows one server at a time; with several, click its name to pick another. "Needs you"
  appears only when something needs attention. Open **What uses the server** for every app's CPU,
  memory and disk; the panel remembers whether you left it open.
- **Panel logs** (on Home, for people who manage the system): the last 1,000 lines the panel wrote
  since it started, with a filter for warnings and errors. First-start passwords are never shown.
  The full log stays in `journalctl -u webdep-core`.
- **Inside an app**: Overview, Deploys, Files (with `.env` and packages), Logs, Backups, Health,
  Access and Settings. Databases have the same tabs without Deploys. Every setting is on a card;
  search finds it by words such as "port".
- **Domains**: saving a domain in Settings › Address writes the Caddy config, checks it and reloads
  Caddy. If Caddy refuses it, you see why; save the domain again to retry.
- **Theme and colour strength** (Admin › Theme): the theme is for everyone. Colour strength, from
  calm to bright, is kept per browser.
- **Who can use an app** (open the app › **Access**): one card per person. **Edit** opens what the
  person can do, **Add person** shares the app with somebody else.
- **Deploy on every push**: turn it on in the app's Settings, then add the webhook address and secret
  shown there to the repository on GitHub. Only signed pushes to the app's own branch are deployed, and
  each push once. The secret is stored encrypted.
- **Accounts**: users sign in with a username or email. People can request an account from the
  sign-in page (turn this off in **Admin › Sign-in Rules**). Requests wait in
  **Admin › Requests**.
- **Permissions are per app.** Deleting an app is its own permission ("Delete app (owner)").
- **Moving apps between servers** is only for admins (**Admin › Move Apps**).
- **Account security** (Admin › Sign-in Rules): limit account requests to certain email
  domains and require two-factor authentication for admins or everyone. A rule that covers you
  can only be turned on once your own account has 2FA.
- **Forgotten passwords**: an admin creates a one-time reset link in Users › Edit › Account
  (valid 24 hours). The main admin's password is still set with `ADMIN_PASSWORD` in `.env`.
- **Sessions**: My Account lists where you're signed in; admins see and end any user's sessions
  (Users › Edit › Account).
- **Sign-up bot check**: the request form runs a short proof-of-work check in the browser, and
  requests are capped at 30 per hour in total. Behind a reverse proxy on the same machine (Caddy),
  the real client address comes from `X-Forwarded-For`; from anywhere else the header is ignored.
- **Ports of an app** (**Admin › Port Config**): click **Edit ports** on an app to change its main
  port or give it more ports, or click a free port and give it to an app. Restart the app to use
  new ports.
- **Port ranges**: nodes can be given a port range in **Admin › Port Config**. Nodes
  without one assign ports automatically.
- **Daily backups**: the control database is backed up once a day to
  `data/backups/control-db/daily-<time>.dump` (seven kept by default). **Admin › Panel Backups**
  lists, downloads and deletes them, makes one at any time, and sets how many to keep.
- **Audit history** is kept for 365 days by default (0 keeps everything). The Audit page loads
  200 entries at a time, filters by user or text on the server, and exports to CSV.
- **Notifications**: set the `notify_webhook_url` setting (Discord, Slack, or anything that
  accepts JSON) to hear about new account requests, a VPS going offline or coming back, a node
  running low on free ports, and apps stopped for going over their disk limit.
- **Creating apps is a permission**: give a user *Create websites*, *Create services*, or
  *Create databases* in **Users › Edit**. They own every app they create (all permissions on
  it, including delete).
- **Uptime page**: every website, service and database is checked once a
  minute and kept for 30 days. Up means running and, for websites and databases on the main server,
  answering on their port; apps on other servers go by the status their server reports. Stopped and
  maintenance time is left out of the percentages, so an app the supervisor gave up restarting
  shows as Stopped, not Down. Users see the apps and databases they have access to; admins also
  see every server and the panel (minutes when the panel was not running count as down). Click a
  card to open the Health page of that app. **Admin › Server Health** shows all servers, apps and
  databases together.
- **Database engines**: **New Database** offers PostgreSQL, MySQL, MariaDB and Redis / Valkey.
  MySQL and MariaDB run on the same MariaDB-compatible server (MariaDB, or MySQL 5.7; MySQL 8 is
  not supported). Redis needs version 6 or newer; Valkey works the same way. Install the engine on
  each VPS first in **Admin › Modules** (**PostgreSQL**, **MariaDB / MySQL**,
  **Redis / Valkey**).
- **Who can reach a database** (the database's **Settings** tab): only this server (the default),
  chosen IP addresses, or everyone. Apps on your servers in the panel can always use it. Changing
  it restarts a running database; if it does not start with the new rules, the old ones come back.
  A **domain** replaces the IP address in the outside connection address. Point its A record at
  the server the database is on; with Cloudflare, use "DNS only". It needs no restart and does not
  open the database by itself. Redis leaves the address list to the firewall (ufw).
- **Module versions** (**Admin › Modules › Versions**): every module can have several
  versions on one server (x86_64 or ARM64, not Alpine). Install a current one from the list, or
  type the full number of any other version to go back to an older one. Different modules can be
  installed at the same time; system packages are still installed one after the other.
  - **Node.js, Java, Go, Rust, .NET, Python, Ruby, PHP, Git and UnRAR**: the version you choose is
    used for new starts and deployments; the others stay until you remove them. The system's own
    copy is never replaced. Deploy Python and Ruby apps again after changing to another line, such
    as 3.14 to 3.12. A Rust copy from rustup is
    listed too; removing it runs rustup's own uninstaller.
  - **PostgreSQL, MariaDB and Redis**: the version you choose is used for new databases. Every
    existing database keeps a version that can read its data, and a version a database still needs
    can't be removed. The panel does not move existing databases to another version.
  - Git, PHP, Ruby, Redis and UnRAR are compiled on the server from the official source, which can
    take several minutes. These and PostgreSQL and MariaDB need Debian or Ubuntu. Oldest versions:
    Git 2.30, PHP 8.1, Ruby 3.1, Python 3.8, UnRAR 6.0, MariaDB 10.6, Redis 6.2, PostgreSQL 14.
- **PostgreSQL version of the panel's data** (**Admin › Panel Database**): move the
  panel's own data up or down to any other PostgreSQL installed on the server (14 or newer). Both versions must be installed during the move. The panel backs up first,
  compares every table afterwards and stays on its version if anything fails. The data from before
  is kept until an admin deletes it there, which can't be undone. Databases created in the panel
  are not moved.
- **Several IPs per VPS** (**Admin › Port Config**): add the public IPs a VPS has, then
  choose one for each website or service. Caddy then serves its domains on that IP only; apps
  without a choice are served on every IP. Moving an app to another VPS clears the
  choice. An IP can only be removed once no app uses it.
- **Resource limits** (set when creating a website, service, or database; changed later by
  admins in **Admin › App Configs**): CPU (100% = one core), memory, disk, and number of
  backups. Empty or 0 means no limit. CPU and memory are enforced with cgroups v2,
  which is why WebDep runs as root. Where limits
  can't be enforced, the App Configs page says why and the app's log notes it. Disk is a soft
  limit checked every minute on this server: an app over
  it is stopped and can't be started until it is under the limit or an admin raises it (apps on
  other nodes are not measured yet). The backup limit refuses a new backup once the app holds
  that many; databases have their own backups.
- **Cancelling a deployment**: **Cancel** next to the pipeline, or in the list of deployments, stops
  one that is waiting, fetching, installing or building. The app keeps the version it runs. Once
  the new version is going live it can't be cancelled any more.
- **Services keep their working version**: an update is built in its own folder and moved into the
  service's folder only when the build works. If it then doesn't start, the previous files are put
  back and started again. Files only the service has (uploads, databases, `.env`) are never
  rolled back. Services with a Python virtual environment or an editable install are updated in
  their own folder, with the same way back. The first deployment has nothing to go back to.
- **Logs** keep the newest 10,000 lines of each app, 10,000 of each deployment, and 20,000 of the
  panel itself, so a busy app never pushes out the logs of others.
- **Backups of websites and services**: a backup is one `.tar.gz` under
  `data/backups/apps/project-<id>/` on the server where the app runs (Web-Core for apps on the
  Core server, the VPS itself for apps on other VPSes), outside the app's own folder, with its
  size, file count, creator, status (Creating, Complete, Failed) and SHA-256. It is built in the
  background and includes everything under the app's Files folder (including `node_modules` and
  `.git`) plus its environment variables. A backup cut off by a restart is marked Failed and its
  unfinished file is removed. Deleting a backup deletes its file, and deleting an app removes all
  of its archives. The optional "also keep a copy on
  Web-Core" for apps on other VPSes is off by default and makes a folder copy; a
  backup stored on a VPS can't be downloaded from Core yet.
- **Backups screen** (**Releases › Backups**): each backup shows its note, status (Creating,
  Complete, Failed with the reason), size and file count, when it was made and by whom. The
  buttons restore it, download it as a `.tar.gz`, lock it (a locked backup can't be deleted),
  or delete it. **Create backup** asks for an optional note and optional file or folder names to
  leave out. The header shows how many backups the app holds against its limit. Restoring asks
  you to type the app's name first.
- **Backup schedules**: off until you set one. **Schedule** on the Backups screen backs up a website, service or database
  every day or every week at a time you choose, and keeps the last 1 to 60 of those backups. The
  oldest one is removed only after its replacement is complete. Backups you make yourself, and
  locked ones, are never removed. A run missed while the panel was off is made up for once. If a
  run fails, the screen says why and the older backups stay.
- **Restoring a backup replaces the app's files; it never merges.** WebDep checks the backup's
  checksum, unpacks it beside the app, stops the app, swaps the folders, restores the saved
  environment variables (replacing the current ones), and starts the app again if it was
  running. Files that weren't in the backup are removed. If anything fails before the swap,
  nothing changes and the app keeps running; if the swap itself fails, the old files are put
  back. The files that were replaced are kept for 24 hours in `.pre-restore/` inside the app's
  folder so you can undo. Restoring and deploying can't run at the same time for one app. This
  also applies to apps on other
  VPSes (the VPS does the file work; a VPS running an older WebDep shows the usual "update this
  node" message). A backup that holds only environment variables restores just those and never
  touches the files.
- **Audit history per app** keeps the newest 100 entries for each website, service and database (each has its own 100); older ones
  are deleted as new ones arrive. Panel-wide entries keep the days-based retention.

## Reference

Details that the README leaves out to stay short.

### Environment variables

WebDep reads `.env` from its working folder, or normal environment variables.

| Variable | Default | Description |
| :--- | :--- | :--- |
| `HOST` | `0.0.0.0` | Address the panel listens on |
| `PORT` | `4600` | Panel and API port |
| `DATA_DIR` | `./data` | Where WebDep stores everything |
| `DATABASE_URL` | built-in PostgreSQL on `5431` | External database for Web-Core (nodes never read it) |
| `PG_BIN_DIR` | detected | Folder with the PostgreSQL tools to use for new databases. Existing data always runs on the version that created it |
| `ADMIN_USERNAME` | `admin` | Main admin username |
| `ADMIN_PASSWORD` | asked by the installer, else generated on first start | Main admin password |
| `ADMIN_RESET_2FA` | `false` | Set `true` temporarily to reset the main admin's 2FA |
| `SESSION_TTL_S` | `604800` | Longest session, in seconds (7 days) |
| `SESSION_IDLE_TIMEOUT_S` | `1800` | Sign out after inactivity (`0` disables) |
| `FORCE_SECURE_COOKIES` | `false` | Always mark cookies `Secure` (automatic behind HTTPS) |
| `PUBLIC_IP` | detected | Override the panel's public IP |
| `WEBDEP_NODE_P2P_BIND` | `0.0.0.0` | Address for the node's transfer receiver |
| `WEBDEP_NODE_P2P_PORT` | `0` (any free port) | Port for the node's transfer receiver |
| `WEBDEP_SKIP_DB_BACKUP` | `false` | Set `1` to skip the pre-upgrade backup, only if you back up yourself |
| `WEBDEP_MANAGE_FIREWALL` | `true` | Set `false` to stop WebDep editing UFW and iptables |
| `WEBDEP_ISOLATE_APPS` | on | Set `0` to turn off [app isolation](../README.md#learn-more) |
| `WEBDEP_LOG_RELAY` | on | Set `0` to start apps without the [log relay](../README.md#learn-more) |
| `WEBDEP_APP_UID` / `WEBDEP_APP_GID` | `65534` | User and group for isolated apps |
| `RUST_LOG` | `webdep=info` | Log level |

### Command-line flags

| Flag | Description |
| :--- | :--- |
| *(none)* | Start Web-Core with a paired local Web-Node |
| `--core` | Web-Core only |
| `--node` | Web-Node only |
| `--join <URL>` | Enrol a node (with `--node` and `--token`) |
| `--token <TOKEN>` | Single-use join token |
| `--name <LABEL>` | Node name |
| `--region <REGION>` | Node region |
| `--public-ip <IP>` | Public IP or host name for the node |
| `--wg-port <PORT>` | WireGuard UDP port (default `51820`) |
| `--enroll-only` | Enrol, save the node settings and exit |
| `--pair-local` | Pair the local node without starting the server |
| `--version`, `-V` | Print the version and exit |

### Where data is stored

Everything lives under `DATA_DIR`.

| Path | Contents |
| :--- | :--- |
| `control-pg/` | The panel's database, with its port and credentials in `conn.json` |
| `master.key` | Key for the encrypted variable vault |
| `databases/db-<id>/` | Each managed database |
| `containers/`, `sites/`, `services/` | App data and deployed code |
| `backups/`, `offnode-backups/` | Backups |
| `caddy/`, `mesh/`, `keys/` | Proxy configuration, WireGuard mesh, deploy keys |
| `node-state.json` | A node's enrolment |

### WebDep runs as root

Only root can enforce CPU and memory limits and keep apps apart from each other, so `install.sh` and `start.sh` always run WebDep as root. Apps themselves run as an unprivileged user, and databases as `postgres`.

Before this, an install made with `sudo` ran as the user who typed it, and the panel said that limits are not enforced and app isolation cannot be used. Take a snapshot of the server, then run the install command again (or `sudo ./start.sh --update`) from an SSH session. It stops the apps and databases, gives the files to root and starts everything again. If a database does not stop within 90 seconds, nothing is changed. An update from inside the panel cannot make this switch.

### Practise with three processes on one computer

Build once from the repository folder, and remember where the program is:

```bash
cargo build --locked
export WEBDEP="$PWD/target/debug/webdep"
```

**Terminal 1, Web-Core.** Each process needs its own folder and `.env`.

```bash
mkdir -p ~/webdep-core && cd ~/webdep-core
printf 'HOST=127.0.0.1\nPORT=4600\nDATA_DIR=%s/data\n' "$PWD" > .env
"$WEBDEP" --core
```

The generated admin password is saved in that `.env`. Sign in at `http://127.0.0.1:4600`, then create a join token under **Admin › Servers › Add server** with `http://127.0.0.1:4600` as this panel's address.

**Terminal 2, first worker.** Set `WEBDEP` again and paste your token:

```bash
mkdir -p ~/webdep-node1 && cd ~/webdep-node1
printf 'DATA_DIR=%s/data\nPORT=4691\n' "$PWD" > .env
export WEBDEP_NODE_P2P_BIND=127.0.0.1
"$WEBDEP" --node --join http://127.0.0.1:4600 --token "PASTE_TOKEN_HERE" --name "VPS-1" --public-ip 127.0.0.1
```

**Terminal 3, second worker:** repeat with folder `webdep-node2`, port `4692`, name `VPS-2` and a new token.

To restart an enrolled worker later, run `"$WEBDEP" --node` from its folder.

### How releases are made

`main` only changes through pull requests. Merging one runs the tests, a frontend syntax check and the SonarCloud quality gate. When they pass, [the release workflow](../.github/workflows/release.yml) builds the Linux binaries (`x86_64`, `aarch64`) and publishes a release. Pushing to `develop` skips those checks, builds Linux `aarch64` only and publishes a beta.

| Commit message contains | Version change |
| :--- | :--- |
| nothing special | patch |
| `[minor]` or `minor:` | minor |
| `[major]`, `major:`, `BREAKING CHANGE:` or `feat!:` | major |
| `docs:`, `[docs]`, `[skip release]` or `[skip ci]` | no release |

For an exact version, run the workflow manually and fill in **version**, or push a `vX.Y.Z` tag.
