# Fleet realism — driving physics handoff

Scope: handling model in `src/vehicle/car.ts` and physics tuning in
`src/shared/vehicle-specs.ts` (allowed tuning fields only). No other source,
QA script, UI, camera, model or contract file was changed.

The old model was a kinematic bicycle target (`yawRate → clamp(vF/wb·tan δ)`)
plus a direct lateral-velocity bleed (`vL -= clamp(vL·latRate·h, ±latLimit·h)`).
It had no axle slip angles, no front/rear grip split, no load transfer, no
combined-slip coupling and no drivetrain/brake distribution. The new model
keeps the same 120 Hz fixed step, swept collision solver, damage/crash/traffic
paths and exported API, but derives lateral force and yaw from two leaf-spring
axles, a load-transfer state, per-axle drive/brake forces and a handbrake-lock
blend. Body squat/dive/roll/heave is now a fixed-step spring-damper layer
purely on top of the visual pose.

## Before → after (summary)

| Area | Before | After |
| --- | --- | --- |
| Lateral grip | One body-wide `latLimit`; lateral velocity bled directly | Per-axle slip angle → saturating tyre curve → relaxed lateral force, limited by each axle's friction ellipse |
| Yaw | Steering-angle target tracked with `yawResponse` | Yaw moment from front/rear tyre forces about the CG; `yawResponse` sets yaw inertia |
| Load transfer | None | Longitudinal acceleration shifts front/rear axle load (smoothed, clamped) |
| Drivetrain / brakes | Single combined `aLong`; handbrake was a fixed decel | Front/rear drive share, 68/32 brake bias with ABS cap, locked-rear handbrake drag, friction-ellipse coupling |
| Handbrake drift | Fixed `handbrakeDecel` + lateral rate/limit multipliers on the body | Progressive rear lock: cuts rear drive, adds rear drag, lowers/slows rear lateral force, adds yaw assist; ESC relieved while locked |
| Stability control | None separate from yaw target | Yaw damping that grows with rear slip or high speed; relieves under handbrake |
| Body attitude | Terrain + brake/throttle attitude bias only | 120 Hz spring-damper squat/dive, roll and downforce heave added to visual pose |
| Telemetry | Pose + basic speed/slip | Same public API plus additive axle/slip/load/suspension diagnostics |

Unchanged by design: input/steering rate, gearbox, torque curve, boost state,
top-speed cap, reverse cap, slope acceleration, coast/engine-brake/rolling/
offroad drag, stop clamp, wreck braking, airborne yaw fallback, impact yaw
kick, swept `integrateCollision`, wall clamp, crash hold/damage/momentum
exchange, particle/skid/audio/visual hooks.

## Model (`src/vehicle/car.ts`)

All quantities below are in SI units inside `physicsStep(h, controls)`
(`h = 1/120 s`). No objects are allocated in `physicsStep`/`update`. Surface
`grip` is the existing `SURFACE_GRIP` factor (`asphalt 1`, `dirt 0.85`,
`grass 0.77`, `sand 0.65`).

### 1. Per-vehicle chassis parameters

Static front weight fraction is inferred from steering lock, and a
power-to-traction balance term gives each spec a distinct handling bias:

```
wF0        = clamp(0.56 + (maxSteer - 0.60) * 0.4, 0.50, 0.62)
cgToFront  = (1 - wF0) * wheelbase       // CG → front axle
cgToRear   = wF0 * wheelbase             // CG → rear axle

powerFactor = engineAccel / max(tractionCap, 1)
balance     = clamp((powerFactor - 1.38) * 0.6, -0.07, 0.07)
```

Positive `balance` = more engine than traction → rear-biased grip (oversteer
tendency); negative = front-biased.

### 2. Axle loads and grip budgets

Downforce is quadratic with speed, capped at `downforceAccel` at
`downforceRefSpeed`:

```
downforce   = downforceAccel * clamp((speedAbs / downforceRefSpeed)^2, 0, 1)
latCapTotal = (latAccelMax + downforce) * grip

loadTransferTarget = clamp(aLongTotal * cgH / (wheelbase * 9.81), ±0.28)
cgH                = clamp(rideHeight * 0.85, 0.42, 0.65)
loadTransfer      += (loadTransferTarget - loadTransfer) * min(1, 14 * h)

wF = clamp(wF0 - loadTransfer, 0.20, 0.82)
wR = 1 - wF

capFTotal = latCapTotal * wF * (1 + 0.5 * balance)
capRTotal = latCapTotal * wR * (1 - 0.5 * balance)
```

