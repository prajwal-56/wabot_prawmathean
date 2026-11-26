import { downloadMediaMessage, getContentType } from '@whiskeysockets/baileys';
import pino from 'pino';
import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { isGroupAdmin } from '../utils/permissions.js';
import messageStore from '../utils/messageStore.js';
import {
  getWelcomeConfig,
  setWelcomeConfig,
  deleteWelcomeConfig,
  toggleWelcome,
  WELCOME_MEDIA_DIR,
} from '../utils/welcomeStore.js';

const logger = pino({ level: 'silent' });

// Global pending welcome configuration prompts: key = `${groupJid}:${promptMsgId}`
if (!globalThis.__pendingWelcomeSessions) {
  globalThis.__pendingWelcomeSessions = new Map();
}
const pendingSessions = globalThis.__pendingWelcomeSessions;

const SESSION_TIMEOUT_MS = 3 * 60 * 1000; // 3 minutes timeout

function isGroup(jid) {
  return jid.endsWith('@g.us');
}

/**
 * Initiates the .welcome configuration workflow in a group.
 */
export async function handleWelcomeCommand(sock, msg, args = []) {
  const jid = msg.key.remoteJid;

  if (!isGroup(jid)) {
    await sock.sendMessage(jid, {
      text: '❌ The `.welcome` command can only be used in *groups*.',
    }, { quoted: msg });
    return;
  }

  const sender = msg.key.participant ?? msg.key.remoteJid;
  const admin = await isGroupAdmin(sock, jid, sender);
  if (!admin) {
    await sock.sendMessage(jid, {
      text: '❌ Only *group admins* can configure the welcome message.',
    }, { quoted: msg });
    return;
  }

  const subCommand = (args[0] || '').toLowerCase();

  // Subcommands: status / off / on / delete / test
  if (subCommand === 'status' || subCommand === 'check') {
    const cfg = getWelcomeConfig(jid);
    if (!cfg) {
      await sock.sendMessage(jid, {
        text: 'ℹ️ No custom welcome message is configured for this group.\nType `.welcome` to set one up!',
      }, { quoted: msg });
      return;
    }
    const statusText = [
      `⚙️ *Welcome Message Status:*`,
      `• *Status:* ${cfg.enabled ? '🟢 Enabled' : '🔴 Disabled'}`,
      `• *Type:* ${cfg.type.toUpperCase()}`,
      `• *Has Media:* ${cfg.mediaPath ? 'Yes' : 'No'}`,
      `• *Template:*`,
      cfg.text || '_(no caption)_',
      ``,
      `💡 *Tip:* Use \`.welcome off\` to disable, \`.welcome on\` to re-enable, or reply to \`.welcome\` to update it.`,
    ].join('\n');
    await sock.sendMessage(jid, { text: statusText }, { quoted: msg });
    return;
  }

  if (subCommand === 'off' || subCommand === 'disable') {
    const cfg = getWelcomeConfig(jid);
    if (!cfg) {
      await sock.sendMessage(jid, { text: 'ℹ️ No welcome message was configured.' }, { quoted: msg });
      return;
    }
    toggleWelcome(jid, false);
    await sock.sendMessage(jid, { text: '🔴 Custom welcome message has been *disabled* for this group.' }, { quoted: msg });
    return;
  }

  if (subCommand === 'on' || subCommand === 'enable') {
    const cfg = getWelcomeConfig(jid);
    if (!cfg) {
      await sock.sendMessage(jid, {
        text: 'ℹ️ No welcome message configured yet. Run `.welcome` first to create one.',
      }, { quoted: msg });
      return;
    }
    toggleWelcome(jid, true);
    await sock.sendMessage(jid, { text: '🟢 Custom welcome message has been *enabled* for this group.' }, { quoted: msg });
    return;
  }

  if (subCommand === 'delete' || subCommand === 'remove' || subCommand === 'reset') {
    const deleted = deleteWelcomeConfig(jid);
    if (deleted) {
      await sock.sendMessage(jid, { text: '🗑️ Custom welcome message has been *removed*.' }, { quoted: msg });
    } else {
      await sock.sendMessage(jid, { text: 'ℹ️ No welcome message to delete.' }, { quoted: msg });
    }
    return;
  }

  // Otherwise, default `.welcome` without args (or `.welcome set`):
  // Bot responds with instructions and waits for reply
  const promptText = [
    `👋 *Welcome Message Setup*`,
    ``,
    `Please *reply to this message* with the custom welcome message you want to set.`,
    ``,
    `✨ *Features supported:*`,
    `• Text message, or Image, or GIF/Video (with optional caption).`,
    `• Use \`@{user}\` anywhere in your text — it will automatically mention the new member!`,
    ``,
    `📌 *Example template:*`,
    `> Welcome @{user} to the group! Please read the rules and enjoy your stay. 🎉`,
    ``,
    `⏳ _Reply within 3 minutes to complete configuration._`,
  ].join('\n');

  const sentPrompt = await sock.sendMessage(jid, { text: promptText }, { quoted: msg });

  if (sentPrompt?.key?.id) {
    const promptId = sentPrompt.key.id;
    const sessionKey = `${jid}:${promptId}`;

    const timer = setTimeout(() => {
      pendingSessions.delete(sessionKey);
    }, SESSION_TIMEOUT_MS);

    pendingSessions.set(sessionKey, {
      groupJid: jid,
      promptMsgId: promptId,
      initiator: sender,
      timer,
      createdAt: Date.now(),
    });
  }
}

