'use strict';

const state = {
  data: null,
  selectedProvider: 'twitch',
  campaignFilter: 'matching',
  campaignSearch: '',
  dismissedUpdateVersion: null,
  shownUpdateModalVersion: null,
  updateInstalling: false,
  updateReconnectTimer: null,
  previewEnabled: false,
  previewTimer: null,
  logs: [],
};

const els = {
  providerTabs: document.getElementById('providerTabs'),
  globalStatusPill: document.getElementById('globalStatusPill'),
  toggleRunBtn: document.getElementById('toggleRunBtn'),
  refreshBtn: document.getElementById('refreshBtn'),
  settingsBtn: document.getElementById('settingsBtn'),
  providerHeading: document.getElementById('providerHeading'),
  accountMeta: document.getElementById('accountMeta'),
  signInBtn: document.getElementById('signInBtn'),
  togglePreviewBtn: document.getElementById('togglePreviewBtn'),
  toggleBrowserBtn: document.getElementById('toggleBrowserBtn'),
  alertBanner: document.getElementById('alertBanner'),
  nowWatchingBody: document.getElementById('nowWatchingBody'),
  previewPanel: document.getElementById('previewPanel'),
  previewImg: document.getElementById('previewImg'),
  previewPlaceholder: document.getElementById('previewPlaceholder'),
  previewTimestamp: document.getElementById('previewTimestamp'),
  campaignsSubtitle: document.getElementById('campaignsSubtitle'),
  campaignFilterGroup: document.getElementById('campaignFilterGroup'),
  campaignSearchInput: document.getElementById('campaignSearchInput'),
  campaignsList: document.getElementById('campaignsList'),
  addGameForm: document.getElementById('addGameForm'),
  newGameInput: document.getElementById('newGameInput'),
  gameSearchDropdown: document.getElementById('gameSearchDropdown'),
  priorityGamesList: document.getElementById('priorityGamesList'),
  claimedCount: document.getElementById('claimedCount'),
  claimedWindowLabel: document.getElementById('claimedWindowLabel'),
  claimedList: document.getElementById('claimedList'),
  clearClaimedBtn: document.getElementById('clearClaimedBtn'),
  logContainer: document.getElementById('logContainer'),
  clearLogViewBtn: document.getElementById('clearLogViewBtn'),
  settingsModal: document.getElementById('settingsModal'),
  settingsBackdrop: document.getElementById('settingsBackdrop'),
  closeSettingsBtn: document.getElementById('closeSettingsBtn'),
  cancelSettingsBtn: document.getElementById('cancelSettingsBtn'),
  settingsForm: document.getElementById('settingsForm'),
  quitAppBtn: document.getElementById('quitAppBtn'),
  providersConfigPath: document.getElementById('providersConfigPath'),
  setAutoClaim: document.getElementById('setAutoClaim'),
  setStartWithWindows: document.getElementById('setStartWithWindows'),
  setStartMinimizedToTray: document.getElementById('setStartMinimizedToTray'),
  setAutoStart: document.getElementById('setAutoStart'),
  setOnlyLinked: document.getElementById('setOnlyLinked'),
  setPreviewDefault: document.getElementById('setPreviewDefault'),
  setCheckUpdatesOnStart: document.getElementById('setCheckUpdatesOnStart'),
  setCheckInterval: document.getElementById('setCheckInterval'),
  setIdleInterval: document.getElementById('setIdleInterval'),
  setQuality: document.getElementById('setQuality'),
  setClaimedRetentionHours: document.getElementById('setClaimedRetentionHours'),
  appVersionText: document.getElementById('appVersionText'),
  updateCheckStatus: document.getElementById('updateCheckStatus'),
  checkUpdatesBtn: document.getElementById('checkUpdatesBtn'),
  updateBanner: document.getElementById('updateBanner'),
  updateBannerText: document.getElementById('updateBannerText'),
  viewUpdateNotesBtn: document.getElementById('viewUpdateNotesBtn'),
  dismissUpdateBtn: document.getElementById('dismissUpdateBtn'),
  updateModal: document.getElementById('updateModal'),
  updateBackdrop: document.getElementById('updateBackdrop'),
  closeUpdateModalBtn: document.getElementById('closeUpdateModalBtn'),
  updateModalCloseBtn: document.getElementById('updateModalCloseBtn'),
  updateModalTitle: document.getElementById('updateModalTitle'),
  updateModalMeta: document.getElementById('updateModalMeta'),
  updateModalNotes: document.getElementById('updateModalNotes'),
  updateModalStatus: document.getElementById('updateModalStatus'),
  updateModalActionBtn: document.getElementById('updateModalActionBtn'),
  updateModalInstallBtn: document.getElementById('updateModalInstallBtn'),
  signInModal: document.getElementById('signInModal'),
  signInBackdrop: document.getElementById('signInBackdrop'),
  closeSignInBtn: document.getElementById('closeSignInBtn'),
  cancelSignInBtn: document.getElementById('cancelSignInBtn'),
  signInForm: document.getElementById('signInForm'),
  signInModalTitle: document.getElementById('signInModalTitle'),
  signInCookieName: document.getElementById('signInCookieName'),
  signInSnippet: document.getElementById('signInSnippet'),
  copySnippetBtn: document.getElementById('copySnippetBtn'),
  signInTokenInput: document.getElementById('signInTokenInput'),
  signInError: document.getElementById('signInError'),
  signInEmbeddedBtn: document.getElementById('signInEmbeddedBtn'),
  submitSignInTokenBtn: document.getElementById('submitSignInTokenBtn'),
};

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function isSafeHttpUrl(url) {
  return typeof url === 'string' && /^https?:\/\//i.test(url.trim());
}

