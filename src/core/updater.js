'use strict';

const fs = require('fs');
const path = require('path');
const { ROOT_DIR } = require('./paths');

const CACHE_TTL_MS = 15 * 60 * 1000;

function readPackageMetadata(pkgPath = path.join(ROOT_DIR, 'package.json')) {
  try {
    const raw = fs.readFileSync(pkgPath, 'utf8');
    const parsed = JSON.parse(raw);
    const version = String(parsed.version || '1.0.0').replace(/^v/i, '').trim();
    const repoRaw =
      typeof parsed.repository === 'string'
        ? parsed.repository
        : parsed.repository?.url || '';
    return { version, repoRaw };
  } catch {
    return { version: '1.0.0', repoRaw: '' };
  }
}

function parseGithubRepo(input) {
  const raw = String(input || '').trim();
  if (!raw) return null;

  let slug = '';
  const urlMatch = raw.match(/github\.com[:/]([^/\s]+\/[^/\s#?]+)/i);
  if (urlMatch) {
    slug = urlMatch[1];
  } else if (/^[^/\s]+\/[^/\s]+$/.test(raw)) {
    slug = raw;
  }

  slug = slug.replace(/\.git$/i, '').replace(/\/+$/, '');
  if (!slug || !slug.includes('/')) return null;

  const [owner, repo] = slug.split('/');
  if (!owner || !repo || /YOUR_GITHUB_USER/i.test(owner)) {
    return null;
  }
  return `${owner}/${repo}`;
}

function parseSemverParts(version) {
  const clean = String(version || '')
    .trim()
    .replace(/^v/i, '')
    .split('-')[0]
    .split('+')[0];
  if (!clean) return [0, 0, 0];
  const parts = clean.split('.').map((n) => {
    const num = Number.parseInt(n, 10);
    return Number.isFinite(num) && num >= 0 ? num : 0;
  });
  while (parts.length < 3) parts.push(0);
  return parts.slice(0, 3);
}

/**
 * Returns -1 if current < latest, 0 if equal, 1 if current > latest.
 */
function compareSemver(current, latest) {
  const a = parseSemverParts(current);
  const b = parseSemverParts(latest);
  for (let i = 0; i < 3; i++) {
    if (a[i] < b[i]) return -1;
    if (a[i] > b[i]) return 1;
  }
  return 0;
}

class UpdateChecker {
  constructor({
    packageJsonPath = path.join(ROOT_DIR, 'package.json'),
    repoOverride = process.env.PIEDROPS_UPDATE_REPO || '',
    fetchImpl = globalThis.fetch,
    cacheTtlMs = CACHE_TTL_MS,
  } = {}) {
    this.packageJsonPath = packageJsonPath;
    this.repoOverride = repoOverride;
    this.fetchImpl = fetchImpl;
    this.cacheTtlMs = cacheTtlMs;

    const meta = readPackageMetadata(this.packageJsonPath);
    this.currentVersion = meta.version;
    this.repo = parseGithubRepo(this.repoOverride || meta.repoRaw);
    this.lastResult = null;
    this.lastCheckedAtMs = 0;
  }

  getSnapshot() {
    if (this.lastResult) {
      return { ...this.lastResult };
    }
    return {
      currentVersion: this.currentVersion,
      latestVersion: null,
      updateAvailable: false,
      releaseUrl: null,
      downloadUrl: null,
      releaseNotes: '',
      checkedAt: null,
      message: null,
      error: null,
    };
  }

  async checkForUpdates({ force = false } = {}) {
    const now = Date.now();
    if (!force && this.lastResult && now - this.lastCheckedAtMs < this.cacheTtlMs) {
      return this.getSnapshot();
    }

    const meta = readPackageMetadata(this.packageJsonPath);
    this.currentVersion = meta.version;
    this.repo = parseGithubRepo(this.repoOverride || meta.repoRaw);
    const checkedAt = new Date(now).toISOString();

    if (!this.repo) {
      const result = {
        currentVersion: this.currentVersion,
        latestVersion: null,
        updateAvailable: false,
        releaseUrl: null,
        downloadUrl: null,
        releaseNotes: '',
        checkedAt,
        message: null,
        error: 'GitHub repository not configured yet.',
      };
      this.lastResult = result;
      this.lastCheckedAtMs = now;
      return { ...result };
    }

    try {
      const res = await this.fetchImpl(
        `https://api.github.com/repos/${this.repo}/releases/latest`,
        {
          headers: {
            Accept: 'application/vnd.github+json',
            'User-Agent': `PieDrops/${this.currentVersion}`,
          },
        }
      );

      if (res.status === 404) {
        const result = {
          currentVersion: this.currentVersion,
          latestVersion: this.currentVersion,
          updateAvailable: false,
          releaseUrl: `https://github.com/${this.repo}/releases`,
          downloadUrl: null,
          releaseNotes: '',
          checkedAt,
          message: 'No releases published yet.',
          error: null,
        };
        this.lastResult = result;
        this.lastCheckedAtMs = now;
        return { ...result };
      }

      if (res.status === 403 || res.status === 429) {
        if (this.lastResult) {
          return {
            ...this.lastResult,
            error: 'GitHub API rate limit reached. Showing last known result.',
          };
        }
        return {
          currentVersion: this.currentVersion,
          latestVersion: null,
          updateAvailable: false,
          releaseUrl: `https://github.com/${this.repo}/releases`,
          downloadUrl: null,
          releaseNotes: '',
          checkedAt,
          message: null,
          error: 'GitHub API rate limit reached. Please try again later.',
        };
      }

      if (!res.ok) {
        throw new Error(`GitHub returned HTTP ${res.status}`);
      }

      const payload = await res.json();
      const latestVersion = String(payload.tag_name || '').replace(/^v/i, '').trim() || this.currentVersion;
      const updateAvailable = compareSemver(this.currentVersion, latestVersion) < 0;
      const assets = Array.isArray(payload.assets) ? payload.assets : [];
      const zipAsset = assets.find((a) =>
        /PieDrops-Portable\.zip$/i.test(String(a?.name || ''))
      );
      const releaseUrl = payload.html_url || `https://github.com/${this.repo}/releases`;
      const downloadUrl = zipAsset?.browser_download_url || releaseUrl;

      const result = {
        currentVersion: this.currentVersion,
        latestVersion,
        updateAvailable,
        releaseUrl,
        downloadUrl,
        releaseNotes: String(payload.body || '').trim(),
        checkedAt,
        message: updateAvailable
          ? `Update available: v${latestVersion}`
          : "You're up to date.",
        error: null,
      };
      this.lastResult = result;
      this.lastCheckedAtMs = now;
      return { ...result };
    } catch (err) {
      if (this.lastResult) {
        return {
          ...this.lastResult,
          error: `Could not check for updates (${err.message}).`,
        };
      }
      return {
        currentVersion: this.currentVersion,
        latestVersion: null,
        updateAvailable: false,
        releaseUrl: `https://github.com/${this.repo}/releases`,
        downloadUrl: null,
        releaseNotes: '',
        checkedAt,
        message: null,
        error: `Could not check for updates (${err.message}).`,
      };
    }
  }
}

module.exports = {
  UpdateChecker,
  compareSemver,
  parseGithubRepo,
  readPackageMetadata,
};
