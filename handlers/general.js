import config from '../config.js';
import { getStats } from '../utils/stats.js';
import { getNumber } from '../utils/permissions.js';
import { addToBlocklist, removeFromBlocklist, getBlocklist, getBlocklistDetails } from '../utils/blocklist.js';
import { disableChat, enableChat, getDisabledChats, isChatDisabled } from '../utils/chatfilter.js';
import { disableCommand, enableCommand, getDisabledCommands, isCommandDisabled } from '../utils/commandControl.js';

const BOT_START_TIME = Date.now();

// ─── Helpers ─────────────────────────────────────────────────────────────────

function formatUptime(ms) {
  const totalSec = Math.floor(ms / 1000);
  const d = Math.floor(totalSec / 86400);
  const h = Math.floor((totalSec % 86400) / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m ${s}s`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

function memMB() {
  return (process.memoryUsage().heapUsed / 1024 / 1024).toFixed(1);
}

// ─── Handlers ─────────────────────────────────────────────────────────────────

/** .ping — measures actual round-trip latency to WhatsApp servers */
export async function handlePing(sock, msg) {
  const jid = msg.key.remoteJid;
  const uptime = formatUptime(Date.now() - BOT_START_TIME);

  // Send reaction
  await sock.sendMessage(jid, { react: { text: '🗿', key: msg.key } }).catch(() => {});

  const start = Date.now();
  // Send the message and measure the time it takes for Baileys to transmit & acknowledge with WhatsApp
  const sent = await sock.sendMessage(jid, {
    text: `🏓 *Pong!*\n\n⚡ *Latency:* calculating...\n⏱️ *Uptime:* ${uptime}`,
  }, { quoted: msg });

  const latency = Date.now() - start;

  // Edit the message with the measured round-trip latency
  if (sent?.key) {
    await sock.sendMessage(jid, {
      text: `🏓 *Pong!*\n\n⚡ *Latency:* ${latency}ms\n⏱️ *Uptime:* ${uptime}`,
      edit: sent.key,
    }).catch(async () => {
      // If edit isn't supported in this context, send normal reply
    });
  }
}

/** .alive — simple status check */
export async function handleAlive(sock, msg) {
  const jid    = msg.key.remoteJid;
  const uptime = formatUptime(Date.now() - BOT_START_TIME);
  await sock.sendMessage(jid, {
    text: `✅ *${config.botName} is alive!*\n\n⏱️ *Uptime:* ${uptime}\n🟢 *Status:* Online`,
  }, { quoted: msg });
}

/** .info — bot stats */
export async function handleInfo(sock, msg) {
  const jid    = msg.key.remoteJid;
  const uptime = formatUptime(Date.now() - BOT_START_TIME);
  const mem    = memMB();
  const nodeVer = process.version;
  await sock.sendMessage(jid, {
    text: [
      `*${config.botName} — Info*`,
      ``,
      `🤖 *Version:* ${config.version}`,
      `⏱️ *Uptime:* ${uptime}`,
      `💾 *Memory:* ${mem} MB`,
      `🟢 *Status:* Online`,
      // `⚙️ *Node.js:* ${nodeVer}`,
      `🔒 *Mode:* ${config.private ? 'Private' : 'Public'}`
    ].join('\n'),
  }, { quoted: msg });
}

/** .stats / .log — shows usage stats, active users, stickers, groq requests */
export async function handleStats(sock, msg) {
  const jid = msg.key.remoteJid;
  const stats = getStats();
  const uptime = formatUptime(Date.now() - BOT_START_TIME);

  const usersList = Object.entries(stats.users || {});
  const uniqueUsersCount = usersList.length;

  // Sort top users by request count
  const topUsers = [...usersList]
    .sort((a, b) => (b[1].totalRequests || 0) - (a[1].totalRequests || 0))
    .slice(0, 5);

  let topUsersText = '';
  if (topUsers.length === 0) {
    topUsersText = '_(No user activity yet)_';
  } else {
    topUsersText = topUsers
      .map(([userJid, data], i) => {
        const phone = getNumber(userJid);
        const masked = phone ? `+${phone.slice(0, 4)}••••${phone.slice(-3)}` : 'Unknown';
        const displayName = data.name ? `${data.name} (${masked})` : masked;
        return `${i + 1}. *${displayName}*: ${data.totalRequests || 0} reqs (🎨 ${data.stickersConverted || 0} stickers | 🧠 ${data.groqRequests || 0} AI)`;
      })
      .join('\n');
  }

  const text = [
    `📊 *${config.botName} — Usage Statistics*`,
    ``,
    `⏱️ *Uptime:* ${uptime}`,
    `👥 *Unique Users:* ${uniqueUsersCount}`,
    `📨 *Total Requests:* ${stats.totalMessages || 0}`,
    `🎨 *Stickers Converted:* ${stats.totalStickersConverted || 0}`,
    `🧠 *Groq AI Requests:* ${stats.totalGroqRequests || 0}`,
    ``,
    `🏆 *Top Active Users:*`,
    topUsersText,
  ].join('\n');

  await sock.sendMessage(jid, { text }, { quoted: msg });
}

/** .help — command list */
export async function handleHelp(sock, msg) {
  const jid = msg.key.remoteJid;
  const p   = config.prefix;
  await sock.sendMessage(jid, {
    text: [
      ` *${config.botName} — Commands*`,
      `_Modular WhatsApp bot • Stickers, Media, Utilities & AI_`,
      ``,
      `*🖼️ Sticker & Media*`,
      `› \`${p}sticker [pack] [author]\` — Image/GIF → sticker`,
      `› \`${p}audiosticker [pack] [author]\` — [Create a sticker with audio]\nVideo/Image + Audio → sticker with sound`,
      `› \`${p}toimg\` — Sticker → image`,
      `› \`${p}give\` — Reply to view-once media to extract it`,
      ``,
      `*⬇️ Downloads*`,
      `› \`${p}dl [-a] <url>\` — Download from any supported site (\`-a\` for MP3)`,
      `› \`${p}insta <url>\` — Instagram posts/reels/carousels (alias: \`${p}ig\`)`,
      `› \`${p}reddit <url>\` — Reddit videos, images, GIFs & galleries (alias: \`${p}rd\`)`,
      `› \`${p}ytv <url>\` / \`${p}yta <url>\` — YouTube video / audio (\`${p}song\`)`,
      `› \`${p}tiktok <url>\` / \`${p}fb <url>\` / \`${p}pin <url>\` / \`${p}x <url>\``,
      ``,
      `*🎨 Generators*`,
      `› \`certificate <name> <role>\` — Generate a mock certificate`,
      `› \`qr <text>\` — Generate a scannable QR code`,
      `› \`${p}thinksay [-s] "think" "say"\` — Think vs Say meme image/sticker`,
      `› \`${p}doge [-s] <text>\` — Doge meme image/sticker`,
      `› \`${p}didyoumean [-s] "search" "did you mean"\` — Google "Did you mean?" meme (Imgflip)`,
      `› \`gay [-s]\` — Apply rainbow filter over an image/sticker`,
      ``,
      `*📋 General*`,
      `› \`${p}whoami\` or \`${p}jid\` — Show your JID & chat JID`,
      `› \`${p}ping\` — Check latency & uptime`,
      `› \`${p}alive\` — Check if bot is online`,
      `› \`${p}info\` — Bot stats`,
      `› \`${p}stats\` — Usage statistics & user logs`,
      `› \`${p}donate\` — Support the creator (UPI)`,
      `› \`${p}support\` / \`${p}github\` — GitHub repo & open-source support`,
      `› \`${p}donars\` — Top 5 supporters leaderboard`,
      `› \`${p}alldonars\` — View all supporters`,
      `› \`${p}help\` — This menu`,
      ``,
      `*👥 Group (admins only)*`,
      `› \`${p}welcome\` — Configure custom welcome message & media`,
      `› \`${p}tagall [msg]\` — Mention all members`,
      `› \`${p}kick @user\` — Kick a member`,
      `› \`${p}promote @user\` — Make admin`,
      `› \`${p}demote @user\` — Remove admin`,
      `› \`${p}ginfo\` — Show group details`,
      ``,
      `*🎮 Fun*`,
      `› \`${p}calc <expr>\` — Calculator (e.g. \`(5+3)*2\`)`,
      `› \`${p}flip\` — Flip a coin`,
      `› \`${p}roll [NdM]\` — Roll dice (e.g. \`2d20\`, \`d100\`)`,
      `› \`${p}remind <time> <msg>\` — Set a reminder (e.g. \`10m\`, \`1h30m\`)`,
      `› \`${p}8ball <question>\` — Ask the Magic 8-Ball`,
      `› \`${p}choose opt1 | opt2 | ...\` — Pick a random option`,
      ``,
      `*🌐 Utility*`,
      `› \`${p}weather [city]\` — Current weather`,
      `› \`${p}translate <lang> <text>\` — Translate text (alias: \`${p}tr\`)`,
      `› \`${p}langs\` — List supported language codes (alias: \`${p}languages\`)`,
      `› \`${p}define <word>\` — Dictionary definition`,
      `› \`${p}tts [-v voice] <text>\` — Text to voice note (Edge TTS)`,
      `› \`${p}voices [search]\` — Browse/search TTS voices & presets`,
      `› \`${p}ttsvoice [voice|reset]\` — Set default chat TTS voice`,
      `› \`${p}img <query>[, count]\` — Search & send images from the web`,
      ``,
      `*🤖 AI Character — Rick Sanchez (Groq)*`,
      `› \`hey rick <prompt>\` or \`yo <prompt>\` — Chat with AI`,
      `› \`${p}ai <prompt>\` — Chat with AI`,
      ``,
      `_Prefix: \`${p}\`_`,
    ].join('\n'),
  }, { quoted: msg });
}

