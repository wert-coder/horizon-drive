/**
 * Live multiplayer race client (W21).
 *
 * Wraps `RoomClient` (WebSocket transport + reconnect) and owns the glue
 * between the wire and the game loop:
 *  - lobby view model (roster/config/phase/countdown)
 *  - 20 Hz `input` + `state` streaming with a monotonic `seq`
 *  - snapshot ring buffer + interpolation (~110 ms) and ≤150 ms extrapolation
 *  - remote exterior-only cars with per-player vehicle/paint and wheel motion
 *  - local progress / lap timing / wrong-way via shared `race-rules`
 *  - reconciliation: echo `seq` against the predicted pose history; snap the
 *    local car toward the authoritative pose when the error exceeds ~3 m
 *
 * Steady-state `update()` is allocation-free: snapshots are copied into a
 * preallocated ring, standings reuse pooled rows, `getHudData()` returns one
 * reused object and remote cars iterate a flat list.
 */

import * as THREE from 'three';
import type {
  CarControls,
  Collider,
  LobbyPlayerView,
  LobbyView,
  RaceConnectRequest,
  RaceHudData,
  RaceStandingHud,
} from '../core/types';
import {
  CAR_FLAG_BOOSTING,
  CAR_FLAG_DISCONNECTED,
  CAR_FLAG_DRIFTING,
  CAR_FLAG_INVULN,
  CAR_FLAG_REVERSING,
  CAR_FLAG_WRECKED,
  DEFAULT_LAPS,
  INPUT_HZ,
  MAX_PLAYERS,
  RACE_COUNTDOWN_MS,
  defaultPaintFor,
  generateRoomCode,
  normalizeRoomCode,
  sanitizeName,
  type HitKind,
  type RacerResult,
  type RacerStatus,
  type RoomConfig,
  type RosterPlayer,
  type ServerEventType,
  type ServerMessage,
  type VehicleId,
} from '../shared/protocol';
import { RoomClient, type RoomConnectionStatus } from './room-client';
import { CIRCUIT_SECTOR_COUNT } from '../shared/circuit-path';
import { colliderPointDistance, segmentColliderDistance } from '../shared/collision';
import {
  HIGHWAY_DEFAULT_DISTANCE,
  clampHighwayDistance,
  normalizeTrackId,
  trackGridSlot,
  trackOffsetPose,
  trackPoseAt,
  type TrackId,
} from '../shared/track';
import {
  RACE_ARBITRATION,
  RACE_RULES,
  advanceRacerProgress,
  applyRacerRespawn,
  createRacerProgress,
  updateWrongWayDt,
  type RacerProgress,
} from '../shared/race-rules';
import { clampVehicleId, isVehicleId, specOf } from '../shared/vehicle-specs';
import {
  disposeCarModelInstance,
  instantiateCarModel,
  prewarmCarModel,
  type CarModel,
} from '../vehicle/car-model';

export type MultiplayerPhase = 'idle' | 'lobby' | 'countdown' | 'racing' | 'finished';

export type { RoomConnectionStatus };

export interface RaceClientCallbacks {
  onStatus?: (status: RoomConnectionStatus, error: string | null) => void;
  onLobby?: (view: LobbyView | null) => void;
  onPhase?: (phase: MultiplayerPhase) => void;
  onError?: (code: string, message: string) => void;
  /** Authoritative pose (ground-contact y): the local car should snap here. */
  onSnap?: (x: number, y: number, z: number, yaw: number) => void;
  /** W22: authoritative server race event (normalized, defensive parse). */
  onEvent?: (ev: RaceClientEvent) => void;
  /** W22: authoritative respawn / reconnect position resync (local or remote). */
  onRespawn?: (info: RaceRespawnInfo) => void;
  /** W22: final standings when the race ends or when reconnecting into results. */
  onResults?: (standings: readonly RacerResult[]) => void;
}

/* ------------------------------------------------------------------ */
/* W22 event / respawn / results view types                            */
/* ------------------------------------------------------------------ */

export type RaceRespawnKind = 'wreck' | 'resync';

/** Authoritative respawn or reconnect position resync. */
export interface RaceRespawnInfo {
  id: number;
  isLocal: boolean;
  /**
   * 'wreck': a real wreck → respawn (a local/remote wreck was seen first).
   * 'resync': reconnect position resync (no preceding wreck; no boost reset).
   */
  kind: RaceRespawnKind;
  s: number;
  lateral: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  hp: number;
  /** Seconds of invulnerability remaining at receipt (>= 0). */
  invulnSeconds: number;
  /** True only for a local real wreck respawn: restore boost to RACE_RULES.respawnBoostFraction. */
  restoreBoost: boolean;
}

export interface RaceHitEvent {
  type: 'hit';
  attacker: number;
  target: number;
  source: string;
  closingSpeed: number;
  /** HP lost by the target. */
  amount: number;
  /** Remaining HP of the target. */
  hp: number;
  /** HP lost by the attacker. */
  attackerDamage: number;
  /** Remaining HP of the attacker. */
  attackerHp: number;
  nx: number;
  nz: number;
  pointX: number;
  pointZ: number;
}

export interface RaceDamageEvent {
  type: 'damage';
  id: number;
  amount: number;
  hp: number;
  maxHp: number;
  kind: 'car' | 'wall';
  by: number | null;
  closingSpeed: number;
  x: number;
  z: number;
}

export interface RaceWreckEvent {
  type: 'wreck';
  id: number;
  name: string;
  s: number;
  lateral: number;
  /** Server epoch ms when auto-respawn fires. */
  at: number;
  hp: number;
  cause: string;
}

export interface RaceRespawnEvent {
  type: 'respawn';
  id: number;
  s: number;
  lateral: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  hp: number;
  /** Server epoch ms. */
  invulnUntil: number;
  /** Server epoch ms. */
  at: number;
}

export interface RaceLapEvent {
  type: 'lap';
  id: number;
  lap: number;
  lapTimeMs: number;
  bestLapMs: number;
  raceTimeMs: number;
}

export interface RaceFinishEvent {
  type: 'finish';
  id: number;
  name: string;
  vehicle: VehicleId;
  position: number;
  timeMs: number;
  bestLapMs: number;
  lap: number;
}

export interface RaceWrongWayEvent {
  type: 'wrongWay';
  id: number;
  wrongWay: boolean;
  s: number;
}

export interface RaceEndEvent {
  type: 'raceEnd';
  reason: string;
  standings: RacerResult[];
}

export interface RacePlayerJoinedEvent {
  type: 'playerJoined';
  id: number;
  name: string;
  vehicle: VehicleId;
  paint: number;
}

export interface RacePlayerLeftEvent {
  type: 'playerLeft';
  id: number;
  name: string;
  reason: string;
}

export type RaceClientEvent =
  | RaceHitEvent
  | RaceDamageEvent
  | RaceWreckEvent
  | RaceRespawnEvent
  | RaceLapEvent
  | RaceFinishEvent
  | RaceWrongWayEvent
  | RaceEndEvent
  | RacePlayerJoinedEvent
  | RacePlayerLeftEvent;

/** Local car sample fed into the race client every frame. */
export interface RaceLocalSample {
  /** Physics centre x/z (m). */
  x: number;
  z: number;
  /** Ground-contact elevation under the car (m; remote models sit here). */
  y: number;
  /** Heading (rad), 0 = +Z, positive turns toward +X. */
  yaw: number;
  /** World velocity (m/s). */
  vx: number;
  vz: number;
  /** Road-wheel steer angle in radians (+ = left turn; |angle| < 1). */
  steerAngle: number;
  controls: CarControls;
  boosting: boolean;
  drifting: boolean;
  hp: number;
}

export interface RaceGridPose {
  slot: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  s: number;
}

const INTERP_DELAY_MS = 110;
const EXTRAP_MAX_MS = 150;
const SEND_INTERVAL_S = 1 / INPUT_HZ;
const SNAP_DISTANCE_M = 3;
const SNAP_COOLDOWN_MS = 250;
const SNAP_RING = 32;
const HISTORY_RING = 64;
const TWO_PI = Math.PI * 2;
/** W22: bounded recent-event ring size exposed in getState().events. */
const EVENT_RING = 32;
/** Client-side debounce slightly above the server's 350 ms pair cooldown. */
const CAR_HIT_DEBOUNCE_MS = 360;
/** Client-side debounce slightly above the server's 300 ms wall cooldown. */
const WALL_HIT_DEBOUNCE_MS = 320;
/** Snapshot HP is rounded to 1 decimal; ignore smaller deltas vs exact event HP. */
const HP_ROUND_EPS = 0.06;

/** Errors that close/abort the join attempt instead of retrying. */
const TERMINAL_ERRORS = new Set([
  'room_full',
  'room_in_progress',
  'bad_version',
  'invalid_room',
  'rate_limited',
]);

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function wrapAngle(a: number): number {
  let v = (a + Math.PI) % TWO_PI;
  if (v < 0) v += TWO_PI;
  return v - Math.PI;
}

