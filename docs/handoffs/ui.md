# Handoff — interface (HUD + menus)

Status: **done** — HUD, title/pause/settings menus and the shared UI skin are
implemented. `npm run check` and `npm run build` are green. Not committed.

## Built

### HUD — `src/ui/hud.ts`

- **Speedometer** (canvas, retina-aware): 240° arc, minor/major ticks, scale
  labels, redline zone, smoothed glowing needle, digital km/h, gear badge
  (R/N/1–6), gradient RPM arc and gradient boost bar. Static chrome is
  pre-rendered once per resize; dynamic layers redraw at ~30 fps.
- **Minimap** (canvas, circular clip): the whole road network is rasterised
  once from `roads.splines` into a 2048² world-space offscreen canvas
  (100 m/500 m grid + glow, casing and centre-line passes), then each frame a
  700 m crop is blitted centred on the player. North-up, rotating player
  arrow, drift ring, chrome tick ring, N marker and 200 m scale bar. Empty
  spline lists render a grid-only map; the image rebuilds automatically when
  `roads.splines.length` changes (late world population is safe).
- **Top-right**: local clock from `timeOfDay` (HH:MM, 24 h), smoothed FPS and
  colour-coded surface tag (ASPHALT / GRASS / DIRT / SAND).
- **Top-left**: HORIZON DRIVE wordmark with a small inline-SVG mark and a
  three-row controls hint that fades out after ~10 s of session time.
- **Drift**: `DRIFT` pill + live score counter, shown only while
  `telemetry.drifting`; score is grouped with thousands separators.
- **Distance** pill under the minimap in km.
- **Toasts**: bottom-centre glass pill queue, one at a time, ~1.6 s each
  (fade in / hold / fade out). Empty messages ignored; queue cleared when the
  HUD hides.
- Canvas backing stores follow CSS size × `devicePixelRatio` (capped at 2.5),
  re-checked once per second so window resizes stay crisp. Reduced-motion
  users get an instant needle and no drift pulse.

### Menus — `src/ui/menus.ts`

- Persistent DOM tree with three views: **title**, **pause**, **settings**.
- Title: cinematic left composition over the live scene, layered gradient +
  vignette + scanline scrim, kicker, two-tone HORIZON / DRIVE brand, accent
  glow rule, tagline, staggered entrance, controls legend and footer.
  `CONTINUE` only when `hasSave`; `NEW DRIVE` becomes primary when there is
  no save.
- Pause: centred glass card — PAUSED, RESUME, RESTART DRIVE, SETTINGS,
  SAVE & QUIT TO TITLE. `onRestart` / `onSaveQuit` wired through
  `MenuCallbacks`.
- Settings: reachable from title and pause; BACK returns to the view it was
  opened from. Controls:
  - quality LOW / HIGH segmented buttons (`aria-pressed`)
  - master volume 0–100 %
  - mute toggle (native checkbox, switch styling)
  - steering sensitivity 0.5–1.5×
  - day length 0–60 min (0 renders as `FROZEN`)
  Every user change updates a local `GameSettings` copy and calls
  `onSettingsChange` with a complete object. Nothing is persisted here.
- Accessibility: real `<button>` / `<input>` elements, native Enter/Space
  activation, labelled ranges, `aria-modal` dialog, `inert` + `aria-hidden`
  on inactive views, focus trap on Tab, `:focus-visible` rings, initial focus
  on the primary action. Escape is left entirely to `main.ts`.
- Smooth CSS view transitions; settings values re-render from the local copy
  on every open.

### Skin — `src/ui/ui.css`

- Imported from `hud.ts` so Vite bundles it. All classes are `hd-` prefixed
  (including state classes: `hd-open`, `hd-active`, `hd-faded`, `hd-in`).
  Base `style.css`, `index.html` and all other modules untouched.
- Dark glassmorphism, subtle inner highlights, accent glow lines, system font
  stack, responsive sizes down to 900×600, reduced-motion rules.

## Public API kept (as used by `main.ts`)

```ts
new HUD(root, roads, world)
hud.update(data: HudData): void
hud.setVisible(visible: boolean): void
hud.toast(message: string): void

new Menus(root, callbacks, settings)
menus.showTitle(hasSave: boolean): void
menus.showPause(): void
menus.hide(): void
menus.isOpen(): boolean
menus.getSettings(): GameSettings
```

`Menus` sets `#menu` to `pointer-events: auto` while open and `none` when
hidden; the overlay itself also toggles pointer events. No members were
removed or renamed.

## Design tokens / constants

