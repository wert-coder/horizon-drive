# Handoff — vehicle

Status: source complete. Latest verification is in **Wave 3** below
(`npx tsc --noEmit` green; no browser/build run in that wave).
Owned files: `src/vehicle/car.ts`, `src/vehicle/traffic.ts`,
`src/camera/chase.ts`, `docs/handoffs/vehicle.md`.

At the time of implementation `src/world/terrain.ts` and `src/world/roads.ts`
were still stubs, so both systems were verified with a synthetic harness
(flat + hilly heightfields, 3 closed loops named highway/mountain/town, an
open connector, colliders, player positions). Re-verify feel in the browser
once world-core lands.

## Built

### `Car` (`src/vehicle/car.ts`)
- Planar rigid-body simulation at a fixed internal 1/120 s substep
  (accumulator, max 8 substeps per frame, frame dt clamped to 0.05 s).
  State: position + horizontal velocity + yaw + yaw rate, separate vertical
  velocity with a spring/damper suspension over terrain heights.
- Per-wheel terrain sampling (FL, FR, RL, RR) drives wheel placement,
  suspension droop/compression, body pitch/roll from terrain, and telemetry.
- Longitudinal model: engine accel with 6-speed auto gearbox and torque curve,
  drag, rolling resistance, coast engine braking, slope gravity from
  `normalAt`, strong brakes, reverse when holding brake near standstill.
- Lateral model: speed-sensitive steering, grip-limited yaw rate
  (`max lat accel / speed`), tire lateral-force cap, slip-angle based slip and
  drift flags, handbrake rear-grip loss + yaw gain, mild lift-off oversteer,
  airborne ballistic phase with pitch follow, limited air steer, landing damp.
- Surfaces: `asphalt 1.0`, `dirt 0.72`, `grass 0.6`, `sand 0.48` scale
  lateral grip, lateral-force cap, acceleration and steering yaw limit; also
  select skid-mark color/alpha, dust vs smoke.
- Boost meter 0..1: drains while boosting with throttle, regenerates slowly,
  hard lock at empty until > 0.2 to avoid flutter; raises accel and top speed.
- Collisions: `colliders.queryNear(pos.x, pos.z, 3.5, scratch)` every substep,
  circle push-out, inward velocity kill, impact/kind-scaled speed loss, yaw
  kick, small light-collider deflection, tiny vertical hop. Skip colliders
  whose top is well below the car (jumps/overpasses). World bound clamp to
  `size/2 - 25` with a soft inward push over the last 30 m.
- Telemetry is updated in place every frame: position (reference to internal
  pos), quaternion (yaw), forward, velocity (incl. y), speedKph, rpm, gear
  (-1 reverse, 0 neutral below 0.6 m/s, 1..6), boost, boosting, drifting, slip,
  surface, wheels[4] world centers, airborne.
- `reset(position, yaw)` clamps XZ into world bounds, grounds the car on the
  sampled surface, zeroes all dynamics, refills boost, clears particles/skid
  continuity, and updates visuals + telemetry synchronously.
- Procedural coupe: tapered hull/hood/deck/cabin/roof from generated tapered
  boxes, clearcoat sunset-orange paint, dark glass, trim/splitter/diffuser,
  side skirts, mirrors, rear wing, exhaust tips, 4 wheels (dark tires, metallic
  rims, 5 spokes, hub) that spin (rears lock under handbrake) and steer at the
  front, emissive headlight lenses + two shadowless `SpotLight`s, brake lenses
  (emissive 0.55 idle → 3.6 braking), reverse lenses (2.2 in reverse), two
  additive exhaust flame cones visible while boosting, subtle body pitch/roll
  from terrain + accel + lateral G. Body meshes cast shadows.
- Effects: skid marks in one pooled ring-buffer mesh (640 quads, custom
  shader with per-vertex color + alpha, fades over ~12 s); smoke (asphalt) and
  dust (off-road) as two pooled `THREE.Points` systems (220 particles each,
  custom soft-disc shader, per-particle size + alpha), spawned at rear wheels
  when slipping/handbraking or driving off-road. All pool updates reuse
  preallocated typed arrays; no per-frame allocations after init.

### `TrafficSystem` (`src/vehicle/traffic.ts`)
- 12 AI cars lazily spawned once `roads.splines` has usable samples. Prefers
  closed splines; weighted distribution gives town loops extra cars (3-loop
  test produced town 5 / highway 4 / mountain 3).
- Arc-length follow with interpolated `RoadSpline.samples` (binary search,
  closed wrap incl. last→first segment, open splines bounce and reverse at
  ends). Lane offset = `dir * width * 0.22` + smoothed avoidance bias. Y from
  `world.heightAt`, yaw from travel-direction tangent, pitch from height
  samples ±1.4 m. No NaN paths; invalid arc length/speed/lane self-heal.
- Spawn placement (first `update` call, once splines and the player position
  exist): each spline's cars are evenly spaced in arc length, with the phase
  anchored so one car starts ~90 m (±6 m jitter) from the player's nearest
  point on that spline. With the 3-loop network this puts live traffic on all
  three loops near spawn; the remaining cars fill each loop evenly.
- Speeds by road id/width: highway 18–24 m/s, mountain 12–17, town 9–13
  (seeded per-car cruise), smoothed with 4.5 m/s² accel / 10 m/s² brake.
- Avoidance: looks ~25 m ahead for the player and other cars in the same lane
  (|lateral| < 3.1 m for cars, < 4.6 m for player), scales target speed with
  gap, extra braking under 12 m, and biases lateral offset away from the
  player (0.14 × width, clamp 0.17 × width) when the player is ahead or
  alongside (not clearly behind) and within 26 m. Oncoming traffic inside 18 m
  biases too.
