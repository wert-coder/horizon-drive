# Surroundings Overhaul — future milestone plan

Status: **proposal, planning only — awaiting approval.** No game code has been
changed. Branch: `docs/surroundings-overhaul` (branched from `main` at
`bdf3034`, v0.7.0 + W21 docs). This document and the matching entries in
`docs/PLAN.md`, `docs/TASKS.md`, `docs/STATE.md` and `docs/ARCHITECTURE.md`
are the only deliverables.

Goal: the scenery around the player changes naturally as they drive — from
today's look into suburbs, dense city, forest, mountains, coast and
desert/farmland — using **one shared environment system** adapted to every
game mode, without touching roads, driving feel, barriers, timers, records or
streaming budgets.

Hard constraints:

- No new npm dependencies; no runtime network calls; no downloaded assets.
  Everything is procedural geometry, vertex colour, material parameters and
  existing procedural textures.
- Roads, lanes, paint, barriers, guardrails, junctions, traffic lanes and
  collisions stay consistent across every environment. The road profile
  (`src/shared/road-profile.ts`) remains the single source of truth.
- Transitions are gradual: no sudden swaps, no visible pop-in in the near
  field. Ground, vegetation, buildings, props, sky tint, fog and lighting
  blend through in-between zones.
- Every new solid object gets a geometry-matched collider from the same
  transform as its visual mesh.
- Deterministic: the same position/mode always produces the same
  environment, so save/resume and multiplayer grids show the same place.
- Minimaps keep matching the world and roads.
- Existing streaming/performance budgets hold, including phones: no
  per-frame allocations in hot paths, one 2048² shadow map, < 450 draw
  calls, < 2.5M visible triangles, budgeted streaming slices.
- Phases must be small, buildable and testable one at a time. **Phase 1 is
  one transition (current scenery → dense city) in Endless Highway**; every
  other mode and environment rolls out afterwards.

---

## 1. Environment roster

Working ids and looks; all colours/palettes are tuned in Phase 1 and reviewed
with screenshots. Each environment describes a *palette + prop family +
ground treatment + atmosphere bias*, not a separate engine.

| Id | Working name | Ground / terrain | Signature vegetation | Signature structures / props | Atmosphere bias |
|---|---|---|---|---|---|
| `temperate` | Current look (baseline) | Green grass, rocky slopes, existing road shoulders | Broadleaf trees, pines, shrubs, grass tufts | Existing town cluster, poles, guardrails, billboards, rocks | Today's neutral daylight/fog |
| `suburbs` | Suburbs | Mown lawns, pale pavement, garden beds | Street trees, hedges, flower beds | Low houses with roofs/driveways, fences, mailboxes, street lamps, bus stops, low walls | Slightly warmer, light haze |
| `city` | Dense city | Concrete/pavement pads, asphalt forecourts, planters | Planter trees, clipped hedges | Multi-storey tower blocks, storefront podiums, awnings, traffic lights, street lamps, benches, signs, rooftop details | Cooler concrete tone, stronger distance haze, emissive windows/signs at night |
| `forest` | Forest | Dark forest floor, moss patches, needles | Dense conifers + birches, ferns, logs, stumps | Timber yard/clearings, trail markers, ranger huts (sparse) | Cooler green, soft mist |
| `mountains` | Mountains | Rock/scree, sparse alpine grass, snow caps on high slopes | Alpine pines, low shrubs | Rock outcrops/faces, retaining walls, hazard posts, viewpoint signs, snow poles | Cooler, thinner air, snow glare handling |
| `coast` | Coast | Sand, dunes, wet shoreline, cliffs | Grass tufts, coastal shrubs, few palms/pines | Beach huts, piers (outside road), railings, lighthouses/beacons, fishing props, boats | Brighter blue haze, sea horizon tint |
| `desert`* | Desert | Sand, cracked earth, red/orange rock | Cacti, dry scrub | Mesas/buttes, rock arches, water towers, roadside service signs | Warm haze |
| `farmland`* | Farmland | Crop fields, tilled soil, pasture | Crop rows, orchard trees, hedgerows | Barns, silos, windmills, hay bales, fences, farmhouses | Golden warm tint |

