# Handoff — multiplayer, UI, map & logic polish (`integrate/mp-ui-map-polish`)

Date: 2026-12-31. Status: **merged to `main` (`232868e`), deployed and
live-verified** (Worker `ee5e003c-b943-4da6-938b-7d75afc79d43`; bundle
`assets/index-DALyHb_k.js` + `assets/index-BmC11Y7k.css`; 9 live suites
green, 0 console issues). Base: `main` @ `e88524d` (post-v0.9.0 docs). User brief: fix and polish
multiplayer first, then UI, map, interface and logic; restyle inner views to
the title-screen broadcast look; make solo play less fragile (less engine
leak / wear death).

## Commits on the branch

| Commit | Branch origin | Summary |
|---|---|---|
| `616825d` | `fix/logic-polish` | Persist SPEED UNITS preference (`src/save/save.ts`). |
| `9443a5d` | `fix/map-polish` | Pause freezes sim/stats/GPS/autosave and exposes `data-action="map"` (M works while paused); responsive world-map canvas scale + square box + pointer mapping; pinch/double-tap zoom + multi-pointer tracking; MP rivals on Ring/Highway minimaps + player arrow on Endless map; route/footer consistency (direct routes, stale selection, spline heading); HiDPI hold-B peek, destination pin; 44 px map controls. |
| `850e8f0` | `fix/ui-polish` | Touch Sprint banner/finish card (tap RACE AGAIN / MENU, stays until chosen); touch landscape minimap column + ≥44 px aux buttons; drive hotkeys ignored while typing or behind dialogs; SPEED UNITS control (KM/H / MPH) synced with `U`, live HUD/map and garage/MP/Game Over conversions; garage mid-run note; room-code copy failure notice; viewport/legend/aria fixes. |
| `aaf82b7` | `fix/mp-polish` | Results-phase host migration when lobby updates arrive (promoted host can return to lobby); REMATCH feedback for reconnecting / non-host / rejected requests; server `not_host` / `bad_phase` messages surfaced; DID NOT FINISH overlay for locally abandoned racers; driver name locked while connecting/connected. |
| `5d1d2f6` | this branch | Broadcast restyle of inner views + overlays (below). |
| `475ed02` | this branch | Solo damage balance (below). |
| docs | this branch | This handoff, `ARCHITECTURE.md`, `QA.md`, `STATE.md`, `TASKS.md`. |

## 1. Inner-view broadcast restyle (`5d1d2f6`)

Matches the title screen language: flat slate plates, 1 px hairlines,
flat `#ef4444` primary buttons with white text, flat dark secondary
buttons, red kickers + flat red rule, muted slate subtext, no orange
gradients/glows, no backdrop blur over WebGL. Skin properties only —
layout, sizing, markup, QA selectors, classes, `data-*` and action names
are unchanged.

- `src/ui/broadcast.css` (appended override layer, loaded after
  `ui.css`): scrims flat (garage stage vignette unchanged, still
  `backdrop-filter: none`); pause/settings/garage/MP/game-over/results
  cards flat `--bgp-bg-strong` + 1 px `--bgp-border-strong` + 6 px radius,
  card `::before` accent gradients hidden; `.hd-kicker` + line red for
  every inner view; `.hd-btn` flat dark, `.hd-btn-primary` flat red with
  white label/sub/index/go; per-mode legacy tints (endless/sprint/trial/
  garage/mp/ghost) collapsed into the shared secondary skin; settings
  segments, switches, sliders, value pills red/neutral; garage stage tag,
  car cards, selected red tint + 3 px inset bar, stat cells, paint swatch
  red focus ring; MP step chips, inputs (cyan focus), room bar, players,
  badges (host amber, you red, ready green, away red), status/error flat;
  game-over title/cause/cards; results rows (local green inset), badges
  (FIN green / DNF red), button radii; wasted cue flat red grade/bars/rule/
  kicker with white title; in-race HUD (`.hd-race` chips, race mode red /
  online cyan, sector markers, standings, countdown, wrong-way, finish
  card, wreck/invuln/await, toasts) flat broadcast; touch controls flat
  dark buttons, red GAS / pressed state, cyan boost, amber horn.
- `src/game/sprint.css`: `--sp-accent` → `#ef4444`, accent-2 → `#22d3ee`,
  flat neutral text/muted; panels/cards flat dark with 1 px border, top
  red tick instead of orange/cyan gradient line, no blur; kicker rule
  red; new-best flat red pill (no glow animation); buttons flat slate /
  flat red primary.
- `src/style.css`: boot screen drops orange/cyan radial glows and
  gradient text/filter (red `DRIVE` word, flat red sweep bar); world-map
  overlay flat dark surfaces, red compass needle, red primary button,
  neutral close/zoom hovers; `--accent`/`--accent-soft` → `#ef4444` /
  `#f87171`. Unused `.hd-pro-*` legacy rules were left untouched.

