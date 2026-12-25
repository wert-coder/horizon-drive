/**
 * Runtime lane-AI helpers shared by static traffic (`traffic.ts`) and the
 * Endless Highway fleet (`endless.ts`). All hot-path collection reuses pooled
 * objects; no per-frame allocations.
 */

import type { RoadProfile } from '../shared/road-profile';
import { laneCenterOf, safeLaneMargin } from '../shared/road-profile';
import type { LaneBlocker, LaneStepParams, LaneState } from '../shared/lanes';

/** Reusable blocker list passed into `stepLane` / lane clearance helpers. */
export class LaneBlockerList {
  private readonly pool: LaneBlocker[] = [];
  /** Live blockers for the current step (same array reference every frame). */
  readonly items: LaneBlocker[] = [];

  reset(): void {
    const pool = this.pool;
    const items = this.items;
    for (let i = 0; i < items.length; i++) pool.push(items[i]);
    items.length = 0;
  }

  add(ahead: number, lateral: number, speed: number, halfWidth = 1.0): void {
    let b = this.pool.pop();
    if (!b) b = { ahead: 0, lateral: 0, speed: 0, halfWidth: 1 };
    b.ahead = ahead;
    b.lateral = lateral;
    b.speed = speed;
    b.halfWidth = halfWidth;
    this.items.push(b);
  }

  get count(): number {
    return this.items.length;
  }
}

/** Preallocated scratch params for the shared lane state machine. */
export function createLaneStepParams(
  profile: RoadProfile,
  ownHalfWidth: number,
  ownHalfLength: number,
): LaneStepParams {
  return {
    profile,
    dt: 0,
    speed: 0,
    ownHalfWidth,
    ownHalfLength,
    blockers: [],
    rng: Math.random,
    aggression: 0.55,
    allowLaneChange: true,
    cruiseOffset: 0,
    forceChange: false,
    signalTime: 0.6,
    blockedLaneMask: 0,
  };
}

/** Signed lateral offset relative to the agent's current lane centre (m). */
export function laneOffsetFromCenter(profile: RoadProfile, state: LaneState): number {
  return state.lateral - laneCenterOf(profile, state.lane, state.dir);
}

/** Maximum in-lane cruise/avoidance offset for a vehicle half width (m). */
export function cruiseMargin(profile: RoadProfile, ownHalfWidth: number): number {
  return safeLaneMargin(profile, ownHalfWidth);
}

/**
 * Deterministic gentle in-lane wobble plus optional avoidance offset, always
 * kept inside the lane's safe margin so paint lines are never crossed.
 */
export function computeCruiseOffset(
  profile: RoadProfile,
  ownHalfWidth: number,
  phase: number,
  avoidance: number,
): number {
  const margin = cruiseMargin(profile, ownHalfWidth);
  const wobble = Math.sin(phase) * margin * 0.14;
  const raw = wobble + avoidance;
  return raw < -margin ? -margin : raw > margin ? margin : raw;
}
