/** Homepage, matching the new design. */
const QRCode = require('qrcode');
const pages = require('./pages');
const { FEATURES, STEPS, USE_CASES } = require('./landing-content.json');
const { esc } = pages;

const NAV = [['#features', 'Features'], ['#how', 'How it works'], ['/pricing', 'Pricing'], ['#developers', 'API'], ['/support', 'Support']].map(([h, l]) => `<a href="${h}">${l}</a>`).join('');
const icon = (d) => `<span class="ico"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></svg></span>`;
function miniQr(text) {
  const { modules: m } = QRCode.create(text);
  let d = '';
  for (let y = 0; y < m.size; y++) for (let x = 0; x < m.size; x++) if (m.get(y, x)) d += `M${x} ${y}h1v1h-1z`;
  return `<svg class="mini" viewBox="-2 -2 ${m.size + 4} ${m.size + 4}"><path d="${d}"/></svg>`;
}
const section = (id, tag, title, body) => `<section id="${id}" class="sec"><p class="eyebrow">${tag}</p><h2>${title}</h2>${body}</section>`;
const FAQ = [
  ['What happens to printed codes if I stop paying?', 'They keep opening their destination. Creating and editing codes beyond the Free limit is locked until you renew.'],
  ['How do event tickets work?', 'Create an event, share its booking page, and each guest gets a QR ticket to show at the door. Events are free entry.'],
  ['What is the difference between static and dynamic codes?', 'A static code holds the content itself. A dynamic code holds a short link, so you can change the destination and count scans.'],
  ['Are payments automatic?', 'No. You pay for a month or a year with Bachs and renew when you choose.'],
];
const SNIPPETS = (base) => [
  ['POST /api/links', `curl -X POST ${base}/api/links \\\n  -H "Authorization: Bearer qrl_sk_..." \\\n  -H "Content-Type: application/json" \\\n  -d '{"url":"https://example.com/menu"}'`],
  ['embed.js', `<script src="${base}/embed.js"\n  data-key="qrl_pk_..." data-target="#qr-here"></script>\n<div id="qr-here"></div>`],
];

function landing(brand, plans, base) {
  const host = base.replace(/\/$/, '');
  return pages.doc({
    title: `${brand}: dynamic QR codes with scan analytics`,
    description: 'Create branded QR codes, change where they point after printing, and track scans.',
    cls: 'home',
    script: '<script src="/demo.js"></script>',
    body: `<header class="top"><div class="bar"><a class="brand" href="/">${esc(brand)}</a><nav class="links">${NAV}</nav><a class="btn open" href="/dashboard">Open dashboard</a><details class="burger"><summary class="btn">Menu</summary><nav>${NAV}<a href="/dashboard">Open dashboard</a></nav></details></div></header>
<main>
<div class="glow"></div>
<section class="lead">
<div class="rise"><span class="pill"><i class="dot"></i>QR codes, short links and analytics</span>
<h1>Print once.<br><span class="grad">Change it any time.</span></h1>
<p>${esc(brand)} makes branded, scan-tested QR codes and short links you can edit after they are printed, and shows you who is scanning.</p>
<div class="row"><a class="btn big primary" href="/signup">Create your first QR code</a><a class="btn big" href="#pricing">See pricing</a></div>
<ul class="specs"><li>Scan-tested designs</li><li>PNG and SVG</li><li>Edits apply instantly</li></ul></div>
<div class="rise late glass"><div class="row between"><span class="pill"><i class="dot"></i>Live generator</span><span class="mono">updates as you type</span></div>
<label>Paste a link<input id="demoText" value="${esc(host)}" maxlength="500" spellcheck="false"></label>
<p id="demoMsg" class="small muted" role="status"></p>
<div class="gen"><div class="scan"><img id="demoImg" alt="Live QR code preview"><span class="line"></span></div>
<div class="actions"><a id="demoPng" class="btn primary" download="qr.png">Download PNG</a><a id="demoSvg" class="btn" download="qr.svg">Download SVG</a><a id="demoMake" class="btn" href="/dashboard#create">Make dynamic →</a></div></div>
<details><summary class="mono">+ Customise</summary><div class="two"><label>Code<input id="demoFg" type="color" value="#0a0a0a"></label><label>Background<input id="demoBg" type="color" value="#ffffff"></label></div></details></div>
</section>
${section('features', 'Features', 'Everything a printed code should do', `<div class="feat">${FEATURES.map(([h, t, d]) => `<article>${icon(d)}<h3>${esc(h)}</h3><p>${esc(t)}</p></article>`).join('')}</div>`)}
${section('how', 'How it works', 'From link to poster in under a minute', `<div class="grid">${STEPS.map(([h, t], i) => `<article class="card"><span class="mono lime">0${i + 1}</span><h3 class="xl">${esc(h)}</h3><p class="muted">${esc(t)}</p></article>`).join('')}</div>`)}
${section('solutions', 'Use cases', 'Made for businesses that print things', `<div class="two">${USE_CASES.map(([h, t, tag]) => `<article class="card use">${miniQr(`${host}/#${h}`)}<div><span class="pill">${esc(tag)}</span><h3>${esc(h)}</h3><p class="muted">${esc(t)}</p></div></article>`).join('')}</div>`)}
${section('developers', 'Integrate anywhere', 'REST API and a one-line widget', `<div class="two">${SNIPPETS(host).map(([h, c]) => `<div class="card code-card"><p class="mono"><i class="dot r"></i><i class="dot a"></i><i class="dot"></i> ${h}</p><pre>${esc(c)}</pre></div>`).join('')}</div>`)}
${section('pricing', 'Pricing', 'Simple plans. Printed codes never stop working.', `<div class="grid plans">${plans.map(pages.planCard).join('')}</div>`)}
${section('faq', 'FAQ', 'Questions, answered', FAQ.map(([q, a]) => `<details class="card faq"><summary>${q}</summary><p class="muted">${a}</p></details>`).join(''))}
<section class="sec cta"><div><h2>Ready when your printer is.</h2><p class="muted">Need help with a print run or your plan? <a href="/support">Contact support</a>.</p></div><a class="btn big primary" href="/signup">Start free</a></section>
</main><footer class="foot"><span>© ${new Date().getUTCFullYear()} ${esc(brand)}</span><nav><a href="/privacy">Privacy</a><a href="/terms">Terms</a><a href="/support">Support</a></nav></footer>`,
  });
}

module.exports = { landing };
