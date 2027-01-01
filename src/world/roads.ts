import * as THREE from 'three';
import type { RoadHit, RoadQuery, RoadSample, RoadSpline } from '../core/types';
import {
  ROAD_CATALOG,
  BRIDGE_CLEARANCE_M,
  JUNCTION_CLEARANCE_M,
  activeFeatureAt,
  featureGrade as catalogFeatureGrade,
  featureLift as catalogFeatureLift,
  validateFeature,
  type RoadFeature,
} from '../shared/road-character';
import type { Terrain } from './terrain';
import {
  arcInOpening,
  openingInsideMargin,
  profileFor,
  profileForRoad,
  shoulderEdgeOffset,
  wrapArc,
  type JunctionLaneLink,
  type JunctionOpening,
  type JunctionTopology,
  type RoadKind,
  type RoadProfile,
} from '../shared/road-profile';

/**
 * Result of the terrain-blending query. Weight is 1 on the road and its flat
 * verge, then falls smoothly to 0 across the shoulder.
 */
export interface RoadHeightSample {
  /**
   * Height of the drive surface (asphalt top) at the query point. Inside the
   * paved width this is the visible pavement, so `Terrain.heightAt` and the car
   * agree with the road ribbon; it eases back to the leveled centerline across
   * the gravel shoulder.
   */
  height: number;
  /** Blend weight in [0, 1]. */
  weight: number;
  /** Lateral distance to the road centerline (meters). */
  distance: number;
  /** Half width of the nearest road (meters). */
  halfWidth: number;
  /**
   * Depth (meters) the rendered ground mesh must be sunk below `height` so
   * coarse terrain triangles stay under the asphalt/shoulder ribbons. Full
   * under the pavement, easing to 0 by the outer shoulder edge.
   */
  bedCarve: number;
  /** Profile-driven surface classification at the query point. */
  surface?: 'asphalt' | 'dirt' | 'grass';
  /** Gravel shoulder width of the dominant candidate (m). */
  shoulderWidth?: number;
  /** Road profile kind of the dominant candidate. */
  profileKind?: RoadKind;
  /** True when height came from a junction apron triangle. */
  onApron?: boolean;
  /** True when the dominant point sits on an elevated over-water bridge span. */
  isBridge?: boolean;
}

/** Shared bounds for the Grand Amalfi Bay Suspension Bridge over the southern cove. */
export const BRIDGE_DECK_Y = 17.5;
export const BRIDGE_ARCH_RISE = 7.5;
export const BRIDGE_HALF_SPAN_X = 960;
export const BRIDGE_CENTER_Z = 1495;

export function isBridgeCoord(x: number, z: number): boolean {
  return z > 1180 && z < 1820 && Math.abs(x) < BRIDGE_HALF_SPAN_X;
}

/**
 * Extra query surface the terrain uses for road blending. `Roads` implements
 * it; `Terrain.setRoads` accepts it so the two modules stay decoupled.
 */
export interface RoadBlendQuery extends RoadQuery {
  roadHeightNear(x: number, z: number, out?: RoadHeightSample): RoadHeightSample | null;
  /** Monotonic revision of the road topology/profiles (HUD cache key). */
  readonly revision?: number;
}

/** One spline evaluated at a point by the multi-spline surface resolver. */
export interface RoadSurfaceHit {
  spline: RoadSpline;
  profile: RoadProfile;
  /** Horizontal distance from the centerline (m). */
  distance: number;
  /** Signed lateral offset (+ right of the spline tangent, m). */
  lateral: number;
  /** Nearest arc length along the spline (m). */
  arc: number;
  /** Point is over a drawn asphalt ribbon or junction apron triangle. */
  onPavement: boolean;
  /** Surface came from a junction apron triangle. */
  onApron: boolean;
  /** Exact drawn ribbon top, or the shoulder/verge profile height. */
  surfaceY: number;
  /** Render priority (host loops 2, connectors 1). */
  priority: number;
}

/** Road query hit returned by `nearbyRoads`. */
export interface RoadNearbyHit {
  spline: RoadSpline;
  profile: RoadProfile;
  distance: number;
  lateral: number;
  arc: number;
}

/** A contiguous run of raised centre median barrier (visual + collider source). */
export interface MedianBarrierRun {
  spline: RoadSpline;
  profile: RoadProfile;
  /** Column points along the centreline; y is the pavement top. */
  points: Array<{ x: number; y: number; z: number; rx: number; rz: number }>;
  halfWidth: number;
  height: number;
  thickness: number;
}

// ------------------------------------------------------------------ constants

const ROAD_STEP = 3.5; // target spacing between samples (m)
const CELL_SIZE = 20; // spatial hash cell size (m)
const GRID_ORIGIN = 3500; // grid covers [-3500, 3500 + CELL_SIZE)
const GRID_DIM = 351; // 351 * 20 = 7020 m
const GRID_KEY = 512; // row stride for packed cell keys
const MAX_GRID_RADIUS = 140; // above this maxDistance, brute-force all samples
const SAMPLE_ID_BITS = 16;

/**
 * Terrain blending around roads:
 * - weight 1 inside halfWidth and for an extra FLAT_VERGE (a graded verge so
 *   the coarse 384² terrain mesh never pokes through the ribbon),
 * - then a smooth BLEND_SHOULDER falloff back to natural terrain.
 * The 10.4 m terrain cells have a 14.7 m diagonal, so a 17 m flat verge is
 * the smallest value that guarantees every vertex of a cell touched by the
 * asphalt or shoulder is flattened to the road profile. The wider falloff
 * spreads the larger mountain cuts/fills into a drivable-looking embankment
 * instead of a one-cell cliff.
 */
const FLAT_VERGE = 17;
const BLEND_SHOULDER = 10;

/**
 * Vertical stack (meters, relative to the leveled centerline profile `qPy`):
 *
 *   asphalt ribbon top   : +ASPHALT_LIFT (0.06)
 *   drive surface        : +ASPHALT_LIFT inside the pavement, easing to 0 over
 *                          the gravel shoulder (`roadHeightNear().height`)
 *   shoulder inner edge  : +SHOULDER_INNER_LIFT (tucked under the asphalt edge)
 *   shoulder outer edge  : +SHOULDER_OUTER_LIFT (just above the flat verge;
 *                          the coarse mesh can overshoot the analytic height)
 *   rendered ground mesh : drive surface - bedCarve (hidden under the ribbons)
 *
 * `Terrain.heightAt` returns the drive surface, so the car sits exactly on the
 * visible pavement; only the rendered terrain mesh is carved below it.
 */
const ASPHALT_LIFT = 0.06;
const SHOULDER_INNER_LIFT = 0.04;
const SHOULDER_OUTER_LIFT = 0.03;
/** Fallback shoulder width for profiles created without one (m). */
const SHOULDER_WIDTH = 2.2;
/** Vertical skirt hanging from the outer shoulder edge to hide terrain gaps. */
const SHOULDER_SKIRT_DEPTH = 0.45;

/** Max bed carve below the drive surface under the pavement (meters). */
const BED_CARVE = 0.24;

/**
 * Connector ribbons sit 1 cm lower than loops and tuck 3 m under the loop
 * asphalt, so the loop pavement wins wherever the two overlap at a junction.
 */
const CONNECTOR_ASPHALT_LIFT = ASPHALT_LIFT - 0.01;
const CONNECTOR_SHOULDER_INNER_LIFT = SHOULDER_INNER_LIFT - 0.01;
const CONNECTOR_SHOULDER_OUTER_LIFT = SHOULDER_OUTER_LIFT - 0.01;

/** Town curb dimensions (raised concrete edge along the town loop). */
const CURB_INSET = 0.02;
const CURB_WIDTH = 0.28;
const CURB_HEIGHT = 0.13;
/** Connectors punch dropped-curb gaps this far beyond the mouth opening (m). */
const CURB_GAP_FADE = 4.5;

/** Median barrier geometry tuning. */
const MEDIAN_BASE_LIFT = 0.02;
const MEDIAN_TOP_TAPER = 0.28; // top width as a fraction of the base width

/** Texture tiling along the arc length (meters per V repeat). */
const LANE_TILE_LENGTH = 12;
const GRAVEL_TILE_LENGTH = 4;
const CONCRETE_TILE_LENGTH = 3;
const ROAD_TEX_WIDTH = 1024;
const ROAD_TEX_HEIGHT = 1024;
const ROAD_TEX_ANISOTROPY = 16;

const CONNECTOR_SPACING = 60; // densified connector control point spacing (m)
// Hold the connector at loop height until past the loop's flat verge; the
// terrain mesh flattens every vertex within FLAT_VERGE of a road, so easing
// down earlier lets the coarse loop shelf bury the connector edge.
const JUNCTION_BLEND_IN = 24; // connector matches loop height inside this distance
const JUNCTION_BLEND_OUT = 90; // ... fading out to natural terrain by here

/** Connector ribbon overlap under the loop asphalt at each junction (m). */
const JUNCTION_OVERLAP = 3;
/** Connector centerline follows the loop height out to this arc distance (m). */
const JUNCTION_MATCH_OUT = 90;
/** Minimum vertical gap between connector and loop asphalt in the overlap (m). */
const JUNCTION_CLEARANCE = 0.005;
/**
 * Column-height offset that places connector pavement just under the loop
 * asphalt: the loop top is +ASPHALT_LIFT, the connector adds its own lift, and
 * a small clearance keeps the overlap free of z-fighting.
 */
const JUNCTION_COLUMN_DROP =
  ASPHALT_LIFT - CONNECTOR_ASPHALT_LIFT - JUNCTION_CLEARANCE;
/** Distance over which junction cross-slope matching fades out (m). */
const JUNCTION_WARP_FADE = 12;
/**
 * How far outside a host loop's pavement edge the connector apron clamp keeps
 * conforming to the loop edge height (m). Connector quads are ~3 m long and up
 * to 11 m wide across the mouth, so their off-pavement vertices still shape the
 * triangles that span the loop edge.
 */
const JUNCTION_APRON_REACH = 9;
/**
 * Extra under-loop depth per metre of penetration into host pavement (m/m),
 * capped at JUNCTION_UNDERLAY_MAX. Completely hidden under the opaque host
 * pavement; keeps the coarse 3 m connector quads from interpolating back up
 * through the loop surface between columns.
 */
const JUNCTION_UNDERLAY_SLOPE = 0.08;
const JUNCTION_UNDERLAY_MAX = 0.15;
/** Safety inset on the exact trim crossing so measured overlap clears 3 m (m). */
const JUNCTION_TRIM_INSET = 0.02;
/** Lateral segments across a connector's asphalt in the junction apron zone. */
const JUNCTION_ASPHALT_ACROSS = 6;
/** Extra column spacing inside the junction apron zone (m). */
const JUNCTION_COLUMN_STEP = 0.8;
/** Distance from a connector's trimmed end that uses the fine column grid (m). */
const JUNCTION_FINE_ZONE = 52;

// -------------------------------------------------------------------- helpers

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(a: number, b: number, x: number): number {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Shortest wrapped distance between two arc positions on a closed spline. */
function wrapDistance(a: number, b: number, length: number): number {
  if (length <= 0) return 0;
  const d = Math.abs(a - b) % length;
  return d > length * 0.5 ? length - d : d;
}

/** Recompute normalized tangents from the current sample positions. */
function refreshTangents(closed: boolean, samples: RoadSample[]): void {
  const count = samples.length;
  for (let i = 0; i < count; i++) {
    const cur = samples[i].point;
    const tan = samples[i].tangent;
    if (closed) {
      tan.copy(samples[(i + 1) % count].point).sub(samples[(i + count - 1) % count].point);
    } else if (i === 0) {
      tan.copy(samples[1].point).sub(cur);
    } else if (i === count - 1) {
      tan.copy(cur).sub(samples[count - 2].point);
    } else {
      tan.copy(samples[i + 1].point).sub(samples[i - 1].point);
    }
    if (tan.lengthSq() < 1e-10) tan.set(0, 0, 1);
    else tan.normalize();
  }
}

/** Horizontal spacing from sample i to the next (0 for the last open sample). */
function sampleSpacings(samples: RoadSample[], closed: boolean): number[] {
  const n = samples.length;
  const out = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    if (!closed && i === n - 1) {
      out[i] = 0;
      continue;
    }
    const a = samples[i].point;
    const b = samples[(i + 1) % n].point;
    out[i] = Math.hypot(b.x - a.x, b.z - a.z);
  }
  return out;
}

/**
 * Limit consecutive grades of a closed loop's sampled centerline. A pinned
 * sample plus alternating forward/backward cyclic sweeps converge in a few
 * hundred passes (the old 12-pass pairwise clamp stalled far above the limit
 * on the twisty mountain loop); the result is then re-centered on the natural
 * mean height so the road stays balanced between cuts and fills.
 */
function limitClosedGrades(samples: RoadSample[], maxGrade: number): void {
  const n = samples.length;
  if (n < 3) return;
  const h = new Array<number>(n);
  let mean = 0;
  for (let i = 0; i < n; i++) {
    h[i] = samples[i].point.y;
    mean += h[i];
  }
  mean /= n;
  const dist = sampleSpacings(samples, true);
  const lim = new Array<number>(n);
  for (let i = 0; i < n; i++) lim[i] = maxGrade * Math.max(dist[i], 1e-3);
  // Pin the sample closest to the mean height.
  let pin = 0;
  let best = Number.POSITIVE_INFINITY;
  for (let i = 0; i < n; i++) {
    const d = Math.abs(h[i] - mean);
    if (d < best) {
      best = d;
      pin = i;
    }
  }
  const last = (pin + n - 1) % n;
  const first = (pin + 1) % n;
  for (let iter = 0; iter < 800; iter++) {
    let maxMove = 0;
    for (let k = 1; k < n; k++) {
      const i = (pin + k) % n;
      const prev = (i + n - 1) % n;
      const v = clamp(h[i], h[prev] - lim[prev], h[prev] + lim[prev]);
      if (v !== h[i]) {
        maxMove = Math.max(maxMove, Math.abs(v - h[i]));
        h[i] = v;
      }
    }
    {
      const v = clamp(h[last], h[pin] - lim[last], h[pin] + lim[last]);
      if (v !== h[last]) {
        maxMove = Math.max(maxMove, Math.abs(v - h[last]));
        h[last] = v;
      }
    }
    for (let k = n - 2; k >= 1; k--) {
      const i = (pin + k) % n;
      const next = (i + 1) % n;
      const v = clamp(h[i], h[next] - lim[i], h[next] + lim[i]);
      if (v !== h[i]) {
        maxMove = Math.max(maxMove, Math.abs(v - h[i]));
        h[i] = v;
      }
    }
    {
      const v = clamp(h[first], h[pin] - lim[pin], h[pin] + lim[pin]);
      if (v !== h[first]) {
        maxMove = Math.max(maxMove, Math.abs(v - h[first]));
        h[first] = v;
      }
    }
    if (maxMove < 1e-5) break;
  }
  let limitedMean = 0;
  for (let i = 0; i < n; i++) limitedMean += h[i];
  const shift = mean - limitedMean / n;
  for (let i = 0; i < n; i++) samples[i].point.y = h[i] + shift;
}

/**
 * Limit consecutive grades of an open connector's sampled centerline while
 * pinning both endpoints to their junction heights. The caller must choose a
 * `maxGrade` that is feasible for the endpoint height difference.
 */
function limitOpenGrades(
  samples: RoadSample[],
  maxGrade: number,
  locked?: ReadonlyArray<boolean>,
): void {
  const n = samples.length;
  if (n < 3) return;
  const h = new Array<number>(n);
  for (let i = 0; i < n; i++) h[i] = samples[i].point.y;
  const dist = sampleSpacings(samples, false);
  const lim = new Array<number>(n);
  for (let i = 0; i < n; i++) lim[i] = maxGrade * Math.max(dist[i], 1e-3);
  for (let iter = 0; iter < 200; iter++) {
    let maxMove = 0;
    for (let i = 1; i < n; i++) {
      if (locked?.[i]) continue;
      const v = clamp(h[i], h[i - 1] - lim[i - 1], h[i - 1] + lim[i - 1]);
      if (v !== h[i]) {
        maxMove = Math.max(maxMove, Math.abs(v - h[i]));
        h[i] = v;
      }
    }
    for (let i = n - 2; i >= 1; i--) {
      if (locked?.[i]) continue;
      const v = clamp(h[i], h[i + 1] - lim[i], h[i + 1] + lim[i]);
      if (v !== h[i]) {
        maxMove = Math.max(maxMove, Math.abs(v - h[i]));
        h[i] = v;
      }
    }
    if (maxMove < 1e-5) break;
  }
  for (let i = 0; i < n; i++) samples[i].point.y = h[i];
}

/** Tiny deterministic PRNG (mulberry32) used only for procedural textures. */
function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeCanvas(width: number, height: number): {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
} {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Roads: 2D canvas context unavailable');
  return { canvas, ctx };
}

/** Road visual family, chosen from the shared profile kind. */
type RoadStyle = 'highway' | 'mountain' | 'town' | 'rural';

function styleOfProfile(profile: RoadProfile): RoadStyle {
  switch (profile.kind) {
    case 'highway':
      return 'highway';
    case 'mountain':
      return 'mountain';
    case 'town':
      return 'town';
    default:
      return 'rural';
  }
}

/**
 * Effective shoulder width for a profile (falls back to the legacy constant
 * when a profile omits it).
 */
function shoulderWidthOf(profile: RoadProfile): number {
  const w = profile.shoulderWidth;
  return Number.isFinite(w) && w > 0.2 ? w : SHOULDER_WIDTH;
}

/** Half-width of the centre median paint/barrier buffer for a profile. */
function medianBufferHalf(profile: RoadProfile): number {
  const m = profile.median;
  return m ? m.width * 0.5 : 0;
}

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v;
}

