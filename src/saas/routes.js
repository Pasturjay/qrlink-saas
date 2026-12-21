/** JSON API used by the website dashboard and admin panel (cookie sessions). Mounted at /app-api. */
const express = require('express');
const { AppError, bad } = require('../errors');
const { generateKey, sha256 } = require('../db');
const plans = require('./plans');
const { staticQr } = require('./static');
const { priceMinor } = require('./billing');

const csvCell = (v) => {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // stops spreadsheet programs running a visitor's text as a formula
  return `"${s.replace(/"/g, '""')}"`;
};
const csv = (res, name, rows) => {
  res.set('Content-Disposition', `attachment; filename="${name}.csv"`);
  res.type('text/csv').send('﻿' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n'));
};

function createRoutes({ db, cfg, svc, auth, billing, rateLimiter }) {
  const r = express.Router();
  const authLimit = rateLimiter({ windowMs: 60_000, max: cfg.rateAuthPerMin, keyFn: (req) => 'auth:' + req.ip });
  const writeLimit = rateLimiter({ windowMs: 60_000, max: 90, keyFn: (req) => 'app:' + req.ip });
  const audit = (userId, action, detail = '') =>
    db.run('INSERT INTO audit_logs (user_id, action, detail, created_at) VALUES (?,?,?,?)', [userId, action, String(detail).slice(0, 500), Date.now()]);

  r.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (req.method === 'GET') return next();
    // Another website cannot send this header without a CORS permission we never give (blocks forged requests).
    if (req.get('x-requested-with') !== 'qrlink') return next(new AppError(403, 'forbidden', 'Request refused.', ''));
    return writeLimit(req, res, next);
  });

  // ---------- public ----------
  r.get('/plans', async (req, res) => {
    const rows = await db.all('SELECT * FROM plans WHERE active = 1 ORDER BY price_ngn_kobo');
    res.json({ plans: rows.map((p) => ({ ...p, year_ngn_kobo: priceMinor(p, 'NGN', 'year'), year_usd_cents: priceMinor(p, 'USD', 'year') })), payments: billing.enabled });
  });
  r.post('/register', authLimit, async (req, res) => {
    const userId = await auth.register(req.body || {});
    await auth.startSession(res, userId);
    await audit(userId, 'register');
    res.status(201).json({ ok: true });
  });
  r.post('/login', authLimit, async (req, res) => {
    const userId = await auth.login((req.body || {}).email, (req.body || {}).password);
    await auth.startSession(res, userId);
    res.json({ ok: true });
  });
  r.post('/reset', authLimit, async (req, res) => {
    await auth.reset((req.body || {}).token, (req.body || {}).password);
    res.json({ ok: true });
  });
  r.post('/logout', async (req, res) => {
    await auth.logout(req, res);
    res.json({ ok: true });
  });

  r.post('/demo', async (req, res) => {
    const b = req.body || {};
    res.json(await staticQr(cfg, { type: 'text', fields: { text: String(b.text || '').slice(0, 500) }, fg: b.fg, bg: b.bg }));
  });

  // ---------- signed in ----------
  const user = express.Router();

  user.get('/me', async (req, res) => {
    res.json({ user: req.user, business: req.owner.name, plan: await plans.entitlements(db, req.owner.id), baseUrl: cfg.baseUrl, payments: billing.enabled });
  });
  user.post('/password', async (req, res) => {
    await auth.changePassword(req.user.id, (req.body || {}).current, (req.body || {}).password);
    await auth.startSession(res, req.user.id);
    res.json({ ok: true });
  });

  user.get('/links', async (req, res) => {
    const q = String(req.query.q || '').trim().slice(0, 80);
    const folder = String(req.query.folder || '').slice(0, 60);
    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
    const where = ['owner_id = ?'];
    const args = [req.owner.id];
    if (q) {
      const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
      where.push('(title LIKE ? OR label LIKE ? OR dest_url LIKE ? OR slug LIKE ?)');
      args.push(like, like, like, like);
    }
    if (folder) { where.push('folder = ?'); args.push(folder); }
    const rows = await db.all(`SELECT * FROM links WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT 21 OFFSET ${(page - 1) * 20}`, args);
    const folders = await db.all("SELECT DISTINCT folder FROM links WHERE owner_id = ? AND folder <> '' ORDER BY folder", [req.owner.id]);
    res.json({ links: rows.slice(0, 20).map((x) => svc.present(x)), more: rows.length > 20, folders: folders.map((f) => f.folder) });
  });
  user.post('/links', async (req, res) => {
    const { status, ...body } = await svc.createLink(req.owner, req.body || {});
    res.status(status).json(body);
  });
  user.post('/links/bulk', async (req, res) => {
    await plans.assertFeature(db, req.owner.id, 'bulk', 'Bulk generation');
    const rows = Array.isArray((req.body || {}).rows) ? req.body.rows : [];
    if (!rows.length || rows.length > 20) throw bad('bulk_size', 'Send between 1 and 20 rows at a time.', '');
    const results = [];
    for (const row of rows) {
      try {
        const out = await svc.createLink(req.owner, { url: row.url, label: row.label, title: row.title || row.label, folder: row.folder });
        results.push({ ok: true, url: row.url, label: row.label || '', shortUrl: out.shortUrl, slug: out.slug, existing: out.existing });
      } catch (err) {
        if (!(err instanceof AppError)) throw err;
        results.push({ ok: false, url: row.url, label: row.label || '', error: err.message });
      }
    }
    res.json({ results });
  });
  user.get('/links/:slug', async (req, res) => res.json(await svc.getLink(req.owner, req.params.slug)));
  user.patch('/links/:slug', async (req, res) => res.json(await svc.updateLink(req.owner, req.params.slug, req.body || {})));

  const reportFor = async (req, slug) => {
    const e = await plans.entitlements(db, req.owner.id);
    const data = await svc.report(req.owner, { slug, days: req.query.days, advanced: Boolean(e.advanced), maxDays: e.analytics_days });
    return { ...data, advanced: Boolean(e.advanced), maxDays: e.analytics_days };
  };
  user.get('/analytics', async (req, res) => res.json(await reportFor(req, req.query.slug ? String(req.query.slug) : undefined)));
  user.get('/analytics.csv', async (req, res) => {
    await plans.assertFeature(db, req.owner.id, 'advanced', 'Report export');
    const data = await reportFor(req, req.query.slug ? String(req.query.slug) : undefined);
    csv(res, 'qrlink-scans', [['date', 'scans'], ...data.series.map((d) => [d.date, d.scans])]);
  });

  user.post('/static', async (req, res) => res.json(await staticQr(cfg, req.body || {})));

  const leadRows = (ownerId) => db.all(
    `SELECT d.created_at, d.name, d.email, d.phone, d.message, l.title, l.slug FROM leads d JOIN links l ON l.id = d.link_id
     WHERE l.owner_id = ? ORDER BY d.id DESC LIMIT 2000`, [ownerId]);
  user.get('/leads', async (req, res) => res.json({ leads: await leadRows(req.owner.id) }));
  user.get('/leads.csv', async (req, res) => {
    const rows = await leadRows(req.owner.id);
    csv(res, 'qrlink-leads', [['date', 'page', 'name', 'email', 'phone', 'message'],
      ...rows.map((d) => [new Date(d.created_at).toISOString(), d.title || d.slug, d.name, d.email, d.phone, d.message])]);
  });

  user.get('/keys', async (req, res) => {
    res.json({ keys: await db.all('SELECT id, key_prefix, kind, origins, created_at FROM api_keys WHERE owner_id = ? AND revoked = 0 ORDER BY id DESC', [req.owner.id]) });
  });
  user.post('/keys', async (req, res) => {
    await plans.assertFeature(db, req.owner.id, 'api', 'API access');
    const { n } = await db.get('SELECT COUNT(*) AS n FROM api_keys WHERE owner_id = ? AND revoked = 0', [req.owner.id]);
    if (n >= 5) throw bad('too_many_keys', 'You already have 5 keys.', 'Revoke one first.');
    const kind = (req.body || {}).kind === 'publishable' ? 'publishable' : 'secret';
    let origins = '';
    if (kind === 'publishable') {
      try { origins = String(req.body.origins).split(',').map((o) => new URL(o.trim()).origin).join(','); } catch { throw bad('origins', 'List website addresses such as https://example.com.', ''); }
      if (!/^https?:/.test(origins) || origins.length > 500) throw bad('origins', 'List website addresses such as https://example.com.', '');
    }
    const key = generateKey(kind);
    await db.run("INSERT INTO api_keys (owner_id, key_hash, key_prefix, kind, origins, created_at) VALUES (?,?,?,?,?,?)",
      [req.owner.id, sha256(key), key.slice(0, 12), kind, origins, Date.now()]);
    await audit(req.user.id, 'api_key_created', key.slice(0, 12));
    res.status(201).json({ key });
  });
  user.delete('/keys/:id', async (req, res) => {
    await db.run('UPDATE api_keys SET revoked = 1 WHERE id = ? AND owner_id = ?', [Number(req.params.id) || 0, req.owner.id]);
    res.json({ ok: true });
  });

  user.get('/payments', async (req, res) => {
    res.json({ payments: await db.all('SELECT reference, amount_minor, currency, status, plan_code, billing_interval, created_at FROM payments WHERE owner_id = ? ORDER BY id DESC LIMIT 50', [req.owner.id]) });
  });
  user.post('/checkout', async (req, res) => res.json(await billing.checkout(req.owner, req.user, req.body || {})));

  require('./events').dashboardRoutes(user, { db });

  // ---------- administrator ----------
  const admin = express.Router();
  admin.use((req, res, next) => (req.user.isAdmin ? next() : next(new AppError(404, 'not_found', 'Not found.', ''))));
  const id = (req) => Number(req.params.id) || 0;

  admin.get('/overview', async (req, res) => {
    const one = async (sql, args = []) => Number((await db.get(sql, args)).n);
    const month = Date.now() - 30 * 86400000;
    res.json({
      customers: await one('SELECT COUNT(*) AS n FROM users'),
      newCustomers: await one('SELECT COUNT(*) AS n FROM users WHERE created_at > ?', [month]),
      paying: await one("SELECT COUNT(*) AS n FROM owners WHERE saas = 1 AND plan <> 'free' AND plan_expires_at > ?", [Date.now()]),
      codes: await one('SELECT COUNT(*) AS n FROM links'),
      scans30: await one('SELECT COUNT(*) AS n FROM scans WHERE ts > ?', [month]),
      revenue30: await db.all("SELECT currency, CAST(SUM(amount_minor) AS UNSIGNED) AS minor FROM payments WHERE status = 'paid' AND paid_at > ? GROUP BY currency", [month]),
      needsReview: await one("SELECT COUNT(*) AS n FROM payments WHERE status = 'review'"),
      paymentsOn: billing.enabled,
    });
  });
  admin.get('/accounts', async (req, res) => {
    const like = `%${String(req.query.q || '').slice(0, 80).replace(/[\\%_]/g, '\\$&')}%`;
    res.json({ accounts: await db.all(
      `SELECT u.id, u.email, u.full_name, u.is_admin, u.created_at, o.id AS owner_id, o.name, o.plan, o.plan_expires_at, o.active,
              (SELECT COUNT(*) FROM links l WHERE l.owner_id = o.id) AS codes
       FROM users u JOIN owners o ON o.id = u.owner_id WHERE u.email LIKE ? OR o.name LIKE ? ORDER BY u.id DESC LIMIT 100`, [like, like]) });
  });
  admin.patch('/accounts/:id', async (req, res) => {
    const b = req.body || {};
    const owner = await db.get('SELECT o.* FROM owners o JOIN users u ON u.owner_id = o.id WHERE u.id = ?', [id(req)]);
    if (!owner) throw new AppError(404, 'not_found', 'No such account.', '');
    if (b.plan !== undefined) {
      if (!(await db.get('SELECT 1 AS x FROM plans WHERE code = ?', [String(b.plan)]))) throw bad('plan_invalid', 'Unknown plan.', '');
      const months = Math.min(Math.max(parseInt(b.months, 10) || 1, 1), 36);
      const expires = b.plan === 'free' ? null : Date.now() + months * 30.44 * 86400000;
      await db.run('UPDATE owners SET plan = ?, plan_expires_at = ? WHERE id = ?', [String(b.plan), expires === null ? null : Math.round(expires), owner.id]);
      await audit(req.user.id, 'plan_changed', `account ${owner.id} -> ${b.plan} (${months} months)`);
    }
    if (b.active !== undefined) {
      if (!b.active && owner.id === req.owner.id) throw bad('self', 'You cannot suspend your own account.', '');
      await db.run('UPDATE owners SET active = ? WHERE id = ?', [b.active ? 1 : 0, owner.id]);
      await audit(req.user.id, b.active ? 'account_restored' : 'account_suspended', `account ${owner.id}`);
    }
    res.json({ ok: true });
  });
  admin.post('/accounts/:id/reset-link', async (req, res) => {
    const target = await db.get('SELECT id, is_admin FROM users WHERE id = ?', [id(req)]);
    if (!target) throw new AppError(404, 'not_found', 'No such account.', '');
    if (target.is_admin && target.id !== req.user.id) throw bad('admin_reset', 'Another administrator\'s password cannot be reset here.', '');
    await audit(req.user.id, 'reset_link', `user ${target.id}`);
    res.json({ url: await auth.resetLink(target.id) });
  });
  admin.get('/payments', async (req, res) => {
    res.json({ payments: await db.all(
      `SELECT p.id, p.reference, p.amount_minor, p.currency, p.status, p.plan_code, p.billing_interval, p.note, p.created_at, o.name
       FROM payments p JOIN owners o ON o.id = p.owner_id ORDER BY p.id DESC LIMIT 200`) });
  });
  admin.post('/payments/:id/approve', async (req, res) => {
    const applied = await billing.apply(id(req), `approved by ${req.user.email}`);
    if (applied) await audit(req.user.id, 'payment_approved', `payment ${id(req)}`);
    res.json({ applied });
  });
  admin.get('/links', async (req, res) => {
    const like = `%${String(req.query.q || '').slice(0, 80).replace(/[\\%_]/g, '\\$&')}%`;
    res.json({ links: await db.all(
      `SELECT l.id, l.slug, l.type, l.title, l.dest_url, l.active, l.blocked, l.scan_count, l.created_at, o.name FROM links l JOIN owners o ON o.id = l.owner_id
       WHERE l.slug LIKE ? OR l.dest_url LIKE ? OR o.name LIKE ? ORDER BY l.id DESC LIMIT 100`, [like, like, like]) });
  });
  admin.patch('/links/:id', async (req, res) => {
    const blocked = (req.body || {}).blocked ? 1 : 0;
    await db.run('UPDATE links SET blocked = ? WHERE id = ?', [blocked, id(req)]);
    await audit(req.user.id, blocked ? 'link_blocked' : 'link_unblocked', `link ${id(req)}`);
    res.json({ ok: true });
  });
  admin.patch('/plans/:code', async (req, res) => {
    const b = req.body || {};
    const fields = ['price_ngn_kobo', 'price_usd_cents', 'max_dynamic_codes'];
    const values = fields.map((f) => Number(b[f]));
    if (values.some((v) => !Number.isInteger(v) || v < 0 || v > 4e9)) throw bad('plan_values', 'Prices and limits must be whole positive numbers.', '');
    await db.run(`UPDATE plans SET ${fields.map((f) => `${f} = ?`).join(', ')} WHERE code = ?`, [...values, String(req.params.code)]);
    await audit(req.user.id, 'plan_edited', `${req.params.code} ${values.join('/')}`);
    res.json({ ok: true });
  });
  admin.get('/activity', async (req, res) => {
    res.json({ activity: await db.all('SELECT a.action, a.detail, a.created_at, u.email FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id ORDER BY a.id DESC LIMIT 200') });
  });

  user.use('/admin', admin);
  r.use((req, res, next) => auth.requireUser(req, res, next), user);
  return r;
}

module.exports = { createRoutes };
