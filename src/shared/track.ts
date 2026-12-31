/**
 * Shared track catalogue + geometry adapters (v0.9). One abstraction over the
 * closed Horizon Ring loop and the point-to-point Endless Highway sprint so
 * the multiplayer Worker, browser client and QA probes share identical rules.
 * Pure data/math: no three.js / DOM imports.
 */

import {
  CIRCUIT_ASPHALT_ELEVATION,
  CIRCUIT_CORRIDOR_HALF_WIDTH,
  CIRCUIT_GRID_SLOTS,
  CIRCUIT_LENGTH,
  CIRCUIT_MAX_GRID,
  CIRCUIT_RUNOFF_WIDTH,
  offsetPose,
  poseAtInto,
  progressAtInto,
  sectorAt,
  wrapCircuitS,
  type CircuitPose,
  type CircuitProgress,
} from './circuit-path';
import {
  ENDLESS_LANES,
  ENDLESS_ROAD_HALF,
  ENDLESS_STEP,
  endlessProgressAtInto,
  endlessRoadPoseAtInto,
  makeEndlessRoadPose,
  makeEndlessRoadProgress,
  type EndlessRoadPose,
} from './endless-path';

export type TrackId = 'ring' | 'highway';
export type TrackKind = 'loop' | 'point';

export const TRACK_IDS: readonly TrackId[] = ['ring', 'highway'];
export const RING_TRACK_ID: TrackId = 'ring';
export const HIGHWAY_TRACK_ID: TrackId = 'highway';

/** Selectable Endless Highway sprint lengths (m). */
export const HIGHWAY_DISTANCES: readonly number[] = [3000, 5000];
export const HIGHWAY_MIN_DISTANCE = 3000;
export const HIGHWAY_MAX_DISTANCE = 5000;
export const HIGHWAY_DEFAULT_DISTANCE = 3000;

export const TRACK_CORRIDOR_PADDING = 1.5;
export const TRACK_MAX_PLAYERS = CIRCUIT_MAX_GRID;
export const TRACK_GRID_SIZE = CIRCUIT_MAX_GRID;

export const TRACK_NAMES: Readonly<Record<TrackId, string>> = {
  ring: 'HORIZON RING',
  highway: 'ENDLESS HIGHWAY',
};

export const TRACK_KINDS: Readonly<Record<TrackId, TrackKind>> = {
  ring: 'loop',
  highway: 'point',
};

export function normalizeTrackId(value: unknown): TrackId {
  return value === 'highway' ? 'highway' : 'ring';
}

export function isTrackId(value: unknown): value is TrackId {
  return value === 'ring' || value === 'highway';
}

/** Snap a requested sprint distance to the closest offered option (3/5 km). */
export function clampHighwayDistance(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return HIGHWAY_DEFAULT_DISTANCE;
  let best = HIGHWAY_DISTANCES[0];
  let bestDiff = Math.abs(value - best);
  for (let i = 1; i < HIGHWAY_DISTANCES.length; i++) {
    const diff = Math.abs(value - HIGHWAY_DISTANCES[i]);
    if (diff < bestDiff) {
      best = HIGHWAY_DISTANCES[i];
      bestDiff = diff;
    }
  }
  return best;
}

export function trackKindOf(track: TrackId): TrackKind {
  return TRACK_KINDS[normalizeTrackId(track)];
}

export function isLoopTrack(track: TrackId): boolean {
  return trackKindOf(track) === 'loop';
}

/** Race distance in metres for a track config (laps come from RoomConfig.laps). */
export function trackLength(track: TrackId, distanceM = 0): number {
  return normalizeTrackId(track) === 'highway' ? clampHighwayDistance(distanceM) : CIRCUIT_LENGTH;
}

export interface TrackPose {
  s: number;
  x: number;
  /** Drive-surface elevation (asphalt/deck surface). */
  y: number;
  z: number;
  yaw: number;
  tangentX: number;
  tangentZ: number;
  rightX: number;
  rightZ: number;
}

export interface TrackProgress extends TrackPose {
  lateral: number;
  distance: number;
}

export interface TrackGridSlot {
  index: number;
  s: number;
  lateral: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
}

export function makeTrackPose(): TrackPose {
  return { s: 0, x: 0, y: 0, z: 0, yaw: 0, tangentX: 0, tangentZ: 1, rightX: 1, rightZ: 0 };
}

export function makeTrackProgress(): TrackProgress {
  return {
    s: 0,
    x: 0,
    y: 0,
    z: 0,
    yaw: 0,
    tangentX: 0,
    tangentZ: 1,
    rightX: 1,
    rightZ: 0,
    lateral: 0,
    distance: 0,
  };
}

