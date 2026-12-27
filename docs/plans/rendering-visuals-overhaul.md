# Rendering & Visuals Overhaul — future milestone plan

Status: **planned 2026-12-27 from the user's request** ("add: procedural
instancing; pbr texture; emissive bloom; volumetric light; and finally color
grading; make it in proper documented plan"). Planning only: no game code
changed. Branch: `docs/surroundings-overhaul`. Deliverables: this plan plus
the matching entries in `docs/PLAN.md` (PLAN M11), `docs/TASKS.md` (`RV-*`),
`docs/STATE.md`, `docs/ARCHITECTURE.md`, `docs/QA.md`, and links from the
Surroundings Overhaul (M6), HUD/UI/UX (M7), Road Character & Air-Time (M8),
Mobile Controls & Maps (M9) and Performance Optimization (M10) plans.

Goal: make Horizon Drive look richer, more grounded and more cinematic at
speed and at night — procedural world dressing that looks hand-placed, real
surface materials, lights that bloom with intent, atmospheric light in fog
and sun, and a cohesive final colour grade — **without changing car feel,
physics, race rules, saves, world layout, colliders, lanes or gameplay**.

Prerequisite: the approved speed FX fix (depth-aware background motion blur
+ reworked multi-layer wind streaks) lands first. M11 keeps that pass and
the wind system as the RV-00 baseline and must not regress them.

Hard constraints:

- No new npm dependencies; no runtime network calls, downloaded textures,
  HDRIs, LUTs or models. Every texture, mesh variation and LUT is generated
  in code from deterministic seeds.
- Preserve every exported contract, QA selector/hook, `__HD__` hook and
  snapshot field (additive fields/debug hooks only). `worker/*`, `src/net/*`,
  `src/shared/race-rules.ts`, physics and save formats stay untouched.
- M6/M8 own world geometry, environment ids/weights and collider emission.
  M11 is visual only: it shades, instances, lights and grades what those
  milestones emit. Colliders, transforms and counts never change.
- M10 quality tiers and budgets are authoritative: `high` is the only tier
  with the composer; `standard` and `mobile` render directly with **no
  bloom, no volumetric pass and no colour-grade pass** (M10 tier table stays
  intact). Everything M11 adds must fit `qa:perf`, `scripts/perf-budgets.mjs`
  and the hard ceilings in PLAN.md.
- Hot paths stay allocation-free: no per-frame `Vector3`/`Color`/closure
  creation, no per-frame material or geometry churn, no per-frame CPU LUT
  rebuilds. Caches are bounded and disposed on tier/mode transitions.
- Tier differences are visual only (density/LOD/texture size/post passes);
  they never change layout, colliders, physics, traffic counts/speeds,
  timing or rules. Prefer built-in instancing/colour paths over new shader
  programs; any new shader program needs a measured budget justification in
  the phase handoff.
- Accessibility: respect `prefers-reduced-motion` / M7 reduced-motion for
  pulsing light effects and any animated grain; grading keeps text/HUD
  readable (HUD is DOM, outside the WebGL grade).

---

## 1. Current baseline (audited 2026-12-27, W22 worktree + speed FX pending)

| Area | Current state (source + existing QA) | Gap / opportunity |
|---|---|---|
| Renderer | three r170 `WebGLRenderer` (`antialias: true`), `ACESFilmicToneMapping`, exposure 1.05, PCFSoft shadow, PMREM environment; one shadow-casting sun + hemi + sky dome/fog | No HDR-aware artistic control; exposure fixed; grade is ACES only |
| Post stack (`high`) | `EffectComposer`: `RenderPass` → `UnrealBloomPass(0.32, 0.55, 0.82)` (full-res) → `SpeedBlurShader` `ShaderPass` (radial edge blur + vignette) → `OutputPass`; low/direct tiers bypass | M10 PF-01 makes bloom half-res, skips speed pass at zero strength, and introduces tiers; M11 must layer on that pipeline, not replace it. Speed FX fix upgrades the speed pass to depth-aware background motion blur |
| Procedural textures | Existing tileable `CanvasTexture`s: terrain albedo/normal/roughness (512²), road asphalt/roughness/gravel/concrete, props signs/billboards/clock/plaza/water tower/flag/facade atlases | Many buildings/props/rails/rocks/farm/coast pieces use flat colours; no unified PBR library (albedo + normal + roughness/metalness/AO), no tier-sized cache/disposal contract |
| Materials / programs | Mostly shared `MeshStandardMaterial`/`MeshPhysicalMaterial`; W19b consolidated some; ~123 material constructor sites across world/vehicle/core; GLB paint uses physical clearcoat | Material instances are created in many builders; PBR maps must reuse shared materials/cached program variants and keep program/texture counts inside M10 budgets |
| Instancing | Chunked `InstancedMesh` collectors for nature (one per cell/material), endless rails/piers/lamps/signs/trees/bushes, circuit lamps, wildlife; `setColorAt` already used | No reusable procedural-instancing descriptor contract, no per-instance variation/LOD vocabulary shared by M6/M8 families; M10 PF-02 owns base draw-call reduction/merging |
| Emissive / bloom | 82 emissive references: headlights 0.9–4.3, brake 0.7–4.3, reverse 2.8, boost 4.5, traffic lamps 1.6–4.3, street lamp heads 2.4, windows/neon 3.0, sprint beacon additive 0.62/0.28 | One static bloom config for day/night; sprint beacon blows out within ~50 m at night; no time-of-day/environment-aware bloom or emissive clamping/registry |
| Volumetric light | None. Fog is `FogExp2` tinted by sky; headlights are two `SpotLight`s; street lamps use a small `PointLight` pool; no sun shafts, headlight cones, lamp beams or scattering | High tier has free visual headroom for a cheap screen-space sun/fog scatter + a small pooled additive beam layer; must stay tier-gated |
| Colour grading | ACES tone mapping + exposure 1.05, sky/fog palettes for day/night/sunset; no LUT, lift/gamma/gain, temperature/tint, contrast/saturation, grain or per-environment/mode mood | M6 environment blends + time-of-day are ready inputs for a data-driven grade; needs one merged output pass and careful neutral-match validation |
| Existing gates | `qa:visual` (20 hero screenshots), `qa:aaa`, `qa:pov`, `qa:garage`, `qa:circuit`, `qa:roads`, `qa:mobile`, `qa:perf` (M10), `qa:sprint`, `qa:endless` | No render-specific contract suite or renderer budgets yet; M11 adds `qa:render` + `scripts/render-budgets.mjs` |

