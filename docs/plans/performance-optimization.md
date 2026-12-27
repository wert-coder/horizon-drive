# Performance Optimization — future milestone plan

Status: **planned 2026-12-27 from the user's request** ("optimize as much as
possible ... also add in plan accordingly"). Planning only: no game code
changed. Branch: `docs/surroundings-overhaul`. Deliverables: this plan plus
the matching entries in `docs/PLAN.md` (PLAN M10), `docs/TASKS.md` (`PF-*`),
`docs/STATE.md`, `docs/ARCHITECTURE.md`, `docs/QA.md` and links from the
Surroundings Overhaul, HUD/UI/UX Overhaul and Mobile Controls & Maps plans.

Goal: make Horizon Drive as fast, smooth and light as possible on desktop and
phones — more headroom for the Surroundings Overhaul, Road Character and
HUD/UI/UX milestones — **without changing car feel, physics, handling specs,
race rules, saves, world layout or visual identity**.

Hard constraints:

- No new npm dependencies; no runtime network calls or downloaded assets.
- Do not change exported contracts used by `main.ts` without approval; keep
  every QA selector/hook and `__HD__.snapshot()` field working (additive
  fields only).
- Physics determinism and fixed-step behaviour stay identical; optimisations
  are mechanical (same inputs, same outputs) and verified by the handling,
  crash, solid, lanes and race suites.
- Measure first: every phase starts from a recorded baseline and ends with
  before/after numbers in the handoff. No optimisation without a measured
  win; revert changes that only move cost around.
- Allocation-free hot paths stay allocation-free; pooling must not retain
  unbounded memory.
- Budgets are hard gates for later milestones: M6 (surroundings), M8
  (air-time roads), M7/M9 (HUD, touch controls, maps) must fit inside the
  tier budgets this milestone sets.

---

## 1. Current baseline (audited 2026-12-27, W22 worktree — PF-00 re-measures)

| Area | Current state (from source + existing QA) | Cost / risk |
|---|---|---|
| Renderer | three r170 `WebGLRenderer` (`antialias: true`), ACES tone mapping, one shadow-casting key light at **1024²** PCFSoft, PMREM env map; static quality `'low' \| 'high'` | High tier renders 4 composer passes; low bypasses composer |
| High-quality post stack | `EffectComposer`: `RenderPass` → `UnrealBloomPass(0.32, 0.55, 0.82)` (full-res) → SpeedBlur/vignette `ShaderPass` (always in the chain even at zero strength) → `OutputPass` | 3 extra full-screen passes + bloom mip chain every frame, desktop and phone alike |
| Adaptive resolution | High quality only: steps `1 → 0.85 → 0.75` when a ≥ 45-frame / ≥ 1.5 s window averages < 48 fps; 4 s cooldown; never recovers; starts at pixel ratio 1; no devicePixelRatio cap | No upscale/recovery; ignores DPR > 1 for composer scaling (CSS px = native, may be soft on high-DPR phones yet still expensive? PF-00 measures) |
| Quality selection | `low` / `high` setting; no automatic mobile tier; phones default to whatever the setting says | Phones can run the full composer/bloom stack |
| Scene size | Free Roam ~215–330 draw calls; Endless ~330 calls with the 40-car fleet (20 + 20, ~35 visible) and 1.24 M triangles; Ring QA gate ≤ 160 calls / ≤ 220 k tris; showroom ≤ 160 k tris | Budget in PLAN.md: < 450 calls / < 2.5 M tris (desktop) — phones have no separate budget today |
| Streaming | Endless phased chunk builder with `STREAM_BUDGET_MS = 2.5` ms/frame plus outer-tile carve and horizon skirt queues; `TILE_SIZE = 800`; 512-sample canonical pages; terrain built at startup; all on the main thread | Long frame slices on slower CPUs/phones; startup terrain build blocks boot |
| Bundle | Built `dist`: JS **1,257,141 B raw / 356,458 B gzip**; CSS **121,376 B raw / 21,799 B gzip** (`ui.css` 7,283 lines in W22 worktree, `sprint.css` 599 lines; 6,273 lines on pre-W22 `main`) | 1.26 MB JS parse/compile on phones; CSS duplication/bloat |
| Models | `public/models/*.glb`: car/gt 1.41 MB, hatch 0.98 MB, muscle 1.16 MB, trail 1.30 MB (≈ 6.2 MB total) | Loaded/pre-warmed at boot/showroom; memory + parse time |
| HUD / CSS | 54 `backdrop-filter` declarations in `ui.css` + 4 in `sprint.css`; 43 `blur(` in `ui.css` + 4 in `sprint.css`; glass cards blur up to 24 px, Game Over scrim blurs 9 px full-screen; gauge canvas redraw every 33 ms, minimap every 40 ms with cached raster; HUD `update()` writes DOM each frame | GPU composite/blur cost on phones, CPU style recalc in menus/HUD |
| Existing perf gates | `qa:circuit` live Time Trial: fps ≥ 45, p95 ≤ 40 ms, calls ≤ 160, tris ≤ 220 k; `qa:garage` showroom: fps ≥ 45, tris ≤ 160 k; `qa:roads`: streaming slice ≤ budget + 3 ms; `qa:endless` frame checks | Good per-suite gates, but no cross-mode benchmark suite, no bundle/memory/long-task gates |