/** .ownerhelp / .adminhelp — full command list including owner-only commands */
export async function handleOwnerHelp(sock, msg) {
  const jid = msg.key.remoteJid;
  const p   = config.prefix;
  await sock.sendMessage(jid, {
    text: [
      `👑 *${config.botName} — All Commands (Admin/Owner View)*`,
      `Wubba Lubba Dub Dub M\*\*\*\F\*\*\*`,
      ``,
      `*🖼️ Sticker & Media*`,
      `› \`${p}sticker [pack] [author]\` — Image/GIF → sticker`,
      `› \`${p}toimg\` — Sticker → image`,
      `› \`${p}give\` — Reply to view-once media to extract it`,
      ``,
      `*⬇️ Downloads*`,
      `› \`${p}dl [-a] <url>\` — Download from any supported site (\`-a\` for MP3)`,
      `› \`${p}insta <url>\` — Instagram posts/reels/carousels (alias: \`${p}ig\`)`,
      `› \`${p}reddit <url>\` — Reddit videos, images, GIFs & galleries (alias: \`${p}rd\`)`,
      `› \`${p}ytv <url>\` / \`${p}yta <url>\` — YouTube video / audio (\`${p}song\`)`,
      `› \`${p}tiktok <url>\` / \`${p}fb <url>\` / \`${p}pin <url>\` / \`${p}x <url>\``,
      ``,
      `*🎨 Generators*`,
      `› \`certificate <name> <role>\` — Generate a mock certificate`,
      `› \`qr <text>\` — Generate a scannable QR code`,
      `› \`${p}thinksay [-s] "think" "say"\` — Think vs Say meme image/sticker`,
      `› \`${p}doge [-s] <text>\` — Doge meme image/sticker`,
      `› \`${p}didyoumean [-s] "search" "did you mean"\` — Google "Did you mean?" meme (Imgflip)`,
      `› \`gay [-s]\` — Apply rainbow filter over an image/sticker`,
      ``,
      `*📋 General*`,
      `› \`${p}whoami\` or \`${p}jid\` — Show your JID & chat JID`,
      `› \`${p}ping\` — Check latency & uptime`,
      `› \`${p}alive\` — Check if bot is online`,
      `› \`${p}info\` — Bot stats`,
      `› \`${p}stats\` — Usage statistics & user logs`,
      `› \`${p}donate\` — Support the creator (UPI)`,
      `› \`${p}support\` / \`${p}github\` — GitHub repo & open-source support`,
      `› \`${p}donars\` — Top 5 supporters leaderboard`,
      `› \`${p}alldonars\` — View all supporters`,
      `› \`${p}help\` — Public menu`,
      `› \`${p}ownerhelp\` / \`${p}adminhelp\` — Full owner menu`,
      ``,
      `*👥 Group (admins only)*`,
      `› \`${p}welcome\` — Configure custom welcome message & media`,
      `› \`${p}tagall [msg]\` — Mention all members`,
      `› \`${p}kick @user\` — Kick a member`,
      `› \`${p}promote @user\` — Make admin`,
      `› \`${p}demote @user\` — Remove admin`,
      `› \`${p}ginfo\` — Show group details`,
      ``,
      `*🎮 Fun*`,
      `› \`${p}calc <expr>\` — Calculator (e.g. \`(5+3)*2\`)`,
      `› \`${p}flip\` — Flip a coin`,
      `› \`${p}roll [NdM]\` — Roll dice (e.g. \`2d20\`, \`d100\`)`,
      `› \`${p}remind <time> <msg>\` — Set a reminder (e.g. \`10m\`, \`1h30m\`)`,
      `› \`${p}8ball <question>\` — Ask the Magic 8-Ball`,
      `› \`${p}choose opt1 | opt2 | ...\` — Pick a random option`,
      ``,
      `*🌐 Utility*`,
      `› \`${p}weather [city]\` — Current weather`,
      `› \`${p}translate <lang> <text>\` — Translate text (alias: \`${p}tr\`)`,
      `› \`${p}langs\` — List supported language codes (alias: \`${p}languages\`)`,
      `› \`${p}define <word>\` — Dictionary definition`,
      `› \`${p}tts [-v voice] <text>\` — Text to voice note (Edge TTS)`,
      `› \`${p}voices [search]\` — Browse/search TTS voices & presets`,
      `› \`${p}ttsvoice [voice|reset]\` — Set default chat TTS voice`,
      `› \`${p}img <query>[, count]\` — Search & send images from the web`,
      ``,
      `*🤖 AI Character — Rick Sanchez (Groq)*`,
      `› \`hey rick <prompt>\` or \`yo <prompt>\` — Chat with AI`,
      `› \`${p}ai <prompt>\` — Chat with AI`,
      ``,
      `*👑 Owner Controls*`,
      `› \`${p}disablecmd <cmd>\` — Globally disable a command/feature (e.g. ai, give, sticker)`,
      `› \`${p}enablecmd <cmd>\` — Globally re-enable a command/feature`,
      `› \`${p}disabledcmds\` — List all globally disabled commands`,
      `› \`${p}autodl [on|off] [groups|dms]\` — Toggle automatic URL downloading`,
      `› \`${p}groqstats\` — AI / Groq API diagnostic statistics`,
      `› \`${p}mode\` — Toggle Private/Public`,
      `› \`${p}public\` — Switch to Public mode`,
      `› \`${p}private\` — Switch to Private mode`,
      `› \`${p}disable\` — Disable bot in this chat`,
      `› \`${p}enable [jid]\` — Re-enable bot in this/target chat`,
      `› \`${p}disabledlist\` — List all disabled chats`,
      `› \`${p}ignore <num/@>\` — Ignore/block user`,
      `› \`${p}unignore <num/@>\` — Unblock user`,
      `› \`${p}ignorelist\` — View ignored users`,
      `› \`${p}donaradd <name/@user> | <amt>₹\` — Add/update donor`,
      `› \`${p}donardel <name/@user>\` — Remove donor`,
      ``,
      `_Prefix: \`${p}\`_`,
    ].join('\n'),
  }, { quoted: msg });
}

