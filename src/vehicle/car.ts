import * as THREE from 'three';
import type {
  CarControls,
  CarTelemetry,
  Collider,
  ColliderWorld,
  RoadQuery,
  SurfaceType,
  WorldSampler,
} from '../core/types';

/* ------------------------------------------------------------------ */
/* Tuning                                                              */
/* ------------------------------------------------------------------ */

const FIXED_STEP = 1 / 120;
const MAX_SUBSTEPS = 8;

const GRAVITY = 9.81;
const RIDE_HEIGHT = 0.62;
const MIN_CLEARANCE = 0.34;
const SPRING_K = 62;
const SPRING_DAMP = 11.5;

const WHEELBASE = 2.7;
const TRACK = 1.64;
const WHEEL_RADIUS = 0.34;
const CAR_RADIUS = 1.28;

const MAX_STEER = 0.55;
const STEER_RATE = 10;

const LAT_GRIP = 8.5;
const MAX_LAT_ACCEL = 12.5;
const MAX_YAW_RATE = 2.35;

const ENGINE_ACCEL = 10.8;
const BRAKE_ACCEL = 20;
const REVERSE_ACCEL = 5.5;
const DRAG = 0.0006;
const ROLLING = 0.22;
const HANDBRAKE_DECEL = 4.6;
const BOOST_ACCEL = 7;
const BOOST_DRAIN = 0.1;
const BOOST_REGEN = 0.045;

const MAX_FORWARD_SPEED = 230 / 3.6;
const MAX_BOOST_SPEED = 300 / 3.6;
const MAX_REVERSE_SPEED = 12;

const GEAR_RATIOS = [3.55, 2.3, 1.72, 1.35, 1.12, 0.96];
const FINAL_DRIVE = 3.4;
const REDLINE = 7800;
const SHIFT_UP = 0.9;
const SHIFT_DOWN = 0.34;
const SHIFT_TIME = 0.16;

const SURFACE_GRIP: Record<SurfaceType, number> = {
  asphalt: 1,
  dirt: 0.72,
  grass: 0.6,
  sand: 0.48,
};

const COLLIDER_HEAVY: Record<string, number> = {
  building: 0.85,
  rock: 0.8,
  tree: 0.5,
  pole: 0.22,
};

const SKID_MAX = 640;
const PARTICLE_MAX = 220;

const SKID_COLORS: Record<SurfaceType, [number, number, number]> = {
  asphalt: [0.035, 0.035, 0.04],
  dirt: [0.17, 0.11, 0.06],
  grass: [0.06, 0.11, 0.04],
  sand: [0.38, 0.3, 0.18],
};
const SKID_ALPHA: Record<SurfaceType, number> = {
  asphalt: 0.9,
  dirt: 0.65,
  grass: 0.48,
  sand: 0.68,
};

interface ParticleData {
  pos: Float32Array;
  vel: Float32Array;
  life: Float32Array;
  maxLife: Float32Array;
  baseSize: Float32Array;
  size: Float32Array;
  alpha: Float32Array;
}

const clamp = (v: number, lo: number, hi: number): number =>
  v < lo ? lo : v > hi ? hi : v;
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const finite = (v: number, fallback = 0): number =>
  Number.isFinite(v) ? v : fallback;

/** Build an 8-corner tapered box (wider bottom, narrower top). */
function taperedBox(
  wBottom: number,
  wTop: number,
  height: number,
  lBottom: number,
  lTop: number,
  topShiftZ: number,
): THREE.BufferGeometry {
  const hb = wBottom / 2;
  const ht = wTop / 2;
  const lb = lBottom / 2;
  const lt = lTop / 2;
  const hy = height / 2;
  const verts = new Float32Array([
    -hb, -hy, -lb, hb, -hy, -lb, hb, -hy, lb, -hb, -hy, lb,
    -ht, hy, topShiftZ - lt, ht, hy, topShiftZ - lt,
    ht, hy, topShiftZ + lt, -ht, hy, topShiftZ + lt,
  ]);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(verts, 3));
  geo.setIndex([
    0, 1, 2, 0, 2, 3,
    4, 6, 5, 4, 7, 6,
    0, 5, 1, 0, 4, 5,
    3, 2, 6, 3, 6, 7,
    1, 6, 2, 1, 5, 6,
    0, 3, 7, 0, 7, 4,
  ]);
  geo.computeVertexNormals();
  return geo;
}

function makeSkidMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { uOpacity: { value: 0.62 } },
    vertexShader: `
      attribute float aAlpha;
      attribute vec3 aColor;
      varying float vAlpha;
      varying vec3 vColor;
      void main() {
        vAlpha = aAlpha;
        vColor = aColor;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uOpacity;
      varying float vAlpha;
      varying vec3 vColor;
      void main() {
        if (vAlpha < 0.004) discard;
        gl_FragColor = vec4(vColor, vAlpha * uOpacity);
      }
    `,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
}

function makeParticleMaterial(color: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { uColor: { value: new THREE.Color(color) } },
    vertexShader: `
      attribute float aSize;
      attribute float aAlpha;
      varying float vAlpha;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = clamp(aSize * (520.0 / max(0.6, -mv.z)), 0.0, 110.0);
        gl_Position = projectionMatrix * mv;
        vAlpha = aAlpha;
      }
    `,
    fragmentShader: `
      uniform vec3 uColor;
      varying float vAlpha;
      void main() {
        vec2 p = gl_PointCoord - 0.5;
        float d = length(p);
        float a = smoothstep(0.5, 0.08, d) * vAlpha;
        if (a < 0.01) discard;
        gl_FragColor = vec4(uColor, a);
      }
    `,
    transparent: true,
    depthWrite: false,
  });
}

/* ------------------------------------------------------------------ */
/* Car                                                                 */
/* ------------------------------------------------------------------ */

export class Car {
  readonly group = new THREE.Group();
  readonly telemetry: CarTelemetry;

  private readonly scene: THREE.Scene;
  private readonly world: WorldSampler;
  private readonly roads: RoadQuery;
  private readonly colliders: ColliderWorld;

  private readonly pos = new THREE.Vector3();
  private readonly vel = new THREE.Vector3();
  private vy = 0;
  private yaw = 0;
  private yawRate = 0;
  private steerAngle = 0;
  private accumulator = 0;
  private time = 0;

  private boost = 1;
  private boosting = false;
  private gear = 1;
  private shiftTimer = 0;
  private rpm = 0.12;
  private speed = 0;
  private slip = 0;
  private drifting = false;
  private airborne = false;
  private surface: SurfaceType = 'asphalt';
  private groundY = 0;

