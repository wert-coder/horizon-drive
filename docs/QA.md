# QA log

Automated headless runs (Chromium, WebGL via ANGLE/Metal, 1440×900) plus manual
review of screenshots. Harness: `scripts/qa-smoke.mjs` (`npm run qa` against
`npm run preview`).

## Wave 1 verification — pass

| Check | Result |
|---|---|
| Typecheck (`npm run check`) | pass |
| Production build | pass, ~630 kB JS / ~169 kB gzip |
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
| FPS | 60–67 fps headless at 1440×900 high quality |

## Visual review

- Title, sunset, night, and settings screenshots in `docs/screenshots/`.
- Night readability fixed by raising moon directional and night hemisphere
  intensity (dusk/night ground was near-black).
- Headlight spotlights now scale with night factor; daylight beams are subtle.
- Launch wheelspin no longer triggers the drift indicator (threshold raised).

## Known gaps

- Gamepad support exists but was not verified on physical hardware.
- Audio graph was verified against a mocked WebAudio context; listening test
  pending on real speakers.
- Traffic is avoided by AI but does not yet physically collide with the player.
- Occasional ≤0.14 m asphalt pokes where road ribbons cross (visual only).
- Mountain loop reaches ~9.8% grade.

## Reproduce manually

1. `npm run build && npm run preview`
2. `npm run qa` (needs `playwright-core`; set `CHROME_PATH` if no browser found).
3. Screenshots land in `qa-shots/` (gitignored).