function isGenericDropName(name) {
  const s = String(name || '').trim();
  if (!s) return true;
  return /^(?:(?:drop|tier|reward)\s*(?:#?\d+|\(\d+m\))|(?:twitch|kick)\s+drop|drop\s+reward)$/i.test(s);
}

function buildClaimedMediaLookup() {
  const byCanonicalId = new Map();
  const providers = state.data?.providers || {};
  for (const [providerId, provider] of Object.entries(providers)) {
    const allDropLists = [
      ...(Array.isArray(provider?.campaigns) ? provider.campaigns.map((c) => c?.drops) : []),
      provider?.currentWatch?.drops,
    ];
    for (const drops of allDropLists) {
      if (!Array.isArray(drops)) continue;
      for (const drop of drops) {
        if (!drop) continue;
        const info = {
          name: !isGenericDropName(drop.name) ? drop.name : null,
          imageUrl: isSafeHttpUrl(drop.imageUrl) ? drop.imageUrl : null,
        };
        if (!info.name && !info.imageUrl) continue;
        for (const bid of drop.benefitIds || []) {
          const key = `${providerId}-${bid}`;
          const prev = byCanonicalId.get(key);
          byCanonicalId.set(key, {
            name: info.name || prev?.name || null,
            imageUrl: info.imageUrl || prev?.imageUrl || null,
          });
        }
      }
    }
  }
  return byCanonicalId;
}

async function api(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(json.error || `Request failed (${res.status})`);
  }
  return json;
}

function normalizeName(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[™®©:'"’`\-_.]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function formatCampaignDateTime(isoStr, includeYear = false) {
  const ms = Date.parse(isoStr || '');
  if (!Number.isFinite(ms)) return '';
  const opts = {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  };
  if (includeYear) opts.year = 'numeric';
  return new Date(ms).toLocaleString(undefined, opts);
}

function formatDurationShort(diffMs) {
  const totalMin = Math.floor(diffMs / 60000);
  const days = Math.floor(totalMin / (60 * 24));
  const hours = Math.floor((totalMin % (60 * 24)) / 60);
  const mins = totalMin % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${Math.max(1, mins)}m`;
}

function formatTimeRemaining(endIso) {
  const endMs = Date.parse(endIso || '');
  if (!Number.isFinite(endMs)) return '';
  const diffMs = endMs - Date.now();
  if (diffMs <= 0) return 'Ended';
  return `${formatDurationShort(diffMs)} left`;
}

function formatCampaignSchedule(startAt, endAt) {
  const startMs = Date.parse(startAt || '');
  const endMs = Date.parse(endAt || '');
  const hasStart = Number.isFinite(startMs);
  const hasEnd = Number.isFinite(endMs);
  if (!hasStart && !hasEnd) return null;

  const now = Date.now();
  const isUpcoming = hasStart && startMs > now;
  const nowYear = new Date(now).getFullYear();
  const startYear = hasStart ? new Date(startMs).getFullYear() : nowYear;
  const endYear = hasEnd ? new Date(endMs).getFullYear() : nowYear;
  const includeYear =
    (hasStart && startYear !== nowYear) ||
    (hasEnd && endYear !== nowYear) ||
    (hasStart && hasEnd && startYear !== endYear);

  const startText = hasStart ? formatCampaignDateTime(startAt, includeYear) : '';
  const endText = hasEnd ? formatCampaignDateTime(endAt, includeYear) : '';
  const remainingText = isUpcoming
    ? `Starts in ${formatDurationShort(startMs - now)}`
    : hasEnd
      ? formatTimeRemaining(endAt)
      : '';

  const rangeText =
    startText && endText
      ? `${startText} – ${endText}`
      : startText
        ? `Starts ${startText}`
        : `Ends ${endText}`;

  const fullParts = [];
  if (hasStart) fullParts.push(`Starts: ${new Date(startMs).toLocaleString()}`);
  if (hasEnd) fullParts.push(`Ends: ${new Date(endMs).toLocaleString()}`);

  return {
    rangeText,
    remainingText,
    isUpcoming,
    tooltip: fullParts.join(' | '),
  };
}

function isCampaignFinished(c) {
  if (!c) return true;
  const now = Date.now();
  const endMs = c.endAt ? Date.parse(c.endAt) : NaN;
  if (Number.isFinite(endMs) && endMs <= now) return true;
  if (c.isUpcoming) return false;
  if (c.completed) return true;

  const drops = Array.isArray(c.drops) ? c.drops : [];
  if (drops.length === 0) return false;
  if (drops.every((d) => d.isClaimed)) return true;

  const timeBasedDrops = drops.filter((d) => d.isTimeBased !== false && d.requiredMinutes > 0);
  if (
    timeBasedDrops.length > 0 &&
    timeBasedDrops.every((d) => d.isClaimed) &&
    !drops.some((d) => d.canClaim)
  ) {
    return true;
  }

  return false;
}

function getSelectedProvider() {
  return state.data?.providers?.[state.selectedProvider] || null;
}

function renderAll() {
  if (!state.data) return;
  renderHeader();
  renderUpdateUI();
  renderWatchCard();
  renderCampaigns();
  renderPriorityGames();
  renderClaimedHistory();
}

function renderUpdateUI() {
  const version = state.data?.appVersion || '1.0.0';
  const u = state.data?.updateStatus || null;
  if (els.appVersionText) {
    els.appVersionText.textContent = `v${version}`;
  }

  const showBanner = Boolean(
    u?.updateAvailable &&
      u?.latestVersion &&
      state.dismissedUpdateVersion !== u.latestVersion
  );
  if (els.updateBanner) {
    els.updateBanner.classList.toggle('hidden', !showBanner);
    if (showBanner) {
      els.updateBannerText.textContent = `PieDrops v${u.latestVersion} is available (current: v${version}).`;
    }
  }

  if (els.updateCheckStatus && u) {
    els.updateCheckStatus.classList.remove('has-update', 'is-error');
    if (u.updateAvailable && u.latestVersion) {
      els.updateCheckStatus.classList.add('has-update');
      els.updateCheckStatus.innerHTML = `Update available: v${escapeHtml(u.latestVersion)} &mdash; <a href="#" id="settingsReviewUpdateLink">Review &amp; Update</a>`;
      const reviewLink = document.getElementById('settingsReviewUpdateLink');
      if (reviewLink) {
        reviewLink.addEventListener('click', (e) => {
          e.preventDefault();
          openUpdateModal(state.data?.updateStatus || u);
        });
      }
    } else if (u.error) {
      els.updateCheckStatus.classList.add('is-error');
      els.updateCheckStatus.textContent = u.error;
    } else if (u.message) {
      els.updateCheckStatus.textContent = u.message;
    } else {
      els.updateCheckStatus.textContent = '';
    }
  }

  if (u?.installProgress && els.updateModal && !els.updateModal.classList.contains('hidden')) {
    syncUpdateModalProgress(u.installProgress);
  }

  if (
    u?.updateAvailable &&
    u?.latestVersion &&
    state.shownUpdateModalVersion !== u.latestVersion &&
    state.dismissedUpdateVersion !== u.latestVersion
  ) {
    state.shownUpdateModalVersion = u.latestVersion;
    openUpdateModal(u);
  }
}

function syncUpdateModalProgress(progress) {
  if (!els.updateModalStatus || !progress) return;
  els.updateModalStatus.classList.remove('hidden', 'has-update', 'is-error');
  if (progress.stage === 'error') {
    els.updateModalStatus.classList.add('is-error');
  } else if (progress.stage === 'installing') {
    els.updateModalStatus.classList.add('has-update');
  }
  els.updateModalStatus.textContent = progress.message || '';
}

function setUpdateModalBusy(busy) {
  state.updateInstalling = Boolean(busy);
  if (els.updateModalInstallBtn) {
    els.updateModalInstallBtn.disabled = state.updateInstalling;
    els.updateModalInstallBtn.textContent = state.updateInstalling ? 'Updating...' : 'Update';
  }
  if (els.updateModalCloseBtn) {
    els.updateModalCloseBtn.disabled = state.updateInstalling;
  }
  if (els.closeUpdateModalBtn) {
    els.closeUpdateModalBtn.disabled = state.updateInstalling;
  }
}

function waitForRestartAndReload(expectedVersion) {
  if (state.updateReconnectTimer) {
    clearInterval(state.updateReconnectTimer);
    state.updateReconnectTimer = null;
  }
  let sawDisconnect = false;
  const startedAt = Date.now();

  state.updateReconnectTimer = setInterval(async () => {
    try {
      const res = await fetch('/api/state', { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json().catch(() => null);
        if (
          sawDisconnect ||
          (expectedVersion && data?.appVersion && data.appVersion === expectedVersion)
        ) {
          clearInterval(state.updateReconnectTimer);
          state.updateReconnectTimer = null;
          window.location.reload();
          return;
        }
      }
    } catch {
      sawDisconnect = true;
    }

    if (Date.now() - startedAt > 60_000) {
      clearInterval(state.updateReconnectTimer);
      state.updateReconnectTimer = null;
      syncUpdateModalProgress({
        stage: 'installing',
        message: 'Update applied. If PieDrops has not reopened automatically, relaunch it from the Start Menu or Desktop.',
      });
      setUpdateModalBusy(false);
    }
  }, 1500);
}

function openUpdateModal(updateData = null) {
  const u = updateData || state.data?.updateStatus || {};
  const current = u.currentVersion || state.data?.appVersion || '1.0.0';
  const latest = u.latestVersion || null;
  const canInstall = Boolean(u.updateAvailable && u.canAutoUpdate && u.setupDownloadUrl);

  if (u.updateAvailable && latest) {
    els.updateModalTitle.textContent = `Update Available — v${latest}`;
    els.updateModalMeta.textContent = `Installed: v${current} • Latest: v${latest}`;
    els.updateModalCloseBtn.textContent = 'Cancel';
  } else if (u.error && !latest) {
    els.updateModalTitle.textContent = 'Update Check Failed';
    els.updateModalMeta.textContent = u.error;
    els.updateModalCloseBtn.textContent = 'Close';
  } else {
    els.updateModalTitle.textContent = "You're Up to Date";
    els.updateModalMeta.textContent = latest
      ? `Installed: v${current} • Latest release: v${latest}`
      : `Installed: v${current}`;
    els.updateModalCloseBtn.textContent = 'Close';
  }

  const notes = String(u.releaseNotes || '').trim();
  els.updateModalNotes.textContent = notes || 'No patch notes provided for this release.';

  if (els.updateModalStatus) {
    if (u.installProgress && (state.updateInstalling || u.installing)) {
      syncUpdateModalProgress(u.installProgress);
    } else {
      els.updateModalStatus.classList.add('hidden');
      els.updateModalStatus.classList.remove('has-update', 'is-error');
      els.updateModalStatus.textContent = '';
    }
  }

  if (canInstall) {
    els.updateModalInstallBtn.classList.remove('hidden');
    els.updateModalActionBtn.classList.add('hidden');
    els.updateModalActionBtn.href = u.downloadUrl || u.releaseUrl || '#';
  } else {
    els.updateModalInstallBtn.classList.add('hidden');
    const actionUrl = u.updateAvailable
      ? u.downloadUrl || u.releaseUrl || ''
      : u.releaseUrl || '';
    if (actionUrl) {
      els.updateModalActionBtn.href = actionUrl;
      els.updateModalActionBtn.textContent = u.updateAvailable ? 'Download Update' : 'View on GitHub';
      els.updateModalActionBtn.className = u.updateAvailable ? 'btn btn-primary' : 'btn btn-ghost';
      els.updateModalActionBtn.classList.remove('hidden');
    } else {
      els.updateModalActionBtn.classList.add('hidden');
    }
  }

  setUpdateModalBusy(state.updateInstalling || Boolean(u.installing));
  els.updateModal.classList.remove('hidden');
}

function closeUpdateModal() {
  if (state.updateInstalling) return;
  els.updateModal.classList.add('hidden');
}

function renderHeader() {
  const provider = getSelectedProvider();
  const running = Boolean(state.data.running);

  els.toggleRunBtn.textContent = running ? 'Pause' : 'Start';
  els.toggleRunBtn.className = running ? 'btn btn-ghost' : 'btn btn-primary';

  let label = 'Idle';
  let cls = 'status-idle';
  if (!running) {
    label = 'Paused';
    cls = 'status-paused';
  } else if (provider?.status === 'watching') {
    label = 'Watching';
    cls = 'status-watching';
  } else if (provider?.status === 'needs_login' || provider?.status === 'awaiting_login') {
    label = 'Sign In Needed';
    cls = 'status-needs-login';
  } else if (provider?.status === 'needs_attention') {
    label = 'Action Needed';
    cls = 'status-attention';
  } else if (provider?.busy) {
    label = 'Syncing...';
    cls = 'status-idle';
  }

  els.globalStatusPill.textContent = label;
  els.globalStatusPill.className = `status-pill ${cls}`;

  for (const btn of els.providerTabs.querySelectorAll('.provider-tab')) {
    btn.classList.toggle('active', btn.dataset.provider === state.selectedProvider);
  }
}

function renderWatchCard() {
  const provider = getSelectedProvider();
  if (!provider) return;

  els.providerHeading.textContent = `${provider.displayName} Status`;

  if (provider.comingSoon) {
    els.accountMeta.textContent = 'Phase 2 scaffold ready — Twitch is active first';
    els.signInBtn.classList.add('hidden');
    els.togglePreviewBtn.classList.add('hidden');
    els.toggleBrowserBtn.classList.add('hidden');
    els.alertBanner.classList.add('hidden');
    els.previewPanel.classList.add('hidden');
    els.nowWatchingBody.innerHTML = `
      <div class="empty-state">
        <strong>Kick support is pre-wired in the provider architecture.</strong><br/>
        Once Twitch is running smoothly, we can enable <code>src/providers/kickProvider.js</code>
        and it will share this exact priority game list, scheduler, and preview UI.
      </div>
    `;
    return;
  }

  els.accountMeta.textContent = provider.loggedIn
    ? `Signed in as ${provider.username || 'User'}${provider.lastSyncAt ? ` · Last sync ${new Date(provider.lastSyncAt).toLocaleTimeString()}` : ''}`
    : 'Not signed in';

  els.signInBtn.textContent = `Sign In to ${provider.displayName}`;
  els.signInBtn.classList.toggle('hidden', Boolean(provider.loggedIn));

  els.toggleBrowserBtn.classList.remove('hidden');
  els.toggleBrowserBtn.textContent = provider.browserVisible ? 'Hide Browser' : 'Show Browser';

  const hasWatch = Boolean(provider.currentWatch);
  els.togglePreviewBtn.classList.toggle('hidden', !hasWatch);
  els.togglePreviewBtn.textContent = state.previewEnabled ? 'Hide Preview' : 'Show Preview';

  if (provider.needsManualAction && provider.manualActionReason) {
    els.alertBanner.textContent = provider.manualActionReason;
    els.alertBanner.classList.remove('hidden');
  } else {
    els.alertBanner.classList.add('hidden');
  }

  if (!provider.loggedIn) {
    els.nowWatchingBody.innerHTML = `
      <div class="empty-state">
        Click <strong>Sign In to ${escapeHtml(provider.displayName)}</strong> above to sign in with your normal browser (or inside the app window).
        Your session stays saved locally so PieDrops can watch &amp; claim automatically.
      </div>
    `;
    updatePreviewPolling();
    return;
  }

  if (!hasWatch) {
    const gamesCount = (state.data.settings.priorityGames || []).filter((g) => g.enabled).length;
    const msg =
      gamesCount === 0
        ? 'Add one or more games to your <strong>Priority Game List</strong> on the right (or pick from <strong>All Live</strong> campaigns below) to start watching.'
        : !state.data.running
          ? 'PieDrops is paused. Click <strong>Start</strong> to resume watching.'
          : provider.busy
            ? 'Syncing campaigns and finding a live drops-enabled stream...'
            : provider.statusMessage
              ? escapeHtml(provider.statusMessage)
              : 'No uncompleted active drops right now for your priority games. PieDrops will re-check automatically.';
    els.nowWatchingBody.innerHTML = `<div class="empty-state">${msg}</div>`;
    updatePreviewPolling();
    return;
  }

  const w = provider.currentWatch;
  const matchedWatchCampaign = (provider.campaigns || []).find((c) => c.id === w.campaignId) || null;
  const watchSchedule = formatCampaignSchedule(
    w.campaignStartAt || matchedWatchCampaign?.startAt,
    w.campaignEndAt || matchedWatchCampaign?.endAt
  );
  const watchScheduleHtml = watchSchedule
    ? `<div class="meta-sub" title="${escapeHtml(watchSchedule.tooltip)}">${escapeHtml(watchSchedule.rangeText)}${
        watchSchedule.remainingText
          ? ` <span class="schedule-remaining">&middot; ${escapeHtml(watchSchedule.remainingText)}</span>`
          : ''
      }</div>`
    : '';
  const dropsHtml = (w.drops || []).length
    ? `<div class="drop-rows">${w.drops
        .map((d) => {
          const thumb = isSafeHttpUrl(d.imageUrl)
            ? `<img class="drop-thumb" src="${escapeHtml(d.imageUrl)}" alt="" loading="lazy" onerror="this.classList.add('hidden')" />`
            : '';
          return `
        <div class="drop-row">
          <div class="drop-row-body">
            ${thumb}
            <div class="drop-row-main">
              <div class="drop-row-head">
                <span class="drop-name"><strong>${escapeHtml(d.name)}</strong></span>
                <span class="muted">${
                  d.isClaimed
                    ? 'Claimed'
                    : d.canClaim
                      ? 'Ready to claim'
                      : d.isTimeBased === false || d.requiredMinutes <= 0
                        ? 'Event / Non-time drop'
                        : `${d.currentMinutes} / ${d.requiredMinutes} min (${d.percent}%)`
                }</span>
              </div>
              <div class="progress-track">
                <div class="progress-fill ${d.isClaimed ? 'claimed' : ''}" style="width:${d.percent}%"></div>
              </div>
            </div>
          </div>
        </div>`;
        })
        .join('')}</div>`
    : '<p class="muted">Watching stream — drop progress will update on the next inventory check.</p>';

  const playbackBadge =
    w.videoPlaying === false
      ? '<span class="telemetry-badge telemetry-warn">Stalled / Buffering</span>'
      : '<span class="telemetry-badge telemetry-ok">Verified Playing</span>';

  els.nowWatchingBody.innerHTML = `
    <div class="watch-summary">
      <div class="watch-meta-grid">
        <div class="meta-box">
          <div class="meta-label">Game</div>
          <div class="meta-value">${escapeHtml(w.gameName)}</div>
        </div>
        <div class="meta-box">
          <div class="meta-label">Channel (Muted · 160p) ${playbackBadge}</div>
          <div class="meta-value">${escapeHtml(w.channelDisplayName || w.channelLogin)}</div>
        </div>
        <div class="meta-box">
          <div class="meta-label">Campaign</div>
          <div class="meta-value">${escapeHtml(w.campaignName)}</div>
          ${watchScheduleHtml}
        </div>
      </div>
      ${dropsHtml}
    </div>
  `;

  updatePreviewPolling();
}

function renderCampaigns() {
  const provider = getSelectedProvider();
  if (!provider || provider.comingSoon) {
    els.campaignsSubtitle.textContent = 'Switch to Twitch to browse active campaigns';
    els.campaignsList.innerHTML = '<div class="empty-state">No campaigns for this provider yet.</div>';
    return;
  }

  const priorityGames = state.data.settings.priorityGames || [];
  const priorityNormSet = new Set(priorityGames.map((g) => normalizeName(g.name)));
  const priorityRankMap = new Map(priorityGames.map((g, idx) => [normalizeName(g.name), idx]));
  const query = state.campaignSearch.trim().toLowerCase();
  const watchingCampaignId = provider.currentWatch?.campaignId || null;
  const watchingGameNorm = normalizeName(provider.currentWatch?.gameName || '');
  // Exclude the currently watched campaign since it is already shown in full at the top
  const allCampaigns = (provider.campaigns || []).filter(
    (c) => !isCampaignFinished(c) && (!watchingCampaignId || c.id !== watchingCampaignId)
  );

  const filtered = allCampaigns.filter((c) => {
    if (state.campaignFilter === 'matching' && !priorityNormSet.has(normalizeName(c.gameName))) {
      return false;
    }
    if (query) {
      const hay = `${c.gameName} ${c.name}`.toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });

  // Sort: 1) active before upcoming, 2) same game as watched,
  // 3) priority game list order, 4) watch progress (active) or soonest start (upcoming), 5) alphabetical.
  filtered.sort((a, b) => {
    const aUpcoming = a.isUpcoming ? 1 : 0;
    const bUpcoming = b.isUpcoming ? 1 : 0;
    if (aUpcoming !== bUpcoming) return aUpcoming - bUpcoming;

    if (watchingGameNorm) {
      const aSameGame = normalizeName(a.gameName) === watchingGameNorm ? 0 : 1;
      const bSameGame = normalizeName(b.gameName) === watchingGameNorm ? 0 : 1;
      if (aSameGame !== bSameGame) return aSameGame - bSameGame;
    }

    const aRank = priorityRankMap.has(normalizeName(a.gameName))
      ? priorityRankMap.get(normalizeName(a.gameName))
      : 9999;
    const bRank = priorityRankMap.has(normalizeName(b.gameName))
      ? priorityRankMap.get(normalizeName(b.gameName))
      : 9999;
    if (aRank !== bRank) return aRank - bRank;

    if (aUpcoming && bUpcoming) {
      const aStart = a.startAt ? Date.parse(a.startAt) : Number.MAX_SAFE_INTEGER;
      const bStart = b.startAt ? Date.parse(b.startAt) : Number.MAX_SAFE_INTEGER;
      if (aStart !== bStart) return aStart - bStart;
    } else {
      const aProg = (a.drops || []).reduce((sum, d) => sum + (d.currentMinutes || 0), 0);
      const bProg = (b.drops || []).reduce((sum, d) => sum + (d.currentMinutes || 0), 0);
      if (aProg !== bProg) return bProg - aProg;
    }

    return a.gameName.localeCompare(b.gameName) || a.name.localeCompare(b.name);
  });

  const activeTotal = allCampaigns.filter((c) => !c.isUpcoming).length;
  const upcomingTotal = allCampaigns.filter((c) => c.isUpcoming).length;
  els.campaignsSubtitle.textContent = upcomingTotal > 0
    ? `${filtered.length} shown · ${activeTotal} active · ${upcomingTotal} upcoming`
    : `${filtered.length} shown · ${activeTotal} active`;

  if (filtered.length === 0) {
    const hint =
      state.campaignFilter === 'matching' && !query && watchingCampaignId
        ? 'Your active campaign is currently being watched above. No other active or upcoming campaigns for your priority games right now. Switch to <strong>All Campaigns</strong> to browse.'
        : state.campaignFilter === 'matching' && allCampaigns.length > 0
          ? 'All active drops for your priority games are finished (check Claimed History on the right) or none are live yet. Switch to <strong>All Campaigns</strong> to browse.'
          : 'No other active or upcoming campaigns found.';
    els.campaignsList.innerHTML = `<div class="empty-state">${hint}</div>`;
    return;
  }

  els.campaignsList.innerHTML = filtered
    .map((c) => {
      const inPriority = priorityNormSet.has(normalizeName(c.gameName));
      const statusBadge = c.isUpcoming
        ? '<span class="tag tag-upcoming">Upcoming</span>'
        : '';
      const linkBadge =
        c.isAccountConnected === true
          ? '<span class="tag tag-green">Account Linked</span>'
          : c.isAccountConnected === false
            ? c.accountLinkURL
              ? `<a class="tag tag-warn tag-link" href="${escapeHtml(c.accountLinkURL)}" target="_blank" rel="noopener noreferrer" title="Open publisher account link page">Account Not Linked ↗</a>`
              : '<span class="tag tag-warn">Account Not Linked</span>'
            : '';

      const actionBtn = inPriority
        ? '<span class="tag">In Priority List</span>'
        : `<button class="btn btn-xs btn-primary add-from-campaign-btn" data-game="${escapeHtml(c.gameName)}">+ Add to Priority</button>`;

      const visibleDrops = c.drops || [];

      const dropsSummary = visibleDrops.length
        ? `<div class="drop-rows">${visibleDrops
            .map((d) => {
              const thumb = isSafeHttpUrl(d.imageUrl)
                ? `<img class="drop-thumb drop-thumb-sm" src="${escapeHtml(d.imageUrl)}" alt="" loading="lazy" onerror="this.classList.add('hidden')" />`
                : '';
              return `
            <div class="drop-row">
              <div class="drop-row-body">
                ${thumb}
                <div class="drop-row-main">
                  <div class="drop-row-head">
                    <span class="drop-name">${escapeHtml(d.name)}</span>
                    <span class="muted">${
                      d.isClaimed
                        ? 'Claimed'
                        : d.isTimeBased === false || d.requiredMinutes <= 0
                          ? 'Non-time drop'
                          : `${d.currentMinutes}/${d.requiredMinutes}m (${d.percent}%)`
                    }</span>
                  </div>
                  <div class="progress-track">
                    <div class="progress-fill ${d.isClaimed ? 'claimed' : ''}" style="width:${d.percent}%"></div>
                  </div>
                </div>
              </div>
            </div>`;
            })
            .join('')}</div>`
        : c.isUpcoming
          ? '<div class="muted">Upcoming campaign — drops will unlock when this event starts.</div>'
          : '<div class="muted">Active campaign — drops progress appears once watching begins.</div>';

      const schedule = formatCampaignSchedule(c.startAt, c.endAt);
      const scheduleHtml = schedule
        ? `<div class="campaign-dates" title="${escapeHtml(schedule.tooltip)}">${escapeHtml(schedule.rangeText)}${
            schedule.remainingText
              ? ` <span class="${schedule.isUpcoming ? 'schedule-upcoming' : 'schedule-remaining'}">&middot; ${escapeHtml(schedule.remainingText)}</span>`
              : ''
          }</div>`
        : '';

      return `
        <div class="campaign-item ${c.isUpcoming ? 'is-upcoming' : ''}">
          <div class="campaign-item-head">
            <div>
              <div class="campaign-game">${escapeHtml(c.gameName)}</div>
              <div class="campaign-name">${escapeHtml(c.name)}</div>
              ${scheduleHtml}
            </div>
            <div class="btn-group">
              ${statusBadge}
              ${linkBadge}
              ${actionBtn}
            </div>
          </div>
          ${dropsSummary}
        </div>
      `;
    })
    .join('');

  for (const btn of els.campaignsList.querySelectorAll('.add-from-campaign-btn')) {
    btn.addEventListener('click', async () => {
      await api('/api/games', {
        method: 'POST',
        body: JSON.stringify({ name: btn.dataset.game }),
      });
    });
  }
}

function renderPriorityGames() {
  const games = state.data.settings.priorityGames || [];
  if (games.length === 0) {
    els.priorityGamesList.innerHTML =
      '<div class="empty-state">No games added yet. Add a game above or pick one from All Live campaigns.</div>';
    return;
  }

  els.priorityGamesList.innerHTML = games
    .map(
      (g, idx) => `
      <div class="priority-item ${g.enabled ? '' : 'disabled'}" data-id="${escapeHtml(g.id)}">
        <div class="priority-left">
          <span class="priority-rank">${idx + 1}</span>
          <span class="priority-name" title="${escapeHtml(g.name)}">${escapeHtml(g.name)}</span>
        </div>
        <div class="priority-actions">
          <button class="btn btn-xs btn-ghost move-up-btn" ${idx === 0 ? 'disabled' : ''} title="Move up">&#9650;</button>
          <button class="btn btn-xs btn-ghost move-down-btn" ${idx === games.length - 1 ? 'disabled' : ''} title="Move down">&#9660;</button>
          <button class="btn btn-xs btn-ghost toggle-game-btn" title="Enable/Disable">${g.enabled ? 'On' : 'Off'}</button>
          <button class="btn btn-xs btn-danger remove-game-btn" title="Remove">&times;</button>
        </div>
      </div>`
    )
    .join('');

  const items = Array.from(els.priorityGamesList.querySelectorAll('.priority-item'));
  items.forEach((el, idx) => {
    const id = el.dataset.id;

    el.querySelector('.move-up-btn').addEventListener('click', async () => {
      if (idx === 0) return;
      const ids = games.map((g) => g.id);
      [ids[idx - 1], ids[idx]] = [ids[idx], ids[idx - 1]];
      await api('/api/games/reorder', { method: 'POST', body: JSON.stringify({ orderedIds: ids }) });
    });

    el.querySelector('.move-down-btn').addEventListener('click', async () => {
      if (idx >= games.length - 1) return;
      const ids = games.map((g) => g.id);
      [ids[idx + 1], ids[idx]] = [ids[idx], ids[idx + 1]];
      await api('/api/games/reorder', { method: 'POST', body: JSON.stringify({ orderedIds: ids }) });
    });

    el.querySelector('.toggle-game-btn').addEventListener('click', async () => {
      await api(`/api/games/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled: !games[idx].enabled }),
      });
    });

    el.querySelector('.remove-game-btn').addEventListener('click', async () => {
      await api(`/api/games/${encodeURIComponent(id)}`, { method: 'DELETE' });
    });
  });
}

