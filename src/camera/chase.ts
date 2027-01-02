import * as THREE from 'three';
import type { CameraMode, CarTelemetry, Collider, ColliderWorld, WorldSampler } from '../core/types';
import { sweepCircleCollider } from '../shared/collision';
import type { SweepHit } from '../shared/collision';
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

/** RC-04 optional airborne FOV widen: starts after 0.5 s, eases in over 0.35 s, max +4 deg. */
const AIR_FOV_START_S = 0.5;
const AIR_FOV_EASE_S = 0.35;
const AIR_FOV_MAX_DEG = 4.0;

/** Near plane for the exterior rigs (chase / far / hood). */
const EXTERIOR_NEAR = 0.1;

/* Mode 0 — chase. */
const CHASE_BACK = 6.9;
const CHASE_BACK_SPEED = 0.15;
const CHASE_HEIGHT = 2.5;
const CHASE_HEIGHT_SPEED = 0.1;
const CHASE_LOOK = 6.8;
const CHASE_FOV_KICK = 22.0;
const CHASE_OMEGA = 12.5;
const CHASE_CLEAR = 0.95;

/* Mode 1 — far. */
const FAR_BACK = 12.4;
const FAR_BACK_SPEED = 0.4;
const FAR_HEIGHT = 4.7;
const FAR_HEIGHT_SPEED = 0.4;
const FAR_LOOK = 9.5;
const FAR_FOV_KICK = 17.5;
const FAR_OMEGA = 9.5;
const FAR_CLEAR = 1.15;

/* Mode 2 — hood. */
const HOOD_FORWARD = 1.0;
const HOOD_UP = 0.72;
/** Rear offset from the spec hood anchor (qa:pov expects hood[2] + 0.18 ±0.12). */
const HOOD_BACK_OFFSET = 0.10;
/** GT ride height is the hood-camera baseline; taller vehicles trim part of
 * the extra lift so the camera sits closer to their hood without dropping
 * enough to push bull bars and grilles up into the view. */
const HOOD_RIDE_REF = 0.62;
const HOOD_RIDE_TRIM = 0.25;
const HOOD_LOOK_REACH = 24;
const HOOD_LOOK_UP = 0.55;
/** Look-into-corner lateral shift at full lock (m): + steer is left. */
const HOOD_LOOK_STEER = 3.6;
const HOOD_FOV_KICK = 14.0;
const HOOD_CLEAR = 0.35;

/* Camera boom vs solid props. The boom sphere is tested along the line from
 * the car anchor to the camera target; the first blocked sample pulls the
 * camera in so walls, trees, rocks and piers never clip through it. */
const CAM_RADIUS = 0.32;
const CAM_BOOM_STEP = 0.45;
const CAM_BOOM_MIN = 0.9;

/* Mode 3 — driver eye (first-person cockpit). */
/** Resting downward pitch (~2.0 deg): level horizon, clear windscreen. */
const DRIVER_PITCH_DOWN = 0.035;
/** Max extra speed FOV kick inside the cockpit (subtle; keeps the cabin framing steady). */
const DRIVER_FOV_KICK = 4.0;
/** How much of the FOV slider delta applies to the cockpit lens. */
const DRIVER_SLIDER_WEIGHT = 0.6;
/** Look-into-corner yaw per radian of steering angle (+ left). */
const DRIVER_LOOK_YAW = 0.14;
/** Slip-angle look hint (rad per m/s of lateral velocity). */
const DRIVER_LOOK_SIDE = 0.022;
const DRIVER_LOOK_MAX = 0.2;
/** Head lean against lateral g (rad, clamped). */
const DRIVER_HEAD_GAIN = 0.0012;
/** Steering-input lean component so the head still leans when the tyres understeer (off-camber / low grip). */
const DRIVER_HEAD_STEER = 0.0075;
const DRIVER_HEAD_MAX = 0.035;
/** Fraction of the body's suspension pitch / roll the camera follows. */
const DRIVER_BODY_PITCH = 0.85;
const DRIVER_BODY_ROLL = 0.8;
/** First-person idle/speed vibration (rad) — only with driver shake on. */
const DRIVER_VIB_YAW = 0.0011;
const DRIVER_VIB_PITCH = 0.0009;
const DRIVER_VIB_ROLL = 0.0008;
/** Impact kick inside the cockpit (already reduced; scaled by shake setting). */
const DRIVER_SHAKE_AMP = 0.115;
const DRIVER_ROLL_KICK = 0.022;
/** Car origin sits `rideHeight - STATIC_SAG` above the ground at rest
 * (matches Car STATIC_SAG = GRAVITY / 75); used only by the fallback eye. */
