/**
 * End-to-end tests. Starts real servers on random ports each with its own empty MariaDB database (see test-db.js) and drives them over HTTP.
 * The key assertion style: generate a QR code, then DECODE the image the way a phone would.
 *   npm test            (VERBOSE=1 for stack traces)
 */
const assert = require('node:assert/strict');
const sharp = require('sharp');
const QRCode = require('qrcode');
const { createApp } = require('../src/app');
const { loadConfig } = require('../src/config');
const { createOwner } = require('../src/db');
const { createAssistant } = require('../src/ai');
const { randomSlug, slugCandidates } = require('../src/slug');
const qr = require('../src/qr');
const { freshDb, dropAll } = require('./test-db');

const BASE = 'https://go.test.ng';
let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    failed++;
    console.log(`  ✗ ${name}\n      ${e && e.message ? e.message.split('\n').join('\n      ') : e}`);
    if (process.env.VERBOSE) console.log(e.stack);
  }
}
const section = (t) => console.log(`\n${t}`);

async function boot(env = {}, deps = {}) {
  const dbEnv = env.DB_NAME ? {} : await freshDb();
  const cfg = loadConfig({ ...dbEnv, BASE_URL: BASE, RATE_CREATE_PER_MIN: '100000', RATE_GENERAL_PER_MIN: '100000', RATE_AI_PER_MIN: '100000', ...env });
  const app = await createApp(cfg, deps);
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const url = `http://127.0.0.1:${server.address().port}`;
      const call = async (method, path, { body, key, headers = {}, raw } = {}) => {
        const h = { ...headers };
        if (body !== undefined && !raw) h['Content-Type'] = 'application/json';
        if (key) h.Authorization = `Bearer ${key}`;
        const res = await fetch(url + path, { method, headers: h, body: raw ? body : body !== undefined ? JSON.stringify(body) : undefined, redirect: 'manual' });
        const ct = res.headers.get('content-type') || '';
        let data = null;
        if (ct.includes('json')) data = await res.json();
        else if (ct.startsWith('image/png')) data = Buffer.from(await res.arrayBuffer());
        else data = await res.text();
        return { status: res.status, data, headers: res.headers };
      };
      resolve({ app, cfg, url, call, db: app.locals.db, close: async () => { await new Promise((r) => server.close(r)); await app.locals.db.close(); } });
    });
  });
}

const create = (s, body, key) => s.call('POST', '/api/links', { body, key });
const decodeImg = async (res) => qr.decodePng(res.data);

