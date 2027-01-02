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
- [x] W1-01 Noise heightfield, 4000×4000, vertex-colored, receives shadows
- [x] W1-02 Exact `heightAt`/`normalAt` matching mesh displacement
- [x] W1-03 Road network: 3 closed spline loops + connectors, ribbon meshes
- [x] W1-04 Grid-accelerated `closest()` query, `splines` exposed
- [x] W1-05 Terrain blends/flattens under roads; `surfaceAt` honors asphalt
- [x] W1-06 Surface classification: asphalt/dirt/grass/sand

### W2 world-dressing — props + sky
- [x] W2-01 Instanced trees/rocks/poles with spatial-hash colliders
- [x] W2-02 Town cluster: buildings with emissive windows + colliders
- [x] W2-03 Sky dome gradient, sun + moon, stars, fog sync
- [x] W2-04 Day/night cycle with `setTime`, `setDayLength`
- [x] W2-05 Shadow camera follows player, 2048 map

### V vehicle — car + traffic
- [x] V-01 Raycast suspension car (4 wheels), tire grip model
- [x] V-02 Engine torque curve, 6-speed auto gearbox, reverse
- [x] V-03 Drift/handbrake, boost with reserve, air control
- [x] V-04 Terrain normals + slope influence; prop collisions
- [x] V-05 Procedural car mesh: lights, wheels, brake/boost glow
- [x] V-06 Skid marks, tire smoke, dust particles
- [x] V-07 Traffic: spline-following AI, offsets, avoidance, respawn

### UI interface — HUD + menus
- [x] UI-01 Canvas speedometer + gear + RPM + boost
- [x] UI-02 Minimap with roads, player arrow, traffic dots
- [x] UI-03 Clock, distance, drift score, FPS, toasts
- [x] UI-04 Title screen, continue, pause, settings panels
- [x] UI-05 Settings: quality, volume, sensitivity, day length
- [x] UI-06 Responsive layout down to 900 px wide

### S systems — audio + save
- [x] S-01 Engine synth tied to RPM/throttle, master gain
- [x] S-02 Wind, tire skid, offroad rumble, boost whoosh
- [x] S-03 UI clicks; mute; pause ducking
- [x] S-04 Save v1 validation, stats round-trip
- [x] S-05 Settings migration/validation and corrupt-save handling

## M2 — Integration

- [x] T10 Merge swarm output, resolve contract drift
- [x] T11 `npm run build` green
- [x] T12 Playtest: start → drive → drift → pause → resume
- [x] T13 Save/reload round-trip verified

## M3 — Polish (wave 1)

- [x] T20 Lighting/exposure/bloom tuning across day cycle
- [x] T21 Menu and HUD visual polish pass
- [x] T22 Camera feel (FOV, shake, collision) tuned
- [x] T23 README controls + screenshots
- [x] T24 Night readability pass (moon + hemisphere fill)
- [x] T25 Headlights scale with night factor
- [x] T26 Committed QA harness (`npm run qa`) + QA log

## M4 — QA

- [x] T30 5-minute session with zero console errors
- [x] T31 Perf check, low-quality mode verified
- [ ] T32 Gamepad verified on hardware
- [ ] T34 Touch controls verified on physical iOS/Android hardware
- [x] T33 Final commit + release tag

## Wave 2 — "world shocking" pass

- [x] S2-01 Horizon Sprint mode: 10 glowing gates around the highway loop,
      timer, best time saved, retry, HUD banner + beacon (`src/game/sprint.ts`)
- [x] S2-02 Title/pause entry point for Horizon Sprint
- [x] B2-01 Procedural cloud layer, moonlit at night
- [x] B2-02 Terrain detail texture + richer vertex color variation + snow caps
- [x] V2-01 Player collides with traffic cars (dynamic colliders)
- [x] T27 Integrate wave 2, re-run QA, update docs
- [x] T28 Committed Sprint QA harness (`npm run qa:sprint`)
- [x] T29 Twilight fill + softer headlights; collision smoke tuned

## Backlog (post v0.1)

- [ ] Photo mode
- [ ] Weather system (rain, wet grip)
- [ ] Radio stations / procedural synthwave
- [ ] Ghost replay of best run

## Wave 3 — AAA overhaul

- [x] W3-01 Hero car modelled in Blender (lofted coupe, arches, glass, forged
      wheels, brakes, carbon aero) exported to `public/models/car.glb`
- [x] W3-02 GLB loader/material contract, per-instance paint, crash damage
- [x] W3-03 Procedural PMREM studio-sky IBL + paint/glass tuning
- [x] W3-04 Crash impacts stop the car, damage + camera/HUD/audio feedback
- [x] W3-05 Chase/far/hood camera rebuild: springs, lean, FOV kick, shake API
- [x] W3-06 Traffic upgrade to GLB coupes with per-car paint + lights
- [x] W3-07 Audio overhaul: crash/gate/finish/UI ticks, pause bus, mix
- [x] W3-08 UI overhaul: HUD, title/pause/settings, focus trap, responsive CSS
- [x] W3-09 World dressing rebuild: town, nature, guardrails, power lines,
      billboards, turbines, night lights, colliders
- [x] W3-10 Road/terrain overhaul: bed carve, exact ribbon heights, junction
      warp, procedural asphalt/lane textures, curbs, 9% max grade
- [x] W3-11 Integration: title orbit, env intensity, FOV/shake wiring, QA hooks
- [x] W3-12 QA harnesses: `qa:aaa` acceptance + `qa:visual` hero screenshots
- [x] W3-13 Full QA sweep, fresh screenshots, docs, commit

## Wave 4 — living world (v0.3.0)

- [x] W4-01 Widen highway to 6 lanes (20 m), mountain 12 m, town 11 m; add
      valley forest loop + north/south connectors (10 splines total)
- [x] W4-02 Valley ranger cabin + fire lookout landmark, guardrails/gantries
      on valley routes
- [x] W4-03 Two-way traffic: 44 GLB coupes, width-derived lane centres,
      alternating directions, merged `TrafficKit` geometry, per-car paint,
      far-LOD wheels + shadow cull, 1050 m visibility cull
- [x] W4-04 Wildlife: 6 deer herds (24) + 6 bird flocks (54), instanced,
      graze/alert/flee AI, dynamic colliders, horn startle
- [x] W4-05 Chunk-instanced trees/shrubs/rocks (900–1000 m) and
      grass/wildflowers (1200 m)
- [x] W4-06 Horn voice in procedural audio; rebound handbrake/drift to X,
      Space = horn; gamepad B = horn; HUD/menu hints updated
- [x] W4-07 Touch controls overlay (`src/ui/touch.ts`) + responsive CSS;
      enabled by `?touch=1`, touch capability, or ≤ 820 px viewport
- [x] W4-08 Feel pass: radial speed blur + vignette, impact-only camera shake,
      stronger FOV kick/yaw response
- [x] W4-09 QA: extend `qa:aaa` to 19 checks, add `qa:mobile` (11 checks),
      update smoke/visual keys
- [x] W4-10 Integration, screenshot refresh, docs, deploy v0.3.0
- [x] W4-11 Hotfix: guardrails no longer cross the highway at valley-connector
      mouths; roadside furniture skips any roadway; `qa:aaa` road-blocker check
- [x] W4-12 Feel pass v0.3.2: remove high-speed steering clamp, raise grip
      (22 m/s²), braking 13.5 m/s², coast-down (ENGINE_BRAKE 3.4 + 0.08·v),
      speed-scaled blur to 0.13 + stronger FOV kick + HUD glow/swell

## Wave 5 — endless horizon (v0.4.0)

- [x] W5-01 `src/game/endless.ts`: deterministic curvature-integrated
      centreline, 6-lane / 20 m asphalt, road-space strip chunks, outer
      terrain tile ring, horizon skirt, continuous guardrails with dense
      circle colliders
- [x] W5-02 Endless two-way fleet (72 cars) with spawn clear window, player
      follow braking, LOD and streaming visibility
- [x] W5-03 World router in `main.ts`: `WorldSampler`/`ColliderWorld`
      facades, static-world visibility toggle, endless frame update, QA
      hooks (`endlessStart`/`endlessJump`/`endlessProgress`/`endlessRoad`)
- [x] W5-04 HUD local north-up ENDLESS ribbon + traffic dots + map badge
- [x] W5-05 Title/pause Endless entries; pause hides the redundant entry
      while active; Restart Drive returns to the static coast road
- [x] W5-06 Save v1 optional endless progress with welded anchor; Continue
      resumes on the highway; fresh title entry always starts at s=0
- [x] W5-07 Static traffic raised to 72 across all 10 routes (open
      connectors included); endless fleet raised to 72
- [x] W5-08 `qa:endless` (12 checks), denser-traffic assertions in
      `qa:aaa`, phone title fit checks in `qa:mobile`, endless shots in
      `qa:visual`
- [x] W5-09 Landscape-phone title compaction so all actions stay above the
      fold
- [x] W5-10 Integration, docs, deploy v0.4.0

## Wave 6 — shareable (v0.4.1)

- [x] W6-01 Open Graph + Twitter card metadata, canonical URL and VideoGame
      JSON-LD in `index.html`
- [x] W6-02 Generated 1200×630 share card `public/og.jpg` with
      `npm run og`; `/og.jpg` cache header in `public/_headers`
- [x] W6-03 `npm run qa:preview` (21 checks), docs, deploy v0.4.1

## Wave 7 — living highway (v0.5.0)

- [x] W7-01 NPC-NPC hard collisions in the static fleet (oriented-box
      contacts, rear yield, opposing brake/steer, 3 solver iterations)
- [x] W7-02 NPC-NPC hard collisions on the endless highway with lane-aware
      lateral bias; `npcContacts`/`overlaps` readbacks
- [x] W7-03 Raise both fleets to 96 cars (endless: 48 forward / 48 backward,
      16 per lane per direction) and spread static traffic across every lane
- [x] W7-04 Endless lane-changing overtakes with gap checks, player-lane
      exclusion and blind-spot merges that feed the collision resolver
- [x] W7-05 Elevated viaducts every 1600 m: 13 m deck, box girder, piers,
      lamps, signs, 4.6 m terrain dip, pose/collider/save integration
- [x] W7-06 Seal outer terrain against the highway: conform `carveAt` to the
      strip profile + 18 m, 64 m edge fade, `CARVE_REACH` 2600 m
- [x] W7-07 Weathered asphalt texture pass + matching roughness map
- [x] W7-08 Camera-space speed-wind streaks with boost tint and QA readback
- [x] W7-09 `qa:endless` extended to 15 checks (96 cars two-way, NPC
      contacts, bridge, wind); `qa:aaa` asserts 96 cars and zero overlaps
- [x] W7-10 Integration, docs, deploy v0.5.0

## Wave 8 — mobile polish (v0.5.2)

- [x] W8-01 Touch control layout overhaul: steering bottom-left, brake + gas
      bottom-right, aux row above, camera + pause under the status pill,
      bottom scrim
- [x] W8-02 Touch-aware menus: touch legend on title, TOUCH CONTROLS on
      pause, keyboard hints/cheats hidden via `hd-touch-enabled`
- [x] W8-03 Portrait chase-camera framing pull-back proportional to aspect;
      landscape unchanged
- [x] W8-04 `qa:mobile` extended to 19 checks (layout overlaps, targets,
      speedo clearance, touch hint swaps); docs, deploy v0.5.2

## Wave 9 — grip & handling (v0.5.3)

- [x] W9-01 Proportional steering authority: yaw limit scales with
      `|steerAngle| / maxSteer` so taps make tidy corrections while full
      lock reaches the grip limit; 24/s yaw response, 6/s idle yaw damping
      below 5% lock, crisp 24/26 wheel ramp and 11/18/16 input ramp
- [x] W9-02 Grip: 25 m/s² lateral grip + 5 m/s² downforce up to 30 at 70 m/s
      (2.6–3.1 g), 20/s lateral bleed, 7.6 traction cap, 15 m/s² brakes,
      off-road drag 0.72, surface grip dirt 0.85 / grass 0.77 / sand 0.65
- [x] W9-03 Handbrake retune (0.55× lateral rate, 0.72× limit, 1.95× yaw,
      20 response) and lift-off yaw ×0.98 — dramatic slide that catches
      within ~0.5 s of release
- [x] W9-04 `qa:handling` 9 checks + `__HD__.setTrafficEnabled` QA hook;
      `qa:smoke` drift stage uses a short handbrake flick; docs, deploy v0.5.3

