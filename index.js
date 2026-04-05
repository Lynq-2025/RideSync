import makeWASocket, {
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
} from "@whiskeysockets/baileys";
import { Boom } from "@hapi/boom";
import pino from "pino";
import qrcode from "qrcode-terminal";
import express from "express";

const PORT = 3002;
const TARGET_GROUP_NAME = "WhatsApp thingy Lynq";

const logger = pino({ level: "silent" });

function phoneFromJid(jid) {
  return jid?.split("@")[0] ?? null;
}

function isGroup(jid) {
  return jid?.endsWith("@g.us");
}

function unwrapMessageContent(message) {
  if (!message) return null;

  if (message.ephemeralMessage?.message) {
    return unwrapMessageContent(message.ephemeralMessage.message);
  }

  if (message.viewOnceMessage?.message) {
    return unwrapMessageContent(message.viewOnceMessage.message);
  }

  if (message.viewOnceMessageV2?.message) {
    return unwrapMessageContent(message.viewOnceMessageV2.message);
  }

  if (message.viewOnceMessageV2Extension?.message) {
    return unwrapMessageContent(message.viewOnceMessageV2Extension.message);
  }

  if (message.documentWithCaptionMessage?.message) {
    return unwrapMessageContent(message.documentWithCaptionMessage.message);
  }

  return message;
}

function extractTextFromContent(content) {
  if (!content) return null;

  return (
    content.conversation ||
    content.extendedTextMessage?.text ||
    content.imageMessage?.caption ||
    content.videoMessage?.caption ||
    content.documentMessage?.caption ||
    null
  );
}

function extractText(msg) {
  const content = unwrapMessageContent(msg?.message);
  return extractTextFromContent(content);
}

function formatPhoneFromJid(jid) {
  const phone = phoneFromJid(jid);
  if (!phone) return "unavailable";
  if (!/^\d+$/.test(phone)) return "unavailable";
  return `+${phone}`;
}

function getSenderInfo(key) {
  if (key?.fromMe) {
    return {
      preferredJid: "you",
      rawJid: "you",
      phone: "you",
    };
  }

  const preferredJid = key?.participantAlt || key?.participant || null;
  const rawJid = key?.participant || null;

  return {
    preferredJid,
    rawJid,
    phone:
      formatPhoneFromJid(preferredJid) !== "unavailable"
        ? formatPhoneFromJid(preferredJid)
        : formatPhoneFromJid(rawJid),
  };
}

const messageStore = new Map();

function rememberMessage(messageId, data) {
  if (!messageId) return;
  messageStore.set(messageId, data);

  if (messageStore.size > 5000) {
    const oldestKey = messageStore.keys().next().value;
    if (oldestKey) messageStore.delete(oldestKey);
  }
}

let sock = null;
let isConnected = false;
let targetGroupJid = null;
let resolveGroupPromise = null;
let reconnectTimer = null;

function scheduleReconnect() {
  if (reconnectTimer) return;

  reconnectTimer = setTimeout(async () => {
    reconnectTimer = null;
    try {
      await connectToWhatsApp();
    } catch (err) {
      console.error("Reconnect error:", err?.message ?? err);
      scheduleReconnect();
    }
  }, 3000);
}

async function resolveTargetGroupJid(force = false) {
  if (!sock) return null;
  if (targetGroupJid && !force) return targetGroupJid;
  if (resolveGroupPromise && !force) return resolveGroupPromise;

  resolveGroupPromise = (async () => {
    try {
      const groups = await sock.groupFetchAllParticipating();
      const allGroups = Object.values(groups || {});

      const match = allGroups.find(
        (group) =>
          group?.subject === TARGET_GROUP_NAME ||
          group?.notify === TARGET_GROUP_NAME
      );

      targetGroupJid = match?.id ?? null;

      if (targetGroupJid) {
        console.log(`🎯 Target group resolved: ${TARGET_GROUP_NAME}`);
        console.log(`   JID  : ${targetGroupJid}\n`);
      } else {
        console.log(`❌ Group not found: "${TARGET_GROUP_NAME}"\n`);
      }

      return targetGroupJid;
    } catch (err) {
      console.error(`Failed to resolve target group: ${err?.message ?? err}\n`);
      return targetGroupJid;
    } finally {
      resolveGroupPromise = null;
    }
  })();

  return resolveGroupPromise;
}

