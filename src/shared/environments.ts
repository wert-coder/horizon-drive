/**
 * Shared environment contract for the Surroundings Overhaul (SO-01/SO-02).
 *
 * Pure, dependency-free, deterministic. Usable from client and Node QA
 * (no `three`/DOM imports). All samplers write into caller-owned outputs so
 * frame/update paths can stay allocation-free.
 *
 * Phase 1 (SO-01): Endless Highway `temperate` 0–800 m, smooth 280 m blend
 * to `city` over 800–1080 m, then the seeded full roster deck (SO-02) with
 * adjacency-filtered blocks (1.2–2.4 km) and 280 m blends at every boundary.
 * The Phase 1 track/sampler exports remain for compatibility and QA.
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

// Full roster palettes (tuned deterministic, distinct per environment).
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

/** Mutable palette template (reused by allocation-free runtime updates). */
export function createEnvironmentPalette(): EnvironmentPalette {
  return { ...TEMPERATE };
}

/**
 * Blend active environment palettes into a caller-owned palette object.
 * Allocation-free; returns `out` for convenience.
 */
export function blendPalettesInto(
  weights: EnvironmentWeights,
  out: EnvironmentPalette,
): EnvironmentPalette {
  // Fast path for a single dominant environment.
  if (weights.count <= 1) {
    const p = paletteFor(weights.dominant);
    out.groundGrassDark = p.groundGrassDark;
    out.groundGrassLight = p.groundGrassLight;
    out.groundGrassDry = p.groundGrassDry;
    out.groundDirt = p.groundDirt;
    out.groundRockDark = p.groundRockDark;
    out.groundRockLight = p.groundRockLight;
    out.shoulder = p.shoulder;
    out.skyZenithMul = p.skyZenithMul;
    out.skyHorizonMul = p.skyHorizonMul;
    out.skyFogMul = p.skyFogMul;
    out.fogDensityMul = p.fogDensityMul;
    out.cloudLitMul = p.cloudLitMul;
    out.cloudShadeMul = p.cloudShadeMul;
    out.mapTint = p.mapTint;
    out.mapTintAlpha = p.mapTintAlpha;
    return out;
  }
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
  out.groundGrassDark = packRgb(ggDr, ggDg, ggDb);
  out.groundGrassLight = packRgb(ggLr, ggLg, ggLb);
  out.groundGrassDry = packRgb(gdR, gdG, gdB);
  out.groundDirt = packRgb(diR, diG, diB);
  out.groundRockDark = packRgb(rkDr, rkDg, rkDb);
  out.groundRockLight = packRgb(rkLr, rkLg, rkLb);
  out.shoulder = packRgb(shR, shG, shB);
  out.skyZenithMul = packRgb(szR, szG, szB);
  out.skyHorizonMul = packRgb(shzR, shzG, shzB);
  out.skyFogMul = packRgb(sfR, sfG, sfB);
  out.fogDensityMul = fogDensityMul;
  out.cloudLitMul = packRgb(clR, clG, clB);
  out.cloudShadeMul = packRgb(csR, csG, csB);
  out.mapTint = packRgb(mtR, mtG, mtB);
  out.mapTintAlpha = mapTintAlpha;
  return out;
}

export function blendPalettes(weights: EnvironmentWeights): EnvironmentPalette {
  return blendPalettesInto(weights, createEnvironmentPalette());
}

// ---------------------------------------------------------------------------
// Route sampling (Phase 1: Endless Highway — temperate 0–800m, blend 280m, city)
// ---------------------------------------------------------------------------

export interface RouteSegment {
  env: EnvironmentId;
  startS: number;
  endS: number; // exclusive except last
  /** Endless deck cycle index (SO-02); -1 for the fixed opening prelude. */
  cycle?: number;
  /** Endless deck block index (0 = first city block); -1 for the prelude. */
  blockIndex?: number;
}

function findSegmentIndex(segs: readonly RouteSegment[], dist: number): number {
  if (segs.length <= 1) return 0;
  let lo = 0;
  let hi = segs.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (segs[mid].startS <= dist) lo = mid;
    else hi = mid - 1;
  }
  return lo;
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

  // Base segment by distance (binary search; segments are contiguous/sorted).
  const idx = findSegmentIndex(segs, dist);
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

