# Road Character and Air-Time Overhaul — future milestone plan

> **v0.9 compatibility note (2026-12-29):** the Endless Highway now also
> hosts a traffic-free multiplayer sprint (3/5 km on the canonical shared
> `src/shared/endless-path.ts`). The sprint must stay flat like the Ring:
> gate vertical Endless features off in multiplayer (or version the shared
> path) without changing protocol/race rules. See
> `docs/plans/v0.9-mp-tracks-collisions-ui.md` §5.

Status: **planned 2026-12-27 from the user's request** ("make some roads like
where the car can get some air time yk rn its too bland and plane and simple
roads so fix that we need nore interesting and all; plan everything proper
ok"). Planning only: no game code changed. Branch: `docs/surroundings-overhaul`
(planning branch, from `main` at `bdf3034`). Deliverables: this plan plus the
matching entries in `docs/PLAN.md` (PLAN M8), `docs/TASKS.md` (`RC-*`),
`docs/STATE.md`, `docs/ARCHITECTURE.md` and `docs/QA.md`.

Goal: make the roads themselves exciting to drive — crests, dips, tabletop
jumps, whoops and grade rhythm that give real air time at speed — without
breaking the car's handling feel, collision safety, traffic, saves,
multiplayer fairness or performance budgets.

Hard constraints:

- No new npm dependencies; procedural geometry only (merged/painted meshes,
  no new textures, no new shader programs if avoidable).
- **Vertical character only.** Horizontal splines, road widths, profiles,
  lane centres, lane paint, junction topology, landmarks, colliders of
  existing objects and the minimap topology stay as they are. No road is
  rerouted.
- Jumps are **geometry-driven** — no hidden velocity boosts, launch scripts
  or artificial pops. The car leaves the ground because the road falls away
  faster than gravity and the suspension can follow.
- Every jump is optional to progression and safe at any speed: below the
  launch speed the car simply drives over it; landing zones are straight,
  flat, wide and barrier-protected for the fastest vehicle at boost speed.
- Deterministic: Free Roam features are authored constants; Endless features
  are a pure function of arc length `s` from the fixed seed, so saves,
  resume, replays and QA always see the same road.
- All existing QA selectors/aria/`data-*` and `qa:*` invariants keep working;
  where an old invariant literally asserted "elevation unchanged" it is
  re-baselined **once** in the RC phase that introduces vertical features and
  replaced with a stricter invariant (horizontal geometry byte-identical,
  vertical profile hash matched against the approved feature catalog, Ring
  unchanged).

## 0. Relationship to the other plans (important scope boundary)

- **Surroundings Overhaul (M6)** explicitly freezes roads: *no change to
  spline control points, elevation, width, profiles, lane math, paint,
  guardrails or junction topology*. That freeze stays true **for M6** — the
  environment milestone changes dressing and traffic mix only. This plan
  (M8) is the dedicated milestone that owns vertical road character.
  - Recommended order: **fleet realism → v0.8.0 → M8 core (RC-01…RC-03) →
    M6 Phase 1**. That way M6's "roads unchanged" baseline is captured
    *after* the road shape is final and M6's chunk/cell builders never have
    to be re-based onto raised roads.
  - If M6 Phase 1 merges first, RC simply rebases: M6 builders must sample
    the road surface `y` (they already should) rather than assume flat
    ground; nothing in M6's contract changes.
  - M6's terrain palette, props and colliders must sit on the road/terrain
    surface produced here; no M6 change alters the features.
- **HUD/UI/UX Overhaul (M7)**: the air-time result is shown through the
  shared `ToastRail`/alert banner once M7 Phase 2/5 lands; before that it
  uses the existing toast host. No new permanent HUD panel.
- **Mobile controls and maps (M9)**: jumping needs no new touch controls.
  Camera/pause stay top-right; the air-time readout never sits under the
  thumb clusters.
- **Performance Optimization (M10)**: new geometry (embankments, chevrons,
  signs) counts against the same per-mode draw call/triangle budgets; the
  feature evaluator is a handful of arithmetic ops per sample, called only
  when road/terrain samples are built or queried (never per frame allocation).
- **Rendering & Visuals Overhaul (M11)**: M8 owns road feature geometry,
  embankments, chevrons and signs; M11 supplies procedural instance and
  material descriptors for those visuals (procedural instancing + PBR
  textures) without altering feature envelopes, colliders, lift or Ring.
  M8's chunk-merged dressing stays deterministic and is emitted through the
  M11 material/instance registries once RV-01/RV-02 land.
- **W22 multiplayer**: Horizon Ring (the only multiplayer world) stays flat,
  so `worker/*`, `src/net/*`, `src/shared/race-rules.ts` and protocol are
  untouched.

---

## 1. What the car already does (audited 2026-12-27, W22 worktree)

The plan builds on the current code rather than replacing the car model:

- `src/vehicle/car.ts` vertical model: `GRAVITY = 9.81`, `SPRING_K = 75`,
  `SPRING_DAMP = 15.5`, `MIN_CLEARANCE = 0.32`, static sag `GRAVITY / 75 ≈
  0.131 m`. `sampleWheels()` samples `world.heightAt` under the four wheels
  and averages them; the spring/damper tracks `avgGround + rideHeight` with a
  ground-velocity feed-forward `groundVy = ΔavgGround / h` (clamped ±30 m/s)
  only while `pos.y <= targetY + 0.02`; the floor clamps to
  `max(avgGround, centerGround) + 0.32` and zeroes downward `vy`.
- `airborne` is today a single boolean: `pos.y - avgGround > rideHeight +
  0.18`. On "landing" only `vy *= 0.1` and `yawRate *= 0.72` change. There is
  no launch/landing event, no air-time measurement and no landing scrub or
  compression event.
- In the air: no drive/brake force, lateral grip skipped (lateral velocity
  decays 3%/s), small yaw authority (`yawRate += steer * 0.55 * h`, decay
  0.45/s), visual nose pitch follows `-atan2(vy, max(speed, 6)) * 0.45`
  clamped ±0.22 rad. Boost drain is **not** gated by `grounded` today
  (reviewed in RC-01).
- Chase camera already has vertical spring/damper with `vy` feed-forward,
  a `vy`-lag term, impact `shake()`, and clearance QA; POV body pitch comes
  from wheel heights / air pitch.
- Free Roam drive surface: `Terrain.heightAt()` blends base terrain toward
  `Roads.roadHeightNear()` — weight 1 out to `halfWidth + FLAT_VERGE (17 m)`
  and a smooth `BLEND_SHOULDER (10 m)` falloff beyond. A raised road
  therefore already raises the terrain/verge around it; the shoulder skirt
  is only 0.45 m deep, which is fine at grade but not for a 3–5 m crest.
- Free Roam `RoadSpline.samples[].point.y` comes from terrain + pinned
  control heights, then `limitClosedGrades` / `limitOpenGrades` enforce
  `maxGrade` per spline (highway 0.055; town 0.075; valley/connectors
  0.08–0.09; mountain 0.09). Sample spacing ≈ 3 m (`ROAD_STEP`); arc length
  is 3D (`distanceTo`), not planar.
- Endless Highway (`src/game/endless.ts`): 3 m `STEP`, analytic curvature
  `roadCurvature(s)`, rolling terrain `landHeight`, centreline integration
  limited by `MAX_GRADE = 0.055`, and the road surface is
  `sample.y + bridgeLift(s) + ROAD_LIFT`. `bridgeLift(s)` is a periodic
  viaduct (period 1600 m, phase 760 m, ramp 210 m, deck 260 m, span 680 m,
  height 13 m) applied consistently to ribbon, shoulders, rails, outer tile
  carve, collider posts and traffic. `stepCenter`/`canonicalSample(s)` are
  deterministic from `s = 0`.
- Horizon Sprint (`src/game/sprint.ts`) runs on the Free Roam `highway`
  spline: `SPRINT_COURSE_ID = 'highway-sprint'`, `startArc = 0`, 10 gates at
  `firstGateAhead + i * (spline.length / gateCount)`, capture corridor from
  the highway profile, pose `y` interpolated from spline samples. Any
  elevation added to the `highway` loop is automatically seen by Sprint.
- Horizon Ring Time Trial / multiplayer Ring (`src/game/circuit.ts`,
  `src/shared/circuit-path.ts`): flat track at
  `CIRCUIT_ASPHALT_ELEVATION = 0.06`.

### 1.1 Quick physics preview (indicative, to be validated in RC-01)

A 1-D preview of the current spring/damper constants over smooth crest
profiles shows the existing model already produces real air at speed:
rolling a 60 m hump (2 m high) gives no air at 108 km/h, ~0.6 s / ~28 m at
162 km/h and ~0.9 s / ~53 m at 216 km/h; an 80 m hump (3 m) gives ~0.75 s /
~34 m at 162 km/h and ~1.1 s / ~65 m at 216 km/h; a 153 m tabletop (5 m
high) gives ~1.8 s / ~107 m at 216 km/h, landing at ~11 m/s vertical.
Two findings from that preview drive RC-01:

1. The single `airborne` boolean **chatters** on long descents (it can flip
   on/off several times inside one "flight"), which would make HUD air time,
   landing FX and damage events wrong.
2. Landing damping is abrupt (`vy *= 0.1` after the floor clamp) and there is
   no speed scrub, compression cue, camera reaction or measurement.

---

## 2. Feature vocabulary (the road-character language)

All features are elevation deltas added to the base road height at arc
`s`, with a smooth envelope that starts and ends at Δ = 0 and Δ′ = 0
(quintic smootherstep), no horizontal change. `height`, `ramp`, `top` and
`down` are authored per feature; a feature's **footprint** is
`ramp + top + down`.

