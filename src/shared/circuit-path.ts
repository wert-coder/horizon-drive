/**
 * Pure geometry for the "Horizon Ring" circuit: deterministic closed
 * centerline, arc-length sampling, gates, grid slots and progress queries.
 * Flat (y = 0) and dependency-free so the client, QA and the Worker share it.
 */

import { CIRCUIT_WIDTH } from './road-profile';

export interface CircuitPoint {
  x: number;
  z: number;
}

export interface CircuitPose {
  s: number;
  x: number;
  z: number;
  yaw: number;
  tangentX: number;
  tangentZ: number;
  rightX: number;
  rightZ: number;
}

export interface CircuitProgress extends CircuitPose {
  /** Signed lateral offset (+ = right of travel direction). */
  lateral: number;
  /** Perpendicular distance from the centerline (m). */
  distance: number;
}

export interface CircuitGate {
  index: number;
  kind: 'start-finish' | 'sector';
  /** 0-based sector this gate opens (start-finish = sector 0). */
  sector: number;
  s: number;
  x: number;
  z: number;
  yaw: number;
  tangentX: number;
  tangentZ: number;
  /** Half-width of the timing corridor around the centerline (m). */
  halfWidth: number;
}

export interface CircuitGridSlot {
  index: number;
  s: number;
  lateral: number;
  x: number;
  z: number;
  yaw: number;
}

/** Track width (m). */
export const CIRCUIT_TRACK_WIDTH = CIRCUIT_WIDTH;

/** Track control points in order (start/finish straight first, +X direction). */
export const CIRCUIT_CONTROL_POINTS: ReadonlyArray<readonly [number, number]> = [
  [-198, -386],
  [-80, -386],
  [40, -386],
  [150, -386],
  [238, -384],
  // Turn 1 sweeper around the east banking
  [310, -368],
  [378, -325],
  [430, -255],
  [446, -178],
  [441, -104],
  // Gentle east-side kink down to the south hairpin
  [432, -50],
  [416, 0],
  [382, 42],
  [330, 70],
  [262, 82],
  // South infield esses
  [205, 85],
  [170, 106],
  [126, 108],
  [88, 90],
  [52, 84],
  [0, 88],
  [-55, 112],
  [-92, 148],
  // West hairpin and climb back up the west side
  [-104, 232],
  [-102, 272],
  [-118, 314],
  [-148, 344],
  [-190, 360],
  [-245, 360],
  [-298, 345],
  [-338, 312],
  [-360, 265],
  [-372, 200],
  [-372, 130],
  [-378, 60],
  [-390, -10],
  [-400, -85],
  [-392, -162],
  // Final corner onto the start/finish straight
  [-365, -240],
  [-320, -305],
  [-300, -335],
  [-255, -386],
];

export const CIRCUIT_SECTOR_COUNT = 3;
export const CIRCUIT_CORRIDOR_HALF_WIDTH = CIRCUIT_TRACK_WIDTH * 0.5;
export const CIRCUIT_RUNOFF_WIDTH = 2.5;
export const CIRCUIT_MAX_GRID = 8;

const RAW_SUBDIVISIONS = 28;
const TARGET_SAMPLE_SPACING = 2;

function catmullRom(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    0.5 *
    (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
  );
}

function buildCenterline(): {
  xs: Float64Array;
  zs: Float64Array;
  length: number;
  step: number;
} {
  const pts = CIRCUIT_CONTROL_POINTS;
  const n = pts.length;
  const rawX: number[] = [];
  const rawZ: number[] = [];
  for (let i = 0; i < n; i++) {
    const p0 = pts[(i - 1 + n) % n];
    const p1 = pts[i];
    const p2 = pts[(i + 1) % n];
    const p3 = pts[(i + 2) % n];
    for (let j = 0; j < RAW_SUBDIVISIONS; j++) {
      const t = j / RAW_SUBDIVISIONS;
      rawX.push(catmullRom(p0[0], p1[0], p2[0], p3[0], t));
      rawZ.push(catmullRom(p0[1], p1[1], p2[1], p3[1], t));
    }
  }
  const rawCount = rawX.length;
  const cum = new Float64Array(rawCount + 1);
  for (let i = 0; i < rawCount; i++) {
    const j = (i + 1) % rawCount;
    cum[i + 1] = cum[i] + Math.hypot(rawX[j] - rawX[i], rawZ[j] - rawZ[i]);
  }
  const length = cum[rawCount];
  const count = Math.max(64, Math.round(length / TARGET_SAMPLE_SPACING));
  const step = length / count;
  const xs = new Float64Array(count);
  const zs = new Float64Array(count);
  let seg = 0;
  for (let i = 0; i < count; i++) {
    const s = i * step;
    while (seg < rawCount - 1 && cum[seg + 1] < s) seg++;
    const segLen = cum[seg + 1] - cum[seg];
    const t = segLen > 1e-9 ? (s - cum[seg]) / segLen : 0;
    const j = (seg + 1) % rawCount;
    xs[i] = rawX[seg] + (rawX[j] - rawX[seg]) * t;
    zs[i] = rawZ[seg] + (rawZ[j] - rawZ[seg]) * t;
  }
  return { xs, zs, length, step };
}

