import config from '../config.js';

const IMGFLIP_CAPTION_URL = 'https://api.imgflip.com/caption_image';
const REQUEST_TIMEOUT_MS = 15000;

export class ImgflipConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ImgflipConfigError';
  }
}

/**
 * Check whether Imgflip account credentials are configured.
 */
export function hasImgflipCredentials() {
  return Boolean(config.imgflipUsername && config.imgflipPassword);
}

/**
 * Generate a captioned meme image via Imgflip's /caption_image API
 * and download the rendered image buffer.
 *
 * @param {object} options
 * @param {string|number} options.templateId
 * @param {Array<{text: string, x?: number, y?: number, width?: number, height?: number, color?: string, outline_color?: string}>} options.boxes
 * @param {string} [options.font]
 * @param {number} [options.maxFontSize]
 * @returns {Promise<{buffer: Buffer, url: string, pageUrl?: string}>}
 */
export async function captionImgflipMeme({
  templateId,
  boxes,
  font = '',
  maxFontSize,
} = {}) {
  const username = config.imgflipUsername?.trim();
  const password = config.imgflipPassword?.trim();

  if (!username || !password) {
    throw new ImgflipConfigError(
      'Imgflip credentials are not configured. Set IMGFLIP_USERNAME and IMGFLIP_PASSWORD in .env (free account at https://imgflip.com/signup).'
    );
  }

  if (!templateId) {
    throw new Error('Imgflip templateId is required.');
  }

  if (!Array.isArray(boxes) || boxes.length === 0) {
    throw new Error('At least one text box is required.');
  }

  const params = new URLSearchParams();
  params.append('template_id', String(templateId));
  params.append('username', username);
  params.append('password', password);

  if (font) {
    params.append('font', font);
  }
  if (Number.isFinite(maxFontSize) && maxFontSize > 0) {
    params.append('max_font_size', String(maxFontSize));
  }

  boxes.forEach((box, index) => {
    params.append(`boxes[${index}][text]`, String(box?.text ?? ''));
    for (const key of ['x', 'y', 'width', 'height', 'color', 'outline_color']) {
      if (box?.[key] !== undefined && box[key] !== '') {
        params.append(`boxes[${index}][${key}]`, String(box[key]));
      }
    }
  });

  const res = await fetch(IMGFLIP_CAPTION_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Accept': 'application/json',
      'User-Agent': 'prawmathean/2.0',
    },
    body: params.toString(),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  let payload;
  try {
    payload = await res.json();
  } catch {
    throw new Error(`Imgflip API returned invalid JSON (HTTP ${res.status})`);
  }

  if (!res.ok || !payload?.success || !payload?.data?.url) {
    const reason = payload?.error_message || `HTTP ${res.status}`;
    throw new Error(`Imgflip API error: ${reason}`);
  }

  const imgRes = await fetch(payload.data.url, {
    headers: { 'User-Agent': 'prawmathean/2.0' },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (!imgRes.ok) {
    throw new Error(`Failed to download Imgflip image (HTTP ${imgRes.status})`);
  }

  const arrayBuf = await imgRes.arrayBuffer();
  return {
    buffer: Buffer.from(arrayBuf),
    url: payload.data.url,
    pageUrl: payload.data.page_url,
  };
}