| Kind | Profile | Typical size | Speed effect (targets) | Where allowed |
|---|---|---|---|---|
| `roller` | Gentle hump/dip pair or single swell | +0.4–1.0 m, 70–120 m | Grade rhythm, weight transfer, no air | Highway, valley, connectors, Endless; town ≤ 0.5 m |
| `dip` | Smooth bowl (negative Δ) | −0.6 to −1.5 m, 40–70 m | Suspension compression, light steering feel; no air below ~200 km/h | Straights/sweepers only, never in a braking zone into a tight bend |
| `crest` | Convex hump | +1.5–4.0 m, 60–100 m (`ramp` + `down`) | Primary air maker: ground ≤ 110 km/h; 0.6–0.8 s at ~160 km/h; 0.9–1.25 s at ~215 km/h | Long straights and fast sweepers (`κ < 0.0022 /m` over feature + landing) |
| `tabletop` | Ramp + optional lip deck + landing downslope | height 2–5 m; ramp 30–45 m, top 0–10 m, down 55–100 m | Biggest air: 1.2–1.8 s / 75–110 m at 215 km/h; still drivable on the ground at low speed | Only on the straightest, widest sections (`κ < 0.0015 /m`), full landing zone required |
| `whoops` | 3–5 short crests | ±0.5–1.0 m, 14–22 m wavelength, 60–110 m footprint | Rhythmic suspension workout; small double hop at 180 km/h+ | Straights/sweepers, not near junctions or town |
| `grade` | Long-form rise/fall blending two areas | Δ ≤ 3 m over 200 m+ | Rhythm between features; obeys base `maxGrade` | Anywhere outside junctions (base road profile already does this) |

Authoring limits:

- **Peak approach grade** inside a feature ≤ 14% (≈ 8.0°); **landing
  downslope** ≤ 12%. The slowest vehicle must climb every ramp from a standstill
  at the ramp foot (acceptance check in `qa:airtime`).
- **Landing zone** = straight (`κ < 0.0022 /m`, heading change ≤ 8° across
  it), longitudinally flat (rejoined to base grade, |grade| ≤ base limit),
  clear of junction mouths, dips, other features, bridge spans and gates;
  length ≥ `maxAirDistance(topSpeed) × 1.4 + 25 m` (≈ 70–110 m for `crest`
  and 150–180 m for the largest `tabletop`).
- **Junction clearance**: no feature starts inside `±120 m` of a junction
  mouth / trim zone; junction blend heights stay exactly pinned.
- **Bridge clearance** (Endless): no feature inside the bridge span or
  within `80 m` before/after its ramp.
- **Landmark / town / traffic-stop clearance**: no feature in town streets,
  parking areas, landmark forecourts or traffic spawn/despawn zones.
- **Sightline**: from the start of the ramp the whole landing zone is inside
  the fog/visibility range for every environment/time of day (M6 fog bias
  must respect the existing minimum visibility, checked after M6 lands).
- **Barriers**: continuous guardrails on both sides of every feature; rail
  posts/height follow the lifted road surface; no gap at crests.
- **Warning dressing**: painted approach chevrons (two bands, ~80 m and
  ~30 m before the ramp, within the lane, merged decal geometry slightly
  above the asphalt with `polygonOffset`, non-solid, no profile/paint change)
  and a roadside chevron/jump sign on both shoulders outside the barrier
  (non-solid / collider only if reachable — it sits outside the rail). Same
  vertex-colour/shared material family, no new shader program.

Features that remain out of scope for M8: horizontal rerouting, new roads
(road topology stays 4 loops + 6 connectors, 12 junctions), banking/cross-
slope (it changes lateral surface resolution, rail skin, lane heights and
perf — revisit only if vertical character alone proves insufficient),
tunnels, loop-the-loops, water/ramp physics, destructible props.

---

## 3. Physics, landing and feedback (RC-01/RC-02)

Keep the spring/damper feel; add a proper vertical state machine and landing
response in `src/vehicle/car.ts`:

1. **States**: `grounded → launchPending → airborne → landing → grounded`.
   - Launch when the gap `pos.y - avgGround - rideHeight` stays above
     `LAUNCH_GAP (0.20 m)` for `LAUNCH_HOLD (0.04 s)` or immediately exceeds
     `LAUNCH_GAP_HARD (0.34 m)`; this removes boolean chatter while keeping
     small bumps grounded.
   - Land when the gap falls to `LAND_GAP (0.06 m)` or the floor clamp is
     reached; accumulate `airTime = t_land - t_launch` and
     `airDistance = ∫ horizontal speed dt`; count as a jump for HUD only if
     `airTime ≥ 0.25 s`; emit exactly one landing event.
   - `telemetry.airborne` keeps its current meaning (`state === 'airborne'`)
     so existing QA/HUD/FX keep working; add `airTime`, `lastAirTime`,
     `lastAirDistance`, `lastLandingVy`, `airState`.
2. **Launch tuning is geometry-first.** Do not add a launch impulse. If
   `LAUNCH_HOLD` makes some authored profiles too quiet at medium speed, tune
   the profile (height/ramp length/lip) rather than the car, and only then
   consider small suspension-feed-forward refinements (e.g., damping
   `groundVy` when the ground is accelerating downward). The target table in
   §2 is the acceptance spec; RC-01 records the real-integrator numbers.
3. **Air behaviour**: keep the small yaw authority; gate boost drain and
   regen on `grounded` so mid-air boost is free and predictable; no yaw
   damping beyond today's; body pitch visual uses the existing `vy` formula.
