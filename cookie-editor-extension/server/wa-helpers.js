/**
 * Normalize a phone number or JID into Baileys JID format.
 * Accepts: "+91 98765 43210", "919876543210", "919876543210@c.us",
 * "919876543210@s.whatsapp.net", or group JIDs ending in "@g.us".
 * @param {string} input
 * @returns {string}
 */
export function normalizeJidForBaileys(input) {
  const raw = String(input || '').trim();
  if (!raw) return '';

  if (raw.endsWith('@g.us') || raw.endsWith('@lid')) {
    return raw;
  }
  if (raw.endsWith('@s.whatsapp.net')) {
    return raw;
  }
  if (raw.endsWith('@c.us')) {
    const digits = raw.slice(0, -5).replace(/\D/g, '');
    return digits ? `${digits}@s.whatsapp.net` : '';
  }

  const digits = raw.replace(/\D/g, '');
  return digits ? `${digits}@s.whatsapp.net` : '';
}

/**
 * Extract readable phone number from a WhatsApp JID (e.g. "919876543210:12@s.whatsapp.net" -> "+919876543210").
 * @param {string | undefined} jid
 * @returns {string}
 */
export function extractPhoneFromJid(jid) {
  if (!jid || typeof jid !== 'string') return '';
  const userPart = jid.split('@')[0] || '';
  const phoneDigits = userPart.split(':')[0].replace(/\D/g, '');
  return phoneDigits ? `+${phoneDigits}` : '';
}