## Wave 10 — solid traffic, crash hold, terrain & map (v0.5.4)

- [x] W10-01 Oriented traffic colliders (`halfLength 2.12`, `halfWidth 0.98`,
      yaw) on static + endless fleets; player body = two 1.0 m circles offset
      ±1.12 m; up to five contact passes so pile-ups cannot leave overlap
- [x] W10-02 Crash hold: impacts ≥ 1.6 m/s plant the car for
      0.42 + 0.72·intensity s with neutral controls, damped velocity/yaw,
      brake lights and a physics-snapped render pose; `crashHold` telemetry
- [x] W10-03 NPC stun after real contact (1.15 s static/endless, 0.9/0.35 s
      NPC-NPC rear/front, 0.85 s opposing) and 5 cm same-direction separation
      margin; no persistent NPC-NPC overlaps
- [x] W10-04 Endless streaming: rebuild outer tiles when a strip chunk is
      added/removed, weld edge normals from the shared surface function,
      corridor-following skirt, `tileRebuilds` telemetry; no stale trenches
- [x] W10-05 Minimap: 160×160 hillshaded relief basemap, exact nice-value
      scale bar, clamped crop/focused arrow, endless relief + decluttered
      traffic dots, `__HD__.mapDebug()`; `qa:endless`/`qa:handling` updated;
      docs, deploy v0.5.4

## Wave 11 — playable touch & direction-aware crashes (v0.5.5)

- [x] W11-01 Touch overlay fix: closed `.hd-menu` can no longer leave an
      active view over the canvas; `.hd-menu:not(.hd-open)` forces
      `pointer-events: none` on views/descendants, `hide()` marks views inert
      immediately and defers deactivation 360 ms, `showView()` cancels it;
      `qa:mobile` asserts 0 active views and hit-tests all 9 controls
- [x] W11-02 `qa:mobile` real input: GAS/LEFT/DRIFT/HORN/pause/resume driven
      through hit-tested `page.mouse` instead of `dispatchEvent`; 20 checks
- [x] W11-03 Calm endless traffic: `TRAFFIC_CARS` 96 → 40 (20 per
      direction, ~35 visible, down from ~84); static traffic stays at 96
- [x] W11-04 Direction-aware crash physics: `Collider.vx/vz`, side swipe
      keeps forward roll + lateral shove + yaw torque, rear-end adds forward
      momentum, front hit matches the struck car's speed, head-on rebounds
      and scrubs, `impactYawRate` spin; static obstacles keep the long hold
- [x] W11-05 NPC reactions: player rear-ends NPC → forward shove, no hard
      stun; NPC rear-ends player → 1.15 s stun; side contact → lane shove +
      short stun
- [x] W11-06 QA: `__HD__.collisionProbe` + `Car.debugContact`, `qa:crash`
      11 checks, staged `qa:endless` lane/contact scenarios (18 checks);
      docs, deploy v0.5.5

## Waves 12–23 — v0.6.0 / v0.7.0 / v0.8.0 expansion (approved, in progress)

Full plan: `docs/plans/multiplayer-v2.md`; release train + checklist:
`docs/RELEASES.md`; history: `CHANGELOG.md`.
**v0.6.0 and v0.7.0 are released** (`v0.6.0` tag `94e68f2`; `v0.7.0` tag
`8c94f03`; `main` + production synced, live QA green). Cloudflare Durable
Object eligibility is confirmed (SQLite-backed migration probe deployed and
removed). W20 is merged to `main` (`a5147d9`; no production deploy —
backend/flagged only). Follow-up cockpit windscreen view fix is in `main`
(`88a7b50`). W21 (`248c34e`), W22 (`03f7787`), the Speed FX rework
(`3692870`) and the fleet realism pass are merged to `main` (not deployed;
production stays v0.7.0). Next: W23.

Release train (2026-12-26):
- **v0.6.0** = W12–W18 (single-player foundation) + W18b–W18d polish +
  W18e/W18f `qa:lanes` harness fixes — released
- **v0.7.0** = W19 + W19b (Horizon Ring circuit + solo Time Trial, garage
  live preview, rendering/performance pass) — released
- **v0.8.0** = W20–W23 (live multiplayer race; DO eligibility gate) — next

- [x] W12 Shared pure contracts (`src/shared/*`: vehicle specs, damage rules,
      road profile, lanes, collision, circuit path, race rules) + additive
      `src/core/types.ts` — done, `docs/handoffs/W12.md`
- [x] W13 Vehicles, speed caps, garage, exterior models, HUD/audio/wind
      rescale, save/settings v2 — done, `docs/handoffs/W13.md`
- [x] W14 Damage 2.0, wear over time, Game Over, staged visuals/audio, HP
      save rules — done, `docs/handoffs/W14.md`
- [x] W15 Driver-eye POV, interiors, animated steering wheel, camera
      settings, mobile camera button — done, `docs/handoffs/W15.md`
- [x] W16 Lane discipline: static opposing-lane fix, shared lane state
      machine, blind-spot lane changes, recovery, recycle occupancy, SAT —
      done, `docs/handoffs/W16.md`
- [x] W17 Solidity, borders, anti-phasing: collider schema v2, geometry-
      matched colliders, capsule rails, visible boundary, swept solver,
      NPC/deer solidity, camera clearance — done, `docs/handoffs/W17.md`
- [x] W18 (v0.6.0) Roads, junctions, highway, streaming: profile/topology,
      trims/aprons/surface resolver, median/paint, budgeted streaming, seam
      normals, skirt, plane-crossing sprint gates, minimap, `qa:roads` — done,
      `docs/handoffs/W18.md`
- [x] W18b–W18d (v0.6.0) Single-player release polish: damage pace `k=0.29`,
      mode-aware restart/pause/game-over, LHD cockpit redesign on all four
      vehicles, title/settings/HUD/pause UX polish — done,
      `docs/handoffs/W18b.md`
- [x] W19 (v0.7.0) Horizon Ring circuit + solo Time Trial + race rules — done
      on `feat/v0.7-ring` (`docs/handoffs/W19.md`); released 2026-12-26
      (tag `v0.7.0`, `8c94f03`)
- [x] W19b (v0.7.0) Garage live vehicle preview as settings change (title +
      pause) + rendering/overall performance pass (user request 2026-12-26;
      see `docs/plans/multiplayer-v2.md` §5.4/§11.5) — done on
      `feat/v0.7-ring` (`docs/handoffs/W19b.md`); released 2026-12-26
      (tag `v0.7.0`, `8c94f03`)
- [x] W20 (v0.8.0) Worker + Durable Object room skeleton, protocol, local
      dev proxy — done on `feat/v0.8-mp` (`docs/handoffs/W20.md`, commit
      `5312f43`; DO eligibility confirmed): Worker `/ws` + `/api/health` +
      assets routing, `RaceRoom` + `Matchmaker` SQLite DO classes/bindings/
      migration, Hibernation WebSockets, 8-player rooms, 5-char codes,
      host migration, 15 s reconnect tokens, 30 Hz tick / 20 Hz placeholder
      snapshots, protocol v1 + `src/net/protocol.ts` + `room-client.ts`,
      Vite `/ws` + `/api` proxy, `check:worker`, `qa:race` 31/31; feature
      flag off, no UI exposure, no production deploy. Merged to `main`
      (`a5147d9`).
- [x] Cockpit windscreen view fix (user report 2026-12-26, branch
      `fix/driver-view`, commit `88a7b50`): move driver eye forward
      (`driverEye` z 0.05/0.18/0.18/0.20), resting pitch 4.3° → 2.0°,
      thinner flush header + A-pillars, tucked visors, mirror off by
      default, rebuild `gt/car/hatch/muscle/trail` GLBs, drop fallback
      overhead slab, sync specs + `qa:pov`; 106/106 + full local matrix
      green; awaiting approval to merge/deploy.
- [x] W21 (v0.8.0) Multiplayer lobby + race sync + remote car rendering:
      quick/create/join by code, vehicle/paint/ready + host laps 2–5,
      countdown lock → GO, 20 Hz input/state streaming, echo reconciliation
      + snap, snapshot interpolation + remote exterior cars, in-race HUD
      and no-pause Esc leave confirm, mobile layouts, `qa:race` (raw WS +
      browser desktop/mobile), `docs/handoffs/W21.md`
- [x] W22 (v0.8.0) Race rules, contact damage arbitration, upstream respawn,
      results/rematch/reconnect/host migration — merged to `main`
      (`03f7787`; not deployed, production stays v0.7.0): server
      cap/corridor/pose-budget validation, reported + overlap-scan contact
      damage, wreck → 1.6 s beat → 14 m upstream respawn (60% HP, 1.5 s
      invuln, free lane, reliable resend + ack), authoritative
      sector/lap/finish/wrong-way, abandoned/DNF/60 s timeout, results
      ordering, reconnect resync / results replay, host returnLobby +
      rematch, results overlay + HUD wreck/invuln/await overlays + toasts +
      damage flash, `qa:race` 102/102 (31 raw W22 + 8 browser W22 checks),
      full 17-suite serial matrix green, `docs/handoffs/W22.md`
- [x] Speed FX rework (user request 2026-12-27, merged to `main` from
      `feat/speed-fx`; `docs/handoffs/speed-fx.md`):
      depth-aware `SpeedBlurPass` (depth reprojection, 12-tap gather, shutter
      stretch, OBB car shield, first-person near fade, vignette; replaced
      radial blur), fresh per-target composer `DepthTexture` (fixes GL
      feedback-loop warning), rewritten 64-ribbon soft wind streaks, car-pose
      wiring, removed duplicate `engine.render()`; `check`/`build`, captures
      (0 console issues at 150–176 km/h), full 17-suite local matrix green
- [x] W23 (v0.8.0) Mobile/audio/polish, 8-client soak, live deploy + live
      race QA, release v0.8.0 — released 2026-12-29: tag `v0.8.0` on
      `2237443`, Worker `493b9760-e0d6-42d4-b5d4-25ac0ca7e05e`, bundles
      `assets/index-BzJIOYiE.js` + `assets/index-D-nGPj0x.css`; live
      `/api/health` + two-client WS room probe OK; live browser QA 13/17
      green (lanes/garage/pov hit 30 s GLB downloads on the QA link; local
      17/17 green). 8-client soak: 2–4 client browser + 8-player server
      protocol coverage in `qa:race` 102/102; physical 8-client browser soak
      remains manual.

### Pre-release QA issues (v0.8.0) — fixed before release

Surfaced during the post-reconciliation-fix 20-run serial `qa:race` batch:
3 of 20 runs failed in these unrelated checks; all three passed on isolated
rerun (102/102). Both were fixed in code on `fix/w23-qa-01-02`, merged into
`feat/broadcast-relaunch` and released in v0.8.0.

- [x] W23-QA-01 Driver name arrived as `QuickC` instead of `QuickCat` — run
      16 failed 3 browser checks (third-driver roster, READY broadcast,
      remote body styles) after the joining client was recorded as `QuickC`;
      passed on rerun (102/102). Fixed on `feat/broadcast-relaunch` via
      `fix/w23-qa-01-02` (`e338d69`, menu focus fix); `qa:race` 102/102.
- [x] W23-QA-02 Raw WebSocket reconnect `W22-G2` timed out — runs 17–18 failed
      with `timeout waiting for G2 state accepted (W22-G2) after []` in the
      raw reconnect check; passed on rerun (102/102). Fixed on
      `feat/broadcast-relaunch` via `fix/w23-qa-01-02` (`9b93b9d`, worker
      alarm loop kept strictly in the future); `qa:race` 102/102.

## Broadcast Relaunch — `feat/broadcast-relaunch` (v0.8.0 release)

Plan: `docs/plans/relaunch-realism.md`. Handoff:
`docs/handoffs/broadcast-relaunch.md` + `docs/handoffs/v0.8.0.md`. Branch
based on `main` `274af5d`; approved for release 2026-12-29 (release commit
`release: v0.8.0`, merged to `main`, tagged and deployed).

- [x] RL-01 Import Browser GP Broadcast UI base; rebrand visible UI from the
      zip's "HORIZON GP" to HORIZON DRIVE (title lockup + HUD strip); remove
      Google Fonts; keep worker/wrangler/QA/docs/saves; restore
      handling/bridge constants; disable stunts; ±3060 boundary.
