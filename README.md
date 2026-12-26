# HORIZON DRIVE

Open-world 3D driving in the browser. Four driveable vehicles in a hand-built
Blender fleet, a procedural 4 km² island, an infinite **Endless Highway** and
the closed **Horizon Ring** circuit with a solo 3-lap **Time Trial**: arcade-sim
handling, damage and wear, a driver-eye cockpit view, a live 3D garage
showroom, day/night cycle with drifting clouds, lane-disciplined two-way
traffic on every route, drift scoring, a timed **Horizon Sprint**, procedural
audio and autosave.

**Play live:** https://horizon-drive.wert-coder.workers.dev

**Current release:** v0.7.0 — Horizon Ring circuit + solo Time Trial, live 3D
garage showroom preview, and a rendering/performance pass with frame-time and
renderer budgets (alongside the v0.6.0 single-player foundation: 4 vehicles +
garage, damage 2.0 + Game Over, driver-eye POV, lane discipline, solid
collisions and borders, profile-driven roads/junctions/median barriers,
budgeted endless streaming, Horizon Sprint gates, profile-driven minimap).

![Title screen](docs/screenshots/title.jpg)

| Endless Highway | Horizon Sprint | Town |
| --- | --- | --- |
| ![Endless Highway](docs/screenshots/endless.jpg) | ![Horizon Sprint](docs/screenshots/sprint.jpg) | ![Town](docs/screenshots/town.jpg) |

| Sunset | Night |
| --- | --- |
| ![Sunset](docs/screenshots/sunset.jpg) | ![Night](docs/screenshots/night.jpg) |

## Run

```sh
npm install
npm run dev        # http://localhost:5173
npm run check      # tsc --noEmit
npm run build      # production bundle in dist/
npm run preview    # serve the production build
npm run deploy     # build + publish to Cloudflare Workers (live site)
```

### QA harnesses

Start `npm run preview` and pass its URL to a script (defaults to the Vite
preview port). Run timing-sensitive scripts (`qa:roads`, `qa:damage`,
`qa:endless`, `qa:solid`, `qa:lanes`, `qa:pov`, `qa:visual`, `qa:garage`,
`qa:circuit`, `qa:aaa`, `qa:handling`) serially on an idle machine.

| Command | What it checks |
| --- | --- |
| `npm run qa` | Headless smoke loop + screenshots |
| `npm run qa:sprint` | Horizon Sprint course, gates, timer and best time |
| `npm run qa:aaa` | Acceptance: GLBs, controls, crash, traffic, wildlife, sprint |
| `npm run qa:endless` | Endless Highway streaming, traffic, bridges, save/resume |
| `npm run qa:lanes` | Lane discipline, lane changes, recovery, recycling |
| `npm run qa:solid` | Colliders, swept solver, boundary ring, camera clearance |
| `npm run qa:roads` | Road profiles, junctions, medians, streaming budgets, minimap |
| `npm run qa:damage` | Damage brackets, wear, leak, Game Over, mode-aware restart |
| `npm run qa:crash` | Direction-aware traffic contact cases |
| `npm run qa:handling` | Launch, steering, full-lock grip, braking, handbrake drift |
| `npm run qa:garage` | Live 3D showroom, roster/paint swaps, frame/render budgets, fallback, phone fit |
| `npm run qa:circuit` | Horizon Ring world/barriers, countdown, laps/sectors, records, Game Over/exit, phone fit |
| `npm run qa:mobile` | Real hit-tested touch controls and layout on a phone viewport |
| `npm run qa:pov` | Camera modes, driver-eye cockpits, steering, framing, phone POV |
| `npm run qa:preview` | Open Graph / Twitter card metadata and share image |
| `npm run qa:visual` | Hero-state screenshot set for look review |
| `npm run og` | Regenerate the 1200×630 share card (needs preview) |

## Deploy

