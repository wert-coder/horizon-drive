# SO-01 Surroundings Overhaul Phase 1 (Endless temperate -> city)

## Scope landed
- Added pure shared environment contract/sampler: `src/shared/environments.ts`.
  - No `three`/DOM imports; Node type-stripping importable.
  - Fixed IDs/seed (`ENV_SEED = 0x48445256`), ordered palettes, `ENDLESS_PHASE1_TRACK`.
  - Phase 1 route sampler: `temperate` for `s < 800`, 280 m blend over `800..1080`, `city` for `s >= 1080`.
  - Deterministic weighted blending (`sampleRouteWeights` / `sampleEndlessPhase1Weights`), palette blend helper, debug helpers.
- Added runtime environment state: `src/world/environment-runtime.ts` (active mode/s/weights/dominant/blended palette, QA snapshot).
- Wired Endless runtime (`src/game/endless.ts`):
  - Samples environment at player arc `s` each update (Phase 1 Endless only).
  - Applies blended shoulder/terrain palette per streamed chunk/tile build (deterministic by route arc).
  - Adds deterministic city prop family (procedural box buildings, instanced) behind guardrails in city/blend chunks; density ramps with blend.
  - Each city building gets geometry-matched OBB collider from the same transform (`pushBoxCollider`, building/building).
  - Safety margin prevents city props intruding into drivable corridor.
  - Natural tree/bush scatter density tapers with city blend to keep budgets stable.
  - Exposes env debug fields in `endless.getState()` (`envDominant`, `envCityBlend`, `envWeights`).
- Wired sky/fog bias (`src/world/sky.ts`): `setEnvironmentBias(...)` applies clamped fog-density/color and sky/cloud tint multipliers on top of existing day/night palette; no visibility jumps.
- Wired main/runtime (`src/main.ts`):
  - Updates env runtime on Endless enter/update/exit/jump path.
  - Clears bias on Endless exit.
  - Adds additive `__HD__.environments()` QA hook (runtime snapshot + Endless state when active).
  - Minimap region tint hook for Endless (`getRegionTint`) with subtle cool city tint proportional to blend.
- HUD minimap (`src/ui/hud.ts`): optional `getRegionTint` source; draws subtle region tint for Endless map only.
- QA script: `scripts/qa-surroundings.mjs` + `package.json` script `qa:surroundings`.
  - Pure Node sampler invariants (determinism, boundaries, monotonic blend, sum/active-count).
  - Browser probes are opt-in (`--browser` / `QA_BROWSER=1`) and follow existing QA script pattern (URL arg, PASS/FAIL summary); not run here.

## Not changed / constraints respected
- Road shape/profile/corridor generation unchanged (no M8 road-graph work).
- Horizon Ring / Free Roam world selection unchanged except neutral env reset on Endless exit.
- No `worker/*`, `src/net/*`, `src/shared/race-rules.ts`, or protocol changes.
- No new npm packages/assets/network fetches.
- Existing Endless chunk/tile prefetch + double-buffered streaming kept; city props are part of chunk build (budgeted by existing stream slice).

## Verification run (orchestrator, on rebased combined branch)
- `node --experimental-strip-types scripts/qa-surroundings.mjs` — PASS (11/11 pure sampler checks).
- `node scripts/qa-surroundings.mjs http://127.0.0.1:4200/ --browser` — PASS 16/16
  (start temperate, s=940 blended 0.5054/0.4946, s=1400 city, reload deterministic, 0 console errors).
- `npm run check` — PASS.
- `npm run check:worker` — PASS.
- `npm run test:worker` — PASS.
- `npm run build` — PASS (rebased on RC-02: `index-ClJqVF1K.js` 1,485.12 kB / gzip 430.48 kB, css 32.31 kB gzip).
- Browser listed suites on preview `:4200`: `qa:endless` 19/19, `qa:roads`
  PASS, `qa:solid` 79/79, `qa:lanes` 27/27, `qa:visual` PASS, `qa:mobile`
  20/20, `qa:aaa` 22/22.
- Remaining local matrix (serial, `:4200`): `qa:smoke` PASS, `qa:sprint`
  PASS, `qa:audio` 35/35, `qa:garage` 20/20, `qa:circuit` 35/35,
  `qa:handling` 9/9, `qa:crash` 11/11, `qa:pov` 106/106, `qa:damage`
  54/54, `qa:airtime` 60/60.
- `qa:race`: **PASS 133/133** (one timing-sensitive degraded-link check
  flaked on a busy host; rerun on quiet host green; SO-01 changes no
  net/worker/protocol/race rules).

## Risks / follow-ups
- City dressing is Phase 1 minimal (box massing only) placed behind corridor; Phase 2+ should replace with richer kit/variation and add other biomes.
- Environment palette is applied when chunks/tiles are built/rebuilt; already-visible distant chunks keep their built palette until rebuilt by normal streaming (acceptable for Phase 1; can add explicit recolor pass later if needed).
- Orchestrator follow-up fixes on rebase: building OBB `halfLength`/`halfWidth`
  corrected to match mesh depth/width; sky background no longer double-applies
  the horizon tint; fog density no longer absolute-clamped (identity when no
  bias); dirtLight ordering cleaned; package.json description restored.
- `__HD__.environments()` is additive; no existing hook behavior changed.
