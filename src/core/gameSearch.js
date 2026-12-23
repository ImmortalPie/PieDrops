'use strict';

const TWITCH_PUBLIC_CLIENT_ID = 'kimne78kx3ncx6brgo4mv6wki5h1ko';
const CACHE_TTL_MS = 5 * 60 * 1000;

function normalizeKey(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/[™®©:'"’`\-_.]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function collectLocalCampaignGames(providers, query) {
  const normQuery = normalizeKey(query);
  if (!normQuery) return [];

  const byKey = new Map();
  for (const [providerId, provider] of providers.entries()) {
    const campaigns = Array.isArray(provider.campaigns) ? provider.campaigns : [];
    for (const c of campaigns) {
      const name = String(c.gameName || '').trim();
      if (!name) continue;
      const key = normalizeKey(name);
      if (!key.includes(normQuery)) continue;

      const existing = byKey.get(key);
      if (existing) {
        if (!existing.providers.includes(providerId)) {
          existing.providers.push(providerId);
        }
        if (!existing.boxArt && c.boxArtURL) {
          existing.boxArt = c.boxArtURL;
        }
      } else {
        byKey.set(key, {
          name,
          boxArt: c.boxArtURL || null,
          hasLiveDrops: true,
          providers: [providerId],
        });
      }
    }
  }
  return Array.from(byKey.values());
}

class GameSearchService {
  constructor({ providers, fetchImpl = fetch } = {}) {
    this.providers = providers;
    this.fetchImpl = fetchImpl;
    this.cache = new Map(); // queryKey -> { expiresAt, items }
  }

  async _fetchTwitchCategories(query) {
    const twitch = this.providers?.get('twitch');
    const gqlUrl = twitch?.config?.gql?.searchUrl || 'https://gql.twitch.tv/gql';

    const body = JSON.stringify({
      query:
        'query SearchCategories($query: String!) { searchCategories(query: $query, first: 10) { edges { node { id name displayName boxArtURL(width: 52, height: 72) } } } }',
      variables: { query },
    });

    const res = await this.fetchImpl(gqlUrl, {
      method: 'POST',
      headers: {
        'Client-Id': TWITCH_PUBLIC_CLIENT_ID,
        'Content-Type': 'application/json',
      },
      body,
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return [];
    const json = await res.json();
    const edges = json?.data?.searchCategories?.edges || [];
    return edges
      .map((e) => e?.node)
      .filter((n) => n && (n.displayName || n.name))
      .map((n) => ({
        name: String(n.displayName || n.name).trim(),
        boxArt: n.boxArtURL || null,
        hasLiveDrops: false,
        providers: ['twitch'],
      }));
  }

  async _searchLiveCategories(query) {
    const cacheKey = query.toLowerCase();
    const cached = this.cache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.items;
    }

    let items = [];
    try {
      items = await this._fetchTwitchCategories(query);
    } catch {
      items = [];
    }

    this.cache.set(cacheKey, {
      expiresAt: Date.now() + CACHE_TTL_MS,
      items,
    });
    return items;
  }

  async search(rawQuery, limit = 10) {
    const query = String(rawQuery || '').trim();
    if (query.length < 2) return [];

    const localItems = collectLocalCampaignGames(this.providers, query);
    const liveItems = await this._searchLiveCategories(query);

    const merged = new Map();
    for (const item of localItems) {
      const key = normalizeKey(item.name);
      merged.set(key, { ...item, providers: [...item.providers] });
    }

    for (const item of liveItems) {
      const key = normalizeKey(item.name);
      const existing = merged.get(key);
      if (existing) {
        if (!existing.boxArt && item.boxArt) {
          existing.boxArt = item.boxArt;
        }
        for (const p of item.providers) {
          if (!existing.providers.includes(p)) {
            existing.providers.push(p);
          }
        }
      } else {
        merged.set(key, { ...item, providers: [...item.providers] });
      }
    }

    const normQuery = normalizeKey(query);
    const results = Array.from(merged.values());
    results.sort((a, b) => {
      if (a.hasLiveDrops !== b.hasLiveDrops) return a.hasLiveDrops ? -1 : 1;
      const aStarts = normalizeKey(a.name).startsWith(normQuery) ? 0 : 1;
      const bStarts = normalizeKey(b.name).startsWith(normQuery) ? 0 : 1;
      if (aStarts !== bStarts) return aStarts - bStarts;
      return a.name.localeCompare(b.name);
    });

    return results.slice(0, limit);
  }
}

module.exports = { GameSearchService };