- [x] RL-02 Phone layout: compact title fits all actions above the fold,
      saved-title landscape overflow fixed, radar reflows off touch controls,
      phone results fonts raised (8 rows fit 844×390 and 390×844).
- [x] RL-03 Shared 2048² Amalfi relief: incremental slice-baked job, open-sea
      flood fill, shared by driving radar + world map; `staticReliefAt` so
      background bakes stay static; map opens in ~11 ms after preheat.
- [x] RL-04 World map + cartography: 17 landmarks + 3 gallerie pins, SS163 ×3,
      SS366, SP1, SP2, SP7, SP208 shields, real biome/HUD names, keyboard
      map controls (`M` map, `N` mute, `U` units, `Esc` closes without pause).
- [x] RL-05 Zone damage physics + QA checks; collisionProbe side-effect free;
      zone reset on fresh runs/heals.
- [x] RL-06 Endings audit: sprint `isEngaged()` finish-state fix, pause/Game
      Over copy, `R`/`T` retry, legends (`M MAP`), results readability.
- [x] RL-07 Verification: `check`, `check:worker`, `test:worker` 2/2, `build`,
      serial local matrix (smoke, aaa, lanes, crash, damage 48, handling,
      endless, sprint, garage, circuit, pov, mobile, roads, solid, preview,
      visual) + `qa:race` 102/102 (`qa-race.mjs` untouched).
- [x] RL-08 Merge to `main` + deploy — done 2026-12-29: release `2237443`
      (`release: v0.8.0`) on `main` + annotated tag `v0.8.0`, Worker
      `493b9760-e0d6-42d4-b5d4-25ac0ca7e05e` deployed, live record in
      `docs/QA.md` § Release verification — v0.8.0.

## Wave 12–14 — v0.6.0 foundation (damage & Game Over)

- [x] W12-01 Shared pure modules: `vehicle-specs`, `damage-rules`,
      `road-profile`, `lanes`, `collision`, `circuit-path`, `race-rules` (no
      three/DOM imports); additive contracts in `src/core/types.ts`
- [x] W13-01 4-vehicle roster + caps, spec-driven car/HUD/audio/wind/camera,
      garage/paint UI, save/settings v2, 4 Blender exteriors + cockpit nodes,
      `qa:garage`
- [x] W14-01 Damage formula tuned (`k 0.48`, exponent 1.5, 3 m/s floor;
      brackets 4.08/24.85/70.27 HP); side-effect-free `collisionProbe`
- [x] W14-02 Vehicle stages: power/top-speed/brake/steer-pull effects,
      critical leak, damaged-only wear, wreck lockout, staged smoke/fire/
      sparks/hazards/flicker, `getEffectCounts`
- [x] W14-03 Staged engine audio: rough run, boost health scaling, misfires,
      critical chime, fire crackle, Game Over stinger, HP-scaled crash crunch
- [x] W14-04 HUD: always-on damage card with integrity bar, ENG/OIL/TEMP
      lamps, stage/vignette classes, directional hit popup
- [x] W14-05 Game Over view (`showGameOver`, RESTART/TITLE), `mode=gameover`
      state, run summary, frozen stats/locked controls, burning wreck
- [x] W14-06 Save/continue health rules: wrecked never saved / never
      overwrites, low HP loads clamped ≥25%, R repositions without repair and
      never escapes Game Over; `setHp`/`saveNow` QA hooks
- [x] W14-07 `qa:damage` 36 checks, full local QA matrix, docs, deploy

## Wave 15 — driver-eye POV (v0.6.0)

- [x] W15-01 4-mode camera rig (`CHASE/FAR/HOOD/DRIVER`, `KeyC` modulo 4,
      `setMode`, `CameraState` readback, spec `nearPlane` 0.05/0.1, driver
      eye anchor + suspension pitch/roll, look-into-corner yaw, head lean,
      speed FOV kick ≤ +4°, shake ×0.35 + `driverShake` toggle)
- [x] W15-02 Cockpit visibility state machine + fallback procedural cockpit;
      GLB `Steer_Wheel` rotation on local `+Y` × 3.6 (fallback torus
      `−angle × 3.6`); only local player renders interior
- [x] W15-03 Speed FX reduction: `SpeedWind.setSuppressed` in driver,
      `Engine.setSpeedFx` cockpit scale ×0.35
- [x] W15-04 Settings camera selector + first-person shake toggle persisted;
      `HUD.toastInstant` + `CAMERA · <MODE>` toast for keyboard/touch/settings;
      title orbit stays exterior-only with saved DRIVER
- [x] W15-05 Solid-prop boom clearance for chase/far/hood (collider gap
      circles/capsules/OBB + vertical span, early W17 slice)
- [x] W15-06 `qa:pov` 106 checks + 65 shots, `qa:smoke`/`qa:visual` 4-mode
      updates, full local QA matrix, docs, deploy

## Wave 16 — lane discipline (v0.6.0)

- [x] W16-01 Shared lane contract: `LaneState`/`LANE_CONSTANTS`, tangent-fixed
      right vector, `dir * (lane + 0.5) * laneWidth` centres,
      `isLaneChangeSafe` (blind spot 6.24 m + speed-scaled front/behind +
      swept corridor + `blockedLaneMask`), cubic `signal → change`, clear
      abort, contact recovery, `pickRecycleSlot`, `travelPathYaw`; shared
      `lane-ai.ts` pooled blocker list + cruise offset; SAT
      `satObbContactNumbers`/`satObbOverlapNumbers`
- [x] W16-02 Static traffic rewrite: 96 cars / 10 routes / profile lane
      centres, static lane-obstacle probe (`props.queryNear`) + init
      validation (1403 samples, 0 blocked), SAT collisions + recovery,
      open-route end despawn + same-direction free-slot respawn with 60 m
      player / 40 m spawn-window deferral, staged `'lane'|'contact'|
      'recycle'|'routeEnd'` + `releaseStage()`
- [x] W16-03 Endless traffic rewrite: 40 cars (20/20) on shared lane AI,
      blind-spot-aware overtakes, impulse recovery, free-slot recycle,
      SAT separation + SAT `overlaps`, staged `'lane'|'contact'|'recover'|
      'recycle'|'blind'`, counters `npcContacts/npcLaneChanges/npcRecoveries/
      npcRecycles/recycleDeferred`
- [x] W16-04 `qa:lanes` 27 checks (static spawn/soak/seam wrap/staged lane +
      contact/open-route recycle + route end/endless spawn + staged lane,
      recover, recycle, contact, blind + natural soak; 38.8 s combined soak,
      0 overlaps/console issues), full local QA matrix, docs, deploy

## Wave 17 — solidity, borders and anti-phasing (v0.6.0)

- [x] W17-01 Collider schema v2 + shape helpers in `src/shared/collision.ts`
      (`ShapeSource`, `SHAPE_*`, `colliderBounds`,
      `colliderPointDistance`, `colliderCircleContact`,
      `segmentColliderDistance`, `sweepCircleCollider` → `SweepHit`,
      `RAIL_CONTACT_SKIN 0.04`), additive `Collider` fields + `WorldSampler.
      playableHalf`
- [x] W17-02 Player solver (`car.ts`): two-circle body for static + traffic,
      vertical span, `1/120 s` fixed step, dt clamp 0.05, adaptive ≤0.25 m
      swept substeps with relative velocity, slide, deepest-first 12-pass
      `resolveCollisions`, `hullEscape`, rail skin/gap, 0.25 s per-collider
      crash cooldown, reset/teleport clamp + depenetration, solver stats
- [x] W17-03 Geometry-matched static colliders (`props.ts`): OBB buildings/
      landmarks/benches, trunk/rock/plinth/delineator/bale radii, billboard
      posts (panel non-solid), 4,480 capsule guardrails, visible boundary
      barrier ring ±1908 m (`playableHalf 1906.8`) + `getBoundaryInfo()`
- [x] W17-04 Endless colliders (`endless.ts`): 1,280 capsule rails at
      12.06 m + `RAIL_STOP_LATERAL`, pier cap/column OBBs, lamp/sign/tree
      colliders, shape-aware `queryNear/querySwept`, deterministic QA
      scenario hooks
- [x] W17-05 Traffic, wildlife, camera: prev-pose + shape-aware queries +
      post-SAT static re-check for static/endless NPCs; persistent deer
      colliders; swept camera boom in static + endless + `cameraClearance()`
- [x] W17-06 `main.ts` wiring + QA hooks (`simPause/simStep/debugSetMotion/
      carPhysics/bodyFootprint/cameraClearance/impactLog/stageMover/
      moverState/boundaryInfo/collidersBy/collidersNear/teleport/setInvuln`)
- [x] W17-07 `qa:solid` 79 checks + `qa:endless` deterministic update +
      `qa:aaa` 22 checks + `qa:pov` update; full local matrix, docs, deploy

## Wave 18 — roads, junctions, streaming, sprint gates & minimap (v0.6.0)

- [x] W18-01 Shared road profiles (`src/shared/road-profile.ts`):
      `RoadProfile` source of truth, `profileFor(kind, width)`, lane/barrier/
      shoulder helpers, `JunctionTopology`/`JunctionOpening`/`JunctionLaneLink`,
      `wrapArc`/`openingInsideMargin`/`arcInOpening`; highway 3+3 lanes +
      median, two-lane 1+1 double-yellow, town curbs, connector profiles,
      `CIRCUIT_WIDTH`
- [x] W18-02 Roads geometry & junctions (`src/world/roads.ts`, `props.ts`,
      `terrain.ts`): profile-driven lanes/paint/shoulders/curbs/guardrails/
      median runs + solid capsules, mouth-rect prop/collider exclusion, exact
      trim crossings (`JUNCTION_TRIM_INSET 0.02`), subdivided connector
      aprons (52 m fine zone, 0.8 m columns, 6 lateral strips) clamped to
      host apron field (9 m reach, 5 mm clearance, hidden underlay ≤ 0.15 m),
      strict triangle-only pavement resolver, exact-arc
      `centerlinePose`/`centerlinePoseById`
- [x] W18-03 QA hooks (`src/main.ts`): `__HD__.roadsDebug` object
      (`splines`, `topology`, `medianRuns`, `surfaces`, `nearby`, `nearest`,
      `poseAtArc`, `openingMargin`, `nearJunction`, `revision`);
      `endlessStart/Jump` lateral defaults
- [x] W18-04 Endless streaming (`src/game/endless.ts`): budgeted phased chunk
      queue (2.5 ms/frame slice), welded seam normals, 25 outer tiles + 2
      spare double buffers with atomic rebuild swap, 32-sector incremental
      horizon skirt (900–6,200 m, ≤ 4 sectors/frame), occupancy-checked
      recycle, deterministic centreline anchor resume, streaming telemetry
- [x] W18-05 Sprint (`src/game/sprint.ts`): route metadata (`SprintCourse`/
      `SprintRouteMetadata`, `SPRINT_COURSE_ID 'highway-sprint'`,
      `corridorForProfile`, `pylonOffsetFor`, `selectSprintSpline`,
      `interpolateCenterlinePose`, `buildSprintCourse`), exact-arc gate
      poses, signed plane-crossing capture (next gate, corridor, asphalt),
      additive `SprintSnapshotState` + `getCourse()`
- [x] W18-06 Minimap (`src/ui/hud.ts`, `src/main.ts`): profile-driven world
      raster (lanes/paint/median/shoulders/curbs/junction masks/trimmed
      connectors), revision-keyed cache, `MapDebug` revision/builds/cacheHits/
      cacheKey/roadCount/profileKinds/junctionCount, endless ribbon via
      `profileFor('highway', 20)`
- [x] W18-07 `qa:roads` 97 checks (profiles, lanes, junctions, guardrails,
      streaming budgets/seams/viaduct, sprint metadata/plane gates, minimap
      profile/cache); `qa:sprint` rewritten; `qa:solid` highway camera lane;
      `qa:handling`/`qa:aaa` highway lane spawns
- [x] W18-08 Full serial local QA matrix green (0 console issues), W18
      handoff (`docs/handoffs/W18.md`), QA/STATE/TASKS/CHANGELOG updated
- [x] W18-09 Release **v0.6.0**: merged `feat/v0.6-foundation` → `main`
      (`94e68f2`), annotated tag `v0.6.0`, pushed `main` + tag, deployed
      Worker `94de786c-e64c-42db-965b-3dbc97574568` (bundle
      `assets/index-B8rQEWnG.js` + `assets/index-CMdAqdHp.css`), live QA
      matrix green with 0 console issues (recorded in `docs/QA.md`,
      `docs/STATE.md`, `docs/handoffs/v0.6.0.md`)

