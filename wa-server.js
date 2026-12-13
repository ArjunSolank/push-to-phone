// wa-server.js — tiny HTTP server that forwards messages to WhatsApp via OpenWA.
//
// Setup:
//   1. npm init -y
//   2. npm install @open-wa/wa-automate express
//   3. node wa-server.js
//   4. First run: a QR code prints in the terminal AND opens in the browser —
//      scan it with WhatsApp (Settings → Linked devices → Link a device).
//   5. Set the extension's Settings → Delivery = WhatsApp, server = http://localhost:3000
//
// Endpoints:
//   GET  /ping            -> { ok: true }
//   GET  /qr              -> current QR data (if not yet logged in)
//   POST /send            -> { title, body } sends to the number in TO_NUMBER
//
// Security: only listens on 127.0.0.1 (your own machine) and checks TOKEN.

const express = require("express");
const { create, ev } = require("@open-wa/wa-automate");

const PORT = 3000;
const TOKEN = "change-me-to-a-long-random-string"; // must match the extension settings if you change it
const TO_NUMBER = "91XXXXXXXXXX@c.us"; // <-- PUT YOUR PHONE NUMBER HERE, country code, no +

const app = express();
app.use(express.json());

let client = null;

function checkAuth(req, res, next) {
  if (req.query.token !== TOKEN && req.headers["x-token"] !== TOKEN) {
    return res.status(401).json({ ok: false, error: "Bad token" });
  }
  next();
}

app.get("/ping", (req, res) => res.json({ ok: true, ready: !!client }));

app.get("/qr", (req, res) => res.json({ ok: true, qr: ev.qr || null }));

app.post("/send", checkAuth, async (req, res) => {
  try {
    if (!client) return res.status(503).json({ ok: false, error: "WhatsApp not connected yet" });
    const title = String(req.body.title || "").slice(0, 200);
    const body = String(req.body.body || "").slice(0, 3000);
    const text = `*${title}*\n${body}`.trim();
    await client.sendText(TO_NUMBER, text);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err.message || err) });
  }
});

app.listen(PORT, "127.0.0.1", () => {
  console.log(`wa-server listening on http://127.0.0.1:${PORT}`);
});

create({
  sessionId: "push-to-phone",
  // headless: false,   // uncomment to see the WhatsApp browser window
  qrTimeout: 0,        // wait forever for QR scan
}).then((c) => {
  client = c;
  console.log("✅ WhatsApp connected");
});

// Show QR in terminal automatically when needed
ev.on("qr.**", (qr) => {
  console.log("\n.Scan this QR with WhatsApp (Linked devices):\n");
  require("qrcode-terminal").generate(qr, { small: true });
});