const express = require('express');
const fs = require('fs');
const path = require('path');
const chokidar = require('chokidar');

const config = JSON.parse(fs.readFileSync('./config.json', 'utf8'));
const PORT = config.port || 3000;
const DATA_FILE = path.join(__dirname, 'data.json');

const app = express();
app.use(express.static('public'));
app.use(express.json());

// In-memory NPC store: npcKey -> npc data (keyed by NPC identity, not entity ID)
let npcStore = {};

const FAVOUR_LABELS = {
  Neutral: 'Neutral',
  Dislike: 'Dislike',
  Friends: 'Friends',
  CloseFriends: 'Close Friends',
  LikeFamily: 'Like Family',
  SoulMates: 'Soul Mates',
};

// Unlimited cap sentinel (INT_MAX from the game)
const UNLIMITED = 2147483647;

// ── Persistence ───────────────────────────────────────────────────────────────

function loadPersistedData() {
  try {
    const raw = fs.readFileSync(DATA_FILE, 'utf8');
    const saved = JSON.parse(raw);
    npcStore = saved;
    console.log(`Loaded ${Object.keys(npcStore).length} NPCs from data.json`);
  } catch {
    npcStore = {};
    console.log('No existing data.json — starting fresh');
  }
}

function saveData() {
  try {
    fs.writeFileSync(DATA_FILE, JSON.stringify(npcStore, null, 2), 'utf8');
  } catch (err) {
    console.error('Could not save data.json:', err.message);
  }
}

// ── NPC record builder ────────────────────────────────────────────────────────

function buildRecord(npcKey, entityId, favour, remaining, resetTs, cap, quote, visitedAt) {
  const rawName = npcKey.replace(/^NPC_/, '');
  const displayName = rawName
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2');

  const isUnlimited = cap >= UNLIMITED;
  const spent = isUnlimited ? 0 : cap - remaining;

  return {
    npcKey,
    entityId,
    name: displayName,
    favour,
    favourLabel: FAVOUR_LABELS[favour] || favour,
    remaining: isUnlimited ? null : remaining,
    cap: isUnlimited ? null : cap,
    spent: isUnlimited ? null : spent,
    percentRemaining: isUnlimited ? null : (remaining / cap) * 100,
    resetTimestampMs: resetTs > 0 ? resetTs : null,
    isUnlimited,
    timerStarted: resetTs > 0,
    quote,
    lastVisited: visitedAt,
  };
}

// ── Log parser ────────────────────────────────────────────────────────────────

function parseLog(logPath) {
  let content;
  try {
    content = fs.readFileSync(logPath, 'utf8');
  } catch (err) {
    console.error(`Could not read log file at: ${logPath}`);
    console.error(err.message);
    return;
  }

  const lines = content.split('\n');

  // Map entityId -> npcKey for this session
  const entityNames = {};

  // Track the wall-clock time of each relevant log line so we can record lastVisited accurately.
  // The log has [HH:MM:SS] but no date — we anchor to the log file's mtime for the date.
  let logDateBase;
  try {
    const stat = fs.statSync(logPath);
    logDateBase = new Date(stat.mtime);
    // Strip to just the date portion (midnight UTC of that day)
    logDateBase.setHours(0, 0, 0, 0);
  } catch {
    logDateBase = new Date();
    logDateBase.setHours(0, 0, 0, 0);
  }

  // Regex for ProcessStartInteraction
  const startRe = /\[(\d{2}:\d{2}:\d{2})\].*ProcessStartInteraction\((\d+),\s*\d+,\s*[\d.]+,\s*(?:True|False),\s*"([^"]+)"\)/;

  // Regex for ProcessVendorScreen
  const vendorRe = /\[(\d{2}:\d{2}:\d{2})\].*ProcessVendorScreen\((\d+),\s*(\w+),\s*(\d+),\s*(\d+),\s*(\d+),\s*"([^"]*)"/;

  // NPCs seen in this log parse (by npcKey)
  const seenThisSession = {};

  // Track whether we've crossed midnight (time goes backwards)
  let lastHour = -1;
  let dayOffset = 0;

  function parseLogTime(timeStr) {
    const [h, m, s] = timeStr.split(':').map(Number);
    if (h < lastHour) dayOffset++;  // midnight crossed
    lastHour = h;
    const d = new Date(logDateBase);
    d.setDate(d.getDate() - dayOffset + (dayOffset > 0 ? dayOffset : 0));
    d.setHours(h, m, s, 0);
    // If the result is in the future (e.g. mtime is end-of-day), shift back a day
    if (d.getTime() > Date.now() + 60000) d.setDate(d.getDate() - 1);
    return d.toISOString();
  }

  for (const line of lines) {
    const startMatch = line.match(startRe);
    if (startMatch) {
      const entityId = startMatch[2];
      const npcKey = startMatch[3];
      entityNames[entityId] = npcKey;
      continue;
    }

    const vendorMatch = line.match(vendorRe);
    if (vendorMatch) {
      const timeStr   = vendorMatch[1];
      const entityId  = vendorMatch[2];
      const favour    = vendorMatch[3];
      const remaining = parseInt(vendorMatch[4], 10);
      const resetTs   = parseInt(vendorMatch[5], 10);
      const cap       = parseInt(vendorMatch[6], 10);
      const quote     = vendorMatch[7];

      const npcKey = entityNames[entityId] || `Unknown_${entityId}`;
      const visitedAt = parseLogTime(timeStr);

      const record = buildRecord(npcKey, entityId, favour, remaining, resetTs, cap, quote, visitedAt);
      seenThisSession[npcKey] = record;
    }
  }

  // ── Merge with persisted store ───────────────────────────────────────────────
  // 1. For every NPC seen this session: always overwrite with fresh data
  // 2. For NPCs only in the saved store: keep them, but reconcile reset state
  const now = Date.now();

  for (const [npcKey, saved] of Object.entries(npcStore)) {
    if (seenThisSession[npcKey]) continue; // fresh data takes priority, skip

    if (saved.isUnlimited) {
      // Unlimited NPCs never change — keep as-is
      continue;
    }

    if (saved.timerStarted && saved.resetTimestampMs && saved.resetTimestampMs <= now) {
      // Reset has already fired since we last visited — wallet is full again,
      // timer is no longer running (next cycle starts when you sell something)
      npcStore[npcKey] = {
        ...saved,
        remaining: saved.cap,
        spent: 0,
        percentRemaining: 100,
        timerStarted: false,
        resetTimestampMs: null,
        walletRefilled: true,  // flag so UI can show "refilled since last visit"
      };
    }
    // Otherwise keep saved record unchanged
  }

  // Apply this session's fresh data on top
  for (const [npcKey, record] of Object.entries(seenThisSession)) {
    npcStore[npcKey] = { ...record, walletRefilled: false };
  }

  const total = Object.keys(npcStore).length;
  const fromSession = Object.keys(seenThisSession).length;
  console.log(`Parsed log: ${fromSession} NPCs this session, ${total} total tracked`);

  saveData();
}

