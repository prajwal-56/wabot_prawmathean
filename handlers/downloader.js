/**
 * handlers/downloader.js
 * Multi-platform media downloader handlers + AutoDL (inspired by raganork-md).
 *
 * Explicit commands:
 *   .dl / .download [-a|--audio] <url>   (any supported platform or yt-dlp site)
 *   .insta / .ig <url>                   (Instagram posts, reels, IGTV, share, carousels)
 *   .reddit / .rd <url>                  (Reddit videos, images, GIFs, galleries, share links)
 *   .yt / .ytv / .video <url>            (YouTube video)
 *   .yta / .song <url>                   (YouTube audio / MP3)
 *   .tiktok / .tt <url>                  (TikTok videos)
 *   .fb / .facebook <url>                (Facebook videos/reels/watch)
 *   .pinterest / .pin <url>              (Pinterest pins)
 *   .twitter / .x / .tw <url>            (X / Twitter videos/media)
 *
 * Automatic link downloader (owner-configured):
 *   .autodl                              (show status)
 *   .autodl on|off                       (this chat)
 *   .autodl on|off groups                (all groups)
 *   .autodl on|off dms                   (all DMs)
 *   .autodl status                       (full summary)
 */

import { readFile, stat } from 'fs/promises';
import config from '../config.js';
import {
  downloadMedia,
  detectPlatform,
  extractUrls,
  groupUrlsByPlatform,
  formatMediaError,
  PLATFORM_META,
  INLINE_VIDEO_LIMIT_MB,
} from '../utils/downloader.js';
import {
  isAutodlEnabled,
  enableAutodlChat,
  disableAutodlChat,
  setAutodlAllGroups,
  setAutodlAllDms,
  getAutodlConfig,
} from '../utils/autodlStore.js';

// ── Helpers ────────────────────────────────────────────────────────────────────

function extractQuotedText(msg) {
  const q = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;
  if (!q) return '';
  return (
    q.conversation ||
    q.extendedTextMessage?.text ||
    q.imageMessage?.caption ||
    q.videoMessage?.caption ||
    ''
  ).trim();
}

function parseDownloadArgs(args = []) {
  let audioOnly = false;
  const rest = [];

  for (const token of args) {
    const lower = token.toLowerCase();
    if (lower === '-a' || lower === '--audio' || lower === 'audio' || lower === 'mp3') {
      audioOnly = true;
    } else {
      rest.push(token);
    }
  }

  return { audioOnly, rawText: rest.join(' ').trim() };
}

function buildCaption(result, index = 0, total = 1) {
  const meta = PLATFORM_META[result.platform] || PLATFORM_META.other;
  const lines = [];

  const header = result.uploader ? `${meta.emoji} *${result.uploader}*` : `${meta.emoji} *${meta.label}*`;
  lines.push(total > 1 ? `${header} (${index + 1}/${total})` : header);

  if (result.title && result.title.trim()) {
    const cleanTitle = result.title.trim().slice(0, 200);
    lines.push(cleanTitle);
  }
  lines.push(`🔗 ${result.url}`);
  return lines.join('\n');
}

async function sendSingleItem(sock, jid, quotedMsg, item, caption) {
  const buffer = await readFile(item.filePath);
  const info = await stat(item.filePath);
  const sizeMb = info.size / (1024 * 1024);

  if (item.type === 'audio') {
    await sock.sendMessage(jid, {
      audio: buffer,
      mimetype: item.mimetype || 'audio/mpeg',
      fileName: item.fileName || 'audio.mp3',
      ptt: false,
    }, { quoted: quotedMsg });
    if (caption) {
      await sock.sendMessage(jid, { text: caption }, { quoted: quotedMsg });
    }
    return sizeMb;
  }

  if (item.type === 'image') {
    await sock.sendMessage(jid, {
      image: buffer,
      mimetype: item.mimetype || 'image/jpeg',
      caption,
    }, { quoted: quotedMsg });
    return sizeMb;
  }

  // Send oversized videos as documents so WhatsApp doesn't reject inline playback
  if (sizeMb > INLINE_VIDEO_LIMIT_MB) {
    await sock.sendMessage(jid, {
      document: buffer,
      mimetype: item.mimetype || 'video/mp4',
      fileName: item.fileName || 'video.mp4',
      caption: caption ? `${caption}\n_(Sent as document — ${sizeMb.toFixed(1)} MB)_` : undefined,
    }, { quoted: quotedMsg });
    return sizeMb;
  }

  await sock.sendMessage(jid, {
    video: buffer,
    mimetype: item.mimetype || 'video/mp4',
    gifPlayback: Boolean(item.gifPlayback),
    caption,
  }, { quoted: quotedMsg });
  return sizeMb;
}

