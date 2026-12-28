# Telemetry mockups — Direction C

Static HTML mockups of the full Horizon Drive interface in the Telemetry
direction: carbon `#0c0d0f`, carbon-white `#f3f3f0`, Horizon orange `#ff6a3d`,
gain green `#55e39a`, red only for danger, amber only for warnings.

These files are **design review artifacts only** — nothing here is imported by
the game. The plan, tokens and approval gate live in
[`../ui-hud-telemetry.md`](../ui-hud-telemetry.md).

## Contents

| File | Role |
|---|---|
| `frame.html` | Mockup host page. Open directly or via any static server. |
| `tokens.css` | Every colour, type size, spacing, radius, motion and z token, defined once. |
| `base.css` | Reset, background wash, panels, buttons, chips, fields, focus ring, shared rules. |
| `screens.css` | Desktop layouts: title, mode select, garage, lobby, settings, pause, confirm, results, game over. |
| `hud.css` | Race HUD corners, notifications, countdown board and HUD overlays; HUD scale via `--hu`. |
| `phone.css` | Phone-landscape layout (`data-layout="phone"`, `max-height: 520px`). |
| `sheet.css` | Component & state review sheet. |
| `icons.js` | Inline 24px stroke icon set. |
| `screens-core.js` | Backdrop, track maps, shared fragments. |
| `screens-menu.js` | Title, mode select, garage, lobby. |
| `screens-settings.js` | Settings (Display, Accessibility, Audio, Controls, Good to know). |
| `screens-race.js` | HUD variants, pause, confirm dialogs, results, game over. |
| `screens-sheet.js` | Components & states sheet content. |
| `app.js` | Picks `?screen=`, sets layout + `--u`/`--hud`, renders. |
| `render.mjs` | Headless render + audit script (see below). |
| `bg/` | Compressed game screenshots used as backdrops (no UI baked in). |
| `review/` | Rendered review JPGs (q86) and `audit.json` from the last full run. |

## Viewing a screen

Open `frame.html` in a browser with query parameters:

```
frame.html?screen=title
frame.html?screen=hud
frame.html?screen=hud-free&hud=120        # HUD scale 80–130 (%)
frame.html?screen=settings&layout=phone   # force the phone layout
```

Screens: `title`, `modeselect`, `garage`, `lobby`, `settings`, `hud`,
`hud-free`, `hud-endless`, `hud-danger`, `hud-countdown`, `pause`, `confirm`,
`confirm-clear`, `results`, `gameover`, `components`.

Layout switches to phone automatically when the viewport is landscape and at
most 520px tall (e.g. 844×390). Desktop `--u` is
`clamp(min(w/1920, h/1080), 0.75, 1.5)`.

## Rendering + audit

From the repo root (the script resolves `playwright-core` from the repo's
`node_modules`; a linked worktree needs `node_modules` available):

```sh
node docs/plans/telemetry/render.mjs                # full run -> review/ + audit.json
node docs/plans/telemetry/render.mjs --verbose      # per-job audit lines
node docs/plans/telemetry/render.mjs --only=title,hud
node docs/plans/telemetry/render.mjs --ext=png --quality=90
```

The full run renders **51 jobs**: the 9 screens at 1280×720, 1920×1080,
2560×1440 and 844×390 (36), plus 15 state renders — `components` (1920),
`hud-free` (4 sizes), `hud-endless`, `hud-danger`, `hud-countdown`,
`confirm`, `confirm-clear` (1920 + 844).

Each job is audited in-page for:

- text rendered below 12px;
- stage overflow / elements outside the viewport;
- clipped overflow;
- HUD corner cluster overlaps (top-left, top-centre, top-right, bottom-right,
  bottom-centre, centre);
- phone touch targets below 48px (47.5px tolerance) and spacing under 8px in
  the steer / pedal / aux clusters;
- phone HUD clusters intruding into bottom thumb zones or colliding with
  touch clusters;
- console, page and request errors.

`audit.json` also records the worst-case contrast ratios: every text/colour
pair is measured against glass panels composited over pure white (the
brightest possible backdrop), not against the dark backdrop. Last full run:
**51 jobs, 0 issues, 0 console errors, 28/28 contrast pairs ≥ 4.5:1**, 5.9 MB
of review JPGs.

## Review set

| Group | Files |
|---|---|
| Screens × 4 sizes | `<screen>-{1280x720,1920x1080,2560x1440,844x390}.jpg` for `title`, `modeselect`, `garage`, `lobby`, `settings`, `hud`, `pause`, `results`, `gameover` |
| Gameplay HUD states | `hud-free-*` (4 sizes), `hud-endless-{1920x1080,844x390}`, `hud-danger-*`, `hud-countdown-*` |
| Dialogs | `confirm-*`, `confirm-clear-*` (1920 + 844) |
| Component sheet | `components-1920x1080.jpg` |

Open the JPGs directly, or serve the folder and click through `frame.html`.
Contact sheets built during review are kept outside the repo.
