// ============================================================
//  Bot Configuration
// ============================================================
import './utils/env.js';

const parseList = (val, fallback = []) => {
  if (!val) return fallback;
  return val
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
};

export default {
  botName:     process.env.BOT_NAME || 'prawmathean',
  version:     '2.0.0',
  prefix:      process.env.BOT_PREFIX || '.', // Commands start with '.' e.g. .ping .help

  // Owner WhatsApp numbers / LIDs — international format, NO '+' or spaces
  // Can be configured via OWNER_NUMBERS in .env (comma-separated)
  ownerNumbers: parseList(process.env.OWNER_NUMBERS, [
    'YOUR_OWNER_NUMBER_HERE',
  ]),
  ownerNumber: process.env.OWNER_NUMBER || 'YOUR_OWNER_NUMBER_HERE',
  ownerLid:    process.env.OWNER_LID || '',

  // Groq AI Configuration
  // Get an API key from https://console.groq.com/keys
  groqApiKey: process.env.GROQ_API_KEY || '',
  groqModel:  process.env.GROQ_MODEL || 'qwen/qwen3.8-27b',

  // Edge TTS Configuration (rany2/edge-tts)
  edgeTtsVoice: process.env.EDGE_TTS_VOICE || 'en-US-AndrewMultilingualNeural',
  edgeTtsBin:   process.env.EDGE_TTS_BIN || '',

  // Donation / Support UPI
  upiId: process.env.UPI_ID || '',

  // PRIVATE MODE
  // true  → Only numbers in allowedNumbers (+ ownerNumber) can use the bot
  // false → Anyone can use the bot
  private: process.env.BOT_PRIVATE === 'true',

  // Numbers allowed to use the bot when private: true
  // ownerNumber is ALWAYS allowed regardless of this list
  allowedNumbers: parseList(process.env.ALLOWED_NUMBERS, []),
};
