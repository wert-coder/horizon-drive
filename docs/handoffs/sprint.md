# Handoff — Horizon Sprint (timed mode)

Status: done (source complete; `npm run check` and `npm run build` green; not
committed).
Owned files: `src/game/sprint.ts`, `src/game/sprint.css`,
`docs/handoffs/sprint.md`.

No other files were modified by this work. `src/main.ts`, `src/core/types.ts`,
`docs/TASKS.md`, `docs/STATE.md` and the rest of the tree were left untouched.

## Built

### Course (`src/game/sprint.ts`)
- Picks the first usable spline whose id contains `highway` (case-insensitive),
  otherwise the longest closed spline with ≥ 2 samples and a finite length.
  No usable spline ⇒ `start()` returns `null` and every method is a no-op
  (`gateCount` stays 0, `distanceToNext` stays `Infinity`).
- Start pose is sample 0 of the chosen spline: centerline `point` and
  `yaw = atan2(tangent.x, tangent.z)` (yaw 0 if the tangent is degenerate).
- Ten gates spaced `length / 10` apart in arc length, the first at 260 m ahead
  of sample 0. Each gate snaps to the nearest real road sample (3 m spacing),
  so it sits exactly on the centerline; on the highway the first gate lands at
  ≈ 260.2 m and the spacing is within ~1.5 m of 833.2 m.
- Gate detection is 2D: advance when the car is closer than
  `max(13, roadWidth * 0.85)` to the next gate center. Highway width 14 m ⇒
  13 m. Passing gate 10 finishes the run.
- Shared GPU resources: one box geometry for pylons, one for the top beam, one
  cylinder pair for the beacon. Three material pairs (next / upcoming / passed)
  are swapped by reference, so advancing a gate costs no allocations and no
  material rebuilds. One `THREE.Group` (`sprint-gates`) owns all arches and the
  beacon; `dispose()` removes it and disposes every geometry/material.
- No per-frame vectors/objects are created in `update()`; metrics are computed
  into existing fields, the pulse is scalar math, and the beacon follows the
  next gate.

### Gate visuals
- Arch: two 0.46 m square pylons at ±(width/2 + 0.6) and a top beam centered
  2.6 m above the road, spanning the pylons.
- Next gate: orange `#ff6a3d`, emissive frame 2.0 / beam 3.8, pulsing at
  2.6 rad/s. A tall additive beacon column (170 m, 0.6 m HDR core + 2.0 m halo,
  `depthWrite: false`, `toneMapped: false`) stands on the next gate and pulses
  at 3.1 rad/s. It is visible while running and hidden otherwise.
- Upcoming gates: cyan `#4dd8ff`, dimmer (0.55 / 1.45). Passed gates: same
  cyan at very low emissive (0.05 / 0.16). While idle all ten gates are
  upcoming cyan; after finishing all are passed dim.
- Bloom threshold is 0.82 in `core/engine.ts`, so the beacon blooms at night
  and still reads in daylight.

### Timing, state and persistence
- `status` moves `idle → running → finished → running…`; `stop()` returns to
  `idle`, clears `lastTime`/`newBest`, and keeps the best time.
- `elapsed` accumulates only while running; `update()` is also what drives the
  finish-card countdown, so pausing the game (engine only calls `update` while
  mode is `playing`) freezes both the timer and the card.
- On finish: `lastTime = elapsed`, best updated if faster, card shown for 8 s,
  then the overlay hides itself. `status` stays `finished` (so the final time
  remains in `getState()`) until a new `start()` or `stop()`.
- Best time is cached in memory and loaded in the constructor even while idle.
  Persisted under `horizon-drive.sprint.v1` as a plain decimal string. The
  loader also tolerates a JSON number/string or an object with
  `bestTime` / `best` / `time`. Values must be finite and within 5..3600 s;
  anything else (or a throwing `localStorage`) yields `null`. Saves outside
  that range are skipped to keep storage consistent with the loader. All
  storage access is wrapped in `try/catch`.
- `getState()` returns the frozen `SprintState`: `distanceToNext` is `Infinity`
  and `bearingToNext` is 0 unless running; `bearingToNext` is
  `atan2(gateX - carX, gateZ - carZ)`.

### Overlay (`src/game/sprint.ts` + `src/game/sprint.css`)
- `main.ts` creates `<div id="sprint">`; the constructor adds `sp-root`,
  `aria-hidden="true"` and the overlay markup, and `dispose()` clears the
  markup/classes but leaves the element itself alone.
