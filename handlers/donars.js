import config from '../config.js';
import {
  isOwner,
  getNumber,
  registerLidPhone,
} from '../utils/permissions.js';
import { getStats } from '../utils/stats.js';
import {
  addDonar,
  removeDonar,
  getSortedDonars,
  getTotalDonarCount,
} from '../utils/donarStore.js';

const TOP_LIMIT = 5;

const RANK_TIERS = [
  { badge: '👑', title: 'Grand Patron' },
  { badge: '🥈', title: 'Diamond Patron' },
  { badge: '🥉', title: 'Gold Patron' },
  { badge: '💎', title: 'Silver Supporter' },
  { badge: '⭐', title: 'Bronze Supporter' },
];

const DEFAULT_TIER = { badge: '🎖️', title: 'Supporter' };

function getTierForRank(rank) {
  return RANK_TIERS[rank - 1] || DEFAULT_TIER;
}

function checkOwner(sock, msg) {
  const sender = msg.key.participant ?? (msg.key.fromMe ? sock.user?.id : msg.key.remoteJid);
  const botLid = sock.user?.lid ?? '';
  const senderLidMatchesOwner = sender?.endsWith('@lid') && botLid
    ? getNumber(sender) === getNumber(botLid)
    : false;
  return Boolean(msg.key.fromMe || senderLidMatchesOwner || isOwner(sender, sock));
}

/**
 * Resolve a WhatsApp JID's best display name and phone-normalized JID (if available).
 */
async function resolveTargetIdentity(sock, chatJid, targetJid) {
  let resolvedJid = targetJid;
  let resolvedName = '';
  const targetNum = getNumber(targetJid);

  if (chatJid.endsWith('@g.us')) {
    try {
      const meta = await sock.groupMetadata(chatJid);
      const participants = meta?.participants || [];
      const match = participants.find(p =>
        p.id === targetJid ||
        p.lid === targetJid ||
        p.jid === targetJid ||
        (targetNum && (
          getNumber(p.id) === targetNum ||
          (p.lid && getNumber(p.lid) === targetNum) ||
          (p.jid && getNumber(p.jid) === targetNum)
        ))
      );

      if (match) {
        const phoneCandidate =
          (match.jid && !match.jid.endsWith('@lid') && match.jid) ||
          (match.id && !match.id.endsWith('@lid') && match.id) ||
          null;
        const lidCandidate =
          (match.lid && match.lid.endsWith('@lid') && match.lid) ||
          (match.id && match.id.endsWith('@lid') && match.id) ||
          (targetJid.endsWith('@lid') ? targetJid : null);

        if (phoneCandidate && lidCandidate) {
          registerLidPhone(getNumber(phoneCandidate), getNumber(lidCandidate));
        }
        if (phoneCandidate) {
          resolvedJid = phoneCandidate;
        }
        resolvedName = match.name || match.notify || '';
      }
    } catch {
      // ignore metadata lookup failures
    }
  }

  if (!resolvedName) {
    const users = getStats()?.users || {};
    const statsEntry =
      users[resolvedJid] ||
      users[targetJid] ||
      Object.entries(users).find(([k]) => targetNum && getNumber(k) === targetNum)?.[1];
    if (statsEntry?.name) {
      resolvedName = statsEntry.name;
    }
  }

  if (!resolvedName) {
    resolvedName = getNumber(resolvedJid) || resolvedJid.split('@')[0];
  }

  return { jid: resolvedJid, name: resolvedName };
}

function parseAmount(raw = '') {
  const cleaned = String(raw)
    .replace(/[₹,\s]/g, '')
    .replace(/^(?:rs\.?|inr)/i, '')
    .replace(/(?:rs\.?|inr)$/i, '')
    .trim();

  if (!/^\d+(?:\.\d{1,2})?$/.test(cleaned)) return null;
  const val = Number(cleaned);
  return Number.isFinite(val) && val > 0 ? val : null;
}