---

## 2. Architecture and module contracts

New modules live under `src/render/` so M11 code is isolated from world
builders and can be reviewed/tested independently:

- `src/render/procedural-textures.ts` — deterministic tileable PBR texture
  generator and cache. Surface kinds (initial list, extendable without new
  programs): `asphalt` (highway/road/connector variants), `concrete`,
  `gravel`, `dirt`, `grass`, `soil`, `rock`, `sand`, `farmland`,
  `painted-metal`, `brushed-metal`, `brick`, `stucco`, `roof`, `wood`.
  Each set emits albedo, tangent-space normal (from a seeded height field),
  and a packed ORM map (R = AO, G = roughness, B = metalness) so one texture
  feeds `aoMap`/`roughnessMap`/`metalnessMap`; no downloaded assets, no
  `Math.random`, periodic/wrapped noise for seamless tiling, mipmaps +
  tier-capped anisotropy. Cache key `kind|seed|size`; returns shared
  `TextureSet` with `disposeSet()`; generation runs on demand during mode
  setup/idle (never per frame) and is measured against M10 boot budgets.
- `src/render/material-library.ts` — shared material cache keyed by
  `surface|tint|roughnessBand|envKey`; binds texture sets, normal scale,
  repeat, roughness/metalness/AO, vertex/instance colour and M6 palette tint
  colours. Returns the same material instance for the same key, supports
  `disposeUnused()` when tiers/environments change, and falls back to the
  current flat material if a texture fails to build. It must not clone
  materials per prop or add new shader programs beyond the existing
  Standard/Physical variants.
- `src/render/instancing.ts` — `ProceduralInstanceLayer` registry and
  descriptor contract `{family, geometryKey, materialKey, transform, scale,
  yaw, tint, variationSeed, cellKey, solid, lodDistances}`. Layers are built
  per world chunk/cell from deterministic seeds supplied by M6/M8 builders;
  variation uses the built-in `instanceMatrix` + `instanceColor` path so no
  new shader programs are introduced. Near solid instances are always drawn
  on every tier; tiers only thin decorative/far scatter. Rebuilds happen on
  chunk swap/buffer switch (M6 double-buffer) with pooled capacities and no
  steady-state per-frame allocations.
- `src/render/emissive.ts` — emissive registry + bloom schedule: profiles
  `{material(s), day, night, boost, clamp, priority}` and a schedule that
  maps time-of-day/night factor + M6 environment weights to existing
  `UnrealBloomPass` parameters (half-res from PF-01) and material emissive
  intensities. Updates only when inputs cross a small hysteresis threshold
  (no per-frame material churn); hard-clamps HDR emissive values to prevent
  blowouts (including the Sprint beacon night hotspot).
- `src/render/volumetric.ts` — high-tier volumetric light: (a) half-res
  screen-space sun/fog scattering pass using reconstructed depth rays,
  fixed low-tap march (≤ 12 taps), occlusion/sky masking, fog/sun
  visibility and M6 palette tint, fading to zero when the sun is off-screen
  or fog is negligible; (b) a bounded pool of additive soft-edged beam
  meshes for headlight cones in fog/night and selected nearby street lamps
  (no new real PointLights/SpotLights). Shares the composer depth texture
  already needed by the depth-aware speed FX pass where available; if not
  present, RV-04 adds one shared `DepthTexture` to the high-tier composer
  target (no extra scene render). Disabled on `standard`/`mobile`.
