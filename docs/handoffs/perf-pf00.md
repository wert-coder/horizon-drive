# Handoff — PF-00: performance baseline, harness & budgets

Status: **implemented on `feat/perf-pf00-main`** (branched from `main`
`2b03a29`, merged `main` `cf84521`; not merged to `main` yet).
Measurement only: no gameplay, rendering, physics, world, audio or save
behaviour changed. Package stays `0.8.0`.

Plan: [`docs/plans/performance-optimization.md`](../plans/performance-optimization.md)
(§2, §2.2, §6 PF-00), task `PF-00` in [`docs/TASKS.md`](../TASKS.md).

## Scope delivered

- **`scripts/qa-perf.mjs`** (new, ~1,950 lines) + `npm run qa:perf`
  (`package.json`): Playwright/Chromium benchmark harness for
  `npm run preview` (`http://127.0.0.1:4173/` by default; accepts a URL).
  - **Profiles** (`--profile=<id,...>`): `desktop-high-1440`,
    `desktop-high-1920`, `desktop-low-1440`, `desktop-low-1920` (DPR 1,
    `?quality=high|low`), `phone-unthrottled` and `phone-throttled`
    (390×844, DPR 2, `hasTouch`, mobile context, auto tier, 4× CDP
    `Emulation.setCPUThrottlingRate`).
  - **Scenarios**: `title` (boot + title idle), `garage` (showroom),
    `free-roam` (6 s day drive), `pause`, `gameover`, `endless` (12 s
    drive across the bridge and ≥ 2 streamed chunks with traffic),
    `sprint` (Horizon Sprint run), `ring-tt` (Horizon Ring Time Trial).
    `--quick` runs `desktop-high-1440` + `phone-throttled` with
    `title/garage/free-roam/pause/endless`.
  - **Driving**: in-page `AUTODRIVE_START` / `AUTODRIVE_STOP` synthesise
    real `KeyboardEvent`s (`KeyW/A/S/D`, `ShiftLeft`) so the normal input
    path drives: Free Roam follows the nearest road spline lane, Endless
    follows the `endlessRoad()` polyline with lane-change logic for
    traffic, Sprint follows the highway spline and gates. Every scenario
    records a validity string and a `valid` flag (mode, view, distance,
    HP, chunk progress, gate progress, etc.); invalid scenarios fail the
    run.
  - **Metrics** per scenario: rAF frame deltas (`avgFps`, `p50Fps`,
    `p95Ms`, `p99Ms`, `maxMs`, `over33`, `over50`, `frames`),
    `snapshot()` `drawCalls`/`triangles`/`renderScale`, new additive
    `snapshot().renderInfo` (`programs`/`textures`/`geometries`),
    `PerformanceObserver('longtask')` counts (`long50`, `long100`,
    `longMaxMs`), JS heap (`performance.memory`), HUD/map/gauge draw
    counters, Endless `chunkSliceMs`/budget/`tileRebuildMaxMs`/chunks/
    progress/visible cars, and boot marks.
  - **Boot**: `titleInteractiveMs` (script start → world ready → first
    frame → title interactive) from `performance.now()` marks, plus
    navigation timing and external title load.
  - **Bundle**: raw + gzip sizes of `dist/assets/*.{js,css}` and
    `dist/index.html`, total/largest/count of `public/models/*.glb`, read
    from disk.
  - **Modes**: default = gate mode (budgets enforced; nonzero exit on any
    budget/boot/bundle failure, invalid scenario or console/page issue);
    `--record[=path]` = calibration mode (budgets and bundle failures
    reported but not gated; scenario validity and console issues still
    gate); `--json[=path]` writes a JSON artifact to the OS temp dir
    (never inside the repo unless asked).
  - **Output**: per-profile boot line, per-scenario table (metric, budget,
    measured, delta vs baseline, PASS/FAIL), info line (p99/max/long
    tasks/heap/cadence), failure list, bundle/boot summary and final
    `RESULT: PASS|FAIL`.
- **`scripts/perf-budgets.mjs`** (new): single source of truth for
  `BUDGET_VERSION`, `BASELINE` (recorded median of the two clean 2027-01-01
  runs, bundle, per-profile boot and per-profile/per-scenario metrics) and
  `BUDGETS` (frozen gates). Shape: `BUDGETS.bundle.<key>`,
  `BUDGETS.profiles[pid].boot.titleInteractiveMs`,
  `BUDGETS.profiles[pid].scenarios[sid].<key>`,
  `BUDGETS.streaming.endless.<key>`,
  `BUDGETS.hardCeilings.desktop.<key>`. `qa:perf` folds scopes per metric
  by tightening the bound (profile + streaming + desktop hard ceilings
  are evaluated once, never double counted; desktop `calls` and
  `triangles` therefore honour both the calibrated gate and the PLAN.md
  hard ceiling of 450 calls / 2.5 M triangles).
