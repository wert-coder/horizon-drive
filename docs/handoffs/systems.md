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