// ---------------------------------------------------------------------------
// SO-02: Endless full roster — seeded sensible-deck ordering
// ---------------------------------------------------------------------------

/** Endless block hold length bounds (m); every block is 1.2–2.4 km. */
export const ENDLESS_BLOCK_MIN_METERS = 1200;
export const ENDLESS_BLOCK_MAX_METERS = 2400;
/** Deck cycles precomputed once (~29.5 km minimum, covers the whole save range). */
export const ENDLESS_FULL_TRACK_CYCLES = 2048;
export const ENDLESS_FULL_TRACK_ID = 'endless-full-v1';

/**
 * Symmetric adjacency graph ("sensible order", plan §2.2 + §7):
 * - city only neighbours suburbs / farmland / forest (never mountains/desert/temperate/coast)
 * - mountains neighbours forest / suburbs / temperate / desert
 * - coast neighbours suburbs / farmland / temperate / desert
 * - desert neighbours farmland / coast / mountains / temperate / suburbs
 * - temperate is a palate cleanser anywhere except directly beside city
 * - farmland additionally neighbours suburbs / forest (dry-agricultural family)
 * The fixed SO-01 opening transition temperate -> city at 800 m is the one
 * pinned prelude exception; every deck boundary after it obeys this graph.
 */
export const ENVIRONMENT_ADJACENCY: Record<EnvironmentId, readonly EnvironmentId[]> = {
  temperate: ['suburbs', 'forest', 'mountains', 'coast', 'desert', 'farmland'],
  suburbs: ['temperate', 'city', 'forest', 'mountains', 'coast', 'desert', 'farmland'],
  city: ['suburbs', 'farmland', 'forest'],
  forest: ['temperate', 'suburbs', 'city', 'mountains', 'farmland'],
  mountains: ['temperate', 'suburbs', 'forest', 'desert'],
  coast: ['temperate', 'suburbs', 'desert', 'farmland'],
  desert: ['temperate', 'suburbs', 'mountains', 'coast', 'farmland'],
  farmland: ['temperate', 'suburbs', 'city', 'forest', 'coast', 'desert'],
};

export function areEnvironmentsAdjacent(a: EnvironmentId, b: EnvironmentId): boolean {
  if (a === b) return false;
  const list = ENVIRONMENT_ADJACENCY[a];
  for (let i = 0; i < list.length; i++) if (list[i] === b) return true;
  return false;
}

function cycleOrderingScore(cycle: number, depth: number, salt: number, idx: number): number {
  const mixed =
    Math.imul(cycle + 1, 0x9e3779b1) ^
    Math.imul(depth + 1, 0x85ebca6b) ^
    Math.imul(salt + 1, 0xc2b2ae35) ^
    Math.imul(idx + 1, 0x27d4eb2f);
  return hash32(mixed | 0);
}

/**
 * Seeded permutation of all 8 environments for one deck cycle. Consecutive
 * entries (and the first entry vs. the previous cycle's last) obey the
 * adjacency graph; no immediate repeats. Cycle 0 is pinned to start with
 * `city` so the SO-01 opening (temperate 0–800 m, 280 m blend, city holds at
 * 1080/1400 m) stays byte-compatible while the rest of the roster follows.
 */
function generateDeckCycle(cycle: number, prevEnv: EnvironmentId): EnvironmentId[] {
  const total = ENV_COUNT;
  const used = new Uint8Array(total);
  const order: EnvironmentId[] = [];
  let salt = 0;
  const dfs = (depth: number, prev: EnvironmentId): boolean => {
    if (depth === total) return true;
    const callSalt = salt++;
    let candidates: EnvironmentId[];
    if (cycle === 0 && depth === 0) {
      // Pinned opening exception: the SO-01 prelude blends temperate -> city.
      candidates = ['city'];
    } else {
      const scored: Array<{ env: EnvironmentId; score: number; idx: number }> = [];
      for (let i = 0; i < total; i++) {
        if (used[i]) continue;
        const env = ENVIRONMENT_IDS[i];
        if (!areEnvironmentsAdjacent(prev, env)) continue;
        scored.push({ env, score: cycleOrderingScore(cycle, depth, callSalt, i), idx: i });
      }
      scored.sort((a, b) => a.score - b.score || a.idx - b.idx);
      candidates = scored.map((s) => s.env);
    }
    for (let ci = 0; ci < candidates.length; ci++) {
      const cand = candidates[ci];
      const idx = ENV_INDEX[cand];
      if (used[idx]) continue;
      used[idx] = 1;
      order.push(cand);
      if (dfs(depth + 1, cand)) return true;
      used[idx] = 0;
      order.pop();
    }
    return false;
  };
  if (!dfs(0, prevEnv)) {
    throw new Error(`endless deck: no valid adjacency cycle ${cycle} after ${prevEnv}`);
  }
  return order;
}

