import type * as THREE from 'three';
import type { CarTelemetry, RoadQuery, SprintState, WorldSampler } from '../core/types';

/**
 * Horizon Sprint: timed run through glowing gates around the highway loop.
 * Stub (wave 2, gameplay agent) — the real implementation builds the gates,
 * HUD overlay, timing and best-time persistence.
 */
export class SprintMode {
  constructor(
    _scene: THREE.Scene,
    _world: WorldSampler,
    _roads: RoadQuery,
    _overlayRoot: HTMLElement,
  ) {
    /* stub */
  }

  start(): { position: THREE.Vector3; yaw: number } | null {
    return null;
  }

  stop(): void {
    /* stub */
  }

  update(_dt: number, _telemetry: CarTelemetry): void {
    /* stub */
  }

  isActive(): boolean {
    return false;
  }

  getState(): SprintState {
    return {
      status: 'idle',
      elapsed: 0,
      gateIndex: 0,
      gateCount: 0,
      distanceToNext: Infinity,
      bearingToNext: 0,
      bestTime: null,
      lastTime: null,
      newBest: false,
    };
  }

  dispose(): void {
    /* stub */
  }
}
