/* Horizon Drive — Telemetry UI direction (2026-12-28)
   screens-sheet.js: component & state sheet for design review. */
(function () {
  const I = window.icon;

  const swatch = (name, hex, on, focus, disabled) => `
    <button type="button" class="swatch${on ? ' is-on' : ''}${focus ? ' is-focus' : ''}${disabled ? ' is-disabled' : ''}" style="background:${hex}" aria-label="${name}" aria-pressed="${on ? 'true' : 'false'}"${disabled ? ' disabled' : ''}></button>`;

  const meter = (label, iconName, value, tone, pct) => {
    const head = tone === 'warning' ? ' warn' : tone === 'danger' ? ' danger' : '';
    const fill = tone === 'accent' ? '' : tone === 'warning' ? ' warn' : tone === 'danger' ? ' danger' : ' gain';
    return `<div class="hud-meter">
      <div class="hud-meter-head${head}"><span class="lbl">${I(iconName)} ${label}</span><span class="val tnum${tone === 'gain' ? ' c-gain' : ''}">${value}</span></div>
      <div class="hud-bar${fill}"><i style="width:${pct}%"></i></div>
    </div>`;
  };

  window.Screens.components = function () {
    return `
<div class="screen">
  ${backdrop('drive', 'scrim-full')}
  <div class="sheet">
    <div class="sheet-head">
      <h1>Components &amp; States</h1>
      <div class="sheet-sub"><b>Direction C · Telemetry</b> — one accent #ff6a3d · red danger · amber warning · green gain · 8px grid + 4px detail · 4px corners · 1px hairlines · 150–250 ms · reduced motion respected.</div>
    </div>
    <div class="sheet-grid">

      <div class="sheet-col">
        <div class="panel spec-card">
          <div class="spec-title"><span class="t">Type &amp; colour tokens</span><span class="n">Avenir Next UI · DIN Alternate data · tabular figures</span></div>
          <div class="type-row">
            <span class="tsample" style="font-size:48px">48</span>
            <span class="tsample" style="font-size:32px">32</span>
            <span class="tsample" style="font-size:24px">24</span>
            <span class="tsample" style="font-size:20px">20</span>
            <span class="tsample" style="font-size:16px">16</span>
            <span class="tsample" style="font-size:14px">14</span>
            <span class="tsample" style="font-size:12px">12 min</span>
            <span class="tsample" style="font-size:72px;margin-left:auto">182<em>km/h</em></span>
          </div>
          <div class="token-swatches">
            <span class="token-swatch"><i style="background:#ff6a3d"></i><b>Accent</b>#ff6a3d</span>
            <span class="token-swatch"><i style="background:#ff835c"></i><b>Accent hi</b>#ff835c</span>
            <span class="token-swatch"><i style="background:#ff8a8a"></i><b>Danger</b>#ff8a8a</span>
            <span class="token-swatch"><i style="background:#ffc56b"></i><b>Warning</b>#ffc56b</span>
            <span class="token-swatch"><i style="background:#55e39a"></i><b>Gain</b>#55e39a</span>
            <span class="token-swatch"><i style="background:#f3f3f0"></i><b>Text</b>#f3f3f0</span>
            <span class="token-swatch"><i style="background:#c9ccd0"></i><b>Text 2</b>#c9ccd0</span>
            <span class="token-swatch"><i style="background:#a8adb5"></i><b>Text 3</b>#a8adb5</span>
          </div>
          <div class="spec-note"><b>Worst-case contrast ≥ 4.5:1</b> against the lightest panel composite (glass over pure white). Accent-bright marks accent text on orange-tinted rows; colour is never the only signal.</div>
        </div>

        <div class="panel spec-card">
          <div class="spec-title"><span class="t">Buttons</span><span class="n">48px · primary 56px · icon 24px, 2px stroke</span></div>
          <div class="spec-row"><span class="spec-lab">Primary</span>
            <button type="button" class="btn btn-primary btn-sm">Default</button>
            <button type="button" class="btn btn-primary btn-sm is-hover">Hover</button>
            <button type="button" class="btn btn-primary btn-sm is-focus">Focus</button>
            <button type="button" class="btn btn-primary btn-sm is-pressed">Pressed</button>
            <button type="button" class="btn btn-primary btn-sm is-disabled" disabled>Disabled</button>
            <button type="button" class="btn btn-primary btn-sm is-loading">Loading</button>
          </div>
          <div class="spec-row"><span class="spec-lab">Secondary</span>
            <button type="button" class="btn btn-sm">Default</button>
            <button type="button" class="btn btn-sm is-hover">Hover</button>
            <button type="button" class="btn btn-sm is-focus">Focus</button>
            <button type="button" class="btn btn-sm is-pressed">Pressed</button>
            <button type="button" class="btn btn-sm is-disabled" disabled>${I('lock', 'icon-sm')} Disabled</button>
            <button type="button" class="btn btn-sm is-loading">Loading</button>
          </div>
          <div class="spec-row"><span class="spec-lab">Danger</span>
            <button type="button" class="btn btn-danger btn-sm">${I('trash', 'icon-sm')} Delete</button>
            <button type="button" class="btn btn-danger btn-sm is-hover">Hover</button>
            <button type="button" class="btn btn-danger btn-sm is-pressed">Pressed</button>
            <button type="button" class="btn btn-danger btn-sm is-disabled" disabled>Disabled</button>
            <span class="spacer"></span>
            <button type="button" class="btn btn-icon btn-sm" aria-label="Settings">${I('settings')}</button>
            <button type="button" class="btn btn-icon btn-sm is-hover" aria-label="Settings">${I('settings')}</button>
            <button type="button" class="btn btn-icon btn-sm is-focus" aria-label="Settings">${I('settings')}</button>
          </div>
          <div class="spec-note"><b>Focus:</b> 2px white ring, 2px offset — identical on every interactive element. <b>Loading</b> keeps its width; <b>disabled</b> stays readable and helper text says why.</div>
        </div>

        <div class="panel spec-card">
          <div class="spec-title"><span class="t">Chips &amp; meters</span><span class="n">icon + text · never colour alone</span></div>
          <div class="spec-row">
            <span class="chip chip-accent">${I('flag')} Race event</span>
            <span class="chip chip-gain">${I('check')} Saved</span>
            <span class="chip chip-warning">${I('warning')} Not ready</span>
            <span class="chip chip-danger">${I('danger')} Destroyed</span>
            <span class="chip">${I('users')} 3 / 8 players</span>
          </div>
          <div class="sheet-meters">
            ${meter('Boost', 'bolt', '64%', 'accent', 64)}
            ${meter('Damage', 'shield', '42%', 'warning', 42)}
            ${meter('Damage', 'shield', '88%', 'danger', 88)}
            ${meter('Gap to leader', 'check', '−0.412', 'gain', 72)}
          </div>
          <div class="spec-note">Bars carry label + value; warning and danger add an icon and a text state. <b>Damage stays hidden until damaged</b> — free roam shows Boost only.</div>
        </div>

        <div class="panel spec-card">
          <div class="spec-title"><span class="t">HUD corners</span><span class="n">centre stays clear</span></div>
          <div class="hud-map-diagram">
            <div class="hud-zone"><b>Top-left</b><span>Position · Lap · Checkpoint<br>or Distance · Score · Best</span></div>
            <div class="hud-zone"><b>Top-centre</b><span>Timer + split<br>delta green / amber</span></div>
            <div class="hud-zone"><b>Top-right</b><span>Minimap + Pause<br>220px map, 48px button</span></div>
            <div class="hud-zone"><b>Bottom-centre</b><span>One notification<br>danger &gt; event &gt; info</span></div>
            <div class="hud-zone"><b>Bottom-right</b><span>Speed 72px · Gear<br>Boost · Damage (when hit)</span></div>
            <div class="hud-zone"><b>Phone</b><span>Speed bottom-centre; touch left / right; Boost + Drift above steering</span></div>
          </div>
        </div>
      </div>

      <div class="sheet-col">
        <div class="panel spec-card">
          <div class="spec-title"><span class="t">Inputs &amp; fields</span><span class="n">48px high · icon + border + message</span></div>
          <div class="spec-grid2">
            <div><div class="field-label">Default</div><div class="field">${I('users')}<span class="field-value">QuickCat</span></div></div>
            <div><div class="field-label">Hover</div><div class="field is-hover">${I('users')}<span class="field-value">QuickCat</span></div></div>
            <div><div class="field-label">Focus</div><div class="field is-focus">${I('link')}<span class="field-value">K7M2Q</span><span class="caret"></span></div></div>
            <div><div class="field-label">Disabled</div><div class="field is-disabled">${I('lock')}<span class="field-value">Host only</span></div></div>
          </div>
          <div>
            <div class="field-label">Error</div>
            <div class="field is-error">${I('danger')}<span class="field-value">K7M2X</span></div>
            <div class="field-help error">${I('warning')} Room not found. Check the code and try again.</div>
          </div>
          <div class="spec-row">
            <button type="button" class="btn btn-sm">Try again</button>
            <button type="button" class="btn btn-sm is-loading">Joining…</button>
            <span class="spec-note" style="margin-left:auto">Error = icon + border + message.</span>
          </div>
        </div>

        <div class="panel spec-card">
          <div class="spec-title"><span class="t">Selection controls</span><span class="n">48px targets · 8px apart on touch</span></div>
          <div class="spec-row"><span class="spec-lab">Segmented</span>
            <div class="seg" style="height:40px">
              <button type="button" class="seg-opt is-on" style="height:34px">3 laps</button>
              <button type="button" class="seg-opt" style="height:34px">5 laps</button>
              <button type="button" class="seg-opt is-disabled" style="height:34px" disabled>7 laps</button>
              <button type="button" class="seg-opt is-focus" style="height:34px">Focus</button>
            </div>
          </div>
          <div class="spec-row"><span class="spec-lab">Slider</span>
            <div class="slider is-focus"><div class="slider-track"><div class="slider-fill" style="width:50%"></div><div class="slider-thumb" style="left:50%"></div></div></div>
            <span class="slider-val tnum">100%</span>
            <span class="spec-lab wide" style="margin-left:6px">Disabled</span>
            <div class="slider is-disabled"><div class="slider-track"><div class="slider-fill" style="width:30%"></div><div class="slider-thumb" style="left:30%"></div></div></div>
          </div>
          <div class="spec-row"><span class="spec-lab">Switch</span>
            <button type="button" class="switch-wrap" role="switch" aria-checked="true"><span class="switch on"></span><span class="switch-state">On</span></button>
            <button type="button" class="switch-wrap" role="switch" aria-checked="false"><span class="switch"></span><span class="switch-state">Off</span></button>
            <button type="button" class="switch-wrap is-focus" role="switch" aria-checked="true"><span class="switch on"></span><span class="switch-state">Focus</span></button>
            <button type="button" class="switch-wrap is-disabled" role="switch" aria-checked="false" disabled><span class="switch"></span><span class="switch-state">Disabled</span></button>
          </div>
          <div class="spec-row"><span class="spec-lab">Swatches</span>
            <div class="swatches">
              ${swatch('Solar Red', '#d21f2b', true, false, false)}
              ${swatch('Midnight Blue', '#1a3d66', false, false, false)}
              ${swatch('Pearl White', '#e2e5e8', false, true, false)}
              ${swatch('Obsidian', '#1c2026', false, false, false)}
              ${swatch('Signal Amber', '#d8a018', false, false, false)}
              ${swatch('Violet', '#5b3590', false, false, true)}
            </div>
            <span class="spec-note" style="margin-left:auto">Selected = orange ring · disabled = dim, no hover.</span>
          </div>
        </div>

        <div class="panel spec-card">
          <div class="spec-title"><span class="t">Selection &amp; navigation</span><span class="n">mouse · keyboard · gamepad · touch</span></div>
          <div class="sheet-rows">
            <button type="button" class="mrow"><span class="m-idx">01</span><span class="m-label">Default row</span><span class="m-tag">Idle</span><span class="m-arr">${I('chevronRight', 'icon-sm')}</span></button>
            <button type="button" class="mrow is-hover"><span class="m-idx">02</span><span class="m-label">Hover row</span><span class="m-tag">Pointer</span><span class="m-arr">${I('chevronRight', 'icon-sm')}</span></button>
            <button type="button" class="mrow is-focus"><span class="m-idx">03</span><span class="m-label">Focus row</span><span class="m-tag">Selected</span><span class="m-arr">${I('chevronRight', 'icon-sm')}</span></button>
            <button type="button" class="mrow" disabled><span class="m-idx">04</span><span class="m-label">Disabled row</span><span class="m-tag">Locked</span><span class="m-arr">${I('lock', 'icon-sm')}</span></button>
          </div>
          <div class="hints">
            ${hint(['↑', '↓'], 'Navigate')}${hint(['Enter'], 'Select')}${hint(['Esc'], 'Back')}
            <span class="hint">${I('gamepad')} D-pad / A / B</span>
            <span class="hint">${I('mouse')} Click</span>
            <span class="hint">${I('touch')} Tap</span>
          </div>
          <div class="spec-note">One focus model for every input: the focused row is always visible, wraps at the ends, and Esc moves exactly one level back.</div>
        </div>

        <div class="panel spec-card">
          <div class="spec-title"><span class="t">Toggle, ghost &amp; danger buttons</span><span class="n">states carry text, not just tint</span></div>
          <div class="spec-row">
            <button type="button" class="btn btn-sm btn-toggle-on">${I('check', 'icon-sm')} On</button>
            <button type="button" class="btn btn-sm btn-toggle-on is-hover">${I('check', 'icon-sm')} On hover</button>
            <button type="button" class="btn btn-sm btn-ghost">${I('home', 'icon-sm')} Ghost</button>
            <button type="button" class="btn btn-sm btn-ghost is-hover">${I('home', 'icon-sm')} Ghost hover</button>
            <button type="button" class="btn btn-sm btn-danger-ghost">${I('trash', 'icon-sm')} Clear data</button>
            <button type="button" class="btn btn-sm btn-danger-ghost is-hover">${I('trash', 'icon-sm')} Hover</button>
          </div>
          <div class="spec-note"><b>Loading buttons</b> keep their label for layout and show a spinner; the action is locked until the request settles.</div>
        </div>
      </div>

      <div class="sheet-col">
        <div class="panel spec-card">
          <div class="spec-title"><span class="t">Notifications</span><span class="n">one at a time · bottom-centre on desktop</span></div>
          <div class="sheet-toast-col">
            <div class="toast toast-danger">${I('warning')}<span>WRONG WAY</span><span class="toast-sub danger">Turn around</span></div>
            <div class="toast">${I('flag')}<span>FINAL LAP</span><span class="toast-sub">Lap 3 of 3</span></div>
            <div class="toast toast-info">${I('info')}<span>Checkpoint 4 / 10</span><span class="toast-sub">Saved</span></div>
          </div>
          <ul class="rule-list">
            <li>Priority: <b>danger</b> &gt; <b>race event</b> &gt; <b>info</b> — only one is visible at a time.</li>
            <li>Info fades after <b>2.5 s</b>; race events hold 3.5 s; danger stays until resolved; slow splits turn amber.</li>
            <li>On phone, notifications sit below the timer. Countdown and critical warnings are the only centre overlays.</li>
          </ul>
        </div>

        <div class="panel spec-card">
          <div class="spec-title"><span class="t">Confirm dialogs</span><span class="n">safe action focused first</span></div>
          <div class="modal" role="alertdialog" aria-label="Quit to title">
            <div class="dialog-head"><span class="dialog-icon">${I('warning')}</span><h2>Quit to title?</h2></div>
            <p>Your Time Trial session will end. Progress since the last checkpoint is lost.</p>
            <div class="modal-actions">
              <button type="button" class="btn btn-sm is-focus">Cancel</button>
              <button type="button" class="btn btn-sm btn-danger">${I('home', 'icon-sm')} Quit to title</button>
            </div>
          </div>
          <div class="spec-note">The same dialog guards <b>Clear save data</b>. Esc, B / Circle and Cancel all dismiss without changes; focus returns to the control that opened it.</div>
        </div>

        <div class="panel spec-card">
          <div class="spec-title"><span class="t">Shape, spacing &amp; motion</span><span class="n">4px corners · hairlines · 8px grid</span></div>
          <div class="spec-row">
            <span class="spec-lab">Radii</span>
            <span class="shape-tile" style="border-radius:4px">4 panel</span>
            <span class="shape-tile" style="border-radius:3px">3 chip</span>
            <span class="shape-tile" style="border-radius:2px">2 detail</span>
            <span class="shape-tile" style="border-radius:999px">round</span>
          </div>
          <div class="spec-row">
            <span class="spec-lab">Motion</span>
            <span class="motion-pill"><b class="tnum">150</b> fast · hover, press</span>
            <span class="motion-pill"><b class="tnum">200</b> med · toggles</span>
            <span class="motion-pill"><b class="tnum">250</b> slow · panels</span>
          </div>
          <div class="spec-note">One ease: <b>cubic-bezier(.2,.7,.2,1)</b>. Reduced motion keeps quick fades and drops slides, pulses and spinners.</div>
        </div>

        <div class="panel spec-card">
          <div class="spec-title"><span class="t">State &amp; layout rules</span><span class="n">every screen, every input</span></div>
          <div class="note-grid">
            <div class="note-tile"><b>Pause / back / Esc</b>Same meaning everywhere. Esc goes one level back; focus returns where it was.</div>
            <div class="note-tile"><b>Multiplayer pause</b>Race keeps running while paused. A warning chip stays visible and Resume is the default.</div>
            <div class="note-tile"><b>Quit &amp; clear data</b>Always confirm with the safe action focused first: Cancel or Keep data.</div>
            <div class="note-tile"><b>Transitions</b>150–250 ms fades and 4px slides. Reduced motion keeps quick fades only.</div>
            <div class="note-tile"><b>Phone landscape</b>16px + safe areas; 48px targets 8px apart; 128px minimap; 40px speed; Boost + Drift above steering on the left.</div>
            <div class="note-tile"><b>HUD scale 80–130%</b>Scales the HUD only. Text never drops below 12px; corners keep 32px margins.</div>
          </div>
        </div>
      </div>

    </div>
  </div>
</div>`;
  };
})();
