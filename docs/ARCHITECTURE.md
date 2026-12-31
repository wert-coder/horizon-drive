# Architecture

## Stack

Vite + TypeScript (strict) + three.js r170. No runtime dependencies beyond
three. No external assets: all geometry, textures and audio are procedural.
Single-player stays local; the only runtime network path is the same-origin
`/ws` multiplayer WebSocket, `/api/health`, and Worker-internal Durable
Object routing (W20+).

## Module map

```
src/
  main.ts               wiring, game state machine, save flow, HUD data
  shared/               pure, dependency-free simulation contracts (client + Worker + QA)
    vehicle-specs.ts    roster specs, paints, camera/HUD/audio/model metadata
    damage-rules.ts     impact formula, stages, leak/wear helpers (shared with MP)
    road-profile.ts     road profiles, lane centres, paint/barrier/bridge specs
    lanes.ts            lane-state machine (LaneState/stepLane), blind-spot clearances, recovery, recycle helpers
    collision.ts        shape-aware numeric contacts (circle/capsule/OBB), allocation-free 2D SAT, circle sweep TOI, rail skin
    circuit-path.ts     Horizon Ring centerline (v0.9 w1 redesign: 41 control points, 1,369 samples, 2,738.08 m), gates, grid, progress queries
    endless-path.ts     (v0.9) canonical Endless Highway path: 3 m centreline, lanes, pose/progress queries shared by runtime, Worker and QA
    track.ts            (v0.9) track catalogue + adapters: ring loop / highway point-to-point sprint, grid slots, distance clamp, pose/progress dispatch
    race-rules.ts       sector/lap + linear sprint progression, standings, wrong-way, track-aware respawn/corridor; W22 arbitration (pose budget, two-circle car gap, contact/wall damage, upstream respawn selection)
    protocol.ts         (W20/W21) multiplayer wire types, 14-number snapshot tuples, car flags, countdown/asphalt constants, room code/name/config validation; v0.9 optional track/distanceM + RoomConfig {laps,track,distanceM}
  net/
    protocol.ts         (W20) browser encode/decode helpers + hello builder
    room-client.ts      (W20/W21) WebSocket transport, reconnect token grace, ping/latency, optional raw-byte hook; feature flag ON (W21)
    race-client.ts      (W21/W22) lobby/race state glue: 20 Hz input/state streaming, prediction history + snap reconciliation, snapshot ring interpolation, remote exterior cars, HUD data; W22 event ring, wreck hold, respawn dedupe/resync, authoritative HP/flags, results/rematch; v0.9 track/distance state, local grid pose, remote-car collider queries (queryNear/querySwept) + reportCarHit
  core/
    engine.ts           renderer, camera, composer (bloom + depth-aware speed pass), RAF loop
    input.ts            keyboard + gamepad → CarControls
    types.ts            FROZEN contracts shared by all modules
  world/
    terrain.ts          heightfield, detail texture, surfaces (WorldSampler)
    roads.ts            spline loops, ribbon meshes, nearest query (RoadQuery)
    props.ts            trees/rocks/buildings/poles/rails + geometry-matched colliders, visible boundary ring
    sky.ts              sky/cloud shader, sun/moon, stars, fog, day cycle
  vehicle/
    car.ts              player vehicle physics (two-axle slip-angle tyres, load transfer, friction ellipses, ESC) + solid swept solver + 120 Hz visual heave + effects
    car-model.ts        keyed GLB loader, role-based PBR material tuning (fixed feature flags), paint/lights, cockpit nodes
    traffic.ts          AI traffic on static splines: shared lane state, clearance, recovery, open-route lifecycle
    lane-ai.ts          shared lane-AI glue for static + endless: pooled blockers, cruise offsets
  camera/chase.ts       chase/far/hood/driver rig, per-spec framing, solid-prop boom clearance
  game/
    sprint.ts           Horizon Sprint gates, timing, overlay, best time
    endless.ts          infinite streamed highway, 40-car lane-disciplined traffic, local map source
    sprint.css          Sprint overlay styles
  navigation/gps.ts     Amalfi landmark catalog (17 landmarks + 3 gallerie), route planner with distance/ETA
  world/amalfi.ts       Amalfi landmark set, gallerie/tunnel info, village dressing
  world/satellite-map.ts shared 2048² satellite-hillshade relief job (height grid → open-sea flood fill → colour → decoration), shared relief cache, vector road-network renderer
  ui/
    hud.ts              speedo, minimap, clock, drift score, toasts, race + multiplayer race HUD (Broadcast shell: timing strip, telemetry dash, heading-up radar)
    world-map.ts        full-screen Amalfi Coast map overlay (M): shared relief basemap, pan/zoom 1–4.5×, pins/selection, GPS route, fast travel, legend/scale/north/coords
    menus.ts            title/pause/settings/garage/multiplayer setup/lobby/leave views
    broadcast.css       Broadcast skin (title + inner views, race HUD/MP overlays, touch; system font stacks)
  audio/engine-audio.ts WebAudio engine/wind/tire/UI
  save/save.ts          versioned localStorage save + settings (healthy-only HP, >=25% load clamp)
worker/                Cloudflare Worker + Durable Object classes (W20+, bundled by wrangler, strict check)
  index.ts              fetch entry: /ws upgrade (room/quick) -> RaceRoom, /api/health, else ASSETS
  race-room.ts          RaceRoom DO: hibernatable WebSockets, join/roster/token grace/host migration, lobby track/laps/distance config (v0.9 host-only coercion), start/countdown/GO, validated input/state + acks, server progress, 30 Hz tick + 20 Hz snapshots; W22 cap/corridor/pose budget, contact-damage arbitration + overlap scan, wreck beat/respawn/resends, finish/results/timeout, returnLobby/rematch; v0.9 per-track grid/corridor/sprint finish
  matchmaker.ts         Matchmaker singleton DO: quick-race open room list/allocation
  types.d.ts            minimal ambient Cloudflare runtime declarations (no workers-types dependency)
  tsconfig.json         strict worker + src/shared typecheck (`npm run check:worker`)
scripts/qa-race.mjs     W20/W21/W22 raw WebSocket QA + browser-client QA (qa-race-browser.mjs) + raw W22 WS QA (qa-race-w22-raw.mjs)
scripts/qa-race-browser.mjs W21 Chromium 3–4 client lobby/countdown/sync/HUD/leave flow + mobile layout checks + W22 damage/wreck/respawn flow
scripts/qa-race-w22-raw.mjs W22 raw WS arbitration, respawn, results, reconnect and rematch checks + v0.9 multi-track config/grid/sprint/rematch checks
tools/blender/          build_fleet.py + fleet_lib.py + fleet_cars.py + fleet_kit.py + fleet_interior.py: 4-car fleet → public/models/*.glb
                        build_car.py + car_lib.py: legacy v0.5 coupe builder/helpers
```

## Multiplayer backend skeleton (W20)

Feature flag `MULTIPLAYER_FEATURE_ENABLED = false`; nothing imports
`src/net/` from `main.ts` and no UI is exposed in W20. The production game
bundle is byte-identical to v0.7.0 until W21 wires the UI.

- **Worker routing** (`worker/index.ts`, `wrangler.jsonc`): Cloudflare
  Worker with `assets.binding: "ASSETS"` and `run_worker_first` for `/ws`
  and `/api/*`; static `/`, `/assets/*`, `/models/*`, `/og.jpg` keep routing
  through `ASSETS.fetch(request)`. `GET /api/health` returns service/protocol
  metadata with `cache-control: no-store`; unknown `/api/*` is JSON 404.
  `GET /ws?room=CODE` maps to `RACE_ROOM.idFromName('room:' + CODE)`,
  `GET /ws?quick=1` allocates via `MATCHMAKER.idFromName('matchmaker')`,
  and `room`+`quick` together or an invalid 5-char code returns JSON 400;
  non-upgrade requests get 426. Worker/WS responses set their own no-cache
  headers; static `public/_headers` still applies to assets.
- **Durable Objects** (`worker/race-room.ts`, `worker/matchmaker.ts`):
  SQLite-backed DO classes `RaceRoom` and `Matchmaker` declared with
  `migrations: [{ tag: "v1", new_sqlite_classes: [...] }]` and bindings
  `RACE_ROOM`, `MATCHMAKER`. `RaceRoom` uses the WebSocket Hibernation API
  (`state.acceptWebSocket`, `webSocketMessage`, `webSocketClose`,
  `getWebSockets`) with serialized player/token/rate-limit attachments.
  Max 8 players, 5-character room codes from the unambiguous alphabet
  (`ABCDEFGHJKLMNPQRSTUVWXYZ23456789`, no 0/O/1/I), host = first player with
  migration on disconnect/leave, 15 s reconnect-token grace, explicit
  `leave` frees the seat immediately, empty/expired rooms clear storage and
  alarms. 30 Hz alarm tick with 20 Hz placeholder snapshots (1/2 alternating
  tick gaps); `Matchmaker` serializes `/quick` allocations, checks existing
  lobby status via internal DO fetch, prunes stale/full rooms and creates a
  fresh code.
- **Protocol** (`src/shared/protocol.ts`, pure/no DOM/three; re-exported by
  `src/net/protocol.ts`): protocol version 1, 4 KB message cap, 120
  messages/s per connection, message types for hello/lobby/start/
  returnLobby/input/state/hit/wreck/respawnAck/finish/leave/ping and
  welcome/lobby/countdown/go/snapshot/event/respawn/results/error/pong.
  Snapshot cars are fixed 14-number tuples `[id, seq, x, y, z, yaw, vx, vz,
  steer, flags, hp, lap, sector, progress]` quantized by `toSnapshotTuple`;
  config whitelists: laps 2–5, `VehicleId` roster, paint palette, names
  sanitized to 1–14 code points. W20 validates/routes only hello, lobby
  state updates, leave, ping/pong; start/input/state/hit/wreck/finish/
  returnLobby handlers, damage/respawn authority, results and rematch are
  W21/W22.
- **Client transport** (`src/net/room-client.ts`): thin browser WebSocket
  client with injectable base URL, message/status callbacks, token resume,
  15 s reconnect window (fresh grace after a seated drop; pre-welcome
  failures retry only inside the connect window), exponential retry backoff
  (250 ms → 2 s) and 5 s ping/latency tracking. No gameplay state or UI yet.
- **Local dev / QA**: `worker/tsconfig.json` typechecks `worker/**/*.ts` and
  `src/shared/**/*.ts` with no `@cloudflare/workers-types` dependency
  (`npm run check:worker`). Vite `server.proxy` forwards `/ws` (ws: true)
  and `/api` to `http://127.0.0.1:8787`; preview inherits it. `qa:race`
  starts `npx --yes wrangler@4 dev --local --port 8787 --persist-to <temp>`
  after a build and drives raw WebSocket clients; it can also target a
  running Worker/preview URL. `.wrangler/` and `.dev.vars` stay gitignored.
- **DO eligibility**: confirmed before W20 (SQLite-backed DO migration probe
  deployed and removed; account limits intact), recorded in
  `docs/handoffs/W20.md`.

## Live multiplayer lobby + race sync (W21)

W21 turns the W20 transport skeleton into a playable private/quick race
flow. The feature flag `MULTIPLAYER_FEATURE_ENABLED` is `true` on
`feat/v0.8-w21`; production stays v0.7.0 until the v0.8.0 release.

