import makeWASocket, {
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
} from "@whiskeysockets/baileys";
import { Boom } from "@hapi/boom";
import pino from "pino";
import qrcode from "qrcode-terminal";
import express from "express";
import axios from "axios";

const PORT = 3002;
const TARGET_GROUP_NAME = "Lynq - 25";
const PYTHON_BRAIN_URL = "http://localhost:5001/webhook";

const logger = pino({ level: "silent" });

// Helper to check if a chat is a group
function isGroup(jid) {
  return jid?.endsWith("@g.us");
}

// Helper to safely extract text from various WhatsApp message types
function extractText(msg) {
  const content = msg?.message;
  if (!content) return null;
  if (content.conversation) return content.conversation;
  if (content.extendedTextMessage?.text) return content.extendedTextMessage.text;
  if (content.imageMessage?.caption) return content.imageMessage.caption;
  if (content.videoMessage?.caption) return content.videoMessage.caption;
  return null;
}

let sock = null;
let isConnected = false;
let targetGroupJid = null;

// Find the internal ID for your specific group
async function resolveTargetGroupJid() {
  try {
    const groups = await sock.groupFetchAllParticipating();
    const allGroups = Object.values(groups || {});
    const match = allGroups.find(
      (group) =>
        group.subject === TARGET_GROUP_NAME ||
        group.notify === TARGET_GROUP_NAME
    );

    targetGroupJid = match?.id ?? null;
    if (targetGroupJid) {
      console.log(`🎯 Locked onto Group: ${TARGET_GROUP_NAME}`);
    } else {
      console.log(`❌ Target group not found: "${TARGET_GROUP_NAME}"`);
    }
  } catch (err) {
    console.error("Failed to fetch groups:", err.message);
  }
}

async function connectToWhatsApp() {
  const { state, saveCreds } = await useMultiFileAuthState("auth_info_baileys");
  const { version } = await fetchLatestBaileysVersion();

  sock = makeWASocket({
    version,
    logger,
    auth: state,
    printQRInTerminal: false,
  });

  sock.ev.on("creds.update", saveCreds);

  // -------------------------------------------------------
  // CONNECTION HANDLER
  // -------------------------------------------------------
  sock.ev.on("connection.update", async (update) => {
    const { connection, lastDisconnect, qr } = update;
    if (qr) {
      console.log("\n📱 Scan QR to connect:\n");
      qrcode.generate(qr, { small: true });
    }
    if (connection === "open") {
      isConnected = true;
      console.log("✅ Connected to WhatsApp!\n");
      await resolveTargetGroupJid();
    }
    if (connection === "close") {
      isConnected = false;
      const reason = new Boom(lastDisconnect?.error)?.output?.statusCode;
      if (reason !== DisconnectReason.loggedOut) {
        setTimeout(connectToWhatsApp, 3000);
      } else {
        console.log("Logged out. Delete auth_info_baileys folder and restart.");
      }
    }
  });

  // -------------------------------------------------------
  // INCOMING MESSAGE ROUTER
  // -------------------------------------------------------
  sock.ev.on("messages.upsert", async ({ messages, type }) => {
    console.log(`\n🛎️  [PING] WhatsApp sent an event! Type: ${type}`);

    if (type !== "notify") return;

    for (const msg of messages) {
      const jid = msg.key.remoteJid;

      console.log(`📡 [INCOMING] Message from: ${jid} | fromMe: ${msg.key.fromMe}`);

      if (msg.key.fromMe) {
        console.log(`🛑 [IGNORED] Message was sent by you.`);
        continue;
      }

      if (!jid) continue;

      const text = extractText(msg);

      if (!text) {
        console.log(`🛑 [IGNORED] No readable text found.`);
        console.log(JSON.stringify(msg.message, null, 2));
        continue;
      }

      const isMsgGroup = isGroup(jid);
      const senderName = msg.pushName || "Someone";
      const messageId = msg.key.id; // ← WhatsApp message ID for deletion tracking

      // -------------------------------------------------------------
      // SCENARIO 1: SILENT LISTENER (Message is from Target Group)
      // -------------------------------------------------------------
      if (isMsgGroup && jid === targetGroupJid) {
        console.log(`👂 [GROUP] ${senderName}: ${text}`);
        try {
          await axios.post(PYTHON_BRAIN_URL, {
            type: "group_sync",
            senderName: senderName,
            text: text,
            messageId: messageId,  // ← passed so Python can store it for deletion tracking
          });
        } catch (e) {
          // Fails silently if Python isn't running yet
        }
      }
      // -------------------------------------------------------------
      // SCENARIO 2: CONCIERGE (Message is a Private DM)
      // -------------------------------------------------------------
      else if (!isMsgGroup) {
        console.log(`💬 [DM] Question received from ${jid}`);
        try {
          await axios.post(PYTHON_BRAIN_URL, {
            type: "dm_request",
            senderJID: jid,
            text: text,
          });
        } catch (e) {
          console.log("⚠️  Python Brain offline. Is it running on port 5001?");
        }
      }
      // Messages from other groups are completely ignored.
    }
  });

  // -------------------------------------------------------
  // DELETION HANDLER
  // -------------------------------------------------------
  sock.ev.on("messages.update", async (updates) => {
    for (const update of updates) {
      // Baileys marks deletions with messageStubType === 1
      if (update.update?.messageStubType === 1) {
        const deletedMsgId = update.key.id;
        const fromJid = update.key.remoteJid;

        // Only care about deletions from the target group
        if (fromJid !== targetGroupJid) continue;

        console.log(`🗑️  [DELETE] Message deleted: ${deletedMsgId}`);
        try {
          await axios.post(PYTHON_BRAIN_URL, {
            type: "message_deleted",
            messageId: deletedMsgId,
          });
        } catch (e) {
          console.log("⚠️  Python Brain offline. Could not log deletion.");
        }
      }
    }
  });
}

// -------------------------------------------------------
// EXPRESS SERVER (For Python to send messages back)
// -------------------------------------------------------
const app = express();
app.use(express.json());

app.post("/send", async (req, res) => {
  const { text, to } = req.body;

  if (!text || !to)
    return res.status(400).json({ error: "Missing text or destination" });
  if (!sock || !isConnected)
    return res.status(503).json({ error: "WhatsApp disconnected" });

  try {
    await sock.sendMessage(to, { text });
    console.log(`📤 Replied to DM: "${text}"`);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get("/health", (req, res) => {
  res.json({
    status: isConnected ? "connected" : "disconnected",
    monitoring: TARGET_GROUP_NAME,
    groupJid: targetGroupJid,
  });
});

app.listen(PORT, () => {
  console.log(`🚀 Node Engine running on http://localhost:${PORT}`);
});

connectToWhatsApp();