/** Sample a seamless periodic value-noise lattice (u/v in [0, 1)). */
function periodicNoise(
  u: number,
  v: number,
  cells: number,
  values: Float32Array,
): number {
  const fx = u * cells;
  const fy = v * cells;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const tx = fx - x0;
  const ty = fy - y0;
  const sx = tx * tx * (3 - 2 * tx);
  const sy = ty * ty * (3 - 2 * ty);
  const ix0 = x0 % cells;
  const iy0 = y0 % cells;
  const ix1 = (ix0 + 1) % cells;
  const iy1 = (iy0 + 1) % cells;
  const a = values[iy0 * cells + ix0];
  const b = values[iy0 * cells + ix1];
  const c = values[iy1 * cells + ix0];
  const d = values[iy1 * cells + ix1];
  const top = a + (b - a) * sx;
  const bot = c + (d - c) * sx;
  return top + (bot - top) * sy;
}

/** Tileable grayscale mottling canvas, multiplied over the asphalt base. */
function createMottleCanvas(size: number, seed: number): HTMLCanvasElement {
  const { canvas, ctx } = makeCanvas(size, size);
  const image = ctx.createImageData(size, size);
  const data = image.data;
  const rand = seededRandom(seed);
  const octaves: ReadonlyArray<readonly [number, number]> = [
    [4, 0.5],
    [8, 0.3],
    [16, 0.2],
  ];
  const lattices = octaves.map(([cells]) => {
    const values = new Float32Array(cells * cells);
    for (let i = 0; i < values.length; i++) values[i] = rand();
    return values;
  });
  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      let n = 0;
      for (let o = 0; o < octaves.length; o++) {
        n += periodicNoise(u, v, octaves[o][0], lattices[o]) * octaves[o][1];
      }
      const shade = clamp(0.58 + n * 0.56, 0.55, 1);
      const value = Math.round(shade * 255);
      const o = (y * size + x) * 4;
      data[o] = value;
      data[o + 1] = value;
      data[o + 2] = value;
      data[o + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);
  return canvas;
}

/** Draw a small rect, wrapping across texture seams so the tile is seamless. */
function fillWrapped(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  ctx.fillRect(x, y, w, h);
  const wrapX = x < w || x + w > width;
  const wrapY = y < h || y + h > height;
  if (wrapX) {
    ctx.fillRect(x - width, y, w, h);
    ctx.fillRect(x + width, y, w, h);
  }
  if (wrapY) {
    ctx.fillRect(x, y - height, w, h);
    ctx.fillRect(x, y + height, w, h);
  }
  if (wrapX && wrapY) {
    ctx.fillRect(x - width, y - height, w, h);
    ctx.fillRect(x + width, y - height, w, h);
    ctx.fillRect(x - width, y + height, w, h);
    ctx.fillRect(x + width, y + height, w, h);
  }
}

const STYLE_SEEDS: Record<RoadStyle, number> = {
  highway: 0x51a7e3d1,
  mountain: 0x3c9f21b7,
  town: 0x77c1a95f,
  rural: 0x2d8b4f19,
};

const LINE_WHITE = 'rgba(234,230,214,0.94)';
const LINE_YELLOW = 'rgba(228,178,62,0.95)';
const LINE_WIDTH = 0.14;
const DASH_LENGTH = 3; // meters of paint per 12 m tile

/**
 * Procedural asphalt texture: dark aggregate, soft mottling, tire-wear bands
 * per lane and crisp markings baked at the road's real width. U spans the
 * full road width; V spans LANE_TILE_LENGTH meters of arc length.
 */
