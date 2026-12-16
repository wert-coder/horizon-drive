# Handoff — world core (terrain + roads)

Status: done (source complete; `npm run check` and `npm run build` green; not committed).
Owned files: `src/world/terrain.ts`, `src/world/roads.ts`, `docs/handoffs/world-core.md`.

No other files were modified by this work. `main.ts`, `core/types.ts`,
`docs/TASKS.md` and `docs/STATE.md` were left untouched (other agents had
uncommitted changes in the tree).

## Built

### `Terrain` (`src/world/terrain.ts`)
- 4000 × 4000 m playfield centered on the origin, Y up, one
  `PlaneGeometry(4000, 4000, 384, 384)` ground mesh with vertex colors, plus a
  cheap square-annulus far backdrop from ±2000 to ±5600 m.
- Analytic heightfield (no mesh interpolation in `heightAt`):
  seeded 2D simplex noise (`0x5eed1234`, local mulberry32 permutation, no
  external noise package), fbm + ridged fbm, domain warp, rolling hills,
  medium/fine detail, three broad Gaussian landforms, a quiet shelf under the
  outer highway ring, and 120–160 m ridged mountains climbing toward the edge.
- Central ~1500 m radius is gentle and drivable; the highway shelf keeps the
  ring's surroundings calm. Measured ground height range: −26 .. +172 m inside
  the playfield.
- `heightAt` blends natural terrain toward the nearest leveled road surface
  using `RoadBlendQuery.roadHeightNear`: weight 1 across the paved width plus a
  10 m flat verge, then a smooth 4.5 m shoulder falloff. `Terrain` keeps one
  reused `RoadHeightSample` scratch object, so sampling is allocation-free.
- `normalAt` uses central differences (`NORMAL_EPS = 1.5 m`) and writes into a
  caller-provided vector. `surfaceAt`: asphalt inside the paved half-width,
  dirt above slope 0.34, sand below −9.5 m, grass otherwise.
- Vertex colors by height/slope/noise: patchy grass, sandy basins, dry dirt
  slopes, exposed rock on high/steep ground, subtle value variation.
- Far backdrop shares the playfield edge vertices (no seam), zero uplift at
  r ≤ 2100, then rising ridges out to ±5600 m. Bounds y 63 .. 276 m.
- `setRoads()` re-displaces the ground mesh and repaints normals/colors.
  Called once at boot (~200 ms in node; fine for a loading step).
- Scene names: `terrain` (group), `terrain-ground`, `terrain-far`.

### `Roads` (`src/world/roads.ts`)
- Deterministic network, no `Math.random` in layout:
  - `highway` — closed, width 14 m, 60 control points,
    `r = 1320 + 45·sin(3a+0.7) + 22·sin(5a+2.1)`, length ≈ 8332 m.
  - `mountain` — closed, width 10 m, 56 points, ellipse center (−580, −330),
    radii 500 × 600 with a ±5% three-lobe wobble, length ≈ 3485 m.
  - `town` — closed, width 9 m, 30 points, center (250, 520),
    `r = 360 + 35·sin(3a+1.4) + 20·sin(2a)`, length ≈ 2317 m.
  - Connectors, all width 10 m: `connector-origin` (town → highway through the
    origin, near-straight, ≈1670 m), `connector-north` (mountain → highway,
    ≈266 m), `connector-west` (mountain → town, ≈354 m), `connector-east`
    (town → highway, ≈857 m).
- Everything stays inside ±1700 m (actual max |x| 1369 m, |z| 1366 m).
- Closed loops use centripetal Catmull-Rom; elevations are sampled from
  `terrain.baseHeightAt` (natural height, so construction does not depend on
  `setRoads`), smoothed with two circular moving-average passes, then 12
  gradient-clamp passes (`maxGrade` 5.5% highway, 9% mountain, 7.5% town,
  8% connectors).
- Connectors are densified to 60 m spacing, endpoints snapped onto the target
  loop samples, height-eased toward loop elevation within 8 m and blended out
  to 70 m, one interior smoothing pass, then grade-clamped. Final curve is
  sampled at ~3 m arc-length spacing (`ROAD_STEP`).
- Junction treatment: connector centerlines follow the loop height for the
  first/last 60 m, and connector ribbons overlap 3 m under the loop asphalt at
  a 1 cm lower lift (`JUNCTION_OVERLAP`, `CONNECTOR_ASPHALT_LIFT`). The loop
  pavement always wins; no gaps or z-fighting in top-down checks.
