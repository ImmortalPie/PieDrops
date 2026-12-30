'use strict';

const state = {
  data: null,
  selectedProvider: 'twitch',
  campaignFilter: 'matching',
  campaignSearch: '',
  hideClaimedDrops: localStorage.getItem('dm.hideClaimedDrops') === 'true',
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
  toggleClaimedBtn: document.getElementById('toggleClaimedBtn'),
  campaignSearchInput: document.getElementById('campaignSearchInput'),
  campaignsList: document.getElementById('campaignsList'),
  addGameForm: document.getElementById('addGameForm'),
  newGameInput: document.getElementById('newGameInput'),
  gameSearchDropdown: document.getElementById('gameSearchDropdown'),
  priorityGamesList: document.getElementById('priorityGamesList'),
  claimedCount: document.getElementById('claimedCount'),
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
  const dropsHtml = (w.drops || []).length
    ? `<div class="drop-rows">${w.drops
        .map(
          (d) => `
        <div class="drop-row">
          <div class="drop-row-head">
            <span><strong>${escapeHtml(d.name)}</strong></span>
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
        </div>`
        )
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
  const allCampaigns = provider.campaigns || [];
  const query = state.campaignSearch.trim().toLowerCase();
  const watchingCampaignId = provider.currentWatch?.campaignId || null;
  const watchingGameNorm = normalizeName(provider.currentWatch?.gameName || '');

  const filtered = allCampaigns.filter((c) => {
    if (state.campaignFilter === 'matching' && !priorityNormSet.has(normalizeName(c.gameName))) {
      return false;
    }
    if (state.hideClaimedDrops) {
      const drops = c.drops || [];
      if (c.completed || (drops.length > 0 && drops.every((d) => d.isClaimed))) {
        return false;
      }
    }
    if (query) {
      const hay = `${c.gameName} ${c.name}`.toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });

  if (els.toggleClaimedBtn) {
    els.toggleClaimedBtn.textContent = state.hideClaimedDrops ? 'Show Claimed' : 'Hide Claimed';
    els.toggleClaimedBtn.classList.toggle('active-toggle', state.hideClaimedDrops);
  }

  // Sort: 1) currently watched campaign, 2) other campaigns for the currently watched game,
  // 3) priority game list order, 4) campaigns with watch progress, 5) alphabetical.
  filtered.sort((a, b) => {
    const aWatching = a.id === watchingCampaignId ? 0 : 1;
    const bWatching = b.id === watchingCampaignId ? 0 : 1;
    if (aWatching !== bWatching) return aWatching - bWatching;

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

    const aProg = (a.drops || []).reduce((sum, d) => sum + (d.currentMinutes || 0), 0);
    const bProg = (b.drops || []).reduce((sum, d) => sum + (d.currentMinutes || 0), 0);
    if (aProg !== bProg) return bProg - aProg;

    return a.gameName.localeCompare(b.gameName) || a.name.localeCompare(b.name);
  });

  els.campaignsSubtitle.textContent = `${filtered.length} shown · ${allCampaigns.length} active campaign(s) discovered`;

  if (filtered.length === 0) {
    const hint =
      state.campaignFilter === 'matching' && allCampaigns.length > 0
        ? 'None of your priority games currently have active drops. Switch to <strong>All Live</strong> to browse active Twitch drop games.'
        : 'No matching active campaigns found.';
    els.campaignsList.innerHTML = `<div class="empty-state">${hint}</div>`;
    return;
  }

  els.campaignsList.innerHTML = filtered
    .map((c) => {
      const isWatching = c.id === watchingCampaignId;
      const inPriority = priorityNormSet.has(normalizeName(c.gameName));
      const watchingBadge = isWatching
        ? '<span class="tag tag-green">Now Watching</span>'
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

      const visibleDrops = state.hideClaimedDrops
        ? (c.drops || []).filter((d) => !d.isClaimed)
        : c.drops || [];

      const dropsSummary = visibleDrops.length
        ? `<div class="drop-rows">${visibleDrops
            .map(
              (d) => `
            <div class="drop-row">
              <div class="drop-row-head">
                <span>${escapeHtml(d.name)}</span>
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
            </div>`
            )
            .join('')}</div>`
        : '<div class="muted">Active campaign — drops progress appears once watching begins.</div>';

      return `
        <div class="campaign-item ${isWatching ? 'is-active-watch' : ''}">
          <div class="campaign-item-head">
            <div>
              <div class="campaign-game">${escapeHtml(c.gameName)}</div>
              <div class="campaign-name">${escapeHtml(c.name)}</div>
            </div>
            <div class="btn-group">
              ${watchingBadge}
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

function renderClaimedHistory() {
  const claimed = state.data.settings.claimedHistory || [];
  els.claimedCount.textContent = String(claimed.length);

  if (claimed.length === 0) {
    els.claimedList.innerHTML = '<div class="empty-state">No drops claimed yet.</div>';
    return;
  }

  els.claimedList.innerHTML = claimed
    .slice(0, 20)
    .map(
      (c) => `
      <div class="claimed-item">
        <span><strong>${escapeHtml(c.dropName)}</strong> <span class="muted">(${escapeHtml(c.gameName)})</span></span>
        <span class="muted">${escapeHtml(formatClaimedTime(c.claimedAt))}</span>
      </div>`
    )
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

  els.toggleClaimedBtn.addEventListener('click', () => {
    state.hideClaimedDrops = !state.hideClaimedDrops;
    localStorage.setItem('dm.hideClaimedDrops', String(state.hideClaimedDrops));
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

async function init() {
  bindEvents();

  const initial = await api('/api/state');
  state.data = initial;
  state.logs = Array.isArray(initial.logs) ? initial.logs : [];
  state.previewEnabled = Boolean(initial.settings?.showPreviewByDefault);
  renderAll();
  renderAllLogs();

  const es = new EventSource('/api/events');
  es.addEventListener('state', (ev) => {
    try {
      state.data = JSON.parse(ev.data);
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
}

init().catch((err) => {
  console.error('Failed to initialize PieDrops UI:', err);
});