The live build is served by **Cloudflare Workers Static Assets** from `dist/`
(`wrangler.jsonc`), with cache headers from `public/_headers` (hashed
JS/CSS immutable for a year, GLB cached for 30 days, `index.html`
revalidated). There is no server code and no runtime network call.

```sh
npm run deploy     # tsc + vite build, then wrangler deploy
node scripts/qa-aaa.mjs https://horizon-drive.wert-coder.workers.dev/
```

`main` and the live site are kept in sync (see `AGENTS.md`). Release rules,
version numbering and the full checklist live in `docs/RELEASES.md`.

## Modes

- **Free Roam / New Drive** — the 4 km² static island: 3+3-lane highway with
  a raised median barrier, mountain pass, town loop with curbs, valley forest
  loop and six connectors.
- **Endless Highway** — infinite streamed 3+3-lane freeway with elevated
  viaducts, piers, lamps and a deterministic resume from any saved point.
- **Horizon Sprint** — timed run through 10 glowing gates on the highway loop
  with a live timer, next-gate arrow, finish card and persistent best time.
- **Horizon Ring Time Trial** — standalone closed circuit (2,795.89 m, 14 m
  asphalt, runoff, solid barrier walls, start/finish + 2 sector gates) with a 4 s countdown,
  3 timed laps, sector splits, best lap/total records and its own closed-loop
  minimap; `R` restarts with a fresh car.
- **Garage** — choose among four vehicles (`Pulse Hatch`, `Horizon GT`,
  `Ridgeback GT`, `Trailhawk 4x4`), each with its own speed cap, mass, power,
  handling, durability, cockpit eye and paints; selection persists in save v2
  and previews live on a 3D showroom turntable from title and pause.

## Vehicles and handling

| Vehicle | Character |
| --- | --- |
| Pulse Hatch | Light and eager to turn in; lowest top speed, thin panels |
| Horizon GT | Balanced default coupe; handling baseline |
| Ridgeback GT | Highest top speed; heavy and stable, slower to rotate |
| Trailhawk 4x4 | Slow but toughest; best off-road grip and shoves |

Raycast-suspension physics with ground-relative damping, six-speed auto
gearbox, proportional speed-adaptive steering, downforce grip, boost,
handbrake drift, terrain-aware traction, brakes and off-road drag.

**Damage 2.0**: impact damage scales with closing speed, mass, impact
direction, collider kind and vehicle durability (`k = 0.29`, 15 km/h tap ≈
2.5 HP, 50 km/h barrier ≈ 15 HP, 100 km/h barrier ≈ 42.5 HP); light/moderate/
heavy/critical stages reduce power, top speed, brakes and steering; critical
leak and damaged-only wear (redline/boost/off-road); wrecked locks controls
and opens Game Over. `R` in Free Roam/Endless repositions in-lane without
repairing, `R` in Horizon Sprint restarts the sprint, `R` in Time Trial
restarts the run with a fresh car, and `R` never escapes Game Over. Pause
restart and Game Over RESTART resume the active mode with a fresh car.

## Features

- **4 km² procedural island** with profile-driven roads: 3+3-lane highway
  (20 m) with raised median barrier, two-lane 1+1 mountain pass (12 m,
  double-yellow), town loop with curbs, valley forest loop, six connectors,
  exact junction trims/aprons and map-derived minimap.
- **Endless Highway**: infinite streamed 3+3-lane freeway with 2.5 ms/frame
  budgeted chunk streaming, double-buffered outer terrain tiles, incremental
  horizon skirt, elevated viaducts (13 m deck, piers, lamps, signs) and a
  40-car two-way lane-disciplined fleet with local north-up minimap ribbon.
- **96-car traffic fleet** across the 10 static routes on shared lane centres:
  blind-spot-aware lane changes, recovery, SAT separation, open-route recycle
  and geometry-matched collision colliders, with far-LOD wheels/shadows beyond
  72 m and culling beyond 1050 m.
