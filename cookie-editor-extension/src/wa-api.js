import { formatExpiration, normalizeSameSite } from './cookie-utils.js';

export const DEFAULT_WA_SETTINGS = {
  serverUrl: 'http://127.0.0.1:3000',
  apiKey: '',
  sessionId: '',
  defaultRecipient: '',
  recentRecipients: []
};

const hasBrowserApi = typeof globalThis.browser !== 'undefined' && Boolean(globalThis.browser?.storage?.local);

function storageGet(defaults) {
  if (hasBrowserApi) {
    return globalThis.browser.storage.local.get(defaults);
  }
  if (globalThis.chrome?.storage?.local) {
    return new Promise((resolve) => {
      globalThis.chrome.storage.local.get(defaults, (res) => resolve(res || defaults));
    });
  }
  try {
    const raw = globalThis.localStorage?.getItem('waSettings');
    return Promise.resolve(raw ? { ...defaults, ...JSON.parse(raw) } : { ...defaults });
  } catch {
    return Promise.resolve({ ...defaults });
  }
}

function storageSet(obj) {
  if (hasBrowserApi) {
    return globalThis.browser.storage.local.set(obj);
  }
  if (globalThis.chrome?.storage?.local) {
    return new Promise((resolve, reject) => {
      globalThis.chrome.storage.local.set(obj, () => {
        const err = globalThis.chrome.runtime?.lastError;
        if (err) reject(new Error(err.message));
        else resolve();
      });
    });
  }
  try {
    globalThis.localStorage?.setItem('waSettings', JSON.stringify(obj));
  } catch {
    // Ignore storage errors outside extension context
  }
  return Promise.resolve();
}

export async function loadWaSettings() {
  const data = await storageGet({ waSettings: DEFAULT_WA_SETTINGS });
  return { ...DEFAULT_WA_SETTINGS, ...(data.waSettings || {}) };
}

export async function saveWaSettings(patch) {
  const current = await loadWaSettings();
  const next = { ...current, ...patch };
  next.serverUrl = (next.serverUrl || DEFAULT_WA_SETTINGS.serverUrl).trim().replace(/\/+$/, '');
  await storageSet({ waSettings: next });
  return next;
}

/**
 * Normalize a phone number or WhatsApp JID into OpenWA chatId format.
 * Examples:
 *  "+91 98765 43210" -> "919876543210@c.us"
 *  "919876543210@c.us" -> "919876543210@c.us"
 *  "12036302...@g.us" -> "12036302...@g.us"
 * @param {string} input
 * @returns {string}
 */
export function normalizeChatId(input) {
  const raw = String(input || '').trim();
  if (!raw) return '';
  if (raw.endsWith('@c.us') || raw.endsWith('@s.whatsapp.net') || raw.endsWith('@g.us') || raw.endsWith('@lid')) {
    return raw;
  }
  const digits = raw.replace(/\D/g, '');
  return digits ? `${digits}@c.us` : '';
}

/**
 * Format a single cookie into readable WhatsApp monospace/markdown text.
 * @param {object} c
 * @param {number} [index]
 * @returns {string}
 */
export function formatCookieForWhatsApp(c, index) {
  const prefix = typeof index === 'number' ? `${index + 1}. ` : '';
  const flags = [
    c.httpOnly ? 'HttpOnly' : null,
    c.secure ? 'Secure' : null,
    c.hostOnly ? 'HostOnly' : null,
    `SameSite=${normalizeSameSite(c.sameSite)}`,
    c.session ? 'Session' : `Exp=${formatExpiration(c.expirationDate, false)}`
  ]
    .filter(Boolean)
    .join(' | ');

  return [
    `${prefix}*${c.name || '(unnamed)'}* (${c.domain}${c.path || '/'})`,
    `Value: \`${c.value ?? ''}\``,
    `Flags: ${flags}`
  ].join('\n');
}

/**
 * Format an array of cookies into one or more WhatsApp-safe message chunks
 * (staying under WhatsApp's ~4096 char limit per message).
 * @param {object[]} cookies
 * @param {{ title?: string, maxChunkChars?: number }} [options]
 * @returns {string[]}
 */
export function formatCookiesForWhatsApp(cookies, { title = 'Browser Cookies', maxChunkChars = 3500 } = {}) {
  if (!cookies || !cookies.length) {
    return [`*${title}*\n(0 cookies)`];
  }

  const entries = cookies.map((c, idx) => formatCookieForWhatsApp(c, idx));
  const chunks = [];
  let current = '';

  for (const entry of entries) {
    // If a single cookie value is huge, split cleanly
    if (entry.length > maxChunkChars) {
      if (current) {
        chunks.push(current);
        current = '';
      }
      for (let i = 0; i < entry.length; i += maxChunkChars) {
        chunks.push(entry.slice(i, i + maxChunkChars));
      }
      continue;
    }

    const candidate = current ? `${current}\n\n${entry}` : entry;
    if (candidate.length > maxChunkChars) {
      chunks.push(current);
      current = entry;
    } else {
      current = candidate;
    }
  }
  if (current) chunks.push(current);

  const totalParts = chunks.length;
  return chunks.map((body, idx) => {
    const header =
      totalParts > 1
        ? `*${title}* (${cookies.length} cookies — Part ${idx + 1}/${totalParts})`
        : `*${title}* (${cookies.length} cookie${cookies.length === 1 ? '' : 's'})`;
    return `${header}\n\n${body}`;
  });
}

