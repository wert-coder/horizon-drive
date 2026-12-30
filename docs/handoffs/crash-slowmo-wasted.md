# Handoff — fatal crash slow-motion WASTED cue & crash audio/logic

Status: **implemented and locally verified on feature branch
`feat/crash-slowmo-wasted`** (base `main` at `98f0e75`, after v0.9 merged).
Awaiting explicit approval to merge to `main` and deploy. Not released:
`package.json` stays `0.8.0`, title footer stays `V0.8 · AMALFI COAST`,
production stays v0.8.0.

Plan: [`docs/plans/crash-slowmo-wasted.md`](../plans/crash-slowmo-wasted.md).

## Scope delivered

- **WASTED slow-motion state** (`src/main.ts`, `src/core/types.ts`):
  `Mode` adds `'wasted'`; `triggerGameOver(cause)` captures
  `GameOverSummary` at the fatal hit and starts a 4.2 s real-time cue
  immediately (world/car simulation at 0.2×, neutral controls, controls
  locked, HUD/telemetry hidden, world map closed, pause menu closed).
  Snapshots add `sessionFlags.wasted` and
  `wasted: { active, elapsed, duration, remaining, timeScale,
  overlayVisible }`; `gameOver` / `sessionFlags.gameOver` remain
  `mode === 'gameover'`. `finishWasted()` plants the wreck, restores the
  chase camera, removes the overlay and opens Game Over with the existing
  labels/restart flow. `beginDrive`, `quitToTitle` and
  `exitMultiplayerWorld` clear WASTED state.
- **Wreck camera** (`src/main.ts`): exterior offset captured at trigger
  (cockpit/hood falls back to chase-style behind-car framing), smooth
  anchor follow, 0.34 rad orbit, +1.7 m pull-back, +0.65 m rise, FOV
  46–84 → 52, 0.5 s decaying impact jitter, terrain clamp `ground + 0.55`,
  static fallback under `prefers-reduced-motion`; allocation-free.
- **Fatal crash logic & wreck slide** (`src/vehicle/car.ts`):
  `handleCrash` emits `onCrash`/`onImpact` before `wreck(damageKind)` so
  fatal impacts keep crash audio/FX while already-wrecked shells stay
  silent; `beginFatalSlowmo(stopSimSeconds)`, `setWreckBrakeScale(scale)`
  (clamped 1..12, `WRECK_BRAKE * scale`) and `stopWreckMotion()` (zeroes
  planar velocity/yaw/slip at handoff); brake scale resets in `reset`,
  `restoreForNewRun` and healthy `setHp`. Multiplayer still bypasses
  single-player Game Over via `triggerGameOver`'s `mpInWorld` early
  return; the reworked `audio.crash()` applies to MP hits.
- **WASTED overlay** (`src/ui/menus.ts`, `src/ui/ui.css`,
  `src/style.css`): non-interactive `.hd-wasted` inside `.hd-menu-root`
  before `.hd-menu` (`z-index: 0` under `.hd-menu` `z-index: 1`;
  `[data-wasted-root]`, `data-view="wasted"`, `data-wasted="title|cause|
  vehicle"`), red/desaturated grade, letterbox bars, vignette,
  `RUN TERMINATED` kicker, title slam, cause/vehicle footer and blackout
  fade; `showWasted` / `hideWasted` / `isWastedOpen`; hidden state snaps
  so handoff cuts cleanly from black; `body.hd-wasted-active #game` grade
  (filter transition only while active); phone/landscape and
  reduced-motion variants. All existing QA selectors/title copy kept.
- **Crash audio** (`src/audio/engine-audio.ts`): `crash()` replaced with
  layered sub-bass punch, thud, kind-scaled material crunch, metal ring,
  glass shards, debris tails and sparkle scaled by intensity/HP loss;
  `wasted()` fatal stinger plays once at trigger; `gameOver()` kept for
  compatibility (not called at handoff).
- **QA** (`scripts/qa-damage.mjs`, `scripts/qa-circuit.mjs`):
  `qa:damage` adds 4 WASTED checks (immediate cue/overlay/summary freeze/
  controls locked/HUD hidden/Game Over hidden; mid-cue title reveal with
  frozen stats; handoff clears overlay and opens Game Over + HMS; direct
  `setHp(0)` shows WASTED first) and waits for `mode === 'gameover'`
  before existing checks; `qa:circuit` adds a WASTED-first check in the
  Time Trial wreck test, resumes the paused QA clock, then verifies the
  Time Trial Game Over copy and fresh-grid restart.

## Verification (local, branch build)

Build: `assets/index-DcisBGCP.js` (1,425.21 kB, 412.08 kB gzip) +
`assets/index-8UZ2HW6L.css` (159.83 kB, 29.23 kB gzip); boot/title footer
`V0.8 · AMALFI COAST`; package `0.8.0`.

- `npm run check`: pass.
- `npm run check:worker`: pass.
- `npm run test:worker`: 2/2 pass.
- `npm run build`: pass.
- `qa:damage`: **52/52** checks, 0 console issues.
- `qa:circuit`: **35/35** checks, 0 console issues (title footer `V0.8`,
  meta `HORIZON RING`, Time Trial wreck WASTED → Game Over → restart).
- `qa:race`: **119/119** checks (local Worker/DO + Chromium, run on the
  final tree; MP flow unaffected).
- `qa:crash`: 11/11; `qa:solid`: 79/79; `qa:mobile`: 20/20; `qa:pov`:
  106/106; `qa:endless`: 19/19; `qa:aaa`: 22/22; `qa:lanes`: 27/27;
  `qa:roads`: PASS (113 checks, 0 console issues); `qa:sprint`: PASS;
  `qa:preview`: 21/21; `qa:smoke`: PASS — all 0 console issues.
- Headless probe (1280×720, preview on `127.0.0.1:4181`): `setHp(0)` at
  42.8 km/h → `mode='wasted'` at T+150 ms with overlay visible, HUD off,
  Game Over closed, `sessionTime` frozen at 2.51, speed sliding 41 → 36 →
  25 → 17 → 5 → 0 km/h by ~T+3.0 s, camera orbiting/pulling back/FOV
  66 → 52, title visible by ~T+1.0 s, blackout at T+3.7 s, handoff to
  `mode='gameover'` by T+4.4 s (`wasted.overlayVisible=false`,
  `wasted.active=false`, Game Over view active, HUD on, camera restored,
  `cockpitActive=true`). Captures at 1.5 s / 3.0 s / 3.7 s reviewed
  (letterboxed red-graded wreck with `WASTED` / `CHASSIS FAILURE` /
  `HORIZON GT · IMPACT FATAL`, then blackout); raw shots kept in session
  temp only.

## Not re-run on this branch

`qa:garage`, `qa:visual`, `qa:handling` (no changes to those systems).
`qa:race` was run on the final tree (119/119).

## Known limits / follow-ups

- Cue is 4.2 s real-time and cannot be skipped; reduced-motion keeps a
  static framing (no orbit/zoom/jitter).
- QA scripts that pause the deterministic clock must resume it
  (`simPause(false)`) for the cue to finish.
- Release prep (version/footer bump to v0.9.0, full 17-suite matrix,
  tag, deploy, live QA) remains pending user approval; v0.9 code is on
  `main` (`98f0e75`) at package 0.8.0.
