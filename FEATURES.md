# iOS app feature parity

Every panel feature, grouped by area. Status: ✅ in the app, 🔜 being built, 🌐 web only (with the reason).
The list comes from the panel's API routes (`src/api/mod.rs`), so it stays checkable against the server.

## Sign-in and account
- ✅ Sign in with password and 2FA code, device token, sign out
- ✅ Face ID lock, Face ID before risky actions
- ✅ Profile: display name, email
- ✅ Change password
- ✅ My sessions: list, sign out one, sign out all others
- ✅ Two-factor: set up (secret + otpauth link), enable, disable
- 🌐 Passkeys: need an associated domain for the panel's own address
- ✅ Password reset from an admin link (sign-in screen). 🌐 Self-registration stays web-only: it needs the panel's anti-bot challenge

## Apps (websites and services)
- ✅ List, status, CPU, memory, disk
- ✅ Start, stop, restart, deploy, maintenance mode
- ✅ Logs (live), deployments with build logs
- ✅ Releases, rollback
- ✅ Environment variables: add, edit, delete, reveal secrets
- ✅ Files: browse, view, edit, new folder, delete
- ✅ Backups: create, restore, lock, delete
- ✅ Limits (CPU, memory, disk, backups), delete app
- ✅ Create app (repository, branch, type, commands, domain, port)
- ✅ Edit app: name, repository, branch, commands, domains
- ✅ Check for updates and fetch (detection runs on the panel)
- ✅ Port, extra ports, bind IP
- ✅ Live usage (CPU, RAM, disk, network)
- ✅ Commit history
- ✅ Dependencies
- ✅ Console: run a command
- ✅ Deploy key, webhook URL and secret rotation
- ✅ Releases: snapshot now, delete a release
- ✅ Web server (Caddy) config: view and apply
- ✅ Files: rename
- ✅ Move app to another node, migration status
- ✅ Per-app access: who can do what
- ✅ Upload files (Files picker), download files and app or database backups (share sheet, Face ID for backups)

## Git
- ✅ Git connections (tokens): list, add, remove
- ✅ GitHub repository picker
- ✅ Link a git connection to an app (by credential)

## Databases
- ✅ List, start, stop, restart, create
- ✅ Logs, backups (create), limits
- ✅ Details and connection info (password only after Face ID, never stored)
- ✅ Backups: restore, lock, delete
- ✅ Port, extra ports
- 🌐 Access mode, domain and allowed IPs: the panel locks them once a database exists
- ✅ Link and unlink to an app
- ✅ Live usage
- ✅ Move to another node
- ✅ Files (read-only browser)
- ✅ Delete (type the name, Face ID)

## Monitoring
- ✅ Uptime
- ✅ Resource monitor, network overview
- ✅ Limit alerts (events)

## Admin
- ✅ Panel version, restart
- ✅ Users: list, create, disable, delete, sessions, 2FA reset
- ✅ Audit log with search
- ✅ Nodes: list with metrics
- ✅ Edit user: role, email, name, password, panel powers
- ✅ Reset link for a user
- ✅ Access requests: approve, reject, delete
- ✅ Per-app and per-database access grants
- ✅ Audit export (CSV share)
- ✅ Panel settings
- ✅ Update: channel, check, install
- ✅ Update: change the source repository
- ✅ Panel backups: list, create
- ✅ Notification test
- ✅ Cache: stats, clear
- ✅ Limits overview
- ✅ Cluster: join tokens, node rename, remove, drain, evacuate, firewall sync, ports and IPs (read only)
- ✅ Cluster: node port pool (range, add, open, public, remove) and extra IP addresses
- ✅ Modules: install, update, uninstall per node, custom modules
- ✅ Fleet update
- 🌐 Node agent websocket and enrollment: server-to-server
- 🌐 GitHub webhook receiver: called by GitHub, not by people
