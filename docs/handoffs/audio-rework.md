# Handoff — procedural audio rework: crash, rev & speed sounds

Status: **implemented on `feat/audio-rework`** (branched from `main`
`2b03a29`, before the v0.9.0 release commit). No npm packages, remote
assets or runtime network calls were added; everything is synthesised in
the existing procedural WebAudio graph of `src/audio/engine-audio.ts`.
Public API (`init`, `update`, `crash`, `gameOver`, `wasted`, `gate`,
`finish`, `click`, `dispose`, `setSettings`, `setPaused`, `setHorn`)
kept; `crash(intensity, kind?, hpDelta?)` keeps its optional third
argument. Hot path (`stepAudio`) is allocation-free — only parameter
ramps and pre-allocated readout fields.

## Scope delivered

- **Vehicle rev sounds** (`src/audio/engine-audio.ts`):
  - Three detuned harmonic voices + sub + combustion burble, four-pole
    exhaust lowpass driven by rpm/load, intake induction layer that
    opens with throttle, and overrun burble on lift-off.
  - Real load signal from `telemetry.throttleInput` (falls back to the
    previous acceleration proxy / boost when telemetry lacks it).
  - **Free-rev in neutral** (`gear === 0`): throttle raises rpm toward
    the neutral limiter even while stationary, settles back to idle on
    release; **launch clutch slip** pulls rpm up at low speed in gear.
  - **Upshift** fuel-cut dip + exhaust pop (`0.17 s` cut, pitch drops
    then recovers); **downshift** rev-match blip (`0.22 s`) with
    pitch/gain blend; rolling coast to neutral is a short unload dip, not
    a shift.
  - Per-vehicle profile (`pitchBase`, `pitchRedline`, `timbre`,
    `audioMaxSpeedKph`) via `specOf`; damage stages add rough running,
    misfires/heavy and critical klaxon; wrecked mutes engine layers while
    fire crackle continues.
- **Speed sounds** (`src/audio/engine-audio.ts` `<Motion>`):
  - Wind body buffeting + high-speed airy hiss, tyre roll + road-speed
    whine, surface layers — dirt/sand grit + rumble, grass muted, sand
    hiss, airborne drops tyre/rumble/grit — plus slip-driven skid,
    boost whoosh + swept whistle, throttle-lift turbo blow-off and pad.
  - All motion layers scale with speed/profile and ramp smoothly; none
    allocate in `update()`.
- **Crash sounds** (`src/audio/engine-audio.ts` `crash()`):
  - Layered one-shot synth: leading transient + heavy micro-crack, sub
    punch, body thud, material crunch scaled by intensity/HP loss,
    material-specific layers (guardrail/median/boundary metal ring +
    scrape + body, pole inharmonic ring + crunch, traffic plastic crack +
    glass shatter, tree wood knock + splinter + rustle, rock/building
    structure boom + rumble + settle + dust/grit, soft thump), debris
    rattle waves, sparkle, and **fatal extras** (`fatal-boom`,
    `fatal-tail`, `fatal-settle`) when `hpDelta` is fatal or hp reaches 0.
  - Crash bus through a dedicated crash limiter + shared compressor; a
    short **polyphony budget** (`CRASH_BUDGET_FREE 0.7`, `MAX 3.2`,
    `POLY_FLOOR 0.42`, decay `0.22 s`) ducks rapid stacked impacts.
  - `wasted()` GAME OVER stinger retained; pause fades `worldBus` so
    gameplay layers (engine/motion) go silent while UI ticks still play;
    mute forces master target to 0 and suppresses one-shots at source.
- **Debug/QA hooks** (additive, no gameplay effect):
  - `src/audio/engine-audio.ts`: `AudioDebugPatch`, `AudioCrashRecord`,
    `AudioDebugState`, `debugStep(patch, dt)` (same `stepAudio` path as
    `update()`), `getDebugState()` (readout, crash log ring of 12,
    counters, meter with `peak`/`rms`/`outputPeak`/limiter reduction,
    graph node counts, `worldBusLevel`, `masterGainTarget`).
  - `src/main.ts`: `window.__HD__.audioDebug(patch?, dt?)` only.
    No telemetry, snapshot or gameplay contract changed.
- **QA** (`scripts/qa-audio.mjs`, 35 checks): boots the built game in
  Chromium with real WebAudio, checks pre-init safety, graph build,
  idle/neutral rev, upshift/downshift, pitch/brightness/load scaling,
  speed layers, surfaces, skid, boost/blow-off, full crash material
  matrix + heavy vs fatal vs rapid burst budget + crash log bound,
  critical damage/wrecked layers, pause silence/resume, mute/unmute via
  `N`, live drive (held `W` + boost), and zero console errors.
  Usage: `npm run build`, `npx vite preview --port 4185 --strictPort
  --host 127.0.0.1`, `node scripts/qa-audio.mjs http://127.0.0.1:4185/`.
  No audio hardware required (headless Chromium, `--mute-audio`; levels
  read through the graph `AnalyserNode`).

## QA evidence (branch `feat/audio-rework`)

- `npm run check` (tsc) pass, `npm run check:worker` pass,
  `npm run test:worker` 2/2, `npm run build` pass
  (`assets/index-DO66_gcq.js` 1,443.94 kB / 417.89 kB gzip +
  `assets/index-Cf9uQLX4.css`).
- `qa:audio`: **35/35** checks, 0 console errors, 0 warnings (headless
  Chromium, local preview `:4185`).
- Crash matrix evidence: guardrail light tap weight 0.079 / peak 0.335;
  median ring 331.9 Hz < guardrail ring 663.1 Hz; pole 0.736; traffic
  0.802; tree 0.522; rock 0.812; building 0.837; soft 0.443; heavy rock
  weight 0.89 / layer sum 4.22; fatal building weight 1.0 / layer sum
  5.21 (+fatal layers) / output peak 0.133; 6-crash burst polyphony
  `[0.93, 0.698, 0.466, 0.42, 0.42, 0.42]`, limiter engaged, output peak
  0.133.
- Live drive: 141 updates, 111.7 km/h, pitch 129.5 Hz, wind 0.029,
  output peak 0.366, rms 0.153, boost phase 1 — audible, no clipping.
- Pause: `worldBusLevel 0`, peak 0, rms 0 while `engine.level` state
  keeps updating; mute: `masterGainTarget 0`, output peak 0, crash
  count delta 0.

## Integration notes for the orchestrator

- Add `"qa:audio": "node scripts/qa-audio.mjs"` to `package.json` after
  `"qa:aaa"` (the audio agent did not edit `package.json`).
- Re-run `qa:smoke` and `qa:crash` plus the full serial matrix on the
  integration build; `qa:audio` requires a prior `npm run build` and a
  preview server (default URL `http://127.0.0.1:4173/`, pass `:4185/`).
- Resolve `CHANGELOG.md` when merging onto `main` (this branch predates
  the v0.9.0 release commit); add an `## [Unreleased]` entry describing
  the engine rev / speed / crash rework and `qa:audio` 35/35.
- `docs/QA.md`: add an audio section with the matrix above; update
  `docs/STATE.md` / `docs/TASKS.md` when landed.
- Note: `qa:audio` fixed-sleep waits were replaced with counter waits and
  peak comparisons use deterministic layer sums / `outputPeak` (pre-master
  meter peaks touch 0.94–0.99 under the limiter; real output peak is
  `peak * masterTarget`, ~0.09–0.37). Keep both in mind if thresholds
  are ever retuned.
