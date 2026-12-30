'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { ROOT_DIR } = require('./paths');

const CACHE_TTL_MS = 15 * 60 * 1000;

function isTrustedDownloadUrl(url) {
  try {
    const parsed = new URL(String(url || ''));
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return host === 'github.com' || host.endsWith('.githubusercontent.com');
  } catch {
    return false;
  }
}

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
    installDir = ROOT_DIR,
    tempDir = os.tmpdir(),
    repoOverride = process.env.PIEDROPS_UPDATE_REPO || '',
    fetchImpl = globalThis.fetch,
    spawnImpl = spawn,
    platform = process.platform,
    isPm2 = process.env.pm_id !== undefined,
    minInstallerBytes = 100 * 1024,
    cacheTtlMs = CACHE_TTL_MS,
  } = {}) {
    this.packageJsonPath = packageJsonPath;
    this.installDir = installDir;
    this.tempDir = tempDir;
    this.repoOverride = repoOverride;
    this.fetchImpl = fetchImpl;
    this.spawnImpl = spawnImpl;
    this.platform = platform;
    this.isPm2 = Boolean(isPm2);
    this.minInstallerBytes = minInstallerBytes;
    this.cacheTtlMs = cacheTtlMs;

    const meta = readPackageMetadata(this.packageJsonPath);
    this.currentVersion = meta.version;
    this.repo = parseGithubRepo(this.repoOverride || meta.repoRaw);
    this.lastResult = null;
    this.lastCheckedAtMs = 0;
    this.installing = false;
    this.installProgress = null;
  }

  canAutoUpdate() {
    return this.platform === 'win32' && !this.isPm2;
  }

  getSnapshot() {
    const base = this.lastResult
      ? { ...this.lastResult }
      : {
          currentVersion: this.currentVersion,
          latestVersion: null,
          updateAvailable: false,
          releaseUrl: null,
          downloadUrl: null,
          setupDownloadUrl: null,
          portableDownloadUrl: null,
          releaseNotes: '',
          checkedAt: null,
          message: null,
          error: null,
        };
    return {
      ...base,
      canAutoUpdate: this.canAutoUpdate(),
      installing: this.installing,
      installProgress: this.installProgress ? { ...this.installProgress } : null,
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
      const setupAsset = assets.find((a) =>
        /PieDrops-Setup\.exe$/i.test(String(a?.name || ''))
      );
      const zipAsset = assets.find((a) =>
        /PieDrops-Portable\.zip$/i.test(String(a?.name || ''))
      );
      const releaseUrl = payload.html_url || `https://github.com/${this.repo}/releases`;
      const setupDownloadUrl = setupAsset?.browser_download_url || null;
      const portableDownloadUrl = zipAsset?.browser_download_url || null;
      const downloadUrl = setupDownloadUrl || portableDownloadUrl || releaseUrl;

      const result = {
        currentVersion: this.currentVersion,
        latestVersion,
        updateAvailable,
        releaseUrl,
        downloadUrl,
        setupDownloadUrl,
        portableDownloadUrl,
        releaseNotes: String(payload.body || '').trim(),
        checkedAt,
        message: updateAvailable
          ? `Update available: v${latestVersion}`
          : "You're up to date.",
        error: null,
      };
      this.lastResult = result;
      this.lastCheckedAtMs = now;
      return this.getSnapshot();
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
  async installUpdate({ port = 47821, onProgress } = {}) {
    if (this.installing) {
      throw new Error('An update is already being installed.');
    }
    if (!this.canAutoUpdate()) {
      throw new Error(
        this.isPm2
          ? 'Automatic EXE updates are disabled when running under PM2. Pull and restart via PM2 instead.'
          : 'Automatic EXE updates are only supported on Windows.'
      );
    }

    let info = this.lastResult;
    if (!info || !info.setupDownloadUrl) {
      info = await this.checkForUpdates({ force: true });
    }
    if (!info?.updateAvailable) {
      throw new Error('PieDrops is already up to date.');
    }
    if (!info.setupDownloadUrl) {
      throw new Error('No PieDrops-Setup.exe installer was attached to this release.');
    }
    if (!isTrustedDownloadUrl(info.setupDownloadUrl)) {
      throw new Error('Refusing to download update from an untrusted URL.');
    }

    this.installing = true;
    const emitProgress = (progress) => {
      this.installProgress = { ...progress };
      if (typeof onProgress === 'function') {
        try {
          onProgress(this.installProgress);
        } catch {
          // ignore callback errors
        }
      }
    };

    const safeVer = String(info.latestVersion || 'latest').replace(/[^0-9a-zA-Z._-]/g, '');
    const installerPath = path.join(this.tempDir, `PieDrops-Setup-${safeVer}-${Date.now()}.exe`);

    try {
      emitProgress({
        stage: 'downloading',
        percent: 0,
        message: `Downloading PieDrops v${info.latestVersion}...`,
      });

      const res = await this.fetchImpl(info.setupDownloadUrl, {
        headers: { 'User-Agent': `PieDrops/${this.currentVersion}` },
        redirect: 'follow',
      });
      if (!res.ok) {
        throw new Error(`Download failed (HTTP ${res.status}).`);
      }
      if (res.url && !isTrustedDownloadUrl(res.url)) {
        throw new Error('Download redirected to an untrusted host.');
      }

      const totalBytes = Number(res.headers?.get?.('content-length') || 0);
      let downloadedBytes = 0;

      if (res.body && typeof res.body.getReader === 'function') {
        const reader = res.body.getReader();
        const ws = fs.createWriteStream(installerPath);
        let lastReportedPct = -1;
        let lastReportedAt = 0;
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            const chunk = Buffer.from(value);
            downloadedBytes += chunk.length;
            if (!ws.write(chunk)) {
              await new Promise((resolve) => ws.once('drain', resolve));
            }
            const pct = totalBytes > 0 ? Math.min(99, Math.round((downloadedBytes / totalBytes) * 100)) : null;
            const now = Date.now();
            if ((pct !== null && pct - lastReportedPct >= 5) || now - lastReportedAt >= 350) {
              lastReportedPct = pct ?? lastReportedPct;
              lastReportedAt = now;
              emitProgress({
                stage: 'downloading',
                percent: pct,
                downloadedBytes,
                totalBytes,
                message:
                  pct !== null
                    ? `Downloading PieDrops v${info.latestVersion}... ${pct}%`
                    : `Downloading PieDrops v${info.latestVersion}... (${(downloadedBytes / 1048576).toFixed(1)} MB)`,
              });
            }
          }
          await new Promise((resolve, reject) => {
            ws.on('finish', resolve);
            ws.on('error', reject);
            ws.end();
          });
        } catch (err) {
          ws.destroy();
          throw err;
        }
      } else {
        const buf = Buffer.from(await res.arrayBuffer());
        downloadedBytes = buf.length;
        fs.writeFileSync(installerPath, buf);
      }

      // Verify downloaded PE executable header (MZ) and minimum size
      const stat = fs.statSync(installerPath);
      const header = Buffer.alloc(2);
      const fd = fs.openSync(installerPath, 'r');
      try {
        fs.readSync(fd, header, 0, 2, 0);
      } finally {
        fs.closeSync(fd);
      }
      if (stat.size < this.minInstallerBytes || header[0] !== 0x4d || header[1] !== 0x5a) {
        throw new Error('Downloaded installer appears invalid or incomplete.');
      }

      emitProgress({
        stage: 'installing',
        percent: 100,
        message: `Installing v${info.latestVersion} and restarting PieDrops...`,
      });

      const installerArgs = [
        '--silent',
        '--dir',
        this.installDir,
        '--wait-pid',
        String(process.pid),
        '--port',
        String(port),
        '--no-shortcuts',
      ];
      const child = this.spawnImpl(installerPath, installerArgs, {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
      if (child && typeof child.unref === 'function') {
        child.unref();
      }

      return {
        ok: true,
        restarting: true,
        latestVersion: info.latestVersion,
        installerPath,
      };
    } catch (err) {
      try {
        if (fs.existsSync(installerPath)) fs.unlinkSync(installerPath);
      } catch {
        // ignore cleanup errors
      }
      this.installing = false;
      emitProgress({
        stage: 'error',
        error: err.message,
        message: `Update failed: ${err.message}`,
      });
      throw err;
    }
  }
}

module.exports = {
  UpdateChecker,
  compareSemver,
  parseGithubRepo,
  readPackageMetadata,
  isTrustedDownloadUrl,
};
