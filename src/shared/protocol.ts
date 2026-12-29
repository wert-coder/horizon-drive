/**
 * Multiplayer wire protocol v1 shared by the browser client, the Cloudflare
 * Worker/race room and raw QA clients. Pure data + validation helpers: no
 * three.js / DOM imports.
 *
 * Messages are compact JSON discriminated by `t`. Positions are quantized in
 * snapshot car tuples to keep the 20 Hz broadcast small.
 */

import { VEHICLES, VEHICLE_IDS, VEHICLE_PAINTS, isVehicleId } from './vehicle-specs';
import type { VehicleId } from './vehicle-specs';
import { isTrackId, type TrackId } from './track';

export { VEHICLES, VEHICLE_IDS, VEHICLE_PAINTS, isVehicleId };
export type { VehicleId, TrackId };

export const PROTOCOL_VERSION = 1;
export const MAX_PLAYERS = 8;
export const MAX_MESSAGE_BYTES = 4096;
export const ROOM_CODE_LENGTH = 5;
/** Unambiguous alphabet: no 0/O/1/I. */
export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const MAX_NAME_LENGTH = 14;
export const MIN_LAPS = 2;
export const MAX_LAPS = 5;
export const DEFAULT_LAPS = 3;
export const TICK_HZ = 30;
export const SNAPSHOT_HZ = 20;
export const INPUT_HZ = 20;
export const RECONNECT_GRACE_MS = 15_000;
export const PING_INTERVAL_MS = 5_000;
export const SNAPSHOT_CAR_TUPLE_LENGTH = 14;
/** Server-authoritative grid countdown before GO (3-2-1-GO). */
export const RACE_COUNTDOWN_MS = 4_000;

/** Snapshot car `flags` bits. Bit 0 = seat disconnected; bits 1.. = car state. */
export const CAR_FLAG_DISCONNECTED = 1;
export const CAR_FLAG_BOOSTING = 2;
export const CAR_FLAG_DRIFTING = 4;
export const CAR_FLAG_REVERSING = 8;
export const CAR_FLAG_WRECKED = 16;
export const CAR_FLAG_INVULN = 32;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** UTF-8 byte length without relying on TextEncoder (pure ES2022). */
export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i += 1;
    } else bytes += 3;
  }
  return bytes;
}

/** 5-character room code from `ROOM_CODE_ALPHABET`. */
export function generateRoomCode(rng: () => number = Math.random): string {
  let code = '';
  for (let i = 0; i < ROOM_CODE_LENGTH; i++) {
    const raw = Math.floor(rng() * ROOM_CODE_ALPHABET.length);
    const index = Number.isFinite(raw) ? Math.max(0, Math.min(ROOM_CODE_ALPHABET.length - 1, raw)) : 0;
    code += ROOM_CODE_ALPHABET.charAt(index);
  }
  return code;
}

/** Uppercase/trim room code input and return null when invalid. */
export function normalizeRoomCode(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const code = input.trim().toUpperCase();
  if (code.length !== ROOM_CODE_LENGTH) return null;
  for (let i = 0; i < code.length; i++) {
    if (!ROOM_CODE_ALPHABET.includes(code.charAt(i))) return null;
  }
  return code;
}

/** Sanitize a display name to 1..MAX_NAME_LENGTH code points (never HTML). */
export function sanitizeName(input: unknown): string {
  if (typeof input !== 'string') return 'Racer';
  const cleaned = input
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return 'Racer';
  const points = Array.from(cleaned);
  return points.length > MAX_NAME_LENGTH ? points.slice(0, MAX_NAME_LENGTH).join('') : cleaned;
}

export function isValidPaint(value: unknown): value is number {
  return typeof value === 'number' && VEHICLE_PAINTS.includes(value);
}

export function defaultPaintFor(vehicle: VehicleId): number {
  return VEHICLES[vehicle].defaultPaint;
}

export function clampLaps(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_LAPS;
  return Math.max(MIN_LAPS, Math.min(MAX_LAPS, Math.round(value)));
}

export function clampNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return value < min ? min : value > max ? max : value;
}

export type RoomPhase = 'lobby' | 'countdown' | 'race' | 'results';
export type RacerStatus = 'lobby' | 'countdown' | 'racing' | 'finished' | 'abandoned';

