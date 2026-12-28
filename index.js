import makeWASocket, {
  DisconnectReason,
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
} from '@whiskeysockets/baileys';
import { Boom } from '@hapi/boom';
import qrcode from 'qrcode-terminal';
import QRCode from 'qrcode';
import pino from 'pino';
import { rm } from 'fs/promises';

import config from './config.js';

// ── Suppress libsignal Decryption Noise ───────────────────────────────────────
const originalConsoleError = console.error;
console.error = function (...args) {
  const firstArg = args[0] ? String(args[0]) : '';
  if (
    firstArg.includes('Failed to decrypt message with any known session') ||
    firstArg.includes('Session error:Error: Bad MAC') ||
    args.some(arg => typeof arg === 'string' && (arg.includes('libsignal') || arg.includes('decryptWithSessions')))
  ) {
    return;
  }
  originalConsoleError.apply(console, args);
};

import { isAllowed, getNumber, isUnconfigured, isOwner, registerLidPhone } from './utils/permissions.js';
import { isChatDisabled } from './utils/chatfilter.js';
import messageStore from './utils/messageStore.js';
import { initReminders } from './utils/reminderStore.js';

// ── Handlers ──────────────────────────────────────────────────────────────────
import { handleStickerCommand } from './handlers/sticker.js';
import { handleAudioStickerCommand, handleAudioStickerSessionMessage } from './handlers/audiosticker.js';
import { handlePing, handleAlive, handleInfo, handleStats, handleHelp, handleOwnerHelp, handleDonate, handleSupport, handleToImg, handlePublic, handlePrivate, handleMode, handleIgnore, handleUnignore, handleIgnoreList, handleDisable, handleEnable, handleDisabledList, handleWhoAmI, handleDisableCommand, handleEnableCommand, handleDisabledCommandsList } from './handlers/general.js';
import { handleTagAll, handleKick, handlePromote, handleDemote } from './handlers/group.js';
import { handleCertificate } from './handlers/certificate.js';
import { handleQR } from './handlers/qr.js';
import { handleCalc, handleFlip, handleRoll, handleRemind, handle8Ball, handleChoose } from './handlers/fun.js';
import { handleWeather, handleTranslate, handleLanguages, handleDefine, handleGInfo, handleTTS, handleVoices, handleTtsVoice } from './handlers/utility.js';
import {
  handleDownload,
  handleInsta,
  handleReddit,
  handleYouTube,
  handleYouTubeAudio,
  handleTikTok,
  handleFacebook,
  handlePinterest,
  handleTwitter,
  handleAutoDL,
  handleAutoDLConfig,
} from './handlers/downloader.js';
import { handleImg } from './handlers/imageSearch.js';
import { handlePetpet } from './handlers/petpet.js';
import { handleThinkSay } from './handlers/thinksay.js';
import { handleDoge } from './handlers/doge.js';
import { handleDidYouMean } from './handlers/didyoumean.js';
import { handleGay } from './handlers/gay.js';
import { handleGive } from './handlers/viewOnce.js';
import { handleGroq, handleGroqStats, isRecentGroqMsgId } from './handlers/groq.js';
import { handleWelcomeCommand, handleWelcomeReply, handleGroupParticipantsUpdate } from './handlers/welcome.js';
import { handleDonarAdd, handleDonarDelete, handleDonars, handleAllDonars } from './handlers/donars.js';
import { trackRequest } from './utils/stats.js';
import { isCommandDisabled } from './utils/commandControl.js';

// ── Router ────────────────────────────────────────────────────────────────────

