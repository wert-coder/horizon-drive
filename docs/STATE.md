# State — resume here

**Phase:** Wave 1 complete and verified (M1–M3). Wave 2 (Sprint mode, sky
clouds, terrain detail, traffic collisions) launching.
**Last updated:** 2026-12-16.

## How to resume in a fresh session

1. `cd horizon-drive && npm install`
2. Read `docs/STATE.md` (this file), then `docs/TASKS.md`, then `docs/SWARM.md`.
3. Run `./scripts/resume.sh` — prints git log, dirty files, open tasks, state.
4. Run `npm run check`; fix any red before new work.
5. Claim open tasks in `docs/TASKS.md` (`[>]`), implement, verify, update state.

## Current status

- Game is fully playable: title → drive → drift/boost → pause → save & quit →
  reload → continue.
- World: 4 km² noise terrain, 3 road loops + 4 connectors, 3k trees, town with
  36 buildings, traffic, day/night cycle, stars, bloom.
- Car: 0–50 km/h ≈ 1.5 s, 230/300 km/h, drift + countersteer, prop collisions,
  skid marks, smoke/dust, headlights that scale with night.
- HUD: speedo, RPM, gear, boost, minimap, clock, drift score, toasts.
- Menus: cinematic title, pause, settings (quality/volume/mute/sensitivity/
  day length), all persisted.
- Audio: procedural engine/wind/skid/rumble/boost + quiet synthwave pad.
- Save: versioned, validated, autosave every 20 s, in-memory fallback.
- QA: `npm run qa` headless loop passes with 0 console issues; screenshots in
  `docs/screenshots/`; log in `docs/QA.md`.

## In flight — wave 2

| Agent | Owns | Handoff |
|-------|------|---------|
| gameplay | `src/game/sprint.ts`, `src/game/sprint.css`, `src/game/*` | `docs/handoffs/sprint.md` |
| interface | `src/ui/menus.ts`, `src/ui/hud.ts`, `src/ui/ui.css` | `docs/handoffs/ui.md` |
| world-dressing | `src/world/sky.ts` | `docs/handoffs/world-dressing.md` |
| world-core | `src/world/terrain.ts` | `docs/handoffs/world-core.md` |
| vehicle | `src/vehicle/car.ts`, `src/vehicle/traffic.ts` | `docs/handoffs/vehicle.md` |

Orchestrator owns `src/core/types.ts`, `src/main.ts`, `src/core/engine.ts`,
`docs/*`, integration and commits.

## Next actions (orchestrator)

1. Extend contracts for Sprint mode (menu callback, sprint state) and wire
   `src/game/sprint.ts` into `main.ts`.
2. Collect wave 2 handoffs; run `npm run check`, `npm run build`, `npm run qa`.
3. Re-shoot day/night/town/sprint screenshots; update README + TASKS + STATE.
4. Commit wave 2; tag `v0.1.0`.

## Known issues

- Gamepad path unverified on physical hardware.
- Audio verified against a mocked WebAudio graph; needs a listening pass.
- Traffic dodges the player but does not collide yet (V2-01 fixes this).
- Rare ≤0.14 m asphalt pokes where road ribbons cross (visual only).
- Mountain loop grade reaches ~9.8%.

## Commands

```sh
npm install
npm run dev      # local play
npm run check    # typecheck
npm run build    # production build
npm run preview  # serve dist on :4173
npm run qa       # headless smoke test (needs Chromium)
./scripts/resume.sh --check
```