/** .donate — sends the custom UPI donation QR */
export async function handleDonate(sock, msg) {
  const { readFile } = await import('fs/promises');
  const { join, dirname } = await import('path');
  const { fileURLToPath } = await import('url');

  const __filename = fileURLToPath(import.meta.url);
  const __dirname  = dirname(__filename);
  const qrPath     = join(__dirname, '../assets/donate-qr.png');
  const jid        = msg.key.remoteJid;
  const upiId      = config.upiId;

  if (!upiId) {
    await sock.sendMessage(jid, {
      text: '*Support (developer):*\n\nDonations are currently not configured. Thank you for your support!',
    }, { quoted: msg });
    return;
  }

  try {
    const imgBuf = await readFile(qrPath);
    await sock.sendMessage(jid, {
      image: imgBuf,
      caption: `*Support the Developer*\n\nYou can support the developer by scanning this QR or transferring directly to:\n\n💳 *UPI ID:* \`${upiId}\`\n\nEvery contribution helps keep this bot alive!`,
    }, { quoted: msg });
  } catch (err) {
    // Fallback if image fails to load
    await sock.sendMessage(jid, {
      text: `*Support the Developer:*\n\nYou can support via UPI:\n💳 *UPI ID:* \`${upiId}\`\n\nThanks!`,
    }, { quoted: msg });
  }
}