4. **Landing** (single event):
   - Vertical velocity damping continues (`vy *= 0.1`) plus a visual
     suspension compression: add a landing impulse to the existing body
     jolt/heave spring (`joltPitchVel`/`bodyHeave`) proportional to
     `min(-landingVy, 14)` so the car visibly settles; no new mesh or node.
   - **Speed scrub**: fractional loss along the horizontal velocity
     `scrub = clamp((-landingVy - 3.5) * 0.006, 0, 0.035)` (≤ 3.5% only on
     very hard landings; zero for soft landings below ~3.5 m/s vertical).
   - **Chip damage** (hard landings only): if `-landingVy > 14.5 m/s`, deduct
     `min(maxHp * 0.03, 4)` HP directly (no leak/wear flags, cannot wreck by
     itself — floor the result at 15% max HP). Normal jumps at any legal
     speed stay below this threshold, so clean landings never hurt; it only
     catches freak landings from off-road drops.
   - Wrecked/respawn/crash-hold states: landing FX suppressed while wrecked;
     respawn resets the vertical state machine exactly like `reset()`.
   - `groundInit` resets on teleport/respawn so `groundVy` never spikes.
5. **Camera** (`src/camera/chase.ts`):
   - Chase: keep the existing `vy` feed-forward; add a small landing thump
     via `shake(min(-landingVy / 14, 1) * 0.45)` scaled by
     `settings.cameraShake` (already honoured by `shakeScale`), no change in
     reduced motion/shake-off. On air > 0.5 s optionally widen FOV by up to
     4° (eased, off in reduced motion) — only if RC-04 review likes it.
   - POV/driver: confirm the horizon stays stable through crests and landing
     (body pitch already follows wheel heights / air pitch); no camera below
     ground or inside the car; `cameraClearance()` stays inside its QA floor.
6. **HUD / feedback**:
   - On landing with `airTime ≥ 0.35 s`, show one toast
     `AIR 0.84 S · 47 M` (existing toast host now; M7 `ToastRail` later).
     One DOM update per jump, never per frame.
   - Optional audio in RC-04 only if it reuses existing nodes: short landing
     thump scaled by impact and a quiet wind swell while airborne; must be
     silent when muted and in reduced-audio settings.
   - Debug/QA (`__HD__.snapshot()`): `car.airState`, `car.airTime`,
     `car.lastAirTime`, `car.lastAirDistance`, `car.lastLandingVy`; debug
     hooks `__HD__.airtimeDebug()` returns the active feature at the car's
     arc, its lift/grade and catalog hash (Free Roam) or the Endless feature
     deck window.

---

## 4. Where the features go (per mode)

| Mode | Road space | Features | Air time | Unchanged |
|---|---|---|---|---|
| **Free Roam** | 4 existing loops + 6 connectors, fixed horizontal layout | 4 jump-grade features + ~8–10 non-jump features (table below) | Crest/tabletop at speed as §2; low-speed drive-over | Horizontal splines, topology (4 loops, 6 connectors, 12 junctions), widths, profiles, lane paint, town streets, landmark footprints |
| **Endless Highway** | Deterministic seeded feature deck on arc `s` | Bridge + flat cycles carry 1 guaranteed jump-grade slot + 1 optional slot (whoops/dip/roller/crest), first feature ≥ 900 m | One jump per 1,600 m bridge cycle guaranteed; typical spacing 480–800 m | 3+3 lanes, width, `roadCurvature`, bridge geometry, lane AI, traffic counts/speeds, streaming slice |
| **Horizon Sprint** | Free Roam `highway` spline | Inherits highway crests/tabletops; QA guarantees one jump-grade feature launch + landing zone ≥ 45 m clear of every gate plane and between two gates | Jump mid-run, landing well before the next gate | Course id, 10 gates (derived from `length / 10`), corridor, capture, timers, arrows |
| **Horizon Ring TT + MP** | Closed circuit | **None — stays flat** at `CIRCUIT_ASPHALT_ELEVATION = 0.06` | None | Everything, including records, barriers, sectors and W22 race rules |
| **Multiplayer** | Ring + Endless Highway sprint | None | None | Protocol, netcode, worker, race rules; horizontal highway unchanged, MP sprint stays flat |

### 4.1 Free Roam authored catalog (indicative layout, exact arcs fixed in RC-02)

| Spline | Features | Notes |
|---|---|---|
| `highway` (width 20, 3+3 lanes) | 2 `tabletop` jumps (widest straights, e.g., north and south arcs), 1 `crest`, 1 `dip`, 1 `whoops` section, 1 `roller` | Both `tabletop`s also serve Sprint; landing zones 150–180 m |
| `connector-origin` (straight north leg) | 1 `tabletop` jump mid-straight, 1 `dip` + `roller` pair | The long `(0, 0) → (0, −1354)` leg; ≥ 150 m from both junction mouths |
| `mountain` (width 12) | 1 `crest`/`tabletop` on its straightest high segment, 2 `crest`s, 1 `whoops` | Switchbacks, junctions and landmark spots stay clear; ridges give height drama |
| `valley` (width 11) | 2 `whoops` sections, 1 `roller`, 1 `dip` | No big jump (narrow/twisty) |
| `town` + remaining connectors | None (or ≤ 0.5 m `roller` on a straight connector) | Town stays calm and safe |
| Total | **4 jump-grade** (highway ×2, connector-origin, mountain) + ~9 non-jump features | `qa:airtime` asserts counts, clearances and launch results |

