# W22 handoff — Server-authoritative race backend (validation, damage, wreck/respawn, results, rematch)

Status: implemented on branch `feat/v0.8-w22` (awaiting merge approval; final
combined status, verification and limits in `docs/handoffs/W22.md`).
Owned files changed: `worker/race-room.ts`, `src/shared/race-rules.ts`
(pure additive helpers only), `docs/handoffs/W22-backend.md`.

`PROTOCOL_VERSION` stays `1`. All W21 messages, close codes
(`4001` replaced, `4003` room full, `4004` room in progress, `4008` rate
limit), snapshot tuple shape (14 numbers), 30 Hz tick, 20 Hz snapshots, and
roster fields are preserved. W22 adds authoritative per-racer race state,
cost-free validation counters, contact damage, wreck → respawn, finish,
results, abandoned-racer bookkeeping and rematch reset.

## 1. Shared pure helpers added (`src/shared/race-rules.ts`)

Additive exports; no existing export or signature changed.

- `RACE_ARBITRATION` — all validation/arbitration thresholds (see §2–§4).
- `maxPlausibleSpeedMs(boostSpeedKph)` — per-vehicle speed cap.
- `PoseBudget`, `refillPoseBudget`, `poseStepAllowed`, `spendPoseBudget` —
  token-bucket pose plausibility.
- `CarBodyPose`, `carBodyGap` — two-circle car footprint
  (circles at `±bodyOffset` along heading, radius `bodyRadius`); returns the
  gap in metres (`< 0` touching/interpenetrating).
- `contactDirection(carX, carZ, carYaw, halfTrack, otherX, otherZ)` —
  local-frame impact direction (`front`/`front-corner`/`side`/`rear`/
  `rear-corner`) using the same classification as `Car.handleCrash`
  (`halfLength = 1.1`, `halfWidth = max(0.7, track/2)`).
- `CarDamageSpec`, `CarContactDamageResult`, `carContactDamage(...)` —
  symmetric car-car damage from authoritative poses.
- `WallContactDamageResult`, `wallContactDamage(...)` — wall damage from a
  validated contact point.

## 2. State validation formulas & thresholds

All validation runs in `handleState` only while `phase === 'race'` and the
racer is `status === 'racing'` and not `wrecked`.

| Rule | Behaviour |
|---|---|
| Phase gate | `countdown`: advancing `state.seq` is acked (`ackSeq = max`), grid pose untouched. `race` with `status !== 'racing'` or `wrecked`: advancing seq acked, frozen pose kept. `lobby`/`results`: ignored. |
| Seq monotonicity | First racing sample is accepted when `!stateAccepted` (any seq ≥ 0); afterwards `seq > state.seq` strictly required. Duplicate/stale samples return silently (no ack change). `inputSeq` is tracked separately from `ackSeq` so a `state` arriving before `input` for the same seq never swallows the input. |
| Clamps | `x ∈ [-700, 700]`, `y ∈ [-5, 40]`, `z ∈ [-700, 700]`; `yaw` wrapped to `[-π, π]` (`atan2(sin, cos)`); `steer ∈ [-1, 1]`; `flags = int(flags) & 14` (`BOOSTING 2 | DRIFTING 4 | REVERSING 8`; server owns `DISCONNECTED 1`, `WRECKED 16`, `INVULN 32`). |
| Corridor | Reject if `withinRaceCorridor(x, z)` is false: distance from circuit centreline `> CIRCUIT_CORRIDOR_HALF_WIDTH (7) + CIRCUIT_RUNOFF_WIDTH (2.5) + RACE_RULES.corridorPadding (1.5) = 11.0 m`. Rejected pose is dropped (last valid pose/progress kept), advancing seq is still acked, `rejectedStates++`. |
| Speed cap | `maxPlausibleSpeedMs(boostSpeedKph) = (boostSpeedKph / 3.6) * 1.10 + 2.0` m/s, applied to the **vector magnitude** of `(vx, vz)` (scaled down uniformly, direction preserved). |
| Pose budget | Per-player token bucket `poseBudget {meters, atMs}`. On each otherwise valid sample: `dt = clamp((now - atMs)/1000, 0, 1.5)`; `atMs = now`; `meters = min(34, meters + maxSpeed * dt * 1.6)` (`34 = RACE_RULES.maxForwardStepMeters`, `1.6 = poseRateFactor`). Initialized `{meters: 0, atMs: raceStartedAt}` at GO; reset to `{0, now}` on respawn. Step distance = Euclidean `hypot(x - prev.x, z - prev.z)` against last accepted pose. Reject if `distance > 34` or `distance > meters + 0.05` (`poseBudgetSlackMeters`); on accept `meters = max(0, meters - distance)`. |
| Ack | Any accepted state, or any advancing rejected state (corridor/budget), sets `ackSeq = max(ackSeq, seq)`. Snapshot `ackSeq` = `player.ackSeq`; snapshot car tuple index 1 (`seq`) = last accepted state seq (0 on grid / after reconnect reset until first accepted state). |