- **`src/core/perf-debug.ts`** (new): allocation-free `PerfDebug` recorder
  (fixed 512-sample frame ring buffer, boot marks, nearest-rank
  percentiles, heap reader) — measurement only, nothing in the game loop
  reads it.
- **`src/main.ts`**: boots `PerfDebug` (`markScriptStart`,
  `markWorldReady` before `engine.start()`, first/second frame marks),
  adds additive `__HD__.perfDebug()` plus snapshot fields `renderInfo`
  and `frameCount`. Existing snapshot fields unchanged.
- **`src/ui/hud.ts`**: additive counters in `MapDebug` (`hudUpdates`,
  `gaugeDraws`, `mapDraws`) incremented in the existing update/draw
  paths.

## Calibration method

Baseline was recorded on the reference machine (8 logical cores,
headless Chromium via ANGLE/Metal, load average ~2.2–3.4, serial runs)
with two full `node scripts/qa-perf.mjs <preview> --record` runs on the
combined `main` after RC-01…RC-03 + SO-01 (2027-01-01, bundle
`assets/index-CSqHhdU3.js`: all 6 profiles × 8 scenarios valid, 0 console
issues, 0 gated budget checks in record mode). A third clean re-record
covered the three profiles whose Run B windows were hit by a transient
30 Hz host throttle (see below).

- **BASELINE** = per-profile/per-scenario median of the two recorded
  runs (Run A `2027-01-01T06:43:55Z`, 434.9 s, load 2.77→2.22; Run B
  `2027-01-01T06:51:10Z`, 452.7 s, load 2.22→3.88); bundle sizes
  identical across runs.
  - **Run B splice**: Run B's `desktop-low-1920`, `phone-unthrottled` and
    `phone-throttled` windows were re-recorded on a quiet host (Run C
    `2027-01-01T07:00:22Z`, 223.4 s, load 2.35→1.96) because Run B's
    `phone-throttled` free-roam/pause/gameover/endless windows dropped to
    30 Hz rAF (avg 35–46 fps, p50 30) under a host throttle burst. The
    recorded artifact (`meta.note`) and the calibration script
    (`calibrate-budgets.mjs --val=`) treat that spliced Run B as the
    second baseline run; Run C is also the validation run for those
    profiles.
- **BUDGETS** = frozen gates (plan §2.2 ±3% noise tolerance):
  - `avgFps` / `p50Fps`: median − 3% (min gate), `p95Ms`: median + 3%
    (max gate). No window needed the worst-baseline-run widening in the
    final baseline.
  - Dynamic scene counters (`calls`, `triangles`, `programs`, `textures`,
    `geometries`): worst recorded run + 3%.
  - GC-noisy `heapMB`: worst recorded run + 10% rounded up to 5 MB; HUD
    cadence counters (`hudPerSec`, `gaugePerSec`, `mapPerSec`): worst
    recorded run + 10% (baseline 0 stays 0); `tileRebuildMaxMs`: worst
    recorded run + 10%. "Worst recorded run" spans the baseline pair plus
    validation runs (the clean Run C re-record and the clean gate-mode
    validation run; see Observed noise). Validation runs never change
    `BASELINE` or the fps/frame gates.
  - `long100` max 0 everywhere; `long50` max 0 desktop / max 2 phone
    (§2.2); `renderScale` floor 0.75 desktop-high / 0.6 phone (low n/a);
    Endless `chunkSliceMs` max 5.5 ms desktop (§2.2 2.5 ms budget + 3 ms)
    and 7.11 ms phone-throttled (worst recorded run + 3% under 4× CPU
    throttle; PF-01/PF-05 tighten toward the mobile slice budget).
  - Boot `titleInteractiveMs`: median + 3%.
  - Bundle: JS gzip ≤ 447,885 bytes (baseline 434,839 + 3%), CSS gzip
    ≤ 32,845 bytes (baseline 31,888 + 3%), GLB total ≤ 4,806,063 bytes
    (baseline 4,666,080 + 3%).
  - Hard ceilings: desktop `calls` ≤ 450, `triangles` ≤ 2,500,000.
- Later phases tighten gates only in the phase that earns the headroom,
  with before/after numbers in that phase's handoff.

### Baseline highlights

Full table in [`docs/QA.md`](../QA.md) (§ Performance baseline PF-00).

