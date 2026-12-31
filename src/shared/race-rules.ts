/**
 * Pure race / Time Trial rules shared by solo Time Trial, the multiplayer
 * Worker and QA probes. No three.js / DOM imports.
 *
 * Coordinates are arc length `s` around the Horizon Ring centreline plus a
 * lateral offset (+ = right of travel). Gates are passed in fixed order:
 *   sector 1 (L/3) → sector 2 (2L/3) → finish/start (0 = L)
 * A lap only counts when every sector gate was crossed in order, which rejects
 * shortcuts across the infield.
 */

import {
  CIRCUIT_ASPHALT_ELEVATION,
  CIRCUIT_CORRIDOR_HALF_WIDTH,
  CIRCUIT_LENGTH,
  CIRCUIT_MAX_GRID,
  CIRCUIT_RUNOFF_WIDTH,
  CIRCUIT_SECTOR_COUNT,
  CIRCUIT_SECTOR_LENGTH,
  CIRCUIT_TRACK_WIDTH,
  offsetPose,
  poseAtInto,
  progressAtInto,
  sectorAt,
  sectorStartS,
  wrapCircuitS,
} from './circuit-path';

import type { CircuitPose, CircuitProgress } from './circuit-path';
import {
  highwayLaneCandidates,
  isLoopTrack,
  normalizeTrackId,
  trackForwardDelta,
  trackLength,
  trackOffsetPoseInto,
  trackPoseAtInto,
  trackProgressAtInto,
  trackSectorAt,
  trackWithinCorridor,
  type TrackId,
  type TrackPose,
  type TrackProgress,
} from './track';
import {
  computeImpactDamage,
  directionFromLocalContact,
  type ImpactDirection,
} from './damage-rules';

