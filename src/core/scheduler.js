'use strict';

const { EventEmitter } = require('events');

class Scheduler extends EventEmitter {
  constructor({ providers, store, logger }) {
    super();
    this.providers = providers; // Map<id, BaseProvider>
    this.store = store;
    this.logger = logger;

    this.running = false;
    this.timers = new Map();
    this.busyProviders = new Set();
    this.lastInventorySync = new Map();
    this.lastFullCampaignSync = new Map();
    this.forceFullSync = new Set();
    this.progressTrackers = new Map();
    this.channelCooldowns = new Map();
    this.campaignStallCounts = new Map();
    this.campaignCooldowns = new Map();
    this.campaignCooldownStreaks = new Map();
    this.loggedNeedsLogin = new Set();

    for (const provider of this.providers.values()) {
      provider.on('login', () => {
        this.loggedNeedsLogin.delete(provider.id);
        this.emit('state');
        if (this.running) {
          this.triggerRefresh(provider.id);
        }
      });
    }
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.logger.info('scheduler', 'PieDrops scheduler started.');
    this.emit('state');

    for (const provider of this.providers.values()) {
      if (provider.enabled && !provider.comingSoon) {
        this._scheduleProvider(provider.id, 1500);
      }
    }
  }

  async pause() {
    this.running = false;
    for (const timer of this.timers.values()) {
      clearTimeout(timer);
    }
    this.timers.clear();

    for (const provider of this.providers.values()) {
      if (provider.enabled && !provider.comingSoon) {
        try {
          await provider.stopWatching('Paused by user', { closeIdleWorker: true });
        } catch (err) {
          this.logger.warn(provider.id, `Error while pausing: ${err.message}`);
        }
      }
    }

    this.logger.info('scheduler', 'PieDrops paused.');
    this.emit('state');
  }

  triggerRefresh(providerId = null) {
    const targets = providerId
      ? [this.providers.get(providerId)].filter(Boolean)
      : Array.from(this.providers.values());

    for (const provider of targets) {
      if (!provider.enabled || provider.comingSoon) continue;
      this.forceFullSync.add(provider.id);
      this.loggedNeedsLogin.delete(provider.id);
      if (this.timers.has(provider.id)) {
        clearTimeout(this.timers.get(provider.id));
        this.timers.delete(provider.id);
      }
      this._runCycle(provider).catch((err) => {
        this.logger.error(provider.id, `Refresh cycle failed: ${err.message}`);
      });
    }
  }

  addChannelCooldown(providerId, campaignId, channelLogin, durationMs = 30 * 60 * 1000, now = Date.now()) {
    if (!providerId || !campaignId || !channelLogin) return;
    const key = `${providerId}:${campaignId}:${String(channelLogin).toLowerCase()}`;
    this.channelCooldowns.set(key, now + durationMs);
  }

  getCooldownExclusions(providerId, campaignId, now = Date.now()) {
    const prefix = `${providerId}:${campaignId}:`;
    const excluded = [];
    for (const [key, expiresAt] of this.channelCooldowns.entries()) {
      if (expiresAt <= now) {
        this.channelCooldowns.delete(key);
      } else if (key.startsWith(prefix)) {
        excluded.push(key.slice(prefix.length));
      }
    }
    return excluded;
  }

  addCampaignCooldown(providerId, campaignId, durationMs = 60 * 60 * 1000, now = Date.now()) {
    if (!providerId || !campaignId) return;
    this.campaignCooldowns.set(`${providerId}:${campaignId}`, now + durationMs);
  }

  isCampaignOnCooldown(providerId, campaignId, now = Date.now()) {
    const key = `${providerId}:${campaignId}`;
    const expiresAt = this.campaignCooldowns.get(key);
    if (!expiresAt) return false;
    if (expiresAt <= now) {
      this.campaignCooldowns.delete(key);
      return false;
    }
    return true;
  }

  getEarliestCampaignCooldownRemainingMs(providerId, campaignIds, now = Date.now()) {
    let earliestMs = Infinity;
    for (const id of campaignIds || []) {
      const expiresAt = this.campaignCooldowns.get(`${providerId}:${id}`);
      if (expiresAt && expiresAt > now) {
        const rem = expiresAt - now;
        if (rem < earliestMs) earliestMs = rem;
      }
    }
    return Number.isFinite(earliestMs) ? earliestMs : 0;
  }

