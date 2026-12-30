# Plan — Fatal crash slow-motion "GAME OVER" cue & crash audio/logic

Status: **released in v0.9.0** (2026-12-30, tag `v0.9.0`, release
`release: v0.9.0`, deployed live). Implemented on
`feat/crash-slowmo-wasted` (branched from `main` `98f0e75`, after v0.9
merged), merged to `main` at `c5f929e` (`b09f569` feature + `c5f929e`
GAME OVER title follow-up) and shipped in the v0.9.0 build (`package.json`
0.9.0, title footer `V0.9 · AMALFI COAST`).

## Goal

- Make the fatal crash sound and crash logic better: fatal impacts still
  play the crash audio/FX, the wreck slides to a believable stop, and
  repeated contacts on an already-wrecked car stay silent.
- After a fatal single-player crash, show a GTA 5-style slow-motion
  **GAME OVER** cinematic immediately; open the Game Over screen/menu only
  after the cue ends (about 4.2 s).
- Keep multiplayer unchanged: `triggerGameOver` still returns early while
  `mpInWorld` (server respawn/results own MP wrecks); the reworked
  `audio.crash()` applies to MP hits too.

## Design

### State machine (`src/main.ts`)

- `Mode` adds `'wasted'`: `playing → wasted → gameover → playing (RESTART)
  | title`. `SessionFlags.wasted` and `snapshot().wasted { active, elapsed,
  duration, remaining, timeScale, overlayVisible }` expose the cue;
  `gameOver` / `sessionFlags.gameOver` stay `mode === 'gameover'`.
- `triggerGameOver(cause)` captures `GameOverSummary` immediately (stats
  frozen at the fatal hit), closes the pause menu and world map, sets
  `mode = 'wasted'`, stores `wastedStartMs = performance.now()`, calls
  `car.beginFatalSlowmo(...)`, captures the camera framing, disables the
  cockpit shell, hides HUD/telemetry, and calls `audio.wasted()` once.
- The frame loop treats `'wasted'` with `playing`/`gameover`: world/car
  step at `dt * 0.2` with neutral controls, sky follows `simDt`, real-time
  `wastedElapsed` derives from `performance.now()` (matches the CSS
  timeline), `applyWastedCamera(dt)` overrides the chase camera, and
  `finishWasted()` runs at 4.2 s. Stats/session time only advance in
  `playing`; HUD updates only in `playing`/`gameover`; speed FX and wind
  use the scaled speed.
- `finishWasted()` plants the wreck (`car.stopWreckMotion()`,
  `car.setWreckBrakeScale(1)`), restores the chase camera
  (`chase.setCockpitActive(true)`, `chase.snap()`), sets
  `mode = 'gameover'`, removes the GAME OVER overlay instantly, re-shows the
  HUD/telemetry, and opens `menus.showGameOver(summary)` (existing
  mode-aware labels and restart flow unchanged).
- Cleanup (`menus.hideWasted(true)`, `wastedElapsed = 0`, brake scale 1) on
  `beginDrive`, `quitToTitle` and `exitMultiplayerWorld`.

### Car (`src/vehicle/car.ts`)

- `handleCrash` fires `onCrash`/`onImpact` before `wreck(damageKind)` so
  fatal hits still produce impact audio/FX; contacts on an already-wrecked
  shell stay silent.
- `beginFatalSlowmo(stopSimSeconds)` sizes a brake-assist multiplier
  (`WRECK_BRAKE * wreckBrakeScale`, clamped 1..12) from current planar
  speed so the car stops within `0.72` of the slowed simulation time
  (`4.2 × 0.2 × 0.72 ≈ 0.605 s`).
- `stopWreckMotion()` zeroes residual planar velocity, yaw rate and slip
  at handoff; `setWreckBrakeScale(1)` resets in `reset`,
  `restoreForNewRun` and healthy `setHp`.

### Camera (`src/main.ts`)

