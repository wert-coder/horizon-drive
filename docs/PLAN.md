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
| M6 | **Surroundings Overhaul** | [`docs/plans/surroundings-overhaul.md`](plans/surroundings-overhaul.md) | One shared deterministic environment system (current look → suburbs, dense city, forest, mountains, coast, desert, farmland) across every mode; gradual ground/prop/atmosphere blends with no pop-in; environment-specific traffic mixes (counts/lanes/speeds unchanged); roads, lanes, barriers, collisions, timers and records unchanged; matching colliders; minimaps match; streaming/phone budgets hold |
| M7 | **HUD and UI/UX Overhaul** | [`docs/plans/hud-ui-overhaul.md`](plans/hud-ui-overhaul.md) | Screen-by-screen audit done; "Pit Board" direction (flat paper menus + opaque dark timing-board HUD) and rendered mockups; one consistent design system, mode-aware HUD readable at speed day/night, clear damage/warning feedback, simple keyboard/gamepad/touch menu flow, phone layouts with safe areas, HUD scale/high-contrast/reduced-motion; delivered in small phases with QA scripts |

Surroundings Overhaul is approved (2026-12-27) and Phase 1 may start on a
feature branch. HUD/UI/UX Overhaul has its direction ("Pit Board") and
phased order approved; rendered mockups in `docs/plans/mockups/` are
ready for sign-off before Phase 1 starts. Neither has code yet.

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
