const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const say = (t) => { $('#msg').textContent = t; };
let me = null, plans = [];
async function call(path, method = 'GET', body) {
  const res = await fetch('/account' + path, { method, headers: body && { 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error?.message || 'Something went wrong. Try again.');
  return data;
}
const run = (fn) => async (e) => { e?.preventDefault(); say(''); try { await fn(e); } catch (err) { say(err.message); } };
const price = (p) => `₦${(p.price_ngn_kobo / 100).toLocaleString()} or $${p.price_usd_cents / 100} for 30 days`;
const planCards = () => `<div class="grid">${plans.map((p) => `<div class="card"><h3>${esc(p.name)}</h3><p>${p.price_ngn_kobo ? price(p) : 'Free'}<br>${p.max_dynamic_codes} active codes</p>${me && p.price_ngn_kobo ? `<button class="go" data-buy="${p.code}" data-cur="NGN">Pay in naira</button> <button data-buy="${p.code}" data-cur="USD">Pay in dollars</button>` : ''}</div>`).join('')}</div>`;
const tabs = () => { $('#nav').innerHTML = me ? `<button data-tab="codes">My codes</button><button data-tab="billing">Billing</button>${me.admin ? '<button data-tab="admin">Admin</button>' : ''}<button data-tab="out">Log out</button>` : ''; };

const views = {
  home() {
    $('#view').innerHTML = `<h1>Print once. Change the link any time.</h1><p>Make QR codes for your menu, flyers or WhatsApp, then see how often they are scanned.</p>
    <div class="grid"><form class="card" id="reg"><h2>Create a free account</h2><input name="name" placeholder="Your name or business" required><input name="email" type="email" placeholder="Email" required><input name="password" type="password" placeholder="Password (10+ characters)" minlength="10" required><button class="go">Create account</button></form>
    <form class="card" id="login"><h2>Log in</h2><input name="email" type="email" placeholder="Email" required><input name="password" type="password" placeholder="Password" required><button>Log in</button></form></div><h2>Plans</h2>${planCards()}`;
    for (const [id, path] of [['#reg', '/register'], ['#login', '/login']]) $(id).onsubmit = run(async (e) => { await call(path, 'POST', Object.fromEntries(new FormData(e.target))); await start(); });
  },
  async codes() {
    const data = await call('/links?limit=100');
    const links = data.links || data.items || [];
    $('#view').innerHTML = `<form class="card" id="new"><h2>New QR code</h2><select name="type"><option value="url">Website</option><option value="whatsapp">WhatsApp</option></select><input name="value" placeholder="Web address, or WhatsApp number" required><input name="label" placeholder="Name, e.g. Table 4" maxlength="60"><button class="go">Create code</button></form>
    ${links.map((l) => `<div class="card row"><img src="/q/${esc(l.slug)}.svg" alt="QR code ${esc(l.slug)}"><div><b>${esc(l.label || l.title || l.slug)}</b><br>${esc(l.destination || l.url)}<br>${l.active ? 'Active' : 'Paused'}, ${esc(l.scans ?? l.scanCount ?? 0)} scans</div><div><a href="/q/${esc(l.slug)}.png?size=1024&download=1">PNG</a> <a href="/q/${esc(l.slug)}.svg?download=1">SVG</a> <button data-edit="${esc(l.slug)}">Change link</button> <button data-toggle="${esc(l.slug)}" data-on="${l.active ? 1 : ''}">${l.active ? 'Pause' : 'Resume'}</button></div></div>`).join('') || '<p>No codes yet. Create your first one above.</p>'}`;
    $('#new').onsubmit = run(async (e) => {
      const f = Object.fromEntries(new FormData(e.target));
      await call('/links', 'POST', f.type === 'url' ? { url: f.value, label: f.label } : { type: 'whatsapp', phone: f.value, label: f.label });
      await views.codes();
    });
  },
  billing() {
    $('#view').innerHTML = `<h2>${esc(me.plan.name)} plan</h2><p>${me.until ? 'Paid until ' + new Date(me.until).toDateString() + '. Renew before then to keep your limit.' : 'Upgrade to create more codes.'}</p>${planCards()}`;
  },
  async admin() {
    const d = await call('/admin');
    $('#view').innerHTML = `<div class="grid">${Object.entries(d.totals).map(([k, v]) => `<div class="card">${esc(k.replace('_', ' '))}<h2>${Number(v).toLocaleString()}</h2></div>`).join('')}</div>
    ${d.customers.map((c) => `<div class="card row"><div><b>${esc(c.name)}</b><br>${esc(c.email)}<br>${c.codes} codes</div><div><select data-plan="${c.id}">${plans.map((p) => `<option value="${p.code}"${p.code === c.plan ? ' selected' : ''}>${esc(p.name)}</option>`).join('')}</select> <button data-user="${c.id}" data-on="${c.active ? 1 : ''}">${c.active ? 'Suspend' : 'Restore'}</button></div></div>`).join('')}`;
  },
};
document.addEventListener('click', run(async (e) => {
  const b = e.target.closest?.('button');
  if (!b) return;
  const d = b.dataset;
  if (d.tab === 'out') { await call('/logout', 'POST', {}); await start(); }
  else if (d.tab) await views[d.tab]();
  else if (d.buy) location.href = (await call('/checkout', 'POST', { plan: d.buy, currency: d.cur })).url;
  else if (d.toggle) { await call('/links/' + d.toggle, 'PATCH', { active: !d.on }); await views.codes(); }
  else if (d.user) { await call('/admin/' + d.user, 'PATCH', { active: !d.on }); await views.admin(); }
  else if (d.edit) {
    const form = document.createElement('form');
    form.innerHTML = '<input name="url" type="url" placeholder="New web address" required><button>Save link</button>';
    form.onsubmit = run(async () => { await call('/links/' + d.edit, 'PATCH', { url: form.url.value }); await views.codes(); });
    b.replaceWith(form);
  }
}));
document.addEventListener('change', run(async (e) => {
  if (e.target.dataset.plan) { await call('/admin/' + e.target.dataset.plan, 'PATCH', { plan: e.target.value }); say('Plan changed for 30 days.'); }
}));
async function start() {
  plans = await call('/plans');
  me = await call('/me').catch(() => null);
  if (me && location.search.includes('paid=1')) {
    await call('/verify', 'POST', {}).catch((e) => say(e.message));
    me = await call('/me');
    history.replaceState(null, '', '/app');
  }
  tabs();
  await views[me ? 'codes' : 'home']();
}
run(start)();