export interface RoomConfig {
  laps: number;
  /** v0.9 multi-track: 'ring' (default, lap circuit) or 'highway' (sprint). */
  track: TrackId;
  /** Endless Highway sprint distance in metres (0 for the ring loop). */
  distanceM: number;
}

export interface RosterPlayer {
  id: number;
  name: string;
  vehicle: VehicleId;
  paint: number;
  ready: boolean;
  host: boolean;
  connected: boolean;
  status: RacerStatus;
}

export interface SnapshotCar {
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

/** Fixed tuple: [id, seq, x, y, z, yaw, vx, vz, steer, flags, hp, lap, sector, progress]. */
export type SnapshotCarTuple = [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];

export interface RacerResult {
  id: number;
  name: string;
  vehicle: VehicleId;
  position: number;
  timeMs: number;
  bestLapMs: number;
  status: RacerStatus;
}

export type HitKind = 'car' | 'wall';

export type ClientMessage =
  | {
      t: 'hello';
      v: number;
      name: string;
      vehicle: VehicleId;
      paint: number;
      token?: string;
      room?: string;
      quick?: boolean;
    }
  | {
      t: 'lobby';
      ready: boolean;
      vehicle: VehicleId;
      paint: number;
      laps?: number;
      track?: TrackId;
      distanceM?: number;
    }
  | { t: 'start'; laps: number; track?: TrackId; distanceM?: number }
  | { t: 'returnLobby' }
  | {
      t: 'input';
      seq: number;
      steer: number;
      throttle: number;
      brake: number;
      handbrake: boolean;
      boost: boolean;
    }
  | {
      t: 'state';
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
  | {
      t: 'hit';
      target: number;
      closingSpeed: number;
      nx: number;
      nz: number;
      pointX: number;
      pointZ: number;
      kind: HitKind;
    }
  | { t: 'wreck'; s: number; lateral: number }
  | { t: 'respawnAck' }
  | { t: 'finish' }
  | { t: 'leave' }
  | { t: 'ping'; ts?: number };

export type ServerEventType =
  | 'playerJoined'
  | 'playerLeft'
  | 'damage'
  | 'hit'
  | 'wreck'
  | 'respawn'
  | 'lap'
  | 'finish'
  | 'wrongWay'
  | 'raceEnd';

export type ServerMessage =
  | {
      t: 'welcome';
      playerId: number;
      token: string;
      room: string;
      config: RoomConfig;
      grid: number[];
      roster: RosterPlayer[];
      serverTime: number;
    }
  | { t: 'lobby'; roster: RosterPlayer[]; config: RoomConfig }
  | { t: 'countdown'; startAt: number }
  | { t: 'go'; startAt: number }
  | {
      t: 'snapshot';
      tick: number;
      serverTime: number;
      ackSeq: number;
      cars: SnapshotCarTuple[];
    }
  | { t: 'event'; type: ServerEventType; [key: string]: unknown }
  | {
      t: 'respawn';
      id: number;
      s: number;
      lateral: number;
      x: number;
      y: number;
      z: number;
      yaw: number;
      hp: number;
      invulnUntil: number;
    }
  | { t: 'results'; standings: RacerResult[] }
  | { t: 'error'; code: string; message: string }
  | { t: 'pong'; ts?: number; serverTime: number };

function roundTo(value: number, digits: number): number {
  if (!Number.isFinite(value)) return 0;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function toSnapshotTuple(car: SnapshotCar): SnapshotCarTuple {
  return [
    car.id | 0,
    car.seq | 0,
    roundTo(car.x, 2),
    roundTo(car.y, 2),
    roundTo(car.z, 2),
    roundTo(car.yaw, 3),
    roundTo(car.vx, 2),
    roundTo(car.vz, 2),
    roundTo(car.steer, 2),
    car.flags | 0,
    roundTo(car.hp, 1),
    car.lap | 0,
    car.sector | 0,
    roundTo(car.progress, 2),
  ];
}

export function fromSnapshotTuple(tuple: readonly number[]): SnapshotCar {
  return {
    id: tuple[0] | 0,
    seq: tuple[1] | 0,
    x: tuple[2],
    y: tuple[3],
    z: tuple[4],
    yaw: tuple[5],
    vx: tuple[6],
    vz: tuple[7],
    steer: tuple[8],
    flags: tuple[9] | 0,
    hp: tuple[10],
    lap: tuple[11] | 0,
    sector: tuple[12] | 0,
    progress: tuple[13],
  };
}

export function isSnapshotTuple(value: unknown): value is SnapshotCarTuple {
  if (!Array.isArray(value) || value.length !== SNAPSHOT_CAR_TUPLE_LENGTH) return false;
  for (let i = 0; i < value.length; i++) {
    if (typeof value[i] !== 'number' || !Number.isFinite(value[i])) return false;
  }
  return true;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function booleanValue(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null;
}

function isValidRoomConfig(value: unknown): value is RoomConfig {
  if (!isRecord(value) || typeof value.laps !== 'number' || !Number.isFinite(value.laps)) return false;
  if (value.track !== undefined && !isTrackId(value.track)) return false;
  if (value.distanceM !== undefined && (typeof value.distanceM !== 'number' || !Number.isFinite(value.distanceM))) {
    return false;
  }
  return true;
}

export function isRosterPlayer(value: unknown): value is RosterPlayer {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === 'number' &&
    typeof value.name === 'string' &&
    isVehicleId(value.vehicle) &&
    isValidPaint(value.paint) &&
    typeof value.ready === 'boolean' &&
    typeof value.host === 'boolean' &&
    typeof value.connected === 'boolean' &&
    typeof value.status === 'string'
  );
}

/** Parse and validate a client -> server message; null on malformed input. */
export function parseClientMessage(raw: string): ClientMessage | null {
  if (typeof raw !== 'string' || utf8ByteLength(raw) > MAX_MESSAGE_BYTES) return null;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(data) || typeof data.t !== 'string') return null;

  switch (data.t) {
    case 'hello': {
      const v = finiteNumber(data.v);
      if (v === null || typeof data.name !== 'string' || !isVehicleId(data.vehicle)) return null;
      const paint = finiteNumber(data.paint);
      if (paint === null) return null;
      const msg: ClientMessage = {
        t: 'hello',
        v,
        name: data.name,
        vehicle: data.vehicle,
        paint,
      };
      if (typeof data.token === 'string') msg.token = data.token;
      if (typeof data.room === 'string') msg.room = data.room;
      if (typeof data.quick === 'boolean') msg.quick = data.quick;
      return msg;
    }
    case 'lobby': {
      const ready = booleanValue(data.ready);
      const paint = finiteNumber(data.paint);
      if (ready === null || !isVehicleId(data.vehicle) || paint === null) return null;
      const msg: Extract<ClientMessage, { t: 'lobby' }> = {
        t: 'lobby',
        ready,
        vehicle: data.vehicle,
        paint,
      };
      if (data.laps !== undefined) {
        const laps = finiteNumber(data.laps);
        if (laps === null) return null;
        msg.laps = laps;
      }
      if (data.track !== undefined) {
        if (!isTrackId(data.track)) return null;
        msg.track = data.track;
      }
      if (data.distanceM !== undefined) {
        const distanceM = finiteNumber(data.distanceM);
        if (distanceM === null) return null;
        msg.distanceM = distanceM;
      }
      return msg;
    }
    case 'start': {
      const laps = finiteNumber(data.laps);
      if (laps === null) return null;
      const msg: Extract<ClientMessage, { t: 'start' }> = { t: 'start', laps };
      if (data.track !== undefined) {
        if (!isTrackId(data.track)) return null;
        msg.track = data.track;
      }
      if (data.distanceM !== undefined) {
        const distanceM = finiteNumber(data.distanceM);
        if (distanceM === null) return null;
        msg.distanceM = distanceM;
      }
      return msg;
    }
    case 'returnLobby':
      return { t: 'returnLobby' };
    case 'input': {
      const seq = finiteNumber(data.seq);
      const steer = finiteNumber(data.steer);
      const throttle = finiteNumber(data.throttle);
      const brake = finiteNumber(data.brake);
      const handbrake = booleanValue(data.handbrake);
      const boost = booleanValue(data.boost);
      if (seq === null || steer === null || throttle === null || brake === null || handbrake === null || boost === null) {
        return null;
      }
      return { t: 'input', seq, steer, throttle, brake, handbrake, boost };
    }
    case 'state': {
      const seq = finiteNumber(data.seq);
      const x = finiteNumber(data.x);
      const y = finiteNumber(data.y);
      const z = finiteNumber(data.z);
      const yaw = finiteNumber(data.yaw);
      const vx = finiteNumber(data.vx);
      const vz = finiteNumber(data.vz);
      const steer = finiteNumber(data.steer);
      const flags = finiteNumber(data.flags);
      if (seq === null || x === null || y === null || z === null || yaw === null || vx === null || vz === null || steer === null || flags === null) {
        return null;
      }
      return { t: 'state', seq, x, y, z, yaw, vx, vz, steer, flags };
    }
    case 'hit': {
      const target = finiteNumber(data.target);
      const closingSpeed = finiteNumber(data.closingSpeed);
      const nx = finiteNumber(data.nx);
      const nz = finiteNumber(data.nz);
      const pointX = finiteNumber(data.pointX);
      const pointZ = finiteNumber(data.pointZ);
      const kind = data.kind === 'car' || data.kind === 'wall' ? data.kind : null;
      if (target === null || closingSpeed === null || nx === null || nz === null || pointX === null || pointZ === null || kind === null) {
        return null;
      }
      return { t: 'hit', target, closingSpeed, nx, nz, pointX, pointZ, kind };
    }
    case 'wreck': {
      const s = finiteNumber(data.s);
      const lateral = finiteNumber(data.lateral);
      return s === null || lateral === null ? null : { t: 'wreck', s, lateral };
    }
    case 'respawnAck':
      return { t: 'respawnAck' };
    case 'finish':
      return { t: 'finish' };
    case 'leave':
      return { t: 'leave' };
    case 'ping': {
      if (data.ts === undefined) return { t: 'ping' };
      const ts = finiteNumber(data.ts);
      return ts === null ? null : { t: 'ping', ts };
    }
    default:
      return null;
  }
}

/** Parse a server -> client message on the browser side. */
export function parseServerMessage(raw: string): ServerMessage | null {
  if (typeof raw !== 'string') return null;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(data) || typeof data.t !== 'string') return null;

  switch (data.t) {
    case 'welcome': {
      if (
        typeof data.playerId !== 'number' ||
        typeof data.token !== 'string' ||
        typeof data.room !== 'string' ||
        !isValidRoomConfig(data.config) ||
        !Array.isArray(data.grid) ||
        !Array.isArray(data.roster) ||
        !data.roster.every(isRosterPlayer) ||
        typeof data.serverTime !== 'number'
      ) {
        return null;
      }
      return data as unknown as ServerMessage;
    }
    case 'lobby': {
      if (!Array.isArray(data.roster) || !data.roster.every(isRosterPlayer) || !isValidRoomConfig(data.config)) {
        return null;
      }
      return data as unknown as ServerMessage;
    }
    case 'countdown':
    case 'go': {
      if (typeof data.startAt !== 'number') return null;
      return data as unknown as ServerMessage;
    }
    case 'snapshot': {
      if (
        typeof data.tick !== 'number' ||
        typeof data.serverTime !== 'number' ||
        typeof data.ackSeq !== 'number' ||
        !Array.isArray(data.cars) ||
        !data.cars.every(isSnapshotTuple)
      ) {
        return null;
      }
      return data as unknown as ServerMessage;
    }
    case 'event':
      return typeof data.type === 'string' ? (data as unknown as ServerMessage) : null;
    case 'respawn': {
      const keys = ['id', 's', 'lateral', 'x', 'y', 'z', 'yaw', 'hp', 'invulnUntil'] as const;
      for (const key of keys) if (typeof data[key] !== 'number') return null;
      return data as unknown as ServerMessage;
    }
    case 'results': {
      if (!Array.isArray(data.standings)) return null;
      return data as unknown as ServerMessage;
    }
    case 'error':
      return typeof data.code === 'string' && typeof data.message === 'string'
        ? (data as unknown as ServerMessage)
        : null;
    case 'pong':
      return typeof data.serverTime === 'number' ? (data as unknown as ServerMessage) : null;
    default:
      return null;
  }
}
