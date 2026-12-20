const crypto = require('crypto');
const { bad } = require('./errors');

/**
 * Slug design (why links are short, safe and scan-friendly):
 *  - 31-character alphabet with no look-alikes (no i, l, o, 0, 1) so links survive being read aloud or typed.
 *  - Lowercase only. The server looks slugs up case-insensitively, which lets the QR encoder use the
 *    denser "alphanumeric" mode (uppercase payload) - see qr.js.
 *  - No underscores: "_" is not in the QR alphanumeric set and would force the larger byte mode.
 *  - Random, not sequential, so people cannot guess their way through other customers' links.
 */
const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

const RESERVED = new Set([
  'api', 'admin', 'q', 'embed', 'embed.js', 'health', 'static', 'assets', 'app', 'index', 'index.html',
  'favicon.ico', 'robots.txt', 'sitemap.xml', 'login', 'logout', 'signup', 'dashboard', 'docs', 'help',
  'support', 'privacy', 'terms', 'null', 'undefined', 'www', 'root', 'test', 'register', 'reset', 'pricing', 'account', 'app-api', 'webhooks',
]);

// Stops randomly generated links (and custom names) from spelling something awful on a printed shop sign.
const BLOCKED = [
  'fuck', 'shit', 'cunt', 'dick', 'piss', 'cock', 'twat', 'slut', 'whor', 'rape', 'nazi', 'porn',
  'sex', 'anus', 'nude', 'kkk', 'bitch', 'fag', 'nigg', 'scam', 'fraud', 'phish',
];

function randomSlug(length) {
  const n = ALPHABET.length; // 31 -> largest multiple under 256 is 248: rejection sampling avoids modulo bias
  let out = '';
  while (out.length < length) {
    for (const byte of crypto.randomBytes(length * 2)) {
      if (byte < 248) {
        out += ALPHABET[byte % n];
        if (out.length === length) break;
      }
    }
  }
  return out;
}

function isClean(slug) {
  if (RESERVED.has(slug)) return false;
  return !BLOCKED.some((w) => slug.includes(w));
}

/** Endless supply of clean random candidates. Grows by one character after every 8 tries,
 *  so the system keeps working even when a huge number of links already exist. */
function* slugCandidates(baseLength) {
  for (let attempt = 0; ; attempt++) {
    const len = Math.min(baseLength + Math.floor(attempt / 8), 20);
    const s = randomSlug(len);
    if (isClean(s)) yield s;
  }
}

/** Validates a customer-chosen name such as "joes-menu". */
function validateAlias(input) {
  const v = String(input || '').trim().toLowerCase();
  if (v.length < 3 || v.length > 40) {
    throw bad('alias_length', 'Custom names must be 3 to 40 characters.', 'Example: joes-menu');
  }
  if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])$/.test(v) || v.includes('--')) {
    throw bad(
      'alias_chars',
      'Custom names can only use letters, numbers and single hyphens.',
      'Remove spaces, underscores and symbols. Example: joes-menu'
    );
  }
  if (RESERVED.has(v)) {
    throw bad('alias_reserved', `"${v}" is reserved by the system.`, 'Choose a different name.');
  }
  if (!isClean(v)) {
    throw bad('alias_blocked', 'That custom name is not allowed.', 'Choose a different name.');
  }
  return v;
}

module.exports = { ALPHABET, RESERVED, randomSlug, slugCandidates, validateAlias, isClean };
