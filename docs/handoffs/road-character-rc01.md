# Handoff — RC-01: road-character contract & vertical state machine

Status: **implemented on `feat/road-character-rc01`**, rebased onto current
`main` `7639ae2` (includes audio rework, player-car pacing fix, NET-01) in
`519532c`; not merged to `main` yet (awaiting approval), no authored
features visible in the world. Re-verified on the rebased tree (see
Verification). Package stays `0.9.0`, title footer unchanged.

Plan: [`docs/plans/airtime-roads.md`](../plans/airtime-roads.md) (§2, §3,
§8, §11), task `RC-01` in [`docs/TASKS.md`](../TASKS.md).

## Scope delivered

- **Shared contract** (`src/shared/road-character.ts`, new, pure TS, no
  `three`/DOM, imports directly under Node 24 type stripping):
  - `AirState` (`grounded | launchPending | airborne | landing`),
    frozen `AIR_STATES`, frozen `AIR_PHYSICS` mirror of the §3 constants:
    `LAUNCH_GAP 0.2`, `LAUNCH_HOLD 0.04`, `LAUNCH_GAP_HARD 0.34`,
    `LAND_GAP 0.06`, `LANDING_STATE_HOLD 0.1`, `JUMP_MIN_AIR_TIME 0.25`,
    `LANDING_VY_DAMPING 0.1`, `LANDING_SCRUB_START_VY 3.5`,
    `LANDING_SCRUB_GAIN 0.006`, `LANDING_SCRUB_MAX 0.035`,
    `LANDING_CHIP_VY 14.5`, `LANDING_CHIP_MAX_HP_FRAC 0.03`,
    `LANDING_CHIP_MAX_HP_ABS 4`, `LANDING_CHIP_FLOOR_HP_FRAC 0.15`,
    `LANDING_COMPRESSION_MAX_VY 14`, `BALLISTIC_GRAVITY 9.81`.
  - Feature vocabulary `roller | dip | crest | tabletop | whoops | grade`
    with frozen authoring limits (`MAX_APPROACH_GRADE 0.14`,
    `MAX_LANDING_DOWNSLOPE 0.12`, `LANDING_ZONE_MAX_CURVATURE 0.0022`,
    `TABLETOP_MAX_CURVATURE 0.0015`, landing zone `1.4× + 25 m`,
    `JUNCTION_CLEARANCE_M 120`, `BRIDGE_CLEARANCE_M 80`,
    `SPRINT_GATE_CLEARANCE_M 45`, `TOWN_ROLLER_MAX_HEIGHT_M 0.5`, whoops
    3–5 waves, 14–22 m wavelength) and per-kind limits
    (`ROAD_FEATURE_KIND_LIMITS`, `ROAD_CHARACTER_LIMITS`).
  - Quintic smootherstep envelope + first/second derivatives; pure
    `featureFootprint` / `featureEnd`, `profileLift` / `profileGrade`
    (ramp/top/down shape, whoops crest train under the same envelope),
    `evaluateFeature` / `evaluateFeatureLift` / `evaluateFeatureGrade`
    (optional `out` reuse, allocation-free), `featureLift` / `featureGrade`
    / `activeFeatureAt` / `evaluateRoadCharacter` (sums per spline),
    `validateFeature` (kind limits, footprint/height, tabletop
    ramp/top/down, whoops waves/wavelength, zero lift+grade at both ends,
    peak approach ≤ 14%, landing descent ≤ 12% for jump kinds else 14%).
  - Landing rules: `landingScrub(vy)` (0 at ≤ 3.5 m/s, 0.6% per m/s above,
    capped 3.5%, non-finite → 0), `landingChipDamage(maxHp, hp, vy)` (only
    `-vy > 14.5 m/s`, cap `min(3% maxHp, 4 HP)`, never below 15% maxHp,
    never lethal, non-finite/≤0 → 0), `landingCompression(vy)` (0..14),
    `maxAirDistance(kph)` = ballistic `v² sin(2θ)/g` at 14% (≈100.8 m at
    216 km/h), `minLandingZoneLength(kph)` = `1.4× + 25 m` (≈166.1 m).
  - Stable hashes: `hashString`, `canonicalFeatureString`,
    `roadCatalogHash`, `endlessDeckHash`.
  - Free Roam catalog skeleton `ROAD_CATALOG` (version 1, **empty in
    RC-01**, frozen, hash `c3ecb4a9034eb169`). Endless deck skeleton
    constants (`ENDLESS_DECK_VERSION 1`, seed `0x5eed1a7e`, period 1600,
    bridge phase 760 / span 680, free window 1440..2360, edge margin 80,
    first feature 420, gentle until 900, slot A 1540 / slot B 1960,
    jitter 60; hash `e59fe6ea8e75e5fa`), `endlessDeckNoise`,
    `endlessSlotJitter`, `endlessDeckWindow` (cycle/free window/gentle/
    slot arcs, `features: []`), `endlessFeatureLift` / `Grade` (0 until
    RC-03).