`aLongTotal = aLong + aLongTire`, where `aLongTire` is the longitudinal scrub
from the steered front tyre (see §4). Positive acceleration transfers load to
the rear (`wF` falls); braking loads the front. Only longitudinal load
transfer feeds axle grip; left/right load transfer is visual body roll only.

### 3. Longitudinal axle forces, brakes, handbrake and friction ellipse

Throttle drive uses the existing torque/gear/shift-cut/grip/damage/traction
calculation (`raw`) and splits it by an inferred front-drive share:

```
frontShare = clamp((tractionCap - 0.6 * engineAccel - 1.0) * 0.14, 0, 0.42)
driveFront = raw * frontShare
driveRear  = raw - driveFront
```

Boost remains additive after the traction clamp. Handbrake blend `hb` is 0
while airborne and follows the grounded handbrake request (`speedAbs > 1.2`):

```
rising:  handbrakeBlend += (1 - handbrakeBlend) * min(1, handbrakeResponse * h)
falling: handbrakeBlend += (0 - handbrakeBlend) * min(1, handbrakeResponse * 2.4 * h)
         snap to 0 below 0.002
```

With `hb > 0`, rear drive is cut completely (`driveRear *= 1 - hb`), and a
locked-rear drag opposes forward speed:

```
hbForce = sign(vF) * min(handbrakeDecel, capRTotal * 0.85) * min(1, hb * 1.2)
```

Service braking (forward motion) splits demand 68% front / 32% rear, with an
ABS-style cap at 96% of each axle's total grip budget. Reverse drive is
rear-limited to 95% of `capRTotal`.

Per axle, longitudinal force consumes lateral capacity through a strict
friction ellipse:

```
fxF0 = driveFront - brakeF
fxR0 = driveRear - brakeR - hbForce
useF = clamp(|fxF0| / capFTotal, 0, 0.985)
useR = clamp(|fxR0| / capRTotal, 0, 0.985)
ellF = sqrt(1 - useF^2)
ellR = sqrt(1 - useR^2)
```

`aLong` then adds the existing slope, coast/engine-brake/stop, offroad, drag,
rolling and top-speed terms, integrates `vF`, and (when wrecked) keeps the
existing 10.5 m/s² wreck braking and zeroes drive/yaw. Braking while reversing
and throttle while reversing keep the original direction logic.

### 4. Tyre slip, lateral force and yaw moment

Body-frame velocity at each axle (positive `yawRate` = right turn):

```
vLatF = vL + cgToFront * yawRate
vLatR = vL - cgToRear  * yawRate
```

The front tyre is evaluated in its steered wheel frame (`delta = steerAngle`,
`sinD/cosD`):

```
vLatFW  = vLatF * cosD - vF * sinD
vLongFW = vF * cosD + vLatF * sinD

alphaF = atan2(vLatFW, max(|vLongFW|, 1.2))
alphaR = atan2(vLatR,  max(|vF|, 1.2))
```

Peak slip angles shift with chassis balance:

```
peakF = 0.082 - 0.12 * balance
peakR = 0.066 + 0.09 * balance
```

Normalised tyre curve (`x = alpha / peak`), odd in `alpha`:

```
|x| <= 1:  f(x) = sin(|x| * π/2)
|x| >  1:  f(x) = 0.8 + 0.2 * exp(-0.22 * (|x| - 1)^2)
|x| >  8:  saturated at ±0.8
```

Lateral forces are faded below 2 m/s and relaxed first-order at
`latRate`-scaled rates:

```
lowSpd = clamp(speedAbs / 2.0, 0, 1)
liftOff = grounded && throttle < 0.05 && brake < 0.05 && speedAbs > 8 && |steer| > 0.2
liftMult = liftOff ? 1.15 : 1

hbLat  = 1 - hb * (1 - handbrakeLatLimit)
relaxF = latRate * grip * liftMult
relaxR = latRate * grip * max(0.05, 1 - hb * (1 - handbrakeLatRate)) * liftMult

rawFyF = -capFTotal * ellF * tireCurve(alphaF, peakF) * lowSpd
rawFyR = -capRTotal * ellR * hbLat * tireCurve(alphaR, peakR) * lowSpd

latFyF += (rawFyF - latFyF) * min(1, relaxF * h)
latFyR += (rawFyR - latFyR) * min(1, relaxR * h)
```

The front tyre force is rotated from the steered wheel frame back into the
body frame, so cornering produces real front-tyre scrub instead of free
thrust:

```
aLongTire = -latFyF * sinD
aY        =  latFyF * cosD + latFyR
```

`aLongTire` is applied along body forward, `aY` along body right, both to the
world velocity. Yaw inertia scales with wheelbase² and inversely with
`yawResponse` (clamped 10–36); yaw acceleration comes from tyre moments:

```
I_yaw = wheelbase^2 * 0.19 * (24 / clamp(yawResponse, 10, 36))
yawAcc = (cgToFront * latFyF - cgToRear * latFyR) / I_yaw
yawAcc *= 1 + hb * (handbrakeYawMult - 1) * 0.18
```

Stability control adds yaw damping only when the rear axle slips beyond normal
cornering or at high speed, and is fully relieved under handbrake:

```
slipExcess = clamp((|alphaR| - 0.09) / 0.14, 0, 1)
speedAuth  = clamp((speedAbs - 18) / 28, 0, 1)
authRaw    = max(slipExcess, speedAuth)
escAuth    = authRaw * (1 - hb)
yawAcc    -= 18 * escAuth * yawRate
```

Below 2 m/s, yaw rate is also damped by `1 - clamp(1 - speed/2, 0, 1) * 6 * h`
and lateral forces are faded by `lowSpd`, so the car does not spin or jitter at
rest. Yaw rate is clamped to `±maxYawRate`. Airborne yaw keeps the previous
fallback (`yawRate += steer * 0.55 * h`, damping 0.45/s), tyre forces relax at
10/s, and landing still multiplies yaw rate by 0.72. Impact yaw kicks are
added afterwards exactly as before.

### 5. Body suspension visuals

Smoothed accelerations feed independent spring-dampers integrated inside the
120 Hz step (semi-implicit Euler):

```
accelLongSm += (aLongTotal - accelLongSm) * min(1, 12 * h)
accelLatSm  += (aY         - accelLatSm)  * min(1, 12 * h)

pitchEq = clamp(-accelLongSm * 0.0038, -0.042, 0.062)   // + = dive, - = squat
rollEq  = clamp( accelLatSm  * 0.0034, -0.085, 0.085)
heaveEq = -clamp(downforce / 9.81, 0, 1) * 0.06 * 1.5

v += (-w^2 * (x - eq) - 2 * zeta * w * v) * h
x += v * h

pitch: w = 9.5,  zeta = 0.65
roll:  w = 10.5, zeta = 0.60
heave: w = 13,   zeta = 0.55
```

In `updateVisuals`, grounded pitch target adds `suspPitch + inputBias` and roll
adds `suspRoll`; heave is added to `bodyPivot.position.y` alongside the
existing terrain/vertical offset. Existing frame-rate smoothing, visual
clamps (pitch ±0.26, roll ±0.13) and crash jolt remain. Suspension is
visual-only: it never feeds back into axle loads or grip.

### 6. Telemetry, state and additive API

- `slipAngle = atan2(|vL|, max(|vF|, 1.5))`, `rawSlip = clamp(slipAngle / 0.62, 0, 1)`,
  smoothed at 14/s; drift flag/drift score logic is unchanged, but now reads
  true tire-produced body slip.
- `getPhysicsState()` keeps `x, y, z, yaw` and adds:
  `yawRate, slipF, slipR, frontSlipForce, rearSlipForce, frontWeight,
  loadTransfer, downforce, handbrakeBlend, frontGripUse, rearGripUse,
  suspensionPitch, suspensionRoll, suspensionHeave`.
- `getPhysicsStats()` keeps all solver counters and adds:
  `yawRate, frontSlip, rearSlip, frontWeight, handbrakeBlend, downforce`.
- `getBodyPitch`, `getBodyRoll`, `getSteerAngle`, `getYawRate`,
  `getBodyFootprint`, `debugContact`, `debugSetMotion`, `reset`, `wreck`,
  damage and speed-cap methods keep their signatures/behaviour.
- `reset()` zeroes all new dynamics/spring state; `setVehicle()` resets the new
  state plus `speed`, `slip`, `drifting`, `yawRate`, `alphaF/R`,
  `axleUseF/R`, `frontWeight`, `downforceNow`, smoothed accelerations and
  suspension state; `debugSetMotion()` clears forces, axle use, load transfer
  and handbrake blend. Existing reset/teleport/pose semantics are otherwise
  untouched.

## Spec changes (`src/shared/vehicle-specs.ts`)

Only allowed physics tuning fields changed. IDs, names, mass, top speed, boost
speed, HP, damage, camera, geometry, paints and model URLs are untouched.