- **Wire/protocol** (`src/shared/protocol.ts`, `src/net/protocol.ts`):
  optional `laps` on the `lobby` client message (host-only, clamped 2–5);
  shared `RACE_COUNTDOWN_MS` (4 000 ms), `CAR_FLAG_*` bits (disconnected,
  boosting, drifting, reversing, wrecked, invulnerable) and
  `CIRCUIT_ASPHALT_ELEVATION` (0.06) so client grid poses and server state
  agree on ground contact. `RoomClient.sendLobby(ready, vehicle, paint,
  laps?)`; pre-welcome failures retry in a short 1.8 s window (a welcome
  restores the full 15 s reconnect grace); optional `onRawMessage` hook for
  byte metrics.
- **Room DO** (`worker/race-room.ts`): host `lobby` updates also set
  `room.laps` and broadcast; `start` (host, lobby phase) sets `countdown`
  until `now + 4 s`, resets ready/input/state/progress and sends `countdown
  { startAt }` + fresh grid snapshot; the alarm tick flips `countdown →
  race` at expiry (`beginRace`), seeds missing states on the grid at
  asphalt elevation, seeds shared `RacerProgress` and sends `go { startAt }`.
  `input` (countdown/race) advances `ackSeq` (echoed in snapshots) but is
  not applied during countdown; `state` applies only in `race`, clamped
  (x/z ±700, y −5..40, velocity to 1.25× boost cap + 5, steer ±1, flags
  0..63 minus disconnected, yaw wrapped), monotonic by `seq`. Snapshot loop
  runs shared `advanceRacerProgress` per car. `returnLobby` (host) resets to
  lobby; `clearRoom` frees storage/alarms; joins during countdown/race close
  with code `4004` (`room_in_progress`). Race state persists about once per
  second. W22 adds authoritative validation, contact damage, respawn and
  results on top of these W21 messages (see the W22 section below).
- **Race client** (`src/net/race-client.ts`, new): wraps `RoomClient`;
  phases `idle → lobby → countdown → racing → finished`. Streams 20 Hz
  `input` (`seq`) + `state` samples, keeps a 64-entry predicted-pose history
  and reconciles echoed `ackSeq` against it — error `> 3 m`, countdown or
  respawn snaps the local car (`SNAP_COOLDOWN_MS` 250 ms, `onSnap`), with
  `debugInjectEchoError(dx, dz)` for QA. Remote cars interpolate a 32-slot
  snapshot ring at 110 ms delay with ≤150 ms extrapolation, snap on
  busy/teleport, spawn exterior-only per roster vehicle/paint (interior
  hidden, glass visible), spin/steer wheels and are disposed on leave.
  `getHudData()` feeds position/lap/lap times/standings/wrong-way (shared
  `race-rules`) plus connection/latency/room code; steady-state `update()`
  is allocation-free. `leave()` resets to `idle`/title cleanly.
- **Interface** (`src/ui/menus.ts`, `src/ui/hud.ts`, `src/ui/ui.css`): title
  gains `MULTIPLAYER RACE` → multiplayer setup view (QUICK RACE, CREATE
  ROOM, JOIN ROOM with 5-char code input, display name, vehicle + paint
  picker) and lobby (room code + copy, roster with name/vehicle/paint/
  host/you/ready/away badges, host lap selector 2–5, READY toggle, host
  START, LEAVE ROOM, inline status/errors with retry). In-race HUD uses
  `.hd-race.hd-active.hd-race-online` (inner `.hd-race-mp` panel):
  `MULTIPLAYER`, `ROOM <code> · <latency> MS` (or RECONNECTING/OFFLINE),
  `pos/total`, lap, up to 8 standings rows, `<kbd>ESC</kbd> LEAVE RACE`
  hint. Multiplayer has no pause: Esc toggles a `leave` confirmation view
  (KEEP RACING / LEAVE RACE) while the race clock keeps running and
  `sessionFlags.paused` stays false. Player names use `textContent` only.
  Mobile 844×390 / 390×844 layouts keep controls ≥38 px, in-viewport, no
  overlap/horizontal overflow.
- **Wiring** (`src/main.ts`): `RaceClient` callbacks drive menu views, world
  entry/exit, garage sync, HUD data and `__HD__` QA hooks (`multiplayer()`,
  `multiplayerHud()`, `multiplayerSnapError`, `multiplayerLeave`,
  `multiplayerStart`, `multiplayerSendLobby`, `multiplayerRematch`,
  `snapshot().multiplayer`, `snapshot().sessionFlags`). Entering a
  multiplayer race hides single-player traffic/races and spawns the local
  car on its grid slot; leaving restores the title state.

## Race rules, contact damage, respawn & results (W22)

W22 (`feat/v0.8-w22`, handoff `docs/handoffs/W22.md`) makes the RaceRoom
authoritative for race outcomes without changing the protocol version,
message shapes or 14-number snapshot tuples.

- **Shared rules** (`src/shared/race-rules.ts`, additive):
  `RACE_ARBITRATION` thresholds; `maxPlausibleSpeedMs(boostSpeedKph)`;
  `PoseBudget`/`refillPoseBudget`/`poseStepAllowed`/`spendPoseBudget`
  (rate `1.6 ×` cap, 34 m burst cap, 0.05 m slack); `carBodyGap` (two-circle
  car footprint), `contactDirection`, `carContactDamage`, `wallContactDamage`
  (shared `damage-rules` formula), `withinRaceCorridor`,
  `applyRacerRespawn`, `selectRespawnPose`; `RACE_RULES` gains
  `wreckBeatSeconds` 1.6, `respawnBackMeters` 14, `respawnSectorMargin` 4,
  `respawnHpFraction` 0.6, `respawnBoostFraction` 0.5,
  `respawnInvulnSeconds` 1.5, `finishTimeoutSeconds` 60,
  `maxForwardStepMeters` 34, `corridorPadding` 1.5.
- **RaceRoom** (`worker/race-room.ts`):
  - Validation: state accepted in `race`, velocity clamped to
    `maxPlausibleSpeedMs`, corridor check (`withinRaceCorridor`), pose
    budget per racer, client flags masked (server owns `WRECKED`/`INVULN`);
    counters exposed for QA.
  - Contact damage: car `hit` reports accepted only when body gap ≤ 2.5 m,
    closing speed 3..90 m/s, finite normal/point, shared pair cooldown
    350 ms, attacker window 6 hits/1000 ms; server computes damage from
    authoritative poses (`carContactDamage`, symmetric, mass factors,
    `damageTaken`/`direction`) and broadcasts `hit` then `damage` events.
    Wall `hit` reports need contact point ≤ 7 m from centre, closing speed
    2..45 m/s (out-of-window rejected), 300 ms cooldown,
    `wallContactDamage`. A 30 Hz overlap scan (`carBodyGap < -0.15 m`,
    closing ≥ 3 m/s) applies the same symmetric damage when reports are
    missed (`source:'overlap'`). Invulnerable, wrecked, finished and
    disconnected cars are skipped.
  - Wreck → respawn: HP ≤ 0 freezes pose/input/flags (`CAR_FLAG_WRECKED`),
    broadcasts `event wreck`, waits `wreckBeatSeconds` (1.6 s), then
    `selectRespawnPose` (14 m upstream, sector margin 4, free lane) sets
    pose at y 0.06, HP `max(1, round(maxHp × 0.6))`, invuln 1.5 s
    (`CAR_FLAG_INVULN`), moves progress back via `applyRacerRespawn`; the
    `respawn` notice is resent to the owner every 600 ms (max 4 resends /
    3 s) until `respawnAck`. Reconnect inside grace gets `go` + wreck/
    respawn or a position-resync `respawn` message and a reopened `seq`
    window.
  - Progress/end: sectors/laps/finish/wrong-way from shared helpers on the
    30 Hz tick; finishers lock input; after the first finisher the rest
    have `finishTimeoutSeconds` (60 s) before becoming `abandoned`; leaving
    or grace expiry during countdown/race records `finished`/`abandoned`;
    when no racing seats remain the room enters `results` and broadcasts
    `event raceEnd` + `results` (finished by time, then DNF by distance/best
    lap), persists results, and updates roster statuses. Reconnect into
    `results` replays `results`. Host `returnLobby` resets every racer and
    room field for a rematch; the next `start` re-enters countdown.
- **RaceClient** (`src/net/race-client.ts`): event ring (32) with
  `onEvent`/`onRespawn`/`onResults`; `serverNow()` offset from
  `welcome`/snapshots/pongs; public `sendHit`/`reportCarHit`/
  `reportWallHit`/`sendWreckHint`/`sendRespawnAck`/`getLastEvent`/
  `isLocalWrecked`/`isResultsActive`. Local wreck hold locks controls,
  freezes progress/reconcile and blocks input semantics while state keeps
  streaming; respawn notices are deduped by pose/HP/invuln signature and
  classified `'wreck'` vs `'resync'` (boost restore only for a real wreck,
  `restoreBoost`). Authoritative HP/flags update local and remote cars;
  `getHudData()` adds `invulnSeconds`, `respawning`, `finished`,
  `finishTime` and final-order standings; `getState()` adds hp/wreck/
  invuln/finish/respawn fields, `resultsActive/resultsReason/results`,
  `eventCount/events/lastEvent` (additive; W21 fields unchanged).
- **Vehicle/runtime** (`src/vehicle/car.ts`, `src/main.ts`):
  `setServerDamageAuthority(true)` in MP stops local impacts/leak/wear
  from mutating HP or wrecking while keeping crash physics/audio;
  `applyServerHp`/`setServerInvuln`/`setBoost` sync server state per frame
  and on events; `car.onImpact` reports walls (`mp.reportWallHit`) and
  skips solo damage/HUD in MP; `onEvent` drives toasts, damage flash and
  HP; `onRespawn` restores boost 0.5 after a real wreck; `onResults` opens
  the results view; results keep the world non-driving (neutral controls,
  no touch/horn); `triggerGameOver` is suppressed inside a MP world;
  `snapshot().multiplayer` adds `resultsOpen` and `resultsActive`.
  Car-car hit reporting (`reportCarHit`) is not wired from `main.ts`: live
  browser contact damage uses the server overlap scan, while the report
  path is covered by raw/browser QA.
- **UI** (`src/ui/menus.ts`, `src/ui/hud.ts`, `src/ui/ui.css`):
  `[data-view="results"]` overlay (`data-results="summary|list|empty|
  note|rematch|rematch-sub"`, host-only `mp-rematch`, `mp-leave`);
  HUD `.hd-race-wreck`, `[data-mp-race="invuln"]`, `[data-mp-race="await"]`;
  `.hd-mp-toast` + `notifyMultiplayerEvent` (WRONG WAY / LAP / FINAL LAP /
  FINISHED / WRECKED / BACK ON TRACK / JOINED / LEFT);
  `flashMultiplayerDamage` reuses the crash FX path with a directional
  `-N HP` popup; standings rows get `hd-finished`/`hd-away`; all dynamic
  text uses `textContent`.

## Frame order

1. `input.update(dt)` — poll keys/pad.
2. World tick then player (`stepWorldAndCar`): static `sprint.update`,
   `traffic.update`, `wildlife.update`; endless `endless.update` (centreline
   window, chunks, tiles, skirt, endless traffic); QA mover advance; then
   `car.update(dt, controls)` — solver, physics, visuals, telemetry; then
   `chase.update(dt)` — camera. World runs first so moving colliders resolve
   against the player's current frame pose (solid traffic).
