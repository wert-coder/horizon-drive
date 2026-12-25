import * as THREE from 'three';
import type { CameraMode, WorldSampler } from '../core/types';
import type { Car } from '../vehicle/car';

/* ------------------------------------------------------------------ */
/* Tuning                                                              */
/* ------------------------------------------------------------------ */

/** Base FOV bounds from GameSettings (degrees). */
const MIN_BASE_FOV = 50;
const MAX_BASE_FOV = 85;

/** Default reference speed fallback (km/h); active spec overrides it. */
const SPEED_REF = 250;

const FOV_RATE = 4.2;

/* Mode 0 — chase. */
const CHASE_BACK = 6.9;
const CHASE_BACK_SPEED = 0.15;
const CHASE_HEIGHT = 2.5;
const CHASE_HEIGHT_SPEED = 0.1;
const CHASE_LOOK = 6.8;
const CHASE_LOOK_SPEED = 0.5;
const CHASE_FOV_KICK = 11.0;
const CHASE_OMEGA = 12;
const CHASE_CLEAR = 0.95;

/* Mode 1 — far. */
const FAR_BACK = 12.4;
const FAR_BACK_SPEED = 0.4;
const FAR_HEIGHT = 4.7;
const FAR_HEIGHT_SPEED = 0.4;
const FAR_LOOK = 9.5;
const FAR_LOOK_SPEED = 0.5;
const FAR_FOV_KICK = 9.0;
const FAR_OMEGA = 9;
const FAR_CLEAR = 1.15;

/* Mode 2 — hood. */
const HOOD_FORWARD = 1.0;
const HOOD_UP = 0.72;
const HOOD_LOOK_REACH = 24;
const HOOD_LOOK_UP = 0.55;
const HOOD_FOV_KICK = 10;
const HOOD_CLEAR = 0.35;

/* Follow / look springs. */
const LOOK_OMEGA = 15;
const SPRING_ZETA = 1.05;
const SPRING_SUBSTEP = 1 / 90;
const YAW_FOLLOW = 16;
const LEAN_RATE = 6;
const LEAN_ACCEL = 0.0017;
const LEAN_HOOD = 0.0022;
const LEAN_MAX = 0.05;

/* Impact shake only. A constant speed rumble reads as camera shake rather
 * than speed; speed feel now comes from FOV zoom + the motion-blur pass. */
const SHAKE_DECAY = 6.5;
const SHAKE_IMPACT_AMP = 0.13;
const SHAKE_ROLL_IMPACT = 0.045;

const clamp = (v: number, lo: number, hi: number): number =>
  v < lo ? lo : v > hi ? hi : v;
const finite = (v: number, fallback = 0): number =>
  Number.isFinite(v) ? v : fallback;
const wrapAngle = (a: number): number => {
  if (a > Math.PI) return a - Math.PI * 2;
  if (a < -Math.PI) return a + Math.PI * 2;
  return a;
};

/**
 * Smooth chase / far / hood camera. Mode 0 = chase, 1 = far, 2 = hood.
 * Critically damped follow with velocity feed-forward (no steady-state lag),
 * smoothed heading, speed/steer look-ahead, subtle roll lean and decay-only
 * impact shake. The camera never clips under the terrain along its boom.
 */
export class ChaseCamera {
  mode = 0;

  private camPos = new THREE.Vector3();
  private camVel = new THREE.Vector3();
  private lookPos = new THREE.Vector3();
  private lookVel = new THREE.Vector3();
  private desired = new THREE.Vector3();
  private lookTarget = new THREE.Vector3();
  private ff = new THREE.Vector3();
  private normal = new THREE.Vector3();

  private camYaw = 0;
  private fov = 62;
  private baseFov = 62;
  private shakeScale = 0.6;
  private impact = 0;
  private lean = 0;
  private time = 0;
  private speedRef = SPEED_REF;
  private backScale = 1;
  private farScale = 1;
  private heightScale = 1;
  private hoodForward = HOOD_FORWARD;
  private hoodUp = HOOD_UP;
  private hoodX = 0;
  private specVehicle = '';