| Vehicle | Field | Before | After |
| --- | --- | ---: | ---: |
| hatch | `engineAccel` | 7.4 | 8.0 |
| hatch | `tractionCap` | 6.3 | 7.0 |
| hatch | `handbrakeLatRate` | 0.55 | 0.45 |
| hatch | `handbrakeLatLimit` | 0.72 | 0.45 |
| hatch | `handbrakeYawMult` | 2.0 | 2.05 |
| hatch | `handbrakeResponse` | 20 | 26 |
| gt | `handbrakeLatRate` | 0.55 | 0.42 |
| gt | `handbrakeLatLimit` | 0.72 | 0.42 |
| gt | `handbrakeYawMult` | 1.95 | 2.1 |
| gt | `handbrakeResponse` | 20 | 28 |
| muscle | `yawResponse` | 21 | 24 |
| muscle | `handbrakeLatRate` | 0.52 | 0.22 |
| muscle | `handbrakeLatLimit` | 0.68 | 0.2 |
| muscle | `handbrakeYawMult` | 1.9 | 2.4 |
| muscle | `handbrakeResponse` | 18 | 12 |
| muscle | `handbrakeDecel` | 7.2 | 8.5 |
| trail | `engineAccel` | 6.8 | 7.7 |
| trail | `yawResponse` | 20 | 28 |
| trail | `handbrakeLatRate` | 0.5 | 0.28 |
| trail | `handbrakeLatLimit` | 0.65 | 0.25 |
| trail | `handbrakeYawMult` | 1.75 | 2.5 |
| trail | `handbrakeResponse` | 18 | 12 |
| trail | `handbrakeDecel` | 7.5 | 8.5 |

Why these moves:

- `engineAccel` (hatch +0.6, trail +0.9): the new front-tyre scrub, load
  transfer and axle friction ellipse cost launch acceleration compared with
  the old direct `vF` integration. Raising these restores 0–100 feel (hatch
  5.92 → 5.38 s, trail 6.55 → 5.70 s) while GT and muscle stay at 4.52 s /
  4.40 s. Hatch `tractionCap` 6.3 → 7.0 keeps the small car's launch traction
  and balance in the same front-biased region.
- `yawResponse` (muscle +3, trail +8): now directly scales yaw inertia, so the
  higher values give quicker turn-in/rear rotation for the heavier rear-drive
  and 4x4 cars without changing their top-speed or lateral grip budgets.
- Handbrake fields are now real model inputs: `handbrakeResponse` drives
  lock/unlock blend, `handbrakeLatRate`/`handbrakeLatLimit` define how much
  rear lateral force survives, `handbrakeYawMult` adds yaw assist, and
  `handbrakeDecel` sets locked-wheel drag (capped by rear axle grip).
  Muscle/trail use a looser, snappier rear setup; hatch/GT are more planted.
  Trail's old handbrake failed to develop enough drift slip; the new setup
  passes, and all four now trigger the drift flag and catch on release.

Current derived parameters (from the built spec object):

| Vehicle | `wF0` | CG→front / CG→rear (m) | `powerFactor` | `balance` | Front drive | `I_yaw` (scaled) | Lat cap @100 km/h (m/s²) | Peak slip F / R (rad) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| hatch | 0.584 | 1.04 / 1.46 | 1.143 | -0.070 | 16.8% | 1.140 | 24.9 | 0.0904 / 0.0597 |
| gt | 0.560 | 1.19 / 1.51 | 1.362 | -0.011 | 3.6% | 1.385 | 25.8 | 0.0833 / 0.0650 |
| muscle | 0.536 | 1.32 / 1.53 | 1.457 | +0.046 | 0.0% | 1.543 | 23.2 | 0.0764 / 0.0702 |
| trail | 0.552 | 1.34 / 1.66 | 1.013 | -0.070 | 27.7% | 1.466 | 20.5 | 0.0904 / 0.0597 |

## Verification and QA mapping

`npm run check` (tsc --noEmit) and `npm run check:worker` pass.

Per instructions, browser/dev/build QA scripts were **not** run. Instead, a
standalone temporary Node harness outside the repo loaded the real built
`Car` class and highway arc/guardrail geometry, mirrored the
`scripts/qa-handling.mjs` maneuvers (60 Hz updates, matching input smoothing
rates, keyboard-style steering targets, teleport/reset run-ups) and printed
the same check thresholds for all four vehicles. Old-model numbers came from
the same harness pointed at the HEAD bundle. This is not a replacement for
the official browser checks.