function endlessBlockLength(blockIndex: number): number {
  const mixed = Math.imul(blockIndex + 1, 0x9e3779b1) ^ 0x51ed270b;
  const u = hash32(mixed | 0) / 4294967296;
  const steps = Math.floor((ENDLESS_BLOCK_MAX_METERS - ENDLESS_BLOCK_MIN_METERS) / 10);
  const len = ENDLESS_BLOCK_MIN_METERS + Math.floor(u * (steps + 1)) * 10;
  return Math.max(ENDLESS_BLOCK_MIN_METERS, Math.min(ENDLESS_BLOCK_MAX_METERS, len));
}

function buildEndlessFullTrack(): EnvironmentTrack {
  const segments: RouteSegment[] = [
    {
      env: 'temperate',
      startS: 0,
      endS: ENDLESS_TEMPERATE_END,
      cycle: -1,
      blockIndex: -1,
    },
  ];
  let cursor = ENDLESS_TEMPERATE_END;
  let prev: EnvironmentId = 'temperate';
  let blockIndex = 0;
  for (let cycle = 0; cycle < ENDLESS_FULL_TRACK_CYCLES; cycle++) {
    const order = generateDeckCycle(cycle, prev);
    for (let b = 0; b < order.length; b++) {
      const env = order[b];
      const len = endlessBlockLength(blockIndex);
      segments.push({
        env,
        startS: cursor,
        endS: cursor + len,
        cycle,
        blockIndex,
      });
      cursor += len;
      blockIndex++;
      prev = env;
    }
  }
  return {
    id: ENDLESS_FULL_TRACK_ID,
    blendMeters: ENDLESS_BLEND_METERS,
    segments,
  };
}

/** Deterministic full-roster Endless track (precomputed once at module load). */
export const ENDLESS_FULL_TRACK: EnvironmentTrack = buildEndlessFullTrack();

/** Sample the full-roster Endless route at arc distance `s` (allocation-free). */
export function sampleEndlessFullWeights(s: number, out: EnvironmentWeights): EnvironmentWeights {
  return sampleRouteWeights(ENDLESS_FULL_TRACK, s, out);
}

/** Segment index of the full-roster Endless route covering arc `s`. */
export function findEndlessFullSegmentIndex(s: number): number {
  return findSegmentIndex(ENDLESS_FULL_TRACK.segments, Number.isFinite(s) ? s : 0);
}

export interface EndlessFullDebug extends EndlessEnvironmentDebug {
  roster: 'full';
  cycle: number;
  blockIndex: number;
  blockStartS: number;
  blockEndS: number;
  env: EnvironmentId;
  nextEnv: EnvironmentId | null;
}

export function debugEndlessFull(s: number): EndlessFullDebug {
  const dist = Number.isFinite(s) ? s : 0;
  const out = createEnvironmentWeights();
  sampleEndlessFullWeights(dist, out);
  const weights: Record<string, number> = {};
  for (let i = 0; i < out.count; i++) {
    const idx = out.active[i];
    if (idx < 0) continue;
    weights[envId(idx)] = +out.w[idx].toFixed(4);
  }
  const segs = ENDLESS_FULL_TRACK.segments;
  const idx = findSegmentIndex(segs, dist);
  const seg = segs[idx];
  const next = idx + 1 < segs.length ? segs[idx + 1] : null;
  return {
    id: ENDLESS_FULL_TRACK.id,
    roster: 'full',
    s: dist,
    dominant: out.dominant,
    weights,
    blendMeters: ENDLESS_FULL_TRACK.blendMeters,
    cycle: seg.cycle ?? -1,
    blockIndex: seg.blockIndex ?? -1,
    blockStartS: seg.startS,
    blockEndS: seg.endS,
    env: seg.env,
    nextEnv: next ? next.env : null,
  };
}