async function sendMediaResult(sock, msg, result) {
  const jid = msg.key.remoteJid;
  const total = result.items.length;

  for (let i = 0; i < total; i++) {
    const item = result.items[i];
    const caption = i === 0 ? buildCaption(result, i, total) : undefined;
    const sizeMb = await sendSingleItem(sock, jid, msg, item, caption);
    console.log(
      `[downloader] Sent ${result.platform} ${item.type} (${i + 1}/${total}, ${sizeMb.toFixed(1)} MB)`
    );
  }
}

function getUsageMessage(expectedPlatform) {
  const p = config.prefix;
  if (expectedPlatform === 'instagram') {
    return (
      '📸 *Instagram Downloader*\n\n' +
      `*Usage:* \`${p}insta <url>\` (or reply to a link)\n` +
      '*Supports:* posts, reels, IGTV, share links, carousels'
    );
  }
  if (expectedPlatform === 'reddit') {
    return (
      '🤖 *Reddit Downloader*\n\n' +
      `*Usage:* \`${p}reddit <url>\` (or reply to a link)\n` +
      '*Supports:* videos (`v.redd.it`), images (`i.redd.it`), GIFs, galleries, share links (`/s/...`), `redd.it`'
    );
  }
  if (expectedPlatform === 'youtube') {
    return (
      '▶️ *YouTube Downloader*\n\n' +
      `*Video:* \`${p}ytv <url>\` or \`${p}yt <url>\`\n` +
      `*Audio:* \`${p}yta <url>\` or \`${p}song <url>\``
    );
  }
  if (expectedPlatform === 'tiktok') {
    return `🎵 *TikTok Downloader*\n\n*Usage:* \`${p}tiktok <url>\``;
  }
  if (expectedPlatform === 'facebook') {
    return `📘 *Facebook Downloader*\n\n*Usage:* \`${p}fb <url>\``;
  }
  if (expectedPlatform === 'pinterest') {
    return `📌 *Pinterest Downloader*\n\n*Usage:* \`${p}pin <url>\``;
  }
  if (expectedPlatform === 'twitter') {
    return `🐦 *X / Twitter Downloader*\n\n*Usage:* \`${p}x <url>\` or \`${p}twitter <url>\``;
  }
  return (
    '⬇️ *Multi-Platform Downloader*\n\n' +
    `*Usage:*\n` +
    `• \`${p}dl <url>\` — Download video/image/gallery\n` +
    `• \`${p}dl audio <url>\` — Extract audio (MP3)\n` +
    `_You can also reply to a message containing a link._\n\n` +
    '*Supported Platforms:*\n' +
    '📸 Instagram  •  🤖 Reddit  •  ▶️ YouTube\n' +
    '🎵 TikTok  •  📘 Facebook  •  📌 Pinterest\n' +
    '🐦 X/Twitter  •  🧵 Threads  •  🎧 SoundCloud\n' +
    '_…plus other sites supported by yt-dlp_'
  );
}

// ── Main command handlers ──────────────────────────────────────────────────────

/**
 * Universal download handler used by `.dl` and platform-specific commands.
 */
