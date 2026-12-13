import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import express from 'express';
import makeWASocket, {
  DisconnectReason,
  fetchLatestBaileysVersion,
  useMultiFileAuthState
} from '@whiskeysockets/baileys';
import pino from 'pino';
import QRCode from 'qrcode';
import qrcodeTerminal from 'qrcode-terminal';

import { extractPhoneFromJid, normalizeJidForBaileys } from './wa-helpers.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(__dirname, 'data');
const AUTH_ROOT = path.join(DATA_DIR, 'auth');
const SESSIONS_FILE = path.join(DATA_DIR, 'sessions.json');

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '127.0.0.1';
const API_KEY = process.env.OPENWA_API_KEY || '';

fs.mkdirSync(AUTH_ROOT, { recursive: true });

/** @type {Map<string, any>} */
const sessions = new Map();
/** @type {Map<string, any>} */
const sockets = new Map();

function loadSessionsFromDisk() {
  if (!fs.existsSync(SESSIONS_FILE)) return;
  try {
    const raw = JSON.parse(fs.readFileSync(SESSIONS_FILE, 'utf8'));
    if (!Array.isArray(raw)) return;
    for (const item of raw) {
      if (!item?.id) continue;
      sessions.set(item.id, {
        id: item.id,
        name: item.name || 'default',
        status: 'disconnected',
        autoStart: Boolean(item.autoStart),
        phoneNumber: item.phoneNumber || '',
        pushName: item.pushName || '',
        qrCode: null,
        lastError: '',
        createdAt: item.createdAt || new Date().toISOString(),
        updatedAt: new Date().toISOString()
      });
    }
  } catch (err) {
    console.error('Failed to load sessions.json:', err.message);
  }
}

function saveSessionsToDisk() {
  const list = Array.from(sessions.values()).map((s) => ({
    id: s.id,
    name: s.name,
    autoStart: s.autoStart,
    phoneNumber: s.phoneNumber,
    pushName: s.pushName,
    createdAt: s.createdAt
  }));
  fs.writeFileSync(SESSIONS_FILE, JSON.stringify(list, null, 2));
}

function publicSession(s) {
  return {
    id: s.id,
    name: s.name,
    status: s.status,
    phoneNumber: s.phoneNumber,
    pushName: s.pushName,
    qrCode: s.qrCode,
    lastError: s.lastError,
    createdAt: s.createdAt,
    updatedAt: s.updatedAt
  };
}

function updateSession(id, patch) {
  const s = sessions.get(id);
  if (!s) return null;
  Object.assign(s, patch, { updatedAt: new Date().toISOString() });
  return s;
}

function getStatusCode(lastDisconnect) {
  return (
    lastDisconnect?.error?.output?.statusCode ??
    lastDisconnect?.error?.statusCode ??
    null
  );
}

