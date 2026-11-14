# The Bench — Android app

The Android app for [The Bench](https://thebench.mbrew.studio).

## How updates work

- **Game updates** — the app runs the live game, so when the server updates, the app gets it straight away and shows the same "new version" pop-up as the website.
- **App updates** — when the app starts (and when you come back to it after 30+ minutes), it checks this repo's latest Release. If there's a newer version it shows a pop-up: **Update now** downloads and installs it. You can also check from the game's Settings.

## Making a new app release

1. Change the code and push to `main` (GitHub test-builds it — see the **Actions** tab).
2. Tag a version, higher than the last one:
   ```
   git tag v1.0.1
   git push origin v1.0.1
   ```
3. GitHub builds a signed APK and publishes it under **Releases**. Installed apps offer it within minutes.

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