\* The request lists "desert/farmland" as one item. The plan proposes two
distinct sub-environments under one dry/agricultural family; they can ship as
one blended `drylands` environment if preferred (see Open questions).

Features that never change per environment: time-of-day cycle, sun/moon
path, traffic counts/lanes/speeds, road width/profile, collision rules,
damage numbers, control feel, camera rigs.

---

## 2. Shared environment system

New pure contract: `src/shared/environments.ts` (dependency-free, usable by
the client and QA; no `three` import).

### 2.1 Contract

```ts
export type EnvironmentId =
  | 'temperate' | 'suburbs' | 'city' | 'forest'
  | 'mountains' | 'coast' | 'desert' | 'farmland';

export interface EnvironmentWeights {
  /** Fixed-length weights indexed by EnvironmentId order; sums to 1. */
  readonly w: Float32Array;
  /** Indices with w > threshold, dominant first (max 3). */
  readonly active: Int8Array;
  readonly count: number;
  readonly dominant: EnvironmentId;
}

export const ENV_SEED = 0x48445256; // fixed, committed; never Math.random

export function sampleRouteWeights(
  track: EnvironmentTrack, arc: number, out: EnvironmentWeights,
): EnvironmentWeights;

export function sampleRegionWeights(
  x: number, z: number, out: EnvironmentWeights,
): EnvironmentWeights;
```

- Pure integer hashing (e.g. splitmix-style) for all borders, scatter and
  palettes. No `Math.random`, no `Date.now`, no iteration-order dependence.
- One route sampler for all linear modes; one 2D sampler for the free-roam
  island. The sampler writes into a caller-owned `out` object (no per-frame
  allocation).
- Weights sum to 1. At most 3 environments are active at once; ordinary
  driving is two-way (A → B or B → A).

### 2.2 Route-space environments (Endless, Sprint, Ring)

Each linear/loop mode owns a route script: an ordered list of segments
`{ env, startArc, endArc }` plus `blendMeters`. The sampler converts arc
distance into a smooth weight ramp over `blendMeters` centred on each
boundary (smoothstep); it never jumps. Scripts are deterministic data, not
random at runtime.

Proposed defaults (tunable after the Phase 1 review):

| Mode | Path space | Blend zone | Script character |
|---|---|---|---|
| Endless Highway | roadside distance `s` | 280 m | Start with `temperate` (0–800 m), then a deterministic seeded deck following adjacency rules; no immediate repeats; each environment holds ~1,200–2,400 m |
| Horizon Sprint | arc along `SPRINT_COURSE_ID` route | 140 m, kept between gates | 4–5 environments across the 10-gate course; boundaries fall between gate arches rather than on them |
| Horizon Ring | closed-loop arc (2,795.89 m) | 120 m | 4 sections around the loop; start/finish keeps a circuit/paddock look |

Endless "sensible order" adjacency rules (initial proposal):

- `city` is preceded/followed by `suburbs`, `farmland` or `forest` — never
  directly by `mountains` or `desert`.
- `mountains` neighbours `forest`, `suburbs`, `temperate`.
- `coast` neighbours `suburbs`, `farmland`, `city`, `temperate`.
- `desert` neighbours `farmland`, `coast`, `mountains` (dry side), `temperate`.
- `temperate` can appear anywhere as a palate cleanser and is the opening
  environment at `s = 0`.

The order is generated once per "cycle" from a fixed-seed shuffled deck
filtered by these rules, so a resumed drive continues the same order.

### 2.3 2D region field (Free Roam island)

The 4 km × 4 km island uses a hand-authored soft region map (anchor points
and radii, optionally a seeded noise warp for organic borders) defined in
the shared contract or a small pure data module. It returns up to three
weights at any `(x, z)`.

