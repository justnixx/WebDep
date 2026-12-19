# WebDep for iPhone

> **Branch `ios`.** This branch holds only the iPhone app. The panel is on [`main`](../../tree/main) (stable) and [`develop`](../../tree/develop) (beta), and the project website is on [`website`](../../tree/website). Nothing here builds or releases the panel: pushing to this branch starts no workflow.

A native SwiftUI app for managing a [WebDep](../../tree/main) panel from your phone. iOS 17 or newer. No third-party packages.

## What it does

- **Websites, services, games and databases:** status, live CPU, memory and network graphs, start, stop, restart, deploy, logs, files, environment variables, backups and limits.
- **Nodes and uptime:** each server's load and health, and 24-hour and 30-day uptime for everything you run.
- **Admin:** users, sessions, audit log, port configuration, platform settings and panel updates.
- **Several panels:** sign in to more than one panel and switch between them from the Overview screen.
- **Sign in** with your password and two-factor code, or with a passkey you already made on the panel's website.

The full list of panel features and which ones the app has is in [FEATURES.md](FEATURES.md).

## Security

- The app never stores your password. It signs in once, receives a device token, and signs that session out.
- The device token lives in the Keychain, readable only while the phone is unlocked and only on this phone.
- Face ID or the passcode unlocks the app, and again before risky actions: stop, restart, rollback, restore, delete, and showing secrets.
- Database passwords and connection strings are never kept with the app's data. They show only after Face ID, stay in memory, and the copy button clears the clipboard after 2 minutes.
- The panel address must use `https`. Plain `http` is accepted only for addresses on your own network.
- Revoke a phone at any time from the panel's session list. It shows as `WebDep app: <device name>`.

## Requirements

- A Mac with Xcode 15 or newer, and [XcodeGen](https://github.com/yonaskolb/XcodeGen) (`brew install xcodegen`).
- A WebDep panel on a build that supports app sign-in. Passkey sign-in needs a panel on the beta channel or newer than `3.6.23`.
- An Apple ID. A free one works, but the app then expires after 7 days and must be installed again.

## Build and run

```bash
git clone --branch ios https://github.com/justnixx/WebDep.git webdep-ios
cd webdep-ios
cp Local.xcconfig.example Local.xcconfig   # then put your team ID in it
xcodegen generate
open WebDep.xcodeproj
```

In Xcode, choose the **WebDep** scheme and your iPhone or a simulator, then press Run. Press Cmd+U to run the tests.

`Local.xcconfig` holds your signing team and is ignored by Git. If `dev.webdep.app` is taken for your Apple ID, change `bundleIdPrefix` in `project.yml`.

## Try it without a panel

Debug builds have a demo mode with canned data, so every screen can be checked in the simulator:

```bash
xcrun simctl launch booted dev.webdep.app -demo
```

## Project layout

| Folder | What is in it |
| :--- | :--- |
| `WebDep/Core` | Sign-in state, panel list, the API client, the shared live data store |
| `WebDep/Auth` | Connect screen, passkey sign-in, Face ID lock |
| `WebDep/Apps`, `Databases`, `Uptime`, `Admin` | One folder per area of the app |
| `WebDep/DesignSystem` | Tiles, graphs, controls, dialogs, haptics and loading placeholders |
| `WebDepTests` | Unit tests |
| `project.yml` | The project definition. `WebDep.xcodeproj` is generated from it and is not committed |

## Working on this branch

- Commit and push here freely. The panel's build and release workflows do not exist on this branch.
- The panel and the app are separate: a change that needs a new panel endpoint goes on `develop` first, and the app follows.
- Keep your signing team out of Git. Only `Local.xcconfig.example` is committed.

## License

MIT, the same as the panel. See the license on [`main`](../../tree/main).