// ── Resolve log path with fallback ───────────────────────────────────────────

function resolveLogPath() {
  if (fs.existsSync(config.logPath)) return config.logPath;
  const local = path.join(__dirname, 'Player.log');
  if (fs.existsSync(local)) {
    console.warn(`Windows log not found — falling back to local Player.log`);
    return local;
  }
  return null;
}

function startWatcher(logPath) {
  const watcher = chokidar.watch(logPath, { persistent: true, usePolling: true, interval: 5000 });
  watcher.on('change', () => {
    console.log('Log changed, re-parsing...');
    parseLog(logPath);
  });
  console.log(`Watching: ${logPath}`);
}

// ── Boot ──────────────────────────────────────────────────────────────────────

loadPersistedData();

const activeLogPath = resolveLogPath();
if (activeLogPath) {
  parseLog(activeLogPath);
  startWatcher(activeLogPath);
} else {
  console.warn(`No log file found. Edit config.json to set the correct path.`);
  console.warn(`Serving only previously persisted data (${Object.keys(npcStore).length} NPCs).`);
}

// ── API ───────────────────────────────────────────────────────────────────────

app.get('/api/npcs', (req, res) => {
  const npcs = Object.values(npcStore).sort((a, b) => {
    if (a.isUnlimited && !b.isUnlimited) return 1;
    if (!a.isUnlimited && b.isUnlimited) return -1;
    if (a.timerStarted && !b.timerStarted) return -1;
    if (!a.timerStarted && b.timerStarted) return 1;
    if (a.timerStarted && b.timerStarted) return (a.resetTimestampMs || 0) - (b.resetTimestampMs || 0);
    return a.name.localeCompare(b.name);
  });
  res.json({ npcs, updatedAt: new Date().toISOString() });
});

app.post('/api/reload', (req, res) => {
  const logPath = resolveLogPath();
  if (logPath) {
    parseLog(logPath);
    res.json({ ok: true, count: Object.keys(npcStore).length });
  } else {
    res.status(404).json({ ok: false, error: 'Log file not found' });
  }
});

// Delete a single NPC from the store (manual cleanup)
app.delete('/api/npcs/:npcKey', (req, res) => {
  const key = decodeURIComponent(req.params.npcKey);
  if (npcStore[key]) {
    delete npcStore[key];
    saveData();
    res.json({ ok: true });
  } else {
    res.status(404).json({ ok: false, error: 'NPC not found' });
  }
});

app.listen(PORT, () => {
  console.log(`Gorgon NPC Tracker running at http://localhost:${PORT}`);
});