Initial mapping proposal (keeps every existing road and landmark):

| Existing area | Environment(s) |
|---|---|
| Town cluster + town loop | `city` core blending out into `suburbs` |
| Mountain loop and high ground | `mountains`, upper slopes snow |
| Valley forest loop | `forest` |
| Perimeter / low coastline | `coast` |
| Open fields between town and valley | `farmland` |
| Far dry corner(s) | `desert` (optional; see Open questions) |

Existing landmarks stay where they are and keep working; only their
surrounding dressing changes per region. All existing road splines, lane
centres, paint and colliders are unchanged.

### 2.4 How transitions work (no pop-in)

Two layers, both driven by the same weight sample:

1. **Continuous fields** (every frame or throttled update, no allocation):
   - terrain vertex tint/ground blend (grass/soil/sand/rock/concrete) via
     existing vertex-colour or shared material uniforms;
   - road shoulder/dirt strip colour and roadside scatter density;
   - sky/fog/ambient/grade bias multipliers (fog density stays inside the
     existing min/max so draw distance never visibly jumps);
   - minimap region tint;
   - optional ambient audio bed crossfade (only if approved, see questions).
2. **Discrete content** (props, buildings, trees, rocks, lamps):
   - The world is divided into deterministic cells (Endless already has
     chunks; Free Roam uses a fixed grid; Sprint reuses endless chunks along
     the loop; Ring uses sections/cells outside the barriers).
   - Each cell picks its environment mix from the weights at its centre +
     its deterministic cell hash, so a cell near the border contains mostly
     the outgoing environment with a seeded sprinkling of the incoming one
     (e.g. last pines thinning into first street lamps).
   - Cells are built ahead of the player (Endless: existing look-ahead
     window; Free Roam/Ring: prebuild radius beyond fog) using the existing
     budgeted build queue (Endless already has a 2.5 ms/frame slice and
     double-buffered swap). Switching happens atomically in a free buffer
     before the cell is visible.
   - If a cell must ever build inside the visible range, its props fade
     in with distance/dissolve over ≥0.6 s and never replace visible solid
     geometry; colliders always match the visible state.
   - Solid colliders are emitted from the final prop transforms of the
     same builder; visual-only scatter (grass, flowers, shrubs) stays
     non-solid.

Transition checklist per boundary: ground palette, shoulder/dirt, first
sparse incoming props, full incoming prop mix, atmosphere bias. Road
geometry/paint/barriers are never part of the transition.

### 2.5 Determinism and save/resume

- Environment state is **derived**, never stored as mutable history: the
  input is `(mode, route arc | x,z)` plus the committed seed.
- Save/continue already restores position/mode; the sampler then yields the
  same weights and the same cell contents as before the reload.
- Endless saves resume from a deterministic centreline anchor; the route
  script is indexed by that arc, so the same surroundings return.
- QA asserts byte-identical weight arrays and a stable cell-content hash at
  the same position across reloads.

### 2.6 Colliders, roads and minimap

- **Roads**: no change to spline control points, elevation, width,
  profiles, lane math, paint, guardrails or junction topology. Shoulder
  dressing (dirt/sand/pavement colour) is visual only, outside the traffic
  corridor.
- **Colliders**: reuse the W17 schema (circle/capsule/OBB). Every solid
  building, wall, lamp, sign, tree trunk, rock, fence, bale, silo and planter
  near playable/reachable space gets a collider; symbols/panels/fronds stay
  non-solid like today. New collider spatial index per cell; add only
  reachable cells near the player (or existing fixed island grid).
- **Minimap**: share the environment map data with the renderer. Add a
  cached region-tint layer under the existing road/lang raster (existing
  `MapDebug` revision/cache keys extended with an environment key). Ring
  map keeps using `fillMapOutline`/`fillMapGates`; Sprint/Endless keep route
  metadata; gate/player markers and road geometry are unchanged.
- **Boundary**: the static island boundary barrier and Endless corridor
  rails are unchanged.

---

