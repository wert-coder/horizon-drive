# State — resume here

**Phase:** Wave 4 "living world" complete and integrated; v0.3.2 (junction
guardrail hotfix + grip/braking/speed-feel pass: eager steering, planted
cornering, strong coast-down/brakes, speed-scaled blur/FOV/HUD) deployed to
Cloudflare Workers. Live site:
https://horizon-drive.wert-coder.workers.dev — QA green locally and against
production.
**Last updated:** 2026-12-18.

## How to resume in a fresh session

1. `cd horizon-drive && npm install`
2. Read `docs/STATE.md` (this file), then `docs/TASKS.md`, then `docs/SWARM.md`.
3. Run `./scripts/resume.sh` — prints git log, dirty files, open tasks, state.
4. Run `npm run check`; fix any red before new work.
5. Claim open tasks in `docs/TASKS.md` (`[>]`), implement, verify, update state.

## Current status

- Game is fully playable: title → drive → drift/boost → crash → pause →
  save & quit → reload → continue, plus Horizon Sprint from title or pause.
- Hero car: hand-modelled Blender sports coupe (`public/models/car.glb`,
  built by `tools/blender/build_car.py` + `car_lib.py`), loaded through
  `src/vehicle/car-model.ts` with per-instance paint, brake/reverse/boost
  lights, headlight glow and crash wear. Procedural fallback stays if the
  GLB is missing. Same GLB powers the traffic cars with distinct paints.
- Lighting: procedural PMREM studio-sky IBL feeds clearcoat paint and glass;
  paint/glass tuned for the game's tone mapping.
- World: 4 km² terrain with carved road beds, 10 splines — six-lane highway
  (20 m), mountain pass with double yellow (12 m), town loop with curbs
  (11 m), new valley forest loop (11 m) + connectors — procedural
  asphalt/lane textures, 3.4k trees, shrubs, rocks, 40–72 building town with
  landmark set, valley ranger cabin + fire lookout, guardrails, power lines,
  sign gantries, billboards, wind turbines, radio mast, night lights, clouds,
  day/night cycle, stars, bloom. Nature is chunk-instanced (trees/rocks 900 m,
  grass/flowers 1200 m) so far chunks leave the main pass.
- Driving feel: raycast-suspension car with ground-relative damping and
  frame-rate-independent tilt/heave smoothing, 6-speed auto, drift +
  countersteer, boost, terrain-aware grip, crash impacts that stop the car
  (no bounce) with damage, camera shake, HUD crash banner, audio crash,
  smoke/dust, skid marks. Handling pass v0.3.2: speed-tapered steering lock
  with no grip clamp (22 m/s² lateral, 14/s lateral rate), brakes 13.5 m/s²,
  coast-down 3.4 + 0.08·v, handbrake still X-only drift. 0–100 5.0 s,
  100 km/h full-lock 0.6 s = +22.9° with 0.07 slip, coast 100→0 in 4.6 s,
  brake 100→0 in 1.9 s (headless probe).
- Camera: spring-damped chase / far / hood modes with 3-axis velocity
  feed-forward (grade-stable framing), lean, speed+boost FOV kick
  (chase +11°, far +9°, boost +3°), impact-only shake scaled by settings,
  title orbit on the menu; radial speed blur + chromatic fringe + vignette
  ramping 0.03 @100 → 0.09 @200 → 0.13 @250 km/h, HUD speed arc/digits glow
  and swell with speed.
- Traffic: 44 GLB AI coupes, alternating direction, lane centres derived from
  spline width (3 lanes each way on the highway), merged shared geometry with
  per-car paint, far-LOD wheels/shadows beyond 72 m, hidden beyond 1050 m;
  they follow splines, avoid the player, collide, yield after a bump and
  recover.
- Wildlife: 6 deer herds (24 deer, doe/buck antlers) and 6 bird flocks (54
  birds) around forest/valley; graze → alert → flee from the car, scatter at
  the horn; dynamic colliders with low damage.
- Controls: WASD/arrows drive, X handbrake/drift, Shift boost, Space horn,
  C camera, T sprint, R reset, M mute, Esc pause; gamepad stick + RT/LT +
  A/B/X/Start; on-screen touch pedals, steering, drift, boost, horn, camera
  and pause on phones (`?touch=1` forces the layer).
- Horizon Sprint: 10 glowing gates on the highway loop, live timer, next-gate
  arrow, beacon, finish card, T retry, best time persisted under
  `horizon-drive.sprint.v1`.
- HUD: speedometer with RPM/boost/gear, minimap, clock/surface/FPS, drift
  score, toasts, crash damage banner.