function createAsphaltTexture(profile: RoadProfile): THREE.CanvasTexture {
  const style = styleOfProfile(profile);
  const width = profile.width;
  const w = ROAD_TEX_WIDTH;
  const h = ROAD_TEX_HEIGHT;
  const { canvas, ctx } = makeCanvas(w, h);
  const seed = STYLE_SEEDS[style] + Math.round(width * 37);

  ctx.fillStyle = '#2d3138';
  ctx.fillRect(0, 0, w, h);
  const mottle = createMottleCanvas(256, seed ^ 0x9e3779b9);
  ctx.globalCompositeOperation = 'multiply';
  ctx.globalAlpha = 0.42;
  ctx.drawImage(mottle, 0, 0, w, h);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';

  // Per-pixel grain: 1 px aggregate that mipmaps into a fine asphalt sheen.
  const image = ctx.getImageData(0, 0, w, h);
  const data = image.data;
  const grainRnd = seededRandom(seed ^ 0x1f3d5b79);
  for (let i = 0; i < data.length; i += 4) {
    const g = (grainRnd() - 0.5) * 17;
    data[i] = clampByte(data[i] + g + 1);
    data[i + 1] = clampByte(data[i + 1] + g + 2);
    data[i + 2] = clampByte(data[i + 2] + g + 4);
  }
  ctx.putImageData(image, 0, 0);

  const rnd = seededRandom(seed ^ 0x51f15eed);

  // Coarse aggregate stones, wrapped so the tile seams disappear.
  for (let i = 0; i < 9000; i++) {
    const x = rnd() * w;
    const y = rnd() * h;
    const light = rnd() < 0.42;
    const v = light ? 104 + rnd() * 74 : 20 + rnd() * 32;
    const a = 0.035 + rnd() * 0.1;
    const s = 0.7 + rnd() * 2.4;
    ctx.fillStyle = `rgba(${Math.round(v)},${Math.round(v + 1)},${Math.round(v + 3)},${a.toFixed(3)})`;
    fillWrapped(ctx, w, h, x, y, s, s);
  }

  // Weathered pavement: tar-sealed seams, resurfacing patches, hairline
  // cracks with short branches, and tyre dust along the outer edges.
  const wearRnd = seededRandom(seed ^ 0x6b1f3c77);
  for (let i = 0; i < 5; i++) {
    const sx = w * (0.08 + wearRnd() * 0.84);
    const sw = 1.4 + wearRnd() * 2.2;
    ctx.fillStyle = `rgba(15,16,19,${(0.3 + wearRnd() * 0.22).toFixed(3)})`;
    ctx.fillRect(sx, 0, sw, h);
    ctx.fillStyle = 'rgba(128,132,138,0.09)';
    ctx.fillRect(sx + sw * 0.24, 0, Math.max(0.6, sw * 0.28), h);
  }
  for (let i = 0; i < 4; i++) {
    const pw = 130 + wearRnd() * 230;
    const ph = 150 + wearRnd() * 280;
    const px = wearRnd() * (w - pw);
    const py = wearRnd() * h;
    const light = wearRnd() < 0.5;
    ctx.fillStyle = light ? 'rgba(154,154,146,0.055)' : 'rgba(12,13,16,0.1)';
    fillWrapped(ctx, w, h, px, py, pw, ph);
    ctx.strokeStyle = `rgba(12,13,15,${(0.24 + wearRnd() * 0.16).toFixed(3)})`;
    ctx.lineWidth = 1.6;
    ctx.strokeRect(px, py, pw, ph);
  }
  const strokeWrapped = (pts: number[][], lineWidth: number, color: string): void => {
    ctx.strokeStyle = color;
    ctx.lineWidth = lineWidth;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const oy of [-h, 0, h]) {
      ctx.beginPath();
      for (let k = 0; k < pts.length; k++) {
        const p = pts[k];
        if (k === 0) ctx.moveTo(p[0], p[1] + oy);
        else ctx.lineTo(p[0], p[1] + oy);
      }
      ctx.stroke();
    }
  };
  for (let i = 0; i < 9; i++) {
    let cx = 8 + wearRnd() * (w - 16);
    let cy = wearRnd() * h;
    const pts: number[][] = [[cx, cy]];
    const steps = 6 + Math.floor(wearRnd() * 8);
    const drift = (wearRnd() - 0.5) * 10;
    for (let k = 0; k < steps; k++) {
      cx = clamp(cx + drift + (wearRnd() - 0.5) * 44, 4, w - 4);
      cy += 18 + wearRnd() * 44;
      pts.push([cx, cy]);
    }
    strokeWrapped(
      pts,
      1 + wearRnd() * 1.4,
      `rgba(13,14,17,${(0.3 + wearRnd() * 0.26).toFixed(3)})`,
    );
    if (wearRnd() < 0.62) {
      const bi = 1 + Math.floor(wearRnd() * (pts.length - 1));
      const bx = pts[bi][0];
      const by = pts[bi][1];
      const side = wearRnd() < 0.5 ? -1 : 1;
      strokeWrapped(
        [
          [bx, by],
          [clamp(bx + side * (18 + wearRnd() * 28), 2, w - 2), by + 14 + wearRnd() * 26],
          [clamp(bx + side * (30 + wearRnd() * 42), 2, w - 2), by + 30 + wearRnd() * 38],
        ],
        0.9 + wearRnd(),
        `rgba(13,14,17,${(0.2 + wearRnd() * 0.2).toFixed(3)})`,
      );
    }
  }
  const edgeDust = ctx.createLinearGradient(0, 0, w, 0);
  edgeDust.addColorStop(0, 'rgba(108,95,72,0.24)');
  edgeDust.addColorStop(0.055, 'rgba(108,95,72,0.07)');
  edgeDust.addColorStop(0.5, 'rgba(108,95,72,0)');
  edgeDust.addColorStop(0.945, 'rgba(108,95,72,0.07)');
  edgeDust.addColorStop(1, 'rgba(108,95,72,0.24)');
  ctx.fillStyle = edgeDust;
  ctx.fillRect(0, 0, w, h);

  // Longitudinal wear streaks (tar lines, polished wheel paths).
  for (let i = 0; i < 150; i++) {
    const x = rnd() * w;
    const sw = 0.4 + rnd() * 2.6;
    ctx.fillStyle =
      rnd() < 0.5
        ? `rgba(148,148,142,${(0.012 + rnd() * 0.018).toFixed(3)})`
        : `rgba(9,10,12,${(0.018 + rnd() * 0.03).toFixed(3)})`;
    ctx.fillRect(x, 0, sw, h);
  }

  const pxPerMeter = w / width;
  const toX = (meters: number): number => (meters + width * 0.5) * pxPerMeter;

  // Tire wear: two soft dark bands per lane where the wheels run, with a
  // slightly polished lane center between them.
  for (const center of profile.laneCenters) {
    for (const side of [-1, 1]) {
      const xm = center + side * 0.78;
      const halfBand = 0.33;
      const x0 = toX(xm - halfBand);
      const x1 = toX(xm + halfBand);
      const grad = ctx.createLinearGradient(x0, 0, x1, 0);
      grad.addColorStop(0, 'rgba(8,9,11,0)');
      grad.addColorStop(0.5, 'rgba(8,9,11,0.15)');
      grad.addColorStop(1, 'rgba(8,9,11,0)');
      ctx.fillStyle = grad;
      ctx.fillRect(x0, 0, x1 - x0, h);
    }
    const c0 = toX(center - 0.55);
    const c1 = toX(center + 0.55);
    const centerGrad = ctx.createLinearGradient(c0, 0, c1, 0);
    centerGrad.addColorStop(0, 'rgba(210,208,198,0)');
    centerGrad.addColorStop(0.5, 'rgba(210,208,198,0.03)');
    centerGrad.addColorStop(1, 'rgba(210,208,198,0)');
    ctx.fillStyle = centerGrad;
    ctx.fillRect(c0, 0, c1 - c0, h);
  }

  const dashPx = (DASH_LENGTH / LANE_TILE_LENGTH) * h;
  const paintLine = (
    centerM: number,
    lineWidthM: number,
    color: string,
    dashed: boolean,
  ): void => {
    const linePx = Math.max(2, lineWidthM * pxPerMeter);
    const left = toX(centerM) - linePx * 0.5;
    ctx.fillStyle = color;
    if (dashed) ctx.fillRect(left, 0, linePx, dashPx);
    else ctx.fillRect(left, 0, linePx, h);
    // Chipped, weathered paint.
    const chips = dashed ? 20 : 52;
    for (let i = 0; i < chips; i++) {
      const y = dashed ? rnd() * dashPx : rnd() * h;
      const chipW = linePx * (0.25 + rnd() * 0.7);
      const chipH = 1 + rnd() * 7;
      ctx.fillStyle = `rgba(48,51,55,${(0.16 + rnd() * 0.3).toFixed(3)})`;
      ctx.fillRect(left + rnd() * (linePx - chipW), y, chipW, chipH);
    }
  };

  // Solid white edge lines.
  // Edge lines sit at the profile's paved margin.
  const edgeOffset = width * 0.5 - profile.edgeMargin;
  paintLine(-edgeOffset, LINE_WIDTH, LINE_WHITE, false);
  paintLine(edgeOffset, LINE_WIDTH, LINE_WHITE, false);

  // Interior lane dividers (highway) / centre line (two-lane roads), driven
  // entirely by the shared RoadProfile paint rules.
  const centerPaint = profile.paint.center;
  const dividerPaint = profile.paint.laneDivider;
  for (const divider of profile.dividers) {
    const isCenter = Math.abs(divider) < 1e-6;
    if (isCenter) {
      if (centerPaint === 'double-yellow' || centerPaint === 'median' || centerPaint === 'none') {
        continue;
      }
      paintLine(divider, LINE_WIDTH, LINE_WHITE, true);
      continue;
    }
    if (dividerPaint === 'none') continue;
    paintLine(divider, LINE_WIDTH, LINE_WHITE, dividerPaint === 'dashed-white');
  }
  if (centerPaint === 'double-yellow') {
    paintLine(-0.12, 0.11, LINE_YELLOW, false);
    paintLine(0.12, 0.11, LINE_YELLOW, false);
  } else if (centerPaint === 'median') {
    // Solid white buffer lines flanking the raised median barrier.
    const buffer = medianBufferHalf(profile) + 0.34;
    paintLine(-buffer, LINE_WIDTH, LINE_WHITE, false);
    paintLine(buffer, LINE_WIDTH, LINE_WHITE, false);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.name = `asphalt-${style}-${width}`;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = ROAD_TEX_ANISOTROPY;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Matching asphalt roughness map: dark/high values mean dry, matte stone;
 * lower values along the polished wheel tracks give a subtle sunlit sheen.
 * V repeats every LANE_TILE_LENGTH m, matching the colour map.
 */
function createAsphaltRoughnessTexture(profile: RoadProfile): THREE.CanvasTexture {
  const style = styleOfProfile(profile);
  const width = profile.width;
  const size = 256;
  const { canvas, ctx } = makeCanvas(size, size);
  const seed = STYLE_SEEDS[style] ^ 0x2f6e2b1d;
  ctx.fillStyle = '#d8d8d8';
  ctx.fillRect(0, 0, size, size);
  const mottle = createMottleCanvas(128, seed ^ 0x7b5c1a43);
  ctx.globalCompositeOperation = 'multiply';
  ctx.globalAlpha = 0.3;
  ctx.drawImage(mottle, 0, 0, size, size);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';

  const pxPerMeter = size / width;
  const toX = (meters: number): number => (meters + width * 0.5) * pxPerMeter;
  for (const center of profile.laneCenters) {
    for (const side of [-1, 1]) {
      const xm = center + side * 0.78;
      const x0 = toX(xm - 0.36);
      const x1 = toX(xm + 0.36);
      const grad = ctx.createLinearGradient(x0, 0, x1, 0);
      grad.addColorStop(0, 'rgba(95,95,95,0)');
      grad.addColorStop(0.5, 'rgba(95,95,95,0.42)');
      grad.addColorStop(1, 'rgba(95,95,95,0)');
      ctx.fillStyle = grad;
      ctx.fillRect(x0, 0, x1 - x0, size);
    }
  }
  const rnd = seededRandom(seed ^ 0x19a3c5f1);
  for (let i = 0; i < 900; i++) {
    const v = 160 + rnd() * 80;
    ctx.fillStyle = `rgba(${Math.round(v)},${Math.round(v)},${Math.round(v)},${(0.2 + rnd() * 0.25).toFixed(3)})`;
    const s = 1 + rnd() * 2.2;
    fillWrapped(ctx, size, size, rnd() * size, rnd() * size, s, s);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.name = `asphalt-rough-${style}-${width}`;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

/** Procedural gravel / dry dirt texture for the shoulder strips. */
function createGravelTexture(): THREE.CanvasTexture {
  const size = 256;
  const { canvas, ctx } = makeCanvas(size, size);
  const seed = 0x51f15eed;
  ctx.fillStyle = '#6d5c45';
  ctx.fillRect(0, 0, size, size);
  const mottle = createMottleCanvas(128, seed ^ 0x7a3b1d4f);
  ctx.globalCompositeOperation = 'multiply';
  ctx.globalAlpha = 0.4;
  ctx.drawImage(mottle, 0, 0, size, size);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';

  const image = ctx.getImageData(0, 0, size, size);
  const data = image.data;
  const grainRnd = seededRandom(seed ^ 0x2c1b3a5d);
  for (let i = 0; i < data.length; i += 4) {
    const g = (grainRnd() - 0.5) * 22;
    data[i] = clampByte(data[i] + g + 1);
    data[i + 1] = clampByte(data[i + 1] + g);
    data[i + 2] = clampByte(data[i + 2] + g - 2);
  }
  ctx.putImageData(image, 0, 0);

  const rnd = seededRandom(seed);
  // Small gravel.
  for (let i = 0; i < 3000; i++) {
    const x = rnd() * size;
    const y = rnd() * size;
    const tone = rnd();
    let r: number;
    let g: number;
    let b: number;
    if (tone < 0.5) {
      const v = 54 + rnd() * 40;
      r = v + 16;
      g = v + 6;
      b = v - 10;
    } else if (tone < 0.82) {
      const v = 128 + rnd() * 52;
      r = v + 10;
      g = v;
      b = v - 24;
    } else {
      const v = 152 + rnd() * 48;
      r = v;
      g = v - 2;
      b = v - 12;
    }
    ctx.fillStyle = `rgba(${Math.round(r)},${Math.round(g)},${Math.round(b)},${(0.25 + rnd() * 0.45).toFixed(3)})`;
    const s = 0.8 + rnd() * 2.6;
    fillWrapped(ctx, size, size, x, y, s, s);
  }
  // Larger stones with a shadowed base and a sunlit top edge.
  for (let i = 0; i < 260; i++) {
    const x = rnd() * size;
    const y = rnd() * size;
    const s = 1.8 + rnd() * 3.4;
    ctx.fillStyle = `rgba(38,31,23,${(0.25 + rnd() * 0.25).toFixed(3)})`;
    fillWrapped(ctx, size, size, x, y, s, s);
    const v = 138 + rnd() * 60;
    ctx.fillStyle = `rgba(${Math.round(v + 8)},${Math.round(v)},${Math.round(v - 20)},${(0.35 + rnd() * 0.3).toFixed(3)})`;
    fillWrapped(ctx, size, size, x + s * 0.2, y + s * 0.2, s * 0.62, s * 0.62);
  }
  // Darker, oil-stained band next to the asphalt (U = 0 is the inner edge).
  const edgeGrad = ctx.createLinearGradient(0, 0, size * 0.3, 0);
  edgeGrad.addColorStop(0, 'rgba(34,29,23,0.2)');
  edgeGrad.addColorStop(1, 'rgba(34,29,23,0)');
  ctx.fillStyle = edgeGrad;
  ctx.fillRect(0, 0, size * 0.3, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.name = 'road-gravel';
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = ROAD_TEX_ANISOTROPY;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

/** Light concrete for the town curb; V repeats every CONCRETE_TILE_LENGTH m. */
function createConcreteTexture(): THREE.CanvasTexture {
  const w = 128;
  const h = 256;
  const { canvas, ctx } = makeCanvas(w, h);
  const seed = 0x6b4f2a17;
  ctx.fillStyle = '#9f9b92';
  ctx.fillRect(0, 0, w, h);
  const mottle = createMottleCanvas(64, seed ^ 0x3d7e1a55);
  ctx.globalCompositeOperation = 'multiply';
  ctx.globalAlpha = 0.36;
  ctx.drawImage(mottle, 0, 0, w, h);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';

  const image = ctx.getImageData(0, 0, w, h);
  const data = image.data;
  const grainRnd = seededRandom(seed ^ 0x5a1c2b3d);
  for (let i = 0; i < data.length; i += 4) {
    const g = (grainRnd() - 0.5) * 18;
    data[i] = clampByte(data[i] + g);
    data[i + 1] = clampByte(data[i + 1] + g);
    data[i + 2] = clampByte(data[i + 2] + g - 1);
  }
  ctx.putImageData(image, 0, 0);

  const rnd = seededRandom(seed);
  for (let i = 0; i < 900; i++) {
    const v = rnd() < 0.5 ? 62 + rnd() * 40 : 168 + rnd() * 50;
    ctx.fillStyle = `rgba(${Math.round(v)},${Math.round(v - 1)},${Math.round(v - 5)},${(0.1 + rnd() * 0.2).toFixed(3)})`;
    const s = 0.7 + rnd() * 1.8;
    fillWrapped(ctx, w, h, rnd() * w, rnd() * h, s, s);
  }
  // Expansion joint at the tile seam.
  ctx.fillStyle = 'rgba(55,53,49,0.55)';
  ctx.fillRect(0, 0, w, 2);
  ctx.fillStyle = 'rgba(220,216,206,0.35)';
  ctx.fillRect(0, 2, w, 1);

  const tex = new THREE.CanvasTexture(canvas);
  tex.name = 'road-concrete';
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = ROAD_TEX_ANISOTROPY;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

// ------------------------------------------------------------- layout helpers

interface LoopSpec {
  id: string;
  width: number;
  count: number;
  maxGrade: number;
  point(a: number): [number, number];
}

interface ConnectorSpec {
  id: string;
  width: number;
  rough: ReadonlyArray<readonly [number, number]>;
  start: number; // loop index in the loop list
  end: number;
  maxGrade: number;
}

/**
 * Sprawling 6.4 km × 6.4 km Amalfi Coast Peninsula Road Network:
 *  - highway: Amalfi Grand Corniche & Ocean Suspension Bridge (~14 km loop)
 *  - mountain: Ravello Alpine Hairpin Switchbacks (6 tight cliff lobes around NW massif)
 *  - town: Positano Terraced Harbor Promenade (central bayfront cliff village)
 *  - valley: Red-Rock Canyon Mesa Loop (NE sweeping sandstone gorge circuit)
 *  - 8 branching connectors including 2 unpaved terracotta GRAVEL RALLY backroads
 */
const LOOP_SPECS: ReadonlyArray<LoopSpec> = [
  {
    // 1) Amalfi Grand Corniche & Bay Bridge Loop: sweeping expressway + ocean span.
    id: 'highway',
    width: 20,
    count: 96,
    maxGrade: 0.06,
    point: (a: number): [number, number] => {
      const rx = 2220 + 115 * Math.sin(3 * a + 0.4) + 55 * Math.cos(2 * a - 0.7);
      const rz = 1790 + 95 * Math.sin(2 * a + 0.8) + 45 * Math.sin(4 * a + 1.4);
      let x = Math.cos(a) * rx;
      let z = -260 + Math.sin(a) * rz;
      // Straighten the southern bay crossing slightly into a heroic suspension bridge arc
      if (z > 1100 && Math.abs(x) < 1200) {
        const t = 1 - Math.abs(x) / 1200;
        z = z * (1 - t * 0.45) + (BRIDGE_CENTER_Z - 35 * Math.cos((x / 1200) * Math.PI * 0.5)) * (t * 0.45);
      }
      return [x, z];
    },
  },
  {
    // 2) Ravello Alpine Hairpin Switchbacks: sinuous 6-lobe mountain serpentines.
    id: 'mountain',
    width: 12,
    count: 96,
    maxGrade: 0.13,
    point: (a: number): [number, number] => {
      const k = 1 + 0.17 * Math.sin(6 * a + 0.5) + 0.075 * Math.cos(3 * a - 0.4);
      return [-1120 + Math.cos(a) * 690 * k, -720 + Math.sin(a) * 760 * k];
    },
  },
  {
    // 3) Positano Terraced Harbor Promenade: scenic central cliff village bayfront.
    id: 'town',
    width: 12,
    count: 44,
    maxGrade: 0.08,
    point: (a: number): [number, number] => {
      const r = 410 + 36 * Math.sin(3 * a + 1.1) + 22 * Math.cos(2 * a);
      return [Math.cos(a) * r, 380 + Math.sin(a) * r];
    },
  },
  {
    // 4) Red-Rock Canyon Mesa Loop: NE gorge circuit with sweepers and jump sightlines.
    id: 'valley',
    width: 12,
    count: 68,
    maxGrade: 0.105,
    point: (a: number): [number, number] => {
      const k = 1 + 0.13 * Math.sin(4 * a + 0.8) + 0.05 * Math.cos(5 * a);
      return [1140 + Math.cos(a) * 580 * k, -680 + Math.sin(a) * 540 * k];
    },
  },
];

const CONNECTOR_SPECS: ReadonlyArray<ConnectorSpec> = [
  {
    // Iconic Harbor Gateway Boulevard straight through (0, 0), linking Town ↔ North Highway.
    id: 'connector-origin',
    width: 12,
    rough: [
      [0, -25], [0, 0], [0, -240], [0, -640], [0, -1100], [0, -1540], [0, -1980],
    ],
    start: 2,
    end: 0,
    maxGrade: 0.085,
  },
  {
    // Alpine North Spur: Summit pass descending to north coastal corniche.
    // Curves onto the highway from the north-east so the mouth meets the
    // host at a near-right angle instead of clipping the median lengthwise.
    id: 'connector-north',
    width: 11,
    rough: [[-1100, -1490], [-1125, -1580], [-1105, -1670], [-1090, -1740], [-1112, -1772], [-1135, -1806]],
    start: 1,
    end: 0,
    maxGrade: 0.11,
  },
  {
    // West Cliff Corniche: Alpine switchbacks sweeping down to the Harbor Promenade.
    id: 'connector-west',
    width: 11,
    rough: [[-640, -120], [-490, 95], [-340, 260]],
    start: 1,
    end: 2,
    maxGrade: 0.105,
  },
  {
    // SE Coastal Bay Overlook Spur: Harbor Promenade past villas toward East Lighthouse.
    id: 'connector-east',
    width: 11,
    rough: [[410, 420], [820, 450], [1260, 420], [1760, 320], [2180, 180]],
    start: 2,
    end: 0,
    maxGrade: 0.085,
  },
  {
    // Canyon North Spur: Red-Rock Mesa exit to north coastal corniche.
    // Sweeps north-west then straightens onto the highway at ~70 degrees so
    // the junction is a clean T rather than a backwards hook along the lanes.
    id: 'connector-valley-north',
    width: 11,
    rough: [[1100, -1230], [1060, -1340], [995, -1460], [930, -1590], [905, -1690], [915, -1750], [930, -1786]],
    start: 3,
    end: 0,
    maxGrade: 0.10,
  },
  {
    // Canyon-to-Harbor Scenic Spur: Terraced mesas down to the terraced village.
    id: 'connector-valley-south',
    width: 11,
    rough: [[820, -210], [640, 20], [460, 220], [360, 310]],
    start: 3,
    end: 2,
    maxGrade: 0.10,
  },
  {
    // UNPAVED GRAVEL RALLY BACKROAD: Eagle's Ridge (NW high saddle off switchbacks).
    id: 'connector-rally-west',
    width: 9.5,
    rough: [[-1740, -640], [-1920, -410], [-2040, -120], [-2160, 120]],
    start: 1,
    end: 0,
    maxGrade: 0.125,
  },
  {
    // UNPAVED GRAVEL RALLY BACKROAD: Red-Rock Dust Pass (high eastern ridge above canyon).
    id: 'connector-rally-east',
    width: 9.5,
    rough: [[1680, -760], [1880, -600], [2020, -340], [2140, -120]],
    start: 3,
    end: 0,
    maxGrade: 0.125,
  },
];

interface NearestAnchor {
  x: number;
  y: number;
  z: number;
  d2: number;
  /** Index of the nearest segment's first sample. */
  index: number;
  /** Position along that segment (0..1). */
  t: number;
  /** Arc length from the spline start to the nearest point. */
  arc: number;
}

function nearestOnSpline(spline: RoadSpline, x: number, z: number): NearestAnchor {
  const samples = spline.samples;
  const n = samples.length;
  let best = Number.POSITIVE_INFINITY;
  let bx = 0;
  let by = 0;
  let bz = 0;
  let bestI = 0;
  let bestT = 0;
  let bestArc = 0;
  const consider = (ia: number, ib: number): void => {
    const a = samples[ia].point;
    const b = samples[ib].point;
    const abx = b.x - a.x;
    const abz = b.z - a.z;
    const den = abx * abx + abz * abz;
    let t = den > 1e-9 ? ((x - a.x) * abx + (z - a.z) * abz) / den : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const px = a.x + abx * t;
    const pz = a.z + abz * t;
    const dx = x - px;
    const dz = z - pz;
    const d2 = dx * dx + dz * dz;
    if (d2 < best) {
      best = d2;
      bx = px;
      by = a.y + (b.y - a.y) * t;
      bz = pz;
      bestI = ia;
      bestT = t;
      bestArc = samples[ia].distance + Math.sqrt(den) * t;
    }
  };
  for (let i = 0; i < n - 1; i++) consider(i, i + 1);
  if (spline.closed && n > 1) consider(n - 1, 0);
  if (spline.closed && spline.length > 0) bestArc = wrapArc(bestArc, spline.length);
  return { x: bx, y: by, z: bz, d2: best, index: bestI, t: bestT, arc: bestArc };
}

/** Interpolated centerline pose at an exact arc length on a spline. */
/** Exact-arc centerline pose (world x/y/z, unit tangent x/z, wrapped arc). */
export interface ArcPose {
  x: number;
  y: number;
  z: number;
  tx: number;
  tz: number;
  s: number;
}

function poseAtArc(spline: RoadSpline, s: number, out: ArcPose): ArcPose {
  const samples = spline.samples;
  const n = samples.length;
  const length = spline.length;
  const target = spline.closed && length > 0 ? wrapArc(s, length) : clamp(s, 0, length);
  out.s = target;
  if (n === 0) {
    out.x = out.y = out.z = 0;
    out.tx = 0;
    out.tz = 1;
    return out;
  }
  if (n === 1) {
    const p = samples[0].point;
    const t = samples[0].tangent;
    out.x = p.x;
    out.y = p.y;
    out.z = p.z;
    out.tx = t.x;
    out.tz = t.z;
    return out;
  }
  // Binary search for the segment containing `target`.
  let lo = 0;
  let hi = spline.closed ? n : n - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (samples[mid].distance <= target) lo = mid;
    else hi = mid;
  }
  const ia = Math.min(lo, n - 1);
  const ib = (ia + 1) % n;
  const a = samples[ia].point;
  const b = samples[ib].point;
  const segLen = Math.hypot(b.x - a.x, b.z - a.z);
  const segStart = samples[ia].distance;
  const segSpan = ib === 0 ? Math.max(1e-6, length - segStart) : Math.max(1e-6, samples[ib].distance - segStart);
  const t = clamp((target - segStart) / segSpan, 0, 1);
  out.x = a.x + (b.x - a.x) * t;
  out.y = a.y + (b.y - a.y) * t;
  out.z = a.z + (b.z - a.z) * t;
  const a2 = samples[ia].tangent;
  const b2 = samples[ib].tangent;
  let tx = a2.x + (b2.x - a2.x) * t;
  let tz = a2.z + (b2.z - a2.z) * t;
  const hl = Math.hypot(tx, tz);
  if (hl > 1e-6) {
    tx /= hl;
    tz /= hl;
  } else if (segLen > 1e-6) {
    tx = (b.x - a.x) / segLen;
    tz = (b.z - a.z) / segLen;
  } else {
    tx = 0;
    tz = 1;
  }
  out.tx = tx;
  out.tz = tz;
  return out;
}

function densifyPolyline(
  points: ReadonlyArray<readonly [number, number]>,
  spacing: number,
): Array<[number, number]> {
  const out: Array<[number, number]> = [[points[0][0], points[0][1]]];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const n = Math.max(1, Math.ceil(len / spacing));
    for (let k = 1; k < n; k++) {
      const t = k / n;
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
    out.push([b[0], b[1]]);
  }
  return out;
}

/** One sampled ribbon column after trim/wrap handling. */
interface RibbonPoint {
  x: number;
  y: number;
  z: number;
  /** Horizontal unit right vector: (t.z, 0, -t.x) normalized. */
  rx: number;
  rz: number;
  /** Arc length used for V texturing. */
  dist: number;
  /** Asphalt-edge centerline heights (left/right, before lift). */
  yL: number;
  yR: number;
  /** Outer shoulder-edge centerline heights (left/right, before lift). */
  yOL: number;
  yOR: number;
  /**
   * Open connectors only: asphalt vertex heights (before lift) across the
   * width, left edge to right edge at JUNCTION_ASPHALT_ACROSS segments. Each
   * vertex is clamped to the host loop's surface field so the junction apron
   * conforms to the loop pavement. Closed loops keep null (flat cross-section).
   */
  across: Float64Array | null;
}

interface Trim {
  /** Arc length where the ribbon starts / ends. */
  start: number;
  end: number;
  /** Loop joined at each end (null for closed loops). */
  startLoop: RoadSpline | null;
  endLoop: RoadSpline | null;
}

const EMPTY_OPENINGS: JunctionOpening[] = [];
const EMPTY_JUNCTIONS: JunctionTopology[] = [];

/**
 * Road network: four closed spline loops, six connectors, ribbon meshes with
 * profile-driven textures, junction topology, raised highway median barriers
 * and a spatial hash for fast multi-spline surface queries.
 */
export class Roads implements RoadBlendQuery {
  readonly splines: RoadSpline[] = [];
  /** Shared profile for each spline (parallel to `splines`). */
  readonly profiles: RoadProfile[] = [];
  readonly group = new THREE.Group();
  /** Monotonic topology/profile revision (HUD cache key + QA). */
  revision = 1;
  /** Connector/host junction topology records. */
  readonly topology: JunctionTopology[] = [];
  /** Raised median barrier runs (geometry mirrors these; props builds colliders). */
  readonly medianRuns: MedianBarrierRun[] = [];

  private readonly terrain: Terrain;
  private readonly grid = new Map<number, number[]>();
  private readonly trims: Trim[] = [];
  private readonly profileBySpline = new Map<RoadSpline, RoadProfile>();
  private readonly openingsBySpline = new Map<RoadSpline, JunctionOpening[]>();
  private readonly junctionBySpline = new Map<RoadSpline, JunctionTopology[]>();
  private readonly asphaltMaterials = new Map<string, THREE.MeshStandardMaterial>();
  private readonly asphaltTextures = new Map<string, THREE.CanvasTexture>();
  private readonly asphaltRoughness = new Map<string, THREE.CanvasTexture>();
  private readonly gravelTexture: THREE.CanvasTexture;
  private readonly concreteTexture: THREE.CanvasTexture;
  private readonly shoulderMat: THREE.MeshStandardMaterial;
  private readonly curbMat: THREE.MeshStandardMaterial;
  private readonly medianMat: THREE.MeshStandardMaterial;
  private maxBlendDistance = 0;
  /** Ribbon columns per spline, kept so height queries can match the mesh. */
  private readonly ribbons: Array<RibbonPoint[] | null> = [];

  /**
   * Apply RC-02 vertical road-character lift to sampled centerline points.
   * Junction-pinned ends (open connectors) are left untouched so connectors
   * still meet host loops exactly. Lift is added after base grade limiting.
   */
  private applyRoadCharacterToSamples(
    spline: RoadSpline,
    lock: { start: number; end: number } | null,
  ): void {
    if (this.roadFeatures.length === 0) return;
    const samples = spline.samples;
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      if (lock) {
        const dStart = s.distance;
        const dEnd = spline.length - s.distance;
        if (dStart <= lock.start + 1e-3 || dEnd <= lock.end + 1e-3) continue;
      }
      const lift = this.roadCharacterLiftAt(spline, s.distance);
      if (lift !== 0) s.point.y += lift;
    }
  }

  /** Authored road-character catalog (RC-02). */
  readonly roadFeatures: readonly RoadFeature[] = ROAD_CATALOG;

  /**
   * Lift (meters) from the RC-02 road-character catalog at spline arc `s`.
   * Vertical-only: applied after grade limiting with junction ends pinned.
   * Safety: returns 0 inside junction mouth clearance and on the highway
   * bridge span (and its clearance margin), even if a feature were authored
   * there.
   */
  roadCharacterLiftAt(spline: RoadSpline, arc: number): number {
    if (this.roadFeatures.length === 0) return 0;
    const s = spline.closed ? wrapArc(arc, spline.length) : arc;
    if (this.roadCharacterBlocked(spline, s)) return 0;
    return catalogFeatureLift(this.roadFeatures, spline.id, s);
  }

  private roadCharacterBlocked(spline: RoadSpline, arc: number): boolean {
    const s = spline.closed ? wrapArc(arc, spline.length) : arc;
    if (this.isInOpening(spline, s, JUNCTION_CLEARANCE_M)) return true;
    if (!spline.closed) {
      if (s < JUNCTION_CLEARANCE_M || s > spline.length - JUNCTION_CLEARANCE_M) return true;
    }
    if (spline.id === 'highway') {
      const p = poseAtArc(spline, s, this.arcPose);
      if (isBridgeCoord(p.x, p.z)) return true;
      const ahead = poseAtArc(spline, wrapArc(s + BRIDGE_CLEARANCE_M, spline.length), this.arcPose);
      const behind = poseAtArc(spline, wrapArc(s - BRIDGE_CLEARANCE_M + spline.length, spline.length), this.arcPose);
      if (isBridgeCoord(ahead.x, ahead.z) || isBridgeCoord(behind.x, behind.z)) return true;
    }
    return false;
  }

  roadCharacterGradeAt(spline: RoadSpline, arc: number): number {
    if (this.roadFeatures.length === 0) return 0;
    const s = spline.closed ? wrapArc(arc, spline.length) : arc;
    if (this.roadCharacterBlocked(spline, s)) return 0;
    return catalogFeatureGrade(this.roadFeatures, spline.id, s);
  }

  roadCharacterFeatureAt(spline: RoadSpline, arc: number): RoadFeature | null {
    if (this.roadFeatures.length === 0) return null;
    const s = spline.closed ? wrapArc(arc, spline.length) : arc;
    if (this.roadCharacterBlocked(spline, s)) return null;
    return activeFeatureAt(this.roadFeatures, spline.id, s);
  }

  // Query scratch (single-threaded; avoids allocations in hot paths).
  private qSpline = 0;
  private qSegment = 0;
  private qSegT = 0;
  private qArc = 0;
  private qPx = 0;
  private qPy = 0;
  private qPz = 0;
  private qTx = 0;
  private qTy = 0;
  private qTz = 0;
  private qDist = 0;

  // Multi-spline candidate scratch.
  private candStamp = new Int32Array(16);
  private candBestI = new Int32Array(16);
  private candBestD2 = new Float64Array(16);
  private readonly candTouched: number[] = [];
  private candStampId = 0;
  private candN = 0;
  private readonly candSpline: number[] = [];
  private readonly candSeg: number[] = [];
  private readonly candSegT: number[] = [];
  private readonly candArc: number[] = [];
  private readonly candDist: number[] = [];
  private readonly candLateral: number[] = [];
  private readonly candPx: number[] = [];
  private readonly candPy: number[] = [];
  private readonly candPz: number[] = [];
  private readonly candTx: number[] = [];
  private readonly candTy: number[] = [];
  private readonly candTz: number[] = [];
  private readonly candTop: number[] = [];
  private readonly candApron: boolean[] = [];
  private readonly arcPose: ArcPose = { x: 0, y: 0, z: 0, tx: 0, tz: 1, s: 0 };

  constructor(scene: THREE.Scene, terrain: Terrain) {
    this.terrain = terrain;
    this.gravelTexture = createGravelTexture();
    this.concreteTexture = createConcreteTexture();
    this.shoulderMat = new THREE.MeshStandardMaterial({
      map: this.gravelTexture,
      roughness: 0.97,
      metalness: 0,
    });
    this.shoulderMat.name = 'road-shoulder';
    this.curbMat = new THREE.MeshStandardMaterial({
      map: this.concreteTexture,
      roughness: 0.9,
      metalness: 0,
    });
    this.curbMat.name = 'road-curb';
    this.medianMat = new THREE.MeshStandardMaterial({
      color: 0xc9c6bd,
      roughness: 0.86,
      metalness: 0,
    });
    this.medianMat.name = 'road-median';
    this.group.name = 'roads';

    this.buildNetwork();
    this.buildGrid();
    this.buildMeshes();
    this.buildMedianBarriers();
    this.revision = 1;
    scene.add(this.group);
  }

  // -------------------------------------------------------------- public API

  /**
   * Shared highway asphalt material (cached per physical width) for procedural
   * roads outside the static network (e.g. the endless highway mode).
   */
  highwayAsphaltMaterial(width: number): THREE.MeshStandardMaterial {
    return this.asphaltMaterial(profileFor('highway', width));
  }

  /**
   * Shared circuit asphalt material (cached per width) for the Horizon Ring
   * world built outside the static road network.
   */
  circuitAsphaltMaterial(width: number): THREE.MeshStandardMaterial {
    return this.asphaltMaterial(profileFor('circuit', width));
  }

  /** Shared profile for a spline in this network. */
  profileOf(spline: RoadSpline): RoadProfile {
    const known = this.profileBySpline.get(spline);
    if (known) return known;
    return profileForRoad(spline.id, spline.width);
  }

  /** Every spline within `radius` of (x, z), nearest first. */
  nearbyRoads(x: number, z: number, radius: number): RoadNearbyHit[] {
    const out: RoadNearbyHit[] = [];
    this.collectCandidates(x, z, radius);
    for (let i = 0; i < this.candN; i++) {
      const si = this.candSpline[i];
      out.push({
        spline: this.splines[si],
        profile: this.profiles[si],
        distance: this.candDist[i],
        lateral: this.candLateral[i],
        arc: this.candArc[i],
      });
    }
    out.sort((a, b) => a.distance - b.distance);
    return out;
  }

  /**
   * Multi-spline surface resolver: every candidate within `radius`, carrying
   * the exact drawn ribbon height (or apron) where the point is on pavement
   * and the profile shoulder height otherwise. Sorted by visible priority
   * (top rendered surface first, then nearest).
   */
  querySurfaces(x: number, z: number, radius: number, out: RoadSurfaceHit[] = []): RoadSurfaceHit[] {
    out.length = 0;
    this.collectCandidates(x, z, radius);
    for (let i = 0; i < this.candN; i++) {
      const si = this.candSpline[i];
      const spline = this.splines[si];
      const profile = this.profiles[si];
      const closed = spline.closed;
      const lift = closed ? ASPHALT_LIFT : CONNECTOR_ASPHALT_LIFT;
      const top = this.candTop[i];
      const onPavement = !Number.isNaN(top);
      const shoulderW = shoulderWidthOf(profile);
      const d = this.candDist[i];
      const surfaceY = onPavement
        ? top
        : this.candPy[i] +
          lift * (1 - smoothstep(spline.width * 0.5 - 0.5, spline.width * 0.5 + shoulderW, d));
      out.push({
        spline,
        profile,
        distance: d,
        lateral: this.candLateral[i],
        arc: this.candArc[i],
        onPavement,
        onApron: this.candApron[i],
        surfaceY,
        priority: closed ? 2 : 1,
      });
    }
    out.sort((a, b) => {
      if (a.onPavement !== b.onPavement) return a.onPavement ? -1 : 1;
      if (a.onPavement && b.onPavement) {
        const diff = b.surfaceY - a.surfaceY;
        if (Math.abs(diff) > 1e-4) return diff;
        if (a.priority !== b.priority) return b.priority - a.priority;
      }
      return a.distance - b.distance;
    });
    return out;
  }

  /** First (highest-priority) surface hit at (x, z) within radius, or null. */
  primarySurface(x: number, z: number, radius: number): RoadSurfaceHit | null {
    this.collectCandidates(x, z, radius);
    let best = -1;
    for (let i = 0; i < this.candN; i++) {
      if (this.candidateBetter(i, best)) best = i;
    }
    if (best < 0) return null;
    const si = this.candSpline[best];
    const spline = this.splines[si];
    const profile = this.profiles[si];
    const top = this.candTop[best];
    const onPavement = !Number.isNaN(top);
    const shoulderW = shoulderWidthOf(profile);
    const d = this.candDist[best];
    return {
      spline,
      profile,
      distance: d,
      lateral: this.candLateral[best],
      arc: this.candArc[best],
      onPavement,
      onApron: this.candApron[best],
      surfaceY: onPavement
        ? top
        : this.candPy[best] +
          (spline.closed ? ASPHALT_LIFT : CONNECTOR_ASPHALT_LIFT) *
            (1 - smoothstep(spline.width * 0.5 - 0.5, spline.width * 0.5 + shoulderW, d)),
      priority: spline.closed ? 2 : 1,
    };
  }

  /** True when candidate `i` beats candidate `j` (j may be -1). */
  private candidateBetter(i: number, j: number): boolean {
    if (j < 0) return true;
    const ti = this.candTop[i];
    const tj = this.candTop[j];
    const oi = !Number.isNaN(ti);
    const oj = !Number.isNaN(tj);
    if (oi !== oj) return oi;
    if (oi) {
      if (Math.abs(ti - tj) > 1e-4) return ti > tj;
      const pi = this.splines[this.candSpline[i]].closed ? 2 : 1;
      const pj = this.splines[this.candSpline[j]].closed ? 2 : 1;
      if (pi !== pj) return pi > pj;
    }
    return this.candDist[i] < this.candDist[j];
  }

  /** Openings (host arc intervals) where connectors open through `spline`. */
  junctionOpenings(spline: RoadSpline): JunctionOpening[] {
    return this.openingsBySpline.get(spline) ?? EMPTY_OPENINGS;
  }

  /** Topology records attached to a spline (as host or as connector). */
  junctionsOf(spline: RoadSpline): JunctionTopology[] {
    return this.junctionBySpline.get(spline) ?? EMPTY_JUNCTIONS;
  }

  /** Signed opening margin on `spline` at `arc`: positive inside, negative outside. */
  openingMargin(spline: RoadSpline, arc: number): number {
    const ops = this.openingsBySpline.get(spline);
    if (!ops || ops.length === 0) return -Infinity;
    let best = -Infinity;
    for (let i = 0; i < ops.length; i++) {
      const m = openingInsideMargin(arc, ops[i], spline.length);
      if (m > best) best = m;
    }
    return best;
  }

  /** True when `arc` on `spline` falls inside a topology opening (plus pad). */
  isInOpening(spline: RoadSpline, arc: number, pad = 0): boolean {
    return this.openingMargin(spline, arc) >= -pad;
  }

  /**
   * Junction record touching arc length `s` on `spline`: for a host spline
   * the mouth interval containing `s`; for a connector the end record when `s`
   * is inside its trimmed mouth zone.
   */
  junctionAt(spline: RoadSpline, s: number): JunctionTopology | null {
    const recs = this.junctionBySpline.get(spline);
    if (!recs) return null;
    const a = spline.closed && spline.length > 0 ? wrapArc(s, spline.length) : s;
    for (let i = 0; i < recs.length; i++) {
      const rec = recs[i];
      if (rec.host === spline) {
        if (openingInsideMargin(a, {
          junctionId: rec.id,
          connectorId: rec.connector.id,
          connectorEnd: rec.connectorEnd,
          hostArc: rec.hostArc,
          halfSpan: rec.mouthHalfWidth,
          start: rec.mouthArcStart,
          end: rec.mouthArcEnd,
        }, spline.length) >= 0) return rec;
      } else if (rec.connector === spline) {
        if (rec.connectorEnd === 'start') {
          if (a >= 0 && a <= rec.trimStart + rec.mouthHalfWidth) return rec;
        } else if (a <= spline.length && a >= spline.length - rec.trimEnd - rec.mouthHalfWidth) {
          return rec;
        }
      }
    }
    return null;
  }

  /** True when (x, z) is near a connector mouth (topology-derived exclusion). */
  nearJunction(x: number, z: number, margin = 0): boolean {
    if (this.topology.length === 0) return false;
    if (!this.nearest(x, z, 46 + margin)) return false;
    const spline = this.splines[this.qSpline];
    const profile = this.profiles[this.qSpline];
    const arc = this.qArc;
    // Host side: inside (or within margin of) a mouth interval on its shoulder.
    if (this.openingsBySpline.has(spline)) {
      const m = this.openingMargin(spline, arc);
      if (m >= -margin && this.qDist <= spline.width * 0.5 + shoulderWidthOf(profile) + 2 + margin) {
        return true;
      }
    }
    // Connector side: trimmed mouth band near either host.
    const recs = this.junctionBySpline.get(spline);
    if (recs) {
      for (let i = 0; i < recs.length; i++) {
        const rec = recs[i];
        if (rec.connector !== spline) continue;
        if (rec.connectorEnd === 'start') {
          if (arc <= rec.trimStart + rec.mouthHalfWidth + margin) return true;
        } else if (arc >= spline.length - rec.trimEnd - rec.mouthHalfWidth - margin) {
          return true;
        }
      }
    }
    return false;
  }

  /** Shared gravel shoulder material for procedural road shoulders. */
  get gravelMaterial(): THREE.MeshStandardMaterial {
    return this.shoulderMat;
  }

  /** Shared concrete material (curbs, bridge fascias and piers). */
  get concreteMaterial(): THREE.MeshStandardMaterial {
    return this.curbMat;
  }

  /**
   * Nearest road (lateral distance <= maxDistance) or null. The returned hit
   * is freshly allocated; `point` is the centerline position with the leveled
   * road Y, `distance` is the horizontal lateral distance, `tangent` is the
   * normalized direction of travel along the spline.
   */
  closest(x: number, z: number, maxDistance = 50): RoadHit | null {
    if (!this.nearest(x, z, maxDistance)) return null;
    return {
      spline: this.splines[this.qSpline],
      index: this.qSegment,
      distance: this.qDist,
      point: new THREE.Vector3(this.qPx, this.qPy, this.qPz),
      tangent: new THREE.Vector3(this.qTx, this.qTy, this.qTz),
    };
  }

  /**
   * Exact drawn asphalt height at (x, z) for a ribbon column set, replicating
   * the ribbon's two triangles per quad (including the junction edge clamps
   * and cross-slope). Null when the point is not over drawn asphalt.
   */
  private ribbonSurfaceAt(
    splineIndex: number,
    segIndex: number,
    segT: number,
    x: number,
    z: number,
    lift: number,
  ): number | null {
    const spline = this.splines[splineIndex];
    const pts = this.ribbons[splineIndex];
    if (!pts || pts.length < 2) return null;
    const hw = spline.width * 0.5;
    const samples = spline.samples;
    const ia = segIndex;
    const ib = ia + 1 < samples.length ? ia + 1 : 0;
    const a = samples[ia].point;
    const b = samples[ib].point;
    const segLen = Math.hypot(b.x - a.x, b.z - a.z);
    let arc = samples[ia].distance + segLen * segT;
    if (spline.closed && spline.length > 0 && arc >= spline.length) arc -= spline.length;
    const first = pts[0].dist;
    const last = pts[pts.length - 1].dist;
    if (arc < first - 0.01 || arc > last + 0.01) return null;
    let lo = 0;
    let hi = pts.length - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (pts[mid].dist <= arc) lo = mid;
      else hi = mid;
    }
    const p0 = pts[lo];
    const p1 = pts[hi];
    const span = p1.dist - p0.dist;
    if (span <= 1e-9) return p0.yL + lift;

    // Barycentric test against the actual drawn triangles. The ribbon's right
    // vectors differ per column, so a chord-relative lateral fraction does not
    // exactly reproduce the mesh; the triangle test does.
    const tri = (
      ax: number, ay: number, az: number,
      bx: number, by: number, bz: number,
      cx: number, cy: number, cz: number,
    ): number | null => {
      const ux = bx - ax;
      const uz = bz - az;
      const vx = cx - ax;
      const vz = cz - az;
      const den = ux * vz - uz * vx;
      if (Math.abs(den) < 1e-12) return null;
      const wx = x - ax;
      const wz = z - az;
      const u = (wx * vz - wz * vx) / den;
      const v = (ux * wz - uz * wx) / den;
      const w = 1 - u - v;
      if (u < -1e-5 || v < -1e-5 || w < -1e-5) return null;
      return ay * w + by * u + cy * v;
    };
    const quad = (q: number): number | null => {
      if (q < 0 || q + 1 >= pts.length) return null;
      const q0 = pts[q];
      const q1 = pts[q + 1];
      const a0 = q0.across;
      const a1 = q1.across;
      if (a0 !== null && a1 !== null) {
        // Subdivided connector ribbon: test every lateral quad strip with the
        // exact same triangles as buildAsphaltMesh.
        const an = a0.length - 1;
        let best: number | null = null;
        for (let k = 0; k < an; k++) {
          const u0 = -hw + (2 * hw * k) / an;
          const u1 = -hw + (2 * hw * (k + 1)) / an;
          const alx = q0.x + q0.rx * u0;
          const alz = q0.z + q0.rz * u0;
          const arx = q0.x + q0.rx * u1;
          const arz = q0.z + q0.rz * u1;
          const blx = q1.x + q1.rx * u0;
          const blz = q1.z + q1.rz * u0;
          const brx = q1.x + q1.rx * u1;
          const brz = q1.z + q1.rz * u1;
          const hit1 = tri(
            alx, a0[k] + lift, alz,
            blx, a1[k] + lift, blz,
            arx, a0[k + 1] + lift, arz,
          );
          const hit2 = tri(
            arx, a0[k + 1] + lift, arz,
            blx, a1[k] + lift, blz,
            brx, a1[k + 1] + lift, brz,
          );
          if (hit1 !== null && (best === null || hit1 > best)) best = hit1;
          if (hit2 !== null && (best === null || hit2 > best)) best = hit2;
        }
        return best;
      }
      const alx = q0.x - q0.rx * hw;
      const alz = q0.z - q0.rz * hw;
      const arx = q0.x + q0.rx * hw;
      const arz = q0.z + q0.rz * hw;
      const blx = q1.x - q1.rx * hw;
      const blz = q1.z - q1.rz * hw;
      const brx = q1.x + q1.rx * hw;
      const brz = q1.z + q1.rz * hw;
      // Triangle (a, c, b), then (b, c, d), matching buildAsphaltMesh.
      const hit1 = tri(
        alx, q0.yL + lift, alz,
        blx, q1.yL + lift, blz,
        arx, q0.yR + lift, arz,
      );
      const hit2 = tri(
        arx, q0.yR + lift, arz,
        blx, q1.yL + lift, blz,
        brx, q1.yR + lift, brz,
      );
      if (hit1 === null) return hit2;
      if (hit2 === null) return hit1;
      return hit1 > hit2 ? hit1 : hit2;
    };
    let top: number | null = null;
    for (let q = lo - 2; q <= lo + 2; q++) {
      const hit = quad(q);
      if (hit !== null && (top === null || hit > top)) top = hit;
    }
    // No triangle covers (x, z): the point lies outside the drawn ribbon (past
    // the edge or between rotated columns), so it is not pavement. Never
    // invent a surface here: a phantom apron would mark the verge as asphalt
    // and mask connector poke-through under host loops.
    return top;
  }

  /**
   * Drive-surface height + terrain blend weight near (x, z), or null when the
   * point is farther than the flat verge + shoulder from every road. Uses the
   * multi-spline resolver: the highest drawn pavement wins at overlaps, the
   * profile shoulder eases the drive surface out to natural terrain, and the
   * returned surface kind is profile/resolver driven.
   */
  roadHeightNear(
    x: number,
    z: number,
    out?: RoadHeightSample,
  ): RoadHeightSample | null {
    const limit = this.maxBlendDistance;
    if (limit <= 0) return null;
    this.collectCandidates(x, z, limit);
    if (this.candN === 0) return null;

    let best = -1;
    for (let i = 0; i < this.candN; i++) {
      const si = this.candSpline[i];
      const hw = this.splines[si].width * 0.5;
      if (this.candDist[i] > hw + FLAT_VERGE + BLEND_SHOULDER) continue;
      if (this.candidateBetter(i, best)) best = i;
    }
    if (best < 0) return null;

    const si = this.candSpline[best];
    const spline = this.splines[si];
    const profile = this.profiles[si];
    const halfWidth = spline.width * 0.5;
    const shoulderW = shoulderWidthOf(profile);
    const flat = halfWidth + FLAT_VERGE;
    const d = this.candDist[best];
    let weight: number;
    if (d <= flat) {
      weight = 1;
    } else {
      const t = (d - flat) / BLEND_SHOULDER;
      if (t >= 1) return null;
      weight = 1 - t * t * (3 - 2 * t);
    }
    const res = out ?? {
      height: 0,
      weight: 0,
      distance: 0,
      halfWidth: 0,
      bedCarve: 0,
    };
    const lift = spline.closed ? ASPHALT_LIFT : CONNECTOR_ASPHALT_LIFT;
    const top = this.candTop[best];
    const onPavement = !Number.isNaN(top);
    const shoulderFade = smoothstep(halfWidth - 0.5, halfWidth + shoulderW, d);
    let height = onPavement
      ? top
      : this.candPy[best] + lift * (1 - shoulderFade);
    const bedCarve =
      BED_CARVE * (1 - smoothstep(halfWidth - 0.2, halfWidth + shoulderW, d));

    const isRally = spline.id.includes('rally');
    const isBridge = spline.id === 'highway' && isBridgeCoord(x, z);
    res.height = height;
    res.weight = weight;
    res.distance = d;
    res.halfWidth = halfWidth;
    res.bedCarve = bedCarve;
    res.isBridge = isBridge;
    res.surface = onPavement || d <= halfWidth + 0.05
      ? isRally
        ? 'dirt'
        : 'asphalt'
      : d <= halfWidth + shoulderW
        ? 'dirt'
        : 'grass';
    res.shoulderWidth = shoulderW;
    res.profileKind = profile.kind;
    res.onApron = this.candApron[best];
    return res;
  }

  /**
   * Release GPU resources owned by the road network (ribbon geometries,
   * shared materials and procedural textures) and detach the group. Queries
   * keep working against the sampled spline data, but nothing is drawn.
   */
  dispose(): void {
    this.group.removeFromParent();
    for (const child of this.group.children) {
      if (child instanceof THREE.Mesh) child.geometry.dispose();
    }
    this.group.clear();
    for (const material of this.asphaltMaterials.values()) material.dispose();
    for (const texture of this.asphaltTextures.values()) texture.dispose();
    for (const texture of this.asphaltRoughness.values()) texture.dispose();
    this.asphaltMaterials.clear();
    this.asphaltTextures.clear();
    this.asphaltRoughness.clear();
    this.shoulderMat.dispose();
    this.curbMat.dispose();
    this.medianMat.dispose();
    this.gravelTexture.dispose();
    this.concreteTexture.dispose();
    this.grid.clear();
    this.trims.length = 0;
    this.topology.length = 0;
    this.medianRuns.length = 0;
    this.openingsBySpline.clear();
    this.junctionBySpline.clear();
    this.ribbons.length = 0;
  }

  // ------------------------------------------------------------ network build

  private buildNetwork(): void {
    const loopSplines: RoadSpline[] = [];

    for (const spec of LOOP_SPECS) {
      const xz: Array<[number, number]> = [];
      for (let i = 0; i < spec.count; i++) {
        xz.push(spec.point((i / spec.count) * Math.PI * 2));
      }
      const raw = xz.map(([x, z]) => {
        if (spec.id === 'highway' && z > 1060 && Math.abs(x) < BRIDGE_HALF_SPAN_X + 180) {
          // Graceful arched suspension bridge span over the southern Amalfi bay!
          const t = Math.max(0, 1 - Math.abs(x) / (BRIDGE_HALF_SPAN_X + 180));
          const bridgeY = BRIDGE_DECK_Y + BRIDGE_ARCH_RISE * Math.sin(t * Math.PI * 0.5);
          return Math.max(this.terrain.baseHeightAt(x, z), bridgeY);
        }
        return this.terrain.baseHeightAt(x, z);
      });
      const heights = this.smoothClosedProfile(raw);
      const points = xz.map(([x, z], i) => new THREE.Vector3(x, heights[i], z));
      const curve = new THREE.CatmullRomCurve3(points, true, 'centripetal', 0.5);
      const spline = this.sampleCurve(spec.id, spec.width, true, curve);
      // The curve can overshoot the smoothed control heights, so enforce the
      // grade limit on the actual sampled centerline the car and mesh use.
      limitClosedGrades(spline.samples, spec.maxGrade);
      refreshTangents(true, spline.samples);
      const profile = profileForRoad(spec.id, spec.width);
      this.splines.push(spline);
      this.profiles.push(profile);
      this.profileBySpline.set(spline, profile);
      this.trims.push({ start: 0, end: 0, startLoop: null, endLoop: null });
      loopSplines.push(spline);
    }

    const connectorSpecs: Array<{ spline: RoadSpline; spec: ConnectorSpec; trim: Trim; startLoop: RoadSpline; endLoop: RoadSpline }> = [];
    for (const spec of CONNECTOR_SPECS) {
      const { spline, trim } = this.buildConnector(
        spec,
        loopSplines[spec.start],
        loopSplines[spec.end],
      );
      const profile = profileFor('connector', spline.width);
      this.splines.push(spline);
      this.profiles.push(profile);
      this.profileBySpline.set(spline, profile);
      this.trims.push(trim);
      connectorSpecs.push({ spline, spec, trim, startLoop: loopSplines[spec.start], endLoop: loopSplines[spec.end] });
    }

    this.buildTopology();

    // RC-02: apply vertical road character after base grade limiting and after
    // topology is known (so junction openings are respected). Junction mouths /
    // bridge spans are protected by roadCharacterLiftAt() guards and connector
    // endpoints remain pinned to host loops.
    for (const spline of loopSplines) {
      this.applyRoadCharacterToSamples(spline, null);
      refreshTangents(true, spline.samples);
    }
    for (const c of connectorSpecs) {
      const lockStart = c.startLoop.width * 0.5 + FLAT_VERGE;
      const lockEnd = c.endLoop.width * 0.5 + FLAT_VERGE;
      this.applyRoadCharacterToSamples(c.spline, { start: lockStart, end: lockEnd });
      const samples = c.spline.samples;
      // Re-pin to host loop surfaces after lift (defensive).
      for (const sample of samples) {
        const dStart = sample.distance;
        const dEnd = c.spline.length - sample.distance;
        if (dStart < JUNCTION_MATCH_OUT) {
          const q = nearestOnSpline(c.startLoop, sample.point.x, sample.point.z);
          const w = 1 - smoothstep(c.startLoop.width * 0.5 + FLAT_VERGE, JUNCTION_MATCH_OUT, dStart);
          if (w > 0) sample.point.y += (q.y - sample.point.y) * w;
        }
        if (dEnd < JUNCTION_MATCH_OUT) {
          const q = nearestOnSpline(c.endLoop, sample.point.x, sample.point.z);
          const w = 1 - smoothstep(c.endLoop.width * 0.5 + FLAT_VERGE, JUNCTION_MATCH_OUT, dEnd);
          if (w > 0) sample.point.y += (q.y - sample.point.y) * w;
        }
      }
      for (const sample of samples) {
        const p = sample.point;
        const qA = nearestOnSpline(c.startLoop, p.x, p.z);
        if (Math.sqrt(qA.d2) <= c.startLoop.width * 0.5 + 0.75) {
          const maxY = qA.y + ASPHALT_LIFT - CONNECTOR_ASPHALT_LIFT - JUNCTION_CLEARANCE;
          if (p.y > maxY) p.y = maxY;
        }
        const qB = nearestOnSpline(c.endLoop, p.x, p.z);
        if (Math.sqrt(qB.d2) <= c.endLoop.width * 0.5 + 0.75) {
          const maxY = qB.y + ASPHALT_LIFT - CONNECTOR_ASPHALT_LIFT - JUNCTION_CLEARANCE;
          if (p.y > maxY) p.y = maxY;
        }
      }
      refreshTangents(false, c.spline.samples);
    }

    let maxBlend = 0;
    for (const spline of this.splines) {
      maxBlend = Math.max(maxBlend, spline.width * 0.5 + FLAT_VERGE + BLEND_SHOULDER);
    }
    this.maxBlendDistance = maxBlend;
  }

  /** Build junction topology records + host openings from connector anchors. */
  private buildTopology(): void {
    this.topology.length = 0;
    this.openingsBySpline.clear();
    this.junctionBySpline.clear();
    const addOpening = (host: RoadSpline, op: JunctionOpening): void => {
      let list = this.openingsBySpline.get(host);
      if (!list) {
        list = [];
        this.openingsBySpline.set(host, list);
      }
      list.push(op);
    };
    const addJunction = (spline: RoadSpline, rec: JunctionTopology): void => {
      let list = this.junctionBySpline.get(spline);
      if (!list) {
        list = [];
        this.junctionBySpline.set(spline, list);
      }
      list.push(rec);
    };
    let recIndex = 0;
    for (let i = 0; i < this.splines.length; i++) {
      const connector = this.splines[i];
      const trim = this.trims[i];
      if (connector.closed || trim.startLoop === null || trim.endLoop === null) continue;
      const samples = connector.samples;
      const n = samples.length;
      if (n < 2) continue;
      const connProfile = this.profiles[i];
      const ends: Array<{
        host: RoadSpline;
        end: 'start' | 'end';
        x: number;
        z: number;
        ctx: number;
        ctz: number;
      }> = [
        {
          host: trim.startLoop,
          end: 'start',
          x: samples[0].point.x,
          z: samples[0].point.z,
          ctx: samples[1].point.x - samples[0].point.x,
          ctz: samples[1].point.z - samples[0].point.z,
        },
        {
          host: trim.endLoop,
          end: 'end',
          x: samples[n - 1].point.x,
          z: samples[n - 1].point.z,
          ctx: samples[n - 1].point.x - samples[n - 2].point.x,
          ctz: samples[n - 1].point.z - samples[n - 2].point.z,
        },
      ];
      for (const e of ends) {
        const host = e.host;
        const hSamples = host.samples;
        if (hSamples.length < 2) continue;
        const qh = nearestOnSpline(host, e.x, e.z);
        const ha = hSamples[qh.index].point;
        const hb = hSamples[(qh.index + 1) % hSamples.length].point;
        let htx = hb.x - ha.x;
        let htz = hb.z - ha.z;
        const hl = Math.hypot(htx, htz) || 1;
        htx /= hl;
        htz /= hl;
        let ctx = e.ctx;
        let ctz = e.ctz;
        const cl = Math.hypot(ctx, ctz) || 1;
        ctx /= cl;
        ctz /= cl;
        const sinAngle = Math.abs(ctx * htz - ctz * htx);
        const connHalf = connector.width * 0.5;
        const connShoulder = shoulderWidthOf(connProfile);
        const mouth = clamp(
          (connHalf + connShoulder + 1.2) / Math.max(sinAngle, 0.3) + 1.5,
          7,
          26,
        );
        const hostLength = host.length;
        const hostArc = wrapArc(qh.arc, hostLength);
        const mouthArcStart = wrapArc(hostArc - mouth, hostLength);
        const mouthArcEnd = wrapArc(hostArc + mouth, hostLength);
        const rec: JunctionTopology = {
          id: `junction-${recIndex++}-${connector.id}-${e.end}`,
          connector,
          host,
          hostArc,
          connectorEnd: e.end,
          mouthHalfWidth: mouth,
          mouthArcStart,
          mouthArcEnd,
          trimStart: trim.start,
          trimEnd: trim.end,
          priority: 'host',
          laneLinks: [
            {
              fromLane: 0,
              toLane: 0,
              mergeArc:
                e.end === 'start'
                  ? trim.start + 28
                  : connector.length - trim.end - 28,
            },
          ],
        };
        this.topology.push(rec);
        addJunction(host, rec);
        addJunction(connector, rec);
        addOpening(host, {
          junctionId: rec.id,
          connectorId: connector.id,
          connectorEnd: e.end,
          hostArc,
          halfSpan: mouth,
          start: mouthArcStart,
          end: mouthArcEnd,
        });
      }
    }
  }

  /** Smooth loop control-point heights (two circular moving-average passes). */
  private smoothClosedProfile(raw: number[]): number[] {
    const n = raw.length;
    let h = raw.slice();
    for (let pass = 0; pass < 2; pass++) {
      const next = new Array<number>(n);
      for (let i = 0; i < n; i++) {
        next[i] = 0.25 * h[(i + n - 1) % n] + 0.5 * h[i] + 0.25 * h[(i + 1) % n];
      }
      h = next;
    }
    return h;
  }

  /** Clamp interior connector heights to maxGrade while pinning both ends. */
  private levelOpenProfile(
    heights: number[],
    xs: number[],
    zs: number[],
    maxGrade: number,
  ): void {
    const n = heights.length;
    for (let pass = 0; pass < 100; pass++) {
      for (let i = 1; i < n - 1; i++) {
        const maxD = maxGrade * Math.hypot(xs[i] - xs[i - 1], zs[i] - zs[i - 1]);
        heights[i] = clamp(heights[i], heights[i - 1] - maxD, heights[i - 1] + maxD);
      }
      for (let i = n - 2; i >= 1; i--) {
        const maxD = maxGrade * Math.hypot(xs[i + 1] - xs[i], zs[i + 1] - zs[i]);
        heights[i] = clamp(heights[i], heights[i + 1] - maxD, heights[i + 1] + maxD);
      }
    }
  }

  /**
   * Exact arc-length trim for one connector end: the first/last point along
   * the sampled connector at which its centerline is `hostHalf - overlap` from
   * the host centerline, i.e. 3 m inside the host pavement edge. Returns the
   * trim length measured from that connector end.
   */
  private trimArcForHost(spline: RoadSpline, host: RoadSpline, fromStart: boolean): number {
    const samples = spline.samples;
    const n = samples.length;
    if (n < 2) return 0;
    const half = host.width * 0.5;
    // Trim where the connector centerline leaves the band that must stay
    // buried under the host: |lateral from host centerline| < half - overlap.
    // Interpolate the exact crossing between the bracketing 3 m samples so the
    // drawn connector overlaps the host pavement by a full JUNCTION_OVERLAP.
    const inner = Math.max(0, half - JUNCTION_OVERLAP - JUNCTION_TRIM_INSET);
    let prevArc = 0;
    let prevDist = 0;
    const count = n;
    for (let k = 0; k < count; k++) {
      const i = fromStart ? k : n - 1 - k;
      const s = samples[i];
      const arc = fromStart ? s.distance : spline.length - s.distance;
      const q = nearestOnSpline(host, s.point.x, s.point.z);
      const dist = Math.sqrt(q.d2);
      if (dist >= inner) {
        const span = dist - prevDist;
        const t = k === 0 || span <= 1e-9 ? 0 : clamp((inner - prevDist) / span, 0, 1);
        const trim = prevArc + (arc - prevArc) * t;
        return clamp(trim, 0, spline.length * 0.5);
      }
      prevArc = arc;
      prevDist = dist;
    }
    return clamp(prevArc, 0, spline.length * 0.5);
  }

  private buildConnector(
    spec: ConnectorSpec,
    startLoop: RoadSpline,
    endLoop: RoadSpline,
  ): { spline: RoadSpline; trim: Trim } {
    const dense = densifyPolyline(spec.rough, CONNECTOR_SPACING);
    const n = dense.length;
    const xs = dense.map((p) => p[0]);
    const zs = dense.map((p) => p[1]);

    // Snap both endpoints onto the loops being connected.
    const startAnchor = nearestOnSpline(startLoop, xs[0], zs[0]);
    const endAnchor = nearestOnSpline(endLoop, xs[n - 1], zs[n - 1]);
    xs[0] = startAnchor.x;
    zs[0] = startAnchor.z;
    xs[n - 1] = endAnchor.x;
    zs[n - 1] = endAnchor.z;

    // The rough polyline can overshoot the snapped anchor, leaving its first
    // dense points behind the loop edge. Left alone, the Catmull-Rom curve
    // hooks backwards out of the junction and runs alongside the loop again.
    // Replace those backward points with a short lead-in aimed at the first
    // forward point (and the mirror image at the end).
    {
      const ux = endAnchor.x - startAnchor.x;
      const uz = endAnchor.z - startAnchor.z;
      const ulen = Math.hypot(ux, uz);
      if (ulen > 1e-6) {
        const dx = ux / ulen;
        const dz = uz / ulen;
        let firstAhead = -1;
        for (let i = 1; i < n - 1; i++) {
          const proj = (xs[i] - startAnchor.x) * dx + (zs[i] - startAnchor.z) * dz;
          if (proj > CONNECTOR_SPACING * 0.5) {
            firstAhead = i;
            break;
          }
        }
        if (firstAhead > 1) {
          for (let i = 1; i < firstAhead; i++) {
            const t = i / firstAhead;
            xs[i] = startAnchor.x + (xs[firstAhead] - startAnchor.x) * t;
            zs[i] = startAnchor.z + (zs[firstAhead] - startAnchor.z) * t;
          }
        }
        let lastAhead = -1;
        for (let i = n - 2; i >= 1; i--) {
          const proj = (endAnchor.x - xs[i]) * dx + (endAnchor.z - zs[i]) * dz;
          if (proj > CONNECTOR_SPACING * 0.5) {
            lastAhead = i;
            break;
          }
        }
        if (lastAhead >= 0 && lastAhead < n - 2) {
          for (let i = lastAhead + 1; i < n - 1; i++) {
            const t = (i - lastAhead) / (n - 1 - lastAhead);
            xs[i] = xs[lastAhead] + (endAnchor.x - xs[lastAhead]) * t;
            zs[i] = zs[lastAhead] + (endAnchor.z - zs[lastAhead]) * t;
          }
        }
      }
    }

    // Sample ground heights, pinning endpoints to the loop heights.
    const heights = new Array<number>(n);
    heights[0] = startAnchor.y;
    heights[n - 1] = endAnchor.y;
    for (let i = 1; i < n - 1; i++) {
      heights[i] = this.terrain.baseHeightAt(xs[i], zs[i]);
    }

    // Near junctions, ease connector heights toward the loop elevation so
    // overlapping corridors (and the coarse terrain mesh) agree in height.
    for (let i = 1; i < n - 1; i++) {
      const a = nearestOnSpline(startLoop, xs[i], zs[i]);
      const wa = 1 - smoothstep(JUNCTION_BLEND_IN, JUNCTION_BLEND_OUT, Math.sqrt(a.d2));
      if (wa > 0) heights[i] += (a.y - heights[i]) * wa;
      const b = nearestOnSpline(endLoop, xs[i], zs[i]);
      const wb = 1 - smoothstep(JUNCTION_BLEND_IN, JUNCTION_BLEND_OUT, Math.sqrt(b.d2));
      if (wb > 0) heights[i] += (b.y - heights[i]) * wb;
    }

    // One light interior smoothing pass removes sharp kinks between the
    // densified control points while endpoints stay pinned to the loops.
    if (n > 2) {
      const smoothed = heights.slice();
      for (let i = 1; i < n - 1; i++) {
        smoothed[i] = 0.25 * heights[i - 1] + 0.5 * heights[i] + 0.25 * heights[i + 1];
      }
      for (let i = 1; i < n - 1; i++) heights[i] = smoothed[i];
    }

    // If the endpoints differ by more than the nominal grade can cover, raise
    // the effective limit so the pinned-endpoint profile stays smooth instead
    // of fighting itself into a spike at one end.
    let controlLength = 0;
    for (let i = 0; i < n - 1; i++) {
      controlLength += Math.hypot(xs[i + 1] - xs[i], zs[i + 1] - zs[i]);
    }
    const controlRequired =
      Math.abs(heights[n - 1] - heights[0]) / Math.max(controlLength, 1);
    const controlGrade = Math.max(spec.maxGrade, controlRequired * 1.02 + 0.002);
    this.levelOpenProfile(heights, xs, zs, controlGrade);

    const points: THREE.Vector3[] = new Array(n);
    for (let i = 0; i < n; i++) {
      points[i] = new THREE.Vector3(xs[i], heights[i], zs[i]);
    }
    const curve = new THREE.CatmullRomCurve3(points, false, 'centripetal', 0.5);
    const spline = this.sampleCurve(spec.id, spec.width, false, curve);

    // Pull sampled centerlines onto the loop surface through the junction
    // footprint, then ease back to the connector's own profile. This keeps
    // the coarse terrain shelf continuous across the overlap.
    for (const sample of spline.samples) {
      const p = sample.point;
      const dStart = sample.distance;
      if (dStart < JUNCTION_MATCH_OUT) {
        const q = nearestOnSpline(startLoop, p.x, p.z);
        const w =
          1 -
          smoothstep(
            startLoop.width * 0.5 + FLAT_VERGE,
            JUNCTION_MATCH_OUT,
            dStart,
          );
        if (w > 0) p.y += (q.y - p.y) * w;
      }
      const dEnd = spline.length - sample.distance;
      if (dEnd < JUNCTION_MATCH_OUT) {
        const q = nearestOnSpline(endLoop, p.x, p.z);
        const w =
          1 -
          smoothstep(endLoop.width * 0.5 + FLAT_VERGE, JUNCTION_MATCH_OUT, dEnd);
        if (w > 0) p.y += (q.y - p.y) * w;
      }
    }

    // Inside a loop's asphalt footprint the loop pavement is the visible top.
    // Lower the connector centerline to just under it (the ribbon edges are
    // clamped the same way in buildRibbonPoints) so heightAt, the terrain and
    // the drawn surfaces all agree instead of the query floating above the
    // rendered junction.
    const samples = spline.samples;
    const clampToLoop = (sample: RoadSample, loop: RoadSpline): void => {
      const p = sample.point;
      const q = nearestOnSpline(loop, p.x, p.z);
      if (Math.sqrt(q.d2) > loop.width * 0.5 + 0.75) return;
      const maxY = q.y + ASPHALT_LIFT - CONNECTOR_ASPHALT_LIFT - JUNCTION_CLEARANCE;
      if (p.y > maxY) p.y = maxY;
    };
    for (const sample of samples) {
      // Clamp wherever the connector actually overlaps a loop, not just near
      // its endpoints: a connector can run alongside a loop for tens of
      // meters before diverging, and its ribbon must stay under the loop there
      // too.
      clampToLoop(sample, startLoop);
      clampToLoop(sample, endLoop);
    }

    // Enforce the grade limit on the actual sampled centerline. The effective
    // limit follows the pinned endpoint heights when they are infeasible.
    const spacings = sampleSpacings(samples, false);
    let sampledLength = 0;
    for (const d of spacings) sampledLength += d;
    const sampledRequired =
      Math.abs(samples[samples.length - 1].point.y - samples[0].point.y) /
      Math.max(sampledLength, 1);
    const sampledGrade = Math.max(spec.maxGrade, sampledRequired * 1.02 + 0.002);
    // Hold the junction shelf section at the pinned loop elevation; otherwise
    // the grade limiter drags it down to meet a low dip further along and the
    // coarse terrain shelf buries the connector shoulder.
    const lockStart = startLoop.width * 0.5 + FLAT_VERGE;
    const lockEnd = endLoop.width * 0.5 + FLAT_VERGE;
    const locked = samples.map(
      (sample) =>
        sample.distance <= lockStart || spline.length - sample.distance <= lockEnd,
    );
    limitOpenGrades(samples, sampledGrade, locked);
    refreshTangents(false, samples);

    // Exact arc-length trims measured from each connector end.
    const trimStart = this.trimArcForHost(spline, startLoop, true);
    const trimEnd = this.trimArcForHost(spline, endLoop, false);

    return {
      spline,
      trim: {
        start: trimStart,
        end: trimEnd,
        startLoop,
        endLoop,
      },
    };
  }

  /** Sample a curve every ~3 m, deriving normalized tangents and arc lengths. */
  private sampleCurve(
    id: string,
    width: number,
    closed: boolean,
    curve: THREE.CatmullRomCurve3,
  ): RoadSpline {
    const roughLength = curve.getLength();
    curve.arcLengthDivisions = Math.max(400, Math.ceil(roughLength / 1.5));
    curve.updateArcLengths();
    const approxLength = curve.getLength();
    const divisions = Math.max(closed ? 12 : 2, Math.round(approxLength / ROAD_STEP));
    const spaced = curve.getSpacedPoints(divisions);
    const pts = closed ? spaced.slice(0, divisions) : spaced;

    const samples: RoadSample[] = new Array(pts.length);
    let acc = 0;
    for (let i = 0; i < pts.length; i++) {
      if (i > 0) acc += pts[i].distanceTo(pts[i - 1]);
      samples[i] = { point: pts[i], tangent: new THREE.Vector3(), distance: acc };
    }
    let length = acc;
    if (closed && pts.length > 1) {
      length += pts[pts.length - 1].distanceTo(pts[0]);
    }

    refreshTangents(closed, samples);

    return { id, width, closed, curve, samples, length };
  }

  // --------------------------------------------------------------- spatial grid

  private buildGrid(): void {
    const grid = this.grid;
    for (let s = 0; s < this.splines.length; s++) {
      const samples = this.splines[s].samples;
      for (let i = 0; i < samples.length; i++) {
        const p = samples[i].point;
        const ix = Math.floor((p.x + GRID_ORIGIN) / CELL_SIZE);
        const iz = Math.floor((p.z + GRID_ORIGIN) / CELL_SIZE);
        if (ix < 0 || ix >= GRID_DIM || iz < 0 || iz >= GRID_DIM) continue;
        const key = ix * GRID_KEY + iz;
        let bucket = grid.get(key);
        if (!bucket) {
          bucket = [];
          grid.set(key, bucket);
        }
        bucket.push((s << SAMPLE_ID_BITS) | i);
      }
    }
  }

  /**
   * Collect every spline within `radius` of (x, z) into the candidate scratch
   * arrays with exact XZ projection (segment, t, distance, lateral, arc) and
   * the exact ribbon triangle top where the point is on drawn pavement.
   */
  private collectCandidates(x: number, z: number, radius: number): void {
    this.candN = 0;
    const splines = this.splines;
    const ns = splines.length;
    if (ns === 0 || radius < 0) return;
    if (this.candStamp.length < ns) {
      const cap = Math.max(ns, 16);
      this.candStamp = new Int32Array(cap);
      this.candBestI = new Int32Array(cap);
      this.candBestD2 = new Float64Array(cap);
    }
    let stamp = ++this.candStampId;
    if (stamp >= 0x7ffffffe) {
      this.candStamp.fill(0);
      this.candStampId = 1;
      stamp = 1;
    }
    const touched = this.candTouched;
    touched.length = 0;
    const touch = (s: number, i: number, d2: number): void => {
      if (this.candStamp[s] !== stamp) {
        this.candStamp[s] = stamp;
        this.candBestI[s] = i;
        this.candBestD2[s] = d2;
        touched.push(s);
      } else if (d2 < this.candBestD2[s]) {
        this.candBestD2[s] = d2;
        this.candBestI[s] = i;
      }
    };
    if (radius > MAX_GRID_RADIUS) {
      for (let s = 0; s < ns; s++) {
        const samples = splines[s].samples;
        let bestD2 = Number.POSITIVE_INFINITY;
        let bi = 0;
        for (let i = 0; i < samples.length; i++) {
          const p = samples[i].point;
          const dx = p.x - x;
          const dz = p.z - z;
          const d2 = dx * dx + dz * dz;
          if (d2 < bestD2) {
            bestD2 = d2;
            bi = i;
          }
        }
        if (samples.length > 0) touch(s, bi, bestD2);
      }
    } else {
      const cx = Math.floor((x + GRID_ORIGIN) / CELL_SIZE);
      const cz = Math.floor((z + GRID_ORIGIN) / CELL_SIZE);
      const cellR = Math.max(1, Math.ceil((radius + ROAD_STEP) / CELL_SIZE));
      const x0 = Math.max(0, cx - cellR);
      const x1 = Math.min(GRID_DIM - 1, cx + cellR);
      const z0 = Math.max(0, cz - cellR);
      const z1 = Math.min(GRID_DIM - 1, cz + cellR);
      if (x0 <= x1 && z0 <= z1) {
        const grid = this.grid;
        for (let ix = x0; ix <= x1; ix++) {
          for (let iz = z0; iz <= z1; iz++) {
            const bucket = grid.get(ix * GRID_KEY + iz);
            if (!bucket) continue;
            for (let k = 0; k < bucket.length; k++) {
              const id = bucket[k];
              const s = id >>> SAMPLE_ID_BITS;
              const i = id & 0xffff;
              const p = splines[s].samples[i].point;
              const dx = p.x - x;
              const dz = p.z - z;
              touch(s, i, dx * dx + dz * dz);
            }
          }
        }
      }
    }

    for (let k = 0; k < touched.length; k++) {
      const s = touched[k];
      const spline = splines[s];
      const samples = spline.samples;
      const n = samples.length;
      if (n < 2) continue;
      const bestI = this.candBestI[s];
      const closed = spline.closed;
      const segCount = closed ? n : n - 1;
      let segD2 = Number.POSITIVE_INFINITY;
      let segA = 0;
      let segT = 0;
      let qx = 0;
      let qy = 0;
      let qz = 0;
      for (let off = -2; off <= 2; off++) {
        let ia = bestI + off;
        if (closed) ia = ((ia % n) + n) % n;
        else if (ia < 0 || ia >= segCount) continue;
        const ib = ia + 1 === n ? 0 : ia + 1;
        const a = samples[ia].point;
        const b = samples[ib].point;
        const abx = b.x - a.x;
        const abz = b.z - a.z;
        const den = abx * abx + abz * abz;
        let t = den > 1e-9 ? ((x - a.x) * abx + (z - a.z) * abz) / den : 0;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const px = a.x + abx * t;
        const pz = a.z + abz * t;
        const dx = x - px;
        const dz = z - pz;
        const d2 = dx * dx + dz * dz;
        if (d2 < segD2) {
          segD2 = d2;
          segA = ia;
          segT = t;
          qx = px;
          qy = a.y + (b.y - a.y) * t;
          qz = pz;
        }
      }
      if (segD2 === Number.POSITIVE_INFINITY) continue;
      const dist = Math.sqrt(segD2);
      if (dist > radius) continue;
      const a2 = samples[segA];
      const ib2 = segA + 1 === n ? 0 : segA + 1;
      const b2 = samples[ib2];
      const tx = b2.point.x - a2.point.x;
      const ty = b2.point.y - a2.point.y;
      const tz = b2.point.z - a2.point.z;
      const tl = Math.hypot(tx, ty, tz);
      const inv = tl > 1e-9 ? 1 / tl : 0;
      const ntx = tl > 1e-9 ? tx * inv : 0;
      const nty = tl > 1e-9 ? ty * inv : 0;
      const ntz = tl > 1e-9 ? tz * inv : 1;
      const hl = Math.hypot(ntx, ntz);
      const rx = hl > 1e-5 ? ntz / hl : 1;
      const rz = hl > 1e-5 ? -ntx / hl : 0;
      const lateral = (x - qx) * rx + (z - qz) * rz;
      const horiz = Math.hypot(tx, tz);
      let arc = a2.distance + horiz * segT;
      if (closed && spline.length > 0) arc = wrapArc(arc, spline.length);
      const lift = closed ? ASPHALT_LIFT : CONNECTOR_ASPHALT_LIFT;
      let top = Number.NaN;
      if (dist <= spline.width * 0.5 + 0.75) {
        const h = this.ribbonSurfaceAt(s, segA, segT, x, z, lift);
        if (h !== null) top = h;
      }
      const i = this.candN++;
      this.candSpline[i] = s;
      this.candSeg[i] = segA;
      this.candSegT[i] = segT;
      this.candArc[i] = arc;
      this.candDist[i] = dist;
      this.candLateral[i] = lateral;
      this.candPx[i] = qx;
      this.candPy[i] = qy;
      this.candPz[i] = qz;
      this.candTx[i] = ntx;
      this.candTy[i] = nty;
      this.candTz[i] = ntz;
      this.candTop[i] = top;
      this.candApron[i] = false;
    }
    // Apron flag: host pavement overlapping a connector mouth.
    if (this.candN > 1) {
      for (let i = 0; i < this.candN; i++) {
        const spline = splines[this.candSpline[i]];
        if (!spline.closed) continue;
        if (Number.isNaN(this.candTop[i])) continue;
        if (this.openingMargin(spline, this.candArc[i]) < 0) continue;
        for (let j = 0; j < this.candN; j++) {
          if (j === i) continue;
          if (!splines[this.candSpline[j]].closed && !Number.isNaN(this.candTop[j])) {
            this.candApron[i] = true;
            this.candApron[j] = true;
            break;
          }
        }
      }
    }
  }

  /** Interpolate the centerline pose at an exact arc length into `arcPose`. */
  private poseAtArc(spline: RoadSpline, s: number): ArcPose {
    return poseAtArc(spline, s, this.arcPose);
  }

  /**
   * Public exact-arc centerline pose for QA/debug tooling (interpolated from
   * the committed spline samples, not the 3 m sample grid). Returns a copy.
   */
  centerlinePose(spline: RoadSpline, s: number): ArcPose {
    const p = poseAtArc(spline, s, this.arcPose);
    return { x: p.x, y: p.y, z: p.z, tx: p.tx, tz: p.tz, s: p.s };
  }

  /** Centreline pose by spline id (null when unknown). */
  centerlinePoseById(id: string, s: number): ArcPose | null {
    for (let i = 0; i < this.splines.length; i++) {
      if (this.splines[i].id === id) return this.centerlinePose(this.splines[i], s);
    }
    return null;
  }

  /**
   * Find the nearest road segment within maxDistance. Results are written to
   * the q* scratch fields. Uses the uniform grid for local queries and a
   * brute-force scan for very large search radii (e.g. spawn lookup).
   */
  private nearest(x: number, z: number, maxDistance: number): boolean {
    if (maxDistance < 0) return false;
    const splines = this.splines;
    if (splines.length === 0) return false;

    let bestD2 = Number.POSITIVE_INFINITY;
    let bestS = -1;
    let bestI = -1;

    if (maxDistance > MAX_GRID_RADIUS) {
      for (let s = 0; s < splines.length; s++) {
        const samples = splines[s].samples;
        for (let i = 0; i < samples.length; i++) {
          const p = samples[i].point;
          const dx = p.x - x;
          const dz = p.z - z;
          const d2 = dx * dx + dz * dz;
          if (d2 < bestD2) {
            bestD2 = d2;
            bestS = s;
            bestI = i;
          }
        }
      }
    } else {
      const cx = Math.floor((x + GRID_ORIGIN) / CELL_SIZE);
      const cz = Math.floor((z + GRID_ORIGIN) / CELL_SIZE);
      const radius = Math.max(1, Math.ceil((maxDistance + ROAD_STEP) / CELL_SIZE));
      const x0 = Math.max(0, cx - radius);
      const x1 = Math.min(GRID_DIM - 1, cx + radius);
      const z0 = Math.max(0, cz - radius);
      const z1 = Math.min(GRID_DIM - 1, cz + radius);
      if (x0 > x1 || z0 > z1) return false;
      const grid = this.grid;
      for (let ix = x0; ix <= x1; ix++) {
        for (let iz = z0; iz <= z1; iz++) {
          const bucket = grid.get(ix * GRID_KEY + iz);
          if (!bucket) continue;
          for (let k = 0; k < bucket.length; k++) {
            const id = bucket[k];
            const s = id >>> SAMPLE_ID_BITS;
            const i = id & 0xffff;
            const p = splines[s].samples[i].point;
            const dx = p.x - x;
            const dz = p.z - z;
            const d2 = dx * dx + dz * dz;
            if (d2 < bestD2) {
              bestD2 = d2;
              bestS = s;
              bestI = i;
            }
          }
        }
      }
    }
    if (bestS < 0) return false;

    // Refine against the segments adjacent to the nearest sample (XZ projection).
    const spline = splines[bestS];
    const samples = spline.samples;
    const n = samples.length;
    let segD2 = Number.POSITIVE_INFINITY;
    let segA = 0;
    let segT = 0;

    const consider = (ia: number, ib: number): void => {
      const a = samples[ia].point;
      const b = samples[ib].point;
      const abx = b.x - a.x;
      const abz = b.z - a.z;
      const apx = x - a.x;
      const apz = z - a.z;
      const denom = abx * abx + abz * abz;
      let t = denom > 1e-9 ? (apx * abx + apz * abz) / denom : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const px = a.x + abx * t;
      const pz = a.z + abz * t;
      const dx = x - px;
      const dz = z - pz;
      const d2 = dx * dx + dz * dz;
      if (d2 < segD2) {
        segD2 = d2;
        segA = ia;
        segT = t;
      }
    };

    if (spline.closed) {
      if (n > 1) {
        consider((bestI + n - 1) % n, bestI);
        consider(bestI, (bestI + 1) % n);
      }
    } else {
      if (bestI > 0) consider(bestI - 1, bestI);
      if (bestI < n - 1) consider(bestI, bestI + 1);
    }

    const dist = Math.sqrt(segD2);
    if (dist > maxDistance) return false;

    const a = samples[segA].point;
    const bIndex = segA + 1 < n ? segA + 1 : 0;
    const b = samples[bIndex].point;
    const tx = b.x - a.x;
    const ty = b.y - a.y;
    const tz = b.z - a.z;
    const tl = Math.hypot(tx, ty, tz);
    const inv = tl > 1e-9 ? 1 / tl : 0;

    this.qSpline = bestS;
    this.qSegment = segA;
    this.qSegT = segT;
    this.qPx = a.x + tx * segT;
    this.qPy = a.y + ty * segT;
    this.qPz = a.z + tz * segT;
    this.qDist = dist;
    this.qTx = tl > 1e-9 ? tx * inv : 0;
    this.qTy = tl > 1e-9 ? ty * inv : 0;
    this.qTz = tl > 1e-9 ? tz * inv : 1;
    let arc = samples[segA].distance + Math.hypot(tx, tz) * segT;
    if (spline.closed && spline.length > 0) arc = wrapArc(arc, spline.length);
    this.qArc = arc;
    return true;
  }

  // ------------------------------------------------------------------- meshes

  /** Lazily create/share one asphalt material per profile family + width. */
  private asphaltMaterial(profile: RoadProfile): THREE.MeshStandardMaterial {
    const style = styleOfProfile(profile);
    const key = `${style}:${profile.width.toFixed(1)}`;
    let material = this.asphaltMaterials.get(key);
    if (material) return material;
    const texture = createAsphaltTexture(profile);
    this.asphaltTextures.set(key, texture);
    const roughness = createAsphaltRoughnessTexture(profile);
    this.asphaltRoughness.set(key, roughness);
    material = new THREE.MeshStandardMaterial({
      map: texture,
      roughnessMap: roughness,
      roughness: 1,
      metalness: 0,
    });
    material.name = `asphalt-${key}`;
    this.asphaltMaterials.set(key, material);
    return material;
  }

  private buildMeshes(): void {
    for (let s = 0; s < this.splines.length; s++) {
      const spline = this.splines[s];
      const profile = this.profiles[s];
      const points = this.buildRibbonPoints(spline, this.trims[s], profile);
      this.ribbons[s] = points;
      if (points.length < 2) continue;
      const isRally = spline.id.includes('rally');
      const material = isRally ? this.shoulderMat : this.asphaltMaterial(profile);
      this.buildAsphaltMesh(spline, points, material);
      if (!isRally) this.buildShoulderMesh(spline, points, profile);
      this.buildEndCaps(spline, points);
      if (!isRally && profile.curb) this.buildCurbMesh(spline, points, profile);
    }
    this.buildRoadCharacterDressing();
  }

  /**
   * Exact drawn asphalt height of a loop at (x, z), or null when the point is
   * outside the loop pavement (including its small overlap margin).
   */
  private loopAsphaltSurface(loop: RoadSpline, x: number, z: number): number | null {
    const index = this.splines.indexOf(loop);
    if (index < 0) return null;
    const q = nearestOnSpline(loop, x, z);
    if (Math.sqrt(q.d2) > loop.width * 0.5 + 0.75) return null;
    return this.ribbonSurfaceAt(index, q.index, q.t, x, z, ASPHALT_LIFT);
  }

  /**
   * Host-loop apron field used to keep connector pavement under the loop.
   * Returns the drawn host top height at (x, z) when on the loop pavement, or
   * the loop's asphalt edge top at its nearest arc when outside the pavement
   * (still within `JUNCTION_APRON_REACH`); null when out of range. `penetration`
   * is positive inside the host pavement footprint and negative outside.
   */
  private hostApronField(
    loop: RoadSpline,
    index: number,
    x: number,
    z: number,
  ): { top: number; penetration: number } | null {
    const hw = loop.width * 0.5;
    const q = nearestOnSpline(loop, x, z);
    const dist = Math.sqrt(q.d2);
    if (dist > hw + JUNCTION_APRON_REACH) return null;
    if (dist <= hw) {
      const top = this.ribbonSurfaceAt(index, q.index, q.t, x, z, ASPHALT_LIFT);
      if (top !== null) return { top, penetration: hw - dist };
    }
    const p = poseAtArc(loop, q.arc, this.arcPose);
    const rx = p.tz;
    const rz = -p.tx;
    const signed = (x - q.x) * rx + (z - q.z) * rz;
    const edgeTop = this.ribbonEdgeTopAt(index, q.arc, signed >= 0 ? 1 : -1);
    if (edgeTop === null) return null;
    return { top: edgeTop, penetration: hw - dist };
  }

  /** Drawn asphalt top height on one loop edge (side -1 left / +1 right) at arc. */
  private ribbonEdgeTopAt(index: number, arc: number, side: number): number | null {
    const pts = this.ribbons[index];
    if (!pts || pts.length < 2) return null;
    const first = pts[0].dist;
    const last = pts[pts.length - 1].dist;
    if (arc < first - 0.01 || arc > last + 0.01) return null;
    let lo = 0;
    let hi = pts.length - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (pts[mid].dist <= arc) lo = mid;
      else hi = mid;
    }
    const a = pts[lo];
    const b = pts[hi];
    const span = b.dist - a.dist;
    const t = span > 1e-9 ? clamp((arc - a.dist) / span, 0, 1) : 0;
    const base =
      side < 0 ? a.yL + (b.yL - a.yL) * t : a.yR + (b.yR - a.yR) * t;
    return base + ASPHALT_LIFT;
  }

  /**
   * Produce ordered ribbon columns: all samples plus a duplicated wrap column
   * for closed loops (so V never jumps at the seam), or the exact arc-length
   * trimmed range for open connectors with boundary columns emitted at
   * `trim.start` and `trim.end`. Connector ends overlap the loop asphalt and
   * sit just below it, so junctions read as continuous pavement with no gap
   * and no z-fighting.
   */
  private buildRibbonPoints(
    spline: RoadSpline,
    trim: Trim,
    profile: RoadProfile,
  ): RibbonPoint[] {
    const out: RibbonPoint[] = [];
    const samples = spline.samples;
    const hw = spline.width * 0.5;
    const outerOff = hw + shoulderWidthOf(profile);
    const acrossN = spline.closed ? 0 : JUNCTION_ASPHALT_ACROSS;
    const cols: Array<{ x: number; y: number; z: number; tx: number; tz: number; dist: number }> = [];
    if (spline.closed) {
      for (let i = 0; i < samples.length; i++) {
        const s = samples[i];
        cols.push({
          x: s.point.x,
          y: s.point.y,
          z: s.point.z,
          tx: s.tangent.x,
          tz: s.tangent.z,
          dist: s.distance,
        });
      }
      if (samples.length > 0) {
        const s = samples[0];
        cols.push({
          x: s.point.x,
          y: s.point.y,
          z: s.point.z,
          tx: s.tangent.x,
          tz: s.tangent.z,
          dist: spline.length,
        });
      }
    } else {
      // Exact arc-length trim: boundary columns at trim.start / trim.end, the
      // interior samples between them, and a finer column grid near each loop
      // junction so the apron conforms tightly to the host surface. No
      // sample-filtering gaps.
      const a = trim.start;
      const b = spline.length - trim.end;
      if (!(b > a + 1e-4)) return out;
      const arcs: Array<{ arc: number; sample: (typeof samples)[number] | null }> = [];
      for (let i = 0; i < samples.length; i++) {
        const s = samples[i];
        if (s.distance > a + 1e-3 && s.distance < b - 1e-3) {
          arcs.push({ arc: s.distance, sample: s });
        }
      }
      const fineHi = Math.min(b, a + JUNCTION_FINE_ZONE);
      for (let arc = a + JUNCTION_COLUMN_STEP; arc < fineHi - 1e-3; arc += JUNCTION_COLUMN_STEP) {
        arcs.push({ arc, sample: null });
      }
      const fineLo = Math.max(a, b - JUNCTION_FINE_ZONE);
      for (let arc = fineLo + JUNCTION_COLUMN_STEP; arc < b - 1e-3; arc += JUNCTION_COLUMN_STEP) {
        arcs.push({ arc, sample: null });
      }
      arcs.sort((p, q) => p.arc - q.arc);
      const pushCol = (arc: number, sample: (typeof samples)[number] | null): void => {
        if (sample) {
          cols.push({
            x: sample.point.x,
            y: sample.point.y,
            z: sample.point.z,
            tx: sample.tangent.x,
            tz: sample.tangent.z,
            dist: arc,
          });
        } else {
          const p = this.poseAtArc(spline, arc);
          cols.push({ x: p.x, y: p.y, z: p.z, tx: p.tx, tz: p.tz, dist: arc });
        }
      };
      pushCol(a, null);
      for (let i = 0; i < arcs.length; i++) {
        const c = arcs[i];
        if (c.arc - cols[cols.length - 1].dist > 0.1 && b - c.arc > 0.1) {
          pushCol(c.arc, c.sample);
        }
      }
      pushCol(b, null);
    }

    for (let ci = 0; ci < cols.length; ci++) {
      const col = cols[ci];
      const hl = Math.hypot(col.tx, col.tz);
      const rx = hl > 1e-5 ? col.tz / hl : 1;
      const rz = hl > 1e-5 ? -col.tx / hl : 0;
      const baseY = col.y;
      let yL = baseY;
      let yR = baseY;
      let yOL = baseY;
      let yOR = baseY;
      let across: Float64Array | null = null;

      if (!spline.closed) {
        const dStart = col.dist;
        const dEnd = spline.length - col.dist;
        const startW =
          trim.startLoop !== null
            ? 1 -
              smoothstep(
                trim.start + outerOff,
                trim.start + outerOff + JUNCTION_WARP_FADE,
                dStart,
              )
            : 0;
        const endW =
          trim.endLoop !== null
            ? 1 -
              smoothstep(
                trim.end + outerOff,
                trim.end + outerOff + JUNCTION_WARP_FADE,
                dEnd,
              )
            : 0;
        const startIdx = trim.startLoop !== null ? this.splines.indexOf(trim.startLoop) : -1;
        const endIdx = trim.endLoop !== null ? this.splines.indexOf(trim.endLoop) : -1;
        // Smoothly bias the cross-section toward the loop centerline height
        // near each junction; the exact surface clamp below then pins every
        // asphalt vertex to the drawn loop surface field.
        const warpY = (ox: number, oz: number): number => {
          let y = baseY;
          if (startW > 0 && trim.startLoop !== null) {
            const target = nearestOnSpline(trim.startLoop, ox, oz).y + JUNCTION_COLUMN_DROP;
            y += (target - y) * startW;
          }
          if (endW > 0 && trim.endLoop !== null) {
            const target = nearestOnSpline(trim.endLoop, ox, oz).y + JUNCTION_COLUMN_DROP;
            y += (target - y) * endW;
          }
          return y;
        };
        // Wherever the connector overlaps (or its quads span across) loop
        // pavement, clamp the vertex below the drawn loop field: its exact
        // surface on the pavement, and its edge height in a band just outside.
        // Hidden vertices inside the footprint get extra depth so the finer
        // connector triangles can never interpolate back up through the loop.
        const clampY = (ox: number, oz: number, y: number): number => {
          let outY = y;
          if (startIdx >= 0 && trim.startLoop !== null) {
            const field = this.hostApronField(trim.startLoop, startIdx, ox, oz);
            if (field !== null) {
              const depth = Math.max(0, field.penetration);
              const extra = Math.min(JUNCTION_UNDERLAY_MAX, depth * JUNCTION_UNDERLAY_SLOPE);
              outY = Math.min(
                outY,
                field.top - CONNECTOR_ASPHALT_LIFT - JUNCTION_CLEARANCE - extra,
              );
            }
          }
          if (endIdx >= 0 && trim.endLoop !== null) {
            const field = this.hostApronField(trim.endLoop, endIdx, ox, oz);
            if (field !== null) {
              const depth = Math.max(0, field.penetration);
              const extra = Math.min(JUNCTION_UNDERLAY_MAX, depth * JUNCTION_UNDERLAY_SLOPE);
              outY = Math.min(
                outY,
                field.top - CONNECTOR_ASPHALT_LIFT - JUNCTION_CLEARANCE - extra,
              );
            }
          }
          return outY;
        };
        across = new Float64Array(acrossN + 1);
        for (let k = 0; k <= acrossN; k++) {
          const u = -hw + (2 * hw * k) / acrossN;
          const ox = col.x + rx * u;
          const oz = col.z + rz * u;
          across[k] = clampY(ox, oz, warpY(ox, oz));
        }
        yL = across[0];
        yR = across[acrossN];
        yOL = warpY(col.x - rx * outerOff, col.z - rz * outerOff);
        yOR = warpY(col.x + rx * outerOff, col.z + rz * outerOff);
      }

      // Never mutate the spline sample: the ribbon column carries its own
      // true left/right edge heights and the resolver reads the triangles.
      out.push({
        x: col.x,
        y: (yL + yR) * 0.5,
        z: col.z,
        rx,
        rz,
        dist: col.dist,
        yL,
        yR,
        yOL,
        yOR,
        across,
      });
    }
    return out;
  }

  private buildAsphaltMesh(
    spline: RoadSpline,
    pts: RibbonPoint[],
    material: THREE.MeshStandardMaterial,
  ): void {
    const n = pts.length;
    const hw = spline.width * 0.5;
    const lift = spline.closed ? ASPHALT_LIFT : CONNECTOR_ASPHALT_LIFT;
    const acrossN = pts.length > 0 && pts[0].across !== null ? (pts[0].across!.length - 1) : 1;
    const vpc = acrossN + 1;
    const positions = new Float32Array(n * vpc * 3);
    const uvs = new Float32Array(n * vpc * 2);
    for (let i = 0; i < n; i++) {
      const p = pts[i];
      const v = p.dist / LANE_TILE_LENGTH;
      if (p.across !== null) {
        for (let k = 0; k <= acrossN; k++) {
          const u = -hw + (2 * hw * k) / acrossN;
          const o3 = (i * vpc + k) * 3;
          const o2 = (i * vpc + k) * 2;
          positions[o3] = p.x + p.rx * u;
          positions[o3 + 1] = p.across[k] + lift;
          positions[o3 + 2] = p.z + p.rz * u;
          // Arc-length V keeps dashes and wear bands physically sized; U spans
          // the exact road width so the baked markings stay on the pavement.
          uvs[o2] = k / acrossN;
          uvs[o2 + 1] = v;
        }
      } else {
        const o3 = i * 6;
        const o2 = i * 4;
        positions[o3] = p.x - p.rx * hw;
        positions[o3 + 1] = p.yL + lift;
        positions[o3 + 2] = p.z - p.rz * hw;
        positions[o3 + 3] = p.x + p.rx * hw;
        positions[o3 + 4] = p.yR + lift;
        positions[o3 + 5] = p.z + p.rz * hw;
        uvs[o2] = 0;
        uvs[o2 + 1] = v;
        uvs[o2 + 2] = 1;
        uvs[o2 + 3] = v;
      }
    }
    const indices = new Uint32Array((n - 1) * acrossN * 6);
    let o = 0;
    for (let i = 0; i < n - 1; i++) {
      for (let k = 0; k < acrossN; k++) {
        const a = i * vpc + k;
        const b = a + 1;
        const c = (i + 1) * vpc + k;
        const d = c + 1;
        indices[o] = a;
        indices[o + 1] = c;
        indices[o + 2] = b;
        indices[o + 3] = b;
        indices[o + 4] = c;
        indices[o + 5] = d;
        o += 6;
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geo.setIndex(new THREE.BufferAttribute(indices, 1));
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    const mesh = new THREE.Mesh(geo, material);
    mesh.name = `road-${spline.id}`;
    mesh.receiveShadow = true;
    mesh.castShadow = false;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    this.group.add(mesh);
  }

  /**
   * Gravel shoulder strip with a vertical skirt at the outer edge. The skirt
   * hides the gap where the carved terrain bed falls away under the ribbon on
   * coarse 10.4 m triangles. U is scaled by physical width so gravel texels
   * stay square at any road width.
   */
  private buildShoulderMesh(
    spline: RoadSpline,
    pts: RibbonPoint[],
    profile: RoadProfile,
  ): void {
    const n = pts.length;
    const hw = spline.width * 0.5;
    const shoulderW = shoulderWidthOf(profile);
    const innerOff = hw - 0.04;
    const outerOff = hw + shoulderW;
    const innerLift = spline.closed ? SHOULDER_INNER_LIFT : CONNECTOR_SHOULDER_INNER_LIFT;
    const outerLift = spline.closed ? SHOULDER_OUTER_LIFT : CONNECTOR_SHOULDER_OUTER_LIFT;
    const uOuter = shoulderW / GRAVEL_TILE_LENGTH;
    const uSkirt = uOuter + 0.12;
    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];

    for (let side = 0; side < 2; side++) {
      const dir = side === 0 ? -1 : 1;
      const base = positions.length / 3;
      for (let i = 0; i < n; i++) {
        const p = pts[i];
        const v = p.dist / GRAVEL_TILE_LENGTH;
        const oi = dir * innerOff;
        const oo = dir * outerOff;
        const edgeY = (dir < 0 ? p.yL : p.yR) + innerLift - 0.02;
        const vergeY = (dir < 0 ? p.yOL : p.yOR) + outerLift;
        // RC-02: deepen the skirt on raised features so embankments don't float.
        const liftHere = Math.abs(this.roadCharacterLiftAt(spline, p.dist));
        const skirtDepth = SHOULDER_SKIRT_DEPTH + Math.min(6, liftHere * 1.8);
        positions.push(
          p.x + p.rx * oi,
          edgeY,
          p.z + p.rz * oi,
          p.x + p.rx * oo,
          vergeY,
          p.z + p.rz * oo,
          p.x + p.rx * oo,
          vergeY - skirtDepth,
          p.z + p.rz * oo,
        );
        uvs.push(0, v, uOuter, v, uSkirt, v);
      }
      for (let i = 0; i < n - 1; i++) {
        for (let row = 0; row < 2; row++) {
          const a = base + i * 3 + row;
          const b = a + 1;
          const c = a + 3;
          const d = c + 1;
          if (dir > 0) {
            indices.push(a, c, b, b, c, d);
          } else {
            indices.push(a, b, c, b, d, c);
          }
        }
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    const mesh = new THREE.Mesh(geo, this.shoulderMat);
    mesh.name = `road-shoulders-${spline.id}`;
    mesh.receiveShadow = true;
    mesh.castShadow = false;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    this.group.add(mesh);
  }

  /** Transverse end caps sealing any open connector ribbon at its trims. */
  private buildEndCaps(spline: RoadSpline, pts: RibbonPoint[]): void {
    if (spline.closed || pts.length < 2) return;
    const hw = spline.width * 0.5;
    const lift = CONNECTOR_ASPHALT_LIFT;
    const drop = 0.5;
    const positions: number[] = [];
    const indices: number[] = [];
    const capAt = (p: RibbonPoint, flip: boolean): void => {
      const base = positions.length / 3;
      const lx = p.x - p.rx * hw;
      const lz = p.z - p.rz * hw;
      const rx = p.x + p.rx * hw;
      const rz = p.z + p.rz * hw;
      const yLt = p.yL + lift;
      const yRt = p.yR + lift;
      positions.push(
        lx, yLt, lz,
        rx, yRt, rz,
        lx, yLt - drop, lz,
        rx, yRt - drop, rz,
      );
      if (flip) indices.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
      else indices.push(base, base + 2, base + 1, base + 1, base + 2, base + 3);
    };
    capAt(pts[0], true);
    capAt(pts[pts.length - 1], false);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    const mesh = new THREE.Mesh(geo, this.shoulderMat);
    mesh.name = `road-endcaps-${spline.id}`;
    mesh.receiveShadow = true;
    mesh.castShadow = false;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    this.group.add(mesh);
  }

  /**
   * Raised concrete curb along both edges of curbed profiles (town). The curb
   * drops flush across topology mouth intervals, so junctions stay open.
   */
  private buildCurbMesh(
    spline: RoadSpline,
    pts: RibbonPoint[],
    profile: RoadProfile,
  ): void {
    const n = pts.length;
    const hw = spline.width * 0.5;
    const curbW = profile.curb?.width ?? CURB_WIDTH;
    const curbH = profile.curb?.height ?? CURB_HEIGHT;
    const innerOff = hw + CURB_INSET;
    const outerOff = innerOff + curbW;
    const baseLift = SHOULDER_OUTER_LIFT + 0.01;
    const openings = this.openingsBySpline.get(spline) ?? EMPTY_OPENINGS;
    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];

    for (let side = 0; side < 2; side++) {
      const dir = side === 0 ? -1 : 1;
      const base = positions.length / 3;
      for (let i = 0; i < n; i++) {
        const p = pts[i];
        let inside = Number.NEGATIVE_INFINITY;
        for (let g = 0; g < openings.length; g++) {
          const m = openingInsideMargin(p.dist, openings[g], spline.length);
          if (m > inside) inside = m;
        }
        const heightFactor =
          openings.length === 0 ? 1 : smoothstep(0, CURB_GAP_FADE, -inside);
        const edgeBase = (dir < 0 ? p.yL : p.yR) + baseLift;
        const top = edgeBase + curbH * heightFactor;
        const v = p.dist / CONCRETE_TILE_LENGTH;
        const xi = p.x + p.rx * dir * innerOff;
        const zi = p.z + p.rz * dir * innerOff;
        const xo = p.x + p.rx * dir * outerOff;
        const zo = p.z + p.rz * dir * outerOff;
        positions.push(
          xi,
          edgeBase - 0.02,
          zi,
          xi,
          top,
          zi,
          xo,
          top,
          zo,
          xo,
          edgeBase - 0.03,
          zo,
        );
        uvs.push(0, v, 0.12, v, 0.88, v, 1, v);
      }
      for (let i = 0; i < n - 1; i++) {
        for (let row = 0; row < 3; row++) {
          const a = base + i * 4 + row;
          const b = a + 1;
          const c = a + 4;
          const d = c + 1;
          if (dir > 0) {
            indices.push(a, c, b, b, c, d);
          } else {
            indices.push(a, b, c, b, d, c);
          }
        }
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    const mesh = new THREE.Mesh(geo, this.curbMat);
    mesh.name = `road-curbs-${spline.id}`;
    mesh.receiveShadow = true;
    mesh.castShadow = false;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    this.group.add(mesh);
  }

  // ----------------------------------------------------- road character (RC-02)

  /**
   * Merged, non-solid jump warning dressing for RC-02 authored features:
   * painted chevron bands on the asphalt approach (two bands: ~80m and ~30m
   * before ramp start) and small roadside chevron signs outside the shoulder.
   * All meshes are merged per type, use polygonOffset/no depthWrite where
   * appropriate, and never affect road profile/colliders.
   */
  private buildRoadCharacterDressing(): void {
    if (this.roadFeatures.length === 0) return;
    const chevronPos: number[] = [];
    const chevronIdx: number[] = [];
    const signPos: number[] = [];
    const signIdx: number[] = [];

    const addQuad = (pos: number[], idx: number[],
      ax:number,ay:number,az:number,bx:number,by:number,bz:number,cx:number,cy:number,cz:number,dx:number,dy:number,dz:number,
      faceUp = false) => {
      // faceUp: horizontal quads wound so the normal points +Y (single-sided
      // material, matching the existing median-barrier program).
      if (faceUp) {
        const n = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
        if (n < 0) {
          const t = [bx, by, bz];
          bx = dx; by = dy; bz = dz;
          dx = t[0]; dy = t[1]; dz = t[2];
        }
      }
      const base = pos.length/3;
      pos.push(ax,ay,az,bx,by,bz,cx,cy,cz,dx,dy,dz);
      idx.push(base,base+1,base+2, base,base+2,base+3);
    };
    const addBox = (pos:number[], idx:number[],
      cx:number, cy:number, cz:number, rx:number, rz:number, hw:number, hl:number, h:number) => {
      // simple vertical box (4 side faces + top) aligned to road right/tangent
      // corners around center in local (right, forward)
      const corners = [
        [-hw,-hl],[hw,-hl],[hw,hl],[-hw,hl],
      ];
      const topY = cy + h;
      const botY = cy;
      for (let i=0;i<4;i++){
        const [r0,f0]=corners[i];
        const [r1,f1]=corners[(i+1)%4];
        const ax=cx+rx*r0+(-rz)*f0, az=cz+rz*r0+(rx)*f0;
        const bx=cx+rx*r1+(-rz)*f1, bz=cz+rz*r1+(rx)*f1;
        addQuad(pos,idx, ax,botY,az, bx,botY,bz, bx,topY,bz, ax,topY,az);
      }
      // top
      const t0=corners[0]!,t1=corners[1]!,t2=corners[2]!,t3=corners[3]!;
      const p = (c:number[]) => [cx+rx*c[0]!+(-rz)*c[1]!, cz+rz*c[0]!+(rx)*c[1]!] as const;
      const pa=p(t0),pb=p(t1),pc=p(t2),pd=p(t3);
      addQuad(pos,idx, pa[0],topY,pa[1], pb[0],topY,pb[1], pc[0],topY,pc[1], pd[0],topY,pd[1], true);
    };

    for (let si=0; si<this.splines.length; si++) {
      const spline = this.splines[si];
      const pts = this.ribbons[si];
      if (!pts || pts.length < 2) continue;
      const profile = this.profiles[si];
      const hw = spline.width * 0.5;
      // iterate features for this spline
      for (const f of this.roadFeatures) {
        if (f.splineId !== spline.id) continue;
        if (f.kind === 'dip') continue; // no jump chevrons for dips
        // direction: place chevrons before start (approach). For loops this wraps.
        const bands = [80, 30];
        for (const before of bands) {
          const arc = spline.closed ? wrapArc(f.start - before, spline.length) : (f.start - before);
          if (!spline.closed && (arc < 0 || arc > spline.length)) continue;
          if (this.roadCharacterBlocked(spline, f.start)) continue;
          const pose = poseAtArc(spline, arc, this.arcPose);
          // confirm not in opening
          if (this.isInOpening(spline, arc, 10)) continue;
          const rx = pose.tz, rz = -pose.tx; // right
          const tx = pose.tx, tzv = pose.tz;
          const surfaceY = (this.ribbonEdgeTopAt(si, arc, -1) ?? (pose.y + ASPHALT_LIFT));
          const y = surfaceY + 0.03;
          // chevron band: 3 chevrons across lane width
          const bandW = Math.min(hw * 0.8, 4.5);
          const chevronLen = 2.2;
          const chevronW = 1.2;
          const gap = 1.6;
          for (let c=-1;c<=1;c++){
            const lateral = c * gap;
            const cx = pose.x + rx * lateral;
            const cz = pose.z + rz * lateral;
            // a simple V pointing forward made of two quads
            const tipX = cx + tx * (chevronLen*0.5);
            const tipZ = cz + tzv * (chevronLen*0.5);
            const baseX = cx - tx * (chevronLen*0.5);
            const baseZ = cz - tzv * (chevronLen*0.5);
            const lw = chevronW * 0.5;
            const arm = 0.28;
            // left arm
            addQuad(chevronPos, chevronIdx,
              baseX - rx*lw, y, baseZ - rz*lw,
              baseX - rx*(lw-arm), y, baseZ - rz*(lw-arm),
              tipX, y, tipZ,
              tipX - rx*arm, y, tipZ - rz*arm, true);
            // right arm
            addQuad(chevronPos, chevronIdx,
              baseX + rx*(lw-arm), y, baseZ + rz*(lw-arm),
              baseX + rx*lw, y, baseZ + rz*lw,
              tipX + rx*arm, y, tipZ + rz*arm,
              tipX, y, tipZ, true);
          }
        }

        // Roadside jump sign on both shoulders (outside barrier/shoulder)
        const signArc = spline.closed ? wrapArc(f.start - 55, spline.length) : (f.start - 55);
        if (spline.closed || (signArc >= 0 && signArc <= spline.length)) {
          if (!this.roadCharacterBlocked(spline, f.start) && !this.isInOpening(spline, signArc, 10)) {
            const pose = poseAtArc(spline, signArc, this.arcPose);
            const rx = pose.tz, rz = -pose.tx;
            const shoulder = hw + (profile.shoulderWidth ?? 2.2) + 1.4;
            for (const side of [-1,1]) {
              const sx = pose.x + rx * shoulder * side;
              const sz = pose.z + rz * shoulder * side;
              const ground = this.terrain.baseHeightAt(sx, sz);
              const sy = Math.max(ground, pose.y) ;
              // post
              addBox(signPos, signIdx, sx, sy, sz, rx, rz, 0.08, 0.08, 1.8);
              // board (single amber material; no new shader program)
              const boardY = sy + 1.35;
              addBox(signPos, signIdx, sx, boardY, sz, rx, rz, 0.55, 0.06, 0.7);
            }
          }
        }
      }
    }

    if (chevronPos.length > 0) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(chevronPos, 3));
      geo.setIndex(chevronIdx);
      geo.computeVertexNormals();
      // Painted chevrons reuse the median-barrier MeshStandardMaterial flags
      // (only the colour differs) so no new shader program is compiled.
      const mat = this.medianMat.clone();
      mat.color.setHex(0xffd24a);
      mat.roughness = 0.8;
      mat.name = 'road-jump-chevrons';
      const mesh = new THREE.Mesh(geo, mat);
      mesh.name = 'road-jump-chevrons';
      mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      this.group.add(mesh);
    }
    if (signPos.length > 0) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(signPos, 3));
      geo.setIndex(signIdx);
      geo.computeVertexNormals();
      const mat = this.medianMat.clone();
      mat.color.setHex(0xe8b93a);
      mat.roughness = 0.8;
      mat.name = 'road-jump-signs';
      const mesh = new THREE.Mesh(geo, mat);
      mesh.name = 'road-jump-signs';
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      this.group.add(mesh);
    }
  }

  // ----------------------------------------------------- median barrier runs

  /**
   * Build raised median barrier runs + visual geometry for profiles with a
   * median barrier (highway). Runs break at every topology mouth so junction
   * connectors remain passable; props mirrors `medianRuns` into colliders.
   */
  private buildMedianBarriers(): void {
    const positions: number[] = [];
    const indices: number[] = [];
    for (let s = 0; s < this.splines.length; s++) {
      const spline = this.splines[s];
      const profile = this.profiles[s];
      const median = profile.median;
      if (!median || median.kind !== 'barrier') continue;
      const cols = this.ribbons[s];
      if (!cols || cols.length < 2) continue;
      const length = spline.length;
      const openings = this.openingsBySpline.get(spline) ?? EMPTY_OPENINGS;
      const inOpen = (arc: number): boolean => {
        for (let g = 0; g < openings.length; g++) {
          if (openingInsideMargin(arc, openings[g], length) > -0.4) return true;
        }
        return false;
      };
      const colsN = spline.closed ? cols.length - 1 : cols.length;
      if (colsN < 2) continue;
      let startIdx = 0;
      if (spline.closed) {
        startIdx = -1;
        for (let i = 0; i < colsN; i++) {
          if (!inOpen(cols[i].dist)) {
            startIdx = i;
            break;
          }
        }
        if (startIdx < 0) continue;
      }
      const halfW = median.width * 0.5;
      const height = median.height;
      const thickness = median.width;
      let current: MedianBarrierRun['points'] = [];
      let lastArc = 0;
      const flush = (): void => {
        if (current.length >= 2) {
          this.medianRuns.push({
            spline,
            profile,
            points: current,
            halfWidth: halfW,
            height,
            thickness,
          });
        }
        current = [];
      };
      for (let k = 0; k < colsN; k++) {
        const i = spline.closed ? (startIdx + k) % colsN : k;
        const p = cols[i];
        const arc = p.dist;
        if (inOpen(arc)) {
          flush();
          continue;
        }
        if (current.length > 0) {
          const gap = spline.closed
            ? wrapDistance(arc, lastArc, length)
            : arc - lastArc;
          if (gap > ROAD_STEP * 1.75) flush();
        }
        current.push({
          x: p.x,
          y: p.y + ASPHALT_LIFT,
          z: p.z,
          rx: p.rx,
          rz: p.rz,
        });
        lastArc = arc;
      }
      flush();
    }

    if (this.medianRuns.length === 0) return;
    // Extrude each run into a tapered concrete barrier (jersey profile).
    for (const run of this.medianRuns) {
      const base = positions.length / 3;
      const pts = run.points;
      const hw = run.halfWidth;
      const topHW = hw * MEDIAN_TOP_TAPER;
      const yBaseOff = MEDIAN_BASE_LIFT;
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i];
        const bx = p.rx;
        const bz = p.rz;
        const yb = p.y + yBaseOff;
        const yt = p.y + run.height;
        // 4 verts: base-left, top-left, top-right, base-right.
        positions.push(
          p.x - bx * hw, yb, p.z - bz * hw,
          p.x - bx * topHW, yt, p.z - bz * topHW,
          p.x + bx * topHW, yt, p.z + bz * topHW,
          p.x + bx * hw, yb, p.z + bz * hw,
        );
      }
      for (let i = 0; i < pts.length - 1; i++) {
        const a = base + i * 4;
        const b = a + 4;
        // Left face, top face, right face (outward winding for both sides).
        indices.push(a, b, a + 1, a + 1, b, b + 1);
        indices.push(a + 1, b + 1, a + 2, a + 2, b + 1, b + 2);
        indices.push(a + 2, b + 2, a + 3, a + 3, b + 2, b + 3);
      }
      // End caps.
      const first = base;
      const last = base + (pts.length - 1) * 4;
      indices.push(first, first + 1, first + 3, first + 1, first + 2, first + 3);
      indices.push(last, last + 3, last + 1, last + 1, last + 3, last + 2);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    const mesh = new THREE.Mesh(geo, this.medianMat);
    mesh.name = 'road-median-barriers';
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    this.group.add(mesh);
  }
}