  private readonly wheelGroundY = [0, 0, 0, 0];
  private readonly wheelWorld = [
    new THREE.Vector3(),
    new THREE.Vector3(),
    new THREE.Vector3(),
    new THREE.Vector3(),
  ];
  private readonly colliderScratch: Collider[] = [];

  /* visuals */
  private readonly bodyPivot = new THREE.Group();
  private readonly wheelPivots: THREE.Group[] = [];
  private readonly wheelSpins: THREE.Group[] = [];
  private readonly flames: THREE.Mesh[] = [];
  private brakeMat!: THREE.MeshStandardMaterial;
  private reverseMat!: THREE.MeshStandardMaterial;
  private wheelSpin = 0;
  private rearSpin = 0;
  private bodyPitch = 0;
  private bodyRoll = 0;
  private bodyHeave = 0;

  /* skid marks */
  private skidGeo!: THREE.BufferGeometry;
  private skidPos!: THREE.BufferAttribute;
  private skidAlpha!: THREE.BufferAttribute;
  private skidColor!: THREE.BufferAttribute;
  private skidCursor = 0;
  private readonly skidLast = [
    new THREE.Vector3(),
    new THREE.Vector3(),
  ];
  private readonly skidLastValid = [false, false];

  /* particles */
  private smokePoints!: THREE.Points;
  private dustPoints!: THREE.Points;
  private smokePos!: THREE.BufferAttribute;
  private smokeSize!: THREE.BufferAttribute;
  private smokeAlpha!: THREE.BufferAttribute;
  private dustPos!: THREE.BufferAttribute;
  private dustSize!: THREE.BufferAttribute;
  private dustAlpha!: THREE.BufferAttribute;
  private readonly smokeData = this.makeParticleData();
  private readonly dustData = this.makeParticleData();
  private smokeCursor = 0;
  private dustCursor = 0;
  private smokeAccum = 0;
  private dustAccum = 0;
  private randState = 0x2f6e2b1;
  private readonly headlights: THREE.SpotLight[] = [];

  constructor(
    scene: THREE.Scene,
    world: WorldSampler,
    roads: RoadQuery,
    colliders: ColliderWorld,
  ) {
    this.scene = scene;
    this.world = world;
    this.roads = roads;
    this.colliders = colliders;

    this.telemetry = {
      position: this.pos,
      quaternion: new THREE.Quaternion(),
      forward: new THREE.Vector3(0, 0, 1),
      velocity: new THREE.Vector3(),
      speedKph: 0,
      rpm: 0.12,
      gear: 1,
      boost: 1,
      boosting: false,
      drifting: false,
      slip: 0,
      surface: 'asphalt',
      wheels: this.wheelWorld,
      airborne: false,
    };

    this.buildVisuals();
    this.buildEffects();
    scene.add(this.group);

    this.reset(new THREE.Vector3(0, world.heightAt(0, 0), 0), 0);
  }

  /* ---------------------------------------------------------------- */
  /* Visual construction                                              */
  /* ---------------------------------------------------------------- */

