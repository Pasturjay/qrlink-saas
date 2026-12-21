/** Ticket screen and optional ticket email (Resend). */
const pages = require('./pages');
const { esc } = pages;

const stamp = (ms) => new Date(ms).toISOString().replace(/[-:]|\.\d{3}/g, '');
const group = (c) => c.match(/.{1,4}/g).join('-');

function ticketPage(t, { url, img, when, fresh }) {
  const start = Number(t.starts_at);
  const google = 'https://calendar.google.com/calendar/render?' + new URLSearchParams({ action: 'TEMPLATE', text: t.title, dates: `${stamp(start)}/${stamp(start + 7200000)}`, location: t.venue, details: `Your ticket: ${url}` });
  const mail = `mailto:${encodeURIComponent(t.email)}?subject=${encodeURIComponent('Your ticket: ' + t.title)}&body=${encodeURIComponent(`${t.title}\n${when}\n${t.venue}\n\nYour ticket: ${url}`)}`;
  return pages.doc({
    title: `Your ticket · ${t.title}`, cls: 'public', script: '<script src="/ticket.js"></script>',
    body: `<main class="narrow center-text">${fresh ? `<p class="notice">You're booked, ${esc(t.name.split(' ')[0])}! Save this page. It is your ticket.</p>` : ''}
<article class="ticket"><div class="stub"><small>Admit one</small><h1>${esc(t.title)}</h1><p>${esc(when)}<br>${esc(t.venue)}</p></div>
<div class="body"><img class="preview${t.checked_in_at ? ' used' : ''}" src="${img}" alt="Ticket QR code">${t.checked_in_at ? '<p class="pill">Checked in</p>' : ''}<h2>${esc(t.name)}</h2><p class="muted small">${esc(t.email)}</p><p class="tcode">${group(t.code)}</p><p class="muted small">Show this QR code at the door.</p></div></article>
<section class="card"><h2>Keep your ticket</h2><input id="link" readonly value="${esc(url)}" aria-label="Ticket link">
<div class="two"><button class="btn ghost" id="copy" type="button">Copy link</button><button class="btn ghost" id="share" type="button">Share</button><a class="btn ghost" href="${esc(mail)}">Email it to me</a><a class="btn ghost" href="/t/${t.code}/event.ics">Add to calendar</a><a class="btn ghost" href="${esc(google)}">Google Calendar</a><a class="btn ghost" href="${img}" download="ticket.png">Download QR image</a></div></section></main>`,
  });
}

/** Sends nothing unless RESEND_API_KEY and EMAIL_FROM are set. A mail failure never blocks a booking. */
async function sendTicket({ to, name, title, when, venue, url }) {
  const { RESEND_API_KEY: key, EMAIL_FROM: from } = process.env;
  if (!key || !from) return;
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST', signal: AbortSignal.timeout(5000),
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from, to: [to], subject: `Your ticket: ${title}`, text: `Hi ${name},\n\nYou're booked for ${title}.\nWhen: ${when}\nWhere: ${venue}\n\nYour ticket (show the QR code at the door):\n${url}\n\nCalendar file: ${url}/event.ics` }),
    });
    if (!res.ok) console.error('[email] failed with status', res.status);
  } catch (e) { console.error('[email]', e.message); }
}

module.exports = { ticketPage, sendTicket };
