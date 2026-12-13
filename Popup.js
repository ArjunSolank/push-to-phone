const DEFAULTS = {
  topic: "",
  server: "https://ntfy.sh",
  mode: "ntfy",
  waServer: "http://localhost:3000",
};

const titleEl = document.getElementById("page-title");
const urlEl = document.getElementById("page-url");
const descEl = document.getElementById("page-desc");
const btn = document.getElementById("send-btn");
const statusEl = document.getElementById("status");

let page = { title: "", url: "", desc: "" };

function setStatus(text, kind) {
  statusEl.textContent = text;
  statusEl.className = kind || "";
}

async function getSettings() {
  return chrome.storage.sync.get(DEFAULTS);
}

async function loadCurrentPage() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) {
    titleEl.textContent = "No active tab found";
    btn.disabled = true;
    return;
  }
  page.url = tab.url || "";
  page.title = tab.title || "";

  // Try to read the meta description from the page itself.
  if (page.url.startsWith("http")) {
    try {
      const results = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: () => {
          const m =
            document.querySelector('meta[name="description"]') ||
            document.querySelector('meta[property="og:description"]');
          return m ? m.content : "";
        },
      });
      page.desc = results && results[0] ? results[0].result || "" : "";
    } catch {
      // Some pages (chrome://, web store, etc.) block scripting — that's fine.
      page.desc = "";
    }
  }

  titleEl.textContent = page.title || "(untitled)";
  urlEl.textContent = page.url;
  if (page.desc) {
    descEl.textContent = page.desc;
    descEl.style.display = "block";
  }
}

async function deliver(settings, title, body) {
  if (settings.mode === "wa") {
    const res = await fetch(`${settings.waServer}/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title, body }),
    });
    if (!res.ok) {
      const t = await res.text().catch(() => "");
      throw new Error(`WA server HTTP ${res.status}${t ? `: ${t.slice(0, 120)}` : ""}`);
    }
    const data = await res.json().catch(() => ({}));
    if (data.ok === false) throw new Error(data.error || "WA server error");
    return;
  }

  // default: ntfy
  if (!settings.topic) throw new Error("Set your ntfy topic in Settings first.");
  const endpoint = `${settings.server.replace(/\/+$/, "")}/${encodeURIComponent(settings.topic)}`;
  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "Title": title.slice(0, 200) },
    body: body,
  });
  if (!res.ok) {
    const t = await res.text().catch(() => "");
    throw new Error(`HTTP ${res.status}${t ? `: ${t.slice(0, 120)}` : ""}`);
  }
}

async function sendToPhone() {
  const settings = await getSettings();

  btn.disabled = true;
  setStatus("Sending…");

  const title = page.title ? page.title.slice(0, 200) : "Page from browser";
  let body = `${page.title || "(untitled)"}\n${page.url}`;
  if (page.desc) body += `\n\n${page.desc}`;

  try {
    await deliver(settings, title, body);
    setStatus("Sent! Check your phone.", "success");
  } catch (err) {
    setStatus(`Failed: ${err.message}`, "error");
  } finally {
    btn.disabled = false;
  }
}

btn.addEventListener("click", sendToPhone);
document.getElementById("settings-link").addEventListener("click", (e) => {
  e.preventDefault();
  chrome.runtime.openOptionsPage();
});

loadCurrentPage();
