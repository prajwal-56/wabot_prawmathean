/**
 * utils/downloader.js
 * Multi-platform media downloader modeled after raganork-md's autodl/social architecture.
 *
 * Uses:
 *   1. yt-dlp (resolved from YT_DLP_BIN, .venv/bin/yt-dlp, ~/.local/bin/yt-dlp, or PATH)
 *      for YouTube, Instagram, TikTok, Facebook, Pinterest, X/Twitter, Reddit video,
 *      Threads, SoundCloud, and other yt-dlp supported sites.
 *   2. Direct public Reddit JSON API fallback/handler for Reddit static images, GIFs,
 *      multi-image galleries, crossposts, and video fallback.
 *
 * Anti-rate-limit strategy:
 *   - Cookie lookup (cookies_<platform>.txt -> cookies.txt -> browser cookies)
 *     with automatic anonymous fallback if browser cookie extraction fails.
 *   - Serial FIFO queue so concurrent downloads don't stampede rate-limited hosts.
 *   - WhatsApp-friendly H.264/MP4 format selection for inline playback.
 */

import fs from 'fs';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { readFile, writeFile, unlink, readdir, access, stat } from 'fs/promises';
import { join, resolve, extname } from 'path';
import { tmpdir, homedir } from 'os';
import { randomUUID } from 'crypto';
import { fileURLToPath } from 'url';
import config from '../config.js';

const execFileAsync = promisify(execFile);

const PROJECT_ROOT = resolve(fileURLToPath(import.meta.url), '..', '..');
const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const REDDIT_UA = 'prawmathean-wabot/2.0 (media downloader)';

export const INLINE_VIDEO_LIMIT_MB = 60;
export const MAX_GALLERY_ITEMS = 10;

// ── Supported platforms ────────────────────────────────────────────────────────

export const PLATFORM_META = {
  instagram:  { label: 'Instagram', emoji: '📸' },
  reddit:     { label: 'Reddit',    emoji: '🤖' },
  youtube:    { label: 'YouTube',   emoji: '▶️' },
  tiktok:     { label: 'TikTok',    emoji: '🎵' },
  facebook:   { label: 'Facebook',  emoji: '📘' },
  pinterest:  { label: 'Pinterest', emoji: '📌' },
  twitter:    { label: 'X/Twitter', emoji: '🐦' },
  threads:    { label: 'Threads',   emoji: '🧵' },
  soundcloud: { label: 'SoundCloud', emoji: '🎧' },
  other:      { label: 'Media',     emoji: '⬇️' },
};