## Wave 18b — single-player release polish (v0.6.0)

- [x] W18b-01 Damage pace: `DAMAGE_RULES.k` 0.48 → 0.29 (~40% less HP per
      hit), `qa:damage` brackets 1.5–3 / 10–16 / 35–48 HP (`45ee50a`)
- [x] W18b-02 Mode-aware restart/respawn: `activeRunMode()`/`restartGame()`,
      `GameOverSummary.runMode`, snapshot `playMode`, mode-aware pause/Game
      Over labels, `R` restarts sprint, `startSprint` resets run stats;
      `qa:damage` 43 checks, `qa:endless` 19, `qa:sprint` updated (`45ee50a`)
- [x] W18c LHD cockpit redesign: `build_interior` rebuild, per-vehicle
      left-hand-drive eye/steer anchors, tucked header/visors/mirror, slim
      pillars, compact hooded cluster + centre screen, slim 3-spoke wheel,
      recursive exterior hiding in driver view, 4 GLBs rebuilt, `qa:pov`
      pins (106 checks) (`48d1f92`)
- [x] W18d UI/UX polish: boot footer v0.6, settings fits 1280×720 + scroll
      fade/scrollbar cue (`hd-scrollable`/`hd-scroll-end`), compact
      landscape-phone pause menu, touch HUD chip nowrap, manual review at
      1440×900 / 1280×720 / 390×844 / 844×390 (`ef2df64`)
- [x] W18e `qa:lanes` backward-traffic lane-change sweep bounds on the
      own-side frame (`f78c43f`); natural soak 27/27
- [x] W18f `qa:lanes` staged recycle/blind snapshots read synchronously at
      stage time and guarantee 10 blind-spot samples under remote latency
      (`4c6560d`); local + live 27/27
- [x] W18b-05 Release-prep docs (W18b/v0.6.0 handoffs, CHANGELOG, STATE, QA,
      ARCHITECTURE, TASKS, RELEASES), fresh release build and full serial QA
      matrix green (0 console issues)

## Wave 19 — Horizon Ring circuit + Time Trial + garage preview/perf (v0.7.0)

- [x] W19-01 Shared circuit path + race rules integration (already in
      `src/shared/circuit-path.ts` / `race-rules.ts` from W12)
- [x] W19-02 `Horizon Ring` circuit world + race session (`src/game/
      circuit.ts`, `race-session.ts`), countdown, laps/sectors, best lap,
      restart/exit, race HUD + circuit map
- [x] W19-03 `qa:circuit` 34/34 + full local QA matrix green (0 console
      issues), docs + commit on `feat/v0.7-ring`; v0.7.0 released 2026-12-26
      (tag `v0.7.0`, release commit `8c94f03`, `main` + live synced); live QA
      matrix green 0 console issues (Worker `bad093f9-7be2-4b6c-ab30-0605dbb51325`);
      post-tag harness latency waits for remote GLB attach in `qa:garage`
      phone layout and `qa:lanes` static fleet (harness-only, verified local
      + live, app bundle unchanged)
- [x] W19-04 W19b garage live 3D vehicle preview on every vehicle/paint
      change (title + pause, no active-run mutation), showroom framing,
      shared materials/env, model pre-warm/cache, renderer frame-time budgets,
      `qa:garage` 20 checks (0 console issues)

## Fleet realism pass (`feat/fleet-realism`)

Reference: `docs/handoffs/fleet-realism.md` (combined) + four lane handoffs
(`fleet-realism-{blender,camera,materials,physics}.md`). Branch from `main`
at `e81652c`, merged to `main`; not deployed — production stays v0.7.0.

- [x] FR-01 Blender fleet + cockpit rebuild (`tools/blender/fleet_kit.py`,
      `fleet_interior.py` new; `fleet_lib.py`/`fleet_cars.py`/`build_fleet.py`/
      `car_lib.py`; 5 GLBs rebuilt, package 6.27 MB → 4.67 MB; GLB contract,
      node names, wheel/spec dimensions unchanged)
- [x] FR-02 Camera framing/behaviour in `src/camera/chase.ts`: fixed
      speed-independent chase/far look-ahead, hood mount 8 cm back + ride
      trim 25% + steering look into corner, driver fallback anchor
- [x] FR-03 Materials + studio IBL (`src/vehicle/car-model.ts`,
      `src/core/engine.ts`): role-based PBR tuning, paint colour response,
      fixed feature flags, studio softbox + flank strip, studio geometry
      disposal; integration fix trims program count 52 → 47 live TT
      (paint sheen 0, glass `forceSinglePass`, tone-mapped interior)
- [x] FR-04 Driving physics (`src/vehicle/car.ts`, `vehicle-specs.ts`):
      two-axle slip-angle tyre curve, load transfer, friction ellipses,
      68/32 brake bias, handbrake lock blend + ESC, 120 Hz visual
      squat/dive/roll, spec retune; `qa:handling` 9/9
- [x] FR-05 Verification: `check` + `check:worker` + build pass; full
      17-suite serial QA matrix green (0 console issues); `qa:circuit` 34/34
      at 47 programs / 99 calls / 141,345 tris; `qa:garage` 20/20 at
      43 programs; `qa:pov` 106/106
- [x] FR-06 Merge `feat/fleet-realism` to `main` (`718080e`; shared doc
      conflicts resolved with W21/W22/speed FX); build + full 17-suite
      serial matrix green post-merge
- [ ] FR-07 Deploy fleet realism + live QA (part of the v0.8.0 release;
      production stays v0.7.0)

## v0.9.0 — Multiplayer tracks, car-car collisions & join/lobby UI (released 2026-12-30, tag `v0.9.0`)

Plan: `docs/plans/v0.9-mp-tracks-collisions-ui.md`; handoff:
`docs/handoffs/v0.9.0.md`. Branch `feat/mp-v09-tracks-collisions-ui`
merged to `main` at `98f0e75`; shipped with the fatal crash slow-motion
GAME OVER cue (`c5f929e`, `feat/crash-slowmo-wasted`) in the
`release: v0.9.0` build (`package.json` 0.9.0, title footer `V0.9`,
`assets/index-B5TuMcKz.js` + `assets/index-Cf9uQLX4.css`). Tagged
`v0.9.0`, deployed live 2026-12-30; local 17/17 suite matrix + live QA
green (see `docs/QA.md` § Release verification — v0.9.0).

- [x] V09-01 Shared track catalogue + track rules (`src/shared/track.ts`,
      `src/shared/race-rules.ts`, `src/shared/protocol.ts`): `ring` loop
      and `highway` point-to-point sprint, 3/5 km distance options, 16
      negative-`s` grid slots, 20 m corridor, track-aware progress /
      respawn / corridor with ring-default signatures preserved
- [x] V09-02 Horizon Ring redesign (`src/shared/circuit-path.ts`,
      `src/game/circuit.ts`, `scripts/qa-circuit.mjs`): 41-point w1 loop,
      2,738.0805621712248 m, 1,369 samples, min radius 31.36 m, bounds
      x −400.03..446.42 / z −389.77..361.94, continuous 1,370-capsule
      barrier chain (685/side)
- [x] V09-03 Canonical Endless path (`src/shared/endless-path.ts`,
      `src/game/endless.ts`): pure shared centreline / lanes / poses /
      progress; runtime aliases shared module with identical behavior;
      `setTrafficEnabled(false)` hides traffic for MP sprint;
      `qa:endless` 19/19, `qa:lanes` 27/27
- [x] V09-04 Worker + client multi-track multiplayer
      (`worker/race-room.ts`, `src/net/room-client.ts`,
      `src/net/race-client.ts`): protocol v1 optional `track`/`distanceM`;
      host-only coercion (ring laps 2–5 / distance clear; highway laps 1 /
      distance snap 3/5 km); guest lobby config ignored; per-track grid,
      progress, finish, respawn, results, `returnLobby` keeps config
- [x] V09-05 Car-car collision (`src/net/race-client.ts`,
      `src/main.ts`): remote cars as moving `mp-remote-<id>` colliders via
      `queryNear`/`querySwept`, `onImpact` → `reportCarHit`, ground-height
      `car.reset`, server hit/damage symmetric, overlap-scan fallback
- [x] V09-06 Endless Highway MP sprint world + sprint HUD
      (`src/main.ts`, `src/ui/hud.ts`, `src/ui/ui.css`): traffic-free
      endless world at local grid pose, highway minimap profile,
      `.hd-race-sprint` labels/cells/finish/standings, leave restores
      traffic/title
- [x] V09-07 Lobby/join UI redesign (`src/ui/menus.ts`, `src/ui/ui.css`):
      numbered setup steps, QUICK RACE primary, room-code join card,
      CREATE ROOM divider; host track selector, ring laps row/highway
      distance row, guest-disabled controls, updated copy, results kicker;
      all QA selectors + mobile fit preserved
- [x] V09-08 QA: `qa:race` 119/119 (v0.9 raw protocol, highway 2-client
      browser flow, car-car collision browser flow, mobile highway-lobby
      fit); `qa:circuit` 34/34; `qa:roads` 113/113; `qa:solid` 79/79;
      `qa:aaa` 22/22; `qa:sprint` PASS; `qa:preview` 21/21; `qa:endless`
      19/19; `qa:damage` 48/48; `qa:mobile` 20/20; `qa:lanes` 27/27;
      `qa:smoke` PASS; `check`/`check:worker`/`test:worker` 2/2/build pass
- [x] V09-09 Later-plan update: v0.9 plan + STATE/TASKS/PLAN/RELEASES/
      ARCHITECTURE/CHANGELOG/QA/handoff; M6/M8/M7/M9/M10/M11 notes updated
- [x] V09-10 Release prep (`release: v0.9.0`): package/lock `0.9.0`,
      boot/title footer `V0.9 · AMALFI COAST` (+ `qa:circuit`
      expectation), CHANGELOG `[0.9.0] - 2026-12-30`, README, RELEASES,
      PLAN, ARCHITECTURE, STATE, QA, TASKS, handoff; full 17-suite serial
      local matrix on the release build green (0 console issues)
- [x] V09-11 Tag `v0.9.0` + deploy + live QA + post-release docs —
      annotated tag `v0.9.0` on `release: v0.9.0`; `npm run deploy`;
      live QA green; post-release docs record Worker version, bundle and
      live counts (`docs/QA.md` § Release verification — v0.9.0)

## Fatal crash slow-motion GAME OVER cue (`feat/crash-slowmo-wasted`, released in v0.9.0)

Plan: `docs/plans/crash-slowmo-wasted.md`; handoff:
`docs/handoffs/crash-slowmo-wasted.md`. Branch from `main` at `98f0e75`
(after v0.9 merge), merged to `main` at `c5f929e` (after `b09f569`) and
shipped in v0.9.0 (tag `v0.9.0`, 2026-12-30; `package.json` 0.9.0, title
footer `V0.9`).

- [x] CS-01 GAME OVER state machine (`src/main.ts`, `src/core/types.ts`):
      `Mode` adds `'wasted'`; fatal wreck captures summary/stats and
      starts 4.2 s real-time cue (0.2× sim, neutral controls, HUD/telemetry
      hidden, world map/pause closed); `finishWasted` hands off to Game
      Over with existing labels/restart; cleanup in `beginDrive`/
      `quitToTitle`/`exitMultiplayerWorld`; `SessionFlags.wasted` +
      `snapshot().wasted`; MP early return preserved
- [x] CS-02 Wreck camera (`src/main.ts`): captured exterior offset
      (cockpit/hood fallback), anchor follow, orbit + pull-back + rise,
      FOV ease 52, 0.5 s jitter, terrain clamp, reduced-motion static
      fallback, chase restore at handoff
- [x] CS-03 Crash logic & wreck slide (`src/vehicle/car.ts`): fatal hits
      fire `onCrash`/`onImpact` before `wreck()`; wrecked shells stay
      silent; `beginFatalSlowmo` / `setWreckBrakeScale` (1..12) /
      `stopWreckMotion`; resets on reset/restore/heal
- [x] CS-04 GAME OVER overlay + grade (`src/ui/menus.ts`, `src/ui/ui.css`,
      `src/style.css`): non-interactive `.hd-wasted` under `.hd-menu`
      (`[data-wasted-root]`, `data-view="wasted"`, `data-wasted=
      "title|cause|vehicle"`), letterbox/bars/vignette/title slam/cause/
      vehicle footer/blackout, canvas desaturation only while active,
      phone/landscape + reduced-motion variants, instant handoff clear
