/**
 * handlers/imageSearch.js
 * Web image search handler modeled after raganork-md's `.img` command.
 *
 * Usage:
 *   .img <query>          (sends up to 5 images)
 *   .img <query>, <count> (sends 1–10 images)
 *   Reply to text with `.img` (or `.img , 3`)
 */

import config from '../config.js';
import { searchImages, fetchVerifiedImage } from '../utils/imageSearch.js';

const DEFAULT_COUNT = 5;
const MIN_COUNT = 1;
const MAX_COUNT = 10;

function clampCount(raw) {
  const n = parseInt(raw, 10);
  if (Number.isNaN(n)) return DEFAULT_COUNT;
  return Math.min(MAX_COUNT, Math.max(MIN_COUNT, n));
}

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

/**
 * Parses "<query>, <count>" without breaking queries that contain commas
 * (only treats the trailing segment after the last comma as a count if numeric).
 */
export function parseImgArgs(rawInput = '') {
  const trimmed = String(rawInput).trim();
  if (!trimmed) return { query: '', count: DEFAULT_COUNT };

  const lastComma = trimmed.lastIndexOf(',');
  if (lastComma !== -1) {
    const possibleCount = trimmed.slice(lastComma + 1).trim();
    if (/^-?\d+$/.test(possibleCount)) {
      return {
        query: trimmed.slice(0, lastComma).trim(),
        count: clampCount(possibleCount),
      };
    }
  }

  return { query: trimmed, count: DEFAULT_COUNT };
}

/**
 * .img <query>[, count]
 */
export async function handleImg(sock, msg, args = []) {
  const jid = msg.key.remoteJid;
  const p = config.prefix;

  let { query, count } = parseImgArgs(args.join(' '));
  if (!query) {
    const quoted = extractQuotedText(msg);
    if (quoted) {
      query = quoted;
    }
  }

  if (!query) {
    await sock.sendMessage(jid, {
      text: [
        '🖼️ *Web Image Search*',
        '',
        '*Usage:*',
        `• \`${p}img <search term>\` — sends ${DEFAULT_COUNT} images`,
        `• \`${p}img <search term>, <count>\` — sends ${MIN_COUNT}–${MAX_COUNT} images`,
        '',
        '*Example:*',
        `\`${p}img cute cats, 3\``,
      ].join('\n'),
    }, { quoted: msg });
    return;
  }

  await sock.sendMessage(jid, { react: { text: '⏳', key: msg.key } }).catch(() => {});

  try {
    const candidates = await searchImages(query, count * 3);
    if (candidates.length === 0) {
      await sock.sendMessage(jid, { react: { text: '❌', key: msg.key } }).catch(() => {});
      await sock.sendMessage(jid, {
        text: `❌ No images found for *"${query}"*.`,
      }, { quoted: msg });
      return;
    }

    const images = [];
    for (let i = 0; i < candidates.length && images.length < count; i++) {
      try {
        const verified = await fetchVerifiedImage(candidates[i]);
        images.push(verified);
      } catch (err) {
        console.log(`[img] Skipping candidate ${i + 1}: ${err.message}`);
      }
    }

    if (images.length === 0) {
      await sock.sendMessage(jid, { react: { text: '❌', key: msg.key } }).catch(() => {});
      await sock.sendMessage(jid, {
        text: `❌ Found results for *"${query}"*, but couldn't download valid images. Try another query.`,
      }, { quoted: msg });
      return;
    }

    for (let i = 0; i < images.length; i++) {
      const { buffer, mimetype } = images[i];
      await sock.sendMessage(jid, {
        image: buffer,
        mimetype,
        caption: i === 0 ? `🖼️ *Image Search:* ${query} (${images.length}/${count})` : undefined,
      }, { quoted: msg });
    }

    await sock.sendMessage(jid, { react: { text: '✅', key: msg.key } }).catch(() => {});
    console.log(`[img] Sent ${images.length} image(s) for "${query}"`);
  } catch (err) {
    console.error('[img] Error:', err.message);
    await sock.sendMessage(jid, { react: { text: '❌', key: msg.key } }).catch(() => {});
    await sock.sendMessage(jid, {
      text: `❌ Image search failed: ${err.message}`,
    }, { quoted: msg });
  }
}
