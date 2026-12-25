/**
 * Shared road section / lane profile. Single source of truth for lane
 * counts, lane centres, shoulder/curb/barrier/bridge dimensions and paint
 * rules. Pure data and math only (no three.js / DOM).
 */

export type RoadKind = 'highway' | 'mountain' | 'town' | 'valley' | 'connector' | 'circuit';

export type CenterPaint = 'dashed-white' | 'double-yellow' | 'median' | 'none';
export type LaneDividerPaint = 'dashed-white' | 'solid-white' | 'none';

export interface CurbSpec {
  /** Width of the raised curb strip (m). */
  width: number;
  /** Height above the asphalt (m). */
  height: number;
}

export interface BarrierSpec {
  /** Lateral offset beyond the paved edge to the barrier centreline (m). */
  offsetFromEdge: number;
  kind: 'guardrail' | 'wall';
  /** Height above the pavement (m). */
  height: number;
  /** Visual/collider thickness (m). */
  thickness: number;
}

export interface MedianSpec {
  width: number;
  height: number;
  kind: 'barrier' | 'painted';
}

export interface BridgeSpec {
  /** Half-width of the bridge fascia/deck from the centreline (m). */
  fasciaHalfWidth: number;
  /** Deck top lift above the ground profile (m). */
  deckLift: number;
}

export interface RoadProfile {
  kind: RoadKind;
  /** Full paved width (m). */
  width: number;
  /** Paved margin from edge to the first lane edge line (m). */
  edgeMargin: number;
  lanesPerDir: number;
  laneCount: number;
  laneWidth: number;
  /** All lane centre offsets across the full width, from -half to +half (m). */
  laneCenters: readonly number[];
  /** Right-side (positive) lane centre offsets for one direction of travel (m). */
  laneCentersByDir: readonly number[];
  /** Interior lane-line offsets across the full width (m). */
  dividers: readonly number[];
  paint: {
    center: CenterPaint;
    laneDivider: LaneDividerPaint;
  };
  shoulderWidth: number;
  shoulderLift: number;
  curb?: CurbSpec;
  barrier?: BarrierSpec;
  median?: MedianSpec;
  bridge?: BridgeSpec;
}

export interface ProfileInput {
  kind: RoadKind;
  width: number;
}

function buildTwoLane(kind: RoadKind, width: number, edgeMargin: number): RoadProfile {
  const usable = Math.max(0, width - edgeMargin * 2);
  const laneWidth = usable * 0.5;
  const laneCenters = [-usable * 0.25, usable * 0.25];
  return {
    kind,
    width,
    edgeMargin,
    lanesPerDir: 1,
    laneCount: 2,
    laneWidth,
    laneCenters,
    laneCentersByDir: [usable * 0.25],
    dividers: [0],
    paint: {
      center: kind === 'mountain' ? 'double-yellow' : 'dashed-white',
      laneDivider: 'dashed-white',
    },
    shoulderWidth: 2.4,
    shoulderLift: 0.03,
  };
}

function buildHighway(width: number): RoadProfile {
  const edgeMargin = 0.5;
  const half = width * 0.5;
  const laneCount = Math.max(4, 2 * Math.round(width / 7));
  const usable = Math.max(0, width - edgeMargin * 2);
  const laneWidth = usable / laneCount;
  const laneCenters: number[] = [];
  const dividers: number[] = [];
  for (let i = 0; i < laneCount; i++) {
    laneCenters.push(-half + edgeMargin + (i + 0.5) * laneWidth);
    if (i > 0) dividers.push(-half + edgeMargin + i * laneWidth);
  }
  const lanesPerDir = Math.floor(laneCount / 2);
  const laneCentersByDir: number[] = [];
  for (let i = lanesPerDir; i < laneCount; i++) {
    laneCentersByDir.push(laneCenters[i]);
  }
  return {
    kind: 'highway',
    width,
    edgeMargin,
    lanesPerDir,
    laneCount,
    laneWidth,
    laneCenters,
    laneCentersByDir,
    dividers,
    paint: {
      center: 'median',
      laneDivider: 'dashed-white',
    },
    shoulderWidth: 2.5,
    shoulderLift: 0.04,
    barrier: {
      offsetFromEdge: 2.3,
      kind: 'guardrail',
      height: 0.86,
      thickness: 0.08,
    },
    median: {
      width: 0.6,
      height: 0.8,
      kind: 'barrier',
    },
  };
}

