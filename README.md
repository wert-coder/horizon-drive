# HORIZON DRIVE

Open-world 3D driving in the browser. Procedural world, arcade-sim handling,
day/night cycle, traffic, drift scoring, procedural audio, and autosave.

## Run

```sh
npm install
npm run dev       # http://localhost:5173
npm run build     # production bundle in dist/
npm run preview   # serve the production build
```

## Controls

| Action | Keyboard | Gamepad |
|--------|----------|---------|
| Throttle | W / ↑ | RT |
| Brake / reverse | S / ↓ | LT |
| Steer | A D / ← → | Left stick |
| Handbrake / drift | Space | A |
| Boost | Shift | X |
| Camera | C | — |
| Reset to road | R | — |
| Mute | M | — |
| Pause | Esc | Start |

## Features

- 4 km × 4 km procedural terrain with highway, mountain and town road loops
- Raycast-suspension car: gearbox, boost, drift, terrain-aware grip
- AI traffic, day/night cycle, sky, stars, shadows, bloom
- Canvas speedometer, minimap, drift score, toasts
- Procedural WebAudio engine and effects
- Save/resume with autosave and persistent settings (quality, volume,
  steering sensitivity, day length)

## Tech

Vite · TypeScript · three.js r170. No assets, no backend.

## Project docs

- `docs/PLAN.md` — vision, scope, milestones
- `docs/ARCHITECTURE.md` — modules and contracts
- `docs/TASKS.md` — task board
- `docs/STATE.md` — resume state
- `docs/SWARM.md` — parallel agent protocol
- `docs/handoffs/` — per-module build notes