  constructor(
    private camera: THREE.PerspectiveCamera,
    private car: Car,
    private world: WorldSampler,
  ) {
    this.baseFov = clamp(finite(camera.fov, 62), MIN_BASE_FOV, MAX_BASE_FOV);
    this.fov = this.baseFov;
    this.snap();
  }

  /** Cycle chase -> far -> hood. The new angle is placed immediately. */
  toggle(): void {
    this.mode = (this.mode + 1) % 3;
    this.snap();
  }

  /** Active camera mode as its settings/save name. */
  getMode(): CameraMode {
    return this.mode === 1 ? 'far' : this.mode === 2 ? 'hood' : this.mode === 3 ? 'driver' : 'chase';
  }

  /** Select a camera mode by name (save restore / settings); placed immediately. */
  setMode(mode: CameraMode): void {
    const next = mode === 'far' ? 1 : mode === 'hood' ? 2 : mode === 'driver' ? 3 : 0;
    if (next === this.mode) return;
    this.mode = next;
    this.snap();
  }

  /** Base (speed-independent) camera FOV in degrees, 50..85. */
  setBaseFov(fov: number): void {
    const base = clamp(finite(fov, this.baseFov), MIN_BASE_FOV, MAX_BASE_FOV);
    const delta = base - this.baseFov;
    this.baseFov = base;
    if (Math.abs(delta) < 1e-4) return;
    this.fov = clamp(this.fov + delta, 40, 108);
    if (Math.abs(this.camera.fov - this.fov) > 1e-3) {
      this.camera.fov = this.fov;
      this.camera.updateProjectionMatrix();
    }
  }

  /** Camera shake multiplier 0..1 (from settings; 0 disables all shake). */
  setShakeScale(scale: number): void {
    this.shakeScale = clamp(finite(scale, this.shakeScale), 0, 1);
  }

  /** Add a decaying impact kick (0..1 crash intensity). Subtle. */
  shake(strength: number): void {
    const s = clamp(finite(strength, 0), 0, 1.5);
    if (s <= 0) return;
    this.impact = Math.min(1.5, Math.max(this.impact, s) + s * 0.2);
  }

  /** Refresh per-vehicle framing references when the active vehicle changes. */
  private syncSpec(): void {
    const spec = this.car.getVehicleSpec();
    if (spec.id === this.specVehicle) return;
    this.specVehicle = spec.id;
    this.speedRef = clamp(spec.hudMaxKph, 120, 320);
    this.backScale = spec.chaseDistance / 6.4;
    this.farScale = spec.farDistance / 9.6;
    this.heightScale = spec.chaseHeight / 2.25;
    const hood = spec.hoodOffset;
    this.hoodForward = clamp(hood[2], 0.4, 2.2) + 0.18;
    this.hoodUp = clamp(hood[1] - 0.52, 0.4, 1.5);
    this.hoodX = clamp(hood[0], -0.6, 0.6);
  }

  /** Place the camera immediately behind the car (after spawn / reset). */
  snap(): void {
    this.syncSpec();
    const t = this.car.telemetry;
    const px = finite(t.position.x);
    const py = finite(t.position.y);
    const pz = finite(t.position.z);
    const yaw = Math.atan2(finite(t.forward.x), finite(t.forward.z));
    this.camYaw = yaw;
    this.impact = 0;
    this.lean = 0;

    const fx = Math.sin(yaw);
    const fz = Math.cos(yaw);
    const vx = finite(t.velocity.x);
    const vz = finite(t.velocity.z);
    const vy = finite(t.velocity.y);
    this.ff.set(vx, vy, vz);

    const sp = clamp(finite(t.speedKph, 0) / this.speedRef, 0, 1.2);
    if (this.mode === 2) {
      this.rigHood(px, py, pz, fx, fz, vx, vz, clamp(finite(this.car.getSteerAngle(), 0), -0.8, 0.8));
      this.camPos.copy(this.desired);
      const gy = this.world.heightAt(this.camPos.x, this.camPos.z);
      if (Number.isFinite(gy) && this.camPos.y < gy + HOOD_CLEAR) {
        this.camPos.y = gy + HOOD_CLEAR;
      }
    } else {
      const far = this.mode === 1;
      this.rigChase(far, sp, px, py, pz, yaw, fx, fz, vx, vz, clamp(finite(this.car.getSteerAngle(), 0), -0.8, 0.8));
      this.clearBoom(px, py + 1.3, pz, this.desired, far ? FAR_CLEAR : CHASE_CLEAR);
      this.camPos.copy(this.desired);
    }
    this.lookPos.copy(this.lookTarget);
    this.camVel.copy(this.ff);
    this.lookVel.copy(this.ff);
    this.fov = this.targetFov(finite(t.speedKph, 0), !!t.boosting);
    this.applyCamera(false);
  }