- **Car vertical state machine** (`src/vehicle/car.ts`):
  `grounded → launchPending → airborne → landing → grounded` hysteresis
  (`LAUNCH_GAP` 0.2 → launchPending for `LAUNCH_HOLD` 0.04 s unless hard
  gap `LAUNCH_GAP_HARD` 0.34; airborne ends at `LAND_GAP` 0.06 or floor
  clamp; `landing` hold 0.1 s; a new launch requires a fresh grounded
  trigger). `enterAirborne`, `clearLiveAir`, `resetAirState` (called by
  `reset()`, teleport and `setVehicle()`); end-of-step safety floor calls
  `finishLanding` exactly once. `finishLanding(landingVy)` is the single
  touchdown handler: vy × 0.1 damping, speed scrub from `landingScrub`
  applied once, suspension compression impulse (`joltPitchVel`/`suspHeaveVel`),
  chip damage from `landingChipDamage` (before passive damage, skipped
  while wrecked / respawn-invulnerable / `serverDamage`),
  `resolveLanding` stunts, `onLanding(vy)` callback; `lastLandingVy` /
  `lastLandingScrub` always recorded; `lastAirTime` / `lastAirDistance`
  recorded for counted jumps (`≥ 0.25 s`). `airDistance` integrates
  horizontal speed while airborne.
  - **Geometry-first launch**: removed the old scripted ramp/crest launch
    impulses (`leftRampLip`, `crestPop`, `tangentVy`/`prevGroundSlope`) and
    the ascending-deck velocity snap; spring/damper + gravity follow the
    road. Added a small suspension feed-forward lag
    `GROUND_FF_FALL_LAG = 0.022 s` (`groundVyFF`, reset to 0 in `reset()`):
    rising ground feed-forward is immediate, falling ground lags with
    `h / (h + 0.022)` (§3.2 permits a small feed-forward refinement; no
    launch impulse).
  - **Boost gating**: boost drain (`wantBoost`) and regen are grounded-only
    (`grounded = airState !== 'airborne' && airState !== 'launchPending'`);
    no drain and no regen while airborne.
  - Telemetry adds `airState`, `airTime`, `airDistance`, `airPeakHeight`,
    `lastAirTime`, `lastAirDistance`, `lastLandingVy`, `lastLandingScrub`;
    `airborne === (airState === 'airborne')`; legacy `airborne` semantics
    kept. `onLanding` fires once per unsuppressed landing with `vy < 0`.
- **Types** (`src/core/types.ts`): `CarTelemetry` RC-01 fields, re-export
  `AirState`.
- **Orchestrator hooks** (`src/main.ts`):
  - `car.onLanding = (vy) => chase.shake(clamp(min(-vy/14, 1)) * 0.45)`
    (inside `chase.shake`, existing camera-shake / reduced-motion scaling).
  - `__HD__.snapshot()` adds `airState`, `airTime`, `airDistance`,
    `airPeakHeight`, `lastAirTime`, `lastAirDistance`, `lastLandingVy`,
    `lastLandingScrub`; existing fields unchanged.
  - QA-only `__HD__.setAirtimeProfile(spec | null)` installs a synthetic
    surface `baseY + Σ feature lift` along +Z from `z0` (default `baseY`
    600, `z0` 0; asphalt surface, analytic normal `(0, 1, -grade)`,
    biome `valley`; inert and not touching world/three.js state when
    `null`) and returns `true` / `false`.
  - `__HD__.airtimeDebug()` returns air telemetry mirror + `world`
    (`synthetic | endless | circuit | free-roam`), `arc`, `splineId`,
    `lift`, `grade`, `feature`, `catalogHash`, `catalogCount`,
    `endlessDeck` / `endlessDeckHash`, `surface`, `synthetic`,
    `heightAtCar`. Free Roam reads `ROAD_CATALOG` (empty → lift/grade 0),
    Endless reads the empty deck skeleton (lift/grade 0), Ring reports
    `world: 'circuit'` with zero lift/grade.
  - No authored world features: roads, terrain, rails, colliders,
    Free Roam sampling and Endless geometry are untouched; `airtimeDebug`
    reports `lift 0 / grade 0` on all real roads.
