// Background service worker.
// 1. Receives messages from OTHER extensions (onMessageExternal) and forwards
//    them to the phone (ntfy push OR WhatsApp via the OpenWA wa-server).
// 2. Keeps a small log of received messages (visible in Settings).

const DEFAULTS = {
  topic: "",
  server: "https://ntfy.sh",
  allowedIds: [],
  mode: "ntfy",
  waServer: "http://localhost:3000",
};

// ---------- helpers ----------

async function getSettings() {
  return chrome.storage.sync.get(DEFAULTS);
}

async function deliver(title, body) {
  const s = await getSettings();

  if (s.mode === "wa") {
    const res = await fetch(`${s.waServer}/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title, body }),
    });
    if (!res.ok) {
      const t = await res.text().catch(() => "");
      throw new Error(`WA server HTTP ${res.status}${t ? ": " + t.slice(0, 120) : ""}`);
    }
    const data = await res.json().catch(() => ({}));
    if (data.ok === false) throw new Error(data.error || "WA server error");
    return;
  }

  // default: ntfy
  if (!s.topic) throw new Error("Topic not set in Push Page to Phone settings.");
  const endpoint = `${(s.server || DEFAULTS.server).replace(/\/+$/, "")}/${encodeURIComponent(s.topic)}`;
  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "Title": (title || "Message from extension").slice(0, 200) },
    body: body || "(empty)",
  });
  if (!res.ok) {
    const t = await res.text().catch(() => "");
    throw new Error(`ntfy HTTP ${res.status}${t ? ": " + t.slice(0, 120) : ""}`);
  }
}

async function logMessage(senderId, title, body, ok) {
  const { log = [] } = await chrome.storage.local.get({ log: [] });
  log.unshift({
    time: new Date().toISOString(),
    sender: senderId,
    title: String(title || "").slice(0, 120),
    body: String(body || "").slice(0, 300),
    ok,
  });
  await chrome.storage.local.set({ log: log.slice(0, 50) });
}

// ---------- receive messages from other extensions ----------

// Only fires for senders whose ID is in the allowlist (Settings page).
chrome.runtime.onMessageExternal.addListener(async (msg, sender, sendResponse) => {
  (async () => {
    const { allowedIds } = await getSettings();
    const senderId = sender && sender.id;

    if (!senderId || !(allowedIds || []).includes(senderId)) {
      console.warn("Rejected message from extension:", senderId);
      sendResponse({ ok: false, error: "Sender not allowed. Add this extension ID in Push Page to Phone settings." });
      return;
    }

    // Expected message shape:
    //   { type: "push", title: "...", body: "..." }
    //   { type: "ping" }  -> replies { ok: true, pong: true } (no notification sent)
    if (msg && msg.type === "ping") {
      sendResponse({ ok: true, pong: true });
      return;
    }

    if (msg && typeof msg === "object" && (msg.title || msg.body)) {
      const title = String(msg.title || "").slice(0, 200);
      const body = String(msg.body || "").slice(0, 4000);
      try {
        await deliver(title, body);
        await logMessage(senderId, title, body, true);
        sendResponse({ ok: true });
      } catch (err) {
        await logMessage(senderId, title, body, false);
        sendResponse({ ok: false, error: String(err && err.message ? err.message : err) });
      }
      return;
    }

    sendResponse({ ok: false, error: "Invalid message. Expected { type:'push', title, body } or { type:'ping' }." });
  })();
  return true; // keep the message channel open for the async response
});
