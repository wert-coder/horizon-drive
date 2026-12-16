# Task board

Legend: `[ ]` open · `[>]` in progress · `[x]` done. Update this file when a
task changes state. Keep IDs stable.

## M0 — Foundation (orchestrator)

- [x] T00 Repo scaffold, Vite + TS + three, strict config
- [x] T01 Frozen contracts in `src/core/types.ts`
- [x] T02 Engine loop, post-processing, input, chase camera
- [x] T03 Stub modules wired end-to-end in `main.ts`
- [x] T04 Save system v1 + settings persistence
- [x] T05 Plans, architecture, swarm protocol, resume script
- [x] T06 First green build committed

## M1 — Swarm modules

### W1 world-core — terrain + roads
- [ ] W1-01 Noise heightfield, 4000×4000, vertex-colored, receives shadows
- [ ] W1-02 Exact `heightAt`/`normalAt` matching mesh displacement
- [ ] W1-03 Road network: 3 closed spline loops + connectors, ribbon meshes
- [ ] W1-04 Grid-accelerated `closest()` query, `splines` exposed
- [ ] W1-05 Terrain blends/flattens under roads; `surfaceAt` honors asphalt
- [ ] W1-06 Surface classification: asphalt/dirt/grass/sand

### W2 world-dressing — props + sky
- [ ] W2-01 Instanced trees/rocks/poles with spatial-hash colliders
- [ ] W2-02 Town cluster: buildings with emissive windows + colliders
- [ ] W2-03 Sky dome gradient, sun + moon, stars, fog sync
- [ ] W2-04 Day/night cycle with `setTime`, `setDayLength`
- [ ] W2-05 Shadow camera follows player, 2048 map

### V vehicle — car + traffic
- [ ] V-01 Raycast suspension car (4 wheels), tire grip model
- [ ] V-02 Engine torque curve, 6-speed auto gearbox, reverse
- [ ] V-03 Drift/handbrake, boost with reserve, air control
- [ ] V-04 Terrain normals + slope influence; prop collisions
- [ ] V-05 Procedural car mesh: lights, wheels, brake/boost glow
- [ ] V-06 Skid marks, tire smoke, dust particles
- [ ] V-07 Traffic: spline-following AI, offsets, avoidance, respawn

### UI interface — HUD + menus
- [ ] UI-01 Canvas speedometer + gear + RPM + boost
- [ ] UI-02 Minimap with roads, player arrow, traffic dots
- [ ] UI-03 Clock, distance, drift score, FPS, toasts
- [ ] UI-04 Title screen, continue, pause, settings panels
- [ ] UI-05 Settings: quality, volume, sensitivity, day length
- [ ] UI-06 Responsive layout down to 900 px wide

### S systems — audio + save
- [ ] S-01 Engine synth tied to RPM/throttle, master gain
- [ ] S-02 Wind, tire skid, offroad rumble, boost whoosh
- [ ] S-03 UI clicks; mute; pause ducking
- [ ] S-04 Save v1 validation, stats round-trip
- [ ] S-05 Settings migration/validation and corrupt-save handling

## M2 — Integration

- [ ] T10 Merge swarm output, resolve contract drift
- [ ] T11 `npm run build` green
- [ ] T12 Playtest: start → drive → drift → pause → resume
- [ ] T13 Save/reload round-trip verified

## M3 — Polish

- [ ] T20 Lighting/exposure/bloom tuning across day cycle
- [ ] T21 Menu and HUD visual polish pass
- [ ] T22 Camera feel (FOV, shake, collision) tuned
- [ ] T23 README controls + screenshots

## M4 — QA

- [ ] T30 5-minute session with zero console errors
- [ ] T31 Perf check, low-quality mode verified
- [ ] T32 Gamepad verified
- [ ] T33 Final commit + release tag

## Backlog (post v0.1)

- [ ] Photo mode
- [ ] Time-trial checkpoints
- [ ] Weather system (rain, wet grip)
- [ ] Radio stations / procedural synthwave
- [ ] Mobile touch controls
- [ ] Ghost replay of best run
