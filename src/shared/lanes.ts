/**
 * Pure lane discipline state machine shared by traffic AI, QA probes and
 * (later) authoritative race validation.
 *
 * Conventions
 * - Lateral offsets are metres from the road centreline along the tangent-fixed
 *   right vector `(rx = tz, rz = -tx)`. Signed lane centres are
 *   `dir * profile.laneCentersByDir[lane]`: positive = right of the direction
 *   of travel for dir=+1, mirrored (negative) for dir=-1.
 * - Lane indices are 0..profile.lanesPerDir-1 counted from the road centre
 *   outward on the driver's own side (right-hand traffic).
 * - Everything here is allocation-free when callers pass scratch objects and
 *   arrays; no three.js / DOM imports.
 */

import type { RoadProfile } from './road-profile';
import { laneCenterOf } from './road-profile';

export type LanePhase = 'cruise' | 'signal' | 'change' | 'recover';

export interface LaneState {
  /** +1 or -1 along the road tangent. */
  dir: 1 | -1;
  /** Current committed lane index (0..lanesPerDir-1). */
  lane: number;
  /** Lane currently being signalled/sought. Equals `lane` when centred. */
  targetLane: number;
  /** Current signed lateral offset from the centreline (m), tangent-fixed R. */
  lateral: number;
  /** Lateral velocity (m/s) along tangent-fixed R; path yaw uses dir * this. */
  lateralVel: number;
  /** Seconds until another discretionary lane change is allowed. */
  laneCooldown: number;
  /** True while moving laterally toward a lane/recovery centre. */
  changing: boolean;
  /** Explicit phase: cruise, signal (indicator), change, recover. */
  phase: LanePhase;
  /** Seconds remaining in the current signal phase. */
  timer: number;
  /** Nearest legal lane chosen for contact recovery. */
  recoveryLane: number;
  /** Lateral position when the active lane change began (m). */
  changeFrom: number;
  /** Target lane-centre position of the active change (m). */
  changeTo: number;
  /** Elapsed seconds in the active lane change. */
  changeElapsed: number;
  /** Total duration of the active lane change (s). */
  changeDuration: number;
}

export interface LaneBlocker {
  /** Signed longitudinal position relative to the agent along travel (m). + = ahead. */
  ahead: number;
  /** Signed lateral offset from the centreline along fixed R (m). */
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
  /** Half length of the agent's body (m); defaults to 2.12. */
  ownHalfLength?: number;
  /** Other vehicles relative to this agent. */
  blockers: readonly LaneBlocker[];
  /** Uniform random source (0..1); used for hand-over timing only. */
  rng?: () => number;
  /** 0..1 eagerness for discretionary lane changes (default 0.55). */
  aggression?: number;
  /** When false, only recovery/centring to the current lane is allowed. */
  allowLaneChange?: boolean;
  /** Optional in-lane avoidance/wobble offset relative to lane centre (m). */
  cruiseOffset?: number;
  /** Force a discretionary lane change even without a slower car ahead. */
  forceChange?: boolean;
  /** Seconds the indicator stays on before committing (default 0.55). */
  signalTime?: number;
  /** Bitmask of lane indices blocked by static obstacles/rails (bit i = lane i). */
  blockedLaneMask?: number;
}

export interface LaneConstants {
  /** Minimum longitudinal gap ahead before considering a lane change (m). */
  lookAhead: number;
  /** Longitudinal clearance required in the target lane ahead (m). */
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
  /** Half-length assumed when callers omit ownHalfLength (m). */
  assumedHalfLength: number;
  /** Distance from a lane centre tolerated before recovering (m). */
  recoveryTrigger: number;
  /** Cooldown range after a lane change (s). */
  cooldownMin: number;
  cooldownMax: number;
  /** Indicator-on time before the lateral move starts (s). */
  signalTime: number;
  /** Extra distance beyond full car length that counts as a blind spot (m). */
  blindSpotExtra: number;
  /** Minimum / maximum smooth lane-change duration (s). */
  minChangeDuration: number;
  maxChangeDuration: number;
}

