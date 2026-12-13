import {
  bulkDeleteCookies,
  deleteCookie,
  getActiveTabInfo,
  getAllCookies,
  getAllCookieStores,
  openManagerTab,
  saveCookie
} from './browser-api.js';
import {
  domainToHost,
  exportCookiesToJson,
  filterCookies,
  formatExpiration,
  fromDatetimeLocalValue,
  groupCookiesByDomain,
  normalizeSameSite,
  parseImportedCookies,
  toDatetimeLocalValue,
  tryDecodePreview
} from './cookie-utils.js';
import { createWaPanel } from './wa-panel.js';

const PAGE_CHUNK = 150;

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'className') {
      node.className = v;
    } else if (k === 'dataset') {
      Object.assign(node.dataset, v);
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

function sameSiteLabel(val) {
  const norm = normalizeSameSite(val);
  if (norm === 'no_restriction') return 'SameSite=None';
  if (norm === 'lax') return 'SameSite=Lax';
  if (norm === 'strict') return 'SameSite=Strict';
  return 'SameSite=Unspecified';
}

export async function initCookieApp(rootContainer, { mode = 'popup' } = {}) {
  document.body.classList.add(`mode-${mode}`);

  const state = {
    mode,
    cookies: [],
    filtered: [],
    stores: [],
    activeTab: null,
    scope: mode === 'popup' ? 'tab' : 'all',
    selectedDomain: 'all',
    domainQuery: '',
    search: '',
    storeId: 'all',
    flag: 'all',
    sameSite: 'all',
    sortBy: 'name',
    visibleLimit: PAGE_CHUNK,
    loading: true,
    loadError: ''
  };

  let toastTimer = null;
  let confirmAction = null;
  let editingOriginal = null;

  // --- Shell Layout ---
  const shell = el('div', { className: 'app-shell' });
  rootContainer.replaceChildren(shell);

  // Header
  const waDot = el('span', { className: 'status-dot' });
  const scopeTabBtn = el('button', { type: 'button', onClick: () => setScope('tab') }, 'This Tab');
  const scopeAllBtn = el('button', { type: 'button', onClick: () => setScope('all') }, 'All');
  const scopeWaBtn = el('button', { type: 'button', onClick: () => setScope('wa') }, waDot, 'WhatsApp');
  const scopeToggle = el('div', { className: 'segmented' }, scopeTabBtn, scopeAllBtn, scopeWaBtn);

  const brandSub = el('div', { className: 'brand-sub' }, 'Loading...');
  const openFullBtn =
    mode === 'popup'
      ? el(
          'button',
          {
            type: 'button',
            className: 'btn btn-sm',
            title: 'Open full-page Cookie Manager in a new tab',
            onClick: () => openManagerTab()
          },
          'Full View ↗'
        )
      : null;

  const topbar = el(
    'header',
    { className: 'topbar' },
    el(
      'div',
      { className: 'brand' },
      el('img', { src: 'icons/icon-32.png', alt: '' }),
      el(
        'div',
        { style: 'min-width:0' },
        el('div', { className: 'brand-title' }, 'Cookie Inspector & Editor'),
        brandSub
      )
    ),
    el(
      'div',
      { className: 'topbar-actions' },
      scopeToggle,
      el(
        'button',
        {
          type: 'button',
          className: 'btn btn-primary btn-sm',
          onClick: () => openEditorModal(null)
        },
        '+ Add'
      ),
      el(
        'button',
        {
          type: 'button',
          className: 'btn btn-sm',
          title: 'Refresh cookies',
          onClick: () => reloadAll({ showToastOnDone: true })
        },
        '↻'
      ),
      openFullBtn
    )
  );

  // Toolbar
  const searchInput = el('input', {
    type: 'text',
    className: 'input',
    placeholder: 'Search name, value, domain, or path...',
    onInput: (e) => {
      state.search = e.target.value;
      state.visibleLimit = PAGE_CHUNK;
      clearSearchBtn.classList.toggle('hidden', !state.search);
      applyFiltersAndRender();
    }
  });
  const clearSearchBtn = el(
    'button',
    {
      type: 'button',
      className: 'search-clear hidden',
      title: 'Clear search',
      onClick: () => {
        state.search = '';
        searchInput.value = '';
        clearSearchBtn.classList.add('hidden');
        applyFiltersAndRender();
      }
    },
    '×'
  );

  const storeSelect = el('select', {
    className: 'select filter-select',
    title: 'Cookie store',
    onChange: (e) => {
      state.storeId = e.target.value;
      state.visibleLimit = PAGE_CHUNK;
      applyFiltersAndRender();
    }
  });

  const flagSelect = el(
    'select',
    {
      className: 'select filter-select',
      title: 'Filter by flag',
      onChange: (e) => {
        state.flag = e.target.value;
        state.visibleLimit = PAGE_CHUNK;
        applyFiltersAndRender();
      }
    },
    el('option', { value: 'all' }, 'All Flags'),
    el('option', { value: 'httpOnly' }, 'HttpOnly'),
    el('option', { value: 'secure' }, 'Secure'),
    el('option', { value: 'session' }, 'Session'),
    el('option', { value: 'persistent' }, 'Persistent'),
    el('option', { value: 'hostOnly' }, 'Host-only'),
    el('option', { value: 'expired' }, 'Expired')
  );

  const sameSiteSelect = el(
    'select',
    {
      className: 'select filter-select',
      title: 'Filter by SameSite',
      onChange: (e) => {
        state.sameSite = e.target.value;
        state.visibleLimit = PAGE_CHUNK;
        applyFiltersAndRender();
      }
    },
    el('option', { value: 'all' }, 'All SameSite'),
    el('option', { value: 'lax' }, 'Lax'),
    el('option', { value: 'strict' }, 'Strict'),
    el('option', { value: 'no_restriction' }, 'None'),
    el('option', { value: 'unspecified' }, 'Unspecified')
  );

  const sortSelect = el(
    'select',
    {
      className: 'select filter-select',
      title: 'Sort cookies',
      onChange: (e) => {
        state.sortBy = e.target.value;
        applyFiltersAndRender();
      }
    },
    el('option', { value: 'name' }, 'Sort: Name'),
    el('option', { value: 'domain' }, 'Sort: Domain'),
    el('option', { value: 'expiry' }, 'Sort: Expiry')
  );

  const statsLabel = el('span', {}, 'Loading...');
  const sendVisibleToWaBtn = el(
    'button',
    {
      type: 'button',
      className: 'btn btn-sm',
      title: 'Send all currently visible cookies to WhatsApp',
      onClick: () => {
        const label =
          state.scope === 'tab' && state.activeTab
            ? `Cookies for ${state.activeTab.hostname}`
            : state.selectedDomain !== 'all'
              ? `Cookies for ${state.selectedDomain}`
              : `All Browser Cookies`;
        waPanel.sendCookiesDirect(state.filtered, label);
      }
    },
    'Send to WA'
  );
  const deleteFilteredBtn = el(
    'button',
    {
      type: 'button',
      className: 'btn btn-danger btn-sm',
      onClick: () => promptDeleteFiltered()
    },
    'Delete Visible'
  );

  const toolbar = el(
    'div',
    { className: 'toolbar' },
    el(
      'div',
      { className: 'toolbar-row' },
      el('div', { className: 'search-wrap' }, searchInput, clearSearchBtn),
      storeSelect,
      flagSelect,
      sameSiteSelect,
      mode === 'manager' ? sortSelect : null
    ),
    el(
      'div',
      { className: 'stats-bar' },
      statsLabel,
      el(
        'div',
        { className: 'stats-actions' },
        sendVisibleToWaBtn,
        el(
          'button',
          { type: 'button', className: 'btn btn-sm', onClick: () => openImportModal() },
          'Import'
        ),
        el(
          'button',
          { type: 'button', className: 'btn btn-sm', onClick: () => openExportModal() },
          'Export'
        ),
        deleteFilteredBtn
      )
    )
  );

  // Sidebar (for manager mode)
  const domainSearchInput = el('input', {
    type: 'text',
    className: 'input',
    placeholder: 'Filter domains...',
    onInput: (e) => {
      state.domainQuery = e.target.value.trim().toLowerCase();
      renderSidebar();
    }
  });
  const sidebarList = el('div', { className: 'sidebar-list' });
  const sidebar = el(
    'aside',
    { className: 'sidebar hidden' },
    el('div', { className: 'sidebar-header' }, domainSearchInput),
    sidebarList
  );

  const cookieListEl = el('div', { className: 'cookie-list' });
  const workspace = el(
    'div',
    { className: 'workspace' },
    sidebar,
    el('main', { className: 'content-pane' }, cookieListEl)
  );

  shell.append(topbar, toolbar, workspace);

  // Toast
  const toastEl = el('div', { className: 'toast hidden' });
  document.body.appendChild(toastEl);

  function showToast(message, isError = false) {
    toastEl.textContent = message;
    toastEl.classList.toggle('toast-error', isError);
    toastEl.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastEl.classList.add('hidden');
    }, 3000);
  }

  // --- Editor Modal ---
  const editorTitle = el('div', { className: 'modal-title' }, 'Edit Cookie');
  const editorErrorBox = el('div', { className: 'alert-error hidden' });
  const nameInput = el('input', { type: 'text', className: 'input input-mono', placeholder: 'session_id' });
  const domainInput = el('input', { type: 'text', className: 'input input-mono', placeholder: 'example.com' });
  const pathInput = el('input', { type: 'text', className: 'input input-mono', placeholder: '/' });
  const valueInput = el('textarea', {
    className: 'textarea textarea-mono',
    rows: '4',
    placeholder: 'Cookie value...',
    onInput: () => updateDecodedPreview()
  });
  const decodedPreviewEl = el('div', { className: 'decoded-box hidden' });
  const decodedKindEl = el('span', { className: 'field-hint' });

  const expiryInput = el('input', { type: 'datetime-local', className: 'input' });
  const sameSiteInput = el(
    'select',
    {
      className: 'select',
      onChange: () => {
        if (sameSiteInput.value === 'no_restriction' && !secureCheckbox.checked) {
          secureCheckbox.checked = true;
          showToast('Enabled Secure automatically (required for SameSite=None).');
        }
      }
    },
    el('option', { value: 'unspecified' }, 'Unspecified'),
    el('option', { value: 'lax' }, 'Lax'),
    el('option', { value: 'strict' }, 'Strict'),
    el('option', { value: 'no_restriction' }, 'None (no_restriction)')
  );

  const hostOnlyCheckbox = el('input', { type: 'checkbox' });
  const secureCheckbox = el('input', { type: 'checkbox' });
  const httpOnlyCheckbox = el('input', { type: 'checkbox' });
  const sessionCheckbox = el('input', {
    type: 'checkbox',
    onChange: () => {
      expiryInput.disabled = sessionCheckbox.checked;
    }
  });

  const editorStoreSelect = el('select', { className: 'select' });
  const extraMetaEl = el('div', { className: 'field-hint hidden' });
  const editorDeleteBtn = el(
    'button',
    {
      type: 'button',
      className: 'btn btn-danger',
      onClick: () => {
        if (!editingOriginal) return;
        const target = editingOriginal;
        openConfirmModal(
          'Delete Cookie',
          `Delete "${target.name}" on ${target.domain}?`,
          async () => {
            try {
              await deleteCookie(target);
              closeEditorModal();
              await reloadAll();
              showToast(`Deleted "${target.name}".`);
            } catch (err) {
              showToast(err.message, true);
            }
          }
        );
      }
    },
    'Delete'
  );
  const editorDuplicateBtn = el(
    'button',
    {
      type: 'button',
      className: 'btn',
      title: 'Save as a separate new cookie without modifying the original',
      onClick: () => handleSaveEditor(true)
    },
    'Save as New'
  );

  function applyExpiryPreset(secondsToAdd) {
    sessionCheckbox.checked = false;
    expiryInput.disabled = false;
    const epoch = Math.floor(Date.now() / 1000) + secondsToAdd;
    expiryInput.value = toDatetimeLocalValue(epoch);
  }

  function updateDecodedPreview() {
    const preview = tryDecodePreview(valueInput.value);
    if (preview) {
      decodedKindEl.textContent = `Decoded preview (${preview.kind})`;
      decodedPreviewEl.textContent = preview.text;
      decodedPreviewEl.classList.remove('hidden');
    } else {
      decodedKindEl.textContent = '';
      decodedPreviewEl.classList.add('hidden');
    }
  }

  const editorBackdrop = el(
    'div',
    {
      className: 'modal-backdrop hidden',
      onClick: (e) => {
        if (e.target === editorBackdrop) closeEditorModal();
      }
    },
    el(
      'div',
      { className: 'modal' },
      el(
        'div',
        { className: 'modal-header' },
        editorTitle,
        el(
          'button',
          { type: 'button', className: 'btn btn-ghost btn-icon', onClick: () => closeEditorModal() },
          '×'
        )
      ),
      el(
        'div',
        { className: 'modal-body' },
        editorErrorBox,
        el(
          'div',
          { className: 'form-grid' },
          el('div', { className: 'field' }, el('label', {}, 'Name'), nameInput),
          el('div', { className: 'field' }, el('label', {}, 'Domain'), domainInput)
        ),
        el(
          'div',
          { className: 'field' },
          el(
            'div',
            { className: 'field-label-row' },
            el('label', {}, 'Value'),
            el(
              'button',
              {
                type: 'button',
                className: 'btn btn-ghost btn-sm',
                onClick: async () => {
                  try {
                    await navigator.clipboard.writeText(valueInput.value);
                    showToast('Value copied to clipboard.');
                  } catch {
                    showToast('Clipboard copy failed.', true);
                  }
                }
              },
              'Copy Value'
            )
          ),
          valueInput,
          decodedKindEl,
          decodedPreviewEl
        ),
        el(
          'div',
          { className: 'form-grid' },
          el('div', { className: 'field' }, el('label', {}, 'Path'), pathInput),
          el('div', { className: 'field' }, el('label', {}, 'SameSite'), sameSiteInput)
        ),
        el(
          'div',
          { className: 'form-grid' },
          el(
            'div',
            { className: 'field' },
            el('label', {}, 'Expiration (Local Time)'),
            expiryInput,
            el(
              'div',
              { className: 'preset-row' },
              el('button', { type: 'button', className: 'btn btn-sm', onClick: () => applyExpiryPreset(3600) }, '+1h'),
              el('button', { type: 'button', className: 'btn btn-sm', onClick: () => applyExpiryPreset(86400) }, '+1d'),
              el('button', { type: 'button', className: 'btn btn-sm', onClick: () => applyExpiryPreset(86400 * 30) }, '+30d'),
              el('button', { type: 'button', className: 'btn btn-sm', onClick: () => applyExpiryPreset(86400 * 365) }, '+1y')
            )
          ),
          el('div', { className: 'field' }, el('label', {}, 'Cookie Store'), editorStoreSelect)
        ),
        el(
          'div',
          { className: 'checkbox-row' },
          el('label', { className: 'checkbox-item', title: 'Bind strictly to this exact host without subdomains' }, hostOnlyCheckbox, 'Host-only'),
          el('label', { className: 'checkbox-item', title: 'Send cookie only over HTTPS' }, secureCheckbox, 'Secure'),
          el('label', { className: 'checkbox-item', title: 'Hide cookie from page JavaScript (document.cookie)' }, httpOnlyCheckbox, 'HttpOnly'),
          el('label', { className: 'checkbox-item', title: 'Expires when browser session ends' }, sessionCheckbox, 'Session')
        ),
        extraMetaEl
      ),
      el(
        'div',
        { className: 'modal-footer' },
        editorDeleteBtn,
        el(
          'div',
          { className: 'modal-footer-right' },
          editorDuplicateBtn,
          el('button', { type: 'button', className: 'btn', onClick: () => closeEditorModal() }, 'Cancel'),
          el(
            'button',
            { type: 'button', className: 'btn btn-primary', onClick: () => handleSaveEditor(false) },
            'Save Cookie'
          )
        )
      )
    )
  );
  document.body.appendChild(editorBackdrop);

  function openEditorModal(cookie) {
    editingOriginal = cookie ? { ...cookie } : null;
    editorErrorBox.classList.add('hidden');
    editorErrorBox.textContent = '';

    populateStoreSelect(editorStoreSelect, false);

    if (cookie) {
      editorTitle.textContent = `Edit "${cookie.name}"`;
      nameInput.value = cookie.name || '';
      domainInput.value = domainToHost(cookie.domain || '');
      pathInput.value = cookie.path || '/';
      valueInput.value = cookie.value ?? '';
      sameSiteInput.value = normalizeSameSite(cookie.sameSite);
      hostOnlyCheckbox.checked = Boolean(cookie.hostOnly);
      secureCheckbox.checked = Boolean(cookie.secure);
      httpOnlyCheckbox.checked = Boolean(cookie.httpOnly);
      sessionCheckbox.checked = Boolean(cookie.session);
      expiryInput.disabled = Boolean(cookie.session);
      expiryInput.value = toDatetimeLocalValue(cookie.expirationDate);
      if (cookie.storeId) {
        editorStoreSelect.value = cookie.storeId;
      }
      editorDeleteBtn.classList.remove('hidden');
      editorDuplicateBtn.classList.remove('hidden');

      const metaParts = [];
      if (cookie.firstPartyDomain) metaParts.push(`firstPartyDomain: ${cookie.firstPartyDomain}`);
      if (cookie.partitionKey) metaParts.push(`partitionKey: ${JSON.stringify(cookie.partitionKey)}`);
      if (metaParts.length) {
        extraMetaEl.textContent = `Preserved metadata: ${metaParts.join(' | ')}`;
        extraMetaEl.classList.remove('hidden');
      } else {
        extraMetaEl.classList.add('hidden');
      }
    } else {
      editorTitle.textContent = 'Create New Cookie';
      const defaultDomain =
        state.selectedDomain !== 'all'
          ? state.selectedDomain
          : state.activeTab?.hostname || 'example.com';
      nameInput.value = '';
      domainInput.value = defaultDomain;
      pathInput.value = '/';
      valueInput.value = '';
      sameSiteInput.value = 'lax';
      hostOnlyCheckbox.checked = true;
      secureCheckbox.checked = state.activeTab?.url?.startsWith('https://') ?? true;
      httpOnlyCheckbox.checked = false;
      sessionCheckbox.checked = false;
      expiryInput.disabled = false;
      expiryInput.value = toDatetimeLocalValue(Math.floor(Date.now() / 1000) + 86400 * 30);
      if (state.storeId !== 'all') {
        editorStoreSelect.value = state.storeId;
      } else if (state.activeTab?.cookieStoreId) {
        editorStoreSelect.value = state.activeTab.cookieStoreId;
      }
      editorDeleteBtn.classList.add('hidden');
      editorDuplicateBtn.classList.add('hidden');
      extraMetaEl.classList.add('hidden');
    }

    updateDecodedPreview();
    editorBackdrop.classList.remove('hidden');
    nameInput.focus();
  }

  function closeEditorModal() {
    editorBackdrop.classList.add('hidden');
    editingOriginal = null;
  }

  async function handleSaveEditor(asNew) {
    editorErrorBox.classList.add('hidden');
    const isSession = sessionCheckbox.checked;
    const expSeconds = isSession ? undefined : fromDatetimeLocalValue(expiryInput.value);

    const draft = {
      name: nameInput.value,
      value: valueInput.value,
      domain: domainInput.value.trim(),
      path: pathInput.value.trim() || '/',
      sameSite: sameSiteInput.value,
      hostOnly: hostOnlyCheckbox.checked,
      secure: secureCheckbox.checked,
      httpOnly: httpOnlyCheckbox.checked,
      session: isSession,
      expirationDate: expSeconds,
      storeId: editorStoreSelect.value || undefined,
      firstPartyDomain: editingOriginal?.firstPartyDomain,
      partitionKey: editingOriginal?.partitionKey
    };

    try {
      await saveCookie(asNew ? null : editingOriginal, draft);
      closeEditorModal();
      await reloadAll();
      showToast(asNew ? `Created copy "${draft.name}".` : `Saved "${draft.name}".`);
    } catch (err) {
      editorErrorBox.textContent = err.message;
      editorErrorBox.classList.remove('hidden');
    }
  }

  // --- Confirm Modal (safe replacement for window.confirm in extension popups) ---
  const confirmTitleEl = el('div', { className: 'modal-title' }, 'Confirm');
  const confirmMsgEl = el('div', { style: 'color: var(--text-muted);' });
  const confirmOkBtn = el(
    'button',
    {
      type: 'button',
      className: 'btn btn-danger',
      onClick: async () => {
        const fn = confirmAction;
        closeConfirmModal();
        if (fn) await fn();
      }
    },
    'Confirm'
  );
  const confirmBackdrop = el(
    'div',
    {
      className: 'modal-backdrop hidden',
      onClick: (e) => {
        if (e.target === confirmBackdrop) closeConfirmModal();
      }
    },
    el(
      'div',
      { className: 'modal', style: 'max-width:400px;' },
      el('div', { className: 'modal-header' }, confirmTitleEl),
      el('div', { className: 'modal-body' }, confirmMsgEl),
      el(
        'div',
        { className: 'modal-footer' },
        el(
          'div',
          { className: 'modal-footer-right' },
          el('button', { type: 'button', className: 'btn', onClick: () => closeConfirmModal() }, 'Cancel'),
          confirmOkBtn
        )
      )
    )
  );
  document.body.appendChild(confirmBackdrop);

  function openConfirmModal(title, message, onConfirm) {
    confirmTitleEl.textContent = title;
    confirmMsgEl.textContent = message;
    confirmAction = onConfirm;
    confirmBackdrop.classList.remove('hidden');
  }

  function closeConfirmModal() {
    confirmBackdrop.classList.add('hidden');
    confirmAction = null;
  }

  const waPanel = createWaPanel({
    getState: () => state,
    showToast,
    openConfirmModal,
    onStatusChange: (statusKind) => {
      waDot.className = `status-dot${statusKind === 'ready' ? ' ready' : statusKind === 'qr' ? ' qr' : ''}`;
    },
    onSwitchToWhatsApp: () => setScope('wa')
  });
  shell.appendChild(waPanel.element);

  // --- Import / Export Modals ---
  const importErrorBox = el('div', { className: 'alert-error hidden' });
  const importTextarea = el('textarea', {
    className: 'textarea textarea-mono',
    rows: '8',
    placeholder: 'Paste JSON array of cookies here...'
  });
  const importFileInput = el('input', {
    type: 'file',
    accept: '.json,application/json',
    style: 'display:none',
    onChange: async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      importTextarea.value = await file.text();
      importFileInput.value = '';
    }
  });
  const importBackdrop = el(
    'div',
    {
      className: 'modal-backdrop hidden',
      onClick: (e) => {
        if (e.target === importBackdrop) importBackdrop.classList.add('hidden');
      }
    },
    el(
      'div',
      { className: 'modal' },
      el(
        'div',
        { className: 'modal-header' },
        el('div', { className: 'modal-title' }, 'Import Cookies (JSON)'),
        el(
          'button',
          { type: 'button', className: 'btn btn-ghost btn-icon', onClick: () => importBackdrop.classList.add('hidden') },
          '×'
        )
      ),
      el(
        'div',
        { className: 'modal-body' },
        importErrorBox,
        el(
          'div',
          { className: 'field-label-row' },
          el('span', { className: 'field-hint' }, 'Supports Cookie Inspector / Cookie-Editor JSON arrays.'),
          el(
            'button',
            { type: 'button', className: 'btn btn-sm', onClick: () => importFileInput.click() },
            'Load .json File'
          )
        ),
        importFileInput,
        importTextarea
      ),
      el(
        'div',
        { className: 'modal-footer' },
        el(
          'div',
          { className: 'modal-footer-right' },
          el('button', { type: 'button', className: 'btn', onClick: () => importBackdrop.classList.add('hidden') }, 'Cancel'),
          el(
            'button',
            { type: 'button', className: 'btn btn-primary', onClick: () => runImport() },
            'Import Cookies'
          )
        )
      )
    )
  );
  document.body.appendChild(importBackdrop);

  function openImportModal() {
    importErrorBox.classList.add('hidden');
    importErrorBox.textContent = '';
    importTextarea.value = '';
    importBackdrop.classList.remove('hidden');
  }

  async function runImport() {
    importErrorBox.classList.add('hidden');
    const { drafts, errors } = parseImportedCookies(importTextarea.value);
    if (errors.length && !drafts.length) {
      importErrorBox.textContent = errors.slice(0, 3).join(' | ');
      importErrorBox.classList.remove('hidden');
      return;
    }

    let ok = 0;
    let fail = 0;
    const runtimeErrors = [...errors];

    for (const draft of drafts) {
      try {
        await saveCookie(null, draft);
        ok++;
      } catch (err) {
        fail++;
        runtimeErrors.push(`${draft.name}@${draft.domain}: ${err.message}`);
      }
    }

    await reloadAll();
    if (fail > 0 || errors.length > 0) {
      importErrorBox.textContent = `Imported ${ok}, failed ${fail + errors.length}. ${runtimeErrors.slice(0, 2).join(' | ')}`;
      importErrorBox.classList.remove('hidden');
    } else {
      importBackdrop.classList.add('hidden');
      showToast(`Imported ${ok} cookie${ok === 1 ? '' : 's'}.`);
    }
  }

  const exportTextarea = el('textarea', {
    className: 'textarea textarea-mono',
    rows: '10',
    readonly: true
  });
  const exportSubtitle = el('div', { className: 'field-hint' });
  const exportBackdrop = el(
    'div',
    {
      className: 'modal-backdrop hidden',
      onClick: (e) => {
        if (e.target === exportBackdrop) exportBackdrop.classList.add('hidden');
      }
    },
    el(
      'div',
      { className: 'modal' },
      el(
        'div',
        { className: 'modal-header' },
        el('div', { className: 'modal-title' }, 'Export Visible Cookies (JSON)'),
        el(
          'button',
          { type: 'button', className: 'btn btn-ghost btn-icon', onClick: () => exportBackdrop.classList.add('hidden') },
          '×'
        )
      ),
      el(
        'div',
        { className: 'modal-body' },
        exportSubtitle,
        exportTextarea
      ),
      el(
        'div',
        { className: 'modal-footer' },
        el(
          'div',
          { className: 'modal-footer-right' },
          el('button', { type: 'button', className: 'btn', onClick: () => exportBackdrop.classList.add('hidden') }, 'Close'),
          el(
            'button',
            {
              type: 'button',
              className: 'btn',
              onClick: async () => {
                try {
                  await navigator.clipboard.writeText(exportTextarea.value);
                  showToast('JSON copied to clipboard.');
                } catch {
                  showToast('Failed to copy JSON.', true);
                }
              }
            },
            'Copy JSON'
          ),
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-primary',
              onClick: () => {
                const blob = new Blob([exportTextarea.value], { type: 'application/json' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = `cookies-${new Date().toISOString().slice(0, 10)}.json`;
                a.click();
                setTimeout(() => URL.revokeObjectURL(url), 1000);
              }
            },
            'Download .json'
          )
        )
      )
    )
  );
  document.body.appendChild(exportBackdrop);

  function openExportModal() {
    exportSubtitle.textContent = `Exporting ${state.filtered.length} currently visible cookie${state.filtered.length === 1 ? '' : 's'}.`;
    exportTextarea.value = exportCookiesToJson(state.filtered);
    exportBackdrop.classList.remove('hidden');
  }

  function promptDeleteFiltered() {
    if (!state.filtered.length) return;
    const count = state.filtered.length;
    openConfirmModal(
      'Delete Visible Cookies',
      `Are you sure you want to delete all ${count} currently visible cookie${count === 1 ? '' : 's'}? This cannot be undone.`,
      async () => {
        const res = await bulkDeleteCookies(state.filtered);
        await reloadAll();
        if (res.failed > 0) {
          showToast(`Deleted ${res.deleted}, failed ${res.failed}.`, true);
        } else {
          showToast(`Deleted ${res.deleted} cookie${res.deleted === 1 ? '' : 's'}.`);
        }
      }
    );
  }

  // --- Scope & Rendering ---
  function populateStoreSelect(selectEl, includeAllOption) {
    const prev = selectEl.value;
    selectEl.replaceChildren();
    if (includeAllOption) {
      selectEl.appendChild(el('option', { value: 'all' }, 'All Stores'));
    }
    for (const store of state.stores) {
      selectEl.appendChild(el('option', { value: store.id }, store.label));
    }
    if (prev && Array.from(selectEl.options).some((o) => o.value === prev)) {
      selectEl.value = prev;
    }
  }

  function setScope(nextScope) {
    state.scope = nextScope;
    state.selectedDomain = 'all';
    state.visibleLimit = PAGE_CHUNK;
    updateScopeUI();
    if (nextScope === 'wa') {
      waPanel.refresh();
    } else {
      applyFiltersAndRender();
    }
  }

  function updateScopeUI() {
    const isTab = state.scope === 'tab';
    const isAll = state.scope === 'all';
    const isWa = state.scope === 'wa';

    scopeTabBtn.classList.toggle('active', isTab);
    scopeAllBtn.classList.toggle('active', isAll);
    scopeWaBtn.classList.toggle('active', isWa);
    scopeTabBtn.disabled = !state.activeTab;

    toolbar.classList.toggle('hidden', isWa);
    workspace.classList.toggle('hidden', isWa);
    waPanel.element.classList.toggle('hidden', !isWa);

    if (mode === 'manager') {
      sidebar.classList.toggle('hidden', !isAll);
    }

    if (isWa) {
      brandSub.textContent = 'WhatsApp Gateway & Cookie Sender';
    } else if (isTab && state.activeTab) {
      brandSub.textContent = state.activeTab.hostname;
    } else {
      const domainCount = groupCookiesByDomain(state.cookies).length;
      brandSub.textContent = `${state.cookies.length} cookies across ${domainCount} domains`;
    }
  }

  function renderSidebar() {
    if (mode !== 'manager' || state.scope !== 'all') return;
    const groups = groupCookiesByDomain(state.cookies);
    const filteredGroups = state.domainQuery
      ? groups.filter((g) => g.domain.includes(state.domainQuery))
      : groups;

    const items = [
      el(
        'button',
        {
          type: 'button',
          className: `domain-item ${state.selectedDomain === 'all' ? 'active' : ''}`,
          onClick: () => {
            state.selectedDomain = 'all';
            state.visibleLimit = PAGE_CHUNK;
            renderSidebar();
            applyFiltersAndRender();
          }
        },
        el('span', { className: 'domain-name' }, 'All Domains'),
        el('span', { className: 'domain-count' }, String(state.cookies.length))
      )
    ];

    for (const group of filteredGroups) {
      items.push(
        el(
          'button',
          {
            type: 'button',
            className: `domain-item ${state.selectedDomain === group.domain ? 'active' : ''}`,
            onClick: () => {
              state.selectedDomain = group.domain;
              state.visibleLimit = PAGE_CHUNK;
              renderSidebar();
              applyFiltersAndRender();
            }
          },
          el('span', { className: 'domain-name', title: group.domain }, group.domain),
          el('span', { className: 'domain-count' }, String(group.count))
        )
      );
    }

    sidebarList.replaceChildren(...items);
  }

  function sortCookiesList(list) {
    const copy = [...list];
    if (state.sortBy === 'domain') {
      copy.sort((a, b) =>
        domainToHost(a.domain).localeCompare(domainToHost(b.domain)) || a.name.localeCompare(b.name)
      );
    } else if (state.sortBy === 'expiry') {
      copy.sort((a, b) => {
        const ea = a.session ? Number.MAX_SAFE_INTEGER : Number(a.expirationDate || 0);
        const eb = b.session ? Number.MAX_SAFE_INTEGER : Number(b.expirationDate || 0);
        return ea - eb;
      });
    } else {
      copy.sort((a, b) => a.name.localeCompare(b.name) || a.domain.localeCompare(b.domain));
    }
    return copy;
  }

  function renderCookieCard(cookie) {
    const expiryText = formatExpiration(cookie.expirationDate, cookie.session);
    const isExpired =
      !cookie.session && Number.isFinite(Number(cookie.expirationDate)) && cookie.expirationDate * 1000 <= Date.now();

    const badges = [
      cookie.httpOnly ? el('span', { className: 'badge badge-purple' }, 'HttpOnly') : null,
      cookie.secure ? el('span', { className: 'badge badge-green' }, 'Secure') : null,
      cookie.hostOnly ? el('span', { className: 'badge badge-blue' }, 'HostOnly') : null,
      el('span', { className: 'badge' }, sameSiteLabel(cookie.sameSite)),
      el(
        'span',
        { className: `badge ${cookie.session ? 'badge-amber' : isExpired ? 'badge-red' : ''}` },
        cookie.session ? 'Session' : isExpired ? `Expired (${expiryText})` : `Expires ${expiryText}`
      )
    ];

    if (state.stores.length > 1 && cookie.storeId) {
      const storeObj = state.stores.find((s) => s.id === cookie.storeId);
      badges.push(el('span', { className: 'badge' }, storeObj ? storeObj.label : cookie.storeId));
    }

    if (cookie.partitionKey) {
      badges.push(el('span', { className: 'badge badge-blue' }, 'Partitioned'));
    }

    return el(
      'div',
      { className: 'cookie-card' },
      el(
        'div',
        { className: 'cookie-card-head' },
        el(
          'div',
          { className: 'cookie-identity' },
          el('div', { className: 'cookie-name' }, cookie.name || '(unnamed)'),
          el('div', { className: 'cookie-meta' }, `${cookie.domain}${cookie.path || '/'}`)
        ),
        el(
          'div',
          { className: 'cookie-actions' },
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-sm',
              title: 'Send this cookie to WhatsApp',
              onClick: () => waPanel.prefillCookie(cookie)
            },
            'WA'
          ),
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-sm',
              title: 'Copy cookie value',
              onClick: async () => {
                try {
                  await navigator.clipboard.writeText(cookie.value ?? '');
                  showToast(`Copied "${cookie.name}" value.`);
                } catch {
                  showToast('Clipboard copy failed.', true);
                }
              }
            },
            'Copy'
          ),
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-sm',
              onClick: () => openEditorModal(cookie)
            },
            'Edit'
          ),
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-danger btn-sm',
              onClick: () => {
                openConfirmModal(
                  'Delete Cookie',
                  `Delete "${cookie.name}" on ${cookie.domain}?`,
                  async () => {
                    try {
                      await deleteCookie(cookie);
                      await reloadAll();
                      showToast(`Deleted "${cookie.name}".`);
                    } catch (err) {
                      showToast(err.message, true);
                    }
                  }
                );
              }
            },
            'Del'
          )
        )
      ),
      el(
        'div',
        {
          className: 'cookie-value-preview',
          title: 'Click to edit cookie',
          onClick: () => openEditorModal(cookie)
        },
        cookie.value ? cookie.value : '(empty value)'
      ),
      el('div', { className: 'cookie-badges' }, ...badges)
    );
  }

  function applyFiltersAndRender() {
    if (state.loading) {
      cookieListEl.replaceChildren(
        el('div', { className: 'empty-state' }, el('h3', {}, 'Loading cookies...'))
      );
      return;
    }

    if (state.loadError) {
      cookieListEl.replaceChildren(
        el(
          'div',
          { className: 'empty-state' },
          el('h3', {}, 'Could not read cookies'),
          el('p', {}, state.loadError),
          el('button', { type: 'button', className: 'btn btn-primary', onClick: () => reloadAll() }, 'Retry')
        )
      );
      return;
    }

    const filtered = filterCookies(state.cookies, {
      scope: state.scope,
      tabHost: state.activeTab?.hostname || '',
      domain: state.scope === 'all' ? state.selectedDomain : 'all',
      storeId: state.storeId,
      flag: state.flag,
      sameSite: state.sameSite,
      search: state.search
    });

    state.filtered = sortCookiesList(filtered);
    sendVisibleToWaBtn.disabled = state.filtered.length === 0;
    deleteFilteredBtn.disabled = state.filtered.length === 0;
    statsLabel.textContent =
      state.scope === 'tab' && state.activeTab
        ? `Showing ${state.filtered.length} cookie${state.filtered.length === 1 ? '' : 's'} for ${state.activeTab.hostname} (${state.cookies.length} total in browser)`
        : `Showing ${state.filtered.length} of ${state.cookies.length} total cookies`;

    if (!state.filtered.length) {
      cookieListEl.replaceChildren(
        el(
          'div',
          { className: 'empty-state' },
          el('h3', {}, 'No matching cookies'),
          el(
            'p',
            {},
            state.scope === 'tab'
              ? 'No cookies match this page or current filter. Switch to "All Cookies" or add a new cookie.'
              : 'Try clearing your search/filters or add a new cookie.'
          ),
          state.scope === 'tab'
            ? el(
                'button',
                { type: 'button', className: 'btn btn-primary', onClick: () => setScope('all') },
                'View All Browser Cookies'
              )
            : null
        )
      );
      return;
    }

    const slice = state.filtered.slice(0, state.visibleLimit);
    const nodes = slice.map(renderCookieCard);

    if (state.filtered.length > state.visibleLimit) {
      const remaining = state.filtered.length - state.visibleLimit;
      nodes.push(
        el(
          'div',
          { style: 'display:flex;justify-content:center;gap:8px;padding:8px 0;' },
          el(
            'button',
            {
              type: 'button',
              className: 'btn',
              onClick: () => {
                state.visibleLimit += PAGE_CHUNK;
                applyFiltersAndRender();
              }
            },
            `Load ${Math.min(PAGE_CHUNK, remaining)} more (${remaining} remaining)`
          ),
          el(
            'button',
            {
              type: 'button',
              className: 'btn',
              onClick: () => {
                state.visibleLimit = state.filtered.length;
                applyFiltersAndRender();
              }
            },
            'Show All'
          )
        )
      );
    }

    cookieListEl.replaceChildren(...nodes);
  }

  async function reloadAll({ showToastOnDone = false } = {}) {
    state.loading = true;
    state.loadError = '';
    try {
      const [stores, cookies, activeTab] = await Promise.all([
        getAllCookieStores(),
        getAllCookies({ storeId: 'all' }),
        getActiveTabInfo()
      ]);

      state.stores = stores;
      state.cookies = cookies;
      state.activeTab = activeTab;

      // Fall back to All Cookies if popup is opened on a special page (chrome://, about:blank, etc.)
      if (state.scope === 'tab' && !state.activeTab) {
        state.scope = 'all';
      }

      populateStoreSelect(storeSelect, true);
      storeSelect.classList.toggle('hidden', state.stores.length <= 1);

      state.loading = false;
      updateScopeUI();
      renderSidebar();
      applyFiltersAndRender();
      if (showToastOnDone) {
        showToast(`Refreshed (${state.cookies.length} cookies).`);
      }
    } catch (err) {
      state.loading = false;
      state.loadError = err.message || String(err);
      applyFiltersAndRender();
    }
  }

  // Keyboard shortcut: Escape closes open modals
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!confirmBackdrop.classList.contains('hidden')) {
      closeConfirmModal();
    } else if (!editorBackdrop.classList.contains('hidden')) {
      closeEditorModal();
    } else if (!importBackdrop.classList.contains('hidden')) {
      importBackdrop.classList.add('hidden');
    } else if (!exportBackdrop.classList.contains('hidden')) {
      exportBackdrop.classList.add('hidden');
    }
  });

  await reloadAll();
  waPanel.refresh();
}
