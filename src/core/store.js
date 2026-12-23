'use strict';

const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { ensureDir, SETTINGS_PATH } = require('./paths');

const DEFAULT_SETTINGS = {
  port: 47821,
  autoStartWatching: true,
  autoClaim: true,
  onlyLinkedAccounts: false,
  checkIntervalSeconds: 180,
  idleCheckIntervalSeconds: 600,
  streamHealthCheckSeconds: 75,
  showPreviewByDefault: false,
  openDashboardOnStart: true,
  startMinimizedToTray: true,
  checkForUpdatesOnStart: true,
  preferredQuality: '160p30',
  priorityGames: [],
  claimedHistory: [],
};

function normalizeGameEntry(input) {
  if (typeof input === 'string') {
    const name = input.trim();
    if (!name) return null;
    return {
      id: `game-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      name,
      enabled: true,
      providers: { twitch: true, kick: true },
    };
  }
  if (!input || typeof input !== 'object' || !String(input.name || '').trim()) {
    return null;
  }
  return {
    id: String(input.id || `game-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`),
    name: String(input.name).trim(),
    enabled: input.enabled !== false,
    providers: {
      twitch: input.providers?.twitch !== false,
      kick: input.providers?.kick !== false,
    },
  };
}

class Store extends EventEmitter {
  constructor(filePath = SETTINGS_PATH) {
    super();
    this.filePath = filePath;
    this.data = this._load();
  }

  _load() {
    ensureDir(path.dirname(this.filePath));
    if (!fs.existsSync(this.filePath)) {
      const initial = structuredClone(DEFAULT_SETTINGS);
      this._writeAtomic(initial);
      return initial;
    }

    try {
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw);
      const merged = {
        ...structuredClone(DEFAULT_SETTINGS),
        ...parsed,
      };
      merged.priorityGames = Array.isArray(parsed.priorityGames)
        ? parsed.priorityGames.map(normalizeGameEntry).filter(Boolean)
        : [];
      const rawClaimed = Array.isArray(parsed.claimedHistory) ? parsed.claimedHistory : [];
      merged.claimedHistory = this._dedupeClaimedHistory(rawClaimed);
      if (merged.claimedHistory.length !== rawClaimed.length) {
        this._writeAtomic(merged);
      }
      return merged;
    } catch {
      const fallback = structuredClone(DEFAULT_SETTINGS);
      this._writeAtomic(fallback);
      return fallback;
    }
  }

  _writeAtomic(data) {
    ensureDir(path.dirname(this.filePath));
    const tmpPath = `${this.filePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmpPath, this.filePath);
  }

  save() {
    this._writeAtomic(this.data);
    this.emit('change', this.getSnapshot());
  }

  getSnapshot() {
    return structuredClone(this.data);
  }

  updateSettings(patch) {
    const allowedNumeric = [
      'checkIntervalSeconds',
      'idleCheckIntervalSeconds',
      'streamHealthCheckSeconds',
    ];
    const allowedBoolean = [
      'autoStartWatching',
      'autoClaim',
      'onlyLinkedAccounts',
      'showPreviewByDefault',
      'openDashboardOnStart',
      'startMinimizedToTray',
      'checkForUpdatesOnStart',
    ];

    for (const key of allowedNumeric) {
      if (patch[key] !== undefined) {
        const val = Number(patch[key]);
        if (Number.isFinite(val) && val >= 30 && val <= 3600) {
          this.data[key] = Math.round(val);
        }
      }
    }
    for (const key of allowedBoolean) {
      if (patch[key] !== undefined) {
        this.data[key] = Boolean(patch[key]);
      }
    }
    if (typeof patch.preferredQuality === 'string' && patch.preferredQuality.trim()) {
      this.data.preferredQuality = patch.preferredQuality.trim();
    }

    this.save();
    return this.getSnapshot();
  }

  addGame(nameOrEntry) {
    const entry = normalizeGameEntry(nameOrEntry);
    if (!entry) throw new Error('Game name cannot be empty.');

    const exists = this.data.priorityGames.find(
      (g) => g.name.toLowerCase() === entry.name.toLowerCase()
    );
    if (exists) {
      exists.enabled = true;
      this.save();
      return exists;
    }

    this.data.priorityGames.push(entry);
    this.save();
    return entry;
  }

  updateGame(id, patch) {
    const idx = this.data.priorityGames.findIndex((g) => g.id === id);
    if (idx === -1) throw new Error('Game not found.');

    const current = this.data.priorityGames[idx];
    if (typeof patch.name === 'string' && patch.name.trim()) {
      current.name = patch.name.trim();
    }
    if (patch.enabled !== undefined) {
      current.enabled = Boolean(patch.enabled);
    }
    if (patch.providers && typeof patch.providers === 'object') {
      current.providers = {
        ...current.providers,
        ...patch.providers,
      };
    }

    this.save();
    return current;
  }

  removeGame(id) {
    const before = this.data.priorityGames.length;
    this.data.priorityGames = this.data.priorityGames.filter((g) => g.id !== id);
    if (this.data.priorityGames.length !== before) {
      this.save();
      return true;
    }
    return false;
  }

  reorderGames(orderedIds) {
    if (!Array.isArray(orderedIds)) throw new Error('orderedIds must be an array.');
    const byId = new Map(this.data.priorityGames.map((g) => [g.id, g]));
    const next = [];
    for (const id of orderedIds) {
      const item = byId.get(id);
      if (item) {
        next.push(item);
        byId.delete(id);
      }
    }
    for (const leftover of byId.values()) {
      next.push(leftover);
    }
    this.data.priorityGames = next;
    this.save();
    return this.data.priorityGames;
  }

  _dedupeClaimedHistory(list) {
    const deduped = [];
    const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;

    // Sort newest first so we keep the most recent timestamp for any duplicate
    const sorted = [...list].sort(
      (a, b) => (Date.parse(b?.claimedAt || 0) || 0) - (Date.parse(a?.claimedAt || 0) || 0)
    );

    for (const raw of sorted) {
      if (!raw || !raw.dropName) continue;
      const rawMs = Date.parse(raw.claimedAt || 0) || 0;
      const nameKey = String(raw.dropName).trim().toLowerCase();
      const provider = raw.provider || 'twitch';

      const dup = deduped.some((existing) => {
        if (existing.id && raw.id && existing.id === raw.id) return true;
        if ((existing.provider || 'twitch') !== provider) return false;
        if (String(existing.dropName || '').trim().toLowerCase() !== nameKey) return false;
        const exMs = Date.parse(existing.claimedAt || 0) || 0;
        return Math.abs(exMs - rawMs) < sevenDaysMs;
      });

      if (!dup) {
        deduped.push(raw);
      }
    }

    return deduped.slice(0, 200);
  }

  recordClaimedDrop(claim) {
    const entry = {
      id: claim.id || `claim-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      provider: claim.provider,
      gameName: claim.gameName || 'Unknown Game',
      campaignName: claim.campaignName || '',
      dropName: claim.dropName || 'Drop Reward',
      claimedAt: claim.claimedAt || new Date().toISOString(),
    };

    const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
    const entryMs = Date.parse(entry.claimedAt) || Date.now();
    const nameKey = entry.dropName.trim().toLowerCase();

    const duplicate = this.data.claimedHistory.some((c) => {
      if (c.id === entry.id) return true;
      if (c.provider !== entry.provider) return false;
      if (String(c.dropName || '').trim().toLowerCase() !== nameKey) return false;
      const cMs = Date.parse(c.claimedAt) || 0;
      return Math.abs(cMs - entryMs) < sevenDaysMs;
    });
    if (duplicate) return null;

    this.data.claimedHistory.unshift(entry);
    if (this.data.claimedHistory.length > 200) {
      this.data.claimedHistory.length = 200;
    }
    this.save();
    return entry;
  }

  mergeClaimedBacklog(items) {
    if (!Array.isArray(items) || items.length === 0) return 0;
    const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
    let changed = false;

    for (const raw of items) {
      if (!raw?.dropName) continue;
      const entry = {
        id: raw.id || `claim-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        provider: raw.provider || 'twitch',
        gameName: raw.gameName || 'Twitch',
        campaignName: raw.campaignName || '',
        dropName: raw.dropName,
        claimedAt: raw.claimedAt || new Date().toISOString(),
      };

      const entryMs = Date.parse(entry.claimedAt) || 0;
      const nameKey = entry.dropName.trim().toLowerCase();
      const existingIdx = this.data.claimedHistory.findIndex((c) => {
        if (c.id === entry.id) return true;
        if (
          c.provider === entry.provider &&
          String(c.dropName || '').trim().toLowerCase() === nameKey
        ) {
          const cMs = Date.parse(c.claimedAt) || 0;
          return Math.abs(cMs - entryMs) < sevenDaysMs;
        }
        return false;
      });

      if (existingIdx === -1) {
        this.data.claimedHistory.push(entry);
        changed = true;
      } else {
        // Enrich gameName / campaignName / canonical Twitch id if needed
        const existing = this.data.claimedHistory[existingIdx];
        if (
          (existing.gameName === 'Twitch' || existing.gameName === 'Unknown Game') &&
          entry.gameName &&
          entry.gameName !== 'Twitch'
        ) {
          existing.gameName = entry.gameName;
          changed = true;
        }
        if (!existing.campaignName && entry.campaignName) {
          existing.campaignName = entry.campaignName;
          changed = true;
        }
      }
    }

    if (changed) {
      this.data.claimedHistory = this._dedupeClaimedHistory(this.data.claimedHistory);
      this.save();
    }
    return changed ? this.data.claimedHistory.length : 0;
  }

  clearClaimedHistory() {
    this.data.claimedHistory = [];
    this.save();
  }
}

module.exports = { Store, DEFAULT_SETTINGS, normalizeGameEntry };