const scratchCircuitPose: CircuitPose = {
  s: 0,
  x: 0,
  z: 0,
  yaw: 0,
  tangentX: 0,
  tangentZ: 1,
  rightX: 1,
  rightZ: 0,
};
const scratchCircuitProgress: CircuitProgress = {
  ...scratchCircuitPose,
  lateral: 0,
  distance: 0,
};
const scratchEndlessPose: EndlessRoadPose = makeEndlessRoadPose();
const scratchEndlessProgress = makeEndlessRoadProgress();

function copyCircuitPose(p: CircuitPose, out: TrackPose): TrackPose {
  out.s = p.s;
  out.x = p.x;
  out.y = CIRCUIT_ASPHALT_ELEVATION;
  out.z = p.z;
  out.yaw = p.yaw;
  out.tangentX = p.tangentX;
  out.tangentZ = p.tangentZ;
  out.rightX = p.rightX;
  out.rightZ = p.rightZ;
  return out;
}

/** Centreline pose at arc length s (ring wrapped; highway raw arc length). */
export function trackPoseAtInto(
  track: TrackId,
  distanceM: number,
  s: number,
  out: TrackPose,
): TrackPose {
  if (normalizeTrackId(track) === 'highway') {
    const p = endlessRoadPoseAtInto(s, 0, scratchEndlessPose);
    out.s = p.s;
    out.x = p.x;
    out.y = p.roadY;
    out.z = p.z;
    out.yaw = p.yaw;
    out.tangentX = p.tx;
    out.tangentZ = p.tz;
    out.rightX = p.rx;
    out.rightZ = p.rz;
    return out;
  }
  void distanceM;
  return copyCircuitPose(poseAtInto(s, scratchCircuitPose), out);
}

/** Pose offset laterally from the centreline (+ = right of travel). */
export function trackOffsetPoseInto(
  track: TrackId,
  distanceM: number,
  s: number,
  lateral: number,
  out: TrackPose,
): TrackPose {
  if (normalizeTrackId(track) === 'highway') {
    const p = endlessRoadPoseAtInto(s, lateral, scratchEndlessPose);
    out.s = p.s;
    out.x = p.x;
    out.y = p.roadY;
    out.z = p.z;
    out.yaw = p.yaw;
    out.tangentX = p.tx;
    out.tangentZ = p.tz;
    out.rightX = p.rx;
    out.rightZ = p.rz;
    return out;
  }
  void distanceM;
  const p = offsetPose(s, lateral);
  return copyCircuitPose(p, out);
}

export function trackPoseAt(
  track: TrackId,
  distanceM: number,
  s: number,
  out?: TrackPose,
): TrackPose {
  return trackPoseAtInto(track, distanceM, s, out ?? makeTrackPose());
}

export function trackOffsetPose(
  track: TrackId,
  distanceM: number,
  s: number,
  lateral: number,
  out?: TrackPose,
): TrackPose {
  return trackOffsetPoseInto(track, distanceM, s, lateral, out ?? makeTrackPose());
}

/**
 * Project a world point onto the track. `hintS` is the expected arc length
 * (used to bound the endless centreline scan; ignored for the ring loop).
 */
export function trackProgressAtInto(
  track: TrackId,
  distanceM: number,
  x: number,
  z: number,
  hintS: number,
  out: TrackProgress,
  scanMeters = 60,
): TrackProgress {
  if (normalizeTrackId(track) === 'highway') {
    const p = endlessProgressAtInto(x, z, hintS, scratchEndlessProgress, scanMeters);
    out.s = p.s;
    out.x = p.x;
    out.y = p.roadY;
    out.z = p.z;
    out.yaw = p.yaw;
    out.tangentX = p.tx;
    out.tangentZ = p.tz;
    out.rightX = p.rx;
    out.rightZ = p.rz;
    out.lateral = p.lateral;
    out.distance = p.distance;
    return out;
  }
  void distanceM;
  const p = progressAtInto(x, z, scratchCircuitProgress);
  copyCircuitPose(p, out);
  out.lateral = p.lateral;
  out.distance = p.distance;
  return out;
}

export function trackProgressAt(
  track: TrackId,
  distanceM: number,
  x: number,
  z: number,
  hintS = 0,
  out?: TrackProgress,
  scanMeters = 60,
): TrackProgress {
  return trackProgressAtInto(track, distanceM, x, z, hintS, out ?? makeTrackProgress(), scanMeters);
}

/** Signed forward delta along the track (shortest wrap for loops, linear for sprints). */
export function trackForwardDelta(
  track: TrackId,
  s0: number,
  s1: number,
  distanceM = 0,
): number {
  if (normalizeTrackId(track) === 'highway') {
    void distanceM;
    return s1 - s0;
  }
  const L = CIRCUIT_LENGTH;
  const d = wrapCircuitS(s1) - wrapCircuitS(s0);
  if (d > L * 0.5) return d - L;
  if (d < -L * 0.5) return d + L;
  return d;
}

