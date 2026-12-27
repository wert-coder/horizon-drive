# Fleet realism pass — combined handoff (branch `feat/fleet-realism`)

Status: implemented and verified on branch `feat/fleet-realism` (from `main`
at `e81652c` = v0.7.0 + W20 + cockpit windscreen fix), awaiting merge
approval. **Not merged, not deployed** — production stays v0.7.0. No new
dependencies, textures, UVs or external assets; no QA script or threshold
changed; no public API, `CarModelInfo`, `CameraState`, `WindState`,
`__HD__` or snapshot field changed. `main` since `e81652c` (W21 at `248c34e`
+ docs `bdf3034`) touches no file modified here except shared docs
(`TASKS`/`STATE`/`QA`/`ARCHITECTURE`), so source merges cleanly; doc
conflicts are resolved at landing.

This pass has four lanes; the detailed per-lane handoffs are the reference
for measurements and tuning knobs:

| Lane | Handoff | Files |
| --- | --- | --- |
| Blender fleet + cockpit | `docs/handoffs/fleet-realism-blender.md` | `tools/blender/{fleet_kit.py (new),fleet_interior.py (new),fleet_lib.py,fleet_cars.py,build_fleet.py,car_lib.py}`, `public/models/{gt,car,hatch,muscle,trail}.glb` |
| Camera framing + behaviour | `docs/handoffs/fleet-realism-camera.md` | `src/camera/chase.ts` |
| Materials + studio IBL | `docs/handoffs/fleet-realism-materials.md` | `src/vehicle/car-model.ts`, `src/core/engine.ts` |
| Driving physics | `docs/handoffs/fleet-realism-physics.md` | `src/vehicle/car.ts`, `src/shared/vehicle-specs.ts` |

## Summary

### 1. Blender fleet and cockpits
- Four launch cars are built by a dedicated Blender pipeline (lofted subsurf
  body with boolean arches, per-car wheels, framed canopy, distinct detail
  sets, full driver-eye cockpit under `Interior`/`Steer_Wheel`). Package
  shrank from 6.27 MB to 4.67 MB (`gt/car` 1,005,548 B, `hatch` 797,528 B,
  `muscle` 860,452 B, `trail` 997,004 B); `car.glb` stays a copy of GT.
- GLB contract unchanged: `+Z` forward, `+Y` up, `+X` car left,
  ground-centre origin, `Body` + `Wheel_*` + `Interior` → `Interior_Cabin`,
  `Steer_Wheel` → `SteerWheel_Mesh`, `DriverEye`. `build_fleet.py` CLI is
  unchanged (`-- <out_dir> [--only gt,...] [--render <dir>]`).

### 2. Camera (`src/camera/chase.ts`)
- Chase/far look-ahead is speed-independent again (`CHASE_LOOK 6.8`,
  `FAR_LOOK 9.5`, portrait `frame` only) so the car no longer sinks toward
  the bottom edge at speed; boom/height growth and FOV kicks still sell speed.
- Hood mount sits 8 cm further back (`HOOD_BACK_OFFSET 0.10`) and taller
  rides trim 25% of extra lift (`HOOD_RIDE_TRIM 0.25`, only trail −3.5 cm);
  hood steering look is flipped to `+steer` so it looks into the corner like
  chase/driver.
- Driver fallback anchor converts the ground-origin spec eye into the sprung
  pose (`DRIVER_RIDE_SAG = 9.81/75`); the normal `getDriverEyeWorld()` path
  is numerically unchanged. All `VehicleSpec` camera values and `qa:pov`
  framing checks pass unchanged.

### 3. Materials + studio IBL
- Role-based material tuning for the 24–25 GLB materials (physical
  clearcoat paint, tinted semi-transparent clearcoat glass, leather seat via
  clearcoat, brushed metal, emissive lamps, interior screen/glow accents),
  per-colour paint response (dark/pearl/silver/vivid) and `setDamage` scuff
  with fixed feature flags so runtime setters only write uniforms.
- Studio PMREM gains an overhead cool softbox and flank strip; temporary
  studio geometries are disposed after `fromScene()`.
- **Orchestrator integration fix (program budget):** initial tuning measured
  52 programs in live Time Trial (`qa:circuit` cap 48; baseline 45) because
  paint `sheen` (+2), two-pass double-sided transparent glass (+4) and
  `toneMapped=false` interior materials (+1) each created extra program
  keys. Paint sheen is now kept at 0, glass uses `forceSinglePass = true`
  and interior screen/glow stay tone-mapped → **47 programs** in live Time
  Trial (fresh title 43 / live TT 46, baseline 41 / 44; net +2 for the
  transparent clearcoat glass program). The materials handoff records the
  key analysis.

