# QRLink: QR code and short link generator

## Version 2: website accounts, dashboard, admin and payments

Set up in this order:
1. phpMyAdmin > Import: `sql/qrlink_tables.sql`, then `sql/002_upgrade.sql` (both are safe to run again).
2. Add the `DB_` settings, `BASE_URL`, and the Bachs settings (`BACHS_SECRET_KEY`, `BACHS_WEBHOOK_SECRET`) to Vercel. See `.env.example`.
3. In the Bachs Developer Portal add a webhook destination `https://YOUR-SITE/webhooks/bachs` with events `collection.succeeded` and `collection.failed`; copy its signing secret into `BACHS_WEBHOOK_SECRET`. Test with sandbox keys first.
4. Sign up on `/signup`, then run `npm run make-admin -- you@example.com` (with the `DB_` settings in `.env`). `/admin` now works.

How payments work: a customer buys one month or one year of a plan; the plan only switches on when a correctly signed Bachs webhook arrives (or an admin approves a payment). Bachs' automatic subscriptions are USD-card only at the time of writing, so plans are renewed manually by the customer. A paid plan keeps working for 7 days after it ends; then creating and editing beyond the Free limit is locked, but printed codes keep redirecting.

Not included yet: email sending (password resets are links an admin sends), custom domains, teams, webhooks for customers, destination reputation checks. Test with real phones, Bachs sandbox and a real payment before launch.

Paste a link, get a **scan-tested** QR code and a short link. Built to run your own business **and** to resell to other small businesses (accounts, API keys, monthly quotas, scan analytics, embeddable widget, REST API).

- Node 22 · Express · MariaDB/MySQL database · nothing to compile · no front-end build step
- AI assistant powered by Claude (optional; the app works fully without it)

## Quick start

```bash
npm install
cp .env.example .env        # then edit BASE_URL (and the rest)
npm start                   # http://localhost:3000
npm test                    # 55 end-to-end checks (needs a local MariaDB, see test/test-db.js)
```

`.env.example` is in the project folder (it is a hidden file because its name starts with a dot; in Finder press Cmd+Shift+. and in Windows Explorer tick "Hidden items"). Copy it to a file named `.env` in the same folder and edit the values. Import `sql/qrlink_tables.sql` into a MariaDB database and fill in the `DB_` settings. `npm start` and `npm run create-owner` read `.env` automatically. On a hosting dashboard (Render, Railway, etc.) you can skip the file and enter the same names and values in its "Environment variables" screen instead.

> **Set `BASE_URL` before printing anything.** Every QR code contains your short domain. The app shows a "Test mode" warning while it points at localhost.

## How your requirements are met

| You asked for | How it works | Verified by |
|---|---|---|
| **No repetition** | One owner + same destination + same label always returns the *same* code. URLs are normalised first (`EXAMPLE.org:443/a`, `//example.org/a`, trailing spaces all match). Slugs are globally unique (database constraint, retry on collision, length grows automatically if the namespace fills). Simultaneous identical requests are merged. | 40 parallel identical requests create exactly 1 link; forced slug collisions; 5 URL spellings |
| **Highly scannable** | The QR holds a *short* link, so it has few, large dots (version 2, 25x25). Payload is upper-cased so the encoder uses compact alphanumeric mode. Quiet zone is never below 4 modules. PNGs use whole pixels per dot. Dark-on-light only, with a minimum contrast ratio; bad colours are repaired and you are told. Logos are capped at ~22% of the width and force maximum error correction. | Decoded back from the image at 5 sizes; 25-code fuzz; independent OpenCV decoder (see Testing) |
| **Foolproof** | **Every code is decoded again before it is returned**: at full size, shrunk and blurred, and tilted. If any check fails the system raises error correction, shrinks or drops the logo, then falls back to black on white. Bad input (private IPs, `javascript:`, passwords in URLs, typos) is refused with a plain-English message *and* a hint on how to fix it. | 18 rejected-input cases, colour/logo tests |
| **Optimised** | Short links, alphanumeric encoding, single-path SVG, image cache, `no-store` redirects so edits take effect instantly. Changing a destination never changes the printed picture. | Edit-destination test |
| **Very simple UI** | One field and one button. Everything else (name, label, colours, logo, AI suggestions) is folded under "Customise". Works on phones, dark mode, keyboard and screen readers. | Driven in real Chrome (desktop, phone, dark mode) |
| **Integrate anywhere** | REST API, one-line script widget, iframe, tiny JS SDK, `postMessage` events, CORS, publishable keys that are safe to put in a web page. | Embedded on a cross-origin host page in Chrome |

