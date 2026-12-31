'use strict';

const { BaseProvider } = require('./baseProvider');
const { BrowserSession, sleep } = require('../core/browserSession');
const {
  extractCampaignsFromGqlPayload,
  extractClaimedBenefitsFromGqlPayload,
  extractClaimedBacklogFromGqlPayload,
  finalizeClaimedBacklog,
  applyClaimedBenefitsToCampaigns,
  preserveCampaignDetails,
  extractLiveChannelsFromGqlPayload,
  selectPriorityTargets,
  normalizeGameName,
  matchesGameName,
} = require('./twitchParser');

const IGNORED_STREAM_GAME_LABELS = /^stream(ing)?\s+together$/i;

function detectStreamGameSwitch(gameLinks, expectedCampaign) {
  if (!expectedCampaign?.gameName || !Array.isArray(gameLinks) || gameLinks.length === 0) {
    return null;
  }

  const realLinks = gameLinks.filter((link) => {
    const text = String(link?.text || '').trim();
    if (!text) return false;
    if (IGNORED_STREAM_GAME_LABELS.test(text)) return false;
    return true;
  });

  if (realLinks.length === 0) return null;

  const expectedSlug = expectedCampaign.gameSlug
    ? String(expectedCampaign.gameSlug).toLowerCase()
    : null;

  const matchesExpected = realLinks.some((link) => {
    if (matchesGameName(link.text, expectedCampaign.gameName)) return true;
    if (expectedSlug && link.href) {
      const m = String(link.href).match(/\/directory\/(?:category|game)\/([^/?#]+)/i);
      if (m && decodeURIComponent(m[1]).toLowerCase() === expectedSlug) {
        return true;
      }
    }
    return false;
  });

  if (matchesExpected) return null;

  const categoryLink =
    realLinks.find((link) => /\/directory\/(?:category|game)\//i.test(String(link.href || ''))) ||
    realLinks[0];
  return categoryLink?.text || null;
}

class TwitchProvider extends BaseProvider {
  constructor({ config, logger }) {
    super({ id: 'twitch', config, logger });
    this.session = new BrowserSession('twitch', logger, {
      muteAudio: this.config.player?.muteBrowserAudio !== false,
    });
    this.campaignMap = new Map();
    this.claimedBenefitsMap = new Map();
    this.claimedBacklogMap = new Map();
    this.resolvedSlugCache = new Map();
  }

  /**
   * Seeds claimedBenefitsMap from persisted claimedHistory so drops claimed
   * beyond Twitch's 20-item Inventory window stay marked as completed across restarts.
   */
  seedClaimedHistory(claimedHistory = []) {
    if (!Array.isArray(claimedHistory)) return;
    for (const entry of claimedHistory) {
      if (!entry || entry.provider !== 'twitch') continue;
      const id = String(entry.id || '');
      if (!id.startsWith('twitch-')) continue;
      const benefitId = id.slice('twitch-'.length).trim();
      if (!benefitId) continue;
      const awardedMs = entry.claimedAt ? Date.parse(entry.claimedAt) : 0;
      if (!Number.isFinite(awardedMs) || awardedMs <= 0) continue;
      const prev = this.claimedBenefitsMap.get(benefitId) || 0;
      if (awardedMs > prev) {
        this.claimedBenefitsMap.set(benefitId, awardedMs);
      }
    }
  }

  isBrowserVisible() {
    return this.session.visible;
  }

  async setBrowserVisible(visible) {
    if (!this.session.isRunning()) {
      if (!visible) return false;
      await this.session.ensureStarted({ startVisible: true });
      return true;
    }
    await this.session.setVisible(visible, { preserveUrl: Boolean(this.currentWatch) });
    if (this.session.watchTab && this.currentWatch) {
      await this._ensureStreamPlaying(this.session.watchTab);
    }
    return this.session.visible;
  }

  async openLogin() {
    await this.session.ensureStarted({ startVisible: true });
    await this.session.setVisible(true);
    this.status = 'awaiting_login';
    this.logger.info('twitch', 'Opening Twitch sign-in page in browser window...');
    await this.session.watchTab.bringToFront();
    await this.session.watchTab.navigate(this.config.urls.login, 1500);
    this.startLoginPolling();
    return { opened: true };
  }

  async importSessionToken(rawToken) {
    let token = String(rawToken || '').trim().replace(/^["']|["']$/g, '');
    token = token.replace(/^auth-token=/i, '').trim();
    if (!token) {
      throw new Error('Session token cannot be empty.');
    }

    await this.session.ensureStarted({ startVisible: false });
    await this.session.watchTab.send('Network.setCookie', {
      name: 'auth-token',
      value: token,
      domain: '.twitch.tv',
      path: '/',
      secure: true,
      httpOnly: false,
      sameSite: 'None',
    });

    const status = await this.checkLoginStatus();
    if (status.loggedIn) {
      this.logger.success('twitch', `Imported Twitch session token (${this.username}).`);
      this.emit('login', status);
    }
    return status;
  }

  async checkLoginStatus() {
    if (
      !this.session.isRunning() &&
      (this.status === 'awaiting_login' ||
        (typeof this.session.hasSavedProfile === 'function' && !this.session.hasSavedProfile()))
    ) {
      this.stopLoginPolling();
      this.loggedIn = false;
      this.username = null;
      this.status = 'needs_login';
      this.needsManualAction = false;
      this.manualActionReason = null;
      return {
        loggedIn: false,
        awaitingLogin: false,
        username: null,
        needsManualAction: false,
        reason: 'Please click "Sign In to Twitch" in the dashboard to log in.',
      };
    }

    await this.session.ensureStarted({ startVisible: false });

    const cookies = await this.session.watchTab.getCookies([
      'https://www.twitch.tv',
      'https://twitch.tv',
    ]);
    const authCookie = cookies.find((c) => c.name === 'auth-token' && c.value);
    const loginCookie = cookies.find((c) => c.name === 'login' && c.value);
    const twilightCookie = cookies.find((c) => c.name === 'twilight-user' && c.value);

    let username = loginCookie?.value || null;
    if (!username && twilightCookie?.value) {
      try {
        const parsed = JSON.parse(decodeURIComponent(twilightCookie.value));
        username = parsed.displayName || parsed.login || null;
      } catch {
        // ignore cookie parse issues
      }
    }

    if (!authCookie) {
      const awaiting =
        this.status === 'awaiting_login' &&
        this.session.isRunning() &&
        this.session.visible;
      this.loggedIn = false;
      this.username = null;
      this.status = awaiting ? 'awaiting_login' : 'needs_login';
      this.needsManualAction = false;
      this.manualActionReason = null;
      return {
        loggedIn: false,
        awaitingLogin: awaiting,
        username: null,
        needsManualAction: false,
        reason: awaiting
          ? 'Waiting for Twitch sign-in to complete in the browser window...'
          : 'Please click "Sign In to Twitch" in the dashboard to log in.',
      };
    }

    this.stopLoginPolling();
    this.loggedIn = true;
    this.username = username || 'Twitch User';
    this.needsManualAction = false;
    this.manualActionReason = null;
    if (this.status === 'needs_login' || this.status === 'awaiting_login') {
      this.status = 'idle';
      // Hide window automatically once user finishes signing in
      if (this.session.visible && !this.currentWatch) {
        await this.session.setVisible(false, { preserveUrl: false });
      }
    }

    return {
      loggedIn: true,
      username: this.username,
      needsManualAction: false,
      reason: null,
    };
  }

  async _detectManualVerification(tab) {
    try {
      const check = await tab.evaluate(`(() => {
        const url = window.location.href.toLowerCase();
        const text = (document.body?.innerText || '').toLowerCase();
        const hasCaptcha = Boolean(
          document.querySelector('iframe[src*="arkose"], iframe[src*="captcha"], iframe[src*="turnstile"]')
        );
        const onLoginPage = url.includes('/login') || url.includes('/passport');
        const verifyPrompt =
          text.includes('verify your identity') ||
          text.includes('security check') ||
          text.includes('enter the verification code');
        return { hasCaptcha, onLoginPage, verifyPrompt };
      })()`);

      if (check?.hasCaptcha || check?.verifyPrompt) {
        this.needsManualAction = true;
        this.manualActionReason =
          'Twitch requested manual verification. Click "Show Browser" to complete it.';
        this.status = 'needs_attention';
        return true;
      }
      if (check?.onLoginPage) {
        this.loggedIn = false;
        this.status = 'needs_login';
        return true;
      }
    } catch {
      // ignore evaluation errors during transitions
    }
    return false;
  }

  async syncCampaignsAndClaim({
    autoClaim = true,
    priorityGames = [],
    skipCampaignDiscovery = false,
  } = {}) {
    return this.session.withControlTab(async (tab) => {
      const gqlMatch = this.config.gql?.endpointSubstring || 'gql.twitch.tv/gql';

      // Block heavy ad/tracker scripts on the temporary control tab too
      await tab.setBlockedUrls([
        '*://*.amazon-adsystem.com/*',
        '*://*.doubleclick.net/*',
        '*://*.googlesyndication.com/*',
        '*://*.scorecardresearch.com/*',
        '*://*.imrworldwide.com/*',
        '*://*.moatads.com/*',
        '*://*.ext-twitch.tv/*',
      ]);

      // When doing a fast inventory-only sync, start from existing campaignMap so we keep full campaign metadata
      const freshMap =
        skipCampaignDiscovery && this.campaignMap.size > 0
          ? new Map(Array.from(this.campaignMap.entries()).map(([k, v]) => [k, structuredClone(v)]))
          : new Map();
      const stopListening = tab.addNetworkJsonListener(
        (url) => url.includes(gqlMatch),
        (json) => {
          extractCampaignsFromGqlPayload(json, freshMap);
          extractClaimedBenefitsFromGqlPayload(json, this.claimedBenefitsMap);
          extractClaimedBacklogFromGqlPayload(json, this.claimedBacklogMap);
        }
      );

      const claimed = [];

      try {
        // 1. Load Inventory first to read exact current progress & claim completed drops
        this.logger.info('twitch', 'Checking Twitch Drops inventory...');
        await tab.navigate(this.config.urls.inventory, 3200);

        if (await this._detectManualVerification(tab)) {
          return { campaigns: this.campaigns, claimed };
        }

        if (autoClaim) {
          // Apply already-claimed benefits before checking what is still claimable
          applyClaimedBenefitsToCampaigns(freshMap, this.claimedBenefitsMap);
          const beforeClaimedIds = new Set(this.claimedBenefitsMap.keys());

          // Snapshot GQL claimable drops before clicking so we record exact reward & game names
          const pendingGqlClaims = [];
          for (const camp of freshMap.values()) {
            for (const drop of camp.drops || []) {
              if (drop.canClaim && !drop.isClaimed) {
                pendingGqlClaims.push({
                  dropId: drop.id,
                  benefitIds: drop.benefitIds || [],
                  dropName: drop.name,
                  gameName: camp.gameName,
                  campaignName: camp.name,
                  imageUrl: drop.imageUrl || null,
                });
              }
            }
          }

          const domClaims = await this._clickClaimButtonsOnInventory(tab, pendingGqlClaims);
          if (domClaims.length > 0) {
            // Give Twitch a moment to persist claims and re-fetch inventory so we confirm real claims
            await sleep(2500);
            await tab.navigate(this.config.urls.inventory, 2500);
            applyClaimedBenefitsToCampaigns(freshMap, this.claimedBenefitsMap);

            for (const item of domClaims) {
              const newlyAwardedByBenefit =
                Array.isArray(item.benefitIds) &&
                item.benefitIds.some(
                  (bid) => this.claimedBenefitsMap.has(String(bid)) && !beforeClaimedIds.has(String(bid))
                );
              const confirmedInFreshMap = item.dropId
                ? Array.from(freshMap.values()).some((c) =>
                    (c.drops || []).some((d) => d.id === item.dropId && d.isClaimed)
                  )
                : false;

              if (newlyAwardedByBenefit || confirmedInFreshMap) {
                const canonicalId =
                  Array.isArray(item.benefitIds) && item.benefitIds.length === 1
                    ? `twitch-${item.benefitIds[0]}`
                    : undefined;
                claimed.push({
                  ...(canonicalId ? { id: canonicalId } : {}),
                  dropName: item.dropName,
                  gameName: item.gameName,
                  campaignName: item.campaignName,
                  imageUrl: item.imageUrl || null,
                });
              }
            }
          }
        }

        // 2. Load All Active Campaigns only on full discovery sync (saves huge CPU & Defender disk churn)
        if (!skipCampaignDiscovery || freshMap.size === 0) {
          this.logger.info('twitch', 'Scanning active Twitch Drops campaigns...');
          await tab.navigate(this.config.urls.campaigns, 3200);

          if (await this._detectManualVerification(tab)) {
            return { campaigns: this.campaigns, claimed };
          }

          // Fallback DOM scrape if passive GQL capture missed campaigns (e.g. cached render)
          if (freshMap.size === 0) {
            const domCampaigns = await this._scrapeCampaignsFromDom(tab);
            for (const c of domCampaigns) {
              freshMap.set(c.id, c);
            }
          }

          // 3. Expand accordion rows for matching priority games so Twitch loads DropCampaignDetails
          const enabledPriorityGames = (priorityGames || []).filter(
            (g) => g && g.enabled !== false && g.providers?.twitch !== false
          );
          if (enabledPriorityGames.length > 0) {
            const matchingCampaigns = Array.from(freshMap.values()).filter(
              (c) =>
                c.isActive &&
                enabledPriorityGames.some((g) => matchesGameName(c.gameName, g.name))
            );
            const matchingGameNames = Array.from(
              new Set(matchingCampaigns.map((c) => c.gameName))
            );
            const matchingCampaignIds = matchingCampaigns.map((c) => c.id);

            if (matchingGameNames.length > 0) {
              await this._expandPriorityCampaignDetails(
                tab,
                matchingGameNames,
                freshMap,
                matchingCampaignIds
              );
            }
          }
        }

        // Preserve any previously-fetched DropCampaignDetails (benefitIds, allowedChannels, exact names)
        // so a slow or transient GQL miss during full discovery never regresses a completed campaign.
        preserveCampaignDetails(freshMap, this.campaignMap);

        // Cache any exact slugs discovered from GQL
        for (const c of freshMap.values()) {
          if (c.hasExactSlug && c.gameSlug) {
            this.resolvedSlugCache.set(normalizeGameName(c.gameName), c.gameSlug);
          } else {
            const cached = this.resolvedSlugCache.get(normalizeGameName(c.gameName));
            if (cached) {
              c.gameSlug = cached;
              c.hasExactSlug = true;
            }
          }
        }

        // Mark any drops whose benefits are already in Twitch's claimed inventory as completed
        applyClaimedBenefitsToCampaigns(freshMap, this.claimedBenefitsMap);

        this.campaignMap = freshMap;
        this.campaigns = Array.from(freshMap.values())
          .filter((c) => c.isActive || c.isUpcoming)
          .sort((a, b) => {
            if (Boolean(a.isActive) !== Boolean(b.isActive)) return a.isActive ? -1 : 1;
            if (a.hasClaimable !== b.hasClaimable) return a.hasClaimable ? -1 : 1;
            return a.gameName.localeCompare(b.gameName);
          });

        this.lastSyncAt = new Date().toISOString();

        // Update currentWatch progress metadata if we are watching one of these campaigns
        if (this.currentWatch) {
          const matched = this.campaigns.find((c) => c.id === this.currentWatch.campaignId);
          if (matched) {
            this.currentWatch.drops = matched.drops;
            this.currentWatch.campaignName = matched.name;
            this.currentWatch.campaignStartAt = matched.startAt || this.currentWatch.campaignStartAt || null;
            this.currentWatch.campaignEndAt = matched.endAt || this.currentWatch.campaignEndAt || null;
            this.currentWatch.gameName = matched.gameName;
          }
        }

        const recentClaimedBacklog = finalizeClaimedBacklog(
          this.claimedBacklogMap,
          this.campaignMap,
          20
        );

        const activeCount = this.campaigns.filter((c) => c.isActive).length;
        const upcomingCount = this.campaigns.filter((c) => c.isUpcoming).length;
        this.logger.info(
          'twitch',
          upcomingCount > 0
            ? `Synced ${activeCount} active and ${upcomingCount} upcoming Twitch drop campaign(s).`
            : `Synced ${activeCount} active Twitch drop campaign(s).`
        );
        return { campaigns: this.campaigns, claimed, recentClaimedBacklog };
      } finally {
        stopListening();
      }
    });
  }

  _getMissingDetailCampaignIds(freshMap, campaignIds = []) {
    return campaignIds.filter((id) => {
      const c = freshMap.get(id);
      if (!c || !Array.isArray(c.drops) || c.drops.length === 0) return false;
      return c.drops.some((d) => !Array.isArray(d.benefitIds) || d.benefitIds.length === 0);
    });
  }

  async _waitForCampaignDetails(freshMap, campaignIds, maxWaitMs = 4500) {
    if (!Array.isArray(campaignIds) || campaignIds.length === 0) return [];
    const deadline = Date.now() + maxWaitMs;
    let missing = this._getMissingDetailCampaignIds(freshMap, campaignIds);
    while (missing.length > 0 && Date.now() < deadline) {
      await sleep(250);
      missing = this._getMissingDetailCampaignIds(freshMap, campaignIds);
    }
    return missing;
  }

  async _expandPriorityCampaignDetails(tab, gameNames, freshMap, priorityCampaignIds = []) {
    try {
      const targetNamesJson = JSON.stringify(gameNames.map((n) => n.toLowerCase()));
      const clickMatchingAccordions = () =>
        tab.evaluate(`(async () => {
          const targets = new Set(${targetNamesJson});
          const clicked = [];
          const buttons = Array.from(document.querySelectorAll('button'));

          for (const btn of buttons) {
            if (!btn.isConnected) continue;
            const lines = (btn.innerText || '')
              .split('\\n')
              .map((l) => l.trim())
              .filter(Boolean);
            if (lines.length === 0) continue;
            const heading = lines[0].toLowerCase();
            if (!targets.has(heading)) continue;

            // Only expand if not already expanded
            if (btn.getAttribute('aria-expanded') !== 'true') {
              btn.scrollIntoView({ block: 'center' });
              btn.click();
              clicked.push(lines[0]);
              await new Promise((r) => setTimeout(r, 900));
            }
          }

          // Capture any participating category directory links rendered inside expanded cards
          const categoryLinks = Array.from(document.querySelectorAll('a[href*="/directory/category/"]'))
            .map((a) => ({
              href: a.getAttribute('href') || '',
              text: (a.innerText || '').trim(),
            }));

          return { clicked, categoryLinks };
        })()`);

      let expandedInfo = await clickMatchingAccordions();
      let allClicked = Array.isArray(expandedInfo?.clicked) ? [...expandedInfo.clicked] : [];
      let categoryLinks = Array.isArray(expandedInfo?.categoryLinks)
        ? [...expandedInfo.categoryLinks]
        : [];

      // Wait for all DropCampaignDetails GQL responses (and async CDP getResponseBody calls) to settle
      let missingIds = await this._waitForCampaignDetails(freshMap, priorityCampaignIds, 4500);

      // If any priority campaign still lacks details (e.g. DOM shifted/re-rendered while expanding),
      // re-query buttons once and click any remaining collapsed matching accordions.
      if (missingIds.length > 0) {
        const retryInfo = await clickMatchingAccordions();
        if (Array.isArray(retryInfo?.clicked) && retryInfo.clicked.length > 0) {
          allClicked.push(...retryInfo.clicked);
        }
        if (Array.isArray(retryInfo?.categoryLinks)) {
          categoryLinks.push(...retryInfo.categoryLinks);
        }
        missingIds = await this._waitForCampaignDetails(freshMap, priorityCampaignIds, 3500);
      }

      if (allClicked.length > 0) {
        this.logger.info(
          'twitch',
          `Loaded drop details for: ${Array.from(new Set(allClicked)).join(', ')}.`
        );
      }
      if (missingIds.length > 0) {
        const missingNames = missingIds
          .map((id) => freshMap.get(id)?.name || id)
          .join(', ');
        this.logger.warn(
          'twitch',
          `Drop details still missing after expand for ${missingIds.length} campaign(s): ${missingNames}`
        );
      }

      // Extract any real category slugs from expanded "participating live channel" links
      if (categoryLinks.length > 0) {
        for (const link of categoryLinks) {
          const m = link.href.match(/\/directory\/category\/([^/?#]+)/i);
          if (!m) continue;
          const slug = decodeURIComponent(m[1]).toLowerCase();
          for (const c of freshMap.values()) {
            if (
              gameNames.some((n) => matchesGameName(c.gameName, n)) &&
              (slug === c.gameSlug || slug.startsWith(c.gameSlug) || c.gameSlug.startsWith(slug))
            ) {
              c.gameSlug = slug;
              c.hasExactSlug = true;
              c.directoryUrl = link.href.startsWith('http')
                ? link.href
                : `https://www.twitch.tv${link.href}`;
              this.resolvedSlugCache.set(normalizeGameName(c.gameName), slug);
            }
          }
        }
      }
    } catch {
      // Non-fatal: fallback slug/search resolution still handles channel discovery
    }
  }

  async _clickClaimButtonsOnInventory(tab, pendingGqlClaims = []) {
    const selectors = JSON.stringify(this.config.selectors?.claimButtons || []);
    const textRegex = JSON.stringify(
      this.config.selectors?.claimButtonTextRegex || '^(claim now|claim)$'
    );

    const results = await tab.evaluate(`(async () => {
      const selectors = ${selectors};
      const regex = new RegExp(${textRegex}, 'i');
      const seen = new Set();
      const buttons = [];

      for (const sel of selectors) {
        for (const el of document.querySelectorAll(sel)) {
          if (!seen.has(el)) {
            seen.add(el);
            buttons.push(el);
          }
        }
      }
      for (const el of document.querySelectorAll('button')) {
        const label = (el.innerText || el.getAttribute('aria-label') || '').trim();
        if (regex.test(label) && !seen.has(el)) {
          seen.add(el);
          buttons.push(el);
        }
      }

      const isBoilerplate = (s) =>
        !s ||
        s.length > 100 ||
        /^drops$/i.test(s) ||
        /many drops you receive|learn more about drops|manage your connections|in progress|claimed/i.test(s) ||
        /^\\d+%$/.test(s) ||
        regex.test(s);

      const extractCardMeta = (btn) => {
        // Walk up to the smallest enclosing card that holds the drop image/title without grabbing the whole page
        let node = btn.parentElement;
        let card = btn.parentElement;
        for (let depth = 0; depth < 6 && node; depth++) {
          const txt = (node.innerText || '').trim();
          if (txt.length > 260 || /many drops you receive/i.test(txt)) break;
          card = node;
          if (node.querySelector('img')) break;
          node = node.parentElement;
        }

        const imgAlt = (card?.querySelector('img')?.getAttribute('alt') || '').trim();
        const cardLines = (card?.innerText || '')
          .split('\\n')
          .map((s) => s.trim())
          .filter((s) => !isBoilerplate(s));

        // Walk further up to find the campaign section heading (game name)
        let gameName = '';
        let section = card?.parentElement;
        for (let depth = 0; depth < 8 && section; depth++) {
          const link = section.querySelector('a[href*="/directory/category/"], a[href*="/drops/campaigns"]');
          const linkText = (link?.innerText || '').trim();
          if (linkText && !isBoilerplate(linkText)) {
            gameName = linkText;
            break;
          }
          section = section.parentElement;
        }

        return {
          dropName: cardLines[0] || (!isBoilerplate(imgAlt) ? imgAlt : ''),
          gameName: gameName || cardLines[1] || '',
          imageUrl: card?.querySelector('img')?.src || null,
        };
      };

      const claimed = [];
      for (const btn of buttons) {
        if (btn.disabled || btn.offsetParent === null) continue;
        const meta = extractCardMeta(btn);
        btn.click();
        claimed.push(meta);
        await new Promise((r) => setTimeout(r, 700));
      }
      return claimed;
    })()`);

    if (!Array.isArray(results) || results.length === 0) return [];

    // Reconcile clicked DOM cards with exact structured GQL claimable drops (most accurate source)
    const remainingGql = Array.isArray(pendingGqlClaims) ? [...pendingGqlClaims] : [];
    return results.map((domItem) => {
      const domNameLower = String(domItem.dropName || '').toLowerCase();
      let matchIdx = -1;
      if (domNameLower) {
        matchIdx = remainingGql.findIndex(
          (g) =>
            g.dropName.toLowerCase() === domNameLower ||
            g.dropName.toLowerCase().includes(domNameLower) ||
            domNameLower.includes(g.dropName.toLowerCase())
        );
      }
      if (matchIdx === -1 && remainingGql.length > 0) {
        matchIdx = 0;
      }

      if (matchIdx !== -1) {
        const [gqlMatch] = remainingGql.splice(matchIdx, 1);
        return {
          dropId: gqlMatch.dropId,
          benefitIds: gqlMatch.benefitIds,
          dropName: gqlMatch.dropName,
          gameName: gqlMatch.gameName,
          campaignName: gqlMatch.campaignName,
          imageUrl: gqlMatch.imageUrl || domItem.imageUrl || null,
        };
      }

      return {
        dropName: domItem.dropName || 'Twitch Drop',
        gameName: domItem.gameName || this.currentWatch?.gameName || 'Twitch',
        campaignName: this.currentWatch?.campaignName || '',
        imageUrl: domItem.imageUrl || null,
      };
    });
  }

  async _scrapeCampaignsFromDom(tab) {
    try {
      const raw = await tab.evaluate(`(() => {
        const results = [];
        const buttons = document.querySelectorAll('button');
        const seen = new Set();
        for (const btn of buttons) {
          const text = (btn.innerText || '').trim();
          const lines = text.split('\\n').map((l) => l.trim()).filter(Boolean);
          if (lines.length >= 2 && /\\b(202\\d|gmt|utc|pst|est|cet|ends|open)\\b/i.test(text)) {
            const gameName = lines[0];
            if (seen.has(gameName.toLowerCase())) continue;
            seen.add(gameName.toLowerCase());
            results.push({
              id: 'dom-' + gameName.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
              name: lines[1] || gameName + ' Drops',
              gameName,
              gameSlug: gameName.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
              gameBoxArt: null,
              status: 'ACTIVE',
              isActive: true,
              startAt: null,
              endAt: null,
              isAccountConnected: null,
              accountLinkURL: null,
              detailsURL: null,
              allowedChannels: [],
              drops: [],
              hasClaimable: false,
              completed: false,
            });
          }
        }
        return results;
      })()`);
      return Array.isArray(raw) ? raw : [];
    } catch {
      return [];
    }
  }

  selectCandidateTargets({ priorityGames, onlyLinkedAccounts }) {
    return selectPriorityTargets(this.campaigns, priorityGames, { onlyLinkedAccounts });
  }

  async _resolveCategorySlugViaSearch(tab, gameName) {
    const norm = normalizeGameName(gameName);
    if (this.resolvedSlugCache.has(norm)) {
      return this.resolvedSlugCache.get(norm);
    }

    const searchTemplate =
      this.config.urls.searchTemplate || 'https://www.twitch.tv/search?term={query}';
    const url = searchTemplate.replace('{query}', encodeURIComponent(gameName));

    this.logger.info('twitch', `Resolving exact Twitch category slug for "${gameName}"...`);
    await tab.navigate(url, 3200);

    try {
      const links = await tab.evaluate(`(() => {
        return Array.from(document.querySelectorAll('a[href*="/directory/category/"]'))
          .map((a) => ({
            href: a.getAttribute('href') || '',
            text: (a.innerText || '').trim(),
          }))
          .filter((x) => x.href.includes('/directory/category/'));
      })()`);

      if (Array.isArray(links) && links.length > 0) {
        // Prefer exact displayName match, otherwise first category search result
        const exact =
          links.find((l) => matchesGameName(l.text.split('\n')[0], gameName)) || links[0];
        const m = exact.href.match(/\/directory\/category\/([^/?#]+)/i);
        if (m) {
          const slug = decodeURIComponent(m[1]).toLowerCase();
          this.resolvedSlugCache.set(norm, slug);
          this.logger.info('twitch', `Resolved "${gameName}" -> category slug "${slug}".`);
          return slug;
        }
      }
    } catch {
      // ignore search errors
    }

    return null;
  }

  async _fetchDirectoryCandidates(tab, slug, directoryUrl = null) {
    const gqlMatch = this.config.gql?.endpointSubstring || 'gql.twitch.tv/gql';
    const gqlChannels = [];
    const stopListening = tab.addNetworkJsonListener(
      (url) => url.includes(gqlMatch),
      (json) => {
        const found = extractLiveChannelsFromGqlPayload(json);
        gqlChannels.push(...found);
      }
    );

    try {
      const encodedSlug = encodeURIComponent(slug);
      const urlsToTry = [];
      if (directoryUrl) urlsToTry.push(directoryUrl);
      urlsToTry.push(
        this.config.urls.directoryCategoryTemplate.replace('{slug}', encodedSlug),
        this.config.urls.directoryCategoryFallbackTemplate.replace('{slug}', encodedSlug)
      );

      let domChannels = [];
      for (const targetUrl of Array.from(new Set(urlsToTry))) {
        await tab.navigate(targetUrl, 3200);
        if (gqlChannels.length > 0) break;
        domChannels = await this._scrapeDirectoryChannels(tab);
        if (domChannels.length > 0) break;
      }

      return gqlChannels.length > 0 ? gqlChannels : domChannels;
    } finally {
      stopListening();
    }
  }

  async findLiveChannel(campaign, excludeLogins = []) {
    return this.session.withControlTab(async (tab) => {
      const excluded = new Set((excludeLogins || []).map((l) => String(l).toLowerCase()));
      const allowedSet =
        Array.isArray(campaign.allowedChannels) && campaign.allowedChannels.length > 0
          ? new Set(campaign.allowedChannels.map((c) => c.login.toLowerCase()))
          : null;

      await tab.setBlockedUrls([
        '*://*.amazon-adsystem.com/*',
        '*://*.doubleclick.net/*',
        '*://*.googlesyndication.com/*',
        '*://static-cdn.jtvnw.net/previews-ttv/*',
        '*://static-cdn.jtvnw.net/jtv_user_pictures/*',
      ]);

      // 1. Load live directory for this game category (resolving real slug via search if needed)
      let slug =
        this.resolvedSlugCache.get(normalizeGameName(campaign.gameName)) || campaign.gameSlug;
      let candidates = await this._fetchDirectoryCandidates(tab, slug, campaign.directoryUrl);

      if (candidates.length === 0) {
        const resolved = await this._resolveCategorySlugViaSearch(tab, campaign.gameName);
        if (resolved && resolved !== slug) {
          slug = resolved;
          campaign.gameSlug = slug;
          campaign.hasExactSlug = true;
          candidates = await this._fetchDirectoryCandidates(tab, slug, null);
        }
      }

      // 2. If campaign restricts drops to specific streamers, intersect with live directory first (fast!)
      if (allowedSet) {
        const liveAllowed = candidates.filter((c) => allowedSet.has(c.login.toLowerCase()));
        const pickedFromDir = this._pickBestChannel(liveAllowed, excluded, false);
        if (pickedFromDir) {
          return pickedFromDir;
        }

        // Fallback: check up to 6 allowed channels directly in case they're live outside top directory page
        const directCandidates = campaign.allowedChannels.filter((c) => !excluded.has(c.login));
        for (const candidate of directCandidates.slice(0, 6)) {
          const isLive = await this._isChannelLive(tab, candidate.login);
          if (isLive) {
            return {
              login: candidate.login,
              displayName: candidate.displayName || candidate.login,
              viewersCount: 0,
            };
          }
        }

        return null;
      }

      // 3. Open category campaign: prefer Drops-tagged streams, highest viewer count first
      const picked = this._pickBestChannel(candidates, excluded, true);
      if (picked && !picked.hasDropsTag) {
        this.logger.warn(
          'twitch',
          `No explicitly Drops-tagged stream found for "${campaign.gameName}" — falling back to "${picked.login}".`
        );
      }
      return picked;
    });
  }

  async _scrapeDirectoryChannels(tab) {
    const selectors = JSON.stringify(this.config.selectors?.directoryChannelLinks || []);
    try {
      const res = await tab.evaluate(`(() => {
        const selectors = ${selectors};
        const out = [];
        const seen = new Set();
        const links = selectors.length
          ? document.querySelectorAll(selectors.join(','))
          : document.querySelectorAll('a[href^="/"]');

        for (const a of links) {
          const href = a.getAttribute('href') || '';
          const match = href.match(/^\\/([a-zA-Z0-9_]{3,30})(?:\\/?|\\?.*)?$/);
          if (!match) continue;
          const login = match[1].toLowerCase();
          if (['directory', 'drops', 'videos', 'downloads', 'jobs', 'turbo', 'wallet', 'settings'].includes(login)) {
            continue;
          }
          if (seen.has(login)) continue;
          seen.add(login);

          const card = a.closest('article, [data-target="directory-first-item"], div');
          const cardText = (card?.innerText || '').toLowerCase();
          out.push({
            login,
            displayName: login,
            viewersCount: 0,
            hasDropsTag: cardText.includes('drop'),
          });
        }
        return out.slice(0, 20);
      })()`);
      return Array.isArray(res) ? res : [];
    } catch {
      return [];
    }
  }

  async _isChannelLive(tab, login) {
    const url = this.config.urls.channelTemplate.replace('{login}', encodeURIComponent(login));
    await tab.navigate(url, 2500);
    try {
      const live = await tab.evaluate(`(() => {
        const offline = document.querySelector("[data-a-target='player-overlay-offline'], .channel-status-info--offline");
        if (offline) return false;
        const liveIndicator = document.querySelector("[data-a-target='animated-channel-viewers-count'], .live-indicator-container, .tw-channel-status-text-indicator");
        const video = document.querySelector('video');
        return Boolean(liveIndicator || (video && video.readyState >= 2));
      })()`);
      return Boolean(live);
    } catch {
      return false;
    }
  }

  async watchChannel(channel, campaign, options = {}) {
    await this.session.ensureStarted({ startVisible: false });
    // Recycle watchTab cleanly when switching channels/refreshing to release any leaked Twitch SPA memory
    const tab = this.currentWatch
      ? await this.session.recycleWatchTab()
      : this.session.watchTab;
    const quality = options.preferredQuality || this.config.player?.preferredQuality || '160p30';
    const keepUnmuted = this.config.player?.keepPlayerUnmuted !== false;

    const channelUrl = this.config.urls.channelTemplate.replace(
      '{login}',
      encodeURIComponent(channel.login)
    );

    this.logger.info(
      'twitch',
      `Switching to ${channel.displayName || channel.login} for "${campaign.gameName}" (${campaign.name})...`
    );

    // Block ad iframes (saves a full ~80 MB third-party renderer), chat, emotes, avatars, and extensions
    // while keeping Twitch video HLS, GQL, spade, and pubsub/hermes drop tracking 100% untouched!
    await tab.setBlockedUrls([
      '*://*.amazon-adsystem.com/*',
      '*://*.doubleclick.net/*',
      '*://*.googlesyndication.com/*',
      '*://*.scorecardresearch.com/*',
      '*://*.imrworldwide.com/*',
      '*://*.moatads.com/*',
      '*://*.pubmatic.com/*',
      '*://*.rubiconproject.com/*',
      '*://irc-ws.chat.twitch.tv/*',
      '*://static-cdn.jtvnw.net/emoticons/*',
      '*://static-cdn.jtvnw.net/badges/*',
      '*://static-cdn.jtvnw.net/jtv_user_pictures/*',
      '*://static-cdn.jtvnw.net/previews-ttv/*',
      '*://static-cdn.jtvnw.net/ttv-boxart/*',
      '*://*.ext-twitch.tv/*',
    ]);

    // Ensure Twitch player preferences are set in localStorage before loading the stream
    const currentUrl = await tab.getCurrentUrl().catch(() => '');
    if (!currentUrl.startsWith('https://www.twitch.tv')) {
      await tab.navigate(this.config.urls.home, 1200);
    }

    await tab.evaluate(`(() => {
      try {
        localStorage.setItem('video-quality', JSON.stringify({ default: ${JSON.stringify(quality)} }));
        localStorage.setItem('video-muted', JSON.stringify({ default: ${JSON.stringify(!keepUnmuted)} }));
        localStorage.setItem('volume', '0.5');
        localStorage.setItem('mature', 'true');
        localStorage.setItem('lowLatencyModeEnabled', 'false');
        localStorage.setItem('twilight.chat.collapsed', 'true');
      } catch {}
    })()`).catch(() => {});

    await tab.navigate(channelUrl, 4000);
    if (this.session.visible) {
      await tab.bringToFront();
    }

    // Dismiss mature content overlays, strip non-video chrome & CSS animations, and ensure playback
    await this._ensureStreamPlaying(tab);

    this.currentWatch = {
      channelLogin: channel.login,
      channelDisplayName: channel.displayName || channel.login,
      channelUrl,
      campaignId: campaign.id,
      campaignName: campaign.name,
      campaignStartAt: campaign.startAt || null,
      campaignEndAt: campaign.endAt || null,
      gameName: campaign.gameName,
      gameSlug: campaign.gameSlug,
      drops: campaign.drops || [],
      startedAt: new Date().toISOString(),
      videoPlaying: true,
      videoTimeSeconds: null,
      lastVideoTime: null,
      lastVideoCheckAt: null,
      lastProgressAdvanceAt: new Date().toISOString(),
    };
    this.status = 'watching';
    this.statusMessage = `Watching ${this.currentWatch.channelDisplayName} for ${this.currentWatch.gameName}`;

    this.logger.success(
      'twitch',
      `Now watching ${this.currentWatch.channelDisplayName} (${this.currentWatch.gameName}) at lowest quality, muted.`
    );
  }

  async _applyLowCpuOverlay(tab, enable) {
    try {
      await tab.evaluate(`(() => {
        const existing = document.getElementById('dm-low-cpu-style');
        if (!${Boolean(enable)}) {
          if (existing) existing.remove();
          return;
        }
        if (!existing) {
          const style = document.createElement('style');
          style.id = 'dm-low-cpu-style';
          style.textContent = [
            '*, *::before, *::after { animation: none !important; transition: none !important; }',
            '.chat-room, .channel-root__right-column, .side-nav, .extension-container,',
            'nav.top-nav, .channel-info-content, .channel-root__info, .channel-panels,',
            '[data-a-target="channel-home-tab-carousel"], iframe { display: none !important; }',
          ].join(' ');
          document.head?.appendChild(style);
        }
      })()`);
    } catch {
      // ignore transient DOM errors
    }
  }

  async _ensureStreamPlaying(tab) {
    const matureSelectors = JSON.stringify(this.config.selectors?.matureContentButtons || []);
    const consentSelectors = JSON.stringify(this.config.selectors?.consentAcceptButtons || []);
    try {
      await tab.evaluate(`(() => {
        const clickSelectors = ${matureSelectors}.concat(${consentSelectors});
        for (const sel of clickSelectors) {
          const btn = document.querySelector(sel);
          if (btn && btn.offsetParent !== null) {
            btn.click();
          }
        }
        // Fallback text match for content warning gate & UK/EU cookie consent banners
        for (const btn of document.querySelectorAll('button')) {
          const t = (btn.innerText || '').trim().toLowerCase();
          if (
            t === 'start watching' ||
            t === 'accept' ||
            t === 'accept all' ||
            t === 'i accept'
          ) {
            if (btn.offsetParent !== null) btn.click();
          }
        }
        // Collapse chat & side nav so Twitch unmounts chat listeners where possible
        const collapseBtns = document.querySelectorAll(
          "button[aria-label*='Collapse Chat' i], button[aria-label*='Collapse Side Nav' i]"
        );
        for (const btn of collapseBtns) {
          if (btn && btn.offsetParent !== null) btn.click();
        }
        const video = document.querySelector('video');
        if (video) {
          // Keep in-player audio unmuted (Edge itself is muted via --mute-audio)
          video.muted = false;
          if (video.volume === 0) video.volume = 0.5;
          if (video.paused) {
            video.play().catch(() => {});
          }
        }
      })()`);
      await this._applyLowCpuOverlay(tab, !this.session.visible);
    } catch {
      // ignore transient DOM errors
    }
  }

  async checkWatchHealth(expectedCampaign) {
    if (!this.currentWatch || !this.session.isRunning()) {
      return { healthy: false, reason: 'not watching' };
    }

    // Recycle watchTab every 3 hours to prevent Twitch SPA memory leaks from growing past ~300 MB
    const watchAgeMs = Date.now() - Date.parse(this.currentWatch.startedAt || 0);
    if (Number.isFinite(watchAgeMs) && watchAgeMs > 3 * 60 * 60 * 1000) {
      return { healthy: false, reason: 'periodic 3h memory refresh' };
    }

    const tab = this.session.watchTab;
    const offlineSelectors = JSON.stringify(this.config.selectors?.offlineIndicators || []);
    const errorSelectors = JSON.stringify(this.config.selectors?.playerErrorOverlays || []);

    try {
      await this._ensureStreamPlaying(tab);

      const state = await tab.evaluate(`(() => {
        const offlineSelectors = ${offlineSelectors};
        for (const sel of offlineSelectors) {
          const el = document.querySelector(sel);
          if (el && el.offsetParent !== null) {
            return { offline: true, reason: 'stream went offline' };
          }
        }

        const errorSelectors = ${errorSelectors};
        for (const sel of errorSelectors) {
          const el = document.querySelector(sel);
          if (el && el.offsetParent !== null) {
            return { offline: true, reason: 'player error overlay visible' };
          }
        }

        const video = document.querySelector('video');
        if (!video) {
          return { offline: true, reason: 'video player missing' };
        }

        const gameLinks = Array.from(
          document.querySelectorAll("a[data-a-target='stream-game-link']")
        )
          .map((el) => ({
            text: (el.textContent || '').trim(),
            href: el.getAttribute('href') || '',
          }))
          .filter((x) => x.text);

        return {
          offline: false,
          url: window.location.href,
          gameLinks,
          paused: video.paused,
          ended: video.ended,
          readyState: video.readyState,
          currentTime: Number(video.currentTime || 0),
        };
      })()`);

      if (!state || state.offline) {
        if (this.currentWatch) this.currentWatch.videoPlaying = false;
        return { healthy: false, reason: state?.reason || 'offline' };
      }

      if (state.ended) {
        if (this.currentWatch) this.currentWatch.videoPlaying = false;
        return { healthy: false, reason: 'stream ended' };
      }

      if (state.paused || state.readyState < 2) {
        if (this.currentWatch) this.currentWatch.videoPlaying = false;
        return {
          healthy: false,
          reason: state.paused ? 'video player paused' : 'video player buffering/not ready',
        };
      }

      let now = Date.now();
      let currentTime = state.currentTime;
      const prevTime = this.currentWatch.lastVideoTime;
      const prevCheckAt = this.currentWatch.lastVideoCheckAt;
      let playbackAdvanced = typeof prevTime !== 'number' || currentTime - prevTime >= 5;

      if (
        typeof prevTime === 'number' &&
        Number.isFinite(prevTime) &&
        typeof prevCheckAt === 'number' &&
        now - prevCheckAt >= 20_000 &&
        currentTime - prevTime < 5
      ) {
        // Re-sample after 3s to distinguish real freezes from HLS/ad-break currentTime resets
        await sleep(3000);
        const recheck = await tab
          .evaluate(`(() => {
            const v = document.querySelector('video');
            if (!v) return null;
            return {
              paused: v.paused,
              ended: v.ended,
              readyState: v.readyState,
              currentTime: Number(v.currentTime || 0),
            };
          })()`)
          .catch(() => null);

        if (
          !recheck ||
          recheck.paused ||
          recheck.ended ||
          recheck.readyState < 2 ||
          recheck.currentTime - currentTime < 1.5
        ) {
          this.currentWatch.videoPlaying = false;
          return { healthy: false, reason: 'video playback frozen/stalled' };
        }
        currentTime = recheck.currentTime;
        now = Date.now();
        playbackAdvanced = true;
      }

      if (playbackAdvanced) {
        this.currentWatch.lastProgressAdvanceAt = new Date(now).toISOString();
      }
      this.currentWatch.lastVideoTime = currentTime;
      this.currentWatch.lastVideoCheckAt = now;
      this.currentWatch.videoTimeSeconds = Math.round(currentTime);
      this.currentWatch.videoPlaying = true;

      // Check if streamer changed games away from our target campaign's game
      // (ignoring Twitch co-streaming labels such as "Streaming Together")
      const switchedTo = detectStreamGameSwitch(state.gameLinks, expectedCampaign);
      if (switchedTo) {
        return {
          healthy: false,
          reason: `streamer switched game to "${switchedTo}"`,
        };
      }

      // Update channel login if streamer raided another channel playing the same game
      if (state.url) {
        const match = state.url.match(/twitch\.tv\/([a-zA-Z0-9_]+)/i);
        if (match && match[1].toLowerCase() !== this.currentWatch.channelLogin) {
          const newLogin = match[1].toLowerCase();
          this.logger.info(
            'twitch',
            `Channel raided to ${newLogin} (still in "${expectedCampaign.gameName}"). Staying on stream.`
          );
          this.currentWatch.channelLogin = newLogin;
          this.currentWatch.channelDisplayName = newLogin;
          this.currentWatch.channelUrl = state.url;
        }
      }

      return { healthy: true };
    } catch (err) {
      return { healthy: false, reason: err.message };
    }
  }

  async stopWatching(reason = null, { closeIdleWorker = false } = {}) {
    const wasWatching = Boolean(this.currentWatch);
    this.currentWatch = null;
    if (this.status === 'watching' || this.status === 'idle') {
      this.status = 'idle';
    }
    this.statusMessage = reason || null;

    if (this.session.isRunning()) {
      if (closeIdleWorker && !this.session.visible) {
        await this.session.close();
      } else {
        try {
          await this.session.watchTab.navigate('about:blank', 0);
        } catch {
          // ignore
        }
      }
    }

    if (wasWatching && reason) {
      this.logger.info('twitch', `Stopped watching stream (${reason}).`);
    }
  }

  async capturePreview() {
    if (!this.session.isRunning() || !this.currentWatch) {
      return null;
    }
    try {
      return await this.session.watchTab.captureScreenshot(50);
    } catch {
      return null;
    }
  }

  async shutdown() {
    this.stopLoginPolling();
    this.currentWatch = null;
    await this.session.close();
  }
}

module.exports = { TwitchProvider, detectStreamGameSwitch };