Notes: semantic status colours (green ready/positive, amber warnings/
host, red danger/primary, cyan online/boost/focus) are kept. The pause
`hd-pause-glyph` bars are red. Verified by `tmp/check-restyle.mjs`
(47/47 computed-style checks at desktop 1280×720, phone 390×844 and
landscape 844×390: flat cards/buttons, red kickers, red segments/slider/
switch, garage scrim backdrop `none`, garage/MP selections, wasted cue,
game-over card, MP setup, touch buttons, zero old orange/indigo tokens or
backdrop blur in visible views) and after screenshots
(`qa-shots/inner-after/` desktop/mobile/landscape; baseline in
`qa-shots/inner-before/`).

## 2. Solo damage balance (`475ed02`)

User feedback: the car died too early to be fun; realistic engine leak and
passive wear are not wanted in solo.

- `src/shared/damage-rules.ts` **untouched** — shared formula, stages,
  `leakRate`/`wearRate` helpers and all multiplayer/server-authoritative
  damage math remain as shipped (qa:race server values unchanged).
- `src/vehicle/car.ts`:
  - `SOLO_IMPACT_SCALE = 0.55`: `handleCrash` applies the scale when
    `!serverDamage` (the MP host keeps the raw server figure; probes on
    the MP host also report the raw figure). Rough-landing damage is
    scaled the same way. Solo GT wall values: 15 km/h ≈ 1.36 HP, 50 km/h
    ≈ 8.26 HP, 100 km/h ≈ 23.36 HP → four hard 100 km/h hits leave the
    car alive, the fifth wrecks it.
  - Solo passive leak/wear block removed: `leakRateNow` stays 0; HP drops
    only through impacts and rough landings. Critical stage still caps
    speed/power and lights HUD lamps; wreck FX, Game Over flow, save
    rules and `leak`/`damage` cause strings are unchanged.
- `scripts/qa-damage.mjs` updated to the new intended balance (54 checks):
  solo brackets 15 km/h 0.9–1.8 HP, 50 km/h 7–9.5 HP, 100 km/h 20–26 HP;
  4-hit survival / 5th-hit wreck assertion; "no passive HP drain" checks
  for heavy-on-boost and critical-at-speed; Game Over flow now enters via
  the explicit QA hook (`setHp(0)` → cause `damage` / `CHASSIS FAILURE`).
  Monotonic speed/kind/direction/mass, stages/zone physics, save/continue
  25% clamp, R never repairs, restart-in-mode, wasted cue and FX checks
  are all retained.

## Verification (final tree, serial, preview `127.0.0.1:4194` or local
Worker for `qa:race`)

- `npm run check` pass; `npm run check:worker` pass; `npm run test:worker`
  2/2; `npm run build` pass — `dist/assets/index-DALyHb_k.js` 1,436.69 kB
  / 415.12 kB gzip + `dist/assets/index-BmC11Y7k.css` 183.64 kB / 32.31 kB
  gzip.
- Browser matrix (16 suites, 0 console issues): `qa:smoke` PASS,
  `qa:mobile` 20/20, `qa:preview` 21/21, `qa:sprint` PASS, `qa:garage`
  20/20, `qa:aaa` 22/22, `qa:crash` 11/11, `qa:circuit` 35/35,
  `qa:endless` 19/19, `qa:roads` 113/113, `qa:damage` 54/54, `qa:solid`
  79/79, `qa:pov` 106/106, `qa:lanes` 27/27, `qa:handling` 9/9,
  `qa:visual` PASS.
- `qa:race` (local Worker/DO + Chromium): **119/119** checks. (Two
  earlier attempts on a loaded host flaked: one `page.goto` timeout during
  a wrangler-dev tracing-export stall, one snapshot-tick assertion under
  load average ≈ 68; clean runs at idle load pass 119/119.)
- Targeted checks: `tmp/check-restyle.mjs` 47/47; earlier per-branch
  checks (`check-map` 14/14, `check-ui`, `check-units-integrate` 8/8,
  `check-results-mpfix` 10/10).
- Live QA on production after deploy: `qa:aaa` 22/22, `qa:smoke`
  PASS, `qa:damage` 54/54, `qa:mobile` 20/20, `qa:crash` 11/11,
  `qa:sprint` PASS, `qa:garage` 20/20, `qa:circuit` 35/35, `qa:preview`
  21/21; not re-run live: `qa:roads`, `qa:solid`, `qa:pov`, `qa:lanes`,
  `qa:handling`, `qa:visual`, `qa:race`.

## Known limits / notes

- Runtime-unverified MP notices (code paths added but not exercised by
  automated QA): `RECONNECTING — TRY AGAIN`, `CAN'T RETURN TO LOBBY
  RIGHT NOW`, `friendlyError('bad_phase')`, lobby `onError` notice.
- Solo has no passive leak/wear HP drain; MP keeps server-authoritative
  damage with the shared formula. `leakRate`/`wearRate` remain exported
  from `damage-rules.ts` for the shared contract.
- Touch/physical-device (iOS/Android) and gamepad QA remain open items.
- PF-00 (`feat/perf-pf00`) and RC-01 (`feat/road-character-rc01`) branches
  are untouched here; audio rework remains parked on `integrate/audio`.
