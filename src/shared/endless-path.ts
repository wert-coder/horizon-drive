/**
 * Pure geometric core of the Endless Highway: deterministic infinite
 * centreline (curvature-integrated canonical pages), elevation/bridge profile,
 * road-surface height and progress queries. Dependency-free so the single-
 * player EndlessDrive world, the multiplayer Worker and QA probes all share
 * the exact same path.
 *
 * Heading convention matches the game: forward = (sin heading, cos heading),
 * right = (cos heading, -sin heading). Lateral offsets are positive to the
 * right of travel. Elevation `y` on samples is the grounded centreline; the
 * drive surface adds `bridgeLift(s) + ROAD_LIFT`.
 */

import type { RoadProfile } from './road-profile';
import { profileFor } from './road-profile';
import { endlessFeatureLift, endlessRoadCurvature } from './road-character';

/**
 * Canonical curvature field. The formula lives in `road-character.ts` (RC-03)
 * so the seeded feature deck validates against the exact same field with no
 * import cycle; re-exported here for the centreline integrator and existing
 * `roadCurvature` consumers.
 */
export const roadCurvature = endlessRoadCurvature;

export const ENDLESS_STEP = 3;
export const ENDLESS_ROAD_WIDTH = 20;
export const ENDLESS_ROAD_HALF = ENDLESS_ROAD_WIDTH * 0.5;
export const ENDLESS_ROAD_LIFT = 0.06;
export const ENDLESS_MAX_GRADE = 0.055;
export const ENDLESS_ROAD_SMOOTH = 0.045;

export const BRIDGE_PERIOD = 1600;
export const BRIDGE_PHASE = 760;
export const BRIDGE_RAMP = 210;
export const BRIDGE_DECK = 260;
export const BRIDGE_SPAN = BRIDGE_RAMP * 2 + BRIDGE_DECK;
export const BRIDGE_HEIGHT = 13;
export const BRIDGE_DIP = 4.6;
export const BRIDGE_HALF_SPAN = ENDLESS_ROAD_HALF + 2.35;

/** Canonical centreline page size in samples (shared cache pages). */
export const CANON_PAGE = 512;

/** Canonical endless highway profile (3 lanes each way at ±2.08/±5.25/±8.42). */
export const ENDLESS_PROFILE: RoadProfile = profileFor('highway', ENDLESS_ROAD_WIDTH);
/** Lane centres on the right-hand (player travel) side of the centreline. */
export const ENDLESS_LANES: readonly number[] = ENDLESS_PROFILE.laneCentersByDir;
/** Default player lane: inner lane next to the median, matching paint. */
export const ENDLESS_START_LATERAL = ENDLESS_LANES[0];

// ------------------------------------------------------------ scalar helpers

export const clamp = (v: number, lo: number, hi: number): number =>
  v < lo ? lo : v > hi ? hi : v;
export const finite = (v: number, fallback = 0): number =>
  Number.isFinite(v) ? v : fallback;
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
export const wrapAngle = (a: number): number => {
  let x = a;
  while (x > Math.PI) x -= Math.PI * 2;
  while (x < -Math.PI) x += Math.PI * 2;
  return x;
};
export const smoothstep = (a: number, b: number, x: number): number => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

/** Deterministic 0..1 hash for scenery placement. */
export function hash2(ix: number, iz: number): number {
  let h = Math.imul(ix | 0, 374761393) + Math.imul(iz | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export function hash3(ix: number, iz: number, k: number): number {
  return hash2(ix + Math.imul(k, 1013), iz - Math.imul(k, 3571));
}

export function valueNoise(x: number, z: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const u = fx * fx * (3 - 2 * fx);
  const v = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz);
  const b = hash2(ix + 1, iz);
  const c = hash2(ix, iz + 1);
  const d = hash2(ix + 1, iz + 1);
  const top = a + (b - a) * u;
  const bot = c + (d - c) * u;
  return top + (bot - top) * v;
}

export function fbm(x: number, z: number, octaves: number): number {
  let amp = 0.5;
  let freq = 1;
  let sum = 0;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += (valueNoise(x * freq, z * freq) * 2 - 1) * amp;
    norm += amp;
    amp *= 0.5;
    freq *= 2.03;
  }
  return norm > 0 ? sum / norm : 0;
}

