import { execFile } from 'child_process';
import { promisify } from 'util';
import { writeFile, readFile, unlink } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { randomUUID } from 'crypto';

const execFileAsync = promisify(execFile);

// WhatsApp Sticker specifications
export const MAX_SIZE = 512;
export const MAX_STICKER_BYTES = 950 * 1024; // 950 KB (safely under WhatsApp's 1MB / 1000KB hard limit for phones)
export const MAX_ANIM_DURATION_SECONDS = 15; // Default max duration for animated stickers

/**
 * Get video duration in seconds using ffprobe
 */
async function getVideoDuration(filePath) {
  try {
    const { stdout } = await execFileAsync('ffprobe', [
      '-v', 'error',
      '-show_entries', 'format=duration',
      '-of', 'default=noprint_wrappers=1:nokey=1',
      filePath,
    ]);
    const sec = parseFloat(stdout.trim());
    return Number.isFinite(sec) ? sec : 0;
  } catch {
    return 0;
  }
}

/**
 * Convert a static image buffer to a <=512x512 WebP using sharp.
 * If output exceeds MAX_STICKER_BYTES, progressively compresses it.
 */
export async function convertToStaticWebP(imageBuffer) {
  const { default: sharp } = await import('sharp');

  // Tiered compression passes to guarantee <= 950 KB
  const attempts = [
    { size: MAX_SIZE, quality: 80, effort: 4 },
    { size: MAX_SIZE, quality: 65, effort: 5 },
    { size: 400,      quality: 55, effort: 5 },
    { size: 320,      quality: 45, effort: 6 },
  ];

  let lastBuffer = null;

  for (const { size, quality, effort } of attempts) {
    const webpBuffer = await sharp(imageBuffer)
      .resize(size, size, {
        fit: 'contain',
        background: { r: 0, g: 0, b: 0, alpha: 0 },
        withoutEnlargement: false,
      })
      .webp({ quality, effort })
      .toBuffer();

    lastBuffer = webpBuffer;
    if (webpBuffer.length <= MAX_STICKER_BYTES) {
      console.log(`[converter] static WebP ready: ${webpBuffer.length} bytes (${size}x${size}, q=${quality})`);
      return webpBuffer;
    }
  }

  console.warn(`[converter] static WebP size warning: ${lastBuffer.length} bytes`);
  return lastBuffer;
}

/**
 * Compress an animated WebP buffer with sharp if it exceeds target size.
 */
async function compressAnimatedWebPWithSharp(webpBuffer) {
  if (webpBuffer.length <= MAX_STICKER_BYTES) {
    return webpBuffer;
  }

  const { default: sharp } = await import('sharp');
  const attempts = [
    { size: 400, quality: 50, effort: 4 },
    { size: 320, quality: 35, effort: 5 },
    { size: 256, quality: 25, effort: 5 },
    { size: 192, quality: 20, effort: 5 },
  ];

  let currentBuffer = webpBuffer;
  for (const { size, quality, effort } of attempts) {
    try {
      const recompressed = await sharp(currentBuffer, { animated: true })
        .resize(size, size, {
          fit: 'contain',
          background: { r: 0, g: 0, b: 0, alpha: 0 },
        })
        .webp({ quality, effort, loop: 0 })
        .toBuffer();

      currentBuffer = recompressed;
      if (recompressed.length <= MAX_STICKER_BYTES) {
        console.log(`[converter] sharp recompressed animated WebP: ${recompressed.length} bytes (${size}x${size}, q=${quality})`);
        return recompressed;
      }
    } catch (err) {
      console.warn('[converter] sharp recompression pass failed:', err.message);
      break;
    }
  }

  return currentBuffer;
}

/**
 * Convert an animated GIF/video buffer to an animated WebP.
 * @param {Buffer} gifBuffer
 * @param {{ maxDuration?: number }} [options]
 */
export async function convertToAnimatedWebP(gifBuffer, options = {}) {
  const { maxDuration = MAX_ANIM_DURATION_SECONDS } = options;
  const { default: sharp } = await import('sharp');

  // Try sharp first (handles real .gif files directly)
  try {
    const webpBuffer = await sharp(gifBuffer, { animated: true })
      .resize(MAX_SIZE, MAX_SIZE, {
        fit: 'contain',
        background: { r: 0, g: 0, b: 0, alpha: 0 },
        withoutEnlargement: false,
      })
      .webp({ quality: 70, effort: 4, loop: 0 })
      .toBuffer();

    const meta = await sharp(webpBuffer, { animated: true }).metadata();
    if (!meta.pages || meta.pages < 2) {
      throw new Error('sharp produced a single-frame WebP — input is likely an MP4');
    }

    if (webpBuffer.length > MAX_STICKER_BYTES) {
      return await compressAnimatedWebPWithSharp(webpBuffer);
    }

    console.log(`[converter] animated WebP (sharp) size: ${webpBuffer.length} bytes, ${meta.pages} frames`);
    return webpBuffer;
  } catch (sharpErr) {
    console.log('[converter] sharp animated fallback to ffmpeg:', sharpErr.message);
    return convertVideoToAnimatedWebP(gifBuffer, maxDuration);
  }
}