const DRIVER_RIDE_SAG = 9.81 / 75;

/* Follow / look springs. */
const LOOK_OMEGA = 15;
const SPRING_ZETA = 1.05;
const SPRING_SUBSTEP = 1 / 90;
const YAW_FOLLOW = 16;
const LEAN_RATE = 6;
const LEAN_ACCEL = 0.0028;
const LEAN_HOOD = 0.0032;
const LEAN_MAX = 0.075;

/* Impact shake only. A constant speed rumble reads as camera shake rather
 * than speed; speed feel now comes from FOV zoom + the motion-blur pass. */
const SHAKE_DECAY = 6.5;
const SHAKE_IMPACT_AMP = 0.13;
const SHAKE_ROLL_IMPACT = 0.045;

/** QA/debug readback of the live camera rig (serialisable, rounded). */
export interface CameraState {
  mode: CameraMode;
  index: number;
  fov: number;
  cameraFov: number;
  baseFov: number;
  near: number;
  position: [number, number, number];
  rotation: [number, number, number];
  /** World-space driver eye anchor (driver mode only, else null). */
  eye: [number, number, number] | null;
  /** Distance from the camera to the driver eye anchor (m). */
  eyeDistance: number;
  lookYaw: number;
  headRoll: number;
  pitch: number;
  roll: number;
  yaw: number;
  impact: number;
  driverShake: boolean;
  cockpitActive: boolean;
  /** True for exterior cameras (false while in driver-eye mode). */
  boomCollision: boolean;
  /** RC-04 optional airborne FOV widen contribution (0..4 deg). */
  airFovBonus: number;
  /** RC-04: false when reduced motion disables the airborne FOV widen. */
  airFovEnabled: boolean;
}

const clamp = (v: number, lo: number, hi: number): number =>
  v < lo ? lo : v > hi ? hi : v;
const finite = (v: number, fallback = 0): number =>
  Number.isFinite(v) ? v : fallback;
const wrapAngle = (a: number): number => {
  if (a > Math.PI) return a - Math.PI * 2;
  if (a < -Math.PI) return a + Math.PI * 2;
  return a;
};

/** Signed 2D distance from (x,z) to a collider footprint (<= 0 inside). */
function colliderGap(c: Collider, x: number, z: number): number {
  if (
    c.shape === 'capsule' &&
    c.ax !== undefined &&
    c.az !== undefined &&
    c.bx !== undefined &&
    c.bz !== undefined
  ) {
    const abx = c.bx - c.ax;
    const abz = c.bz - c.az;
    const len2 = abx * abx + abz * abz;
    let t = len2 > 1e-9 ? ((x - c.ax) * abx + (z - c.az) * abz) / len2 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const px = c.ax + abx * t;
    const pz = c.az + abz * t;
    return Math.hypot(x - px, z - pz) - c.radius;
  }
  if (
    c.shape === 'obb' &&
    c.halfLength !== undefined &&
    c.halfWidth !== undefined
  ) {
    const yaw = c.yaw ?? 0;
    const dx = x - c.x;
    const dz = z - c.z;
    const lf = dx * Math.sin(yaw) + dz * Math.cos(yaw);
    const lr = dx * Math.cos(yaw) - dz * Math.sin(yaw);
    const qf = Math.abs(lf) - c.halfLength;
    const qr = Math.abs(lr) - c.halfWidth;
    if (qf > 0 || qr > 0) return Math.hypot(qf > 0 ? qf : 0, qr > 0 ? qr : 0);
    return qf > qr ? qf : qr;
  }
  return Math.hypot(x - c.x, z - c.z) - c.radius;
}

