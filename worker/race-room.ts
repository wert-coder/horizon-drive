/**
 * RaceRoom Durable Object — one room per 5-character code.
 *
 * W21: WebSocket Hibernation API, hello/roster/welcome, reconnect tokens
 * inside the 15 s grace window, ping/pong, lobby controls (ready/vehicle/
 * paint, host laps 2–5, host start), synchronized 4 s countdown → GO, input /
 * state streaming at 20 Hz with per-player `ackSeq` echoes and 20 Hz snapshot
 * broadcasts on a 30 Hz alarm tick.
 *
 * W22: server-authoritative race state per racer (HP, wreck/respawn,
 * invulnerability, finish time, laps/best lap), state validation (per-vehicle
 * speed cap, corridor bounds, elapsed-time pose budget, monotonic seq),
 * contact-damage arbitration (client `hit` reports + snapshot overlap scan
 * sharing a per-pair cooldown), wreck → beat → upstream respawn via shared
 * `selectRespawnPose` with 60% HP and 1.5 s invulnerability, finish/lap
 * events, results + rematch, and abandoned-racer bookkeeping.
 */

import {
  CIRCUIT_TRACK_WIDTH,
  wrapCircuitS,
} from '../src/shared/circuit-path';
import {
  ENDLESS_ROAD_HALF,
} from '../src/shared/endless-path';
import {
  HIGHWAY_DEFAULT_DISTANCE,
  clampHighwayDistance,
  isLoopTrack,
  normalizeTrackId,
  trackForwardDelta,
  trackOffsetPose,
  trackProgressAt,
  trackSectorAt,
  trackGridSlot,
  type TrackGridSlot,
  type TrackId,
  type TrackPose,
  type TrackProgress,
} from '../src/shared/track';
import {
  RACE_ARBITRATION,
  RACE_RULES,
  activePoseStallCredit,
  advanceRacerProgressCatchUp,
  applyRacerRespawn,
  carBodyGap,
  carContactDamage,
  clampLaps,
  createRacerProgress,
  grantPoseStallCredit,
  maxPlausibleSpeedMs,
  maxPoseStallCreditMeters,
  poseStepAllowedWithCatchUp,
  refillPoseBudget,
  selectRespawnPose,
  spendPoseWallet,
  updateWrongWayDt,
  wallContactDamage,
  withinTrackCorridor,
  type CarDamageSpec,
  type CarBodyPose,
  type PoseBudget,
  type PoseStallCredit,
  type RacerProgress,
} from '../src/shared/race-rules';
import { specOf } from '../src/shared/vehicle-specs';
import {
  CAR_FLAG_BOOSTING,
  CAR_FLAG_DISCONNECTED,
  CAR_FLAG_DRIFTING,
  CAR_FLAG_INVULN,
  CAR_FLAG_REVERSING,
  CAR_FLAG_WRECKED,
  DEFAULT_LAPS,
  MAX_MESSAGE_BYTES,
  MAX_PLAYERS,
  PROTOCOL_VERSION,
  RECONNECT_GRACE_MS,
  RACE_COUNTDOWN_MS,
  TICK_HZ,
  defaultPaintFor,
  isRecord,
  isVehicleId,
  isValidPaint,
  normalizeRoomCode,
  parseClientMessage,
  sanitizeName,
  toSnapshotTuple,
  utf8ByteLength,
  type ClientMessage,
  type HitKind,
  type RacerResult,
  type RacerStatus,
  type RoomConfig,
  type RoomPhase,
  type RosterPlayer,
  type ServerMessage,
  type SnapshotCar,
  type SnapshotCarTuple,
  type VehicleId,
} from '../src/shared/protocol';

const TICK_INTERVAL_MS = Math.max(1, Math.round(1000 / TICK_HZ));
const MAX_MESSAGES_PER_SEC = 120;
const RATE_WINDOW_MS = 1000;
/** Persist in-race transient state about once per second (30 ticks). */
const PERSIST_EVERY_TICKS = 30;

/** Client-reported control visual bits; server owns disconnected/wrecked/invuln bits. */
const CLIENT_CONTROL_FLAGS = CAR_FLAG_BOOSTING | CAR_FLAG_DRIFTING | CAR_FLAG_REVERSING;

const CLOSE_REPLACED = 4001;
const CLOSE_ROOM_FULL = 4003;
const CLOSE_ROOM_IN_PROGRESS = 4004;
const CLOSE_RATE_LIMIT = 4008;

type WreckCause = 'car' | 'wall' | 'wreck' | 'resume';
type RaceEndReason = 'allFinished' | 'allAbandoned' | 'timeout';
type HitSource = 'report' | 'overlap';

interface PlayerInput {
  seq: number;
  steer: number;
  throttle: number;
  brake: number;
  handbrake: boolean;
  boost: boolean;
}

interface PlayerState {
  seq: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  vx: number;
  vz: number;
  steer: number;
  flags: number;
}

/** Last respawn payload kept for reliable delivery (`respawnAck`) and reconnect resync. */
interface RespawnNotice {
  id: number;
  s: number;
  lateral: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  hp: number;
  invulnUntil: number;
  /** Server ms when the respawn was applied. */
  at: number;
  /** Server ms when the notice was last sent. */
  sentAt: number;
  /** Resend attempts so far. */
  resends: number;
  /** Cleared by `respawnAck` or when the resend window expires. */
  pending: boolean;
}

/** Racer removed by `leave` or grace expiry during countdown/race; kept for results. */
interface RemovedRacer {
  id: number;
  name: string;
  vehicle: VehicleId;
  status: RacerStatus;
  timeMs: number;
  bestLapMs: number;
  /** Net forward distance at removal (ranks DNF racers). */
  distance: number;
  lap: number;
}

interface RoomPlayer {
  id: number;
  token: string;
  name: string;
  vehicle: VehicleId;
  paint: number;
  ready: boolean;
  host: boolean;
  connected: boolean;
  disconnectedAt: number;
  slot: number;
  /** Highest input/state `seq` acked for this player (echoed per snapshot). */
  ackSeq: number;
  /** Highest input `seq` applied (tracked separately so state never swallows input). */
  inputSeq: number;
  input: PlayerInput | null;
  state: PlayerState | null;
  progress: RacerProgress | null;
  /** Per-player race status (lobby → countdown → racing → finished/abandoned). */
  status: RacerStatus;
  /** Authoritative HP, clamped 0..specOf(vehicle).maxHp. */
  hp: number;
  wrecked: boolean;
  /** Arc length / lateral offset recorded at the wreck pose. */
  wreckS: number;
  wreckLateral: number;
  wreckedAt: number;
  /** Server ms when the pending wreck respawn fires (0 = none). */
  respawnAt: number;
  /** Server ms until which the car is ghosted (no damage, no contact damage dealt). */
  invulnUntil: number;
  finishedAt: number;
  finishTimeMs: number;
  bestLapMs: number;
  respawnCount: number;
  lastRespawn: RespawnNotice | null;
  /** False until the first client state sample is accepted (grid pose is seq 0). */
  stateAccepted: boolean;
  /** Token bucket bounding pose distance per elapsed server time. */
  poseBudget: PoseBudget;
  /** Expiring catch-up credit for pose distance clipped during a delivery stall. */
  poseStallCredit: PoseStallCredit;
  /** Server ms of the previous state sample arrival (0 = none), for stall-gap detection. */
  lastStateAtMs: number;
  lastWallHitAt: number;
  hitWindowAt: number;
  hitWindowCount: number;
  /** Bumped on each accepted state or server respawn; drives lazy progress updates. */
  stateVersion: number;
  progressVersion: number;
  rejectedStates: number;
  rejectedHits: number;
}

interface StoredRoom {
  code: string;
  phase: RoomPhase;
  laps: number;
  /** v0.9 multi-track: selected track + highway sprint distance (m). */
  track: TrackId;
  distanceM: number;
  tick: number;
  nextPlayerId: number;
  /** Server epoch ms when the countdown ends (phase === 'countdown'). */
  countdownEndsAt: number;
  /** Server epoch ms of GO / race clock zero (phase === 'race'). */
  raceStartedAt: number;
  /** Server epoch ms when the first racer finished (0 = nobody finished yet). */
  firstFinishAt: number;
  /** Server epoch ms of the previous race tick (wrong-way dt). */
  lastTickAt: number;
  /** Final standings, populated when phase === 'results'. */
  results: RacerResult[];
  /** Racers who left / expired during countdown/race, folded into results. */
  removed: RemovedRacer[];
  /** Last car-car damage time per unordered pair key ("lowId:highId"). */
  hitCooldowns: Record<string, number>;
  players: RoomPlayer[];
}

interface SocketAttachment {
  playerId?: number;
  token?: string;
  rateStart?: number;
  rateCount?: number;
}

/** Reused scratch footprints for the snapshot overlap scan (no per-tick allocs). */
const scratchBodies: CarBodyPose[] = Array.from({ length: MAX_PLAYERS }, () => ({
  x: 0,
  z: 0,
  yaw: 0,
  bodyOffset: 0,
  bodyRadius: 0,
}));

/** Reused track progress/pose scratch (single-threaded DO; never held across awaits). */
const workerProgressScratch: TrackProgress = {
  s: 0,
  x: 0,
  y: 0,
  z: 0,
  yaw: 0,
  tangentX: 0,
  tangentZ: 1,
  rightX: 1,
  rightZ: 0,
  lateral: 0,
  distance: 0,
};
const workerPoseScratch: TrackPose = {
  s: 0,
  x: 0,
  y: 0,
  z: 0,
  yaw: 0,
  tangentX: 0,
  tangentZ: 1,
  rightX: 1,
  rightZ: 0,
};

function freshRoom(code: string): StoredRoom {
  return {
    code,
    phase: 'lobby',
    laps: DEFAULT_LAPS,
    track: 'ring',
    distanceM: HIGHWAY_DEFAULT_DISTANCE,
    tick: 0,
    nextPlayerId: 1,
    countdownEndsAt: 0,
    raceStartedAt: 0,
    firstFinishAt: 0,
    lastTickAt: 0,
    results: [],
    removed: [],
    hitCooldowns: {},
    players: [],
  };
}