---

## 2. Measurement & budgets

### 2.1 `qa:perf` — new benchmark suite (lands in PF-00)

`scripts/qa-perf.mjs` (`npm run qa:perf`, Node + Chromium via the repo's
existing `playwright-core`, runs against `npm run preview` on :4173, serial,
idle machine):

- **Scenarios**: boot/title interactive; Free Roam drive (day, 6 s);
  Endless Highway drive across ≥ 2 chunks + a bridge (12 s) with traffic;
  Horizon Sprint run; Horizon Ring Time Trial; Multiplayer lobby is covered
  by `qa:race` (not here); Garage showroom; Pause/Results overlays; Map
  Sheet (once M9/M7 land).
- **Desktop profile**: 1440×900 and 1920×1080, DPR 1, high and low tiers.
- **Phone profile**: Playwright mobile context 390×844, `hasTouch`, DPR 2,
  4× CPU throttle via CDP `Emulation.setCPUThrottlingRate`, auto tier; plus
  an unthrottled run to separate GPU vs CPU costs.
- **Metrics per scenario**: rAF frame deltas (avg fps, p50/p95/p99 frame
  ms, frames > 33 ms and > 50 ms, count of frames), `__HD__.snapshot()`
  `drawCalls` / `triangles` / `renderScale`, `engine.getRenderInfo()`
  programs / textures / geometries, long tasks via `PerformanceObserver`
  (`longtask`), JS heap (`performance.memory`, where available),
  `endless.getState().chunkSliceMs`/budget, HUD/map/gauge draw counters
  (debug hooks added in PF-00), boot timings (`performance.timing` +
  custom marks: script start → first frame → title interactive → world
  ready), and gzip/raw sizes of `dist/assets/*` + `public/models/*.glb`
  read directly from disk.
- **Budgets**: single source of truth `scripts/perf-budgets.mjs` (plain JS
  module imported by `qa-perf`), calibrated in PF-00 from the recorded
  baseline and tightened in later phases. CI-style output: a table of
  metric, budget, measured, delta vs baseline, PASS/FAIL; nonzero exit on
  fail; optional JSON artifact written to the session temp dir (never
  committed).
- **Existing gates stay**: `qa:circuit`, `qa:garage` and `qa:roads` frame/
  slice budgets remain and may be tightened in the same phase that earns
  the headroom.

### 2.2 Initial budgets (PF-00 calibrates; hard ceilings from PLAN.md remain)

| Area | Metric | Desktop High | Desktop Low | Phone (auto tier, 390×844, DPR ≤ 2, 4× CPU throttle) |
|---|---|---|---|---|
| Frame rate | avg / p50 fps | ≥ 58 | ≥ 60 | ≥ 45 (target 60 unthrottled / ≥ 50 on reference phone) |
| Frame time | p95 frame ms | ≤ 20 | ≤ 18 | ≤ 30 |
| Long tasks | > 100 ms during driving (after 2 s warmup) | 0 | 0 | 0; > 50 ms ≤ 2 per 6 s |
| Draw calls | calls (snapshot) | ≤ 400 (hard 450) | ≤ 300 | ≤ 180 |
| Triangles | triangles | ≤ 2.2 M (hard 2.5 M) | ≤ 1.6 M | ≤ 1.2 M |
| Programs / textures / geometries | `getRenderInfo()` | ≤ baseline (target −20% programs) | ≤ high | ≤ baseline phone (target ≤ 22 programs, ≤ 40 textures) |
| Render scale | `renderScale` floor | ≥ 0.75 | n/a | ≥ 0.6, DPR capped ≤ 2 |
| Bloom / post | passes | half-res bloom or cheaper chain | off (direct render) | off |
| Shadow | map size / updates | ≤ 1024², single light | ≤ 1024² or off | ≤ 512² or off (single light, cadence ≤ 30 Hz) |
| Streaming | `chunkSliceMs` | ≤ 2.5 + 3 ms | ≤ 2.5 + 3 ms | ≤ 1.5 + 2 ms; no slice hitch > 50 ms over 60 s Endless |
| HUD / map | DOM writes, canvas draws | DOM only on value change; map ≤ 25/s, gauge ≤ 30/s | same | DOM only on change; compact map ≤ 12.5/s; 0 draws when hidden |
| Boot | title interactive (warm local, preview) | ≤ 2.0 s | ≤ 1.8 s | ≤ 3.0 s unthrottled / ≤ 5.0 s throttled |
| Memory | JS heap after 60 s drive | ≤ 250 MB | ≤ 220 MB | ≤ 150 MB |
| Bundle | JS gzip / CSS gzip | ≤ 330 KB / ≤ 16 KB (from 356 KB / 21.8 KB) | same | same |
| Models | total GLB / critical preload | ≤ 5.6 MB total; ≤ 1.5 MB before title interactive | same | same |