async function handleMessage(sock, msg) {
  if (!msg.message) return;

  const text = (
    msg.message?.conversation ||
    msg.message?.extendedTextMessage?.text ||
    msg.message?.imageMessage?.caption ||
    ''
  ).trim();

  if (!text) return;

  // Ignore any message sent by the bot's own account (prevents responding to self / loopback)
  const botNumber = sock.user?.id ? getNumber(sock.user.id) : '';
  const botLidNumber = sock.user?.lid ? getNumber(sock.user.lid) : '';
  const senderNumber = getNumber(msg.key.participant ?? (msg.key.fromMe ? sock.user?.id : msg.key.remoteJid));

  const isSentByBot = Boolean(
    msg.key?.fromMe ||
    isRecentGroqMsgId(msg.key?.id) ||
    (botNumber && senderNumber === botNumber) ||
    (botLidNumber && senderNumber === botLidNumber)
  );

  if (isSentByBot) return;

  const prefixRe  = new RegExp(`^\\${config.prefix}`, 'i');
  // const BARE_CMDS = ['sticker', 'certify', 'certificate', 'qr', 'insta', 'pet', 'petpet', 'ai', 'groq', 'thinksay', 'think', 'gay', 'rainbow', 'give'];
  const BARE_CMDS = ['sticker', 'audiosticker', 'as', 'asticker', 'stickeraudio', 'audiostick', 'astick', 'certify', 'certificate', 'qr', 'img', 'insta', 'reddit', 'dl', 'download', 'tiktok', 'pinterest', 'ytv', 'yta', 'pet', 'petpet', 'ai', 'groq', 'thinksay', 'think', 'doge', 'didyoumean', 'dym', 'gay', 'rainbow'];
  const isBareCmd = BARE_CMDS.some(cmd => new RegExp(`^${cmd}(\\s|$)`, 'i').test(text));

  // Natural conversational triggers for Groq AI: "hey rick" (or "hey ricke", "rick", "yo", "hey p" fallback)
  const groqNaturalMatch = text.match(/^(?:hey\s+ricke?|rick|yo|hey\s+p)(?:[\s,!?]+|$)(.*)/is);

  // Check if this message is a reply to a message sent by the bot
  const contextInfo = msg.message?.extendedTextMessage?.contextInfo;
  const quotedParticipant = contextInfo?.participant || '';
  const isQuotedFromBot = Boolean(
    contextInfo?.quotedMessage && (
      (botNumber && getNumber(quotedParticipant) === botNumber) ||
      (botLidNumber && getNumber(quotedParticipant) === botLidNumber)
    )
  );

  // Trigger AI if user replied to a message from the bot (and didn't issue another command)
  const isReplyToBot = Boolean(isQuotedFromBot);


  // Check if an active audio sticker session wants to consume this incoming message
  const handledByAudioSession = await handleAudioStickerSessionMessage(sock, msg);
  if (handledByAudioSession) return;

  // Check if this message is configuring a welcome message
  const handledByWelcomeReply = await handleWelcomeReply(sock, msg);
  if (handledByWelcomeReply) return;

  // Check if this non-command message contains a downloadable URL (when AutoDL is enabled)
  const isCandidateAutoDL =
    !prefixRe.test(text) &&
    !isBareCmd &&
    !groqNaturalMatch &&
    !isReplyToBot &&
    /https?:\/\/\S+/i.test(text);

  if (!prefixRe.test(text) && !isBareCmd && !groqNaturalMatch && !isReplyToBot && !isCandidateAutoDL) return;

  // Resolve sender JID
  const jid    = msg.key.remoteJid;
  const sender  = msg.key.participant ?? (msg.key.fromMe ? sock.user?.id : jid);

  // If in a group and sender is using an LID, attempt to learn the phone number from groupMetadata
  if (jid.endsWith('@g.us') && sender?.endsWith('@lid')) {
    try {
      const gmeta = await sock.groupMetadata(jid);
      const participant = gmeta?.participants?.find(p => p.lid === sender || p.id === sender);
      if (participant?.id && !participant.id.endsWith('@lid')) {
        registerLidPhone(getNumber(participant.id), getNumber(sender));
      }
    } catch {
      // ignore
    }
  }

  // ── Permission check ─────────────────────────────────────────────────────
  // If message is fromMe, or sender is in ownerNumbers / matches bot/owner LID, grant top-priority owner access.
  const botLid = sock.user?.lid ?? '';
  const senderLidMatchesOwner = sender?.endsWith('@lid') && botLid
    ? getNumber(sender) === getNumber(botLid)
    : false;
  const isSenderOwner = msg.key.fromMe || senderLidMatchesOwner || isOwner(sender, sock);

  if (!isSenderOwner && !isAllowed(sender)) {
    console.log(`[debug] Ignored: sender ${sender} not authorized.`);
    return;
  }

  // ── Disabled Chat check ──────────────────────────────────────────────────
  // If the chat is disabled, only the bot owners can run commands in it
  // (such as .enable to restore the bot)
  if (isChatDisabled(jid) && !isSenderOwner) {
    return;
  }

  // Handle AutoDL for plain messages containing supported media URLs
  if (isCandidateAutoDL) {
    if (isCommandDisabled('autodl') && !isSenderOwner) {
      return;
    }
    try {
      const triggered = await handleAutoDL(sock, msg, text);
      if (triggered) trackRequest(sender, msg.pushName, 'autodl');
    } catch (err) {
      console.error('[router] Error in autodl:', err.message);
    }
    return;
  }

  // If triggered via natural phrase "hey p ..." or "yo ..."
  if (groqNaturalMatch) {
    if (isCommandDisabled('ai') && !isSenderOwner) {
      return;
    }
    trackRequest(sender, msg.pushName, 'groq_natural');
    const prompt = groqNaturalMatch[1]?.trim() || '';
    try {
      await handleGroq(sock, msg, prompt);
    } catch (err) {
      console.error('[router] Error in groq AI:', err.message);
      await sock.sendMessage(jid, { text: `❌ Error: ${err.message}` }, { quoted: msg });
    }
    return;
  }

  // If user replied to a message sent by the bot (and didn't issue an explicit command)
  if (!msg.key?.fromMe && isReplyToBot && !prefixRe.test(text) && !isBareCmd) {
    if (isCommandDisabled('ai') && !isSenderOwner) {
      return;
    }
    trackRequest(sender, msg.pushName, 'groq_reply');
    try {
      await handleGroq(sock, msg, text);
    } catch (err) {
      console.error('[router] Error in groq AI:', err.message);
      await sock.sendMessage(jid, { text: `❌ Error: ${err.message}` }, { quoted: msg });
    }
    return;
  }

  const body    = prefixRe.test(text) ? text.slice(config.prefix.length) : text;
  const parts   = body.trim().split(/\s+/);
  const command = parts[0].toLowerCase();
  const args    = parts.slice(1);

  // Check if this command is globally disabled (only bot owners can bypass)
  if (isCommandDisabled(command) && !isSenderOwner) {
    await sock.sendMessage(jid, {
      text: `⚠️ *Command Disabled:*\nThe \`${command}\` feature is temporarily disabled by the bot owner.`,
    }, { quoted: msg });
    return;
  }

  // Track the command request
  trackRequest(sender, msg.pushName, command);

  try {
    switch (command) {
      case 'ping':        await handlePing(sock, msg);                break;
      case 'alive':       await handleAlive(sock, msg);               break;
      case 'info':        await handleInfo(sock, msg);                break;
      case 'stats':
      case 'stat':
      case 'log':
      case 'logs':        await handleStats(sock, msg);               break;
      case 'help':        await handleHelp(sock, msg);                break;
      case 'ownerhelp':
      case 'adminhelp':   await handleOwnerHelp(sock, msg);           break;
      case 'donate':      await handleDonate(sock, msg);              break;
      case 'support':
      case 'github':
      case 'repo':
      case 'source':
      case 'opensource':  await handleSupport(sock, msg);             break;
      case 'donaradd':
      case 'donoradd':    await handleDonarAdd(sock, msg, args);        break;
      case 'donardel':
      case 'donordel':
      case 'donarremove':
      case 'donorremove': await handleDonarDelete(sock, msg, args);     break;
      case 'donars':
      case 'donors':      await handleDonars(sock, msg, args);          break;
      case 'alldonars':
      case 'alldonors':
      case 'donarsall':
      case 'donorsall':   await handleAllDonars(sock, msg);             break;
      case 'sticker':     await handleStickerCommand(sock, msg);      break;
      case 'audiosticker':
      case 'asticker':
      case 'saudio':
      case 'astic':
      case 'astick':
      case 'ass':
      case 'stickeraudio': await handleAudioStickerCommand(sock, msg, args); break;
      case 'toimg':       await handleToImg(sock, msg);               break;
      case 'certify':
      case 'certificate': await handleCertificate(sock, msg, args);   break;
      case 'qr':          await handleQR(sock, msg, args);            break;
      case 'mode':        await handleMode(sock, msg);                break;
      case 'public':      await handlePublic(sock, msg);              break;
      case 'private':     await handlePrivate(sock, msg);             break;
      case 'ignore':
      case 'block':       await handleIgnore(sock, msg, args);        break;
      case 'unignore':
      case 'unblock':     await handleUnignore(sock, msg, args);      break;
      case 'ignorelist':
      case 'ignored':
      case 'blocklist':   await handleIgnoreList(sock, msg);          break;
      case 'disable':     await handleDisable(sock, msg);             break;
      case 'enable':      await handleEnable(sock, msg, args);        break;
      case 'disabledlist':
      case 'disabledchats': await handleDisabledList(sock, msg);       break;
      case 'disablecmd':
      case 'disablecommand': await handleDisableCommand(sock, msg, args); break;
      case 'enablecmd':
      case 'enablecommand':  await handleEnableCommand(sock, msg, args);  break;
      case 'disabledcmds':
      case 'cmdlist':
      case 'commandslist':   await handleDisabledCommandsList(sock, msg); break;
      case 'whoami':
      case 'jid':
      case 'myjid':
      case 'id':             await handleWhoAmI(sock, msg, args);         break;
      case 'tagall':      await handleTagAll(sock, msg, args);        break;
      case 'kick':        await handleKick(sock, msg, args);          break;
      case 'promote':     await handlePromote(sock, msg, args);       break;
      case 'demote':
      case 'depromote':   await handleDemote(sock, msg, args);        break;
      case 'welcome':     await handleWelcomeCommand(sock, msg, args); break;
      // ── Fun ────────────────────────────────────────────────────────────────
      case 'calc':        await handleCalc(sock, msg, args);          break;
      case 'flip':        await handleFlip(sock, msg);                break;
      case 'roll':        await handleRoll(sock, msg, args);          break;
      case 'remind':      await handleRemind(sock, msg, args);        break;
      case '8ball':       await handle8Ball(sock, msg, args);         break;
      case 'choose':      await handleChoose(sock, msg, args);        break;
      // ── Utility ────────────────────────────────────────────────────────────
      case 'weather':     await handleWeather(sock, msg, args);       break;
      case 'translate':
      case 'tr':          await handleTranslate(sock, msg, args);     break;
      case 'languages':
      case 'langs':       await handleLanguages(sock, msg);           break;
      case 'define':      await handleDefine(sock, msg, args);        break;
      case 'tts':         await handleTTS(sock, msg, args);           break;
      case 'voices':
      case 'ttsvoices':   await handleVoices(sock, msg, args);        break;
      case 'ttsvoice':
      case 'setvoice':    await handleTtsVoice(sock, msg, args);      break;
      case 'ginfo':       await handleGInfo(sock, msg);               break;
      case 'img':
      case 'image':       await handleImg(sock, msg, args);           break;
      // ── Social Media & Multi-Platform Downloader ───────────────────────────
      case 'dl':
      case 'download':    await handleDownload(sock, msg, args);      break;
      case 'insta':
      case 'ig':
      case 'instagram':   await handleInsta(sock, msg, args);         break;
      case 'reddit':
      case 'rd':          await handleReddit(sock, msg, args);        break;
      case 'yt':
      case 'ytv':
      case 'video':       await handleYouTube(sock, msg, args);       break;
      case 'yta':
      case 'song':        await handleYouTubeAudio(sock, msg, args);  break;
      case 'tiktok':
      case 'tt':          await handleTikTok(sock, msg, args);        break;
      case 'fb':
      case 'facebook':    await handleFacebook(sock, msg, args);      break;
      case 'pinterest':
      case 'pin':         await handlePinterest(sock, msg, args);     break;
      case 'twitter':
      case 'x':
      case 'tw':          await handleTwitter(sock, msg, args);       break;
      case 'autodl':      await handleAutoDLConfig(sock, msg, args);  break;
      // ── AI ─────────────────────────────────────────────────────────────────
      case 'ai':
      case 'groq':        await handleGroq(sock, msg, args);          break;
      case 'groqstats':
      case 'aistats':     await handleGroqStats(sock, msg);           break;
      // ── Fun: Petpet & Memes ────────────────────────────────────────────────
      case 'pet':
      case 'petpet':      await handlePetpet(sock, msg);              break;
      case 'thinksay':
      case 'think':       await handleThinkSay(sock, msg, args);      break;
      case 'doge':        await handleDoge(sock, msg, args);          break;
      case 'didyoumean':
      case 'dym':
      case 'google':      await handleDidYouMean(sock, msg);            break;
      case 'gay':
      case 'rainbow':     await handleGay(sock, msg, args);           break;
      // ── Media & View Once ─────────────────────────────────────────────────
      case 'give':        await handleGive(sock, msg);                break;
      default: break;
    }
  } catch (err) {
    console.error(`[router] Error in "${command}":`, err.message);
    await sock.sendMessage(jid, { text: `❌ Error: ${err.message}` }, { quoted: msg });
  }
}

