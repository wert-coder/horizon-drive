# Handoff — systems

Status: done (audio + save implemented, `npm run check` green)

## Built

### Procedural audio — `src/audio/engine-audio.ts`

- No `AudioContext` in the constructor; all audio starts on `init()` (called
  from Start). `init()` is idempotent, fully guarded and a no-op when WebAudio
  is unavailable.
- Master graph: `master Gain → DynamicsCompressor → destination`.
  Compressor: threshold −18 dB, knee 20, ratio 4, attack 4 ms, release 250 ms.
- Engine: 3 detuned voices (saw / square / saw at frequency ratios
  1 / 1.5 / 2.01, detune −6 / +7 / +13 cents) plus a sub sine at half pitch,
  all into a soft tanh waveshaper → lowpass → engine gain. Base pitch
  `(42 + rpmEff × 155) × gearFactor` (roughly 45–180 Hz; reverse ×0.9, each
  forward gear lowers pitch 1.2 %). Filter cutoff tracks rpm and speed
  (`260 + rpm × 1400 + speedNorm × 500`). Gain is `0.09 + rpm × 0.22 +
  accelProxy × 0.07`, where positive speed acceleration stands in for throttle
  (not present in `CarTelemetry`). If `telemetry.rpm` stays 0 while moving,
  speed/200 is used as a fallback so the stub car is audible.
- Gear-shift blip: 0.14 s pitch dip (−18 Hz) and −30 % gain when `gear`
  changes.
- Wind: shared looped noise → lowpass (220–2820 Hz) → gain
  `(speed/200)^1.6 × 0.20`.
- Tire skid: shared noise → bandpass 850–1750 Hz, Q 5 → gain
  `((slip − 0.2)/0.8) × speedNorm × 0.16` only while `slip > 0.2`,
  `speed > 8`, and not airborne.
- Offroad rumble: shared noise → lowpass 150 Hz → gain `speedNorm × 0.12`
  on dirt/sand (`×0.7` on grass) when `speed > 5`, not airborne.
- Boost: noise + saw through a bandpass, with a 0.7 s rise / 0.35 s fall
  envelope; filter sweeps 450→1950 Hz, oscillator 110→830 Hz, gain up to 0.13.
- Synthwave pad: 3 detuned saws (A2 / E3 / A3), lowpass ~620 Hz with a
  0.06 Hz, ±180 Hz LFO, gain 0.03, 1.5 s fade-in.
- All continuous params use `setTargetAtTime`; noise buffer is generated once
  at init (seeded LCG); `update()` creates no nodes and allocates nothing.
- `setSettings(volume, muted)`: master target = `muted ? 0 : volume × 0.8`.
- `setPaused(true)`: master ×0.35 and engine ×0.4, smoothed; `false` restores.
- `click()`: short 1.5 kHz→720 Hz square tick (one oscillator + gain per call;
  only from UI events, no-op before `init()`).
- `dispose()`: stops every source, disconnects nodes, closes the context;
  idempotent, no new context after dispose.
- Context suspension: `visibilitychange` to visible marks resume-pending;
  `update()` retries `resume()` at most once per second while suspended.

### Save system — `src/save/save.ts`

- `SaveData` shape and `version: 1` unchanged; keys unchanged
  (`horizon-drive.save.v1`, `horizon-drive.settings.v1`).
- `load()` requires a plain object with `version === 1` and a `player` object.
  Position must be ≥3 finite numbers and is clamped to ±2500 per axis;
  quaternion must be ≥4 finite numbers and is normalized (zero length becomes
  identity); `timeOfDay` is wrapped into `[0, 24)` (missing/invalid defaults
  to 10.5); stats are finite and ≥0, otherwise 0; `savedAt` falls back to now.
- `save(data)` runs the same sanitizer before writing and returns `false`
  rather than persisting invalid data (e.g. non-finite position/quaternion).
- `loadSettings()`: merges partial/older objects over defaults
  (`high`, 0.7, false, 1.0, 24); invalid quality → `high`; volume clamped 0..1;
  muted must be boolean; steerSensitivity clamped 0.5..1.5; dayCycleMinutes
  clamped 0..120. Invalid JSON or non-object → `null`.
