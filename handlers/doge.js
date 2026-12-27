import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { createCanvas, loadImage, GlobalFonts } from '@napi-rs/canvas';
import config from '../config.js';
import { convertToStaticWebP } from '../utils/converter.js';
import { addStickerMetadata } from '../utils/metadata.js';
import { trackStickerConversion } from '../utils/stats.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const TEMPLATE_PATH = path.resolve(__dirname, '../assets/doge.jpeg');
const FONTS_DIR = path.resolve(__dirname, '../assets/fonts');

// Render at 2x template size (320x293 -> 640x586) for crisp text on both images and 512x512 stickers
const RENDER_SCALE = 2;

// Calibrated for assets/doge.jpeg (320x293):
//   - Blank erased speech zone sits around x=[21..291], y=[50..115]
//   - Doge (Cheems) starts at y=142, x=[165..319]
// Centered horizontally above Cheems with clear margin above his ears
const TEXT_BOX_BASE = { x: 16, y: 18, width: 288, height: 114 };

const BUNDLED_DEFAULT_FONTS = new Set([
  'NotoSans-Bold.ttf',
  'NotoSans-Regular.ttf',
  'NotoSerif-Bold.ttf',
  'NotoSerif-BoldItalic.ttf',
  'NotoSerif-Italic.ttf',
  'NotoSerif-Regular.ttf',
]);

// Register base meme font and auto-register any extra multilingual font files placed in assets/fonts/
const EXTRA_FONT_FAMILIES = [];
const BASE_FONT_PATH = path.join(FONTS_DIR, 'NotoSans-Bold.ttf');
if (fs.existsSync(BASE_FONT_PATH)) {
  GlobalFonts.registerFromPath(BASE_FONT_PATH, 'NotoSansMeme');
}

