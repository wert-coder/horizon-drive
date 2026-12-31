import type { CameraMode, GameSettings } from '../core/types';
import {
  clampVehicleId,
  DEFAULT_VEHICLE_ID,
  specOf,
  type VehicleId,
} from '../shared/vehicle-specs';

/** Welded centreline anchor for the endless highway (3 m integration grid). */
export interface SaveEndlessAnchor {
  x: number;
  y: number;
  z: number;
  heading: number;
  s: number;
}

export interface SaveEndlessProgress {
  s: number;
  lateral: number;
  anchor: SaveEndlessAnchor;
}

/** Save v2 — adds vehicle identity, health, camera, player name and last room. */
export interface SaveData {
  version: 2;
  savedAt: number;
  player: {
    position: [number, number, number];
    quaternion: [number, number, number, number];
  };
  timeOfDay: number;
  stats: {
    distanceKm: number;
    topSpeedKph: number;
    driftScore: number;
  };
  vehicleId: VehicleId;
  paint: number;
  /** Healthy HP in [0.25 * maxHp, maxHp]. Wrecked states are never saved. */
  hp: number;
  cameraMode: CameraMode;
  /** Sanitized display name (1–14 chars) or empty string. */
  playerName: string;
  /** Last multiplayer room code (5 chars) when one was used. */
  lastRoom?: string;
  /** Present when the save was taken on the endless highway. */
  endless?: SaveEndlessProgress;
}

/**
 * Input accepted by `save()`: v2 fields are optional for backwards
 * compatibility with v1 call sites and default from the selected vehicle.
 */
export type SaveInput = Omit<
  SaveData,
  'version' | 'savedAt' | 'vehicleId' | 'paint' | 'hp' | 'cameraMode' | 'playerName' | 'lastRoom'
> &
  Partial<
    Pick<SaveData, 'vehicleId' | 'paint' | 'hp' | 'cameraMode' | 'playerName' | 'lastRoom'>
  >;

/** Local circuit records stored under `horizon-drive.circuit.v1`. */
export interface CircuitRecords {
  bestLap: number | null;
  bestTotal: number | null;
}

const SAVE_KEY_V1 = 'horizon-drive.save.v1';
const SAVE_KEY = 'horizon-drive.save.v2';
const SETTINGS_KEY = 'horizon-drive.settings.v1';
const CIRCUIT_KEY = 'horizon-drive.circuit.v1';
const WORLD_LIMIT = 2500;
const ENDLESS_S_LIMIT = 10_000_000;
const ENDLESS_LATERAL_LIMIT = 60;
const DEFAULT_TIME_OF_DAY = 10.5;
const MIN_LOAD_HP_FRACTION = 0.25;

const CAMERA_MODES: readonly CameraMode[] = ['chase', 'far', 'hood', 'driver'];
const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ROOM_CODE_LENGTH = 5;