async function apiRequest(serverUrl, apiKey, path, { method = 'GET', body } = {}) {
  const base = (serverUrl || DEFAULT_WA_SETTINGS.serverUrl).trim().replace(/\/+$/, '');
  const headers = {};
  if (apiKey) headers['X-API-Key'] = apiKey;
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  let res;
  try {
    res = await fetch(`${base}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
  } catch (err) {
    throw new Error(`Cannot reach OpenWA server at ${base}. Is it running? (${err.message})`);
  }

  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }

  if (!res.ok) {
    const msg = data?.error || data?.message || text || `HTTP ${res.status}`;
    throw new Error(msg);
  }
  return data;
}

export function checkHealth(serverUrl, apiKey) {
  return apiRequest(serverUrl, apiKey, '/api/health');
}

export function listSessions(serverUrl, apiKey) {
  return apiRequest(serverUrl, apiKey, '/api/sessions');
}

export function createSession(serverUrl, apiKey, name) {
  return apiRequest(serverUrl, apiKey, '/api/sessions', {
    method: 'POST',
    body: { name }
  });
}

export function getSession(serverUrl, apiKey, sessionId) {
  return apiRequest(serverUrl, apiKey, `/api/sessions/${encodeURIComponent(sessionId)}`);
}

export function startSession(serverUrl, apiKey, sessionId) {
  return apiRequest(serverUrl, apiKey, `/api/sessions/${encodeURIComponent(sessionId)}/start`, {
    method: 'POST'
  });
}

export function getSessionQr(serverUrl, apiKey, sessionId) {
  return apiRequest(serverUrl, apiKey, `/api/sessions/${encodeURIComponent(sessionId)}/qr`);
}

export function stopSession(serverUrl, apiKey, sessionId) {
  return apiRequest(serverUrl, apiKey, `/api/sessions/${encodeURIComponent(sessionId)}/stop`, {
    method: 'POST'
  });
}

export function logoutSession(serverUrl, apiKey, sessionId) {
  return apiRequest(serverUrl, apiKey, `/api/sessions/${encodeURIComponent(sessionId)}/logout`, {
    method: 'POST'
  });
}

export function deleteSession(serverUrl, apiKey, sessionId) {
  return apiRequest(serverUrl, apiKey, `/api/sessions/${encodeURIComponent(sessionId)}`, {
    method: 'DELETE'
  });
}

export function sendTextMessage(serverUrl, apiKey, sessionId, recipient, text) {
  const chatId = normalizeChatId(recipient);
  if (!chatId) {
    return Promise.reject(new Error('Enter a valid phone number with country code (e.g. 919876543210).'));
  }
  if (!String(text || '').trim()) {
    return Promise.reject(new Error('Message text cannot be empty.'));
  }
  return apiRequest(
    serverUrl,
    apiKey,
    `/api/sessions/${encodeURIComponent(sessionId)}/messages/send-text`,
    {
      method: 'POST',
      body: { chatId, text }
    }
  );
}

/**
 * Send all provided cookies to WhatsApp, automatically splitting into chunks if large.
 */
export async function sendCookiesToWhatsApp(
  serverUrl,
  apiKey,
  sessionId,
  recipient,
  cookies,
  { title = 'Browser Cookies', asJson = false } = {}
) {
  const chatId = normalizeChatId(recipient);
  if (!chatId) {
    throw new Error('Enter a valid phone number with country code (e.g. 919876543210).');
  }

  let messages;
  if (asJson) {
    const json = JSON.stringify(cookies, null, 2);
    const maxLen = 3500;
    if (json.length <= maxLen) {
      messages = [`*${title}* (${cookies.length} cookies)\n\`\`\`\n${json}\n\`\`\``];
    } else {
      const parts = [];
      for (let i = 0; i < json.length; i += maxLen) {
        parts.push(json.slice(i, i + maxLen));
      }
      messages = parts.map(
        (chunk, idx) =>
          `*${title}* (${cookies.length} cookies — JSON Part ${idx + 1}/${parts.length})\n\`\`\`\n${chunk}\n\`\`\``
      );
    }
  } else {
    messages = formatCookiesForWhatsApp(cookies, { title });
  }

  for (const text of messages) {
    await sendTextMessage(serverUrl, apiKey, sessionId, chatId, text);
  }
  return { partsSent: messages.length, cookieCount: cookies.length };
}
