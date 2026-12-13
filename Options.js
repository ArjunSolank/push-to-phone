const DEFAULTS = {
  topic: "",
  server: "https://ntfy.sh",
  allowedIds: [],
  mode: "ntfy",           // "ntfy" | "wa"
  waServer: "http://localhost:3000",
};

const modeEl = document.getElementById("mode");
const ntfySection = document.getElementById("ntfy-section");
const waSection = document.getElementById("wa-section");
const topicEl = document.getElementById("topic");
const serverEl = document.getElementById("server");
const waServerEl = document.getElementById("wa-server");
const saveBtn = document.getElementById("save");
const savedEl = document.getElementById("saved");
const extIdEl = document.getElementById("ext-id");
const allowedEl = document.getElementById("allowed");
const newIdEl = document.getElementById("new-id");
const addIdBtn = document.getElementById("add-id");
const logEl = document.getElementById("log");
const clearLogBtn = document.getElementById("clear-log");

function renderMode() {
  ntfySection.style.display = modeEl.value === "ntfy" ? "block" : "none";
  waSection.style.display = modeEl.value === "wa" ? "block" : "none";
}

// ---------- load ----------

chrome.storage.sync.get(DEFAULTS).then((s) => {
  modeEl.value = s.mode || "ntfy";
  topicEl.value = s.topic;
  serverEl.value = s.server || DEFAULTS.server;
  waServerEl.value = s.waServer || DEFAULTS.waServer;
  renderMode();
  renderAllowed(s.allowedIds || []);
});
modeEl.addEventListener("change", renderMode);

// ---------- save ----------

saveBtn.addEventListener("click", async () => {
  const server = serverEl.value.trim().replace(/\/+$/, "") || DEFAULTS.server;
  const waServer = waServerEl.value.trim().replace(/\/+$/, "") || DEFAULTS.waServer;
  await chrome.storage.sync.set({
    mode: modeEl.value,
    topic: topicEl.value.trim(),
    server,
    waServer,
  });
  savedEl.textContent = "Saved ✓";
  setTimeout(() => (savedEl.textContent = ""), 2000);
});

// ---------- extension ID ----------

extIdEl.textContent = chrome.runtime.id;

// ---------- allowlist ----------

function renderAllowed(ids) {
  allowedEl.innerHTML = "";
  if (!ids.length) {
    const li = document.createElement("li");
    li.textContent = "No extensions allowed yet.";
    allowedEl.appendChild(li);
    return;
  }
  for (const id of ids) {
    const li = document.createElement("li");
    const span = document.createElement("span");
    span.textContent = id;
    const btn = document.createElement("button");
    btn.textContent = "Remove";
    btn.addEventListener("click", async () => {
      const { allowedIds = [] } = await chrome.storage.sync.get({ allowedIds: [] });
      const next = allowedIds.filter((x) => x !== id);
      await chrome.storage.sync.set({ allowedIds: next });
      renderAllowed(next);
    });
    li.appendChild(span);
    li.appendChild(btn);
    allowedEl.appendChild(li);
  }
}

addIdBtn.addEventListener("click", async () => {
  const id = newIdEl.value.trim();
  if (!/^[a-p]{32}$/i.test(id)) {
    alert("Extension IDs are 32 characters (letters a–p). Please check the ID.");
    return;
  }
  const { allowedIds = [] } = await chrome.storage.sync.get({ allowedIds: [] });
  if (!allowedIds.includes(id)) allowedIds.push(id);
  await chrome.storage.sync.set({ allowedIds });
  renderAllowed(allowedIds);
  newIdEl.value = "";
});

// ---------- log ----------

async function renderLog() {
  const { log = [] } = await chrome.storage.local.get({ log: [] });
  if (!log.length) {
    logEl.textContent = "No messages received yet.";
    return;
  }
  logEl.innerHTML = "";
  const table = document.createElement("table");
  const head = table.insertRow();
  ["Time", "From", "Message", ""].forEach((h) => {
    const th = document.createElement("th");
    th.textContent = h;
    head.appendChild(th);
  });
  for (const entry of log) {
    const row = table.insertRow();
    row.insertCell().textContent = new Date(entry.time).toLocaleString();
    row.insertCell().textContent = entry.sender;
    row.insertCell().textContent = `${entry.title}\n${entry.body}`.trim();
    const status = row.insertCell();
    status.textContent = entry.ok ? "✓ sent" : "✗ failed";
    status.className = entry.ok ? "ok" : "fail";
  }
  logEl.appendChild(table);
}

renderLog();

clearLogBtn.addEventListener("click", async () => {
  await chrome.storage.local.set({ log: [] });
  renderLog();
});