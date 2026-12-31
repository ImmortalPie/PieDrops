'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { Logger } = require('./core/logger');
const { Store } = require('./core/store');
const { Scheduler } = require('./core/scheduler');
const { findBrowserExecutable } = require('./core/browserFinder');
const { markProfileCleanExit } = require('./core/browserSession');
const {
  getDashboardProfileDir,
  migrateLegacyRuntimeDir,
  migrateLegacySettingsFile,
  SCRIPTS_DIR,
  SETTINGS_PATH,
} = require('./core/paths');
const { UpdateChecker } = require('./core/updater');
const { createProviders } = require('./providers/registry');
const { DashboardServer } = require('./server/httpServer');

const args = new Set(process.argv.slice(2));
const noUi = args.has('--no-ui');
const noTray = args.has('--no-tray');
const isAutoStartup = args.has('--startup');

function openDashboardWindow(url, logger) {
  try {
    const exePath = findBrowserExecutable();
    const profileDir = getDashboardProfileDir();
    markProfileCleanExit(profileDir);
    const child = spawn(
      exePath,
      [
        `--app=${url}`,
        `--user-data-dir=${profileDir}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-session-crashed-bubble',
        '--hide-crash-restore-bubble',
        '--window-size=1180,780',
      ],
      {
        detached: true,
        stdio: 'ignore',
      }
    );
    child.unref();
  } catch (err) {
    logger?.warn('app', `Could not auto-open dashboard window (${err.message}). Open ${url} in your browser.`);
  }
}

function startSystemTray(port, logger) {
  if (process.platform !== 'win32' || noTray) return null;
  const trayScript = path.join(SCRIPTS_DIR, 'tray.ps1');
  if (!fs.existsSync(trayScript)) return null;

  try {
    const psArgs = [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-WindowStyle',
      'Hidden',
      '-File',
      trayScript,
      '-Port',
      String(port),
    ];
    if (process.env.pm_id !== undefined) {
      psArgs.push('-Pm2Name', process.env.name || 'pie-drops');
    }
    const proc = spawn('powershell.exe', psArgs, {
      detached: false,
      stdio: 'ignore',
      windowsHide: true,
    });
    proc.on('error', () => {
      // Tray helper is optional
    });
    return proc;
  } catch (err) {
    logger?.warn('tray', `Could not launch system tray icon: ${err.message}`);
    return null;
  }
}

async function isAlreadyRunning(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`);
    if (!res.ok) return false;
    const data = await res.json();
    return data?.app === 'pie-drops' || data?.app === 'drops-miner';
  } catch {
    return false;
  }
}

function readStartupPrefsReadOnly(filePath = SETTINGS_PATH) {
  try {
    if (!fs.existsSync(filePath)) return {};
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

async function main() {
  migrateLegacyRuntimeDir();
  migrateLegacySettingsFile();
  const logger = new Logger();

  // Check if PieDrops is already running BEFORE instantiating Store (never touch settings.json from a second launch)
  const preflight = readStartupPrefsReadOnly();
  const preflightPort = Number(
    process.env.PIEDROPS_PORT || process.env.DROPS_MINER_PORT || preflight.port || 47821
  );
  const preflightSuppressUi = isAutoStartup && preflight.startMinimizedToTray !== false;
  if (await isAlreadyRunning(preflightPort)) {
    const runningUrl = `http://127.0.0.1:${preflightPort}`;
    logger.info('app', `PieDrops is already running at ${runningUrl}. Opening dashboard...`);
    if (!noUi && !preflightSuppressUi) {
      openDashboardWindow(runningUrl, logger);
    }
    return;
  }

  const store = new Store();
  const settings = store.getSnapshot();
  const port = Number(process.env.PIEDROPS_PORT || process.env.DROPS_MINER_PORT || settings.port || 47821);
  const suppressStartupUi = isAutoStartup && settings.startMinimizedToTray !== false;

  const providers = createProviders({ logger });
  const scheduler = new Scheduler({ providers, store, logger });
  const updater = new UpdateChecker();

  let shuttingDown = false;
  let trayProc = null;
  let updateTimer = null;

  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('app', 'Shutting down PieDrops cleanly...');
    if (updateTimer) {
      clearTimeout(updateTimer);
      updateTimer = null;
    }
    if (trayProc && !trayProc.killed) {
      try {
        trayProc.kill();
      } catch {
        // ignore
      }
    }
    await scheduler.shutdown();
    await server.stop();
    process.exit(0);
  };

  const server = new DashboardServer({
    scheduler,
    providers,
    store,
    logger,
    updater,
    onShutdown: shutdown,
  });

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  // Graceful shutdown when managed by PM2 on Windows (shutdown_with_message: true)
  process.on('message', (msg) => {
    if (msg === 'shutdown') {
      shutdown();
    }
  });

  const boundPort = await server.start(port);
  const liveUrl = `http://127.0.0.1:${boundPort}`;
  logger.success('app', `PieDrops dashboard running at ${liveUrl}`);

  trayProc = startSystemTray(boundPort, logger);

  if (!noUi && settings.openDashboardOnStart !== false && !suppressStartupUi) {
    openDashboardWindow(liveUrl, logger);
  }

  if (settings.autoStartWatching) {
    scheduler.start();
  }

  if (settings.checkForUpdatesOnStart !== false) {
    updateTimer = setTimeout(() => {
      updater
        .checkForUpdates()
        .then((res) => {
          server._onStateChange();
          if (res?.updateAvailable) {
            logger.info('updater', `Update available: v${res.latestVersion} (${res.releaseUrl})`);
          }
        })
        .catch(() => {});
    }, 10000);
    updateTimer.unref();
  }
}

main().catch((err) => {
  console.error('[FATAL] PieDrops failed to start:', err);
  process.exit(1);
});
