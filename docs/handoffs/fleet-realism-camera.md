# Fleet realism — camera framing & behaviour handoff

Scope: camera rig tuning in `src/camera/chase.ts` only. No public API,
`CameraState` field, mode cycle, spec value, QA script, model or other source
file was changed. `src/shared/vehicle-specs.ts` camera values were treated as
fixed inputs.

The fleet GLBs added distinct real geometry (wide hoods, a hood scoop, and the
trail's chrome bull bar with four rally lamps) and distinct ride heights, but
the hood rig still used a single hardcoded mount offset and the chase/far
rigs still grew look-ahead with speed despite the "lock car framing" comment.
The driver-eye rig also had a bad last-resort fallback. This pass fixes those
without retuning the already-reasonable rest chase/far framing or the driver
cockpit constants.

## Before → after (summary)

| Area | Before | After |
| --- | --- | --- |
| Chase look-ahead | `reach = 6.8 + sp·0.5`; `ahead = (reach + clamp(vF,0,75)·0.02)·frame` | `ahead = 6.8·frame`; removed `CHASE_LOOK_SPEED` and velocity term |
| Far look-ahead | `reach = 9.5 + sp·0.5`; `ahead = (reach + clamp(vF,0,75)·0.02)·frame` | `ahead = 9.5·frame`; removed `FAR_LOOK_SPEED` and velocity term |
| Hood mount fore/aft | `hoodForward = clamp(hood[2], 0.4, 2.2) + 0.18` | `... + 0.10` (`HOOD_BACK_OFFSET = 0.10`), 8 cm rearward for every vehicle |
| Hood mount height | `hoodUp = clamp(hood[1] − 0.52, 0.4, 1.5)` | `clamp(hood[1] − 0.52 − max(0, rideHeight − 0.62)·0.25, 0.4, 1.5)`; taller-than-GT rides trim 25% of extra ride lift (only trail changes: −3.5 cm) |
| Hood steering look | `clamp(−steer·(3.0+0.6) + lateral·0.06, ±4)` — looked **opposite** the corner | `clamp(+steer·3.6 + lateral·0.06, ±4)` — looks **into** the corner like chase/driver |
| Driver fallback anchor | `(pos.x, pos.y + driverEye[1], pos.z)` — ground-origin eye height added to sprung pose, x/z ignored | Rotates car-local `(eye.x, eye[1] − (rideHeight − 9.81/75), eye.z)` by yaw; matches ground-origin eye at rest |

Unchanged by design: chase/far rest distances, boom and height speed growth
(`CHASE_BACK_SPEED 0.15`, `CHASE_HEIGHT_SPEED 0.1`, `FAR_BACK_SPEED 0.4`,
`FAR_HEIGHT_SPEED 0.4`), portrait `frame` scaling, lateral steering/slip shift,
FOV kicks (chase 11°, far 9°, hood 10°, boost +3°; driver cap 4°), springs,
boom solid/terrain clearance, near planes, driver cockpit constants (pitch
`0.035`, look yaw `0.08`, head gain `0.0012`, body pitch/roll `0.85`/`0.8`,
vibration and impact kicks), and all `VehicleSpec` camera values.

## Mode details

### Mode 0 — chase and mode 1 — far
- Look target now sits a fixed distance ahead of the car
  (`CHASE_LOOK 6.8`, `FAR_LOOK 9.5`, multiplied only by the portrait `frame`).
  Previously it grew by `sp·0.5` **and** `clamp(vF,0,75)·0.02`, i.e. by
  ~1.1–1.6 m at the fleet top speeds and ~1.2–1.7 m under boost. That pushed
  the car origin lower in frame, contradicting the existing comment and
  reading as drag at speed.
- With the velocity term gone, the car origin sits ~0.6–0.9% of frame height
  (≈5–8 px at 900p) higher at top speed vs before; at rest nothing changes.
  Speed feel still comes from the boom/height growth, FOV kick and blur.
- Fixed look height (`py + 1.1` / `py + 1.15`), steering/slip shift and rest
  framing (`chase` 6.04–7.98 m, `far` 10.98–13.95 m for hatch/gt/muscle/trail)
  are untouched, so `qa:pov` rest framing and wall/tree boom tests keep their
  margins.

### Mode 2 — hood
- Mount is 8 cm further back on the hood for every vehicle (`hood[2] + 0.10`
  instead of `+0.18`), still inside `qa:pov`'s `|hoodFwd − (hood[2]+0.18)| <
  0.12` window with 0.08 used and 0.04 margin. This exposes more hood/fender
  paint in the lower frame and raises the visible front edge of the hood.
- `hoodUp` subtracts 25% of ride height above the GT baseline (`0.62`).
  Regular rides (hatch 0.58, gt 0.62, muscle 0.60) are unchanged; trail
  (0.76) drops 3.5 cm, pulling its camera closer to the hood surface without
  dropping so far that the bull bar overwhelms the frame.
- Steering look sign is flipped to match chase/driver (`+steer` = left):
  turning left now looks left into the corner; lateral slip hint unchanged.
- Slope-aware look, `HOOD_LOOK_REACH 24`, `HOOD_LOOK_UP 0.55`, terrain clamp
  `HOOD_CLEAR 0.35`, obstacle pull-in and FOV kick are unchanged.

### Mode 3 — driver eye
- Normal path is byte-for-byte equivalent numerically: still locks to
  `car.getDriverEyeWorld()` (GLB `DriverEye` node or procedural
  `fallbackCockpit` when the GLB is missing), with the same smoothing and
  constants. `yaw`/left-axis vectors are now hoisted and reused by the
  fallback.
- Only the last-resort branch when `getDriverEyeWorld()` returns false
  changed. It now converts the spec `driverEye` (ground-origin, local X left /
  Z forward) into the sprung car's pose instead of adding the ground-origin
  height to the ride-pose origin and ignoring seat x/z. This prevents a
  ~0.45–0.63 m eye-height error on hatch/gt/muscle/trail (and a missing seat
  offset) if that branch ever runs. `DRIVER_RIDE_SAG = 9.81/75` mirrors
  `Car.STATIC_SAG`.

## Per-vehicle geometry effect (hood)

Offline projection of the shipped GLB body meshes (16:10, vertical FOV 62°,
stationary mount; coverage = share of frame pixels, visible paint top = y
fraction from top). This is a geometry probe, not a browser capture.

| Vehicle | ride / hoodOffset[y,z] | hoodForward before→after | hoodUp before→after | cam ground Y before→after | hood paint before→after | paint top before→after |
| --- | --- | --- | --- | --- | --- | --- |
| hatch | 0.58 / [1.16, 0.72] | 0.90 → 0.82 | 0.640 → 0.640 | 1.089 → 1.089 | 9.7% → 12.8% | 0.889 → 0.856 |
| gt | 0.62 / [1.24, 0.82] | 1.00 → 0.92 | 0.720 → 0.720 | 1.209 → 1.209 | 7.5% → 10.1% | 0.917 → 0.889 |
| muscle | 0.60 / [1.30, 0.90] | 1.08 → 1.00 | 0.780 → 0.780 | 1.249 → 1.249 | 12.0% → 14.3% | 0.861 → 0.822 |
| trail | 0.76 / [1.62, 0.95] | 1.13 → 1.05 | 1.100 → 1.065 | 1.729 → 1.694 | 2.8% → 6.5% | 0.956 → 0.911 |

- Hatch/gt/muscle gain ~2.4–3.1 points of hood paint purely from moving the
  mount 8 cm back; their mount height is unchanged. Muscle already had the
  largest band plus scoop/chrome trim; it stays the most hood-heavy at ~14%.
- Trail roughly doubles visible hood paint (2.8% → 6.5%) and the visible paint
  edge moves up from 95.6% to 91.1% of frame height. The tradeoff is the bull
  bar/rally lamps rising slightly: trim top 63.7% → 61.2%, lamps 64.2% →
  61.7%, chrome bar 71.8% → 68.8% from top (bottom occupied band ~36.3% →
  ~38.8%). It remains a bottom-third element instead of taking over the view.
- `qa:pov` hood framing values after the change: fwd 0.82/0.92/1.00/1.05
  (expected 0.90/1.00/1.08/1.13, all |Δ| = 0.08 < 0.12); `hoodUp`
  0.64/0.72/0.78/1.065 (window 0.35–1.45).

## Risks, limits and tuning knobs

- No browser QA, dev server, build or Blender run was performed for this
  handoff (per task constraints). Offline GLB projection and `npm run check`
  are the only verification; visual balance still needs `qa:pov` /
  `qa:visual` confirmation.
- `HOOD_BACK_OFFSET = 0.10` uses 8 of the 12 cm `qa:pov` hood-fwd tolerance.
  Moving it further back (lower value) needs a QA tolerance update; .10 is
  the conservative compromise. Raising toward .18 restores the old framing
  and reduces hood paint.
- Trail bull-bar balance is controlled by `HOOD_RIDE_TRIM` (currently 0.25,
  ~3.5 cm drop on trail). Raising toward 0.35 shows more paint but lifts the
  bull bar/lamp top further into frame; lowering toward 0.15–0.20 keeps the
  bull bar lower but gives back paint. `HOOD_RIDE_REF = 0.62` keeps the other
  three vehicles untouched.
- `HOOD_LOOK_STEER = 3.6` (m at 24 m reach) flips hood steering to the
  chase/driver convention; the ±4 m shift clamp still bounds full lock plus
  slip. If hood yaw feels too eager in QA, reduce this constant rather than
  changing chase/driver.
- Chase/far look-ahead is now speed-independent. If high-speed reviews find
  the car too centrally framed, tune a constant reach (`CHASE_LOOK`/`FAR_LOOK`)
  or re-add a small `sp` term, but avoid restoring the velocity term that
  caused the sink.
- `DRIVER_RIDE_SAG` duplicates `Car.STATIC_SAG` (`GRAVITY/75`); if car ride
  sag changes, update this constant. It only affects the last-resort driver
  fallback when no GLB/fallback anchor is available.
- `hoodOffset`/`chase*`/`far*`/`cockpitFov` spec values were not edited and
  none are required for the changes above.

## Browser QA checklist

Run on an idle machine with the normal dev/QA setup (not run here):

- `npm run qa:pov`
  - mode cycle order `far,hood,driver,chase` and near planes `0.1` exterior /
    `0.05` driver unchanged.
  - driver idle: `|fov − cockpitFov| ≤ 0.6`, `eyeDistance ≤ 0.02`, GLB cockpit
    visible / glass hidden / fallback false; steering left/right lookYaw signs
    and headRoll still opposite; steering stays anchored; speed FOV kick
    ≤ +4° with wind suppressed; chase FOV kick still larger than driver.
  - chase framing: hatch/gt/muscle/trail rest distances within (5.0, 9.2) and
    height > 0.8; far > chase + 2.2 m and higher than chase.
  - hood framing: verify the new table (fwd 0.82–1.05 vs expected
    0.90–1.13, up 0.64–1.065) passes the `< 0.12` / `>0.35 <1.45` gates.
  - wall + tree: chase/far boom pull-in and gaps unchanged; hood camera stays
    clear at the nose (`fwd` 0.5–1.5, `up` 0.3–1.6, gap ≥ 0.25).
  - phone portrait/landscape all 16 views still pass (portrait chase/far
    `frame` scaling untouched).
  - GLB-blocked procedural cockpit fallback test still shows the fallback
    cockpit and steers its wheel (normal fallback path, not the new driver
    branch).
- `npm run qa:lanes` — camera mode/state checks and tiered flow still green;
  no lane/camera contract changed.
- `npm run qa:visual` — review `desktop-{hatch,gt,muscle,trail}-{chase,far,hood,driver}.png`,
  `06b-hood-cam`, and the phone framing shots:
  - hood: paint band/visible hood edge larger on all four; trail shows
    meaningfully more green hood paint while the bull bar/lamps stay a
    bottom-third element, not the whole view;
  - drive and steer left/right in hood mode: view should turn **into** the
    corner (same direction as chase/driver), smooth and not over-rotated;
  - at top speed / boost in chase and far: car stays locked vertically (no
    sinking toward the bottom edge) while FOV/boom still give speed feel;
  - driver mode: cockpit, wheel and road sightline unchanged on all vehicles.
- Optional smoke: `npm run qa:handling` (camera mode toggles only) and
  `npm run qa:garage` (no camera contract change) if the full tier is being
  run.
