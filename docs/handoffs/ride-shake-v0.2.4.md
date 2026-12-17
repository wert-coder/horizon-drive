# Handoff — ride + camera shake fix (v0.2.4)

Status: complete, verified locally and on the live deployment.

## Symptom

Player feedback after v0.2.3: the car still shook / looked like it was
"mini hopping or jumping" while driving at speed. Idle was stable and the car
never went airborne, so this was not physics leaving the ground.

## Root cause

1. **Camera vertical spring lagged on grades.** The chase/far camera spring
   and look spring had velocity feed-forward on X/Z only. On a constant climb
   or descent `vy != 0`, so the spring settled with a steady height error
   `2*zeta/omega * vy`; as road grade varied the camera height above the car
   changed and the car bobbed vertically on screen.
2. **Suspension damped absolute vertical velocity.** The damper opposed
   `this.vy` instead of velocity relative to the ground under the car, so on
   an uphill the body sagged and downhill it floated. `bodyHeave` then fed
   part of that offset back into the body pivot, doubling the visible motion.
3. Body pitch/roll/heave smoothing used `min(1, 8 * dt)`, so its response
   differed between 40, 60 and 120 fps (and during adaptive render-scale
   changes).

## Changes

- `src/camera/chase.ts`: 3-axis velocity feed-forward (`camVel.y - vy` and
  `lookVel.y - vy`); `ff` carries `vy`; no API changes.
- `src/vehicle/car.ts`: track `prevGround` / `groundInit`; compute ground
  height rate `(avgGround - prevGround) / h` (clamped ±30 m/s) and damp
  against `this.vy - groundVy`. Tilt/heave smoothing uses `1 - exp(-8 * dt)`.
- `docs/QA.md`, `docs/STATE.md`: v0.2.4 verification and status.

## Verification

Headless Chromium 1280x720 probes, no collisions:

| Probe | Before | After |
|---|---|---|
| Highway ~103 km/h | — | `carScreenY` rms 0.0005 / range 0.003; camera height above car rms 0.004 m; 0 airborne frames |
| Straight ~84 km/h | heave offset rms 0.012 / range 0.047; `carScreenY` range 0.018 | heave offset rms 0.003 / range 0.012; `carScreenY` range 0.012 |
| Idle on highway | 0 | `carScreenY` range 0.0000 |

Suites: `npm run check`, `qa` pass, `qa:sprint` pass (best 5.79 s),
`qa:aaa` 9/9 local and against
https://horizon-drive.wert-coder.workers.dev/ (version
`54c6458a-3d09-4a93-89b0-142e7598509e`), `qa:visual` pass — 0 console issues.

## Notes

- `carScreenY` residual drift at highway speed is mostly legitimate body pitch
  following road grade, not hopping.
- An experimental chunked-nature optimization in `src/world/props.ts` was
  measured and reverted: the host was too loaded (load avg > 6) for a reliable
  A/B, and draw-call increases offset the culling win. Still the first perf
  lever if the frame budget is tight.