/** Sector index 0..2 for HUD/snapshot display (sprints split the distance in thirds). */
export function trackSectorAt(track: TrackId, distanceM: number, s: number): number {
  if (normalizeTrackId(track) === 'highway') {
    const D = clampHighwayDistance(distanceM);
    if (!(D > 0) || !Number.isFinite(s)) return 0;
    const sec = Math.floor((Math.max(0, Math.min(D, s)) / D) * 3);
    return Math.max(0, Math.min(2, sec));
  }
  return sectorAt(s);
}

/** Corridor half-width for track-surface validation (asphalt + runoff/shoulder + padding). */
export function trackCorridorHalfWidth(track: TrackId): number {
  return normalizeTrackId(track) === 'highway'
    ? ENDLESS_ROAD_HALF + TRACK_CORRIDOR_PADDING
    : CIRCUIT_CORRIDOR_HALF_WIDTH + CIRCUIT_RUNOFF_WIDTH + TRACK_CORRIDOR_PADDING;
}

/** True when a world point is inside the track's racing corridor. */
export function trackWithinCorridor(
  track: TrackId,
  distanceM: number,
  x: number,
  z: number,
  hintS = 0,
  padding = TRACK_CORRIDOR_PADDING,
  scanMeters = 60,
): boolean {
  if (normalizeTrackId(track) === 'highway') {
    const p = endlessProgressAtInto(x, z, hintS, scratchEndlessProgress, scanMeters);
    return p.distance <= ENDLESS_ROAD_HALF + padding;
  }
  void distanceM;
  void hintS;
  const p = progressAtInto(x, z, scratchCircuitProgress);
  return p.distance <= CIRCUIT_CORRIDOR_HALF_WIDTH + CIRCUIT_RUNOFF_WIDTH + padding;
}

function buildHighwayGrid(): TrackGridSlot[] {
  const slots: TrackGridSlot[] = [];
  const pose = makeEndlessRoadPose();
  const laneA = ENDLESS_LANES[0];
  const laneB = ENDLESS_LANES[1] ?? laneA;
  for (let i = 0; i < TRACK_GRID_SIZE; i++) {
    const row = Math.floor(i / 2);
    const col = i % 2;
    const s = -8 - row * 7.5 - col * 2.5;
    const lateral = col === 0 ? laneA : laneB;
    endlessRoadPoseAtInto(s, lateral, pose);
    slots.push({
      index: i,
      s,
      lateral,
      x: pose.x,
      y: pose.roadY,
      z: pose.z,
      yaw: pose.yaw,
    });
  }
  return slots;
}

export const HIGHWAY_GRID_SLOTS: readonly TrackGridSlot[] = buildHighwayGrid();

function buildRingGrid(): TrackGridSlot[] {
  const slots: TrackGridSlot[] = [];
  for (let i = 0; i < CIRCUIT_GRID_SLOTS.length; i++) {
    const g = CIRCUIT_GRID_SLOTS[i];
    slots.push({
      index: g.index,
      s: g.s,
      lateral: g.lateral,
      x: g.x,
      y: CIRCUIT_ASPHALT_ELEVATION,
      z: g.z,
      yaw: g.yaw,
    });
  }
  return slots;
}

export const RING_GRID_SLOTS: readonly TrackGridSlot[] = buildRingGrid();

export function trackGridSlots(track: TrackId, distanceM = 0): readonly TrackGridSlot[] {
  void distanceM;
  return normalizeTrackId(track) === 'highway' ? HIGHWAY_GRID_SLOTS : RING_GRID_SLOTS;
}

/** Grid start arc length for a seat rank (matches worker gridSlot ordering). */
export function trackGridSlot(track: TrackId, distanceM: number, rank: number): TrackGridSlot {
  const slots = trackGridSlots(track, distanceM);
  const idx = ((Math.trunc(rank) % slots.length) + slots.length) % slots.length;
  return slots[idx];
}

/** Selectable lane candidates for respawn placement on the highway. */
export function highwayLaneCandidates(): number[] {
  const half = ENDLESS_ROAD_HALF - 1.1;
  const out: number[] = [];
  for (let i = 0; i < ENDLESS_LANES.length; i++) {
    if (ENDLESS_LANES[i] <= half) out.push(ENDLESS_LANES[i]);
  }
  // Centreline + oncoming lanes (empty in sprint mode) as fallbacks.
  out.push(0);
  for (let i = 0; i < ENDLESS_LANES.length; i++) {
    const v = -ENDLESS_LANES[i];
    if (-v <= half) out.push(v);
  }
  return out;
}

/** Snap an arc length to a sprint grid step (used by QA/probes). */
export const HIGHWAY_STEP = ENDLESS_STEP;
