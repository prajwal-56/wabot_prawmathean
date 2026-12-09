/**
 * handlers/utility.js
 * Utility commands: weather, translate, define, tts, ginfo
 * All use free/no-key APIs — Termux and PC friendly.
 */

import config from '../config.js';
import {
  DEFAULT_VOICE,
  MAX_TTS_CHARS,
  VOICE_PRESETS,
  clearChatTtsPref,
  getChatTtsPref,
  listVoices,
  parseTtsArgs,
  resolveVoiceQuery,
  setChatTtsPref,
  synthesizeSpeech,
} from '../utils/tts.js';

// ─── .weather ─────────────────────────────────────────────────────────────────

/**
 * .weather [location]
 * Uses wttr.in — no API key needed, works everywhere
 */
export async function handleWeather(sock, msg, args) {
  const jid      = msg.key.remoteJid;
  const location = args.join('+') || 'auto';

  try {
    const url  = `https://wttr.in/${encodeURIComponent(location)}?format=4`;
    const res  = await fetch(url, { headers: { 'User-Agent': 'prawmathean/2.0' } });

    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    const text = (await res.text()).trim();

    if (!text || text.includes('Unknown location')) {
      await sock.sendMessage(jid, {
        text: `❌ Could not find weather for *${args.join(' ') || 'your location'}*.`,
      }, { quoted: msg });
      return;
    }

    await sock.sendMessage(jid, {
      text: `🌤️ *Weather*\n\n${text}\n\n_Powered by wttr.in_`,
    }, { quoted: msg });

  } catch (err) {
    console.error('[weather] Error:', err.message);
    await sock.sendMessage(jid, {
      text: '❌ Could not fetch weather. Try again later.',
    }, { quoted: msg });
  }
}

// ─── .translate ───────────────────────────────────────────────────────────────

export const SUPPORTED_LANGUAGES = {
  af: 'Afrikaans',
  sq: 'Albanian',
  am: 'Amharic',
  ar: 'Arabic',
  hy: 'Armenian',
  az: 'Azerbaijani',
  eu: 'Basque',
  be: 'Belarusian',
  bn: 'Bengali',
  bs: 'Bosnian',
  bg: 'Bulgarian',
  ca: 'Catalan',
  ceb: 'Cebuano',
  zh: 'Chinese (Simplified)',
  'zh-cn': 'Chinese (Simplified)',
  'zh-tw': 'Chinese (Traditional)',
  co: 'Corsican',
  hr: 'Croatian',
  cs: 'Czech',
  da: 'Danish',
  nl: 'Dutch',
  en: 'English',
  eo: 'Esperanto',
  et: 'Estonian',
  fi: 'Finnish',
  fr: 'French',
  fy: 'Frisian',
  gl: 'Galician',
  ka: 'Georgian',
  de: 'German',
  el: 'Greek',
  gu: 'Gujarati',
  ht: 'Haitian Creole',
  ha: 'Hausa',
  haw: 'Hawaiian',
  he: 'Hebrew',
  hi: 'Hindi',
  hmn: 'Hmong',
  hu: 'Hungarian',
  is: 'Icelandic',
  ig: 'Igbo',
  id: 'Indonesian',
  ga: 'Irish',
  it: 'Italian',
  ja: 'Japanese',
  jv: 'Javanese',
  kn: 'Kannada',
  kk: 'Kazakh',
  km: 'Khmer',
  rw: 'Kinyarwanda',
  ko: 'Korean',
  ku: 'Kurdish',
  ky: 'Kyrgyz',
  lo: 'Lao',
  la: 'Latin',
  lv: 'Latvian',
  lt: 'Lithuanian',
  lb: 'Luxembourgish',
  mk: 'Macedonian',
  mg: 'Malagasy',
  ms: 'Malay',
  ml: 'Malayalam',
  mt: 'Maltese',
  mi: 'Maori',
  mr: 'Marathi',
  mn: 'Mongolian',
  my: 'Myanmar (Burmese)',
  ne: 'Nepali',
  no: 'Norwegian',
  ny: 'Nyanja (Chichewa)',
  or: 'Odia (Oriya)',
  ps: 'Pashto',
  fa: 'Persian',
  pl: 'Polish',
  pt: 'Portuguese',
  pa: 'Punjabi',
  ro: 'Romanian',
  ru: 'Russian',
  sm: 'Samoan',
  gd: 'Scots Gaelic',
  sr: 'Serbian',
  st: 'Sesotho',
  sn: 'Shona',
  sd: 'Sindhi',
  si: 'Sinhala',
  sk: 'Slovak',
  sl: 'Slovenian',
  so: 'Somali',
  es: 'Spanish',
  su: 'Sundanese',
  sw: 'Swahili',
  sv: 'Swedish',
  tl: 'Tagalog (Filipino)',
  tg: 'Tajik',
  ta: 'Tamil',
  tt: 'Tatar',
  te: 'Telugu',
  th: 'Thai',
  tr: 'Turkish',
  tk: 'Turkmen',
  uk: 'Ukrainian',
  ur: 'Urdu',
  ug: 'Uyghur',
  uz: 'Uzbek',
  vi: 'Vietnamese',
  cy: 'Welsh',
  xh: 'Xhosa',
  yi: 'Yiddish',
  yo: 'Yoruba',
  zu: 'Zulu',
};

