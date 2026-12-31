# Handoff — player-car render glitch fix (`fix/player-car-glitch`)

Date: 2026-12-31. Status: **merged to `main` (fast-forward `12543dc`,
combined main `ccbe0d8`) and deployed (Worker
`7d696ebf-5f0a-4149-9cc8-184d05af494a`, bundle `assets/index-BbYg288j.js` +
`index-BmC11Y7k.css`, 10 live suites green).**
Base: `main` @ `8c9564f` (docs
after the `integrate/mp-ui-map-polish` deploy). User brief: fix the
glitching of the player's car in the driving game — find the actual root
cause first (do not assume missing/irregular network updates), then render
the player car from smooth interpolated/predicted state everywhere instead
of snapping/jittering; verify at normal and degraded network rates and keep
`qa:race` green.

## Root cause (measured, not assumed)

The glitch was **not** network updates and **not** the local prediction /
reconciliation path. It was frame-loop timestamp jitter in
`src/core/engine.ts`:

- `Engine.start()` sampled `performance.now()` when the rAF callback ran and
  derived `dt` from that, instead of using the rAF presentation timestamp
  argument. Callback scheduling jitter alternated the engine frame `dt`
  around the fixed 120 Hz physics step (e.g. 20.2 ms then 13.0 ms against a
  steady 16.7 ms rAF cadence).
- `Car.update(dt)` advances its fixed-step accumulator by that `dt` and
  renders `renderPos`/`renderYaw` by interpolating `prevPos → pos` with
  `alpha = accumulator / FIXED_STEP`. That interpolation is faithful, so an
  uneven `dt` becomes uneven per-frame displacement: the predicted player
  car, its wheels/body and the chase camera (which consumes the same
  rendered telemetry pose) visibly judder even though the simulation is
  deterministic and the network is quiet.
- The local car is already client-simulated: snapshot handling never writes
  the local pose (`applySnapshotCars` local branch leaves pose alone;
  `reconcileLocal` only compares the echo and calls `onSnap` above the 3 m
  threshold). Normal reconciliation echo error measured 0.001–0.006 m with
  0 snaps.

Probe evidence at a constant full-throttle straight (`smooth3.mjs`, exact
unrounded render pose; second difference of per-frame render velocity over
the same 189-frame accelerating segment, speed ~25.8 → 98.6 km/h):

| Build | d2v mean (m/s²) | d2v max | Engine dt − rAF cadence | Max displacement error |
|---|---|---|---|---|
| `main` `8c9564f` (old timestamp) | 0.907 | 3.564 | p95 1.2 ms, max 1.7 ms | 0.0353 m |
| branch (rAF timestamp) | 0.001 | 0.039 | 0.000 ms | 0.0007 m |

Earlier correlation probe: on `main`, render-velocity deviation correlated
0.86 with engine-dt error; with the rAF timestamp the correlation dropped
to −0.07. The old build's remaining second difference is mostly the 1 cm
rounding of the public `snapshot().pos` (the new additive exact render-pose
readback removes that quantization in QA).

Multiplayer normal and degraded-link probes on the old build showed the
same local-car velocity jitter (d2v mean 0.82–0.94, max 4.1–6.0 m/s²) with
**0 extra snaps** and reconciliation distance 0.005–0.006 m, confirming the
network was not the cause.

## Changes

- `src/core/engine.ts` — rAF loop uses the callback `time` argument for
  `dt`: `Math.min(Math.max((time - this.last) / 1000, 0), 0.05)`. Clamping
  is unchanged from before (50 ms cap for background-tab / hitch safety);
  the lower bound now also guards a non-positive first frame. `this.last`
  is still seeded with `performance.now()` at `start()`.
- `src/vehicle/car.ts`, `src/main.ts` — additive QA diagnostics only:
  `Car.getPhysicsStats()` and the `CarPhysicsSummary` type returned by
  `__HD__.carPhysics()` gain `renderPosition: [x, y, z]` and `renderYaw`
  (the exact unrounded interpolated pose the mesh, wheels and effects use;
  `telemetry.position`/`forward`/`quaternion` and the chase camera are
  synced from the same `renderPos`/`renderYaw`). No runtime behaviour or
  exported signatures changed.