/** .support / .github / .repo — sends the GitHub repository link and contribution invite */
export async function handleSupport(sock, msg) {
  const jid = msg.key.remoteJid;
  const repoUrl = config.repoUrl || 'https://github.com/prajwal-56/wabot_prawmathean';

  await sock.sendMessage(jid, {
    text: [
      `*${config.botName} — Open Source & Support*`,
      ``,
      `*This bot's open source!*\n Feel free to raise an issue, fix an existing issue, contribute, or *star ⭐ the repo*:`,
      ``,
      `*GitHub:* ${repoUrl}`,
      ``,
      `_Every star, issue, and pull request helps improve the bot!_`,
    ].join('\n'),
  }, { quoted: msg });
}

/** .toimg — convert a quoted sticker back to PNG */
export async function handleToImg(sock, msg) {
  const { downloadMediaMessage,
          getContentType }               = await import('@whiskeysockets/baileys');
  const { default: pino }                = await import('pino');
  const { execFile }                     = await import('child_process');
  const { promisify }                    = await import('util');
  const { writeFile, readFile, unlink }  = await import('fs/promises');
  const { tmpdir }                       = await import('os');
  const { join }                         = await import('path');
  const { randomUUID }                   = await import('crypto');

  const execFileAsync = promisify(execFile);
  const logger        = pino({ level: 'silent' });
  const jid           = msg.key.remoteJid;
  const contextInfo   = msg.message?.extendedTextMessage?.contextInfo;

  if (!contextInfo?.quotedMessage) {
    await sock.sendMessage(jid, { text: '❌ Reply to a *sticker* with `.toimg`.' }, { quoted: msg });
    return;
  }

  const quotedMsg = {
    key: {
      remoteJid:   jid,
      id:          contextInfo.stanzaId,
      fromMe:      contextInfo.participant === sock.user?.id,  // Bug 2 fix — was hardcoded false
      participant: contextInfo.participant,
    },
    message: contextInfo.quotedMessage,
  };

  if (getContentType(quotedMsg.message) !== 'stickerMessage') {
    await sock.sendMessage(jid, { text: '❌ That\'s not a sticker.' }, { quoted: msg });
    return;
  }

  await sock.sendMessage(jid, { react: { text: '⏳', key: msg.key } });

  const id         = randomUUID();
  const inputPath  = join(tmpdir(), `wabot_sticker_${id}.webp`);
  const outputPath = join(tmpdir(), `wabot_sticker_${id}.png`);

  try {
    const webpBuf = await downloadMediaMessage(quotedMsg, 'buffer', {}, { logger });

    let pngBuf;
    try {
      const { createCanvas, loadImage } = await import('@napi-rs/canvas');
      const img = await loadImage(webpBuf);
      const canvas = createCanvas(img.width, img.height);
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0);
      pngBuf = canvas.toBuffer('image/png');
    } catch (_) {
      await writeFile(inputPath, webpBuf);
      await execFileAsync('ffmpeg', ['-y', '-i', inputPath, outputPath]);
      pngBuf = await readFile(outputPath);
    }

    await sock.sendMessage(jid, {
      image:   pngBuf,
      caption: '🖼️ Here\'s your image!',
    }, { quoted: msg });

    await sock.sendMessage(jid, { react: { text: '✅', key: msg.key } });
  } finally {
    await unlink(inputPath).catch(() => {});
    await unlink(outputPath).catch(() => {});
  }
}