/**
 * .languages / .langs — list supported language codes
 */
export async function handleLanguages(sock, msg) {
  const jid = msg.key.remoteJid;
  const entries = Object.entries(SUPPORTED_LANGUAGES);
  
  const formatted = entries
    .map(([code, name]) => `• \`${code.padEnd(5)}\` : ${name}`)
    .join('\n');

  await sock.sendMessage(jid, {
    text: `🌐 *Supported Language Codes* (${entries.length})\n\n${formatted}\n\n_Usage:_ \`.tr <lang> <text>\` or reply with \`.tr <lang>\``,
  }, { quoted: msg });
}

/**
 * .translate <lang> <text>   — or reply to a message: .translate <lang>
 * Uses Google Translate (free endpoint)
 * Example: .translate es Hello how are you?
 */
export async function handleTranslate(sock, msg, args) {
  const jid = msg.key.remoteJid;
  const contextInfo = msg.message?.extendedTextMessage?.contextInfo;
  const quoted = contextInfo?.quotedMessage;

  // If user requested list of languages directly: e.g. .tr list or .tr langs
  if (args[0]?.toLowerCase() === 'list' || args[0]?.toLowerCase() === 'langs') {
    return handleLanguages(sock, msg);
  }

  // Must have at least 1 arg (target language)
  if (args.length < 1) {
    await sock.sendMessage(jid, {
      text: '🌐 *Usage:*\n`.tr <lang> <text>`\nor reply to a message:\n`.tr <lang>`\n\n_List all language codes:_\n`.langs` or `.tr list`\n\n_Examples:_\n`.tr es Good morning`\n`.tr fr Hello everyone`\n\n_Common lang codes:_ `es` `fr` `de` `ja` `hi` `ar` `pt` `ru` `zh`',
    }, { quoted: msg });
    return;
  }

  const targetLang = args[0].toLowerCase();

  // Support replying to a message
  let textToTranslate = '';
  if (quoted) {
    textToTranslate =
      quoted.conversation ||
      quoted.extendedTextMessage?.text ||
      quoted.imageMessage?.caption ||
      quoted.videoMessage?.caption ||
      '';
    // If extra args were provided after the lang code when replying, prefer args over quoted
    if (args.length > 1) {
      textToTranslate = args.slice(1).join(' ');
    }
  } else {
    textToTranslate = args.slice(1).join(' ');
  }

  if (!textToTranslate.trim()) {
    await sock.sendMessage(jid, {
      text: '🌐 *Usage:*\n`.tr <lang> <text>`\nor reply to a message:\n`.tr <lang>`\n\n_List all language codes:_ `.langs`',
    }, { quoted: msg });
    return;
  }

  // 1. Try Google Translate first
  try {
    const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(targetLang)}&dt=t&q=${encodeURIComponent(textToTranslate)}`;
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept': '*/*',
      },
    });

    if (res.ok) {
      const data = await res.json();
      const translated = data[0]?.map(chunk => chunk[0]).join('') ?? '';
      const detectedLang = data[2] ?? 'auto';

      if (translated) {
        const fromName = SUPPORTED_LANGUAGES[detectedLang.toLowerCase()] || detectedLang;
        const toName = SUPPORTED_LANGUAGES[targetLang.toLowerCase()] || targetLang;

        await sock.sendMessage(jid, {
          text: `🌐 *Translation* (${fromName} → ${toName})\n\n${translated}`,
        }, { quoted: msg });
        return;
      }
    }
    console.warn(`[translate] Google returned HTTP ${res.status}, attempting fallback...`);
  } catch (gErr) {
    console.warn('[translate] Google primary failed:', gErr.message, '— trying fallback...');
  }

  // 2. Fallback: MyMemory Translation API (Free, reliable backup)
  try {
    const fallbackUrl = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(textToTranslate)}&langpair=autodetect|${encodeURIComponent(targetLang)}`;
    const fbRes = await fetch(fallbackUrl, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
    });

    if (!fbRes.ok) throw new Error(`HTTP ${fbRes.status}`);

    const fbData = await fbRes.json();
    const translated = fbData.responseData?.translatedText;

    if (!translated || fbData.responseStatus !== 200) {
      throw new Error(fbData.responseDetails || 'Empty translation');
    }

    const toName = SUPPORTED_LANGUAGES[targetLang.toLowerCase()] || targetLang;

    await sock.sendMessage(jid, {
      text: `🌐 *Translation* (→ ${toName})\n\n${translated}`,
    }, { quoted: msg });

  } catch (err) {
    console.error('[translate] All providers failed:', err.message);
    await sock.sendMessage(jid, {
      text: `❌ Translation failed: ${err.message}\nCheck the language code (type \`.langs\` to view all) and try again.`,
    }, { quoted: msg });
  }
}

