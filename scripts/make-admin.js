#!/usr/bin/env node
/**
 * Makes an existing website account an administrator:   npm run make-admin -- you@example.com
 * Sign up on the website first, then run this once (it uses the DB_ settings in .env).
 */
const { loadConfig } = require('../src/config');
const { connect } = require('../src/db');

(async () => {
  const email = String(process.argv[2] || '').trim().toLowerCase();
  if (!email) { console.error('Usage: npm run make-admin -- you@example.com'); process.exit(1); }
  const db = connect(loadConfig({ VERCEL: '' }));
  const r = await db.run('UPDATE users SET is_admin = 1 WHERE email = ?', [email]);
  console.log(r.changes ? `${email} is now an administrator. Open /admin.` : `No account with email ${email}. Sign up on the website first.`);
  await db.close();
})().catch((e) => { console.error('Failed:', e.message); process.exit(1); });
