import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const AUTODL_FILE = path.resolve(__dirname, '../data/autodl.json');

const DEFAULT_STATE = {
  chats: [],
  offChats: [],
  allGroups: false,
  allDms: false,
};

let state = { ...DEFAULT_STATE };

function loadState() {
  try {
    const dir = path.dirname(AUTODL_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

    if (fs.existsSync(AUTODL_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(AUTODL_FILE, 'utf8'));
      state = {
        chats: Array.isArray(parsed?.chats) ? [...new Set(parsed.chats.filter(Boolean))] : [],
        offChats: Array.isArray(parsed?.offChats) ? [...new Set(parsed.offChats.filter(Boolean))] : [],
        allGroups: Boolean(parsed?.allGroups),
        allDms: Boolean(parsed?.allDms),
      };
    } else {
      fs.writeFileSync(AUTODL_FILE, JSON.stringify(DEFAULT_STATE, null, 2), 'utf8');
    }
  } catch (err) {
    console.error('[autodlStore] Failed to load state:', err.message);
    state = { ...DEFAULT_STATE };
  }
}

function saveState() {
  try {
    const dir = path.dirname(AUTODL_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(AUTODL_FILE, JSON.stringify(state, null, 2), 'utf8');
  } catch (err) {
    console.error('[autodlStore] Failed to save state:', err.message);
  }
}

loadState();

export function isAutodlEnabled(chatJid) {
  if (!chatJid) return false;
  if (state.offChats.includes(chatJid)) return false;
  const isGroup = chatJid.endsWith('@g.us');
  return (
    state.chats.includes(chatJid) ||
    (isGroup && state.allGroups) ||
    (!isGroup && state.allDms)
  );
}

export function enableAutodlChat(chatJid) {
  if (!chatJid) return;
  if (!state.chats.includes(chatJid)) state.chats.push(chatJid);
  state.offChats = state.offChats.filter(id => id !== chatJid);
  saveState();
}

export function disableAutodlChat(chatJid) {
  if (!chatJid) return;
  state.chats = state.chats.filter(id => id !== chatJid);
  if (!state.offChats.includes(chatJid)) state.offChats.push(chatJid);
  saveState();
}

export function setAutodlAllGroups(enabled) {
  state.allGroups = Boolean(enabled);
  saveState();
}

export function setAutodlAllDms(enabled) {
  state.allDms = Boolean(enabled);
  saveState();
}

export function getAutodlConfig() {
  return {
    chats: [...state.chats],
    offChats: [...state.offChats],
    allGroups: state.allGroups,
    allDms: state.allDms,
  };
}