function finiteOr(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function strOr(v: unknown, fallback: string): string {
  return typeof v === 'string' ? v : fallback;
}

function friendlyError(code: string | null, fallback?: string): string {
  const serverMessage = fallback && fallback.trim() ? fallback.toUpperCase() : '';
  switch (code) {
    case 'room_full':
      return 'ROOM IS FULL';
    case 'room_in_progress':
      return 'RACE ALREADY IN PROGRESS';
    case 'invalid_room':
    case 'bad_version':
      return 'ROOM NOT FOUND OR INVALID CODE';
    case 'rate_limited':
      return 'TOO MANY ATTEMPTS — WAIT A MOMENT';
    case 'not_host':
      return serverMessage || 'ONLY THE HOST CAN START';
    case 'bad_phase':
      return serverMessage || "CAN'T DO THAT RIGHT NOW";
    case 'matchmaker_unavailable':
      return 'MULTIPLAYER UNAVAILABLE — CHECK CONNECTION';
    default:
      return serverMessage || 'MULTIPLAYER UNAVAILABLE — CHECK CONNECTION';
  }
}

interface CarSnap {
  id: number;
  seq: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  vx: number;
  vz: number;
  steer: number;
  flags: number;
  hp: number;
  lap: number;
  sector: number;
  progress: number;
}

interface SnapSlot {
  tick: number;
  serverTime: number;
  ackSeq: number;
  count: number;
  cars: CarSnap[];
}

function makeCarSnap(): CarSnap {
  return {
    id: 0,
    seq: 0,
    x: 0,
    y: 0,
    z: 0,
    yaw: 0,
    vx: 0,
    vz: 0,
    steer: 0,
    flags: 0,
    hp: 0,
    lap: 1,
    sector: 0,
    progress: 0,
  };
}

function makeSnapSlot(): SnapSlot {
  const cars: CarSnap[] = [];
  for (let i = 0; i < MAX_PLAYERS; i++) cars.push(makeCarSnap());
  return { tick: 0, serverTime: 0, ackSeq: 0, count: 0, cars };
}

interface StateEcho {
  seq: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
}

interface RemoteCar {
  id: number;
  name: string;
  vehicle: VehicleId;
  paint: number;
  model: CarModel | null;
  root: THREE.Group | null;
  steerPivots: THREE.Group[];
  requested: boolean;
  wheelSpin: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  vx: number;
  vz: number;
  steer: number;
  flags: number;
  hasPose: boolean;
  /* W22 authoritative flags/HP from snapshots + events */
  hp: number;
  maxHp: number;
  wrecked: boolean;
  invulnerable: boolean;
  disconnected: boolean;
  invulnUntil: number;
  /** Reusable moving collider exposed to the local car solver. */
  collider: Collider;
}

export class RaceClient {
  private readonly callbacks: RaceClientCallbacks;
  private readonly remoteGroup: THREE.Group;
  private room: RoomClient | null = null;
  private leaving = false;
  private worldActive = false;

  private playerId: number | null = null;
  private roomCode: string | null = null;
  private roster: RosterPlayer[] | null = null;
  private config: RoomConfig | null = null;
  private grid: number[] = [];
  private phase: MultiplayerPhase = 'idle';
  private countdownStartAt = 0;
  private raceStartedAt = 0;
  private serverOffsetMs = 0;
  private selfName = 'Racer';
  private selfVehicle: VehicleId = 'gt';
  private selfPaint = defaultPaintFor('gt');
  private localReady = false;
  private requestedHostConfig = false;
  private requestedLaps = DEFAULT_LAPS;
  private requestedTrack: TrackId = 'ring';
  private requestedDistanceM = HIGHWAY_DEFAULT_DISTANCE;
  private lastErrorCode: string | null = null;
  private lastErrorText: string | null = null;

  private localX = 0;
  private localZ = 0;

  private readonly snapSlots: SnapSlot[] = [];
  private snapHead = 0;
  private snapCount = 0;
  private lastAckSeq = 0;
  private lastTick = 0;

  private readonly history: StateEcho[] = [];
  private historyHead = 0;
  private historyCount = 0;
  private debugEchoErrorX = 0;
  private debugEchoErrorZ = 0;

  private readonly remotes = new Map<number, RemoteCar>();
  private readonly remoteList: RemoteCar[] = [];

  private progress: RacerProgress | null = null;
  private raceTime = 0;
  private localPosition = 1;
  private inputSeq = 0;
  private sendAccumulator = 0;
  private snapShakeCount = 0;
  private lastSnapAt = -Infinity;
  private lastReconciledSeq = 0;
  private reconcileDist = 0;
  private reconcileX = 0;
  private reconcileZ = 0;
  private reconcileSeq = 0;

  /* W22 authoritative local race state */
  private localMaxHp = specOf('gt').maxHp;
  private localHp = this.localMaxHp;
  private localWrecked = false;
  private localWreckedAt = 0;
  private localWreckRespawnAt = 0;
  private localWreckCause: string | null = null;
  private localFinished = false;
  private localFinishTime = 0;
  private localFinishPosition = 0;
  private localInvulnUntil = 0;
  private localInvulnFlag = false;
  private wreckHintSent = false;
  private lastLocalRespawnSig = '';
  private localProgressNeedsResync = false;
  private progressSeedPending = false;

  /* W22 results + bounded event log */
  private readonly results: RacerResult[] = [];
  private resultsActive = false;
  private resultsReason: string | null = null;
  private resultsDirty = false;
  private readonly eventRing: RaceClientEvent[] = [];
  private eventTotal = 0;
  private lastEvent: RaceClientEvent | null = null;
  private lastEvents: Partial<Record<ServerEventType, RaceClientEvent>> = {};

  /* W22 outbound hit/wreck debounce */
  private readonly carHitSentAt = new Map<number, number>();
  private lastWallHitAt = -Infinity;

  private readonly standingsPool: RaceStandingHud[] = [];
  private readonly standingsView: RaceStandingHud[] = [];
  private readonly orderCars: CarSnap[] = [];
  private readonly orderRoster: RosterPlayer[] = [];
  private standingsTick = -1;
  private standingsCount = 0;

  private readonly hud: RaceHudData;

  private readonly extrapolate = {
    x: 0,
    y: 0,
    z: 0,
    yaw: 0,
    vx: 0,
    vz: 0,
  };

  constructor(scene: THREE.Scene, callbacks: RaceClientCallbacks = {}) {
    this.callbacks = callbacks;
    for (let i = 0; i < SNAP_RING; i++) this.snapSlots.push(makeSnapSlot());
    for (let i = 0; i < HISTORY_RING; i++) {
      this.history.push({ seq: 0, x: 0, y: 0, z: 0, yaw: 0 });
    }
    for (let i = 0; i < MAX_PLAYERS; i++) {
      this.standingsPool.push({
        id: '',
        name: '',
        position: i + 1,
        lap: 1,
        gap: 0,
        isLocal: false,
        connected: true,
      });
      this.orderCars.push(makeCarSnap());
    }
    this.remoteGroup = new THREE.Group();
    this.remoteGroup.name = 'mp-remote-cars';
    this.remoteGroup.visible = false;
    this.remoteGroup.matrixAutoUpdate = false;
    scene.add(this.remoteGroup);
    this.hud = {
      mode: 'race',
      phase: 'lobby',
      lap: 1,
      totalLaps: DEFAULT_LAPS,
      position: 1,
      totalRacers: 1,
      raceTime: 0,
      lapTime: 0,
      lastLap: null,
      bestLap: null,
      countdown: 0,
      wrongWay: false,
      finished: false,
      finishTime: 0,
      abandoned: false,
      sector: 0,
      standings: this.standingsView,
      connection: 'offline',
      latencyMs: 0,
      roomCode: undefined,
      invulnSeconds: 0,
      respawning: false,
    };
  }

  /* ------------------------------------------------------------------ */
  /* Public control surface                                              */
  /* ------------------------------------------------------------------ */

  get isConnected(): boolean {
    return this.room?.connectionStatus === 'connected';
  }

  get currentPhase(): MultiplayerPhase {
    return this.phase;
  }

  get selfVehicleId(): VehicleId {
    return this.selfVehicle;
  }

  get selfPaintColor(): number {
    return this.selfPaint;
  }

  get selfDisplayName(): string {
    return this.selfName;
  }

  get currentRoomCode(): string | null {
    return this.roomCode;
  }

  get currentPlayerId(): number | null {
    return this.playerId;
  }

  get isLeaving(): boolean {
    return this.leaving;
  }

  /** Active room track (defaults to Horizon Ring before a room config arrives). */
  get currentTrack(): TrackId {
    return normalizeTrackId(this.config?.track);
  }

  /** Sprint distance in metres for Endless Highway; 0 on the Horizon Ring loop. */
  get currentDistanceM(): number {
    return this.currentTrack === 'highway'
      ? clampHighwayDistance(this.config?.distanceM ?? HIGHWAY_DEFAULT_DISTANCE)
      : 0;
  }

  get currentLaps(): number {
    return this.config?.laps ?? DEFAULT_LAPS;
  }

  setWorldActive(active: boolean): void {
    this.worldActive = active;
    const show = active && this.isWorldPhase();
    this.remoteGroup.visible = show;
    for (let i = 0; i < this.remoteList.length; i++) {
      const rc = this.remoteList[i];
      if (rc.root) rc.root.visible = show && rc.hasPose;
    }
  }

  /** Begin a quick/create/join session. Returns false on invalid join code. */
  connect(request: RaceConnectRequest): boolean {
    const mode = request.mode;
    let code: string | null = null;
    if (mode === 'join') {
      code = normalizeRoomCode(request.roomCode);
      if (!code) return false;
    } else if (mode === 'create') {
      code = generateRoomCode();
    }

    if (this.room) {
      this.leaving = true;
      const old = this.room;
      this.room = null;
      old.close();
      this.leaving = false;
    }
    this.resetState();

    const spec = specOf(clampVehicleId(request.vehicleId, 'gt'));
    this.selfVehicle = spec.id;
    this.selfPaint = spec.paints.includes(request.paint)
      ? request.paint
      : spec.defaultPaint;
    this.selfName = sanitizeName(request.name);
    this.localMaxHp = spec.maxHp;
    this.localHp = spec.maxHp;
    this.requestedHostConfig = mode !== 'join';
    this.requestedTrack = normalizeTrackId(request.track);
    const requestedLaps = Number.isFinite(request.laps) ? Math.round(request.laps as number) : DEFAULT_LAPS;
    this.requestedLaps = Math.max(2, Math.min(5, requestedLaps));
    this.requestedDistanceM = clampHighwayDistance(request.distanceM);

    this.room = new RoomClient({
      onMessage: (message) => this.handleMessage(message),
      onStatus: (status) => this.handleStatus(status),
    });
    const target = mode === 'quick' ? { quick: true as const } : { room: code as string };
    this.room.connect(target, {
      name: this.selfName,
      vehicle: this.selfVehicle,
      paint: this.selfPaint,
    });
    return true;
  }

  /** Update local lobby identity / ready state (also used for live vehicle swap + host config). */
  sendLobby(
    ready: boolean,
    vehicleId: string,
    paint: number,
    laps?: number,
    track?: TrackId,
    distanceM?: number,
  ): boolean {
    const spec = specOf(clampVehicleId(vehicleId, this.selfVehicle));
    this.selfVehicle = spec.id;
    this.selfPaint = spec.paints.includes(paint) ? paint : spec.defaultPaint;
    this.localReady = ready;
    this.localMaxHp = spec.maxHp;
    if (this.phase !== 'racing' && this.phase !== 'finished') this.localHp = spec.maxHp;
    return (
      this.room?.sendLobby(
        ready,
        this.selfVehicle,
        this.selfPaint,
        laps,
        track,
        distanceM,
      ) ?? false
    );
  }

  sendStart(laps: number, track?: TrackId, distanceM?: number): boolean {
    return this.room?.sendStart(laps, track, distanceM) ?? false;
  }

  /** Host rematch / abort: only host and in countdown/racing/results (finished). */
  sendReturnLobby(): boolean {
    if (!this.isLocalHost()) return false;
    if (this.phase !== 'countdown' && this.phase !== 'racing' && this.phase !== 'finished') return false;
    return this.room?.sendReturnLobby() ?? false;
  }

  /* ------------------------------------------------------------------ */
  /* W22 outbound race messages                                          */
  /* ------------------------------------------------------------------ */

  /**
   * Report a contact for server-side damage arbitration. Client-side gates:
   * racing phase, not wrecked/finished/invulnerable, finite inputs within the
   * server's closing-speed window, and a local debounce slightly above the
   * server cooldown (360 ms car pairs / 320 ms wall). The server derives
   * damage and normals from authoritative poses; `nx`/`nz` and `pointX/Z`
   * are only sent for wall contact-point radius validation.
   */
  sendHit(
    kind: HitKind,
    targetId: number,
    closingSpeed: number,
    nx: number,
    nz: number,
    pointX: number,
    pointZ: number,
  ): boolean {
    const room = this.room;
    if (!room) return false;
    if (this.phase !== 'racing' || this.resultsActive) return false;
    if (this.playerId === null || this.localWrecked || this.localFinished) return false;
    if (this.localHp <= 0 || this.isLocalInvulnerable()) return false;
    if (
      !Number.isFinite(targetId) ||
      !Number.isFinite(closingSpeed) ||
      !Number.isFinite(nx) ||
      !Number.isFinite(nz) ||
      !Number.isFinite(pointX) ||
      !Number.isFinite(pointZ)
    ) {
      return false;
    }
    const now = Date.now();
    if (kind === 'car') {
      if (closingSpeed < RACE_ARBITRATION.hitMinClosingSpeed || closingSpeed > RACE_ARBITRATION.hitMaxClosingSpeed) {
        return false;
      }
      const target = Math.trunc(targetId);
      if (target === this.playerId) return false;
      const last = this.carHitSentAt.get(target);
      if (last !== undefined && now - last < CAR_HIT_DEBOUNCE_MS) return false;
      const ok = room.send({
        t: 'hit',
        kind: 'car',
        target,
        closingSpeed,
        nx,
        nz,
        pointX,
        pointZ,
      });
      if (ok) this.carHitSentAt.set(target, now);
      return ok;
    }
    if (kind === 'wall') {
      if (closingSpeed < RACE_ARBITRATION.wallMinClosingSpeed || closingSpeed > RACE_ARBITRATION.wallMaxClosingSpeed) {
        return false;
      }
      if (now - this.lastWallHitAt < WALL_HIT_DEBOUNCE_MS) return false;
      const ok = room.send({
        t: 'hit',
        kind: 'wall',
        target: 0,
        closingSpeed,
        nx,
        nz,
        pointX,
        pointZ,
      });
      if (ok) this.lastWallHitAt = now;
      return ok;
    }
    return false;
  }

  /** Convenience wrapper for `sendHit('car', ...)`. */
  reportCarHit(
    targetId: number,
    closingSpeed: number,
    nx: number,
    nz: number,
    pointX: number,
    pointZ: number,
  ): boolean {
    return this.sendHit('car', targetId, closingSpeed, nx, nz, pointX, pointZ);
  }

  /** Convenience wrapper for `sendHit('wall', ...)`; `target` is sent as 0 (unused by the server). */
  reportWallHit(
    closingSpeed: number,
    nx: number,
    nz: number,
    pointX: number,
    pointZ: number,
  ): boolean {
    return this.sendHit('wall', 0, closingSpeed, nx, nz, pointX, pointZ);
  }

  /**
   * Safety-net wreck hint. Only sent when authoritative local HP has reached
   * 0 (or a local wreck hold is active) and once per wreck. The server ignores
   * it unless its own HP is already <= 0.
   */
  sendWreckHint(s: number, lateral: number): boolean {
    const room = this.room;
    if (!room) return false;
    if (this.phase !== 'racing' || this.resultsActive) return false;
    if (this.playerId === null) return false;
    if (!(this.localHp <= 0 || this.localWrecked)) return false;
    if (this.wreckHintSent) return false;
    if (!Number.isFinite(s) || !Number.isFinite(lateral)) return false;
    const ok = room.send({ t: 'wreck', s, lateral });
    if (ok) this.wreckHintSent = true;
    return ok;
  }

  /** Acknowledge a local respawn notice (also sent automatically on apply). */
  sendRespawnAck(): boolean {
    return this.room?.send({ t: 'respawnAck' }) ?? false;
  }

  /** Last normalized server event of a given type (null until seen / after reset). */
  getLastEvent(type: ServerEventType): RaceClientEvent | null {
    return this.lastEvents[type] ?? null;
  }

  /** Leave the room (or abandon a pending connection) and reset state. */
  leave(): void {
    const room = this.room;
    this.room = null;
    this.leaving = true;
    if (room) room.close();
    this.leaving = false;
    const hadPhase = this.phase !== 'idle';
    const hadSession = this.playerId !== null;
    this.resetState();
    this.callbacks.onLobby?.(null);
    if (hadPhase) this.callbacks.onPhase?.('idle');
    if (hadPhase || hadSession) this.callbacks.onStatus?.('closed', null);
  }

  hasLocalLobby(): boolean {
    return this.room !== null && this.playerId !== null && this.roster !== null;
  }

  dispose(): void {
    this.leave();
    this.remoteGroup.removeFromParent();
  }

  /**
   * Moving colliders for live remote cars (interpolated render poses).
   * Mirrors `ColliderWorld.queryNear`; appends to `out` and is allocation-free.
   * Excludes wrecked, disconnected, invulnerable and not-yet-posed remotes.
   */
  queryNear(x: number, z: number, radius: number, out: Collider[]): Collider[] {
    if (!this.worldActive || !this.isWorldPhase()) return out;
    if (!Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(radius)) return out;
    const reach = radius > 0 ? radius : 0;
    for (let i = 0; i < this.remoteList.length; i++) {
      const rc = this.remoteList[i];
      if (!this.remoteColliderActive(rc)) continue;
      const c = rc.collider;
      if (colliderPointDistance(x, z, c) <= reach && !out.includes(c)) out.push(c);
    }
    return out;
  }

  /** Swept broadphase for the local car's continuous solver (allocation-free). */
  querySwept(
    x0: number,
    z0: number,
    x1: number,
    z1: number,
    radius: number,
    out: Collider[],
  ): Collider[] {
    if (!this.worldActive || !this.isWorldPhase()) return out;
    if (
      !Number.isFinite(x0) ||
      !Number.isFinite(z0) ||
      !Number.isFinite(x1) ||
      !Number.isFinite(z1) ||
      !Number.isFinite(radius)
    ) {
      return out;
    }
    const reach = radius > 0 ? radius : 0;
    for (let i = 0; i < this.remoteList.length; i++) {
      const rc = this.remoteList[i];
      if (!this.remoteColliderActive(rc)) continue;
      const c = rc.collider;
      if (segmentColliderDistance(x0, z0, x1, z1, c) <= reach && !out.includes(c)) {
        out.push(c);
      }
    }
    return out;
  }

  private remoteColliderActive(rc: RemoteCar): boolean {
    if (!rc.hasPose || rc.wrecked || rc.disconnected || rc.invulnerable) return false;
    if (rc.invulnUntil > this.serverNow()) return false;
    return Number.isFinite(rc.x) && Number.isFinite(rc.z) && Number.isFinite(rc.yaw);
  }

  private syncRemoteCollider(rc: RemoteCar): void {
    const c = rc.collider;
    c.x = rc.x;
    c.y = rc.y;
    c.z = rc.z;
    c.yaw = rc.yaw;
    c.vx = rc.vx;
    c.vz = rc.vz;
  }

  private configureRemoteCollider(rc: RemoteCar): void {
    const spec = specOf(rc.vehicle);
    const c = rc.collider;
    c.id = `mp-remote-${rc.id}`;
    c.kind = 'traffic';
    c.height = 1.5;
    c.halfLength = spec.bodyOffset + spec.bodyRadius;
    c.halfWidth = Math.max(0.82, spec.bodyRadius);
    c.radius = Math.hypot(c.halfLength, c.halfWidth);
    c.mass = spec.mass;
  }

  /** Local grid pose, indexed by the client's compact grid order. */
  getLocalGridPose(): RaceGridPose {
    let slot = this.playerId !== null ? this.grid.indexOf(this.playerId) : -1;
    if (slot < 0) slot = 0;
    const g = trackGridSlot(this.currentTrack, this.currentDistanceM, slot);
    return { slot, x: g.x, y: g.y, z: g.z, yaw: g.yaw, s: g.s };
  }

  /** Seconds remaining on the start countdown (0 while racing). */
  getCountdownSeconds(): number {
    if (this.phase !== 'countdown') return 0;
    if (this.countdownStartAt <= 0) return RACE_COUNTDOWN_MS / 1000;
    return Math.max(0, (this.countdownStartAt - this.serverNow()) / 1000);
  }

  controlsLocked(): boolean {
    // Wreck hold and server-confirmed finish lock controls; client-side
    // progress.finished alone does not (finish stays server-authoritative).
    return this.phase !== 'racing' || this.localWrecked || this.localFinished || this.resultsActive;
  }

  isWorldPhase(): boolean {
    return this.phase === 'countdown' || this.phase === 'racing' || this.phase === 'finished';
  }

  /**
   * Live rival poses `(x, z, yaw)` packed into `out` for the minimap (circuit
   * and endless highway multiplayer). Empty unless a race world is live.
   */
  fillMapRivals(out: number[]): void {
    if (!this.worldActive || !this.isWorldPhase()) return;
    for (let i = 0; i < this.remoteList.length; i++) {
      const rc = this.remoteList[i];
      if (!rc.hasPose || rc.disconnected) continue;
      if (!Number.isFinite(rc.x) || !Number.isFinite(rc.z) || !Number.isFinite(rc.yaw)) continue;
      out.push(rc.x, rc.z, rc.yaw);
    }
  }

  /** W22: true while local wreck hold applies (server wrecked, awaiting respawn). */
  get isLocalWrecked(): boolean {
    return this.localWrecked;
  }

  /** W22: current results overlay active (race ended / reconnected into results). */
  get isResultsActive(): boolean {
    return this.resultsActive;
  }

  /** W22: authoritative local HP (allocation-free per-frame readback for main). */
  getLocalHp(): number {
    return this.localHp;
  }

  /** W22: remaining local respawn-invulnerability seconds (allocation-free). */
  getLocalInvulnSeconds(): number {
    return this.localInvulnSeconds();
  }

  private isLocalHost(): boolean {
    if (this.playerId === null || !this.roster) return false;
    for (let i = 0; i < this.roster.length; i++) {
      const p = this.roster[i];
      if (p.id === this.playerId) return p.host;
    }
    return false;
  }

  private isLocalInvulnerable(): boolean {
    if (this.localInvulnFlag) return true;
    return this.localInvulnUntil > this.serverNow();
  }

  private localInvulnSeconds(): number {
    if (this.localInvulnUntil <= 0) return 0;
    const rem = (this.localInvulnUntil - this.serverNow()) / 1000;
    return rem > 0 ? rem : 0;
  }

  /* ------------------------------------------------------------------ */
  /* Frame update                                                        */
  /* ------------------------------------------------------------------ */

  update(dt: number, sample: RaceLocalSample | null): void {
    const step = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0;
    const nowMs = this.serverNow();

    // Local prediction of GO: unlock on the synchronized start timestamp even
    // if the `go` frame is delayed by latency.
    if (this.phase === 'countdown' && this.countdownStartAt > 0 && nowMs >= this.countdownStartAt) {
      this.raceStartedAt = this.countdownStartAt;
      this.countdownStartAt = 0;
      this.phase = 'racing';
      this.callbacks.onPhase?.('racing');
      this.emitLobby();
    }

    if (sample) {
      this.localX = sample.x;
      this.localZ = sample.z;
    }

    if (!this.isWorldPhase()) {
      this.sendAccumulator = 0;
      this.raceTime = 0;
      return;
    }

    if (this.phase === 'racing') {
      this.raceTime = this.raceStartedAt > 0 ? Math.max(0, (nowMs - this.raceStartedAt) / 1000) : 0;
    } else {
      this.raceTime = 0;
    }

    this.updateLocalProgressAndSend(step, sample);
    this.updateRemoteCars(step);
    this.reconcileLocal();
    this.updateStandings();
  }

  private updateLocalProgressAndSend(step: number, sample: RaceLocalSample | null): void {
    if (
      sample &&
      this.phase === 'racing' &&
      this.progress &&
      !this.progress.finished &&
      !this.localWrecked &&
      !this.localFinished &&
      !this.resultsActive
    ) {
      advanceRacerProgress(this.progress, sample.x, sample.z, this.raceTime);
      if (!this.progress.finished) {
        const fx = Math.sin(sample.yaw);
        const fz = Math.cos(sample.yaw);
        updateWrongWayDt(this.progress, fx, fz, step);
      } else {
        this.progress.wrongWay = false;
      }
    }

    // Stream during countdown/racing; wreck hold keeps acking seq (server
    // ignores the frozen pose), while local finish/results stop streaming.
    if (
      !sample ||
      (this.phase !== 'countdown' && this.phase !== 'racing') ||
      this.localFinished ||
      this.resultsActive
    ) {
      this.sendAccumulator = 0;
      return;
    }

    this.sendAccumulator += step;
    if (this.sendAccumulator > SEND_INTERVAL_S * 3) this.sendAccumulator = SEND_INTERVAL_S;
    let sends = 0;
    while (this.sendAccumulator >= SEND_INTERVAL_S && sends < 2) {
      this.sendAccumulator -= SEND_INTERVAL_S;
      sends++;
      this.sendInputAndState(sample);
    }
  }

  private sendInputAndState(sample: RaceLocalSample): void {
    const room = this.room;
    if (!room) return;
    const seq = this.inputSeq + 1;
    const c = sample.controls;
    const inputOk = room.send({
      t: 'input',
      seq,
      steer: clamp(finiteOr(c.steer, 0), -1, 1),
      throttle: clamp(finiteOr(c.throttle, 0), 0, 1),
      brake: clamp(finiteOr(c.brake, 0), 0, 1),
      handbrake: c.handbrake === true,
      boost: c.boost === true,
    });
    if (!inputOk) return;
    this.inputSeq = seq;
    if (this.phase !== 'racing') return;
    const yaw = wrapAngle(sample.yaw);
    const stateOk = room.send({
      t: 'state',
      seq,
      x: sample.x,
      y: sample.y,
      z: sample.z,
      yaw,
      vx: sample.vx,
      vz: sample.vz,
      // Road-wheel angle in radians (+ = left turn); worker clamps to [-1, 1].
      steer: clamp(finiteOr(sample.steerAngle, 0), -1, 1),
      flags: this.localFlags(sample),
    });
    if (stateOk) this.recordHistory(seq, sample.x, sample.y, sample.z, yaw);
  }

  private localFlags(sample: RaceLocalSample): number {
    const fwdX = Math.sin(sample.yaw);
    const fwdZ = Math.cos(sample.yaw);
    const forwardSpeed = sample.vx * fwdX + sample.vz * fwdZ;
    let flags = 0;
    if (sample.boosting) flags |= CAR_FLAG_BOOSTING;
    if (sample.drifting) flags |= CAR_FLAG_DRIFTING;
    if (forwardSpeed < -0.5) flags |= CAR_FLAG_REVERSING;
    return flags;
  }

  /* ------------------------------------------------------------------ */
  /* Snapshot ring + remote rendering                                    */
  /* ------------------------------------------------------------------ */

  private clearSnapshots(): void {
    this.snapHead = 0;
    this.snapCount = 0;
    this.lastTick = 0;
    this.lastAckSeq = 0;
    this.lastReconciledSeq = 0;
  }

  private recordHistory(seq: number, x: number, y: number, z: number, yaw: number): void {
    const e = this.history[this.historyHead];
    e.seq = seq;
    e.x = x;
    e.y = y;
    e.z = z;
    e.yaw = yaw;
    this.historyHead = (this.historyHead + 1) % HISTORY_RING;
    if (this.historyCount < HISTORY_RING) this.historyCount++;
  }

  private clearHistory(): void {
    this.historyHead = 0;
    this.historyCount = 0;
    this.lastReconciledSeq = 0;
    this.debugEchoErrorX = 0;
    this.debugEchoErrorZ = 0;
  }

  private writeSnapshot(msg: Extract<ServerMessage, { t: 'snapshot' }>): void {
    const slot = this.snapSlots[this.snapHead];
    slot.tick = msg.tick;
    slot.serverTime = msg.serverTime;
    slot.ackSeq = msg.ackSeq;
    const cars = msg.cars;
    const n = Math.min(cars.length, MAX_PLAYERS);
    for (let i = 0; i < n; i++) {
      const t = cars[i];
      const c = slot.cars[i];
      c.id = t[0] | 0;
      c.seq = t[1] | 0;
      c.x = t[2];
      c.y = t[3];
      c.z = t[4];
      c.yaw = t[5];
      c.vx = t[6];
      c.vz = t[7];
      c.steer = t[8];
      c.flags = t[9] | 0;
      c.hp = t[10];
      c.lap = t[11] | 0;
      c.sector = t[12] | 0;
      c.progress = t[13];
    }
    slot.count = n;
    this.snapHead = (this.snapHead + 1) % SNAP_RING;
    if (this.snapCount < SNAP_RING) this.snapCount++;
    this.lastTick = msg.tick;
    this.lastAckSeq = msg.ackSeq;

    const sample = msg.serverTime - Date.now();
    const diff = sample - this.serverOffsetMs;
    if (Math.abs(diff) > 500) this.serverOffsetMs = sample;
    else this.serverOffsetMs += diff * 0.05;
    this.applySnapshotCars(slot);
  }

  /**
   * W22: track authoritative HP/flags for local + remote cars from the newest
   * snapshot tuple. Wrecked/invuln/disconnect flags are authoritative; local
   * wreck hold is also entered from snapshot WRECKED / hp <= 0 as a fallback
   * when the `wreck` event was missed. Runs on message arrival only.
   */
  private applySnapshotCars(slot: SnapSlot): void {
    const cars = slot.cars;
    const n = slot.count;
    for (let i = 0; i < n; i++) {
      const c = cars[i];
      if (this.playerId !== null && c.id === this.playerId) {
        this.localInvulnFlag = (c.flags & CAR_FLAG_INVULN) !== 0;
        if (this.phase !== 'racing') continue;
        if (this.progressSeedPending && this.progress && !this.progress.finished) {
          // One-shot progress hint after a reconnect respawn/resync seed.
          this.progressSeedPending = false;
          if (Number.isFinite(c.progress) && c.progress >= 0) {
            this.progress.distance = c.progress;
            if (c.progress > 0) this.progress.started = true;
          }
          if (Number.isFinite(c.lap) && c.lap >= 1) {
            const laps = this.progress.totalLaps;
            this.progress.lap = Math.min(laps, Math.max(1, c.lap));
          }
        }
        if ((c.flags & CAR_FLAG_WRECKED) !== 0 || c.hp <= 0) {
          if (!this.localFinished) this.markLocalWrecked(0, null);
          continue;
        }
        if (this.localWrecked || this.localFinished) continue;
        if (
          Number.isFinite(c.hp) &&
          Math.abs(c.hp - this.localHp) > HP_ROUND_EPS
        ) {
          this.localHp = clamp(c.hp, 0, this.localMaxHp);
        }
        continue;
      }
      const rc = this.remotes.get(c.id);
      if (!rc) continue;
      if (Number.isFinite(c.hp)) rc.hp = Math.max(0, c.hp);
      const flags = c.flags;
      rc.flags = flags;
      rc.disconnected = (flags & CAR_FLAG_DISCONNECTED) !== 0;
      rc.wrecked = (flags & CAR_FLAG_WRECKED) !== 0 || c.hp <= 0;
      rc.invulnerable = (flags & CAR_FLAG_INVULN) !== 0;
    }
  }

  private slotAtChronological(k: number): SnapSlot {
    const idx = (this.snapHead - this.snapCount + k + SNAP_RING * 2) % SNAP_RING;
    return this.snapSlots[idx];
  }

  private newestSlot(): SnapSlot | null {
    if (this.snapCount === 0) return null;
    const idx = (this.snapHead - 1 + SNAP_RING) % SNAP_RING;
    return this.snapSlots[idx];
  }

  private findCar(slot: SnapSlot, id: number): CarSnap | null {
    const cars = slot.cars;
    for (let i = 0; i < slot.count; i++) {
      if (cars[i].id === id) return cars[i];
    }
    return null;
  }

  private updateRemoteCars(step: number): void {
    const show = this.worldActive && this.isWorldPhase();
    this.remoteGroup.visible = show;
    if (!show) return;
    for (let i = 0; i < this.remoteList.length; i++) this.ensureRemoteModel(this.remoteList[i]);

    const slot = this.newestSlot();
    if (!slot) return;

    const renderTime = this.serverNow() - INTERP_DELAY_MS;
    let s0: SnapSlot | null = null;
    let s1: SnapSlot | null = null;
    for (let k = 0; k < this.snapCount; k++) {
      const candidate = this.slotAtChronological(k);
      if (candidate.serverTime <= renderTime) s0 = candidate;
      else {
        s1 = candidate;
        break;
      }
    }
    const base = s1 ?? s0;
    if (!base) return;

    let alpha = 0;
    let extraMs = 0;
    if (s0 && s1) {
      const span = s1.serverTime - s0.serverTime;
      alpha = span > 0 ? clamp((renderTime - s0.serverTime) / span, 0, 1) : 0;
    } else if (s0 && !s1) {
      extraMs = Math.min(EXTRAP_MAX_MS, Math.max(0, renderTime - s0.serverTime));
    }

    const ex = this.extrapolate;
    for (let i = 0; i < base.count; i++) {
      const c = base.cars[i];
      if (c.id === this.playerId) continue;
      const rc = this.remotes.get(c.id);
      if (!rc) continue;
      let px = c.x;
      let py = c.y;
      let pz = c.z;
      let pyaw = c.yaw;
      let psteer = c.steer;
      let pflags = c.flags;
      let pvx = c.vx;
      let pvz = c.vz;
      if (s0 && s1) {
        const a = this.findCar(s0, c.id);
        if (a) {
          px = a.x + (c.x - a.x) * alpha;
          py = a.y + (c.y - a.y) * alpha;
          pz = a.z + (c.z - a.z) * alpha;
          pyaw = a.yaw + wrapAngle(c.yaw - a.yaw) * alpha;
          psteer = a.steer + (c.steer - a.steer) * alpha;
          pflags = c.flags;
          pvx = a.vx + (c.vx - a.vx) * alpha;
          pvz = a.vz + (c.vz - a.vz) * alpha;
        }
      } else if (s0 && !s1 && extraMs > 0) {
        const dtSec = extraMs / 1000;
        ex.x = c.x + c.vx * dtSec;
        ex.y = c.y;
        ex.z = c.z + c.vz * dtSec;
        px = ex.x;
        py = ex.y;
        pz = ex.z;
      }
      const prevX = rc.x;
      const prevZ = rc.z;
      const prevYaw = rc.yaw;
      rc.x = px;
      rc.y = py;
      rc.z = pz;
      rc.yaw = wrapAngle(pyaw);
      rc.vx = pvx;
      rc.vz = pvz;
      rc.steer = psteer;
      rc.flags = pflags;
      rc.hasPose = true;
      const col = rc.collider;
      col.prevX = prevX;
      col.prevZ = prevZ;
      col.prevYaw = prevYaw;
      this.syncRemoteCollider(rc);
      this.applyRemoteTransform(rc, step);
    }
  }

  private applyRemoteTransform(rc: RemoteCar, step: number): void {
    const model = rc.model;
    const root = rc.root;
    if (!model || !root) return;
    root.position.set(rc.x, rc.y, rc.z);
    root.rotation.set(0, rc.yaw, 0);
    root.visible = true;

    const fx = Math.sin(rc.yaw);
    const fz = Math.cos(rc.yaw);
    const forwardSpeed = rc.vx * fx + rc.vz * fz;
    const spec = specOf(rc.vehicle);
    const radius = Math.max(0.12, finiteOr(model.info?.wheelRadius, spec.wheelRadius));
    rc.wheelSpin = (rc.wheelSpin + (forwardSpeed / radius) * step) % TWO_PI;

    const wheels = model.wheels;
    for (let i = 0; i < wheels.length; i++) {
      if (wheels[i]) wheels[i].rotation.x = rc.wheelSpin;
    }
    const steer = clamp(rc.steer, -1, 1);
    for (let i = 0; i < rc.steerPivots.length; i++) {
      rc.steerPivots[i].rotation.y = steer;
    }
    model.setReverse(forwardSpeed < -0.4);
    model.setBoost((rc.flags & CAR_FLAG_BOOSTING) !== 0);
    model.setBrakes(0);
  }

  private ensureRemoteModel(rc: RemoteCar): void {
    if (rc.model) return;
    const spec = specOf(rc.vehicle);
    const model = instantiateCarModel(spec.modelUrl);
    if (!model) {
      if (!rc.requested) {
        rc.requested = true;
        void prewarmCarModel(spec.modelUrl).catch(() => undefined);
      }
      return;
    }
    // Exterior-only: never allocate/show cockpit or driver viewpoint remotely.
    model.setInteriorVisible(false);
    model.setDriverView(false);
    model.setPaint(rc.paint);
    model.setHeadlights(0.35);
    model.setBrakes(0);
    model.setReverse(false);
    model.setBoost(false);

    // Wrap the two front wheels in steer pivots at their own centres so the
    // spin group inside keeps rotating about X.
    const pivots: THREE.Group[] = [];
    model.root.updateMatrixWorld(true);
    const centre = new THREE.Vector3();
    for (let i = 0; i < 2 && i < model.wheels.length; i++) {
      const wheel = model.wheels[i];
      const parent = wheel?.parent;
      if (!wheel || !parent) continue;
      wheel.getWorldPosition(centre);
      parent.worldToLocal(centre);
      const pivot = new THREE.Group();
      pivot.name = `RemoteSteer_${i}`;
      pivot.position.copy(centre);
      parent.add(pivot);
      pivot.add(wheel);
      wheel.position.set(0, 0, 0);
      pivots.push(pivot);
    }

    rc.model = model;
    rc.root = model.root;
    rc.steerPivots = pivots;
    rc.root.visible = false;
    this.remoteGroup.add(model.root);
    if (rc.hasPose) this.applyRemoteTransform(rc, 0);
  }

  private syncRemotes(): void {
    const roster = this.roster ?? [];
    for (let i = 0; i < roster.length; i++) {
      const p = roster[i];
      if (this.playerId !== null && p.id === this.playerId) continue;
      let rc = this.remotes.get(p.id);
      if (!rc) {
        rc = {
          id: p.id,
          name: p.name,
          vehicle: p.vehicle,
          paint: p.paint,
          model: null,
          root: null,
          steerPivots: [],
          requested: false,
          wheelSpin: 0,
          x: 0,
          y: 0,
          z: 0,
          yaw: 0,
          vx: 0,
          vz: 0,
          steer: 0,
          flags: 0,
          hasPose: false,
          hp: specOf(p.vehicle).maxHp,
          maxHp: specOf(p.vehicle).maxHp,
          wrecked: false,
          invulnerable: false,
          disconnected: !p.connected,
          invulnUntil: 0,
          collider: {
            id: `mp-remote-${p.id}`,
            x: 0,
            y: 0,
            z: 0,
            radius: 2.2,
            height: 1.5,
            kind: 'traffic',
            halfLength: 2.2,
            halfWidth: 1,
            yaw: 0,
            vx: 0,
            vz: 0,
          },
        };
        this.configureRemoteCollider(rc);
        this.remotes.set(p.id, rc);
        this.remoteList.push(rc);
      } else {
        rc.name = p.name;
        rc.disconnected = !p.connected;
        if (rc.vehicle !== p.vehicle) {
          this.disposeRemoteModel(rc);
          rc.vehicle = p.vehicle;
          rc.requested = false;
          rc.hasPose = false;
          rc.wheelSpin = 0;
          rc.maxHp = specOf(p.vehicle).maxHp;
          rc.hp = rc.maxHp;
          rc.wrecked = false;
          rc.invulnerable = false;
          rc.invulnUntil = 0;
          this.configureRemoteCollider(rc);
        }
        if (rc.paint !== p.paint) {
          rc.paint = p.paint;
          rc.model?.setPaint(p.paint);
        }
      }
      this.ensureRemoteModel(rc);
    }

    for (let i = this.remoteList.length - 1; i >= 0; i--) {
      const rc = this.remoteList[i];
      let present = false;
      for (let j = 0; j < roster.length; j++) {
        if (roster[j].id === rc.id) {
          present = true;
          break;
        }
      }
      if (!present) {
        this.disposeRemoteModel(rc);
        this.remotes.delete(rc.id);
        this.remoteList.splice(i, 1);
        this.carHitSentAt.delete(rc.id);
      }
    }
  }

  private disposeRemoteModel(rc: RemoteCar): void {
    if (rc.root) rc.root.removeFromParent();
    if (rc.model) disposeCarModelInstance(rc.model);
    rc.model = null;
    rc.root = null;
    rc.steerPivots = [];
    rc.hasPose = false;
  }

  private clearRemotes(): void {
    for (let i = 0; i < this.remoteList.length; i++) this.disposeRemoteModel(this.remoteList[i]);
    this.remoteList.length = 0;
    this.remotes.clear();
  }

  /* ------------------------------------------------------------------ */
  /* Reconciliation + standings                                          */
  /* ------------------------------------------------------------------ */

  private reconcileLocal(): void {
    if (this.phase !== 'racing' || this.playerId === null || this.historyCount === 0) return;
    if (this.localWrecked || this.localFinished || this.resultsActive) return;
    const newest = this.newestSlot();
    if (!newest) return;
    const car = this.findCar(newest, this.playerId);
    if (!car || car.seq <= 0 || car.seq <= this.lastReconciledSeq) return;

    // Find the predicted pose recorded when we sent `car.seq` (or the latest
    // earlier seq still in the ring).
    let echo: StateEcho | null = null;
    for (let k = this.historyCount - 1; k >= 0; k--) {
      const idx = (this.historyHead - 1 - k + HISTORY_RING * 2) % HISTORY_RING;
      const e = this.history[idx];
      if (e.seq === car.seq) {
        echo = e;
        break;
      }
      if (e.seq < car.seq && (echo === null || e.seq > echo.seq)) echo = e;
    }
    if (!echo) return;
    this.lastReconciledSeq = car.seq;

    const errX = this.debugEchoErrorX;
    const errZ = this.debugEchoErrorZ;
    this.debugEchoErrorX = 0;
    this.debugEchoErrorZ = 0;
    const dist = Math.hypot(echo.x + errX - car.x, echo.z + errZ - car.z);
    this.reconcileDist = dist;
    this.reconcileX = car.x;
    this.reconcileZ = car.z;
    this.reconcileSeq = car.seq;
    const now = Date.now();
    if (dist > SNAP_DISTANCE_M && now - this.lastSnapAt >= SNAP_COOLDOWN_MS) {
      this.lastSnapAt = now;
      this.snapShakeCount++;
      this.callbacks.onSnap?.(car.x, car.y, car.z, car.yaw);
    }
  }

  private localProgressAtGrid(): RacerProgress {
    const pose = this.getLocalGridPose();
    return createRacerProgress(
      pose.s,
      this.currentLaps,
      String(this.playerId ?? 0),
      this.localName(),
      this.currentTrack,
      this.currentDistanceM,
    );
  }

  private localName(): string {
    const roster = this.roster;
    if (roster && this.playerId !== null) {
      for (let i = 0; i < roster.length; i++) {
        if (roster[i].id === this.playerId) return roster[i].name;
      }
    }
    return this.selfName;
  }

  private ensureLocalProgress(): void {
    if (!this.progress) this.progress = this.localProgressAtGrid();
  }

  private updateStandings(): void {
    const roster = this.roster;
    const count = roster ? roster.length : 0;
    const view = this.standingsView;

    if (this.phase === 'countdown' || this.phase === 'lobby') {
      if (this.standingsTick === -2) return;
      this.standingsTick = -2;
      const order = this.orderRoster;
      order.length = 0;
      const grid = this.grid;
      for (let i = 0; i < grid.length; i++) {
        const p = findRoster(roster, grid[i]);
        if (p) order.push(p);
      }
      for (let i = 0; i < count; i++) {
        const p = roster![i];
        if (!order.includes(p)) order.push(p);
      }
      const n = Math.min(order.length, MAX_PLAYERS);
      for (let i = 0; i < n; i++) {
        const p = order[i];
        const row = this.standingsPool[i];
        row.id = String(p.id);
        row.name = p.name;
        row.position = i + 1;
        row.lap = 1;
        row.gap = 0;
        row.isLocal = p.id === this.playerId;
        row.connected = p.connected;
        row.finished = false;
        row.finishTime = undefined;
        row.bestLap = null;
        row.vehicleId = p.vehicle;
        view[i] = row;
      }
      view.length = n;
      this.localPosition = 1;
      for (let i = 0; i < n; i++) {
        if (order[i].id === this.playerId) {
          this.localPosition = i + 1;
          break;
        }
      }
      this.standingsCount = n;
      return;
    }

    if (this.resultsActive) {
      // Final results overlay data: reuse pooled rows, ordered by server position.
      const n = Math.min(this.results.length, MAX_PLAYERS);
      const laps = this.config?.laps ?? DEFAULT_LAPS;
      let localPos = this.localPosition;
      for (let i = 0; i < n; i++) {
        const r = this.results[i];
        const row = this.standingsPool[i];
        row.id = String(r.id);
        row.name = r.name;
        row.position = r.position;
        row.lap = laps;
        row.gap = 0;
        row.isLocal = r.id === this.playerId;
        row.connected = r.status !== 'abandoned';
        row.finished = r.status === 'finished';
        row.finishTime = r.status === 'finished' && r.timeMs > 0 ? r.timeMs / 1000 : undefined;
        row.bestLap = r.bestLapMs > 0 ? r.bestLapMs / 1000 : null;
        row.vehicleId = r.vehicle;
        view[i] = row;
        if (row.isLocal) localPos = r.position;
      }
      view.length = n;
      this.standingsCount = n;
      this.localPosition = Math.max(1, localPos);
      return;
    }

    const newest = this.newestSlot();
    if (!newest || newest.count === 0) {
      if (this.standingsCount !== 0) {
        view.length = 0;
        this.standingsCount = 0;
      }
      return;
    }
    if (this.standingsTick === this.lastTick) return;
    this.standingsTick = this.lastTick;

    // Insertion sort snapshot cars by progress (leader first), then id.
    const order = this.orderCars;
    const cars = newest.cars;
    const nCars = Math.min(newest.count, MAX_PLAYERS);
    for (let i = 0; i < nCars; i++) {
      const c = cars[i];
      let j = i - 1;
      while (
        j >= 0 &&
        (order[j].progress < c.progress || (order[j].progress === c.progress && order[j].id > c.id))
      ) {
        order[j + 1] = order[j];
        j--;
      }
      order[j + 1] = c;
    }
    const leaderProgress = order[0].progress;
    for (let i = 0; i < nCars; i++) {
      const c = order[i];
      const p = findRoster(roster, c.id);
      const row = this.standingsPool[i];
      row.id = String(c.id);
      row.name = p ? p.name : `RACER ${c.id}`;
      row.position = i + 1;
      row.lap = Math.max(1, c.lap);
      row.gap = Math.max(0, leaderProgress - c.progress);
      row.isLocal = c.id === this.playerId;
      row.connected = (c.flags & CAR_FLAG_DISCONNECTED) === 0;
      row.finished = p ? p.status === 'finished' : false;
      row.finishTime = undefined;
      row.bestLap = null;
      row.vehicleId = p ? p.vehicle : undefined;
      view[i] = row;
      if (row.isLocal) this.localPosition = i + 1;
    }
    view.length = nCars;
    this.standingsCount = nCars;
  }

  /* ------------------------------------------------------------------ */
  /* Server messages                                                     */
  /* ------------------------------------------------------------------ */

  private handleMessage(msg: ServerMessage): void {
    switch (msg.t) {
      case 'welcome':
        this.handleWelcome(msg);
        break;
      case 'lobby':
        this.handleLobby(msg.roster, msg.config);
        break;
      case 'countdown':
        this.handleCountdown(msg.startAt);
        break;
      case 'go':
        this.handleGo(msg.startAt);
        break;
      case 'snapshot':
        this.writeSnapshot(msg);
        break;
      case 'event':
        this.handleEventMessage(msg);
        break;
      case 'respawn':
        this.handleRespawnMessage(msg);
        break;
      case 'results':
        this.handleResultsMessage(msg.standings);
        break;
      case 'error':
        this.handleError(msg.code, msg.message);
        break;
      case 'pong':
        if (typeof msg.serverTime === 'number') {
          const sample = msg.serverTime - Date.now();
          if (Math.abs(sample - this.serverOffsetMs) > 400) this.serverOffsetMs = sample;
        }
        break;
      default:
        break;
    }
  }

  private handleError(code: string, message: string): void {
    this.lastErrorCode = code;
    this.lastErrorText = friendlyError(code, message);
    this.callbacks.onError?.(code, this.lastErrorText);
    if (TERMINAL_ERRORS.has(code) && this.room) {
      // Stop the pre-welcome retry loop immediately; close() reports 'closed'.
      this.room.close();
    }
  }

  private handleWelcome(msg: Extract<ServerMessage, { t: 'welcome' }>): void {
    const fresh = this.phase === 'idle' || this.playerId === null;
    this.playerId = msg.playerId;
    this.roomCode = msg.room;
    this.roster = msg.roster;
    this.config = msg.config;
    this.grid = msg.grid.slice();
    this.serverOffsetMs = msg.serverTime - Date.now();
    this.lastErrorCode = null;
    this.lastErrorText = null;

    if (fresh) {
      this.progress = null;
      this.raceTime = 0;
      this.countdownStartAt = 0;
      this.raceStartedAt = 0;
      this.inputSeq = 0;
      this.sendAccumulator = 0;
      this.snapShakeCount = 0;
      this.reconcileDist = 0;
      this.reconcileSeq = 0;
      this.lastSnapAt = -Infinity;
      this.clearSnapshots();
      this.clearHistory();
      this.clearRemotes();
      this.resetRaceState();
      this.standingsTick = -1;
      this.standingsView.length = 0;
      this.standingsCount = 0;
      this.syncLocalFromRoster();
      const derived = this.derivePhase();
      this.phase = derived;
      if (this.phase === 'racing' || this.phase === 'finished') {
        this.raceStartedAt = this.serverNow();
        this.ensureLocalProgress();
        this.localProgressNeedsResync = true;
      }
      // Host creating / quick-matching a room: seed the room with the chosen
      // track, distance and lap count instead of the server defaults.
      if (this.requestedHostConfig && this.isLocalHost() && this.phase === 'lobby') {
        const track = this.requestedTrack;
        const laps = track === 'highway' ? 1 : this.requestedLaps;
        const distanceM = track === 'highway' ? this.requestedDistanceM : 0;
        this.config = { laps, track, distanceM };
        this.requestedHostConfig = false;
        void this.room?.sendLobby(
          false,
          this.selfVehicle,
          this.selfPaint,
          laps,
          track,
          track === 'highway' ? distanceM : HIGHWAY_DEFAULT_DISTANCE,
        );
      }
      this.callbacks.onPhase?.(this.phase);
    } else {
      // Reconnect inside the room: keep prediction/progress; settle phase.
      // A new socket may receive the identical pending respawn notice again,
      // so allow it to re-apply once on this connection.
      this.lastLocalRespawnSig = '';
      // In results the server resends `results` after `welcome`; re-emit
      // onResults for listeners even if the standings are unchanged.
      if (this.resultsActive) this.resultsDirty = true;
      this.syncLocalFromRoster();
      const derived = this.derivePhase();
      if (derived !== this.phase) {
        if (derived === 'lobby') this.transitionToLobby();
        else this.transitionToWorld(derived);
      }
    }
    this.syncRemotes();
    this.emitLobby();
    void this.room?.sendPing();
  }

  private handleLobby(roster: RosterPlayer[], config: RoomConfig): void {
    this.roster = roster;
    this.config = config;
    this.grid = roster.map((p) => p.id);
    this.syncRemotes();
    this.syncLocalFromRoster();
    const derived = this.derivePhase();
    if (derived !== this.phase) {
      if (derived === 'lobby') {
        this.transitionToLobby();
      } else if (derived === 'racing' || derived === 'finished') {
        this.transitionToWorld(derived);
      } else if (derived === 'countdown' && this.phase === 'lobby') {
        this.phase = 'countdown';
        this.callbacks.onPhase?.('countdown');
      }
    }
    this.emitLobby();
  }

  private handleCountdown(startAt: number): void {
    const nextStart = startAt > 0 ? startAt : this.serverNow() + RACE_COUNTDOWN_MS;
    const fresh = this.phase !== 'countdown' || Math.abs(this.countdownStartAt - nextStart) > 1;
    this.countdownStartAt = nextStart;
    this.raceStartedAt = 0;
    if (fresh) {
      this.progress = this.localProgressAtGrid();
      this.raceTime = 0;
      this.localPosition = this.getLocalGridPose().slot + 1;
      this.inputSeq = 0;
      this.lastAckSeq = 0;
      this.sendAccumulator = 0;
      this.snapShakeCount = 0;
      this.reconcileDist = 0;
      this.reconcileSeq = 0;
      this.lastSnapAt = -Infinity;
      this.standingsTick = -1;
      this.clearSnapshots();
      this.clearHistory();
      this.resetRaceState();
      for (let i = 0; i < this.remoteList.length; i++) this.remoteList[i].hasPose = false;
    }
    if (this.phase !== 'countdown') {
      this.phase = 'countdown';
      this.callbacks.onPhase?.('countdown');
    }
    this.emitLobby();
  }

  private handleGo(startAt: number): void {
    const startedAt = startAt > 0 ? startAt : this.serverNow();
    this.raceStartedAt = startedAt;
    this.countdownStartAt = 0;
    if (this.phase !== 'racing') {
      if (this.phase !== 'countdown') {
        this.clearSnapshots();
        this.clearHistory();
      }
      this.ensureLocalProgress();
      this.phase = 'racing';
      this.callbacks.onPhase?.('racing');
    }
    this.emitLobby();
  }

  /** Move to lobby state (room returned to lobby, or reconnect into lobby). */
  private transitionToLobby(): void {
    const was = this.phase;
    this.phase = 'lobby';
    this.progress = null;
    this.raceTime = 0;
    this.countdownStartAt = 0;
    this.raceStartedAt = 0;
    this.standingsTick = -1;
    this.clearSnapshots();
    this.clearHistory();
    this.resetRaceState();
    for (let i = 0; i < this.remoteList.length; i++) this.remoteList[i].hasPose = false;
    if (was !== 'lobby') this.callbacks.onPhase?.('lobby');
  }

  /** Enter a countdown/racing/finished world phase from roster status. */
  private transitionToWorld(next: 'countdown' | 'racing' | 'finished'): void {
    const was = this.phase;
    if (next === 'countdown') {
      this.phase = 'countdown';
      this.callbacks.onPhase?.('countdown');
      return;
    }
    if (was === 'countdown' && this.countdownStartAt > 0) {
      this.raceStartedAt = this.countdownStartAt;
    } else if (this.raceStartedAt <= 0 || was === 'lobby' || was === 'idle') {
      this.raceStartedAt = this.serverNow();
    }
    this.countdownStartAt = 0;
    this.raceTime = 0;
    this.ensureLocalProgress();
    this.phase = next;
    this.callbacks.onPhase?.(next);
  }

  private derivePhase(): 'lobby' | 'countdown' | 'racing' | 'finished' {
    const roster = this.roster;
    if (!roster || roster.length === 0) return 'lobby';
    let racing = false;
    let countdown = false;
    let finished = false;
    for (let i = 0; i < roster.length; i++) {
      const s = roster[i].status;
      if (s === 'racing') racing = true;
      else if (s === 'countdown') countdown = true;
      else if (s === 'finished' || s === 'abandoned') finished = true;
    }
    if (racing) return 'racing';
    if (countdown) return 'countdown';
    if (finished) return 'finished';
    return 'lobby';
  }

  private handleStatus(status: RoomConnectionStatus): void {
    if (this.leaving) return;
    if (status === 'closed' || status === 'error') {
      const err = this.failureMessage();
      const room = this.room;
      const hadSession = this.playerId !== null || this.phase !== 'idle';
      if (room && this.room === room) this.room = null;
      const hadPhase = this.phase !== 'idle';
      this.resetState();
      if (hadPhase) this.callbacks.onPhase?.('idle');
      if (hadSession) this.callbacks.onLobby?.(null);
      this.callbacks.onStatus?.(status, err);
      return;
    }
    this.callbacks.onStatus?.(status, null);
  }

  private failureMessage(): string {
    if (this.lastErrorCode) return friendlyError(this.lastErrorCode, this.lastErrorText ?? undefined);
    if (this.lastErrorText) return this.lastErrorText;
    return friendlyError(null);
  }

  /** Reset session fields without emitting callbacks. */
  private resetState(): void {
    this.phase = 'idle';
    this.playerId = null;
    this.roomCode = null;
    this.roster = null;
    this.config = null;
    this.grid = [];
    this.countdownStartAt = 0;
    this.raceStartedAt = 0;
    this.serverOffsetMs = 0;
    this.localReady = false;
    this.requestedHostConfig = false;
    this.requestedLaps = DEFAULT_LAPS;
    this.requestedTrack = 'ring';
    this.requestedDistanceM = HIGHWAY_DEFAULT_DISTANCE;
    this.lastErrorCode = null;
    this.lastErrorText = null;
    this.progress = null;
    this.raceTime = 0;
    this.localPosition = 1;
    this.inputSeq = 0;
    this.sendAccumulator = 0;
    this.snapShakeCount = 0;
    this.lastSnapAt = -Infinity;
    this.reconcileDist = 0;
    this.reconcileX = 0;
    this.reconcileZ = 0;
    this.reconcileSeq = 0;
    this.localX = 0;
    this.localZ = 0;
    this.standingsTick = -1;
    this.standingsView.length = 0;
    this.standingsCount = 0;
    this.clearSnapshots();
    this.clearHistory();
    this.clearRemotes();
    this.resetRaceState();
    this.remoteGroup.visible = false;
  }

  /* ------------------------------------------------------------------ */
  /* W22 race state: wreck/respawn/finish/results/events                 */
  /* ------------------------------------------------------------------ */

  /** Clear local/remote W22 race overrides + results + event ring for a new race. */
  private resetRaceState(): void {
    const spec = specOf(this.selfVehicle);
    this.localMaxHp = spec.maxHp;
    this.localHp = spec.maxHp;
    this.localWrecked = false;
    this.localWreckedAt = 0;
    this.localWreckRespawnAt = 0;
    this.localWreckCause = null;
    this.localFinished = false;
    this.localFinishTime = 0;
    this.localFinishPosition = 0;
    this.localInvulnUntil = 0;
    this.localInvulnFlag = false;
    this.wreckHintSent = false;
    this.lastLocalRespawnSig = '';
    this.localProgressNeedsResync = false;
    this.progressSeedPending = false;
    this.results.length = 0;
    this.resultsActive = false;
    this.resultsReason = null;
    this.resultsDirty = false;
    this.eventRing.length = 0;
    this.eventTotal = 0;
    this.lastEvent = null;
    this.lastEvents = {};
    this.carHitSentAt.clear();
    this.lastWallHitAt = -Infinity;
    for (let i = 0; i < this.remoteList.length; i++) {
      const rc = this.remoteList[i];
      const maxHp = specOf(rc.vehicle).maxHp;
      rc.maxHp = maxHp;
      rc.hp = maxHp;
      rc.wrecked = false;
      rc.invulnerable = false;
      rc.disconnected = false;
      rc.invulnUntil = 0;
    }
  }

  /** Mark the local racer finished from an authoritative source (roster/results). */
  private syncLocalFromRoster(): void {
    if (this.playerId === null) return;
    const p = findRoster(this.roster, this.playerId);
    if (!p) return;
    if (p.status === 'finished') {
      this.localFinished = true;
      this.localWrecked = false;
      this.localWreckedAt = 0;
      this.localWreckRespawnAt = 0;
      this.localWreckCause = null;
      this.localInvulnUntil = 0;
      this.localInvulnFlag = false;
      if (this.progress && !this.progress.finished) {
        this.progress.finished = true;
        if (this.localFinishTime > 0) this.progress.finishTime = this.localFinishTime;
        this.progress.wrongWay = false;
      }
    }
  }

  private localStatusValue(): RacerStatus {
    if (this.localFinished) return 'finished';
    if (this.resultsActive && this.playerId !== null) {
      for (let i = 0; i < this.results.length; i++) {
        const r = this.results[i];
        if (r.id === this.playerId) {
          if (r.status === 'finished') return 'finished';
          if (r.status === 'abandoned') return 'abandoned';
          break;
        }
      }
    }
    if (this.playerId !== null) {
      const p = findRoster(this.roster, this.playerId);
      if (p) return p.status;
    }
    if (this.phase === 'countdown') return 'countdown';
    if (this.phase === 'racing') return 'racing';
    return 'lobby';
  }

  /**
   * Enter/maintain the local wreck hold. `atServerMs` is the server epoch ms
   * when auto-respawn fires (0 = derive now + RACE_RULES.wreckBeatSeconds).
   */
  private markLocalWrecked(atServerMs: number, cause: string | null): void {
    const now = this.serverNow();
    const was = this.localWrecked;
    this.localWrecked = true;
    this.localHp = 0;
    this.localInvulnUntil = 0;
    this.localInvulnFlag = false;
    if (atServerMs > 0) {
      // `event wreck.at` is the server-time auto-respawn instant; derive the
      // approximate wreck instant from the fixed beat duration.
      const beatMs = Math.round(RACE_RULES.wreckBeatSeconds * 1000);
      this.localWreckedAt = Math.max(0, Math.min(now, atServerMs - beatMs));
      this.localWreckRespawnAt = atServerMs;
    } else if (!was) {
      this.localWreckedAt = now;
      this.localWreckRespawnAt = now + Math.round(RACE_RULES.wreckBeatSeconds * 1000);
    }
    if (cause !== null) this.localWreckCause = cause;
    // A wreck before the server accepted a finish invalidates the predicted finish.
    if (this.progress && !this.localFinished) {
      this.progress.finished = false;
      this.progress.finishTime = 0;
      this.progress.wrongWay = false;
      this.progress.wrongWayTimer = 0;
    }
  }

  /** Parse a loose server event payload into a normalized event (null = ignore). */
  private normalizeEvent(msg: Extract<ServerMessage, { t: 'event' }>): RaceClientEvent | null {
    const m = msg as Record<string, unknown>;
    switch (msg.type) {
      case 'hit':
        return {
          type: 'hit',
          attacker: Math.trunc(finiteOr(m.attacker, 0)),
          target: Math.trunc(finiteOr(m.target, 0)),
          source: strOr(m.source, 'report'),
          closingSpeed: finiteOr(m.closingSpeed, 0),
          amount: finiteOr(m.amount, 0),
          hp: finiteOr(m.hp, finiteOr(m.targetHp, 0)),
          attackerDamage: finiteOr(m.attackerDamage, 0),
          attackerHp: finiteOr(m.attackerHp, 0),
          nx: finiteOr(m.nx, 0),
          nz: finiteOr(m.nz, 0),
          pointX: finiteOr(m.pointX, 0),
          pointZ: finiteOr(m.pointZ, 0),
        };
      case 'damage':
        return {
          type: 'damage',
          id: Math.trunc(finiteOr(m.id, 0)),
          amount: finiteOr(m.amount, 0),
          hp: finiteOr(m.hp, 0),
          maxHp: finiteOr(m.maxHp, 0),
          kind: m.kind === 'wall' ? 'wall' : 'car',
          by: typeof m.by === 'number' && Number.isFinite(m.by) ? Math.trunc(m.by) : null,
          closingSpeed: finiteOr(m.closingSpeed, 0),
          x: finiteOr(m.x, 0),
          z: finiteOr(m.z, 0),
        };
      case 'wreck':
        return {
          type: 'wreck',
          id: Math.trunc(finiteOr(m.id, 0)),
          name: strOr(m.name, ''),
          s: finiteOr(m.s, 0),
          lateral: finiteOr(m.lateral, 0),
          at: finiteOr(m.at, 0),
          hp: finiteOr(m.hp, 0),
          cause: strOr(m.cause, 'car'),
        };
      case 'respawn':
        return {
          type: 'respawn',
          id: Math.trunc(finiteOr(m.id, 0)),
          s: finiteOr(m.s, 0),
          lateral: finiteOr(m.lateral, 0),
          x: finiteOr(m.x, 0),
          y: finiteOr(m.y, 0),
          z: finiteOr(m.z, 0),
          yaw: finiteOr(m.yaw, 0),
          hp: finiteOr(m.hp, 0),
          invulnUntil: finiteOr(m.invulnUntil, 0),
          at: finiteOr(m.at, 0),
        };
      case 'lap':
        return {
          type: 'lap',
          id: Math.trunc(finiteOr(m.id, 0)),
          lap: Math.trunc(finiteOr(m.lap, 1)),
          lapTimeMs: finiteOr(m.lapTimeMs, 0),
          bestLapMs: finiteOr(m.bestLapMs, 0),
          raceTimeMs: finiteOr(m.raceTimeMs, 0),
        };
      case 'finish': {
        const vehicle = isVehicleId(m.vehicle) ? m.vehicle : 'gt';
        return {
          type: 'finish',
          id: Math.trunc(finiteOr(m.id, 0)),
          name: strOr(m.name, ''),
          vehicle,
          position: Math.trunc(finiteOr(m.position, 1)),
          timeMs: finiteOr(m.timeMs, 0),
          bestLapMs: finiteOr(m.bestLapMs, 0),
          lap: Math.trunc(finiteOr(m.lap, 1)),
        };
      }
      case 'wrongWay':
        return {
          type: 'wrongWay',
          id: Math.trunc(finiteOr(m.id, 0)),
          wrongWay: m.wrongWay === true,
          s: finiteOr(m.s, 0),
        };
      case 'raceEnd':
        return {
          type: 'raceEnd',
          reason: strOr(m.reason, ''),
          standings: normalizeStandings(m.standings),
        };
      case 'playerJoined': {
        const vehicle = isVehicleId(m.vehicle) ? m.vehicle : 'gt';
        return {
          type: 'playerJoined',
          id: Math.trunc(finiteOr(m.id, 0)),
          name: strOr(m.name, ''),
          vehicle,
          paint: Math.trunc(finiteOr(m.paint, 0)),
        };
      }
      case 'playerLeft':
        return {
          type: 'playerLeft',
          id: Math.trunc(finiteOr(m.id, 0)),
          name: strOr(m.name, ''),
          reason: strOr(m.reason, 'left'),
        };
      default:
        return null;
    }
  }

  private handleEventMessage(msg: Extract<ServerMessage, { t: 'event' }>): void {
    const ev = this.normalizeEvent(msg);
    if (!ev) return;
    this.eventRing.push(ev);
    if (this.eventRing.length > EVENT_RING) this.eventRing.shift();
    this.eventTotal++;
    this.lastEvent = ev;
    this.lastEvents[ev.type] = ev;

    switch (ev.type) {
      case 'damage':
        this.applyDamageEvent(ev);
        break;
      case 'wreck':
        this.applyWreckEvent(ev);
        break;
      case 'respawn':
        this.applyRespawnEvent(ev);
        break;
      case 'finish':
        this.applyFinishEvent(ev);
        break;
      case 'raceEnd':
        this.applyResultsData(ev.standings, ev.reason);
        this.callbacks.onEvent?.(ev);
        this.finalizeResults();
        return;
      case 'playerLeft':
        this.removeRemoteById(ev.id);
        break;
      default:
        break;
    }
    this.callbacks.onEvent?.(ev);
  }

  /** Drop a remote seat immediately (left / expired); roster sync also does this. */
  private removeRemoteById(id: number): void {
    const rc = this.remotes.get(id);
    if (!rc) return;
    this.remotes.delete(id);
    const i = this.remoteList.indexOf(rc);
    if (i >= 0) this.remoteList.splice(i, 1);
    this.disposeRemoteModel(rc);
    this.carHitSentAt.delete(id);
  }

  private applyDamageEvent(ev: RaceDamageEvent): void {
    if (this.playerId !== null && ev.id === this.playerId) {
      if (this.localFinished || this.resultsActive) return;
      if (ev.maxHp > 0) this.localMaxHp = ev.maxHp;
      this.localHp = clamp(ev.hp, 0, this.localMaxHp);
      if (this.localHp <= 0 || this.localWrecked) this.markLocalWrecked(0, null);
      return;
    }
    const rc = this.remotes.get(ev.id);
    if (!rc) return;
    if (ev.maxHp > 0) rc.maxHp = ev.maxHp;
    rc.hp = clamp(ev.hp, 0, rc.maxHp);
    if (rc.hp <= 0) rc.wrecked = true;
  }

  private applyWreckEvent(ev: RaceWreckEvent): void {
    if (this.playerId !== null && ev.id === this.playerId) {
      // A finished / results racer cannot be wrecked by a late/replayed event.
      if (this.localFinished || this.resultsActive) return;
      this.markLocalWrecked(ev.at, ev.cause);
      if (this.progress) this.progress.wrongWay = false;
      // A reloaded client reconnecting mid-wreck has no local pose at the
      // wreck site yet; place it from the event's s/lateral for the beat.
      if (this.localProgressNeedsResync) {
        const pose = trackOffsetPose(this.currentTrack, this.currentDistanceM, ev.s, ev.lateral);
        this.callbacks.onSnap?.(pose.x, pose.y, pose.z, pose.yaw);
      }
      return;
    }
    const rc = this.remotes.get(ev.id);
    if (!rc) return;
    rc.wrecked = true;
    rc.hp = 0;
    rc.invulnerable = false;
    rc.invulnUntil = 0;
  }

  /** `event respawn` mirrors the `respawn` message; only sync flags/HP (no duplicate onRespawn). */
  private applyRespawnEvent(ev: RaceRespawnEvent): void {
    const now = this.serverNow();
    if (this.playerId !== null && ev.id === this.playerId) {
      if (ev.invulnUntil > this.localInvulnUntil) this.localInvulnUntil = ev.invulnUntil;
      if (ev.invulnUntil > now) this.localInvulnFlag = true;
      return;
    }
    const rc = this.remotes.get(ev.id);
    if (!rc) return;
    rc.wrecked = false;
    rc.hp = clamp(ev.hp, 0, rc.maxHp);
    rc.invulnUntil = ev.invulnUntil;
    rc.invulnerable = ev.invulnUntil > now;
  }

  private applyFinishEvent(ev: RaceFinishEvent): void {
    if (this.playerId === null || ev.id !== this.playerId) return;
    this.localFinished = true;
    if (ev.position >= 1) this.localFinishPosition = ev.position;
    if (ev.timeMs >= 0) this.localFinishTime = ev.timeMs / 1000;
    this.localWrecked = false;
    this.localWreckedAt = 0;
    this.localWreckRespawnAt = 0;
    this.localWreckCause = null;
    this.localInvulnUntil = 0;
    this.localInvulnFlag = false;
    if (this.progress) {
      this.progress.finished = true;
      this.progress.finishTime = this.localFinishTime;
      this.progress.wrongWay = false;
    }
  }

  /**
   * Authoritative respawn / reconnect resync. Local: snap pose via onSnap,
   * zero prediction history, set HP/invuln, clear wreck hold, call onRespawn
   * (kind 'wreck' if a local wreck preceded it, else 'resync'), then ack.
   */
  private handleRespawnMessage(msg: Extract<ServerMessage, { t: 'respawn' }>): void {
    const id = Math.trunc(finiteOr(msg.id, -1));
    const s = finiteOr(msg.s, 0);
    const lateral = finiteOr(msg.lateral, 0);
    const x = finiteOr(msg.x, 0);
    const y = finiteOr(msg.y, 0);
    const z = finiteOr(msg.z, 0);
    const yaw = wrapAngle(finiteOr(msg.yaw, 0));
    const hp = Math.max(0, finiteOr(msg.hp, 0));
    const invulnUntil = finiteOr(msg.invulnUntil, 0);
    const isLocal = this.playerId !== null && id === this.playerId;

    if (isLocal) {
      const sig = `${id}|${x}|${y}|${z}|${yaw}|${hp}|${invulnUntil}`;
      // Retransmitted notices (sent until respawnAck is processed) are idempotent:
      // only re-acknowledge; never re-snap or clobber newer wreck state.
      if (sig === this.lastLocalRespawnSig) {
        this.sendRespawnAck();
        return;
      }
      const wasWrecked = this.localWrecked;
      const kind: RaceRespawnKind = wasWrecked ? 'wreck' : 'resync';
      this.lastLocalRespawnSig = sig;
      this.localWrecked = false;
      this.localWreckedAt = 0;
      this.localWreckRespawnAt = 0;
      this.localWreckCause = null;
      this.wreckHintSent = false;
      this.localHp = clamp(hp, 0, this.localMaxHp);
      this.localInvulnUntil = invulnUntil;
      this.localInvulnFlag = invulnUntil > this.serverNow();
      this.localX = x;
      this.localZ = z;
      // Drop stale echoes/history so old prediction cannot yank the car back.
      this.clearHistory();
      this.lastReconciledSeq = 0;
      this.sendAccumulator = 0;
      if (this.phase === 'racing' && this.progress && !this.localFinished) {
        if (this.localProgressNeedsResync) {
          this.seedLocalProgress(s);
        } else {
          // A reconnect resync moves progress to the authoritative `s` but
          // must not count as a fresh wreck respawn. A real wreck respawn
          // increments `respawnCount` via the shared helper.
          const respawnCount = this.progress.respawnCount;
          applyRacerRespawn(this.progress, s, this.raceTime);
          if (!wasWrecked) this.progress.respawnCount = respawnCount;
          if (this.progress.finished) {
            this.progress.finished = false;
            this.progress.finishTime = 0;
          }
        }
      }
      this.localProgressNeedsResync = false;
      this.callbacks.onSnap?.(x, y, z, yaw);
      this.callbacks.onRespawn?.({
        id,
        isLocal: true,
        kind,
        s,
        lateral,
        x,
        y,
        z,
        yaw,
        hp: this.localHp,
        invulnSeconds: this.localInvulnSeconds(),
        restoreBoost: wasWrecked && !this.localFinished && !this.resultsActive,
      });
      this.sendRespawnAck();
      return;
    }

    const rc = this.remotes.get(id);
    if (!rc) return;
    const wasWrecked = rc.wrecked;
    rc.wrecked = false;
    rc.hp = clamp(hp, 0, rc.maxHp);
    rc.invulnUntil = invulnUntil;
    rc.invulnerable = invulnUntil > this.serverNow();
    this.callbacks.onRespawn?.({
      id,
      isLocal: false,
      kind: wasWrecked ? 'wreck' : 'resync',
      s,
      lateral,
      x,
      y,
      z,
      yaw,
      hp: rc.hp,
      invulnSeconds: Math.max(0, (invulnUntil - this.serverNow()) / 1000),
      restoreBoost: false,
    });
  }

  /** Rebuild local progress from an authoritative respawn/resync arc length. */
  private seedLocalProgress(s: number): void {
    const p = createRacerProgress(
      s,
      this.currentLaps,
      String(this.playerId ?? 0),
      this.localName(),
      this.currentTrack,
      this.currentDistanceM,
    );
    // `started` and accumulated distance are filled from the next snapshot
    // (index 13 distance): avoids inventing a lap-1 completion if reconnect
    // happens on the grid before the start line.
    p.started = false;
    p.nextGate = Math.max(0, Math.min(2, p.sector));
    this.progress = p;
    this.progressSeedPending = true;
  }

  private handleResultsMessage(rawStandings: unknown): void {
    this.applyResultsData(normalizeStandings(rawStandings), null);
    this.finalizeResults();
  }

  /** Copy results defensively (no server object references kept). */
  private applyResultsData(standings: RacerResult[], reason: string | null): void {
    const changed = !this.resultsActive || !sameStandings(this.results, standings);
    if (changed) {
      this.results.length = 0;
      for (let i = 0; i < standings.length; i++) {
        const r = standings[i];
        this.results.push({
          id: r.id,
          name: r.name,
          vehicle: r.vehicle,
          position: r.position,
          timeMs: r.timeMs,
          bestLapMs: r.bestLapMs,
          status: r.status,
        });
      }
    }
    if (reason !== null) this.resultsReason = reason;
    this.resultsActive = true;
    if (changed) this.resultsDirty = true;

    if (this.playerId !== null) {
      for (let i = 0; i < this.results.length; i++) {
        const r = this.results[i];
        if (r.id !== this.playerId) continue;
        if (this.localFinishPosition <= 0) this.localFinishPosition = r.position;
        if (r.status === 'finished') {
          this.localFinished = true;
          this.localWrecked = false;
          this.localWreckedAt = 0;
          this.localWreckRespawnAt = 0;
          this.localWreckCause = null;
          this.localInvulnUntil = 0;
          this.localInvulnFlag = false;
          const t = r.timeMs / 1000;
          if (t > 0 || this.localFinishTime <= 0) this.localFinishTime = t;
          if (this.progress && !this.progress.finished) {
            this.progress.finished = true;
            this.progress.finishTime = this.localFinishTime;
            this.progress.wrongWay = false;
          }
        }
        break;
      }
    }
    // Make the final standings rows visible to getHudData() immediately.
    this.updateStandings();
  }

  /** Phase + callback side of results (phase → 'finished', onPhase, onResults). */
  private finalizeResults(): void {
    let phaseChanged = false;
    if (this.phase === 'racing' || this.phase === 'countdown') {
      this.countdownStartAt = 0;
      if (!this.progress) this.ensureLocalProgress();
      this.phase = 'finished';
      phaseChanged = true;
      this.callbacks.onPhase?.('finished');
    }
    if (phaseChanged) this.emitLobby();
    if (this.resultsDirty) {
      this.resultsDirty = false;
      this.callbacks.onResults?.(this.results.slice());
    }
  }

  /* ------------------------------------------------------------------ */
  /* Outbound views + HUD readback                                       */
  /* ------------------------------------------------------------------ */

  private serverNow(): number {
    return Date.now() + this.serverOffsetMs;
  }

  private emitLobby(): void {
    this.callbacks.onLobby?.(this.buildLobbyView());
  }

  private buildLobbyView(): LobbyView | null {
    if (this.phase === 'idle' || !this.roomCode || !this.roster) return null;
    const players: LobbyPlayerView[] = [];
    let hostId: string | null = null;
    for (let i = 0; i < this.roster.length; i++) {
      const p = this.roster[i];
      const view: LobbyPlayerView = {
        id: String(p.id),
        name: p.name,
        vehicleId: p.vehicle,
        paint: p.paint,
        ready: p.ready,
        host: p.host,
        connected: p.connected,
      };
      if (p.host) hostId = view.id;
      players.push(view);
    }
    const viewPhase: LobbyView['phase'] =
      this.phase === 'countdown'
        ? 'countdown'
        : this.phase === 'racing'
          ? 'racing'
          : this.phase === 'finished'
            ? 'finished'
            : 'lobby';
    const countdown =
      this.phase === 'countdown' && this.countdownStartAt > 0
        ? Math.max(0, (this.countdownStartAt - this.serverNow()) / 1000)
        : this.phase === 'countdown'
          ? RACE_COUNTDOWN_MS / 1000
          : undefined;
    const track = this.currentTrack;
    return {
      roomCode: this.roomCode,
      hostId,
      players,
      laps: this.currentLaps,
      track,
      distanceM: this.currentDistanceM,
      phase: viewPhase,
      countdown,
      maxPlayers: MAX_PLAYERS,
      localId: this.playerId !== null ? String(this.playerId) : undefined,
    };
  }

  /** Shared HUD payload for the multiplayer race overlay. */
  getHudData(): RaceHudData | null {
    if (!this.isWorldPhase() || !this.progress) return null;
    const p = this.progress;
    const h = this.hud;
    const phase = this.phase;
    h.mode = 'race';
    h.phase = phase === 'countdown' ? 'countdown' : phase === 'finished' ? 'finished' : 'racing';
    h.lap = p.lap;
    h.totalLaps = p.totalLaps;
    h.track = normalizeTrackId(p.track);
    h.distanceM = p.distanceM;
    h.progressM = p.distance;
    h.position = Math.max(1, this.localPosition);
    h.totalRacers = Math.max(1, this.standingsCount || (this.roster ? this.roster.length : 1));
    h.raceTime = this.raceTime;
    if (phase === 'countdown') {
      h.lapTime = 0;
    } else if (p.finished) {
      h.lapTime = p.lastLap ?? 0;
    } else if (!p.started) {
      h.lapTime = 0;
    } else {
      h.lapTime = Math.max(0, this.raceTime - p.lapStartTime);
    }
    h.lastLap = p.lastLap;
    h.bestLap = p.bestLap;
    h.countdown = phase === 'countdown' ? this.getCountdownSeconds() : 0;
    h.wrongWay = phase === 'racing' && !p.finished && !this.localWrecked && p.wrongWay;
    h.finished = this.localFinished || p.finished;
    h.finishTime = this.localFinished
      ? this.localFinishTime > 0
        ? this.localFinishTime
        : p.finishTime
      : p.finished
        ? p.finishTime
        : 0;
    h.abandoned = this.localStatusValue() === 'abandoned';
    h.sector = p.sector;
    h.invulnSeconds = this.localInvulnSeconds();
    h.respawning = phase === 'racing' && this.localWrecked && !this.localFinished && !this.resultsActive;
    h.recordBestLap = null;
    h.recordBestTotal = null;
    h.newBestLap = false;
    h.newBestTotal = false;
    const status = this.room?.connectionStatus ?? 'closed';
    h.connection =
      status === 'connected'
        ? 'connected'
        : status === 'reconnecting' || status === 'connecting'
          ? 'reconnecting'
          : 'offline';
    h.latencyMs = this.room?.latencyMs ?? 0;
    h.roomCode = this.roomCode ?? undefined;
    return h;
  }

  /**
   * QA/debug: inject a one-shot prediction error (metres) into the next
   * echoed-seq reconciliation check so the snap threshold path can be driven.
   */
  debugInjectEchoError(dx: number, dz: number): void {
    this.debugEchoErrorX = finiteOr(dx, 0);
    this.debugEchoErrorZ = finiteOr(dz, 0);
  }

  /** QA/debug readback of the live multiplayer session. */
  getState(): {
    phase: MultiplayerPhase;
    roomCode: string | null;
    playerId: number | null;
    status: RoomConnectionStatus;
    connected: boolean;
    latencyMs: number;
    serverOffsetMs: number;
    roomPhase: string;
    laps: number;
    track: TrackId;
    distanceM: number;
    localGridSlot: number;
    self: { name: string; vehicle: VehicleId; paint: number; ready: boolean };
    inputSeq: number;
    ackSeq: number;
    lastTick: number;
    snapShakeCount: number;
    reconcile: { dist: number; serverX: number; serverZ: number; seq: number };
    snapshots: { count: number; latestTick: number; latestServerTime: number };
    local: {
      x: number;
      z: number;
      lap: number;
      totalLaps: number;
      sector: number;
      sectors: number;
      position: number;
      totalRacers: number;
      distance: number;
      distanceM: number;
      started: boolean;
      finished: boolean;
      raceTime: number;
      lapTime: number;
      lastLap: number | null;
      bestLap: number | null;
      finishTime: number;
      wrongWay: boolean;
      controlsLocked: boolean;
      s: number;
      /* W22 authoritative race state */
      hp: number;
      maxHp: number;
      wrecked: boolean;
      status: RacerStatus;
      invulnSeconds: number;
      respawnInSeconds: number;
      finishPosition: number;
      wreckedAt: number;
      respawnAt: number;
      wreckCause: string | null;
    } | null;
    standings: Array<{
      id: string;
      name: string;
      position: number;
      lap: number;
      gap: number;
      isLocal: boolean;
      connected: boolean;
    }>;
    remotes: Array<{
      id: number;
      name: string;
      vehicle: VehicleId;
      paint: number;
      hasModel: boolean;
      visible: boolean;
      interiorVisible: boolean;
      glassVisible: boolean;
      x: number;
      y: number;
      z: number;
      yaw: number;
      wheelSpin: number;
      steerPivots: number;
      /* W22 authoritative remote state */
      hp: number;
      maxHp: number;
      wrecked: boolean;
      invulnerable: boolean;
      disconnected: boolean;
    }>;
    snapshotCars: Array<{
      id: number;
      seq: number;
      x: number;
      y: number;
      z: number;
      yaw: number;
      vx: number;
      vz: number;
      steer: number;
      flags: number;
      hp: number;
      lap: number;
      sector: number;
      progress: number;
    }>;
    roster: Array<{
      id: number;
      name: string;
      vehicle: VehicleId;
      paint: number;
      ready: boolean;
      host: boolean;
      connected: boolean;
      status: string;
    }>;
    resultsActive: boolean;
    resultsReason: string | null;
    results: RacerResult[];
    eventCount: number;
    events: RaceClientEvent[];
    lastEvent: RaceClientEvent | null;
    error: string | null;
  } {
    const room = this.room;
    const newest = this.newestSlot();
    const p = this.progress;
    const snapshotCars: Array<{
      id: number;
      seq: number;
      x: number;
      y: number;
      z: number;
      yaw: number;
      vx: number;
      vz: number;
      steer: number;
      flags: number;
      hp: number;
      lap: number;
      sector: number;
      progress: number;
    }> = [];
    if (newest) {
      for (let i = 0; i < newest.count; i++) {
        const c = newest.cars[i];
        snapshotCars.push({
          id: c.id,
          seq: c.seq,
          x: c.x,
          y: c.y,
          z: c.z,
          yaw: c.yaw,
          vx: c.vx,
          vz: c.vz,
          steer: c.steer,
          flags: c.flags,
          hp: c.hp,
          lap: c.lap,
          sector: c.sector,
          progress: c.progress,
        });
      }
    }
    const remotes: Array<{
      id: number;
      name: string;
      vehicle: VehicleId;
      paint: number;
      hasModel: boolean;
      visible: boolean;
      interiorVisible: boolean;
      glassVisible: boolean;
      x: number;
      y: number;
      z: number;
      yaw: number;
      wheelSpin: number;
      steerPivots: number;
      hp: number;
      maxHp: number;
      wrecked: boolean;
      invulnerable: boolean;
      disconnected: boolean;
    }> = [];
    for (let i = 0; i < this.remoteList.length; i++) {
      const rc = this.remoteList[i];
      remotes.push({
        id: rc.id,
        name: rc.name,
        vehicle: rc.vehicle,
        paint: rc.paint,
        hasModel: rc.model !== null,
        visible: rc.root ? rc.root.visible : false,
        interiorVisible: rc.model ? rc.model.isInteriorVisible() : false,
        glassVisible: rc.model ? rc.model.isGlassVisible() : false,
        x: +rc.x.toFixed(3),
        y: +rc.y.toFixed(3),
        z: +rc.z.toFixed(3),
        yaw: +rc.yaw.toFixed(4),
        wheelSpin: +rc.wheelSpin.toFixed(3),
        steerPivots: rc.steerPivots.length,
        hp: +rc.hp.toFixed(2),
        maxHp: rc.maxHp,
        wrecked: rc.wrecked,
        invulnerable: rc.invulnerable,
        disconnected: rc.disconnected,
      });
    }
    const local = p
      ? (() => {
          const lapTime =
            p.finished || !p.started
              ? 0
              : +Math.max(0, this.raceTime - p.lapStartTime).toFixed(3);
          return {
            x: +this.localX.toFixed(3),
            z: +this.localZ.toFixed(3),
            lap: p.lap,
            totalLaps: p.totalLaps,
            sector: p.sector,
            sectors: CIRCUIT_SECTOR_COUNT,
            position: Math.max(1, this.localPosition),
            totalRacers: Math.max(1, this.standingsCount),
            distance: +p.distance.toFixed(2),
            distanceM: p.distanceM,
            started: p.started,
            finished: p.finished,
            raceTime: +this.raceTime.toFixed(3),
            lapTime,
            lastLap: p.lastLap !== null ? +p.lastLap.toFixed(3) : null,
            bestLap: p.bestLap !== null ? +p.bestLap.toFixed(3) : null,
            finishTime: +p.finishTime.toFixed(3),
            wrongWay: p.wrongWay,
            controlsLocked: this.controlsLocked(),
            s: +p.s.toFixed(2),
            hp: +this.localHp.toFixed(2),
            maxHp: this.localMaxHp,
            wrecked: this.localWrecked,
            status: this.localStatusValue(),
            invulnSeconds: +this.localInvulnSeconds().toFixed(2),
            respawnInSeconds: this.localWrecked
              ? +Math.max(0, (this.localWreckRespawnAt - this.serverNow()) / 1000).toFixed(2)
              : 0,
            finishPosition: this.localFinishPosition,
            wreckedAt: this.localWreckedAt,
            respawnAt: this.localWreckRespawnAt,
            wreckCause: this.localWreckCause,
          };
        })()
      : null;
    return {
      phase: this.phase,
      roomCode: this.roomCode,
      playerId: this.playerId,
      status: room?.connectionStatus ?? 'closed',
      connected: room?.connectionStatus === 'connected',
      latencyMs: room?.latencyMs ?? 0,
      serverOffsetMs: Math.round(this.serverOffsetMs * 100) / 100,
      roomPhase: this.derivePhase(),
      laps: this.currentLaps,
      track: this.currentTrack,
      distanceM: this.currentDistanceM,
      localGridSlot: this.getLocalGridPose().slot,
      self: {
        name: this.selfName,
        vehicle: this.selfVehicle,
        paint: this.selfPaint,
        ready: this.localReady,
      },
      inputSeq: this.inputSeq,
      ackSeq: this.lastAckSeq,
      lastTick: this.lastTick,
      snapShakeCount: this.snapShakeCount,
      reconcile: {
        dist: +this.reconcileDist.toFixed(3),
        serverX: +this.reconcileX.toFixed(3),
        serverZ: +this.reconcileZ.toFixed(3),
        seq: this.reconcileSeq,
      },
      snapshots: {
        count: this.snapCount,
        latestTick: newest ? newest.tick : 0,
        latestServerTime: newest ? newest.serverTime : 0,
      },
      local,
      standings: this.standingsView.map((s) => ({
        id: s.id,
        name: s.name,
        position: s.position,
        lap: s.lap,
        gap: +(s.gap ?? 0).toFixed(1),
        isLocal: s.isLocal === true,
        connected: s.connected !== false,
      })),
      remotes,
      snapshotCars,
      roster: (this.roster ?? []).map((r) => ({
        id: r.id,
        name: r.name,
        vehicle: r.vehicle,
        paint: r.paint,
        ready: r.ready,
        host: r.host,
        connected: r.connected,
        status: r.status,
      })),
      resultsActive: this.resultsActive,
      resultsReason: this.resultsReason,
      results: this.results.map((r) => ({
        id: r.id,
        name: r.name,
        vehicle: r.vehicle,
        position: r.position,
        timeMs: r.timeMs,
        bestLapMs: r.bestLapMs,
        status: r.status,
      })),
      eventCount: this.eventTotal,
      events: this.eventRing.slice(),
      lastEvent: this.lastEvent,
      error: this.lastErrorText,
    };
  }
}

function findRoster(roster: RosterPlayer[] | null, id: number): RosterPlayer | null {
  if (!roster) return null;
  for (let i = 0; i < roster.length; i++) {
    if (roster[i].id === id) return roster[i];
  }
  return null;
}

/** Defensive copy of a results/standings payload (drops malformed entries). */
function normalizeStandings(raw: unknown): RacerResult[] {
  if (!Array.isArray(raw)) return [];
  const out: RacerResult[] = [];
  const limit = Math.min(raw.length, MAX_PLAYERS * 4);
  for (let i = 0; i < limit; i++) {
    const item = raw[i];
    if (typeof item !== 'object' || item === null) continue;
    const r = item as Record<string, unknown>;
    const status: RacerStatus =
      r.status === 'finished' || r.status === 'abandoned' || r.status === 'racing' ? r.status : 'abandoned';
    out.push({
      id: Math.trunc(finiteOr(r.id, 0)),
      name: strOr(r.name, 'RACER'),
      vehicle: isVehicleId(r.vehicle) ? r.vehicle : 'gt',
      position: Math.max(1, Math.trunc(finiteOr(r.position, out.length + 1))),
      timeMs: Math.max(0, finiteOr(r.timeMs, 0)),
      bestLapMs: Math.max(0, finiteOr(r.bestLapMs, 0)),
      status,
    });
  }
  return out;
}

function sameStandings(a: readonly RacerResult[], b: readonly RacerResult[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (
      x.id !== y.id ||
      x.position !== y.position ||
      x.timeMs !== y.timeMs ||
      x.bestLapMs !== y.bestLapMs ||
      x.status !== y.status ||
      x.name !== y.name ||
      x.vehicle !== y.vehicle
    ) {
      return false;
    }
  }
  return true;
}
