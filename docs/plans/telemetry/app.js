/* app.js — picks the screen from ?screen=, sets layout + scale, renders. */
(function () {
  const params = new URLSearchParams(location.search);
  const name = params.get('screen') || 'title';
  const stage = document.getElementById('stage');

  function applyEnv() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const forced = params.get('layout');
    const phone = forced ? forced === 'phone' : window.matchMedia('(max-height: 520px) and (orientation: landscape)').matches;
    document.documentElement.dataset.layout = phone ? 'phone' : 'desktop';
    if (phone) {
      document.documentElement.style.setProperty('--u', '1');
    } else {
      const u = Math.min(1.5, Math.max(0.75, Math.min(w / 1920, h / 1080)));
      document.documentElement.style.setProperty('--u', u.toFixed(4));
    }
    const hud = params.get('hud');
    document.documentElement.style.setProperty('--hud-scale', hud ? String(Number(hud) / 100) : '1');
  }

  function render() {
    applyEnv();
    const fn = window.Screens && window.Screens[name];
    if (!fn) {
      stage.innerHTML = `<div class="screen"><div class="confirm-wrap"><div class="panel modal"><h2>Unknown screen: ${name}</h2></div></div></div>`;
      return;
    }
    stage.innerHTML = fn();
    document.title = 'Horizon Drive — ' + name;
    window.__SCREEN_READY__ = true;
  }

  window.addEventListener('resize', render);
  render();
})();