const CENTERLINE = buildCenterline();

export const CIRCUIT_LENGTH = CENTERLINE.length;
export const CIRCUIT_SAMPLE_STEP = CENTERLINE.step;
export const CIRCUIT_SAMPLE_COUNT = CENTERLINE.xs.length;
export const CIRCUIT_SECTOR_LENGTH = CIRCUIT_LENGTH / CIRCUIT_SECTOR_COUNT;

export const CIRCUIT_SAMPLES: readonly CircuitPoint[] = Array.from(
  { length: CIRCUIT_SAMPLE_COUNT },
  (_, i) => ({ x: CENTERLINE.xs[i], z: CENTERLINE.zs[i] }),
);

export function wrapCircuitS(s: number): number {
  const L = CIRCUIT_LENGTH;
  if (!Number.isFinite(s)) return 0;
  const m = s % L;
  return m < 0 ? m + L : m;
}

/** Fill `out` with the pose at arc length s (wrapped). */
export function poseAtInto(s: number, out: CircuitPose): CircuitPose {
  const L = CIRCUIT_LENGTH;
  const step = CIRCUIT_SAMPLE_STEP;
  const n = CIRCUIT_SAMPLE_COUNT;
  const sWrapped = wrapCircuitS(s);
  const f = sWrapped / step;
  const i0 = Math.floor(f) % n;
  const i1 = (i0 + 1) % n;
  const alpha = f - Math.floor(f);
  const x0 = CENTERLINE.xs[i0];
  const z0 = CENTERLINE.zs[i0];
  const x1 = CENTERLINE.xs[i1];
  const z1 = CENTERLINE.zs[i1];
  const prev = (i0 - 1 + n) % n;
  const next = (i1 + 1) % n;
  let tx = CENTERLINE.xs[next] - CENTERLINE.xs[prev];
  let tz = CENTERLINE.zs[next] - CENTERLINE.zs[prev];
  const len = Math.hypot(tx, tz);
  if (len > 1e-8) {
    tx /= len;
    tz /= len;
  } else {
    tx = 0;
    tz = 1;
  }
  out.s = sWrapped;
  out.x = x0 + (x1 - x0) * alpha;
  out.z = z0 + (z1 - z0) * alpha;
  out.tangentX = tx;
  out.tangentZ = tz;
  out.yaw = Math.atan2(tx, tz);
  out.rightX = tz;
  out.rightZ = -tx;
  void L;
  return out;
}

const scratchPose: CircuitPose = {
  s: 0,
  x: 0,
  z: 0,
  yaw: 0,
  tangentX: 0,
  tangentZ: 1,
  rightX: 1,
  rightZ: 0,
};

export function poseAt(s: number): CircuitPose {
  const p = poseAtInto(s, {
    s: 0,
    x: 0,
    z: 0,
    yaw: 0,
    tangentX: 0,
    tangentZ: 1,
    rightX: 1,
    rightZ: 0,
  });
  return p;
}

/** Signed lateral offset (+ right) and arc length of a world point. */
export function progressAtInto(px: number, pz: number, out: CircuitProgress): CircuitProgress {
  const xs = CENTERLINE.xs;
  const zs = CENTERLINE.zs;
  const n = CIRCUIT_SAMPLE_COUNT;
  const step = CIRCUIT_SAMPLE_STEP;
  let bestDistSq = Infinity;
  let bestI = 0;
  let bestT = 0;
  let bestQx = 0;
  let bestQz = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const ax = xs[i];
    const az = zs[i];
    const abx = xs[j] - ax;
    const abz = zs[j] - az;
    const lenSq = abx * abx + abz * abz;
    let t = lenSq > 1e-12 ? ((px - ax) * abx + (pz - az) * abz) / lenSq : 0;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    const qx = ax + abx * t;
    const qz = az + abz * t;
    const ddx = px - qx;
    const ddz = pz - qz;
    const dSq = ddx * ddx + ddz * ddz;
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestI = i;
      bestT = t;
      bestQx = qx;
      bestQz = qz;
    }
  }
  const i0 = bestI;
  const i1 = (bestI + 1) % n;
  const prev = (i0 - 1 + n) % n;
  const next = (i1 + 1) % n;
  let tx = xs[next] - xs[prev];
  let tz = zs[next] - zs[prev];
  const len = Math.hypot(tx, tz);
  if (len > 1e-8) {
    tx /= len;
    tz /= len;
  } else {
    tx = 0;
    tz = 1;
  }
  const rx = tz;
  const rz = -tx;
  const lateral = (px - bestQx) * rx + (pz - bestQz) * rz;
  const i0Pose = bestI * step;
  const sWrapped = wrapCircuitS(i0Pose + bestT * step);
  out.s = sWrapped;
  out.x = bestQx;
  out.z = bestQz;
  out.tangentX = tx;
  out.tangentZ = tz;
  out.yaw = Math.atan2(tx, tz);
  out.rightX = rx;
  out.rightZ = rz;
  out.lateral = lateral;
  out.distance = Math.sqrt(bestDistSq);
  return out;
}

