# Fleet realism — Blender fleet & cockpit handoff

Scope: `tools/blender/**` and the rebuilt `public/models/{gt,hatch,muscle,trail,car}.glb`.
No source, spec, QA script, camera or materials file was edited; `build_fleet.py`
keeps its CLI (`-- <out_dir> [--only gt,...] [--render <dir>]`). No new
dependencies, textures, UVs or external assets.

The four launch cars are now built by a dedicated fleet pipeline instead of
the single legacy coupe script. Every car gets a lofted, subsurfed body with
boolean wheel arches, its own wheel style (one shared mesh across the four
corners), a framed canopy with painted roof/pillars, distinct front/hood/side/
rear detail sets, and a full driver-eye cockpit whose geometry lives under the
`Interior` / `Steer_Wheel` subtrees the runtime already hides for exterior and
hood views.

## Pipeline files

| File | Role |
| --- | --- |
| `tools/blender/fleet_kit.py` (new) | Geometry kit: numeric helpers, `Curve1D`, `grid_surface`, `revolve_x`, `boxes_mesh` / `cyls_mesh` / `torus_mesh` batching, `beam_between`, `prism_x` / `prism_y` / `arch_prism_y`, `Greenhouse`, `top_blister`, `arch_flare`, raycast `surface` helpers |
| `tools/blender/fleet_lib.py` (rewritten) | `FLEET_MATS` + `make_fleet_materials`, lofted `BodyShell` (`body_subsurf` 2, EXACT arch booleans, dark wheel-well cups), `build_wheel_mesh` / `build_fleet_wheels` (shared mesh), `build_fleet_calipers`, `build_fleet_canopy` (glass, roof panel, header patches, pillar ribbons, belt strip), `build_interior` delegate, `finalize_vehicle` (`join_by_material(body_empty, keep=FLEET_MATS)` + `export_car`) |
| `tools/blender/fleet_interior.py` (new) | Cockpit builder with four styles (`sport`, `compact`, `retro`, `offroad`): sculpted dash, pad/stitch/trim bands, ambient strip, passenger inlay, binnacle hood/cheeks/plinth, gauge dials/needles/bezels, centre display/climate/vents, grab bar, pillars, header, visors, headliner, overhead console, door cards/speakers/pulls, floor/console/shifter/handbrake, seats + rear bench, 3-spoke steering wheel with shift paddles, 12-o'clock `SW_Marker` at local −Y, `Steer_Wheel` empty at `(wheel_tilt, 0, 0)`, `SteerWheel_Mesh` child, `DriverEye` |
| `tools/blender/fleet_cars.py` (rewritten) | Per-vehicle configs (stations, canopy, roof, greenhouse trim, wheels/tyres, cockpit params mirroring the spec pins) and `details_gt` / `details_hatch` / `details_muscle` / `details_trail`, wired by `build_vehicle(name, M)` |
| `tools/blender/build_fleet.py` | Same CLI; builds `gt,hatch,muscle,trail`, copies `gt.glb` → `car.glb`; optional preview renderer (5 shots/car, temp output dir) |
| `tools/blender/car_lib.py` | Small additive patch: `join_by_material(body_empty, keep=None)` merges direct `Body` mesh children into one mesh per material, optionally leaving `keep` material names as separate nodes (used for the cockpit/canopy). Default behaviour for `build_car.py` unchanged |

Rebuild all four (Blender 5.2.2 LTS):

```sh
/Applications/Blender.app/Contents/MacOS/Blender -b -P tools/blender/build_fleet.py -- public/models
```

Add `--only gt,trail` to build a subset, `--render <temp_dir>` to also write
front/rear/side/hood/cockpit preview PNGs outside the repo (preview-only
lighting and paint swatches never enter the GLB).

## Per-vehicle changes