- `src/render/color-grade.ts` + `src/render/presets.ts` — data-driven grade
  presets (temperature/tint, exposure offset, contrast, saturation,
  black/white point, lift/gamma/gain, shadow/highlight tint, vignette,
  static grain, strength) keyed by M6 environment id and time-of-day bucket
  plus optional mode modifier. LUTs (16³ default, 32³ optional if budget
  allows) are baked once from presets into a `DataTexture` strip/3D texture,
  cached; the shader blends the active environment weights and day/night
  buckets directly (no CPU LUT rebuild per frame). The grade replaces the
  stock `OutputPass` with one `OutputGradePass` doing ACES tone mapping +
  sRGB conversion + LUT in a single pass (so pass count does not increase);
  neutral preset must match stock OutputPass within screenshot tolerance.
- `src/render/debug.ts` (wired to `__HD__.renderDebug()`) — additive debug
  snapshot: tier, pass enabled flags/order, bloom params/night factor,
  volumetric taps/beam count, grade preset/weights/LUT size, instanced
  layers/instances, texture/material cache counts/hits/disposals, program
  count, and per-frame allocation counter where practical. `qa:render`
  asserts these; existing `__HD__` and snapshot fields stay unchanged.

Per-world integration is deliberately thin: world builders ask the material
library for a surface material and the instancing registry for a layer;
`src/core/engine.ts` owns composer/passes and exposes `setRenderTier`/
wiring hooks; `src/main.ts` feeds M6 environment weights and sky/night
factor into the render modules (no gameplay logic there). Speed FX
(`speed-wind.ts` + its pass) remains its own lane.

---

## 3. Tier matrix and render budgets

All rows inherit M10 §3; M11 adds no composer/tier work to `standard` or
`mobile` and must pass `qa:perf` on every phase.

| Feature | `high` | `standard` | `mobile` |
|---|---|---|---|
| Procedural instancing | Full density + per-instance variation + distance LOD | Slightly reduced far decorative scatter; near solid identical | Reduced nearest decorative scatter, shorter fade/LOD; all near solid present |
| PBR texture sets | Hero surfaces up to 1024² (roads/terrain/near facades), 512² default; anisotropy ≤ 8 | 512² cap; anisotropy ≤ 4 | 256² cap (hero roads/terrain 512² only if phone budget allows); anisotropy ≤ 2 |
| Emissive bloom | Existing `UnrealBloomPass` (half-res per PF-01) with day/dusk/night + environment params; no extra pass | Off (direct render); emissive albedo values still read at night | Off (direct render) |
| Volumetric light | Half-res low-tap scatter pass + bounded additive beam pool (headlights, nearby lamps) + tuned beacon halo | Off | Off |
| Colour grading | Single `OutputGradePass` merged with tone mapping/output (pass count unchanged vs `OutputPass`) | Off; stock ACES + M6 palette | Off; stock ACES + M6 palette |
| Speed FX (baseline) | Approved depth-aware background motion blur + reworked wind streaks; skipped at zero strength per PF-01 | Unchanged from M10 tier definition | Unchanged from M10 tier definition |
| Post passes (`high`) | `RenderPass → Bloom (half-res, additive) → [Volumetric additive] → [Speed FX when active] → OutputGradePass` (exact order frozen in RV-00 after merging speed FX/PF-01; RV-04 must not re-order speed FX) | None (direct render) | None (direct render) |

Budgets are frozen in `scripts/render-budgets.mjs` (consumed by `qa:render`)
and must agree with `scripts/perf-budgets.mjs` (M10):

- No net increase over M10 §2.2 in draw calls/triangles/programs/textures
  after PBR/instancing; PBR texture sets share packed ORM maps and are capped
  per tier. New programs require an explicit handoff justification and stay
  inside the tier program budget (`high` target −20% programs vs baseline;
  phone ≤ 22 programs / ≤ 40 textures unless PF-00 baseline was lower).
- Frame budgets stay M10 §2.2: desktop high ≥ 58 avg/p50 fps, p95 ≤ 20 ms;
  phone auto tier ≥ 45 fps at 4× CPU throttle, p95 ≤ 30 ms; zero long tasks
  > 100 ms desktop / phone budget; heap limits unchanged. If a post pass
  threatens the gate, reduce taps/resolution or drop it before touching the
  tier table.
- Texture generation/build times, layer rebuild slice times and cache
  disposal are recorded in `qa:render`/`qa:perf`; no steady-state per-frame
  allocations or cache growth across mode cycles.
- At most +1 high-tier post pass maximally (volumetric scatter); bloom and
  colour grade add zero passes (bloom exists; grade merges into output).
  Scatter/grade/beams fade to disabled when conditions are not met (e.g.
  volumetric off when fog/sun contribution ≈ 0, speed pass skipped at zero
  strength per PF-01).

