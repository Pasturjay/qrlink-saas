/** Server-rendered public pages: homepage, legal pages, QRLink Pages and the dashboard shell. */
const { EVENT_LIMITS } = require('./plans');
const { priceMinor } = require('./billing');

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const doc = ({ title, description = '', body, cls = '', script = '' }) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>${description ? `<meta name="description" content="${esc(description)}">` : ''}
<meta name="theme-color" content="#06070a"><link rel="icon" href="/favicon.svg" type="image/svg+xml"><link rel="stylesheet" href="/site.css"><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600&family=JetBrains+Mono:wght@400;500&family=Space+Grotesk:wght@500;600;700&display=swap"><link rel="stylesheet" href="/theme.css"><link rel="stylesheet" href="/home.css"></head>
<body class="${cls}">${body}${script}</body></html>`;

const money = (minor, currency) => (currency === 'NGN' ? '₦' : '$') + (minor / 100).toLocaleString('en-US', { maximumFractionDigits: 2 });

const nav = (brand) => `<header class="nav"><a class="brand" href="/">${esc(brand)}</a>
<nav><a class="hide-sm" href="/#features">Features</a><a class="hide-sm" href="/#solutions">Solutions</a><a href="/pricing">Pricing</a><a class="hide-sm" href="/support">Support</a>
<a href="/login">Sign in</a><a class="btn" href="/signup">Get started</a></nav></header>`;
const footer = (brand) => `<footer class="foot"><span>© ${new Date().getUTCFullYear()} ${esc(brand)}</span>
<nav><a href="/privacy">Privacy</a><a href="/terms">Terms</a><a href="/#faq">FAQ</a></nav></footer>`;

function planCard(p) {
  const yes = [
    `${p.max_dynamic_codes.toLocaleString('en-US')} active dynamic code${p.max_dynamic_codes === 1 ? '' : 's'}`,
    'Unlimited static codes', EVENT_LIMITS[p.code] && `${EVENT_LIMITS[p.code][0]} upcoming event(s), ${EVENT_LIMITS[p.code][1].toLocaleString('en-US')} tickets each, no ticket fees`, 'Colours, logo, PNG and SVG', `${p.analytics_days} days of scan history`,
    p.advanced && 'Country, city and browser analytics, CSV export', p.pages && 'QRLink Pages and digital menus',
    p.bulk && 'Bulk generation', p.leads && 'Lead capture forms', p.api && 'Developer API',
  ].filter(Boolean);
  const price = p.price_ngn_kobo
    ? `<p class="price">${money(p.price_ngn_kobo, 'NGN')}<small> / month</small></p><p class="muted small">or ${money(p.price_usd_cents, 'USD')} · yearly ${money(priceMinor(p, 'NGN', 'year'), 'NGN')}</p>`
    : '<p class="price">₦0</p><p class="muted small">Free forever</p>';
  return `<article class="card plan${p.code === 'pro' ? ' best' : ''}"><h3>${esc(p.name)}</h3>${price}
<ul class="ticks">${yes.map((y) => `<li>${esc(y)}</li>`).join('')}</ul><a class="btn${p.code === 'pro' ? '' : ' ghost'}" href="/signup">Choose ${esc(p.name)}</a></article>`;
}

function landing(brand, plans) {
  const features = [
    ['Dynamic codes', 'Print once. Change where the code points whenever your menu, offer or campaign changes.'],
    ['Scan analytics', 'See when people scan, on which devices and from which countries.'],
    ['Design studio', 'Your colours and logo. Every design is scan-tested before you can download it.'],
    ['QRLink Pages', 'Digital menus, link pages and business cards, without building a website.'],
    ['Event tickets', 'Free-entry booking pages, QR tickets and door check-in. No per-ticket fee.'],
    ['Bulk generation', 'Paste a list and create codes for every table, room or product.'],
    ['Lead capture', 'Collect names and contacts from a flyer or poster, with consent.'],
  ];
  const solutions = [
    ['Restaurants and hotels', 'Table menus you can update in seconds.'],
    ['Retail and products', 'Product details, WhatsApp orders and feedback.'],
    ['Events', 'One poster code for the programme, map and registration.'],
    ['Agencies and freelancers', 'Organise client campaigns in folders and export reports.'],
  ];
  const faq = [
    ['What happens to printed codes if I stop paying?', 'They keep opening their destination. Creating and editing codes beyond the Free limit is locked until you renew.'],
    ['What is the difference between static and dynamic codes?', 'A static code holds the content itself and never changes. A dynamic code holds a short link, so you can change the destination and count scans.'],
    ['Are payments automatic?', 'No. You pay for a month or a year and renew when you choose. Nothing is charged behind your back.'],
    ['Will a code with my logo still scan?', 'Each design is decoded by a scanner before you get it. Always test a printed sample too.'],
  ];
  const cards = (list) => list.map(([h, t]) => `<article class="card"><h3>${esc(h)}</h3><p class="muted">${esc(t)}</p></article>`).join('');
  return doc({
    title: `${brand}: dynamic QR codes with scan analytics`,
    description: 'Create branded QR codes, change where they point after printing, and track scans.',
    body: `${nav(brand)}<main>