### 4. Driving physics (`src/vehicle/car.ts`, `vehicle-specs.ts`)
- Two-axle leaf-spring model at the same 120 Hz fixed step: per-axle slip
  angle → saturating tyre curve → relaxed lateral force inside each axle's
  friction ellipse; longitudinal load transfer; front/rear drive split and
  68/32 brake bias with ABS cap; progressive rear-lock handbrake with yaw
  assist; yaw inertia from `yawResponse`; speed/rear-slip ESC relieved under
  handbrake; 120 Hz visual squat/dive/roll/downforce heave.
- Spec retuning (handbrake ramps, small acceleration/yaw-response changes)
  brings hatch/muscle/trail handbrake behaviour to parity; the GT default
  passes `qa:handling` 9/9. The muscle high-speed probe's known failure is a
  harness geometry artifact (spawns at lateral 7.18 m with ~3.9 m to the
  rail); no thresholds were changed and no per-vehicle gate is claimed.
- Existing swept collision, crash/damage, telemetry API and determinism are
  preserved; new diagnostics fields are additive.

## Integration verification (orchestrator, this branch)

| Check | Result |
| --- | --- |
| `npm run check` / `npm run check:worker` | pass |
| `npm run build` | pass — 49 modules, `dist/assets/index-mhEZ1Ohd.css` 89.83 kB (17.23 kB gzip), `dist/assets/index-BxtZb-S_.js` 1,177.51 kB (340.52 kB gzip) |
| First full matrix run | 16/17 pass; `qa:circuit` 33/34 — only the program budget failed at 52 > 48 (see materials fix above) |
| Post-fix full serial 17-suite matrix (Vite preview `127.0.0.1:4173`, idle machine, all PASS, 0 console issues) | `qa:garage` 20 (36 s), `qa:pov` 106 (84 s), `qa:visual` (49 s), `qa:aaa` 22 (14 s), `qa:handling` 9 (45 s), `qa:crash` 11 (2 s), `qa:roads` 97/97 (9 s), `qa:solid` 79 (9 s), `qa:damage` 43 (48 s), `qa:lanes` 27 (62 s), `qa:circuit` 34/34 (21 s), `qa:mobile` 20 (9 s), `qa:endless` 19 (21 s), `qa:preview` 21 (0 s), `qa:smoke` (21 s), `qa:sprint` (15 s), `qa:race` 31/31 (4 s) |
| Showroom perf (`qa:garage`) | 60 fps / p95 16.7 ms, 75 calls, 101,768 tris, 43 programs (≤48), 30 textures, 123 geometries; 4 models loaded; open/close cycles unchanged `123→123` geometries, `30→30` textures, `43→43` programs; swaps stay on one 43-program set |
| Live Time Trial perf (`qa:circuit`) | 60 fps / p95 16.8 ms at 58.7 km/h, 99 calls, 141,345 tris, 47 programs (≤48), 32 textures |
| `qa:handling` | 9/9: 100–0 km/h 1.81 s, handbrake drift maxSlip 0.45, caughtSlip 0, caughtHeading 36.9°, asphalt, 0 damage |
| `qa:pov` | 106/106, 0 console issues (hood/ driver / camera framing, cockpit GLB, fallback, phone views) |
| `qa:aaa` | 22/22; `gt.glb` served 1,005,548 B (≤1.5 MB); footprint + cockpit nodes present |

## Known limits and follow-ups

- Program budget: paint sheen and un-tonemapped interior accents were
  dropped; glass is rendered in a single double-sided pass (one draw instead
  of back+front passes) — visually unchanged in captures, slightly different
  internal face ordering for transparent glass.
- Showroom/title and game share the same tuned materials; material count per
  car (24–25) sits above the original 13–16 soft aim but the 48-program and
  160k-triangle budgets have headroom (43 / 101.8k showroom, 47 / 141.3k
  live TT).
- Physics: no left/right load transfer into tyre budgets, no per-wheel model
  or Ackermann geometry, one friction ellipse per axle, no tyre
  temperature/wear; muscle high-speed probe remains a harness-geometry
  artifact. Lane-by-lane tuning knobs are in the physics handoff.
- No contact-shadow blob was added (draw-call/transparency cost).
- `public/models/*.glb` are binary; review any future rebuilds with the
  Blender pipeline before committing.

## Landing checklist

- [x] Lane handoffs + orchestrator integration fix + full 17-suite serial
      matrix on `feat/fleet-realism`.
- [ ] **Explicit user approval** to merge `feat/fleet-realism` into `main`
      and deploy (production remains v0.7.0 until then).
- [ ] Resolve shared doc conflicts with W21/W22 (`TASKS`/`STATE`/`QA`/
      `ARCHITECTURE`) when landing after them; source merges cleanly.