Shared across all four: rebuilt body loft + subsurf 2 + boolean arches;
windscreen/rear-glass canopy with painted roof and A/B/C pillar ribbons, belt
trim, header patches; body-colour mirrors with dark stalks + mirror glass;
door seams, handles, front/rear side markers, fuel door; wipers on the cowl;
rear plate + frame, reverses, reflectors, high-mount brake patch
(`HighMount`), shark fin; calipers (red front/rear) on every corner; dark
wheel-well liners behind the arch cut-outs. Headlamp / DRL / taillight /
reverse materials keep their `ROLE_BY_NAME` names so the runtime lamp curves
and toggles still drive them.

- **GT (`gt.glb`, `car.glb`) — sport coupe, 2.7 m wheelbase, twin-5 wheels**
  - *Exterior*: front splitter with corner canards, wide low main intake +
    lower lip intake, brake ducts with fins, slim LED headlamp housings with
    DRL strips + twin projectors + amber corner markers, chrome badge; centre
    hood power dome, twin hood creases, twin louvred extractor vents, hood
    shutlines; side skirts with rear winglets, front-fender vents, fuel door;
    deck vents, ducktail, swan-neck wing (blade + end plates), full-width tail
    frame + lens with dark dividers, reverse lamps, rear valance with quad
    exhausts (inner/outer pairs with `BoostGlow` tips), chrome rear badge.
  - *Cockpit (`sport`, 2 rear seats)*: dash top 0.94, cluster at 0.90 with
    twin analogue dials + centre info display in a browed binnacle, wide
    centre touch screen, ambient strip, flat-bottom 3-spoke wheel (r 0.168,
    tilt 22°) with paddles.
- **Hatch (`hatch.glb`) — compact hatch, 2.5 m wheelbase, blade-5 wheels**
  - *Exterior*: upper + lower grille with dark surround, slim angular LED
    headlamps (DRL + projector), front badge; hood creases + shutlines, cowl,
    rear wiper, door seams/handles/markers/fuel door, body rockers;
    rear roof spoiler with integrated high-mount light, shark fin, tail lamp
    bar with badge/handle, rear valance with diffuser fins and exhaust, plate.
  - *Cockpit (`compact`, 3 rear seats)*: lower dash (top 0.862) with raised
    cluster (0.955) on a tapered binnacle plinth, central screen + climate
    row, ambient strip, 3-spoke wheel (r 0.165, tilt 24°).
- **Muscle (`muscle.glb`) — retro muscle coupe, 2.85 m wheelbase, mag-5 wheels**
  - *Exterior*: recessed grille with chrome frame and slats, quad round lamps
    (headlamp lenses + chrome bezels) in a dark fascia, badge; long hood with
    shaker scoop (with intake slot + chrome trim), twin racing stripes, hood
    pins, shutlines; chrome rockers, fender vents, chrome fuel cap, mirrors,
    handles; full-width tail bar, ducktail spoiler, diffuser with quad exhaust
    tips (`BoostGlow`), chrome rear badge, plate.
  - *Cockpit (`retro`, 2 rear seats)*: upright dash (top 0.885) with
    retro-styled binnacle (chrome-ringed dials, three-dial cluster), wood/
    accent trim bands, 3-spoke wheel (r 0.172, tilt 20°).
- **Trail (`trail.glb`) — off-road SUV/pickup, 3.0 m wheelbase, 6-spoke wheels**
  - *Exterior*: tall grille with badge, rectangular headlamps + amber
    markers, steel front bumper with chrome bull bar and four rally lamps
    (amber/clear housings), tow hooks; wide arch flares, running boards,
    snorkel up the right A-pillar, door seams/handles/markers; hood bulge with
    twin vents, shutlines; roof rails + cross bars + clearance lamps; open
    cargo bed with walls, rails, `BedLiner` floor, inner wheel humps, sport
    bar with lamps; tailgate with `DarkTrim` appliqué, chrome strip and rear
    badge, vertical tail lamps, step bumper, hitch receiver, exhaust tip.
  - *Cockpit (`offroad`, no rear bench)*: high dash (top 1.24, floor 0.58),
    cluster 1.345 on a binnacle plinth + brow, passenger grab bar, centre
    screen + vents, ambient strip, chunky 3-spoke wheel (r 0.18, tilt 20°),
    larger rim section, no paddles.