- Dynamic collisions: `queryNear()` exposes one reusable `Collider` per car
  (`radius 1.35`, `height 1.45`, `kind 'rock'`) to the player's combined
  `ColliderWorld`; cars within `CONTACT_RADIUS 2.75 m` of the player set a
  `BUMP_TIME 1.1 s` yield state that caps their speed at `3.5 m/s`, lights the
  brake lamps, then resumes cruise after contact ends. They keep their lane
  during a rear-end hit so the player can steer around; the normal player
  avoidance bias still applies when the player is ahead/alongside.
- Low-poly cars: shared box body/cabin/wheel/lamp geometries, 10 shared body
  colors, dark glass, emissive headlights, per-car brake-light material
  (0.35 idle → 2.8 when slowing below 86% cruise or braking), 4 wheels spinning
  with speed. Per-frame update is allocation-free.

## Public API / signatures kept
`Car`:
- `readonly group: THREE.Group`
- `readonly telemetry: CarTelemetry`
- `constructor(scene: THREE.Scene, world: WorldSampler, roads: RoadQuery, colliders: ColliderWorld)`
- `update(dt: number, controls: CarControls): void`
- `reset(position: THREE.Vector3, yaw: number): void`
- `dispose(): void`

`TrafficSystem`:
- `readonly group: THREE.Group`
- `constructor(scene: THREE.Scene, world: WorldSampler, roads: RoadQuery)`
- `update(dt: number, playerPos: THREE.Vector3): void`
- `queryNear(x: number, z: number, radius: number, out: Collider[]): Collider[]`
  (ColliderWorld-compatible; appends reusable dynamic colliders)
- added `dispose(): void` (not called by `main.ts`)

No changes were made to `main.ts`, `core/types.ts`, or any other module.
Note: `Car` stores `roads` but does not use it (kept for signature/future
surface-aware logic).

## Key constants (tuning knobs)

### Car physics (`src/vehicle/car.ts`)
| Constant | Value | Effect |
|---|---|---|
| `FIXED_STEP` / `MAX_SUBSTEPS` | `1/120` s / `8` | physics substep and per-frame cap |
| `GRAVITY` | `9.81` | vertical + slope gravity |
| `RIDE_HEIGHT` | `0.62` m | suspension target above wheel-avg ground |
| `MIN_CLEARANCE` | `0.34` m | hard chassis floor above terrain |
| `SPRING_K` / `SPRING_DAMP` | `62` / `11.5` | vertical suspension (≈0.16 m static sag) |
| `WHEELBASE` / `TRACK` / `WHEEL_RADIUS` | `2.7` / `1.64` / `0.34` m | geometry + wheel sampling |
| `CAR_RADIUS` | `1.28` m | collision circle radius |
| `MAX_STEER` / `STEER_RATE` | `0.55` rad / `10` /s | low-speed lock; lock shrinks by 72% toward 55 m/s |
| `LAT_GRIP` / `MAX_LAT_ACCEL` | `8.5` /s / `12.5` m/s² | lateral decay + grip force cap |
| `MAX_YAW_RATE` | `2.35` rad/s | absolute yaw-rate clamp |
| `ENGINE_ACCEL` | `10.8` | base drive accel (× torque 0.72..1.0 × gear ratio) |
| `BRAKE_ACCEL` | `20` m/s² | service brake |
| `REVERSE_ACCEL` / `MAX_REVERSE_SPEED` | `5.5` m/s² / `12` m/s | reverse drive |
| `DRAG` / `ROLLING` | `0.0006` / `0.22` | aero + rolling losses |
| coast engine braking (inline) | `0.4` m/s² | off-throttle decel |
| `HANDBRAKE_DECEL` | `4.6` m/s² | handbrake drag |
| `BOOST_ACCEL` | `7` m/s² | extra drive while boosting |
| `BOOST_DRAIN` / `BOOST_REGEN` | `0.1` /s / `0.045` /s | full tank ~10 s, refill ~22 s |
| `MAX_FORWARD_SPEED` / `MAX_BOOST_SPEED` | `230/3.6` / `300/3.6` m/s | top-speed clamps |
| `GEAR_RATIOS` | `[3.55, 2.3, 1.72, 1.35, 1.12, 0.96]` | auto 6-speed; reverse ratio `3.9` |
| `FINAL_DRIVE` / `REDLINE` | `3.4` / `7800` rpm | rpm normalization |
| `SHIFT_UP` / `SHIFT_DOWN` / `SHIFT_TIME` | `0.9` / `0.34` / `0.16` s | shift schedule; torque cut ×0.12 during shift |
| `SURFACE_GRIP` | asphalt `1`, dirt `0.72`, grass `0.6`, sand `0.48` | lateral grip, yaw limit, brake/accel scale |
| accel surface blend | `0.62 + 0.38 * grip` | accel multiplier |
| handbrake grip | latRate ×`0.34`, maxLat ×`0.52`, yawLimit ×`2.4`, yaw response `13`/s | drift character |
| lift-off oversteer | `throttle<.05`, `brake<.05`, speed>`10`, `|steer|>0.22` → latRate ×`0.9`, yawLimit ×`1.12` | mild |
| yaw grip limit | `MAX_LAT_ACCEL*grip/max(|vF|,3)*1.18` | stable high-speed cornering |
| slip curve | `atan2(|vL|, max(|vF|,1.5)) / 0.65`, smoothed `14`/s | 0..1 slip |
| drift flag | grounded, `|vF|>5`, `slip>0.2` (or handbrake, speed>4, slip>0.1) | telemetry/HUD/score |
| collider vertical skip | car y > `c.y + c.height + 0.9` | jump over low props |
| collider loss | building `0.85`, rock `0.8`, tree `0.5`, pole `0.22` | impact/22 clamp, keep `1-loss*0.75` |
| collision impulse | inward ×`1.15`, yaw kick `clamp(impact*0.02,0,0.55)*(0.6+kind)` | light kinds also deflect |
| world bound | `size/2 - 25`, soft zone last 30 m | clamp + inward force/kill |

