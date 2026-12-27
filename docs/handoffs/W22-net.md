# W22 handoff — Net layer (events, HP/damage/wreck, respawn/resync, results, rematch)

Status: implemented on branch `feat/v0.8-w22` (awaiting merge approval; final
combined status, verification and limits in `docs/handoffs/W22.md`). The
verification note at the end of this sub-handoff predates the orchestrator's
`main.ts` wiring; the combined handoff records the final green
`check`/`check:worker`/`build`/`qa:race` 102/102 and 17-suite matrix.
Owned files changed: `src/net/race-client.ts`, `docs/handoffs/W22-net.md`.
`src/net/room-client.ts` was **not** changed: `RoomClient.send(ClientMessage)`
already accepts `hit`, `wreck`, `respawnAck`, `finish`, `returnLobby` and
`input`/`state`.

`PROTOCOL_VERSION` stays `1`. All existing W21 exports, callback names,
constructor/method signatures and `getState()` fields used by QA are kept.
W22 additions are additive: new optional callbacks, exported view types,
public methods, and extra `getState()` / `getHudData()` fields. W21
`onSnap` / reconciliation semantics are unchanged.

## 1. Callbacks and view types added (`src/net/race-client.ts`)

New optional callbacks on `RaceClientCallbacks`:

| Callback | When |
|---|---|
| `onEvent(ev: RaceClientEvent)` | Every normalized `event` message, after any state mutation (except `raceEnd`, see ordering below). |
| `onRespawn(info: RaceRespawnInfo)` | Local or remote `respawn` message applied. **Not** fired for `event respawn` (that only syncs invuln/HP flags to avoid duplicate effect). |
| `onResults(standings: readonly RacerResult[])` | Race ended / reconnected into results. Fresh copy, safe to keep. |

Exported types (discriminated on `type`):

- `RaceClientEvent` = `RaceHitEvent | RaceDamageEvent | RaceWreckEvent |
  RaceRespawnEvent | RaceLapEvent | RaceFinishEvent | RaceWrongWayEvent |
  RaceEndEvent | RacePlayerJoinedEvent | RacePlayerLeftEvent`.
- `RaceRespawnKind = 'wreck' | 'resync'`.
- `RaceRespawnInfo`: `{ id, isLocal, kind, s, lateral, x, y, z, yaw, hp,
  invulnSeconds, restoreBoost }`.
  - `kind: 'wreck'` when a local/remote wreck was seen before the respawn;
    `'resync'` for a reconnect position resync (no preceding wreck).
  - `restoreBoost` is `true` only for a local `'wreck'` respawn while not
    finished and not in results. Main should set the local boost reserve to
    `RACE_RULES.respawnBoostFraction` (0.5) only when this is `true`.
  - `invulnSeconds` is remaining seconds at receipt (server epoch
    `invulnUntil` compared against `serverNow()`), `>= 0`.

Event payloads are defensively parsed (numbers finite-checked, strings/vehicle
ids validated, `standings` normalized) and copied into a bounded ring
(`EVENT_RING = 32`, newest at the end). Previous event objects are treated as
read-only views. `getLastEvent(type)` returns the latest event for one
`ServerEventType` (narrow on `.type` in callers).

## 2. Server time base

- `serverOffsetMs = serverTime - Date.now()` from `welcome`, refreshed by
  snapshots/pongs; `serverNow() = Date.now() + serverOffsetMs`.
- All server epoch fields (`wreck.at`, `respawn.invulnUntil`, respawn-event
  `at`) are compared/derived via `serverNow()`, never raw `Date.now()`.
- `wreck.at` is the **auto-respawn instant**; the client derives an
  approximate wreck time for readback as `at - wreckBeatSeconds * 1000`
  (falling back to `now + beat` when only a snapshot/damage triggered the
  hold).

## 3. Public methods added