- [x] CS-05 Crash & GAME OVER audio (`src/audio/engine-audio.ts`): layered
      `crash()` (sub punch, thud, material crunch, metal ring, glass,
      debris, sparkle; kind/intensity/HP-scaled) + `wasted()` stinger;
      `gameOver()` kept but not called at handoff
- [x] CS-06 QA: `qa:damage` 52/52 (4 new GAME OVER checks), `qa:circuit`
      35/35 (GAME OVER-first Time Trial wreck), `qa:race` 119/119;
      `qa:crash` 11/11, `qa:solid` 79/79, `qa:mobile` 20/20, `qa:pov`
      106/106, `qa:endless` 19/19, `qa:aaa` 22/22, `qa:lanes` 27/27,
      `qa:roads` PASS, `qa:sprint` PASS, `qa:preview` 21/21, `qa:smoke`
      PASS; `check`/`check:worker`/`test:worker` 2/2/build pass; 0 console
      issues
- [x] CS-07 Docs: plan + handoff, CHANGELOG, STATE, TASKS, QA,
      ARCHITECTURE, RELEASES
- [x] CS-08 Merge to `main` (`b09f569`, `c5f929e`), deploy (`c5f929e`
      live: `assets/index-DTMn_nWo.js` + `assets/index-Cf9uQLX4.css`) and
      live QA (9 suites green: `qa:aaa` 22/22, `qa:smoke` PASS, `qa:crash`
      11/11, `qa:circuit` 35/35, `qa:damage` 52/52, `qa:mobile` 20/20,
      `qa:endless` 19/19, `qa:sprint` PASS, `qa:preview` 21/21; live
      probe + real guardrail-collision fatal-crash probe confirmed the
      slow-motion cue). Not tagged/released.
- [x] CS-09 Title feedback (`c5f929e`): slow-motion card title changed
      from WASTED to `GAME OVER` after user feedback, internal `wasted`
      identifiers kept; desktop/phone/landscape sizing retuned and
      verified; live QA re-run green.
- [x] CS-10 v0.9.0 release prep, tag `v0.9.0` + post-release docs —
      shipped in the combined v0.9 + crash cue release build
      (`package.json` 0.9.0, footer `V0.9`; tag `v0.9.0`, deployed and
      live-QA green; see `docs/QA.md` § Release verification — v0.9.0).

## Future milestone — Surroundings Overhaul (approved 2026-12-27)

Plan: `docs/plans/surroundings-overhaul.md` (PLAN M6). Approved 2026-12-27
with decisions recorded in plan §7; Phase 1 may start on a feature branch.
v0.9 note: Endless environments key off canonical `s` in
`src/shared/endless-path.ts` (shared by solo Endless and the multiplayer
highway sprint); SO-05 ring sections use the redesigned 2,738.08 m /
1,369-sample ring outline.
Each code phase runs `npm run check`, `npm run check:worker`,
`npm run build`, the listed QA suites, then the full serial local QA matrix
before merge approval, and updates `docs/QA.md`, `docs/STATE.md`,
`docs/ARCHITECTURE.md`, `docs/TASKS.md` + a handoff doc.

- [x] SO-00 Phase 0 — approve roster, seeds/order, Free Roam region map,
      Ring sections and open questions in the plan (docs only) — approved
      2026-12-27 (desert/farmland split, seeded Endless deck, expanded
      town city core/skyline, Ring 4 sections, traffic mixes, solid
      scenery colliders, Phase 1 0–800 m → 280 m blend → city)
- [x] SO-01 Phase 1 — Endless single transition `temperate` → `city`:
      `src/shared/environments.ts` pure contract + route sampler (0–800 m
      temperate, 280 m blend 800–1080 m, city after), runtime palette/fog/
      shoulder-terrain blending, deterministic procedural city buildings
      with geometry-matched colliders behind the corridor, minimap region
      tint, additive `__HD__.environments` debug/snapshot, `qa:surroundings`
      pure sampler invariants + browser probes. No road-shape, worker,
      protocol or race-rule changes. QA: `qa:surroundings`, `qa:endless`,
      `qa:roads`, `qa:solid`, `qa:lanes`, `qa:visual`, `qa:mobile`,
      `qa:aaa`; full matrix
- [x] SO-02 Phase 2 — Endless full roster (suburbs, forest, mountains,
      coast, desert/farmland) + seeded sensible-deck ordering, all pair
      blends, environment-specific traffic mixes (§2.7), low-quality
      caps. Implemented on `feat/surroundings-so02`: `ENDLESS_FULL_TRACK`
      (`endless-full-v1`, 2,048 cycles × 8 adjacency-valid blocks of
      1.2–2.4 km, 280 m blends, SO-01 opening pinned), per-row terrain
      palette, instanced env props (houses/cacti/palms) with OBB/circle
      colliders, per-env tree/bush scatter + `0.55×` low-quality caps,
      deterministic traffic body/paint mixes (counts/lanes/speeds/AI/
      collisions unchanged), palette minimap tint, `trafficMix` debug
      field. QA: `qa:surroundings` 35/35 (25 pure + 10 browser),
      `qa:endless`, `qa:handling`, `qa:damage`, `qa:pov`, full matrix,
      `qa:race`. Handoff `docs/handoffs/surroundings-so02.md`
- [ ] SO-03 Phase 3 — Free Roam island 2D region field (town =
      expanded city core/skyline + suburbs, mountain loop = mountains,
      valley = forest, shore = coast, interior = farmland; desert corner
      per approval), region terrain/prop/minimap layers, traffic mixes,
      colliders, preserved roads/landmarks. QA: `qa:surroundings`, `qa`,
      `qa:aaa`, `qa:roads`, `qa:solid`, `qa:lanes`, `qa:damage`,
      `qa:visual`, `qa:mobile`, `qa:pov`, full matrix
- [ ] SO-04 Phase 4 — Horizon Sprint route environments (4–5 across 10
      gates, blends between gates), gate/beacon visibility guards,
      minimap tint. QA: `qa:surroundings`, `qa:sprint`, `qa:roads`,
      `qa:solid`, `qa:lanes`, `qa:visual`, `qa:mobile`, `qa:aaa`, full
      matrix
- [ ] SO-05 Phase 5 — Horizon Ring (Time Trial + MP) closed-loop sections
      outside barriers + circuit minimap tint, client parity. QA:
      `qa:surroundings`, `qa:circuit`, `qa:race`, `qa:visual`,
      `qa:mobile`, `qa:solid`, `qa:damage`, `qa:pov`, full matrix
- [ ] SO-06 Phase 6 — polish, phone tuning, LOD/density caps, day/night
      sweep, docs, handoff, release prep per `docs/RELEASES.md` (full
      matrix + live QA after approved deploy)

## Future milestone — HUD and UI/UX Overhaul (direction approved; mockups pending sign-off)

Plan: `docs/plans/hud-ui-overhaul.md` (PLAN M7; includes the screen-by-screen
audit, approved direction "Pit Board" — flat paper menus + opaque dark
timing-board HUD — layout sketches, rendered mockups in
`docs/plans/mockups/` and phases 0–7). Land W22 first so the results/rematch
overlay is in the Phase 4 baseline.
Preserve all QA selectors/aria/data attributes. Each phase runs
`npm run check`, `npm run check:worker`, `npm run build`, listed QA suites,
then the full serial local QA matrix before merge approval.

- [ ] UIX-00 Phase 0 — approve design direction, token set, layout
      sketches, phase order and open questions (docs only). Decisions
      recorded 2026-12-27 ("Pit Board" direction chosen, pause mode
      switching removed, HUD scale/high-contrast/reduced-motion/FPS
      approved); rendered mockups in `docs/plans/mockups/` produced —
      awaiting mockup sign-off before Phase 1
- [ ] UIX-01 Phase 1 — foundation: token layer, shared primitives
      (button/icon button/segmented/slider/switch/modal/scrim/focus ring/
      safe-area frame), Settings redesign (groups/tabs + mobile sheet),
      new Display & Accessibility options (HUD scale, high contrast,
      reduced motion, FPS toggle) + save migration, remove pinch-zoom
      block, fix settings overflow. QA: `qa`, `qa:mobile`, `qa:pov`,
      `qa:visual`, `qa:garage`
- [ ] UIX-02 Phase 2 — core in-game HUD: mode-aware shell, unified
      instrument cluster (speed/gear/boost + health strip), canvas HUD
      scale, scrims, remove permanent cheat-sheet + default FPS, critical
      damage banner/non-colour cues, driver-view layout, touch HUD grid +
      always-visible minimap, Sprint/Ring overlap fixes, toast slot. QA:
      `qa`, `qa:damage`, `qa:endless`, `qa:mobile`, `qa:aaa`, `qa:visual`,
      `qa:pov`, `qa:roads`, `qa:ui` (new)
- [ ] UIX-03 Phase 3 — menus: Title hierarchy + 1280×720/phone fit, Pause
      IA (session summary, mode switching removed from Pause — modes only
      on Title, 48 px rows), Game Over result sheet, Garage layout/stat
      bars/paint names/44 px swatches/equipped state. QA: `qa`, `qa:garage`,
      `qa:damage`, `qa:aaa`, `qa:visual`, `qa:mobile`, `qa:pov`
- [ ] UIX-04 Phase 4 — mode HUDs + finish cards + multiplayer: Sprint
      panel + finish ResultCard actions, Time Trial/Ring race panel +
      finish, Endless extras, Multiplayer setup redesign, leave confirm,
      W22 results/rematch/respawn overlay on shared components. QA:
      `qa:sprint`, `qa:circuit`, `qa:endless`, `qa:race`, `qa:damage`,
      `qa:mobile`, `qa:visual`, `qa:aaa`
- [ ] UIX-05 Phase 5 — minimap system (adaptive contrast, markers,
      Surroundings region tint when available) + notification/toast
      priority system + input-aware hints. QA: `qa:roads`, `qa:sprint`,
      `qa:circuit`, `qa`, `qa:visual`, `qa:mobile`, `qa:aaa`
- [ ] UIX-06 Phase 6 — touch controls + responsive polish (aux row
      ≥ 48 px, safe areas, landscape menus, target sweep). QA:
      `qa:mobile`, `qa:garage`, `qa:sprint`, `qa:circuit`, `qa:pov`,
      `qa:race`, `qa:visual`, `qa:ui`
- [ ] UIX-07 Phase 7 — accessibility + final polish: end-to-end HUD scale/
      high contrast/reduced motion, screen-reader live regions + canvas
      labels, focus traps/restoration, gamepad menu navigation, contrast
      audit, day/night visual sweep, docs/handoff/release prep. QA: full
      serial matrix (`qa:*` incl. `qa:race`) + live QA after approved
      deploy

## Future milestone — Road Character and Air-Time (planned 2026-12-27, planning only)

Plan: `docs/plans/airtime-roads.md` (PLAN M8). Vertical road character only:
roads in Surroundings Overhaul (M6) stay frozen; this milestone owns
elevation. Horizon Ring (TT + multiplayer) stays flat — no `worker/*`,
`src/net/*`, `src/shared/race-rules.ts` or protocol changes.
v0.9 note: the Endless Highway multiplayer sprint (3/5 km, shared
`src/shared/endless-path.ts`) must also stay flat — gate vertical Endless
features off in multiplayer (or version the shared path) without touching
the protocol. Each code
phase runs `npm run check`, `npm run check:worker`, `npm run build`,
`qa:airtime` + listed suites, then the full serial local QA matrix before
merge approval, and updates docs + handoff. New `qa:airtime` suite (pure
contract + browser probes); one-time flat-road probe re-baselines are
documented in the same phase. Recommended order after v0.8.0:
PF-00 baseline → RC-01…RC-03 → SO-01 (M6 Phase 1).

- [ ] RC-00 Phase 0 — approve plan, feature vocabulary/limits, catalog
      counts (Free Roam 4 jump-grade + ~9 character features; Endless
      seeded deck; Sprint inherits highway; Ring flat), landing/damage/cue
      rules (docs only)
