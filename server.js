const express = require('express');
const fs = require('fs');
const path = require('path');
const chokidar = require('chokidar');
const XLSX = require('xlsx');

const config = JSON.parse(fs.readFileSync('./config.json', 'utf8'));
const PORT = config.port || 3000;
const DATA_FILE = path.join(__dirname, 'data.json');
const XLSX_FILE = path.join(__dirname, 'Gorgon_NPC_Merchant_Data.xlsx');

const app = express();
app.use(express.static('public'));
app.use(express.json());

// In-memory NPC store: { "CharName@ServerName": { npcKey: record } }
let npcStore = {};

// Wiki enrichment map: normalized name -> enrichment data
let wikiData = {};

const FAVOUR_LABELS = {
  Neutral: 'Neutral',
  Dislike: 'Dislike',
  Friends: 'Friends',
  CloseFriends: 'Close Friends',
  LikeFamily: 'Like Family',
  SoulMates: 'Soul Mates',
};

const UNLIMITED = 2147483647;

const SERVER_NAMES = {
  s0: 'Arisetsu',
  s1: 'Dreva',
  s2: 'Strekios',
  s3: 'Miraverre',
  s4: 'Laeth',
};

// ── Wiki data loader ──────────────────────────────────────────────────────────

function normalize(name) {
  return name.toLowerCase().replace(/[^a-z]/g, '');
}

function loadWikiData() {
  try {
    const wb = XLSX.readFile(XLSX_FILE);
    const ws = wb.Sheets['NPC_Master'];
    const rows = XLSX.utils.sheet_to_json(ws, { defval: '' });

    wikiData = {};
    for (const row of rows) {
      const fullName = String(row['NPC Name'] || '').trim();
      if (!fullName) continue;

      const entry = {
        fullName,
        zone: String(row['Zone'] || '').trim(),
        buys: String(row['Items Purchased (Summary)'] || '').trim(),
        buyTags: String(row['Item Categories (Tags)'] || '')
          .split(',').map(t => t.trim()).filter(Boolean),
        loves: String(row['Favor Gifts – Loves'] || '').trim(),
        // hates/dislikes intentionally omitted — not shown in UI
        notes: String(row['Notes / Special Rules'] || '').trim(),
        wikiUrl: String(row['Wiki URL'] || '').trim(),
      };

      // Index by the full name and by just the first word, to help fuzzy matching
      wikiData[normalize(fullName)] = entry;
      const firstWord = normalize(fullName.split(' ')[0]);
      if (!wikiData[firstWord]) wikiData[firstWord] = entry;
    }

    console.log(`Loaded wiki data for ${rows.length} NPCs from xlsx`);
  } catch (err) {
    console.warn('Could not load xlsx wiki data:', err.message);
    wikiData = {};
  }
}

function findWikiEntry(displayName) {
  const key = normalize(displayName);
  if (wikiData[key]) return wikiData[key];

  // Try matching against each wiki entry: does the wiki full name start with our name,
  // or does our name start with the wiki name?
  for (const [wKey, entry] of Object.entries(wikiData)) {
    const wFull = normalize(entry.fullName);
    if (wFull.startsWith(key) || key.startsWith(wFull)) return entry;
  }

  return null;
}

// ── Persistence ───────────────────────────────────────────────────────────────

