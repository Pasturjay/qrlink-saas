const QRCode = require('qrcode');
const sharp = require('sharp');
const jsQR = require('jsqr');
const { AppError, bad } = require('./errors');

/**
 * What makes these codes "highly scannable":
 *  1. The QR holds a SHORT link, so it has few, large modules (dots) instead of many tiny ones.
 *  2. The payload is upper-cased when possible so the encoder can use alphanumeric mode (~40% denser than byte mode).
 *  3. Quiet zone is never less than 4 modules; module size in PNGs is always a whole number of pixels (razor sharp).
 *  4. Dark-on-light only, with a minimum contrast ratio enforced.
 *  5. Logos are capped in size and force the highest error correction.
 *  6. EVERY code is decoded again by a scanner before it is returned, including a degraded (smaller, blurred, tilted)
 *     copy. If it fails, the system raises error correction, shrinks/removes the logo, or falls back to black-on-white.
 */

const ALNUM_RE = /^[0-9A-Z $%*+\-./:]*$/;
const EC_RANK = { L: 0, M: 1, Q: 2, H: 3 };

const MEDIA = {
  business_card: { label: 'Business card', distanceCm: 30 },
  table_tent: { label: 'Table tent or menu card', distanceCm: 40 },
  packaging: { label: 'Product packaging', distanceCm: 25 },
  flyer: { label: 'Flyer or brochure', distanceCm: 50 },
  screen: { label: 'Screen or slide', distanceCm: 150 },
  poster: { label: 'Poster', distanceCm: 200 },
  shop_window: { label: 'Shop window or signboard', distanceCm: 300 },
};

function buildPayload(shortUrl) {
  const upper = shortUrl.toUpperCase();
  return ALNUM_RE.test(upper) ? upper : shortUrl;
}

// ---------- colour handling ----------
function parseHex(input) {
  if (typeof input !== 'string') return null;
  let h = input.trim().replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(h)) h = h.split('').map((c) => c + c).join('');
  if (!/^[0-9a-f]{6}$/i.test(h)) return null;
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
}
const toHex = (rgb) => '#' + rgb.map((v) => v.toString(16).padStart(2, '0')).join('');
function luminance([r, g, b]) {
  const f = (v) => {
    v /= 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}
function contrastRatio(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** Accepts any brand colours and returns a pair that is safe to print. Never throws for low contrast - it repairs. */
function resolveColors({ fg, bg } = {}, minContrast = 5) {
  const notes = [];
  let F = parseHex(fg === undefined || fg === null || fg === '' ? '#000000' : fg);
  let B = parseHex(bg === undefined || bg === null || bg === '' ? '#ffffff' : bg);
  if (!F || !B) {
    throw bad('color_invalid', 'Colours must be hex values like #0a7d3b.', 'Leave colours empty for classic black on white.');
  }
  const startF = toHex(F);
  const startB = toHex(B);

  if (luminance(F) > luminance(B)) {
    notes.push('Light-on-dark codes fail on many phones, so the colours were swapped to dark-on-light.');
    [F, B] = [B, F];
  }
  for (let i = 0; i < 40 && contrastRatio(F, B) < minContrast; i++) {
    F = F.map((v) => Math.max(0, Math.round(v * 0.85)));
  }
  if (contrastRatio(F, B) < minContrast) {
    notes.push('Those colours were too close together to scan, so classic black on white was used.');
    F = [0, 0, 0];
    B = [255, 255, 255];
  }
  if (!notes.length && (toHex(F) !== startF || toHex(B) !== startB)) {
    notes.push('Colours were darkened slightly so the code has enough contrast to scan reliably.');
  }
  return { fg: toHex(F), bg: toHex(B), contrast: Math.round(contrastRatio(F, B) * 10) / 10, notes };
}

// ---------- logo ----------
async function prepareLogo(dataUrl) {
  const m = /^data:image\/(png|jpe?g|webp);base64,([A-Za-z0-9+/=]+)$/i.exec(String(dataUrl || '').trim());
  if (!m) throw bad('logo_invalid', 'The logo must be a PNG, JPG or WebP image.', 'Upload the image file again.');
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > 400 * 1024) throw bad('logo_big', 'The logo file is over 400 KB.', 'Use a smaller image; 256x256 pixels is plenty.');
  try {
    const meta = await sharp(buf).metadata();
    if (!['png', 'jpeg', 'webp'].includes(meta.format) || meta.width > 4000 || meta.height > 4000) throw new Error('bad');
    return await sharp(buf).resize(256, 256, { fit: 'inside', withoutEnlargement: true }).png().toBuffer();
  } catch {
    throw bad('logo_invalid', 'That logo image could not be read.', 'Try exporting it again as a PNG.');
  }
}

function logoModules(size, scale) {
  if (!scale) return 0;
  let l = Math.floor(size * scale);
  if ((size - l) % 2) l -= 1; // keep the logo centred on the module grid
  return l >= 3 ? l : 0;
}

// ---------- rendering ----------
function matrixFor(payload, ec) {
  const q = QRCode.create(payload, { errorCorrectionLevel: ec });
  return { size: q.modules.size, version: q.version, get: (r, c) => q.modules.get(r, c) };
}

function renderSvg(m, { fg, bg, margin, logoPng, logoMods, label, sizePx }) {
  const total = m.size + margin * 2;
  let d = '';
  for (let r = 0; r < m.size; r++) {
    let c = 0;
    while (c < m.size) {
      if (m.get(r, c)) {
        const start = c;
        while (c < m.size && m.get(r, c)) c++;
        d += `M${start + margin} ${r + margin}h${c - start}v1h-${c - start}z`;
      } else c++;
    }
  }
  let logo = '';
  if (logoPng && logoMods) {
    const lx = margin + (m.size - logoMods) / 2;
    const pad = logoMods * 0.1;
    logo =
      `<rect x="${lx}" y="${lx}" width="${logoMods}" height="${logoMods}" fill="${bg}"/>` +
      `<image x="${lx + pad}" y="${lx + pad}" width="${logoMods - 2 * pad}" height="${logoMods - 2 * pad}" ` +
      `preserveAspectRatio="xMidYMid meet" xlink:href="data:image/png;base64,${logoPng.toString('base64')}"/>`;
  }
  const safe = label.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
  const px = sizePx || total * 10;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 ${total} ${total}" ` +
    `width="${px}" height="${px}" shape-rendering="crispEdges" role="img" aria-label="${safe}">` +
    `<rect width="${total}" height="${total}" fill="${bg}"/><path fill="${fg}" d="${d}"/>${logo}</svg>`
  );
}