async function startSessionSocket(sessionId) {
  const session = sessions.get(sessionId);
  if (!session) throw new Error('Session not found.');

  // If already initializing, qr_ready, or ready with an active socket, return current state
  if (sockets.has(sessionId) && ['initializing', 'qr_ready', 'authenticating', 'ready'].includes(session.status)) {
    return session;
  }

  // Clean up any stale socket before restarting
  const oldSock = sockets.get(sessionId);
  if (oldSock) {
    try {
      oldSock.end(undefined);
    } catch {
      // Ignore cleanup error
    }
    sockets.delete(sessionId);
  }

  const authDir = path.join(AUTH_ROOT, sessionId);
  fs.mkdirSync(authDir, { recursive: true });

  updateSession(sessionId, {
    status: 'initializing',
    lastError: '',
    qrCode: null,
    autoStart: true
  });
  saveSessionsToDisk();

  const { state, saveCreds } = await useMultiFileAuthState(authDir);
  let version;
  try {
    const latest = await fetchLatestBaileysVersion();
    version = latest?.version;
  } catch {
    // Fallback to Baileys bundled version if offline/blocked
  }

  const sock = makeWASocket({
    ...(version ? { version } : {}),
    auth: state,
    logger: pino({ level: 'silent' }),
    browser: ['Cookie Inspector OpenWA', 'Chrome', '1.0.0'],
    syncFullHistory: false
  });

  sockets.set(sessionId, sock);

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', async (update) => {
    // Ignore stale events from replaced sockets
    if (sockets.get(sessionId) !== sock) return;

    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      try {
        const qrDataUrl = await QRCode.toDataURL(qr, { width: 280, margin: 2 });
        updateSession(sessionId, {
          status: 'qr_ready',
          qrCode: qrDataUrl,
          lastError: ''
        });
        console.log(`\n[Session "${session.name}"] Scan QR with WhatsApp -> Linked Devices:\n`);
        qrcodeTerminal.generate(qr, { small: true });
      } catch (err) {
        updateSession(sessionId, { lastError: `QR render error: ${err.message}` });
      }
    }

    if (connection === 'connecting' && session.status !== 'qr_ready') {
      updateSession(sessionId, { status: 'authenticating' });
    }

    if (connection === 'open') {
      const phone = extractPhoneFromJid(sock.user?.id);
      const pushName = sock.user?.name || '';
      updateSession(sessionId, {
        status: 'ready',
        qrCode: null,
        phoneNumber: phone,
        pushName,
        lastError: '',
        autoStart: true
      });
      saveSessionsToDisk();
      console.log(`✅ [Session "${session.name}"] Connected as ${phone || 'WhatsApp user'}`);
    }

    if (connection === 'close') {
      sockets.delete(sessionId);
      const statusCode = getStatusCode(lastDisconnect);
      const loggedOut = statusCode === DisconnectReason.loggedOut;
      const reasonMsg =
        lastDisconnect?.error?.message ||
        (loggedOut ? 'Logged out from phone' : `Connection closed (${statusCode || 'unknown'})`);

      if (loggedOut) {
        fs.rmSync(authDir, { recursive: true, force: true });
        updateSession(sessionId, {
          status: 'disconnected',
          qrCode: null,
          phoneNumber: '',
          pushName: '',
          autoStart: false,
          lastError: 'Logged out. Start session and scan QR again.'
        });
        saveSessionsToDisk();
      } else if (session.autoStart) {
        updateSession(sessionId, {
          status: 'initializing',
          qrCode: null,
          lastError: `${reasonMsg} — reconnecting...`
        });
        setTimeout(() => {
          if (sessions.has(sessionId) && sessions.get(sessionId).autoStart) {
            startSessionSocket(sessionId).catch((err) => {
              updateSession(sessionId, { status: 'disconnected', lastError: err.message });
            });
          }
        }, 2500);
      } else {
        updateSession(sessionId, {
          status: 'disconnected',
          qrCode: null,
          lastError: reasonMsg
        });
      }
    }
  });

  return sessions.get(sessionId);
}

async function stopSessionSocket(sessionId, { logout = false } = {}) {
  const session = sessions.get(sessionId);
  if (!session) return;
  updateSession(sessionId, { autoStart: false });

  const sock = sockets.get(sessionId);
  if (sock) {
    sockets.delete(sessionId);
    try {
      if (logout) {
        await sock.logout();
      } else {
        sock.end(undefined);
      }
    } catch {
      // Ignore close error
    }
  }

  if (logout) {
    const authDir = path.join(AUTH_ROOT, sessionId);
    fs.rmSync(authDir, { recursive: true, force: true });
    updateSession(sessionId, {
      status: 'disconnected',
      qrCode: null,
      phoneNumber: '',
      pushName: '',
      lastError: ''
    });
  } else {
    updateSession(sessionId, { status: 'disconnected', qrCode: null });
  }
  saveSessionsToDisk();
}

// --- Express App ---
const app = express();
app.use(express.json({ limit: '2mb' }));

// CORS for Chrome/Firefox extension origins
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-API-Key');
  if (req.method === 'OPTIONS') {
    return res.sendStatus(204);
  }
  next();
});

// Optional API key check (enforced only when OPENWA_API_KEY is set)
app.use('/api', (req, res, next) => {
  if (!API_KEY || req.path === '/health') return next();
  const provided = req.headers['x-api-key'] || req.query.apiKey;
  if (provided !== API_KEY) {
    return res.status(401).json({ error: 'Invalid or missing X-API-Key.' });
  }
  next();
});

app.get('/api/health', (req, res) => {
  res.json({ ok: true, service: 'openwa-local-gateway', engine: 'baileys' });
});

app.get('/api/sessions', (req, res) => {
  res.json(Array.from(sessions.values()).map(publicSession));
});

