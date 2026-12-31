'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  extractCampaignsFromGqlPayload,
  extractClaimedBenefitsFromGqlPayload,
  extractClaimedBacklogFromGqlPayload,
  finalizeClaimedBacklog,
  applyClaimedBenefitsToCampaigns,
  extractLiveChannelsFromGqlPayload,
  selectPriorityCampaign,
  matchesGameName,
} = require('../src/providers/twitchParser');

test('matchesGameName handles case, punctuation, and whitespace', () => {
  assert.equal(matchesGameName('Counter-Strike 2', 'counter strike 2'), true);
  assert.equal(matchesGameName('Tom Clancy’s Rainbow Six Siege', "Tom Clancy's Rainbow Six Siege"), true);
  assert.equal(matchesGameName('Rust', 'Valorant'), false);
});

test('extractCampaignsFromGqlPayload merges dashboard and inventory payloads accurately', () => {
  const futureEnd = new Date(Date.now() + 86_400_000).toISOString();
  const pastStart = new Date(Date.now() - 3_600_000).toISOString();

  const dashboardBatch = [
    {
      data: {
        currentUser: {
          dropCampaigns: [
            {
              id: 'camp-rust-1',
              name: 'Rust Round 42',
              status: 'ACTIVE',
              startAt: pastStart,
              endAt: futureEnd,
              game: { displayName: 'Rust', slug: 'rust' },
              allow: { channels: [{ name: 'streamerA', displayName: 'StreamerA' }] },
              self: { isAccountConnected: true },
              timeBasedDrops: [
                {
                  id: 'drop-1',
                  name: 'AK Skin',
                  requiredMinutesWatched: 120,
                  benefitEdges: [{ benefit: { name: 'AK Skin' } }],
                },
              ],
            },
          ],
        },
      },
    },
  ];

  const inventoryBatch = [
    {
      data: {
        currentUser: {
          inventory: {
            dropCampaignsInProgress: [
              {
                id: 'camp-rust-1',
                name: 'Rust Round 42',
                status: 'ACTIVE',
                startAt: pastStart,
                endAt: futureEnd,
                game: { displayName: 'Rust', slug: 'rust' },
                timeBasedDrops: [
                  {
                    id: 'drop-1',
                    name: 'AK Skin',
                    requiredMinutesWatched: 120,
                    self: {
                      currentMinutesWatched: 60,
                      isClaimed: false,
                      dropInstanceID: null,
                    },
                  },
                ],
              },
            ],
          },
        },
      },
    },
  ];

  const map = new Map();
  extractCampaignsFromGqlPayload(dashboardBatch, map);
  extractCampaignsFromGqlPayload(inventoryBatch, map);

  const camp = map.get('camp-rust-1');
  assert.ok(camp);
  assert.equal(camp.gameName, 'Rust');
  assert.equal(camp.isAccountConnected, true);
  assert.equal(camp.allowedChannels.length, 1);
  assert.equal(camp.allowedChannels[0].login, 'streamera');
  assert.equal(camp.drops[0].currentMinutes, 60);
  assert.equal(camp.drops[0].percent, 50);
  assert.equal(camp.completed, false);
});