export const LANE_CONSTANTS: LaneConstants = {
  lookAhead: 42,
  targetAheadClear: 18,
  targetBehindClear: 11,
  sideMargin: 0.55,
  maxLateralSpeed: 4.2,
  lateralSpeedPerSpeed: 0.16,
  assumedHalfWidth: 1.0,
  assumedHalfLength: 2.12,
  recoveryTrigger: 0.42,
  cooldownMin: 4.5,
  cooldownMax: 9.0,
  signalTime: 0.55,
  blindSpotExtra: 2.0,
  minChangeDuration: 1.2,
  maxChangeDuration: 1.8,
};

function clampNum(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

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
  const lateral = center + lateralOffset;
  return {
    dir,
    lane: idx,
    targetLane: idx,
    lateral,
    lateralVel: 0,
    laneCooldown: 0.5,
    changing: false,
    phase: 'cruise',
    timer: 0,
    recoveryLane: idx,
    changeFrom: lateral,
    changeTo: center,
    changeElapsed: 0,
    changeDuration: 0,
  };
}

/** Reset an existing state in place onto a legal lane centre (recycle/spawn). */
export function resetLaneAt(
  state: LaneState,
  profile: RoadProfile,
  dir: 1 | -1,
  lane: number,
  lateralOffset = 0,
): LaneState {
  const n = lanesPerDir(profile);
  const idx = Math.max(0, Math.min(n - 1, Math.floor(lane)));
  const center = laneCenterOffset(profile, idx, dir);
  state.dir = dir === -1 ? -1 : 1;
  state.lane = idx;
  state.targetLane = idx;
  state.lateral = center + lateralOffset;
  state.lateralVel = 0;
  state.changing = false;
  state.phase = 'cruise';
  state.timer = 0;
  state.recoveryLane = idx;
  state.changeFrom = state.lateral;
  state.changeTo = center;
  state.changeElapsed = 0;
  state.changeDuration = 0;
  state.laneCooldown = 0.8;
  return state;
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
 * Path-aligned yaw for a lane state. `tangentYaw` is the heading of the
 * direction of travel (dir * tangent); lateral velocity is converted from
 * tangent-fixed R into the direction-relative right frame first.
 */
export function travelPathYaw(tangentYaw: number, state: LaneState, speed: number): number {
  return pathAlignedYaw(tangentYaw, state.lateralVel * state.dir, speed);
}

/**
 * True when `ahead` falls inside the longitudinal blind-spot/projection window
 * used for target-lane clearance checks.
 */
export function inLaneClearanceWindow(ahead: number, frontGap: number, backGap: number): boolean {
  return ahead > -backGap && ahead < frontGap;
}

/**
 * Legacy clearance check (kept for contract compatibility). Prefer
 * `isLaneChangeSafe`, which uses speed-scaled gaps and the full alongside
 * blind spot without blocking on the slower leader in the current lane.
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
  for (let i = 0; i < blockers.length; i++) {
    const b = blockers[i];
    if (!inLaneClearanceWindow(b.ahead, frontGap, backGap)) continue;
    const bHalf = b.halfWidth ?? LANE_CONSTANTS.assumedHalfWidth;
    const lateralGap = Math.abs(b.lateral - targetCenter);
    const required = ownHalfWidth + bHalf + LANE_CONSTANTS.sideMargin;
    const sweepMin = Math.min(lateral, targetCenter) - ownHalfWidth;
    const sweepMax = Math.max(lateral, targetCenter) + ownHalfWidth;
    const bMin = b.lateral - bHalf;
    const bMax = b.lateral + bHalf;
    const overlapsTarget = lateralGap < required;
    const overlapsSweep = bMax > sweepMin - LANE_CONSTANTS.sideMargin && bMin < sweepMax + LANE_CONSTANTS.sideMargin;
    if (overlapsTarget || overlapsSweep) return false;
  }
  return true;
}

/**
 * Full lane-change clearance used by traffic AI:
 * - target lane must exist,
 * - no car may sit in the alongside blind spot |ahead| < carLength + 2 m
 *   anywhere inside the lateral sweep corridor (current lane + target lane),
 * - target-lane cars ahead/behind need speed-scaled gaps.
 * A slower leader in the current lane beyond the blind spot does NOT block the
 * move (that leader is the reason for overtaking in the first place).
 */
export function isLaneChangeSafe(
  profile: RoadProfile,
  dir: 1 | -1,
  targetLane: number,
  ownHalfWidth: number,
  ownHalfLength: number,
  speed: number,
  currentLateral: number,
  blockers: readonly LaneBlocker[],
): boolean {
  const n = lanesPerDir(profile);
  if (targetLane < 0 || targetLane >= n) return false;
  const targetCenter = laneCenterOffset(profile, targetLane, dir);
  const blindSpot = ownHalfLength * 2 + LANE_CONSTANTS.blindSpotExtra;
  const sideMargin = LANE_CONSTANTS.sideMargin;
  const sweepMin = Math.min(currentLateral, targetCenter) - ownHalfWidth - sideMargin;
  const sweepMax = Math.max(currentLateral, targetCenter) + ownHalfWidth + sideMargin;
  const ownSpeed = Math.max(0, speed);

  for (let i = 0; i < blockers.length; i++) {
    const b = blockers[i];
    const bHalf = b.halfWidth ?? LANE_CONSTANTS.assumedHalfWidth;
    const bLat = b.lateral;
    const sweepOverlap = bLat + bHalf > sweepMin && bLat - bHalf < sweepMax;
    // Blind spot: any car alongside within carLength + 2 m in the swept corridor.
    if (Math.abs(b.ahead) < blindSpot && sweepOverlap) return false;

    const targetOverlap = Math.abs(bLat - targetCenter) < ownHalfWidth + bHalf + sideMargin;
    if (!targetOverlap) continue;

    if (b.ahead >= 0) {
      const closing = Math.max(0, ownSpeed - b.speed);
      const requiredFront = Math.max(
        LANE_CONSTANTS.targetAheadClear,
        8 + 0.55 * closing + 0.25 * ownSpeed,
      );
      if (b.ahead < requiredFront) return false;
    } else {
      const closingBehind = Math.max(0, b.speed - ownSpeed);
      const requiredBehind = Math.max(
        LANE_CONSTANTS.targetBehindClear,
        6 + 0.5 * closingBehind + 0.15 * ownSpeed,
      );
      if (-b.ahead < requiredBehind) return false;
    }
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

export interface RecycleSlotPick {
  lane: number;
  lateral: number;
  /** True when the chosen lane is clear by the requested longitudinal margin. */
  clear: boolean;
  /** Smallest longitudinal clearance (m) found for the chosen lane. */
  clearance: number;
}

/**
 * Occupancy-safe recycle selection. Checks every lane against all blockers:
 * a lane is blocked when another car is laterally overlapping and closer than
 * `halfLength * 2 + 0.12 + margin` along the road. Prefers the requested lane
 * when it is clear, otherwise the lane with the largest clearance. `clear`
 * is false when no lane meets the margin (caller should defer/shift spacing).
 */
export function pickRecycleSlot(
  profile: RoadProfile,
  dir: 1 | -1,
  ownHalfWidth: number,
  blockers: readonly LaneBlocker[],
  preferredLane = 0,
  halfLength = LANE_CONSTANTS.assumedHalfLength,
  margin = 6,
): RecycleSlotPick {
  const n = lanesPerDir(profile);
  const pref = Math.max(0, Math.min(n - 1, preferredLane));
  const minCenterGap = halfLength * 2 + 0.12 + Math.max(0, margin);
  let chosenLane = pref;
  let chosenClearance = -Infinity;
  let chosenClear = false;
  for (let lane = 0; lane < n; lane++) {
    const center = laneCenterOffset(profile, lane, dir);
    let laneClearance = Infinity;
    for (let i = 0; i < blockers.length; i++) {
      const b = blockers[i];
      const bHalf = b.halfWidth ?? LANE_CONSTANTS.assumedHalfWidth;
      if (Math.abs(b.lateral - center) >= ownHalfWidth + bHalf + 0.35) continue;
      const gap = Math.abs(b.ahead) - minCenterGap;
      if (gap < laneClearance) laneClearance = gap;
    }
    if (laneClearance === Infinity) laneClearance = 999;
    const clear = laneClearance >= 0;
    // Prefer clear lanes; when tied prefer the requested lane, otherwise the
    // lane with the largest gap so deferral is rarely required.
    let better = false;
    if (clear !== chosenClear) better = clear;
    else if (clearanceBetter(laneClearance, chosenClearance)) better = true;
    if (better) {
      chosenLane = lane;
      chosenClearance = laneClearance;
      chosenClear = clear;
    } else if (clear && lane === pref && chosenClear && Math.abs(chosenClearance - laneClearance) < 0.0001) {
      chosenLane = lane;
    }
    if (clear && lane === pref) {
      chosenLane = lane;
      chosenClearance = laneClearance;
      chosenClear = true;
      break;
    }
  }
  return {
    lane: chosenLane,
    lateral: laneCenterOffset(profile, chosenLane, dir),
    clear: chosenClear,
    clearance: chosenClearance,
  };
}

function clearanceBetter(a: number, b: number): boolean {
  return a > b;
}

function hasAheadBlocker(
  profile: RoadProfile,
  state: LaneState,
  speed: number,
  ownHalfWidth: number,
  blockers: readonly LaneBlocker[],
): boolean {
  const center = laneCenterOffset(profile, state.lane, state.dir);
  const window = Math.max(32, speed * 1.85);
  for (let i = 0; i < blockers.length; i++) {
    const b = blockers[i];
    if (b.ahead <= 0 || b.ahead > window) continue;
    const bHalf = b.halfWidth ?? LANE_CONSTANTS.assumedHalfWidth;
    if (Math.abs(b.lateral - center) > ownHalfWidth + bHalf + LANE_CONSTANTS.sideMargin) continue;
    if (b.speed < speed - 0.3) return true;
  }
  return false;
}

/** Enter contact-recovery mode toward the nearest legal lane centre. */
export function enterLaneRecovery(
  state: LaneState,
  profile: RoadProfile,
  ownHalfWidth: number,
): LaneState {
  const n = lanesPerDir(profile);
  state.dir = state.dir === -1 ? -1 : 1;
  state.lane = Math.max(0, Math.min(n - 1, Math.floor(state.lane)));
  state.lateral = clampLateralToSide(profile, state.dir, state.lateral, ownHalfWidth);
  const recovery = nearestLane(profile, state.dir, state.lateral);
  state.recoveryLane = recovery;
  state.targetLane = recovery;
  state.phase = 'recover';
  state.timer = 0;
  state.changing = true;
  state.changeElapsed = 0;
  state.changeDuration = 0;
  return state;
}

/**
 * Apply a lateral contact impulse (m along tangent-fixed R) to a lane state,
 * clamp it inside the agent's own side corridor and start recovery.
 */
export function applyLaneImpulse(
  state: LaneState,
  profile: RoadProfile,
  ownHalfWidth: number,
  deltaLateral: number,
): LaneState {
  state.lateral = clampLateralToSide(profile, state.dir, state.lateral + deltaLateral, ownHalfWidth);
  return enterLaneRecovery(state, profile, ownHalfWidth);
}

function moveLateral(
  state: LaneState,
  profile: RoadProfile,
  targetLateral: number,
  speed: number,
  safeDt: number,
  ownHalfWidth: number,
  recovery: boolean,
): number {
  const delta = targetLateral - state.lateral;
  const absDelta = Math.abs(delta);
  if (Math.abs(speed) < 0.5) {
    // Never strafe on the spot: hold lateral position while stationary.
    state.lateralVel = 0;
    return absDelta;
  }
  const maxStep = lateralSpeedCap(speed) * safeDt * (recovery ? 0.95 : 1);
  if (absDelta <= 0.002 || maxStep <= 1e-7) {
    if (absDelta <= 0.002) {
      state.lateral = targetLateral;
      state.lateralVel = 0;
    }
    return absDelta;
  }
  const gain = recovery ? 5.0 : 4.5;
  let step = delta * Math.min(1, gain * safeDt);
  if (Math.abs(step) > maxStep) step = Math.sign(delta) * maxStep;
  state.lateral += step;
  state.lateral = clampLateralToSide(profile, state.dir, state.lateral, ownHalfWidth);
  state.lateralVel = safeDt > 1e-5 ? step / safeDt : 0;
  return Math.abs(targetLateral - state.lateral);
}

function stepRecovery(
  state: LaneState,
  profile: RoadProfile,
  speed: number,
  safeDt: number,
  ownHalfWidth: number,
): void {
  const n = lanesPerDir(profile);
  state.recoveryLane = Math.max(0, Math.min(n - 1, Math.floor(state.recoveryLane)));
  state.targetLane = state.recoveryLane;
  state.changing = true;
  const targetLateral = laneCenterOffset(profile, state.recoveryLane, state.dir);
  if (Math.abs(targetLateral - state.lateral) <= 0.04) {
    state.lateral = targetLateral;
    state.lateralVel = 0;
    state.lane = state.recoveryLane;
    state.targetLane = state.lane;
    state.phase = 'cruise';
    state.changing = false;
    state.timer = 0;
    state.changeFrom = targetLateral;
    state.changeTo = targetLateral;
    state.changeElapsed = 0;
    state.changeDuration = 0;
    state.laneCooldown = Math.max(state.laneCooldown, LANE_CONSTANTS.cooldownMin * 0.5);
    return;
  }
  const remaining = moveLateral(state, profile, targetLateral, speed, safeDt, ownHalfWidth, true);
  if (remaining <= 0.04) {
    state.lateral = targetLateral;
    state.lateralVel = 0;
    state.lane = state.recoveryLane;
    state.targetLane = state.lane;
    state.phase = 'cruise';
    state.changing = false;
    state.timer = 0;
    state.changeFrom = targetLateral;
    state.changeTo = targetLateral;
    state.changeElapsed = 0;
    state.changeDuration = 0;
    state.laneCooldown = Math.max(state.laneCooldown, LANE_CONSTANTS.cooldownMin * 0.5);
  }
}

/**
 * Advance the lane state machine one step. Handles:
 * - signal -> smooth eased lane change with full blind-spot-aware clearance,
 *   abort/return when clearance is lost,
 * - contact recovery toward the nearest legal lane center,
 * - bounded in-lane cruise offset (never touches a lane line),
 * - cooldowns so agents do not dart left/right every frame.
 */
export function stepLane(state: LaneState, params: LaneStepParams): LaneState {
  const { profile, dt, speed, ownHalfWidth, blockers } = params;
  const n = lanesPerDir(profile);
  const safeDt = Math.max(0, Math.min(dt, 0.25));
  const rng = params.rng ?? Math.random;
  const aggression = params.aggression ?? 0.55;
  const ownHalfLength = params.ownHalfLength ?? LANE_CONSTANTS.assumedHalfLength;

  state.dir = state.dir === -1 ? -1 : 1;
  state.lane = Math.max(0, Math.min(n - 1, Math.floor(state.lane)));
  state.targetLane = Math.max(0, Math.min(n - 1, Math.floor(state.targetLane)));
  if (!Number.isFinite(state.recoveryLane)) state.recoveryLane = state.lane;
  state.recoveryLane = Math.max(0, Math.min(n - 1, Math.floor(state.recoveryLane)));
  if (state.phase !== 'cruise' && state.phase !== 'signal' && state.phase !== 'change' && state.phase !== 'recover') {
    state.phase = 'cruise';
  }
  state.timer = Math.max(0, (Number.isFinite(state.timer) ? state.timer : 0) - safeDt);
  state.laneCooldown = Math.max(0, (Number.isFinite(state.laneCooldown) ? state.laneCooldown : 0) - safeDt);
  state.lateral = clampLateralToSide(profile, state.dir, state.lateral, ownHalfWidth);

  const blockedMask = params.blockedLaneMask ?? 0;
  const allowChange = params.allowLaneChange !== false;
  const parked = Math.abs(speed) < 0.5;

  const safeMargin = safeLaneMargin(profile, ownHalfWidth);
  const rawOffset = params.cruiseOffset ?? 0;
  const cruiseOffset = Math.max(-safeMargin, Math.min(safeMargin, Number.isFinite(rawOffset) ? rawOffset : 0));

  // A signal is cancelled outright when lane changes are disabled (contact
  // stun / bump): never commit into a lane we can no longer check.
  if (!allowChange && state.phase === 'signal') {
    state.targetLane = state.lane;
    state.phase = 'cruise';
    state.timer = 0;
    state.changing = false;
  }

  if (state.phase === 'change') {
    const stillSafe =
      (blockedMask & (1 << state.targetLane)) === 0 &&
      isLaneChangeSafe(
        profile,
        state.dir,
        state.targetLane,
        ownHalfWidth,
        ownHalfLength,
        speed,
        state.lateral,
        blockers,
      );
    if (!stillSafe) {
      // Clearance lost: abort and return smoothly to the lane we left.
      state.targetLane = state.lane;
      state.recoveryLane = state.lane;
      state.phase = 'recover';
      state.changing = true;
      state.timer = 0;
      state.changeElapsed = 0;
      state.changeDuration = 0;
      state.laneCooldown = Math.max(state.laneCooldown, 1.5);
      stepRecovery(state, profile, speed, safeDt, ownHalfWidth);
      return state;
    }
    if (parked) {
      // Freeze the trajectory when stopped (no lateral strafing in place).
      state.lateralVel = 0;
      return state;
    }
    const duration = Math.max(0.01, state.changeDuration);
    state.changeElapsed = Math.min(duration, state.changeElapsed + safeDt);
    const t = state.changeElapsed / duration;
    const ease = t * t * (3 - 2 * t);
    const dEase = 6 * t * (1 - t);
    const from = state.changeFrom;
    const to = state.changeTo;
    state.lateral = from + (to - from) * ease;
    state.lateralVel = ((to - from) * dEase) / duration;
    if (state.changeElapsed >= duration - 1e-6) {
      state.lateral = to;
      state.lateralVel = 0;
      state.lane = state.targetLane;
      state.recoveryLane = state.lane;
      state.phase = 'cruise';
      state.changing = false;
      state.timer = 0;
      state.laneCooldown =
        LANE_CONSTANTS.cooldownMin + rng() * (LANE_CONSTANTS.cooldownMax - LANE_CONSTANTS.cooldownMin);
      state.changeFrom = to;
      state.changeTo = to;
      state.changeElapsed = 0;
      state.changeDuration = 0;
    }
    state.lateral = clampLateralToSide(profile, state.dir, state.lateral, ownHalfWidth);
    return state;
  }

  if (state.phase === 'signal') {
    const candidate = state.targetLane;
    const safe =
      candidate !== state.lane &&
      (blockedMask & (1 << candidate)) === 0 &&
      isLaneChangeSafe(
        profile,
        state.dir,
        candidate,
        ownHalfWidth,
        ownHalfLength,
        speed,
        state.lateral,
        blockers,
      );
    if (!safe) {
      state.targetLane = state.lane;
      state.phase = 'cruise';
      state.timer = 0;
      state.changing = false;
      state.laneCooldown = Math.max(state.laneCooldown, 1.2);
    } else if (state.timer <= 1e-4 && !parked) {
      const to = laneCenterOffset(profile, candidate, state.dir);
      const dist = Math.abs(to - state.lateral);
      const cap = lateralSpeedCap(speed);
      state.phase = 'change';
      state.changing = true;
      state.changeFrom = state.lateral;
      state.changeTo = to;
      state.changeElapsed = 0;
      state.changeDuration = Math.max(
        LANE_CONSTANTS.minChangeDuration,
        Math.min(LANE_CONSTANTS.maxChangeDuration, dist / Math.max(0.8, cap * 0.82)),
      );
      state.lateralVel = 0;
      state.timer = 0;
      return state;
    } else {
      // Hold a clean lane position while the indicator is on.
      const center = laneCenterOffset(profile, state.lane, state.dir);
      moveLateral(state, profile, center, speed, safeDt, ownHalfWidth, false);
      return state;
    }
  }

  if (state.phase === 'recover') {
    stepRecovery(state, profile, speed, safeDt, ownHalfWidth);
    return state;
  }

  // Cruise: recover first if contact displaced us past the safe margin.
  const center = laneCenterOffset(profile, state.lane, state.dir);
  const off = Math.abs(state.lateral - center);
  if (off > safeMargin + LANE_CONSTANTS.recoveryTrigger) {
    enterLaneRecovery(state, profile, ownHalfWidth);
    stepRecovery(state, profile, speed, safeDt, ownHalfWidth);
    return state;
  }

  // Deliberate lane change when closed on (or forced to yield).
  if (
    state.phase === 'cruise' &&
    state.targetLane === state.lane &&
    allowChange &&
    state.laneCooldown <= 0 &&
    n > 1 &&
    off <= safeMargin + 1e-3
  ) {
    const blocked = params.forceChange === true || hasAheadBlocker(profile, state, speed, ownHalfWidth, blockers);
    if (blocked) {
      for (let k = 0; k < 2; k++) {
        const cand = state.lane + (k === 0 ? 1 : -1);
        if (cand < 0 || cand >= n) continue;
        if (blockedMask & (1 << cand)) continue;
        if (
          !isLaneChangeSafe(
            profile,
            state.dir,
            cand,
            ownHalfWidth,
            ownHalfLength,
            speed,
            state.lateral,
            blockers,
          )
        ) {
          continue;
        }
        if (rng() < 0.55 + aggression * 0.45) {
          state.targetLane = cand;
          state.phase = 'signal';
          state.timer = params.signalTime ?? LANE_CONSTANTS.signalTime;
          state.changing = false;
        }
        break;
      }
    }
  }

  const targetOffset = state.phase === 'signal' ? 0 : cruiseOffset;
  const targetLateral = Math.max(
    center - safeMargin,
    Math.min(center + safeMargin, center + targetOffset),
  );
  moveLateral(state, profile, targetLateral, speed, safeDt, ownHalfWidth, false);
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
  const preferred = preferredLane ?? state.lane;
  const choice = pickRecycleSlot(profile, state.dir, ownHalfWidth, blockers, preferred);
  return resetLaneAt(state, profile, state.dir, choice.lane, 0);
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

/** Clamp a target lane index into the profile range (helper for runtime/QA). */
export function clampLaneIndex(profile: RoadProfile, lane: number): number {
  const n = lanesPerDir(profile);
  return Math.max(0, Math.min(n - 1, Math.floor(lane)));
}

export function clampLateral(v: number, lo: number, hi: number): number {
  return clampNum(v, lo, hi);
}