- Bundle: JS raw 1,502,112 / gzip 434,839 bytes; CSS raw 183,639 / gzip
  31,888 bytes; HTML raw 6,033 / gzip 1,796 bytes; GLB total 4,666,080
  bytes in 5 files (largest 1,005,548).
- Boot title interactive (median): desktop 2.44–2.57 s across tiers and
  viewports, phone unthrottled 2.44 s, phone throttled (4×) 8.88 s.
- Every other frame window in the baseline ran at 60 fps avg /
  p50 59.9 / p95 16.7–16.8 ms except the phone-throttled free-roam
  (47.2 avg, p95 33.4, renderScale 0.75) and gameover (51.3 avg, p95
  33.4) windows; 0 long tasks > 50 ms in every baseline window.
- Free Roam desktop: 349.5–369.5 calls, 1.78–1.80 M triangles, 47
  programs; phone: 268 / 273.5 calls, 1.49–1.51 M triangles.
- Endless: desktop 354–369 calls, 1.08 M triangles, `chunkSliceMs`
  2.7–3.15 ms baseline, `tileRebuildMaxMs` 2.7–2.8 ms; phone-throttled
  `chunkSliceMs` 6.8 ms, `tileRebuildMaxMs` 7.6 ms; phone `renderScale`
  0.75 under 4× throttle, 1 unthrottled.
- Phone-throttled Free Roam: 47.2 avg fps, p95 33.4 ms, renderScale 0.75;
  pause 59.4, endless 58.2, sprint 59.9, ring-tt 60 avg fps.
- HUD cadence baseline: `hudPerSec` ≈ 60 while driving, `gaugePerSec`
  ≈ 24–30/s, `mapPerSec` ≈ 20–23/s; title/garage 0/s.
- Heap: desktop 125–180 MB across scenarios, phone 96–180 MB
  (GC-dependent, hence the +10% rounded-up margin).

### Observed noise and mitigations

- **Host load**: the reference host is shared with desktop apps; load
  average during clean runs was ~2.2–3.9. Runs taken while load rose
  above ~4–5 show 30 Hz rAF windows and 2× tile-rebuild spikes even with
  no code change; `qa:perf` must be run serially on an idle machine.
- **Run B throttle burst (2027-01-01)**: during Run B the
  `phone-throttled` free-roam/pause/gameover/endless windows fell to
  30 Hz rAF (avg 35–46 fps). Run C re-recorded the three affected
  profiles cleanly 9 minutes later; the spliced Run B (Run B with those
  three profiles from Run C) is the baseline artifact, as noted in its
  `meta.note`.
- **GC heap variance**: heap swings ~50 MB between runs (major GC timing),
  hence worst recorded run + 10% rounded up to 5 MB instead of median
  ±3%.
- **Dynamic scene counts / HUD counters / tile timing**: scene counts vary
  ±3–12% between runs (traffic positions, autopilot phase), hence worst
  recorded run + 3%; HUD cadence counters jitter ~±10% and single-tile
  rebuild timing similarly, hence worst recorded run + 10%.
- **Gate-mode validation (2027-01-02, clean run)**: a full gate-mode run
  at load 2.9→2.3 (444.6 s) recorded four values above the initial
  worst-run + 3% margins — `tileRebuildMaxMs` 3.8 ms (desktop-low-1440),
  4.1 ms (desktop-low-1920), 3.9 ms (phone-unthrottled) and `gameover`
  triangles 1,732,300 (desktop-low-1920). Those recorded values were
  folded into the validation runs and the margins for those metrics
  widened to the documented worst recorded run + 10% (tile) / + 3%
  (counts); `BASELINE` and the fps/boot/streaming gates did not change.
- **Host-noise gate runs (not calibration inputs)**:
  - 2027-01-02 11:47 run (load 2.07→5.20 during the run): 20 failures —
    5 boot `titleInteractiveMs` (2.60–2.90 s desktop, 10.56 s phone
    throttled), 12 `phone-throttled` fps/frame windows at 30 Hz rAF,
    `phone-throttled` endless `chunkSliceMs` 7.20 ms vs 7.11,
    `desktop-high-1920` endless `tileRebuildMaxMs` 3.2 ms,
    `desktop-low-1920` gameover triangles 1,726,429 vs 1,711,986 (before
    the margin fold above).
  - 2027-01-02 21:08 run (host load rose to 4–8 with active desktop apps
    and a post-reboot Spotlight burst): 19 failures — 3 boot windows,
    3 `tileRebuildMaxMs` spikes (4.1–4.5 ms), 1 sprint `calls` (273 vs
    270), 12 `phone-throttled` fps/heap/cadence windows at 30 Hz rAF
    (heap 166.1 vs 125 on sprint). Desktop/standard profiles were
    otherwise clean.
  - Both are recorded only as host-noise evidence: the frozen budgets
    still evaluate to 0 failures on the baseline pair and the clean
    validation runs, and a fresh gate run on an idle host is still
    required before merge.

