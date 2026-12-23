'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Store } = require('../src/core/store');

test('Store persists priority games, reordering, settings, and deduplicated claims', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-miner-store-'));
  const filePath = path.join(tmpDir, 'settings.json');

  try {
    const store = new Store(filePath);
    const g1 = store.addGame('Rust');
    const g2 = store.addGame('Overwatch 2');
    const g3 = store.addGame('rust'); // duplicate case-insensitive

    assert.equal(g3.id, g1.id);
    assert.equal(store.getSnapshot().priorityGames.length, 2);

    store.reorderGames([g2.id, g1.id]);
    assert.deepEqual(
      store.getSnapshot().priorityGames.map((g) => g.name),
      ['Overwatch 2', 'Rust']
    );

    store.updateSettings({ autoClaim: false, checkIntervalSeconds: 240 });
    const rec1 = store.recordClaimedDrop({
      provider: 'twitch',
      gameName: 'Rust',
      campaignName: 'Round 1',
      dropName: 'AK Skin',
    });
    const recDup = store.recordClaimedDrop({
      provider: 'twitch',
      gameName: 'Rust',
      campaignName: 'Round 1',
      dropName: 'AK Skin',
    });
    assert.ok(rec1);
    assert.equal(recDup, null);

    // Reload from disk to verify persistence
    const reloaded = new Store(filePath).getSnapshot();
    assert.equal(reloaded.autoClaim, false);
    assert.equal(reloaded.checkIntervalSeconds, 240);
    assert.equal(reloaded.claimedHistory.length, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