export interface EndlessFullTrackStats {
  id: string;
  cycles: number;
  blocks: number;
  segments: number;
  totalMeters: number;
  blockMinMeters: number;
  blockMaxMeters: number;
  blendMeters: number;
}

export function endlessFullTrackStats(): EndlessFullTrackStats {
  const segs = ENDLESS_FULL_TRACK.segments;
  let blocks = 0;
  let blockMinMeters = Number.POSITIVE_INFINITY;
  let blockMaxMeters = 0;
  for (let i = 1; i < segs.length; i++) {
    const len = segs[i].endS - segs[i].startS;
    blocks++;
    if (len < blockMinMeters) blockMinMeters = len;
    if (len > blockMaxMeters) blockMaxMeters = len;
  }
  const last = segs[segs.length - 1];
  return {
    id: ENDLESS_FULL_TRACK.id,
    cycles: ENDLESS_FULL_TRACK_CYCLES,
    blocks,
    segments: segs.length,
    totalMeters: last ? last.endS : 0,
    blockMinMeters: Number.isFinite(blockMinMeters) ? blockMinMeters : 0,
    blockMaxMeters,
    blendMeters: ENDLESS_FULL_TRACK.blendMeters,
  };
}

// ---------------------------------------------------------------------------
// SO-02: Environment-specific traffic mix (plan §2.7)
// Visual variant selection only — counts, lanes, spacing, speeds, AI and
// collisions stay identical (owned by EndlessDrive/traffic, not this module).
// ---------------------------------------------------------------------------

export const TRAFFIC_BODY_TYPES = [
  'hatchback',
  'sedan',
  'pickup',
  'suv',
  'van',
  'coupe',
] as const;

export type TrafficBodyType = (typeof TRAFFIC_BODY_TYPES)[number];

export const TRAFFIC_BODY_COUNT = TRAFFIC_BODY_TYPES.length;

/**
 * Paint slot order matches CAR_PAINTS in src/vehicle/car-model.ts:
 * 0 red, 1 midnight blue, 2 pearl white, 3 obsidian, 4 titanium silver,
 * 5 signal amber, 6 british green, 7 violet.
 */
export const TRAFFIC_PAINT_SLOTS = 8;

export interface TrafficMixTable {
  /** Relative body-type weights (length TRAFFIC_BODY_COUNT, sums to 1). */
  readonly body: readonly number[];
  /** Relative paint-slot weights (length TRAFFIC_PAINT_SLOTS, sums to 1). */
  readonly paint: readonly number[];
}

export const TRAFFIC_MIX: Record<EnvironmentId, TrafficMixTable> = {
  // Today's fleet mix (baseline).
  temperate: {
    body: [0.2, 0.3, 0.14, 0.16, 0.12, 0.08],
    paint: [0.15, 0.14, 0.16, 0.12, 0.16, 0.1, 0.1, 0.07],
  },
  // More hatchbacks and compact sedans; light/neutral paints, a few bright.
  suburbs: {
    body: [0.34, 0.3, 0.06, 0.12, 0.1, 0.08],
    paint: [0.14, 0.12, 0.24, 0.08, 0.22, 0.08, 0.08, 0.04],
  },
  // More sedans and delivery vans; blacks, whites, greys, yellows, blues.
  city: {
    body: [0.14, 0.4, 0.04, 0.08, 0.28, 0.06],
    paint: [0.05, 0.18, 0.22, 0.2, 0.2, 0.11, 0.02, 0.02],
  },
  // More pickups/4x4s and muted greens/browns.
  forest: {
    body: [0.1, 0.16, 0.3, 0.32, 0.1, 0.02],
    paint: [0.06, 0.06, 0.1, 0.18, 0.18, 0.12, 0.28, 0.02],
  },
  // More 4x4s/pickups, light/silver/white paints.
  mountains: {
    body: [0.06, 0.16, 0.3, 0.38, 0.08, 0.02],
    paint: [0.05, 0.1, 0.28, 0.08, 0.32, 0.06, 0.1, 0.01],
  },
  // More vans/hatchbacks and bright surf/pastel paints.
  coast: {
    body: [0.28, 0.18, 0.06, 0.1, 0.3, 0.08],
    paint: [0.18, 0.22, 0.22, 0.03, 0.12, 0.1, 0.06, 0.07],
  },
  // More pickups/4x4s, sun-faded earth tones/tans/reds.
  desert: {
    body: [0.08, 0.14, 0.32, 0.34, 0.1, 0.02],
    paint: [0.22, 0.06, 0.16, 0.08, 0.14, 0.24, 0.06, 0.04],
  },
  // More pickups/vans and utility greens/tans/reds.
  farmland: {
    body: [0.1, 0.16, 0.32, 0.14, 0.24, 0.04],
    paint: [0.2, 0.06, 0.14, 0.08, 0.12, 0.12, 0.24, 0.04],
  },
};

