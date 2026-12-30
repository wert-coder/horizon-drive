# Handoff — fatal crash slow-motion GAME OVER cue & crash audio/logic

Status: **implemented on `feat/crash-slowmo-wasted`, merged to `main` at
`c5f929e` (`b09f569` feature + `c5f929e` GAME OVER title follow-up),
deployed live 2026-12-30 and shipped in the v0.9.0 release** (tag
`v0.9.0`, release commit `release: v0.9.0`; `package.json` 0.9.0, title
footer `V0.9 · AMALFI COAST`, release bundle
`assets/index-B5TuMcKz.js` + `assets/index-Cf9uQLX4.css`). Local 17-suite
release matrix + live QA green; see `docs/QA.md` § Release verification —
v0.9.0.

Plan: [`docs/plans/crash-slowmo-wasted.md`](../plans/crash-slowmo-wasted.md).

## Scope delivered

- **GAME OVER slow-motion state** (`src/main.ts`, `src/core/types.ts`):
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
  `exitMultiplayerWorld` clear GAME OVER state.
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
- **GAME OVER overlay** (`src/ui/menus.ts`, `src/ui/ui.css`,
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
  `qa:damage` adds 4 GAME OVER checks (immediate cue/overlay/summary freeze/
  controls locked/HUD hidden/Game Over hidden; mid-cue title reveal with
  frozen stats; handoff clears overlay and opens Game Over + HUD; direct
  `setHp(0)` shows GAME OVER first) and waits for `mode === 'gameover'`
  before existing checks; `qa:circuit` adds a GAME OVER-first check in the
  Time Trial wreck test, resumes the paused QA clock, then verifies the
  Time Trial Game Over copy and fresh-grid restart.

## Verification (local final build + live)

Build: `assets/index-DTMn_nWo.js` (1,425.21 kB, 412.08 kB gzip) +
`assets/index-Cf9uQLX4.css` (159.85 kB, 29.24 kB gzip); boot/title footer
`V0.8 · AMALFI COAST`; package `0.8.0`.

- `npm run check`: pass.
- `npm run check:worker`: pass.
- `npm run test:worker`: 2/2 pass.
- `npm run build`: pass.
- `qa:damage`: **52/52** checks, 0 console issues.
- `qa:circuit`: **35/35** checks, 0 console issues (title footer `V0.8`,
  meta `HORIZON RING`, Time Trial wreck GAME OVER → Game Over → restart).
- `qa:race`: **119/119** checks (local Worker/DO + Chromium, run on the
  final tree; MP flow unaffected).
- `qa:crash`: 11/11; `qa:solid`: 79/79; `qa:mobile`: 20/20; `qa:pov`:
  106/106; `qa:endless`: 19/19; `qa:aaa`: 22/22; `qa:lanes`: 27/27;
  `qa:roads`: PASS (113 checks, 0 console issues); `qa:sprint`: PASS;
  `qa:preview`: 21/21; `qa:smoke`: PASS — all 0 console issues.
  `qa:crash`/`qa:mobile`/`qa:sprint`/`qa:preview`/`qa:smoke` were re-run
  on the final title build `DTMn_nWo`; `qa:solid`/`qa:pov`/`qa:endless`/
  `qa:aaa`/`qa:lanes`/`qa:roads` ran on the pre-title branch build
  `DcisBGCP` (only overlay title text/sizing changed afterwards).
- Headless probe (1280×720, preview on `127.0.0.1:4181`): `setHp(0)` at
  42.8 km/h → `mode='wasted'` at T+150 ms with overlay visible, HUD off,
  Game Over closed, `sessionTime` frozen at 2.51, speed sliding 41 → 36 →
  25 → 17 → 5 → 0 km/h by ~T+3.0 s, camera orbiting/pulling back/FOV
  66 → 52, title visible by ~T+1.0 s, blackout at T+3.7 s, handoff to
  `mode='gameover'` by T+4.4 s (`wasted.overlayVisible=false`,
  `wasted.active=false`, Game Over view active, HUD on, camera restored,
  `cockpitActive=true`). Captures at 1.5 s / 3.0 s / 3.7 s reviewed
  (letterboxed red-graded wreck with `GAME OVER` / `CHASSIS FAILURE` /
  `HORIZON GT · IMPACT FATAL`, then blackout); raw shots kept in session
  temp only.
- Phone fit probe (390×844 portrait, 844×390 landscape): T+1.6 s
  `mode='wasted'`, `GAME OVER` opacity 1, 0 console issues; title 315.6 px
  wide / 53.04 px font inside 390 px portrait and 542.3 px wide / 92 px
  font inside 844 px landscape; screenshots reviewed.
- Real-collision fatal-crash probe (preview `:4180` and production):
  teleported to a highway lane facing the guardrail at HP 3 and held
  Shift+W; first non-playing state at ~1.27 s (preview) / ~1.31 s (live)
  was `mode='wasted'`, `gameOver=false`, `wasted.active/overlayVisible=
  true`, `wreckCause='guardrail'`, `sessionFlags.wasted=true`; +300 ms
  overlay `hd-wasted hd-active` visible with title `GAME OVER`, Game Over
  view inactive; +1.6 s still `wasted`; handoff to `mode='gameover'`, overlay
  hidden, Game Over view active; 0 console issues; live capture reviewed.

## Landing + deploy (2026-12-30)

- `feat/crash-slowmo-wasted` pushed; `main` fast-forwarded
  `98f0e75 → b09f569 → c5f929e` and pushed (`main == origin/main ==
  c5f929e`, clean tree).
- `npm run deploy` from `c5f929e` exit 0: 3 new/modified assets uploaded;
  served live HTML references `assets/index-DTMn_nWo.js` +
  `assets/index-Cf9uQLX4.css` (both 200); `/api/health`
  `{ok:true,service:'horizon-drive',protocol:1}`.
- Live QA on production (serial, 0 console issues): `qa:aaa` 22/22,
  `qa:smoke` PASS, `qa:crash` 11/11, `qa:circuit` 35/35, `qa:damage` 52/52,
  `qa:mobile` 20/20, `qa:endless` 19/19, `qa:sprint` PASS, `qa:preview`
  21/21. `qa:damage`'s first live attempt hit an initial 30 s `page.goto`
  timeout; rerun passed with no threshold changes.
- Live headless probe: T+150 ms `mode='wasted'` overlay visible / HUD off /
  Game Over closed / `sessionTime` frozen; T+1.5 s title `GAME OVER`, speed
  16.8 km/h, FOV 62; T+3.0 s speed 0, FOV 54.8; T+4.4 s `mode='gameover'`,
  overlay hidden, Game Over view/menu active, HUD visible, camera restored,
  `cockpitActive=true`; 0 console issues.

## Follow-up after user feedback

- Slow-motion card title changed from the temporary WASTED label to
  `GAME OVER` (the user asked for a different label); internal identifiers
  keep the `wasted` prefix (`mode='wasted'`, `[data-wasted-root]`,
  `snapshot().wasted`, `[data-wasted="title"]`). Title sizing retuned for
  the longer text (desktop 12.4vw max 174 px, portrait 13.6vw max 86 px,
  landscape 11vw max 92 px, `white-space: nowrap`) and verified on
  desktop + phone viewports.
- Local preview on `:4180` had been left on the pre-crash v0.9 bundle
  (`index-Dv39T68T.js` / `index-nAfWQ8sI.css`), which is why the cue did
  not show there; the preview was killed and restarted from `main`
  `c5f929e`, and both `:4180` and production now serve `DTMn_nWo` /
  `Cf9uQLX4` with the cue verified by probe.
- Real-collision fatal-crash probe on preview `:4180` and live confirmed
  a normal guardrail crash enters the slow-motion GAME OVER cue immediately
  and hands off to Game Over after the cue (see Verification).

## Not re-run on final build

`qa:garage`, `qa:visual`, `qa:handling` (no changes to those systems);
`qa:solid`, `qa:pov`, `qa:endless`, `qa:aaa`, `qa:lanes`, `qa:roads` were
not re-run locally after the title-only revision (pre-title results above;
live `qa:aaa`/`qa:endless` re-run green). `qa:race` passed 119/119 on the
final tree.

## Known limits / follow-ups

- Cue is 4.2 s real-time and cannot be skipped; reduced-motion keeps a
  static framing (no orbit/zoom/jitter).
- QA scripts that pause the deterministic clock must resume it
  (`simPause(false)`) for the cue to finish.
- Shipped in **v0.9.0** (2026-12-30, tag `v0.9.0`, `package.json` 0.9.0,
  footer `V0.9 · AMALFI COAST`); the full 17-suite release matrix and
  live QA are recorded in `docs/QA.md` § Release verification — v0.9.0.