/** .public — makes the bot usable by anyone (Owner only) */
export async function handlePublic(sock, msg) {
  const { isOwner } = await import('../utils/permissions.js');
  if (!isOwner(msg.key.participant ?? msg.key.remoteJid)) return;

  config.private = false;
  await sock.sendMessage(msg.key.remoteJid, {
    text: '🔓 *Bot is now PUBLIC.*\nAnyone can use the commands.',
  }, { quoted: msg });
}

/** .private — restricts the bot to allowedNumbers (Owner only) */
export async function handlePrivate(sock, msg) {
  const { isOwner } = await import('../utils/permissions.js');
  if (!isOwner(msg.key.participant ?? msg.key.remoteJid)) return;

  config.private = true;
  await sock.sendMessage(msg.key.remoteJid, {
    text: '🔒 *Bot is now PRIVATE.*\nOnly authorized numbers can use it.',
  }, { quoted: msg });
}

/** .mode — Toggles between Public and Private mode (Owner only) */
export async function handleMode(sock, msg) {
  const { isOwner } = await import('../utils/permissions.js');
  if (!isOwner(msg.key.participant ?? msg.key.remoteJid)) return;

  config.private = !config.private;
  const status = config.private ? 'PRIVATE 🔒' : 'PUBLIC 🔓';
  const desc   = config.private 
    ? 'Only authorized numbers can use it.' 
    : 'Anyone can use the commands.';

  await sock.sendMessage(msg.key.remoteJid, {
    text: `⚙️ *Mode Toggled*\n\nStatus: *${status}*\n${desc}`,
  }, { quoted: msg });
}

/** .ignore [number|@mention] — ignore/blocklist a user (Owner only) */
export async function handleIgnore(sock, msg, args) {
  const { isOwner } = await import('../utils/permissions.js');
  const sender = msg.key.participant ?? msg.key.remoteJid;
  if (!isOwner(sender)) return;

  const jid = msg.key.remoteJid;
  const contextInfo = msg.message?.extendedTextMessage?.contextInfo;
  const mentioned = contextInfo?.mentionedJid || [];
  const quotedParticipant = contextInfo?.participant;

  let target = '';
  let meta = {};

  if (args.length > 0) {
    const rawArg = args.join(' ').trim();
    const digitsOnly = rawArg.replace(/[^\d+]/g, '');
    if (digitsOnly) {
      target = digitsOnly;
      meta.phone = digitsOnly.replace(/\D/g, '');
    }
  } else if (mentioned.length > 0) {
    target = mentioned[0];
    meta.jid = target;
  } else if (quotedParticipant) {
    target = quotedParticipant;
    meta.jid = target;
  }

  // If in a group, try to resolve phone number or name from group metadata
  if (jid.endsWith('@g.us')) {
    try {
      const gmeta = await sock.groupMetadata(jid);
      const targetNum = target.replace(/\D/g, '');
      const participant = gmeta.participants.find(p => 
        p.id === target || p.lid === target || p.jid === target ||
        getNumber(p.id) === targetNum || (p.lid && getNumber(p.lid) === targetNum) || (p.jid && getNumber(p.jid) === targetNum)
      );
      if (participant) {
        if (participant.jid) meta.phone = getNumber(participant.jid);
        if (participant.name || participant.notify) meta.name = participant.name || participant.notify;
      }
    } catch {
      // ignore
    }
  }

  if (!target) {
    await sock.sendMessage(jid, {
      text: '❌ Please specify a phone number, mention a user, or reply to their message.\nExample: `.ignore +1234567890`',
    }, { quoted: msg });
    return;
  }

  const cleanNum = target.replace(/\D/g, '');
  if (isOwner(target) || (meta.phone && isOwner(meta.phone))) {
    await sock.sendMessage(jid, {
      text: '⚠️ You cannot ignore/block the bot owner.',
    }, { quoted: msg });
    return;
  }

  const added = addToBlocklist(cleanNum, meta);
  const mentionJid = meta.jid || (meta.phone ? `${meta.phone}@s.whatsapp.net` : (cleanNum.length > 10 ? `${cleanNum}@s.whatsapp.net` : null));
  const displayText = meta.phone ? `+${meta.phone}` : (cleanNum.length <= 13 ? `+${cleanNum}` : `@${cleanNum}`);

  if (added) {
    await sock.sendMessage(jid, {
      text: `🚫 *Blocked & Ignored*: ${displayText}\nThe bot will now completely ignore all commands and interactions from this user.`,
      mentions: mentionJid ? [mentionJid] : [],
    }, { quoted: msg });
  } else {
    await sock.sendMessage(jid, {
      text: `ℹ️ ${displayText} is already on the ignore list.`,
      mentions: mentionJid ? [mentionJid] : [],
    }, { quoted: msg });
  }
}