Thresholds mirrored from `scripts/qa-handling.mjs`: 0–100 < 6.0 s; tap
heading 4–12°, slip ≤ 0.15, |lat| ≤ 6 m; full-lock heading 10–22°, slip
≤ 0.15, end speed ≥ start − 1 km/h, damage < 0.001, asphalt; release settle
Δheading ≤ 1.5° over 0.25–0.5 s; high-speed (cap − 10) heading 3–12°, slip
≤ 0.15, damage < 0.001, asphalt; 100–0 braking < 2.4 s, slip ≤ 0.15; handbrake
drift seen, maxSlip ≥ 0.3, caught slip ≤ 0.1 at +0.7 s, damage < 0.001,
asphalt. Full probe table uses `heading° / lateral m / slip` for tap and
`heading° / lateral m / end kph` for full lock; high uses
`heading° / slip / maxRoad m / dmg`.

| Vehicle | Probe result old → new | Launch s | Tap h° / lat / slip | Full h° / lat / end kph | Release settle | High h° / slip / road / dmg | Brake s | HB maxSlip / seen / caughtSlip |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| hatch | PASS → PASS | 5.92 → 5.38 | 6.26 / 2.96 / .028 → 9.23 / 4.43 / .015 | 13.91 / 7.07 / 111.6 → 14.66 / 7.39 / 109.7 | PASS → PASS | 6.63 / .028 / 6.75 / 0 → 9.21 / .004 / 7.94 / 0 | 2.00 → 2.02 | .371/true/.000 → .504/true/.005 |
| gt | PASS → PASS | 4.52 → 4.52 | 6.37 / 3.17 / .029 → 8.43 / 4.26 / .013 | 14.10 / 7.56 / 119.9 → 13.41 / 7.19 / 117.3 | PASS → PASS | 5.72 / .024 / 7.60 / 0 → 7.70 / .008 / 8.91 / 0 | 1.82 → 1.87 | .358/true/.000 → .477/true/.005 |
| muscle | FAIL (high) → FAIL (high) | 4.40 → 4.40 | 5.63 / 2.79 / .027 → 7.73 / 3.90 / .006 | 12.47 / 6.71 / 122.3 → 11.89 / 6.42 / 120.3 | PASS → PASS | 4.40 / .202 / dirt 11.07 / .0392 → 7.32 / .418 / dirt 11.00 / .0597 | 1.93 → 1.97 | .307/true/.001 → .406/true/.008 |
| trail | FAIL (launch, hb) → PASS | 6.55 → 5.70 | 5.04 / 2.32 / .024 → 7.25 / 3.47 / .011 | 11.27 / 5.59 / 110.2 → 11.48 / 5.83 / 110.0 | PASS → PASS | 5.90 / .027 / 5.54 / 0 → 7.84 / .005 / 6.59 / 0 | 2.05 → 2.13 | .230/false/.000 → .382/true/.005 |

Handbrake caught state (old → new), all asphalt with zero damage when the
other handbrake checks pass:

| Vehicle | Caught heading° | Caught road / max road (m) |
| --- | --- | --- |
| hatch | 33.8 → 37.1 | 7.47/8.54 → 7.01/8.05 |
| gt | 33.6 → 37.4 | 8.26/9.44 → 7.48/8.59 |
| muscle | 29.1 → 33.7 | 7.38/8.42 → 6.92/7.96 |
| trail | 25.3 → 29.1 | 6.07/6.86 → 5.97/6.84 |

For the default GT baseline, all 9 `qa:handling` checks pass in the offline
mirror (the official browser script only probes GT). Hatch and trail pass all
checks. Trail's two old failures (6.55 s launch, handbrake slip .23 / drift
not seen) are resolved.

### Known non-blocking failure: muscle high-speed probe

Muscle fails only the high-speed probe (`cap − 10 = 195 km/h`, 200 ms steer,
`bias = +2.1 m` outward). This also failed on the old model with the same
geometry (old: slip .202, settled dirt at 10.94 m, damage .0392; new: slip
.418, dirt 10.97–11.00 m, damage .0597). Reason: the muscle's short
acceleration run-up reaches 195 km/h with much less arc drift than the other
cars, so the probe begins at road lateral 7.18 m instead of ~2.6–2.9 m for
hatch/GT/trail. The outer guardrail is at ~11.1–12.3 m (asphalt ends at 10 m),
leaving about 3.9 m. Any 200 ms outward steer at 195 km/h therefore touches
dirt/rail regardless of tyre model. No physics was contorted to chase this
spawn-geometry artifact, and no QA thresholds were changed. Treat the muscle
high probe as a harness geometry issue rather than a release blocker for the
official GT handling gate; rerun it in the browser with the real arc/rail
placement if a per-vehicle gate is added later.