// ─── .define ──────────────────────────────────────────────────────────────────

/**
 * .define <word>
 * Uses Free Dictionary API — https://dictionaryapi.dev/
 */
export async function handleDefine(sock, msg, args) {
  const jid  = msg.key.remoteJid;
  const word = args[0]?.trim();

  if (!word) {
    await sock.sendMessage(jid, {
      text: '📖 *Usage:* `.define <word>`\n_Example:_ `.define serendipity`',
    }, { quoted: msg });
    return;
  }

  try {
    const url = `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word)}`;
    const res = await fetch(url);

    if (res.status === 404) {
      await sock.sendMessage(jid, {
        text: `📖 No definition found for *${word}*.`,
      }, { quoted: msg });
      return;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    const data  = await res.json();
    const entry = data[0];

    const phonetic = entry.phonetics?.find(p => p.text)?.text ?? '';
    const lines    = [`📖 *${entry.word}*${phonetic ? `  /${phonetic}/` : ''}\n`];

    // Up to 3 meanings
    const meanings = entry.meanings?.slice(0, 3) ?? [];
    for (const meaning of meanings) {
      lines.push(`*${meaning.partOfSpeech}*`);
      const defs = meaning.definitions?.slice(0, 2) ?? [];
      for (const def of defs) {
        lines.push(`  • ${def.definition}`);
        if (def.example) lines.push(`    _"${def.example}"_`);
      }
      if (meaning.synonyms?.length) {
        lines.push(`  Synonyms: ${meaning.synonyms.slice(0, 5).join(', ')}`);
      }
      lines.push('');
    }

    await sock.sendMessage(jid, {
      text: lines.join('\n').trim(),
    }, { quoted: msg });

  } catch (err) {
    console.error('[define] Error:', err.message);
    await sock.sendMessage(jid, {
      text: '❌ Could not fetch definition. Try again later.',
    }, { quoted: msg });
  }
}

// ─── .ginfo ───────────────────────────────────────────────────────────────────

/**
 * .ginfo — shows detailed info about the current group
 */
export async function handleGInfo(sock, msg) {
  const jid = msg.key.remoteJid;

  if (!jid.endsWith('@g.us')) {
    await sock.sendMessage(jid, {
      text: '❌ This command only works in *groups*.',
    }, { quoted: msg });
    return;
  }

  try {
    const meta   = await sock.groupMetadata(jid);
    const admins = meta.participants.filter(p => p.admin).map(p => `@${p.id.split('@')[0]}`);
    const total  = meta.participants.length;
    const now    = new Date();
    const created = meta.creation
      ? new Date(meta.creation * 1000).toLocaleDateString('en-GB', {
          day: '2-digit', month: 'short', year: 'numeric',
        })
      : 'Unknown';

    const lines = [
      `👥 *Group Info*`,
      ``,
      `📛 *Name:* ${meta.subject}`,
      `🆔 *ID:* ${meta.id}`,
      `📅 *Created:* ${created}`,
      `👤 *Members:* ${total}`,
      `🛡️ *Admins:* ${admins.length}`,
      admins.length ? `   ${admins.join('  ')}` : '',
      meta.desc ? `\n📝 *Description:*\n${meta.desc.trim()}` : '',
    ].filter(l => l !== undefined);

    await sock.sendMessage(jid, {
      text: lines.join('\n'),
      mentions: meta.participants.filter(p => p.admin).map(p => p.id),
    }, { quoted: msg });

  } catch (err) {
    console.error('[ginfo] Error:', err.message);
    await sock.sendMessage(jid, {
      text: '❌ Could not fetch group info.',
    }, { quoted: msg });
  }
}

// ─── .tts / .voices / .ttsvoice ──────────────────────────────────────────────

function extractQuotedText(msg) {
  const quoted = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;
  if (!quoted) return '';
  return (
    quoted.conversation ||
    quoted.extendedTextMessage?.text ||
    quoted.imageMessage?.caption ||
    quoted.videoMessage?.caption ||
    ''
  ).trim();
}

/**
 * .tts [-v voice] [-r rate] [-p pitch] [--vol volume] <text>
 * Uses Microsoft Edge TTS (`rany2/edge-tts`) with multiple neural voices & presets.
 * Sends a playable WhatsApp voice note (PTT).
 */
export async function handleTTS(sock, msg, args) {
  const jid = msg.key.remoteJid;

  let parsed;
  try {
    parsed = parseTtsArgs(args);
  } catch (parseErr) {
    await sock.sendMessage(jid, { text: `This is it !\n❌ ${parseErr.message}` }, { quoted: msg });
    return;
  }

  let text = parsed.text;
  if (!text) {
    text = extractQuotedText(msg);
  }

  if (!text) {
    await sock.sendMessage(jid, {
      text: [
        '🔊 *Edge TTS Usage:*',
        '› `.tts <text>` — speak with chat/default voice',
        '› `.tts` (reply to a message) — speak quoted text',
        '› `.tts -v <voice> <text>` — choose voice or preset',
        '› `.tts -r +25% -p -10Hz <text>` — adjust speed & pitch',
        '',
        '*Quick presets:* `andrew`, `emma`, `aria`, `brian`, `ryan` (uk), `sonia`, `neerja`, `prabhat`, `midhun` (ml), `madhur` (hi), `keita` (ja), `rick`, `chipmunk`, `demon`, `fast`, `slow`',
        'Run `.voices [filter]` to search all voices or `.ttsvoice <name>` to set a chat default.',
      ].join('\n'),
    }, { quoted: msg });
    return;
  }

  if (text.length > MAX_TTS_CHARS) {
    await sock.sendMessage(jid, {
      text: `❌ Text is too long. Maximum is *${MAX_TTS_CHARS} characters*.`,
    }, { quoted: msg });
    return;
  }

  try {
    await sock.sendMessage(jid, { react: { text: '⏳', key: msg.key } });

    const chatPref = getChatTtsPref(jid);
    let voice = chatPref?.voice || config.edgeTtsVoice || DEFAULT_VOICE;
    let rate = chatPref?.rate || '+0%';
    let pitch = chatPref?.pitch || '+0Hz';
    let volume = chatPref?.volume || '+0%';

    if (parsed.voiceQuery) {
      const resolved = await resolveVoiceQuery(parsed.voiceQuery);
      if (!resolved) {
        await sock.sendMessage(jid, { react: { text: '❌', key: msg.key } });
        await sock.sendMessage(jid, {
          text: `❌ No voice or preset found matching \`${parsed.voiceQuery}\`.\nRun \`.voices ${parsed.voiceQuery}\` to search available voices.`,
        }, { quoted: msg });
        return;
      }
      if (resolved.voice) voice = resolved.voice;
      if (resolved.rate) rate = resolved.rate;
      if (resolved.pitch) pitch = resolved.pitch;
    }

    // Explicit per-message flags override preset defaults
    if (parsed.rate) rate = parsed.rate;
    if (parsed.pitch) pitch = parsed.pitch;
    if (parsed.volume) volume = parsed.volume;

    const { audioBuffer, mimetype } = await synthesizeSpeech({
      text,
      voice,
      rate,
      pitch,
      volume,
    });

    await sock.sendMessage(jid, {
      audio: audioBuffer,
      mimetype,
      ptt: true,
    }, { quoted: msg });

    await sock.sendMessage(jid, { react: { text: '✅', key: msg.key } });
  } catch (err) {
    console.error('[tts] Error:', err.message);
    await sock.sendMessage(jid, { react: { text: '❌', key: msg.key } });
    await sock.sendMessage(jid, {
      text: `❌ TTS failed: ${err.message}`,
    }, { quoted: msg });
  }
}

/**
 * .voices [search]
 * Lists quick presets or searches all Edge TTS neural voices.
 */
export async function handleVoices(sock, msg, args) {
  const jid = msg.key.remoteJid;
  const query = args.join(' ').trim().toLowerCase();

  try {
    if (!query) {
      const chatPref = getChatTtsPref(jid);
      const currentVoice = chatPref?.voice || config.edgeTtsVoice || DEFAULT_VOICE;
      const presetLines = [
        '🎙️ *Quick Voice Presets:*',
        '› `andrew`, `emma`, `aria`, `ava`, `brian`, `guy`, `christopher`, `ana` (US)',
        '› `ryan` (`uk`), `sonia` (UK) · `william` (`au`) · `prabhat`, `neerja` (IN)',
        '› `midhun` (`ml`), `sobhana` (Malayalam) · `madhur` (`hi`), `swara` (Hindi)',
        '› `pallavi` (`ta`) (Tamil) · `keita` (`ja`), `nanami` (Japanese)',
        '',
        '🎭 *Style Effects:* `rick`, `chipmunk`, `demon`, `robot`, `fast`, `slow`',
        '',
        `🔊 *Active chat voice:* \`${currentVoice}\``,
        '_Search all 300+ Microsoft Edge voices with:_ `.voices <lang/name/gender>`',
        '_Examples:_ `.voices en-GB`, `.voices ml-`, `.voices female`, `.voices Aria`',
      ];
      await sock.sendMessage(jid, { text: presetLines.join('\n') }, { quoted: msg });
      return;
    }

    const voices = await listVoices();
    const matches = voices.filter(v =>
      v.name.toLowerCase().includes(query) ||
      v.gender.toLowerCase().includes(query) ||
      v.personalities.toLowerCase().includes(query)
    );

    if (matches.length === 0) {
      await sock.sendMessage(jid, {
        text: `❌ No Edge TTS voices matched \`${query}\`.\nTry a language code like \`en-US\`, \`en-GB\`, \`ml-\`, \`hi-\`, \`ja-\`, or \`female\`.`,
      }, { quoted: msg });
      return;
    }

    const shown = matches.slice(0, 20);
    const lines = [
      `🎙️ *Edge TTS Voices matching "${query}"* (${matches.length} found${matches.length > 20 ? ', showing first 20' : ''}):`,
      '',
      ...shown.map(v => {
        const meta = [v.gender, v.personalities].filter(Boolean).join(' • ');
        return `› \`${v.name}\`${meta ? ` — _${meta}_` : ''}`;
      }),
      '',
      `Use with: \`.tts -v ${shown[0].name} Hello!\``,
    ];

    await sock.sendMessage(jid, { text: lines.join('\n') }, { quoted: msg });
  } catch (err) {
    console.error('[voices] Error:', err.message);
    await sock.sendMessage(jid, {
      text: `❌ Could not load Edge TTS voices: ${err.message}`,
    }, { quoted: msg });
  }
}

/**
 * .ttsvoice [voice|reset]
 * Shows, sets, or resets the default TTS voice/preset for the current chat.
 */
export async function handleTtsVoice(sock, msg, args) {
  const jid = msg.key.remoteJid;
  const query = args.join(' ').trim();

  if (!query) {
    const pref = getChatTtsPref(jid);
    const active = pref?.voice || config.edgeTtsVoice || DEFAULT_VOICE;
    const extras = [];
    if (pref?.rate && pref.rate !== '+0%') extras.push(`rate ${pref.rate}`);
    if (pref?.pitch && pref.pitch !== '+0Hz') extras.push(`pitch ${pref.pitch}`);
    await sock.sendMessage(jid, {
      text: [
        `🔊 *Current chat TTS voice:* \`${active}\`${extras.length ? ` (${extras.join(', ')})` : ''}`,
        `Set a new default with \`.ttsvoice <name/preset>\` or reset with \`.ttsvoice reset\`.`,
        `Available presets: ${Object.keys(VOICE_PRESETS).slice(0, 12).map(k => `\`${k}\``).join(', ')}...`,
      ].join('\n'),
    }, { quoted: msg });
    return;
  }

  if (query.toLowerCase() === 'reset' || query.toLowerCase() === 'default') {
    clearChatTtsPref(jid);
    await sock.sendMessage(jid, {
      text: `✅ Reset this chat's TTS voice back to default (\`${config.edgeTtsVoice || DEFAULT_VOICE}\`).`,
    }, { quoted: msg });
    return;
  }

  try {
    const resolved = await resolveVoiceQuery(query);
    if (!resolved) {
      await sock.sendMessage(jid, {
        text: `❌ No voice or preset found matching \`${query}\`. Run \`.voices ${query}\` to search.`,
      }, { quoted: msg });
      return;
    }

    const existing = getChatTtsPref(jid);
    const newPref = {
      voice: resolved.voice || existing?.voice || config.edgeTtsVoice || DEFAULT_VOICE,
      rate: resolved.rate || '+0%',
      pitch: resolved.pitch || '+0Hz',
      volume: '+0%',
      preset: resolved.matchedBy,
    };
    setChatTtsPref(jid, newPref);

    await sock.sendMessage(jid, {
      text: `✅ Default TTS voice for this chat set to \`${newPref.voice}\`${resolved.label ? ` (_${resolved.label}_)` : ''}.`,
    }, { quoted: msg });
  } catch (err) {
    console.error('[ttsvoice] Error:', err.message);
    await sock.sendMessage(jid, {
      text: `❌ Could not set TTS voice: ${err.message}`,
    }, { quoted: msg });
  }
}
