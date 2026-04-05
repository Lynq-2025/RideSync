# RideSync — WhatsApp Group Monitor

A Node.js-based WhatsApp group monitor built using **Baileys** and **Express**.

It connects to your WhatsApp account, resolves a target group by name, and then:

- monitors that group in real time
- prints every message live in the terminal
- shows sender name, phone/JID, message text, and timestamp
- tracks message edits
- tracks deleted messages
- exposes HTTP endpoints to send messages to the group and check health

---

## Features

- WhatsApp login via QR code
- Persistent auth using local session files
- Real-time monitoring of a target WhatsApp group
- Group resolution by group name
- Logs:
  - sender name
  - sender phone number when available
  - sender JID
  - message ID
  - message text
  - timestamp
- Detects:
  - deleted messages
  - edited messages (`from -> to`)
- Express API:
  - `POST /send` → send a message to the target group
  - `GET /health` → check bot connection status

---

## Tech Stack

- **Node.js**
- **Baileys** (`@whiskeysockets/baileys`)
- **Express**
- **Pino**
- **qrcode-terminal**
- **@hapi/boom**

---

## Project Structure

```bash
.
├── index.js
├── package.json
└── auth_info_baileys/   # created automatically after first login
```

---

## Installation

### 1. Clone the project

```bash
git clone <your-repo-url>
cd RideSync
```

### 2. Install dependencies

```bash
npm install
```

If needed, install these explicitly:

```bash
npm install @whiskeysockets/baileys @hapi/boom pino qrcode-terminal express
```

---

## Configuration

Inside `index.js`, set the target group name:

```js
const TARGET_GROUP_NAME = "WhatsApp thingy Lynq";
```

Also ensure the port is what you want:

```js
const PORT = 3002;
```

---

## Running the Project

Start the app with:

```bash
node index.js
```

On first run:

- a QR code will appear in the terminal
- scan it using **WhatsApp → Settings → Linked Devices**
- once connected, the bot will resolve the target group and start monitoring it

---

## Example Terminal Output

```text
🚀 RideSync (group monitor) on http://localhost:3002

📱 Scan QR to connect:

✅ Connected! Monitoring group messages...

🎯 Target group resolved: WhatsApp thingy Lynq
   JID  : 120363408222426680@g.us
```

When a message is received:

```text
--------------------------------------------------
📩 Group message
   Group  : WhatsApp thingy Lynq
   Name   : John
   Phone  : +919876543210
   JID    : 919876543210@s.whatsapp.net
   MsgID  : ABC123XYZ
   Text   : "Hello everyone"
   Time   : 4/5/2026, 9:45:10 PM
```

When a message is deleted:

```text
--------------------------------------------------
🗑️  Message deleted
   Group  : WhatsApp thingy Lynq
   Name   : John
   Phone  : +919876543210
   JID    : 919876543210@s.whatsapp.net
   MsgID  : ABC123XYZ
   Text   : "Hello everyone"
```

When a message is edited:

```text
--------------------------------------------------
✏️  Message edited
   Group  : WhatsApp thingy Lynq
   Name   : John
   Phone  : +919876543210
   JID    : 919876543210@s.whatsapp.net
   MsgID  : ABC123XYZ
   From   : "Helo everyone"
   To     : "Hello everyone"
```

---

## API Endpoints

### `GET /health`

Returns current bot health and target group info.

#### Example request

```bash
curl http://localhost:3002/health
```

#### Example response

```json
{
  "status": "connected",
  "monitoring": "WhatsApp thingy Lynq",
  "groupJid": "120363408222426680@g.us"
}
```

---

### `POST /send`

Sends a message to the resolved target group.

#### Example request

```bash
curl -X POST http://localhost:3002/send \
  -H "Content-Type: application/json" \
  -d "{\"text\":\"Hello from RideSync\"}"
```

#### Example response

```json
{
  "success": true
}
```

---

## How It Works

### 1. WhatsApp authentication

The bot uses Baileys multi-file auth state:

- session credentials are stored locally in `auth_info_baileys/`
- you only need to scan the QR once unless logged out

### 2. Group resolution

After connection, the bot fetches your participating groups and matches:

```js
const TARGET_GROUP_NAME = "WhatsApp thingy Lynq";
```

It then stores the actual group JID internally.

### 3. Real-time message monitoring

The bot listens to:

```js
sock.ev.on("messages.upsert", ...)
```

This is used to detect and print new incoming group messages live.

### 4. Edit and delete tracking

The bot caches messages in memory using a `Map`, so when WhatsApp sends an update event, it can show:

- deleted message text
- previous vs edited content

### 5. Outbound messaging

The Express endpoint `/send` allows another service or script to send a message to the monitored group.

---

## Important Notes

- Phone numbers may sometimes show as `unavailable` because WhatsApp/Baileys can expose sender IDs as LIDs instead of raw phone-number JIDs.
- Old messages sent before the script started may not be available for delete/edit comparison.
- If the target group name changes, update:

```js
const TARGET_GROUP_NAME = "..."
```

- Keep `auth_info_baileys/` private. It contains your WhatsApp session credentials.

---

## Troubleshooting

### Group not found

If you see:

```text
❌ Group not found: "WhatsApp thingy Lynq"
```

Check:

- the group name matches exactly
- your WhatsApp account is actually a member of that group

### QR code keeps appearing

This usually means the auth session was not saved properly.

Try:

- deleting `auth_info_baileys/`
- restarting the app
- rescanning the QR

### Phone number shows as unavailable

This can happen when WhatsApp exposes group participants through alternate IDs instead of direct phone JIDs.

The bot will still show:

- sender name
- sender JID
- message text
- timestamp

### Messages are not being logged

Check:

- the bot is connected
- the correct target group is resolved
- messages are being sent in that exact group
- the terminal shows:

```text
🎯 Target group resolved: WhatsApp thingy Lynq
```

### Rate limit / `rate-overlimit`

If you see a `rate-overlimit` or `429` style error, it usually means the bot is fetching group metadata too often.

This project avoids that by:

- resolving the target group once on connect
- caching the resolved group JID
- not repeatedly calling `groupFetchAllParticipating()`

---

## Security Warning

This bot links directly to your WhatsApp account.

That means it can:

- read messages from the monitored group
- send messages to the monitored group from your account

Do **not** expose this service publicly without authentication and access control.

---

## Future Improvements

- forward group messages to a FastAPI backend
- store messages in a database
- add sender/contact name resolution
- support multiple monitored groups
- web dashboard for logs
- structured ride-request extraction for pooling workflows

---

## License

For personal / experimental use.

