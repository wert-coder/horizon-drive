import * as THREE from 'three';
import type { RoadHit, RoadQuery, RoadSample, RoadSpline } from '../core/types';
import type { Terrain } from './terrain';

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
}

/**
 * Extra query surface the terrain uses for road blending. `Roads` implements
 * it; `Terrain.setRoads` accepts it so the two modules stay decoupled.
 */
export interface RoadBlendQuery extends RoadQuery {
  roadHeightNear(x: number, z: number, out?: RoadHeightSample): RoadHeightSample | null;
}

// ------------------------------------------------------------------ constants

const ROAD_STEP = 3; // target spacing between samples (m)
const CELL_SIZE = 20; // spatial hash cell size (m)
const GRID_ORIGIN = 2048; // grid covers [-2048, 2048 + CELL_SIZE)
const GRID_DIM = 205; // 205 * 20 = 4100 m
const GRID_KEY = 512; // row stride for packed cell keys
const MAX_GRID_RADIUS = 120; // above this maxDistance, brute-force all samples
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
/** Connectors punch dropped-curb gaps this wide around each junction. */
const CURB_GAP_RADIUS = 9.5;
const CURB_GAP_FADE = 4.5;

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

/** Road visual family, chosen from the spline id. */
type RoadStyle = 'highway' | 'mountain' | 'town' | 'rural';

/**
 * Lane marking layout derived from the physical road width. All offsets are
 * meters from the centerline; texture coordinates are baked from these values
 * so the paint never stretches or floats off the pavement.
 */
interface LaneLayout {
  edgeOffset: number;
  laneWidth: number;
  laneCenters: number[];
  /** Interior white dashed line offsets (m). */
  dividers: number[];
  centerStyle: 'dashed-white' | 'double-yellow';
}

function roadStyleOf(id: string): RoadStyle {
  if (id === 'highway') return 'highway';
  if (id === 'mountain') return 'mountain';
  if (id === 'town') return 'town';
  return 'rural';
}

