import pino from 'pino';
import { convertToStaticWebP, convertToAnimatedWebP } from '../utils/converter.js';
import { addStickerMetadata } from '../utils/metadata.js';
import { trackStickerConversion } from '../utils/stats.js';
import { triggerStickerDonationNudge } from './groq.js';
import {
  detectMediaInfo,
  downloadMediaToBuffer,
  buildAudioMessageFromBuffer,
  sendAudioSticker,
  MAX_AUDIO_DURATION,
} from '../utils/audiosticker.js';

const logger = pino({ level: 'silent' });

// Global active sessions map: key = `${chatJid}:${senderJid}`
if (!globalThis.__audioStickerSessions) {
  globalThis.__audioStickerSessions = new Map();
}
const sessions = globalThis.__audioStickerSessions;

const SESSION_TIMEOUT_SECONDS = 60;
const DEFAULT_PACK = 'yo mama so fat';
const DEFAULT_AUTHOR = 'prawmathean';

function getSessionKey(msg, sock) {
  const chat = msg.key.remoteJid;
  const sender = msg.key.participant ?? (msg.key.fromMe ? sock?.user?.id : chat);
  return `${chat}:${sender}`;
}

function clearUserSession(key) {
  const existing = sessions.get(key);
  if (existing?.timer) {
    clearTimeout(existing.timer);
  }
  sessions.delete(key);
}

function isWebpAnimated(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) return false;
  if (buf.toString('ascii', 12, 16) === 'VP8X' && (buf[20] & 0x02) !== 0) return true;
  return buf.includes(Buffer.from('ANIM'));
}

async function convertVisualToWebpSticker(mediaBuffer, kind, packName, authorName) {
  const isVideo = kind === 'video';
  const rawWebp = isVideo
    ? await convertToAnimatedWebP(mediaBuffer, { maxDuration: MAX_AUDIO_DURATION })
    : await convertToStaticWebP(mediaBuffer);

  const isAnimated = isVideo || isWebpAnimated(rawWebp);
  const stickerBuffer = await addStickerMetadata(rawWebp, packName, authorName, isAnimated);
  return { stickerBuffer, isAnimated };
}

function startAudioStickerSession({ sock, msg, key, stickerBuffer, isAnimated, packName, authorName, commandName }) {
  clearUserSession(key);

  const jid = msg.key.remoteJid;
  const timer = setTimeout(async () => {
    if (sessions.has(key)) {
      sessions.delete(key);
      await sock.sendMessage(jid, {
        text: `⏰ *Audio sticker session expired.*\nTimed out after ${SESSION_TIMEOUT_SECONDS}s without audio. Send your media again to retry.`,
      }, { quoted: msg }).catch(() => {});
    }
  }, SESSION_TIMEOUT_SECONDS * 1000);

  sessions.set(key, {
    stickerBuffer,
    isAnimated,
    packName,
    authorName,
    expiresAt: Date.now() + SESSION_TIMEOUT_SECONDS * 1000,
    processing: false,
    timer,
  });

  return sock.sendMessage(jid, {
    text: [
      `🔊 *Audio Sticker Session Started!*`,
      `Your sticker is ready and waiting for audio.`,
      ``,
      `📋 *Pack:* ${packName} | *Author:* ${authorName}`,
      `⏱️ *Time Remaining:* ${SESSION_TIMEOUT_SECONDS}s`,
      `🎵 *Max Audio Length:* ${MAX_AUDIO_DURATION}s`,
      ``,
      `👉 *Next Step:*`,
      `• Send or reply with an *Audio / Voice Note / Video* to attach it!`,
      `• Or type \`.${commandName} cancel\` to cancel.`,
    ].join('\n'),
  }, { quoted: msg });
}