## 3. What each mode gets

### 3.1 Endless Highway

- Route script over `s`: starts `temperate` (0–800 m), first transition to
  `city` at 800–1,080 m for Phase 1; later phases fill the full roster in
  the seeded sensible order (each block ~1.2–2.4 km, 280 m blends).
- Existing phased chunk streaming builds each chunk with its environment
  prop set; outer terrain tiles receive matching palette/coast water/snow
  bias; viaducts keep their current geometry and barriers.
- Traffic count/lanes/speeds stay unchanged; city blocks must not intrude
  into the 3+3 highway corridor or the visible shoulder; buildings sit
  behind the existing guardrails on the outer terrain, with colliders only
  where reachable (if off-road remains out of bounds, buildings are
  visual, but any new reachable prop is solid).
- Minimap ribbon picks up region tint; `ENDLESS` label/distance unchanged.

### 3.2 Free Roam island

- 2D region field with soft borders; all 10 existing splines, junctions,
  landmarks, colliders and town buildings stay.
- Town = `city` core + `suburbs` fringe; mountain loop = `mountains`;
  valley loop = `forest`; shoreline = `coast`; open interior = `farmland`
  (and `desert` corner if approved).
- Generic scatter swaps to per-region prop families while keeping the same
  total instance budget per cell; new solid props are collidered; existing
  landmark colliders untouched.
- Minimap gains region tint under the road raster; save/continue and
  pause/resume show identical surroundings.

### 3.3 Horizon Sprint

- Environment sampled by arc along the `highway-sprint` route; 4–5
  environments across the loop with 140 m blends placed between gates.
- Gates, pylons, beams, capture planes, corridor, timer, best times and
  colliders are unchanged. Gate visuals get a reserved palette/emissive
  and minimum visible range so fog/atmosphere bias never hides the next
  gate; beacon intensity reviewed per environment.
- Minimap route/gate markers unchanged; region tint added; existing
  `qa:sprint` gate/plane/timer checks continue to pass without edits.

### 3.4 Horizon Ring Time Trial (+ multiplayer Ring)

- Closed-loop arc script with 4 environment sections (proposal: start/
  paddock `suburbs`/`city`-inspired circuit look, back section `forest`,
  far section `mountains`, return `coast`); blends 120 m around the loop.
- Scenery changes only **outside** the barriers (runoff 2.5 m, barriers at
  ±9.5 m, track, kerbs, sector lines, gantry, grandstand, pit building,
  marshal posts, masts, tire stacks all stay). Any new trackside decoration
  sits beyond the walls and is non-solid or properly collidered outside
  reachable space.
- Timing/sector/lap/record/save keys and `qa:circuit` invariants are
  untouched. Traffic/wildlife stay absent as today.
- Minimap loop outline/gates unchanged, region tint underneath.
- Multiplayer Ring clients all use the same seed/section map, so the world
  matches on every client; no protocol change.

---

## 4. Modules to change

