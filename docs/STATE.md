# State — resume here

**Phase:** v0.1.0 complete. Wave 1 and wave 2 integrated, QA green, release
tagged. Optional post-v0.1 backlog remains.
**Last updated:** 2026-12-16.

## How to resume in a fresh session

1. `cd horizon-drive && npm install`
2. Read `docs/STATE.md` (this file), then `docs/TASKS.md`, then `docs/SWARM.md`.
3. Run `./scripts/resume.sh` — prints git log, dirty files, open tasks, state.
4. Run `npm run check`; fix any red before new work.
5. Claim open tasks in `docs/TASKS.md` (`[>]`), implement, verify, update state.

## Current status

- Game is fully playable: title → drive → drift/boost → pause → save & quit →
  reload → continue, plus Horizon Sprint from title or pause.
- World: 4 km² terrain with detail texture and richer vertex colours, 3 road
  loops + 4 connectors, 3k trees, 36-building town, traffic, drifting clouds,
  day/night cycle, stars, bloom.
- Car: 0–50 km/h ≈ 1.5 s, 230/300 km/h, drift + countersteer, prop and traffic
  collisions, skid marks, smoke/dust, dusk-aware headlights.
- Traffic: 12 AI cars follow splines, avoid the player, collide with the
  player, yield after a bump and recover.
- Horizon Sprint: 10 glowing gates on the highway loop, live timer, next-gate
  arrow, beacon, finish card, T retry, best time persisted under
  `horizon-drive.sprint.v1`.
- HUD: speedo, RPM, gear, boost, minimap, clock, drift score, toasts.
- Menus: cinematic title, pause, settings (quality/volume/mute/sensitivity/
  day length), Sprint entries, all persisted.
- Audio: procedural engine/wind/skid/rumble/boost + quiet synthwave pad.
- Save: versioned, validated, autosave every 20 s, in-memory fallback.
- QA: `npm run qa` and `npm run qa:sprint` pass with 0 console issues;
  screenshots in `docs/screenshots/`; log in `docs/QA.md`.
- Release: tag `v0.1.0` on `main`.

## Completed wave 2

| Agent | Delivered | Handoff |
|-------|-----------|---------|
| gameplay | Horizon Sprint mode, gates, overlay, best time | `docs/handoffs/sprint.md` |
| interface | Sprint entries on title/pause, HUD hint, styling | `docs/handoffs/ui.md` |
| world-dressing | Procedural cloud layer, day/night colours | `docs/handoffs/world-dressing.md` |
| world-core | Terrain detail texture, grass/rock/snow variation | `docs/handoffs/world-core.md` |
| vehicle | Traffic collisions, bump/yield, effects polish | `docs/handoffs/vehicle.md` |

Orchestrator owns `src/core/types.ts`, `src/main.ts`, `src/core/engine.ts`,
`docs/*`, integration, QA and commits.

## Next actions (post v0.1)

1. Verify gamepad on physical hardware (T32).
2. Do a real-speaker listening pass on the procedural audio.
3. Pick backlog items from `docs/TASKS.md`: photo mode, weather, radio,
   mobile touch, ghost replay.
4. Keep `npm run check`, `npm run build`, `npm run qa` and `npm run qa:sprint`
   green before each commit.

## Known issues

- Gamepad path unverified on physical hardware.
- Audio verified against a mocked WebAudio graph; needs a listening pass.
- Sprint beacon blooms strongly within ~50 m of a gate at night; tune
  `BEACON_*` in `src/game/sprint.ts` if it feels too hot.
- Rare ≤0.14 m asphalt pokes where road ribbons cross (visual only).
- Mountain loop grade reaches ~9.8%.
- The town building cluster is intentionally dense; the debug teleport can
  place the car very close to a facade.

## Commands

```sh
npm install
npm run dev       # local play
npm run check     # typecheck
npm run build     # production build
npm run preview   # serve dist on :4173
npm run qa        # headless smoke test (needs Chromium)
npm run qa:sprint # headless Sprint test
./scripts/resume.sh --check
```