Authored in a pure data module (shared contract) so QA can read the catalog
without three.js; the exact arcs are picked in RC-02 from curvature and
junction-clearance queries and then frozen (hashed) in QA.

### 4.2 Endless feature deck (pure function of `s`)

- `featureLift(s)` is a pure function added to `bridgeLift(s)` in every
  surface/ribbon/rail/tile/traffic height lookup. The bridge cycle keeps its
  exact geometry. Free window each 1,600 m cycle: `s ∈ [1440, 2360]` after
  the bridge span (phase 760 + span 680 = 1440); keep 80 m margins.
- **Slot A** at `1600·k + 1540 + jitterA` (jitter 0–60 m from hash(k)):
  always jump-grade — `crest` (~55%), `tabletop` (~25%, only if the
  computed landing zone satisfies straightness), `whoops` (~20% when the
  window is tight). **Slot B** at `1600·k + 1960 + jitterB` when the
  remaining window fits its footprint + 60 m gap: `whoops` (35%), `dip`
  (25%), `roller` (25%), `crest` (15%).
- Before the first bridge: one `roller` at ~`420 m` (slot 0 only, no jump),
  so the first 900 m stays gentle. Every feature footprint is validated
  against `roadCurvature` at build/QA time; a candidate that fails
  straightness/sightline rules falls back deterministically to `whoops`
  (which needs no long landing zone). A jump-grade feature is therefore
  guaranteed in every 1,600 m cycle from 1,520 m onward (checked over 0–15 km
  in `qa:airtime`).
- Traffic uses the same lift accessor so AI cars drive over crests; the
  collision solver's vertical span check (`overlapsVertical`) must let an
  airborne player clear a traffic car roof when the vertical gap exceeds
  the combined heights, and still collide normally on landing into one.
- Visual embankment: where `featureLift(s) > 0.35 m` add a merged earth-fill
  skirt from the shoulder outer edge down/outward to the existing terrain
  (slope ≤ ~32°), outer tiles conform as they do for bridges, and guardrails
  keep following the lifted shoulder. Skirts reuse chunk materials/vertex
  colours (no new programs).

---

## 5. Modules and contracts

| Module | Ownership | Change | Risk |
|---|---|---|---|
| `src/shared/road-character.ts` (new) | shared contract (pure) | Feature kinds, profiles/envelopes, authoring caps, catalog types, zone rules, deterministic hash/deck helper, `evaluateFeature`-style pure evaluator; no `three`/DOM | Low (pure, QA-tested) |
| `src/shared/road-catalog.ts` or inside above (new) | shared contract | Free Roam authored feature list + Endless slot constants/hash tables, catalog version/hash | Low |
| `src/world/roads.ts` | free roam roads | After grade limiting, add feature lift to sample `y` (pinned junction ends stay pinned); ensure `roadHeightNear`, ribbon, shoulders, rails, medians, curbs, trims and collider emission all read the lifted sample heights; extend shoulder skirt/embankment for raised features; add decal chevron + sign meshes (non-solid); expose `roadCharacterDebug` (catalog, lift/grade at arc, hashes) | Medium–High (many builders share sample heights; junction trims must stay exact) |
| `src/world/terrain.ts` | world | No height API change expected: `heightAt()` already follows `roadHeightNear` (17 m flat verge + 10 m blend). Verify mesh seams/embankments at raised features and `surfaceAt` classification | Low–Medium |
| `src/game/endless.ts` | endless | Add `featureLift(s)` beside `bridgeLift(s)` in ribbon, shoulder, rail, outer tile, collider and traffic lookups; build embankment skirts; decals/signs merged into chunk mesh; expose feature deck + lift in `getState()`/debug; streaming phases keep 2.5 ms slice | High (shared with every strip/tile builder) |
| `src/game/sprint.ts` | sprint | No rule change; verify gate planes/landing clearance after highway profile; bump best-time key/version (`highway-sprint-v2`) so old flat-course times are not compared against the new course | Low |
| `src/vehicle/car.ts` | vehicle | Vertical state machine (launch/land/air time), landing scrub + capped hard-landing chip damage, boost gating in air, body jolt/heave impulse, telemetry fields; no handling-spec changes | High (feel) |
| `src/camera/chase.ts` | camera | Landing kick via existing `shake()`, optional air FOV widen off in reduced motion; clearance checks | Low–Medium |
| `src/ui/hud.ts`, `src/ui/menus.ts`, `src/ui/ui.css` | UI | Air-time toast on landing (existing toast host; M7 ToastRail later); no permanent panel; helper text unchanged | Low (coordinate W22/M7 markup) |
| `src/core/types.ts`, `src/main.ts` | orchestrator | Snapshot/debug fields (`car.*` air telemetry, `airtimeDebug()`), settings passthrough if any, wire new modules; coordinates landing event between telemetry and toast | Medium |
| `src/save/save.ts` | systems | Sprint best-time key version only; positions reload from derived world height (no stored road state); existing saves valid | Low |
| `scripts/qa-airtime.mjs` (new), `package.json` `qa:airtime`; updates to `qa:roads`, `qa:solid`, `qa:handling`, `qa:crash`, `qa:sprint`, `qa:endless` only where a probe location or flat-road assertion must move | QA | New suite + one-time re-baselines documented in the same handoff | Medium |