| Method | Behaviour |
|---|---|
| `sendHit(kind, targetId, closingSpeed, nx, nz, pointX, pointZ): boolean` | Reports `{t:'hit', ...}`. Gated: racing phase, not results/finished/wrecked, `localHp > 0`, not locally invulnerable, finite args, closing speed within the server window. |
| `reportCarHit(targetId, closingSpeed, nx, nz, pointX, pointZ)` | Wrapper for `sendHit('car', ...)`; rejects self-target. |
| `reportWallHit(closingSpeed, nx, nz, pointX, pointZ)` | Wrapper for `sendHit('wall', 0, ...)`; `target` is sent as `0` (ignored by the server). |
| `sendWreckHint(s, lateral): boolean` | Optional safety-net `{t:'wreck', s, lateral}`. Only when racing, `localHp <= 0` or local wreck hold active, once per wreck (`wreckHintSent` resets on respawn/new race). |
| `sendRespawnAck(): boolean` | Sends `{t:'respawnAck'}`; also sent automatically after applying a local respawn/resync. |
| `getLastEvent(type: ServerEventType): RaceClientEvent | null` | Latest normalized event of that type (null before any / after reset). |
| `get isLocalWrecked()` | True while the local wreck hold applies. |
| `get isResultsActive()` | True while results are active (raceEnd/results until rematch lobby). |

Client-side debounce/thresholds (`src/net/race-client.ts`):

- `CAR_HIT_DEBOUNCE_MS = 360` per target (slightly above server 350 ms pair
  cooldown); car closing speed accepted in
  `RACE_ARBITRATION.hitMinClosingSpeed..hitMaxClosingSpeed` (3..90 m/s).
- `WALL_HIT_DEBOUNCE_MS = 320` (slightly above server 300 ms wall cooldown);
  wall closing speed accepted in
  `RACE_ARBITRATION.wallMinClosingSpeed..wallMaxClosingSpeed` (2..45 m/s).
  Out-of-window speeds are rejected, not clamped (matches server).
- Invulnerability gate uses the snapshot `CAR_FLAG_INVULN` flag plus
  `localInvulnUntil > serverNow()`.

Existing methods with W22-relevant behaviour:

- `sendReturnLobby()` is gated to local host **and** phase
  `countdown | racing | finished` (results is `finished`); returns `false`
  otherwise. The server remains the authority (host/phase checks, `not_host`
  error surfaces via `onError` if roster host state is stale).
- `sendLobby()` keeps `localMaxHp`/`localHp` in sync with the chosen vehicle
  outside racing/finished.
- `controlsLocked()` returns true for non-racing phases, active local wreck
  hold, server-confirmed local finish (`event finish` / results / roster
  `finished`), and active results. A client-predicted
  `progress.finished` alone does **not** lock controls or stop streaming:
  `input`/`state` continue at 20 Hz until the authoritative finish/results.
  No `{t:'finish'}` hint is sent (server ignores it).

## 4. Inbound handling

### `event` messages

All ten types are normalized and stored in the ring/`lastEvents` then passed
to `onEvent`; state side effects:

| Event | Client effect |
|---|---|
| `hit` | Informational only (sparks/audio via `onEvent`). HP is **not** applied from `hit`; the server follows it with `damage` events for both cars. Payload exposes target `amount`/`hp` and attacker `attackerDamage`/`attackerHp`. |
| `damage` | Local: `localMaxHp`/`localHp` from `hp`/`maxHp`; if `hp <= 0` (or already wrecked) enters local wreck hold (`markLocalWrecked(0)`). Remote: updates `rc.hp`/`maxHp`, marks wrecked at `hp <= 0`. |
| `wreck` | Local (unless finished/results): enters wreck hold with server `at`, clears predicted finish, clears invuln. If a fresh-reconnect client still needs a pose resync, snaps the local car to `offsetPose(s, lateral)` for the beat. Remote: `wrecked = true`, `hp = 0`, `invulnerable = false`. |
| `respawn` | Flags/HP-only sync (mirrors the `respawn` message): local raises `invulnUntil`/flag if not expired; remote clears `wrecked`, sets `hp`/`invulnUntil`/`invulnerable`. Never emits `onRespawn`. |
| `finish` | Local: sets `localFinished`, `localFinishPosition`, `localFinishTime = timeMs/1000`, clears wreck/invuln, marks progress finished. Remote finish is reflected through the following roster/lobby status update. |
| `raceEnd` | Copies `standings`, sets `resultsActive = true`, `resultsReason = reason`, updates standings rows, calls `onEvent(raceEnd)`, then finalizes (phase `'finished'`, `onPhase`, `onLobby`, `onResults`). |
| `lap`, `wrongWay` | Exposed via `onEvent`/ring only; local progress still drives local lap/HUD timing. |
| `playerJoined` | Exposed via `onEvent`; the authoritative remote seat is created by the following `lobby` roster. |
| `playerLeft` | Exposed via `onEvent`; the remote car/model is removed and disposed immediately and its hit-debounce entry cleared (roster sync also prunes). |

