/**
 * Shared environment contract for the Surroundings Overhaul (SO-01).
 *
 * Pure, dependency-free, deterministic. Usable from client and Node QA
 * (no `three`/DOM imports). All samplers write into caller-owned outputs so
 * frame/update paths can stay allocation-free.
 *
 * Phase 1 (SO-01): Endless Highway only — `temperate` baseline 0–800 m,
 * smooth 280 m blend to `city` over 800–1080 m, `city` thereafter.
 * Road geometry/profile/collisions stay untouched by this module.
 */

export type EnvironmentId =
  | 'temperate'
  | 'suburbs'
  | 'city'
  | 'forest'
  | 'mountains'
  | 'coast'
  | 'desert'
  | 'farmland';

/** Stable order used by weight arrays and hashes. */
export const ENVIRONMENT_IDS: readonly EnvironmentId[] = [
  'temperate',
  'suburbs',
  'city',
  'forest',
  'mountains',
  'coast',
  'desert',
  'farmland',
] as const;

export const ENV_COUNT = ENVIRONMENT_IDS.length;

const ENV_INDEX: Record<EnvironmentId, number> = {
  temperate: 0,
  suburbs: 1,
  city: 2,
  forest: 3,
  mountains: 4,
  coast: 5,
  desert: 6,
  farmland: 7,
};

export function envIndex(id: EnvironmentId): number {
  return ENV_INDEX[id];
}

export function envId(index: number): EnvironmentId {
  return ENVIRONMENT_IDS[index] ?? 'temperate';
}

/** Fixed, committed seed for route/cell hashing. Never Math.random/Date.now. */
export const ENV_SEED = 0x48445256;

export interface EnvironmentWeights {
  /** Fixed-length weights indexed by ENVIRONMENT_IDS order; sums to 1. */
  readonly w: Float32Array;
  /** Indices with w > threshold, dominant first (max 3). */
  readonly active: Int8Array;
  count: number;
  dominant: EnvironmentId;
}

export function createEnvironmentWeights(): EnvironmentWeights {
  const w = new Float32Array(ENV_COUNT);
  w[ENV_INDEX.temperate] = 1;
  const active = new Int8Array(3);
  active[0] = ENV_INDEX.temperate;
  active[1] = -1;
  active[2] = -1;
  return { w, active, count: 1, dominant: 'temperate' };
}

function resetWeights(out: EnvironmentWeights): void {
  out.w.fill(0);
  out.active[0] = -1;
  out.active[1] = -1;
  out.active[2] = -1;
  out.count = 0;
  out.dominant = 'temperate';
}

function finalizeWeights(out: EnvironmentWeights): EnvironmentWeights {
  // Normalise defensively (samplers should already sum to 1).
  let sum = 0;
  for (let i = 0; i < ENV_COUNT; i++) sum += out.w[i];
  if (sum <= 1e-9) {
    resetWeights(out);
    out.w[ENV_INDEX.temperate] = 1;
    out.active[0] = ENV_INDEX.temperate;
    out.count = 1;
    out.dominant = 'temperate';
    return out;
  }
  const inv = 1 / sum;
  for (let i = 0; i < ENV_COUNT; i++) out.w[i] *= inv;

  // Pick up to 3 active indices (dominant first) by linear scan.
  let a = -1;
  let b = -1;
  let c = -1;
  let wa = 0;
  let wb = 0;
  let wc = 0;
  for (let i = 0; i < ENV_COUNT; i++) {
    const v = out.w[i];
    if (v <= 0.0005) continue;
    if (v > wa) {
      c = b;
      wc = wb;
      b = a;
      wb = wa;
      a = i;
      wa = v;
    } else if (v > wb) {
      c = b;
      wc = wb;
      b = i;
      wb = v;
    } else if (v > wc) {
      c = i;
      wc = v;
    }
  }
  out.active[0] = a;
  out.active[1] = b;
  out.active[2] = c;
  out.count = (a >= 0 ? 1 : 0) + (b >= 0 ? 1 : 0) + (c >= 0 ? 1 : 0);
  out.dominant = envId(a >= 0 ? a : ENV_INDEX.temperate);
  return out;
}

