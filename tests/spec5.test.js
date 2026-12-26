'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { normalizeTimeBasedDrop, selectPriorityTargets, applyClaimedBenefitsToCampaigns } = require('../src/providers/twitchParser');
const { TwitchProvider } = require('../src/providers/twitchProvider');
const { parseKickCampaignsPayload, selectKickPriorityTargets } = require('../src/providers/kickParser');
const { Scheduler } = require('../src/core/scheduler');
const { GameSearchService } = require('../src/core/gameSearch');
const { buildStartupCommand } = require('../src/core/startup');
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