export async function handleDownload(sock, msg, args = [], options = {}) {
  const { expectedPlatform = null, audioOnly: forceAudio = false, silentErrors = false } = options;
  const jid = msg.key.remoteJid;

  const { audioOnly: flagAudio, rawText } = parseDownloadArgs(args);
  const audioOnly = forceAudio || flagAudio;

  let urls = extractUrls(rawText);
  if (urls.length === 0) {
    urls = extractUrls(extractQuotedText(msg));
  }

  if (urls.length === 0) {
    if (!silentErrors) {
      await sock.sendMessage(jid, { text: getUsageMessage(expectedPlatform) }, { quoted: msg });
    }
    return;
  }

  const targetUrl = urls[0];
  const platform = detectPlatform(targetUrl) || expectedPlatform || 'other';

  await sock.sendMessage(jid, { react: { text: '⏳', key: msg.key } }).catch(() => {});

  let result;
  try {
    result = await downloadMedia(targetUrl, { audioOnly, expectedPlatform });
    await sendMediaResult(sock, msg, result);
    await sock.sendMessage(jid, { react: { text: '✅', key: msg.key } }).catch(() => {});
  } catch (err) {
    console.error(`[downloader] ${platform} error:`, err.message);
    await sock.sendMessage(jid, { react: { text: '❌', key: msg.key } }).catch(() => {});
    if (!silentErrors) {
      await sock.sendMessage(jid, { text: formatMediaError(err, platform) }, { quoted: msg });
    }
  } finally {
    if (result?.cleanup) await result.cleanup();
  }
}

export const handleInsta     = (sock, msg, args) => handleDownload(sock, msg, args, { expectedPlatform: 'instagram' });
export const handleReddit    = (sock, msg, args) => handleDownload(sock, msg, args, { expectedPlatform: 'reddit' });
export const handleYouTube   = (sock, msg, args) => handleDownload(sock, msg, args, { expectedPlatform: 'youtube' });
export const handleYouTubeAudio = (sock, msg, args) => handleDownload(sock, msg, args, { expectedPlatform: 'youtube', audioOnly: true });
export const handleTikTok    = (sock, msg, args) => handleDownload(sock, msg, args, { expectedPlatform: 'tiktok' });
export const handleFacebook  = (sock, msg, args) => handleDownload(sock, msg, args, { expectedPlatform: 'facebook' });
export const handlePinterest = (sock, msg, args) => handleDownload(sock, msg, args, { expectedPlatform: 'pinterest' });
export const handleTwitter   = (sock, msg, args) => handleDownload(sock, msg, args, { expectedPlatform: 'twitter' });

// ── AutoDL listener (modeled on raganork-md plugins/autodl.js) ────────────────

/**
 * Checks incoming non-command text for supported URLs when AutoDL is enabled.
 * Returns true if the message triggered AutoDL.
 */
export async function handleAutoDL(sock, msg, text) {
  const jid = msg.key.remoteJid;
  if (!isAutodlEnabled(jid)) return false;

  const groups = groupUrlsByPlatform(text);
  const platforms = Object.keys(groups);
  if (platforms.length === 0) return false;

  const audioOnly = /\b(?:audio|mp3)\b/i.test(text);
  // Process up to 2 URLs per message to prevent spam
  const targets = [];
  for (const platform of platforms) {
    for (const url of groups[platform]) {
      targets.push({ platform, url });
      if (targets.length >= 2) break;
    }
    if (targets.length >= 2) break;
  }

  await sock.sendMessage(jid, { react: { text: '⬇️', key: msg.key } }).catch(() => {});

  let sentAny = false;
  for (const { platform, url } of targets) {
    let result;
    try {
      result = await downloadMedia(url, { audioOnly: platform === 'soundcloud' || audioOnly });
      await sendMediaResult(sock, msg, result);
      sentAny = true;
    } catch (err) {
      console.error(`[autodl] ${platform} error for ${url}:`, err.message);
    } finally {
      if (result?.cleanup) await result.cleanup();
    }
  }

  await sock.sendMessage(jid, { react: { text: sentAny ? '✅' : '❌', key: msg.key } }).catch(() => {});
  return true;
}

