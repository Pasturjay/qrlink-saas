(() => {
  const url = document.getElementById('link').value;
  const copy = async (b) => { await navigator.clipboard.writeText(url); b.textContent = 'Copied'; };
  document.getElementById('copy').onclick = (e) => copy(e.target);
  document.getElementById('share').onclick = (e) => (navigator.share ? navigator.share({ url }).catch(() => {}) : copy(e.target));
})();