app.post('/api/sessions', (req, res) => {
  const name = String(req.body?.name || 'my-whatsapp').trim().slice(0, 60) || 'my-whatsapp';
  const id = crypto.randomUUID();
  const session = {
    id,
    name,
    status: 'created',
    autoStart: false,
    phoneNumber: '',
    pushName: '',
    qrCode: null,
    lastError: '',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
  sessions.set(id, session);
  saveSessionsToDisk();
  res.status(201).json(publicSession(session));
});

app.get('/api/sessions/:id', (req, res) => {
  const session = sessions.get(req.params.id);
  if (!session) return res.status(404).json({ error: 'Session not found.' });
  res.json(publicSession(session));
});

app.post('/api/sessions/:id/start', async (req, res) => {
  const session = sessions.get(req.params.id);
  if (!session) return res.status(404).json({ error: 'Session not found.' });
  try {
    const updated = await startSessionSocket(session.id);
    res.json(publicSession(updated));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/sessions/:id/qr', (req, res) => {
  const session = sessions.get(req.params.id);
  if (!session) return res.status(404).json({ error: 'Session not found.' });
  res.json({
    qrCode: session.qrCode,
    status: session.status
  });
});

app.post('/api/sessions/:id/stop', async (req, res) => {
  const session = sessions.get(req.params.id);
  if (!session) return res.status(404).json({ error: 'Session not found.' });
  await stopSessionSocket(session.id, { logout: false });
  res.json(publicSession(sessions.get(session.id)));
});

app.post('/api/sessions/:id/logout', async (req, res) => {
  const session = sessions.get(req.params.id);
  if (!session) return res.status(404).json({ error: 'Session not found.' });
  await stopSessionSocket(session.id, { logout: true });
  res.json(publicSession(sessions.get(session.id)));
});

app.delete('/api/sessions/:id', async (req, res) => {
  const session = sessions.get(req.params.id);
  if (!session) return res.status(404).json({ error: 'Session not found.' });
  await stopSessionSocket(session.id, { logout: false });
  fs.rmSync(path.join(AUTH_ROOT, session.id), { recursive: true, force: true });
  sessions.delete(session.id);
  saveSessionsToDisk();
  res.json({ ok: true });
});

app.post('/api/sessions/:id/messages/send-text', async (req, res) => {
  const session = sessions.get(req.params.id);
  if (!session) return res.status(404).json({ error: 'Session not found.' });

  const sock = sockets.get(session.id);
  if (!sock || session.status !== 'ready') {
    return res.status(409).json({
      error: `Session is "${session.status}", not "ready". Connect via QR code first.`
    });
  }

  const chatId = String(req.body?.chatId || '').trim();
  const text = String(req.body?.text || '');
  const jid = normalizeJidForBaileys(chatId);

  if (!jid) {
    return res.status(400).json({ error: 'Valid chatId or phone number is required.' });
  }
  if (!text.trim()) {
    return res.status(400).json({ error: 'Message text cannot be empty.' });
  }

  try {
    const sent = await sock.sendMessage(jid, { text });
    res.status(201).json({
      id: sent?.key?.id || null,
      from: sock.user?.id || null,
      to: chatId,
      jid,
      body: text,
      ack: 1,
      hasMedia: false,
      timestamp: Math.floor(Date.now() / 1000)
    });
  } catch (err) {
    res.status(500).json({ error: err.message || 'Failed to send WhatsApp message.' });
  }
});

loadSessionsFromDisk();

// Ensure there is always a default session ready to connect on first launch
if (sessions.size === 0) {
  const id = crypto.randomUUID();
  sessions.set(id, {
    id,
    name: 'default',
    status: 'created',
    autoStart: false,
    phoneNumber: '',
    pushName: '',
    qrCode: null,
    lastError: '',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  });
  saveSessionsToDisk();
}

app.listen(PORT, HOST, () => {
  console.log(`OpenWA Local Gateway running at http://${HOST}:${PORT}`);
  if (API_KEY) {
    console.log('X-API-Key authentication is ENABLED.');
  }
  for (const s of sessions.values()) {
    if (s.autoStart) {
      console.log(`Auto-starting saved session "${s.name}" (${s.id})...`);
      startSessionSocket(s.id).catch((err) => {
        console.error(`Failed to auto-start "${s.name}":`, err.message);
      });
    }
  }
});