export function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

export function smoothstep01(t: number): number {
  const x = clamp01(t);
  return x * x * (3 - 2 * x);
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function hexToRgb(hex: number): [number, number, number] {
  return [((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255];
}

function rgbToHex(r: number, g: number, b: number): number {
  const ri = Math.max(0, Math.min(255, Math.round(r * 255)));
  const gi = Math.max(0, Math.min(255, Math.round(g * 255)));
  const bi = Math.max(0, Math.min(255, Math.round(b * 255)));
  return (ri << 16) | (gi << 8) | bi;
}

export function lerpHex(a: number, b: number, t: number): number {
  const [ar, ag, ab] = hexToRgb(a);
  const [br, bg, bb] = hexToRgb(b);
  return rgbToHex(lerp(ar, br, t), lerp(ag, bg, t), lerp(ab, bb, t));
}

export interface EnvironmentPalette {
  /** Ground/terrain tint multipliers (sRGB hex). */
  groundGrassDark: number;
  groundGrassLight: number;
  groundGrassDry: number;
  groundDirt: number;
  groundRockDark: number;
  groundRockLight: number;
  /** Road shoulder/gravel/verge tint. */
  shoulder: number;
  /** Sky/fog atmosphere multipliers (applied to sky key colours). */
  skyZenithMul: number;
  skyHorizonMul: number;
  skyFogMul: number;
  /** Fog density multiplier, clamped by runtime so visibility never jumps. */
  fogDensityMul: number;
  /** Cloud colour tint multipliers. */
  cloudLitMul: number;
  cloudShadeMul: number;
  /** Minimap region tint (sRGB hex) and alpha 0..1. */
  mapTint: number;
  mapTintAlpha: number;
}

export interface EnvironmentDef {
  id: EnvironmentId;
  label: string;
  palette: EnvironmentPalette;
}

const TEMPERATE: EnvironmentPalette = {
  groundGrassDark: 0x33512a,
  groundGrassLight: 0x7f9450,
  groundGrassDry: 0xa39a5e,
  groundDirt: 0x8a7350,
  groundRockDark: 0x5d5a54,
  groundRockLight: 0x9a958a,
  shoulder: 0x8d8a7d,
  skyZenithMul: 0xffffff,
  skyHorizonMul: 0xffffff,
  skyFogMul: 0xffffff,
  fogDensityMul: 1,
  cloudLitMul: 0xffffff,
  cloudShadeMul: 0xffffff,
  mapTint: 0x7a9a58,
  mapTintAlpha: 0.0, // baseline: no overlay
};

// Phase 1 city: cooler concrete/steel, muted ground, slightly hazier.
const CITY: EnvironmentPalette = {
  groundGrassDark: 0x3f4a3f,
  groundGrassLight: 0x7a8472,
  groundGrassDry: 0x9a9688,
  groundDirt: 0x7a7670,
  groundRockDark: 0x646668,
  groundRockLight: 0xa6a8aa,
  shoulder: 0x8a8c90,
  skyZenithMul: 0xdce6f2,
  skyHorizonMul: 0xd8dde6,
  skyFogMul: 0xc8d2dc,
  fogDensityMul: 1.12,
  cloudLitMul: 0xe8edf2,
  cloudShadeMul: 0xb8c2cc,
  mapTint: 0x8a96a6,
  mapTintAlpha: 0.16,
};

// Placeholders for later phases (kept deterministic and distinct).
const SUBURBS: EnvironmentPalette = {
  groundGrassDark: 0x3a5a32,
  groundGrassLight: 0x8ea86a,
  groundGrassDry: 0xb1a86d,
  groundDirt: 0x96836a,
  groundRockDark: 0x6a6660,
  groundRockLight: 0xa8a298,
  shoulder: 0x9a968f,
  skyZenithMul: 0xf4f4ee,
  skyHorizonMul: 0xfff2e2,
  skyFogMul: 0xf0e8dc,
  fogDensityMul: 1.02,
  cloudLitMul: 0xfff8ee,
  cloudShadeMul: 0xd6d0c8,
  mapTint: 0x96b07a,
  mapTintAlpha: 0.1,
};

const FOREST: EnvironmentPalette = {
  groundGrassDark: 0x264020,
  groundGrassLight: 0x5f7a42,
  groundGrassDry: 0x7f7a4a,
  groundDirt: 0x6e5a42,
  groundRockDark: 0x4e4d48,
  groundRockLight: 0x7f7d76,
  shoulder: 0x6f6a5a,
  skyZenithMul: 0xd8ece0,
  skyHorizonMul: 0xd4e2d6,
  skyFogMul: 0xc8d8cc,
  fogDensityMul: 1.1,
  cloudLitMul: 0xe6efe8,
  cloudShadeMul: 0xaebbb2,
  mapTint: 0x4f7a48,
  mapTintAlpha: 0.16,
};

const MOUNTAINS: EnvironmentPalette = {
  groundGrassDark: 0x465044,
  groundGrassLight: 0x7e8a76,
  groundGrassDry: 0xa7a38f,
  groundDirt: 0x7a7268,
  groundRockDark: 0x666a70,
  groundRockLight: 0xb2b6bc,
  shoulder: 0x8b8d90,
  skyZenithMul: 0xe8f0ff,
  skyHorizonMul: 0xe6edf8,
  skyFogMul: 0xd8e4f0,
  fogDensityMul: 0.96,
  cloudLitMul: 0xf4f8ff,
  cloudShadeMul: 0xc4ceda,
  mapTint: 0x98a4b0,
  mapTintAlpha: 0.14,
};

const COAST: EnvironmentPalette = {
  groundGrassDark: 0x446046,
  groundGrassLight: 0x8aa06a,
  groundGrassDry: 0xc0b07a,
  groundDirt: 0xa08a68,
  groundRockDark: 0x6a6760,
  groundRockLight: 0xb0a89a,
  shoulder: 0xa59d8a,
  skyZenithMul: 0xeaf6ff,
  skyHorizonMul: 0xf2fbff,
  skyFogMul: 0xdceef6,
  fogDensityMul: 0.98,
  cloudLitMul: 0xf8fdff,
  cloudShadeMul: 0xc8d8e4,
  mapTint: 0x78b8c8,
  mapTintAlpha: 0.14,
};

const DESERT: EnvironmentPalette = {
  groundGrassDark: 0x7a6640,
  groundGrassLight: 0xc8a868,
  groundGrassDry: 0xd8bf84,
  groundDirt: 0xb89062,
  groundRockDark: 0x8a6a56,
  groundRockLight: 0xd0b090,
  shoulder: 0xb8a07a,
  skyZenithMul: 0xfff2de,
  skyHorizonMul: 0xffe8c8,
  skyFogMul: 0xf2dcc0,
  fogDensityMul: 1.0,
  cloudLitMul: 0xfff4e2,
  cloudShadeMul: 0xe0cdb4,
  mapTint: 0xd0b078,
  mapTintAlpha: 0.14,
};

const FARMLAND: EnvironmentPalette = {
  groundGrassDark: 0x4a6432,
  groundGrassLight: 0x92a454,
  groundGrassDry: 0xc0aa60,
  groundDirt: 0x96744a,
  groundRockDark: 0x6a5e50,
  groundRockLight: 0xa89a84,
  shoulder: 0x9a8a6e,
  skyZenithMul: 0xf6f4e8,
  skyHorizonMul: 0xfff2d8,
  skyFogMul: 0xeee4cc,
  fogDensityMul: 1.0,
  cloudLitMul: 0xfff8ea,
  cloudShadeMul: 0xd8ccb4,
  mapTint: 0xa8b86a,
  mapTintAlpha: 0.12,
};

export const ENVIRONMENTS: Record<EnvironmentId, EnvironmentDef> = {
  temperate: { id: 'temperate', label: 'Temperate', palette: TEMPERATE },
  suburbs: { id: 'suburbs', label: 'Suburbs', palette: SUBURBS },
  city: { id: 'city', label: 'City', palette: CITY },
  forest: { id: 'forest', label: 'Forest', palette: FOREST },
  mountains: { id: 'mountains', label: 'Mountains', palette: MOUNTAINS },
  coast: { id: 'coast', label: 'Coast', palette: COAST },
  desert: { id: 'desert', label: 'Desert', palette: DESERT },
  farmland: { id: 'farmland', label: 'Farmland', palette: FARMLAND },
};

export function paletteFor(id: EnvironmentId): EnvironmentPalette {
  return ENVIRONMENTS[id].palette;
}

function mixChannel(acc: number, hex: number, shift: number, t: number): number {
  return acc + ((hex >> shift) & 255) * t;
}
function packRgb(r: number, g: number, b: number): number {
  const ri = Math.max(0, Math.min(255, Math.round(r)));
  const gi = Math.max(0, Math.min(255, Math.round(g)));
  const bi = Math.max(0, Math.min(255, Math.round(b)));
  return (ri << 16) | (gi << 8) | bi;
}

export function blendPalettes(weights: EnvironmentWeights): EnvironmentPalette {
  // Fast path for a single dominant environment.
  if (weights.count <= 1) return paletteFor(weights.dominant);
  let ggDr = 0, ggDg = 0, ggDb = 0;
  let ggLr = 0, ggLg = 0, ggLb = 0;
  let gdR = 0, gdG = 0, gdB = 0;
  let diR = 0, diG = 0, diB = 0;
  let rkDr = 0, rkDg = 0, rkDb = 0;
  let rkLr = 0, rkLg = 0, rkLb = 0;
  let shR = 0, shG = 0, shB = 0;
  let szR = 0, szG = 0, szB = 0;
  let shzR = 0, shzG = 0, shzB = 0;
  let sfR = 0, sfG = 0, sfB = 0;
  let clR = 0, clG = 0, clB = 0;
  let csR = 0, csG = 0, csB = 0;
  let mtR = 0, mtG = 0, mtB = 0;
  let fogDensityMul = 0;
  let mapTintAlpha = 0;
  for (let n = 0; n < weights.count; n++) {
    const idx = weights.active[n];
    if (idx < 0) continue;
    const t = weights.w[idx];
    if (t <= 0) continue;
    const p = paletteFor(envId(idx));
    ggDr = mixChannel(ggDr, p.groundGrassDark, 16, t); ggDg = mixChannel(ggDg, p.groundGrassDark, 8, t); ggDb = mixChannel(ggDb, p.groundGrassDark, 0, t);
    ggLr = mixChannel(ggLr, p.groundGrassLight, 16, t); ggLg = mixChannel(ggLg, p.groundGrassLight, 8, t); ggLb = mixChannel(ggLb, p.groundGrassLight, 0, t);
    gdR = mixChannel(gdR, p.groundGrassDry, 16, t); gdG = mixChannel(gdG, p.groundGrassDry, 8, t); gdB = mixChannel(gdB, p.groundGrassDry, 0, t);
    diR = mixChannel(diR, p.groundDirt, 16, t); diG = mixChannel(diG, p.groundDirt, 8, t); diB = mixChannel(diB, p.groundDirt, 0, t);
    rkDr = mixChannel(rkDr, p.groundRockDark, 16, t); rkDg = mixChannel(rkDg, p.groundRockDark, 8, t); rkDb = mixChannel(rkDb, p.groundRockDark, 0, t);
    rkLr = mixChannel(rkLr, p.groundRockLight, 16, t); rkLg = mixChannel(rkLg, p.groundRockLight, 8, t); rkLb = mixChannel(rkLb, p.groundRockLight, 0, t);
    shR = mixChannel(shR, p.shoulder, 16, t); shG = mixChannel(shG, p.shoulder, 8, t); shB = mixChannel(shB, p.shoulder, 0, t);
    szR = mixChannel(szR, p.skyZenithMul, 16, t); szG = mixChannel(szG, p.skyZenithMul, 8, t); szB = mixChannel(szB, p.skyZenithMul, 0, t);
    shzR = mixChannel(shzR, p.skyHorizonMul, 16, t); shzG = mixChannel(shzG, p.skyHorizonMul, 8, t); shzB = mixChannel(shzB, p.skyHorizonMul, 0, t);
    sfR = mixChannel(sfR, p.skyFogMul, 16, t); sfG = mixChannel(sfG, p.skyFogMul, 8, t); sfB = mixChannel(sfB, p.skyFogMul, 0, t);
    clR = mixChannel(clR, p.cloudLitMul, 16, t); clG = mixChannel(clG, p.cloudLitMul, 8, t); clB = mixChannel(clB, p.cloudLitMul, 0, t);
    csR = mixChannel(csR, p.cloudShadeMul, 16, t); csG = mixChannel(csG, p.cloudShadeMul, 8, t); csB = mixChannel(csB, p.cloudShadeMul, 0, t);
    mtR = mixChannel(mtR, p.mapTint, 16, t); mtG = mixChannel(mtG, p.mapTint, 8, t); mtB = mixChannel(mtB, p.mapTint, 0, t);
    fogDensityMul += p.fogDensityMul * t;
    mapTintAlpha += p.mapTintAlpha * t;
  }
  return {
    groundGrassDark: packRgb(ggDr, ggDg, ggDb),
    groundGrassLight: packRgb(ggLr, ggLg, ggLb),
    groundGrassDry: packRgb(gdR, gdG, gdB),
    groundDirt: packRgb(diR, diG, diB),
    groundRockDark: packRgb(rkDr, rkDg, rkDb),
    groundRockLight: packRgb(rkLr, rkLg, rkLb),
    shoulder: packRgb(shR, shG, shB),
    skyZenithMul: packRgb(szR, szG, szB),
    skyHorizonMul: packRgb(shzR, shzG, shzB),
    skyFogMul: packRgb(sfR, sfG, sfB),
    fogDensityMul,
    cloudLitMul: packRgb(clR, clG, clB),
    cloudShadeMul: packRgb(csR, csG, csB),
    mapTint: packRgb(mtR, mtG, mtB),
    mapTintAlpha,
  };
}

// ---------------------------------------------------------------------------
// Route sampling (Phase 1: Endless Highway — temperate 0–800m, blend 280m, city)
// ---------------------------------------------------------------------------

export interface RouteSegment {
  env: EnvironmentId;
  startS: number;
  endS: number; // exclusive except last
}

export interface EnvironmentTrack {
  id: string;
  /** Ordered segments covering the route in arc-metre space. */
  segments: readonly RouteSegment[];
  /** Blend length in metres centred on each boundary. */
  blendMeters: number;
}

export const ENDLESS_BLEND_METERS = 280;
export const ENDLESS_TEMPERATE_END = 800;
export const ENDLESS_CITY_START = 800;

export const ENDLESS_PHASE1_TRACK: EnvironmentTrack = {
  id: 'endless-phase1',
  blendMeters: ENDLESS_BLEND_METERS,
  segments: [
    { env: 'temperate', startS: 0, endS: ENDLESS_CITY_START },
    // Phase 1: city holds after the blend. Use a very large end sentinel.
    { env: 'city', startS: ENDLESS_CITY_START, endS: 1_000_000_000 },
  ],
};

/**
 * Sample environment weights for a linear route at arc distance `s`.
 * Writes into `out` (no allocation). Deterministic and smooth.
 *
 * Phase 1 contract (Endless): temperate 0–800 m, 280 m blend 800–1080 m,
 * then city. For a boundary at segment.startS, the blend occupies
 * [startS, startS + blendMeters] (ramp from previous -> current).
 */
export function sampleRouteWeights(
  track: EnvironmentTrack,
  s: number,
  out: EnvironmentWeights,
): EnvironmentWeights {
  resetWeights(out);
  const dist = Number.isFinite(s) ? s : 0;
  const segs = track.segments;
  if (segs.length === 0) {
    out.w[ENV_INDEX.temperate] = 1;
    return finalizeWeights(out);
  }
  const blend = Math.max(0, track.blendMeters);

  // Base segment by distance.
  let idx = segs.length - 1;
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    if (dist < seg.endS || i === segs.length - 1) {
      idx = i;
      break;
    }
  }
  const cur = segs[idx];
  out.w[ENV_INDEX[cur.env]] = 1;

  // Blend at current segment start: [startS, startS + blend] goes prev->cur.
  if (blend > 0 && idx > 0) {
    const start = cur.startS;
    if (dist >= start && dist <= start + blend) {
      const t = smoothstep01((dist - start) / blend); // 0 prev, 1 cur
      const prev = segs[idx - 1];
      out.w[ENV_INDEX[cur.env]] = t;
      out.w[ENV_INDEX[prev.env]] = (out.w[ENV_INDEX[prev.env]] ?? 0) + (1 - t);
    }
  }
  // Blend at next segment start while still in current segment.
  if (blend > 0 && idx < segs.length - 1) {
    const next = segs[idx + 1];
    const start = next.startS;
    if (dist >= start && dist <= start + blend) {
      const t = smoothstep01((dist - start) / blend); // 0 cur, 1 next
      out.w[ENV_INDEX[next.env]] = (out.w[ENV_INDEX[next.env]] ?? 0) + t;
      out.w[ENV_INDEX[cur.env]] = 1 - t;
    }
  }

  return finalizeWeights(out);
}

/** Convenience: Phase 1 Endless sampler. */
export function sampleEndlessPhase1Weights(s: number, out: EnvironmentWeights): EnvironmentWeights {
  return sampleRouteWeights(ENDLESS_PHASE1_TRACK, s, out);
}

export interface EndlessEnvironmentDebug {
  id: string;
  s: number;
  dominant: EnvironmentId;
  weights: Record<string, number>;
  blendMeters: number;
}

export function debugEndlessPhase1(s: number): EndlessEnvironmentDebug {
  const out = createEnvironmentWeights();
  sampleEndlessPhase1Weights(s, out);
  const weights: Record<string, number> = {};
  for (let i = 0; i < out.count; i++) {
    const idx = out.active[i];
    if (idx < 0) continue;
    weights[envId(idx)] = +out.w[idx].toFixed(4);
  }
  return { id: ENDLESS_PHASE1_TRACK.id, s, dominant: out.dominant, weights, blendMeters: ENDLESS_PHASE1_TRACK.blendMeters };
}

// Deterministic hash for cell/prop variation (integer math).
export function hash32(n: number): number {
  let h = (n ^ ENV_SEED) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
  h = (h ^ (h >>> 16)) >>> 0;
  return h;
}

export function hash01(n: number): number {
  return hash32(n) / 4294967296;
}

export function hash2i(ix: number, iz: number): number {
  return hash32((Math.imul(ix | 0, 73856093) ^ Math.imul(iz | 0, 19349663)) | 0);
}

export function hash2f(ix: number, iz: number): number {
  return hash2i(ix, iz) / 4294967296;
}