function isStoredRoom(value: unknown): value is StoredRoom {
  if (!isRecord(value)) return false;
  if (typeof value.code !== 'string' || typeof value.phase !== 'string') return false;
  if (typeof value.laps !== 'number' || typeof value.tick !== 'number' || typeof value.nextPlayerId !== 'number') return false;
  if (!Array.isArray(value.players)) return false;
  for (const p of value.players) {
    if (!isRecord(p)) return false;
    if (
      typeof p.id !== 'number' ||
      typeof p.token !== 'string' ||
      typeof p.name !== 'string' ||
      !isVehicleId(p.vehicle) ||
      typeof p.paint !== 'number' ||
      typeof p.ready !== 'boolean' ||
      typeof p.host !== 'boolean' ||
      typeof p.connected !== 'boolean' ||
      typeof p.disconnectedAt !== 'number' ||
      typeof p.slot !== 'number'
    ) {
      return false;
    }
  }
  return true;
}

function isRoomPhase(value: unknown): value is RoomPhase {
  return value === 'lobby' || value === 'countdown' || value === 'race' || value === 'results';
}

function isRacerStatus(value: unknown): value is RacerStatus {
  return (
    value === 'lobby' ||
    value === 'countdown' ||
    value === 'racing' ||
    value === 'finished' ||
    value === 'abandoned'
  );
}

function statusForPhase(phase: RoomPhase): RacerStatus {
  switch (phase) {
    case 'lobby':
      return 'lobby';
    case 'countdown':
      return 'countdown';
    case 'race':
      return 'racing';
    default:
      return 'finished';
  }
}

function isRespawnNotice(value: unknown): value is RespawnNotice {
  if (!isRecord(value)) return false;
  const numeric = ['id', 's', 'lateral', 'x', 'y', 'z', 'yaw', 'hp', 'invulnUntil', 'at', 'sentAt', 'resends'];
  for (const key of numeric) {
    if (typeof value[key] !== 'number' || !Number.isFinite(value[key])) return false;
  }
  return typeof value.pending === 'boolean';
}

function isRemovedRacer(value: unknown): value is RemovedRacer {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === 'number' &&
    typeof value.name === 'string' &&
    isVehicleId(value.vehicle) &&
    isRacerStatus(value.status) &&
    typeof value.timeMs === 'number' &&
    typeof value.bestLapMs === 'number' &&
    typeof value.distance === 'number' &&
    typeof value.lap === 'number'
  );
}

function isRacerResult(value: unknown): value is RacerResult {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === 'number' &&
    typeof value.name === 'string' &&
    isVehicleId(value.vehicle) &&
    typeof value.position === 'number' &&
    typeof value.timeMs === 'number' &&
    typeof value.bestLapMs === 'number' &&
    isRacerStatus(value.status)
  );
}

function maxHpFor(vehicle: VehicleId): number {
  return specOf(vehicle).maxHp;
}

function damageSpecFor(vehicle: VehicleId): CarDamageSpec {
  const s = specOf(vehicle);
  return { mass: s.mass, maxHp: s.maxHp, damageTaken: s.damageTaken, track: s.track };
}

function bodyPoseOf(state: PlayerState, spec: { bodyOffset: number; bodyRadius: number }): CarBodyPose {
  return { x: state.x, z: state.z, yaw: state.yaw, bodyOffset: spec.bodyOffset, bodyRadius: spec.bodyRadius };
}

function pairKey(a: number, b: number): string {
  return a < b ? `${a}:${b}` : `${b}:${a}`;
}