test('selectPriorityCampaign respects priority order and onlyLinkedAccounts filter', () => {
  const futureEnd = new Date(Date.now() + 86_400_000).toISOString();
  const campaigns = [
    {
      id: 'c1',
      name: 'OW2 Drops',
      gameName: 'Overwatch 2',
      gameSlug: 'overwatch-2',
      isActive: true,
      completed: false,
      isAccountConnected: false,
      endAt: futureEnd,
      drops: [{ id: 'd1', name: 'Skin', requiredMinutes: 120, currentMinutes: 0, isClaimed: false, canClaim: false }],
    },
    {
      id: 'c2',
      name: 'Rust Drops',
      gameName: 'Rust',
      gameSlug: 'rust',
      isActive: true,
      completed: false,
      isAccountConnected: true,
      endAt: futureEnd,
      drops: [{ id: 'd2', name: 'Door', requiredMinutes: 60, currentMinutes: 15, isClaimed: false, canClaim: false }],
    },
  ];

  const priorityGames = [
    { id: 'g1', name: 'Overwatch 2', enabled: true, providers: { twitch: true } },
    { id: 'g2', name: 'Rust', enabled: true, providers: { twitch: true } },
  ];

  const pickAll = selectPriorityCampaign(campaigns, priorityGames, { onlyLinkedAccounts: false });
  assert.equal(pickAll.campaign.id, 'c1');

  const pickLinkedOnly = selectPriorityCampaign(campaigns, priorityGames, { onlyLinkedAccounts: true });
  assert.equal(pickLinkedOnly.campaign.id, 'c2');
});

test('extractLiveChannelsFromGqlPayload reads broadcasters and Drops tag', () => {
  const payload = [
    {
      data: {
        game: {
          streams: {
            edges: [
              {
                node: {
                  title: 'Playing Rust! !drops',
                  viewersCount: 4200,
                  broadcaster: { login: 'TopStreamer', displayName: 'TopStreamer' },
                  freeformTags: [{ name: 'DropsEnabled' }],
                },
              },
            ],
          },
        },
      },
    },
  ];

  const channels = extractLiveChannelsFromGqlPayload(payload);
  assert.equal(channels.length, 1);
  assert.equal(channels[0].login, 'topstreamer');
  assert.equal(channels[0].viewersCount, 4200);
  assert.equal(channels[0].hasDropsTag, true);
});

test('applyClaimedBenefitsToCampaigns marks fully claimed campaigns completed even after removed from in-progress', () => {
  const startAt = new Date(Date.now() - 86_400_000).toISOString();
  const endAt = new Date(Date.now() + 86_400_000).toISOString();
  const awardedAt = new Date(Date.now() - 60_000).toISOString();

  const campaignMap = new Map();
  extractCampaignsFromGqlPayload(
    [
      {
        data: {
          user: {
            dropCampaign: {
              id: 'camp-ow-done',
              name: 'S6: Chasing Shadows',
              status: 'ACTIVE',
              startAt,
              endAt,
              game: { displayName: 'Overwatch', slug: 'overwatch-2' },
              timeBasedDrops: [
                {
                  id: 'd-1',
                  name: 'Epic Lootbox',
                  requiredMinutesWatched: 900,
                  benefitEdges: [{ benefit: { id: 'ben-1', name: 'Epic Lootbox' } }],
                },
              ],
            },
          },
        },
      },
    ],
    campaignMap
  );

  const claimedBenefits = new Map();
  extractClaimedBenefitsFromGqlPayload(
    [
      {
        data: {
          currentUser: {
            inventory: {
              gameEventDrops: [{ id: 'ben-1', name: 'Epic Lootbox', lastAwardedAt: awardedAt }],
            },
          },
        },
      },
    ],
    claimedBenefits
  );

  applyClaimedBenefitsToCampaigns(campaignMap, claimedBenefits);
  const camp = campaignMap.get('camp-ow-done');
  assert.equal(camp.drops[0].isClaimed, true);
  assert.equal(camp.drops[0].percent, 100);
  assert.equal(camp.completed, true);
});

