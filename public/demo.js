/* Live generator on the homepage. */
(() => {
  const $ = (id) => document.getElementById(id);
  let timer, n = 0;
  async function draw() {
    const mine = ++n;
    const res = await fetch('/app-api/demo', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'qrlink' }, body: JSON.stringify({ text: $('demoText').value, fg: $('demoFg').value, bg: $('demoBg').value }) });
    const d = await res.json();
    if (mine !== n) return;
    $('demoMsg').textContent = res.ok ? (d.notes || []).join(' ') : d.error.message;
    if (!res.ok) return;
    try { sessionStorage.setItem('qr_url', $('demoText').value); } catch { /* storage blocked */ }
    $('demoImg').src = $('demoPng').href = d.png;
    $('demoSvg').href = 'data:image/svg+xml,' + encodeURIComponent(d.svg);
  }
  ['demoText', 'demoFg', 'demoBg'].forEach((id) => $(id).addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(draw, 500); }));
  draw();
})();
