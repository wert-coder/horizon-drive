# Handoff — world-dressing

Status: done (props + sky implemented, typecheck/build green, visually verified
in headless Chromium with the game's bloom composer).

Files: `src/world/props.ts`, `src/world/sky.ts` (exclusive ownership).

## Built

### Props (`PropSystem implements ColliderWorld`)

- Deterministic mulberry32 streams per subsystem (trees, rocks, posts, town,
  streetlights, facade canvases). No `Math.random()` in world layout.
- **Trees** — 3 instanced variants built from merged, vertex-coloured geometry:
  - `pineTall`: trunk + 4 stacked cones (~10 m base height)
  - `pineShort`: trunk + 3 cones (~6.5 m)
  - `broadleaf`: trunk + 5 icosahedron blobs (~6.5 m)
  - Target 3000 instances (24000 attempts max). Rejects `normalAt.y < 0.78`,
    roads (`distance < width/2 + 8`), and building footprints. Density peaks at
    mid elevation (normalised to the sampled height range) and fades to 12 %
    above y = 70 m.
- **Rocks** — 3 instanced distorted low-poly variants (icosahedron detail 1,
  dodecahedron, squashed icosahedron). Target 380, rejects slopes
  `normal.y < 0.62` and roads (`width/2 + 5`). Occasional 1.6–3 m boulders.
- **Delineator posts** — every 35 m on both sides at
  `width/2 + 1.2 m` for every spline. Instanced white posts + instanced
  emissive amber reflectors aimed at the road (bloom friendly).
- **Town** — picks the spline whose id contains `town`, else the spline with a
  sample nearest the origin. 24–36 buildings placed at facade setback
  `width/2 + 7..14 m` (centre pushed back by half depth), yawed to face the
  road, grounded at the lowest footprint corner (skips slopes > 4 m across the
  footprint). Footprints 8–18 m, heights 6–26 m, flat roofs. Five shared
  facade materials built from generated 128² canvas tiles (2 window bays × 2
  floors, warm emissive windows, some unlit) with per-building UV repeats.
  Box indices are regrouped into walls + roof so each building costs 2 draw
  calls. 47-ish instanced streetlights (dark poles + emissive globes, no real
  lights) alternate sides every 42 m.
- **Colliders** — spatial hash, 24 m cells, records inserted into every cell
  their circle bbox touches. Trees r 0.7–1.2, rocks ≈0.85 × horizontal scale,
  buildings 0.8 × half-diagonal, posts/streetlights 0.3. `queryNear` reuses a
  per-record query stamp for dedup, so it allocates nothing beyond pushing
  existing refs into `out`.
- **Empty roads** — nature still scatters; no posts/town. Verified.
- `readonly stats` exposes counts (trees, rocks, posts, buildings,
  streetlights, colliders) for HUD/debug/orchestrator checks.

### Sky (`SkySystem`)

- Gradient dome (sphere r 4600, `BackSide` ShaderMaterial, depthWrite off,
  renderOrder -1000, follows the player). Zenith/horizon/ground uniforms,
  stylised sun disc + broad sunset halo, moon disc + halo, night airglow, and
  output-space dithering. Includes `tonemapping_fragment` /
  `colorspace_fragment` so it matches both the composer path and the direct
  low-quality path.
- **Stars** — 1500 additive `Points` on a r 4200 sphere, deterministic
  positions/colours, fade in with night factor, slow Y rotation.
- **Sun path** — angle `(t − 6) / 24 · 2π`: sunrise 06:00, noon 12:00, sunset
  18:00, midnight 00:00. Moon direction is roughly anti-sun with a small
  offset.
- **Lighting** — one `DirectionalLight` (`sunLight`) with 2048² shadow map,
  ortho ±95 m, near 1 / far 700, bias −0.00025, normalBias 0.03. Position =
  player + lightDir · 320, target = player (follows every frame; Y clamped to
  0.09 to avoid degenerate horizontal shadows). Sun by day, dim blue moon by
  night; intensities cross-fade near the horizon so the swap is invisible.
  `HemisphereLight` colour/intensity follows the palette.
- **Fog** — follows the palette horizon (`Fog`, near 250→210, far 2600→2180 at
  full night). `scene.background` follows the horizon colour.
- `setTime` applies immediately (uses last known player pos; guarded against
  NaN/Infinity). `setDayLength(seconds)` sets real seconds per 24 h; 0 or
  non-finite freezes. `update(dt, pos)` advances time and applies everything
  with zero allocations (uniform writes, colour lerps, matrix updates only).

## Public API kept

```ts
new PropSystem(scene, world, roads)   // ColliderWorld
props.queryNear(x, z, radius, out)    // fills out, returns it
props.group, props.stats

new SkySystem(scene)
sky.timeOfDay, sky.sunLight
sky.setTime(hours), sky.setDayLength(seconds), sky.update(dt, playerPos)
```

`main.ts` wiring unchanged; no other files touched.

## Key constants (tuning knobs)

| Constant | Value | Notes |
| --- | --- | --- |
| `CELL_SIZE` | 24 m | collider hash cell |
| `TREE_TARGET` / `TREE_MAX_ATTEMPTS` | 3000 / 24000 | total across 3 variants |
| `TREE_ROAD_CLEARANCE` | 8 m | beyond road half-width |
| `TREE_MAX_SLOPE_NORMAL_Y` | 0.78 | steep-slope rejection |
| `ROCK_TARGET` | 380 | 300–450 band |
| `ROCK_ROAD_CLEARANCE` | 5 m | |
| `POST_SPACING` / `POST_LATERAL_OFFSET` | 35 m / 1.2 m | |
| `TOWN_MIN/MAX_BUILDINGS` | 24 / 36 | |
| `TOWN_CLEARANCE` | 16 m | tree/rock clear corridor along town road |
| `TOWN_LIGHT_SPACING` / `TOWN_LIGHT_LATERAL` | 42 m / 3.4 m | |
| `SEED_*` | fixed | determinism; changing re-rolls layout |
| `SUN_DISTANCE` / `SHADOW_EXTENT` / `SHADOW_FAR` | 320 / 95 / 700 | |
| `STAR_COUNT` | 1500 | 1200–1800 band |
| palette keys | 10 keyframes | `createPalette()` in `sky.ts` |
| fog | 250→210 near, 2600→2180 far | night lerp |

## Verification

- `npm run check` and `npm run build` pass.
- Headless Chromium (Brave) WebGL renders: title screen through the real
  bloom composer, plus standalone town/street scenes at noon, 17:30, 18:00,
  00:00 and 06:12. 0 console errors, 0 shader errors.
- Town view: 87 draw calls, ~626 k triangles (main pass) with 3000 trees, 380
  rocks, 36 buildings, 528 delineator posts.
- Fake-world smoke test: 3000 trees / 380 rocks / 528 posts / 36 buildings /
  47 streetlights; deterministic rebuild matches matrices; empty-spline build
  has nature only; every sampled collider is returned by `queryNear` at its
  centre with no duplicate refs.

## Known issues / risks

- Building count can land below 24 if the town spline is short or the terrain
  rejects many slots (two candidate slots per target building; no infinite
  retry). Flat test terrain reaches 36.
- Buildings are single boxes; windows repeat identically on all four walls and
  there are no doors/awnings/roof furniture yet.
- Tree/rock instanced meshes span the whole 4 km world, so their bounding
  spheres never cull: all instances are submitted every frame and in the
  shadow pass. Chunking into e.g. 4×4 instance groups is the next perf lever
  if needed.
- `PropSystem` assumes `roads.splines` is populated at construction (it is in
  `main.ts`) and that spline sample `distance` values are monotonically
  increasing (per the frozen contract).
- The directional light is named `sunLight` but doubles as moonlight at night.
- Night windows sit just below the bloom threshold (soft glow only);
  streetlights and delineator reflectors are the deliberate bloom accents.
- Town corridor clearance means the forest opens up ~16 m either side of the
  town road, plus a 2 m margin around building footprints.

## Suggested next steps

1. Once world-core lands, sanity-check the town spline id/width and building
   setback on the real terrain; adjust `TOWN_MIN/MAX_BUILDINGS` or
   `TOWN_CLEARANCE` if the town reads sparse or the clearing feels too wide.
2. If frame time suffers, split tree/rock InstancedMeshes into spatial chunks
   (4×4) so frustum/shadow culling can skip most instances.
3. Consider a small roof parapet/AC boxes and a second window pattern to break
   up facade repetition.
4. Optional: tie window emissive intensity to `SkySystem.timeOfDay` (needs an
   orchestrator-level link) if daytime windows read too "lit".
5. Optional: add water/shore-aware scatter and cluster trees into groves for a
   more authored look.

## Wave 2 — clouds

Status: done. Procedural cloud layer added to `src/world/sky.ts`; `props.ts`
untouched in this wave. `npm run check` and `npm run build` pass.

### Built

- **One draw call, no new mesh.** Clouds extend the existing `SKY_FRAG`
  fragment shader on the sky dome (still a single `BackSide` sphere with
  `depthWrite: false`, `renderOrder = -1000`, following the player). No extra
  geometry, material or scene object.
- **Shape.** Direction is projected onto a virtual cloud plane
  (`dir.xz / (dir.y + 0.2) * 0.6`); two 4-octave value-noise `fbm` layers
  (`n1` + rotated `n2` at 2.13× frequency) combine 70/30, contrast-shaped
  (`(shape − 0.5) · 1.32 + 0.5`), then soft-thresholded with
  `smoothstep(0.48, 0.72)`. A height band mask
  `smoothstep(0.02, 0.14, h) · (1 − smoothstep(0.52, 0.95, h))` keeps the
  horizon and zenith sparse and the mid-sky dense. The existing output-space
  dither after `tonemapping_fragment` / `colorspace_fragment` also dithers the
  clouds, so there is no banding in either render path.
- **Drift.** `SkySystem` keeps a scalar `cloudTime` advanced in `update(dt)` by
  `dt` (wrapped at `CLOUD_TIME_WRAP`), independent of `dayLength`, and frozen
  when `dt <= 0`. `uCloudTime` is multiplied by `uCloudDrift` (a preallocated
  `Vector2`) in the shader. Layer 2 scrolls in a different direction/speed for
  parallax. No per-frame allocations: scalar + existing scratch colour writes
  only.
- **Colour by time of day.** Each of the 10 palette keyframes now also carries
  `cloudLit`, `cloudShade`, `cloudRim` (linear `THREE.Color`) and
  `cloudOpacity`, lerped in `samplePalette`:
  - Noon: white lit tops, cool blue-grey shaded bases, opacity 0.78.
  - Sunrise / sunset: peach/orange-pink lit clouds with purple-grey shadow,
    warm orange rim (`cloudRim`) toward the sun, opacity 0.72–0.82.
  - Dusk: violet clouds dimming, opacity 0.58.
  - Night: dark blue-grey bodies (`#34486e` / `#0f1828`), pale moonlit rim
    (`#a8c0f0`) on edges facing the moon, opacity 0.46.
- **Shading.** `mix(cloudShade, cloudLit, density)` with a `0.92 + 0.16·n2`
  internal texture, undersides darkened toward the horizon, a small warm
  `uSunColor` kiss on the sun-facing side, and an edge rim
  (`cloud·(1−cloud)·3.6`) weighted by `pow(dot(dir, sunDir), 6)·sunVis` plus
  `pow(dot(dir, moonDir), 10)·moonVis`.
- **Compositing order.** Base gradient → sun halo → airglow → clouds → sun disc
  → moon disc → tone-map/colour-space → dither. Mixing clouds before the discs
  keeps the sun and moon readable through the layer (confirmed at 17:51), while
  the halo and warm horizon gradient stay behind the clouds. Stars are additive
  `Points` drawn after the dome, so they still read over the night cloud layer.
- **Both render paths.** `SKY_FRAG` still writes `gl_FragColor` before
  `#include <tonemapping_fragment>` and `#include <colorspace_fragment>`; the
  clouds therefore render identically through the bloom composer and the direct
  low-quality path (no-ops in the composer's linear HDR target).

### Cloud tuning knobs

| Knob | Value | Where | Notes |
| --- | --- | --- | --- |
| `CLOUD_DRIFT_X` / `CLOUD_DRIFT_Y` | 0.0035 / 0.0012 | `sky.ts` const → `uCloudDrift` | projected-UV drift per real second |
| `CLOUD_TIME_WRAP` | 100000 s | `sky.ts` | wraps `cloudTime` to keep noise precision |
| plane offset / UV scale | 0.2 / 0.6 | `SKY_FRAG` literals | projection `dir.xz / (dir.y + 0.2) * 0.6` |
| `fbm` octaves / layer 2 scale | 4 / 2.13 | `SKY_FRAG` literals | second layer also scrolls faster/opposite |
| contrast / threshold | 1.32 / 0.48–0.72 | `SKY_FRAG` literals | lower threshold = more coverage |
| band mask | 0.02–0.14, 0.52–0.95 | `SKY_FRAG` literals | horizon fade-in, zenith fade-out |
| rim / sun kiss / underside | 0.7 / 0.14 / 0.26 | `SKY_FRAG` literals | rim strength, warm tint, lower-sky shading |
| `cloudLit` / `cloudShade` / `cloudRim` / `cloudOpacity` | per keyframe | `createPalette()` | 10 keyframes in `sky.ts` |

### Verification (Wave 2)

- `npm run check` and `npm run build` pass; existing node smoke test still
  prints `OK` (sun path, light offset 320, freeze/advance, palette).
- Headless Chromium (Brave, SwiftShader) WebGL renders through the game's
  bloom composer (`RenderPass` + `UnrealBloomPass` + `OutputPass`) at:
  noon 12:00, sunset 18:10, sunset 17:51 (facing the sun), night 21:30,
  night 21:30 zenith, plus the direct (no-composer) path at 18:10.
  - Noon: soft white mid-sky cumulus, clear zenith/horizon.
  - 18:10: warm orange-pink cloud bellies, sunset gradient intact.
  - 17:51: sun disc and halo clearly visible through the cloud layer.
  - 21:30: dark blue-grey cloud bodies; stars and moon read clearly.
  - Direct path matches the composer look (no washout, no banding).
  - 0 console errors, 0 shader errors; `frozenSame = true` (two `update(0)`
    frames identical) and `driftChanged = true` (frame after `update(4, …)`
    differs).

### Known issues / risks (clouds)

- Cloud `fbm` adds ~32 value-noise samples per sky pixel (2 layers × 4
  octaves); this is the main extra fragment cost on the low-quality path. If
  that matters on weak GPUs, drop to 3 octaves or skip layer 2 in `SKY_FRAG`.
- Cloud drift runs on real `dt`, so `setDayLength(0)` freezes the day cycle but
  clouds keep drifting; only `dt = 0` freezes them.
- `setTime` does not reset `cloudTime`; layout is continuous across time jumps.
- Clouds are a 2D plane projection, so shapes near the horizon are stretched;
  the band fade hides most of it, but looking along the horizon at very low
  pitch can show elongated wisps.
- Night cloud rim only appears near the moon direction; clouds on the far side
  of the sky are plain dark blue-grey silhouettes.

## Orchestrator integration notes — twilight + headlights

- `sunFactor` now spans `smoothstep(-0.2, 0.02, sunY)` and the directional
  switches from sun to moon at `sunY < -0.18`, so the sunset light does not
  drop into a dark gap between 18:05 and 18:45.
- Sunset/dusk palette hemi sky/ground and intensity were raised (18:00:
  `0x8a9cc8` / `0x5a4a3e`, 1.35; 19:00: `0x55688f` / `0x3a3034`, 1.12) so
  the foreground stays drivable after the sun drops.
- `main.ts` `nightAmount` uses `1 - smoothstep(elevation, -0.18, 0.02)` so
  headlights ramp in through dusk instead of snapping on at sunset.

## Wave 3 — world-dressing rebuild (props restored, sky contract verified)

The previous `src/world/props.ts` was truncated at `// __PART3__` (helpers and
canvas textures only, no `PropSystem` export), which broke `main.ts`. This wave
restored the full system on top of the existing helper/texture layer and
verified the `sky.ts` contract. Only `src/world/props.ts`, `src/world/sky.ts`
and this handoff were touched.

### Files changed

- `src/world/props.ts` — completed `PropSystem` (~3.2k lines total), removed
  the unused `makeConcreteTexture`, `valueNoise2` and unused constants.
- `src/world/sky.ts` — verified all exports/behaviour; `dispose()` now also
  clears `scene.fog`/`scene.background` when they are the sky's own objects
  and disposes `sunLight` (shadow map) + `hemi`. No API or frame-path changes.
- No commits, builds or browser runs in this wave; verification is
  `npx tsc --noEmit` only.

### API (current)

```ts
// sky.ts
export interface EnvironmentState { night; golden; timeOfDay; sunElevation; focus }
export const environmentState: EnvironmentState
export type WorldTick = (dt, focus, env) => void
export function registerWorldTick(tick): () => void
export class SkySystem {
  timeOfDay: number; sunLight: THREE.DirectionalLight;
  setTime(hours); setDayLength(seconds); update(dt, playerPos); dispose();
}

// props.ts
export class PropSystem implements ColliderWorld {
  readonly group: THREE.Group; readonly stats: {...};
  constructor(scene, world, roads);
  queryNear(x, z, radius, out): Collider[];
  dispose();
}
```

`SkySystem.update`/`setTime` publish `environmentState` (including the smooth
0..1 `night` factor and shared `focus`) before invoking every registered
`worldTick`; `dt = 0` paused frames still tick so a `setTime` jump updates
windows/lights immediately.

### Construction order (deterministic, mulberry32 streams)

`buildTown` (landmarks → buildings → streetlights → landmark meshes → shop
signs) → `buildGuardrails` → `buildPowerLines` → `buildGantries` →
`buildBillboards` → `buildTurbines` → `buildRadioMast` → `buildTrees` →
`buildShrubs` → `buildRocks` → `buildRoadsidePosts` → `buildPoolLights`.

Fixed infrastructure registers `buildingSpots` before nature runs, so trees,
shrubs and rocks stay out of buildings, landmarks, power poles, billboards,
turbines and the mast. Trees also reject roads (`width/2 + 8.5 m` and the
`TOWN_CLEARANCE` corridor around the town spline) and steep slopes.

### What was built

- **Town** on the `town` spline (~2.4 km loop): 40–72 buildings placed on
  three candidate slots per target, fronts 7–14 m behind the road edge,
  grounded at the lowest footprint corner (slopes > 4 m skipped) and kept off
  every other spline (connector junctions). Six facade palettes are
  merged into **one mesh per palette** (UV-preserving shells, 4 outward wall
  quads) plus a single merged vertex-coloured roof mesh — 7 draw calls for the
  whole town stock. Emissive window maps fade from 0 → 1.35 at night.
- **Landmarks** (alternating sides along the town spline): plaza with tiled
  disc and border conformed vertex-by-vertex to `world.heightAt`, fountain with
  basin grounded at the lowest rim height, water disc and four individually
  grounded benches; town hall with steps, portico columns, clock tower, four
  clock faces, pyramidal roof, flag pole and flag; church with gable roof,
  spire, cross, buttresses and glowing night windows; gas station with shop,
  canopy, columns, pumps, price board + support post, canopy downlights and
  colliders; water tower with tapering legs, cross-braces fitted to the leg
  taper, ladder, textured tank and cap.
- **Shop signs** — merged quads from `makeShopAtlas` on every second building
  (height ≥ 4.6 m), emissive 0 → 2.2 at night.
- **Streetlights** — instanced poles + instanced emissive heads alternating
  sides every ~31 m (`TOWN_LIGHT_SPACING`) at `halfW + 3.55 m`, plus four
  around the plaza. All head positions feed the light pool.
- **Nature** — 3 instanced tree variants (tall pine, short pine, broadleaf;
  target 3400, max 36k attempts) with elevation-based density and tint; 1
  instanced shrub mesh (target 900); 3 instanced distorted-rock variants
  (target 540, occasional 1.6–3 m boulders). All cast/receive shadows except
  shrubs.
- **Roadside** — instanced white delineator posts + instanced emissive amber
  reflectors every 32 m on both sides of every spline (reflectors double as
  night accents). Guardrails, posts and streetlights skip a 10–12 m radius
  around open connector endpoints so junction mouths stay open.
- **Infrastructure** — instanced guardrail posts + rails every 6 m on both
  sides of `highway` and `mountain` (lateral `halfW + 2.3 m`); one merged mesh
  for power poles, crossarms, insulators and sagging 3-conductor spans along
  `connector-origin`; three highway sign gantries (merged frame + atlas quads);
  two unique billboard panels with planted frames; up to three wind turbines
  (merged tower + rotating 3-blade rotor, tick-driven); one lattice radio mast
  with two red beacons.
- **Night lighting** — every emissive material is tracked as
  `{ material, day, night }` and interpolated from `environmentState.night`:
  sign atlas (0.04→0.55), shop signs (0→2.2), clock (0.12→0.85), church
  windows (0.25→0.9), gas canopy (0.1→2.6), streetlight heads (0.1→3.2),
  delineator reflectors (0.35→2.8), billboards (0→0.4). Six pooled
  `PointLight`s (`POOL_LIGHT_COUNT = 6`, intensity 24, distance 26 m) are
  assigned each tick to the nearest streetlight heads around the focus;
  all are off when `night < 0.02`.
- **Colliders** — 24 m spatial hash (records mirrored into every overlapped
  cell, per-query stamp dedupe, reused `ColliderRec` objects). Buildings use a
  chain of 1–4 circles (`0.62 × short side`, radius ≥ 1.5) along the long
  axis (max 4) so wide facades cannot be driven through at their ends; the
  full half-diagonal is reserved in `buildingSpots` so nature stays clear of
  corners. Guardrails add overlapping r = 1.4 m circles every 6 m. Trees,
  rocks, posts, streetlights, power poles, gantry legs, billboards, turbine
  towers, mast, gas shop/columns/pumps, fountain and landmarks all register.

### Rendering / disposal

- Nature, posts, reflectors, guardrails, streetlight poles/heads are
  `InstancedMesh`; static structures are merged with `mergeColored` (vertex
  colours, UVs dropped) / `mergeIndexed` (facades, UVs kept) / `mergePlain`
  (sign/clock/window quads). Approx. 45–55 draw calls total, independent of
  building/tree count.
- `PropSystem.dispose()` unregisters its sky tick, detaches the group,
  disposes every geometry and material (including the unused facade palette
  materials) and texture maps (`map`, `emissiveMap`, `normalMap`,
  `roughnessMap`, `metalnessMap`), and clears the hash/arrays.
- `SkySystem.dispose()` clears the tick-independent scene hooks and disposes
  dome, shader, stars, Milky Way, sun shadow + hemi.

### Verification

- `npx tsc --noEmit` passes clean (strict, includes `main.ts` wiring against
  `PropSystem(scene, terrain, roads)`).
- Not runtime-tested in this wave (per task constraint: no build/preview/QA).
  Visual tuning (pooled-light intensity, facade emissive strength, building
  count vs. slope rejections, turbine/radio-mast placement) still needs a
  browser pass.

### Known risks / next checks

- Whole-world instanced meshes (trees/rocks/guardrails) never cull; all
  instances enter the main and shadow passes. Chunking into 4×4 regions is
  the first perf lever if the frame budget is tight.
- Building count can land below the target if many slots fail slope/overlap
  checks (three candidate slots per target, no infinite retry).
- Guardrails now collide; if the car feels pinched on narrow mountain
  switchbacks, lower the rail collider radius (1.4 m) before removing it.
- `makeSignAtlas` still contains `welcome`, `speed90`, `speed60` rects that no
  builder currently places; wiring them onto roadside posts is a cheap
  follow-up.
- Pooled streetlights only light the six nearest heads to the focus; walking
  far from the town spline leaves only emissive heads (no dynamic light).

### Orchestrator integration note (2026-12-17)

Browser pass complete: town, forests, guardrails, gantries, billboards,
turbines and night lights all render cleanly at 1440×900 in day/dusk/night
shots, with 0 console issues. Instanced nature is still unchunked (known
perf lever); sign rects `welcome`/`speed90`/`speed60` remain unplaced.
