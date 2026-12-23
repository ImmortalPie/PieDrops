'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Logger } = require('../src/core/logger');
const { Store } = require('../src/core/store');
const { Scheduler } = require('../src/core/scheduler');
const { KickProvider } = require('../src/providers/kickProvider');
const { DashboardServer } = require('../src/server/httpServer');

test('DashboardServer serves UI, state API, and priority game CRUD over 127.0.0.1', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-miner-http-'));
  const store = new Store(path.join(tmpDir, 'settings.json'));
  const logger = new Logger();
  const providers = new Map([
    ['kick', new KickProvider({ config: { enabled: false, comingSoon: true, displayName: 'Kick' }, logger })],
  ]);
  const scheduler = new Scheduler({ providers, store, logger });
  const server = new DashboardServer({ scheduler, providers, store, logger });

  const port = await server.start(0);
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.ok, true);
    assert.equal(health.app, 'pie-drops');

    const htmlRes = await fetch(`${baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.ok(html.includes('PieDrops'));

    const addRes = await fetch(`${baseUrl}/api/games`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Escape from Tarkov' }),
    });
    assert.equal(addRes.status, 200);
    const added = await addRes.json();
    assert.equal(added.game.name, 'Escape from Tarkov');

    const stateRes = await fetch(`${baseUrl}/api/state`);
    const snapshot = await stateRes.json();
    assert.equal(snapshot.settings.priorityGames.length, 1);
    assert.equal(snapshot.providers.kick.comingSoon, true);
  } finally {
    await server.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
