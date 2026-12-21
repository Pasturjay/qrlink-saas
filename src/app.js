const express = require('express');
const path = require('path');
const crypto = require('crypto');
const { loadConfig } = require('./config');
const { connect, sha256, createOwner, ensurePublicOwner } = require('./db');
const { AppError, bad } = require('./errors');
const { createService } = require('./service');
const { createAssistant } = require('./ai');
const { normalizeUrl } = require('./url');
const indexTemplate = require('./template');
const plans = require('./saas/plans');
const pages = require('./saas/pages');
const { createAuth } = require('./saas/auth');
const { createBilling, verifySignature } = require('./saas/billing');
const { createRoutes } = require('./saas/routes');
const { vcard } = require('./saas/static');
const { text } = require('./saas/page-content');

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function rateLimiter({ windowMs, max, keyFn }) {
  const hits = new Map();
  setInterval(() => {
    const now = Date.now();
    for (const [k, v] of hits) if (v.reset <= now) hits.delete(k);
  }, windowMs).unref();
  return (req, res, next) => {
    const k = keyFn(req);
    const now = Date.now();
    let e = hits.get(k);
    if (!e || e.reset <= now) {
      e = { count: 0, reset: now + windowMs };
      hits.set(k, e);
    }
    e.count++;
    res.set('RateLimit-Remaining', String(Math.max(0, max - e.count)));
    if (e.count > max) {
      const secs = Math.ceil((e.reset - now) / 1000);
      res.set('Retry-After', String(secs));
      return next(new AppError(429, 'rate_limited', 'Too many requests too quickly.', `Wait ${secs} seconds and try again.`));
    }
    next();
  };
}