/** Rolling hills, a little ridge lift and fine surface detail. */
export function landHeight(x: number, z: number): number {
  const broad = fbm(x * 0.00105 + 13.7, z * 0.00105 - 7.3, 4);
  const mid = fbm(x * 0.0042 - 4.1, z * 0.0042 + 9.2, 3);
  const fine = fbm(x * 0.017 + 2.2, z * 0.017 - 1.8, 2);
  const ridge = 1 - Math.abs(fbm(x * 0.0016 + 31.1, z * 0.0016 - 17.7, 3));
  const lift = Math.max(0, ridge - 0.62);
  return broad * 24 + mid * 6 + fine * 0.9 + lift * lift * 260;
}

/**
 * Curvature (1/m) as a function of arc length. Long straights + sweepers.
 * The canonical implementation is `endlessRoadCurvature` in
 * `./road-character` (re-exported above as `roadCurvature`).
 */

/** Signed bridge lift (meters above the grounded centreline) at arc length s. */
export function bridgeLift(s: number): number {
  const d = (((s - BRIDGE_PHASE) % BRIDGE_PERIOD) + BRIDGE_PERIOD) % BRIDGE_PERIOD;
  if (d >= BRIDGE_SPAN) return 0;
  if (d < BRIDGE_RAMP) return BRIDGE_HEIGHT * smoothstep(0, BRIDGE_RAMP, d);
  if (d < BRIDGE_RAMP + BRIDGE_DECK) return BRIDGE_HEIGHT;
  return BRIDGE_HEIGHT * (1 - smoothstep(BRIDGE_RAMP + BRIDGE_DECK, BRIDGE_SPAN, d));
}

/** Valley pressed into the terrain strip beneath a bridge deck. */
export function bridgeDip(s: number, lateral: number): number {
  const lift = bridgeLift(s);
  if (lift <= 0.1) return 0;
  const depth = BRIDGE_DIP * smoothstep(0, 5.5, lift);
  const fade = 1 - smoothstep(26, 92, lateral);
  return depth * fade;
}

/**
 * Total vertical lift of the shared path at arc `s`: the pre-existing viaduct
 * `bridgeLift` plus, only when explicitly opted in, the RC-03 seeded feature
 * deck. The multiplayer sprint and every shared track/race-rules query call
 * the pose helpers WITHOUT the opt-in, so they stay on the flat/bridge-only
 * path (no protocol, worker or race-rules change). The solo EndlessDrive
 * world applies the deck itself through its own gated accessor.
 */
export function endlessPathLift(s: number, verticalFeatures = false): number {
  return bridgeLift(s) + (verticalFeatures ? endlessFeatureLift(s) : 0);
}

/** Opt-in pose/progress options for the shared Endless path queries. */
export interface EndlessPathPoseOptions {
  /** Include the RC-03 seeded feature deck (default false = MP-flat). */
  verticalFeatures?: boolean;
}

// --------------------------------------------------------- canonical centreline

export interface EndlessCenterSample {
  x: number;
  y: number;
  z: number;
  heading: number;
  s: number;
}

export interface EndlessPoseSample {
  x: number;
  y: number;
  z: number;
  heading: number;
  s: number;
  tx: number;
  tz: number;
  rx: number;
  rz: number;
}

/** Save anchor: a centreline sample the next session can weld onto. */
export interface EndlessAnchor {
  x: number;
  y: number;
  z: number;
  heading: number;
  s: number;
}

export interface EndlessProgress {
  s: number;
  lateral: number;
  anchor: EndlessAnchor;
}

/** World pose at arc length/lateral on the drive surface (grid/respawn/HUD). */
export interface EndlessRoadPose extends EndlessPoseSample {
  yaw: number;
  lateral: number;
  /** Drive-surface elevation (ground + bridge lift + asphalt lift). */
  roadY: number;
}

/** World point projected onto the endless centreline. */
export interface EndlessRoadProgress extends EndlessPoseSample {
  lateral: number;
  distance: number;
  yaw: number;
  /** Drive-surface elevation at the projected arc length. */
  roadY: number;
}

const canonicalPages = new Map<number, EndlessCenterSample[]>();