---

## 4. Workstreams

### RV-01 — Procedural instancing (`src/render/instancing.ts`)

1. Implement the descriptor/layer contract, deterministic per-cell builders,
   pooled capacities, chunk-swap rebuilds, `instanceMatrix` + `instanceColor`
   variation (scale, yaw, hue/value tint), and tier density/LOD rules.
2. Adopt M10 PF-02's merged/instanced families rather than duplicating
   them. Where PF-02 already batches a family, add the descriptor/variation/
   LOD layer on top; where it does not (new M6/M8 families), provide the
   instancing path. Sequence after PF-02 lands to avoid touching the same
   builders twice; if a phase needs both, reserve builder files to PF-02
   and only call the new registry from there.
3. First families: foliage/trees/bushes/grass tufts, rocks, rails/delineator
   posts, street lamps (post + head), signs, city props (towers/storefront
   modules/planters), farmland (hay bales/fence lines), coast (posts/rocks),
   desert (rocks/shrubs). Solid instances keep exact transforms/colliders
   from the authoritative builder descriptor; tiers never remove near solid
   visuals.
4. Measure calls/tris and per-frame allocation; keep updates on chunk swap
   only. Add debug layer/instance counters.

Verification: `qa:render` (determinism, density/tier matrix, near-solid
parity, cache/dispose), `qa:perf`, `qa:solid`, `qa:surroundings`, `qa:endless`,
`qa:roads`, `qa:lanes`, `qa:visual`, `qa:mobile`, `qa:aaa`.

### RV-02 — PBR textures (`procedural-textures.ts` + `material-library.ts`)

1. Build seeded tileable albedo/normal/ORM generators for the §2 surface
   families; verify seamless tiling, mipmaps, tier sizes and anisotropy
   caps, and stable hashes across reloads. Bake/test normal maps from height
   with correct green-channel convention; keep metalness 0 for non-metals so
   materials read as PBR rather than shiny plastic.
2. Material library cache and disposal; apply to roads (asphalt, concrete,
   gravel), terrain detail (grass/soil/rock/sand/farmland), props/buildings
   (brick/stucco/roof/wood/metal), rails/street furniture (painted/brushed
   metal), and M6/M8 new surface families. Keep existing sign/billboard/
   clock/plaza/water-tower/flag canvas textures and GLB vehicle materials
   untouched (vehicle paint remains physical clearcoat from fleet realism).
3. Environment tinting: M6 palette colours modulate material tint/roughness
   bias without regenerating textures per environment; cache materials per
   key; avoid per-instance material clones (use instanceColor).
4. Track texture counts/bytes/programs in debug output; establish that tier
   switches dispose replaced sets/materials and return memory near baseline.

Verification: `qa:render` (texture determinism/hash, cache keys, slot
wiring, near-white pixel sanity, program/texture budgets, disposal),
`qa:perf`, `qa:visual`, `qa:garage`, `qa:pov`, `qa:endless`, `qa:roads`
(seam/paint invariants), `qa:surroundings`, `qa:mobile`, `qa:aaa`.

### RV-03 — Emissive bloom (`emissive.ts` + bloom schedule)

1. Register existing emissive families (vehicle headlights/brake/reverse/
   boost, traffic lamps, street lamp heads, night window/neon materials,
   sprint beacon) with per-profile day/night/boost levels and clamps; drive
   values from the registry on change instead of scattering ad-hoc updates.
2. Schedule the existing high-tier bloom pass by time-of-day/night factor +
   M6 environment weights: subtle daylight bloom, stronger dusk/night
   threshold/strength with smooth blends and hysteresis; keep bloom half-res
   per PF-01 and never add passes. Clamp HDR emissive and tune the Sprint
   beacon so it stays visible but no longer blows out within ~50 m at night.
3. Ensure `standard`/`mobile` skip bloom/emissive post entirely (direct
   render) while emissive colours remain readable; keep the DOM HUD outside
   WebGL bloom. Add debug fields (params, night factor, clamped count).

Verification: `qa:render` (tier bloom matrix, smooth transitions, emissive
clamps, pass count, luminance sanity), `qa:visual` (day/night/sunset/sprint
shots), `qa:sprint`, `qa:circuit`, `qa:garage`, `qa:pov`, `qa:perf`,
`qa:mobile`.

### RV-04 — Volumetric light (`volumetric.ts` + composer wiring)

1. Confirm the composer depth contract and pass order frozen in RV-00
   (shared depth texture from the speed FX pass/PF-01 high-tier target;
   no extra scene render). Insert additive fog/sun scattering before the
   speed FX pass (or integrate with it if that is the frozen contract) and
   verify speed FX software/wind shots stay unchanged.
2. Screen-space scatter: half-res low-tap (≤ 12) ray-march toward the sun
   screen position using linear depth/sky mask, modulated by sun height,
   fog density, view-sun alignment and M6 palette; fade to zero when
   inactive; blue-noise/dither to hide banding; no per-frame allocations.
