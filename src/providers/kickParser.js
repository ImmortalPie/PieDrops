'use strict';

const {
  normalizeGameName,
  slugifyGameName,
  matchesGameName,
} = require('./twitchParser');

const KICK_ASSET_BASE = 'https://ext.cdn.kick.com/';

function resolveKickImageUrl(rawUrl) {
  if (!rawUrl) return null;
  if (rawUrl.startsWith('http://') || rawUrl.startsWith('https://')) return rawUrl;
  return `${KICK_ASSET_BASE}${rawUrl.replace(/^\/+/, '')}`;
}

function normalizeKickReward(rawReward, progressByRewardId = new Map()) {
  if (!rawReward || typeof rawReward !== 'object') return null;

  const id = String(rawReward.id || rawReward.reward_id || `${rawReward.name}-${rawReward.required_units}`);
  const rawRequired = Number(
    rawReward.required_units ?? rawReward.required_minutes ?? rawReward.requiredMinutes ?? 0
  );
  const requiredMinutes = Number.isFinite(rawRequired) && rawRequired > 0 ? rawRequired : 0;
  const isTimeBased = requiredMinutes > 0;

  const prog = progressByRewardId.get(id) || rawReward.progress || rawReward.user_progress || null;
  const rawUnits = Number(
    prog?.progress_units ??
      prog?.current_units ??
      prog?.units ??
      prog?.watched_minutes ??
      prog?.current_minutes ??
      rawReward.progress_units ??
      rawReward.current_units ??
      0
  );

  const statusStr = String(prog?.status || rawReward.status || '').toLowerCase();
  const isClaimed = Boolean(
    prog?.claimed ||
      prog?.is_claimed ||
      prog?.claimed_at ||
      rawReward.claimed ||
      rawReward.is_claimed ||
      statusStr === 'claimed'
  );

  const currentMinutes = isClaimed
    ? requiredMinutes
    : isTimeBased
      ? Math.min(requiredMinutes, Math.max(0, Number.isFinite(rawUnits) ? rawUnits : 0))
      : 0;
  const percent = isClaimed
    ? 100
    : isTimeBased
      ? Math.min(100, Math.round((currentMinutes / requiredMinutes) * 100))
      : 0;
  const canClaim =
    !isClaimed &&
    (statusStr === 'claimable' ||
      statusStr === 'completed' ||
      Boolean(prog?.can_claim) ||
      (isTimeBased && currentMinutes >= requiredMinutes));

  return {
    id,
    name: rawReward.name || (isTimeBased ? `Drop (${requiredMinutes}m)` : 'Drop Reward'),
    hasExactName: Boolean(rawReward.name),
    isTimeBased,
    requiredMinutes,
    currentMinutes,
    percent,
    isClaimed,
    canClaim,
    dropInstanceID: prog?.id || null,
    imageUrl: resolveKickImageUrl(rawReward.image_url),
  };
}

/**
 * Extracts a rewardId -> progress object lookup map from Kick's /api/v1/drops/progress payload.
 * Handles both flat reward progress arrays and nested campaign -> rewards structures.
 */
function extractKickProgressMap(payload) {
  const map = new Map();
  if (!payload || typeof payload !== 'object') return map;

  const list = Array.isArray(payload.data)
    ? payload.data
    : Array.isArray(payload.progress)
      ? payload.progress
      : Array.isArray(payload)
        ? payload
        : [];

  for (const item of list) {
    if (!item || typeof item !== 'object') continue;

    // Nested campaign object containing rewards array
    if (Array.isArray(item.rewards)) {
      for (const r of item.rewards) {
        const rid = String(r?.reward_id || r?.id || '');
        if (rid) map.set(rid, r);
      }
    }

    // Flat reward progress entry
    const rewardId = String(item.reward_id || item.drop_reward_id || '');
    if (rewardId) {
      map.set(rewardId, item);
    }
  }

  return map;
}