function stepCenterForward(cur: EndlessCenterSample): EndlessCenterSample {
  const s = cur.s + ENDLESS_STEP;
  const heading = cur.heading + roadCurvature(s - ENDLESS_STEP * 0.5) * ENDLESS_STEP;
  const x = cur.x + Math.sin(heading) * ENDLESS_STEP;
  const z = cur.z + Math.cos(heading) * ENDLESS_STEP;
  const target = landHeight(x, z);
  let y = cur.y + (target - cur.y) * ENDLESS_ROAD_SMOOTH;
  y = clamp(y, cur.y - ENDLESS_MAX_GRADE * ENDLESS_STEP, cur.y + ENDLESS_MAX_GRADE * ENDLESS_STEP);
  return { x, y, z, heading, s };
}

function stepCenterBackward(cur: EndlessCenterSample): EndlessCenterSample {
  const s = cur.s - ENDLESS_STEP;
  const heading = cur.heading - roadCurvature(s + ENDLESS_STEP * 0.5) * ENDLESS_STEP;
  const x = cur.x - Math.sin(heading) * ENDLESS_STEP;
  const z = cur.z - Math.cos(heading) * ENDLESS_STEP;
  const target = landHeight(x, z);
  let y = cur.y + (target - cur.y) * ENDLESS_ROAD_SMOOTH;
  y = clamp(y, cur.y - ENDLESS_MAX_GRADE * ENDLESS_STEP, cur.y + ENDLESS_MAX_GRADE * ENDLESS_STEP);
  return { x, y, z, heading, s };
}

function canonicalPage(page: number): EndlessCenterSample[] {
  const cached = canonicalPages.get(page);
  if (cached) return cached;
  const out: EndlessCenterSample[] = new Array(CANON_PAGE);
  if (page === 0) {
    let cur: EndlessCenterSample = { x: 0, y: landHeight(0, 0), z: 0, heading: 0, s: 0 };
    out[0] = cur;
    for (let i = 1; i < CANON_PAGE; i++) {
      cur = stepCenterForward(cur);
      out[i] = cur;
    }
  } else if (page > 0) {
    const prev = canonicalPage(page - 1);
    let cur = prev[CANON_PAGE - 1];
    for (let i = 0; i < CANON_PAGE; i++) {
      cur = stepCenterForward(cur);
      out[i] = cur;
    }
  } else {
    const next = canonicalPage(page + 1);
    let cur = next[0];
    for (let i = CANON_PAGE - 1; i >= 0; i--) {
      cur = stepCenterBackward(cur);
      out[i] = cur;
    }
  }
  canonicalPages.set(page, out);
  return out;
}

/** Canonical sample at grid index (arc length `index * STEP`). */
export function canonicalSample(index: number): EndlessCenterSample {
  const page = Math.floor(index / CANON_PAGE);
  return canonicalPage(page)[index - page * CANON_PAGE];
}

/** Interpolated centreline pose at any arc length (allocation-free). */
export function endlessPoseAtInto(s: number, out: EndlessPoseSample): EndlessPoseSample {
  const f = s / ENDLESS_STEP;
  const i0 = Math.floor(f);
  const t = f - i0;
  const a = canonicalSample(i0);
  if (t <= 1e-9) {
    out.x = a.x;
    out.y = a.y;
    out.z = a.z;
    out.heading = a.heading;
    out.s = s;
  } else {
    const b = canonicalSample(i0 + 1);
    out.x = a.x + (b.x - a.x) * t;
    out.y = a.y + (b.y - a.y) * t;
    out.z = a.z + (b.z - a.z) * t;
    out.heading = a.heading + (b.heading - a.heading) * t;
    out.s = s;
  }
  out.tx = Math.sin(out.heading);
  out.tz = Math.cos(out.heading);
  out.rx = out.tz;
  out.rz = -out.tx;
  return out;
}

export function makeEndlessPoseSample(): EndlessPoseSample {
  return { x: 0, y: 0, z: 0, heading: 0, s: 0, tx: 0, tz: 1, rx: 1, rz: 0 };
}

export function makeEndlessRoadPose(): EndlessRoadPose {
  return {
    x: 0,
    y: 0,
    z: 0,
    heading: 0,
    s: 0,
    tx: 0,
    tz: 1,
    rx: 1,
    rz: 0,
    yaw: 0,
    lateral: 0,
    roadY: 0,
  };
}

export function makeEndlessRoadProgress(): EndlessRoadProgress {
  return {
    x: 0,
    y: 0,
    z: 0,
    heading: 0,
    s: 0,
    tx: 0,
    tz: 1,
    rx: 1,
    rz: 0,
    lateral: 0,
    distance: 0,
    yaw: 0,
    roadY: 0,
  };
}