function formatClaimedTime(isoStr) {
  const ms = Date.parse(isoStr || '');
  if (!Number.isFinite(ms)) return '';
  const diffMin = Math.round((Date.now() - ms) / 60000);
  if (diffMin < 1) return 'Just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

function formatRetentionLabel(hours) {
  if (!hours || hours <= 0) return 'All saved history';
  if (hours === 24) return 'Last 24 hours';
  if (hours % 24 === 0) return `Last ${hours / 24} days`;
  return `Last ${hours} hours`;
}

function renderClaimedHistory() {
  const settings = state.data.settings || {};
  const allClaimed = settings.claimedHistory || [];
  const retentionHours =
    settings.claimedHistoryRetentionHours !== undefined
      ? Number(settings.claimedHistoryRetentionHours)
      : 24;
  const clearedAtMs = settings.claimedHistoryClearedAt
    ? Date.parse(settings.claimedHistoryClearedAt)
    : NaN;
  const retentionCutoffMs =
    retentionHours > 0 ? Date.now() - retentionHours * 60 * 60 * 1000 : 0;

  const visibleClaimed = allClaimed.filter((c) => {
    const ms = Date.parse(c?.claimedAt || '');
    if (Number.isFinite(clearedAtMs) && (!Number.isFinite(ms) || ms <= clearedAtMs)) {
      return false;
    }
    if (retentionCutoffMs > 0 && (!Number.isFinite(ms) || ms < retentionCutoffMs)) {
      return false;
    }
    return true;
  });

  els.claimedCount.textContent = String(visibleClaimed.length);
  if (els.claimedWindowLabel) {
    els.claimedWindowLabel.textContent = formatRetentionLabel(retentionHours);
  }

  if (visibleClaimed.length === 0) {
    const emptyMsg =
      retentionHours > 0
        ? `No drops claimed in the ${formatRetentionLabel(retentionHours).toLowerCase()}.`
        : 'No drops claimed yet.';
    els.claimedList.innerHTML = `<div class="empty-state">${escapeHtml(emptyMsg)}</div>`;
    return;
  }

  const mediaLookup = buildClaimedMediaLookup();

  els.claimedList.innerHTML = visibleClaimed
    .slice(0, 50)
    .map((c) => {
      const matched = c.id ? mediaLookup.get(c.id) : null;
      const imgUrl = isSafeHttpUrl(c.imageUrl) ? c.imageUrl : matched?.imageUrl || null;
      const displayName =
        (!isGenericDropName(c.dropName) ? c.dropName : matched?.name) || c.dropName;
      const thumb = imgUrl
        ? `<img class="claimed-thumb" src="${escapeHtml(imgUrl)}" alt="" loading="lazy" onerror="this.classList.add('hidden')" />`
        : '';
      return `
      <div class="claimed-item">
        <div class="claimed-item-main">
          ${thumb}
          <div class="claimed-item-text">
            <strong>${escapeHtml(displayName)}</strong>
            <span class="muted">(${escapeHtml(c.gameName)})</span>
          </div>
        </div>
        <span class="muted claimed-time">${escapeHtml(formatClaimedTime(c.claimedAt))}</span>
      </div>`;
    })
    .join('');
}

function appendLog(entry) {
  state.logs.push(entry);
  if (state.logs.length > 200) state.logs.shift();

  const div = document.createElement('div');
  div.className = `log-line log-${entry.level || 'info'}`;
  const time = (entry.timestamp || '').slice(11, 19);
  div.innerHTML = `<span class="log-time">[${escapeHtml(time)}]</span> [${escapeHtml(entry.source)}] ${escapeHtml(entry.message)}`;
  els.logContainer.appendChild(div);
  els.logContainer.scrollTop = els.logContainer.scrollHeight;
}

function renderAllLogs() {
  els.logContainer.innerHTML = '';
  for (const entry of state.logs) {
    const div = document.createElement('div');
    div.className = `log-line log-${entry.level || 'info'}`;
    const time = (entry.timestamp || '').slice(11, 19);
    div.innerHTML = `<span class="log-time">[${escapeHtml(time)}]</span> [${escapeHtml(entry.source)}] ${escapeHtml(entry.message)}`;
    els.logContainer.appendChild(div);
  }
  els.logContainer.scrollTop = els.logContainer.scrollHeight;
}

async function fetchPreviewFrame() {
  const provider = getSelectedProvider();
  if (!state.previewEnabled || !provider?.currentWatch) return;

  try {
    const res = await api(`/api/providers/${encodeURIComponent(provider.id)}/preview`);
    if (res.available && res.image) {
      els.previewImg.src = res.image;
      els.previewImg.classList.remove('hidden');
      els.previewPlaceholder.classList.add('hidden');
      els.previewTimestamp.textContent = new Date(res.capturedAt).toLocaleTimeString();
    } else {
      els.previewImg.classList.add('hidden');
      els.previewPlaceholder.classList.remove('hidden');
    }
  } catch {
    // ignore transient preview capture errors
  }
}

function updatePreviewPolling() {
  const provider = getSelectedProvider();
  const shouldShow = Boolean(state.previewEnabled && provider?.currentWatch && !provider.comingSoon);
  els.previewPanel.classList.toggle('hidden', !shouldShow);

  if (shouldShow && !state.previewTimer) {
    fetchPreviewFrame();
    state.previewTimer = setInterval(fetchPreviewFrame, 2500);
  } else if (!shouldShow && state.previewTimer) {
    clearInterval(state.previewTimer);
    state.previewTimer = null;
  }
}

function openSettingsModal() {
  if (!state.data) return;
  const s = state.data.settings;
  els.setAutoClaim.checked = Boolean(s.autoClaim);
  els.setStartWithWindows.checked = Boolean(state.data.startWithWindows);
  els.setStartMinimizedToTray.checked = s.startMinimizedToTray !== false;
  els.setAutoStart.checked = Boolean(s.autoStartWatching);
  els.setOnlyLinked.checked = Boolean(s.onlyLinkedAccounts);
  els.setPreviewDefault.checked = Boolean(s.showPreviewByDefault);
  els.setCheckUpdatesOnStart.checked = s.checkForUpdatesOnStart !== false;
  els.setCheckInterval.value = s.checkIntervalSeconds || 180;
  els.setIdleInterval.value = s.idleCheckIntervalSeconds || 600;
  els.setQuality.value = s.preferredQuality || '160p30';
  if (els.setClaimedRetentionHours) {
    const ret = s.claimedHistoryRetentionHours !== undefined ? String(s.claimedHistoryRetentionHours) : '24';
    els.setClaimedRetentionHours.value = ret;
  }
  els.providersConfigPath.textContent = state.data.providersConfigPath || 'config/providers.json';
  renderUpdateUI();
  els.settingsModal.classList.remove('hidden');
}

function closeSettingsModal() {
  els.settingsModal.classList.add('hidden');
}

function openSignInModal(providerId) {
  const isKick = providerId === 'kick';
  const cookieName = isKick ? 'session_token' : 'auth-token';
  const displayName = isKick ? 'Kick' : 'Twitch';
  const snippet = `copy(document.cookie.match(/(?:^|; )${cookieName}=([^;]+)/)?.[1] || '')`;

  els.signInModalTitle.textContent = `Sign In to ${displayName}`;
  els.signInCookieName.textContent = cookieName;
  els.signInSnippet.textContent = snippet;
  els.signInTokenInput.value = '';
  els.signInError.classList.add('hidden');
  els.signInError.textContent = '';
  els.signInModal.dataset.provider = providerId;
  els.signInModal.classList.remove('hidden');
  els.signInTokenInput.focus();
}

function closeSignInModal() {
  els.signInModal.classList.add('hidden');
}

const acState = {
  items: [],
  activeIndex: -1,
  open: false,
  timer: null,
  lastQuery: '',
};

function hideGameSuggestions() {
  acState.open = false;
  acState.activeIndex = -1;
  acState.items = [];
  els.gameSearchDropdown.classList.add('hidden');
  els.gameSearchDropdown.innerHTML = '';
}

function selectGameSuggestion(name) {
  els.newGameInput.value = name;
  hideGameSuggestions();
  els.newGameInput.focus();
}

function renderGameSuggestions() {
  if (!acState.items.length) {
    hideGameSuggestions();
    return;
  }

  acState.open = true;
  els.gameSearchDropdown.classList.remove('hidden');
  els.gameSearchDropdown.innerHTML = acState.items
    .map((item, idx) => {
      const art = item.boxArt
        ? `<img class="autocomplete-art" src="${escapeHtml(item.boxArt)}" alt="" loading="lazy" />`
        : '<div class="autocomplete-art-placeholder"></div>';
      const badge = item.hasLiveDrops
        ? '<span class="tag tag-green">Live Drops</span>'
        : '';
      return `
        <div class="autocomplete-item ${idx === acState.activeIndex ? 'active' : ''}" role="option" data-index="${idx}">
          ${art}
          <span class="autocomplete-name">${escapeHtml(item.name)}</span>
          ${badge}
        </div>
      `;
    })
    .join('');

  for (const el of els.gameSearchDropdown.querySelectorAll('.autocomplete-item')) {
    el.addEventListener('mousedown', (e) => {
      e.preventDefault();
      const idx = Number(el.dataset.index);
      const item = acState.items[idx];
      if (item) selectGameSuggestion(item.name);
    });
  }
}

function bindGameAutocomplete() {
  els.newGameInput.addEventListener('input', () => {
    const q = els.newGameInput.value.trim();
    if (acState.timer) clearTimeout(acState.timer);
    if (q.length < 2) {
      hideGameSuggestions();
      return;
    }
    acState.timer = setTimeout(async () => {
      acState.lastQuery = q;
      try {
        const res = await api(`/api/games/search?q=${encodeURIComponent(q)}`);
        if (els.newGameInput.value.trim() !== acState.lastQuery) return;
        acState.items = Array.isArray(res.results) ? res.results : [];
        acState.activeIndex = -1;
        renderGameSuggestions();
      } catch {
        hideGameSuggestions();
      }
    }, 250);
  });

  els.newGameInput.addEventListener('keydown', (e) => {
    if (!acState.open || acState.items.length === 0) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      acState.activeIndex = (acState.activeIndex + 1) % acState.items.length;
      renderGameSuggestions();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      acState.activeIndex = (acState.activeIndex - 1 + acState.items.length) % acState.items.length;
      renderGameSuggestions();
    } else if (e.key === 'Enter' && acState.activeIndex >= 0) {
      e.preventDefault();
      const item = acState.items[acState.activeIndex];
      if (item) selectGameSuggestion(item.name);
    } else if (e.key === 'Escape') {
      hideGameSuggestions();
    }
  });

  document.addEventListener('click', (e) => {
    if (!e.target.closest('.autocomplete-wrap')) {
      hideGameSuggestions();
    }
  });
}