/** Visual-only body proportions applied to the shared coupe traffic visual. */
export interface TrafficBodyProportions {
  width: number;
  height: number;
  length: number;
}

export const TRAFFIC_BODY_PROPORTIONS: Record<TrafficBodyType, TrafficBodyProportions> = {
  hatchback: { width: 0.94, height: 0.94, length: 0.84 },
  sedan: { width: 0.98, height: 0.98, length: 1.0 },
  pickup: { width: 1.04, height: 1.08, length: 1.08 },
  suv: { width: 1.05, height: 1.14, length: 1.02 },
  van: { width: 1.08, height: 1.3, length: 1.1 },
  coupe: { width: 0.98, height: 0.9, length: 0.96 },
};

export interface TrafficVariant {
  body: TrafficBodyType;
  bodyIndex: number;
  /** Index into CAR_PAINTS / trafficPaintMats. */
  paintIndex: number;
  scaleX: number;
  scaleY: number;
  scaleZ: number;
  /** Dominant environment of the weight sample used to pick this variant. */
  env: EnvironmentId;
}

export function createTrafficVariant(): TrafficVariant {
  return {
    body: 'sedan',
    bodyIndex: 1,
    paintIndex: 2,
    scaleX: 1,
    scaleY: 1,
    scaleZ: 1,
    env: 'temperate',
  };
}

/** Blend per-body-type mix weights across active environments (allocation-free). */
export function trafficMixBodyWeights(
  weights: EnvironmentWeights,
  out: Float32Array,
): Float32Array {
  out.fill(0);
  for (let e = 0; e < ENV_COUNT; e++) {
    const w = weights.w[e];
    if (w <= 0) continue;
    const mix = TRAFFIC_MIX[envId(e)].body;
    for (let b = 0; b < TRAFFIC_BODY_COUNT; b++) out[b] += w * mix[b];
  }
  return out;
}

/** Blend per-paint-slot mix weights across active environments (allocation-free). */
export function trafficMixPaintWeights(
  weights: EnvironmentWeights,
  out: Float32Array,
): Float32Array {
  out.fill(0);
  for (let e = 0; e < ENV_COUNT; e++) {
    const w = weights.w[e];
    if (w <= 0) continue;
    const mix = TRAFFIC_MIX[envId(e)].paint;
    for (let p = 0; p < TRAFFIC_PAINT_SLOTS; p++) out[p] += w * mix[p];
  }
  return out;
}

/**
 * Deterministically pick a visual traffic variant from the environment weight
 * sample + a seeded per-vehicle integer seed (writes `out`, no allocation).
 */
