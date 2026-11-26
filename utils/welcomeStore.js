import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WELCOME_FILE = path.resolve(__dirname, '../data/welcome_messages.json');
const WELCOME_MEDIA_DIR = path.resolve(__dirname, '../data/welcome_media');

// In-memory cache of welcome configurations: groupJid -> config
// config: {
//   enabled: boolean,
//   type: 'text' | 'image' | 'video' | 'gif',
//   text: string,          // May contain @{user} or @user
//   mediaPath: string | null,
//   mimetype: string | null,
//   gifPlayback: boolean,
//   updatedAt: number,
//   updatedBy: string
// }
let welcomeConfigs = new Map();

function ensureStorage() {
  try {
    const dataDir = path.dirname(WELCOME_FILE);
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }
    if (!fs.existsSync(WELCOME_MEDIA_DIR)) {
      fs.mkdirSync(WELCOME_MEDIA_DIR, { recursive: true });
    }
  } catch (err) {
    console.error('[welcome] Error ensuring storage directories:', err.message);
  }
}

function loadWelcomeConfigs() {
  ensureStorage();
  try {
    if (fs.existsSync(WELCOME_FILE)) {
      const raw = fs.readFileSync(WELCOME_FILE, 'utf8');
      const parsed = JSON.parse(raw);
      if (typeof parsed === 'object' && parsed !== null) {
        welcomeConfigs = new Map(Object.entries(parsed));
      }
    } else {
      fs.writeFileSync(WELCOME_FILE, JSON.stringify({}, null, 2), 'utf8');
    }
  } catch (err) {
    console.error('[welcome] Failed to load welcome configs:', err.message);
    welcomeConfigs = new Map();
  }
}

function saveWelcomeConfigs() {
  ensureStorage();
  try {
    const obj = Object.fromEntries(welcomeConfigs);
    fs.writeFileSync(WELCOME_FILE, JSON.stringify(obj, null, 2), 'utf8');
  } catch (err) {
    console.error('[welcome] Failed to save welcome configs:', err.message);
  }
}

// Initial load
loadWelcomeConfigs();

export function getWelcomeConfig(groupJid) {
  return welcomeConfigs.get(groupJid) || null;
}

export function setWelcomeConfig(groupJid, config) {
  // If an existing config had media and we are replacing it with a new media path or text-only,
  // clean up the old media file if it's different
  const existing = welcomeConfigs.get(groupJid);
  if (existing?.mediaPath && existing.mediaPath !== config.mediaPath) {
    try {
      if (fs.existsSync(existing.mediaPath)) {
        fs.unlinkSync(existing.mediaPath);
      }
    } catch (err) {
      console.error('[welcome] Error cleaning old media file:', err.message);
    }
  }

  welcomeConfigs.set(groupJid, {
    enabled: true,
    ...config,
    updatedAt: Date.now(),
  });
  saveWelcomeConfigs();
}

export function deleteWelcomeConfig(groupJid) {
  const existing = welcomeConfigs.get(groupJid);
  if (!existing) return false;

  if (existing.mediaPath) {
    try {
      if (fs.existsSync(existing.mediaPath)) {
        fs.unlinkSync(existing.mediaPath);
      }
    } catch (err) {
      console.error('[welcome] Error removing media file:', err.message);
    }
  }

  welcomeConfigs.delete(groupJid);
  saveWelcomeConfigs();
  return true;
}

export function toggleWelcome(groupJid, enabled) {
  const existing = welcomeConfigs.get(groupJid);
  if (!existing) return false;
  existing.enabled = typeof enabled === 'boolean' ? enabled : !existing.enabled;
  existing.updatedAt = Date.now();
  saveWelcomeConfigs();
  return existing.enabled;
}

export { WELCOME_MEDIA_DIR };
