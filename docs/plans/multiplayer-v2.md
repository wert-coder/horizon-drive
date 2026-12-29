# Horizon Drive v0.6 → v0.7 master plan — vehicles, damage, driver-eye POV, solid world, lanes, circuit, live multiplayer

> **v0.9 addendum (2026-12-29):** the "Endless/other worlds stay
> single-player" deferral below was superseded for the Endless Highway by
> the v0.9 multiplayer sprint (3/5 km on the canonical shared path) and the
> "multiple tracks" deferral was partially superseded by the shared track
> catalogue (`ring` loop + `highway` point-to-point). See
> [`docs/plans/v0.9-mp-tracks-collisions-ui.md`](v0.9-mp-tracks-collisions-ui.md)
> and its §5 "What's on later" roadmap. The v0.6–v0.8 scope below is kept as
> the historical record.

Status: **proposal v2 — awaiting approval**. Planning only; no runtime code
has been written. Branch: `plan/multiplayer-v2` (not merged; `main` stays at
`47df423`, v0.5.5). Supersedes plan v1 (`e981313`).

This revision folds in:

- User feedback on plan v1: driver-eye first-person POV (not a separate
  "steering view"), bots must follow lanes, every object solid with proper
  borders, multiplayer wreck respawns a few metres back (not in place),
  proper race circuit, name-only identity is fine, fix phasing and road
  in/out/highway/streaming logic, and keep everything properly planned in
  docs.
- Five read-only audits of the v0.5.5 tree: vehicles/POV/circuit fit,
  traffic lanes, solidity/phasing, roads/highway/streaming, and
  QA/save/network constraints. The traffic-lane audit was completed by
  direct source inspection after its subagent connection dropped.

Every user-visible wave is deployed to
`https://horizon-drive.wert-coder.workers.dev` and verified live. Work
happens on feature branches; `main` is not touched until explicit approval.

---

## 0. Decisions locked from feedback

| Topic | Plan v1 | Feedback | Plan v2 resolution |
|---|---|---|---|
| "Steering view" | Separate `STEERING` camera mode (5 modes total) | "like first player driver eye" | **One** new first-person mode: `DRIVER` (driver eye inside the cockpit, visible animated steering wheel + dashboard). Camera modes become 4: `CHASE`, `FAR`, `HOOD`, `DRIVER`. No external steering cam. |
| Bots / traffic | Keep existing AI | Bots do not follow lanes properly | Shared lane model + lane-state controller: explicit lane index, safe lateral margin, deliberate lane changes with full clearance, yaw along path, contact recovery to a legal lane, occupancy-checked recycling, no U-turn flips. |
| Solidity | Partial (player vs traffic only) | Every object solid with proper borders | Collider schema v2 (circle/capsule/OBB, vertical range, stable id), geometry-matched colliders for all visible props/rails/buildings/rocks, visible world-boundary barrier with matching colliders, swept player solver, NPC/deer solidity, camera clearance. |
| Single-player wreck | Game Over | Confirmed | Wreck at 0 HP → Game Over; Restart resets the run; `R`/reset never repairs HP and cannot escape a wreck. |
| Multiplayer wreck | DNF + spectate | "a bit back like few meters back and not in actual location" | Auto-respawn ~14 m upstream along the circuit from the crash location (clamped to sector start), free lane/pose, 60% HP, short invulnerability, race continues. No default DNF. |
| Identity | Name + ephemeral id | Name-only is fine for now | Display name only (1–14 chars); no accounts; ephemeral player id + reconnect token in localStorage. |
| Race track | Closed circuit for MP + solo | Proper race circuit for multiplayer | Dedicated closed `Horizon Ring` circuit world used by solo Time Trial and multiplayer; no ambient traffic/wildlife inside it. |
| Roads / highway / streaming | Light touch | Fix "road in/out logic", highway "and all" | Shared `RoadProfile`, explicit `JunctionTopology`, exact trims/aprons/caps, multi-spline surface resolver, profile-driven paint/barriers/median, budgeted streaming prefetch, dirty-tile rebuilds, seam normals, skirt fix, route metadata + gate plane crossing. |
| Docs | Plan only | Keep everything properly planned in docs | This master plan + `docs/STATE.md` and `docs/TASKS.md` pointers; every implementation wave updates STATE/TASKS/QA/ARCHITECTURE/SWARM/handoffs. |

---

## 1. Verdict and release split

**Viable, in two releases.** The requested features fit the v0.5.5 codebase,
but this is not a small change: it replaces the hard-coded coupe with a
vehicle-spec system, rewrites damage, adds interiors/POV, rewrites traffic
lanes and collision, adds road topology/streaming fixes, adds a new circuit
world, and adds the project's first backend component (a Cloudflare Durable
Object WebSocket room) for live multiplayer.

- **v0.6.0 — single-player foundation (W12–W18)**
  vehicles + speed caps + garage; damage 2.0 + wear + game over; driver-eye
  POV + interiors; lane discipline; solidity/borders/anti-phasing; roads,
  junctions, highway and streaming fixes; plane-crossing sprint gates and
  profile-driven minimap.
- **v0.7.0 — Horizon Ring circuit, Time Trial & performance (W19, W19b)**
  dedicated closed `Horizon Ring` circuit + solo Time Trial; garage live 3D
  vehicle preview for every vehicle/paint change (title + pause); rendering
  and performance pass (shared materials/env, program pre-warm, model cache,
  frame-time budgets).
- **v0.8.0 — live multiplayer race (W20–W23)**
  Worker + Durable Object rooms, lobby, netcode, shared race rules, contact
  damage arbitration, upstream respawn, results, rematch, reconnect.

Release-train rule (decided 2026-12-26): each version is an independently
verifiable checkpoint — feature branch → full local QA matrix → version bump
+ CHANGELOG + docs/handoff → approval → annotated tag → deploy → live QA →
merge to `main`. W18 does not wait on circuit or multiplayer work.

| Feature | Fit with current code | Main effort | Main risk | Verdict |
|---|---|---|---|---|
| Vehicle roster + caps + garage | High — `Car` constants move into `VehicleSpec`; HUD/audio/camera become spec-driven | 3 new exterior GLBs + interiors + model loader | Model quality/time | Viable |
| Damage 2.0 + wear + game over | High — `applySolidContact` already computes impulse, normal, point, kind, velocities | Tuning + visuals/audio/UI/save | Balance (too punishing vs trivial) | Viable |
| Driver-eye POV | High — `ChaseCamera` already has 3 modes; near plane adjustable | Interior modelling, glass/roof, wheel animation | Clipping, motion sickness | Viable |
| Lane discipline | High — lane centers already match paint; bug is placement/controller logic | Shared lane profile + state machine + integrations | Regression in traffic feel/counts | Viable |
| Solidity / anti-phasing | Medium — solvers exist but shapes are fat circles/circles for statics; no sweep | Schema, geometry-matched colliders, sweep, NPC/deer | Performance + collider authoring | Viable |
| Roads / junctions / streaming | Medium — ribbon builders work; duplicated formulas, coarse carving, sync streaming | Profile + topology + surface resolver + scheduler | Refactor breadth | Viable |
| Circuit + solo Time Trial | High — ribbon/texture/endless-world patterns reusable | Standalone circuit world + session + HUD | Sharing builders cleanly | Viable |
| Live multiplayer | Medium — needs Worker entry + Durable Object; today deploy is static only | Protocol, lobby, netcode, server validation, multi-client QA | DO eligibility, netcode edge cases | Viable with DO |
| Static-only (no backend) | — | — | No live multiplayer possible | Not viable for "proper" MP; only async ghosts |

**Hard gate before v0.8.0:** Cloudflare Durable Objects must be available on
the account/plan. SQLite-backed Durable Objects are the target (verify
current eligibility/limits in the Cloudflare dashboard before W20). If not
eligible, ship v0.6.0 + v0.7.0 (single-player releases) + async ghosts/time
trial and stop; do not fake live multiplayer. v0.6.0 and v0.7.0 have no
backend dependency.

---

## 2. Scope

### In scope

**v0.6.0**
- 4 driveable vehicles with distinct models, handling, mass, durability,
  HUD/audio profiles and top speeds (significantly lower than today's
  250/300 km/h). Garage/selection before driving, persisted; paint choice.
- Damage 2.0: impact damage by closing speed/direction/mass/collider kind,
  HP stages with mechanical/visual/audio degradation, critical leak
  (damage over time), wrecked lockout, Game Over in single-player.
- Camera: chase, far, hood, and driver-eye first-person POV with visible
  animated steering wheel/dashboard; per-vehicle eye points; settings.
- Lane-following traffic for static and Endless worlds: explicit lanes,
  safe margins, blind-spot-aware lane changes, yaw along path, contact
  recovery, occupancy-safe recycling, proper connector/end handling.
- Solidity and anti-phasing: every visible solid object has a
  geometry-matched collider; barriers/rails are thin continuous capsules;
  visible world boundary barrier; swept/adaptive collision; moving-collider
  correctness; NPC/deer solidity; camera clearance.
- Roads/highway/surface/streaming fixes: shared road profiles, explicit
  junctions with exact trims/aprons/end caps, multi-spline surface resolver,
  profile-driven paint/median/barriers, terrain carve/surface classification,
  budgeted streaming, dirty-tile rebuilds, seam normals, skirt, route
  metadata + gate plane crossing, minimap.

**v0.7.0**
- Dedicated closed circuit `Horizon Ring`, solo Time Trial with countdown,
  laps/sectors, best lap saved, game over on wreck.
- Garage live 3D vehicle preview updating on every vehicle/paint change
  (title + pause), showroom layout that never hides the car, pending-selection
  preview from pause without mutating the active run.
- Rendering/performance pass (shared materials/env, program pre-warm, model
  cache, `renderer.info` + frame-time budgets) with no gameplay regression.

**v0.8.0**
- Live multiplayer on the circuit: private 5-character cell rooms + quick
  race, 2–8 players, per-player vehicle/paint, ready-up, host lap selector
  (2–5 laps), countdown, 20 Hz snapshot sync, server-authoritative
  progression/laps/damage/respawn, wreck auto-respawn upstream, results,
  rematch, 15 s reconnect grace, host migration, leave race.
- Lobby/race/mobile UI; failure UX that never blocks single-player.

### Out of scope for v1 (explicitly deferred)
- Open-world or Endless co-op sync (those worlds stay single-player).
- Accounts, friends lists, text/voice chat, ranked matchmaking, global
  leaderboards, purchases.
- Full vertex-level mesh crumple deformation (staged smoke/fire/sparks/
  damage visuals first).
- Tuning/upgrades, pit stops, multiple tracks (circuit data-driven so more
  can be added later), full spectator mode beyond respawn/reconnect.
- New npm dependencies, external runtime assets/CDNs, third-party services.

---

## 3. Baseline and audit findings (grounded in v0.5.5)

### 3.1 Vehicles, camera, HUD, model, save coupling

- `src/vehicle/car.ts` hard-codes coupe physics/limits: `MAX_FORWARD_SPEED
  250/3.6`, `MAX_BOOST_SPEED 300/3.6`, `ENGINE_ACCEL 10.5`, `LAT_ACCEL_MAX
  25`, 6 gears, `CRASH_RESPONSE`, crash-hold 0.42–0.72 s, geometry constants
  `WHEELBASE 2.7`, `TRACK 1.64`, `WHEEL_RADIUS 0.34`, one static circle
  `CAR_RADIUS 1.3`.
- Blender coupe geometry differs slightly from physics constants (~1.71 m
  track vs 1.64; ~0.36 m wheel radius vs 0.34) — per-spec geometry must be
  aligned and QA-checked.
- `CarModel` (`src/vehicle/car-model.ts`) loads one template promise ignoring
  the URL; `loadTrafficKit` caches one kit; `Car.attachModel` has no detach/
  dispose. `Glass` is opaque metallic; `Interior` material is declared but
  unused; `join_by_material` collapses nodes; `export_car` exports only
  `Body` + wheels. `public/models/car.glb` is ~1.2 MB.
- `src/camera/chase.ts` has 3 modes (`toggle()` does `(mode+1)%3`), near
  plane 0.1, FOV 50–85, boom terrain sampling only (no collider sweep).
- Hard-coded speed references: HUD `GAUGE_MAX_KPH = 240` and redline
  (`src/ui/hud.ts`); engine audio `MAX_SPEED_KPH = 300` and 6-gear factor
  (`src/audio/engine-audio.ts`); `engine.setSpeedFx` normalizes by 260
  (`src/core/engine.ts`); `SpeedWind` min 26 km/h and references ~250–300
  (`src/fx/speed-wind.ts`); chase `SPEED_REF = 250`.
- `src/main.ts` uses `endless.active` as the de facto world switch in many
  helpers; several flows forget modes (`startNew`, `startSprint`,
  `continueGame`, `saveAndQuit`). `input.onReset` currently calls
  `car.reset`, which repairs damage. `Mode` is only
  `'title' | 'playing' | 'paused'`.
- Save v1 (`src/save/save.ts`, key `horizon-drive.save.v1`) rejects
  `version !== 1`; settings key `horizon-drive.settings.v1`; sprint best key
  `horizon-drive.sprint.v1`. No vehicle/HP/camera-mode fields exist.

### 3.2 Lanes and traffic AI

- **Static opposing traffic spawns on the same half of the road.**
  `laneOffsetOf` in `src/vehicle/traffic.ts` returns a positive right-side
  offset; `tryInit` sets `laneBase = dir * laneOffset`; `placeCar` builds a
  direction-relative right vector (`fx = tangent.x * dir`; `rx = fz`,
  `rz = -fx`) and offsets by `laneBase`. The two sign flips cancel, so both
  directions land at `+laneOffset` on the same tangent side. Open-spline
  U-turn branches then use inconsistent signs (`+laneOffset` at the low end,
  `-laneOffset` at the high end). Endless traffic already uses the correct
  signed pattern (`LANES[slot] * dir` against a fixed tangent-side vector).
- Lane centers themselves match paint: static highway offsets from
  `laneLayoutOf` are 1.583 / 4.75 / 7.917 m on the 20 m six-lane road; Endless
  uses the same `LANES = [1.583, 4.75, 7.917]`. The bug is controller/
  placement behavior, not the base offsets.
- `traffic.ts` freeform bias: `biasLimit = min(1.7, laneW * 0.45)` allows
  1.425 m shift on the highway while the safe center shift before crossing a
  lane line is only ~0.60 m (car half-width 0.98; lane width 3.167). Narrow
  roads also exceed safe margins. Bias/pushes are continuous offsets, not
  lane changes; collisions clamp bias to ±1.7 regardless of per-car limit,
  so cars sit on/over markings and opposing lanes. No explicit lane index/
  state machine; open/connector splines flip direction and lane base at
  endpoints, producing instant 180° U-turns.