const scratchPose: EndlessPoseSample = makeEndlessPoseSample();

/** Pose on the drive surface at (s, lateral): grid slots, respawns, placement. */
export function endlessRoadPoseAtInto(
  s: number,
  lateral: number,
  out: EndlessRoadPose,
  options?: EndlessPathPoseOptions,
): EndlessRoadPose {
  const p = endlessPoseAtInto(s, scratchPose);
  const roadY = p.y + endlessPathLift(s, options?.verticalFeatures === true) + ENDLESS_ROAD_LIFT;
  out.s = s;
  out.lateral = lateral;
  out.heading = p.heading;
  out.tx = p.tx;
  out.tz = p.tz;
  out.rx = p.rx;
  out.rz = p.rz;
  out.x = p.x + p.rx * lateral;
  out.y = p.y;
  out.z = p.z + p.rz * lateral;
  out.yaw = Math.atan2(p.tx, p.tz);
  out.roadY = roadY;
  return out;
}

/** Allocation-free variant for callers that own the output record. */
export function endlessRoadPoseAt(
  s: number,
  lateral: number,
  out?: EndlessRoadPose,
  options?: EndlessPathPoseOptions,
): EndlessRoadPose {
  return endlessRoadPoseAtInto(s, lateral, out ?? makeEndlessRoadPose(), options);
}

/**
 * Project a world point onto the endless centreline near `hintS`. Scans
 * `scanMeters` either side of the hint (clamped to >= 1 sample) so a single
 * call stays cheap while covering any plausible per-sample pose budget.
 */
export function endlessProgressAtInto(
  x: number,
  z: number,
  hintS: number,
  out: EndlessRoadProgress,
  scanMeters = 45,
  options?: EndlessPathPoseOptions,
): EndlessRoadProgress {
  const center = Math.round((Number.isFinite(hintS) ? hintS : 0) / ENDLESS_STEP);
  const span = Math.max(2, Math.ceil(scanMeters / ENDLESS_STEP));
  let bestDistSq = Infinity;
  let bestI = center - span;
  let bestT = 0;
  let bestQx = 0;
  let bestQz = 0;
  let bestY = 0;
  let bestHeading = 0;
  for (let i = center - span; i <= center + span; i++) {
    const a = canonicalSample(i);
    const b = canonicalSample(i + 1);
    const abx = b.x - a.x;
    const abz = b.z - a.z;
    const lenSq = abx * abx + abz * abz;
    let t = lenSq > 1e-12 ? ((x - a.x) * abx + (z - a.z) * abz) / lenSq : 0;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    const qx = a.x + abx * t;
    const qz = a.z + abz * t;
    const dx = x - qx;
    const dz = z - qz;
    const dSq = dx * dx + dz * dz;
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestI = i;
      bestT = t;
      bestQx = qx;
      bestQz = qz;
      bestY = a.y + (b.y - a.y) * t;
      bestHeading = a.heading + (b.heading - a.heading) * t;
    }
  }
  const s = (bestI + bestT) * ENDLESS_STEP;
  const tx = Math.sin(bestHeading);
  const tz = Math.cos(bestHeading);
  const rx = tz;
  const rz = -tx;
  const lateral = (x - bestQx) * rx + (z - bestQz) * rz;
  out.s = s;
  out.x = bestQx;
  out.y = bestY;
  out.z = bestQz;
  out.heading = bestHeading;
  out.tx = tx;
  out.tz = tz;
  out.rx = rx;
  out.rz = rz;
  out.yaw = Math.atan2(tx, tz);
  out.lateral = lateral;
  out.distance = Math.sqrt(bestDistSq);
  out.roadY = bestY + endlessPathLift(s, options?.verticalFeatures === true) + ENDLESS_ROAD_LIFT;
  return out;
}

export function endlessProgressAt(
  x: number,
  z: number,
  hintS: number,
  scanMeters = 45,
  out?: EndlessRoadProgress,
  options?: EndlessPathPoseOptions,
): EndlessRoadProgress {
  return endlessProgressAtInto(
    x,
    z,
    hintS,
    out ?? makeEndlessRoadProgress(),
    scanMeters,
    options,
  );
}
