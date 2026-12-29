# HORIZON DRIVE

Open-world 3D driving in the browser. Four driveable vehicles in a hand-built
Blender fleet, a procedural 6.4 km² Amalfi Coast island, an infinite
**Endless Highway**, the closed **Horizon Ring** circuit with a solo 3-lap
**Time Trial**, and live 2–8 player multiplayer races. Broadcast-style HUD
with a full-screen Amalfi map, real place names and road numbers, zone-based
crash damage, a driver-eye cockpit view, a live 3D garage showroom, day/night
cycle with drifting clouds, lane-disciplined two-way traffic on every route,
drift scoring, a timed **Horizon Sprint**, procedural audio and autosave.

**Play live:** https://horizon-drive.wert-coder.workers.dev

**Current release:** v0.8.0 — live multiplayer (same-origin Worker + Durable
Object rooms, quick + private code rooms, lobby/ready/laps, countdown, race
sync, contact damage/wreck/respawn, results/rematch/reconnect, 102/102
`qa:race`), Broadcast UI relaunch with a real Amalfi Coast map (17 landmarks +
3 gallerie pins, road shields, 2048² shared relief, GPS route/ETA and
mode-gated fast travel), per-zone crash physics, and the v0.6.0/v0.7.0
foundation (4 vehicles + garage, damage 2.0 + Game Over, driver-eye POV,
Horizon Ring Time Trial, live 3D showroom, endless streaming, Horizon
Sprint).

**In development (not deployed):** v0.9.0 on
`feat/mp-v09-tracks-collisions-ui` — redesigned 2,738.08 m Horizon Ring,
Endless Highway 3 km / 5 km multiplayer sprint on the same lobby/race/
results flow, physical car-car collisions with server-authoritative
symmetric damage, redesigned join/lobby UI with track/laps/distance
controls, and an updated roadmap. Local `qa:race` 119/119. Plan:
[`docs/plans/v0.9-mp-tracks-collisions-ui.md`](docs/plans/v0.9-mp-tracks-collisions-ui.md).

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
| `npm run qa:damage` | Damage brackets, wear, leak, Game Over, mode-aware restart, per-zone crash effects |
| `npm run qa:crash` | Direction-aware traffic contact cases |
| `npm run qa:handling` | Launch, steering, full-lock grip, braking, handbrake drift |
| `npm run qa:garage` | Live 3D showroom, roster/paint swaps, frame/render budgets, fallback, phone fit |
| `npm run qa:circuit` | Horizon Ring world/barriers, countdown, laps/sectors, records, Game Over/exit, phone fit |
| `npm run qa:mobile` | Real hit-tested touch controls and layout on a phone viewport |
| `npm run qa:pov` | Camera modes, driver-eye cockpits, steering, framing, phone POV |
| `npm run qa:preview` | Open Graph / Twitter card metadata and share image |
| `npm run qa:visual` | Hero-state screenshot set for look review |
| `npm run qa:race` | Local Worker/DO multiplayer: raw WebSocket protocol + Chromium 2–4 client lobby/race/results + mobile flows (starts its own `wrangler dev --local` on :8787 after a build) |
| `npm run og` | Regenerate the 1200×630 share card (needs preview) |

## Deploy

The live build is served by **Cloudflare Workers Static Assets** from `dist/`
(`wrangler.jsonc`), with cache headers from `public/_headers` (hashed
JS/CSS immutable for a year, GLB cached for 30 days, `index.html`
revalidated). The same Worker (`worker/index.ts`) handles same-origin
`/api/health` and `/ws` multiplayer upgrade routing to two SQLite-backed
Durable Object rooms (`RaceRoom`, `Matchmaker`). Single-player makes no
runtime network calls; there are no third-party runtime hosts or remote
assets.

```sh
npm run deploy     # tsc + vite build + check:worker, then wrangler deploy
node scripts/qa-aaa.mjs https://horizon-drive.wert-coder.workers.dev/
```

`main` and the live site are kept in sync (see `AGENTS.md`). Release rules,
version numbering and the full checklist live in `docs/RELEASES.md`.

## Modes

- **Free Roam / New Drive** — the 6.4 km² Amalfi Coast island (±3060 m
  boundary): 3+3-lane highway with a raised median barrier, mountain pass,
  town loop with curbs, valley forest loop and eight two-way connectors, with
  real Amalfi landmarks, three gallerie/tunnels and a full-screen map (`M`).
- **Endless Highway** — infinite streamed 3+3-lane freeway with elevated
  viaducts, piers, lamps and a deterministic resume from any saved point.
- **Horizon Sprint** — timed run through 10 glowing gates on the highway loop
  with a live timer, next-gate arrow, finish card and persistent best time.
- **Horizon Ring Time Trial** — standalone closed circuit (2,738.08 m on
  the v0.9 redesign; 2,795.89 m in v0.8, 14 m asphalt, runoff, solid barrier
  walls, start/finish + 2 sector gates) with a 4 s countdown,
  3 timed laps, sector splits, best lap/total records and its own closed-loop
  minimap; `R` restarts with a fresh car.