- Meshes: asphalt ribbon (2 vertices per sample, UV V in 12 m lane repeats),
  two gravel shoulder strips (2.2 m wide, inner edge tucked under the asphalt),
  procedural 256×512 lane texture (aggregate, wear bands, edge lines, dashed
  center line) and 128×128 gravel texture, both generated with a seeded PRNG
  at construction. Closed loops duplicate the wrap column so V does not jump at
  the seam. Names: `roads` (group), `road-<id>`, `road-shoulders-<id>`.
- Uniform 20 m spatial hash (`205 × 205` cells, key `ix·512 + iz`, value packs
  spline + sample index) for `closest` / `roadHeightNear`; queries with
  `maxDistance > 120 m` brute-force all samples (spawn uses 6000 m, once).
  Segment refinement gives sub-sample accuracy (worst 0.21 m vs. brute force).
- `closest` allocates a fresh `RoadHit` (per contract); `roadHeightNear`
  accepts an optional `out` and is allocation-free when reused.
- Road ids `highway` / `mountain` / `town` are what `traffic.ts` expects;
  spawn tangent at the origin connector gives a valid yaw.

## Public API / signatures kept

`Terrain` (`src/world/terrain.ts`):
- `readonly size: number` (4000)
- `readonly group: THREE.Group`
- `constructor(scene: THREE.Scene)`
- `setRoads(roads: RoadBlendQuery | null): void`
- `heightAt(x: number, z: number): number`
- `normalAt(x, z, out?: THREE.Vector3): THREE.Vector3`
- `surfaceAt(x, z): SurfaceType`
- added `baseHeightAt(x, z): number` — natural height without road blending,
  used by `Roads` to build road profiles before `setRoads` exists.

`Roads` (`src/world/roads.ts`):
- `readonly splines: RoadSpline[]`
- `readonly group: THREE.Group`
- `constructor(scene: THREE.Scene, terrain: Terrain)`
- `closest(x, z, maxDistance = 50): RoadHit | null`
- added `roadHeightNear(x, z, out?: RoadHeightSample): RoadHeightSample | null`

Added types (imported type-only by `Terrain`, so no runtime cycle):
- `RoadHeightSample { height, weight, distance, halfWidth }`
- `RoadBlendQuery extends RoadQuery { roadHeightNear(...) }`

## Tuning knobs

### Terrain (`src/world/terrain.ts`)
| Constant | Value | Effect |
|---|---|---|
| `WORLD_SIZE` / `TERRAIN_SEGMENTS` | 4000 m / 384 | playfield + ground mesh resolution (10.4 m cells) |
| `FAR_HALF` / `FAR_LAYERS` | 5600 m / 10 | horizon backdrop extent and radial resolution |
| `NOISE_SEED` | `0x5eed1234` | all terrain noise |
| `WARP_AMOUNT` / `WARP_FREQ` | 50 m / 0.00085 | domain warp strength |
| `ROLLING_AMP` / `FREQ` | 15 m / 0.00105 | broad rolling ground |
| `HILL_AMP` / `FREQ` | 26 m / 0.00058 | hills, masked 220–1400 m radius |
| `DETAIL_MID` / `DETAIL_FINE` | 3.2 m / 0.7 m | local detail, damped on the highway shelf |
| `SHELF_IN..OUT` | 1140..1490 m | quiet band around the outer ring |
| `MOUNTAIN_IN..FULL` | 1420..2000 m | edge mountain ramp |
| `MOUNTAIN_BASE` / `RIDGE` | 58 / 84 m | edge mountain height |
| `NORMAL_EPS` | 1.5 m | normal central-difference step |
| `SAND_HEIGHT` / `DIRT_SLOPE` | −9.5 m / 0.34 | surface classification |

### Roads (`src/world/roads.ts`)
| Constant | Value | Effect |
|---|---|---|
| `ROAD_STEP` | 3 m | spline sample spacing (also query segment size) |
| `FLAT_VERGE` | 10 m | flat terrain beyond the asphalt; hides mesh pokes |
| `BLEND_SHOULDER` | 4.5 m | smooth falloff back to natural terrain |
| `ASPHALT_LIFT` | 0.07 m | asphalt above leveled centerline Y |
| `SHOULDER_INNER/OUTER_LIFT` | 0.05 / 0.02 m | gravel strip slope away from asphalt |
| `SHOULDER_WIDTH` | 2.2 m | gravel strip width |
| `CONNECTOR_ASPHALT_LIFT` | 0.06 m | connector sits 1 cm under loop pavement |
| `JUNCTION_OVERLAP` | 3 m | connector tuck under loop asphalt |
| `JUNCTION_MATCH_OUT` | 60 m | connector follows loop height near junctions |
| `JUNCTION_BLEND_IN/OUT` | 8 / 70 m | connector height easing during construction |
| `CONNECTOR_SPACING` | 60 m | densified connector control points |
| `CELL_SIZE` / `MAX_GRID_RADIUS` | 20 m / 120 m | spatial hash cell size; brute-force beyond |

