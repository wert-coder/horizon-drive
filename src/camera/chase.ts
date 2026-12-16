import * as THREE from 'three';
import type { WorldSampler } from '../core/types';
import type { Car } from '../vehicle/car';

/**
 * Smooth chase / far / hood camera. Mode 0 = chase, 1 = far, 2 = hood.
 * The camera never clips under the terrain.
 */
export class ChaseCamera {
  mode = 0;

  private smoothPos = new THREE.Vector3();
  private desired = new THREE.Vector3();
  private look = new THREE.Vector3();
  private tmp = new THREE.Vector3();
  private fov = 62;

  constructor(
    private camera: THREE.PerspectiveCamera,
    private car: Car,
    private world: WorldSampler,
  ) {}

  toggle(): void {
    this.mode = (this.mode + 1) % 3;
  }

  /** Place the camera immediately behind the car (after spawn / reset). */
  snap(): void {
    const t = this.car.telemetry;
    this.desired.copy(t.position).addScaledVector(t.forward, -8);
    this.desired.y += 3.2;
    this.smoothPos.copy(this.desired);
    this.camera.position.copy(this.desired);
    this.look.copy(t.position).addScaledVector(t.forward, 6);
    this.look.y += 1.4;
    this.camera.lookAt(this.look);
    this.fov = 62;
    this.camera.fov = 62;
    this.camera.updateProjectionMatrix();
  }

  update(dt: number): void {
    const t = this.car.telemetry;
    const speed = Math.min(Math.abs(t.speedKph) / 240, 1);

    if (this.mode === 2) {
      this.camera.position.copy(t.position).addScaledVector(t.forward, 0.4);
      this.camera.position.y += 1.15;
      this.tmp.copy(t.position).addScaledVector(t.forward, 20);
      this.tmp.y += 1.1;
      this.camera.lookAt(this.tmp);
    } else {
      const back = this.mode === 0 ? 7.4 + speed * 2.4 : 13.5 + speed * 2;
      const height = this.mode === 0 ? 3.1 : 5.6;

      this.desired.copy(t.position).addScaledVector(t.forward, -back);
      this.desired.y += height;
      const ground = this.world.heightAt(this.desired.x, this.desired.z) + 1.2;
      if (this.desired.y < ground) this.desired.y = ground;

      const k = 1 - Math.exp(-7.5 * dt);
      this.smoothPos.lerp(this.desired, k);

      const ground2 = this.world.heightAt(this.smoothPos.x, this.smoothPos.z) + 0.8;
      if (this.smoothPos.y < ground2) this.smoothPos.y = ground2;

      this.camera.position.copy(this.smoothPos);

      this.look.copy(t.position).addScaledVector(t.forward, 6 + speed * 7);
      this.look.y += 1.4;
      this.camera.lookAt(this.look);

      // Subtle speed shake.
      const shake = speed * speed * 0.05;
      if (shake > 0.002) {
        this.camera.position.x += (Math.random() - 0.5) * shake;
        this.camera.position.y += (Math.random() - 0.5) * shake;
      }
    }

    const targetFov = 62 + speed * 15;
    this.fov += (targetFov - this.fov) * Math.min(1, dt * 3);
    this.camera.fov = this.fov;
    this.camera.updateProjectionMatrix();
  }
}
