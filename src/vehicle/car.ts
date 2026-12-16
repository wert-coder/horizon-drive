import * as THREE from 'three';
import type {
  CarControls,
  CarTelemetry,
  ColliderWorld,
  RoadQuery,
  WorldSampler,
} from '../core/types';

/**
 * Player car. Stub (swarm task V) — real version implements a raycast
 * suspension vehicle with tire model, gearbox, boost, drift, effects.
 */
export class Car {
  readonly group = new THREE.Group();
  readonly telemetry: CarTelemetry;

  private speed = 0;
  private pos = new THREE.Vector3(0, 0, 0);
  private yaw = 0;

  constructor(
    private scene: THREE.Scene,
    private world: WorldSampler,
    _roads: RoadQuery,
    _colliders: ColliderWorld,
  ) {
    const body = new THREE.Mesh(
      new THREE.BoxGeometry(2, 0.8, 4),
      new THREE.MeshStandardMaterial({ color: 0xff5533, metalness: 0.6, roughness: 0.3 }),
    );
    body.position.y = 0.75;
    body.castShadow = true;
    this.group.add(body);
    scene.add(this.group);

    this.telemetry = {
      position: this.pos,
      quaternion: new THREE.Quaternion(),
      forward: new THREE.Vector3(0, 0, 1),
      velocity: new THREE.Vector3(),
      speedKph: 0,
      rpm: 0,
      gear: 1,
      boost: 1,
      boosting: false,
      drifting: false,
      slip: 0,
      surface: 'grass',
      wheels: [
        new THREE.Vector3(),
        new THREE.Vector3(),
        new THREE.Vector3(),
        new THREE.Vector3(),
      ],
      airborne: false,
    };
  }

  update(dt: number, controls: CarControls): void {
    const accel = controls.throttle * 14 - controls.brake * 20;
    this.speed = Math.max(-14, Math.min(82, this.speed + accel * dt));
    this.speed *= 1 - 0.25 * dt;
    const steerRate = 1.6 * Math.min(1, Math.abs(this.speed) / 12) * Math.sign(this.speed || 1);
    this.yaw += controls.steer * steerRate * dt;

    this.pos.x += Math.sin(this.yaw) * this.speed * dt;
    this.pos.z += Math.cos(this.yaw) * this.speed * dt;
    this.pos.y = this.world.heightAt(this.pos.x, this.pos.z);

    this.group.position.copy(this.pos);
    this.group.rotation.set(0, this.yaw, 0);

    this.telemetry.position.copy(this.pos);
    this.telemetry.quaternion.copy(this.group.quaternion);
    this.telemetry.forward.set(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    this.telemetry.velocity.set(
      Math.sin(this.yaw) * this.speed,
      0,
      Math.cos(this.yaw) * this.speed,
    );
    this.telemetry.speedKph = Math.abs(this.speed) * 3.6;
    this.telemetry.surface = this.world.surfaceAt(this.pos.x, this.pos.z);
  }

  reset(position: THREE.Vector3, yaw: number): void {
    this.pos.copy(position);
    this.pos.y = this.world.heightAt(position.x, position.z);
    this.yaw = yaw;
    this.speed = 0;
    this.update(0, { throttle: 0, brake: 0, steer: 0, handbrake: false, boost: false });
  }

  dispose(): void {
    this.scene.remove(this.group);
  }
}
