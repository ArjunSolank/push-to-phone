import {
  buildRemoveCookieDetails,
  buildSetCookieDetails,
  getCookieKey,
  needsRemoveBeforeSet,
  validateCookieDraft
} from './cookie-utils.js';

const hasBrowserPromiseApi = typeof globalThis.browser !== 'undefined' && Boolean(globalThis.browser?.cookies);

function getRoot() {
  return hasBrowserPromiseApi ? globalThis.browser : globalThis.chrome;
}

/**
 * Call a WebExtension API method returning a Promise in both Firefox and Chrome.
 * @param {'cookies' | 'tabs' | 'runtime'} namespace
 * @param {string} method
 * @param  {...any} args
 * @returns {Promise<any>}
 */
function callApi(namespace, method, ...args) {
  const root = getRoot();
  const api = root?.[namespace];
  if (!api || typeof api[method] !== 'function') {
    return Promise.reject(new Error(`Extension API ${namespace}.${method} is unavailable.`));
  }

  if (hasBrowserPromiseApi) {
    return api[method](...args);
  }

  return new Promise((resolve, reject) => {
    api[method](...args, (result) => {
      const err = globalThis.chrome?.runtime?.lastError;
      if (err) {
        reject(new Error(err.message || String(err)));
        return;
      }
      resolve(result);
    });
  });
}

/**
 * Produce a readable label for a browser cookie store ID.
 * @param {string} storeId
 * @returns {string}
 */
export function formatStoreLabel(storeId) {
  if (!storeId || storeId === '0' || storeId === 'firefox-default') return 'Default';
  if (storeId === '1' || storeId === 'firefox-private') return 'Private / Incognito';
  if (storeId.startsWith('firefox-container-')) {
    return `Container #${storeId.replace('firefox-container-', '')}`;
  }
  return `Store ${storeId}`;
}

/**
 * List all available cookie stores (Default, Incognito/Private, Containers).
 * @returns {Promise<{ id: string, label: string, tabIds: number[] }[]>}
 */
export async function getAllCookieStores() {
  try {
    const stores = await callApi('cookies', 'getAllCookieStores');
    return (stores || []).map((s) => ({
      id: s.id,
      label: formatStoreLabel(s.id),
      tabIds: s.tabIds || []
    }));
  } catch {
    return [{ id: '0', label: 'Default', tabIds: [] }];
  }
}

/**
 * Fetch cookies for a single store, optionally including partitioned cookies (CHIPS)
 * when supported by the browser.
 * @param {object} query
 * @returns {Promise<object[]>}
 */
async function fetchStoreCookies(query) {
  const base = await callApi('cookies', 'getAll', query);
  const byKey = new Map();
  for (const c of base || []) {
    byKey.set(getCookieKey(c), c);
  }

  // Try fetching CHIPS partitioned cookies when supported (Chrome 119+ / modern Firefox).
  try {
    const partitioned = await callApi('cookies', 'getAll', {
      ...query,
      partitionKey: {}
    });
    for (const c of partitioned || []) {
      const key = getCookieKey(c);
      if (!byKey.has(key)) {
        byKey.set(key, c);
      }
    }
  } catch {
    // Browser does not support partitionKey filter; ignore safely.
  }

  return Array.from(byKey.values());
}

/**
 * Fetch all browser cookies across all stores (or a specific storeId).
 * @param {{ storeId?: string }} options
 * @returns {Promise<object[]>}
 */
export async function getAllCookies({ storeId = 'all' } = {}) {
  if (storeId && storeId !== 'all') {
    return fetchStoreCookies({ storeId });
  }

  const stores = await getAllCookieStores();
  if (!stores.length) {
    return fetchStoreCookies({});
  }

  const byKey = new Map();
  const batches = await Promise.all(
    stores.map((store) => fetchStoreCookies({ storeId: store.id }).catch(() => []))
  );

  for (const batch of batches) {
    for (const c of batch) {
      byKey.set(getCookieKey(c), c);
    }
  }

  if (byKey.size === 0) {
    return fetchStoreCookies({});
  }

  return Array.from(byKey.values());
}

