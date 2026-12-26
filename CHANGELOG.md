# Changelog

All notable changes to Horizon Drive are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)
and the project uses [Semantic Versioning](https://semver.org/):
`MAJOR.MINOR.PATCH` with `0.x` minor releases for user-visible feature
milestones. Release rules, the version train and the per-release checklist
live in [`docs/RELEASES.md`](docs/RELEASES.md); verification evidence lives in
[`docs/QA.md`](docs/QA.md) and `docs/handoffs/`.

## [Unreleased]

Planned milestones (see `docs/RELEASES.md`): **v0.6.0** closes W12–W18
(single-player foundation), **v0.7.0** closes W19 + W19b (Horizon Ring
circuit / Time Trial, garage live preview, rendering & performance pass),
**v0.8.0** closes W20–W23 (live multiplayer, gated on Durable Objects
eligibility).

### Added — W12–W17 (single-player foundation)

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
  Over overlay (Restart/Title, `R` never repairs); HP save/continue rules;
  `qa:damage` (36 checks).
- **Driver-eye POV**: fourth camera mode (`CHASE/FAR/HOOD/DRIVER`) with
  vehicle interiors, animated steering wheel, per-vehicle eye anchors,
  reduced shake/FOV/wind, camera settings and mobile camera button;
  `qa:pov` (106 checks).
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

### Changed — W18 (in progress, ships in v0.6.0)

- **Road profile & junction topology source of truth**
  (`src/shared/road-profile.ts`): highway 3+3 lanes with median, two-lane
  double-yellow roads, town curbs, per-profile shoulder/barrier/paint data;
  explicit `JunctionTopology` openings, exact connector trims, aprons and end
  caps; multi-spline surface resolver with profile-driven terrain/shoulder
  classification.
- **Median barriers & guardrails**: raised highway median barrier (visual +
  solid `median` capsule colliders, minimap source); guardrails and posts
  generated from profile offsets and topology openings with terminal posts.
- **Endless streaming**: budgeted phased chunk prefetch queue, seam-continuous
  normals, dirty-tile double-buffered rebuilds, incremental skirt, occupancy-
  checked traffic recycle, deterministic centerline resume, streaming
  telemetry. *(landing under W18)*
- **Sprint gates**: route metadata separated from visuals, exact interpolated
  gate poses, signed plane-crossing capture with lateral corridor and sector
  order. *(landing under W18)*
- **Minimap**: profile-driven road width/lanes/median/shoulders, junction
  masks, topology-revision cache invalidation. *(landing under W18)*
- **QA**: `roadsDebug` hook + exact centerline poses; `qa:roads` covering
  junctions, surface heights, openings, streaming budgets, sprint gates and
  minimap. *(landing under W18)*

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

[Unreleased]: compare against the latest release tag (`v0.5.5`).
[0.5.5]: git tag `v0.5.5`.