- Endless (`src/game/endless.ts`): lane change check
  `if (ahead >= -5.5 && ahead <= 5.5) continue;` ignores the blind spot
  alongside, so cars change into occupied space and sideswipe repeatedly.
  Contact pushes set `car.laneTarget = car.lane`, freezing the car off-center
  indefinitely; recycling keeps the displaced lane. Lane changes are linear
  lateral slides with yaw aligned to the tangent, so cars crab sideways.
  Lane slot/target consistency is lost after collisions. Recycle does not
  check destination occupancy. `resolveTrafficCollisions` and
  `getState().overlaps` use scalar lane/`s` comparisons, not true OBB
  overlap.

### 3.3 Solidity and phasing

- `ColliderKind` in `src/core/types.ts` is only
  `'tree' | 'rock' | 'building' | 'pole' | 'traffic'`; no barrier/rail/wall/
  bench/bale/animal kinds. `Collider` only supports circle or traffic OBB
  fields; no capsule/segment shape.
- Player-vs-static uses a single `CAR_RADIUS = 1.3` circle, while the body is
  approximated only for traffic by two circles (r=1.0, offset ±1.12 →
  ~4.24×2.0 m). Nose/tail can enter static colliders by ~0.8 m; sides stop
  ~0.3 m early.
- No swept/continuous collision: fixed 1/120 s steps, up to 8 substeps,
  query → depenetrate only; moving colliders are frozen end-of-frame poses
  while traffic updates first with full `dt`. Finite 5-pass resolution exits
  when a pass produces no push, leaving pinch overlaps. Vertical cull only
  skips when `pos.y > c.y + c.height + 0.85` (no lower bound).
- `Car.reset` clamps to ±(size/2−25) and sets ground height but never
  depenetrates against colliders; teleports/respawn/continue can start
  overlapped.
- **World boundary is an invisible center clamp** at ±1975 m (soft spring
  from ±1951 m) with no wall/fence mesh and `'boundary'` contacts emitted
  with `nx = nz = 0`. Terrain/props continue visually beyond the stop line.
- **Guardrails are fat circles, far from the visible rail, and use
  `kind:'pole'`.** Endless: visual rail at lateral ±12.06, collider r=1.4;
  with center r=1.3 the car stops at lateral 9.36 — 0.64 m inside the 10 m
  asphalt edge and ~1.7 m short of the rail. Static: colliders at
  `halfW+2.3`, r=1.6, kind `'pole'`; center stops at `halfW−0.6`, ~1.9 m
  between body and rail. Whole 6 m rail segments (visual + collider) are
  dropped near open road ends (22 m radius) and where a segment intersects
  another nearest roadway, leaving ≥6 m openings; town and connectors have
  no guardrails (town has visual curbs only, 0.13 m, no collision).
- **Drive-through props:** 26 hay bales, 4 plaza benches, plaza torus rim
  border, bridge piers (endless), endless lamps/signs/trees/bushes; turbine/
  mast plinths are undersized (r 2.8 vs 3.4; 3.6 vs 4.2); billboards create
  a ~6 m invisible drum while their actual two posts have no separate
  colliders; rocks protrude beyond colliders (mesh radial 0.74–1.26 vs
  collider 0.85×max scale); trees have oversized invisible trunk colliders
  (r 0.7–1.2 vs actual 0.34–0.42×scale); town buildings/landmarks use circle
  chains that both protrude (corners) and over-block (long faces); town hall/
  church/lookout mismatches are several metres.
- **Deer:** `queryNear` allocates a new collider object every call with
  `kind:'traffic'`, breaking the `handleCrash` `WeakMap<Collider, number>`
  cooldown, so hits can spam damage/hold; it routes through car-on-car
  response with a stationary "car".
- **NPCs have no static collision:** static traffic never collides with
  props/rails and spawns without corridor validation; endless traffic never
  collides with rails/corridor geometry; `queryNear` in `traffic.ts` ignores
  `group.visible` and uses `out.includes`.
- **QA oracles are weak:** `countRoadwayBlockers` checks collider centers
  within `half−0.5` of every second centerline sample (ignores shape radius
  and gaps); `traffic.overlaps` only tests whether B's center lies inside A's
  box extents (not SAT); endless overlaps are scalar; `qa:endless` rail
  check `maxLat < 12` is satisfied by the current invisible stop at 9.36.
- **Camera:** `clearBoom` samples terrain only at 25/50/75/100% of the boom
  and raises `to.y`; no collider sweep, so chase/hood cameras clip through
  buildings, trees, rocks, rails, piers, billboards and NPCs.

### 3.4 Roads, junctions, highway and streaming

- Duplicated formulas: `roads.ts` ribbon/lane/paint/curb logic, `traffic.ts`
  lane formulas, Endless `ROAD_WIDTH`/`LANES` literals, `sprint.ts` pylon
  offsets, HUD hard-coded endless width 20.
- Highway is 20 m with 6 lanes (3+3, 3.167 m); paint uses dashed white
  dividers and a dashed white center with no median/barrier. Docs/QA still
  say "four-lane highway" in places. Comments in `roads.ts` say four-lane.
- Junction geometry is approximate overlap, not topology: connectors join
  centerline-to-nearest-loop-sample with trim target `loop.width/2 − 3`, but
  ribbon filtering keeps only whole 3 m samples after the trim, so overlap
  length varies (can approach zero). No merge tapers, aprons, fillets or end
  caps. Connector edges are blended toward loop surface only inside a
  junction radius; shoulder columns use a different centerline datum.
  `(yL+yR)/2` overwrites connector sample height as a compensation hack.
  Height/surface queries resolve only the nearest spline, switching
  discontinuously at overlap bisectors. Guardrail/curb/prop openings use
  endpoint circles/nearest-spline checks rather than mouth intervals.
- Terrain carve runs only at coarse ~10.4 m ground-mesh vertices with a 17 m
  flat verge; hard-coded `DIRT_SHOULDER = 3.4` in `terrain.ts` disagrees with
  visible shoulders/curbs.
- Endless streaming: `ensureChunks` builds all missing 240 m chunks
  synchronously in one frame; every chunk's geometry, colliders, dressing,
  bridge parts and terrain strips are rebuilt together. `stripVersion`
  changes queue **all** existing outer tiles (up to 25) for rebuild; only 2
  tiles rebuild per frame, so stale trenches persist for ~13 frames. Tile
  and chunk normals are computed independently → lighting seams at 240 m
  boundaries. The horizon skirt is rebuilt synchronously whenever the player
  moves >400 m and can intersect coarse tile terrain on hills. Shoulders
  have no outer vertical skirt; endless bridge fascia has a 25 mm step vs
  the shoulder edge. Endless recycle has no occupancy check.
- Endless teleport clamps lateral to ±9.6, inside the physical rail stop
  (~9.36), so QA teleports can start overlapped.
- Sprint gates: course selection picks a spline by substring `"highway"` or
  longest closed spline; gate positions snap to 3 m samples; capture is a 2D
  circle `radius = max(13, width*0.85)` = 17 m on the highway, so opposite-
  lane/off-road/behind triggers are possible; no signed plane crossing,
  lateral bound or sector order. Start is `samples[0]`, not a designed line.
- Minimap: static draws every spline with identical stroke and an orange
  dashed centerline, no junctions/lane/median/barrier styling; endless draws
  a width-20 ribbon from hard-coded constants; cache keys only on world size/
  spline count, so topology/profile changes can leave stale rasters.

### 3.5 QA, save and network constraints

- Scripts are standalone Playwright (`playwright-core`, local Chromium,
  `--use-angle=metal --enable-webgl --ignore-gpu-blocklist --mute-audio`),
  default URL `http://127.0.0.1:4173/` (`vite preview`), collecting console
  errors/warnings + `pageerror` as failures. Only `qa-preview` fetches HTTP;
  `qa-aaa` checks `/models/car.glb`; all are single-page/single-context.
- `qa:handling` hard-fails if top speed < 178 km/h (180 probe with 25 s
  timeout), plus 0–100 < 4.7 s, 100–0 < 2.4 s, steering/drift thresholds;
  requires `damage < 0.001` on pure driving. `qa:crash` requires paint grazes
  `damage === 0` and specific crash-hold windows. `qa:endless` requires
  `damage === 0`/`< 0.1` and damage deltas, fleet 40, chunks 8, tiles 25,
  `queuedTiles 0`, railColliders 1–1600, `R` reset to lateral ~1.58 and
  `|s − sAtCrash| < 6`, and world `'static'`. `qa:aaa` requires traffic 96,
  GLB count = cars, visible > 0, routes ≥ 8, overlaps 0, valley points ≥ 8,
  roads ≥ 10, highway width 20, wildlife counts, `roadwayBlockers === 0`,
  sprint `gateCount === 10`, `/models/car.glb` 200 and > 500 kB.
- `qa:smoke` and `qa:visual` assume exactly 3 camera modes via `KeyC` ×3.
  `qa:mobile` requires all title `button[data-action]` inside 844×390, ≥4
  visible title actions, 9 touch buttons without overlap, ≥38 px targets,
  touch-top clear of speedo, and real hit-tested input.
- Save/settings: `SanitizeSave` rejects unknown versions; settings form only
  edits existing 7 controls; save pose clamp ±2500, endless s ≤ 10,000,000,
  lateral ±60, anchor within 5000 m. Keys are lazy localStorage with in-memory
  fallback.
- Worker/deploy: `wrangler.jsonc` has only `name`, `compatibility_date`,
  `assets.directory: "./dist"`; `package.json` deploy is `npm run build &&
  npx --yes wrangler@4 deploy`. `wrangler` is not installed locally. Root
  `tsconfig.json` includes only `src` with `types: ["vite/client"]`, so a
  worker entry outside `src` needs its own tsconfig and ambient types (no
  `@cloudflare/workers-types` dependency). `vite.config.ts` has no proxy;
  Vite 6 supports `server.proxy` with `ws: true` and preview inherits it.
  `public/_headers` applies to static assets only; Worker responses need
  their own cache headers. `docs/ARCHITECTURE.md` and `docs/SWARM.md` say
  "no network at runtime" — needs a deliberate same-origin `/ws` exception.
- Menu constraints: `Menus` views are `title | pause | settings`; unknown
  `data-action` values are silently ignored; `MenuCallbacks` in
  `src/core/types.ts` must be extended; closed-menu pointer-events invariant
  and touch hit-testing must hold. Adding visible title buttons risks
  overflowing phone landscape height (compaction hides tagline/meta/legend
  and shrinks buttons). New Garage/Multiplayer/Time Trial entry should sit
  behind a compact sub-view or existing/new title rows with mobile re-test.

---

## 4. Architecture and shared contracts

### 4.1 Shared pure modules (`src/shared/`)

New dependency-free modules (no three.js, no DOM, no browser globals) imported
by both the client bundle and the Worker. Root `tsconfig` already includes
`src`, so `npm run check` covers them; the Worker tsconfig includes
`src/shared` too.

| Module | Contents |
|---|---|
| `src/shared/vehicle-specs.ts` | `VehicleId`, `VehicleSpec`, `VEHICLES`, `DEFAULT_VEHICLE_ID`, paint palette, helpers (`specOf`, `clampVehicleId`). |
| `src/shared/damage-rules.ts` | `DamageInput`, `DamageResult`, `computeImpactDamage()`, `stageFor(hpFrac)`, `leakRate()`, `wearRate()`, all tuning constants. |
| `src/shared/road-profile.ts` | `RoadProfile`, `profileFor(kind, width)`, lane centers, paint rules, shoulder/curb/barrier/bridge section constants. |
| `src/shared/lanes.ts` | Lane-state types, safe-margin math, lane-change clearance test, lateral trajectory/yaw helpers, recovery target selection. |
| `src/shared/collision.ts` | Pure 2D shape math: circle/capsule/OBB closest point, SAT overlap, swept circle TOI, depenetration helpers. |
| `src/shared/circuit-path.ts` | `Horizon Ring` control points, dense centerline polyline, width, grid slots, sector/finish gates, `progressAt(x,z)`, `poseAt(s)`, `sectorAt(s)`. |
| `src/shared/race-rules.ts` | Race state machine helpers: sector order, lap counting, standings sort, finish, respawn pose selection (`selectRespawnPose`). |
| `src/shared/protocol.ts` | (W20) protocol version, message types, compact snapshot tuple encoding, room code/name validation. |

Rules: pure functions, deterministic, allocation-light (scratch objects
allowed only in client-only wrappers); no `Date.now()` inside rules (time is
passed in); constants exported so QA and Worker share them.

### 4.2 World routing

Replace scattered `endless.active` checks in `src/main.ts` with an explicit
`worldKind: 'static' | 'endless' | 'circuit'` and a single
`leaveAllModes()`/`enterWorld(kind)` path covering `startNew`, `startSprint`,
`continueGame`, `saveAndQuit`, `endlessStart`, `circuitStart`, and title
returns. `snapshot().world` becomes `'static' | 'endless' | 'circuit'`
(update `qa-endless` waits). The minimap source generalizes
`EndlessMapSource`/`setEndlessMap` to a world-map source while keeping the
`.hd-map.is-endless` class or updating `qa-endless` explicitly (decide in
W19; prefer keeping the class for compatibility and adding `.is-circuit`).

### 4.3 Collider contract v2 (additive first)

```ts
type ColliderShape =
  | { shape: 'circle';  x: number; z: number; radius: number }
  | { shape: 'capsule'; ax: number; az: number; bx: number; bz: number; radius: number }
  | { shape: 'obb';     x: number; z: number; halfLength: number; halfWidth: number; yaw: number };

interface Collider {
  id: number;                 // stable per collider (cooldown/QA/dedup)
  kind: ImpactKind;           // + 'guardrail' | 'rail' | 'wall' | 'bench' | 'bale' | 'animal'
  surface?: SurfaceKind;
  yMin: number; yMax: number; // vertical range (replaces y + height semantics)
  vx: number; vz: number;     // moving collider velocity
  prevX?: number; prevZ?: number; prevYaw?: number; // substep interpolation
  // shape fields; legacy x/z/radius/y/height/halfLength/halfWidth/yaw kept populated during migration
}
```

- `queryNear(x, z, reach, out)` returns candidates whose **AABB** overlaps the
  query circle; caller clears `out` once. Static hash inserts by world AABB
  (OBB corners, capsule bounds); Endless keeps per-chunk arrays; traffic uses
  a reusable collider per car and a grid/sorted index instead of O(N) +
  `out.includes`.
- Player body = two circles (spec `bodyRadius`, `bodyOffset`) used for
  **both** static and traffic contacts. Spec geometry is derived from the
  Blender model bounds and asserted by QA.
- Vertical overlap tests `[carBottom, carTop]` (≈ `[pos.y + 0.25, pos.y +
  1.5]`) against `[yMin, yMax]`; overhead signs/arms/panels are ignored; low
  curbs are explicit (see §8).
- `ImpactKind` additions map to crash response weights in `car.ts`.

### 4.4 Lane contract

`RoadProfile` is the single source of truth for lane count, lane width, lane
center offsets (signed, tangent-fixed right vector `rx = tz, rz = -tx`),
shoulder/curb/barrier offsets and paint. `src/shared/lanes.ts` defines:

- `LaneState { lane: number; targetLane: number; lateral: number; phase:
  'cruise' | 'signal' | 'change' | 'recover'; timer: number; dir: 1 | -1 }`.
