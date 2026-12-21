const { AppError } = require('../errors');

const GRACE_MS = 7 * 86400000; // a paid plan keeps its features for a week after it ends

const FALLBACK_FREE = { code: 'free', name: 'Free', max_dynamic_codes: 1, analytics_days: 14, advanced: 0, pages: 0, bulk: 0, leads: 0, api: 0 };

/** What an account may do right now. An expired paid plan falls back to Free; existing codes keep redirecting. */
async function entitlements(db, ownerId) {
  const owner = await db.get('SELECT plan, plan_expires_at FROM owners WHERE id = ?', [ownerId]);
  const expiresAt = owner.plan_expires_at;
  const expired = owner.plan !== 'free' && expiresAt !== null && Date.now() > expiresAt + GRACE_MS;
  const code = expired ? 'free' : owner.plan;
  const plan = (await db.get('SELECT * FROM plans WHERE code = ?', [code])) || FALLBACK_FREE;
  const { n } = await db.get('SELECT COUNT(*) AS n FROM links WHERE owner_id = ? AND active = 1', [ownerId]);
  return { ...plan, expired, paidPlan: owner.plan, expiresAt, activeCodes: n };
}

const upgrade = (message) => new AppError(402, 'upgrade_required', message, 'Choose a bigger plan under Billing.');

/** extra = how many more codes are about to become active. */
async function assertRoom(db, ownerId, extra = 1) {
  const e = await entitlements(db, ownerId);
  if (e.activeCodes + extra > e.max_dynamic_codes) {
    throw upgrade(`Your ${e.name} plan allows ${e.max_dynamic_codes} active dynamic code${e.max_dynamic_codes === 1 ? '' : 's'}.`);
  }
  return e;
}

async function assertFeature(db, ownerId, feature, label) {
  const e = await entitlements(db, ownerId);
  if (!e[feature]) throw upgrade(`${label} is not included in your ${e.name} plan.`);
  return e;
}

/** [upcoming events, tickets per event] */
const EVENT_LIMITS = { free: [1, 50], starter: [3, 200], pro: [10, 1000], business: [50, 5000], agency: [500, 10000] };

module.exports = { EVENT_LIMITS, entitlements, assertRoom, assertFeature, upgrade, GRACE_MS };