function laneLayoutOf(style: RoadStyle, width: number): LaneLayout {
  const half = width * 0.5;
  if (style === 'highway') {
    // Four-lane expressway: two lanes each way, 0.5 m paved shoulder outside
    // the edge lines. Lane count follows the width for future-proofing.
    const edgeMargin = 0.5;
    const laneCount = Math.max(4, 2 * Math.round(width / 7));
    const usable = width - edgeMargin * 2;
    const laneWidth = usable / laneCount;
    const laneCenters: number[] = [];
    const dividers: number[] = [];
    for (let i = 0; i < laneCount; i++) {
      laneCenters.push(-half + edgeMargin + (i + 0.5) * laneWidth);
      if (i > 0) dividers.push(-half + edgeMargin + i * laneWidth);
    }
    return {
      edgeOffset: half - edgeMargin,
      laneWidth,
      laneCenters,
      dividers,
      centerStyle: 'dashed-white',
    };
  }
  // Two-lane road: one lane each way, dashed white center except the mountain
  // loop, which gets the classic solid double-yellow.
  const edgeMargin = style === 'town' ? 0.35 : 0.4;
  const usable = width - edgeMargin * 2;
  const laneWidth = usable * 0.5;
  return {
    edgeOffset: half - edgeMargin,
    laneWidth,
    laneCenters: [-usable * 0.25, usable * 0.25],
    dividers: [0],
    centerStyle: style === 'mountain' ? 'double-yellow' : 'dashed-white',
  };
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
function createAsphaltTexture(style: RoadStyle, width: number): THREE.CanvasTexture {
  const w = ROAD_TEX_WIDTH;
  const h = ROAD_TEX_HEIGHT;
  const { canvas, ctx } = makeCanvas(w, h);
  const seed = STYLE_SEEDS[style] + Math.round(width * 37);

  ctx.fillStyle = '#3b3e43';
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

  const layout = laneLayoutOf(style, width);
  const pxPerMeter = w / width;
  const toX = (meters: number): number => (meters + width * 0.5) * pxPerMeter;

  // Tire wear: two soft dark bands per lane where the wheels run, with a
  // slightly polished lane center between them.
  for (const center of layout.laneCenters) {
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
  paintLine(-layout.edgeOffset, LINE_WIDTH, LINE_WHITE, false);
  paintLine(layout.edgeOffset, LINE_WIDTH, LINE_WHITE, false);
  // Interior lane dividers (highway) / center line (town, connectors).
  for (const divider of layout.dividers) {
    if (layout.centerStyle === 'double-yellow' && divider === 0) continue;
    paintLine(divider, LINE_WIDTH, LINE_WHITE, true);
  }
  if (layout.centerStyle === 'double-yellow') {
    paintLine(-0.12, 0.11, LINE_YELLOW, false);
    paintLine(0.12, 0.11, LINE_YELLOW, false);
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
function createAsphaltRoughnessTexture(style: RoadStyle, width: number): THREE.CanvasTexture {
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

  const layout = laneLayoutOf(style, width);
  const pxPerMeter = size / width;
  const toX = (meters: number): number => (meters + width * 0.5) * pxPerMeter;
  for (const center of layout.laneCenters) {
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

/** Four loops + six connectors. All coordinates are deterministic. */
const LOOP_SPECS: ReadonlyArray<LoopSpec> = [
  {
    // 1) Outer highway ring: wide sweeping corners around the whole world.
    // Six-lane expressway (three each way) with paved shoulders.
    id: 'highway',
    width: 20,
    count: 60,
    maxGrade: 0.055,
    point: (a: number): [number, number] => {
      const r = 1320 + 45 * Math.sin(3 * a + 0.7) + 22 * Math.sin(5 * a + 2.1);
      return [Math.cos(a) * r, Math.sin(a) * r];
    },
  },
  {
    // 2) Mountain loop: west/north, twistier, climbs the western ridge.
    id: 'mountain',
    width: 12,
    count: 56,
    maxGrade: 0.09,
    point: (a: number): [number, number] => {
      const k = 1 + 0.05 * Math.sin(3 * a + 0.8);
      return [-580 + Math.cos(a) * 500 * k, -330 + Math.sin(a) * 600 * k];
    },
  },
  {
    // 3) Town loop: south-east of the origin, gentle basin dip.
    id: 'town',
    width: 11,
    count: 30,
    maxGrade: 0.075,
    point: (a: number): [number, number] => {
      const r = 360 + 35 * Math.sin(3 * a + 1.4) + 20 * Math.sin(2 * a);
      return [250 + Math.cos(a) * r, 520 + Math.sin(a) * r];
    },
  },
  {
    // 4) Valley loop: rolling north-east forest route tucked inside the
    // highway ring, linking the highway to the town's east side.
    id: 'valley',
    width: 11,
    count: 46,
    maxGrade: 0.08,
    point: (a: number): [number, number] => {
      const k = 1 + 0.055 * Math.sin(3 * a + 1.15);
      return [620 + Math.cos(a) * 300 * k, -560 + Math.sin(a) * 320 * k];
    },
  },
];

const CONNECTOR_SPECS: ReadonlyArray<ConnectorSpec> = [
  {
    // Signature near-straight road through the origin, linking town ↔ highway.
    id: 'connector-origin',
    width: 10,
    rough: [
      [250, 166], [185, 108], [115, 70], [48, 40], [6, 10], [0, 0],
      [-4, -90], [0, -300], [0, -650], [0, -1000], [0, -1354],
    ],
    start: 2,
    end: 0,
    maxGrade: 0.08,
  },
  {
    id: 'connector-north',
    width: 10,
    rough: [[-558, -947], [-558, -1213]],
    start: 1,
    end: 0,
    maxGrade: 0.08,
  },
  {
    id: 'connector-west',
    width: 10,
    rough: [[-400, 150], [-50, 300]],
    start: 1,
    end: 2,
    maxGrade: 0.08,
  },
  {
    id: 'connector-east',
    width: 10,
    rough: [[504, 323], [650, 285], [800, 262], [1000, 250], [1200, 228], [1351, 209]],
    start: 2,
    end: 0,
    maxGrade: 0.08,
  },
  {
    // Valley loop north exit climbs out to the highway's north arc.
    id: 'connector-valley-north',
    width: 11,
    rough: [[620, -880], [612, -1000], [594, -1105], [575, -1175]],
    start: 3,
    end: 0,
    maxGrade: 0.09,
  },
  {
    // Valley loop south-west exit drops into the town's north-east arc.
    id: 'connector-valley-south',
    width: 11,
    rough: [[450, -300], [462, -170], [478, -20], [486, 120], [488, 250]],
    start: 3,
    end: 2,
    maxGrade: 0.09,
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
    }
  };
  for (let i = 0; i < n - 1; i++) consider(i, i + 1);
  if (spline.closed && n > 1) consider(n - 1, 0);
  return { x: bx, y: by, z: bz, d2: best, index: bestI, t: bestT };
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
}

interface Trim {
  /** Arc length where the ribbon starts / ends. */
  start: number;
  end: number;
  /** Loop joined at each end (null for closed loops). */
  startLoop: RoadSpline | null;
  endLoop: RoadSpline | null;
}

/**
 * Road network: three closed spline loops, four connectors, ribbon meshes with
 * procedural lane/gravel textures, and a spatial hash for fast nearest queries.
 */
export class Roads implements RoadBlendQuery {
  readonly splines: RoadSpline[] = [];
  readonly group = new THREE.Group();

  private readonly terrain: Terrain;
  private readonly grid = new Map<number, number[]>();
  private readonly trims: Trim[] = [];
  private readonly asphaltMaterials = new Map<string, THREE.MeshStandardMaterial>();
  private readonly asphaltTextures = new Map<string, THREE.CanvasTexture>();
  private readonly asphaltRoughness = new Map<string, THREE.CanvasTexture>();
  private readonly gravelTexture: THREE.CanvasTexture;
  private readonly concreteTexture: THREE.CanvasTexture;
  private readonly shoulderMat: THREE.MeshStandardMaterial;
  private readonly curbMat: THREE.MeshStandardMaterial;
  private maxBlendDistance = 0;
  /** Ribbon columns per spline, kept so height queries can match the mesh. */
  private readonly ribbons: Array<RibbonPoint[] | null> = [];

  // Query scratch (single-threaded; avoids allocations in hot paths).
  private qSpline = 0;
  private qSegment = 0;
  private qSegT = 0;
  private qPx = 0;
  private qPy = 0;
  private qPz = 0;
  private qTx = 0;
  private qTy = 0;
  private qTz = 0;
  private qDist = 0;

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
    this.group.name = 'roads';

    this.buildNetwork();
    this.buildGrid();
    this.buildMeshes();
    scene.add(this.group);
  }

  // -------------------------------------------------------------- public API

  /**
   * Shared highway asphalt material (cached per physical width) for procedural
   * roads outside the static network (e.g. the endless highway mode).
   */
  highwayAsphaltMaterial(width: number): THREE.MeshStandardMaterial {
    return this.asphaltMaterial('highway', width);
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
   * Exact drawn asphalt height at (x, z) for the current nearest query,
   * replicating the ribbon's two triangles per quad (including the junction
   * edge clamps and cross-slope). Null when the point is not over drawn
   * asphalt.
   */
  private ribbonHeightAt(x: number, z: number, lift: number): number | null {
    const spline = this.splines[this.qSpline];
    if (this.qDist > spline.width * 0.5 + 0.05) return null;
    return this.ribbonSurfaceAt(this.qSpline, this.qSegment, this.qSegT, x, z, lift);
  }

  /**
   * Highest drawn ribbon triangle containing (x, z) near the given spline
   * segment. Checks a small window of quads so overlapping inner-curve quads
   * resolve to the visible top. Returns null if no quad contains the point.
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
    const arc = samples[ia].distance + segLen * segT;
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
    if (top !== null) return top;
    // Last resort: interpolate the centerline so queries never jump to zero.
    let t = (arc - p0.dist) / span;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    return p0.yL + (p1.yL - p0.yL) * t + lift;
  }

  /**
   * Drive-surface height + terrain blend weight near (x, z), or null when the
   * point is farther than the flat verge + shoulder from every road. `height`
   * is the top of the asphalt (the car samples it via `Terrain.heightAt`);
   * `bedCarve` is how far the rendered ground mesh must sit below it.
   * Pass `out` to avoid allocating.
   */
  roadHeightNear(
    x: number,
    z: number,
    out?: RoadHeightSample,
  ): RoadHeightSample | null {
    const limit = this.maxBlendDistance;
    if (limit <= 0) return null;
    if (!this.nearest(x, z, limit)) return null;

    const spline = this.splines[this.qSpline];
    const halfWidth = spline.width * 0.5;
    const flat = halfWidth + FLAT_VERGE;
    const d = this.qDist;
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
    const shoulderFade = smoothstep(halfWidth - 0.5, halfWidth + SHOULDER_WIDTH, d);
    let height = this.qPy + lift * (1 - shoulderFade);
    let distance = d;
    let outHalfWidth = halfWidth;
    let bedCarve =
      BED_CARVE * (1 - smoothstep(halfWidth - 0.2, halfWidth + SHOULDER_WIDTH, d));

    // Within the drawn asphalt, use the exact ribbon surface so the drive
    // height matches the visible triangles (connector junction clamps tilt the
    // cross-section, and the mesh splits each quad along a diagonal).
    const ribbon = this.ribbonHeightAt(x, z, lift);
    if (ribbon !== null) height = ribbon;

    // A connector tucked under a loop can be the nearest centerline while the
    // loop's pavement is the visible top. Inside the loop footprint, adopt the
    // loop surface so heightAt, surfaceAt and the drawn junction agree.
    const trim = this.trims[this.qSpline];
    if (trim !== undefined && (trim.startLoop !== null || trim.endLoop !== null)) {
      const sampleDist = spline.samples[this.qSegment]?.distance ?? 0;
      const adoptLoop = (loop: RoadSpline, near: boolean): void => {
        if (!near) return;
        const q = nearestOnSpline(loop, x, z);
        const loopHalf = loop.width * 0.5;
        const loopDist = Math.sqrt(q.d2);
        // Only adopt inside the loop's actual pavement. Just outside its edge
        // the connector (or the loop's own dirt verge) is the visible surface,
        // so replacing distance/halfWidth would misclassify the connector.
        if (loopDist > loopHalf) return;
        const top = q.y + ASPHALT_LIFT;
        if (top <= height) return;
        height = top;
        distance = loopDist;
        outHalfWidth = loopHalf;
        bedCarve =
          BED_CARVE *
          (1 - smoothstep(loopHalf - 0.2, loopHalf + SHOULDER_WIDTH, loopDist));
      };
      if (trim.startLoop !== null) {
        adoptLoop(trim.startLoop, sampleDist < trim.start + halfWidth + 12);
      }
      if (trim.endLoop !== null) {
        adoptLoop(trim.endLoop, spline.length - sampleDist < trim.end + halfWidth + 12);
      }
    }

    res.height = height;
    res.weight = weight;
    res.distance = distance;
    res.halfWidth = outHalfWidth;
    res.bedCarve = bedCarve;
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
    this.gravelTexture.dispose();
    this.concreteTexture.dispose();
    this.grid.clear();
    this.trims.length = 0;
  }

  // ------------------------------------------------------------ network build

  private buildNetwork(): void {
    const loopSplines: RoadSpline[] = [];

    for (const spec of LOOP_SPECS) {
      const xz: Array<[number, number]> = [];
      for (let i = 0; i < spec.count; i++) {
        xz.push(spec.point((i / spec.count) * Math.PI * 2));
      }
      const raw = xz.map(([x, z]) => this.terrain.baseHeightAt(x, z));
      const heights = this.smoothClosedProfile(raw);
      const points = xz.map(([x, z], i) => new THREE.Vector3(x, heights[i], z));
      const curve = new THREE.CatmullRomCurve3(points, true, 'centripetal', 0.5);
      const spline = this.sampleCurve(spec.id, spec.width, true, curve);
      // The curve can overshoot the smoothed control heights, so enforce the
      // grade limit on the actual sampled centerline the car and mesh use.
      limitClosedGrades(spline.samples, spec.maxGrade);
      refreshTangents(true, spline.samples);
      this.splines.push(spline);
      this.trims.push({ start: 0, end: 0, startLoop: null, endLoop: null });
      loopSplines.push(spline);
    }

    for (const spec of CONNECTOR_SPECS) {
      const { spline, trim } = this.buildConnector(
        spec,
        loopSplines[spec.start],
        loopSplines[spec.end],
      );
      this.splines.push(spline);
      this.trims.push(trim);
    }

    let maxBlend = 0;
    for (const spline of this.splines) {
      maxBlend = Math.max(maxBlend, spline.width * 0.5 + FLAT_VERGE + BLEND_SHOULDER);
    }
    this.maxBlendDistance = maxBlend;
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

    return {
      spline,
      trim: {
        start: Math.max(0, startLoop.width * 0.5 - JUNCTION_OVERLAP),
        end: Math.max(0, endLoop.width * 0.5 - JUNCTION_OVERLAP),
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
    return true;
  }

  // ------------------------------------------------------------------- meshes

  /** Lazily create/share one asphalt material per style + physical width. */
  private asphaltMaterial(style: RoadStyle, width: number): THREE.MeshStandardMaterial {
    const key = `${style}:${width.toFixed(1)}`;
    let material = this.asphaltMaterials.get(key);
    if (material) return material;
    const texture = createAsphaltTexture(style, width);
    this.asphaltTextures.set(key, texture);
    const roughness = createAsphaltRoughnessTexture(style, width);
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
      const points = this.buildRibbonPoints(spline, this.trims[s]);
      this.ribbons[s] = points;
      if (points.length < 2) continue;
      const material = this.asphaltMaterial(roadStyleOf(spline.id), spline.width);
      this.buildAsphaltMesh(spline, points, material);
      this.buildShoulderMesh(spline, points);
      if (spline.id === 'town') this.buildCurbMesh(spline, points);
    }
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
   * Produce ordered ribbon columns: all samples plus a duplicated wrap column
   * for closed loops (so V never jumps at the seam), or the trimmed interior
   * for open connectors. Connector ends overlap the loop asphalt slightly and
   * sit just below it, so junctions read as continuous pavement with no gap
   * and no z-fighting.
   */
  private buildRibbonPoints(spline: RoadSpline, trim: Trim): RibbonPoint[] {
    const out: RibbonPoint[] = [];
    const samples = spline.samples;
    const hw = spline.width * 0.5;
    const outerOff = hw + SHOULDER_WIDTH;
    const add = (sample: RoadSample, dist: number): void => {
      const t = sample.tangent;
      const hl = Math.hypot(t.x, t.z);
      const rx = hl > 1e-5 ? t.z / hl : 1;
      const rz = hl > 1e-5 ? -t.x / hl : 0;
      let yL = sample.point.y;
      let yR = yL;
      let yOL = yL;
      let yOR = yL;

      if (!spline.closed) {
        const dStart = sample.distance;
        const dEnd = spline.length - sample.distance;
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
        if (startW > 0 || endW > 0) {
          // Warp the whole cross-section to the loop's local height field near
          // a junction. The loop can be sloping along its length, so its two
          // shoulders sit at different elevations; using one centerline height
          // for the connector buries the uphill shoulder under the verge.
          const edgeY = (ox: number, oz: number, asphaltColumn: boolean): number => {
            let y = sample.point.y;
            const loopTarget = (loop: RoadSpline): number => {
              if (asphaltColumn) {
                // Use the loop's drawn surface so cross-slope and junction
                // edge clamps can never sit below the connector edge.
                const top = this.loopAsphaltSurface(loop, ox, oz);
                if (top !== null) {
                  return top - CONNECTOR_ASPHALT_LIFT - JUNCTION_CLEARANCE;
                }
              }
              return nearestOnSpline(loop, ox, oz).y + JUNCTION_COLUMN_DROP;
            };
            if (startW > 0 && trim.startLoop !== null) {
              y += (loopTarget(trim.startLoop) - y) * startW;
            }
            if (endW > 0 && trim.endLoop !== null) {
              y += (loopTarget(trim.endLoop) - y) * endW;
            }
            return y;
          };
          yL = edgeY(sample.point.x - rx * hw, sample.point.z - rz * hw, true);
          yR = edgeY(sample.point.x + rx * hw, sample.point.z + rz * hw, true);
          yOL = edgeY(
            sample.point.x - rx * outerOff,
            sample.point.z - rz * outerOff,
            false,
          );
          yOR = edgeY(
            sample.point.x + rx * outerOff,
            sample.point.z + rz * outerOff,
            false,
          );
        }

        // Wherever the connector actually overlaps loop pavement, clamp the
        // asphalt edges below the drawn loop triangles. The connector can run
        // alongside a loop well past the junction warp zone, and the loop's
        // cross-slope makes its edge lower than its centerline.
        const clampAsphalt = (loop: RoadSpline, ox: number, oz: number, y: number): number => {
          const top = this.loopAsphaltSurface(loop, ox, oz);
          if (top === null) return y;
          return Math.min(y, top - CONNECTOR_ASPHALT_LIFT - JUNCTION_CLEARANCE);
        };
        if (trim.startLoop !== null) {
          yL = clampAsphalt(
            trim.startLoop,
            sample.point.x - rx * hw,
            sample.point.z - rz * hw,
            yL,
          );
          yR = clampAsphalt(
            trim.startLoop,
            sample.point.x + rx * hw,
            sample.point.z + rz * hw,
            yR,
          );
        }
        if (trim.endLoop !== null) {
          yL = clampAsphalt(
            trim.endLoop,
            sample.point.x - rx * hw,
            sample.point.z - rz * hw,
            yL,
          );
          yR = clampAsphalt(
            trim.endLoop,
            sample.point.x + rx * hw,
            sample.point.z + rz * hw,
            yR,
          );
        }
      }

      if (!spline.closed && yL !== yR) {
        // The ribbon is a flat quad between its two edge vertices, so the
        // drive query must use their average where a junction clamp pulls one
        // edge down.
        sample.point.y = (yL + yR) * 0.5;
      }

      out.push({
        x: sample.point.x,
        y: sample.point.y,
        z: sample.point.z,
        rx,
        rz,
        dist,
        yL,
        yR,
        yOL,
        yOR,
      });
    };

    if (spline.closed) {
      for (let i = 0; i < samples.length; i++) add(samples[i], samples[i].distance);
      if (samples.length > 0) add(samples[0], spline.length);
    } else {
      const minDist = trim.start;
      const maxDist = spline.length - trim.end;
      for (let i = 0; i < samples.length; i++) {
        const d = samples[i].distance;
        if (d >= minDist - 0.01 && d <= maxDist + 0.01) add(samples[i], d);
      }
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
    const positions = new Float32Array(n * 2 * 3);
    const uvs = new Float32Array(n * 2 * 2);
    for (let i = 0; i < n; i++) {
      const p = pts[i];
      const o3 = i * 6;
      const o2 = i * 4;
      positions[o3] = p.x - p.rx * hw;
      positions[o3 + 1] = p.yL + lift;
      positions[o3 + 2] = p.z - p.rz * hw;
      positions[o3 + 3] = p.x + p.rx * hw;
      positions[o3 + 4] = p.yR + lift;
      positions[o3 + 5] = p.z + p.rz * hw;
      // Arc-length V keeps dashes and wear bands physically sized; U spans the
      // exact road width so the baked markings stay on the pavement.
      const v = p.dist / LANE_TILE_LENGTH;
      uvs[o2] = 0;
      uvs[o2 + 1] = v;
      uvs[o2 + 2] = 1;
      uvs[o2 + 3] = v;
    }
    const indices = new Uint32Array((n - 1) * 6);
    for (let i = 0; i < n - 1; i++) {
      const a = i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      const o = i * 6;
      indices[o] = a;
      indices[o + 1] = c;
      indices[o + 2] = b;
      indices[o + 3] = b;
      indices[o + 4] = c;
      indices[o + 5] = d;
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
  private buildShoulderMesh(spline: RoadSpline, pts: RibbonPoint[]): void {
    const n = pts.length;
    const hw = spline.width * 0.5;
    const innerOff = hw - 0.04;
    const outerOff = hw + SHOULDER_WIDTH;
    const innerLift = spline.closed ? SHOULDER_INNER_LIFT : CONNECTOR_SHOULDER_INNER_LIFT;
    const outerLift = spline.closed ? SHOULDER_OUTER_LIFT : CONNECTOR_SHOULDER_OUTER_LIFT;
    const uOuter = SHOULDER_WIDTH / GRAVEL_TILE_LENGTH;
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
        positions.push(
          p.x + p.rx * oi,
          edgeY,
          p.z + p.rz * oi,
          p.x + p.rx * oo,
          vergeY,
          p.z + p.rz * oo,
          p.x + p.rx * oo,
          vergeY - SHOULDER_SKIRT_DEPTH,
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

  /**
   * Raised concrete curb along both town edges. The curb drops to a flush
   * apron across connector mouths (smoothstep around each junction), so
   * driveways and junctions stay open without open-ended curb geometry.
   */
  private buildCurbMesh(spline: RoadSpline, pts: RibbonPoint[]): void {
    const n = pts.length;
    const hw = spline.width * 0.5;
    const innerOff = hw + CURB_INSET;
    const outerOff = innerOff + CURB_WIDTH;
    const baseLift = SHOULDER_OUTER_LIFT + 0.01;
    const gaps = this.curbGapDistances(spline);
    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];

    for (let side = 0; side < 2; side++) {
      const dir = side === 0 ? -1 : 1;
      const base = positions.length / 3;
      for (let i = 0; i < n; i++) {
        const p = pts[i];
        let gap = Number.POSITIVE_INFINITY;
        for (let g = 0; g < gaps.length; g++) {
          gap = Math.min(gap, wrapDistance(p.dist, gaps[g], spline.length));
        }
        const heightFactor =
          gaps.length === 0
            ? 1
            : smoothstep(CURB_GAP_RADIUS, CURB_GAP_RADIUS + CURB_GAP_FADE, gap);
        const top = baseLift + CURB_HEIGHT * heightFactor;
        const v = p.dist / CONCRETE_TILE_LENGTH;
        const xi = p.x + p.rx * dir * innerOff;
        const zi = p.z + p.rz * dir * innerOff;
        const xo = p.x + p.rx * dir * outerOff;
        const zo = p.z + p.rz * dir * outerOff;
        positions.push(
          xi,
          p.y + baseLift - 0.02,
          zi,
          xi,
          p.y + top,
          zi,
          xo,
          p.y + top,
          zo,
          xo,
          p.y + baseLift - 0.03,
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
    mesh.name = 'road-curbs-town';
    mesh.receiveShadow = true;
    mesh.castShadow = false;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    this.group.add(mesh);
  }

  /** Arc distances on `town` where connectors meet it (curb drop zones). */
  private curbGapDistances(town: RoadSpline): number[] {
    const gaps: number[] = [];
    for (let i = 0; i < this.splines.length; i++) {
      const connector = this.splines[i];
      if (connector.closed || connector === town) continue;
      const trim = this.trims[i];
      const samples = connector.samples;
      if (samples.length === 0) continue;
      if (trim.startLoop === town) {
        const p = samples[0].point;
        gaps.push(this.nearestArcOnSpline(town, p.x, p.z));
      }
      if (trim.endLoop === town) {
        const p = samples[samples.length - 1].point;
        gaps.push(this.nearestArcOnSpline(town, p.x, p.z));
      }
    }
    return gaps;
  }

  private nearestArcOnSpline(spline: RoadSpline, x: number, z: number): number {
    const samples = spline.samples;
    let best = Number.POSITIVE_INFINITY;
    let arc = 0;
    for (let i = 0; i < samples.length; i++) {
      const p = samples[i].point;
      const dx = p.x - x;
      const dz = p.z - z;
      const d2 = dx * dx + dz * dz;
      if (d2 < best) {
        best = d2;
        arc = samples[i].distance;
      }
    }
    return arc;
  }
}