/**
 * Checks if an incoming message is a reply configuring the welcome message.
 * Returns true if handled/consumed, false otherwise.
 */
export async function handleWelcomeReply(sock, msg) {
  if (!msg.message) return false;

  const jid = msg.key.remoteJid;
  if (!isGroup(jid)) return false;

  const contextInfo =
    msg.message?.extendedTextMessage?.contextInfo ||
    msg.message?.imageMessage?.contextInfo ||
    msg.message?.videoMessage?.contextInfo;

  if (!contextInfo?.quotedMessage || !contextInfo?.stanzaId) {
    return false;
  }

  const quotedStanzaId = contextInfo.stanzaId;
  const sessionKey = `${jid}:${quotedStanzaId}`;

  const session = pendingSessions.get(sessionKey);
  if (!session) {
    return false;
  }

  // Clear timeout and remove session so it's only processed once
  if (session.timer) clearTimeout(session.timer);
  pendingSessions.delete(sessionKey);

  // Check admin authorization of the person replying
  const sender = msg.key.participant ?? msg.key.remoteJid;
  const admin = await isGroupAdmin(sock, jid, sender);
  if (!admin) {
    await sock.sendMessage(jid, {
      text: '❌ Only group admins can configure the welcome message.',
    }, { quoted: msg });
    return true;
  }

  try {
    // Unpack media or text from the message
    let unwrappedMsg = msg;
    if (msg.message?.ephemeralMessage) {
      unwrappedMsg = { ...msg, message: msg.message.ephemeralMessage.message };
    } else if (msg.message?.viewOnceMessageV2) {
      unwrappedMsg = { ...msg, message: msg.message.viewOnceMessageV2.message };
    } else if (msg.message?.viewOnceMessage) {
      unwrappedMsg = { ...msg, message: msg.message.viewOnceMessage.message };
    }

    const imageMsg = unwrappedMsg.message?.imageMessage;
    const videoMsg = unwrappedMsg.message?.videoMessage;

    let mediaType = 'text';
    let mediaBuffer = null;
    let caption = '';
    let isGif = false;
    let mimetype = null;

    if (imageMsg) {
      mediaType = 'image';
      caption = imageMsg.caption || '';
      mimetype = imageMsg.mimetype || 'image/jpeg';
      mediaBuffer = await downloadMediaMessage(unwrappedMsg, 'buffer', {}, { logger });
    } else if (videoMsg) {
      isGif = Boolean(videoMsg.gifPlayback);
      mediaType = isGif ? 'gif' : 'video';
      caption = videoMsg.caption || '';
      mimetype = videoMsg.mimetype || 'video/mp4';
      mediaBuffer = await downloadMediaMessage(unwrappedMsg, 'buffer', {}, { logger });
    } else {
      mediaType = 'text';
      caption = (
        unwrappedMsg.message?.conversation ||
        unwrappedMsg.message?.extendedTextMessage?.text ||
        ''
      ).trim();
    }

    let savedMediaPath = null;
    if (mediaBuffer && mediaBuffer.length > 0) {
      const ext = mediaType === 'image' ? 'jpg' : 'mp4';
      const filename = `welcome_${jid.replace(/[^a-zA-Z0-9]/g, '_')}_${Date.now()}_${randomUUID().slice(0, 8)}.${ext}`;
      savedMediaPath = path.join(WELCOME_MEDIA_DIR, filename);
      await fs.promises.writeFile(savedMediaPath, mediaBuffer);
    }

    // Save to store
    setWelcomeConfig(jid, {
      enabled: true,
      type: mediaType,
      text: caption,
      mediaPath: savedMediaPath,
      mimetype,
      gifPlayback: isGif,
      updatedBy: sender,
    });

    const confirmationMsg = [
      `✅ *Custom Welcome Message Configured!*`,
      ``,
      `• *Type:* ${mediaType.toUpperCase()}`,
      `• *Mentions:* ${caption.includes('@{user}') || caption.includes('@user') ? '`@{user}` will be dynamically replaced with user tag' : 'None detected (you can include `@{user}` anytime)'}`,
      `• *Template Preview:*`,
      caption || '_(Media only, no caption)_',
      ``,
      `Whenever a new member joins, this message will be automatically sent!`,
    ].join('\n');

    await sock.sendMessage(jid, { text: confirmationMsg }, { quoted: msg });
    return true;
  } catch (err) {
    console.error('[welcome] Error configuring welcome message:', err);
    await sock.sendMessage(jid, {
      text: `❌ Failed to save welcome message: ${err.message}`,
    }, { quoted: msg });
    return true;
  }
}