/**
 * Get the active browser tab (URL, hostname, cookieStoreId if exposed).
 * @returns {Promise<{ url: string, hostname: string, title: string, cookieStoreId?: string } | null>}
 */
export async function getActiveTabInfo() {
  try {
    const tabs = await callApi('tabs', 'query', { active: true, currentWindow: true });
    const tab = tabs?.[0];
    if (!tab || !tab.url) return null;
    try {
      const parsed = new URL(tab.url);
      if (!parsed.hostname) return null;
      return {
        url: tab.url,
        hostname: parsed.hostname,
        title: tab.title || parsed.hostname,
        cookieStoreId: tab.cookieStoreId
      };
    } catch {
      return null;
    }
  } catch {
    return null;
  }
}

/**
 * Remove a single cookie.
 * @param {object} cookie
 * @returns {Promise<void>}
 */
export async function deleteCookie(cookie) {
  const details = buildRemoveCookieDetails(cookie);
  const removed = await callApi('cookies', 'remove', details);
  if (!removed) {
    throw new Error(`Could not remove cookie "${cookie.name}" (${cookie.domain}).`);
  }
}

/**
 * Save a newly created or edited cookie. Handles identity changes (rename, domain,
 * hostOnly, path, storeId) by removing the old cookie and rolling back on failure.
 * @param {object | null} originalCookie
 * @param {object} draft
 * @returns {Promise<object>}
 */
export async function saveCookie(originalCookie, draft) {
  const errors = validateCookieDraft(draft);
  if (errors.length) {
    throw new Error(errors.join(' '));
  }

  const setDetails = buildSetCookieDetails(draft);
  const mustRemoveOld = needsRemoveBeforeSet(originalCookie, draft);

  if (mustRemoveOld && originalCookie) {
    await deleteCookie(originalCookie).catch(() => {
      // Proceed even if original already expired/vanished.
    });
  }

  try {
    const saved = await callApi('cookies', 'set', setDetails);
    if (!saved) {
      throw new Error('The browser rejected this cookie (check domain, Secure, or SameSite rules).');
    }
    return saved;
  } catch (err) {
    if (mustRemoveOld && originalCookie) {
      // Best-effort rollback if replacing the cookie failed.
      try {
        const rollbackDetails = buildSetCookieDetails(originalCookie);
        await callApi('cookies', 'set', rollbackDetails);
      } catch {
        // Ignore rollback failure.
      }
    }
    throw err;
  }
}

/**
 * Bulk-delete an array of cookies, returning { deleted, failed }.
 * @param {object[]} cookies
 * @returns {Promise<{ deleted: number, failed: number, errors: string[] }>}
 */
export async function bulkDeleteCookies(cookies) {
  let deleted = 0;
  let failed = 0;
  const errors = [];

  for (const cookie of cookies) {
    try {
      await deleteCookie(cookie);
      deleted++;
    } catch (err) {
      failed++;
      errors.push(`${cookie.name}@${cookie.domain}: ${err.message}`);
    }
  }

  return { deleted, failed, errors };
}

/**
 * Open (or focus) the full-page Cookie Manager tab.
 * @returns {Promise<void>}
 */
export async function openManagerTab() {
  const root = getRoot();
  const managerUrl = root.runtime.getURL('manager.html');

  try {
    const existing = await callApi('tabs', 'query', { url: managerUrl });
    if (existing && existing.length > 0) {
      await callApi('tabs', 'update', existing[0].id, { active: true });
      if (existing[0].windowId !== undefined && root.windows?.update) {
        await callApi('windows', 'update', existing[0].windowId, { focused: true }).catch(() => {});
      }
      return;
    }
  } catch {
    // Fallback to creating a new tab.
  }

  await callApi('tabs', 'create', { url: managerUrl });
}
