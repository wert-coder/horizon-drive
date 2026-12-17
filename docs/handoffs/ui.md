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

## Wave 3 — AAA interface overhaul

This pass supersedes the layout/colour details above where they differ. The
public API used by `main.ts` is unchanged; `Menus.setSettings(settings)` was
added for external sync.

### Design system

- **Palette:** sunset orange `#ff6a3d` (soft `#ff9a6b`), cool cyan `#4dd8ff`
  (soft `#9eeaff`), text `#f5f7fc`, ink `#05070c`; muted text at 58 % and
  34 % white, hairlines at 10 % / 5.5 %.
- **Type:** system display stack for headings and values, system mono stack
  for micro-labels and units. Uppercase labels, `0.14em–0.4em` tracking,
  tabular numerals for speed, time, distance and scores.
- **Surfaces:** dark glass built from two-stop linear gradients
  (`160–166deg`), 1 px top inner highlight, 8–13 % white border, deep
  multi-layer shadows, `backdrop-filter: blur(12–26px) saturate(1.16–1.2)`.
  Cards use 10–22 px radii; an orange→cyan hairline sits on the top edge of
  menu cards; a procedural SVG noise layer adds 2.5–3.5 % grain.
- **Motion:** shared `cubic-bezier(0.16, 0.84, 0.32, 1)` ease-out. Views fade
  over 0.34 s and translate 10 px; title content staggers via the `--d`
  custom property. `prefers-reduced-motion` removes transitions, pulses and
  HUD shake.
- **Layer stack:** canvas 0 < HUD 10 < sprint 15 < menus 20 < boot 50.

### HUD (`src/ui/hud.ts`, `src/ui/ui.css`)

- Top-left: brand mark/wordmark, clock + period + surface + FPS status pill,
  and a two-row controls hint that fades after 12 s.
- Top-right: drift panel (tag, score, slip bar) that lights while drifting,
  lingers 1.5 s, and gains `hd-hot` at ≥60 % slip.
- Bottom-left: circular north-up minimap plus distance pill.
- Bottom-right: chassis damage strip (auto-shows above 2 % damage, critical
  styling at 65 %) above the speedometer.
- Bottom-centre: serialized toast queue; full-screen crash flash and HUD kick.
- Gauge is a 270° sweep from 135°, 0–240 km/h, with RPM arc, boost arc, gear
  badge and digital speed. Both canvases are DPR-aware (cap 2.5) and resize
  once per second; gauge redraws at ~30 fps, map at ~25 fps, text at ~5.5 fps.
- State classes: `visible`, `hd-boosting`, `hd-shake`, `hd-impact`,
  `hd-faded`, `hd-active`, `hd-hot`, `hd-visible`, `hd-critical`.
- `setVisible()` now toggles `aria-hidden` on `#hud` (the shell ships
  `aria-hidden="true"` in `index.html`) so the toast live region is exposed
  only while the HUD is on screen. Hiding clears toasts, crash FX and drift.
- Responsive tokens: `--hd-pad: clamp(14px, 2.2vw, 28px)`;
  `--hd-speedo: clamp(196px, min(23vw, 34vh), 300px)`;
  `--hd-map: clamp(148px, min(18vw, 26vh), 210px)`.
  - ≤720 px: pad 12 px, speedo `clamp(150px, 40vw, 190px)`, map
    `clamp(104px, 28vw, 134px)`; period/FPS and the trailing status divider
    hide; hint hides at ≤860 px.
  - ≤520 px: surface tag and all status dividers hide; title brand/actions
    compact.
  - ≤640 px height: speedo `clamp(150px, min(20vw, 30vh), 210px)`, map
    `clamp(108px, min(15vw, 23vh), 156px)`; hint hides.
  - Toasts lift above the speedometer/damage stack at ≤900 px width or
    ≤640 px height; all HUD edges and menu padding respect
    `env(safe-area-inset-*)`.
- `hud.crash(intensity)` is public and ready; see wiring gap below.

### Menus (`src/ui/menus.ts`, `src/ui/ui.css`)

- One persistent tree with `title`, `pause`, `settings` sections; each view
  is `tabindex="-1"` and receives initial focus when shown, so pressing
  Space/Enter on the title cannot accidentally launch a run. Visibility
  flips synchronously on view/menu changes (opacity still animates in), so
  `:visible` automation never matches a fading-out view.
- Focus trap on Tab (window capture, wraps first/last, handles focus on the
  view container). Inactive views are `inert` + `aria-hidden`; focus is
  blurred before any aria-hidden/visibility change (avoids Chrome's
  "aria-hidden on focused descendant" warning).
- Escape in **settings** is captured before `Input` and returns to the view
  that opened it. Escape on title/pause remains owned by `main.ts`.
  Clicking the dimmed settings background also returns.
- Settings are clamped/normalised on ingest (`normalizeSettings`): quality,
  volume 0–1, mute, sensitivity 0.5–1.5, day 0–60 min, FOV 50–85,
  shake 0–1. Every change emits a complete `GameSettings` object through
  `onSettingsChange`; `reset-settings` emits defaults. Persistence stays in
  `main.ts`.