- Menus: cinematic title, pause, settings (quality, FOV, volume, mute,
  sensitivity, camera shake, day length), focus trap, responsive layout.
- Audio: procedural engine/wind/skid/rumble/boost + crash/gate/finish/UI ticks,
  pause bus.
- Save: versioned, validated, autosave every 20 s, in-memory fallback.
- QA: `npm run check`, `build`, `qa`, `qa:sprint`, `qa:aaa` (19 checks),
  `qa:mobile` (11 checks), `qa:visual` all pass with 0 console issues;
  screenshots refreshed in `docs/screenshots/` (incl. `mobile.jpg`); log in
  `docs/QA.md`.
- Deploy: Cloudflare Workers Static Assets (`wrangler.jsonc`, `dist/`,
  cache rules in `public/_headers`); `npm run deploy` builds and publishes;
  `qa:aaa` passes against the live URL. Keep the deploy in sync after every
  user-visible change (rule in `AGENTS.md`).

## Completed wave 3

| Agent | Delivered | Handoff |
|-------|-----------|---------|
| orchestrator | Blender hero car + GLB loader, PMREM IBL, crash wiring, title orbit, QA, docs | `docs/handoffs/car-model.md` |
| vehicle | chase/far/hood camera rebuild, GLB traffic with paints, crash physics | `docs/handoffs/vehicle.md` |
| systems | procedural audio overhaul (crash, gates, finish, UI, pause bus) | `docs/handoffs/systems.md` |
| interface | HUD/menus/settings redesign, focus trap, responsive CSS | `docs/handoffs/ui.md` |
| world-dressing | full PropSystem rebuild (town, nature, infrastructure, night lights) | `docs/handoffs/world-dressing.md` |
| world-core | bed carve, exact ribbon heights, junction warp, procedural road textures, curbs | `docs/handoffs/world-core.md` |

## Completed wave 4 (v0.3.0)

| Area | Delivered | Handoff |
|------|-----------|---------|
| orchestrator | wider 10-route world + valley loop, 44-car two-way traffic with merged kit/LOD, deer + birds, horn + rebound to X, touch controls, chunked nature, valley lookout, speed blur + impact-only shake, QA extensions | `docs/handoffs/v0.3.0.md` |
| orchestrator | junction guardrail hotfix (v0.3.1), grip/braking/steering + speed-FX feel pass (v0.3.2) | `docs/handoffs/feel-v0.3.2.md` |

Orchestrator owns `src/core/types.ts`, `src/main.ts`, `src/core/engine.ts`,
`src/vehicle/car-model.ts`, `public/models/*`, `tools/blender/*`, `docs/*`,
integration, QA and commits.

## Next actions

1. Verify gamepad on physical hardware (T32).
2. Do a real-speaker listening pass on the procedural audio (incl. horn).
3. Smooth junction texture seams; place unused speed/welcome sign rects.
4. Tune traffic density/LOD against low-end phones now that touch play exists.
5. Pick backlog items from `docs/TASKS.md`: photo mode, weather, radio,
   ghost replay.

## Known issues

- Gamepad path unverified on physical hardware.
- Audio verified against a mocked WebAudio graph; needs a listening pass.
- Sprint beacon blooms strongly within ~50 m of a gate at night; tune
  `BEACON_*` in `src/game/sprint.ts` if it feels too hot.
- Traffic is kinematic (one circle collider per car) and does not collide
  with props or other traffic.
- Nature is chunk-instanced; draw calls sit ~215–295 with traffic. Speed-blur
  pass still runs on the low-quality path.
- Wildlife flee steering is straight-line (can clip trees during long chases).
- Touch controls verified with synthetic pointer events and mobile emulation;
  physical iOS/Android pass still pending.
- Guardrails/delineators/streetlights are now kept off all roadways and stop
  short of junction mouths; `qa:aaa` asserts 0 static colliders on asphalt.
- Junction mouths can show a mild asphalt-tone seam where two road styles
  meet (visual only; no height pokes).
- Mountain loop grade maxes at 9.0%.
- High quality starts at native CSS pixels and steps the render scale down to
  0.85 / 0.75 on slower GPUs when a window stays under 48 fps.

## Commands

```sh
npm install
npm run dev       # local play
npm run check     # typecheck
npm run build     # production build
npm run preview   # serve dist on :4173
npm run qa        # headless smoke test (needs Chromium)
npm run qa:sprint # headless Sprint test
npm run qa:aaa    # acceptance checks: GLB, steering, horn, traffic, wildlife, crash, sprint
npm run qa:mobile # touch controls on an emulated phone
npm run qa:visual # hero-state screenshot set
npm run deploy    # build + publish to Cloudflare Workers
./scripts/resume.sh --check
```