3. Local beams: pooled additive cone meshes with vertex-alpha/soft depth
   fade for headlight cones at night/fog and selected near street lamps;
   cap count by tier/budget, no new real lights, respect reduced motion for
   pulsing elements. Disabled on standard/mobile.
4. Measure GPU cost against `qa:perf` p95/fps; fall back to fewer taps or
   local beams only if the high-tier budget is threatened.

Verification: `qa:render` (enable/disable conditions, tier gating, resize/
NaN/black-frame guards, beam caps, pass order/debug fields), `qa:perf`,
`qa:visual` (day/sunset/fog/night shots incl. `05-road-speed`/`05b-boost`),
`qa:pov` (no beam/driver obstruction), `qa:endless`, `qa:sprint`,
`qa:circuit`, `qa:mobile`.

### RV-05 — Colour grading (`color-grade.ts` + `presets.ts`)

1. Author bounded grade presets per M6 environment + time-of-day bucket
   (+ optional mode modifier) with a **neutral** preset that reproduces
   current output; validate LUT anchor colours, monotonicity, determinism
   and clamped ranges in `qa:render`.
2. Bake cached LUT textures once per preset; sample/blend active environment
   weights and day/night buckets in the shader (no CPU rebuild per frame).
   Replace `OutputPass` with one `OutputGradePass` (ACES + sRGB + LUT) so
   pass count is unchanged; validate neutral parity and smooth transitions
   over M6 blends (no pop at blend boundaries).
3. Tune mood by environment/time-of-day (e.g. warm golden coast, cooler
   forest, dusty desert, dense city night, crisp Ring TT) without crushing
   shadows, clipping whites or tinting the DOM HUD. Static grain only
   (respect reduced motion); high tier only; standard/mobile keep stock
   ACES/palette path. Add debug fields (preset, weights, LUT size, exposure).

Verification: `qa:render` (LUT validity/hash/blend determinism, neutral
parity, pass-count/tier gating, weights sum/clamp), `qa:visual` (reviewed
hero set: day, sunset, night, speed, boost, town, sprint, endless, garage),
`qa:pov`, `qa:garage`, `qa:circuit`, `qa:endless`, `qa:mobile`, `qa:perf`,
`qa:race` (visual smoke, no protocol changes).

### RV-06 — Integration, tuning and rollout

1. Tune cross-effects (grade + bloom + volumetric + PBR at day/dusk/night,
   all M6 environments, all modes and tiers) and verify performance across
   desktop high/standard/mobile profiles; freeze `render-budgets.mjs` and
   reconcile with `perf-budgets.mjs`.
2. Update `docs/QA.md` (baseline/results + `qa:render` row), `PLAN.md`,
   `TASKS.md`, `STATE.md`, `ARCHITECTURE.md`, phase handoffs and release
   notes per `docs/RELEASES.md`; staged PII/hygiene checks; feature branch
   pushes only (no merge/deploy without explicit approval).
3. Add `qa:render` + `qa:perf` + `qa:visual` to every later phase/release
   gate and document manual visual review checklist (all modes/tiers,
   reduced-motion, phone thermal pass).

Verification: full serial local QA matrix including `qa:render`, `qa:perf`,
`qa:visual`, `qa:pov`, `qa:garage`, `qa:circuit`, `qa:sprint`, `qa:endless`,
`qa:race`, `qa:surroundings`/`qa:airtime` when present; live QA after an
approved deploy.

---

## 5. `qa:render` suite (new, lands as a skeleton in RV-00)

`scripts/qa-render.mjs` (`npm run qa:render`, Node + Chromium via existing
`playwright-core`, runs against `npm run preview` on :4173, serial idle
machine) + `scripts/render-budgets.mjs` (plain JS limits imported by QA).
It covers, phase by phase:

- **Baseline/tier matrix**: `__HD__.renderDebug()` shape; high has composer
  passes/bloom/half-res flags; standard/mobile direct render with bloom/
  volumetric/grade off; speed pass skipped at zero strength; no console
  errors/warnings; no new passes beyond the frozen contract.
- **Determinism & caching**: procedural texture pixels/hashes identical
  across two page loads for the same seed and differ for another; LUT hash
  stable; instanced layer descriptors/transforms deterministic across
  reloads; cache hits grow, builds happen only on demand; tier/mode switches
  dispose replaced sets/layers and memory returns near baseline.
- **PBR**: generated maps non-flat/valid channels; correct material slots;
  shared material identity per key; no per-instance clones; texture count/
  size/program budgets per tier; signs/billboards/vehicle GLBs unchanged.
- **Instancing**: layer/instance counts and density caps per tier; near
  solid parity; no steady-state per-frame rebuild/allocation; calls/tris
  deltas within M10 budgets.
- **Emissive bloom**: day/dusk/night + environment parameter transitions
  smooth and bounded; emissive clamps; beacon luminance sanity; bloom
  half-res and pass count unchanged; off on standard/mobile.