function loadPersistedData() {
  try {
    const raw = fs.readFileSync(DATA_FILE, 'utf8');
    const parsed = JSON.parse(raw);

    // Migration: detect old flat format where top-level values are NPC records
    const firstVal = Object.values(parsed)[0];
    if (firstVal && firstVal.npcKey) {
      npcStore = { 'Unknown@Unknown': parsed };
      console.log(`Migrated ${Object.keys(parsed).length} NPCs from old format to Unknown@Unknown profile`);
      saveData();
    } else {
      npcStore = parsed;
      const total = Object.values(npcStore).reduce((s, p) => s + Object.keys(p).length, 0);
      console.log(`Loaded ${Object.keys(npcStore).length} profiles, ${total} NPCs from data.json`);
    }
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

function buildRecord(npcKey, entityId, favour, remaining, resetTs, cap, visitedAt) {
  const rawName = npcKey.replace(/^NPC_/, '');
  const displayName = rawName
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2');

  const isUnlimited = cap >= UNLIMITED;
  const spent = isUnlimited ? 0 : cap - remaining;
  const wiki = findWikiEntry(displayName);

  return {
    npcKey,
    entityId,
    name: displayName,  // log is authoritative — wiki name used only for supplementary fields
    favour,
    favourLabel: FAVOUR_LABELS[favour] || favour,
    remaining: isUnlimited ? null : remaining,
    cap: isUnlimited ? null : cap,
    spent: isUnlimited ? null : spent,
    percentRemaining: isUnlimited ? null : (remaining / cap) * 100,
    resetTimestampMs: resetTs > 0 ? resetTs : null,
    isUnlimited,
    timerStarted: resetTs > 0,
    lastVisited: visitedAt,
    // Wiki enrichment
    zone: wiki?.zone || '',
    buys: wiki?.buys || '',
    buyTags: wiki?.buyTags || [],
    loves: wiki?.loves || '',
    notes: wiki?.notes || '',
    wikiUrl: wiki?.wikiUrl || '',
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
  let entityNames = {};

  let logDateBase;
  try {
    const stat = fs.statSync(logPath);
    logDateBase = new Date(stat.mtime);
    logDateBase.setHours(0, 0, 0, 0);
  } catch {
    logDateBase = new Date();
    logDateBase.setHours(0, 0, 0, 0);
  }

  const serverRe  = /Connecting to (s\d+)\.projectgorgon\.com/;
  const charRe    = /Logged in as character (\S+)\./;
  const startRe   = /\[(\d{2}:\d{2}:\d{2})\].*ProcessStartInteraction\((\d+),\s*\d+,\s*[\d.]+,\s*(?:True|False),\s*"([^"]+)"\)/;
  const vendorRe  = /\[(\d{2}:\d{2}:\d{2})\].*ProcessVendorScreen\((\d+),\s*(\w+),\s*(\d+),\s*(\d+),\s*(\d+),\s*"([^"]*)"/;
  const goldRe    = /\[(\d{2}:\d{2}:\d{2})\].*ProcessVendorUpdateAvailableGold\((\d+),\s*(\d+),\s*(\d+)\)/;

  // seenThisSession: { profile: { npcKey: record } }
  const seenThisSession = {};
  let lastHour = -1;
  let dayOffset = 0;
  let currentServer = null;
  let currentChar = null;
  let currentProfile = null;
  let currentVendorNpcKey = null;
  let lastIdentifiedProfile = null;

  function parseLogTime(timeStr) {
    const [h, m, s] = timeStr.split(':').map(Number);
    if (h < lastHour) dayOffset++;
    lastHour = h;
    const d = new Date(logDateBase);
    d.setDate(d.getDate() - dayOffset + (dayOffset > 0 ? dayOffset : 0));
    d.setHours(h, m, s, 0);
    if (d.getTime() > Date.now() + 60000) d.setDate(d.getDate() - 1);
    return d.toISOString();
  }

  for (const line of lines) {
    // Detect server connection — reset entity map for new session
    const serverMatch = line.match(serverRe);
    if (serverMatch) {
      currentServer = SERVER_NAMES[serverMatch[1]] || serverMatch[1];
      currentChar = null;
      currentProfile = null;
      currentVendorNpcKey = null;
      entityNames = {};
      continue;
    }

    // Detect character login
    const charMatch = line.match(charRe);
    if (charMatch) {
      currentChar = charMatch[1];
      currentProfile = `${currentChar}@${currentServer || 'Unknown'}`;
      currentVendorNpcKey = null;
      lastIdentifiedProfile = currentProfile;
      if (!seenThisSession[currentProfile]) seenThisSession[currentProfile] = {};
      continue;
    }

    // Skip NPC events until we know who is logged in
    if (!currentProfile) continue;

    const startMatch = line.match(startRe);
    if (startMatch) {
      entityNames[startMatch[2]] = startMatch[3];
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

      const npcKey    = entityNames[entityId] || `Unknown_${entityId}`;
      const visitedAt = parseLogTime(timeStr);

      seenThisSession[currentProfile][npcKey] = buildRecord(npcKey, entityId, favour, remaining, resetTs, cap, visitedAt);
      currentVendorNpcKey = npcKey;
      continue;
    }

    const goldMatch = line.match(goldRe);
    if (goldMatch && currentVendorNpcKey) {
      const remaining = parseInt(goldMatch[2], 10);
      const resetTs   = parseInt(goldMatch[3], 10);
      const cap       = parseInt(goldMatch[4], 10);

      const existing = seenThisSession[currentProfile][currentVendorNpcKey];
      if (existing && !existing.isUnlimited) {
        const isUnlimited = cap >= UNLIMITED;
        const spent = isUnlimited ? 0 : cap - remaining;
        seenThisSession[currentProfile][currentVendorNpcKey] = {
          ...existing,
          remaining: isUnlimited ? null : remaining,
          spent: isUnlimited ? null : spent,
          percentRemaining: isUnlimited ? null : (remaining / cap) * 100,
          resetTimestampMs: resetTs > 0 ? resetTs : existing.resetTimestampMs,
          timerStarted: resetTs > 0 ? true : existing.timerStarted,
        };
      }
    }
  }

  // ── Migrate Unknown@Unknown into the most recently identified profile ──────
  if (npcStore['Unknown@Unknown'] && lastIdentifiedProfile && lastIdentifiedProfile !== 'Unknown@Unknown') {
    if (!npcStore[lastIdentifiedProfile]) npcStore[lastIdentifiedProfile] = {};
    for (const [npcKey, record] of Object.entries(npcStore['Unknown@Unknown'])) {
      if (!seenThisSession[lastIdentifiedProfile]?.[npcKey]) {
        npcStore[lastIdentifiedProfile][npcKey] = record;
      }
    }
    console.log(`Migrated Unknown@Unknown into ${lastIdentifiedProfile}`);
    delete npcStore['Unknown@Unknown'];
  }

  // ── Merge ─────────────────────────────────────────────────────────────────
  reconcileExpiredTimers();

  for (const [profile, seen] of Object.entries(seenThisSession)) {
    if (!npcStore[profile]) npcStore[profile] = {};
    for (const [npcKey, record] of Object.entries(seen)) {
      npcStore[profile][npcKey] = { ...record, walletRefilled: false };
    }
  }

  const profilesSeen = Object.keys(seenThisSession);
  const totalSeen = profilesSeen.reduce((s, p) => s + Object.keys(seenThisSession[p]).length, 0);
  console.log(`Parsed log: ${totalSeen} NPCs across profiles [${profilesSeen.join(', ')}]`);

  saveData();
}

// ── Resolve log path with fallback ───────────────────────────────────────────

function resolveLogPath() {
  if (fs.existsSync(config.logPath)) return config.logPath;

  // Scan project directory for any Player*.log file, pick the most recently modified
  try {
    const files = fs.readdirSync(__dirname)
      .filter(f => /^player.*\.log$/i.test(f))
      .map(f => ({ f, mtime: fs.statSync(path.join(__dirname, f)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime);

    if (files.length > 0) {
      const chosen = path.join(__dirname, files[0].f);
      console.warn(`Windows log not found — falling back to local ${files[0].f}`);
      return chosen;
    }
  } catch { /* ignore */ }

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

// ── Expire stale reset timers ─────────────────────────────────────────────────

function reconcileExpiredTimers() {
  const now = Date.now();
  let count = 0;
  for (const profileStore of Object.values(npcStore)) {
    for (const [npcKey, saved] of Object.entries(profileStore)) {
      if (saved.isUnlimited) continue;
      if (saved.timerStarted && saved.resetTimestampMs && saved.resetTimestampMs <= now) {
        profileStore[npcKey] = {
          ...saved,
          remaining: saved.cap,
          spent: 0,
          percentRemaining: 100,
          timerStarted: false,
          resetTimestampMs: null,
          walletRefilled: true,
        };
        count++;
      }
    }
  }
  if (count > 0) {
    console.log(`Reconciled ${count} expired reset timers`);
    saveData();
  }
}

// ── Enrich all persisted records with latest wiki data ────────────────────────

function enrichAll() {
  for (const profileStore of Object.values(npcStore)) {
    for (const [npcKey, record] of Object.entries(profileStore)) {
      // Always re-derive display name from npcKey (the log is authoritative)
      const rawName = (record.npcKey || npcKey).replace(/^NPC_/, '');
      const logName = rawName
        .replace(/([a-z])([A-Z])/g, '$1 $2')
        .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2');

      // Use logName for wiki lookup, not record.name (which may have been wiki-contaminated)
      const wiki = findWikiEntry(logName);

      profileStore[npcKey] = {
        ...record,
        name: logName,  // restore authoritative name from npcKey
        zone: wiki?.zone || record.zone || '',
        buys: wiki?.buys || record.buys || '',
        buyTags: wiki?.buyTags || record.buyTags || [],
        loves: wiki?.loves || record.loves || '',
        notes: wiki?.notes || record.notes || '',
        wikiUrl: wiki?.wikiUrl || record.wikiUrl || '',
      };
    }
  }
}

// ── Boot ──────────────────────────────────────────────────────────────────────

loadWikiData();
loadPersistedData();
enrichAll();
reconcileExpiredTimers();

const activeLogPath = resolveLogPath();
if (activeLogPath) {
  parseLog(activeLogPath);
  startWatcher(activeLogPath);
} else {
  console.warn('No log file found. Edit config.json to set the correct path.');
  const total = Object.values(npcStore).reduce((s, p) => s + Object.keys(p).length, 0);
  console.warn(`Serving only previously persisted data (${total} NPCs).`);
  saveData();
}

// ── API ───────────────────────────────────────────────────────────────────────

app.get('/api/profiles', (req, res) => {
  const profiles = Object.entries(npcStore).map(([profile, store]) => {
    const npcs = Object.values(store);
    const lastActive = npcs
      .map(n => n.lastVisited).filter(Boolean)
      .sort().pop() || null;
    return { profile, npcCount: npcs.length, lastActive };
  }).sort((a, b) => {
    if (!a.lastActive && !b.lastActive) return 0;
    if (!a.lastActive) return 1;
    if (!b.lastActive) return -1;
    return new Date(b.lastActive) - new Date(a.lastActive);
  });
  res.json({ profiles });
});

app.get('/api/npcs', (req, res) => {
  const profile = req.query.profile;
  const store = (profile && npcStore[profile]) ? npcStore[profile] : {};
  const npcs = Object.values(store).sort((a, b) => {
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
    const total = Object.values(npcStore).reduce((s, p) => s + Object.keys(p).length, 0);
    res.json({ ok: true, count: total });
  } else {
    res.status(404).json({ ok: false, error: 'Log file not found' });
  }
});

app.delete('/api/npcs/:npcKey', (req, res) => {
  const profile = req.query.profile;
  const key = decodeURIComponent(req.params.npcKey);
  const store = profile ? npcStore[profile] : null;
  if (store && store[key]) {
    delete store[key];
    saveData();
    res.json({ ok: true });
  } else {
    res.status(404).json({ ok: false, error: 'NPC not found' });
  }
});

app.listen(PORT, () => {
  console.log(`Gorgon NPC Tracker running at http://localhost:${PORT}`);
});