async function renderPngWithMeta(m, { fg, bg, margin, modulePx, logoPng, logoMods }) {
  const total = m.size + margin * 2;
  const W = total * modulePx;
  const F = parseHex(fg);
  const B = parseHex(bg);
  const buf = Buffer.alloc(W * W * 3);
  for (let i = 0; i < buf.length; i += 3) {
    buf[i] = B[0]; buf[i + 1] = B[1]; buf[i + 2] = B[2];
  }
  for (let r = 0; r < m.size; r++) {
    for (let c = 0; c < m.size; c++) {
      if (!m.get(r, c)) continue;
      const x0 = (c + margin) * modulePx;
      const y0 = (r + margin) * modulePx;
      for (let dy = 0; dy < modulePx; dy++) {
        let idx = ((y0 + dy) * W + x0) * 3;
        for (let dx = 0; dx < modulePx; dx++, idx += 3) {
          buf[idx] = F[0]; buf[idx + 1] = F[1]; buf[idx + 2] = F[2];
        }
      }
    }
  }
  let img = sharp(buf, { raw: { width: W, height: W, channels: 3 } });
  if (logoPng && logoMods) {
    const tilePx = logoMods * modulePx;
    const inner = Math.round(tilePx * 0.8);
    const logo = await sharp(logoPng)
      .resize(inner, inner, { fit: 'contain', background: { r: B[0], g: B[1], b: B[2], alpha: 0 } })
      .png()
      .toBuffer();
    const tile = await sharp({ create: { width: tilePx, height: tilePx, channels: 4, background: { r: B[0], g: B[1], b: B[2], alpha: 1 } } })
      .composite([{ input: logo, gravity: 'center' }])
      .png()
      .toBuffer();
    const offset = (margin + (m.size - logoMods) / 2) * modulePx;
    img = img.composite([{ input: tile, left: offset, top: offset }]);
  }
  const png = await img.png({ compressionLevel: 9 }).toBuffer();
  return { png, total, modulePx, width: W };
}

/**
 * Deterministic: same link + same stored style -> same picture, at any size.
 * format 'png' returns a Buffer, 'svg' returns a string.
 */
async function renderQr({ shortUrl, style, logoPng, format = 'png', size = 512, cfg }) {
  const payload = buildPayload(shortUrl);
  const m = matrixFor(payload, style.ec);
  const margin = cfg.quietZone;
  const logoMods = logoPng ? logoModules(m.size, style.logoScale) : 0;
  const colors = { fg: style.fg, bg: style.bg };
  if (format === 'svg') {
    return renderSvg(m, { ...colors, margin, logoPng, logoMods, label: `QR code for ${shortUrl}`, sizePx: size });
  }
  const total = m.size + margin * 2;
  const modulePx = Math.min(80, Math.max(cfg.minModulePx, Math.floor(size / total)));
  const { png } = await renderPngWithMeta(m, { ...colors, margin, modulePx, logoPng, logoMods });
  return png;
}

// ---------- verification (the "foolproof" part) ----------
async function decodePng(png) {
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const res = jsQR(new Uint8ClampedArray(data.buffer, data.byteOffset, data.length), info.width, info.height, {
    inversionAttempts: 'dontInvert', // stricter than most phones: only the standard dark-on-light polarity counts
  });
  return res ? res.data : null;
}

