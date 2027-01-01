# Handoff — RC-03: Endless Highway deterministic feature deck

Status: **implemented on `feat/road-character-rc03`** (based on RC-01
`195459c`, rebased onto RC-02 `23d71d7` + SO-01 `331371c`). Verification
recorded below. Not yet merged/deployed.

Plan: `docs/plans/airtime-roads.md` §4.2 / RC-03. Task: `docs/TASKS.md` RC-03.

## Scope delivered

- **Deterministic seeded deck** (`src/shared/road-character.ts`,
  `ENDLESS_DECK_VERSION = 2`, seed `0x5eed1a7e`, hash
  **`b8bd7faadfba3244`** over constants + first 10 cycles = 0–16 km):
  - Intro gentle roller at 420 m (`endless-c0-r0`, 0.7 m, 40/0/40); first
    900 m contains only that roller (max lift < 1 m, no jump-grade feature).
  - **Slot A** at `1600·cycle + 1540 + jitter(0–60 m)`: always a jump-grade
    feature. Hashed tabletop (25%) is kept only when its footprint + landing
    zone passes the straightness rule (`endlessStraightness`: curvature cap
    and 8° heading limit); deterministic fallback to a hashed crest (55%);
    a whoops last resort exists for hypothetical harsh curvature
    (`tabletop-to-crest`, `crest-to-whoops`). On the canonical field the
    sweep reports 0 fallbacks.
  - **Slot B** at `1600·cycle + 1960 + jitter(0–60 m)`: optional
    whoops 35% / dip 25% / roller 25% / crest 15%, emitted only when its
    footprint, settle tail and Slot A landing zone fit inside the margined
    free window with a ≥ 60 m gap; crest Slot B also requires a straight
    landing zone.
  - **0–15 km sweep**: 23 features (roller 5, crest 9, whoops 3, dip 3,
    tabletop 3), 10 jump-grade features, max lift 3.00 m, max grade 0.137,
    max |curvature| 0.00114, valid features, no overlaps, zero lift inside
    every bridge clearance window.
  - Canonical curvature moved to `endlessRoadCurvature()` in
    `road-character.ts` (re-exported as `roadCurvature` from
    `endless-path.ts` with the identical smoothstep formula; horizontal
    path geometry unchanged).
  - `EndlessFeatureDeck` caches cycle feature lists (bounded 48 cycles);
    `liftAt`/`gradeAt`/`activeAt` are pure functions of arc `s`, summing the
    previous cycle's cross-boundary spillover before the bridge phase.
- **MP-flat shared path** (`src/shared/endless-path.ts`):
  `endlessPathLift(s, verticalFeatures = false)` plus optional
  `{ verticalFeatures?: boolean }` on `endlessRoadPoseAt` /
  `endlessProgressAt`. Default is unchanged/flat (track adapter, MP grid,
  race rules, worker, protocol all untouched); only solo Endless opts in.
- **Solo Endless world** (`src/game/endless.ts`, `src/main.ts`):
  - Runtime gate `setVerticalFeatures` / `verticalFeaturesEnabled`; solo
    `enterEndless` enables it, `enterMultiplayerWorld` highway sprint
    disables it (flat MP), `exitEndless` restores the solo default. No
    net/protocol/race-rules changes.
  - Deck lift applied beside `bridgeLift` to start/progress poses, streamed
    road/shoulder/rail/post meshes, terrain `heightAt`/`stripHeight`/tiles,
    traffic y/pitch/collider, and bridge-adjacent geometry stays untouched.
  - **Embankment fill**: `featureFill(lift, d)` keeps the full lift across
    the carriageway/shoulder and cubic-falls to zero 26 m outside the
    shoulder (≤ ~12° fill slope at 3.4 m; dips cut shallowly) so terrain and
    tile meshes follow lifted features without holes.
  - **Merged chunk dressing** (non-solid): painted approach-chevron bands
    80 m and 30 m before jump-grade features (6 lanes × both sides, merged
    per-chunk decal mesh, polygon-offset, reuses standard material flags)
    and instanced yellow jump-warning signs 45 m before jump features
    outside the guardrail (shared fixture material/geometry merge).
  - **Airborne-over-traffic rule** (`src/shared/collision.ts`,
    `src/vehicle/car.ts`, `endless.ts`): shared `colliderVerticalSpan` /
    `verticalSpansOverlap` (player body bottom 0.95 / top 0.85, 2 cm skin).
    Player solver and NPC-side contact/bump paths both use it: an airborne
    car clearing a traffic roof is ignored; descending/landing into the car
    collides normally.
  - `getState()` adds `featureLift`, `featureGrade`, `deckCycle`,
    `deckFeatures`, `deckHash`, `verticalFeatures`; additive QA hooks
    `__HD__.endlessVerticalFeatures(enabled?)` and
    `__HD__.endlessDeckAt(s)` (`enabled`, `lift`, `grade`,
    `canonicalLift`, `canonicalGrade`, `hash`); `airtimeDebug()` in Endless
    respects the gate and reports cross-cycle active features.
