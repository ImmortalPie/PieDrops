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

## Quick Start (Installer or Portable Release)
1. **Installer:** Download and run **`PieDrops-Setup.exe`** (installs to `%LOCALAPPDATA%\Programs\PieDrops` and creates Start Menu/Desktop shortcuts), **or** unzip **`PieDrops-Portable.zip`** anywhere on Windows 10/11.
2. Double-click **`PieDrops.exe`** (or **`Start PieDrops.bat`** / **`Start PieDrops (Silent).vbs`**).
   - Portable builds include `runtime\node.exe`, so no separate Node.js install is required.
   - If running from source without `runtime\node.exe`, **Node.js 22+** is required.
3. The dark dashboard opens at `http://127.0.0.1:47821` and adds a purple **PieDrops** icon to your Windows system tray.
4. Click **Sign In to Twitch** and **Sign In to Kick** once per platform and sign in with your username/email & password in the Edge window that appears. (The window hides automatically once login completes.)
5. Add games to your **Priority Game List** (top-to-bottom order), or switch **Active Drop Campaigns** to **All Live** and click **+ Add to Priority**.
6. Right-click the system tray icon anytime to **Open Dashboard**, **Sync Now**, **Start / Pause Watching**, toggle **Start with Windows**, or **Quit PieDrops**.

## Running 24/7 with PM2 (Windows Server)
1. Start the background daemon from the project folder:
   ```powershell
   pm2 start ecosystem.config.cjs
   ```
2. Open the dashboard UI anytime using **`Open Dashboard.bat`** (opens `http://127.0.0.1:47821` in Edge app mode).

## Packaging a Clean Portable Release
To build a clean zip with no personal `data/` or browser profiles:
```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\package-release.ps1
```
This outputs `dist\PieDrops-Portable.zip` and `dist\PieDrops-Setup.exe` using a strict file allowlist, bundling `runtime\node.exe` and compiling `PieDrops.exe`.

## Development & Tests
Run the unit test suite:
```powershell
npm test
```
(Runs `node --test tests/*.test.js`.)

---
*Note: Built with AI assistance.*