function roundTo(value: number, digits: number): number {
  if (!Number.isFinite(value)) return 0;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/** Reset every per-race field before a countdown/rematch (keeps seat identity). */
function resetRacePlayer(p: RoomPlayer): void {
  p.ready = false;
  p.ackSeq = 0;
  p.inputSeq = 0;
  p.input = null;
  p.state = null;
  p.progress = null;
  p.hp = maxHpFor(p.vehicle);
  p.wrecked = false;
  p.wreckS = 0;
  p.wreckLateral = 0;
  p.wreckedAt = 0;
  p.respawnAt = 0;
  p.invulnUntil = 0;
  p.finishedAt = 0;
  p.finishTimeMs = 0;
  p.bestLapMs = 0;
  p.respawnCount = 0;
  p.lastRespawn = null;
  p.stateAccepted = false;
  p.poseBudget.meters = 0;
  p.poseBudget.atMs = 0;
  p.poseStallCredit.meters = 0;
  p.poseStallCredit.untilMs = 0;
  p.lastStateAtMs = 0;
  p.lastWallHitAt = 0;
  p.hitWindowAt = 0;
  p.hitWindowCount = 0;
  p.stateVersion = 0;
  p.progressVersion = 0;
  p.rejectedStates = 0;
  p.rejectedHits = 0;
}

function createRoomPlayer(
  id: number,
  token: string,
  name: string,
  vehicle: VehicleId,
  paint: number,
  host: boolean,
  slot: number,
): RoomPlayer {
  const player: RoomPlayer = {
    id,
    token,
    name,
    vehicle,
    paint,
    ready: false,
    host,
    connected: true,
    disconnectedAt: 0,
    slot,
    ackSeq: 0,
    inputSeq: 0,
    input: null,
    state: null,
    progress: null,
    status: 'lobby',
    hp: maxHpFor(vehicle),
    wrecked: false,
    wreckS: 0,
    wreckLateral: 0,
    wreckedAt: 0,
    respawnAt: 0,
    invulnUntil: 0,
    finishedAt: 0,
    finishTimeMs: 0,
    bestLapMs: 0,
    respawnCount: 0,
    lastRespawn: null,
    stateAccepted: false,
    poseBudget: { meters: 0, atMs: 0 },
    poseStallCredit: { meters: 0, untilMs: 0 },
    lastStateAtMs: 0,
    lastWallHitAt: 0,
    hitWindowAt: 0,
    hitWindowCount: 0,
    stateVersion: 0,
    progressVersion: 0,
    rejectedStates: 0,
    rejectedHits: 0,
  };
  return player;
}

/** Fill fields added after W20/W21 when rehydrating an older stored room. */
function normalizeStoredRoom(room: StoredRoom): void {
  room.track = normalizeTrackId(room.track);
  room.distanceM =
    room.track === 'highway'
      ? clampHighwayDistance(room.distanceM)
      : HIGHWAY_DEFAULT_DISTANCE;
  if (room.track === 'highway') room.laps = 1;
  else room.laps = clampLaps(room.laps);
  if (!Number.isFinite(room.countdownEndsAt)) room.countdownEndsAt = 0;
  if (!Number.isFinite(room.raceStartedAt)) room.raceStartedAt = 0;
  if (!Number.isFinite(room.firstFinishAt)) room.firstFinishAt = 0;
  if (!Number.isFinite(room.lastTickAt)) room.lastTickAt = 0;
  if (!Array.isArray(room.results)) room.results = [];
  room.results = room.results.filter((r) => isRacerResult(r));
  if (!Array.isArray(room.removed)) room.removed = [];
  room.removed = room.removed.filter((r) => isRemovedRacer(r));
  if (!isRecord(room.hitCooldowns)) room.hitCooldowns = {};
  for (const p of room.players) {
    if (!Number.isFinite(p.ackSeq)) p.ackSeq = 0;
    if (!Number.isFinite(p.inputSeq)) p.inputSeq = 0;
    if (p.input === undefined) p.input = null;
    if (p.state === undefined) p.state = null;
    if (p.progress === undefined) p.progress = null;
    const maxHp = maxHpFor(p.vehicle);
    if (typeof p.hp !== 'number' || !Number.isFinite(p.hp)) p.hp = maxHp;
    p.hp = clampNumber(p.hp, 0, maxHp);
    if (!isRacerStatus(p.status)) p.status = statusForPhase(room.phase);
    if (typeof p.wrecked !== 'boolean') p.wrecked = false;
    for (const key of [
      'wreckS',
      'wreckLateral',
      'wreckedAt',
      'respawnAt',
      'invulnUntil',
      'finishedAt',
      'finishTimeMs',
      'bestLapMs',
      'respawnCount',
      'lastWallHitAt',
      'hitWindowAt',
      'hitWindowCount',
      'stateVersion',
      'progressVersion',
      'rejectedStates',
      'rejectedHits',
      'lastStateAtMs',
    ] as const) {
      if (typeof p[key] !== 'number' || !Number.isFinite(p[key])) p[key] = 0;
    }
    p.lastRespawn = isRespawnNotice(p.lastRespawn) ? p.lastRespawn : null;
    if (!isRecord(p.poseBudget) || typeof p.poseBudget.meters !== 'number' || typeof p.poseBudget.atMs !== 'number') {
      p.poseBudget = { meters: 0, atMs: 0 };
    }
    if (
      !isRecord(p.poseStallCredit) ||
      typeof p.poseStallCredit.meters !== 'number' ||
      typeof p.poseStallCredit.untilMs !== 'number'
    ) {
      p.poseStallCredit = { meters: 0, untilMs: 0 };
    }
    if (typeof p.stateAccepted !== 'boolean') p.stateAccepted = p.state !== null && p.state.seq > 0;
  }
}

function readAttachment(ws: WebSocket): SocketAttachment {
  try {
    const value = ws.deserializeAttachment();
    return isRecord(value) ? (value as SocketAttachment) : {};
  } catch {
    return {};
  }
}

function writeAttachment(ws: WebSocket, attachment: SocketAttachment): void {
  try {
    ws.serializeAttachment(attachment);
  } catch {
    /* ignore */
  }
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

function randomToken(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  let token = '';
  for (let i = 0; i < bytes.length; i++) {
    token += bytes[i].toString(16).padStart(2, '0');
  }
  return token;
}

function clampNumber(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

export class RaceRoom implements DurableObject {
  private readonly state: DurableObjectState;
  private readonly env: Env;
  private readonly ready: Promise<void>;
  private room: StoredRoom;
  private nextTickAt = 0;
  private alarmRunningAt: number | null = null;

  constructor(state: DurableObjectState, env: Env) {
    this.state = state;
    this.env = env;
    this.room = freshRoom('');
    this.ready = state.blockConcurrencyWhile(async () => {
      const saved = await state.storage.get<StoredRoom>('room');
      if (isStoredRoom(saved) && isRoomPhase(saved.phase)) {
        normalizeStoredRoom(saved);
        this.room = saved;
      }
    });
  }

  async fetch(request: Request): Promise<Response> {
    await this.ready;
    const url = new URL(request.url);
    const queryCode = normalizeRoomCode(url.searchParams.get('room'));
    if (this.room.code === '' && queryCode) this.room.code = queryCode;

    if (url.pathname === '/internal/status') {
      return jsonResponse(this.status());
    }

    if (url.pathname === '/ws') {
      if (!this.room.code) return jsonResponse({ t: 'error', code: 'invalid_room', message: 'Invalid room code' }, 400);
      const upgrade = request.headers.get('upgrade');
      if (!upgrade || upgrade.toLowerCase() !== 'websocket') {
        return jsonResponse({ t: 'error', code: 'upgrade_required', message: 'Expected WebSocket upgrade' }, 426);
      }
      const pair = new WebSocketPair();
      this.state.acceptWebSocket(pair[1]);
      return new Response(null, { status: 101, webSocket: pair[0] });
    }

    return jsonResponse({ t: 'error', code: 'not_found', message: 'Unknown room endpoint' }, 404);
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    await this.ready;
    const now = Date.now();
    const attachment = readAttachment(ws);
    if (!attachment.rateStart || now - attachment.rateStart >= RATE_WINDOW_MS) {
      attachment.rateStart = now;
      attachment.rateCount = 0;
    }
    attachment.rateCount = (attachment.rateCount ?? 0) + 1;
    writeAttachment(ws, attachment);
    if ((attachment.rateCount ?? 0) > MAX_MESSAGES_PER_SEC) {
      this.sendError(ws, 'rate_limited', 'Too many messages');
      this.closeSocket(ws, CLOSE_RATE_LIMIT, 'rate limited');
      return;
    }

    let text: string;
    if (typeof message === 'string') {
      if (utf8ByteLength(message) > MAX_MESSAGE_BYTES) {
        this.sendError(ws, 'bad_message', 'Message too large');
        this.closeSocket(ws, 1009, 'message too large');
        return;
      }
      text = message;
    } else {
      if (message.byteLength > MAX_MESSAGE_BYTES) {
        this.sendError(ws, 'bad_message', 'Message too large');
        this.closeSocket(ws, 1009, 'message too large');
        return;
      }
      try {
        text = new TextDecoder().decode(message);
      } catch {
        this.sendError(ws, 'bad_message', 'Unreadable message');
        return;
      }
    }
    const msg = parseClientMessage(text);
    if (!msg) {
      this.sendError(ws, 'bad_message', 'Malformed message');
      return;
    }

    if (msg.t === 'hello') {
      if (this.playerForAttachment(attachment)) {
        this.sendError(ws, 'already_joined', 'Already joined this room');
        return;
      }
      await this.handleHello(ws, attachment, msg);
      return;
    }

    const player = this.playerForAttachment(attachment);
    if (!player) {
      this.sendError(ws, 'not_joined', 'Send hello first');
      return;
    }

    switch (msg.t) {
      case 'ping':
        this.send(ws, { t: 'pong', ts: msg.ts, serverTime: Date.now() });
        break;
      case 'lobby':
        await this.handleLobby(player, msg);
        break;
      case 'start':
        await this.handleStart(ws, player, msg);
        break;
      case 'input':
        this.handleInput(player, msg);
        break;
      case 'state':
        this.handleState(player, msg);
        break;
      case 'hit':
        if (this.handleHit(player, msg)) await this.persist();
        break;
      case 'wreck':
        if (this.handleWreckHint(player, msg)) await this.persist();
        break;
      case 'respawnAck':
        this.handleRespawnAck(player);
        break;
      case 'finish':
        // Server-authoritative finish: the client hint never ends a race early.
        break;
      case 'returnLobby':
        await this.handleReturnLobby(ws, player);
        break;
      case 'leave':
        await this.handleLeave(ws, player);
        break;
      default:
        break;
    }
  }

  async webSocketClose(ws: WebSocket, _code: number, _reason: string, _wasClean: boolean): Promise<void> {
    await this.ready;
    const attachment = readAttachment(ws);
    const player = this.playerForAttachment(attachment);
    if (!player || !player.connected) return;
    player.connected = false;
    player.disconnectedAt = Date.now();
    player.input = null;
    // Stop the ghosted car at its last authoritative pose while disconnected.
    if (player.state) {
      player.state.vx = 0;
      player.state.vz = 0;
      player.state.steer = 0;
      player.state.flags = 0;
    }
    if (player.host) this.migrateHost();
    await this.persist();
    this.broadcastLobby();
    if (this.room.players.length === 0) await this.clearRoom();
    else await this.scheduleAlarm();
  }

  async webSocketError(ws: WebSocket, _error: unknown): Promise<void> {
    this.closeSocket(ws, 1011, 'socket error');
  }

  async alarm(alarmInfo?: AlarmInvocationInfo): Promise<void> {
    await this.ready;
    const scheduledTime =
      alarmInfo && typeof alarmInfo.scheduledTime === 'number' && Number.isFinite(alarmInfo.scheduledTime)
        ? alarmInfo.scheduledTime
        : ((await this.state.storage.getAlarm()) ?? Date.now());
    this.alarmRunningAt = scheduledTime;
    try {
      await this.runAlarm(scheduledTime);
    } finally {
      this.alarmRunningAt = null;
    }
  }

  private async runAlarm(scheduledTime: number): Promise<void> {
    const now = Date.now();
    const expired = this.pruneDisconnected(now);
    const pruned = expired.length > 0;
    if (pruned) {
      for (const p of expired) {
        this.sendToAll({ t: 'event', type: 'playerLeft', id: p.id, name: p.name, reason: 'expired' });
      }
      await this.persist();
    }
    if (this.room.players.length === 0) {
      await this.clearRoom();
      return;
    }
    if (pruned) {
      if (this.room.phase === 'race' && this.tryEndRace(now)) await this.persist();
      this.broadcastLobby();
    }

    // Countdown → race transition: synchronized GO at the scheduled startAt.
    if (this.room.phase === 'countdown' && now >= this.room.countdownEndsAt) {
      await this.beginRace(now);
    }

    if (this.room.players.some((p) => p.connected)) {
      this.room.tick += 1;
      if (this.room.phase === 'race') {
        const dtSeconds =
          this.room.lastTickAt > 0 ? clampNumber((now - this.room.lastTickAt) / 1000, 0, 0.25) : 1 / TICK_HZ;
        this.room.lastTickAt = now;
        const progressChanged = this.advanceProgress(now, dtSeconds);
        const respawnChanged = this.processWrecks(now);
        const contactChanged = this.scanOverlaps(now);
        const raceEnded = this.tryEndRace(now);
        if (raceEnded) {
          await this.persist();
          this.broadcastLobby();
        } else if (progressChanged || respawnChanged || contactChanged) {
          await this.persist();
        }
      }
      this.resendPendingRespawns(now);
      // 30 Hz ticks, 20 Hz snapshots: skip every third tick.
      if (this.room.tick % 3 !== 1) this.broadcastSnapshot();
      if (this.room.phase === 'race' && this.room.tick % PERSIST_EVERY_TICKS === 0) {
        await this.persist();
      }
      const pending = await this.pendingAlarmAt();
      // Keep the average cadence at 30 Hz across alarm scheduling overhead;
      // reset after a long pause instead of bursting catch-up ticks. Every
      // alarm scheduled from inside alarm() must be strictly later than both
      // Date.now() and the run in flight: a past target clamps to Date.now(),
      // and SQLite-backed Durable Objects drop setAlarm() calls that land on
      // the running alarm's millisecond, leaving a stored alarm that never
      // fires (workerd issue #7915).
      const floor = Math.max(Date.now(), scheduledTime);
      if (this.nextTickAt === 0 || floor - this.nextTickAt >= TICK_INTERVAL_MS * 2) {
        this.nextTickAt = floor;
      }
      let nextTickAt = this.nextTickAt + TICK_INTERVAL_MS;
      if (nextTickAt <= floor) nextTickAt = floor + TICK_INTERVAL_MS;
      if (pending !== null && pending <= nextTickAt) {
        // Another event already armed an earlier alarm while this run was in
        // flight; never push it back.
        this.nextTickAt = pending;
        return;
      }
      this.nextTickAt = nextTickAt;
      await this.state.storage.setAlarm(nextTickAt);
    } else {
      await this.scheduleAlarm();
    }
  }

  /** Project a pose on the room's selected track (hint bounds the endless scan). */
  private progressOf(x: number, z: number, hintS: number): TrackProgress {
    return trackProgressAt(this.room.track, this.room.distanceM, x, z, hintS, workerProgressScratch);
  }

  private clampLateral(lateral: number): number {
    return this.room.track === 'highway'
      ? clampNumber(lateral, -ENDLESS_ROAD_HALF, ENDLESS_ROAD_HALF)
      : clampNumber(lateral, -CIRCUIT_TRACK_WIDTH, CIRCUIT_TRACK_WIDTH);
  }

  private poseAt(s: number, lateral: number): TrackPose {
    return trackOffsetPose(this.room.track, this.room.distanceM, s, lateral, workerPoseScratch);
  }

  private async handleHello(
    ws: WebSocket,
    attachment: SocketAttachment,
    msg: Extract<ClientMessage, { t: 'hello' }>,
  ): Promise<void> {
    if (msg.v !== PROTOCOL_VERSION) {
      this.sendError(ws, 'bad_version', `Protocol version ${PROTOCOL_VERSION} required`);
      this.closeSocket(ws, 1008, 'bad protocol version');
      return;
    }

    // Drop seats whose reconnect window elapsed before the alarm could prune.
    const now = Date.now();
    const expired = this.pruneDisconnected(now);
    if (expired.length > 0) {
      for (const p of expired) {
        this.sendToAll({ t: 'event', type: 'playerLeft', id: p.id, name: p.name, reason: 'expired' });
      }
      if (this.room.players.length === 0) {
        await this.clearRoom();
      } else if (this.room.phase === 'race' && this.tryEndRace(now)) {
        await this.persist();
        this.broadcastLobby();
      }
    }

    const token = typeof msg.token === 'string' && msg.token.length > 0 ? msg.token : null;
    let player = token ? this.room.players.find((p) => p.token === token) : undefined;
    let isNew = false;

    if (player) {
      // Resume the existing seat inside the grace window.
      for (const other of this.state.getWebSockets()) {
        if (other === ws) continue;
        const otherAtt = readAttachment(other);
        if (otherAtt.playerId === player.id && otherAtt.token === player.token) {
          writeAttachment(other, {});
          this.closeSocket(other, CLOSE_REPLACED, 'replaced by reconnect');
        }
      }
      player.connected = true;
      player.disconnectedAt = 0;
      if (!this.room.players.some((p) => p.host)) player.host = true;
      // A reconnecting client may start a fresh sequence space (page reload
      // resets input/state seq to 0), so reopen the seq window for this socket.
      player.ackSeq = 0;
      player.inputSeq = 0;
      player.stateAccepted = false;
      // The reconnect resync snaps the client to the server pose, so drop any
      // stale stall credit and restart gap tracking with the new socket.
      player.poseStallCredit.meters = 0;
      player.poseStallCredit.untilMs = 0;
      player.lastStateAtMs = 0;
      if (player.state) player.state.seq = 0;
    } else {
      if (this.room.players.length >= MAX_PLAYERS) {
        this.sendError(ws, 'room_full', 'Room is full');
        this.closeSocket(ws, CLOSE_ROOM_FULL, 'room full');
        return;
      }
      if (this.room.phase !== 'lobby') {
        this.sendError(ws, 'room_in_progress', 'Race already in progress');
        this.closeSocket(ws, CLOSE_ROOM_IN_PROGRESS, 'race in progress');
        return;
      }
      const id = this.allocatePlayerId();
      const slot = this.allocateSlot();
      const vehicle = msg.vehicle;
      const paint = isValidPaint(msg.paint) ? msg.paint : defaultPaintFor(vehicle);
      player = createRoomPlayer(
        id,
        randomToken(),
        sanitizeName(msg.name),
        vehicle,
        paint,
        !this.room.players.some((p) => p.host),
        slot,
      );
      this.room.players.push(player);
      this.room.nextPlayerId = Math.max(this.room.nextPlayerId, id + 1);
      isNew = true;
    }

    writeAttachment(ws, {
      playerId: player.id,
      token: player.token,
      rateStart: attachment.rateStart,
      rateCount: attachment.rateCount,
    });
    await this.persist();
    this.send(ws, this.welcomeMessage(player));
    if (isNew) {
      this.sendToAll({
        t: 'event',
        type: 'playerJoined',
        id: player.id,
        name: player.name,
        vehicle: player.vehicle,
        paint: player.paint,
      });
    }
    // Resync a resumed seat that reconnects mid-countdown, mid-race or in results.
    if (this.room.phase === 'countdown') {
      this.send(ws, { t: 'countdown', startAt: this.room.countdownEndsAt });
    } else if (this.room.phase === 'race') {
      this.send(ws, { t: 'go', startAt: this.room.raceStartedAt });
      if (!isNew) {
        if (player.wrecked) {
          this.send(ws, this.wreckEventFor(player, 'resume'));
        } else {
          const respawn = player.lastRespawn;
          if (respawn && (respawn.pending || player.invulnUntil > now)) {
            this.send(ws, this.respawnMessage(respawn));
            respawn.sentAt = now;
            if (respawn.pending) respawn.resends++;
          } else if (player.state) {
            // Position resync for a reloaded client: authoritative current pose
            // and HP in the `respawn` shape (not a new wreck/respawn; respawn
            // count and boost are untouched).
            const pState = player.state;
            const pr = this.progressOf(pState.x, pState.z, player.progress?.s ?? 0);
            this.send(ws, {
              t: 'respawn',
              id: player.id,
              s: pr.s,
              lateral: this.clampLateral(pr.lateral),
              x: pState.x,
              y: pState.y,
              z: pState.z,
              yaw: pState.yaw,
              hp: clampNumber(player.hp, 0, maxHpFor(player.vehicle)),
              invulnUntil: player.invulnUntil > now ? player.invulnUntil : 0,
            });
          }
        }
      }
    } else if (this.room.phase === 'results') {
      this.send(ws, { t: 'results', standings: this.room.results });
    }
    this.broadcastLobby();
    this.broadcastSnapshot();
    await this.scheduleAlarm();
  }

  private async handleLobby(player: RoomPlayer, msg: Extract<ClientMessage, { t: 'lobby' }>): Promise<void> {
    // Vehicle / paint / ready only apply while the room is still in the lobby.
    if (this.room.phase !== 'lobby') return;
    player.ready = msg.ready;
    if (isVehicleId(msg.vehicle)) player.vehicle = msg.vehicle;
    if (isValidPaint(msg.paint)) player.paint = msg.paint;
    player.hp = maxHpFor(player.vehicle);
    // Host owns the room config: track, sprint distance and lap count (2..5).
    if (player.host) {
      this.applyHostConfig(msg.track, msg.laps, msg.distanceM);
    }
    await this.persist();
    this.broadcastLobby();
  }

  /** Apply host-owned room config with per-track coercion (ring laps 2..5, highway sprint 3/5 km). */
  private applyHostConfig(track?: TrackId, laps?: number, distanceM?: number): void {
    const prevTrack = this.room.track;
    const nextTrack = track !== undefined ? normalizeTrackId(track) : prevTrack;
    if (nextTrack === 'highway') {
      this.room.track = 'highway';
      this.room.laps = 1;
      this.room.distanceM = clampHighwayDistance(distanceM ?? this.room.distanceM);
    } else {
      this.room.track = 'ring';
      const fallbackLaps = prevTrack === 'ring' ? this.room.laps : DEFAULT_LAPS;
      if (typeof laps === 'number' && Number.isFinite(laps)) this.room.laps = clampLaps(laps);
      else if (prevTrack !== 'ring') this.room.laps = clampLaps(fallbackLaps);
      this.room.distanceM = HIGHWAY_DEFAULT_DISTANCE;
    }
  }

  private async handleStart(ws: WebSocket, player: RoomPlayer, msg: Extract<ClientMessage, { t: 'start' }>): Promise<void> {
    if (!player.host) {
      this.sendError(ws, 'not_host', 'Only the host can start the race');
      return;
    }
    if (this.room.phase !== 'lobby') {
      this.sendError(ws, 'bad_phase', 'Race is not in the lobby');
      return;
    }
    const now = Date.now();
    this.applyHostConfig(msg.track, msg.laps, msg.distanceM);
    this.room.phase = 'countdown';
    this.room.countdownEndsAt = now + RACE_COUNTDOWN_MS;
    this.room.raceStartedAt = 0;
    this.room.firstFinishAt = 0;
    this.room.lastTickAt = 0;
    this.room.results = [];
    this.room.removed = [];
    this.room.hitCooldowns = {};
    for (const p of this.room.players) {
      resetRacePlayer(p);
      p.status = 'countdown';
    }
    await this.persist();
    this.broadcastLobby();
    this.sendToAll({ t: 'countdown', startAt: this.room.countdownEndsAt });
    this.broadcastSnapshot();
    await this.scheduleAlarm();
  }

  private handleInput(player: RoomPlayer, msg: Extract<ClientMessage, { t: 'input' }>): void {
    if (this.room.phase !== 'countdown' && this.room.phase !== 'race') return;
    const seq = Math.trunc(msg.seq);
    if (!Number.isFinite(seq) || seq <= player.inputSeq) return;
    player.inputSeq = seq;
    if (seq > player.ackSeq) player.ackSeq = seq;
    // During the countdown inputs are acked but never applied: cars stay on
    // the grid until the server flips the phase to `race` at GO.
    if (this.room.phase !== 'race') return;
    // Wrecked / finished / abandoned cars ignore controls (still acked above).
    if (player.status !== 'racing' || player.wrecked) {
      player.input = null;
      return;
    }
    player.input = {
      seq,
      steer: clampNumber(msg.steer, -1, 1),
      throttle: clampNumber(msg.throttle, 0, 1),
      brake: clampNumber(msg.brake, 0, 1),
      handbrake: msg.handbrake === true,
      boost: msg.boost === true,
    };
  }

  private handleState(player: RoomPlayer, msg: Extract<ClientMessage, { t: 'state' }>): void {
    const phase = this.room.phase;
    if (phase !== 'countdown' && phase !== 'race') return;
    const seq = Math.trunc(msg.seq);
    if (!Number.isFinite(seq) || seq < 0) return;

    if (phase === 'countdown') {
      // Ack advancing seq so the client never stalls; the grid pose stays authoritative.
      if (seq > player.ackSeq) player.ackSeq = seq;
      return;
    }

    // Race: wrecked / finished / abandoned cars hold their frozen pose.
    if (player.status !== 'racing' || player.wrecked) {
      if (seq > player.ackSeq) player.ackSeq = seq;
      return;
    }

    // Stale or duplicate state samples are rejected silently.
    if (player.stateAccepted && player.state && seq <= player.state.seq) return;

    const now = Date.now();
    const spec = specOf(player.vehicle);
    const maxSpeed = maxPlausibleSpeedMs(spec.boostSpeedKph);
    const highway = this.room.track === 'highway';
    const x = clampNumber(msg.x, highway ? -25000 : -700, highway ? 25000 : 700);
    const y = clampNumber(msg.y, highway ? -80 : -5, highway ? 140 : 40);
    const z = clampNumber(msg.z, highway ? -25000 : -700, highway ? 25000 : 700);
    const prev = player.state;
    const hintS = player.progress ? player.progress.s : 0;

    // Pose budget: refill for elapsed server time (capped per-message burst).
    // A delivery stall clipped that refill; credit the clipped allowance so a
    // burst or catch-up sample at speed can still be accepted at the same
    // rate bound, without changing the normal 34 m per-message cap.
    const beforeBudget = player.poseBudget.meters;
    const arrivalGapMs = player.lastStateAtMs > 0 ? now - player.lastStateAtMs : 0;
    refillPoseBudget(player.poseBudget, now, maxSpeed);
    if (arrivalGapMs > 0) {
      grantPoseStallCredit(player.poseBudget, player.poseStallCredit, beforeBudget, arrivalGapMs, now, maxSpeed);
    }
    player.lastStateAtMs = now;

    const extraCredit = activePoseStallCredit(player.poseStallCredit, now);
    const step = prev ? Math.hypot(x - prev.x, z - prev.z) : 0;
    // Highway projection scans around the hint: widen only for a credit-backed
    // catch-up jump so the corridor test sees the true road position.
    const scanMeters = highway && prev && extraCredit > 0 ? Math.max(60, step * 2 + 40) : 60;

    // Corridor bounds: reject out-of-corridor poses, keep last valid pose/progress,
    // still ack the advancing seq so the client does not stall.
    if (!withinTrackCorridor(this.room.track, this.room.distanceM, x, z, hintS, RACE_RULES.corridorPadding, scanMeters)) {
      player.rejectedStates++;
      if (seq > player.ackSeq) player.ackSeq = seq;
      return;
    }

    // Pose-delta plausibility against the last accepted pose.
    if (prev) {
      if (!poseStepAllowedWithCatchUp(player.poseBudget, player.poseStallCredit, step, now)) {
        player.rejectedStates++;
        if (seq > player.ackSeq) player.ackSeq = seq;
        return;
      }
      spendPoseWallet(player.poseBudget, player.poseStallCredit, step, now);
    }

    // Per-vehicle speed cap clamps the submitted velocity vector magnitude.
    let vx = msg.vx;
    let vz = msg.vz;
    const speed = Math.hypot(vx, vz);
    if (speed > maxSpeed) {
      const scale = maxSpeed / speed;
      vx *= scale;
      vz *= scale;
    }

    player.state = {
      seq,
      x,
      y,
      z,
      yaw: Number.isFinite(msg.yaw) ? Math.atan2(Math.sin(msg.yaw), Math.cos(msg.yaw)) : 0,
      vx,
      vz,
      steer: clampNumber(msg.steer, -1, 1),
      // Server owns the disconnected/wrecked/invuln flag bits.
      flags: clampNumber(Math.trunc(msg.flags), 0, 63) & CLIENT_CONTROL_FLAGS,
    };
    player.stateAccepted = true;
    player.stateVersion++;
    if (seq > player.ackSeq) player.ackSeq = seq;
  }

  /* ------------------------------------------------------------------ */
  /* Contact damage arbitration                                          */
  /* ------------------------------------------------------------------ */

  private handleHit(player: RoomPlayer, msg: Extract<ClientMessage, { t: 'hit' }>): boolean {
    const now = Date.now();
    if (this.room.phase !== 'race') return false;
    if (player.status !== 'racing' || player.wrecked || !player.state) return false;
    if (player.invulnUntil > now) {
      player.rejectedHits++;
      return false;
    }
    const closingRaw = msg.closingSpeed;
    if (!Number.isFinite(closingRaw)) return false;
    if (msg.kind === 'wall') return this.handleWallHit(player, closingRaw, msg.pointX, msg.pointZ, now);
    if (msg.kind !== 'car') return false;

    const targetId = Math.trunc(msg.target);
    if (targetId === player.id) {
      player.rejectedHits++;
      return false;
    }
    const target = this.room.players.find((p) => p.id === targetId);
    if (!target || !target.connected || target.status !== 'racing' || target.wrecked || !target.state || target.invulnUntil > now) {
      player.rejectedHits++;
      return false;
    }
    if (closingRaw < RACE_ARBITRATION.hitMinClosingSpeed || closingRaw > RACE_ARBITRATION.hitMaxClosingSpeed) {
      player.rejectedHits++;
      return false;
    }

    // Shared per-pair cooldown (reported hits + overlap scan).
    const key = pairKey(player.id, target.id);
    if (now - (this.room.hitCooldowns[key] ?? 0) < RACE_ARBITRATION.carHitCooldownMs) {
      player.rejectedHits++;
      return false;
    }
    // Per-attacker report rate limit.
    if (now - player.hitWindowAt >= RACE_ARBITRATION.attackerHitWindowMs) {
      player.hitWindowAt = now;
      player.hitWindowCount = 0;
    }
    if (player.hitWindowCount >= RACE_ARBITRATION.attackerHitMaxPerWindow) {
      player.rejectedHits++;
      return false;
    }
    // Proximity: two-circle body gap within contact tolerance.
    const gap = carBodyGap(
      bodyPoseOf(player.state, specOf(player.vehicle)),
      bodyPoseOf(target.state, specOf(target.vehicle)),
    );
    if (gap > RACE_ARBITRATION.hitContactToleranceMeters) {
      player.rejectedHits++;
      return false;
    }
    player.hitWindowCount++;
    return this.applyCarContact(player, target, closingRaw, 'report', now);
  }

  private handleWallHit(player: RoomPlayer, closingRaw: number, pointX: number, pointZ: number, now: number): boolean {
    if (
      closingRaw < RACE_ARBITRATION.wallMinClosingSpeed ||
      closingRaw > RACE_ARBITRATION.wallMaxClosingSpeed
    ) {
      player.rejectedHits++;
      return false;
    }
    if (now - player.lastWallHitAt < RACE_ARBITRATION.wallHitCooldownMs) {
      player.rejectedHits++;
      return false;
    }
    const state = player.state;
    if (!state) return false;
    if (
      !withinTrackCorridor(
        this.room.track,
        this.room.distanceM,
        state.x,
        state.z,
        player.progress ? player.progress.s : 0,
      )
    ) {
      player.rejectedHits++;
      return false;
    }
    if (Math.hypot(pointX - state.x, pointZ - state.z) > RACE_ARBITRATION.wallPointMaxMeters) {
      player.rejectedHits++;
      return false;
    }
    const spec = specOf(player.vehicle);
    const dmg = wallContactDamage(
      damageSpecFor(player.vehicle),
      { x: state.x, z: state.z, yaw: state.yaw },
      pointX,
      pointZ,
      closingRaw,
    );
    player.lastWallHitAt = now;
    // Below the shared minimum closing speed the contact is cosmetic (0 HP).
    if (!(dmg.hpLoss > 0) || !(spec.maxHp > 0)) return false;
    return this.damagePlayer(player, dmg.hpLoss, now, 'wall', null, dmg.closingSpeed, pointX, pointZ);
  }

  /** Apply symmetric car-car damage from authoritative poses (shared by hits + overlap scan). */
  private applyCarContact(
    attacker: RoomPlayer,
    target: RoomPlayer,
    closingSpeed: number,
    source: HitSource,
    now: number,
  ): boolean {
    const aState = attacker.state;
    const bState = target.state;
    if (!aState || !bState) return false;
    this.room.hitCooldowns[pairKey(attacker.id, target.id)] = now;
    this.pruneHitCooldowns(now);

    const dmg = carContactDamage(
      damageSpecFor(attacker.vehicle),
      { x: aState.x, z: aState.z, yaw: aState.yaw },
      damageSpecFor(target.vehicle),
      { x: bState.x, z: bState.z, yaw: bState.yaw },
      closingSpeed,
    );
    const aHpAfter = roundTo(Math.max(0, attacker.hp - dmg.attackerHpLoss), 3);
    const bHpAfter = roundTo(Math.max(0, target.hp - dmg.targetHpLoss), 3);
    const aAmount = roundTo(Math.max(0, attacker.hp - aHpAfter), 3);
    const bAmount = roundTo(Math.max(0, target.hp - bHpAfter), 3);

    // Server-derived normal (attacker → target) and midpoint contact point.
    const dx = bState.x - aState.x;
    const dz = bState.z - aState.z;
    const dist = Math.hypot(dx, dz);
    const nx = dist > 0.05 ? dx / dist : 0;
    const nz = dist > 0.05 ? dz / dist : 0;
    const pointX = roundTo((aState.x + bState.x) * 0.5, 2);
    const pointZ = roundTo((aState.z + bState.z) * 0.5, 2);

    this.sendToAll({
      t: 'event',
      type: 'hit',
      attacker: attacker.id,
      target: target.id,
      kind: 'car',
      source,
      closingSpeed: roundTo(dmg.closingSpeed, 2),
      // `amount`/`hp`/`targetHp` describe the target; attacker fields are explicit.
      amount: bAmount,
      hp: bHpAfter,
      targetHp: bHpAfter,
      attackerDamage: aAmount,
      attackerHp: aHpAfter,
      nx: roundTo(nx, 3),
      nz: roundTo(nz, 3),
      pointX,
      pointZ,
    });

    let changed = false;
    if (aAmount > 0) {
      changed =
        this.damagePlayer(attacker, dmg.attackerHpLoss, now, 'car', target.id, dmg.closingSpeed, pointX, pointZ) ||
        changed;
    }
    if (bAmount > 0) {
      changed =
        this.damagePlayer(target, dmg.targetHpLoss, now, 'car', attacker.id, dmg.closingSpeed, pointX, pointZ) ||
        changed;
    }
    return changed;
  }

  private damagePlayer(
    target: RoomPlayer,
    rawLoss: number,
    now: number,
    kind: HitKind,
    byId: number | null,
    closingSpeed: number,
    x: number,
    z: number,
  ): boolean {
    if (target.status !== 'racing' || target.wrecked) return false;
    if (!Number.isFinite(rawLoss) || rawLoss <= 0) return false;
    const maxHp = maxHpFor(target.vehicle);
    const before = clampNumber(target.hp, 0, maxHp);
    const after = roundTo(Math.max(0, before - rawLoss), 3);
    const amount = roundTo(before - after, 3);
    if (!(amount > 0)) return false;
    target.hp = after;
    this.sendToAll({
      t: 'event',
      type: 'damage',
      id: target.id,
      amount,
      hp: after,
      maxHp,
      kind,
      by: byId,
      closingSpeed: roundTo(closingSpeed, 2),
      x: roundTo(x, 2),
      z: roundTo(z, 2),
    });
    if (after <= 0) this.wreckPlayer(target, now, kind === 'car' ? 'car' : 'wall');
    return true;
  }

  private pruneHitCooldowns(now: number): void {
    const map = this.room.hitCooldowns;
    const keys = Object.keys(map);
    if (keys.length <= 48) return;
    for (const key of keys) {
      if (now - map[key] > RACE_ARBITRATION.carHitCooldownMs * 4) delete map[key];
    }
  }

  /**
   * Snapshot overlap fallback: racing, non-ghost cars whose two-circle bodies
   * interpenetrate by > overlapPenetrationMeters and approach at >= 3 m/s take
   * symmetric contact damage (same per-pair cooldown as reported hits).
   */
  private scanOverlaps(now: number): boolean {
    if (this.room.players.length < 2) return false;
    const racers: RoomPlayer[] = [];
    let count = 0;
    for (const p of this.room.players) {
      if (p.status !== 'racing' || !p.connected || p.wrecked || !p.state || p.invulnUntil > now) continue;
      if (count >= MAX_PLAYERS) break;
      const body = scratchBodies[count];
      const spec = specOf(p.vehicle);
      body.x = p.state.x;
      body.z = p.state.z;
      body.yaw = p.state.yaw;
      body.bodyOffset = spec.bodyOffset;
      body.bodyRadius = spec.bodyRadius;
      racers.push(p);
      count++;
    }
    if (count < 2) return false;
    let changed = false;
    for (let i = 0; i < count; i++) {
      const a = racers[i];
      const aState = a.state;
      if (!aState || a.wrecked) continue;
      for (let j = i + 1; j < count; j++) {
        const b = racers[j];
        const bState = b.state;
        if (!bState || b.wrecked) continue;
        const key = pairKey(a.id, b.id);
        if (now - (this.room.hitCooldowns[key] ?? 0) < RACE_ARBITRATION.carHitCooldownMs) continue;
        if (carBodyGap(scratchBodies[i], scratchBodies[j]) > -RACE_ARBITRATION.overlapPenetrationMeters) continue;
        const dx = bState.x - aState.x;
        const dz = bState.z - aState.z;
        const dist = Math.hypot(dx, dz);
        let closing: number;
        if (dist > 0.25) {
          const ux = dx / dist;
          const uz = dz / dist;
          closing = (aState.vx - bState.vx) * ux + (aState.vz - bState.vz) * uz;
        } else {
          closing = Math.hypot(aState.vx - bState.vx, aState.vz - bState.vz);
        }
        if (!(closing >= RACE_ARBITRATION.overlapMinClosingSpeed)) continue;
        if (closing > RACE_ARBITRATION.hitMaxClosingSpeed) closing = RACE_ARBITRATION.hitMaxClosingSpeed;
        if (this.applyCarContact(a, b, closing, 'overlap', now)) changed = true;
        if (a.wrecked) break;
      }
    }
    return changed;
  }

  private handleWreckHint(player: RoomPlayer, msg: Extract<ClientMessage, { t: 'wreck' }>): boolean {
    const now = Date.now();
    if (this.room.phase !== 'race') return false;
    if (player.status !== 'racing' || player.wrecked) return false;
    // Authoritative HP already reads 0 (damage normally starts the wreck beat
    // synchronously); a hint can never wreck a car that still has HP left.
    if (player.hp > 0) {
      player.rejectedHits++;
      return false;
    }
    if (!player.state) {
      const hint = Number.isFinite(msg.s) ? msg.s : 0;
      const fallback = this.poseAt(
        this.room.track === 'highway'
          ? clampNumber(hint, 0, this.room.distanceM)
          : hint,
        this.clampLateral(msg.lateral),
      );
      player.state = {
        seq: 0,
        x: fallback.x,
        y: fallback.y,
        z: fallback.z,
        yaw: fallback.yaw,
        vx: 0,
        vz: 0,
        steer: 0,
        flags: 0,
      };
    }
    this.wreckPlayer(player, now, 'wreck');
    return true;
  }

  private wreckEventFor(p: RoomPlayer, cause: WreckCause): ServerMessage {
    return {
      t: 'event',
      type: 'wreck',
      id: p.id,
      name: p.name,
      s: roundTo(p.wreckS, 2),
      lateral: roundTo(p.wreckLateral, 2),
      at: p.respawnAt,
      hp: 0,
      cause,
    };
  }

  private wreckPlayer(target: RoomPlayer, now: number, cause: WreckCause): void {
    if (target.wrecked || target.status !== 'racing') return;
    const state = target.state;
    const pr = this.progressOf(
      state ? state.x : 0,
      state ? state.z : 0,
      target.progress ? target.progress.s : 0,
    );
    target.hp = 0;
    target.wrecked = true;
    target.wreckS = pr.s;
    target.wreckLateral = this.clampLateral(pr.lateral);
    target.wreckedAt = now;
    target.respawnAt = now + Math.round(RACE_RULES.wreckBeatSeconds * 1000);
    target.invulnUntil = 0;
    target.input = null;
    // Freeze the wrecked car in place for the beat.
    if (state) {
      state.vx = 0;
      state.vz = 0;
      state.steer = 0;
      state.flags = 0;
    }
    this.sendToAll(this.wreckEventFor(target, cause));
  }

  private processWrecks(now: number): boolean {
    let changed = false;
    for (const p of this.room.players) {
      if (p.status !== 'racing' || !p.wrecked || p.respawnAt <= 0 || now < p.respawnAt) continue;
      this.respawnPlayer(p, now);
      changed = true;
    }
    return changed;
  }

  private respawnMessage(r: RespawnNotice): Extract<ServerMessage, { t: 'respawn' }> {
    return {
      t: 'respawn',
      id: r.id,
      s: r.s,
      lateral: r.lateral,
      x: r.x,
      y: r.y,
      z: r.z,
      yaw: r.yaw,
      hp: r.hp,
      invulnUntil: r.invulnUntil,
    };
  }

  /** Wreck beat elapsed: teleport ~14 m upstream (sector-clamped, free lane), 60% HP, 1.5 s ghost. */
  private respawnPlayer(p: RoomPlayer, now: number): void {
    const spec = specOf(p.vehicle);
    const others: { s: number; lateral: number }[] = [];
    for (const q of this.room.players) {
      if (q.id === p.id || !q.state) continue;
      if (q.status !== 'racing' && q.status !== 'finished') continue;
      const qp = this.progressOf(q.state.x, q.state.z, q.progress ? q.progress.s : 0);
      others.push({ s: qp.s, lateral: qp.lateral });
    }
    const pose = selectRespawnPose(p.wreckS, others, this.room.track, this.room.distanceM);
    const hp = clampNumber(Math.max(1, Math.round(spec.maxHp * RACE_RULES.respawnHpFraction)), 1, spec.maxHp);
    const invulnUntil = now + Math.round(RACE_RULES.respawnInvulnSeconds * 1000);
    const prevSeq = p.state ? p.state.seq : 0;
    p.state = {
      seq: prevSeq,
      x: pose.x,
      y: pose.y,
      z: pose.z,
      yaw: pose.yaw,
      vx: 0,
      vz: 0,
      steer: 0,
      flags: 0,
    };
    p.hp = hp;
    p.wrecked = false;
    p.respawnAt = 0;
    p.wreckS = pose.s;
    p.wreckLateral = pose.lateral;
    p.invulnUntil = invulnUntil;
    p.respawnCount++;
    p.input = null;
    p.stateAccepted = true;
    p.poseBudget.meters = 0;
    p.poseBudget.atMs = now;
    p.poseStallCredit.meters = 0;
    p.poseStallCredit.untilMs = 0;
    p.lastStateAtMs = now;
    p.stateVersion++;
    const raceNow = Math.max(0, (now - this.room.raceStartedAt) / 1000);
    if (p.progress) applyRacerRespawn(p.progress, pose.s, raceNow);
    p.progressVersion = p.stateVersion;

    const notice: RespawnNotice = {
      id: p.id,
      s: pose.s,
      lateral: pose.lateral,
      x: pose.x,
      y: pose.y,
      z: pose.z,
      yaw: pose.yaw,
      hp,
      invulnUntil,
      at: now,
      sentAt: now,
      resends: 0,
      pending: true,
    };
    p.lastRespawn = notice;
    this.sendToAll(this.respawnMessage(notice));
    this.sendToAll({
      t: 'event',
      type: 'respawn',
      id: notice.id,
      s: roundTo(notice.s, 2),
      lateral: roundTo(notice.lateral, 2),
      x: roundTo(notice.x, 2),
      y: notice.y,
      z: roundTo(notice.z, 2),
      yaw: roundTo(notice.yaw, 4),
      hp: notice.hp,
      invulnUntil: notice.invulnUntil,
      at: notice.at,
    });
  }

  private handleRespawnAck(player: RoomPlayer): void {
    const r = player.lastRespawn;
    if (r) r.pending = false;
  }

  private resendPendingRespawns(now: number): void {
    for (const p of this.room.players) {
      const r = p.lastRespawn;
      if (!r || !r.pending || !p.connected) continue;
      if (
        now - r.at > RACE_ARBITRATION.respawnResendWindowMs ||
        r.resends >= RACE_ARBITRATION.respawnMaxResends
      ) {
        r.pending = false;
        continue;
      }
      if (now - r.sentAt < RACE_ARBITRATION.respawnResendMs) continue;
      if (this.sendToPlayer(p.id, this.respawnMessage(r))) {
        r.sentAt = now;
        r.resends++;
      }
    }
  }

  /* ------------------------------------------------------------------ */
  /* Progress, finish, abandonment, results                              */
  /* ------------------------------------------------------------------ */

  private advanceProgress(now: number, dtSeconds: number): boolean {
    const raceNow = Math.max(0, (now - this.room.raceStartedAt) / 1000);
    let finishChanged = false;
    for (const p of this.room.players) {
      if (p.status !== 'racing' || p.wrecked || !p.progress || !p.state) continue;
      const prog = p.progress;
      if (p.progressVersion !== p.stateVersion) {
        p.progressVersion = p.stateVersion;
        // Stall catch-up states may have moved farther than the single-step
        // progress cap; walk them along the track so gates/laps stay in order.
        const scanMeters =
          this.room.track === 'highway'
            ? Math.ceil(
                maxPoseStallCreditMeters(maxPlausibleSpeedMs(specOf(p.vehicle).boostSpeedKph)) +
                  RACE_RULES.maxForwardStepMeters +
                  60,
              )
            : 60;
        advanceRacerProgressCatchUp(prog, p.state.x, p.state.z, raceNow, scanMeters);
        const events = prog.events;
        for (let i = 0; i < events.length; i++) {
          if (events[i] !== 'lap') continue;
          const lapNumber = Math.max(1, Math.min(prog.totalLaps, prog.lapTimes.length));
          this.sendToAll({
            t: 'event',
            type: 'lap',
            id: p.id,
            lap: lapNumber,
            lapTimeMs: Math.round(prog.lastEventLapTime * 1000),
            bestLapMs: prog.bestLap !== null ? Math.round(prog.bestLap * 1000) : 0,
            raceTimeMs: Math.round(raceNow * 1000),
          });
        }
        if (prog.finished && p.status === 'racing') {
          this.finishPlayer(p, now, prog);
          finishChanged = true;
          continue;
        }
      }
      if (prog.finished) continue;
      const wasWrong = prog.wrongWay;
      updateWrongWayDt(prog, Math.sin(p.state.yaw), Math.cos(p.state.yaw), dtSeconds);
      if (prog.wrongWay !== wasWrong) {
        this.sendToAll({ t: 'event', type: 'wrongWay', id: p.id, wrongWay: prog.wrongWay, s: roundTo(prog.s, 1) });
      }
    }
    return finishChanged;
  }

  private finishPlayer(p: RoomPlayer, now: number, prog: RacerProgress): void {
    let position = 1;
    for (const q of this.room.players) if (q !== p && q.status === 'finished') position++;
    for (const r of this.room.removed) if (r.status === 'finished') position++;
    const timeMs = Math.max(0, Math.round(prog.finishTime * 1000));
    const bestLapMs = prog.bestLap !== null ? Math.round(prog.bestLap * 1000) : 0;
    p.status = 'finished';
    p.finishedAt = now;
    p.finishTimeMs = timeMs;
    p.bestLapMs = bestLapMs;
    p.input = null;
    // Hold the finish-line pose; zero velocities so remotes interpolate to a stop.
    if (p.state) {
      p.state.vx = 0;
      p.state.vz = 0;
      p.state.steer = 0;
      p.state.flags = 0;
    }
    if (this.room.firstFinishAt === 0) this.room.firstFinishAt = now;
    this.sendToAll({
      t: 'event',
      type: 'finish',
      id: p.id,
      name: p.name,
      vehicle: p.vehicle,
      position,
      timeMs,
      bestLapMs,
      lap: prog.totalLaps,
    });
    this.broadcastLobby();
  }

  /**
   * Remove seats whose reconnect grace elapsed. Seats dropped during
   * countdown/race are recorded as abandoned (or finished if they had already
   * crossed the line) so results still list them.
   */
  private pruneDisconnected(now: number): RoomPlayer[] {
    const expired: RoomPlayer[] = [];
    if (this.room.players.length === 0) return expired;
    const kept: RoomPlayer[] = [];
    for (const p of this.room.players) {
      if (p.connected || now - p.disconnectedAt < RECONNECT_GRACE_MS) kept.push(p);
      else expired.push(p);
    }
    if (expired.length === 0) return expired;
    this.room.players = kept;
    for (const p of expired) this.recordRemoved(p);
    this.migrateHost();
    return expired;
  }

  private recordRemoved(p: RoomPlayer): void {
    if (this.room.phase !== 'countdown' && this.room.phase !== 'race') return;
    const prog = p.progress;
    const progBest = prog && prog.bestLap !== null ? Math.round(prog.bestLap * 1000) : 0;
    if (p.status === 'finished') {
      this.room.removed.push({
        id: p.id,
        name: p.name,
        vehicle: p.vehicle,
        status: 'finished',
        timeMs: p.finishTimeMs,
        bestLapMs: p.bestLapMs || progBest,
        distance: prog ? prog.distance : 0,
        lap: prog ? prog.lap : 1,
      });
    } else {
      this.room.removed.push({
        id: p.id,
        name: p.name,
        vehicle: p.vehicle,
        status: 'abandoned',
        timeMs: 0,
        bestLapMs: p.bestLapMs || progBest,
        distance: prog ? prog.distance : 0,
        lap: prog ? prog.lap : 1,
      });
    }
  }

  private tryEndRace(now: number): boolean {
    if (this.room.phase !== 'race') return false;
    let racing = 0;
    for (const p of this.room.players) if (p.status === 'racing') racing++;
    let reason: RaceEndReason | null = null;
    if (racing === 0) {
      const anyFinished =
        this.room.players.some((p) => p.status === 'finished') ||
        this.room.removed.some((r) => r.status === 'finished');
      reason = anyFinished ? 'allFinished' : 'allAbandoned';
    } else if (
      this.room.firstFinishAt > 0 &&
      now - this.room.firstFinishAt >= Math.round(RACE_RULES.finishTimeoutSeconds * 1000)
    ) {
      reason = 'timeout';
      for (const p of this.room.players) {
        if (p.status !== 'racing') continue;
        p.status = 'abandoned';
        p.input = null;
        if (p.progress && p.progress.bestLap !== null) p.bestLapMs = Math.round(p.progress.bestLap * 1000);
      }
    }
    if (reason === null) return false;
    const standings = this.buildResults();
    this.room.phase = 'results';
    this.room.results = standings;
    this.sendToAll({ t: 'event', type: 'raceEnd', reason, standings });
    this.sendToAll({ t: 'results', standings });
    return true;
  }

  /** Finished by timeMs asc, then DNF/abandoned by net distance desc. */
  private buildResults(): RacerResult[] {
    const entries: { result: RacerResult; finished: boolean; distance: number }[] = [];
    for (const p of this.room.players) {
      const prog = p.progress;
      const dnfBest = p.bestLapMs || (prog && prog.bestLap !== null ? Math.round(prog.bestLap * 1000) : 0);
      if (p.status === 'finished') {
        entries.push({
          finished: true,
          distance: 0,
          result: {
            id: p.id,
            name: p.name,
            vehicle: p.vehicle,
            position: 0,
            timeMs: p.finishTimeMs,
            bestLapMs: p.bestLapMs,
            status: 'finished',
          },
        });
      } else if (p.status === 'abandoned') {
        entries.push({
          finished: false,
          distance: prog ? prog.distance : 0,
          result: {
            id: p.id,
            name: p.name,
            vehicle: p.vehicle,
            position: 0,
            timeMs: 0,
            bestLapMs: dnfBest,
            status: 'abandoned',
          },
        });
      }
    }
    for (const r of this.room.removed) {
      entries.push({
        finished: r.status === 'finished',
        distance: r.status === 'finished' ? 0 : r.distance,
        result: {
          id: r.id,
          name: r.name,
          vehicle: r.vehicle,
          position: 0,
          timeMs: r.timeMs,
          bestLapMs: r.bestLapMs,
          status: r.status === 'finished' ? 'finished' : 'abandoned',
        },
      });
    }
    entries.sort((a, b) => {
      if (a.finished !== b.finished) return a.finished ? -1 : 1;
      if (a.finished) {
        if (a.result.timeMs !== b.result.timeMs) return a.result.timeMs - b.result.timeMs;
        return a.result.id - b.result.id;
      }
      if (a.distance !== b.distance) return b.distance - a.distance;
      const la = a.result.bestLapMs > 0 ? a.result.bestLapMs : Infinity;
      const lb = b.result.bestLapMs > 0 ? b.result.bestLapMs : Infinity;
      if (la !== lb) return la - lb;
      return a.result.id - b.result.id;
    });
    for (let i = 0; i < entries.length; i++) entries[i].result.position = i + 1;
    return entries.map((e) => e.result);
  }

  private async handleReturnLobby(ws: WebSocket, player: RoomPlayer): Promise<void> {
    if (!player.host) {
      this.sendError(ws, 'not_host', 'Only the host can return to the lobby');
      return;
    }
    if (this.room.phase === 'lobby') return;
    this.resetToLobby();
    await this.persist();
    this.broadcastLobby();
    this.broadcastSnapshot();
    await this.scheduleAlarm();
  }

  private resetToLobby(): void {
    this.room.phase = 'lobby';
    this.room.countdownEndsAt = 0;
    this.room.raceStartedAt = 0;
    this.room.firstFinishAt = 0;
    this.room.lastTickAt = 0;
    this.room.results = [];
    this.room.removed = [];
    this.room.hitCooldowns = {};
    for (const p of this.room.players) {
      resetRacePlayer(p);
      p.status = 'lobby';
    }
  }

  private async beginRace(now: number): Promise<void> {
    this.room.phase = 'race';
    this.room.raceStartedAt = this.room.countdownEndsAt;
    this.room.firstFinishAt = 0;
    this.room.lastTickAt = now;
    this.room.results = [];
    for (const p of this.room.players) {
      const grid = this.gridSlot(p);
      if (!p.state) {
        p.state = {
          seq: 0,
          x: grid.x,
          y: grid.y,
          z: grid.z,
          yaw: grid.yaw,
          vx: 0,
          vz: 0,
          steer: 0,
          flags: 0,
        };
      }
      p.progress = createRacerProgress(
        grid.s,
        this.room.laps,
        String(p.id),
        p.name,
        this.room.track,
        this.room.distanceM,
      );
      p.status = 'racing';
      p.hp = maxHpFor(p.vehicle);
      p.wrecked = false;
      p.wreckS = 0;
      p.wreckLateral = 0;
      p.wreckedAt = 0;
      p.respawnAt = 0;
      p.invulnUntil = 0;
      p.finishedAt = 0;
      p.finishTimeMs = 0;
      p.bestLapMs = 0;
      p.respawnCount = 0;
      p.lastRespawn = null;
      p.input = null;
      p.stateAccepted = false;
      p.poseBudget.meters = 0;
      p.poseBudget.atMs = this.room.raceStartedAt;
      p.poseStallCredit.meters = 0;
      p.poseStallCredit.untilMs = 0;
      p.lastStateAtMs = 0;
      p.lastWallHitAt = 0;
      p.hitWindowAt = 0;
      p.hitWindowCount = 0;
      p.stateVersion = 0;
      p.progressVersion = 0;
    }
    await this.persist();
    this.broadcastLobby();
    this.sendToAll({ t: 'go', startAt: this.room.raceStartedAt });
  }

  private async handleLeave(ws: WebSocket, player: RoomPlayer): Promise<void> {
    const now = Date.now();
    this.recordRemoved(player);
    this.room.players = this.room.players.filter((p) => p.id !== player.id);
    if (player.host) this.migrateHost();
    writeAttachment(ws, {});
    this.sendToAll({ t: 'event', type: 'playerLeft', id: player.id, name: player.name, reason: 'left' });
    await this.persist();
    this.closeSocket(ws, 1000, 'left');
    if (this.room.players.length === 0) {
      await this.clearRoom();
      return;
    }
    if (this.tryEndRace(now)) await this.persist();
    this.broadcastLobby();
    this.broadcastSnapshot();
    await this.scheduleAlarm();
  }

  private playerForAttachment(attachment: SocketAttachment): RoomPlayer | undefined {
    if (typeof attachment.playerId !== 'number' || typeof attachment.token !== 'string') return undefined;
    const player = this.room.players.find((p) => p.id === attachment.playerId && p.token === attachment.token);
    return player && player.connected ? player : undefined;
  }

  private allocatePlayerId(): number {
    for (let id = 1; id <= MAX_PLAYERS; id++) {
      if (!this.room.players.some((p) => p.id === id)) return id;
    }
    return this.room.nextPlayerId;
  }

  private allocateSlot(): number {
    for (let slot = 0; slot < MAX_PLAYERS; slot++) {
      if (!this.room.players.some((p) => p.slot === slot)) return slot;
    }
    return this.room.players.length;
  }

  private migrateHost(): void {
    const sorted = this.room.players.slice().sort((a, b) => a.slot - b.slot);
    const next = sorted.find((p) => p.connected) ?? sorted[0];
    for (const p of this.room.players) p.host = p === next;
  }

  /**
   * Grid slot is the player's compact rank by seat slot, matching the
   * `welcome.grid` order and the client's local grid index even after leaves.
   */
  private gridSlot(player: RoomPlayer): TrackGridSlot {
    const rank = Math.max(0, this.gridOrder().indexOf(player.id));
    return trackGridSlot(this.room.track, this.room.distanceM, rank);
  }

  private status(): {
    ok: true;
    room: string;
    phase: RoomPhase;
    players: number;
    connected: number;
    open: boolean;
    updatedAt: number;
  } {
    const connected = this.room.players.filter((p) => p.connected).length;
    return {
      ok: true,
      room: this.room.code,
      phase: this.room.phase,
      players: this.room.players.length,
      connected,
      open: this.room.phase === 'lobby' && this.room.players.length < MAX_PLAYERS,
      updatedAt: Date.now(),
    };
  }

  private config(): RoomConfig {
    return {
      laps: this.room.laps,
      track: this.room.track,
      distanceM: this.room.track === 'highway' ? this.room.distanceM : 0,
    };
  }

  private roster(): RosterPlayer[] {
    return this.room.players
      .slice()
      .sort((a, b) => a.slot - b.slot)
      .map((p) => ({
        id: p.id,
        name: p.name,
        vehicle: p.vehicle,
        paint: p.paint,
        ready: p.ready,
        host: p.host,
        connected: p.connected,
        status: p.status,
      }));
  }

  private gridOrder(): number[] {
    return this.room.players
      .slice()
      .sort((a, b) => a.slot - b.slot)
      .map((p) => p.id);
  }

  private welcomeMessage(player: RoomPlayer): ServerMessage {
    return {
      t: 'welcome',
      playerId: player.id,
      token: player.token,
      room: this.room.code,
      config: this.config(),
      grid: this.gridOrder(),
      roster: this.roster(),
      serverTime: Date.now(),
    };
  }

  private snapshotCars(): SnapshotCarTuple[] {
    const cars: SnapshotCarTuple[] = [];
    const players = this.room.players.slice().sort((a, b) => a.slot - b.slot);
    const now = Date.now();
    const showRaceCars = this.room.phase === 'race' || this.room.phase === 'results';
    for (const p of players) {
      const grid = this.gridSlot(p);
      const spec = specOf(p.vehicle);
      const state = showRaceCars ? p.state : null;
      const prog = showRaceCars ? p.progress : null;
      let flags = p.connected ? 0 : CAR_FLAG_DISCONNECTED;
      if (state) flags |= state.flags;
      if (showRaceCars && p.wrecked) flags |= CAR_FLAG_WRECKED;
      if (showRaceCars && p.invulnUntil > now) flags |= CAR_FLAG_INVULN;
      const car: SnapshotCar = {
        id: p.id,
        seq: state ? state.seq : 0,
        x: state ? state.x : grid.x,
        y: state ? state.y : grid.y,
        z: state ? state.z : grid.z,
        yaw: state ? state.yaw : grid.yaw,
        vx: state ? state.vx : 0,
        vz: state ? state.vz : 0,
        steer: state ? state.steer : 0,
        flags,
        hp: showRaceCars ? clampNumber(p.hp, 0, spec.maxHp) : spec.maxHp,
        lap: prog ? clampNumber(prog.lap, 1, Math.max(1, prog.totalLaps)) : 1,
        sector: prog ? prog.sector : trackSectorAt(this.room.track, this.room.distanceM, grid.s),
        progress: prog ? prog.distance : 0,
      };
      cars.push(toSnapshotTuple(car));
    }
    return cars;
  }

  private broadcastLobby(): void {
    this.sendToAll({ t: 'lobby', roster: this.roster(), config: this.config() });
  }

  private broadcastSnapshot(): void {
    const cars = this.snapshotCars();
    const serverTime = Date.now();
    for (const ws of this.state.getWebSockets()) {
      const att = readAttachment(ws);
      const player = this.playerForAttachment(att);
      if (!player) continue;
      this.send(ws, {
        t: 'snapshot',
        tick: this.room.tick,
        serverTime,
        ackSeq: player.ackSeq,
        cars,
      });
    }
  }

  private sendToAll(message: ServerMessage): void {
    for (const ws of this.state.getWebSockets()) {
      const att = readAttachment(ws);
      if (!this.playerForAttachment(att)) continue;
      this.send(ws, message);
    }
  }

  private sendToPlayer(playerId: number, message: ServerMessage): boolean {
    let sent = false;
    for (const ws of this.state.getWebSockets()) {
      const att = readAttachment(ws);
      const player = this.playerForAttachment(att);
      if (!player || player.id !== playerId) continue;
      this.send(ws, message);
      sent = true;
    }
    return sent;
  }

  private send(ws: WebSocket, message: ServerMessage): void {
    try {
      ws.send(JSON.stringify(message));
    } catch {
      this.closeSocket(ws, 1011, 'send failed');
    }
  }

  private sendError(ws: WebSocket, code: string, message: string): void {
    this.send(ws, { t: 'error', code, message });
  }

  private closeSocket(ws: WebSocket, code: number, reason: string): void {
    try {
      ws.close(code, reason);
    } catch {
      /* already closed */
    }
  }

  private async persist(): Promise<void> {
    await this.state.storage.put('room', this.room);
  }

  /** Pending alarm time, ignoring the running alarm's deferred-delete value. */
  private async pendingAlarmAt(): Promise<number | null> {
    const alarm = await this.state.storage.getAlarm();
    if (alarm === null) return null;
    if (this.alarmRunningAt !== null && alarm === this.alarmRunningAt) return null;
    return alarm;
  }

  private async scheduleAlarm(): Promise<void> {
    if (this.room.players.length === 0) {
      this.nextTickAt = 0;
      await this.state.storage.deleteAlarm();
      return;
    }
    const now = Date.now();
    const ticking = this.room.players.some((p) => p.connected);
    let desired: number;
    if (ticking) {
      desired = now + TICK_INTERVAL_MS;
    } else {
      let nextExpiry = Infinity;
      for (const p of this.room.players) {
        const expiry = p.disconnectedAt + RECONNECT_GRACE_MS;
        if (expiry < nextExpiry) nextExpiry = expiry;
      }
      desired = Math.max(now + 25, nextExpiry);
    }
    const pending = await this.pendingAlarmAt();
    if (pending !== null && pending <= desired) {
      // Keep an earlier pending alarm instead of pushing the tick loop back,
      // and keep the in-memory tick clock aligned with the alarm that runs.
      this.nextTickAt = ticking ? pending : 0;
      return;
    }
    const floor = Math.max(Date.now(), this.alarmRunningAt ?? 0);
    let target = desired;
    if (target <= floor) target = floor + (ticking ? TICK_INTERVAL_MS : 25);
    await this.state.storage.setAlarm(target);
    this.nextTickAt = ticking ? target : 0;
  }

  private async clearRoom(): Promise<void> {
    await this.state.storage.delete('room');
    await this.state.storage.deleteAlarm();
    const code = this.room.code;
    this.room = freshRoom(code);
    this.nextTickAt = 0;
  }
}