### Car effects & visuals
- `SKID_MAX = 640` quads, width `0.22` m, min segment `0.16` m, `+0.035` m
  above ground, alpha fade `0.085`/s, material opacity `0.62`.
  Surface skid alpha: asphalt `0.9`, dirt `0.65`, grass `0.48`, sand `0.68`.
- `PARTICLE_MAX = 220` each for smoke and dust. Smoke: life 0.55–1.2 s,
  base size 0.32–0.74 m, alpha 0.55. Dust: life 0.8–1.7 s, base size
  0.4–0.9 m, alpha 0.5. Shader point size = `aSize * 520 / -viewZ`, clamped 110 px.
- Emission: asphalt smoke rate = slip-scaled 14–58/s + handbrake 20/s + hard
  brake 16/s; off-road dust = `(speed-4)*1.5` (cap 46) + slipping 18/s.
- Paint `0xff4d1a` (metalness 0.7, roughness 0.26, clearcoat 1); glass
  `0x0c141c`; headlight lens emissive `0xfff1c8` × 2.4; headlight SpotLights
  `0xffe9c4`, intensity 55, distance 70, angle 0.5, penumbra 0.6, decay 1.6;
  brake emissive 0.55 idle / 3.6 braking; reverse emissive 2.2; exhaust flame
  cone radius 0.11, length 0.55, additive `0xff7a2a`.

### Traffic (`src/vehicle/traffic.ts`)
| Constant | Value |
|---|---|
| `TRAFFIC_COUNT` | `12` |
| `LANE_FRACTION` | `0.22` (× width, signed by direction) |
| `LOOK_AHEAD` / `PLAYER_RANGE` | `25` m / `26` m |
| cruise (`cruiseFor`) | highway 18–24, mountain 12–17, town 9–13 m/s |
| spline weights | town `1.6`, highway `1.1`, mountain `1.0` |
| `ACCEL` / `BRAKE` | `4.5` / `10` m/s² |
| target floor | `2` m/s |
| bias limit / player bias | `0.17 × width` / `0.14 × width` (player bias only when ahead > -1 m) |
| traffic collider | radius `1.35` m, height `1.45` m, kind `'rock'`, y at ground |
| `CONTACT_RADIUS` | `2.75` m center distance (combined car radii `2.63`) |
| `BUMP_TIME` / `BUMP_SPEED` | `1.1` s / `3.5` m/s after contact |
| bias smoothing / lane smoothing | `2.2`/s / `4`/s |
| player slow zone | ahead 0..24 m, `|lateral| < 4.6`, extra brake < 12 m |
| car slow zone | ahead 0..25 m, `|lateral| < 3.1`, same dir |
| car bias | same dir < 12 m: `0.05 × width`; oncoming < 18 m: `0.07 × width` |
| brake-light glow | `0.35` idle / `2.8` when slowing (`speed < 0.86 cruise` or target < speed - 0.15) |
| headlight emissive | `1.6` |
| pitch | height samples ±1.4 m along forward, `atan2(hBehind-hAhead, 2.8) * 0.7`, clamped ±0.25 rad |
| RNG | LCG seed `0x9e3779b9` (traffic), `0x2f6e2b1` (car effects) |

## Verification notes (synthetic harness, 60 fps frames)
- 0–60 km/h 1.72 s; 0–100 km/h 3.48 s (2nd gear); normal top speed 230.1 km/h
  in 5th (rpm 0.88); boost top speed 300.0 km/h (clamped), 280 km/h at ~8.2 s
  from standstill in 4th-test run with boost held; boost meter still ~0.15.
- 100–0 km/h braking: 1.42 s, 18.8 m. Reverse after 3 s: 43.2 km/h, gear -1.
- 120 km/h full-lock steady turn: ~0.89 rad in 2 s, 61.8 m chord, max slip
  0.23. Handbrake drift (110 km/h, 0.5 s) rotates heading to ~30° with vel
  direction ~4°; countersteer + throttle recovers slip to ~0.1 in 0.4 s and
  straightens. Longer 0.8 s handbrake at 110 km/h slides to ~70° and
  countersteer + throttle recovers in ~1 s; no spin lock.
- Colliders: building stops car (0.6 km/h left); tree/pole stop or deflect
  away laterally and continue at ~51 km/h; world edge clamp holds inside.
- Hilly synthetic world at speed: grounded except brief crest airtime
  (bump test: ~1 s longest streak), never below `MIN_CLEARANCE`.
- Traffic 3-loop test: 12 cars, 0 NaN over 30 s, wraps at arc-length zero,
  speeds 9.4–23.9 m/s, player-ahead test slows 23.5 → 17.6 m/s and biases
  ~1.4 m sideways; open connector bounces; degenerate/empty splines spawn 0
  and do not throw.

## Known issues / risks
- Player↔traffic collisions are physical via the dynamic collider query, but
  traffic is kinematic: a struck car does not get displaced along its spline
  or shoved off the road, and traffic↔traffic / traffic↔props remain
  non-physical (AI avoidance only). A car can still visually overlap the
  player slightly at the nose/tail because each traffic car uses one
  1.35 m-radius circle rather than a capsule.
