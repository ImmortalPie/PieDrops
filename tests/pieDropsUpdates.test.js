'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { markProfileCleanExit } = require('../src/core/browserSession');
const { migrateLegacyRuntimeDir } = require('../src/core/paths');
const { UpdateChecker, compareSemver, parseGithubRepo } = require('../src/core/updater');

test('markProfileCleanExit rewrites Crashed state to Normal without disturbing other keys', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'piedrops-prefs-'));
  try {
    const defaultDir = path.join(tmpDir, 'Default');
    fs.mkdirSync(defaultDir, { recursive: true });
    const prefsPath = path.join(defaultDir, 'Preferences');
    fs.writeFileSync(
      prefsPath,
      JSON.stringify({
        profile: {
          name: 'TwitchWorker',
          exit_type: 'Crashed',
          exited_cleanly: false,
        },
        browser: { has_seen_welcome_page: true },
      }),
      'utf8'
    );

    const changed = markProfileCleanExit(tmpDir);
    assert.equal(changed, true);

    const updated = JSON.parse(fs.readFileSync(prefsPath, 'utf8'));
    assert.equal(updated.profile.exit_type, 'Normal');
    assert.equal(updated.profile.exited_cleanly, true);
    assert.equal(updated.profile.name, 'TwitchWorker');
    assert.equal(updated.browser.has_seen_welcome_page, true);

    // Missing profile returns false without throwing
    assert.equal(markProfileCleanExit(path.join(tmpDir, 'missing')), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('compareSemver and parseGithubRepo handle v-prefixed tags, bumps, and URLs', () => {
  assert.equal(compareSemver('1.0.0', 'v1.0.0'), 0);
  assert.equal(compareSemver('1.0.0', 'v1.0.1'), -1);
  assert.equal(compareSemver('1.0.0', 'v1.1.0'), -1);
  assert.equal(compareSemver('1.2.3', 'v2.0.0'), -1);
  assert.equal(compareSemver('1.2.0', 'v1.1.9'), 1);

  assert.equal(parseGithubRepo('https://github.com/ImmortalPie/PieDrops.git'), 'ImmortalPie/PieDrops');
  assert.equal(parseGithubRepo('https://github.com/YOUR_GITHUB_USER/PieDrops'), null);
});

test('UpdateChecker handles 404, release assets, and network errors gracefully', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'piedrops-upd-'));
  try {
    const pkgPath = path.join(tmpDir, 'package.json');
    fs.writeFileSync(
      pkgPath,
      JSON.stringify({
        name: 'pie-drops',
        version: '1.0.0',
        repository: { type: 'git', url: 'https://github.com/ImmortalPie/PieDrops.git' },
      }),
      'utf8'
    );

    // 404 -> no releases published yet
    const checker404 = new UpdateChecker({
      packageJsonPath: pkgPath,
      fetchImpl: async () => ({ status: 404, ok: false }),
    });
    const res404 = await checker404.checkForUpdates({ force: true });
    assert.equal(res404.updateAvailable, false);
    assert.equal(res404.message, 'No releases published yet.');
    assert.equal(res404.error, null);

    // Newer release with PieDrops-Portable.zip asset
    const checkerNew = new UpdateChecker({
      packageJsonPath: pkgPath,
      fetchImpl: async () => ({
        status: 200,
        ok: true,
        json: async () => ({
          tag_name: 'v1.2.0',
          html_url: 'https://github.com/ImmortalPie/PieDrops/releases/tag/v1.2.0',
          body: 'New features',
          assets: [
            {
              name: 'PieDrops-Portable.zip',
              browser_download_url: 'https://github.com/ImmortalPie/PieDrops/releases/download/v1.2.0/PieDrops-Portable.zip',
            },
          ],
        }),
      }),
    });
    const resNew = await checkerNew.checkForUpdates({ force: true });
    assert.equal(resNew.updateAvailable, true);
    assert.equal(resNew.latestVersion, '1.2.0');
    assert.equal(
      resNew.downloadUrl,
      'https://github.com/ImmortalPie/PieDrops/releases/download/v1.2.0/PieDrops-Portable.zip'
    );

    // Offline / network error
    const checkerErr = new UpdateChecker({
      packageJsonPath: pkgPath,
      fetchImpl: async () => {
        throw new Error('ENOTFOUND');
      },
    });
    const resErr = await checkerErr.checkForUpdates({ force: true });
    assert.equal(resErr.updateAvailable, false);
    assert.match(resErr.error, /ENOTFOUND/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('migrateLegacyRuntimeDir moves legacy DropsMiner directory when PieDrops does not exist', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'piedrops-mig-'));
  try {
    const legacyDir = path.join(tmpDir, 'DropsMiner');
    const newDir = path.join(tmpDir, 'PieDrops');
    fs.mkdirSync(path.join(legacyDir, 'profiles', 'twitch'), { recursive: true });
    fs.writeFileSync(path.join(legacyDir, 'profiles', 'twitch', 'cookie.txt'), 'ok', 'utf8');

    const migrated = migrateLegacyRuntimeDir(newDir, legacyDir);
    assert.equal(migrated, true);
    assert.equal(fs.existsSync(path.join(newDir, 'profiles', 'twitch', 'cookie.txt')), true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
