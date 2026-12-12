const crypto = require('crypto');
const express = require('express');
const { sha256 } = require('./db');
const { AppError } = require('./errors');

const DAY = 86400000;
const fail = (status, code, msg) => { throw new AppError(status, code, msg, ''); };
const scrypt = (pw, salt) => new Promise((ok, no) => crypto.scrypt(pw, salt, 64, (e, k) => (e ? no(e) : ok(k))));

module.exports = function mountAccount(app, { db, svc, cfg, limit }) {
  const r = express.Router();
  r.use(express.json({ limit: '700kb' }));
  const secure = cfg.baseUrl.startsWith('https');
  const cookie = (res, v, age) => res.set('Set-Cookie', `sid=${v}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${secure ? '; Secure' : ''}`);
  const token = (req) => (/(?:^|; )sid=([\w-]+)/.exec(req.get('cookie') || '') || [])[1] || '';

  async function signIn(res, userId) {
    const t = crypto.randomBytes(32).toString('base64url');
    await db.run("INSERT INTO user_tokens (token_hash,user_id,purpose,expires_at,created_at) VALUES (?,?,'session',?,?)", [sha256(t), userId, Date.now() + 14 * DAY, Date.now()]);
    cookie(res, t, 14 * 86400);
    res.json({ ok: true });
  }
  async function auth(req, res, next) {
    const u = await db.get(`SELECT u.id, u.email, u.full_name, u.role, o.id AS owner_id, o.name, o.monthly_limit
      FROM user_tokens t JOIN users u ON u.id=t.user_id JOIN owners o ON o.id=u.owner_id
      WHERE t.token_hash=? AND t.purpose='session' AND t.expires_at>? AND o.active=1`, [sha256(token(req)), Date.now()]);
    if (!u) fail(401, 'signed_out', 'Please log in.');
    const sub = await db.get(`SELECT s.plan_code, s.current_period_end FROM subscriptions s JOIN plans p ON p.code=s.plan_code
      WHERE s.owner_id=? AND s.status='active' AND s.current_period_end>? ORDER BY p.max_dynamic_codes DESC LIMIT 1`, [u.owner_id, Date.now()]);
    req.user = u;
    req.plan = await db.get('SELECT * FROM plans WHERE code=?', [sub ? sub.plan_code : 'free']);
    req.until = sub ? Number(sub.current_period_end) : null;
    req.owner = { id: u.owner_id, name: u.name, plan: req.plan.code, monthly_limit: u.monthly_limit };
    next();
  }
  async function room(req) {
    const { n } = await db.get('SELECT COUNT(*) AS n FROM links WHERE owner_id=? AND active=1', [req.owner.id]);
    if (Number(n) >= req.plan.max_dynamic_codes) fail(403, 'plan_limit', `Your ${req.plan.name} plan allows ${req.plan.max_dynamic_codes} active codes. Upgrade or pause one.`);
  }

  const slow = limit({ windowMs: 60000, max: 10, keyFn: (req) => 'auth:' + req.ip });
  r.post('/register', slow, async (req, res) => {
    const email = String(req.body.email || '').trim().toLowerCase().slice(0, 190);
    const pw = String(req.body.password || '');
    const name = String(req.body.name || '').trim().slice(0, 80);
    if (!/^\S+@\S+\.\S+$/.test(email) || pw.length < 10 || pw.length > 200 || !name) fail(400, 'invalid', 'Enter your name, a valid email and a password of at least 10 characters.');
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = `${salt}:${(await scrypt(pw, salt)).toString('hex')}`;
    let id;
    try {
      id = await db.transaction(async (tx) => {
        const o = await tx.run("INSERT INTO owners (name,plan,monthly_limit,created_at) VALUES (?,'free',0,?)", [name, Date.now()]);
        return (await tx.run('INSERT INTO users (owner_id,email,password_hash,full_name,created_at) VALUES (?,?,?,?,?)', [o.lastInsertRowid, email, hash, name, Date.now()])).lastInsertRowid;
      });
    } catch (e) {
      if (e.code === 'ER_DUP_ENTRY') fail(409, 'exists', 'That email already has an account. Log in instead.');
      throw e;
    }
    await signIn(res, id);
  });
  r.post('/login', slow, async (req, res) => {
    const u = await db.get('SELECT id,password_hash FROM users WHERE email=?', [String(req.body.email || '').trim().toLowerCase()]);
    const [salt, hash] = (u ? u.password_hash : 'x:' + '0'.repeat(128)).split(':');
    const ok = crypto.timingSafeEqual(await scrypt(String(req.body.password || '').slice(0, 200), salt), Buffer.from(hash, 'hex'));
    if (!u || !ok) fail(401, 'bad_login', 'Wrong email or password.');
    await signIn(res, u.id);
  });
  r.post('/logout', async (req, res) => {
    await db.run('DELETE FROM user_tokens WHERE token_hash=?', [sha256(token(req))]);
    cookie(res, '', 0);
    res.json({ ok: true });
  });
  const plans = () => db.all('SELECT * FROM plans WHERE active=1 ORDER BY price_ngn_kobo');
  r.get('/plans', async (req, res) => res.json(await plans()));
  r.get('/me', auth, async (req, res) => res.json({ name: req.user.full_name, email: req.user.email, admin: req.user.role === 'admin', plan: req.plan, until: req.until }));

  r.get('/links', auth, async (req, res) => res.json(await svc.listLinks(req.owner, req.query)));
  r.post('/links', auth, async (req, res) => {
    await room(req);
    const { status, ...body } = await svc.createLink(req.owner, req.body);
    res.status(status).json(body);
  });
  r.patch('/links/:slug', auth, async (req, res) => {
    if (req.body.active === true) await room(req);
    res.json(await svc.updateLink(req.owner, req.params.slug, req.body));
  });
  r.get('/links/:slug/stats', auth, async (req, res) => res.json(await svc.stats(req.owner, req.params.slug)));

  // ---------- Bachs ----------
  async function bachs(path, body) {
    if (!cfg.bachsKey) fail(503, 'payments_off', 'Payments are not set up yet.');
    const host = cfg.bachsKey.startsWith('sk_live_') ? 'https://api.bachs.io' : 'https://sandbox-api.bachs.io';
    const res = await fetch(host + path, {
      method: body ? 'POST' : 'GET',
      headers: { authorization: `Bearer ${cfg.bachsKey}`, 'content-type': 'application/json' },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) { console.error('[bachs]', res.status, await res.text()); fail(502, 'bachs_error', 'The payment service did not respond properly. Try again.'); }
    return res.json();
  }
  async function grant(tx, ownerId, plan, provider, ref) {
    const now = Date.now();
    const last = await tx.get("SELECT MAX(current_period_end) AS e FROM subscriptions WHERE owner_id=? AND plan_code=? AND status='active'", [ownerId, plan]);
    await tx.run("INSERT INTO subscriptions (owner_id,plan_code,provider,provider_ref,status,current_period_end,created_at,updated_at) VALUES (?,?,?,?,'active',?,?,?)",
      [ownerId, plan, provider, ref, Math.max(now, Number(last.e) || 0) + 30 * DAY, now, now]);
    await tx.run('UPDATE owners SET plan=? WHERE id=?', [plan, ownerId]);
  }
  // Payment rows are stored as status "pending:<plan>". Bachs itself is asked before access is given.
  async function settle(p) {
    const s = await bachs('/v1/checkout-sessions/' + encodeURIComponent(p.reference));
    if (s.payment_status !== 'succeeded') return;
    await db.transaction(async (tx) => {
      const done = await tx.run("UPDATE payments SET status='paid' WHERE id=? AND status=?", [p.id, p.status]);
      if (done.changes) await grant(tx, p.owner_id, p.status.split(':')[1], 'bachs', p.reference);
    });
  }
  r.post('/checkout', auth, async (req, res) => {
    const plan = (await plans()).find((p) => p.code === req.body.plan && p.price_ngn_kobo > 0);
    if (!plan) fail(400, 'plan', 'Choose a paid plan.');
    const currency = req.body.currency === 'USD' ? 'USD' : 'NGN';
    const minor = currency === 'USD' ? plan.price_usd_cents : plan.price_ngn_kobo;
    const s = await bachs('/v1/checkout-sessions', {
      pricing: { currency, price_type: 'fixed', amount: (minor / 100).toFixed(2) },
      customer: { email: req.user.email, name: req.user.full_name },
      success_url: `${cfg.baseUrl}/app?paid=1`, cancel_url: `${cfg.baseUrl}/app`,
      metadata: { owner_id: String(req.owner.id), plan: plan.code },
    });
    await db.run("INSERT INTO payments (owner_id,provider,reference,amount_minor,currency,status,created_at) VALUES (?,'bachs',?,?,?,?,?)",
      [req.owner.id, s.checkout_id, minor, currency, `pending:${plan.code}`, Date.now()]);
    res.json({ url: s.checkout_url });
  });
  r.post('/verify', auth, async (req, res) => {
    const rows = await db.all("SELECT * FROM payments WHERE owner_id=? AND status LIKE 'pending:%' ORDER BY id DESC LIMIT 5", [req.owner.id]);
    for (const p of rows) await settle(p);
    res.json({ ok: true });
  });

  app.post('/webhooks/bachs', express.raw({ type: '*/*' }), async (req, res) => {
    const parts = String(req.get('x-bachs-signature-v2') || '').split(',').map((x) => x.trim());
    const t = (parts.find((x) => x.startsWith('t=')) || '').slice(2);
    const want = cfg.bachsSecret && crypto.createHmac('sha256', cfg.bachsSecret).update(t + '.').update(req.body).digest('hex');
    if (!want || Math.abs(Date.now() / 1000 - Number(t)) > 300 || !parts.includes('v1=' + want)) fail(400, 'signature', 'Invalid signature.');
    const data = JSON.parse(req.body).data || {};
    const p = await db.get("SELECT * FROM payments WHERE provider='bachs' AND reference=? AND status LIKE 'pending:%'", [String(data.checkout_id || data.checkout_session_id || '')]);
    if (p) await settle(p);
    res.json({ received: true });
  });

  // ---------- admin ----------
  const admin = [auth, (req, res, next) => (req.user.role === 'admin' ? next() : fail(403, 'forbidden', 'Admins only.'))];
  r.get('/admin', admin, async (req, res) => res.json({
    totals: await db.get(`SELECT (SELECT COUNT(*) FROM users) AS customers, (SELECT COUNT(*) FROM links) AS codes,
      (SELECT COUNT(*) FROM scans) AS scans,
      (SELECT COALESCE(SUM(amount_minor),0)/100 FROM payments WHERE status='paid' AND currency='NGN') AS revenue_ngn,
      (SELECT COALESCE(SUM(amount_minor),0)/100 FROM payments WHERE status='paid' AND currency='USD') AS revenue_usd`),
    customers: await db.all(`SELECT o.id, o.name, u.email, o.plan, o.active,
      (SELECT COUNT(*) FROM links l WHERE l.owner_id=o.id) AS codes
      FROM owners o JOIN users u ON u.owner_id=o.id ORDER BY o.id DESC LIMIT 200`),
  }));
  r.patch('/admin/:id', admin, async (req, res) => {
    const id = Number(req.params.id);
    if (typeof req.body.active === 'boolean') await db.run('UPDATE owners SET active=? WHERE id=?', [req.body.active ? 1 : 0, id]);
    if (req.body.plan) {
      await db.transaction(async (tx) => {
        await tx.run("UPDATE subscriptions SET status='replaced' WHERE owner_id=?", [id]);
        await grant(tx, id, String(req.body.plan), 'admin', crypto.randomUUID());
      });
    }
    res.json({ ok: true });
  });

  app.use('/account', r);
};
