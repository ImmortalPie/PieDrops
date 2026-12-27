'use strict';

const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn, execFile } = require('child_process');
const { EventEmitter } = require('events');
const { findBrowserExecutable } = require('./browserFinder');
const { CDPClient } = require('./cdpClient');
const { getProfileDir } = require('./paths');
const { configureWorkerWindow } = require('./winWindow');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Patches Edge/Chromium's Default/Preferences so a prior forced termination
 * does not trigger the "Restore pages?" crash bubble on next launch.
 */
function markProfileCleanExit(profileDir) {
  if (!profileDir) return false;
  const prefsPath = path.join(profileDir, 'Default', 'Preferences');
  try {
    if (!fs.existsSync(prefsPath)) return false;
    const raw = fs.readFileSync(prefsPath, 'utf8');
    const prefs = JSON.parse(raw);
    if (!prefs || typeof prefs !== 'object') return false;
    if (!prefs.profile || typeof prefs.profile !== 'object') {
      prefs.profile = {};
    }
    prefs.profile.exit_type = 'Normal';
    prefs.profile.exited_cleanly = true;
    fs.writeFileSync(prefsPath, JSON.stringify(prefs), 'utf8');
    return true;
  } catch {
    return false;
  }
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = address && typeof address === 'object' ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

class TabHandle {
  constructor(cdp, targetId, sessionId) {
    this.cdp = cdp;
    this.targetId = targetId;
    this.sessionId = sessionId;
    this.networkListeners = new Set();
    this.pendingNetworkRequests = new Map();
    this._networkWired = false;
  }

  send(method, params = {}, timeoutMs = 20000) {
    return this.cdp.send(method, params, this.sessionId, timeoutMs);
  }

  async init() {
    await this.send('Page.enable');
    await this.send('Runtime.enable');
    await this.send('Network.enable');
    this._wireNetwork();
  }

  _wireNetwork() {
    if (this._networkWired) return;
    this._networkWired = true;

    this.cdp.on(`session:${this.sessionId}:Network.responseReceived`, (params) => {
      if (this.networkListeners.size === 0) return;
      const url = params?.response?.url || '';
      const status = params?.response?.status || 0;
      if (status < 200 || status >= 300) return;

      for (const listener of this.networkListeners) {
        if (listener.match(url)) {
          this.pendingNetworkRequests.set(params.requestId, { url, listener });
          break;
        }
      }
    });

    this.cdp.on(`session:${this.sessionId}:Network.loadingFinished`, async (params) => {
      const entry = this.pendingNetworkRequests.get(params.requestId);
      if (!entry) return;
      this.pendingNetworkRequests.delete(params.requestId);

      try {
        const bodyRes = await this.send(
          'Network.getResponseBody',
          { requestId: params.requestId },
          8000
        );
        if (!bodyRes?.body) return;
        const text = bodyRes.base64Encoded
          ? Buffer.from(bodyRes.body, 'base64').toString('utf8')
          : bodyRes.body;
        const json = JSON.parse(text);
        for (const listener of this.networkListeners) {
          if (listener.match(entry.url)) {
            listener.handler(json, entry.url);
          }
        }
      } catch {
        // Ignore non-JSON or evicted response bodies
      }
    });

    this.cdp.on(`session:${this.sessionId}:Network.loadingFailed`, (params) => {
      this.pendingNetworkRequests.delete(params.requestId);
    });
  }

  addNetworkJsonListener(matchFn, handler) {
    const entry = { match: matchFn, handler };
    this.networkListeners.add(entry);
    return () => {
      this.networkListeners.delete(entry);
    };
  }

  async navigate(url, waitMsAfterLoad = 2000, timeoutMs = 25000) {
    let loadResolver = null;
    const loadPromise = new Promise((resolve) => {
      loadResolver = resolve;
    });

    const onLoad = () => {
      if (loadResolver) loadResolver();
    };
    const eventName = `session:${this.sessionId}:Page.loadEventFired`;
    this.cdp.once(eventName, onLoad);

    const timer = setTimeout(() => {
      this.cdp.removeListener(eventName, onLoad);
      if (loadResolver) loadResolver();
    }, timeoutMs);

    try {
      await this.send('Page.navigate', { url }, timeoutMs);
      await loadPromise;
    } finally {
      clearTimeout(timer);
      this.cdp.removeListener(eventName, onLoad);
    }

    if (waitMsAfterLoad > 0) {
      await sleep(waitMsAfterLoad);
    }
  }

  async evaluate(expression, timeoutMs = 15000) {
    const res = await this.send(
      'Runtime.evaluate',
      {
        expression,
        awaitPromise: true,
        returnByValue: true,
      },
      timeoutMs
    );
    if (res?.exceptionDetails) {
      const desc =
        res.exceptionDetails.exception?.description ||
        res.exceptionDetails.text ||
        'JavaScript evaluation error';
      throw new Error(desc);
    }
    return res?.result?.value;
  }

  async getCurrentUrl() {
    return (await this.evaluate('window.location.href')) || '';
  }

  async getCookies(urls = []) {
    const res = await this.send('Network.getCookies', urls.length ? { urls } : {});
    return res.cookies || [];
  }

  async bringToFront() {
    await this.send('Page.bringToFront');
  }

  async setBlockedUrls(urls = []) {
    try {
      await this.send('Network.setBlockedURLs', { urls });
    } catch {
      // ignore if unsupported
    }
  }

  async captureScreenshot(quality = 55) {
    const res = await this.send(
      'Page.captureScreenshot',
      {
        format: 'jpeg',
        quality,
        fromSurface: true,
      },
      10000
    );
    return res.data || null;
  }
}

class BrowserSession extends EventEmitter {
  constructor(providerId, logger, options = {}) {
    super();
    this.providerId = providerId;
    this.logger = logger;
    this.muteAudio = options.muteAudio !== false;
    this.profileDir = getProfileDir(providerId);

    this.proc = null;
    this.cdp = null;
    this.debugPort = null;
    this.windowId = null;
    this.visible = false;
    this.watchTab = null;
    this._activeControlTargetId = null;
    this._closingTargetIds = new Map();
    this._controlQueue = Promise.resolve();
    this._starting = null;
  }

  isRunning() {
    return Boolean(this.cdp && this.cdp.connected);
  }

  async ensureStarted({ startVisible = false } = {}) {
    if (this.isRunning()) {
      await this.ensureTabs({ startVisible });
      if (startVisible && !this.visible) {
        await this.setVisible(true);
      }
      return;
    }

    if (this._starting) {
      await this._starting;
      await this.ensureTabs({ startVisible });
      if (startVisible && !this.visible) {
        await this.setVisible(true);
      }
      return;
    }

    this._starting = this._start({ startVisible });
    try {
      await this._starting;
    } finally {
      this._starting = null;
    }
  }

  async _createTarget(url = 'about:blank') {
    const background = !this.visible;
    try {
      return await this.cdp.send('Target.createTarget', { url, background });
    } catch {
      return await this.cdp.send('Target.createTarget', { url });
    }
  }

  async _applyWindowAppearance({ noActivate = null, hideFromTaskbar = null, setIcon = true } = {}) {
    if (process.platform !== 'win32') return;
    await configureWorkerWindow({
      pid: this.proc?.pid || 0,
      profileMarker: `PieDrops\\profiles\\${this.providerId}`,
      noActivate,
      hideFromTaskbar,
      setIcon,
    }).catch(() => {});
  }

  _markTargetClosing(targetId, ttlMs = 5000) {
    if (!targetId) return;
    this._closingTargetIds.set(targetId, Date.now() + ttlMs);
  }

  async _pruneExtraTabs(keepTargetIds = []) {
    if (!this.isRunning()) return;
    try {
      const now = Date.now();
      for (const [id, expiresAt] of this._closingTargetIds.entries()) {
        if (expiresAt <= now) this._closingTargetIds.delete(id);
      }

      const keep = new Set(keepTargetIds.filter(Boolean));
      if (this.watchTab?.targetId) keep.add(this.watchTab.targetId);
      if (this._activeControlTargetId) keep.add(this._activeControlTargetId);

      const targetsRes = await this.cdp.send('Target.getTargets', {}, undefined, 8000);
      const pages = (targetsRes.targetInfos || []).filter((t) => t.type === 'page');

      let closed = 0;
      for (const page of pages) {
        if (!keep.has(page.targetId) && !this._closingTargetIds.has(page.targetId)) {
          this._markTargetClosing(page.targetId);
          await this.cdp
            .send('Target.closeTarget', { targetId: page.targetId }, undefined, 4000)
            .catch(() => {});
          closed++;
        }
      }
      if (closed > 0) {
        this.logger.info(this.providerId, `Closed ${closed} stray/idle browser tab(s).`);
      }
    } catch {
      // ignore non-fatal pruning errors
    }
  }

  async ensureTabs({ startVisible = false } = {}) {
    if (!this.isRunning()) return;

    try {
      const targetsRes = await this.cdp.send('Target.getTargets', {}, undefined, 8000);
      const livePageIds = new Set(
        (targetsRes.targetInfos || [])
          .filter((t) => t.type === 'page')
          .map((t) => t.targetId)
      );

      const watchAlive = this.watchTab && livePageIds.has(this.watchTab.targetId);

      if (!watchAlive) {
        this.logger.info(this.providerId, 'Restoring closed browser worker tab...');

        let watchTargetId = null;
        for (const id of livePageIds) {
          if (id !== this._activeControlTargetId) {
            watchTargetId = id;
            break;
          }
        }
        if (!watchTargetId) {
          const created = await this._createTarget('about:blank');
          watchTargetId = created.targetId;
        }
        const attached = await this.cdp.send('Target.attachToTarget', {
          targetId: watchTargetId,
          flatten: true,
        });
        this.watchTab = new TabHandle(this.cdp, watchTargetId, attached.sessionId);
        await this.watchTab.init();

        try {
          const winInfo = await this.cdp.send('Browser.getWindowForTarget', {
            targetId: this.watchTab.targetId,
          });
          this.windowId = winInfo.windowId;
        } catch {
          this.windowId = null;
        }

        await this.setVisible(Boolean(startVisible || this.visible));
      }

      // Close any stray restored/accumulated tabs so only watchTab stays open in steady state
      await this._pruneExtraTabs();
    } catch (err) {
      this.logger.warn(
        this.providerId,
        `Browser worker became unresponsive (${err.message}). Restarting worker...`
      );
      await this.close();
      await this._start({ startVisible });
    }
  }

  /**
   * Opens a temporary control tab, executes fn(tab), and immediately closes the tab
   * in finally so its renderer process and memory are released back to Windows.
   */
  async withControlTab(fn) {
    const run = async () => {
      await this.ensureStarted({ startVisible: false });
      const created = await this._createTarget('about:blank');
      const targetId = created.targetId;
      this._activeControlTargetId = targetId;

      try {
        const attached = await this.cdp.send('Target.attachToTarget', {
          targetId,
          flatten: true,
        });
        const tab = new TabHandle(this.cdp, targetId, attached.sessionId);
        await tab.init();
        return await fn(tab);
      } finally {
        this._activeControlTargetId = null;
        if (this.isRunning()) {
          this._markTargetClosing(targetId);
          await this.cdp
            .send('Target.closeTarget', { targetId }, undefined, 5000)
            .catch(() => {});
          if (this.watchTab && this.visible) {
            await this.watchTab.bringToFront().catch(() => {});
          }
        }
      }
    };

    const next = this._controlQueue.then(run, run);
    this._controlQueue = next.catch(() => {});
    return next;
  }

  /**
   * Replaces watchTab with a fresh tab and closes the old one so long-running SPA
   * renderer memory leaks (e.g. 600 MB after hours of watching) are freed completely.
   */
  async recycleWatchTab() {
    await this.ensureStarted({ startVisible: false });
    const oldTargetId = this.watchTab?.targetId || null;

    const created = await this._createTarget('about:blank');
    const newTargetId = created.targetId;
    const attached = await this.cdp.send('Target.attachToTarget', {
      targetId: newTargetId,
      flatten: true,
    });
    const newTab = new TabHandle(this.cdp, newTargetId, attached.sessionId);
    await newTab.init();
    this.watchTab = newTab;

    if (oldTargetId && oldTargetId !== newTargetId) {
      this._markTargetClosing(oldTargetId);
      await this.cdp
        .send('Target.closeTarget', { targetId: oldTargetId }, undefined, 5000)
        .catch(() => {});
    }

    try {
      const winInfo = await this.cdp.send('Browser.getWindowForTarget', {
        targetId: newTargetId,
      });
      this.windowId = winInfo.windowId;
    } catch {
      // ignore
    }

    if (this.visible) {
      await this.watchTab.bringToFront().catch(() => {});
    }
    await this._pruneExtraTabs();
    return this.watchTab;
  }

  async _terminateStaleProfileProcesses() {
    if (process.platform !== 'win32') return;
    const marker = `PieDrops\\profiles\\${this.providerId}`;
    const psScript = [
      `$m = [regex]::Escape('${marker.replace(/'/g, "''")}');`,
      `$procs = Get-CimInstance Win32_Process -Filter "Name='msedge.exe' OR Name='chrome.exe' OR Name='brave.exe' OR Name='vivaldi.exe' OR Name='opera.exe'" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -and $_.CommandLine -match $m };`,
      `foreach ($p in $procs) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }`,
    ].join(' ');

    await new Promise((resolve) => {
      execFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', psScript],
        { windowsHide: true, timeout: 8000 },
        () => resolve()
      );
    });
  }

  async _start({ startVisible = false } = {}) {
    // Ensure no zombie worker process still holds this provider's profile lock
    // (otherwise launching Edge hands off an extra about:blank tab to the zombie and times out!)
    await this._terminateStaleProfileProcesses();
    await sleep(300);

    // Clear Edge's tab-restore session files (keeps Cookies & Local Storage 100% intact)
    try {
      fs.rmSync(path.join(this.profileDir, 'Default', 'Sessions'), {
        recursive: true,
        force: true,
      });
    } catch {
      // ignore if locked/missing
    }
    markProfileCleanExit(this.profileDir);

    const exePath = findBrowserExecutable();
    const port = await getFreePort();
    this.debugPort = port;

    const initialPos = startVisible ? '100,80' : '-2400,-2400';
    const initialSize = startVisible ? '1120,740' : '360,260';
    const disabledFeatures = [
      'msEdgeSidebarV2',
      'EdgeWorkspaces',
      'msEdgeShoppingAssist',
      'msEdgeDiscover',
      'msEdgeCollections',
      'msEdgeRewards',
      'msEdgeSearchIndexer',
      'msImplicitSignIn',
      'msAccountConsistency',
      'SpareRendererForSitePerProcess',
      'Translate',
      'OptimizationHints',
      'MediaRouter',
      'InterestFeedContentSuggestions',
      'AutofillServerCommunication',
    ].join(',');

    const args = [
      `--user-data-dir=${this.profileDir}`,
      `--remote-debugging-port=${port}`,
      '--remote-debugging-address=127.0.0.1',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-session-crashed-bubble',
      '--hide-crash-restore-bubble',
      '--disable-extensions',
      '--disable-component-extensions-with-background-pages',
      '--disable-default-apps',
      '--disable-sync',
      '--no-service-autorun',
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-domain-reliability',
      '--disable-client-side-phishing-detection',
      '--disable-breakpad',
      '--disable-crash-reporter',
      '--disable-speech-api',
      '--disable-notifications',
      '--disable-translate',
      '--disable-renderer-accessibility',
      '--disable-gpu-shader-disk-cache',
      '--disk-cache-size=1048576',
      '--media-cache-size=1048576',
      '--renderer-process-limit=2',
      `--disable-features=${disabledFeatures}`,
      '--autoplay-policy=no-user-gesture-required',
      '--disable-background-timer-throttling',
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      `--window-size=${initialSize}`,
      `--window-position=${initialPos}`,
      'about:blank',
    ];

    if (this.muteAudio) {
      args.push('--mute-audio');
    }

    this.logger.info(
      this.providerId,
      `Launching browser worker (${exePath.split('\\').pop()}) on local debug port ${port}...`
    );

    const proc = spawn(exePath, args, {
      detached: false,
      stdio: 'ignore',
      windowsHide: false,
    });
    this.proc = proc;
    this.visible = Boolean(startVisible);

    // Run background worker at BelowNormal priority so it never competes with server/game workloads
    try {
      if (proc.pid && os.constants?.priority?.PRIORITY_BELOW_NORMAL !== undefined) {
        os.setPriority(proc.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
      }
    } catch {
      // ignore if OS restricts priority changes
    }

    proc.on('exit', (code) => {
      if (this.proc === proc) {
        this.proc = null;
        // On Windows, msedge.exe can hand off to a browser process while CDP stays connected.
        // Only clean up session state if CDP is not connected and not mid-startup.
        if (!this._starting && (!this.cdp || !this.cdp.connected)) {
          this.logger.warn(this.providerId, `Browser worker exited (code ${code ?? 'unknown'}).`);
          this._cleanupState();
          this.emit('exit', code);
        }
      }
    });

    const versionInfo = await this._waitForDevTools(port, 15000);
    const cdp = new CDPClient(versionInfo.webSocketDebuggerUrl);
    await cdp.connect(15000);
    this.cdp = cdp;

    cdp.on('close', () => {
      if (this.cdp === cdp) {
        this._cleanupState();
        this.emit('disconnected');
      }
    });

    cdp.on('Target.detachedFromTarget', (params) => {
      if (this.watchTab && params?.sessionId === this.watchTab.sessionId) {
        this.watchTab = null;
      }
    });

    // Discover existing initial blank page target for the watch tab and close any restored stray tabs
    const targetsRes = await cdp.send('Target.getTargets');
    const pageTargets = (targetsRes.targetInfos || []).filter((t) => t.type === 'page');

    let watchTargetId;
    if (pageTargets.length > 0) {
      watchTargetId = pageTargets[0].targetId;
    } else {
      const created = await cdp.send('Target.createTarget', { url: 'about:blank' });
      watchTargetId = created.targetId;
    }

    const watchAttach = await cdp.send('Target.attachToTarget', {
      targetId: watchTargetId,
      flatten: true,
    });

    this.watchTab = new TabHandle(cdp, watchTargetId, watchAttach.sessionId);
    await this.watchTab.init();

    // Close any stray extra tabs Edge restored from a prior session (prevents zombie 150 MB renderers)
    await this._pruneExtraTabs([watchTargetId]);

    // Only bring watch tab to front when visibly shown; never steal focus in background mode
    if (startVisible) {
      await this.watchTab.bringToFront();
    }

    try {
      const winInfo = await cdp.send('Browser.getWindowForTarget', { targetId: watchTargetId });
      this.windowId = winInfo.windowId;
    } catch {
      this.windowId = null;
    }

    if (!startVisible) {
      await this.setVisible(false);
    } else {
      await this._applyWindowAppearance({ noActivate: false, hideFromTaskbar: false, setIcon: true });
    }

    this.logger.success(this.providerId, 'Browser worker ready (audio muted at browser level).');
  }

  async _waitForDevTools(port, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    const url = `http://127.0.0.1:${port}/json/version`;

    while (Date.now() < deadline) {
      try {
        const res = await fetch(url);
        if (res.ok) {
          const data = await res.json();
          if (data?.webSocketDebuggerUrl) {
            return data;
          }
        }
      } catch {
        // Still booting
      }
      await sleep(250);
    }

    throw new Error(`Timed out waiting for browser DevTools endpoint on port ${port}.`);
  }

  async setVisible(visible) {
    this.visible = Boolean(visible);
    if (!this.isRunning() || this.windowId === null) return;

    try {
      if (this.visible) {
        await this.cdp.send('Browser.setWindowBounds', {
          windowId: this.windowId,
          bounds: {
            windowState: 'normal',
            left: 110,
            top: 70,
            width: 1120,
            height: 740,
          },
        });
        await this._applyWindowAppearance({ noActivate: false, hideFromTaskbar: false, setIcon: true });
        await this.watchTab.bringToFront();
      } else {
        // Keep windowState normal but tiny and off-screen (and hidden from Taskbar/Alt+Tab via WS_EX_TOOLWINDOW)
        // so Chromium keeps visibilityState='visible' (guaranteed drop credit) without showing Edge on the taskbar.
        await this.cdp.send('Browser.setWindowBounds', {
          windowId: this.windowId,
          bounds: {
            windowState: 'normal',
            left: -2400,
            top: -2400,
            width: 360,
            height: 260,
          },
        });
        await this._applyWindowAppearance({ noActivate: true, hideFromTaskbar: true, setIcon: true });
      }
    } catch (err) {
      this.logger.warn(this.providerId, `Could not adjust browser window bounds: ${err.message}`);
    }
  }

  async close() {
    const proc = this.proc;
    const cdp = this.cdp;
    this._cleanupState();

    if (cdp) {
      try {
        await cdp.send('Browser.close', {}, undefined, 3000);
      } catch {
        // ignore
      }
      cdp.close();
    }

    if (proc && !proc.killed) {
      try {
        proc.kill();
      } catch {
        // ignore
      }
    }

    // Give Edge a moment to flush cookies and exit cleanly, then ensure no zombie
    // process remains holding this provider's profile lock.
    await sleep(1200);
    await this._terminateStaleProfileProcesses();
  }

  _cleanupState() {
    this.proc = null;
    this.cdp = null;
    this.windowId = null;
    this.watchTab = null;
    this._activeControlTargetId = null;
    this._closingTargetIds.clear();
  }
}

module.exports = { BrowserSession, TabHandle, sleep, markProfileCleanExit };