- `scripts/qa-race-browser.mjs` — new `runSmoothnessBrowser` section (6
  checks, `qa:race` 119 → 125):
  1. Solo: engine frame `dt` follows the clamped rAF cadence
     (`maxDtDiffMs <= 0.25`; old build measured 1.2–5.6 ms) and the
     predicted car renders smoothly (`d2vMean <= 0.2`, `d2vMax <= 2.0`;
     old main measured 0.9 / 3.6–6.0) with exact render-pose readback and
     `snapshot().pos` matching the render pose (`telemetryErrMax <= 0.02`,
     rounding bound 0.007 m).
  2. Multiplayer: host on a Playwright `routeWebSocket` impairment shim
     (70–160 ms latency + jitter, 12% state loss, 600 ms burst hold then
     flush) and peer on a normal link. The shim keeps an ordered FIFO per
     direction (a real WebSocket never reorders), exposes exact counters,
     and restores the healthy ordered link at the end. Checks: impairment
     was exercised and server ack/reconciliation converge within a bounded
     4 s wait (captured atomically when `inputSeq - ackSeq <= 2` and
     `reconcile.seq >= ackSeq - 2`, `reconcile.dist < 0.5`); degraded-link
     local car stays predicted with 0 snaps/jumps, gap-free render motion
     and 0 `snapShakeCount`; normal peer likewise; clean console.
  3. Harness-only fix exposed by steadier pacing: the existing highway
     browser check captured `progressM` rounded to 0.1 m, then compared it
     with `> 3` although its wait used raw `hud.progressM > 3` (3.03 m
     rounded to `3` and tripped the check). It now captures raw metres; the
     `> 3 m` threshold and HUD text assertions are unchanged.
  4. The new smoothness metric divides displacement by the frame's simulated
     time (`min(rAF dt, 50 ms)`) so an OS/GC hitch (> 50 ms frame, where the
     engine deliberately clamps `dt`) is not misread as a smoothness
     regression; the old timestamp bug still fails because its movement
     follows a different clock than the clamped rAF delta (and
     `maxDtDiffMs` checks that directly).
- The existing injected > 3 m echo-error snap regression check in
  `scripts/qa-race-browser.mjs` is untouched and still passes
  (`snapShakeCount` 0 → 1, phase stays `racing`).

## Verification (branch build `assets/index-BO0btJPS.js` 1,436.77 kB /
415.15 kB gzip + `assets/index-BmC11Y7k.css` 183.64 kB / 32.31 kB gzip)

| Check | Result |
|---|---|
| `npm run check`, `npm run check:worker`, `npm run test:worker` | pass; worker tests 2/2 |
| `npm run build` | pass; no type errors |
| `qa:race` (no URL, own local `wrangler dev --local` on :8787) | **125/125 PASS**, 0 console issues; smooth checks: solo `maxDtDiffMs 0`, `d2vMean 0.0012`, `d2vMax 0.073`, `telemetryErrMax 0.0066`; degraded link `stateSent 91 / dropped 9 / flushed 12`, ack 169 / input 170 / rec seq 169 / dist 0.003; degraded local `d2vMean 0.0011`, `d2vMax 0.073`, 0 snaps/jumps; peer same; injected snap check still PASS |
| Smoothness section repeated standalone on the branch build | 8/8 consecutive clean runs under host load 4–5 (d2v mean 0.001–0.012, max ≤ 0.12, 0 snaps/jumps, ack convergence each run) |
| Full 16-suite serial browser matrix on branch preview (0 console issues) | `qa:smoke` PASS (22 s), `qa:mobile` 20/20 (10 s), `qa:preview` 21/21 (0 s), `qa:sprint` PASS (18 s), `qa:garage` 20/20 (41 s), `qa:aaa` 22/22 (15 s), `qa:crash` 11/11 (3 s), `qa:circuit` 35/35 (29 s), `qa:endless` 19/19 (23 s), `qa:roads` 113/113 (11 s), `qa:damage` 54/54 (71 s), `qa:solid` 79/79 (10 s), `qa:pov` 106/106 (89 s), `qa:lanes` 27/27 (64 s), `qa:handling` 9/9 (44 s), `qa:visual` PASS (50 s) |
| Old-build vs branch degraded MP probe (`mp-smooth-probe.mjs`, 70–160 ms jitter, 12% state loss, 600 ms burst, high speed) | old: local d2v mean 0.82 / max 5.99, 0 snaps; branch: d2v mean 0.001 / max 0.073, 0 snaps/jumps, reconcile dist 0.001–0.004 |

Host-load note: `qa:race` attempts on a host with load average spikes
(3–23 from other apps) flaked on pre-existing timing checks (highway browser
`waitForFunction` 4 s timeout, `progressM` rounding boundary), never on the
new smoothness checks once the ordered shim and raw `progressM` capture
were in place; the passing 125/125 run was at load ~2.3. No thresholds in
the old checks were weakened.

## Investigated but deliberately out of scope (follow-up)