- `saveSettings()` validates, fills defaults and persists; never throws.
- Storage access is lazy and every read/write/remove is individually guarded.
  An in-memory `Map` mirrors every write and is read first, so private-mode or
  quota failures still let the session save/load. `clear()` removes only the
  save key; settings stay.
- Additive helpers (not wired into `main.ts` yet):
  - `exportSave(): string | null` — validated save as JSON text, or `null`.
  - `importSave(json: string): boolean` — parses, validates and writes a v1
    save; returns `false` and leaves the existing save untouched on failure.

## Public API / signatures kept

- `EngineAudio`: `init()`, `setSettings(volume, muted)`, `setPaused(paused)`,
  `update(telemetry, dt)`, `click()`, `dispose()`.
- `SaveSystem`: `load()`, `save(data)`, `clear()`, `hasSave()`,
  `loadSettings()`, `saveSettings(settings)`; plus `exportSave()`,
  `importSave(json)`.
- `SaveData` interface unchanged. `main.ts` required no edits.
- No new dependencies, assets or network use.

## Key constants (tuning knobs)

| Area | Constant | Value |
|------|----------|-------|
| Engine pitch | base | `42 + rpm × 155` Hz |
| Engine voices | ratios / mix / detune | `1, 1.5, 2.01` / `.5, .28, .16` / `-6, +7, +13` cents |
| Engine gain | idle → redline | `0.09 → 0.31` (+0.07 load) |
| Gear blip | `SHIFT_TIME` | 0.14 s, −18 Hz, −30 % gain |
| Wind | gain / cutoff | `speedNorm^1.6 × 0.20` / `220 + speedNorm × 2600` |
| Skid | threshold / gain | slip > 0.2, speed > 8 / up to 0.16 |
| Rumble | gain / cutoff | up to 0.12 (grass ×0.7) / 150 Hz |
| Boost | gain / sweep | up to 0.13 / 450→1950 Hz, osc 110→830 Hz |
| Pad | volume / LFO | 0.03 / 0.06 Hz ±180 Hz on ~620 Hz |
| Master | volume scale / pause duck | `volume × 0.8` / master ×0.35, engine ×0.4 |
| Save | world bound | ±2500 per axis |
| Settings defaults | quality/vol/mute/steer/day | `high / 0.7 / false / 1 / 24` |

## Known issues / risks

