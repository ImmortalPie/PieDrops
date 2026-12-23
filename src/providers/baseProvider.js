'use strict';

const { EventEmitter } = require('events');

class BaseProvider extends EventEmitter {
  constructor({ id, config, logger }) {
    super();
    this.id = id;
    this.config = config || {};
    this.logger = logger;
    this.displayName = this.config.displayName || id;
    this.enabled = Boolean(this.config.enabled);
    this.comingSoon = Boolean(this.config.comingSoon);

    this.status = this.comingSoon ? 'coming_soon' : 'idle';
    this.statusMessage = null;
    this.loggedIn = false;
    this.username = null;
    this.needsManualAction = false;
    this.manualActionReason = null;
    this.campaigns = [];
    this.currentWatch = null;
    this.lastSyncAt = null;
    this._loginPollTimer = null;
  }

  startLoginPolling(intervalMs = 2500, maxAttempts = 240) {
    this.stopLoginPolling();
    let attempts = 0;

    const tick = async () => {
      this._loginPollTimer = null;
      if (this.status !== 'awaiting_login' || attempts >= maxAttempts) {
        return;
      }
      attempts += 1;
      try {
        const res = await this.checkLoginStatus();
        if (res?.loggedIn) {
          this.emit('login');
          return;
        }
      } catch {
        // ignore transient polling errors while user is signing in
      }
      if (this.status === 'awaiting_login' && attempts < maxAttempts) {
        this._loginPollTimer = setTimeout(tick, intervalMs);
      }
    };

    this._loginPollTimer = setTimeout(tick, intervalMs);
  }

  stopLoginPolling() {
    if (this._loginPollTimer) {
      clearTimeout(this._loginPollTimer);
      this._loginPollTimer = null;
    }
  }

  async checkLoginStatus() {
    throw new Error(`${this.id}: checkLoginStatus() not implemented`);
  }

  async openLogin() {
    throw new Error(`${this.id}: openLogin() not implemented`);
  }

  async syncCampaignsAndClaim() {
    throw new Error(`${this.id}: syncCampaignsAndClaim() not implemented`);
  }

  selectCandidateTargets() {
    throw new Error(`${this.id}: selectCandidateTargets() not implemented`);
  }

  _pickBestChannel(candidates, excludedSet, preferDropsTag) {
    const unique = new Map();
    for (const c of candidates) {
      if (!c?.login) continue;
      const login = c.login.toLowerCase();
      if (excludedSet.has(login)) continue;
      if (!unique.has(login) || (c.viewersCount || 0) > (unique.get(login).viewersCount || 0)) {
        unique.set(login, { ...c, login });
      }
    }

    const list = Array.from(unique.values());
    if (list.length === 0) return null;

    list.sort((a, b) => {
      if (preferDropsTag && Boolean(a.hasDropsTag) !== Boolean(b.hasDropsTag)) {
        return a.hasDropsTag ? -1 : 1;
      }
      return (b.viewersCount || 0) - (a.viewersCount || 0);
    });

    return list[0];
  }

  async findLiveChannel() {
    throw new Error(`${this.id}: findLiveChannel() not implemented`);
  }

  async watchChannel() {
    throw new Error(`${this.id}: watchChannel() not implemented`);
  }

  async checkWatchHealth() {
    return { healthy: false, reason: 'Not implemented' };
  }

  async stopWatching() {
    this.currentWatch = null;
    if (!this.comingSoon) this.status = 'idle';
  }

  async capturePreview() {
    return null;
  }

  async setBrowserVisible() {
    return false;
  }

  isBrowserVisible() {
    return false;
  }

  getCurrentWatch() {
    return this.currentWatch ? structuredClone(this.currentWatch) : null;
  }

  getStateSnapshot() {
    return {
      id: this.id,
      displayName: this.displayName,
      enabled: this.enabled,
      comingSoon: this.comingSoon,
      status: this.status,
      statusMessage: this.statusMessage,
      loggedIn: this.loggedIn,
      username: this.username,
      needsManualAction: this.needsManualAction,
      manualActionReason: this.manualActionReason,
      browserVisible: this.isBrowserVisible(),
      currentWatch: this.getCurrentWatch(),
      campaigns: this.campaigns,
      lastSyncAt: this.lastSyncAt,
    };
  }

  async shutdown() {
    // Subclasses override to close browser sessions cleanly
  }
}

module.exports = { BaseProvider };