- **Volumetric**: activation conditions (sun/fog/camera) and zero-fade;
  depth texture valid; no NaN/black frame on resize/tier switch; beam pool
  caps; pass order preserved (speed FX check); off on standard/mobile.
- **Colour grade**: LUT validity (black/white anchors, monotonic, clamped),
  neutral parity vs stock output, environment/time weight blend smoothness
  and determinism, pass count unchanged, off on standard/mobile, DOM HUD
  untouched.
- **Visual/performance gates**: `qa:visual` screenshot set reviewed (stored
  in the session temp dir, never committed raw), `qa:perf` M10 §2.2 budgets
  green, bundle/model budgets unchanged, and speed FX wind/motion-blur
  checks still pass.

Existing `qa:visual`, `qa:pov`, `qa:garage`, `qa:circuit`, `qa:roads`,
`qa:mobile`, `qa:aaa`, `qa:perf` remain authoritative; `qa:render` adds the
new rendering contracts and tier matrix.

---

## 6. Interaction with other milestones and execution order

Recommended order after v0.8.0, preserving existing approvals and avoiding
overlapping file lanes:

**speed FX fix → PF-00 baseline → M8 core (RC-01…RC-03) → M6 Phase 1
(SO-01) → PF-01 (tiers/composer) → RV-00 baseline/contracts → PF-02 (scene
batching/instancing) → RV-01 procedural instancing → RV-02 PBR textures →
RV-03 emissive bloom → RV-04 volumetric light → RV-05 colour grading →
RV-06 rollout**, with remaining M6 phases and M7/M9/PF-03…PF-06 interleaved
around those; `qa:perf` gates every phase once PF-00 lands. `RV-00` may
start immediately after PF-01 (docs/debug/skeleton only), but RV-01 waits
for PF-02 and RV-02 waits for SO-01's environment weights so no branch
edits the same builders twice. If urgency requires overlap, keep one
worktree/branch per phase and obey the lane ownership below.

- **M6 Surroundings**: M6 owns `src/shared/environments.ts`,
  `src/world/environment-runtime.ts`, environment builders and collider
  emission. M11 reads environment ids/palette/weights for material tint,
  instancing LOD presets, emissive/bloom and grade presets; new M6 solid
  props are emitted through the material/instance registries in SO-02+.
- **M10 Performance**: PF-00 owns measurement harness; PF-01 owns
  tiers/composer/half-res bloom/depth targets; PF-02 owns base merge/batching
  and program consolidation; PF-03 owns HUD/CSS. M11 adds `render` modules
  and thin call sites, consumes PF-01/PF-02 outputs, and must stay inside
  M10 §2.2 budgets. If PF-02 and RV-01 overlap in time, PF-02 owns builder
  batching and RV-01 adds variation/LOD descriptors only.
- **Speed FX fix**: owns `src/fx/speed-wind.ts` and the depth-aware speed
  pass. M11 freezes its composer position/order in RV-00 and must keep
  `qa:endless`/`qa:pov` wind state and speed screenshots unchanged; RV-04
  reuses its depth texture if available.
- **M8 Air-Time Roads**: M8 owns road feature geometry, embankments,
  chevrons/signs. M11 supplies instance/material descriptors for those
  visuals without altering feature envelopes, colliders, lift or Ring.
- **M7 HUD/UI/UX & M9 Mobile**: M7/M9 own DOM/CSS/controls/settings;
  M11 is WebGL-only and does not change selectors, layout, HUD, touch
  controls or mobile map. Reduced-motion setting is read (when present)
  for pulsing/grain; bloom/volumetric/grade remain off on mobile.
- **M10 schedule**: RV phases run `qa:perf` and `qa:render`; final rollout
  freezes renderer budgets alongside `perf-budgets.mjs`.

File-lane ownership (no collisions): `src/render/*` = M11 only;
`src/core/engine.ts` = PF-01/speed FX merged first, M11 adds only
RV-03/04/05 wiring hooks in separate phase branches from the latest base;
`src/world/{props,roads,terrain}.ts` = M6/M8/PF-02 own builders, M11 edits
only material/instance call sites in RV-01/02 after rebasing; `src/main.ts`
= thin hook wiring only; `src/vehicle/*` = fleet realism owns models/materials,
M11 only uses existing emissive/light setters; `worker/*`, `src/net/*`,
`src/shared/race-rules.ts`, physics stay untouched.

---

## 7. Phases

Every phase: feature branch from the latest approved base (or agreed
worktree), `npm run check`, `npm run check:worker`, `npm run build`,
`qa:perf` + `qa:render` + listed suites, before/after tables in the
handoff, full serial local QA matrix before merge approval, docs updates,
PII grep on staged changes. Do not merge to `main` or deploy without
explicit approval.