function bindEvents() {
  els.providerTabs.addEventListener('click', (e) => {
    const btn = e.target.closest('.provider-tab');
    if (!btn) return;
    state.selectedProvider = btn.dataset.provider;
    renderAll();
  });

  els.toggleRunBtn.addEventListener('click', async () => {
    const running = Boolean(state.data?.running);
    await api(running ? '/api/scheduler/pause' : '/api/scheduler/start', { method: 'POST' });
  });

  els.refreshBtn.addEventListener('click', async () => {
    await api('/api/scheduler/refresh', {
      method: 'POST',
      body: JSON.stringify({ providerId: state.selectedProvider }),
    });
  });

  els.signInBtn.addEventListener('click', async () => {
    const providerId = state.selectedProvider;
    els.signInBtn.disabled = true;
    try {
      await api(`/api/providers/${encodeURIComponent(providerId)}/login`, {
        method: 'POST',
        body: JSON.stringify({ mode: 'embedded' }),
      });
    } catch {
      // Fallback to guided token modal only if embedded browser launch fails
      openSignInModal(providerId);
    } finally {
      els.signInBtn.disabled = false;
    }
  });

  els.closeSignInBtn.addEventListener('click', closeSignInModal);
  els.cancelSignInBtn.addEventListener('click', closeSignInModal);
  els.signInBackdrop.addEventListener('click', closeSignInModal);

  els.copySnippetBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(els.signInSnippet.textContent);
      els.copySnippetBtn.textContent = 'Copied!';
      setTimeout(() => {
        els.copySnippetBtn.textContent = 'Copy';
      }, 1500);
    } catch {
      // ignore clipboard errors
    }
  });

  els.signInEmbeddedBtn.addEventListener('click', async () => {
    const providerId = els.signInModal.dataset.provider || state.selectedProvider;
    closeSignInModal();
    await api(`/api/providers/${encodeURIComponent(providerId)}/login`, {
      method: 'POST',
      body: JSON.stringify({ mode: 'embedded' }),
    });
  });

  els.signInForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const providerId = els.signInModal.dataset.provider || state.selectedProvider;
    const token = els.signInTokenInput.value.trim();
    if (!token) return;

    els.signInError.classList.add('hidden');
    els.submitSignInTokenBtn.disabled = true;
    els.submitSignInTokenBtn.textContent = 'Connecting...';
    try {
      const res = await api(`/api/providers/${encodeURIComponent(providerId)}/import-token`, {
        method: 'POST',
        body: JSON.stringify({ token }),
      });
      if (!res.loggedIn) {
        els.signInError.textContent = 'Token was rejected or expired. Please copy a fresh cookie value.';
        els.signInError.classList.remove('hidden');
      } else {
        closeSignInModal();
      }
    } catch (err) {
      els.signInError.textContent = err.message || 'Failed to import session token.';
      els.signInError.classList.remove('hidden');
    } finally {
      els.submitSignInTokenBtn.disabled = false;
      els.submitSignInTokenBtn.textContent = 'Connect Account';
    }
  });

  els.toggleBrowserBtn.addEventListener('click', async () => {
    const provider = getSelectedProvider();
    if (!provider) return;
    await api(`/api/providers/${encodeURIComponent(provider.id)}/browser-visibility`, {
      method: 'POST',
      body: JSON.stringify({ visible: !provider.browserVisible }),
    });
  });

  els.togglePreviewBtn.addEventListener('click', () => {
    state.previewEnabled = !state.previewEnabled;
    renderWatchCard();
  });

  els.campaignFilterGroup.addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    state.campaignFilter = btn.dataset.filter;
    for (const b of els.campaignFilterGroup.querySelectorAll('.seg-btn')) {
      b.classList.toggle('active', b === btn);
    }
    renderCampaigns();
  });

  els.campaignSearchInput.addEventListener('input', () => {
    state.campaignSearch = els.campaignSearchInput.value;
    renderCampaigns();
  });

  els.addGameForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (acState.open && acState.activeIndex >= 0 && acState.items[acState.activeIndex]) {
      selectGameSuggestion(acState.items[acState.activeIndex].name);
      return;
    }
    const name = els.newGameInput.value.trim();
    if (!name) return;
    hideGameSuggestions();
    await api('/api/games', {
      method: 'POST',
      body: JSON.stringify({ name }),
    });
    els.newGameInput.value = '';
  });

  bindGameAutocomplete();

  els.clearClaimedBtn.addEventListener('click', async () => {
    await api('/api/claimed', { method: 'DELETE' });
  });

  els.clearLogViewBtn.addEventListener('click', () => {
    state.logs = [];
    els.logContainer.innerHTML = '';
  });

  els.settingsBtn.addEventListener('click', openSettingsModal);
  els.closeSettingsBtn.addEventListener('click', closeSettingsModal);
  els.cancelSettingsBtn.addEventListener('click', closeSettingsModal);
  els.settingsBackdrop.addEventListener('click', closeSettingsModal);

  els.settingsForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    await api('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify({
        autoClaim: els.setAutoClaim.checked,
        startWithWindows: els.setStartWithWindows.checked,
        startMinimizedToTray: els.setStartMinimizedToTray.checked,
        autoStartWatching: els.setAutoStart.checked,
        onlyLinkedAccounts: els.setOnlyLinked.checked,
        showPreviewByDefault: els.setPreviewDefault.checked,
        checkForUpdatesOnStart: els.setCheckUpdatesOnStart.checked,
        checkIntervalSeconds: Number(els.setCheckInterval.value),
        idleCheckIntervalSeconds: Number(els.setIdleInterval.value),
        preferredQuality: els.setQuality.value,
        claimedHistoryRetentionHours: els.setClaimedRetentionHours
          ? Number(els.setClaimedRetentionHours.value)
          : 24,
      }),
    });
    closeSettingsModal();
  });

  els.checkUpdatesBtn.addEventListener('click', async () => {
    els.checkUpdatesBtn.disabled = true;
    els.checkUpdatesBtn.textContent = 'Checking...';
    try {
      const res = await api('/api/updates/check', { method: 'POST' });
      if (state.data) {
        state.data.updateStatus = res;
      }
      if (res?.latestVersion) {
        state.shownUpdateModalVersion = res.latestVersion;
      }
      renderUpdateUI();
      openUpdateModal(res);
    } catch (err) {
      els.updateCheckStatus.classList.remove('has-update');
      els.updateCheckStatus.classList.add('is-error');
      els.updateCheckStatus.textContent = err.message || 'Failed to check for updates.';
      openUpdateModal({
        currentVersion: state.data?.appVersion || '1.0.0',
        error: err.message || 'Failed to check for updates.',
      });
    } finally {
      els.checkUpdatesBtn.disabled = false;
      els.checkUpdatesBtn.textContent = 'Check for Updates';
    }
  });

  els.viewUpdateNotesBtn.addEventListener('click', () => {
    openUpdateModal(state.data?.updateStatus || null);
  });
  els.closeUpdateModalBtn.addEventListener('click', closeUpdateModal);
  els.updateModalCloseBtn.addEventListener('click', closeUpdateModal);
  els.updateBackdrop.addEventListener('click', closeUpdateModal);

  els.updateModalInstallBtn.addEventListener('click', async () => {
    if (state.updateInstalling) return;
    const u = state.data?.updateStatus || {};
    const targetVer = u.latestVersion || '';
    setUpdateModalBusy(true);
    syncUpdateModalProgress({
      stage: 'downloading',
      message: targetVer
        ? `Downloading PieDrops v${targetVer}...`
        : 'Downloading PieDrops update...',
    });

    try {
      const res = await api('/api/updates/install', { method: 'POST' });
      syncUpdateModalProgress({
        stage: 'installing',
        message: `Installing v${res.latestVersion || targetVer} and restarting PieDrops...`,
      });
      waitForRestartAndReload(res.latestVersion || targetVer);
    } catch (err) {
      setUpdateModalBusy(false);
      syncUpdateModalProgress({
        stage: 'error',
        message: `Auto-update failed: ${err.message || 'Unknown error'}`,
      });
      if (u.downloadUrl || u.releaseUrl) {
        els.updateModalActionBtn.href = u.downloadUrl || u.releaseUrl;
        els.updateModalActionBtn.textContent = 'Download Manually';
        els.updateModalActionBtn.className = 'btn btn-ghost';
        els.updateModalActionBtn.classList.remove('hidden');
      }
    }
  });

  els.dismissUpdateBtn.addEventListener('click', () => {
    state.dismissedUpdateVersion = state.data?.updateStatus?.latestVersion || '__dismissed__';
    renderUpdateUI();
  });

  els.quitAppBtn.addEventListener('click', async () => {
    if (!confirm('Stop watching drops and quit PieDrops?')) return;
    await api('/api/app/shutdown', { method: 'POST' });
    window.close();
  });
}