Speed caps and respawn HP by vehicle (`src/shared/vehicle-specs.ts`):

| Vehicle | `boostSpeedKph` | max plausible speed | max HP | respawn HP (`round(maxHp*0.6)`) | `damageTaken` | mass | track |
|---|---|---|---|---|---|---|---|
| hatch | 160 | 50.89 m/s | 90 | 54 | 1.15 | 1050 | 1.56 |
| gt | 195 | 61.58 m/s | 100 | 60 | 1.00 | 1280 | 1.71 |
| muscle | 225 | 70.75 m/s | 120 | 72 | 0.92 | 1560 | 1.66 |
| trail | 140 | 44.78 m/s | 150 | 90 | 0.82 | 1900 | 1.72 |

Validation samples/rate: `MAX_MESSAGES_PER_SEC = 120` per socket (unchanged);
message size cap inside `parseClientMessage`/`MAX_MESSAGE_BYTES` unchanged
(WS close 1009 for oversize). Rejected poses/hits are **counted**
(`rejectedStates`, `rejectedHits`, persisted) not sent as `error` messages.

## 3. Contact damage arbitration

Damage always uses the shared formula from `src/shared/damage-rules.ts`:

```
ΔHP = 0.29 * v^1.5 * clamp((otherMass / ownMass)^0.6, 0.35, 2.5) * dirFactor * kindFactor * spec.damageTaken
```

`computeImpactDamage` ignores impacts with `v < DAMAGE_RULES.minClosingSpeed
(3.0 m/s)` (returns `hpLoss: 0`). Direction factors: front `1.0`,
front-corner `1.1`, side `1.15`, rear `0.85`, rear-corner `0.95`. Wall and
car-car both use `kindFactor = 1.0` (`'wall'` / `'traffic'` kind ids).
`v` is clamped `[3, 90]` m/s for cars and `[2, 45]` m/s for wall reports
(wall reports `2..3 m/s` pass cooldown validation but deal 0 HP and emit no
event).

### 3.1 Client `hit` report (`kind: 'car'`)

Accepted only when all hold:

1. `phase === 'race'`, attacker `status === 'racing'`, not `wrecked`, has a
   state, and attacker `invulnUntil <= now`.
2. `target = trunc(msg.target)` exists, `target.id !== attacker.id`,
   `target.connected`, `target.status === 'racing'`, not `wrecked`, has a
   state, and `target.invulnUntil <= now`.
3. `closingSpeed` finite and `3.0 <= closingSpeed <= 90` m/s.
4. Shared unordered-pair cooldown elapsed: `now - hitCooldowns[min:max] >= 350 ms`.
5. Per-attacker report limit: `<= 6` accepted car hits per rolling 1000 ms
   window (`attackerHitWindowMs`, `attackerHitMaxPerWindow`).
6. Proximity: two-circle body gap `carBodyGap(attacker, target) <= 2.5 m`
   (`hitContactToleranceMeters`; gap is negative when bodies touch/overlap,
   so this allows up to 2.5 m clear space for latency).

On accept, the pair cooldown is stamped, then both cars take symmetric
damage computed **server-side** from authoritative poses (never from client
`nx/nz/pointX/pointZ`):

- `attacker` direction = `contactDirection` of the vector from attacker
  centre to target centre; `target` direction = reciprocal. Head-on ram:
  attacker `front` (1.0), target `rear` (0.85). Side contact: `side` (1.15).
- Mass factor uses each car's `mass` and the other car's `mass`
  (`other/own`), `colliderKind = 'traffic'`.
- Both HP losses are multiplied by each car's own `spec.damageTaken`.
- Server-derived normal = unit vector attacker → target; contact point =
  midpoint of centres.
- A car at `hp <= 0` becomes wrecked synchronously (see §4); **both cars can
  wreck from one impact**.

### 3.2 Client `hit` report (`kind: 'wall'`)

Accepted only when all hold:

