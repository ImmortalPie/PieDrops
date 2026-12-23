'use strict';

const fs = require('fs');
const { PROVIDERS_CONFIG_PATH } = require('../core/paths');
const { TwitchProvider } = require('./twitchProvider');
const { KickProvider } = require('./kickProvider');

const PROVIDER_CLASSES = {
  twitch: TwitchProvider,
  kick: KickProvider,
};

function loadProvidersConfig() {
  const raw = fs.readFileSync(PROVIDERS_CONFIG_PATH, 'utf8');
  return JSON.parse(raw);
}

function createProviders({ logger }) {
  const configMap = loadProvidersConfig();
  const providers = new Map();

  for (const [id, ProviderClass] of Object.entries(PROVIDER_CLASSES)) {
    const providerConfig = configMap[id] || { enabled: false, displayName: id };
    providers.set(id, new ProviderClass({ config: providerConfig, logger }));
  }

  return providers;
}

module.exports = { createProviders, loadProvidersConfig };