test('extractClaimedBacklogFromGqlPayload parses gameEventDropsConnection edges and resolves game names', () => {
  const backlogMap = new Map();
  const payload = [
    {
      data: {
        currentUser: {
          inventory: {
            gameEventDropsConnection: {
              edges: [
                {
                  node: {
                    id: 'ben-rust-1',
                    benefit: { id: 'ben-rust-1' },
                    name: 'Twitch Rivals Python',
                    lastAwardedAt: '2026-12-10T00:58:00Z',
                    requiredAccountLink: 'https://twitch.facepunch.com/connect',
                    game: null,
                  },
                },
                {
                  node: {
                    id: 'ben-mr-1',
                    benefit: { id: 'ben-mr-1' },
                    name: 'Black Widow Costume',
                    lastAwardedAt: '2026-12-08T16:01:58Z',
                    requiredAccountLink: 'https://www.marvelrivals.com/twitchdrops/',
                    game: null,
                  },
                },
              ],
            },
          },
        },
      },
    },
  ];

  extractClaimedBacklogFromGqlPayload(payload, backlogMap);
  const finalized = finalizeClaimedBacklog(backlogMap, new Map(), 20);
  assert.equal(finalized.length, 2);
  assert.equal(finalized[0].dropName, 'Twitch Rivals Python');
  assert.equal(finalized[0].gameName, 'Rust');
  assert.equal(finalized[1].dropName, 'Black Widow Costume');
  assert.equal(finalized[1].gameName, 'Marvel Rivals');
});

test('normalizeTimeBasedDrop prefers benefit reward name over generic Drop N label and preserves imageUrl in backlog', () => {
  const futureEnd = new Date(Date.now() + 86_400_000).toISOString();
  const pastStart = new Date(Date.now() - 3_600_000).toISOString();
  const map = new Map();

  // First sync has generic "Drop 1" with real benefit name & image
  extractCampaignsFromGqlPayload(
    [
      {
        data: {
          currentUser: {
            inventory: {
              dropCampaignsInProgress: [
                {
                  id: 'camp-eft',
                  name: 'Winter Drops Day 5',
                  status: 'ACTIVE',
                  startAt: pastStart,
                  endAt: futureEnd,
                  game: { displayName: 'Escape from Tarkov', slug: 'escape-from-tarkov' },
                  timeBasedDrops: [
                    {
                      id: 'd1',
                      name: 'Drop 1',
                      requiredMinutesWatched: 60,
                      benefitEdges: [
                        {
                          benefit: {
                            id: 'ben-common',
                            name: 'Common',
                            imageAssetURL: 'https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/common.png',
                          },
                        },
                      ],
                      self: { currentMinutesWatched: 30, isClaimed: false },
                    },
                  ],
                },
              ],
            },
          },
        },
      },
    ],
    map
  );

  // Subsequent overview sync with generic "Drop 1" and no benefitEdges must NOT clobber "Common"
  extractCampaignsFromGqlPayload(
    [
      {
        data: {
          currentUser: {
            dropCampaigns: [
              {
                id: 'camp-eft',
                name: 'Winter Drops Day 5',
                status: 'ACTIVE',
                startAt: pastStart,
                endAt: futureEnd,
                game: { displayName: 'Escape from Tarkov', slug: 'escape-from-tarkov' },
                timeBasedDrops: [{ id: 'd1', name: 'Drop 1', requiredMinutesWatched: 60 }],
              },
            ],
          },
        },
      },
    ],
    map
  );

  const drop = map.get('camp-eft').drops[0];
  assert.equal(drop.name, 'Common');
  assert.equal(drop.imageUrl, 'https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/common.png');

  const backlogMap = new Map();
  extractClaimedBacklogFromGqlPayload(
    [
      {
        data: {
          currentUser: {
            inventory: {
              gameEventDropsConnection: {
                edges: [
                  {
                    node: {
                      id: 'ben-common',
                      name: 'Common',
                      imageURL: 'https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/common.png',
                      lastAwardedAt: '2026-12-31T16:05:00Z',
                    },
                  },
                ],
              },
            },
          },
        },
      },
    ],
    backlogMap
  );

  const finalized = finalizeClaimedBacklog(backlogMap, map, 20);
  assert.equal(finalized[0].dropName, 'Common');
  assert.equal(finalized[0].gameName, 'Escape from Tarkov');
  assert.equal(finalized[0].imageUrl, 'https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/common.png');
});