3. `sky.update(dt, focusPos)` — day cycle, clouds, shadow follow.
6. `audio.update(telemetry, dt)` — engine sound follows RPM.
7. `hud.update(data)` — gauges/minimap.
8. `engine.render()` — once per RAF tick from the engine loop. High quality
   runs the composer (`RenderPass → UnrealBloomPass → SpeedBlurPass →
   OutputPass`); both ping-pong targets carry their own `DepthTexture`.
   Low quality uses the plain renderer; the showroom path renders the studio
   scene directly.

The engine loop derives `dt` from the rAF callback's presentation timestamp
argument (`time`), not from `performance.now()` sampled when the callback
runs: `dt = clamp((time - last) / 1000, 0, 0.05)`, `last = time`. The
50 ms cap covers background tabs and long hitches; the rAF timestamp keeps
the fixed-step accumulator's alpha (and therefore the interpolated player
render pose) tied to the display cadence instead of scheduling jitter.
`car.update` renders the player car, wheels, effects and telemetry/camera
pose from the interpolated `renderPos`/`renderYaw` (`prevPos → pos` by the
accumulator alpha). `__HD__.carPhysics()` exposes the exact render pose
additively as `renderPosition`/`renderYaw` for QA.

Paused freezes simulation; sky advances only when playing (and slowly on title).

## Shared pure modules (v0.6 foundation)

`src/shared/*` contains pure TypeScript with **no three.js, DOM or Node
imports**. The client, QA probes and (v0.8.0) the multiplayer Worker import
the same modules so physics tuning, damage, lane rules, the Horizon Ring
geometry and race validation stay identical everywhere.

- `vehicle-specs.ts` — the four-vehicle registry (`hatch`, `gt`, `muscle`,
  `trail`) with physics, durability, camera anchors, HUD/audio scales and
  model paths; default remains `gt`.
- `damage-rules.ts` — pure impact damage, damage stages and effects,
  `leakRate`/`wearRate` helpers (shared contract; solo no longer drains
  passively), and normalized cosmetic damage.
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

Runtime code migrates to these modules wave by wave (W13+). New contracts
in `src/core/types.ts` are additive and optional.

## Vehicle fleet, garage and models (W13)

- **Roster**: `hatch` (145/160 km/h, 1050 kg, 90 HP), `gt` (175/195,
  1280 kg, 100 HP, default), `muscle` (205/225, 1560 kg, 120 HP), `trail`
  (125/140, 1900 kg, 150 HP). `Car` reads the active spec on
  `setVehicle(id, paint)` (resets HP/boost, swaps the GLB model or the
  per-vehicle procedural fallback), `reset()` preserves HP/wreck state, and
  `restoreForNewRun(pos?, yaw?)` restores full health.
- **Spec-scaled feel**: HUD gauge max (`hudMaxKph`), engine audio
  (`audioMaxSpeedKph`, `engineProfile`), speed wind (`speedWindRefKph`),
  speed FX (`engine.setSpeedFx(..., refKph)` + `setSpeedFxCarPose`) and
  chase/far/hood camera
  framing all follow the active spec.
- **Garage**: title/pause `GARAGE` opens a 4-card roster with live backdrop
  preview, 8-swatch paint palette and 4 stats (top speed, boost, mass,
  durability). Choices persist with the save; mid-run changes apply on the
  next run (the garage shows a note).
- **GLB contract** (`public/models/{gt,car,hatch,muscle,trail}.glb`): +Z
  forward, +Y up, +X car left, ground-centre origin; nodes `Body` (with
  joined per-material meshes), `Wheel_FL/FR/RL/RR` (front at +Z, origins at
  wheel centres), and the cockpit subtree `Interior` → `Interior_Cabin`,
  `Steer_Wheel` → `SteerWheel_Mesh`, plus `DriverEye` under `Body`.
  `Steer_Wheel` carries a base tilt quaternion about X with the steering
  column along local `+Y`; `setSteerAngle(angle)` writes
  `steerWheel.rotation.y = +angle × 3.6` (Euler X tilt preserved; W15).
  In driver view the cockpit subtree is shown and the exterior shell/glass
  hidden; in exterior views it stays hidden and is excluded from the shadow
  pass and the traffic kit.
- **Loader**: `loadCarModel(url)` caches templates per URL, clones materials
  per instance (Paint/Taillight/ReverseLight/Headlight/BoostGlow/Glass) and
  reports `CarModelInfo` (dims, wheel centres, radius, wheelbase, track,
  cockpit node presence) that QA compares against the roster footprint.
- **Traffic** keeps the `gt` GLB merged into a vertex-coloured `TrafficKit`
  (cockpit nodes stripped). Per-vehicle NPC bodies are a later win.
- **Blender pipeline**: `tools/blender/build_fleet.py -- <outdir> [--only
  gt,hatch] [--render <dir>]` builds all four cars from station profiles +
  canopy curves + detail builders + the shared cockpit builder; `gt.glb` is
  copied to `car.glb`. `--render` writes exterior 3/4 studio previews and a
  driver-eye cockpit preview per vehicle (game FOV 68/66 and 2.0° down
  pitch). Each GLB is 0.9–1.4 MB. Cockpit framing (`resolve_cockpit` +
  `build_interior`): forward-set driver eye (`driverEye` z 0.05/0.18/0.18/
  0.20), thin flush roof header, slim A-pillars (0.040 × 0.034), tucked
  visors, and rear-view mirror off by default (`mirror_show` false) so the
  windscreen stays clear from top to cowl.

## Damage 2.0, wear and Game Over (W14)

- **Rules (`src/shared/damage-rules.ts`)**: `computeImpactDamage` uses
  `ΔHP = k · closingSpeed^1.5 · massFactor · dirFactor · kindFactor`
  (`k = 0.29` since W18b, lowered from 0.48; 3 m/s cosmetic floor, mass
  factor `(other/own)^0.6` clamped 0.35–2.5; measured 15/50/100 km/h ≈
  2.5/15/42.5 HP); `Car` multiplies by roster `spec.damageTaken`. Stages derive
  from HP/maxHp: healthy, light ≥75%, moderate ≥50%, heavy ≥25%, critical >0,
  wrecked 0. `stageEffects` lowers engine power (1/0.96/0.88/0.75/0.6/0),
  top speed (heavy ×0.88, critical ×0.75), brakes (moderate 0.92, heavy/
  critical 0.85) and adds steering pull toward the damaged side.
  `leakRate` drains critical cars 0.75–1.5 HP/s × roster leak factor while
  moving; `wearRate` adds extra wear only on heavy/critical cars (redline or
  boosting 0.4 HP/s, offroad 0.3 HP/s, cap 0.6). Healthy cars on tarmac have
  zero passive wear.
- **Car runtime (`src/vehicle/car.ts`)**: `onCrash`, `onImpact(ImpactEvent)`
  and `onWreck(cause)` feed camera/HUD/audio/main. Pooled engine smoke, fire
  and wear sparks run in `updateVisuals`; critical cars burn, wrecks fire a
  10-particle burst and blink their brake lights as hazards at 0.85 Hz;
  damaged headlamps flicker at night from heavy+. `reset()` keeps HP/stage,
  `restoreForNewRun()` restores full health, `setHp()` supports QA, and
  `debugContact` (used by `collisionProbe`) is side-effect-free.
- **HUD (`src/ui/hud.ts`, `src/ui/ui.css`)**: always-on damage card shows
  chassis condition plus integrity bar and `ENG`/`OIL`/`TEMP` lamps; stage
  and HP classes drive colours/vignette; `crash()` shows a directional
  `-N HP` popup. Audio (`src/audio/engine-audio.ts`) adds rough running,
  misfire pops, boost gain scaled by health, critical chime, fire crackle,
  Game Over stinger, a layered HP-loss-scaled `crash()` (sub-bass punch,
  low thud, kind-scaled material crunch, metal ring, glass shards, debris
  tails, sparkle) and the fatal `wasted()` stinger.
- **Game Over + save (`src/main.ts`, `src/ui/menus.ts`, `src/save/save.ts`)**:
  a fatal single-player wreck enters the GAME OVER slow-motion cue first
  (below); when it ends, `mode = 'gameover'` opens the `gameover` menu view
  (`RESTART` → fresh run, `TITLE` → title) with the `GameOverSummary`
  frozen at the fatal hit. During Game Over the world and wreck FX keep
  updating with neutral controls while run stats freeze and autosave
  stops. A wrecked car is never written; `saveGame` refuses
  `mode === 'gameover'`, `wrecked` or `hp <= 0` (a wrecked shell also
  fails the `wrecked`/`hp` checks during GAME OVER); save v2 rejects wrecked
  HP and clamps low HP up to `ceil(25% maxHp)` on load. R repositions
  without repairing and never escapes Game Over or a wreck.
- **Fatal slow-motion GAME OVER cue (`src/main.ts`, `src/vehicle/car.ts`,
  `src/ui/menus.ts`, `src/ui/ui.css`, `src/style.css`)**:
  `triggerGameOver` captures the summary and enters `mode = 'wasted'` for
  4.2 s real time (`wastedStartMs = performance.now()`, `wastedElapsed`
  live-derived): world/car step at `simDt = dt * 0.2` with neutral
  controls, `sky.update(..., simDt)`, stats/sessionTime frozen, HUD/
  telemetry hidden, pause menu/world map closed, `audio.wasted()` once,
  cockpit shell off. `Car.handleCrash` fires `onCrash`/`onImpact` before
  `wreck(damageKind)` (fatal impacts keep audio/FX; already-wrecked shells
  stay silent); `beginFatalSlowmo(0.605)` scales `WRECK_BRAKE` (1..12×)
  from current speed so the wreck stops inside the cue; `stopWreckMotion()`
  zeroes planar velocity/yaw/slip at handoff. Cinematic camera
  (`applyWastedCamera`): captures the exterior offset at trigger
  (cockpit/hood within 3.2 m falls back to chase-style behind-car framing),
  smooth anchor follow, 0.34 rad orbit, +1.7 m pull, +0.65 m rise, FOV
  eased to 52, 0.5 s decaying jitter, terrain clamp `ground + 0.55`,
  static under `prefers-reduced-motion`; allocation-free. Non-interactive
  `.hd-wasted` (`[data-wasted-root]`, `data-view="wasted"`,
  `data-wasted="title|cause|vehicle"`) sits inside `.hd-menu-root` before
  `.hd-menu` (`z-index: 0` under `.hd-menu` `z-index: 1`): red/desaturated
  grade, letterbox bars, vignette, `RUN TERMINATED` kicker, `GAME OVER` title
  slam (internal identifiers keep the `wasted` prefix), cause/vehicle
  footer, blackout fade; hidden state snaps so handoff cuts cleanly. `body.hd-wasted-active #game` desaturates the canvas
  (transition only while active). `finishWasted` restores the chase camera
  (`setCockpitActive(true)`, `snap()`), removes the overlay, shows HUD and
  opens Game Over. `beginDrive`/`quitToTitle`/`exitMultiplayerWorld` clear
  GAME OVER state; `Menus.showWasted`/`hideWasted`/`isWastedOpen`; snapshot
  adds `sessionFlags.wasted` and `wasted { active, elapsed, duration,
  remaining, timeScale, overlayVisible }` while `gameOver` stays
  `mode === 'gameover'`.

### Solo balance + broadcast inner-view restyle (2026-12-31, `integrate/mp-ui-map-polish`)