No changes planned in `worker/*`, `src/net/*`, `src/shared/race-rules.ts`,
`src/shared/circuit-path.ts`, `src/game/circuit.ts`,
`src/world/traffic.ts` rules, or `src/shared/protocol.ts`.

---

## 6. Determinism, saves, records, fairness

- **Saves**: nothing new is stored. On load the car pose is re-derived from
  `world.heightAt()`; a save taken mid-air reloads grounded at the road
  height (acceptable, documented). Endless resume at any `s` sees the same
  `featureLift(s)` because it depends only on `s`.
- **Free Roam**: catalog is data in the repo; `qa:airtime` hashes the lifted
  profile per spline and asserts equality across reloads.
- **Sprint records**: course length grows slightly with 3D arc length, and
  gates re-space automatically (`length / 10`). The new course gets a new
  best-time key (`highway-sprint-v2`); old record stays in the save but is
  shown as `—` for the new course. No save-schema break (additive key).
- **Ring + multiplayer**: untouched (flat). No protocol or room changes.
- **Fairness**: no jump blocks progress; every feature is drivable at low
  speed on the ground; landing zones are protected by rails; nothing adds
  hidden acceleration; chip damage only above 14.5 m/s vertical landing.
- **Accessibility**: air-time toast is text (not colour-only); camera FOV
  punch/landing kick respect reduced-motion/camera-shake settings; no rapid
  blinking signage (static boards).

---

## 7. Performance budget

- Feature evaluation is O(1) arithmetic (≤ 2 active features per lookup),
  called during road sample/terrain queries and chunk builds, not per frame
  allocations. Endless `featureLift(s)` is branch-light and cached only where
  `bridgeLift` is already cached.
- New geometry: embankment skirts + decals + roadside signs are merged into
  the existing road/chunk meshes and reuse existing materials/vertex colours
  — target **0 new shader programs** and **≤ 8 additional draw calls** in
  Free Roam, **≤ 6** per Endless chunk window (within M10 caps).
- Triangle budget: embankments only around lifted features (≤ 3–4 k tris
  per feature window); Free Roam catalog adds ≤ 40 k triangles total
  (way below the 2.5 M cap).
- `qa:perf` (M10) budgets gate RC-03/RC-05; `qa:roads` streaming slice budget
  stays `budget + 3 ms`, `qa:endless` frame checks unchanged.

---

## 8. QA plan (`qa:airtime`, new; Node + Chromium like the other suites)

Pure-contract checks (Node, shared TS bundled in-memory via `esbuild` like
the W22 raw checks — or via a small browser eval on `__HD__.roadCharacter`):

1. Catalog validity: every feature footprint starts/ends at Δ = 0 and Δ′ = 0;
   peak grade ≤ caps; heights/lengths within kind limits; no overlaps;
   minimum spacing; junction ≥ 120 m; curvature/straightness rule holds over
   footprint + landing zone; landing-zone length ≥ 1.4 × predicted max air
   distance + 25 m; Ring catalog empty; catalog hash stable across loads.
2. Endless deck: `featureLift(s)` is pure (two loads identical); bridge
   windows untouched; first 900 m flat apart from the gentle roller; every
   1,600 m cycle from 1,520 m has a jump-grade slot; 0–15 km sweep for
   footprints, overlaps, landing-zone straightness and NaN-free values; slot
   fallback deterministic.
3. Sprint: `buildSprintCourse()` yields 10 gates; every gate plane ≥ 45 m
   from any feature launch/landing envelope; at least one jump-grade feature
   lies between gates; gate corridor/half-widths unchanged; best-time key
   versioned.

Browser checks (Chromium, preview server):

4. Road invariants: Free Roam horizontal sample `(x, z)` and widths/profiles
   identical to a recorded baseline; only `y` differs per catalog; junction
   mouth height matches ≤ tolerance; Ring name/poses/samples byte-identical
   to baseline; no static collider added on asphalt; guardrail continuity
   along every lifted feature (`qa:solid`-style sweep); terrain heightAt
   matches road height on pavement and blends smoothly outside.
5. Physics probes: for one representative feature of each jump grade and
   speed band (drive from a rolling start at ~80, ~160, ~215 km/h using
   `__HD__.teleport` + held throttle as needed, plus a boost run to vehicle
   top speed for the big tabletop): `airState` transitions exactly
   `grounded→airborne→landing→grounded` (no chatter, ≤ 1 landing event),
   air time and distance inside the target band, landing inside the landing
   zone, speed scrub ≤ 3.5%, HP unchanged on a clean landing, hard-landing
   hook applies chip damage capped and never wrecks, low-speed drive-over
   keeps `airborne === false`, slowest vehicle climbs the ramp from a
   standstill.
6. Airborne/traffic: player airborne over a traffic car with vertical gap
   above the combined heights does not collide; landing into a car does
   (`qa:crash`-style scenario in Endless).
