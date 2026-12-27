import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { GlobalFonts } from '@napi-rs/canvas';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FONTS_DIR = path.resolve(__dirname, '../assets/fonts');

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
if (fs.existsSync(BASE_FONT_PATH) && !GlobalFonts.has('NotoSansMeme')) {
  GlobalFonts.registerFromPath(BASE_FONT_PATH, 'NotoSansMeme');
}

if (fs.existsSync(FONTS_DIR)) {
  for (const file of fs.readdirSync(FONTS_DIR).sort()) {
    if (!/\.(ttf|otf|ttc)$/i.test(file) || BUNDLED_DEFAULT_FONTS.has(file)) continue;
    const familyName = `MemeExtra_${path.parse(file).name.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
    try {
      if (!GlobalFonts.has(familyName)) {
        GlobalFonts.registerFromPath(path.join(FONTS_DIR, file), familyName);
      }
      EXTRA_FONT_FAMILIES.push(`"${familyName}"`);
    } catch (err) {
      console.warn(`[memeFonts] Failed to load extra font ${file}:`, err.message);
    }
  }
}

// Keep "Noto Color Emoji" BEFORE monochrome fallback fonts (DejaVu Sans / Droid Sans Fallback)
// so emojis render in full color instead of monochrome outlines.
const SYSTEM_MULTILINGUAL_FONTS = [
  '"Noto Sans Malayalam"',
  '"Noto Sans Devanagari"',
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

export const MEME_FONT_STACK = [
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

// Strong RTL / LTR Unicode detection for Arabic, Hebrew, Syriac, Thaana, etc.
const STRONG_RTL_RE = /[\u0590-\u05FF\u0600-\u06FF\u0700-\u074F\u0750-\u077F\u0780-\u07BF\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;
const STRONG_LTR_RE = /[A-Za-z\u00C0-\u024F\u0370-\u052F\u0900-\u1FFF\u2C00-\uD7FF]/;

export function detectDirection(text) {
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
export function wrapMemeText(ctx, text, maxWidth) {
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
 * Render wrapped, vertically & horizontally centered text inside a bounding box.
 * Dynamically scales font size to fit while keeping Indic scripts, RTL direction,
 * and color emojis intact.
 */
export function drawMemeTextInBox(ctx, text, box, options = {}) {
  if (!text) return;

  const {
    maxFontSize = 28,
    minFontSize = 11,
    fontStep = 1.5,
    lineHeightFactor = 1.25,
    color = '#111827',
  } = options;

  const baseDirection = detectDirection(text);
  let fontSize = maxFontSize;
  let lineHeight = fontSize * lineHeightFactor;
  let lines = [];

  while (fontSize >= minFontSize) {
    ctx.font = `bold ${fontSize}px ${MEME_FONT_STACK}`;
    ctx.direction = baseDirection;
    lineHeight = fontSize * lineHeightFactor;
    lines = wrapMemeText(ctx, text, box.width);

    const totalHeight = lines.length * lineHeight;
    const maxLineWidth = Math.max(0, ...lines.map(line => ctx.measureText(line).width));
    if (totalHeight <= box.height && maxLineWidth <= box.width) {
      break;
    }
    fontSize -= fontStep;
  }

  if (fontSize < minFontSize) fontSize = minFontSize;

  ctx.font = `bold ${fontSize}px ${MEME_FONT_STACK}`;
  ctx.fillStyle = color;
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
