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