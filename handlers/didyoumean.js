import config from '../config.js';
import { captionImgflipMeme, ImgflipConfigError } from '../utils/imgflip.js';
import { convertToStaticWebP } from '../utils/converter.js';
import { addStickerMetadata } from '../utils/metadata.js';
import { trackStickerConversion } from '../utils/stats.js';

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Parse input string into { searchText, didYouMeanText, isSticker }
 * Supports:
 *   .didyoumean -s "search query" "did you mean text"
 *   .didyoumean -s search query | did you mean text
 *   .didyoumean search query | did you mean text
 */
export function parseDidYouMeanArgs(rawText) {
  let text = String(rawText || '').trim();

  // Strip optional bot prefix and command name (.didyoumean, didyoumean, .dym, dym, .google)
  const prefixPattern = config.prefix ? `${escapeRegExp(config.prefix)}?` : '';
  text = text.replace(new RegExp(`^${prefixPattern}(?:didyoumean|dym|google)\\b`, 'i'), '').trim();

  let isSticker = false;
  const flagMatch = text.match(/(?:^|\s)(-[sS]|--sticker)(?:\s|$)/);
  if (flagMatch) {
    isSticker = true;
    text = text.replace(flagMatch[0], ' ').trim();
  }

  let searchText = '';
  let didYouMeanText = '';

  // Match balanced double, smart, or single quotes so apostrophes inside double quotes don't split
  const quoteMatches = [...text.matchAll(/"([^"]+)"|“([^”]+)”|'([^']+)'/g)];
  const getQuoteValue = (match) => (match[1] ?? match[2] ?? match[3] ?? '').trim();

  if (quoteMatches.length >= 2) {
    searchText = getQuoteValue(quoteMatches[0]);
    didYouMeanText = getQuoteValue(quoteMatches[1]);
  } else if (text.includes('|')) {
    const parts = text.split('|');
    searchText = parts[0]?.trim() || '';
    didYouMeanText = parts.slice(1).join('|').trim();
  } else if (quoteMatches.length === 1) {
    const match = quoteMatches[0];
    const quoted = getQuoteValue(match);
    const before = text.slice(0, match.index).trim();
    const after = text.slice(match.index + match[0].length).trim();

    if (before && !after) {
      searchText = before;
      didYouMeanText = quoted;
    } else {
      searchText = quoted;
      didYouMeanText = [before, after].filter(Boolean).join(' ').trim();
    }
  }

  return { searchText, didYouMeanText, isSticker };
}

/**
 * Generate a Google Search "Did you mean" meme buffer via Imgflip API.
 */
export async function generateDidYouMeanMeme(searchText, didYouMeanText) {
  return captionImgflipMeme({
    templateId: config.imgflipDidYouMeanTemplateId,
    font: config.imgflipDidYouMeanFont,
    boxes: [
      { text: searchText },
      { text: didYouMeanText },
    ],
  });
}

/**
 * Handler for .didyoumean / .dym WhatsApp command
 */
export async function handleDidYouMean(sock, msg) {
  const jid = msg.key.remoteJid;
  const rawText = (
    msg.message?.conversation ||
    msg.message?.extendedTextMessage?.text ||
    msg.message?.imageMessage?.caption ||
    ''
  ).trim();

  const { searchText, didYouMeanText, isSticker } = parseDidYouMeanArgs(rawText);

  if (!searchText || !didYouMeanText) {
    const p = config.prefix || '.';
    const helpMsg = [
      '🔍 *Google "Did You Mean?" Meme Generator*',
      '',
      '*Usage:*',
      `• \`${p}didyoumean "search text" "did you mean text"\``,
      `• \`${p}didyoumean search text | did you mean text\``,
      `_(Aliases: \`${p}dym\`, \`${p}google\`)_`,
      '',
      '*Options:*',
      '• Add `-s` to send directly as a WhatsApp sticker!',
      '',
      '*Examples:*',
      `› \`${p}didyoumean "how to sleep fast" "scroll reels till 3am"\``,
      `› \`${p}dym -s "my code works" "why does it work"\``,
      `› \`${p}didyoumean -s search query | did you mean\``,
    ].join('\n');

    await sock.sendMessage(jid, { text: helpMsg }, { quoted: msg });
    return;
  }

  try {
    await sock.sendMessage(jid, { react: { text: '🔍', key: msg.key } }).catch(() => {});

    const { buffer } = await generateDidYouMeanMeme(searchText, didYouMeanText);

    if (isSticker) {
      const webpBuffer = await convertToStaticWebP(buffer);
      const stickerBuffer = await addStickerMetadata(webpBuffer, 'DidYouMean', 'prawmathean', false);
      await sock.sendMessage(jid, { sticker: stickerBuffer }, { quoted: msg });

      const sender = msg.key.participant ?? (msg.key.fromMe ? sock.user?.id : jid);
      trackStickerConversion(sender, msg.pushName);
    } else {
      await sock.sendMessage(jid, {
        image: buffer,
        caption: `🔍 *${searchText}*  ➔  Did you mean: _${didYouMeanText}_`,
      }, { quoted: msg });
    }

    await sock.sendMessage(jid, { react: { text: '✅', key: msg.key } }).catch(() => {});
  } catch (err) {
    console.error('[didyoumean] Error generating meme:', err);
    const message = err instanceof ImgflipConfigError
      ? `⚙️ *Setup Required:*\n${err.message}`
      : `❌ Failed to generate meme: ${err.message}`;

    await sock.sendMessage(jid, { text: message }, { quoted: msg });
  }
}
