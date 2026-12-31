'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  normalizeTimeBasedDrop,
  selectPriorityTargets,
  applyClaimedBenefitsToCampaigns,
  preserveCampaignDetails,
} = require('../src/providers/twitchParser');
const { TwitchProvider, detectStreamGameSwitch } = require('../src/providers/twitchProvider');
const { parseKickCampaignsPayload, selectKickPriorityTargets } = require('../src/providers/kickParser');
const { Scheduler } = require('../src/core/scheduler');
const { GameSearchService } = require('../src/core/gameSearch');
const { buildStartupCommand } = require('../src/core/startup');
const { buildWorkerWindowScript } = require('../src/core/winWindow');
const {
  sanitizeHeadlessUserAgent,
  buildUserAgentOverride,
  buildBrowserLaunchArgs,
} = require('../src/core/browserSession');
const { Logger } = require('../src/core/logger');
const { Store } = require('../src/core/store');

test('0-minute drops are flagged isTimeBased: false and not clamped to 1m', () => {
  const twitchZero = normalizeTimeBasedDrop({
    id: 'tz-1',
    name: 'Event Badge',
    requiredMinutesWatched: 0,
    self: { currentMinutesWatched: 0, isClaimed: false },
  });
  assert.equal(twitchZero.requiredMinutes, 0);
  assert.equal(twitchZero.isTimeBased, false);
  assert.equal(twitchZero.currentMinutes, 0);
  assert.equal(twitchZero.canClaim, false);

  const twitchTargets = selectPriorityTargets(
    [
      {
        id: 'c-zero',
        name: 'Zero Camp',
        gameName: 'Rust',
        isActive: true,
        completed: false,
        drops: [twitchZero],
      },
    ],
    [{ id: 'g1', name: 'Rust', enabled: true, providers: { twitch: true, kick: true } }]
  );
  assert.equal(twitchTargets.length, 0);

  const futureEnd = new Date(Date.now() + 86_400_000).toISOString();
  const pastStart = new Date(Date.now() - 3_600_000).toISOString();
  const kickParsed = parseKickCampaignsPayload(
    {
      data: [
        {
          id: 'kc-zero',
          name: 'Kick Event',
          status: 'active',
          starts_at: pastStart,
          ends_at: futureEnd,
          category: { id: 1, name: 'Rust', slug: 'rust' },
          rewards: [{ id: 'r0', name: 'Zero Reward', required_units: 0 }],
        },
        {
          id: 'kc-60',
          name: 'Kick 60m',
          status: 'active',
          starts_at: pastStart,
          ends_at: futureEnd,
          category: { id: 1, name: 'Rust', slug: 'rust' },
          rewards: [{ id: 'r60', name: '60m Reward', required_units: 60 }],
        },
      ],
    },
    { data: [{ reward_id: 'r60', progress_units: 15, status: 'in_progress' }] }
  );

  assert.equal(kickParsed[0].drops[0].requiredMinutes, 0);
  assert.equal(kickParsed[0].drops[0].isTimeBased, false);
  assert.equal(kickParsed[1].drops[0].requiredMinutes, 60);
  assert.equal(kickParsed[1].drops[0].currentMinutes, 15);
  assert.equal(kickParsed[1].drops[0].percent, 25);

  const kickTargets = selectKickPriorityTargets(kickParsed, [
    { id: 'g1', name: 'Rust', enabled: true, providers: { twitch: true, kick: true } },
  ]);
  assert.equal(kickTargets.length, 1);
  assert.equal(kickTargets[0].campaign.id, 'kc-60');
});

