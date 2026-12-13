import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildCookieUrl,
  buildRemoveCookieDetails,
  buildSetCookieDetails,
  domainMatchesHost,
  exportCookiesToJson,
  filterCookies,
  groupCookiesByDomain,
  needsRemoveBeforeSet,
  normalizeSameSite,
  parseImportedCookies,
  tryDecodePreview,
  validateCookieDraft
} from '../src/cookie-utils.js';

test('normalizeSameSite handles Chrome, Firefox, and JSON variants', () => {
  assert.equal(normalizeSameSite('None'), 'no_restriction');
  assert.equal(normalizeSameSite('no_restriction'), 'no_restriction');
  assert.equal(normalizeSameSite('Lax'), 'lax');
  assert.equal(normalizeSameSite('STRICT'), 'strict');
  assert.equal(normalizeSameSite(undefined), 'unspecified');
  assert.equal(normalizeSameSite('invalid'), 'unspecified');
});

test('buildCookieUrl strips leading dot and chooses scheme from secure flag', () => {
  assert.equal(
    buildCookieUrl({ domain: '.github.com', path: '/settings', secure: true }),
    'https://github.com/settings'
  );
  assert.equal(
    buildCookieUrl({ domain: 'localhost', path: '/', secure: false }),
    'http://localhost/'
  );
  assert.equal(
    buildCookieUrl({ domain: '::1', path: '/', secure: false }),
    'http://[::1]/'
  );
});

test('buildSetCookieDetails omits domain for hostOnly and omits expiration for session', () => {
  const hostOnlySession = buildSetCookieDetails({
    name: 'sid',
    value: 'abc',
    domain: 'app.example.com',
    path: '/',
    hostOnly: true,
    session: true,
    secure: true,
    httpOnly: true,
    sameSite: 'lax',
    storeId: '0'
  });

  assert.equal('domain' in hostOnlySession, false);
  assert.equal('expirationDate' in hostOnlySession, false);
  assert.equal(hostOnlySession.url, 'https://app.example.com/');
  assert.equal(hostOnlySession.httpOnly, true);

  const domainPersistent = buildSetCookieDetails({
    name: 'prefs',
    value: 'dark',
    domain: '.example.com',
    path: '/app',
    hostOnly: false,
    session: false,
    expirationDate: 1900000000,
    secure: false,
    httpOnly: false,
    sameSite: 'none',
    storeId: 'firefox-container-1'
  });

  assert.equal(domainPersistent.domain, 'example.com');
  assert.equal(domainPersistent.expirationDate, 1900000000);
  assert.equal(domainPersistent.sameSite, 'no_restriction');
  assert.equal(domainPersistent.storeId, 'firefox-container-1');
});

test('validateCookieDraft enforces browser cookie rules', () => {
  assert.ok(
    validateCookieDraft({
      name: 'c1',
      domain: 'example.com',
      path: '/',
      secure: false,
      sameSite: 'no_restriction',
      session: true
    }).some((e) => e.includes('SameSite=None'))
  );

  assert.ok(
    validateCookieDraft({
      name: '__Host-token',
      domain: 'example.com',
      path: '/sub',
      secure: true,
      hostOnly: false,
      sameSite: 'lax',
      session: true
    }).length >= 2
  );

  assert.deepEqual(
    validateCookieDraft({
      name: 'valid_cookie',
      value: '123',
      domain: 'example.com',
      path: '/',
      secure: true,
      hostOnly: true,
      sameSite: 'lax',
      session: false,
      expirationDate: 1900000000
    }),
    []
  );
});

