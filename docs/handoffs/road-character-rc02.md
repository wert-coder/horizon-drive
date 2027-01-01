# Handoff — RC-02: Free Roam vertical features

Status: **implemented on `feat/road-character-rc02`** (based on RC-01
`195459c`). `qa:airtime` + listed suites + full serial matrix run by the
orchestrator (see Verification). Not yet merged/deployed.

Plan: `docs/plans/airtime-roads.md` §4.1 / RC-02. Task: `docs/TASKS.md` RC-02.

## Scope delivered

- **Authored Free Roam catalog** (`src/shared/road-character.ts` `ROAD_CATALOG`,
  version 1, **17 features**, frozen, hash **`9a83af52caf3e44c`**). All
  features pass `validateFeature()`; real spline ids only, no duplicates, no
  overlapping footprints, town calm (no features). Layout per plan §4.1:
  - `highway` (6): `hw-tabletop-a` (start 700, 3.0 m, 42/8/58),
    `hw-crest-a` (1450, 2.0 m, 28/0/32), `hw-dip-a` (1760, −1.1 m, 30/0/30),
    `hw-whoops-a` (1950, 0.8 m, 40/0/40, 4 waves),
    `hw-tabletop-b` (4520, 3.2 m, 43/8/55), `hw-roller-a` (5280, 0.8 m, 45/0/45).
  - `connector-origin` (3): `cx-tabletop-a` (880, 3.0 m, 42/8/58),
    `cx-dip-a` (1380, −1.1 m, 30/0/30), `cx-roller-a` (1560, 0.8 m, 45/0/45).
  - `mountain` (4): `mt-crest-a` (2222, 2.0 m, 28/0/32),
    `mt-whoops-a` (1640, 0.8 m, 40/0/40, 4 waves),
    `mt-crest-b` (3505, 1.8 m, 28/0/32), `mt-crest-c` (5320, 1.6 m, 26/0/34).
  - `valley` (4): `vy-whoops-a` (350, 0.8 m, 40/0/40, 4 waves),
    `vy-roller-a` (610, 0.8 m, 40/0/40), `vy-whoops-b` (1500, 0.7 m,
    40/0/40, 4 waves), `vy-dip-a` (2320, −1.0 m, 30/0/30).
  - `town` + remaining connectors: none.
  - **4 plan jump-grade features** probed in browser: `hw-tabletop-a`,
    `hw-tabletop-b`, `cx-tabletop-a`, `mt-crest-a` (plus character crests,
    dips, whoops, rollers).
- **Placement picked from real road geometry** (curvature, junction openings,
  bridge span, connector trim):
  - Static/browser validity checks clear every real junction mouth by
    ≥120 m (connector-origin ≥150 m; measured min 190 m), the highway bridge
    span by ≥80 m (measured nearest 251 m), and Sprint gate planes by ≥45 m
    (measured nearest 183 m).
  - Jump-grade curvature windows: tabletops κ < 0.0015 (measured max 0.00067
    hw-a, 0.00043 hw-b, 0.0 cx-a), crest κ < 0.0022 (measured max 0.00123
    mt-a) over footprint + landing run-out.
- **Road lift application** (`src/world/roads.ts`):
  - `applyRoadCharacterToSamples()` adds catalog lift to sampled centerline
    `y` **after** base grade limiting; tangents refreshed afterwards.
  - Open connector ends stay locked at junction mouths (`lock` by trim); runtime
    guards in `roadCharacterLiftAt/GradeAt/FeatureAt/Blocked` suppress lift in
    junction opening clearance (`JUNCTION_CLEARANCE_M = 120`), within 120 m
    of open-connector ends, and on/near the highway bridge span
    (`BRIDGE_CLEARANCE_M = 80`).
- **Terrain/mesh continuity:** road ribbon columns carry lifted sample
  heights; terrain blend already follows `roadHeightNear()`; shoulder skirts
  deepen on raised features (`min(6, |lift| * 1.8)`) to hide embankment gaps.
- **Warning dressing (decorative, non-solid):** merged painted chevron bands
  on the approach (80 m / 30 m before jump-grade features, skipped where
  blocked) and merged roadside jump signs outside the shoulder; no new
  textures/shaders/programs.
- **Additive QA hooks:** `__HD__.roadCharacterDebug()` (world/pose/spline/arc,
  lift/grade/active feature, catalog hash/count/by-spline, nearest road
  surface hit) and `__HD__.roadCharacterFeaturePose(featureId, arcOffset?)`
  (interpolated on-road pose along the spline at `feature.start + arcOffset`,
  wrapped/clamped per spline). Existing hooks/contracts unchanged;
  `airtimeDebug()` now reports the real catalog hash/count in Free Roam.
