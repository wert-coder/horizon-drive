import * as THREE from 'three';
import type { RoadHit, RoadQuery, RoadSample, RoadSpline } from '../core/types';
import type { Terrain } from './terrain';

/**
 * Result of the terrain-blending query. Weight is 1 on the road and its flat
 * verge, then falls smoothly to 0 across the shoulder.
 */
export interface RoadHeightSample {
  /** Leveled road surface height (centerline Y) at the query point. */
  height: number;
  /** Blend weight in [0, 1]. */
  weight: number;
  /** Lateral distance to the road centerline (meters). */
  distance: number;
  /** Half width of the nearest road (meters). */
  halfWidth: number;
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
 * - weight 1 inside halfWidth and for an extra FLAT_VERGE (a graded grass
 *   verge so the coarse 384² terrain mesh never pokes through the ribbon),
 * - then a smooth BLEND_SHOULDER falloff back to natural terrain.
 * With 10.4 m terrain cells, 10 m is the smallest flat verge that keeps the
 * coarse ground mesh from poking through the highway; a handful of spots on
 * the mountain loop and junctions still poke by ≤ 0.14 m.
 */
const FLAT_VERGE = 10;
const BLEND_SHOULDER = 4.5;

/** Geometry lifts above the leveled centerline Y. */
const ASPHALT_LIFT = 0.07;
const SHOULDER_INNER_LIFT = 0.05;
const SHOULDER_OUTER_LIFT = 0.02;
const SHOULDER_WIDTH = 2.2;

/**
 * Connector ribbons sit 1 cm lower than loops and tuck 3 m under the loop
 * asphalt, so the loop pavement wins wherever the two overlap at a junction.
 */
const CONNECTOR_ASPHALT_LIFT = ASPHALT_LIFT - 0.01;
const CONNECTOR_SHOULDER_INNER_LIFT = SHOULDER_INNER_LIFT - 0.01;
const CONNECTOR_SHOULDER_OUTER_LIFT = SHOULDER_OUTER_LIFT - 0.01;

const LANE_TILE_LENGTH = 12; // meters of road per lane texture repeat
const GRAVEL_TILE_LENGTH = 4;

const CONNECTOR_SPACING = 60; // densified connector control point spacing (m)
const JUNCTION_BLEND_IN = 8; // connector matches loop height inside this distance
const JUNCTION_BLEND_OUT = 70; // ... fading out to natural terrain by here

/** Connector ribbon overlap under the loop asphalt at each junction (m). */
const JUNCTION_OVERLAP = 3;
/** Connector centerline follows the loop height out to this arc distance (m). */
const JUNCTION_MATCH_OUT = 60;
/** Minimum vertical gap between connector and loop asphalt in the overlap (m). */
const JUNCTION_CLEARANCE = 0.005;

// -------------------------------------------------------------------- helpers

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(a: number, b: number, x: number): number {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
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

/**
 * Procedural asphalt texture: dark aggregate, subtle tire wear bands, solid
 * edge lines and a dashed center line. 256 × 512 px maps to one road width
 * across U and LANE_TILE_LENGTH meters along V.
 */
function createLaneTexture(): THREE.CanvasTexture {
  const width = 256;
  const height = 512;
  const { canvas, ctx } = makeCanvas(width, height);

  ctx.fillStyle = '#2f3236';
  ctx.fillRect(0, 0, width, height);

  const rnd = seededRandom(0x1a2b3c4d);
  // Aggregate speckle.
  for (let i = 0; i < 5200; i++) {
    const x = rnd() * width;
    const y = rnd() * height;
    const v = Math.floor(34 + rnd() * 62);
    const a = 0.05 + rnd() * 0.1;
    ctx.fillStyle = `rgba(${v},${v + 2},${v + 4},${a})`;
    const s = 0.7 + rnd() * 1.8;
    ctx.fillRect(x, y, s, s);
  }
  // Lighter worn aggregate streaks.
  for (let i = 0; i < 240; i++) {
    const x = rnd() * width;
    const y = rnd() * height;
    const v = Math.floor(105 + rnd() * 60);
    ctx.fillStyle = `rgba(${v},${v},${v - 4},${0.05 + rnd() * 0.07})`;
    ctx.fillRect(x, y, 1 + rnd() * 2.5, 2 + rnd() * 10);
  }
  // Tire wear bands in each lane.
  ctx.fillStyle = 'rgba(10,11,13,0.12)';
  ctx.fillRect(56, 0, 36, height);
  ctx.fillRect(164, 0, 36, height);

  // Slightly weathered solid edge lines.
  ctx.fillStyle = 'rgba(226,220,198,0.86)';
  ctx.fillRect(9, 0, 6, height);
  ctx.fillRect(width - 15, 0, 6, height);
  // Dashed center line: ~3.3 m dash per 12 m tile.
  ctx.fillStyle = 'rgba(238,232,206,0.92)';
  ctx.fillRect(width / 2 - 3, 20, 6, 140);
  // Subtle wear over the paint.
  ctx.fillStyle = 'rgba(46,49,53,0.18)';
  ctx.fillRect(10, 250, 4, 40);
  ctx.fillRect(width - 14, 70, 4, 60);
  ctx.fillRect(width / 2 - 3, 90, 6, 18);

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

/** Procedural gravel / dry dirt texture for the shoulder strips. */
function createGravelTexture(): THREE.CanvasTexture {
  const size = 128;
  const { canvas, ctx } = makeCanvas(size, size);
  ctx.fillStyle = '#7a684f';
  ctx.fillRect(0, 0, size, size);
  const rnd = seededRandom(0x51f15eed);
  for (let i = 0; i < 1700; i++) {
    const x = rnd() * size;
    const y = rnd() * size;
    const tone = rnd();
    let r: number;
    let g: number;
    let b: number;
    if (tone < 0.45) {
      const v = 60 + Math.floor(rnd() * 38);
      r = v + 18;
      g = v + 6;
      b = v - 12;
    } else if (tone < 0.8) {
      const v = 135 + Math.floor(rnd() * 50);
      r = v + 8;
      g = v;
      b = v - 24;
    } else {
      const v = 150 + Math.floor(rnd() * 50);
      r = v;
      g = v - 2;
      b = v - 10;
    }
    ctx.fillStyle = `rgba(${r},${g},${b},${0.25 + rnd() * 0.45})`;
    const s = 0.8 + rnd() * 2.4;
    ctx.fillRect(x, y, s, s);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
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

/** The three loops + four connectors. All coordinates are deterministic. */
const LOOP_SPECS: ReadonlyArray<LoopSpec> = [
  {
    // 1) Outer highway ring: wide sweeping corners around the whole world.
    id: 'highway',
    width: 14,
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
    width: 10,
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
    width: 9,
    count: 30,
    maxGrade: 0.075,
    point: (a: number): [number, number] => {
      const r = 360 + 35 * Math.sin(3 * a + 1.4) + 20 * Math.sin(2 * a);
      return [250 + Math.cos(a) * r, 520 + Math.sin(a) * r];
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
];

interface NearestAnchor {
  x: number;
  y: number;
  z: number;
  d2: number;
}

function nearestOnSpline(spline: RoadSpline, x: number, z: number): NearestAnchor {
  let best = Number.POSITIVE_INFINITY;
  let bx = 0;
  let by = 0;
  let bz = 0;
  const samples = spline.samples;
  for (let i = 0; i < samples.length; i++) {
    const p = samples[i].point;
    const dx = p.x - x;
    const dz = p.z - z;
    const d2 = dx * dx + dz * dz;
    if (d2 < best) {
      best = d2;
      bx = p.x;
      by = p.y;
      bz = p.z;
    }
  }
  return { x: bx, y: by, z: bz, d2: best };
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
  private readonly laneTexture: THREE.CanvasTexture;
  private readonly gravelTexture: THREE.CanvasTexture;
  private readonly asphaltMat: THREE.MeshStandardMaterial;
  private readonly shoulderMat: THREE.MeshStandardMaterial;
  private maxBlendDistance = 0;

  // Query scratch (single-threaded; avoids allocations in hot paths).
  private qSpline = 0;
  private qSegment = 0;
  private qPx = 0;
  private qPy = 0;
  private qPz = 0;
  private qTx = 0;
  private qTy = 0;
  private qTz = 0;
  private qDist = 0;

  constructor(scene: THREE.Scene, terrain: Terrain) {
    this.terrain = terrain;
    this.laneTexture = createLaneTexture();
    this.gravelTexture = createGravelTexture();
    this.asphaltMat = new THREE.MeshStandardMaterial({
      map: this.laneTexture,
      roughness: 0.85,
      metalness: 0,
    });
    this.asphaltMat.name = 'asphalt';
    this.shoulderMat = new THREE.MeshStandardMaterial({
      map: this.gravelTexture,
      roughness: 1,
      metalness: 0,
    });
    this.shoulderMat.name = 'road-shoulder';
    this.group.name = 'roads';

    this.buildNetwork();
    this.buildGrid();
    this.buildMeshes();
    scene.add(this.group);
  }

  // -------------------------------------------------------------- public API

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
   * Leveled road height + terrain blend weight near (x, z), or null when the
   * point is farther than the flat verge + shoulder from every road.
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
    const res = out ?? { height: 0, weight: 0, distance: 0, halfWidth: 0 };
    res.height = this.qPy;
    res.weight = weight;
    res.distance = d;
    res.halfWidth = halfWidth;
    return res;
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
      const heights = this.levelClosedProfile(raw, xz, spec.maxGrade);
      const points = xz.map(([x, z], i) => new THREE.Vector3(x, heights[i], z));
      const curve = new THREE.CatmullRomCurve3(points, true, 'centripetal', 0.5);
      const spline = this.sampleCurve(spec.id, spec.width, true, curve);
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

  /**
   * Smooth loop control-point heights (two circular moving-average passes)
   * then clamp consecutive grades to maxGrade so every loop is drivable.
   */
  private levelClosedProfile(
    raw: number[],
    pts: ReadonlyArray<readonly [number, number]>,
    maxGrade: number,
  ): number[] {
    const n = raw.length;
    let h = raw.slice();
    for (let pass = 0; pass < 2; pass++) {
      const next = new Array<number>(n);
      for (let i = 0; i < n; i++) {
        next[i] = 0.25 * h[(i + n - 1) % n] + 0.5 * h[i] + 0.25 * h[(i + 1) % n];
      }
      h = next;
    }
    for (let pass = 0; pass < 12; pass++) {
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        const dist = Math.hypot(pts[j][0] - pts[i][0], pts[j][1] - pts[i][1]);
        const maxD = maxGrade * dist;
        const d = h[j] - h[i];
        if (Math.abs(d) > maxD) {
          const excess = (Math.abs(d) - maxD) * 0.5 * Math.sign(d);
          h[i] += excess;
          h[j] -= excess;
        }
      }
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
    for (let pass = 0; pass < 12; pass++) {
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

    this.levelOpenProfile(heights, xs, zs, spec.maxGrade);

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
        const w = 1 - smoothstep(startLoop.width * 0.5 + 2, JUNCTION_MATCH_OUT, dStart);
        if (w > 0) p.y += (q.y - p.y) * w;
      }
      const dEnd = spline.length - sample.distance;
      if (dEnd < JUNCTION_MATCH_OUT) {
        const q = nearestOnSpline(endLoop, p.x, p.z);
        const w = 1 - smoothstep(endLoop.width * 0.5 + 2, JUNCTION_MATCH_OUT, dEnd);
        if (w > 0) p.y += (q.y - p.y) * w;
      }
    }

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

    const count = samples.length;
    for (let i = 0; i < count; i++) {
      const cur = samples[i].point;
      const tan = samples[i].tangent;
      if (closed) {
        const prev = samples[(i + count - 1) % count].point;
        const next = samples[(i + 1) % count].point;
        tan.copy(next).sub(prev);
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

  private buildMeshes(): void {
    for (let s = 0; s < this.splines.length; s++) {
      const spline = this.splines[s];
      const points = this.buildRibbonPoints(spline, this.trims[s]);
      if (points.length < 2) continue;
      this.buildAsphaltMesh(spline, points);
      this.buildShoulderMesh(spline, points);
    }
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
        const nearStart = trim.startLoop !== null && dStart < trim.start + outerOff + 12;
        const nearEnd = trim.endLoop !== null && dEnd < trim.end + outerOff + 12;
        if (nearStart || nearEnd) {
          const edgeY = (ox: number, oz: number, lift: number): number => {
            let y = sample.point.y;
            if (nearStart && trim.startLoop !== null) {
              y = Math.min(y, this.junctionLimitY(trim.startLoop, ox, oz, lift));
            }
            if (nearEnd && trim.endLoop !== null) {
              y = Math.min(y, this.junctionLimitY(trim.endLoop, ox, oz, lift));
            }
            return y;
          };
          yL = edgeY(sample.point.x - rx * hw, sample.point.z - rz * hw, CONNECTOR_ASPHALT_LIFT);
          yR = edgeY(sample.point.x + rx * hw, sample.point.z + rz * hw, CONNECTOR_ASPHALT_LIFT);
          yOL = edgeY(
            sample.point.x - rx * outerOff,
            sample.point.z - rz * outerOff,
            CONNECTOR_SHOULDER_OUTER_LIFT,
          );
          yOR = edgeY(
            sample.point.x + rx * outerOff,
            sample.point.z + rz * outerOff,
            CONNECTOR_SHOULDER_OUTER_LIFT,
          );
        }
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

  /**
   * Highest centerline Y a connector vertex may use while it overlaps a loop:
   * keeps the connector asphalt just below the loop asphalt.
   */
  private junctionLimitY(loop: RoadSpline, x: number, z: number, lift: number): number {
    const q = nearestOnSpline(loop, x, z);
    if (Math.sqrt(q.d2) > loop.width * 0.5 + 0.75) return Number.POSITIVE_INFINITY;
    return q.y + ASPHALT_LIFT - lift - JUNCTION_CLEARANCE;
  }

  private buildAsphaltMesh(spline: RoadSpline, pts: RibbonPoint[]): void {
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
    const mesh = new THREE.Mesh(geo, this.asphaltMat);
    mesh.name = `road-${spline.id}`;
    mesh.receiveShadow = true;
    mesh.castShadow = false;
    this.group.add(mesh);
  }

  private buildShoulderMesh(spline: RoadSpline, pts: RibbonPoint[]): void {
    const n = pts.length;
    const hw = spline.width * 0.5;
    const innerOff = hw;
    const outerOff = hw + SHOULDER_WIDTH;
    const innerLift = spline.closed ? SHOULDER_INNER_LIFT : CONNECTOR_SHOULDER_INNER_LIFT;
    const outerLift = spline.closed ? SHOULDER_OUTER_LIFT : CONNECTOR_SHOULDER_OUTER_LIFT;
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
        // Inner edge tucks just under the asphalt; outer edge sits on the verge.
        positions.push(
          p.x + p.rx * oi,
          (dir < 0 ? p.yL : p.yR) + innerLift,
          p.z + p.rz * oi,
          p.x + p.rx * oo,
          (dir < 0 ? p.yOL : p.yOR) + outerLift,
          p.z + p.rz * oo,
        );
        uvs.push(0, v, 1, v);
      }
      for (let i = 0; i < n - 1; i++) {
        const a = base + i * 2;
        const b = a + 1;
        const c = a + 2;
        const d = a + 3;
        if (dir > 0) {
          indices.push(a, c, b, b, c, d);
        } else {
          indices.push(a, b, c, b, d, c);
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
    this.group.add(mesh);
  }
}