| Module | Ownership | Change | Risk |
|---|---|---|---|
| `src/shared/environments.ts` (new) | shared contract | Ids, definitions, seeds, route/region samplers, weights | Low (pure, QA-tested) |
| `src/shared/route-environments.ts` or data inside above (new) | shared contract | Ordered scripts for Endless, Sprint, Ring + Free Roam region anchors | Low |
| `src/world/environment-runtime.ts` (new) | world | Palette blending, material/vertex-colour/fog/light bias application, shared weight state | Medium |
| `src/world/terrain.ts` | world | Per-region ground palette, shared material tints, coast/snow bias, no height changes under roads | Medium |
| `src/world/props.ts` | world | Per-environment prop/building families, cell builders, collider emission, budget caps | High (biggest content + perf) |
| `src/world/roads.ts` | world | Shoulder/verge palette only; no geometry/profile changes | Low |
| `src/world/sky.ts` | world | Fog/ambient/grade multipliers blended by weights; keep time-of-day intact | Medium |
| `src/game/endless.ts` | endless | Route environment per chunk, cell builder dispatch, prefetch/look-ahead, tint for outer tiles/minimap | High |
| `src/game/sprint.ts` | sprint | Arc sampling, gate/beacon readability guards; no rule/timer changes | Low–Medium |
| `src/game/circuit.ts` | circuit | Loop section map, off-barrier scenery builders, map tint | Medium |
| `src/ui/hud.ts` | UI | Minimap region tint layer + cache key; unchanged markers/controls | Low |
| `src/main.ts` | orchestrator | Wire mode environment adapters, smoke/QA hooks (`__HD__.environments`, snapshot fields) | Medium |
| `src/core/types.ts` | orchestrator | Additive snapshot/QA types | Low |
| `src/save/save.ts` | systems | No new required fields; verify round-trip determinism (optional env version only if a future change needs it) | Low |
| `scripts/qa-surroundings.mjs` (new), `package.json` script `qa:surroundings` | orchestrator/QA | Determinism, blend, collider coverage, minimap tint, budget and gate-visibility checks | Low |
| `src/audio/*` (optional) | audio | Ambient bed crossfade only if approved | Low |

No changes planned in `src/vehicle/*`, `src/camera/*`, `src/shared/race-rules.ts`,
`src/net/*`, `worker/*`, or the road profile contract.

---

## 5. Performance risks and mitigations

| Risk | Why it could hurt | Mitigation | How it is verified |
|---|---|---|---|
| Draw calls / triangles from new prop families | Budget < 450 calls / < 2.5M tris; city towers and forest trees are heavy | GPU instancing for repeat props, merged static chunk meshes, per-family shared materials (palette via vertex colour/instance attribute), strict per-cell budgets, LODs beyond ~180 m | `qa:surroundings` + snapshot `drawCalls`/`triangles`, `qa:endless`/`qa:circuit` frame budgets, `qa:mobile` |
| Shader/program count | New materials could add compiles and memory | Reuse the existing standard/PBR/emissive families; no new shader variants unless unavoidable; cap unique materials per mode | Showroom/runtime `renderer.info.programs` measurements; `qa:garage`/`qa:circuit` budgets |
| Streaming hitches | Building a dense city chunk in one frame | Reuse Endless 2.5 ms/frame slice and double-buffered chunk swap; Free Roam/Ring use the same budgeted queue + prebuild beyond fog; cache palettes/geometries | Frame-time tracker in `qa:surroundings` (build ms per frame ≤ budget), `qa:endless` streaming timings |
| Pop-in at boundaries | New props appearing inside view | Prefetch ahead of the visible window; transition cells mix outgoing/incoming scatter; distance fade only for non-solid scatter; colliders always match visible state | Screenshot/position sweep across blends (`qa:surroundings` + `qa:visual`), chunk ledger proves no build inside near radius |
| Collider count / query cost | More solid objects near roads | Colliders only for reachable objects; per-cell spatial grid; same sweep/query path as W17; OBBs for buildings, capsules/circles for trunks/rocks/lamps | `qa:solid`, `qa:surroundings` collider coverage/query timing |
| Terrain rebuild cost | Vertex-colour repaint per region | Repaint only on chunk rebuild / throttled region change, never per frame; avoid new textures | Perf traces; `qa:surroundings` allocation/perf checks |
| Minimap rebuild cost | Region tint layer could redraw every frame | Cache region raster keyed by seed+mode+revision like existing road cache; incremental tiles for large maps | `MapDebug` cache hits/builds in `qa:roads`/`qa:surroundings` |
| Phone memory / thermals | Higher prop density and more unique materials | Low-quality mode lowers scatter density/LOD distances; texture atlas caps; reuse the same geometry caches; no per-frame allocations in hot paths | `qa:mobile` (frame budget + console), manual phone pass |
| Fog/sky jumps | Blend could shorten visibility abruptly | Fog density/exponent range clamped; bias weighted smoothly; color grade interpolated in linear space | Visual sweep at 0/25/50/75/100% blend |
| Determinism drift | Seeded border noise could depend on draw order | Pure hash functions; all iteration by integer cell/arc index; single sampler used by world and minimap | `qa:surroundings` hash repeat + save/reload check |
| Regression in existing modes | Touching chunk/road code could break sprint gates, circuit barriers, lanes | Additive builders; roads/profiles/race rules untouched; run full serial matrix each phase | Full matrix gate per phase |

