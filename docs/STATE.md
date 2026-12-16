# State — resume here

**Phase:** M0 complete — foundation committed, swarm launching.
**Last updated:** 2026-12-16.

## How to resume in a fresh session

1. `cd horizon-drive && npm install`
2. Read `docs/STATE.md` (this file), then `docs/TASKS.md`, then `docs/SWARM.md`.
3. Run `./scripts/resume.sh` — prints git log, dirty files, open tasks, state.
4. Run `npm run check`; fix any red before new work.
5. Claim open tasks in `docs/TASKS.md` (`[>]`), implement, verify, update state.

## Current status

- Repo scaffolded: Vite 6 + TypeScript strict + three r170.
- Contracts frozen in `src/core/types.ts`.
- Engine, input, chase camera, save system implemented.
- All world/vehicle/UI/audio modules are stubs wired through `main.ts`.
- Game state machine (title/playing/paused), autosave and settings are live.

## In flight (swarm wave 1)

| Agent | Owns | Handoff |
|-------|------|---------|
| world-core | `src/world/terrain.ts`, `src/world/roads.ts` | `docs/handoffs/world-core.md` |
| world-dressing | `src/world/props.ts`, `src/world/sky.ts` | `docs/handoffs/world-dressing.md` |
| vehicle | `src/vehicle/car.ts`, `src/vehicle/traffic.ts` | `docs/handoffs/vehicle.md` |
| interface | `src/ui/hud.ts`, `src/ui/menus.ts`, `src/ui/ui.css` | `docs/handoffs/ui.md` |
| systems | `src/audio/engine-audio.ts`, `src/save/save.ts` | `docs/handoffs/systems.md` |

Agents must not edit `main.ts`, `core/*`, `package.json` or docs outside
their handoff file. Orchestrator integrates and commits.

## Next actions (orchestrator)

1. Wait for all five agents; collect handoffs.
2. Integrate, run `npm run check`, fix contract drift.
3. Playtest loop, tune constants, update TASKS/STATE.
4. Commit M1, then M2/M3 polish passes.

## Known issues

- `main.ts` assumes every stub signature; agents must preserve them.
- `EngineAudio` is a no-op until systems agent lands.
- Minimap needs `roads.splines` populated (empty until world-core lands).

## Commands

```sh
npm install
npm run dev      # local play
npm run check    # typecheck
npm run build    # production build
./scripts/resume.sh --check
```
