import fs from 'fs';
import path from 'path';
import os from 'os';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { writeFile, readFile, unlink } from 'fs/promises';
import { randomUUID } from 'crypto';
import { fileURLToPath } from 'url';
import config from '../config.js';

const execFileAsync = promisify(execFile);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const PREFS_FILE = path.join(ROOT_DIR, 'data', 'tts_prefs.json');

export const MAX_TTS_CHARS = 1500;
export const DEFAULT_VOICE = 'en-US-AndrewMultilingualNeural';

/**
 * Friendly aliases for popular Edge TTS neural voices and character presets.
 * Users can pass any of these to `-v <name>` or `.ttsvoice <name>`, or pass any
 * full/partial voice name from `.voices`.
 */
export const VOICE_PRESETS = {
  andrew:      { voice: 'en-US-AndrewMultilingualNeural', label: 'Warm US Male' },
  male:        { voice: 'en-US-AndrewMultilingualNeural', label: 'Warm US Male' },
  emma:        { voice: 'en-US-EmmaMultilingualNeural', label: 'Cheerful US Female' },
  female:      { voice: 'en-US-EmmaMultilingualNeural', label: 'Cheerful US Female' },
  aria:        { voice: 'en-US-AriaNeural', label: 'Expressive US Female' },
  ava:         { voice: 'en-US-AvaMultilingualNeural', label: 'Friendly US Female' },
  brian:       { voice: 'en-US-BrianMultilingualNeural', label: 'Casual US Male' },
  guy:         { voice: 'en-US-GuyNeural', label: 'Passionate US Male' },
  christopher: { voice: 'en-US-ChristopherNeural', label: 'Deep US Male' },
  deep:        { voice: 'en-US-ChristopherNeural', label: 'Deep US Male' },
  ana:         { voice: 'en-US-AnaNeural', label: 'Cute / Kid US Female' },
  cute:        { voice: 'en-US-AnaNeural', label: 'Cute / Kid US Female' },
  ryan:        { voice: 'en-GB-RyanNeural', label: 'British Male' },
  uk:          { voice: 'en-GB-RyanNeural', label: 'British Male' },
  british:     { voice: 'en-GB-RyanNeural', label: 'British Male' },
  sonia:       { voice: 'en-GB-SoniaNeural', label: 'British Female' },
  william:     { voice: 'en-AU-WilliamMultilingualNeural', label: 'Australian Male' },
  au:          { voice: 'en-AU-WilliamMultilingualNeural', label: 'Australian Male' },
  prabhat:     { voice: 'en-IN-PrabhatNeural', label: 'Indian English Male' },
  indian:      { voice: 'en-IN-PrabhatNeural', label: 'Indian English Male' },
  neerja:      { voice: 'en-IN-NeerjaExpressiveNeural', label: 'Indian English Female' },
  midhun:      { voice: 'ml-IN-MidhunNeural', label: 'Malayalam Male' },
  ml:          { voice: 'ml-IN-MidhunNeural', label: 'Malayalam Male' },
  malayalam:   { voice: 'ml-IN-MidhunNeural', label: 'Malayalam Male' },
  sobhana:     { voice: 'ml-IN-SobhanaNeural', label: 'Malayalam Female' },
  madhur:      { voice: 'hi-IN-MadhurNeural', label: 'Hindi Male' },
  hi:          { voice: 'hi-IN-MadhurNeural', label: 'Hindi Male' },
  hindi:       { voice: 'hi-IN-MadhurNeural', label: 'Hindi Male' },
  swara:       { voice: 'hi-IN-SwaraNeural', label: 'Hindi Female' },
  pallavi:     { voice: 'ta-IN-PallaviNeural', label: 'Tamil Female' },
  ta:          { voice: 'ta-IN-PallaviNeural', label: 'Tamil Female' },
  tamil:       { voice: 'ta-IN-PallaviNeural', label: 'Tamil Female' },
  keita:       { voice: 'ja-JP-KeitaNeural', label: 'Japanese Male' },
  ja:          { voice: 'ja-JP-KeitaNeural', label: 'Japanese Male' },
  japanese:    { voice: 'ja-JP-KeitaNeural', label: 'Japanese Male' },
  nanami:      { voice: 'ja-JP-NanamiNeural', label: 'Japanese Female' },
  // Character / effect presets
  rick:        { voice: 'en-US-BrianNeural', rate: '+5%', pitch: '-12Hz', label: 'Rick Sanchez style' },
  chipmunk:    { rate: '+15%', pitch: '+45Hz', label: 'High-pitched fast voice' },
  demon:       { rate: '-15%', pitch: '-35Hz', label: 'Low slow ominous voice' },
  robot:       { rate: '-5%', pitch: '-18Hz', label: 'Flat low voice' },
  fast:        { rate: '+35%', label: 'Fast pace' },
  slow:        { rate: '-30%', label: 'Slow pace' },
};

