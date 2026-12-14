// Runs in the head before the stylesheet, so a device preference never flashes the account theme.
// Everything here stays in this browser (localStorage); the account preference is never changed.
// Helpers are const arrows: function declarations in a block leak as globals (sloppy mode) and clash with live.js.
// Every stored value is checked against a fixed list before it reaches an attribute.
{
  const script = document.currentScript;
  const root = document.documentElement;
  const canvases = JSON.parse(script.dataset.canvases);
  const options = {
    size: ['default', 'large', 'larger'],
    density: ['comfortable', 'compact'],
    motion: ['system', 'reduce']
  };
  const key = 'talkbyte.appearance';
  const accountTheme = root.dataset.theme;
  const preference = window.matchMedia('(prefers-color-scheme: light)');
  const bar = document.querySelector('meta[name="theme-color"]');
  const manifest = document.querySelector('link[rel="manifest"]');

  const read = () => {
    const clean = {};
    try {
      const stored = JSON.parse(localStorage.getItem(key) ?? '{}');
      if (typeof stored.theme === 'string' && Object.hasOwn(canvases, stored.theme)) clean.theme = stored.theme;
      for (const name of Object.keys(options)) {
        if (typeof stored[name] === 'string' && options[name].includes(stored[name]) && stored[name] !== options[name][0]) {
          clean[name] = stored[name];
        }
      }
    } catch { /* no storage or damaged value: follow the account */ }
    return clean;
  };
  const paint = (theme) => {
    root.dataset.theme = theme;
    let palette = theme;
    if (theme === 'system') {
      palette = preference.matches ? 'light' : 'classic';
      root.dataset.palette = palette;
    } else delete root.dataset.palette;
    if (bar) bar.content = canvases[palette];
    if (manifest) manifest.href = '/manifest.webmanifest?theme=' + palette;
  };
  const apply = () => {
    const chosen = read();
    if (chosen.theme) paint(chosen.theme);
    else if (root.dataset.theme !== accountTheme || accountTheme === 'system') paint(accountTheme);
    for (const name of Object.keys(options)) {
      if (chosen[name]) root.dataset[name] = chosen[name]; else delete root.dataset[name];
    }
  };
  const write = (change) => {
    const next = Object.fromEntries(Object.entries({ ...read(), ...change }).filter(([name, value]) =>
      value !== undefined && (name === 'theme' || value !== options[name][0])));
    try {
      if (Object.keys(next).length) localStorage.setItem(key, JSON.stringify(next)); else localStorage.removeItem(key);
    } catch { /* storage blocked: nothing is kept */ }
    apply();
  };
  const clear = () => {
    try { localStorage.removeItem(key); } catch { /* ignore */ }
    apply();
  };
  apply();
  preference.addEventListener('change', () => { if (root.dataset.theme === 'system') paint('system'); });
  window.talkbyteAppearance = { options, themes: Object.keys(canvases), accountTheme, read, write, clear };
}
