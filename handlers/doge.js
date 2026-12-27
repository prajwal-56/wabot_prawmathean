import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import config from '../config.js';
import { convertToStaticWebP } from '../utils/converter.js';
import { addStickerMetadata } from '../utils/metadata.js';
import { trackStickerConversion } from '../utils/stats.js';
import { drawMemeTextInBox } from '../utils/memeFonts.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const TEMPLATE_PATH = path.resolve(__dirname, '../assets/doge.jpeg');

// Render at 2x template size (320x293 -> 640x586) for crisp text on both images and 512x512 stickers
const RENDER_SCALE = 2;

// Calibrated for assets/doge.jpeg (320x293):
//   - Blank erased speech zone sits around x=[21..291], y=[50..115]
//   - Doge (Cheems) starts at y=142, x=[165..319]
// Centered horizontally above Cheems with clear margin above his ears
const TEXT_BOX_BASE = { x: 16, y: 18, width: 288, height: 114 };

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Strip a single pair of wrapping quotes only when the whole string is quoted.
 */
function stripWrappingQuotes(str) {
  const s = str.trim();
  const pairs = [['"', '"'], ['“', '”'], ["'", "'"]];
  for (const [open, close] of pairs) {
    if (s.length >= 2 && s.startsWith(open) && s.endsWith(close)) {
      const inner = s.slice(1, -1);
      if (!inner.includes(close)) {
        return inner.trim();
      }
    }
  }
  return s;
}

/**
 * Parse input string into { text, isSticker }
 * Supports:
 *   .doge Hello world
 *   .doge -s Hello world
 *   .doge --sticker Hello world
 *   .doge Hello world -s
 *   doge Hello world
 */
export function parseDogeArgs(rawText) {
  let text = String(rawText || '').trim();

  // Strip optional bot prefix and command name (.doge, doge)
  const prefixPattern = config.prefix ? `${escapeRegExp(config.prefix)}?` : '';
  text = text.replace(new RegExp(`^${prefixPattern}doge\\b`, 'i'), '').trim();

  let isSticker = false;

  // Match leading sticker flag (-s, -S, --sticker)
  const leadingFlag = text.match(/^(-[sS]|--sticker)(?:\s+|$)/);
  if (leadingFlag) {
    isSticker = true;
    text = text.slice(leadingFlag[0].length).trim();
  } else {
    // Also support trailing sticker flag: .doge hello world -s
    const trailingFlag = text.match(/(?:^|\s)(-[sS]|--sticker)$/);
    if (trailingFlag) {
      isSticker = true;
      text = text.slice(0, text.length - trailingFlag[0].length).trim();
    }
  }

  text = stripWrappingQuotes(text);

  return { text, isSticker };
}

/**
 * Generate Doge meme PNG buffer.
 */
export async function generateDogeMeme(text) {
  if (!fs.existsSync(TEMPLATE_PATH)) {
    throw new Error('Meme template not found at assets/doge.jpeg');
  }

  const templateImage = await loadImage(TEMPLATE_PATH);
  const width = templateImage.width * RENDER_SCALE;
  const height = templateImage.height * RENDER_SCALE;

  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');

  // High-quality scaling for the template
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(templateImage, 0, 0, width, height);

  const scaledBox = {
    x: TEXT_BOX_BASE.x * RENDER_SCALE,
    y: TEXT_BOX_BASE.y * RENDER_SCALE,
    width: TEXT_BOX_BASE.width * RENDER_SCALE,
    height: TEXT_BOX_BASE.height * RENDER_SCALE,
  };

  drawMemeTextInBox(ctx, text, scaledBox, {
    maxFontSize: 32 * RENDER_SCALE, // 64px at 2x (32px on 320x293 original)
    minFontSize: 10 * RENDER_SCALE, // 20px at 2x (10px on 320x293 original)
    fontStep: 1 * RENDER_SCALE,
    lineHeightFactor: 1.28,
  });

  return canvas.toBuffer('image/png');
}

/**
 * Handler for .doge / doge WhatsApp command
 */
export async function handleDoge(sock, msg) {
  const jid = msg.key.remoteJid;
  const rawText = (
    msg.message?.conversation ||
    msg.message?.extendedTextMessage?.text ||
    msg.message?.imageMessage?.caption ||
    ''
  ).trim();

  const { text: parsedText, isSticker } = parseDogeArgs(rawText);

  // Also allow replying to a text message with `.doge` or `.doge -s`
  const quotedMessage = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;
  const quotedText = (
    quotedMessage?.conversation ||
    quotedMessage?.extendedTextMessage?.text ||
    ''
  ).trim();

  const text = parsedText || quotedText;

  if (!text) {
    const p = config.prefix || '.';
    const helpMsg = [
      '🐶 *Doge Meme Generator*',
      '',
      '*Usage:*',
      `• \`${p}doge <text>\` — Send as image`,
      `• \`${p}doge -s <text>\` — Send as WhatsApp sticker`,
      '• Or reply to a text message with `' + `${p}doge` + '` / `' + `${p}doge -s` + '`',
      '',
      '*Options:*',
      '• Add `-s` (or `--sticker`) to send directly as a WhatsApp sticker!',
      '',
      '*Examples:*',
      `› \`${p}doge Hello world\``,
      `› \`${p}doge -s Hello world\``,
      `› \`${p}doge -s much code, very bug 🐛🔥\``,
    ].join('\n');

    await sock.sendMessage(jid, { text: helpMsg }, { quoted: msg });
    return;
  }

  try {
    await sock.sendMessage(jid, { react: { text: '🐶', key: msg.key } }).catch(() => {});

    const pngBuffer = await generateDogeMeme(text);

    if (isSticker) {
      const webpBuffer = await convertToStaticWebP(pngBuffer);
      const stickerBuffer = await addStickerMetadata(webpBuffer, 'Doge', 'prawmathean', false);
      await sock.sendMessage(jid, { sticker: stickerBuffer }, { quoted: msg });

      const sender = msg.key.participant ?? (msg.key.fromMe ? sock.user?.id : jid);
      trackStickerConversion(sender, msg.pushName);
    } else {
      await sock.sendMessage(jid, {
        image: pngBuffer,
        caption: text,
      }, { quoted: msg });
    }

    await sock.sendMessage(jid, { react: { text: '✅', key: msg.key } }).catch(() => {});
  } catch (err) {
    console.error('[doge] Error generating meme:', err);
    await sock.sendMessage(jid, {
      text: `❌ Failed to generate meme: ${err.message}`,
    }, { quoted: msg });
  }
}