// ── AutoDL owner config command ────────────────────────────────────────────────

export async function handleAutoDLConfig(sock, msg, args = []) {
  const { isOwner } = await import('../utils/permissions.js');
  const jid = msg.key.remoteJid;
  const sender = msg.key.participant ?? (msg.key.fromMe ? sock.user?.id : jid);
  if (!msg.key.fromMe && !isOwner(sender, sock)) return;

  const p = config.prefix;
  const cmd = (args[0] || '').toLowerCase();
  const target = (args[1] || '').toLowerCase();
  const onOff = (v) => (v ? '✅ ON' : '❌ OFF');

  if (!cmd) {
    const cfg = getAutodlConfig();
    const chatType = jid.endsWith('@g.us') ? 'This Group' : 'This DM';
    await sock.sendMessage(jid, {
      text: [
        '⬇️ *Auto-Download Settings*',
        '',
        `• *${chatType}:* ${onOff(isAutodlEnabled(jid))}`,
        `• *All Groups:* ${onOff(cfg.allGroups)}`,
        `• *All DMs:* ${onOff(cfg.allDms)}`,
        '',
        '*Commands:*',
        `› \`${p}autodl on\` / \`${p}autodl off\` — Toggle this chat`,
        `› \`${p}autodl on groups\` / \`${p}autodl off groups\``,
        `› \`${p}autodl on dms\` / \`${p}autodl off dms\``,
        `› \`${p}autodl status\` — Detailed list`,
      ].join('\n'),
    }, { quoted: msg });
    return;
  }

  if (cmd === 'on') {
    if (target === 'groups') {
      setAutodlAllGroups(true);
      await sock.sendMessage(jid, { text: '✅ Auto-download enabled for *all groups*.' }, { quoted: msg });
    } else if (target === 'dms') {
      setAutodlAllDms(true);
      await sock.sendMessage(jid, { text: '✅ Auto-download enabled for *all DMs*.' }, { quoted: msg });
    } else {
      enableAutodlChat(jid);
      await sock.sendMessage(jid, { text: '✅ Auto-download enabled for *this chat*.' }, { quoted: msg });
    }
    return;
  }

  if (cmd === 'off') {
    if (target === 'groups') {
      setAutodlAllGroups(false);
      await sock.sendMessage(jid, { text: '🔕 Auto-download disabled for *all groups*.' }, { quoted: msg });
    } else if (target === 'dms') {
      setAutodlAllDms(false);
      await sock.sendMessage(jid, { text: '🔕 Auto-download disabled for *all DMs*.' }, { quoted: msg });
    } else {
      disableAutodlChat(jid);
      await sock.sendMessage(jid, { text: '🔕 Auto-download disabled for *this chat*.' }, { quoted: msg });
    }
    return;
  }

  if (cmd === 'status') {
    const cfg = getAutodlConfig();
    await sock.sendMessage(jid, {
      text: [
        '⬇️ *Auto-Download Status*',
        '',
        `• *All Groups:* ${onOff(cfg.allGroups)}`,
        `• *All DMs:* ${onOff(cfg.allDms)}`,
        `• *Enabled Chats:* ${cfg.chats.length > 0 ? cfg.chats.map(c => `\`${c}\``).join(', ') : '_None_'}`,
        `• *Opted-out Chats:* ${cfg.offChats.length > 0 ? cfg.offChats.map(c => `\`${c}\``).join(', ') : '_None_'}`,
      ].join('\n'),
    }, { quoted: msg });
    return;
  }

  await sock.sendMessage(jid, {
    text: `❌ Unknown option \`${cmd}\`. Use \`${p}autodl\` to view usage.`,
  }, { quoted: msg });
}