function formatLeaderboardLines(list) {
  const mentions = [];
  const lines = list.map((donor, idx) => {
    const rank = idx + 1;
    const { badge, title } = getTierForRank(rank);

    let display;
    if (donor.jid) {
      mentions.push(donor.jid);
      display = `@${donor.jid.split('@')[0].split(':')[0]}`;
    } else {
      display = `*${donor.name}*`;
    }

    return `${badge} *#${rank}* — ${display} • _${title}_`;
  });

  return { lines, mentions };
}

/**
 * .donaradd <name | @user> | <amount₹>  (Owner only)
 */
export async function handleDonarAdd(sock, msg, args = []) {
  if (!checkOwner(sock, msg)) return;

  const jid = msg.key.remoteJid;
  const p = config.prefix;
  const rawInput = args.join(' ').trim();
  const contextInfo = msg.message?.extendedTextMessage?.contextInfo;
  const mentioned = contextInfo?.mentionedJid || [];
  const quotedParticipant = contextInfo?.participant || '';

  if (!rawInput) {
    await sock.sendMessage(jid, {
      text: [
        `❌ *Usage:* \`${p}donaradd <name or @user> | <amount>₹\``,
        `_Examples:_`,
        `› \`${p}donaradd Rahul | 100₹\``,
        `› \`${p}donaradd @user | 250₹\``,
      ].join('\n'),
    }, { quoted: msg });
    return;
  }

  const pipeIdx = rawInput.lastIndexOf('|');
  if (pipeIdx === -1) {
    await sock.sendMessage(jid, {
      text: `❌ Missing \`|\` separator.\n*Example:* \`${p}donaradd @user | 100₹\``,
    }, { quoted: msg });
    return;
  }

  const rawTarget = rawInput.slice(0, pipeIdx).trim();
  const rawAmount = rawInput.slice(pipeIdx + 1).trim();
  const amount = parseAmount(rawAmount);

  if (amount === null) {
    await sock.sendMessage(jid, {
      text: `❌ Invalid donation amount: \`${rawAmount || '(empty)'}\`\n*Example:* \`${p}donaradd @user | 100₹\``,
    }, { quoted: msg });
    return;
  }

  let donorJid = null;
  let donorName = '';

  if (mentioned.length > 0) {
    const resolved = await resolveTargetIdentity(sock, jid, mentioned[0]);
    donorJid = resolved.jid;
    donorName = resolved.name;
  } else if (!rawTarget && quotedParticipant) {
    const resolved = await resolveTargetIdentity(sock, jid, quotedParticipant);
    donorJid = resolved.jid;
    donorName = resolved.name;
  } else {
    donorName = rawTarget.replace(/^@+/, '').trim();
  }

  if (!donorJid && !donorName) {
    await sock.sendMessage(jid, {
      text: `❌ Please provide a donor name or tag a user.\n*Example:* \`${p}donaradd @user | 100₹\``,
    }, { quoted: msg });
    return;
  }

  const { entry, isUpdate, rank } = addDonar({
    jid: donorJid,
    name: donorName,
    amount,
  });

  const display = entry.jid
    ? `@${entry.jid.split('@')[0].split(':')[0]}`
    : `*${entry.name}*`;

  await sock.sendMessage(jid, {
    text: [
      isUpdate ? `✅ *Donor Updated!*` : `✅ *Donor Added!*`,
      `👤 *Supporter:* ${display}`,
      `💰 *Total Recorded:* ${entry.amount}₹`,
      `🏆 *Current Rank:* #${rank}`,
    ].join('\n'),
    mentions: entry.jid ? [entry.jid] : [],
  }, { quoted: msg });
}

/**
 * .donardel <name or @user>  (Owner only)
 */
