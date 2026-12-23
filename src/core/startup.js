'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { ROOT_DIR } = require('./paths');

const RUN_KEY_PATH = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const RUN_VALUE_NAME = 'PieDrops';
const LEGACY_RUN_VALUE_NAMES = ['DropsMiner', 'Drops Miner'];

function buildStartupCommand(rootDir = ROOT_DIR) {
  const exePath = path.join(rootDir, 'PieDrops.exe');
  if (fs.existsSync(exePath)) {
    return `"${exePath}" --startup`;
  }
  const vbsPath = path.join(rootDir, 'Start PieDrops (Silent).vbs');
  return `wscript.exe "${vbsPath}" --startup`;
}

function deleteRunValue(name) {
  try {
    execFileSync(
      'reg.exe',
      ['delete', RUN_KEY_PATH, '/v', name, '/f'],
      { windowsHide: true, stdio: 'ignore' }
    );
  } catch {
    // Ignore if value does not exist
  }
}

function getStartWithWindows() {
  if (process.platform !== 'win32') {
    return false;
  }
  try {
    const out = execFileSync(
      'reg.exe',
      ['query', RUN_KEY_PATH, '/v', RUN_VALUE_NAME],
      { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }
    );
    return out.includes(RUN_VALUE_NAME);
  } catch {
    return false;
  }
}

function setStartWithWindows(enabled) {
  if (process.platform !== 'win32') {
    return false;
  }
  const shouldEnable = Boolean(enabled);
  if (shouldEnable) {
    const cmd = buildStartupCommand(ROOT_DIR);
    execFileSync(
      'reg.exe',
      ['add', RUN_KEY_PATH, '/v', RUN_VALUE_NAME, '/t', 'REG_SZ', '/d', cmd, '/f'],
      { windowsHide: true, stdio: 'ignore' }
    );
    for (const legacyName of LEGACY_RUN_VALUE_NAMES) {
      deleteRunValue(legacyName);
    }
    return true;
  }

  deleteRunValue(RUN_VALUE_NAME);
  for (const legacyName of LEGACY_RUN_VALUE_NAMES) {
    deleteRunValue(legacyName);
  }
  return false;
}

module.exports = {
  RUN_KEY_PATH,
  RUN_VALUE_NAME,
  LEGACY_RUN_VALUE_NAMES,
  buildStartupCommand,
  getStartWithWindows,
  setStartWithWindows,
};