let eventSource = null;
let lastStateUpdateAt = 0;
let sseReconnectTimer = null;

async function refreshStateFromApi() {
  try {
    const fresh = await api('/api/state');
    state.data = fresh;
    if (Array.isArray(fresh.logs) && fresh.logs.length > 0 && state.logs.length === 0) {
      state.logs = fresh.logs;
      renderAllLogs();
    }
    lastStateUpdateAt = Date.now();
    renderAll();
  } catch {
    // ignore transient poll errors; next tick or SSE reconnect will recover
  }
}

function connectEvents() {
  if (sseReconnectTimer) {
    clearTimeout(sseReconnectTimer);
    sseReconnectTimer = null;
  }
  if (eventSource) {
    try {
      eventSource.close();
    } catch {
      // ignore
    }
    eventSource = null;
  }

  const es = new EventSource('/api/events');
  eventSource = es;

  es.addEventListener('state', (ev) => {
    try {
      state.data = JSON.parse(ev.data);
      lastStateUpdateAt = Date.now();
      renderAll();
    } catch {
      // ignore
    }
  });
  es.addEventListener('log', (ev) => {
    try {
      appendLog(JSON.parse(ev.data));
    } catch {
      // ignore
    }
  });
  es.onerror = () => {
    if (eventSource === es) {
      try {
        es.close();
      } catch {
        // ignore
      }
      eventSource = null;
      if (!sseReconnectTimer) {
        sseReconnectTimer = setTimeout(() => {
          sseReconnectTimer = null;
          refreshStateFromApi();
          connectEvents();
        }, 4000);
      }
    }
  };
}

async function init() {
  bindEvents();

  const initial = await api('/api/state');
  state.data = initial;
  state.logs = Array.isArray(initial.logs) ? initial.logs : [];
  state.previewEnabled = Boolean(initial.settings?.showPreviewByDefault);
  lastStateUpdateAt = Date.now();
  renderAll();
  renderAllLogs();

  connectEvents();

  // Fallback watchdog: keep UI live even if browser throttles/drops SSE across sleep or restarts
  setInterval(() => {
    if (Date.now() - lastStateUpdateAt > 90_000) {
      refreshStateFromApi();
      if (!eventSource || eventSource.readyState === EventSource.CLOSED) {
        connectEvents();
      }
    }
  }, 30_000);

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && Date.now() - lastStateUpdateAt > 15_000) {
      refreshStateFromApi();
    }
  });
}

init().catch((err) => {
  console.error('Failed to initialize PieDrops UI:', err);
});
