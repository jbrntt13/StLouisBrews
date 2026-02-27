const fs = require('fs');
const path = require('path');

const CACHE_FILE = path.join(__dirname, '.cache.json');
const TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

function loadFile() {
  try {
    if (fs.existsSync(CACHE_FILE)) {
      return JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
    }
  } catch {
    // corrupted cache — start fresh
  }
  return {};
}

function saveFile(cache) {
  fs.writeFileSync(CACHE_FILE, JSON.stringify(cache, null, 2));
}

function getCached(key) {
  const cache = loadFile();
  const entry = cache[key];
  if (!entry) return null;
  if (Date.now() - entry.timestamp > TTL_MS) return null;
  return entry.data;
}

function setCached(key, data) {
  const cache = loadFile();
  cache[key] = { timestamp: Date.now(), data };
  saveFile(cache);
}

function cacheAge(key) {
  const cache = loadFile();
  const entry = cache[key];
  if (!entry) return null;
  return Date.now() - entry.timestamp;
}

module.exports = { getCached, setCached, cacheAge };
