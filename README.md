# HORIZON DRIVE

Open-world 3D driving in the browser. A hand-built Blender sports coupe on a
procedural 4 km² island: arcade-sim handling, day/night cycle with drifting
clouds, traffic, drift scoring, a timed Horizon Sprint mode, procedural audio,
and autosave.

**Play live:** https://horizon-drive.wert-coder.workers.dev

![Title screen](docs/screenshots/title.jpg)

| Horizon Sprint | Town | Sunset | Night |
| --- | --- | --- | --- |
| ![Horizon Sprint](docs/screenshots/sprint.jpg) | ![Town](docs/screenshots/town.jpg) | ![Sunset](docs/screenshots/sunset.jpg) | ![Night](docs/screenshots/night.jpg) |

## Run

```sh
npm install
npm run dev        # http://localhost:5173
npm run build      # production bundle in dist/
npm run preview    # serve the production build
npm run qa         # headless smoke test + screenshots (needs a Chromium)
npm run qa:sprint  # Horizon Sprint gate/timer/best-time test
npm run qa:aaa     # acceptance checks: GLB, steering, crash, sprint
npm run qa:visual  # hero-state screenshot set for look review
npm run deploy     # build + publish to Cloudflare Workers (live site)
```

## Deploy

The live build is served by **Cloudflare Workers Static Assets** from `dist/`
(`wrangler.jsonc`), with cache headers from `public/_headers` (hashed
JS/CSS immutable for a year, GLB cached for 30 days, `index.html`
revalidated). There is no server code and no runtime network call.

```sh
npm run deploy     # tsc + vite build, then wrangler deploy
node scripts/qa-aaa.mjs https://horizon-drive.wert-coder.workers.dev/
```

`main` and the live site are kept in sync: every user-visible change is
deployed after it lands (see `AGENTS.md`).

## Controls

| Action | Keyboard | Gamepad |
|--------|----------|---------|
| Throttle | W / ↑ | RT |
| Brake / reverse | S / ↓ | LT |
| Steer | A D / ← → | Left stick |
| Handbrake / drift | Space | A |
| Boost | Shift | X |
| Camera | C | — |
| Horizon Sprint | T | — |
| Reset to road | R | — |
| Mute | M | — |
| Pause | Esc | Start |

## Features

- 4 km × 4 km procedural terrain with highway, mountain and town road loops,
  detail grain, grass/rock/sand variation and snow-dusted peaks
- Hand-modelled Blender hero car (clearcoat paint, glass canopy, forged wheels,
  brakes, carbon aero) with crash damage, brake/reverse lights and boost glow
- Raycast-suspension car: 6-speed auto gearbox, boost, drift, terrain-aware
  grip, headlights that come on at dusk, skid marks, smoke and dust
- Collidable AI traffic that yields and recovers after a bump
- Day/night cycle with procedural drifting clouds, sun, moon, stars, fog,
  player-following shadows and bloom
- **Horizon Sprint**: 10 glowing gates around the highway loop, live timer,
  next-gate arrow, beacon column, finish card and persistent best time
- Canvas speedometer, minimap, drift score, toasts, cinematic title and pause
- Procedural WebAudio engine and effects
- Save/resume with autosave, plus persistent settings (quality, volume, mute,
  steering sensitivity, day length)

## Tech

Vite · TypeScript · three.js r170. No backend and no runtime network calls.
The hero car is a hand-built Blender GLB (`tools/blender/`); terrain, roads,
props, sky, textures and audio are generated at runtime.

## Project docs

- `docs/PLAN.md` — vision, scope, milestones
- `docs/ARCHITECTURE.md` — modules and contracts
- `docs/TASKS.md` — task board
- `docs/STATE.md` — resume state
- `docs/SWARM.md` — parallel agent protocol
- `docs/QA.md` — verification log
- `docs/handoffs/` — per-module build notes
