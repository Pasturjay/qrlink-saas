/**
 * Entry point.
 *  - Vercel (and similar hosts) import this file and use the exported Express app as the function.
 *  - On your own computer or a normal server, `npm start` runs it directly and it listens on a port.
 *
 * The real application is built lazily on the first request, so a configuration mistake (for example a
 * missing database address) shows a clear explanation page instead of the host's generic
 * "FUNCTION_INVOCATION_FAILED" crash page, and a later request retries after you fix the settings.
 */
const express = require('express');
const { loadConfig } = require('./src/config');
const { createApp, messagePage } = require('./src/app');

const app = express();
app.disable('x-powered-by');

let building = null;
function inner() {
  if (!building) {
    building = createApp(loadConfig()).catch((err) => {
      building = null; // allow a retry on the next request
      throw err;
    });
  }
  return building;
}

app.use(async (req, res, next) => {
  try {
    const real = await inner();
    real(req, res, next);
  } catch (err) {
    console.error('[startup]', err);
    const cfg = loadConfig();
    const known = err && err.hint;
    const title = known ? 'Almost there: one setup step left' : 'The service could not start';
    // Only the short error code is shown publicly; the full message can contain account details.
    const message = known
      ? err.hint
      : `It could not connect to its database (${(err && err.code) || 'unknown error'}). If you are the owner, check the DB_ settings in your hosting control panel and open the runtime logs.`;
    if (/^\/(api|admin)(\/|$)/.test(req.path) || req.get('accept') === 'application/json') {
      return res.status(503).json({ error: { code: known ? err.code : 'unavailable', message: title, hint: message } });
    }
    res.status(503).type('html').send(messagePage(cfg.brand, title, message));
  }
});

module.exports = app;

if (require.main === module) {
  const cfg = loadConfig();
  inner()
    .then(() => {
      app.listen(cfg.port, () => {
        console.log(`${cfg.brand} running on port ${cfg.port}`);
        console.log(`Short links will look like: ${cfg.baseUrl}/abc123`);
        console.log(`Database: ${cfg.db.name} on ${cfg.db.host}`);
        if (/^https?:\/\/(localhost|127\.)/i.test(cfg.baseUrl)) {
          console.warn('WARNING: BASE_URL is localhost. Codes made now will not work for customers. Set BASE_URL to your public domain before printing.');
        }
        console.log(cfg.requireApiKey ? 'API keys are REQUIRED.' : 'Guest mode is ON (rate limited). Set REQUIRE_API_KEY=true to lock it down.');
        console.log(cfg.anthropicKey ? `AI assistant ON (${cfg.model}).` : 'AI assistant is off (no ANTHROPIC_API_KEY): rule-based suggestions are used.');
      });
    })
    .catch((err) => {
      console.error(`Could not start: ${err.message}`);
      if (err.hint) console.error(err.hint);
      process.exit(1);
    });
}
