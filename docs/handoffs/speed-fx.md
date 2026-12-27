# Speed FX rework handoff — depth-aware background motion blur + softer wind ribbons

Status: implemented on branch `feat/speed-fx` (branched from `main` at
`bdf3034`), awaiting merge approval. **Not merged, not deployed** — production
stays v0.7.0. No new dependencies; no protocol/QA-selector/`__HD__`/snapshot
field changes (`WindState` is unchanged, including `streaks: 64`).

Request (2026-12-27): *"the speed is only 'visible' by the line strokes and
the motion blur ON the vehicle; make it like motion blur and all on
background as well as you pass by to sell the effect and the wind streak as
of now is tbf shit; so fix it as well."*

## What changed

### 1. Depth-aware background motion blur (`src/fx/speed-blur-pass.ts`, new)

Replaces the old screen-space radial `SpeedBlurShader`/`ShaderPass` with a
custom `SpeedBlurPass` (`needsSwap = true`, high quality only) that blurs the
world, not the car, using real camera reprojection:

- The composer ping-pong targets now carry depth textures. Every pixel
  reconstructs its world position from scene depth via `uInvViewProj`, then
  reprojects through the previous frame's view-projection matrix
  (`uPrevViewProj`) to get true screen-space flow (`vel = vUv - prevUv`).
  Roadside objects/road markings near the camera streak along their actual
  motion vector; distant hills/mountains near the vanishing point barely
  move and stay sharp; sky pixels (depth ≥ 0.99999) are skipped.
- **Cinematic shutter stretch**: flow is multiplied by
  `1.15 + 1.45 × clamp(uStrength, 0, 1.25)` so 60 fps play still gets a
  strong edge smear without turning the horizon to mush.
- Fixed **12-tap jittered gather** (interleaved gradient noise) along the
  velocity vector, weighted triangularly; no per-frame allocations. Blur
  length is clamped to `uMaxBlur = 0.075` UV (total span).
- Guards: previous-clip validity (`w > 1e-4`, UV within −0.5..1.5), camera
  cut/teleport history reset (camera translation > 20 m in a frame, quality
  switch, or strength ≈ 0), and a near-geometry fade (`uNearFade`).
- **Car shield**: the player car stays crisp. In exterior cameras (chase /
  far) `Engine.setSpeedFxCarPose(...)` projects the car's 8-corner expanded
  OBB to a screen rect (`uCarRect`, 0.003 UV pad) and intersects it with a
  depth band around the car centre (`uCarDepth` / `uCarHalfDepth`); masked
  pixels keep 96% of their sharpness. First-person views are detected
  automatically (camera inside the car footprint) and instead widen the
  near fade to 2.2–3.4 m, so the hood (hood camera) and dash/interior
  (driver camera) stay crisp while the road/world beyond blurs.
- **Strength ramp** (`Engine.setSpeedFx`): normalises against
  `min(refKph, 185 km/h)`; `ramp = clamp((sp − 0.1) / 0.72, 0, 1.08)`;
  `target = min(1.25, ramp^1.15 × 1.02 × scale + (boost ? 0.14 × scale : 0))`
  with cockpit `scale = 0.3`. Approximate target strength: 60 km/h 0.27,
  80 0.41, 100 0.55, 120 0.73, 150 0.98, 180 1.11 (plus boost).
  Smoothed with `1 − exp(−6·dt)`.
- Vignette: `0.1 + 0.2 × min(1, strength)`; chromatic fringe removed (it
  ghosted road markings).
- Composer render path (high): `RenderPass → UnrealBloomPass →
  SpeedBlurPass → OutputPass`; low quality still renders directly with no
  composer.