- [x] RC-01 Phase 1 — shared feature contract (`src/shared/road-character.ts`
      + catalog/deck data skeleton) and car vertical state machine
      (`grounded→launchPending→airborne→landing→grounded` hysteresis,
      single landing event, airTime/airDistance telemetry, landing scrape
      ≤ 3.5%, hard-landing chip damage only > 14.5 m/s vertical capped at
      3% maxHP / 4 HP and floored at 15% maxHP, boost drain gated on
      grounded, body heave/jolt, snapshot/`airtimeDebug()` hooks);
      `qa:airtime` contract + synthetic-profile physics probe; **no
      authored features in the world yet**. QA: `qa:airtime`, `qa:handling`,
      `qa:crash`, `qa:pov`, `qa:damage`, `qa:perf` (when available), full
      matrix
- [x] RC-02 Phase 2 — Free Roam vertical features: authored catalog
      (highway ×2 tabletop + crest + dip + whoops + roller; connector-origin
      tabletop + dip/roller; mountain crest/tabletop + crests + whoops;
      valley whoops/roller/dip; town calm), feature lift applied after grade
      limiting with junction heights pinned, raised embankments/skirts,
      rails following lift, painted chevron decals + roadside jump signs
      (merged, non-solid), `roadCharacterDebug`, QA probes on all 4
      jump-grade features. QA: `qa:airtime`, `qa:roads`, `qa:solid`,
      `qa:handling`, `qa:crash`, `qa:pov`, `qa:damage`, `qa:visual`,
      `qa:aaa`, `qa:mobile`, `qa:perf`; full matrix
- [x] RC-03 Phase 3 — Endless Highway deterministic feature deck:
      seeded v2 deck (hash `b8bd7faadfba3244`) with gentle intro roller
      (~420 m), Slot A jump-grade + optional Slot B per 1,600 m cycle from
      1,540 m, curvature fallback chain, bridge clearance; pure
      `endlessFeatureLift/Grade` applied beside `bridgeLift` across
      ribbon/shoulder/rail/terrain/collider/traffic with embankment fill,
      merged chevrons + instanced jump signs (non-solid), shared vertical
      span rule for airborne-over-traffic collisions, solo/MP gate (MP
      highway sprint stays flat), `getState()`/debug deck hooks and
      save/reload determinism. QA: `qa:airtime` 69/69, `qa:endless` 21/21,
      `qa:surroundings`, `qa:roads`, `qa:solid`, `qa:lanes`, `qa:crash`,
      `qa:visual`, `qa:mobile`, `qa:aaa`, full matrix incl. `qa:race`
- [x] RC-04 Phase 4 — Horizon Sprint inheritance + feedback/polish: Sprint
      gates at `SPRINT_FIRST_GATE_AHEAD = 425` + `i·L/10` clear every highway
      launch/landing envelope by ≥ 45 m (nearest measured clearance 65 m,
      both tabletops fully between gates); catalog hash `9a83af52caf3e44c`
      and Endless deck hash `b8bd7faadfba3244` unchanged. Best-time key
      `horizon-drive.sprint.highway-sprint-v2` (old v1 left untouched and
      ignored). Air-time toast `AIR 1.42 S · 79 M` (≥ 0.35 s, one DOM update
      per counted landing), eased airborne FOV widen 0→+4° after 0.5 s
      (disabled under reduced motion), quiet airborne wind swell + scaled
      landing thump on existing nodes (silent when muted/volume 0), additive
      debug fields. Done + verified: pure `qa:airtime` 30/30; browser
      `qa:airtime` **76/76**, `qa:sprint` PASS, `qa:audio` 39/39, full serial
      matrix green (0 console issues, `qa:race` **134/134**; handoff
      `docs/handoffs/road-character-rc04.md`)
- [ ] RC-05 Phase 5 — perf/visual sweep (day/night, M6 fog compatibility if
      present), catalog/constants freeze + hash, docs/QA/ARCHITECTURE/STATE
      updates, handoff, release prep per `docs/RELEASES.md`. QA: full serial
      matrix incl. `qa:airtime`, `qa:perf`, `qa:race`; live QA after approved
      deploy

## Future milestone — Mobile Touch Controls and Maps (planned 2026-12-27, planning only)

Plan: `docs/plans/mobile-controls-and-maps.md` (PLAN M9). Lands inside the
M7/UIX phases (mapping in plan §8): MB-01 with UIX-01/02, MB-02 with
UIX-02/03, MB-03 with UIX-05, MB-04 with UIX-06, MB-05 with UIX-07.
Preserve every QA selector/hook (`data-touch`, `data-tap`, `.hd-touch*`,
`.hd-bl`, `.hd-map-canvas`, `.hd-map-mode`, `MapDebug`, snapshot fields);
additive hooks only (`data-touch-hand`, `__HD__.touchLayout()`, snapshot
`touchHand`/`touchMapVisible`/`mapExpanded`, settings `touchHand`/
`touchControls`). No input-mapping or physics change. New `qa:ui` suite +
`qa:mobile` updates; screenshots per viewport/hand/mode.

- [ ] MB-00 Phase 0 — approve plan (docs only): right-handed default
      (steer bottom-left, pedals+aux bottom-right, camera/pause top-right,
      clock top-left, compact map top-left under clock, tower top-right),
      left-handed mirror setting, size floors, always-on compact map + Map
      Sheet, pinch zoom in menus/sheet only, settings additions
- [ ] MB-01 Phase 1 — layout tokens + hand setting + always-on compact map
      (lands with UIX-01/02): `--hd-safe-*` and touch tokens; zone DOM with
      `data-hand`, slide-steer on the steering cluster, release-all on
      pointercancel/blur/visibilitychange/orientationchange; flat Pit Board
      touch CSS (zero `backdrop-filter`/blur/gradients); utility pair
      top-right; compact map tile (≥ 88 px) always visible on touch with
      shared cached-raster painter (DPR ≤ 2, 80 ms throttle, movement
      threshold, 0 draws hidden); remove viewport zoom block;
      `__HD__.touchLayout()`; `qa:mobile` updates + `qa:ui` skeleton, `pan`
      safe-area simulation. QA: `qa:mobile`, `qa:ui`, `qa:roads`, `qa:pov`,
      `qa`, `qa:visual`, `qa:aaa`, `qa:perf`; full matrix
- [ ] MB-02 Phase 2 — full HUD grid + mode panels on touch (with UIX-02/03):
      ModeStrip (portrait full-width row / landscape centre), tower under
      utility, toast/alert reserved slot, HUD scale S/M/L on touch, notch
      simulation, portrait/landscape/tablet tokens, complete overlap matrix
      over 6 viewports × 2 hands × Free Roam/Endless/Sprint/Ring TT/MP.
      QA: `qa:ui`, `qa:mobile`, `qa:damage`, `qa:endless`, `qa:sprint`,
      `qa:circuit`, `qa:race`, `qa:visual`, `qa:pov`, `qa:perf`; full matrix
- [ ] MB-03 Phase 3 — Map Sheet + mode map layers (with UIX-05): tap tile
      (or Pause → Map) opens sheet with pan/pinch/+/−/recenter/close 48×48/
      legend/scale/north; single-player pauses; MP race tile
      `aria-disabled` (never pauses a live race); Free Roam crop, Endless
      ribbon, Sprint gate ticks, Ring sectors/start, MP rivals; M6 region
      tint hook; cached raster reuse + draw counters; focus restore. QA:
      `qa:ui`, `qa:mobile`, `qa:roads`, `qa:sprint`, `qa:circuit`,
      `qa:endless`, `qa:race`, `qa:visual`, `qa:perf`; full matrix
- [ ] MB-04 Phase 4 — touch feel & device polish (with UIX-06): hit padding,
      slide-steer tuning, haptics, `visualViewport`/URL-bar handling,
      hybrid tablet `touchControls` toggle, tablet sizes, landscape/short
      viewport polish, physical iOS Safari + Android Chrome checklist in
      handoff. QA: `qa:mobile`, `qa:ui`, `qa:pov`, `qa:garage`, `qa:race`,
      `qa:sprint`, `qa:circuit`, `qa:visual`, `qa:perf`; full matrix
- [ ] MB-05 Phase 5 — accessibility + final polish + release prep (with
      UIX-07): keyboard/gamepad map activation + live text for next
      gate/sector, contrast/high-contrast on touch, reduced motion removes
      press scale/animations, final screenshots, docs/handoff/release
      prep per `docs/RELEASES.md`. QA: full serial matrix incl. `qa:ui`,
      `qa:mobile`, `qa:perf`, `qa:race`; live QA after approved deploy

## Future milestone — Performance Optimization (planned 2026-12-27, planning only)

Plan: `docs/plans/performance-optimization.md` (PLAN M10). Measure first:
`qa:perf` + `scripts/perf-budgets.mjs` land before optimisation code and
become a required gate in every later M6/M7/M8/M9 phase and the release
checklist. Gameplay, handling, physics, race rules, saves, world layout and
high-tier visual identity unchanged; budgets in plan §2.2 (desktop high
≤ 400 calls / ≤ 2.2M tris / p95 ≤ 20 ms; phone auto ≤ 180 calls / ≤ 1.2M
tris / ≥ 45 fps at 4× CPU throttle; JS gzip ≤ 330 KB, CSS gzip ≤ 16 KB,
GLBs ≤ 5.6 MB, `backdrop-filter` count 0). Each phase: feature branch,
`check`, `check:worker`, `build`, `qa:perf` + listed suites, full serial
matrix, before/after tables in handoff.

- [ ] PF-00 Phase 0 — baseline, harness & budgets (measurement only):
      `scripts/qa-perf.mjs` + `scripts/perf-budgets.mjs` + `npm run qa:perf`;
      scenarios (title/boot, Free Roam day, Endless ≥ 2 chunks + bridge with
      traffic, Sprint, Ring TT, Garage, overlays, Map Sheet), desktop
      1440×900 + 1920×1080 high/low, phone 390×844 DPR 2 `hasTouch` with 4×
      CDP CPU throttle + unthrottled; metrics fps/p50/p95/p99, slow-frame
      counts, draw calls/tris/renderScale, `getRenderInfo()`, long tasks,
      heap, chunk slice ms, HUD/map/gauge draw counters, boot timings,
      dist gzip/raw sizes + GLB sizes; `__HD__.perfDebug()` + additive
      snapshot counters; baseline table in `docs/QA.md`, budgets frozen.
      QA: `qa:perf` (baseline green, two runs within ±3%), `qa` smoke; full
      matrix not needed beyond no-regression confirmation
- [ ] PF-01 Phase 1 — render pipeline & quality tiers: speed/vignette pass
      skipped at zero strength, half-res bloom on high (tuned to match
      look) and off on standard/mobile, adaptive resolution with hysteresis
      and recovery (`1 → 0.85 → 0.75`, floor 0.6 mobile / 0.75 desktop high),
      per-tier DPR caps, shadow size/cadence/caster pruning, composer
      anti-aliasing review, fog/far caps on mobile, `high`/`standard`/
      `mobile` tier table + Auto detection + `?quality=`/`?tier=` override
      preserving `low`/`high` snapshot compatibility. QA: `qa:perf`,
      `qa:visual`, `qa:garage`, `qa:circuit`, `qa:pov`, `qa:aaa`,
      `qa:mobile`, `qa:ui` (when present); full matrix
- [ ] PF-02 Phase 2 — scene draw calls, triangles, materials: traffic fleet
      LOD/instancing, static prop/scenery merge + `InstancedMesh`, road/
      terrain/skirt merges, distance/frustum culling, shadow caster caps,
      material/program consolidation (shared caches, PMREM reuse/dispose),
      wildlife/FX pools; keep output deterministic and visuals/colliders
      identical. QA: `qa:perf`, `qa:endless`, `qa:roads`, `qa:solid`,
      `qa:lanes`, `qa:circuit`, `qa:garage`, `qa:visual`, `qa:aaa`,
      `qa:mobile`; full matrix
- [ ] PF-03 Phase 3 — HUD, DOM & CSS (align with UIX-01/02 + M9): remove
      all `backdrop-filter`/blur (count 0, flat Pit Board surfaces), gate
      DOM writes on value change, cache strings/classes, gauge/map caches
      + cadence budgets (map ≤ 25/s desktop, ≤ 12.5/s mobile, 0 hidden;
      gauge ≤ 30/s / 20/s), pool toast nodes, CSS trim to tokens (≤ 100 KB
      raw / ≤ 16 KB gzip target), instrumentation counters. QA: `qa:perf`,
      `qa:mobile`, `qa:ui`, `qa:visual`, `qa:roads`, `qa:pov`, `qa:damage`,
      `qa:sprint`, `qa:race`, `qa:aaa`; full matrix