/* Reusable scratch targets: hot-path progress/heading updates stay allocation-free. */
const scratchProgress: TrackProgress = {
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
const scratchPose: TrackPose = {
  s: 0,
  x: 0,
  y: 0,
  z: 0,
  yaw: 0,
  tangentX: 0,
  tangentZ: 1,
  rightX: 1,
  rightZ: 0,
};
const scratchRespawnPose: TrackPose = {
  s: 0,
  x: 0,
  y: 0,
  z: 0,
  yaw: 0,
  tangentX: 0,
  tangentZ: 1,
  rightX: 1,
  rightZ: 0,
};
const scratchProgressEvents: RaceEventType[] = [];

export const RACE_RULES = {
  minLaps: 2,
  maxLaps: 5,
  defaultLaps: 3,
  maxPlayers: CIRCUIT_MAX_GRID,
  countdownSeconds: 4,
  /** Reconnect window before an absent racer is marked abandoned. */
  reconnectGraceSeconds: 15,
  /** After the winner finishes, remaining racers have this long to finish. */
  finishTimeoutSeconds: 60,
  /** Heading dot(track tangent) below this counts as wrong-way. */
  wrongWayDot: -0.35,
  /** Continuous wrong-way time before the warning shows (s). */
  wrongWaySeconds: 1.2,
  /** Wreck beat before the multiplayer auto-respawn fires (s). */
  wreckBeatSeconds: 1.6,
  /** Upstream respawn distance along the circuit (m). */
  respawnBackMeters: 14,
  /** Never respawn earlier than this far after the current sector start (m). */
  respawnSectorMargin: 4,
  /** HP restored on multiplayer respawn as a fraction of max HP. */
  respawnHpFraction: 0.6,
  /** Boost restored on multiplayer respawn as a fraction of reserve. */
  respawnBoostFraction: 0.5,
  /** Invulnerability/ghost window after respawn (s). */
  respawnInvulnSeconds: 1.5,
  /** Plausibility cap for forward progress in a single update (m). */
  maxForwardStepMeters: 34,
  /** Lateral padding allowed on top of asphalt + runoff before off-track. */
  corridorPadding: 1.5,
} as const;

export function clampLaps(laps: number): number {
  if (!Number.isFinite(laps)) return RACE_RULES.defaultLaps;
  return Math.max(RACE_RULES.minLaps, Math.min(RACE_RULES.maxLaps, Math.round(laps)));
}

/** Signed shortest forward delta from s0 to s1 on the closed loop (m). */
export function forwardDelta(s0: number, s1: number, length = CIRCUIT_LENGTH): number {
  const d = wrapCircuitS(s1) - wrapCircuitS(s0);
  if (d > length * 0.5) return d - length;
  if (d < -length * 0.5) return d + length;
  return d;
}

/** True when travelling forward from prevS to s passes gateS (mod length). */
export function crossedGate(prevS: number, s: number, gateS: number, length = CIRCUIT_LENGTH): boolean {
  const d = forwardDelta(prevS, s, length);
  if (d <= 0) return false;
  const toGate = wrapCircuitS(gateS - wrapCircuitS(prevS));
  const dist = toGate === 0 ? 0 : toGate;
  return dist <= d + 1e-6;
}

export const RACE_GATE_S: readonly number[] = [
  CIRCUIT_SECTOR_LENGTH,
  CIRCUIT_SECTOR_LENGTH * 2,
  0,
];

export type RaceEventType = 'start' | 'sector' | 'lap' | 'finish' | 'invalid' | 'round';

export interface RacerProgress {
  /** Track this progress machine runs on (v0.9 multi-track). */
  track: TrackId;
  /** Sprint distance in metres for point-to-point tracks (0 on loops). */
  distanceM: number;
  totalLaps: number;
  /** Current arc length (m; wrapped for loops, raw for sprints). */
  s: number;
  /** Previous accepted arc length for crossing tests. */
  prevS: number;
  /** Displayed lap, 1..totalLaps. */
  lap: number;
  /** 0 = sector 1 gate, 1 = sector 2 gate, 2 = finish line. */
  nextGate: number;
  /** Current sector 0..2 derived from s. */
  sector: number;
  /** Accumulated plausible forward distance since the green light (m). */
  distance: number;
  /** True once the start line has been crossed from the grid. */
  started: boolean;
  finished: boolean;
  /** Race clock time at finish (s), or 0. */
  finishTime: number;
  /** Race clock time when the current lap started (s). */
  lapStartTime: number;
  lastLap: number | null;
  bestLap: number | null;
  lapTimes: number[];
  wrongWayTimer: number;
  wrongWay: boolean;
  /** Number of rejected (implausible) progress jumps. */
  rejectedSteps: number;
  /** Number of auto-respawns (multiplayer). */
  respawnCount: number;
  /** Latest events emitted by `advanceRacerProgress`. */
  events: RaceEventType[];
  /** Last lap time recorded (only valid when events includes 'lap'). */
  lastEventLapTime: number;
  /** Driver id/name for standings output. */
  id: string;
  name: string;
}

export function createRacerProgress(
  s: number,
  totalLaps: number,
  id = '',
  name = '',
  track: TrackId = 'ring',
  distanceM = 0,
): RacerProgress {
  const trackId = normalizeTrackId(track);
  const loop = isLoopTrack(trackId);
  const startS = Number.isFinite(s) ? (loop ? wrapCircuitS(s) : s) : 0;
  const sprintM = loop ? 0 : trackLength(trackId, distanceM);
  return {
    track: trackId,
    distanceM: sprintM,
    totalLaps: loop ? clampLaps(totalLaps) : 1,
    s: startS,
    prevS: startS,
    lap: 1,
    nextGate: 0,
    sector: trackSectorAt(trackId, sprintM, startS),
    distance: 0,
    started: false,
    finished: false,
    finishTime: 0,
    lapStartTime: 0,
    lastLap: null,
    bestLap: null,
    lapTimes: [],
    wrongWayTimer: 0,
    wrongWay: false,
    rejectedSteps: 0,
    respawnCount: 0,
    events: [],
    lastEventLapTime: 0,
    id,
    name,
  };
}

function alreadySectorReady(p: RacerProgress): boolean {
  return p.nextGate >= 0 && p.nextGate <= RACE_GATE_S.length;
}

/**
 * Feed a new world pose/progress into the racer state. `now` is the race clock
 * (seconds since green). Mutates `p` and fills `p.events` with what happened.
 * Plausibility: a single forward step faster than `maxForwardStepMeters` is
 * rejected (shortcut/teleport) and neither gates nor distance advance.
 */
export function advanceRacerProgress(
  p: RacerProgress,
  poseX: number,
  poseZ: number,
  now: number,
  outEvents?: RaceEventType[],
): RacerProgress {
  const ev = outEvents ?? p.events;
  ev.length = 0;
  p.events = ev;
  p.lastEventLapTime = 0;
  if (p.finished) return p;

  const track = normalizeTrackId(p.track);
  const loop = isLoopTrack(track);
  const pr = trackProgressAtInto(track, p.distanceM, poseX, poseZ, p.prevS, scratchProgress);
  const sNew = pr.s;
  p.sector = trackSectorAt(track, p.distanceM, sNew);
  const delta = trackForwardDelta(track, p.prevS, sNew, p.distanceM);
  const prev = p.prevS;

  if (delta > RACE_RULES.maxForwardStepMeters || delta < -RACE_RULES.maxForwardStepMeters) {
    p.rejectedSteps++;
    ev.push('invalid');
    // Keep prevS anchored at the last accepted sample so a bad teleport cannot
    // be laundered into a later crossing.
    return p;
  }

  if (!loop) return advanceSprintProgress(p, sNew, delta, now, ev);

  p.s = sNew;
  p.prevS = sNew;

  if (!p.started) {
    // Grid is behind the start line; the first forward crossing of s=0 starts lap 1.
    if (delta > 0 && crossedGate(prev, sNew, 0)) {
      p.started = true;
      p.lap = 1;
      p.lapStartTime = now;
      p.nextGate = 0;
      p.distance += delta;
      ev.push('start');
      p.lapTimes.length = 0;
    }
    return p;
  }

  if (delta > 0) {
    p.distance += delta;
  } else if (delta < 0) {
    // Small reversing should not count progress (distance is net forward).
    p.distance += delta;
  }

  if (!alreadySectorReady(p)) return p;

  // Advance through any gates crossed in order. A single frame can only cross
  // one gate at legal speeds, but looping makes large QA timesteps harmless.
  let guard = 0;
  while (guard++ < RACE_GATE_S.length + 1) {
    const gateS = RACE_GATE_S[p.nextGate];
    if (!crossedGate(prev, sNew, gateS)) break;
    if (p.nextGate < RACE_GATE_S.length - 1) {
      p.nextGate++;
      ev.push('sector');
      // Continue loop only if sNew also lies beyond the next gate; the next
      // iteration re-tests from `prev`, which is conservative.
      break;
    }
    // Finish line crossed with every sector gate passed: complete a lap.
    const lapTime = Math.max(0, now - p.lapStartTime);
    p.lastLap = lapTime;
    p.lastEventLapTime = lapTime;
    if (p.bestLap === null || lapTime < p.bestLap) p.bestLap = lapTime;
    p.lapTimes.push(lapTime);
    p.lapStartTime = now;
    p.nextGate = 0;
    if (p.lap >= p.totalLaps) {
      p.finished = true;
      p.finishTime = now;
      ev.push('lap');
      ev.push('finish');
    } else {
      p.lap++;
      ev.push('lap');
    }
    break;
  }
  return p;
}

/**
 * Point-to-point sprint progress (Endless Highway): linear arc length, start
 * line at s=0, finish when the covered distance reaches `distanceM`.
 */
function advanceSprintProgress(
  p: RacerProgress,
  sNew: number,
  delta: number,
  now: number,
  ev: RaceEventType[],
): RacerProgress {
  if (!p.started) {
    // Before the start line the grid sits at negative s; crossing s=0 starts
    // the clock. A racer already at/after s=0 (e.g. respawned on the line)
    // starts on their next forward move.
    const crossedStart = delta > 0 && (p.prevS >= 0 || sNew >= 0);
    p.s = sNew;
    p.prevS = sNew;
    if (crossedStart) {
      p.started = true;
      p.lap = 1;
      p.lapStartTime = now;
      p.nextGate = 0;
      p.distance = Math.max(0, sNew);
      ev.push('start');
      p.lapTimes.length = 0;
    }
    return p;
  }

  const length = p.distanceM;
  p.s = sNew;
  p.prevS = sNew;
  if (delta > 0) p.distance += delta;
  else if (delta < 0) p.distance = Math.max(0, p.distance + delta);

  if (p.distance >= length) {
    p.distance = length;
    p.sector = 2;
    const lapTime = Math.max(0, now - p.lapStartTime);
    p.lastLap = lapTime;
    p.lastEventLapTime = lapTime;
    if (p.bestLap === null || lapTime < p.bestLap) p.bestLap = lapTime;
    p.lapTimes.push(lapTime);
    p.finished = true;
    p.finishTime = now;
    ev.push('lap');
    ev.push('finish');
  }
  return p;
}

/**
 * Handle a multiplayer upstream respawn: move the racer back without granting
 * lap/sector progress and keep the race clock running.
 */
export function applyRacerRespawn(p: RacerProgress, newS: number, now: number): void {
  const track = normalizeTrackId(p.track);
  if (!isLoopTrack(track)) {
    const sNext = Math.max(0, newS);
    const back = Math.max(0, p.s - sNext);
    p.s = sNext;
    p.prevS = sNext;
    p.sector = trackSectorAt(track, p.distanceM, sNext);
    p.distance = Math.max(0, p.distance - back);
    p.respawnCount++;
    p.wrongWay = false;
    p.wrongWayTimer = 0;
    p.events.length = 0;
    void now;
    return;
  }
  const sWrapped = wrapCircuitS(newS);
  const back = forwardDelta(sWrapped, p.s);
  p.s = sWrapped;
  p.prevS = sWrapped;
  p.sector = sectorAt(sWrapped);
  p.distance = Math.max(0, p.distance - Math.max(0, back));
  p.respawnCount++;
  p.wrongWay = false;
  p.wrongWayTimer = 0;
  p.events.length = 0;
  void now;
}

/**
 * Worker-only progress update for a state that passed the pose wallet (which
 * can allow a bounded stall catch-up step beyond the single-update cap).
 * Deltas inside the normal cap take the unchanged `advanceRacerProgress` path;
 * a longer legitimate catch-up is walked along the track centreline in
 * sub-steps under the cap so gates, laps and finish still process in order.
 * Solo/QA shortcut rejection via `advanceRacerProgress` is untouched.
 */
export function advanceRacerProgressCatchUp(
  p: RacerProgress,
  poseX: number,
  poseZ: number,
  now: number,
  maxScanMeters = 60,
  outEvents?: RaceEventType[],
): RacerProgress {
  const ev = outEvents ?? p.events;
  if (p.finished) {
    ev.length = 0;
    p.events = ev;
    p.lastEventLapTime = 0;
    return p;
  }
  const track = normalizeTrackId(p.track);
  const loop = isLoopTrack(track);
  // On the highway the projection scan is bounded around the hint; a long
  // catch-up can sit beyond the default window, so widen when it clips.
  const scan = Math.max(1, maxScanMeters);
  let pr = trackProgressAtInto(track, p.distanceM, poseX, poseZ, p.prevS, scratchProgress, Math.min(scan, 60));
  if (!loop && scan > 60 && Math.abs(pr.s - p.prevS) >= 54) {
    pr = trackProgressAtInto(track, p.distanceM, poseX, poseZ, p.prevS, scratchProgress, scan);
  }
  const delta = trackForwardDelta(track, p.prevS, pr.s, p.distanceM);
  if (Math.abs(delta) <= RACE_RULES.maxForwardStepMeters) {
    return advanceRacerProgress(p, poseX, poseZ, now, ev);
  }

  const stepMax = Math.max(1, Math.min(RACE_ARBITRATION.progressCatchUpStepMeters, RACE_RULES.maxForwardStepMeters - 1));
  const count = Math.ceil(Math.abs(delta) / stepMax);
  const step = delta / count;
  let cursor = p.prevS;
  let lastLapTime = 0;
  ev.length = 0;
  // Feed centreline sub-steps under the single-step cap, then the actual pose.
  for (let i = 1; i < count && !p.finished; i++) {
    cursor = loop ? wrapCircuitS(cursor + step) : cursor + step;
    trackOffsetPoseInto(track, p.distanceM, cursor, 0, scratchPose);
    advanceRacerProgress(p, scratchPose.x, scratchPose.z, now, scratchProgressEvents);
    for (let e = 0; e < scratchProgressEvents.length; e++) {
      const type = scratchProgressEvents[e];
      ev.push(type);
      if (type === 'lap') lastLapTime = p.lastEventLapTime;
    }
  }
  if (!p.finished) {
    advanceRacerProgress(p, poseX, poseZ, now, scratchProgressEvents);
    for (let e = 0; e < scratchProgressEvents.length; e++) {
      const type = scratchProgressEvents[e];
      ev.push(type);
      if (type === 'lap') lastLapTime = p.lastEventLapTime;
    }
  }
  p.events = ev;
  p.lastEventLapTime = lastLapTime;
  return p;
}

/** Update wrong-way state from heading vs track tangent. */
export function updateWrongWay(
  p: RacerProgress,
  forwardX: number,
  forwardZ: number,
  now: number,
): boolean {
  const pose = trackPoseAtInto(normalizeTrackId(p.track), p.distanceM, p.s, scratchPose);
  const len = Math.hypot(forwardX, forwardZ);
  const dot = len > 1e-5 ? (forwardX * pose.tangentX + forwardZ * pose.tangentZ) / len : 1;
  if (p.started && !p.finished && dot < RACE_RULES.wrongWayDot) {
    p.wrongWayTimer = Math.min(RACE_RULES.wrongWaySeconds * 4, p.wrongWayTimer + 1 / 60);
    // Callers step at variable dt; see updateWrongWayDt for precise timing.
  } else {
    p.wrongWayTimer = 0;
  }
  p.wrongWay = p.wrongWayTimer >= RACE_RULES.wrongWaySeconds;
  return p.wrongWay;
}

/** dt-accurate wrong-way update. */
export function updateWrongWayDt(
  p: RacerProgress,
  forwardX: number,
  forwardZ: number,
  dt: number,
): boolean {
  const pose = trackPoseAtInto(normalizeTrackId(p.track), p.distanceM, p.s, scratchPose);
  const len = Math.hypot(forwardX, forwardZ);
  const dot = len > 1e-5 ? (forwardX * pose.tangentX + forwardZ * pose.tangentZ) / len : 1;
  if (p.started && !p.finished && dot < RACE_RULES.wrongWayDot) {
    p.wrongWayTimer = Math.min(RACE_RULES.wrongWaySeconds * 4, p.wrongWayTimer + Math.max(0, dt));
  } else {
    p.wrongWayTimer = 0;
  }
  p.wrongWay = p.wrongWayTimer >= RACE_RULES.wrongWaySeconds;
  return p.wrongWay;
}

export interface RespawnPose {
  s: number;
  lateral: number;
  x: number;
  /** Drive-surface elevation (present for multi-track safety; ring = asphalt lift). */
  y: number;
  z: number;
  yaw: number;
  sector: number;
}

/**
 * Multiplayer wreck respawn: ~14 m upstream along the track, clamped so it
 * never lands before the current sector start + margin (loops) or before the
 * start line (sprints), heading along the track tangent, in the free lane
 * furthest from nearby racers. Always strictly behind the wreck unless the
 * wreck is exactly on a sector boundary / start line.
 */
export function selectRespawnPose(
  wreckS: number,
  otherRacers: readonly { s: number; lateral: number }[] = [],
  track: TrackId = 'ring',
  distanceM = 0,
): RespawnPose {
  const trackId = normalizeTrackId(track);
  if (!isLoopTrack(trackId)) {
    const D = trackLength(trackId, distanceM);
    const clampedWreck = Math.max(0, Math.min(D, Number.isFinite(wreckS) ? wreckS : 0));
    const minBehind = Math.min(2, clampedWreck * 0.5);
    const s = Math.max(0, Math.min(clampedWreck - minBehind, clampedWreck - RACE_RULES.respawnBackMeters));
    const candidates = highwayLaneCandidates();
    let lateral = candidates[0] ?? 0;
    let bestClearance = -Infinity;
    for (let c = 0; c < candidates.length; c++) {
      const cand = candidates[c];
      let clearance = Infinity;
      for (let i = 0; i < otherRacers.length; i++) {
        const o = otherRacers[i];
        if (Math.abs(o.s - s) > 9) continue;
        const gap = Math.abs(cand - o.lateral);
        if (gap < clearance) clearance = gap;
      }
      if (clearance === Infinity) clearance = 6;
      const score = clearance + (c === 0 ? 0.001 : 0);
      if (score > bestClearance) {
        bestClearance = score;
        lateral = cand;
      }
    }
    const pose = trackOffsetPoseInto(trackId, D, s, lateral, scratchRespawnPose);
    return {
      s,
      lateral,
      x: pose.x,
      y: pose.y,
      z: pose.z,
      yaw: pose.yaw,
      sector: trackSectorAt(trackId, D, s),
    };
  }
  void distanceM;
  const L = CIRCUIT_LENGTH;
  const sector = sectorAt(wreckS);
  const start = sectorStartS(sector);
  const rel = wrapCircuitS(wrapCircuitS(wreckS) - start);
  const minBehind = Math.min(2, rel * 0.5);
  const edgeMargin = Math.min(RACE_RULES.respawnSectorMargin, Math.max(0, rel - minBehind));
  const lower = Math.min(edgeMargin, Math.max(0, rel - minBehind));
  const wanted = rel - RACE_RULES.respawnBackMeters;
  let relTarget = Math.max(lower, wanted);
  if (relTarget > rel - minBehind) relTarget = rel - minBehind;
  if (relTarget < 0) relTarget = 0;
  const s = wrapCircuitS(start + relTarget);

  // Free lane candidates inside the asphalt, favouring the centre then either side.
  const halfTrack = CIRCUIT_TRACK_WIDTH * 0.5;
  const candidates = [0, 5.2, -5.2, 2.6, -2.6, 3.8, -3.8].filter((v) => Math.abs(v) <= halfTrack - 1.1);
  let lateral = 0;
  let bestClearance = -Infinity;
  for (let c = 0; c < candidates.length; c++) {
    const cand = candidates[c];
    let clearance = Infinity;
    for (let i = 0; i < otherRacers.length; i++) {
      const o = otherRacers[i];
      const ds = Math.abs(forwardDelta(s, o.s, L));
      if (ds > 9) continue;
      const gap = Math.abs(cand - o.lateral);
      if (gap < clearance) clearance = gap;
    }
    if (clearance === Infinity) clearance = 6;
    // Require at least 2.6 m clearance when possible; prefer centre on ties.
    const score = clearance + (c === 0 ? 0.001 : 0);
    if (score > bestClearance) {
      bestClearance = score;
      lateral = cand;
    }
  }

  const pose = offsetPose(s, lateral);
  return {
    s,
    lateral,
    x: pose.x,
    y: CIRCUIT_ASPHALT_ELEVATION,
    z: pose.z,
    yaw: pose.yaw,
    sector,
  };
}

/** True when a point is on the racing surface/corridor (for validation/off-track). */
export function withinRaceCorridor(x: number, z: number, padding = RACE_RULES.corridorPadding): boolean {
  const pr = progressAtInto(x, z, scratchProgress);
  return pr.distance <= CIRCUIT_CORRIDOR_HALF_WIDTH + CIRCUIT_RUNOFF_WIDTH + padding;
}

/** Track-aware corridor check (ring loop or highway sprint; hint bounds the endless scan). */
export function withinTrackCorridor(
  track: TrackId,
  distanceM: number,
  x: number,
  z: number,
  hintS = 0,
  padding = RACE_RULES.corridorPadding,
  scanMeters = 60,
): boolean {
  return trackWithinCorridor(track, distanceM, x, z, hintS, padding, scanMeters);
}

export interface RacerStanding {
  id: string;
  name: string;
  progress: RacerProgress;
  /** Rank 1-based. */
  position: number;
  /** Gap to leader in metres (distance delta); 0 for the leader. */
  gap: number;
}

/** Compare two racers for standings: finished first (by time), then distance. */
export function compareRacers(a: RacerProgress, b: RacerProgress): number {
  if (a.finished && b.finished) {
    if (a.finishTime !== b.finishTime) return a.finishTime - b.finishTime;
  } else if (a.finished !== b.finished) {
    return a.finished ? -1 : 1;
  }
  if (a.distance !== b.distance) return b.distance - a.distance;
  if (a.id < b.id) return -1;
  if (a.id > b.id) return 1;
  return 0;
}

export function buildStandings(racers: readonly RacerProgress[]): RacerStanding[] {
  const sorted = racers.slice().sort(compareRacers);
  const out: RacerStanding[] = [];
  const leader = sorted[0];
  for (let i = 0; i < sorted.length; i++) {
    const p = sorted[i];
    const gap = leader ? Math.max(0, leader.distance - p.distance) : 0;
    out.push({ id: p.id, name: p.name, progress: p, position: i + 1, gap });
  }
  return out;
}

/** Format race clock mm:ss.mmm (minutes can exceed 59). */
export function formatRaceTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0;
  const totalMs = Math.round(seconds * 1000);
  const ms = totalMs % 1000;
  const totalSec = Math.floor(totalMs / 1000);
  const s = totalSec % 60;
  const m = Math.floor(totalSec / 60);
  return `${m}:${String(s).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
}

/** Safe ISO-free compact timestamp id, used for local run keys. */
export function raceResultSummary(racers: readonly RacerProgress[]): string {
  return buildStandings(racers)
    .map((s) => `${s.position}. ${s.name || 'Racer'} — ${formatRaceTime(s.progress.finished ? s.progress.finishTime : s.progress.distance)}`)
    .join('\n');
}

export { CIRCUIT_SECTOR_COUNT, CIRCUIT_LENGTH, sectorStartS, sectorAt, wrapCircuitS };

/* ------------------------------------------------------------------ */
/* W22 netcode arbitration (validation, contact damage, respawn)       */
/* Pure helpers shared by the multiplayer Worker and QA probes.        */
/* ------------------------------------------------------------------ */

export const RACE_ARBITRATION = {
  /** Velocity cap = boostSpeedKph / 3.6 * speedFactor + speedGraceMps. */
  speedFactor: 1.1,
  speedGraceMps: 2.0,
  /** Pose budget refills at maxPlausibleSpeedMs * poseRateFactor; burst cap = RACE_RULES.maxForwardStepMeters. */
  poseRateFactor: 1.6,
  /** Numerical slack when spending the pose budget (m). */
  poseBudgetSlackMeters: 0.05,
  /** A state arrival gap at or above this is a delivery stall whose clipped pose budget is credited (ms). */
  poseStallGapMs: 120,
  /** Maximum stall gap credited by one catch-up grant (ms); 10 s of tolerance credit stays under half a lap. */
  poseStallMaxGapMs: 10000,
  /** How long unused stall catch-up credit stays spendable after the gap (ms). */
  poseStallCreditTtlMs: 1500,
  /** Sub-step cap when walking a catch-up state's progress along the track (m). */
  progressCatchUpStepMeters: 30,
  /** Reported car hits are accepted while the two-circle body gap is within this tolerance (m). */
  hitContactToleranceMeters: 2.5,
  /** Plausible car-car closing speed window (m/s); below the shared 3 m/s damage minimum is cosmetic. */
  hitMinClosingSpeed: 3.0,
  hitMaxClosingSpeed: 90,
  /** Wall hit report window (m/s); below damage-rules' 3 m/s minimum the hit is cosmetic. */
  wallMinClosingSpeed: 2,
  wallMaxClosingSpeed: 45,
  /** Wall contact point must lie within this radius of the car centre (m). */
  wallPointMaxMeters: 7,
  wallHitCooldownMs: 300,
  /** Unordered pair cooldown shared by reported hits and the snapshot overlap scan (ms). */
  carHitCooldownMs: 350,
  attackerHitWindowMs: 1000,
  attackerHitMaxPerWindow: 6,
  /** Overlap scan fires only when the two-circle bodies interpenetrate by more than this (m). */
  overlapPenetrationMeters: 0.15,
  overlapMinClosingSpeed: 3.0,
  /** Respawn notice reliability: resend to the owner until respawnAck (or window expiry). */
  respawnResendMs: 600,
  respawnResendWindowMs: 3000,
  respawnMaxResends: 4,
} as const;

/** Per-vehicle velocity cap in m/s used to clamp submitted state and velocity. */
export function maxPlausibleSpeedMs(boostSpeedKph: number): number {
  const kph = Number.isFinite(boostSpeedKph) && boostSpeedKph > 0 ? boostSpeedKph : 0;
  return (kph / 3.6) * RACE_ARBITRATION.speedFactor + RACE_ARBITRATION.speedGraceMps;
}

/** Token bucket bounding how far an accepted pose may move between state samples. */
export interface PoseBudget {
  /** Remaining distance allowance (m), capped at RACE_RULES.maxForwardStepMeters. */
  meters: number;
  /** Server ms of the last refill. */
  atMs: number;
}

/**
 * Refill the pose budget for elapsed server time. The first sample after GO or
 * a respawn starts from zero, so a client cannot teleport the grid pose away.
 */
export function refillPoseBudget(budget: PoseBudget, nowMs: number, maxSpeedMs: number): void {
  const dt =
    Number.isFinite(budget.atMs) && Number.isFinite(nowMs) ? Math.max(0, Math.min(1.5, (nowMs - budget.atMs) / 1000)) : 0;
  if (!Number.isFinite(budget.meters) || budget.meters < 0) budget.meters = 0;
  budget.atMs = nowMs;
  if (!(maxSpeedMs > 0)) return;
  budget.meters = Math.min(RACE_RULES.maxForwardStepMeters, budget.meters + maxSpeedMs * dt * RACE_ARBITRATION.poseRateFactor);
}

/** True when a pose step fits both the elapsed-time budget and the per-message cap. */
export function poseStepAllowed(budget: PoseBudget, distanceMeters: number): boolean {
  if (!Number.isFinite(distanceMeters) || distanceMeters < 0) return false;
  if (distanceMeters > RACE_RULES.maxForwardStepMeters) return false;
  return distanceMeters <= budget.meters + RACE_ARBITRATION.poseBudgetSlackMeters;
}

/** Consume accepted pose distance from the budget. */
export function spendPoseBudget(budget: PoseBudget, distanceMeters: number): void {
  if (!(distanceMeters > 0)) return;
  budget.meters = Math.max(0, budget.meters - distanceMeters);
}

/**
 * Extra pose distance earned while state samples were stalled in transit.
 * Normal operation keeps the token bucket capped at RACE_RULES.maxForwardStepMeters;
 * a delivery gap restores the clipped part of the elapsed-time refill so a
 * long blackout at speed can catch up, bounded by the same pose rate and
 * expiring shortly after the gap.
 */
export interface PoseStallCredit {
  /** Remaining catch-up distance (m). */
  meters: number;
  /** Server ms after which unused catch-up credit expires (0 = none). */
  untilMs: number;
}

/** Active (unexpired) stall catch-up credit in metres. */
export function activePoseStallCredit(credit: PoseStallCredit | null | undefined, nowMs: number): number {
  if (!credit || !Number.isFinite(credit.meters) || credit.meters <= 0) return 0;
  if (!Number.isFinite(credit.untilMs) || credit.untilMs <= nowMs) return 0;
  return credit.meters;
}

/** Upper bound on live catch-up credit for one vehicle (10 s at the pose refill rate). */
export function maxPoseStallCreditMeters(maxSpeedMs: number): number {
  if (!(maxSpeedMs > 0) || !Number.isFinite(maxSpeedMs)) return 0;
  return maxSpeedMs * RACE_ARBITRATION.poseRateFactor * (RACE_ARBITRATION.poseStallMaxGapMs / 1000);
}

/**
 * Credit pose budget clipped by the burst meter cap (and the 1.5 s refill cap)
 * when state samples stop arriving for `arrivalGapMs`. `beforeBudgetMeters` is
 * the normal bucket meter just before the refill for this arrival. Clipped
 * allowances add to live credit up to `maxPoseStallCreditMeters`, so distance
 * earned over elapsed stall time is never lost to a later short gap, while the
 * cap and TTL keep unused credit from banking as a long-lived teleport coupon.
 */
export function grantPoseStallCredit(
  budget: PoseBudget,
  credit: PoseStallCredit,
  beforeBudgetMeters: number,
  arrivalGapMs: number,
  nowMs: number,
  maxSpeedMs: number,
): void {
  const live = activePoseStallCredit(credit, nowMs);
  if (live <= 0) {
    credit.meters = 0;
    credit.untilMs = 0;
  }
  if (!(maxSpeedMs > 0) || !Number.isFinite(arrivalGapMs)) return;
  if (arrivalGapMs < RACE_ARBITRATION.poseStallGapMs) return;
  const gapSec = Math.min(arrivalGapMs, RACE_ARBITRATION.poseStallMaxGapMs) / 1000;
  const full = maxSpeedMs * RACE_ARBITRATION.poseRateFactor * gapSec;
  const before =
    Number.isFinite(beforeBudgetMeters) && beforeBudgetMeters > 0
      ? Math.min(beforeBudgetMeters, RACE_RULES.maxForwardStepMeters)
      : 0;
  const after = Number.isFinite(budget.meters) && budget.meters > 0 ? budget.meters : 0;
  const clipped = Math.max(0, before + full - after);
  if (clipped <= 0) return;
  credit.meters = Math.min(maxPoseStallCreditMeters(maxSpeedMs), live + clipped);
  credit.untilMs = nowMs + RACE_ARBITRATION.poseStallCreditTtlMs;
}

/**
 * Pose-delta check for one state sample: the unchanged 34 m burst cap plus
 * live stall catch-up credit when a delivery gap granted it.
 */
export function poseStepAllowedWithCatchUp(
  budget: PoseBudget,
  credit: PoseStallCredit | null | undefined,
  distanceMeters: number,
  nowMs: number,
): boolean {
  if (!Number.isFinite(distanceMeters) || distanceMeters < 0) return false;
  const extra = activePoseStallCredit(credit, nowMs);
  if (extra <= 0) return poseStepAllowed(budget, distanceMeters);
  if (distanceMeters > RACE_RULES.maxForwardStepMeters + extra) return false;
  const bucket = Number.isFinite(budget.meters) && budget.meters > 0 ? budget.meters : 0;
  return distanceMeters <= bucket + extra + RACE_ARBITRATION.poseBudgetSlackMeters;
}

/**
 * Consume an accepted pose step from the normal bucket first, then live stall
 * credit. Returns the distance paid from stall credit (0 for a normal step).
 */
export function spendPoseWallet(
  budget: PoseBudget,
  credit: PoseStallCredit,
  distanceMeters: number,
  nowMs: number,
): number {
  if (!(distanceMeters > 0)) return 0;
  let remaining = distanceMeters;
  const bucket = Number.isFinite(budget.meters) && budget.meters > 0 ? budget.meters : 0;
  const fromBucket = Math.min(bucket, remaining);
  budget.meters = Math.max(0, bucket - fromBucket);
  remaining -= fromBucket;
  if (remaining <= 0) return 0;
  const extra = activePoseStallCredit(credit, nowMs);
  if (extra <= 0) return 0;
  const fromCredit = Math.min(extra, remaining);
  credit.meters = Math.max(0, extra - fromCredit);
  if (credit.meters <= 0) credit.untilMs = 0;
  return fromCredit;
}

/** Two-circle car footprint (circles at ±bodyOffset along the heading). */
export interface CarBodyPose {
  x: number;
  z: number;
  yaw: number;
  bodyOffset: number;
  bodyRadius: number;
}

/**
 * Gap between the two-circle bodies of two cars (m): negative = touching or
 * overlapping, 0 = exactly touching, positive = clear space between them.
 */
export function carBodyGap(a: CarBodyPose, b: CarBodyPose): number {
  const afx = Math.sin(a.yaw);
  const afz = Math.cos(a.yaw);
  const bfx = Math.sin(b.yaw);
  const bfz = Math.cos(b.yaw);
  let bestSq = Infinity;
  for (let ia = -1; ia <= 1; ia += 2) {
    const ax = a.x + afx * a.bodyOffset * ia;
    const az = a.z + afz * a.bodyOffset * ia;
    for (let ib = -1; ib <= 1; ib += 2) {
      const bx = b.x + bfx * b.bodyOffset * ib;
      const bz = b.z + bfz * b.bodyOffset * ib;
      const dx = ax - bx;
      const dz = az - bz;
      const dSq = dx * dx + dz * dz;
      if (dSq < bestSq) bestSq = dSq;
    }
  }
  return Math.sqrt(bestSq) - (a.bodyRadius + b.bodyRadius);
}

/**
 * Impact direction on a car for a contact located at `otherX/otherZ` (same
 * local-frame classification as `Car.handleCrash`).
 */
export function contactDirection(
  carX: number,
  carZ: number,
  carYaw: number,
  halfTrackOrWidth: number,
  otherX: number,
  otherZ: number,
): ImpactDirection {
  const fx = Math.sin(carYaw);
  const fz = Math.cos(carYaw);
  const rx = Math.cos(carYaw);
  const rz = -Math.sin(carYaw);
  const dx = otherX - carX;
  const dz = otherZ - carZ;
  const localLong = dx * fx + dz * fz;
  const localLat = dx * rx + dz * rz;
  return directionFromLocalContact(localLat, localLong, 1.1, Math.max(0.7, halfTrackOrWidth));
}

export interface CarDamageSpec {
  mass: number;
  maxHp: number;
  damageTaken: number;
  track: number;
}

export interface CarContactDamageResult {
  closingSpeed: number;
  /** HP lost by the attacker (before clamping to remaining HP). */
  attackerHpLoss: number;
  /** HP lost by the target. */
  targetHpLoss: number;
  attackerDirection: ImpactDirection;
  targetDirection: ImpactDirection;
}

/**
 * Server-side car-car contact damage: both cars take damage from the shared
 * impact formula, each scaled by its own `damageTaken`, mass ratio and impact
 * direction derived from the authoritative centre positions (front rams rear:
 * attacker 1.0 / target 0.85; side contact 1.15).
 */
export function carContactDamage(
  attacker: CarDamageSpec,
  attackerPose: { x: number; z: number; yaw: number },
  target: CarDamageSpec,
  targetPose: { x: number; z: number; yaw: number },
  closingSpeed: number,
): CarContactDamageResult {
  const v = Number.isFinite(closingSpeed)
    ? Math.max(0, Math.min(RACE_ARBITRATION.hitMaxClosingSpeed, closingSpeed))
    : 0;
  const attackerDirection = contactDirection(
    attackerPose.x,
    attackerPose.z,
    attackerPose.yaw,
    attacker.track * 0.5,
    targetPose.x,
    targetPose.z,
  );
  const targetDirection = contactDirection(
    targetPose.x,
    targetPose.z,
    targetPose.yaw,
    target.track * 0.5,
    attackerPose.x,
    attackerPose.z,
  );
  const a = computeImpactDamage({
    closingSpeed: v,
    ownMass: attacker.mass,
    otherMass: target.mass,
    colliderKind: 'traffic',
    direction: attackerDirection,
  });
  const b = computeImpactDamage({
    closingSpeed: v,
    ownMass: target.mass,
    otherMass: attacker.mass,
    colliderKind: 'traffic',
    direction: targetDirection,
  });
  return {
    closingSpeed: v,
    attackerHpLoss: a.hpLoss * attacker.damageTaken,
    targetHpLoss: b.hpLoss * target.damageTaken,
    attackerDirection,
    targetDirection,
  };
}

export interface WallContactDamageResult {
  closingSpeed: number;
  hpLoss: number;
  direction: ImpactDirection;
}

/**
 * Server-side wall/barrier damage for a validated report: shared wall kind
 * factor (1.0), mass factor 1, direction from the contact point in the car's
 * local frame, scaled by the vehicle's `damageTaken`.
 */
export function wallContactDamage(
  spec: CarDamageSpec,
  car: { x: number; z: number; yaw: number },
  pointX: number,
  pointZ: number,
  closingSpeed: number,
): WallContactDamageResult {
  const v = Number.isFinite(closingSpeed)
    ? Math.max(0, Math.min(RACE_ARBITRATION.wallMaxClosingSpeed, closingSpeed))
    : 0;
  const fx = Math.sin(car.yaw);
  const fz = Math.cos(car.yaw);
  const rx = Math.cos(car.yaw);
  const rz = -Math.sin(car.yaw);
  const dx = pointX - car.x;
  const dz = pointZ - car.z;
  const localLong = dx * fx + dz * fz;
  const localLat = dx * rx + dz * rz;
  const direction = directionFromLocalContact(localLat, localLong, 1.1, Math.max(0.7, spec.track * 0.5));
  const result = computeImpactDamage({
    closingSpeed: v,
    ownMass: spec.mass,
    otherMass: spec.mass,
    colliderKind: 'wall',
    direction,
  });
  return { closingSpeed: v, hpLoss: result.hpLoss * spec.damageTaken, direction };
}