async function connectToWhatsApp() {
  const { state, saveCreds } = await useMultiFileAuthState("auth_info_baileys");
  const { version } = await fetchLatestBaileysVersion();

  sock = makeWASocket({
    version,
    logger,
    auth: {
      creds: state.creds,
      keys: makeCacheableSignalKeyStore(state.keys, logger),
    },
    printQRInTerminal: false,
  });

  sock.ev.on("creds.update", saveCreds);

  sock.ev.on("connection.update", async ({ connection, lastDisconnect, qr }) => {
    if (qr) {
      console.log("\n📱 Scan QR to connect:\n");
      qrcode.generate(qr, { small: true });
    }

    if (connection === "open") {
      isConnected = true;
      console.log("✅ Connected! Monitoring group messages...\n");
      await resolveTargetGroupJid();
    }

    if (connection === "close") {
      isConnected = false;
      const reason = new Boom(lastDisconnect?.error)?.output?.statusCode;

      if (reason !== DisconnectReason.loggedOut) {
        scheduleReconnect();
      } else {
        console.log("Logged out. Delete auth_info_baileys and scan again.");
      }
    }
  });

  // ── New messages from target group ───────────────────────────────────────
  sock.ev.on("messages.upsert", async ({ messages, type }) => {
    if (type !== "notify") return;

    for (const msg of messages) {
      const jid = msg?.key?.remoteJid;
      if (!isGroup(jid)) continue;
      if (!targetGroupJid) continue;
      if (jid !== targetGroupJid) continue;

      const sender = getSenderInfo(msg.key);
      const text = extractText(msg);
      const cachedText = text ?? "[non-text message]";
      const ts = Number(msg.messageTimestamp) || 0;
      const senderLabel = msg.key.fromMe ? "You" : (msg.pushName || "Unknown");
      const senderJidForLog = sender.preferredJid || sender.rawJid || "unknown";

      rememberMessage(msg.key.id, {
        text: cachedText,
        fromMe: msg.key.fromMe,
        jid,
        senderName: senderLabel,
        senderPhone: sender.phone,
        senderJid: senderJidForLog,
        timestamp: ts,
      });

      console.log("─".repeat(50));
      console.log(`📩 ${msg.key.fromMe ? "You → Group" : "Group message"}`);
      console.log(`   Group  : ${TARGET_GROUP_NAME}`);
      console.log(`   Name   : ${senderLabel}`);
      console.log(`   Phone  : ${sender.phone}`);
      console.log(`   JID    : ${senderJidForLog}`);
      console.log(`   MsgID  : ${msg.key.id}`);
      console.log(`   Text   : "${cachedText}"`);
      console.log(`   Time   : ${new Date(ts * 1000).toLocaleString()}`);
    }
  });

  // ── Edit / Delete in target group ────────────────────────────────────────
  sock.ev.on("messages.update", (updates) => {
    for (const update of updates) {
      const jid = update?.key?.remoteJid;
      if (!isGroup(jid)) continue;
      if (!targetGroupJid) continue;
      if (jid !== targetGroupJid) continue;

      const stored = update.key?.id ? messageStore.get(update.key.id) : null;
      const sender = getSenderInfo(update.key);
      const senderLabel = stored?.senderName || (update.key.fromMe ? "You" : "Unknown");
      const senderPhone = stored?.senderPhone || sender.phone;
      const senderJidForLog =
        stored?.senderJid ||
        sender.preferredJid ||
        sender.rawJid ||
        "unknown";

      if (update.update?.messageStubType === 1) {
        console.log("─".repeat(50));
        console.log(`🗑️  Message deleted`);
        console.log(`   Group  : ${TARGET_GROUP_NAME}`);
        console.log(`   Name   : ${senderLabel}`);
        console.log(`   Phone  : ${senderPhone}`);
        console.log(`   JID    : ${senderJidForLog}`);
        console.log(`   MsgID  : ${update.key.id}`);
        console.log(`   Text   : "${stored?.text ?? "[original message not cached]"}"`);

        if (update.key.id) {
          messageStore.delete(update.key.id);
        }
      }

      const editedPayload = update.update?.message?.editedMessage?.message;
      if (editedPayload) {
        const newText =
          extractText({ message: editedPayload }) ?? "[non-text message]";
        const oldText = stored?.text ?? "[original message not cached]";

        console.log("─".repeat(50));
        console.log(`✏️  Message edited`);
        console.log(`   Group  : ${TARGET_GROUP_NAME}`);
        console.log(`   Name   : ${senderLabel}`);
        console.log(`   Phone  : ${senderPhone}`);
        console.log(`   JID    : ${senderJidForLog}`);
        console.log(`   MsgID  : ${update.key.id}`);
        console.log(`   From   : "${oldText}"`);
        console.log(`   To     : "${newText}"`);

        if (update.key.id) {
          rememberMessage(update.key.id, {
            text: newText,
            fromMe: stored?.fromMe ?? update.key.fromMe,
            jid: stored?.jid ?? jid,
            senderName: senderLabel,
            senderPhone,
            senderJid: senderJidForLog,
            timestamp: stored?.timestamp ?? 0,
          });
        }
      }
    }
  });
}

// ── Express ─────────────────────────────────────────────────────────────────

const app = express();
app.use(express.json());

// Send a message to the target group
app.post("/send", async (req, res) => {
  const { text } = req.body;

  if (!text) return res.status(400).json({ error: "text is required" });
  if (!sock || !isConnected) return res.status(503).json({ error: "Socket not ready" });
  if (!targetGroupJid) return res.status(503).json({ error: "Target group not resolved" });

  try {
    await sock.sendMessage(targetGroupJid, { text });
    console.log(`📤 Sent to ${TARGET_GROUP_NAME}: "${text}"`);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get("/health", (_, res) => {
  res.json({
    status: isConnected ? "connected" : "disconnected",
    monitoring: TARGET_GROUP_NAME,
    groupJid: targetGroupJid,
  });
});

app.listen(PORT, () => {
  console.log(`🚀 RideSync (group monitor) on http://localhost:${PORT}\n`);
});

connectToWhatsApp().catch((err) => {
  console.error("Startup error:", err?.message ?? err);
  scheduleReconnect();
});