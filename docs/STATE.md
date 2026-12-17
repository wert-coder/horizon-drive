# State — resume here

**Phase:** Wave 3 "AAA overhaul" complete and integrated; v0.2.4 (ride +
camera shake fix) deployed to Cloudflare Workers. Live site:
https://horizon-drive.wert-coder.workers.dev — QA green locally and against
production.
**Last updated:** 2026-12-17.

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
- World: 4 km² terrain with carved road beds, 3 road loops (4-lane highway,
  mountain pass with double yellow, town loop with concrete curbs) + 4
  connectors, procedural asphalt/lane textures, 3.4k trees, shrubs, rocks,
  40–72 building town with landmark set, guardrails, power lines, sign
  gantries, billboards, wind turbines, radio mast, night lights, clouds,
  day/night cycle, stars, bloom.
- Driving feel: raycast-suspension car with ground-relative damping and
  frame-rate-independent tilt/heave smoothing, 6-speed auto, drift +
  countersteer, boost, terrain-aware grip, crash impacts that stop the car
  (no bounce) with damage, camera shake, HUD crash banner, audio crash,
  smoke/dust, skid marks.
- Camera: spring-damped chase / far / hood modes with 3-axis velocity
  feed-forward (grade-stable framing), lean, speed+boost FOV kick, impact
  shake scaled by settings, title orbit on the menu.
- Traffic: 10 GLB AI cars follow splines, avoid the player, collide, yield
  after a bump and recover.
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
- QA: `npm run check`, `build`, `qa`, `qa:sprint`, `qa:aaa`, `qa:visual` all
  pass with 0 console issues; screenshots refreshed in `docs/screenshots/`;
  log in `docs/QA.md`.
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

Orchestrator owns `src/core/types.ts`, `src/main.ts`, `src/core/engine.ts`,
`src/vehicle/car-model.ts`, `public/models/*`, `tools/blender/*`, `docs/*`,
integration, QA and commits.

## Next actions

1. Verify gamepad on physical hardware (T32).
2. Do a real-speaker listening pass on the procedural audio.
3. Optional follow-ups noted in handoffs: chunk instanced nature for culling,
   place unused speed/welcome sign rects, smooth junction texture seams.
4. Pick backlog items from `docs/TASKS.md`: photo mode, weather, radio,
   mobile touch, ghost replay.

## Known issues

- Gamepad path unverified on physical hardware.
- Audio verified against a mocked WebAudio graph; needs a listening pass.
- Sprint beacon blooms strongly within ~50 m of a gate at night; tune
  `BEACON_*` in `src/game/sprint.ts` if it feels too hot.
- Traffic is kinematic (one circle collider per car) and does not collide
  with props or other traffic.
- Whole-world instanced nature (trees/rocks) is not chunked, so it always
  enters the main pass; first perf lever if the frame budget is tight.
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
npm run qa:aaa    # acceptance checks: GLB, steering, crash, sprint
npm run qa:visual # hero-state screenshot set
npm run deploy    # build + publish to Cloudflare Workers
./scripts/resume.sh --check
```