const scratchProgress: CircuitProgress = {
  s: 0,
  x: 0,
  z: 0,
  yaw: 0,
  tangentX: 0,
  tangentZ: 1,
  rightX: 1,
  rightZ: 0,
  lateral: 0,
  distance: 0,
};

export function progressAt(px: number, pz: number): CircuitProgress {
  return progressAtInto(px, pz, {
    s: 0,
    x: 0,
    z: 0,
    yaw: 0,
    tangentX: 0,
    tangentZ: 1,
    rightX: 1,
    rightZ: 0,
    lateral: 0,
    distance: 0,
  });
}

/** Sector (0..2) containing arc length s. */
export function sectorAt(s: number): number {
  const sWrapped = wrapCircuitS(s);
  return Math.min(2, Math.floor(sWrapped / CIRCUIT_SECTOR_LENGTH));
}

/** Start arc of a sector (0 => 0, 1 => L/3, 2 => 2L/3). */
export function sectorStartS(sector: number): number {
  const sec = Math.max(0, Math.min(CIRCUIT_SECTOR_COUNT - 1, Math.floor(sector)));
  return sec * CIRCUIT_SECTOR_LENGTH;
}

/** Pose helper that also returns grid/respawn world position for (s, lateral). */
export function offsetPose(s: number, lateral: number): CircuitPose {
  const p = poseAt(s);
  p.x += p.rightX * lateral;
  p.z += p.rightZ * lateral;
  return p;
}

export const CIRCUIT_SECTOR_GATE_S: readonly number[] = [
  CIRCUIT_SECTOR_LENGTH,
  CIRCUIT_SECTOR_LENGTH * 2,
];

export const CIRCUIT_FINISH_S = 0;

function buildGates(): readonly CircuitGate[] {
  const gates: CircuitGate[] = [];
  const finish = poseAt(0);
  gates.push({
    index: 0,
    kind: 'start-finish',
    sector: 0,
    s: 0,
    x: finish.x,
    z: finish.z,
    yaw: finish.yaw,
    tangentX: finish.tangentX,
    tangentZ: finish.tangentZ,
    halfWidth: CIRCUIT_CORRIDOR_HALF_WIDTH,
  });
  for (let i = 0; i < CIRCUIT_SECTOR_GATE_S.length; i++) {
    const s = CIRCUIT_SECTOR_GATE_S[i];
    const p = poseAt(s);
    gates.push({
      index: i + 1,
      kind: 'sector',
      sector: i + 1,
      s,
      x: p.x,
      z: p.z,
      yaw: p.yaw,
      tangentX: p.tangentX,
      tangentZ: p.tangentZ,
      halfWidth: CIRCUIT_CORRIDOR_HALF_WIDTH,
    });
  }
  return gates;
}

export const CIRCUIT_GATES: readonly CircuitGate[] = buildGates();

function buildGrid(): readonly CircuitGridSlot[] {
  const slots: CircuitGridSlot[] = [];
  for (let i = 0; i < CIRCUIT_MAX_GRID; i++) {
    const row = Math.floor(i / 2);
    const col = i % 2;
    const s = wrapCircuitS(-9 - row * 7.5 - col * 2.5);
    const lateral = col === 0 ? -2.6 : 2.6;
    const p = offsetPose(s, lateral);
    slots.push({ index: i, s, lateral, x: p.x, z: p.z, yaw: p.yaw });
  }
  return slots;
}

export const CIRCUIT_GRID_SLOTS: readonly CircuitGridSlot[] = buildGrid();

/** Asphalt surface elevation above y=0 (matches CIRCUIT_ASPHALT_LIFT). */
export const CIRCUIT_ASPHALT_ELEVATION = 0.06;

/** True when a point is inside the track + runoff corridor. */
export function withinCircuitCorridor(px: number, pz: number, margin = 0): boolean {
  const pr = progressAtInto(px, pz, scratchProgress);
  return pr.distance <= CIRCUIT_CORRIDOR_HALF_WIDTH + CIRCUIT_RUNOFF_WIDTH + margin;
}

/** Reusable scratch objects are intentionally not exported; callers pass their own. */
export const CIRCUIT_SCRATCH_POSE = scratchPose;
