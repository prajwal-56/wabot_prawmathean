import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { getNumber, resolvePhoneNumber } from './permissions.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DONARS_FILE = path.resolve(__dirname, '../data/donars.json');

let donars = [];

function normalizeNameKey(name = '') {
  return String(name).trim().toLowerCase().replace(/\s+/g, ' ');
}

function roundAmount(val) {
  return Math.round(Number(val) * 100) / 100;
}

/**
 * Load donor entries from data/donars.json on startup.
 */
function loadDonars() {
  try {
    const dir = path.dirname(DONARS_FILE);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    if (fs.existsSync(DONARS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(DONARS_FILE, 'utf8'));
      if (Array.isArray(parsed)) {
        donars = parsed.filter(d => d && typeof d.amount === 'number' && d.amount > 0);
      }
    } else {
      fs.writeFileSync(DONARS_FILE, JSON.stringify([], null, 2), 'utf8');
    }
  } catch (err) {
    console.error('[donars] Failed to load donars file:', err.message);
  }
}

function saveDonars() {
  try {
    fs.writeFileSync(DONARS_FILE, JSON.stringify(donars, null, 2), 'utf8');
  } catch (err) {
    console.error('[donars] Failed to save donars file:', err.message);
  }
}

loadDonars();

/**
 * Resolve a canonical donor ID and phone-normalized JID when available.
 */
function buildDonorIdentity({ jid = null, name = '' }) {
  if (jid) {
    const bare = getNumber(jid);
    const resolvedPhone = resolvePhoneNumber(jid);
    const canonicalJid =
      resolvedPhone && !jid.endsWith('@lid')
        ? `${resolvedPhone}@s.whatsapp.net`
        : resolvedPhone && resolvedPhone !== bare
          ? `${resolvedPhone}@s.whatsapp.net`
          : jid;
    return {
      id: canonicalJid,
      jid: canonicalJid,
      bare,
      resolvedPhone,
    };
  }

  return {
    id: `name:${normalizeNameKey(name)}`,
    jid: null,
    bare: '',
    resolvedPhone: '',
  };
}

function findDonorIndex({ jid = null, name = '' }) {
  if (jid) {
    const { id, bare, resolvedPhone } = buildDonorIdentity({ jid });
    return donars.findIndex(d => {
      if (d.id === id || d.jid === jid || d.jid === id) return true;
      if (d.jid) {
        const existingBare = getNumber(d.jid);
        const existingResolved = resolvePhoneNumber(d.jid);
        if (bare && existingBare === bare) return true;
        if (resolvedPhone && (existingBare === resolvedPhone || existingResolved === resolvedPhone)) {
          return true;
        }
      }
      return false;
    });
  }

  const key = normalizeNameKey(name);
  if (!key) return -1;
  return donars.findIndex(d => {
    if (d.id === `name:${key}`) return true;
    return normalizeNameKey(d.name) === key;
  });
}

/**
 * Return donors sorted by amount descending, then most recent timestamp descending.
 * @param {number|null} limit
 */
export function getSortedDonars(limit = null) {
  const sorted = [...donars].sort((a, b) => {
    if (b.amount !== a.amount) return b.amount - a.amount;
    return (b.timestamp || 0) - (a.timestamp || 0);
  });
  return limit && limit > 0 ? sorted.slice(0, limit) : sorted;
}

/**
 * Return total number of recorded donors.
 */
export function getTotalDonarCount() {
  return donars.length;
}

/**
 * Add or accumulate a donation for a donor and persist to disk.
 * @returns {{ entry: object, isUpdate: boolean, rank: number }}
 */
export function addDonar({ jid = null, name = '', amount }) {
  const cleanName = String(name || '').trim();
  const numericAmount = roundAmount(amount);
  const now = Date.now();
  const idx = findDonorIndex({ jid, name: cleanName });

  let entry;
  let isUpdate = false;

  if (idx !== -1) {
    isUpdate = true;
    const existing = donars[idx];
    const identity = jid ? buildDonorIdentity({ jid }) : null;
    existing.amount = roundAmount(existing.amount + numericAmount);
    existing.timestamp = now;
    existing.updatedAt = new Date(now).toISOString();
    if (cleanName) existing.name = cleanName;
    if (identity?.jid && !existing.jid) {
      existing.jid = identity.jid;
      existing.id = identity.id;
    }
    entry = existing;
  } else {
    const identity = buildDonorIdentity({ jid, name: cleanName });
    entry = {
      id: identity.id,
      jid: identity.jid,
      name: cleanName || (identity.jid ? identity.jid.split('@')[0] : 'Anonymous'),
      amount: numericAmount,
      timestamp: now,
      updatedAt: new Date(now).toISOString(),
    };
    donars.push(entry);
  }

  saveDonars();

  const sorted = getSortedDonars();
  const rank = sorted.findIndex(d => d.id === entry.id) + 1;
  return { entry, isUpdate, rank };
}

/**
 * Remove a donor by JID or display name.
 * @returns {object|null} The removed donor entry, or null if not found.
 */
export function removeDonar({ jid = null, name = '' }) {
  const idx = findDonorIndex({ jid, name });
  if (idx === -1) return null;
  const [removed] = donars.splice(idx, 1);
  saveDonars();
  return removed;
}