- **Multiplayer Race** — live 2–8 player races on the Horizon Ring (host
  laps 2–5) or the traffic-free Endless Highway sprint (3 or 5 km, v0.9
  branch): redesigned setup with primary quick race and a room-code join
  card, or private 5-character room codes, vehicle/paint sync, host
  track/lap/distance selection, ready/start, 4 s countdown, 20 Hz netcode
  with prediction/reconciliation/interpolation, server-authoritative
  progress, physical car-car collisions + contact/wall damage, wreck →
  upstream respawn with invulnerability, results, rematch and reconnect
  grace. No pause in multiplayer (`Esc` leave confirm).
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
leak and damaged-only wear (redline/boost/off-road). Per-zone damage adds
location-specific effects: engine damage cuts power/top speed and speeds the
leak, front damage reduces steering lock/braking and pulls the wheel, rear
damage weakens brakes and rear grip, side damage adds drag and pulls toward
the damaged flank; zones reset on fresh runs/heals. Wrecked locks controls
and opens Game Over. `R` in Free Roam/Endless repositions in-lane without
repairing, `R` in Horizon Sprint restarts the sprint, `R` in Time Trial
restarts the run with a fresh car, and `R` never escapes Game Over. Pause
restart and Game Over RESTART resume the active mode with a fresh car.

## Features

- **6.4 km² procedural Amalfi Coast island** with profile-driven roads:
  3+3-lane highway (20 m) with raised median barrier, two-lane 1+1 mountain
  pass (12 m, double-yellow), town loop with curbs, valley forest loop, eight
  two-way connectors, exact junction trims/aprons, Amalfi landmarks and
  gallerie.
- **Broadcast UI + Amalfi map**: F1-style timing strip, centre-bottom
  telemetry dash with ABS/TCS/HP/G readouts, draggable heading-up radar and
  compact menus; full-screen `M` map with pan/zoom 1–4.5×, 17 landmarks + 3
  gallerie pins, SS163/SS366/SP1/SP2/SP7/SP208 shields, GPS route with
  distance/ETA, mode-gated fast travel, keyboard controls and phone layout.
  The world map and driving radar share one 2048² satellite-hillshade relief
  baked in ~5 ms slices on the title screen (open-sea flood fill, terraced
  valley, Monti Lattari karst, Positano rooftops). System fonts only — no
  Google Fonts and no remote requests.
- **Endless Highway**: infinite streamed 3+3-lane freeway with 2.5 ms/frame
  budgeted chunk streaming, double-buffered outer terrain tiles, incremental
  horizon skirt, elevated viaducts (13 m deck, piers, lamps, signs) and a
  40-car two-way lane-disciplined fleet with local north-up minimap ribbon.
- **96-car traffic fleet** across the 10 static routes on shared lane centres:
  blind-spot-aware lane changes, recovery, SAT separation, open-route recycle
  and geometry-matched collision colliders, with far-LOD wheels/shadows beyond
  72 m and culling beyond 1050 m.
- **Solid world**: swept/adaptive two-circle player physics against thin
  capsule guardrails, building/tree/rock/pole/pier/billboard/tunnel/bridge
  colliders, a visible ±3060 m boundary barrier ring, solid traffic/wildlife/
  circuit barrier walls and a camera boom that pulls in before obstacles.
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
- **UI**: Broadcast title, garage, pause, Game Over, settings (quality, FOV,
  volume, mute, sensitivity, camera shake, day length, camera mode),
  multiplayer lobby/results, world map, touch controls and responsive phone
  layouts.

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
| World map | M | — |
| Mute | N | — |
| Units (km/h ↔ mph) | U | — |
| Pause | Esc | Start |

While the world map is open it owns the keyboard: `Tab` cycles pins, `Enter`
sets a route, `F` fast-travels (when the mode allows), `X` clears, `R`/`0`
resets the view, `C` centres on the player, `M`/`Esc` closes without pausing.

On phones and touch screens the game shows on-screen steering, pedals, drift,
boost, horn, camera and pause buttons, plus touch legends in menus. Add
`?touch=1` to force the touch layer on a desktop browser. Vehicle and paint
selection live in **Garage** on the title and pause menus.

## Tech

Vite · TypeScript (strict) · three.js r170, plus a same-origin Cloudflare
Worker + Durable Object rooms (`worker/`) for multiplayer over `/ws` and
`/api/health` only. Single-player makes no runtime network calls and there
are no third-party runtime hosts or remote assets. The vehicle fleet is built
in Blender (`tools/blender/`); terrain, roads, props, the Amalfi relief
basemap, sky, textures and audio are generated at runtime. Shared pure
contracts live in `src/shared/` (vehicle specs, damage rules, road profiles,
lane state machine, collision shapes, protocol, circuit path and race rules).

## Project docs

- `docs/PLAN.md` — vision, scope, milestones
- `docs/ARCHITECTURE.md` — modules, contracts and systems
- `docs/RELEASES.md` — version train, release process and checklist
- `docs/STATE.md` — resume state
- `docs/TASKS.md` — task board
- `docs/QA.md` — verification log
- `CHANGELOG.md` — release history
- `docs/handoffs/` — per-wave and per-release build notes