/** .unignore [number|@mention] — unignore/unblock a user (Owner only) */
export async function handleUnignore(sock, msg, args) {
  const { isOwner } = await import('../utils/permissions.js');
  const sender = msg.key.participant ?? msg.key.remoteJid;
  if (!isOwner(sender)) return;

  const jid = msg.key.remoteJid;
  const contextInfo = msg.message?.extendedTextMessage?.contextInfo;
  const mentioned = contextInfo?.mentionedJid || [];
  const quotedParticipant = contextInfo?.participant;

  let target = '';
  if (args.length > 0) {
    target = args.join(' ').replace(/[^\d+]/g, '');
  } else if (mentioned.length > 0) {
    target = mentioned[0];
  } else if (quotedParticipant) {
    target = quotedParticipant;
  }

  if (!target) {
    await sock.sendMessage(jid, {
      text: '❌ Please specify a phone number, mention a user, or reply to their message.\nExample: `.unignore +1234567890`',
    }, { quoted: msg });
    return;
  }

  const cleanNum = target.replace(/\D/g, '');
  const removed = removeFromBlocklist(cleanNum);
  if (removed) {
    await sock.sendMessage(jid, {
      text: `✅ *Removed from ignore list*: ${cleanNum.length <= 13 ? '+' + cleanNum : '@' + cleanNum}\nThe bot will now accept commands from this user again.`,
      mentions: [target.includes('@') ? target : `${cleanNum}@s.whatsapp.net`],
    }, { quoted: msg });
  } else {
    await sock.sendMessage(jid, {
      text: `ℹ️ ${cleanNum} was not found on the ignore list.`,
    }, { quoted: msg });
  }
}

/** .ignorelist / .ignored / .blocklist — view all ignored numbers (Owner only) */
export async function handleIgnoreList(sock, msg) {
  const { isOwner } = await import('../utils/permissions.js');
  const sender = msg.key.participant ?? msg.key.remoteJid;
  if (!isOwner(sender)) return;

  const jid = msg.key.remoteJid;
  const list = getBlocklistDetails();

  if (list.length === 0) {
    await sock.sendMessage(jid, {
      text: '📋 *Ignore List is empty.*\nNo users or numbers are currently blocked.',
    }, { quoted: msg });
    return;
  }

  // Attempt to enrich any LIDs with groupMetadata if in a group
  let groupParticipants = [];
  if (jid.endsWith('@g.us')) {
    try {
      const gmeta = await sock.groupMetadata(jid);
      groupParticipants = gmeta.participants || [];
    } catch {
      // ignore
    }
  }

  const mentions = [];
  const lines = list.map((item, i) => {
    let phone = item.phone;
    let name = item.name;

    // Check if we can find this user in group metadata
    if (!phone && groupParticipants.length > 0) {
      const p = groupParticipants.find(gp => 
        gp.id === item.id || gp.lid === item.id || (gp.lid && getNumber(gp.lid) === item.id) ||
        (gp.jid && getNumber(gp.jid) === item.id) || getNumber(gp.id) === item.id
      );
      if (p) {
        if (p.jid) phone = getNumber(p.jid);
        if (p.name || p.notify) name = p.name || p.notify;
      }
    }

    if (item.jid) mentions.push(item.jid);
    else if (phone) mentions.push(`${phone}@s.whatsapp.net`);
    else if (item.id) mentions.push(`${item.id}@lid`);

    if (phone) {
      return `${i + 1}. +${phone}${name ? ` (${name})` : ''} — @${phone}`;
    } else {
      // Fallback: Mention by LID or ID
      return `${i + 1}. @${item.id}${name ? ` (${name})` : ''}`;
    }
  });

  await sock.sendMessage(jid, {
    text: `🚫 *Ignored Users (${list.length}):*\n\n${lines.join('\n')}\n\n_Use \`.unignore <number>\` to unblock._`,
    mentions,
  }, { quoted: msg });
}

/** .disable — disable bot in this chat (Owner only) */
export async function handleDisable(sock, msg) {
  const { isOwner } = await import('../utils/permissions.js');
  const sender = msg.key.participant ?? msg.key.remoteJid;
  if (!isOwner(sender)) return;

  const jid = msg.key.remoteJid;
  const isGroup = jid.endsWith('@g.us');
  const chatType = isGroup ? 'group' : 'DM';

  const disabled = disableChat(jid);
  if (disabled) {
    await sock.sendMessage(jid, {
      text: `🔕 *Bot disabled in this ${chatType}.*\nI won't respond to any commands or messages here anymore.\n\n_Send \`.enable\` from another chat (DM me) or use \`.enable <jid>\` to restore._`,
    }, { quoted: msg });
  } else {
    await sock.sendMessage(jid, {
      text: `ℹ️ Bot is already disabled in this ${chatType}.`,
    }, { quoted: msg });
  }
}

/** .enable [jid] — re-enable bot in this (or another) chat (Owner only) */
export async function handleEnable(sock, msg, args) {
  const { isOwner } = await import('../utils/permissions.js');
  const sender = msg.key.participant ?? msg.key.remoteJid;
  if (!isOwner(sender)) return;

  // If a JID argument is provided, re-enable that specific chat remotely
  const targetJid = args[0] ? args[0].trim() : msg.key.remoteJid;

  const enabled = enableChat(targetJid);
  const jid = msg.key.remoteJid;
  if (enabled) {
    await sock.sendMessage(jid, {
      text: `✅ *Bot re-enabled* in \`${targetJid}\`.\nCommands will work there again.`,
    }, { quoted: msg });
  } else {
    await sock.sendMessage(jid, {
      text: `ℹ️ \`${targetJid}\` wasn't disabled.`,
    }, { quoted: msg });
  }
}