- **Solo damage (`src/vehicle/car.ts`)**: the shared `computeImpactDamage`
  formula and all multiplayer/server-authoritative damage are unchanged.
  Solo applies `SOLO_IMPACT_SCALE = 0.55` to `handleCrash` hp loss when
  `!serverDamage` (MP host keeps the raw server figure; `collisionProbe`
  on the MP host also reports raw) and to rough-landing damage. Solo GT
  wall values: 15 km/h ≈ 1.36 HP, 50 km/h ≈ 8.26 HP, 100 km/h ≈ 23.36 HP
  (four hard hits survive, the fifth wrecks). The passive leak/wear drain
  block is removed in solo: `leakRateNow` stays 0 and HP drops only via
  impacts and rough landings; stages, lamps, speed/power caps, FX, save
  rules and Game Over flow are unchanged. `leakRate`/`wearRate` remain
  exported from `damage-rules.ts` for the shared contract.
- **Broadcast skin (`src/ui/broadcast.css` override layer loaded after
  `ui.css`, plus `src/game/sprint.css` and boot/world-map palette in
  `src/style.css`)**: inner views (pause, leave, settings, garage,
  multiplayer lobby/setup, results, Game Over, GAME OVER cue), in-race
  HUD/MP overlays and touch controls use the title-screen language — flat
  slate plates, 1 px hairlines, flat `#ef4444` primary buttons with white
  text, flat dark secondary buttons, red kickers/rules, no orange
  gradients/glows and no backdrop blur over WebGL (garage stage vignette
  keeps `backdrop-filter: none`). Skin properties only; layout, markup,
  QA selectors/classes/`data-*` unchanged. Semantic status colours
  (green/amber/red/cyan) are kept.

## Driver-eye POV, cockpits and camera settings (W15)

- **4-mode camera (`src/camera/chase.ts`)**: `0 CHASE`, `1 FAR`, `2 HOOD`,
  `3 DRIVER`; `toggle()` = `(mode + 1) % 4`, `setMode('chase'|'far'|'hood'|
  'driver')`. Near plane 0.1 for exterior, spec `nearPlane` 0.05 in driver.
  - Driver branch: camera locked to `car.getDriverEyeWorld()` (DriverEye
    anchor on the chassis, `eyeDistance` 0 in steady state), resting pitch
    down `0.035 rad` (~2.0°), follows 0.85 of suspension pitch / 0.8 of body roll,
    look-into-corner yaw `steer × 0.08` (+ small slip hint, clamp ±0.12),
    lateral-g head lean (gain `0.0012`, clamp ±0.035), FOV = spec
    `cockpitFov` (68/68/66/68) + 0.5× slider delta + speed kick ≤ `+4°`,
    shake ×0.35 plus tiny head vibration only when `driverShake` is on, no
    boom collision / obstacle avoidance.
  - `cockpitActive` (title orbit sets it false) keeps the parked car
    exterior-only even when DRIVER is the saved mode; `beginDrive()` and
    `applyCameraSettings()` re-enable it.
  - Exterior boom clearance (early W17 slice, `obstacles` = `carColliders`):
    `avoidObstacles()` sweeps the chase/far boom from `CAM_BOOM_MIN 0.9 m` in
    `CAM_BOOM_STEP 0.45 m` steps with probe radius `CAM_RADIUS 0.32 m`
    (`colliderGap` handles circle/capsule/OBB, `sphereBlocked` checks the
    vertical span) and pulls the camera in to the first blocked sample;
    `avoidHoodObstacle()` pulls the hood camera toward the car anchor when a
    prop blocks it. Runs before the terrain `clearBoom`.
  - `getState(): CameraState` readback (`mode`, `index`, `fov`, `cameraFov`,
    `baseFov`, `near`, `position`, `rotation`, `eye`, `eyeDistance`,
    `lookYaw`, `headRoll`, `pitch`, `roll`, `yaw`, `impact`, `driverShake`,
    `cockpitActive`, `boomCollision`).
- **Cockpit contract (`src/vehicle/car-model.ts`, `src/vehicle/car.ts`)**:
  `STEER_WHEEL_RATIO = 3.6`; GLB wheel rotates `+steerAngle × 3.6` about its
  local `+Y` column axis, the procedural fallback torus `−steerAngle × 3.6`
  about local Z. `Car.syncCockpitVisibility()` hides the exterior shell +
  glass and shows `Interior` in driver view, and reverses it in exterior
  views; `source` is `'glb' | 'fallback' | 'none'`. Fallback cockpit (dark
  dash + amber dials + torus wheel/rim/column; no overhead header, headliner
  or mirror slab) renders at the spec eye when the GLB fails. `getCockpitState()` reports the full state.
  `getBodyPitch()`, `getBodyRoll()`, `getDriverEyeWorld(out)` feed the rig.
  Only the local player car shows an interior.
- **Speed FX** (`feat/speed-fx`, `docs/handoffs/speed-fx.md`):
  `SpeedBlurPass` (`src/fx/speed-blur-pass.ts`) replaces the radial blur —
  scene depth reconstructs world positions, previous-frame reproduction
  gives true screen flow (12-tap gather, shutter stretch
  `1.15 + 1.45 × clamp(strength, 0, 1.25)`, `uMaxBlur 0.075`), sky skipped,
  history reset on camera cuts/quality switches, vignette
  `0.1 + 0.2 × min(1, strength)`. Strength ramp normalises to
  `min(refKph, 185)` km/h with `scale 0.3` in the driver cockpit.
  `Engine.setSpeedFxCarPose(...)` protects the car in chase/far via a
  projected OBB rect + depth band; hood/driver cameras are detected inside
  the car footprint and widen the near fade to 2.2–3.4 m. `SpeedWind` is
  rewritten as 64 soft tapered ribbons (core + body + halo, sweep, bright
  head/feather tail, `MAX_OPACITY 0.46`, 1.8–8.6 m) and stays muted in
  driver (`WindState.suppressed`, `streaks: 64`). Composer ping-pong
  targets get fresh `DepthTexture` instances (cloned depth textures share
  their `Source` and alias one GL texture → feedback loop).
- **UI + hooks**: settings `CAMERA VIEW` selector
  (`button[data-camera]`) and `FIRST-PERSON SHAKE` switch
  (`#hd-driver-shake`); `onCameraModeChange` → `announceCameraMode()` uses
  `HUD.toastInstant('CAMERA · <MODE>')` for keyboard `C`, touch camera
  button and settings. `settings.cameraMode` + `settings.driverShake`
  persist in `horizon-drive.settings.v1`. `__HD__` adds
  `setCameraMode(mode)`, `cameraShake(strength)`, `heightAt(x, z)`,
  `collidersNear(x, z, radius)`; `snapshot()` adds `cameraMode`, `camera`
  (`CameraState`), `cockpit`, `driverShake`.

## Lane discipline and traffic AI (W16)

- **Frame + lane geometry**: travel frame `T` from the increasing-`s` spline
  tangent, fixed right `R = (tz, -tx)`; a car's lateral position is
  `centerline(s) + R * lateral` with `laneCenter = dir * (lane + 0.5) *
  laneWidth` from `profileForRoad(spline.id, spline.width)` — highway 3
  lanes/dir (`laneWidth 19/6`), other roads 1 lane/dir (mountain 2.8 m,
  town 2.575 m, valley 2.55 m, connectors 2.3/2.55 m). Opposite directions
  always sit on opposite sides (`min per-car side |lateral| > 0.45`).
- **Shared state machine (`src/shared/lanes.ts`)**: every car owns a
  `LaneState` (`dir, lane, targetLane, recoveryLane, lateral, lateralVel,
  laneCooldown, phase, timer` + change trajectory). `stepLane` runs
  `cruise → signal → change → cruise`, plus `recover`:
  - `cruise`: lateral within `±safeMargin` (`laneWidth/2 - halfWidth - 0.12`,
    min 0.45) around its lane centre; harmless in-lane wobble via
    `computeCruiseOffset` (`safeMargin * 0.14`); drift beyond
    `safeMargin + 0.42` or a contact impulse triggers recovery.
  - `signal` (0.55 s indicator) → `change`: cubic smoothstep lateral move
    over 1.2–1.8 s (speed-capped lateral speed `min(4.2, speed * 0.16)`);
    lane index commits on arrival and cooldown is 4.5–9 s.
  - `isLaneChangeSafe`: no car in the 6.24 m alongside blind spot
    (`2 * halfLength + 2`) inside the swept lane corridor, target-lane
    lateral clearance `halfWidth + otherHalfWidth + 0.55`, speed-scaled
    front gap `max(18, 8 + 0.55·closing + 0.25·ownSpeed)`, behind gap
    `max(11, 6 + 0.5·closingBehind + 0.15·ownSpeed)`; re-checked every step
    of the change (clearance lost → abort back to the lane just left); lanes
    flagged in `blockedLaneMask` by the static obstacle probe cannot be
    chosen.
  - `recover` (`applyLaneImpulse`/`enterLaneRecovery`): contact pushes clamp
    inside the own-side corridor and steer smoothly to the nearest legal lane
    centre; cars never freeze off-centre or switch to an invalid lane.
  - Recycle: `pickRecycleSlot` chooses a lane free of nearby occupancy with
    margin 8; `resetLaneAt` snaps to its centre.
  - Yaw follows the actual travel path:
    `pathYaw = tangentYaw + atan2(lateralVel * dir, max(|speed|, 1.5))`
    (no crabbing); stationary cars (`|speed| < 0.5`) never strafe.
- **Static traffic (`src/vehicle/traffic.ts`)**: 96 cars across 10 routes
  (96 GLB), placed at profile lane centres; pooled `LaneBlockerList` built
  each step from same-spline cars within ~90 m; a slower car ahead triggers
  a signalled clearance-checked lane change, and a closing player forces a
  yield attempt. Lane changes on the highway also probe the candidate lane
  centre 5/16/29 m ahead against static props via an injected
  `LaneObstacleProbe` (`props.queryNear` ignoring traffic colliders); init
  validates every lane centre (`laneObstacleSamples` 1403,
  `laneObstaclePoints` 0). `resolveCollisions` uses allocation-free 2D OBB
  SAT (`satObbContactNumbers`, 4 iterations, 6 cm margin) and drops pushed
  cars into recovery. Open routes (`connector-*`) despawn at the travel end
  into a hidden parked state, then re-enter at the route start in the same
  direction only with the player ≥ 60 m away and no other car within 40 m of
  the spawn (`pickRecycleSlot`, 8 m margin); otherwise they retry every
  0.6 s (`deferred`). No open-route U-turns.
- **Endless traffic (`src/game/endless.ts`)**: 40 cars (20 forward / 20
  backward over a 1700 m span, ~35 visible) on the same 3-lane profile and
  state machine; blind-spot-aware overtakes, impulse + recovery instead of
  frozen off-centre lanes, free-slot recycle at the span edge
  (`npcRecycles`, `recycleDeferred`), SAT separation and SAT `overlaps`
  readback (`getState()` adds `npcContacts, npcLaneChanges, npcRecoveries,
  npcRecycles, recycleDeferred, overlaps`).
- **QA hooks**: `__HD__.trafficLaneState(includeHidden?)` /
  `trafficCars(includeHidden?)` return full lane state (`lane, targetLane,
  recoveryLane, phase, lateral, laneCenter, laneOffset, lateralVel,
  tangentYaw, pathYaw, safeMargin, laneWidth, lanesPerDir, splineClosed,
  parked, respawnTimer, laneChanges, recoveries, respawns, ...`);
  `trafficStageScenario('lane'|'contact'|'recycle'|'routeEnd')` +
  `trafficReleaseStage()`; `endlessStageNpcScenario('lane'|'contact'|
  'recover'|'recycle'|'blind')`. `snapshot().traffic` / `.endless` expose
  the counters. Steady-state per-frame lane AI is allocation-free
  (`LaneBlockerList` pool + preallocated step params/scratch result).