- Traffic road-type classification uses spline id substrings (`highway`,
  `town`, `mountain`) then width/length heuristics. If world-core chooses
  different ids/widths, adjust `kindOf()`.
- Headlight SpotLights are always on (constant intensity); not tied to
  sky/time-of-day (no time API on `WorldSampler`).
- Skid quads are horizontal ribbons at wheel height; on very steep/uneven
  terrain they can clip slightly. Marks persist in the world across `reset`.
- Smoke/dust shaders do not integrate scene fog.
- `reset()` clears live particles but not skid marks; boost refills to 1.
- Traffic spawn is phased from the player position seen on the first
  `update()`; if the player later teleports/resets far away, traffic stays on
  its loop distribution and catches up over time (no around-player respawn).

## Suggested next steps
1. Playtest in browser once world-core lands; tune `LAT_GRIP`, handbrake yaw
   multiplier (`2.4`), `MAX_STEER`, `ENGINE_ACCEL`, `BOOST_DRAIN`, and
   `SPRING_K`/`SPRING_DAMP` against real terrain and chase camera.
2. Confirm all three loops are populated and the `kindOf()` id mapping fits
   the real road network; player↔traffic collisions are live, so consider
   traffic↔traffic physical contacts if congestion starts looking flat.
3. If sky exposes night factor to `Car`, scale headlight SpotLight intensity
   and lens emissive up at night / down at noon.
4. Optional polish: brake-light bloom tint, tire-smoke color variation by
   surface, wind/boost trail, skid mark normal alignment to terrain slope.
5. Perf check 12 traffic cars × 3 `heightAt` calls/frame plus car effect
   attribute uploads on the target laptop (budget is small).

## Wave 2 — traffic collisions

Status: done. `src/main.ts` already builds `carColliders` from
`props.queryNear()` followed by `traffic.queryNear()` (when present), so only
the two owned vehicle files and this doc changed.

### What was added
- `TrafficSystem.queryNear(x, z, radius, out): Collider[]` matching
  `ColliderWorld`. It appends one **reusable** `Collider` per live traffic car
  whose circle overlaps the query circle. It does **not** clear `out` (props
  run first in the orchestrator) and uses `out.includes(collider)` to avoid
  duplicates if it is called more than once into the same array.
- Each `TrafficCar` owns its collider object, created once at spawn:
  `radius 1.35`, `height 1.45`, `kind: 'rock'`, `y` = ground height.
  `placeCar()` updates `collider.x/y/z` in place every frame, so no allocation
  or garbage is produced by queries or updates.
- `'rock'` was chosen over `'tree'`/`'pole'`: `COLLIDER_HEAVY` gives it
  building-like solidity (`0.8` loss vs `0.85` for buildings) with strong speed
  loss and **no** light-prop lateral deflection, which keeps a car-on-car hit
  from feeling like clipping a pole. `'building'` was avoided because it is the
  harshest response and a traffic car should not stop the player dead.
- Traffic yield reaction: when the player is within `CONTACT_RADIUS` (2.75 m,
  just above the combined 2.63 m collision radii), the car enters a
  `BUMP_TIME 1.1 s` yield state: target speed is capped at `BUMP_SPEED 3.5 m/s`,
  brake lights go to `2.8`, and the car stays in its lane so the player can
  steer around. After contact ends the timer decays and the car accelerates
  back to cruise at `ACCEL 4.5 m/s²`.
- The base avoidance lateral bias now applies only when the player is ahead or
  alongside (`ahead > -1 m`), not when directly behind. This prevents a
  rear-ended car from swerving into the player's chosen overtaking side.
- Collision response itself is unchanged in `Car`: it already removes inward
  velocity, applies kind-scaled speed loss, yaw kick, small light-prop
  deflection and a tiny hop for all `ColliderWorld` entries.

### Wave 2 constants (`src/vehicle/traffic.ts`)
| Constant | Value | Purpose |
|---|---|---|
| `TRAFFIC_COLLIDER_RADIUS` | `1.35` m | single-circle car footprint |
| `TRAFFIC_COLLIDER_HEIGHT` | `1.45` m | vertical extent above ground |
| collider `kind` | `'rock'` | heavy, non-deflecting crash response |
| `CONTACT_RADIUS` | `2.75` m | center distance that triggers yield |
| `BUMP_TIME` | `1.1` s | yield duration after last contact |
| `BUMP_SPEED` | `3.5` m/s | speed cap while yielding |
| bump brake glow | `2.8` | same brake-light material as normal slowing |

### Verification (synthetic harness, 60 fps)
- Query API: before traffic init `queryNear` returns the unchanged array
  (length 0); after init an overlapping query returns exactly 1 collider
  (`kind 'rock'`, `radius 1.35`, `height 1.45`, `y 0`); calling twice into the
  same array returns 1 entry (dedup) and the **same object reference**; a query
  50 m away returns 0.
- Rear-end test (target cruise forced to 5 m/s, player starts 18 m behind, full
  throttle): impact at t ≈ 2.4 s / gap 2.72 m. Player speed dropped
  **74.9 → 4.4 km/h**; target slowed 5.0 → 3.5 m/s with brake glow 2.8; lane
  stayed at its base (`-1.54`, no swerve). Minimum center separation while
  near was **2.69 m** (combined radii 2.63), so no tunneling. Over 6 s: 0 NaN
  frames, 0 large acceleration sign flips (no jitter lock), 0/12 cars off road.
  After the player braked and fell back, target returned to 5.0 m/s, bump 0.
- Steer-around test (same rear-end, then full throttle + steer): car was
  contacted (bump fired), player bounced, steered around, and passed the car:
  `maxAhead 13.6 m`, player end speed 72.5 km/h, target recovered to cruise
  5.0 m/s, no NaN, no cars off road.