- **QA** (`scripts/qa-airtime.mjs`, new, `npm run qa:airtime`): 23 pure
  contract checks (constants, limits, smootherstep, legal/illegal shapes,
  zero ends, crest/tabletop/dip/roller/whoops profiles, out-object reuse,
  catalog sums, empty catalog, scrub/chip/compression, ballistic landing
  zone sizing, catalog/deck hashes and pinned values, Endless window
  determinism/gentle/slot arcs/noise) + 19 Chromium checks through the
  synthetic profile: Free Roam baseline, profile install/restore,
  deterministic 1/120 s `simStep` probes (crest 2/28/32 @160 & @215; crest
  1.8/26/34 @160 & @215; tabletop 3.2/43/8/55 @215; low-speed crest
  60/90/110 and tabletop 60/110 grounded; roller 0.9/45/45 and dip
  -1.2/30/30 no air at 160/215; whoops 0.8/40/40 double hop; trail
  standstill climb of steepest legal crest/tabletop; mid-air teleport
  reset; boost drain/regen gating; hard drop scrub/chip/floor/invuln;
  Endless deck skeleton in `airtimeDebug`).

## Synthetic profile measurements (RC-01 build, `simStep(1/120)`)

| Profile (stress profiles are out-of-catalog) | Vehicle / speed | Result |
|---|---|---|
| crest 2/28/32 | gt @160 (launch 159) | 0.792 s / 34.63 m, vy -6.65, scrub 1.89%, HP 100/100, 1 landing, 1 camera thump |
| crest 2/28/32 | muscle + boost @215 (launch 212) | 1.175 s / 66.16 m, vy -7.74, scrub 2.54%, HP 120/120 |
| crest 1.8/26/34 | gt @160 / muscle+boost @215 | 0.75 s / 32.8 m · 1.125 s / 63.44 m, HP clean |
| crest 2/28/32 | gt @60 / @90 / @110 | no air (max gap -0.01 / 0.03 / 0.06 m), crosses feature |
| tabletop 3.2/43/8/55 | muscle + boost @215 (launch 213) | 1.417 s / 79.47 m, vy -9.37, scrub 3.5%, HP 120/120 |
| tabletop 3.2/43/8/55 | gt @60 / @110 | no air (gap -0.03 / 0.03 m), crosses feature |
| roller 0.9/45/45, dip -1.2/30/30 | gt @160 / muscle+boost @215 | no air (max gap ≤ 0.18 m) |
| whoops 0.8/40/40 w4 | gt @160 / muscle+boost @215 | clean double hop 0.15 + 0.517 s (6.9 + 23.6 m) / 0.167 + 0.442 s (9.8 + 25.0 m) |
| steepest legal crest 2/26.8/33.2, tabletop 2.2/30/0/55 | trail from standstill | climbs to full lift, min 18 km/h on ramp, 0 air |
| stress dip -20/3/200 (hard drop) | gt @150 | 1.758 s / 70.3 m, vy -14.56, scrub 3.5%, chip 3 HP → 97/100 |
| same, HP set to 17 at 0.41 m / 1.75 s before touchdown | gt @150 | lands at 14.99 HP (15% floor), never wrecked |
| same, respawn-invulnerable | gt @150 | HP 100/100, no camera thump, scrub still 3.5% |

Other verified behaviours: transition sequence is always
`grounded→(launchPending→)airborne→landing→grounded` (one landing, no
chatter); `snapshot.airState`/`airborne` and `airtimeDebug` agree on every
step; mid-air `teleport` resets air state, `airTime`/`airDistance` and last
jump fields with no spurious landing; boost 0.72 held in air stays 0.72
(no drain) then drains after landing; boost 0.51 with no boost held stays
0.51 in air, receives the +0.32 clean-landing reward (→0.83) and regens on
the ground (→0.86 over the tail).

## Key contract hashes / pinned values

- `roadCatalogHash()` `c3ecb4a9034eb169` (catalog count 0);
  `ROAD_CATALOG_VERSION` 1; `ROAD_CATALOG` frozen & empty.
