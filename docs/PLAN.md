# Horizon Drive — Plan

An open-world 3D driving game that runs entirely in the browser. Procedural
world, arcade-sim car feel, day/night, traffic, drift scoring, and a save
system that always resumes where you left off.

## Vision

**Endless roads. Zero limits.** Drop into a sunset-lit open world, drive
anywhere, chase speed, drift the mountain loops. No install, no download,
60 fps, keyboard or gamepad.

## Pillars

1. **Feel first.** The car is the product. Weight transfer, grip, drift,
   boost. If it does not feel good at 30 seconds, nothing else matters.
2. **A world worth driving through.** Big terrain, roads that read clearly,
   landmarks, a living sky, traffic that moves.
3. **Cinematic presentation.** Warm sunset palette, bloom, fog, clean HUD,
   a title screen that sells the fantasy.
4. **Always resumable.** Autosave, versioned saves, a repo-level resume
   protocol so human or agent work can continue after any interruption.

## Scope (v0.1)

- Procedural 4 km × 4 km heightfield with grass/rock/sand/road surfaces.
- Closed road network: highway loop, mountain loop, town loop + connectors.
- Raycast-suspension car with gearbox, boost, drift, terrain and prop collisions.
- Chase / far / hood cameras.
- AI traffic on the road network.
- Day/night cycle, moving sun, stars, fog.
- HUD: speed, gear, RPM, boost, minimap, clock, drift score.
- Title, pause, settings menus. Settings persist.
- Procedural audio: engine, wind, tires, UI.
- Save/load with autosave; resume from title.
- Low/high quality toggle.

## Non-goals (v0.1)

- Multiplayer, car tuning, missions, mobile touch controls, licensed assets.
- Photoreal rendering. Target is stylized-premium, not asset-heavy.

## Milestones

| ID | Milestone | Acceptance |
|----|-----------|------------|
| M0 | Foundation | Repo builds, dev server runs, stubs wired end-to-end |
| M1 | Swarm modules | All modules implemented behind frozen contracts |
| M2 | Integration | `npm run build` passes, game playable start → drive → pause → resume |
| M3 | Polish | Lighting, HUD, menus, audio and camera feel cohesive |
| M4 | QA | No console errors, save round-trip verified, perf target met |
| M5 | Stretch | Photo mode, time-trial checkpoints, weather, radio |

### Future milestones (approved direction — planning only, no code yet)

| ID | Milestone | Plan | Acceptance (summary) |
|----|-----------|------|----------------------|
| v0.9.0 | **Multiplayer tracks, car-car collisions & join/lobby UI** (merged to `main` `98f0e75`, deployed with crash cue `c5f929e` 2026-12-30; tag/release prep pending approval) | [`docs/plans/v0.9-mp-tracks-collisions-ui.md`](plans/v0.9-mp-tracks-collisions-ui.md) | Redesigned 2,738.08 m Horizon Ring with continuous barriers; shared track catalogue/canonical Endless path; Endless Highway 3/5 km multiplayer sprint on the same lobby/race/results logic with sprint HUD; protocol v1 optional track/distance with host-only Worker coercion; physical remote-car colliders + `reportCarHit` symmetric car damage; redesigned setup/lobby UI (quick race, join card, track/laps/distance controls) keeping all QA selectors and phone fit; `qa:race` 119/119 |
| M6 | **Surroundings Overhaul** | [`docs/plans/surroundings-overhaul.md`](plans/surroundings-overhaul.md) | One shared deterministic environment system (current look → suburbs, dense city, forest, mountains, coast, desert, farmland) across every mode; gradual ground/prop/atmosphere blends with no pop-in; environment-specific traffic mixes (counts/lanes/speeds unchanged); roads, lanes, barriers, collisions, timers and records unchanged; matching colliders; minimaps match; streaming/phone budgets hold |
| M7 | **HUD and UI/UX Overhaul** | [`docs/plans/hud-ui-overhaul.md`](plans/hud-ui-overhaul.md) | Screen-by-screen audit done; "Pit Board" direction (flat paper menus + opaque dark timing-board HUD) and rendered mockups; one consistent design system, mode-aware HUD readable at speed day/night, clear damage/warning feedback, simple keyboard/gamepad/touch menu flow, phone layouts with safe areas, HUD scale/high-contrast/reduced-motion; delivered in small phases with QA scripts |
| M8 | **Road Character and Air-Time** | [`docs/plans/airtime-roads.md`](plans/airtime-roads.md) | Roads become vertically interesting — crests, dips, tabletop jumps, whoops and grade rhythm giving real geometry-driven air time — in Free Roam (4 jump-grade features + ~9 character features), Endless Highway (seeded deterministic feature deck, one jump-grade feature per 1,600 m bridge cycle from 1,520 m, first 900 m gentle) and Horizon Sprint (inherits highway features with gate/landing clearance + versioned record key). Horizontal layout, lanes, paint, junctions/landmarks and Ring/multiplayer (stays flat) unchanged; spring/damper physics gains a launch/landing state machine, landing scrub ≤ 3.5%, capped hard-landing chip damage only above 14.5 m/s vertical, air-time toast, camera landing kick; new `qa:airtime` suite; roads stay frozen inside M6 itself. Delivered as `RC-00…RC-05` |
| M9 | **Mobile Touch Controls and Maps** | [`docs/plans/mobile-controls-and-maps.md`](plans/mobile-controls-and-maps.md) | Proper touch-control placement: tokenised zone grid (steering bottom-left, pedals + aux row bottom-right, camera/pause top-right, clock top-left, map top-left under clock, speed/health tower top-right), right-/left-handed mirroring, safe-area tokens, size/spacing floors (aux ≥ 52×48, GAS ≥ 64, camera/pause ≥ 48, map ≥ 88), slide-steer + release-all on blur/rotation, flat Pit Board touch styling (no blur/glass). A compact map is always visible on mobile in every driving mode (replaces hide-on-touch), tap opens a full Map Sheet (pan/zoom/recenter; single-player pauses, MP race tile disabled); pinch zoom re-enabled in menus/map, never on driving controls. New `qa:ui` matrix + updated `qa:mobile`; lands inside UIX phases. Delivered as `MB-00…MB-05` |
| M10 | **Performance Optimization** | [`docs/plans/performance-optimization.md`](plans/performance-optimization.md) | Measure first: new `qa:perf` harness + `scripts/perf-budgets.mjs` (desktop 1440×900/1920×1080 high+low, phone 390×844 DPR 2 4× CPU throttle) records boot/frame/long-task/draw-call/triangle/program/slice/heap/bundle/GLB baselines and enforces tiered budgets. Then `high`/`standard`/`mobile` quality tiers with Auto detection, composer/bloom speed-pass and half-res bloom changes, adaptive resolution with recovery + DPR caps, shadow sizing/cadence/casters, traffic/static prop merge + instancing + LOD, material/program consolidation, FX pools, allocation-free hot paths, chunk-build slicing/deferred boot, removal of all `backdrop-filter`/blur and DOM/canvas write gating, bundle/CSS/GLB diet. Gameplay, handling, rules and visual identity unchanged. Delivered as `PF-00…PF-06`; `qa:perf` becomes a required gate for later milestones |
| M11 | **Rendering & Visuals Overhaul** | [`docs/plans/rendering-visuals-overhaul.md`](plans/rendering-visuals-overhaul.md) | Visual-only rendering upgrade built on the approved speed FX fix and M10 tiers: procedural instancing (deterministic descriptors/layers, per-instance variation + tier LOD, near-solid parity), procedural PBR textures (seeded tileable albedo/normal/ORM sets + shared material library with palette tint and disposal), emissive bloom (registry/clamps + day/dusk/night/environment-aware schedule reusing the half-res pass; night beacon tune), volumetric light (high-tier half-res low-tap sun/fog scatter + bounded additive headlight/lamp beam pool), and colour grading (bounded environment/time-of-day LUT presets merged into the output pass). No new npm deps/network assets, no world-layout/collider/physics/rules changes; bloom, volumetric and grading stay off on standard/mobile; new `qa:render` suite + `render-budgets.mjs` inside M10 budgets. Delivered as `RV-00…RV-06` |