if (fs.existsSync(FONTS_DIR)) {
  for (const file of fs.readdirSync(FONTS_DIR).sort()) {
    if (!/\.(ttf|otf|ttc)$/i.test(file) || BUNDLED_DEFAULT_FONTS.has(file)) continue;
    const familyName = `DogeExtra_${path.parse(file).name.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
    try {
      GlobalFonts.registerFromPath(path.join(FONTS_DIR, file), familyName);
      EXTRA_FONT_FAMILIES.push(`"${familyName}"`);
    } catch (err) {
      console.warn(`[doge] Failed to load extra font ${file}:`, err.message);
    }
  }
}

// Keep "Noto Color Emoji" BEFORE monochrome fallback fonts (DejaVu Sans / Droid Sans Fallback)
// so emojis render in full color instead of monochrome outlines.
const SYSTEM_MULTILINGUAL_FONTS = [
  '"Noto Sans Devanagari"',
  '"Noto Sans Malayalam"',
  '"Noto Sans Tamil"',
  '"Noto Sans Telugu"',
  '"Noto Sans Kannada"',
  '"Noto Sans Bengali"',
  '"Noto Sans Gujarati"',
  '"Noto Sans Gurmukhi"',
  '"Noto Sans Oriya"',
  '"Noto Sans Arabic"',
  '"Noto Sans Hebrew"',
  '"Noto Sans Thai"',
  '"Noto Sans JP"',
  '"Noto Sans SC"',
  '"Noto Sans TC"',
  '"Noto Sans KR"',
  '"DejaVu Sans"',
  '"Droid Sans Fallback"',
  'sans-serif',
];

const FONT_STACK = [
  GlobalFonts.has('NotoSansMeme') ? '"NotoSansMeme"' : null,
  '"Noto Color Emoji"',
  ...EXTRA_FONT_FAMILIES,
  ...SYSTEM_MULTILINGUAL_FONTS,
].filter(Boolean).join(', ');

const graphemeSegmenter = typeof Intl !== 'undefined' && Intl.Segmenter
  ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  : null;

function splitGraphemes(str) {
  if (graphemeSegmenter) {
    return [...graphemeSegmenter.segment(str)].map(seg => seg.segment);
  }
  return Array.from(str);
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Strong RTL / LTR Unicode detection for Arabic, Hebrew, Syriac, Thaana, etc.
const STRONG_RTL_RE = /[\u0590-\u05FF\u0600-\u06FF\u0700-\u074F\u0750-\u077F\u0780-\u07BF\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;
const STRONG_LTR_RE = /[A-Za-z\u00C0-\u024F\u0370-\u052F\u0900-\u1FFF\u2C00-\uD7FF]/;

function detectDirection(text) {
  for (const ch of splitGraphemes(text)) {
    if (STRONG_RTL_RE.test(ch)) return 'rtl';
    if (STRONG_LTR_RE.test(ch)) return 'ltr';
  }
  return 'ltr';
}

/**
 * Break a single over-wide token (long word, repeated emojis, CJK without spaces)
 * along grapheme boundaries so combining marks and multi-codepoint emojis stay intact.
 */
function breakTokenByGraphemes(ctx, token, maxWidth) {
  const chunks = [];
  let current = '';

  for (const grapheme of splitGraphemes(token)) {
    const candidate = current + grapheme;
    if (current && ctx.measureText(candidate).width > maxWidth) {
      chunks.push(current);
      current = grapheme;
    } else {
      current = candidate;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

/**
 * Wrap text (preserving explicit newlines, CJK runs, and multi-codepoint emojis)
 * into lines that fit within maxWidth for the current canvas font.
 */
function wrapText(ctx, text, maxWidth) {
  const paragraphs = text.replace(/\r\n/g, '\n').split('\n');
  const lines = [];

  for (const paragraph of paragraphs) {
    const trimmed = paragraph.trim();
    if (!trimmed) {
      lines.push('');
      continue;
    }

    const words = trimmed.split(/\s+/);
    let currentLine = '';

    for (const word of words) {
      const testLine = currentLine ? `${currentLine} ${word}` : word;
      if (ctx.measureText(testLine).width <= maxWidth) {
        currentLine = testLine;
        continue;
      }

      if (currentLine) {
        lines.push(currentLine);
        currentLine = '';
      }

      if (ctx.measureText(word).width <= maxWidth) {
        currentLine = word;
      } else {
        const chunks = breakTokenByGraphemes(ctx, word, maxWidth);
        lines.push(...chunks.slice(0, -1));
        currentLine = chunks[chunks.length - 1] || '';
      }
    }

    if (currentLine) {
      lines.push(currentLine);
    }
  }

  return lines;
}

/**
 * Render wrapped, centered text inside the doge speech box.
 * Dynamically scales font size to fit while keeping RTL direction and color emojis intact.
 */
function drawTextInBox(ctx, text, box) {
  if (!text) return;

  const baseDirection = detectDirection(text);
  const maxFontSize = 32 * RENDER_SCALE; // 64px at 2x (32px on 320x293 original)
  const minFontSize = 10 * RENDER_SCALE; // 20px at 2x (10px on 320x293 original)
  let fontSize = maxFontSize;
  let lineHeight = fontSize * 1.28;
  let lines = [];

  while (fontSize >= minFontSize) {
    ctx.font = `bold ${fontSize}px ${FONT_STACK}`;
    ctx.direction = baseDirection;
    lineHeight = fontSize * 1.28;
    lines = wrapText(ctx, text, box.width);

    const totalHeight = lines.length * lineHeight;
    const maxLineWidth = Math.max(0, ...lines.map(line => ctx.measureText(line).width));
    if (totalHeight <= box.height && maxLineWidth <= box.width) {
      break;
    }
    fontSize -= 1 * RENDER_SCALE;
  }

  if (fontSize < minFontSize) fontSize = minFontSize;

  ctx.font = `bold ${fontSize}px ${FONT_STACK}`;
  ctx.fillStyle = '#111827';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  const totalBlockHeight = lines.length * lineHeight;
  let startY = box.y + (box.height - totalBlockHeight) / 2 + lineHeight / 2;
  const centerX = box.x + box.width / 2;

  for (const line of lines) {
    ctx.direction = line ? detectDirection(line) : baseDirection;
    if (line) {
      ctx.fillText(line, centerX, startY);
    }
    startY += lineHeight;
  }

  ctx.direction = 'ltr';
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

  drawTextInBox(ctx, text, scaledBox);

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