- The root is fixed, full-screen, `pointer-events: none`, z-index 15 (HUD is
  10, menus are 20). Every class is `sp-` prefixed.
- Running HUD, top-center glass panel: "HORIZON SPRINT", `GATE n/10`, large
  tabular `M:SS.mmm` timer, best line, and a "NEXT GATE" row with distance in
  meters plus a circular arrow rotated by `bearingToNext − heading`, where
  heading comes from `telemetry.forward` (`atan2(fx, fz)`). The arrow uses a
  precomputed 360-entry transform table; DOM text is only written when the
  displayed millisecond, gate, meter value or arrow degree actually changes.
- Finish card: "SPRINT COMPLETE", final time, best time, a "NEW BEST" pill when
  applicable, and "Press T to race again · Esc for menu". Hidden after ~8 s via
  the `sp-finished` class.
- Styling follows the existing dark-glass language (orange/cyan accents,
  system font stack, tabular numerals, fixed panel widths). Responsive at
  900 px, plus a short-viewport rule at 640 px height. `prefers-reduced-motion`
  disables the pulse/glow animations and collapses transitions.

## Public API / signatures kept

`SprintMode` (`src/game/sprint.ts`) — constructor and methods unchanged:

- `constructor(scene: THREE.Scene, world: WorldSampler, roads: RoadQuery, overlayRoot: HTMLElement)`
- `start(): { position: THREE.Vector3; yaw: number } | null`
- `stop(): void`
- `update(dt: number, telemetry: CarTelemetry): void`
- `isActive(): boolean` — true only while `status === 'running'`
- `getState(): SprintState`
- `dispose(): void`

`WorldSampler` is only used as a fallback for gate height if a road sample's Y
is not finite; normal gate heights come from the spline centerline so arches
sit on the road. `src/game/sprint.css` is imported from `sprint.ts`, so Vite
bundles it with the app.

## Constants / tuning knobs

| Constant | Value | Effect |
|---|---|---|
| `SPRINT_KEY` | `horizon-drive.sprint.v1` | localStorage key |
| `GATE_COUNT` | 10 | gates per run |
| `FIRST_GATE_AHEAD` | 260 m | arc distance from start to gate 1 |
| `MIN_CATCH_RADIUS` | 13 m | minimum 2D gate trigger radius |
| `CATCH_RADIUS_FACTOR` | 0.85 | × road width (14 m ⇒ 11.9 m, so 13 wins) |
| `PYLON_CLEARANCE` | 0.6 m | pylon offset beyond each asphalt edge |
| `PYLON_SIZE` / `PYLON_HEIGHT` | 0.46 / 3.1 m | arch legs |
| `BEAM_HEIGHT` / `BEAM_THICKNESS` / `BEAM_DEPTH` | 2.6 / 0.34 / 0.52 m | top beam |
| `BEACON_HEIGHT` | 170 m | column length |
| `BEACON_CORE_RADIUS` / `BEACON_HALO_RADIUS` | 0.6 / 2.0 m | column thickness |
| `BEACON_CORE_OPACITY` / `BEACON_HALO_OPACITY` | 0.62 / 0.28 | additive strength |
| `NEXT_FRAME_EMISSIVE` / `NEXT_BEAM_EMISSIVE` | 2.0 / 3.8 | orange gate glow |
| `UPCOMING_FRAME_EMISSIVE` / `UPCOMING_BEAM_EMISSIVE` | 0.55 / 1.45 | cyan gate glow |
| `PASSED_FRAME_EMISSIVE` / `PASSED_BEAM_EMISSIVE` | 0.05 / 0.16 | dim passed gates |
| `PULSE_SPEED` / `BEACON_PULSE_SPEED` | 2.6 / 3.1 rad/s | gate/beacon pulsing |
| `MIN_BEST_TIME` / `MAX_BEST_TIME` | 5 / 3600 s | accepted persisted best |
| `FINISH_CARD_SECONDS` | 8 s | card lifetime |

Beacon colors are set as HDR RGB (`coreMat.color.setRGB(3.0, 0.75, 0.2)`,
halo `1.2, 0.3, 0.09`), not plain hex, to bloom after tone mapping.

## Verification

