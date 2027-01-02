# Handoff — RC-04: Horizon Sprint inheritance + feedback polish

Status: **implemented on `feat/road-character-rc04`** (based on `main`
`cf84521`, includes RC-01…RC-03 + SO-01). Verification recorded below.

Plan: `docs/plans/airtime-roads.md` §4 / RC-04. Task: `docs/TASKS.md` RC-04.

## Scope delivered

- **Sprint gate layout** (`src/game/sprint.ts`, `src/shared/road-character.ts`):
  - `FIRST_GATE_AHEAD = 425` (shared `SPRINT_FIRST_GATE_AHEAD`), spacing stays
    `highway.length / 10`. Gates now sit at **425, 1693.2, 2961.4, 4229.6,
    5497.8, 6766.1, 8034.3, 9302.5, 10570.7, 11838.9 m** (loop length
    ~12,682 m).
  - Every gate plane clears every highway feature launch/landing envelope by
    ≥ 45 m: tabletop +150 m landing, crest +110 m, other features +60 m
    conservative exit buffer. Measured nearest gate clearance **65 m**
    (`hw-dip-a` before gate 1). Both tabletop jumps — `hw-tabletop-a`
    (700–808 m + landing) between gates 1–2 and `hw-tabletop-b`
    (4520–4626 m + landing) between gates 4–5 — sit fully between gates with
    ≥ 270 m to the preceding gate and ≥ 700 m to the next gate.
  - Course id (`highway-sprint`), 10 gates, capture corridor, half-widths,
    lateral centers, start pose, timers and overlay are unchanged. Catalog
    hash `9a83af52caf3e44c` (17 features) and Endless deck hash
    `b8bd7faadfba3244` are unchanged.
- **Best-time key version** (`src/game/sprint.ts`): `SPRINT_KEY` is now
  `horizon-drive.sprint.highway-sprint-v2`. The old flat-course key
  `horizon-drive.sprint.v1` stays in `localStorage` untouched and is never
  read or compared. `sprint` snapshot adds `firstGateAhead` and `recordKey`
  (additive).
- **Air-time toast** (`src/shared/road-character.ts`, `src/main.ts`):
  - `Car.onLanding` now passes `(landingVy, airTime, airDistance)` from
    `finishLanding()` (same single callback, no per-frame work).
  - `airToastText(airTime, airDistance)` returns `AIR 0.84 S · 47 M`
    (uppercase, two decimals, whole meters) when air time ≥
    `AIR_TOAST_MIN_TIME = 0.35`, else `null`.
  - `main.ts` calls `hud.toast()` once per counted landing; a 0.79 s crest
    jump shows `AIR 0.79 S · 35 M`, a 1.42 s tabletop jump
    `AIR 1.42 S · 79 M`, and no-air / low-speed drive-overs show none.
  - `airtimeDebug()` adds `lastAirToast` and `airToastCount` (additive) for
    QA.
- **Landing camera kick + optional air FOV** (`src/camera/chase.ts`,
  `src/main.ts`):
  - Existing landing camera kick via `shake()` stays scaled by landing
    impact (`clamp(-landingVy / 14, 0, 1) * 0.45`) and by the camera-shake
    setting (`setShakeScale`).
  - Replaced the old unbounded `min(7.5, airTime * 5)` airborne FOV widen
    with a 0→+4° smoothstep that starts after 0.5 s air and eases in over
    0.35 s, capped at 4°; disabled via
    `chase.setAirFovEnabled(!reducedMotion)` driven by
    `prefers-reduced-motion: reduce` (computed once at startup).
  - `cameraClearance()` and `snapshot().camera` expose additive
    `airFovBonus` / `airFovEnabled` (and `cameraClearance()` keeps its
    existing fields). Driver-eye mode still gets no air FOV bonus.
- **Airborne wind + landing audio** (`src/audio/engine-audio.ts`,
  `src/main.ts`):
  - Reuses existing wind nodes (`windGain`/`windFilter`/`windHissGain`/
    `windHissFilter`): a quiet `airSwell` envelope lifts wind and hiss while
    airborne and decays after landing; no new persistent nodes.
  - `landing(strength)` adds a short low thump scaled by impact on the
    existing one-shot bus/voice helpers (`playTone`/`playNoise`), silent
    when muted, volume ≤ 0.001, pre-init, or strength < 0.04.
  - Debug additions: `motion.airSwell`, `counters.landings`, and QA-only
    `audioDebug({ landing }, dt)` patch.
