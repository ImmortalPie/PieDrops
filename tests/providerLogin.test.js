'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Logger } = require('../src/core/logger');
const { TwitchProvider } = require('../src/providers/twitchProvider');
const { KickProvider } = require('../src/providers/kickProvider');

test('TwitchProvider preserves awaiting_login while login window is open and emits login on cookie', async () => {
  const logger = new Logger();
  const provider = new TwitchProvider({
    config: { enabled: true, displayName: 'Twitch', urls: { login: 'https://www.twitch.tv/login' } },
    logger,
  });

  let cookies = [];
  provider.session = {
    visible: true,
    isRunning: () => true,
    ensureStarted: async () => {},
    setVisible: async (v) => { provider.session.visible = v; },
    watchTab: {
      getCookies: async () => cookies,
      bringToFront: async () => {},
      navigate: async () => {},
    },
    close: async () => {},
  };

  provider.status = 'awaiting_login';
  const waiting = await provider.checkLoginStatus();
  assert.equal(waiting.loggedIn, false);
  assert.equal(waiting.awaitingLogin, true);
  assert.equal(provider.status, 'awaiting_login');

  let loginEmitted = false;
  provider.on('login', () => { loginEmitted = true; });
  cookies = [
    { name: 'auth-token', value: 'secret-token' },
    { name: 'login', value: 'frienduser' },
  ];
  provider.startLoginPolling(10, 5);
  await new Promise((r) => setTimeout(r, 50));

  assert.equal(provider.loggedIn, true);
  assert.equal(provider.username, 'frienduser');
  assert.equal(provider.status, 'idle');
  assert.equal(provider.session.visible, false);
  assert.equal(loginEmitted, true);
  provider.stopLoginPolling();
});

test('KickProvider preserves awaiting_login without opening control tab until cookie appears', async () => {
  const logger = new Logger();
  const provider = new KickProvider({
    config: { enabled: true, displayName: 'Kick', urls: { home: 'https://kick.com/' } },
    logger,
  });

  let controlTabCalls = 0;
  provider.session = {
    visible: true,
    isRunning: () => true,
    ensureStarted: async () => {},
    setVisible: async (v) => { provider.session.visible = v; },
    withControlTab: async () => {
      controlTabCalls += 1;
      return { loggedIn: false };
    },
    watchTab: {
      getCookies: async () => [],
    },
    close: async () => {},
  };

  provider.status = 'awaiting_login';
  const waiting = await provider.checkLoginStatus();
  assert.equal(waiting.loggedIn, false);
  assert.equal(waiting.awaitingLogin, true);
  assert.equal(provider.status, 'awaiting_login');
  assert.equal(controlTabCalls, 0);
});

test('Providers skip launching Edge on checkLoginStatus when no saved profile exists', async () => {
  const logger = new Logger();
  for (const ProviderClass of [TwitchProvider, KickProvider]) {
    const provider = new ProviderClass({
      config: { enabled: true, displayName: ProviderClass.name, urls: {} },
      logger,
    });

    let started = 0;
    provider.session = {
      visible: false,
      isRunning: () => false,
      hasSavedProfile: () => false,
      ensureStarted: async () => {
        started += 1;
      },
      close: async () => {},
    };

    const res = await provider.checkLoginStatus();
    assert.equal(res.loggedIn, false);
    assert.equal(provider.status, 'needs_login');
    assert.equal(started, 0);
  }
});