- Existing wave-1 traffic harness still passes: 12 cars (highway 4 / mountain
  3 / town 5), 0 NaN over 30 s, 3 wraps, speeds 9.4–23.9 m/s, lane error 0.21 m;
  empty/degenerate splines spawn 0; open connector bounces. The "player ahead"
  case now reaches the 2.75 m contact radius and yields harder
  (23.5 → 5.3 m/s, brake glow 2.8), which is the intended struck/yield path.
- Car physics harness unchanged: 0–100 km/h 3.48 s, top speed 230.1 km/h,
  boost 300 km/h, 100–0 1.42 s/18.8 m, collisions/bounds/crest tests unchanged.

### Wave 2 limitations / risks
- One circle per traffic car: the 4 m-long body can visually overlap the
  player's nose/tail before the 2.63 m combined radius resolves. A two-circle
  capsule (front/rear) would tighten this if it ever looks wrong.
- Traffic stays kinematic: an impact does not push a car forward/sideways
  along the spline, only slows it; traffic↔traffic and traffic↔props are still
  non-physical. Car is not displaced by the player either.
- Yield is proximity-based, not impulse-based (traffic has no player-velocity
  input); a player slowly nosing within 2.75 m also triggers the brake/slow
  reaction. That reads as defensive yielding, but it is not a crash model.
- `Car`'s existing vertical skip (`pos.y > c.y + c.height + 0.9`) means a car
  jumping ≥ ~2.35 m above the ground can clear traffic, which is intentional.
- `queryNear` is allocation-free in steady state (reused collider objects,
  `includes`/`push` only), but it does not maintain its own spatial index: it
  scans all 12 cars per query. That is negligible at this count.

## Orchestrator integration notes — drift gate + smoke

- `drifting` now requires steering input (or extreme slip > 0.55, or
  handbrake), so a bump/road-curve slide with no steering no longer lights the
  HUD DRIFT pill.
- Skid smoke only emits while steering/handbrake sliding (or hard braking);
  particle base size is 0.20–0.50 m and effective alpha 0.36–0.42 (dust
  0.26–0.58 m / 0.38), which keeps smoke readable without large blobs.
- Headlight spotlights: `0xfff1d6`, 42 m night intensity, 85 m range, 0.46 rad
  cone, 0.75 penumbra, 1.35 decay, target `(±0.34, -0.9, 22)`. `setNight`
  scales intensity `2 + 46 * n` (2 in daylight).

## Wave 3 — chase camera + GLB traffic overhaul

Status: source complete; `npx tsc --noEmit` is green (full project and owned
files) as of this wave. No commits, no build/preview/browser QA in this wave.
The GLB asset (`public/models/car.glb`) is currently absent from the tree, so
the real model path is verified by contract with a synthetic `CarModel`; the
procedural fallback is the live path today.

### `ChaseCamera` (`src/camera/chase.ts`) — rewritten

- Kept `new ChaseCamera(camera, car, world)`, public `mode` (0 chase, 1 far,
  2 hood), `toggle()`, `snap()`, `update(dt)`.
- Added `setBaseFov(fov)`, `setShakeScale(scale)`, `shake(strength)`.
- Smooth heading: `camYaw` chases the car yaw at `YAW_FOLLOW 6.5`/s with
  ±π wrap; boom is placed behind `camYaw` so it trails slightly in corners.
- Follow: critically damped springs (`SPRING_ZETA 1.05`, `CHASE_OMEGA 10`,
  `FAR_OMEGA 7.5`) on camera position and look target, substepped at 90 Hz
  max, with car horizontal velocity as feed-forward (no steady-state lag).
  Hood mode is a rigid mount (no spring).
- Boom rigs (base + speed fraction `sp = clamp(kph/250, 0, 1.2)`):
  - chase: back `6.9 + 1.5·sp` m, height `2.5 + 0.25·sp` m, look reach
    `6.8 + 8·sp` m, terrain margin `0.95` m.
  - far: back `12.4 + 2.2·sp` m, height `4.7 + 0.4·sp` m, look reach
    `9.5 + 8·sp` m, terrain margin `1.15` m.
  - look target adds `clamp(vF,0,75)·0.08` along heading, lateral velocity
    `vSide·0.12`, and steering look `-steer·(2.4 + sp·1.2)` (clamped ±4.5 m).
- Hood: camera `1.0` m forward, `0.72` m above car origin (≈1.21 m above
  ground), look `24` m ahead, `0.55` m up, slope term from `world.normalAt`
  (`slope·24`), lateral shift `-steer·3.6 + vSide·0.06` (clamp ±4 m),
  floor clearance `HOOD_CLEAR 0.35` m. Placed directly each frame.
- Terrain clearance: `clearBoom()` samples 4 points along the boom from the
  car eye (`py + 1.3`) and lifts the camera y so the line of sight clears
  terrain by the mode margin. After the spring, a final `clearBoom(..., 0.55)`
  lifts the camera and cancels downward spring velocity if it was raised,
  which also prevents jitter from repeated corrections.
- FOV: base from settings clamped `50..85` (initial value read from camera);
  per-mode speed kick at 250 km/h (chase `+15°`, far `+11°`, hood `+18°`,
  `sp` up to 1.2) plus `+2.5°` boost kick in chase/far; eased at `4.2`/s
  toward target, output clamped `40..108`. `setBaseFov` shifts current FOV
  by the base delta and applies the projection matrix immediately.
- Lean: `latAccel = clamp(yawRate · forwardSpeed, ±18)`; roll target
  `-latAccel · 0.0017` (hood `0.0022`), clamped ±0.05 rad, smoothed `6`/s.
