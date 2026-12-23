'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseKickCampaignsPayload,
  parseKickLivestreamsPayload,
  selectKickPriorityTargets,
} = require('../src/providers/kickParser');

test('parseKickCampaignsPayload normalizes Kick campaigns, rewards, channels, and progress', () => {
  const futureEnd = new Date(Date.now() + 86_400_000).toISOString();
  const pastStart = new Date(Date.now() - 3_600_000).toISOString();

  const campaignsPayload = {
    data: [
      {
        id: '01M7NSVF36GMG2H7Q8YMWMWY4R',
        name: 'Rust Kick Drops',
        status: 'active',
        starts_at: pastStart,
        ends_at: futureEnd,
        connect_url: 'https://kick.facepunch.com',
        category: { id: 13, name: 'Rust', slug: 'rust', image_url: 'https://example.com/rust.jpg' },
        channels: [
          { id: 101, slug: 'ruststreamer', user: { username: 'RustStreamer' } },
        ],
        rewards: [
          { id: 'rew-2', name: 'Kick Garage Door', required_units: 120, image_url: 'drops/door.png' },
          { id: 'rew-1', name: 'Kick Large Box', required_units: 60, image_url: 'drops/box.png' },
        ],
      },
      {
        id: 'expired-1',
        name: 'Old Drop',
        status: 'expired',
        starts_at: pastStart,
        ends_at: pastStart,
        category: { id: 13, name: 'Rust', slug: 'rust' },
        channels: [],
        rewards: [],
      },
    ],
  };

  const progressPayload = {
    data: [
      { reward_id: 'rew-1', progress_units: 60, status: 'claimable', claimed: false },
      { reward_id: 'rew-2', progress_units: 30, status: 'in_progress', claimed: false },
    ],
  };

  const campaigns = parseKickCampaignsPayload(campaignsPayload, progressPayload);
  assert.equal(campaigns.length, 2);

  const active = campaigns[0];
  assert.equal(active.isActive, true);
  assert.equal(active.categoryId, 13);
  assert.equal(active.gameSlug, 'rust');
  assert.equal(active.allowedChannels[0].login, 'ruststreamer');
  // Rewards sorted ascending by requiredMinutes
  assert.equal(active.drops[0].name, 'Kick Large Box');
  assert.equal(active.drops[0].canClaim, true);
  assert.equal(active.drops[1].name, 'Kick Garage Door');
  assert.equal(active.drops[1].currentMinutes, 30);
  assert.equal(active.drops[1].percent, 25);
  assert.equal(campaigns[1].isActive, false);
});

test('selectKickPriorityTargets matches priority games in order', () => {
  const futureEnd = new Date(Date.now() + 86_400_000).toISOString();
  const campaigns = [
    {
      id: 'k1',
      name: 'Arkheron Launch',
      gameName: 'Arkheron',
      gameSlug: 'arkheron',
      isActive: true,
      completed: false,
      isAccountConnected: null,
      endAt: futureEnd,
      drops: [{ id: 'd1', name: 'Mask', requiredMinutes: 30, currentMinutes: 0, isClaimed: false, canClaim: false }],
    },
    {
      id: 'k2',
      name: 'CS2 Drops',
      gameName: 'Counter-Strike 2',
      gameSlug: 'counter-strike-2',
      isActive: true,
      completed: false,
      isAccountConnected: null,
      endAt: futureEnd,
      drops: [{ id: 'd2', name: 'Ticket', requiredMinutes: 60, currentMinutes: 0, isClaimed: false, canClaim: false }],
    },
  ];

  const targets = selectKickPriorityTargets(campaigns, [
    { id: 'g1', name: 'Counter-Strike 2', enabled: true, providers: { twitch: true, kick: true } },
    { id: 'g2', name: 'Arkheron', enabled: true, providers: { twitch: true, kick: true } },
  ]);

  assert.equal(targets.length, 2);
  assert.equal(targets[0].campaign.id, 'k2');
  assert.equal(targets[1].campaign.id, 'k1');
});

test('parseKickLivestreamsPayload parses viewers and drops tags', () => {
  const payload = {
    data: {
      livestreams: [
        {
          title: 'FORCE WIPE RUST !drops',
          viewer_count: 1804,
          tags: ['Drops'],
          channel: { slug: 'TopRustKick', username: 'TopRustKick' },
        },
      ],
    },
  };

  const list = parseKickLivestreamsPayload(payload);
  assert.equal(list.length, 1);
  assert.equal(list[0].login, 'toprustkick');
  assert.equal(list[0].viewersCount, 1804);
  assert.equal(list[0].hasDropsTag, true);
});
