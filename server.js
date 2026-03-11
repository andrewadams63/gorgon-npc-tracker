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

// In-memory NPC store: npcKey -> npc data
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
        hates: String(row['Favor Gifts – Hates / Dislikes'] || '').trim(),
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
    npcStore = JSON.parse(raw);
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
    hates: wiki?.hates || '',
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
  const entityNames = {};

  let logDateBase;
  try {
    const stat = fs.statSync(logPath);
    logDateBase = new Date(stat.mtime);
    logDateBase.setHours(0, 0, 0, 0);
  } catch {
    logDateBase = new Date();
    logDateBase.setHours(0, 0, 0, 0);
  }

  const startRe = /\[(\d{2}:\d{2}:\d{2})\].*ProcessStartInteraction\((\d+),\s*\d+,\s*[\d.]+,\s*(?:True|False),\s*"([^"]+)"\)/;
  const vendorRe = /\[(\d{2}:\d{2}:\d{2})\].*ProcessVendorScreen\((\d+),\s*(\w+),\s*(\d+),\s*(\d+),\s*(\d+),\s*"([^"]*)"/;

  const seenThisSession = {};
  let lastHour = -1;
  let dayOffset = 0;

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

      seenThisSession[npcKey] = buildRecord(npcKey, entityId, favour, remaining, resetTs, cap, visitedAt);
    }
  }

  // ── Merge ─────────────────────────────────────────────────────────────────
  const now = Date.now();

  for (const [npcKey, saved] of Object.entries(npcStore)) {
    if (seenThisSession[npcKey]) continue;
    if (saved.isUnlimited) continue;

    if (saved.timerStarted && saved.resetTimestampMs && saved.resetTimestampMs <= now) {
      npcStore[npcKey] = {
        ...saved,
        remaining: saved.cap,
        spent: 0,
        percentRemaining: 100,
        timerStarted: false,
        resetTimestampMs: null,
        walletRefilled: true,
      };
    }
  }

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
    console.warn('Windows log not found — falling back to local Player.log');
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

// ── Enrich all persisted records with latest wiki data ────────────────────────

function enrichAll() {
  for (const [npcKey, record] of Object.entries(npcStore)) {
    // Always re-derive display name from npcKey (the log is authoritative)
    const rawName = (record.npcKey || npcKey).replace(/^NPC_/, '');
    const logName = rawName
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2');

    // Use logName for wiki lookup, not record.name (which may have been wiki-contaminated)
    const wiki = findWikiEntry(logName);

    npcStore[npcKey] = {
      ...record,
      name: logName,  // restore authoritative name from npcKey
      zone: wiki?.zone || record.zone || '',
      buys: wiki?.buys || record.buys || '',
      buyTags: wiki?.buyTags || record.buyTags || [],
      loves: wiki?.loves || record.loves || '',
      hates: wiki?.hates || record.hates || '',
      notes: wiki?.notes || record.notes || '',
      wikiUrl: wiki?.wikiUrl || record.wikiUrl || '',
    };
  }
}

// ── Boot ──────────────────────────────────────────────────────────────────────

loadWikiData();
loadPersistedData();
enrichAll();

const activeLogPath = resolveLogPath();
if (activeLogPath) {
  parseLog(activeLogPath);
  startWatcher(activeLogPath);
} else {
  console.warn('No log file found. Edit config.json to set the correct path.');
  console.warn(`Serving only previously persisted data (${Object.keys(npcStore).length} NPCs).`);
  saveData();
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