  checkProgressStall(provider, current, now = Date.now(), stallThresholdMs = 10 * 60 * 1000) {
    if (!current) {
      this.progressTrackers.delete(provider.id);
      return { stalled: false };
    }
    const campaign = (provider.campaigns || []).find((c) => c.id === current.campaignId);
    if (!campaign) return { stalled: false };

    const hasIncompleteDrop = (campaign.drops || []).some(
      (d) => d.isTimeBased !== false && !d.isClaimed && !d.canClaim
    );
    if (!hasIncompleteDrop) return { stalled: false };

    const totalMinutes = (campaign.drops || []).reduce(
      (sum, d) => sum + (Number(d.currentMinutes) || 0),
      0
    );

    const tracker = this.progressTrackers.get(provider.id);
    if (
      !tracker ||
      tracker.campaignId !== current.campaignId ||
      tracker.channelLogin !== current.channelLogin
    ) {
      this.progressTrackers.set(provider.id, {
        campaignId: current.campaignId,
        channelLogin: current.channelLogin,
        totalMinutes,
        lastAdvanceAt: now,
      });
      return { stalled: false };
    }

    if (totalMinutes > tracker.totalMinutes) {
      tracker.totalMinutes = totalMinutes;
      tracker.lastAdvanceAt = now;
      return { stalled: false, advanced: true };
    }

    if (now - tracker.lastAdvanceAt >= stallThresholdMs) {
      return {
        stalled: true,
        channelLogin: current.channelLogin,
        campaignId: current.campaignId,
      };
    }

    return { stalled: false };
  }

  _scheduleProvider(providerId, delayMs) {
    if (!this.running) return;
    if (this.timers.has(providerId)) {
      clearTimeout(this.timers.get(providerId));
    }
    const timer = setTimeout(() => {
      this.timers.delete(providerId);
      const provider = this.providers.get(providerId);
      if (provider && this.running) {
        this._runCycle(provider).catch((err) => {
          this.logger.error(provider.id, `Scheduled cycle error: ${err.message}`);
          this._scheduleProvider(provider.id, 60_000);
        });
      }
    }, delayMs);
    this.timers.set(providerId, timer);
  }

