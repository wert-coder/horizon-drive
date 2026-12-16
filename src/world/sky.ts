import * as THREE from 'three';

/**
 * Sky, sun, fog and the day/night cycle.
 * Stub (swarm task W2) — real version has a gradient sky dome, moving
 * sun/moon, stars, and shadow-camera following.
 */
export class SkySystem {
  timeOfDay = 10.5;
  readonly sunLight: THREE.DirectionalLight;

  private hemi: THREE.HemisphereLight;
  private dayLength = 24 * 60;

  constructor(scene: THREE.Scene) {
    this.sunLight = new THREE.DirectionalLight(0xfff2dc, 2.6);
    this.sunLight.position.set(300, 520, 180);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(2048, 2048);
    scene.add(this.sunLight);
    scene.add(this.sunLight.target);

    this.hemi = new THREE.HemisphereLight(0xbcd8ff, 0x3a2f22, 0.85);
    scene.add(this.hemi);

    scene.background = new THREE.Color(0x8db8e8);
    scene.fog = new THREE.Fog(0x8db8e8, 450, 2600);
  }

  setTime(hours: number): void {
    this.timeOfDay = ((hours % 24) + 24) % 24;
  }

  setDayLength(seconds: number): void {
    this.dayLength = seconds;
  }

  update(dt: number, _playerPos: THREE.Vector3): void {
    if (this.dayLength > 0) {
      this.timeOfDay = (this.timeOfDay + (dt / this.dayLength) * 24) % 24;
    }
  }
}