const DEFAULT_SETTINGS: Readonly<GameSettings> = {
  quality: 'high',
  volume: 0.7,
  muted: false,
  steerSensitivity: 1,
  dayCycleMinutes: 24,
  fov: 62,
  cameraShake: 0.6,
  cameraMode: 'chase',
  driverShake: true,
  speedUnits: 'kph',
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function wrapHours(value: number): number {
  const wrapped = value % 24;
  return wrapped < 0 ? wrapped + 24 : wrapped;
}

function readPosition(value: unknown): [number, number, number] | null {
  if (!Array.isArray(value) || value.length < 3) return null;
  const x = finite(value[0]);
  const y = finite(value[1]);
  const z = finite(value[2]);
  if (x === null || y === null || z === null) return null;
  return [
    clamp(x, -WORLD_LIMIT, WORLD_LIMIT),
    clamp(y, -WORLD_LIMIT, WORLD_LIMIT),
    clamp(z, -WORLD_LIMIT, WORLD_LIMIT),
  ];
}

function readQuaternion(value: unknown): [number, number, number, number] | null {
  if (!Array.isArray(value) || value.length < 4) return null;
  const x = finite(value[0]);
  const y = finite(value[1]);
  const z = finite(value[2]);
  const w = finite(value[3]);
  if (x === null || y === null || z === null || w === null) return null;
  const lengthSq = x * x + y * y + z * z + w * w;
  if (lengthSq < 1e-8) return [0, 0, 0, 1];
  const inv = 1 / Math.sqrt(lengthSq);
  return [x * inv, y * inv, z * inv, w * inv];
}

function readNonNegative(value: unknown): number {
  const n = finite(value);
  return n !== null && n >= 0 ? n : 0;
}

function readCameraMode(value: unknown, fallback: CameraMode = 'chase'): CameraMode {
  return typeof value === 'string' && (CAMERA_MODES as readonly string[]).includes(value)
    ? (value as CameraMode)
    : fallback;
}

/** Sanitize display names: trim, strip control chars, 1–14 chars. */
export function sanitizePlayerName(value: unknown): string {
  if (typeof value !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim();
  return cleaned.slice(0, 14);
}

/** Normalize room codes to uppercase 5-char unambiguous alphabet; '' when invalid. */
export function sanitizeRoomCode(value: unknown): string {
  if (typeof value !== 'string') return '';
  const up = value.trim().toUpperCase();
  if (up.length !== ROOM_CODE_LENGTH) return '';
  for (let i = 0; i < up.length; i++) {
    if (!ROOM_CODE_ALPHABET.includes(up[i])) return '';
  }
  return up;
}

function sanitizePaint(value: unknown, fallback: number): number {
  const n = finite(value);
  if (n === null) return fallback;
  const i = Math.round(n);
  return i >= 0 && i <= 0xffffff ? i : fallback;
}

/** Optional endless progress; invalid or missing blocks are simply dropped. */
function readEndless(value: unknown): SaveEndlessProgress | undefined {
  if (!isRecord(value)) return undefined;
  const anchorIn = isRecord(value.anchor) ? value.anchor : null;
  if (!anchorIn) return undefined;
  const s = finite(value.s);
  const lateral = finite(value.lateral);
  const ax = finite(anchorIn.x);
  const ay = finite(anchorIn.y);
  const az = finite(anchorIn.z);
  const heading = finite(anchorIn.heading);
  const anchorS = finite(anchorIn.s);
  if (
    s === null ||
    lateral === null ||
    ax === null ||
    ay === null ||
    az === null ||
    heading === null ||
    anchorS === null
  ) {
    return undefined;
  }
  // The anchor is sampled at the save point; reject a tampered pair that
  // would force the loader to integrate millions of kilometres.
  if (Math.abs(anchorS - s) > 5000) return undefined;
  return {
    s: clamp(s, -ENDLESS_S_LIMIT, ENDLESS_S_LIMIT),
    lateral: clamp(lateral, -ENDLESS_LATERAL_LIMIT, ENDLESS_LATERAL_LIMIT),
    anchor: {
      x: clamp(ax, -20_000_000, 20_000_000),
      y: clamp(ay, -10_000, 10_000),
      z: clamp(az, -20_000_000, 20_000_000),
      heading,
      s: clamp(anchorS, -ENDLESS_S_LIMIT, ENDLESS_S_LIMIT),
    },
  };
}

/** Validate v1 or v2 payloads and return a normalized v2 save. */
function sanitizeSave(input: unknown, now: number, clampLowHp: boolean): SaveData | null {
  if (!isRecord(input)) return null;
  const version = input.version;
  if (version !== 1 && version !== 2) return null;
  const player = isRecord(input.player) ? input.player : null;
  if (!player) return null;
  const position = readPosition(player.position);
  const quaternion = readQuaternion(player.quaternion);
  if (!position || !quaternion) return null;

  const stats = isRecord(input.stats) ? input.stats : {};
  const savedAt = finite(input.savedAt);
  const timeOfDay = finite(input.timeOfDay);
  const endless = readEndless(input.endless);

  const vehicleId: VehicleId = version === 2 ? clampVehicleId(input.vehicleId, DEFAULT_VEHICLE_ID) : DEFAULT_VEHICLE_ID;
  const spec = specOf(vehicleId);
  const paint = version === 2 ? sanitizePaint(input.paint, spec.defaultPaint) : spec.defaultPaint;

  const rawHp = version === 2 ? finite(input.hp) : null;
  const maxHp = spec.maxHp;
  let hp = rawHp === null ? maxHp : clamp(rawHp, 0, maxHp);
  // Wrecked cars are never valid saves: reject so Continue falls back to the
  // previous healthy save instead of loading a dead car.
  if (version === 2 && rawHp !== null && hp <= 0) return null;
  if (clampLowHp) {
    hp = Math.max(hp, Math.ceil(maxHp * MIN_LOAD_HP_FRACTION));
  }
  if (hp <= 0) hp = maxHp;
  hp = clamp(hp, 1, maxHp);

  const data: SaveData = {
    version: 2,
    savedAt: savedAt ?? now,
    player: { position, quaternion },
    timeOfDay: wrapHours(timeOfDay ?? DEFAULT_TIME_OF_DAY),
    stats: {
      distanceKm: readNonNegative(stats.distanceKm),
      topSpeedKph: readNonNegative(stats.topSpeedKph),
      driftScore: readNonNegative(stats.driftScore),
    },
    vehicleId,
    paint,
    hp,
    cameraMode: version === 2 ? readCameraMode(input.cameraMode) : 'chase',
    playerName: version === 2 ? sanitizePlayerName(input.playerName) : '',
  };
  if (version === 2) {
    const room = sanitizeRoomCode(input.lastRoom);
    if (room) data.lastRoom = room;
  }
  if (endless) data.endless = endless;
  return data;
}

function sanitizeSettings(input: unknown): GameSettings {
  const record = isRecord(input) ? input : {};
  const quality =
    record.quality === 'low' || record.quality === 'high'
      ? record.quality
      : DEFAULT_SETTINGS.quality;
  const volume = finite(record.volume);
  const steer = finite(record.steerSensitivity);
  const dayCycle = finite(record.dayCycleMinutes);
  const fov = finite(record.fov);
  const shake = finite(record.cameraShake);
  const shakeFlag = record.driverShake ?? record.firstPersonShake;

  return {
    quality,
    volume: volume === null ? DEFAULT_SETTINGS.volume : clamp(volume, 0, 1),
    muted: typeof record.muted === 'boolean' ? record.muted : DEFAULT_SETTINGS.muted,
    steerSensitivity:
      steer === null ? DEFAULT_SETTINGS.steerSensitivity : clamp(steer, 0.5, 1.5),
    dayCycleMinutes:
      dayCycle === null ? DEFAULT_SETTINGS.dayCycleMinutes : clamp(dayCycle, 0, 120),
    fov: fov === null ? DEFAULT_SETTINGS.fov : clamp(fov, 50, 85),
    cameraShake:
      shake === null ? DEFAULT_SETTINGS.cameraShake : clamp(shake, 0, 1),
    cameraMode: readCameraMode(record.cameraMode, DEFAULT_SETTINGS.cameraMode ?? 'chase'),
    driverShake:
      typeof shakeFlag === 'boolean' ? shakeFlag : DEFAULT_SETTINGS.driverShake ?? true,
    speedUnits: record.speedUnits === 'mph' ? 'mph' : 'kph',
  };
}

function sanitizeRecords(input: unknown): CircuitRecords {
  const record = isRecord(input) ? input : {};
  const validTime = (value: unknown): number | null => {
    const n = finite(value);
    return n !== null && n >= 3 && n <= 3600 ? n : null;
  };
  return {
    bestLap: validTime(record.bestLap),
    bestTotal: validTime(record.bestTotal),
  };
}

export class SaveSystem {
  private readonly memory = new Map<string, string>();
  private storageProbed = false;
  private storage: Storage | null = null;

  /**
   * Load and validate the v2 save, migrating v1 if needed and writing v2.
   * Returns null for missing/corrupt data. HP below 25% is clamped up on load;
   * wrecked saves are rejected.
   */
  load(): SaveData | null {
    const rawV2 = this.readRaw(SAVE_KEY);
    if (rawV2 !== null) {
      try {
        const parsed = sanitizeSave(JSON.parse(rawV2), Date.now(), true);
        if (parsed) return parsed;
      } catch {
        /* fall through to v1 migration */
      }
    }
    const rawV1 = this.readRaw(SAVE_KEY_V1);
    if (rawV1 === null) return null;
    try {
      const migrated = sanitizeSave(JSON.parse(rawV1), Date.now(), true);
      if (!migrated) return null;
      // Keep v1 in place until the v2 write succeeds.
      this.writeRaw(SAVE_KEY, JSON.stringify(migrated));
      return migrated;
    } catch {
      return null;
    }
  }

  /**
   * Validate and persist a v2 save. Refuses to persist a wrecked car (hp <= 0);
   * missing v2 fields default from the selected vehicle. Never throws.
   */
  save(data: SaveInput): boolean {
    try {
      const now = Date.now();
      const vehicleId = clampVehicleId(data.vehicleId, DEFAULT_VEHICLE_ID);
      const spec = specOf(vehicleId);
      const hpRaw = data.hp === undefined ? spec.maxHp : data.hp;
      if (!Number.isFinite(hpRaw) || hpRaw <= 0) return false;
      const merged = {
        ...data,
        vehicleId,
        paint: data.paint === undefined ? spec.defaultPaint : data.paint,
        hp: hpRaw,
        cameraMode: data.cameraMode ?? 'chase',
        playerName: data.playerName ?? '',
      };
      const payload = sanitizeSave({ ...merged, version: 2, savedAt: now }, now, false);
      if (!payload) return false;
      // Do not clamp healthy saves upward; keep the player's real HP.
      return this.writeRaw(SAVE_KEY, JSON.stringify(payload));
    } catch {
      return false;
    }
  }

  /** Remove only the world save (v1 + v2); settings are left untouched. */
  clear(): void {
    this.removeRaw(SAVE_KEY);
    this.removeRaw(SAVE_KEY_V1);
  }

  hasSave(): boolean {
    return this.load() !== null;
  }

  /** Validated save as JSON text for copy/export, or null if none exists. */
  exportSave(): string | null {
    const data = this.load();
    if (!data) return null;
    try {
      return JSON.stringify(data);
    } catch {
      return null;
    }
  }

  /** Validate and import JSON produced by `exportSave()` (v1 or v2). */
  importSave(json: string): boolean {
    if (typeof json !== 'string' || json.length === 0) return false;
    try {
      const payload = sanitizeSave(JSON.parse(json), Date.now(), false);
      if (!payload) return false;
      return this.writeRaw(SAVE_KEY, JSON.stringify(payload));
    } catch {
      return false;
    }
  }

  /** Load circuit Time Trial records (best lap / best total). */
  loadCircuitRecords(): CircuitRecords {
    const raw = this.readRaw(CIRCUIT_KEY);
    if (raw === null) return { bestLap: null, bestTotal: null };
    try {
      return sanitizeRecords(JSON.parse(raw));
    } catch {
      return { bestLap: null, bestTotal: null };
    }
  }

  /** Persist circuit records; invalid values clear that record. Never throws. */
  saveCircuitRecords(records: CircuitRecords): boolean {
    try {
      const clean = sanitizeRecords(records);
      return this.writeRaw(CIRCUIT_KEY, JSON.stringify(clean));
    } catch {
      return false;
    }
  }

  /** Load settings, filling missing fields from defaults and clamping ranges. */
  loadSettings(): GameSettings | null {
    const raw = this.readRaw(SETTINGS_KEY);
    if (raw === null) return null;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!isRecord(parsed)) return null;
      return sanitizeSettings(parsed);
    } catch {
      return null;
    }
  }

  /** Validate, fill defaults and persist settings. Never throws. */
  saveSettings(settings: GameSettings): void {
    try {
      this.writeRaw(SETTINGS_KEY, JSON.stringify(sanitizeSettings(settings)));
    } catch {
      /* ignore */
    }
  }

  /**
   * Resolve localStorage lazily (access can throw in private mode). Reads and
   * writes are guarded individually, and the in-memory mirror keeps the
   * session working when storage is missing or read-only.
   */
  private getStorage(): Storage | null {
    if (this.storageProbed) return this.storage;
    this.storageProbed = true;
    try {
      this.storage = typeof window !== 'undefined' ? window.localStorage : null;
    } catch {
      this.storage = null;
    }
    return this.storage;
  }

  private readRaw(key: string): string | null {
    const cached = this.memory.get(key);
    if (cached !== undefined) return cached;
    const storage = this.getStorage();
    if (!storage) return null;
    try {
      return storage.getItem(key);
    } catch {
      return null;
    }
  }

  private writeRaw(key: string, value: string): boolean {
    this.memory.set(key, value);
    const storage = this.getStorage();
    if (!storage) return true;
    try {
      storage.setItem(key, value);
    } catch {
      /* quota/private mode: the memory mirror keeps this session saving */
    }
    return true;
  }

  private removeRaw(key: string): void {
    this.memory.delete(key);
    const storage = this.getStorage();
    if (!storage) return;
    try {
      storage.removeItem(key);
    } catch {
      /* ignore */
    }
  }
}
