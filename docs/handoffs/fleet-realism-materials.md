# Fleet realism — materials & studio IBL handoff

Scope: runtime vehicle material tuning in `src/vehicle/car-model.ts` and the
shared procedural PMREM studio in `src/core/engine.ts`. No new dependencies,
textures, exports, draw calls, geometries or shaders.

## `car-model.ts`

### Role resolution

GLB material names are resolved once per template (at `buildPreparedModel`)
to a `MaterialRole` (`materialRole(name)`), case/punctuation insensitive and
tolerant of prefixes/suffixes. Legacy names (`Paint`, `Glass`, `Trim`, `Tire`,
`RimDark`, `BrakeDisc`, `Taillight`, `Amber`, `Plate`, `BedLiner`, …) and the
newer fleet vocabulary (`DarkTrim`, `Rubber`, `Brake`, `Carpet`, `Seat`,
`high-mount`/`light-bar` brake accents, …) both map cleanly. The role is
stored on `material.userData.hdCarRole` and survives `material.clone()`.

Mutable roles are cloned per instance: `paint`, `brakeLight`, `brakeAccent`,
`reverseLight`, `headlight`, `boostGlow`. All other roles are tuned once and
marked `hdCarShared`, so traffic/showroom instances share them and `dispose()`
only frees owned clones. `unknown` materials keep authored colour/roughness
with finite PBR defaults and envMapIntensity `>= 1.15`.

### Tuning table (linear RGB unless noted, env = envMapIntensity)

| Role | Look |
| --- | --- |
| `paint` | Physical clearcoat `1 / 0.035`, metalness `0.7`, roughness `0.3`, env `1.4`, sheen `0` (see Program-count invariants); per-colour overrides below |
| `glass` | Physical, tint `(0.018, 0.030, 0.042)`, rough `0.055`, env `1.65`, clearcoat `1 / 0.022`, blend `opacity 0.66`, `depthWrite=false`, `DoubleSide`, `forceSinglePass=true` |
| `brakeLight` | Glossy red lens, emissive `(1, 0.04, 0.02)` |
| `brakeAccent` | High-mount / light-bar accent lens, emissive `(1, 0.032, 0.016)`, hotter under braking |
| `reverseLight` | Glossy clear lens, emissive `(0.82, 0.90, 1.0)`, off by default |
| `headlight` | Glossy LED lens, emissive `(0.86, 0.93, 1.0)` |
| `amber` | Glossy amber marker, emissive `(1, 0.30, 0.025)` |
| `boostGlow` | Exhaust glow, emissive `(1, 0.26, 0.035)`, off by default |
| `chrome` / `mirror` | metal `1`, rough `0.055` / `0.03`, env `1.85` / `1.95` |
| `rim` / `rimDark` | metal `1`, rough `0.19`, env `1.55` / metal `0.9`, rough `0.30`, env `1.45` |
| `brakeDisc` / `caliper` | brushed steel / clearcoated red caliper (`clearcoat 0.85 / 0.06`) |
| `carbon` | dark clearcoated composite (`clearcoat 0.9 / 0.045`, env `1.55`) |
| `trim` / `darkTrim` | matte plastic / gloss black (metal `0.45`, rough `0.30`, env `1.35`) |
| `tire` | rubber, rough `0.88`, metal `0`, env `0.5` |
| `plate` / `bedLiner` | satin metal / matte liner (rough `0.95`) |
| `interior` / `interiorAccent` | dark low-gloss cabin / metallic trim (metal `0.85`, rough `0.30`) |
| `interiorScreen` | cool cyan-blue emissive, `emissiveIntensity 1.35` |
| `interiorGlow` | warm amber ambient emissive, `emissiveIntensity 1.15` |
| `seat` | physical leather: rough `0.52`, env `0.8`, satin clearcoat `0.32 / 0.42` (soft sheen, no new shader define) |
| `carpet` | matte, rough `0.96`, env `0.25` |

`ensurePhysical()` upgrades Standard materials chosen for clearcoat/sheen
(`Paint`, `Glass`, `Seat`) manually (never `physical.copy(standard)`, which
crashes on missing sheen fields). Physical-only blend paths (`transmission`,
`thickness`, `iridescence`, `anisotropy`, `dispersion`) are forced to `0`.

### Paint (`setPaint` / `setDamage`)

`setPaint(hex)` converts sRGB hex to linear, computes luma / saturation, and
sets per-instance uniforms (no `needsUpdate`, no allocation):

