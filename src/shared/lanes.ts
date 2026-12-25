/**
 * Pure lane discipline state machine shared by traffic AI, QA probes and
 * (later) authoritative race validation.
 *
 * Conventions
 * - Lateral offsets are metres from the road centreline, + = to the right of
 *   the direction of travel for dir=+1, mirrored for dir=-1.
 * - Lane indices are 0..profile.lanesPerDir-1 counted from the road centre
 *   outward on the driver's own side (right-hand traffic).
 * - Everything here is allocation-free when callers pass scratch objects and
 *   arrays; no three.js / DOM imports.
 */

import type { RoadProfile } from './road-profile';
import { laneCenterOf } from './road-profile';

export interface LaneState {
  /** +1 or -1 along the road tangent. */
  dir: 1 | -1;
  /** Current lane index (0..lanesPerDir-1). */
  lane: number;
  /** Lane currently being moved toward. Equals `lane` when centred. */
  targetLane: number;
  /** Current signed lateral offset from the centreline (m). */
  lateral: number;
  /** Lateral velocity (m/s) toward target; used for path-aligned yaw. */
  lateralVel: number;
  /** Seconds until another discretionary lane change is allowed. */
  laneCooldown: number;
  /** True while actively changing lanes. */
  changing: boolean;
}

export interface LaneBlocker {
  /** Signed longitudinal position relative to the agent along travel (m). + = ahead. */
  ahead: number;
  /** Signed lateral offset from the centreline (m). */
  lateral: number;
  /** Forward speed (m/s). */
  speed: number;
  /** Half width of the other body (m). */
  halfWidth?: number;
}

export interface LaneStepParams {
  profile: RoadProfile;
  dt: number;
  /** Forward speed (m/s). */
  speed: number;
  /** Half width of the agent's body (m). */
  ownHalfWidth: number;
  /** Other vehicles in the same direction, relative to this agent. */
  blockers: readonly LaneBlocker[];
  /** Uniform random source (0..1); used for hand-over timing only. */
  rng?: () => number;
  /** 0..1 eagerness for discretionary lane changes (default 0.55). */
  aggression?: number;
  /** When false, only recovery to the current lane is allowed. */
  allowLaneChange?: boolean;
}

export interface LaneConstants {
  /** Minimum longitudinal gap ahead before considering a lane change (m). */
  lookAhead: number;
  /** Longitudinal clearance required in the target lane (m). */
  targetAheadClear: number;
  /** Longitudinal clearance required behind in the target lane (m). */
  targetBehindClear: number;
  /** Extra lateral margin over body half widths (m). */
  sideMargin: number;
  /** Maximum lateral speed while changing lanes (m/s). */
  maxLateralSpeed: number;
  /** Lateral speed scales with forward speed below this cap. */
  lateralSpeedPerSpeed: number;
  /** Half-width used for lane geometry checks during recovery. */
  assumedHalfWidth: number;
  /** Distance from a lane centre tolerated before recovering (m). */
  recoveryTrigger: number;
  /** Cooldown range after a lane change (s). */
  cooldownMin: number;
  cooldownMax: number;
}

export const LANE_CONSTANTS: LaneConstants = {
  lookAhead: 42,
  targetAheadClear: 18,
  targetBehindClear: 11,
  sideMargin: 0.55,
  maxLateralSpeed: 4.2,
  lateralSpeedPerSpeed: 0.16,
  assumedHalfWidth: 1.0,
  recoveryTrigger: 0.42,
  cooldownMin: 4.5,
  cooldownMax: 9.0,
};

export function lanesPerDir(profile: RoadProfile): number {
  return Math.max(1, profile.lanesPerDir);
}

/** Signed lateral centre of a direction-relative lane (m from centreline). */
export function laneCenterOffset(profile: RoadProfile, lane: number, dir: 1 | -1): number {
  return laneCenterOf(profile, lane, dir);
}

