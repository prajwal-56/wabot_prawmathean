/**
 * utils/imageSearch.js
 * Web image search modeled after raganork-md (`plugins/utils/gis.js`).
 *
 * Uses Bing Images async HTML endpoint as primary source, with DuckDuckGo
 * Images JSON endpoint as fallback (zero API keys required).
 */

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';

const HTML_ENTITIES = {
  quot: '"',
  amp: '&',
  lt: '<',
  gt: '>',
  '#39': "'",
};

const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB safety cap per image

async function fetchText(url, headers = {}, timeoutMs = 20000) {
  const res = await fetch(url, {
    headers,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

function isSafePublicHttpUrl(raw) {
  try {
    const parsed = new URL(raw);
    if (!['http:', 'https:'].includes(parsed.protocol)) return false;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '0.0.0.0' ||
      host === '::1' ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
      host.endsWith('.local')
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Checks magic bytes to ensure the downloaded buffer is a real JPEG or PNG image
 * (filters out HTML error pages, WebP/SVG mismatches, and empty responses).
 */
export function detectImageMime(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
    buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a
  ) {
    return 'image/png';
  }
  return null;
}

/** Primary provider: Bing Images async endpoint */
async function bingImageSearch(query, headers) {
  const params = new URLSearchParams({
    mmasync: '1',
    count: '35',
    q: query,
  });
  const html = await fetchText(`https://www.bing.com/images/async?${params}`, headers);
  const urls = [];

  for (const [, attr] of html.matchAll(/\sm="(\{[^"]*\})"/g)) {
    try {
      const json = attr.replace(/&(quot|amp|lt|gt|#39);/g, (_, e) => HTML_ENTITIES[e]);
      const { murl } = JSON.parse(json);
      if (typeof murl === 'string' && isSafePublicHttpUrl(murl)) {
        urls.push(murl);
      }
    } catch {
      // skip malformed metadata entry
    }
  }
  return urls;
}

/** Fallback provider: DuckDuckGo Images JSON endpoint */
async function duckImageSearch(query, headers) {
  const page = await fetchText(
    `https://duckduckgo.com/?${new URLSearchParams({ q: query, iax: 'images', ia: 'images' })}`,
    headers
  );
  const vqd = page.match(/vqd=["']?([\d-]+)/)?.[1];
  if (!vqd) throw new Error('missing DuckDuckGo vqd token');

  const params = new URLSearchParams({
    l: 'us-en',
    o: 'json',
    q: query,
    vqd,
    p: '1',
  });
  const body = await fetchText(`https://duckduckgo.com/i.js?${params}`, {
    ...headers,
    Referer: 'https://duckduckgo.com/',
  });
  const parsed = JSON.parse(body);
  const results = Array.isArray(parsed?.results) ? parsed.results : [];
  return results
    .map(r => r?.image)
    .filter(u => typeof u === 'string' && isSafePublicHttpUrl(u));
}

/**
 * Search the web for image URLs.
 * @param {string} searchTerm
 * @param {number} [limit=15]
 * @returns {Promise<string[]>}
 */
export async function searchImages(searchTerm, limit = 15) {
  if (!searchTerm || typeof searchTerm !== 'string') return [];
  const trimmed = searchTerm.trim();
  if (!trimmed) return [];

  const headers = {
    'User-Agent': USER_AGENT,
    'Accept-Language': 'en-US,en;q=0.9',
  };

  let urls = [];
  try {
    urls = await bingImageSearch(trimmed, headers);
  } catch (err) {
    console.warn('[img] Bing image search failed:', err.message);
  }

  if (urls.length === 0) {
    try {
      urls = await duckImageSearch(trimmed, headers);
    } catch (err) {
      console.warn('[img] DuckDuckGo image search failed:', err.message);
    }
  }

  return [...new Set(urls)].slice(0, Math.max(1, limit));
}

/**
 * Download an image URL and verify its JPEG/PNG magic bytes and size limit.
 * @returns {Promise<{ buffer: Buffer, mimetype: string }>}
 */
export async function fetchVerifiedImage(url, timeoutMs = 15000) {
  if (!isSafePublicHttpUrl(url)) throw new Error('blocked URL');

  const res = await fetch(url, {
    redirect: 'follow',
    headers: { 'User-Agent': USER_AGENT },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);

  const contentLength = Number(res.headers.get('content-length') || 0);
  if (contentLength > MAX_IMAGE_BYTES) throw new Error('image exceeds size limit');

  const buffer = Buffer.from(await res.arrayBuffer());
  if (buffer.length === 0 || buffer.length > MAX_IMAGE_BYTES) {
    throw new Error('image size out of bounds');
  }

  const mimetype = detectImageMime(buffer);
  if (!mimetype) throw new Error('not a JPEG/PNG image');

  return { buffer, mimetype };
}