// ── WhatsApp Connection ───────────────────────────────────────────────────────

async function getWhatsAppVersion() {
  const waRes = await fetchLatestWaWebVersion();
  if (waRes.isLatest && Array.isArray(waRes.version)) {
    return waRes.version;
  }
  const baileysRes = await fetchLatestBaileysVersion();
  if (!baileysRes.isLatest) {
    console.warn('⚠️  Could not fetch latest WA Web version, using fallback:', baileysRes.version.join('.'));
  }
  return baileysRes.version;
}

async function connectToWhatsApp() {
  const { state, saveCreds } = await useMultiFileAuthState('./auth_info');
  const version = await getWhatsAppVersion();

  console.log(`\n🤖 ${config.botName} starting... (WA v${version.join('.')})`);
  console.log(`🔒 Mode: ${config.private ? 'Private' : 'Public'}\n`);

  if (isUnconfigured()) {
    console.log('┌─────────────────────────────────────────────────────────┐');
    console.log('│  ⚠️  ownerNumber not set in config.js!                  │');
    console.log('│  Bot is running in OPEN mode — anyone can use it.       │');
    console.log('│  Set your number in config.js to enable private mode.   │');
    console.log('└─────────────────────────────────────────────────────────┘\n');
  }

  const sock = makeWASocket({
    version,
    logger: pino({ level: 'silent' }),
    auth: state,
    printQRInTerminal: false,
    browser: [config.botName || 'prawmathean', 'Chrome', '125.0.0'],
    syncFullHistory: false,
    getMessage: async (key) => {
      return messageStore.loadMessage(key.remoteJid, key.id)?.message;
    },
  });

  messageStore.bind(sock.ev);

  sock.ev.on('creds.update', saveCreds);

  // !! IMPORTANT: This callback MUST be async because we use `await rm()` inside
  sock.ev.on('connection.update', async (update) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      console.clear();
      console.log('📱 Scan this QR code with WhatsApp:\n');
      qrcode.generate(qr, { small: true });
      try {
        await QRCode.toFile('./qr.png', qr, {
          color: {
            dark: '#000000',
            light: '#ffffff'
          },
          width: 300
        });
        console.log('📷 Saved QR code image to ./qr.png - open and scan it in your workspace!');
      } catch (err) {
        console.error('Failed to save QR code image:', err);
      }
    }

    if (connection === 'close') {
      const code = new Boom(lastDisconnect?.error)?.output?.statusCode;

      // 401 = logged out  |  440 = session replaced  |  403 = forbidden
      const sessionDead = [
        DisconnectReason.loggedOut,
        DisconnectReason.connectionReplaced,
        DisconnectReason.forbidden,
      ].includes(code);

      if (sessionDead) {
        console.log(`\n🔴 Session ended (code: ${code}).`);
        if (code === 440) {
          console.log('   ⚠️  Another WA Web session replaced this one.');
          console.log('   (You probably opened web.whatsapp.com in a browser.)');
        }
        console.log('   Clearing session and showing a new QR...\n');
        await rm('./auth_info', { recursive: true, force: true });
        try {
          await rm('./qr.png', { force: true });
        } catch {}
        connectToWhatsApp();
      } else {
        const errMsg = lastDisconnect?.error?.message ? ` (${lastDisconnect.error.message})` : '';
        console.log(`\n⚠️  Disconnected (code: ${code}${errMsg}). Reconnecting in 3s...`);
        setTimeout(connectToWhatsApp, 3000);
      }

    } else if (connection === 'open') {
      console.log(`\n✅ Connected as +${getNumber(sock.user.id)}`);
      console.log(`📋 Commands: ${config.prefix}ping | ${config.prefix}help | ${config.prefix}sticker | ${config.prefix}toimg | certificate | qr | ${config.prefix}tagall | ${config.prefix}kick\n`);
      initReminders(sock);
      try {
        await rm('./qr.png', { force: true });
      } catch {}
    }
  });

  sock.ev.on('group-participants.update', async (event) => {
    try {
      await handleGroupParticipantsUpdate(sock, event);
    } catch (err) {
      console.error('[group-participants.update] Error:', err);
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    for (const msg of messages) {
      const rawText = msg.message?.conversation || msg.message?.extendedTextMessage?.text || '';
      const sender  = msg.key.participant ?? msg.key.remoteJid;
      // Always log incoming messages so you can see what the bot receives
      console.log(`[recv] type=${type} fromMe=${msg.key.fromMe} sender=+${sender} text="${rawText.slice(0,40)}"`);
      if (rawText.startsWith('.')) {
        console.log('[DEBUG] Full message object:', JSON.stringify(msg, null, 2));
      }
    }
    // Process incoming messages (skip bot's own sent messages)
    for (const msg of messages) {
      if (msg.key?.fromMe) continue;
      if (type === 'notify' || type === 'append') {
        await handleMessage(sock, msg);
      }
    }
  });
}

connectToWhatsApp().catch(console.error);

process.on('unhandledRejection', (err) => {
  const details = err?.output?.payload || err?.data ? { status: err?.output?.statusCode, data: err?.data, payload: err?.output?.payload } : undefined;
  console.error('[unhandled]', err?.message ?? err, ...(details ? [JSON.stringify(details)] : []));
  if (err?.stack) console.error(err.stack);
});