- **QA**: `scripts/qa-airtime.mjs` adds RC-03 pure checks (pinned hash,
  slot/window determinism, 0–15 km sweep, lift/grade parity, deterministic
  curvature fallback chain, vertical-span rule, MP shared path flatness)
  and browser checks (solo deck state at s=0, crest active/lift pose, gate
  off restoring flat then on, traffic y matching lifted `heightAt`, 18-point
  jump-window teleport sweep); `scripts/qa-endless.mjs` adds Save & Quit →
  Continue determinism checks on a crest and in a dip.

## Files changed

- `src/shared/road-character.ts` — RC-03 seeded deck, curvature,
  straightness, slot/fallback logic, cache, hash, active lookup.
- `src/shared/endless-path.ts` — opt-in deck lift in pose/progress queries.
- `src/shared/collision.ts` — shared vertical span overlap helpers.
- `src/vehicle/car.ts` — solver uses shared vertical span helpers.
- `src/game/endless.ts` — deck gate/lift plumbing, embankment fill, chunk
  chevrons/signs, traffic y/pitch, NPC vertical rule, state/debug.
- `src/main.ts` — solo/MP gate wiring, Endless debug hooks, `airtimeDebug`
  gate/active handling.
- `scripts/qa-airtime.mjs` — RC-03 pure + browser checks.
- `scripts/qa-endless.mjs` — crest/dip save-reload determinism checks.
- `docs/handoffs/road-character-rc03.md` — this handoff.
- `docs/TASKS.md`, `CHANGELOG.md` — task + release notes.

## Verification

- Static: `npm run check`, `npm run check:worker`, `npm run test:worker`,
  `npm run build` all clean. Build: `dist/assets/index-B6JOFA7f.js`
  (~1,499 kB / gzip ~435 kB) + `dist/assets/index-BmC11Y7k.css`.
- Pure: `QA_AIRTIME_PURE=1 node scripts/qa-airtime.mjs` — 29/29 PASS
  (deck hash `b8bd7faadfba3244`, 0–15 km sweep: 23 features / 10
  jump-grade / max lift 3.00 m / max grade 0.137 / 0 fallbacks / 0 bridge
  overlaps, lift/grade parity, curvature fallback, vertical span rule,
  MP shared path flat).
- Browser serial matrix on preview `:4201` (0 console issues unless noted):
  `qa:airtime` 69/69 (solo deck state, crest active/lift pose, gate
  off/on flat restore, traffic y at crest max Δ 0.0000 m over 7 near-crest
  cars, 18-point jump-window teleport sweep), `qa:endless` 21/21 (incl.
  Save & Quit → Continue determinism on crest `endless-c0-a` lift
  2.4 → 2.4 m and dip `endless-c2-b` −1.2 → −1.2 m), `qa:surroundings`
  16/16, `qa:roads` PASS, `qa:solid` 79/79, `qa:lanes` 27/27,
  `qa:visual` PASS, `qa:mobile` 20/20, `qa:aaa` 22/22, `qa:smoke` PASS,
  `qa:sprint` PASS, `qa:audio` 35/35, `qa:garage` 20/20, `qa:circuit`
  35/35, `qa:handling` 9/9, `qa:crash` 11/11, `qa:pov` 106/106,
  `qa:damage` 54/54, `qa:race` **134/134** (incl. new MP highway checks:
  racing gate `verticalFeatures === false`, `featureLift === 0`, deck hash
  pinned; after leaving the sprint a solo Endless start restores
  `verticalFeatures === true`).
- QA note: `qa:airtime` now turns traffic back on before the Endless
  traffic-height probe (the earlier synthetic probes disable it globally)
  and samples only cars within the `heightAt` projection window. `qa:solid`
  rail replay resting-gap floor is 0.01 m (was 0.015 m): the RC-03 roller
  changes the approach trajectory slightly and the car rests 0.013 m clear
  of the rail with min gap 0 (no penetration).
- Browser protocol/worker suites unchanged; deferred RC-01/RC-02/SO-01/RC-03
  deploy pending combined release.

## Risks / notes

- Deck is vertical-only; horizontal path and bridge cycles are unchanged.
- MP highway sprint gates the deck off at runtime (shared path defaults flat);
  no protocol/worker/race-rules edits.
- Dressing adds zero colliders; embankment fill follows existing terrain
  height sampling; no new dependencies/assets/network.