test('Scheduler.checkProgressStall detects 10m stall and applies 30m channel cooldown', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-miner-sched-'));
  try {
    const store = new Store(path.join(tmpDir, 'settings.json'));
    const logger = new Logger();
    const scheduler = new Scheduler({ providers: new Map(), store, logger });

    const provider = {
      id: 'twitch',
      campaigns: [
        {
          id: 'camp-1',
          drops: [{ id: 'd1', isTimeBased: true, isClaimed: false, canClaim: false, currentMinutes: 10 }],
        },
      ],
    };
    const current = { campaignId: 'camp-1', channelLogin: 'stalled_streamer' };

    const t0 = 1_000_000;
    assert.equal(scheduler.checkProgressStall(provider, current, t0).stalled, false);
    assert.equal(scheduler.checkProgressStall(provider, current, t0 + 5 * 60_000).stalled, false);

    // 10+ minutes with 0 minutes gained -> stalled
    const stalled = scheduler.checkProgressStall(provider, current, t0 + 10 * 60_000 + 1000);
    assert.equal(stalled.stalled, true);

    scheduler.addChannelCooldown('twitch', 'camp-1', 'stalled_streamer', 30 * 60_000, t0);
    assert.deepEqual(
      scheduler.getCooldownExclusions('twitch', 'camp-1', t0 + 10 * 60_000),
      ['stalled_streamer']
    );
    assert.deepEqual(
      scheduler.getCooldownExclusions('twitch', 'camp-1', t0 + 31 * 60_000),
      []
    );

    scheduler.addCampaignCooldown('twitch', 'camp-1', 60 * 60_000, t0);
    assert.equal(scheduler.isCampaignOnCooldown('twitch', 'camp-1', t0 + 30 * 60_000), true);
    assert.equal(scheduler.isCampaignOnCooldown('twitch', 'camp-1', t0 + 61 * 60_000), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TwitchProvider.seedClaimedHistory marks old claimed drops completed beyond latest 20', () => {
  const provider = new TwitchProvider({
    config: { id: 'twitch', displayName: 'Twitch', enabled: true, urls: {}, player: {} },
    logger: new Logger(),
  });
  provider.seedClaimedHistory([
    {
      id: 'twitch-benefit-old-1',
      provider: 'twitch',
      claimedAt: '2026-12-08T20:15:00.948Z',
    },
    {
      id: 'claim-123',
      provider: 'kick',
      claimedAt: '2026-12-20T15:17:39.092Z',
    },
  ]);

  const campaignMap = new Map([
    [
      'camp-ow',
      {
        id: 'camp-ow',
        startAt: '2026-12-08T19:00:00Z',
        drops: [
          {
            id: 'd1',
            benefitIds: ['benefit-old-1'],
            requiredMinutes: 60,
            currentMinutes: 0,
            percent: 0,
            isClaimed: false,
            canClaim: false,
          },
        ],
      },
    ],
  ]);

  applyClaimedBenefitsToCampaigns(campaignMap, provider.claimedBenefitsMap);
  assert.equal(campaignMap.get('camp-ow').drops[0].isClaimed, true);
  assert.equal(campaignMap.get('camp-ow').completed, true);
});

test('GameSearchService merges local campaigns with live GQL search and falls back when offline', async () => {
  const providers = new Map([
    [
      'twitch',
      {
        config: { gql: { searchUrl: 'https://gql.twitch.tv/gql' } },
        campaigns: [{ gameName: 'Rust', boxArtURL: 'https://img/rust.jpg' }],
      },
    ],
  ]);

  let fetchCalls = 0;
  const service = new GameSearchService({
    providers,
    fetchImpl: async () => {
      fetchCalls += 1;
      return {
        ok: true,
        json: async () => ({
          data: {
            searchCategories: {
              edges: [
                { node: { displayName: 'Rust', boxArtURL: 'https://img/rust2.jpg' } },
                { node: { displayName: 'RuneScape', boxArtURL: 'https://img/rs.jpg' } },
              ],
            },
          },
        }),
      };
    },
  });

  const res1 = await service.search('ru');
  assert.equal(res1[0].name, 'Rust');
  assert.equal(res1[0].hasLiveDrops, true);
  assert.equal(res1[1].name, 'RuneScape');
  assert.equal(res1[1].hasLiveDrops, false);
  assert.equal(fetchCalls, 1);

  // Cached hit should not call fetch again
  await service.search('ru');
  assert.equal(fetchCalls, 1);

  // Offline fallback still returns local campaign match
  const offlineService = new GameSearchService({
    providers,
    fetchImpl: async () => {
      throw new Error('offline');
    },
  });
  const offlineRes = await offlineService.search('rust');
  assert.equal(offlineRes.length, 1);
  assert.equal(offlineRes[0].name, 'Rust');
});

test('buildStartupCommand prefers PieDrops.exe when present and falls back to VBS with --startup', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pie-drops-startup-'));
  try {
    const vbsCmd = buildStartupCommand(tmpDir);
    assert.ok(vbsCmd.startsWith('wscript.exe "'));
    assert.ok(vbsCmd.endsWith('Start PieDrops (Silent).vbs" --startup'));

    fs.writeFileSync(path.join(tmpDir, 'PieDrops.exe'), '');
    const exeCmd = buildStartupCommand(tmpDir);
    assert.equal(exeCmd, `"${path.join(tmpDir, 'PieDrops.exe')}" --startup`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('applyClaimedBenefitsToCampaigns infers earlier claimed tiers when higher tier is claimed and campaign is not in progress', () => {
  const claimedBenefitsMap = new Map([
    ['ben-60', Date.parse('2026-12-08T09:01:50Z')],
    ['ben-120', Date.parse('2026-12-08T10:01:47Z')],
  ]);

  const campaignMap = new Map([
    [
      'camp-gf4',
      {
        id: 'camp-gf4',
        startAt: '2026-11-29T10:00:00Z',
        inProgress: false,
        drops: [
          {
            id: 'd-30',
            benefitIds: ['ben-30-aged-out'],
            isTimeBased: true,
            requiredMinutes: 30,
            currentMinutes: 0,
            percent: 0,
            isClaimed: false,
            canClaim: false,
            startAt: '2026-11-29T10:00:00Z',
          },
          {
            id: 'd-60',
            benefitIds: ['ben-60'],
            isTimeBased: true,
            requiredMinutes: 60,
            currentMinutes: 0,
            percent: 0,
            isClaimed: false,
            canClaim: false,
            startAt: '2026-11-29T10:00:00Z',
          },
          {
            id: 'd-120',
            benefitIds: ['ben-120'],
            isTimeBased: true,
            requiredMinutes: 120,
            currentMinutes: 0,
            percent: 0,
            isClaimed: false,
            canClaim: false,
            startAt: '2026-11-29T10:00:00Z',
          },
        ],
      },
    ],
    [
      'camp-new-wave',
      {
        id: 'camp-new-wave',
        startAt: '2026-11-29T10:00:00Z',
        inProgress: false,
        drops: [
          {
            id: 'd-new-30',
            benefitIds: ['ben-new-30'],
            isTimeBased: true,
            requiredMinutes: 30,
            currentMinutes: 0,
            percent: 0,
            isClaimed: false,
            canClaim: false,
            startAt: '2026-12-20T10:00:00Z',
          },
          {
            id: 'd-old-60',
            benefitIds: ['ben-60'],
            isTimeBased: true,
            requiredMinutes: 60,
            currentMinutes: 0,
            percent: 0,
            isClaimed: false,
            canClaim: false,
            startAt: '2026-11-29T10:00:00Z',
          },
        ],
      },
    ],
  ]);

  applyClaimedBenefitsToCampaigns(campaignMap, claimedBenefitsMap);
  assert.equal(campaignMap.get('camp-gf4').drops[0].isClaimed, true);
  assert.equal(campaignMap.get('camp-gf4').completed, true);
  // Newly added wave starting AFTER the 60m drop was claimed must NOT be marked claimed
  assert.equal(campaignMap.get('camp-new-wave').drops[0].isClaimed, false);
  assert.equal(campaignMap.get('camp-new-wave').completed, false);
});

test('preserveCampaignDetails carries forward benefitIds and allowedChannels when fresh discovery misses them', () => {
  const prevMap = new Map([
    [
      'camp-1',
      {
        id: 'camp-1',
        gameSlug: 'marvel-rivals',
        hasExactSlug: true,
        directoryUrl: 'https://www.twitch.tv/directory/category/marvel-rivals',
        allowedChannels: [{ login: 'mace', displayName: 'Mace' }],
        drops: [
          {
            id: 'd1',
            name: 'Thor Costume',
            hasExactName: true,
            benefitIds: ['ben-thor'],
            imageUrl: 'https://img/thor.png',
          },
        ],
      },
    ],
  ]);

  const freshMap = new Map([
    [
      'camp-1',
      {
        id: 'camp-1',
        gameSlug: 'marvel-rivals',
        hasExactSlug: false,
        directoryUrl: null,
        allowedChannels: [],
        drops: [
          {
            id: 'd1',
            name: 'Drop (480m)',
            hasExactName: false,
            benefitIds: [],
            imageUrl: null,
          },
        ],
      },
    ],
  ]);

  preserveCampaignDetails(freshMap, prevMap);
  const merged = freshMap.get('camp-1');
  assert.deepEqual(merged.drops[0].benefitIds, ['ben-thor']);
  assert.equal(merged.drops[0].name, 'Thor Costume');
  assert.equal(merged.drops[0].hasExactName, true);
  assert.equal(merged.allowedChannels.length, 1);
  assert.equal(merged.directoryUrl, 'https://www.twitch.tv/directory/category/marvel-rivals');
});

test('detectStreamGameSwitch ignores Streaming Together co-stream label and catches real game switches', () => {
  const expected = { gameName: 'Marvel Rivals', gameSlug: 'marvel-rivals' };

  assert.equal(
    detectStreamGameSwitch([{ text: 'Streaming Together', href: '' }], expected),
    null
  );
  assert.equal(
    detectStreamGameSwitch(
      [
        { text: 'Streaming Together', href: '' },
        { text: 'Marvel Rivals', href: '/directory/category/marvel-rivals' },
      ],
      expected
    ),
    null
  );
  assert.equal(
    detectStreamGameSwitch(
      [{ text: 'Just Chatting', href: '/directory/category/just-chatting' }],
      expected
    ),
    'Just Chatting'
  );
});

test('buildWorkerWindowScript configures WS_EX_TOOLWINDOW and WS_EX_NOACTIVATE flags cleanly', () => {
  const hiddenScript = buildWorkerWindowScript({
    pid: 1234,
    profileMarker: 'PieDrops\\profiles\\twitch',
    noActivate: true,
    hideFromTaskbar: true,
  });
  assert.match(hiddenScript, /\$applyNoActivate = 1/);
  assert.match(hiddenScript, /\$applyHideTaskbar = 1/);
  assert.match(hiddenScript, /0x00000080/);
  assert.match(hiddenScript, /0x00040000/);
  assert.match(hiddenScript, /IsWindowVisible/);
  assert.match(hiddenScript, /ShowWindow/);

  const shownScript = buildWorkerWindowScript({
    pid: 1234,
    profileMarker: 'PieDrops\\profiles\\twitch',
    noActivate: false,
    hideFromTaskbar: false,
  });
  assert.match(shownScript, /\$applyNoActivate = 0/);
  assert.match(shownScript, /\$applyHideTaskbar = 0/);
});

test('buildBrowserLaunchArgs uses --headless=new for background workers and windowed flags when visible', () => {
  const headlessArgs = buildBrowserLaunchArgs({
    profileDir: 'C:\\Temp\\twitch',
    port: 9222,
    headless: true,
    muteAudio: true,
  });
  assert.ok(headlessArgs.includes('--headless=new'));
  assert.ok(headlessArgs.includes('--mute-audio'));
  assert.ok(!headlessArgs.some((a) => a.startsWith('--window-position=')));

  const visibleArgs = buildBrowserLaunchArgs({
    profileDir: 'C:\\Temp\\twitch',
    port: 9222,
    headless: false,
    muteAudio: true,
  });
  assert.ok(!visibleArgs.includes('--headless=new'));
  assert.ok(visibleArgs.some((a) => a.startsWith('--window-position=')));
});

test('buildUserAgentOverride strips HeadlessChrome/HeadlessEdg and builds clean Client Hints', () => {
  const raw =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/159.0.0.0 Safari/537.36 Edg/159.0.0.0';
  assert.equal(
    sanitizeHeadlessUserAgent(raw),
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36 Edg/159.0.0.0'
  );
  assert.equal(
    sanitizeHeadlessUserAgent(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/159.0.0.0 Edg/159.0.0.0'
    ),
    null
  );

  const override = buildUserAgentOverride(raw);
  assert.ok(override);
  assert.ok(!override.userAgent.includes('Headless'));
  assert.equal(override.userAgentMetadata.fullVersion, '159.0.0.0');
  assert.ok(
    override.userAgentMetadata.brands.some((b) => b.brand === 'Microsoft Edge' && b.version === '159')
  );
});

test('Scheduler parks unsigned-in providers instead of polling every 90s, but retries transient errors', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-miner-park-'));
  try {
    const store = new Store(path.join(tmpDir, 'settings.json'));
    const logger = new Logger();

    let stopCalls = 0;
    let loginResult = { loggedIn: false, awaitingLogin: false, reason: 'Not signed in' };
    const fakeProvider = new (require('events').EventEmitter)();
    fakeProvider.id = 'kick';
    fakeProvider.displayName = 'Kick';
    fakeProvider.enabled = true;
    fakeProvider.comingSoon = false;
    fakeProvider.status = 'idle';
    fakeProvider.loggedIn = false;
    fakeProvider.getCurrentWatch = () => null;
    fakeProvider.isBrowserVisible = () => false;
    fakeProvider.checkLoginStatus = async () => loginResult;
    fakeProvider.stopWatching = async () => {
      stopCalls += 1;
    };
    fakeProvider.getStateSnapshot = () => ({ id: 'kick', status: fakeProvider.status });
    fakeProvider.shutdown = async () => {};

    const scheduler = new Scheduler({
      providers: new Map([['kick', fakeProvider]]),
      store,
      logger,
    });
    scheduler.running = true;

    await scheduler._runCycle(fakeProvider);
    assert.equal(stopCalls, 1);
    assert.equal(scheduler.timers.has('kick'), false, 'unsigned-in provider should be parked');

    // Transient error should schedule a retry timer instead of parking
    loginResult = { loggedIn: false, transientError: true, reason: 'Temporary 503' };
    await scheduler._runCycle(fakeProvider);
    assert.equal(scheduler.timers.has('kick'), true, 'transient login error should reschedule');

    await scheduler.shutdown();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('preserveCampaignDetails preserves campaign startAt and endAt when fresh discovery omits them', () => {
  const prevMap = new Map([
    [
      'camp-dates',
      {
        id: 'camp-dates',
        startAt: '2026-12-30T15:00:00Z',
        endAt: '2026-12-31T14:59:59Z',
        drops: [],
      },
    ],
  ]);

  const freshMap = new Map([
    [
      'camp-dates',
      {
        id: 'camp-dates',
        startAt: null,
        endAt: null,
        drops: [],
      },
    ],
  ]);

  preserveCampaignDetails(freshMap, prevMap);
  assert.equal(freshMap.get('camp-dates').startAt, '2026-12-30T15:00:00Z');
  assert.equal(freshMap.get('camp-dates').endAt, '2026-12-31T14:59:59Z');
});

test('Scheduler logs auto-claimed drops even when recentClaimedBacklog has the same canonical benefit ID', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-miner-claim-log-'));
  try {
    const store = new Store(path.join(tmpDir, 'settings.json'));
    const logger = new Logger();
    const logged = [];
    logger.on('log', (entry) => logged.push(entry));

    const fakeProvider = new (require('events').EventEmitter)();
    fakeProvider.id = 'twitch';
    fakeProvider.displayName = 'Twitch';
    fakeProvider.enabled = true;
    fakeProvider.comingSoon = false;
    fakeProvider.status = 'idle';
    fakeProvider.loggedIn = true;
    fakeProvider.campaigns = [];
    fakeProvider.getCurrentWatch = () => null;
    fakeProvider.isBrowserVisible = () => false;
    fakeProvider.checkLoginStatus = async () => ({ loggedIn: true, username: 'Tester' });
    fakeProvider.syncCampaignsAndClaim = async () => ({
      campaigns: [],
      claimed: [
        {
          id: 'twitch-benefit-xyz',
          dropName: 'Common Drop',
          gameName: 'Escape from Tarkov',
          campaignName: 'Winter Drops 26/27 day 4',
        },
      ],
      recentClaimedBacklog: [
        {
          id: 'twitch-benefit-xyz',
          provider: 'twitch',
          dropName: 'Common Drop',
          gameName: 'Escape from Tarkov',
          campaignName: 'Winter Drops 26/27 day 4',
          claimedAt: new Date().toISOString(),
        },
      ],
    });
    fakeProvider.selectCandidateTargets = () => [];
    fakeProvider.stopWatching = async () => {};
    fakeProvider.getStateSnapshot = () => ({ id: 'twitch', status: 'idle' });
    fakeProvider.shutdown = async () => {};

    const scheduler = new Scheduler({
      providers: new Map([['twitch', fakeProvider]]),
      store,
      logger,
    });
    scheduler.running = true;

    await scheduler._runCycle(fakeProvider);

    const claimLog = logged.find(
      (e) => e.level === 'success' && e.message.includes('Claimed drop: "Common Drop"')
    );
    assert.ok(claimLog, 'expected Claimed drop success log entry');
    assert.equal(store.getSnapshot().claimedHistory.length, 1);

    await scheduler.shutdown();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Scheduler reloads single live channel on first progress stall instead of going idle for 30m', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-miner-single-stall-'));
  try {
    const store = new Store(path.join(tmpDir, 'settings.json'));
    const logger = new Logger();

    const campaign = {
      id: 'camp-single',
      name: 'Official Drops',
      gameName: 'Escape from Tarkov',
      startAt: '2026-12-30T15:00:00Z',
      endAt: '2026-12-31T14:59:59Z',
      isActive: true,
      completed: false,
      drops: [
        {
          id: 'd1',
          name: 'Drop 2',
          isTimeBased: true,
          requiredMinutes: 120,
          currentMinutes: 98,
          isClaimed: false,
          canClaim: false,
        },
      ],
    };

    let watchCalls = 0;
    const fakeProvider = new (require('events').EventEmitter)();
    fakeProvider.id = 'twitch';
    fakeProvider.displayName = 'Twitch';
    fakeProvider.enabled = true;
    fakeProvider.comingSoon = false;
    fakeProvider.status = 'watching';
    fakeProvider.loggedIn = true;
    fakeProvider.campaigns = [campaign];
    fakeProvider.currentWatch = {
      campaignId: 'camp-single',
      campaignName: 'Official Drops',
      gameName: 'Escape from Tarkov',
      channelLogin: 'huntpremier',
    };
    fakeProvider.getCurrentWatch = () => structuredClone(fakeProvider.currentWatch);
    fakeProvider.isBrowserVisible = () => false;
    fakeProvider.checkLoginStatus = async () => ({ loggedIn: true, username: 'Tester' });
    fakeProvider.syncCampaignsAndClaim = async () => ({ campaigns: [campaign], claimed: [] });
    fakeProvider.selectCandidateTargets = () => [{ campaign }];
    fakeProvider.findLiveChannel = async (_camp, exclude) =>
      exclude.includes('huntpremier') ? null : { login: 'huntpremier', displayName: 'HuntPremier' };
    fakeProvider.watchChannel = async () => {
      watchCalls += 1;
    };
    fakeProvider.stopWatching = async () => {
      fakeProvider.currentWatch = null;
    };
    fakeProvider.getStateSnapshot = () => ({ id: 'twitch', status: fakeProvider.status });
    fakeProvider.shutdown = async () => {};

    const scheduler = new Scheduler({
      providers: new Map([['twitch', fakeProvider]]),
      store,
      logger,
    });
    scheduler.running = true;
    // Simulate 11 minutes of 0 progress on huntpremier
    scheduler.progressTrackers.set('twitch', {
      campaignId: 'camp-single',
      channelLogin: 'huntpremier',
      totalMinutes: 98,
      lastAdvanceAt: Date.now() - 11 * 60 * 1000,
    });
    scheduler.forceFullSync.add('twitch');

    await scheduler._runCycle(fakeProvider);

    assert.equal(watchCalls, 1, 'should recycle and reload the sole live channel on first stall');

    await scheduler.shutdown();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Parsers flag upcoming Twitch and Kick campaigns as isUpcoming without selecting them to watch', () => {
  const { normalizeCampaign } = require('../src/providers/twitchParser');
  const futureStart = new Date(Date.now() + 2 * 3_600_000).toISOString();
  const futureEnd = new Date(Date.now() + 26 * 3_600_000).toISOString();

  const twitchUpcoming = normalizeCampaign({
    id: 'tw-up-1',
    name: 'Day 5 Drops',
    status: 'UPCOMING',
    startAt: futureStart,
    endAt: futureEnd,
    game: { displayName: 'Escape from Tarkov', slug: 'escape-from-tarkov' },
    timeBasedDrops: [{ id: 'd1', name: 'Drop 1', requiredMinutesWatched: 60 }],
  });
  assert.equal(twitchUpcoming.isActive, false);
  assert.equal(twitchUpcoming.isUpcoming, true);

  const twitchTargets = selectPriorityTargets([twitchUpcoming], [
    { id: 'g1', name: 'Escape from Tarkov', enabled: true, providers: { twitch: true, kick: true } },
  ]);
  assert.equal(twitchTargets.length, 0);

  const kickParsed = parseKickCampaignsPayload({
    data: [
      {
        id: 'kc-up-1',
        name: 'Rust Upcoming Kick',
        status: 'upcoming',
        starts_at: futureStart,
        ends_at: futureEnd,
        category: { id: 13, name: 'Rust', slug: 'rust' },
        rewards: [{ id: 'r1', name: 'Skin', required_units: 60 }],
      },
    ],
  });
  assert.equal(kickParsed[0].isActive, false);
  assert.equal(kickParsed[0].isUpcoming, true);

  const kickTargets = selectKickPriorityTargets(kickParsed, [
    { id: 'g1', name: 'Rust', enabled: true, providers: { twitch: true, kick: true } },
  ]);
  assert.equal(kickTargets.length, 0);
});

test('Store defaults claimedHistoryRetentionHours to 24 and clearClaimedHistory sets watermark without wiping benefit IDs', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-miner-ret-'));
  try {
    const store = new Store(path.join(tmpDir, 'settings.json'));
    assert.equal(store.getSnapshot().claimedHistoryRetentionHours, 24);
    assert.equal(store.getSnapshot().claimedHistoryClearedAt, null);

    store.recordClaimedDrop({
      id: 'twitch-ben-keep-1',
      provider: 'twitch',
      gameName: 'Rust',
      dropName: 'AK Skin',
    });

    store.updateSettings({ claimedHistoryRetentionHours: 72 });
    assert.equal(store.getSnapshot().claimedHistoryRetentionHours, 72);

    store.clearClaimedHistory();
    const snap = store.getSnapshot();
    assert.ok(snap.claimedHistoryClearedAt, 'clear watermark should be recorded');
    assert.equal(snap.claimedHistory.length, 1, 'canonical benefit ID stays preserved for seedClaimedHistory');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