## Gaps vs §2.2 left for later phases (not PF-00 failures)

The frozen baseline freezes today's numbers; the §2.2 target table stays
the phase goal:

- Calls/triangles: desktop Free Roam 349.5–369.5 calls / 1.78–1.80 M
  triangles vs ≤ 400/≤ 2.2 M high and ≤ 300/≤ 1.6 M low targets; phone
  unthrottled 268 calls / 1.49 M (throttled 273.5 / 1.51 M) vs ≤ 180 /
  ≤ 1.2 M → PF-02.
- Phone-throttled Free Roam 47.2 fps avg / p95 33.4 ms and 0.75
  renderScale → PF-01/PF-05.
- Phone-throttled Endless chunk slice 6.8 ms and HUD cadence (map
  20–23/s, gauge 24–25/s) vs mobile tier targets → PF-01/PF-04/PF-05.
- Heap after driving 125–180 MB desktop/phone → PF-04.
- Boot title interactive 2.44–2.57 s desktop (target ≤ 2.0/1.8 s) and
  8.88 s phone-throttled (target ≤ 5.0 s) → PF-04/PF-06.
- Bundle JS gzip 434,839 B / CSS gzip 31,888 B / GLBs 4.67 MB vs
  ≤ 330 KB / ≤ 16 KB / ≤ 5.6 MB targets → PF-03/PF-06.
- Bundle gates were frozen on the 2027-01-01 main (JS gzip ≤ 447,885 B,
  CSS gzip ≤ 32,845 B); RC-04 (JS gzip 435.72 kB / CSS 32.31 kB fits) and
  later phases are checked against those frozen gates.

## Verification

- `node --check scripts/qa-perf.mjs`, `node --check scripts/perf-budgets.mjs`
  pass; `npm run check`, `npm run check:worker`, `npm run test:worker`,
  `npm run build` pass on the branch.
- Record runs (2027-01-01, `--record`, 6 profiles × 8 scenarios, two full
  runs including the spliced Run B + Run C re-record): all scenarios
  valid, 0 console/page issues, 0 gated budget checks (record mode).
- Budget evaluation: the frozen budgets evaluate to 0 failures on the
  baseline pair, the spliced Run B and the clean validation Run C (725 /
  725 / 364 checks); the 2027-01-02 clean gate-mode run records 4 noisy
  values folded into the validation margins as documented above.
- Gate mode (default, frozen budgets): pending a quiet-host run — the
  frozen budgets evaluate to 0 failures on the baseline and validation
  runs above; gate-mode attempts on a busy host (2027-01-02) are recorded
  under Observed noise and are not green.
- Smoke regression: `qa:smoke` on the branch build passes; no behavioural
  code changed (only additive diagnostics/instrumentation), so the full
  local QA matrix is not required for PF-00 beyond `qa:smoke` per plan
  §6.

## Files changed

- `package.json` (`qa:perf` script)
- `scripts/qa-perf.mjs` (new)
- `scripts/perf-budgets.mjs` (new)
- `src/core/perf-debug.ts` (new)
- `src/main.ts` (additive instrumentation + `__HD__.perfDebug()`)
- `src/ui/hud.ts` (additive HUD draw counters)
- `docs/QA.md`, `docs/plans/performance-optimization.md`, `docs/TASKS.md`,
  `docs/STATE.md`, `docs/handoffs/perf-pf00.md`

## Known limits

- Headless Chromium only (no physical phone / real GPU thermal pass;
  covered by PF-05 device checklist). 4× CPU throttle approximates a
  phone CPU; GPU remains host Metal.
- `PerformanceObserver('longtask')` and `performance.memory` are
  Chromium-specific; missing values are reported as FAIL when a budget is
  set.
- Each baseline gate is a freeze, not the §2.2 target; several gates are
  looser than the target until the owning phase tightens them.
- Transient host stalls (30 Hz rAF windows) can fail a gate run even with
  no code change; re-run on an idle machine.
- `BUDGETS.streaming.endless` is present in the shape but empty in PF-00
  because desktop and phone Endless slice gates differ; `chunkSliceMs`
  and `tileRebuildMaxMs` live per profile/scenario.