**v0.9.0 — Multiplayer tracks, car-car collisions & join/lobby UI** is
implemented on `feat/mp-v09-tracks-collisions-ui` (based on `main` at
`d468a75`, the v0.8.0 post-release docs commit), merged to `main` at
`98f0e75` and deployed live 2026-12-30 as part of the `c5f929e` build
(which also carries the fatal crash slow-motion GAME OVER cue from
`feat/crash-slowmo-wasted`, merged at `c5f929e`; plan
[`docs/plans/crash-slowmo-wasted.md`](plans/crash-slowmo-wasted.md)).
**Not released/tagged:** no tag `v0.9.0`, `package.json` stays `0.8.0`,
title footer stays `V0.8 · AMALFI COAST`; release prep + tag await
explicit approval. Plan:
[`docs/plans/v0.9-mp-tracks-collisions-ui.md`](plans/v0.9-mp-tracks-collisions-ui.md).
It adds the redesigned 2,738.08 m Horizon Ring, a shared track catalogue
and canonical Endless path, the Endless Highway 3/5 km multiplayer sprint
with sprint HUD, physical remote-car colliders + `reportCarHit` damage,
and the redesigned multiplayer setup/lobby UI. Its §5 is the updated
"what's on later" roadmap.

Surroundings Overhaul is approved (2026-12-27) and Phase 1 may start on a
feature branch. HUD/UI/UX Overhaul has its direction ("Pit Board") and
phased order approved; rendered mockups in `docs/plans/mockups/` are
ready for sign-off before Phase 1 starts. Road Character & Air-Time (M8),
Mobile Touch Controls & Maps (M9), Performance Optimization (M10) and
Rendering & Visuals Overhaul (M11) were planned 2026-12-27 from the user's
follow-up asks and are planning only (no code yet). v0.9 compatibility
notes: M8 must keep the multiplayer highway sprint flat on the shared
Endless path; M6 environments/minimap key off canonical `s` in
`src/shared/endless-path.ts` and the new ring outline. Recommended order
after **v0.9.0 lands** (the speed FX fix shipped before v0.8.0): M10
`PF-00` baseline harness → M8 core (RC-01…RC-03) → M6 Phase 1 → PF-01
tiers → M11 `RV-00` baseline/contracts → PF-02 batching → M11
`RV-01…RV-06` (instancing → PBR textures → emissive bloom → volumetric
light → colour grading → rollout), with remaining M6/M7/M9/PF workstreams
interleaved; `qa:perf` and `qa:render` then gate every later phase.

## Quality bar

- 60 fps at 1080p on Apple Silicon at high quality; graceful low mode.
- No uncaught console errors in a 5-minute session.
- Car can drive the full highway loop without falling through the world.
- Save → reload page → Continue restores position, time of day, stats.
- All controls documented in README and discoverable in-game.

## Performance budget

- < 450 draw calls, < 2.5M triangles visible.
- No per-frame allocations in hot loops (car, terrain sampling, minimap).
- One 2048² shadow map, camera-following, ~180 m radius.