<section class="hero"><h1>Print once.<br><span class="grad">Change it any time.</span></h1>
<p>${esc(brand)} makes branded QR codes you can edit after they are printed, and shows you who is scanning.</p>
<div class="row center"><a class="btn big" href="/signup">Create your first QR code</a><a class="btn ghost big" href="#features">Explore features</a></div>
<ul class="specs"><li>Every design scan-tested</li><li>PNG and SVG</li><li>Edit after printing</li></ul>
<div class="card demo"><label>Try it: paste a link<input id="demoText" value="https://example.com/menu" maxlength="500"></label>
<div class="two"><label>Code<input id="demoFg" type="color" value="#000000"></label><label>Background<input id="demoBg" type="color" value="#ffffff"></label></div>
<img id="demoImg" class="preview" alt="Live QR code preview"><p id="demoMsg" class="small muted" role="status"></p>
<div class="row center"><a id="demoPng" class="btn" download="qr.png">Download PNG</a><a id="demoSvg" class="btn ghost" download="qr.svg">SVG</a></div></div></section>
<section id="features"><h2>Everything a printed code should do</h2><div class="grid">${cards(features)}</div></section>
<section id="solutions"><h2>Made for businesses that print things</h2><div class="grid">${cards(solutions)}</div></section>
<section id="how"><h2>How it works</h2><ol class="steps"><li><b>Create</b><span>Choose what the code should open.</span></li><li><b>Customise</b><span>Add your colours and logo.</span></li><li><b>Track</b><span>Print it, then watch the scans.</span></li></ol></section>
<section id="pricing"><h2>Simple pricing</h2><div class="grid plans">${plans.map(planCard).join('')}</div></section>
<section id="faq"><h2>Questions</h2>${faq.map(([q, a]) => `<details class="card"><summary>${esc(q)}</summary><p>${esc(a)}</p></details>`).join('')}</section>
<section class="cta"><h2>Ready when your printer is</h2><a class="btn big" href="/signup">Start free</a></section></main>${footer(brand)}`,
    script: '<script src="/demo.js"></script>',
  });
}

const sitePage = (brand, title, body) => doc({ title: `${title} · ${brand}`, body: `${nav(brand)}<main>${body}</main>${footer(brand)}` });
const pricing = (brand, plans) => sitePage(brand, 'Pricing', `<section id="pricing"><h2>Simple pricing</h2><p class="muted">Pay monthly or yearly with Bachs. No automatic renewal.</p><div class="grid plans">${plans.map(planCard).join('')}</div></section>`);
const SUPPORT = 'fecundintegrated@gmail.com';
const support = (brand) => sitePage(brand, 'Support', `<section><h1>Support</h1><div class="two"><article class="card"><h3>Email us</h3><p><a href="mailto:${SUPPORT}">${SUPPORT}</a></p><p class="muted">We reply within one business day.</p></article><article class="card"><h3>Payments</h3><p class="muted">Include your Bachs payment reference, found under Billing.</p></article></div></section>`);

function legal(brand, kind) {
  const privacy = [
    ['What we collect', 'Your name, email and business name; the codes and pages you create; and payment records. Card and bank details are entered with our payment provider, Bachs, and are not stored by us.'],
    ['Scans', 'For each scan we store the time, device type, browser, referring site and approximate country and city. We do not store IP addresses. A one-way fingerprint that changes daily is used to estimate unique visitors.'],
    ['Forms', 'When you send a form on a page, your details go to the business that made the page.'],
    ['Your choices', 'Contact us to see, correct or delete your account data.'],
  ];
  const terms = [
    ['Fair use', 'Do not use codes or pages for scams, malware, phishing, illegal content or impersonation. We may block any code that does.'],
    ['Plans', 'Paid plans cover one month or one year and do not renew automatically. When a plan ends there is a 7 day grace period, after which creating and editing beyond the Free limit is locked. Existing codes keep redirecting.'],
    ['Printing', 'Test a printed sample before ordering in bulk.'],
    ['Availability', 'We work to keep the service running but cannot promise it will never be interrupted.'],
  ];
  const [title, list] = kind === 'privacy' ? ['Privacy policy', privacy] : ['Terms of use', terms];
  return doc({ title: `${title} · ${brand}`, body: `${nav(brand)}<main class="narrow"><h1>${title}</h1>${list.map(([h, t]) => `<h2>${h}</h2><p>${esc(t)}</p>`).join('')}</main>${footer(brand)}` });
}

const shell = (brand) => doc({
  title: `${brand} dashboard`,
  cls: 'app',
  body: `<div id="app" data-brand="${esc(brand)}"><p class="boot">Loading…</p></div><noscript><p class="boot">Please turn on JavaScript.</p></noscript>`,
  script: '<script src="/console.js"></script>',
});

/** A customer's public page. Colours come from a fixed set of CSS classes because inline styles are blocked. */
const THEMES = { '#0f766e': 'teal', '#1d4ed8': 'blue', '#b91c1c': 'red', '#7c3aed': 'purple', '#b45309': 'amber', '#111827': 'black' };

function publicPage(brand, slug, page, { canCollect, sent } = {}) {
  const c = page.contact || {};
  const logo = page.logoUrl ? `<img class="avatar" src="${esc(page.logoUrl)}" alt="">` : `<span class="avatar">${esc(Array.from(page.title)[0])}</span>`;
  const buttons = (page.links || []).map((l) => `<a class="btn wide" rel="noopener nofollow ugc" href="${esc(l.url)}">${esc(l.label)}</a>`);
  if (c.phone) buttons.push(`<a class="btn ghost wide" href="tel:${esc(c.phone.replace(/ /g, ''))}">Call ${esc(c.phone)}</a>`);
  if (c.email) buttons.push(`<a class="btn ghost wide" href="mailto:${esc(c.email)}">Email us</a>`);
  if (c.phone || c.email) buttons.push(`<a class="btn ghost wide" href="/p/${esc(slug)}/contact.vcf">Save contact</a>`);
  const items = (page.items || []).length
    ? `<ul class="menu">${page.items.map((i) => `<li><div><b>${esc(i.name)}</b>${i.note ? `<p class="muted small">${esc(i.note)}</p>` : ''}</div><span>${esc(i.price)}</span></li>`).join('')}</ul>` : '';
  const form = !(page.collectLeads && canCollect) ? '' : sent
    ? '<p class="card ok">Thank you. Your details were sent.</p>'
    : `<form class="card" method="post" action="/p/${esc(slug)}/lead"><h2>Get in touch</h2>
<label>Name<input name="name" required maxlength="120"></label><label>Email<input name="email" type="email" maxlength="190"></label>
<label>Phone<input name="phone" type="tel" maxlength="40"></label><label>Message<textarea name="message" maxlength="1000" rows="3"></textarea></label>
<input class="trap" name="company_website" tabindex="-1" autocomplete="off" aria-hidden="true">
<label class="check"><input type="checkbox" name="consent" value="yes" required> I agree that ${esc(page.title)} may contact me.</label><button class="btn wide">Send</button></form>`;
  return doc({
    title: page.title,
    description: page.description,
    cls: `public theme-${THEMES[page.color] || 'teal'}`,
    body: `<main class="narrow center-text">${logo}<h1>${esc(page.title)}</h1>${page.description ? `<p>${esc(page.description)}</p>` : ''}
${c.company ? `<p class="muted">${esc(c.company)}</p>` : ''}${c.address ? `<p class="muted small">${esc(c.address)}</p>` : ''}
<div class="stack">${buttons.join('')}</div>${items}${form}<p class="muted small">Made with <a href="/">${esc(brand)}</a></p></main>`,
  });
}

module.exports = { planCard, doc, pricing, support, landing, legal, shell, publicPage, esc };
