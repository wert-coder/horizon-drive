import * as THREE from 'three';
import type {
  BiomeId,
  CarControls,
  CarTelemetry,
  Collider,
  ColliderKind,
  ColliderTag,
  ColliderWorld,
  ImpactEvent,
  ImpactKind,
  RoadQuery,
  StuntCallout,
  SurfaceType,
  WorldSampler,
  ZoneDamage,
} from '../core/types';
import { instantiateCarModel, loadCarModel, STEER_WHEEL_RATIO } from './car-model';
import type { CarModel, CarModelInfo } from './car-model';
import {
  clampVehicleId,
  DEFAULT_VEHICLE_ID,
  specOf,
  type VehicleId,
  type VehicleSpec,
} from '../shared/vehicle-specs';
import {
  computeImpactDamage,
  damageFraction,
  directionFromLocalContact,
  stageEffects,
  stageFor,
  type DamageColliderKind,
  type ImpactDirection,
} from '../shared/damage-rules';
import {
  colliderBounds,
  colliderCircleContact,
  colliderPointDistance,
  colliderVerticalSpan,
  PLAYER_BODY_BOTTOM_EXTENT,
  PLAYER_BODY_TOP_EXTENT,
  RAIL_CONTACT_SKIN,
  sweepCircleCollider,
  verticalSpansOverlap,
  type Bounds2D,
  type CircleContact,
  type SweepHit,
} from '../shared/collision';
import {
  JUMP_MIN_AIR_TIME,
  LANDING_CHIP_FLOOR_HP_FRAC,
  LANDING_STATE_HOLD,
  LANDING_VY_DAMPING,
  LAND_GAP,
  LAUNCH_GAP,
  LAUNCH_GAP_HARD,
  LAUNCH_HOLD,
  landingChipDamage,
  landingCompression,
  landingScrub,
  type AirState,
} from '../shared/road-character';

/* ------------------------------------------------------------------ */
/* Tuning                                                              */
/* ------------------------------------------------------------------ */

const FIXED_STEP = 1 / 120;
/** Fixed physics steps processed per rendered frame (dt is clamped to 0.05 s,
 *  so 12 leaves headroom; leftover time is carried, never zeroed). */
const MAX_SUBSTEPS = 12;

/* Collision motion (schema v2 solver).
 * Within a fixed step the body advances in adaptive collision substeps of at
 * most COLLISION_SUBSTEP metres, each swept analytically against collider
 * footprints. COLLISION_SUBSTEP_CAP is only a runaway guard for absurd
 * speeds; any leftover time is covered so simulation time is never dropped. */
const COLLISION_SUBSTEP = 0.25;
const COLLISION_SUBSTEP_CAP = 48;
const SWEEP_SLIDE_ITERS = 8;
const COLLISION_PASSES = 12;
const CONTACT_SKIN = 0.002;

const GRAVITY = 9.81;
const MIN_CLEARANCE = 0.32;
/** Static suspension sag at rest (m). Kept in sync with K below. */
const STATIC_SAG = GRAVITY / 75;
const SPRING_K = 75;
const SPRING_DAMP = 15.5;
/** Suspension feed-forward lag (s) when the road falls away under the car. */
const GROUND_FF_FALL_LAG = 0.022;
const MAX_REVERSE_SPEED = 12;

/* Fallback body is authored around the GT coupe's proportions and scaled per
 * vehicle spec so every roster entry reads distinctly before/without GLBs. */
const FALLBACK_RADIUS = 0.34;

const SURFACE_GRIP: Record<SurfaceType, number> = {
  asphalt: 1,
  dirt: 0.85,
  grass: 0.77,
  sand: 0.65,
};

/* ------------------------------------------------------------------ */
/* Road-tyre handling model                                            */
/* ------------------------------------------------------------------ */
/* Chassis / load transfer. Axle loads are fractions of total weight. */
const CG_HEIGHT_RATIO = 0.85;
const MAX_LOAD_TRANSFER = 0.28;
const LOAD_TRANSFER_RATE = 14;
/* Static front weight fraction inferred from steering lock (tighter lock =
 * more front-biased car). */
const STATIC_WEIGHT_REF = 0.56;
const STATIC_WEIGHT_STEER_GAIN = 0.4;
const STATIC_WEIGHT_MIN = 0.5;
const STATIC_WEIGHT_MAX = 0.62;
/* Chassis balance inferred from power-to-traction ratio: cars with more
 * engine than grip get a lighter rear (POWER_OVERSTEER). */
const BALANCE_REF = 1.38;
const BALANCE_GAIN = 0.6;
const BALANCE_CLAMP = 0.07;
const GRIP_BALANCE_GAIN = 0.5;
const PEAK_BALANCE_F = 0.12;
const PEAK_BALANCE_R = 0.09;
/* Per-axle tyre curve: wider controllable slip plateau so drifting breaks away
 * progressively and holds clean countersteer angles. */
const TIRE_PEAK_SLIP_F = 0.082;
const TIRE_PEAK_SLIP_R = 0.066;
const TIRE_PLATEAU = 0.8;
const TIRE_FALLOFF = 0.22;
/* Yaw inertia scales with wheelbase^2 and inversely with yawResponse. */
const YAW_INERTIA_FACTOR = 0.19;
const YAW_INERTIA_REF_RESPONSE = 24;
/* Drivetrain / brakes. Balanced front bias enables crisp trail-braking turn-in. */
const DRIVE_FRONT_BASE = 1.0;
const DRIVE_FRONT_GAIN = 0.14;
const DRIVE_FRONT_MAX = 0.42;
const BRAKE_BIAS_FRONT = 0.68;
const BRAKE_ABS = 0.96;
/* Handbrake: crisp hairpin initiation with controllable rear swing. */
const HANDBRAKE_FORCE_LIMIT = 0.85;
const HANDBRAKE_FORCE_BLEND = 1.2;
const HANDBRAKE_RELEASE_MULT = 2.4;
const HANDBRAKE_DRIVE_CUT = 1.0;
const HANDBRAKE_YAW_ASSIST = 0.18;
/* Stability control: lets fun drifts breathe before gently catching snap spins. */
const ESC_SLIP_START = 0.09;
const ESC_SLIP_RANGE = 0.14;
const ESC_SPEED_START = 18;
const ESC_SPEED_RANGE = 28;
const ESC_SPEED_AUTH = 1.0;
const ESC_YAW_RATE = 18;
const ESC_HANDBRAKE_RELIEF = 1.0;
/* Steering at speed + low-speed tyre behaviour. */
const STEER_SPEED_LOCK = 0.5;
const LOW_SPEED_REF = 2.0;
const TIRE_MIN_SPEED = 1.2;
const YAW_DAMP_LOW_SPEED = 6;
/* Telemetry smoothing. */
const SLIP_NORM = 0.62;
const SLIP_SMOOTH_RATE = 14;
const ACCEL_SMOOTH_RATE = 12;
/* Body suspension (spring-damper) driven by smoothed accel + downforce. */
const SUSP_PITCH_W = 9.5;
const SUSP_PITCH_Z = 0.65;
const SUSP_PITCH_GAIN = 0.0038;
const SUSP_PITCH_MIN = -0.042;
const SUSP_PITCH_MAX = 0.062;
const SUSP_ROLL_W = 10.5;
const SUSP_ROLL_Z = 0.6;
const SUSP_ROLL_GAIN = 0.0034;
const SUSP_ROLL_MAX = 0.085;
const SUSP_HEAVE_W = 13;
const SUSP_HEAVE_Z = 0.55;
const SUSP_HEAVE_GAIN = 0.06;

/* Solo balance: the shared impact formula is tuned for multiplayer balance
 * (and stays untouched for server-authoritative races). Solo drives scale the
 * computed impact loss down so a full-health car survives about four hard
 * 100 km/h hits instead of two, and solo has no passive leak/wear death
 * spiral (see the force loop below). */
const SOLO_IMPACT_SCALE = 0.55;

/* Crash response: fully inelastic normal kill + impact-proportional loss.
 * HP loss now comes from shared/damage-rules.ts; these constants shape the
 * physical momentum response and post-impact hold only. */
interface CrashResponse {
  loss: number;
  refSpeed: number;
}
const CRASH_RESPONSE: Record<ImpactKind, CrashResponse> = {
  building: { loss: 0.95, refSpeed: 24 },
  rock: { loss: 0.88, refSpeed: 24 },
  tree: { loss: 0.68, refSpeed: 26 },
  pole: { loss: 0.5, refSpeed: 24 },
  traffic: { loss: 0.55, refSpeed: 22 },
  boundary: { loss: 0.7, refSpeed: 26 },
};
const WRECK_BRAKE = 10.5;
/** Upper bound for the fatal slow-motion brake assist (multiplier on WRECK_BRAKE). */
const WRECK_BRAKE_MAX_SCALE = 12;
const CRASH_TANGENT_KEEP = 0.72;
/** Thin rails keep more tangential speed and a gentler normal loss. */
const RAIL_RESPONSE: CrashResponse = { loss: 0.42, refSpeed: 26 };
const CRASH_COOLDOWN = 0.25;
const CRASH_MAX_YAW_KICK = 0.14;
const CRASH_MAX_DAMAGE_LOSS = 0.25;
/* After a solid hit the car is planted for a beat before the player can drive
 * off again. Static obstacles keep a real pause; traffic hits use a much
 * shorter, direction-aware hold because momentum carries the car through. */
const CRASH_HOLD_MIN = 0.42;
const CRASH_HOLD_MAX = 0.72;
const CRASH_HOLD_IMPACT_FLOOR = 1.6;
const TRAFFIC_HOLD_SIDE = 0.1;
const TRAFFIC_HOLD_REAR = 0.1;
const TRAFFIC_HOLD_FRONT_MIN = 0.16;
const TRAFFIC_HOLD_FRONT_MAX = 0.44;
const TRAFFIC_HOLD_HEADON_MIN = 0.2;
const TRAFFIC_HOLD_HEADON_MAX = 0.62;

/* Traffic contacts exchange momentum instead of handbrake-stopping the car.
 * Side swipes shove sideways and keep the forward roll; being rear-ended
 * shoves forward; running into the back of a car leaves us travelling at (at
 * least) its speed with a small rebound. */
const TRAFFIC_SIDE_RESTITUTION = 0.18;
const TRAFFIC_SIDE_EXTRA = 0.5;
const TRAFFIC_SIDE_EXTRA_MAX = 4;
const TRAFFIC_SIDE_KEEP = 0.94;
const TRAFFIC_REAR_SHOVE = 0.65;
const TRAFFIC_REAR_SHOVE_MAX = 10;
const TRAFFIC_FRONT_RESTITUTION = 0.14;
const TRAFFIC_FRONT_KEEP = 0.92;
const TRAFFIC_HEADON_RESTITUTION = 0.1;
const TRAFFIC_HEADON_BACK_MAX = 7;
const TRAFFIC_HEADON_KEEP = 0.62;
const TRAFFIC_YAW_MAX = 1.35;
const TRAFFIC_YAW_DECAY = 2.6;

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
const finite = (v: number, fallback = 0): number =>
  Number.isFinite(v) ? v : fallback;
const wrapAngle = (a: number): number => {
  if (a > Math.PI) return a - Math.PI * 2;
  if (a < -Math.PI) return a + Math.PI * 2;
  return a;
};

/** Normalised per-axle tyre force factor: peak at `peak` slip angle, then a
 *  gentle plateau with Gaussian falloff past the limit. Odd in `alpha`. */
function tireCurve(alpha: number, peak: number): number {
  const x = alpha / peak;
  const a = Math.abs(x);
  if (a > 8) return x > 0 ? TIRE_PLATEAU : -TIRE_PLATEAU;
  let f: number;
  if (a <= 1) {
    f = Math.sin((a * Math.PI) / 2);
  } else {
    const e = a - 1;
    f = TIRE_PLATEAU + (1 - TIRE_PLATEAU) * Math.exp(-TIRE_FALLOFF * e * e);
  }
  return x >= 0 ? f : -f;
}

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

function makeParticleMaterial(color: number, additive = false): THREE.ShaderMaterial {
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
    blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
  });
}

function disposeMaterial(mat: THREE.Material | THREE.Material[]): void {
  if (Array.isArray(mat)) {
    for (let i = 0; i < mat.length; i++) {
      if (mat[i].userData?.hdCarShared !== true) mat[i].dispose();
    }
  } else if (mat.userData?.hdCarShared !== true) {
    mat.dispose();
  }
}

/** Free per-instance GLB materials only; template geometry is shared. */
function disposeModelInstanceMaterials(model: CarModel): void {
  model.root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    disposeMaterial(mesh.material);
  });
}

function mapDamageKind(tag: string | undefined, kind: ImpactKind): DamageColliderKind {
  switch (tag) {
    case 'traffic':
    case 'tree':
    case 'rock':
    case 'building':
    case 'pole':
    case 'guardrail':
    case 'rail':
    case 'wall':
    case 'bench':
    case 'bale':
    case 'animal':
    case 'boundary':
      return tag;
    default:
      break;
  }
  return kind === 'traffic' || kind === 'tree' || kind === 'rock' || kind === 'building' || kind === 'pole' || kind === 'boundary'
    ? kind
    : 'wall';
}

/* ------------------------------------------------------------------ */
/* Car                                                                 */
/* ------------------------------------------------------------------ */

export class Car {
  readonly group = new THREE.Group();
  readonly telemetry: CarTelemetry;

  /** Fired once per impact (0..1 intensity, collider kind). */
  onCrash: ((intensity: number, kind: ImpactKind) => void) | null = null;
  /** Structured impact for HUD/audio/QA. */
  onImpact: ((event: ImpactEvent) => void) | null = null;
  /** Fired once when HP reaches 0 (cause = damage kind). */
  onWreck: ((cause: string) => void) | null = null;
  /**
   * Fired once per unsuppressed landing with the signed touchdown vy (m/s)
   * plus the completed flight's air time (s) and horizontal distance (m).
   */
  onLanding: ((landingVy: number, airTime: number, airDistance: number) => void) | null = null;

  private readonly scene: THREE.Scene;
  private readonly world: WorldSampler;
  private readonly roads: RoadQuery;
  private readonly colliders: ColliderWorld;

  private spec: VehicleSpec = specOf(DEFAULT_VEHICLE_ID);
  private hp = this.spec.maxHp;
  private wrecked = false;
  private wreckCause: string | null = null;
  /** Fatal slow-motion only: shortens the wrecked car's slide before Game Over. */
  private wreckBrakeScale = 1;
  private invulnUntil = -1;
  /** W22: server-authoritative HP (multiplayer) — local crash/leak damage never mutates HP. */
  private serverDamage = false;
  private leakRateNow = 0;
  private damageSide = 1;
  private driverView = false;
  private interiorShown = false;
  private paintColor = this.spec.defaultPaint;
  private modelToken = 0;
  private attachedUrl: string | null = null;
  private attachedWheels: THREE.Group[] = [];

  private readonly pos = new THREE.Vector3();
  private readonly vel = new THREE.Vector3();
  private vy = 0;
  private yaw = 0;
  private yawRate = 0;
  private steerAngle = 0;
  private accumulator = 0;
  private time = 0;
  /* Fixed-step render interpolation: physics runs at 120 Hz, so without this
   * the car advances in 8.33 ms quanta. On 50 / 144 Hz displays that shows up
   * as frame-to-frame judder ("shake") even when the simulation is smooth. */
  private readonly prevPos = new THREE.Vector3();
  private prevYaw = 0;
  private readonly renderPos = new THREE.Vector3();
  private renderYaw = 0;
  private lastAlpha = 0;
  private lastLerpX = 0;

  private boost = 1;
  private boosting = false;
  private gear = 1;
  private shiftTimer = 0;
  private rpm = 0.12;
  private speed = 0;
  private slip = 0;
  private drifting = false;
  private airborne = false;
  private airState: AirState = 'grounded';
  private launchHoldTimer = 0;
  private landingHoldTimer = 0;
  private prevGround = 0;
  private groundVyFF = 0;
  private groundInit = false;
  private surface: SurfaceType = 'asphalt';
  private groundY = 0;
  private damage = 0;
  private night = 0;
  private accelLong = 0;
  private accelLat = 0;
  /* Road-tyre model state (all zeroed on reset/vehicle change). */
  private loadTransfer = 0;
  private handbrakeBlend = 0;
  private latFyF = 0;
  private latFyR = 0;
  private alphaF = 0;
  private alphaR = 0;
  private axleCapF = 1;
  private axleCapR = 1;
  private axleUseF = 0;
  private axleUseR = 0;
  private axleEllF = 1;
  private axleEllR = 1;
  private frontWeight = STATIC_WEIGHT_REF;
  private downforceNow = 0;
  private yawAccel = 0;
  private escAuthority = 0;
  private suspPitch = 0;
  private suspPitchVel = 0;
  private suspRoll = 0;
  private suspRollVel = 0;
  private suspHeave = 0;
  private suspHeaveVel = 0;
  private accelLongSm = 0;
  private accelLatSm = 0;
  private lastBrakeLevel = -1;
  private lastReverse = false;
  private lastBoostGlow = false;
  private lastDamageVisual = -1;

  /* Overhaul state: ballistic airtime, stunt tricks, turbo, brake heat & diagnostics */
  private airTime = 0;
  private airDistance = 0;
  private airPeakHeight = 0;
  private airPitch = 0;
  private airPitchVel = 0;
  private airRoll = 0;
  private airRollVel = 0;
  private airCumPitch = 0;
  private airCumRoll = 0;
  private airCumYaw = 0;
  private lastAirTime = 0;
  private lastAirDistance = 0;
  private lastLandingVy = 0;
  private lastLandingScrub = 0;
  private activeTricks: string[] = [];
  private stuntScore = 0;
  private stuntCombo = 1;
  private stuntComboTimer = 0;
  private lastStunt: StuntCallout | null = null;
  private stuntEventId = 0;
  private bestJumpM = 0;
  private lastOnRamp = false;
  private turboPsi = 0;
  private brakeTemp = 0;
  private absActive = false;
  private tcsActive = false;
  private escActive = false;
  private biomeNow: BiomeId = 'valley';
  private readonly zoneDamage: ZoneDamage = { front: 0, rear: 0, left: 0, right: 0, engine: 0 };
  private driftAngleDeg = 0;
  private gLatNow = 0;
  private gLongNow = 0;
  private lastThrottleInput = 0;
  private lastBrakeInput = 0;
  private prevSpeedForLaunch = 0;

  private readonly wheelGroundY = [0, 0, 0, 0];
  private readonly wheelWorld = [
    new THREE.Vector3(),
    new THREE.Vector3(),
    new THREE.Vector3(),
    new THREE.Vector3(),
  ];
  private readonly colliderScratch: Collider[] = [];
  private crashCooldowns = new WeakMap<Collider, number>();
  private crashIdCooldowns = new Map<string, number>();
  private lastBoundaryCrash = -10;
  /** Swept broadphase scratch + analytic sweep / contact scratch. */
  private readonly sweepScratch: Collider[] = [];
  private readonly sweepHit: SweepHit = { t: 0, nx: 0, nz: 0, cx: 0, cz: 0 };
  private readonly contactScratch: CircleContact = { nx: 0, nz: 0, penetration: 0, cx: 0, cz: 0 };
  private readonly boundsScratch: Bounds2D = { minX: 0, minZ: 0, maxX: 0, maxZ: 0 };
  /* Deepest-contact scratch shared by resolveCollisions / sweepStep. */
  private deepestPen = 0;
  private deepestNx = 0;
  private deepestNz = 0;
  private deepestCx = 0;
  private deepestCz = 0;
  /* QA-readable solver stats (last fixed step / frame). */
  private statSubsteps = 0;
  private statFixedSteps = 0;
  private statPasses = 0;
  private statResidual = 0;
  private statExhausted = false;
  private statSweeps = 0;
  private statSweepHits = 0;
  private accumulatorExhausted = false;
  /** Seconds left in the post-impact hold (controls locked, momentum kept). */
  private crashHold = 0;
  /** Extra yaw rate from an off-centre impact, decayed independently of grip. */
  private impactYawRate = 0;

  /* visuals */
  private readonly bodyPivot = new THREE.Group();
  private readonly wheelPivots: THREE.Group[] = [];
  private readonly wheelSpins: THREE.Group[] = [];
  private readonly fallbackBody = new THREE.Group();
  private readonly fallbackWheels: THREE.Group[] = [];
  private readonly fallbackCockpit = new THREE.Group();
  private readonly fallbackSteerWheel = new THREE.Group();
  private brakeMat!: THREE.MeshStandardMaterial;
  private reverseMat!: THREE.MeshStandardMaterial;
  private headMat!: THREE.MeshStandardMaterial;
  private paintMat!: THREE.MeshPhysicalMaterial;
  private readonly fallbackPaintBase = new THREE.Color(specOf(DEFAULT_VEHICLE_ID).defaultPaint);
  private model: CarModel | null = null;