Noise tolerance: ±3% on fps/frame metrics between runs on the same machine;
budgets are asserted on the median of 2 runs (harness does a warmup run).

---

## 3. Quality tiers

Keep the existing `low` / `high` API (`engine.setQuality`, snapshot
`quality`) and add an **Auto** selection that maps device + viewport to a
render tier; Settings → Graphics becomes `Auto (recommended) / High / Low`
(settings UI row lands with M7 Phase 1/3; PF-01 implements the engine side
and `?quality=` debug override):

| Tier | Chosen when | Post FX | Shadows | Resolution / DPR | Scatter / traffic detail | Streaming slice | HUD/map cadence |
|---|---|---|---|---|---|---|---|
| `high` | Auto on desktop-class (fine pointer, ≥ 1024 px, no saveData, GPU not flagged) or user-selected High | Half-res bloom + speed FOV/vignette (speed pass skipped at zero strength) | 1024² single light, PCFSoft (or cheaper PCF), casters pruned | pixel ratio up to min(DPR, 2) with adaptive steps 1 → 0.85 → 0.75 (then 0.6 floor with recovery) | Full (current) | 2.5 ms | map 25/s, gauge 30/s |
| `standard` | Auto on tablets/large phones or user Low on desktop | Direct render (no composer) | 1024² or 512², PCF | DPR cap 1.5, adaptive floor 0.65 | Slightly reduced scatter LOD distances | 2.0 ms | map 15/s, gauge 20/s |
| `mobile` | Auto on coarse pointer + ≤ 820 px (touch), or `?touch=1` | Direct render, no bloom, no speed pass (vignette moved to cheap CSS or removed) | 512² single light at ≤ 30 Hz update, or off if frame budget demands | DPR cap 2 effective (CSS px × min(DPR, 2) capped by pixel budget: 390×844×2² ≈ 1.3 M px), adaptive floor 0.6 with recovery | Reduced nearest scatter density, shorter fade/LOD, lower particle budgets, traffic far LOD | 1.5 ms | compact map ≤ 12.5/s, gauge 20/s, DOM on change only |

All tiers keep identical gameplay: same road, colliders, traffic counts,
lanes, speeds, physics step, AI decisions. Visual differences are LOD,
post-processing, shadow resolution/cadence, scatter density and resolution
scale only (documented in Settings help text).

---

## 4. Workstreams

### W1 — Render pipeline & quality tiers (PF-01)

Findings: the high tier pays for three extra full-screen passes (render to
targets, bloom mip chain, speed pass, output pass) on every device; the low
tier already skips the composer. Adaptive scaling never recovers and ignores
DPR caps.

Actions:

1. Move the speed/vignette pass out of the always-on chain: when
   `speedFxStrength < 0.002` and vignette is at baseline, skip it (render
   straight to `OutputPass` or set `enabled = false`); half-resolution
   `UnrealBloomPass` internal resolution on high (threshold/strength tuned
   to keep the look; screenshot-compare); no bloom on standard/mobile.
2. Adaptive resolution with hysteresis: down-step after ~1.2 s below 50 fps
   (ignore dt > 0.2 s), up-step after ~4 s above 57 fps, cooldown, floor per
   tier (0.6 mobile, 0.75 desktop high); apply consistently to renderer and
   composer pixel ratios; DPR cap per tier.