(async () => {
  const open = await boot();

  section('Creating codes that actually scan');
  let first;
  await test('creates a short link and the QR image decodes back to the short link', async () => {
    const r = await create(open, { url: 'https://example.com/menu' });
    assert.equal(r.status, 201);
    first = r.data;
    assert.match(first.slug, /^[a-z0-9]{6}$/);
    assert.equal(first.shortUrl, `${BASE}/${first.slug}`);
    assert.equal(first.qr.verified, true);
    const img = await open.call('GET', `/q/${first.slug}.png`);
    assert.equal(img.status, 200);
    const decoded = await decodeImg(img);
    assert.equal(decoded.toLowerCase(), first.shortUrl.toLowerCase());
  });
  await test('uses compact alphanumeric encoding and a small QR version', async () => {
    assert.match(first.qr.encoding, /^alphanumeric/);
    assert.ok(first.qr.version <= 3, `version ${first.qr.version} is larger than expected for a short link`);
  });
  await test('uppercase payload is never larger than the lowercase one (typical short links)', async () => {
    for (const u of [`${BASE}/k7m2xq`, 'https://go.mybrand.com.ng/joes-menu', 'http://localhost:3000/abc234']) {
      const up = QRCode.create(qr.buildPayload(u), { errorCorrectionLevel: 'M' }).version;
      const low = QRCode.create(u, { errorCorrectionLevel: 'M' }).version;
      assert.ok(up <= low, `${u}: upper v${up} > lower v${low}`);
    }
  });
  await test('SVG output is valid and sized on request', async () => {
    const r = await open.call('GET', `/q/${first.slug}.svg?size=300`);
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /image\/svg\+xml/);
    assert.match(r.data, /^<svg[^>]+viewBox="0 0 33 33"[^>]+width="300"/);
  });
  await test('PNG is always crisp: whole pixels per module, never below the minimum size', async () => {
    for (const size of [64, 200, 512, 1500]) {
      const r = await open.call('GET', `/q/${first.slug}.png?size=${size}`);
      const meta = await sharp(r.data).metadata();
      assert.equal(meta.width % 33, 0, `width ${meta.width} is not a multiple of 33 modules`);
      assert.ok(meta.width / 33 >= 6, 'fewer than 6 px per module');
      assert.equal(await decodeImg(r), qr.buildPayload(first.shortUrl));
    }
  });
  await test('fuzz: 25 random short links all scan, plain and branded', async () => {
    const cfg = loadConfig({ BASE_URL: BASE });
    for (let i = 0; i < 25; i++) {
      const shortUrl = `${BASE}/${randomSlug(6)}`;
      const style = i % 2 ? { fg: '#0a7d3b', bg: '#ffffff' } : {};
      const plan = await qr.planQr({ shortUrl, style }, cfg);
      const png = await qr.renderQr({ shortUrl, style: plan.style, size: 300, cfg });
      assert.equal(await qr.decodePng(png), qr.buildPayload(shortUrl), shortUrl);
    }
  });

  section('Colours and logos cannot break a code');
  await test('low-contrast colours are repaired and still scan', async () => {
    const r = await create(open, { url: 'https://example.com/pale', style: { fg: '#cccccc', bg: '#ffffff' } });
    assert.equal(r.status, 201);
    assert.ok(r.data.qr.contrast >= 5, `contrast ${r.data.qr.contrast}`);
    assert.ok(r.data.qr.adjustments.length > 0);
    assert.equal(await decodeImg(await open.call('GET', `/q/${r.data.slug}.png`)), qr.buildPayload(r.data.shortUrl));
  });
  await test('light-on-dark (inverted) colours are flipped to dark-on-light', async () => {
    const r = await create(open, { url: 'https://example.com/inverted', style: { fg: '#ffffff', bg: '#0a2a5c' } });
    assert.equal(r.status, 201);
    assert.ok(r.data.qr.adjustments.some((a) => /swapped/.test(a)));
    assert.equal(await decodeImg(await open.call('GET', `/q/${r.data.slug}.png`)), qr.buildPayload(r.data.shortUrl));
  });
  await test('invalid colour is rejected with a clear message', async () => {
    const r = await create(open, { url: 'https://example.com/badcolour', style: { fg: 'green', bg: '#fff' } });
    assert.equal(r.status, 400);
    assert.equal(r.data.error.code, 'color_invalid');
  });
  await test('a logo forces maximum error correction and the code still scans', async () => {
    const logo = await sharp({ create: { width: 200, height: 200, channels: 4, background: { r: 220, g: 40, b: 40, alpha: 1 } } }).png().toBuffer();
    const r = await create(open, { url: 'https://example.com/with-logo', style: { fg: '#0a2a5c' }, logo: `data:image/png;base64,${logo.toString('base64')}` });
    assert.equal(r.status, 201);
    assert.equal(r.data.qr.hasLogo, true);
    assert.equal(r.data.qr.errorCorrection, 'H');
    const png = await open.call('GET', `/q/${r.data.slug}.png`);
    assert.equal(await decodeImg(png), qr.buildPayload(r.data.shortUrl));
    const svg = await open.call('GET', `/q/${r.data.slug}.svg`);
    assert.match(svg.data, /<image /);
  });
  await test('bad logos are rejected (SVG, garbage, oversized)', async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64');
    for (const logo of [`data:image/svg+xml;base64,${svg}`, 'hello', 'data:image/png;base64,AAAA']) {
      const r = await create(open, { url: 'https://example.com/badlogo', logo });
      assert.equal(r.status, 400, logo.slice(0, 30));
      assert.equal(r.data.error.code, 'logo_invalid');
    }
    const big = Buffer.alloc(500 * 1024, 1).toString('base64');
    const r = await create(open, { url: 'https://example.com/biglogo', logo: `data:image/png;base64,${big}` });
    assert.equal(r.status, 400);
  });

  section('No repetition');
  await test('same destination typed different ways returns the same code', async () => {
    const variants = ['example.org/a', 'https://EXAMPLE.org/a', 'https://example.org:443/a', '  https://example.org/a  ', '//example.org/a'];
    const slugs = new Set();
    for (const v of variants) slugs.add((await create(open, { url: v })).data.slug);
    assert.equal(slugs.size, 1, [...slugs].join(','));
  });
  await test('repeat request returns 200, existing:true and a friendly notice', async () => {
    const r = await create(open, { url: 'https://example.com/menu' });
    assert.equal(r.status, 200);
    assert.equal(r.data.existing, true);
    assert.equal(r.data.slug, first.slug);
    assert.match(r.data.notice, /already have a code/);
  });
  await test('a different label gives a separate, separately tracked code; label case is ignored', async () => {
    const a = (await create(open, { url: 'https://example.com/menu', label: 'Table 4' })).data;
    const b = (await create(open, { url: 'https://example.com/menu', label: 'table 4' })).data;
    const c = (await create(open, { url: 'https://example.com/menu', label: 'table 5' })).data;
    assert.notEqual(a.slug, first.slug);
    assert.equal(a.slug, b.slug);
    assert.notEqual(a.slug, c.slug);
  });
  await test('40 simultaneous identical requests create exactly one link', async () => {
    const url = 'https://example.com/race';
    const rs = await Promise.all(Array.from({ length: 40 }, () => create(open, { url })));
    assert.equal(new Set(rs.map((r) => r.data.slug)).size, 1);
    assert.equal(rs.filter((r) => r.status === 201).length, 1);
    const n = (await open.db.get('SELECT COUNT(*) AS n FROM links WHERE dest_url = ?', [url])).n;
    assert.equal(n, 1);
  });
  await test('slugs stay unique even when the namespace is nearly full (forced collisions)', async () => {
    const tiny = await boot({ SLUG_LENGTH: '1' });
    const slugs = new Set();
    for (let i = 0; i < 80; i++) {
      const r = await create(tiny, { url: `https://example.com/p${i}` });
      assert.equal(r.status, 201, JSON.stringify(r.data));
      assert.ok(!slugs.has(r.data.slug), `duplicate slug ${r.data.slug}`);
      slugs.add(r.data.slug);
    }
    assert.ok([...slugs].some((s) => s.length > 1), 'slug length never grew');
    await tiny.close();
  });
  await test('generated slugs never contain look-alike characters, reserved words or profanity', async () => {
    const it = slugCandidates(4);
    for (let i = 0; i < 20000; i++) {
      const s = it.next().value;
      assert.match(s, /^[abcdefghjkmnpqrstuvwxyz23456789]+$/);
      assert.ok(!/fuck|shit|cunt|porn|sex|nazi/.test(s));
    }
  });

  section('Bad input is refused with a way to fix it');
  await test('dangerous, private or malformed destinations are rejected', async () => {
    const cases = [
      'javascript:alert(1)', 'data:text/html,hi', 'ftp://example.com/file', 'mailto:a@b.com', 'http://localhost:3000',
      'http://127.0.0.1/admin', 'http://192.168.1.5/router', 'http://10.0.0.1', 'http://169.254.169.254/latest', 'https://user:pass@evil.com',
      'notadomain', '', '   ', 'https://exa mple.com', `https://${'a'.repeat(2100)}.com`, `${BASE}/${first.slug}`, 'http://[::1]/x', 'https://shop.local/x',
    ];
    for (const url of cases) {
      const r = await create(open, { url });
      assert.equal(r.status, 400, `accepted: ${url.slice(0, 60)}`);
      assert.ok(r.data.error.code && r.data.error.message, url.slice(0, 40));
      assert.ok(r.data.error.hint !== undefined);
    }
    const missing = await create(open, {});
    assert.equal(missing.data.error.code, 'url_required');
  });
  await test('shortener and IP-address destinations are allowed but warned about', async () => {
    const r = await create(open, { url: 'https://bit.ly/abc' });
    assert.equal(r.status, 201);
    assert.ok(r.data.warnings.some((w) => /shortened/.test(w)));
    const ip = await create(open, { url: 'http://8.8.8.8/x' });
    assert.ok(ip.data.warnings.some((w) => /IP address/.test(w)));
  });
  await test('WhatsApp links complete local Nigerian numbers', async () => {
    const r = await create(open, { type: 'whatsapp', phone: '0801 234 5678', message: 'Hi there' });
    assert.equal(r.status, 201);
    assert.equal(r.data.destination, 'https://wa.me/2348012345678?text=Hi%20there');
    const intl = await create(open, { type: 'whatsapp', phone: '+44 7700 900123' });
    assert.equal(intl.data.destination, 'https://wa.me/447700900123');
    const bad = await create(open, { type: 'whatsapp', phone: '12' });
    assert.equal(bad.data.error.code, 'phone_invalid');
  });
  await test('custom names: accepted, lowercased, then protected from clashes, reserved words and profanity', async () => {
    const ok = await create(open, { url: 'https://example.com/joes', alias: 'JOES-Cafe' });
    assert.equal(ok.status, 201);
    assert.equal(ok.data.slug, 'joes-cafe');
    const clash = await create(open, { url: 'https://example.com/joes2', alias: 'joes-cafe' });
    assert.equal(clash.status, 409);
    assert.equal(clash.data.error.code, 'alias_taken');
    assert.match(clash.data.error.hint, /Try one of: joes-cafe-/);
    for (const [alias, code] of [['Bad_Name!', 'alias_chars'], ['a', 'alias_length'], ['api', 'alias_reserved'], ['shit-shop', 'alias_blocked'], ['a--b', 'alias_chars']]) {
      const r = await create(open, { url: `https://example.com/${alias}`, alias });
      assert.equal(r.status, 400, alias);
      assert.equal(r.data.error.code, code, alias);
    }
  });
  await test('a custom name on a code you already have is explained, not silently applied', async () => {
    const r = await create(open, { url: 'https://example.com/joes', alias: 'something-else' });
    assert.equal(r.status, 200);
    assert.equal(r.data.slug, 'joes-cafe');
    assert.match(r.data.notice, /not applied/);
  });
  await test('malformed JSON, oversized bodies and unknown endpoints return tidy errors', async () => {
    const bad = await open.call('POST', '/api/links', { body: '{nope', raw: true, headers: { 'Content-Type': 'application/json' } });
    assert.equal(bad.status, 400);
    assert.equal(bad.data.error.code, 'bad_json');
    const huge = await open.call('POST', '/api/links', { body: JSON.stringify({ url: 'https://x.com', logo: 'a'.repeat(800 * 1024) }), raw: true, headers: { 'Content-Type': 'application/json' } });
    assert.equal(huge.status, 413);
    const nf = await open.call('GET', '/api/nothing');
    assert.equal(nf.status, 404);
    assert.equal(nf.data.error.code, 'not_found');
  });

  section('Scanning, redirects and analytics (locked server with real keys)');
  const locked = await boot({ REQUIRE_API_KEY: 'true', ADMIN_TOKEN: 'admin-secret' });
  const joe = await createOwner(locked.db, { name: "Joe's Bakery", monthlyLimit: 5, origins: 'https://shop.joes.ng' });
  const ann = await createOwner(locked.db, { name: 'Ann Salon', monthlyLimit: 0 });
  const PHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1';
  let link;

  await test('API key is required, invalid keys are refused', async () => {
    assert.equal((await create(locked, { url: 'https://example.com' })).data.error.code, 'api_key_required');
    assert.equal((await create(locked, { url: 'https://example.com' }, 'qrl_sk_wrong')).data.error.code, 'api_key_invalid');
  });
  await test('redirect sends scanners to the destination (302, never cached)', async () => {
    link = (await create(locked, { url: 'https://example.com/promo?utm_source=qr&x=1#top', title: 'Promo' }, joe.secretKey)).data;
    assert.equal(link.destination, 'https://example.com/promo?utm_source=qr&x=1#top');
    const r = await locked.call('GET', `/${link.slug}`, { headers: { 'User-Agent': PHONE } });
    assert.equal(r.status, 302);
    assert.equal(r.headers.get('location'), link.destination);
    assert.match(r.headers.get('cache-control'), /no-store/);
  });
  await test('slug lookup ignores case (needed for the uppercase QR payload)', async () => {
    const r = await locked.call('GET', `/${link.slug.toUpperCase()}`, { headers: { 'User-Agent': PHONE } });
    assert.equal(r.status, 302);
  });
  await test('real phones are counted; bots, previews and HEAD requests are not', async () => {
    const before = (await locked.call('GET', `/api/links/${link.slug}`, { key: joe.secretKey })).data.scans;
    for (const ua of ['Googlebot/2.1', 'facebookexternalhit/1.1', 'WhatsApp/2.23', 'curl/8.0', 'Slackbot-LinkExpanding']) {
      await locked.call('GET', `/${link.slug}`, { headers: { 'User-Agent': ua } });
    }
    await locked.call('HEAD', `/${link.slug}`, { headers: { 'User-Agent': PHONE } });
    assert.equal((await locked.call('GET', `/api/links/${link.slug}`, { key: joe.secretKey })).data.scans, before);
    await locked.call('GET', `/${link.slug}`, { headers: { 'User-Agent': PHONE } });
    assert.equal((await locked.call('GET', `/api/links/${link.slug}`, { key: joe.secretKey })).data.scans, before + 1);
  });
  await test('stats report totals, 14-day series and device split', async () => {
    const s = (await locked.call('GET', `/api/links/${link.slug}/stats`, { key: joe.secretKey })).data;
    assert.ok(s.totalScans >= 2);
    assert.equal(s.last14Days.length, 14);
    assert.ok(s.devices.ios >= 2);
    assert.equal(s.last14Days.reduce((a, d) => a + d.scans, 0), s.totalScans);
  });
  await test('changing the destination never changes the printed QR', async () => {
    const payload = qr.buildPayload(link.shortUrl);
    assert.equal(await decodeImg(await locked.call('GET', `/q/${link.slug}.png?size=410`)), payload);
    const up = await locked.call('PATCH', `/api/links/${link.slug}`, { key: joe.secretKey, body: { url: 'https://example.com/new-promo' } });
    assert.equal(up.status, 200);
    assert.equal(up.data.destination, 'https://example.com/new-promo');
    assert.equal(up.data.shortUrl, link.shortUrl);
    const r = await locked.call('GET', `/${link.slug}`, { headers: { 'User-Agent': PHONE } });
    assert.equal(r.headers.get('location'), 'https://example.com/new-promo');
    // a size never requested before is rendered fresh after the edit: it must still carry the same short link
    assert.equal(await decodeImg(await locked.call('GET', `/q/${link.slug}.png?size=470`)), payload);
  });
  await test('pausing shows a friendly "no longer active" page; resuming restores it', async () => {
    await locked.call('DELETE', `/api/links/${link.slug}`, { key: joe.secretKey });
    const gone = await locked.call('GET', `/${link.slug}`, { headers: { 'User-Agent': PHONE } });
    assert.equal(gone.status, 410);
    assert.match(gone.data, /no longer active/);
    await locked.call('PATCH', `/api/links/${link.slug}`, { key: joe.secretKey, body: { active: true } });
    assert.equal((await locked.call('GET', `/${link.slug}`, { headers: { 'User-Agent': PHONE } })).status, 302);
  });
  await test('re-creating a paused code reactivates it instead of duplicating it', async () => {
    await locked.call('PATCH', `/api/links/${link.slug}`, { key: joe.secretKey, body: { active: false } });
    const r = await create(locked, { url: 'https://example.com/new-promo' }, joe.secretKey);
    assert.equal(r.data.slug, link.slug);
    assert.equal(r.data.active, true);
  });
  await test('unknown codes get a friendly 404 page', async () => {
    const r = await locked.call('GET', '/zzzzzz', { headers: { Accept: 'text/html' } });
    assert.equal(r.status, 404);
    assert.match(r.data, /Code not found/);
  });
  await test('editing a code to a destination you already have is blocked', async () => {
    const other = (await create(locked, { url: 'https://example.com/other' }, joe.secretKey)).data;
    const r = await locked.call('PATCH', `/api/links/${other.slug}`, { key: joe.secretKey, body: { url: 'https://example.com/new-promo' } });
    assert.equal(r.status, 409);
    assert.equal(r.data.error.code, 'duplicate_destination');
  });

  section('Accounts, keys, quotas, rate limits');
  await test("one customer cannot see or change another customer's codes", async () => {
    assert.equal((await locked.call('GET', `/api/links/${link.slug}`, { key: ann.secretKey })).status, 404);
    assert.equal((await locked.call('PATCH', `/api/links/${link.slug}`, { key: ann.secretKey, body: { active: false } })).status, 404);
    assert.equal((await locked.call('GET', `/api/links/${link.slug}/stats`, { key: ann.secretKey })).status, 404);
    const list = (await locked.call('GET', '/api/links', { key: ann.secretKey })).data;
    assert.equal(list.links.length, 0);
  });
  await test('the same URL for two customers gives each their own code', async () => {
    const a = (await create(locked, { url: 'https://example.com/shared' }, joe.secretKey)).data;
    const b = (await create(locked, { url: 'https://example.com/shared' }, ann.secretKey)).data;
    assert.notEqual(a.slug, b.slug);
  });
  await test('listing paginates with a cursor', async () => {
    const p1 = (await locked.call('GET', '/api/links?limit=2', { key: joe.secretKey })).data;
    assert.equal(p1.links.length, 2);
    assert.ok(p1.nextCursor);
    const p2 = (await locked.call('GET', `/api/links?limit=2&cursor=${p1.nextCursor}`, { key: joe.secretKey })).data;
    assert.ok(p2.links.length >= 1);
    assert.ok(!p2.links.some((l) => p1.links.some((m) => m.slug === l.slug)));
  });
  await test('publishable keys: only work from allowed sites, can create but not manage', async () => {
    const good = await locked.call('POST', '/api/links', { key: joe.publishableKey, headers: { Origin: 'https://shop.joes.ng' }, body: { url: 'https://example.com/pk-ok' } });
    assert.equal(good.status, 201);
    const wrong = await locked.call('POST', '/api/links', { key: joe.publishableKey, headers: { Origin: 'https://evil.example' }, body: { url: 'https://example.com/pk-evil' } });
    assert.equal(wrong.status, 403);
    assert.equal(wrong.data.error.code, 'origin_not_allowed');
    const none = await locked.call('POST', '/api/links', { key: joe.publishableKey, body: { url: 'https://example.com/pk-none' } });
    assert.equal(none.status, 403);
    const manage = await locked.call('GET', '/api/links', { key: joe.publishableKey, headers: { Origin: 'https://shop.joes.ng' } });
    assert.equal(manage.status, 403);
    assert.equal(manage.data.error.code, 'secret_key_required');
    assert.equal((await locked.call('OPTIONS', '/api/links', { headers: { Origin: 'https://shop.joes.ng' } })).status, 204);
  });
  await test('monthly quota blocks new codes but never blocks re-fetching an existing one', async () => {
    const used = (await locked.call('GET', '/api/me', { key: joe.secretKey })).data.usage;
    for (let i = used.used; i < 5; i++) assert.equal((await create(locked, { url: `https://example.com/q${i}` }, joe.secretKey)).status, 201);
    const over = await create(locked, { url: 'https://example.com/one-too-many' }, joe.secretKey);
    assert.equal(over.status, 429);
    assert.equal(over.data.error.code, 'quota_exceeded');
    assert.equal((await create(locked, { url: 'https://example.com/other' }, joe.secretKey)).status, 200);
    assert.equal((await create(locked, { url: 'https://example.com/ann-many' }, ann.secretKey)).status, 201); // unlimited plan
  });
  await test('rate limiting kicks in with Retry-After', async () => {
    const limited = await boot({ RATE_CREATE_PER_MIN: '3' });
    const out = [];
    for (let i = 0; i < 5; i++) out.push(await create(limited, { url: `https://example.com/r${i}` }));
    assert.deepEqual(out.map((r) => r.status), [201, 201, 201, 429, 429]);
    assert.equal(out[3].data.error.code, 'rate_limited');
    assert.ok(Number(out[3].headers.get('retry-after')) > 0);
    await limited.close();
  });
  await test('guests cannot list, edit or read stats in open mode', async () => {
    for (const [m, p] of [['GET', '/api/links'], ['GET', `/api/links/${first.slug}`], ['PATCH', `/api/links/${first.slug}`], ['GET', `/api/links/${first.slug}/stats`], ['DELETE', `/api/links/${first.slug}`]]) {
      const r = await open.call(m, p, { body: m === 'PATCH' ? { active: false } : undefined });
      assert.equal(r.status, 403, `${m} ${p}`);
    }
  });
  await test('admin API onboards customers and is protected', async () => {
    assert.equal((await locked.call('POST', '/admin/owners', { body: { name: 'X' } })).status, 403);
    assert.equal((await locked.call('POST', '/admin/owners', { body: { name: 'X' }, headers: { 'x-admin-token': 'nope' } })).status, 403);
    const r = await locked.call('POST', '/admin/owners', { body: { name: 'Carl Tailor', monthlyLimit: 10, origins: ['https://carl.ng'] }, headers: { 'x-admin-token': 'admin-secret' } });
    assert.equal(r.status, 201);
    assert.match(r.data.secretKey, /^qrl_sk_/);
    assert.match(r.data.publishableKey, /^qrl_pk_/);
    assert.equal((await create(locked, { url: 'https://example.com/carl' }, r.data.secretKey)).status, 201);
    const list = (await locked.call('GET', '/admin/owners', { headers: { 'x-admin-token': 'admin-secret' } })).data.owners;
    assert.ok(list.some((o) => o.name === 'Carl Tailor' && o.totalLinks === 1));
    await locked.call('PATCH', `/admin/owners/${r.data.ownerId}`, { body: { active: false }, headers: { 'x-admin-token': 'admin-secret' } });
    assert.equal((await create(locked, { url: 'https://example.com/carl2' }, r.data.secretKey)).status, 401); // suspended
    const off = await open.call('POST', '/admin/owners', { body: { name: 'Y' }, headers: { 'x-admin-token': 'x' } });
    assert.equal(off.data.error.code, 'admin_disabled');
  });

  section('AI assistant (never on the critical path)');
  const cfgAi = loadConfig({ BASE_URL: BASE });
  const fake = (impl) => ({ messages: { create: impl } });
  const reply = (obj) => async () => ({ content: [{ type: 'text', text: typeof obj === 'string' ? obj : JSON.stringify(obj) }] });
  const assist = async (client, goal = 'Menu for the tables in my restaurant, green brand') => {
    const s = await boot({}, { ai: createAssistant(cfgAi, { client }) });
    const r = await s.call('POST', '/api/assist', { body: { goal, url: 'https://sunnycafe.ng/menu' } });
    await s.close();
    return r;
  };
  await test('valid model output is used, then repaired by the same guards as user input', async () => {
    const r = await assist(fake(reply('Sure! ```json\n' + JSON.stringify({
      title: 'Sunny Cafe Menu', cta: 'Scan to view our menu', slugs: ['sunny-menu', 'api', 'Bad Slug!', 'sunny-cafe', 'sunny-eats'],
      medium: 'table_tent', fg: '#99ee99', bg: '#ffffff', tip: 'Place it at eye level.',
    }) + '\n```')));
    assert.equal(r.status, 200);
    assert.equal(r.data.source, 'ai');
    assert.deepEqual(r.data.slugs.slice(0, 3), ['sunny-menu', 'sunny-cafe', 'sunny-eats']);
    assert.equal(r.data.medium, 'table_tent');
    const c = qr.contrastRatio(qr.parseHex(r.data.style.fg), qr.parseHex(r.data.style.bg));
    assert.ok(c >= 5, `pale green was not darkened (contrast ${c})`);
  });
  await test('garbage reply, thrown error and missing key all fall back to rules', async () => {
    for (const client of [fake(reply('I cannot help with that.')), fake(async () => { throw new Error('timeout'); }), null]) {
      const r = await assist(client);
      assert.equal(r.status, 200);
      assert.equal(r.data.source, 'rules');
      assert.equal(r.data.slugs.length, 3);
      assert.equal(r.data.cta, 'Scan to view our menu');
      assert.equal(r.data.medium, 'table_tent');
    }
  });
  await test('hostile model output (bad medium, HTML, huge strings, bad colours) is neutralised', async () => {
    const r = await assist(fake(reply({
      title: '<script>alert(1)</script>' + 'x'.repeat(500), cta: 'y'.repeat(300), slugs: 'not-an-array', medium: 'drop table',
      fg: 'javascript:1', bg: 'red', tip: '<img src=x onerror=alert(1)>',
    })));
    assert.equal(r.status, 200);
    assert.ok(r.data.title.length <= 60 && !/[<>]/.test(r.data.title));
    assert.ok(r.data.cta.length <= 40);
    assert.ok(!/[<>]/.test(r.data.tip));
    assert.equal(r.data.slugs.length, 3);
    assert.match(r.data.style.fg, /^#[0-9a-f]{6}$/);
  });
  await test('suggested names are always free right now', async () => {
    await create(open, { url: 'https://example.com/taken', alias: 'sunny-menu' });
    const s = await boot({}, { ai: createAssistant(cfgAi, { client: fake(reply({ slugs: ['sunny-menu', 'sunny-cafe', 'sunny-eats'] })) }) });
    await s.call('POST', '/api/links', { body: { url: 'https://example.com/x', alias: 'sunny-menu' } });
    const r = await s.call('POST', '/api/assist', { body: { goal: 'sunny cafe menu' } });
    assert.ok(!r.data.slugs.includes('sunny-menu'));
    assert.equal(r.data.slugs.length, 3);
    await s.close();
  });
  await test('the assistant needs a goal', async () => {
    const r = await open.call('POST', '/api/assist', { body: { goal: 'a' } });
    assert.equal(r.status, 400);
    assert.equal(r.data.error.code, 'goal_required');
  });

  section('Web UI and embedding');
  await test('UI page, script and styles are served with a strict content policy', async () => {
    const page = await open.call('GET', '/');
    assert.equal(page.status, 200);
    assert.match(page.data, /QRLink/);
    assert.match(page.headers.get('content-security-policy'), /script-src 'self'/);
    assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'self'/);
    for (const f of ['/app.js', '/app.css', '/embed.js', '/favicon.svg']) assert.equal((await open.call('GET', f)).status, 200, f);
  });
  await test('embed page can be framed by anyone in open mode, nowhere without a key in locked mode', async () => {
    assert.match((await open.call('GET', '/embed')).headers.get('content-security-policy'), /frame-ancestors \*/);
    assert.match((await locked.call('GET', '/embed')).headers.get('content-security-policy'), /frame-ancestors 'none'/);
  });
  await test("embed with a publishable key may only be framed by that key's sites", async () => {
    const csp = (await locked.call('GET', `/embed?key=${joe.publishableKey}`)).headers.get('content-security-policy');
    assert.match(csp, /frame-ancestors https:\/\/shop\.joes\.ng(;|$)/);
    assert.match((await locked.call('GET', '/embed?key=qrl_pk_bogus')).headers.get('content-security-policy'), /frame-ancestors 'none'/);
    assert.match((await locked.call('GET', `/embed?key=${joe.secretKey}`)).headers.get('content-security-policy'), /frame-ancestors 'none'/);
  });
  await test('reserved paths are never treated as short links', async () => {
    assert.equal((await open.call('GET', '/health')).status, 200);
    assert.equal((await open.call('GET', '/robots.txt')).status, 200);
    assert.equal((await open.call('GET', '/q/nothing.png')).status, 404);
  });

  section('MariaDB + Vercel entry point (the path that runs in production)');
  const http = require('node:http');
  const PHONE_UA = { 'User-Agent': 'Mozilla/5.0 (iPhone) Mobile' };

  await test('on Vercel with no database set, explains the fix, then works once the settings are added', async () => {
    const saved = { ...process.env };
    Object.assign(process.env, { VERCEL: '1', VERCEL_PROJECT_PRODUCTION_URL: 'qrlink-khaki.vercel.app', ADMIN_TOKEN: 'adm', REQUIRE_API_KEY: 'false' });
    for (const k of ['DB_HOST', 'DB_NAME', 'DB_USER', 'BASE_URL']) delete process.env[k];
    const handler = require('../index.js');
    const srv = await new Promise((r) => { const s2 = http.createServer(handler); s2.listen(0, '127.0.0.1', () => r(s2)); });
    const url = `http://127.0.0.1:${srv.address().port}`;
    try {
      const page = await fetch(url + '/', { headers: { Accept: 'text/html' } });
      assert.equal(page.status, 503);
      assert.match(await page.text(), /DB_HOST, DB_PORT, DB_NAME/);

      // database reachable but the tables were never imported: say so
      Object.assign(process.env, await freshDb({ tables: false }));
      const empty = await fetch(url + '/api/me', { headers: { Accept: 'application/json' } });
      assert.equal((await empty.json()).error.code, 'db_tables_missing');

      Object.assign(process.env, await freshDb());
      const health = await fetch(url + '/health');
      assert.deepEqual(await health.json(), { ok: true, database: 'mariadb', encrypted: false });
      const made = await fetch(url + '/api/links', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: 'https://example.com/live' }) });
      assert.equal(made.status, 201);
      const link = await made.json();
      assert.equal(link.shortUrl, `https://qrlink-khaki.vercel.app/${link.slug}`);
      const hop = await fetch(`${url}/${link.slug}`, { redirect: 'manual', headers: PHONE_UA });
      assert.equal(hop.status, 302);
      const adm = await fetch(url + '/admin/owners', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-admin-token': 'adm' }, body: JSON.stringify({ name: 'Hosted Customer', monthlyLimit: 3 }) });
      assert.equal(adm.status, 201);
    } finally {
      srv.closeAllConnections();
      await new Promise((r) => srv.close(r));
      for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
      Object.assign(process.env, saved);
    }
  });
  await test('two instances sharing one database never create duplicates; data survives a restart', async () => {
    const env = await freshDb();
    const a = await boot(env);
    const b = await boot(env);
    const same = { url: 'https://example.com/two-instances' };
    const rs = await Promise.all(Array.from({ length: 30 }, (_, i) => create(i % 2 ? a : b, same)));
    assert.ok(rs.every((r) => r.status === 200 || r.status === 201), JSON.stringify(rs.map((r) => r.status)));
    assert.equal(new Set(rs.map((r) => r.data.slug)).size, 1);
    assert.equal((await a.db.get('SELECT COUNT(*) AS n FROM links WHERE dest_url = ?', [same.url])).n, 1);
    await a.close();
    await b.close();
    const fresh = await boot(env);
    assert.equal((await fresh.call('GET', `/${rs[0].data.slug}`, { headers: PHONE_UA })).status, 302);
    await fresh.close();
  });
  await test('100 simultaneous scans of one code are all redirected and all counted', async () => {
    const s = await boot();
    const made = (await create(s, { url: 'https://example.com/busy' })).data;
    const rs = await Promise.all(Array.from({ length: 100 }, () => s.call('GET', `/${made.slug}`, { headers: PHONE_UA })));
    assert.ok(rs.every((r) => r.status === 302));
    assert.equal((await s.db.get('SELECT scan_count AS n FROM links WHERE slug = ?', [made.slug])).n, 100);
    assert.equal((await s.db.get('SELECT COUNT(*) AS n FROM scans')).n, 100);
    await s.close();
  });
  await test('non-English text is stored correctly and odd addresses are a clean 404', async () => {
    const s = await boot({ REQUIRE_API_KEY: 'true' });
    const k = (await createOwner(s.db, { name: 'Ẹ̀kọ́ Café 🍲' })).secretKey;
    const made = (await create(s, { url: 'https://example.com/u', title: 'Oúnjẹ 🍛', label: 'tábìlì' }, k)).data;
    assert.equal(made.title, 'Oúnjẹ 🍛');
    assert.equal(made.label, 'tábìlì');
    assert.equal((await s.call('GET', `/api/links/${encodeURIComponent('café')}`, { key: k })).status, 404);
    await s.close();
  });
  await test('a wrong database password fails at startup', async () => {
    await assert.rejects(boot({ ...(await freshDb()), DB_PASSWORD: 'wrong' }), /Access denied/);
  });

  await open.close();
  await locked.close();
  await dropAll();

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  console.error('Test runner crashed:', e);
  process.exit(2);
});