/**
 * Chase / far / hood / driver camera.
 *   0 = chase, 1 = far, 2 = hood, 3 = driver eye (first-person cockpit).
 * Exterior modes use a critically damped follow with velocity feed-forward
 * (no steady-state lag), smoothed heading, speed/steer look-ahead, subtle
 * roll lean and decay-only impact shake; the chase boom never clips under
 * the terrain. Driver mode sits at the car's eye anchor inside the cockpit,
 * follows the suspension at a stabilised fraction, looks into corners and
 * keeps shake, FOV kick and head vibration deliberately small.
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
  private eyeWorld = new THREE.Vector3();
  private readonly hits: Collider[] = [];
  private readonly sweepHits: Collider[] = [];
  private readonly clearHits: Collider[] = [];
  private readonly sweepHit: SweepHit = { t: 1, nx: 0, nz: 0, cx: 0, cz: 0 };
  private boomBlocked = false;

  private camYaw = 0;
  private fov = 62;
  private baseFov = 62;
  private shakeScale = 0.6;
  /** RC-04: optional airborne FOV widen (off when reduced motion is requested). */
  private airFovEnabled = true;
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

  /* Driver-eye rig state. */
  private cockpitFov = 68;
  private driverNear = 0.05;
  private driverShake = true;
  private driverLookYaw = 0;
  private driverHeadRoll = 0;
  private driverCamYaw = 0;
  private driverCamPitch = -DRIVER_PITCH_DOWN;
  private driverCamRoll = 0;
  /** False while the title orbit owns the camera (car stays exterior-only). */
  private cockpitActive = true;

  constructor(
    private camera: THREE.PerspectiveCamera,
    private car: Car,
    private world: WorldSampler,
    private obstacles?: Pick<ColliderWorld, 'queryNear'> &
      Partial<Pick<ColliderWorld, 'querySwept'>>,
  ) {
    this.baseFov = clamp(finite(camera.fov, 62), MIN_BASE_FOV, MAX_BASE_FOV);
    this.fov = this.baseFov;
    this.snap();
  }

  /** Cycle chase -> far -> hood -> driver -> chase. Placed immediately. */
  toggle(): void {
    this.mode = (this.mode + 1) % 4;
    this.enterMode();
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
    this.enterMode();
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

  /** RC-04: disable the optional airborne FOV widen (prefers-reduced-motion). */
  setAirFovEnabled(enabled: boolean): void {
    this.airFovEnabled = enabled !== false;
  }

  /** Current airborne FOV bonus (QA/debug readback). */
  getAirFovBonus(): number {
    return this.airFovBonus(this.car.telemetry);
  }

  /** First-person head vibration + impact kick toggle (driver mode only). */
  setDriverShake(enabled: boolean): void {
    this.driverShake = enabled !== false;
  }

  getDriverShake(): boolean {
    return this.driverShake;
  }

  /** True while the active mode is the first-person driver eye. */
  isDriverMode(): boolean {
    return this.mode === 3;
  }

  /**
   * Whether the chase rig owns the view. The title screen orbits the parked
   * car with its own camera, so the cockpit must stay hidden there even when
   * DRIVER is the saved camera mode.
   */
  setCockpitActive(active: boolean): void {
    const on = active === true;
    if (this.cockpitActive === on) return;
    this.cockpitActive = on;
    this.syncDriverView();
  }

  /** QA/debug: live camera rig readback. */
  getState(): CameraState {
    const cam = this.camera;
    const driver = this.mode === 3;
    const eye: [number, number, number] | null = driver
      ? [
          +finite(this.eyeWorld.x).toFixed(3),
          +finite(this.eyeWorld.y).toFixed(3),
          +finite(this.eyeWorld.z).toFixed(3),
        ]
      : null;
    const eyeDistance = eye
      ? Math.hypot(cam.position.x - eye[0], cam.position.y - eye[1], cam.position.z - eye[2])
      : 0;
    const r4 = (v: number): number => +finite(v).toFixed(4);
    return {
      mode: this.getMode(),
      index: this.mode,
      fov: r4(this.fov),
      cameraFov: r4(cam.fov),
      baseFov: r4(this.baseFov),
      near: r4(cam.near),
      position: [
        +finite(cam.position.x).toFixed(3),
        +finite(cam.position.y).toFixed(3),
        +finite(cam.position.z).toFixed(3),
      ],
      rotation: [
        +finite(cam.rotation.x).toFixed(4),
        +finite(cam.rotation.y).toFixed(4),
        +finite(cam.rotation.z).toFixed(4),
      ],
      eye,
      eyeDistance: +eyeDistance.toFixed(3),
      lookYaw: r4(this.driverLookYaw),
      headRoll: r4(this.driverHeadRoll),
      pitch: r4(this.driverCamPitch),
      roll: r4(this.driverCamRoll),
      yaw: r4(this.driverCamYaw),
      impact: r4(this.impact),
      driverShake: this.driverShake,
      cockpitActive: this.cockpitActive,
      boomCollision: !driver,
      airFovBonus: r4(this.airFovBonus(this.car.telemetry)),
      airFovEnabled: this.airFovEnabled,
    };
  }

  /** Per-spec cockpit lens width before the speed kick (degrees). */
  getCockpitFov(): number {
    this.syncSpec();
    return this.cockpitFov;
  }

  /** Driver-eye near plane (m). */
  getDriverNear(): number {
    this.syncSpec();
    return this.driverNear;
  }

  /** Add a decaying impact kick (0..1 crash intensity). Subtle. */
  shake(strength: number): void {
    const s = clamp(finite(strength, 0), 0, 1.5);
    if (s <= 0) return;
    this.impact = Math.min(1.5, Math.max(this.impact, s) + s * 0.2);
  }

  /** Reset transient driver-head state and place the camera for the new mode. */
  private enterMode(): void {
    this.driverLookYaw = 0;
    this.driverHeadRoll = 0;
    this.snap();
  }

  /** Keep the car's cockpit (interior / glass / fallback) in sync with the mode. */
  private syncDriverView(): void {
    this.car.setDriverView(this.cockpitActive && this.mode === 3);
  }

  /** Refresh per-vehicle framing references when the active vehicle changes. */
  private syncSpec(): void {
    this.syncDriverView();
    const spec = this.car.getVehicleSpec();
    if (spec.id === this.specVehicle) return;
    this.specVehicle = spec.id;
    this.speedRef = clamp(spec.hudMaxKph, 120, 320);
    this.backScale = spec.chaseDistance / 6.4;
    this.farScale = spec.farDistance / 9.6;
    this.heightScale = spec.chaseHeight / 2.25;
    const hood = spec.hoodOffset;
    this.hoodForward = clamp(hood[2], 0.4, 2.2) + HOOD_BACK_OFFSET;
    const rideTrim = Math.max(0, spec.rideHeight - HOOD_RIDE_REF) * HOOD_RIDE_TRIM;
    this.hoodUp = clamp(hood[1] - 0.52 - rideTrim, 0.4, 1.5);
    this.hoodX = clamp(hood[0], -0.6, 0.6);
    this.cockpitFov = clamp(finite(spec.cockpitFov, 68), 50, 90);
    this.driverNear = clamp(finite(spec.nearPlane, 0.05), 0.03, 0.08);
  }

  /** Place the camera immediately for the active mode (after spawn / reset). */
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
    const steer = clamp(finite(this.car.getSteerAngle(), 0), -0.8, 0.8);

    if (this.mode === 3) {
      this.rigDriver(0, Math.max(0, finite(t.speedKph)));
      this.lookPos.copy(this.camPos);
      this.lookVel.copy(this.ff);
    } else if (this.mode === 2) {
      this.rigHood(px, py, pz, fx, fz, vx, vz, steer);
      this.camPos.copy(this.desired);
      const gy = this.world.heightAt(this.camPos.x, this.camPos.z);
      if (Number.isFinite(gy) && this.camPos.y < gy + HOOD_CLEAR) {
        this.camPos.y = gy + HOOD_CLEAR;
      }
      this.avoidHoodObstacle(px, py, pz, this.camPos);
      this.lookPos.copy(this.lookTarget);
      this.camVel.copy(this.ff);
      this.lookVel.copy(this.ff);
    } else {
      const far = this.mode === 1;
      const sp = clamp(finite(t.speedKph, 0) / this.speedRef, 0, 1.2);
      this.rigChase(far, sp, px, py, pz, yaw, fx, fz, vx, vz, steer);
      this.avoidObstacles(px, py + 1.3, pz, this.desired);
      this.clearBoom(px, py + 1.3, pz, this.desired, far ? FAR_CLEAR : CHASE_CLEAR);
      this.camPos.copy(this.desired);
      this.lookPos.copy(this.lookTarget);
      this.camVel.copy(this.ff);
      this.lookVel.copy(this.ff);
    }
    this.fov = this.targetFov(Math.max(0, finite(t.speedKph, 0)), !!t.boosting);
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

    if (this.mode === 3) {
      /* Driver eye: rigid anchor at the cockpit eye, smoothed look/lean. */
      this.rigDriver(step, speedKph);
      this.lookPos.copy(this.camPos);
      this.lookVel.copy(this.ff);

      this.impact *= Math.exp(-SHAKE_DECAY * step);
      if (this.impact < 0.001) this.impact = 0;
      this.lean += (0 - this.lean) * (1 - Math.exp(-LEAN_RATE * step));

      /* Reduced speed FOV kick on top of the per-spec cockpit lens. */
      const target = this.targetFov(speedKph, !!t.boosting);
      this.fov += (target - this.fov) * (1 - Math.exp(-FOV_RATE * step));
      this.applyCamera(true);
      return;
    }

    if (this.mode === 2) {
      /* Hood: rigid mount, slope-aware look, direct placement. */
      this.rigHood(px, py, pz, fx, fz, vx, vz, steer);
      this.camPos.copy(this.desired);
      const gy = this.world.heightAt(this.camPos.x, this.camPos.z);
      if (Number.isFinite(gy) && this.camPos.y < gy + HOOD_CLEAR) {
        this.camPos.y = gy + HOOD_CLEAR;
      }
      this.avoidHoodObstacle(px, py, pz, this.camPos);
      this.lookPos.copy(this.lookTarget);
      this.camVel.copy(this.ff);
      this.lookVel.copy(this.ff);
    } else {
      const far = this.mode === 1;
      this.rigChase(far, sp, px, py, pz, yaw, fx, fz, vx, vz, steer);
      this.avoidObstacles(px, py + 1.3, pz, this.desired);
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

    /* FOV: speed kick + boost punch + optional airborne widening (RC-04):
     * up to +4 deg once the flight passes 0.5 s, eased over the next 0.35 s
     * and completely off in reduced motion. */
    const airBonus = this.airFovBonus(t);
    const target = this.targetFov(speedKph, !!t.boosting) + airBonus;
    this.fov += (target - this.fov) * (1 - Math.exp(-FOV_RATE * step));
    this.applyCamera(true);
  }

  /** Optional RC-04 airborne FOV widen (0..4 deg, eased, reduced-motion safe). */
  private airFovBonus(t: CarTelemetry): number {
    if (!this.airFovEnabled || !t.airborne || this.mode === 3) return 0;
    const airTime = finite(t.airTime ?? 0, 0);
    if (airTime <= AIR_FOV_START_S) return 0;
    const k = clamp((airTime - AIR_FOV_START_S) / AIR_FOV_EASE_S, 0, 1);
    return AIR_FOV_MAX_DEG * k * k * (3 - 2 * k);
  }

  /* ---------------------------------------------------------------- */

  private targetFov(speedKph: number, boosting: boolean): number {
    const sp = clamp(speedKph / this.speedRef, 0, 1.2);
    if (this.mode === 3 && this.cockpitActive) {
      /* Driver eye: per-spec cockpit lens, half of the FOV slider delta and
       * a small speed kick (<= DRIVER_FOV_KICK). No boost kick. */
      const base = clamp(
        this.cockpitFov + (this.baseFov - 62) * DRIVER_SLIDER_WEIGHT,
        44,
        96,
      );
      return clamp(base + Math.min(sp, 1) * DRIVER_FOV_KICK, 40, 108);
    }
    const kick =
      this.mode === 2 ? HOOD_FOV_KICK : this.mode === 1 ? FAR_FOV_KICK : CHASE_FOV_KICK;
    const boostKick = boosting && this.mode !== 2 ? 5.5 : 0;
    return clamp(this.baseFov + sp * kick + boostKick, 40, 108);
  }

  /**
   * Driver eye rig: anchor at the car's DriverEye (GLB node or spec/skeleton
   * fallback), follow the body's suspension pitch/roll at a stabilised
   * fraction, look into the corner and lean gently against lateral load.
   */
  private rigDriver(step: number, speedKph: number): void {
    const car = this.car;
    const t = car.telemetry;
    const yaw = Math.atan2(finite(t.forward.x), finite(t.forward.z));
    const fx = Math.sin(yaw);
    const fz = Math.cos(yaw);
    /* Car left axis in world XZ (forward = (sin yaw, cos yaw)). */
    const rx = fz;
    const rz = -fx;
    if (!car.getDriverEyeWorld(this.eyeWorld)) {
      /* Last-resort anchor from the spec eye point: driverEye is authored in
       * the model's ground-origin frame, while t.position sits at the sprung
       * ride pose, so shift by the eye offset and the ride sag. */
      const spec = car.getVehicleSpec();
      const eye = spec.driverEye;
      const ex = finite(eye[0]);
      const ez = finite(eye[2]);
      const sag = finite(spec.rideHeight, 0.62) - DRIVER_RIDE_SAG;
      this.eyeWorld.set(
        finite(t.position.x) + rx * ex + fx * ez,
        finite(t.position.y) + finite(eye[1], 1.15) - sag,
        finite(t.position.z) + rz * ex + fz * ez,
      );
    }
    this.camPos.copy(this.eyeWorld);

    const steer = clamp(finite(car.getSteerAngle(), 0), -0.8, 0.8);
    const vx = finite(t.velocity.x);
    const vz = finite(t.velocity.z);
    const vLat = vx * rx + vz * rz;
    const vF = vx * fx + vz * fz;
    const yawRate = clamp(finite(car.getYawRate(), 0), -6, 6);
    const latAccel = clamp(yawRate * vF, -18, 18);

    /* Look into the corner: + lookYaw = look left (matches + steer). */
    const lookTarget = clamp(
      steer * DRIVER_LOOK_YAW + vLat * DRIVER_LOOK_SIDE,
      -DRIVER_LOOK_MAX,
      DRIVER_LOOK_MAX,
    );
    const kLook = step > 0 ? 1 - Math.exp(-9 * step) : 1;
    this.driverLookYaw += (lookTarget - this.driverLookYaw) * kLook;

    /* Head leans gently with cornering load (plus a small steering-driven
     * component so grip-limited corners still read as a lean). */
    const speedLean = Math.min(1, Math.abs(vF) / 8);
    const headTarget = clamp(
      -(latAccel * DRIVER_HEAD_GAIN + steer * speedLean * DRIVER_HEAD_STEER),
      -DRIVER_HEAD_MAX,
      DRIVER_HEAD_MAX,
    );
    const kHead = step > 0 ? 1 - Math.exp(-LEAN_RATE * step) : 1;
    this.driverHeadRoll += (headTarget - this.driverHeadRoll) * kHead;

    /* Rigid to the body at a stabilised fraction of suspension pitch/roll. */
    const bodyPitch = finite(car.getBodyPitch(), 0);
    const bodyRoll = finite(car.getBodyRoll(), 0);
    let pitch = -DRIVER_PITCH_DOWN - bodyPitch * DRIVER_BODY_PITCH;
    let roll = -bodyRoll * DRIVER_BODY_ROLL + this.driverHeadRoll;
    let camYaw = yaw + Math.PI + this.driverLookYaw;

    /* Tiny head vibration with speed (engine/road buzz) when enabled. */
    if (this.driverShake && step > 0 && speedKph > 0.5) {
      const sp = clamp(speedKph / this.speedRef, 0, 1.2);
      const amp = sp * (0.55 + 0.45 * sp);
      const tm = this.time;
      pitch +=
        (Math.sin(tm * 41.3) * 0.6 + Math.sin(tm * 67.9 + 0.7) * 0.4) *
        DRIVER_VIB_PITCH *
        amp;
      roll += Math.sin(tm * 33.1 + 0.4) * DRIVER_VIB_ROLL * amp;
      camYaw += Math.sin(tm * 29.7 + 1.3) * DRIVER_VIB_YAW * amp;
    }

    this.driverCamYaw = camYaw;
    this.driverCamPitch = pitch;
    this.driverCamRoll = roll;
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

    /* Look ahead along heading by a fixed reach; lean toward steering. */
    const rx = Math.cos(yaw);
    const rz = -Math.sin(yaw);
    const vSide = vx * rx + vz * rz;
    /* Keep the car locked to the same screen position at every speed:
     * look-ahead must not grow with speed or velocity, or the car sinks
     * toward the bottom edge and reads as if it is being dragged backwards. */
    const ahead = (far ? FAR_LOOK : CHASE_LOOK) * frame;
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
    /* + steer is left (same convention as chase/driver): look into the corner
     * rather than opposite it, plus a smaller lateral-slip hint. */
    const shift = clamp(steer * HOOD_LOOK_STEER + (vx * rx + vz * rz) * 0.06, -4, 4);
    this.lookTarget.set(
      px + fx * reach + rx * shift,
      py + HOOD_LOOK_UP + slope * reach,
      pz + fz * reach + rz * shift,
    );
  }

  /** QA/debug: camera solidity readback for `qa:solid`. */
  cameraClearance(): {
    mode: string;
    clearance: number;
    penetration: number;
    terrainGap: number;
    boomBlocked: boolean;
    fov: number;
    impact: number;
    airFovBonus: number;
    airFovEnabled: boolean;
  } {
    const cam = this.camera.position;
    const radius = CAM_RADIUS;
    let minGap = Number.POSITIVE_INFINITY;
    const obstacles = this.obstacles;
    if (obstacles) {
      const hits = obstacles.queryNear(cam.x, cam.z, radius + 1.5, this.clearHits);
      for (let i = 0; i < hits.length; i++) {
        const c = hits[i];
        const bottom = c.yMin !== undefined ? c.yMin : c.y;
        const top = c.yMax !== undefined ? c.yMax : c.y + c.height;
        if (cam.y + radius <= bottom || cam.y - radius >= top) continue;
        const gap = colliderGap(c, cam.x, cam.z) - radius;
        if (gap < minGap) minGap = gap;
      }
    }
    const terrain = this.world.heightAt(cam.x, cam.z);
    const terrainGap = Number.isFinite(terrain) ? cam.y - terrain : 0;
    const clearance = Number.isFinite(minGap) ? minGap : 99;
    return {
      mode: this.getMode(),
      clearance: +clearance.toFixed(3),
      penetration: +Math.max(0, -clearance).toFixed(3),
      terrainGap: +finite(terrainGap).toFixed(3),
      boomBlocked: this.boomBlocked,
      fov: +this.fov.toFixed(3),
      impact: +this.impact.toFixed(4),
      airFovBonus: +this.airFovBonus(this.car.telemetry).toFixed(3),
      airFovEnabled: this.airFovEnabled,
    };
  }

  /** True when a solid collider overlaps the camera sphere at (x,y,z). */
  private sphereBlocked(x: number, y: number, z: number, radius: number): boolean {
    const obstacles = this.obstacles;
    if (!obstacles) return false;
    const hits = obstacles.queryNear(x, z, radius, this.hits);
    for (let i = 0; i < hits.length; i++) {
      const c = hits[i];
      const bottom = c.yMin !== undefined ? c.yMin : c.y;
      const top = c.yMax !== undefined ? c.yMax : c.y + c.height;
      if (y + radius <= bottom || y - radius >= top) continue;
      if (colliderGap(c, x, z) < radius) return true;
    }
    return false;
  }

  /**
   * Pull an exterior chase/far boom target toward the car anchor when a solid
   * prop (building, tree, rock, pole, guardrail, traffic) blocks the line.
   */
  private avoidObstacles(fromX: number, fromY: number, fromZ: number, to: THREE.Vector3): void {
    this.boomBlocked = false;
    const obstacles = this.obstacles;
    if (!obstacles) return;
    const dx = to.x - fromX;
    const dy = to.y - fromY;
    const dz = to.z - fromZ;
    const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (dist < CAM_BOOM_MIN + 0.05) return;
    const radius = CAM_RADIUS + 0.05;
    const hits = obstacles.querySwept
      ? obstacles.querySwept(fromX, fromZ, to.x, to.z, radius, this.sweepHits)
      : obstacles.queryNear(
          (fromX + to.x) * 0.5,
          (fromZ + to.z) * 0.5,
          dist * 0.5 + radius,
          this.sweepHits,
        );
    const hit = this.sweepHit;
    let bestT = 1;
    let blocked = false;
    for (let i = 0; i < hits.length; i++) {
      const c = hits[i];
      const bottom = c.yMin !== undefined ? c.yMin : c.y;
      const top = c.yMax !== undefined ? c.yMax : c.y + c.height;
      /* Vertical overlap window along the boom. */
      let vLo = 0;
      let vHi = 1;
      const lo = bottom - CAM_RADIUS - fromY;
      const hi = top + CAM_RADIUS - fromY;
      if (Math.abs(dy) < 1e-6) {
        if (lo >= 0 || hi <= 0) continue;
      } else if (dy > 0) {
        if (lo / dy > vLo) vLo = lo / dy;
        if (hi / dy < vHi) vHi = hi / dy;
      } else {
        if (hi / dy > vLo) vLo = hi / dy;
        if (lo / dy < vHi) vHi = lo / dy;
      }
      if (vLo < 0) vLo = 0;
      if (vHi > 1) vHi = 1;
      if (vLo >= vHi) continue;
      let t = Infinity;
      if (sweepCircleCollider(fromX, fromZ, dx, dz, radius, c, hit)) {
        if (hit.t >= vLo && hit.t <= vHi) t = hit.t;
        else if (hit.t < vLo) {
          /* Already horizontally overlapping when the boom climbs into the
             collider's vertical span (e.g. an overhead billboard panel). */
          const x = fromX + dx * vLo;
          const z = fromZ + dz * vLo;
          if (colliderGap(c, x, z) < radius) t = vLo;
        }
      }
      if (t >= bestT || !Number.isFinite(t)) continue;
      bestT = t;
      blocked = true;
    }
    if (!blocked) return;
    this.boomBlocked = true;
    const t = Math.max(CAM_BOOM_MIN / dist, bestT - 0.05 / dist);
    to.x = fromX + dx * t;
    to.y = fromY + dy * t;
    to.z = fromZ + dz * t;
  }

  /** Keep the hood-mounted camera out of any solid prop in front of the car. */
  private avoidHoodObstacle(px: number, py: number, pz: number, cam: THREE.Vector3): void {
    if (!this.obstacles) return;
    if (!this.sphereBlocked(cam.x, cam.y, cam.z, CAM_RADIUS)) return;
    const ax = px;
    const ay = py + 1.35;
    const az = pz;
    const dx = cam.x - ax;
    const dy = cam.y - ay;
    const dz = cam.z - az;
    const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
    const steps = Math.max(1, Math.ceil(dist / 0.3));
    let clear = 0;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      if (this.sphereBlocked(ax + dx * t, ay + dy * t, az + dz * t, CAM_RADIUS)) break;
      clear = t;
    }
    cam.set(ax + dx * clear, ay + dy * clear, az + dz * clear);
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
    for (let i = 1; i <= 8; i++) {
      const t = i * 0.125;
      const x = fromX + dx * t;
      const z = fromZ + dz * t;
      const h = this.world.heightAt(x, z);
      if (!Number.isFinite(h)) continue;
      const needY = fromY + (h + margin - fromY) / t;
      if (to.y < needY) to.y = needY;
    }
  }

  /** Final placement + orientation, lean, shake, near plane and FOV write. */
  private applyCamera(addShake: boolean): void {
    const cam = this.camera;
    const driver = this.mode === 3 && this.cockpitActive;
    const near = driver ? this.driverNear : EXTERIOR_NEAR;
    let projectionDirty = false;
    if (Math.abs(cam.near - near) > 1e-6) {
      cam.near = near;
      projectionDirty = true;
    }

    let roll = 0;
    if (driver) {
      cam.up.set(0, 1, 0);
      cam.position.copy(this.camPos);
      cam.rotation.set(this.driverCamPitch, this.driverCamYaw, this.driverCamRoll, 'YXZ');
      if (addShake && this.driverShake && this.shakeScale > 0.001) {
        const kick = this.impact * this.shakeScale;
        const amp = kick * DRIVER_SHAKE_AMP;
        const t = this.time;
        if (amp > 0.00005) {
          const ox = (Math.sin(t * 57.3) + 0.55 * Math.sin(t * 91.7 + 1.1)) * amp * 0.7;
          const oy = (Math.sin(t * 63.1 + 0.6) + 0.55 * Math.sin(t * 103.3 + 2.3)) * amp;
          cam.translateX(ox);
          cam.translateY(oy);
        }
        roll += kick * DRIVER_ROLL_KICK * Math.sin(t * 47.9 + 0.9);
      }
    } else {
      cam.up.set(0, 1, 0);
      cam.position.copy(this.camPos);
      cam.lookAt(this.lookPos);
      roll = this.lean;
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
    }
    if (Math.abs(roll) > 1e-5) cam.rotateZ(roll);

    if (Math.abs(cam.fov - this.fov) > 0.005) {
      cam.fov = this.fov;
      projectionDirty = true;
    }
    if (projectionDirty) cam.updateProjectionMatrix();
  }
}