Ordering note: for `raceEnd`, state is updated first, then `onEvent(raceEnd)`
fires while `phase` is still the previous phase; `onPhase('finished')` and
`onResults` follow synchronously in the same handler. Listeners should use
`onResults`/`onPhase` for results UI, not assume phase inside `onEvent`.

### `respawn` message

Local (`msg.id === playerId`):

1. Duplicate suppression: retransmissions of the same notice (until
   `respawnAck` is processed; server resends every 600 ms, up to 4 times / 3 s)
   compare identical `id|x|y|z|yaw|hp|invulnUntil` and only re-send
   `respawnAck` — no second snap/callback and no clobbering a newer wreck.
2. Snapshot of `wasWrecked = localWrecked`, `kind = wasWrecked ? 'wreck' : 'resync'`.
3. Clears wreck hold/cause/timers and `wreckHintSent`; applies `hp` clamped to
   `localMaxHp`, `invulnUntil`/invuln flag, `localX/localZ`.
4. Clears prediction history and sets `lastReconciledSeq = 0` (and resets the
   send accumulator) so old echoes cannot yank the car back.
5. Progress:
   - fresh reload reconnect (`localProgressNeedsResync`): `seedLocalProgress(s)`
     rebuilds progress at server `s`; the next snapshot supplies one-shot
     `distance`/`started`/`lap` from tuple index 13 and the `lap` field.
   - otherwise: `applyRacerRespawn(progress, s, raceTime)`; for a `'resync'`
     the `respawnCount` increment is undone (only real wreck respawns count).
   - finished/results/non-racing: progress untouched.
6. Calls `onSnap(x, y, z, yaw)` (local car teleport/reposition; main zeroes
   velocities and snaps the camera), then `onRespawn({... restoreBoost:
   wasWrecked && !localFinished && !resultsActive})`, then `sendRespawnAck()`.

Remote: updates `rc.wrecked = false`, `rc.hp` clamped to remote `maxHp`,
`rc.invulnUntil`/`invulnerable`, and emits `onRespawn({ isLocal: false, ...,
restoreBoost: false })`. Remote pose/ghost rendering is driven by snapshots
and flags; no local `onSnap` is emitted for remotes.

### `results` message / reconnect into results

- `applyResultsData` deep-copies normalized `RacerResult[]`, sets
  `resultsActive`, updates local finish fields from the local row
  (`finished` status sets `localFinished`, finish time, clears wreck/invuln;
  `abandoned` keeps DNF status), and immediately refreshes pooled standings
  rows.
- Follows the same finalization as `raceEnd`: phase moves
  `countdown|racing → finished` (with `onPhase`), lobby view re-emitted, and
  `onResults` fires only when standings changed or a reconnect requested a
  re-emit. The `raceEnd` + `results` pair sent at race end carries identical
  standings and therefore fires `onResults` once.
- Fresh reconnect in results: `welcome` derives phase `finished` from roster;
  the server's `results` message sets `resultsActive` and emits `onResults`.
- Transient socket reconnect while results are already active marks results
  dirty on `welcome`, so the resent `results` re-emits `onResults` even when
  unchanged. `resultsReason` is only known from `event raceEnd.reason`; after
  a pure reconnect into results it is `null`.

## 5. Wreck hold, respawn, reconnect and rematch state machine

- **Wreck entry** (local): `event wreck`, `damage` with `hp <= 0`, or
  snapshot `CAR_FLAG_WRECKED` / `hp <= 0` while racing (fallback if the event
  was missed). Sets `localHp = 0`, invuln cleared, `localWreckCause`, beat
  timestamps; cancels an unconfirmed predicted finish and clears wrong-way.
  During the hold local controls are locked (`controlsLocked()`,
  `getHudData().respawning`), progress/laps stop advancing and reconciliation
  is skipped; `input`/`state` still stream so the server keeps acking `seq`
  (server holds the frozen pose for a wrecked car and ignores input until
  respawn).
- **Player-left / roster shrink**: remote models are disposed via the event
  and via `syncRemotes` pruning; results may still contain removed racers as
  `abandoned`/`finished` records from the server.