| Token / constant | Value |
|---|---|
| accent | `#ff6a3d` |
| accent cyan | `#4dd8ff` |
| ink | `#05070c` |
| text | `#f4f7ff` |
| font | `'SF Pro Display', 'Segoe UI', system-ui, -apple-system, sans-serif` |
| gauge range | 0–240 km/h, 240° arc starting at 150° |
| gauge redraw | ~30 fps (`GAUGE_INTERVAL_MS = 33`) |
| minimap crop | 700 m across (`MAP_VIEW_METERS`) |
| minimap world raster | 2048² (`MAP_WORLD_RES`), 100 m / 500 m grid |
| text refresh | 200 ms (`TEXT_INTERVAL_MS`) |
| resize check | 1 s |
| controls hint | fades at 10 s (`HINT_MS`) |
| toast | 1320 ms hold + 280 ms out |
| speedo size | `clamp(200px, min(22vw, 36vh), 260px)` |
| minimap size | `clamp(170px, min(18vw, 30vh), 220px)` |

## Verification done

- `npm run check` — green.
- `npm run build` — green (UI CSS bundles to ~23 kB).
- Headless screenshots at 1280×720, 900×600 and dpr 2 for title, pause,
  settings and HUD; real game title and driving screenshots with live
  telemetry (129 km/h, gear 2, drift active, GRASS surface).
- Functional checks: no-save title hides CONTINUE, settings emit complete
  objects for all five controls, slider fills/labels update, BACK returns to
  the correct previous view, hide resets pointer events/aria, toast queue
  serialises one at a time, hint fades, empty-road minimap renders safely.
- No UI console errors. Headless synthetic clicks only produced the expected
  Web Audio autoplay warning from `EngineAudio`.

## Known issues / risks

- **External mute sync:** `Menus` keeps a local settings copy and re-syncs from
  the constructor object on each `showTitle` / `showPause` / settings open.
  If the global `M` key toggles mute in `main.ts` while the settings view is
  already open, the checkbox catches up the next time the view opens.
  Fixing this properly needs a `Menus.setSettings()` (contract addition).
- **Minimap memory:** 2048² offscreen canvas (~16 MB). Fine on the target
  hardware; reduce to 1536² if low-quality memory matters.
- **Paused redraw:** `main.ts` calls `hud.update()` while paused, so the gauge
  and minimap keep redrawing at 30 fps behind the pause blur. Cheap, but a
  `setPaused()` API could skip it.
- **Backdrop blur:** pause/settings scrims use `backdrop-filter`. If low
  quality needs maximum fps, gate these blurs via a quality class from main.
- **Toast announcements:** the toast host is a live region, but `#hud` is
  `aria-hidden="true"` in `index.html`, so screen readers will not announce
  toasts. Menus remain fully accessible.
- **Traffic dots:** `HudData` carries no traffic positions, so minimap traffic
  dots from the task board are not implementable without a contract change.
- **Canvas fonts:** system font stack means glyph metrics vary slightly per
  OS; all canvas text is centred, so layout is stable.
- World-core `roads.splines` was still empty at handoff time; the minimap
  grid-only fallback is intentional and the road layer will appear on the
  next frame after splines populate.

## Suggested next steps

1. Verify minimap density/readability with the real road network and tune
   `MAP_VIEW_METERS` (700 m) and road stroke opacity if needed.
2. Confirm the car's top speed; adjust `GAUGE_MAX_KPH` (currently 240) and the
   redline fraction (last 14 %) if the gearbox tops out higher/lower.
3. Consider a `Menus.setSettings(settings)` addition for external changes
   (mute key, future presets).
4. If low-quality mode is tuned further, disable scrim/card `backdrop-filter`
   for that path.

## Wave 2 — sprint entries

- **Menus (`src/ui/menus.ts`)**: added a `HORIZON SPRINT` button with
  `data-action="sprint"` (`.hd-btn.hd-btn-sprint`, label + `TIMED RUN` tag)
  to the title view (order: CONTINUE when save / NEW DRIVE / HORIZON SPRINT /
  SETTINGS) and the pause view (RESUME / HORIZON SPRINT / RESTART DRIVE /
  SETTINGS / SAVE & QUIT TO TITLE). The overlay click switch now routes
  `sprint` to the new `MenuCallbacks.onStartSprint()`. Title legend includes
  `T SPRINT`. DOM order keeps keyboard focus order sane; the primary/first
  focus target is unchanged (primary button), `aria-hidden` / `inert`,
  transitions and settings flows are untouched.
- **HUD (`src/ui/hud.ts`)**: controls hint row 3 now reads
  `R RESET · T SPRINT · ESC PAUSE`; it still fades out with the whole hint
  after `HINT_MS` (and row 3 stays hidden under 720 px as before).
- **Skin (`src/ui/ui.css`)**: `.hd-btn-sprint` = secondary cyan action
  (left cyan inset bar, cyan-tinted glass, stronger cyan hover glow) with a
  `.hd-btn-tag` pill (`TIMED RUN`, slightly smaller in compact pause actions).
  `.hd-legend` max-width raised 640 → 700 px so the seven legend items sit
  on one row at 1280×720.
- Verified title + pause at 1280×720 and 900×600 (no overflow), sprint click
  emits `onStartSprint` from both views; `npm run check` and
  `npm run build` green.