| Phase | Scope | Key deliverables | Exit criteria | Required QA |
|---|---|---|---|---|
| **RV-00 — Baseline, contracts & QA skeleton** | Measurement only (+ `src/render/` scaffolds, debug hook) | Rebase on merged speed FX + PF-01/PF-00; record baseline screenshots/tier pass matrix/texture-program-call numbers in `docs/QA.md`; freeze composer pass order + depth contract; add `scripts/qa-render.mjs`, `scripts/render-budgets.mjs`, `npm run qa:render`, `__HD__.renderDebug()` + additive debug fields; no visual change | `qa:render` skeleton green twice within tolerance; high/standard/mobile pass matrix recorded; neutral parity harness in place; no console errors | `qa:render`, `qa:perf`, `qa:visual`, `qa` smoke |
| **RV-01 — Procedural instancing** | `src/render/instancing.ts` + M6/M8/PF-02 family adoption | Descriptor/layer registry, chunked deterministic builders, per-instance variation via instanceMatrix/instanceColor, tier density/LOD, pooled rebuilds; first families wired; debug counters | Near-solid indexes identical across tiers/reloads; calls/tris inside M10 §2.2; no steady-state allocations; no new programs beyond budget; screenshots reviewed | `qa:render`, `qa:perf`, `qa:solid`, `qa:surroundings`, `qa:endless`, `qa:roads`, `qa:lanes`, `qa:visual`, `qa:mobile`, `qa:aaa`; full matrix |
| **RV-02 — PBR textures** | `procedural-textures.ts`, `material-library.ts`, road/terrain/props adoption | Seeded tileable albedo/normal/ORM sets for listed families, tier sizes/anisotropy caps, shared/cached materials, palette tint, cache/dispose; existing canvas/vehicle materials preserved | Deterministic hashes; texture/program counts within budgets; no CPU per-frame work; tier switch disposes cleanly; screenshots reviewed for material read | `qa:render`, `qa:perf`, `qa:visual`, `qa:garage`, `qa:pov`, `qa:endless`, `qa:roads`, `qa:surroundings`, `qa:mobile`, `qa:aaa`; full matrix |
| **RV-03 — Emissive bloom** | `emissive.ts` + bloom schedule | Emissive registry/clamps, day/dusk/night + environment bloom params, half-res pass reuse, beacon night tune, tier off on standard/mobile; debug fields | Smooth bounded bloom transitions; no beacon/HDR blowout in luminance checks; pass count unchanged; tiers obey M10; budgets green | `qa:render`, `qa:perf`, `qa:visual`, `qa:sprint`, `qa:circuit`, `qa:garage`, `qa:pov`, `qa:mobile`; full matrix |
| **RV-04 — Volumetric light** | `volumetric.ts` + high-tier composer wiring | Shared-depth half-res low-tap sun/fog scatter, bounded additive headlight/lamp beam pool, activation/fade conditions, reduced-motion handling, pass-order check vs speed FX | Scatter/beams off when inactive and on standard/mobile; depth/resize robust; high-tier p95/fps and HTTP budgets hold; speed FX shots unchanged; screenshots reviewed | `qa:render`, `qa:perf`, `qa:visual`, `qa:pov`, `qa:endless`, `qa:sprint`, `qa:circuit`, `qa:mobile`, `qa:race` (smoke); full matrix |
| **RV-05 — Colour grading** | `color-grade.ts`, `presets.ts`, `OutputGradePass` | Bounded presets per environment/time-of-day/mode modifier, cached LUTs, shader weight blending, neutral-parity output integration, high-only tier, debug fields | Neutral output parity holds; blend transitions smooth/deterministic; no crushed blacks/clipped whites in reviewed shots; pass count unchanged; standard/mobile stock path; budgets green | `qa:render`, `qa:perf`, `qa:visual`, `qa:pov`, `qa:garage`, `qa:circuit`, `qa:endless`, `qa:mobile`, `qa:race` (smoke); full matrix |
| **RV-06 — Integration, tuning & rollout** | Cross-effect tuning, budgets frozen, docs/release prep | Full day/dusk/night × environment × mode visual review; tier/perf tuning; freeze `render-budgets.mjs` aligned with `perf-budgets.mjs`; docs/QA/ARCHITECTURE/STATE/TASKS/handoffs; guardrails in every later phase/release checklist | Full serial matrix green incl. `qa:render`/`qa:perf`/`qa:race`/`qa:visual`; 0 console issues; docs synced; budgets frozen; release prep per `docs/RELEASES.md` | Full serial local matrix + live QA after approved deploy |

---

## 8. Risks and mitigations