## Solidity, borders and anti-phasing (W17)

- **Collider schema v2** (`src/shared/collision.ts`): additive fields on
  `Collider` — `shape ('circle'|'capsule'|'obb')`, capsule `ax/az/bx/bz`,
  `radius`, OBB `halfWidth/halfLength`, vertical `yMin/yMax`, and
  `prevX/prevZ/prevYaw` for moving colliders. Allocation-free numeric
  helpers on structural `ShapeSource` (`SHAPE_CIRCLE 0`, `SHAPE_CAPSULE 1`,
  `SHAPE_OBB 2`): `shapeKindOf`, `colliderBounds`,
  `colliderPointDistance`, `colliderCircleContact`,
  `segmentColliderDistance`, `sweepCircleCollider` → `SweepHit {t,nx,nz,cx,
  cz}`, plus `satObbContactNumbers`/`satObbOverlapNumbers` from W16.
  `RAIL_CONTACT_SKIN 0.04` is the shared rail standoff.
  `WorldSampler.playableHalf?` bounds resets/teleports.
- **ColliderWorld queries**: `queryNear(x,z,radius,out)` and
  `querySwept(x0,z0,x1,z1,radius,out)`; static `props` uses an AABB spatial
  hash, `endless` per-chunk collider arrays with chunk AABB early-out
  (incl. long rail capsules). `main.ts` routes to endless colliders only
  while endless is active; QA mover is static-world only.
- **Player solver (`src/vehicle/car.ts`)**: two-circle body (spec-driven)
  used for static and traffic against `[y−0.95, y+0.85]` vertical spans;
  fixed `1/120 s` step (dt clamped 0.05 s, `MAX_SUBSTEPS 12`); within a step
  collision time slices ≤0.25 m (`COLLISION_SUBSTEP_CAP 48`) run
  analytic circle-vs-shape sweeps with relative velocity and slide
  (`SWEEP_SLIDE_ITERS 8`); `resolveCollisions` picks the deepest contact,
  pushes `pen + contactSkin` (0.002, rails 0.04), re-queries up to
  `COLLISION_PASSES 12`; opposing normals or pinch zones use `hullEscape`
  shortest-exit. Zero-fixed-step frames still run `resolveCollisions` so
  movers cannot sink. `applySolidContact` skips crashes when relative normal
  velocity ≥ −0.05; `handleCrash` has a 0.25 s cooldown keyed by collider
  `id` (deer double-hit = one response); rail response `{loss 0.42,
  refSpeed 26}`; impact events carry `tag`/`kind`/`colliderId`; reset and
  teleport clamp to `playableHalf` then depenetrate until clear.
- **Static colliders (`src/world/props.ts`)**: geometry-matched OBB/circle/
  capsule colliders for buildings/landmarks/benches/water tower (88 OBBs),
  tree trunks, rock bounds, hay bales, delineators (r 0.11), billboard posts
  (r 0.26 at ±4.6 m, panel non-solid), turbine plinth r 3.4 + tower r 2.25,
  mast plinth r 4.2, 4,480 thin capsule guardrails (r 0.05, 6 m step, at
  `halfW + 2.3`, clipped off junctions/road ends). Visible boundary barrier
  ring at ±1908 m (`BOUNDARY_LIMIT 1908`, `playableHalf 1906.8`): cliff
  backdrop + four full-height capsules (`boundary-±x/±z`, r 0.4, inner face
  at ±1908, tag `boundary`) emitting inward normals; `getBoundaryInfo()`.
- **Endless (`src/game/endless.ts`)**: 1,280 capsule rail segments (r 0.05,
  3 m, at 12.06 m, body 0.4–0.9 m), `RAIL_STOP_LATERAL = 12.06 − 0.05 −
  1.08 − 0.04`; per-chunk pier cap + twin column OBBs (kind `building`, tag
  `pier`), lamps, sign posts, trees; bushes non-solid.
- **Traffic & wildlife**: static/endless NPCs capture prev pose, query
  shapes, and after SAT re-run `resolveCollisions()` against static props
  (reverting lane state when pushed). Deer own one persistent collider
  (`deer-slot`, kind `traffic`, tag `animal`, r 0.78·scale, h 1.35·scale)
  updated in place; `DEER_BOUND 1900`.
- **Camera (`src/camera/chase.ts`)**: boom swept via `querySwept`/
  `queryNear` + `sweepCircleCollider`, vertical clipping, `CAM_BOOM_MIN 0.9`,
  `CAM_RADIUS 0.32`, `boomBlocked`; `cameraClearance()` exposes
  `{mode, clearance, penetration, terrainGap, boomBlocked}`.
- **QA**: `qa:solid` (79 checks) covers invariants, body-accurate probes,
  rail gaps, drive-through regressions, boundary sweeps, 300/400 km/h
  sweeps across dt 1/240…0.05, moving-collider ordering, depenetration,
  substep budget, deer cooldown, camera clearance drives and 120 s static/
  endless NPC soaks.

## Road profiles, junctions, streaming, sprint gates & minimap (W18)

- **Profiles & topology (`src/shared/road-profile.ts`)**: `RoadProfile` is the
  single source for `kind`, `width`, `edgeMargin`, `lanesPerDir`,
  `laneCount`, `laneWidth`, `laneCenters`, `laneCentersByDir`, `dividers`,
  `paint`, `shoulderWidth`, `shoulderLift`, `curb`, `barrier`, `median`,
  `bridge`; `profileFor(kind, width)` covers `highway | mountain | town |
  valley | connector | circuit`; helpers `roadKindOfId`, `profileForRoad`,
  `laneCenterOf`, `safeLaneMargin`, `barrierOffset`, `barrierFaceOffset`,
  `shoulderEdgeOffset`, `medianHalfWidth`. Highway 3+3 (3.167 m lanes,
  centres ±1.583/±4.75/±7.917 m, median 0.3 m half-width / 0.8 m high,
  barriers ±12.3 m); two-lane roads 1+1 double-yellow; town curb spec.
  `JunctionTopology`/`JunctionOpening` records carry host spline, arc span,
  connector link and profile-derived opening half-span; `wrapArc`,
  `openingInsideMargin`, `arcInOpening` drive openings, curb gaps and prop
  exclusion.
- **Roads & junctions (`src/world/roads.ts`, `src/world/props.ts`)**: lanes,
  paint textures, shoulders, curbs, guardrail/post chains, curb drops and
  median barrier runs (`medianRuns`, visual + capsule colliders) are built
  from the profiles. `trimArcForHost` solves the host crossing and insets the
  connector trim to `max(0, half − JUNCTION_OVERLAP 3 − JUNCTION_TRIM_INSET
  0.02)`; connector columns are subdivided near mouths (`JUNCTION_FINE_ZONE
  52 m`, `JUNCTION_COLUMN_STEP 0.8 m`) with `JUNCTION_ASPHALT_ACROSS 6`
  lateral strips, and every asphalt vertex is clamped via `hostApronField` /
  `ribbonEdgeTopAt` to the host drawn field (host top inside pavement, edge
  top within `JUNCTION_APRON_REACH 9 m`) minus connector lift, clearance
  (0.005 m) and an underlay term `min(0.15, penetration × 0.08)`. The
  surface resolver `ribbonSurfaceAt` tests exact drawn triangles (including
  subdivided strips) and returns `null` when uncovered — no phantom
  interpolation. `centerlinePose`/`centerlinePoseById` provide exact-arc
  positions/tangents.
- **Endless streaming (`src/game/endless.ts`)**: `STREAM_BUDGET_MS 2.5`;
  deterministic 3 m centreline; 10 × 240 m chunk slots (24 segments,
  360 m prefetch hysteresis) built in phases under the frame deadline;
  seam normals welded from the shared height field; 25 outer tiles (800 m,
  40 segments, 2-tile radius) + `TILE_SPARES 2` spare buffers swapped
  atomically; horizon skirt 900–6,200 m (128 segments, 10 rings, 320 m cell)
  split into 16 × 2 buffered sectors with ≤ 4 rebuilt per frame; recycle
  occupancy check; deterministic anchor resume; streaming counters exposed in
  `getState()`.
- **Sprint (`src/game/sprint.ts`)**: `SPRINT_COURSE_ID 'highway-sprint'`,
  `SprintCourse`/`SprintRouteMetadata`, `corridorForProfile`,
  `pylonOffsetFor`, `selectSprintSpline`, `interpolateCenterlinePose`,
  `buildSprintCourse`; highway course startArc 0 / lateral 4.75 m, first gate
  +260 m, 9 × 833.16 m sectors, 10 gates, finishArc 7758.47 m, corridor [0,10]
  (gate centres/half-widths 5.0/5.0 m). Capture is a signed plane crossing
  through the exact next-gate arc pose, accepted only forward, inside the
  corridor and on asphalt. `getState()` adds route metadata + `nextGate`;
  `getCourse()` returns the course.
- **Minimap (`src/ui/hud.ts`, `src/main.ts`)**: the static world raster is
  drawn from `RoadProfile`/topology (lanes, paint, median runs, shoulders,
  curbs, junction masks, trimmed connectors) and cached under
  `r<revision>|t<topology>|m<medianRuns>|j<junction records>|s<spline
  signatures>`; `mapDebug()` exposes `revision`, `builds`, `cacheHits`,
  `cacheKey`, `roadCount`, `profileKinds`, `junctionCount`. The endless
  ribbon uses `profileFor('highway', 20)`.
- **QA**: `__HD__.roadsDebug` object (`splines`, `topology`, `medianRuns`,
  `surfaces`, `nearby`, `nearest`, `poseAtArc`, `openingMargin`,
  `nearJunction`, `revision`); `qa:roads` (97 checks) covers profiles/lane
  centres, junction trims/aprons/heights, guardrails/openings, streaming
  budgets/seams/viaduct, sprint gates and minimap; `qa:sprint` rewritten.

## Cockpit, restart routing & UI polish (W18b–W18d)

- **Cockpit builder (`tools/blender/fleet_lib.py`, `fleet_cars.py`)**:
  `resolve_cockpit` places driver eye/steering wheel left-hand-drive per
  vehicle (`eye_x` hatch 0.35 / gt 0.36 / muscle 0.37 / trail 0.40,
  `steer_x = eye_x`, `seat_x` mirrored for the passenger, centre screen at
  `x = 0`); `build_interior` builds slim tucked header/visors/A-B pillars,
  compact hooded gauge cluster (bezel rings, needles, caps, glow bars,
  `BinnacleBase` behind the cluster face), centre screen UI and a slim
  3-spoke wheel with a 12 o'clock accent band from dark cabin materials
  (`Interior`, `InteriorAccent`, `InteriorScreen`, `InteriorGlow`, `Seat`).
  `DriverEye` empties match `spec.driverEye` (hatch `[0.35, 1.11, 0.0]`, gt
  `[0.36, 1.065, -0.02]`, muscle `[0.37, 1.075, -0.02]`, trail
  `[0.40, 1.55, 0.08]`). `--render` cockpit previews follow `DriverEye` x.
- **Driver-view hiding (`src/vehicle/car-model.ts`)**: `exteriorMeshes` is
  collected recursively over all `body` descendants while skipping the
  `interior`, `steerWheel` and `driverEye` subtrees, so nested exterior
  accessories hide in DRIVER view and restore on exit.