- [ ] PF-04 Phase 4 — streaming, CPU & GC: heap/allocation audit in Free
      Roam/Endless/Ring, convert hot-path allocations to scratch/typed
      arrays, particle/FX pools, chunk build phase measurement/caching,
      tiered slice budgets (2.5 / 2.0 / 1.5 ms), never start a second phase
      in an over-budget frame, deferred init, bounded caches + disposal on
      mode transitions, worker offload only if measured need remains (pure
      deterministic typed-array output + main-thread fallback). QA:
      `qa:perf`, `qa:endless`, `qa:roads`, `qa:solid`, `qa:lanes`,
      `qa:handling`, `qa:crash`, `qa:circuit`; full matrix
- [ ] PF-05 Phase 5 — phone tier & device pass: validate Auto mobile tier
      under CPU throttle + reference phone, orientation/resize stability,
      thermal/battery 10-minute sanity pass, Settings → Graphics
      `Auto/High/Low` row wired with M7, manual device checklist in
      handoff. QA: `qa:perf`, `qa:mobile`, `qa:ui`, `qa:garage`,
      `qa:circuit`, `qa:race`, `qa:sprint`, `qa:endless`, `qa:visual`;
      full matrix
- [ ] PF-06 Phase 6 — boot, bundle, assets + guardrail rollout: JS bundle
      audit/tree-shake/dead code, boot ordering (title interactive before
      full world/model warm-up, active vehicle ≤ 1.5 MB preload, idle-warm
      showroom/other models, audio graph on first gesture), GLB diet in
      Blender tooling (weld/drop interiors/compress within 5.6 MB, no new
      runtime deps; after fleet realism is merged), final CSS trim, freeze
      budgets in `scripts/perf-budgets.mjs`, add `qa:perf` to every phase
      and release checklist, docs/handoff/release prep per
      `docs/RELEASES.md`. QA: full serial matrix incl. `qa:perf`,
      `qa:race`, `qa:ui`; live QA after approved deploy

## Future milestone — Rendering & Visuals Overhaul (planned 2026-12-27, planning only)

Plan: `docs/plans/rendering-visuals-overhaul.md` (PLAN M11). Visual only:
make Horizon Drive richer, more grounded and more cinematic at speed and at
night — procedural instancing, procedural PBR textures, emissive bloom,
volumetric light, colour grading — without changing handling, physics, race
rules, saves, world layout, colliders, lanes or gameplay. No new npm
dependencies, no runtime network assets (textures/LUTs/displays generated
deterministically in code); every existing QA selector/hook and `__HD__`
snapshot field preserved (additive only). M10 tiers are authoritative:
`standard`/`mobile` stay direct-render with no bloom/volumetric/grade
passes; `high` keeps the composer with bloom half-res, zero-strength speed
pass skipped, at most +1 pass (volumetric scatter) and colour grade merged
into the output pass. Speed FX fix (depth-aware background motion blur +
reworked wind streaks) is preserved as the baseline. `qa:perf` and
`qa:render` + `scripts/render-budgets.mjs` gate every phase. Each phase:
feature branch from the latest approved base, `check`, `check:worker`,
`build`, listed suites + full serial matrix, handoff with before/after
tables; no merge/deploy without explicit approval.

- [ ] RV-00 Phase 0 — baseline, contracts & QA skeleton: rebase on merged
      speed FX + PF-00/PF-01; record baseline screenshots, tier pass matrix
      and texture/program/call numbers in `docs/QA.md`; freeze composer
      pass order + depth contract; add `scripts/qa-render.mjs` +
      `scripts/render-budgets.mjs` + `npm run qa:render` skeleton;
      `src/render/` scaffolds and additive `__HD__.renderDebug()`; no
      visual change. QA: `qa:render`, `qa:perf`, `qa:visual`, `qa` smoke
- [ ] RV-01 Phase 1 — procedural instancing (`src/render/instancing.ts`):
      descriptor/layer registry for deterministic per-cell families
      (foliage/trees/bushes, rocks, rails/delineators, street lamps, signs,
      city/farm/coast/desert props), pooled chunk rebuilds on M6 swaps,
      per-instance variation via `instanceMatrix`/`instanceColor` (scale,
      yaw, tint), tier density/LOD rules (near solid identical on every
      tier), debug layer/instance counters; consumes PF-02 output instead of
      duplicating batching. QA: `qa:render`, `qa:perf`, `qa:solid`,
      `qa:surroundings`, `qa:endless`, `qa:roads`, `qa:lanes`, `qa:visual`,
      `qa:mobile`, `qa:aaa`; full matrix
- [ ] RV-02 Phase 2 — procedural PBR textures
      (`src/render/procedural-textures.ts`, `src/render/material-library.ts`):
      seeded tileable albedo + tangent-space normal + packed ORM sets for
      asphalt/concrete/gravel/dirt/grass/soil/rock/sand/farmland/
      painted-metal/brushed-metal/brick/stucco/roof/wood; tier sizes and
      anisotropy caps (high ≤ 1024² hero / 512² default / aniso ≤ 8;
      standard 512² / ≤ 4; mobile 256² / ≤ 2); shared material cache keyed
      by surface/tint/palette with disposal; apply to roads, terrain,
      props/buildings, rails/street furniture and M6/M8 surface families;
      keep existing sign/billboard/clock/plaza/water-tower/flag canvas
      textures and GLB vehicle materials. QA: `qa:render`, `qa:perf`,
      `qa:visual`, `qa:garage`, `qa:pov`, `qa:endless`, `qa:roads`,
      `qa:surroundings`, `qa:mobile`, `qa:aaa`; full matrix
- [ ] RV-03 Phase 3 — emissive bloom (`src/render/emissive.ts`): emissive
      registry/profiles (headlights, brake, reverse, boost, traffic lamps,
      street lamp heads, night windows/neon, Sprint beacon) with day/night/
      boost levels and HDR clamps; schedule existing half-res
      `UnrealBloomPass` by time-of-day/night factor + M6 environment
      weights with hysteresis and smooth blends; tune Sprint beacon night
      hotspot (no blowout within ~50 m); bloom off on standard/mobile;
      debug params/night factor/clamped count. QA: `qa:render`, `qa:perf`,
      `qa:visual`, `qa:sprint`, `qa:circuit`, `qa:garage`, `qa:pov`,
      `qa:mobile`; full matrix
- [ ] RV-04 Phase 4 — volumetric light (`src/render/volumetric.ts` +
      high-tier composer wiring): shared depth contract from RV-00 (no
      extra scene render); additive half-res ≤ 12-tap sun/fog screen-space
      scatter with sky/depth masking, sun height/fog/view-alignment weights
      and zero-fade when inactive; bounded pool of additive soft beam meshes
      for headlight cones at night/fog and selected near street lamps (no
      new real lights); reduced-motion aware; disabled on standard/mobile;
      preserve speed FX pass order/shots. QA: `qa:render`, `qa:perf`,
      `qa:visual`, `qa:pov`, `qa:endless`, `qa:sprint`, `qa:circuit`,
      `qa:mobile`, `qa:race` (smoke); full matrix
- [ ] RV-05 Phase 5 — colour grading (`src/render/color-grade.ts`,
      `src/render/presets.ts`, `OutputGradePass`): bounded presets per M6
      environment + time-of-day bucket (+ optional mode modifier) with a
      neutral preset matching current output; cached LUT textures baked once;
      shader blends active environment weights/day-night buckets (no CPU
      per-frame rebuild); merges ACES tone mapping + sRGB conversion + LUT
      into one `OutputGradePass` replacing `OutputPass` (pass count
      unchanged); static grain only, reduced-motion aware; DOM HUD outside
      WebGL; standard/mobile stock ACES + palette; debug preset/weights/LUT
      size/exposure. QA: `qa:render`, `qa:perf`, `qa:visual`, `qa:pov`,
      `qa:garage`, `qa:circuit`, `qa:endless`, `qa:mobile`, `qa:race`
      (smoke); full matrix
- [ ] RV-06 Phase 6 — integration, tuning & rollout: tune cross-effects
      (grade + bloom + volumetric + PBR at day/dusk/night across M6
      environments, modes and tiers); desktop/phone perf pass; freeze
      `scripts/render-budgets.mjs` aligned with `perf-budgets.mjs`; visual
      review checklist (all modes/tiers, reduced-motion, phone thermal);
      docs (`QA.md`, `ARCHITECTURE.md`, `STATE.md`, `TASKS.md`, handoffs)
      and release prep per `docs/RELEASES.md`; add `qa:render`/`qa:perf` to
      every later phase/release gate. QA: full serial local matrix incl.
      `qa:render`, `qa:perf`, `qa:race`, `qa:visual`; live QA after
      approved deploy

## Multiplayer, UI, map & logic polish — `integrate/mp-ui-map-polish` (2026-12-31, merged + deployed)

Integrated branch from `main` @ `e88524d` (v0.9.0 released). Handoff
`docs/handoffs/mp-ui-map-polish.md`; QA table in `docs/QA.md`
§ Release verification — `integrate/mp-ui-map-polish`.

- [x] MP-01 results-phase host migration: recompute `resultsHost` on lobby
      updates during `finished`; promoted host can return the room to lobby
      for a rematch (`aaf82b7`)
- [x] MP-02 rematch feedback: REMATCH checks `sendReturnLobby()` success and
      shows immediate notices for reconnecting / non-host / rejected
      requests; server `not_host` / `bad_phase` messages surfaced
- [x] MP-03 DID NOT FINISH overlay for locally abandoned racers; driver name
      locked while connecting/connected
- [x] MAP-01 world map freezes sim/stats/GPS/autosave while open; Pause →
      Map action (`data-action="map"`), M works while paused (`9443a5d`)
- [x] MAP-02 responsive map canvas scale, square map box + pointer mapping,
      pinch/double-tap zoom, multi-pointer tracking, HiDPI hold-B peek,
      destination pin, 44 px map controls, phone layout
- [x] MAP-03 MP rivals on Ring/Highway minimaps, player arrow on Endless
      map; off-road direct routes marked, stale selection cleared, spline
      fast-travel heading
- [x] UI-01 touch Sprint finish card (tap RACE AGAIN / MENU, stays until
      chosen), landscape minimap column clears race panel, aux buttons ≥44 px
      (`850e8f0`)
- [x] UI-02 drive hotkeys ignored while typing / behind dialogs; SPEED UNITS
      control (KM/H / MPH) persisted (`616825d`) and applied live + garage/MP/
      Game Over conversions (`U` syncs); garage mid-run note; room-code copy
      failure notice; viewport/legend/aria fixes
- [x] UI-03 broadcast restyle of inner views (pause, leave, settings, garage,
      multiplayer setup/lobby, results, Game Over, GAME OVER cue), in-race HUD/
      MP overlays, sprint panels, world map, boot screen and touch controls —
      flat slate plates, 1 px hairlines, flat `#ef4444` primary, red kickers,
      no orange gradients/glows or backdrop blur; skin-only overrides in
      `src/ui/broadcast.css` + `src/game/sprint.css` + `src/style.css`
      (`5d1d2f6`); computed-style checks 47/47 + screenshots desktop/phone/
      landscape
- [x] DMG-01 solo balance: `SOLO_IMPACT_SCALE = 0.55` in `car.ts` (solo
      impacts + rough landings; MP host keeps raw server figure); solo passive
      leak/wear drain removed (`475ed02`); shared `damage-rules.ts` and MP
      damage untouched; `qa:damage` updated to 54 checks (solo brackets,
      4-hit survival, zero passive drain)
- [x] QA-01 `check`, `check:worker`, `test:worker` 2/2, `build`; 16-suite
      browser matrix green (0 console issues); `qa:race` 119/119 on idle host
- [x] MERGE — fast-forward `main` `e88524d..232868e`, pushed; `npm run
      deploy` exit 0 (Worker `ee5e003c-b943-4da6-938b-7d75afc79d43`, bundle
      `assets/index-DALyHb_k.js` + `assets/index-BmC11Y7k.css`); live QA 9
      suites green (aaa 22/22, smoke, damage 54/54, mobile 20/20, crash
      11/11, sprint, garage 20/20, circuit 35/35, preview 21/21)
- [x] AUDIO-01 audio rework on `integrate/audio-v2` (merged from
      `feat/audio-rework` onto `main` `8c9564f`; merged to `main` in
      `ccbe0d8`, verified on the combined build and deployed 2026-12-31 —
      see § Procedural audio rework below)
