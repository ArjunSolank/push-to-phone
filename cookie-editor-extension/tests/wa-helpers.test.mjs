import test from 'node:test';
import assert from 'node:assert/strict';

import {
  formatCookieForWhatsApp,
  formatCookiesForWhatsApp,
  normalizeChatId
} from '../src/wa-api.js';
import { extractPhoneFromJid, normalizeJidForBaileys } from '../server/wa-helpers.js';

test('normalizeChatId converts phone numbers to @c.us and preserves JIDs', () => {
  assert.equal(normalizeChatId('+91 98765-43210'), '919876543210@c.us');
  assert.equal(normalizeChatId('919876543210@c.us'), '919876543210@c.us');
  assert.equal(normalizeChatId('12036302555@g.us'), '12036302555@g.us');
  assert.equal(normalizeChatId(''), '');
});

test('normalizeJidForBaileys converts @c.us and digits to @s.whatsapp.net', () => {
  assert.equal(normalizeJidForBaileys('919876543210@c.us'), '919876543210@s.whatsapp.net');
  assert.equal(normalizeJidForBaileys('+1 (555) 123-4567'), '15551234567@s.whatsapp.net');
  assert.equal(normalizeJidForBaileys('12036302555@g.us'), '12036302555@g.us');
  assert.equal(extractPhoneFromJid('919876543210:42@s.whatsapp.net'), '+919876543210');
});

test('formatCookieForWhatsApp includes name, domain, value, and flags', () => {
  const txt = formatCookieForWhatsApp(
    {
      name: 'sid',
      value: 'xyz123',
      domain: '.example.com',
      path: '/',
      httpOnly: true,
      secure: true,
      hostOnly: false,
      session: true,
      sameSite: 'lax'
    },
    0
  );
  assert.ok(txt.includes('1. *sid* (.example.com/)'));
  assert.ok(txt.includes('Value: `xyz123`'));
  assert.ok(txt.includes('HttpOnly | Secure | SameSite=lax | Session'));
});

test('formatCookiesForWhatsApp splits large cookie lists into multiple chunks', () => {
  const cookies = Array.from({ length: 30 }, (_, i) => ({
    name: `cookie_${i}`,
    value: 'x'.repeat(180),
    domain: '.example.com',
    path: '/',
    secure: true,
    httpOnly: false,
    hostOnly: false,
    session: true,
    sameSite: 'lax'
  }));

  const parts = formatCookiesForWhatsApp(cookies, { title: 'All Cookies', maxChunkChars: 1200 });
  assert.ok(parts.length > 1);
  assert.ok(parts[0].includes('Part 1/'));
  assert.ok(parts[parts.length - 1].includes(`Part ${parts.length}/${parts.length}`));
});