- **Solid world**: swept/adaptive two-circle player physics against thin
  capsule guardrails, building/tree/rock/pole/pier/billboard colliders, a
  visible ±1908 m boundary barrier ring, solid traffic/wildlife/circuit
  barrier walls and a camera boom that pulls in before obstacles.
- **Horizon Ring circuit**: closed 2.8 km loop with start/finish gantry and
  red-to-green start lamps, 8 staggered grid slots, kerbs, tire stacks,
  grandstand, pit building, marshal posts and light masts; the static island,
  traffic and wildlife are hidden while racing, and the HUD switches to a
  race panel + closed-loop minimap.
- **Live 3D garage showroom**: dedicated showroom lighting, turntable and
  rect-fitted camera beside the garage card; vehicle and paint swaps update
  immediately from a shared-material model cache with idle pre-warm, and
  pause previews stay isolated from the active run.
- **Driver-eye POV**: fourth camera mode (`CHASE / FAR / HOOD / DRIVER`) with
  LHD cockpits, animated 3-spoke steering wheel, per-vehicle eye anchors,
  reduced shake/FOV/wind, first-person shake toggle and persisted camera
  settings.
- **Four Blender GLBs** (`public/models/{gt,hatch,muscle,trail}.glb`,
  `car.glb` = GT) with clearcoat paint, glass, lights, brake/reverse/boost
  glow, crash wear and cockpit nodes; procedural fallback if loading fails.
- **Deer herds and bird flocks** that graze, bolt from the car, scatter at the
  horn and collide; valley ranger station, fire lookout, wind turbines, radio
  mast, billboards and night lights.
- **Day/night cycle** with procedural drifting clouds, sun, moon, stars, fog,
  bloom, shadows and wet-look asphalt roughness + speed wind/blur.
- **Procedural WebAudio** engine/effects per vehicle plus impact, damage,
  gate, finish and UI sounds.
- **Save/resume** with autosave (v2): vehicle, paint, healthy-only HP, camera
  mode, settings and optional Endless progress anchor; Time Trial best lap
  and best total persist under `horizon-drive.circuit.v1`.
- **UI**: cinematic title, garage, pause, Game Over, settings (quality, FOV,
  volume, mute, sensitivity, camera shake, day length, camera mode), touch
  controls and responsive phone layouts.

## Controls

| Action | Keyboard | Gamepad |
| --- | --- | --- |
| Throttle | W / ↑ | RT |
| Brake / reverse | S / ↓ | LT |
| Steer | A D / ← → | Left stick |
| Handbrake / drift | X | A |
| Horn | Space | B |
| Boost | Shift | X |
| Camera (cycles modes) | C | — |
| Horizon Sprint | T | — |
| Reset / recover (`R`) | R | — |
| Mute | M | — |
| Pause | Esc | Start |

On phones and touch screens the game shows on-screen steering, pedals, drift,
boost, horn, camera and pause buttons, plus touch legends in menus. Add
`?touch=1` to force the touch layer on a desktop browser. Vehicle and paint
selection live in **Garage** on the title and pause menus.

## Tech

Vite · TypeScript (strict) · three.js r170. No backend and no runtime network
calls. The vehicle fleet is built in Blender (`tools/blender/`); terrain,
roads, props, sky, textures and audio are generated at runtime. Shared pure
contracts live in `src/shared/` (vehicle specs, damage rules, road profiles,
lane state machine, collision shapes, circuit path and race rules).

## Project docs

- `docs/PLAN.md` — vision, scope, milestones
- `docs/ARCHITECTURE.md` — modules, contracts and systems
- `docs/RELEASES.md` — version train, release process and checklist
- `docs/STATE.md` — resume state
- `docs/TASKS.md` — task board
- `docs/QA.md` — verification log
- `CHANGELOG.md` — release history
- `docs/handoffs/` — per-wave and per-release build notes