let cachedBin = null;
let cachedVoices = null;
let cachedVoicesAt = 0;
const VOICES_CACHE_TTL_MS = 60 * 60 * 1000;

/**
 * Resolve the edge-tts executable path across project venv, user local bin, or PATH.
 */
export async function resolveEdgeTtsBin() {
  if (cachedBin && (cachedBin === 'edge-tts' || fs.existsSync(cachedBin))) {
    return cachedBin;
  }

  const candidates = [
    config.edgeTtsBin,
    process.env.EDGE_TTS_BIN,
    path.join(ROOT_DIR, '.venv', 'bin', 'edge-tts'),
    path.join(os.homedir(), '.local', 'bin', 'edge-tts'),
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      cachedBin = candidate;
      return cachedBin;
    }
  }

  try {
    const { stdout } = await execFileAsync('which', ['edge-tts']);
    const resolved = stdout.trim();
    if (resolved) {
      cachedBin = resolved;
      return cachedBin;
    }
  } catch {
    // Not on PATH
  }

  throw new Error(
    'edge-tts CLI is not installed. Run `python3 -m venv .venv && .venv/bin/pip install edge-tts` (or `pip install edge-tts`).'
  );
}

/**
 * Fetch and parse available voices from `edge-tts --list-voices` (cached for 1 hour).
 * @returns {Promise<Array<{name: string, gender: string, categories: string, personalities: string}>>}
 */
export async function listVoices(forceRefresh = false) {
  if (!forceRefresh && cachedVoices && Date.now() - cachedVoicesAt < VOICES_CACHE_TTL_MS) {
    return cachedVoices;
  }

  const bin = await resolveEdgeTtsBin();
  const { stdout } = await execFileAsync(bin, ['--list-voices'], {
    timeout: 20000,
    maxBuffer: 2 * 1024 * 1024,
  });

  const voices = [];
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('Name') || line.startsWith('---')) continue;

    // Columns are space-separated: Name  Gender  ContentCategories  VoicePersonalities
    const cols = line.split(/\s{2,}/);
    if (cols.length >= 2 && cols[0].includes('-')) {
      voices.push({
        name: cols[0].trim(),
        gender: cols[1]?.trim() || '',
        categories: cols[2]?.trim() || '',
        personalities: cols[3]?.trim() || '',
      });
    }
  }

  cachedVoices = voices;
  cachedVoicesAt = Date.now();
  return voices;
}

/**
 * Resolve a preset name, exact voice name, or partial voice/locale query.
 * Returns null if no match is found.
 */
export async function resolveVoiceQuery(query) {
  if (!query) return null;
  const trimmed = query.trim();
  const lower = trimmed.toLowerCase();

  if (VOICE_PRESETS[lower]) {
    return { ...VOICE_PRESETS[lower], matchedBy: lower };
  }

  const voices = await listVoices();
  const exact = voices.find(v => v.name.toLowerCase() === lower);
  if (exact) {
    return { voice: exact.name, label: `${exact.gender} (${exact.name})`, matchedBy: exact.name };
  }

  const partial = voices.find(v => v.name.toLowerCase().includes(lower));
  if (partial) {
    return { voice: partial.name, label: `${partial.gender} (${partial.name})`, matchedBy: partial.name };
  }

  return null;
}

// ── Per-chat default TTS preferences ─────────────────────────────────────────

