/*!
 * Drop-in widget + tiny SDK. Works on any site, CMS or page builder.
 *
 *   <script src="https://go.yourdomain.com/embed.js" data-key="qrl_pk_..."></script>
 *
 * Optional attributes:
 *   data-target="#where-to-put-it"   CSS selector (default: right after the script tag)
 *   data-width="100%"                width of the widget (max 640px)
 *
 * Events (fired on window): "qrlink:created" with event.detail = { slug, shortUrl, destination, qrPng, qrSvg }
 *
 * No widget needed? Use the SDK:
 *   QRLink.create({ url: "https://example.com/menu", label: "table 4" }).then(function (link) { ... });
 *   QRLink.qrUrl("abc234", 512)  ->  image address for <img src>
 */
(function () {
  var script = document.currentScript;
  if (!script || !script.src) return;

  var base = new URL(script.src).origin;
  var key = script.getAttribute('data-key') || '';
  var target = script.getAttribute('data-target');
  var width = script.getAttribute('data-width') || '100%';

  window.QRLink = window.QRLink || {
    create: function (input, opts) {
      var k = (opts && opts.key) || key;
      var headers = { 'Content-Type': 'application/json' };
      if (k) headers.Authorization = 'Bearer ' + k;
      return fetch(base + '/api/links', { method: 'POST', headers: headers, body: JSON.stringify(input) }).then(function (r) {
        return r.json().then(function (d) {
          if (!r.ok) {
            var e = d.error || {};
            var err = new Error(e.message || 'Request failed');
            err.code = e.code;
            err.hint = e.hint;
            throw err;
          }
          return d;
        });
      });
    },
    qrUrl: function (slug, size) {
      return base + '/q/' + slug + '.png' + (size ? '?size=' + size : '');
    }
  };

  var host = target ? document.querySelector(target) : null;
  if (target && !host) return;

  var iframe = document.createElement('iframe');
  iframe.src = base + '/embed' + (key ? '?key=' + encodeURIComponent(key) : '');
  iframe.title = 'QR code generator';
  iframe.setAttribute('loading', 'lazy');
  iframe.setAttribute('allow', 'clipboard-write');
  iframe.style.cssText = 'width:' + width + ';max-width:640px;height:460px;border:0;display:block;color-scheme:normal';

  if (host) host.appendChild(iframe);
  else script.parentNode.insertBefore(iframe, script.nextSibling);

  window.addEventListener('message', function (e) {
    if (e.origin !== base || e.source !== iframe.contentWindow) return;
    var d = e.data || {};
    if (d.type === 'qrlink:height' && typeof d.height === 'number') iframe.style.height = d.height + 'px';
    if (d.type === 'qrlink:created') window.dispatchEvent(new CustomEvent('qrlink:created', { detail: d.link }));
  });
})();
