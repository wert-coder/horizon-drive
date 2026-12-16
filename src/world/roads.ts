import * as THREE from 'three';
import type { RoadHit, RoadQuery, RoadSpline } from '../core/types';
import type { Terrain } from './terrain';

/**
 * Road network. Stub (swarm task W1) — real version builds spline loops,
 * ribbon meshes, and a fast nearest-point query.
 */
export class Roads implements RoadQuery {
  readonly splines: RoadSpline[] = [];

  constructor(_scene: THREE.Scene, _terrain: Terrain) {
    /* stub */
  }

  closest(_x: number, _z: number, _maxDistance = 50): RoadHit | null {
    return null;
  }
}
