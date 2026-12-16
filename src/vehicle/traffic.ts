import * as THREE from 'three';
import type { RoadQuery, WorldSampler } from '../core/types';

/**
 * AI traffic. Stub (swarm task V) — real version spawns cars that follow
 * the road splines, avoid each other and the player, and respawn.
 */
export class TrafficSystem {
  readonly group = new THREE.Group();

  constructor(scene: THREE.Scene, _world: WorldSampler, _roads: RoadQuery) {
    scene.add(this.group);
  }

  update(_dt: number, _playerPos: THREE.Vector3): void {
    /* stub */
  }
}