3. Shadow control: keep one shadow-casting light; per-tier map size (1024 /
   1024 / 512) and update cadence; prune shadow casters (small props,
   windscreen props, distant scenery); keep shadow camera tight around the
   car.
4. Evaluate removing redundant default-framebuffer AA when composer is
   active (render targets carry their own sampling); keep low tier AA and
   visual parity screenshots.
5. Low-tier direct render already bypasses composer — verify it does not
   allocate or run composer resize work; avoid per-frame `Vector2`/closure
   allocations in `render()`/`adapt()`.
6. Fog / camera far plane per tier: mobile cuts far draw distance inside the
   existing fog max so popping stays hidden; no change to gameplay range.

Expected gain: 20–45% frame-time reduction on high, 2–4× on phone GPU work.
Verification: `qa:perf` all profiles, `qa:visual` day/night/garage screenshot
diffs, `qa:circuit`/`qa:garage` gates, `qa:pov` (post look).

### W2 — Scene draw calls and triangles (PF-02)

Findings: ~330 draw calls / 1.24 M triangles on Endless with the 40-car
fleet; repeated small meshes (traffic bodies/wheels/lights, props, lane
paint, outer-tile pieces, horizon skirt sectors) are the main call sources.

Actions:

1. **Traffic fleet**: per-model merged body geometry + GPU instancing for
   wheels/glass that repeat, or a 2-LOD scheme (full GLB ≤ ~60 m, low-poly
   proxy beyond) with pooled instances; traffic visual only — colliders and
   lane AI untouched. Measure the actual draw-call split first (`renderer.info`
   + per-group toggles) before choosing.
2. **Static props/scenery**: merge per-chunk static meshes sharing a
   material; use `InstancedMesh` for repeat families (poles, rails posts,
   trees, rocks, delineators, signs); keep per-chunk budgets and the
   deterministic builders unchanged in output.
3. **Road / terrain**: verify ribbon, shoulder, lane paint, decals and
   terrain tile counts; merge lane paint into the road material vertex
   colours or one geometry per chunk where it does not reduce quality;
   outer tiles/horizon skirt merge and LOD; keep `qa:roads` seam/paint
   invariants.
4. **LOD & culling**: distance-based LOD/imposters for distant trees,
   buildings, poles and traffic; frustum culling already exists — add
   distance culling beyond fog for small props; cap shadow casters.
5. **Ring / showroom**: keep inside existing budgets; trim shadow casters and
   showroom passes if `qa:garage` headroom allows.
6. **Wildlife / FX**: merge wildlife bodies into InstancedMesh groups; cap
   simultaneous skid quads/smoke/fire sprites with pools.

Verification: `qa:perf` (calls/tris per mode), `qa:endless`, `qa:roads`,
`qa:solid` (colliders still match visuals), `qa:lanes`, `qa:circuit`,
`qa:garage`, `qa:visual`, `qa:aaa`.

### W3 — Materials, textures and programs (PF-02/PF-01)

Actions: record baseline `programs`/`textures`/`geometries` per mode in
PF-00; consolidate duplicate materials (traffic paint, glass, tyre, lamp,
scenery families) into shared instances/caches; reduce unique shader
variants (emissive vs non-emissive, vertex-colour standard vs PBR, instanced
variants); keep texture sizes within caps (procedural textures already
small); ensure PMREM environment targets are reused (main + showroom) and
disposed properly on quality switches; add a program-count budget to
`qa:perf` and a rule for M6/M8 (no new programs without orchestrator
approval).

### W4 — Streaming, CPU and GC (PF-04)

Findings: Endless chunk phases, outer-tile carve and skirt sectors are
budgeted at 2.5 ms/frame on every device; terrain build happens before
title; hot loops (car collision, 4-wheel ground sampling via
`heightAt` which queries the road spatial grid, 40-car lane AI, wildlife,
particles, HUD DOM writes) need an allocation audit.

Actions:

1. **Allocation audit**: run the app with Chrome heap sampling / DevTools
   allocation profile (manual, recorded in handoff) in Free Roam, Endless
   and Ring; grep hot paths for `new `, array literals, `.map/.filter/
   .slice`, string concatenation, closures per frame; convert to scratch
   objects/typed arrays. Known candidates: `Terrain.normalAt` default `out`,
   `sampleWheels`/`heightAt` call paths, collision scratch arrays, traffic
   lane lists, particle spawn, HUD text assembly, minimap label strings.
