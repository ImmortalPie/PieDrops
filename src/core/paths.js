'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT_DIR = path.resolve(__dirname, '..', '..');
const ASSETS_DIR = path.join(ROOT_DIR, 'assets');
const CONFIG_DIR = path.join(ROOT_DIR, 'config');
const DATA_DIR = path.join(ROOT_DIR, 'data');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const SCRIPTS_DIR = path.join(ROOT_DIR, 'scripts');

// Store Edge browser profiles on fast local storage (not Google Drive / cloud sync folders)
// to avoid SQLite lock corruption and syncing hundreds of MB of browser cache.
const LOCAL_APP_DATA =
  process.env.LOCALAPPDATA ||
  path.join(os.homedir(), 'AppData', 'Local');

const LEGACY_RUNTIME_DIR = path.join(LOCAL_APP_DATA, 'DropsMiner');
const RUNTIME_DIR = path.join(LOCAL_APP_DATA, 'PieDrops');
const PROFILES_DIR = path.join(RUNTIME_DIR, 'profiles');
const LEGACY_SETTINGS_PATH = path.join(DATA_DIR, 'settings.json');
const SETTINGS_PATH = path.join(RUNTIME_DIR, 'settings.json');

function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
  return dirPath;
}

function migrateLegacyRuntimeDir(
  runtimeDir = RUNTIME_DIR,
  legacyRuntimeDir = LEGACY_RUNTIME_DIR
) {
  try {
    if (fs.existsSync(runtimeDir) || !fs.existsSync(legacyRuntimeDir)) {
      return false;
    }
    try {
      fs.renameSync(legacyRuntimeDir, runtimeDir);
      return true;
    } catch {
      fs.cpSync(legacyRuntimeDir, runtimeDir, { recursive: true });
      return true;
    }
  } catch {
    return false;
  }
}

function migrateLegacySettingsFile(
  targetPath = SETTINGS_PATH,
  legacyPath = LEGACY_SETTINGS_PATH
) {
  try {
    if (targetPath === SETTINGS_PATH) {
      migrateLegacyRuntimeDir();
    }
    if (fs.existsSync(targetPath) || !fs.existsSync(legacyPath)) {
      return false;
    }
    ensureDir(path.dirname(targetPath));
    fs.copyFileSync(legacyPath, targetPath);
    return true;
  } catch {
    return false;
  }
}

function getProfileDir(providerId) {
  migrateLegacyRuntimeDir();
  return ensureDir(path.join(PROFILES_DIR, providerId));
}

function getDashboardProfileDir() {
  migrateLegacyRuntimeDir();
  return ensureDir(path.join(PROFILES_DIR, '_dashboard'));
}

module.exports = {
  ROOT_DIR,
  ASSETS_DIR,
  CONFIG_DIR,
  DATA_DIR,
  PUBLIC_DIR,
  SCRIPTS_DIR,
  LEGACY_RUNTIME_DIR,
  RUNTIME_DIR,
  PROFILES_DIR,
  APP_ICON_PATH: path.join(ASSETS_DIR, 'piedrops.ico'),
  PROVIDERS_CONFIG_PATH: path.join(CONFIG_DIR, 'providers.json'),
  LEGACY_SETTINGS_PATH,
  SETTINGS_PATH,
  ensureDir,
  migrateLegacyRuntimeDir,
  migrateLegacySettingsFile,
  getProfileDir,
  getDashboardProfileDir,
};