- `endlessDeckHash()` `e59fe6ea8e75e5fa`; `ENDLESS_DECK` constants frozen
  (seed `0x5eed1a7e`, period 1600, bridgePhase 760, bridgeSpan 680, free
  window 1440..2360, edgeMargin 80, first 420, gentleUntil 900, slotA
  1540, slotB 1960, jitter 60).
- `hashString('horizon')` `b78a2d1851c5cbd8`;
  `canonicalFeatureString({id:'rc-crest',kind:'crest',splineId:'highway',start:1200,ramp:28,top:0,down:32,height:2})`
  = `rc-crest|crest|highway|1200|28|0|32|2|0|`; `roadCatalogHash([that])`
  `17bcc9076e8ebdeb`.
- `maxAirDistance(216)` ≈ 100.80 m, `minLandingZoneLength(216)` ≈ 166.12 m.
- Endless slot jitter: (0,0) 20.8662, (0,1) 24.7977, (5,0) 11.3525,
  (5,1) 44.0692; `endlessDeckWindow(1000)`: slotAArc 1560.8661803789437,
  slotBArc 1984.7976705990732; `endlessDeckWindow(1600)`: slotBArc
  3574.772044545971.

## Verification

- `npm run check`: pass.
- `npm run check:worker`: pass.
- `npm run test:worker`: 2/2 pass.
- `npm run build`: pass — `assets/index-BhGRNbFQ.js` 1,434.29 kB /
  415.14 kB gzip + `assets/index-Cf9uQLX4.css` 159.85 kB / 29.24 kB gzip.
- `qa:airtime`: **42/42** checks (23 pure contract + 19 browser probes),
  0 console issues (preview `:4186`); log summary
  `AIRTIME QA PASS — 42 checks, 0 console issues`.
- Full serial local matrix on preview `:4186` (logs under
  `logs/rc01-local/`): `qa:handling` 9, `qa:crash` 11, `qa:pov` 106,
  `qa:damage` 52, `qa:smoke` pass, `qa:aaa` 22, `qa:lanes` 27, `qa:endless`
  19, `qa:sprint` pass, `qa:garage` 20 (first attempt hit a transient
  `page.goto` 30 s load timeout; passed cleanly on immediate rerun),
  `qa:circuit` 35/35, `qa:mobile` 20, `qa:roads` pass, `qa:solid` 79,
  `qa:preview` 21, `qa:visual` pass, `qa:race` 119/119 — every suite 0
  console issues.

## Rebase re-verification (`519532c` on `main` `7639ae2`, 2027-01-01)

- `npm run check`, `npm run check:worker`, `npm run test:worker` 2/2,
  `npm run build` pass — `assets/index-BLRtRGBm.js` 1,464.59 kB /
  423.91 kB gzip + `assets/index-BmC11Y7k.css`.
- `qa:airtime` **42/42**, 0 console issues (preview `127.0.0.1:4199`).
- Full serial matrix on the same build, every suite exit 0 with 0 console
  issues: `qa:handling` 9, `qa:crash` 11, `qa:pov` 106, `qa:damage` 54,
  `qa:smoke` PASS, `qa:aaa` 22, `qa:sprint` PASS, `qa:garage` 20,
  `qa:circuit` 35/35, `qa:preview` 21, `qa:mobile` 20, `qa:endless` 19,
  `qa:lanes` 27, `qa:visual` PASS, `qa:solid` 79, `qa:roads` PASS,
  `qa:audio` 35/35; `qa:race` (local wrangler) **133/133**.

## Not in RC-01 / next

- No authored Free Roam features, embankments/skirts, rails-following-lift,
  chevrons/signs, terrain changes, or `roadCharacterDebug` road queries
  (RC-02); no Endless deck/lift integration (RC-03); no air-time toast,
  air FOV, landing/wind audio or Sprint gate/record changes (RC-04); no
  perf/visual sweep (RC-05).
- Notes for RC-02/03: `whoops` exits into a counted hop (≥ 0.25 s at
  160/215 km/h) — landing zones must cover the section exit; tabletop
  legal height is capped by the 14% grade rule given ramp ≤ 45 m
  (≈3.36 m) and crest height by footprint ≤ 100 m (≈3.44 m); the catalog
  validator (`validateFeature`) should be run on every authored feature.
- Hard-landing chip damage is skipped for `serverDamage`/invulnerability
  (speed scrub still applies); `onLanding`/camera thump only fires for
  unsuppressed landings.
- Left as-is: boost landing reward for clean landings and trick boosts
  still apply on top of grounded regen.
