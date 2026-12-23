'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync, spawn } = require('child_process');

const USER_CHOICE_KEY =
  'HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoice';

function getBrowserCandidatesByName() {
  const pf = process.env['ProgramFiles'] || 'C:\\Program Files';
  const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const localAppData = process.env.LOCALAPPDATA || '';

  return {
    chrome: [
      path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    ],
    brave: [
      path.join(pf, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
      path.join(pf86, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
      path.join(localAppData, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
    ],
    edge: [
      path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(localAppData, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    ],
    vivaldi: [
      path.join(localAppData, 'Vivaldi', 'Application', 'vivaldi.exe'),
      path.join(pf, 'Vivaldi', 'Application', 'vivaldi.exe'),
    ],
    opera: [
      path.join(localAppData, 'Programs', 'Opera', 'opera.exe'),
      path.join(pf, 'Opera', 'opera.exe'),
    ],
  };
}

function detectDefaultChromiumKey() {
  if (process.platform !== 'win32') return null;
  try {
    const out = execFileSync(
      'reg.exe',
      ['query', USER_CHOICE_KEY, '/v', 'ProgId'],
      { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }
    );
    const match = out.match(/ProgId\s+REG_SZ\s+(\S+)/i);
    const progId = match ? match[1] : '';
    if (/^ChromeHTML/i.test(progId)) return 'chrome';
    if (/^BraveHTML/i.test(progId)) return 'brave';
    if (/^MSEdgeHTM/i.test(progId)) return 'edge';
    if (/^VivaldiHTM/i.test(progId)) return 'vivaldi';
    if (/^OperaStable/i.test(progId)) return 'opera';
  } catch {
    // ignore registry lookup errors
  }
  return null;
}

function findBrowserExecutable() {
  const candidates = [];

  const browserEnv = process.env.PIEDROPS_BROWSER || process.env.DROPS_MINER_BROWSER;
  if (browserEnv) {
    candidates.push(browserEnv);
  }

  const byName = getBrowserCandidatesByName();
  const preferred = detectDefaultChromiumKey();
  const order = ['edge', 'chrome', 'brave'];

  if (preferred && byName[preferred]) {
    candidates.push(...byName[preferred]);
  }
  for (const key of order) {
    if (key !== preferred && byName[key]) {
      candidates.push(...byName[key]);
    }
  }

  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) {
      return candidate;
    }
  }

  throw new Error(
    'Could not find Microsoft Edge or Google Chrome. Set PIEDROPS_BROWSER to your Chromium browser executable path.'
  );
}

function openInDefaultBrowser(url) {
  const target = String(url || '').trim();
  if (!/^https?:\/\//i.test(target)) {
    throw new Error('Only http(s) URLs can be opened in the default browser.');
  }

  if (process.platform === 'win32') {
    const child = spawn('cmd.exe', ['/c', 'start', '""', target], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();
    return true;
  }

  const cmd = process.platform === 'darwin' ? 'open' : 'xdg-open';
  const child = spawn(cmd, [target], {
    detached: true,
    stdio: 'ignore',
  });
  child.unref();
  return true;
}

module.exports = {
  findBrowserExecutable,
  openInDefaultBrowser,
  detectDefaultChromiumKey,
};
