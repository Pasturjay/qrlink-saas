/* Customer dashboard and admin panel. No framework, no build step. All user text is added with textContent. */
(function () {
  'use strict';
  const root = document.getElementById('app');
  const BRAND = root.dataset.brand;
  let me = null;

  // ---------- small helpers ----------
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'class') el.className = v;
      else if (k === 'value') el.value = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    el.append(...kids.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
    if (tag === 'select' && attrs && attrs.value !== undefined) el.value = attrs.value;
    return el;
  }
  async function api(path, { method = 'GET', body } = {}) {
    const res = await fetch('/app-api' + path, {
      method,
      headers: method === 'GET' ? {} : { 'Content-Type': 'application/json', 'X-Requested-With': 'qrlink' },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const e = data.error || {};
      if (e.code === 'signed_out' && !['/login', '/signup', '/reset'].includes(location.pathname)) location.assign('/login');
      throw new Error([e.message || 'Something went wrong.', e.hint].filter(Boolean).join(' '));
    }
    return data;
  }
  let toastTimer;
  function toast(msg) {
    document.querySelectorAll('.toast').forEach((t) => t.remove());
    const t = h('div', { class: 'toast', role: 'status' }, msg);
    document.body.append(t);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.remove(), 5000);
  }
  /** Runs an action with the button disabled, showing any error. */
  async function busy(btn, fn) {
    if (btn) btn.disabled = true;
    try { await fn(); } catch (e) { toast(e.message); } finally { if (btn) btn.disabled = false; }
  }
  const button = (label, fn, cls = '') => h('button', { type: 'button', class: 'btn ' + cls, onclick: (e) => busy(e.currentTarget, fn) }, label);
  function form(fields, submit, onSubmit) {
    const btn = h('button', { class: 'btn', type: 'submit' }, submit);
    return h('form', { onsubmit: (e) => { e.preventDefault(); busy(btn, () => onSubmit(e.target)); } }, fields, btn);
  }
  const field = (label, name, attrs = {}) => h('label', {}, label, h(attrs.tag || 'input', { name, ...attrs, tag: null }));
  const select = (label, name, options, value) =>
    h('label', {}, label, h('select', { name, value }, options.map(([v, t]) => h('option', { value: v }, t))));
  const values = (f) => Object.fromEntries(new FormData(f).entries());
  const card = (...kids) => h('section', { class: 'card' }, ...kids);
  const head = (title, ...right) => h('div', { class: 'head' }, h('h1', {}, title), h('div', { class: 'row' }, ...right));
  const link = (href, label, cls = 'btn') => h('a', { class: cls, href }, label);
  const date = (ms) => (ms ? new Date(ms).toLocaleDateString(undefined, { dateStyle: 'medium' }) : '');
  const money = (minor, cur) => (cur === 'NGN' ? '₦' : '$') + (minor / 100).toLocaleString('en-US', { maximumFractionDigits: 2 });
  const table = (headings, rows, empty) =>
    rows.length ? h('div', { class: 'tablewrap' }, h('table', {}, h('thead', {}, h('tr', {}, headings.map((x) => h('th', {}, x)))),
      h('tbody', {}, rows.map((r) => h('tr', {}, r.map((c) => h('td', {}, c))))))) : h('p', { class: 'muted' }, empty);
  const copy = async (text) => { await navigator.clipboard.writeText(text); toast('Copied'); };
  const readFile = (file) => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = no; r.readAsDataURL(file); });
  const version = (l) => '?v=' + Date.parse(l.updatedAt);

  // ---------- charts ----------
  function chart(series) {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    const max = Math.max(1, ...series.map((d) => d.scans));
    const w = 600 / series.length;
    svg.setAttribute('class', 'chart');
    svg.setAttribute('viewBox', '0 0 600 150');
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', `Scans per day, highest ${max}`);
    series.forEach((d, i) => {
      const r = document.createElementNS(NS, 'rect');
      const height = d.scans ? Math.max(3, (d.scans / max) * 145) : 1;
      for (const [k, v] of Object.entries({ x: i * w, y: 150 - height, width: w * 0.8, height })) r.setAttribute(k, v);
      const t = document.createElementNS(NS, 'title');
      t.textContent = `${d.date}: ${d.scans}`;
      r.append(t);
      svg.append(r);
    });
    return h('div', {}, svg, h('div', { class: 'row between small muted' }, h('span', {}, series[0].date), h('span', {}, `Busiest day: ${Math.max(0, ...series.map((d) => d.scans))}`), h('span', {}, series[series.length - 1].date)));
  }
  const meters = (title, list) => card(h('h3', {}, title),
    list && list.length ? list.map((r) => h('div', { class: 'meter' }, h('span', { title: r.name }, r.name), h('progress', { max: list[0].scans, value: r.scans }), h('b', {}, String(r.scans)))) : h('p', { class: 'muted small' }, 'No data yet.'));

  async function analyticsBlock(slug) {
    const box = h('div', { class: 'stack' });
    async function load(days) {
      const d = await api(`/analytics?days=${days}${slug ? '&slug=' + encodeURIComponent(slug) : ''}`);
      const ranges = [7, 14, 30, 90, 365].filter((n) => n <= d.maxDays);
      box.replaceChildren(
        h('div', { class: 'row between' },
          h('select', { 'aria-label': 'Period', value: String(d.days), onchange: (e) => busy(null, () => load(e.target.value)) }, ranges.map((n) => h('option', { value: String(n) }, `Last ${n} days`))),
          d.advanced ? link(`/app-api/analytics.csv?days=${d.days}${slug ? '&slug=' + encodeURIComponent(slug) : ''}`, 'Export CSV', 'btn ghost tiny') : null),
        h('div', { class: 'grid' }, card(h('div', { class: 'stat' }, 'Scans', h('b', {}, String(d.scans)))), card(h('div', { class: 'stat' }, 'Unique visitors (estimate)', h('b', {}, String(d.uniqueEstimate))))),
        card(h('h3', {}, 'Scans per day'), chart(d.series)),
        h('div', { class: 'two' }, meters('Devices', d.devices), d.top ? meters('Top codes', d.top) : null,
          d.advanced ? [meters('Countries', d.countries), meters('Cities', d.cities), meters('Browsers', d.browsers), meters('Came from', d.referrers)] : null),
        d.advanced ? '' : h('p', { class: 'notice' }, 'Countries, cities, browsers and CSV export are on the Pro plan and above. ', h('a', { href: '#billing' }, 'Upgrade')));
    }
    await load(14);
    return box;
  }

  // ---------- page editor (QRLink Pages) ----------
  const lines = (v) => String(v || '').split('\n').map((s) => s.trim()).filter(Boolean);
  const split = (s) => s.split('|').map((x) => x.trim());
  function pageFields(p = {}) {
    const c = p.contact || {};
    return [
      field('Page title', 'p_title', { value: p.title || '', required: true, maxlength: 80 }),
      field('Short description', 'p_description', { tag: 'textarea', rows: 2, value: p.description || '', maxlength: 500 }),
      field('Logo web address (optional)', 'p_logo', { value: p.logoUrl || '', placeholder: 'https://…/logo.png' }),
      select('Colour', 'p_color', [['#0f766e', 'Teal'], ['#1d4ed8', 'Blue'], ['#b91c1c', 'Red'], ['#7c3aed', 'Purple'], ['#b45309', 'Amber'], ['#111827', 'Black']], p.color || '#0f766e'),
      field('Buttons, one per line:  Label | web address', 'p_links', { tag: 'textarea', rows: 3, value: (p.links || []).map((l) => `${l.label} | ${l.url}`).join('\n'), placeholder: 'Order on WhatsApp | https://wa.me/2348012345678' }),
      field('Menu or product list, one per line:  Name | price | note', 'p_items', { tag: 'textarea', rows: 4, value: (p.items || []).map((i) => [i.name, i.price, i.note].join(' | ')).join('\n'), placeholder: 'Jollof rice | ₦2,500 | With chicken' }),
      field('Phone', 'p_phone', { value: c.phone || '' }),
      field('Email', 'p_email', { value: c.email || '', type: 'email' }),
      field('Company', 'p_company', { value: c.company || '' }),
      field('Address', 'p_address', { value: c.address || '' }),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'p_leads', checked: p.collectLeads }), 'Show a contact form (Business plan and above)'),
    ];
  }
  const pageValue = (v) => ({
    title: v.p_title, description: v.p_description, logoUrl: v.p_logo, color: v.p_color,
    links: lines(v.p_links).map((l) => { const [a, ...b] = split(l); return b.length ? { label: a, url: b.join('|') } : { label: '', url: a }; }),
    items: lines(v.p_items).map((l) => { const [name, price, note] = split(l); return { name, price, note }; }),
    contact: { phone: v.p_phone, email: v.p_email, company: v.p_company, address: v.p_address },
    collectLeads: Boolean(v.p_leads),
  });

  // ---------- screens ----------
  const screens = {};

  screens.overview = async () => {
    const p = me.plan;
    return [
      head(`Welcome, ${me.user.name.split(' ')[0]}`, link('#create', 'Create QR code')),
      p.expired ? h('p', { class: 'notice' }, 'Your paid plan has ended. Your codes still work. ', h('a', { href: '#billing' }, 'Renew to keep editing')) : null,
      card(h('div', { class: 'row between' }, h('h3', {}, `${p.name} plan`), h('a', { href: '#billing' }, 'Manage')),
        h('progress', { max: p.max_dynamic_codes, value: p.activeCodes }),
        h('p', { class: 'small muted' }, `${p.activeCodes} of ${p.max_dynamic_codes} active dynamic codes used.${p.expiresAt && !p.expired ? ' Paid until ' + date(p.expiresAt) + '.' : ''}`)),
      await analyticsBlock(),
    ];
  };

  screens.codes = async () => {
    const box = h('div', { class: 'codes' });
    const folderPick = h('select', { 'aria-label': 'Folder' }, h('option', { value: '' }, 'All folders'));
    const search = h('input', { type: 'search', placeholder: 'Search your codes', 'aria-label': 'Search' });
    let page = 1;
    async function load() {
      const d = await api(`/links?q=${encodeURIComponent(search.value)}&folder=${encodeURIComponent(folderPick.value)}&page=${page}`);
      const chosen = folderPick.value;
      folderPick.replaceChildren(h('option', { value: '' }, 'All folders'), ...d.folders.map((f) => h('option', { value: f }, f)));
      folderPick.value = chosen;
      box.replaceChildren(...d.links.map((l) => h('article', { class: 'card code' },
        h('img', { src: l.qr.png.replace(/^https?:\/\/[^/]+/, '') + '?size=128&v=' + Date.parse(l.updatedAt), alt: '' }),
        h('div', {}, h('b', {}, l.title || l.slug), ' ', l.active ? null : h('span', { class: 'pill warn' }, 'Paused'), l.blocked ? h('span', { class: 'pill bad' }, 'Blocked') : null, l.folder ? h('span', { class: 'pill' }, l.folder) : null,
          h('div', { class: 'small muted' }, l.type === 'page' ? 'QRLink Page' : l.destination), h('div', { class: 'small' }, `${l.shortUrl} · ${l.scans} scans`)),
        link('#code/' + l.slug, 'Open', 'btn ghost'))),
        ...(d.links.length ? [] : [card(h('p', {}, 'No codes here yet.'), link('#create', 'Create your first one'))]),
        h('div', { class: 'row center' }, page > 1 ? button('Previous', async () => { page--; await load(); }, 'ghost tiny') : '', d.more ? button('Next', async () => { page++; await load(); }, 'ghost tiny') : ''));
    }
    let t;
    search.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => { page = 1; busy(null, load); }, 300); });
    folderPick.addEventListener('change', () => { page = 1; busy(null, load); });
    await load();
    return [head('My QR codes', link('#create', 'Create QR code')), h('div', { class: 'two' }, search, folderPick), box];
  };

  const TYPES = [
    ['url', 'Website', 'Editable, tracked'], ['whatsapp', 'WhatsApp', 'Editable, tracked'], ['page', 'Page or menu', 'Pro plan and above'],
    ['social', 'Social profile', 'Editable, tracked'], ['review', 'Google review', 'Editable, tracked'], ['location', 'Location', 'Editable, tracked'],
    ['wifi', 'Wi-Fi', 'Static, free'], ['contact', 'Contact card', 'Static, free'], ['email', 'Email', 'Static, free'],
    ['sms', 'SMS', 'Static, free'], ['phone', 'Phone call', 'Static, free'], ['text', 'Plain text', 'Static, free'],
  ];
  const STATIC_FIELDS = {
    wifi: [['Network name', 'ssid'], ['Password', 'password']], text: [['Text', 'text']], email: [['Email address', 'email'], ['Subject (optional)', 'subject']],
    sms: [['Phone number', 'phone'], ['Message (optional)', 'message']], phone: [['Phone number', 'phone']],
    contact: [['Full name', 'name'], ['Company', 'company'], ['Phone', 'phone'], ['Email', 'email'], ['Website', 'website'], ['Address', 'address']],
  };
  const urlLabel = { url: 'Web address', social: 'Link to your profile (Instagram, TikTok, Facebook…)', review: 'Your Google review link', location: 'Google Maps link to your place' };
  const designFields = (style = {}) => h('div', { class: 'two' }, field('Code colour', 'fg', { type: 'color', value: style.fg || '#000000' }), field('Background', 'bg', { type: 'color', value: style.bg || '#ffffff' }), field('Logo (optional)', 'logo', { type: 'file', accept: 'image/png,image/jpeg,image/webp' }));
  const logoOf = async (f) => (f.elements.logo && f.elements.logo.files[0] ? readFile(f.elements.logo.files[0]) : undefined);

  screens.create = async () => {
    const box = h('div');
    const output = h('div');
    const picker = h('div', { class: 'types' });
    function choose(type) {
      for (const b of picker.children) b.setAttribute('aria-pressed', String(b.dataset.type === type));
      output.replaceChildren();
      const isStatic = Boolean(STATIC_FIELDS[type]);
      const content = isStatic ? STATIC_FIELDS[type].map(([l, n]) => field(l, n))
        : type === 'whatsapp' ? [field('WhatsApp number', 'phone', { type: 'tel', required: true, placeholder: '0801 234 5678' }), field('Starting message (optional)', 'message', { maxlength: 200 })]
          : type === 'page' ? pageFields()
            : [field(urlLabel[type], 'url', { required: true })];
      box.replaceChildren(card(
        h('h2', {}, isStatic ? 'Content' : 'Content and name'),
        isStatic ? h('p', { class: 'small muted' }, 'A static code holds its content in the picture. It cannot be edited or tracked later, and is not saved. Download it now.') : null,
        form([content,
          isStatic ? null : h('div', { class: 'two' }, field('Name (for your list)', 'title', { maxlength: 80 }), field('Folder or campaign (optional)', 'folder', { maxlength: 60 }), field('Custom link name (optional)', 'alias', { maxlength: 40, placeholder: 'joes-menu' })),
          h('h2', {}, 'Design'), designFields()], 'Create QR code', async (f) => {
          const v = values(f);
          if (isStatic) {
            const out = await api('/static', { method: 'POST', body: { type, fields: v, fg: v.fg, bg: v.bg } });
            const svgUrl = URL.createObjectURL(new Blob([out.svg], { type: 'image/svg+xml' }));
            output.replaceChildren(card(h('img', { class: 'preview', src: out.png, alt: 'Your QR code' }), out.notes.map((n) => h('p', { class: 'small' }, n)),
              h('div', { class: 'row center' }, h('a', { class: 'btn', href: out.png, download: type + '-qr.png' }, 'Download PNG'), h('a', { class: 'btn ghost', href: svgUrl, download: type + '-qr.svg' }, 'Download SVG'))));
            output.scrollIntoView({ behavior: 'smooth' });
            return;
          }
          const body = { type, title: v.title, folder: v.folder, alias: v.alias || undefined, url: v.url, phone: v.phone, message: v.message, style: { fg: v.fg, bg: v.bg }, logo: await logoOf(f) };
          if (type === 'page') body.page = pageValue(v);
          const made = await api('/links', { method: 'POST', body });
          toast(made.existing ? made.notice : 'Created and scan-tested');
          location.hash = 'code/' + made.slug;
        })));
    }
    picker.append(...TYPES.map(([t, name, note]) => h('button', { type: 'button', 'data-type': t, onclick: () => choose(t) }, h('b', {}, name), h('span', {}, note))));
    choose('url');
    return [head('Create a QR code'), card(h('h2', {}, 'What should it open?'), picker), box, output];
  };

  /** Draws the code with a call-to-action underneath, for print. */
  async function downloadFramed(l, caption) {
    const img = new Image();
    img.src = `/q/${l.slug}.png?size=1024&v=${Date.parse(l.updatedAt)}`;
    await img.decode();
    const c = h('canvas');
    c.width = img.width;
    c.height = img.height + Math.round(img.width * 0.16);
    const x = c.getContext('2d');
    x.fillStyle = l.style.bg;
    x.fillRect(0, 0, c.width, c.height);
    x.drawImage(img, 0, 0);
    x.fillStyle = l.style.fg;
    x.textAlign = 'center';
    x.font = `bold ${Math.round(img.width * 0.07)}px system-ui, sans-serif`;
    x.fillText(caption, c.width / 2, img.height + img.width * 0.08, c.width * 0.92);
    const a = h('a', { href: c.toDataURL('image/png'), download: `${l.slug}-framed.png` });
    document.body.append(a);
    a.click();
    a.remove();
  }

  screens.code = async (slug) => {
    const l = await api('/links/' + encodeURIComponent(slug));
    const reload = () => render();
    const patch = async (body, msg) => { await api('/links/' + l.slug, { method: 'PATCH', body }); toast(msg || 'Saved'); await reload(); };
    const caption = h('input', { value: 'Scan me', maxlength: 40, 'aria-label': 'Caption' });
    const dest = l.type === 'page'
      ? form(pageFields(l.page), 'Save page', (f) => patch({ page: pageValue(values(f)) }))
      : form(field('Where it points', 'url', { value: l.destination, required: true }), 'Save destination', (f) => patch({ url: values(f).url }, 'Saved. Printed codes now open the new address.'));
    return [
      head(l.title || l.slug, link('#codes', 'Back', 'btn ghost'), button(l.active ? 'Pause' : 'Resume', () => patch({ active: !l.active }), l.active ? 'danger' : '')),
      h('div', { class: 'two' },
        card(h('img', { class: 'preview', src: `/q/${l.slug}.png?size=520${version(l).replace('?', '&')}`, alt: 'QR code' }),
          h('div', { class: 'row center' }, h('a', { class: 'btn', href: `/q/${l.slug}.png?size=2048&download=1`, download: '' }, 'PNG'), h('a', { class: 'btn ghost', href: `/q/${l.slug}.svg?size=1024&download=1`, download: '' }, 'SVG (print)')),
          h('p', { class: 'center-text' }, h('a', { href: l.shortUrl, target: '_blank', rel: 'noopener' }, l.shortUrl), ' ', button('Copy', () => copy(l.shortUrl), 'ghost tiny')),
          h('label', {}, 'Print frame caption', caption), button('Download with caption', () => downloadFramed(l, caption.value), 'ghost wide')),
        card(h('h2', {}, l.type === 'page' ? 'Page content' : 'Destination'), dest)),
      h('div', { class: 'two' },
        card(h('h2', {}, 'Details'), form([field('Name', 'title', { value: l.title, maxlength: 80 }), field('Folder or campaign', 'folder', { value: l.folder, maxlength: 60 })], 'Save details', (f) => patch(values(f)))),
        card(h('h2', {}, 'Design studio'), form([designFields(l.style)], 'Apply design', async (f) => { const v = values(f); await patch({ style: { fg: v.fg, bg: v.bg }, logo: await logoOf(f) }, 'New design passed the scan test'); }),
          l.qr.hasLogo ? button('Remove logo', () => patch({ logo: null }), 'ghost tiny') : null)),
      h('h2', {}, 'Analytics'), await analyticsBlock(l.slug),
    ];
  };

  screens.bulk = async () => {
    const output = h('div');
    return [head('Bulk generator'), card(
      h('p', { class: 'muted' }, 'One code per line:  web address, label, folder. Label and folder are optional. Up to 500 lines. You can paste from a spreadsheet.'),
      form(field('Lines', 'rows', { tag: 'textarea', rows: 10, required: true, placeholder: 'https://example.com/menu, Table 1, Restaurant\nhttps://example.com/menu, Table 2, Restaurant' }), 'Generate', async (f) => {
        const rows = lines(values(f).rows).slice(0, 500).map((line) => { const [url, label, folder] = line.split(line.includes('\t') ? '\t' : ',').map((s) => s.trim()); return { url, label, folder }; });
        const results = [];
        for (let i = 0; i < rows.length; i += 10) {
          results.push(...(await api('/links/bulk', { method: 'POST', body: { rows: rows.slice(i, i + 10) } })).results);
          output.replaceChildren(card(h('h2', {}, `${results.filter((r) => r.ok).length} of ${rows.length} created`),
            table(['Label', 'Address', 'Result'], results.map((r) => [r.label, r.url, r.ok ? h('a', { href: `/q/${r.slug}.png?size=1024&download=1`, download: '' }, 'Download PNG') : h('span', { class: 'err' }, r.error)]), '')));
        }
      })), output];
  };

  screens.leads = async () => {
    const d = await api('/leads');
    return [head('Leads', link('/app-api/leads.csv', 'Export CSV', 'btn ghost')),
      card(table(['Date', 'Page', 'Name', 'Email', 'Phone', 'Message'], d.leads.map((x) => [date(x.created_at), x.title || x.slug, x.name, x.email, x.phone, x.message]),
        'No replies yet. Create a page and switch on its contact form (Business plan and above).'))];
  };

  screens.billing = async () => {
    const [{ plans, payments: on }, history] = await Promise.all([api('/plans'), api('/payments')]);
    const interval = h('select', { 'aria-label': 'Billing period' }, h('option', { value: 'month' }, 'Pay monthly'), h('option', { value: 'year' }, 'Pay yearly (2 months free)'));
    const currency = h('select', { 'aria-label': 'Currency' }, h('option', { value: 'NGN' }, 'Naira (NGN)'), h('option', { value: 'USD' }, 'US dollars (USD)'));
    const grid = h('div', { class: 'grid plans' });
    const draw = () => grid.replaceChildren(...plans.filter((p) => p.price_ngn_kobo).map((p) => {
      const ngn = currency.value === 'NGN';
      const price = interval.value === 'year' ? (ngn ? p.year_ngn_kobo : p.year_usd_cents) : (ngn ? p.price_ngn_kobo : p.price_usd_cents);
      return card(h('h3', {}, p.name), h('p', { class: 'price' }, money(price, currency.value)), h('p', { class: 'small muted' }, `${p.max_dynamic_codes} dynamic codes`),
        button(me.plan.code === p.code ? 'Renew' : 'Buy', async () => {
          if (me.plan.code !== 'free' && me.plan.code !== p.code && !confirm('Switching plans starts the new plan today. Unused time on your current plan is not carried over. Continue?')) return;
          const r = await api('/checkout', { method: 'POST', body: { plan: p.code, interval: interval.value, currency: currency.value } });
          location.assign(r.url);
        }));
    }));
    interval.addEventListener('change', draw);
    currency.addEventListener('change', draw);
    draw();
    return [head('Billing'),
      card(h('h3', {}, `Current plan: ${me.plan.name}`), h('p', { class: 'muted' }, me.plan.expiresAt ? `Paid until ${date(me.plan.expiresAt)}.` : 'Free forever.'),
        h('p', { class: 'small muted' }, 'Payments are handled by Bachs. Plans do not renew automatically. After paying, your plan updates once Bachs confirms it, usually within a few minutes. Refresh this page to check.')),
      on ? null : h('p', { class: 'notice' }, 'Online payment is not switched on yet. Contact us to upgrade.'),
      h('div', { class: 'two' }, interval, currency), grid,
      card(h('h2', {}, 'Payment history'), table(['Date', 'Plan', 'Amount', 'Status', 'Reference'],
        history.payments.map((p) => [date(p.created_at), `${p.plan_code} (${p.billing_interval})`, money(p.amount_minor, p.currency), p.status, p.reference]), 'No payments yet.'))];
  };

  screens.developer = async () => {
    const d = await api('/keys');
    const shown = h('div');
    return [head('Developer API'),
      me.plan.api ? card(h('p', {}, 'Keys give full access to your codes. Keep them on your server, never in a web page.'),
        button('Create secret key', async () => {
          const r = await api('/keys', { method: 'POST' });
          shown.replaceChildren(h('p', { class: 'notice' }, 'Copy this now. It is shown only once: ', h('code', {}, r.key), ' ', button('Copy', () => copy(r.key), 'tiny')));
        }), shown)
        : h('p', { class: 'notice' }, 'API access is on the Business plan and above. ', h('a', { href: '#billing' }, 'Upgrade')),
      card(h('h2', {}, 'Your keys'), table(['Key starts with', 'Created', ''], d.keys.map((k) => [k.key_prefix + '…', date(k.created_at),
        button('Revoke', async () => { if (confirm('Revoke this key? Anything using it stops working.')) { await api('/keys/' + k.id, { method: 'DELETE' }); await render(); } }, 'danger tiny')]), 'No keys yet.')),
      card(h('h2', {}, 'Quick example'), h('div', { class: 'tablewrap' }, h('pre', {}, `curl -X POST ${me.baseUrl}/api/links \\\n  -H "Authorization: Bearer YOUR_KEY" \\\n  -H "Content-Type: application/json" \\\n  -d '{"url":"https://example.com"}'`)))];
  };

  screens.settings = async () => [head('Settings'),
    card(h('h3', {}, me.business), h('p', { class: 'muted' }, `${me.user.name} · ${me.user.email}`)),
    card(h('h2', {}, 'Change password'), form([field('Current password', 'current', { type: 'password', required: true, autocomplete: 'current-password' }), field('New password (10 characters or more)', 'password', { type: 'password', required: true, minlength: 10, autocomplete: 'new-password' })], 'Change password',
      async (f) => { await api('/password', { method: 'POST', body: values(f) }); f.reset(); toast('Password changed'); }))];

  // ---------- admin ----------
  screens.admin = async () => {
    const d = await api('/admin/overview');
    const stat = (label, v) => card(h('div', { class: 'stat' }, label, h('b', {}, String(v))));
    return [head('Admin overview'),
      d.paymentsOn ? null : h('p', { class: 'notice' }, 'Payments are off: add BACHS_SECRET_KEY and BACHS_WEBHOOK_SECRET.'),
      d.needsReview ? h('p', { class: 'notice' }, `${d.needsReview} payment(s) need your review. `, h('a', { href: '#admin-payments' }, 'Open')) : null,
      h('div', { class: 'grid' }, stat('Customers', d.customers), stat('New (30 days)', d.newCustomers), stat('Paying now', d.paying), stat('QR codes', d.codes), stat('Scans (30 days)', d.scans30),
        stat('Revenue (30 days)', d.revenue30.map((r) => money(Number(r.minor), r.currency)).join(' + ') || '0'))];
  };

  function searchable(title, path, draw) {
    const box = h('div');
    const input = h('input', { type: 'search', placeholder: 'Search', 'aria-label': 'Search' });
    const load = async () => box.replaceChildren(card(draw(await api(`${path}?q=${encodeURIComponent(input.value)}`), load)));
    let t;
    input.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => busy(null, load), 300); });
    return load().then(() => [head(title), input, box]);
  }

  screens['admin-accounts'] = () => searchable('Customers', '/admin/accounts', (d, load) =>
    table(['Customer', 'Plan', 'Codes', 'Actions'], d.accounts.map((a) => {
      const plan = h('select', { 'aria-label': 'Plan', value: a.plan }, ['free', 'starter', 'pro', 'business', 'agency'].map((p) => h('option', { value: p }, p)));
      const months = h('input', { type: 'number', min: 1, max: 36, value: '1', 'aria-label': 'Months' });
      return [
        h('div', {}, h('b', {}, a.name), a.active ? null : h('span', { class: 'pill bad' }, 'Suspended'), a.is_admin ? h('span', { class: 'pill' }, 'Admin') : null, h('div', { class: 'small muted' }, `${a.full_name} · ${a.email}`), h('div', { class: 'small muted' }, `Joined ${date(a.created_at)}`)),
        h('div', {}, plan, h('div', { class: 'small muted' }, a.plan_expires_at ? 'until ' + date(a.plan_expires_at) : ''), h('label', { class: 'small' }, 'Months', months),
          button('Set plan', async () => { await api('/admin/accounts/' + a.id, { method: 'PATCH', body: { plan: plan.value, months: months.value } }); toast('Plan updated'); await load(); }, 'tiny')),
        String(a.codes),
        h('div', { class: 'stack' },
          button(a.active ? 'Suspend' : 'Restore', async () => { if (!confirm(`${a.active ? 'Suspend' : 'Restore'} ${a.name}?`)) return; await api('/admin/accounts/' + a.id, { method: 'PATCH', body: { active: !a.active } }); await load(); }, 'danger tiny'),
          button('Password reset link', async () => { const r = await api(`/admin/accounts/${a.id}/reset-link`, { method: 'POST' }); prompt('Send this link to the customer. It works once, for 1 hour.', r.url); }, 'ghost tiny')),
      ];
    }), 'No customers found.'));

  screens['admin-payments'] = () => searchable('Payments', '/admin/payments', (d, load) =>
    table(['Date', 'Customer', 'Plan', 'Amount', 'Status', 'Reference'], d.payments.map((p) => [date(p.created_at), p.name, `${p.plan_code} (${p.billing_interval})`, money(p.amount_minor, p.currency),
      h('div', {}, p.status, p.note ? h('div', { class: 'small muted' }, p.note) : null, p.status === 'paid' ? null : button('Approve', async () => {
        if (!confirm('Only approve after you have seen this money in your Bachs dashboard. Switch the plan on?')) return;
        await api(`/admin/payments/${p.id}/approve`, { method: 'POST' }); await load();
      }, 'ghost tiny')), p.reference]), 'No payments yet.'));

  screens['admin-codes'] = () => searchable('All codes', '/admin/links', (d, load) =>
    table(['Code', 'Customer', 'Destination', 'Scans', ''], d.links.map((l) => [h('a', { href: '/' + l.slug, target: '_blank', rel: 'noopener' }, l.slug), l.name, l.type === 'page' ? `Page: ${l.title}` : l.dest_url, String(l.scan_count),
      button(l.blocked ? 'Unblock' : 'Block', async () => { await api('/admin/links/' + l.id, { method: 'PATCH', body: { blocked: !l.blocked } }); await load(); }, l.blocked ? 'ghost tiny' : 'danger tiny')]), 'No codes found.'));

  screens['admin-plans'] = async () => {
    const d = await api('/plans');
    return [head('Plans and prices'), h('div', { class: 'grid' }, d.plans.map((p) => card(h('h2', {}, p.name), form([
      field('Monthly price (₦)', 'ngn', { type: 'number', min: 0, step: '0.01', value: p.price_ngn_kobo / 100 }),
      field('Monthly price ($)', 'usd', { type: 'number', min: 0, step: '0.01', value: p.price_usd_cents / 100 }),
      field('Active dynamic codes', 'max', { type: 'number', min: 0, value: p.max_dynamic_codes })], 'Save', async (f) => {
      const v = values(f);
      await api('/admin/plans/' + p.code, { method: 'PATCH', body: { price_ngn_kobo: Math.round(v.ngn * 100), price_usd_cents: Math.round(v.usd * 100), max_dynamic_codes: Number(v.max) } });
      toast('Saved');
    }))))];
  };

  screens['admin-activity'] = async () => {
    const d = await api('/admin/activity');
    return [head('Activity log'), card(table(['When', 'Who', 'Action', 'Detail'], d.activity.map((a) => [new Date(a.created_at).toLocaleString(), a.email || '', a.action, a.detail]), 'Nothing yet.'))];
  };

  // ---------- shell and routing ----------
  const NAV = [['Workspace'], ['overview', 'Overview'], ['codes', 'My QR codes'], ['create', 'Create QR code'], ['bulk', 'Bulk generator'], ['leads', 'Leads'], ['Account'], ['billing', 'Billing'], ['developer', 'Developer API'], ['settings', 'Settings']];
  const ADMIN_NAV = [['Admin'], ['admin', 'Admin overview'], ['admin-accounts', 'Customers'], ['admin-payments', 'Payments'], ['admin-codes', 'All codes'], ['admin-plans', 'Plans'], ['admin-activity', 'Activity log']];

  let renderId = 0;
  async function render() {
    const mine = ++renderId;
    let [name, arg] = location.hash.slice(1).split('/');
    if (!screens[name]) name = location.pathname === '/admin' && me.user.isAdmin ? 'admin' : 'overview';
    if (name.startsWith('admin') && !me.user.isAdmin) name = 'overview';
    me = await api('/me');
    const nav = [...NAV, ...(me.user.isAdmin ? ADMIN_NAV : [])];
    const side = h('nav', { class: 'side', 'aria-label': 'Main' }, h('a', { class: 'brand', href: '#overview' }, BRAND),
      nav.map(([key, label]) => (label ? h('a', { href: '#' + key, 'aria-current': key === name || (name === 'code' && key === 'codes') ? 'page' : null }, label) : h('h4', {}, key))),
      h('div', { class: 'foot-note' }, `${me.plan.name} plan`),
      button('Sign out', async () => { await api('/logout', { method: 'POST' }); location.assign('/login'); }));
    const content = h('main', { class: 'content' }, h('p', { class: 'muted' }, 'Loading…'));
    root.replaceChildren(h('div', { class: 'layout' }, side, content));
    try {
      const nodes = await screens[name](arg);
      if (mine === renderId) content.replaceChildren(...[nodes].flat().filter(Boolean));
    } catch (e) {
      if (mine === renderId) content.replaceChildren(card(h('p', { class: 'err' }, e.message), link('#overview', 'Back to overview')));
    }
  }

  function authScreen() {
    const path = location.pathname;
    const go = () => location.assign('/dashboard');
    let title, body, below;
    if (path === '/signup') {
      title = 'Create your account';
      body = form([field('Your name', 'name', { required: true, autocomplete: 'name' }), field('Business name (optional)', 'business', { autocomplete: 'organization' }), field('Email', 'email', { type: 'email', required: true, autocomplete: 'email' }),
        field('Password (10 characters or more)', 'password', { type: 'password', required: true, minlength: 10, autocomplete: 'new-password' }),
        h('p', { class: 'small muted' }, 'By creating an account you agree to the ', h('a', { href: '/terms' }, 'terms'), ' and ', h('a', { href: '/privacy' }, 'privacy policy'), '.')],
      'Create account', async (f) => { await api('/register', { method: 'POST', body: values(f) }); go(); });
      below = ['Already registered? ', h('a', { href: '/login' }, 'Sign in')];
    } else if (path === '/reset') {
      title = 'Choose a new password';
      body = form(field('New password (10 characters or more)', 'password', { type: 'password', required: true, minlength: 10, autocomplete: 'new-password' }), 'Save password', async (f) => {
        await api('/reset', { method: 'POST', body: { token: location.hash.slice(1), password: values(f).password } });
        location.assign('/login');
      });
    } else {
      title = 'Sign in';
      body = form([field('Email', 'email', { type: 'email', required: true, autocomplete: 'email' }), field('Password', 'password', { type: 'password', required: true, autocomplete: 'current-password' })],
        'Sign in', async (f) => { await api('/login', { method: 'POST', body: values(f) }); go(); });
      below = ['New here? ', h('a', { href: '/signup' }, 'Create an account'), h('br'), 'Forgot your password? Contact us for a reset link.'];
    }
    root.replaceChildren(h('div', { class: 'auth' }, h('p', {}, h('a', { class: 'brand', href: '/' }, BRAND)), card(h('h1', {}, title), body), h('p', { class: 'small muted center-text' }, below)));
  }

  (async () => {
    if (['/login', '/signup', '/reset'].includes(location.pathname)) return authScreen();
    try {
      me = await api('/me');
      window.addEventListener('hashchange', () => busy(null, render));
      await render();
    } catch (e) {
      toast(e.message);
    }
  })();
})();
