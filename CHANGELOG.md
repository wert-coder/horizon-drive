# Changelog

All notable changes to Horizon Drive are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)
and the project uses [Semantic Versioning](https://semver.org/):
`MAJOR.MINOR.PATCH` with `0.x` minor releases for user-visible feature
milestones. Release rules, the version train and the per-release checklist
live in [`docs/RELEASES.md`](docs/RELEASES.md); verification evidence lives in
[`docs/QA.md`](docs/QA.md) and `docs/handoffs/`.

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

[Unreleased]: compare against the latest release tag (`v0.6.0`).
[0.6.0]: git tag `v0.6.0`.
[0.5.5]: git tag `v0.5.5`.