function messagePage(brand, title, message) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><style>
body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;margin:0;min-height:100vh;display:grid;place-items:center;background:#f6f7f9;color:#14181f}
main{max-width:30rem;padding:2rem;text-align:center}h1{font-size:1.5rem;margin:.2rem 0 .6rem}p{color:#4a5360;line-height:1.5;margin:0}
small{display:block;margin-top:2rem;color:#8a93a0}@media(prefers-color-scheme:dark){body{background:#12151a;color:#eef1f5}p{color:#aab3c0}}
</style></head><body><main><h1>${esc(title)}</h1><p>${esc(message)}</p><small>${esc(brand)}</small></main></body></html>`;
}

/** Builds the whole application. Async because it opens the database and prepares the tables first. */
async function createApp(cfg = loadConfig(), deps = {}) {
  const db = deps.db || connect(cfg);
  await db.init();
  const publicOwnerId = await ensurePublicOwner(db, cfg.publicMonthlyLimit);
  const svc = createService({ db, cfg });
  const ai = deps.ai || createAssistant(cfg);
  const auth = createAuth({ db, cfg });
  const billing = createBilling({ db, cfg, fetchImpl: deps.fetch });
  const testMode = /^https?:\/\/(localhost|127\.|0\.0\.0\.0|\[::1\])/i.test(cfg.baseUrl);

  const app = express();
  app.disable('x-powered-by');
  if (cfg.trustProxy) app.set('trust proxy', /^\d+$/.test(cfg.trustProxy) ? Number(cfg.trustProxy) : cfg.trustProxy);

  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Referrer-Policy', 'strict-origin-when-cross-origin');
    if (cfg.baseUrl.startsWith('https://')) res.set('Strict-Transport-Security', 'max-age=31536000');
    next();
  });

  // ---------- payment notifications (needs the raw body to check the signature) ----------
  app.post('/webhooks/bachs', express.raw({ type: () => true, limit: '200kb' }), async (req, res) => {
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (!verifySignature(raw, req.headers, cfg.bachs.webhookSecret)) return res.status(401).json({ error: 'bad signature' });
    let event;
    try { event = JSON.parse(raw.toString('utf8')); } catch { return res.status(400).json({ error: 'bad body' }); }
    res.json({ received: true, result: await billing.handleEvent(event) }); // errors give a 500, so Bachs retries
  });

  // ---------- authentication ----------
  const keySql =
    `SELECT k.id AS key_id, k.kind, k.origins, o.* FROM api_keys k JOIN owners o ON o.id = k.owner_id
     WHERE k.key_hash = ? AND k.revoked = 0 AND o.active = 1`;
  const findKey = (key) => db.get(keySql, [sha256(key)]);

  const extractKey = (req) => {
    const h = req.get('authorization') || '';
    if (/^bearer /i.test(h)) return h.slice(7).trim();
    return (req.get('x-api-key') || '').trim();
  };
  const originList = (s) => String(s || '').split(',').map((x) => x.trim().replace(/\/+$/, '').toLowerCase()).filter(Boolean);
  const sameOrigin = (req, origin) => {
    try {
      const o = new URL(origin);
      return o.host === req.get('host') || o.origin === new URL(cfg.baseUrl).origin;
    } catch {
      return false;
    }
  };
  const originAllowed = (req, row) => {
    const origin = req.get('origin');
    if (!origin) return false;
    if (sameOrigin(req, origin)) return true; // our own embed page, whose framing is restricted via CSP frame-ancestors
    const list = originList(row.origins);
    return list.includes('*') || list.includes(origin.toLowerCase());
  };

  async function authenticate(req, res, next) {
    const key = extractKey(req);
    if (!key) {
      if (cfg.requireApiKey) {
        return next(new AppError(401, 'api_key_required', 'An API key is required.', 'Send it as the header "Authorization: Bearer YOUR_KEY".'));
      }
      req.auth = { kind: 'public', owner: await db.get('SELECT * FROM owners WHERE id = ?', [publicOwnerId]) };
      return next();
    }
    const row = await findKey(key);
    if (!row) return next(new AppError(401, 'api_key_invalid', 'That API key is not valid or has been revoked.', 'Check for typos, or ask for a new key.'));
    if (row.kind === 'publishable' && !originAllowed(req, row)) {
      return next(new AppError(403, 'origin_not_allowed', 'This publishable key cannot be used from this website.', 'Ask the account owner to add your website address to the key.'));
    }
    if (row.saas && !(await plans.entitlements(db, row.id)).api) return next(plans.upgrade('API access is not included in your plan.'));
    req.auth = { kind: row.kind, owner: { id: row.id, name: row.name, plan: row.plan, monthly_limit: row.monthly_limit, saas: row.saas } };
    next();
  }
  const requireSecret = (req, res, next) =>
    req.auth.kind === 'secret'
      ? next()
      : next(new AppError(403, 'secret_key_required', 'Managing existing codes needs a secret API key.', 'Publishable keys and guest mode can create codes but not list or edit them.'));

  const clientId = (req) => {
    const h = req.get('authorization') || req.get('x-api-key');
    return h ? 'k:' + sha256(h).slice(0, 16) : 'ip:' + req.ip;
  };
  const generalLimit = rateLimiter({ windowMs: 60_000, max: cfg.rateGeneralPerMin, keyFn: clientId });
  const createLimit = rateLimiter({ windowMs: 60_000, max: cfg.rateCreatePerMin, keyFn: clientId });
  const aiLimit = rateLimiter({ windowMs: 60_000, max: cfg.rateAiPerMin, keyFn: clientId });
  const adminLimit = rateLimiter({ windowMs: 60_000, max: 20, keyFn: (req) => 'admin:' + req.ip });

  // ---------- API ----------
  app.use('/api', (req, res, next) => {
    const origin = req.get('origin');
    if (origin) {
      res.set('Access-Control-Allow-Origin', origin);
      res.set('Vary', 'Origin');
    }
    res.set('Access-Control-Allow-Headers', 'authorization, content-type, x-api-key');
    res.set('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
    res.set('Access-Control-Max-Age', '600');
    if (req.method === 'OPTIONS') return res.status(204).end();
    next();
  });
  app.use(['/api', '/admin/owners', '/app-api'], express.json({ limit: '700kb' }));
  app.use('/app-api', createRoutes({ db, cfg, svc, auth, billing, rateLimiter }));
  app.use('/app-api', (req, res, next) => next(new AppError(404, 'not_found', 'Not found.', '')));
  app.use('/api', generalLimit);

  app.get('/api/me', authenticate, async (req, res) => {
    const { kind, owner } = req.auth;
    res.json({
      name: owner.name === '__public__' ? 'Guest' : owner.name,
      plan: owner.plan,
      keyKind: kind,
      canManage: kind === 'secret',
      usage: await svc.usage(owner),
      aiEnabled: ai.enabled,
      requireApiKey: cfg.requireApiKey,
      baseUrl: cfg.baseUrl,
      testMode,
    });
  });

  app.post('/api/links', createLimit, authenticate, async (req, res) => {
    const result = await svc.createLink(req.auth.owner, req.body || {});
    const { status, ...body } = result;
    if (testMode) {
      body.warnings = [
        ...(body.warnings || []),
        'Test mode: this code points to localhost and will NOT work for customers. Set BASE_URL to your public short domain before printing anything.',
      ];
    }
    res.status(status).json(body);
  });

  app.get('/api/links', authenticate, requireSecret, async (req, res) => res.json(await svc.listLinks(req.auth.owner, req.query)));
  app.get('/api/links/:slug', authenticate, requireSecret, async (req, res) => res.json(await svc.getLink(req.auth.owner, req.params.slug)));
  app.patch('/api/links/:slug', authenticate, requireSecret, async (req, res) => res.json(await svc.updateLink(req.auth.owner, req.params.slug, req.body || {})));
  app.delete('/api/links/:slug', authenticate, requireSecret, async (req, res) => res.json(await svc.updateLink(req.auth.owner, req.params.slug, { active: false })));
  app.get('/api/links/:slug/stats', authenticate, requireSecret, async (req, res) => res.json(await svc.stats(req.auth.owner, req.params.slug)));

  app.post('/api/assist', aiLimit, authenticate, async (req, res) => {
    const goal = String((req.body && req.body.goal) || '').trim();
    if (goal.length < 3) throw bad('goal_required', 'Tell us in a few words what the QR code is for.', 'Example: "menu for the tables in my restaurant"');
    let host = '';
    if (req.body.url) {
      try { host = normalizeUrl(String(req.body.url)).host; } catch { /* the suggestion does not need a valid URL */ }
    }
    res.json(await ai.suggest({ goal, host, isSlugFree: svc.isSlugFree }));
  });

  app.use('/api', (req, res, next) => next(new AppError(404, 'not_found', 'No such API endpoint.', 'See the README for the list of endpoints.')));

  // ---------- admin: onboard your own customers ----------
  function adminAuth(req, res, next) {
    if (!cfg.adminToken) return next(new AppError(403, 'admin_disabled', 'The admin API is switched off.', 'Set ADMIN_TOKEN in the server settings to enable it.'));
    const a = Buffer.from(sha256(req.get('x-admin-token') || ''));
    const b = Buffer.from(sha256(cfg.adminToken));
    if (!crypto.timingSafeEqual(a, b)) return next(new AppError(403, 'admin_forbidden', 'Wrong admin token.', ''));
    next();
  }
  app.post('/admin/owners', adminLimit, adminAuth, async (req, res) => {
    const b = req.body || {};
    const name = String(b.name || '').trim().slice(0, 80);
    if (!name) throw bad('name_required', 'A customer name is required.', '');
    const created = await createOwner(db, {
      name,
      monthlyLimit: Number.isFinite(Number(b.monthlyLimit)) ? Math.min(1e9, Math.max(0, Math.floor(Number(b.monthlyLimit)))) : 50,
      plan: String(b.plan || 'free').slice(0, 30),
      origins: Array.isArray(b.origins) ? b.origins.join(',') : String(b.origins || ''),
    });
    res.status(201).json({ ...created, note: 'Store the keys now. They are shown only once.' });
  });
  app.get('/admin/owners', adminLimit, adminAuth, async (req, res) => {
    const rows = await db.all(
      `SELECT o.id, o.name, o.plan, o.monthly_limit AS monthlyLimit, o.active,
              (SELECT COUNT(*) FROM links l WHERE l.owner_id = o.id) AS totalLinks
       FROM owners o WHERE o.public_marker IS NULL ORDER BY o.id DESC`
    );
    res.json({ owners: rows.map((r) => ({ ...r, active: Boolean(r.active) })) });
  });
  app.patch('/admin/owners/:id', adminLimit, adminAuth, async (req, res) => {
    const b = req.body || {};
    const row = await db.get('SELECT * FROM owners WHERE id = ?', [Number(req.params.id)]);
    if (!row) throw new AppError(404, 'not_found', 'No such customer.', '');
    await db.run('UPDATE owners SET plan = ?, monthly_limit = ?, active = ? WHERE id = ?', [
      b.plan !== undefined ? String(b.plan).slice(0, 30) : row.plan,
      b.monthlyLimit !== undefined ? Math.min(1e9, Math.max(0, Math.floor(Number(b.monthlyLimit)) || 0)) : row.monthly_limit,
      b.active !== undefined ? (b.active ? 1 : 0) : row.active,
      row.id,
    ]);
    res.json({ ok: true });
  });

  // ---------- public QR images ----------
  app.get('/q/:file', async (req, res) => {
    const m = /^([a-z0-9-]{3,40})\.(png|svg)$/i.exec(req.params.file);
    if (!m) throw new AppError(404, 'not_found', 'Use /q/<name>.png or /q/<name>.svg', '');
    const slug = m[1].toLowerCase();
    const format = m[2].toLowerCase();
    const size = Math.min(2048, Math.max(64, parseInt(req.query.size, 10) || 512));
    const body = await svc.renderForSlug(slug, { format, size });
    res.set('Cache-Control', 'public, max-age=3600');
    res.type(format === 'png' ? 'image/png' : 'image/svg+xml');
    if (req.query.download) res.set('Content-Disposition', `attachment; filename="${slug}-qr.${format}"`);
    res.send(body);
  });

  app.get('/health', async (req, res) => {
    await db.get('SELECT 1 AS ok'); // proves the database is reachable, not just that the server is up
    res.json({ ok: true, database: 'mariadb', encrypted: await db.encrypted() });
  });
  app.get('/robots.txt', (req, res) => res.type('text/plain').send('User-agent: *\nDisallow: /dashboard\nDisallow: /api/\nDisallow: /q/\nDisallow: /admin/\n'));

  // ---------- web UI + widget ----------
  const csp = (ancestors) =>
    ["default-src 'self'", "img-src 'self' data: blob:", "style-src 'self' https://fonts.googleapis.com", "font-src https://fonts.gstatic.com", "script-src 'self'", "connect-src 'self'",
      "base-uri 'none'", "form-action 'none'", `frame-ancestors ${ancestors}`].join('; ');
  const renderIndex = (embed) =>
    indexTemplate
      .replaceAll('{{BRAND}}', esc(cfg.brand))
      .replaceAll('{{REQUIRE_KEY}}', String(cfg.requireApiKey))
      .replaceAll('{{BODY_CLASS}}', embed ? 'embed' : '');

  const html = (res, body, csp_ = csp("'self'")) => {
    res.set('Content-Security-Policy', csp_);
    res.set('Cache-Control', 'no-cache');
    res.type('html').send(body);
  };
  app.get('/', async (req, res) => html(res, require('./saas/landing').landing(cfg.brand, await db.all('SELECT * FROM plans WHERE active = 1 ORDER BY price_ngn_kobo'), cfg.baseUrl)));
  app.get(['/privacy', '/terms'], (req, res) => html(res, pages.legal(cfg.brand, req.path.includes('privacy') ? 'privacy' : 'terms')));
  app.get(['/login', '/signup', '/reset', '/dashboard', '/admin'], (req, res) => html(res, pages.shell(cfg.brand), csp("'none'")));

  // ---------- QRLink Pages ----------
  const pageCsp = "default-src 'none'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' https:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";
  const gone = (res, status, title, message) => res.status(status).type('html').send(messagePage(cfg.brand, title, message));
  async function livePage(req) {
    const row = await svc.findForRedirect(req.params.slug.toLowerCase().replace(/[^a-z0-9-]/g, ''));
    return row && row.type === 'page' && row.active && !row.blocked && row.owner_active ? row : null;
  }
  const renderPage = async (res, row, sent) =>
    html(res, pages.publicPage(cfg.brand, row.slug, JSON.parse(row.page_json), { canCollect: Boolean((await plans.entitlements(db, row.owner_id)).leads), sent }), pageCsp);

  app.get('/p/:slug', async (req, res) => {
    const row = await livePage(req);
    if (!row) return gone(res, 404, 'Page not found', 'This page does not exist or has been switched off.');
    await renderPage(res, row, req.query.sent === '1');
  });
  app.get('/p/:slug/contact.vcf', async (req, res) => {
    const row = await livePage(req);
    if (!row) return gone(res, 404, 'Page not found', 'This page does not exist or has been switched off.');
    const p = JSON.parse(row.page_json);
    res.set('Content-Disposition', 'attachment; filename="contact.vcf"');
    res.type('text/vcard').send(vcard({ name: p.title, ...p.contact }));
  });
  const leadLimit = rateLimiter({ windowMs: 60_000, max: 5, keyFn: (req) => 'lead:' + req.ip });
  app.post('/p/:slug/lead', leadLimit, express.urlencoded({ extended: false, limit: '20kb' }), async (req, res) => {
    const row = await livePage(req);
    const b = req.body || {};
    if (!row || !JSON.parse(row.page_json).collectLeads || !(await plans.entitlements(db, row.owner_id)).leads) return gone(res, 404, 'Form closed', 'This form is not accepting replies.');
    const lead = [text(b.name, 120), text(b.email, 190), text(b.phone, 40), text(b.message, 1000)];
    if (!lead[0] || !(lead[1] || lead[2]) || b.consent !== 'yes') throw bad('lead_invalid', 'Add your name, an email or phone number, and tick the box.', '');
    const { n } = await db.get('SELECT COUNT(*) AS n FROM leads WHERE link_id = ? AND created_at > ?', [row.id, Date.now() - 86400000]);
    if (!b.company_website && n < 500) { // the hidden field is only ever filled in by spam robots
      await db.run('INSERT INTO leads (link_id, name, email, phone, message, created_at) VALUES (?,?,?,?,?,?)', [row.id, ...lead, Date.now()]);
    }
    res.redirect(303, `/p/${row.slug}?sent=1`);
  });

  require('./saas/events').mount(app, { db, cfg, html, gone, rateLimiter });

  app.get('/embed', async (req, res) => {
    // Only the sites listed on the publishable key may frame this page.
    let ancestors = cfg.requireApiKey ? "'none'" : '*';
    const key = String(req.query.key || '');
    if (key) {
      const row = await findKey(key);
      if (row && row.kind === 'publishable') {
        const list = originList(row.origins);
        ancestors = list.includes('*') ? '*' : list.length ? list.join(' ') : "'self'";
      } else {
        ancestors = "'none'";
      }
    }
    res.set('Content-Security-Policy', csp(ancestors));
    res.set('Cache-Control', 'no-cache');
    res.type('html').send(renderIndex(true));
  });
  // Locally Express serves the files in public/. On Vercel the CDN serves them before the request ever gets here.
  app.use(express.static(path.join(__dirname, '..', 'public'), { index: false, maxAge: '1h' }));

  // ---------- the redirect (this is what a scan hits) ----------
  app.get('/:slug', async (req, res, next) => {
    if (!/^[a-z0-9-]{3,40}$/i.test(req.params.slug)) return next();
    const row = await svc.findForRedirect(req.params.slug);
    if (!row) return res.status(404).type('html').send(messagePage(cfg.brand, 'Code not found', 'This QR code or link does not exist. Check the address or ask the business that gave it to you.'));
    if (!row.active || row.blocked || (row.saas && !row.owner_active)) return res.status(410).type('html').send(messagePage(cfg.brand, 'This code is no longer active', 'This QR code has been switched off.'));
    // Awaited on purpose: serverless hosts may freeze the function the moment the response is sent.
    if (req.method !== 'HEAD') {
      await svc.recordScan(row, req.get('user-agent'), req.get('referer'), {
        ip: req.ip, country: req.get('x-vercel-ip-country'), city: req.get('x-vercel-ip-city'),
      });
    }
    res.set('Cache-Control', 'no-store'); // destinations can be edited at any time
    if (row.type === 'page') return renderPage(res, row, false);
    res.redirect(302, row.dest_url);
  });

  // ---------- errors ----------
  app.use((req, res) => {
    if (/^\/(api|app-api|webhooks|admin\/owners|q)(\/|$)/.test(req.path)) {
      return res.status(404).json({ error: { code: 'not_found', message: 'Not found.', hint: '' } });
    }
    res.status(404).type('html').send(messagePage(cfg.brand, 'Page not found', 'There is nothing at this address.'));
  });
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    let e = err;
    if (err && err.type === 'entity.parse.failed') e = bad('bad_json', 'The request body is not valid JSON.', 'Check the commas and quotation marks.');
    else if (err && err.type === 'entity.too.large') e = new AppError(413, 'too_large', 'The request is too large.', 'Use a smaller logo image (under 400 KB).');
    else if (!(err instanceof AppError)) {
      console.error(err);
      e = new AppError(500, 'server_error', 'Something went wrong on our side.', 'Please try again in a moment.');
    }
    if (res.headersSent) return;
    if (/^\/(api|app-api|webhooks|admin\/owners|q)(\/|$)/.test(req.path) || req.get('accept') === 'application/json') {
      return res.status(e.status).json({ error: { code: e.code, message: e.message, hint: e.hint } });
    }
    res.status(e.status).type('html').send(messagePage(cfg.brand, 'Something went wrong', e.message));
  });

  app.locals.db = db;
  app.locals.svc = svc;
  return app;
}

module.exports = { createApp, messagePage };