function loadPrefs() {
  try {
    if (!fs.existsSync(PREFS_FILE)) return {};
    const parsed = JSON.parse(fs.readFileSync(PREFS_FILE, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function savePrefs(prefs) {
  const dir = path.dirname(PREFS_FILE);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(PREFS_FILE, JSON.stringify(prefs, null, 2), 'utf8');
}

export function getChatTtsPref(jid) {
  const prefs = loadPrefs();
  return prefs[jid] || null;
}

export function setChatTtsPref(jid, pref) {
  const prefs = loadPrefs();
  prefs[jid] = pref;
  savePrefs(prefs);
}

export function clearChatTtsPref(jid) {
  const prefs = loadPrefs();
  delete prefs[jid];
  savePrefs(prefs);
}

// ── Argument & parameter normalization ───────────────────────────────────────

export function normalizePercentParam(val, flagName) {
  if (!val) return null;
  const trimmed = val.trim();
  if (!/^[+-]?\d+%$/.test(trimmed)) {
    throw new Error(`Invalid ${flagName} "${val}". Use a percentage like \`+20%\` or \`-15%\`.`);
  }
  return trimmed.startsWith('+') || trimmed.startsWith('-') ? trimmed : `+${trimmed}`;
}

export function normalizePitchParam(val) {
  if (!val) return null;
  const trimmed = val.trim();
  const m = trimmed.match(/^([+-]?\d+)hz$/i);
  if (!m) {
    throw new Error(`Invalid pitch "${val}". Use Hertz like \`+10Hz\` or \`-15Hz\`.`);
  }
  const num = m[1];
  const signed = num.startsWith('+') || num.startsWith('-') ? num : `+${num}`;
  return `${signed}Hz`;
}

/**
 * Parse `.tts` flags from argument tokens while preserving the remaining speech text.
 * Supports: -v / --voice, -r / --rate, -p / --pitch, --vol / --volume (with space or `=`).
 */
export function parseTtsArgs(args = []) {
  let voiceQuery = null;
  let rate = null;
  let pitch = null;
  let volume = null;
  const textParts = [];

  for (let i = 0; i < args.length; i++) {
    const token = args[i];

    // Stop flag parsing after `--`
    if (token === '--') {
      textParts.push(...args.slice(i + 1));
      break;
    }

    const eqMatch = token.match(/^(--?(?:v|voice|r|rate|p|pitch|vol|volume))=(.+)$/i);
    if (eqMatch) {
      const flag = eqMatch[1].toLowerCase();
      const val = eqMatch[2];
      if (flag === '-v' || flag === '--voice') voiceQuery = val;
      else if (flag === '-r' || flag === '--rate') rate = normalizePercentParam(val, 'rate');
      else if (flag === '-p' || flag === '--pitch') pitch = normalizePitchParam(val);
      else if (flag === '--vol' || flag === '--volume') volume = normalizePercentParam(val, 'volume');
      continue;
    }

    const lower = token.toLowerCase();
    if (lower === '-v' || lower === '--voice') {
      if (i + 1 >= args.length) throw new Error('Missing value after `-v` / `--voice`.');
      voiceQuery = args[++i];
    } else if (lower === '-r' || lower === '--rate') {
      if (i + 1 >= args.length) throw new Error('Missing value after `-r` / `--rate`.');
      rate = normalizePercentParam(args[++i], 'rate');
    } else if (lower === '-p' || lower === '--pitch') {
      if (i + 1 >= args.length) throw new Error('Missing value after `-p` / `--pitch`.');
      pitch = normalizePitchParam(args[++i]);
    } else if (lower === '--vol' || lower === '--volume') {
      if (i + 1 >= args.length) throw new Error('Missing value after `--vol` / `--volume`.');
      volume = normalizePercentParam(args[++i], 'volume');
    } else {
      textParts.push(token);
    }
  }

  return {
    voiceQuery,
    rate,
    pitch,
    volume,
    text: textParts.join(' ').trim(),
  };
}

/**
 * Synthesize speech via `rany2/edge-tts` and convert to WhatsApp-ready OGG Opus.
 * @returns {Promise<{audioBuffer: Buffer, mimetype: string}>}
 */
export async function synthesizeSpeech({
  text,
  voice = DEFAULT_VOICE,
  rate = '+0%',
  pitch = '+0Hz',
  volume = '+0%',
}) {
  const bin = await resolveEdgeTtsBin();
  const id = randomUUID();
  const inputMp3 = path.join(os.tmpdir(), `edge_tts_${id}.mp3`);
  const outputOgg = path.join(os.tmpdir(), `edge_tts_${id}.ogg`);

  try {
    await execFileAsync(
      bin,
      [
        '--no-progress',
        '--voice', voice,
        `--rate=${rate}`,
        `--pitch=${pitch}`,
        `--volume=${volume}`,
        '--text', text,
        '--write-media', inputMp3,
      ],
      { timeout: 30000 }
    );

    const mp3Buffer = await readFile(inputMp3);
    if (!mp3Buffer || mp3Buffer.length === 0) {
      throw new Error('edge-tts produced an empty audio file.');
    }

    try {
      await execFileAsync(
        'ffmpeg',
        ['-y', '-i', inputMp3, '-c:a', 'libopus', '-b:a', '32k', '-vbr', 'on', outputOgg],
        { timeout: 20000 }
      );
      const oggBuffer = await readFile(outputOgg);
      return {
        audioBuffer: oggBuffer,
        mimetype: 'audio/ogg; codecs=opus',
      };
    } catch (ffmpegErr) {
      console.warn('[tts] ffmpeg conversion warning, falling back to mp3:', ffmpegErr.message);
      return {
        audioBuffer: mp3Buffer,
        mimetype: 'audio/mpeg',
      };
    }
  } finally {
    await unlink(inputMp3).catch(() => {});
    await unlink(outputOgg).catch(() => {});
  }
}
