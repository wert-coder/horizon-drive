import * as THREE from 'three';
import type { Collider, ColliderWorld, RoadQuery, WorldSampler } from '../core/types';

/**
 * Trees, rocks, buildings, poles + collider queries.
 * Stub (swarm task W2) — real version scatters instanced props and builds
 * a spatial hash for collisions.
 */
export class PropSystem implements ColliderWorld {
  readonly group = new THREE.Group();

  constructor(scene: THREE.Scene, _world: WorldSampler, _roads: RoadQuery) {
    scene.add(this.group);
  }

  queryNear(_x: number, _z: number, _radius: number, out: Collider[]): Collider[] {
    out.length = 0;
    return out;
  }
}