### The AI assistant

`POST /api/assist` with `{ "goal": "menu for my restaurant tables, green brand" }` returns 3 free custom names, a title, a call-to-action to print next to the code, the best print medium, a brand colour pair and a placement tip.

The AI is **never on the critical path**. No key, a timeout, an error or a malformed reply falls back to built-in rules. Anything the model returns is validated by the same code that guards user input (name rules, colour contrast, length limits, HTML stripped), and the user's text is sent as data, not instructions. Set `ANTHROPIC_API_KEY` to turn it on; `ANTHROPIC_MODEL` defaults to `claude-haiku-5-5` (fast and inexpensive for this small task).

## Selling it as a service

1. Deploy with `REQUIRE_API_KEY=true` and an `ADMIN_TOKEN`.
2. Onboard a customer:
   ```bash
   npm run create-owner -- --name "Joe's Bakery" --limit 200 --plan starter --origins https://joesbakery.ng
   ```
   or over HTTP: `POST /admin/owners` with header `x-admin-token`. You get a **secret key** (full access) and a **publishable key** (create-only, only works from the listed websites). Keys are shown once and stored hashed.
3. The customer opens your web page, clicks **API key**, pastes the secret key and gets their own dashboard: list, edit destination, pause, scan counts. Or they put the widget on their site with the publishable key.
4. Plans are just numbers: `monthlyLimit` new codes per month (0 = unlimited). Change a plan with `PATCH /admin/owners/:id` `{ "monthlyLimit": 1000, "plan": "pro" }`; suspend with `{ "active": false }`.
5. Each customer's codes are isolated; the same URL for two customers gives each their own code.

**Billing is not included.** Connect your payment provider's webhook (Paystack, Flutterwave, Stripe...) to call `PATCH /admin/owners/:id` when someone pays or lapses.

## Integrating

### Widget (any website, WordPress, Shopify, Wix, Webflow: paste into an HTML/custom-code block)

```html
<script src="https://go.yourbrand.ng/embed.js" data-key="qrl_pk_..." data-target="#qr-here"></script>
<div id="qr-here"></div>
<script>
  window.addEventListener("qrlink:created", function (e) {
    console.log(e.detail); // { slug, shortUrl, destination, qrPng, qrSvg }
  });
</script>
```
Only the websites listed on the publishable key can frame the widget (enforced with `frame-ancestors`). Pre-fill with `/embed?url=https://...&label=table-4` if you use the iframe directly.

### JS SDK (loaded by the same script tag)

```js
QRLink.create({ url: "https://example.com/menu", label: "table 4" }).then(link => {
  img.src = QRLink.qrUrl(link.slug, 512);
});
```

### REST API

Send `Authorization: Bearer <key>`. Errors always look like `{ "error": { "code", "message", "hint" } }`.

| Method and path | Key | Purpose |
|---|---|---|
| `POST /api/links` | any | Create (or return existing). Body: `url` **or** `type:"whatsapp"` + `phone` + `message`; optional `label`, `alias`, `title`, `style:{fg,bg,ec}`, `logo` (PNG/JPG/WebP data URL). Returns 201 new / 200 existing. |
| `GET /api/links?limit=&cursor=` | secret | List your codes |
| `GET /api/links/:slug` | secret | One code |
| `PATCH /api/links/:slug` | secret | Change `url`, `title`, `active` (QR image never changes) |
| `DELETE /api/links/:slug` | secret | Pause (scanners see a friendly "no longer active" page) |
| `GET /api/links/:slug/stats` | secret | Total, 14-day series, device split. Bots and link previews are not counted. |
| `POST /api/assist` | any | AI suggestions |
| `GET /api/me` | any | Plan and usage |
| `GET /q/:slug.png?size=1024` and `/q/:slug.svg` | public | The image. Add `&download=1` for a file download. |
| `POST/GET /admin/owners`, `PATCH /admin/owners/:id` | `x-admin-token` | Onboard and manage customers |