async function finalizeAudioSticker(sock, msg, key, stickerBuffer, isAnimated, audioBuffer, audioExt, audioSeconds) {
  const jid = msg.key.remoteJid;
  const audioMsg = await buildAudioMessageFromBuffer(sock, audioBuffer, audioExt, audioSeconds);

  await sendAudioSticker(sock, jid, stickerBuffer, isAnimated, audioMsg, msg);

  clearUserSession(key);
  await sock.sendMessage(jid, { react: { text: '✅', key: msg.key } }).catch(() => {});

  const sender = msg.key.participant ?? (msg.key.fromMe ? sock.user?.id : jid);
  trackStickerConversion(sender, msg.pushName);

  // Non-blocking random donation nudge (runs in background without delaying sticker)
  triggerStickerDonationNudge(sock, msg).catch((err) => {
    console.error('[audiosticker] Nudge error:', err);
  });
}

/**
 * Handle audio sticker command (.audiosticker, .asticker, .saudio)
 */
export async function handleAudioStickerCommand(sock, msg, args = []) {
  const jid = msg.key.remoteJid;
  const key = getSessionKey(msg, sock);
  const activeSession = sessions.get(key);

  const rawArgStr = args.join(' ').trim();

  // Cancel command
  if (/^(cancel|batal|stop)$/i.test(rawArgStr)) {
    if (!activeSession) {
      await sock.sendMessage(jid, { text: '⚠️ No active audio sticker session.' }, { quoted: msg });
      return;
    }
    clearUserSession(key);
    await sock.sendMessage(jid, { react: { text: '✅', key: msg.key } }).catch(() => {});
    await sock.sendMessage(jid, { text: '✅ Audio sticker session cancelled.' }, { quoted: msg });
    return;
  }

  // Parse pack & author
  let authorName = DEFAULT_AUTHOR;
  let packName = DEFAULT_PACK;

  if (rawArgStr.includes('|')) {
    const [p, a] = rawArgStr.split('|').map(s => s.trim());
    if (p) packName = p;
    if (a) authorName = a;
  } else if (args.length > 0) {
    authorName = args[0] || DEFAULT_AUTHOR;
    packName = args.slice(1).join(' ') || DEFAULT_PACK;
  }

  const ownInfo = detectMediaInfo(msg);
  const quoted = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage
    ? {
        key: {
          remoteJid: jid,
          id: msg.message.extendedTextMessage.contextInfo.stanzaId,
          fromMe: msg.message.extendedTextMessage.contextInfo.participant === sock.user?.id,
          participant: msg.message.extendedTextMessage.contextInfo.participant,
        },
        message: msg.message.extendedTextMessage.contextInfo.quotedMessage,
      }
    : null;
  const quotedInfo = detectMediaInfo(quoted);

  const hasOwnVisual = ownInfo.kind === 'video' || ownInfo.kind === 'image' || ownInfo.kind === 'webp';
  const hasQuotedVisual = quotedInfo.kind === 'video' || quotedInfo.kind === 'image' || quotedInfo.kind === 'webp';
  const hasOwnAudio = ownInfo.kind === 'audio';
  const hasQuotedAudio = quotedInfo.kind === 'audio';

  // Case 1: Active session waiting for audio, and user sends or quotes audio
  if (activeSession && !activeSession.processing && (hasOwnAudio || hasQuotedAudio) && !hasOwnVisual) {
    activeSession.processing = true;
    await sock.sendMessage(jid, { react: { text: '⏳', key: msg.key } }).catch(() => {});
    try {
      const targetNode = hasOwnAudio ? msg : quoted;
      const targetInfo = hasOwnAudio ? ownInfo : quotedInfo;
      const audioBuf = await downloadMediaToBuffer(targetNode, targetInfo, sock);
      if (!audioBuf?.length) throw new Error('Failed to download audio.');

      const ext = /ogg|opus/i.test(targetInfo.mime) ? 'ogg' : /mp4|m4a|aac/i.test(targetInfo.mime) ? 'm4a' : 'mp3';
      await finalizeAudioSticker(
        sock,
        msg,
        key,
        activeSession.stickerBuffer,
        activeSession.isAnimated,
        audioBuf,
        ext,
        targetInfo.seconds
      );
      return;
    } catch (err) {
      activeSession.processing = false;
      console.error('[audiosticker] Error finishing session:', err);
      await sock.sendMessage(jid, { react: { text: '❌', key: msg.key } }).catch(() => {});
      await sock.sendMessage(jid, { text: `❌ Failed to create audio sticker: ${err.message}` }, { quoted: msg });
      return;
    }
  }

  // Case 2: Neither visual nor audio provided
  if (!hasOwnVisual && !hasQuotedVisual && !hasOwnAudio && !hasQuotedAudio) {
    if (activeSession) {
      const remSec = Math.max(1, Math.ceil((activeSession.expiresAt - Date.now()) / 1000));
      await sock.sendMessage(jid, {
        text: `⏳ *Session already active (${remSec}s remaining)*\nSend or reply with an *Audio / Voice Note / Video* to complete your sticker.\nType \`.audiosticker cancel\` to cancel.`,
      }, { quoted: msg });
      return;
    }

    await sock.sendMessage(jid, {
      text: [
        `🔊 *Audio Sticker Generator*`,
        `Create WhatsApp stickers with embedded audio!`,
        ``,
        `╭─「 *HOW TO USE* 」`,
        `│ 1. *Direct Video:* Reply to or send a video (≤25s) with \`.audiosticker\``,
        `│    ↳ Automatically becomes an animated sticker with video sound!`,
        `│ 2. *Image + Audio:* Reply to an image/sticker with \`.audiosticker\``,
        `│    ↳ Bot starts a 60s session; reply with an audio/voice note!`,
        `│ 3. *Custom Pack/Author:* \`.audiosticker PackName | AuthorName\``,
        `╰──────────────────`,
      ].join('\n'),
    }, { quoted: msg });
    return;
  }

  // Case 3: Only audio provided without an active session
  if (!hasOwnVisual && !hasQuotedVisual && (hasOwnAudio || hasQuotedAudio)) {
    await sock.sendMessage(jid, {
      text: `⚠️ *No image/video selected!*\nPlease send or reply to an image, sticker, or video with \`.audiosticker\` first.`,
    }, { quoted: msg });
    return;
  }

  // Case 4: Visual media provided (video, image, or webp)
  await sock.sendMessage(jid, { react: { text: '⏳', key: msg.key } }).catch(() => {});

  try {
    const visualNode = hasOwnVisual ? msg : quoted;
    const visualInfo = hasOwnVisual ? ownInfo : quotedInfo;

    const isVideo = visualInfo.kind === 'video';
    const videoSeconds = visualInfo.seconds || 0;

    if (isVideo && videoSeconds > MAX_AUDIO_DURATION) {
      await sock.sendMessage(jid, { react: { text: '❌', key: msg.key } }).catch(() => {});
      await sock.sendMessage(jid, {
        text: `❌ Video duration exceeds max limit of *${MAX_AUDIO_DURATION} seconds*.`,
      }, { quoted: msg });
      return;
    }

    const visualBuf = await downloadMediaToBuffer(visualNode, visualInfo, sock);
    if (!visualBuf?.length) throw new Error('Failed to download visual media.');

    const { stickerBuffer, isAnimated } = await convertVisualToWebpSticker(
      visualBuf,
      visualInfo.kind,
      packName,
      authorName
    );

    // If visual is provided and quoted message is audio: instant combination
    if (hasOwnVisual && hasQuotedAudio) {
      const audioBuf = await downloadMediaToBuffer(quoted, quotedInfo, sock);
      if (!audioBuf?.length) throw new Error('Failed to download quoted audio.');
      const ext = /ogg|opus/i.test(quotedInfo.mime) ? 'ogg' : /mp4|m4a|aac/i.test(quotedInfo.mime) ? 'm4a' : 'mp3';
      await finalizeAudioSticker(sock, msg, key, stickerBuffer, isAnimated, audioBuf, ext, quotedInfo.seconds);
      return;
    }

    // If visual is a video: try extracting embedded video audio directly
    if (isVideo) {
      try {
        await finalizeAudioSticker(sock, msg, key, stickerBuffer, true, visualBuf, 'mp4', videoSeconds);
        return;
      } catch (extractErr) {
        console.log('[audiosticker] Video has no audio or audio extraction failed, starting session:', extractErr.message);
        // Video without audio track: fallback to starting session
        await startAudioStickerSession({
          sock,
          msg,
          key,
          stickerBuffer,
          isAnimated: true,
          packName,
          authorName,
          commandName: 'audiosticker',
        });
        return;
      }
    }

    // Static image / sticker: start session waiting for audio
    await startAudioStickerSession({
      sock,
      msg,
      key,
      stickerBuffer,
      isAnimated,
      packName,
      authorName,
      commandName: 'audiosticker',
    });
  } catch (err) {
    console.error('[audiosticker] Error:', err);
    await sock.sendMessage(jid, { react: { text: '❌', key: msg.key } }).catch(() => {});
    await sock.sendMessage(jid, { text: `❌ Failed to process media: ${err.message}` }, { quoted: msg });
  }
}

