/** Tests for accounts, plans, Bachs payments, pages, analytics and the admin panel. */
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createApp } = require('../src/app');
const { loadConfig } = require('../src/config');
const { verifySignature, addPeriod } = require('../src/saas/billing');
const { freshDb, dropAll } = require('./test-db');

const BASE = 'https://go.test.ng';
const WHSEC = 'whsec_test';
let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (e) { failed++; console.log(`  ✗ ${name}\n      ${e.message.split('\n').join('\n      ')}`); if (process.env.VERBOSE) console.log(e.stack); }
}

const bachsCalls = [];
const fakeFetch = async (url, opts) => {
  bachsCalls.push({ url, opts, body: JSON.parse(opts.body) });
  return { ok: true, status: 200, json: async () => ({ checkout_id: 'chk_' + bachsCalls.length, checkout_url: 'https://checkout.bachs.io/c/abc', status: 'open' }) };
};

async function boot(env = {}) {
  const cfg = loadConfig({ ...(await freshDb()), BASE_URL: BASE, RATE_GENERAL_PER_MIN: '100000', RATE_AUTH_PER_MIN: '100000', BACHS_SECRET_KEY: 'sk_sandbox_x', BACHS_WEBHOOK_SECRET: WHSEC, ...env });
  const app = await createApp(cfg, { fetch: fakeFetch });
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const url = `http://127.0.0.1:${server.address().port}`;
      const make = () => {
        let cookie = '';
        return async (method, path, { body, headers = {}, raw } = {}) => {
          const h = { ...headers };
          if (cookie) h.cookie = cookie;
          if (method !== 'GET' && !raw) { h['Content-Type'] = 'application/json'; h['X-Requested-With'] = 'qrlink'; }
          const res = await fetch(url + path, { method, headers: h, body: raw ? body : body !== undefined ? JSON.stringify(body) : undefined, redirect: 'manual' });
          const set = res.headers.getSetCookie();
          if (set.length) cookie = set.map((c) => c.split(';')[0]).join('; ');
          const ct = res.headers.get('content-type') || '';
          const data = ct.includes('json') ? await res.json() : await res.text();
          return { status: res.status, data, headers: res.headers };
        };
      };
      resolve({ app, db: app.locals.db, url, call: make(), client: make, close: async () => { server.closeAllConnections(); await new Promise((r) => server.close(r)); await app.locals.db.close(); } });
    });
  });
}
const signup = (c, email, extra = {}) => c('POST', '/app-api/register', { body: { name: 'Ada Obi', business: 'Ada Bakery', email, password: 'correct horse battery', ...extra } });
const sign = (body, t = Math.floor(Date.now() / 1000), secret = WHSEC) =>
  ({ 'x-bachs-signature-v2': `t=${t},v1=${crypto.createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`, 'content-type': 'application/json' });