- **Mode-aware restart (`src/main.ts`, `src/ui/menus.ts`, `src/core/types.ts`)**:
  `activeRunMode()` returns `'free' | 'endless' | 'sprint'`;
  `restartGame()` routes to Free Roam spawn, endless `s = 0`, or
  `startSprint()` (which resets run stats); `GameOverSummary.runMode` and
  snapshot `playMode` record the active mode; `Menus.showPause(runMode)` /
  `showGameOver` set mode-aware labels on `[data-pause="restart-sub"]`,
  `[data-go="restart-sub"]` and `[data-go="run-mode"]`.
- **UI scroll/short-viewport state (`src/ui/menus.ts`, `src/ui/ui.css`)**:
  `syncSettingsScroll()` toggles `hd-scrollable` / `hd-scroll-end` on
  `.hd-settings-body` on open, scroll and resize; `@media (max-height: 780px)`
  tightens settings rows so all sections fit 1280×720; the short-landscape
  pause overlay compacts to keep all seven actions and the touch legend above
  the fold; touch HUD chassis/integrity labels stay nowrap on a 134 px chip.

## Horizon Ring, Time Trial, live showroom & perf pass (W19/W19b)

- **Circuit world (`src/game/circuit.ts`, `src/shared/circuit-path.ts`)**:
  standalone closed `Horizon Ring` loop built from the dense shared
  centreline (1,398 samples @ 2 m, 2,795.89 m, bounds x −458.81..496.32,
  z −387.78..274.46). Flat elevation: 14 m asphalt at y 0.06 (`profileFor
  ('circuit', 14)` + cached `Roads.circuitAsphaltMaterial`), 2.5 m shoulders
  stepping to 0.03, grass at 0; `heightAt`/`surfaceAt`/`normalAt` answer the
  circuit facade. Visuals are 7 merged objects / 38,842 tris: asphalt ribbon,
  runoff, 1700×1400 grass/hill patch, one vertex-colored props mesh (barrier
  walls, corner kerbs, edge lines, chequered start band, grid boxes, sector
  lines, gantry, 3 sector arches, grandstand, pit building, marshal posts,
  light masts, tire stacks, 8 grid bays), 1024×256 banner atlas, and 5
  instanced start lamps. No ambient traffic, wildlife or open-world props are
  visible. `CircuitWorld` API: `start(gridIndex)`/`stop`/`resetPose`,
  `gridPose`, `poseAt`, `setStartLights(redCount, green)`, sampler/collider
  queries, `colliderList`, `fillMapOutline`, `fillMapGates`, `getState`.
- **Barriers**: capsule chains on both sides at ±9.5 m (`wallOffset =
  track half 7 + runoff 2.5`), radius 0.18, height 0.9 (`yMin 0.02`,
  `yMax 0.9`), sampled every 2 centreline steps (4 m) → 1,398 colliders
  (699/side, ids `circuit-wall-l/r-000..698`, kind `building`, tag `wall`).
  A 24 m uniform grid with stamp dedup answers allocation-free `queryNear` /
  `querySwept`; impacts zero inward velocity (low restitution) and stop at
  the visible wall face.
- **Time Trial (`src/game/race-session.ts`, `src/shared/race-rules.ts`)**:
  `RaceSession` wraps shared `advanceRacerProgress`, `updateWrongWayDt`,
  `createRacerProgress` and `CIRCUIT_GRID_SLOTS`; `RACE_RULES` drives 4 s
  countdown, 3 laps, 3 sectors and `maxForwardStepMeters 34` shortcut/
  teleport rejection. `start(laps, gridIndex)` loads saved records under
  `horizon-drive.circuit.v1`; countdown locks controls, maps countdown to
  `ceil(countdown/4 × 5)` red lamps, then switches to green + `racing` with
  throttle released on the same step. Gate/lap/finish events update sector
  pips, last/best lap, record flags and save records immediately. `stop()`
  clears lamps/session; `controlsLocked()` is true unless racing;
  `getHudData()` reuses one payload object; `getState()` backs QA.
  `race-rules.ts` uses scratch progress/pose targets (`progressAtInto`/
  `poseAtInto`) so the hot path stays allocation-free without signature
  changes.
- **World routing & UI (`src/main.ts`, `src/ui/hud.ts`, `src/ui/menus.ts`,
  `src/ui/ui.css`)**: `world` sampler and `carColliders` route to the circuit
  when active; `startTimeTrial()` exits sprint/endless, hides the static
  world, swaps to the selected garage vehicle on the grid, fixes sky time at
  10.5, starts the race and installs the closed-loop map source
  (`closedLoop: true`, label `HORIZON RING`); `exitCircuit()` restores static
  visibility/map and stops the race. Entering endless/new/sprint/applySave/
  title exit the circuit. `activeRunMode()` adds `'time-trial'`; `R`,
  pause restart and Game Over RESTART call `startTimeTrial()` with a fresh
  car. Save & Quit from the circuit persists the static spawn pose, fresh HP
  and 10.5 time so Continue resumes the static coast. HUD adds `.hd-race`
  (lap, lap/total clocks, last/best, records, 3 sector pips, countdown/GO,
  WRONG WAY, finish card with new-record note) with cached text updates, and
  `drawCircuitMap()` draws the 200-point loop outline, 3 gates/start marker
  and racer arrow. Touch live races keep the circuit minimap visible in the
  top-left column under camera/pause, hide the distance pill, and in portrait
  move toasts below the minimap. Title adds `TIME TRIAL` (`3 LAPS`) and
  footer/meta `V0.7 · OPEN HORIZON` / `HORIZON RING`; pause hides duplicate
  Time Trial, Game Over labels `HORIZON RING TIME TRIAL` /
  `RESTART TIME TRIAL · FRESH CAR`.
- **Showroom (`src/core/engine.ts`, `src/vehicle/showroom.ts`,
  `src/main.ts`, `src/ui/menus.ts`, `src/ui/ui.css`)**: `Engine` owns a
  dedicated showroom `Scene`, perspective camera (fov 30, setViewOffset to
  the visible stage rect with fit scaling), turntable, backdrop dome, floor,
  plinth/rings, hemisphere + key shadow + cool fill + warm rim lights, and
  reuses the main PMREM environment. While active, `render()` draws only the
  showroom and leaves game camera/scene untouched; closing restores the exact
  game view. `ShowroomPreview` caches one `CarModel` per vehicle id under
  `engine.showroomRoot`, toggles visibility, applies pending paint/lamps/steer,
  prewarms all four GLBs after 650 ms on title and debounces
  `compileShowroom()` 90 ms after attachments. `main.ts` opens it from title
  or pause via `onGarageViewChange`, hides HUD when opening from pause,
  previews pending vehicle/paint without mutating the run, restores HUD on
  back, and applies selection on restart. Garage CSS uses a side-by-side
  transparent stage (640×470 at 1440×900) with radial vignette scrim only, no
  card blur; phone landscape 34% stage / portrait stacked stage above the
  card. `__HD__.garagePreviewState()` returns render audit/framing state.
- **Model cache & render audit (`src/vehicle/car-model.ts`,
  `src/vehicle/car.ts`, `src/core/engine.ts`)**: URL-keyed `PreparedCarModel`
  cache parses/tunes each GLB once; static geometry and materials are shared
  (`userData.hdCarShared`), while only per-instance mutable materials
  (`Paint`, `Taillight`, `ReverseLight`, `Headlight`, `BoostGlow`) are cloned
  and owned/disposed by each instance. `prewarmCarModel(s)`,
  `instantiateCarModel`, `isCarModelPrepared` and
  `disposeCarModelInstance` allow synchronous cached attaches (`Car.
  attachCachedModel`) without re-parsing/recompiling. `Engine.getRenderInfo()`
  reports calls, triangles, programs, textures and geometries from
  `renderer.info`; QA budgets assert showroom ≤120 calls / ≤160k tris / ≤48
  programs / ≤48 textures / ≤260 geometries and circuit ≤160 calls / ≤220k
  tris / ≤48 programs / ≤48 textures, fps ≥45 and p95 ≤40 ms.
- **Measured (1440×900, HEAD build `assets/index-BsVTjM0d.js` +
  `assets/index-mhEZ1Ohd.css`)**: showroom 60 fps / p95 16.7 ms, 69 calls,
  112,040 tris, 41 programs, 30 textures, 138 geometries, 4 models loaded,
  open/close cycles unchanged (geometries 138→138, textures 30→30, programs
  41→41); live circuit drive 51.5 fps / p95 33.3 ms at 58.3 km/h, 93 calls,
  151,617 tris, 45 programs, 32 textures. Full serial QA matrix green with 0
  console issues (`qa:circuit` 34/34, `qa:garage` 20/20, rest unchanged).

## Fleet realism pass (feat/fleet-realism)

Merged to `main` from `feat/fleet-realism` (based on `e81652c`); combined
handoff `docs/handoffs/fleet-realism.md` + four lane handoffs. No new runtime
dependencies, network assets or QA threshold changes; public APIs
(`CarModelInfo`, `CameraState`, `WindState`, `__HD__`, snapshots) unchanged.

- **Vehicle assets** (`tools/blender/fleet_kit.py`, `fleet_interior.py` new;
  `fleet_lib.py`/`fleet_cars.py`/`build_fleet.py`/`car_lib.py`): four cars
  rebuilt as lofted subsurf bodies with boolean arches, per-car wheels,
  framed canopy, distinct detail sets and a full driver-eye cockpit
  (`Interior` → `Interior_Cabin`, `Steer_Wheel` → `SteerWheel_Mesh`,
  `DriverEye`); package 6.27 MB → 4.67 MB (`gt`/`car` 1,005,548 B, `hatch`
  797,528 B, `muscle` 860,452 B, `trail` 997,004 B); GLB axes/origin and
  wheel/spec dimensions unchanged.
- **Camera** (`src/camera/chase.ts`): chase/far look-ahead is
  speed-independent (`CHASE_LOOK 6.8`, `FAR_LOOK 9.5`), boom/height growth
  and FOV kicks still carry speed; hood mount back offset `0.10`, ride trim
  `0.25` on extra lift, steering look flipped to look into the corner;
  driver fallback anchor accounts for sprung ride sag (`9.81/75`). Normal
  `getDriverEyeWorld()` path numerically unchanged.
- **Materials + IBL** (`src/vehicle/car-model.ts`, `src/core/engine.ts`):
  one-time per-template role tuning for the 24–25 GLB materials — Physical
  clearcoat paint with per-colour response (dark/pearl/silver/vivid), tinted
  0.66-opacity clearcoat glass with `forceSinglePass`, leather seat via
  clearcoat, brushed metals, emissive lamps, interior screen/glow accents.
  All program-affecting flags (`clearcoat`, `sheen`, `transparent`,
  `toneMapped`, `side`, `forceSinglePass`) are fixed at tuning; runtime
  setters only write uniforms/clone mutable materials. Studio PMREM adds
  an overhead softbox and flank strip; temporary studio geometry is
  disposed after `fromScene()`.
- **Program budget invariant:** three's program cache keys on
  `clearcoat > 0`, `sheen > 0`, `doubleSided`, `transparent` two-pass
  (BackSide+FrontSide unless `forceSinglePass`), and `toneMapped`.
  Tuning that added paint sheen, two-pass glass and un-tonemapped interior
  materials pushed live Time Trial to 52 programs (> 48 budget). Current
  invariant: paint `sheen` stays 0, glass is single-pass double-sided,
  interior accents stay tone-mapped → **47 programs** in `qa:circuit`
  (43 showroom, 46 fresh live TT). New material roles must not introduce a
  flag combination absent from the shared car set without re-checking
  `qa:circuit`.
