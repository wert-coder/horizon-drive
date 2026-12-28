/* Horizon Drive — Telemetry UI direction (2026-12-28)
   screens-menu.js: title, mode select, garage, lobby. */
(function () {
  const I = window.icon;

  /* ══════════════════════════════════════════════════════════════════════
     TITLE
     ══════════════════════════════════════════════════════════════════════ */
  window.Screens.title = function () {
    const row = (idx, label, tag, opts) => {
      opts = opts || {};
      return `<button type="button" class="mrow${opts.primary ? ' mrow-primary' : ''}${opts.focus ? ' is-focus' : ''}" data-action="${opts.action || ''}">
        <span class="m-idx">${idx}</span>
        <span class="m-main"><span class="m-label">${label}</span>${opts.sub ? `<span class="m-sub">${opts.sub}</span>` : ''}</span>
        <span class="m-tag">${tag}</span>
        <span class="m-arr">${I('chevronRight', 'icon-sm')}</span>
      </button>`;
    };
    const actions = [
      row('02', 'New Drive', 'Fresh start', { action: 'new' }),
      row('03', 'Garage', '4 vehicles', { action: 'garage' }),
      row('04', 'Settings', 'System', { action: 'settings' })
    ].join('');
    const modes = [
      row('05', 'Endless Highway', 'No finish', { action: 'endless' }),
      row('06', 'Horizon Sprint', '10 gates', { action: 'sprint' }),
      row('07', 'Time Trial', '3 laps', { action: 'trial' }),
      row('08', 'Multiplayer', 'Up to 8', { action: 'multiplayer' })
    ].join('');

    return `
<div class="screen title-screen">
  ${backdrop('title', 'scrim-left')}
  <div class="title-wrap">
    <div class="title-main">
      <div class="meta-rule">
        <span class="meta-left"><span class="dot dot-accent"></span> HORIZON DRIVE <i>/ OPEN WORLD</i></span>
        <span>v0.8 · Solo / Online</span>
      </div>
      <h1 class="wordmark"><span class="w1">Horizon</span><span class="w2">Drive</span></h1>
      <div class="tagline">Endless roads. Zero limits.</div>
      <nav class="title-menu" aria-label="Main menu">
        ${row('01', 'Continue', 'Autosave', { primary: true, focus: true, sub: 'Free Roam · 12:34 · Horizon GT', action: 'continue' })}
        <div class="title-group title-actions">${actions}</div>
        <div class="title-group title-modes">${modes}</div>
      </nav>
      <div class="title-foot">
        ${hints([[['↑', '↓'], 'Select'], [['Enter'], 'Confirm'], [['Esc'], 'Back']])}
        <span class="title-version"><span class="dot dot-gain"></span>Autosave on</span>
      </div>
    </div>
  </div>
  <aside class="panel title-rail" aria-label="Current vehicle">
    <div>
      <div class="rail-label">Current vehicle</div>
      <div class="rail-car">Horizon GT</div>
      <div class="rail-meta">Sports coupe · Solar Red</div>
    </div>
    <div class="rail-stats">
      <div><div class="rail-label">Top speed</div><div class="rail-num tnum">175<small>km/h</small></div></div>
      <div><div class="rail-label">Weight</div><div class="rail-num tnum">1,280<small>kg</small></div></div>
      <div><div class="rail-label">Best lap</div><div class="rail-num tnum">0:55.512</div></div>
    </div>
  </aside>
</div>`;
  };

  /* ══════════════════════════════════════════════════════════════════════
     MODE SELECT
     ══════════════════════════════════════════════════════════════════════ */
  window.Screens.modeselect = function () {
    const rows = [
      ['endless', '01', 'road', 'Endless Highway', 'No finish · Score run', 'Infinite'],
      ['sprint', '02', 'flag', 'Horizon Sprint', '10 gates · Point to point', '10 gates'],
      ['trial', '03', 'timer', 'Time Trial', '3 laps · Horizon Ring', '3 laps'],
      ['multiplayer', '04', 'users', 'Multiplayer', 'Up to 8 · Online race', 'Up to 8']
    ];
    return `
<div class="screen">
  ${backdrop('circuit', 'scrim-left')}
  <div class="page-pad">
    <div class="page-head">
      <button type="button" class="btn btn-icon back-btn" data-action="back" aria-label="Back">${I('chevronLeft')}</button>
      <div class="page-titles">
        <div class="eyebrow">Play</div>
        <h1>Choose Mode</h1>
        <div class="head-sub">Pick a way to drive. You can change mode from the pause menu.</div>
      </div>
    </div>
    <div class="mode-grid">
      <div class="panel mode-list" role="listbox" aria-label="Modes">
        ${rows.map(([id, idx, ic, name, sub, tag]) => `
          <button type="button" class="mrow${id === 'trial' ? ' is-focus' : ''}" role="option" aria-selected="${id === 'trial'}" data-mode="${id}">
            <span class="m-idx">${idx}</span>
            <span class="m-main"><span class="m-label">${name}</span><span class="m-sub">${sub}</span></span>
            <span class="m-tag">${tag}</span>
            <span class="m-arr">${I('chevronRight', 'icon-sm')}</span>
          </button>`).join('')}
      </div>
      <section class="panel mode-detail" aria-label="Time Trial details">
        <div class="mode-detail-head">
          <div class="mode-detail-title">
            <div class="eyebrow eyebrow-accent">Closed circuit</div>
            <h2>Time Trial</h2>
            <p class="mode-desc">Three laps of Horizon Ring against the clock. Your best lap and best total are saved automatically.</p>
          </div>
          <div class="mode-glyph" aria-hidden="true">${trackSvg('ring')}</div>
        </div>
        <div class="mode-facts">
          <div class="fact"><div class="fact-label">Laps</div><div class="fact-val tnum">3</div></div>
          <div class="fact"><div class="fact-label">Circuit</div><div class="fact-val">Horizon Ring</div></div>
          <div class="fact"><div class="fact-label">Your best</div><div class="fact-val tnum">2:48.312</div></div>
          <div class="fact"><div class="fact-label">Best lap</div><div class="fact-val tnum">0:55.512</div></div>
        </div>
        <div class="mode-tip">${I('info')}<span>Solo run against the clock. Saves your best lap and best total when the session ends.</span></div>
        <div class="mode-actions">
          <button type="button" class="btn btn-primary" data-action="start-trial">${I('play')} Start Time Trial ${I('arrowRight', 'icon-sm')}</button>
          <button type="button" class="btn btn-ghost" data-action="garage">${I('car')} Change vehicle</button>
        </div>
      </section>
    </div>
  </div>
</div>`;
  };

  /* ══════════════════════════════════════════════════════════════════════
     GARAGE
     ══════════════════════════════════════════════════════════════════════ */
  const VEHICLES = [
    { id: 'hatch', name: 'Pulse Hatch', cls: 'Compact hatchback', desc: 'Light and nimble city hatch. Easy to place and forgiving at low speed.', speed: 145, weight: 1050 },
    { id: 'gt', name: 'Horizon GT', cls: 'Sports coupe', desc: 'Balanced coupe and the handling baseline for the roster. Quick to rotate, hard to unsettle.', speed: 175, weight: 1280 },
    { id: 'muscle', name: 'Ridgeback GT', cls: 'Muscle coupe', desc: 'Long-legged muscle coupe. Big top speed, heavy in the corners.', speed: 205, weight: 1560 },
    { id: 'trail', name: 'Trailhawk 4x4', cls: 'Pickup / SUV', desc: 'Slow but tough; best off-road grip and shoves smaller cars.', speed: 125, weight: 1900 }
  ];
  const PAINTS = [
    ['Solar Red', '#d21f2b'], ['Midnight Blue', '#1a3d66'], ['Pearl White', '#e2e5e8'], ['Obsidian', '#1c2026'],
    ['Titanium', '#8d9aa5'], ['Signal Amber', '#d8a018'], ['British Green', '#1d5c4b'], ['Violet', '#5b3590']
  ];
  const SELECTED_PAINT = 'Solar Red';

  window.Screens.garage = function () {
    const car = VEHICLES[1];
    const stats = [['Acceleration', 76], ['Handling', 82], ['Braking', 78]];
    return `
<div class="screen">
  ${backdrop('garage', 'scrim-garage')}
  <div class="page-pad garage-pad">
    <div class="page-head">
      <button type="button" class="btn btn-icon back-btn" data-action="back" aria-label="Back">${I('chevronLeft')}</button>
      <div class="page-titles">
        <div class="eyebrow">Vehicles</div>
        <h1>Garage</h1>
        <div class="head-sub">Four vehicles, eight paints. Changes are saved automatically.</div>
      </div>
      <div class="spacer"></div>
      <span class="chip chip-gain">${I('check')} Saved</span>
    </div>
    <div class="garage-cols">
      <aside class="panel garage-list" aria-label="Vehicle list">
        <div class="panel-head"><h2>Vehicles</h2><span class="chip">4 cars</span></div>
        <div class="vehicle-rows">
          ${VEHICLES.map((v) => `
            <button type="button" class="vrow${v.id === car.id ? ' is-selected' : ''}" data-vehicle="${v.id}" aria-pressed="${v.id === car.id}">
              <span class="v-main"><span class="v-name">${v.name}</span><span class="v-class">${v.cls}</span></span>
              <span class="v-speed tnum">${v.speed}<small>km/h</small></span>
            </button>`).join('')}
        </div>
        <p class="garage-desc">${car.desc}</p>
        <div class="garage-facts">
          <div class="fact"><div class="fact-label">Top speed</div><div class="fact-val tnum">${car.speed}<small>km/h</small></div></div>
          <div class="fact"><div class="fact-label">Weight</div><div class="fact-val tnum">${car.weight.toLocaleString('en-US')}<small>kg</small></div></div>
        </div>
      </aside>
      <aside class="panel garage-info" aria-label="Selected vehicle">
        <div class="eyebrow eyebrow-accent">Selected vehicle</div>
        <div><h2>${car.name}</h2><div class="v-sub">${car.cls} · All-rounder</div></div>
        <div class="stat-bars">
          ${stats.map(([k, v]) => `
            <div class="stat"><span class="k">${k}</span><div class="meter-track"><i style="width:${v}%"></i></div><span class="v tnum">${v}</span></div>`).join('')}
        </div>
        <div class="paint-block">
          <div class="paint-head"><span class="rail-label">Paint</span><span class="paint-name">${SELECTED_PAINT}</span></div>
          <div class="swatches" role="group" aria-label="Paint colour">
            ${PAINTS.map(([name, hex]) => `
              <button type="button" class="swatch${name === SELECTED_PAINT ? ' is-on' : ''}" style="background:${hex}" aria-label="${name}" aria-pressed="${name === SELECTED_PAINT}"></button>`).join('')}
          </div>
        </div>
        <div class="garage-actions">
          <button type="button" class="btn btn-primary" data-action="drive">${I('play')}<span>Drive ${car.name}</span>${I('arrowRight', 'icon-sm')}</button>
        </div>
      </aside>
    </div>
  </div>
</div>`;
  };

  /* ══════════════════════════════════════════════════════════════════════
     LOBBY
     ══════════════════════════════════════════════════════════════════════ */
  window.Screens.lobby = function () {
    const players = [
      { initials: 'QC', name: 'QuickCat', you: true, host: true, state: 'ready' },
      { initials: 'MI', name: 'Mira', state: 'ready' },
      { initials: 'DE', name: 'Deniz', state: 'wait' }
    ];
    const tagsFor = (p) => {
      const out = [];
      if (p.host) out.push(`<span class="ptag host">${I('crown')}Host</span>`);
      if (p.state === 'ready') out.push(`<span class="ptag ready">${I('check')}Ready</span>`);
      if (p.state === 'wait') out.push(`<span class="ptag wait">${I('timer')}Not ready</span>`);
      return out.join('');
    };
    return `
<div class="screen">
  ${backdrop('drive', 'scrim-full')}
  <div class="page-pad">
    <div class="page-head">
      <button type="button" class="btn btn-icon back-btn" data-action="back" aria-label="Back">${I('chevronLeft')}</button>
      <div class="page-titles">
        <div class="eyebrow">Multiplayer</div>
        <h1>Lobby</h1>
        <div class="head-sub">Private room. Share the code so friends can join.</div>
      </div>
      <div class="spacer"></div>
      <span class="chip chip-gain">${I('wifi')} Connected · 32 ms</span>
    </div>
    <div class="lobby-grid">
      <section class="panel lobby-panel" aria-label="Room">
        <div class="panel-head"><h2>Room</h2><span class="chip">${I('users')} 3 / 8 players</span></div>
        <div class="room-code-row">
          <div><div class="room-code-label">Room code</div><div class="room-code tnum">K7M2Q</div></div>
          <button type="button" class="btn btn-sm" data-action="copy-code">${I('copy')} Copy code</button>
        </div>
        <div class="lobby-players">
          ${players.map((p) => `
            <div class="player-slot${p.you ? ' is-you' : ''}">
              <span class="player-avatar">${p.initials}</span>
              <span class="player-meta"><span class="player-name">${p.name}</span><span class="player-sub">${p.you ? 'You · host' : p.state === 'ready' ? 'Ready to race' : 'Choosing setup'}</span></span>
              ${tagsFor(p)}
            </div>`).join('')}
          ${Array.from({ length: 5 }).map(() => `
            <div class="player-slot is-empty">
              <span class="player-avatar">${I('plus', 'icon-sm')}</span>
              <span class="player-meta"><span class="player-name muted">Open seat</span></span>
            </div>`).join('')}
        </div>
        <div class="paint-block">
          <div class="paint-head"><span class="rail-label">Paint</span><span class="paint-name">${SELECTED_PAINT}</span></div>
          <div class="swatches" role="group" aria-label="Paint colour">
            ${PAINTS.map(([name, hex]) => `
              <button type="button" class="swatch${name === SELECTED_PAINT ? ' is-on' : ''}" style="background:${hex}" aria-label="${name}" aria-pressed="${name === SELECTED_PAINT}"></button>`).join('')}
          </div>
        </div>
      </section>

      <section class="panel lobby-panel" aria-label="Your setup">
        <div class="panel-head"><h2>Your setup</h2><span class="chip">Car 2 of 8</span></div>
        <div class="lobby-setup">
          <div class="lobby-field">
            <div class="field-label">Driver name</div>
            <div class="field is-focus">${I('users')}<span class="field-value">QuickCat</span><span class="caret"></span></div>
            <div class="field-help">${I('info')} Shown to other drivers in the lobby and results. 12 characters max.</div>
          </div>
          <div class="setup-row">
            <div><div class="set-name">Laps</div><div class="set-desc">Race distance on Horizon Ring</div></div>
            <div class="seg" role="group" aria-label="Laps">
              <button type="button" class="seg-opt" aria-pressed="false">3</button>
              <button type="button" class="seg-opt is-on" aria-pressed="true">5</button>
              <button type="button" class="seg-opt" aria-pressed="false">7</button>
            </div>
          </div>
          <div class="lobby-car">
            ${I('car')}
            <div class="truncate" style="flex:1;min-width:0"><div class="set-name">Horizon GT</div><div class="set-desc">Sports coupe · Solar Red</div></div>
            <button type="button" class="btn btn-sm" data-action="change-car">Change</button>
          </div>
          <div class="lobby-track">
            ${trackSvg('ring')}
            <div class="truncate">
              <div class="eyebrow eyebrow-accent">Circuit</div>
              <div class="lobby-track-name">Horizon Ring</div>
              <div class="lobby-track-meta">3.2 km · Clockwise · Best lap 0:55.512</div>
            </div>
          </div>
          <div class="lobby-note">${I('warning')} Waiting for Deniz to ready up. The host can start when all drivers are ready.</div>
        </div>
        <div class="lobby-actions">
          <button type="button" class="btn btn-ghost" data-action="mp-leave">${I('chevronLeft')} Leave</button>
          <span class="spacer"></span>
          <button type="button" class="btn btn-toggle-on" data-action="mp-ready" aria-pressed="true">${I('check')} Ready</button>
          <button type="button" class="btn btn-primary" data-action="mp-start" disabled>${I('lock')} Start race</button>
        </div>
      </section>
    </div>
  </div>
</div>`;
  };
})();