- **QA** (`scripts/qa-airtime.mjs`): RC-02 static invariants (frozen/hash
  pinned `9a83af52caf3e44c`, 17 features, coverage, town calm, no overlaps,
  valid features, real spline ids) + browser geometry checks (junction,
  bridge, curvature, gate clearances) + 4 real-road probes at ~210 km/h with
  deterministic 1/120 s steps and pure-pursuit lane keeping (highway right
  lane 3 m clear of the median) asserting launch, airtime, clean pavement
  landing (invulnerable, no off-pavement steps, hp intact). `airtimeDebug`
  baseline reports catalog hash/count. Synthetic RC-01 profile tests unchanged.

## Files changed

- `src/shared/road-character.ts` — final RC-02 `ROAD_CATALOG` (17 features).
- `src/world/roads.ts` — lift evaluation/guards, lift after grade limiting,
  connector end lock, deeper raised skirts, merged chevron/sign dressing.
- `src/main.ts` — additive `roadCharacterDebug()` /
  `roadCharacterFeaturePose(featureId, arcOffset?)` hooks + window typing.
- `scripts/qa-airtime.mjs` — RC-02 static invariants, real-geometry clearance
  checks, 4 jump-grade road probes, debug hook check.
- `docs/handoffs/road-character-rc02.md` — this handoff.
- `docs/TASKS.md` — RC-02 checked.
- `CHANGELOG.md` — Unreleased entry.

## Verification (run on the feature branch)

- `npm run check` — PASS.
- `npm run check:worker` — PASS.
- `npm run test:worker` — PASS (2/2).
- `npm run build` — PASS (`dist/assets/index-C2i5vVC8.js` 1,472.67 kB /
  gzip 426.29 kB; css `index-BmC11Y7k.css` 183.64 kB / gzip 32.31 kB).
- `node scripts/qa-airtime.mjs http://127.0.0.1:4199/` — **PASS 60/60**
  checks, 0 console issues. Real-road probe results (200 km/h probe vehicle,
  boost; launch ≈210 km/h):
  - `hw-tabletop-a`: air 1.39 s / 78.0 m, lift 3.0 m, landing vy −7.48,
    grounded, hp 120/120, 0 off-pavement steps.
  - `hw-tabletop-b`: air 1.39 s / 77.9 m, lift 3.2 m, landing vy −10.58,
    grounded, hp 120/120, 0 off-pavement steps.
  - `cx-tabletop-a`: air 1.47 s / 82.1 m, lift 3.0 m, landing vy −10.15,
    grounded, hp 120/120, 0 off-pavement steps.
  - `mt-crest-a`: air 0.85 s / 48.1 m, lift 2.0 m, landing vy −1.82,
    grounded, hp 120/120, 0 off-pavement steps.
  - Static/geometry: junction min clearance 190 m; bridge nearest 251 m;
    gate-plane nearest 183 m; curvature all within limits.
- Listed suites (serial, preview `:4199`): `qa:roads` PASS, `qa:solid`
  79/79, `qa:handling` 9/9, `qa:crash` 11/11, `qa:pov` 106/106,
  `qa:damage` 54/54, `qa:visual` PASS, `qa:aaa` 22/22, `qa:mobile` 20/20.
- Remaining local matrix (serial): `qa` PASS, `qa:sprint` PASS, `qa:audio`
  35/35, `qa:endless` 19/19, `qa:lanes` 27/27, `qa:garage` 20/20,
  `qa:circuit` 35/35 (after reusing the median-barrier material program for
  chevrons/signs: scene programs back to 48, draw calls 103).
- `qa:race`: **PASS 133/133** (rerun on quiet host; earlier runs flaked
  only on timing-sensitive checks under high host load). RC-02 touches no
  net/protocol/race-rule/multiplayer code.

## Risks / notes

- Lift is vertical-only; horizontal layout/profiles/paint unchanged. Junctions
  stay pinned; runtime guards also suppress any out-of-catalog future overlap.
- Chevron/sign dressing is decorative (no colliders); guardrails/median follow
  lifted surfaces through the existing road-height sampling.
- Endless deck remains the RC-01 zero-lift skeleton until RC-03; Horizon
  Ring / Multiplayer paths untouched (flat).
- No new dependencies/assets/network; worker/net/protocol/race-rules untouched.