  update(dt: number): void {
    if (!Number.isFinite(dt) || dt <= 0) return;
    this.syncSpec();
    const step = Math.min(dt, 0.05);
    const t = this.car.telemetry;
    const px = t.position.x;
    const py = t.position.y;
    const pz = t.position.z;
    const fwd = t.forward;
    if (
      !Number.isFinite(px) ||
      !Number.isFinite(py) ||
      !Number.isFinite(pz) ||
      !Number.isFinite(fwd.x) ||
      !Number.isFinite(fwd.z)
    ) {
      return;
    }
    if (
      !Number.isFinite(
        this.camPos.x + this.camPos.y + this.camPos.z +
        this.camVel.x + this.camVel.y + this.camVel.z +
        this.lookPos.x + this.lookPos.y + this.lookPos.z +
        this.lookVel.x + this.lookVel.y + this.lookVel.z +
        this.camYaw + this.fov,
      )
    ) {
      this.snap();
      return;
    }

    const yaw = Math.atan2(fwd.x, fwd.z);
    const speedKph = Math.max(0, finite(t.speedKph));
    const sp = clamp(speedKph / this.speedRef, 0, 1.2);
    const vx = finite(t.velocity.x);
    const vz = finite(t.velocity.z);
    const vy = finite(t.velocity.y);
    const steer = clamp(finite(this.car.getSteerAngle()), -0.8, 0.8);
    const yawRate = clamp(finite(this.car.getYawRate()), -6, 6);
    const fx = Math.sin(yaw);
    const fz = Math.cos(yaw);
    this.time += step;

    /* Smoothed camera heading (trails the car slightly in corners/drifts). */
    const dYaw = wrapAngle(yaw - this.camYaw);
    this.camYaw = wrapAngle(this.camYaw + dYaw * (1 - Math.exp(-YAW_FOLLOW * step)));

    this.ff.set(vx, vy, vz);

    if (this.mode === 2) {
      /* Hood: rigid mount, slope-aware look, direct placement. */
      this.rigHood(px, py, pz, fx, fz, vx, vz, steer);
      this.camPos.copy(this.desired);
      const gy = this.world.heightAt(this.camPos.x, this.camPos.z);
      if (Number.isFinite(gy) && this.camPos.y < gy + HOOD_CLEAR) {
        this.camPos.y = gy + HOOD_CLEAR;
      }
      this.lookPos.copy(this.lookTarget);
      this.camVel.copy(this.ff);
      this.lookVel.copy(this.ff);
    } else {
      const far = this.mode === 1;
      this.rigChase(far, sp, px, py, pz, yaw, fx, fz, vx, vz, steer);
      this.clearBoom(px, py + 1.3, pz, this.desired, far ? FAR_CLEAR : CHASE_CLEAR);

      /* Critically damped spring with velocity feed-forward on all three axes.
       * Vertical feed-forward is essential: without it a steady climb/descent
       * leaves a 2*zeta/omega * vy lag, so the camera height relative to the
       * car keeps changing with grade and the car bobs on screen ("hopping"). */
      const omega = far ? FAR_OMEGA : CHASE_OMEGA;
      const k = omega * omega;
      const d = 2 * SPRING_ZETA * omega;
      const sub = Math.max(1, Math.ceil(step / SPRING_SUBSTEP));
      const h = step / sub;
      const lookK = LOOK_OMEGA * LOOK_OMEGA;
      const lookD = 2 * SPRING_ZETA * LOOK_OMEGA;
      for (let i = 0; i < sub; i++) {
        let ax = (this.desired.x - this.camPos.x) * k - (this.camVel.x - vx) * d;
        let ay = (this.desired.y - this.camPos.y) * k - (this.camVel.y - vy) * d;
        let az = (this.desired.z - this.camPos.z) * k - (this.camVel.z - vz) * d;
        this.camVel.x += ax * h;
        this.camVel.y += ay * h;
        this.camVel.z += az * h;
        this.camPos.x += this.camVel.x * h;
        this.camPos.y += this.camVel.y * h;
        this.camPos.z += this.camVel.z * h;

        ax = (this.lookTarget.x - this.lookPos.x) * lookK - (this.lookVel.x - vx) * lookD;
        ay = (this.lookTarget.y - this.lookPos.y) * lookK - (this.lookVel.y - vy) * lookD;
        az = (this.lookTarget.z - this.lookPos.z) * lookK - (this.lookVel.z - vz) * lookD;
        this.lookVel.x += ax * h;
        this.lookVel.y += ay * h;
        this.lookVel.z += az * h;
        this.lookPos.x += this.lookVel.x * h;
        this.lookPos.y += this.lookVel.y * h;
        this.lookPos.z += this.lookVel.z * h;
      }

      /* Hard safety: never sit below terrain or lose the line of sight. */
      const beforeY = this.camPos.y;
      this.clearBoom(px, py + 1.3, pz, this.camPos, 0.55);
      if (this.camPos.y > beforeY && this.camVel.y < 0) this.camVel.y = 0;
    }

    /* Lean (roll) and shake state. */
    const latAccel = clamp(yawRate * (vx * fx + vz * fz), -18, 18);
    const leanGain = this.mode === 2 ? LEAN_HOOD : LEAN_ACCEL;
    const leanTarget = clamp(-latAccel * leanGain, -LEAN_MAX, LEAN_MAX);
    this.lean += (leanTarget - this.lean) * (1 - Math.exp(-LEAN_RATE * step));
    this.impact *= Math.exp(-SHAKE_DECAY * step);
    if (this.impact < 0.001) this.impact = 0;

    /* FOV: speed kick on top of the base FOV, eased (settings-safe). */
    const target = this.targetFov(speedKph, !!t.boosting);
    this.fov += (target - this.fov) * (1 - Math.exp(-FOV_RATE * step));
    this.applyCamera(true);
  }

