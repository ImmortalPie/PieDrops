'use strict';

function normalizeGameName(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/[™®©:'"’`\-_.]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function slugifyGameName(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/[™®©]/g, '')
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function matchesGameName(campaignGameName, priorityGameName) {
  const a = normalizeGameName(campaignGameName);
  const b = normalizeGameName(priorityGameName);
  if (!a || !b) return false;
  return a === b;
}

function isGenericDropName(name) {
  const s = String(name || '').trim();
  if (!s) return true;
  return /^(?:(?:drop|tier|reward)\s*(?:#?\d+|\(\d+m\))|(?:twitch|kick)\s+drop|drop\s+reward)$/i.test(s);
}

function normalizeTimeBasedDrop(rawDrop) {
  if (!rawDrop || typeof rawDrop !== 'object') return null;

  const rawRequired = Number(rawDrop.requiredMinutesWatched || 0);
  const requiredMinutes = Number.isFinite(rawRequired) && rawRequired > 0 ? rawRequired : 0;
  const isTimeBased = requiredMinutes > 0;
  const currentMinutes = isTimeBased
    ? Math.max(0, Number(rawDrop.self?.currentMinutesWatched || 0))
    : 0;
  const isClaimed = Boolean(rawDrop.self?.isClaimed);
  const dropInstanceID = rawDrop.self?.dropInstanceID || null;

  const benefitIds = Array.isArray(rawDrop.benefitEdges)
    ? rawDrop.benefitEdges
        .map((edge) => edge?.benefit?.id)
        .filter(Boolean)
        .map(String)
    : [];

  const benefitNames = Array.isArray(rawDrop.benefitEdges)
    ? Array.from(
        new Set(
          rawDrop.benefitEdges
            .map((edge) => String(edge?.benefit?.name || '').trim())
            .filter(Boolean)
        )
      )
    : [];

  const firstBenefitImage = Array.isArray(rawDrop.benefitEdges)
    ? rawDrop.benefitEdges.find((e) => e?.benefit?.imageAssetURL)?.benefit?.imageAssetURL || null
    : null;

  const benefitLabel = benefitNames.join(', ');
  const rawName = String(rawDrop.name || '').trim();
  const explicitName = benefitLabel || rawName;
  const hasExactName = Boolean(explicitName) && !isGenericDropName(explicitName);
  const name = explicitName || (isTimeBased ? `Drop (${requiredMinutes}m)` : 'Drop Reward');
  const percent = isClaimed
    ? 100
    : isTimeBased
      ? Math.min(100, Math.round((currentMinutes / requiredMinutes) * 100))
      : 0;
  const canClaim =
    !isClaimed && (Boolean(dropInstanceID) || (isTimeBased && currentMinutes >= requiredMinutes));

  return {
    id: String(rawDrop.id || `${name}-${requiredMinutes}`),
    name,
    hasExactName,
    benefitIds,
    isTimeBased,
    requiredMinutes,
    currentMinutes: isClaimed ? requiredMinutes : isTimeBased ? Math.min(currentMinutes, requiredMinutes) : 0,
    percent,
    isClaimed,
    canClaim,
    dropInstanceID,
    startAt: rawDrop.startAt || null,
    endAt: rawDrop.endAt || null,
    imageUrl: firstBenefitImage,
  };
}

function normalizeCampaign(raw, { inProgress = false } = {}) {
  if (!raw || typeof raw !== 'object') return null;

  const gameName = raw.game?.displayName || raw.game?.name || 'Unknown Game';
  const hasExactSlug = Boolean(raw.game?.slug);
  const gameSlug = raw.game?.slug || slugifyGameName(gameName);
  const status = String(raw.status || 'ACTIVE').toUpperCase();

  const allowedChannels = Array.isArray(raw.allow?.channels)
    ? raw.allow.channels
        .filter((ch) => ch && (ch.name || ch.login))
        .map((ch) => ({
          login: String(ch.name || ch.login).toLowerCase(),
          displayName: ch.displayName || ch.name || ch.login,
        }))
    : [];

  const drops = Array.isArray(raw.timeBasedDrops)
    ? raw.timeBasedDrops
        .map(normalizeTimeBasedDrop)
        .filter(Boolean)
        .sort((a, b) => a.requiredMinutes - b.requiredMinutes)
    : [];

  const now = Date.now();
  const startAt = raw.startAt || null;
  const endAt = raw.endAt || null;
  const startMs = startAt ? Date.parse(startAt) : NaN;
  const endMs = endAt ? Date.parse(endAt) : NaN;
  const hasStarted = !Number.isFinite(startMs) || startMs <= now;
  const hasNotEnded = !Number.isFinite(endMs) || endMs > now;

  const isActive = status === 'ACTIVE' && hasStarted && hasNotEnded;
  const isUpcoming =
    !isActive &&
    hasNotEnded &&
    (status === 'UPCOMING' || (status === 'ACTIVE' && Number.isFinite(startMs) && startMs > now));
  const isAccountConnected =
    raw.self?.isAccountConnected !== undefined ? Boolean(raw.self.isAccountConnected) : null;

  return {
    id: String(raw.id || `${gameSlug}-${raw.name || 'campaign'}`),
    name: raw.name || `${gameName} Drops`,
    gameName,
    gameSlug,
    hasExactSlug,
    gameBoxArt: raw.game?.boxArtURL || null,
    status,
    isActive,
    isUpcoming,
    startAt,
    endAt,
    isAccountConnected,
    accountLinkURL: raw.accountLinkURL || null,
    detailsURL: raw.detailsURL || null,
    directoryUrl: null,
    allowedChannels,
    drops,
    inProgress: Boolean(inProgress),
    hasClaimable: drops.some((d) => d.canClaim),
    completed: drops.length > 0 && drops.every((d) => d.isClaimed),
  };
}

function mergeCampaignLists(existingMap, incomingRawList, opts = {}) {
  for (const raw of incomingRawList) {
    const normalized = normalizeCampaign(raw, opts);
    if (!normalized) continue;

    const prev = existingMap.get(normalized.id);
    if (!prev) {
      existingMap.set(normalized.id, normalized);
      continue;
    }

    // Merge drop progress cleanly (keep higher progress, real reward names, claimed status)
    const dropMap = new Map(prev.drops.map((d) => [d.id, d]));
    for (const d of normalized.drops) {
      const old = dropMap.get(d.id);
      if (!old) {
        dropMap.set(d.id, d);
      } else {
        const isClaimed = old.isClaimed || d.isClaimed;
        const requiredMinutes = d.requiredMinutes > 0 ? d.requiredMinutes : old.requiredMinutes;
        const isTimeBased = requiredMinutes > 0;
        const currentMinutes = isTimeBased
          ? Math.max(old.currentMinutes, d.currentMinutes)
          : 0;
        const dropInstanceID = d.dropInstanceID || old.dropInstanceID;
        const percent = isClaimed
          ? 100
          : isTimeBased
            ? Math.min(100, Math.round((currentMinutes / requiredMinutes) * 100))
            : 0;
        const hasExactName = Boolean(d.hasExactName || old.hasExactName);
        const name = d.hasExactName ? d.name : old.hasExactName ? old.name : d.name;
        const benefitIds =
          Array.isArray(d.benefitIds) && d.benefitIds.length > 0
            ? d.benefitIds
            : Array.isArray(old.benefitIds)
              ? old.benefitIds
              : [];
        dropMap.set(d.id, {
          ...old,
          ...d,
          name,
          hasExactName,
          benefitIds,
          isTimeBased,
          imageUrl: d.imageUrl || old.imageUrl,
          isClaimed,
          currentMinutes: isClaimed ? requiredMinutes : currentMinutes,
          requiredMinutes,
          percent,
          dropInstanceID,
          startAt: d.startAt || old.startAt || null,
          endAt: d.endAt || old.endAt || null,
          canClaim:
            !isClaimed && (Boolean(dropInstanceID) || (isTimeBased && currentMinutes >= requiredMinutes)),
        });
      }
    }

    const mergedDrops = Array.from(dropMap.values()).sort(
      (a, b) => a.requiredMinutes - b.requiredMinutes
    );
    const mergedAllowed =
      normalized.allowedChannels.length > 0 ? normalized.allowedChannels : prev.allowedChannels;
    const hasExactSlug = Boolean(normalized.hasExactSlug || prev.hasExactSlug);
    const gameSlug = normalized.hasExactSlug
      ? normalized.gameSlug
      : prev.hasExactSlug
        ? prev.gameSlug
        : normalized.gameSlug;

    existingMap.set(normalized.id, {
      ...prev,
      ...normalized,
      startAt: normalized.startAt || prev.startAt || null,
      endAt: normalized.endAt || prev.endAt || null,
      gameSlug,
      hasExactSlug,
      directoryUrl: normalized.directoryUrl || prev.directoryUrl,
      gameBoxArt: normalized.gameBoxArt || prev.gameBoxArt,
      isAccountConnected:
        normalized.isAccountConnected !== null
          ? normalized.isAccountConnected
          : prev.isAccountConnected,
      accountLinkURL: normalized.accountLinkURL || prev.accountLinkURL,
      allowedChannels: mergedAllowed,
      drops: mergedDrops,
      inProgress: Boolean(prev.inProgress || normalized.inProgress),
      hasClaimable: mergedDrops.some((d) => d.canClaim),
      completed: mergedDrops.length > 0 && mergedDrops.every((d) => d.isClaimed),
    });
  }
}

/**
 * Preserves static campaign details (benefitIds, exact drop names, images, allowedChannels,
 * directoryUrl, exact slug) from a previous sync when a fresh full discovery sync did not
 * re-capture DropCampaignDetails for a campaign. Never overwrites live progress or status.
 */
function preserveCampaignDetails(freshMap, previousMap) {
  if (!freshMap || !previousMap || previousMap.size === 0) return freshMap;

  for (const [id, fresh] of freshMap.entries()) {
    const prev = previousMap.get(id);
    if (!prev) continue;

    if (
      (!Array.isArray(fresh.allowedChannels) || fresh.allowedChannels.length === 0) &&
      Array.isArray(prev.allowedChannels) &&
      prev.allowedChannels.length > 0
    ) {
      fresh.allowedChannels = prev.allowedChannels.map((ch) => ({ ...ch }));
    }
    if (!fresh.hasExactSlug && prev.hasExactSlug && prev.gameSlug) {
      fresh.gameSlug = prev.gameSlug;
      fresh.hasExactSlug = true;
    }
    if (!fresh.directoryUrl && prev.directoryUrl) {
      fresh.directoryUrl = prev.directoryUrl;
    }
    if (!fresh.startAt && prev.startAt) {
      fresh.startAt = prev.startAt;
    }
    if (!fresh.endAt && prev.endAt) {
      fresh.endAt = prev.endAt;
    }

    if (Array.isArray(fresh.drops) && Array.isArray(prev.drops) && prev.drops.length > 0) {
      const prevDropsById = new Map(prev.drops.map((d) => [d.id, d]));
      for (const drop of fresh.drops) {
        const old = prevDropsById.get(drop.id);
        if (!old) continue;
        if (
          (!Array.isArray(drop.benefitIds) || drop.benefitIds.length === 0) &&
          Array.isArray(old.benefitIds) &&
          old.benefitIds.length > 0
        ) {
          drop.benefitIds = [...old.benefitIds];
        }
        if (!drop.hasExactName && old.hasExactName && old.name) {
          drop.name = old.name;
          drop.hasExactName = true;
        }
        if (!drop.imageUrl && old.imageUrl) {
          drop.imageUrl = old.imageUrl;
        }
        if (!drop.startAt && old.startAt) {
          drop.startAt = old.startAt;
        }
        if (!drop.endAt && old.endAt) {
          drop.endAt = old.endAt;
        }
      }
    }
  }

  return freshMap;
}

/**
 * Extracts campaigns and in-progress drops from any raw Twitch GQL response payload
 * (supports both batched arrays and single objects).
 */
function extractCampaignsFromGqlPayload(payload, targetMap = new Map()) {
  const items = Array.isArray(payload) ? payload : [payload];

  for (const item of items) {
    const data = item?.data;
    if (!data || typeof data !== 'object') continue;

    // 1. Campaigns dashboard: currentUser.dropCampaigns
    if (Array.isArray(data.currentUser?.dropCampaigns)) {
      mergeCampaignLists(targetMap, data.currentUser.dropCampaigns);
    }

    // 2. Inventory in-progress campaigns: currentUser.inventory.dropCampaignsInProgress
    if (Array.isArray(data.currentUser?.inventory?.dropCampaignsInProgress)) {
      mergeCampaignLists(targetMap, data.currentUser.inventory.dropCampaignsInProgress, {
        inProgress: true,
      });
    }

    // 3. Single campaign detail lookup: user.dropCampaign
    if (data.user?.dropCampaign && typeof data.user.dropCampaign === 'object') {
      mergeCampaignLists(targetMap, [data.user.dropCampaign]);
    }
  }

  return targetMap;
}

function iterInventoryClaimedNodes(item) {
  const inv = item?.data?.currentUser?.inventory;
  if (!inv || typeof inv !== 'object') return [];

  const nodes = [];
  if (Array.isArray(inv.gameEventDrops)) {
    for (const d of inv.gameEventDrops) {
      if (d && typeof d === 'object') nodes.push(d);
    }
  }
  if (Array.isArray(inv.gameEventDropsConnection?.edges)) {
    for (const edge of inv.gameEventDropsConnection.edges) {
      if (edge?.node && typeof edge.node === 'object') nodes.push(edge.node);
    }
  }
  return nodes;
}

/**
 * Extracts already-claimed reward benefits from Twitch's Inventory GQL response
 * (`gameEventDrops` and `gameEventDropsConnection.edges[].node`) so completed campaigns
 * are not re-watched once Twitch removes them from `dropCampaignsInProgress`.
 */
function extractClaimedBenefitsFromGqlPayload(payload, targetMap = new Map()) {
  const items = Array.isArray(payload) ? payload : [payload];

  for (const item of items) {
    for (const drop of iterInventoryClaimedNodes(item)) {
      const benefitId = String(drop?.benefit?.id || drop?.id || '');
      if (!benefitId) continue;
      const awardedMs = drop.lastAwardedAt ? Date.parse(drop.lastAwardedAt) : Date.now();
      const prev = targetMap.get(benefitId) || 0;
      if (Number.isFinite(awardedMs) && awardedMs >= prev) {
        targetMap.set(benefitId, awardedMs);
      }
    }
  }

  return targetMap;
}

function inferGameNameFromAccountLink(url) {
  const u = String(url || '').toLowerCase();
  if (!u) return '';
  if (u.includes('facepunch.com')) return 'Rust';
  if (u.includes('marvelrivals.com')) return 'Marvel Rivals';
  if (u.includes('battle.net') || u.includes('blizzard.com')) return 'Overwatch';
  if (u.includes('escapefromtarkov.com') || u.includes('battlestategames.com')) return 'Escape from Tarkov';
  if (u.includes('epicgames.com')) return 'Fortnite';
  if (u.includes('riotgames.com')) return 'Riot Games';
  if (u.includes('ubisoft.com')) return 'Ubisoft';
  if (u.includes('ea.com')) return 'EA';
  return '';
}

/**
 * Extracts Twitch's recent claimed drops backlog (latest 20 from `gameEventDropsConnection`)
 * into targetMap keyed by benefit ID.
 */
function extractClaimedBacklogFromGqlPayload(payload, targetMap = new Map()) {
  const items = Array.isArray(payload) ? payload : [payload];

  for (const item of items) {
    for (const drop of iterInventoryClaimedNodes(item)) {
      const id = String(drop?.benefit?.id || drop?.id || '');
      const dropName = String(drop?.name || '').trim();
      if (!id || !dropName) continue;

      const claimedAt = drop.lastAwardedAt || new Date().toISOString();
      const gameName =
        drop.game?.displayName ||
        drop.game?.name ||
        inferGameNameFromAccountLink(drop.requiredAccountLink) ||
        '';

      const prev = targetMap.get(id);
      const prevMs = prev?.claimedAt ? Date.parse(prev.claimedAt) : 0;
      const nextMs = Date.parse(claimedAt) || 0;
      if (!prev || nextMs >= prevMs) {
        targetMap.set(id, {
          id: `twitch-${id}`,
          benefitId: id,
          provider: 'twitch',
          dropName,
          gameName,
          campaignName: '',
          accountLink: drop.requiredAccountLink || null,
          imageUrl: drop.imageURL || drop.benefit?.imageAssetURL || null,
          claimedAt,
        });
      }
    }
  }

  return targetMap;
}

/**
 * Enriches claimed backlog entries with exact game & campaign names from active campaigns
 * via matching benefitId, and returns the latest `limit` entries sorted newest-first.
 */
function finalizeClaimedBacklog(backlogMap, campaignMap, limit = 20) {
  if (!backlogMap || backlogMap.size === 0) return [];

  const benefitLookup = new Map();
  if (campaignMap) {
    for (const camp of campaignMap.values()) {
      for (const drop of camp.drops || []) {
        for (const bid of drop.benefitIds || []) {
          benefitLookup.set(String(bid), {
            gameName: camp.gameName,
            campaignName: camp.name,
            imageUrl: drop.imageUrl || null,
          });
        }
      }
    }
  }

  return Array.from(backlogMap.values())
    .map((entry) => {
      const matched = benefitLookup.get(entry.benefitId);
      return {
        id: entry.id,
        provider: entry.provider,
        dropName: entry.dropName,
        gameName: matched?.gameName || entry.gameName || 'Twitch',
        campaignName: matched?.campaignName || entry.campaignName || '',
        imageUrl: entry.imageUrl || matched?.imageUrl || null,
        claimedAt: entry.claimedAt,
      };
    })
    .sort((a, b) => (Date.parse(b.claimedAt) || 0) - (Date.parse(a.claimedAt) || 0))
    .slice(0, limit);
}

/**
 * Marks drops whose benefit IDs were already claimed during the campaign window as claimed,
 * and recalculates campaign completion so finished campaigns stop watching immediately.
 */
function applyClaimedBenefitsToCampaigns(campaignMap, claimedBenefitsMap) {
  if (!claimedBenefitsMap || claimedBenefitsMap.size === 0) return;

  for (const campaign of campaignMap.values()) {
    if (!Array.isArray(campaign.drops) || campaign.drops.length === 0) continue;
    const startMs = campaign.startAt ? Date.parse(campaign.startAt) - 24 * 60 * 60 * 1000 : 0;

    for (const drop of campaign.drops) {
      if (drop.isClaimed) continue;
      if (!Array.isArray(drop.benefitIds) || drop.benefitIds.length === 0) continue;

      const allAwarded = drop.benefitIds.every((bid) => {
        const awardedMs = claimedBenefitsMap.get(String(bid));
        return awardedMs !== undefined && (!startMs || awardedMs >= startMs);
      });

      if (allAwarded) {
        drop.isClaimed = true;
        drop.canClaim = false;
        drop.currentMinutes = drop.requiredMinutes;
        drop.percent = 100;
      }
    }

    // If Twitch no longer reports this campaign in dropCampaignsInProgress and a strictly
    // higher-minute cumulative tier is already claimed, infer any 0-progress lower-minute
    // tier that aged out of Twitch's 20-item claimed history window as claimed too.
    if (!campaign.inProgress) {
      let highestClaimedMinutes = 0;
      let highestClaimedAwardedMs = 0;
      for (const drop of campaign.drops) {
        if (drop.isTimeBased !== false && drop.isClaimed && drop.requiredMinutes > highestClaimedMinutes) {
          highestClaimedMinutes = drop.requiredMinutes;
          const dropAwardedMs = (drop.benefitIds || []).reduce((max, bid) => {
            const ms = claimedBenefitsMap.get(String(bid)) || 0;
            return ms > max ? ms : max;
          }, 0);
          highestClaimedAwardedMs = dropAwardedMs;
        }
      }

      if (highestClaimedMinutes > 0) {
        for (const drop of campaign.drops) {
          if (
            drop.isTimeBased !== false &&
            !drop.isClaimed &&
            !drop.canClaim &&
            (Number(drop.currentMinutes) || 0) === 0 &&
            drop.requiredMinutes > 0 &&
            drop.requiredMinutes < highestClaimedMinutes
          ) {
            const dropStartMs = drop.startAt ? Date.parse(drop.startAt) : 0;
            if (
              dropStartMs &&
              highestClaimedAwardedMs &&
              dropStartMs > highestClaimedAwardedMs
            ) {
              continue;
            }
            drop.isClaimed = true;
            drop.canClaim = false;
            drop.currentMinutes = drop.requiredMinutes;
            drop.percent = 100;
          }
        }
      }
    }

    campaign.hasClaimable = campaign.drops.some((d) => d.canClaim);
    campaign.completed = campaign.drops.length > 0 && campaign.drops.every((d) => d.isClaimed);
  }
}

/**
 * Extracts live stream candidates from Twitch directory GQL responses.
 */
function extractLiveChannelsFromGqlPayload(payload) {
  const items = Array.isArray(payload) ? payload : [payload];
  const channels = [];

  for (const item of items) {
    const edges = item?.data?.game?.streams?.edges;
    if (!Array.isArray(edges)) continue;

    for (const edge of edges) {
      const node = edge?.node;
      const login = node?.broadcaster?.login;
      if (!login) continue;

      const tags = [
        ...(Array.isArray(node.freeformTags) ? node.freeformTags.map((t) => t?.name) : []),
        ...(Array.isArray(node.tags) ? node.tags.map((t) => t?.localizedName) : []),
      ]
        .filter(Boolean)
        .map((t) => String(t).toLowerCase());

      const hasDropsTag = tags.some((t) => t.includes('drop'));

      channels.push({
        login: String(login).toLowerCase(),
        displayName: node.broadcaster.displayName || login,
        title: node.title || '',
        viewersCount: Number(node.viewersCount || 0),
        hasDropsTag,
      });
    }
  }

  return channels;
}

/**
 * Returns ALL eligible active, uncompleted campaigns ordered by the user's priority game list.
 */
function selectPriorityTargets(campaigns, priorityGames, { onlyLinkedAccounts = false } = {}) {
  const enabledGames = (priorityGames || []).filter(
    (g) => g && g.enabled !== false && g.providers?.twitch !== false
  );
  if (enabledGames.length === 0) return [];

  const activeCampaigns = (campaigns || []).filter((c) => c && c.isActive && !c.completed);
  const orderedTargets = [];
  const seenCampaignIds = new Set();

  for (const game of enabledGames) {
    const matches = activeCampaigns.filter((c) => {
      if (seenCampaignIds.has(c.id)) return false;
      if (!matchesGameName(c.gameName, game.name)) return false;
      if (onlyLinkedAccounts && c.isAccountConnected === false) return false;
      return true;
    });

    if (matches.length === 0) continue;

    // Prefer campaigns that already have watch-time progress, then soonest ending
    matches.sort((a, b) => {
      const aProgress = a.drops.reduce((sum, d) => sum + d.currentMinutes, 0);
      const bProgress = b.drops.reduce((sum, d) => sum + d.currentMinutes, 0);
      if (aProgress !== bProgress) return bProgress - aProgress;

      const aEnd = a.endAt ? Date.parse(a.endAt) : Number.MAX_SAFE_INTEGER;
      const bEnd = b.endAt ? Date.parse(b.endAt) : Number.MAX_SAFE_INTEGER;
      return aEnd - bEnd;
    });

    const nowMs = Date.now();
    const isEarnableDrop = (d) =>
      d.isTimeBased !== false &&
      !d.isClaimed &&
      (!d.endAt || Date.parse(d.endAt) > nowMs);

    for (const chosen of matches) {
      if (
        Array.isArray(chosen.drops) &&
        chosen.drops.length > 0 &&
        !chosen.drops.some(isEarnableDrop)
      ) {
        continue;
      }
      seenCampaignIds.add(chosen.id);
      const nextDrop =
        chosen.drops.find((d) => isEarnableDrop(d) && !d.canClaim) ||
        chosen.drops.find(isEarnableDrop) ||
        null;

      orderedTargets.push({
        priorityGame: game,
        campaign: chosen,
        nextDrop,
      });
    }
  }

  return orderedTargets;
}

/**
 * Selects the single highest-priority active, uncompleted campaign matching the user's priority game list.
 */
function selectPriorityCampaign(campaigns, priorityGames, opts = {}) {
  return selectPriorityTargets(campaigns, priorityGames, opts)[0] || null;
}

module.exports = {
  normalizeGameName,
  slugifyGameName,
  matchesGameName,
  isGenericDropName,
  normalizeTimeBasedDrop,
  normalizeCampaign,
  extractCampaignsFromGqlPayload,
  extractClaimedBenefitsFromGqlPayload,
  extractClaimedBacklogFromGqlPayload,
  finalizeClaimedBacklog,
  applyClaimedBenefitsToCampaigns,
  preserveCampaignDetails,
  extractLiveChannelsFromGqlPayload,
  selectPriorityTargets,
  selectPriorityCampaign,
};
