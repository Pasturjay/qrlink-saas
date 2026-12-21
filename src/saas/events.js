/** Events, tickets and door check-in. Tables: sql/003_events.sql */
const express = require('express');
const crypto = require('crypto');
const QRCode = require('qrcode');
const { AppError, bad } = require('../errors');
const plans = require('./plans');
const pages = require('./pages');
const { text } = require('./page-content');
const { esc } = pages;
const { ticketPage, sendTicket } = require('./ticket');

const LIMITS = plans.EVENT_LIMITS;
const when = (e) => new Intl.DateTimeFormat('en-GB', { dateStyle: 'full', timeStyle: 'short', timeZone: e.tz }).format(Number(e.starts_at));
const missing = () => new AppError(404, 'not_found', 'Not found.', '');

function dashboardRoutes(r, { db }) {
  const owned = async (req) => (await db.get('SELECT * FROM events WHERE id = ? AND owner_id = ?', [Number(req.params.id) || 0, req.owner.id])) || Promise.reject(missing());
  r.get('/events', async (req, res) => res.json({ events: await db.all('SELECT * FROM events WHERE owner_id = ? ORDER BY starts_at DESC LIMIT 200', [req.owner.id]) }));
  r.post('/events', async (req, res) => {
    const b = req.body || {};
    const e = await plans.entitlements(db, req.owner.id);
    const [maxEvents, maxSeats] = LIMITS[e.code] || LIMITS.free;
    const title = text(b.title, 100), venue = text(b.venue, 160), start = Number(b.startsAt), capacity = Math.floor(Number(b.capacity));
    if (!title || !venue || !(start > 0)) throw bad('event_fields', 'Add a title, venue and start time.', '');
    if (!(capacity >= 1 && capacity <= maxSeats)) throw bad('capacity', `Capacity must be 1 to ${maxSeats} on your plan.`, '');
    const { n } = await db.get('SELECT COUNT(*) AS n FROM events WHERE owner_id = ? AND starts_at > ?', [req.owner.id, Date.now() - 86400000]);
    if (n >= maxEvents) throw plans.upgrade(`Your ${e.name} plan includes ${maxEvents} upcoming event(s).`);
    let tz = 'Africa/Lagos';
    try { tz = new Intl.DateTimeFormat('en', { timeZone: String(b.tz) }).resolvedOptions().timeZone; } catch { /* keep default */ }
    await db.run('INSERT INTO events (owner_id, slug, title, venue, description, starts_at, tz, capacity, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
      [req.owner.id, crypto.randomBytes(6).toString('hex'), title, venue, text(b.description, 2000), start, tz, capacity, Date.now()]);
    res.status(201).json({ ok: true });
  });
  r.get('/events/:id', async (req, res) => {
    const event = await owned(req);
    res.json({ event, tickets: await db.all('SELECT code, name, email, checked_in_at FROM tickets WHERE event_id = ? ORDER BY id DESC', [event.id]) });
  });
  r.patch('/events/:id', async (req, res) => {
    await db.run('UPDATE events SET closed = ? WHERE id = ?', [(req.body || {}).closed ? 1 : 0, (await owned(req)).id]);
    res.json({ ok: true });
  });
  r.put('/events/:id', async (req, res) => {
    const ev = await owned(req), b = req.body || {};
    const [, maxSeats] = LIMITS[(await plans.entitlements(db, req.owner.id)).code] || LIMITS.free;
    const title = text(b.title, 100), venue = text(b.venue, 160), start = Number(b.startsAt), capacity = Math.floor(Number(b.capacity));
    if (!title || !venue || !(start > 0)) throw bad('event_fields', 'Add a title, venue and start time.', '');
    if (!(capacity >= Math.max(1, ev.booked) && capacity <= Math.max(maxSeats, ev.capacity))) throw bad('capacity', `Capacity must be ${Math.max(1, ev.booked)} to ${maxSeats}.`, '');
    await db.run('UPDATE events SET title = ?, venue = ?, description = ?, starts_at = ?, capacity = ? WHERE id = ?', [title, venue, text(b.description, 2000), start, capacity, ev.id]);
    res.json({ ok: true });
  });
  r.delete('/events/:id', async (req, res) => {
    const ev = await owned(req);
    await db.run('DELETE FROM tickets WHERE event_id = ?', [ev.id]);
    await db.run('DELETE FROM events WHERE id = ?', [ev.id]);
    res.json({ ok: true });
  });
  r.get('/admin/totals', async (req, res) => {
    if (!req.user.isAdmin) throw missing();
    res.json(await db.get('SELECT (SELECT COUNT(*) FROM links) AS codes, (SELECT COUNT(*) FROM links WHERE active = 0) AS paused, (SELECT COALESCE(SUM(scan_count), 0) FROM links) AS scans, (SELECT COUNT(*) FROM events) AS events, (SELECT COUNT(*) FROM tickets) AS tickets, (SELECT COUNT(*) FROM plans WHERE price_ngn_kobo > 0 AND active = 1) AS paid'));
  });
  r.get('/admin/events', async (req, res) => {
    if (!req.user.isAdmin) throw missing();
    res.json({ events: await db.all('SELECT e.title, e.starts_at, e.booked, e.capacity, e.slug, o.name FROM events e JOIN owners o ON o.id = e.owner_id ORDER BY e.id DESC LIMIT 200') });
  });
  r.post('/events/:id/checkin', async (req, res) => {
    const event = await owned(req);
    const code = String((req.body || {}).code || '').trim().split(/[?#]/)[0].split('/').pop();
    const t = await db.get('SELECT * FROM tickets WHERE event_id = ? AND code = ?', [event.id, code]);
    if (!t) return res.json({ message: 'Not a ticket for this event.' });
    const { changes } = await db.run('UPDATE tickets SET checked_in_at = ? WHERE id = ? AND checked_in_at IS NULL', [Date.now(), t.id]);
    res.json({ message: changes ? `Checked in: ${t.name}` : `Already checked in: ${t.name}` });
  });
}

function mount(app, { db, cfg, html, gone, rateLimiter }) {
  const csp = "default-src 'none'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";
  const page = (res, title, body) => html(res, pages.doc({ title, cls: 'public', body: `<main class="narrow center-text">${body}</main>` }), csp);
  const find = (slug) => db.get('SELECT e.* FROM events e JOIN owners o ON o.id = e.owner_id WHERE e.slug = ? AND o.active = 1', [String(slug)]);
  const details = (e) => `<h1>${esc(e.title)}</h1><p>${esc(when(e))}<br><span class="muted">${esc(e.venue)}</span></p>`;

  app.get('/e/:slug', async (req, res) => {
    const e = await find(req.params.slug);
    if (!e) return gone(res, 404, 'Event not found', 'Check the link and try again.');
    const open = !e.closed && e.booked < e.capacity && Number(e.starts_at) + 86400000 > Date.now();
    page(res, e.title, `${details(e)}<p>${esc(e.description)}</p>${open ? `<form class="card" method="post" action="/e/${e.slug}">
<label>Name<input name="name" required maxlength="120"></label><label>Email<input name="email" type="email" required maxlength="190"></label>
<button class="btn wide">Get my ticket</button></form><p class="muted small">${e.capacity - e.booked} places left</p>` : '<p class="card">Booking is closed.</p>'}`);
  });
  app.post('/e/:slug', rateLimiter({ windowMs: 60_000, max: 5, keyFn: (req) => 'book:' + req.ip }), express.urlencoded({ extended: false, limit: '10kb' }), async (req, res) => {
    const e = await find(req.params.slug);
    const name = text(req.body.name, 120), email = text(req.body.email, 190).toLowerCase();
    if (!e || !name || !/^\S+@\S+\.\S+$/.test(email)) return gone(res, 400, 'Booking failed', 'Add your name and a valid email.');
    const code = crypto.randomBytes(12).toString('hex');
    try {
      const ok = await db.transaction(async (tx) => {
        const { changes } = await tx.run('UPDATE events SET booked = booked + 1 WHERE id = ? AND closed = 0 AND booked < capacity AND starts_at > ?', [e.id, Date.now() - 86400000]);
        if (changes) await tx.run('INSERT INTO tickets (event_id, code, name, email, created_at) VALUES (?,?,?,?,?)', [e.id, code, name, email, Date.now()]);
        return changes;
      });
      if (!ok) return gone(res, 409, 'Booking closed', 'No places are left.');
    } catch (err) {
      if (err.code !== 'ER_DUP_ENTRY') throw err;
      return gone(res, 409, 'Already booked', 'That email already has a ticket. Use the link you were given.');
    }
    await sendTicket({ to: email, name, title: e.title, when: when(e), venue: e.venue, url: `${cfg.baseUrl}/t/${code}` });
    res.redirect(303, `/t/${code}?new=1`);
  });
  app.get('/t/:code', async (req, res) => {
    const t = await db.get('SELECT t.name, t.email, t.code, t.checked_in_at, e.title, e.venue, e.starts_at, e.tz FROM tickets t JOIN events e ON e.id = t.event_id WHERE t.code = ?', [String(req.params.code)]);
    if (!t) return gone(res, 404, 'Ticket not found', 'Check the link and try again.');
    const img = await QRCode.toDataURL(`${cfg.baseUrl}/t/${t.code}`, { width: 520 });
    res.set('X-Robots-Tag', 'noindex');
    html(res, ticketPage(t, { url: `${cfg.baseUrl}/t/${t.code}`, img, when: when(t), fresh: req.query.new === '1' }), csp + "; script-src 'self'");
  });

  app.get('/t/:code/event.ics', async (req, res) => {
    const t = await db.get('SELECT e.title, e.venue, e.starts_at FROM tickets t JOIN events e ON e.id = t.event_id WHERE t.code = ?', [String(req.params.code)]);
    if (!t) return gone(res, 404, 'Ticket not found', 'Check the link and try again.');
    const at = (ms) => new Date(ms).toISOString().replace(/[-:]|\.\d{3}/g, '');
    const safe = (s) => s.replace(/[\\,;]/g, '\\$&').replace(/\r?\n/g, ' ');
    res.set('Content-Disposition', 'attachment; filename="event.ics"');
    res.type('text/calendar').send(['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//QRLink//EN', 'BEGIN:VEVENT', `UID:${req.params.code}`, `DTSTAMP:${at(Date.now())}`, `DTSTART:${at(Number(t.starts_at))}`, `DTEND:${at(Number(t.starts_at) + 7200000)}`, `SUMMARY:${safe(t.title)}`, `LOCATION:${safe(t.venue)}`, 'END:VEVENT', 'END:VCALENDAR'].join('\r\n'));
  });

  app.get('/pricing', async (req, res) => html(res, pages.pricing(cfg.brand, await db.all('SELECT * FROM plans WHERE active = 1 ORDER BY price_ngn_kobo'))));
  app.get('/support', (req, res) => html(res, pages.support(cfg.brand)));
}

module.exports = { mount, dashboardRoutes };
