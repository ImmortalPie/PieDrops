'use strict';

const { BaseProvider } = require('./baseProvider');
const { BrowserSession, sleep } = require('../core/browserSession');
const {
  parseKickCampaignsPayload,
  parseKickLivestreamsPayload,
  selectKickPriorityTargets,
  normalizeGameName,
} = require('./kickParser');

class KickProvider extends BaseProvider {
  constructor({ config, logger }) {
    super({ id: 'kick', config, logger });
    this.session = new BrowserSession('kick', logger, {
      muteAudio: this.config.player?.muteBrowserAudio !== false,
    });
    this.comingSoon = Boolean(this.config.comingSoon);
    this.status = this.comingSoon ? 'coming_soon' : 'idle';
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
    this.statusMessage = 'Sign in to Kick in the browser window that just opened.';
    this.logger.info('kick', 'Opening Kick sign-in page in browser window...');
    await this.session.watchTab.bringToFront();
    await this.session.watchTab.navigate(this.config.urls.login || 'https://kick.com/', 2000);

    // Click the "Log In" button if Kick opened on the homepage so the sign-in modal appears right away
    await this.session.watchTab
      .evaluate(`(() => {
        for (const btn of document.querySelectorAll('button, a')) {
          const t = (btn.innerText || '').trim().toLowerCase();
          if (t === 'log in' || t === 'login') {
            btn.click();
            break;
          }
        }
      })()`)
      .catch(() => {});

    this.startLoginPolling();
    return { opened: true };
  }