## GLB stats & contract checks (all verified)

Bytes / triangles are measured from the exported GLBs (`public/models/`).

| GLB | Bytes | KB | Tris | Verts | Materials | Meshes | Nodes | Runtime draws |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `gt.glb` | 1,005,548 | 982.0 | 44,648 | 29,670 | 25 | 18 | 29 | 46 |
| `car.glb` | 1,005,548 | 982.0 | 44,648 | 29,670 | 25 | 18 | 29 | 46 |
| `hatch.glb` | 797,528 | 778.8 | 34,256 | 23,630 | 25 | 18 | 29 | 46 |
| `muscle.glb` | 860,452 | 840.3 | 36,288 | 25,660 | 25 | 18 | 29 | 46 |
| `trail.glb` | 997,004 | 973.6 | 44,392 | 29,385 | 24 | 17 | 28 | 46 |

Baseline before this pass (for comparison): gt/car 1,413,108 B / 63,244 tris /
21 mats; hatch 983,508 B / 41,552 tris / 22 mats; muscle 1,161,120 B / 49,284
tris / 22 mats; trail 1,297,064 B / 54,080 tris / 20 mats. Triangle counts
dropped on all four despite the added cockpit and detail geometry (cheaper
loft/subsurf tessellation, batched detail parts, shared wheel mesh); runtime
draw calls are 46 per car (four wheel instances × 5 primitives each; the wheel
geometry is stored once and instanced).

- **Size**: all four strictly inside 500,000–1,500,000 B; `car.glb` is a
  byte-identical copy of `gt.glb` (`cmp` clean; also rewritten by the builder
  whenever `gt` is built). Soft aim 900 KB–1.45 MB: gt / trail inside; muscle
  (840 KB) and hatch (779 KB) are below the soft aim but far above the strict
  floor.
- **Encoding**: no images, no textures, no samplers, no `TEXCOORD_0` UVs
  (`export_image_format='NONE'`); every GLB is self-contained JSON + BIN.
- **Coordinates**: origin on the ground at car centre; whole-scene minimum up
  is 0.0009–0.0011 m (wheels touch the ground plane); Blender −Y forward /
  +X car-left / +Z up maps to three +Z forward / +Y up.
- **Dimensions** (Body subtree bbox, three coords, metres; excludes wheels,
  which are separate root nodes). Scene bbox including wheels adds the tyre
  contact: overall height gt 1.266, hatch 1.448, muscle 1.309, trail 1.904.

| Car | Width | Height (body) | Length | Spec length window | Width window |
| --- | ---: | ---: | ---: | --- | --- |
| gt | 2.128 | 1.130 | 4.875 | 4.20–5.05 | 1.6–2.45 |
| hatch | 1.962 | 1.308 | 3.950 | 3.70–4.55 | 1.6–2.45 |
| muscle | 2.223 | 1.151 | 4.935 | 4.65–5.50 | 1.6–2.45 |
| trail | 2.240 | 1.556 | 5.398 | 4.80–5.65 | 1.6–2.45 |

- **Wheel nodes**: `Wheel_FL/FR/RL/RR` at exact spec track, wheelbase and
  radius (delta 0.000 on all three for all four cars):
  - gt: x ±0.855, z ±1.35, y 0.36 (track 1.71, wheelbase 2.7, r 0.36)
  - hatch: x ±0.78, z ±1.25, y 0.31 (1.56, 2.5, 0.31)
  - muscle: x ±0.83, z ±1.425, y 0.36 (1.66, 2.85, 0.36)
  - trail: x ±0.86, z ±1.50, y 0.40 (1.72, 3.0, 0.40)
