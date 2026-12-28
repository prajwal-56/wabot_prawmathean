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

  // Media Downloader Configuration (yt-dlp + Reddit JSON)
  ytDlpBin:      process.env.YT_DLP_BIN || '',
  downloadMaxMb: Number(process.env.DOWNLOAD_MAX_MB) || 100,

  // Imgflip API Configuration (https://imgflip.com/api)
  imgflipUsername:             process.env.IMGFLIP_USERNAME || '',
  imgflipPassword:             process.env.IMGFLIP_PASSWORD || '',
  imgflipDidYouMeanTemplateId: process.env.IMGFLIP_DIDYOUMEAN_TEMPLATE_ID || '265415745',
  imgflipDidYouMeanFont:       process.env.IMGFLIP_DIDYOUMEAN_FONT || 'arial',

  // Donation / Support UPI & Open-Source Repo
  upiId:   process.env.UPI_ID || '',
  repoUrl: process.env.REPO_URL || 'https://github.com/prajwal-56/wabot_prawmathean',

  // PRIVATE MODE
  // true  → Only numbers in allowedNumbers (+ ownerNumber) can use the bot
  // false → Anyone can use the bot
  private: process.env.BOT_PRIVATE === 'true',

  // Numbers allowed to use the bot when private: true
  // ownerNumber is ALWAYS allowed regardless of this list
  allowedNumbers: parseList(process.env.ALLOWED_NUMBERS, []),
};
