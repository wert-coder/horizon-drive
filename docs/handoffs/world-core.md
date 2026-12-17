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

## Wave 2 — terrain detail (task B2-02)

Status: done; `npm run check` and `npm run build` pass. Only
`src/world/terrain.ts` and this note were changed this wave. Public API,
`heightAt` / `normalAt` / `surfaceAt` math, road blending, mesh resolution,
far backdrop logic and the road-poke fix are unchanged.

### What changed

1. **Procedural detail map (`createDetailTexture`)** attached as
   `groundMat.map` alongside `vertexColors: true` (three multiplies
   map × vertex color). Seeded 512×512 canvas of seamless multi-octave value
   noise, normalized to the full 0.78–1.0 grayscale range.
   - Tileable: each octave samples a periodic lattice of `cells × cells`
     random values that wraps at its own period.
   - `RepeatWrapping`; `repeat = 200` ⇒ one 512² tile covers 20 m of ground
     (texture `u,v` from PlaneGeometry are 0..1 over the 4000 m plane).
   - `colorSpace = THREE.NoColorSpace`: the texture is a linear multiply mask,
     not a colour. Encoding it as sRGB would make three decode 0.89 → ~0.77
     linear and darken the world. With linear space the mean is ~0.889, about
     5% darker in display terms (sRGB gamma), so the world is not noticeably
     dimmed.
   - `anisotropy = 8` (three clamps to the GPU max), `generateMipmaps = true`,
     `minFilter = LinearMipmapLinearFilter`, `magFilter = LinearFilter`.
   - Measured pixels: min 0.780, max 1.000, mean 0.889, grayscale + opaque.
     Seam step matches interior neighbor steps (tiles cleanly).

2. **Richer vertex colors (`groundColor`)**:
   - Added a second ~950 m low-frequency fbm (`patch`, freq 0.00105) per
     vertex: positive patches blend grass toward `GRASS_LUSH` (weight 0.55),
     negative patches toward `GRASS_DRY` (weight 0.5), on top of the existing
     mid-frequency dark/light grass mix.
   - Dirt on slopes is now modulated by dryness
     (`dirt * (0.7 + 0.18 * dry)`), and a subtle warm/cool macro tint
     (`±4.5%` red/blue, ±0.9% green from `patch`) adds mid-distance colour
     variation before rock/snow.
   - Rock uses new `ROCK_DARK` 0x6e706b → `ROCK_LIGHT` 0x98988f strata
     mixed by `n` and `patch` (no more flat single gray).
   - New subtle snow caps: `SNOW_COLOR` 0xe4ecf2 on ground above
     `smoothstep(128, 152, y + n*8)` where slope is moderate
     (`1 - smoothstep(0.2, 0.36, slope)`), broken up by `patch`
     (`0.6 + 0.4 * patchFactor`) and lerped at max 0.9. Only outer-rim peaks
     (>128 m, outside the drivable centre) get snow; steep rock faces stay
     exposed. In the playfield 949 of 8,988 vertices above 128 m classify as
     snow-tinted.
   - Sand basins and steep/high rock logic unchanged in thresholds.

### New constants (tuning knobs)

| Constant | Value | Effect |
|---|---|---|
| `DETAIL_SIZE` | 512 | detail canvas resolution |
| `DETAIL_REPEAT` | 200 | tiles across the 4000 m plane (20 m per tile) |
| `DETAIL_MIN` / `DETAIL_MAX` | 0.78 / 1.0 | multiply shade range |
| `DETAIL_ANISOTROPY` | 8 | grazing-angle sharpness (clamped by GPU) |
| `DETAIL_OCTAVES` | 8/.5, 16/.27, 32/.15, 64/.08 | periodic lattice cells + weights |
| detail PRNG seed | `0x7e11a5` | deterministic noise layout |
| `GRASS_LUSH` | 0x3c6a2e | lush green patch tint |
| `GRASS_DRY` | 0x99985e | sun-bleached yellow-green patch tint |
| `ROCK_DARK` / `ROCK_LIGHT` | 0x6e706b / 0x98988f | rock strata range |
| `SNOW_COLOR` | 0xe4ecf2 | cool white snow |
| patch frequency | 0.00105 | ~950 m grass/tint patches |
| snow line | 128..152 m (with `n*8`) | peak snow ramp |
| snow slope fade | 0.2..0.36 | only moderate-slope snow |

### Verification (wave 2)

- `npm run check` and `npm run build` pass (the latter after a concurrent
  `sky.ts` edit by another agent settled; no files outside my ownership were
  touched).