While verifying degraded network rates, the existing server pose-budget
validator was found to permanently freeze a player's **server-authoritative**
pose/progress after a long full blackout at speed. `RACE_RULES.maxForwardStepMeters`
is 34 m; `refillPoseBudget` caps the token bucket at 34 m and
`poseStepAllowed` rejects any single state step > 34 m, while
`advanceRacerProgress` also rejects single deltas > 34 m. Reproduced with
`mp-loss-probe` at ~136 km/h with a 1.6 s full stall: the local predicted car
kept driving smoothly (0 snaps, reconcile dist 0.01 m), but the server's
stored pose/local sequence froze at seq 230 while the client's inputSeq
reached 349 (acks/inputs kept streaming), so peers saw a stale pose and
standings stopped advancing until the client slowed inside the window.

This is a netcode/anti-cheat policy issue, not the frame-loop rendering
glitch, and it does not cause local-car jitter, snapping or teleporting.
Changing it needs a bounded stall catch-up design (e.g. server-time-backed
catch-up above 34 m with sub-stepped progress) reviewed against the raw
anti-cheat QA. Tracked as a follow-up in `docs/TASKS.md`; the shared
anti-cheat rules and worker were not modified on this branch.

Fixed on the separate follow-up branch `fix/net01-stall-catchup` (see
below).

## NET-01 follow-up — delivery-stall catch-up (`fix/net01-stall-catchup`)

Branch from `main` `0109740`, merged to `main` in `53ac968`
(fast-forward) and deployed 2027-01-01 (Worker
`f9f9e93a-6560-4f50-856d-bb1db2385f47`; live bundle
`assets/index-C5SovrK5.js` + `assets/index-BmC11Y7k.css`; 10/10 live
suites green, 0 console issues). Touched `src/shared/race-rules.ts`, `src/shared/track.ts`,
`worker/race-room.ts`, `scripts/qa-race-w22-raw.mjs`.

**Root cause (measured).** The client streams state at 20 Hz; the worker
refills the pose bucket for elapsed time but caps it at 34 m and rejects
any single >34 m state step, and `advanceRacerProgress` also rejects >34 m
deltas. After a delivery blackout the buffered burst's cumulative distance
exceeds 34 m, the bucket spends once, every later state in the burst and
every fresh state beyond the 60 m anchor fails the cap, so the server pose
and progress freeze while inputs keep acking. Reproduced at ~136 km/h with
a 1.6 s hold: server `reconcile.seq` stuck at 230, client `inputSeq` 349,
0 local snaps.

**Design.**

- **Stall credit** (`src/shared/race-rules.ts`): `RACE_ARBITRATION` adds
  `poseStallGapMs: 120`, `poseStallMaxGapMs: 10000`,
  `poseStallCreditTtlMs: 1500`, `progressCatchUpStepMeters: 30`.
  `PoseStallCredit { meters, untilMs }`. On a state arrival with gap
  ≥ 120 ms, `grantPoseStallCredit` credits only the clipped part of the
  elapsed-time refill at the existing pose rate
  (`maxPlausibleSpeedMs * poseRateFactor`, 1.6): `before + full - after`
  where `full = rate * min(gap, 10 s)`, capped at
  `maxPoseStallCreditMeters` (10 s of pose-rate allowance: 814 m hatch /
  985 m gt / 1132 m muscle / 710 m trail — under half of the 2738 m
  circuit), TTL refreshed only when credit is added, live credit reset
  once expired. `poseStepAllowedWithCatchUp` allows the unchanged 34 m
  per-message cap plus live credit against bucket + credit (+ 0.05 m
  slack); `spendPoseWallet` spends the bucket first, then credit. The
  long-run average speed bound is unchanged (never faster than the
  existing `maxSpeed * 1.6` pose tolerance).
- **Sub-stepped progress** (`advanceRacerProgressCatchUp`): deltas
  ≤ 34 m fast-path to the unchanged `advanceRacerProgress`; longer
  credit-backed catch-up steps walk the track centreline in ≤ 30 m
  sub-steps through `advanceRacerProgress`, then apply the real final
  pose, so sector gates, lap wraps, finish and `lastEventLapTime` process
  in order. Events merge into `p.events` (inner calls use module scratch
  events), `p.finished` stops the walk. `advanceRacerProgress` itself is
  untouched — solo/QA > 34 m shortcut/teleport rejection stays intact.
