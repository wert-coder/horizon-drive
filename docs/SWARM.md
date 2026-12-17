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

## Rules

1. **Read first:** `AGENTS.md`, `docs/ARCHITECTURE.md`, `src/core/types.ts`,
   `src/main.ts`, your stubs, your handoff file (if resuming).
2. **Stay in your files.** Never edit `main.ts`, `core/*`, `package.json`,
   `index.html`, `style.css` or other agents' files.
3. **Contracts are frozen.** Keep exported class names, constructor
   signatures and public members used by `main.ts`. Add members freely.
4. **No new dependencies, no external assets, no network at runtime.**
   Everything procedural, except the Blender-built hero car
   (`public/models/car.glb`, source in `tools/blender/`).
5. **Typecheck before handoff:** `npm run check` must pass.
6. **Do not git commit.** The orchestrator commits.
7. **Write your handoff** (`docs/handoffs/<agent>.md`): what you built, key
   constants, public API, known issues, suggested tuning.
8. **Resume-safe:** if interrupted, leave the file compiling and the handoff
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
