# QA log

Automated headless runs (Chromium, WebGL via ANGLE/Metal, 1440×900) plus manual
review of screenshots. Harnesses: `scripts/qa-smoke.mjs` (`npm run qa`) and
`scripts/qa-sprint.mjs` (`npm run qa:sprint`) against `npm run preview`.

## Wave 2 verification — pass (v0.1.0)

| Check | Result |
|---|---|
| Typecheck (`npm run check`) | pass |
| Production build | pass, ~650 kB JS / ~176 kB gzip, ~31 kB CSS |
| Smoke loop (`npm run qa`) | pass, 0 console errors/warnings |
| Sprint loop (`npm run qa:sprint`) | pass, 0 console errors/warnings |
| Menu/settings regression | pass (quality, volume, mute, sensitivity, frozen day) |
| FPS | 60–68 fps headless at 1440×900 high quality |

### Horizon Sprint

| Check | Result |
|---|---|
| Entry points | title + pause buttons, `T` on keyboard |
| Start pose | highway spline start, 10 gates, next gate ~260 m ahead |
| Timer | advances while playing; frozen while paused |
| Gate progression | all 10 register in order via teleport harness |
| Finish | `finished` state, finish card, final = best on first run, `NEW BEST` |
| Retry | `T` restarts at gate 0 and keeps best time |
| Persistence | best time survives quit + reload (`horizon-drive.sprint.v1`) |
| Overlay layout | 1440×900, 1440×640, 900×640, 820×620, 360×740 |
| Dispose / edge cases | 152/152 Node harness checks (fallback spline, NaN, storage guards) |

### Clouds, terrain, traffic, twilight

| Check | Result |
|---|---|
| Clouds | noon white cumulus, orange-pink at sunset, dark moonlit at night; sun/moon discs readable; drift advances with `dt` and freezes at `dt = 0`; low-quality direct path matches |
| Terrain | 512² tileable detail texture (repeat 200, mipmaps), grass patch variation, rock strata, snow caps above ~128 m; `heightAt`/`normalAt`/`surfaceAt` unchanged; spawn 0.02 m, worst road poke 0.14 m |
| Traffic collisions | rear-end at ~75 km/h → player slows to 4.4 km/h, target yields to 3.5 m/s then recovers, separation ≥ 2.69 m, 0 NaN, 0/12 cars off road; steer-around passes cleanly |
| Twilight | sunset ground stays readable (warm directional + hemisphere fill); headlights ramp in through dusk instead of snapping on |
| Smoke/drift | launch no longer triggers DRIFT; collision smoke tuned smaller/lighter; handbrake drift still registers |

## Wave 1 verification — pass

| Check | Result |
|---|---|
| Boot → title | pass, 0 console errors |
| New drive → driving | pass, spawn on asphalt at the origin connector |
| Acceleration | 0–50 km/h ≈ 1.5 s, 0–90 km/h ≈ 5 s (unsteered, leaves road) |
| Drift + handbrake + countersteer | pass, drift score accrues |
| Boost | pass, 300 km/h cap, meter drains/regens |
| Surface grip | asphalt → grass reduces grip and speed |
| Camera modes | chase / far / hood all render correctly |
| Pause → resume | pass, sim frozen while paused |
| Save & quit → title | pass, CONTINUE appears |
| Reload → continue | pass, position/time/stats restored |
| Settings | quality, volume, mute, sensitivity, day length all apply and persist |
| Frozen day cycle | timeOfDay unchanged over 2.2 s at setting 0 |
| Low quality path | pass, no shader/console errors, bloom bypassed |
| Mute/reset toasts | pass |

## Visual review

- Screenshots in `docs/screenshots/`: title, sprint, sprint finish, town,
  driving, sunset, night, settings.
- Night readability came from raising moon directional + night hemisphere
  intensity; sunset got twilight fill before moon takeover.
- Headlight spotlights scale with night factor; daylight beams are subtle.
- Terrain detail and cloud layers read cleanly through bloom and direct path.

## Known gaps

- Gamepad support exists but was not verified on physical hardware.
- Audio graph was verified against a mocked WebAudio context; listening test
  pending on real speakers.
- Sprint beacon glows strongly within ~50 m of a gate at night.
- Occasional ≤0.14 m asphalt pokes where road ribbons cross (visual only).
- Mountain loop reaches ~9.8% grade.

## Reproduce manually

1. `npm run build && npm run preview`
2. `npm run qa` and `npm run qa:sprint` (need `playwright-core`; set
   `CHROME_PATH` if no Chromium is found).
3. Screenshots land in `qa-shots/` (gitignored).