- `npm run check` passes. `npm run build` currently fails outside this module:
  `src/ui/hud.ts` imports `./ui.css`, which did not exist at handoff time
  (interface agent's file). Nothing in audio/save is implicated.
- `main.ts` does not call `audio.click()` yet; menus need to wire it for UI
  ticks. `exportSave`/`importSave` likewise have no UI yet.
- Before the first Start, audio is silent by design (no context). After
  Save & Quit the context stays alive but paused/ducked.
- `save()` returns `true` when only the in-memory mirror could be written
  (localStorage blocked/quota), because the session save succeeded; such a
  save will not survive a reload in that case.
- Engine load uses acceleration as a throttle proxy; if vehicle work later
  exposes throttle in telemetry, use it directly in `update()`.
- Pad is a fixed A-minor-ish drone; it ducks with the master while paused and
  is independent of speed.
- Audio tuning was verified with a mock WebAudio context in Node (graph
  creation, parameter finiteness, pause/mute targets, no node creation in
  `update`, disposal). It still needs an ear check in a real browser.
- Save validation was exercised in Node across corrupt JSON, wrong versions,
  out-of-bounds/non-finite positions, quaternion normalization, time wrap,
  negative stats, settings clamping/merging, export/import and storage
  failures. Those test scripts are throwaway and not in the repo.

## Suggested next steps

- Orchestrator: wire menu clicks to `audio.click()` and add export/import
  controls if desired.
- Playtest and tune engine/wind/pad levels by ear once the real car telemetry
  (`rpm`, `gear`, `slip`, `surface`, `boost`) is live.
- Consider a low-quality audio variant (fewer voices/no pad) if CPU matters.
- Re-run `npm run build` once `src/ui/ui.css` lands.

---

## Wave 3 — AAA audio overhaul

Supersedes the Wave 2 audio details above. `src/save/save.ts` untouched.
`npx tsc --noEmit` passes (0 errors tree-wide at handoff).

### Files
- `src/audio/engine-audio.ts` — rewritten procedural WebAudio engine.
- No assets, samples, packages, network calls or console output.

### Public API (existing kept, additive only)
- Existing: `init()`, `setSettings(volume, muted)`, `setPaused(paused)`,
  `update(telemetry, dt)`, `click()`, `dispose()`.
- Added: `crash(intensity: number, kind?: string)`,
  `gate()`, `finish()`, `uiClick()` (alias of `click()`).
- Global UI feedback: `init()` installs a capture-phase `pointerdown`
  listener on `document`. A tick plays when the event is primary-button and
  the target matches (or is inside) `button`, `[role="button"]`,
  `input[type="range"]` or `select`, not disabled/`aria-disabled="true"`,
  and the engine is initialized, unmuted and volume > 0. It works while
  paused. `dispose()` removes the listener. `crash` is wired by the
  orchestrator; nothing else is required for menu ticks.

### Graph (39 persistent nodes, 1 noise buffer)
`layers → worldBus → compressor/limiter → master → destination`.
One-shots (crash, gate, finish, pops) connect to the compressor output
chain; UI click connects directly to master. One shared seeded 2.5 s white
noise buffer feeds wind, tire roar, skid, rumble, boost and intake.
- Compressor: threshold −14 dB, knee 18, ratio 5, attack 3 ms, release 180 ms.
  Skipped safely if the context lacks `createDynamicsCompressor`.
- Master volume: `muted ? 0 : volume^1.35 × 0.9` (`setTargetAtTime` 80 ms).
- Pause: `worldBus` fades 1 ↔ 0 with a 150 ms time constant; no stops,
  resumes smoothly, and one-shots/UI ticks still reach master.
- Missing-API tolerance: `AudioContext ?? webkitAudioContext`,
  optional `createPeriodicWave`, optional compressor, optional AudioParam
  connections (burble/pad LFO), guarded param methods (`setTargetAtTime`,
  `setValueAtTime`, `exponential/linearRampToValueAtTime`), every node
  start/stop/connect/disconnect wrapped. `init()` is idempotent; `dispose()`
  is idempotent; no context is created before `init()` or after `dispose()`.

### Engine (layered)
- 3 detuned voices: custom pulse-ish `PeriodicWave` at base (falls back to
  sawtooth), sawtooth at base with +8 ct, square at 2× base; mix 0.44 / 0.30
  / 0.18, detune −7 / +8 / +5 ct. Soft tanh waveshaper (drive 2.4) → lowpass
  (Q 0.9–1.4, cutoff tracks rpm/load/speed) → engine gain.
- Sub sine at 0.5× base (gain 0.16–0.26); combustion burble sine at 0.25×
  base modulating engine gain (±0.012–0.024).
- Intake hiss: shared noise into the engine lowpass, gain `load×0.032 +
  rpm×0.01`, so it brightens with revs.
- Base pitch `max(20, (38 + rpmEff×168) × gearFactor − shiftMix×16)` Hz
  (reverse ×0.9, each forward gear −0.8 %). `rpm` falls back to
  `speed / 240` when telemetry rpm is 0 and speed > 3.
- Load proxy: smoothed positive speed acceleration (8/s), forced to 1 while
  `boosting`. Engine level `(0.065 + rpmEff×0.17 + load×0.06 + boost 0.015)`
  × `(1 − shiftMix×0.35)`.
- Gear shift: 160 ms dip (−16 Hz pitch, −35 % gain).
- Off-throttle pops: when rpm > 0.62, smoothed load < 0.12, speed > 35 and
  not airborne, ~2/s max with 0.10–0.38 s cooldown; tiny bandpassed noise +
  55–76 Hz triangle thump. These are the only nodes `update()` can create.

### Continuous layers
- Wind (all surfaces): lowpass noise, gain `(speed/300)^1.5 × 0.16`, cutoff
  `240 + speedNorm^1.1 × 2600`.
- Tire roar: bandpass noise, gain `(speed/300)^1.3 × 0.055` on asphalt
  (×0.02 offroad), cutoff `360 + speedNorm×640` (+120 offroad); silent
  airborne.
- Skid: bandpass, gain `((slip−0.18)/0.82)^1.1 × min(1, speed/55) × 0.16 ×
  surfaceFactor` (asphalt 1, grass 0.45, dirt/sand 0.65); only slip > 0.18,
  speed > 6, not airborne; cutoff `850 + slip×1400` (−180 offroad).
- Offroad rumble: lowpass noise, gain `speedNorm × 0.13 × factor` for
  grass 0.55/cutoff 105, dirt 1.0/145, sand 1.25/185; speed > 4, not airborne.
- Boost: 0.55 s rise / 0.32 s fall envelope; bandpass gain up to 0.15,
  cutoff 340→2040 Hz, Q 1.2→3.4, saw 85→845 Hz, noise input raised 0.4→0.85.
- Ambient pad: A2 / E3 / B3 (110 / 164.81 / 246.94 Hz) saw/saw/triangle,
  detune −6/+5/+9 ct, lowpass ~500–640 Hz with 0.045 Hz ±140 Hz LFO, gain
  0.02 (ducks to 0.016 at top speed); fades in over 1.2 s after `init()`.

### One-shots
- `crash(intensity, kind?)`: clamps/normalizes input; no-op if uninitialized,
  muted, volume ≈ 0, or intensity < 0.03. Layers: pitch-dropping sine +
  triangle body thud (plus deep sine and low noise for heavy kinds), bright
  highpass crunch or woody bandpass crack + leafy highpass tail for `tree`,
  0.5–1 s bandpass debris rattle, inharmonic ringing partials for `pole`
  (1 / 2.37 / 4.13, long ring) and `traffic` (1 / 1.83 / 2.71, lighter,
  shorter), glassy highpass sparkle for intensity > 0.3 (not tree).
  `building`/`rock`/`boundary` are heavy; every call randomizes pitch ±10 %
  and gain ±6 %. All sources stop and disconnect in `onended`.
- `gate()`: E5 → B5 → E6 triangle arpeggio (60 ms spacing) with a short
  highpass shimmer.
- `finish()`: A major fanfare — A2 sub, rising A4-C#5-E5-A5 triangle
  arpeggio, then filtered A3/C#4/E4/A4 chord + B5 sparkle + airy noise tail
  (~1.4 s), lightly detuned per call.
- `click()` / `uiClick()`: 45 ms triangle tick 1750→1050 Hz, gain 0.055
  direct to master; works while paused; silent when muted/volume ≈ 0.
- All one-shots are guarded, independent of `update()`, and self-clean on
  `ended`.

### Known limitations / notes
- Depends on `onended` firing for one-shot node disconnection; in browsers
  that is standard, and closing/disposing the context releases everything.
- `update()` can allocate a few transient nodes when an off-throttle pop
  fires (~2/s max); normal frames allocate none.
- Crashes are stateless one-shots: no cooldown inside `EngineAudio`, so the
  caller should debounce per impact frame if physics reports contacts every
  frame.
- No stereo panning/convolution reverb; mono sources into a stereo destination.
- No persist/mute logic inside audio; orchestrator owns settings and calls.
- Verified with `npx tsc --noEmit` and a throwaway Node mock WebAudio harness
  (39 persistent nodes, 0 nodes from 600 normal updates, finite params,
  one-shot stop/disconnect cleanup, pause/mute targets, pointerdown tick
  gating, duplicate-init safety, missing-compressor/PeriodicWave fallback,
  no-context fallback, dispose idempotence). Still needs an ear-tuning pass
  on real speakers; build/preview/QA left to the orchestrator.