  private buildVisuals(): void {
    const paint = new THREE.MeshPhysicalMaterial({
      color: 0xff4d1a,
      metalness: 0.7,
      roughness: 0.26,
      clearcoat: 1,
      clearcoatRoughness: 0.16,
    });
    const trim = new THREE.MeshStandardMaterial({
      color: 0x0b0c0e,
      metalness: 0.35,
      roughness: 0.55,
    });
    const glass = new THREE.MeshPhysicalMaterial({
      color: 0x0c141c,
      metalness: 0.75,
      roughness: 0.08,
      clearcoat: 1,
      clearcoatRoughness: 0.05,
    });
    const chrome = new THREE.MeshStandardMaterial({
      color: 0xc7ccd4,
      metalness: 0.95,
      roughness: 0.2,
    });
    const headMat = new THREE.MeshStandardMaterial({
      color: 0xfff6df,
      emissive: 0xfff1c8,
      emissiveIntensity: 2.4,
      roughness: 0.15,
    });
    this.brakeMat = new THREE.MeshStandardMaterial({
      color: 0x3a0505,
      emissive: 0xff1616,
      emissiveIntensity: 0.55,
      roughness: 0.25,
    });
    this.reverseMat = new THREE.MeshStandardMaterial({
      color: 0xd8d8d8,
      emissive: 0xffffff,
      emissiveIntensity: 0,
      roughness: 0.2,
    });

    const add = (
      geo: THREE.BufferGeometry,
      mat: THREE.Material,
      x: number,
      y: number,
      z: number,
      parent: THREE.Object3D = this.bodyPivot,
    ): THREE.Mesh => {
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(x, y, z);
      mesh.castShadow = true;
      parent.add(mesh);
      return mesh;
    };

    this.group.add(this.bodyPivot);

    // Main hull.
    add(taperedBox(1.9, 1.7, 0.46, 4.32, 3.98, -0.06), paint, 0, -0.1, 0);
    // Long hood.
    add(taperedBox(1.72, 1.5, 0.13, 1.52, 1.26, 0.08), paint, 0, 0.18, 1.16);
    // Rear deck.
    add(taperedBox(1.72, 1.58, 0.12, 1.1, 1.0, -0.06), paint, 0, 0.18, -1.4);
    // Cabin greenhouse.
    add(taperedBox(1.62, 1.24, 0.42, 2.0, 1.2, -0.2), glass, 0, 0.42, -0.12);
    // Roof panel.
    add(taperedBox(1.3, 1.18, 0.06, 1.22, 1.12, 0), paint, 0, 0.64, -0.24);
    // Side skirts.
    add(new THREE.BoxGeometry(0.08, 0.13, 2.5), trim, -0.94, -0.32, 0);
    add(new THREE.BoxGeometry(0.08, 0.13, 2.5), trim, 0.94, -0.32, 0);
    // Front bumper / splitter.
    add(taperedBox(1.86, 1.76, 0.24, 0.5, 0.42, 0.04), trim, 0, -0.22, 2.03);
    add(new THREE.BoxGeometry(1.94, 0.05, 0.46), trim, 0, -0.35, 2.1);
    // Rear diffuser.
    add(new THREE.BoxGeometry(1.8, 0.09, 0.42), trim, 0, -0.33, -2.04);
    // Grille.
    add(new THREE.BoxGeometry(0.86, 0.14, 0.05), trim, 0, 0.02, 2.17);
    // Mirrors.
    add(new THREE.BoxGeometry(0.2, 0.09, 0.24), paint, -0.98, 0.34, 0.52);
    add(new THREE.BoxGeometry(0.2, 0.09, 0.24), paint, 0.98, 0.34, 0.52);
    // Rear wing.
    add(new THREE.BoxGeometry(1.72, 0.06, 0.34), trim, 0, 0.52, -1.95);
    add(new THREE.BoxGeometry(0.07, 0.3, 0.12), trim, -0.56, 0.37, -1.95);
    add(new THREE.BoxGeometry(0.07, 0.3, 0.12), trim, 0.56, 0.37, -1.95);
    // Headlight lenses.
    add(new THREE.BoxGeometry(0.44, 0.1, 0.06), headMat, -0.62, 0.05, 2.16);
    add(new THREE.BoxGeometry(0.44, 0.1, 0.06), headMat, 0.62, 0.05, 2.16);
    // Tail lights.
    add(new THREE.BoxGeometry(0.52, 0.09, 0.05), this.brakeMat, -0.6, 0.06, -2.16);
    add(new THREE.BoxGeometry(0.52, 0.09, 0.05), this.brakeMat, 0.6, 0.06, -2.16);
    // Reverse lights.
    add(new THREE.BoxGeometry(0.18, 0.07, 0.05), this.reverseMat, -0.24, 0.0, -2.16);
    add(new THREE.BoxGeometry(0.18, 0.07, 0.05), this.reverseMat, 0.24, 0.0, -2.16);
    // Exhaust tips.
    const exhaustGeo = new THREE.CylinderGeometry(0.07, 0.07, 0.2, 10);
    exhaustGeo.rotateX(Math.PI / 2);
    add(exhaustGeo, chrome, -0.34, -0.3, -2.12);
    add(exhaustGeo, chrome, 0.34, -0.3, -2.12);

    // Wheels: FL, FR, RL, RR.
    const wheelX = [-TRACK / 2, TRACK / 2, -TRACK / 2, TRACK / 2];
    const wheelZ = [WHEELBASE / 2, WHEELBASE / 2, -WHEELBASE / 2, -WHEELBASE / 2];
    for (let i = 0; i < 4; i++) {
      const pivot = new THREE.Group();
      pivot.position.set(wheelX[i], -0.21, wheelZ[i]);
      const spin = this.buildWheel();
      pivot.add(spin);
      this.group.add(pivot);
      this.wheelPivots.push(pivot);
      this.wheelSpins.push(spin);
    }

    // Headlight spotlights (modest; read at night).
    for (const x of [-0.62, 0.62]) {
      const light = new THREE.SpotLight(0xfff1d6, 42, 85, 0.46, 0.75, 1.35);
      light.position.set(x, 0.08, 2.1);
      light.castShadow = false;
      const target = new THREE.Object3D();
      target.position.set(x * 0.55, -0.9, 22);
      this.bodyPivot.add(target);
      light.target = target;
      this.bodyPivot.add(light);
      this.headlights.push(light);
    }

    // Exhaust flames.
    const flameGeo = new THREE.ConeGeometry(0.11, 0.55, 8, 1, true);
    flameGeo.rotateX(-Math.PI / 2);
    flameGeo.translate(0, 0, -0.26);
    const flameMat = new THREE.MeshBasicMaterial({
      color: 0xff7a2a,
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    for (const x of [-0.34, 0.34]) {
      const flame = new THREE.Mesh(flameGeo, flameMat);
      flame.position.set(x, -0.3, -2.18);
      flame.visible = false;
      this.bodyPivot.add(flame);
      this.flames.push(flame);
    }
  }

  private buildWheel(): THREE.Group {
    const spin = new THREE.Group();
    const tireGeo = new THREE.CylinderGeometry(WHEEL_RADIUS, WHEEL_RADIUS, 0.26, 16);
    tireGeo.rotateZ(Math.PI / 2);
    const tire = new THREE.Mesh(
      tireGeo,
      new THREE.MeshStandardMaterial({ color: 0x0b0b0d, roughness: 0.95 }),
    );
    tire.castShadow = true;
    spin.add(tire);

    const rimGeo = new THREE.CylinderGeometry(0.225, 0.225, 0.27, 12);
    rimGeo.rotateZ(Math.PI / 2);
    const rim = new THREE.Mesh(
      rimGeo,
      new THREE.MeshStandardMaterial({ color: 0xb9bec7, metalness: 0.95, roughness: 0.24 }),
    );
    spin.add(rim);

    const spokeGeo = new THREE.BoxGeometry(0.06, 0.36, 0.055);
    const spokeMat = new THREE.MeshStandardMaterial({
      color: 0x8f959e,
      metalness: 0.9,
      roughness: 0.3,
    });
    for (let i = 0; i < 5; i++) {
      const spoke = new THREE.Mesh(spokeGeo, spokeMat);
      spoke.rotation.x = (i * Math.PI * 2) / 5;
      spin.add(spoke);
    }
    const hubGeo = new THREE.CylinderGeometry(0.075, 0.075, 0.29, 8);
    hubGeo.rotateZ(Math.PI / 2);
    spin.add(
      new THREE.Mesh(
        hubGeo,
        new THREE.MeshStandardMaterial({ color: 0x2a2d31, metalness: 0.8, roughness: 0.35 }),
      ),
    );
    return spin;
  }

  /* ---------------------------------------------------------------- */
  /* Simulation                                                       */
  /* ---------------------------------------------------------------- */

  private readonly normal = new THREE.Vector3();
  private readonly neutralControls: CarControls = {
    steer: 0,
    throttle: 0,
    brake: 0,
    handbrake: false,
    boost: false,
  };
  private boostLocked = false;

  update(dt: number, controls: CarControls): void {
    const step = clamp(finite(dt, 0), 0, 0.05);
    this.time += step;
    this.accumulator += step;

    let iterations = 0;
    while (this.accumulator >= FIXED_STEP && iterations < MAX_SUBSTEPS) {
      this.physicsStep(FIXED_STEP, controls);
      this.accumulator -= FIXED_STEP;
      iterations++;
    }
    if (iterations === MAX_SUBSTEPS) this.accumulator = 0;

    this.updateVisuals(step, controls);
    this.updateEffects(step, controls);
    this.syncTelemetry();
  }

  /** 0 = full daylight, 1 = night. Keeps headlight beams subtle in daylight. */
  setNight(night: number): void {
    const n = clamp(finite(night, 0), 0, 1);
    const intensity = 2 + 46 * n;
    for (const light of this.headlights) light.intensity = intensity;
  }

  reset(position: THREE.Vector3, yaw: number): void {
    const limit = Math.max(50, this.world.size / 2 - 25);
    this.pos.set(
      clamp(finite(position.x, 0), -limit, limit),
      0,
      clamp(finite(position.z, 0), -limit, limit),
    );
    this.yaw = finite(yaw, 0);
    const avgGround = this.sampleWheels(this.pos.x, this.pos.z, this.yaw);
    this.pos.y = avgGround + RIDE_HEIGHT - GRAVITY / SPRING_K;
    this.groundY = avgGround;

    this.vel.set(0, 0, 0);
    this.vy = 0;
    this.yawRate = 0;
    this.steerAngle = 0;
    this.accumulator = 0;
    this.boost = 1;
    this.boostLocked = false;
    this.boosting = false;
    this.gear = 1;
    this.shiftTimer = 0;
    this.rpm = 0.12;
    this.speed = 0;
    this.slip = 0;
    this.drifting = false;
    this.airborne = false;
    this.surface = this.world.surfaceAt(this.pos.x, this.pos.z);
    this.bodyPitch = 0;
    this.bodyRoll = 0;
    this.bodyHeave = 0;
    this.wheelSpin = 0;
    this.rearSpin = 0;
    this.skidLastValid[0] = false;
    this.skidLastValid[1] = false;
    for (const d of [this.smokeData, this.dustData]) {
      d.life.fill(0);
      d.alpha.fill(0);
      d.size.fill(0);
    }
    this.smokeSize.needsUpdate = true;
    this.smokeAlpha.needsUpdate = true;
    this.dustSize.needsUpdate = true;
    this.dustAlpha.needsUpdate = true;
    this.smokeAccum = 0;
    this.dustAccum = 0;

    this.updateVisuals(0, this.neutralControls);
    this.syncTelemetry();
  }

  private physicsStep(h: number, controls: CarControls): void {
    if (
      !Number.isFinite(this.pos.x) ||
      !Number.isFinite(this.pos.y) ||
      !Number.isFinite(this.pos.z) ||
      !Number.isFinite(this.vel.x) ||
      !Number.isFinite(this.vel.z) ||
      !Number.isFinite(this.yaw)
    ) {
      this.reset(
        new THREE.Vector3(finite(this.pos.x, 0), 0, finite(this.pos.z, 0)),
        finite(this.yaw, 0),
      );
      return;
    }

    const avgGround = this.sampleWheels(this.pos.x, this.pos.z, this.yaw);
    const startCenter = this.world.heightAt(this.pos.x, this.pos.z);
    const floorGround = Math.max(avgGround, startCenter);
    this.groundY = avgGround;
    this.surface = this.world.surfaceAt(this.pos.x, this.pos.z);
    const grip = SURFACE_GRIP[this.surface];
    const normal = this.world.normalAt(this.pos.x, this.pos.z, this.normal);

    /* Vertical suspension / ballistic air. */
    const targetY = avgGround + RIDE_HEIGHT;
    if (this.pos.y < targetY) {
      this.vy += (SPRING_K * (targetY - this.pos.y) - SPRING_DAMP * this.vy) * h;
    }
    this.vy -= GRAVITY * h;
    this.pos.y += this.vy * h;
    const floor = floorGround + MIN_CLEARANCE;
    if (this.pos.y < floor) {
      this.pos.y = floor;
      if (this.vy < 0) this.vy = 0;
    }
    const wasAirborne = this.airborne;
    this.airborne = this.pos.y - avgGround > RIDE_HEIGHT + 0.16;
    if (wasAirborne && !this.airborne) {
      if (this.vy < 0) this.vy *= 0.12;
      this.yawRate *= 0.7;
    }

    /* Speed-sensitive steering. */
    const speedAbs = Math.hypot(this.vel.x, this.vel.z);
    const speedFactor = clamp(speedAbs / 55, 0, 1);
    const maxSteer = MAX_STEER * (1 - 0.72 * speedFactor);
    const steerTarget = clamp(controls.steer, -1, 1) * maxSteer;
    this.steerAngle += (steerTarget - this.steerAngle) * Math.min(1, STEER_RATE * h);

    const fx = Math.sin(this.yaw);
    const fz = Math.cos(this.yaw);
    const rx = Math.cos(this.yaw);
    const rz = -Math.sin(this.yaw);
    let vF = this.vel.x * fx + this.vel.z * fz;
    let vL = this.vel.x * rx + this.vel.z * rz;

    /* Automatic gearbox. */
    if (vF < -0.6) this.gear = -1;
    else if (vF > 0.6) {
      if (this.gear < 1) this.gear = 1;
    } else this.gear = 0;

    if (this.gear >= 1) {
      this.rpm = this.computeRpm(vF, GEAR_RATIOS[this.gear - 1]);
      if (this.shiftTimer <= 0) {
        if (this.rpm > SHIFT_UP && this.gear < 6) {
          this.gear++;
          this.shiftTimer = SHIFT_TIME;
          this.rpm = this.computeRpm(vF, GEAR_RATIOS[this.gear - 1]);
        } else if (this.rpm < SHIFT_DOWN && this.gear > 1) {
          this.gear--;
          this.shiftTimer = SHIFT_TIME;
          this.rpm = this.computeRpm(vF, GEAR_RATIOS[this.gear - 1]);
        }
      }
    } else if (this.gear === -1) {
      this.rpm = this.computeRpm(vF, 3.9);
    } else {
      this.rpm = 0.12;
    }
    this.shiftTimer = Math.max(0, this.shiftTimer - h);

    /* Longitudinal forces. */
    const throttle = clamp(controls.throttle, 0, 1);
    const brake = clamp(controls.brake, 0, 1);
    const grounded = !this.airborne;
    const driveRatio =
      this.gear >= 1
        ? GEAR_RATIOS[this.gear - 1]
        : this.gear === -1
          ? 3.9
          : GEAR_RATIOS[0];
    const torque = 0.72 + 0.28 * Math.sin(Math.PI * clamp(this.rpm, 0, 1));

    if (this.boost <= 0.005) this.boostLocked = true;
    if (this.boost > 0.2) this.boostLocked = false;
    const wantBoost =
      controls.boost &&
      throttle > 0.15 &&
      grounded &&
      !this.boostLocked &&
      this.boost > 0.005 &&
      vF > -0.5;
    this.boosting = wantBoost;
    if (wantBoost) {
      this.boost = Math.max(0, this.boost - BOOST_DRAIN * h);
    } else {
      this.boost = Math.min(1, this.boost + BOOST_REGEN * h);
    }

    let aLong = 0;
    if (grounded) {
      if (throttle > 0) {
        if (vF < -0.5) {
          aLong += BRAKE_ACCEL * 0.75 * throttle;
        } else {
          const shiftCut = this.shiftTimer > 0 ? 0.12 : 1;
          aLong +=
            ENGINE_ACCEL *
            throttle *
            shiftCut *
            torque *
            (driveRatio / GEAR_RATIOS[0]) *
            (0.62 + 0.38 * grip);
          if (wantBoost) aLong += BOOST_ACCEL * throttle;
        }
      }
      if (brake > 0) {
        if (vF > 0.6) {
          aLong -= BRAKE_ACCEL * brake * grip;
        } else if (vF > -MAX_REVERSE_SPEED) {
          aLong -= REVERSE_ACCEL * brake * grip;
        }
      }
      aLong += GRAVITY * normal.y * (normal.x * fx + normal.z * fz);
      if (controls.handbrake && speedAbs > 1) {
        aLong -= Math.sign(vF) * HANDBRAKE_DECEL;
      }
      if (throttle < 0.05 && brake < 0.05 && speedAbs > 0.2) {
        aLong -= Math.sign(vF) * 0.4;
      }
    }
    aLong -= DRAG * vF * Math.abs(vF);
    if (speedAbs > 0.05) aLong -= Math.sign(vF) * ROLLING;
    const maxForward = wantBoost ? MAX_BOOST_SPEED : MAX_FORWARD_SPEED;
    if (vF > maxForward) aLong -= (vF - maxForward) * 5;
    if (vF < -MAX_REVERSE_SPEED) aLong += (-MAX_REVERSE_SPEED - vF) * 5;
    vF += aLong * h;
    if (wantBoost && vF > MAX_BOOST_SPEED) vF = MAX_BOOST_SPEED;
    if (vF < -MAX_REVERSE_SPEED) vF = -MAX_REVERSE_SPEED;

    /* Lateral grip / handbrake slide / lift-off oversteer. */
    let latRate = LAT_GRIP * grip;
    let maxLat = MAX_LAT_ACCEL * grip;
    const liftOff =
      grounded &&
      throttle < 0.05 &&
      brake < 0.05 &&
      speedAbs > 10 &&
      Math.abs(controls.steer) > 0.22;
    if (controls.handbrake) {
      latRate *= 0.34;
      maxLat *= 0.52;
    } else if (liftOff) {
      latRate *= 0.9;
    }
    if (grounded && speedAbs > 0.15) {
      const dv = clamp(vL * latRate * h, -maxLat * h, maxLat * h);
      vL -= dv;
    } else if (!grounded) {
      vL *= 1 - 0.02 * h;
    }

    /* Yaw. */
    let targetYaw = (vF / WHEELBASE) * Math.tan(this.steerAngle);
    let yawLimit = ((MAX_LAT_ACCEL * grip) / Math.max(Math.abs(vF), 3)) * 1.18;
    if (controls.handbrake) yawLimit *= 2.4;
    else if (liftOff) yawLimit *= 1.12;
    targetYaw = clamp(targetYaw, -yawLimit, yawLimit);
    targetYaw = clamp(targetYaw, -MAX_YAW_RATE, MAX_YAW_RATE);
    if (grounded) {
      const response = controls.handbrake ? 13 : 9;
      this.yawRate += (targetYaw - this.yawRate) * Math.min(1, response * h);
      if (Math.abs(controls.steer) < 0.08) this.yawRate *= 1 - 1.2 * h;
    } else {
      this.yawRate += controls.steer * 0.8 * h;
      this.yawRate *= 1 - 0.5 * h;
    }
    this.yawRate = clamp(this.yawRate, -3.2, 3.2);

    /* Slip + drift bookkeeping. */
    const slipAngle = Math.atan2(Math.abs(vL), Math.max(Math.abs(vF), 1.5));
    const rawSlip = clamp(slipAngle / 0.65, 0, 1);
    this.slip += (rawSlip - this.slip) * Math.min(1, 14 * h);
    const steering = Math.abs(controls.steer) > 0.06;
    this.drifting =
      grounded &&
      Math.abs(vF) > 5 &&
      ((this.slip > 0.27 && (steering || this.slip > 0.55)) ||
        (controls.handbrake && speedAbs > 4 && this.slip > 0.1));

    /* Integrate. */
    this.vel.x = fx * vF + rx * vL;
    this.vel.z = fz * vF + rz * vL;
    this.pos.x += this.vel.x * h;
    this.pos.z += this.vel.z * h;
    this.yaw += this.yawRate * h;
    if (this.yaw > Math.PI) this.yaw -= Math.PI * 2;
    else if (this.yaw < -Math.PI) this.yaw += Math.PI * 2;

    this.clampToWorld(h);
    this.resolveCollisions();

    this.speed = Math.hypot(this.vel.x, this.vel.z);
    const centerGround = this.world.heightAt(this.pos.x, this.pos.z);
    this.groundY = centerGround;
    const endFloor = centerGround + MIN_CLEARANCE;
    if (this.pos.y < endFloor) {
      this.pos.y = endFloor;
      if (this.vy < 0) this.vy = 0;
    }
    this.airborne = this.pos.y - centerGround > RIDE_HEIGHT + 0.16;
    this.surface = this.world.surfaceAt(this.pos.x, this.pos.z);
  }

  private computeRpm(vF: number, ratio: number): number {
    const wheelRps = Math.abs(vF) / (Math.PI * 2 * WHEEL_RADIUS);
    const raw = (wheelRps * ratio * FINAL_DRIVE * 60) / REDLINE;
    return clamp(raw, 0.12, 1);
  }

  private clampToWorld(h: number): void {
    const limit = Math.max(50, this.world.size / 2 - 25);
    const soft = limit - 30;
    if (this.pos.x > soft) this.vel.x -= (this.pos.x - soft) * 0.8 * h;
    else if (this.pos.x < -soft) this.vel.x += (-soft - this.pos.x) * 0.8 * h;
    if (this.pos.z > soft) this.vel.z -= (this.pos.z - soft) * 0.8 * h;
    else if (this.pos.z < -soft) this.vel.z += (-soft - this.pos.z) * 0.8 * h;

    if (this.pos.x > limit) {
      this.pos.x = limit;
      if (this.vel.x > 0) this.vel.x *= -0.15;
    } else if (this.pos.x < -limit) {
      this.pos.x = -limit;
      if (this.vel.x < 0) this.vel.x *= -0.15;
    }
    if (this.pos.z > limit) {
      this.pos.z = limit;
      if (this.vel.z > 0) this.vel.z *= -0.15;
    } else if (this.pos.z < -limit) {
      this.pos.z = -limit;
      if (this.vel.z < 0) this.vel.z *= -0.15;
    }
  }

  private resolveCollisions(): void {
    const list = this.colliders.queryNear(
      this.pos.x,
      this.pos.z,
      3.5,
      this.colliderScratch,
    );
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      if (this.pos.y > c.y + c.height + 0.9) continue;
      const dx = this.pos.x - c.x;
      const dz = this.pos.z - c.z;
      const minDist = CAR_RADIUS + c.radius;
      const distSq = dx * dx + dz * dz;
      if (distSq >= minDist * minDist || distSq < 1e-8) continue;
      const dist = Math.sqrt(distSq);
      const nx = dx / dist;
      const nz = dz / dist;
      this.pos.x += nx * (minDist - dist);
      this.pos.z += nz * (minDist - dist);

      const inward = this.vel.x * nx + this.vel.z * nz;
      if (inward >= 0) continue;
      const impact = -inward;
      const kindLoss = COLLIDER_HEAVY[c.kind] ?? 0.4;
      this.vel.x -= nx * inward * 1.15;
      this.vel.z -= nz * inward * 1.15;
      const loss = clamp(impact / 22, 0, 1) * kindLoss;
      const keep = 1 - loss * 0.75;
      this.vel.x *= keep;
      this.vel.z *= keep;

      const rx = Math.cos(this.yaw);
      const rz = -Math.sin(this.yaw);
      const side = -dx * rx - dz * rz;
      const kick = clamp(impact * 0.02, 0, 0.55) * (0.6 + kindLoss);
      this.yawRate -= Math.sign(side || 1) * kick;
      this.yawRate = clamp(this.yawRate, -3, 3);
      if (kindLoss < 0.6) {
        const deflect = impact * (0.55 - kindLoss * 0.5) * 0.8;
        const sgn = Math.sign(side || 1);
        this.vel.x += nz * sgn * deflect;
        this.vel.z += -nx * sgn * deflect;
      }
      this.vy = Math.max(this.vy, impact * 0.035);
    }
  }

  private sampleWheels(x: number, z: number, yaw: number): number {
    const fx = Math.sin(yaw);
    const fz = Math.cos(yaw);
    const rx = Math.cos(yaw);
    const rz = -Math.sin(yaw);
    let sum = 0;
    for (let i = 0; i < 4; i++) {
      const lx = (i % 2 === 0 ? -1 : 1) * (TRACK / 2);
      const lz = (i < 2 ? 1 : -1) * (WHEELBASE / 2);
      const wx = x + rx * lx + fx * lz;
      const wz = z + rz * lx + fz * lz;
      const gy = this.world.heightAt(wx, wz);
      this.wheelGroundY[i] = gy;
      this.wheelWorld[i].set(wx, gy + WHEEL_RADIUS, wz);
      sum += gy;
    }
    return sum / 4;
  }

  private syncTelemetry(): void {
    const t = this.telemetry;
    t.position.copy(this.pos);
    t.quaternion.copy(this.group.quaternion);
    t.forward.set(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    t.velocity.set(this.vel.x, this.vy, this.vel.z);
    t.speedKph = Math.hypot(this.vel.x, this.vel.z) * 3.6;
    t.rpm = this.rpm;
    t.gear = this.gear;
    t.boost = this.boost;
    t.boosting = this.boosting;
    t.drifting = this.drifting;
    t.slip = this.slip;
    t.surface = this.surface;
    t.airborne = this.airborne;
  }

  /* ---------------------------------------------------------------- */
  /* Visual sync                                                      */
  /* ---------------------------------------------------------------- */

  private skidMesh!: THREE.Mesh;

  private updateVisuals(dt: number, controls: CarControls): void {
    const avgGround = this.sampleWheels(this.pos.x, this.pos.z, this.yaw);
    this.groundY = avgGround;

    this.group.position.copy(this.pos);
    this.group.rotation.set(0, this.yaw, 0);

    const fx = Math.sin(this.yaw);
    const fz = Math.cos(this.yaw);
    const vF = this.vel.x * fx + this.vel.z * fz;
    const speed = Math.hypot(this.vel.x, this.vel.z);

    this.wheelSpin += (vF / WHEEL_RADIUS) * dt;
    const rearLocked = controls.handbrake && Math.abs(vF) > 1;
    if (!rearLocked) this.rearSpin += (vF / WHEEL_RADIUS) * dt;
    for (let i = 0; i < 4; i++) {
      const pivot = this.wheelPivots[i];
      pivot.position.y = clamp(
        this.wheelGroundY[i] + WHEEL_RADIUS - this.pos.y,
        -0.3,
        0.02,
      );
      pivot.rotation.y = i < 2 ? this.steerAngle : 0;
      this.wheelSpins[i].rotation.x = i < 2 ? this.wheelSpin : this.rearSpin;
    }

    /* Body pitch / roll / heave. */
    const frontH = (this.wheelGroundY[0] + this.wheelGroundY[1]) * 0.5;
    const rearH = (this.wheelGroundY[2] + this.wheelGroundY[3]) * 0.5;
    const leftH = (this.wheelGroundY[0] + this.wheelGroundY[2]) * 0.5;
    const rightH = (this.wheelGroundY[1] + this.wheelGroundY[3]) * 0.5;
    let pitchTarget = Math.atan2(rearH - frontH, WHEELBASE);
    let rollTarget = Math.atan2(rightH - leftH, TRACK);

    if (this.airborne) {
      pitchTarget = clamp(
        -Math.atan2(this.vy, Math.max(speed, 6)) * 0.6,
        -0.3,
        0.3,
      );
    } else {
      const brake = clamp(controls.brake, 0, 1);
      const throttle = clamp(controls.throttle, 0, 1);
      const accelPitch =
        brake > 0.05 ? 0.022 : throttle > 0.05 ? -0.016 : 0;
      pitchTarget += accelPitch * clamp(speed / 30, 0, 1);
      rollTarget += clamp(this.yawRate * vF * 0.006, -0.075, 0.075);
    }
    pitchTarget = clamp(pitchTarget, -0.28, 0.28);
    rollTarget = clamp(rollTarget, -0.12, 0.12);
    const k = dt > 0 ? Math.min(1, 7 * dt) : 1;
    this.bodyPitch += (pitchTarget - this.bodyPitch) * k;
    this.bodyRoll += (rollTarget - this.bodyRoll) * k;
    this.bodyPivot.rotation.x = this.bodyPitch;
    this.bodyPivot.rotation.z = this.bodyRoll;

    const heaveTarget = clamp(
      (avgGround + RIDE_HEIGHT - this.pos.y) * 0.45,
      -0.06,
      0.07,
    );
    this.bodyHeave += (heaveTarget - this.bodyHeave) * k;
    this.bodyPivot.position.y = -this.bodyHeave;

    /* Lights + flames. */
    const braking =
      (controls.brake > 0.08 && vF > 0.5) ||
      (controls.throttle > 0.08 && vF < -0.5) ||
      (controls.handbrake && speed > 2);
    this.brakeMat.emissiveIntensity = braking ? 3.6 : 0.55;
    this.reverseMat.emissiveIntensity = this.gear === -1 ? 2.2 : 0;

    for (let i = 0; i < this.flames.length; i++) {
      const flame = this.flames[i];
      flame.visible = this.boosting;
      if (this.boosting) {
        const flicker =
          0.85 +
          0.3 * Math.sin(this.time * 47 + i * 2.4) +
          0.12 * Math.sin(this.time * 91 + i * 1.3);
        flame.scale.set(1, 1, clamp(flicker, 0.6, 1.4));
      }
    }
  }

  /* ---------------------------------------------------------------- */
  /* Effects                                                          */
  /* ---------------------------------------------------------------- */

  private buildEffects(): void {
    /* Skid marks: one pooled mesh of quads. */
    const verts = SKID_MAX * 4;
    const skidPos = new Float32Array(verts * 3);
    const skidAlpha = new Float32Array(verts);
    const skidColor = new Float32Array(verts * 3);
    const indices = new Uint16Array(SKID_MAX * 6);
    for (let q = 0; q < SKID_MAX; q++) {
      const v = q * 4;
      const ix = q * 6;
      indices[ix] = v;
      indices[ix + 1] = v + 1;
      indices[ix + 2] = v + 2;
      indices[ix + 3] = v + 2;
      indices[ix + 4] = v + 1;
      indices[ix + 5] = v + 3;
    }
    this.skidGeo = new THREE.BufferGeometry();
    this.skidPos = new THREE.BufferAttribute(skidPos, 3);
    this.skidAlpha = new THREE.BufferAttribute(skidAlpha, 1);
    this.skidColor = new THREE.BufferAttribute(skidColor, 3);
    this.skidGeo.setAttribute('position', this.skidPos);
    this.skidGeo.setAttribute('aAlpha', this.skidAlpha);
    this.skidGeo.setAttribute('aColor', this.skidColor);
    this.skidGeo.setIndex(new THREE.BufferAttribute(indices, 1));
    this.skidMesh = new THREE.Mesh(this.skidGeo, makeSkidMaterial());
    this.skidMesh.frustumCulled = false;
    this.skidMesh.renderOrder = 1;
    this.scene.add(this.skidMesh);

    /* Smoke + dust point pools. */
    this.smokePoints = this.makePoints(this.smokeData, 0x9c9c9c);
    this.smokePos = this.smokePoints.geometry.getAttribute('position') as THREE.BufferAttribute;
    this.smokeSize = this.smokePoints.geometry.getAttribute('aSize') as THREE.BufferAttribute;
    this.smokeAlpha = this.smokePoints.geometry.getAttribute('aAlpha') as THREE.BufferAttribute;
    this.dustPoints = this.makePoints(this.dustData, 0xb79364);
    this.dustPos = this.dustPoints.geometry.getAttribute('position') as THREE.BufferAttribute;
    this.dustSize = this.dustPoints.geometry.getAttribute('aSize') as THREE.BufferAttribute;
    this.dustAlpha = this.dustPoints.geometry.getAttribute('aAlpha') as THREE.BufferAttribute;
  }

  private makeParticleData(): ParticleData {
    return {
      pos: new Float32Array(PARTICLE_MAX * 3),
      vel: new Float32Array(PARTICLE_MAX * 3),
      life: new Float32Array(PARTICLE_MAX),
      maxLife: new Float32Array(PARTICLE_MAX),
      baseSize: new Float32Array(PARTICLE_MAX),
      size: new Float32Array(PARTICLE_MAX),
      alpha: new Float32Array(PARTICLE_MAX),
    };
  }

  private makePoints(data: ParticleData, color: number): THREE.Points {
    const geo = new THREE.BufferGeometry();
    const pos = new THREE.BufferAttribute(data.pos, 3);
    const size = new THREE.BufferAttribute(data.size, 1);
    const alpha = new THREE.BufferAttribute(data.alpha, 1);
    pos.setUsage(THREE.DynamicDrawUsage);
    size.setUsage(THREE.DynamicDrawUsage);
    alpha.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', pos);
    geo.setAttribute('aSize', size);
    geo.setAttribute('aAlpha', alpha);
    const points = new THREE.Points(geo, makeParticleMaterial(color));
    points.frustumCulled = false;
    points.renderOrder = 2;
    this.scene.add(points);
    return points;
  }

  private updateEffects(dt: number, controls: CarControls): void {
    /* Fade existing skid marks. */
    const sa = this.skidAlpha.array as Float32Array;
    const decay = Math.max(0, 1 - 0.085 * dt);
    let anySkid = false;
    for (let i = 0; i < sa.length; i++) {
      if (sa[i] > 0.003) {
        sa[i] *= decay;
        anySkid = true;
      } else if (sa[i] !== 0) {
        sa[i] = 0;
      }
    }
    if (anySkid) this.skidAlpha.needsUpdate = true;

    const speed = Math.hypot(this.vel.x, this.vel.z);
    const grounded = !this.airborne;
    if (dt > 0 && grounded && speed > 3) {
      const offroad = this.surface !== 'asphalt';
      const hardBrake = controls.brake > 0.75 && speed > 16;
      const steering = Math.abs(controls.steer) > 0.06;
      const sliding = this.slip > 0.3 && (steering || this.slip > 0.55);
      const slipping =
        sliding ||
        hardBrake ||
        (controls.handbrake && speed > 3.5 && this.slip > 0.06);
      if (slipping) this.emitSkid();

      if (!offroad) {
        let rate = 0;
        if (sliding) rate += clamp(this.slip * 60, 12, 46);
        if (controls.handbrake && speed > 4) rate += 20;
        if (hardBrake) rate += 16;
        if (rate > 0) {
          this.smokeAccum += rate * dt;
          while (this.smokeAccum >= 1) {
            this.smokeAccum -= 1;
            this.spawnParticle(this.smokeData, false);
          }
        }
      } else {
        const rate =
          clamp((speed - 4) * 1.5, 0, 46) + (slipping ? 18 : 0);
        this.dustAccum += rate * dt;
        while (this.dustAccum >= 1) {
          this.dustAccum -= 1;
          this.spawnParticle(this.dustData, true);
        }
      }
    }

    this.integrateParticles(
      this.smokeData,
      this.smokePos,
      this.smokeSize,
      this.smokeAlpha,
      dt,
      false,
    );
    this.integrateParticles(
      this.dustData,
      this.dustPos,
      this.dustSize,
      this.dustAlpha,
      dt,
      true,
    );
  }

  private emitSkid(): void {
    const col = SKID_COLORS[this.surface];
    const alphaBase =
      SKID_ALPHA[this.surface] * clamp(0.45 + this.slip, 0.35, 1);
    const p = this.skidPos.array as Float32Array;
    const a = this.skidAlpha.array as Float32Array;
    const c = this.skidColor.array as Float32Array;

    for (let wi = 2; wi < 4; wi++) {
      const idx = wi - 2;
      const w = this.wheelWorld[wi];
      const x = w.x;
      const z = w.z;
      const y = w.y - WHEEL_RADIUS + 0.035;
      const last = this.skidLast[idx];
      if (!this.skidLastValid[idx]) {
        last.set(x, y, z);
        this.skidLastValid[idx] = true;
        continue;
      }
      const dx = x - last.x;
      const dz = z - last.z;
      const d = Math.hypot(dx, dz);
      if (d < 0.16) continue;
      if (d > 6) {
        last.set(x, y, z);
        continue;
      }
      const half = 0.11;
      const px = (-dz / d) * half;
      const pz = (dx / d) * half;
      const q = this.skidCursor;
      const v = q * 4;
      p[v * 3] = last.x + px;
      p[v * 3 + 1] = last.y;
      p[v * 3 + 2] = last.z + pz;
      p[(v + 1) * 3] = last.x - px;
      p[(v + 1) * 3 + 1] = last.y;
      p[(v + 1) * 3 + 2] = last.z - pz;
      p[(v + 2) * 3] = x + px;
      p[(v + 2) * 3 + 1] = y;
      p[(v + 2) * 3 + 2] = z + pz;
      p[(v + 3) * 3] = x - px;
      p[(v + 3) * 3 + 1] = y;
      p[(v + 3) * 3 + 2] = z - pz;
      for (let j = 0; j < 4; j++) {
        a[v + j] = alphaBase;
        const o = (v + j) * 3;
        c[o] = col[0];
        c[o + 1] = col[1];
        c[o + 2] = col[2];
      }
      this.skidPos.needsUpdate = true;
      this.skidAlpha.needsUpdate = true;
      this.skidColor.needsUpdate = true;
      this.skidCursor = (q + 1) % SKID_MAX;
      last.set(x, y, z);
    }
  }

  private spawnParticle(d: ParticleData, dust: boolean): void {
    const cursor = dust ? this.dustCursor : this.smokeCursor;
    const wi = this.rand() < 0.5 ? 2 : 3;
    const w = this.wheelWorld[wi];
    const i3 = cursor * 3;
    d.pos[i3] = w.x + (this.rand() - 0.5) * 0.35;
    d.pos[i3 + 1] = w.y - WHEEL_RADIUS + 0.1 + this.rand() * 0.1;
    d.pos[i3 + 2] = w.z + (this.rand() - 0.5) * 0.35;
    const spread = dust ? 2.1 : 1.5;
    d.vel[i3] = this.vel.x * 0.18 + (this.rand() - 0.5) * spread;
    d.vel[i3 + 1] = (dust ? 0.55 : 0.85) + this.rand() * (dust ? 1.0 : 1.4);
    d.vel[i3 + 2] = this.vel.z * 0.18 + (this.rand() - 0.5) * spread;
    const life = dust ? 0.8 + this.rand() * 0.9 : 0.55 + this.rand() * 0.65;
    d.life[cursor] = life;
    d.maxLife[cursor] = life;
    d.baseSize[cursor] = dust
      ? 0.26 + this.rand() * 0.32
      : 0.2 + this.rand() * 0.3;
    d.size[cursor] = d.baseSize[cursor];
    d.alpha[cursor] = dust ? 0.34 : 0.36;
    if (dust) this.dustCursor = (cursor + 1) % PARTICLE_MAX;
    else this.smokeCursor = (cursor + 1) % PARTICLE_MAX;
  }

  private integrateParticles(
    d: ParticleData,
    posAttr: THREE.BufferAttribute,
    sizeAttr: THREE.BufferAttribute,
    alphaAttr: THREE.BufferAttribute,
    dt: number,
    dust: boolean,
  ): void {
    let any = false;
    const drag = Math.exp(-(dust ? 1.5 : 2.2) * dt);
    const rise = (dust ? 0.25 : 1.3) * dt;
    for (let i = 0; i < PARTICLE_MAX; i++) {
      if (d.life[i] <= 0) continue;
      any = true;
      d.life[i] -= dt;
      if (d.life[i] <= 0) {
        d.alpha[i] = 0;
        d.size[i] = 0;
        continue;
      }
      const t = clamp(d.life[i] / d.maxLife[i], 0, 1);
      const age = 1 - t;
      const i3 = i * 3;
      d.vel[i3 + 1] += rise;
      d.vel[i3] *= drag;
      d.vel[i3 + 2] *= drag;
      d.pos[i3] += d.vel[i3] * dt;
      d.pos[i3 + 1] += d.vel[i3 + 1] * dt;
      d.pos[i3 + 2] += d.vel[i3 + 2] * dt;
      d.size[i] = d.baseSize[i] * (1 + age * 1.8);
      d.alpha[i] = Math.pow(t, 1.3) * (dust ? 0.38 : 0.42);
    }
    if (any) {
      posAttr.needsUpdate = true;
      sizeAttr.needsUpdate = true;
      alphaAttr.needsUpdate = true;
    }
  }

  private rand(): number {
    this.randState = (Math.imul(this.randState, 1664525) + 1013904223) >>> 0;
    return this.randState / 4294967296;
  }

  dispose(): void {
    this.scene.remove(this.group);
    this.scene.remove(this.skidMesh);
    this.scene.remove(this.smokePoints);
    this.scene.remove(this.dustPoints);
    this.group.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry.dispose();
        const mat = obj.material;
        if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
        else mat.dispose();
      }
    });
    this.skidGeo.dispose();
    (this.skidMesh.material as THREE.Material).dispose();
    this.smokePoints.geometry.dispose();
    (this.smokePoints.material as THREE.Material).dispose();
    this.dustPoints.geometry.dispose();
    (this.dustPoints.material as THREE.Material).dispose();
  }
}