---

## 6. Phased delivery

Every phase: work on a feature branch from the current default branch, run
`npm run check`, `npm run check:worker` (even though worker is unchanged),
`npm run build`, the phase QA list below, then the **full serial local QA
matrix** before commit/merge approval; update `docs/QA.md`, `docs/STATE.md`,
`docs/ARCHITECTURE.md`, `docs/TASKS.md` and a handoff doc.

| Phase | Scope | Key deliverables | Exit criteria | Required QA |
|---|---|---|---|---|
| **0 — Planning approval** | This plan + docs only | Roster/seeds/order/region map approved; questions in §7 answered | User approves direction and open questions | Docs only (PII grep, no build needed beyond existing green tree) |
| **1 — Endless: baseline → city** | One transition only, in Endless Highway: `temperate` 0–800 m, smooth 280 m blend to `city` from 800–1,080 m, `city` thereafter | `environments.ts` contract + route sampler; runtime palette/fog blending; city prop family (instanced towers/storefronts/street lamps/signs/planters) + cell builder; shoulder/terrain palette; prefetch & double-buffer chunk swap; minimap region tint; QA hooks + `qa:surroundings` core checks | Driving the transition shows ground/vegetation/props/lighting/fog blending gradually with no near pop-in; all new solid city props collidered; roads/lanes/barriers/traffic unchanged; save/reload at s=600 and s=1,000 shows identical transition and city; draw calls/tris/frame slices within budget incl. mobile viewport | `npm run check`, `check:worker`, `build`, `qa:surroundings`, `qa:endless`, `qa:roads`, `qa:solid`, `qa:lanes`, `qa:visual`, `qa:mobile`, `qa:aaa`; full serial matrix before merge |
| **2 — Endless: full roster & ordering** | Suburbs, forest, mountains, coast, desert/farmland plus all pairwise blends and the seeded sensible deck | Remaining prop/environment families, adjacency rules, long-drive script, low-quality density tuning | Long drive cycles all environments in sensible order; every adjacent pair blends cleanly; no immediate repeats; all gates/tiers of budgets hold | Above plus `qa:surroundings` full-pair sweep, `qa:handling`, `qa:damage`, `qa:pov`; full serial matrix |
| **3 — Free Roam island regions** | 2D region sampler + region map; town→city/suburbs, mountain loop→mountains, valley→forest, shore→coast, interior→farmland (desert per approval) | 2D region field, terrain/prop/minimap region layers, modified scatter with colliders, preserved landmarks/roads | Drive across island borders: gradual ground/prop/atmosphere changes; all roads, landmarks, colliders, traffic lanes unchanged; minimap matches each region; save/reload identical | `qa:surroundings`, `qa`, `qa:aaa`, `qa:roads`, `qa:solid`, `qa:lanes`, `qa:damage`, `qa:visual`, `qa:mobile`, `qa:pov`; full serial matrix |
| **4 — Horizon Sprint** | Route map over `highway-sprint`; 4–5 environments across 10 gates; blends between gates; gate/beacon readability | Sprint arc script, gate visibility guards, minimap region tint | All gates visible/legible in every atmosphere/day-night; gate arcs/corridor/timer/records/colliders byte-identical; `qa:sprint` passes untouched; transitions look gradual | `qa:surroundings`, `qa:sprint`, `qa:roads`, `qa:solid`, `qa:lanes`, `qa:visual`, `qa:mobile`, `qa:aaa`; full serial matrix |
| **5 — Horizon Ring (Time Trial + MP)** | Closed-loop section map; outside-barrier scenery for 4 sections; circuit minimap tint; same in multiplayer | Ring section script + builders, barrier/runoff untouched, minimap tint, deterministic client parity | Track/runoff/barriers/colliders/sector lines/timing/records unchanged; scenery changes outside barriers; `qa:circuit` invariant checks pass; all clients see same sections; driver POV not blocked | `qa:surroundings`, `qa:circuit`, `qa:race`, `qa:visual`, `qa:mobile`, `qa:solid`, `qa:damage`, `qa:pov`; full serial matrix |
| **6 — Polish, perf & release** | Phone tuning, LOD/density caps, visual sweep day/night/weatherless, docs, handoff, release process | Final tuning, full docs, release prep on its own branch per `docs/RELEASES.md` | Full 18-suite matrix green with 0 console issues; live QA green after approved release; docs synced | Full local matrix + live QA matrix after approved deploy |