  /* ---------------------------------------------------------------- */

  private targetFov(speedKph: number, boosting: boolean): number {
    const sp = clamp(speedKph / this.speedRef, 0, 1.2);
    const kick =
      this.mode === 2 ? HOOD_FOV_KICK : this.mode === 1 ? FAR_FOV_KICK : CHASE_FOV_KICK;
    const boostKick = boosting && this.mode !== 2 ? 3.0 : 0;
    return clamp(this.baseFov + sp * kick + boostKick, 40, 108);
  }

  private rigChase(
    far: boolean,
    sp: number,
    px: number,
    py: number,
    pz: number,
    yaw: number,
    fx: number,
    fz: number,
    vx: number,
    vz: number,
    steer: number,
  ): void {
    /* Narrow portrait screens crop the horizontal view hard, so the car
     * fills the width and crowds the touch controls. Widen the whole chase
     * rig proportionally (boom, height and look-ahead) to frame it a little
     * smaller on phones while keeping the same on-screen position. */
    const aspect = this.camera.aspect;
    const portrait = aspect > 0 && aspect < 1 ? 1 - aspect : 0;
    const frame = 1 + portrait * 0.42;
    const back =
      ((far ? 12.4 * this.farScale : 6.9 * this.backScale) +
        sp * (far ? FAR_BACK_SPEED * this.farScale : CHASE_BACK_SPEED * this.backScale)) *
      frame;
    const height =
      ((far ? 4.7 * this.heightScale : 2.5 * this.heightScale) +
        sp * (far ? FAR_HEIGHT_SPEED : CHASE_HEIGHT_SPEED) * this.heightScale) *
      (1 + portrait * 0.16);
    const sy = Math.sin(this.camYaw);
    const cy = Math.cos(this.camYaw);
    this.desired.set(px - sy * back, py + height, pz - cy * back);

    /* Look ahead along heading + travel; lean toward steering. */
    const rx = Math.cos(yaw);
    const rz = -Math.sin(yaw);
    const vF = vx * fx + vz * fz;
    const vSide = vx * rx + vz * rz;
    const reach = (far ? FAR_LOOK : CHASE_LOOK) + sp * (far ? FAR_LOOK_SPEED : CHASE_LOOK_SPEED);
    /* Keep the car locked to the same screen position at every speed:
     * look-ahead must not grow with velocity, or the car sinks toward the
     * bottom edge and reads as if it is being dragged backwards. */
    const ahead = (reach + clamp(vF, 0, 75) * 0.02) * frame;
    // vSide and rx/rz are the car's LEFT axis; positive steer is left. Look
    // into the corner so the camera leads the turn instead of cancelling it.
    const shift = clamp(
      vSide * 0.12 + steer * (2.4 + sp * 1.2),
      -4.5,
      4.5,
    ) * frame;
    this.lookTarget.set(
      px + fx * ahead + rx * shift,
      py + (far ? 1.15 : 1.1),
      pz + fz * ahead + rz * shift,
    );
  }

