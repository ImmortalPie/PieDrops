# PieDrops

A lightweight, zero-dependency Windows app that watches and automatically claims **Twitch** and **Kick** Drops in parallel using your system's built-in **Microsoft Edge**.

## Features
- **Twitch & Kick in parallel:** Automatically discovers active drop campaigns, watches eligible streams for your prioritized games, and claims completed drops at 100%.

## Screenshots
| Twitch Dashboard | Kick Dashboard |
| --- | --- |
| ![Twitch Dashboard](docs/screenshots/twitch-dashboard.jpg) | ![Kick Dashboard](docs/screenshots/kick-dashboard.jpg) |

| Active Campaigns & Activity Log | Settings & Update Checker |
| --- | --- |
| ![Active Campaigns and Activity Log](docs/screenshots/campaigns-and-logs.jpg) | ![Settings Modal](docs/screenshots/settings.jpg) |
- **Resilient & low-overhead:**
  - Uses a real local Microsoft Edge session to passively read Twitch GQL and Kick API responses (no hardcoded Twitch GQL query hashes).
  - Mutes Edge at the browser level (`--mute-audio`) while keeping in-player audio unmuted at `160p30` so watch time counts reliably without sound or codec errors.
  - Automatically dismisses mature content (`18+` / `Start Watching`) and cookie consent (`I Accept`) overlays, and monitors `<video>` playback health.
- **Self-healable config:** All Twitch and Kick URLs, API templates, and DOM selectors live in [`config/providers.json`](config/providers.json).
- **Zero `node_modules`:** Built on Node.js 22+ built-in WebSocket, Fetch, and HTTP modules.
- **Clean local storage:**
  - Settings & claimed drop history are stored in `data/settings.json`.
  - Edge browser profiles & login sessions are stored in `%LOCALAPPDATA%\PieDrops\profiles` so the app folder stays small and cloud-sync safe.

## Quick Start
1. Download and run **`PieDrops-Setup.exe`** from the [Releases](https://github.com/ImmortalPie/PieDrops/releases/latest) page (installs to `%LOCALAPPDATA%\Programs\PieDrops` and creates Start Menu/Desktop shortcuts).
   - The installer bundles `runtime\node.exe`, so no separate Node.js install is required.
   - If running directly from source without `runtime\node.exe`, **Node.js 22+** is required.
2. Launch **PieDrops** from the installer, Start Menu, or Desktop shortcut (or run **`PieDrops.exe`** / **`Start PieDrops.bat`** / **`Start PieDrops (Silent).vbs`**).
3. The dark dashboard opens at `http://127.0.0.1:47821` and adds a purple **PieDrops** icon to your Windows system tray.
4. Click **Sign In to Twitch** and **Sign In to Kick** once per platform and sign in with your username/email & password in the Edge window that appears. (The window hides automatically once login completes.)
5. Add games to your **Priority Game List** (top-to-bottom order), or switch **Active Drop Campaigns** to **All Live** and click **+ Add to Priority**.
6. Right-click the system tray icon anytime to **Open Dashboard**, **Sync Now**, **Start / Pause Watching**, toggle **Start with Windows**, or **Quit PieDrops**.

## How PieDrops Uses Microsoft Edge
PieDrops uses your system's built-in **Microsoft Edge** as a quiet background worker rather than reverse-engineered pure-HTTP bots:
- **Why a browser is required:** Kick sits behind Cloudflare Bot Management / Turnstile (which blocks plain HTTP scripts), and Twitch regularly rotates internal GraphQL query hashes. Running a real Edge session keeps both platforms working reliably and lets you complete sign-in or verification prompts if needed.
- **Headless & out of your way:** Background watch workers run in Edge's headless mode (`--headless=new`, muted at the browser level) with no desktop window at all—so they never show in the Taskbar/Alt+Tab and never steal focus or interrupt fullscreen games. A visible Edge window only opens when you explicitly click **Sign In** or **Show Browser**, and you can close the Dashboard window anytime while PieDrops keeps running in the system tray.
- **Isolated & sleeps when idle:** PieDrops uses its own separate Edge profile (`%LOCALAPPDATA%\PieDrops\profiles`) so it never touches your personal Edge tabs, cookies, or history. When none of your priority games have active drops, the background Edge worker closes completely until the next check.

## Running 24/7 with PM2 (Windows Server)
1. Start the background daemon from the project folder:
   ```powershell
   pm2 start ecosystem.config.cjs
   ```
2. Open the dashboard UI anytime using **`Open Dashboard.bat`** (opens `http://127.0.0.1:47821` in Edge app mode).

## Packaging a Release
To build a clean Windows installer with no personal `data/` or browser profiles:
```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\package-release.ps1
```
This outputs `dist\PieDrops-Setup.exe` using a strict file allowlist, bundling `runtime\node.exe` and compiling `PieDrops.exe`.

## Development & Tests
Run the unit test suite:
```powershell
npm test
```
(Runs `node --test tests/*.test.js`.)

## Privacy & Code Signing Policy
- **Privacy:** PieDrops runs 100% locally on your PC and collects **no** analytics, telemetry, or personal data. Your settings and claim history stay in local `data/settings.json` and your Twitch/Kick browser sessions stay in `%LOCALAPPDATA%\PieDrops\profiles`. The only external services PieDrops connects to are Twitch, Kick, and GitHub Releases (for optional update checks).
- **Code Signing Policy:** Official Windows binaries (`PieDrops.exe` and `PieDrops-Setup.exe`) are built reproducibly on GitHub-hosted Windows runners via [`.github/workflows/release.yml`](.github/workflows/release.yml). Free open-source code signing is provided by [SignPath.io](https://about.signpath.io/), certificate by [SignPath Foundation](https://signpath.org/) (pending/upon approval).
  - **Team roles:** Maintainer, committer, reviewer, and release approver: `ImmortalPie`.
- **License:** Released under the [MIT License](LICENSE).

---
*Note: Built with AI assistance.*