  async _runCycle(provider) {
    if (this.busyProviders.has(provider.id)) {
      return;
    }
    this.busyProviders.add(provider.id);
    this.emit('state');

    const settings = this.store.getSnapshot();
    const healthIntervalSec = Math.max(60, settings.streamHealthCheckSeconds || 90);
    const inventoryIntervalMs = Math.max(180, settings.checkIntervalSeconds || 300) * 1000;
    const fullCampaignIntervalMs = 20 * 60 * 1000; // Full /drops/campaigns scan every 20 min while watching
    let nextDelaySec = healthIntervalSec;
    let skipReschedule = false;

    try {
      const now = Date.now();
      const forced = this.forceFullSync.has(provider.id);
      this.forceFullSync.delete(provider.id);

      const currentBefore = provider.getCurrentWatch();
      const lastInv = this.lastInventorySync.get(provider.id) || 0;
      const lastFull = this.lastFullCampaignSync.get(provider.id) || 0;
      let fastPathUnhealthyReason = null;

      // FAST PATH: If already watching and neither inventory check nor full sync is due,
      // ONLY run the lightweight DOM health check (zero page reloads, zero disk cache writes!)
      if (
        !forced &&
        currentBefore &&
        provider.loggedIn &&
        now - lastInv < inventoryIntervalMs &&
        now - lastFull < fullCampaignIntervalMs
      ) {
        const expectedCampaign =
          (provider.campaigns || []).find((c) => c.id === currentBefore.campaignId) || {
            id: currentBefore.campaignId,
            gameName: currentBefore.gameName,
          };
        const health = await provider.checkWatchHealth(expectedCampaign);
        if (health.healthy) {
          nextDelaySec = healthIntervalSec;
          return;
        }
        fastPathUnhealthyReason = health.reason || 'unavailable';
        this.logger.warn(
          provider.id,
          `Current stream (${currentBefore.channelLogin}) is ${fastPathUnhealthyReason}. Re-syncing & switching...`
        );
      }

      // 1. Verify login state
      const login = await provider.checkLoginStatus();
      this.emit('state');

      if (!login.loggedIn) {
        if (login.awaitingLogin || provider.status === 'awaiting_login') {
          nextDelaySec = 15;
          return;
        }
        if (login.transientError) {
          this.logger.warn(
            provider.id,
            login.reason || `Temporary error checking ${provider.displayName} session. Retrying in 90s...`
          );
          nextDelaySec = 90;
          return;
        }
        await provider.stopWatching('Waiting for sign-in', {
          closeIdleWorker: true,
        });
        if (!this.loggedNeedsLogin.has(provider.id)) {
          this.loggedNeedsLogin.add(provider.id);
          this.logger.warn(
            provider.id,
            login.reason || `Not signed in to ${provider.displayName}. Click "Sign In" in the dashboard.`
          );
        }
        if (typeof provider.isBrowserVisible === 'function' && provider.isBrowserVisible()) {
          nextDelaySec = 30;
        } else {
          // Park unsigned-in providers so they don't keep spawning/killing Edge in the background;
          // Sign In, Import Token, or Sync Now wakes them immediately.
          skipReschedule = true;
        }
        return;
      }

      this.loggedNeedsLogin.delete(provider.id);

      if (login.needsManualAction) {
        this.logger.warn(
          provider.id,
          login.reason || `${provider.displayName} requires manual verification in the browser window.`
        );
        nextDelaySec = 60;
        return;
      }

      // 2. Sync inventory & auto-claim (only run heavy full campaign discovery when needed)
      const needFullDiscovery =
        forced || !currentBefore || now - lastFull >= fullCampaignIntervalMs;

      if (typeof provider.seedClaimedHistory === 'function') {
        provider.seedClaimedHistory(settings.claimedHistory);
      }

      const syncResult = await provider.syncCampaignsAndClaim({
        autoClaim: settings.autoClaim,
        priorityGames: settings.priorityGames,
        onlyLinkedAccounts: settings.onlyLinkedAccounts,
        skipCampaignDiscovery: !needFullDiscovery,
      });

      this.lastInventorySync.set(provider.id, Date.now());
      if (needFullDiscovery) {
        this.lastFullCampaignSync.set(provider.id, Date.now());
      }

      if (Array.isArray(syncResult.claimed) && syncResult.claimed.length > 0) {
        for (const claim of syncResult.claimed) {
          const recorded = this.store.recordClaimedDrop({
            provider: provider.id,
            ...claim,
          });
          if (recorded) {
            this.logger.success(
              provider.id,
              `Claimed drop: "${recorded.dropName}" (${recorded.gameName})`
            );
          }
        }
      }

      if (Array.isArray(syncResult.recentClaimedBacklog) && syncResult.recentClaimedBacklog.length > 0) {
        this.store.mergeClaimedBacklog(syncResult.recentClaimedBacklog);
      }

      // If paused mid-sync, stop cleanly
      if (!this.running) {
        await provider.stopWatching('Paused', { closeIdleWorker: true });
        return;
      }

      // 3. Get all eligible campaigns ordered by the user's priority game list
      const candidates = provider.selectCandidateTargets({
        priorityGames: settings.priorityGames,
        onlyLinkedAccounts: settings.onlyLinkedAccounts,
      });

      if (candidates.length === 0) {
        await provider.stopWatching('No active uncompleted drops right now for your priority games.', {
          closeIdleWorker: true,
        });
        nextDelaySec = settings.idleCheckIntervalSeconds || 600;
        this.logger.info(
          provider.id,
          `Idle — no active uncompleted drops for your priority games (worker sleeping). Re-checking in ${Math.round(nextDelaySec / 60)} min.`
        );
        return;
      }

      // 4. Find the highest-priority candidate that currently has a healthy live channel
      const current = provider.getCurrentWatch();
      const stall = this.checkProgressStall(provider, current, Date.now());
      if (stall.advanced && current?.campaignId) {
        const key = `${provider.id}:${current.campaignId}`;
        this.campaignStallCounts.delete(key);
        this.campaignCooldownStreaks.delete(key);
      }
      let currentStallCount = 0;
      if (stall.stalled) {
        this.logger.warn(
          provider.id,
          `No drop progress on ${stall.channelLogin} after 10m — switching to another eligible stream`
        );
        this.addChannelCooldown(provider.id, stall.campaignId, stall.channelLogin);
        const stallKey = `${provider.id}:${stall.campaignId}`;
        currentStallCount = (this.campaignStallCounts.get(stallKey) || 0) + 1;
        this.campaignStallCounts.set(stallKey, currentStallCount);
        if (currentStallCount >= 3) {
          this.campaignStallCounts.delete(stallKey);
          const streak = (this.campaignCooldownStreaks.get(stallKey) || 0) + 1;
          this.campaignCooldownStreaks.set(stallKey, streak);
          const cooldownMinutes = Math.min(240, 60 * Math.pow(2, streak - 1));
          this.addCampaignCooldown(provider.id, stall.campaignId, cooldownMinutes * 60 * 1000);
          this.logger.warn(
            provider.id,
            `No drop progress on "${current?.campaignName || stall.campaignId}" across ${currentStallCount} streams — cooling down campaign for ${cooldownMinutes}m to try next priority.`
          );
        }
      }
      let watched = false;
      let skippedByCooldown = 0;

      for (const target of candidates) {
        if (!this.running) {
          await provider.stopWatching('Paused', { closeIdleWorker: true });
          return;
        }
        if (this.isCampaignOnCooldown(provider.id, target.campaign.id)) {
          skippedByCooldown += 1;
          continue;
        }

        // If we are already watching this exact highest-priority campaign, check stream health
        let unhealthyReason = null;
        if (current && current.campaignId === target.campaign.id && !stall.stalled) {
          if (
            fastPathUnhealthyReason &&
            currentBefore &&
            current.channelLogin === currentBefore.channelLogin
          ) {
            unhealthyReason = fastPathUnhealthyReason;
          } else {
            const health = await provider.checkWatchHealth(target.campaign);
            if (health.healthy) {
              watched = true;
              break;
            }
            unhealthyReason = health.reason || 'unavailable';
            this.logger.warn(
              provider.id,
              `Current stream (${current.channelLogin}) is ${unhealthyReason}. Switching channels...`
            );
          }
          // Apply a short cooldown on unhealthy channels (except periodic 3h refresh) so we don't ping-pong
          if (unhealthyReason !== 'periodic 3h memory refresh') {
            this.addChannelCooldown(
              provider.id,
              target.campaign.id,
              current.channelLogin,
              10 * 60 * 1000
            );
          }
        }

        const cooldownLogins = this.getCooldownExclusions(provider.id, target.campaign.id);
        const excludeLogins = Array.from(
          new Set([
            ...(current && current.campaignId === target.campaign.id ? [current.channelLogin] : []),
            ...cooldownLogins,
          ])
        );
        let channel = await provider.findLiveChannel(target.campaign, excludeLogins);
        const isSingleChannelFirstStall =
          stall.stalled &&
          stall.campaignId === target.campaign.id &&
          currentStallCount === 1;
        const allowFallbackToExcluded =
          (!stall.stalled || isSingleChannelFirstStall) &&
          !/switched (game|category)|offline|stream ended/i.test(unhealthyReason || '');
        if (!channel && excludeLogins.length > 0 && allowFallbackToExcluded) {
          channel = await provider.findLiveChannel(target.campaign, []);
          if (channel && isSingleChannelFirstStall) {
            this.progressTrackers.delete(provider.id);
            this.logger.info(
              provider.id,
              `No alternative live stream for "${target.campaign.gameName}" — recycling browser tab and reloading ${channel.displayName || channel.login}.`
            );
          }
        }

        if (channel) {
          await provider.watchChannel(channel, target.campaign, {
            preferredQuality: settings.preferredQuality,
          });
          watched = true;
          break;
        }

        this.logger.warn(
          provider.id,
          `No live participating streams found for "${target.campaign.gameName}" (${target.campaign.name}). Checking next eligible campaign...`
        );
      }

      if (!watched) {
        const names = Array.from(new Set(candidates.map((c) => c.campaign.gameName))).join(', ');
        if (skippedByCooldown === candidates.length) {
          const remainingMs = this.getEarliestCampaignCooldownRemainingMs(
            provider.id,
            candidates.map((c) => c.campaign.id)
          );
          const maxSleepSec = settings.idleCheckIntervalSeconds || 600;
          nextDelaySec = Math.max(
            60,
            Math.min(maxSleepSec, Math.ceil(remainingMs / 1000) || maxSleepSec)
          );
          const sleepMin = Math.max(1, Math.round(nextDelaySec / 60));
          await provider.stopWatching(
            `All matching campaigns (${names}) are on stall cooldown. Retrying in ${sleepMin} min.`,
            { closeIdleWorker: true }
          );
          this.logger.info(
            provider.id,
            `All matching campaigns (${names}) are on stall cooldown — worker sleeping for ${sleepMin} min.`
          );
          return;
        }
        await provider.stopWatching(
          `Active drops found (${names}), but no live drops-enabled streams are online right now. Retrying in 3 min.`,
          { closeIdleWorker: true }
        );
        this.logger.warn(
          provider.id,
          `No live drops-enabled streams found for any matching campaign (${names}). Retrying in 3 min.`
        );
        nextDelaySec = 180;
        return;
      }

      nextDelaySec = healthIntervalSec;
    } catch (err) {
      this.logger.error(provider.id, `Cycle error: ${err.message}`);
      nextDelaySec = 90;
    } finally {
      this.busyProviders.delete(provider.id);
      this.emit('state');
      if (this.running && !skipReschedule) {
        this._scheduleProvider(provider.id, nextDelaySec * 1000);
      }
    }
  }

  getStateSnapshot() {
    const providerStates = {};
    for (const [id, provider] of this.providers.entries()) {
      providerStates[id] = {
        ...provider.getStateSnapshot(),
        busy: this.busyProviders.has(id),
      };
    }
    return {
      running: this.running,
      providers: providerStates,
      settings: this.store.getSnapshot(),
      updatedAt: new Date().toISOString(),
    };
  }

  async shutdown() {
    this.running = false;
    for (const timer of this.timers.values()) {
      clearTimeout(timer);
    }
    this.timers.clear();

    for (const provider of this.providers.values()) {
      try {
        await provider.shutdown();
      } catch {
        // ignore shutdown errors
      }
    }
  }
}

module.exports = { Scheduler };
