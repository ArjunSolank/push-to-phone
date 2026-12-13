/**
 * Pure, browser-agnostic cookie helper utilities.
 * Shared by both the extension UI and the Node test suite.
 */

const VALID_SAMESITE = new Set([
  'no_restriction',
  'lax',
  'strict',
  'unspecified'
]);

/**
 * Normalize SameSite values across Chrome, Firefox, and JSON exports.
 * @param {string | null | undefined} value
 * @returns {'no_restriction' | 'lax' | 'strict' | 'unspecified'}
 */
export function normalizeSameSite(value) {
  if (!value || typeof value !== 'string') return 'unspecified';
  const lower = value.trim().toLowerCase();
  if (lower === 'none' || lower === 'no_restriction') return 'no_restriction';
  if (lower === 'lax') return 'lax';
  if (lower === 'strict') return 'strict';
  if (VALID_SAMESITE.has(lower)) return lower;
  return 'unspecified';
}

/**
 * Strip leading dot from a cookie domain to obtain a valid URL hostname.
 * Wraps bare IPv6 literals in brackets if needed.
 * @param {string} domain
 * @returns {string}
 */
export function domainToHost(domain) {
  if (!domain || typeof domain !== 'string') return '';
  let host = domain.trim().replace(/^\.+/, '');
  if (host.includes(':') && !host.startsWith('[')) {
    host = `[${host}]`;
  }
  return host;
}

/**
 * Format domain consistently for display and storage based on hostOnly flag.
 * @param {string} domain
 * @param {boolean} hostOnly
 * @returns {string}
 */
export function formatCookieDomain(domain, hostOnly) {
  const clean = (domain || '').trim().replace(/^\.+/, '');
  if (!clean) return '';
  return hostOnly ? clean : `.${clean}`;
}

/**
 * Build the required `url` argument for browser.cookies.set / remove.
 * @param {{ domain?: string, path?: string, secure?: boolean }} cookie
 * @returns {string}
 */
export function buildCookieUrl(cookie) {
  const host = domainToHost(cookie?.domain || '');
  if (!host) return '';
  const scheme = cookie?.secure ? 'https://' : 'http://';
  const rawPath = cookie?.path || '/';
  const path = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
  return `${scheme}${host}${path}`;
}

/**
 * Validate a cookie draft before calling cookies.set.
 * Returns an array of human-readable error strings (empty if valid).
 * @param {object} draft
 * @returns {string[]}
 */
export function validateCookieDraft(draft) {
  const errors = [];
  if (!draft || typeof draft !== 'object') {
    return ['Invalid cookie payload.'];
  }

  const name = typeof draft.name === 'string' ? draft.name : '';
  if (!name.trim()) {
    errors.push('Cookie name is required.');
  } else if (/[\r\n;=]/.test(name)) {
    errors.push('Cookie name cannot contain ";", "=", or newlines.');
  }

  const rawDomain = typeof draft.domain === 'string' ? draft.domain.trim() : '';
  if (!rawDomain) {
    errors.push('Domain is required (for example: example.com).');
  } else if (/^https?:\/\//i.test(rawDomain) || rawDomain.includes('/') || /\s/.test(rawDomain)) {
    errors.push('Domain must be a hostname only (no http://, spaces, or /path).');
  }

  const path = typeof draft.path === 'string' ? draft.path : '/';
  if (!path.startsWith('/')) {
    errors.push('Path must start with "/".');
  }

  const sameSite = normalizeSameSite(draft.sameSite);
  if (sameSite === 'no_restriction' && !draft.secure) {
    errors.push('SameSite=None requires the Secure flag to be enabled.');
  }

  if (name.startsWith('__Secure-') && !draft.secure) {
    errors.push('Cookies prefixed with "__Secure-" must have Secure enabled.');
  }

  if (name.startsWith('__Host-')) {
    if (!draft.secure) {
      errors.push('Cookies prefixed with "__Host-" must have Secure enabled.');
    }
    if (!draft.hostOnly) {
      errors.push('Cookies prefixed with "__Host-" must be Host-only.');
    }
    if (path !== '/') {
      errors.push('Cookies prefixed with "__Host-" must have Path set to "/".');
    }
  }

  if (!draft.session) {
    const exp = Number(draft.expirationDate);
    if (!Number.isFinite(exp) || exp <= 0) {
      errors.push('Expiration must be a valid future/positive timestamp or marked as Session.');
    }
  }

  return errors;
}