function buildTown(width: number): RoadProfile {
  const p = buildTwoLane('town', width, 0.35);
  p.shoulderWidth = 1.2;
  p.shoulderLift = 0.03;
  p.curb = { width: 0.35, height: 0.13 };
  return p;
}

function buildMountain(width: number): RoadProfile {
  const p = buildTwoLane('mountain', width, 0.4);
  p.shoulderWidth = 2.0;
  p.shoulderLift = 0.03;
  p.barrier = {
    offsetFromEdge: 2.3,
    kind: 'guardrail',
    height: 0.86,
    thickness: 0.08,
  };
  return p;
}

function buildValley(width: number): RoadProfile {
  const p = buildTwoLane('valley', width, 0.4);
  p.shoulderWidth = 2.0;
  p.shoulderLift = 0.03;
  p.barrier = {
    offsetFromEdge: 2.3,
    kind: 'guardrail',
    height: 0.86,
    thickness: 0.08,
  };
  return p;
}

function buildConnector(width: number): RoadProfile {
  const p = buildTwoLane('connector', width, 0.4);
  p.shoulderWidth = 1.8;
  p.shoulderLift = 0.03;
  return p;
}

function buildCircuit(width: number): RoadProfile {
  const edgeMargin = 0.25;
  const half = width * 0.5;
  const usable = Math.max(0, width - edgeMargin * 2);
  const laneCount = 2;
  const laneWidth = usable / laneCount;
  const laneCenters = [-half + edgeMargin + 0.5 * laneWidth, -half + edgeMargin + 1.5 * laneWidth];
  return {
    kind: 'circuit',
    width,
    edgeMargin,
    lanesPerDir: 1,
    laneCount,
    laneWidth,
    laneCenters,
    laneCentersByDir: [laneCenters[1]],
    dividers: [],
    paint: {
      center: 'none',
      laneDivider: 'none',
    },
    shoulderWidth: 2.5,
    shoulderLift: 0.03,
    barrier: {
      offsetFromEdge: 2.5,
      kind: 'wall',
      height: 0.9,
      thickness: 0.35,
    },
  };
}

export const CIRCUIT_WIDTH = 14;

/** Build the canonical profile for a road kind/width. */
export function profileFor(kind: RoadKind, width: number): RoadProfile {
  switch (kind) {
    case 'highway':
      return buildHighway(width);
    case 'mountain':
      return buildMountain(width);
    case 'town':
      return buildTown(width);
    case 'valley':
      return buildValley(width);
    case 'connector':
      return buildConnector(width);
    case 'circuit':
      return buildCircuit(width);
  }
}

/** Infer a road kind from the spline id/width used by the static world. */
export function roadKindOfId(id: string, width: number): RoadKind {
  if (id === 'highway') return 'highway';
  if (id === 'mountain') return 'mountain';
  if (id === 'town') return 'town';
  if (id === 'valley') return 'valley';
  if (id.startsWith('connector')) return 'connector';
  if (id.includes('circuit')) return 'circuit';
  if (width >= 20) return 'highway';
  return 'valley';
}

export function profileForRoad(id: string, width: number): RoadProfile {
  return profileFor(roadKindOfId(id, width), width);
}

/** Signed lateral offset of a direction-relative lane centre from the centreline. */
export function laneCenterOf(profile: RoadProfile, laneIndex: number, dir: 1 | -1): number {
  const n = profile.laneCentersByDir.length;
  if (n === 0) return 0;
  const idx = ((laneIndex % n) + n) % n;
  return profile.laneCentersByDir[idx] * dir;
}

/** Maximum safe offset from lane centre before touching a lane line (m). */
export function safeLaneMargin(profile: RoadProfile, halfWidth: number): number {
  return Math.max(0.05, profile.laneWidth * 0.5 - halfWidth - 0.12);
}

/** Distance from the centerline to the visible barrier centreline (m). */
export function barrierOffset(profile: RoadProfile): number | null {
  if (!profile.barrier) return null;
  return profile.width * 0.5 + profile.barrier.offsetFromEdge;
}

/** Inner face of the barrier from the centerline (m). */
export function barrierFaceOffset(profile: RoadProfile): number | null {
  if (!profile.barrier) return null;
  return barrierOffset(profile)! - profile.barrier.thickness * 0.5;
}
