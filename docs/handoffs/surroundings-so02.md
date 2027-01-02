# SO-02 Surroundings Overhaul Phase 2 (Endless full roster, deck & traffic mixes)

## Scope landed

- **Pure environment roster + deck** (`src/shared/environments.ts`, still no
  `three`/DOM imports, Node type-stripping importable):
  - Full 8-environment roster (`temperate`, `suburbs`, `city`, `forest`,
    `mountains`, `coast`, `desert`, `farmland`) with ordered palettes,
    dressing budgets and `TRAFFIC_MIX` tables.
  - `ENDLESS_FULL_TRACK` (`endless-full-v1`, fixed seed `0x48445256`):
    2,048 cycles × 8 blocks = 16,384 blocks (16,385 segments, 29,466,460 m),
    block length 1,200–2,400 m, 280 m blends. Opening stays SO-01-compatible
    (temperate 0–800 m, 280 m blend, then cycle 0 starts with `city`).
  - Every cycle is a seeded permutation of all 8 environments (DFS with
    salted cycle order) obeying the symmetric adjacency graph (20
    undirected / 40 directed pairs; `city` only neighbours `suburbs`,
    `farmland`, `forest`; 0 repeats, 0 adjacency violations across all 16k
    boundaries). Cycle order varies between cycles.
  - `sampleEndlessFullWeights`, `findEndlessFullSegmentIndex`,
    `debugEndlessFull`, `endlessFullTrackStats`; Phase 1 exports
    (`ENDLESS_PHASE1_TRACK`, `sampleEndlessPhase1Weights`,
    `debugEndlessPhase1`, constants) kept byte-compatible.
  - Traffic mix helpers: `TRAFFIC_MIX` (6 body weights + 8 paint-slot
    weights per environment, matching `CAR_PAINTS` order),
    `trafficMixBodyWeights` / `trafficMixPaintWeights`,
    `fillTrafficVariant` (deterministic given a seed + sampled env weights;
    body proportions scale a shared variant shape) — visual only, traffic
    counts/lanes/spacing/speeds/AI/collisions untouched.
  - Quality/density contract: `ENV_LOW_QUALITY_DENSITY = 0.55`,
    `ENDLESS_DRESSING` per environment, `envDensityScale`,
    `envDressingCap`, `envDressingExpected`, `envDressingCapFor`,
    `envScatterCap`. Low-quality caps are strictly lower than high
    (tree 44 → 25, bush 36 → 20, city buildings 18 → 10).
- **Runtime state** (`src/world/environment-runtime.ts`): samples the full
  deck at player arc `s` (`mode: 'endless-full'`), exposes dominant env,
  next env, cycle/block range, weights, blended palette and `cityBlend`
  (Phase 1 back-compat). Minimap tint derives from the blended palette
  (`mapTint` / `mapTintAlpha`).
- **Endless runtime** (`src/game/endless.ts`):
  - Per-row terrain/shoulder palette follows the blended environment at
    the chunk's route arc (deterministic streaming, no per-frame
    allocation).
  - Themed environment prop families, 3 instanced meshes per strip slot
    (`envHouses`, `envCacti`, `envPalms`; cap `ENV_PROP_CAP = 16`, shared
    `envPropMat`, procedural `buildHouseGeometry` / `buildCactusGeometry`
    / `buildPalmGeometry`): suburbs/farmland/coast/city/desert/mountains/
    forest houses via `envDressingExpected(env, 'props', weight, quality,
    share)` + seeded count; cacti (desert) and palms (coast) via the
    `foliage` share. Every placed prop gets a collider: houses OBB
    `building|building` id `endless-envhouse-<env>-<chunk>-<i>-<l|r>`,
    cacti/palms circle `tree|tree` ids `endless-cactus-<chunk>-<i>` /
    `endless-palm-<chunk>-<i>`.
  - Natural tree/bush scatter scales per environment (temperate 1.0,
    city 0.25, etc.) and by quality to keep budgets stable.
  - Traffic visual variants refreshed deterministically from a per-car
    `variantSeed` (`resetTraffic` / `attachTrafficVisual` /
    `tryRecycleCar`); `trafficMixDebug()` exposes car count, dominant env,
    quality, body/paint histograms and per-car variants for QA.
  - `setQuality('low' | 'high')` applied to Endless dressing budgets;
    wired from `src/main.ts` (`applySettings`, `beginDrive`, boot).