/** .disabledlist / .disabledchats — list all disabled chats (Owner only) */
export async function handleDisabledList(sock, msg) {
  const { isOwner } = await import('../utils/permissions.js');
  const sender = msg.key.participant ?? msg.key.remoteJid;
  if (!isOwner(sender)) return;

  const jid = msg.key.remoteJid;
  const list = getDisabledChats();

  if (list.length === 0) {
    await sock.sendMessage(jid, {
      text: '📋 *No chats are currently disabled.*',
    }, { quoted: msg });
    return;
  }

  const formatted = list.map((chatJid, i) => {
    const type = chatJid.endsWith('@g.us') ? '👥 Group' : '👤 DM';
    return `${i + 1}. ${type}: \`${chatJid}\``;
  }).join('\n');

  await sock.sendMessage(jid, {
    text: `🔕 *Disabled Chats (${list.length}):*\n\n${formatted}\n\n_Use \`.enable <jid>\` to re-enable a specific chat._`,
  }, { quoted: msg });
}

/** .whoami / .jid [@user|number] — display user JID, LID, chat JID, or target person's identity */
export async function handleWhoAmI(sock, msg, args = []) {
  const jid = msg.key.remoteJid;
  const senderJid = msg.key.participant ?? (msg.key.fromMe ? sock.user?.id : jid);
  const isGroup = jid.endsWith('@g.us');
  const senderName = msg.pushName || 'Unknown';
  const senderPhone = getNumber(senderJid);

  const contextInfo = msg.message?.extendedTextMessage?.contextInfo;
  const mentioned = contextInfo?.mentionedJid || [];
  const quotedParticipant = contextInfo?.participant;

  let groupMetadata = null;
  let groupParticipants = [];
  if (isGroup) {
    try {
      groupMetadata = await sock.groupMetadata(jid);
      groupParticipants = groupMetadata?.participants || [];
    } catch {
      // ignore
    }
  }

  // Find info helper for any JID/LID/Phone
  function findParticipantInfo(target) {
    if (!target) return null;
    const cleanDigits = target.replace(/\D/g, '');
    let matched = groupParticipants.find(p => {
      if (p.id === target || p.lid === target || p.jid === target) return true;
      if (cleanDigits && (getNumber(p.id) === cleanDigits || (p.lid && getNumber(p.lid) === cleanDigits) || (p.jid && getNumber(p.jid) === cleanDigits))) {
        return true;
      }
      return false;
    });

    const phone = matched?.id && !matched.id.endsWith('@lid') ? getNumber(matched.id) : (cleanDigits.length >= 10 && cleanDigits.length <= 13 ? cleanDigits : '');
    const lid = matched?.lid ? getNumber(matched.lid) : (target.endsWith('@lid') ? cleanDigits : '');
    const name = matched?.name || matched?.notify || '';

    return {
      phone,
      lid,
      name,
      raw: target,
    };
  }

  // Check if user specifically requested info for a tagged / specified user: .whoami @user
  let targetUser = '';
  if (args.length > 0) {
    const rawArg = args.join(' ').trim();
    const digitsOnly = rawArg.replace(/[^\d+]/g, '');
    if (digitsOnly) targetUser = digitsOnly;
  }
  if (!targetUser && mentioned.length > 0) {
    targetUser = mentioned[0];
  }

  // If specific target user queried via .whoami @user or .jid @user
  if (targetUser) {
    const info = findParticipantInfo(targetUser);
    const lines = [
      `🆔 *WhatsApp Contact Identity*`,
      ``,
      info?.name ? `👤 *Name:* ${info.name}` : null,
      `📱 *Phone Number:* ${info?.phone ? `+${info.phone}` : (targetUser.replace(/\D/g, '').length <= 13 ? `+${targetUser.replace(/\D/g, '')}` : 'N/A')}`,
      `🔑 *Phone JID:* \`${info?.phone ? `${info.phone}@s.whatsapp.net` : targetUser}\``,
      info?.lid ? `🔒 *LID (Linked Identity):* \`${info.lid}@lid\`` : null,
      info?.lid ? `🔢 *LID Number:* \`${info.lid}\`` : null,
      ``,
      `_For .env: add \`${info?.phone || ''}${info?.lid ? `,${info.lid}` : ''}\` to ALLOWED_NUMBERS_`,
    ].filter(Boolean);

    await sock.sendMessage(jid, { text: lines.join('\n') }, { quoted: msg });
    return;
  }

  // Default: self + chat + quoted user (if any)
  const selfInfo = findParticipantInfo(senderJid);
  const selfPhone = selfInfo?.phone || senderPhone;
  const selfLid = selfInfo?.lid || (senderJid.endsWith('@lid') ? getNumber(senderJid) : '');

  const lines = [
    `🆔 *WhatsApp Identity Info*`,
    ``,
    `👤 *Your Name:* ${senderName}`,
    `📱 *Your Phone:* ${selfPhone ? `+${selfPhone}` : 'N/A'}`,
    `🔑 *Your JID:* \`${senderJid}\``,
    selfLid ? `🔒 *Your LID:* \`${selfLid}@lid\`` : null,
    selfLid ? `🔢 *Your LID Number:* \`${selfLid}\`` : null,
    ``,
    isGroup ? `👥 *Group Name:* ${groupMetadata?.subject || 'Group'}` : `💬 *Chat Type:* Direct Message (DM)`,
    `🏷️ *Current Chat JID:* \`${jid}\``,
  ].filter(Boolean);

  if (quotedParticipant) {
    const quotedInfo = findParticipantInfo(quotedParticipant);
    const qPhone = quotedInfo?.phone || getNumber(quotedParticipant);
    const qLid = quotedInfo?.lid || (quotedParticipant.endsWith('@lid') ? getNumber(quotedParticipant) : '');

    lines.push(
      ``,
      `💬 *Quoted Contact:*`,
      quotedInfo?.name ? `👤 *Name:* ${quotedInfo.name}` : null,
      `📱 *Phone:* ${qPhone ? `+${qPhone}` : 'N/A'}`,
      `🔑 *JID:* \`${quotedParticipant}\``,
      qLid ? `🔒 *LID:* \`${qLid}@lid\`` : null,
      qLid ? `🔢 *LID Number:* \`${qLid}\`` : null,
      `_Tip for .env: add \`${qPhone || ''}${qLid ? `,${qLid}` : ''}\` to ALLOWED_NUMBERS_`
    );
  }

  lines.push(
    ``,
    `_Usage:_`,
    `› \`.whoami\` — View your own JID & chat JID`,
    `› \`.whoami @user\` — View tagged user's JID & LID`,
    `› Reply to a message with \`.whoami\` — View quoted user's JID & LID`
  );

  await sock.sendMessage(jid, { text: lines.filter(Boolean).join('\n') }, { quoted: msg });
}