- **Composer depth-texture fix**: both ping-pong targets get their own
  freshly constructed `THREE.DepthTexture`. `RenderTarget.copy()` clones a
  `DepthTexture` but shares its `Source`, and three r170 keys WebGL textures
  by source, so the cloned depth texture aliased the same GL texture —
  sampling read-buffer depth while writing the write buffer raised
  `GL_INVALID_OPERATION: Feedback loop formed between Framebuffer and active
  Texture` (~50 warnings/s). Fresh depth textures per target remove it
  (verified 0 console warnings/errors on title, gameplay, camera switches
  and live resize; resize updates each target's depth image independently).

### 2. Wind ribbons rewritten (`src/fx/speed-wind.ts`)

Still 64 camera-space additive ribbons (`WindState.streaks` stays 64), but
the look is now soft glowing air wisps instead of hard line strokes:

- 3-layer cross-section: hot core + soft body + wide feathered halo.
- Brighter rounded head with a soft head glow, long feather tail, brighter
  and wider overall (`MAX_OPACITY` 0.32 → 0.46; widths 0.010–0.044 NDC half
  extents vs 0.0035–0.0135; lengths 1.8 → 8.6 m vs 1.6 → 7.2 m; tail width
  factor 0.34 vs 0.18).
- Per-ribbon sideways sweep (`sk` curvature) so streaks lean off the pure
  radial line; varied speed (0.72–1.38×), seed brightness and cool/warm tint.
- Annulus spawn (radius 0.30–1.02), radial screen mask clears the centre
  (`smoothstep(0.20, 0.54, r)`), depth fade over 0.8–44 m, depth-tested so
  the car/scenery occlude ribbons naturally; driver mode still suppresses
  wind (`suppressed: true`, opacity 0) and boost warms the tint.
- Same lifecycle/API: `setReference`, `setSuppressed`, `update`,
  `getState`, `dispose`; allocation-free per frame.

### 3. Frame-loop wiring (`src/main.ts`, `src/core/engine.ts`)

- Removed the duplicate `engine.render()` call inside `engine.onFrame` in
  `main.ts` — the engine's own RAF loop already renders after frame
  callbacks, so every frame was being rendered twice.
- `main.ts` feeds the car's OBB pose to `engine.setSpeedFxCarPose(...)` each
  frame (origin at `telemetry.position.y − rideHeight − 0.35`, yaw from
  forward, half length `bodyOffset + bodyRadius`, half width
  `max(0.8, track/2)`, height 2.5 m to cover the tallest GLB).
- No changes to `Car`, camera, HUD, audio, QA scripts or protocols.

## Verification

- `npm run check` — pass.
- `npm run build` — pass: 54 modules; `dist/assets/index-BxYx89Ye.css`
  105.59 kB (19.79 kB gzip); `dist/assets/index-UIhOw3Zr.js` 1,232.16 kB
  (354.47 kB gzip).
- Browser capture (Chromium, Metal ANGLE, headless, 1440×900):
  - Title + gameplay + resize 1440×900 → 1024×640 → 1680×1050 → 1440×900:
    **0 console errors/warnings**, 60–61 fps, `renderScale` 1.
  - `gt` on highway, 150–176 km/h chase/far/hood/driver captures: road
    markings, guardrail, grass and roadside trees visibly smear along the
    motion vector; distant mountains/horizon and the car stay crisp; hood
    and cockpit interiors stay crisp; `WindState` at 150–176 km/h reports
    `opacity 0.44–0.54`, `length 8.6`, `streaks 64`, `active true`,
    driver `suppressed true` / `opacity 0`.
- Targeted QA on built `dist` (preview 127.0.0.1:4174):
  - `qa:crash` — PASS 11 checks, 0 console issues.
  - `qa:endless` — PASS 19 checks, 0 console issues (speed-wind check:
    `opacity 0.221, length 4.68, streaks 64, active true` at 81 km/h;
    crash wind 0).
  - `qa:pov` — PASS 106 checks, 0 console issues (chase wind 0.453,
    driver wind 0 at 123 km/h).
- Full 17-suite serial QA matrix on built `dist` (Vite preview
  127.0.0.1:4174, idle machine, all PASS, 0 console issues): `qa:race`
  63/63 (64 s), `qa:roads` 97/97 (9 s), `qa:solid` 79 (9 s), `qa:damage` 43
  (48 s), `qa:lanes` 27 (62 s), `qa:pov` 106 (84 s), `qa:circuit` 34/34
  (21 s), `qa:garage` 20 (36 s), `qa:mobile` 20 (9 s), `qa:crash` 11 (2 s),
  `qa:aaa` 22 (13 s), `qa:handling` 9 (45 s), `qa:endless` 19 (22 s),
  `qa:preview` 21 (0 s), `qa:smoke` (21 s), `qa:visual` (49 s), `qa:sprint`
  (16 s).

## Known limits / follow-ups

- Background motion blur is a high-quality-only composer pass; low quality
  and the garage showroom keep the direct renderer (wind ribbons still
  work in low since they are part of the scene; the car shield and blur
  only apply in high).
- The pass is a single-pass directional gather without per-tap depth
  weighting: foreground silhouettes can bleed a few pixels over the
  background at extreme blur; the 0.075 UV clamp and 12 taps keep it subtle.
- The car shield is a conservative projected OBB rectangle intersected with
  a depth band (not a per-pixel silhouette); pixels inside the rectangle
  near the car keep 4% of blur so the transition is soft.
- `qa:visual` screenshots are updated visually by this change (no pixel
  assertions); no new QA script was added — the existing wind invariants
  and camera/QA checks cover the state contract.
- Subagent swarm for parallel follow-up planning was blocked by the
  provider free-usage limit; this branch was implemented directly.

## Landing checklist

- [x] Implementation + `check` + `build` + captures + targeted QA + full
      17-suite serial local matrix on `feat/speed-fx`.
- [ ] **Explicit user approval** to merge `feat/speed-fx` into `main` and
      deploy (production remains v0.7.0 until then).
- [ ] Rebase/merge conflict resolution with W22 docs if both land.