/**
 * Construct the exact parameter object accepted by chrome/browser.cookies.set.
 * @param {object} draft
 * @returns {object}
 */
export function buildSetCookieDetails(draft) {
  const hostOnly = Boolean(draft.hostOnly);
  const cleanHost = domainToHost(draft.domain || '');
  const path = draft.path && draft.path.startsWith('/') ? draft.path : '/';
  const secure = Boolean(draft.secure);

  const details = {
    url: buildCookieUrl({ domain: cleanHost, path, secure }),
    name: draft.name,
    value: draft.value ?? '',
    path,
    secure,
    httpOnly: Boolean(draft.httpOnly),
    sameSite: normalizeSameSite(draft.sameSite)
  };

  // Omitting `domain` tells the browser to store a host-only cookie.
  if (!hostOnly) {
    details.domain = cleanHost.replace(/^\[|\]$/g, '');
  }

  if (!draft.session && draft.expirationDate !== undefined && draft.expirationDate !== null) {
    const exp = Number(draft.expirationDate);
    if (Number.isFinite(exp) && exp > 0) {
      details.expirationDate = exp;
    }
  }

  if (draft.storeId) {
    details.storeId = draft.storeId;
  }

  if (typeof draft.firstPartyDomain === 'string' && draft.firstPartyDomain.length > 0) {
    details.firstPartyDomain = draft.firstPartyDomain;
  }

  if (draft.partitionKey && typeof draft.partitionKey === 'object') {
    details.partitionKey = draft.partitionKey;
  }

  return details;
}

/**
 * Construct the parameter object accepted by chrome/browser.cookies.remove.
 * @param {object} cookie
 * @returns {object}
 */
export function buildRemoveCookieDetails(cookie) {
  const details = {
    url: buildCookieUrl(cookie),
    name: cookie.name
  };

  if (cookie.storeId) {
    details.storeId = cookie.storeId;
  }

  if (typeof cookie.firstPartyDomain === 'string' && cookie.firstPartyDomain.length > 0) {
    details.firstPartyDomain = cookie.firstPartyDomain;
  }

  if (cookie.partitionKey && typeof cookie.partitionKey === 'object') {
    details.partitionKey = cookie.partitionKey;
  }

  return details;
}

/**
 * Determine whether editing `original` into `updated` changes its identity key,
 * requiring removal of the old cookie before/alongside setting the new one.
 * @param {object | null} original
 * @param {object} updated
 * @returns {boolean}
 */
export function needsRemoveBeforeSet(original, updated) {
  if (!original) return false;

  const origHost = domainToHost(original.domain || '').toLowerCase();
  const nextHost = domainToHost(updated.domain || '').toLowerCase();
  const origPath = original.path || '/';
  const nextPath = updated.path || '/';

  return (
    original.name !== updated.name ||
    origHost !== nextHost ||
    Boolean(original.hostOnly) !== Boolean(updated.hostOnly) ||
    origPath !== nextPath ||
    (original.storeId || '') !== (updated.storeId || '') ||
    (original.firstPartyDomain || '') !== (updated.firstPartyDomain || '') ||
    JSON.stringify(original.partitionKey || null) !== JSON.stringify(updated.partitionKey || null)
  );
}

/**
 * Check if a cookie's domain applies to a given tab hostname.
 * @param {string} cookieDomain
 * @param {string} hostname
 * @param {boolean} hostOnly
 * @returns {boolean}
 */
export function domainMatchesHost(cookieDomain, hostname, hostOnly = false) {
  const target = (hostname || '').toLowerCase().replace(/^\.+/, '');
  const cleanCookieDomain = (cookieDomain || '').toLowerCase().replace(/^\.+/, '');
  if (!target || !cleanCookieDomain) return false;
  if (target === cleanCookieDomain) return true;
  if (hostOnly) return false;
  return target.endsWith(`.${cleanCookieDomain}`);
}

/**
 * Stable unique identifier for a cookie row in the UI.
 * @param {object} cookie
 * @returns {string}
 */