  /** True once the active vehicle's GLB has attached (false = fallback). */
  get usesGlb(): boolean {
    return this.model !== null;
  }
  /** Optional GLB cockpit nodes (driver-eye camera integration). */
  get interior(): THREE.Object3D | null {
    return this.model?.interior ?? null;
  }
  get steerWheel(): THREE.Object3D | null {
    return this.model?.steerWheel ?? null;
  }
  get driverEye(): THREE.Object3D | null {
    return this.model?.driverEye ?? null;
  }
  get hasGlbInterior(): boolean {
    return !!this.model?.hasInterior;
  }
  /** Bounds / axle metrics of the attached GLB (null = procedural fallback). */
  get modelInfo(): CarModelInfo | null {
    return this.model?.info ?? null;
  }
  private disposed = false;
  private visualWheelRadius = specOf(DEFAULT_VEHICLE_ID).wheelRadius;
  private wheelSpin = 0;
  private rearSpin = 0;
  private bodyPitch = 0;
  private bodyRoll = 0;
  private bodyHeave = 0;
  private joltPitch = 0;
  private joltRoll = 0;
  private joltPitchVel = 0;
  private joltRollVel = 0;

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
  private skidMesh!: THREE.Mesh;

  /* particles */
  private smokePoints!: THREE.Points;
  private dustPoints!: THREE.Points;
  private sparkPoints!: THREE.Points;
  private debrisPoints!: THREE.Points;
  private firePoints!: THREE.Points;
  private smokePos!: THREE.BufferAttribute;
  private smokeSize!: THREE.BufferAttribute;
  private smokeAlpha!: THREE.BufferAttribute;
  private dustPos!: THREE.BufferAttribute;
  private dustSize!: THREE.BufferAttribute;
  private dustAlpha!: THREE.BufferAttribute;
  private sparkPos!: THREE.BufferAttribute;
  private sparkSize!: THREE.BufferAttribute;
  private sparkAlpha!: THREE.BufferAttribute;
  private debrisPos!: THREE.BufferAttribute;
  private debrisSize!: THREE.BufferAttribute;
  private debrisAlpha!: THREE.BufferAttribute;
  private firePos!: THREE.BufferAttribute;
  private fireSize!: THREE.BufferAttribute;
  private fireAlpha!: THREE.BufferAttribute;
  private readonly smokeData = this.makeParticleData();
  private readonly dustData = this.makeParticleData();
  private readonly sparkData = this.makeParticleData();
  private readonly debrisData = this.makeParticleData();
  private readonly fireData = this.makeParticleData();
  private smokeCursor = 0;
  private dustCursor = 0;
  private sparkCursor = 0;
  private debrisCursor = 0;
  private fireCursor = 0;
  private smokeAccum = 0;
  private dustAccum = 0;
  private smokeIdleAccum = 0;
  private fireAccum = 0;
  private sparkWearAccum = 0;
  private lastLampLevel = -1;
  private randState = 0x2f6e2b1;
  private probeActive = false;
  private probeHpLoss = 0;
  private probeDirection: ImpactDirection = 'front';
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
      damage: 0,
      // Must be a distinct vector: syncTelemetry writes the interpolated
      // render position here, and physics keeps integrating `this.pos`.
      position: new THREE.Vector3(),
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
      airState: 'grounded',
      airTime: 0,
      airDistance: 0,
      airPeakHeight: 0,
      lastAirTime: 0,
      lastAirDistance: 0,
      lastLandingVy: 0,
      lastLandingScrub: 0,
      vehicleId: this.spec.id,
      hp: this.hp,
      maxHp: this.spec.maxHp,
      damageStage: 'healthy',
      wrecked: false,
      leakRate: 0,
      speedCapKph: this.spec.topSpeedKph,
      steerAngle: 0,
      invulnSeconds: 0,
    };

    this.buildVisuals();
    this.applySpecVisuals();
    this.buildEffects();
    scene.add(this.group);

    this.reset(new THREE.Vector3(0, world.heightAt(0, 0), 0), 0);
    void this.loadModel(this.spec.modelUrl);
  }

  /* ---------------------------------------------------------------- */
  /* Model loading                                                    */
  /* ---------------------------------------------------------------- */

  private async loadModel(url: string): Promise<void> {
    const token = ++this.modelToken;
    try {
      const model = await loadCarModel(url);
      if (this.disposed || token !== this.modelToken) {
        model.dispose();
        return;
      }
      this.detachModel();
      this.attachModel(model, url);
    } catch {
      /* Keep the procedural fallback; never throw or log. */
    }
  }

  /**
   * Attach a pre-warmed model instance synchronously (garage live swaps).
   * Returns false when the URL-keyed cache is not ready yet.
   */
  private attachCachedModel(url: string): boolean {
    const ready = instantiateCarModel(url);
    if (!ready) return false;
    this.modelToken++;
    this.attachModel(ready, url);
    return true;
  }

  private detachModel(): void {
    const model = this.model;
    if (!model) return;
    this.bodyPivot.remove(model.body);
    for (let i = 0; i < this.attachedWheels.length; i++) {
      const w = this.attachedWheels[i];
      if (w.parent) w.parent.remove(w);
    }
    this.attachedWheels.length = 0;
    model.dispose();
    this.model = null;
    this.attachedUrl = null;
    this.syncCockpitVisibility();
  }

  /**
   * Single source of truth for which body/cockpit meshes are drawn: the GLB
   * exterior in normal views, the procedural fallback when no GLB is loaded,
   * the GLB cockpit in driver view, or the procedural fallback cockpit when
   * no GLB interior is available.
   */
  private syncCockpitVisibility(): void {
    const glbCockpit = this.model !== null && this.model.hasInterior;
    this.fallbackCockpit.visible = this.driverView && !glbCockpit;
    const exteriorFallback = this.model === null && !this.driverView;
    this.fallbackBody.visible = exteriorFallback;
    for (let i = 0; i < this.fallbackWheels.length; i++) {
      this.fallbackWheels[i].visible = exteriorFallback;
    }
    if (this.model) {
      // Never let a GLB shell without an interior block the fallback cockpit.
      const showShell = !(this.driverView && !this.model.hasInterior);
      this.model.body.visible = showShell;
      for (let i = 0; i < this.attachedWheels.length; i++) {
        this.attachedWheels[i].visible = showShell;
      }
    }
  }

  private attachModel(model: CarModel, url: string): void {
    this.model = model;
    this.attachedUrl = url;

    model.root.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(model.body);

    const bodyOffsetY = -(this.spec.rideHeight - STATIC_SAG);
    model.body.position.set(0, bodyOffsetY, 0);
    this.bodyPivot.add(model.body);

    const centre = new THREE.Vector3();
    for (let i = 0; i < 4; i++) {
      const wheel = model.wheels[i];
      if (!wheel) continue;
      centre.copy(wheel.position);
      if (centre.y > 0.1) this.visualWheelRadius = centre.y;
      wheel.position.set(0, 0, 0);
      this.wheelSpins[i].add(wheel);
      this.attachedWheels.push(wheel);
      this.wheelPivots[i].position.x = centre.x;
      this.wheelPivots[i].position.z = centre.z;
    }

    // Mark GLB meshes so dispose() never frees shared template geometry.
    model.body.traverse((obj) => {
      obj.userData.hdShared = true;
    });
    for (let i = 0; i < model.wheels.length; i++) {
      model.wheels[i].traverse((obj) => {
        obj.userData.hdShared = true;
      });
    }

    this.syncCockpitVisibility();

    // Reposition lamps from the real body bounds.
    const bodyTop = Number.isFinite(box.max.y) ? box.max.y : 1.2;
    const headZ = Number.isFinite(box.max.z) ? box.max.z - 0.12 : 2.1;
    const headY = clamp(bodyTop * 0.55, 0.42, 0.78) + bodyOffsetY;
    const lampX = this.spec.track * 0.34;
    for (let i = 0; i < this.headlights.length; i++) {
      const light = this.headlights[i];
      const x = i === 0 ? -lampX : lampX;
      light.position.set(x, headY, headZ);
      light.target.position.set(x * 0.55, -0.75, headZ + 22);
    }

    model.setPaint(this.paintColor);
    model.setDamage(this.damage);
    model.setHeadlights(this.night);
    model.setBrakes(0);
    model.setReverse(this.gear === -1);
    model.setBoost(this.boosting);
    model.setDriverView(this.driverView);
    model.setSteerAngle(this.steerAngle);
    model.setInteriorVisible(this.interiorShown);
    this.lastDamageVisual = this.damage;
    this.lastBrakeLevel = 0;
    this.lastReverse = this.gear === -1;
    this.lastBoostGlow = this.boosting;

    this.updateVisuals(0, this.neutralControls);
  }

  /** Scale/position the procedural fallback for the active spec. */
  private applySpecVisuals(): void {
    this.layoutFallbackCockpit();
    const dims = this.spec.fallbackDims;
    this.fallbackBody.scale.set(dims[0] / 1.9, dims[1] / 1.28, dims[2] / 4.3);
    const wheelScale = this.spec.wheelRadius / FALLBACK_RADIUS;
    const modelActive = this.model !== null;
    for (let i = 0; i < 4; i++) {
      const fallbackWheel = this.fallbackWheels[i];
      if (fallbackWheel) fallbackWheel.scale.setScalar(wheelScale);
      if (!modelActive) {
        const side = i % 2 === 0 ? -1 : 1;
        const axle = i < 2 ? 1 : -1;
        this.wheelPivots[i].position.x = side * (this.spec.track / 2);
        this.wheelPivots[i].position.z = axle * (this.spec.wheelbase / 2);
        this.visualWheelRadius = this.spec.wheelRadius;
      }
    }
  }

  /* ---------------------------------------------------------------- */
  /* Visual construction (procedural fallback)                        */
  /* ---------------------------------------------------------------- */

  private buildVisuals(): void {
    this.paintMat = new THREE.MeshPhysicalMaterial({
      color: this.fallbackPaintBase,
      metalness: 0.7,
      roughness: 0.26,
      clearcoat: 1,
      clearcoatRoughness: 0.16,
    });
    const paint = this.paintMat;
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
    this.headMat = new THREE.MeshStandardMaterial({
      color: 0xfff6df,
      emissive: 0xfff1c8,
      emissiveIntensity: 1.2,
      roughness: 0.15,
    });
    const headMat = this.headMat;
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

    this.group.add(this.bodyPivot);
    this.bodyPivot.add(this.fallbackBody);

    const add = (
      geo: THREE.BufferGeometry,
      mat: THREE.Material,
      x: number,
      y: number,
      z: number,
    ): THREE.Mesh => {
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(x, y, z);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.fallbackBody.add(mesh);
      return mesh;
    };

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

    // Wheels: FL, FR, RL, RR. Shared pivots/spins for fallback + GLB.
    const wheelX = [-this.spec.track / 2, this.spec.track / 2, -this.spec.track / 2, this.spec.track / 2];
    const wheelZ = [this.spec.wheelbase / 2, this.spec.wheelbase / 2, -this.spec.wheelbase / 2, -this.spec.wheelbase / 2];
    for (let i = 0; i < 4; i++) {
      const pivot = new THREE.Group();
      pivot.position.set(wheelX[i], -0.15, wheelZ[i]);
      const spin = new THREE.Group();
      const fallbackWheel = this.buildWheel();
      spin.add(fallbackWheel);
      pivot.add(spin);
      this.group.add(pivot);
      this.wheelPivots.push(pivot);
      this.wheelSpins.push(spin);
      this.fallbackWheels.push(fallbackWheel);
    }

    // Headlight spotlights (modest in daylight, strong at night).
    for (const x of [-0.62, 0.62]) {
      const light = new THREE.SpotLight(0xfff1d6, 11, 70, 0.52, 0.55, 1.2);
      light.position.set(x, 0.1, 2.1);
      light.castShadow = false;
      const target = new THREE.Object3D();
      target.position.set(x * 0.6, -0.55, 24);
      this.bodyPivot.add(target);
      light.target = target;
      this.bodyPivot.add(light);
      this.headlights.push(light);
    }

    this.buildFallbackCockpit();
  }

  /** Procedural cockpit used in driver view when no GLB interior is loaded. */
  private buildFallbackCockpit(): void {
    const root = this.fallbackCockpit;
    root.name = 'fallback-cockpit';
    const dashMat = new THREE.MeshStandardMaterial({
      color: 0x15171c,
      roughness: 0.86,
      metalness: 0.05,
    });
    const trimMat = new THREE.MeshStandardMaterial({
      color: 0x2a2e36,
      roughness: 0.7,
      metalness: 0.15,
    });
    const glowMat = new THREE.MeshStandardMaterial({
      color: 0x2a1408,
      emissive: 0xff8a3c,
      emissiveIntensity: 1.7,
      roughness: 0.5,
      side: THREE.DoubleSide,
    });
    const screenMat = new THREE.MeshStandardMaterial({
      color: 0x061418,
      emissive: 0x4dd8ff,
      emissiveIntensity: 0.75,
      roughness: 0.4,
      side: THREE.DoubleSide,
    });
    const part = (
      parent: THREE.Object3D,
      geo: THREE.BufferGeometry,
      mat: THREE.Material,
      x: number,
      y: number,
      z: number,
      rx = 0,
      ry = 0,
      rz = 0,
    ): THREE.Mesh => {
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(x, y, z);
      mesh.rotation.set(rx, ry, rz);
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      parent.add(mesh);
      return mesh;
    };

    /* Everything is laid out relative to the driver eye at (0, 0, 0):
       +Z forward (windscreen), +Y up, +X car left. */
    // Dashboard slab + padded top.
    part(root, new THREE.BoxGeometry(1.58, 0.34, 0.26), dashMat, 0, -0.43, 0.8);
    part(root, new THREE.BoxGeometry(1.62, 0.05, 0.3), trimMat, 0, -0.25, 0.77);
    // Centre console sloping toward the driver.
    part(root, new THREE.BoxGeometry(0.3, 0.32, 0.62), dashMat, 0, -0.56, 0.42);
    part(root, new THREE.BoxGeometry(0.26, 0.05, 0.3), trimMat, 0, -0.39, 0.45, 0.45);
    // Instrument binnacle: hooded face with two glowing dials + centre screen.
    part(root, new THREE.BoxGeometry(0.44, 0.055, 0.17), trimMat, 0, -0.19, 0.7, -0.18);
    part(root, new THREE.BoxGeometry(0.38, 0.13, 0.03), dashMat, 0, -0.265, 0.655, 0.14);
    const dialGeo = new THREE.RingGeometry(0.036, 0.048, 28);
    const hubGeo = new THREE.CircleGeometry(0.012, 16);
    for (const sx of [-1, 1]) {
      part(root, dialGeo, glowMat, sx * 0.1, -0.268, 0.6365, 0.14, Math.PI);
      part(root, hubGeo, glowMat, sx * 0.1, -0.268, 0.636, 0.14, Math.PI);
    }
    part(root, new THREE.BoxGeometry(0.075, 0.05, 0.012), screenMat, 0, -0.262, 0.632, 0.14);
    // Secondary centre touchscreen + vents on the dash face toward the driver.
    part(root, new THREE.BoxGeometry(0.19, 0.11, 0.03), trimMat, 0, -0.42, 0.665, -0.08);
    part(root, new THREE.BoxGeometry(0.165, 0.085, 0.012), screenMat, 0, -0.42, 0.646, -0.08);
    for (const sx of [-1, 1]) {
      part(root, new THREE.BoxGeometry(0.14, 0.03, 0.03), trimMat, sx * 0.42, -0.36, 0.665);
    }
    // A-pillars framing the windscreen. No header/headliner/mirror slab in
    // view: like the GLB cockpit, the top of the frame stays open to the sky.
    for (const sx of [-1, 1]) {
      part(root, new THREE.BoxGeometry(0.05, 0.74, 0.06), dashMat, sx * 0.64, 0.06, 0.66, -0.2, 0, sx * 0.34);
    }
    // Door cards / beltline at the screen edges.
    for (const sx of [-1, 1]) {
      part(root, new THREE.BoxGeometry(0.05, 0.42, 0.62), dashMat, sx * 0.78, -0.42, 0.42);
      part(root, new THREE.BoxGeometry(0.06, 0.05, 0.64), trimMat, sx * 0.78, -0.2, 0.42);
    }

    // Steering wheel pivot: tilted column; spins about local Z (negative =
    // left turn as seen by the driver, matching the GLB wheel convention).
    const wheel = this.fallbackSteerWheel;
    wheel.name = 'fallback-steer-wheel';
    root.add(wheel);
    part(wheel, new THREE.TorusGeometry(0.19, 0.021, 10, 32), dashMat, 0, 0, 0);
    part(wheel, new THREE.CylinderGeometry(0.056, 0.056, 0.05, 20), trimMat, 0, 0, -0.012, Math.PI / 2);
    part(wheel, new THREE.CylinderGeometry(0.02, 0.02, 0.03, 14), glowMat, 0, 0, 0.014, Math.PI / 2);
    for (const sx of [-1, 1]) {
      part(wheel, new THREE.BoxGeometry(0.16, 0.034, 0.018), trimMat, sx * 0.095, 0, -0.012, 0, 0, sx * -0.06);
    }
    part(wheel, new THREE.BoxGeometry(0.034, 0.15, 0.018), trimMat, 0, -0.09, -0.012);
    part(wheel, new THREE.BoxGeometry(0.034, 0.016, 0.024), trimMat, 0, 0.184, 0.01);
    part(wheel, new THREE.BoxGeometry(0.02, 0.014, 0.028), glowMat, 0, 0.184, 0.016);
    part(wheel, new THREE.CylinderGeometry(0.032, 0.04, 0.24, 14), dashMat, 0, 0, -0.14, Math.PI / 2);

    root.traverse((obj) => {
      obj.frustumCulled = false;
    });
    root.visible = false;
    this.bodyPivot.add(root);
  }

  /** Seat the fallback cockpit at the active spec's driver eye point. */
  private layoutFallbackCockpit(): void {
    const e = this.spec.driverEye;
    const bodyOffsetY = -(this.spec.rideHeight - STATIC_SAG);
    this.fallbackCockpit.position.set(e[0], e[1] + bodyOffsetY, e[2]);
    const w = clamp(finite(this.spec.fallbackDims[0], 1.9) / 1.9, 0.82, 1.12);
    this.fallbackCockpit.scale.setScalar(w);
    this.fallbackSteerWheel.position.set(0, -0.3, 0.5);
    this.fallbackSteerWheel.rotation.set(
      0.42,
      0,
      -clamp(finite(this.steerAngle), -1, 1) * STEER_WHEEL_RATIO,
    );
  }

  private buildWheel(): THREE.Group {
    const spin = new THREE.Group();
    const tireGeo = new THREE.CylinderGeometry(FALLBACK_RADIUS, FALLBACK_RADIUS, 0.26, 16);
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
  /* Public API                                                       */
  /* ---------------------------------------------------------------- */

  /* ---------------------------------------------------------------- */
  /* Vehicle roster, paint, health and cockpit accessors              */
  /* ---------------------------------------------------------------- */

  getVehicleId(): VehicleId {
    return this.spec.id;
  }

  getVehicleSpec(): VehicleSpec {
    return this.spec;
  }

  getPaintColor(): number {
    return this.paintColor;
  }

  setPaintColor(color: number): void {
    const c = Number.isFinite(color)
      ? Math.max(0, Math.min(0xffffff, Math.round(color)))
      : this.spec.defaultPaint;
    this.paintColor = c;
    this.fallbackPaintBase.set(c);
    this.applyDamageVisual(true);
  }

  /** Switch active vehicle spec (physics, caps, model, health) and restore HP. */
  setVehicle(id: VehicleId | string, paint?: number): void {
    const next = clampVehicleId(id, DEFAULT_VEHICLE_ID);
    const spec = specOf(next);
    this.spec = spec;
    this.hp = spec.maxHp;
    this.wrecked = false;
    this.wreckCause = null;
    this.invulnUntil = -1;
    this.leakRateNow = 0;
    this.damageSide = 1;
    this.damage = 0;
    this.boost = 1;
    this.boostLocked = false;
    this.boosting = false;
    this.gear = 1;
    this.shiftTimer = 0;
    this.rpm = 0.12;
    this.speed = 0;
    this.slip = 0;
    this.drifting = false;
    this.resetAirState();
    this.groundInit = false;
    this.yawRate = 0;
    this.loadTransfer = 0;
    this.handbrakeBlend = 0;
    this.latFyF = 0;
    this.latFyR = 0;
    this.alphaF = 0;
    this.alphaR = 0;
    this.axleCapF = 1;
    this.axleCapR = 1;
    this.axleUseF = 0;
    this.axleUseR = 0;
    this.axleEllF = 1;
    this.axleEllR = 1;
    this.frontWeight = STATIC_WEIGHT_REF;
    this.downforceNow = 0;
    this.yawAccel = 0;
    this.escAuthority = 0;
    this.suspPitch = 0;
    this.suspPitchVel = 0;
    this.suspRoll = 0;
    this.suspRollVel = 0;
    this.suspHeave = 0;
    this.suspHeaveVel = 0;
    this.accelLongSm = 0;
    this.accelLatSm = 0;
    this.paintColor =
      paint !== undefined && Number.isFinite(paint) && paint >= 0 && paint <= 0xffffff
        ? Math.round(paint)
        : spec.defaultPaint;
    this.fallbackPaintBase.set(this.paintColor);
    this.lastDamageVisual = -1;
    this.applySpecVisuals();
    this.restoreEffects();
    if (spec.modelUrl !== this.attachedUrl) {
      this.detachModel();
      this.applySpecVisuals();
      this.syncCockpitVisibility();
      if (!this.attachCachedModel(spec.modelUrl)) {
        void this.loadModel(spec.modelUrl);
      }
    } else if (this.model) {
      this.model.setPaint(this.paintColor);
      this.model.setDamage(this.damage);
    }
    this.syncTelemetry();
  }

  getHp(): number {
    return this.hp;
  }

  getMaxHp(): number {
    return this.spec.maxHp;
  }

  getDamageStage(): ReturnType<typeof stageFor> {
    return stageFor(this.hp, this.spec.maxHp);
  }

  getDamageFraction(): number {
    return damageFraction(this.hp, this.spec.maxHp);
  }

  getLeakRate(): number {
    return this.leakRateNow;
  }

  /** Current effective top-speed cap after damage stage (km/h). */
  getSpeedCapKph(): number {
    const fx = stageEffects(stageFor(this.hp, this.spec.maxHp));
    const zoneTop = 1 - 0.14 * clamp(this.zoneDamage.engine, 0, 1);
    const base = this.boosting ? this.spec.boostSpeedKph : this.spec.topSpeedKph;
    return Math.max(0, base * fx.topSpeed * zoneTop);
  }

  isWrecked(): boolean {
    return this.wrecked;
  }

  getWreckCause(): string | null {
    return this.wreckCause;
  }

  /**
   * Fatal slow-motion: scale the wrecked car's automatic braking so the
   * slowed world still rolls to a believable stop before Game Over opens.
   * 1 = normal single-player wreck braking; clamped to 1..12.
   */
  setWreckBrakeScale(scale: number): void {
    this.wreckBrakeScale = clamp(finite(scale, 1), 1, WRECK_BRAKE_MAX_SCALE);
  }

  /**
   * Begin the slow-motion wreck slide: size the brake assist from the
   * current planar speed so the car stops within `stopSimSeconds` of
   * slowed simulation time instead of sliding on through the cinematic.
   */
  beginFatalSlowmo(stopSimSeconds: number): void {
    if (!this.wrecked) return;
    const v = Math.hypot(this.vel.x, this.vel.z);
    const stop = Math.max(0.12, finite(stopSimSeconds, 0.6));
    this.wreckBrakeScale = clamp(v / (WRECK_BRAKE * stop), 1, WRECK_BRAKE_MAX_SCALE);
  }

  /**
   * Bring a wrecked car to rest at the slow-motion -> Game Over handoff so
   * the Game Over backdrop is still and run stats stay frozen.
   */
  stopWreckMotion(): void {
    if (!this.wrecked) return;
    this.vel.x = 0;
    this.vel.z = 0;
    this.yawRate = 0;
    this.impactYawRate = 0;
    this.crashHold = 0;
    this.drifting = false;
    this.latFyF = 0;
    this.latFyR = 0;
    this.alphaF = 0;
    this.alphaR = 0;
    this.prevPos.copy(this.pos);
    this.prevYaw = this.yaw;
    this.renderPos.copy(this.pos);
    this.renderYaw = this.yaw;
    this.syncTelemetry();
  }

  isInvulnerable(): boolean {
    return this.time < this.invulnUntil;
  }

  getInvulnSeconds(): number {
    return Math.max(0, this.invulnUntil - this.time);
  }

  /** Grant temporary damage invulnerability (multiplayer respawn grace). */
  setInvulnerable(seconds: number): void {
    const s = Math.max(0, finite(seconds, 0));
    this.invulnUntil = s > 0 ? this.time + s : -1;
    this.syncTelemetry();
  }

  /**
   * W22 multiplayer authority switch. When enabled, local impacts keep their
   * physical response and effects but never subtract HP, drain passive leak/
   * wear damage or wreck the car: HP/wreck state comes only from the server
   * via `applyServerHp` (solo runs and QA collision probes are unchanged).
   */
  setServerDamageAuthority(enabled: boolean): void {
    this.serverDamage = enabled === true;
  }

  /**
   * W22 multiplayer: apply authoritative server HP (snapshot/event). hp > 0
   * clears the wrecked state; hp <= 0 enters the wrecked state through the
   * normal wreck path (main ignores solo Game Over while in a MP world).
   * Allocation-free no-op when HP and wreck state already match.
   */
  applyServerHp(hp: number, cause = 'damage'): void {
    const v = clamp(finite(hp, 0), 0, this.spec.maxHp);
    if (v <= 0) {
      if (!this.wrecked || this.hp > 0) {
        this.hp = 0;
        this.wreck(cause);
      }
      return;
    }
    if (!this.wrecked && Math.abs(this.hp - v) <= 0.05) return;
    if (v > this.hp + 0.5) this.clearZoneDamage();
    this.hp = v;
    this.wrecked = false;
    this.wreckCause = null;
    this.leakRateNow = 0;
    this.applyDamageVisual(true);
    this.syncTelemetry();
  }

  /**
   * W22 multiplayer: sync remaining respawn invulnerability seconds from the
   * server-side timer (updates only when it drifts beyond 50 ms).
   */
  setServerInvuln(seconds: number): void {
    const s = Math.max(0, finite(seconds, 0));
    const cur = this.invulnUntil < 0 ? 0 : Math.max(0, this.invulnUntil - this.time);
    if (Math.abs(cur - s) <= 0.05) return;
    this.invulnUntil = s > 0 ? this.time + s : -1;
    this.syncTelemetry();
  }

  /** W22 multiplayer respawn: set boost reserve (0..1) and unlock when refilled. */
  setBoost(fraction: number): void {
    const v = clamp(finite(fraction, 0), 0, 1);
    this.boost = v;
    if (v > 0.2) this.boostLocked = false;
    else if (v <= 0.005) this.boostLocked = true;
    this.syncTelemetry();
  }

  /**
   * Reset to full health for a fresh run (new game / multiplayer restart).
   * Pass a pose to also reposition; R/reset() deliberately never does this.
   */
  restoreForNewRun(position?: THREE.Vector3, yaw?: number): void {
    this.hp = this.spec.maxHp;
    this.wrecked = false;
    this.wreckCause = null;
    this.wreckBrakeScale = 1;
    this.invulnUntil = -1;
    this.leakRateNow = 0;
    this.damageSide = 1;
    this.clearZoneDamage();
    this.boost = 1;
    this.boostLocked = false;
    this.lastDamageVisual = -1;
    this.applyDamageVisual(true);
    this.restoreEffects();
    if (position) this.reset(position, yaw ?? 0);
    else this.syncTelemetry();
  }

  /** Clear panel/engine zone damage (new run, repair, respawn). */
  private clearZoneDamage(): void {
    this.zoneDamage.front = 0;
    this.zoneDamage.rear = 0;
    this.zoneDamage.left = 0;
    this.zoneDamage.right = 0;
    this.zoneDamage.engine = 0;
  }

  /** Restore full health and clear the wrecked state without moving. */
  repairFull(): void {
    this.setHp(this.spec.maxHp);
  }

  /**
   * QA/debug: overwrite panel/engine zone damage (clamped 0..1) so tests can
   * verify zone physics without staging a sequence of real collisions.
   */
  debugSetZoneDamage(zones: {
    front?: number;
    rear?: number;
    left?: number;
    right?: number;
    engine?: number;
  }): void {
    const z = this.zoneDamage;
    if (zones.front !== undefined) z.front = clamp(finite(zones.front, 0), 0, 1);
    if (zones.rear !== undefined) z.rear = clamp(finite(zones.rear, 0), 0, 1);
    if (zones.left !== undefined) z.left = clamp(finite(zones.left, 0), 0, 1);
    if (zones.right !== undefined) z.right = clamp(finite(zones.right, 0), 0, 1);
    if (zones.engine !== undefined) z.engine = clamp(finite(zones.engine, 0), 0, 1);
    this.syncTelemetry();
  }

  /** Direct HP set for save restore / respawn (clamped 0..maxHp). */
  setHp(hp: number): void {
    const v = clamp(finite(hp, 0), 0, this.spec.maxHp);
    this.hp = v;
    if (v <= 0) {
      this.wreck(this.wreckCause ?? 'damage');
      return;
    }
    this.wrecked = false;
    this.wreckCause = null;
    this.wreckBrakeScale = 1;
    this.leakRateNow = 0;
    this.clearZoneDamage();
    this.applyDamageVisual(true);
    this.syncTelemetry();
  }

  /**
   * Driver-eye POV: reveal the cockpit (GLB interior or fallback), hide the
   * glass canopy and exterior fallback shell. Cheap no-op when unchanged.
   */
  setDriverView(enabled: boolean): void {
    const on = enabled === true;
    if (this.driverView === on) return;
    this.driverView = on;
    this.model?.setDriverView(on);
    this.syncCockpitVisibility();
  }

  isDriverView(): boolean {
    return this.driverView;
  }

  setInteriorVisible(visible: boolean): void {
    this.interiorShown = visible;
    this.model?.setInteriorVisible(visible);
  }

  /** Road-wheel steer angle (rad, + = left); drives camera look + cockpit wheel. */
  setSteerAngle(rad: number): void {
    this.model?.setSteerAngle(rad);
    this.fallbackSteerWheel.rotation.z =
      -clamp(finite(rad), -1, 1) * STEER_WHEEL_RATIO;
  }

  /** Body attitude incl. crash jolt (rad): + pitch = nose down. */
  getBodyPitch(): number {
    return this.bodyPitch + this.joltPitch;
  }

  /** Body roll incl. crash jolt (rad): + rolls the car's left side up. */
  getBodyRoll(): number {
    return this.bodyRoll + this.joltRoll;
  }

  /**
   * World-space driver eye: the GLB DriverEye anchor when the model is
   * attached, otherwise the spec eye point riding the body pivot (heave,
   * pitch, roll). Returns false only if the result is non-finite.
   */
  getDriverEyeWorld(out: THREE.Vector3): boolean {
    const eye = this.model?.driverEye;
    if (eye) {
      eye.updateWorldMatrix(true, false);
      eye.getWorldPosition(out);
    } else {
      this.fallbackCockpit.updateWorldMatrix(true, false);
      this.fallbackCockpit.getWorldPosition(out);
    }
    return Number.isFinite(out.x + out.y + out.z);
  }

  /** QA/debug: cockpit visibility + steering wheel state. */
  getCockpitState(): {
    driverView: boolean;
    source: 'glb' | 'fallback' | 'none';
    interiorVisible: boolean;
    fallbackCockpitVisible: boolean;
    glassVisible: boolean;
    steerWheelRotation: number;
    steerAngle: number;
    steersWheel: boolean;
  } {
    const model = this.model;
    const glbCockpit = model !== null && model.hasInterior;
    const source: 'glb' | 'fallback' | 'none' = !this.driverView
      ? 'none'
      : glbCockpit
        ? 'glb'
        : 'fallback';
    const steerWheelRotation = glbCockpit
      ? model.getSteerAngle()
      : this.fallbackSteerWheel.rotation.z;
    return {
      driverView: this.driverView,
      source,
      interiorVisible: glbCockpit ? model.isInteriorVisible() : this.fallbackCockpit.visible,
      fallbackCockpitVisible: this.fallbackCockpit.visible,
      glassVisible: model ? model.isGlassVisible() : false,
      steerWheelRotation: +steerWheelRotation.toFixed(4),
      steerAngle: +this.steerAngle.toFixed(4),
      steersWheel: this.driverView,
    };
  }

  /** 0 = full daylight, 1 = night. Keeps headlight beams subtle in daylight. */
  setNight(night: number): void {
    const n = clamp(finite(night, 0), 0, 1);
    this.night = n;
    this.applyLamps(n, true);
  }

  /** Apply a headlight output level (0..1); damaged lamps flicker. */
  private applyLamps(level: number, force = false): void {
    const n = clamp(finite(level, 0), 0, 1);
    if (!force && Math.abs(n - this.lastLampLevel) < 0.02) return;
    this.lastLampLevel = n;
    const intensity = 2 + 46 * n;
    for (let i = 0; i < this.headlights.length; i++) {
      this.headlights[i].intensity = intensity;
    }
    this.headMat.emissiveIntensity = 1.0 + 2.8 * n;
    this.model?.setHeadlights(n);
  }

  /** Current steering angle (rad); positive = right. For camera/audio. */
  getSteerAngle(): number {
    return this.steerAngle;
  }

  /** Current yaw rate (rad/s); positive = right. For camera/audio. */
  getYawRate(): number {
    return this.yawRate;
  }

  /** Seconds left in the post-impact hold (0 = driving normally). */
  getCrashHold(): number {
    return this.crashHold;
  }

  /** QA/debug: exact physics pose (render telemetry is interpolated) plus
   *  road-tyre model diagnostics (additive fields). */
  getPhysicsState(): {
    x: number;
    y: number;
    z: number;
    yaw: number;
    yawRate: number;
    slipF: number;
    slipR: number;
    frontSlipForce: number;
    rearSlipForce: number;
    frontWeight: number;
    loadTransfer: number;
    downforce: number;
    handbrakeBlend: number;
    frontGripUse: number;
    rearGripUse: number;
    suspensionPitch: number;
    suspensionRoll: number;
    suspensionHeave: number;
  } {
    return {
      x: this.pos.x,
      y: this.pos.y,
      z: this.pos.z,
      yaw: this.yaw,
      yawRate: this.yawRate,
      slipF: this.alphaF,
      slipR: this.alphaR,
      frontSlipForce: this.latFyF,
      rearSlipForce: this.latFyR,
      frontWeight: this.frontWeight,
      loadTransfer: this.loadTransfer,
      downforce: this.downforceNow,
      handbrakeBlend: this.handbrakeBlend,
      frontGripUse: this.axleUseF,
      rearGripUse: this.axleUseR,
      suspensionPitch: this.suspPitch,
      suspensionRoll: this.suspRoll,
      suspensionHeave: this.suspHeave,
    };
  }

  /**
   * QA/debug: resolve one synthetic solid contact at the car's current pose
   * and report the resulting motion. Lets `qa:crash` verify direction-aware
   * momentum exchange without staging traffic by hand.
   */
  debugContact(spec: {
    vx: number;
    vz: number;
    nx: number;
    nz: number;
    yaw?: number;
    kind?: ColliderKind;
    colliderVx?: number;
    colliderVz?: number;
    contactDx?: number;
    contactDz?: number;
    push?: number;
  }): {
    vx: number;
    vz: number;
    speed: number;
    hold: number;
    damage: number;
    hp: number;
    maxHp: number;
    hpLoss: number;
    stage: ReturnType<typeof stageFor>;
    direction: ImpactDirection;
    yawRate: number;
    impactYawRate: number;
  } {
    const savedHp = this.hp;
    const savedWrecked = this.wrecked;
    const savedCause = this.wreckCause;
    const savedInvuln = this.invulnUntil;
    const savedLeak = this.leakRateNow;
    const savedSide = this.damageSide;
    const savedZoneFront = this.zoneDamage.front;
    const savedZoneRear = this.zoneDamage.rear;
    const savedZoneLeft = this.zoneDamage.left;
    const savedZoneRight = this.zoneDamage.right;
    const savedZoneEngine = this.zoneDamage.engine;
    const cvx = finite(spec.colliderVx ?? 0, 0);
    const cvz = finite(spec.colliderVz ?? 0, 0);
    const kind: ColliderKind = spec.kind ?? 'traffic';
    if (spec.yaw !== undefined) this.yaw = finite(spec.yaw, 0);
    const collider: Collider = {
      x: this.pos.x - spec.nx * 2.5,
      y: this.pos.y,
      z: this.pos.z - spec.nz * 2.5,
      radius: 2.3,
      height: 1.45,
      kind,
      halfLength: this.spec.bodyOffset + this.spec.bodyRadius,
      halfWidth: Math.max(0.8, this.spec.track / 2),
      yaw: kind === 'traffic' ? Math.atan2(cvx, cvz) : 0,
      id: 'debug-contact',
      shape: 'obb',
      tag: kind,
      mass: kind === 'traffic' ? 1280 : undefined,
    };
    if (kind === 'traffic') {
      collider.vx = cvx;
      collider.vz = cvz;
    }
    this.vel.set(finite(spec.vx, 0), 0, finite(spec.vz, 0));
    this.yawRate = 0;
    this.impactYawRate = 0;
    this.crashHold = 0;
    this.hp = this.spec.maxHp;
    this.wrecked = false;
    this.wreckCause = null;
    this.invulnUntil = -1;
    this.leakRateNow = 0;
    this.damageSide = 1;
    this.damage = 0;
    this.lastDamageVisual = -1;
    this.applyDamageVisual(true);
    this.crashCooldowns = new WeakMap<Collider, number>();
    this.crashIdCooldowns.clear();
    this.probeActive = true;
    this.probeHpLoss = 0;
    this.probeDirection = 'front';
    try {
      this.applySolidContact(
        collider,
        spec.nx,
        spec.nz,
        Math.max(0, finite(spec.push ?? 0, 0)),
        this.pos.x + finite(spec.contactDx ?? 0, 0),
        this.pos.z + finite(spec.contactDz ?? 0, 0),
      );
    } finally {
      this.probeActive = false;
    }
    const result = {
      vx: this.vel.x,
      vz: this.vel.z,
      speed: Math.hypot(this.vel.x, this.vel.z),
      hold: this.crashHold,
      damage: this.damage,
      hp: this.hp,
      maxHp: this.spec.maxHp,
      hpLoss: this.probeHpLoss,
      stage: stageFor(this.hp, this.spec.maxHp),
      direction: this.probeDirection,
      yawRate: this.yawRate,
      impactYawRate: this.impactYawRate,
    };
    // A probe is side-effect free: restore the live gameplay health state.
    this.hp = savedHp;
    this.wrecked = savedWrecked;
    this.wreckCause = savedCause;
    this.invulnUntil = savedInvuln;
    this.leakRateNow = savedLeak;
    this.damageSide = savedSide;
    this.zoneDamage.front = savedZoneFront;
    this.zoneDamage.rear = savedZoneRear;
    this.zoneDamage.left = savedZoneLeft;
    this.zoneDamage.right = savedZoneRight;
    this.zoneDamage.engine = savedZoneEngine;
    this.lastDamageVisual = -1;
    this.applyDamageVisual(true);
    this.syncTelemetry();
    return result;
  }

  update(dt: number, controls: CarControls): void {
    const step = clamp(finite(dt, 0), 0, 0.05);
    this.time += step;
    this.accumulator += step;

    let iterations = 0;
    this.statSubsteps = 0;
    this.statFixedSteps = 0;
    this.statSweeps = 0;
    this.statSweepHits = 0;
    this.statPasses = 0;
    while (this.accumulator >= FIXED_STEP && iterations < MAX_SUBSTEPS) {
      this.prevPos.copy(this.pos);
      this.prevYaw = this.yaw;
      this.physicsStep(FIXED_STEP, controls);
      this.accumulator -= FIXED_STEP;
      iterations++;
      this.statFixedSteps++;
    }
    /* Never silently drop simulation time: if the step budget is exhausted
     * the leftover accumulator is carried into the next frame. */
    const exhausted = iterations >= MAX_SUBSTEPS && this.accumulator >= FIXED_STEP;
    this.accumulatorExhausted = exhausted;
    this.statExhausted = exhausted;
    if (exhausted) {
      // Carry at most one step so the backlog can never grow unbounded.
      this.accumulator = FIXED_STEP;
    }
    if (iterations === 0) {
      /* Sub-fixed-step frame (dt < 1/120, e.g. 240 Hz displays): fixed
       * world colliders did not move since the last step, but moving ones
       * did. Keep the body depenetrated now so a mover cannot sink into
       * the car for a frame before the next 120 Hz step resolves it. */
      this.resolveCollisions();
    }

    /* Render at the interpolated point between the last two physics states.
     * The leftover accumulator is exactly how far the next step has "aged". */
    const alpha = clamp(this.accumulator / FIXED_STEP, 0, 1);
    this.lastAlpha = alpha;
    this.lastLerpX = this.prevPos.x + (this.pos.x - this.prevPos.x) * alpha;
    this.renderPos.lerpVectors(this.prevPos, this.pos, alpha);
    this.renderYaw = wrapAngle(
      this.prevYaw + wrapAngle(this.yaw - this.prevYaw) * alpha,
    );
    /* During a crash hold the render pose follows the resolved physics pose
       directly (no interpolation lag) so bodywork never lingers inside the
       car it just hit. */
    if (this.crashHold > 0) {
      this.renderPos.copy(this.pos);
      this.renderYaw = this.yaw;
      this.prevPos.copy(this.pos);
      this.prevYaw = this.yaw;
    }

    this.updateVisuals(step, controls);
    this.updateEffects(step, controls);
    this.syncTelemetry();
  }

  reset(position: THREE.Vector3, yaw: number): void {
    /* Clamp inside the physical playable bounds first (static boundary
       barrier ring supplies `playableHalf`; endless clamps to its corridor),
       then depenetrate whatever remains below. */
    const limit = Math.max(50, this.world.playableHalf ?? this.world.size / 2 - 25);
    this.pos.set(
      clamp(finite(position.x, 0), -limit, limit),
      0,
      clamp(finite(position.z, 0), -limit, limit),
    );
    this.yaw = finite(yaw, 0);
    const avgGround = this.sampleWheels(this.pos.x, this.pos.z, this.yaw);
    this.pos.y = avgGround + this.spec.rideHeight - STATIC_SAG;
    this.groundY = avgGround;
    this.prevGround = avgGround;
    this.groundVyFF = 0;
    this.groundInit = true;
    this.prevPos.copy(this.pos);
    this.prevYaw = this.yaw;
    this.renderPos.copy(this.pos);
    this.renderYaw = this.yaw;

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
    this.accelLong = 0;
    this.accelLat = 0;
    this.loadTransfer = 0;
    this.handbrakeBlend = 0;
    this.latFyF = 0;
    this.latFyR = 0;
    this.alphaF = 0;
    this.alphaR = 0;
    this.axleCapF = 1;
    this.axleCapR = 1;
    this.axleUseF = 0;
    this.axleUseR = 0;
    this.axleEllF = 1;
    this.axleEllR = 1;
    this.frontWeight = STATIC_WEIGHT_REF;
    this.downforceNow = 0;
    this.yawAccel = 0;
    this.escAuthority = 0;
    this.suspPitch = 0;
    this.suspPitchVel = 0;
    this.suspRoll = 0;
    this.suspRollVel = 0;
    this.suspHeave = 0;
    this.suspHeaveVel = 0;
    this.accelLongSm = 0;
    this.accelLatSm = 0;
    this.surface = this.world.surfaceAt(this.pos.x, this.pos.z);
    this.bodyPitch = 0;
    this.bodyRoll = 0;
    this.bodyHeave = 0;
    this.joltPitch = 0;
    this.joltRoll = 0;
    this.joltPitchVel = 0;
    this.joltRollVel = 0;
    this.wheelSpin = 0;
    this.rearSpin = 0;
    this.skidLastValid[0] = false;
    this.skidLastValid[1] = false;
    this.crashCooldowns = new WeakMap<Collider, number>();
    this.crashIdCooldowns.clear();
    this.lastBoundaryCrash = -10;
    this.crashHold = 0;
    this.impactYawRate = 0;
    this.wreckBrakeScale = 1;
    this.resetAirState();
    this.stuntScore = 0;
    this.stuntCombo = 1;
    this.stuntComboTimer = 0;
    this.lastStunt = null;
    this.lastOnRamp = false;
    this.turboPsi = 0;
    this.brakeTemp = 0;
    this.absActive = false;
    this.tcsActive = false;
    this.escActive = false;
    this.driftAngleDeg = 0;
    this.gLatNow = 0;
    this.gLongNow = 0;
    this.prevSpeedForLaunch = 0;
    this.statSubsteps = 0;
    this.statFixedSteps = 0;
    this.statPasses = 0;
    this.statResidual = 0;
    this.statExhausted = false;
    this.statSweeps = 0;
    this.statSweepHits = 0;
    this.accumulatorExhausted = false;

    /* Teleports/resets can land inside a static collider (or the boundary
     * ring): push straight out before anything renders. Velocities are zero,
     * so this never fires crash damage. */
    this.resolveCollisions();

    // HP, wrecked state and invulnerability are intentionally preserved:
    // R/reset must never repair the car (use restoreForNewRun for a new run).
    this.restoreEffects();
    this.updateVisuals(0, this.neutralControls);
    this.syncTelemetry();
  }

  /** Clear pooled FX and re-apply current paint/damage to the visuals. */
  private restoreEffects(): void {
    const pools = [this.smokeData, this.dustData, this.sparkData, this.debrisData, this.fireData];
    for (let p = 0; p < pools.length; p++) {
      const d = pools[p];
      d.life.fill(0);
      d.alpha.fill(0);
      d.size.fill(0);
    }
    this.smokeSize.needsUpdate = true;
    this.smokeAlpha.needsUpdate = true;
    this.dustSize.needsUpdate = true;
    this.dustAlpha.needsUpdate = true;
    this.sparkSize.needsUpdate = true;
    this.sparkAlpha.needsUpdate = true;
    this.debrisSize.needsUpdate = true;
    this.debrisAlpha.needsUpdate = true;
    this.fireSize.needsUpdate = true;
    this.fireAlpha.needsUpdate = true;
    this.smokeAccum = 0;
    this.dustAccum = 0;
    this.smokeIdleAccum = 0;
    this.fireAccum = 0;
    this.sparkWearAccum = 0;

    const model = this.model;
    if (model) {
      model.setPaint(this.paintColor);
      model.setBoost(false);
      model.setReverse(false);
      model.setBrakes(0);
    }
    this.lastDamageVisual = -1;
    this.applyDamageVisual(true);
    this.lastBoostGlow = false;
    this.lastReverse = false;
    this.lastBrakeLevel = 0;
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
    horn: false,
  };
  private boostLocked = false;

  private physicsStep(h: number, controls: CarControls): void {
    if (
      !Number.isFinite(this.pos.x) ||
      !Number.isFinite(this.pos.y) ||
      !Number.isFinite(this.pos.z) ||
      !Number.isFinite(this.vel.x) ||
      !Number.isFinite(this.vel.z) ||
      !Number.isFinite(this.yaw) ||
      !Number.isFinite(this.yawRate)
    ) {
      this.reset(
        new THREE.Vector3(finite(this.pos.x, 0), 0, finite(this.pos.z, 0)),
        finite(this.yaw, 0),
      );
      return;
    }

    /* Post-impact hold: controls are ignored for a beat, but momentum is
     * left alone so the car coasts or rebounds out of the hit instead of
     * handbrake-stopping on the spot. */
    if (this.crashHold > 0) {
      this.crashHold = Math.max(0, this.crashHold - h);
      controls = this.neutralControls;
    }
    if (this.wrecked) controls = this.neutralControls;

    const spec = this.spec;
    const maxHp = spec.maxHp;
    const stage = stageFor(this.hp, maxHp);
    const fxStage = stageEffects(stage);
    /* Zone damage refines the stage-wide effects by where impacts actually
       landed: a battered engine bay loses extra power/top speed and leaks
       faster, bent front bodywork pulls and blunts steering, crushed rear
       panels weaken rear braking, and side impacts add drag. Bounded so the
       healthy-car handling and stage monotonicity stay untouched. */
    const zones = this.zoneDamage;
    const engineZone = clamp(zones.engine, 0, 1);
    const frontZone = clamp(zones.front, 0, 1);
    const rearZone = clamp(zones.rear, 0, 1);
    const sideZone = clamp(
      Math.max(zones.left, zones.right) + 0.5 * Math.min(zones.left, zones.right),
      0,
      1,
    );
    const damagePower = fxStage.power * (1 - 0.22 * engineZone);
    const zoneTopSpeed = fxStage.topSpeed * (1 - 0.14 * engineZone);
    const zoneBrake = fxStage.brake * (1 - 0.12 * frontZone) * (1 - 0.1 * rearZone);
    const zoneSteer = 1 - 0.22 * frontZone;
    const sideDrag = 0.45 * sideZone;
    const steerPull =
      this.damageSide * (fxStage.steerPull + 0.032 * frontZone) +
      0.028 * (zones.right - zones.left);

    const avgGround = this.sampleWheels(this.pos.x, this.pos.z, this.yaw);
    const startCenter = this.world.heightAt(this.pos.x, this.pos.z);
    const floorGround = Math.max(avgGround, startCenter);
    this.groundY = avgGround;
    this.surface = this.world.surfaceAt(this.pos.x, this.pos.z);
    const grip = SURFACE_GRIP[this.surface];
    const normal = this.world.normalAt(this.pos.x, this.pos.z, this.normal);

    /* ---------------- Vertical suspension / ballistic airtime ---------------- */
    const onRampNow = this.world.isRampAt ? this.world.isRampAt(this.pos.x, this.pos.z) : false;
    const fxPre = Math.sin(this.yaw);
    const fzPre = Math.cos(this.yaw);
    const vFPre = this.vel.x * fxPre + this.vel.z * fzPre;

    const groundFirst = !this.groundInit;
    let groundVy = groundFirst ? 0 : (avgGround - this.prevGround) / h;
    this.prevGround = avgGround;
    this.groundInit = true;
    groundVy = clamp(finite(groundVy, 0), -30, 30);
    /* Suspension feed-forward: rising ground is followed immediately, but a
     * road falling away (crest) is followed with a short lag so the damper
     * does not drag the body over the lip. Normal road curvature changes far
     * slower than this constant, so only sharp crests feel it. */
    if (groundFirst || groundVy >= this.groundVyFF) this.groundVyFF = groundVy;
    else this.groundVyFF += (groundVy - this.groundVyFF) * (h / (h + GROUND_FF_FALL_LAG));

    /* Geometry-first launch (RC-01): no scripted impulse. Spring/damper and
     * gravity follow the road; when the surface falls away faster than the
     * car the gap opens and the state machine below decides when it is air. */
    const targetY = avgGround + spec.rideHeight;
    if (this.airState === 'landing' || this.pos.y <= targetY + 0.06) {
      /* During the landing hold the suspension stays engaged so the car
       * settles onto descending ground instead of chattering off it again. */
      const springForce =
        SPRING_K * (targetY - this.pos.y) - SPRING_DAMP * (this.vy - this.groundVyFF);
      this.vy += springForce * h;
    }
    this.vy -= GRAVITY * h;
    this.pos.y += this.vy * h;
    /* Capture the touchdown vy before the floor clamp zeroes it. */
    let landingVy = this.vy;
    let floorClamped = false;
    const floor = floorGround + MIN_CLEARANCE;
    if (this.pos.y < floor) {
      if (this.vy < 0) landingVy = this.vy;
      this.pos.y = floor;
      if (this.vy < 0) this.vy = 0;
      floorClamped = true;
    }

    /* RC-01 vertical state machine with launch/land hysteresis:
     * grounded -> launchPending -> airborne -> landing -> grounded. */
    const gap = this.pos.y - avgGround - spec.rideHeight;
    switch (this.airState) {
      case 'grounded':
        if (gap > LAUNCH_GAP_HARD) {
          this.enterAirborne(vFPre);
        } else if (gap > LAUNCH_GAP) {
          this.airState = 'launchPending';
          this.launchHoldTimer = 0;
        }
        break;
      case 'launchPending':
        if (gap <= LAUNCH_GAP) {
          /* Settled back onto the suspension before the hold elapsed. */
          this.airState = 'grounded';
          this.launchHoldTimer = 0;
        } else if (gap > LAUNCH_GAP_HARD) {
          this.enterAirborne(vFPre);
        } else {
          this.launchHoldTimer += h;
          if (this.launchHoldTimer + 1e-9 >= LAUNCH_HOLD) this.enterAirborne(vFPre);
        }
        break;
      case 'airborne':
        if (gap <= LAND_GAP || floorClamped) {
          this.finishLanding(landingVy);
        }
        break;
      case 'landing':
        /* Landing always resolves to grounded; a new launch needs a fresh
         * pending/hard-gap trigger from the grounded state. */
        this.landingHoldTimer -= h;
        if (this.landingHoldTimer <= 0) {
          this.landingHoldTimer = 0;
          this.airState = 'grounded';
        }
        break;
    }
    this.airborne = this.airState === 'airborne';

    if (this.airborne) {
      this.airTime += h;
      this.airDistance += Math.hypot(this.vel.x, this.vel.z) * h;
      const clearH = Math.max(0, this.pos.y - avgGround);
      if (clearH > this.airPeakHeight) this.airPeakHeight = clearH;
    }
    const grounded = this.airState !== 'airborne' && this.airState !== 'launchPending';

    this.lastOnRamp = onRampNow;
    this.biomeNow = this.world.biomeAt ? this.world.biomeAt(this.pos.x, this.pos.z) : 'valley';

    /* ---------------- Local frame + steering ---------------- */
    const fx = Math.sin(this.yaw);
    const fz = Math.cos(this.yaw);
    const rx = Math.cos(this.yaw);
    const rz = -Math.sin(this.yaw);
    let vF = this.vel.x * fx + this.vel.z * fz;
    let vL = this.vel.x * rx + this.vel.z * rz;
    const speedAbs = Math.hypot(this.vel.x, this.vel.z);

    const handbrake = controls.handbrake && grounded && speedAbs > 1.2;
    /* Keep a usable wheel angle at speed; tyre grip limits yaw through the
     * axle slip angles below. */
    const speedLock = 1 - STEER_SPEED_LOCK * clamp(speedAbs / 60, 0, 1);
    const damageSteer = 1 - 0.2 * (1 - damagePower);
    const maxSteer = spec.maxSteer * damageSteer * zoneSteer * speedLock;
    const steerInput = clamp(controls.steer, -1, 1) * maxSteer;
    const steerTarget = clamp(steerInput + steerPull * maxSteer, -maxSteer, maxSteer);
    const steerResponse =
      Math.abs(steerTarget) < Math.abs(this.steerAngle) ? spec.steerReturn : spec.steerRate;
    this.steerAngle +=
      (steerTarget - this.steerAngle) * Math.min(1, steerResponse * h);

    /* ---------------- Automatic gearbox ---------------- */
    const gears = spec.gears;
    if (this.gear !== -1 && vF < -0.6) this.gear = -1;
    else if (vF > 0.6) {
      if (this.gear < 1) this.gear = 1;
    } else if (Math.abs(vF) <= 0.6) this.gear = 0;

    if (this.gear >= 1) {
      const gi = Math.min(this.gear - 1, gears.length - 1);
      this.rpm = this.computeRpm(vF, gears[gi]);
      if (this.shiftTimer <= 0) {
        if (this.rpm > spec.shiftUp && this.gear < gears.length) {
          this.gear++;
          this.shiftTimer = spec.shiftTime;
          this.rpm = this.computeRpm(vF, gears[this.gear - 1]);
        } else if (this.rpm < spec.shiftDown && this.gear > 1) {
          this.gear--;
          this.shiftTimer = spec.shiftTime;
          this.rpm = this.computeRpm(vF, gears[this.gear - 1]);
        }
      }
    } else if (this.gear === -1) {
      this.rpm = this.computeRpm(vF, spec.reverseRatio);
    } else {
      this.rpm = 0.12;
    }
    this.shiftTimer = Math.max(0, this.shiftTimer - h);

    /* ---------------- Boost state ---------------- */
    const throttle = clamp(controls.throttle, 0, 1);
    const brake = clamp(controls.brake, 0, 1);
    this.lastThrottleInput = throttle;
    this.lastBrakeInput = brake;
    if (this.boost <= 0.005) this.boostLocked = true;
    if (this.boost > 0.2) this.boostLocked = false;
    const wantBoost =
      !this.wrecked &&
      controls.boost &&
      throttle > 0.15 &&
      grounded &&
      !this.boostLocked &&
      this.boost > 0.005 &&
      vF > -0.5;
    this.boosting = wantBoost;
    if (wantBoost) {
      this.boost = Math.max(0, this.boost - spec.boostDrain * h);
    } else if (grounded) {
      /* RC-01: boost drain AND regen are grounded-only; airtime is free. */
      this.boost = Math.min(1, this.boost + spec.boostRegen * h);
    }

    /* ---------------- Handbrake lock blend ---------------- */
    const hbTarget = handbrake ? 1 : 0;
    if (hbTarget > this.handbrakeBlend) {
      this.handbrakeBlend +=
        (1 - this.handbrakeBlend) * Math.min(1, spec.handbrakeResponse * h);
    } else {
      this.handbrakeBlend +=
        (0 - this.handbrakeBlend) *
        Math.min(1, spec.handbrakeResponse * HANDBRAKE_RELEASE_MULT * h);
      if (this.handbrakeBlend < 0.002) this.handbrakeBlend = 0;
    }
    const hb = grounded ? this.handbrakeBlend : 0;

    /* ---------------- Axle loads / grip budgets ---------------- */
    const powerFactor = spec.engineAccel / Math.max(spec.tractionCap, 1);
    const balance = clamp(
      (powerFactor - BALANCE_REF) * BALANCE_GAIN,
      -BALANCE_CLAMP,
      BALANCE_CLAMP,
    );
    const wF0 = clamp(
      STATIC_WEIGHT_REF + (spec.maxSteer - 0.6) * STATIC_WEIGHT_STEER_GAIN,
      STATIC_WEIGHT_MIN,
      STATIC_WEIGHT_MAX,
    );
    const cgToFront = (1 - wF0) * spec.wheelbase;
    const cgToRear = wF0 * spec.wheelbase;
    const wF = clamp(wF0 - this.loadTransfer, 0.2, 0.82);
    const wR = 1 - wF;
    const speedTerm = clamp((speedAbs / spec.downforceRefSpeed) ** 2, 0, 1);
    const downforce = spec.downforceAccel * speedTerm;
    const latCapTotal = (spec.latAccelMax + downforce) * grip;
    const capFTotal =
      latCapTotal * wF * (1 + GRIP_BALANCE_GAIN * balance) * (1 - 0.12 * frontZone);
    const capRTotal =
      latCapTotal * wR * (1 - GRIP_BALANCE_GAIN * balance) * (1 - 0.16 * rearZone);
    this.frontWeight = wF;
    this.axleCapF = capFTotal;
    this.axleCapR = capRTotal;
    this.downforceNow = downforce;

    /* ---------------- Longitudinal axle forces ---------------- */
    const driveRatio =
      this.gear >= 1
        ? gears[Math.min(this.gear - 1, gears.length - 1)]
        : this.gear === -1
          ? spec.reverseRatio
          : gears[0];
    const torque =
      spec.torqueBase + spec.torquePeak * Math.sin(Math.PI * clamp(this.rpm, 0, 1));

    let driveFront = 0;
    let driveRear = 0;
    if (throttle > 0) {
      if (vF < -0.5) {
        driveRear = spec.brakeAccel * fxStage.brake * 0.75 * throttle;
      } else {
        const shiftCut = this.shiftTimer > 0 ? 0.15 : 1;
        let raw =
          spec.engineAccel *
          throttle *
          shiftCut *
          torque *
          (driveRatio / gears[0]) *
          (0.72 + 0.28 * grip) *
          damagePower;
        const traction =
          spec.tractionCap * grip +
          Math.min(1.2, speedAbs * 0.02) +
          (wantBoost ? spec.boostTraction : 0);
        this.tcsActive = raw > traction + 0.6 && grounded && speedAbs > 2.5;
        if (raw > traction) raw = traction;
        if (wantBoost) raw += spec.boostAccel * throttle * (1 - 0.4 * engineZone);
        const frontShare = clamp(
          (spec.tractionCap - spec.engineAccel * 0.6 - DRIVE_FRONT_BASE) * DRIVE_FRONT_GAIN,
          0,
          DRIVE_FRONT_MAX,
        );
        driveFront = raw * frontShare;
        driveRear = raw - driveFront;
      }
      if (this.wrecked) {
        driveFront = 0;
        driveRear = 0;
        this.tcsActive = false;
      }
    } else {
      this.tcsActive = false;
    }
    /* Handbrake locks the rear axle: no drive torque reaches the rear tyres. */
    driveRear *= 1 - hb * HANDBRAKE_DRIVE_CUT;

    let brakeF = 0;
    let brakeR = 0;
    let absTriggered = false;
    if (brake > 0 && !this.wrecked) {
      if (vF > 0.6) {
        // Dynamic rotor heat subtly increases brake fade under prolonged heavy braking
        const fade = 1 - Math.max(0, this.brakeTemp - 0.65) * 0.32;
        const demand = spec.brakeAccel * zoneBrake * fade * brake * (0.7 + 0.3 * grip);
        const fCap = capFTotal * BRAKE_ABS;
        const rCap = capRTotal * BRAKE_ABS;
        absTriggered = demand * BRAKE_BIAS_FRONT > fCap * 0.92 && grounded && vF > 4.5;
        brakeF = Math.min(demand * BRAKE_BIAS_FRONT, fCap);
        brakeR = Math.min(demand * (1 - BRAKE_BIAS_FRONT), rCap);
      } else if (vF > -MAX_REVERSE_SPEED) {
        const rev = spec.reverseAccel * brake * (0.7 + 0.3 * grip);
        driveRear = -Math.min(rev, capRTotal * 0.95);
      }
    }
    this.absActive = absTriggered;
    // Update brake rotor temperature (heats under braking, cools with airflow)
    const heatIn = brakeF > 0.4 ? (brakeF / 22) * clamp(vF / 22, 0.2, 2.2) * 0.48 : 0;
    const coolOut = (0.08 + speedAbs * 0.0045) * this.brakeTemp;
    this.brakeTemp = clamp(this.brakeTemp + (heatIn - coolOut) * h, 0, 1);

    // Dynamic turbo spool pressure (0..22 PSI) with boost surge
    const turboTarget =
      this.wrecked
        ? 0
        : wantBoost
          ? 20.5 + 1.5 * Math.sin(this.time * 28)
          : throttle > 0.1
            ? clamp(throttle * this.rpm * 14.2, 0, 15.5)
            : 0;
    const spoolRate = turboTarget > this.turboPsi ? 6.5 : 4.2;
    this.turboPsi += (turboTarget - this.turboPsi) * Math.min(1, spoolRate * h);
    /* Handbrake longitudinal drag on the locked rear axle. */
    let hbForce = 0;
    if (hb > 0.001 && Math.abs(vF) > 0.05) {
      const hbMag =
        Math.min(spec.handbrakeDecel, capRTotal * HANDBRAKE_FORCE_LIMIT) *
        Math.min(1, hb * HANDBRAKE_FORCE_BLEND);
      hbForce = Math.sign(vF) * hbMag;
    }

    /* Per-axle longitudinal forces (positive = forward accel on car). The
     * remaining lateral grip is set by the friction ellipse per axle. */
    const fxF0 = driveFront - brakeF;
    const fxR0 = driveRear - brakeR - hbForce;
    const useF = clamp(Math.abs(fxF0) / Math.max(capFTotal, 1e-3), 0, 0.985);
    const useR = clamp(Math.abs(fxR0) / Math.max(capRTotal, 1e-3), 0, 0.985);
    const ellF = Math.sqrt(Math.max(0, 1 - useF * useF));
    const ellR = Math.sqrt(Math.max(0, 1 - useR * useR));
    this.axleUseF = useF;
    this.axleUseR = useR;
    this.axleEllF = ellF;
    this.axleEllR = ellR;

    const slopeAccel = GRAVITY * normal.y * (normal.x * fx + normal.z * fz);
    let aLong = 0;
    if (grounded) {
      aLong += fxF0 + fxR0;
      aLong += slopeAccel;
      if (throttle < 0.05 && brake < 0.05 && speedAbs > 0.2) {
        aLong -= Math.sign(vF) * (spec.engineBrake + speedAbs * spec.coastDrag);
      }
      if (throttle < 0.05 && brake < 0.05 && !handbrake && speedAbs < 1.5) {
        aLong -= clamp(vF * 5, -5, 5);
        if (speedAbs < 0.6) aLong -= slopeAccel;
      }
      aLong -= (1 - grip) * spec.offroadDrag * clamp(speedAbs / 12, 0, 1);
    }
    aLong -= spec.drag * vF * Math.abs(vF);
    if (speedAbs > 0.05) aLong -= Math.sign(vF) * spec.rolling;
    if (speedAbs > 0.4 && sideDrag > 0.001) {
      aLong -= Math.sign(vF) * sideDrag * clamp(speedAbs / 8, 0.25, 1);
    }

    const topCap =
      this.wrecked
        ? 0
        : ((wantBoost ? spec.boostSpeedKph : spec.topSpeedKph) / 3.6) * zoneTopSpeed;
    if (!this.wrecked) {
      if (vF > topCap) aLong -= (vF - topCap) * 5;
      if (vF < -MAX_REVERSE_SPEED) aLong += (-MAX_REVERSE_SPEED - vF) * 5;
    }
    vF += aLong * h;
    if (!this.wrecked) {
      if (vF > topCap) vF = Math.max(topCap, vF - (vF - topCap) * Math.min(1, 8 * h));
      if (vF < -MAX_REVERSE_SPEED) vF = -MAX_REVERSE_SPEED;
    } else {
      const wreckBrake = WRECK_BRAKE * this.wreckBrakeScale;
      vF -= clamp(vF, -wreckBrake * h, wreckBrake * h);
      vL -= clamp(vL, -wreckBrake * h, wreckBrake * h);
      aLong = 0;
    }

    /* Rebuild world velocity before rotating the chassis. */
    this.vel.x = fx * vF + rx * vL;
    this.vel.z = fz * vF + rz * vL;

    /* ---------------- Lateral tyre forces + yaw ---------------- */
    let aY = 0;
    let aLongTire = 0;
    if (grounded) {
      const sinD = Math.sin(this.steerAngle);
      const cosD = Math.cos(this.steerAngle);
      const vLatF = vL + cgToFront * this.yawRate;
      const vLatR = vL - cgToRear * this.yawRate;
      const vLatFW = vLatF * cosD - vF * sinD;
      const vLongFW = vF * cosD + vLatF * sinD;
      const alphaF = Math.atan2(vLatFW, Math.max(Math.abs(vLongFW), TIRE_MIN_SPEED));
      const alphaR = Math.atan2(vLatR, Math.max(Math.abs(vF), TIRE_MIN_SPEED));
      this.alphaF = alphaF;
      this.alphaR = alphaR;
      const lowSpd = clamp(speedAbs / LOW_SPEED_REF, 0, 1);
      const peakF = TIRE_PEAK_SLIP_F - PEAK_BALANCE_F * balance;
      const peakR = TIRE_PEAK_SLIP_R + PEAK_BALANCE_R * balance;
      const hbLat = 1 - hb * (1 - spec.handbrakeLatLimit);
      const liftOff =
        throttle < 0.05 &&
        brake < 0.05 &&
        speedAbs > 8 &&
        Math.abs(controls.steer) > 0.2;
      const liftMult = liftOff ? 1.15 : 1;
      const relaxF = spec.latRate * grip * liftMult;
      const relaxR =
        spec.latRate *
        grip *
        Math.max(0.05, 1 - hb * (1 - spec.handbrakeLatRate)) *
        liftMult;
      const rawFyF = -capFTotal * ellF * tireCurve(alphaF, peakF) * lowSpd;
      const rawFyR = -capRTotal * ellR * hbLat * tireCurve(alphaR, peakR) * lowSpd;
      this.latFyF += (rawFyF - this.latFyF) * Math.min(1, relaxF * h);
      this.latFyR += (rawFyR - this.latFyR) * Math.min(1, relaxR * h);
      /* Front tyre force lives in the steered wheel frame: rotate it into the
       * body frame so slip angle produces real cornering drag instead of
       * free thrust. Rear tyre force is already along body lateral. */
      aLongTire = -this.latFyF * sinD;
      aY = this.latFyF * cosD + this.latFyR;
      // Apply tyre forces to the world velocity.
      this.vel.x += (fx * aLongTire + rx * aY) * h;
      this.vel.z += (fz * aLongTire + rz * aY) * h;

      /* Yaw acceleration from the tyre moments about the CG. */
      const yawInertia =
        spec.wheelbase *
        spec.wheelbase *
        YAW_INERTIA_FACTOR *
        (YAW_INERTIA_REF_RESPONSE / clamp(spec.yawResponse, 10, 36));
      let yawAcc = (cgToFront * this.latFyF - cgToRear * this.latFyR) / yawInertia;
      yawAcc *= 1 + hb * (spec.handbrakeYawMult - 1) * HANDBRAKE_YAW_ASSIST;
      /* ESC: only damps yaw beyond normal cornering slip, and is fully
       * relieved under handbrake so a drift can develop. */
      let escAuth = 0;
      if (ESC_YAW_RATE > 0) {
        const slipExcess = clamp(
          (Math.abs(alphaR) - ESC_SLIP_START) / ESC_SLIP_RANGE,
          0,
          1,
        );
        const speedAuth =
          ESC_SPEED_AUTH *
          clamp((speedAbs - ESC_SPEED_START) / ESC_SPEED_RANGE, 0, 1);
        const authRaw = Math.max(slipExcess, speedAuth);
        if (authRaw > 0) {
          escAuth = authRaw * (1 - ESC_HANDBRAKE_RELIEF * hb);
          yawAcc -= ESC_YAW_RATE * escAuth * this.yawRate;
        }
      }
      this.escAuthority = escAuth;
      this.escActive = escAuth > 0.22 && Math.abs(alphaR) > ESC_SLIP_START;
      this.yawAccel = yawAcc;
      if (this.wrecked) {
        yawAcc = 0;
        this.latFyF = 0;
        this.latFyR = 0;
      }
      this.yawRate += yawAcc * h;
      const lowDamp = clamp(1 - speedAbs / LOW_SPEED_REF, 0, 1);
      if (lowDamp > 0) this.yawRate *= 1 - lowDamp * YAW_DAMP_LOW_SPEED * h;
      if (this.wrecked) this.yawRate *= Math.max(0, 1 - 5 * h);
      this.yawRate = clamp(this.yawRate, -spec.maxYawRate, spec.maxYawRate);
      this.accelLat = aY;
      // Gently level out stunt attitude springs when grounded
      this.airPitch += (0 - this.airPitch) * Math.min(1, 14 * h);
      this.airRoll += (0 - this.airRoll) * Math.min(1, 14 * h);
      this.airPitchVel *= Math.max(0, 1 - 12 * h);
      this.airRollVel *= Math.max(0, 1 - 12 * h);
    } else {
      /* Airborne mid-air stunt attitude control:
       * W/S pitches nose down/up (Front Flip / Back Flip),
       * A/D banks & spins (Barrel Roll / Flat Spin)! */
      this.escActive = false;
      if (this.wrecked) {
        this.yawRate *= Math.max(0, 1 - 5 * h);
      } else {
        const pitchCmd = controls.throttle > 0.1 ? 1 : controls.brake > 0.1 ? -1 : 0;
        this.airPitchVel += pitchCmd * 4.8 * h;
        this.airPitchVel *= 1 - 1.1 * h;
        this.airPitch += this.airPitchVel * h;
        this.airCumPitch += this.airPitchVel * h;

        const spinCmd = clamp(controls.steer, -1, 1);
        if (controls.handbrake) {
          // Handbrake + Steer = rapid Barrel Roll
          this.airRollVel += spinCmd * 6.8 * h;
        } else {
          // Normal Steer = stylish Flat Spin + gentle bank
          this.yawRate += spinCmd * 2.4 * h;
          this.airRollVel += spinCmd * 1.4 * h;
        }
        this.airRollVel *= 1 - 1.25 * h;
        this.airRoll += this.airRollVel * h;
        this.airCumRoll += this.airRollVel * h;
        this.airCumYaw += this.yawRate * h;
        this.yawRate *= 1 - 0.38 * h;

        // Track active live tricks for the HUD callout banner
        this.updateActiveTricks();
      }
      this.yawRate = clamp(this.yawRate, -spec.maxYawRate * 1.8, spec.maxYawRate * 1.8);
      this.latFyF *= 1 - 10 * h;
      this.latFyR *= 1 - 10 * h;
      this.accelLat = 0;
      this.escAuthority = 0;
      this.yawAccel = 0;
      this.alphaF = 0;
      this.alphaR = 0;
    }
    this.yaw += this.yawRate * h;
    if (this.impactYawRate !== 0) {
      this.yaw += this.impactYawRate * h;
      this.impactYawRate *= Math.exp(-TRAFFIC_YAW_DECAY * h);
      if (Math.abs(this.impactYawRate) < 0.004) this.impactYawRate = 0;
    }
    if (this.yaw > Math.PI) this.yaw -= Math.PI * 2;
    else if (this.yaw < -Math.PI) this.yaw += Math.PI * 2;

    /* ---------------- Smoothed load transfer + body suspension ---------------- */
    const aLongTotal = aLong + aLongTire;
    this.accelLong = aLongTotal;
    const cgHeight = clamp(spec.rideHeight * CG_HEIGHT_RATIO, 0.42, 0.65);
    const ltTarget = clamp(
      (aLongTotal * cgHeight) / (spec.wheelbase * GRAVITY),
      -MAX_LOAD_TRANSFER,
      MAX_LOAD_TRANSFER,
    );
    this.loadTransfer +=
      (ltTarget - this.loadTransfer) * Math.min(1, LOAD_TRANSFER_RATE * h);
    const accelSm = Math.min(1, ACCEL_SMOOTH_RATE * h);
    this.accelLongSm += (aLongTotal - this.accelLongSm) * accelSm;
    this.accelLatSm += (aY - this.accelLatSm) * accelSm;

    const pitchEq = clamp(
      -this.accelLongSm * SUSP_PITCH_GAIN,
      SUSP_PITCH_MIN,
      SUSP_PITCH_MAX,
    );
    this.suspPitchVel +=
      (-SUSP_PITCH_W * SUSP_PITCH_W * (this.suspPitch - pitchEq) -
        2 * SUSP_PITCH_Z * SUSP_PITCH_W * this.suspPitchVel) *
      h;
    this.suspPitch += this.suspPitchVel * h;
    const rollEq = clamp(
      this.accelLatSm * SUSP_ROLL_GAIN,
      -SUSP_ROLL_MAX,
      SUSP_ROLL_MAX,
    );
    this.suspRollVel +=
      (-SUSP_ROLL_W * SUSP_ROLL_W * (this.suspRoll - rollEq) -
        2 * SUSP_ROLL_Z * SUSP_ROLL_W * this.suspRollVel) *
      h;
    this.suspRoll += this.suspRollVel * h;
    const heaveEq = -clamp(downforce / GRAVITY, 0, 1) * SUSP_HEAVE_GAIN * 1.5;
    this.suspHeaveVel +=
      (-SUSP_HEAVE_W * SUSP_HEAVE_W * (this.suspHeave - heaveEq) -
        2 * SUSP_HEAVE_Z * SUSP_HEAVE_W * this.suspHeaveVel) *
      h;
    this.suspHeave += this.suspHeaveVel * h;

    /* New-frame longitudinal / lateral speed for slip telemetry. */
    const fx2 = Math.sin(this.yaw);
    const fz2 = Math.cos(this.yaw);
    const rx2 = Math.cos(this.yaw);
    const rz2 = -Math.sin(this.yaw);
    vF = this.vel.x * fx2 + this.vel.z * fz2;
    vL = this.vel.x * rx2 + this.vel.z * rz2;

    /* ---------------- Integrate (swept, adaptive substeps) ---------------- */
    this.integrateCollision(h);
    this.clampToWorld();

    this.speed = Math.hypot(this.vel.x, this.vel.z);
    const centerGround = this.world.heightAt(this.pos.x, this.pos.z);
    this.groundY = centerGround;
    const endFloor = centerGround + MIN_CLEARANCE;
    if (this.pos.y < endFloor) {
      const endVy = this.vy;
      this.pos.y = endFloor;
      if (this.vy < 0) this.vy = 0;
      if (this.airState === 'airborne') {
        /* End-of-step safety floor hit: still exactly one landing event. */
        this.finishLanding(endVy);
        this.speed = Math.hypot(this.vel.x, this.vel.z);
      }
    }
    this.airborne = this.airState === 'airborne';
    this.surface = this.world.surfaceAt(this.pos.x, this.pos.z);

    /* ---------------- Passive damage over time ---------------- */
    // Solo has no passive engine-leak or wear HP drain: HP is lost through
    // impacts (and rough landings) only, so a damaged car stays drivable
    // instead of melting on its own. Multiplayer HP is server-authoritative
    // and never drains locally. leakRate/wearRate remain exported from
    // shared/damage-rules.ts as part of the shared contract.
    this.leakRateNow = 0;

    /* ---------------- Slip + drift + G-force bookkeeping ---------------- */
    const slipAngle = Math.atan2(vL, Math.max(Math.abs(vF), 1.5));
    this.driftAngleDeg = (slipAngle * 180) / Math.PI;
    const rawSlip = clamp(Math.abs(slipAngle) / SLIP_NORM, 0, 1);
    this.slip += (rawSlip - this.slip) * Math.min(1, SLIP_SMOOTH_RATE * h);
    this.gLongNow = clamp(this.accelLongSm / GRAVITY, -3.5, 3.5);
    this.gLatNow = clamp(this.accelLatSm / GRAVITY, -3.5, 3.5);
    const steering = Math.abs(controls.steer) > 0.1;
    this.drifting =
      grounded &&
      !this.wrecked &&
      Math.abs(vF) > 5 &&
      this.slip > 0.26 &&
      (steering || handbrake);

    if (this.drifting && !this.airborne) {
      this.stuntComboTimer = Math.min(1, this.stuntComboTimer + h * 1.4);
      this.stuntScore += Math.round(Math.abs(vF) * this.slip * 6.5 * this.stuntCombo * h);
    } else if (!this.airborne && this.stuntComboTimer > 0) {
      this.stuntComboTimer = Math.max(0, this.stuntComboTimer - h * 0.26);
      if (this.stuntComboTimer <= 0) this.stuntCombo = 1;
    }
    this.prevSpeedForLaunch = this.speed;
  }

  /** Detect live aerial tricks (Flips, Barrel Rolls, Flat Spins, Big Air). */
  private updateActiveTricks(): void {
    const tricks: string[] = [];
    const flips = Math.floor(Math.abs(this.airCumPitch) / (Math.PI * 1.65));
    if (flips >= 1) {
      tricks.push(this.airCumPitch > 0 ? `FRONT FLIP ×${flips}` : `BACK FLIP ×${flips}`);
    }
    const rolls = Math.floor(Math.abs(this.airCumRoll) / (Math.PI * 1.65));
    if (rolls >= 1) {
      tricks.push(`BARREL ROLL ×${rolls}`);
    }
    const spinDeg = Math.abs((this.airCumYaw * 180) / Math.PI);
    if (spinDeg >= 150) {
      const snapped = Math.floor((spinDeg + 30) / 180) * 180;
      tricks.push(`FLAT SPIN ${snapped}°`);
    }
    if (this.airDistance >= 55) tricks.push('MEGA AIR');
    else if (this.airDistance >= 28) tricks.push('BIG AIR');
    if (this.airPeakHeight >= 11) tricks.push('SKY HIGH');
    this.activeTricks = tricks;
  }

  /** Begin a flight: reset live air bookkeeping and adopt the nose attitude. */
  private enterAirborne(vFPre: number): void {
    this.airState = 'airborne';
    this.launchHoldTimer = 0;
    this.landingHoldTimer = 0;
    this.airTime = 0;
    this.airDistance = 0;
    this.airPeakHeight = Math.max(0, this.pos.y - this.groundY);
    this.airCumPitch = 0;
    this.airCumRoll = 0;
    this.airCumYaw = 0;
    this.activeTricks.length = 0;
    this.airPitch = clamp(-Math.atan2(this.vy, Math.max(Math.abs(vFPre), 8)) * 0.55, -0.45, 0.28);
    this.airPitchVel = 0;
    this.airRoll = 0;
    this.airRollVel = 0;
  }

  /** Clear live flight/trick state (does not touch last-flight diagnostics). */
  private clearLiveAir(): void {
    this.airTime = 0;
    this.airDistance = 0;
    this.airPeakHeight = 0;
    this.airPitch = 0;
    this.airPitchVel = 0;
    this.airRoll = 0;
    this.airRollVel = 0;
    this.airCumPitch = 0;
    this.airCumRoll = 0;
    this.airCumYaw = 0;
    this.activeTricks.length = 0;
  }

  /** Full vertical-state reset used by reset(), teleports and vehicle swaps. */
  private resetAirState(): void {
    this.airState = 'grounded';
    this.airborne = false;
    this.launchHoldTimer = 0;
    this.landingHoldTimer = 0;
    this.clearLiveAir();
    this.lastAirTime = 0;
    this.lastAirDistance = 0;
    this.lastLandingVy = 0;
    this.lastLandingScrub = 0;
  }

  /**
   * Exactly one touchdown handler per flight: vy damping, speed scrub,
   * suspension compression, chip damage, stunt resolution and camera hook.
   */
  private finishLanding(landingVy: number): void {
    const airTime = this.airTime;
    const airDistance = this.airDistance;
    const airPeakHeight = this.airPeakHeight;
    const vy = Number.isFinite(landingVy) ? landingVy : 0;
    this.lastLandingVy = vy;
    if (airTime + 1e-9 >= JUMP_MIN_AIR_TIME) {
      this.lastAirTime = airTime;
      this.lastAirDistance = airDistance;
    }
    this.airState = 'landing';
    this.landingHoldTimer = LANDING_STATE_HOLD;
    this.launchHoldTimer = 0;
    this.airborne = false;

    /* Touchdown damping keeps its long-standing 0.1 factor; speed scrub is a
     * single horizontal scale applied once per flight. */
    if (this.vy < 0) this.vy *= LANDING_VY_DAMPING;
    const scrub = landingScrub(vy);
    this.lastLandingScrub = scrub;
    if (scrub > 0) {
      const scale = 1 - scrub;
      this.vel.x *= scale;
      this.vel.z *= scale;
    }
    this.yawRate *= 0.72;

    /* No landing FX/damage/score while wrecked or respawn-invulnerable. */
    const suppressed = this.wrecked || this.isInvulnerable();
    if (!suppressed) {
      const comp = landingCompression(vy);
      if (comp > 0) {
        /* Visual suspension compression into the existing jolt/heave springs. */
        this.joltPitchVel = clamp(this.joltPitchVel + comp * 0.18, -9, 9);
        this.suspHeaveVel -= comp * 0.032;
      }
      if (!this.serverDamage) {
        const loss = landingChipDamage(this.spec.maxHp, this.hp, vy);
        if (loss > 0) {
          this.hp = Math.max(this.spec.maxHp * LANDING_CHIP_FLOOR_HP_FRAC, this.hp - loss);
          this.applyDamageVisual();
        }
      }
      this.resolveLanding({ airTime, airDistance, airPeakHeight, landingVy: vy });
      if (!this.wrecked && vy < 0) this.onLanding?.(vy, airTime, airDistance);
    }
    this.clearLiveAir();
  }

  /** Score jump distance/tricks and reward boost on clean landing. */
  private resolveLanding(flight: {
    airTime: number;
    airDistance: number;
    airPeakHeight: number;
    landingVy: number;
  }): void {
    const { airTime, airDistance, airPeakHeight, landingVy } = flight;
    if (airTime + 1e-9 < 0.42 || airDistance < 8) return;

    const wrapErr = (a: number): number => {
      let r = a % (Math.PI * 2);
      if (r > Math.PI) r -= Math.PI * 2;
      if (r < -Math.PI) r += Math.PI * 2;
      return Math.abs(r);
    };
    const pitchErr = wrapErr(this.airPitch);
    const rollErr = wrapErr(this.airRoll);
    const badLanding = pitchErr > 1.05 || rollErr > 1.15;
    const cleanLanding = pitchErr < 0.42 && rollErr < 0.42;

    if (airDistance > this.bestJumpM) this.bestJumpM = airDistance;

    if (badLanding && !this.wrecked) {
      const impact = clamp(Math.abs(landingVy) * 0.45 + (pitchErr + rollErr) * 5, 4, 22);
      if (!this.serverDamage) {
        this.hp = Math.max(
          0,
          this.hp - impact * 0.7 * this.spec.damageTaken * SOLO_IMPACT_SCALE,
        );
        this.zoneDamage.front = clamp(this.zoneDamage.front + 0.08, 0, 1);
        this.zoneDamage.engine = clamp(this.zoneDamage.engine + 0.06, 0, 1);
        this.applyDamageVisual();
        if (this.hp <= 0) this.wreck('crash');
      }
      this.stuntCombo = 1;
      this.stuntComboTimer = 0;
      this.lastStunt = {
        label: 'ROUGH LANDING',
        detail: `${Math.round(airDistance)}m · ${airTime.toFixed(1)}s`,
        points: 0,
        tier: 'fail',
      };
      this.stuntEventId++;
      this.onCrash?.(clamp(impact / 24, 0.2, 0.65), 'rock');
    } else {
      const basePts =
        Math.round(airDistance * 18 + airPeakHeight * 55 + this.activeTricks.length * 420) +
        (cleanLanding ? 250 : 0);
      const pts = Math.round(basePts * this.stuntCombo);
      this.stuntScore += pts;
      this.stuntCombo = Math.min(10, this.stuntCombo + 1);
      this.stuntComboTimer = 1;
      // Reward landed airtime tricks with nitro boost refill!
      this.boost = Math.min(1, this.boost + clamp(0.18 + this.activeTricks.length * 0.14, 0.18, 0.55));
      const headline =
        this.activeTricks.length > 0
          ? this.activeTricks[0]
          : cleanLanding
            ? 'PERFECT LANDING'
            : 'AIRTIME';
      this.lastStunt = {
        label: headline,
        detail: `${Math.round(airDistance)}m · ${airTime.toFixed(1)}s${cleanLanding ? ' · +BOOST' : ''}`,
        points: pts,
        tier: pts >= 2200 ? 'epic' : pts >= 900 ? 'great' : 'normal',
      };
      this.stuntEventId++;
    }
  }

  private computeRpm(vF: number, ratio: number): number {
    const spec = this.spec;
    const wheelRps = Math.abs(vF) / (Math.PI * 2 * spec.wheelRadius);
    const raw = (wheelRps * ratio * spec.finalDrive * 60) / spec.redlineRpm;
    return clamp(raw, 0.12, 1);
  }

  /** Hard inelastic world boundary: stop perpendicular motion, slide along it. */
  private clampToWorld(): void {
    const limit = Math.max(50, this.world.size / 2 - 25);
    const soft = limit - 24;
    if (this.pos.x > soft) this.vel.x -= (this.pos.x - soft) * 0.25 * FIXED_STEP;
    else if (this.pos.x < -soft) this.vel.x += (-soft - this.pos.x) * 0.25 * FIXED_STEP;
    if (this.pos.z > soft) this.vel.z -= (this.pos.z - soft) * 0.25 * FIXED_STEP;
    else if (this.pos.z < -soft) this.vel.z += (-soft - this.pos.z) * 0.25 * FIXED_STEP;

    /* Last-resort safety net only: the visible barrier ring and its colliders
       stop the body first, so this never fires in normal play. It still
       reports a real inward normal and contact point (never nx = nz = 0). */
    if (this.pos.x > limit) {
      this.pos.x = limit;
      if (this.vel.x > 0) {
        const impact = this.vel.x;
        this.vel.x = 0;
        this.boundaryCrash(impact, -1, 0, limit, this.pos.z);
      }
    } else if (this.pos.x < -limit) {
      this.pos.x = -limit;
      if (this.vel.x < 0) {
        const impact = -this.vel.x;
        this.vel.x = 0;
        this.boundaryCrash(impact, 1, 0, -limit, this.pos.z);
      }
    }
    if (this.pos.z > limit) {
      this.pos.z = limit;
      if (this.vel.z > 0) {
        const impact = this.vel.z;
        this.vel.z = 0;
        this.boundaryCrash(impact, 0, -1, this.pos.x, limit);
      }
    } else if (this.pos.z < -limit) {
      this.pos.z = -limit;
      if (this.vel.z < 0) {
        const impact = -this.vel.z;
        this.vel.z = 0;
        this.boundaryCrash(impact, 0, 1, this.pos.x, -limit);
      }
    }
  }

  private boundaryCrash(impact: number, nx: number, nz: number, cx: number, cz: number): void {
    if (impact <= 0.8) return;
    this.handleCrash(null, impact, 'boundary', cx, this.pos.y - 0.1, cz, nx, nz);
  }

  /* ---------------------------------------------------------------- */
  /* Collision solver (schema v2)                                      */
  /* ---------------------------------------------------------------- */

  /**
   * True when the vertical body span [pos.y - 0.95, pos.y + 0.85] overlaps
   * the collider's vertical span [yMin, yMax] (defaults to y..y+height).
   * Overhead arms, signs, billboard panels and bridge cap beams are ignored.
   */
  private overlapsVertical(c: Collider): boolean {
    // Shared RC-03 span rule: an airborne body clears a roof when its bottom
    // is above the collider top; a landing body overlaps and collides.
    const span = colliderVerticalSpan(c);
    return verticalSpansOverlap(
      this.pos.y,
      span.min,
      span.max,
      PLAYER_BODY_BOTTOM_EXTENT,
      PLAYER_BODY_TOP_EXTENT,
    );
  }

  /**
   * Deepest contact between the two body circles at the current pose and one
   * collider. Writes into deepestPen/Nx/Nz/Cx/Cz and returns true on contact.
   */
  private deepestBodyContact(c: Collider, fx: number, fz: number): boolean {
    const off = this.spec.bodyOffset;
    const br = this.spec.bodyRadius;
    const contact = this.contactScratch;
    let found = false;
    let bestPen = 0;
    let bestNx = 0;
    let bestNz = 0;
    let bestCx = 0;
    let bestCz = 0;
    for (let end = -1; end <= 1; end += 2) {
      const px = this.pos.x + fx * off * end;
      const pz = this.pos.z + fz * off * end;
      if (colliderCircleContact(px, pz, br, c, contact)) {
        if (!found || contact.penetration > bestPen) {
          found = true;
          bestPen = contact.penetration;
          bestNx = contact.nx;
          bestNz = contact.nz;
          bestCx = contact.cx;
          bestCz = contact.cz;
        }
      }
    }
    if (!found) return false;
    this.deepestPen = bestPen;
    this.deepestNx = bestNx;
    this.deepestNz = bestNz;
    this.deepestCx = bestCx;
    this.deepestCz = bestCz;
    return true;
  }

  /** Collider query around the current body pose (reach covers both circles). */
  private bodyReach(): number {
    return this.spec.bodyOffset + this.spec.bodyRadius + 0.6;
  }

  /** Contact standoff for a collider: rails hold the body a little further
   *  off their thin capsules so the car rests visibly beside the metal. */
  private contactSkin(c: Collider): number {
    const tag = c.tag;
    return tag === 'guardrail' || tag === 'rail' ? RAIL_CONTACT_SKIN : CONTACT_SKIN;
  }

  /**
   * Minimum distance from the capsule hull of the two body circles (the
   * segment between the circle centres, radius `bodyRadius`) to one collider
   * footprint, offset by (ox, oz). Distance to a convex shape is convex along
   * a segment, so a ternary search on the body axis finds the exact minimum.
   */
  private bodyHullDistance(c: Collider, fx: number, fz: number, ox: number, oz: number): number {
    const off = this.spec.bodyOffset;
    const bx = this.pos.x + ox;
    const bz = this.pos.z + oz;
    let lo = -off;
    let hi = off;
    for (let i = 0; i < 18; i++) {
      const third = (hi - lo) / 3;
      const m1 = lo + third;
      const m2 = hi - third;
      const d1 = colliderPointDistance(bx + fx * m1, bz + fz * m1, c);
      const d2 = colliderPointDistance(bx + fx * m2, bz + fz * m2, c);
      if (d1 < d2) hi = m2;
      else lo = m1;
    }
    const mid = (lo + hi) * 0.5;
    return colliderPointDistance(bx + fx * mid, bz + fz * mid, c);
  }

  /**
   * Degenerate depenetration: a collider sitting between the nose and tail
   * circles (or in the pinch zone between them) makes single-circle pushes
   * seesaw. Separate the whole body hull instead, along whichever of the
   * body axes (±lateral, ±longitudinal) needs the shortest translation.
   * Writes into the deepest* scratch and returns true when an escape exists.
   */
  private hullEscape(c: Collider, fx: number, fz: number): boolean {
    const rx = fz;
    const rz = -fx;
    const br = this.spec.bodyRadius;
    const dirsX = [rx, -rx, fx, -fx];
    const dirsZ = [rz, -rz, fz, -fz];
    let bestS = Infinity;
    let bestI = -1;
    for (let i = 0; i < 4; i++) {
      const ux = dirsX[i];
      const uz = dirsZ[i];
      const STEP = 0.1;
      const MAX = 24;
      let prev = 0;
      let clear = -1;
      for (let s = STEP; s <= MAX + 1e-6; s += STEP) {
        if (this.bodyHullDistance(c, fx, fz, ux * s, uz * s) >= br - 1e-4) {
          clear = s;
          break;
        }
        prev = s;
      }
      if (clear < 0) continue;
      let lo = prev;
      let hi = clear;
      for (let it = 0; it < 14; it++) {
        const mid = (lo + hi) * 0.5;
        if (this.bodyHullDistance(c, fx, fz, ux * mid, uz * mid) >= br - 1e-4) hi = mid;
        else lo = mid;
      }
      if (hi < bestS) {
        bestS = hi;
        bestI = i;
      }
    }
    if (bestI < 0) return false;
    this.deepestPen = bestS;
    this.deepestNx = dirsX[bestI];
    this.deepestNz = dirsZ[bestI];
    this.deepestCx = c.x;
    this.deepestCz = c.z;
    return true;
  }

  /**
   * Transport the player over one fixed step with continuous collision
   * detection: adaptive substeps capped at 0.25 m of travel, analytic sweeps
   * against collider shapes with relative velocity for moving colliders,
   * contact response at the time of impact, and sliding with the remaining
   * time. Ends with a deepest-first depenetration pass as a safety net.
   */
  private integrateCollision(h: number): void {
    this.statSubsteps = 0;
    this.statPasses = 0;
    this.statResidual = 0;
    let remaining = h;
    let guard = 0;
    while (remaining > 1e-9 && guard < COLLISION_SUBSTEP_CAP) {
      guard++;
      const speed = Math.hypot(this.vel.x, this.vel.z);
      let dt = remaining;
      if (speed * remaining > COLLISION_SUBSTEP) {
        dt = COLLISION_SUBSTEP / speed;
        const left = COLLISION_SUBSTEP_CAP - guard + 1;
        const minDt = remaining / left;
        if (dt < minDt) dt = minDt;
        if (dt > remaining) dt = remaining;
      }
      this.sweepStep(dt);
      this.statSubsteps++;
      remaining -= dt;
    }
    if (remaining > 1e-9) {
      // Runaway guard fallback: still cover the leftover time (never dropped).
      this.pos.x += this.vel.x * remaining;
      this.pos.z += this.vel.z * remaining;
      this.statSubsteps++;
    }
    this.resolveCollisions();
  }

  /**
   * Sweep-and-slide for `dt` seconds using the current velocity. Finds the
   * earliest TOI among body circles vs collider footprints (relative velocity
   * for moving colliders), advances there, applies the contact response and
   * slides with whatever time remains.
   */
  private sweepStep(dt: number): void {
    let remaining = dt;
    for (let iter = 0; iter < SWEEP_SLIDE_ITERS && remaining > 1e-9; iter++) {
      const vx = this.vel.x;
      const vz = this.vel.z;
      if (Math.abs(vx) + Math.abs(vz) < 1e-7) break;
      const fx = Math.sin(this.yaw);
      const fz = Math.cos(this.yaw);
      const off = this.spec.bodyOffset;
      const br = this.spec.bodyRadius;
      const x0 = this.pos.x;
      const z0 = this.pos.z;
      const pad = off + br + 0.6;
      const ex = x0 + vx * remaining;
      const ez = z0 + vz * remaining;
      const list = this.sweepQuery(x0, z0, ex, ez, pad);
      let bestT = Infinity;
      let bestCol: Collider | null = null;
      let bestNx = 0;
      let bestNz = 0;
      let bestCx = 0;
      let bestCz = 0;
      const hit = this.sweepHit;
      this.statSweeps++;
      for (let i = 0; i < list.length; i++) {
        const c = list[i];
        if (!this.overlapsVertical(c)) continue;
        const cvx = typeof c.vx === 'number' && Number.isFinite(c.vx) ? c.vx : 0;
        const cvz = typeof c.vz === 'number' && Number.isFinite(c.vz) ? c.vz : 0;
        /* Relative displacement: sweeping the player by (v - cv) * remaining
           against the collider held at its current pose is exact for both
           bodies moving linearly over the substep. */
        const rdx = (vx - cvx) * remaining;
        const rdz = (vz - cvz) * remaining;
        for (let end = -1; end <= 1; end += 2) {
          const cx0 = x0 + fx * off * end;
          const cz0 = z0 + fz * off * end;
          if (sweepCircleCollider(cx0, cz0, rdx, rdz, br, c, hit)) {
            if (hit.t < bestT) {
              bestT = hit.t;
              bestCol = c;
              bestNx = hit.nx;
              bestNz = hit.nz;
              bestCx = hit.cx;
              bestCz = hit.cz;
            }
          }
        }
      }
      if (bestCol === null || bestT > 1) {
        this.pos.x = ex;
        this.pos.z = ez;
        return;
      }
      this.statSweepHits++;
      const tAdv = (bestT > 0 ? bestT : 0) * remaining;
      this.pos.x += vx * tAdv;
      this.pos.z += vz * tAdv;
      remaining -= tAdv;
      /* Exact contact at the impact pose (or the swept normal on a numerical
         graze): push out by penetration + skin, exchange momentum, crash. */
      let nx = bestNx;
      let nz = bestNz;
      const skin = this.contactSkin(bestCol);
      let push = skin;
      if (this.deepestBodyContact(bestCol, fx, fz)) {
        if (this.deepestPen > 0) {
          nx = this.deepestNx;
          nz = this.deepestNz;
          push = this.deepestPen + skin;
          bestCx = this.deepestCx;
          bestCz = this.deepestCz;
        }
      }
      this.applySolidContact(bestCol, nx, nz, push, bestCx, bestCz);
      if (remaining <= 1e-8) return;
    }
    if (remaining > 1e-9) {
      this.pos.x += this.vel.x * remaining;
      this.pos.z += this.vel.z * remaining;
    }
  }

  /** Broadphase for a swept body move; falls back to queryNear when needed. */
  private sweepQuery(x0: number, z0: number, x1: number, z1: number, radius: number): Collider[] {
    const worlds = this.colliders;
    if (worlds.querySwept) {
      return worlds.querySwept(x0, z0, x1, z1, radius, this.sweepScratch);
    }
    const mx = (x0 + x1) * 0.5;
    const mz = (z0 + z1) * 0.5;
    const half = Math.hypot(x1 - x0, z1 - z0) * 0.5;
    return worlds.queryNear(mx, mz, radius + half, this.sweepScratch);
  }

  /**
   * Deepest-first depenetration safety net: up to COLLISION_PASSES passes,
   * one contact per pass, re-querying after each push so pile-ups converge.
   * Each collider is tested against both body circles; a collider that
   * touches both circles with opposing normals (or slips into the pinch zone
   * between them) is separated along the body hull so singles cannot seesaw.
   */
  private resolveCollisions(): void {
    const fx = Math.sin(this.yaw);
    const fz = Math.cos(this.yaw);
    const off = this.spec.bodyOffset;
    const br = this.spec.bodyRadius;
    let residual = 0;
    let passes = 0;
    for (let pass = 0; pass < COLLISION_PASSES; pass++) {
      passes = pass + 1;
      const list = this.colliders.queryNear(
        this.pos.x,
        this.pos.z,
        this.bodyReach(),
        this.colliderScratch,
      );
      /* Circle centres only move when a push is applied (one per pass). */
      const fpx = this.pos.x + fx * off;
      const fpz = this.pos.z + fz * off;
      const rpx = this.pos.x - fx * off;
      const rpz = this.pos.z - fz * off;
      let best: Collider | null = null;
      let bestPen = 0;
      let bestNx = 0;
      let bestNz = 0;
      let bestCx = 0;
      let bestCz = 0;
      for (let i = 0; i < list.length; i++) {
        const c = list[i];
        if (!this.overlapsVertical(c)) continue;
        let pen = 0;
        let nx = 0;
        let nz = 0;
        let cx = 0;
        let cz = 0;
        let hits = 0;
        if (colliderCircleContact(fpx, fpz, br, c, this.contactScratch)) {
          pen = this.contactScratch.penetration;
          nx = this.contactScratch.nx;
          nz = this.contactScratch.nz;
          cx = this.contactScratch.cx;
          cz = this.contactScratch.cz;
          hits |= 1;
        }
        let rPen = 0;
        let rNx = 0;
        let rNz = 0;
        let rCx = 0;
        let rCz = 0;
        if (colliderCircleContact(rpx, rpz, br, c, this.contactScratch)) {
          rPen = this.contactScratch.penetration;
          rNx = this.contactScratch.nx;
          rNz = this.contactScratch.nz;
          rCx = this.contactScratch.cx;
          rCz = this.contactScratch.cz;
          hits |= 2;
        }
        let degenerate = false;
        if (hits === 3) {
          if (nx * rNx + nz * rNz < -0.1) degenerate = true;
          else if (rPen > pen) {
            pen = rPen;
            nx = rNx;
            nz = rNz;
            cx = rCx;
            cz = rCz;
          }
        } else if (hits === 2) {
          pen = rPen;
          nx = rNx;
          nz = rNz;
          cx = rCx;
          cz = rCz;
        } else if (hits === 0) {
          /* Pinch zone: a small collider sitting between the circles can miss
             both of them while still overlapping the body hull. */
          if (colliderPointDistance(this.pos.x, this.pos.z, c) < br) degenerate = true;
          else continue;
        }
        if (degenerate) {
          if (!this.hullEscape(c, fx, fz)) continue;
          pen = this.deepestPen;
          nx = this.deepestNx;
          nz = this.deepestNz;
          cx = this.deepestCx;
          cz = this.deepestCz;
        }
        if (pen > bestPen) {
          best = c;
          bestPen = pen;
          bestNx = nx;
          bestNz = nz;
          bestCx = cx;
          bestCz = cz;
        }
      }
      if (best === null || bestPen <= 1e-6) {
        residual = 0;
        break;
      }
      residual = bestPen;
      this.applySolidContact(
        best,
        bestNx,
        bestNz,
        bestPen + this.contactSkin(best),
        bestCx,
        bestCz,
      );
    }
    this.statResidual = residual;
    if (passes > this.statPasses) this.statPasses = passes;
  }

  /** QA/debug: physics-solver counters for the last frame. */
  getPhysicsStats(): {
    accumulator: number;
    accumulatorExhausted: boolean;
    maxSubsteps: number;
    substeps: number;
    fixedSteps: number;
    sweeps: number;
    sweepHits: number;
    passes: number;
    residual: number;
    velocity: [number, number];
    renderPosition: [number, number, number];
    renderYaw: number;
    yawRate: number;
    frontSlip: number;
    rearSlip: number;
    frontWeight: number;
    handbrakeBlend: number;
    downforce: number;
  } {
    return {
      accumulator: this.accumulator,
      accumulatorExhausted: this.accumulatorExhausted,
      maxSubsteps: MAX_SUBSTEPS,
      substeps: this.statSubsteps,
      fixedSteps: this.statFixedSteps,
      sweeps: this.statSweeps,
      sweepHits: this.statSweepHits,
      passes: this.statPasses,
      residual: this.statResidual,
      velocity: [this.vel.x, this.vel.z],
      renderPosition: [this.renderPos.x, this.renderPos.y, this.renderPos.z],
      renderYaw: this.renderYaw,
      yawRate: this.yawRate,
      frontSlip: this.alphaF,
      rearSlip: this.alphaR,
      frontWeight: this.frontWeight,
      handbrakeBlend: this.handbrakeBlend,
      downforce: this.downforceNow,
    };
  }

  /**
   * QA/debug: body footprint in world space — nose/tail circle centres, the
   * two circle radius, and the axis-aligned bounding box of the body.
   */
  getBodyFootprint(): {
    x: number;
    z: number;
    yaw: number;
    frontX: number;
    frontZ: number;
    rearX: number;
    rearZ: number;
    bodyOffset: number;
    bodyRadius: number;
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
  } {
    const fx = Math.sin(this.yaw);
    const fz = Math.cos(this.yaw);
    const off = this.spec.bodyOffset;
    const br = this.spec.bodyRadius;
    const frontX = this.pos.x + fx * off;
    const frontZ = this.pos.z + fz * off;
    const rearX = this.pos.x - fx * off;
    const rearZ = this.pos.z - fz * off;
    const b = this.boundsScratch;
    const front: Collider = {
      x: frontX,
      z: frontZ,
      y: 0,
      radius: br,
      height: 1,
      kind: 'pole',
    };
    colliderBounds(front, b);
    let minX = b.minX;
    let maxX = b.maxX;
    let minZ = b.minZ;
    let maxZ = b.maxZ;
    front.x = rearX;
    front.z = rearZ;
    colliderBounds(front, b);
    if (b.minX < minX) minX = b.minX;
    if (b.maxX > maxX) maxX = b.maxX;
    if (b.minZ < minZ) minZ = b.minZ;
    if (b.maxZ > maxZ) maxZ = b.maxZ;
    return {
      x: this.pos.x,
      z: this.pos.z,
      yaw: this.yaw,
      frontX,
      frontZ,
      rearX,
      rearZ,
      bodyOffset: off,
      bodyRadius: br,
      minX,
      maxX,
      minZ,
      maxZ,
    };
  }

  /**
   * QA/debug: pose + velocity injection for deterministic sweep stress tests
   * (does not touch HP or damage state). Intended for `__HD__` hooks only.
   */
  debugSetMotion(vx: number, vz: number): void {
    this.vel.set(finite(vx, 0), 0, finite(vz, 0));
    this.latFyF = 0;
    this.latFyR = 0;
    this.alphaF = 0;
    this.alphaR = 0;
    this.axleUseF = 0;
    this.axleUseR = 0;
    this.loadTransfer = 0;
    this.handbrakeBlend = 0;
    this.prevPos.copy(this.pos);
    this.prevYaw = this.yaw;
    this.renderPos.copy(this.pos);
    this.renderYaw = this.yaw;
  }

  /** Push out, exchange momentum, apply crash response and feedback. */
  private applySolidContact(
    c: Collider,
    nx: number,
    nz: number,
    push: number,
    cx: number,
    cz: number,
  ): boolean {
    this.pos.x += nx * push;
    this.pos.z += nz * push;

    const cvx = typeof c.vx === 'number' && Number.isFinite(c.vx) ? c.vx : 0;
    const cvz = typeof c.vz === 'number' && Number.isFinite(c.vz) ? c.vz : 0;
    const rvn = (this.vel.x - cvx) * nx + (this.vel.z - cvz) * nz;
    if (rvn >= -0.05) return true;
    const impact = -rvn;

    const kind: ImpactKind = c.kind;
    const fx = Math.sin(this.yaw);
    const fz = Math.cos(this.yaw);
    const rxv = Math.cos(this.yaw);
    const rzv = -Math.sin(this.yaw);
    const nf = nx * fx + nz * fz;
    const nr = nx * rxv + nz * rzv;
    /* Impulse at the contact point: positive rotates the nose right. */
    const torque = (cz - this.pos.z) * nx - (cx - this.pos.x) * nz;
    let hold = 0;

    if (kind === 'traffic') {
      const intensity = clamp(impact / 28, 0, 1);
      const colYaw = typeof c.yaw === 'number' ? c.yaw : NaN;
      const oncoming = Number.isFinite(colYaw) && Math.cos(colYaw - this.yaw) < -0.25;
      let yawKick = 0;

      if (Math.abs(nf) >= Math.abs(nr)) {
        if (nf > 0) {
          /* Rear-ended: the car behind transfers momentum and shoves us
             forward. Keep rolling; only a short jolt on the wheel. */
          const shove = Math.min(impact * TRAFFIC_REAR_SHOVE, TRAFFIC_REAR_SHOVE_MAX);
          this.vel.x += fx * shove;
          this.vel.z += fz * shove;
          yawKick = torque * clamp(impact * 0.035, 0, 0.9);
          if (impact >= 2) {
            hold = TRAFFIC_HOLD_REAR * clamp(impact / 10, 0.4, 1);
          }
        } else if (oncoming) {
          /* Head-on: crush the closing speed, rebound a little, scrub the
             tangent. The car is thrown back rather than switched off. */
          const vn = this.vel.x * nx + this.vel.z * nz;
          const vtX = this.vel.x - nx * vn;
          const vtZ = this.vel.z - nz * vn;
          const cvn = cvx * nx + cvz * nz;
          const back = Math.min(
            cvn + TRAFFIC_HEADON_RESTITUTION * impact,
            TRAFFIC_HEADON_BACK_MAX,
          );
          const keep = 1 - (1 - TRAFFIC_HEADON_KEEP) * clamp(impact / 30, 0, 1);
          this.vel.x = nx * back + vtX * keep;
          this.vel.z = nz * back + vtZ * keep;
          yawKick = torque * clamp(impact * 0.02, 0, TRAFFIC_YAW_MAX);
          if (impact >= 2) {
            hold = TRAFFIC_HOLD_HEADON_MIN + TRAFFIC_HOLD_HEADON_MAX * intensity;
          }
        } else {
          /* Ran into the back of a car ahead: inelastic in the normal
             direction, so we leave at the struck car's speed minus a small
             rebound instead of stopping dead. Never leave faster than the
             car ahead (a stopped car stops us); tangent slides around it. */
          const vn = this.vel.x * nx + this.vel.z * nz;
          const vtX = this.vel.x - nx * vn;
          const vtZ = this.vel.z - nz * vn;
          const cvn = cvx * nx + cvz * nz;
          const outN = Math.min(cvn + TRAFFIC_FRONT_RESTITUTION * impact, 0);
          const keep = 1 - (1 - TRAFFIC_FRONT_KEEP) * clamp(impact / 24, 0, 1);
          this.vel.x = nx * outN + vtX * keep;
          this.vel.z = nz * outN + vtZ * keep;
          yawKick = torque * clamp(impact * 0.022, 0, TRAFFIC_YAW_MAX * 0.8);
          if (impact >= 1.5) {
            hold = TRAFFIC_HOLD_FRONT_MIN + TRAFFIC_HOLD_FRONT_MAX * intensity;
          }
        }
      } else {
        /* Side swipe: keep the forward roll, get shoved sideways away from
           the other car and lose a little speed to contact friction. The
           normal impulse cancels the closing speed and adds restitution, so
           the car is genuinely pushed clear instead of continuing to grind
           into the other door. */
        const keep = 1 - (1 - TRAFFIC_SIDE_KEEP) * clamp(impact / 16, 0, 1);
        this.vel.x *= keep;
        this.vel.z *= keep;
        const shove =
          impact * (1 + TRAFFIC_SIDE_RESTITUTION) +
          Math.min(impact * TRAFFIC_SIDE_EXTRA, TRAFFIC_SIDE_EXTRA_MAX);
        this.vel.x += nx * shove;
        this.vel.z += nz * shove;
        yawKick = torque * clamp(impact * 0.05, 0, TRAFFIC_YAW_MAX);
        if (impact >= 2) {
          hold = TRAFFIC_HOLD_SIDE * clamp(impact / 10, 0.4, 1);
        }
      }

      if (yawKick !== 0) {
        this.impactYawRate = clamp(
          this.impactYawRate + yawKick,
          -TRAFFIC_YAW_MAX,
          TRAFFIC_YAW_MAX,
        );
      }
      this.handleCrash(c, impact, kind, cx, this.pos.y - 0.12, cz, nx, nz, hold);
      return true;
    }

    // Static obstacles keep the lossy inelastic response: they do not move.
    const vn = this.vel.x * nx + this.vel.z * nz;
    if (vn >= 0) return true;
    this.vel.x -= nx * vn;
    this.vel.z -= nz * vn;

    const tag = c.tag ?? kind;
    const response =
      tag === 'guardrail' || tag === 'rail'
        ? RAIL_RESPONSE
        : tag === 'boundary'
          ? CRASH_RESPONSE.boundary
          : CRASH_RESPONSE[kind] ?? CRASH_RESPONSE.tree;
    const loss = clamp(impact / response.refSpeed, 0, 1) * response.loss;
    const keep = 1 - loss * CRASH_TANGENT_KEEP;
    this.vel.x *= keep;
    this.vel.z *= keep;

    // Small, capped yaw kick away from the obstacle (never a spin).
    const sideSign = nr >= 0 ? 1 : -1;
    const kick =
      clamp(impact * 0.006, 0, CRASH_MAX_YAW_KICK) * (0.6 + response.loss) * -sideSign;
    this.yawRate = clamp(this.yawRate + kick, -this.spec.maxYawRate, this.spec.maxYawRate);

    this.handleCrash(c, impact, kind, cx, this.pos.y - 0.12, cz, nx, nz);
    return true;
  }

  private wreck(cause: string): void {
    if (this.wrecked) return;
    this.hp = 0;
    this.wrecked = true;
    this.wreckCause = cause;
    this.leakRateNow = 0;
    this.boosting = false;
    this.boostLocked = true;
    this.impactYawRate = 0;
    this.drifting = false;
    this.applyDamageVisual(true);
    // Immediate engine fire burst so the wreck reads before the overlay opens.
    for (let i = 0; i < 10; i++) this.spawnEngineFire();
    this.syncTelemetry();
    this.onWreck?.(cause);
  }

  private pruneCrashIds(now: number): void {
    for (const [id, t] of this.crashIdCooldowns) {
      if (now - t > CRASH_COOLDOWN * 8) this.crashIdCooldowns.delete(id);
    }
  }

  private handleCrash(
    collider: Collider | null,
    impact: number,
    kind: ImpactKind,
    cx: number,
    cy: number,
    cz: number,
    nx: number,
    nz: number,
    holdOverride?: number,
  ): void {
    const now = this.time;
    if (collider) {
      /* Moving colliders carry a stable `id`; keying the cooldown on it makes
         a double hit across two substeps/frames count once even when a world
         hands out fresh wrapper objects. Static objects fall back to weak
         identity. */
      const id = collider.id;
      if (id !== undefined) {
        const last = this.crashIdCooldowns.get(id) ?? -100;
        if (now - last < CRASH_COOLDOWN) return;
        this.crashIdCooldowns.set(id, now);
        if (this.crashIdCooldowns.size > 128) this.pruneCrashIds(now);
      } else {
        const last = this.crashCooldowns.get(collider) ?? -100;
        if (now - last < CRASH_COOLDOWN) return;
        this.crashCooldowns.set(collider, now);
      }
    } else {
      if (now - this.lastBoundaryCrash < CRASH_COOLDOWN) return;
      this.lastBoundaryCrash = now;
    }

    const damageKind = mapDamageKind(collider?.tag, kind);
    const fx = Math.sin(this.yaw);
    const fz = Math.cos(this.yaw);
    const rx = Math.cos(this.yaw);
    const rz = -Math.sin(this.yaw);
    const dx = cx - this.pos.x;
    const dz = cz - this.pos.z;
    const localLong = dx * fx + dz * fz;
    const localLat = dx * rx + dz * rz;
    const halfWidth = Math.max(0.7, this.spec.track / 2);
    const direction: ImpactDirection = directionFromLocalContact(localLat, localLong, 1.1, halfWidth);
    const otherMass =
      damageKind === 'traffic'
        ? typeof collider?.mass === 'number' && collider.mass > 0
          ? collider.mass
          : 1280
        : this.spec.mass;
    const invulnerable = this.isInvulnerable();
    const result = computeImpactDamage({
      closingSpeed: impact,
      ownMass: this.spec.mass,
      otherMass,
      colliderKind: damageKind,
      direction,
      invulnerable,
    });
    // Solo play eases the shared (multiplayer-tuned) impact loss; the MP host
    // keeps the raw server-authoritative figure so races stay balanced.
    const hpLoss =
      result.hpLoss * this.spec.damageTaken * (this.serverDamage ? 1 : SOLO_IMPACT_SCALE);
    const intensity = clamp(impact / 28, 0, 1);

    if (holdOverride !== undefined) {
      if (holdOverride > this.crashHold) this.crashHold = holdOverride;
    } else if (impact >= CRASH_HOLD_IMPACT_FLOOR) {
      const hold = CRASH_HOLD_MIN + CRASH_HOLD_MAX * intensity;
      if (hold > this.crashHold) this.crashHold = hold;
    }

    if (this.probeActive) {
      this.probeHpLoss = hpLoss;
      this.probeDirection = direction;
    }
    let fatalHit = false;
    if (hpLoss > 0) {
      if (Math.abs(localLat) > 0.08) this.damageSide = localLat >= 0 ? 1 : -1;
      const zAmt = clamp(hpLoss / Math.max(25, this.spec.maxHp * 0.45), 0.02, 0.45);
      if (direction === 'front' || direction === 'front-corner') {
        this.zoneDamage.front = clamp(this.zoneDamage.front + zAmt, 0, 1);
        this.zoneDamage.engine = clamp(this.zoneDamage.engine + zAmt * 0.75, 0, 1);
      } else if (direction === 'rear' || direction === 'rear-corner') {
        this.zoneDamage.rear = clamp(this.zoneDamage.rear + zAmt, 0, 1);
      } else if (localLat >= 0) {
        this.zoneDamage.right = clamp(this.zoneDamage.right + zAmt, 0, 1);
      } else {
        this.zoneDamage.left = clamp(this.zoneDamage.left + zAmt, 0, 1);
      }
      // W22 multiplayer: HP is server-authoritative; local impacts only feed
      // physical response/FX (QA collision probes still run local damage math).
      if (!this.serverDamage || this.probeActive) {
        this.hp = Math.max(0, this.hp - hpLoss);
        this.applyDamageVisual();
        if (this.hp <= 0 && !this.probeActive) fatalHit = true;
      }
    }

    /* Fire the impact event before the fatal wreck handoff: a wrecked car
     * still lets the crash audio/HUD react to the blow that killed it, while
     * later contacts on the already-wrecked shell stay silent. */
    if (!this.probeActive && !this.wrecked) {
      this.onCrash?.(intensity, kind);
      this.onImpact?.({
        kind: collider?.tag ?? kind,
        colliderId: collider?.id,
        closingSpeed: impact,
        intensity,
        hpLoss,
        direction,
        x: cx,
        y: cy,
        z: cz,
        nx,
        nz,
      });
    }

    // Body jolt (spring settles quickly; no upward hop of the chassis).
    const frontal = -(nx * fx + nz * fz);
    const side = nx * rx + nz * rz;
    this.joltPitchVel += intensity * (1.1 + 2.4 * frontal);
    this.joltRollVel += -side * intensity * 2.6;
    this.joltPitchVel = clamp(this.joltPitchVel, -9, 9);
    this.joltRollVel = clamp(this.joltRollVel, -9, 9);

    this.spawnCrashBurst(cx, cy, cz, intensity, kind, nx, nz);
    if (fatalHit) this.wreck(damageKind);
  }

  private applyDamageVisual(force = false): void {
    const next = damageFraction(this.hp, this.spec.maxHp);
    this.damage = next;
    if (!force && Math.abs(next - this.lastDamageVisual) < 0.002) return;
    this.lastDamageVisual = next;
    if (this.model) {
      this.model.setPaint(this.paintColor);
      this.model.setDamage(next);
    } else {
      this.paintMat.color.copy(this.fallbackPaintBase).multiplyScalar(1 - 0.38 * next);
      this.paintMat.roughness = 0.26 + 0.45 * next;
    }
  }

  private sampleWheels(x: number, z: number, yaw: number): number {
    const spec = this.spec;
    const fx = Math.sin(yaw);
    const fz = Math.cos(yaw);
    const rx = Math.cos(yaw);
    const rz = -Math.sin(yaw);
    let sum = 0;
    for (let i = 0; i < 4; i++) {
      const lx = (i % 2 === 0 ? -1 : 1) * (spec.track / 2);
      const lz = (i < 2 ? 1 : -1) * (spec.wheelbase / 2);
      const wx = x + rx * lx + fx * lz;
      const wz = z + rz * lx + fz * lz;
      const gy = this.world.heightAt(wx, wz);
      this.wheelGroundY[i] = gy;
      this.wheelWorld[i].set(wx, gy + spec.wheelRadius, wz);
      sum += gy;
    }
    return sum / 4;
  }

  private syncTelemetry(): void {
    const t = this.telemetry;
    const maxHp = this.spec.maxHp;
    const stage = stageFor(this.hp, maxHp);
    t.damage = damageFraction(this.hp, maxHp);
    t.position.copy(this.renderPos);
    t.quaternion.copy(this.group.quaternion);
    t.forward.set(Math.sin(this.renderYaw), 0, Math.cos(this.renderYaw));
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
    t.vehicleId = this.spec.id;
    t.hp = this.hp;
    t.maxHp = maxHp;
    t.damageStage = stage;
    t.wrecked = this.wrecked;
    t.leakRate = this.leakRateNow;
    t.speedCapKph = this.getSpeedCapKph();
    t.steerAngle = this.steerAngle;
    t.throttleInput = this.lastThrottleInput;
    t.brakeInput = this.lastBrakeInput;
    t.invulnSeconds = this.getInvulnSeconds();
    t.gLat = this.gLatNow;
    t.gLong = this.gLongNow;
    t.turboPsi = this.turboPsi;
    t.brakeTemp = this.brakeTemp;
    t.driftAngleDeg = this.driftAngleDeg;
    t.absActive = this.absActive;
    t.tcsActive = this.tcsActive;
    t.escActive = this.escActive;
    t.zoneDamage = this.zoneDamage;
    t.onRamp = this.lastOnRamp;
    t.airState = this.airState;
    t.airTime = this.airTime;
    t.airDistance = this.airDistance;
    t.airPeakHeight = this.airPeakHeight;
    t.lastAirTime = this.lastAirTime;
    t.lastAirDistance = this.lastAirDistance;
    t.lastLandingVy = this.lastLandingVy;
    t.lastLandingScrub = this.lastLandingScrub;
    t.stuntScore = this.stuntScore;
    t.stuntCombo = this.stuntCombo;
    t.stuntComboTimer = this.stuntComboTimer;
    t.activeTricks = this.activeTricks;
    t.lastStunt = this.lastStunt;
    t.stuntEventId = this.stuntEventId;
    t.biome = this.biomeNow;
    t.bestJumpM = this.bestJumpM;
  }

  /* ---------------------------------------------------------------- */
  /* Visual sync                                                      */
  /* ---------------------------------------------------------------- */

  private updateVisuals(dt: number, controls: CarControls): void {
    const avgGround = this.sampleWheels(this.renderPos.x, this.renderPos.z, this.renderYaw);
    this.groundY = avgGround;

    this.group.position.copy(this.renderPos);
    this.group.rotation.set(0, this.renderYaw, 0);

    const fx = Math.sin(this.renderYaw);
    const fz = Math.cos(this.renderYaw);
    const vF = this.vel.x * fx + this.vel.z * fz;
    const speed = Math.hypot(this.vel.x, this.vel.z);

    /* Wheels: spin, steer, per-wheel terrain contact. */
    this.wheelSpin += (vF / this.spec.wheelRadius) * dt;
    const rearLocked = controls.handbrake && Math.abs(vF) > 1;
    if (!rearLocked) this.rearSpin += (vF / this.spec.wheelRadius) * dt;
    const radius = this.model ? this.visualWheelRadius : this.spec.wheelRadius;
    for (let i = 0; i < 4; i++) {
      const pivot = this.wheelPivots[i];
      pivot.position.y = clamp(
        this.wheelGroundY[i] + radius - this.renderPos.y,
        -0.38,
        0.06,
      );
      pivot.rotation.y = i < 2 ? this.steerAngle : 0;
      this.wheelSpins[i].rotation.x = i < 2 ? this.wheelSpin : this.rearSpin;
    }

    /* Body pitch / roll / heave: terrain + weight transfer + crash jolt. */
    const frontH = (this.wheelGroundY[0] + this.wheelGroundY[1]) * 0.5;
    const rearH = (this.wheelGroundY[2] + this.wheelGroundY[3]) * 0.5;
    const leftH = (this.wheelGroundY[0] + this.wheelGroundY[2]) * 0.5;
    const rightH = (this.wheelGroundY[1] + this.wheelGroundY[3]) * 0.5;
    let pitchTarget = Math.atan2(rearH - frontH, this.spec.wheelbase);
    let rollTarget = Math.atan2(rightH - leftH, this.spec.track);

    if (this.airborne) {
      pitchTarget = this.airPitch;
      rollTarget = this.airRoll;
    } else {
      const brake = clamp(controls.brake, 0, 1);
      const throttle = clamp(controls.throttle, 0, 1);
      const inputBias =
        brake > 0.05 ? 0.014 * clamp(speed / 30, 0, 1) : throttle > 0.05 ? -0.01 * clamp(speed / 30, 0, 1) : 0;
      pitchTarget += this.suspPitch + inputBias;
      rollTarget += this.suspRoll;
      pitchTarget = clamp(pitchTarget, -0.34, 0.34);
      rollTarget = clamp(rollTarget, -0.18, 0.18);
    }
    // Frame-rate independent smoothing; allow full flips/rolls when airborne.
    const k = dt > 0 ? 1 - Math.exp(-(this.airborne ? 18 : 8) * dt) : 1;
    if (this.airborne) {
      this.bodyPitch += (pitchTarget - this.bodyPitch) * k;
      this.bodyRoll += (rollTarget - this.bodyRoll) * k;
    } else {
      this.bodyPitch += (pitchTarget - this.bodyPitch) * k;
      this.bodyRoll += (rollTarget - this.bodyRoll) * k;
    }

    // Crash jolt spring-damper.
    if (dt > 0) {
      const jk = 130;
      const jd = 14;
      this.joltPitchVel += (-jk * this.joltPitch - jd * this.joltPitchVel) * dt;
      this.joltPitch += this.joltPitchVel * dt;
      this.joltRollVel += (-jk * this.joltRoll - jd * this.joltRollVel) * dt;
      this.joltRoll += this.joltRollVel * dt;
      this.joltPitch = clamp(this.joltPitch, -0.16, 0.16);
      this.joltRoll = clamp(this.joltRoll, -0.16, 0.16);
    }

    this.bodyPivot.rotation.x = this.bodyPitch + this.joltPitch;
    this.bodyPivot.rotation.z = this.bodyRoll + this.joltRoll;

    const restY = avgGround + this.spec.rideHeight - STATIC_SAG;
    const heaveTarget = clamp((this.pos.y - restY) * 0.5, -0.055, 0.055);
    this.bodyHeave += (heaveTarget - this.bodyHeave) * k;
    this.bodyPivot.position.y = this.bodyHeave + this.suspHeave;

    /* Lights + flames. Wrecked cars blink hazards; damaged lamps flicker. */
    const hazardOn = this.wrecked && Math.sin(this.time * Math.PI * 2 * 0.85) > 0;
    const braking = this.wrecked
      ? hazardOn
      : this.crashHold > 0 ||
        (controls.brake > 0.08 && vF > 0.5) ||
        (controls.throttle > 0.08 && vF < -0.5) ||
        (controls.handbrake && speed > 2);
    this.brakeMat.emissiveIntensity = braking ? 3.6 : 0.55;
    this.reverseMat.emissiveIntensity = this.gear === -1 ? 2.2 : 0;

    const brakeLevel = braking ? 1 : 0;
    if (this.model && brakeLevel !== this.lastBrakeLevel) {
      this.model.setBrakes(brakeLevel);
      this.lastBrakeLevel = brakeLevel;
    }
    const reversing = this.gear === -1;
    if (this.model && reversing !== this.lastReverse) {
      this.model.setReverse(reversing);
      this.lastReverse = reversing;
    }
    if (this.model && this.boosting !== this.lastBoostGlow) {
      this.model.setBoost(this.boosting);
      this.lastBoostGlow = this.boosting;
    }
    if (this.driverView) {
      this.model?.setSteerAngle(this.steerAngle);
      this.fallbackSteerWheel.rotation.z =
        -clamp(finite(this.steerAngle), -1, 1) * STEER_WHEEL_RATIO;
    }

    /* Damaged headlights stutter; healthy lamps track the night level. */
    const lampStage = stageFor(this.hp, this.spec.maxHp);
    if (
      this.night > 0.04 &&
      (lampStage === 'heavy' || lampStage === 'critical' || lampStage === 'wrecked')
    ) {
      const t = this.time * 31.7;
      const flick = Math.sin(t) * Math.sin(t * 0.47 + 1.3) > 0.05 ? 1 : 0.22;
      const level = this.night * flick * (lampStage === 'wrecked' ? 0.35 : 0.78);
      this.applyLamps(level);
    } else {
      this.applyLamps(this.night);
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

    /* Smoke, dust, sparks, debris: pooled point systems. */
    this.smokePoints = this.makePoints(this.smokeData, 0x9c9c9c);
    this.smokePos = this.smokePoints.geometry.getAttribute('position') as THREE.BufferAttribute;
    this.smokeSize = this.smokePoints.geometry.getAttribute('aSize') as THREE.BufferAttribute;
    this.smokeAlpha = this.smokePoints.geometry.getAttribute('aAlpha') as THREE.BufferAttribute;
    this.dustPoints = this.makePoints(this.dustData, 0xb79364);
    this.dustPos = this.dustPoints.geometry.getAttribute('position') as THREE.BufferAttribute;
    this.dustSize = this.dustPoints.geometry.getAttribute('aSize') as THREE.BufferAttribute;
    this.dustAlpha = this.dustPoints.geometry.getAttribute('aAlpha') as THREE.BufferAttribute;
    this.sparkPoints = this.makePoints(this.sparkData, 0xffb347, true);
    this.sparkPos = this.sparkPoints.geometry.getAttribute('position') as THREE.BufferAttribute;
    this.sparkSize = this.sparkPoints.geometry.getAttribute('aSize') as THREE.BufferAttribute;
    this.sparkAlpha = this.sparkPoints.geometry.getAttribute('aAlpha') as THREE.BufferAttribute;
    this.debrisPoints = this.makePoints(this.debrisData, 0x6e7278);
    this.debrisPos = this.debrisPoints.geometry.getAttribute('position') as THREE.BufferAttribute;
    this.debrisSize = this.debrisPoints.geometry.getAttribute('aSize') as THREE.BufferAttribute;
    this.debrisAlpha = this.debrisPoints.geometry.getAttribute('aAlpha') as THREE.BufferAttribute;
    this.firePoints = this.makePoints(this.fireData, 0xff7b2e, true);
    this.firePos = this.firePoints.geometry.getAttribute('position') as THREE.BufferAttribute;
    this.fireSize = this.firePoints.geometry.getAttribute('aSize') as THREE.BufferAttribute;
    this.fireAlpha = this.firePoints.geometry.getAttribute('aAlpha') as THREE.BufferAttribute;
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

  private makePoints(data: ParticleData, color: number, additive = false): THREE.Points {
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
    const points = new THREE.Points(geo, makeParticleMaterial(color, additive));
    points.frustumCulled = false;
    points.renderOrder = additive ? 3 : 2;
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
    const stage = stageFor(this.hp, this.spec.maxHp);
    const engineZone = clamp(this.zoneDamage.engine, 0, 1);
    const smokeRate = this.wrecked
      ? 24
      : stage === 'critical'
        ? 10 + 5 * engineZone
        : stage === 'heavy'
          ? 3.5 + 5.5 * engineZone
          : stage === 'moderate'
            ? 1.1 + 4 * engineZone
            : engineZone > 0.5
              ? (engineZone - 0.5) * 7
              : 0;
    if (dt > 0 && smokeRate > 0) {
      this.smokeIdleAccum += smokeRate * dt;
      while (this.smokeIdleAccum >= 1) {
        this.smokeIdleAccum -= 1;
        this.spawnEngineSmoke();
      }
    } else if (dt > 0) {
      this.smokeIdleAccum = 0;
    }
    /* Engine fire: critical cars burn (a wrecked engine bay burns hotter);
       wrecked cars are a fire/smoke cloud. */
    const fireRate = this.wrecked
      ? 17
      : stage === 'critical'
        ? 6.5 + 4 * engineZone
        : stage === 'heavy' && engineZone > 0.8
          ? (engineZone - 0.8) * 14
          : 0;
    if (dt > 0 && fireRate > 0) {
      this.fireAccum += fireRate * dt;
      while (this.fireAccum >= 1) {
        this.fireAccum -= 1;
        this.spawnEngineFire();
      }
    } else if (dt > 0) {
      this.fireAccum = 0;
    }
    /* Light/moderate damage throws the occasional wear spark off the body. */
    if (dt > 0 && !this.wrecked && speed > 4 && (stage === 'light' || stage === 'moderate')) {
      const sparkRate = stage === 'moderate' ? 1.8 : 0.6;
      this.sparkWearAccum += sparkRate * dt;
      while (this.sparkWearAccum >= 1) {
        this.sparkWearAccum -= 1;
        this.spawnWearSpark();
      }
    } else if (dt > 0) {
      this.sparkWearAccum = 0;
    }
    if (dt > 0 && grounded && speed > 3) {
      const offroad = this.surface !== 'asphalt';
      const hardBrake = controls.brake > 0.75 && speed > 16;
      const steering = Math.abs(controls.steer) > 0.1;
      const sliding = this.slip > 0.26 && (steering || this.slip > 0.55);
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
            this.spawnWheelParticle(this.smokeData, false);
          }
        }
      } else {
        const rate = clamp((speed - 4) * 1.5, 0, 46) + (slipping ? 18 : 0);
        this.dustAccum += rate * dt;
        while (this.dustAccum >= 1) {
          this.dustAccum -= 1;
          this.spawnWheelParticle(this.dustData, true);
        }
      }
    }

    this.integrateParticles(
      this.smokeData,
      this.smokePos,
      this.smokeSize,
      this.smokeAlpha,
      dt,
      2.2,
      1.3,
      0,
      1.8,
      0.42,
      1.3,
    );
    this.integrateParticles(
      this.dustData,
      this.dustPos,
      this.dustSize,
      this.dustAlpha,
      dt,
      1.5,
      0.25,
      0,
      1.8,
      0.38,
      1.3,
    );
    this.integrateParticles(
      this.sparkData,
      this.sparkPos,
      this.sparkSize,
      this.sparkAlpha,
      dt,
      1.4,
      0,
      -13,
      -0.65,
      1.0,
      0.85,
    );
    this.integrateParticles(
      this.debrisData,
      this.debrisPos,
      this.debrisSize,
      this.debrisAlpha,
      dt,
      0.5,
      0,
      -9.8,
      -0.25,
      0.95,
      0.6,
    );
    this.integrateParticles(
      this.fireData,
      this.firePos,
      this.fireSize,
      this.fireAlpha,
      dt,
      2.4,
      2.8,
      0,
      0.55,
      0.92,
      1.15,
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
      const y = w.y - this.spec.wheelRadius + 0.035;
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

  private spawnWheelParticle(d: ParticleData, dust: boolean): void {
    const cursor = dust ? this.dustCursor : this.smokeCursor;
    const wi = this.rand() < 0.5 ? 2 : 3;
    const w = this.wheelWorld[wi];
    const i3 = cursor * 3;
    d.pos[i3] = w.x + (this.rand() - 0.5) * 0.35;
    d.pos[i3 + 1] = w.y - this.spec.wheelRadius + 0.1 + this.rand() * 0.1;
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
    d.alpha[cursor] = dust ? 0.38 : 0.42;
    if (dust) this.dustCursor = (cursor + 1) % PARTICLE_MAX;
    else this.smokeCursor = (cursor + 1) % PARTICLE_MAX;
  }

  /** Damage smoke from under the bonnet (heavy/critical/wrecked). */
  private spawnEngineSmoke(): void {
    const fx = Math.sin(this.renderYaw);
    const fz = Math.cos(this.renderYaw);
    const c = this.smokeCursor;
    const i3 = c * 3;
    const ox = (this.rand() - 0.5) * 0.4;
    const oz = (this.rand() - 0.5) * 0.4;
    this.smokeData.pos[i3] = this.renderPos.x + fx * this.spec.bodyOffset * 0.7 + ox;
    this.smokeData.pos[i3 + 1] = this.renderPos.y + this.rand() * 0.25;
    this.smokeData.pos[i3 + 2] = this.renderPos.z + fz * this.spec.bodyOffset * 0.7 + oz;
    this.smokeData.vel[i3] = this.vel.x * 0.2 + (this.rand() - 0.5) * 1.2;
    this.smokeData.vel[i3 + 1] = 0.8 + this.rand() * 1.2;
    this.smokeData.vel[i3 + 2] = this.vel.z * 0.2 + (this.rand() - 0.5) * 1.2;
    const life = 0.7 + this.rand() * 0.9;
    this.smokeData.life[c] = life;
    this.smokeData.maxLife[c] = life;
    this.smokeData.baseSize[c] = this.wrecked ? 0.5 + this.rand() * 0.45 : 0.28 + this.rand() * 0.3;
    this.smokeData.size[c] = this.smokeData.baseSize[c];
    this.smokeData.alpha[c] = 0.45;
    this.smokeCursor = (c + 1) % PARTICLE_MAX;
  }

  /** Bright flame licks from under the bonnet (critical / wrecked). */
  private spawnEngineFire(): void {
    const fx = Math.sin(this.renderYaw);
    const fz = Math.cos(this.renderYaw);
    const c = this.fireCursor;
    const i3 = c * 3;
    const ox = (this.rand() - 0.5) * 0.5;
    const oz = (this.rand() - 0.5) * 0.5;
    this.fireData.pos[i3] = this.renderPos.x + fx * this.spec.bodyOffset * 0.72 + ox;
    this.fireData.pos[i3 + 1] = this.renderPos.y + 0.08 + this.rand() * 0.24;
    this.fireData.pos[i3 + 2] = this.renderPos.z + fz * this.spec.bodyOffset * 0.72 + oz;
    this.fireData.vel[i3] = this.vel.x * 0.12 + (this.rand() - 0.5) * 1.1;
    this.fireData.vel[i3 + 1] = 1.1 + this.rand() * 1.8;
    this.fireData.vel[i3 + 2] = this.vel.z * 0.12 + (this.rand() - 0.5) * 1.1;
    const life = 0.26 + this.rand() * 0.34;
    this.fireData.life[c] = life;
    this.fireData.maxLife[c] = life;
    this.fireData.baseSize[c] = (this.wrecked ? 0.34 : 0.24) + this.rand() * 0.34;
    this.fireData.size[c] = this.fireData.baseSize[c];
    this.fireData.alpha[c] = 0.95;
    this.fireCursor = (c + 1) % PARTICLE_MAX;
  }

  /** Small wear sparks scraping off a damaged corner while moving. */
  private spawnWearSpark(): void {
    const fx = Math.sin(this.renderYaw);
    const fz = Math.cos(this.renderYaw);
    const rx = Math.cos(this.renderYaw);
    const rz = -Math.sin(this.renderYaw);
    const side = this.damageSide >= 0 ? 1 : -1;
    const along = (this.rand() - 0.5) * this.spec.wheelbase * 0.9;
    const baseX =
      this.renderPos.x + rx * side * (this.spec.track * 0.5) + fx * along;
    const baseZ =
      this.renderPos.z + rz * side * (this.spec.track * 0.5) + fz * along;
    const baseY = this.renderPos.y + 0.12 + this.rand() * 0.2;
    const count = 2;
    for (let n = 0; n < count; n++) {
      const c = this.sparkCursor;
      const i3 = c * 3;
      this.sparkData.pos[i3] = baseX + (this.rand() - 0.5) * 0.16;
      this.sparkData.pos[i3 + 1] = baseY;
      this.sparkData.pos[i3 + 2] = baseZ + (this.rand() - 0.5) * 0.16;
      this.sparkData.vel[i3] = this.vel.x * 0.55 + rx * side * (1.2 + this.rand() * 1.6);
      this.sparkData.vel[i3 + 1] = 0.5 + this.rand() * 1.6;
      this.sparkData.vel[i3 + 2] =
        this.vel.z * 0.55 + rz * side * (1.2 + this.rand() * 1.6);
      const life = 0.16 + this.rand() * 0.2;
      this.sparkData.life[c] = life;
      this.sparkData.maxLife[c] = life;
      this.sparkData.baseSize[c] = 0.05 + this.rand() * 0.06;
      this.sparkData.size[c] = this.sparkData.baseSize[c];
      this.sparkData.alpha[c] = 1;
      this.sparkCursor = (c + 1) % PARTICLE_MAX;
    }
  }

  /** QA/debug readback: active pooled particles and hazard state. */
  getEffectCounts(): { smoke: number; fire: number; sparks: number; hazards: boolean } {
    const count = (d: ParticleData): number => {
      let n = 0;
      for (let i = 0; i < PARTICLE_MAX; i++) if (d.life[i] > 0) n++;
      return n;
    };
    const hazardOn = this.wrecked && Math.sin(this.time * Math.PI * 2 * 0.85) > 0;
    return {
      smoke: count(this.smokeData),
      fire: count(this.fireData),
      sparks: count(this.sparkData),
      hazards: hazardOn,
    };
  }

  /** Emit sparks, debris and smoke at a crash point. Allocation-free. */
  private spawnCrashBurst(
    x: number,
    y: number,
    z: number,
    intensity: number,
    kind: ImpactKind,
    nx: number,
    nz: number,
  ): void {
    const sparks = Math.round(
      (kind === 'pole' || kind === 'tree' ? 5 : 12) * (0.4 + intensity * 1.4),
    );
    const debris = Math.round(
      (kind === 'tree' ? 18 : kind === 'traffic' ? 10 : 14) * (0.35 + intensity * 1.1),
    );
    const smoke = Math.round(5 + intensity * 12);

    // Sparks (hot, fast, gravity).
    for (let i = 0; i < sparks; i++) {
      const c = this.sparkCursor;
      const i3 = c * 3;
      this.sparkData.pos[i3] = x + (this.rand() - 0.5) * 0.35;
      this.sparkData.pos[i3 + 1] = y + (this.rand() - 0.5) * 0.35 + 0.1;
      this.sparkData.pos[i3 + 2] = z + (this.rand() - 0.5) * 0.35;
      const side = (this.rand() - 0.5) * 9;
      this.sparkData.vel[i3] =
        this.vel.x * 0.35 + nx * (1 + this.rand() * 5) + nz * side;
      this.sparkData.vel[i3 + 1] = 1.2 + this.rand() * 5.5;
      this.sparkData.vel[i3 + 2] =
        this.vel.z * 0.35 + nz * (1 + this.rand() * 5) - nx * side;
      const life = 0.22 + this.rand() * 0.42;
      this.sparkData.life[c] = life;
      this.sparkData.maxLife[c] = life;
      this.sparkData.baseSize[c] = 0.1 + this.rand() * 0.18;
      this.sparkData.size[c] = this.sparkData.baseSize[c];
      this.sparkData.alpha[c] = 1;
      this.sparkCursor = (c + 1) % PARTICLE_MAX;
    }

    // Debris / glass / dirt bits.
    for (let i = 0; i < debris; i++) {
      const c = this.debrisCursor;
      const i3 = c * 3;
      this.debrisData.pos[i3] = x + (this.rand() - 0.5) * 0.3;
      this.debrisData.pos[i3 + 1] = y + (this.rand() - 0.5) * 0.3 + 0.15;
      this.debrisData.pos[i3 + 2] = z + (this.rand() - 0.5) * 0.3;
      this.debrisData.vel[i3] =
        this.vel.x * 0.3 + nx * this.rand() * 4 + (this.rand() - 0.5) * 7;
      this.debrisData.vel[i3 + 1] = 1 + this.rand() * 5;
      this.debrisData.vel[i3 + 2] =
        this.vel.z * 0.3 + nz * this.rand() * 4 + (this.rand() - 0.5) * 7;
      const life = 0.5 + this.rand() * 0.9;
      this.debrisData.life[c] = life;
      this.debrisData.maxLife[c] = life;
      this.debrisData.baseSize[c] = 0.12 + this.rand() * 0.2;
      this.debrisData.size[c] = this.debrisData.baseSize[c];
      this.debrisData.alpha[c] = 0.95;
      this.debrisCursor = (c + 1) % PARTICLE_MAX;
    }

    // Smoke puff (uses the existing smoke pool).
    for (let i = 0; i < smoke; i++) {
      const c = this.smokeCursor;
      const i3 = c * 3;
      this.smokeData.pos[i3] = x + (this.rand() - 0.5) * 0.6;
      this.smokeData.pos[i3 + 1] = y + this.rand() * 0.4;
      this.smokeData.pos[i3 + 2] = z + (this.rand() - 0.5) * 0.6;
      this.smokeData.vel[i3] = this.vel.x * 0.15 + (this.rand() - 0.5) * 2.4;
      this.smokeData.vel[i3 + 1] = 0.4 + this.rand() * 1.3;
      this.smokeData.vel[i3 + 2] = this.vel.z * 0.15 + (this.rand() - 0.5) * 2.4;
      const life = 0.6 + this.rand() * 0.7;
      this.smokeData.life[c] = life;
      this.smokeData.maxLife[c] = life;
      this.smokeData.baseSize[c] = 0.28 + this.rand() * 0.35;
      this.smokeData.size[c] = this.smokeData.baseSize[c];
      this.smokeData.alpha[c] = 0.42;
      this.smokeCursor = (c + 1) % PARTICLE_MAX;
    }
  }

  private integrateParticles(
    d: ParticleData,
    posAttr: THREE.BufferAttribute,
    sizeAttr: THREE.BufferAttribute,
    alphaAttr: THREE.BufferAttribute,
    dt: number,
    dragRate: number,
    rise: number,
    gravity: number,
    grow: number,
    alphaScale: number,
    fadePow: number,
  ): void {
    if (dt <= 0) return;
    let any = false;
    const drag = Math.exp(-dragRate * dt);
    const riseD = rise * dt;
    const gravD = gravity * dt;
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
      d.vel[i3 + 1] += riseD + gravD;
      d.vel[i3] *= drag;
      d.vel[i3 + 2] *= drag;
      d.pos[i3] += d.vel[i3] * dt;
      d.pos[i3 + 1] += d.vel[i3 + 1] * dt;
      d.pos[i3 + 2] += d.vel[i3 + 2] * dt;
      d.size[i] = d.baseSize[i] * Math.max(0.05, 1 + age * grow);
      d.alpha[i] = Math.pow(t, fadePow) * alphaScale;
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
    this.disposed = true;
    this.scene.remove(this.group);
    this.scene.remove(this.skidMesh);
    this.scene.remove(this.smokePoints);
    this.scene.remove(this.dustPoints);
    this.scene.remove(this.sparkPoints);
    this.scene.remove(this.debrisPoints);
    this.scene.remove(this.firePoints);
    this.group.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        if (!obj.userData.hdShared) obj.geometry.dispose();
        disposeMaterial(obj.material);
      }
    });
    this.skidGeo.dispose();
    disposeMaterial(this.skidMesh.material as THREE.Material);
    const pointSystems = [
      this.smokePoints,
      this.dustPoints,
      this.sparkPoints,
      this.debrisPoints,
      this.firePoints,
    ];
    for (let i = 0; i < pointSystems.length; i++) {
      pointSystems[i].geometry.dispose();
      disposeMaterial(pointSystems[i].material as THREE.Material);
    }
    void this.roads;
  }
}
