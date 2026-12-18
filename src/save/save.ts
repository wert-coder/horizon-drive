import type { GameSettings } from '../core/types';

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

export interface SaveData {
  version: 1;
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
  /** Present when the save was taken on the endless highway. */
  endless?: SaveEndlessProgress;
}

const SAVE_KEY = 'horizon-drive.save.v1';
const SETTINGS_KEY = 'horizon-drive.settings.v1';
const WORLD_LIMIT = 2500;
const ENDLESS_S_LIMIT = 10_000_000;
const ENDLESS_LATERAL_LIMIT = 60;
const DEFAULT_TIME_OF_DAY = 10.5;

const DEFAULT_SETTINGS: Readonly<GameSettings> = {
  quality: 'high',
  volume: 0.7,
  muted: false,
  steerSensitivity: 1,
  dayCycleMinutes: 24,
  fov: 62,
  cameraShake: 0.6,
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

function sanitizeSave(input: unknown, now: number): SaveData | null {
  if (!isRecord(input) || input.version !== 1) return null;
  const player = isRecord(input.player) ? input.player : null;
  if (!player) return null;
  const position = readPosition(player.position);
  const quaternion = readQuaternion(player.quaternion);
  if (!position || !quaternion) return null;

  const stats = isRecord(input.stats) ? input.stats : {};
  const savedAt = finite(input.savedAt);
  const timeOfDay = finite(input.timeOfDay);
  const endless = readEndless(input.endless);

  const data: SaveData = {
    version: 1,
    savedAt: savedAt ?? now,
    player: { position, quaternion },
    timeOfDay: wrapHours(timeOfDay ?? DEFAULT_TIME_OF_DAY),
    stats: {
      distanceKm: readNonNegative(stats.distanceKm),
      topSpeedKph: readNonNegative(stats.topSpeedKph),
      driftScore: readNonNegative(stats.driftScore),
    },
  };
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
  };
}

export class SaveSystem {
  private readonly memory = new Map<string, string>();
  private storageProbed = false;
  private storage: Storage | null = null;

  /** Load and validate the v1 save. Returns null for missing/corrupt data. */
  load(): SaveData | null {
    const raw = this.readRaw(SAVE_KEY);
    if (raw === null) return null;
    try {
      return sanitizeSave(JSON.parse(raw), Date.now());
    } catch {
      return null;
    }
  }

  /** Validate and persist a v1 save. Never throws. */
  save(data: Omit<SaveData, 'version' | 'savedAt'>): boolean {
    try {
      const now = Date.now();
      const payload = sanitizeSave({ ...data, version: 1, savedAt: now }, now);
      if (!payload) return false;
      return this.writeRaw(SAVE_KEY, JSON.stringify(payload));
    } catch {
      return false;
    }
  }

  /** Remove only the world save; settings are left untouched. */
  clear(): void {
    this.removeRaw(SAVE_KEY);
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

  /** Validate and import JSON produced by `exportSave()` (or a compatible v1). */
  importSave(json: string): boolean {
    if (typeof json !== 'string' || json.length === 0) return false;
    try {
      const payload = sanitizeSave(JSON.parse(json), Date.now());
      if (!payload) return false;
      return this.writeRaw(SAVE_KEY, JSON.stringify(payload));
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