### Other standalone sanity checks (23/23 pass)

The temporary Node sanity script against the built bundle also verified:

- stage power loss slows real acceleration (healthy 51.2 > heavy 47.3 >
  critical 36.2 km/h), endless-style W drive (79.5 km/h, 37.3 m, asphalt,
  zero damage), boost harder than normal with zero asphalt wear, reverse cap
  and coast settle, wreck braking to 0 while ignoring throttle/steer, and grass
  slower than asphalt.
- Guardrail impact still emits damage/hold, swept residual 0, finite pose and
  max road ~10.57 m; collision/crash response code paths are untouched.
- Determinism: 6 s mixed input gives exact zero position delta for all four
  vehicles; 25 s seeded random fuzz per vehicle stays finite and bounded.
- Suspension response: squat −0.025, dive +0.064, roll 0.061,
  downforce heave −0.019, and settles back to ~0 at rest.
- `reset()`, `setVehicle()` and `debugSetMotion()` clear new dynamics state.
- GT 100 km/h full-lock holds speed (min 98.0 kph from 98.0), slip 0.012 and
  asphalt. Fixed-step accumulator behavior was unchanged (dt clamp, 12
  substeps); spot checks across 30/60/144 Hz and 0.05 s steps were effectively
  identical, and random hitch steps remained finite/bounded.

Remaining integration QA to run on an idle browser machine: `npm run
qa:handling` (GT 9/9), `qa:endless`, `qa:crash`, `qa:solid`, `qa:damage`,
`qa:garage` (vehicle swaps/caps/telemetry), and visual/suspension review in
game and cockpit/camera views. Those are unverified in a real browser here.

## Risks and tuning knobs

- **Handbrake fields are high-leverage.** `handbrakeLatRate` and
  `handbrakeLatLimit` directly set how fast/strongly the rear axle breaks
  away; `handbrakeResponse` changes both lock and release (release is ×2.4);
  `handbrakeDecel` is capped by rear grip; `handbrakeYawMult` only contributes
  through an 18% direct yaw assist (the rest of rotation comes from rear
  grip loss and front moment). Retuning can flip trail/muscle into either
  failing `maxSlip >= 0.3`/`driftSeen` or leaving the asphalt on release.
- **`engineAccel` + `tractionCap` are coupled.** Besides launch time, their
  ratio sets `balance`, which changes axle grip split, peak slip angles and
  the inferred front-drive share. Change one and re-check both straight-line
  and handbrake/full-lock probes for that vehicle. `yawResponse` is now
  yaw inertia, not a direct response rate: higher = more eager rotation.
- **`latAccelMax` / `downforceAccel` / `downforceRefSpeed` set global grip**
  and the ABS cap. The downforce ramp is squared and clamps at
  `downforceRefSpeed`, so raising `downforceRefSpeed` reduces mid-speed grip.
- **ESC constants in `car.ts`.** `ESC_YAW_RATE = 18` is intentionally strong
  above ~46 m/s (46 m/s = 165.6 km/h, near the GT/muscle high-speed probe), and
  `ESC_SLIP_START = 0.09` / `ESC_SLIP_RANGE = 0.14` determine when rear slip
  starts damping yaw. Lowering ESC increases high-speed slip risk; raising it
  can suppress handbrake drift (handbrake currently relieves it completely via
  `ESC_HANDBRAKE_RELIEF = 1`). Low-speed damping and `LOW_SPEED_REF` keep the
  car calm near rest.
- **Suspension is safe to tune independently.** Spring/damper constants and
  clamps only affect `updateVisuals`; they cannot alter handling or QA
  trajectories. Keep visual clamps/camera clearances if raising gains.
- **Model limitations.** No left/right load transfer into tyre budgets, no
  per-wheel model or Ackermann geometry, one friction ellipse per axle, no
  tyre temperature/wear, and reverse acceleration is a simple rear-grip cap.
  These are deliberate simplifications for 120 Hz stability and QA.
- **State reset nuance.** `setVehicle()` keeps the pre-existing pose/velocity
  behavior for garage swaps and now also resets speed/slip/yaw/dynamics
  state; calling it while moving still leaves legacy world velocity in place,
  so garage QA should swap at rest as before.
