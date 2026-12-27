# Swarm protocol

Parallel agents work on disjoint file sets. The orchestrator owns integration,
contracts, commits and docs.

## Wave 1 — ownership

| Agent | Files (exclusive) | Handoff |
|-------|-------------------|---------|
| world-core | `src/world/terrain.ts`, `src/world/roads.ts` | `docs/handoffs/world-core.md` |
| world-dressing | `src/world/props.ts`, `src/world/sky.ts` | `docs/handoffs/world-dressing.md` |
| vehicle | `src/vehicle/car.ts`, `src/vehicle/traffic.ts` | `docs/handoffs/vehicle.md` |
| interface | `src/ui/hud.ts`, `src/ui/menus.ts`, `src/ui/ui.css` | `docs/handoffs/ui.md` |
| systems | `src/audio/engine-audio.ts`, `src/save/save.ts` | `docs/handoffs/systems.md` |

## v0.8.0 multiplayer ownership (W20–W23)

| Agent | Files (exclusive unless noted) | Handoff |
|-------|-------------------------------|---------|
| backend | `worker/index.ts`, `worker/race-room.ts`, `worker/matchmaker.ts`, `worker/types.d.ts`, `worker/tsconfig.json` | `docs/handoffs/W20.md` → W22 |
| net | `src/shared/protocol.ts`, `src/net/protocol.ts`, `src/net/room-client.ts`, `src/net/race-client.ts` (W21+) | W20 handoff |
| vehicle | `src/vehicle/*` race hooks + `src/shared/damage-rules.ts` read-only use | W22 |
| interface | `src/ui/menus.ts`, `src/ui/hud.ts`, `src/ui/ui.css` multiplayer/lobby/race views (W21+) | W21/W23 |
| orchestrator | `src/main.ts`, `src/core/*`, `wrangler.jsonc`, `vite.config.ts`, `package.json`, `index.html`, `scripts/qa-race.mjs`, `docs/*` | all waves |

W20 ownership: backend owns `worker/**`; net owns `src/shared/protocol.ts`
and `src/net/**`; orchestrator owns `wrangler.jsonc`, `vite.config.ts`,
`package.json`, `scripts/qa-race.mjs`, `AGENTS.md` and `docs/**`. No UI
exposure in W20 (`MULTIPLAYER_FEATURE_ENABLED = false`).

W21 ownership: net owns `src/net/room-client.ts`, `src/net/race-client.ts`
(+ shared protocol additions); backend owns `worker/race-room.ts`; interface
owns `src/ui/menus.ts`, `src/ui/hud.ts`, `src/ui/ui.css`; orchestrator owns
`src/main.ts`, `src/core/types.ts`, `src/shared/circuit-path.ts`,
`scripts/qa-race.mjs`, `scripts/qa-race-browser.mjs`, `docs/**`.
`MULTIPLAYER_FEATURE_ENABLED = true` on `feat/v0.8-w21`; not merged or
deployed until v0.8.0 release. W22 keeps the same lanes for validation,
damage/respawn, results/rematch and reconnect/migration QA.

Fleet-realism branch `feat/fleet-realism` (parallel to W21, main checkout):
materials owns `src/vehicle/car-model.ts` + `src/core/engine.ts` studio IBL;
physics owns `src/vehicle/car.ts` + `src/shared/vehicle-specs.ts` tuning;
camera owns `src/camera/chase.ts`; Blender owns `tools/blender/*` + rebuilt
`public/models/*.glb`; orchestrator owns QA, docs and integration. Handoffs:
`docs/handoffs/fleet-realism-{materials,physics,camera,blender}.md`.

## Rules

1. **Read first:** `AGENTS.md`, `docs/ARCHITECTURE.md`, `src/core/types.ts`,
   `src/main.ts`, your stubs, your handoff file (if resuming).
2. **Stay in your files.** Never edit `main.ts`, `core/*`, `package.json`,
   `index.html`, `style.css` or other agents' files.
3. **Contracts are frozen.** Keep exported class names, constructor
   signatures and public members used by `main.ts`. Add members freely.
4. **No new dependencies, no external assets, no third-party runtime
   network calls.** The only runtime network exception is same-origin
   multiplayer `/ws` (+ `/api/health` and Worker-internal Durable Object
   routing). Everything else procedural, except the Blender-built fleet
   (`public/models/*.glb`, source in `tools/blender/`). `wrangler` stays an
   npx tool, never an npm dependency.
5. **Typecheck before handoff:** `npm run check` must pass; from W20,
   backend/net changes must also pass `npm run check:worker` (worker +
   `src/shared`).
6. **Do not git commit.** The orchestrator commits. Do not push/merge
   `main` without explicit user approval; work stays on the feature branch.
7. **Write your handoff** (`docs/handoffs/<agent>.md`): what you built, key
   constants, public API, known issues, suggested tuning.
8. **QA discipline:** `qa:race` is the W20+ Worker/DO transport harness;
   timing-sensitive gameplay suites must run serially on an idle machine,
   never as a parallel swarm. Full local matrix runs from a clean build
   against the Worker routes (or preview) before handoff.
9. **Resume-safe:** if interrupted, leave the tree compiling and the handoff
   accurate. Update `docs/STATE.md` only if you are the orchestrator.

## Quality bar per module

- Runs at 60 fps on a 2021+ laptop; no per-frame allocations in hot paths.
- Graceful with empty inputs (e.g. no road splines yet, no save data).
- No console errors/warnings from your code.
- Deterministic-ish: seeded randomness, no `Math.random()` in world layout.

## Integration checklist (orchestrator)

- [ ] All handoffs present, all files compile
- [ ] `npm run build` green
- [ ] Spawn on road; car grounded; camera correct
- [ ] Minimap roads visible; traffic moves; sky cycles
- [ ] Audio starts on user gesture; mute works
- [ ] Save → reload → Continue restores state
- [ ] Update TASKS/STATE, commit with milestone message

## Failure handling

- Agent fails or times out: keep its stub (game still runs), note in STATE,
  re-dispatch a fresh agent with the handoff file + error output.
- Contract drift: orchestrator edits `main.ts` or the module, not the
  contract, unless a contract change is unavoidable (then update all users).
- Token limits: commit frequently, keep STATE.md current. A fresh session
  resumes from `scripts/resume.sh`.
