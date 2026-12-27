/**
 * RaceRoom Durable Object — one room per 5-character code.
 *
 * W21: WebSocket Hibernation API, hello/roster/welcome, reconnect tokens
 * inside the 15 s grace window, ping/pong, lobby controls (ready/vehicle/
 * paint, host laps 2–5, host start), synchronized 4 s countdown → GO, input /
 * state streaming at 20 Hz with per-player `ackSeq` echoes and 20 Hz snapshot
 * broadcasts on a 30 Hz alarm tick. Server-authoritative progress (sector /
 * lap) uses the shared race rules. Cap/corridor validation, contact damage,
 * wrecks, respawn and results arrive in W22 on top of this state.
 */

import {
  CIRCUIT_ASPHALT_ELEVATION,
  CIRCUIT_GRID_SLOTS,
  sectorAt,
  type CircuitGridSlot,
} from '../src/shared/circuit-path';
import {
  advanceRacerProgress,
  clampLaps,
  createRacerProgress,
  type RacerProgress,
} from '../src/shared/race-rules';
import { specOf } from '../src/shared/vehicle-specs';
import {
  CAR_FLAG_DISCONNECTED,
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

const CLOSE_REPLACED = 4001;
const CLOSE_ROOM_FULL = 4003;
const CLOSE_ROOM_IN_PROGRESS = 4004;
const CLOSE_RATE_LIMIT = 4008;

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
  /** Highest input `seq` processed for this player (echoed per snapshot). */
  ackSeq: number;
  input: PlayerInput | null;
  state: PlayerState | null;
  progress: RacerProgress | null;
}

interface StoredRoom {
  code: string;
  phase: RoomPhase;
  laps: number;
  tick: number;
  nextPlayerId: number;
  /** Server epoch ms when the countdown ends (phase === 'countdown'). */
  countdownEndsAt: number;
  /** Server epoch ms of GO / race clock zero (phase === 'race'). */
  raceStartedAt: number;
  players: RoomPlayer[];
}

interface SocketAttachment {
  playerId?: number;
  token?: string;
  rateStart?: number;
  rateCount?: number;
}

