# Handoff — v0.3.2: grip, braking and speed-feel pass

Status: complete, QA green, deployed to Cloudflare Workers.

## Player feedback addressed

1. "Vehicle is too slippery / turning is hard" — the old steering lock was
   clamped by a grip-derived formula (`atan(yawLimit * wheelbase / speed)`),
   which left only ~4° of wheel angle at 100 km/h and made the car push wide.
2. "Doesn't come to a stop easily after lifting off" — coast-down was only
   `ENGINE_BRAKE 1.2 + ROLLING 0.3` (~1.6 m/s² at 100 km/h).
3. "Speed blur / speed indicator is not enough; it must feel incremental" —
   the radial blur capped at 0.05 and only started above ~57 km/h; the HUD
   speed arc and digits were speed-agnostic.

## Handling (`src/vehicle/car.ts`)

| Constant | Old | New |
|---|---|---|
| `MAX_STEER` | 0.60 | 0.60 (now tapers with speed: ×1.0 at rest → ×0.5 at 216 km/h) |
| `maxSteer` clamp | grip-derived, ~4° at 100 km/h | removed — yaw limit still enforces grip |
| `STEER_RATE` / `STEER_RETURN` | 14 / 12 | 17 / 14 |
| `LAT_ACCEL_MAX` | 19.0 m/s² | 22.0 m/s² |
| `LAT_RATE` | 11.0 | 14.0 |
| `MAX_YAW_RATE` | 3.0 rad/s | 3.3 rad/s |
| yaw response (grip) | 14 | 18 |
| `HANDBRAKE_LAT_RATE` / `LAT_LIMIT` | 0.28 / 0.58 | 0.30 / 0.62 |
| `HANDBRAKE_RESPONSE` / `DECEL` | 15 / 5.2 | 17 / 7.0 |
| `BRAKE_ACCEL` | 10.0 | 13.5 m/s² |
| `REVERSE_ACCEL` | 5.2 | 5.8 |
| `ROLLING` | 0.3 | 0.55 |
| `ENGINE_BRAKE` | 1.2 | 3.4 |
| `COAST_DRAG` | — | 0.08 (m/s² per m/s of speed, new) |

Drift still only comes from the handbrake (X); grip is higher so normal
cornering is planted. Measured on a clear 700 m highway straight (traffic
hidden for the probe, headless Chromium):

- 0–100 km/h: 5.0 s
- 100 km/h, 0.6 s of full left steer: **+22.9° heading, slip 0.07, 0 damage**
  (0.66 rad/s, ~1.9 g; old clamp pushed wide and scrubbed speed)
- Coast 100 → <2 km/h with no input: **4.62 s**
- Brake 100 → <0.5 km/h: **1.88 s**

## Speed feel (`src/core/engine.ts`, `src/camera/chase.ts`, `src/ui/hud.ts`)

- Radial speed blur (`setSpeedFx`): ramps from ~21 km/h
  (`ramp = (kph/260 - 0.08)/0.92`) with `min(0.16, ramp^1.35 * 0.135 + boost*0.02)`.
  Old cap was 0.05 at 260 km/h. Measured strength: ~0.03 at 100 km/h,
  0.047 at 133 km/h, 0.091 at 200 km/h, ~0.13 at 250 km/h. Boost adds 0.02.
- Shader blur mask moved outward (`smoothstep(0.16, 0.72, dist)`, center
  0.5/0.56) so the hero car stays crisp while screen edges smear; chromatic
  fringe scales with blur strength; vignette `0.12 + strength * 1.45`.
- FOV kick: chase 7.5 → 11.0, far 6.5 → 9.0, boost bonus 2.0 → 3.0.
  (62° base → 66° at 100, ~71° at 200.)
- HUD: speed arc line width, glow and tip dot grow with speed fraction;
  digital speed digits scale up to +8.5% and glow warmer/stronger above 70%
  of the gauge; clock/ticks unchanged.

## Verification

- `npm run check`, `npm run build` pass (`index-*.js` 880 kB / 244 kB gzip).
- `npm run qa:aaa` 19/19, `npm run qa:sprint` pass, `npm run qa:mobile` 11/11,
  `npm run qa:visual` 16 shots with 0 console issues.
- Screenshots reviewed at 100/133 km/h (clear edge smear, subtle) and 200
  km/h (strong edge streak + chromatic fringe, car sharp, 198 readout larger
  and glowing).
- `docs/screenshots/driving.jpg` refreshed; added `docs/screenshots/speed.jpg`.
