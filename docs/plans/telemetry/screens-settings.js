/* Horizon Drive — Telemetry UI direction (2026-12-28)
   screens-settings.js: settings (Display, Accessibility, Audio, Controls). */
(function () {
  const I = window.icon;

  const slider = (pct) => `
    <div class="slider" role="slider" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}">
      <div class="slider-track"><div class="slider-fill" style="width:${pct}%"></div><div class="slider-thumb" style="left:${pct}%"></div></div>
    </div>`;

  const seg = (label, options, on) => `
    <div class="seg" role="group" aria-label="${label}">
      ${options.map((o) => `<button type="button" class="seg-opt${o === on ? ' is-on' : ''}" aria-pressed="${o === on}">${o}</button>`).join('')}
    </div>`;

  const sw = (on, text) => `
    <button type="button" class="switch-wrap" role="switch" aria-checked="${on}">
      <span class="switch${on ? ' on' : ''}"></span><span class="switch-state">${text || (on ? 'On' : 'Off')}</span>
    </button>`;

  const rowToggle = (name, desc, on, text) => `
    <div class="set-row">
      <div class="set-info"><div class="set-name">${name}</div><div class="set-desc">${desc}</div></div>
      <div class="set-ctl">${sw(on, text)}</div>
    </div>`;

  const rowSeg = (name, desc, label, options, on) => `
    <div class="set-row">
      <div class="set-info"><div class="set-name">${name}</div><div class="set-desc">${desc}</div></div>
      <div class="set-ctl">${seg(label, options, on)}</div>
    </div>`;

  const rowWide = (name, desc, pct, val, label) => `
    <div class="set-row wide">
      <div class="set-info"><div class="set-name">${name}</div><div class="set-desc">${desc}</div></div>
      <div class="set-ctl" aria-label="${label}">${slider(pct)}<span class="slider-val tnum">${val}</span></div>
    </div>`;

  window.Screens.settings = function () {
    return `
<div class="screen">
  ${backdrop('title', 'scrim-full')}
  <div class="page-pad settings-pad">
    <div class="page-head">
      <button type="button" class="btn btn-icon back-btn" data-action="back" aria-label="Back">${I('chevronLeft')}</button>
      <div class="page-titles">
        <div class="eyebrow">Options</div>
        <h1>Settings</h1>
        <div class="head-sub">Display, audio, controls and accessibility. Changes are saved automatically.</div>
      </div>
      <div class="spacer"></div>
      <span class="chip chip-gain">${I('check')} Saved</span>
    </div>

    <div class="settings-grid">
      <div class="set-col">
        <section class="panel set-panel" aria-label="Display">
          <div class="panel-head"><h2>${I('monitor')} Display</h2><span class="chip chip-quiet">5 options</span></div>
          ${rowSeg('Quality', 'Lower settings raise frame rate on older devices.', 'Quality', ['Performance', 'Quality'], 'Quality')}
          ${rowSeg('Camera view', 'Default driving camera.', 'Camera view', ['Chase', 'Far', 'Hood', 'Driver'], 'Chase')}
          ${rowWide('HUD scale', 'Scales HUD panels, speed and minimap · 80–130%', 40, '100%', 'HUD scale')}
          ${rowWide('Field of view', 'Chase camera angle · 50–85°', 51, '68°', 'Field of view')}
          ${rowWide('Day cycle', 'Real minutes per in-game day. Off freezes time.', 40, '24 min', 'Day cycle')}
        </section>
      </div>

      <div class="set-col">
        <section class="panel set-panel" aria-label="Accessibility">
          <div class="panel-head"><h2>${I('accessibility')} Accessibility</h2><span class="chip chip-quiet">3 options</span></div>
          ${rowToggle('Reduced motion', 'Fades only. Removes slides, pulses and animated transitions.', true)}
          ${rowToggle('High-contrast HUD', 'Stronger panel opacity and bolder HUD labels.', false)}
          ${rowToggle('Hold to boost', 'Boost charges while held instead of toggling.', false)}
        </section>
        <section class="panel set-panel" aria-label="Audio">
          <div class="panel-head"><h2>${I('volume')} Audio</h2><span class="chip chip-quiet">3 options</span></div>
          ${rowWide('Master volume', 'Overall game volume.', 80, '80%', 'Master volume')}
          ${rowWide('Effects', 'Engine, tyres, traffic and impacts.', 90, '90%', 'Effects')}
          ${rowWide('Music', 'Menu and cruise soundtrack.', 55, '55%', 'Music')}
        </section>
      </div>

      <div class="set-col">
        <section class="panel set-panel" aria-label="Controls">
          <div class="panel-head"><h2>${I('sliders')} Controls</h2><span class="chip chip-quiet">4 options</span></div>
          ${rowSeg('Units', 'Speed and distance readouts.', 'Units', ['km/h', 'mph'], 'km/h')}
          ${rowWide('Steering sensitivity', 'How quickly steering responds at speed.', 60, '60%', 'Steering sensitivity')}
          ${rowToggle('Camera shake', 'Impact and off-road camera movement.', true)}
          ${rowToggle('Racing line', 'Suggested braking line on circuit modes.', false)}
        </section>
        <section class="panel set-panel info-panel" aria-label="Settings help">
          <div class="panel-head"><h2>${I('info')} Good to know</h2><span class="chip chip-quiet">Help</span></div>
          <div class="settings-note">
            <div class="settings-note-row">${I('accessibility')}<span><b>Reduced motion</b> replaces slides and pulses with quick fades across menus and HUD.</span></div>
            <div class="settings-note-row">${I('gamepad')}<span><b>Keyboard, gamepad, mouse and touch</b> reach every control. Focus returns where you left it.</span></div>
            <div class="settings-note-row">${I('trash')}<span><b>Clear save data</b> always asks for confirmation before anything is removed.</span></div>
          </div>
        </section>
      </div>
    </div>

    <div class="settings-foot">
      <button type="button" class="btn btn-sm btn-danger-ghost" data-action="settings-clear">${I('trash')} Clear save data</button>
      ${hints([[['↑', '↓'], 'Navigate'], [['←', '→'], 'Adjust'], [['Esc'], 'Back']])}
      <span class="spacer"></span>
      <button type="button" class="btn btn-sm btn-ghost" data-action="settings-reset" aria-label="Reset defaults">${I('retry')} <span class="lbl-long">Reset defaults</span></button>
      <button type="button" class="btn btn-sm btn-primary" data-action="settings-done">${I('check')} Done</button>
    </div>
  </div>
</div>`;
  };
})();
