// Runs in the head before the stylesheet. The account keeps "system" on every device.
// A "Só neste aparelho" theme (appearance.js) wins: then data-theme is no longer "system".
{
  const colors = document.currentScript.dataset;
  const preference = window.matchMedia('(prefers-color-scheme: light)');
  const bar = document.querySelector('meta[name="theme-color"]');
  const manifest = document.querySelector('link[rel="manifest"]');
  function applyPalette() {
    if (document.documentElement.dataset.theme !== 'system') return;
    const light = preference.matches;
    document.documentElement.dataset.palette = light ? 'light' : 'classic';
    bar.content = light ? colors.light : colors.dark;
    manifest.href = '/manifest.webmanifest?theme=' + document.documentElement.dataset.palette;
  }
  applyPalette();
  preference.addEventListener('change', applyPalette);
}
