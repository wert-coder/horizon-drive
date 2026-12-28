/* Horizon Drive — Telemetry UI direction (2026-12-28)
   screens-race.js: HUD variants, pause, confirm dialogs, results, game over. */
(function () {
  const I = window.icon;

  /* ── HUD pieces ─────────────────────────────────────────────────────── */
  function hudMeter(label, iconName, value, tone) {
    const fillCls = tone === 'accent' ? '' : tone === 'gain' ? 'gain' : tone === 'warning' ? 'warn' : 'danger';
    const headCls = tone === 'warning' ? ' warn' : tone === 'danger' ? ' danger' : '';
    return `<div class="hud-meter">
      <div class="hud-meter-head${headCls}"><span class="lbl">${I(iconName)} ${label}</span><span class="val tnum">${value}%</span></div>
      <div class="hud-bar${fillCls ? ' ' + fillCls : ''}"><i style="width:${value}%"></i></div>
    </div>`;
  }

  function hudTL(v, O) {
    if (v === 'free') return '';
    if (v === 'endless') {
      return `<div class="hud-panel hud-tl-race hud-tl-endless">
        <div class="hud-cell"><div class="hud-l">Distance</div><div class="hud-v tnum hot">12.4<em>km</em></div></div>
        <div class="hud-cell"><div class="hud-l">Score</div><div class="hud-v tnum">18,450</div></div>
        <div class="hud-cell c-last"><div class="hud-l">Best</div><div class="hud-v tnum">21,300</div></div>
      </div>`;
    }
    return `<div class="hud-panel hud-tl-race">
      <div class="hud-cell"><div class="hud-l">Position</div><div class="hud-v tnum hot">${O.pos}<em>/ ${O.of}</em></div></div>
      <div class="hud-cell"><div class="hud-l">Lap</div><div class="hud-v tnum">${O.lap}<em>/ ${O.laps}</em></div></div>
      <div class="hud-cell c-last"><div class="hud-l">Checkpoint</div><div class="hud-v tnum">${O.cp}<em>/ 10</em></div></div>
    </div>`;
  }

  function hudTC(v, O) {
    if (!O.time) return '';
    const d = O.delta;
    const delta = d
      ? `<span class="hud-delta ${d.tone}">${d.icon ? I(d.icon, 'icon-sm') : ''}<span class="tnum">${d.text}</span></span>`
      : '';
    return `<div class="hud-panel hud-timer-card">
      <span class="hud-live" aria-hidden="true"></span>
      <span class="hud-timer tnum">${O.time}</span>
      ${delta}
    </div>`;
  }

  function hudTR(v, O) {
    const hideOpponents = v === 'free' || v === 'endless';
    return `<div class="hud-panel hud-map">
        <div class="hud-map-head"><span>${O.mapLabel}</span><b>${O.mapTag}</b></div>
        ${trackSvg(O.mapKind, { hideOpponents })}
      </div>
      <button type="button" class="hud-pause" aria-label="Pause" data-action="pause">${I('pause')}</button>`;
  }

  function hudBR(O) {
    return `<div class="hud-panel hud-speed">
      <div class="hud-speed-main">
        <div class="hud-speed-num tnum">${O.speed}</div>
        <div class="hud-speed-side">
          <div class="hud-unit">km/h</div>
          <div class="hud-gear-row">
            <span class="hud-gear tnum">${O.gear}</span>
            <span class="hud-mode-tag">${O.modeTag}</span>
          </div>
        </div>
      </div>
      <div class="hud-meters">
        ${hudMeter('Boost', 'bolt', O.boost, 'accent')}
        ${O.damage != null ? hudMeter('Damage', 'shield', O.damage, O.damage >= 60 ? 'danger' : 'warning') : ''}
      </div>
    </div>`;
  }

  function hudToast(O) {
    if (!O.toast) return '';
    const t = O.toast;
    const danger = t.tone === 'danger';
    const info = t.tone === 'info';
    const cls = `toast${danger ? ' toast-danger' : info ? ' toast-info' : ''}`;
    const ic = t.icon || (danger ? 'warning' : info ? 'info' : 'flag');
    const subCls = `toast-sub${danger ? ' danger' : t.subTone ? ' ' + t.subTone : ''}`;
    return `<div class="hud-bc"><div class="${cls}">
      ${I(ic)}<span>${t.text}</span>${t.sub ? `<span class="${subCls}">${t.sub}</span>` : ''}
    </div></div>`;
  }

  function hudTouch() {
    return `<div class="hud-touch">
      <div class="touch-layer">
        <div class="touch-steer">
          <button type="button" class="tbtn tbtn-steer" aria-label="Steer left">${I('chevronLeft')}<span>Left</span></button>
          <button type="button" class="tbtn tbtn-steer" aria-label="Steer right">${I('chevronRight')}<span>Right</span></button>
        </div>
        <div class="touch-aux">
          <button type="button" class="tbtn tbtn-aux is-boost" aria-label="Boost">${I('bolt')}<span>Boost</span></button>
          <button type="button" class="tbtn tbtn-aux" aria-label="Drift">${I('wheel')}<span>Drift</span></button>
        </div>
        <div class="touch-pedals">
          <button type="button" class="tbtn tbtn-brake" aria-label="Brake">${I('arrowDown')}<span>Brake</span></button>
          <button type="button" class="tbtn tbtn-gas" aria-label="Accelerate">${I('arrowUp')}<span>Gas</span></button>
        </div>
      </div>
    </div>`;
  }

  const HUD_DATA = {
    race: {
      pos: 3, of: 8, lap: 2, laps: 3, cp: 4, time: '1:24.386',
      delta: { tone: 'gain', icon: 'arrowDown', text: '−0.412' },
      mapLabel: 'HORIZON RING', mapTag: 'LAP 2/3', mapKind: 'ring',
      speed: 182, gear: 4, boost: 64, damage: 18, modeTag: 'Time Trial',
      toast: { tone: 'event', icon: 'flag', text: 'CHECKPOINT 4 / 10', sub: '−0.412', subTone: 'gain' }
    },
    free: {
      time: null, mapLabel: 'SILVER COAST', mapTag: 'FREE ROAM', mapKind: 'free',
      speed: 96, gear: 3, boost: 72, damage: null, modeTag: 'Free roam',
      toast: { tone: 'info', icon: 'mapPin', text: 'Silver Coast', sub: 'Free Roam · 12:34' }
    },
    endless: {
      time: '02:41.508', delta: { tone: 'muted', text: 'Best 02:38.204' },
      mapLabel: 'HIGHWAY', mapTag: 'SCORE RUN', mapKind: 'endless',
      speed: 214, gear: 5, boost: 38, damage: 62, modeTag: 'Endless',
      toast: { tone: 'event', icon: 'flag', text: '5 KM STREAK', sub: '+500', subTone: 'gain' }
    },
    danger: {
      pos: 3, of: 8, lap: 2, laps: 3, cp: 4, time: '1:24.386',
      delta: { tone: 'warn', icon: 'arrowUp', text: '+0.847' },
      mapLabel: 'HORIZON RING', mapTag: 'LAP 2/3', mapKind: 'ring',
      speed: 54, gear: 1, boost: 12, damage: 42, modeTag: 'Time Trial',
      toast: { tone: 'danger', icon: 'warning', text: 'WRONG WAY', sub: 'TURN AROUND' }
    },
    countdown: {
      pos: 4, of: 8, lap: 1, laps: 3, cp: 0, time: '0:00.000',
      delta: { tone: 'muted', text: 'Best 1:25.120' },
      mapLabel: 'HORIZON RING', mapTag: 'LAP 1/3', mapKind: 'ring',
      speed: 0, gear: 1, boost: 100, damage: null, modeTag: 'Time Trial',
      center: { num: '3', label: 'Get ready' }
    }
  };

  function hudLayer(v) {
    const O = HUD_DATA[v];
    return `<div class="hud-layer">
      <div class="hud-cluster hud-tl">${hudTL(v, O)}</div>
      <div class="hud-cluster hud-tc">${hudTC(v, O)}</div>
      <div class="hud-cluster hud-tr">${hudTR(v, O)}</div>
      <div class="hud-cluster hud-br">${hudBR(O)}</div>
      ${hudToast(O)}
      ${O.center ? `<div class="hud-center"><div class="hud-countdown-board"><div class="hud-countdown tnum">${O.center.num}</div><div class="hud-countdown-label">${O.center.label}</div></div></div>` : ''}
      ${hudTouch()}
    </div>`;
  }

  function hudScreen(v, bg, scrim) {
    return `<div class="screen">${backdrop(bg, scrim || 'scrim-hud')}${hudLayer(v)}</div>`;
  }

  window.Screens.hud = () => hudScreen('race', 'circuit');
  window.Screens['hud-free'] = () => hudScreen('free', 'drive');
  window.Screens['hud-endless'] = () => hudScreen('endless', 'endless');
  window.Screens['hud-danger'] = () => hudScreen('danger', 'circuit');
  window.Screens['hud-countdown'] = () => hudScreen('countdown', 'circuit');

  /* ── Pause ──────────────────────────────────────────────────────────── */
  window.Screens.pause = function () {
    return `
<div class="screen">
  ${backdrop('circuit', 'scrim-modal')}
  <div class="pause-wrap">
    <div class="panel pause-main" role="dialog" aria-label="Paused">
      <div class="pause-head">
        <span class="pause-mark">${I('pause')}</span>
        <div><div class="eyebrow">Time Trial · Horizon Ring</div><h1>Paused</h1></div>
      </div>
      <div class="pause-context">
        <span class="chip">${I('flag')} Lap 2 / 3</span>
        <span class="chip">${I('timer')} 1:24.386</span>
        <span class="chip">${I('trophy')} Best 2:48.312</span>
      </div>
      <div class="pause-actions">
        <button type="button" class="btn btn-primary is-focus" data-action="resume">${I('play')} Resume <span class="key">Esc</span></button>
        <button type="button" class="btn" data-action="restart">${I('retry')} Restart run <span class="key">R</span></button>
        <button type="button" class="btn" data-action="settings">${I('settings')} Settings</button>
        <button type="button" class="btn btn-danger-ghost" data-action="quit">${I('home')} Quit to title</button>
      </div>
      <div class="pause-note">${I('info')} Quitting asks for confirmation. Progress since the last checkpoint is lost.</div>
    </div>
    <aside class="panel pause-summary" aria-label="Current run">
      <div class="eyebrow">Current run</div>
      <div class="summary-grid">
        <div class="fact"><div class="fact-label">Position</div><div class="fact-val tnum">3 <small>/ 8</small></div></div>
        <div class="fact"><div class="fact-label">Lap</div><div class="fact-val tnum">2 <small>/ 3</small></div></div>
        <div class="fact"><div class="fact-label">Best lap</div><div class="fact-val tnum">1:25.120</div></div>
        <div class="fact"><div class="fact-label">Last lap</div><div class="fact-val tnum">1:24.386</div></div>
      </div>
      <div class="pause-mp-note">${I('info')} In multiplayer the race keeps running while paused. A warning stays on screen and Resume is the default action.</div>
    </aside>
  </div>
</div>`;
  };

  /* ── Confirm dialogs ────────────────────────────────────────────────── */
  window.Screens.confirm = function () {
    return `
<div class="screen">
  ${backdrop('circuit', 'scrim-modal')}
  <div class="confirm-wrap">
    <div class="modal" role="alertdialog" aria-modal="true" aria-label="Quit to title">
      <div class="eyebrow eyebrow-danger">Quit race</div>
      <h2>Quit to title?</h2>
      <p>Your Time Trial session will end. Progress since the last checkpoint is lost.</p>
      <div class="modal-warn">${I('warning')}<span>Quitting ends this run and returns to the title screen. Saved best times stay intact.</span></div>
      <div class="modal-actions">
        <button type="button" class="btn is-focus" data-action="cancel">Cancel</button>
        <button type="button" class="btn btn-danger" data-action="quit-confirm">${I('home')} Quit to title</button>
      </div>
    </div>
  </div>
</div>`;
  };

  window.Screens['confirm-clear'] = function () {
    return `
<div class="screen">
  ${backdrop('title', 'scrim-modal')}
  <div class="confirm-wrap">
    <div class="modal" role="alertdialog" aria-modal="true" aria-label="Clear save data">
      <div class="eyebrow eyebrow-danger">Save data</div>
      <h2>Clear save data?</h2>
      <p>This removes your best times, lap records, paint choices and settings, and returns the game to its default state.</p>
      <div class="modal-warn">${I('warning')}<span>This cannot be undone. Cancel keeps all of your data.</span></div>
      <div class="modal-actions">
        <button type="button" class="btn is-focus" data-action="cancel">Cancel</button>
        <button type="button" class="btn btn-danger" data-action="clear-confirm">${I('trash')} Clear save data</button>
      </div>
    </div>
  </div>
</div>`;
  };

  /* ── Results ────────────────────────────────────────────────────────── */
  window.Screens.results = function () {
    const rows = [
      ['1', 'QuickCat', '2:48.312', '0:55.512', { you: true, fastest: true, win: true }],
      ['2', 'Mira', '+0.412', '0:55.640', {}],
      ['3', 'Deniz', '+1.204', '0:55.803', {}],
      ['4', 'Rio', '+3.980', '0:56.221', {}],
      ['5', 'Sam', '+6.221', '0:56.640', {}],
      ['6', 'Alex', '+9.014', '0:57.102', {}],
      ['7', 'Kai', '+12.440', '0:57.315', {}],
      ['8', 'Noor', '+18.907', '0:58.040', {}]
    ];
    return `
<div class="screen">
  ${backdrop('circuit', 'scrim-full')}
  <div class="page-pad results-pad">
    <div class="page-head">
      <div class="page-titles">
        <div class="eyebrow eyebrow-accent">Time Trial · Horizon Ring · 3 laps</div>
        <h1>Race Complete</h1>
        <div class="head-sub">Clean run. Your best lap and best total were saved.</div>
      </div>
      <div class="spacer"></div>
      <span class="chip chip-gain">${I('check')} Results saved</span>
    </div>
    <div class="results-grid">
      <section class="panel results-table" aria-label="Race standings">
        <div class="rt-head"><span>Pos</span><span>Driver</span><span>Time / Gap</span><span>Best lap</span></div>
        ${rows.map(([pos, name, time, best, meta]) => `
          <div class="rrow${meta.you ? ' is-you' : ''}">
            <span class="r-pos tnum">${meta.win ? I('trophy', 'icon-sm') : ''}${pos}</span>
            <span class="r-name"><b>${name}</b>${meta.you ? '<span class="you-tag">You</span>' : ''}</span>
            <span class="r-total tnum">${time}</span>
            <span class="r-best tnum">${meta.fastest ? `<span class="fast-tag">${I('bolt', 'icon-sm')}${best}</span>` : best}</span>
          </div>`).join('')}
      </section>
      <aside class="panel results-summary" aria-label="Your result">
        <div><span class="chip chip-gain">${I('arrowUp')} New best total</span></div>
        <div class="res-pos"><span class="res-pos-num tnum">1<sup>st</sup></span><span class="res-pos-of">of 8 drivers<br>Time Trial</span></div>
        <div class="res-total"><span class="eyebrow">Total time</span><span class="total-val tnum">2:48.312</span></div>
        <div class="res-kv"><span class="k">Best lap</span><span class="v tnum c-gain">${I('bolt', 'icon-sm')} 0:55.512</span></div>
        <div class="res-kv previous"><span class="k">Previous best</span><span class="v tnum">2:49.040</span></div>
        <div class="res-kv extra"><span class="k">Improvement</span><span class="v tnum c-gain">−0.728</span></div>
        <div class="res-actions">
          <button type="button" class="btn btn-primary is-focus" data-action="restart">${I('retry')} Race Again</button>
          <button type="button" class="btn" data-action="garage">${I('car')} Garage</button>
          <button type="button" class="btn btn-ghost" data-action="title">${I('home')} Title</button>
        </div>
      </aside>
    </div>
    <div class="page-foot">
      ${hints([[['Enter'], 'Race again'], [['Esc'], 'Title']])}
    </div>
  </div>
</div>`;
  };

  /* ── Game over ──────────────────────────────────────────────────────── */
  window.Screens.gameover = function () {
    return `
<div class="screen">
  ${backdrop('endless', 'scrim-modal')}
  <div class="page-pad gameover-pad">
    <div class="panel gameover-main" role="alertdialog" aria-label="Run over">
      <div class="go-head">
        <span class="go-mark">${I('danger')}</span>
        <div><div class="eyebrow">Endless Highway</div><h1>Run Over</h1></div>
      </div>
      <div class="go-reason">${I('warning')} Engine destroyed — 100% damage</div>
      <div class="go-stats">
        <div class="go-stat"><div class="k">Distance</div><div class="v tnum">12.4<small>km</small></div></div>
        <div class="go-stat"><div class="k">Score</div><div class="v tnum">18,450</div></div>
        <div class="go-stat"><div class="k">Top speed</div><div class="v tnum">214<small>km/h</small></div></div>
        <div class="go-stat"><div class="k">Near misses</div><div class="v tnum">7</div></div>
      </div>
      <div class="go-best">${I('info')}<span>Personal best 21,300 — 2,850 short. <span class="muted">Chain near misses to climb.</span></span></div>
      <div class="go-actions">
        <button type="button" class="btn btn-primary is-focus" data-action="gameover-restart">${I('retry')}<span>Retry run</span><span class="key opt">Enter</span></button>
        <button type="button" class="btn" data-action="garage">${I('car')} Garage</button>
        <button type="button" class="btn btn-ghost" data-action="gameover-title">${I('home')} Title <span class="key opt">Esc</span></button>
      </div>
    </div>
  </div>
</div>`;
  };
})();