- Shake: deterministic (time-based sines, no `Math.random`). `shake(s)`
  clamps 0..1.5, sets `impact = min(1.5, max(impact, s) + 0.2·s)`, decays
  `exp(-6.5·dt)` (zeroed below 0.001). Camera-space offset amplitude
  `kick·0.13 m + sp²·0.0045 m`; roll `kick·0.045 + sp²·0.006` rad, where
  `kick = impact · shakeScale` and `rumble = sp² · shakeScale`. With
  `shakeScale = 0` (settings `cameraShake = 0`) shake is fully disabled.
- `snap()` places the rig immediately (incl. hood clearance), zeroes
  impact/lean, seeds spring velocities with car velocity, snaps FOV to the
  target. `toggle()` calls `snap()`.
- Guards: non-finite/non-positive `dt` ignored, `dt` clamped to 0.05 s,
  non-finite telemetry returns without moving, non-finite state re-snaps.
  Hot path is allocation-free (reused scratch vectors only).

### `TrafficSystem` (`src/vehicle/traffic.ts`) — rewritten

- Kept `new TrafficSystem(scene, world, roads)`, `update(dt, playerPos)`,
  `queryNear(x, z, radius, out)`, `dispose()`; `readonly group`.
- `TRAFFIC_COUNT = 10` (was 12), same closed-loop preference, loop weights
  (town 1.6 / highway 1.1 / mountain 1.0), ~90 m player-anchored phase and
  open-spline bounce.
- Visuals: each car starts with a procedural fallback (box body/cabin, 4
  wheels, emissive headlights, per-car brake material) in a `fallback` group.
  `tryInit` fires `upgradeVisuals()` asynchronously: `loadCarModel()` gives an
  independent GLB instance, `paintForIndex(index)` assigns the shared
  `CAR_PAINTS` palette, `setHeadlights(0.3)`, `setBrakes(brakeLit?1:0)`,
  `setReverse(false)`, `setBoost(false)`, `setDamage(0)`. On attach the model
  `root` is parented to the car group and the fallback is hidden. If loading
  fails, every car keeps its fallback (no throw/log); fallback body colors use
  the same `CAR_PAINTS` order so the swap keeps its color.
- Brake/tail lights: fallback emissive `0.35` idle → `2.8` braking; GLB
  `setBrakes(1/0)` only when the boolean state changes (cached in
  `brakeLit`). Headlights stay on at `HEADLIGHT_LEVEL 0.3`. Wheel spin:
  `speed / wheelRadius · dt`; fallback `0.33` m (fallback mesh `0.30`),
  GLB radius inferred from `model.wheels[0].position.y` when in
  `0.15..0.8` m.