export async function handleDonarDelete(sock, msg, args = []) {
  if (!checkOwner(sock, msg)) return;

  const jid = msg.key.remoteJid;
  const p = config.prefix;
  const contextInfo = msg.message?.extendedTextMessage?.contextInfo;
  const mentioned = contextInfo?.mentionedJid || [];
  const quotedParticipant = contextInfo?.participant || '';
  const rawName = args.join(' ').trim();

  let targetJid = null;
  let targetName = '';

  if (mentioned.length > 0) {
    const resolved = await resolveTargetIdentity(sock, jid, mentioned[0]);
    targetJid = resolved.jid;
    targetName = resolved.name;
  } else if (!rawName && quotedParticipant) {
    const resolved = await resolveTargetIdentity(sock, jid, quotedParticipant);
    targetJid = resolved.jid;
    targetName = resolved.name;
  } else {
    targetName = rawName.replace(/^@+/, '').trim();
  }

  if (!targetJid && !targetName) {
    await sock.sendMessage(jid, {
      text: [
        `❌ *Usage:* \`${p}donardel <name or @user>\``,
        `_Examples:_`,
        `› \`${p}donardel Rahul\``,
        `› \`${p}donardel @user\``,
      ].join('\n'),
    }, { quoted: msg });
    return;
  }

  const removed = removeDonar({ jid: targetJid, name: targetName });
  if (!removed) {
    await sock.sendMessage(jid, {
      text: `ℹ️ Donor not found on the leaderboard.`,
    }, { quoted: msg });
    return;
  }

  const display = removed.jid
    ? `@${removed.jid.split('@')[0].split(':')[0]}`
    : `*${removed.name}*`;

  await sock.sendMessage(jid, {
    text: `🗑️ *Removed donor:* ${display}`,
    mentions: removed.jid ? [removed.jid] : [],
  }, { quoted: msg });
}

/**
 * .donars — show Top 5 donors (names + classifications only, no amounts)
 */
export async function handleDonars(sock, msg, args = []) {
  if (args[0]?.toLowerCase() === 'all') {
    return handleAllDonars(sock, msg);
  }

  const jid = msg.key.remoteJid;
  const p = config.prefix;
  const total = getTotalDonarCount();

  if (total === 0) {
    await sock.sendMessage(jid, {
      text: `🏆 *Donation Leaderboard*\n\n_No donors recorded yet! Type \`${p}donate\` to be the first supporter._`,
    }, { quoted: msg });
    return;
  }

  const top = getSortedDonars(TOP_LIMIT);
  const { lines, mentions } = formatLeaderboardLines(top);

  const footer = total > TOP_LIMIT
    ? `_Showing top ${TOP_LIMIT} of ${total} donors • Use \`${p}alldonars\` to see all_`
    : `_Total supporters: ${total} • Type \`${p}donate\` to support_`;

  await sock.sendMessage(jid, {
    text: [
      `🏆 *Donation Leaderboard (Top ${Math.min(TOP_LIMIT, total)})*`,
      `_Thank you for keeping ${config.botName} alive!_`,
      ``,
      ...lines,
      ``,
      footer,
    ].join('\n'),
    mentions,
  }, { quoted: msg });
}

/**
 * .alldonars — show every recorded donor (names + classifications only, no amounts)
 */
export async function handleAllDonars(sock, msg) {
  const jid = msg.key.remoteJid;
  const p = config.prefix;
  const all = getSortedDonars();

  if (all.length === 0) {
    await sock.sendMessage(jid, {
      text: `🏆 *All Donors*\n\n_No donors recorded yet! Type \`${p}donate\` to be the first supporter._`,
    }, { quoted: msg });
    return;
  }

  const { lines, mentions } = formatLeaderboardLines(all);

  await sock.sendMessage(jid, {
    text: [
      `🏆 *All Donors (${all.length})*`,
      `_Every supporter who helped keep ${config.botName} alive!_`,
      ``,
      ...lines,
      ``,
      `_Type \`${p}donate\` to support_`,
    ].join('\n'),
    mentions,
  }, { quoted: msg });
}