const hook = (s, event, headers) => {
  const body = JSON.stringify(event);
  return s.call('POST', '/webhooks/bachs', { body, raw: true, headers: headers || sign(body) });
};
const PHONE = { 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1' };

(async () => {
  const s = await boot();

  console.log('\nPublic pages');
  await test('homepage, legal pages and plan prices are served', async () => {
    const home = await s.call('GET', '/');
    assert.equal(home.status, 200);
    assert.match(home.data, /Print once/);
    assert.match(home.data, /₦9,500/);
    assert.match(home.headers.get('content-security-policy'), /script-src 'self'/);
    for (const p of ['/privacy', '/terms', '/login', '/signup', '/dashboard', '/admin']) assert.equal((await s.call('GET', p)).status, 200, p);
    for (const f of ['/site.css', '/console.js']) assert.equal((await s.call('GET', f)).status, 200, f);
  });

  console.log('\nAccounts');
  await test('sign up, sign in, sign out with cookie sessions', async () => {
    const r = await signup(s.call, 'ada@example.com');
    assert.equal(r.status, 201);
    assert.match(r.headers.getSetCookie()[0], /HttpOnly; SameSite=Lax/);
    const me = await s.call('GET', '/app-api/me');
    assert.equal(me.data.user.email, 'ada@example.com');
    assert.equal(me.data.plan.code, 'free');
    await s.call('POST', '/app-api/logout');
    assert.equal((await s.call('GET', '/app-api/me')).status, 401);
    assert.equal((await s.call('POST', '/app-api/login', { body: { email: 'ada@example.com', password: 'correct horse battery' } })).status, 200);
    assert.equal((await s.call('GET', '/app-api/me')).status, 200);
  });
  await test('weak password, duplicate email, wrong password and forged requests are refused', async () => {
    assert.equal((await signup(s.call, 'x@example.com', { password: 'short' })).data.error.code, 'password_weak');
    assert.equal((await signup(s.client(), 'ada@example.com')).data.error.code, 'email_taken');
    assert.equal((await s.client()('POST', '/app-api/login', { body: { email: 'ada@example.com', password: 'nope nope nope' } })).data.error.code, 'login_failed');
    const forged = await fetch(s.url + '/app-api/logout', { method: 'POST' });
    assert.equal(forged.status, 403);
  });
  await test('the stored password is a salted hash, never the password', async () => {
    const u = await s.db.get("SELECT password_hash FROM users WHERE email = 'ada@example.com'");
    assert.match(u.password_hash, /^scrypt\$/);
    assert.ok(!u.password_hash.includes('correct horse'));
  });
  await test('ten wrong passwords lock the account for a while', async () => {
    const c = s.client();
    await signup(c, 'lock@example.com');
    const d = s.client();
    let last;
    for (let i = 0; i < 11; i++) last = await d('POST', '/app-api/login', { body: { email: 'lock@example.com', password: 'wrong wrong wrong' } });
    assert.equal(last.data.error.code, 'locked');
    assert.equal((await d('POST', '/app-api/login', { body: { email: 'lock@example.com', password: 'correct horse battery' } })).status, 429);
  });

  console.log('\nPlans and limits');
  let ada, adaId;
  await test('Free plan allows one dynamic code; the second needs an upgrade; static codes are unlimited', async () => {
    ada = s.client();
    await signup(ada, 'ada2@example.com');
    adaId = (await s.db.get("SELECT owner_id FROM users WHERE email = 'ada2@example.com'")).owner_id;
    const one = await ada('POST', '/app-api/links', { body: { url: 'https://example.com/a', title: 'Menu' } });
    assert.equal(one.status, 201);
    assert.equal(one.data.type, 'url');
    const two = await ada('POST', '/app-api/links', { body: { url: 'https://example.com/b' } });
    assert.equal(two.status, 402);
    assert.equal(two.data.error.code, 'upgrade_required');
    for (const type of ['wifi', 'contact', 'text']) {
      const f = { wifi: { ssid: 'Cafe', password: 'secret123' }, contact: { name: 'Ada', phone: '0801' }, text: { text: 'hello' } }[type];
      const st = await ada('POST', '/app-api/static', { body: { type, fields: f } });
      assert.equal(st.status, 200, type);
      assert.match(st.data.png, /^data:image\/png;base64,/);
    }
    assert.equal((await ada('POST', '/app-api/static', { body: { type: 'wifi', fields: {} } })).status, 400);
  });
  await test('Free plan cannot use pages, bulk, API keys or CSV export', async () => {
    assert.equal((await ada('POST', '/app-api/links', { body: { type: 'page', page: { title: 'x' } } })).status, 402);
    assert.equal((await ada('POST', '/app-api/links/bulk', { body: { rows: [{ url: 'https://example.com/z' }] } })).status, 402);
    assert.equal((await ada('POST', '/app-api/keys')).status, 402);
    assert.equal((await ada('GET', '/app-api/analytics.csv')).status, 402);
  });
  await test("customers cannot see each other's codes, and a pending-nothing account cannot reach the admin area", async () => {
    const bob = s.client();
    await signup(bob, 'bob@example.com');
    assert.equal((await bob('GET', '/app-api/links/' + (await ada('GET', '/app-api/links')).data.links[0].slug)).status, 404);
    assert.equal((await bob('GET', '/app-api/links')).data.links.length, 0);
    assert.equal((await bob('GET', '/app-api/admin/overview')).status, 404);
    assert.equal((await bob('PATCH', '/app-api/admin/plans/pro', { body: {} })).status, 404);
  });

  console.log('\nBachs payments');
  await test('signature check: valid, tampered, old and wrong-secret requests', () => {
    const now = Date.now();
    const t = Math.floor(now / 1000);
    const body = Buffer.from('{"a":1}');
    const good = sign(body.toString(), t);
    assert.equal(verifySignature(body, good, WHSEC, now), true);
    assert.equal(verifySignature(Buffer.from('{"a":2}'), good, WHSEC, now), false);
    assert.equal(verifySignature(body, sign(body.toString(), t - 400), WHSEC, now), false);
    assert.equal(verifySignature(body, sign(body.toString(), t, 'other'), WHSEC, now), false);
    assert.equal(verifySignature(body, {}, WHSEC, now), false);
    assert.equal(verifySignature(body, good, '', now), false);
    const rotated = { 'x-bachs-signature-v2': `t=${t},v1=${'0'.repeat(64)},v1=${good['x-bachs-signature-v2'].split('v1=')[1]}` };
    assert.equal(verifySignature(body, rotated, WHSEC, now), true);
  });
  await test('monthly end dates handle short months', () => {
    assert.equal(new Date(addPeriod(Date.UTC(2026, 0, 31), 'month')).toISOString().slice(0, 10), '2026-02-28');
    assert.equal(new Date(addPeriod(Date.UTC(2028, 1, 29), 'year')).toISOString().slice(0, 10), '2029-02-28');
  });
  let ref;
  await test('checkout sends the right request to Bachs and records a pending payment', async () => {
    const r = await ada('POST', '/app-api/checkout', { body: { plan: 'pro', interval: 'month', currency: 'NGN' } });
    assert.equal(r.status, 200);
    assert.equal(r.data.url, 'https://checkout.bachs.io/c/abc');
    const call = bachsCalls.at(-1);
    assert.equal(call.url, 'https://sandbox-api.bachs.io/v1/checkout-sessions');
    assert.equal(call.opts.headers.Authorization, 'Bearer sk_sandbox_x');
    assert.equal(call.body.pricing.currency, 'NGN');
    assert.equal(call.body.pricing.amount, '9500.00');
    assert.equal(call.body.customer.email, 'ada2@example.com');
    ref = call.body.reference;
    const p = await s.db.get('SELECT * FROM payments WHERE reference = ?', [ref]);
    assert.equal(p.status, 'pending');
    assert.equal(Number(p.amount_minor), 950000);
    assert.equal((await s.db.get('SELECT plan FROM owners WHERE id = ?', [adaId])).plan, 'free'); // not upgraded by asking
    const yearly = await ada('POST', '/app-api/checkout', { body: { plan: 'starter', interval: 'year', currency: 'USD' } });
    assert.equal(bachsCalls.at(-1).body.pricing.amount, '50.00');
    assert.equal((await ada('POST', '/app-api/checkout', { body: { plan: 'free' } })).status, 400);
  });
  const event = (over = {}) => ({ id: 'evt_1', type: 'collection.succeeded', data: { reference: ref, checkout_id: 'chk_1', charge_id: 'ch_1', status: 'SUCCEEDED', amount: '9500.00', currency: 'NGN', ...over } });
  await test('unsigned or badly signed webhooks change nothing', async () => {
    assert.equal((await hook(s, event(), { 'content-type': 'application/json' })).status, 401);
    assert.equal((await hook(s, event(), sign(JSON.stringify(event()), undefined, 'wrong'))).status, 401);
    assert.equal((await s.db.get('SELECT plan FROM owners WHERE id = ?', [adaId])).plan, 'free');
  });
  await test('a payment for too little money is held for review, not accepted', async () => {
    const r = await hook(s, event({ amount: '100.00' }));
    assert.equal(r.data.result, 'review');
    assert.equal((await s.db.get('SELECT status FROM payments WHERE reference = ?', [ref])).status, 'review');
    assert.equal((await s.db.get('SELECT plan FROM owners WHERE id = ?', [adaId])).plan, 'free');
  });
  await test('a correct signed payment switches the plan on once, even if delivered twice at the same time', async () => {
    const rs = await Promise.all([hook(s, event()), hook(s, event()), hook(s, event())]);
    assert.ok(rs.every((r) => r.status === 200));
    assert.equal(rs.filter((r) => r.data.result === 'paid').length, 1);
    const o = await s.db.get('SELECT plan, plan_expires_at FROM owners WHERE id = ?', [adaId]);
    assert.equal(o.plan, 'pro');
    const days = (Number(o.plan_expires_at) - Date.now()) / 86400000;
    assert.ok(days > 27 && days < 32, `days ${days}`);
    assert.equal((await ada('GET', '/app-api/me')).data.plan.max_dynamic_codes, 150);
  });
  await test('an unknown reference is ignored; unrelated event types are ignored', async () => {
    assert.equal((await hook(s, event({ reference: 'nope', checkout_id: 'nope' }))).data.result, 'unknown');
    assert.equal((await hook(s, { id: 'e', type: 'refund.paid', data: {} })).data.result, 'ignored');
  });

  console.log('\nPro features');
  let pageSlug, link;
  await test('after paying: more codes, pages and bulk generation work', async () => {
    link = (await ada('POST', '/app-api/links', { body: { url: 'https://example.com/b', title: 'Promo', folder: 'Spring' } })).data;
    assert.equal(link.folder, 'Spring');
    const page = await ada('POST', '/app-api/links', { body: { type: 'page', page: {
      title: "Ada's <b>Bakery</b>", description: 'Fresh bread', color: '#1d4ed8',
      links: [{ label: 'Order', url: 'wa.me/2348012345678' }, { label: 'Bad', url: 'javascript:alert(1)' }].slice(0, 1),
      items: [{ name: 'Bread', price: '₦1,500', note: '<script>x</script>' }], contact: { phone: '0801 234 5678', email: 'ada@example.com' }, collectLeads: true } } });
    assert.equal(page.status, 201, JSON.stringify(page.data));
    pageSlug = page.data.slug;
    assert.equal((await ada('POST', '/app-api/links', { body: { type: 'page', page: { title: 'x', links: [{ label: 'Bad', url: 'javascript:alert(1)' }] } } })).status, 400);
    const bulk = await ada('POST', '/app-api/links/bulk', { body: { rows: [{ url: 'https://example.com/t1', label: 'Table 1' }, { url: 'https://example.com/t2', label: 'Table 2' }, { url: 'localhost', label: 'bad' }] } });
    assert.deepEqual(bulk.data.results.map((r) => r.ok), [true, true, false]);
  });
  await test('public page: shows content, escapes HTML, locks down scripts, and counts as a scan', async () => {
    const r = await s.call('GET', `/${pageSlug}`, { headers: PHONE });
    assert.equal(r.status, 200);
    assert.match(r.data, /Fresh bread/);
    assert.ok(!r.data.includes('<script>x') && !r.data.includes('<b>Bakery'));
    assert.match(r.data, /&lt;b&gt;Bakery/);
    assert.match(r.headers.get('content-security-policy'), /default-src 'none'/);
    assert.match(r.data, /theme-blue/);
    const direct = await s.call('GET', `/p/${pageSlug}`);
    assert.equal(direct.status, 200);
    const vcf = await s.call('GET', `/p/${pageSlug}/contact.vcf`);
    assert.match(vcf.data, /BEGIN:VCARD/);
    assert.equal((await ada('GET', `/app-api/links/${pageSlug}`)).data.scans, 1);
  });
  await s.db.run("UPDATE owners SET plan = 'business' WHERE id = ?", [adaId]); // contact forms are a Business feature
  await test('lead form needs consent, ignores spam robots, and the owner can see and export replies', async () => {
    const post = (b) => s.call('POST', `/p/${pageSlug}/lead`, { raw: true, body: new URLSearchParams(b).toString(), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
    assert.equal((await post({ name: 'Chidi', email: 'c@example.com' })).status, 400); // no consent
    assert.equal((await post({ name: 'Chidi', email: 'c@example.com', consent: 'yes' })).status, 303);
    await post({ name: 'Robot', email: 'r@example.com', consent: 'yes', company_website: 'http://spam' });
    await post({ name: '=HYPERLINK("http://evil")', phone: '0802', consent: 'yes' });
    const d = (await ada('GET', '/app-api/leads')).data.leads;
    assert.equal(d.length, 2);
    assert.ok(!d.some((x) => x.name === 'Robot'));
    const csv = (await ada('GET', '/app-api/leads.csv')).data;
    assert.match(csv, /"'=HYPERLINK/);
  });
  await test('analytics: totals, unique estimate, countries and cities (privacy-safe), CSV export', async () => {
    for (let i = 0; i < 3; i++) await s.call('GET', `/${link.slug}`, { headers: { ...PHONE, 'x-vercel-ip-country': 'NG', 'x-vercel-ip-city': 'Lagos' } });
    await s.call('GET', `/${link.slug}`, { headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 14) Chrome/120 Mobile Safari/537.36', 'x-vercel-ip-country': 'GB', 'x-vercel-ip-city': 'London' } });
    await s.call('GET', `/${link.slug}`, { headers: { 'User-Agent': 'Googlebot/2.1' } });
    const d = (await ada('GET', `/app-api/analytics?slug=${link.slug}&days=30`)).data;
    assert.equal(d.scans, 4);
    assert.ok(d.uniqueEstimate >= 1 && d.uniqueEstimate <= 4);
    assert.equal(d.countries[0].name, 'NG');
    assert.equal(d.cities[0].name, 'Lagos');
    assert.equal(d.series.length, 30);
    assert.equal((await ada('GET', '/app-api/analytics')).data.top[0].name, 'Promo');
    const row = await s.db.get('SELECT visitor_hash FROM scans ORDER BY id DESC LIMIT 1');
    assert.ok(!/\./.test(row.visitor_hash));
    assert.match((await ada('GET', '/app-api/analytics.csv')).data, /"date","scans"/);
  });
  await test('design studio: a new design keeps the short link and is scan-tested; edits and folders work', async () => {
    const before = (await ada('GET', `/app-api/links/${link.slug}`)).data;
    const up = (await ada('PATCH', `/app-api/links/${link.slug}`, { body: { style: { fg: '#1d4ed8', bg: '#ffffff' }, title: 'Promo 2', folder: 'Summer', url: 'https://example.com/new' } })).data;
    assert.equal(up.shortUrl, before.shortUrl);
    assert.equal(up.style.fg, '#1d4ed8');
    assert.equal(up.qr.verified, true);
    assert.equal(up.folder, 'Summer');
    assert.equal(up.destination, 'https://example.com/new');
    const list = (await ada('GET', '/app-api/links?folder=Summer')).data;
    assert.equal(list.links.length, 1);
    assert.equal((await ada('GET', '/app-api/links?q=Promo')).data.links.length, 1);
    assert.equal((await s.call('GET', `/${link.slug}`, { headers: PHONE })).headers.get('location'), 'https://example.com/new');
  });

  console.log('\nExpiry');
  await test('after the grace period the plan drops to Free: codes keep working, but creating and editing are locked', async () => {
    await s.db.run('UPDATE owners SET plan_expires_at = ? WHERE id = ?', [Date.now() - 8 * 86400000, adaId]);
    const me = (await ada('GET', '/app-api/me')).data.plan;
    assert.equal(me.expired, true);
    assert.equal(me.code, 'free');
    assert.equal((await s.call('GET', `/${link.slug}`, { headers: PHONE })).status, 302); // printed codes still work
    assert.equal((await ada('POST', '/app-api/links', { body: { url: 'https://example.com/new-one' } })).status, 402);
    assert.equal((await ada('PATCH', `/app-api/links/${link.slug}`, { body: { url: 'https://example.com/other' } })).status, 402);
    assert.equal((await ada('PATCH', `/app-api/links/${link.slug}`, { body: { active: false } })).status, 200); // pausing is always allowed
    await s.db.run('UPDATE owners SET plan_expires_at = ? WHERE id = ?', [Date.now() - 3 * 86400000, adaId]);
    assert.equal((await ada('GET', '/app-api/me')).data.plan.expired, false); // inside the 7 day grace
  });

  console.log('\nAdmin');
  let admin;
  await test('an administrator sees the overview, customers and payments; ordinary users cannot', async () => {
    admin = s.client();
    await signup(admin, 'boss@example.com');
    await s.db.run("UPDATE users SET is_admin = 1 WHERE email = 'boss@example.com'");
    const o = (await admin('GET', '/app-api/admin/overview')).data;
    assert.ok(o.customers >= 3 && o.paying >= 0 && o.paymentsOn === true);
    assert.equal(o.revenue30[0].currency, 'NGN');
    const accounts = (await admin('GET', '/app-api/admin/accounts?q=ada2')).data.accounts;
    assert.equal(accounts.length, 1);
    assert.ok(!JSON.stringify(accounts).includes('password'));
    assert.equal((await ada('GET', '/app-api/admin/accounts')).status, 404);
  });
  await test('admin can approve a held payment once, change a plan, edit prices, block a code, and every action is logged', async () => {
    const held = await s.db.get("SELECT id FROM payments WHERE status = 'failed' OR status = 'pending' LIMIT 1");
    const a1 = (await admin('POST', `/app-api/admin/payments/${held.id}/approve`)).data.applied;
    const a2 = (await admin('POST', `/app-api/admin/payments/${held.id}/approve`)).data.applied;
    assert.equal(a1, true);
    assert.equal(a2, false);
    const uid = (await s.db.get("SELECT id FROM users WHERE email = 'ada2@example.com'")).id;
    assert.equal((await admin('PATCH', `/app-api/admin/accounts/${uid}`, { body: { plan: 'business', months: 2 } })).status, 200);
    assert.equal((await ada('GET', '/app-api/me')).data.plan.code, 'business');
    assert.equal((await admin('PATCH', '/app-api/admin/plans/starter', { body: { price_ngn_kobo: 400000, price_usd_cents: 600, max_dynamic_codes: 30 } })).status, 200);
    assert.equal((await admin('PATCH', '/app-api/admin/plans/starter', { body: { price_ngn_kobo: -1, price_usd_cents: 1, max_dynamic_codes: 1 } })).status, 400);
    const id = (await s.db.get('SELECT id FROM links WHERE slug = ?', [pageSlug])).id;
    await admin('PATCH', `/app-api/admin/links/${id}`, { body: { blocked: true } });
    assert.equal((await s.call('GET', `/${pageSlug}`, { headers: PHONE })).status, 410);
    assert.equal((await s.call('GET', `/p/${pageSlug}`)).status, 404);
    await admin('PATCH', `/app-api/admin/links/${id}`, { body: { blocked: false } });
    assert.equal((await s.call('GET', `/${pageSlug}`, { headers: PHONE })).status, 200);
    const log = (await admin('GET', '/app-api/admin/activity')).data.activity.map((a) => a.action);
    for (const a of ['payment_approved', 'plan_changed', 'plan_edited', 'link_blocked']) assert.ok(log.includes(a), a);
  });
  await test('suspending a customer switches off their codes; restoring brings them back', async () => {
    const uid = (await s.db.get("SELECT id FROM users WHERE email = 'ada2@example.com'")).id;
    await admin('PATCH', `/app-api/admin/accounts/${uid}`, { body: { active: false } });
    assert.equal((await s.call('GET', `/${link.slug}`, { headers: PHONE })).status, 410);
    assert.equal((await ada('GET', '/app-api/me')).status, 401);
    await admin('PATCH', `/app-api/admin/accounts/${uid}`, { body: { active: true } });
    await ada('POST', '/app-api/login', { body: { email: 'ada2@example.com', password: 'correct horse battery' } });
    assert.equal((await ada('GET', '/app-api/me')).status, 200);
    const self = (await s.db.get("SELECT id FROM users WHERE email = 'boss@example.com'")).id;
    assert.equal((await admin('PATCH', `/app-api/admin/accounts/${self}`, { body: { active: false } })).status, 400);
  });
  await test('password reset link works once and signs everyone out', async () => {
    const uid = (await s.db.get("SELECT id FROM users WHERE email = 'ada2@example.com'")).id;
    const url = (await admin('POST', `/app-api/admin/accounts/${uid}/reset-link`)).data.url;
    const token = url.split('#')[1];
    assert.equal((await s.client()('POST', '/app-api/reset', { body: { token, password: 'a brand new password' } })).status, 200);
    assert.equal((await s.client()('POST', '/app-api/reset', { body: { token, password: 'another one again' } })).data.error.code, 'reset_invalid');
    assert.equal((await ada('GET', '/app-api/me')).status, 401);
    assert.equal((await ada('POST', '/app-api/login', { body: { email: 'ada2@example.com', password: 'a brand new password' } })).status, 200);
  });

  console.log('\nDeveloper API');
  await test('API keys: Business plan can create them; they work on /api; Free accounts are refused', async () => {
    const k = (await ada('POST', '/app-api/keys')).data.key;
    assert.match(k, /^qrl_sk_/);
    const made = await fetch(s.url + '/api/links', { method: 'POST', headers: { Authorization: `Bearer ${k}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ url: 'https://example.com/via-api' }) });
    assert.equal(made.status, 201);
    assert.equal((await ada('GET', '/app-api/keys')).data.keys.length, 1);
    await s.db.run("UPDATE owners SET plan = 'free', plan_expires_at = NULL WHERE id = ?", [adaId]);
    const again = await fetch(s.url + '/api/links', { method: 'POST', headers: { Authorization: `Bearer ${k}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ url: 'https://example.com/via-api-2' }) });
    assert.equal(again.status, 402);
  });

  await s.close();
  await dropAll();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('Crashed:', e); process.exit(2); });