export function getCookieKey(cookie) {
  return JSON.stringify([
    cookie.storeId || '',
    cookie.domain || '',
    cookie.hostOnly ? 1 : 0,
    cookie.path || '/',
    cookie.name || '',
    cookie.firstPartyDomain || '',
    cookie.partitionKey || null
  ]);
}

/**
 * Format an epoch seconds timestamp into a readable local date/time string.
 * @param {number | undefined} expirationDate
 * @param {boolean | undefined} session
 * @returns {string}
 */
export function formatExpiration(expirationDate, session) {
  if (session || !Number.isFinite(Number(expirationDate))) {
    return 'Session';
  }
  const date = new Date(Number(expirationDate) * 1000);
  if (Number.isNaN(date.getTime())) return 'Session';
  return date.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  });
}

/**
 * Convert epoch seconds to `<input type="datetime-local">` value in local time.
 * @param {number | undefined} epochSeconds
 * @returns {string}
 */
export function toDatetimeLocalValue(epochSeconds) {
  const ts = Number.isFinite(Number(epochSeconds))
    ? Number(epochSeconds) * 1000
    : Date.now() + 86400 * 30 * 1000;
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * Convert `<input type="datetime-local">` value back into epoch seconds.
 * @param {string} value
 * @returns {number | null}
 */
export function fromDatetimeLocalValue(value) {
  if (!value) return null;
  const ms = new Date(value).getTime();
  if (Number.isNaN(ms) || ms <= 0) return null;
  return Math.floor(ms / 1000);
}

/**
 * Filter cookies by search query, domain, store, flags, and SameSite.
 * @param {object[]} cookies
 * @param {object} filters
 * @returns {object[]}
 */
export function filterCookies(cookies, filters = {}) {
  const query = (filters.search || '').trim().toLowerCase();
  const domainFilter = (filters.domain || '').trim().toLowerCase();
  const storeId = filters.storeId || '';
  const flag = filters.flag || 'all';
  const sameSite = filters.sameSite || 'all';
  const tabHost = (filters.tabHost || '').trim().toLowerCase();

  return cookies.filter((c) => {
    if (filters.scope === 'tab' && tabHost) {
      if (!domainMatchesHost(c.domain, tabHost, c.hostOnly)) return false;
    }

    if (storeId && storeId !== 'all' && c.storeId !== storeId) {
      return false;
    }

    if (domainFilter && domainFilter !== 'all') {
      const normalized = domainToHost(c.domain).toLowerCase();
      if (normalized !== domainFilter) return false;
    }

    if (flag === 'secure' && !c.secure) return false;
    if (flag === 'httpOnly' && !c.httpOnly) return false;
    if (flag === 'session' && !c.session) return false;
    if (flag === 'persistent' && c.session) return false;
    if (flag === 'hostOnly' && !c.hostOnly) return false;
    if (flag === 'expired' && (c.session || !c.expirationDate || c.expirationDate * 1000 > Date.now())) {
      return false;
    }

    if (sameSite !== 'all' && normalizeSameSite(c.sameSite) !== sameSite) {
      return false;
    }

    if (query) {
      const hay = `${c.name}\n${c.value}\n${c.domain}\n${c.path}`.toLowerCase();
      if (!hay.includes(query)) return false;
    }

    return true;
  });
}

/**
 * Group cookies by normalized host (sorted alphabetically) with counts.
 * @param {object[]} cookies
 * @returns {{ domain: string, count: number, cookies: object[] }[]}
 */
export function groupCookiesByDomain(cookies) {
  const map = new Map();
  for (const cookie of cookies) {
    const key = domainToHost(cookie.domain || '').toLowerCase() || '(unknown)';
    let list = map.get(key);
    if (!list) {
      list = [];
      map.set(key, list);
    }
    list.push(cookie);
  }

  return Array.from(map.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([domain, list]) => ({
      domain,
      count: list.length,
      cookies: list.sort((x, y) => x.name.localeCompare(y.name))
    }));
}

/**
 * Serialize cookies into clean, standard JSON for export.
 * @param {object[]} cookies
 * @returns {string}
 */
export function exportCookiesToJson(cookies) {
  const cleaned = cookies.map((c) => {
    const out = {
      name: c.name,
      value: c.value ?? '',
      domain: c.domain,
      path: c.path || '/',
      secure: Boolean(c.secure),
      httpOnly: Boolean(c.httpOnly),
      hostOnly: Boolean(c.hostOnly),
      session: Boolean(c.session),
      sameSite: normalizeSameSite(c.sameSite),
      storeId: c.storeId || '0'
    };
    if (!c.session && Number.isFinite(Number(c.expirationDate))) {
      out.expirationDate = Number(c.expirationDate);
    }
    if (c.firstPartyDomain) out.firstPartyDomain = c.firstPartyDomain;
    if (c.partitionKey) out.partitionKey = c.partitionKey;
    return out;
  });
  return JSON.stringify(cleaned, null, 2);
}

/**
 * Parse imported JSON text (array or single cookie object) into validated cookie drafts.
 * @param {string} jsonText
 * @returns {{ drafts: object[], errors: string[] }}
 */
export function parseImportedCookies(jsonText) {
  let parsed;
  try {
    parsed = JSON.parse(jsonText);
  } catch (err) {
    return { drafts: [], errors: [`Invalid JSON: ${err.message}`] };
  }

  const list = Array.isArray(parsed) ? parsed : [parsed];
  if (!list.length) {
    return { drafts: [], errors: ['JSON array is empty.'] };
  }

  const drafts = [];
  const errors = [];

  list.forEach((item, index) => {
    if (!item || typeof item !== 'object') {
      errors.push(`Item #${index + 1}: expected a cookie object.`);
      return;
    }
    const domain = typeof item.domain === 'string' ? item.domain.trim() : '';
    const inferredHostOnly =
      typeof item.hostOnly === 'boolean' ? item.hostOnly : !domain.startsWith('.');
    const hasExp = Number.isFinite(Number(item.expirationDate)) && Number(item.expirationDate) > 0;
    const session = typeof item.session === 'boolean' ? item.session : !hasExp;

    const draft = {
      name: typeof item.name === 'string' ? item.name : '',
      value: item.value !== undefined && item.value !== null ? String(item.value) : '',
      domain,
      path: typeof item.path === 'string' && item.path.startsWith('/') ? item.path : '/',
      secure: Boolean(item.secure),
      httpOnly: Boolean(item.httpOnly),
      hostOnly: inferredHostOnly,
      session,
      expirationDate: session ? undefined : Number(item.expirationDate),
      sameSite: normalizeSameSite(item.sameSite),
      storeId: typeof item.storeId === 'string' ? item.storeId : undefined,
      firstPartyDomain: typeof item.firstPartyDomain === 'string' ? item.firstPartyDomain : undefined,
      partitionKey: item.partitionKey && typeof item.partitionKey === 'object' ? item.partitionKey : undefined
    };

    const itemErrors = validateCookieDraft(draft);
    if (itemErrors.length) {
      errors.push(`Item #${index + 1} (${draft.name || 'unnamed'}): ${itemErrors.join(' ')}`);
    } else {
      drafts.push(draft);
    }
  });

  return { drafts, errors };
}

/**
 * Attempt to produce a human-readable decoded preview of a cookie value
 * (URL-decoded and/or pretty-printed JSON) without mutating the raw value.
 * @param {string} value
 * @returns {{ kind: string, text: string } | null}
 */
export function tryDecodePreview(value) {
  if (!value || typeof value !== 'string') return null;

  let decoded = value;
  let wasUrlDecoded = false;
  if (/%[0-9A-Fa-f]{2}/.test(value)) {
    try {
      const candidate = decodeURIComponent(value);
      if (candidate !== value) {
        decoded = candidate;
        wasUrlDecoded = true;
      }
    } catch {
      // Ignore malformed percent-encoding
    }
  }

  const trimmed = decoded.trim();
  if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
    try {
      const parsed = JSON.parse(trimmed);
      return {
        kind: wasUrlDecoded ? 'URL-decoded JSON' : 'JSON',
        text: JSON.stringify(parsed, null, 2)
      };
    } catch {
      // Not valid JSON
    }
  }

  if (wasUrlDecoded) {
    return {
      kind: 'URL-decoded',
      text: decoded
    };
  }

  return null;
}