export function fillTrafficVariant(
  weights: EnvironmentWeights,
  seed: number,
  out: TrafficVariant,
): TrafficVariant {
  const s = seed | 0;
  const uBody = hash01((s ^ 0x243f6a88) | 0);
  const uPaint = hash01((s ^ 0x85a308d3) | 0);
  let acc = 0;
  let bodyIdx = TRAFFIC_BODY_COUNT - 1;
  for (let b = 0; b < TRAFFIC_BODY_COUNT; b++) {
    let mass = 0;
    for (let e = 0; e < ENV_COUNT; e++) {
      const w = weights.w[e];
      if (w > 0) mass += w * TRAFFIC_MIX[envId(e)].body[b];
    }
    acc += mass;
    if (uBody < acc) {
      bodyIdx = b;
      break;
    }
  }
  let accP = 0;
  let paintIdx = TRAFFIC_PAINT_SLOTS - 1;
  for (let p = 0; p < TRAFFIC_PAINT_SLOTS; p++) {
    let mass = 0;
    for (let e = 0; e < ENV_COUNT; e++) {
      const w = weights.w[e];
      if (w > 0) mass += w * TRAFFIC_MIX[envId(e)].paint[p];
    }
    accP += mass;
    if (uPaint < accP) {
      paintIdx = p;
      break;
    }
  }
  const body = TRAFFIC_BODY_TYPES[bodyIdx];
  const dims = TRAFFIC_BODY_PROPORTIONS[body];
  out.body = body;
  out.bodyIndex = bodyIdx;
  out.paintIndex = paintIdx;
  out.scaleX = dims.width;
  out.scaleY = dims.height;
  out.scaleZ = dims.length;
  out.env = weights.dominant;
  return out;
}

// ---------------------------------------------------------------------------
// SO-02: Low-quality density caps (shared pure budgets)
// ---------------------------------------------------------------------------

export type EnvironmentQuality = 'low' | 'high';

/** Low-quality dressing density multiplier (high = 1). */
export const ENV_LOW_QUALITY_DENSITY = 0.55;

export interface EnvironmentDressingBudget {
  /** Per-chunk themed flora/prop density units at full weight, high quality. */
  foliage: number;
  props: number;
}

/**
 * Endless per-chunk themed dressing budgets (SO-02). Temperate keeps the
 * existing baseline tree/bush scatter; each other environment adds its own
 * themed families up to these counts at full weight on high quality.
 */
export const ENDLESS_DRESSING: Record<EnvironmentId, EnvironmentDressingBudget> = {
  temperate: { foliage: 0, props: 0 },
  suburbs: { foliage: 14, props: 12 },
  city: { foliage: 8, props: 12 },
  forest: { foliage: 30, props: 10 },
  mountains: { foliage: 16, props: 12 },
  coast: { foliage: 14, props: 12 },
  desert: { foliage: 16, props: 10 },
  farmland: { foliage: 20, props: 14 },
};

/** Existing baseline scatter budgets (trees / bushes per chunk, high quality). */
export const BASELINE_TREE_SCATTER = 44;
export const BASELINE_BUSH_SCATTER = 36;
export const BASELINE_CITY_BUILDINGS = 18;

export function envDensityScale(quality: EnvironmentQuality): number {
  return quality === 'low' ? ENV_LOW_QUALITY_DENSITY : 1;
}

/** Conservative integer cap for a full-weight dressing budget at `quality`. */
export function envDressingCap(baseHigh: number, quality: EnvironmentQuality): number {
  if (!(baseHigh > 0)) return 0;
  return Math.ceil(baseHigh * envDensityScale(quality) - 1e-9);
}

/** Expected themed instance count for a def/weight/quality (used with seed rounding). */
export function envDressingExpected(
  env: EnvironmentId,
  kind: 'foliage' | 'props',
  weight: number,
  quality: EnvironmentQuality,
  share = 1,
  chance = 1,
): number {
  const w = weight > 0 ? Math.min(1, weight) : 0;
  return ENDLESS_DRESSING[env][kind] * share * chance * w * envDensityScale(quality);
}

/** Per-def capacity bound (high/low) in instances per chunk. */
export function envDressingCapFor(
  env: EnvironmentId,
  kind: 'foliage' | 'props',
  quality: EnvironmentQuality,
  share = 1,
  chance = 1,
): number {
  return envDressingCap(ENDLESS_DRESSING[env][kind] * share * chance, quality);
}

export function envScatterCap(
  kind: 'trees' | 'bushes' | 'city',
  quality: EnvironmentQuality,
): number {
  const high =
    kind === 'trees'
      ? BASELINE_TREE_SCATTER
      : kind === 'bushes'
        ? BASELINE_BUSH_SCATTER
        : BASELINE_CITY_BUILDINGS;
  return envDressingCap(high, quality);
}