7. Endless integration: teleport sweep across a jump window — chunk builds
   within slice budget, no holes/NaN, traffic y follows lift, `getState()`
   reports features, save/reload at a crest and in a dip restores identical
   pose/surroundings.
8. Feedback: air-time toast appears once per counted jump with the expected
   text; absent under 0.25 s; camera clearance above floor in chase and POV
   through launch/landing; shake disabled when camera shake = 0; screenshots
   for ramp approach (chevrons), airborne moment and landing.
9. Regression: `qa:handling` (no handling change outside vertical events),
   `qa:crash`, `qa:pov`, `qa:roads`, `qa:solid`, `qa:lanes`, `qa:sprint`,
   `qa:endless`, `qa:circuit`, `qa:aaa`, `qa:damage`, `qa:mobile`,
   `qa:visual`, `qa:race` (Ring unchanged) all pass.

Every RC phase runs `npm run check`, `npm run check:worker`, `npm run build`,
`qa:airtime`, the phase's listed suites, and the full serial local QA matrix
before merge approval; after M10 lands, `qa:perf` is included in every gate.

---

## 9. Risks and mitigations

| Risk | Why it hurts | Mitigation | Verification |
|---|---|---|---|
| Spring damping hides crests or chatters on descents | Flat-feeling jumps or micro-hop spam | State machine with hysteresis (RC-01); geometry-first tuning; real-integrator target table | `qa:airtime` probes (air bands, single landing event per feature) |
| Junction or landmark corruption from lifted samples | Broken connectors, cars floating/sinking | Apply lift after grade limiting; pin junction blends; catalog excludes ±120 m; `roadHeightNear` returns lifted height | `qa:roads` junction/seam invariants, `qa:solid`, screenshot sweep |
| Terrain holes / floating road at raised features | Visual break and car falling through | Embankment/skirt geometry on Free Roam and Endless, terrain blend already follows road height; verify outer tile carve | `qa:airtime` terrain continuity, `qa:roads` seam checks, `qa:visual` |
| Landing into rail/traffic or off-road | Unfair crashes | Straight landing zones, continuous rails, landing length ≥ 1.4× max air distance + 25 m, vertical overlap collision rules | Catalog rule checks, traffic jump probe |
| Hard landings feel punishing or cause Game Over unfairly | Frustration | Scrub ≤ 3.5%, soft landings free, chip damage only > 14.5 m/s and capped/never-fatal | Physics probes + `qa:damage` |
| Endless resume/determinism drift | Different road after reload or between sessions | `featureLift(s)` pure from fixed seed; bridges unchanged | Pure sweep + save/reload probe |
| Sprint records / gates shifted by new highway elevation | Unfair record table; gate on a jump | Gate clearance rule in catalog; versioned best-time key (`highway-sprint-v2`) | `qa:sprint` + `qa:airtime` gate clearance |
| Ring/MP regression | Race fairness, protocol risk | Ring stays flat; no net/worker edits | `qa:circuit`, `qa:race` unchanged |
| Perf creep | Extra geometry or per-frame feature math | Merged meshes, shared materials, O(1) pure evaluator, budgets §7 | `qa:perf`, `qa:roads` slice, `qa:endless` frame checks |
| File conflicts with M6/M7 | Merge churn, broken frozen rules | RC before M6 Phase 1 recommended; M7 Phase 4 only touches toast markup; RC adds no permanent UI | Handoff notes + rebase rule in §0 |

---

## 10. Phased delivery

Each phase: feature branch from the default branch (or agreed current base),
`npm run check`, `npm run check:worker`, `npm run build`, `qa:airtime` plus the
listed suites, full serial local QA matrix before merge approval, docs +
handoff updates. Do not merge to `main` or deploy without approval.