- `safeMargin(profile, carHalfWidth) = laneWidth/2 − carHalfWidth − 0.12`.
- `canChangeLane(state, target, neighbors, profile, carDims)` — requires full
  clearance in the target lane: no car in the alongside blind-spot corridor
  `|ahead| < carLength + 2.0 m` and safe gaps ahead/behind adjusted for
  relative speed (e.g. ahead gap ≥ max(6 m, 0.6 s × closing speed), behind
  gap ≥ max(5 m, 0.5 s × closing speed)).
- `stepLane(state, dt, profile, ...)` — smooth lateral velocity with bounded
  acceleration, yaw aligned to actual path (`atan2(tangent + lateralVel)`),
  abort/return if target becomes unsafe, never exceed lane safe zone except
  during a committed change.
- `recoveryLane(currentLateral, profile)` — nearest legal lane center for
  post-contact recovery (never freeze off-center).
- `pickFreeLane(profile, s, occupied, corridor)` — for recycle/respawn.

### 4.5 Save v2 and settings

- New key `horizon-drive.save.v2`; `load()` reads v2, else upgrades
  `horizon-drive.save.v1` with defaults and writes v2 (keep v1 until v2 write
  succeeds; `importSave` accepts both).
- `SaveDataV2` adds `vehicleId`, `hp`, `cameraMode`, `playerName`, `lastRoom`
  (all sanitized: vehicle id whitelist, hp clamped `0..maxHp` with wrecked
  never saved, camera enum, name 1–14 chars trimmed, room code charset/length).
  Existing position/endless/timeOfDay/stats bounds unchanged.
- Settings: add `cameraMode` and `firstPersonShake` to `GameSettings` defaults
  and `sanitizeSettings` (additive to `horizon-drive.settings.v1`; keep
  `Menus.normalizeSettings` preserving them). `applySave` sets vehicle + HP
  before/with `car.reset`, restores camera mode after `chase.snap()`.
- Autosave never writes a wrecked car; Continue restores the last healthy
  save; if saved HP is below 25% it is clamped to 25% on load. Game over
  cannot brick a save. `hasSave()` semantics unchanged.

### 4.6 Frame order and hot paths

- Keep fixed 1/120 s physics accumulator; player substeps sweep against
  interpolated moving colliders (`prev` → current). Traffic AI decisions stay
  per frame; collider poses are interpolated for substeps. Camera updates
  after car; cockpit camera reads final car transform + steering angle.
- Hot paths allocation-free: reuse scratch vectors in solver, lane AI, net
  interpolation, HUD; no per-frame object/array creation in `update()` loops.
- QA hooks (`window.__HD__`) stay additive: existing hooks keep working;
  new hooks: `setCameraMode`, `cameraMode` in snapshot, `damageProbe`,
  `respawnProbe`, `laneDebug`, `solidProbe`, `cameraClearance`, `net` state.

---

## 5. Vehicles, speed limits, garage and models

### 5.1 Launch roster (pending confirmation)

| Id | Vehicle | Class / role | Mass | Top speed | Boost cap | 0–100 target | HP | HUD gauge max | Character |
|---|---|---|---|---|---|---|---|---|---|
| `hatch` | **Pulse Hatch** | Compact hatchback | 1050 kg | 145 km/h | 160 | ~8.2 s | 90 | 180 | Quick turn-in, light, takes more crash damage |
| `gt` | **Horizon GT** (retuned current coupe, default) | Sports coupe | 1280 kg | 175 km/h | 195 | ~5.6 s | 100 | 220 | Balanced baseline; preserves current handling character at lower speed |
| `muscle` | **Ridgeback GT** | Muscle coupe | 1560 kg | 205 km/h | 225 | ~5.3 s | 120 | 240 | Highest top speed, heavy/stable, slower rotation, strong in shoves |
| `trail` | **Trailhawk 4x4** | Pickup / SUV | 1900 kg | 125 km/h | 140 | ~10.0 s | 150 | 160 | Slow but toughest, best off-road grip, shoves smaller cars |

Design points: global boost ceiling drops from 300 to 225 km/h; default GT
tops out at 175 km/h so normal driving is calmer; boost remains a short
overboost with existing controls/HUD. Values are starting points tuned with
QA probes.

### 5.2 `VehicleSpec` contract

`src/shared/vehicle-specs.ts` (re-exported by `src/vehicle/specs.ts`):

- Identity/UI: `id`, `name`, `className`, `description`, `modelUrl`,
  `fallbackDims`, `paintPalette`, `defaultPaint`.
- Physics: `mass`, `topSpeed`, `boostSpeed`, `engineAccel`, `brakeAccel`,
  `latAccelMax`, `downforce`, `steerMax`, `steerRate`, `yawResponse`,
  `yawDamping`, `drag`, `offroadDrag`, `handbrake*`, `gears`, `redlineRpm`,
  `gearRatios`, `wheelbase`, `track`, `wheelRadius`, `bodyRadius`,
  `bodyOffset`, `rideHeight`.
- Durability: `maxHp`, `damageTaken` multiplier, `leakRate`, `stageThresholds`.
- Camera: `chaseDistance`, `chaseHeight`, `farDistance`, `hoodOffset`,
  `driverEye` (local x,y,z), `cockpitFov`, `nearPlane`.
- HUD/audio: `hudMaxKph`, `audioMaxSpeedKph`, `engineProfile` (base pitch,
  gear factor, timbre), `speedWindRefKph`.
- Model: `modelUrl`, `interiorUrl` (or same GLB with nodes), node names,
  `fallback` box dimensions.

`Car` takes a spec (`constructor(spec)` or `setVehicle(spec)`), replacing
hard-coded constants; `gt` is the retuned current coupe. `CarTelemetry` and
`snapshot()` add `vehicleId`, `hp`, `maxHp`, `wrecked`, `damageStage`; keep
`damage` as normalized `1 − hp/maxHp` so existing cosmetic code and QA
thresholds stay meaningful.

### 5.3 Car, HUD, audio, camera rescale

- `src/vehicle/car.ts`: spec-driven physics/limits/gearing/geometry; body
  circles from spec; `setVehicle(spec)` resets physics state; `reset()` keeps
  HP semantics (see §9); `attachModel` gains detach/dispose.
- `src/ui/hud.ts`: speedometer arc max from `spec.hudMaxKph`; redline/gear
  labels per spec; health bar/warnings (W14); keep `GAUGE_MAX_KPH` only as
  fallback.
- `src/audio/engine-audio.ts`: per-spec `MAX_SPEED_KPH`/gear factor/engine
  profile; damage layer (W14).
- `src/core/engine.ts`: `setSpeedFx` normalizes by spec reference.
- `src/fx/speed-wind.ts`: reference speed from spec; hidden/reduced in
  driver mode.
- `src/camera/chase.ts`: `SPEED_REF` per spec; driver mode in W15.

### 5.4 Garage and selection UX

- Title gains a compact **GARAGE** entry (or vehicle strip) opening a
  sub-view: vehicle cards (model preview or name/class/stats), top speed,
  boost, mass, HP, 0–100, paint swatches, "SELECT". Chosen vehicle + paint
  persist in save/settings and are the default for new runs and multiplayer.
- Pause menu also opens Garage (changing vehicle mid-run applies on next
  run/restart; show note). Mobile: garage fits 390×844 and 844×390, buttons
  ≥ 38 px, no overlap with touch controls when closed; title fit checks
  updated in `qa:mobile`.
- **Live preview while changing settings (user request, 2026-12-26, W19b)**:
  the garage shows a real 3D preview of the currently highlighted vehicle
  and paint swatch and updates immediately on every vehicle/paint change —
  model swap, paint, lighting, framing and stats without leaving or
  reopening the garage — both from the title and from pause. Mobile shows
  the same preview in a compact panel. Preview rendering must stay cheap
  (shared showroom stage, no duplicate GLB/material loads, paused world
  simulation) and never lower gameplay frame rate.
- Multiplayer lobby reuses the same picker.

### 5.5 Model pipeline (Blender)

- Extend `tools/blender/` with a parameterized multi-car builder (body
  profile, cabin, wheel size, ride height, rear bed for pickup) built from
  shared `car_lib.py` parts; produce one GLB per vehicle in
  `public/models/` (`hatch.glb`, `gt.glb`, `muscle.glb`, `trail.glb`).
- Node contract (frozen in W12, built in W13/W15): `Body`, `Wheel_FL/FR/RL/
  RR`, `Paint`, `Glass`, `BoostGlow`, lights, plus interior nodes `Interior`
  (dash, seats, door cards, pillars, headliner), `Steer_Wheel` (origin at
  column pivot, rotates about local axis), `DriverEye` (empty anchor at eye
  point), optional `DamagePanel_*` nodes. Exterior-only export for traffic/
  remote cars; interior included in player GLB or a companion interior node
  set excluded for non-driver instances.
- `src/vehicle/car-model.ts`: keyed loader/cache by URL (fix single-template
  bug), per-instance paint, interior visibility toggle, steering wheel
  accessor, eye anchor accessor, glass transparency/inside handling,
  detach/dispose; `loadTrafficKit` stays separate; procedural fallback per
  vehicle if GLB fails.
- Static/endless traffic keeps the current coupe kit at launch (mixing new
  bodies into traffic is a later win, not required for v1).
- QA checks model bounds vs spec footprint (track/wheel radius/wheelbase/
  body circles) within tolerance; GLB size budget (keep each ≤ ~1.5 MB,
  total reasonable).

### 5.6 QA impact (vehicles)

- `qa:handling`: 180 km/h probe becomes per-spec (default GT target e.g.
  165 km/h or explicit `spec.topSpeed − 10`); 0–100 < 4.7 s re-baselined per
  spec; brake/steer/drift thresholds per spec; `damage < 0.001` requires no
  passive wear on healthy tarmac; keep `setTrafficEnabled(false)`.
- `qa:aaa`: crash tests use default GT; traffic/GLB/routes/overlaps/
  roadwayBlockers counts preserved; new model 200 checks.
- `qa:crash`: default GT footprint; `damage` stays fraction; hold windows
  preserved.
- `qa:endless`: damage fraction thresholds preserved; fleet 40; R reset
  semantics preserved (HP not repaired).
- `qa:mobile`: title fit with new entries; garage fit.
- New `qa:garage`: select each vehicle, assert distinct caps/mass/HP/paint,
  persistence across reload, fallback model, mobile garage fit.

---

## 6. Lane discipline and traffic AI

### 6.1 Root causes to fix

1. Static placement mixes direction-relative right vector with
   `dir * laneOffset`, putting opposing traffic on the same half; open-spline
   U-turns flip signs inconsistently.
2. Freeform lateral bias (up to 1.7/1.425 m) exceeds lane safe margins, has
   no lane index, and collision clamps ignore per-car limits → cars sit on
   lane lines/opposing lanes.
3. Endless lane changes ignore the blind spot; contact freezes `laneTarget`
   off-center; recycle keeps displaced lanes and drops into occupied lanes;
   linear lateral slides align yaw to tangent (crabbing); overlaps are scalar.
4. Static traffic has no lane-state machine, connector spline direction
   flips cause 180° turns, and open route ends are handled inconsistently.

### 6.2 Shared lane model

- `RoadProfile` supplies lane count, width, centers, shoulders/barriers.
  Use a tangent-fixed right vector everywhere (`rx = tz`, `rz = -tx`) and
  signed offsets `dir * laneCenter` for direction of travel (Endless already
  follows this convention).
- Every traffic car keeps `laneIndex` (0..lanes-1), `dir`, `laneTarget`,
  `lateral` (relative to signed lane center), `phase`, `timer`, `cruise`.
  Authoritative position = centerline sample at `s` + fixed right vector ×
  `(laneIndexCenter * dir + lateral)`. Never store a free-floating lateral
  base that can drift across lanes.
- **Cruise**: lateral stays within ±`safeMargin` (≤ ~0.5 m on highway) for
  gentle wobble/avoidance; never crosses a lane line without a lane change.
- **Lane change** (deliberate, optional when blocked ahead by slower car):
  signal phase; check full clearance in target lane:
  - ahead/behind gaps scaled by closing speed,
  - no car in alongside blind spot `|ahead| < carLength + 2 m`,
  - target lane free of static obstacles/rail,
  - lane change only when a lane exists (no shoulder/oncoming crossing).
  Then smooth lateral trajectory (sin/cubic ease over ~1.2–1.8 s, speed
  dependent) with yaw aligned to actual path (`atan2` of tangent + lateral
  velocity) so the car never crabs; abort/return if clearance is lost.
- **Contact recovery**: collision pushes become temporary lateral
  displacement/velocity impulses; state enters `recover`, selecting the
  nearest legal lane center (`recoveryLane`) and steering back smoothly;
  never freeze a car off-center. Contact never changes `laneIndex` to an
  invalid lane or leaves lateral beyond the corridor.
- **Recycle/despawn**: when a car re-enters at the far end, choose an
  unoccupied lane slot at that `s` (check OBB/progress occupancy with
  margin) or defer/shift spacing; preserve speed continuity where possible.
- **Open splines/connectors**: no instant U-turn at endpoints. Either
  wrap/despawn-respawn at route ends or follow explicit `laneLinks` through
  junctions; U-turn only at designed turnaround/loop with a smooth arc, never
  by flipping direction on the same centerline frame.
- **Static traffic solidity hooks**: lanes are validated against static
  colliders at init; NPC steering/brake avoidance + contact response against
  props/rails lands in W17 and must not push NPCs outside lanes/rails.

### 6.3 Static traffic (`src/vehicle/traffic.ts`)

- Fix placement to tangent-fixed right vector + `dir * laneOffset` (matching
  Endless). Remove `bias` freeform wander or constrain it to `safeMargin`.
- Add lane-state controller per car; lane changes only on multi-lane splines
  with full clearance; remove/replace `desiredLane = laneBase + bias`.
- Correct U-turn/route-end branches to consistent signed lanes or route
  lifecycle (despawn beyond ends / loop).
- Keep 96-car fleet across all 10 routes (qa:aaa expects 96, routes ≥ 8,
  visible > 0, overlaps 0); GLB count matches cars.
- True 2D SAT `overlaps` count; `queryNear` honors visibility/indexing.

### 6.4 Endless traffic (`src/game/endless.ts`)

- Reuse the shared lane controller: explicit `laneSlot`, `laneTarget`,
  lateral safe zone; lane-change clearance includes the alongside blind spot
  (±(carLength + margin)), not just ±5.5 m (keep/expand to full body length
  + 2 m ahead/behind and target-lane occupancy).
- Replace `laneTarget = lane` freeze on contact with recovery state; ensure
  `laneSlot`/`laneTarget`/lateral stay consistent after pushes/stuns.
- Recycle selects free lane/slot (no drop into occupied car); keep 40 cars
  (20 + 20, ~35 visible; qa:endless expects 40).
- Yaw follows actual lateral trajectory during changes/recovery; remove
  crabbing.
- `resolveTrafficCollisions` uses real OBB SAT and respects rails/corridor;
  `getState().overlaps` uses SAT (not scalar lane/`s`).

### 6.5 Circuit and sprint