- [ ] PERF-00 PF-00 gate on quiet host (`feat/perf-pf00`, uncommitted docs)

## Player-car glitch fix — `fix/player-car-glitch` (2026-12-31, merged to `main` in `12543dc` / `ccbe0d8`, deployed)

- [x] GLITCH-01 root-cause empirically: `Engine.start()` used
      `performance.now()` at rAF callback time instead of the rAF `time`
      argument → engine dt jittered around the 120 Hz step; fixed-step
      render interpolation rendered the player car/camera unevenly. Not
      network (local car client-predicted, 0 snaps, echo error 0.003–0.006 m)
- [x] GLITCH-02 `src/core/engine.ts`: `dt = clamp((time - last) / 1000, 0,
      0.05)`, `last = time`; first frame seeded with `performance.now()`
- [x] GLITCH-03 additive QA diagnostics: `renderPosition`/`renderYaw` on
      `Car.getPhysicsStats()` and `CarPhysicsSummary` (`__HD__.carPhysics()`)
- [x] GLITCH-04 `scripts/qa-race-browser.mjs` `runSmoothnessBrowser`: solo
      rAF cadence + render smoothness/exact pose/telemetry match; MP host on
      ordered degraded-link shim (70–160 ms latency/jitter, 12% state loss,
      600 ms burst) + normal peer; 0 snaps/jumps; clean console (`qa:race`
      119 → 125); existing >3 m echo-snap check untouched and passing
- [x] GLITCH-05 harness fix: highway browser check captures raw
      `hud.progressM` instead of 0.1 m-rounded value before comparing `> 3`
      (same assertion, no weakening); smoothness metric uses clamped
      simulated frame time so OS/GC hitches don't false-fail
- [x] QA-02 `check`, `check:worker`, `test:worker` 2/2, `build`
      (`assets/index-BO0btJPS.js` + `assets/index-BmC11Y7k.css`);
      `qa:race` **125/125** on idle host; smoothness standalone 8/8; 16-suite
      serial browser matrix green (0 console issues)
- [x] MERGE — fast-forwarded `main` to `12543dc`; audio merged in `ccbe0d8`
      on top (`main` combined build `assets/index-BbYg288j.js` +
      `index-BmC11Y7k.css`, `qa:race` 125/125 incl. smoothness, `qa:audio`
      35/35, `qa:smoke` / `qa:crash` / `qa:damage` green)
- [x] DEPLOY — `npm run deploy` from `ccbe0d8` / `3fcaf1b` exit 0; Worker
      `7d696ebf-5f0a-4149-9cc8-184d05af494a`; live 10/10 suites green
      (aaa 22/22, smoke, crash 11/11, sprint, garage 20/20, circuit 35/35,
      preview 21/21, mobile 20/20, damage 54/54, audio 35/35)
- [x] NET-01 follow-up — server pose-budget stall catch-up on
      `fix/net01-stall-catchup`, merged to `main` in `53ac968` and deployed
      2027-01-01 (see § Multiplayer delivery-stall catch-up (NET-01) below)

## Procedural audio rework (`feat/audio-rework` → `integrate/audio-v2`, merged to `main` in `ccbe0d8`, deployed 2026-12-31)

Handoff: `docs/handoffs/audio-rework.md`. Branch `feat/audio-rework`
(`f4c465a`, base `main` `2b03a29`) merged into `integrate/audio-v2`
(`fc8a52a`) from `main` `8c9564f` (includes mp/ui/map polish, broadcast
restyle and solo damage tuning); merged to `main` in `ccbe0d8`; deployed
2026-12-31 (Worker `7d696ebf-5f0a-4149-9cc8-184d05af494a`, bundle
`assets/index-BbYg288j.js` + `assets/index-BmC11Y7k.css`).

- [x] AR-01 Procedural engine rev/load model (`src/audio/engine-audio.ts`):
      three detuned harmonic voices + sub + combustion burble, four-pole
      exhaust lowpass, intake induction layer, overrun burble, real
      `telemetry.throttleInput` load with acceleration-proxy fallback,
      neutral free-rev, launch clutch slip, upshift fuel-cut dip + pop,
      downshift rev-match blip, coast unload dip, per-vehicle `specOf`
      profile, damage-stage rough running / misfires / critical klaxon /
      wrecked mute
- [x] AR-02 Procedural speed layers: wind buffeting + high-speed hiss,
      tyre roll + road-speed whine, surface layers (dirt/sand grit +
      rumble, muted grass, sand hiss, airborne drop-out), slip-driven
      skid, boost whoosh + swept whistle, lift-off turbo blow-off and pad;
      allocation-free updates
- [x] AR-03 Crash one-shot rework: layered transient / micro-crack / sub /
      body / thud / material crunch, material matrix (guardrail, median,
      boundary, pole, traffic, tree, rock/building, soft), debris rattle,
      sparkle, fatal extras, crash limiter + polyphony budget, pause
      world-bus fade, mute source suppression
- [x] AR-04 QA hooks (`AudioDebugPatch` / `AudioDebugState`, `debugStep`,
      `getDebugState`, `__HD__.audioDebug()`) + `scripts/qa-audio.mjs`
      (`qa:audio`, 35/35 on the branch build, 0 console errors/0 warnings)
- [x] AR-05 Integration on `integrate/audio-v2`: merge `feat/audio-rework`
      onto `main` `8c9564f`, add `qa:audio` script, `.gitignore` output
      dir, CHANGELOG `[Unreleased]`, QA/STATE/TASKS/handoff docs;
      `qa-audio.mjs` pre-master crash ceiling `CRASH_PREMASTER_CEILING = 1.1`
      (post-master `outputPeak < 0.95` still the no-clip proof)
- [x] QA-03 integration build: `check`, `check:worker`, `test:worker` 2/2,
      `build` (`assets/index-CJfy-SHV.js` + `assets/index-BmC11Y7k.css`);
      `qa:audio` **35/35** twice (0 console errors/warnings); `qa:race`
      **119/119** (idle host); 16-suite serial browser matrix all PASS
- [x] QA-04 combined main build (`ccbe0d8`): `check`, `check:worker`,
      `test:worker` 2/2, `build` (`assets/index-BbYg288j.js` +
      `assets/index-BmC11Y7k.css`); `qa:audio` **35/35**; `qa:race`
      **125/125**; `qa:smoke` PASS, `qa:crash` 11/11, `qa:damage` 54/54
- [x] MERGE — `integrate/audio-v2` merged to `main` in `ccbe0d8`
- [x] DEPLOY — `npm run deploy` from `ccbe0d8` / `3fcaf1b` exit 0; Worker
      `7d696ebf-5f0a-4149-9cc8-184d05af494a`; live `qa:audio` 35/35 + 10/10
      suites green, 0 console issues

## Multiplayer delivery-stall catch-up — NET-01 (`fix/net01-stall-catchup`, merged to `main` `53ac968`, deployed 2027-01-01)

Branch `fix/net01-stall-catchup` from `main` `0109740`, merged to `main`
in `53ac968` (fast-forward) and deployed 2027-01-01. Handoff:
`docs/handoffs/player-car-glitch.md` § NET-01 follow-up.

- [x] NET-01a Bounded stall credit (`src/shared/race-rules.ts`):
      `RACE_ARBITRATION.poseStallGapMs` 120, `poseStallMaxGapMs` 10000,
      `poseStallCreditTtlMs` 1500, `progressCatchUpStepMeters` 30;
      `PoseStallCredit` + `activePoseStallCredit`,
      `maxPoseStallCreditMeters`, `grantPoseStallCredit` (credits only the
      clipped part of the elapsed-time refill at the existing pose rate
      `maxPlausibleSpeedMs * 1.6`, capped at 10 s allowance — under half a
      lap for every vehicle — TTL refreshed only when credit is added),
      `poseStepAllowedWithCatchUp` (34 m per-message cap plus live
      credit), `spendPoseWallet` (bucket first, then credit)
- [x] NET-01b Sub-stepped catch-up progress (`advanceRacerProgressCatchUp`):
      unchanged `advanceRacerProgress` fast path for deltas ≤ 34 m; longer
      credit-backed steps walk the centreline in ≤ 30 m sub-steps so gates,
      laps and finish process in order, preserving events/lap times;
      `advanceRacerProgress` and solo > 34 m rejection untouched.
      `trackProgressAtInto`/`trackWithinCorridor`/`withinTrackCorridor`
      gained a trailing `scanMeters = 60` parameter (ring path unchanged)
- [x] NET-01c Worker wiring (`worker/race-room.ts`): `RoomPlayer` gains
      `poseStallCredit`/`lastStateAtMs`; reset on race start, respawn,
      reconnect resume and stored-room normalize; `handleState` refills,
      grants credit on arrival gap, widens the highway corridor scan only
      while credit is live, validates/spends the wallet; `advanceProgress`
      calls `advanceRacerProgressCatchUp` with a highway scan wide enough
      for the 10 s credit cap + one step + 60 m
- [x] NET-01d Raw QA (`scripts/qa-race-w22-raw.mjs`, +8 checks): 1.6 s burst
      of 48 held states accepted past 34 m cap, anchor keeps advancing;
      8.2 s silent gap then 861 m jump across sector gate 1 accepted with
      sub-stepped progress (lap 1); 300 m over-wallet jump rejected with
      pose/progress frozen and ack advancing, fresh state recovered;
      highway 121 m catch-up beyond default 60 m scan accepted; wallet unit
      (credit, bucket-first spend, TTL, cap); progress unit (rejection
      preserved, gates/lap/finish order)
- [x] NET-01e Verification: `check`, `check:worker`, `test:worker` 2/2,
      `build` (`assets/index-C5SovrK5.js` + `assets/index-BmC11Y7k.css`);
      `qa:race` **133/133** (0 console issues); `qa:smoke` PASS, `qa:sprint`
      PASS, `qa:circuit` 35/35 on the branch build; `mp-loss-probe`
      1600 ms hold at ~136 km/h now tracks (server seq 350/351/351, 0
      snaps) and a 3000 ms hold tracks too (seq 436/437, 0 snaps).
      Pre-existing 120 msgs/s rate limiter still closes a socket if an
      8.2 s continuous 20 Hz send is flushed as one 164-message burst
      (out of scope, documented in `docs/QA.md`)
- [x] NET-01f Merge + deploy — fast-forward to `main` `53ac968`, pushed;
      `npm run deploy` exit 0, Worker
      `f9f9e93a-6560-4f50-856d-bb1db2385f47`; live root serves
      `assets/index-C5SovrK5.js` + `assets/index-BmC11Y7k.css`; 10/10 live
      suites green, 0 console issues

## Road character RC-01…RC-03 + SO-01 — merged to `main` `3a71bea` and deployed 2027-01-01

- [x] RC-01 shared road-character contract + car vertical state machine —
      merged `main` `519532c` (+ docs `195459c`); handoff
      `docs/handoffs/road-character-rc01.md`
- [x] RC-02 Free Roam vertical features — catalog 17 features, hash
      `9a83af52caf3e44c`, town calm; merged `main` `23d71d7`;
      `qa:airtime` 60/60 (4 real-road jump-grade probes), `qa:race`
      133/133, full matrix green; handoff
      `docs/handoffs/road-character-rc02.md`
- [x] RC-03 Endless Highway deterministic deck — deck hash
      `b8bd7faadfba3244`, 0–15 km sweep 23 features / 10 jump-grade /
      max lift 3.00 m / max grade 0.137 / 0 fallbacks; merged `main`
      `3a71bea`; pure `qa:airtime` 29/29, browser `qa:airtime` 69/69,
      `qa:endless` 21/21, `qa:solid` 79/79, `qa:race` 134/134, full
      19-suite serial matrix green; handoff
      `docs/handoffs/road-character-rc03.md`
- [x] SO-01 environment phase 1 (`temperate` 0–800 m → 280 m blend →
      `city`) — merged `main` `ccebf7d`; `qa:surroundings` 16/16, full
      matrix green incl. `qa:race` 133/133 rerun; handoff
      `docs/handoffs/surroundings-so01.md`
- [x] DEPLOY — `npm run deploy` from `main` `3a71bea` exit 0; Worker
      `d4476394-3ee4-4836-8a13-2b236fcbd8fe`; live root serves
      `assets/index-B6JOFA7f.js` + `assets/index-BmC11Y7k.css`; 19/19 live
      suites green, 0 console issues (visual/mobile/sprint transient live
      link failures reran green); `qa:race` local-only 134/134
