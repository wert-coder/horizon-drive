# Changelog

All notable changes to Horizon Drive are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)
and the project uses [Semantic Versioning](https://semver.org/):
`MAJOR.MINOR.PATCH` with `0.x` minor releases for user-visible feature
milestones. Release rules, the version train and the per-release checklist
live in [`docs/RELEASES.md`](docs/RELEASES.md); verification evidence lives in
[`docs/QA.md`](docs/QA.md) and `docs/handoffs/`.

## [Unreleased]

- PF-00 performance baseline, harness & budgets (measurement only): new
  `scripts/qa-perf.mjs` (`npm run qa:perf`) Playwright/Chromium harness —
  6 profiles (`desktop-high-1440`, `desktop-high-1920`, `desktop-low-1440`,
  `desktop-low-1920`, `phone-unthrottled`, `phone-throttled` 4× CPU) × 8
  scenarios (`title`, `garage`, `free-roam`, `pause`, `gameover`,
  `endless`, `sprint`, `ring-tt`) with valid-scenario checks, fps/p50/p95/
  p99 frame metrics, long tasks, JS heap, HUD/map/gauge draw counters,
  Endless chunk-slice/tile-rebuild timings, boot marks, and dist bundle +
  GLB size readout; `scripts/perf-budgets.mjs` freezes the 2027-01-01
  baseline (Run A + spliced Run B median, validation Run C) and ±3%
  noise-tolerance gates; `src/core/perf-debug.ts` adds allocation-free
  `__HD__.perfDebug()`, additive snapshot `renderInfo` / `frameCount` and
  HUD `MapDebug` draw counters. No gameplay, rendering, physics, world,
  audio or save behaviour changed. Baseline tables in `docs/QA.md`,
  handoff `docs/handoffs/perf-pf00.md`.
- Road character RC-02 (Free Roam vertical features): authored `ROAD_CATALOG`
  (17 deterministic features, hash `9a83af52caf3e44c`): highway 2 tabletops +
  crest + dip + whoops + roller, connector-origin tabletop + dip + roller,
  mountain 3 crests + whoops, valley 2 whoops + roller + dip; town calm.
  `Roads` applies vertical-only lift after base grade limiting (junction,
  bridge and connector-end guards keep mouths pinned), deepens shoulder skirts
  on raised segments, and adds merged non-solid chevron/sign jump dressing.
  Adds additive `__HD__.roadCharacterDebug()` /
  `roadCharacterFeaturePose(featureId, arcOffset?)` hooks and extends
  `qa:airtime` with RC-02 catalog invariants, real-geometry clearance checks and
  4 real-road jump-grade probes.
- SO-01 Surroundings Phase 1 (Endless `temperate -> city`): pure environment
  contract/sampler (`src/shared/environments.ts`), runtime sky/fog and
  terrain/shoulder palette blending, deterministic procedural city buildings
  with geometry-matched colliders, minimap region tint, additive
  `__HD__.environments()` debug hook, and `qa:surroundings` (pure sampler
  invariants + opt-in browser probes).
- Road character RC-04 (Horizon Sprint inheritance + feedback polish): Sprint
  starts its first gate 425 m ahead so all ten gate planes clear every
  highway feature launch/landing envelope by ≥ 45 m and both tabletop jumps
  (with landing zones) sit between gates; best-time storage moves to
  `horizon-drive.sprint.highway-sprint-v2` (old `horizon-drive.sprint.v1`
  left untouched and never compared). Landing feedback adds a one-shot
  air-time toast (`AIR 1.42 S · 79 M`, ≥ 0.35 s, one DOM update per counted
  jump), an optional eased airborne FOV widen (0→+4° after 0.5 s, disabled
  under reduced motion), and a quiet airborne wind swell + scaled landing
  thump on existing audio nodes (silent when muted/volume 0). Additive
  camera/audio debug fields and RC-04 checks in `qa:airtime`, `qa:sprint`
  and `qa:audio`.
- Road character RC-03 (Endless Highway vertical feature deck): deterministic
  seeded deck (`ENDLESS_DECK_VERSION = 2`, seed `0x5eed1a7e`, hash
  `b8bd7faadfba3244`) over 1,600 m cycles — gentle intro roller at 420 m, a
  jump-grade Slot A from 1,540 m + optional Slot B from 1,960 m with a
  deterministic curvature fallback chain (tabletop → crest → whoops) and
  bridge clearance (23 features / 10 jump-grade over 0–15 km). The canonical
  smoothstep curvature moves to `endlessRoadCurvature()` (path unchanged).
  Solo Endless applies deck lift beside viaduct lift across road, shoulder,
  rails, terrain tiles, colliders and traffic, with embankment fill, merged
  painted chevrons + instanced non-solid jump signs, and a shared vertical
  span rule so an airborne player clears traffic roofs (MP highway sprint
  gates the deck off; shared path defaults flat; no worker/protocol/race-rule
  changes). Adds additive `__HD__.endlessVerticalFeatures()` /
  `__HD__.endlessDeckAt(s)` hooks and `featureLift`/`featureGrade`/`deck*`/
  `verticalFeatures` state; `qa:airtime` gains RC-03 pure + browser checks
  (incl. traffic height and jump-window sweep), `qa:endless` gains crest/dip
  save-reload determinism, `qa:race` asserts the MP gate and restore.

Procedural engine rev, speed and crash audio rework, plus the headless
`qa:audio` suite (merged to `main` and deployed 2026-12-31; next release).

### Added

- **Procedural engine rev sounds** (`src/audio/engine-audio.ts`): three
  detuned harmonic voices + sub + combustion burble, four-pole exhaust
  lowpass driven by rpm/load, intake induction layer that opens with
  throttle, overrun burble on lift-off and real load from
  `telemetry.throttleInput` (with acceleration-proxy/boost fallback).
  Free-rev in neutral (`gear === 0`), launch clutch slip, upshift
  fuel-cut dip + exhaust pop (`0.17 s`), downshift rev-match blip
  (`0.22 s`), rolling coast-to-neutral unload dip, per-vehicle profile
  (`pitchBase`, `pitchRedline`, `timbre`, `audioMaxSpeedKph`) via
  `specOf`, and damage-stage rough running / misfires / heavy / critical
  klaxon / wrecked engine mute while fire crackle continues.
- **Procedural speed sounds**: wind body buffeting + high-speed hiss,
  tyre roll + road-speed whine, surface layers (dirt/sand grit + rumble,
  muted grass, sand hiss, airborne drop-out), slip-driven skid, boost
  whoosh + swept whistle, throttle-lift turbo blow-off and pad; all scale
  with speed/profile and ramp smoothly without per-update allocation.
- **Crash sound rework**: layered one-shot synth (leading transient +
  heavy micro-crack, sub punch, body thud, intensity/HP-scaled material
  crunch, material layers for guardrail/median/boundary metal ring +
  scrape + body, pole inharmonic ring, traffic plastic crack + glass,
  tree wood knock + splinter + rustle, rock/building boom + rumble +
  settle + dust/grit, soft thump), debris rattle, sparkle and fatal
  extras (`fatal-boom`, `fatal-tail`, `fatal-settle`); dedicated crash
  limiter + shared compressor with a polyphony budget (`CRASH_BUDGET_FREE
  0.7`, `MAX 3.2`, `POLY_FLOOR 0.42`, `0.22 s` decay) ducking rapid
  stacked impacts; pause fades `worldBus` while UI ticks still play; mute
  suppresses one-shots at source.
- **QA**: `scripts/qa-audio.mjs` (`npm run qa:audio`, **35/35** checks, 0
  console errors) — headless Chromium with real WebAudio covering
  pre-init safety, graph build, idle/neutral rev, upshift/downshift,
  pitch/brightness/load scaling, speed layers, surfaces, skid,
  boost/blow-off, full crash material matrix + heavy/fatal/rapid-burst
  budget + crash log bound, critical/wrecked layers, pause silence/
  resume, mute/unmute, live drive and clean console. Additive
  `__HD__.audioDebug()` / `AudioDebugPatch` / `AudioDebugState` QA hooks
  only; no telemetry, snapshot or gameplay contract changed.

### Changed

- Engine, motion and crash audio in `src/audio/engine-audio.ts` rebuilt on
  the existing procedural WebAudio graph (no new packages, remote assets
  or runtime network calls); public audio API unchanged; hot path
  (`stepAudio`) stays allocation-free.
- Docs: `docs/handoffs/audio-rework.md`, `docs/QA.md`, `docs/STATE.md`,
  `docs/TASKS.md`.

### Fixed

- **Multiplayer delivery-stall pose catch-up** (`fix/net01-stall-catchup`,
  merged to `main` in `53ac968`, deployed 2027-01-01): state samples delayed by a delivery stall can spend
  server-time-backed stall credit (`PoseStallCredit`, `grantPoseStallCredit`,
  `poseStepAllowedWithCatchUp`, `spendPoseWallet`) instead of being
  rejected forever by the 34 m single-step cap. Credit is clipped from the
  elapsed-time refill at the existing pose rate (`maxPlausibleSpeedMs * 1.6`),
  capped at 10 s (`maxPoseStallCreditMeters`, under half a lap), expires
  1.5 s after the gap, and resets on race start, respawn and reconnect.
  `advanceRacerProgress` is unchanged (solo/QA >34 m shortcut rejection
  intact); the worker walks longer catch-up steps along the track
  centreline in ≤30 m sub-steps (`advanceRacerProgressCatchUp`) so gates,
  laps and finish process in order, and widens the highway projection scan
  only for credit-backed catch-up. `qa:race` adds 8 NET-01 raw checks
  (**133/133**), solo `qa:smoke` / `qa:sprint` / `qa:circuit` 35/35 stay
  green.

## [0.9.0] - 2026-12-30

Multiplayer tracks, car-car collisions and lobby UI, plus the fatal crash
slow-motion GAME OVER cue and crash audio/logic rework.

### Fatal crash slow-motion "GAME OVER" cue & crash audio/logic

#### Added

- **GAME OVER cinematic before Game Over**: fatal single-player wrecks now
  enter a 4.2 s real-time slow-motion cue (`mode = 'wasted'`, world/car
  simulation at 0.2×, neutral controls locked, HUD/telemetry hidden,
  world map and pause menu closed) before the Game Over menu opens. The
  `GameOverSummary` and run stats freeze at the fatal hit; Game Over and
  the wrecked HUD open only at handoff (~4.2 s), with existing mode-aware
  labels and restart behavior in Free Roam, Endless, Sprint and Time
  Trial. Cleanup on restart/title/MP exit.
- **GAME OVER overlay** (`src/ui/menus.ts`, `src/ui/ui.css`,
  `src/style.css`): non-interactive `.hd-wasted` inside `.hd-menu-root`
  under the menu shell (`[data-wasted-root]`, `data-view="wasted"`,
  `data-wasted="title|cause|vehicle"`) with red/desaturated grade,
  letterbox bars, vignette, `RUN TERMINATED` kicker, title slam,
  cause/vehicle footer and blackout fade before handoff; canvas
  desaturation via `body.hd-wasted-active #game` (transition only while
  active); reduced-motion static fallback and phone/landscape variants.
  `Menus.showWasted` / `hideWasted` / `isWastedOpen`.
- **Wreck cinematic camera** (`src/main.ts`): captures the camera offset
  at trigger (cockpit/hood falls back to chase-style behind-car framing),
  smooth anchor follow, orbit sweep, pull-back + rise, FOV ease to 52,
  0.5 s decaying impact jitter, terrain clamp; reduced-motion disables
  orbit/zoom/jitter; chase camera restored at handoff.
- **Fatal crash logic & wreck slide** (`src/vehicle/car.ts`): fatal
  impacts emit `onCrash`/`onImpact` before `wreck(damageKind)` so crash
  audio/FX still play while already-wrecked shells stay silent;
  `beginFatalSlowmo`, `setWreckBrakeScale` (1..12× `WRECK_BRAKE`) sizes
  the brake assist so the wreck stops inside the cue; `stopWreckMotion`
  zeroes residual velocity/yaw/slip at handoff; brake scale resets on
  reset/restore/heal.
- **Crash & GAME OVER audio** (`src/audio/engine-audio.ts`): `crash()`
  reworked into layered sub-bass punch, low thud, kind-scaled material
  crunch, metal ring, glass shards, debris tails and sparkle scaled by
  intensity and HP loss; new `wasted()` fatal stinger at trigger;
  `gameOver()` retained for compatibility but no longer called at
  handoff (no double stinger). MP crash hits use the new `crash()`.
- **Snapshot/QA**: `Mode` adds `'wasted'`; `SessionFlags.wasted`;
  `snapshot().wasted { active, elapsed, duration, remaining, timeScale,
  overlayVisible }`; `gameOver` stays `mode === 'gameover'`. `qa:damage`
  extended to 52 checks (immediate GAME OVER cue/overlay/summary freeze/
  controls lock, mid-cue title reveal with frozen stats, handoff clears
  overlay + opens Game Over, direct wreck GAME OVER-first); `qa:circuit`
  extended to 35 checks (Time Trial wreck shows GAME OVER first, then Game
  Over/restart after resuming the QA clock).

#### Changed

- `triggerGameOver` now starts the slow-motion GAME OVER cue instead of
  opening Game Over immediately; Game Over state and `gameOver` snapshot
  flags are set only at handoff. Multiplayer early return (`mpInWorld`)
  unchanged.
- The slow-motion card title reads `GAME OVER` (replacing the temporary
  WASTED label); internal identifiers keep the `wasted` prefix and the
  title sizing was retuned for desktop/phone/landscape.
- `qa:damage` Game Over checks wait for `mode === 'gameover'` instead of
  a fixed 500–700 ms sleep; `qa:circuit` unpauses the QA clock so the
  real-time cue completes before the Game Over assertions.
- Docs: `docs/plans/crash-slowmo-wasted.md`,
  `docs/handoffs/crash-slowmo-wasted.md`, `docs/STATE.md`,
  `docs/TASKS.md`, `docs/QA.md`, `docs/ARCHITECTURE.md`,
  `docs/RELEASES.md`.

### Multiplayer tracks, car-car collisions and join/lobby UI

#### Added

- **Horizon Ring redesign**: new 41-point closed loop
  (`src/shared/circuit-path.ts`), 2,738.08 m, 1,369 samples, min radius
  31.36 m, continuous 1,370-capsule barrier chain (last odd sample wraps to
  sample 0), 8 grid slots, 3 sectors and unchanged 2–5 lap rules.
- **Shared track catalogue and Endless path**: `src/shared/track.ts` and
  `src/shared/endless-path.ts` (canonical highway centreline/lanes/poses
  shared by client, Worker and QA; `src/game/endless.ts` aliases it with
  identical runtime behavior). `ring` stays a 2–5 lap loop; `highway` adds
  a 3 km or 5 km point-to-point multiplayer sprint (default 3 km, 20 m
  corridor, 16 negative-`s` grid slots).
- **Endless Highway multiplayer sprint**: same lobby/ready/countdown/sync/
  damage/respawn/results/rematch flow as the ring, traffic-free endless
  world, shared highway minimap profile, sprint HUD variant (`ENDLESS
  HIGHWAY`, `MULTIPLAYER SPRINT`, `DISTANCE`/`TIME`/`TO GO`, distance
  cells and sprint finish card/standings).
- **Car-car collision**: remote multiplayer cars are exposed as moving
  colliders (`mp-remote-<id>`) through `queryNear`/`querySwept`, appended
  to the local car collider world in multiplayer; contacts physically
  block/shunt and are reported to the Worker as `hit kind:'car'`, which
  validates and applies symmetric damage to both cars (server overlap scan
  stays as fallback).
- **Join/lobby UI redesign**: setup view split into `1 YOUR DRIVER` /
  `2 HOW DO YOU WANT TO RACE?` with primary QUICK RACE, dedicated
  `HAVE A ROOM CODE?` join card and `OR HOST YOUR OWN ROOM` + CREATE ROOM;
  lobby config card with host track selector, ring lap row or highway
  distance row (inactive row hidden), disabled guest controls, updated
  host/guest copy and track-aware results kicker.
- **Protocol v1 additions**: optional `track`/`distanceM` on `lobby` and
  `start` client messages; `RoomConfig` emits `{laps, track, distanceM}`
  (`distanceM: 0` on ring) while older configs still parse. Host-only
  Worker coercion: highway forces `laps = 1` and snaps distance to
  3/5 km; ring clamps laps 2–5 and clears distance; guest lobby updates
  cannot change config.
- **QA**: `qa:race` extended to 119 checks (7 raw v0.9 protocol checks,
  highway 2-client browser flow, car-car collision browser flow, mobile
  landscape highway-lobby fit); `qa:circuit` updated to the new ring
  geometry (34/34).

#### Changed

- `src/shared/race-rules.ts` progress/respawn/corridor helpers are
  track-aware (`RacerProgress.track`/`distanceM`, linear sprint progress
  to the finish distance); ring defaults keep existing signatures.
- `RaceClient` exposes `currentTrack`/`currentDistanceM`/`currentLaps`,
  `getLocalGridPose()`, track/distance in `getState()`/`getHudData()`, and
  remote collider queries.
- `src/main.ts` enters the endless world at the local highway grid pose
  with traffic disabled for highway multiplayer, routes `mp-remote-*`
  impacts to `reportCarHit`, and restores traffic/title on exit.
- `car.reset()` samples ground height from `world.heightAt`.
- `__HD__` multiplayer/debug hooks accept `track`/`distanceM` and report
  them; `endless` snapshot reports `trafficDisabled`.
- Planning/docs updated (`docs/plans/v0.9-mp-tracks-collisions-ui.md`,
  `docs/STATE.md`, `docs/TASKS.md`, `docs/PLAN.md`, `docs/RELEASES.md`,
  `docs/ARCHITECTURE.md`, `docs/QA.md`, `docs/handoffs/v0.9.0.md`).

#### Fixed

- Multiplayer cars no longer phase through each other; contact is blocked
  by the swept solver and damages both cars via the race room.
- Horizon Ring barrier chain is continuous across the last odd sample.

## [0.8.0] - 2026-12-29

Live multiplayer and the Broadcast UI relaunch: W20–W23 ship same-origin
Worker + Durable Object rooms with 2–8 player races on the Horizon Ring, on
top of a Broadcast-style HUD, a real Amalfi Coast map with a shared 2048²
relief, per-zone crash physiology and the v0.6.0/v0.7.0 single-player
foundation (four-vehicle fleet, Horizon Ring Time Trial, live garage
showroom, Endless Highway, Horizon Sprint).

### Added

- **Live multiplayer (W20–W23)**: Cloudflare Worker routes (`worker/index.ts`)
  for same-origin `/ws` + `/api/health`; SQLite-backed `RaceRoom` and
  `Matchmaker` Durable Objects (5-character room codes, quick race
  matchmaking, 2–8 players, host migration, 15 s reconnect-token grace,
  rate limits, 20 Hz snapshots); protocol v1 shared tuples; browser lobby
  (quick race, create/join private room, vehicle/paint sync, host laps 2–5,
  ready/start), 4 s countdown, 20 Hz input/state streaming with client
  prediction, echo reconciliation and snapshot interpolation, remote
  exterior cars, race HUD/standings/toasts, wreck beat + upstream respawn
  with invulnerability, results/rematch, leave and reconnect. No pause in
  multiplayer — `Esc` opens a leave confirm.
- **Broadcast UI relaunch** (`src/ui/broadcast.css`, `src/ui/telemetry-overlay.ts`):
  F1-style timing strip, centre-bottom telemetry dash (speed, gear, RPM,
  ABS/TCS, HP, G), draggable heading-up radar, compact title/pause/settings/
  garage, system font stacks (Google Fonts removed; no remote requests), and
  product branding restored from the imported UI demo's "HORIZON GP" to
  **HORIZON DRIVE**.
- **Real Amalfi Coast map** (`src/navigation/gps.ts`, `src/ui/world-map.ts`,
  `src/world/satellite-map.ts`, `src/world/amalfi.ts`): 17 GPS landmarks + 3
  gallerie pins (20 total) with real names (Positano, Praiano, Amalfi,
  Atrani, Ravello, Scala, Minori, Maiori, Cetara, Vietri sul Mare, Furore,
  Conca dei Marini, Tramonti, Agerola, Monti Lattari and more), road shields
  baked into the basemap (SS163 ×3, SS366, SP1, SP2, SP7, SP208), real biome
  and HUD labels. Full-screen interactive map (`M`): pan/zoom 1–4.5×, pointer
  and keyboard selection (`Tab` cycle, `Enter` route, `F` fast travel when
  the mode allows, `X` clear, `R`/`0` reset, `C` centre, `M`/`Esc` close),
  GPS route with distance/ETA, legend, scale bar, north arrow, live
  coordinates and responsive phone layout.
- **Shared 2048² relief basemap**: incremental `SatelliteReliefJob` (height
  grid → open-sea flood fill so enclosed basins stay terraced valley → per-row
  hillshade/colour → Positano rooftops/lighthouse → optional roads) baked in
  ~5 ms per-frame slices while the title is up; the world map and driving
  radar read the same canvas (radar keeps a 640² fallback for the first
  frames). Sampling uses `WorldSampler.staticReliefAt` so endless/circuit
  geometry never leaks into the static map.
- **Per-zone crash damage** (`src/vehicle/car.ts`): engine damage cuts power,
  top speed and boost and speeds the critical leak; front damage reduces
  steering lock and brakes and adds pull; rear damage weakens brakes and rear
  lateral grip; left/right side damage adds drag and pulls toward the damaged
  flank. Zones clear on fresh runs and heals; `collisionProbe`/`debugContact`
  is side-effect free for zones; QA hook `__HD__.setZoneDamage()`.
- **Multiplayer and map HUD wiring**: `M` world map, `N` mute, `U` units;
  title/pause legends updated; map owns the keyboard while open (`Esc` closes
  the map without pausing or muting).

### Changed

- `src/core/input.ts` bindings: world map on `M`, mute moved from `M` to `N`,
  units toggle `U`.
- World expanded to the ±3060 m playable ring (`props.ts`, `terrain.ts`);
  stunts disabled (`STUNT_SPECS = []`); 12 splines (4 loops + 8 two-way
  connectors) and 16 junction records; Amalfi terrain palette (limestone,
  olive/chestnut terraces, pale cliffs — no canyon desert/alpine slate).
- Sprint finish state stays engaged (`SprintMode.isEngaged()`) so pause copy,
  Game Over labels and `R`/`T` retry keep Sprint context after the finish
  card; finish hint lists `T / R`.
- Phone results fonts raised in `src/ui/ui.css` (8 rows fit 844×390 and
  390×844); compact title fits all actions above the fold in portrait and
  landscape; radar reflows off touch controls.
- QA structural expectations updated for the new world/version:
  `qa-aaa` boundary ring, `qa-roads` 12 splines/16 junctions, `qa-solid*`
  colliders, `qa-handling` telemetry, `qa-circuit` title footer `V0.8`.
  `qa-damage` extended to 48 checks (zone effects); `qa-sprint` extended with
  post-finish pause context + `R` retry.

### Fixed

- W23-QA-02: Worker race alarm loop is kept strictly in the future, so a
  reconnect while a tick alarm is pending never freezes snapshots or moves
  the alarm backwards (`scripts/test-race-room-alarm.mjs`, 2/2).
- W23-QA-01: menu focus is never stolen from a view that is already the
  active view (third-driver roster/READY/remote-body checks stay stable).
- Zone damage now actually affects driving and clears on restarts/heals
  (previously only stage-level effects existed).
- Saved-title landscape phone overflow above the fold; results readability
  on phone portrait/landscape.
- Enclosed low basins are no longer drawn as inland lakes (open-sea flood
  fill); world map and radar no longer bake separate low-resolution reliefs.
- Map fast-travel respects active timed/streamed modes and multiplayer.

### Removed

- Google Fonts / all third-party runtime requests and the visible
  "HORIZON GP" branding from the imported UI demo.
- Stunt ramps/gates (`STUNT_SPECS = []`) and invented arcade place labels
  ("Red-Rock Canyon", "Eagle's Ridge Rally", etc.) from user-facing UI.

## [0.7.0] - 2026-12-26

Horizon Ring circuit and Time Trial release: a standalone closed circuit with
solo 3-lap time attack, record persistence and race HUD/minimap, plus a live
3D garage showroom preview and a rendering/performance pass with measured
frame-time and renderer budgets (W19 + W19b). No multiplayer code; v0.8.0
adds live multiplayer.

### Added

- **Horizon Ring circuit world** (`src/game/circuit.ts`): standalone closed
  circuit built from the shared centreline (2,795.89 m, 1,398 samples @ 2 m)
  with 14 m asphalt, 2.5 m runoff and low-restitution barrier walls at ±9.5 m
  (1,398 capsule colliders, 699 per side), start/finish gantry with five
  red-to-green start lamps, 8 staggered grid slots, start/finish + 2 sector gates, kerbs,
  tire stacks, grandstand, pit building, marshal posts, light masts and
  procedural grass/terrain at a fixed 10:30 sky; open-world static, traffic
  and wildlife groups hide while the circuit is active.
- **Solo Time Trial** (`src/game/race-session.ts`): 4 s countdown with locked
  controls and gantry lamps, 3 laps, ordered sector gates, implausible-jump
  and teleport rejection, wrong-way warnings, lap/sector timing, best lap and
  best total saved under `horizon-drive.circuit.v1`, Game Over on wreck with
  fresh-car `RESTART TIME TRIAL · FRESH CAR`, `R` restart, pause/save/exit
  returning to the static world, title `TIME TRIAL` entry, race HUD and
  closed-loop circuit minimap with racer arrow and sector markers.
- **Garage live 3D showroom** (`src/vehicle/showroom.ts`, `src/core/engine.ts`):
  dedicated showroom scene, camera, turntable and lighting beside the garage
  card on title and pause; vehicle and paint swaps update live without
  remounting the UI; pause preview shows the pending selection without
  mutating the active run; closing restores the game scene/camera; shared
  PMREM environment and rect-fitted projection.
- **Shared model cache** (`src/vehicle/car-model.ts`): URL-keyed prepared
  model cache with shared static geometry/materials and per-instance clones
  only for paint and light materials, idle pre-warm, synchronous cached
  attach and dispose-safe instance cleanup.
- **QA**: `qa:circuit` (34 checks: circuit isolation, loop/gates/grid,
  barrier continuity/solidity, countdown lock, sector/lap ordering, shortcut
  rejection, records/persistence, Game Over/restart, save/exit, frame budget
  and phone fit) and extended `qa:garage` (20 checks: live showroom, frame
  and `renderer.info` budgets, leak-free open/close, live swaps, pause
  preview isolation, fallback and phone layouts).

### Changed

- `renderer.info` audit helper and frame-time budgets for the showroom and
  live Time Trial; `__HD__` adds `garagePreviewState` (with `garageSelect`
  kept in sync), `timeTrialStart`, `raceRestart`, `raceState`,
  `circuitState`, `circuitPose`, `circuitProject`, `circuitOutline`,
  `circuitGates`, `worldVisibility`, `hudSync` and `circuitExit`.
- Title menu adds `TIME TRIAL` and footer/meta `V0.7 · OPEN HORIZON` /
  `HORIZON RING`; pause hides duplicate Time Trial when active; Game Over
  labels the Time Trial mode.
- Garage scrim is a vignette only and the garage layout becomes a two-column
  stage + card (stacked on portrait phones) so the live car is never hidden.

### Fixed

- Touch race layout keeps the circuit minimap visible during live touch
  races, hides the distance pill during the race and moves portrait race
  toasts below the HUD/minimap so controls, HUD, minimap and toasts do not
  overlap on 844×390 or 390×844 phones.

## [0.6.0] - 2026-12-26

Single-player foundation release: four-vehicle roster and garage, damage 2.0
with wear and Game Over, driver-eye POV, lane discipline, solid collisions and
visible borders, profile-driven roads/junctions/median barriers, budgeted
endless streaming, plane-crossing sprint gates and a profile-driven minimap.
No circuit or multiplayer dependency (v0.7.0 adds Horizon Ring + garage live
preview/perf; v0.8.0 adds live multiplayer).

### Added

- **Shared pure contracts** (`src/shared/*`): vehicle roster specs and speed
  caps, damage rules, road profiles, lane state machine, collision shapes,
  circuit path and race rules; additive `src/core/types.ts` contracts.
- **Vehicles, speed caps and garage**: four driveable vehicles (`hatch`, `gt`,
  `muscle`, `trail`) with distinct caps, mass, power, handling and durability;
  garage + paint selection persisted in save/settings v2; four new GLB
  exteriors with cockpit nodes; spec-scaled HUD, audio, wind and camera;
  `qa:garage` and re-baselined handling/AAA/crash QA.
- **Damage 2.0, wear and Game Over**: impact damage by closing speed,
  direction, mass and collider kind; staged mechanical/visual/audio
  degradation; critical leak and damaged-only wear; wrecked lockout and Game
  Over overlay (Restart/Title, `R` never repairs in Game Over); HP save/continue
  rules; W18b lowers `DAMAGE_RULES.k` 0.48 → 0.29 (~40% less HP per hit) and
  makes pause/Game Over restart resume the active mode (free roam, endless,
  sprint); `qa:damage` (43 checks).
- **Driver-eye POV**: fourth camera mode (`CHASE/FAR/HOOD/DRIVER`) with
  vehicle interiors, animated steering wheel, per-vehicle eye anchors,
  reduced shake/FOV/wind, camera settings and mobile camera button;
  W18c rebuilds every cockpit left-hand-drive with a clear windshield, slim
  pillars/header/mirror, compact hooded gauges, a centre screen and a slim
  3-spoke wheel; `qa:pov` (106 checks).
- **Lane discipline**: shared lane state machine with blind-spot checks,
  safe lane changes and recovery; allocation-free 2D SAT for traffic contact;
  static fleet on profile lane centres with off-polygon obstacle validation;
  endless 40-car fleet on shared lane AI; staged NPC scenarios; `qa:lanes`
  (27 checks).
- **Solidity, borders and anti-phasing**: collider schema v2 (circle,
  capsule, OBB with vertical spans and previous poses); geometry-matched
  colliders for buildings, trees, rocks, poles, rails, piers and props; thin
  capsule guardrails; visible ±1908 m boundary barrier ring; swept/adaptive
  two-circle player solver; NPC/deer solidity; camera boom clearance;
  `qa:solid` (79 checks).
- **Road profiles & junction topology** (`src/shared/road-profile.ts`):
  single `RoadProfile` source for lanes, widths, paint, shoulders, curbs,
  barriers, median and bridges; highway 3+3 lanes (3.167 m) with a raised
  median barrier, two-lane 1+1 roads with double-yellow centre, town curbs;
  explicit junction openings, exact connector trims, aprons and end caps;
  multi-spline surface resolver with profile-driven classification.
- **Median barriers & guardrails**: raised highway median barrier (visual +
  solid `median` capsule colliders); guardrails, posts and curb drops generated
  from profile offsets and topology openings with terminal posts.
- **Endless streaming**: budgeted phased chunk prefetch queue (2.5 ms/frame
  slice), seam-continuous normals, double-buffered outer-tile rebuilds,
  incremental 32-sector horizon skirt, occupancy-checked traffic recycle,
  deterministic centreline resume, streaming telemetry.
- **Sprint gates**: route metadata separated from visuals, exact-arc
  interpolated gate poses, signed plane-crossing capture with lateral corridor
  and sector order; additive snapshot metadata + `getCourse()`.
- **Minimap**: profile-driven road/lane/median/shoulder/curb drawing, junction
  masks, trimmed connectors, topology-revision cache invalidation and endless
  ribbon from the highway profile.
- **QA**: `roadsDebug` hook + exact centerline poses; `qa:roads` (97 checks)
  covering junctions, surface heights, openings, streaming budgets, sprint
  gates and minimap; rewritten `qa:sprint`; `qa:damage` 43 checks
  (retuned brackets + mode-aware Game Over/restart), `qa:endless` 19 checks
  (pause restart resumes endless), `qa:pov` pins updated for the LHD eyes.

### Changed

- Highway is now a marked 3+3-lane road split by a raised median barrier;
  two-lane roads are 1+1 with a double-yellow centre; road paint, lane
  centres, guardrails, curbs, minimap, sprint corridor and handling/crash QA
  spawns follow the shared profile tables.
- Endless outer terrain tiles rebuild into spare buffers and swap atomically;
  the horizon skirt rebuilds in bounded sectors instead of one mesh, and
  traffic recycle checks span occupancy before placement.
- **Damage pace (W18b)**: `DAMAGE_RULES.k` 0.48 → 0.29 (~40% less HP per hit,
  ~1.7× effective HP); QA brackets now 15 km/h 1.5–3 HP (2.47), 50 km/h
  barrier 10–16 HP (15.01), 100 km/h barrier 35–48 HP (42.46). Critical leak,
  damaged-only wear, stages and save/continue rules unchanged.
- **Mode-aware restart & respawn (W18b)**: `R` in Horizon Sprint restarts the
  sprint, `R` in Endless/Free Roam repositions in-lane without repairing, and
  `R` never escapes Game Over; pause restart and Game Over RESTART resume the
  active run mode (Free Roam, Endless Highway, Horizon Sprint) with mode-aware
  labels, `GameOverSummary.runMode` and snapshot `playMode`; `startSprint`
  resets run stats.
- **LHD cockpit redesign (W18c)**: every vehicle's driver eye and steering
  wheel moved to the left-hand-drive side with a tucked header/visors/mirror,
  slim A/B pillars, compact hooded gauge cluster, centre screen at x=0, dark
  cabin materials and a slim 3-spoke wheel; nested exterior accessories under
  `Body` empties hide in driver view; all four GLBs and `car.glb` rebuilt.
- **Title, settings & HUD UX polish (W18d)**: boot footer `V0.6 · OPEN
  HORIZON`; settings compact at ≤ 780 px height so all four sections fit
  1280×720, scrollable settings get a bottom fade cue plus `hd-scrollable`/
  `hd-scroll-end` state; the short-landscape pause menu fits all seven
  actions and the touch legend at 844×390; the touch chassis/integrity chip
  stays single-line (`INTEGRITY 100 / 100 HP`).

### Fixed

- Junction connector trims now land on exact host crossings with ≥ 3 m
  measured overlap; connector aprons conform to the host surface field
  (≤ 1 mm poke-through, ≥ 4 mm designed clearance, ≥ 2 mm z-fight gap) and the
  pavement resolver only reports points covered by drawn triangles.
- Guardrails and roadside props stay clear of junction mouth rectangles; town
  curb drops follow topology openings.
- Settings rows no longer clip below the fold at 1280×720 or on short
  landscape phones without a cue; the landscape-phone pause menu no longer
  cuts off SAVE & QUIT TO TITLE; touch HUD damage values no longer wrap.

## [0.5.5] - 2026-12-21

### Changed

- Playable touch overlay with closed-menu hit-test guard and immediate
  teardown of inactive views; real-input `qa:mobile` checks.
- Endless fleet tuned 96 → 40 cars (20 + 20, ~35 visible) for a calmer
  highway.
- Direction-aware crash physics (`Collider.vx/vz`): side shove, rear boost,
  front momentum match, head-on rebound, decaying impact yaw; NPC shove/stun
  reactions; deterministic `qa:crash` (11 checks) and staged `qa:endless`
  NPC scenarios.

## [0.5.4] - 2026-12-21

### Changed

- Solid traffic: oriented-box traffic colliders, two-circle player body,
  multi-pass contact resolution, post-impact hold with neutralised controls.
- NPC stun and 5 cm separation margin; endless tile rebuild queue, welded
  edge normals and corridor-following skirt; minimap relief, exact scale bar
  and clamped crop.

## [0.5.3] - 2026-12-21

### Changed

- Grip and handling pass: proportional steering authority, downforce lateral
  grip, faster yaw/lateral response, handbrake drift retune, launch/brake/
  off-road tuning; `qa:handling` (9 checks); `__HD__.setTrafficEnabled` hook.

## [0.5.2] - 2026-12-20

### Changed

- Mobile UI and touch controls overhaul, touch-aware menus, portrait
  chase-camera framing, touch control layout checks (`qa:mobile`).

## [0.5.1] - 2026-12-20

### Changed

- Speed wind kept peripheral and subtle.

## [0.5.0] - 2026-12-20

### Added

- Living highway: real NPC–NPC collisions, 96-car two-way fleets with
  lane-changing overtakes, elevated viaducts with piers/lamps/signs, sealed
  outer terrain, weathered asphalt + roughness map, camera-space speed wind.

## [0.4.1] - 2026-12-18

### Added

- Open Graph / Twitter link previews, generated 1200×630 share card,
  canonical + VideoGame JSON-LD, `/og.jpg` cache header, `npm run og`,
  `qa:preview` (21 checks).

## [0.4.0] - 2026-12-18

### Added

- Infinite streamed **Endless Highway**: chunks, terrain tiles, horizon skirt,
  guardrails, 72-car traffic on all routes, endless save/resume, local
  minimap, title/pause entries, landscape-phone title fit, `qa:endless`.

## [0.3.2] - 2026-12-18

### Changed

- Planted speed-adaptive grip, stronger brakes/coast, speed-scaled blur and
  HUD.

## [0.3.1] - 2026-12-18

### Fixed

- Open junction mouths; keep guardrails and roadside props off roadways.

## [0.3.0] - 2026-12-18

### Added

- Wider world: six-lane (3+3) highway, valley loop, 10 routes total, 44-car
  two-way traffic with merged geometry/LOD, deer and birds, horn voice,
  chunked nature, valley landmark, touch controls, speed blur + impact-only
  shake, QA extensions.

## [0.2.4] - 2026-12-17

### Fixed

- Ground-relative suspension and vertical camera feed-forward (ride/camera).

## [0.2.3] - 2026-12-17

### Added

- Cloudflare Workers static-assets deployment, live site, cache headers and
  deploy rule.

## [0.2.2] - 2026-12-17

### Changed

- Locked car framing across speed, adaptive render scale, lighter shadow map.

## [0.2.1] - 2026-12-17

### Changed

- Sharper turn-in, higher grip, camera leads corners.

## [0.2.0] - 2026-12-17

### Added

- AAA overhaul: Blender hero car + GLB loader, PMREM studio IBL, crash
  physics, rebuilt roads/terrain, procedural audio overhaul, HUD/menus
  redesign, world dressing.

## [0.1.0] - 2026-12-16

### Added

- First playable open-world Horizon Drive build: procedural terrain and road
  network, driving physics, traffic, wildlife, HUD/minimap, Horizon Sprint
  and QA harness.

[0.9.0]: git tag `v0.9.0`.
[0.6.0]: git tag `v0.6.0`.
[0.5.5]: git tag `v0.5.5`.