/** .disablecmd <cmd> — globally disable a command or feature (Owner only) */
export async function handleDisableCommand(sock, msg, args) {
  const { isOwner } = await import('../utils/permissions.js');
  const sender = msg.key.participant ?? msg.key.remoteJid;
  if (!isOwner(sender, sock)) return;

  const jid = msg.key.remoteJid;
  const cmd = (args[0] || '').trim();

  if (!cmd) {
    await sock.sendMessage(jid, {
      text: '❌ Please specify a command to disable.\nExample: `.disablecmd ai` or `.disablecmd give`',
    }, { quoted: msg });
    return;
  }

  const disabled = disableCommand(cmd);
  if (disabled) {
    await sock.sendMessage(jid, {
      text: `🛑 *Command Disabled Globally:* \`${disabled}\`\nThe bot will no longer respond to or execute this command/feature anywhere.`,
    }, { quoted: msg });
  } else {
    await sock.sendMessage(jid, {
      text: `ℹ️ Command \`${cmd}\` is already disabled.`,
    }, { quoted: msg });
  }
}

/** .enablecmd <cmd> — globally re-enable a command or feature (Owner only) */
export async function handleEnableCommand(sock, msg, args) {
  const { isOwner } = await import('../utils/permissions.js');
  const sender = msg.key.participant ?? msg.key.remoteJid;
  if (!isOwner(sender, sock)) return;

  const jid = msg.key.remoteJid;
  const cmd = (args[0] || '').trim();

  if (!cmd) {
    await sock.sendMessage(jid, {
      text: '❌ Please specify a command to enable.\nExample: `.enablecmd ai` or `.enablecmd give`',
    }, { quoted: msg });
    return;
  }

  const enabled = enableCommand(cmd);
  if (enabled) {
    await sock.sendMessage(jid, {
      text: `✅ *Command Enabled Globally:* \`${enabled}\`\nThis feature is now active again.`,
    }, { quoted: msg });
  } else {
    await sock.sendMessage(jid, {
      text: `ℹ️ Command \`${cmd}\` wasn't disabled.`,
    }, { quoted: msg });
  }
}

/** .cmdlist / .disabledcmds — list all globally disabled commands (Owner only) */
export async function handleDisabledCommandsList(sock, msg) {
  const { isOwner } = await import('../utils/permissions.js');
  const sender = msg.key.participant ?? msg.key.remoteJid;
  if (!isOwner(sender, sock)) return;

  const jid = msg.key.remoteJid;
  const list = getDisabledCommands();

  if (list.length === 0) {
    await sock.sendMessage(jid, {
      text: '📋 *No commands are currently disabled.* All features are active.',
    }, { quoted: msg });
    return;
  }

  const formatted = list.map((cmd, i) => `${i + 1}. \`${cmd}\``).join('\n');
  await sock.sendMessage(jid, {
    text: `🛑 *Globally Disabled Commands (${list.length}):*\n\n${formatted}\n\n_Use \`.enablecmd <cmd>\` to re-enable._`,
  }, { quoted: msg });
}