| Phase | Scope | Key deliverables | Exit criteria | Required QA |
|---|---|---|---|---|
| **RC-00 — Planning approval** | This plan + docs only | Decisions in §11 recorded; tasks `RC-00…RC-05` added | Planning docs committed/pushed on `docs/surroundings-overhaul` | Docs only (staged PII grep clean) |
| **RC-01 — Contract + vertical state machine** | Shared feature contract + car launch/landing state machine + telemetry + QA harness | `src/shared/road-character.ts` (+ catalog/deck data skeleton), `car.ts` state machine + landing scrub/chip damage + boost gating + body jolt, snapshot/debug hooks, `qa:airtime` pure/contract checks + synthetic-profile physics probe; **no authored features visible in the world yet** | Contract tests green; synthetic profiles show no `airborne` chatter, exactly one landing event per jump, air bands match the §2 targets; existing handling/crash QA unchanged (`airborne` semantics preserved) | `qa:airtime` (new, unit + synthetic probe), `qa:handling`, `qa:crash`, `qa:pov`, `qa:damage`; full matrix |
| **RC-02 — Free Roam vertical features** | Elevation layer + authored Free Roam catalog (highway, connector-origin, mountain, valley) + terrain/embankment/rails/trims + warning dressing | `roads.ts` feature lift after grade limiting (junctions pinned), skirt/embankment extensions, chevron decals + roadside signs (merged, non-solid), `roadCharacterDebug`, `qa:airtime` static invariants + browser probes on all four jump-grade features | Horizontal layout/profiles/paint unchanged; every jump drives as specified at its speed bands and is a no-op at low speed; terrain/rails/colliders continuous; no junction or landmark change; catalog hash recorded | `qa:airtime`, `qa:roads`, `qa:solid`, `qa:handling`, `qa:crash`, `qa:pov`, `qa:damage`, `qa:visual`, `qa:aaa`, `qa:mobile`; full matrix |
| **RC-03 — Endless Highway feature deck** | Pure `featureLift(s)` deck in every ribbon/shoulder/rail/tile/traffic/collider lookup, embankment skirts, slot fallbacks, airborne-over-traffic collision rule, save/reload determinism | `endless.ts` deck + lift integration, chunk-merged dressing, `getState()`/debug deck info, `qa:airtime` Endless sweep + browser probes + save/reload | 0–15 km sweep passes (no overlaps, one guaranteed jump-grade per 1,600 m cycle from 1,520 m, first 900 m flat/gentle); traffic rides crests; airborne-over-traffic and landing-into-traffic behave; streaming slice within budget; resume identical | `qa:airtime`, `qa:endless`, `qa:roads`, `qa:solid`, `qa:lanes`, `qa:crash`, `qa:visual`, `qa:mobile`, `qa:perf` (when available); full matrix |
| **RC-04 — Sprint, feedback and mode polish** | Sprint gate clearance + record key version (`highway-sprint-v2`), air-time toast, camera landing kick + optional air FOV (reduced-motion aware), optional landing/wind audio on existing nodes, POV/chase clearance sweep | Sprint checks and record key migration; toast on landing; camera/audio polish; screenshots of approach/airborne/landing day/night | Gates clear of jump envelopes, ≥ 1 jump on route, records versioned and old best not compared; toast once per counted jump; camera clearance holds; Ring/TT byte-identical | `qa:airtime`, `qa:sprint`, `qa:pov`, `qa:circuit`, `qa:race`, `qa:aaa`, `qa:damage`, `qa:visual`, `qa:mobile`, `qa:perf`; full matrix |
| **RC-05 — Perf/visual sweep, docs, release prep** | Final tuning, day/night + M6-compatible fog sweep, budget verification, docs, handoff, release prep per `docs/RELEASES.md` | Final constants/catalog freeze, `docs/QA.md`, `docs/ARCHITECTURE.md`, `docs/STATE.md`, handoff, release branch when approved | Full matrix green with 0 console issues; `qa:perf` budgets hold; live QA green after approved deploy | Full serial local matrix incl. `qa:airtime`, `qa:perf`, `qa:race`; live QA after approval |

---

## 11. Decisions recorded (2026-12-27)

1. **Roads become vertically interesting in a dedicated milestone (M8)**,
   not inside Surroundings Overhaul (M6). M6's "roads unchanged" rule stays
   true for M6; M8 owns all elevation changes. Recommended order: fleet
   realism → v0.8.0 → M8 core (RC-01…RC-03) → M6 Phase 1.
2. **Vertical character only**: crests, dips, tabletop jumps, whoops, rollers
   and grade mood; **no horizontal rerouting**, no new roads/junctions, no
   banking/cross-slope in this milestone (revisit only if needed), no
   tunnels.
3. **Air time is geometry-driven** with the existing spring/damper physics;
   RC-01 adds a hysteresis state machine, landing scrub/cue and telemetry —
   no hidden boosts or scripted launches.
4. **Horizon Ring (Time Trial + multiplayer) stays flat** — records, barriers
   and W22 race fairness untouched. Multiplayer is Ring-only, so worker/net/
   protocol are not touched.
5. **Free Roam gets 4 jump-grade features** (highway ×2, connector-origin,
   mountain) plus ~9 non-jump features; **Endless gets a seeded deterministic
   deck** (one jump-grade feature guaranteed every 1,600 m bridge cycle from
   1,520 m; first 900 m gentle; typical spacing 480–800 m); **Sprint**
   inherits the highway features with gate/landing clearance and a versioned
   best-time key (`highway-sprint-v2`).
6. **Warning dressing is part of the feature** (painted approach chevrons +
   roadside signs, merged, non-solid, outside barriers) so jumps are telegraphed
   and the road reads as designed, not bland.
7. **Landing rules**: ≤ 3.5% speed scrub only on hard landings; chip damage
   only above 14.5 m/s vertical landing, capped at 3% max HP / 4 HP and
   floored at 15% max HP (a clean jump can never wreck the car).
8. **HUD**: one air-time toast per counted jump (≥ 0.35 s → `AIR 0.84 S ·
   47 M`); no permanent panel; later rendered by the M7 ToastRail.
9. **Testing**: new `qa:airtime` suite (pure contract + browser probes) added
   to `package.json`; one-time re-baselines of flat-road probes happen in
   the same phase with stricter horizontal/vertical-hash invariants.
10. **Approval status**: planning only. RC-01 starts on a feature branch
    after user approval and after the current W22 / fleet-realism / v0.8.0
    sequence settles; each phase still needs the listed QA plus the full
    serial matrix before merge approval.