- **`src/main.ts`**: additive `__HD__.environments()` now also returns
  `trafficMix` when Endless is active; minimap `getRegionTint` uses the
  runtime palette (`mapTint` / `mapTintAlpha`) instead of the Phase 1
  city-only tint. No other hook behavior changes.
- **QA** (`scripts/qa-surroundings.mjs`): 25 pure sampler/traffic/budget
  checks (Phase 1 compat, full track stats, opening pinned, deck
  permutations, adjacency, seeded variation, segment lookup, full sampler
  continuity/blends, palettes, traffic mix tables/determinism/skew/blend,
  quality density caps) + 10 opt-in browser probes (hook mode, s=940 blend,
  s=1400 city, full cycle order, 40-car traffic mix determinism/skew and
  stability, desert themed props with colliders, reload determinism,
  minimap tint, console cleanliness) = 35/35.

## Not changed / constraints respected

- No road shape/profile/barrier/road-graph, worker, protocol or race-rule
  changes; `src/shared/damage-rules.ts` untouched.
- Traffic counts, lanes, spacing, speeds, AI and collisions unchanged —
  only visual body/paint mix follows the environment deterministically.
- MP highway sprint stays flat (`verticalFeatures === false`,
  `featureLift === 0`) and the Endless vertical deck hash
  `b8bd7faadfba3244` is unchanged.
- No new npm packages, assets or runtime network calls; existing streaming
  budget/prefetch kept, env props are budgeted per chunk.

## Verification run (preview `127.0.0.1:4205`)

- `npx tsc --noEmit` — PASS; `npm run build` — PASS (`index-D9qZHBAT.js`
  1,512.70 kB / gzip 439.55 kB, `index-BmC11Y7k.css` 183.64 kB / gzip
  32.31 kB).
- `node scripts/qa-surroundings.mjs http://127.0.0.1:4205/ --browser` —
  **35/35 PASS** (pure 25 + browser 10).
- Full serial local matrix on `:4205` (all PASS, 0 console issues):
  `qa:smoke`, `qa:preview` 21/21, `qa:aaa` 22/22, `qa:audio` 35/35,
  `qa:garage` 20/20, `qa:circuit` 35/35, `qa:crash` 11/11, `qa:damage`
  54/54, `qa:handling` 9/9, `qa:pov` 106/106, `qa:roads`, `qa:solid`
  79/79, `qa:lanes` 27/27, `qa:visual`, `qa:mobile` 20/20, `qa:endless`
  21/21, `qa:airtime` 69/69, `qa:surroundings` 26/26 (pure; 35/35 with
  `--browser`), `qa:sprint`.
- `node scripts/qa-race.mjs` (self-hosted `wrangler dev --local`,
  no URL): **134/134 PASS**, 0 console issues — identical tree; protocol,
  net and race rules untouched.

## Risks / follow-ups

- Environment palette and props apply when chunks/tiles are built/rebuilt;
  already-visible distant chunks keep their built palette until normal
  streaming rebuilds them (same Phase 1 caveat).
- House/cactus/palm kits are still low-poly procedural massing; richer
  kits and per-environment landmark sets are Phase 6 polish (SO-06) unless
  pulled forward.
- Low-quality density currently caps Endless under a single quality flag;
  per-device tier tuning belongs to SO-06 / PF-01.
- `qa:surroundings` browser probes jump the Endless arc via debug hooks;
  a long-drive soak (no jumps) is covered by `qa:endless` and manual play.