- **Physics** (`src/vehicle/car.ts`, `src/shared/vehicle-specs.ts`): same
  120 Hz fixed step and deterministic collision; per-axle slip angle →
  saturating tyre curve → relaxed lateral force bounded by an axle friction
  ellipse (longitudinal use from drive/brake split), longitudinal load
  transfer, 68/32 brake bias with ABS cap, one-friction-ellipse-per-axle,
  progressive handbrake rear-lock blend with yaw assist, speed/rear-slip
  ESC relieved under handbrake, 120 Hz visual squat/dive/roll/downforce
  heave; specs retuned (handbrake ramps, small accel/yaw changes).
  Diagnostics fields additive.
- **Measured budgets:** showroom 60 fps / p95 16.7 ms, 75 calls, 101,768
  tris, 43 programs, 30 textures, 123 geometries (swap/open/close stable);
  live Horizon Ring TT 60 fps / p95 16.8 ms at 58.7 km/h, 99 calls, 141,345
  tris, 47 programs, 32 textures. `qa:handling` 100–0 km/h 1.81 s,
  handbrake drift maxSlip 0.45. Full 17-suite serial matrix green, 0 console
  issues.

## Conventions

- Units: meters, seconds, kg-ish. The static island is 4000 × 4000, centered
  on origin; the endless world reports a 40,000 km extent and clamps saves to
  ±10,000 km of arc length.
- Y up. Car forward is local **+Z**. Yaw = `atan2(forward.x, forward.z)`.
- Strict TypeScript; no `any` unless unavoidable.
- No new npm dependencies, no external assets. Runtime network calls are
  limited to same-origin multiplayer `/ws` and `/api/health` (plus
  Worker-internal Durable Object bindings); single-player remains local.
  The fleet GLBs in `public/models/` are the only shipped art assets, built
  in Blender by `tools/blender/build_fleet.py` (`docs/handoffs/W13.md`).
- Hot paths avoid allocations (reuse scratch vectors).
- Module boundaries are the interfaces in `src/core/types.ts`; do not change
  exported signatures without updating the orchestrator.

## State machine (main.ts)

`title → playing ↔ paused → title`, `playing → wasted → gameover → playing (RESTART) | title`

- Title: menus visible, car parked at spawn, sky ambient; the chase rig's
  cockpit stays inactive so the parked car is always exterior-only even when
  DRIVER is the saved camera mode.
- Playing: full sim, autosave every 20 s. Two worlds share the loop: the
  static island and the streamed Endless Highway. `main.ts` routes
  `WorldSampler`/`ColliderWorld` calls to the active world and hides the
  other world's groups. Session stats (`distanceKm`, `topSpeedKph`,
  `driftScore`, `sessionTime`) accumulate here only.
- Paused: menus visible, sim frozen, save on entry.
- GAME OVER: fatal single-player wreck; 4.2 s real-time slow-motion cue
  (world/car at 0.2×, neutral controls locked, HUD hidden, `.hd-wasted`
  overlay, orbit/pull-back camera, `audio.wasted()`), summary/stats frozen
  at trigger, Game Over not yet open. Ends in `finishWasted` handoff.
- Game Over: wrecked car, Game Over overlay, controls locked, world/FX and
  audio still update, session stats frozen, no autosave/save; RESTART starts
  a fresh run, TITLE returns to the title without saving.

## Save schema

`horizon-drive.save.v2` in localStorage: player position/quaternion,
timeOfDay, stats, `vehicleId`, `paint`, healthy `hp` (25–100% of max; wrecked
states are never saved), `cameraMode`, sanitized `playerName`, optional
`lastRoom` and optional `endless` (`s`, `lateral`, welded `anchor`). A v1 save
under `horizon-drive.save.v1` is migrated on load with GT defaults and then
removed. Settings live under `horizon-drive.settings.v1` (now including
`cameraMode` and `driverShake`); the Sprint best time under
`horizon-drive.sprint.v1`; circuit records under `horizon-drive.circuit.v1`.
All are validated on load; corrupt data is ignored.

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
- Traffic: 12 reusable collider objects, updated in place; pooled
  `LaneBlockerList` entries, preallocated lane step params and one reusable
  SAT result per update (no steady-state allocations).
- Roads: ribbon meshes; nearest-road query uses a uniform grid over samples.
- Shadows: one directional light, 1024² map over a 72 m box, texel-snapped
  to the player.
- Quality: high starts at native CSS pixels (ratio 1) and adaptively steps
  down 1 → 0.85 → 0.75 if a window holds under 48 fps; low is ratio 1 with
  bloom and composer off.
- W19/W19b budgets (1440×900): showroom 60 fps / p95 16.7 ms (fake-frame
  budget fps ≥45, p95 ≤40 ms), 69 calls / 112,040 tris / 41 programs / 30
  textures / 138 geometries; live Horizon Ring Time Trial 51.5 fps / p95
  33.3 ms at 58.3 km/h, 93 calls / 151,617 tris / 45 programs / 32 textures.
  Vehicle GLBs are parsed/tuned once into a URL-keyed cache; static geometry
  and materials are shared across cars and only mutable paint/light materials
  are cloned, so showroom swaps avoid shader recompilation and no GPU
  resources accumulate over open/close cycles.
- Deploy (v0.7.0 live): static `dist/` served through Cloudflare Workers
  Static Assets (`wrangler.jsonc`), cache rules in `public/_headers`;
  `npm run deploy` builds, runs `check:worker`, and publishes. W20 adds
  Worker `/ws` + `/api/health` + Durable Object room bindings in the repo
  config, but production remains v0.7.0 until the v0.8.0 release. The game
  bundle is unchanged by W20; only same-origin multiplayer routes exist.

## Future milestones (approved direction, planning only — no code yet)

- **Surroundings Overhaul** (`docs/plans/surroundings-overhaul.md`, PLAN M6;
  approved 2026-12-27): adds pure `src/shared/environments.ts` (environment
  ids, deterministic route/region samplers, weights) and
  `src/world/environment-runtime.ts` (palette/fog/light blending), extends
  `src/world/{terrain,props,roads,sky}.ts`, `src/game/{endless,sprint,circuit}.ts`,
  `src/world/traffic.ts` + `lane-ai.ts` (environment-specific traffic mixes;
  counts/lanes/speeds unchanged), `src/ui/hud.ts` (minimap region tint) and
  `src/main.ts` hooks; roads, barriers, race rules, physics and `src/net/*`
  stay untouched. New `qa:surroundings` suite.
- **HUD and UI/UX Overhaul** (`docs/plans/hud-ui-overhaul.md`, PLAN M7;
  \"Pit Board\" direction + rendered mockups in `docs/plans/mockups/`,
  awaiting mockup sign-off): one \"Pit Board\" token layer (paper/board/
  signal/type/space; no `backdrop-filter`) and shared UI primitives
  replacing the `--hd-*`/`--ht-*`/`--sp-*` split, mode-aware HUD components
  (opaque timing boards: SpeedTower + HealthRule + RoadbookMap), unified
  minimap/notification system, settings schema additions (HUD scale, high
  contrast, reduced motion, FPS toggle) with additive save migration, and
  accessibility layers (live regions, focus/gamepad menu navigation). No
  new dependencies.
- **Road Character and Air-Time** (`docs/plans/airtime-roads.md`, PLAN M8;
  planned 2026-12-27): pure `src/shared/road-character.ts` (feature kinds,
  quintic envelopes, authoring caps, zone rules, deterministic hash/deck
  helpers, pure evaluator) + catalog/deck data; `src/world/roads.ts` applies
  feature lift after grade limiting (junction heights pinned) to sample
  heights/ribbons/shoulders/rails/trims/colliders + embankment skirts and
  merged non-solid chevron decals/jump signs; `src/game/endless.ts` adds a
  pure `featureLift(s)` beside `bridgeLift(s)` in every ribbon/shoulder/
  rail/outer-tile/collider/traffic lookup with a seeded slot deck; Sprint
  inherits highway features (versioned record key `highway-sprint-v2`);
  `src/vehicle/car.ts` vertical state machine (`grounded → launchPending →
  airborne → landing → grounded` hysteresis, single landing event, landing
  scrub ≤ 3.5%, capped/floored chip damage only > 14.5 m/s vertical, boost
  drain gated on grounded, body jolt/heave) + additive `telemetry` air
  fields; `src/camera/chase.ts` landing kick via existing `shake()` and
  optional reduced-motion-aware air FOV; HUD air-time toast only (no
  permanent panel). Ring TT/MP, `worker/*`, `src/net/*`, race rules stay
  untouched (Ring flat). New `qa:airtime` suite.
- **Mobile Touch Controls and Maps** (`docs/plans/mobile-controls-and-maps.md`,
  PLAN M9; planned 2026-12-27, lands inside UIX phases): `src/ui/touch.ts`
  keeps its DOM hooks (`data-touch`, `data-tap`, `.hd-touch-*`) and gains
  `data-hand`, slide-steer on the steering cluster, release-all on
  blur/visibility/orientationchange, `touchControls` override and layout
  debug; `src/ui/ui.css` moves to tokenised zone grid (`--hd-safe-*`,
  `--touch-*`) with flat Pit Board touch surfaces (no `backdrop-filter`),
  orientation/hand rules and a map tile + sheet; `src/ui/hud.ts` adds a
  shared compact-map painter (cached rasters, offscreen sprites, DPR cap 2,
  80 ms throttle, movement threshold, zero draws hidden) and the Map Sheet
  (pan/pinch/+/−/recenter/close; single-player pauses, MP race tile
  disabled); `src/save/save.ts` adds additive settings `touchHand` and
  `touchControls`; `index.html` drops the viewport zoom block;
  `__HD__.touchLayout()` + snapshot fields. No changes in
  `src/vehicle/*`, `src/camera/*`, `src/world/*`, `src/net/*`, `worker/*`.
  New `qa:ui` layout-matrix suite + updated `qa:mobile`.
- **Performance Optimization** (`docs/plans/performance-optimization.md`,
  PLAN M10; planned 2026-12-27): measurement-first `scripts/qa-perf.mjs` +
  `scripts/perf-budgets.mjs` (`npm run qa:perf`) and `__HD__.perfDebug()`;
  `src/core/engine.ts` gains `high`/`standard`/`mobile` render tiers with
  Auto detection (preserving `low`/`high` API + snapshot), half-res bloom /
  skipped zero-strength speed pass, per-tier shadow size/cadence/casters,
  DPR caps and adaptive resolution with recovery; scene batching/LOD/
  instancing for traffic and static props; material/program consolidation;
  FX pools and allocation-free hot paths; tiered Endless chunk slices and
  deferred boot; HUD DOM/canvas write gating and removal of every
  `backdrop-filter`/blur; CSS/GLB/bundle diet. Gameplay, physics, rules and
  high-tier look unchanged. `qa:perf` becomes a required gate in every
  later milestone phase.