- **Highway projection**: `trackProgressAtInto`/`trackProgressAt`/
  `trackWithinCorridor`/`withinTrackCorridor` gain a trailing
  `scanMeters = 60` (passed to `endlessProgressAtInto`; ring path
  unchanged). The worker widens the corridor scan only while credit is
  live (and the progress scan only for a catch-up that clips at the
  default window), so a long highway jump finds the true road position.
- **Worker wiring** (`worker/race-room.ts`): `RoomPlayer` gains
  `poseStallCredit` and `lastStateAtMs`; both reset in
  `createRoomPlayer`, `resetRacePlayer`, `beginRace`, respawn and
  reconnect resume (`handleHello` also clears `lastStateAtMs` so a
  reconnect does not mint credit); validated in `normalizeStoredRoom`.
  `handleState` refills, grants credit on arrival gap, records
  `lastStateAtMs`, widens the highway corridor scan while credit is live,
  checks the wallet and spends it. `advanceProgress` calls
  `advanceRacerProgressCatchUp` with a highway scan of
  `ceil(max credit + 34 + 60)`.

**Verification (branch build `assets/index-C5SovrK5.js` +
`assets/index-BmC11Y7k.css`).**

- `npm run check`, `check:worker`, `test:worker` 2/2, `build` pass.
- `qa:race` **133/133**, 0 console issues (125 pre-existing + 8 NET-01
  raw checks): 1.6 s burst flush of 48 held states at 38 m/s (progress
  ≈ 60.8 m, next fresh state +1.27 m), 8.2 s silent gap then 861 m jump
  across sector gate 1 (progress 923.49 vs expected 923.5, lap 1), 300 m
  over-wallet jump rejected with pose/progress frozen and ack advancing
  (settled seq 51), fresh +1.3 m state accepted, highway 121 m catch-up
  beyond the 60 m scan (progress 113, fresh 114.3), wallet unit (clip
  credit 237.68 m, bucket 34 m spent first, credit 66 m, TTL expiry,
  cap 1132 m), progress unit (`advanceRacerProgress` rejects 60 m jump;
  catch-up walks gate 1, gate 2, lap 2, finish in order).
- Solo regression on the same build (preview `127.0.0.1:4198`):
  `qa:smoke` PASS, `qa:sprint` PASS, `qa:circuit` 35/35 (shortcut/teleport
  checks unchanged).
- `mp-loss-probe` 1600 ms hold at ~136 km/h (32 held states flushed):
  server seq/ack/inputSeq now track after the flush (350/351/351),
  reconcile dist 0–0.01 m, 0 snaps, car continues past z ≈ 305 m (base
  `main`: seq froze at 230 while inputSeq reached 349). 3000 ms hold
  (61 held states): seq 436/437, 0 snaps.
- Host-load note: one earlier full `qa:race` run at load ≈ 6.4 failed
  the pre-existing `smooth mp` 4 s convergence wait (snapshots stalled
  after the 600 ms hold, `ack 128` while `inputSeq 242`); the isolated
  smooth-mp probe passed twice and the rerun passed 133/133. No
  assertions or thresholds were weakened.

**Known limit (pre-existing, out of scope).** The worker's 120 msgs/s
per-socket rate limiter still closes the socket (`CLOSE_RATE_LIMIT` 4008)
if a client holds all 20 Hz sends for ~8 s and the socket then delivers
the 164 queued states as one burst; `mp-loss-probe 8200` hits this (the
client reconnects). NET-01's 10 s credit math is covered by the raw
single-catch-up check and a 3 s burst probe. Coalescing/dropping stale
queued client states would be a separate follow-up.

## Landing

- Fast-forwarded `main` to `12543dc`; `integrate/audio-v2` was merged on
  top in `ccbe0d8` (both branches verified together on the combined build:
  `assets/index-BbYg288j.js` + `assets/index-BmC11Y7k.css`; `qa:race`
  125/125 incl. smoothness checks, `qa:audio` 35/35, `qa:smoke` PASS,
  `qa:crash` 11/11, `qa:damage` 54/54).
- Deployed 2026-12-31 from `ccbe0d8` / `3fcaf1b`: `npm run deploy` exit 0,
  Worker `7d696ebf-5f0a-4149-9cc8-184d05af494a`; live HTML serves
  `assets/index-BbYg288j.js` + `assets/index-BmC11Y7k.css`; 10 live suites
  green with 0 console issues (`qa:aaa` 22/22, `qa:smoke`, `qa:crash` 11/11,
  `qa:sprint`, `qa:garage` 20/20, `qa:circuit` 35/35, `qa:preview` 21/21,
  `qa:mobile` 20/20, `qa:damage` 54/54, `qa:audio` 35/35).
- PF-00 perf gate was not touched by this branch.
