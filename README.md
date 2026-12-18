# WebDep for iOS

Native SwiftUI client for a WebDep panel. iOS 17+, no third-party packages.

## Build (on a Mac with Xcode 15+)

```sh
brew install xcodegen
cd ios
xcodegen            # creates WebDep.xcodeproj from project.yml
open WebDep.xcodeproj
```

To keep your signing team across `xcodegen` runs, copy `Local.xcconfig.example` to `Local.xcconfig` (gitignored) and set `DEVELOPMENT_TEAM`.

In Xcode: select the **WebDep** target, then *Signing & Capabilities*, choose your team, and run on
your iPhone. Change `PRODUCT_BUNDLE_IDENTIFIER` in `project.yml` if `dev.webdep.app` is taken.
Run the tests with Cmd+U.

## How it connects

1. Enter the panel address, username and password (and the 2FA code if enabled).
2. The app signs in once, calls `POST /api/auth/device-token`, then signs that session out. The
   password is never stored.
3. The returned token (valid 90 days, no idle timeout) is kept in the Keychain and sent as
   `Authorization: Bearer <token>`. Face ID or the passcode unlocks the app.
4. Revoke a phone any time from the panel's sessions list (it shows as `WebDep app: <device>`).

The panel must be a version that has `/api/auth/device-token`: the Beta channel (`3.6.23-beta.1` or newer), not stable `3.6.23`. Use HTTPS; plain http is accepted
only for addresses on the local network.

## Screens

- **Apps:** server summary and app list, refreshed every 10 s. App detail shows status and has
  Start, Stop, Restart, Deploy latest and Back up now. Stop, Restart and Deploy ask to confirm
  and then need Face ID (or the passcode).
- **Logs:** live over server-sent events with automatic reconnect.
- **Backups:** list with status, size and lock; start a new one. Restore and delete stay in the
  web panel on purpose.
- **Uptime:** every monitored app, service, database and node with a 24 h bar and 24 h / 30 d
  percentages, refreshed every 30 s.

Push notifications come in a later phase.

## Features

- **Apps:** overview, start/stop/restart/deploy, logs, deployments with build logs, releases and rollback,
  environment variables (secrets revealed only with Face ID), files browser and editor, backups
  (restore, lock, delete), maintenance mode, limits and deleting an app.
- **Databases:** list, start/stop/restart, backups, logs, limits and creating a database. Passwords and
  connection strings are never shown.
- **Uptime:** monitored targets with 24 hour history.
- **Admin:** panel version and restart, users (create, disable, delete, sessions, 2FA reset), audit log and
  cluster nodes.

Risky actions (stop, restart, rollback, restore, delete, secrets) ask for confirmation and Face ID.

## Demo mode (debug builds only)

Launch with the `-demo` argument and the app shows canned data instead of talking to a panel, so every
screen can be checked in the simulator:

```sh
xcrun simctl launch booted dev.webdep.app -demo
```
