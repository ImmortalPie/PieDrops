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

test('Store keeps distinct daily drops with the same generic name across campaigns or benefit IDs', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-miner-store-daily-'));
  const filePath = path.join(tmpDir, 'settings.json');

  try {
    const store = new Store(filePath);
    store.mergeClaimedBacklog([
      {
        id: 'twitch-benefit-day1-drop3',
        provider: 'twitch',
        gameName: 'Escape from Tarkov',
        campaignName: 'Winter Drops 26/27 day 1',
        dropName: 'Drop 3',
        claimedAt: '2026-12-27T18:02:00.000Z',
      },
      {
        id: 'twitch-benefit-day2-drop3',
        provider: 'twitch',
        gameName: 'Escape from Tarkov',
        campaignName: 'Winter Drops 26/27 day 2',
        dropName: 'Drop 3',
        claimedAt: '2026-12-28T18:05:00.000Z',
      },
      {
        id: 'twitch-benefit-day3-campA-drop1',
        provider: 'twitch',
        gameName: 'Escape from Tarkov',
        campaignName: 'Winter Drops 26/27 day 3',
        dropName: 'Drop 1',
        claimedAt: '2026-12-29T16:01:00.000Z',
      },
      {
        id: 'twitch-benefit-day3-campB-drop1',
        provider: 'twitch',
        gameName: 'Escape from Tarkov',
        campaignName: 'Winter Drops 26/27 day 3',
        dropName: 'Drop 1',
        claimedAt: '2026-12-29T16:02:00.000Z',
      },
    ]);

    assert.equal(store.getSnapshot().claimedHistory.length, 4);

    // Synthetic auto-claim followed by canonical backlog entry within 30m should merge and upgrade ID
    store.recordClaimedDrop({
      provider: 'twitch',
      gameName: 'Escape from Tarkov',
      campaignName: 'Winter Drops 26/27 day 3',
      dropName: 'Drop 2',
      claimedAt: '2026-12-29T17:02:00.000Z',
    });
    store.mergeClaimedBacklog([
      {
        id: 'twitch-benefit-day3-drop2',
        provider: 'twitch',
        gameName: 'Escape from Tarkov',
        campaignName: 'Winter Drops 26/27 day 3',
        dropName: 'Drop 2',
        claimedAt: '2026-12-29T17:01:00.000Z',
      },
    ]);

    const history = store.getSnapshot().claimedHistory;
    assert.equal(history.length, 5);
    assert.ok(history.some((c) => c.id === 'twitch-benefit-day3-drop2'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Store upgrades generic drop names and fills imageUrl from claimed backlog, and recovers from corrupt JSON via .bak', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-miner-store-enrich-'));
  const filePath = path.join(tmpDir, 'settings.json');

  try {
    const store = new Store(filePath);
    store.addGame('Escape from Tarkov');
    store.recordClaimedDrop({
      id: 'twitch-ben-1',
      provider: 'twitch',
      gameName: 'Escape from Tarkov',
      campaignName: 'Winter Drops 26/27 day 5',
      dropName: 'Drop 1',
      claimedAt: '2026-12-31T16:05:00.000Z',
    });

    store.mergeClaimedBacklog([
      {
        id: 'twitch-ben-1',
        provider: 'twitch',
        gameName: 'Escape from Tarkov',
        campaignName: 'Winter Drops 26/27 day 5',
        dropName: 'Common',
        imageUrl: 'https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/common.png',
        claimedAt: '2026-12-31T16:05:00.000Z',
      },
    ]);

    const item = store.getSnapshot().claimedHistory.find((c) => c.id === 'twitch-ben-1');
    assert.equal(item.dropName, 'Common');
    assert.equal(item.imageUrl, 'https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/common.png');

    // Corrupt settings.json and ensure Store recovers priorityGames from settings.json.bak
    fs.writeFileSync(filePath, '{ broken json', 'utf8');
    const recovered = new Store(filePath);
    assert.equal(recovered.getSnapshot().priorityGames.length, 1);
    assert.equal(recovered.getSnapshot().priorityGames[0].name, 'Escape from Tarkov');
    const files = fs.readdirSync(tmpDir);
    assert.ok(files.some((f) => f.startsWith('settings.json.corrupt-')));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('migrateLegacySettingsFile copies legacy settings once without overwriting existing target', () => {
  const { migrateLegacySettingsFile } = require('../src/core/paths');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-miner-mig-settings-'));
  try {
    const legacyPath = path.join(tmpDir, 'legacy', 'settings.json');
    const targetPath = path.join(tmpDir, 'appdata', 'settings.json');
    fs.mkdirSync(path.dirname(legacyPath), { recursive: true });
    fs.writeFileSync(legacyPath, JSON.stringify({ priorityGames: [{ id: 'g1', name: 'Rust' }] }), 'utf8');

    assert.equal(migrateLegacySettingsFile(targetPath, legacyPath), true);
    assert.equal(fs.existsSync(targetPath), true);
    assert.equal(JSON.parse(fs.readFileSync(targetPath, 'utf8')).priorityGames[0].name, 'Rust');

    // Existing target should never be overwritten
    fs.writeFileSync(targetPath, JSON.stringify({ priorityGames: [{ id: 'g2', name: 'Tarkov' }] }), 'utf8');
    assert.equal(migrateLegacySettingsFile(targetPath, legacyPath), false);
    assert.equal(JSON.parse(fs.readFileSync(targetPath, 'utf8')).priorityGames[0].name, 'Tarkov');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