- `npm run check` and `npm run build` pass.
- Throwaway esbuild + Node harness outside the repo (fake DOM/scene/world/
  storage) — 149/149 assertions:
  - no splines / open-only splines ⇒ `start() === null`, `gateCount 0`,
    idle no-op update, clean double `dispose()`;
  - highway selection beats longer loops; fallback picks the longest closed
    spline; id match is case-insensitive;
  - start pose equals sample 0 and its tangent yaw; first gate ≈ 260 m ahead,
    10 gates, even spacing, pylon clearance, 2.6 m beam, gate Y at road height;
  - material state transitions (idle cyan → next orange → passed dim), beacon
    follows the next gate and hides on finish/stop;
  - timer accumulation, gate labels, finish at gate 10, 8 s card countdown,
    slower second run keeps the best and hides "NEW BEST", faster run updates
    and persists it, `stop()` keeps the best;
  - persistence: plain number, JSON number/string, `{bestTime}` object, bounds
    5 and 3600, rejection of `NaN`/`Infinity`/4.999/3600.001/`abc`/`true`/
    `[]`/bad objects/empty, and a throwing `localStorage`;
  - NaN dt/position guards and disposal removing the group/clearing the DOM.
- Headless Chromium pass against `vite preview` (no console errors/warnings):
  - `T` starts the sprint, HUD showed `0:00.xxx`, `GATE 1/10`, `260 m` and a
    rotated arrow; driving/teleporting through all ten gates advanced the
    label each time and finished the run;
  - finish card showed final/best/`NEW BEST`, `localStorage` held the run
    time, and the card hid itself after ~8.5 s while `status` stayed
    `finished`;
  - `T` restarted with the best preserved; `Esc` paused with the timer frozen
    (0.6002 s before/after a 1 s wait) and resumed correctly;
  - layouts checked at 1440×900, 900×640, 820×620, 1440×640 and 360×740; the
    finish title stays on one line and panels stay centered without overflow;
  - screenshots were reviewed for the start pose, gate approach day/night, a
    far night beacon view, finish card, pause menu layering and responsive
    layouts (scratch only, not committed).

## Known issues / notes

- **Beacon is deliberately strong up close.** The additive cylinder pair can
  wash out the arch's top beam when standing within ~50 m of the next gate,
  especially at night; from ~400 m it reads as a thin bright column. Lower
  `BEACON_CORE_OPACITY` / `BEACON_HALO_OPACITY` or the radii if that is too
  much.
- **Gates snap to 3 m road samples.** Arc positions are within ~1.5 m of the
  exact `length / 10` spacing; the first gate is ≈ 260.2 m rather than exactly
  260 m. The trigger radius makes this irrelevant in play.
- **Gates are always in the world.** They are dim cyan while idle (useful as
  course markers), so the highway has ten arches even outside sprint mode.
  The beacon and HUD are only active while running.
- **Finish card timing pauses with the game.** `update()` drives the 8 s
  countdown and the engine only calls it while playing, so opening the pause
  menu freezes the card (and the timer) until resume. This is intentional but
  means the card can stay up indefinitely while paused.
- **Persistence format is a plain string** (`"84.321"`), not JSON like
  `src/save/save.ts`; the loader is tolerant of both. Values outside 5..3600 s
  are neither loaded nor saved, but a faster-than-5 s debug/teleport run still
  counts as an in-memory best for that session.
- **Timer display truncates to whole milliseconds** (`floor`), so it can read
  `0:00.000` on the first frame; final times are the raw float, formatted the
  same way.
- **Overlay is informational only** (`aria-hidden`, no pointer events). It
  does not add key handlers; `T`/`Esc` remain owned by `main.ts`/`input.ts`.
- **No textures or network.** All gate/beacon resources are procedural meshes
  and materials; disposal is covered by the harness, but a full scene teardown
  was not exercised because the game keeps `#sprint` for its lifetime.

## Suggested next steps

1. Playtest the catch radius: 13 m is wider than the 14 m road, so a gate can
   be cleared from the shoulder/verge. Tighten `MIN_CATCH_RADIUS` or require
   crossing the arch plane if shortcuts matter.
2. Judge the beacon brightness on a real display at night; adjust opacity/
   radius constants above if the near-gate bloom is distracting.
3. If more courses are wanted later, generalize `pickCourse` to accept an
   explicit spline id and store one best time per course (key suffix).
4. Optional polish: a short 3-2-1 countdown before the timer starts, and a
   small "gate cleared" flash/sound — both would need new fields or hooks and
   were outside this task's contract.