test('needsRemoveBeforeSet detects identity key changes', () => {
  const orig = {
    name: 'auth',
    domain: '.example.com',
    hostOnly: false,
    path: '/',
    storeId: '0'
  };

  // Value / flag edit only -> in-place overwrite
  assert.equal(needsRemoveBeforeSet(orig, { ...orig, value: 'new', secure: true }), false);

  // Rename, path change, hostOnly toggle, or store change -> remove first
  assert.equal(needsRemoveBeforeSet(orig, { ...orig, name: 'auth2' }), true);
  assert.equal(needsRemoveBeforeSet(orig, { ...orig, path: '/api' }), true);
  assert.equal(needsRemoveBeforeSet(orig, { ...orig, hostOnly: true }), true);
  assert.equal(needsRemoveBeforeSet(orig, { ...orig, storeId: '1' }), true);
});

test('buildRemoveCookieDetails preserves storeId and partitionKey', () => {
  const details = buildRemoveCookieDetails({
    name: 'chip',
    domain: '.example.com',
    path: '/',
    secure: true,
    storeId: '0',
    partitionKey: { topLevelSite: 'https://site.test' }
  });

  assert.deepEqual(details, {
    url: 'https://example.com/',
    name: 'chip',
    storeId: '0',
    partitionKey: { topLevelSite: 'https://site.test' }
  });
});

test('domainMatchesHost respects hostOnly and subdomains', () => {
  assert.equal(domainMatchesHost('.github.com', 'gist.github.com', false), true);
  assert.equal(domainMatchesHost('github.com', 'gist.github.com', true), false);
  assert.equal(domainMatchesHost('github.com', 'github.com', true), true);
  assert.equal(domainMatchesHost('evilgithub.com', 'github.com', false), false);
});

test('filterCookies and groupCookiesByDomain handle search and flags', () => {
  const cookies = [
    { name: 'a', value: '1', domain: '.example.com', path: '/', secure: true, httpOnly: true, session: true, hostOnly: false, sameSite: 'lax', storeId: '0' },
    { name: 'b', value: 'secret', domain: 'api.example.com', path: '/v1', secure: false, httpOnly: false, session: false, expirationDate: 1900000000, hostOnly: true, sameSite: 'strict', storeId: '0' },
    { name: 'c', value: '3', domain: '.other.org', path: '/', secure: true, httpOnly: false, session: true, hostOnly: false, sameSite: 'no_restriction', storeId: '1' }
  ];

  assert.equal(filterCookies(cookies, { scope: 'tab', tabHost: 'api.example.com' }).length, 2);
  assert.equal(filterCookies(cookies, { search: 'secret' }).length, 1);
  assert.equal(filterCookies(cookies, { flag: 'httpOnly' }).length, 1);
  assert.equal(filterCookies(cookies, { sameSite: 'no_restriction' }).length, 1);

  const groups = groupCookiesByDomain(cookies);
  assert.deepEqual(
    groups.map((g) => [g.domain, g.count]),
    [
      ['api.example.com', 1],
      ['example.com', 1],
      ['other.org', 1]
    ]
  );
});

test('exportCookiesToJson and parseImportedCookies round-trip cleanly', () => {
  const sample = [
    {
      name: 'theme',
      value: 'dark',
      domain: 'example.com',
      path: '/',
      secure: true,
      httpOnly: false,
      hostOnly: true,
      session: false,
      expirationDate: 1900000000,
      sameSite: 'lax',
      storeId: '0'
    }
  ];

  const json = exportCookiesToJson(sample);
  const { drafts, errors } = parseImportedCookies(json);
  assert.deepEqual(errors, []);
  assert.equal(drafts.length, 1);
  assert.equal(drafts[0].name, 'theme');
  assert.equal(drafts[0].hostOnly, true);
  assert.equal(drafts[0].expirationDate, 1900000000);
});

test('tryDecodePreview decodes URL-encoded JSON values without throwing', () => {
  const raw = encodeURIComponent(JSON.stringify({ user: 'alice', role: 'admin' }));
  const preview = tryDecodePreview(raw);
  assert.equal(preview?.kind, 'URL-decoded JSON');
  assert.ok(preview?.text.includes('"role": "admin"'));
  assert.equal(tryDecodePreview('plain-value'), null);
});