- **Rendering & Visuals Overhaul** (`docs/plans/rendering-visuals-overhaul.md`,
  PLAN M11; planned 2026-12-27): visual-only upgrade layered on the approved
  speed FX fix (depth-aware background motion blur + reworked wind streaks)
  and M10 tiers/budgets. New `src/render/` modules: `instancing.ts`
  (deterministic descriptor/layer registry, instanceMatrix/instanceColor
  variation, chunk-swap rebuilds, tier density/LOD, near-solid parity),
  `procedural-textures.ts` + `material-library.ts` (seeded tileable albedo/
  normal/packed-ORM sets, shared cached materials with M6 palette tint,
  tier sizes/anisotropy, disposal), `emissive.ts` (registry/clamps +
  day/dusk/night + environment schedule on the existing half-res
  `UnrealBloomPass`, Sprint beacon night tune), `volumetric.ts` (high-tier
  half-res ≤ 12-tap sun/fog screen-space scatter + bounded additive
  headlight/lamp beam pool, zero-fade, reduces-motion aware),
  `color-grade.ts` + `presets.ts` (bounded environment/time-of-day LUT
  presets baked once, shader weight blend, one `OutputGradePass` merging
  ACES + sRGB + LUT in place of `OutputPass`). No new npm deps or network
  assets; `standard`/`mobile` stay direct-render with bloom/volumetric/
  grade off; at most +1 high-tier pass inside M10 §2.2 budgets; world
  geometry/colliders/physics/rules untouched (consumes M6 environments and
  PF-01/PF-02 outputs). New `qa:render` + `scripts/render-budgets.mjs` +
  additive `__HD__.renderDebug()`; tasks `RV-00…RV-06`.

## Broadcast relaunch (v0.8.0, released 2026-12-29)

- **Branding**: the zip base was a "Browser GP" broadcast-style demo badged
  "HORIZON GP"; the relaunch restores the product name — title lockup
  HORIZON / DRIVE and HUD timing-strip brand HORIZON DRIVE. `.bgp-*` class
  names are kept as internal design-system identifiers only.
- **Shared cartographic relief** (`src/world/satellite-map.ts`): the 2048²
  Amalfi satellite-hillshade raster is an incremental `SatelliteReliefJob`
  (height grid → open-sea flood fill from the border so enclosed basins stay
  terraced valley → per-row colour → Positano rooftops/lighthouse →
  optional roads). `getSharedRelief(size, world, seaLevel, finishNow)` keeps
  one shared canvas: with `finishNow = false` it runs a ~5 ms per-frame slice
  bake (started by the HUD constructor while the title is up) and returns the
  canvas once ready; `finishNow = true` (world map) completes any pending work
  synchronously. `peekSharedRelief()` is the allocation-free readiness check
  used by the HUD radar, which shows a 640² fallback relief for the first
  frames. Bakes sample `WorldSampler.staticReliefAt` (static base terrain) so
  an endless/circuit mode can never leak geometry into the static relief.
  `src/ui/world-map.ts` draws vector roads, tunnels, viaduct and the SS163 ×3
  / SS366 / SP1 / SP2 / SP7 / SP208 shields + graticule over the shared
  relief; the radar draws live vector roads and GPS route over it. World map
  keyboard: `M`/`Esc` close, `Tab` cycle, `Enter` route, `F` fast travel,
  `X` clear, `R`/`0` reset view, `C` centre; `Input.blocked` keeps the map
  owning keys while open (`Esc` never pauses/mutes). Global keys: `M` world
  map, `N` mute, `U` units, `T` sprint, `R` reset.
- **Zone damage** (`src/vehicle/car.ts`): per-corner/zone accumulators
  `{front, rear, left, right, engine}` (0..1) refine stage effects: engine →
  power ×(1 − 0.22z), top speed ×(1 − 0.14z), leak ×(1 + 0.8z); front → steer
  lock ×(1 − 0.22z), brake ×(1 − 0.12z), extra pull; rear → brake ×(1 − 0.1z),
  rear lateral cap ×(1 − 0.16z); left/right → side drag and steer pull
  `0.028·(right − left)`. Cleared by `restoreForNewRun`, `setHp` and healing
  `applyServerHp`; `debugContact`/`collisionProbe` restores zones (side-effect
  free); QA hook `__HD__.setZoneDamage(zones)`.
- **Endings**: `SprintMode.isEngaged()` (`running || finished`) keeps pause
  copy, Game Over label and `R`/`T` retry in Sprint context after the finish
  card; `isActive()` still locks fast travel for live timed runs.

## v0.9 multiplayer tracks, car-car collisions & join/lobby UI (v0.9.0, released 2026-12-30)

Implemented on `feat/mp-v09-tracks-collisions-ui` (base `d468a75`), merged
to `main` at `98f0e75` and released 2026-12-30 as v0.9.0 (tag `v0.9.0`)
together with the fatal crash slow-motion GAME OVER cue (`c5f929e`).
Package `0.9.0`, footer `V0.9 · AMALFI COAST`. Plan
`docs/plans/v0.9-mp-tracks-collisions-ui.md`, handoff
`docs/handoffs/v0.9.0.md`.

- **Track catalogue** (`src/shared/track.ts`): `TrackId = 'ring' |
  'highway'`, `TRACK_NAMES`, `trackPoseAt`, `trackOffsetPose`,
  `trackProgressAtInto`, `trackForwardDelta`, `trackGridSlot`,
  `RING_GRID_SLOTS`/`HIGHWAY_GRID_SLOTS`, `HIGHWAY_DISTANCES`
  `[3000, 5000]`, `HIGHWAY_DEFAULT_DISTANCE` 3000,
  `clampHighwayDistance`, `normalizeTrackId`, `isLoopTrack`. Ring grid
  keeps 8 slots; highway has 16 slots at negative `s`
  (`s = −8 − row·7.5 − col·2.5`, alternating lanes A/B).
- **Horizon Ring redesign** (`src/shared/circuit-path.ts`): w1 41-point
  loop, `CIRCUIT_LENGTH = 2738.0805621712248`, 1,369 samples
  (~2.0000588 m), min radius 31.36 m, bounds x −400.03..446.42 /
  z −389.77..361.94. `src/game/circuit.ts` `buildWallColliders` closes the
  barrier chain by wrapping the last odd sample to sample 0 (1,370
  colliders, 685/side).
- **Canonical Endless path** (`src/shared/endless-path.ts`): pure
  deterministic curvature-integrated centreline at 3 m steps
  (`ENDLESS_STEP`), `ENDLESS_LANES` (2.0833 / 5.25 / 8.4167 m),
  `ENDLESS_START_LATERAL` 2.0833, `endlessPoseAtInto`,
  `endlessRoadPoseAtInto`, `endlessProgressAtInto`. `src/game/endless.ts`
  imports/aliases these (same runtime exports/behavior);
  `setTrafficEnabled(enabled)` hides cars + `trafficDisabled` so highway
  multiplayer runs traffic-free.
- **Rules** (`src/shared/race-rules.ts`): `RacerProgress` gains `track`,
  `distanceM`; `createRacerProgress(track, laps, distanceM?, startS?)`,
  `advanceRacerProgress` dispatches loop vs `advanceSprintProgress`
  (linear arc length, forward distance, finish at `distance >= distanceM`,
  single-lap finish times), `applyRacerRespawn` handles sprints,
  `selectRespawnPose(wreckS, others, track?, distanceM?)` and
  `withinRaceCorridor(x, z, track?, distanceM?, hintS?)` default to the
  ring so existing `race-session.ts`/raw QA signatures stay valid.
- **Protocol + Worker** (`src/shared/protocol.ts`,
  `worker/race-room.ts`): protocol v1 unchanged; `lobby`/`start` accept
  optional `track`/`distanceM`; `RoomConfig` always emits `{laps, track,
  distanceM}` (`distanceM: 0` for ring); parser tolerates older configs.
  Worker host-owned coercion: highway forces `laps = 1` and snaps distance
  to 3000/5000; ring clamps laps 2–5 and clears distance; guest config is
  ignored. Grid seeding uses `trackGridSlot` with `CIRCUIT_ASPHALT_ELEVATION`
  / shared highway road `y`; progress/corridor/respawn/finish are
  per-track; `returnLobby` preserves config for rematches.
- **Client + world** (`src/net/race-client.ts`, `src/main.ts`,
  `src/net/room-client.ts`): lobby/start send track/distance/laps; RaceClient
  exposes `currentTrack`/`currentDistanceM`/`currentLaps`,
  `getLocalGridPose()`, track/distance in state/HUD; remote cars export
  moving colliders (`kind:'traffic'`, id `mp-remote-<id>`) through
  allocation-free `queryNear`/`querySwept` (excluding wrecked, disconnected,
  invulnerable, unposed remotes). `main.ts` appends them to `carColliders`
  while a multiplayer world is active; `onImpact` routes `mp-remote-*` to
  `mp.reportCarHit(targetId, closingSpeed, nx, nz, x, z)` (walls keep
  `reportWallHit`); server damage authority keeps HP server-owned while
  physical push/momentum remains; `car.reset` samples `world.heightAt`.
  Highway multiplayer enters endless world with traffic disabled at the
  local grid arc length, installs the highway minimap profile; leaving
  restores traffic and title.
- **UI** (`src/ui/menus.ts`, `src/ui/hud.ts`, `src/ui/ui.css`): setup view
  steps (`1 YOUR DRIVER`, `2 HOW DO YOU WANT TO RACE?`), primary QUICK
  RACE, `HAVE A ROOM CODE?` join card, `OR HOST YOUR OWN ROOM` + CREATE
  ROOM; lobby track selector (`data-action="mp-track"` `data-track`),
  ring laps row (`data-mp="laps-row"`) or highway distance row
  (`data-mp="distance-row"`, `data-action="mp-distance"`), host/guest copy
  and disabled guest controls, results kicker `[data-results="kicker"]`.
  HUD sprint variant `.hd-race-sprint` (`ENDLESS HIGHWAY`,
  `MULTIPLAYER SPRINT`, `DISTANCE`/`TIME`/`TO GO`, `x.x/5.0 KM`,
  `SPRINT COMPLETE · n.n KM`, `SPRINT`/`+N M` standings); ring HUD
  unchanged. Title footer `V0.9 · AMALFI COAST` since the v0.9.0 release.

## Player-car frame pacing fix (fix/player-car-glitch, 2026-12-31)

Root cause of the visible player-car/camera jitter: `Engine.start()` fed
`dt` from `performance.now()` sampled at rAF callback execution instead of
the rAF `time` argument, so scheduler jitter alternated the engine frame
delta around the fixed 120 Hz physics step (e.g. 20.2/13.0 ms against a
steady 16.7 ms display). `Car.update` advances its fixed-step accumulator
by `dt` and interpolates `prevPos → pos` by `accumulator / FIXED_STEP`;
faithful interpolation of the jittered delta showed up as uneven per-frame
displacement of the predicted player car and the chase camera, unrelated to
network updates. The loop now uses `dt = clamp((time - last) / 1000, 0,
0.05)` with `last = time`.

QA-only diagnostics: `Car.getPhysicsStats()` and `CarPhysicsSummary`
(`__HD__.carPhysics()`) gain additive `renderPosition: [x, y, z]` and
`renderYaw` (the exact unrounded pose the mesh/camera use). No runtime
behaviour or exported signature changed. `scripts/qa-race-browser.mjs`
adds `runSmoothnessBrowser` (6 checks, `qa:race` 119 → 125): solo rAF
cadence `maxDtDiffMs <= 0.25`; exact render-pose motion smooth
(`d2vMean <= 0.2`, `d2vMax <= 2.0`) with telemetry pose matching within
rounding (`telemetryErrMax <= 0.02`); a Playwright `routeWebSocket`
ordered FIFO shim with 70–160 ms latency/jitter, 12% state loss and a
600 ms burst exercising degraded-link prediction with a bounded atomic
ack/reconciliation convergence wait; normal-link peer; clean console. The
existing >3 m echo-error snap regression check is untouched. Handoff:
`docs/handoffs/player-car-glitch.md`. The server-side pose-budget stall
behaviour after a >34 m single step (long blackout at speed) is a separate
netcode follow-up, not changed here.
