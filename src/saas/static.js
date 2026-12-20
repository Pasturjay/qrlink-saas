/** Static codes: the content is inside the picture itself, so they work forever and cost nothing to run. */
const { bad } = require('../errors');
const qr = require('../qr');
const QRCode = require('qrcode');
const { text } = require('./page-content');

const escWifi = (s) => s.replace(/([\;,:"])/g, '\\$1');
const escVcard = (s) => s.replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/([,;])/g, '\\$1');

function vcard(c) {
  const lines = ['BEGIN:VCARD', 'VERSION:3.0', `FN:${escVcard(c.name)}`];
  if (c.company) lines.push(`ORG:${escVcard(c.company)}`);
  if (c.phone) lines.push(`TEL:${escVcard(c.phone)}`);
  if (c.email) lines.push(`EMAIL:${escVcard(c.email)}`);
  if (c.website) lines.push(`URL:${escVcard(c.website)}`);
  if (c.address) lines.push(`ADR:;;${escVcard(c.address)};;;;`);
  lines.push('END:VCARD');
  return lines.join('\r\n');
}

function payloadFor(type, f = {}) {
  const need = (v, label) => {
    const out = text(v, 700);
    if (!out) throw bad('field_required', `Enter the ${label}.`, '');
    return out;
  };
  switch (type) {
    case 'wifi': {
      const enc = f.password ? 'WPA' : 'nopass';
      return `WIFI:T:${enc};S:${escWifi(need(f.ssid, 'network name'))};${f.password ? `P:${escWifi(text(f.password, 100))};` : ''};`;
    }
    case 'text': return need(f.text, 'text');
    case 'email': return `mailto:${need(f.email, 'email address')}${f.subject ? `?subject=${encodeURIComponent(text(f.subject, 150))}` : ''}`;
    case 'sms': return `SMSTO:${need(f.phone, 'phone number')}:${text(f.message, 300)}`;
    case 'phone': return `tel:${need(f.phone, 'phone number').replace(/[^0-9+]/g, '')}`;
    case 'contact': return vcard({ name: need(f.name, 'name'), company: text(f.company, 80), phone: text(f.phone, 30), email: text(f.email, 190), website: text(f.website, 300), address: text(f.address, 160) });
    default: throw bad('type_invalid', 'Unknown code type.', '');
  }
}

async function staticQr(cfg, { type, fields, fg, bg }) {
  const payload = payloadFor(type, fields);
  const colors = qr.resolveColors({ fg, bg }, cfg.minContrast);
  const opts = { errorCorrectionLevel: 'M', margin: cfg.quietZone, color: { dark: colors.fg, light: colors.bg } };
  let png;
  try {
    png = await QRCode.toBuffer(payload, { ...opts, width: 1024 });
  } catch {
    throw bad('too_long', 'That is too much to fit in one QR code.', 'Shorten the text.');
  }
  const svg = await QRCode.toString(payload, { ...opts, type: 'svg' });
  return { png: `data:image/png;base64,${png.toString('base64')}`, svg, notes: colors.notes };
}

module.exports = { staticQr, payloadFor, vcard };
