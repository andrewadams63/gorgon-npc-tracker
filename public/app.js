// State
let allNpcs = [];
let activeFilter = { favour: 'all', status: 'all', zone: 'all', item: 'all', search: '' };
let sortBy = 'reset';
let countdownInterval = null;
let activeProfile = '';

const FAVOUR_ORDER = ['SoulMates', 'LikeFamily', 'CloseFriends', 'Friends', 'Neutral', 'Dislike'];

// ── Profiles ──────────────────────────────────────────────────────────────────

async function fetchProfiles() {
  try {
    const res = await fetch('/api/profiles');
    const data = await res.json();
    const sel = document.getElementById('profileSelect');
    const current = sel.value || activeProfile;

    sel.innerHTML = '';
    for (const { profile, npcCount } of data.profiles) {
      const opt = document.createElement('option');
      opt.value = profile;
      opt.textContent = `${profile} (${npcCount})`;
      if (profile === current) opt.selected = true;
      sel.appendChild(opt);
    }

    if (!activeProfile && data.profiles.length > 0) {
      activeProfile = data.profiles[0].profile;
      sel.value = activeProfile;
    }
  } catch { /* ignore */ }
}

// ── Fetch ─────────────────────────────────────────────────────────────────────

async function fetchNpcs() {
  try {
    const res = await fetch(`/api/npcs?profile=${encodeURIComponent(activeProfile)}`);
    const data = await res.json();
    allNpcs = data.npcs;
    document.getElementById('updatedAt').textContent = new Date(data.updatedAt).toLocaleTimeString();
    buildDynamicFilters(allNpcs);
    render();
  } catch {
    document.getElementById('npcGrid').innerHTML =
      '<div class="loading">Could not connect to server. Is it running?</div>';
  }
}

// ── Dynamic filter builders ───────────────────────────────────────────────────

function buildDynamicFilters(npcs) {
  const zones = [...new Set(npcs.map(n => n.zone).filter(Boolean))].sort();
  const items = [...new Set(npcs.flatMap(n => n.buyTags || []))].sort();

  buildPillGroup('zoneFilter', 'zone', zones, activeFilter.zone);
  buildItemSelect(items, activeFilter.item);
}

function buildPillGroup(containerId, attr, values, activeValue) {
  const container = document.getElementById(containerId);
  const allPill = container.querySelector(`[data-${attr}="all"]`);
  container.innerHTML = '';
  container.appendChild(allPill);
  allPill.classList.toggle('active', activeValue === 'all');

  for (const val of values) {
    const btn = document.createElement('button');
    btn.className = 'pill' + (activeValue === val ? ' active' : '');
    btn.dataset[attr] = val;
    btn.textContent = val;
    container.appendChild(btn);
  }
}

function buildItemSelect(items, activeValue) {
  const sel = document.getElementById('itemSelect');
  const current = sel.value;
  sel.innerHTML = '<option value="all">All item types</option>';
  for (const item of items) {
    const opt = document.createElement('option');
    opt.value = item;
    opt.textContent = item;
    if (item === current) opt.selected = true;
    sel.appendChild(opt);
  }
}

// ── Filters & Sort ────────────────────────────────────────────────────────────

function filterAndSort(npcs) {
  let result = npcs.slice();

  if (activeFilter.favour !== 'all')
    result = result.filter(n => n.favour === activeFilter.favour);

  if (activeFilter.status !== 'all') {
    result = result.filter(n => {
      if (activeFilter.status === 'unlimited') return n.isUnlimited;
      if (activeFilter.status === 'active')    return !n.isUnlimited && n.timerStarted;
      if (activeFilter.status === 'ready')     return !n.isUnlimited && !n.timerStarted;
      return true;
    });
  }

  if (activeFilter.zone !== 'all')
    result = result.filter(n => n.zone === activeFilter.zone);

  if (activeFilter.item !== 'all')
    result = result.filter(n => (n.buyTags || []).includes(activeFilter.item));

  if (activeFilter.search) {
    const q = activeFilter.search.toLowerCase();
    result = result.filter(n =>
      n.name.toLowerCase().includes(q) ||
      (n.zone || '').toLowerCase().includes(q) ||
      (n.buys || '').toLowerCase().includes(q)
    );
  }

  result.sort((a, b) => {
    switch (sortBy) {
      case 'reset':
        if (a.isUnlimited && !b.isUnlimited) return 1;
        if (!a.isUnlimited && b.isUnlimited) return -1;
        if (a.timerStarted && !b.timerStarted) return -1;
        if (!a.timerStarted && b.timerStarted) return 1;
        if (a.timerStarted && b.timerStarted)
          return (a.resetTimestampMs || 0) - (b.resetTimestampMs || 0);
        return a.name.localeCompare(b.name);
      case 'remaining':
        if (a.isUnlimited) return 1;
        if (b.isUnlimited) return -1;
        return (b.remaining || 0) - (a.remaining || 0);
      case 'spent':
        return (b.spent || 0) - (a.spent || 0);
      case 'name':
        return a.name.localeCompare(b.name);
      case 'favour':
        return FAVOUR_ORDER.indexOf(a.favour) - FAVOUR_ORDER.indexOf(b.favour);
      case 'visited':
        if (!a.lastVisited && !b.lastVisited) return 0;
        if (!a.lastVisited) return 1;
        if (!b.lastVisited) return -1;
        return new Date(b.lastVisited) - new Date(a.lastVisited);
      default: return 0;
    }
  });

  return result;
}

