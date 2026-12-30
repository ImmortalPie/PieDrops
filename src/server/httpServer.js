'use strict';

const fs = require('fs');
const http = require('http');
const path = require('path');
const { PUBLIC_DIR, PROVIDERS_CONFIG_PATH } = require('../core/paths');
const { getStartWithWindows, setStartWithWindows } = require('../core/startup');
const { openInDefaultBrowser } = require('../core/browserFinder');
const { GameSearchService } = require('../core/gameSearch');
const { UpdateChecker } = require('../core/updater');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function readJsonBody(req, maxBytes = 256 * 1024) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > maxBytes) {
        reject(new Error('Request body too large.'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!raw.trim()) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON payload.'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

class DashboardServer {
  constructor({ scheduler, providers, store, logger, updater, onShutdown }) {
    this.scheduler = scheduler;
    this.providers = providers;
    this.store = store;
    this.logger = logger;
    this.updater = updater || new UpdateChecker();
    this.onShutdown = onShutdown;

    this.server = null;
    this.boundPort = 47821;
    this.sseClients = new Set();
    this.gameSearch = new GameSearchService({ providers });

    this._onStateChange = () => this.broadcast('state', this._buildFullState());
    this._onLog = (entry) => this.broadcast('log', entry);
  }

  _buildFullState() {
    return {
      ...this.scheduler.getStateSnapshot(),
      appVersion: this.updater.currentVersion,
      updateStatus: this.updater.getSnapshot(),
      startWithWindows: getStartWithWindows(),
      providersConfigPath: PROVIDERS_CONFIG_PATH,
    };
  }

  broadcast(event, data) {
    if (this.sseClients.size === 0) return;
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of this.sseClients) {
      try {
        res.write(payload);
      } catch {
        this.sseClients.delete(res);
      }
    }
  }

  async start(port = 47821) {
    this.scheduler.on('state', this._onStateChange);
    this.store.on('change', this._onStateChange);
    this.logger.on('log', this._onLog);

    this.server = http.createServer((req, res) => {
      this._handleRequest(req, res).catch((err) => {
        sendJson(res, 500, { error: err.message || 'Internal server error' });
      });
    });

    await new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(port, '127.0.0.1', () => {
        this.server.removeListener('error', reject);
        resolve();
      });
    });

    const address = this.server.address();
    this.boundPort = typeof address === 'object' && address ? address.port : port;
    return this.boundPort;
  }

  async stop() {
    this.scheduler.removeListener('state', this._onStateChange);
    this.store.removeListener('change', this._onStateChange);
    this.logger.removeListener('log', this._onLog);

    for (const res of this.sseClients) {
      try {
        res.end();
      } catch {
        // ignore
      }
    }
    this.sseClients.clear();

    if (this.server) {
      await new Promise((resolve) => this.server.close(resolve));
      this.server = null;
    }
  }

  async _handleRequest(req, res) {
    const parsedUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = parsedUrl.pathname;
    const method = (req.method || 'GET').toUpperCase();

    if (pathname.startsWith('/api/')) {
      return this._handleApi(method, pathname, parsedUrl, req, res);
    }

    return this._serveStatic(pathname, res);
  }

  async _handleApi(method, pathname, parsedUrl, req, res) {
    // Health / ping
    if (method === 'GET' && pathname === '/api/health') {
      return sendJson(res, 200, { ok: true, app: 'pie-drops' });
    }

    // Full state snapshot + recent logs
    if (method === 'GET' && pathname === '/api/state') {
      return sendJson(res, 200, {
        ...this._buildFullState(),
        logs: this.logger.getRecent(150),
      });
    }

    // Live SSE event stream
    if (method === 'GET' && pathname === '/api/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      res.write(`event: state\ndata: ${JSON.stringify(this._buildFullState())}\n\n`);
      this.sseClients.add(res);

      const keepAlive = setInterval(() => {
        try {
          res.write(': ping\n\n');
        } catch {
          clearInterval(keepAlive);
          this.sseClients.delete(res);
        }
      }, 25000);

      req.on('close', () => {
        clearInterval(keepAlive);
        this.sseClients.delete(res);
      });
      return;
    }

    // Scheduler controls
    if (method === 'POST' && pathname === '/api/scheduler/start') {
      this.scheduler.start();
      return sendJson(res, 200, { ok: true, state: this._buildFullState() });
    }
    if (method === 'POST' && pathname === '/api/scheduler/pause') {
      await this.scheduler.pause();
      return sendJson(res, 200, { ok: true, state: this._buildFullState() });
    }
    if (method === 'POST' && pathname === '/api/scheduler/refresh') {
      const body = await readJsonBody(req);
      this.scheduler.triggerRefresh(body.providerId || null);
      return sendJson(res, 200, { ok: true });
    }

    // Provider actions: /api/providers/:id/(login|browser-visibility|preview)
    const providerMatch = pathname.match(/^\/api\/providers\/([a-z0-9_-]+)\/([a-z-]+)$/i);
    if (providerMatch) {
      const [, providerId, action] = providerMatch;
      const provider = this.providers.get(providerId);
      if (!provider) {
        return sendJson(res, 404, { error: `Unknown provider: ${providerId}` });
      }

      if (method === 'POST' && action === 'login') {
        const body = await readJsonBody(req);
        if (body.mode === 'external') {
          const loginUrl = provider.config?.urls?.login || provider.config?.urls?.home;
          if (!loginUrl) {
            return sendJson(res, 400, { error: 'No login URL configured for provider.' });
          }
          openInDefaultBrowser(loginUrl);
          this.logger.info(providerId, `Opened ${provider.displayName} sign-in in default browser.`);
          return sendJson(res, 200, { ok: true, mode: 'external', url: loginUrl });
        }
        await provider.openLogin();
        this._onStateChange();
        return sendJson(res, 200, { ok: true, mode: 'embedded' });
      }

      if (method === 'POST' && action === 'import-token') {
        const body = await readJsonBody(req);
        try {
          const status = await provider.importSessionToken(body.token);
          this._onStateChange();
          if (status.loggedIn) {
            this.scheduler.triggerRefresh(providerId);
          }
          return sendJson(res, 200, { ok: true, ...status });
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
      }

      if (method === 'POST' && action === 'browser-visibility') {
        const body = await readJsonBody(req);
        const visible = await provider.setBrowserVisible(Boolean(body.visible));
        this._onStateChange();
        return sendJson(res, 200, { ok: true, visible });
      }

      if (method === 'GET' && action === 'preview') {
        const base64 = await provider.capturePreview();
        if (!base64) {
          return sendJson(res, 200, { available: false, image: null });
        }
        return sendJson(res, 200, {
          available: true,
          image: `data:image/jpeg;base64,${base64}`,
          capturedAt: new Date().toISOString(),
        });
      }
    }

    // Game autocomplete search
    if (method === 'GET' && pathname === '/api/games/search') {
      const q = (parsedUrl.searchParams.get('q') || '').trim();
      if (q.length < 2) {
        return sendJson(res, 200, { results: [] });
      }
      const results = await this.gameSearch.search(q, 10);
      return sendJson(res, 200, { results });
    }

    // Priority Games CRUD
    if (method === 'POST' && pathname === '/api/games') {
      const body = await readJsonBody(req);
      try {
        const game = this.store.addGame(body);
        this.logger.info('games', `Added "${game.name}" to priority list.`);
        if (this.scheduler.running) {
          this.scheduler.triggerRefresh();
        }
        return sendJson(res, 200, { ok: true, game });
      } catch (err) {
        return sendJson(res, 400, { error: err.message });
      }
    }

    if (method === 'POST' && pathname === '/api/games/reorder') {
      const body = await readJsonBody(req);
      try {
        const priorityGames = this.store.reorderGames(body.orderedIds);
        return sendJson(res, 200, { ok: true, priorityGames });
      } catch (err) {
        return sendJson(res, 400, { error: err.message });
      }
    }

    const gameMatch = pathname.match(/^\/api\/games\/([^/]+)$/);
    if (gameMatch) {
      const gameId = decodeURIComponent(gameMatch[1]);
      if (method === 'PATCH') {
        const body = await readJsonBody(req);
        try {
          const game = this.store.updateGame(gameId, body);
          return sendJson(res, 200, { ok: true, game });
        } catch (err) {
          return sendJson(res, 404, { error: err.message });
        }
      }
      if (method === 'DELETE') {
        const removed = this.store.removeGame(gameId);
        return sendJson(res, removed ? 200 : 404, { ok: removed });
      }
    }

    // Claimed history clear
    if (method === 'DELETE' && pathname === '/api/claimed') {
      this.store.clearClaimedHistory();
      return sendJson(res, 200, { ok: true });
    }

    // Settings
    if (method === 'PATCH' && pathname === '/api/settings') {
      const body = await readJsonBody(req);
      if (body.startWithWindows !== undefined) {
        setStartWithWindows(Boolean(body.startWithWindows));
      }
      const settings = this.store.updateSettings(body);
      this.logger.info('settings', 'Updated PieDrops settings.');
      return sendJson(res, 200, {
        ok: true,
        settings,
        startWithWindows: getStartWithWindows(),
      });
    }

    // Update check & 1-click install
    if (method === 'POST' && pathname === '/api/updates/check') {
      const result = await this.updater.checkForUpdates({ force: true });
      this._onStateChange();
      return sendJson(res, 200, { ok: true, ...result });
    }

    if (method === 'POST' && pathname === '/api/updates/install') {
      try {
        this.logger.info('updater', 'Starting automatic PieDrops update...');
        const result = await this.updater.installUpdate({
          port: this.boundPort || 47821,
          onProgress: () => this._onStateChange(),
        });
        this._onStateChange();
        this.logger.success(
          'updater',
          `Downloaded PieDrops v${result.latestVersion}. Restarting to apply update...`
        );
        sendJson(res, 200, result);
        if (typeof this.onShutdown === 'function') {
          setTimeout(() => this.onShutdown(), 300);
        }
        return;
      } catch (err) {
        this._onStateChange();
        this.logger.warn('updater', `Automatic update failed: ${err.message}`);
        return sendJson(res, 400, { error: err.message });
      }
    }

    // Graceful shutdown
    if (method === 'POST' && pathname === '/api/app/shutdown') {
      sendJson(res, 200, { ok: true });
      if (typeof this.onShutdown === 'function') {
        setTimeout(() => this.onShutdown(), 150);
      }
      return;
    }

    return sendJson(res, 404, { error: 'Not found' });
  }

  _serveStatic(pathname, res) {
    const cleanRel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const resolved = path.resolve(PUBLIC_DIR, cleanRel);

    if (!resolved.startsWith(PUBLIC_DIR)) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }

    if (!fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }

    const ext = path.extname(resolved).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    fs.createReadStream(resolved).pipe(res);
  }
}

module.exports = { DashboardServer };