1. Same racing/connected/state/invuln gate as above.
2. `2.0 <= closingSpeed <= 45` m/s.
3. Per-player wall cooldown `300 ms` (`lastWallHitAt`).
4. Attacker's current authoritative pose is inside the corridor.
5. `hypot(pointX - state.x, pointZ - state.z) <= 7 m`.
6. Direction from `pointX/pointZ` in the car's local frame; `ownMass =
   otherMass = spec.mass`; `colliderKind = 'wall'`; multiplied by
   `spec.damageTaken`.
7. Only the reporting car takes damage (no `hit` event; only `damage`, then
   `wreck` if HP reaches 0 with cause `'wall'`).

`nx/nz` in the report are validated as finite by `parseClientMessage` but
not trusted/used.

### 3.3 Snapshot overlap scan (missed-report fallback)

Runs every 30 Hz race tick (`scanOverlaps`):

- Eligible pair: both `connected`, `status === 'racing'`, not `wrecked`,
  both `invulnUntil <= now`, state present, pair cooldown `350 ms` elapsed
  (same map as reported hits — no double hit in a window).
- Trigger: two-circle bodies interpenetrate by more than `0.15 m`
  (`carBodyGap < -0.15`), and relative closing speed along the line of
  centres (`(va - vb) · unit(b - a)`) `>= 3.0 m/s` (clamped to 90). For
  near-coincident centres (`< 0.25 m`) the relative speed magnitude is used.
- Applies the same symmetric `applyCarContact` as §3.1 with
  `source: 'overlap'`, attacker = lower index in the race-eligible scan
  (damage is symmetric; direction labels follow that ordering). Clean
  side-by-side cars without interpenetration never trigger.

Disconnected-within-grace cars are non-collidable ghosts for arbitration
(skipped by the overlap scan and rejected as hit targets); they stay in
snapshots with `CAR_FLAG_DISCONNECTED` until grace expiry.

### 3.4 Event payloads (server → all clients)

Existing W21 messages unchanged. New event shapes:

`hit` (car-car accepted by report or overlap; sent before `damage` events):

```json
{
  "t": "event", "type": "hit",
  "attacker": 1, "target": 2, "kind": "car", "source": "report",
  "closingSpeed": 20,
  "amount": 22.048, "hp": 77.952, "targetHp": 77.952,
  "attackerDamage": 25.938, "attackerHp": 74.062,
  "nx": 0, "nz": 1, "pointX": 12.34, "pointZ": -386.5
}
```

- `attacker` / `target`: player ids (`source: 'report' | 'overlap'`).
- `amount`, `hp`, `targetHp`: HP lost / remaining HP **of the target**.
- `attackerDamage`, `attackerHp`: HP lost / remaining HP **of the attacker**
  (both included for symmetric UI/audio; values are already clamped to 0).
- `nx, nz`: server normal attacker → target; `pointX, pointZ`: centre
  midpoint (2-decimal rounding).

`damage` (one per damaged car, car or wall):

```json
{
  "t": "event", "type": "damage",
  "id": 2, "amount": 22.048, "hp": 77.952, "maxHp": 100,
  "kind": "car", "by": 1, "closingSpeed": 20,
  "x": 12.34, "z": -386.5
}
```

- `by`: other car's player id for `kind: 'car'`, `null` for `'wall'`.
- `x, z`: midpoint (car) or client contact point (wall).
- `hp` is authoritative, rounded to 3 decimals; report/snapshot HP is the
  single source of truth for UI and local car durability.

Other W22 events (all `{t:'event', type, ...}`):

```json
{ "t": "event", "type": "wreck", "id": 2, "name": "Bee", "s": 412.5, "lateral": 1.2, "at": 1730000016000, "hp": 0, "cause": "car" }
{ "t": "event", "type": "respawn", "id": 2, "s": 398.5, "lateral": 0, "x": -112.05, "y": 0.06, "z": -387.56, "yaw": 1.5578, "hp": 60, "invulnUntil": 1730000017500, "at": 1730000016000 }
{ "t": "event", "type": "lap", "id": 1, "lap": 2, "lapTimeMs": 48210, "bestLapMs": 48210, "raceTimeMs": 96420 }
{ "t": "event", "type": "finish", "id": 1, "name": "Ace", "vehicle": "gt", "position": 1, "timeMs": 149870, "bestLapMs": 48210, "lap": 3 }
{ "t": "event", "type": "wrongWay", "id": 3, "wrongWay": true, "s": 812.3 }
{ "t": "event", "type": "raceEnd", "reason": "allFinished", "standings": [ /* RacerResult[] */ ] }
{ "t": "event", "type": "playerJoined", "id": 4, "name": "Dee", "vehicle": "trail", "paint": 1325891 }
{ "t": "event", "type": "playerLeft", "id": 4, "name": "Dee", "reason": "left" }
```

- `wreck.at` = server epoch ms when auto-respawn fires; `cause` is `'car'`,
  `'wall'`, `'wreck'` (hint fallback) or `'resume'` (resent only to the
  reconnecting owner).
- `playerLeft.reason` = `'left'` (explicit `leave`) or `'expired'` (15 s
  reconnect grace elapsed / pruned on hello).
- `raceEnd.reason` = `'allFinished' | 'allAbandoned' | 'timeout'`.

## 4. Wreck → beat → upstream respawn

1. **Wreck trigger**: authoritative HP drops to `<= 0` in `damagePlayer`
   (car or wall). `hp = 0`, `wrecked = true`, `wreckS`/`wreckLateral`
   recorded from `progressAt(state.x, state.z)` (lateral clamped to
   `±CIRCUIT_TRACK_WIDTH`), `wreckedAt = now`,
   `respawnAt = now + 1600` (`RACE_RULES.wreckBeatSeconds = 1.6`),
   `invulnUntil = 0`, input cleared, state `vx = vz = steer = flags = 0`
   (pose frozen during the beat; snapshot flags gain `CAR_FLAG_WRECKED = 16`).
   Broadcast `event wreck`. Both cars can wreck in the same contact.
2. **Client `wreck` hint** (`{t:'wreck', s, lateral}`): ignored unless
   `phase === 'race'`, racer is racing, not already wrecked, **and server HP
   is already `<= 0`**. In normal play damage starts the wreck synchronously,
   so the hint is a safety net only; it never lets a client self-wreck at HP
   > 0.
3. **Beat**: while `wrecked`, `handleState`/`handleInput` only ack seq;
   progress and wrong-way updates skip the car; overlap scan and hit reports
   skip it; snapshot HP = 0, flags include `WRECKED`.
4. **Respawn** (`processWrecks` in the alarm tick once `now >= respawnAt`):
   - `selectRespawnPose(wreckS, others)` from shared `race-rules`: target
     `wreckS - 14 m` (`respawnBackMeters`), clamped to
     `sectorStart + margin` (shared helper uses
     `respawnSectorMargin = 4` with a ≤2 m safety floor so it never lands
     on/ahead of the wreck), heading = track tangent, lateral chosen from
     free-lane candidates `[0, ±5.2, ±2.6, ±3.8]` (inside asphalt) with
     ≥ clearance from other racers within 9 m (`others` = other
     racing/finished seats with a state, via `progressAt`).
   - State becomes `{seq: keep previous seq, x, y: 0.06, z, yaw, vx:0, vz:0,
     steer:0, flags:0}`; `hp = max(1, round(maxHp * 0.6))`;
     `invulnUntil = now + 1500` (`respawnInvulnSeconds = 1.5`);
     `wrecked = false`, `respawnAt = 0`, input cleared, pose budget reset
     `{0, now}`, `stateVersion++`.
   - Progress: `applyRacerRespawn(progress, newS, raceNowSeconds)` (wraps
     `s`/`prevS`, subtracts backward delta from `distance`, clears
     wrong-way, increments progress respawn count; no lap/sector credit).
     `progressVersion = stateVersion` so the next accepted state resumes
     normal progress.
   - `respawnCount++`; `lastRespawn` notice stored with
     `{id, s, lateral, x, y, z, yaw, hp, invulnUntil, at, sentAt, resends,
     pending: true}`.
   - **Messages**: `respawn` message broadcast to all clients, then
     `event respawn` broadcast (payload above).
   - **Reliable delivery**: `resendPendingRespawns` runs every tick; while
     `pending && connected`, resends the `respawn` message **to the owner
     only** at most every `600 ms`, up to `4` resends, stopping at
     `3000 ms` after `at` or when the server receives
     `{t:'respawnAck'}` from that owner (`pending = false`).
   - **Reconnect mid-race**: on `hello` with a valid token the server sends
     `go`, then:
     - if wrecked: `event wreck` with `cause:'resume'`;
     - else if a `lastRespawn` is pending or `invulnUntil > now`: resend
       that `respawn`;
     - else: a **position-resync `respawn` message** carrying the player's
       current authoritative pose, `hp` and remaining `invulnUntil`
       (0 when expired). This is not a new wreck/respawn; see §8.
   - Invulnerability: while `invulnUntil > now`, `CAR_FLAG_INVULN = 32` is
     set in snapshot flags for that car, hit reports naming it as attacker
     or target are rejected, and the overlap scan skips it. The server does
     not simulate car-car physical collision; the client should ghost the
     car (translucent, no remote-collision damage reports).
   - Boost restore (`RACE_RULES.respawnBoostFraction = 0.5`) is
     client-side only; server has no boost reserve state.

## 5. Progress, laps, finish, wrong-way

- `beginRace(now)`: at `phase === 'countdown' && now >= countdownEndsAt`
  sets `phase = 'race'`, `raceStartedAt = countdownEndsAt`,
  `lastTickAt = now`, `firstFinishAt = 0`, `results = []`; seeds missing
  grid states (`seq: 0`, `y = 0.06`, zero velocity/flags), per-racer
  `RacerProgress` from `createRacerProgress(grid.s, laps, String(id), name)`,
  resets race fields, sets every player `status = 'racing'`, persists,
  broadcasts `lobby`, sends `go {startAt}`.
- Alarm tick order while `phase === 'race'` (only when at least one socket
  is connected):
  1. `advanceProgress(now, dt)` — for each racing, non-wrecked racer whose
     `stateVersion` changed since last tick, runs
     `advanceRacerProgress(progress, x, z, raceNowSeconds)`. Emits
     `lap` events for every `'lap'` event (lap number
     `min(totalLaps, lapTimes.length)`, `lapTimeMs = round(lastEventLapTime*1000)`,
     `bestLapMs = round(bestLap*1000)`, `raceTimeMs = round(raceNow*1000)`).
     Race clock is wall time since `raceStartedAt` (not accumulated tick
     dt). Then `updateWrongWayDt(progress, sin(yaw), cos(yaw), dt)` with
     `dt = clamp((now - lastTickAt)/1000, 0, 0.25)`; emits `wrongWay` when
     `progress.wrongWay` toggles (`started && !finished && heading·tangent <
     -0.35` for ≥ `1.2 s`).
  2. `processWrecks(now)` — respawn due wrecks (§4).
  3. `scanOverlaps(now)` — overlap damage (§3.3).
  4. `tryEndRace(now)` — results transition (§6).
  5. `resendPendingRespawns(now)`.
  6. Snapshot at 20 Hz (`tick % 3 === 1` skipped), periodic persist every
     30 ticks.
- **Finish**: `progress.finished` becomes true only after crossing sector 1,
  sector 2 and the finish gate in order (shared `advanceRacerProgress`,
  single forward step > 34 m rejected as `invalid`). On finish:
  `status = 'finished'`, `finishedAt = now`, `finishTimeMs = round(finishTime*1000)`,
  `bestLapMs = round(bestLap*1000)`, input/state velocity cleared (pose held
  at finish line), first finisher sets `room.firstFinishAt = now`, broadcast
  `event finish` (position = 1 + already-finished count including removed
  finished racers), then `broadcastLobby` so roster status updates. A
  client `{t:'finish'}` hint is accepted by the parser but **ignored**;
  only server progress ends a racer's race.
- Snapshot fields during `race`/`results`: `hp = clamp(player.hp, 0, maxHp)`,
  `lap = clamp(progress.lap, 1, totalLaps)`, `sector = progress.sector`,
  `progress = progress.distance` (metres; decreases on respawn/reset);
  in `lobby`/`countdown` snapshots show grid poses, `hp = maxHp`, `lap = 1`,
  `progress = 0`, `sector = sectorAt(grid.s)`.
- `results` phase keeps showing car state/progress (not grid poses) and
  continues broadcasting snapshots while anyone is connected.

## 6. Abandoned racers, race end, results

- **Leaving / grace expiry**:
  - `lobby`: seat removed immediately, no record.
  - `countdown` / `race`: `recordRemoved` appends to `room.removed`
    `{id, name, vehicle, status, timeMs, bestLapMs, distance, lap}` —
    `status: 'finished'` with finish time if the racer had already finished,
    otherwise `status: 'abandoned'` (`timeMs: 0`, bestLap from progress).
    A player who leaves/expires during countdown is recorded as abandoned
    and will appear as DNF in results. Explicit `leave` also broadcasts
    `event playerLeft {reason:'left'}`; expiry (alarm prune or hello prune)
    broadcasts `playerLeft {reason:'expired'}`.
  - `results`: player removed from seats; `room.results` stays frozen.
  - Disconnect (socket close) does **not** remove the seat: 15 s grace
    (`RECONNECT_GRACE_MS`), car frozen at last accepted pose with
    `vx=vz=0`, snapshot flag `DISCONNECTED`. Reconnecting with the token
    inside grace resumes the seat.
- **Race end** (`tryEndRace`, checked on tick, after prune, after leave;
  requires `phase === 'race'`):
  1. `racing === 0` → `reason = 'allFinished'` if any finished player or
     removed finished record exists, else `'allAbandoned'`.
  2. Otherwise if `firstFinishAt > 0` and `now - firstFinishAt >= 60 000`
     (`RACE_RULES.finishTimeoutSeconds = 60`) → `reason = 'timeout'`; every
     still-racing player becomes `status = 'abandoned'`, input cleared,
     `bestLapMs` filled from progress.
  - On end: `phase = 'results'`, `room.results = buildResults()`, broadcast
    `event raceEnd {reason, standings}`, then `results {standings}`, persist
    immediately, broadcast `lobby` (roster statuses now `finished` /
    `abandoned`).
- **Standings order** (`RacerResult`):
  - Finished racers first, sorted by `timeMs` ascending, then `id`.
  - Abandoned/DNF next, sorted by net `progress.distance` descending, then
    `bestLapMs` ascending (missing best lap last), then `id`.
  - `position` is 1-based across the combined list; `status` is
    `'finished'` or `'abandoned'`; `timeMs = 0` for DNF.
- Reconnecting inside results (`hello` with valid token): receive
  `welcome`, then `{t:'results', standings: room.results}`, then `lobby`
  and snapshot. Unknown tokens are rejected with `4004 room_in_progress`
  because new joins only work in `lobby`.

## 7. Status transitions & rematch

Per-player `status: RacerStatus` and room `phase`:

| Trigger | Room phase | Player statuses |
|---|---|---|
| New seat in lobby | `lobby` | new player `lobby` |
| Host `start` | `lobby → countdown` | all seats `countdown` (race fields reset, `ready=false`, `hp=maxHp`) |
| Alarm `now >= countdownEndsAt` | `countdown → race` | all seats `racing` |
| Racer completes all gates/laps | `race` | that racer `finished` (lobby re-broadcast) |
| Racer removed / left / expired during countdown or race | unchanged | recorded in `room.removed` as `finished` or `abandoned` |
| Timeout after first finish (60 s) | `race → results` | remaining racing seats → `abandoned` |
| No racing seats remain | `race → results` | unchanged (`finished` / `abandoned`) |
| Host `returnLobby` (any non-lobby phase) | `→ lobby` | all seats `lobby`, race fields reset, `results`/`removed`/`hitCooldowns` cleared, `ready=false` |
| Host `start` again | `→ countdown` | rematch; everything reset as above |

- `roster()` returns `status` per player (sorted by slot).
- `returnLobby` is host-only (non-host gets `error not_host`); works in
  `countdown`, `race` and `results` (host can abort/rematch). In `lobby`
  it is a no-op. It resets HP, wreck/respawn/invuln, finish time, inputs,
  seq fields, progress, pose budget, validation counters, hit windows,
  `firstFinishAt`, `lastTickAt`, `results`, `removed`, `hitCooldowns`.
  After it completes the room is a normal lobby: lobby config edits,
  joins, host `start` all work again.
- `lobby` client message is ignored outside `lobby`; `start` requires host
  + `lobby`; `returnLobby` requires host.

## 8. Reconnect, sequence reset, persistence

- **Sequence window reopen**: on `hello` with a valid token the server
  resets `ackSeq = 0`, `inputSeq = 0`, `stateAccepted = false` and (if a
  state exists) `state.seq = 0`. A transient socket reconnect that keeps
  incrementing seq and a fresh page reload that restarts seq at 0 both
  work. Snapshots show `seq = 0` for the resumed car until its first
  accepted state sample (W21 reconcile ignores `seq <= 0`).
- **Position resync** (non-wrecked reconnect during race): the extra
  `respawn`-shaped message described in §4 carries the authoritative
  current pose/HP/`invulnUntil`. W22 net clients should snap the local car
  (and optionally sync HP) on it; it is also sent to a reconnecting
  finished racer at their frozen finish pose.
- **Countdown reconnect**: server sends `welcome`, `countdown`,
  `lobby`, snapshot.
- **Persistence**: `StoredRoom` gains `firstFinishAt`, `lastTickAt`,
  `results`, `removed`, `hitCooldowns`; `RoomPlayer` gains `inputSeq`,
  `status`, `hp`, wreck/respawn/invuln/finish fields, `bestLapMs`,
  `respawnCount`, `lastRespawn`, `stateAccepted`, `poseBudget`,
  `lastWallHitAt`, `hitWindowAt`, `hitWindowCount`, `stateVersion`,
  `progressVersion`, `rejectedStates`, `rejectedHits`.
  `normalizeStoredRoom` fills defaults when rehydrating older stored rooms;
  `isStoredRoom` stays minimal. Persist points: lobby/hello/start/leave/
  returnLobby, `beginRace`, every wreck-changing `hit`/`wreck`, finish tick,
  respawn tick, race end, and periodic every 30 ticks during `race`.
  `hitCooldowns` is a small pair map (≤ 28 keys for 8 players), pruned when
  > 48 keys and cleared on reset.
- **Close/cleanup**: room storage and alarm are deleted when the last seat
  leaves/expires; `clearRoom` resets all new fields via `freshRoom`.
  Host migration, quick-match, room codes and close codes unchanged.

## 9. What net / main / UI agents must wire

Backend work is self-contained, but the existing W21 `RaceClient` ignores
`event`, `respawn` and `results` messages, so W22 frontend wiring is
required before W22 QA:

### Net agent (`src/net/race-client.ts`, `src/net/room-client.ts`)
- Consume `event` subtypes `damage`, `hit`, `wreck`, `respawn`, `lap`,
  `finish`, `wrongWay`, `raceEnd`, `playerJoined`, `playerLeft`; store the
  latest race events for callbacks/UI and remote effects.
- Treat server HP as authoritative in multiplayer: local and remote HP from
  snapshot tuple index 10 and `damage` events (`hp`/`maxHp`); do **not**
  apply local crash damage/destroy logic client-side in MP. Report contacts
  with `{t:'hit', kind:'car'|'wall', target, closingSpeed, nx, nz, pointX,
  pointZ}` (server derives normal/damage itself; debounce to ≤ cooldown).
- Wreck hold: on `event wreck` (for any car, especially local) or snapshot
  `CAR_FLAG_WRECKED` / `hp <= 0`, lock local controls and show the 1.6 s
  recovering state (`at` = respawn server time). Optionally send
  `{t:'wreck', s, lateral}` when HP reaches 0.
- Respawn message `{t:'respawn', id, s, lateral, x, y, z, yaw, hp,
  invulnUntil}`:
  - local id (`id === playerId`): teleport/reposition local car to pose,
    zero velocities, set hp = payload.hp, set invulnerability/ghost until
    `invulnUntil` (compare against server-time offset), restore boost to
    `RACE_RULES.respawnBoostFraction` when this follows a wreck (track a
    local "was wrecked" flag; the reconnect resync variant has no preceding
    wreck and usually `invulnUntil: 0`), clear prediction history /
    `lastReconciledSeq`, snap camera behind, and send `{t:'respawnAck'}`
    after applying.
  - remote id: snap remote car/ghost visuals from flags/events (snapshot
    flags `INVULN`/`WRECKED` are authoritative and can replace event-only
    visuals).
- Wreck/reconnect resync (`respawn` while not wrecked): snap local pose/hp
  without counting it as a fresh respawn visual/boost reset.
- Finish flow: keep streaming `input`/`state` through local finish until the
  server `finish` event (or `results`) arrives; the server finish is
  authoritative and the client `{t:'finish'}` hint is ignored. Freeze
  controls/state on `finish` for the local id, show finish/lap events.
- Results/rematch: on `results` store `RacerResult[]`, expose standings and
  transition the client/world to results (roster statuses `finished` /
  `abandoned` also derive to `finished` in W21). Host rematch sends
  `returnLobby` then normal lobby updates + `start`; guests wait for
  `lobby` roster. Clear remotes/events when a player leaves
  (`playerLeft` / roster shrink).
- Reconnect: after round-tripping `hello` token, expect `go` + optional
  `event wreck`/`respawn` resync; apply resync to local pose; ensure local
  `inputSeq` may restart (server reopens seq window). Reconnecting in
  `results` receives `results` after `welcome`.
- Use `RACE_RULES.respawnBoostFraction` / shared race rules for HUD; keep
  20 Hz input/state streaming and existing interpolation/reconciliation.

### Main agent (`src/main.ts`)
- Route RaceClient race events/callbacks into multiplayer HUD, wreck/
  respawn overlays, damage flashes/audio, lap/finish toasts, results screen
  and rematch/leave controls.
- In multiplayer, suppress single-player Game Over / solo wreck behavior:
  use server wreck hold → respawn flow instead; on respawn apply pose,
  velocity zero, HP and invuln to the local `Car`/damage runtime without
  resetting the race session; feed authoritative HP to the local dashboard.
- Keep Esc leave-confirm/no-pause behavior; results screen is non-driving
  overlay (world can stay visible/frozen).
- Host rematch wiring: results screen button → `sendReturnLobby()` → when
  phase returns to lobby, normal ready/start flow works again; guest view
  waits for host/roster; leaving from results uses existing leave path.
- Remote cleanup on leave/results/lobby transition; reconnect resync must
  not fight local physics after the respawn snap.

### UI agent (`src/ui/hud.ts`, `src/ui/menus.ts`, `src/ui/ui.css`)
- Results overlay: position, name, vehicle, time (`mm:ss.mmm`, DNF `—`),
  best lap, `finished`/`abandoned` status from `RacerResult.status`; host
  `REMATCH` (returnLobby) vs guest waiting state, `LEAVE` always.
- In-race: HP from authoritative snapshot/damage; wreck "WRECKED —
  RECOVERING" overlay from `event wreck`/`CAR_FLAG_WRECKED`; respawn
  flash/ghost ring from `respawn`/`CAR_FLAG_INVULN`; wrong-way warning from
  `wrongWay` event / local progress; lap/finish toasts from `lap`/`finish`
  events; hit sparks/impact audio scaled by `hit`/`damage` amounts;
  disconnected/away and abandoned badges from roster statuses.
- Ghost/translucent remote + local rendering when `INVULN`, wreck smoke/fire
  when `WRECKED`; do not render abandoned seats from results standings as
  active cars unless desired.

## 10. Limitations / TODOs

- No server-side physics simulation: positions are client-reported within
  the speed cap/corridor/pose-budget checks. The pose budget refills at
  `1.6 × maxPlausibleSpeedMs` with a 34 m burst cap (sustained tolerance
  ~1.6× cap); reported velocity is clamped to the cap, but lap-time cheating
  at up to the pose-budget rate is possible if a client lies about position.
  Tune `RACE_ARBITRATION.poseRateFactor` if stricter anti-cheat is needed.
- Wall damage is report-driven (validated by corridor, contact-point radius,
  closing-speed window and 300 ms cooldown); the server has no circuit
  barrier geometry, so a client that never reports wall hits takes no wall
  damage, and closing speed is still client-reported within the window.
  Max wall closing speed is capped at 45 m/s (higher-speed barrier hits are
  rejected, not clamped). Car-car overlap fallback uses last reported
  velocities, so a stationary overlap with fabricated zero velocity does not
  trigger until closing speed ≥ 3 m/s.
- Contact damage never applies via static/single-player collider kinds;
  multiplayer reports should map barriers/rails to `kind: 'wall'`.
- `updateWrongWayDt` uses heading only (shared helper signature), so a
  stopped or spun car facing backwards triggers `wrongWay` after 1.2 s.
- `RACE_RULES.respawnBoostFraction` (0.5) is not enforced server-side (no
  boost reserve in worker state); the net/main wiring must restore it on a
  real respawn.
- Respawn notice resends stop after 3 s / 4 resends even if the owner never
  sends `respawnAck`; a later reconnect while invuln is active or notice is
  pending still receives it on `hello`.
- Disconnected-within-grace cars are frozen, non-collidable ghosts; they are
  not marked DNF until 15 s grace expiry (or timeout at race end). A seat
  that leaves/expires during countdown is listed as abandoned DNF in results
  even though it never raced.
- A race with no finishers never hits the 60 s timeout (timeout counts from
  first finish); it ends when all racers finish/leave/expire. Intentional
  per plan §12.3.
- Stored W21 mid-race rooms upgrade with default W22 fields; `progress`
  cannot be reconstructed for a pre-W22 stored race (relevant only if a DO
  is persisted across this deploy mid-race). No protocol version bump;
  `PROTOCOL_VERSION` remains 1 and all additions are messages/fields already
  declared in `src/shared/protocol.ts` or loose `event` payloads.
- `hit` events include both target and attacker HP fields; UI should read
  `amount`/`hp`/`targetHp` for the target and `attackerDamage`/`attackerHp`
  for the attacker. No separate wall `hit` event is emitted (wall hits emit
  `damage` only).
- `respawn` resync on reconnect is shape-identical to a real respawn
  message, distinguished by context (no preceding own wreck; usually
  `invulnUntil: 0` or an active invuln window). Net wiring must avoid
  treating it as a fresh 60% HP respawn — use payload `hp` as sent.

## 11. Verification

- `npm run check:worker` — pass (`tsc -p worker/tsconfig.json --noEmit`,
  no errors).
- `npm run check` — pass (`tsc --noEmit`, no errors).
- No browser QA / vite / wrangler builds were run in this worktree per W22
  backend scope; W21 raw/browser QA scripts were reviewed for compatibility
  (message shapes, tick/snapshot cadence, 8-car snapshot size, close codes,
  lobby/leave/reconnect behavior preserved).
