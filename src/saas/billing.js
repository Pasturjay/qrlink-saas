/**
 * Bachs payments (https://docs.bachs.io). Each purchase buys one month or one year of a plan.
 * Bachs' automatic subscriptions are USD-card only at the time of writing, so renewals are manual.
 * A plan is switched on ONLY by a webhook with a valid signature (or by an administrator), never by the
 * customer's browser returning from checkout.
 */
const crypto = require('crypto');
const { AppError, bad } = require('../errors');

const TOLERANCE_S = 300;

function verifySignature(raw, headers, secret, now = Date.now()) {
  if (!secret) return false;
  let t = headers['x-bachs-timestamp'];
  let sigs = [headers['x-bachs-signature']];
  const v2 = headers['x-bachs-signature-v2'];
  if (v2) {
    const parts = String(v2).split(',').map((p) => p.trim().split('='));
    t = (parts.find((p) => p[0] === 't') || [])[1];
    sigs = parts.filter((p) => p[0] === 'v1').map((p) => p[1]);
  }
  if (!/^\d+$/.test(t || '') || Math.abs(now / 1000 - Number(t)) > TOLERANCE_S) return false;
  const want = crypto.createHmac('sha256', secret).update(`${t}.`).update(raw).digest();
  return sigs.some((s) => /^[0-9a-f]{64}$/i.test(s || '') && crypto.timingSafeEqual(Buffer.from(s, 'hex'), want));
}

function addPeriod(from, interval) {
  const d = new Date(from);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + (interval === 'year' ? 12 : 1));
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d.getTime();
}

/** Yearly price = 10 months (two months free). */
const priceMinor = (plan, currency, interval) => (currency === 'NGN' ? plan.price_ngn_kobo : plan.price_usd_cents) * (interval === 'year' ? 10 : 1);

function createBilling({ db, cfg, fetchImpl = fetch }) {
  const enabled = Boolean(cfg.bachs.secretKey);

  async function checkout(owner, user, { plan: code, interval = 'month', currency = 'NGN' }) {
    if (!enabled) throw new AppError(503, 'payments_off', 'Online payment is not switched on yet.', 'Please contact us to upgrade.');
    if (!['month', 'year'].includes(interval) || !['NGN', 'USD'].includes(currency)) throw bad('billing_invalid', 'Choose monthly or yearly, in NGN or USD.', '');
    const plan = await db.get('SELECT * FROM plans WHERE code = ? AND active = 1', [String(code)]);
    const amount = plan ? priceMinor(plan, currency, interval) : 0;
    if (!amount) throw bad('plan_invalid', 'That plan cannot be bought.', '');
    const reference = `qrl-${owner.id}-${crypto.randomBytes(10).toString('hex')}`;
    await db.run(
      `INSERT INTO payments (owner_id, provider, reference, amount_minor, currency, status, created_at, plan_code, billing_interval)
       VALUES (?, 'bachs', ?, ?, ?, 'pending', ?, ?, ?)`, [owner.id, reference, amount, currency, Date.now(), plan.code, interval]);
    let data;
    try {
      const res = await fetchImpl(`${cfg.bachs.baseUrl}/v1/checkout-sessions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${cfg.bachs.secretKey}`, 'Content-Type': 'application/json', 'Idempotency-Key': reference },
        body: JSON.stringify({
          pricing: { currency, amount: (amount / 100).toFixed(2) },
          customer: { email: user.email, name: user.name },
          success_url: `${cfg.baseUrl}/dashboard#billing`,
          cancel_url: `${cfg.baseUrl}/dashboard#billing`,
          reference,
          metadata: { plan: plan.code, interval },
          expires_in_minutes: 60,
        }),
        signal: AbortSignal.timeout(15000),
      });
      data = await res.json();
      if (!res.ok || !/^https:\/\//.test(data.checkout_url || '')) throw new Error(`Bachs replied ${res.status}: ${JSON.stringify(data).slice(0, 300)}`);
    } catch (err) {
      console.error('[bachs] checkout failed:', err.message);
      await db.run("UPDATE payments SET status = 'failed', note = 'checkout could not be created' WHERE reference = ?", [reference]);
      throw new AppError(502, 'payment_provider', 'The payment page could not be opened.', 'Please try again in a moment.');
    }
    await db.run('UPDATE payments SET checkout_id = ? WHERE reference = ?', [String(data.checkout_id || ''), reference]);
    return { url: data.checkout_url };
  }

  /** Marks a payment paid and extends the plan, exactly once however often it is called. */
  function apply(paymentId, note = '') {
    return db.transaction(async (tx) => {
      const p = await tx.get('SELECT * FROM payments WHERE id = ? FOR UPDATE', [paymentId]);
      if (!p || p.status === 'paid') return false;
      const o = await tx.get('SELECT plan, plan_expires_at FROM owners WHERE id = ? FOR UPDATE', [p.owner_id]);
      const now = Date.now();
      const from = o.plan === p.plan_code && o.plan_expires_at > now ? o.plan_expires_at : now; // renewing early keeps the time left
      await tx.run('UPDATE owners SET plan = ?, plan_expires_at = ? WHERE id = ?', [p.plan_code, addPeriod(from, p.billing_interval), p.owner_id]);
      await tx.run("UPDATE payments SET status = 'paid', paid_at = ?, note = ? WHERE id = ?", [now, note.slice(0, 190), p.id]);
      return true;
    });
  }

  async function handleEvent(event) {
    const data = (event && event.data) || {};
    if (!['collection.succeeded', 'collection.failed'].includes(event && event.type)) return 'ignored';
    // Our own reference is trusted first; the checkout id is only a fallback.
    let p = data.reference ? await db.get("SELECT * FROM payments WHERE provider = 'bachs' AND reference = ?", [String(data.reference)]) : undefined;
    if (!p && data.checkout_id) p = await db.get("SELECT * FROM payments WHERE provider = 'bachs' AND checkout_id = ? ORDER BY id DESC", [String(data.checkout_id)]);
    if (!p) return 'unknown';
    if (event.type === 'collection.failed') {
      await db.run("UPDATE payments SET status = 'failed' WHERE id = ? AND status = 'pending'", [p.id]);
      return 'failed';
    }
    const paid = Math.round(Number(data.amount) * 100);
    if (!['SUCCEEDED', 'OVERPAID'].includes(data.status) || data.currency !== p.currency || !(paid >= p.amount_minor)) {
      await db.run("UPDATE payments SET status = 'review', note = ? WHERE id = ? AND status <> 'paid'",
        [`Bachs reported ${data.status} ${data.currency} ${data.amount}`.slice(0, 190), p.id]);
      return 'review';
    }
    return (await apply(p.id, String(data.charge_id || ''))) ? 'paid' : 'duplicate';
  }

  return { enabled, checkout, apply, handleEvent };
}

module.exports = { createBilling, verifySignature, addPeriod, priceMinor };
