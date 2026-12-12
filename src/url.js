const crypto = require('crypto');
const { bad } = require('./errors');

const SHORTENERS = new Set([
  'bit.ly', 'tinyurl.com', 't.co', 'goo.gl', 'ow.ly', 'is.gd', 'buff.ly', 'rebrand.ly', 'cutt.ly',
  'shorturl.at', 'tiny.cc', 'rb.gy',
]);

function isPrivateIPv4(host) {
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return null; // not an IPv4 literal
  const [a, b] = [Number(m[1]), Number(m[2])];
  return (
    a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  );
}

/**
 * Turns whatever a person pasted into one canonical, safe https/http URL.
 * Same destination typed in different ways -> identical output -> identical hash -> no duplicate codes.
 */
function normalizeUrl(raw, { ownHosts = [] } = {}) {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw bad('url_required', 'Please paste the link you want a QR code for.', 'Example: https://yourbusiness.com/menu');
  }
  let s = raw.trim();
  if (s.length > 2048) {
    throw bad('url_too_long', 'That link is too long (over 2048 characters).', 'Use the page\'s clean address without tracking parameters.');
  }
  if (/\s/.test(s)) {
    throw bad('url_spaces', 'The link contains spaces.', 'Copy the address again from your browser\'s address bar.');
  }

  if (s.startsWith('//')) s = 'https:' + s;
  const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(s);
  const looksLikeHostPort = /^[a-z0-9.-]+:\d+(\/|\?|#|$)/i.test(s);
  if (!hasScheme || looksLikeHostPort) {
    s = 'https://' + s;
  } else if (!/^https?:\/\//i.test(s)) {
    throw bad(
      'url_scheme',
      'Only web links (http or https) can be shortened.',
      'For a WhatsApp chat use type "whatsapp" with a phone number instead.'
    );
  }

  let u;
  try {
    u = new URL(s);
  } catch {
    throw bad('url_invalid', 'That does not look like a valid web address.', 'Example: https://yourbusiness.com/menu');
  }

  if (u.username || u.password) {
    throw bad('url_credentials', 'Links containing a username or password are not allowed.', 'Remove everything before the "@" in the address.');
  }

  const host = u.hostname.replace(/\.$/, '').toLowerCase();
  const warnings = [];

  if (host.startsWith('[')) {
    throw bad('url_ip', 'Direct IP addresses are not allowed.', 'Use a domain name such as yourbusiness.com.');
  }
  const priv = isPrivateIPv4(host);
  if (priv === true) {
    throw bad('url_private', 'Links to private or local addresses cannot be reached by your customers.', 'Use your public website address.');
  }
  if (priv === false) warnings.push('This link uses a raw IP address; customers may find it untrustworthy. A domain name is better.');

  if (host === 'localhost' || /\.(local|localhost|internal|lan|home)$/.test(host)) {
    throw bad('url_private', 'Links to private or local addresses cannot be reached by your customers.', 'Use your public website address.');
  }
  if (priv === null && !host.includes('.')) {
    throw bad('url_incomplete', `"${host}" is not a complete web address.`, 'Add the ending, for example .com or .com.ng');
  }
  if (/,/.test(host) || /[^a-z0-9.\-]/.test(host)) {
    throw bad('url_invalid', 'That web address contains characters that are not allowed.', 'Check for typos such as a comma instead of a dot.');
  }
  if (ownHosts.includes(host)) {
    throw bad('url_loop', 'That link already points to this service.', 'Paste the final destination page instead.');
  }

  if (SHORTENERS.has(host)) warnings.push('This is already a shortened link. Link to the final page directly for a more reliable code.');
  if (host.includes('xn--')) warnings.push('This address uses international characters that can look like a different site. Double-check it.');
  if (host.split('.').length > 5) warnings.push('This address has an unusually long chain of subdomains.');

  // Canonical rebuild: lowercase host, default port dropped, no empty "?" and no trailing junk.
  const url = `${u.protocol}//${u.host}${u.pathname}${u.search}${u.hash}`;
  const hash = crypto.createHash('sha256').update(url).digest('hex');
  return { url, hash, host, warnings };
}

/** Builds a wa.me chat link. Local numbers like 0801 234 5678 are completed with the default country code. */
function whatsappUrl({ phone, message }, defaultCountryCode = '234') {
  if (typeof phone !== 'string' || !phone.trim()) {
    throw bad('phone_required', 'Please enter a WhatsApp phone number.', 'Example: 08012345678 or +2348012345678');
  }
  const raw = phone.trim();
  let digits = raw.replace(/\D/g, '');
  if (raw.startsWith('+')) {
    // already international
  } else if (digits.startsWith('00')) {
    digits = digits.slice(2);
  } else if (digits.startsWith('0')) {
    digits = defaultCountryCode + digits.slice(1);
  } else if (digits.length <= 10) {
    digits = defaultCountryCode + digits;
  }
  if (digits.length < 8 || digits.length > 15) {
    throw bad('phone_invalid', 'That phone number does not look right.', 'Include the country code, for example +2348012345678');
  }
  const text = typeof message === 'string' && message.trim() ? `?text=${encodeURIComponent(message.trim().slice(0, 500))}` : '';
  return `https://wa.me/${digits}${text}`;
}

module.exports = { normalizeUrl, whatsappUrl };