  async importSessionToken(rawToken) {
    let token = String(rawToken || '').trim().replace(/^["']|["']$/g, '');
    token = token.replace(/^session_token=/i, '').trim();
    if (!token) {
      throw new Error('Session token cannot be empty.');
    }

    await this.session.ensureStarted({ startVisible: false });
    await this.session.watchTab.send('Network.setCookie', {
      name: 'session_token',
      value: token,
      domain: '.kick.com',
      path: '/',
      secure: true,
      httpOnly: false,
      sameSite: 'Lax',
    });

    const status = await this.checkLoginStatus();
    if (status.loggedIn) {
      this.logger.success('kick', `Imported Kick session token (${this.username}).`);
      this.emit('login', status);
    }
    return status;
  }

  async _detectManualVerification(tab) {
    try {
      const check = await tab.evaluate(`(() => {
        const title = (document.title || '').toLowerCase();
        const text = (document.body?.innerText || '').toLowerCase();
        const hasTurnstile = Boolean(
          document.querySelector('iframe[src*="turnstile"], iframe[src*="challenges.cloudflare.com"], #challenge-form')
        );
        const isChallenge =
          hasTurnstile ||
          title.includes('just a moment') ||
          text.includes('verify you are human') ||
          text.includes('checking if the site connection is secure');
        return { isChallenge };
      })()`);

      if (check?.isChallenge) {
        this.needsManualAction = true;
        this.manualActionReason =
          'Kick / Cloudflare requested human verification. Click "Show Browser" to complete it manually.';
        this.status = 'needs_attention';
        this.statusMessage = this.manualActionReason;
        return true;
      }
    } catch {
      // ignore transient errors
    }
    return false;
  }

  async _ensureControlOnKick(tab) {
    const currentUrl = await tab.getCurrentUrl().catch(() => '');
    if (!currentUrl.startsWith('https://kick.com')) {
      await tab.navigate(this.config.urls.home || 'https://kick.com/', 2500);
    }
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
      this.statusMessage = 'Click "Sign In to Kick" above to connect your Kick account.';
      return {
        loggedIn: false,
        awaitingLogin: false,
        username: null,
        needsManualAction: false,
        reason: 'Please click "Sign In to Kick" in the dashboard to log in.',
      };
    }

    await this.session.ensureStarted({ startVisible: false });

    // Fast cookie check on watchTab first so we never open an extra tab or load Kick's autoplay homepage
    const cookies = await this.session.watchTab.getCookies([
      'https://kick.com',
      'https://www.kick.com',
      'https://web.kick.com',
    ]);
    const hasSessionCookie = cookies.some(
      (c) =>
        c.value &&
        /(session_token|kick_session|remember_web|auth_token|token)/i.test(c.name)
    );

    if (!hasSessionCookie) {
      const awaiting =
        this.status === 'awaiting_login' &&
        this.session.isRunning() &&
        this.session.visible;
      this.loggedIn = false;
      this.username = null;
      this.status = awaiting ? 'awaiting_login' : 'needs_login';
      this.needsManualAction = false;
      this.manualActionReason = null;
      this.statusMessage = awaiting
        ? 'Waiting for Kick sign-in to complete in the browser window...'
        : 'Click "Sign In to Kick" above to connect your Kick account.';
      return {
        loggedIn: false,
        awaitingLogin: awaiting,
        username: null,
        needsManualAction: false,
        reason: awaiting
          ? 'Waiting for Kick sign-in to complete in the browser window...'
          : 'Please click "Sign In to Kick" in the dashboard to log in.',
      };
    }

    const userRes = await this.session.withControlTab(async (tab) => {
      await this._ensureControlOnKick(tab);

      if (await this._detectManualVerification(tab)) {
        return { manualVerification: true };
      }

      return tab
        .evaluate(`(async () => {
          try {
            const tokenCookie = document.cookie
              .split(';')
              .map((c) => c.trim())
              .find((c) => c.startsWith('session_token='));
            const headers = { Accept: 'application/json' };
            if (tokenCookie) {
              headers['Authorization'] = 'Bearer ' + decodeURIComponent(tokenCookie.slice('session_token='.length));
            }
            const r = await fetch('https://kick.com/api/v1/user', {
              credentials: 'include',
              headers,
            });
            if (r.ok) {
              const data = await r.json();
              const username = data?.username || data?.name || data?.slug || null;
              if (username || data?.id) {
                return { loggedIn: true, username };
              }
            }
            // Fallback: if Bearer token works on Kick's authenticated drops progress endpoint, session is valid
            if (headers['Authorization']) {
              const r2 = await fetch('https://web.kick.com/api/v1/drops/progress', {
                credentials: 'include',
                headers,
              });
              if (r2.ok) {
                return { loggedIn: true, username: 'Kick User' };
              }
            }
            return {
              loggedIn: false,
              status: r.status,
              transientError: r.status === 0 || r.status === 429 || r.status >= 500,
            };
          } catch (e) {
            return { loggedIn: false, error: e.message, transientError: true };
          }
        })()`)
        .catch(() => ({ loggedIn: false, transientError: true }));
    });

    if (userRes?.manualVerification) {
      return {
        loggedIn: this.loggedIn,
        username: this.username,
        needsManualAction: true,
        reason: this.manualActionReason,
      };
    }

    if (!userRes?.loggedIn && userRes?.transientError) {
      return {
        loggedIn: false,
        transientError: true,
        username: this.username,
        needsManualAction: false,
        reason: `Temporary Kick network error while verifying session${userRes.status ? ` (HTTP ${userRes.status})` : ''}. Retrying shortly...`,
      };
    }

    if (!userRes?.loggedIn) {
      this.loggedIn = false;
      this.username = null;
      this.status = 'needs_login';
      this.needsManualAction = false;
      this.manualActionReason = null;
      this.statusMessage = 'Click "Sign In to Kick" above to connect your Kick account.';
      return {
        loggedIn: false,
        username: null,
        needsManualAction: false,
        reason: 'Please click "Sign In to Kick" in the dashboard to log in.',
      };
    }

    this.stopLoginPolling();
    this.loggedIn = true;
    this.username = userRes.username || 'Kick User';
    this.needsManualAction = false;
    this.manualActionReason = null;
    if (this.status === 'needs_login' || this.status === 'awaiting_login') {
      this.status = 'idle';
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

  async _fetchCampaignsApi(tab) {
    const url = this.config.api?.campaignsUrl || 'https://web.kick.com/api/v1/drops/campaigns';
    return tab
      .evaluate(`(async () => {
        try {
          const r = await fetch(${JSON.stringify(url)}, {
            credentials: 'include',
            headers: { Accept: 'application/json' },
          });
          return r.ok ? await r.json() : null;
        } catch {
          return null;
        }
      })()`)
      .catch(() => null);
  }

  async _fetchProgressApi(tab) {
    const url = this.config.api?.progressUrl || 'https://web.kick.com/api/v1/drops/progress';
    return tab
      .evaluate(`(async () => {
        try {
          const tokenCookie = document.cookie
            .split(';')
            .map((c) => c.trim())
            .find((c) => c.startsWith('session_token='));
          const headers = {};
          if (tokenCookie) {
            const rawToken = decodeURIComponent(tokenCookie.slice('session_token='.length));
            headers['Authorization'] = 'Bearer ' + rawToken;
          }
          const r = await fetch(${JSON.stringify(url)}, { credentials: 'include', headers });
          return r.ok ? await r.json() : null;
        } catch {
          return null;
        }
      })()`)
      .catch(() => null);
  }

  async syncCampaignsAndClaim({ autoClaim = true } = {}) {
    return this.session.withControlTab(async (tab) => {
      let capturedProgress = null;
      let capturedCampaigns = null;
      const stopListening = tab.addNetworkJsonListener(
        (url) => url.includes('web.kick.com/api/v1/drops/'),
        (json, url) => {
          if (url.includes('/drops/progress') && Array.isArray(json?.data)) {
            capturedProgress = json;
          } else if (
            /\/drops\/campaigns(\?|$)/i.test(url) &&
            Array.isArray(json?.data) &&
            json.data.length > 0
          ) {
            capturedCampaigns = json;
          }
        }
      );

      const claimed = [];

      try {
        // 1. Visit Kick Drops page so Kick's frontend loads authenticated campaigns & claim buttons
        this.logger.info('kick', 'Checking Kick Drops campaigns & inventory...');
        const dropsUrl = this.config.urls.campaigns || 'https://kick.com/drops';
        await tab.navigate(dropsUrl, 3500);

        if (await this._detectManualVerification(tab)) {
          return { campaigns: this.campaigns, claimed };
        }

        if (autoClaim) {
          const inventoryUrl = this.config.urls.inventory || 'https://kick.com/drops/inventory';
          await tab.navigate(inventoryUrl, 2500);

          if (!capturedCampaigns) {
            capturedCampaigns = await this._fetchCampaignsApi(tab);
          }
          if (!capturedProgress) {
            capturedProgress = await this._fetchProgressApi(tab);
          }

          const preParsed = parseKickCampaignsPayload(capturedCampaigns, capturedProgress);
          const pendingApiClaims = [];
          for (const camp of preParsed) {
            for (const drop of camp.drops || []) {
              if (drop.canClaim && !drop.isClaimed) {
                pendingApiClaims.push({
                  dropId: drop.id,
                  dropName: drop.name,
                  gameName: camp.gameName,
                  campaignName: camp.name,
                  imageUrl: drop.imageUrl || null,
                });
              }
            }
          }

          const domClaims = await this._clickClaimButtonsOnInventory(tab, pendingApiClaims);
          for (const item of domClaims) {
            claimed.push(item);
          }
          if (domClaims.length > 0) {
            await sleep(2200);
            capturedProgress = null;
            await tab.navigate(inventoryUrl, 2500);
          }
        }

        // 2. Fetch official campaigns/progress JSON directly in the authenticated browser context if not already captured
        if (!capturedCampaigns) {
          capturedCampaigns = await this._fetchCampaignsApi(tab);
        }

        if (!capturedProgress) {
          capturedProgress = await this._fetchProgressApi(tab);
        }

        const parsed = parseKickCampaignsPayload(capturedCampaigns, capturedProgress);
        this.campaigns = parsed
          .filter((c) => c.isActive || c.isUpcoming)
          .sort((a, b) => {
            if (Boolean(a.isActive) !== Boolean(b.isActive)) return a.isActive ? -1 : 1;
            if (a.hasClaimable !== b.hasClaimable) return a.hasClaimable ? -1 : 1;
            return a.gameName.localeCompare(b.gameName);
          });

        this.lastSyncAt = new Date().toISOString();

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

        const activeCount = this.campaigns.filter((c) => c.isActive).length;
        const upcomingCount = this.campaigns.filter((c) => c.isUpcoming).length;
        this.logger.info(
          'kick',
          upcomingCount > 0
            ? `Synced ${activeCount} active and ${upcomingCount} upcoming Kick drop campaign(s).`
            : `Synced ${activeCount} active Kick drop campaign(s).`
        );
        return { campaigns: this.campaigns, claimed };
      } finally {
        stopListening();
      }
    });
  }

  async _clickClaimButtonsOnInventory(tab, pendingApiClaims = []) {
    const selectors = JSON.stringify(this.config.selectors?.claimButtons || []);
    const textRegex = JSON.stringify(
      this.config.selectors?.claimButtonTextRegex || '^(claim|claim reward|claim drop|claim now)$'
    );

    const results = await tab
      .evaluate(`(async () => {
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
          /in progress|claimed|inventory|connect|learn more/i.test(s) ||
          /^\\d+%$/.test(s) ||
          regex.test(s);

        const extractCardMeta = (btn) => {
          let node = btn.parentElement;
          let card = btn.parentElement;
          for (let depth = 0; depth < 6 && node; depth++) {
            const txt = (node.innerText || '').trim();
            if (txt.length > 260 || /in progress|learn more/i.test(txt)) break;
            card = node;
            if (node.querySelector('img')) break;
            node = node.parentElement;
          }

          const imgAlt = (card?.querySelector('img')?.getAttribute('alt') || '').trim();
          const cardLines = (card?.innerText || '')
            .split('\\n')
            .map((s) => s.trim())
            .filter((s) => !isBoilerplate(s));

          let gameName = '';
          let section = card?.parentElement;
          for (let depth = 0; depth < 8 && section; depth++) {
            const headingEl = section.querySelector('a[href*="/category/"], h1, h2, h3, h4');
            const headingText = (headingEl?.innerText || '').trim();
            if (headingText && !isBoilerplate(headingText)) {
              gameName = headingText;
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
      })()`)
      .catch(() => []);

    if (!Array.isArray(results) || results.length === 0) return [];

    // Reconcile clicked DOM cards with exact structured Kick API claimable drops
    const remainingApi = Array.isArray(pendingApiClaims) ? [...pendingApiClaims] : [];
    return results.map((domItem) => {
      const domNameLower = String(domItem.dropName || '').toLowerCase();
      let matchIdx = -1;
      if (domNameLower) {
        matchIdx = remainingApi.findIndex(
          (g) =>
            g.dropName.toLowerCase() === domNameLower ||
            g.dropName.toLowerCase().includes(domNameLower) ||
            domNameLower.includes(g.dropName.toLowerCase())
        );
      }
      if (matchIdx === -1 && remainingApi.length > 0) {
        matchIdx = 0;
      }

      if (matchIdx !== -1) {
        const [apiMatch] = remainingApi.splice(matchIdx, 1);
        return {
          dropId: apiMatch.dropId,
          dropName: apiMatch.dropName,
          gameName: apiMatch.gameName,
          campaignName: apiMatch.campaignName,
          imageUrl: apiMatch.imageUrl || domItem.imageUrl || null,
        };
      }

      return {
        dropName: domItem.dropName || 'Kick Drop',
        gameName: domItem.gameName || this.currentWatch?.gameName || 'Kick',
        campaignName: this.currentWatch?.campaignName || '',
        imageUrl: domItem.imageUrl || null,
      };
    });
  }

  selectCandidateTargets({ priorityGames, onlyLinkedAccounts }) {
    return selectKickPriorityTargets(this.campaigns, priorityGames, { onlyLinkedAccounts });
  }

  async _fetchCategoryLivestreams(tab, categoryId) {
    if (!categoryId) return [];
    await this._ensureControlOnKick(tab);

    const template =
      this.config.api?.livestreamsTemplate ||
      'https://web.kick.com/api/v1/livestreams?category_id={categoryId}&limit=30&sort=viewer_count_desc';
    const url = template.replace('{categoryId}', encodeURIComponent(String(categoryId)));

    const payload = await tab
      .evaluate(`(async () => {
        try {
          const r = await fetch(${JSON.stringify(url)}, { credentials: 'include' });
          return r.ok ? await r.json() : null;
        } catch {
          return null;
        }
      })()`)
      .catch(() => null);

    return parseKickLivestreamsPayload(payload);
  }

  async _checkKickChannelLiveApi(tab, slug) {
    await this._ensureControlOnKick(tab);
    const template =
      this.config.api?.channelLivestreamTemplate ||
      'https://kick.com/api/v2/channels/{slug}/livestream';
    const url = template.replace('{slug}', encodeURIComponent(slug));

    return tab
      .evaluate(`(async () => {
        try {
          const r = await fetch(${JSON.stringify(url)}, { credentials: 'include' });
          if (!r.ok) return null;
          const j = await r.json();
          const d = j?.data;
          if (!d || d.is_live === false) return null;
          return {
            isLive: true,
            viewersCount: Number(d.viewers || d.viewer_count || 0),
            categoryName: d.category?.name || d.categories?.[0]?.name || null,
            title: d.session_title || d.title || '',
          };
        } catch {
          return null;
        }
      })()`)
      .catch(() => null);
  }

  async findLiveChannel(campaign, excludeLogins = []) {
    return this.session.withControlTab(async (tab) => {
      const excluded = new Set((excludeLogins || []).map((l) => String(l).toLowerCase()));
      const allowedSet =
        Array.isArray(campaign.allowedChannels) && campaign.allowedChannels.length > 0
          ? new Set(campaign.allowedChannels.map((c) => c.login.toLowerCase()))
          : null;

      // 1. Fetch live streams in this campaign's category via Kick's official livestreams API
      const candidates = await this._fetchCategoryLivestreams(tab, campaign.categoryId);

      // 2. If campaign is restricted to specific channels, intersect with live category streams first
      if (allowedSet) {
        const liveAllowed = candidates.filter((c) => allowedSet.has(c.login.toLowerCase()));
        const pickedFromCat = this._pickBestChannel(liveAllowed, excluded, false);
        if (pickedFromCat) {
          return pickedFromCat;
        }

        // Fast API live check on up to 10 allowed channels (no page navigation needed!)
        const directList = campaign.allowedChannels.filter((c) => !excluded.has(c.login));
        for (const ch of directList.slice(0, 10)) {
          const live = await this._checkKickChannelLiveApi(tab, ch.login);
          if (live?.isLive) {
            return {
              login: ch.login,
              displayName: ch.displayName || ch.login,
              viewersCount: live.viewersCount || 0,
            };
          }
        }

        return null;
      }

      // 3. Category-wide drops campaign: pick highest-viewer live stream (preferring Drops-tagged)
      return this._pickBestChannel(candidates, excluded, true);
    });
  }

  async watchChannel(channel, campaign) {
    await this.session.ensureStarted({ startVisible: false });
    const tab = this.currentWatch
      ? await this.session.recycleWatchTab()
      : this.session.watchTab;
    const channelUrl = (this.config.urls.channelTemplate || 'https://kick.com/{slug}').replace(
      '{slug}',
      encodeURIComponent(channel.login)
    );

    this.logger.info(
      'kick',
      `Switching to ${channel.displayName || channel.login} for "${campaign.gameName}" (${campaign.name})...`
    );

    await tab.setBlockedUrls([
      '*://*.doubleclick.net/*',
      '*://*.googlesyndication.com/*',
      '*://*.amazon-adsystem.com/*',
    ]);

    await tab.navigate(channelUrl, 4000);
    if (this.session.visible) {
      await tab.bringToFront();
    }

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
      'kick',
      `Now watching ${this.currentWatch.channelDisplayName} (${this.currentWatch.gameName}) on Kick, muted.`
    );
  }

  async _ensureStreamPlaying(tab) {
    try {
      await tab.evaluate(`(() => {
        // Dismiss Kick 18+ mature content & cookie consent overlays if shown
        for (const btn of document.querySelectorAll('button')) {
          const t = (btn.innerText || '').trim().toLowerCase();
          if (
            t === 'i am 18+' ||
            t === 'start watching' ||
            t === 'accept' ||
            t === 'i accept' ||
            t === 'accept all'
          ) {
            btn.click();
          }
        }
        // Hide Kick chat panel & disable CSS animations to reduce CPU overhead
        if (!document.getElementById('dm-low-cpu-style')) {
          const style = document.createElement('style');
          style.id = 'dm-low-cpu-style';
          style.textContent =
            '*, *::before, *::after { animation: none !important; transition: none !important; } #channel-chatroom, [id*="chatroom"] { display: none !important; }';
          document.head?.appendChild(style);
        }
        // Keep video playing and unmuted in-player (Edge is muted at browser level via --mute-audio)
        const video = document.querySelector('video');
        if (video) {
          video.muted = false;
          if (video.volume === 0) video.volume = 0.5;
          if (video.paused) {
            video.play().catch(() => {});
          }
        }
      })()`);
    } catch {
      // ignore transient errors
    }
  }

  async checkWatchHealth(expectedCampaign) {
    if (!this.currentWatch || !this.session.isRunning()) {
      return { healthy: false, reason: 'not watching' };
    }

    const watchAgeMs = Date.now() - Date.parse(this.currentWatch.startedAt || 0);
    if (Number.isFinite(watchAgeMs) && watchAgeMs > 3 * 60 * 60 * 1000) {
      return { healthy: false, reason: 'periodic 3h memory refresh' };
    }

    const tab = this.session.watchTab;
    if (await this._detectManualVerification(tab)) {
      return { healthy: false, reason: 'manual verification required' };
    }

    try {
      await this._ensureStreamPlaying(tab);

      const playerState = await tab
        .evaluate(`(() => {
          const v = document.querySelector('video');
          if (!v) return { hasVideo: false };
          return {
            hasVideo: true,
            hasSrc: Boolean(v.currentSrc || v.src),
            readyState: v.readyState,
            paused: v.paused,
            ended: v.ended,
            currentTime: Number(v.currentTime || 0),
          };
        })()`)
        .catch(() => null);

      if (
        !playerState?.hasVideo ||
        !playerState.hasSrc ||
        playerState.readyState < 2 ||
        playerState.paused ||
        playerState.ended
      ) {
        if (this.currentWatch) this.currentWatch.videoPlaying = false;
        return {
          healthy: false,
          reason: !playerState?.hasSrc
            ? 'video player has no stream source'
            : playerState.ended
              ? 'stream ended'
              : playerState.paused
                ? 'video player paused'
                : 'video player not playing',
        };
      }

      let now = Date.now();
      let currentTime = playerState.currentTime;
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

      // Verify stream is still live & in the right category directly from watchTab (zero extra tab!)
      const apiLive = await this._checkKickChannelLiveApi(tab, this.currentWatch.channelLogin);

      if (!apiLive?.isLive) {
        return { healthy: false, reason: 'stream went offline' };
      }

      if (
        apiLive.categoryName &&
        expectedCampaign?.gameName &&
        normalizeGameName(apiLive.categoryName) !== normalizeGameName(expectedCampaign.gameName)
      ) {
        return {
          healthy: false,
          reason: `streamer switched category to "${apiLive.categoryName}"`,
        };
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
      this.logger.info('kick', `Stopped watching stream (${reason}).`);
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

module.exports = { KickProvider };