- **Hierarchy**: `Body` → `Body_<Material>` meshes + `Interior` +
  `DriverEye`; `Interior` → `Interior_Cabin` + `Steer_Wheel` →
  `SteerWheel_Mesh`; `Wheel_*` → `Wheel_*_mesh`. `DriverEye` is a direct child
  of `Body` at the spec eye point (three coords `[x, up, forward]`, exact):
  gt `[0.36, 1.065, 0.18]`, hatch `[0.35, 1.11, 0.05]`, muscle
  `[0.37, 1.075, 0.18]`, trail `[0.40, 1.55, 0.20]`. `Steer_Wheel` sits at
  the configured wheel centre with an X rotation encoding `wheel_tilt`
  (gt 22°, hatch 24°, muscle 20°, trail 20°; the node's local Y is the column
  axis so `setSteerAngle()` rotates the wheel about the column), and the
  12-o'clock marker (`SW_Marker`, `InteriorGlow`) is at local −Y.
- **Materials** (24–25 per car, all resolve through `ROLE_BY_NAME` in
  `src/vehicle/car-model.ts`): `Paint`, `Glass`, `Taillight`, `ReverseLight`,
  `Headlight`, `BoostGlow`, `HighMount`, `Chrome`, `DarkTrim`, `Trim`,
  `Carbon`, `Tire`, `Rim`, `RimDark`, `BrakeDisc`, `Caliper`, `Amber`,
  `Mirror`, `Plate`, `Interior`, `InteriorAccent`, `InteriorScreen`,
  `InteriorGlow`, `Seat`, `Carpet`; trail also uses `BedLiner` (and has no
  `Carbon`). Glass stays under `Body` (not inside `Interior`/`Steer_Wheel`),
  so it joins the driver-view glass toggle.
- **Budgets** (showroom / `qa:visual` / circuit): per-car runtime draws 46
  (≤120 showroom, ≤160 circuit with studio/sky/ground draws added); showroom
  triangles ≈ GLB tris + ~48.8k environment → gt ~93.4k, hatch ~83.1k, muscle
  ~85.1k, trail ~93.2k (≤160k showroom, ≤220k circuit); programs ≤ 25 + env
  (≤48).
- **Determinism**: rebuilding all four into a fresh output directory
  reproduced byte-identical GLBs (`cmp` clean) with no random state.
- **Legacy builder**: `tools/blender/build_car.py` still runs against the
  patched `car_lib.join_by_material` (writes a 1,225,660 B / 16-material GLB
  to a temp path).
- **Typecheck**: `npm run check` (`tsc --noEmit`) passes.

## Renders reviewed

Preview renders were written to a temp directory outside the repo (Cycles
CPU, 720×405, denoised; 5 shots per car × 2 iterations, 40 images): three
quarter front, three quarter rear, side, hood, and driver-eye cockpit.

- Exterior shots use a studio rig with a preview-only paint swatch per car
  (red GT, pearl hatch, amber muscle, green trail) and interior hidden.
- Hood shot uses the spec `hoodOffset` mount, lifted clear of the painted
  bonnet (`max(hoodUp, canopy base) + 0.24`) so the preview shows the bonnet
  surface instead of its backface.