// ── Formatting helpers ────────────────────────────────────────────────────────

function fmtGold(n) {
  if (n === null || n === undefined) return '—';
  if (n >= 1000) return (n / 1000).toFixed(n % 1000 === 0 ? 0 : 1) + 'k';
  return n.toLocaleString();
}

function getStatus(npc) {
  if (npc.isUnlimited) return 'unlimited';
  if (npc.walletRefilled) return 'refilled';
  if (npc.percentRemaining === null) return 'grey';
  if (npc.percentRemaining > 50) return 'green';
  if (npc.percentRemaining > 20) return 'yellow';
  return 'red';
}

function formatCountdown(resetMs) {
  if (!resetMs) return null;
  const diff = resetMs - Date.now();
  if (diff <= 0) return { text: 'Reset now!', cls: 'urgent' };
  const totalSec = Math.floor(diff / 1000);
  const days = Math.floor(totalSec / 86400);
  const hrs  = Math.floor((totalSec % 86400) / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const text = days > 0 ? `${days}d ${hrs}h ${mins}m` : hrs > 0 ? `${hrs}h ${mins}m` : `${mins}m`;
  const cls  = diff < 3600000 ? 'urgent' : diff < 86400000 ? 'soon' : '';
  return { text, cls };
}

function timeAgo(isoString) {
  if (!isoString) return 'Unknown';
  const diff = Date.now() - new Date(isoString).getTime();
  const mins = Math.floor(diff / 60000);
  const hrs  = Math.floor(diff / 3600000);
  const days = Math.floor(diff / 86400000);
  if (mins < 1)   return 'Just now';
  if (mins < 60)  return `${mins}m ago`;
  if (hrs < 24)   return `${hrs}h ago`;
  if (days === 1) return 'Yesterday';
  return `${days}d ago`;
}

// ── Card builder ──────────────────────────────────────────────────────────────

function buildCard(npc) {
  const status = getStatus(npc);
  const card = document.createElement('div');
  card.className = `npc-card status-${status}`;
  card.dataset.npcKey = npc.npcKey;

  // ── Header: name + zone + last visited + favour badge ──
  const zoneHtml = npc.zone
    ? `<span class="npc-zone">&#128205; ${escHtml(npc.zone)}</span>`
    : '';
  const wikiHtml = npc.wikiUrl
    ? `<a class="wiki-link" href="${escHtml(npc.wikiUrl)}" target="_blank" rel="noreferrer" title="Open wiki">wiki &#8599;</a>`
    : '';

  card.innerHTML = `
    <div class="card-header">
      <div class="card-title-group">
        <div class="npc-name-row">
          <span class="npc-name">${escHtml(npc.name)}</span>
          ${wikiHtml}
        </div>
        <div class="npc-meta">
          ${zoneHtml}
          <span class="last-visited" title="${npc.lastVisited ? new Date(npc.lastVisited).toLocaleString() : 'Unknown'}">&#128336; ${timeAgo(npc.lastVisited)}</span>
        </div>
      </div>
      <span class="favour-badge favour-${npc.favour}">${escHtml(npc.favourLabel)}</span>
    </div>
  `;

  // ── Refilled banner ──
  if (npc.walletRefilled) {
    const banner = document.createElement('div');
    banner.className = 'refilled-banner';
    banner.innerHTML = '&#10003; Wallet refilled since last visit — ready for a new cycle';
    card.appendChild(banner);
  }

  // ── Wallet ──
  const wallet = document.createElement('div');
  wallet.className = 'wallet-section';
  if (npc.isUnlimited) {
    wallet.innerHTML = `<span class="unlimited-label">&#8734; Unlimited purchases</span>`;
  } else {
    const pct = Math.max(0, Math.min(100, npc.percentRemaining || 0));
    const fillClass = status === 'refilled' ? 'fill-green' : `fill-${status === 'unlimited' ? 'accent' : status}`;
    wallet.innerHTML = `
      <div class="wallet-labels">
        <span class="wallet-remaining">${fmtGold(npc.remaining)} gold</span>
        <span class="wallet-cap">of ${fmtGold(npc.cap)} cap</span>
      </div>
      <div class="progress-bar-track">
        <div class="progress-bar-fill ${fillClass}" style="width:${pct.toFixed(1)}%"></div>
      </div>
      <div class="wallet-spent">${fmtGold(npc.spent)} spent this cycle</div>
    `;
  }
  card.appendChild(wallet);

  // ── Buy tags (always visible — primary info) ──
  if (npc.buyTags?.length) {
    const buysRow = document.createElement('div');
    buysRow.className = 'wiki-section buys-section';
    const tagsHtml = npc.buyTags.map(t => `<span class="buy-tag">${escHtml(t)}</span>`).join('');
    buysRow.innerHTML = `<div class="wiki-row"><span class="wiki-label">Buys</span><div class="tag-list">${tagsHtml}</div></div>`;
    card.appendChild(buysRow);
  }

  // ── Secondary info: loves + notes (collapsed, expand on click) ──
  const hasSecondary = npc.loves || npc.notes;
  if (hasSecondary) {
    const toggle = document.createElement('button');
    toggle.className = 'detail-toggle';
    toggle.innerHTML = 'Favour info <span class="toggle-arrow">&#9660;</span>';
    toggle.setAttribute('aria-expanded', 'false');
    card.appendChild(toggle);

    const detail = document.createElement('div');
    detail.className = 'detail-panel';

    if (npc.loves) {
      detail.innerHTML += `<div class="wiki-row"><span class="wiki-label">Loves</span><span class="wiki-value loves">${escHtml(npc.loves)}</span></div>`;
    }
    if (npc.notes) {
      detail.innerHTML += `<div class="wiki-note">&#9432; ${escHtml(npc.notes)}</div>`;
    }

    card.appendChild(detail);

    toggle.addEventListener('click', () => {
      const open = toggle.getAttribute('aria-expanded') === 'true';
      toggle.setAttribute('aria-expanded', String(!open));
      toggle.querySelector('.toggle-arrow').innerHTML = open ? '&#9660;' : '&#9650;';
      detail.classList.toggle('open', !open);
    });
  }

  // ── Reset row ──
  const resetSec = document.createElement('div');
  resetSec.className = 'reset-section';

  let resetIcon, resetLabel, resetValue, resetCls = '';
  if (npc.isUnlimited) {
    resetIcon = '&#9432;'; resetLabel = 'Timer'; resetValue = 'No spending cap';
  } else if (npc.walletRefilled || !npc.timerStarted) {
    resetIcon = '&#9654;'; resetLabel = 'Timer'; resetValue = 'Not started — sell something first';
  } else {
    const cd = formatCountdown(npc.resetTimestampMs);
    resetIcon = '&#8635;'; resetLabel = 'Resets in';
    resetValue = cd ? cd.text : new Date(npc.resetTimestampMs).toLocaleString();
    resetCls = cd?.cls || '';
  }

  resetSec.innerHTML = `
    <span class="reset-icon">${resetIcon}</span>
    <div class="reset-info">
      <div class="reset-label">${resetLabel}</div>
      <div class="reset-value ${resetCls}" data-reset-ms="${npc.resetTimestampMs || ''}">${resetValue}</div>
    </div>
    <button class="btn-dismiss" data-npc-key="${escHtml(npc.npcKey)}" title="Remove from tracking">&#10005;</button>
  `;
  card.appendChild(resetSec);

  return card;
}

// ── Summary bar ───────────────────────────────────────────────────────────────

function renderSummary(visible) {
  const bar = document.getElementById('summaryBar');
  const active   = visible.filter(n => !n.isUnlimited && n.timerStarted);
  const ready    = visible.filter(n => !n.isUnlimited && !n.timerStarted && !n.walletRefilled);
  const refilled = visible.filter(n => n.walletRefilled);
  const totalAvail = visible.filter(n => !n.isUnlimited).reduce((s, n) => s + (n.remaining || 0), 0);

  let html = `
    <div class="summary-stat"><strong>${visible.length}</strong> NPCs shown</div>
    <div class="summary-stat"><strong>${active.length}</strong> timers running</div>
    <div class="summary-stat"><strong>${ready.length}</strong> ready to sell</div>
  `;
  if (refilled.length)
    html += `<div class="summary-stat highlight"><strong>${refilled.length}</strong> refilled &#9733;</div>`;
  html += `<div class="summary-stat"><strong>${fmtGold(totalAvail)}</strong> gold available</div>`;
  bar.innerHTML = html;
}

// ── Render ────────────────────────────────────────────────────────────────────

function render() {
  const grid = document.getElementById('npcGrid');
  const visible = filterAndSort(allNpcs);
  renderSummary(visible);

  if (visible.length === 0) {
    grid.innerHTML = `
      <div class="empty-state">
        <strong>No NPCs match your filters</strong>
        <p>Try adjusting the filters above, or visit some vendors in-game and reload.</p>
      </div>`;
    return;
  }

  grid.innerHTML = '';
  const frag = document.createDocumentFragment();
  visible.forEach(npc => frag.appendChild(buildCard(npc)));
  grid.appendChild(frag);

  startCountdownTicker();
}

// ── Countdown ticker ──────────────────────────────────────────────────────────

function startCountdownTicker() {
  if (countdownInterval) clearInterval(countdownInterval);
  countdownInterval = setInterval(() => {
    document.querySelectorAll('.reset-value[data-reset-ms]').forEach(el => {
      const ms = parseInt(el.dataset.resetMs, 10);
      if (!ms) return;
      const cd = formatCountdown(ms);
      if (cd) { el.textContent = cd.text; el.className = `reset-value ${cd.cls}`; }
    });
  }, 30000);
}

// ── Controls ──────────────────────────────────────────────────────────────────

document.getElementById('favourFilter').addEventListener('click', e => {
  const pill = e.target.closest('.pill');
  if (!pill) return;
  document.querySelectorAll('#favourFilter .pill').forEach(p => p.classList.remove('active'));
  pill.classList.add('active');
  activeFilter.favour = pill.dataset.favour;
  render();
});

document.getElementById('statusFilter').addEventListener('click', e => {
  const pill = e.target.closest('.pill');
  if (!pill) return;
  document.querySelectorAll('#statusFilter .pill').forEach(p => p.classList.remove('active'));
  pill.classList.add('active');
  activeFilter.status = pill.dataset.status;
  render();
});

document.getElementById('zoneFilter').addEventListener('click', e => {
  const pill = e.target.closest('.pill');
  if (!pill) return;
  document.querySelectorAll('#zoneFilter .pill').forEach(p => p.classList.remove('active'));
  pill.classList.add('active');
  activeFilter.zone = pill.dataset.zone;
  render();
});

document.getElementById('itemSelect').addEventListener('change', e => {
  activeFilter.item = e.target.value;
  render();
});

document.getElementById('sortSelect').addEventListener('change', e => {
  sortBy = e.target.value;
  render();
});

document.getElementById('searchInput').addEventListener('input', e => {
  activeFilter.search = e.target.value.trim();
  render();
});

document.getElementById('reloadBtn').addEventListener('click', async () => {
  const btn = document.getElementById('reloadBtn');
  btn.classList.add('spinning');
  btn.textContent = '↻ Reloading…';
  try {
    await fetch('/api/reload', { method: 'POST' });
    await fetchNpcs();
  } finally {
    btn.classList.remove('spinning');
    btn.textContent = '↻ Reload';
  }
});

document.getElementById('profileSelect').addEventListener('change', e => {
  activeProfile = e.target.value;
  activeFilter = { favour: 'all', status: 'all', zone: 'all', item: 'all', search: '' };
  document.querySelectorAll('#favourFilter .pill').forEach((p, i) => p.classList.toggle('active', i === 0));
  document.querySelectorAll('#statusFilter .pill').forEach((p, i) => p.classList.toggle('active', i === 0));
  document.getElementById('searchInput').value = '';
  fetchNpcs();
});

document.getElementById('npcGrid').addEventListener('click', async e => {
  const btn = e.target.closest('.btn-dismiss');
  if (!btn) return;
  const npcKey = btn.dataset.npcKey;
  if (!confirm(`Remove ${npcKey.replace('NPC_', '')} from tracking?`)) return;
  await fetch(`/api/npcs/${encodeURIComponent(npcKey)}?profile=${encodeURIComponent(activeProfile)}`, { method: 'DELETE' });
  await fetchNpcs();
});

// ── Helpers ───────────────────────────────────────────────────────────────────

function escHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// ── Init ──────────────────────────────────────────────────────────────────────

(async () => {
  await fetchProfiles();
  await fetchNpcs();
})();
setInterval(async () => { await fetchProfiles(); await fetchNpcs(); }, 60000);