## Verification (headless)

`npm run check` and `npm run build` pass. An esbuild + node harness imported the
real modules (with a stubbed 2D canvas) and asserted:

- 7 splines with expected ids, widths (14/10/9/10/10/10/10) and closed flags;
  all positions/heights finite; network bounds ≤ 1369 m.
- Spawn: `roads.closest(0, 0, 6000)` returns `connector-origin` at 0.02 m;
  `heightAt(0,0) ==` road height; `surfaceAt(0,0) == 'asphalt'`;
  `normalAt(0,0)` points up.
- Terrain flat inside asphalt + 10 m verge; shoulder falloff smooth.
- `closest` vs. brute-force sample search: worst distance delta 0.21 m.
- Poke test of all asphalt vertices against the rendered 384² ground mesh:
  42 of 62,221 samples > 2 cm, worst 0.14 m (mountain loop near the west
  junction); per-road worst: highway 0.05, mountain 0.14, town 0.05,
  origin 0.06, north 0.06, west 0.00, east 0.01 m.
- Perf: `heightAt` ≈ 0.0013 ms, `closest` ≈ 0.0004 ms over 162k queries.
- Construction in node: Terrain ≈ 220 ms, Roads ≈ 35 ms, `setRoads` ≈ 200 ms.

Top-down software renders of the actual meshes (`actual_full.png`,
`u_junction_*.png` in the scratch workspace) confirmed the layout and junction
continuity. No in-browser drive-through was performed; a visual pass for
material lighting/aliasing is still recommended.

## Known issues / notes

- **Steep connector grades.** Measured max sampled grades: mountain 9.8%,
  origin 8.6%, north 9.0%, east 8.5% — slightly above the 8–9% control-point
  clamp. The final centripetal Catmull-Rom resampling overshoots the clamped
  control profile, and junction height matching pulls connector ends toward
  loop elevation. Drivable, but the mountain loop and origin connector are the
  steepest places.
- **Rare asphalt/shoulder burial.** 42 / 62,221 asphalt samples (0.07%) sit
  > 2 cm under the rendered ground mesh, worst 0.14 m. Gravel shoulders can be
  buried up to ~0.34 m at a few steep spots. `FLAT_VERGE = 10 m` is the
  smallest value that keeps the coarse 10.4 m terrain triangles out of the
  highway; raising it to 12 m reduces shoulder burial but not the worst asphalt
  poke. These are localized and mostly hidden by the gravel strip.
- **Junction seams.** Connector ribbons deliberately overlap 3 m under loop
  asphalt and sit 1 cm lower, so the loop surface wins. Top-down renders show
  continuous pavement; a faint seam may still be visible at grazing angles
  where the surfaces meet, but there is no gap or z-fighting.
- **Height sampling is analytic.** The car/traffic sample `heightAt`, while the
  drawn ground mesh is a 10.4 m grid; between vertices the visual surface can
  differ slightly from the sampled height. This is expected for a heightfield
  and is why the road corridor has a flat verge.
- **Boot cost.** `Terrain` constructor + `setRoads` do ~20k × 2 analytic
  height samples; measured ~420 ms total in node. If boot time matters, the
  biggest lever is reducing the verge/rebuild cost, not the road build.
- **No `dispose()`.** The frozen contracts do not require it; recreating
  `Terrain`/`Roads` would leak GPU resources. Fine for a single boot.
- Textures use `document.createElement('canvas')`; no external assets or
  network calls. Road layout is fully deterministic.

## Suggested next steps

1. Run the game in a browser and check road material brightness, lane-line
   scale, and shoulder appearance under the sunset sky/fog.
2. Drive the mountain loop and the origin connector to judge whether 9–10%
   grades feel acceptable; lower `mountain.maxGrade` / connector `maxGrade` if
   not.
3. If shoulder burial is distracting, raise `FLAT_VERGE` to 12 m and re-run the
   poke check; expect ~0.34 m worst shoulder burial (down from ~0.56 m at
   10 m), with the worst asphalt poke unchanged at ~0.14–0.18 m.
4. Props/traffic owners can rely on `surfaceAt`, `heightAt`, `normalAt`,
   `closest`, and the `highway`/`mountain`/`town` ids.
