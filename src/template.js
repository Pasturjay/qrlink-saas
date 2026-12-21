// The page template. It lives in code (not in public/) so Vercel cannot serve it raw and skip the brand/security handling.
module.exports = String.raw`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>{{BRAND}} · QR code and short link generator</title>
  <meta name="description" content="Create scan-tested QR codes and short links in seconds.">
  <meta name="theme-color" content="#06070a">
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="/app.css">
  <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600&family=JetBrains+Mono:wght@400;500&family=Space+Grotesk:wght@500;600;700&display=swap">
  <link rel="stylesheet" href="/theme.css">
</head>
<body class="{{BODY_CLASS}}" data-require-key="{{REQUIRE_KEY}}">
  <div class="wrap">
    <header class="top">
      <span class="logo" aria-hidden="true"></span>
      <strong class="brand">{{BRAND}}</strong>
      <span id="usage" class="muted small"></span>
      <button type="button" id="keyBtn" class="ghost">API key</button>
    </header>

    <div id="banner" class="banner" role="status" hidden></div>

    <section class="card" aria-labelledby="h-create">
      <h1 id="h-create">Paste a link. Get a QR code that scans.</h1>
      <p class="lead">Every code is scan-tested before you get it. You can change where it points later without reprinting.</p>

      <form id="form" novalidate>
        <div class="seg" role="tablist" aria-label="What should the code open?">
          <button type="button" role="tab" id="tab-url" aria-selected="true" data-type="url">Website link</button>
          <button type="button" role="tab" id="tab-wa" aria-selected="false" data-type="whatsapp">WhatsApp</button>
        </div>

        <div id="urlField" class="field">
          <label for="url">Link</label>
          <input id="url" type="text" inputmode="url" autocomplete="url" autocapitalize="off" spellcheck="false" placeholder="yourbusiness.com/menu">
        </div>

        <div id="waFields" hidden>
          <div class="field">
            <label for="phone">WhatsApp number</label>
            <input id="phone" type="tel" autocomplete="tel" placeholder="0801 234 5678">
          </div>
          <div class="field">
            <label for="waMsg">Starting message <span class="muted">(optional)</span></label>
            <input id="waMsg" type="text" maxlength="200" placeholder="Hi, I would like to place an order">
          </div>
        </div>

        <details id="more">
          <summary>Customise <span class="muted">(optional)</span></summary>

          <div class="field">
            <label for="goal">Not sure where to start? Say what it is for</label>
            <div class="row">
              <input id="goal" type="text" maxlength="300" placeholder="Menu for the tables in my restaurant, green brand">
              <button type="button" id="suggestBtn" class="secondary">Suggest</button>
            </div>
            <div id="aiOut" class="ai-out" hidden>
              <p class="small"><span id="aiSource" class="pill"></span> <span id="aiCta"></span></p>
              <p class="small muted" id="aiTip"></p>
              <div id="aiSlugs" class="chips" aria-label="Suggested custom names"></div>
            </div>
          </div>

          <div class="grid2">
            <div class="field">
              <label for="alias">Custom name</label>
              <input id="alias" type="text" maxlength="40" autocapitalize="off" spellcheck="false" placeholder="joes-menu">
            </div>
            <div class="field">
              <label for="label">Label <span class="muted">(e.g. table 4)</span></label>
              <input id="label" type="text" maxlength="60" placeholder="table 4">
            </div>
          </div>

          <div class="field">
            <label for="title">Title <span class="muted">(for your own list)</span></label>
            <input id="title" type="text" maxlength="80" placeholder="Restaurant menu">
          </div>

          <div class="grid3">
            <div class="field">
              <label for="fg">Dots</label>
              <input id="fg" type="color" value="#000000">
            </div>
            <div class="field">
              <label for="bg">Background</label>
              <input id="bg" type="color" value="#ffffff">
            </div>
            <div class="field">
              <label for="logo">Logo <span class="muted">(optional)</span></label>
              <input id="logo" type="file" accept="image/png,image/jpeg,image/webp">
            </div>
          </div>
          <p class="small muted">Colours that would be hard to scan are corrected automatically, and you are told when that happens.</p>
        </details>

        <button type="submit" class="primary" id="go">Create QR code</button>
        <p id="msg" class="msg" role="alert"></p>
      </form>
    </section>

    <section id="result" class="card" hidden aria-labelledby="h-result">
      <h2 id="h-result" tabindex="-1">Your QR code</h2>
      <div class="result-grid">
        <figure class="qr">
          <img id="qrImg" alt="" width="240" height="240">
          <figcaption id="cta"></figcaption>
        </figure>
        <div class="details">
          <div class="field">
            <label for="shortUrl">Short link</label>
            <div class="row">
              <input id="shortUrl" readonly>
              <button type="button" id="copy" class="secondary">Copy</button>
            </div>
          </div>
          <p class="small muted">Opens <span id="dest" class="break"></span></p>
          <div class="row">
            <a id="dlPng" class="btn primary" download>Download PNG</a>
            <a id="dlSvg" class="btn secondary" download>Download SVG</a>
          </div>
          <p id="scanBadge" class="badge"></p>
        </div>
      </div>

      <ul id="notes" class="notes"></ul>

      <details id="checks">
        <summary>How this code was tested</summary>
        <ul id="checkList" class="checks"></ul>
      </details>

      <div class="field">
        <label for="medium">Where will it be printed?</label>
        <select id="medium"></select>
        <p id="printTip" class="small muted"></p>
      </div>

      <div id="manage" hidden>
        <h3>Manage this code</h3>
        <div class="field">
          <label for="newDest">Where it points</label>
          <div class="row">
            <input id="newDest" type="text" inputmode="url" autocapitalize="off" spellcheck="false">
            <button type="button" id="saveDest" class="secondary">Save</button>
          </div>
          <p class="small muted">Changing this never changes the picture, so printed codes keep working.</p>
        </div>
        <div class="row between">
          <button type="button" id="toggle" class="secondary">Pause code</button>
          <span id="scanCount" class="small muted"></span>
        </div>
        <div id="bars" class="bars" aria-label="Scans in the last 14 days"></div>
      </div>
    </section>

    <section id="mine" class="card" hidden aria-labelledby="h-mine">
      <h2 id="h-mine">Your codes</h2>
      <ul id="list" class="list"></ul>
    </section>
  </div>

  <dialog id="keyDialog">
    <h2>Your API key</h2>
    <p class="small muted">Paste the key you were given. It is saved only in this browser.</p>
    <input id="keyInput" type="password" autocomplete="off" spellcheck="false" placeholder="qrl_sk_...">
    <div class="row end">
      <button type="button" id="keyClear" class="ghost">Remove</button>
      <button type="button" id="keyCancel" class="secondary">Cancel</button>
      <button type="button" id="keySave" class="primary">Save</button>
    </div>
  </dialog>

  <script src="/app.js"></script>
</body>
</html>
`;
