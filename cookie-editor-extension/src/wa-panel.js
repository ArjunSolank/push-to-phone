import {
  checkHealth,
  createSession,
  deleteSession,
  formatCookieForWhatsApp,
  getSession,
  listSessions,
  loadWaSettings,
  logoutSession,
  normalizeChatId,
  saveWaSettings,
  sendCookiesToWhatsApp,
  sendTextMessage,
  startSession
} from './wa-api.js';
import { filterCookies } from './cookie-utils.js';

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'className') {
      node.className = v;
    } else if (k.startsWith('on') && typeof v === 'function') {
      node.addEventListener(k.slice(2).toLowerCase(), v);
    } else if (v === true) {
      node.setAttribute(k, '');
    } else {
      node.setAttribute(k, String(v));
    }
  }
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    if (typeof child === 'string' || typeof child === 'number') {
      node.appendChild(document.createTextNode(String(child)));
    } else {
      node.appendChild(child);
    }
  }
  return node;
}

export function createWaPanel({ getState, showToast, openConfirmModal, onStatusChange, onSwitchToWhatsApp }) {
  const waState = {
    settings: {
      serverUrl: 'http://127.0.0.1:3000',
      apiKey: '',
      sessionId: '',
      defaultRecipient: '',
      recentRecipients: []
    },
    online: false,
    serverError: '',
    sessions: [],
    activeSession: null,
    asJson: false,
    sending: false
  };

  let pollTimer = null;

  // --- Controls ---
  const serverUrlInput = el('input', {
    type: 'text',
    className: 'input input-mono',
    placeholder: 'http://127.0.0.1:3000'
  });
  const apiKeyInput = el('input', {
    type: 'password',
    className: 'input input-mono',
    placeholder: 'Optional X-API-Key'
  });
  const serverStatusBadge = el('span', { className: 'badge' }, 'Offline');
  const serverHelpBox = el(
    'div',
    { className: 'alert-error hidden' },
    el('div', { style: 'margin-bottom:6px;' }, 'Local OpenWA server is not reachable. Start it in a terminal:'),
    el('div', { className: 'wa-code' }, 'cd cookie-editor-extension/server && npm start')
  );

  const sessionSelect = el('select', {
    className: 'select',
    onChange: async () => {
      waState.settings = await saveWaSettings({ sessionId: sessionSelect.value });
      waState.activeSession = waState.sessions.find((s) => s.id === sessionSelect.value) || null;
      renderSessionState();
      syncPolling();
    }
  });

  const newSessionNameInput = el('input', {
    type: 'text',
    className: 'input',
    placeholder: 'New session name (e.g. phone-1)',
    style: 'max-width: 190px;'
  });

  const sessionStatusBadge = el('span', { className: 'badge' }, 'No session');
  const sessionErrorBox = el('div', { className: 'alert-error hidden' });
  const qrContainer = el('div', { className: 'wa-qr-box hidden' });
  const startQrBtn = el(
    'button',
    { type: 'button', className: 'btn btn-primary btn-sm', onClick: () => handleStartSession() },
    'Connect / Show QR'
  );
  const logoutBtn = el(
    'button',
    { type: 'button', className: 'btn btn-sm', onClick: () => handleLogoutSession() },
    'Logout'
  );
  const deleteSessionBtn = el(
    'button',
    { type: 'button', className: 'btn btn-danger btn-sm', onClick: () => handleDeleteSession() },
    'Delete'
  );

  // Composer controls
  const recipientInput = el('input', {
    type: 'text',
    className: 'input input-mono',
    placeholder: 'Phone with country code, e.g. 919876543210 (or group @g.us)'
  });
  const recentChipsRow = el('div', { className: 'wa-chips hidden' });
  const messageInput = el('textarea', {
    className: 'textarea',
    rows: '4',
    placeholder: 'Type any WhatsApp text message, or use the quick cookie buttons below...'
  });
  const jsonCheckbox = el('input', {
    type: 'checkbox',
    onChange: () => {
      waState.asJson = jsonCheckbox.checked;
    }
  });
  const sendTextBtn = el(
    'button',
    { type: 'button', className: 'btn btn-primary', onClick: () => handleSendCustomText() },
    'Send Text'
  );
  const sendTabCookiesBtn = el(
    'button',
    {
      type: 'button',
      className: 'btn btn-sm',
      onClick: () => {
        const st = getState();
        const tabCookies = st.activeTab
          ? filterCookies(st.cookies, { scope: 'tab', tabHost: st.activeTab.hostname })
          : [];
        sendCookiesDirect(
          tabCookies,
          st.activeTab ? `Cookies for ${st.activeTab.hostname}` : 'Current Tab Cookies'
        );
      }
    },
    'Send Tab Cookies'
  );
  const sendAllCookiesBtn = el(
    'button',
    {
      type: 'button',
      className: 'btn btn-primary btn-sm',
      onClick: () => {
        const st = getState();
        sendCookiesDirect(st.cookies, `All Browser Cookies (${st.cookies.length})`);
      }
    },
    'Show All Cookies in WhatsApp'
  );
  const sendStatusEl = el('div', { className: 'field-hint' });

  const pane = el(
    'div',
    { className: 'wa-pane hidden' },
    // Card 1: Gateway & QR Connection
    el(
      'div',
      { className: 'wa-card' },
      el(
        'div',
        { className: 'wa-card-title' },
        el('span', {}, '1. Connect Phone (OpenWA Gateway)'),
        serverStatusBadge
      ),
      el(
        'div',
        { className: 'form-grid' },
        el('div', { className: 'field' }, el('label', {}, 'Gateway URL'), serverUrlInput),
        el('div', { className: 'field' }, el('label', {}, 'API Key (optional)'), apiKeyInput)
      ),
      el(
        'div',
        { className: 'wa-inline-row' },
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-sm',
            onClick: async () => {
              waState.settings = await saveWaSettings({
                serverUrl: serverUrlInput.value,
                apiKey: apiKeyInput.value
              });
              await refresh({ showFeedback: true });
            }
          },
          'Connect / Refresh'
        ),
        sessionStatusBadge
      ),
      serverHelpBox,
      el(
        'div',
        { className: 'wa-inline-row' },
        el('div', { style: 'flex:1;min-width:150px;' }, sessionSelect),
        startQrBtn,
        logoutBtn,
        deleteSessionBtn
      ),
      el(
        'div',
        { className: 'wa-inline-row' },
        newSessionNameInput,
        el(
          'button',
          { type: 'button', className: 'btn btn-sm', onClick: () => handleCreateSession() },
          '+ New Session'
        )
      ),
      sessionErrorBox,
      qrContainer
    ),
    // Card 2: Send Text & Cookies
    el(
      'div',
      { className: 'wa-card' },
      el(
        'div',
        { className: 'wa-card-title' },
        el('span', {}, '2. Send Text or Cookies to WhatsApp'),
        el('label', { className: 'checkbox-item', style: 'font-weight:500;' }, jsonCheckbox, 'JSON format')
      ),
      el(
        'div',
        { className: 'field' },
        el('label', {}, 'Recipient Number (country code + number, no +)'),
        recipientInput,
        recentChipsRow
      ),
      el(
        'div',
        { className: 'field' },
        el(
          'div',
          { className: 'field-label-row' },
          el('label', {}, 'Message Text'),
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-ghost btn-sm',
              onClick: () => {
                const tab = getState().activeTab;
                if (!tab) {
                  showToast('No active web page tab found.', true);
                  return;
                }
                const snippet = `${tab.title}\n${tab.url}`;
                messageInput.value = messageInput.value ? `${messageInput.value}\n\n${snippet}` : snippet;
              }
            },
            '+ Insert Page Link'
          )
        ),
        messageInput
      ),
      el(
        'div',
        { className: 'wa-inline-row' },
        sendTextBtn,
        sendTabCookiesBtn,
        sendAllCookiesBtn
      ),
      sendStatusEl
    )
  );

  // --- Helpers ---
  function renderRecentChips() {
    const recents = waState.settings.recentRecipients || [];
    recentChipsRow.replaceChildren();
    recentChipsRow.classList.toggle('hidden', recents.length === 0);
    for (const num of recents) {
      recentChipsRow.appendChild(
        el(
          'button',
          {
            type: 'button',
            className: 'wa-chip',
            onClick: () => {
              recipientInput.value = num;
            }
          },
          num
        )
      );
    }
  }

  async function rememberRecipient(rawRecipient) {
    const clean = rawRecipient.trim();
    if (!clean) return;
    const prev = waState.settings.recentRecipients || [];
    const nextRecents = [clean, ...prev.filter((r) => r !== clean)].slice(0, 5);
    waState.settings = await saveWaSettings({
      defaultRecipient: clean,
      recentRecipients: nextRecents
    });
    renderRecentChips();
  }

  function renderSessionSelect() {
    sessionSelect.replaceChildren();
    if (!waState.sessions.length) {
      sessionSelect.appendChild(el('option', { value: '' }, 'No sessions'));
      return;
    }
    for (const s of waState.sessions) {
      const label = s.phoneNumber ? `${s.name} (${s.phoneNumber})` : `${s.name} [${s.status}]`;
      sessionSelect.appendChild(el('option', { value: s.id }, label));
    }
    if (waState.activeSession) {
      sessionSelect.value = waState.activeSession.id;
    }
  }

  function renderSessionState() {
    const s = waState.activeSession;
    serverStatusBadge.textContent = waState.online ? 'Server Online' : 'Server Offline';
    serverStatusBadge.className = `badge ${waState.online ? 'badge-green' : 'badge-red'}`;
    serverHelpBox.classList.toggle('hidden', waState.online);

    if (!s) {
      sessionStatusBadge.textContent = 'No session';
      sessionStatusBadge.className = 'badge';
      qrContainer.classList.add('hidden');
      sessionErrorBox.classList.add('hidden');
      onStatusChange?.('offline');
      return;
    }

    const st = s.status || 'disconnected';
    let badgeClass = 'badge';
    let label = st;
    if (st === 'ready') {
      badgeClass = 'badge badge-green';
      label = s.phoneNumber ? `Connected: ${s.phoneNumber}` : 'Connected (Ready)';
      onStatusChange?.('ready');
    } else if (st === 'qr_ready') {
      badgeClass = 'badge badge-amber';
      label = 'QR Ready — Scan with Phone';
      onStatusChange?.('qr');
    } else if (st === 'initializing' || st === 'authenticating') {
      badgeClass = 'badge badge-blue';
      label = st === 'authenticating' ? 'Authenticating...' : 'Starting WhatsApp...';
      onStatusChange?.('qr');
    } else {
      onStatusChange?.('offline');
    }

    sessionStatusBadge.textContent = label;
    sessionStatusBadge.className = badgeClass;

    if (s.lastError) {
      sessionErrorBox.textContent = s.lastError;
      sessionErrorBox.classList.remove('hidden');
    } else {
      sessionErrorBox.classList.add('hidden');
    }

    if (s.qrCode && st === 'qr_ready') {
      qrContainer.replaceChildren(
        el('img', { src: s.qrCode, alt: 'WhatsApp QR Code' }),
        el(
          'div',
          { className: 'field-hint' },
          'Open WhatsApp on your phone -> Settings -> Linked Devices -> Link a Device'
        )
      );
      qrContainer.classList.remove('hidden');
    } else if (st === 'initializing') {
      qrContainer.replaceChildren(
        el('div', { className: 'field-hint' }, 'Generating WhatsApp QR code...')
      );
      qrContainer.classList.remove('hidden');
    } else if (st === 'ready') {
      qrContainer.replaceChildren(
        el(
          'div',
          { style: 'color: var(--green); font-weight: 600;' },
          `Phone linked${s.pushName ? ` (${s.pushName})` : ''}${s.phoneNumber ? ` — ${s.phoneNumber}` : ''}`
        ),
        el('div', { className: 'field-hint' }, 'You can now send text messages and all cookies below.')
      );
      qrContainer.classList.remove('hidden');
    } else {
      qrContainer.classList.add('hidden');
    }

    startQrBtn.disabled = !waState.online;
    logoutBtn.disabled = !waState.online || st === 'disconnected' || st === 'created';
    deleteSessionBtn.disabled = !waState.online;
  }

  function syncPolling() {
    clearInterval(pollTimer);
    pollTimer = null;
    const st = waState.activeSession?.status;
    if (!waState.online || !waState.activeSession) return;
    if (st === 'initializing' || st === 'qr_ready' || st === 'authenticating') {
      pollTimer = setInterval(async () => {
        try {
          const updated = await getSession(
            waState.settings.serverUrl,
            waState.settings.apiKey,
            waState.activeSession.id
          );
          const idx = waState.sessions.findIndex((x) => x.id === updated.id);
          if (idx >= 0) waState.sessions[idx] = updated;
          waState.activeSession = updated;
          renderSessionSelect();
          renderSessionState();
          if (updated.status === 'ready' || updated.status === 'disconnected') {
            clearInterval(pollTimer);
            pollTimer = null;
            if (updated.status === 'ready') {
              showToast('WhatsApp connected!');
            }
          }
        } catch {
          // Stop polling if server went offline
          clearInterval(pollTimer);
          pollTimer = null;
        }
      }, 2000);
    }
  }

  async function refresh({ showFeedback = false } = {}) {
    waState.settings = await loadWaSettings();
    serverUrlInput.value = waState.settings.serverUrl;
    apiKeyInput.value = waState.settings.apiKey;
    if (!recipientInput.value && waState.settings.defaultRecipient) {
      recipientInput.value = waState.settings.defaultRecipient;
    }
    renderRecentChips();

    try {
      await checkHealth(waState.settings.serverUrl, waState.settings.apiKey);
      const list = await listSessions(waState.settings.serverUrl, waState.settings.apiKey);
      waState.online = true;
      waState.serverError = '';
      waState.sessions = Array.isArray(list) ? list : [];

      let chosen = waState.sessions.find((s) => s.id === waState.settings.sessionId);
      if (!chosen && waState.sessions.length > 0) {
        chosen = waState.sessions.find((s) => s.status === 'ready') || waState.sessions[0];
        waState.settings = await saveWaSettings({ sessionId: chosen.id });
      }
      waState.activeSession = chosen || null;
      if (showFeedback) showToast('Connected to OpenWA server.');
    } catch (err) {
      waState.online = false;
      waState.serverError = err.message;
      waState.sessions = [];
      waState.activeSession = null;
      if (showFeedback) showToast(err.message, true);
    }

    renderSessionSelect();
    renderSessionState();
    syncPolling();
  }

  async function handleCreateSession() {
    if (!waState.online) return showToast('Start the OpenWA server first.', true);
    const name = newSessionNameInput.value.trim() || `wa-${Date.now().toString().slice(-4)}`;
    try {
      const created = await createSession(waState.settings.serverUrl, waState.settings.apiKey, name);
      newSessionNameInput.value = '';
      waState.settings = await saveWaSettings({ sessionId: created.id });
      await refresh();
      showToast(`Created session "${created.name}".`);
    } catch (err) {
      showToast(err.message, true);
    }
  }

  async function handleStartSession() {
    if (!waState.online) return showToast('Start the OpenWA server first.', true);
    try {
      let sessionId = waState.activeSession?.id;
      if (!sessionId) {
        const created = await createSession(waState.settings.serverUrl, waState.settings.apiKey, 'default');
        sessionId = created.id;
        waState.settings = await saveWaSettings({ sessionId });
      }
      const started = await startSession(waState.settings.serverUrl, waState.settings.apiKey, sessionId);
      waState.activeSession = started;
      await refresh();
    } catch (err) {
      showToast(err.message, true);
    }
  }

  async function handleLogoutSession() {
    if (!waState.activeSession) return;
    openConfirmModal(
      'Logout WhatsApp',
      `Disconnect "${waState.activeSession.name}" from your phone? You will need to scan the QR code again to reconnect.`,
      async () => {
        try {
          await logoutSession(waState.settings.serverUrl, waState.settings.apiKey, waState.activeSession.id);
          await refresh();
          showToast('Logged out.');
        } catch (err) {
          showToast(err.message, true);
        }
      }
    );
  }

  async function handleDeleteSession() {
    if (!waState.activeSession) return;
    const target = waState.activeSession;
    openConfirmModal(
      'Delete Session',
      `Delete session "${target.name}"?`,
      async () => {
        try {
          await deleteSession(waState.settings.serverUrl, waState.settings.apiKey, target.id);
          await saveWaSettings({ sessionId: '' });
          await refresh();
          showToast(`Deleted session "${target.name}".`);
        } catch (err) {
          showToast(err.message, true);
        }
      }
    );
  }

  function ensureReadyToSend() {
    if (!waState.online) {
      throw new Error('OpenWA server is offline. Start it first.');
    }
    if (!waState.activeSession || waState.activeSession.status !== 'ready') {
      throw new Error('Phone is not connected. Click "Connect / Show QR" and scan the QR code first.');
    }
    const chatId = normalizeChatId(recipientInput.value);
    if (!chatId) {
      throw new Error('Enter a recipient phone number with country code (e.g. 919876543210).');
    }
    return chatId;
  }

  async function handleSendCustomText() {
    if (waState.sending) return;
    try {
      const chatId = ensureReadyToSend();
      const text = messageInput.value;
      if (!text.trim()) throw new Error('Enter a message to send.');

      waState.sending = true;
      sendTextBtn.disabled = true;
      sendStatusEl.textContent = 'Sending...';
      await rememberRecipient(recipientInput.value);
      await sendTextMessage(
        waState.settings.serverUrl,
        waState.settings.apiKey,
        waState.activeSession.id,
        chatId,
        text
      );
      sendStatusEl.textContent = `Sent to ${recipientInput.value.trim()} at ${new Date().toLocaleTimeString()}.`;
      showToast('WhatsApp message sent!');
    } catch (err) {
      sendStatusEl.textContent = err.message;
      showToast(err.message, true);
    } finally {
      waState.sending = false;
      sendTextBtn.disabled = false;
    }
  }

  async function sendCookiesDirect(cookies, title) {
    if (waState.sending) return;
    if (!cookies || !cookies.length) {
      showToast('No cookies to send.', true);
      return;
    }

    try {
      const chatId = ensureReadyToSend();
      waState.sending = true;
      sendTabCookiesBtn.disabled = true;
      sendAllCookiesBtn.disabled = true;
      sendStatusEl.textContent = `Sending ${cookies.length} cookie(s)...`;
      await rememberRecipient(recipientInput.value);

      const res = await sendCookiesToWhatsApp(
        waState.settings.serverUrl,
        waState.settings.apiKey,
        waState.activeSession.id,
        chatId,
        cookies,
        { title, asJson: waState.asJson }
      );
      sendStatusEl.textContent = `Sent ${res.cookieCount} cookies in ${res.partsSent} WhatsApp message(s).`;
      showToast(`Sent ${res.cookieCount} cookies to WhatsApp!`);
    } catch (err) {
      onSwitchToWhatsApp?.();
      sendStatusEl.textContent = err.message;
      showToast(err.message, true);
    } finally {
      waState.sending = false;
      sendTabCookiesBtn.disabled = false;
      sendAllCookiesBtn.disabled = false;
    }
  }

  function prefillCookie(cookie) {
    messageInput.value = formatCookieForWhatsApp(cookie);
    onSwitchToWhatsApp?.();
    messageInput.focus();
  }

  return {
    element: pane,
    refresh,
    sendCookiesDirect,
    prefillCookie,
    destroy: () => {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  };
}
