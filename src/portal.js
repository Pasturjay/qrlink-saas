module.exports = (brand) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${brand}: QR codes you can change after printing</title><link rel="stylesheet" href="/portal.css"></head>
<body><header><b>${brand}</b><nav id="nav"></nav></header><p id="msg" role="status"></p><main id="view"></main><script src="/portal.js"></script></body></html>`;
