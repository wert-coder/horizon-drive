import * as THREE from 'three';
import type { RoadQuery, SurfaceType, WorldSampler } from '../core/types';

/**
 * Terrain: heightfield ground. The real implementation (swarm task W1)
 * replaces this stub with noise-based terrain + road blending.
 */
export class Terrain implements WorldSampler {
  readonly size = 4000;
  readonly group = new THREE.Group();

  constructor(scene: THREE.Scene) {
    const geo = new THREE.PlaneGeometry(this.size, this.size, 8, 8);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshStandardMaterial({ color: 0x2f5d3a, roughness: 1, metalness: 0 });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.receiveShadow = true;
    this.group.add(mesh);
    scene.add(this.group);
  }

  setRoads(_roads: RoadQuery): void {
    /* stub */
  }

  heightAt(_x: number, _z: number): number {
    return 0;
  }

  normalAt(_x: number, _z: number, out = new THREE.Vector3()): THREE.Vector3 {
    return out.set(0, 1, 0);
  }

  surfaceAt(_x: number, _z: number): SurfaceType {
    return 'grass';
  }
}