- AI speed control was reworked to actually stop instead of creeping
  through obstacles:
  - No `2 m/s` floor; speed may reach `0`.
  - Player radar `PLAYER_RANGE = 42` m; for a player ahead within
    `PLAYER_LATERAL 4.6` m, target speed is
    `vAllow = sqrt(2 · PLANNING_DECEL · max(0, ahead - PLAYER_STOP_GAP))`
    with `PLANNING_DECEL 8` (< `BRAKE 10`), `PLAYER_STOP_GAP 3.2` m.
  - Hard no-penetration guard: if the player is genuinely in front
    (`ahead > 0.6`) and within `PLAYER_HARD_LATERAL 2.2` m, forward travel
    this step is capped at `max(0, ahead - PLAYER_HARD_GAP)` with
    `PLAYER_HARD_GAP 3.0` m; speed is reduced to match the capped
    displacement. The narrower lateral window avoids freezing traffic during
    a close overtake (the player car's own collider resolves any contact).
  - Same-direction traffic ahead (`|lateral| < 2.3`, `LOOK_AHEAD 25` m):
    with `gap = ahead - TRAFFIC_FOLLOW_GAP` (`4.8` m), target speed is
    `other.speed + min(1.2·gap, sqrt(2·PLANNING_DECEL·gap))`; if `gap <= 0`
    target is `0`. Hard guard clamps travel to `ahead - TRAFFIC_HARD_GAP`
    (`4.0` m) when `|lateral| < 1.7` m.
    Adjacent-lane cars slow via the old `clamp((ahead - 4)/16, 0.12, 1)`.
  - Lateral bias: player ahead `< 18` m → `±0.14·width` away; same-dir
    `< 12` m → `±0.05·width`; oncoming `< 18` m → `±0.07·width`. Bias is
    limited to `0.17·width` and never shifts below `2.5 m/s` (no strafing in
    place).
  - Yield after contact: within `CONTACT_RADIUS 2.75` m of the player the
    car sets `bump = BUMP_TIME 1.1` s; while `bump > 0` target is capped at
    `BUMP_SPEED 3.5` m/s and the brake lamps are lit. Keeps its lane, then
    resumes cruise once clear.
  - Collision response: collider `kind: 'traffic'` (was `'rock'`), radius
    `1.35`, height `1.45`, `y` at ground, one reusable object per car
    updated in `placeCar()`. `queryNear` appends colliders without clearing
    `out`, dedupes with `out.includes(c)`, ignores non-finite queries, and is
    a no-op after dispose.
- Scene placement: arc-length interpolation over `RoadSpline.samples`
  (binary search, closed wrap incl. last→first, open bounce), lane offset
  `dir · width · 0.22 + bias`, y from `world.heightAt` (+0.02 visual),
  finite self-heal for `s/speed/lane/x/z`, yaw from tangent, pitch from
  height samples ±1.4 m (`atan2(hBehind-hAhead, 2.8)·0.7`, clamp ±0.25,
  YXZ). All per-frame work is allocation-free.
- Disposal: `dispose()` is idempotent. Removes the group, frees each car's
  per-car brake material and GLB **materials only** (shared template
  geometry is never disposed through a traffic instance), then frees the
  owned fallback template geometries/materials once. A model that resolves
  after dispose (or fails to attach) has its materials freed and is returned.
  `update()` / `queryNear()` are no-ops after dispose.

### `Car` (`src/vehicle/car.ts`) — verification + small fixes

Verified the existing GLB/crash integration:
- GLB body is re-parented from `model.root` into `bodyPivot` at
  `bodyOffsetY = -(RIDE_HEIGHT - STATIC_SAG)`; wheel spin groups are
  re-parented into `wheelSpins`/`wheelPivots`, with pivot x/z taken from the
  GLB wheel centre and `visualWheelRadius` from its height.
- GLB nodes are marked `userData.hdShared = true`; `dispose()` skips their
  shared geometry while freeing per-instance materials and all fallback /
  skid / particle resources.
- `setPaint` / `setBrakes` / `setReverse` / `setHeadlights` / `setBoost` /
  `setDamage` are driven from `updateVisuals`, `setNight`, `applyDamageVisual`
  and `reset`; brake/reverse/boost calls are edge-cached.
- `onCrash(intensity, kind)`, `telemetry.damage` (0..1, reset to 0), and
  `reset(position, yaw)` (position clamp, grounding, zeroed dynamics, boost
  refill, damage reset, particle/skid continuity reset, model material reset)
  were exercised in the harness.

Fixes in this wave:
- `disposeModelInstanceMaterials()` added; async `loadModel()` now frees
  per-instance GLB materials if the car was disposed before the load resolved.
- Empty-box guard: `box.max.y || 1.2` replaced with `Number.isFinite(box.max.y)`.
- `reset()` now clears `boostLocked` along with `boost = 1`.

### Orchestrator wiring still needed in `src/main.ts`

`main.ts` was intentionally not edited. To activate the new controls:
- after `ChaseCamera` construction / settings load:
  `chase.setBaseFov(settings.fov)` and `chase.setShakeScale(settings.cameraShake)`;
  re-apply both when settings change.
- `car.onCrash = (intensity) => chase.shake(intensity)` (optionally scale by
  kind, e.g. lower for traffic/pole).
- `chase.snap()` is already called on reset; keep `chase.toggle()` on camera
  key.

### Public API (additive; no signatures removed)

`ChaseCamera`:
- `constructor(camera: THREE.PerspectiveCamera, car: Car, world: WorldSampler)`
- `mode: 0 | 1 | 2` (public field), `toggle(): void`, `snap(): void`,
  `update(dt: number): void`
- added `setBaseFov(fov: number): void`,
  `setShakeScale(scale: number): void`, `shake(strength: number): void`

`TrafficSystem`:
- `readonly group: THREE.Group`
- `constructor(scene: THREE.Scene, world: WorldSampler, roads: RoadQuery)`
- `update(dt: number, playerPos: THREE.Vector3): void`
- `queryNear(x, z, radius, out): Collider[]` (ColliderWorld-compatible)
- `dispose(): void` (idempotent; not called by `main.ts` today)

`Car` (unchanged signatures):
- `constructor(scene, world, roads, colliders)`, `update(dt, controls)`,
  `reset(position, yaw)`, `dispose()`, `readonly group`,
  `readonly telemetry`
- `onCrash: ((intensity: number, kind: ImpactKind) => void) | null`
- `getSteerAngle(): number`, `getYawRate(): number`, `setNight(n): void`
- `telemetry.damage?: number` (0..1 wear)

### Key constants added in Wave 3

| File | Constant | Value |
|---|---|---|
| `chase.ts` | `MIN_BASE_FOV` / `MAX_BASE_FOV` | `50` / `85` deg |
| | `SPEED_REF` / `FOV_RATE` | `250` km/h / `4.2` s⁻¹ |
| | chase back / height / look / kick / ω | `6.9` m / `2.5` m / `6.8` m / `+15°` / `10` |
| | far back / height / look / kick / ω | `12.4` m / `4.7` m / `9.5` m / `+11°` / `7.5` |
| | speed adders (chase; far) | back `+1.5; +2.2`, height `+0.25; +0.4`, look `+8; +8` at 250 km/h |
| | `HOOD_FORWARD` / `HOOD_UP` / `HOOD_LOOK_REACH` / `HOOD_LOOK_UP` | `1.0` m / `0.72` m / `24` m / `0.55` m |
| | `HOOD_FOV_KICK` / `CHASE_FOV_KICK` / `FAR_FOV_KICK` | `18°` / `15°` / `11°` |
| | `LOOK_OMEGA` / `SPRING_ZETA` / `SPRING_SUBSTEP` | `15` / `1.05` / `1/90` s |
| | `YAW_FOLLOW` / `LEAN_RATE` / `LEAN_ACCEL` / `LEAN_HOOD` / `LEAN_MAX` | `6.5` /s / `6` /s / `0.0017` / `0.0022` / `0.05` rad |
| | `SHAKE_DECAY` / `SHAKE_IMPACT_AMP` / `SHAKE_RUMBLE_AMP` | `6.5` / `0.13` m / `0.0045` m |
| | `SHAKE_ROLL_IMPACT` / `SHAKE_ROLL_RUMBLE` | `0.045` / `0.006` rad |
| | clear margins (chase / far / hood) | `0.95` / `1.15` / `0.35` m |
| `traffic.ts` | `TRAFFIC_COUNT` | `10` |
| | `PLAYER_RANGE` / `LOOK_AHEAD` | `42` m / `25` m |
| | `PLAYER_STOP_GAP` / `PLAYER_HARD_GAP` | `3.2` m / `3.0` m |
| | `PLAYER_LATERAL` / `PLAYER_HARD_LATERAL` | `4.6` m / `2.2` m |
| | `TRAFFIC_FOLLOW_GAP` / `TRAFFIC_HARD_GAP` / `TRAFFIC_HARD_LATERAL` | `4.8` m / `4.0` m / `1.7` m |
| | `PLANNING_DECEL` / `ACCEL` / `BRAKE` | `8` / `4.5` / `10` m/s² |
| | `TRAFFIC_COLLIDER_RADIUS` / `HEIGHT` / kind | `1.35` m / `1.45` m / `'traffic'` |
| | `CONTACT_RADIUS` / `BUMP_TIME` / `BUMP_SPEED` | `2.75` m / `1.1` s / `3.5` m/s |
| | `WHEEL_RADIUS` / `FALLBACK_WHEEL_RADIUS` | `0.33` m / `0.30` m |
| | `HEADLIGHT_LEVEL` | `0.3` |

### Verification (synthetic Node harness, 60 fps; no browser QA)

`npx tsc --noEmit`: green for the whole project (owned files included). The
earlier baseline errors in `src/main.ts` (`PropSystem`) and
`src/world/terrain.ts` (`bedCarve`) were fixed by their owners while this
wave ran; re-run after any further merges.

Harness results (all pass):
- Traffic init: 10 cars, first collider `kind = 'traffic'`; failed GLB fetch
  leaves all cars with `model = null` and visible fallback.
- 20 s drive (boost, handbrake, steering; 3 camera modes toggled; base FOV
  and shake changed): no NaN in car, traffic or camera; camera never below
  terrain −0.3 m; max car speed 232.7 km/h; traffic circle gap stayed clear.
- Rear-end yield (player held in contact behind car): target slowed to
  `3.50 m/s` with brake lamps lit, min centre separation `2.66 m`; after
  player dropped 400 m back, target resumed to `21.12 m/s`.
- Stationary player directly ahead: traffic stopped at `0.00 m/s`, min centre
  separation `3.03 m` (previously drove through).
- Close overtake (player alongside at 3.0 m lateral): traffic kept moving at
  `23.46 m/s` (the narrowed hard-guard window does not freeze overtakes).
- Open spline connector: all 10 cars bounced and stayed finite.
- Player accelerating into a stopped traffic car: 14 `'traffic'` crash
  events, damage > 0, min collider gap `-0.000 m`, post-impact normal
  velocity `-0.00`, speed `60.8 → 0.0 km/h`; no bounce.
- Camera: chase is `7.37 m` behind car along heading; FOV `62 → 74.3` at
  169 km/h; max per-frame camera step `0.782 m`, consecutive step-diff
  `0.002 m`; far mode horizontal distance `13.42 m`; hood mode `1.00 m`
  forward, `y` above ground; `setBaseFov(85)` gives ≥85° and NaN-safe;
  `setBaseFov(50)`, `setShakeScale`, `shake` finite; terrain/LOS clearance
  over 15 s per mode: minClear chase `2.84 m`, far `5.23 m`, hood `1.00 m`;
  zero/NaN/huge dt guards leave camera finite.
- Car reset: grounded, finite, `speedKph = 0`, `damage = 0`, `gear = 1`,
  `boost = 1`, forward matches requested yaw.
- Synthetic `CarModel` attach: body parent is `bodyPivot`, wheels parent to
  `wheelSpins`, fallback hidden, `visualWheelRadius = 0.33`; GLB brake lights
  switch on braking, night sets headlights, boost sets boost glow; dispose
  frees GLB materials (5 in test) without disposing shared geometry (0);
  traffic attach picks `paintForIndex(1)` (`0x0f2a4a`), wheels spin with
  travel, dispose is idempotent and frees GLB materials without touching
  shared geometry; update/query after dispose are no-ops.

### Wave 3 known risks / follow-ups

- `public/models/car.glb` is absent right now. Real GLB dimensions, wheel
  radius, lamp placement and the hood camera height (`1.0` m forward,
  `0.72` m above origin) need one visual pass once the asset lands. Traffic
  gives up on GLB visuals after the first load failure (fallback stays).
- Camera tuning was validated numerically, not visually: check chase lag,
  lean sign/amount, hood framing and shake feel in-browser, and wire
  `setBaseFov` / `setShakeScale` / `onCrash` in `main.ts`.
- Traffic remains kinematic: one 1.35 m circle per car (4 m visual body), so
  oblique overlaps remain possible; traffic↔traffic and traffic↔props are
  AI-only. Yield is proximity-based, not impulse-based.
- GLB traffic visuals add per-car cloned materials and up to 10 draw-call
  groups; `loadCarModel()` clones are sequential (one await per car). Watch
  load hitch once the GLB exists.
- `queryNear` still scans all 10 cars per query (negligible at this count).
- `chase.ts` uses 4 `heightAt` samples in chase/far plus 1 `normalAt` in
  hood per frame; cheap on the current world.

### Orchestrator integration note (2026-12-17)

The gaps above are closed: `public/models/car.glb` now ships (1.23 MB, 17
materials), traffic upgrades to it with per-index paint, and `main.ts` wires
`setBaseFov`, `setShakeScale`, `chase.shake` and `car.onCrash`. Visual pass
confirmed chase lag/size, far and hood framing, lean and crash shake in-browser.
The only remaining traffic limitation is the intentional kinematic model
(one circle collider per car, no traffic↔traffic/prop collisions).
