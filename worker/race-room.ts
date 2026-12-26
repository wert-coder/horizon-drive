/**
 * RaceRoom Durable Object — one room per 5-character code.
 *
 * W20 skeleton: WebSocket Hibernation API, hello/roster/welcome, reconnect
 * tokens inside the 15 s grace window, ping/pong and 20 Hz placeholder
 * snapshots on a 30 Hz alarm tick. Lobby controls, movement replication,
 * race rules, damage and results arrive in W21/W22 on top of this state.
 */

import { CIRCUIT_GRID_SLOTS } from '../src/shared/circuit-path';
import {
  DEFAULT_LAPS,
  MAX_MESSAGE_BYTES,
  MAX_PLAYERS,
  PROTOCOL_VERSION,
  RECONNECT_GRACE_MS,
  TICK_HZ,
  VEHICLES,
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

const CLOSE_REPLACED = 4001;
const CLOSE_ROOM_FULL = 4003;
const CLOSE_RATE_LIMIT = 4008;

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
}

interface StoredRoom {
  code: string;
  phase: RoomPhase;
  laps: number;
  tick: number;
  nextPlayerId: number;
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
      case 'leave':
        await this.handleLeave(ws, player);
        break;
      default:
        // Lobby start, input/state, hit, wreck, finish and returnLobby are
        // validated and applied by W21/W22 on top of this room skeleton.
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

    if (this.room.players.some((p) => p.connected)) {
      this.room.tick += 1;
      // 30 Hz ticks, 20 Hz snapshots: skip every third tick (1.5-tick cadence).
      if (this.room.tick % 3 !== 1) this.broadcastSnapshot();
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
      };
      this.room.players.push(player);
      this.room.nextPlayerId = Math.max(this.room.nextPlayerId, id + 1);
    }

    writeAttachment(ws, { playerId: player.id, token: player.token, rateStart: attachment.rateStart, rateCount: attachment.rateCount });
    await this.persist();
    this.send(ws, this.welcomeMessage(player));
    this.broadcastLobby();
    this.broadcastSnapshot();
    await this.scheduleAlarm();
  }

  private async handleLobby(player: RoomPlayer, msg: Extract<ClientMessage, { t: 'lobby' }>): Promise<void> {
    player.ready = msg.ready;
    if (isVehicleId(msg.vehicle)) player.vehicle = msg.vehicle;
    if (isValidPaint(msg.paint)) player.paint = msg.paint;
    await this.persist();
    this.broadcastLobby();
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
    for (const p of players) {
      const slot = CIRCUIT_GRID_SLOTS[p.slot % CIRCUIT_GRID_SLOTS.length];
      const car: SnapshotCar = {
        id: p.id,
        seq: 0,
        x: slot.x,
        y: 0,
        z: slot.z,
        yaw: slot.yaw,
        vx: 0,
        vz: 0,
        steer: 0,
        flags: p.connected ? 0 : 1,
        hp: VEHICLES[p.vehicle].maxHp,
        lap: 1,
        sector: 0,
        progress: slot.s,
      };
      cars.push(toSnapshotTuple(car));
    }
    return cars;
  }

  private broadcastLobby(): void {
    this.sendToAll({ t: 'lobby', roster: this.roster(), config: this.config() });
  }

  private broadcastSnapshot(): void {
    this.sendToAll({
      t: 'snapshot',
      tick: this.room.tick,
      serverTime: Date.now(),
      ackSeq: 0,
      cars: this.snapshotCars(),
    });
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