- **Reconnect**:
  - Fresh (`phase === 'idle'` / no `playerId`): resets W22 state, snapshots,
    history, remotes, progress; derives phase from roster; in racing/finished
    seeds grid progress and sets `localProgressNeedsResync`. Server then sends
    `go` + `event wreck` (`cause: 'resume'`, snapped to wreck site if needed),
    a pending/last respawn notice, a position-resync `respawn` message (no
    wreck captured), or `results` in results phase.
  - Transient (`RoomClient` reconnect with existing session): keeps
    prediction/progress/resultsActive; resets the duplicate-respawn signature
    so a resent pending notice re-applies once on the new socket; re-emits
    `onResults` when results are active and the server resends `results`.
    The server reopens the `seq` window on `hello` (client may continue or
    restart seq; snapshots with `seq <= 0` are ignored by reconcile until the
    first accepted sample).
  - `welcome` in countdown/race: `handleLobby`/sync from roster; `go` sets
    `raceStartedAt` from `startAt` (authoritative race clock).
- **Resync vs wreck**: a `respawn`-shaped message with no preceding wreck is
  `kind: 'resync'` — local pose/HP/invuln are applied from payload, progress
  moves to `s` without boost restore or counting a respawn visual. On a fresh
  reload the payload `hp` is used as sent (never recomputed as 60% max).
- **Finish**: server `finish` event (or results row) is authoritative. Keep
  streaming input/state through a locally predicted finish until then; on
  authoritative finish controls lock and streaming stops.
- **Rematch**: host `sendReturnLobby()` → server broadcasts `lobby` with all
  statuses reset; client `transitionToLobby()` clears progress/snapshots/
  history and calls `resetRaceState()` (local HP/wreck/finish/invuln/results/
  event ring/hit debounces and remote HP/wreck/invuln flags). Next `start` /
  `countdown` also resets W22 state; guests simply wait for the lobby/start
  flow.

## 6. Authoritative HP and flags

- Server HP is authoritative in multiplayer: local HP from snapshot tuple
  index 10 and `damage` events; remote HP/flags from snapshots plus
  `damage`/`wreck`/`respawn` events. No client-side crash damage or solo
  Game Over logic belongs in multiplayer; main must feed this HP to the local
  durability runtime/dashboard instead of local damage state.
- Snapshot HP is rounded to 1 decimal, event HP to 3 decimals; local snapshot
  sync ignores differences `<= HP_ROUND_EPS (0.06)` to avoid jitter after an
  exact damage event.
- Snapshot flags: `CAR_FLAG_WRECKED (16)` / `CAR_FLAG_INVULN (32)` /
  `CAR_FLAG_DISCONNECTED (1)` are authoritative for remote
  `wrecked`/`invulnerable`/`disconnected` and local invuln gating; local
  wreck hold also falls back to snapshot `WRECKED`/`hp <= 0`.
- Client-reported wall damage is report-driven: main must call
  `reportWallHit(closingSpeed, nx, nz, pointX, pointZ)` with the contact point
  within 7 m of the car centre and closing speed in `2..45` m/s; above 45 m/s
  the server rejects it (client also rejects). Car reports need proximity
  (server checks body gap ≤ 2.5 m) and `3..90` m/s; the server computes damage
  and normals from authoritative poses, ignoring client normals for damage.
- Snapshot overlap fallback on the server also applies symmetric car damage
  even if a client misses a report; `hit` events carry both cars' HP deltas.

## 7. HUD / `getState()` / allocation notes

`getHudData()` (reused object, allocation-free) now also sets:

- `invulnSeconds` (remaining local respawn invulnerability seconds),
- `respawning` (`racing && localWrecked && !localFinished && !resultsActive`),
- `finished` / `finishTime` from authoritative local finish/results,
- `wrongWay` suppressed during local wreck hold,
- `standings`: reused pooled rows updated to final server result order while
  `resultsActive` (name, position, status/finished, finishTime, bestLap,
  vehicleId), otherwise live snapshot/roster order as in W21.

`getState()` (QA/debug, allocating) additions:

- `local`: `hp`, `maxHp`, `wrecked`, `status` (`RacerStatus`), `invulnSeconds`,
  `respawnInSeconds`, `finishPosition`, `wreckedAt`, `respawnAt`,
  `wreckCause`.