- **QA**:
  - `scripts/qa-airtime.mjs`: RC-04 pure toast-copy/threshold check; real
    sprint gate-plane clearance check using actual `FIRST_GATE_AHEAD` +
    highway length; jump-between-gates check for both tabletops; per-probe
    toast count / FOV bonus checks (crest 160, tabletop 215, low-speed
    no-jump); fresh-page DOM toast check (zero on no-jump, exactly one
    `.hd-toast` element matching copy on a counted jump); reduced-motion
    page check (`airFovEnabled === false`, bonus 0 while jumping, jump still
    happens).
  - `scripts/qa-sprint.mjs`: seeds old `horizon-drive.sprint.v1` key before
    starting and verifies it is never adopted; asserts
    `firstGateAhead === 425`, `recordKey`, new gate arcs, new-key
    persistence and old-key preservation after finish and reload.
  - `scripts/qa-audio.mjs`: airborne wind swell rise/decay/no-clip, landing
    thump audible/bounded/counted, sub-threshold silent, muted suppressed at
    source.

## Files changed

- `src/shared/road-character.ts` — `SPRINT_FIRST_GATE_AHEAD`,
  `AIR_TOAST_MIN_TIME`, `airToastText()`.
- `src/game/sprint.ts` — `FIRST_GATE_AHEAD` 425 via shared constant,
  `SPRINT_KEY` v2, snapshot `firstGateAhead` / `recordKey`.
- `src/vehicle/car.ts` — `onLanding(landingVy, airTime, airDistance)`.
- `src/camera/chase.ts` — eased capped airborne FOV widening, reduced-motion
  toggle, air FOV fields on `CameraState` / `cameraClearance()`.
- `src/audio/engine-audio.ts` — airborne wind swell, landing thump,
  `airSwell` / `landings` / `landing` debug patch.
- `src/main.ts` — landing handler toast/camera/audio wiring, reduced-motion
  camera toggle, `airtimeDebug` toast fields, `cameraClearance` typing.
- `scripts/qa-airtime.mjs`, `scripts/qa-sprint.mjs`, `scripts/qa-audio.mjs`
  — RC-04 checks.
- `docs/handoffs/road-character-rc04.md`, `CHANGELOG.md` — this handoff and
  release note.

## Verification

- `npm run check` clean; `npm run build` clean:
  `dist/assets/index-Q6QZtpeL.js` (1,500.70 kB / gzip 435.72 kB),
  `dist/assets/index-BmC11Y7k.css` (183.64 kB / gzip 32.31 kB).
- `QA_AIRTIME_PURE=1 node scripts/qa-airtime.mjs` — **30/30 PASS**
  (includes `airToastText` formatting/threshold and RC-03 deck hash
  `b8bd7faadfba3244` unchanged).
- Browser QA on preview `:4204`:
  - `qa:airtime` — **76/76 PASS**, 0 console issues. RC-04 highlights:
    sprint gate clearance nearest **65 m**; both tabletop jumps with landing
    zones between gates (`hw-tabletop-a` 275 m before / 734 m after,
    `hw-tabletop-b` 293 m / 719 m); crest 160 one toast
    `AIR 0.79 S · 35 M`, FOV max 3.70° (early 0); tabletop 215 one toast
    `AIR 1.42 S · 79 M`, FOV max/late 4.0° (early 0); low-speed no toast /
    no FOV; fresh-page DOM 0 updates on no-jump and exactly 1 `.hd-toast`
    (`AIR 1.42 S · 79 M`) on a counted jump; reduced-motion page has
    `airFovEnabled=false`, bonus 0 while the jump still reaches 1.417 s air.
  - `qa:sprint` — **PASS**, 0 console issues. Old key `12.34` ignored at
    start (`newValue=null`, `bestTime=null`) and still `12.34` after finish
    and reload; new best persisted under
    `horizon-drive.sprint.highway-sprint-v2`; gate arcs exact for
    `firstGateAhead=425`; pause/R/T/restart flows unchanged.
  - `qa:audio` — **39/39 PASS**, 0 console issues. Air swell 0 → 0.988 →
    0.034 with wind 0.123 → 0.157; landing thump counted/audible
    (peak 0.263), sub-threshold silent, muted suppressed (0 voices, output
    peak 0).
  - Serial regression matrix: see `docs/QA.md` § RC-04.
- `qa:perf`: deferred to a quiet host with normal power (host was on battery
  with Low Power Mode during RC-04 browser work); budgets will be
  recalibrated after RC-04/SO-02 as part of the PF-00 gate, not claimed here.

## Risks / notes

- No new dependencies, assets, network calls, road-shape or protocol
  changes; `src/shared/damage-rules.ts`, Ring/TT paths and MP flat highway
  path untouched.
- Old Sprint best times are intentionally not migrated/shown (shown as `—`
  until a v2 run is set); the old storage value is preserved.
- Landing toast/sound fire only on the existing single `car.onLanding`
  callback; reduced motion keeps the jump physics and toast, only disabling
  the FOV widen (camera shake still obeys the camera-shake setting).