/**
 * Handles group participant updates (e.g. action === 'add').
 */
export async function handleGroupParticipantsUpdate(sock, { id: groupJid, participants, action }) {
  if (action !== 'add' || !Array.isArray(participants) || participants.length === 0) {
    return;
  }

  const config = getWelcomeConfig(groupJid);
  if (!config || !config.enabled) {
    return;
  }

  for (const userJid of participants) {
    try {
      await sendWelcomeForUser(sock, groupJid, userJid, config);
    } catch (err) {
      console.error(`[welcome] Error sending welcome to ${userJid} in ${groupJid}:`, err);
    }
  }
}

/**
 * Sends the welcome message for a specific joined participant.
 */
async function sendWelcomeForUser(sock, groupJid, userJid, config) {
  const username = userJid.split('@')[0];
  const userMentionStr = `@${username}`;

  // Replace @{user} or @user with user mention text
  let messageText = config.text || '';
  if (messageText.includes('@{user}')) {
    messageText = messageText.replaceAll('@{user}', userMentionStr);
  } else if (messageText.includes('@user')) {
    messageText = messageText.replaceAll('@user', userMentionStr);
  }

  const mentions = [userJid];

  // If text only or media file missing
  if (!config.mediaPath || !fs.existsSync(config.mediaPath)) {
    await sock.sendMessage(groupJid, {
      text: messageText || `Welcome ${userMentionStr}! 🎉`,
      mentions,
    });
    return;
  }

  // Media welcome (Image / GIF / Video)
  const mediaBuffer = await fs.promises.readFile(config.mediaPath);

  if (config.type === 'image') {
    await sock.sendMessage(groupJid, {
      image: mediaBuffer,
      caption: messageText,
      mentions,
      mimetype: config.mimetype || 'image/jpeg',
    });
  } else if (config.type === 'gif' || config.gifPlayback) {
    await sock.sendMessage(groupJid, {
      video: mediaBuffer,
      caption: messageText,
      gifPlayback: true,
      mentions,
      mimetype: config.mimetype || 'video/mp4',
    });
  } else {
    // Normal video
    await sock.sendMessage(groupJid, {
      video: mediaBuffer,
      caption: messageText,
      mentions,
      mimetype: config.mimetype || 'video/mp4',
    });
  }
}