2. **Particle/FX pools**: pool skid quads, smoke/fire sprites, sparks,
   floating drift numbers; cap per-tier counts; reuse buffers.
3. **Chunk build costs**: measure per-chunk build ms phases; cache repeated
   noise/height queries, avoid rebuilding unchanged geometry, reuse
   geometries/materials; adaptive slice by tier (2.5 / 2.0 / 1.5 ms with
   existing +3 ms gate); never start a second phase in a frame that already
   exceeded the budget.
4. **Worker offload (evaluated, gated)**: only if terrain/outer-tile carve
   still blocks on phone after 1–3, move pure geometry/height generation to
   a Vite module worker (no new deps) with transferable typed arrays; keep
   deterministic output byte-identical; fallback to main-thread path if
   workers are unavailable. Do not do this speculatively.
5. **Deferred init**: build terrain/world after first title paint where
   possible (title can show without world ready → faster title interactive),
   pre-warm showroom/models during idle, create audio graph on first user
   gesture, lazy-spawn wildlife after world ready.
6. **GC & memory caps**: bound caches (canonical pages already module-wide,
   trimSamples exists; cap map rasters per mode, texture caches, collider
   grids); dispose geometries/materials on mode transitions; verify heap
   returns near baseline after title↔race↔garage cycles.

Verification: `qa:perf` (long tasks, heap, slice, boot), `qa:endless`,
`qa:roads` slice gate, `qa:lanes` soak, `qa:solid`, `qa:handling`,
`qa:crash` (physics unchanged).

### W5 — HUD, DOM and CSS (PF-03, aligned with M7/M9)

Findings: 58 `backdrop-filter` occurrences (54 `ui.css` + 4 `sprint.css`)
and 47 `blur()` occurrences (43 + 4) drive GPU blur cost over the live 3D
canvas and menus;
HUD `update()` runs DOM writes every frame; gauge/map canvases redraw at
30/25 Hz even when unchanged; `ui.css` is 6–7 k lines of cascade with 45+
media queries.

Actions:

1. **Remove all blur/glass** (the Pit Board direction already does this for
   menus/HUD): flat opaque paper/board fills, solid dim layers instead of
   blurred scrims; `backdrop-filter` count must reach **0**; drop decorative
   box-shadows/gradients from overlays. If M7 Phase 1 has not landed when PF
   runs, PF may land a CSS-only removal pass that keeps selectors/markup.
2. **DOM write gating**: cache last written strings/classes in `hud.ts`,
   `sprint.ts`, `menus.ts`; only touch the DOM when a displayed value/class
   changes; batch class toggles; avoid `innerHTML` per update; throttle
   low-priority text (clock, FPS only when enabled, distance) to 10 Hz.
3. **Canvas caching**: gauge static bezel/tick layer offscreen (already
   `gaugeStatic`), numbers redraw only when speed/gear/boost changes beyond
   quantisation; minimap from cached world raster with redraw gating
   (movement/heading thresholds — shared with M9 compact map: ≤ 12.5/s
   mobile, ≤ 25/s desktop, 0 when hidden); no `shadowBlur` per frame.
4. **DOM pooling**: toast host reuses nodes (no create/destroy per toast);
   menus build once and toggle `hidden`/classes; content-visibility/contain
   on inactive overlays.
5. **CSS slimming**: fold the 45+ media queries into token-driven rules
   during M7 phases; delete dead selectors from old glass styles; single
   `ui.css` target ≤ 100 KB raw / ≤ 16 KB gzip; animations limited to
   transform/opacity; `prefers-reduced-motion` respected.
6. **Instrumentation**: `__HD__.perfDebug()` exposes HUD update count, DOM
   write count, gauge draws, map draws, map cache builds/hits (extend
   `MapDebug` minimally); `qa:perf` asserts cadence budgets.

Verification: `qa:perf`, `qa:mobile`, `qa:ui` (new, M9/M7), `qa:visual`,
`qa:roads` (MapDebug), `qa:pov`, `qa:damage`, `qa:aaa`, `qa:race`.

### W6 — Boot, bundle and assets (PF-06)

Findings: JS 356 KB gzip / 1.26 MB raw; CSS 21.8 KB gzip; models ≈ 6.2 MB.

Actions:

1. **JS size audit**: inspect the built bundle composition (manual check of
   `dist/assets/index-*.js` + Vite build stats; no new deps): confirm
   tree-shaken three imports (`three/examples/jsm` only for used passes),
   remove dead code/exports, review large procedural tables, ensure source
   maps off in production, keep minification.