/**
 * Pick compression profile tiers suited for the target clip duration so longer
 * stickers (up to 25s) fit cleanly under WhatsApp's 950 KB limit without
 * wasting time on guaranteed-oversized passes.
 */
function getAnimatedProfiles(clipDuration) {
  if (clipDuration <= 7) {
    return [
      { fps: 15, size: 512, q: 65, effort: 4 },
      { fps: 12, size: 400, q: 50, effort: 4 },
      { fps: 10, size: 320, q: 35, effort: 5 },
      { fps: 8,  size: 256, q: 25, effort: 5 },
      { fps: 6,  size: 224, q: 20, effort: 5 },
    ];
  }
  if (clipDuration <= 14) {
    return [
      { fps: 12, size: 400, q: 55, effort: 4 },
      { fps: 10, size: 360, q: 45, effort: 4 },
      { fps: 8,  size: 320, q: 35, effort: 4 },
      { fps: 7,  size: 256, q: 28, effort: 5 },
      { fps: 6,  size: 224, q: 20, effort: 5 },
    ];
  }
  return [
    { fps: 10, size: 360, q: 45, effort: 4 },
    { fps: 8,  size: 320, q: 35, effort: 4 },
    { fps: 7,  size: 256, q: 28, effort: 5 },
    { fps: 6,  size: 224, q: 22, effort: 5 },
    { fps: 5,  size: 192, q: 18, effort: 5 },
  ];
}

/**
 * Convert a video or MP4 GIF buffer to animated WebP with multi-tier compression.
 * Enforces:
 *   - Duration capped at maxDuration (6-15s default, up to 25s for audio stickers)
 *   - Target size: <= 950 KB (fits WhatsApp mobile limits)
 *   - Aspect ratio: letterboxed to 512x512 (or scaled square) transparent
 */
async function convertVideoToAnimatedWebP(videoBuffer, maxDuration = MAX_ANIM_DURATION_SECONDS) {
  const id        = randomUUID();
  const inputPath = join(tmpdir(), `wabot_in_${id}.mp4`);
  const outPath   = join(tmpdir(), `wabot_out_${id}.webp`);

  try {
    await writeFile(inputPath, videoBuffer);

    const duration = await getVideoDuration(inputPath);
    const clipDuration = duration > 0 ? Math.min(duration, maxDuration) : maxDuration;

    const profiles = getAnimatedProfiles(clipDuration);
    let lastWebpBuffer = null;

    for (let i = 0; i < profiles.length; i++) {
      const { fps, size, q, effort } = profiles[i];

      const vfFilter = [
        `fps=${fps}`,
        `scale=${size}:${size}:force_original_aspect_ratio=decrease`,
        `pad=${size}:${size}:(ow-iw)/2:(oh-ih)/2:color=0x00000000`,
        'format=rgba',
      ].join(',');

      await execFileAsync('ffmpeg', [
        '-y',
        '-t', String(clipDuration),
        '-i', inputPath,
        '-vf', vfFilter,
        '-vcodec', 'libwebp_anim',
        '-loop', '0',
        '-lossless', '0',
        '-compression_level', String(effort),
        '-q:v', String(q),
        '-an',
        outPath,
      ], { timeout: 60000 });

      const candidateBuffer = await readFile(outPath);
      lastWebpBuffer = candidateBuffer;

      console.log(`[converter] video→webp pass ${i + 1} (${clipDuration.toFixed(1)}s): ${candidateBuffer.length} bytes (fps=${fps}, size=${size}, q=${q})`);

      if (candidateBuffer.length <= MAX_STICKER_BYTES) {
        return candidateBuffer;
      }
    }

    // If still slightly over, apply final Sharp animated compress
    if (lastWebpBuffer && lastWebpBuffer.length > MAX_STICKER_BYTES) {
      return await compressAnimatedWebPWithSharp(lastWebpBuffer);
    }

    return lastWebpBuffer;
  } finally {
    await unlink(inputPath).catch(() => {});
    await unlink(outPath).catch(() => {});
  }
}