  private rigHood(
    px: number,
    py: number,
    pz: number,
    fx: number,
    fz: number,
    vx: number,
    vz: number,
    steer: number,
  ): void {
    const yaw = Math.atan2(fx, fz);
    const rx = Math.cos(yaw);
    const rz = -Math.sin(yaw);
    this.desired.set(
      px + fx * this.hoodForward + rx * this.hoodX,
      py + this.hoodUp,
      pz + fz * this.hoodForward + rz * this.hoodX,
    );

    const n = this.world.normalAt(px, pz, this.normal);
    const ny = Math.abs(n.y) > 0.05 ? n.y : 1;
    const slope = clamp(-(n.x * fx + n.z * fz) / ny, -0.4, 0.4);
    const reach = HOOD_LOOK_REACH;
    const shift = clamp(-steer * (3.0 + 0.6) + (vx * rx + vz * rz) * 0.06, -4, 4);
    this.lookTarget.set(
      px + fx * reach + rx * shift,
      py + HOOD_LOOK_UP + slope * reach,
      pz + fz * reach + rz * shift,
    );
  }

  /** Lift `to.y` so the segment from the car eye to it clears the terrain. */
  private clearBoom(
    fromX: number,
    fromY: number,
    fromZ: number,
    to: THREE.Vector3,
    margin: number,
  ): void {
    const dx = to.x - fromX;
    const dz = to.z - fromZ;
    for (let i = 1; i <= 4; i++) {
      const t = i * 0.25;
      const x = fromX + dx * t;
      const z = fromZ + dz * t;
      const h = this.world.heightAt(x, z);
      if (!Number.isFinite(h)) continue;
      const needY = fromY + (h + margin - fromY) / t;
      if (to.y < needY) to.y = needY;
    }
  }

  /** Final placement + orientation, lean, shake and FOV write. */
  private applyCamera(addShake: boolean): void {
    const cam = this.camera;
    cam.up.set(0, 1, 0);
    cam.position.copy(this.camPos);
    cam.lookAt(this.lookPos);

    let roll = this.lean;
    if (addShake && this.shakeScale > 0.001) {
      const kick = this.impact * this.shakeScale;
      const amp = kick * SHAKE_IMPACT_AMP;
      const t = this.time;
      if (amp > 0.00005) {
        const ox = (Math.sin(t * 57.3) + 0.55 * Math.sin(t * 91.7 + 1.1)) * amp * 0.7;
        const oy = (Math.sin(t * 63.1 + 0.6) + 0.55 * Math.sin(t * 103.3 + 2.3)) * amp;
        cam.translateX(ox);
        cam.translateY(oy);
      }
      roll += kick * SHAKE_ROLL_IMPACT * Math.sin(t * 47.9 + 0.9);
    }
    if (Math.abs(roll) > 1e-5) cam.rotateZ(roll);

    if (Math.abs(cam.fov - this.fov) > 0.005) {
      cam.fov = this.fov;
      cam.updateProjectionMatrix();
    }
  }
}