- Harness (`worldproto/harness.ts`, with a `createImageData/putImageData`
  canvas stub) re-ran all wave-1 assertions unchanged: 7 splines, spawn
  0.02 m, ground height range −26..172 m, poke 42/62,221 worst 0.14 m,
  `heightAt` ≈ 0.0013 ms, `closest` ≈ 0.0004 ms. Texture assertions: 512×512,
  repeat 200, anisotropy 8, RepeatWrapping, NoColorSpace, mipmaps,
  min/max/mean 0.780/1.000/0.889, grayscale, seam ≈ interior step. Vertex
  colors non-flat with both lush and dry grass and snow on high peaks.
- Headless software renders (perspective rasterizer, vertex colors × detail
  map, ACES + sRGB, simple sun/sky lighting) in the scratch workspace:
  `wave2_day.png`, `wave2_sunset.png` (same viewpoint), `wave2_close_day.png`
  (grass detail), `wave2_peaks.png` (rock strata + snow caps). Not committed.
  These are approximations of engine lighting, not a substitute for the
  in-browser look.

### Tradeoffs / notes

- **Boot cost:** Terrain constructor ≈ 294 ms (was ~220 ms) and `setRoads`
  ≈ 231 ms (was ~200 ms) in node. The added cost is the 512² × 4-octave
  texture generation (~30–50 ms) plus one extra 2-octave fbm per vertex
  during the two color repaints. Runtime `heightAt`/`normalAt`/`surfaceAt`/
  road query perf is unchanged. If boot cost matters, reduce
  `DETAIL_OCTAVES`/size or reuse `n` for the patch term.
- **Detail repeat:** 200 tiles × 20 m; noise is stochastic enough that no
  obvious repetition was visible in the render, but if tiling shows on long
  straight highway views, lower `DETAIL_REPEAT` (larger tile) or add a
  second large-scale map. `DETAIL_REPEAT` stays in the requested 180–220
  range.
- **Multiplier darkening:** mean linear 0.889 ≈ 5% display darkening after
  sRGB output; still reads bright in the day render. Raise `DETAIL_MIN` to
  0.82 if a brighter world is preferred (slightly less grain contrast).
- **Snow scope:** only peaks above ~128 m (outer rim/far edge in the
  playfield and the far backdrop); the drivable centre is snow-free. The
  far ring shares `paintGeometryColors` so it gets matching snow and strata,
  but it has no UVs and does not use the detail map (intentional; keeps
  backdrop logic untouched).
- **Memory / lifecycle:** `createDetailTexture` allocates a temporary
  `Float32Array` (512²) during construction and holds one 512² RGBA canvas
  texture on the ground material; no dispose added (same single-boot
  lifecycle as before).
- **Harness note:** in Node, the terrain now calls
  `ctx.createImageData` / `ctx.putImageData`; any headless harness must stub
  them (browser Canvas2D has both natively).

## Wave 3 — AAA road/terrain overhaul (current)

Status: source complete; `npx tsc --noEmit` clean; the custom headless harness
passes every check. No commits, and no `npm run build` / `preview` / `qa` was
run (task rules). Only `src/world/roads.ts`, `src/world/terrain.ts` and this
note belong to this work; the rest of the tree has other agents' uncommitted
changes.

### Roads (`src/world/roads.ts`)

- `RoadHeightSample` now has `bedCarve`; `roadHeightNear()` returns the drive
  surface (asphalt top) plus the depth the rendered terrain mesh must be sunk
  beneath it. `heightAt`, `surfaceAt`, traffic and the car all read the same
  surface.
- Added exact drawn-triangle queries (`ribbonHeightAt` / `ribbonSurfaceAt`) so
  the drive height follows the visible asphalt triangles, including connector
  junction tilts and the ribbon diagonal split. `ribbonHeightAt` is used by
  `roadHeightNear`; `ribbonSurfaceAt` also lets junction code compare against
  the loop's actual drawn surface.
- Junction geometry now warps the whole connector cross-section to the loop's
  local height field near each end, then clamps connector asphalt edges below
  the loop's drawn triangles anywhere the two ribbons overlap. The uphill
  connector shoulder is no longer buried by the loop verge; connector asphalt
  is guaranteed at least 5 mm under loop asphalt in the overlap.
- `adoptLoop` only adopts a loop surface when the query is inside the loop's
  actual paved half-width. Previously a point just outside the loop edge could
  report the loop's `distance`/`halfWidth`, misclassifying a connector
  centerline as dirt.
- Vertical stack: asphalt top +0.06, shoulder inner +0.04, shoulder outer
  +0.03, rendered ground = drive surface − `BED_CARVE` (0.24). Connector
  asphalt/shoulder sit 1 cm lower. `SHOULDER_OUTER_LIFT` was raised from 0.015
  to 0.03 so the coarse 10.4 m terrain mesh (which can overshoot the analytic
  verge by ~2.4 cm) cannot bury the gravel edge.
