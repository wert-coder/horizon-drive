# Architecture

## Stack

Vite + TypeScript (strict) + three.js r170. No runtime dependencies beyond
three. No external assets: all geometry, textures and audio are procedural.

## Module map

```
src/
  main.ts               wiring, game state machine, save flow, HUD data
  shared/               pure, dependency-free simulation contracts (client + Worker + QA)
    vehicle-specs.ts    roster specs, paints, camera/HUD/audio/model metadata
    damage-rules.ts     impact formula, stages, critical leak, damaged-only wear
    road-profile.ts     road profiles, lane centres, paint/barrier/bridge specs
    lanes.ts            lane-state machine, clearances, recovery, recycle helpers
    collision.ts        circle/capsule/OBB contacts, SAT overlap, circle sweep
    circuit-path.ts     Horizon Ring centerline, gates, grid, progress queries
    race-rules.ts       sector/lap progression, standings, wrong-way, respawn pose
  core/
    engine.ts           renderer, camera, composer/bloom, RAF loop
    input.ts            keyboard + gamepad → CarControls
    types.ts            FROZEN contracts shared by all modules
  world/
    terrain.ts          heightfield, detail texture, surfaces (WorldSampler)
    roads.ts            spline loops, ribbon meshes, nearest query (RoadQuery)
    props.ts            trees/rocks/buildings/poles + colliders (ColliderWorld)
    sky.ts              sky/cloud shader, sun/moon, stars, fog, day cycle
  vehicle/
    car.ts              player vehicle physics + visuals + effects
    car-model.ts        Blender GLB loader, material tuning, per-instance paint
    traffic.ts          AI cars following road splines + dynamic colliders
  camera/chase.ts       chase/far/hood camera
  game/
    sprint.ts           Horizon Sprint gates, timing, overlay, best time
    endless.ts          infinite streamed highway, traffic, local map source
    sprint.css          Sprint overlay styles
  ui/
    hud.ts              speedo, minimap, clock, drift score, toasts
    menus.ts            title/pause/settings
  audio/engine-audio.ts WebAudio engine/wind/tire/UI
  save/save.ts          versioned localStorage save + settings
tools/blender/          build_car.py + car_lib.py: hero car → public/models/car.glb
```

## Frame order

1. `input.update(dt)` — poll keys/pad.
2. `car.update(dt, controls)` — physics, visuals, telemetry.
3. World tick — static: `sprint.update`, `traffic.update`, `wildlife.update`;
   endless: `endless.update` (centreline window, chunks, tiles, skirt,
   endless traffic).
4. `sky.update(dt, focusPos)` — day cycle, clouds, shadow follow.
5. `chase.update(dt)` — camera.
6. `audio.update(telemetry, dt)` — engine sound follows RPM.
7. `hud.update(data)` — gauges/minimap.
8. `engine.render()` — composer (bloom) or plain renderer.

Paused freezes simulation; sky advances only when playing (and slowly on title).

## Shared pure modules (v0.6 foundation)

`src/shared/*` contains pure TypeScript with **no three.js, DOM or Node
imports**. The client, QA probes and (v0.7.0) the multiplayer Worker import
the same modules so physics tuning, damage, lane rules, the Horizon Ring
geometry and race validation stay identical everywhere.

- `vehicle-specs.ts` — the four-vehicle registry (`hatch`, `gt`, `muscle`,
  `trail`) with physics, durability, camera anchors, HUD/audio scales and
  model paths; default remains `gt`.
- `damage-rules.ts` — pure impact damage, damage stages and effects, leak
  and damaged-only wear, plus normalized cosmetic damage.
- `road-profile.ts` — per-kind widths, lane counts/centres, paint, curbs,
  barriers, median and bridge specs.
- `lanes.ts` — lane offsets, safe margins, blind-spot clearances, lane-state
  stepping, recovery and recycle lane selection.
- `collision.ts` — 2D circle/capsule/OBB contacts and SAT, convex sweep,
  polyline queries. Runtime `Collider` gains optional schema-v2 fields
  (`id`, `shape`, capsule endpoints, vertical span, previous pose, `tag`).
- `circuit-path.ts` — deterministic ~2.8 km `Horizon Ring` centerline,
  arc-length sampling, 3 sector gates, 8 grid slots, corridor queries.
- `race-rules.ts` — gate-ordered sector/lap progression (shortcut-resistant),
  race clock, wrong-way detection, standings, upstream respawn selection
  (~14 m back, clamped inside the current sector, free lane), format helpers.

Runtime code migrates to these modules wave by wave (W13+). Until then the
existing v0.5.5 behaviour and public APIs remain in place; new contracts in
`src/core/types.ts` are additive and optional.

## Conventions

- Units: meters, seconds, kg-ish. The static island is 4000 × 4000, centered
  on origin; the endless world reports a 40,000 km extent and clamps saves to
  ±10,000 km of arc length.
- Y up. Car forward is local **+Z**. Yaw = `atan2(forward.x, forward.z)`.
- Strict TypeScript; no `any` unless unavoidable.
- No new npm dependencies, no external assets, no network calls at runtime.
  The hero car is the one shipped asset, built in Blender and exported to
  `public/models/car.glb` (`docs/handoffs/car-model.md`).
- Hot paths avoid allocations (reuse scratch vectors).
- Module boundaries are the interfaces in `src/core/types.ts`; do not change
  exported signatures without updating the orchestrator.

## State machine (main.ts)

`title → playing ↔ paused → title`

- Title: menus visible, car parked at spawn, sky ambient.
- Playing: full sim, autosave every 20 s. Two worlds share the loop: the
  static island and the streamed Endless Highway. `main.ts` routes
  `WorldSampler`/`ColliderWorld` calls to the active world and hides the
  other world's groups.
- Paused: menus visible, sim frozen, save on entry.

## Save schema

`horizon-drive.save.v1` in localStorage:
player position/quaternion, timeOfDay, stats, and optional `endless`
(`s`, `lateral`, welded `anchor`) when saving on the highway. Settings live
under `horizon-drive.settings.v1`; the Sprint best time lives under
`horizon-drive.sprint.v1`. All are validated on load; corrupt data is ignored.

## Link previews

`index.html` carries Open Graph and Twitter `summary_large_image` metadata
with absolute production URLs, a canonical link and VideoGame JSON-LD. The
share card is `public/og.jpg` (1200×630, generated from the live title screen
with the menu chrome hidden by `scripts/og-image.mjs`, `npm run og`).
`scripts/qa-preview.mjs` (`npm run qa:preview`) crawls the page as a social
bot, validates every tag, and fetches the image to check its type, dimensions
and size. `/og.jpg` gets a one-day cache header; HTML stays revalidated.

## Performance notes

- Terrain: single displaced plane (~384² verts) + vertex colors + one 512²
  detail texture.
- Sky: one dome shader for gradient, sun/moon, stars and clouds; no extra
  cloud mesh or per-frame allocations.
- Props: InstancedMesh per variant; spatial hash for collision queries.
- Traffic: 12 reusable collider objects, updated in place.
- Roads: ribbon meshes; nearest-road query uses a uniform grid over samples.
- Shadows: one directional light, 1024² map over a 72 m box, texel-snapped
  to the player.
- Quality: high starts at native CSS pixels (ratio 1) and adaptively steps
  down 1 → 0.85 → 0.75 if a window holds under 48 fps; low is ratio 1 with
  bloom and composer off.
- Deploy: fully static `dist/` on Cloudflare Workers Static Assets
  (`wrangler.jsonc`), cache rules in `public/_headers`; `npm run deploy`
  builds and publishes. No server code, no runtime network calls.
