const { AppError, bad } = require('./errors');
const { isUniqueViolation } = require('./db');
const { normalizeUrl, whatsappUrl } = require('./url');
const { slugCandidates, validateAlias, randomSlug } = require('./slug');
const qr = require('./qr');
const crypto = require('crypto');
const plans = require('./saas/plans');
const { cleanPage } = require('./saas/page-content');

const BOT_RE = /bot|crawl|spider|slurp|preview|facebookexternalhit|whatsapp|telegram|discord|skype|curl|wget|python-requests|headless|monitor|uptime|lighthouse/i;

function deviceOf(ua = '') {
  if (/iphone|ipad|ipod/i.test(ua)) return 'ios';
  if (/android/i.test(ua)) return 'android';
  if (/windows|macintosh|linux|cros/i.test(ua)) return 'desktop';
  return 'other';
}

function browserOf(ua = '') {
  if (/edg\//i.test(ua)) return 'Edge';
  if (/opr\/|opera/i.test(ua)) return 'Opera';
  if (/samsungbrowser/i.test(ua)) return 'Samsung';
  if (/firefox|fxios/i.test(ua)) return 'Firefox';
  if (/chrome|crios/i.test(ua)) return 'Chrome';
  if (/safari/i.test(ua)) return 'Safari';
  return 'Other';
}

const DYNAMIC_TYPES = new Set(['url', 'whatsapp', 'social', 'review', 'location', 'page']);
const folderName = (v) => String(v || '').trim().slice(0, 60);

function monthStart(now = new Date()) {
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
}

function createService({ db, cfg }) {
  const baseHost = new URL(cfg.baseUrl).hostname.toLowerCase();
  const inflight = new Map(); // single-flight: identical simultaneous requests on this instance share one creation

  // The slug column is ASCII only, so anything else cannot exist and is never sent to the database.
  const bySlug = async (slug) =>
    /^[a-z0-9-]{1,40}$/.test(slug) ? db.get('SELECT * FROM links WHERE slug = ?', [slug]) : undefined;
  const byKey = (ownerId, hash, label) =>
    db.get('SELECT * FROM links WHERE owner_id = ? AND url_hash = ? AND label = ?', [ownerId, hash, label]);
  const isSlugFree = async (slug) => !(await db.get('SELECT 1 AS x FROM links WHERE slug = ?', [slug]));

  function present(row, extra = {}) {
    const report = JSON.parse(row.qr_report || '{}');
    return {
      slug: row.slug,
      shortUrl: `${cfg.baseUrl}/${row.slug}`,
      destination: row.dest_url,
      label: row.label,
      title: row.title,
      active: Boolean(row.active),
      blocked: Boolean(row.blocked),
      type: row.type,
      folder: row.folder,
      page: row.page_json ? JSON.parse(row.page_json) : null,
      style: JSON.parse(row.qr_style || '{}'),
      scans: row.scan_count,
      createdAt: new Date(row.created_at).toISOString(),
      updatedAt: new Date(row.updated_at).toISOString(),
      qr: {
        png: `${cfg.baseUrl}/q/${row.slug}.png`,
        svg: `${cfg.baseUrl}/q/${row.slug}.svg`,
        hasLogo: Boolean(row.logo),
        ...report,
      },
      ...extra,
    };
  }

  async function usage(owner) {
    const start = monthStart();
    const { n } = await db.get('SELECT COUNT(*) AS n FROM links WHERE owner_id = ? AND created_at >= ?', [owner.id, start]);
    const next = new Date(start);
    next.setUTCMonth(next.getUTCMonth() + 1);
    return { used: n, limit: owner.monthly_limit, unlimited: owner.monthly_limit === 0, resetsAt: next.toISOString() };
  }

  function resolveDestination(input) {
    const type = String(input.type || 'url').toLowerCase();
    if (!DYNAMIC_TYPES.has(type)) throw bad('type_invalid', `Unknown type "${input.type}".`, 'Use "url", "whatsapp", "social", "review", "location" or "page".');
    if (type === 'whatsapp') return whatsappUrl({ phone: input.phone, message: input.message }, cfg.defaultCountryCode);
    return input.url;
  }

  const existingNotice = (slug) =>
    `You already have a code for this link (${slug}), so no duplicate was created. ` +
    'Use a different label if you need a separate, separately-tracked code for the same page.';

  async function existingResult(row, input, norm) {
    let current = row;
    if (!row.active) {
      if (input.ownerIsSaas) await plans.assertRoom(db, row.owner_id);
      await db.run('UPDATE links SET active = 1, updated_at = ? WHERE id = ?', [Date.now(), row.id]);
      current = { ...row, active: 1 };
    }
    let notice = existingNotice(current.slug);
    if (input.alias && String(input.alias).trim().toLowerCase() !== current.slug) {
      notice += ` Your custom name "${String(input.alias).trim().toLowerCase()}" was not applied; printed codes keep their original address.`;
    }
    return { ...present(current, { existing: true, notice, warnings: norm.warnings }), status: 200 };
  }

  async function createLink(owner, raw = {}) {
    const input = { ...raw, ownerIsSaas: Boolean(owner.saas) };
    const type = String(input.type || 'url').toLowerCase();
    let norm;
    if (type === 'page') {
      if (!owner.saas) throw bad('page_account', 'Pages need a website account.', 'Sign up and create the page from your dashboard.');
      await plans.assertFeature(db, owner.id, 'pages', 'QRLink Pages');
      input.page = cleanPage(input.page);
      input.title = input.title || input.page.title;
      norm = { url: '', hash: crypto.createHash('sha256').update('page:' + crypto.randomUUID()).digest('hex'), warnings: [] };
    } else {
      norm = normalizeUrl(resolveDestination(input), { ownHosts: [baseHost] });
    }
    const label = String(input.label || '').trim().toLowerCase().slice(0, 60);
    const title = String(input.title || input.label || '').trim().slice(0, 80);
    const key = `${owner.id}|${norm.hash}|${label}`;

    // 1) No repetition: same owner + same destination + same label always returns the SAME code.
    const found = await byKey(owner.id, norm.hash, label);
    if (found) return existingResult(found, input, norm);

    if (inflight.has(key)) {
      const shared = await inflight.get(key);
      return { ...shared, status: 200, existing: true, notice: existingNotice(shared.slug) };
    }
    const job = doCreate(owner, input, norm, label, title);
    inflight.set(key, job);
    try {
      return await job;
    } finally {
      inflight.delete(key);
    }
  }

  async function doCreate(owner, input, norm, label, title) {
    // 2) Quota
    if (owner.saas) await plans.assertRoom(db, owner.id);
    const u = await usage(owner);
    if (!u.unlimited && u.used >= u.limit) {
      throw new AppError(429, 'quota_exceeded', `This account has used all ${u.limit} new codes for the month.`, `The allowance resets on ${u.resetsAt.slice(0, 10)}. Upgrade the plan for more.`);
    }

    // 3) Inputs that can be rejected cheaply are checked before any heavy work
    const alias = input.alias ? validateAlias(input.alias) : null;
    if (alias && !(await isSlugFree(alias))) {
      const options = [];
      for (let i = 0; i < 20 && options.length < 3; i++) {
        try {
          const o = validateAlias(`${alias.slice(0, 33)}-${randomSlug(3)}`);
          if (await isSlugFree(o)) options.push(o);
        } catch { /* try another */ }
      }
      throw new AppError(409, 'alias_taken', `The name "${alias}" is already taken.`, `Try one of: ${options.join(', ')}`);
    }
    const logoPng = input.logo ? await qr.prepareLogo(input.logo) : null;
    const style = input.style && typeof input.style === 'object' ? input.style : {};
    const candidates = alias ? [alias] : slugCandidates(cfg.slugLength);

    // 4) Pick a slug, PROVE the QR scans, then insert. A rare slug collision just draws another slug.
    for (const slug of candidates) {
      if (!(await isSlugFree(slug))) continue;
      const shortUrl = `${cfg.baseUrl}/${slug}`;
      const plan = await qr.planQr({ shortUrl, style, logoPng }, cfg);
      try {
        const now = Date.now();
        await db.run(
          `INSERT INTO links (owner_id, slug, dest_url, url_hash, label, title, qr_style, qr_report, logo, created_at, updated_at, type, folder, page_json)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          [owner.id, slug, norm.url, norm.hash, label, title, JSON.stringify(plan.style), JSON.stringify(plan.report),
            plan.style.logoScale ? logoPng : null, now, now,
            String(input.type || 'url').toLowerCase(), folderName(input.folder), input.page ? JSON.stringify(input.page) : null]
        );
      } catch (err) {
        if (isUniqueViolation(err)) {
          if (/uq_links_slug/.test(err.message)) {
            if (alias) throw new AppError(409, 'alias_taken', `The name "${alias}" was just taken.`, 'Choose another name.');
            continue; // lost a race on the slug: next candidate
          }
          // lost a race on (owner, destination, label), e.g. on another server instance: return the winner
          const winner = await byKey(owner.id, norm.hash, label);
          if (winner) return existingResult(winner, input, norm);
        }
        throw err;
      }
      return { ...present(await bySlug(slug), { existing: false, warnings: norm.warnings }), status: 201 };
    }
    throw new AppError(500, 'slug_exhausted', 'Could not allocate a unique link name.', 'Please try again.');
  }

  async function owned(owner, slug) {
    const row = await bySlug(String(slug || '').toLowerCase());
    if (!row || row.owner_id !== owner.id) throw new AppError(404, 'not_found', 'No code with that name was found on your account.', 'Check the spelling of the link name.');
    return row;
  }

  async function getLink(owner, slug) {
    return present(await owned(owner, slug));
  }

  async function listLinks(owner, { limit = 25, cursor } = {}) {
    const lim = Math.min(Math.max(parseInt(limit, 10) || 25, 1), 100);
    const before = cursor ? parseInt(cursor, 10) || Number.MAX_SAFE_INTEGER : Number.MAX_SAFE_INTEGER;
    const rows = await db.all('SELECT * FROM links WHERE owner_id = ? AND id < ? ORDER BY id DESC LIMIT ?', [owner.id, before, lim + 1]);
    const page = rows.slice(0, lim);
    return {
      links: page.map((r) => present(r)),
      nextCursor: rows.length > lim ? String(page[page.length - 1].id) : null,
      usage: await usage(owner),
    };
  }

  /** Changing the destination never changes the QR: the printed code keeps working. */
  async function updateLink(owner, slug, patch = {}) {
    const row = await owned(owner, slug);
    const next = { dest_url: row.dest_url, url_hash: row.url_hash, title: row.title, active: row.active, folder: row.folder, page_json: row.page_json, qr_style: row.qr_style, qr_report: row.qr_report, logo: row.logo };
    let warnings = [];
    const retarget = patch.url !== undefined || patch.phone !== undefined || patch.page !== undefined;
    if (row.blocked && (retarget || patch.active)) throw new AppError(403, 'link_blocked', 'This code was blocked by an administrator.', 'Contact support.');
    if (owner.saas) {
      if (patch.active && !row.active) await plans.assertRoom(db, owner.id);
      else if (retarget) await plans.assertRoom(db, owner.id, 0); // over the limit (plan ended): codes work, editing waits
    }
    if (patch.page !== undefined) {
      if (row.type !== 'page') throw bad('page_type', 'This code is not a page.', '');
      next.page_json = JSON.stringify(cleanPage(patch.page));
    } else if (retarget) {
      if (row.type === 'page') throw bad('page_type', 'Edit the page content instead of its address.', '');
      const norm = normalizeUrl(resolveDestination({ ...patch, type: patch.phone !== undefined ? 'whatsapp' : 'url' }), { ownHosts: [baseHost] });
      next.dest_url = norm.url;
      next.url_hash = norm.hash;
      warnings = norm.warnings;
    }
    if (patch.title !== undefined) next.title = String(patch.title).trim().slice(0, 80);
    if (patch.folder !== undefined) next.folder = folderName(patch.folder);
    if (patch.active !== undefined) next.active = patch.active ? 1 : 0;
    // New design: same short link, so printed codes are unaffected. Every new picture is scan-tested first.
    if (patch.style !== undefined || patch.logo !== undefined) {
      const logoPng = patch.logo ? await qr.prepareLogo(patch.logo) : patch.logo === null ? null : row.logo;
      const style = patch.style && typeof patch.style === 'object' ? patch.style : JSON.parse(row.qr_style);
      const plan = await qr.planQr({ shortUrl: `${cfg.baseUrl}/${row.slug}`, style: { fg: style.fg, bg: style.bg }, logoPng }, cfg);
      next.qr_style = JSON.stringify(plan.style);
      next.qr_report = JSON.stringify(plan.report);
      next.logo = plan.style.logoScale ? logoPng : null;
    }
    try {
      await db.run('UPDATE links SET dest_url=?, url_hash=?, title=?, active=?, folder=?, page_json=?, qr_style=?, qr_report=?, logo=?, updated_at=? WHERE id=?',
        [next.dest_url, next.url_hash, next.title, next.active, next.folder, next.page_json, next.qr_style, next.qr_report, next.logo, Date.now(), row.id]);
    } catch (err) {
      if (isUniqueViolation(err)) {
        const dup = await byKey(owner.id, next.url_hash, row.label);
        throw new AppError(409, 'duplicate_destination', `You already have a code for that destination (${dup ? dup.slug : 'another code'}).`, 'Use a different label if you need two separate codes for the same page.');
      }
      throw err;
    }
    return present(await bySlug(row.slug), { warnings });
  }

  async function stats(owner, slug) {
    const row = await owned(owner, slug);
    const days = 14;
    const today = Math.floor(Date.now() / 86400000);
    const byDay = await db.all('SELECT ts DIV 86400000 AS day, COUNT(*) AS n FROM scans WHERE link_id = ? AND ts >= ? GROUP BY day', [row.id, (today - days + 1) * 86400000]);
    const map = new Map(byDay.map((r) => [Number(r.day), Number(r.n)]));
    const series = [];
    for (let d = today - days + 1; d <= today; d++) series.push({ date: new Date(d * 86400000).toISOString().slice(0, 10), scans: map.get(d) || 0 });
    const devices = await db.all('SELECT device, COUNT(*) AS n FROM scans WHERE link_id = ? GROUP BY device', [row.id]);
    const fl = await db.get('SELECT MIN(ts) AS first, MAX(ts) AS last FROM scans WHERE link_id = ?', [row.id]);
    return {
      slug: row.slug,
      totalScans: row.scan_count,
      last14Days: series,
      devices: Object.fromEntries(devices.map((r) => [r.device, Number(r.n)])),
      firstScanAt: fl.first ? new Date(Number(fl.first)).toISOString() : null,
      lastScanAt: fl.last ? new Date(Number(fl.last)).toISOString() : null,
    };
  }

  const tally = async (sql, args) => (await db.all(sql, args)).map((r) => ({ name: r.name || 'Unknown', scans: Number(r.n) }));

  /** Scan report for one code (slug) or for the whole account (no slug). */
  async function report(owner, { slug, days = 14, advanced = false, maxDays = 14 } = {}) {
    const row = slug ? await owned(owner, slug) : null;
    const span = Math.min(Math.max(parseInt(days, 10) || 14, 1), Math.max(maxDays, 1));
    const today = Math.floor(Date.now() / 86400000);
    const since = (today - span + 1) * 86400000;
    const from = 'FROM scans s JOIN links l ON l.id = s.link_id WHERE l.owner_id = ?' + (row ? ' AND l.id = ?' : '') + ' AND s.ts >= ?';
    const args = row ? [owner.id, row.id, since] : [owner.id, since];
    const byDay = await db.all(`SELECT s.ts DIV 86400000 AS day, COUNT(*) AS n ${from} GROUP BY day`, args);
    const map = new Map(byDay.map((r) => [Number(r.day), Number(r.n)]));
    const series = [];
    for (let d = today - span + 1; d <= today; d++) series.push({ date: new Date(d * 86400000).toISOString().slice(0, 10), scans: map.get(d) || 0 });
    const totals = await db.get(`SELECT COUNT(*) AS n, COUNT(DISTINCT NULLIF(s.visitor_hash, '')) AS u ${from}`, args);
    const out = { days: span, scans: Number(totals.n), uniqueEstimate: Number(totals.u), series };
    out.devices = await tally(`SELECT s.device AS name, COUNT(*) AS n ${from} GROUP BY s.device ORDER BY n DESC`, args);
    if (advanced) {
      for (const [key, col] of [['countries', 'country'], ['cities', 'city'], ['browsers', 'browser'], ['referrers', 'referrer']]) {
        out[key] = await tally(`SELECT s.${col} AS name, COUNT(*) AS n ${from} GROUP BY s.${col} ORDER BY n DESC LIMIT 10`, args);
      }
    }
    if (!row) out.top = await tally(`SELECT COALESCE(NULLIF(l.title, ''), l.slug) AS name, COUNT(*) AS n ${from} GROUP BY l.id ORDER BY n DESC LIMIT 5`, args);
    return out;
  }

  // ---- public (no auth) ----
  /** The hot path of every scan: fetch only what the redirect needs (no QR image data). */
  const findForRedirect = (slug) =>
    db.get(
      `SELECT l.id, l.slug, l.dest_url, l.active, l.blocked, l.type, l.page_json, l.title, o.saas, o.active AS owner_active, l.owner_id
       FROM links l JOIN owners o ON o.id = l.owner_id WHERE l.slug = ?`, [String(slug || '').toLowerCase()]);

  async function recordScan(row, ua, referrer, where = {}) {
    if (BOT_RE.test(ua || '')) return;
    let ref = '';
    try { ref = referrer ? new URL(referrer).hostname.slice(0, 80) : ''; } catch { /* ignore */ }
    // A daily, one-way fingerprint: enough to estimate unique visitors, without storing any IP address.
    const visitor = where.ip
      ? crypto.createHmac('sha256', cfg.visitorSalt).update(`${Math.floor(Date.now() / 86400000)}|${where.ip}|${ua || ''}`).digest('hex').slice(0, 32)
      : '';
    const country = /^[A-Z]{2}$/.test(where.country || '') ? where.country : '';
    let city = '';
    try { city = decodeURIComponent(where.city || '').slice(0, 80); } catch { /* ignore */ }
    try {
      await db.batch([
        // Order matters: updating the link first avoids deadlocks when many people scan at once.
        ['UPDATE links SET scan_count = scan_count + 1 WHERE id = ?', [row.id]],
        ['INSERT INTO scans (link_id, ts, device, referrer, country, city, browser, visitor_hash) VALUES (?,?,?,?,?,?,?,?)',
          [row.id, Date.now(), deviceOf(ua), ref, country, city, browserOf(ua), visitor]],
      ]);
    } catch (err) {
      console.warn('[scan] could not record:', err.message); // never block a redirect over analytics
    }
  }

  async function renderForSlug(slug, { format, size }) {
    const row = await bySlug(String(slug || '').toLowerCase());
    if (!row) throw new AppError(404, 'not_found', 'No code with that name exists.', '');
    return qr.renderQr({
      shortUrl: `${cfg.baseUrl}/${row.slug}`,
      style: JSON.parse(row.qr_style),
      logoPng: row.logo ? Buffer.from(row.logo) : null,
      format,
      size,
      cfg,
    });
  }

  return { createLink, getLink, listLinks, updateLink, stats, report, present, owned, usage, findForRedirect, recordScan, renderForSlug, isSlugFree };
}

module.exports = { createService };
