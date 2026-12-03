// Açık / koyu tema. <head> içinde erken yüklenir ki sayfa yanlış renkte yanıp sönmesin.
// Seçim tarayıcıda (localStorage) saklanır; seçim yoksa cihazın ayarı kullanılır.
(() => {
  const KEY = 'sqldaily-theme';
  const root = document.documentElement;
  const media = window.matchMedia('(prefers-color-scheme: dark)');
  let saved = null;
  try { saved = localStorage.getItem(KEY); } catch {}
  if (saved === 'light' || saved === 'dark') root.dataset.theme = saved;

  const current = () => root.dataset.theme || (media.matches ? 'dark' : 'light');
  const META = { light: '#ffffff', dark: '#121a2e' };

  function sync() {
    const t = current();
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = META[t];
    const btn = document.getElementById('themeToggle');
    if (btn) {
      const next = t === 'dark' ? 'açık' : 'koyu';
      btn.setAttribute('aria-label', `${next[0].toUpperCase() + next.slice(1)} temaya geç`);
      btn.title = btn.getAttribute('aria-label');
      btn.dataset.current = t;
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    sync();
    const btn = document.getElementById('themeToggle');
    if (btn) btn.addEventListener('click', () => {
      const t = current() === 'dark' ? 'light' : 'dark';
      root.dataset.theme = t;
      try { localStorage.setItem(KEY, t); } catch {}
      sync();
    });
  });
  media.addEventListener?.('change', sync);
})();