- `applyWastedCamera(dt)`: captures the camera offset from the wreck at
  trigger (exterior); if the camera is within 3.2 m (cockpit/hood), falls
  back to a chase-style behind-car framing (`yaw + π`, radius 7.4, height
  2.5). Smooth anchor follow, 0.34 rad orbit sweep, +1.7 m pull-back,
  +0.65 m rise, FOV easing to 52, decaying 0.5 s impact jitter, terrain
  clamp `ground + 0.55`. Honors `prefers-reduced-motion` (static framing,
  no orbit/zoom/jitter). Allocation-free with scratch vectors.

### Overlay & styles (`src/ui/menus.ts`, `src/ui/ui.css`, `src/style.css`)

- `.hd-wasted` (`[data-wasted-root]`, `data-view="wasted"`, non-interactive
  `pointer-events: none`) sits inside `.hd-menu-root` before `.hd-menu`:
  `z-index: 0` under the menu shell (`z-index: 1`); no buttons/links/
  focusable nodes. Red/desaturated grade, letterbox bars, vignette,
  `RUN TERMINATED` kicker, `GAME OVER` title slam (`data-wasted="title"`),
  cause (`data-wasted="cause"` using `gameOverCauseLabel`) and vehicle/
  impact footer (`data-wasted="vehicle"`), then a blackout fade over the
  last ~0.9 s.
- `body.hd-wasted-active #game` desaturates/dims the WebGL canvas; the
  filter transition lives only on the active state so normal driving
  keeps no canvas transition.
- Hidden state snaps (`transition: none`) so handoff to Game Over cuts
  cleanly from black; reduced-motion and phone/landscape variants included.
- `Menus.showWasted(cause, vehicleId)`, `hideWasted(immediate)`,
  `isWastedOpen()`.

### Audio (`src/audio/engine-audio.ts`)

- `crash(intensity, kind, hpDelta)` reworked into layered synthesis:
  sub-bass punch, low thud, material crunch (kind-scaled), metal ring,
  glass shards, debris tails and sparkle, scaled by intensity and HP loss.
- `wasted()` fatal stinger (low brass-like swell + descending tone +
  sub hit) plays once at trigger; `gameOver()` is kept for compatibility
  but not called at handoff (no double stinger).

### QA (`scripts/qa-damage.mjs`, `scripts/qa-circuit.mjs`)

- `qa:damage` 52/52: new checks assert immediate GAME OVER mode/overlay/
  summary freeze/controls lock/HUD hidden/Game Over hidden, mid-cue title
  reveal with frozen stats, clean handoff to Game Over, and GAME OVER-first
  after a direct `setHp(0)` wreck; existing Game Over/wrecked HUD checks
  wait for `mode === 'gameover'`.
- `qa:circuit` 35/35: Time Trial wreck asserts GAME OVER first (while the QA
  clock is paused), resumes the clock, then verifies Game Over Time Trial
  copy and fresh-grid restart.

## Files

- `src/main.ts`, `src/vehicle/car.ts`, `src/audio/engine-audio.ts`,
  `src/ui/menus.ts`, `src/ui/ui.css`, `src/style.css`,
  `src/core/types.ts`, `scripts/qa-damage.mjs`, `scripts/qa-circuit.mjs`,
  docs.

## Acceptance

- Fatal single-player crash immediately shows the slow-motion GAME OVER cue
  (controls locked, HUD hidden, summary/stats frozen, Game Over not yet
  visible), then Game Over opens at ~4.2 s with existing copy, stats,
  wrecked HUD, frozen-world and restart behavior in Free Roam, Endless,
  Sprint and Time Trial.
- Multiplayer wrecks still bypass the single-player Game Over flow.
- No new npm packages, no external assets/network calls, QA selectors
  preserved (`[data-mp]`, `.hd-gameover`, `[data-view="gameover"]`,
  `gameover-restart|title`, `data-go` cells, title footer `V0.8`, meta
  `HORIZON RING`).

## Limits

- No skip input during the cue (intentional); reduced-motion only
  disables orbit/zoom/jitter.
- The cue uses real time (`performance.now()`); QA runs that pause the
  simulation clock must unpause to let the handoff occur.
