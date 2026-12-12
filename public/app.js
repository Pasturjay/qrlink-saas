(() => {
  'use strict';

  const $ = (s) => document.querySelector(s);
  const embed = document.body.classList.contains('embed');
  const requireKey = document.body.dataset.requireKey === 'true';
  const params = new URLSearchParams(location.search);

  const store = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* storage unavailable: carry on */ } },
    del(k) { try { localStorage.removeItem(k); } catch { /* ignore */ } },
  };

  let apiKey = params.get('key') || store.get('qrlink_key') || '';
  let me = null;
  let type = 'url';
  let logoData = '';
  let suggestion = null;
  let current = null;

  // ---------- helpers ----------
  async function api(path, { method = 'GET', body } = {}) {
    const headers = { 'Content-Type': 'application/json' };
    if (apiKey) headers.Authorization = 'Bearer ' + apiKey;
    let res;
    try {
      res = await fetch(path, { method, headers, body: body ? JSON.stringify(body) : undefined });
    } catch {
      throw Object.assign(new Error('Could not reach the server. Check your internet connection.'), { code: 'network' });
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const e = data.error || {};
      throw Object.assign(new Error(e.message || 'Something went wrong. Please try again.'), {
        hint: e.hint || '', code: e.code || 'error', status: res.status,
      });
    }
    return data;
  }

  function showMsg(err) {
    const m = $('#msg');
    m.textContent = '';
    m.append(err.message || String(err));
    if (err.hint) {
      const s = document.createElement('span');
      s.className = 'hint';
      s.textContent = err.hint;
      m.append(s);
    }
  }
  const clearMsg = () => { $('#msg').textContent = ''; };

  function setBanner(text) {
    const b = $('#banner');
    b.textContent = text || '';
    b.hidden = !text;
  }

  function note(text, cls = '') {
    const li = document.createElement('li');
    if (cls) li.className = cls;
    li.textContent = text;
    $('#notes').append(li);
  }

  function el(tag, props = {}, ...kids) {
    const e = document.createElement(tag);
    Object.assign(e, props);
    e.append(...kids);
    return e;
  }

  // ---------- tabs ----------
  function setType(t) {
    type = t;
    $('#urlField').hidden = t !== 'url';
    $('#waFields').hidden = t !== 'whatsapp';
    document.querySelectorAll('.seg [role=tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.type === t)));
  }
  document.querySelectorAll('.seg [role=tab]').forEach((b) => b.addEventListener('click', () => setType(b.dataset.type)));

  // ---------- logo: shrink in the browser so size limits never bother the user ----------
  function shrinkImage(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        const s = Math.min(1, 256 / Math.max(img.width, img.height));
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(img.width * s));
        c.height = Math.max(1, Math.round(img.height * s));
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        resolve(c.toDataURL('image/png'));
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('bad image')); };
      img.src = url;
    });
  }
  $('#logo').addEventListener('change', async (ev) => {
    logoData = '';
    const f = ev.target.files[0];
    if (!f) return;
    try {
      logoData = await shrinkImage(f);
    } catch {
      ev.target.value = '';
      showMsg({ message: 'That image could not be read.', hint: 'Try a PNG or JPG file.' });
    }
  });

  // ---------- AI suggestions ----------
  $('#suggestBtn').addEventListener('click', async () => {
    clearMsg();
    const goal = $('#goal').value.trim();
    if (goal.length < 3) return showMsg({ message: 'Say in a few words what the code is for.', hint: 'Example: menu for my restaurant tables' });
    const btn = $('#suggestBtn');
    btn.disabled = true;
    btn.textContent = 'Thinking...';
    try {
      suggestion = await api('/api/assist', { method: 'POST', body: { goal, url: type === 'url' ? $('#url').value : '' } });
      $('#title').value = suggestion.title;
      $('#fg').value = suggestion.style.fg;
      $('#bg').value = suggestion.style.bg;
      $('#aiSource').textContent = suggestion.source === 'ai' ? 'AI' : 'SMART RULES';
      $('#aiCta').textContent = `Print next to the code: "${suggestion.cta}"`;
      $('#aiTip').textContent = `${suggestion.mediumLabel}: ${suggestion.tip}`;
      const chips = $('#aiSlugs');
      chips.replaceChildren(...suggestion.slugs.map((s) => el('button', { type: 'button', textContent: s, onclick: () => { $('#alias').value = s; } })));
      $('#aiOut').hidden = false;
    } catch (e) {
      showMsg(e);
    } finally {
      btn.disabled = false;
      btn.textContent = 'Suggest';
    }
  });

  // ---------- create ----------
  $('#form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    clearMsg();
    const go = $('#go');
    go.disabled = true;
    go.textContent = 'Creating and scan-testing...';
    const payload = {
      type,
      label: $('#label').value.trim(),
      alias: $('#alias').value.trim(),
      title: $('#title').value.trim(),
      style: { fg: $('#fg').value, bg: $('#bg').value },
    };
    if (logoData) payload.logo = logoData;
    if (type === 'url') payload.url = $('#url').value.trim();
    else {
      payload.phone = $('#phone').value.trim();
      payload.message = $('#waMsg').value.trim();
    }
    try {
      const link = await api('/api/links', { method: 'POST', body: payload });
      showResult(link, { fresh: true });
      if (!(me && me.canManage)) remember(link);
      loadList();
      if (embed && window.parent !== window) {
        parent.postMessage({
          type: 'qrlink:created',
          link: { slug: link.slug, shortUrl: link.shortUrl, destination: link.destination, qrPng: link.qr.png, qrSvg: link.qr.svg },
        }, '*');
      }
    } catch (e) {
      showMsg(e);
      if (e.code === 'api_key_required' || e.code === 'api_key_invalid') openKeyDialog();
    } finally {
      go.disabled = false;
      go.textContent = 'Create QR code';
    }
  });

  // ---------- result ----------
  function showResult(link, { fresh = false } = {}) {
    current = link;
    $('#result').hidden = false;
    $('#notes').replaceChildren();

    const img = $('#qrImg');
    img.src = `/q/${link.slug}.png?size=480`;
    img.alt = `QR code for ${link.shortUrl}`;
    $('#cta').textContent = fresh && suggestion ? suggestion.cta : '';
    $('#shortUrl').value = link.shortUrl;
    $('#dest').textContent = link.destination;
    const png = $('#dlPng');
    png.href = `/q/${link.slug}.png?size=1024&download=1`;
    png.setAttribute('download', `${link.slug}-qr.png`);
    const svg = $('#dlSvg');
    svg.href = `/q/${link.slug}.svg?download=1`;
    svg.setAttribute('download', `${link.slug}-qr.svg`);

    const q = link.qr || {};
    $('#scanBadge').textContent = q.verified
      ? `✓ Scan-tested · ${q.modules}×${q.modules} dots · ${q.encoding}`
      : '';

    if (link.notice) note(link.notice);
    (link.warnings || []).forEach((w) => note(w));
    (q.adjustments || []).forEach((a) => note(a, 'info'));
    if (!link.active) note('This code is paused. Anyone scanning it sees a "no longer active" page.');

    $('#checkList').replaceChildren(...(q.checks || []).map((c) => el('li', { textContent: c.name, className: c.ok ? '' : 'fail' })));

    const sel = $('#medium');
    const print = q.print || {};
    sel.replaceChildren(...Object.entries(print).map(([k, v]) => el('option', { value: k, textContent: v.label })));
    const wanted = suggestion && print[suggestion.medium] ? suggestion.medium : 'flyer';
    if (print[wanted]) sel.value = wanted;
    updatePrintTip();

    const manage = $('#manage');
    manage.hidden = !(me && me.canManage);
    if (!manage.hidden) {
      $('#newDest').value = link.destination;
      $('#toggle').textContent = link.active ? 'Pause code' : 'Resume code';
      $('#scanCount').textContent = `${link.scans} scan${link.scans === 1 ? '' : 's'} total`;
      loadStats(link.slug);
    }

    const h = $('#h-result');
    h.focus({ preventScroll: true });
    $('#result').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function updatePrintTip() {
    const v = current && current.qr && current.qr.print && current.qr.print[$('#medium').value];
    $('#printTip').textContent = v
      ? `Print it at least ${v.minWidthCm} cm wide, keep the white border, and test-scan the printed copy before ordering in bulk.`
      : '';
  }
  $('#medium').addEventListener('change', updatePrintTip);

  $('#copy').addEventListener('click', async () => {
    const v = $('#shortUrl').value;
    let copied = false;
    try {
      await navigator.clipboard.writeText(v);
      copied = true;
    } catch {
      $('#shortUrl').select();
      try { copied = document.execCommand('copy'); } catch { copied = false; }
    }
    const b = $('#copy');
    b.textContent = copied ? 'Copied' : 'Press Ctrl+C';
    setTimeout(() => { b.textContent = 'Copy'; }, 2000);
  });

  // ---------- manage ----------
  $('#saveDest').addEventListener('click', async () => {
    if (!current) return;
    try {
      const updated = await api(`/api/links/${current.slug}`, { method: 'PATCH', body: { url: $('#newDest').value.trim() } });
      showResult(updated);
      note('Saved. The printed QR code keeps working and now opens the new link.', 'info');
      loadList();
    } catch (e) {
      note(e.message + (e.hint ? ' ' + e.hint : ''));
    }
  });
  $('#toggle').addEventListener('click', async () => {
    if (!current) return;
    try {
      showResult(await api(`/api/links/${current.slug}`, { method: 'PATCH', body: { active: !current.active } }));
      loadList();
    } catch (e) {
      note(e.message);
    }
  });
  async function loadStats(slug) {
    try {
      const s = await api(`/api/links/${slug}/stats`);
      const max = Math.max(1, ...s.last14Days.map((d) => d.scans));
      $('#bars').replaceChildren(...s.last14Days.map((d) => {
        const b = document.createElement('span');
        b.style.height = Math.max(4, Math.round((d.scans / max) * 100)) + '%';
        b.title = `${d.date}: ${d.scans}`;
        return b;
      }));
      $('#scanCount').textContent = `${s.totalScans} scan${s.totalScans === 1 ? '' : 's'} total`;
    } catch { /* stats are optional */ }
  }

  // ---------- list of codes ----------
  function remember(link) {
    let list = [];
    try { list = JSON.parse(store.get('qrlink_recent') || '[]'); } catch { /* start fresh */ }
    list = [link, ...list.filter((l) => l.slug !== link.slug)].slice(0, 8);
    store.set('qrlink_recent', JSON.stringify(list));
  }
  async function loadList() {
    let links = [];
    if (me && me.canManage) {
      try { links = (await api('/api/links?limit=8')).links; } catch { /* ignore */ }
    } else {
      try { links = JSON.parse(store.get('qrlink_recent') || '[]'); } catch { /* ignore */ }
    }
    const ul = $('#list');
    ul.replaceChildren();
    if (embed || !links.length) {
      $('#mine').hidden = true;
      return;
    }
    $('#mine').hidden = false;
    for (const l of links) {
      const sub = `${l.shortUrl} → ${l.destination}${l.active === false ? ' (paused)' : ''}${me && me.canManage ? ` · ${l.scans} scans` : ''}`;
      const b = el('button', { type: 'button' }, el('span', { className: 't', textContent: l.title || l.label || l.slug }), el('span', { className: 's', textContent: sub }));
      b.addEventListener('click', () => showResult(l));
      ul.append(el('li', {}, b));
    }
  }

  // ---------- API key dialog ----------
  const dlg = $('#keyDialog');
  function openKeyDialog() {
    if (embed) return;
    $('#keyInput').value = '';
    if (dlg.showModal) dlg.showModal(); else dlg.setAttribute('open', '');
  }
  const closeKeyDialog = () => { if (dlg.close) dlg.close(); else dlg.removeAttribute('open'); };
  $('#keyBtn').addEventListener('click', openKeyDialog);
  $('#keyCancel').addEventListener('click', closeKeyDialog);
  $('#keySave').addEventListener('click', () => {
    apiKey = $('#keyInput').value.trim();
    if (apiKey) store.set('qrlink_key', apiKey); else store.del('qrlink_key');
    closeKeyDialog();
    init();
  });
  $('#keyClear').addEventListener('click', () => {
    apiKey = '';
    store.del('qrlink_key');
    closeKeyDialog();
    init();
  });

  // ---------- start ----------
  async function init() {
    setBanner('');
    $('#result').hidden = true;
    $('#keyBtn').hidden = embed;
    $('#keyBtn').textContent = apiKey ? 'Change API key' : 'API key';
    try {
      me = await api('/api/me');
      $('#usage').textContent = me.keyKind === 'public' || me.usage.unlimited ? '' : `${me.usage.used} of ${me.usage.limit} codes used this month`;
      if (me.testMode) setBanner('Test mode: codes point to localhost and will not work for customers. Set BASE_URL to your public domain before printing.');
    } catch (e) {
      me = null;
      if (e.code === 'api_key_required') {
        setBanner('Enter your API key to start creating codes.');
        openKeyDialog();
      } else if (e.code === 'api_key_invalid' || e.code === 'origin_not_allowed') {
        setBanner(e.message + ' ' + (e.hint || ''));
      } else {
        showMsg(e);
      }
    }
    loadList();
  }

  if (params.get('url')) $('#url').value = params.get('url');
  if (params.get('label')) $('#label').value = params.get('label');

  if (embed && window.parent !== window && 'ResizeObserver' in window) {
    const post = () => parent.postMessage({ type: 'qrlink:height', height: Math.ceil(document.documentElement.scrollHeight) }, '*');
    new ResizeObserver(post).observe(document.body);
    post();
  }

  setType('url');
  init();
})();