```bash
curl -X POST https://go.yourbrand.ng/api/links \
  -H "Authorization: Bearer qrl_sk_..." -H "Content-Type: application/json" \
  -d '{"type":"whatsapp","phone":"08012345678","message":"Hi, I would like to order"}'
```

## Deploying on Vercel with a StackCP database

1. **Create the tables.** phpMyAdmin > your database > *Import* > `sql/qrlink_tables.sql`.
2. **Allow remote connections.** StackCP > *Remote MySQL Access*. Choose the database user and add an access host. Vercel's addresses change, so this normally has to be `%` (any address): use a long, unique database password. Note the host name and port shown on that page.
3. **Add settings in Vercel** (Project > *Settings* > *Environment Variables*): `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`, `BASE_URL`, and optionally `DB_SSL`, `ADMIN_TOKEN`, `BRAND_NAME`, `ANTHROPIC_API_KEY`.
4. **Put the functions near the database** (*Settings* > *Functions* > *Function Region*). Every scan queries the database.
5. **Redeploy**, then open `/health`. Expected: `{"ok":true,"database":"mariadb","encrypted":true}`.

If the connection fails with a certificate error, set `DB_SSL=noverify`. If the server offers no encryption at all, `DB_SSL=false` works but traffic is not protected.

**Decide your domain before printing.** The QR picture contains the domain from `BASE_URL`.

## Testing: what is and is not proven

- `npm test`: 55 end-to-end checks against real servers and a real MariaDB 10.11 database, including races, simultaneous scans and the entry file Vercel uses.
- Also run during development: every generated image decoded by **OpenCV** (a different decoder from the one used in generation) in 5 conditions (full, half size, half size + blur, tilted, small and tilted) across 49 codes (plain, branded colours, logos, long names). Every code was readable in every condition by at least one OpenCV detector; neither detector alone was perfect on every variant.
- The UI and widget were driven in headless Chrome (30 checks, no content-policy violations).

**Not tested, and you should do before launch:**
- **Your StackCP database and a real Vercel deployment**, including an encrypted connection. Check `/health` right after deploying.
- **Real phones and real print.** Software decoders are a strong proxy, not a guarantee. Print a sample on your actual material and scan it with an iPhone and an Android before ordering in bulk. The UI shows a minimum print width per medium.
- **A live Claude call.** No API key was available while building, so the AI path was tested with simulated replies (valid, garbage, hostile, error). The request uses the official `@anthropic-ai/sdk`; check it once with your key.
- **Load.** Creating a code costs roughly 60-120 ms of CPU for the scan test. Fine for a small-business service; not benchmarked at scale.

## Known limits and decisions worth knowing

- **Upper-case QR payload.** To get the compact encoding the QR contains `HTTPS://GO.YOURBRAND.NG/ABC123`. Hosts are case-insensitive and the server looks slugs up case-insensitively, so it works everywhere; a few scanner apps simply display the link in capitals.
- **Abuse protection is basic.** Links to private networks, credentials in URLs and unsafe schemes are refused, and look-alike/IP/shortener destinations raise warnings. There is **no reputation check** of destinations. Before opening sign-ups to the public, add a Google Safe Browsing (or similar) check in `src/url.js`, and keep `REQUIRE_API_KEY=true` so every code is traceable to an account.
- **Guest mode** shares one monthly quota across all guests and guests cannot edit or list codes. Use it as a free demo only.
- Quota counts *new* codes created this calendar month (UTC). Re-fetching an existing code is always free.
- Custom names on an already-existing code are not applied (printed codes keep their address); the response says so.

## Layout

```
index.js         entry point (Vercel imports it; `npm start` runs it)  src/qr.js      render + scan-verification + fallbacks
src/app.js       routes, auth, redirect, QR images, admin
src/service.js   dedupe, quotas, analytics, link lifecycle       src/ai.js      Claude assistant + rule-based fallback
src/url.js       URL normalisation and safety checks             src/slug.js    collision-proof, look-alike-free names
src/db.js        database pool, keys             public/        widget script (embed.js), styles, UI script
src/template.js  the web page's HTML
scripts/create-owner.js   onboard a customer                     test/run.js    end-to-end tests (+ test-db.js)
```