| Risk | Why it hurts | Mitigation | Verification |
|---|---|---|---|
| Extra post passes (volumetric/grade) miss 60 fps or phone heat budget | Core feel/quality bar regresses | M10 tiers authoritative; bloom reused, grade merged into output, volumetric ≤ +1 pass high-only with ≤ 12 taps/half-res and zero-fade; fallback to local beams/fewer taps; `qa:perf` gate every phase | `qa:perf`, `qa:circuit`, `qa:garage`, `qa:visual` |
| Procedural textures increase boot time, memory or program count | Slower phones/bundle-like regressions despite no new assets | Generate on demand/idle, cache by key, pack ORM, tier caps, reuse material/program variants, dispose on tier/mode switch; budgets in `render-budgets.mjs` | `qa:render`, `qa:perf`, `qa:garage` |
| Instancing diverges from colliders or deterministic layout | `qa:solid`/`qa:surroundings` failures, invisible walls | M6/M8 emit authoritative descriptors; layers are visual copies; near solid never culled by tier; deterministic seeds from builders; golden signature checks | `qa:solid`, `qa:surroundings`, `qa:roads`, `qa:lanes`, `qa:render` |
| New shaders/programs multiply variants | Shader compile hitches and program budget blowout | Use built-in `InstancedMesh`/`instanceColor`/Standard/Physical paths; only justified shader variants allowed and counted; PF-02 consolidation stays ahead | `qa:render` program counts, `qa:perf`, `qa:garage` |
| Bloom/bloom blowouts at night (Sprint beacon, headlights, city neon) | Washes out road/night readability | Emissive clamp + registry schedule, luminance/screenshot thresholds, sprint beacon tune, day/night/appearance blending | `qa:render`, `qa:visual`, `qa:sprint`, `qa:circuit` |
| Volumetric depth/order conflicts with speed FX motion blur | Broken background blur, ghosting or black frames | Freeze pass order/depth contract in RV-00 after merging speed FX; shared depth texture; speed FX shots (`05-road-speed`, `05b-boost`) and `qa:endless`/`qa:pov` checks every phase | `qa:render`, `qa:visual`, `qa:endless`, `qa:pov` |
| Colour grading fights M6 environment palette or time-of-day | Muddy/popping transitions, dark HUD readability | Presets keyed by M6 ids/weights/time buckets, neutral parity, bounded params, shader-side weight blending, DOM HUD outside WebGL; screenshot review | `qa:render`, `qa:visual`, `qa:surroundings` |
| Tier mismatch makes gameplay look different or hides hazards | Fairness/trust issue | Same layout/colliders/traffic/physics; tiers differ only in visual density/resolution/post; near solid identical; Settings help text owned by M7 | `qa:render`, `qa:perf`, `qa:solid`, `qa:mobile` |
| File collisions with M6/M8/M10/speed FX/realism | Rework and merge risk | One worktree/branch per phase, strict lane ownership table, sequence PF-01/PF-02/SO-01 first, thin call-site edits, rebase before each phase | Handoffs + full serial matrix |
| Measurement noise or screenshots vary | Flaky gates or wasted tuning | Idle-machine serial runs, median of 2 for perf, deterministic seeds/LUTs, screenshots compared by review + stable probes, artifacts in session temp only | `qa:render` stability, `qa:perf` |

---

## 9. Decisions recorded (2026-12-27)

1. **M11 is a first-class future milestone**: "procedural instancing; PBR
   texture; emissive bloom; volumetric light; and finally color grading"
   are delivered in that order as `RV-01…RV-05`, with `RV-00` baseline/
   contracts and `RV-06` rollout; tasks `RV-00…RV-06`, new `qa:render`
   suite, budgets in `scripts/render-budgets.mjs`.
2. **Procedural only, no new dependencies/assets**: PBR textures and LUTs
   are deterministic code-generated tileable sets/LUT textures; no network
   downloads, no new npm packages. Existing custom canvas textures and GLB
   vehicle materials stay.
3. **Tier gating**: M10 tiers are authoritative — high tier only for bloom,
   volumetric light and LUT colour grading; standard/mobile stay direct
   render with no bloom/volumetric/grade passes, and share the same layout,
   colliders, physics, rules and traffic. Speed FX fix stays in its own lane
   and is preserved.
4. **Pass-budget discipline**: bloom reuses the existing pass; colour grade
   merges into the output conversion pass; volumetric adds at most one
   high-tier pass (≤ 12 taps, half-res) and fades to zero when inactive;
   `qa:perf` gates every phase and M11 phases must stay inside M10 §2.2
   budgets.
5. **World ownership stays with M6/M8**: M11 consumes environment
   ids/weights/palette and builder descriptors, never edits roads, colliders,
   race rules, worker/net code or physics; instancing/material changes are
   visual-only and deterministic.
6. **Strict dependency/lane order**: speed FX fix → PF-00 → M8 core → M6
   Phase 1 → PF-01 → RV-00 → PF-02 → RV-01 → RV-02 → RV-03 → RV-04 →
   RV-05 → RV-06, with remaining M6/M7/M9/PF phases interleaved; one
   worktree/branch per phase; thin call-site edits and rebase before each
   phase.
7. **Approval status**: planning only; no game code exists for M11 yet.
   Each phase requires its listed QA plus the full serial local matrix
   before merge approval; no merge to `main`/deploy without explicit user
   approval.
