#!/usr/bin/env node
/**
 * Onboard a customer (a business you serve) and print their API keys.
 *   npm run create-owner -- --name "Joe's Bakery" --limit 200 --origins https://joesbakery.ng
 *
 * --limit    new codes per month (0 = unlimited, default 50)
 * --plan     label only, handy for billing ("free", "starter", "pro")
 * --origins  websites allowed to use the publishable key (comma separated, or *)
 *
 * It talks to whatever database your .env points at (the DB_ settings),
 * so you can run it on your own computer to create customers on your live site.
 */
const { loadConfig } = require('../src/config');
const { connect, createOwner } = require('../src/db');

const args = process.argv.slice(2);
const get = (flag, fallback) => {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : fallback;
};

(async () => {
  const name = get('--name', '');
  if (!name) {
    console.error('Usage: npm run create-owner -- --name "Customer name" [--limit 50] [--plan free] [--origins https://site.com]');
    process.exit(1);
  }
  const cfg = loadConfig({ VERCEL: '' });
  const db = connect(cfg);
  await db.init();
  const out = await createOwner(db, {
    name,
    monthlyLimit: Math.max(0, parseInt(get('--limit', '50'), 10) || 0),
    plan: get('--plan', 'free'),
    origins: get('--origins', ''),
  });
  console.log(`\nCustomer "${name}" created (id ${out.ownerId}) in ${cfg.db.name}.\n`);
  console.log('SECRET key (server-side only, full access):');
  console.log('  ' + out.secretKey);
  console.log('PUBLISHABLE key (safe to put in a website, can only create codes):');
  console.log('  ' + out.publishableKey);
  console.log('\nThese keys are shown once and cannot be recovered.\n');
  await db.close();
})().catch((err) => {
  console.error('Failed:', err.message);
  process.exit(1);
});