- `remotes[]`: `hp`, `maxHp`, `wrecked`, `invulnerable`, `disconnected`.
- `snapshotCars[]`: `hp`.
- top-level: `resultsActive`, `resultsReason`, `results` (defensive copies),
  `eventCount`, `events` (ring copy, oldest→newest), `lastEvent`.
- All W21 fields (`phase`, `roomCode`, `snapShakeCount`, `snapshots`,
  `roster`, `remotes` W21 fields, `local.controlsLocked`, `reconcile.dist`,
  `ackSeq`, etc.) retain their shapes/meaning.

Steady-state `update(dt)` and `getHudData()` stay allocation-free: wreck hold,
results ordering and event bookkeeping reuse existing fields/pooled rows; new
allocations only happen on message arrival, callbacks, and `getState()`.

## 8. What main / UI agents must still do

- Wire `onEvent` → impact sparks/audio (`hit`/`damage`), wreck overlay
  (`wreck`/`respawning`), respawn flash/ghost (`onRespawn`/`invulnSeconds`),
  lap/finish toasts (`lap`/`finish`), wrong-way warning, player left/joined.
- In `onSnap`: teleport local car pose, zero velocities, snap camera; apply
  authoritative local HP to the car durability runtime and feed it to the
  dashboard; suppress solo Game Over/wreck/destroy logic in multiplayer.
- In `onRespawn` for local: zero velocities; if `restoreBoost`, set boost
  reserve to `RACE_RULES.respawnBoostFraction`; do not reset the race session
  or lap state; do not treat `'resync'` as a fresh respawn.
- Call `reportCarHit` / `reportWallHit` from local collision handling only
  in multiplayer racing with the computed closing speed/contact point;
  optionally `sendWreckHint(s, lateral)` when HP reaches 0.
- Results overlay/rematch: use `onResults` + `isResultsActive` (and
  `getHudData().standings`) for the standings screen; host rematch calls
  `sendReturnLobby()` (works in `finished`/results); guests wait for lobby;
  leave uses the existing leave path; results is a non-driving overlay.
- Visual ghost/translucent rendering and wreck smoke/fire for local/remote
  `WRECKED`/`INVULN` flags are UI/world responsibilities; this net layer only
  exposes state/flags/callbacks. Remote exterior models are still interpolated
  from snapshots for all flags.

## 9. Limitations / notes

- `hit` events are informational; HP comes from the following `damage` events
  and snapshots. Don't apply `hit.amount` as damage a second time.
- A fresh-reload reconnect loses server `finishTime` until `results` arrives
  (roster has status but not time); results fills it in.
- `resultsReason` is unavailable on pure reconnect into results (the server
  sends only `standings`); it stays `null` until a `raceEnd` event is seen.
- `onResults` may fire again on a transient reconnect inside results (the
  server resends `results`); during a normal race end the `raceEnd`+`results`
  pair is deduped to one emission.
- Respawn notices are deduped by pose/HP/invuln signature; after a transient
  socket reconnect while a notice is still pending, the resent notice is
  re-applied once (`kind: 'resync'` if the local wreck hold was already
  cleared) and re-acknowledged.
- Client hit gating uses local snapshot/event HP+invuln state, which can lag
  the server by up to one snapshot (~50 ms); the server remains authoritative
  and rejects stale/invalid hits.
- No ghost/translucent material helper or local wall/car contact detection is
  added here; main must call the report methods from its physics/collision
  layer.
- `sendReturnLobby()` returns `false` silently for guests/lobby; server
  errors still surface through `onError` if host state was stale.
- `getLastEvent()` returns the event union; narrow on `.type` before reading
  type-specific fields.

## 10. Verification

- `npm run check:worker` — pass (`tsc -p worker/tsconfig.json --noEmit`, exit 0).
- `npm run check` — **not clean in the shared worktree** due to unrelated
  concurrent UI edits in `src/ui/menus.ts` (TS2741 for missing `results`
  entries in `Record<MenuView, ...>`, TS2564 for uninitialized results DOM
  fields). Filtering out `src/ui/menus.ts` leaves zero `tsc` output, and there
  are zero errors under `src/net/`; `src/net/race-client.ts` itself has no
  `tsc` errors.
- No browser QA, vite, wrangler, builds, commits or new dependencies were
  run/added in this net scope (per constraints). W21 QA compatibility was
  reviewed against the unchanged `getState()` shapes/fields.