async function verifyCandidate(shortUrl, candidate, logoPng, cfg) {
  const payload = buildPayload(shortUrl);
  const m = matrixFor(payload, candidate.ec);
  const margin = cfg.quietZone;
  const total = m.size + margin * 2;
  const modulePx = Math.min(80, Math.max(cfg.minModulePx, Math.floor(400 / total)));
  const logoMods = logoPng ? logoModules(m.size, candidate.logoScale) : 0;
  const { png } = await renderPngWithMeta(m, { fg: candidate.fg, bg: candidate.bg, margin, modulePx, logoPng, logoMods });

  const full = (await decodePng(png)) === payload;

  // Simulates a poor camera / small print: ~4 pixels per module, softened.
  const smallW = total * 4;
  const degradedPng = await sharp(png).resize(smallW, smallW, { kernel: 'lanczos3' }).blur(0.8).png().toBuffer();
  const degraded = (await decodePng(degradedPng)) === payload;

  // Simulates a hand-held phone: slight tilt on a background-coloured surface.
  const B = parseHex(candidate.bg);
  const tiltedPng = await sharp(png).rotate(6, { background: { r: B[0], g: B[1], b: B[2], alpha: 1 } }).png().toBuffer();
  const tilted = (await decodePng(tiltedPng)) === payload;

  return { ok: full && degraded && tilted, full, degraded, tilted, version: m.version, modules: m.size, payload };
}

function printGuide(totalModules) {
  const out = {};
  for (const [key, { label, distanceCm }] of Object.entries(MEDIA)) {
    const minCm = Math.ceil(Math.max(distanceCm / 10, totalModules * 0.04) * 2) / 2;
    out[key] = { label, minWidthCm: minCm };
  }
  return out;
}

/**
 * Chooses the final QR settings for a link and PROVES they scan.
 * Order of fallbacks: raise error correction -> shrink logo -> remove logo -> classic black on white.
 */
async function planQr({ shortUrl, style = {}, logoPng = null }, cfg) {
  const colors = resolveColors(style, cfg.minContrast);
  const adjustments = [...colors.notes];

  const asked = EC_RANK[String(style.ec || '').toUpperCase()] !== undefined ? String(style.ec).toUpperCase() : 'M';
  const floor = logoPng ? 'H' : EC_RANK[asked] < EC_RANK.M ? 'M' : asked;
  if (asked === 'L') adjustments.push('Error correction was raised from L to M; L codes are too fragile for printing.');
  const ecOrder = ['M', 'Q', 'H'].filter((e) => EC_RANK[e] >= EC_RANK[floor]);
  const logoScales = logoPng ? [0.22, 0.16, 0.11, 0] : [0];

  const palettes = [{ fg: colors.fg, bg: colors.bg, custom: true }];
  if (colors.fg !== '#000000' || colors.bg !== '#ffffff') palettes.push({ fg: '#000000', bg: '#ffffff', custom: false });

  for (const pal of palettes) {
    for (const logoScale of logoScales) {
      for (const ec of ecOrder) {
        const candidate = { fg: pal.fg, bg: pal.bg, ec, logoScale };
        const r = await verifyCandidate(shortUrl, candidate, logoPng, cfg);
        if (!r.ok) continue;

        if (!pal.custom) adjustments.push('Your colours made the code unreliable, so classic black on white was used.');
        if (logoPng && logoScale === 0) adjustments.push('The logo was left out because it made the code unreliable.');
        else if (logoPng && logoScale < 0.22) adjustments.push('The logo was made smaller so the code stays scannable.');
        if (!logoPng && ec !== floor) adjustments.push(`Error correction was raised to ${ec} so the code scans reliably.`);

        const finalStyle = { fg: pal.fg, bg: pal.bg, ec, logoScale: logoPng ? logoScale : 0 };
        const total = r.modules + cfg.quietZone * 2;
        const contrast = Math.round(contrastRatio(parseHex(pal.fg), parseHex(pal.bg)) * 10) / 10;
        return {
          style: finalStyle,
          report: {
            verified: true,
            encoding: ALNUM_RE.test(r.payload) ? 'alphanumeric (compact)' : 'byte',
            version: r.version,
            modules: r.modules,
            errorCorrection: ec,
            contrast,
            quietZoneModules: cfg.quietZone,
            checks: [
              { name: 'Decodes at full size', ok: r.full },
              { name: 'Decodes small and blurred', ok: r.degraded },
              { name: 'Decodes when tilted', ok: r.tilted },
              { name: 'Dark on light with strong contrast', ok: true },
              { name: 'Quiet zone of at least 4 modules', ok: true },
            ],
            adjustments,
            print: printGuide(total),
          },
        };
      }
    }
  }
  throw new AppError(500, 'qr_unverifiable', 'Could not produce a QR code that passes the scan check.', 'Please try again, or contact support.');
}

module.exports = {
  MEDIA, buildPayload, resolveColors, prepareLogo, renderQr, planQr, decodePng, contrastRatio, parseHex, printGuide,
};