- Cockpit shot hides every mesh outside the `Interior`/`Steer_Wheel` subtrees
  (as the game's driver view does), places the camera at `DriverEye` with the
  spec `cockpitFov` vertical FOV and the 0.035 rad down pitch, with a cool sky
  fill, cabin bounce and instrument wash.

Iteration notes (v1 → v2):

- Exterior v1 read correctly on all four (GT vents/wing, hatch slim LEDs/roof
  spoiler, muscle quad lamps/scoop/stripes/ducktail, trail bull bar/rally
  pods/snorkel/roof rails/flares/bed/tailgate). A suspected "slatted hood" on
  trail turned out to be wipers + windscreen reflection on close crop.
- v2 exterior fixes: GT tail dividers and reverse lamps moved off the lens
  edges; muscle rear badge brought onto the tail panel and hood creases
  widened/heightened; trail tailgate gained a `DarkTrim` appliqué, chrome
  strip and centred badge (replacing floating "letters" blocks); body
  subdivision raised to 2 for every car (GT 736 → 982 KB, others +148–190 KB).
- Cockpit v1 dials and layout read well but the cabin was washed-out light
  grey and the hatch/trail binnacle plinth read as a box. v2: lowered studio
  key/fill/rim, dimmed cockpit sky/fill/wash and set exposure −0.35 (dark
  charcoal dash, bright dial rings, cyan screen, amber ambient line); hatch &
  trail plinth replaced by a tapered frustum block with narrower binnacle
  cheeks. v2 cockpit renders read dark-but-legible on all four.

## Known limits & risks

- **Material count** is 24–25 per car vs 13–16 soft aim (baseline 20–22).
  Every material maps to a known role and the 48-program budget still has
  headroom, but interior accent separation (`Interior` / `InteriorAccent` /
  `InteriorScreen` / `InteriorGlow` / `Seat` / `Carpet`) is what keeps the
  cockpit readable; consolidating further would flatten it.
- **Soft size aim**: hatch (779 KB) and muscle (840 KB) are below the 900 KB
  soft target though well inside the strict range. They also carry 7–9k fewer
  triangles than GT/trail; if QA wants more parity, refinements would be
  body tessellation/well liners rather than padding.
- **`Interior_Cabin` mesh data name**: the GLB mesh data block is named
  `DashBody.001` (first joined part); the node is `Interior_Cabin`, which is
  what three.js reads. Cosmetic only.
- **Shared wheel mesh**: all four `Wheel_*` nodes reference one mesh (5
  primitives); runtime draws count it 4× (46/car) while storage counts it
  once. Wheel spin/turn relies on the runtime rebuilding/rotating the
  `Wheel_*` nodes (unchanged contract).
- **Body bbox vs wheels**: `Box3().setFromObject(body)` does not include the
  wheels (separate root nodes), so `modelInfo` height from the body bbox is
  bodywork-only (1.13–1.56 m); scene ground contact comes from the wheel
  meshes at y ≈ 0.001. This matches the previous fleet layout.
- **Preview-only knobs**: studio lights, preview paint swatches and cockpit
  exposure live only in `build_fleet.py`'s renderer and never touch the GLB;
  the GLB `Paint` stays the neutral base the runtime recolours.
- **Not exercised in-browser here**: no `qa:garage` / `qa:pov` / `qa:aaa` /
  `qa:visual` / `npm run build` run from this lane (per lane rules), so
  runtime budgets and framing are derived from GLB stats, not measured in the
  browser.

## Follow-ups for the orchestrator

- `qa:garage`: confirm `modelInfo` tolerances on all four with the new
  dimensions table; check showroom draw/tri/program counts (46 car draws,
  ~83–93k tris, 24–25 mats) and studio thumbnail framing (trail is 5.40 m
  long with bull bar/bed, GT/hatch shorter).
- `qa:aaa`: confirm build size (`public/models/` shrank from 6.27 MB to
  4.67 MB), no 404/new asset requests, first-load timing unaffected.
- `qa:pov`: verify hood view on all four (camera sits 8 cm further back per
  camera lane; GT power dome, muscle scoop, trail hood bulge are in frame),
  driver-eye windscreen sightline above the dash top (GT/hatch/muscle/trail
  binnacles sit below the header) and steering-wheel rotation/12-o'clock
  marker under `setSteerAngle`.
- `qa:visual` / `qa:circuit`: confirm total scene draws/tris stay under
  160 calls / 220k tris with the fleet in view, glass still toggles with
  driver view, and trailer/traffic copies share materials cleanly.

## Files changed in this lane

- `tools/blender/fleet_kit.py` (new)
- `tools/blender/fleet_interior.py` (new)
- `tools/blender/fleet_lib.py` (rewritten)
- `tools/blender/fleet_cars.py` (rewritten)
- `tools/blender/build_fleet.py` (CLI unchanged; fleet wiring + preview renderer)
- `tools/blender/car_lib.py` (`join_by_material(..., keep=None)`)
- `public/models/gt.glb`, `public/models/car.glb` (copy of gt),
  `public/models/hatch.glb`, `public/models/muscle.glb`,
  `public/models/trail.glb`
- `docs/handoffs/fleet-realism-blender.md` (this file)