- **Dark / obsidian / midnight**: `darkness` raises metalness, lowers
  roughness, raises env intensity and lowers clearcoat roughness; a tiny
  `0.022 * darkness` base lift keeps high-metalness dark paint from reading as
  a black void without environment F0.
- **Pearl white**: `pearl` softens metalness (`-0.24`), raises roughness,
  softens specular intensity (`0.62..1.0`) and clearcoat roughness.
- **Silver**: extra metallic + env lift.
- **Vivid brights** (red, amber, green, violet): slightly deepened (`gain
  0.9`), chroma-expanded (`expand 1.14`) around luma and specular tinted a
  touch toward the hue so ACES does not wash them out.

`setDamage(level)` stores `damageLevel` and re-runs `applyPaint()`: darkens
(`shade 1 - 0.34*l`), desaturates/scuffs toward luma (`0.24*l`), drops
metalness/env, raises roughness (`+0.42*l`) and clearcoat roughness, and
lowers clearcoat while keeping it strictly `> 0` so the compiled program
never flips. Paint sheen is not raised from `0` (see below).

### Lamp curves

- `setBrakes(level)`: tail `0.72 + 2.55*l + 0.35*l²` (dim idle glow → 3.62);
  optional `brakeAccent` adds `+0.15*l + 0.55*l²`.
- `setReverse(on)`: `2.15` / `0`.
- `setHeadlights(level)`: `0.85 + 2.25*l` (DRL always lit, restrained night boost).
- `setBoost(on)`: `3.6` / `0`.
- All setters clamp inputs and tolerate `NaN` (`finiteNum`).

### Program-count invariants

Every feature flag that feeds three's program cache key (`clearcoat > 0`,
`sheen > 0`, `transparent`, `toneMapped`, `side`, `forceSinglePass`) is fixed
at template tuning and never toggled by runtime setters. `setPaint`/`setDamage`
/lamp setters only write uniforms. All four GLBs carry `Paint`, `Glass`,
`Seat`, `Caliper`, `InteriorScreen`, `InteriorGlow`, so every new variant
exists in every car and showroom swaps reuse programs.

**Orchestrator integration fix (after first browser QA):** the original lane
tuning measured **52 programs** in live Time Trial (`qa:circuit` budget is
`<= 48`; baseline 45). Program-key analysis of `renderer.info.programs`
showed seven new variants: paint sheen in game + showroom (2), transparent
double-sided glass rendered by three in two passes — BackSide + FrontSide —
in game + showroom (4), and `toneMapped=false` interior materials in the
showroom/direct pass (1). Fixes in `car-model.ts`:

- paint `sheen` stays `0` (`setPaint` no longer writes sheen fields) — drops
  the sheen variants; the clearcoat + tinted `specularColor` still carry the
  highlight;
- glass sets `forceSinglePass = true` (copied by `ensurePhysical`) — one
  double-sided transparent draw/program per lighting pass instead of two;
- `interiorScreen`/`interiorGlow` stay tone-mapped (`toneMapped` default).

Measured after the fix: fresh title 43 programs (baseline 41), fresh live Time
Trial 46 (baseline 44), `qa:circuit` live Time Trial **47** (baseline 45,
budget 48). Net `+2` programs, both the transparent clearcoat glass program
(game and showroom passes).

## `engine.ts`

Only `buildEnvironment()` (startup PMREM, zero per-frame cost) changed: added
an overhead cool softbox (`26×18` at `y=48`, RGB `0.95/1.05/1.22`) and a tall
flank strip (`5×26` at `x=36`, RGB `2.5/2.65/3.0`) to the existing dome, sun,
fill and rim panels, giving roof/hood clearcoat and chrome flank highlights
from all camera angles in both game and showroom. Temporary studio geometries
are now disposed after `fromScene()` so they do not linger in
`renderer.info.memory`. Public API, render-scale logic, shadow-map settings and
per-frame allocation behaviour are unchanged.

## Verification & limitations

- `npm run check` passes.
- Browser QA (`qa:garage`, `qa:aaa`, `qa:pov`) was not run per instructions;
  program counts, fps and the actual studio look still need confirmation.
- No contact-shadow blob was added (would add draw calls/transparency sorts).
- Glass relies on double-sided blended rendering against opaque-depth interior
  geometry; if the interior ever writes depth behind glass differently, check
  tint sorting.
- Tuning knobs if the look needs adjusting: `tuneMaterial` role cases, the
  `applyPaintColor` coefficients, and the two new panel colours/sizes in
  `engine.ts`.