- `showTitle` / `showPause` / opening settings re-sync from the external
  settings object, so the `M` mute shortcut is reflected next time a menu
  opens. `setSettings(settings)` is available for immediate sync.
- Quality is a visible LOW/HIGH segmented control plus a visually hidden
  native `<select data-setting="quality">` mirror for automation.

#### Selector contract

| Selector | Values / purpose |
|---|---|
| `button[data-action]` | `new`, `continue`, `sprint`, `settings`, `resume`, `restart`, `quit`, `save-quit`, `back`, `close-settings`, `reset-settings` |
| `[data-setting]` | `quality`, `fov`, `volume`, `muted`, `steerSensitivity`, `cameraShake`, `dayCycleMinutes` |
| `[data-quality]` | `low`, `high` (segmented buttons) |
| `[data-view]` | `title`, `pause`, `settings` |
| State classes | `hd-open`, `hd-active`, `hd-faded`, `hd-in`, `hd-on` |

- `quit` is the visible pause action; `save-quit` is a 2×2 px, `tabindex="-1"`,
  `aria-hidden` compatibility alias for automation. Both call `onSaveQuit`.
- Callback mapping: `new→onStartNew`, `continue→onContinue`,
  `sprint→onStartSprint`, `resume→onResume`, `restart→onRestart`,
  `quit`/`save-quit→onSaveQuit`, settings changes→`onSettingsChange`.
- Ranges: FOV 50–85 step 1, volume 0–100 step 1, sensitivity 0.5–1.5
  step 0.05, shake 0–1 step 0.05, day 0–60 step 1. Outputs show `°`, `%`,
  `×`, `%`, `MIN`/`FROZEN`.

### Sprint overlay (`src/game/sprint.css`)

- `#sprint` gets `.sp-root` from `sprint.ts`; fixed inset 0, z-index 15,
  pointer-events none. Running panel is top-centre glass with time, gate,
  best and next-gate arrow; finish card is centred with a dimmed 100vmax
  shadow.
- Responsive banner offsets: ≤720 px → 84 px; 721–1279 px → 96 px;
  861–1249 px with the controls hint visible → 176 px; ≥1280 px short
  (≤640 px height) → 10 px. This keeps the banner clear of the HUD
  brand/status/hint and the top-right drift panel.
- Reduced-motion rules disable pulses and transitions.

### Verification

- `npx tsc --noEmit` — green (`EXIT:0`).
- Static checks: balanced CSS braces; unique menu IDs; all
  `aria-labelledby` / output `for` references resolve; every HUD `must()`
  selector exists in its markup; all required `data-action` / `data-setting`
  values present; ranges match the documented bounds.
- Per instruction, no build, preview, QA script or dev-server command was run
  in this pass. Existing `qa-shots/` screenshots predate these edits; re-run
  `npm run qa` / `npm run qa:sprint` when permitted.

### Remaining wiring in `main.ts` (not owned by interface)

1. **FOV + shake application.** `ChaseCamera` now exposes
   `setBaseFov(degrees)` and `setShakeScale(0..1)`, but `main.ts` never calls
   them. Add to `applySettings(updated)` after `Object.assign(settings, updated)`:
   ```ts
   chase.setBaseFov(settings.fov);
   chase.setShakeScale(settings.cameraShake);
   ```
   Also call both once after `new ChaseCamera(...)` (or in `beginDrive`) so a
   persisted FOV/shake is applied on reload, not only after a slider moves.
2. **Crash feedback.** After `const hud = new HUD(...)`:
   ```ts
   car.onCrash = (intensity) => hud.crash(intensity);
   ```
   Until then `hud.crash()` is never called and the flash/kick stay dormant.
3. **Optional mute sync.** In `input.onMute`, after saving, call
   `menus.setSettings(settings)` so an open settings view updates its switch
   immediately. Without it, the switch catches up on the next open.
4. **Optional persistence throttle.** `applySettings` writes localStorage on
   every range `input` event. Debouncing the save (e.g. 150–250 ms) avoids
   synchronous writes while dragging; UI values still live-apply.

### Known risks / notes

- If `startSprint()` fails while the HUD is hidden (title path), its
  `hud.toast('SPRINT UNAVAILABLE')` is dropped by design because `toast()`
  ignores hidden HUDs. This should not occur after world boot; if it does,
  surface the message through the menu instead.
- Minimap offscreen raster is 2048² (~16 MB); lower `MAP_WORLD_RES` if
  low-memory devices matter.
- `main.ts` still calls `hud.update()` while paused; the HUD keeps redrawing
  behind the pause blur. A future `setPaused()` could skip it.
- Pause/settings scrims use `backdrop-filter`; gate the blur on low quality
  if fill-rate becomes a problem.
- `hud.crash` and FOV/shake are the only interface features that remain
  invisible until the `main.ts` calls above land.

### Orchestrator integration note (2026-12-17)

Wiring gap closed: `main.ts` calls `hud.crash(intensity)` on impact and
`menus.setSettings()` on load/change. Title orbit, crash banner, damage bar,
sprint overlay and settings were verified in the `qa:visual` and `qa:aaa`
runs at 1440×900 with 0 console issues.
