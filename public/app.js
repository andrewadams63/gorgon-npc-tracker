// State
let allNpcs = [];
let activeFilter = { favour: 'all', status: 'all', search: '' };
let sortBy = 'reset';
let countdownInterval = null;

// Favour ordering for sort
const FAVOUR_ORDER = ['SoulMates', 'LikeFamily', 'CloseFriends', 'Friends', 'Neutral', 'Dislike'];

// ── Fetch ─────────────────────────────────────────────────────────────────────

async function fetchNpcs() {
  try {
    const res = await fetch('/api/npcs');
    const data = await res.json();
    allNpcs = data.npcs;
    const dt = new Date(data.updatedAt);
    document.getElementById('updatedAt').textContent = dt.toLocaleTimeString();
    render();
  } catch (err) {
    document.getElementById('npcGrid').innerHTML =
      '<div class="loading">Could not connect to server. Is it running?</div>';
  }
}

// ── Filters & Sort ────────────────────────────────────────────────────────────

function filterAndSort(npcs) {
  let result = npcs.slice();

  if (activeFilter.favour !== 'all') {
    result = result.filter(n => n.favour === activeFilter.favour);
  }

  if (activeFilter.status !== 'all') {
    result = result.filter(n => {
      if (activeFilter.status === 'unlimited') return n.isUnlimited;
      if (activeFilter.status === 'active')    return !n.isUnlimited && n.timerStarted;
      if (activeFilter.status === 'ready')     return !n.isUnlimited && !n.timerStarted;
      return true;
    });
  }

  if (activeFilter.search) {
    const q = activeFilter.search.toLowerCase();
    result = result.filter(n => n.name.toLowerCase().includes(q));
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
        // Most recently visited first; null lastVisited goes to end
        if (!a.lastVisited && !b.lastVisited) return 0;
        if (!a.lastVisited) return 1;
        if (!b.lastVisited) return -1;
        return new Date(b.lastVisited) - new Date(a.lastVisited);
      default:
        return 0;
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

  let text;
  if (days > 0)      text = `${days}d ${hrs}h ${mins}m`;
  else if (hrs > 0)  text = `${hrs}h ${mins}m`;
  else               text = `${mins}m`;

  const cls = diff < 3600000 ? 'urgent' : diff < 86400000 ? 'soon' : '';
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

  // Header
  const header = document.createElement('div');
  header.className = 'card-header';
  header.innerHTML = `
    <div class="card-title-group">
      <span class="npc-name">${escHtml(npc.name)}</span>
      <span class="last-visited" title="${npc.lastVisited ? new Date(npc.lastVisited).toLocaleString() : 'Unknown'}">
        &#128336; ${timeAgo(npc.lastVisited)}
      </span>
    </div>
    <span class="favour-badge favour-${npc.favour}">${escHtml(npc.favourLabel)}</span>
  `;
  card.appendChild(header);

  // Refilled banner
  if (npc.walletRefilled) {
    const banner = document.createElement('div');
    banner.className = 'refilled-banner';
    banner.innerHTML = '&#10003; Wallet refilled since last visit — ready for a new cycle';
    card.appendChild(banner);
  }

  // Wallet section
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

  // Reset section
  const resetSec = document.createElement('div');
  resetSec.className = 'reset-section';

  let resetIcon, resetLabelText, resetValueText, resetValueCls = '';

  if (npc.isUnlimited) {
    resetIcon = '&#9432;';
    resetLabelText = 'Timer';
    resetValueText = 'No spending cap';
  } else if (npc.walletRefilled) {
    resetIcon = '&#9654;';
    resetLabelText = 'Timer';
    resetValueText = 'Not started — sell something to begin';
  } else if (!npc.timerStarted) {
    resetIcon = '&#9654;';
    resetLabelText = 'Timer';
    resetValueText = 'Not started — sell something first';
  } else {
    const cd = formatCountdown(npc.resetTimestampMs);
    resetIcon = '&#8635;';
    resetLabelText = 'Resets in';
    if (cd) {
      resetValueText = cd.text;
      resetValueCls = cd.cls;
    } else {
      resetValueText = new Date(npc.resetTimestampMs).toLocaleString();
    }
  }

  resetSec.innerHTML = `
    <span class="reset-icon">${resetIcon}</span>
    <div class="reset-info">
      <div class="reset-label">${resetLabelText}</div>
      <div class="reset-value ${resetValueCls}" data-reset-ms="${npc.resetTimestampMs || ''}">${resetValueText}</div>
    </div>
    <button class="btn-dismiss" data-npc-key="${escHtml(npc.npcKey)}" title="Remove this NPC">&#10005;</button>
  `;
  card.appendChild(resetSec);

  // Quote
  if (npc.quote) {
    const quoteEl = document.createElement('div');
    quoteEl.className = 'npc-quote';
    quoteEl.textContent = `"${npc.quote}"`;
    card.appendChild(quoteEl);
  }

  return card;
}

// ── Summary bar ───────────────────────────────────────────────────────────────

function renderSummary(visible) {
  const bar = document.getElementById('summaryBar');
  const active    = visible.filter(n => !n.isUnlimited && n.timerStarted);
  const ready     = visible.filter(n => !n.isUnlimited && !n.timerStarted && !n.walletRefilled);
  const refilled  = visible.filter(n => n.walletRefilled);
  const totalAvail = visible
    .filter(n => !n.isUnlimited)
    .reduce((s, n) => s + (n.remaining || 0), 0);

  let html = `
    <div class="summary-stat"><strong>${visible.length}</strong> NPCs shown</div>
    <div class="summary-stat"><strong>${active.length}</strong> timers running</div>
    <div class="summary-stat"><strong>${ready.length}</strong> ready to sell</div>
  `;
  if (refilled.length > 0) {
    html += `<div class="summary-stat highlight"><strong>${refilled.length}</strong> refilled &#9733;</div>`;
  }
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

// ── Live countdown ticker ─────────────────────────────────────────────────────

function startCountdownTicker() {
  if (countdownInterval) clearInterval(countdownInterval);
  countdownInterval = setInterval(() => {
    document.querySelectorAll('.reset-value[data-reset-ms]').forEach(el => {
      const ms = parseInt(el.dataset.resetMs, 10);
      if (!ms) return;
      const cd = formatCountdown(ms);
      if (cd) {
        el.textContent = cd.text;
        el.className = `reset-value ${cd.cls}`;
      }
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

// Dismiss (delete) NPC card
document.getElementById('npcGrid').addEventListener('click', async e => {
  const btn = e.target.closest('.btn-dismiss');
  if (!btn) return;
  const npcKey = btn.dataset.npcKey;
  if (!npcKey) return;
  if (!confirm(`Remove ${npcKey.replace('NPC_', '')} from tracking?`)) return;
  await fetch(`/api/npcs/${encodeURIComponent(npcKey)}`, { method: 'DELETE' });
  await fetchNpcs();
});

// ── Helpers ───────────────────────────────────────────────────────────────────

function escHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ── Init ──────────────────────────────────────────────────────────────────────

fetchNpcs();
setInterval(fetchNpcs, 60000);
