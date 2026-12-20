/** Validates the content of a QRLink Page (landing page, menu, link list, business card). */
const { bad } = require('../errors');
const { normalizeUrl } = require('../url');

const text = (v, max) => String(v ?? '').replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim().slice(0, max);

function cleanPage(input) {
  if (!input || typeof input !== 'object') throw bad('page_required', 'Add the content of your page.', '');
  const title = text(input.title, 80);
  if (!title) throw bad('page_title', 'Your page needs a title.', 'Example: Joe\'s Bakery');
  const list = (v, max) => (Array.isArray(v) ? v.slice(0, max) : []);
  const links = list(input.links, 20)
    .filter((l) => l && text(l.url, 2048))
    .map((l) => ({ label: text(l.label, 60) || 'Open link', url: normalizeUrl(String(l.url).trim()).url }));
  const items = list(input.items, 100)
    .filter((i) => i && text(i.name, 80))
    .map((i) => ({ name: text(i.name, 80), price: text(i.price, 30), note: text(i.note, 160) }));
  const c = input.contact || {};
  const phone = text(c.phone, 30).replace(/[^0-9+ ]/g, '');
  const email = text(c.email, 190);
  if (email && !/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(email)) throw bad('page_email', 'The contact email does not look right.', '');
  const logo = text(input.logoUrl, 500);
  const logoUrl = logo ? normalizeUrl(logo).url.replace(/^http:/, 'https:') : '';
  const color = /^#[0-9a-f]{6}$/i.test(input.color || '') ? input.color.toLowerCase() : '#0f766e';
  return {
    title,
    description: text(input.description, 500),
    logoUrl,
    color,
    links,
    items,
    contact: { phone, email, company: text(c.company, 80), address: text(c.address, 160) },
    collectLeads: Boolean(input.collectLeads),
  };
}

module.exports = { cleanPage, text };