function freshRoom(code: string): StoredRoom {
  return {
    code,
    phase: 'lobby',
    laps: DEFAULT_LAPS,
    tick: 0,
    nextPlayerId: 1,
    countdownEndsAt: 0,
    raceStartedAt: 0,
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

/** Fill fields added after W20 when rehydrating an older stored room. */
function normalizeStoredRoom(room: StoredRoom): void {
  if (!Number.isFinite(room.countdownEndsAt)) room.countdownEndsAt = 0;
  if (!Number.isFinite(room.raceStartedAt)) room.raceStartedAt = 0;
  for (const p of room.players) {
    if (!Number.isFinite(p.ackSeq)) p.ackSeq = 0;
    if (p.input === undefined) p.input = null;
    if (p.state === undefined) p.state = null;
    if (p.progress === undefined) p.progress = null;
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
      case 'returnLobby':
        await this.handleReturnLobby(ws, player);
        break;
      case 'leave':
        await this.handleLeave(ws, player);
        break;
      default:
        // hit/wreck/respawnAck/finish are validated and applied by W22.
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
    if (player.host) this.migrateHost();
    await this.persist();
    this.broadcastLobby();
    if (this.room.players.length === 0) await this.clearRoom();
    else await this.scheduleAlarm();
  }

  async webSocketError(ws: WebSocket, _error: unknown): Promise<void> {
    this.closeSocket(ws, 1011, 'socket error');
  }

  async alarm(): Promise<void> {
    await this.ready;
    const now = Date.now();
    const before = this.room.players.length;
    this.room.players = this.room.players.filter(
      (p) => p.connected || now - p.disconnectedAt < RECONNECT_GRACE_MS,
    );
    const pruned = this.room.players.length !== before;
    if (pruned) {
      this.migrateHost();
      await this.persist();
    }
    if (this.room.players.length === 0) {
      await this.clearRoom();
      return;
    }
    if (pruned) this.broadcastLobby();

    // Countdown → race transition: synchronized GO at the scheduled startAt.
    if (this.room.phase === 'countdown' && now >= this.room.countdownEndsAt) {
      await this.beginRace();
    }

    if (this.room.players.some((p) => p.connected)) {
      this.room.tick += 1;
      if (this.room.phase === 'race') this.advanceProgress(now);
      // 30 Hz ticks, 20 Hz snapshots: skip every third tick.
      if (this.room.tick % 3 !== 1) this.broadcastSnapshot();
      if (this.room.phase === 'race' && this.room.tick % PERSIST_EVERY_TICKS === 0) {
        await this.persist();
      }
      // Keep the average cadence at 30 Hz across alarm scheduling overhead;
      // reset after a long pause instead of bursting catch-up ticks.
      if (this.nextTickAt === 0 || now - this.nextTickAt >= TICK_INTERVAL_MS * 2) {
        this.nextTickAt = now;
      }
      this.nextTickAt += TICK_INTERVAL_MS;
      await this.state.storage.setAlarm(this.nextTickAt);
    } else {
      await this.scheduleAlarm();
    }
  }

  private async handleHello(ws: WebSocket, attachment: SocketAttachment, msg: Extract<ClientMessage, { t: 'hello' }>): Promise<void> {
    if (msg.v !== PROTOCOL_VERSION) {
      this.sendError(ws, 'bad_version', `Protocol version ${PROTOCOL_VERSION} required`);
      this.closeSocket(ws, 1008, 'bad protocol version');
      return;
    }

    // Drop seats whose reconnect window elapsed before the alarm could prune.
    const now = Date.now();
    const beforePrune = this.room.players.length;
    this.room.players = this.room.players.filter(
      (p) => p.connected || now - p.disconnectedAt < RECONNECT_GRACE_MS,
    );
    if (this.room.players.length !== beforePrune) {
      if (this.room.players.length === 0) await this.clearRoom();
      else this.migrateHost();
    }

    const token = typeof msg.token === 'string' && msg.token.length > 0 ? msg.token : null;
    let player = token ? this.room.players.find((p) => p.token === token) : undefined;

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
      player = {
        id,
        token: randomToken(),
        name: sanitizeName(msg.name),
        vehicle,
        paint,
        ready: false,
        host: !this.room.players.some((p) => p.host),
        connected: true,
        disconnectedAt: 0,
        slot,
        ackSeq: 0,
        input: null,
        state: null,
        progress: null,
      };
      this.room.players.push(player);
      this.room.nextPlayerId = Math.max(this.room.nextPlayerId, id + 1);
    }

    writeAttachment(ws, { playerId: player.id, token: player.token, rateStart: attachment.rateStart, rateCount: attachment.rateCount });
    await this.persist();
    this.send(ws, this.welcomeMessage(player));
    // Resync a resumed seat that reconnects mid-countdown or mid-race.
    if (this.room.phase === 'countdown') {
      this.send(ws, { t: 'countdown', startAt: this.room.countdownEndsAt });
    } else if (this.room.phase === 'race') {
      this.send(ws, { t: 'go', startAt: this.room.raceStartedAt });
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
    // Host owns the lap count (2..5); broadcast the updated room config.
    if (player.host && typeof msg.laps === 'number') this.room.laps = clampLaps(msg.laps);
    await this.persist();
    this.broadcastLobby();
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
    this.room.laps = clampLaps(msg.laps);
    this.room.phase = 'countdown';
    this.room.countdownEndsAt = now + RACE_COUNTDOWN_MS;
    this.room.raceStartedAt = 0;
    for (const p of this.room.players) {
      p.ready = false;
      p.ackSeq = 0;
      p.input = null;
      p.state = null;
      p.progress = null;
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
    if (!Number.isFinite(seq) || seq <= player.ackSeq) return;
    player.ackSeq = seq;
    // During the countdown inputs are acked but never applied: cars stay on
    // the grid until the server flips the phase to `race` at GO.
    if (this.room.phase !== 'race') return;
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
    if (this.room.phase !== 'race') return;
    const seq = Math.trunc(msg.seq);
    if (!Number.isFinite(seq) || seq < 0) return;
    if (player.state && seq < player.state.seq) return;
    const spec = specOf(player.vehicle);
    const maxSpeed = (spec.boostSpeedKph / 3.6) * 1.25 + 5;
    const state: PlayerState = {
      seq,
      x: clampNumber(msg.x, -700, 700),
      y: clampNumber(msg.y, -5, 40),
      z: clampNumber(msg.z, -700, 700),
      yaw: Number.isFinite(msg.yaw) ? Math.atan2(Math.sin(msg.yaw), Math.cos(msg.yaw)) : 0,
      vx: clampNumber(msg.vx, -maxSpeed, maxSpeed),
      vz: clampNumber(msg.vz, -maxSpeed, maxSpeed),
      steer: clampNumber(msg.steer, -1, 1),
      flags: clampNumber(Math.trunc(msg.flags), 0, 63) & ~CAR_FLAG_DISCONNECTED,
    };
    player.state = state;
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
    for (const p of this.room.players) {
      p.ready = false;
      p.ackSeq = 0;
      p.input = null;
      p.state = null;
      p.progress = null;
    }
  }

  private async beginRace(): Promise<void> {
    this.room.phase = 'race';
    this.room.raceStartedAt = this.room.countdownEndsAt;
    for (const p of this.room.players) {
      const grid = this.gridSlot(p);
      if (!p.state) {
        p.state = {
          seq: 0,
          x: grid.x,
          y: CIRCUIT_ASPHALT_ELEVATION,
          z: grid.z,
          yaw: grid.yaw,
          vx: 0,
          vz: 0,
          steer: 0,
          flags: 0,
        };
      }
      p.progress = createRacerProgress(grid.s, this.room.laps, String(p.id), p.name);
    }
    await this.persist();
    this.broadcastLobby();
    this.sendToAll({ t: 'go', startAt: this.room.raceStartedAt });
  }

  private advanceProgress(now: number): void {
    const raceNow = Math.max(0, (now - this.room.raceStartedAt) / 1000);
    for (const p of this.room.players) {
      if (!p.progress || !p.state) continue;
      if (p.progress.finished) continue;
      advanceRacerProgress(p.progress, p.state.x, p.state.z, raceNow);
    }
  }

  private async handleLeave(ws: WebSocket, player: RoomPlayer): Promise<void> {
    this.room.players = this.room.players.filter((p) => p.id !== player.id);
    if (player.host) this.migrateHost();
    writeAttachment(ws, {});
    await this.persist();
    this.closeSocket(ws, 1000, 'left');
    if (this.room.players.length === 0) {
      await this.clearRoom();
    } else {
      this.broadcastLobby();
      await this.scheduleAlarm();
    }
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
  private gridSlot(player: RoomPlayer): CircuitGridSlot {
    const rank = Math.max(0, this.gridOrder().indexOf(player.id));
    return CIRCUIT_GRID_SLOTS[rank % CIRCUIT_GRID_SLOTS.length];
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
    return { laps: this.room.laps };
  }

  private statusOfPhase(): RacerStatus {
    switch (this.room.phase) {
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

  private roster(): RosterPlayer[] {
    const status = this.statusOfPhase();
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
        status,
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
    const racing = this.room.phase === 'race';
    for (const p of players) {
      const grid = this.gridSlot(p);
      const state = racing ? p.state : null;
      const prog = racing ? p.progress : null;
      const car: SnapshotCar = {
        id: p.id,
        seq: state ? state.seq : 0,
        x: state ? state.x : grid.x,
        y: state ? state.y : CIRCUIT_ASPHALT_ELEVATION,
        z: state ? state.z : grid.z,
        yaw: state ? state.yaw : grid.yaw,
        vx: state ? state.vx : 0,
        vz: state ? state.vz : 0,
        steer: state ? state.steer : 0,
        flags: (p.connected ? 0 : CAR_FLAG_DISCONNECTED) | (state ? state.flags : 0),
        hp: specOf(p.vehicle).maxHp,
        lap: prog ? clampNumber(prog.lap, 1, Math.max(1, prog.totalLaps)) : 1,
        sector: prog ? prog.sector : sectorAt(grid.s),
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

  private async scheduleAlarm(): Promise<void> {
    if (this.room.players.length === 0) {
      await this.state.storage.deleteAlarm();
      return;
    }
    const now = Date.now();
    if (this.room.players.some((p) => p.connected)) {
      await this.state.storage.setAlarm(now + TICK_INTERVAL_MS);
      return;
    }
    let nextExpiry = Infinity;
    for (const p of this.room.players) {
      const expiry = p.disconnectedAt + RECONNECT_GRACE_MS;
      if (expiry < nextExpiry) nextExpiry = expiry;
    }
    await this.state.storage.setAlarm(Math.max(now + 25, nextExpiry));
  }

  private async clearRoom(): Promise<void> {
    await this.state.storage.delete('room');
    await this.state.storage.deleteAlarm();
    const code = this.room.code;
    this.room = freshRoom(code);
  }
}
