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
  CAR_FLAG_REVERSING,
  DEFAULT_LAPS,
  INPUT_HZ,
  MAX_PLAYERS,
  RACE_COUNTDOWN_MS,
  defaultPaintFor,
  generateRoomCode,
  normalizeRoomCode,
  sanitizeName,
  type RoomConfig,
  type RosterPlayer,
  type ServerMessage,
  type VehicleId,
} from '../shared/protocol';
import { RoomClient, type RoomConnectionStatus } from './room-client';
import { CIRCUIT_GRID_SLOTS, CIRCUIT_SECTOR_COUNT } from '../shared/circuit-path';
import {
  advanceRacerProgress,
  createRacerProgress,
  updateWrongWayDt,
  type RacerProgress,
} from '../shared/race-rules';
import { clampVehicleId, specOf } from '../shared/vehicle-specs';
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
}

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

function friendlyError(code: string | null, fallback?: string): string {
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
      return 'ONLY THE HOST CAN START';
    case 'matchmaker_unavailable':
      return 'MULTIPLAYER UNAVAILABLE — CHECK CONNECTION';
    default:
      return fallback && fallback.trim()
        ? fallback.toUpperCase()
        : 'MULTIPLAYER UNAVAILABLE — CHECK CONNECTION';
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
      sector: 0,
      standings: this.standingsView,
      connection: 'offline',
      latencyMs: 0,
      roomCode: undefined,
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

  /** Update local lobby identity / ready state (also used for live vehicle swap). */
  sendLobby(ready: boolean, vehicleId: string, paint: number, laps?: number): boolean {
    const spec = specOf(clampVehicleId(vehicleId, this.selfVehicle));
    this.selfVehicle = spec.id;
    this.selfPaint = spec.paints.includes(paint) ? paint : spec.defaultPaint;
    this.localReady = ready;
    return this.room?.sendLobby(ready, this.selfVehicle, this.selfPaint, laps) ?? false;
  }

  sendStart(laps: number): boolean {
    return this.room?.sendStart(laps) ?? false;
  }

  sendReturnLobby(): boolean {
    return this.room?.sendReturnLobby() ?? false;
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

  /** Local grid pose, indexed by the client's compact grid order. */
  getLocalGridPose(): RaceGridPose {
    let slot = this.playerId !== null ? this.grid.indexOf(this.playerId) : -1;
    if (slot < 0) slot = 0;
    const g = CIRCUIT_GRID_SLOTS[slot % CIRCUIT_GRID_SLOTS.length];
    return { slot, x: g.x, z: g.z, yaw: g.yaw, s: g.s };
  }

  /** Seconds remaining on the start countdown (0 while racing). */
  getCountdownSeconds(): number {
    if (this.phase !== 'countdown') return 0;
    if (this.countdownStartAt <= 0) return RACE_COUNTDOWN_MS / 1000;
    return Math.max(0, (this.countdownStartAt - this.serverNow()) / 1000);
  }

  controlsLocked(): boolean {
    return this.phase !== 'racing';
  }

  isWorldPhase(): boolean {
    return this.phase === 'countdown' || this.phase === 'racing' || this.phase === 'finished';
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
    if (sample && this.phase === 'racing' && this.progress && !this.progress.finished) {
      advanceRacerProgress(this.progress, sample.x, sample.z, this.raceTime);
      if (!this.progress.finished) {
        const fx = Math.sin(sample.yaw);
        const fz = Math.cos(sample.yaw);
        updateWrongWayDt(this.progress, fx, fz, step);
      } else {
        this.progress.wrongWay = false;
      }
    }

    if (!sample || (this.phase !== 'countdown' && this.phase !== 'racing')) {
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
      rc.x = px;
      rc.y = py;
      rc.z = pz;
      rc.yaw = wrapAngle(pyaw);
      rc.vx = pvx;
      rc.vz = pvz;
      rc.steer = psteer;
      rc.flags = pflags;
      rc.hasPose = true;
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
        };
        this.remotes.set(p.id, rc);
        this.remoteList.push(rc);
      } else {
        rc.name = p.name;
        if (rc.vehicle !== p.vehicle) {
          this.disposeRemoteModel(rc);
          rc.vehicle = p.vehicle;
          rc.requested = false;
          rc.hasPose = false;
          rc.wheelSpin = 0;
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
    const laps = this.config?.laps ?? DEFAULT_LAPS;
    return createRacerProgress(pose.s, laps, String(this.playerId ?? 0), this.localName());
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
      row.finished = false;
      row.finishTime = undefined;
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
      this.standingsTick = -1;
      this.standingsView.length = 0;
      this.standingsCount = 0;
      const derived = this.derivePhase();
      this.phase = derived;
      if (this.phase === 'racing' || this.phase === 'finished') {
        this.raceStartedAt = this.serverNow();
        this.ensureLocalProgress();
      }
      this.callbacks.onPhase?.(this.phase);
    } else {
      // Reconnect inside the room: keep prediction/progress; settle phase.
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
    this.remoteGroup.visible = false;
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
    return {
      roomCode: this.roomCode,
      hostId,
      players,
      laps: this.config?.laps ?? DEFAULT_LAPS,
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
    h.wrongWay = phase === 'racing' && !p.finished && p.wrongWay;
    h.finished = p.finished;
    h.finishTime = p.finished ? p.finishTime : 0;
    h.sector = p.sector;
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
      laps: this.config?.laps ?? DEFAULT_LAPS,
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