- Circuit has no ambient AI traffic; grid slots and respawn lane/offset come
  from `circuit-path.ts` + `race-rules.ts`. Optional solo/practice bots are
  out of scope for v1 (the user's "bots" refers to ambient traffic).
- Sprint captures use route metadata + signed plane crossing + lateral
  corridor (see §8.7), not circle proximity.

### 6.6 QA `qa:lanes`

- Opposite-direction static cars on opposite signed sides of centerline for
  every route; lane centers match profile; no head-on same-lane spawns.
- Cruise lateral stays inside safe margin; no lane-line straddling except
  active lane changes.
- Lane changes: initiatied only with full clearance; never into alongside
  blind spot; target-lane occupancy checked; no repeated sideswipes over a
  30–60 s soak.
- Yaw aligned to path during lane change/recovery (heading error below
  threshold; no crabbing).
- Contact recovery: scripted NPC contact leaves car in a legal lane, not
  frozen off-center; lane/slot consistency holds.
- Recycle occupancy: forced recycle never overlaps an existing car.
- U-turn/connector continuity: no instantaneous 180° flips; open route ends
  handled without crossing opposing lanes.
- `overlaps === 0` via SAT each sample.

---

## 7. Solidity, borders and anti-phasing

### 7.1 Collider schema, broadphase, solver

- Implement schema v2 (§4.3) and `src/shared/collision.ts` (pure math).
- Shape-aware spatial hash: insert colliders by world AABB; narrowphase
  against circle/capsule/OBB. Endless uses per-chunk collider arrays with
  chunk AABB early-out (including long rail capsules).
- Player body: two circles (spec-driven) for **static and traffic**.
- **Swept/adaptive stepping**: within each fixed 1/120 s step, substep so
  displacement per substep ≤ 0.25 m (at 300 km/h ≈ 3 substeps; 400 km/h ≈ 4)
  and perform swept circle-vs-shape TOI against thin shapes; resolve at TOI,
  slide with remaining time. Cap adaptive substeps and never silently drop
  time; QA asserts accumulator never exhausts budget at 400 km/h.
- **Moving colliders**: store `prevX/prevZ/prevYaw` per NPC/deer each frame;
  player substeps sweep against interpolated moving shapes with relative
  velocity so crossing paths register deterministically across frame rates
  (no ghost hits/missed crossings, no order dependence).
- **Vertical range**: overlap test `[carBottom, carTop]` vs `[yMin, yMax]`;
  overhead signs/arms/panels ignored; low curbs explicit.
- **Convergence**: resolve deepest contact first, re-query, iterate up to
  8–12 passes; cap residual; QA asserts penetration ≤ 0.05 m after settle.
- `Car.reset`/teleport: clamp to playable bounds/corridor then depenetrate
  against static colliders; Endless teleport lateral clamp inside physical
  rail stop (rail lateral − rail thickness − body half-width − skin), not
  ±9.6 inside the rail stop.
- World boundary: replace the invisible ±1975 center clamp with a **visible
  barrier ring** at the playable edge (e.g. cliff/rock wall + guardrail/barrier
  mesh at ±1900–1950) plus matching capsule/OBB colliders; boundary contacts
  emit real inward normals/contact points; keep ±limit clamp only as a
  last-resort safety net.

### 7.2 Geometry-matched colliders

Build colliders at the same site and with the same dimensions as the meshes.
Replace or add:

| Object | Current | Target collider |
|---|---|---|
| Town buildings | 1–4 circles `r = short*0.62` | `obb` footprint `(w, depth, yaw)` + porticos, buttresses, tower, steps, porch columns as OBB/circles |
| Town hall / church / lookout cabin / tower | circles with metres of mismatch | OBBs for main body + tower/buttresses/platform/deck |
| Rocks | `r = 0.85 * max(sx,sz)` (mesh up to 1.26×) | conservative radius/OBB from transformed vertices ≥ 1.26·max scale + tilt allowance; `yMin` accounts for sink |
| Trees | `r = rand(0.7,1.2)` | trunk base radius × scale + 0.05 skin; height from species geometry; canopy non-solid unless branches < 1.5 m |
| Billboards | `r = 6` drum, kind pole | two posts at ±4.6 m (OBB/capsule half 0.18); panel overhead non-solid |
| Turbine / radio mast plinths | r 2.8 / 3.6 | r 3.4 / 4.2 matching plinths (+ leg footprints optional) |
| Hay bales | none | circle `r = 0.62 * s`, height `1.24 * s` |
| Plaza benches | none | OBB/capsule per seat `2.4 × 0.7`, height ~0.5 |
| Plaza torus rim border | none | low wall capsule segments matching torus, or lower/remove torus (explicit) |
| Delineator posts | r 0.3 | r 0.08–0.12 matching post |
| Gas price board | none | post collider |
| Town curbs | visual 0.13 m, none | **recommended: rideable/visual-only** (surface/ride effect, not blocking); explicit exception documented; see open decisions |
| Endless bridge piers | none | OBB/capsule per twin column + cap beam, in chunk colliders |
| Endless lamps/signs/trees | none | circle/capsule/OBB per object in chunk colliders; low bushes optional/foliage exception |
| Ground foliage/grass/flowers | none | non-solid foliage exception (documented) |

### 7.3 Rails and barriers

- **Endless**: replace fat `r=1.4`, `'pole'` circle chains with thin
  `capsule` segments along the visible rail polyline at lateral ±12.06,
  radius ~0.05, `yMin 0.40`, `yMax 0.90`, kind `'guardrail'`/`'rail'`. With
  body half-width 0.98 the center stops at ~11.03 (body edge ~12.01, ~0.05 m
  from rail face); the car can use the shoulder to 11.03 instead of stopping
  at 9.36 inside the asphalt edge.
- **Static**: same capsule approach along visible rail at `halfW + 2.3`
  (rail section ~0.08×0.3, actual rail face), kind `'guardrail'`; center
  stops at ~`halfW + 1.27`, body gap 0.02–0.12 m.
- **Openings from topology**: compute rail/curb intervals by clipping
  against junction mouth arcs (`JunctionTopology`) instead of dropping whole
  6 m segments by endpoint/nearest-spline heuristics. Add end terminals/
  anchor blocks at real openings; add rails on town/connectors where
  embankment/drop exceeds the profile threshold (or explicit profile
  treatment). No invisible openings; no rails across mouths.
- Low restitution/friction response for rails; crash hold/damage map by kind.

### 7.4 NPC, wildlife and camera solidity

- Static traffic: validate lane spawn/route against static colliders; NPC
  steering/brake avoidance against roadside colliders; after NPC-NPC
  resolution re-check static colliders so cars cannot be pushed through
  props/rails. Keep fleet counts and routes.
- Endless traffic: lane changes/pushes constrained inside rails; rail
  contacts as hard limits; OBB SAT NPC-NPC separation; recycle checks
  occupancy.
- Deer (`src/world/wildlife.ts`): one persistent collider per deer, updated
  in `update()` (position, yaw, `vx/vz`, radius/height), `kind:'animal'`,
  stable object identity so `handleCrash` cooldown works; reconcile bounds
  with the world boundary; no fresh allocation per query.
- Camera (`src/camera/chase.ts`): sweep boom segment/sphere against collider
  shapes + denser terrain samples; pull camera in to avoid clipping through
  buildings, trees, rocks, rails, piers, billboards, NPCs; QA exposes
  `cameraClearance()`.

### 7.5 QA oracles and `qa:solid`

Strengthen internals while preserving existing public expectations
(`roadwayBlockers() === 0`, `traffic.overlaps === 0`, fleet counts, etc.):

- `countRoadwayBlockers`: continuous shape-vs-ribbon clearance across every
  spline (step ≤ 1 m) + junction polygons, including collider radius; rails
  remain outside asphalt with positive margin.
- `traffic.overlaps` / Endless overlaps: real 2D SAT; assert 0 every sample
  during soak; frame-by-frame player-vs-NPC penetration ≤ 0.05 m.
- Body-accurate probes: nose/tail into tree/pole/building/rock/building
  corner penetration ≤ 0.05 m with real normal/kind; rails body-gap
  0.02–0.12 m (endless + static), replay with body-gap assertion instead of
  `maxLat < 12`; drive-through regressions for hay bale, bench, billboard
  post, turbine/mast plinth, delineator, pier; billboard contact happens at
  post, not 7.3 m from center.
- Boundary test: multiple bearings toward ±X/±Z edges; car body never
  crosses visible barrier mesh; inward non-zero contact normal; barrier
  geometry within 0.25 m of stop surface; no `'boundary'` crash with
  `nx=nz=0`.
- Sweep test: 300 km/h and 400 km/h stress into thin delineator/rail/oncoming
  NPC across dt 1/240…0.05; contact occurs, no pass-through, penetration ≤
  0.05 m, trajectory consistent across 30/60/120 fps.
- Moving-collider ordering test: NPC crossing player's path at 20–40 m/s,
  stationary and moving player; contact iff swept paths intersect, no ghost
  hits, player outside NPC OBB, NPC inside corridor, consistent across step
  rates.
- NPC-vs-static soak (static + endless ~120 s): zero NPC-prop/rail overlaps,
  zero off-corridor, `overlaps === 0` each sampled frame.
- Deer double-hit within 0.25 s: single response/damage, `kind:'animal'`,
  cooldown works.
- Camera clearance: scripted drives through town/forest/endless rails/bridge;
  `cameraClearance()` asserts no camera penetration > 0.15 m.
- Substep budget: accumulator never exhausts at clamped dt; no dropped time.

---

## 8. Roads, junctions, highway, surfaces and streaming

### 8.1 Shared `RoadProfile` and `JunctionTopology`

`src/shared/road-profile.ts` is the single source of truth (replaces
duplicated lane/width/paint constants in `roads.ts`, `traffic.ts`,
`endless.ts`, `sprint.ts`, `hud.ts`):

```ts
interface RoadProfile {
  kind: RoadKind;                    // highway | mountain | town | valley | connector | circuit
  pavedWidth: number;
  lanesPerDir: number;
  laneWidth: number;
  medianWidth: number;
  shoulderWidth: number;
  shoulderLift: number;
  curb?: { width: number; height: number };
  barrier?: { offset: number; kind: 'guardrail' | 'median' | 'wall'; height: number };
  paint: { center: 'double-yellow' | 'median' | 'dashed-white';
           laneDivider: 'dashed-white' | 'solid-white' };
  bridge?: { fasciaHalfWidth: number; deckLift: number };
}
```

- Highway profile: 20 m, 3+3 lanes, 3.167 m lanes, dashed white lane
  dividers, center median/barrier (replace ambiguous dashed white center);
  two-lane roads keep double-yellow; town 11 m with curbs; connectors derive
  from host/route.
- `JunctionTopology` records produced by connector/host joins:

```ts
interface JunctionTopology {
  id: string;
  connector: RoadSpline; host: RoadSpline;
  hostArc: number; connectorEnd: 'start' | 'end';
  mouthHalfWidth: number; mouthArcStart: number; mouthArcEnd: number;
  trimStart: number; trimEnd: number;
  priority: 'host' | 'connector';
  laneLinks?: Array<{ fromLane: number; toLane: number; mergeArc: number }>;
}
```

Additive `Roads` queries: `profileOf(spline)`, `nearbyRoads(x,z,radius)`,
`querySurfaces(x,z,radius)`, `junctionAt(connector, s)`,
`junctionOpenings(spline)`. Keep `RoadQuery.closest` signature.

### 8.2 Junction geometry and surface resolver

- Replace sample-filtering trims (`d >= trim.start - 0.01`) with exact
  arc-length interpolation emitting boundary columns at `trim.start`/`end`.
- Generate junction aprons/fillets at mouths: trim connector to host pavement
  boundary, triangulate filled apron between host edge and connector edges
  at one elevation; add merge/taper lanes where lane counts differ; add
  transverse end caps for any open connector so seams cannot expose.
- Remove the `(yL+yR)/2` height overwrite; make ribbon triangles carry true
  left/right edge heights and resolve against rendered surfaces.
- **Multi-spline surface resolver**: query grid returns all spline candidates
  within `maxDistance`; evaluate ribbon triangle heights for each; choose the
  top rendered surface at overlaps or host priority inside explicit apron
  polygons; blend smoothly over an apron band (no nearest-centerline
  bisector discontinuity). Use it consistently in `ribbonHeightAt`,
  `roadHeightNear`, `terrain.heightAt/surfaceAt`, traffic placement, props
  clearance, sprint/circuit, minimap.
- **Terrain**: refine/clip ground corridor triangles or add a guaranteed
  edge skirt under all road edges; carve by per-triangle signed distance where
  needed; remove hard-coded `DIRT_SHOULDER 3.4`; classify asphalt/dirt/grass
  from profile + resolver.
- **Openings**: guardrail, curb, prop exclusion and minimap junction masks
  derive from `JunctionTopology` mouth intervals, not 22 m endpoint circles/
  nearest-spline checks.

### 8.3 Highway, paint, median, borders, bridges

- Generate paint from `RoadProfile`: highway 3+3 lane dividers dashed white,
  center median barrier (visual + solid collider) and/or double-yellow edge
  treatment per profile; two-lane double yellow; merges dashed white; mask
  loop lane paint inside connector mouths and draw yield/merge markings.
- Add highway median/barrier geometry + collider (from profile) and draw it
  on minimap.
- Guardrails generated from topology openings with consistent offsets,
  end terminals/anchor blocks, post footings, aligned rail heights, capsule
  colliders tied to the visible rail; extend to connectors/town per profile.
- Endless viaduct: add outer shoulder skirt; align shoulder outer edge with
  fascia edge; remove 25 mm shoulder/fascia step or add designed curb/fascia
  cap; align rails/lamps on deck edges; cover deck/ground transition with
  abutments/underside. Static roads: implement shared bridge section if used
  by the circuit/overpass, otherwise document static roads as bridge-free.
- Curbs: keep visual/rideable with slight surface/ride effect (recommended
  default) or make low solid steps if approved; do not leave ambiguous.

### 8.4 Endless streaming (`src/game/endless.ts`)

- **Chunk prefetch queue**: never build all missing chunks synchronously.
  Maintain a target set with hysteresis (add when player within
  `CHUNK_LEN * 1.5` of boundary; remove only after extra margin), priority
  sorted by distance ahead; split `buildChunk` into geometry/collider/
  dressing jobs; process within a per-frame time budget (~1–3 ms); keep old
  chunk visible until replacement complete; optional distance fade.
- **Seam normals**: compute boundary row/column normals from a shared
  analytic profile or copy into both neighboring chunks so terrain/asphalt/
  shoulder/rail lighting is continuous across 240 m seams.
- **Tiles**: compute affected tile keys from changed chunk AABB + carve
  radius; queue only those, nearest first; double-buffer per tile (new mesh
  built before old hidden/deleted); rebuild on time budget; no stale-trench
  frames after settle.
- **Skirt**: replace full-mesh >400 m rebuild with quantized-cell incremental
  sectors or an overlapping ring guaranteed below tile terrain; crossfade at
  boundaries.
- **Traffic recycle**: occupancy check (shared lane model) before placing;
  preserve speed continuity; deterministic spacing.
- **Anchor resume**: deterministic centerline samples regardless of resume
  anchor (seed integration deterministically or cache centerline); test
  start/jump/save/continue equivalence.
- Keep existing telemetry fields (`chunks`, `tiles`, `queuedTiles`,
  `railColliders`, `tileRebuilds`) and add budget/queue/stale metrics for QA.

### 8.5 Route metadata, gates, sprint and minimap

- `src/game/sprint.ts`: separate route metadata (`courseId`, `startArc`,
  `startLateral`, `direction`, `gateArcs`, `gateHalfWidths`, `finishArc`)
  from visuals; interpolate exact gate poses (not 3 m sample snapping);
  capture via signed plane crossing from behind to ahead, lateral within
  gate half-width/corridor, and sector order; no opposite-lane/off-road/
  behind triggers (remove 17 m circle). Place pylons from profile edge +
  shoulder clearance. Explicit course selection (not substring `"highway"`).
  Keep `bestTime` key `horizon-drive.sprint.v1` and `GATE_COUNT` or update
  `qa-sprint`/`qa-aaa` together.
- Circuit race gates use the same plane-crossing/sector logic (`race-rules`).
- Minimap (`src/ui/hud.ts`): draw profile-driven road body/lanes/median/
  shoulders, junction masks/clipping, buildings/rails hints; endless width
  from profile; cache invalidation on topology/profile revision; circuit
  local outline with racer dots; preserve `mapDebug()` and `.hd-map` tests.

### 8.6 QA `qa:roads`

- Static opposite-direction lane sides verified (also in `qa:lanes`).
- Junction checks: exact trim overlap ≥ minimum margin; no connector/loop
  triangle poke-through above clearance; height query error vs rendered
  triangles at lane centers/edges across grids; zero z-fighting; topology
  openings match guardrail ends/curb drops/prop clearances.
- Streaming: instrument per-frame chunk build time, tile queue length, stale
  tile frames, skirt rebuild time; assert bounded frame time and zero stale
  isolate frames after settle; screenshots/raycasts at chunk seams, shoulder
  outer edge, bridge fascia/deck transitions; skirt-vs-tile intersection
  check.
- Sprint: wrong-direction, opposite-lane, outside-lateral crossings do not
  advance; forward in-bounds crossing advances; sector order enforced.
- Minimap sampled centerline/width matches splines/profile; junction drawing;
  cache invalidates on revision.
- Update stale "four-lane" docs/QA strings to six lanes (3+3) with median.

---

## 9. Damage 2.0, wear, game over and respawn

### 9.1 Inputs and formula (`src/shared/damage-rules.ts`)

Extend the impact hook (from `Car.applySolidContact`/`handleCrash`) to pass a
structured event: closing speed along normal, contact point/normal, local
direction (front/front-corner/side/rear-corner/rear), collider kind/id,
other body mass (vehicle spec mass; statics factor), invulnerability flag.

Starting formula (tuned by `qa:damage`):

```
ΔHP = k · max(0, vClose − 4 m/s)^1.25 · massFactor · dirFactor · kindFactor
massFactor = clamp((otherMass / ownMass)^0.6, 0.35, 2.5)
```

- `k` constant (start 1.0; tune to brackets). `kindFactor`: traffic/vehicle
  1.0; building 1.3; rock 1.1; tree 0.9; pole 0.7; guardrail/rail 0.8;
  wall 1.0; animal 0.35; boundary 1.0.
- `dirFactor`: front 1.0; front-corner 1.1; side 1.15; rear 0.85;
  rear-corner 0.95.
- Target brackets: 15 km/h wall/barrier tap ≈ 3–5 HP; 50 km/h barrier ≈
  20–28 HP; 100 km/h barrier ≈ 65–80 HP (near-wreck on 100 HP GT); car-to-
  car both take damage scaled by relative speed and mass ratio (pickup vs
  hatch hurts hatch more). Below 4 m/s closing is cosmetic/low-speed contact
  only (no HP loss).
- Per-collider/source cooldown uses stable collider id/object (deer fix);
  crash-hold window unchanged in feel; multi-hit within hold does not stack
  unbounded damage.

### 9.2 Stages and effects

| HP band | State | Mechanical effect | Visual / audio |
|---|---|---|---|
| 100–75% | Light | Power ≤ −5% | Scratches, paint dulling, occasional sparks |
| 75–50% | Moderate | Power −12%, steering pull toward damaged side 1–2°, brake −8% | Grime, intermittent smoke from damaged end |
| 50–25% | Heavy | Power −25%, top speed −12%, steering pull, brake −15% | Constant grey smoke, misfire audio, HUD warning |
| 25–1% | Critical | Power −40%, top speed −25%, **leak −1.5 HP/s while moving** | Dark smoke + engine fire particles, klaxon/chime, red HUD |
| 0% | Wrecked | Engine off, no throttle, steering dead, hazards on | Fire/smoke cloud, Game Over / respawn overlay |

### 9.3 Damage over time / wear

- Primary DOT: critical leak −1.5 HP/s while moving (scaled ~0.5–1.5× by
  speed/engine load; stationary may still drain slowly at critical). Drains
  to 0 → wrecked.
- Secondary wear only when already damaged (heavy/critical): sustained
  redline/boost abuse small drain (~0.3–0.5 HP/s) and heavy off-road pounding
  (~0.3 HP/s). **No passive wear on a healthy car on tarmac**, preserving
  `qa:handling` `damage < 0.001` probes and fair normal driving.
- `damage` telemetry stays normalized `1 − hp/maxHp` (0 fresh, 1 wrecked),
  `hp`/`maxHp` absolute; `collisionProbe` returns both. `debugContact`
  resets both for probes.

### 9.4 Single-player wreck and Game Over

- At 0 HP: car locks (throttle/brake/steer ignored, engine off, hazards),
  mode enters `gameover` (or playing with locked state + overlay); overlay
  shows distance, top speed, session time, cause of death, and **RESTART**
  (fresh car, same selected vehicle, full HP, fresh run stats/session) /
  **TITLE**. No respawn in single-player (including Time Trial).
- `R`/reset hook (`input.onReset`): never repairs HP and refuses when
  wrecked; for unstick, only repositions to the nearest safe legal road pose
  at the current HP (or is disabled in race/time trial); QA asserts HP
  unchanged.
- Autosave never writes a wrecked state; `saveGame` persists current HP for
  healthy cars; Continue restores with HP clamped ≥25% if saved below 25%.

### 9.5 Multiplayer wreck and upstream respawn

Constants (pending tuning): `WRECK_BEAT_S = 1.6` (1.5–1.8),
`RESPAWN_BACK_M = 14` (few metres back, not in place),
`RESPAWN_STEP_M = 4`, `RESPAWN_SECTOR_MARGIN_M = 8`,
`RESPAWN_HP_FRAC = 0.6`, `RESPAWN_BOOST_FRAC = 0.5`,
`RESPAWN_INVULN_S = 1.5`, `RESPAWN_GHOST = true`.

Algorithm (`src/shared/race-rules.ts` `selectRespawnPose`, used by server and
solo probes):

1. On HP ≤ 0: local car enters wrecked hold; controls locked; server
   validates/records wreck (authoritative HP). Wreck beat ~1.6 s with
   smoke/fire + "WRECKED — RECOVERING" (no input).
2. Compute `wreckS` = circuit progress at crash pose; `sectorStart` = start
   arc of the current sector (wrap-safe modulo lap length).
3. `s = max(sectorStart + margin, wreckS − 14)`; wrap modulo lap length; if
   moving backward crosses start/finish or sector start, clamp to
   `sectorStart + margin` (never spawn behind sector start).
4. Candidate pose: centerline pose at `s` (heading = tangent); lateral =
   clamp original lateral to corridor safe range, then choose the nearest
   free lane/grid offset clear of other cars (OBB SAT + 1.5 m margin) and
   static colliders/barriers. If blocked, step back by 4 m and retry (up to
   8 attempts; then fallback to `sectorStart + margin`, still checking
   clearance; final fallback depenetrate).
5. Server broadcasts `respawn {id, s, lateral, x, z, yaw, hp, invulnUntil}`
   (authoritative in MP). Client teleports local car to pose, zeroes
   velocity, sets HP 60% max, boost 50%, invulnerability 1.5 s (no damage, no
   car-car collision; ghost/translucent + hazard blink), increments respawn
   count, snaps camera behind; race continues (no DNF).
6. In solo Time Trial, 0 HP is Game Over instead (§9.4); R restarts run.

### 9.6 Visuals, audio, HUD, QA

- Staged smoke/fire/sparks from damaged corners using existing particle
  pools; flickering damaged lights; grime/paint effects enhanced; engine
  audio damage layer (rough idle, misfires, boost whine loss); impact crunch
  scaled by HP delta; HUD health bar + warning lamps + damage direction
  popup.
- New `qa:damage`: formula monotonicity in speed, direction, mass, kind;
  stage mechanical effects; critical leak drains to 0 → wrecked;
  game-over overlay/restart; R never repairs/escapes; save/continue health
  rules (wrecked never saved, ≥25% clamp); no passive wear on healthy
  tarmac.
- New `qa:respawn`: MP local probe and `qa:race` scenario; spawn ~14 m
  upstream, clamp at sector start, free of cars/barriers, heading tangent,
  HP 60%, invuln blocks damage, ghost passes through cars, race continues,
  count increments; SP Time Trial wreck = game over.

---

## 10. Driver-eye POV and interiors

### 10.1 Camera modes (4 total)

| # | Mode | Description | Notes |
|---|---|---|---|
| 0 | `CHASE` | Existing spring chase | Default on phones |
| 1 | `FAR` | Existing wide chase | Keep |
| 2 | `HOOD` | Existing bonnet view | Per-spec hood offset/framing |
| 3 | `DRIVER` | True first-person driver eye inside cockpit: dashboard, A-pillars, roof line, visible animated steering wheel; subtle head roll/lean, reduced shake/FOV kick | Replaces the v1 "cockpit + steering" pair; no external steering view |

- `ChaseCamera`: add `setMode(mode)` keeping `toggle()` cycling
  `(mode + 1) % 4`; per-spec `driverEye`, `cockpitFov` (~68), near plane
  0.05 in driver mode (0.1 elsewhere); attach to car transform + light
  suspension heave/pitch/roll springs; look-into-corner yaw `steer × ~0.08`;
  reduced speed FOV kick (≤ +4°), shake ×0.35, no boom collision in driver
  mode.
- `__HD__.setCameraMode(mode)`, `snapshot().cameraMode`; settings camera
  selector and first-person shake toggle persisted; touch camera button
  cycles and shows short mode toast.
- Update `qa:smoke`/`qa:visual` (currently assume `KeyC` ×3 returns to
  chase) to ×4 / explicit mode asserts.
- Suppress/minimize `SpeedWind` streaks in driver mode (avoid nausea); keep
  engine/HUD audio; HUD remains visible (optionally lower opacity).

### 10.2 Model contract and interiors

- Per vehicle GLB includes: `Interior` mesh group (dash, instrument binnacle,
  seats, door cards, A/B pillars, headliner, rear-view mirror),
  `Steer_Wheel` node with origin at column pivot (rotate about local axis
  by `steerAngle × ratio` each frame; optional gloved hands parented to rim),
  `DriverEye` empty anchor at eye point, `Glass` handled transparent/
  single-sided from inside or hidden in driver mode, roof/headliner
  visibility managed so camera does not clip inside shell. Non-driver
  instances (traffic, remote racers) load exterior-only (no interior).
- Fallback procedural cockpit (dark dash plane + steering wheel torus + rim +
  column) anchored at spec eye point so driver mode works if a GLB fails or
  is missing.
- `src/vehicle/car-model.ts` gains interior/accessor API and proper
  attach/detach/dispose; `Car` exposes steering angle/wheel node for camera
  and animation.
- Model performance: only the local player renders interior; remote racers
  exterior-only; interior meshes use modest triangle counts; no extra render
  pass for mirrors in v1 (optional rear-view strip later).

### 10.3 QA `qa:pov`

- Cycle all 4 modes via keyboard and mobile camera button; assert
  `snapshot().cameraMode` order and wrap.
- In `DRIVER`: camera position inside car bounds near `DriverEye`; steering
  wheel node rotation tracks `steerAngle` both directions; glass/roof not
  occluding; no camera penetration into interior; FOV/near plane values match.
- In chase/far/hood: existing framing still works per vehicle.
- Screenshots per vehicle and mode for visual review; desktop + phone
  portrait/landscape.
- Clipping test: near wall/rail/tree in chase/hood pulls camera in.

---

## 11. Horizon Ring circuit and solo Time Trial

### 11.1 Track design (`circuit-01`, "Horizon Ring")

- Standalone closed circuit world (`src/game/circuit.ts` + shared
  `src/shared/circuit-path.ts`), toggled via `worldKind: 'circuit'`: static/
  endless groups hidden, circuit group shown, collider/sampler facades point
  at circuit; no ambient traffic, wildlife or open-world props inside the
  circuit.
- ~2.6–3.0 km closed loop, 14 m asphalt, 2 m painted runoff/kerbs, flat
  elevation (y = 0) for deterministic physics/sync. Layout: ~450 m
  start/finish straight with grid + gantry, fast sweeper, technical esses,
  one hairpin, final corner onto the straight (8–10 corners); average speed
  below GT boost cap.
- Start/finish gantry with lights, 8 staggered grid slots, 3 sector gates,
  solid barrier walls (capsules/OBBs behind ~2.5 m runoff, low restitution),
  visual tire stacks/kerbs, low-poly grandstand, marshal posts, light masts,
  procedural grass/terrain patch around the ribbon, distant hills/sky from
  existing sky system (fixed time of day during race). Own local minimap
  outline with racer dots, scale, lap/lap-time indicators.
- Reuse ribbon/material/paint/profile/barrier builders from `roads.ts`/
  `endless.ts` after W18 extraction; avoid duplicating texture math.

### 11.2 Shared race rules (`src/shared/race-rules.ts`)

- Progress along dense centerline polyline (wrapping; progress = lap×length +
  s), sector order, lap counting, lap times, best lap, wrong-way detection,
  standings sort, finish, DNF/abandon, grid/respawn pose selection.
- Solo Time Trial and Worker use the same module; Worker drives the
  authoritative copy.

### 11.3 Solo Time Trial (v0.7.0)

- Title entry **TIME TRIAL** (behind a compact sub-view if needed for phone
  fit), countdown, 3-lap timer, best lap and best total saved locally
  (`horizon-drive.circuit.v1`), damage on, game over on wreck, R restarts
  run, exit back to title restores static world. Circuit entry/exit covered
  in `qa:circuit` and `qa:mobile`.
- Multiplayer uses the same circuit world, race rules and HUD foundation,
  adding lobby/netcode on top in v0.8.0.

### 11.4 QA `qa:circuit`

Closed loop continuity/length; barrier solidity and collision (body gap);
sector/lap order and shortcut rejection (reverse/off-track); lap timing and
best persistence; countdown lock; game over/restart; reset/exit restores
static world; minimap/HUD correctness; frame budget with circuit loaded;
mobile Time Trial entry fit.

### 11.5 Garage live vehicle preview & rendering/performance pass (W19b)

User request (2026-12-26): "when selecting diff vehicle show preview as i
change setting for new vehicle and also optimize rendering and overall game
and performance must not suffer". Added as **W19b**, after W19 and before
the v0.7.0 release (release-train split 2026-12-26: W18 ships v0.6.0, W19 +
W19b ship v0.7.0, W20–W23 ship v0.8.0). Swarm if subagents are available;
otherwise orchestrator solo.

- **Live preview UX**: garage sub-view (title + pause) renders the selected
  vehicle in a dedicated showroom/turntable view that is visually present
  behind/next to the garage card (reworked layout so the card/scrim does not
  hide the car). Changing vehicle card or paint swatch (click, keyboard,
  touch) swaps the displayed model/paint live in the same frame sequence,
  updates name/meta/stats/description, and never remounts the garage UI.
  From pause, the preview must show the *pending* selection (not the
  unchanged mid-run car) without mutating the active run's vehicle. Pause
  exits/garage-back restore the pre-existing camera and game view.
  `__HD__` hooks (`garageSelect`, `garagePreviewState`) return the preview
  vehicle/paint/model-loaded/render flags for QA.
- **Rendering optimization**: shared vehicle-material/lighting setup (no
  per-switch shader compilation stalls — pre-warm or reuse programs),
  dispose-safe preview scene, model cache keyed by vehicle id, lower-cost
  showroom lighting/reflection (reuse PMREM env), instancing/merge review
  where measured, minimap/collider/texture reuse, `renderer.info` audit
  (calls/triangles/programs/textures/geometries) before/after; keep 60 fps
  budget in showroom and gameplay (measure frame times in `qa:garage` /
  `qa:roads`).
- **Overall performance must not suffer**: no new runtime deps; allocation-
  free hot paths; no duplicate GLBs; profile gameplay frame time in static,
  endless, and circuit (W18/W19) loads and assert headroom in QA; document
  budgets and measured numbers.
- **QA**: extend `qa:garage` (live preview swap on every vehicle/paint,
  model loaded flag, pause-garage preview ≠ active run, layout not covering
  preview, mobile fit, renderer.info/frame-time assertions) and keep the
  full local + live QA matrix green.

---

## 12. Multiplayer architecture (v0.8.0)

### 12.1 Options and topology

| Option | Pros | Cons | Call |
|---|---|---|---|
| Cloudflare Durable Object rooms (WebSocket) | Same origin, no new npm dep, room-scoped CPU, works on workers.dev (`wss://`), no NAT issues | First backend in repo; needs binding/migration; plan eligibility | **Recommended** |
| WebRTC P2P host-authoritative | No game server | Needs signaling infra anyway; NAT/STUN/TURN; host advantage/migration | Rejected |
| Third-party realtime SDK/service | Fast | New dependency, external runtime calls (violates rules) | Rejected |
| Async ghosts/leaderboards only | Cheap, no server | Not live multiplayer | Fallback if DO unavailable |

```
Browser (client)                                  Cloudflare Worker (same origin)
┌──────────────────────────────┐                  ┌──────────────────────────────┐
│ main.ts / RaceClient         │  HTTPS /         │ static assets (dist/)        │
│  ├─ RoomClient (WebSocket)   │◄────────────────►│ Worker fetch()               │
│  ├─ predicted local Car      │  WSS /ws         │  ├─ /ws → room lookup        │
│  ├─ interpolated remote cars │                  │  ├─ /api/health              │
│  ├─ Lobby / Race HUD         │                  │  └─ else ASSETS              │
│  └─ shared pure modules      │                  └──────────────┬───────────────┘
└──────────────────────────────┘                                 │
                                                  ┌──────────────▼───────────────┐
                                                  │ Durable Object: RaceRoom     │
                                                  │  one per 5-char room code    │
                                                  │  lobby → countdown → race    │
                                                  │  → results; 30 Hz tick       │
                                                  │  progress/checkpoints/laps   │
                                                  │  damage arbitration, respawn │
                                                  └──────────────────────────────┘
                                                  Matchmaker DO (quick race)
```

### 12.2 Worker, Durable Object and deploy layout

- `worker/index.ts`: fetch handler; handles `/ws` upgrade (room code or
  quick) → `RaceRoom` DO via `idFromName('room:' + code)`, `/api/health`,
  else `env.ASSETS.fetch(request)`. Static asset routing unchanged for `/`,
  `/models/*`, `/assets/*`, `/og.jpg`.
- `worker/race-room.ts`: `RaceRoom` DO using WebSocket Hibernation API
  (`state.acceptWebSocket`, `webSocketMessage`, `webSocketClose`) + room
  state; 30 Hz tick (alarm/interval), phases lobby/countdown/race/results;
  max 8 players; 5-char code from unambiguous alphabet (no 0/O/1/I); stores
  reconnect tokens/roster for grace window only; cleanup when empty.
- `worker/matchmaker.ts`: `Matchmaker` singleton DO for QUICK RACE: tracks
  open public room codes with free seats and returns/creates one; prunes
  stale rooms.
- `worker/types.d.ts`: minimal ambient declarations (`DurableObjectState`,
  `WebSocketPair`, `Env`, `ExecutionContext`, `ScheduledEvent`) so **no
  `@cloudflare/workers-types` dependency** is needed; `worker/tsconfig.json`
  includes `worker` + `src/shared` with strict settings; `npm run
  check:worker` = `tsc -p worker/tsconfig.json --noEmit`.
- `wrangler.jsonc`: add `main: "worker/index.ts"`, `assets.binding:
  "ASSETS"` + `run_worker_first` for `/ws` and `/api/*` (verify exact syntax
  for current wrangler 4), `durable_objects.bindings` for `RACE_ROOM` +
  `MATCHMAKER`, `migrations: [{ tag: "v1", new_sqlite_classes: ["RaceRoom",
  "Matchmaker"] }]`, keep `assets.directory: "./dist"`.
- Local dev: Vite `server.proxy['/ws'] = { target: 'http://127.0.0.1:8787',
  ws: true, changeOrigin: true }`; preview inherits. `qa:race` can also run
  directly against `npx --yes wrangler@4 dev --local --port 8787` after
  `npm run build`. `.wrangler/` and `.dev.vars` are gitignored and never
  committed. `wrangler` remains an npx dev/deploy tool, not a dependency.
- Worker/WS responses set their own cache headers (no caching); static
  `public/_headers` still applies to assets.

### 12.3 Room lifecycle and identity

1. **Lobby** — connect (private code or quick), pick name/vehicle/paint
   (shared garage picker), see roster/grid; host (first player, migrates on
   leave) picks laps 2–5 and starts when ready players are set.
2. **Countdown** — server sends synchronized start time (~4 s: 3-2-1-GO);
   controls locked; cars held on grid.
3. **Racing** — server 30 Hz tick, broadcast 20 Hz snapshots; validates caps,
   corridor, progression/sector order, lap/finish, contact damage, wrecks,
   respawn poses; wreck auto-respawns upstream (§9.5); race continues.
4. **Finished/results** — race ends when all finish, or after leader finish +
   timeout (60 s) / abandoned grace; results show position, time/best lap,
   vehicle, status (finished/abandoned); host can return room to lobby for
   rematch.
5. **Cleanup** — room closes when empty; only roster/tokens kept for 15 s
   reconnect grace. Name-only identity: 1–14 chars sanitized, remembered
   locally; ephemeral `playerId` + random reconnect token in localStorage;
   no accounts. Names rendered via `textContent`.

### 12.4 Protocol (v1, compact JSON; binary later if bandwidth needs it)

- **Client → server**: `hello {v, room?, quick?, name, vehicle, paint,
  token?}`, `lobby {ready, vehicle, paint}`, `start {laps}` (host),
  `returnLobby`, `input {seq, steer, throttle, brake, handbrake, boost}` at
  20 Hz, `state {seq, x, y, z, yaw, vx, vz, steer, flags}` at 20 Hz,
  `hit {target, closingSpeed, nx, nz, pointX, pointZ, kind}`, `wreck {s,
  lateral}`, `respawnAck`, `finish`, `leave`, `ping`.
- **Server → client**: `welcome {playerId, token, room, config, grid,
  roster, serverTime}`, `lobby {roster, config}`, `countdown {startAt}`,
  `go {startAt}`, `snapshot {tick, serverTime, ackSeq, cars: [[id, seq, x,
  y, z, yaw, vx, vz, steer, flags, hp, lap, sector, progress], ...]}` at
  20 Hz, `event {type: 'damage' | 'hit' | 'wreck' | 'respawn' | 'lap' |
  'finish' | 'playerLeft' | 'playerJoined' | 'raceEnd', ...}`, `respawn {id,
  s, lateral, x, y, z, yaw, hp, invulnUntil}`, `results`, `error {code,
  message}`, `pong`.
- Message size cap (e.g. 4 KB), malformed messages ignored/closed; room code
  join rate-limited per connection; max 8 players; configs validated against
  whitelists (laps 2–5, vehicle ids, paint palette, name rules).

### 12.5 Netcode, validation and respawn authority

- **Client prediction**: local car runs the real `Car` physics on the circuit
  static collision world with local inputs (`seq`); remote cars rendered
  from a snapshot buffer with ~100–120 ms interpolation delay and short
  extrapolation (≤150 ms) on loss; remote cars are exterior-only with
  per-player vehicle/paint.
- **Reconciliation**: snapshots echo last processed input `seq`; server
  mostly asserts progress/HP rather than overriding micro-physics; if
  position differs beyond tolerance (~3 m) or on countdown/respawn, client
  soft-corrects/snaps toward authoritative pose.
- **Server validation**: speed cap per vehicle (+10% grace for physics
  bursts); corridor/track bounds (asphalt + runoff + margin); pose delta
  plausible for elapsed time; sector/lap progression computed from shared
  `circuit-path`/`race-rules`; finish requires all sectors + finish line;
  wrong-way detection.
- **Contact damage arbitration**: client may report `hit`; server accepts
  only if both cars are within contact distance + latency tolerance, closing
  speed plausible, per-pair cooldown elapsed; computes both cars' damage
  server-side with shared `damage-rules` (spec mass/maxHp) and broadcasts
  events; server also checks overlaps from snapshot poses so missed reports
  still register. Server tracks HP authoritatively; wreck at HP ≤ 0; server
  computes respawn pose via shared `selectRespawnPose` and broadcasts
  `respawn`; client teleports/ghosts/invuln per §9.5.
- **Disconnects**: 15 s reconnect grace with token resumes seat/state;
  otherwise car coasts/stops then is marked abandoned/DNF; host migrates to
  next player; race continues; results include abandoned racers.
- **No pause in multiplayer**: Esc opens leave-race confirmation; single-
  player pause unchanged. Background tab timers are not disabled by
  Playwright defaults; real browsers may throttle, client tolerates.

### 12.6 Lobby and race UX

- Title gains **MULTIPLAYER RACE** → sub-view with **QUICK RACE**, **CREATE
  ROOM**, **JOIN ROOM** (code input). Vehicle + paint picker shared with
  garage.
- Lobby: room code + copy button, roster (name, vehicle, paint, ready/host
  badges), lap selector (host, 2–5), countdown state, leave button.
- In-race HUD: position/lap/lap times/standings, wrong-way warning,
  connection/latency indicator, wreck/respawn overlay, results screen
  (standings, times, best lap, vehicle, rematch/lobby/leave).
- Mobile: lobby, code entry, ready, race HUD fit 390×844 and 844×390; touch
  controls reused; buttons ≥ 38 px, no overlaps, closed-menu pointer-events
  invariant; new title entries fit or sit in sub-views.
- Failure UX: offline/blocked WS → inline "Multiplayer unavailable" + retry;
  never blocks single-player. Rate-limit room creation/joins.

### 12.7 Cost/limits and QA `qa:race`

- Bandwidth target: ≤ 14 KB/s down and ≤ 4 KB/s up per client at 8 players
  (compact arrays/quantization; verify actuals). Server 30 Hz tick/20 Hz
  snapshots; room CPU tiny; DO storage minimal; clean up empty rooms. Verify
  DO eligibility before W20; if not eligible, stop at v0.7.0 + async ghosts.
- `qa:race` starts `wrangler dev --local` (or targets deployed URL after
  release), opens 2–4 isolated browser contexts: create/join/quick, lobby
  config/ready, countdown lock, movement replication under throttled
  network, contact damage/wreck/upstream respawn, finish/results/rematch,
  host leave/migration, reconnect within grace, room full/invalid code,
  mobile lobby/race smoke. Assert zero console errors, record snapshot
  size/tick/fps, verify respawn not in place and race continues.

---

## 13. File integration map

| Area / file | Change |
|---|---|
| `src/shared/vehicle-specs.ts` (new) | Vehicle registry, paints, physics/durability/camera/HUD/audio/model data |
| `src/shared/damage-rules.ts` (new) | Impact formula, stages, leak/wear, constants (client + Worker) |
| `src/shared/road-profile.ts` (new) | Road profiles, lane centers, paint/barrier/bridge sections |
| `src/shared/lanes.ts` (new) | Lane state, safe margins, clearance, lane-change/recovery helpers |
| `src/shared/collision.ts` (new) | Circle/capsule/OBB math, SAT, swept TOI, depenetration |
| `src/shared/circuit-path.ts` (new) | Horizon Ring centerline, gates, grid, progress/pose queries |
| `src/shared/race-rules.ts` (new) | Sector/lap/standings/finish/respawn pose selection |
| `src/shared/protocol.ts` (new, W20) | Message types, snapshots, validation constants |
| `src/core/types.ts` | Additive: collider shapes/kinds/ranges, `ImpactKind`, `CarTelemetry` (vehicleId, hp, maxHp, wrecked, stage), `GameSettings` camera fields, `MenuCallbacks`, `Mode`/`worldKind`, `ImpactEvent` |
| `src/vehicle/car.ts` | Spec-driven physics/geometry/limits; two-circle body vs statics; swept/adaptive solver; vertical range; reset depenetration/no-repair; HP/stages/leak/wreck lockout; structured impact events; steering/wheel accessors; remote-control support |
| `src/vehicle/damage.ts` (new) | Runtime HP/stage/leak/wear wrapper around shared rules; wrecked lock |
| `src/vehicle/traffic.ts` | Correct lane side; shared lane-state controller; remove freeform bias; clearance/blind-spot lane changes; recovery; no U-turn flips; NPC-vs-static; SAT overlaps; persistent colliders |
| `src/vehicle/lane-ai.ts` (new, or shared `lanes.ts` runtime) | Lane-state stepping, clearance queries, recovery/recycle helpers |
| `src/vehicle/car-model.ts` | Keyed multi-model loader/cache, attach/detach/dispose, interior/Steer_Wheel/DriverEye, glass/roof visibility, damage visuals, fallback cockpit |
| `src/camera/chase.ts` | `setMode`/4 modes, driver-eye branch, per-spec anchors/FOV/near, reduced shake/kick, camera collider+terrain clearance |
| `src/world/roads.ts` | Profile-driven paint/median/curbs; exact trims/caps/end caps; junction topology/aprons; multi-spline surface resolver; remove height hack; bridge section if needed |
| `src/world/terrain.ts` | Corridor carve/refinement, profile-driven surface classification, verge/skirt consistency |
| `src/world/props.ts` | Geometry-matched colliders (OBB rocks/buildings, trees, posts, plinths, bales, benches, border), capsule rails, visible boundary barrier + colliders, topology-driven openings/terminals, no drive-through props |
| `src/world/wildlife.ts` | Persistent deer collider, `kind:'animal'`, velocity, cooldown identity, boundary reconciliation |
| `src/game/endless.ts` | Correct rail capsules, pier/decoration colliders, teleport clamp/depenetration; lane controller/blind spot/recovery/recycle/SAT; streaming prefetch queue, dirty tiles, shared normals, skirt, bridge section alignment, anchor determinism |
| `src/game/sprint.ts` | Route metadata, exact gate interpolation, plane-crossing + lateral bound + sector order, profile pylons, explicit course id |
| `src/game/circuit.ts` (new) | Circuit world: ribbon/runoff/kerbs/barriers/gantry/grid/sectors/terrain/minimap data |
| `src/game/race-session.ts` (new) | Client race/time-trial state machine using shared race rules |
| `src/net/protocol.ts`, `src/net/room-client.ts`, `src/net/race-client.ts` (new) | WS connection/reconnect, input/state send, snapshot buffer/interpolation/reconciliation, remote car rendering, damage/respawn events |
| `worker/index.ts`, `worker/race-room.ts`, `worker/matchmaker.ts`, `worker/types.d.ts`, `worker/tsconfig.json` (new) | Worker routing, DO rooms/matchmaker, authoritative tick/validation/damage/respawn/results |
| `src/ui/hud.ts` | Spec-driven speedo, health/warnings, race HUD/lap/standings/countdown/wrong-way, profile/topology minimap, circuit map, cache invalidation |
| `src/ui/menus.ts`, `src/ui/ui.css` | Garage, game-over overlay, camera settings, multiplayer/lobby/join/results, title entries, mobile compaction |
| `src/ui/touch.ts` | Camera toast/cycle (4 modes), garage/lobby readiness if needed |
| `src/audio/engine-audio.ts` | Per-spec engine profile, damage layer, race countdown/finish cues |
| `src/core/engine.ts`, `src/fx/speed-wind.ts` | Per-spec speed FX normalization, driver-mode wind suppression |
| `src/save/save.ts` | Save v2 + v1 migration, vehicle/HP/name/room/camera fields, safe wrecked-save rules |
| `src/main.ts` | `worldKind` router + `leaveAllModes`, garage/game-over/circuit/multiplayer wiring, frame order, reset semantics, QA hooks, net feature flag |
| `wrangler.jsonc`, `vite.config.ts`, `package.json` | Worker entry, DO bindings + SQLite migration, assets bindings/routing, WS dev proxy, `check:worker`, new QA scripts |
| `index.html`, `docs/*` | Meta copy, STATE/TASKS/QA/ARCHITECTURE/SWARM updates, handoffs, network-rule exception |

Existing exported signatures used by `main.ts` remain additive until the
orchestrator migrates wiring. QA scripts update in the same wave as the
behavior they assert.

---

## 14. Swarmed delivery plan (waves W12–W23)

Two releases, each wave on a feature branch (off `main` or a stacked
feature branch), merged only after approval. Orchestrator owns
`src/main.ts`, `src/core/types.ts`, `src/shared/*`, `package.json`,
`wrangler.jsonc`, `vite.config.ts`, `docs/*` and QA scripts. Agents own their
files exclusively per wave; files touched in multiple waves are sequenced.

### v0.6.0 — single-player foundation (W12–W18)

| Wave | Lanes / exclusive files | Deliverable | Depends | Exit criteria |
|---|---|---|---|---|
| **W12** | Orchestrator: `src/shared/*` (vehicle-specs, damage-rules, road-profile, lanes, collision, circuit-path, race-rules), `src/core/types.ts` additive contracts, `docs/ARCHITECTURE.md` shared-module notes | Frozen pure contracts for all v0.6.0 waves + model/node contract documented | — | `npm run check` green; shared modules import-free of three/DOM; contract review by orchestrator; no runtime behavior change yet |
| **W13** | Vehicle agent: `src/vehicle/specs.ts`, `src/vehicle/car.ts`, `src/vehicle/car-model.ts`, `src/core/engine.ts`, `src/audio/engine-audio.ts` · Model agent: `tools/blender/*`, `public/models/*.glb` (4 exteriors) · Interface agent: `src/ui/hud.ts`, `src/ui/menus.ts`, `src/ui/ui.css` · Orchestrator: `src/main.ts`, `src/save/save.ts`, QA updates | **Vehicles, caps, garage**: 4 driveable vehicles, GT default retuned, dynamic HUD/audio/wind, garage/paint selection, save/settings v2, exterior GLBs, fallback | W12 | Every vehicle selectable and drives with distinct cap/handling/mass/HP; model bounds match spec footprint; save/continue persists vehicle+settings; `qa:handling`, `qa:aaa`, `qa:crash`, `qa:endless`, `qa:mobile`, `qa:smoke`, `qa:visual` retuned and green; new `qa:garage` green; check/build/deploy/live QA |
| **W14** | Vehicle agent: `src/vehicle/damage.ts`, `src/vehicle/car.ts` (impact events, HP, stages, leak, lockout, reset), `src/audio/engine-audio.ts` · Interface agent: `src/ui/hud.ts`, `src/ui/menus.ts`, `src/ui/ui.css` · Orchestrator: `src/main.ts` (game-over state, reset), `src/save/save.ts` (HP rules), `scripts/qa-damage.mjs` | **Damage 2.0 + wear + Game Over**: shared formula, stages, critical leak + damaged-only wear, wrecked lockout, game-over overlay/restart, staged visuals, HUD/audio | W13 | `qa:damage` proves monotonic speed/direction/mass/kind damage, stage effects, leak → 0 → game over, restart, R cannot repair/escape, save/continue health rules; existing `qa:crash`/`qa:endless`/`qa:handling` pass; check/build/deploy/live |
| **W15** | Model agent: `tools/blender/*` interiors + `public/models/*.glb` (interior nodes), `src/vehicle/car-model.ts` (interior/steering/eye/visibility/dispose) · Camera agent: `src/camera/chase.ts`, `src/fx/speed-wind.ts`, `src/ui/touch.ts` · Interface agent: `src/ui/menus.ts` camera settings, `src/ui/ui.css` · Orchestrator: `src/main.ts`, `qa:pov` + `qa:smoke`/`qa:visual` updates | **Driver-eye POV**: 4th camera mode `DRIVER`, interiors + animated steering wheel + DriverEye for all 4 vehicles, fallback cockpit, reduced shake/FOV/wind, camera selector, mobile camera button/toast | W13 (interiors can start in parallel with W13 once W12 contract frozen) | `qa:pov` cycles 4 modes, camera inside car bounds in driver, wheel rotation tracks steer, screenshots per vehicle, mobile button works; `qa:smoke`/`qa:visual` updated; no clipping; check/build/deploy/live |
| **W16** | Traffic agent: `src/vehicle/traffic.ts`, `src/vehicle/lane-ai.ts` · World agent: `src/game/endless.ts` (traffic/lane/recycle/SAT sections) · Orchestrator: `scripts/qa-lanes.mjs`, QA updates | **Lane discipline**: fix static opposing-lane side bug, shared lane state machine, safe margins, blind-spot-aware lane changes, yaw along path, contact recovery, occupancy-safe recycle, no U-turn flips, SAT overlaps | W12 | `qa:lanes` green (opposite sides, lane centers, no blind-spot changes, no crab, recovery, recycle occupancy, U-turn/connector continuity, overlaps 0 over soak); fleet counts preserved; `qa:aaa`/`qa:endless` traffic checks pass; deploy/live |
| **W17** | Vehicle agent: `src/vehicle/car.ts` solver (two-circle static, swept/adaptive, vertical range, convergence, reset depenetration, boundary normals) · World agent: `src/world/props.ts`, `src/game/endless.ts` (rails/piers/decor colliders/teleport clamp), `src/world/wildlife.ts`, `src/world/roads.ts` (curb/collider hooks if needed) · Traffic agent: `src/vehicle/traffic.ts` (NPC-vs-static, SAT) · Camera agent: `src/camera/chase.ts` boom clearance · Orchestrator: `src/main.ts` frame order/moving collider sync, `qa:solid`, update `qa:crash`/`qa:aaa`/`qa:endless` | **Solidity, borders, anti-phasing**: schema v2 + shape-aware broadphase, geometry-matched colliders for all objects, thin capsule rails, visible world boundary barrier, swept/adaptive player vs statics/moving NPCs, two-circle body everywhere, NPC/deer solidity, camera clearance | W13, W15, W16 | `qa:solid` green (body-accurate penetration ≤0.05 m, rail gaps 0.02–0.12 m, boundary mesh/normal, 300/400 km/h sweep, moving-collider ordering, NPC soak, deer cooldown, camera clearance, drive-through regressions); existing QA green; check/build/deploy/live |
| **W18** | World agent: `src/world/roads.ts`, `src/world/terrain.ts`, `src/world/props.ts` (topology openings/terminals), `src/game/endless.ts` (streaming/normals/tiles/skirt/bridge/anchor), `src/game/sprint.ts` · Interface agent: `src/ui/hud.ts` minimap/cache · Orchestrator: `qa:roads`, update `qa:aaa`/`qa:endless`/`qa:sprint`, docs lane text | **Roads, junctions, highway, streaming**: RoadProfile + JunctionTopology, exact trims/aprons/caps, multi-spline surface resolver, median/paint, terrain carve/surface, topology openings, budgeted streaming/dirty tiles/seam normals/skirt, plane-crossing sprint gates, profile minimap | W12, W16, W17 | `qa:roads` green (junction overlap/clearance/height error, opening alignment, streaming frame time/zero stale, shoulder/bridge gaps, sprint wrong-way/opposite-lane/bounds, minimap/profile); existing QA green; deploy/live |
### v0.7.0 — Horizon Ring circuit, Time Trial & performance (W19, W19b)

| Wave | Lanes / exclusive files | Deliverable | Depends | Exit criteria |
|---|---|---|---|---|
| **W19** | World agent: `src/game/circuit.ts`, `src/game/race-session.ts` · Interface agent: `src/ui/hud.ts` race HUD/circuit map, `src/ui/menus.ts` Time Trial entry, `src/ui/ui.css` · Orchestrator: `src/main.ts` worldKind circuit/Time Trial/best-lap key/hooks, `qa:circuit` + QA updates | **Horizon Ring circuit + solo Time Trial**: circuit world, barriers/gantry/grid/sectors/minimap, shared race rules, Time Trial mode with countdown/laps/best lap/game over/restart/exit | W13, W14, W17, W18 | `qa:circuit` green (closed loop, barriers solid, sector/lap order, shortcut rejection, timing/best persistence, game over/restart, exit restores static world, minimap/HUD, frame budget) |
| **W19b** | Orchestrator/Interface: `src/ui/menus.ts`, `src/ui/ui.css`, `src/main.ts` (showroom preview scene/camera, garage hooks), `src/vehicle/car-model.ts` (model cache/material reuse/preview instance), `src/core/engine.ts` (render audit), `scripts/qa-garage.mjs` | **Garage live vehicle preview + rendering/performance pass** (user request 2026-12-26): live 3D preview updates on every vehicle/paint change from title and pause, showroom layout not hiding the car, pause preview of pending selection without mutating the run; shared materials/env, program pre-warm, model cache, renderer.info + frame-time budgets; overall gameplay performance must not regress | W19 | `qa:garage` green incl. preview swaps from title + pause + mobile fit + renderer.info/frame-time budgets; full local + live QA matrix; release v0.7.0 after review/approval/tag/deploy/live verify |

### v0.8.0 — live multiplayer race (W20–W23)

| Wave | Lanes / exclusive files | Deliverable | Depends | Exit criteria |
|---|---|---|---|---|
| **W20** | Backend agent: `worker/index.ts`, `worker/race-room.ts`, `worker/matchmaker.ts`, `worker/types.d.ts`, `worker/tsconfig.json` · Net agent: `src/shared/protocol.ts`, `src/net/protocol.ts`, `src/net/room-client.ts` · Orchestrator: `wrangler.jsonc`, `vite.config.ts`, `package.json`, `qa:race` bootstrap, feature flag off | **Worker + room skeleton**: DO bindings/migration, `/ws` routing, room/matchmaker, connect/reconnect, protocol, local dev proxy/wrangler dev, raw WS room join/roster/snapshot/ping | DO eligibility confirmed; W19 | `npm run check:worker` green; two raw WS clients join same room code, get `welcome`/roster/snapshots/pong; static assets/QA still pass via Worker/assets routing; no UI exposure yet |
| **W21** | Net agent: `src/net/room-client.ts`, `src/net/race-client.ts` · Backend agent: `worker/race-room.ts` lobby/countdown/sync · Interface agent: `src/ui/menus.ts` multiplayer/lobby views, `src/ui/hud.ts` race HUD, `src/ui/ui.css` · Orchestrator: `src/main.ts` multiplayer wiring, QA | **Lobby + race sync**: quick/create/join by code, vehicle/paint/ready/laps, countdown lock, input/state streaming, snapshot interpolation/reconciliation, remote car rendering (exterior-only, per-player vehicle/paint), race HUD/standings/wrong-way | W20, W19 | `qa:race` with 2–4 clients: create/join/quick, roster/ready, countdown locks until GO, replicated movement smooth under throttled network, vehicle/paint match, no console errors; deploy/live? (feature-flagged until W22 release) |
| **W22** | Backend agent: `worker/race-room.ts` validation/damage/respawn/results · Vehicle agent: `src/shared/damage-rules.ts` read-only use, client respawn/ghost integration · Net agent: `src/net/race-client.ts` damage/respawn events · Interface agent: `src/ui/menus.ts` results/respawn overlay · Orchestrator: `src/main.ts`, `qa:respawn`, `qa:race` extension | **Race rules, contact damage, upstream respawn, results**: server authority for caps/corridor/sectors/laps/finish; contact-damage arbitration; wreck → 1.6 s beat → ~14 m upstream respawn (sector-clamped, free lane, 60% HP, 1.5 s invuln/ghost); reconnect grace, host migration, rematch/results | W21, W14 | `qa:race` covers car-car/wall damage, wreck/respawn (not in place, race continues), finish order/results/rematch, host leave/migration, reconnect within grace, room full/bad code; `qa:respawn` green; deploy/live |
| **W23** | All agents: mobile lobby/race polish, audio cues, anti-cheat sanity, perf/soak; orchestrator: docs/handoffs/tag/deploy/live verify | **Polish, mobile, 8-client soak, release v0.8.0**: mobile layouts, audio countdown/finish, 8-client local soak, bandwidth/tick/fps measurements, docs | W22 | Full QA matrix (single-player + mobile + race), 8-client local soak at 60 fps client-side, snapshot size/tick/fps recorded, live deploy with DO, live `qa:race` against production, annotated `v0.8.0`, docs/handoffs |

Dependencies: W12 blocks all. W14/W15/W16 can proceed in parallel after
W12/W13 as files allow; W17 must land before circuit (barriers/solidity) and
after W16 (traffic collisions); W18 after W16/W17 for `endless.ts`/`props.ts`.
Release train (2026-12-26): W18 completes **v0.6.0**; W19 then W19b (garage
live preview + rendering/performance pass) complete **v0.7.0**; W20 needs DO
eligibility and W21–W23 stack on W20/W19 to complete **v0.8.0**. Each
release is tagged, deployed and live-verified independently after approval.

---

## 15. QA and release strategy

Every wave: `npm run check` (+ `npm run check:worker` from W20), `npm run
build`, full local QA matrix, deploy to Cloudflare, live verification
(`node scripts/qa-aaa.mjs https://horizon-drive.wert-coder.workers.dev/`
plus the relevant new/changed scripts), annotated tag at releases, feature
branch committed and reported before merge. No raw captures/PII in commits.

### Existing scripts — required updates (from QA audit)

| Script | Current assumptions | Required change |
|---|---|---|
| `scripts/qa-handling.mjs` (9 checks) | 180 km/h probe waits `speedKph >= 178`; 0–100 < 4.7 s; 100–0 < 2.4 s; fixed steering/drift thresholds; `damage < 0.001` on pure driving; highway arc | Probe target per spec/default GT (e.g. `spec.topSpeed − 10`); re-baseline accel/brake/steer/drift per spec; keep `damage < 0.001` (no healthy-tarmac wear); keep `setTrafficEnabled(false)`; highway arc still valid |
| `scripts/qa-crash.mjs` (11 checks) | Paint graze `damage === 0`; hold windows; coupe footprint | Keep `damage` fraction (`0` fresh, deltas for damage); use default GT footprint; add/new body-accurate & moving-collider probes (or in `qa-solid`); hold windows preserved |
| `scripts/qa-endless.mjs` (18 checks) | Damage `=== 0` / `< 0.1` / delta `> 0.004`; fleet 40; chunks 8; tiles 25; `queuedTiles 0`; railColliders 1–1600; `R` reset lateral ~1.58 & s within 6; `maxLat < 12`; world `'static'`; `.hd-map.is-endless`; pause/save/continue | Damage thresholds stay fraction-based; fleet/chunk/tile counts preserved; R preserves HP but still repositions; replace `maxLat < 12` with body-to-rail gap assertion (0.02–0.12 m); tile/streaming checks updated for budgeted queue (settled state zero stale); world wait updated for `'circuit'` if exposed |
| `scripts/qa-aaa.mjs` (19 checks) | Traffic 96/GLB/visible/routes ≥ 8/overlaps 0; valley points ≥ 8; roads ≥ 10; highway width 20; wildlife counts; `roadwayBlockers === 0`; sprint gateCount 10; title actions ≥ 4; `/models/car.glb` > 500 kB | Preserve counts/geometry/blockers (stricter internals via `qa-solid`/`qa-roads`); crash test uses default GT; add new model 200 checks; title actions still ≥ 4 and fit; sprint gate count if changed |
| `scripts/qa-mobile.mjs` (20 checks) | Title actions all inside 844×390 (≥ 4); 9 touch buttons no overlap, ≥ 38 px, speedo clearance; real GAS/LEFT/DRIFT/HORN/pause/resume; pause copy | Update for new Garage/Multiplayer/Time Trial entries (sub-views or compact rows so fit holds); garage/lobby/race mobile fit checks (extend or in new scripts); keep hit-test invariants |
| `scripts/qa-smoke.mjs` | `KeyC` ×3 assumes 3-mode cycle; Escape pause/resume/quit/reload/continue save flow | Update camera cycle to 4 modes (`KeyC` ×4 returns to chase) or use `__HD__.setCameraMode`; keep save flow and ensure game-over doesn't break it |
| `scripts/qa-visual.mjs` | `KeyC` screenshots chase → far → hood → chase | Update cycle + add driver POV, garage, damage stages, circuit shots; visual review |
| `scripts/qa-sprint.mjs` | `GATE_COUNT = 10`, gate teleports, best time persistence `horizon-drive.sprint.v1` | Update teleports/hooks if route metadata/plane gates change; keep 10 gates or update count + docs; best time key preserved |
| `scripts/qa-preview.mjs` (21 checks) | `/` meta/OG/Twitter/JSON-LD, `/og.jpg` 200 1200×630; `/models/car.glb` reachable | Update meta copy for new modes/vehicles; verify Worker/assets routing keeps `/`, `/og.jpg`, `/models/*`, `/assets/*` unchanged |

### New scripts

| Script | Coverage |
|---|---|
| `qa:garage` | 4 vehicles distinct caps/mass/HP/paint, select/persist/reload, fallback model, mobile garage fit, W19b live preview (title + pause, every vehicle/paint swap), showroom visibility/frame-time/renderer.info budgets |
| `qa:lanes` | Opposing lane sides, lane centers/safe margins, blind-spot-free lane changes, no crab, contact recovery, recycle occupancy, U-turn/connector continuity, SAT overlaps 0 |
| `qa:solid` | Body-accurate penetration ≤0.05 m, rail gaps 0.02–0.12 m, boundary mesh/normal, drive-through regressions (hay/bench/billboard/plinth/delineator/pier), 300/400 km/h sweep across dt, moving-collider ordering, NPC static/rail soak, deer cooldown, camera clearance, substep budget, true SAT roadway blockers |
| `qa:roads` | Junction trim overlap/clearance/height error, topology openings, streaming frame budget/stale tiles/normals/skirt, shoulder/bridge gaps, sprint gate direction/lateral, minimap profile/cache |
| `qa:damage` | Formula monotonicity speed/direction/mass/kind, stages, critical leak to 0 → game over, restart, R no repair, save rules, no healthy-tarmac wear |
| `qa:pov` | 4 modes cycle/toggle, driver camera inside bounds, steering wheel rotation, glass/roof occlusion, desktops/phone screenshots, telescope/boom clipping |
| `qa:circuit` | Closed loop, barrier solidity, sector/lap order, shortcut rejection, timing/best persistence, game over/restart, exit to static, minimap/HUD, frame budget |
| `qa:respawn` | MP respawn ~14 m upstream, sector clamp, free pose, heading tangent, 60% HP, invuln/ghost, race continues, count; SP Time Trial wreck = game over |
| `qa:race` | `wrangler dev --local` or deployed URL; 2–4 isolated contexts: create/join/quick, lobby/ready/laps, countdown lock, movement replication under throttled network, contact damage, wreck/respawn, finish/results/rematch, host migration, reconnect grace, room full/invalid code, mobile lobby/race smoke, zero console errors, bandwidth/tick/fps metrics |

### Definition of done per wave
- Feature visible/audible in the game, not just type-correct.
- `npm run check` (+ `check:worker` from W20), `npm run build`, relevant
  local QA + full matrix green; live deploy verified for user-visible waves.
- Handoff in `docs/handoffs/`; `docs/STATE.md`, `docs/TASKS.md`,
  `docs/QA.md`, `docs/ARCHITECTURE.md`/`docs/SWARM.md` updated as applicable.
- Branch committed and reported; `main` untouched until explicit approval.

### Performance budgets
- 60 fps at 1080p high quality; 8-car race adds ≤ 8 detailed cars + interior
  (local player only) + circuit geometry, no traffic/wildlife.
- Snapshot bandwidth target ≤ 14 KB/s down / ≤ 4 KB/s up per client at 8
  players; server 30 Hz tick, 20 Hz broadcast; room CPU well under DO limits.
- Streaming job budget ~1–3 ms/frame; collider broadphase O(1) cell lookup;
  hot paths allocation-free.
- Model assets: each vehicle GLB ≤ ~1.5 MB target; total reasonable for web.

---

## 16. Risks and mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| Cloudflare DO unavailable/limited | Blocks live MP | Verify before W20; SQLite DO if eligible; fallback v0.7.0 + async ghosts/time trial; keep MP feature-flagged |
| Netcode edge cases (ghost hits, teleporting, disputed damage, respawn overlap) | Bad race feel | Server-authoritative progression/HP/respawn; shared deterministic rules; contact cooldown + distance/closing checks + snapshot overlap fallback; 2–4 client throttled `qa:race`; upstream respawn occupancy checks |
| Vehicle/interior Blender effort | Slips W13/W15 | Parameterized builder + shared parts; exteriors first, interiors second; procedural fallback cockpit; QA visual per model |
| Damage balance too punishing/trivial | Core feel | Central constants + `qa:damage` brackets (15/50/100 km/h); DOT only when damaged; tune via scripted matrix |
| Lane/solidity/roads refactor regressions | Traffic counts, handling QA, frame time | Wave sequencing with exclusive ownership; preserve QA hooks/counts; new oracles; soak tests; profile/surface resolver with height/triangle checks |
| Swept collision performance | Frame drops with many colliders | Shape-aware broadphase, chunk arrays, reuse scratch, bounded substeps, per-frame break-even profiled in QA |
| Driver POV clipping/nausea | Unplayable view | Dedicated near plane/interior/glass handling, reduced shake/FOV/wind, fallback cockpit, desktop+phone visual QA |
| Mobile title/lobby overflow | Mobile regression | Sub-views/compaction, re-run `qa:mobile` per wave, touch invariants |
| Worker + assets routing breaks single-player | Live outage | `/ws` + `/api/*` worker-first only, assets fallback; run preview/static QA after wrangler changes; deploy with rollback via version |
| Scope creep (open-world MP, accounts, chat) | Never ships | Freeze v1 scope to circuit race, name-only; revisit after v0.8.0 |

---

## 17. Docs and workflow

- This plan is the master reference; `docs/STATE.md` carries a "planned
  expansion (proposal)" pointer; `docs/TASKS.md` carries planned wave entries
  (`[ ]`, not started) with stable IDs W12–W23.
- After approval and during implementation: each wave updates
  `docs/STATE.md`, `docs/TASKS.md`, `docs/QA.md` (check counts/results),
  `docs/ARCHITECTURE.md` (shared modules, world router, frame order,
  collider schema, networking exception), `docs/SWARM.md` (ownership), and
  writes `docs/handoffs/<wave>.md`.
- Network rule exception: update `AGENTS.md`, `docs/ARCHITECTURE.md`, and
  `docs/SWARM.md` to permit the same-origin `/ws` multiplayer endpoint only;
  all single-player modes remain offline-capable; no third-party calls,
  CDNs or new npm runtime dependencies.
- Git workflow: plan on `plan/multiplayer-v2`; implementation on feature
  branches; `main` untouched until explicit approval; annotated tags
  `v0.6.0`, `v0.7.0`, `v0.8.0`; deploy + live-verify after each user-visible wave;
  never commit `dist/`, `.wrangler/`, `.dev.vars`, raw logs/captures, or
  device/personal data.
- Release train (decided 2026-12-26; checklist in `docs/RELEASES.md`,
  history in `CHANGELOG.md`): **v0.6.0** = W12–W18 (single-player
  foundation: vehicles, damage, POV, lanes, solidity, roads/junctions/
  streaming/sprint/minimap); **v0.7.0** = W19 + W19b (Horizon Ring circuit +
  solo Time Trial, garage live preview, rendering/perf pass); **v0.8.0** =
  W20–W23 (live multiplayer, DO gate). Each release is prepared on its own
  feature branch with a single release-prep commit bumping
  `package.json` version and finalizing `CHANGELOG.md` + `docs/STATE.md` +
  `docs/TASKS.md` + `docs/QA.md` + handoff; only after explicit approval is
  the branch merged to `main`, annotated-tagged, deployed and live-verified.
  Never mix release-prep version bumps or changelog edits into feature
  waves.

---

## 18. Open decisions (recommended defaults in bold)

1. **Durable Objects approval** — OK to add a same-origin Cloudflare Worker +
   Durable Object WebSocket backend for race rooms (small deliberate
   exception to "no runtime network calls")? **Yes; verify DO eligibility
   before W20.** If no, v0.7.0 is the final single-player release
   (async ghosts/time trial only; no live multiplayer).
2. **Roster and caps** — confirm `hatch` 145/160 km/h (1050 kg, 90 HP), `gt`
   175/195 (1280 kg, 100 HP), `muscle` 205/225 (1560 kg, 120 HP), `trail`
   125/140 (1900 kg, 150 HP), boost +15–25 km/h. **Recommended as drafted;
   tune via QA.** Want different count/theme or lower global max (e.g. 180)?
3. **Damage tuning and SP wreck** — brackets (15 km/h tap ~3–5 HP, 50 km/h
   ~20–28 HP, 100 km/h ~65–80 HP), critical leak −1.5 HP/s while moving,
   damaged-only wear, SP wreck = Game Over with Restart/Title, R never
   repairs. **Recommended as written.**
4. **MP wreck/respawn** — ~14 m upstream respawn, sector-start clamp, free
   lane, 60% HP, 50% boost, 1.5 s invuln/ghost, 1.6 s wreck beat, no DNF on
   wreck, respawn count tracked. **Recommended; tune constants via
   `qa:respawn`.**
5. **Multiplayer scope** — circuit race only, 2–8 players, 2–5 laps, quick +
   private code rooms, name-only identity, no accounts/chat/leaderboards in
   v1. **Recommended yes.**
6. **Curbs / low foliage** — curbs rideable/visual-only with surface effect;
   grass/flowers/shrubs non-solid foliage exceptions; everything else solid.
   **Recommended yes** (all visible hard props/rails/buildings/rocks/benches/
   bales/plinths/posts/piers solid).
7. **World boundary** — visible barrier ring (rock/cliff wall + guardrail)
   at playable edge ±1900–1950 with matching colliders instead of invisible
   clamp. **Recommended yes.**
8. **Circuit reuse in single-player** — ship TIME TRIAL on `Horizon Ring` in
   v0.7.0 before multiplayer exists. **Recommended yes.**
9. **Asset budget** — Blender work for 3 new exterior models + interiors/
   steering wheel/eye anchors for all 4 vehicles. **Recommended yes**
   (required for different driveable vehicles + driver-eye POV).
10. **Sequencing** — ship/approve v0.6.0 (W12–W18) first, then v0.7.0
    (W19 circuit + W19b garage preview/perf), then v0.8.0 multiplayer.
    **Decided 2026-12-26** — one verifiable checkpoint per release; W18 is
    not held back by circuit or backend work.

---

## 19. First step after approval

Start **W12** on a feature branch from `main` (suggested
`feat/v0.6-foundation`): write the pure `src/shared/*` contracts
(vehicle specs, damage rules, road profile, lanes, collision, circuit path,
race rules), additive `src/core/types.ts` changes, and update
`docs/ARCHITECTURE.md` shared-module notes. In parallel, verify Cloudflare
Durable Objects eligibility (W20 gate). Then launch W13–W16 workstreams
within their exclusive file ownership. No changes to `main` until the branch
is reviewed and approved per repository workflow.