/** Maximum safe lateral drift from a lane centre before touching lane paint (m). */
export function safeLaneMargin(profile: RoadProfile, halfWidth: number): number {
  return Math.max(0.05, profile.laneWidth * 0.5 - halfWidth - 0.12);
}

/** Playable lateral extent on the agent's own side including a small shoulder lip. */
export function sideLateralBounds(
  profile: RoadProfile,
  dir: 1 | -1,
  halfWidth: number,
): { min: number; max: number } {
  const n = lanesPerDir(profile);
  let a = laneCenterOffset(profile, 0, dir);
  let b = laneCenterOffset(profile, n - 1, dir);
  if (a > b) {
    const t = a;
    a = b;
    b = t;
  }
  const pad = profile.laneWidth * 0.5 + Math.min(profile.shoulderWidth * 0.25, 0.5) - halfWidth;
  return { min: a - pad, max: b + pad };
}

export function clampLateralToSide(profile: RoadProfile, dir: 1 | -1, lateral: number, halfWidth: number): number {
  const b = sideLateralBounds(profile, dir, halfWidth);
  return lateral < b.min ? b.min : lateral > b.max ? b.max : lateral;
}

/** Signed lateral offset of the lane centre nearest to `lateral` for `dir`. */
export function nearestLane(profile: RoadProfile, dir: 1 | -1, lateral: number): number {
  const n = lanesPerDir(profile);
  let best = 0;
  let bestD = Infinity;
  for (let i = 0; i < n; i++) {
    const d = Math.abs(lateral - laneCenterOffset(profile, i, dir));
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

export function initLaneState(
  profile: RoadProfile,
  dir: 1 | -1,
  lane = 0,
  lateralOffset = 0,
): LaneState {
  const n = lanesPerDir(profile);
  const idx = Math.max(0, Math.min(n - 1, Math.floor(lane)));
  const center = laneCenterOffset(profile, idx, dir);
  return {
    dir,
    lane: idx,
    targetLane: idx,
    lateral: center + lateralOffset,
    lateralVel: 0,
    laneCooldown: 0.5,
    changing: false,
  };
}

/** Lateral speed cap for a given forward speed. */
export function lateralSpeedCap(speed: number): number {
  const v = Math.abs(speed);
  return Math.min(LANE_CONSTANTS.maxLateralSpeed, Math.max(0.8, v * LANE_CONSTANTS.lateralSpeedPerSpeed));
}

/** Yaw correction (rad) so the body points along its actual path while sliding laterally. */
export function pathAlignedYaw(tangentYaw: number, lateralVel: number, speed: number): number {
  const v = Math.max(Math.abs(speed), 1.5);
  return tangentYaw + Math.atan2(lateralVel, v);
}

/**
 * True when `ahead` falls inside the longitudinal blind-spot/projection window
 * used for target-lane clearance checks.
 */
export function inLaneClearanceWindow(ahead: number, frontGap: number, backGap: number): boolean {
  return ahead > -backGap && ahead < frontGap;
}

/**
 * Check whether moving into `lane` is clear of all blockers, including blind
 * spots. Returns true only when no blocker occupies the target lane's lateral
 * corridor within the clearance window.
 */
export function isLaneChangeClear(
  profile: RoadProfile,
  dir: 1 | -1,
  lane: number,
  ownHalfWidth: number,
  lateral: number,
  blockers: readonly LaneBlocker[],
  frontGap = LANE_CONSTANTS.targetAheadClear,
  backGap = LANE_CONSTANTS.targetBehindClear,
): boolean {
  if (lane < 0 || lane >= lanesPerDir(profile)) return false;
  const targetCenter = laneCenterOffset(profile, lane, dir);
  // The agent's own lane index may currently differ; its lateral corridor
  // spans from its current lateral toward the target centre.
  const otherCenter = targetCenter;
  for (let i = 0; i < blockers.length; i++) {
    const b = blockers[i];
    if (!inLaneClearanceWindow(b.ahead, frontGap, backGap)) continue;
    const bHalf = b.halfWidth ?? LANE_CONSTANTS.assumedHalfWidth;
    const lateralGap = Math.abs(b.lateral - otherCenter);
    const required = ownHalfWidth + bHalf + LANE_CONSTANTS.sideMargin;
    // A blocker already alongside the agent (within the sweep corridor) also
    // blocks the change whenever its lateral body overlaps the sweep.
    const sweepMin = Math.min(lateral, targetCenter) - ownHalfWidth;
    const sweepMax = Math.max(lateral, targetCenter) + ownHalfWidth;
    const bMin = b.lateral - bHalf;
    const bMax = b.lateral + bHalf;
    const overlapsTarget = lateralGap < required;
    const overlapsSweep = bMax > sweepMin - LANE_CONSTANTS.sideMargin && bMin < sweepMax + LANE_CONSTANTS.sideMargin;
    const alongside = b.ahead > -backGap && b.ahead < frontGap;
    if (alongside && (overlapsTarget || overlapsSweep)) return false;
  }
  return true;
}

/** Lane with the best lateral clearance from nearby blockers at the same arc position. */
export function chooseFreeLane(
  profile: RoadProfile,
  dir: 1 | -1,
  ownHalfWidth: number,
  blockers: readonly LaneBlocker[],
  preferredLane = 0,
): number {
  const n = lanesPerDir(profile);
  let bestLane = Math.max(0, Math.min(n - 1, preferredLane));
  let bestScore = -Infinity;
  for (let lane = 0; lane < n; lane++) {
    const center = laneCenterOffset(profile, lane, dir);
    let clearance = Infinity;
    let blocked = false;
    for (let i = 0; i < blockers.length; i++) {
      const b = blockers[i];
      if (Math.abs(b.ahead) > 10) continue;
      const bHalf = b.halfWidth ?? LANE_CONSTANTS.assumedHalfWidth;
      const gap = Math.abs(b.lateral - center) - (ownHalfWidth + bHalf);
      if (gap < clearance) clearance = gap;
      if (Math.abs(b.ahead) < 6.5 && Math.abs(b.lateral - center) < ownHalfWidth + bHalf + 0.35) blocked = true;
    }
    if (clearance === Infinity) clearance = 6;
    const score = (blocked ? -100 : 0) + clearance - Math.abs(lane - preferredLane) * 0.01;
    if (score > bestScore) {
      bestScore = score;
      bestLane = lane;
    }
  }
  return bestLane;
}

/** Pick a lane for a recycled/re-entering agent with no overlap at its teleport spot. */
export function pickRecycleLane(
  profile: RoadProfile,
  dir: 1 | -1,
  ownHalfWidth: number,
  blockers: readonly LaneBlocker[],
  preferredLane = 0,
): { lane: number; lateral: number } {
  const lane = chooseFreeLane(profile, dir, ownHalfWidth, blockers, preferredLane);
  return { lane, lateral: laneCenterOffset(profile, lane, dir) };
}

function hasAheadBlocker(
  profile: RoadProfile,
  state: LaneState,
  speed: number,
  ownHalfWidth: number,
  blockers: readonly LaneBlocker[],
): boolean {
  const center = laneCenterOffset(profile, state.targetLane, state.dir);
  const window = LANE_CONSTANTS.lookAhead;
  for (let i = 0; i < blockers.length; i++) {
    const b = blockers[i];
    if (b.ahead <= 0 || b.ahead > window) continue;
    const bHalf = b.halfWidth ?? LANE_CONSTANTS.assumedHalfWidth;
    if (Math.abs(b.lateral - center) > ownHalfWidth + bHalf + LANE_CONSTANTS.sideMargin) continue;
    if (b.speed < speed - 0.3) return true;
  }
  return false;
}

function hasCloseRearBlocker(
  profile: RoadProfile,
  dir: 1 | -1,
  lane: number,
  ownHalfWidth: number,
  speed: number,
  blockers: readonly LaneBlocker[],
): boolean {
  const center = laneCenterOffset(profile, lane, dir);
  for (let i = 0; i < blockers.length; i++) {
    const b = blockers[i];
    if (b.ahead >= 0 || b.ahead < -LANE_CONSTANTS.targetBehindClear) continue;
    const bHalf = b.halfWidth ?? LANE_CONSTANTS.assumedHalfWidth;
    if (Math.abs(b.lateral - center) > ownHalfWidth + bHalf + LANE_CONSTANTS.sideMargin) continue;
    if (b.speed > speed + 2.0) return true;
  }
  return false;
}

/**
 * Advance the lane state machine one step. Handles:
 * - recovery when bumped off the lane centre,
 * - safe, blind-spot-aware lane changes when closed on by slower traffic,
 * - bounded lateral movement (no teleporting sideways / crab-walking),
 * - cooldowns so agents do not dart left/right every frame.
 */
export function stepLane(state: LaneState, params: LaneStepParams): LaneState {
  const { profile, dt, speed, ownHalfWidth, blockers } = params;
  const n = lanesPerDir(profile);
  const safeDt = Math.max(0, Math.min(dt, 0.25));
  const rng = params.rng ?? Math.random;
  const aggression = params.aggression ?? 0.55;
  state.dir = state.dir === -1 ? -1 : 1;
  state.lane = Math.max(0, Math.min(n - 1, state.lane));
  state.targetLane = Math.max(0, Math.min(n - 1, state.targetLane));
  state.laneCooldown = Math.max(0, state.laneCooldown - safeDt);

  // Clamp lateral inside the playable side first (shoulder/boundary escape).
  state.lateral = clampLateralToSide(profile, state.dir, state.lateral, ownHalfWidth);

  const currentCenter = laneCenterOffset(profile, state.lane, state.dir);
  const safeMargin = safeLaneMargin(profile, ownHalfWidth);
  const offCenter = Math.abs(state.lateral - currentCenter);

  // Recovery has priority over discretionary changes.
  if (!state.changing && offCenter > safeMargin + LANE_CONSTANTS.recoveryTrigger) {
    state.targetLane = nearestLane(profile, state.dir, state.lateral);
  }

  const allowChange = params.allowLaneChange !== false;

  if (!state.changing && state.targetLane === state.lane && allowChange && state.laneCooldown <= 0 && n > 1) {
    // Stay put if the agent is itself still moving laterally into its lane.
    const closedOn = hasAheadBlocker(profile, state, speed, ownHalfWidth, blockers);
    if (closedOn) {
      // Try adjacent lanes, preferring the overtaking side (+1) when valid.
      const candidates: number[] = [];
      if (state.lane + 1 < n) candidates.push(state.lane + 1);
      if (state.lane - 1 >= 0) candidates.push(state.lane - 1);
      let picked = -1;
      for (let i = 0; i < candidates.length; i++) {
        const cand = candidates[i];
        if (!isLaneChangeClear(profile, state.dir, cand, ownHalfWidth, state.lateral, blockers)) continue;
        if (hasCloseRearBlocker(profile, state.dir, cand, ownHalfWidth, speed, blockers)) continue;
        // Check the lane the agent is leaving as well (another car racing up).
        if (!isLaneChangeClear(profile, state.dir, state.lane, ownHalfWidth, state.lateral, blockers, 8, 12)) {
          // A car alongside in our own lane blocks the move.
          let alongside = false;
          const ownCenter = laneCenterOffset(profile, state.lane, state.dir);
          for (let k = 0; k < blockers.length; k++) {
            const b = blockers[k];
            const bHalf = b.halfWidth ?? LANE_CONSTANTS.assumedHalfWidth;
            if (Math.abs(b.ahead) < 8 && Math.abs(b.lateral - ownCenter) < ownHalfWidth + bHalf + 0.35) {
              alongside = true;
              break;
            }
          }
          if (alongside) continue;
        }
        picked = cand;
        break;
      }
      if (picked >= 0 && rng() < 0.35 + aggression * 0.6) {
        state.targetLane = picked;
        state.changing = true;
        state.laneCooldown = LANE_CONSTANTS.cooldownMin + rng() * (LANE_CONSTANTS.cooldownMax - LANE_CONSTANTS.cooldownMin);
      }
    }
  }

  // Track lateral motion toward the target lane centre with bounded speed.
  const targetLateral = laneCenterOffset(profile, state.targetLane, state.dir);
  const maxLat = lateralSpeedCap(speed) * safeDt;
  let delta = targetLateral - state.lateral;
  if (Math.abs(delta) <= 0.08) {
    delta = Math.abs(delta) < 0.005 ? 0 : delta * Math.min(1, safeDt * 8);
    // Settle smoothly; snap tiny residuals so cars do not jitter.
    if (Math.abs(delta) < 0.002) delta = 0;
  } else if (Math.abs(delta) > maxLat) {
    delta = Math.sign(delta) * maxLat;
  } else {
    // Ease near the target to avoid overshoot.
    delta *= Math.min(1, safeDt * 6 + 0.2);
  }
  state.lateral += delta;
  state.lateralVel = safeDt > 1e-5 ? delta / safeDt : 0;

  // Arrive: switch logical lane once lateral is close to the target centre.
  if (state.targetLane !== state.lane) {
    const dist = Math.abs(state.lateral - targetLateral);
    const arrived = dist < Math.max(0.22, Math.min(0.4, maxLat * 1.4));
    if (arrived) {
      state.lane = state.targetLane;
      state.lateral = targetLateral;
      state.lateralVel = 0;
      state.changing = false;
      if (state.laneCooldown <= 0) {
        state.laneCooldown = LANE_CONSTANTS.cooldownMin * 0.5;
      }
    }
  } else if (!state.changing) {
    // Centring in the current lane: snap when within millimetres to stop drift.
    const center = laneCenterOffset(profile, state.lane, state.dir);
    if (Math.abs(state.lateral - center) < 0.004) {
      state.lateral = center;
      state.lateralVel = 0;
    }
  }

  // Re-clamp after integration.
  state.lateral = clampLateralToSide(profile, state.dir, state.lateral, ownHalfWidth);
  return state;
}

/**
 * Force an agent into a lane centre after a recycle/teleport, choosing the lane
 * with no nearby occupancy so cars never respawn inside another vehicle.
 */
export function resetLaneAfterRecycle(
  state: LaneState,
  profile: RoadProfile,
  ownHalfWidth: number,
  blockers: readonly LaneBlocker[],
  preferredLane?: number,
): LaneState {
  const n = lanesPerDir(profile);
  const preferred = preferredLane ?? state.lane;
  const choice = pickRecycleLane(profile, state.dir, ownHalfWidth, blockers, preferred);
  const clamped = Math.max(0, Math.min(n - 1, choice.lane));
  state.lane = clamped;
  state.targetLane = clamped;
  state.lateral = choice.lateral;
  state.lateralVel = 0;
  state.changing = false;
  state.laneCooldown = LANE_CONSTANTS.cooldownMin * 0.5;
  return state;
}

/** Rebase a recycled agent's relative blocker list into the new local frame would
 * happen in the caller; this helper only checks whether the target lane centre
 * would overlap any blocker at the recycle point (supports occupancy pre-checks).
 */
export function recycleSpotOccupied(
  profile: RoadProfile,
  dir: 1 | -1,
  lane: number,
  ownHalfWidth: number,
  blockers: readonly LaneBlocker[],
  halfLength = 2.3,
): boolean {
  const center = laneCenterOffset(profile, lane, dir);
  for (let i = 0; i < blockers.length; i++) {
    const b = blockers[i];
    const bHalf = b.halfWidth ?? LANE_CONSTANTS.assumedHalfWidth;
    const lateralOverlap = Math.abs(b.lateral - center) < ownHalfWidth + bHalf + 0.4;
    const longitudinalOverlap = Math.abs(b.ahead) < halfLength + 3.2;
    if (lateralOverlap && longitudinalOverlap) return true;
  }
  return false;
}
