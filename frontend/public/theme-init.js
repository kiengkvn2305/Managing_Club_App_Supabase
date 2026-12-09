try {
  const t = localStorage.getItem('fcms-theme');
  const mode = t === 'light' ? 'light' : 'dark';
  document.documentElement.dataset.theme = mode;
  const m = document.querySelector('meta[name="theme-color"]');
  if (m) m.setAttribute('content', mode === 'light' ? '#eef3f7' : '#07111e');
  if (
    window.navigator.standalone === true ||
    (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches)
  ) {
    document.documentElement.classList.add('is-standalone');
  }
} catch {
  document.documentElement.dataset.theme = 'dark';
}