export const URL_PATTERNS = {
  instagram:
    /^https?:\/\/(?:www\.|m\.)?(?:instagram\.com|instagr\.am)\/(?:p\/[A-Za-z0-9_-]+\/?|share\/(?:(?:p|reel|tv)\/)?[A-Za-z0-9_-]+\/?|reels?\/audio\/\d+\/?|reels?\/[A-Za-z0-9_-]+\/?|tv\/[A-Za-z0-9_-]+\/?|stories\/[A-Za-z0-9_.-]+\/\d+\/?)(?:[?#].*)?$/i,
  reddit:
    /^https?:\/\/(?:(?:www|old|new|np|m)\.)?(?:reddit\.com\/(?:r\/[A-Za-z0-9_]+\/(?:comments\/[A-Za-z0-9]+|s\/[A-Za-z0-9]+)|comments\/[A-Za-z0-9]+|gallery\/[A-Za-z0-9]+)|redd\.it\/[A-Za-z0-9]+|v\.redd\.it\/[A-Za-z0-9]+|i\.redd\.it\/[A-Za-z0-9_.-]+)(?:[/?#].*)?$/i,
  youtube:
    /^https?:\/\/(?:www\.|m\.|music\.)?(?:youtube\.com\/(?:watch\?.*v=[A-Za-z0-9_-]{11}|shorts\/[A-Za-z0-9_-]+|live\/[A-Za-z0-9_-]+|embed\/[A-Za-z0-9_-]+)|youtu\.be\/[A-Za-z0-9_-]{11})(?:[/?#&].*)?$/i,
  tiktok:
    /^https?:\/\/(?:www\.|m\.)?(?:tiktok\.com\/(?:@?[A-Za-z0-9_.-]+\/(?:video|photo)\/\d+|t\/[A-Za-z0-9_-]+)|(?:vm|vt|v)\.tiktok\.com\/[A-Za-z0-9_-]+\/?)(?:[/?#].*)?$/i,
  facebook:
    /^https?:\/\/(?:www\.|m\.|web\.)?(?:fb\.watch\/[A-Za-z0-9_-]+\/?|facebook\.com\/(?:watch(?:\/?|\?v=)|share\/[A-Za-z0-9_/-]+|reel\/\d+|.*\/videos?\/\d+|video\.php\?v=\d+|.*\/posts\/[A-Za-z0-9]+)(?:.*)?)$/i,
  pinterest:
    /^https?:\/\/(?:www\.|[a-z]{2}\.)?(?:pinterest\.[a-z.]+\/pin\/[A-Za-z0-9_-]+\/?|pin\.it\/[A-Za-z0-9_-]+\/?)(?:[/?#].*)?$/i,
  twitter:
    /^https?:\/\/(?:www\.|mobile\.)?(?:(?:twitter|x|vxtwitter|fxtwitter|fixvx|fixupx)\.com\/[A-Za-z0-9_]+\/status\/\d+|t\.co\/[A-Za-z0-9]+)(?:[/?#].*)?$/i,
  threads:
    /^https?:\/\/(?:www\.)?threads\.(?:net|com)\/@[A-Za-z0-9_.]+\/post\/[A-Za-z0-9_-]+(?:[/?#].*)?$/i,
  soundcloud:
    /^https?:\/\/(?:www\.|m\.|on\.)?soundcloud\.com\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)?(?:[/?#].*)?$/i,
};

// ── URL extraction & detection ─────────────────────────────────────────────────

export function extractUrls(text = '') {
  if (!text) return [];
  const matches = String(text).match(/https?:\/\/\S+/gi);
  if (!matches) return [];
  const cleaned = matches.map(u => u.replace(/[)\]\.,!?>"'`]+$/, ''));
  return [...new Set(cleaned)];
}

export function detectPlatform(rawUrl = '') {
  const url = String(rawUrl).trim();
  for (const [platform, re] of Object.entries(URL_PATTERNS)) {
    if (re.test(url)) return platform;
  }
  return null;
}

export function normalizeUrl(raw = '') {
  const trimmed = String(raw).trim();
  if (!trimmed) return null;
  try {
    const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const parsed = new URL(candidate);
    if (!['http:', 'https:'].includes(parsed.protocol)) return null;
    // Block obvious local / private targets for safety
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
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

export function groupUrlsByPlatform(text = '') {
  const groups = {};
  for (const url of extractUrls(text)) {
    const platform = detectPlatform(url);
    if (!platform) continue;
    (groups[platform] ||= []).push(url);
  }
  return groups;
}

function getMaxBytes() {
  const mb = Number(config.downloadMaxMb) || 100;
  return Math.max(5, mb) * 1024 * 1024;
}

function getMaxMb() {
  return Math.max(5, Number(config.downloadMaxMb) || 100);
}

// ── Binary & cookie resolution ─────────────────────────────────────────────────

let cachedYtDlpBin = null;

/**
 * Resolve the yt-dlp executable path (same convention as utils/tts.js).
 */
export async function resolveYtDlpBin() {
  if (cachedYtDlpBin && (cachedYtDlpBin === 'yt-dlp' || fs.existsSync(cachedYtDlpBin))) {
    return cachedYtDlpBin;
  }

  const candidates = [
    config.ytDlpBin,
    process.env.YT_DLP_BIN,
    join(PROJECT_ROOT, '.venv', 'bin', 'yt-dlp'),
    join(homedir(), '.local', 'bin', 'yt-dlp'),
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      cachedYtDlpBin = candidate;
      return cachedYtDlpBin;
    }
  }

  try {
    const { stdout } = await execFileAsync('which', ['yt-dlp']);
    const resolved = stdout.trim();
    if (resolved) {
      cachedYtDlpBin = resolved;
      return cachedYtDlpBin;
    }
  } catch {
    // not on PATH
  }

  const err = new Error(
    'yt-dlp is not installed. Run `.venv/bin/pip install yt-dlp` (or install yt-dlp globally).'
  );
  err.code = 'YT_DLP_MISSING';
  throw err;
}

const _cookieCache = new Map();

async function getCookieArgs(platform = 'other') {
  if (_cookieCache.has(platform)) return _cookieCache.get(platform);

  // 1. Platform-specific cookie file (e.g. cookies_instagram.txt)
  const platformCookieFile = join(PROJECT_ROOT, `cookies_${platform}.txt`);
  try {
    await access(platformCookieFile);
    const args = ['--cookies', platformCookieFile];
    _cookieCache.set(platform, args);
    return args;
  } catch { /* not found */ }

  // 2. General cookies.txt in project root
  const cookieFile = join(PROJECT_ROOT, 'cookies.txt');
  try {
    await access(cookieFile);
    const args = ['--cookies', cookieFile];
    _cookieCache.set(platform, args);
    return args;
  } catch { /* not found */ }

  // 3. Auto-detect installed browser cookies (mainly helpful for Instagram/YouTube/X)
  if (['instagram', 'youtube', 'twitter', 'facebook', 'tiktok'].includes(platform)) {
    const home = process.env.HOME || homedir();
    const browserCookiePaths = [
      { name: 'brave',    path: `${home}/.config/BraveSoftware/Brave-Browser/Default/Cookies` },
      { name: 'chrome',   path: `${home}/.config/google-chrome/Default/Cookies` },
      { name: 'chromium', path: `${home}/.config/chromium/Default/Cookies` },
      { name: 'firefox',  path: `${home}/.mozilla/firefox` },
    ];
    for (const { name, path: cookiePath } of browserCookiePaths) {
      try {
        await access(cookiePath);
        const args = ['--cookies-from-browser', name];
        _cookieCache.set(platform, args);
        return args;
      } catch { /* not found */ }
    }
  }

  _cookieCache.set(platform, []);
  return [];
}

// ── Serial download queue ──────────────────────────────────────────────────────

let _queueRunning = false;
const _queue = [];

function enqueue(fn) {
  return new Promise((resolveFn, rejectFn) => {
    _queue.push({ fn, resolve: resolveFn, reject: rejectFn });
    processQueue();
  });
}

function processQueue() {
  if (_queueRunning || _queue.length === 0) return;
  _queueRunning = true;
  const { fn, resolve: resolveFn, reject: rejectFn } = _queue.shift();
  fn()
    .then(resolveFn, rejectFn)
    .finally(() => {
      _queueRunning = false;
      processQueue();
    });
}

// ── General helpers ────────────────────────────────────────────────────────────

async function cleanupFiles(...paths) {
  for (const p of paths) {
    if (!p) continue;
    try { await unlink(p); } catch { /* ignore */ }
  }
}

function guessMimeAndType(filePath, declaredMime = '') {
  const ext = extname(filePath).toLowerCase().replace('.', '');
  const mime = declaredMime.toLowerCase();

  if (mime.startsWith('image/') && !mime.includes('gif')) {
    return { type: 'image', mimetype: mime, ext: ext || 'jpg' };
  }
  if (mime.startsWith('audio/')) {
    return { type: 'audio', mimetype: mime, ext: ext || 'mp3' };
  }
  if (mime.startsWith('video/')) {
    return { type: 'video', mimetype: 'video/mp4', ext: ext || 'mp4' };
  }

  if (['jpg', 'jpeg', 'png', 'webp', 'heic'].includes(ext)) {
    const map = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', heic: 'image/heic' };
    return { type: 'image', mimetype: map[ext] || 'image/jpeg', ext };
  }
  if (['mp3', 'm4a', 'opus', 'ogg', 'wav', 'aac', 'flac'].includes(ext)) {
    const map = {
      mp3: 'audio/mpeg',
      m4a: 'audio/mp4',
      opus: 'audio/ogg; codecs=opus',
      ogg: 'audio/ogg',
      wav: 'audio/wav',
      aac: 'audio/aac',
      flac: 'audio/flac',
    };
    return { type: 'audio', mimetype: map[ext] || 'audio/mpeg', ext };
  }
  if (['mp4', 'mkv', 'webm', 'mov', 'gif'].includes(ext)) {
    return { type: 'video', mimetype: ext === 'gif' ? 'image/gif' : 'video/mp4', ext };
  }
  return { type: 'video', mimetype: 'video/mp4', ext: ext || 'mp4' };
}

function decodeHtmlEntities(str = '') {
  return String(str)
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function safeFileName(title = 'media', ext = 'mp4') {
  const base = String(title)
    .replace(/[^\w\s.-]+/g, '')
    .trim()
    .replace(/\s+/g, '_')
    .slice(0, 60) || 'media';
  return `${base}.${ext}`;
}

async function resolveRedirect(url, { userAgent = DEFAULT_UA, timeoutMs = 10000 } = {}) {
  try {
    const res = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      headers: { 'User-Agent': userAgent },
      signal: AbortSignal.timeout(timeoutMs),
    });
    const finalUrl = res.url || url;
    res.body?.cancel?.().catch?.(() => {});
    return finalUrl;
  } catch {
    return url;
  }
}

async function downloadDirectToFile(mediaUrl, prefix = 'dl', headers = {}) {
  const maxBytes = getMaxBytes();
  const res = await fetch(mediaUrl, {
    redirect: 'follow',
    headers: { 'User-Agent': DEFAULT_UA, ...headers },
    signal: AbortSignal.timeout(60000),
  });

  if (!res.ok) {
    throw new Error(`HTTP ${res.status} fetching media`);
  }

  const contentLength = Number(res.headers.get('content-length') || 0);
  if (contentLength > maxBytes) {
    const err = new Error(`File exceeds ${getMaxMb()} MB limit`);
    err.code = 'FILE_TOO_LARGE';
    throw err;
  }

  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length === 0) throw new Error('Downloaded file is empty');
  if (buf.length > maxBytes) {
    const err = new Error(`File exceeds ${getMaxMb()} MB limit`);
    err.code = 'FILE_TOO_LARGE';
    throw err;
  }

  const contentType = res.headers.get('content-type') || '';
  const urlPath = new URL(res.url || mediaUrl).pathname;
  let ext = extname(urlPath).toLowerCase().replace('.', '');
  if (!ext || ext.length > 5) {
    if (contentType.includes('png')) ext = 'png';
    else if (contentType.includes('webp')) ext = 'webp';
    else if (contentType.includes('gif')) ext = 'gif';
    else if (contentType.includes('mp4')) ext = 'mp4';
    else if (contentType.includes('mpeg')) ext = 'mp3';
    else ext = 'jpg';
  }

  const filePath = join(tmpdir(), `${prefix}_${randomUUID()}.${ext}`);
  await writeFile(filePath, buf);

  // Convert Reddit/web GIFs to MP4 so WhatsApp plays them cleanly inline
  if (ext === 'gif') {
    const mp4Path = join(tmpdir(), `${prefix}_${randomUUID()}.mp4`);
    try {
      await execFileAsync('ffmpeg', [
        '-y',
        '-i', filePath,
        '-movflags', '+faststart',
        '-pix_fmt', 'yuv420p',
        '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2',
        '-c:v', 'libx264',
        '-crf', '26',
        mp4Path,
      ], { timeout: 45000 });
      await cleanupFiles(filePath);
      return { filePath: mp4Path, type: 'video', mimetype: 'video/mp4', ext: 'mp4', gifPlayback: true };
    } catch {
      await cleanupFiles(mp4Path);
    }
  }

  const guessed = guessMimeAndType(filePath, contentType);
  return { filePath, ...guessed };
}

// ── yt-dlp engine ──────────────────────────────────────────────────────────────

async function runYtDlp(args, { timeout = 180_000 } = {}) {
  const bin = await resolveYtDlpBin();
  return execFileAsync(bin, args, {
    timeout,
    maxBuffer: 4 * 1024 * 1024,
  });
}

function buildYtDlpArgs({ url, outTpl, audioOnly, cookies, maxMb }) {
  const args = [
    '--no-playlist',
    '--no-warnings',
    '--write-info-json',
    '--max-filesize', `${maxMb}m`,
    '-o', outTpl,
  ];

  if (audioOnly) {
    args.push('-x', '--audio-format', 'mp3', '--audio-quality', '0');
  } else {
    // Prefer WhatsApp-compatible H.264/AAC MP4 up to 720p, with graceful fallback
    args.push(
      '-f',
      'bestvideo[vcodec^=avc1][height<=720]+bestaudio[acodec^=mp4a]/bestvideo[ext=mp4][height<=720]+bestaudio[ext=m4a]/best[ext=mp4][height<=720]/bestvideo[height<=720]+bestaudio/best',
      '--merge-output-format', 'mp4'
    );
  }

  if (cookies && cookies.length > 0) {
    args.push(...cookies);
  }

  args.push(url);
  return args;
}

async function downloadWithYtDlp(cleanUrl, { platform = 'other', audioOnly = false } = {}) {
  const workDir = tmpdir();
  const fileId = `dl_${platform}_${randomUUID()}`;
  const outTpl = join(workDir, `${fileId}.%(ext)s`);
  const maxMb = getMaxMb();
  const cookies = await getCookieArgs(platform);

  const attempt = (cookieArgs) =>
    runYtDlp(
      buildYtDlpArgs({ url: cleanUrl, outTpl, audioOnly, cookies: cookieArgs, maxMb })
    );

  try {
    await attempt(cookies);
  } catch (err) {
    // Retry anonymously if browser cookie extraction fails (e.g. keyring locked / DB busy)
    const msg = `${err.message || ''}\n${err.stderr || ''}`;
    const isCookieError =
      cookies.length > 0 &&
      cookies.includes('--cookies-from-browser') &&
      /cookie|decrypt|keyring|secret|permission|database|locked|could not copy/i.test(msg);

    if (isCookieError) {
      console.warn(`[downloader] Browser cookie read failed for ${platform}, retrying anonymous`);
      await attempt([]);
    } else {
      throw err;
    }
  }

  const entries = await readdir(workDir);
  const infoFiles = entries.filter(f => f.startsWith(fileId) && f.endsWith('.info.json'));
  const mediaFiles = entries
    .filter(f => f.startsWith(fileId) && !f.endsWith('.info.json') && !f.endsWith('.part') && !f.endsWith('.ytdl'))
    .sort();

  if (mediaFiles.length === 0) {
    await cleanupFiles(...infoFiles.map(f => join(workDir, f)));
    const err = new Error('yt-dlp produced no output file (file may exceed size limit or contain no downloadable media)');
    err.code = 'NO_MEDIA';
    throw err;
  }

  let title = '';
  let uploader = PLATFORM_META[platform]?.label || 'Media';
  let infoIsVideo = null;
  if (infoFiles.length > 0) {
    try {
      const info = JSON.parse(await readFile(join(workDir, infoFiles[0]), 'utf8'));
      title = info.title || '';
      uploader = info.uploader || info.channel || info.creator || uploader;
      if (info.vcodec) infoIsVideo = info.vcodec !== 'none';
    } catch { /* fallback to ext */ }
    await cleanupFiles(...infoFiles.map(f => join(workDir, f)));
  }

  const items = [];
  for (const mediaName of mediaFiles.slice(0, MAX_GALLERY_ITEMS)) {
    const filePath = join(workDir, mediaName);
    const fileStat = await stat(filePath);
    if (fileStat.size > getMaxBytes()) {
      await cleanupFiles(filePath);
      continue;
    }

    const guessed = guessMimeAndType(filePath);
    let type = guessed.type;
    let mimetype = guessed.mimetype;
    if (audioOnly) {
      type = 'audio';
      mimetype = guessed.type === 'audio' ? guessed.mimetype : 'audio/mpeg';
    } else if (infoIsVideo === true && mediaFiles.length === 1) {
      type = 'video';
      mimetype = 'video/mp4';
    }

    items.push({
      filePath,
      type,
      mimetype,
      ext: guessed.ext,
      fileName: safeFileName(title || uploader, guessed.ext),
    });
  }

  if (items.length === 0) {
    const err = new Error(`File exceeds ${maxMb} MB limit`);
    err.code = 'FILE_TOO_LARGE';
    throw err;
  }

  return {
    platform,
    url: cleanUrl,
    title,
    uploader,
    items,
    cleanup: () => cleanupFiles(...items.map(i => i.filePath)),
  };
}

// ── Reddit downloader (JSON API + yt-dlp hybrid) ───────────────────────────────

function extractRedditPost(jsonData) {
  const listing = Array.isArray(jsonData) ? jsonData[0] : jsonData;
  const rawPost = listing?.data?.children?.[0]?.data;
  if (!rawPost) return null;
  // Crossposts hold their actual media inside crosspost_parent_list[0]
  if (Array.isArray(rawPost.crosspost_parent_list) && rawPost.crosspost_parent_list.length > 0) {
    return {
      ...rawPost.crosspost_parent_list[0],
      _outerTitle: rawPost.title,
      _outerSubreddit: rawPost.subreddit_name_prefixed,
    };
  }
  return rawPost;
}

function getRedditGalleryUrls(post) {
  if (!post?.media_metadata) return [];
  const orderedIds = Array.isArray(post.gallery_data?.items)
    ? post.gallery_data.items.map(i => i.media_id)
    : Object.keys(post.media_metadata);

  const urls = [];
  for (const id of orderedIds) {
    const meta = post.media_metadata[id];
    if (!meta || meta.status !== 'valid') continue;
    const candidate = meta.s?.mp4 || meta.s?.gif || meta.s?.u;
    if (candidate) urls.push(decodeHtmlEntities(candidate));
  }
  return urls.slice(0, MAX_GALLERY_ITEMS);
}

async function muxRedditVideoAndAudio(videoUrl, audioUrl) {
  const videoRes = await downloadDirectToFile(videoUrl, 'rd_vid', { Referer: 'https://www.reddit.com/' });
  if (!audioUrl) return videoRes;

  const outPath = join(tmpdir(), `rd_mux_${randomUUID()}.mp4`);
  let audioPath = null;
  try {
    const audioRes = await fetch(audioUrl, {
      headers: { 'User-Agent': REDDIT_UA, Referer: 'https://www.reddit.com/' },
      signal: AbortSignal.timeout(30000),
    });
    if (!audioRes.ok) return videoRes;
    const audioBuf = Buffer.from(await audioRes.arrayBuffer());
    if (audioBuf.length === 0) return videoRes;
    audioPath = join(tmpdir(), `rd_aud_${randomUUID()}.mp4`);
    await writeFile(audioPath, audioBuf);

    await execFileAsync('ffmpeg', [
      '-y',
      '-i', videoRes.filePath,
      '-i', audioPath,
      '-c:v', 'copy',
      '-c:a', 'aac',
      '-shortest',
      '-movflags', '+faststart',
      outPath,
    ], { timeout: 60000 });

    await cleanupFiles(videoRes.filePath, audioPath);
    return { filePath: outPath, type: 'video', mimetype: 'video/mp4', ext: 'mp4' };
  } catch {
    await cleanupFiles(audioPath, outPath);
    return videoRes;
  }
}

async function fetchRedditJson(postUrl) {
  const parsed = new URL(postUrl);
  // Strip trailing slash and query, append .json
  const pathClean = parsed.pathname.replace(/\/+$/, '');
  const jsonUrl = `https://www.reddit.com${pathClean}.json?raw_json=1`;

  const res = await fetch(jsonUrl, {
    headers: {
      'User-Agent': REDDIT_UA,
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`Reddit JSON HTTP ${res.status}`);
  return res.json();
}

async function resolveRedditUrl(rawUrl) {
  const parsed = new URL(rawUrl);
  const host = parsed.hostname.toLowerCase();

  if (host === 'redd.it' || /\/r\/[^/]+\/s\//.test(parsed.pathname)) {
    return resolveRedirect(rawUrl, { userAgent: REDDIT_UA });
  }
  return rawUrl;
}

async function downloadReddit(rawUrl, { audioOnly = false } = {}) {
  // Direct i.redd.it image/gif URL
  if (/^https?:\/\/i\.redd\.it\//i.test(rawUrl)) {
    const file = await downloadDirectToFile(rawUrl, 'reddit', { Referer: 'https://www.reddit.com/' });
    return {
      platform: 'reddit',
      url: rawUrl,
      title: '',
      uploader: 'Reddit',
      items: [{ ...file, fileName: safeFileName('reddit', file.ext) }],
      cleanup: () => cleanupFiles(file.filePath),
    };
  }

  let resolvedUrl = await resolveRedditUrl(rawUrl);

  // Direct v.redd.it URL — go straight to yt-dlp
  if (/^https?:\/\/v\.redd\.it\//i.test(resolvedUrl)) {
    return downloadWithYtDlp(resolvedUrl, { platform: 'reddit', audioOnly });
  }

  // Handle /gallery/<id> URLs by mapping to /comments/<id> for JSON API
  const galleryMatch = resolvedUrl.match(/reddit\.com\/gallery\/([A-Za-z0-9]+)/i);
  if (galleryMatch) {
    resolvedUrl = `https://www.reddit.com/comments/${galleryMatch[1]}`;
  }

  // Try Reddit JSON API first so images, galleries, and crossposts all work cleanly
  let post = null;
  try {
    const jsonData = await fetchRedditJson(resolvedUrl);
    post = extractRedditPost(jsonData);
  } catch (err) {
    console.warn('[downloader] Reddit JSON fetch failed, falling back to yt-dlp:', err.message);
  }

  if (post) {
    const title = post._outerTitle || post.title || '';
    const uploader = post._outerSubreddit || post.subreddit_name_prefixed || (post.author ? `u/${post.author}` : 'Reddit');

    // 1. Multi-image/video gallery post
    if (post.is_gallery || post.media_metadata) {
      const urls = getRedditGalleryUrls(post);
      if (urls.length > 0 && !audioOnly) {
        const items = [];
        try {
          for (const mediaUrl of urls) {
            const file = await downloadDirectToFile(mediaUrl, 'reddit', { Referer: 'https://www.reddit.com/' });
            items.push({ ...file, fileName: safeFileName(title || 'reddit', file.ext) });
          }
        } catch (err) {
          await cleanupFiles(...items.map(i => i.filePath));
          throw err;
        }
        return {
          platform: 'reddit',
          url: resolvedUrl,
          title,
          uploader,
          items,
          cleanup: () => cleanupFiles(...items.map(i => i.filePath)),
        };
      }
    }

    // 2. Reddit-hosted video (v.redd.it)
    const redditVideo =
      post.secure_media?.reddit_video ||
      post.media?.reddit_video ||
      post.preview?.reddit_video_preview;

    if (redditVideo?.fallback_url) {
      const targetVideoUrl = post.url_overridden_by_dest || resolvedUrl;
      try {
        const result = await downloadWithYtDlp(targetVideoUrl, { platform: 'reddit', audioOnly });
        return {
          ...result,
          title: result.title || title,
          uploader: result.uploader !== 'Reddit' ? result.uploader : uploader,
        };
      } catch (ytdlpErr) {
        if (audioOnly) throw ytdlpErr;
        console.warn('[downloader] yt-dlp failed on Reddit video, trying JSON fallback:', ytdlpErr.message);
        const fallbackUrl = decodeHtmlEntities(redditVideo.fallback_url);
        const audioCandidates = fallbackUrl.includes('DASH_')
          ? [
              fallbackUrl.replace(/DASH_\d+\.mp4/i, 'DASH_AUDIO_128.mp4'),
              fallbackUrl.replace(/DASH_\d+\.mp4/i, 'DASH_AUDIO_64.mp4'),
              fallbackUrl.replace(/DASH_\d+\.mp4/i, 'DASH_audio.mp4'),
            ]
          : [];

        let file = null;
        if (!redditVideo.is_gif && audioCandidates.length > 0) {
          for (const audioUrl of audioCandidates) {
            try {
              const probe = await fetch(audioUrl, {
                method: 'HEAD',
                headers: { 'User-Agent': REDDIT_UA, Referer: 'https://www.reddit.com/' },
                signal: AbortSignal.timeout(8000),
              });
              if (probe.ok) {
                file = await muxRedditVideoAndAudio(fallbackUrl, audioUrl);
                break;
              }
            } catch { /* try next candidate */ }
          }
        }
        if (!file) {
          file = await downloadDirectToFile(fallbackUrl, 'reddit', { Referer: 'https://www.reddit.com/' });
        }
        return {
          platform: 'reddit',
          url: resolvedUrl,
          title,
          uploader,
          items: [{
            ...file,
            gifPlayback: Boolean(redditVideo.is_gif),
            fileName: safeFileName(title || 'reddit', file.ext),
          }],
          cleanup: () => cleanupFiles(file.filePath),
        };
      }
    }

    // 3. Direct image / GIF post
    const destUrl = decodeHtmlEntities(post.url_overridden_by_dest || post.url || '');
    if (destUrl && !audioOnly && /\.(jpg|jpeg|png|webp|gif)(\?|$)/i.test(destUrl)) {
      const file = await downloadDirectToFile(destUrl, 'reddit', { Referer: 'https://www.reddit.com/' });
      return {
        platform: 'reddit',
        url: resolvedUrl,
        title,
        uploader,
        items: [{ ...file, fileName: safeFileName(title || 'reddit', file.ext) }],
        cleanup: () => cleanupFiles(file.filePath),
      };
    }

    // 4. External media link inside Reddit post (e.g. YouTube, Streamable, TikTok)
    if (destUrl && destUrl !== resolvedUrl && !destUrl.includes('reddit.com/r/')) {
      const externalPlatform = detectPlatform(destUrl) || 'other';
      const result = await downloadWithYtDlp(destUrl, { platform: externalPlatform, audioOnly });
      return {
        ...result,
        platform: 'reddit',
        title: result.title || title,
        uploader: result.uploader || uploader,
      };
    }
  }

  // Final fallback: pass resolved URL to yt-dlp
  return downloadWithYtDlp(resolvedUrl, { platform: 'reddit', audioOnly });
}

// ── Public API ─────────────────────────────────────────────────────────────────

async function preprocessUrl(rawUrl, platform) {
  // Unwrap Instagram share links (raganork-md style)
  if (platform === 'instagram' && /\/share\//i.test(rawUrl)) {
    const resolved = await resolveRedirect(rawUrl);
    if (/instagram\.com/i.test(resolved)) return resolved;
  }
  // Normalize vxtwitter/fxtwitter to x.com for yt-dlp compatibility
  if (platform === 'twitter') {
    if (/^https?:\/\/t\.co\//i.test(rawUrl)) {
      rawUrl = await resolveRedirect(rawUrl);
    }
    return rawUrl.replace(/\/\/(?:www\.|mobile\.)?(?:vxtwitter|fxtwitter|fixvx|fixupx)\.com/i, '//x.com');
  }
  // Unwrap short links for TikTok / Pinterest / Facebook
  if (
    (platform === 'tiktok' && /(?:vm|vt|v)\.tiktok\.com|tiktok\.com\/t\//i.test(rawUrl)) ||
    (platform === 'pinterest' && /pin\.it\//i.test(rawUrl)) ||
    (platform === 'facebook' && /fb\.watch\/|facebook\.com\/share\//i.test(rawUrl))
  ) {
    return resolveRedirect(rawUrl);
  }
  return rawUrl;
}

/**
 * Download media from any supported URL (queued serially).
 *
 * @param {string} rawUrl
 * @param {{ audioOnly?: boolean, expectedPlatform?: string }} [options]
 */
export async function downloadMedia(rawUrl, options = {}) {
  const { audioOnly = false, expectedPlatform = null } = options;

  const cleanUrl = normalizeUrl(rawUrl);
  if (!cleanUrl) {
    const err = new Error('Invalid or unsupported URL.');
    err.code = 'INVALID_URL';
    throw err;
  }

  const detected = detectPlatform(cleanUrl) || 'other';
  if (expectedPlatform && detected !== expectedPlatform) {
    const meta = PLATFORM_META[expectedPlatform] || { label: expectedPlatform };
    const err = new Error(`That doesn't look like a valid ${meta.label} URL.`);
    err.code = 'WRONG_PLATFORM';
    throw err;
  }

  return enqueue(async () => {
    const targetUrl = await preprocessUrl(cleanUrl, detected);
    const platform = detectPlatform(targetUrl) || detected;

    if (platform === 'reddit') {
      return downloadReddit(targetUrl, { audioOnly });
    }
    return downloadWithYtDlp(targetUrl, { platform, audioOnly });
  });
}

/**
 * Convert an internal download error into a friendly WhatsApp message.
 */
export function formatMediaError(err, platform = 'other') {
  const label = PLATFORM_META[platform]?.label || 'this site';
  const msg = `${err?.message || ''}\n${err?.stderr || ''}`;

  if (err?.code === 'YT_DLP_MISSING') {
    return (
      '❌ *Downloader engine (`yt-dlp`) is not installed.*\n\n' +
      '_Fix on the host machine:_\n' +
      '`.venv/bin/pip install yt-dlp`'
    );
  }
  if (err?.code === 'FILE_TOO_LARGE' || /File is larger than max-filesize/i.test(msg)) {
    return `❌ Media is larger than the bot's ${getMaxMb()} MB download limit.`;
  }
  if (/rate.limit|empty.media|API.*not.*granting|login.required|sign in to confirm|HTTP Error 429/i.test(msg)) {
    return (
      `❌ ${label} blocked or rate-limited this request.\n\n` +
      `_Tip: Add a \`cookies.txt\` (or \`cookies_${platform}.txt\`) file to the bot folder to avoid rate limits or login checks._`
    );
  }
  if (/private|unavailable|removed|deleted|404|not found/i.test(msg)) {
    return (
      `❌ Could not download from ${label}.\n` +
      '_The post may be private, age-restricted, deleted, or unavailable._'
    );
  }
  if (err?.code === 'INVALID_URL' || err?.code === 'WRONG_PLATFORM') {
    return `❌ ${err.message}`;
  }
  return (
    `❌ Could not download media from ${label}.\n\n` +
    `_Possible reasons: private/deleted post, unsupported link format, or temporary block._`
  );
}