2. **Boot ordering**: first paint/title without waiting for world terrain/
   models; preload only the selected vehicle model (≤ 1.5 MB) before title
   interactive; idle-warm the other models and the showroom (`compileShowroom`)
   after title paint; defer audio graph + wildlife + garage preview until
   needed.
3. **GLB diet (Blender tooling, coordinate with fleet realism)**: audit
   vertex/primitive counts and material slots from `tools/blender/*`; weld
   vertices, drop interior/duplicate parts, quantise/compress buffers if
   loadable with existing GLTFLoader (no new runtime deps; no Draco unless
   approved), target ≤ 5.6 MB total with no visible regression at gameplay
   distance; record per-model sizes in `qa:perf`.
4. **CSS**: covered in W5; `qa:perf` tracks gzip sizes.
5. **Caching**: confirm hashed asset names + immutable cache headers in
   `public/_headers` (existing); no runtime network beyond current paths.

Verification: `qa:perf` boot/size metrics, `qa`, `qa:garage`, `qa:visual`,
`qa:aaa`, `qa:mobile`, `qa:pov` (model quality unchanged).

### W7 — Phone tier & physical-device verification (PF-05)

Actions: auto-tier heuristic (coarse pointer / `?touch=1` / small viewport
→ `mobile`; `saveData`/`deviceMemory <= 4` → `standard`/`mobile`; never
downgrade a user's explicit High), tier caps from §3, Playwright
CPU-throttled profile in `qa:perf`, orientation/resize re-layout without
leaks, battery/thermal sanity pass on a physical phone (notes in handoff;
frame pacing over 10 minutes, warm device), and a documented manual
checklist (title load time, 2-minute Endless drive, Sprint, Ring TT, MP
race, garage).

---

## 5. Interaction with other milestones

- **M6 Surroundings**: PF-00 must land before SO-01 so the baseline exists;
  every SO phase runs `qa:perf`. M6's new props/buildings obey the tier
  draw-call/triangle/program budgets (no new programs; city towers instanced
  /merged; low-quality density caps already in the M6 plan).
- **M7 HUD/UI/UX & M9 Mobile**: Pit Board removes glass blur and compacts
  the DOM; M9 map budgets (DPR cap 2, 80 ms throttle, 0 draws hidden) are
  the target for W5. PF-03 and UIX-01/02 should land in the same wave to
  avoid touching `ui.css` twice.
- **M8 Air-Time Roads**: new embankments/decals/signs are merged, reuse
  materials, add 0 programs and stay inside the per-mode call/triangle
  caps; RC phases run `qa:perf`.
- **M11 Rendering & Visuals Overhaul** (`docs/plans/rendering-visuals-overhaul.md`,
  tasks `RV-00…RV-06`): consumes PF-00/PF-01/PF-02 outputs rather than
  replacing them — RV-00 freezes the tiered composer/depth contract,
  RV-01 builds procedural instancing on PF-02's merged/instanced families,
  RV-02 applies PBR material/texture sets within the PF-00 texture/program
  counts, RV-03 reuses half-res bloom, RV-04 shares the composer depth
  texture, RV-05 merges grading into `OutputPass`. M11 adds no tier work
  to `standard`/`mobile` and must pass `qa:perf` every phase; PF-01 should
  merge before RV-00 and PF-02 before RV-01 so builders are not edited
  twice.
- **v0.8.0 / W22**: no protocol/worker changes; ring/race budgets untouched.

Recommended order after v0.8.0: **speed FX fix → PF-00 (baseline harness)
→ RC (M8) with `qa:perf` gates → SO (M6) → PF-01 → RV-00 → PF-02 →
RV-01…RV-06** (UIX/MB + PF-03/05/06 in step/interleaved). Pure performance
phases PF-01…PF-06 can be pulled earlier whenever a milestone needs the
headroom.

---

## 6. Phases

Every phase: feature branch from the default branch (or agreed base),
`npm run check`, `npm run check:worker`, `npm run build`, `qa:perf` + the
listed suites, full serial local QA matrix before merge approval, docs +
handoff updates with before/after tables. Do not merge to `main` or deploy
without approval.

| Phase | Scope | Key deliverables | Exit criteria | Required QA |
|---|---|---|---|---|
| **PF-00 — Baseline, harness & budgets** | Measurement only | `scripts/qa-perf.mjs`, `scripts/perf-budgets.mjs`, `npm run qa:perf`; `__HD__.perfDebug()` + snapshot timing counters (additive, no behaviour change); baseline recorded for every scenario/profile incl. bundle + model sizes and boot timings; budgets table in this doc calibrated from real numbers | Harness runs deterministically twice within noise on an idle machine; baseline table committed to `docs/QA.md`; budgets frozen as gates | `qa:perf` (baseline + budgets green at baseline), `qa` smoke; full matrix not needed beyond confirming no regression (docs/harness only) |
| **PF-01 — Render pipeline & quality tiers** | Composer/bloom/speed pass, adaptive resolution with recovery, DPR caps, shadow sizing/cadence/casters, tier definitions + Auto detection + engine `setQuality` mapping, `?quality=`/`?tier=` debug | Tier table implemented in `engine.ts` (+ minimal wiring); `low`/`high` snapshot compatibility; no look regression at high | Desktop high p95 ≤ 20 ms / ≥ 58 fps; phone profile ≥ 45 fps throttled; bloom off on standard/mobile; adaptive floor/recovery works and is covered by QA; visual screenshots approved | `qa:perf`, `qa:visual`, `qa:garage`, `qa:circuit`, `qa:pov`, `qa:aaa`, `qa:mobile`; full matrix |
| **PF-02 — Scene draw calls, triangles, materials** | Traffic fleet batching/LOD, static prop/scenery merge+instancing, road/terrain/skirt merges, culling, shadow casters, material/program consolidation, FX pools | Draw calls/triangles per mode inside §2.2 budgets; program/texture counts reduced; zero visual/collider regressions; Ring/showroom budgets hold | All scenario call/tri budgets pass both desktop and phone profiles; `qa:solid`/`qa:roads`/`qa:lanes`/`qa:circuit`/`qa:garage` invariants pass; screenshots reviewed | `qa:perf`, `qa:endless`, `qa:roads`, `qa:solid`, `qa:lanes`, `qa:circuit`, `qa:garage`, `qa:visual`, `qa:aaa`, `qa:mobile`; full matrix |
| **PF-03 — HUD, DOM & CSS** | Remove all blur/backdrop-filter; DOM write gating; canvas/gauge/map caching + cadence; toast/node pooling; CSS trim; instrumentation counters | `backdrop-filter` count = 0; HUD DOM writes only on change (counter proves it); map/gauge cadence within tier budgets; CSS gzip ≤ 16 KB target; menus/HUD visuals still Pit Board-correct | Counters show cadence within §2.2; screenshots match the flat board/paper direction; no selector regressions | `qa:perf`, `qa:mobile`, `qa:ui` (when present), `qa:visual`, `qa:roads`, `qa:pov`, `qa:damage`, `qa:sprint`, `qa:race`, `qa:aaa`; full matrix |
| **PF-04 — Streaming, CPU & GC** | Allocation audit + fixes in hot paths, FX/node pools, chunk build optimisations, tiered slice budgets, deferred init (terrain/showroom/audio/wildlife), cache bounds/disposal, worker offload only if gated need remains | Long tasks in driving = 0 > 100 ms (desktop) / ≤ 2 > 50 ms (phone); `chunkSliceMs` within tier budgets; heap within budgets and stable across mode cycles; physics/collision determinism unchanged | §2.2 streaming/long-task/heap budgets pass in `qa:perf`; handling/crash/lanes/solid/roads suites unchanged; Endless 60 s soak clean | `qa:perf`, `qa:endless`, `qa:roads`, `qa:solid`, `qa:lanes`, `qa:handling`, `qa:crash`, `qa:circuit`; full matrix |
| **PF-05 — Phone tier & device pass** | Auto mobile tier caps validated under CPU throttling, orientation/resize stability, physical phone thermal/battery pass, Settings → Graphics `Auto/High/Low` row wired with M7, manual device checklist | Phone profile meets §2.2 budgets on harness + reference device; checklist recorded in handoff; Settings change persists and applies live | Phone budgets pass with margin; no stuck layout/input after resize/orientation; tier switch has no memory leak | `qa:perf`, `qa:mobile`, `qa:ui` (when present), `qa:garage`, `qa:circuit`, `qa:race`, `qa:sprint`, `qa:endless`, `qa:visual`; full matrix |
| **PF-06 — Boot, bundle, assets + guardrail rollout** | Bundle audit/tree-shake, boot ordering (title first, active model preload, idle warm, deferred audio), GLB diet in Blender tooling if wins hold visually, final CSS trim, freeze budgets in `perf-budgets.mjs`, add `qa:perf` to every future phase/release checklist, docs/handoff/release prep | Boot, bundle and model budgets pass; `docs/QA.md`/`ARCHITECTURE.md`/`STATE.md` updated; `qa:perf` listed as required gate everywhere; release prep per `docs/RELEASES.md` | Full local matrix green with 0 console issues; `qa:perf` all profiles green with recorded before/after; live QA green after approved deploy | Full serial local matrix incl. `qa:perf`, `qa:race`, `qa:ui`; live QA after approval |

---

## 7. Risks and mitigations

| Risk | Why it hurts | Mitigation | Verification |
|---|---|---|---|
| Optimisations change handling/physics feel | Core product regression | Mechanical changes only; fixed-step/physics untouched; handling/crash/solid/lanes/circuit suites every phase | `qa:handling`, `qa:crash`, `qa:circuit`, `qa:lanes`, `qa:solid` |
| Visual regressions from cheaper post/LOD | Look degrades | Screenshot diffs at high tier against baseline; tier changes limited to standard/mobile; tuning reviewed in `qa:visual` | `qa:visual`, `qa:garage`, manual review |
| Phone "auto" downgrades too aggressively | Users on capable phones get low detail | Conservative auto heuristic (viewport/pointer/memory hints only), explicit High always honoured, `?tier=` override, Settings row explains tier | `qa:perf` phone profile + `qa:mobile` + manual device pass |
| Measurement noise / host load | Flaky gates | Serial runs, warmup pass, median of 2, ±3% tolerance, ignore tab-switch frames > 0.2 s; budgets calibrated in PF-00 | `qa:perf` rerun stability check |
| Draw-call merging breaks colliders/visual parity | `qa:solid`/`qa:roads` failures | Merges only for visuals; collider emission stays from the same transforms; incremental per-family changes | `qa:solid`, `qa:roads`, `qa:circuit`, `qa:lanes` |
| Worker offload complexity / determinism | Hard bugs for marginal gain | Gated on measured need after PF-02/04; deterministic typed-array outputs; main-thread fallback path | `qa:perf`, `qa:endless`, `qa:roads` |
| Perf work conflicts with M6/M7/M8/M9 edits | Merge churn | PF-00 harness first; `qa:perf` gates in every later phase; PF-03 scheduled with UIX-01/02; PF-02 coordinate with M6 prop builders; PF-06 GLB work after fleet realism is merged | Handoffs + phase matrices |
| Budgets become stale after features grow | Silent regressions | Budgets live in `scripts/perf-budgets.mjs`; new milestones must justify budget changes in their handoff (tighten or explicitly re-approve) | `qa:perf` in every phase/release checklist |

---

## 8. Decisions recorded (2026-12-27)

1. **Measure first**: PF-00 builds `qa:perf` + budgets and records the
   baseline before any optimisation code lands; "optimize as much as
   possible" means measurable wins against the §2.2 budgets with unchanged
   feel/rules/visual identity.
2. **Three tiers, Auto by default**: `high` / `standard` / `mobile`, mapped
   from Auto heuristics or the Settings Graphics choice (`Auto / High /
   Low`, preserving existing `low`/`high` API/snapshot semantics). Tier
   differences are post-FX, shadows, resolution scale/DPR, LOD/scatter and
   update cadence — never gameplay.
3. **Hard ceilings stay**: < 450 draw calls / < 2.5 M triangles desktop;
   phones get their own stricter caps (§2.2: ≤ 180 calls / ≤ 1.2 M tris,
   bloom off, compact map ≤ 12.5/s, slice 1.5 ms). Budgets live in
   `scripts/perf-budgets.mjs`.
4. **Remove all blur/glass** (`backdrop-filter` = 0, drop decorative blur
   scrims) in line with the Pit Board direction; flat fills only.
5. **Allocation-free hot paths and pools** for FX/smoke/skid/wildlife; no
   per-frame DOM writes when values did not change; canvas redraw gating.
6. **Deferred boot**: title interactive before full world/model warm-up;
   only the active vehicle model preloaded; idle-warm showroom and other
   models; audio graph created on first gesture.
7. **Worker offload is conditional** (only if measured CPU build cost still
   exceeds phone budgets after cheaper fixes).
8. **Guardrail rollout**: `qa:perf` becomes a required gate in every later
   milestone phase, the release checklist and the full serial matrix.
9. **Approval status**: planning only; PF-00 can start on a feature branch
   after v0.8.0 (or alongside early M6/M8 work), with each phase requiring
   the listed QA plus the full serial matrix before merge approval.
