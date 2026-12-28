/* Horizon Drive — Telemetry UI direction (2026-12-28)
   screens-core.js: shared helpers (backdrop, course maps, key hints). */
window.Screens = window.Screens || {};

(function () {
  const BG = { title: 'title', drive: 'drive', garage: 'garage', endless: 'endless', circuit: 'circuit' };

  window.backdrop = function (name, scrim) {
    return `<div class="backdrop${scrim ? ' ' + scrim : ''}" style="background-image:url('bg/${BG[name] || name}.jpg')"></div>`;
  };

  /* Abstract course glyphs shared by mode select, lobby and the HUD minimap. */
  window.trackSvg = function (kind, opts) {
    opts = opts || {};
    const paths = {
      ring: {
        road: 'M46 118 C 36 68 78 26 124 34 C 158 40 150 70 170 90 C 188 108 174 156 136 166 C 104 174 88 144 66 150 C 52 154 48 138 46 118 Z',
        marks: [[124, 34], [170, 90], [136, 166], [66, 150]],
        start: [84, 150], player: [176, 122, 165]
      },
      sprint: {
        road: 'M30 158 C 58 110 100 162 124 110 C 142 70 152 54 176 38',
        marks: [[72, 138], [110, 138], [140, 80], [166, 52]],
        start: [30, 158], player: [112, 126, -28]
      },
      endless: {
        road: 'M18 104 C 44 34 74 174 102 104 C 124 48 150 40 184 104',
        marks: [[60, 122], [120, 84], [162, 62]],
        start: [18, 104], player: [136, 72, 20]
      },
      free: {
        roads: [
          'M16 150 C 52 112 86 96 118 66 C 140 46 162 38 186 34',
          'M30 60 C 70 74 100 98 132 112 C 152 122 170 138 184 156',
          'M96 26 C 100 62 102 112 108 176'
        ],
        player: [112, 88, 36]
      }
    };
    const t = paths[kind] || paths.ring;
    const grid = `
      <circle cx="100" cy="100" r="88" fill="none" stroke="rgba(243,243,240,.06)" stroke-width="1"/>
      <circle cx="100" cy="100" r="62" fill="none" stroke="rgba(243,243,240,.05)" stroke-width="1"/>
      <path d="M100 10v180M10 100h180" stroke="rgba(243,243,240,.05)" stroke-width="1"/>`;
    const player = ([x, y, rot]) => `
      <circle cx="${x}" cy="${y}" r="14" fill="rgba(255,106,61,.18)"/>
      <circle cx="${x}" cy="${y}" r="14" fill="none" stroke="rgba(255,106,61,.55)" stroke-width="1.5"/>
      <path d="M0 -10 L7.5 7.5 L0 3.8 L-7.5 7.5 Z" transform="translate(${x} ${y}) rotate(${rot})" fill="#ff6a3d" stroke="#160805" stroke-width="1.8" stroke-linejoin="round"/>`;

    if (kind === 'free') {
      return `<svg viewBox="0 0 200 200" aria-hidden="true">
        ${grid}
        <g fill="none" stroke-linecap="round" stroke-linejoin="round">
          ${t.roads.map((d) => `<path d="${d}" stroke="rgba(255,106,61,.13)" stroke-width="20"/>`).join('')}
          ${t.roads.map((d) => `<path d="${d}" stroke="#0c0d0f" stroke-width="12"/>`).join('')}
          ${t.roads.map((d) => `<path d="${d}" stroke="rgba(243,243,240,.84)" stroke-width="2.6"/>`).join('')}
        </g>
        <circle cx="118" cy="66" r="4.5" fill="#0c0d0f" stroke="#f3f3f0" stroke-width="2"/>
        <circle cx="132" cy="112" r="4.5" fill="#0c0d0f" stroke="#f3f3f0" stroke-width="2"/>
        ${player(t.player)}
      </svg>`;
    }
    return `<svg viewBox="0 0 200 200" aria-hidden="true">
      ${grid}
      <g fill="none" stroke-linecap="round" stroke-linejoin="round">
        <path d="${t.road}" stroke="rgba(255,106,61,.16)" stroke-width="22"/>
        <path d="${t.road}" stroke="#0c0d0f" stroke-width="14"/>
        <path d="${t.road}" stroke="rgba(243,243,240,.9)" stroke-width="2.8"/>
        <path d="${t.road}" stroke="rgba(12,13,15,.82)" stroke-width="1.4" stroke-dasharray="1 7"/>
      </g>
      ${t.marks.map(([x, y]) => `<circle cx="${x}" cy="${y}" r="4.6" fill="#0c0d0f" stroke="rgba(243,243,240,.82)" stroke-width="2"/>`).join('')}
      <circle cx="${t.start[0]}" cy="${t.start[1]}" r="6" fill="none" stroke="#f3f3f0" stroke-width="2" stroke-dasharray="2 3"/>
      ${kind === 'ring' && !opts.hideOpponents ? '<circle cx="112" cy="44" r="4" fill="#c9ccd0" stroke="#0c0d0f" stroke-width="1.5"/><circle cx="160" cy="116" r="4" fill="#c9ccd0" stroke="#0c0d0f" stroke-width="1.5"/>' : ''}
      ${player(t.player)}
    </svg>`;
  };

  window.hint = function (keys, label) {
    const k = keys.map((x) => `<span class="key">${x}</span>`).join('');
    return `<span class="hint">${k}<span>${label}</span></span>`;
  };

  window.hints = function (list) {
    return `<div class="hints">${list.map(([k, l]) => window.hint(k, l)).join('')}</div>`;
  };
})();