`qa:surroundings` (new, Node + Chromium like the other suites) must cover:

- Weight contract: sums to 1, ≤ 3 active, no negative, deterministic across
  two independent page loads.
- Route scripts: ordered blocks, no immediate repeats, adjacency rules,
  blend length; Free Roam region map anchors and soft borders.
- Blend sweep: stepping along the transition changes weights monotonically
  and smoothly; no jump > configured step.
- Save/reload determinism: same weights + cell hash at identical position
  after reload; same for Endless anchor resume.
- Pop-in guard: at sampled points along a transition, no environment cell
  inside the near radius is built after it becomes visible (ledger/events).
- Collider coverage: every solid builder instance near reachable space has
  a matching collider (count/transform tolerance), query time in budget.
- Roads unchanged: spline/profile/paint/guardrail signatures match the
  baseline; barrier/runoff signatures for Ring; sprint gate arcs unchanged.
- Minimap: region tint revision/cache works, road raster unchanged, gate
  and player markers present.
- Gate visibility: in Sprint/Ring, next gate is rendered/visible at capture
  range under every environment's fog bias (day/night).
- Budget: frame build slice, draw calls/triangles, program count at high and
  low quality on desktop + phone viewport.

---

## 7. Open questions (need answers before Phase 1)

1. **Desert and farmland**: keep as two separate environments or ship one
   combined `drylands`/`desert-farmland` environment?
2. **Free Roam mapping**: approve the proposed mapping in §2.3 (town =
   city/suburbs, mountain loop = mountains, valley loop = forest, shoreline
   = coast, open interior = farmland, optional desert corner)? Should the
   existing town remain the only dense-city core, or get an expanded
   skyline?
3. **Endless order**: approve the seeded sensible-deck approach (opening
   800 m baseline, then blocks of 1.2–2.4 km with 280 m blends), or do you
   want a fixed repeating order? Any environment you want earlier in the
   first cycle (after the Phase 1 city)?
4. **Horizon Ring**: 4 sections around the loop (circuit/suburbs, forest,
   mountains, coast) — confirm count and which ones; scenery strictly
   outside the existing barriers?
5. **Scope of environment effects**: visuals only (terrain, props, sky/fog
   tint, minimap) or also environment-specific traffic mixes / wildlife /
   ambient audio beds? Default plan is visuals + optional ambient beds.
6. **Weather/seasons**: out of scope for this milestone (no rain/snow
   simulation, no season changes). Confirm.
7. **New solid scenery**: confirm that adding solid buildings/trees/rocks/
   lamps outside the road corridor is wanted (roads/barriers unchanged) and
   that every reachable one gets a matching collider, while off-road driving
   stays governed by existing terrain/boundary rules.
8. **Phase 1 transition tuning**: start baseline 0–800 m with a 280 m blend
   into city, then city held for the rest of that phase — ok, or different
   distances?
9. **Target release**: should this be its own milestone release after
   v0.8.0 (e.g. next minor) once approved, with normal full QA + live
   verification? No version number is assumed here.

No implementation starts until these are answered and the plan is approved.
