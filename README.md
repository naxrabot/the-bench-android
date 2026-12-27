# The Bench — Android app

The Android app for [The Bench](https://thebench.mbrew.studio).

## How updates work

- **Game updates** — the app runs the live game, so when the server updates, the app gets it straight away and shows the same "new version" pop-up as the website.
- **App updates** — when the app starts (and when you come back to it after 30+ minutes), it checks this repo's latest Release. If there's a newer version it shows a pop-up: **Update now** downloads and installs it. You can also check from the game's Settings.

## Making a new app release

1. Change the code and push to `main` (GitHub test-builds it — see the **Actions** tab).
2. When you want to release it, change `version.txt` to a higher number (e.g. `1.0.1`) and push.
3. GitHub builds a signed APK and publishes it under **Releases** as `v1.0.1`. Installed apps offer it next time they open.

Only the app shell needs releases (back button, saving, update checker, etc.). Game changes just go to the server as usual.

## Secrets (Settings → Secrets and variables → Actions)

| Name | What |
|---|---|
| `ANDROID_KEYSTORE_B64` | The signing key, base64 encoded |
| `ANDROID_KEYSTORE_PASSWORD` | Its password |

Keep a backup of the key. **Every release must be signed with the same key**, or phones will refuse to update over the old version.

## What the app adds to the game (`window.BenchApp`)

| Call | Does |
|---|---|
| `BenchApp.version()` | App version, e.g. `"1.0.0"` |
| `BenchApp.saveImage(dataUrl, name)` | Saves to Pictures › The Bench |
| `BenchApp.share(dataUrl, name, text)` | Opens the Android share sheet |
| `BenchApp.checkUpdate()` | Checks for an app update now |
| `window.benchBack()` *(game side)* | Called on the back button; return `true` if the game closed something |

The app's user agent ends with `TheBenchApp/<version>`.

## The Bench Offline (second app)

The same project also builds **The Bench Offline** (`studio.mbrew.thebench.offline`, shown as "Bench Offline").
The game's files are inside the app (`app/src/offline/assets/game`), so it runs with no connection:
painting, saving and exporting only - no accounts, wall, rooms, crews, chat or XP. It installs alongside the online app.

- Download: the newest release tagged `offline-v…` under **Releases** (marked "Pre-release" so the online app's updates ignore it).
- It updates itself the same way as the online app, from those `offline-v…` releases, whenever the phone is online.
- To put a newer game into it:
  1. `python3 tools/sync-offline.py <the-bench/public> <node_modules/three>`
  2. raise the number in `offline-version.txt`
  3. commit and push to `main`