/**
 * Session consumer for incoming messages (listening for audio during active session)
 * Returns true if the message was handled by an active audio sticker session.
 */
export async function handleAudioStickerSessionMessage(sock, msg) {
  if (!msg || msg.key?.fromMe) return false;

  const key = getSessionKey(msg, sock);
  const session = sessions.get(key);
  if (!session || session.processing) return false;

  if (Date.now() > session.expiresAt) {
    clearUserSession(key);
    return false;
  }

  const rawText = (
    msg.message?.conversation ||
    msg.message?.extendedTextMessage?.text ||
    msg.message?.imageMessage?.caption ||
    ''
  ).trim();

  // If user entered another command, don't intercept here
  if (/^[./!#]?(audiosticker|asticker|stickeraudio|saudio)\b/i.test(rawText)) {
    return false;
  }

  const ownInfo = detectMediaInfo(msg);
  const quoted = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage
    ? {
        key: {
          remoteJid: msg.key.remoteJid,
          id: msg.message.extendedTextMessage.contextInfo.stanzaId,
          fromMe: msg.message.extendedTextMessage.contextInfo.participant === sock.user?.id,
          participant: msg.message.extendedTextMessage.contextInfo.participant,
        },
        message: msg.message.extendedTextMessage.contextInfo.quotedMessage,
      }
    : null;
  const quotedInfo = detectMediaInfo(quoted);

  const isDirectAudio = ownInfo.kind === 'audio' || (ownInfo.kind === 'video' && (ownInfo.seconds || 0) <= MAX_AUDIO_DURATION);
  const isReplyToAudio = !rawText && (quotedInfo.kind === 'audio' || (quotedInfo.kind === 'video' && (quotedInfo.seconds || 0) <= MAX_AUDIO_DURATION));

  if (!isDirectAudio && !isReplyToAudio) return false;

  session.processing = true;
  const jid = msg.key.remoteJid;
  await sock.sendMessage(jid, { react: { text: '⏳', key: msg.key } }).catch(() => {});

  try {
    const targetNode = isDirectAudio ? msg : quoted;
    const targetInfo = isDirectAudio ? ownInfo : quotedInfo;

    const audioBuf = await downloadMediaToBuffer(targetNode, targetInfo, sock);
    if (!audioBuf?.length) throw new Error('Failed to download audio.');

    const ext =
      targetInfo.kind === 'video'
        ? 'mp4'
        : /ogg|opus/i.test(targetInfo.mime)
          ? 'ogg'
          : /mp4|m4a|aac/i.test(targetInfo.mime)
            ? 'm4a'
            : 'mp3';

    await finalizeAudioSticker(
      sock,
      msg,
      key,
      session.stickerBuffer,
      session.isAnimated,
      audioBuf,
      ext,
      targetInfo.seconds
    );
    return true;
  } catch (err) {
    session.processing = false;
    console.error('[audiosticker session] Error:', err);
    await sock.sendMessage(jid, { react: { text: '❌', key: msg.key } }).catch(() => {});
    await sock.sendMessage(jid, { text: `❌ Failed to combine audio to sticker: ${err.message}` }, { quoted: msg });
    return true;
  }
}