- `FLAT_VERGE = 17`, `BLEND_SHOULDER = 10`; connector junction blend
  `JUNCTION_BLEND_IN = 24`, `OUT = 90`, `MATCH_OUT = 90`. The flat verge
  exceeds the 14.7 m terrain-cell diagonal plus the 2.2 m shoulder.
- Grade limiting runs on the sampled centerline: cyclic forward/backward
  limiter for closed loops, pinned-endpoint limiter for connectors, with the
  junction shelf locked so the limiter cannot drag it down. Sampled grades:
  highway 5.5%, mountain 9.0%, town 7.5%, connectors 6.8 / 8.0 / 4.0 / 8.0%.
- Road visuals: per-style/per-width procedural asphalt `CanvasTexture`
  (1024×1024, aggregate + tire wear, markings baked from physical lane
  offsets), arc-length V, anisotropy 16, shared gravel/concrete textures,
  cached materials by style+width. Highway gets four lanes with dashed white
  dividers and solid edges; town/rural get two lanes with dashed white center;
  mountain gets double yellow. Shoulders are three-column ribbons with a
  0.45 m skirt; the town loop has a 0.28 m concrete curb with dropped-curb gaps
  around connector mouths. `dispose()` releases geometries, materials,
  textures and the spatial grid and is idempotent.

### Terrain (`src/world/terrain.ts`)

- The western massif now sits inside the mountain loop
  (`MASSIF_X/Z = -580/-330`, radii 230×270) so the road wraps its base instead
  of climbing the crags; the secondary ridge moved west
  (`RIDGE_X/Z = -1450/-900`). Mountain-loop natural range is now about
  −16…25 m, keeping the 9% road profile to ~4.6 m fill / 10.2 m cut.
- The rendered ground mesh is carved by `bedCarve` under road ribbons;
  `heightAt` remains the drive surface. Dirt/dust tint uses edge-relative
  `roadDist = near.distance - near.halfWidth`, so it follows every road width.
- Snow, rock strata, far-ring seam and vertex-color logic were rechecked; the
  far ring still shares the playfield boundary vertices.

### Verification (custom harness, temp workspace only)

- 7 splines with ids/widths 14/10/9/10/10/10/10, closed flags, finite samples;
  spawn `connector-origin` at 0.036 m, `heightAt(0,0) = 4.698`,
  `surfaceAt(0,0) = asphalt`.
- 15 road meshes, 66,714 triangles, 4 asphalt textures (1024², anisotropy 16),
  gravel 256², concrete 128×256; town curb top normals all upward.
- Terrain: 148,225 ground vertices, y ∈ [−25.6, 257.0], 17,934 snow-tinted
  vertices, far seam max |dy| 0.0001 m.
- Asphalt vs rendered terrain: 0 samples below, min clearance +0.052 m.
- Shoulder top vs rendered terrain: 0 samples buried below −2 cm, min −0.009 m.
- Drive height vs drawn asphalt mesh: max 0.013 m.
- Connector asphalt vs loop asphalt (custom probe): 0 pokes, min +0.005 m.
- Build: terrain ≈ 600 ms, roads ≈ 500 ms, `setRoads` ≈ 442 ms.
  Runtime: `heightAt` ≈ 2.69 µs, `closest` ≈ 1.99 µs, `surfaceAt` ≈ 10.24 µs.
- `roads.dispose()` and `terrain.dispose()` are idempotent and detach groups.

### Notes / next steps

- The harness's `meshTopAt` originally had a barycentric vertex swap that
  overstated the drive/asphalt mismatch; it was corrected to use explicit
  triangle barycentrics before the final numbers above.
- Near a junction, `surfaceAt` can legitimately report `asphalt` just outside
  one road's edge where another road's pavement overlaps. The probe's
  "edge+0.5 should be dirt" expectation only holds away from junctions.
- `loopAsphaltSurface` assumes loop ribbons are built before connectors (true
  for the current spline order: three loops, then four connectors). If that
  order changes, prebuild loop ribbons or fall back to centerline heights.
- Connector grades max out at 8.0% (mountain 9.0%); still drivable, but worth a
  browser drive-through. A visual pass for lane-line scale, asphalt brightness,
  curb gaps and junction seams is still recommended.
- If road build time matters, the main new cost is repeated
  `nearestOnSpline`/`ribbonSurfaceAt` calls during connector ribbon building;
  cache per-column loop queries or only run the exact clamp in the junction
  zones.

