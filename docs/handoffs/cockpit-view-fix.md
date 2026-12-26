# Cockpit windscreen view fix handoff

Branch: `fix/driver-view` (from `main` at `a5147d9`, which includes W20).
Code commit: `88a7b50` (docs follow-up). **Not merged, not deployed** —
awaiting explicit approval. Live production remains v0.7.0.

## Why

User report: the driver-eye windscreen view was still unacceptable. Live was
already updated (v0.7.0 bundle includes W18c), but W18c only eliminated roof
intrusion on Hatch (whose header already sat behind the eye). GT and Muscle
kept the eye at car centre, about 0.41–0.48 m behind the roof header, with a
4.3° resting downward pitch and a hanging mirror slab; GT header/roof covered
the top ~20% of the frame and Muscle ~17%, dash top sat at 52–58%, leaving
only ~35% of the screen showing the road.

## Changed

- `tools/blender/fleet_cars.py` / `fleet_lib.py`:
  - driver eye moved forward: GT/Muscle `eye_y` −0.18, Hatch −0.05, Trail
    −0.20 (Blender −Y = forward; exported spec z = −eye_y);
  - GT/Muscle dash top and cluster lowered 0.025–0.035 m; wheel drop
    +0.025–0.03 m and radius −0.005–0.008 m;
  - roof header thinned to 0.018 m, flush with lining; A-pillars
    0.040 × 0.034 (was 0.052 × 0.042); visors 0.010 m, tucked flush;
  - rear-view mirror off by default (`mirror_show` false; opt in via
    `mirror_show=True`).
- Rebuilt `public/models/{gt,car,hatch,muscle,trail}.glb` with
  `blender -b -P tools/blender/build_fleet.py -- public/models`
  (`car.glb` = copy of `gt.glb`; sizes 1,413,108 / 983,508 / 1,161,120 /
  1,297,064 B).
- `tools/blender/build_fleet.py`: `--render` cockpit previews use game FOV
  (66 Muscle, 68 others) and 2.0° down pitch.
- `src/camera/chase.ts`: `DRIVER_PITCH_DOWN` 0.075 → 0.035 rad (~2.0°).
- `src/shared/vehicle-specs.ts`: `driverEye` → hatch `[0.35, 1.11, 0.05]`,
  gt `[0.36, 1.065, 0.18]`, muscle `[0.37, 1.075, 0.18]`,
  trail `[0.4, 1.55, 0.2]`.
- `src/vehicle/car.ts`: fallback procedural cockpit no longer draws the
  overhead header, headliner or hanging mirror; A-pillars slimmer
  (0.05 × 0.06).
- `scripts/qa-pov.mjs`: eye expectations synced.
- Docs: `docs/ARCHITECTURE.md`, `docs/STATE.md`, `docs/TASKS.md`,
  `docs/QA.md`.

## Verification

- `npm run check` pass; `npm run check:worker` pass; `npm run build` pass
  (`assets/index-5ZiiIYWs.js` + `assets/index-mhEZ1Ohd.css`).
- `qa:pov`: 106/106, 0 console issues, 65 shots — driver eye distance
  0–0.001 m, FOV 68/68/66/68, GLB cockpit shown/shell hidden, steering
  wheel both ways, speed FX, settings persistence, clip clearance,
  fallback cockpit, phone portrait/landscape.
- Full serial local matrix (17 suites, Vite preview, idle machine): all
  PASS, 0 console issues — `qa:race` 31/31, `qa:roads` 97/97, `qa:solid`
  79/79, `qa:damage` 43/43, `qa:lanes` 27/27, `qa:pov` 106/106,
  `qa:circuit` 34/34, `qa:garage` 20/20, `qa:mobile` 20/20, `qa:crash`
  11/11, `qa:aaa` 22/22, `qa:handling` 9/9, `qa:endless` 19/19,
  `qa:preview` 21/21, `qa:smoke` PASS, `qa:visual` PASS, `qa:sprint` PASS.
- Screenshots reviewed (desktop 1440×900, phone 844×390 landscape and
  390×844 portrait, plus fallback): road, sky and horizon are open above
  the dash on all four cars; GT header is a thin top edge (~1%), Muscle
  header off-screen; wheel and dials readable; no overhead slab.

## Open

- Merge `fix/driver-view` to `main`, deploy to production and run live
  QA matrix — needs explicit user approval.
- W21 (lobby + race sync + remote car rendering) not started;
  `feat/v0.8-w21` exists at `a5147d9` and can be rebased on the fix once
  landed (or W21 branched from it).