function normalizeKickCampaign(raw, progressByRewardId = new Map()) {
  if (!raw || typeof raw !== 'object') return null;

  const gameName = raw.category?.name || raw.game?.name || raw.name || 'Unknown Game';
  const gameSlug = raw.category?.slug || slugifyGameName(gameName);
  const categoryId = raw.category?.id ?? raw.category_id ?? null;
  const status = String(raw.status || 'active').toUpperCase();

  const startsAt = raw.starts_at || raw.start_at || null;
  const endsAt = raw.ends_at || raw.end_at || null;
  const now = Date.now();
  const startMs = startsAt ? Date.parse(startsAt) : NaN;
  const endMs = endsAt ? Date.parse(endsAt) : NaN;
  const hasStarted = !Number.isFinite(startMs) || startMs <= now;
  const hasNotEnded = !Number.isFinite(endMs) || endMs > now;
  const isActive = status === 'ACTIVE' && hasStarted && hasNotEnded;
  const isUpcoming =
    !isActive &&
    hasNotEnded &&
    (status === 'UPCOMING' ||
      status === 'SCHEDULED' ||
      (status === 'ACTIVE' && Number.isFinite(startMs) && startMs > now));

  const allowedChannels = Array.isArray(raw.channels)
    ? raw.channels
        .filter((ch) => ch && (ch.slug || ch.user?.username))
        .map((ch) => ({
          id: ch.id || null,
          login: String(ch.slug || ch.user?.username).toLowerCase(),
          displayName: ch.user?.username || ch.slug,
        }))
    : [];

  const drops = Array.isArray(raw.rewards)
    ? raw.rewards
        .map((r) => normalizeKickReward(r, progressByRewardId))
        .filter(Boolean)
        .sort((a, b) => a.requiredMinutes - b.requiredMinutes)
    : [];

  return {
    id: String(raw.id || `${gameSlug}-${raw.name || 'campaign'}`),
    name: raw.name || `${gameName} Drops`,
    gameName,
    gameSlug,
    hasExactSlug: Boolean(raw.category?.slug),
    categoryId,
    gameBoxArt: resolveKickImageUrl(raw.category?.image_url),
    status,
    isActive,
    isUpcoming,
    startAt: startsAt,
    endAt: endsAt,
    isAccountConnected:
      raw.is_connected !== undefined
        ? Boolean(raw.is_connected)
        : raw.connected !== undefined
          ? Boolean(raw.connected)
          : null,
    accountLinkURL: raw.connect_url || null,
    detailsURL: raw.url || null,
    directoryUrl: gameSlug ? `https://kick.com/category/${encodeURIComponent(gameSlug)}/drops` : null,
    allowedChannels,
    drops,
    hasClaimable: drops.some((d) => d.canClaim),
    completed: drops.length > 0 && drops.every((d) => d.isClaimed),
  };
}

function parseKickCampaignsPayload(campaignsPayload, progressPayload = null) {
  const progressMap = extractKickProgressMap(progressPayload);
  const list = Array.isArray(campaignsPayload?.data)
    ? campaignsPayload.data
    : Array.isArray(campaignsPayload)
      ? campaignsPayload
      : [];

  return list
    .map((raw) => normalizeKickCampaign(raw, progressMap))
    .filter(Boolean);
}

function parseKickLivestreamsPayload(payload) {
  const list = Array.isArray(payload?.data?.livestreams)
    ? payload.data.livestreams
    : Array.isArray(payload?.data)
      ? payload.data
      : [];

  const channels = [];
  for (const stream of list) {
    const slug = stream?.channel?.slug || stream?.slug;
    if (!slug) continue;

    const tags = Array.isArray(stream.tags)
      ? stream.tags.map((t) => String(typeof t === 'string' ? t : t?.name || '').toLowerCase())
      : [];
    const title = String(stream.title || stream.session_title || '');
    const hasDropsTag =
      Boolean(stream.has_drops || stream.drops_enabled) ||
      tags.some((t) => t.includes('drop')) ||
      /\bdrops?\b/i.test(title);

    channels.push({
      login: String(slug).toLowerCase(),
      displayName: stream?.channel?.username || slug,
      title,
      viewersCount: Number(stream.viewer_count || stream.viewers || 0),
      hasDropsTag,
    });
  }

  return channels;
}

function selectKickPriorityTargets(campaigns, priorityGames, { onlyLinkedAccounts = false } = {}) {
  const enabledGames = (priorityGames || []).filter(
    (g) => g && g.enabled !== false && g.providers?.kick !== false
  );
  if (enabledGames.length === 0) return [];

  const activeCampaigns = (campaigns || []).filter((c) => c && c.isActive && !c.completed);
  const orderedTargets = [];
  const seenIds = new Set();

  for (const game of enabledGames) {
    const matches = activeCampaigns.filter((c) => {
      if (seenIds.has(c.id)) return false;
      if (!matchesGameName(c.gameName, game.name)) return false;
      if (onlyLinkedAccounts && c.isAccountConnected === false) return false;
      return true;
    });

    if (matches.length === 0) continue;

    matches.sort((a, b) => {
      const aProgress = a.drops.reduce((sum, d) => sum + d.currentMinutes, 0);
      const bProgress = b.drops.reduce((sum, d) => sum + d.currentMinutes, 0);
      if (aProgress !== bProgress) return bProgress - aProgress;

      const aEnd = a.endAt ? Date.parse(a.endAt) : Number.MAX_SAFE_INTEGER;
      const bEnd = b.endAt ? Date.parse(b.endAt) : Number.MAX_SAFE_INTEGER;
      return aEnd - bEnd;
    });

    for (const chosen of matches) {
      if (
        Array.isArray(chosen.drops) &&
        chosen.drops.length > 0 &&
        !chosen.drops.some((d) => d.isTimeBased !== false && !d.isClaimed)
      ) {
        continue;
      }
      seenIds.add(chosen.id);
      const nextDrop =
        chosen.drops.find((d) => d.isTimeBased !== false && !d.isClaimed && !d.canClaim) ||
        chosen.drops.find((d) => d.isTimeBased !== false && !d.isClaimed) ||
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

module.exports = {
  normalizeGameName,
  matchesGameName,
  resolveKickImageUrl,
  extractKickProgressMap,
  normalizeKickReward,
  normalizeKickCampaign,
  parseKickCampaignsPayload,
  parseKickLivestreamsPayload,
  selectKickPriorityTargets,
};
