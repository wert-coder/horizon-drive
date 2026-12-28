import * as THREE from 'three';
import type { Collider, RoadSpline, RoadQuery, WorldSampler } from '../core/types';
import type { RoadProfile, RoadKind } from '../shared/road-profile';
import { laneCenterOf, profileFor, profileForRoad } from '../shared/road-profile';
import {
  applyLaneImpulse,
  clampLateralToSide,
  initLaneState,
  LANE_CONSTANTS,
  laneCenterOffset,
  pickRecycleSlot,
  resetLaneAt,
  stepLane,
  travelPathYaw,
} from '../shared/lanes';
import type { LanePhase, LaneState, LaneStepParams } from '../shared/lanes';
import { satObbContactNumbers, satObbOverlapNumbers } from '../shared/collision';
import { colliderPointDistance, segmentColliderDistance } from '../shared/collision';
import type { ObbContactResult } from '../shared/collision';
import {
  computeCruiseOffset,
  createLaneStepParams,
  LaneBlockerList,
} from './lane-ai';
import { CAR_PAINTS, loadTrafficKit } from './car-model';
import type { TrafficKit } from './car-model';

const TRAFFIC_COUNT = 96;
const LOOK_AHEAD = 34;
const PLAYER_RANGE = 42;
/** Traffic farther than this from the player is hidden (beyond readable range). */
const VISIBLE_RANGE = 1050;
const VISIBLE_RANGE_SQ = VISIBLE_RANGE * VISIBLE_RANGE;
/** Beyond this distance NPC cars use the low-detail wheel LOD. */
const LOD_RANGE = 72;
const ACCEL = 4.5;
const BRAKE = 10;
/** Deceleration the AI plans with (< BRAKE so it always stops in time). */
const PLANNING_DECEL = 8;
const WHEEL_RADIUS = 0.33;
const FALLBACK_WHEEL_RADIUS = 0.3;
const HEADLIGHT_LEVEL = 0.3;

/* Dynamic collider presented to the player car: an oriented car-sized box.
 * `radius` is its bounding radius for broad-phase queries. */
const TRAFFIC_HALF_LENGTH = 2.12;
const TRAFFIC_HALF_WIDTH = 0.98;
const TRAFFIC_COLLIDER_RADIUS = Math.hypot(TRAFFIC_HALF_LENGTH, TRAFFIC_HALF_WIDTH);
const TRAFFIC_COLLIDER_HEIGHT = 1.45;
const CONTACT_RADIUS = 3.8;
const BUMP_TIME = 1.1;
const BUMP_SPEED = 3.5;
/** Seconds a car stays planted after a real collision before driving off. */
const TRAFFIC_STUN_TIME = 1.15;
/* Player footprint approximation used to detect contact from the NPC side. */
const PLAYER_CIRCLE_RADIUS = 1.0;
const PLAYER_CIRCLE_OFFSET = 1.12;
/** Lateral overlap window that counts as same-lane for following/braking (m). */
const LANE_FOLLOW_LATERAL = 2.25;
const LANE_HARD_LATERAL = 2.05;

/* Following gaps (center-to-center, meters). */
const PLAYER_STOP_GAP = 3.2;
const PLAYER_HARD_GAP = 3.0;
const TRAFFIC_FOLLOW_GAP = 4.8;
const TRAFFIC_HARD_GAP = 4.0;

/* NPC-NPC collision envelope (car half-extents + a small paint gap). */
const NPC_HALF_LENGTH = 2.12;
const NPC_HALF_WIDTH = 0.98;
const NPC_CONTACT_MARGIN = 0.06;
const NPC_RESOLVE_ITERATIONS = 4;
/** World-space broadphase range for lane blockers / following lookups. */
const BLOCKER_RANGE = 86;
const BLOCKER_RANGE_SQ = BLOCKER_RANGE * BLOCKER_RANGE;

/* Open connector routes: despawn at the travel end and re-enter at the start
 * with the same direction after a short gap (never a 180-degree U-turn). */
const ROUTE_EDGE_MARGIN = 3.0;
const ROUTE_DESPAWN_MIN = 2.0;
const ROUTE_DESPAWN_MAX = 4.5;
const ROUTE_RETRY_DELAY = 0.6;
const ROUTE_RESPAWN_PLAYER_CLEAR = 60;
const ROUTE_RESPAWN_PLAYER_CLEAR_SQ =
  ROUTE_RESPAWN_PLAYER_CLEAR * ROUTE_RESPAWN_PLAYER_CLEAR;
/** Recycle lane occupancy margin (m) beyond full car length. */
const RECYCLE_MARGIN = 8;

const clamp = (v: number, lo: number, hi: number): number =>
  v < lo ? lo : v > hi ? hi : v;
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const finite = (v: number, fallback = 0): number =>
  Number.isFinite(v) ? v : fallback;
const wrapAngle = (a: number): number => {
  let x = a;
  while (x > Math.PI) x -= Math.PI * 2;
  while (x < -Math.PI) x += Math.PI * 2;
  return x;
};
const wrapArc = (s: number, len: number): number => {
  if (!(len > 0)) return 0;
  let x = s % len;
  if (x < 0) x += len;
  return x;
};
/** Signed forward distance from `from` to `to` along a closed loop (+s). */
const forwardAlong = (from: number, to: number, len: number): number =>
  wrapArc(to - from + len * 1.5, len) - len * 0.5;

/** Optional static-obstacle query (props/rails); returns true when blocked. */
export type LaneObstacleProbe = (x: number, z: number, radius: number) => boolean;

/** Merged GLB visuals attached to a traffic car (shared kit geometries). */
interface TrafficVisual {
  root: THREE.Group;
  wheels: THREE.Mesh[];
  /** Toggle close-detail shadows / full wheels for far traffic. */
  setDetailed(detailed: boolean): void;
  /** Hide the wheel meshes entirely beyond the readable LOD range. */
  setWheelsVisible(visible: boolean): void;
  setBrakes(level: number): void;
  dispose(): void;
}

interface TrafficCar {
  index: number;
  group: THREE.Group;
  /** Low-poly placeholder, hidden once the GLB coupe attaches. */
  fallback: THREE.Group;
  fallbackBrakeMat: THREE.MeshStandardMaterial;
  fallbackWheels: THREE.Mesh[];
  /** Merged GLB coupe visuals (null until loaded or when loading failed). */
  visual: TrafficVisual | null;
  /** Current LOD state (true = close-up kit with full wheels + shadows). */
  detailed: boolean;
  brakeLit: boolean;
  spline: RoadSpline;
  profile: RoadProfile;
  kind: RoadKind;
  s: number;
  dir: 1 | -1;
  /** Shared lane state: lane index, target, signed fixed-R lateral, phase. */
  laneState: LaneState;
  speed: number;
  cruise: number;
  wheelSpin: number;
  /** Wheel radius for spin rate (updated from the GLB wheel centre height). */
  wheelRadius: number;
  /** Deterministic phase for the tiny in-lane cruise wobble. */
  wobblePhase: number;
  /* Cached travel frame from the last placeCar (fx/fz = travel heading). */
  fx: number;
  fz: number;
  /** Travel-right unit vector (fz, -fx). */
  rx: number;
  rz: number;
  yaw: number;
  tangentYaw: number;
  pathYaw: number;
  collider: Collider;
  /** Pre-SAT snapshot so static re-checks can revert pushed poses. */
  preS: number;
  preLateral: number;
  preLateralVel: number;
  preLane: number;
  preTargetLane: number;
  prePhase: LanePhase;
  preTimer: number;
  preRecoveryLane: number;
  preChanging: boolean;
  preChangeElapsed: number;
  preChangeDuration: number;
  preLaneCooldown: number;
  bump: number;
  /** Post-collision plant timer (controls locked until it expires). */
  stun: number;
  /** Open-route lifecycle: parked off-road waiting to re-enter at the start. */
  parked: boolean;
  respawnTimer: number;
  /** QA instrumentation. */
  laneChanges: number;
  respawns: number;
  recoveries: number;
}

/** Serialisable lane-AI readback per car (QA/debug). */
export interface TrafficCarState {
  index: number;
  x: number;
  z: number;
  /** Road-surface Y under the car when the streamed world provides it. */
  y?: number;
  yaw: number;
  speed: number;
  stun: number;
  spline: string;
  /** Route length (m) and loop flag for wrap/continuity QA. */
  splineLength: number;
  splineClosed: boolean;
  profileKind: RoadKind;
  s: number;
  dir: number;
  lane: number;
  targetLane: number;
  recoveryLane: number;
  phase: LanePhase;
  timer: number;
  /** Absolute signed lateral offset from the centreline along fixed R (m). */
  lateral: number;
  /** Signed centre of the car's current committed lane (m). */
  laneCenter: number;
  /** Signed offset relative to the committed lane centre (m). */
  laneOffset: number;
  lateralVel: number;
  safeMargin: number;
  laneWidth: number;
  lanesPerDir: number;
  tangentYaw: number;
  pathYaw: number;
  yawError: number;
  cruise: number;
  visible: boolean;
  parked: boolean;
  respawnTimer: number;
  laneChanges: number;
  recoveries: number;
  respawns: number;
}

export type TrafficScenarioMode = 'lane' | 'contact' | 'recycle' | 'routeEnd';

export interface TrafficScenarioResult {
  mode: TrafficScenarioMode;
  splineId: string;
  index: number;
  blockerIndex: number;
  dir: number;
  lane: number;
  targetLane: number;
  recoveryLane: number;
  s: number;
  spawnS: number;
  length: number;
  beforeLateral: number;
  afterLateral: number;
  laneChangeCount: number;
}

/**
 * Spline-following AI traffic driven by the shared lane discipline state
 * machine (`src/shared/lanes.ts`). Cars keep to a lane index, only change
 * lanes with full clearance (speed-scaled gaps + alongside blind spot +
 * static obstacle probe), align yaw to their actual path, recover to a legal
 * lane centre after contact, and recycle through free slots only.
 *
 * Visuals: each car starts with a low-poly fallback and is upgraded in place
 * to the shared GLB coupe (`car-model.ts`, per-car paint + light materials).
 * If the GLB cannot load, the fallback simply stays. All per-frame work is
 * allocation-free.
 */
export class TrafficSystem {
  readonly group = new THREE.Group();

  private readonly scene: THREE.Scene;
  private readonly world: WorldSampler;
  private readonly roads: RoadQuery;
  private readonly laneObstacleProbe: LaneObstacleProbe | null;

  private readonly cars: TrafficCar[] = [];
  private initialized = false;
  private modelsRequested = false;
  private disposed = false;
  private randState = 0x9e3779b9;
  /** NPC-NPC/player contacts resolved since start (QA/perf readback). */
  private npcContacts = 0;
  private laneChanges = 0;
  private recoveries = 0;
  private respawns = 0;
  private recycleDeferrals = 0;
  private laneChangeAborts = 0;
  private laneObstaclePoints = 0;
  private laneObstacleSamples = 0;

  private readonly point = new THREE.Vector3();
  private readonly tangent = new THREE.Vector3();
  private readonly probePoint = new THREE.Vector3();
  private readonly probeTangent = new THREE.Vector3();
  private hitPen = 0;
  private hitNx = 0;
  private hitNz = 0;

  private readonly blockerList = new LaneBlockerList();
  private stepParams!: LaneStepParams;
  private readonly contact: ObbContactResult = { hit: false, nx: 0, nz: 0, depth: 0 };
  private readonly randRng = (): number => this.rand();

  private lastPlayerX = 0;
  private lastPlayerZ = 0;
  /** QA staging state (static backed cars + parked respawn probe). */
  private stageBlockerCar: TrafficCar | null = null;
  private stageRecycleCar: TrafficCar | null = null;
  private stageRecycleSpawnS = 0;

  /* Fallback template resources (owned; disposed once). */
  private readonly bodyGeo: THREE.BoxGeometry;
  private readonly cabinGeo: THREE.BoxGeometry;
  private readonly wheelGeo: THREE.CylinderGeometry;
  private readonly lightGeo: THREE.BoxGeometry;
  private readonly tailGeo: THREE.BoxGeometry;
  private readonly glassMat: THREE.MeshStandardMaterial;
  private readonly wheelMat: THREE.MeshStandardMaterial;
  private readonly headMat: THREE.MeshStandardMaterial;
  private readonly bodyMats: THREE.MeshStandardMaterial[];
  /* Merged traffic materials (shared across all NPCs). */
  private readonly trafficStaticMat: THREE.MeshStandardMaterial;
  private readonly trafficHeadMat: THREE.MeshStandardMaterial;
  private readonly trafficPaintMats: THREE.MeshPhysicalMaterial[];

  constructor(
    scene: THREE.Scene,
    world: WorldSampler,
    roads: RoadQuery,
    laneObstacleProbe?: LaneObstacleProbe,
  ) {
    this.scene = scene;
    this.world = world;
    this.roads = roads;
    this.laneObstacleProbe = laneObstacleProbe ?? null;
    this.stepParams = createLaneStepParams(
      profileFor('highway', 20),
      TRAFFIC_HALF_WIDTH,
      TRAFFIC_HALF_LENGTH,
    );
    this.stepParams.rng = this.randRng;

    this.bodyGeo = new THREE.BoxGeometry(1.8, 0.5, 4);
    this.cabinGeo = new THREE.BoxGeometry(1.5, 0.42, 1.8);
    this.wheelGeo = new THREE.CylinderGeometry(FALLBACK_WHEEL_RADIUS, FALLBACK_WHEEL_RADIUS, 0.2, 10);
    this.wheelGeo.rotateZ(Math.PI / 2);
    this.lightGeo = new THREE.BoxGeometry(0.35, 0.1, 0.06);
    this.tailGeo = new THREE.BoxGeometry(0.42, 0.1, 0.06);

    this.glassMat = new THREE.MeshStandardMaterial({
      color: 0x0a1015,
      metalness: 0.7,
      roughness: 0.16,
    });
    this.wheelMat = new THREE.MeshStandardMaterial({
      color: 0x0c0c0e,
      roughness: 0.95,
    });
    this.headMat = new THREE.MeshStandardMaterial({
      color: 0xfff4dc,
      emissive: 0xffe9b8,
      emissiveIntensity: 1.6,
      roughness: 0.2,
    });
    /* Same palette as the hero car so a fallback -> GLB swap keeps its color. */
    this.bodyMats = CAR_PAINTS.map(
      (color) =>
        new THREE.MeshStandardMaterial({
          color,
          metalness: 0.55,
          roughness: 0.38,
        }),
    );
    this.trafficStaticMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      metalness: 0.35,
      roughness: 0.42,
      envMapIntensity: 1.05,
    });
    this.trafficHeadMat = new THREE.MeshStandardMaterial({
      color: 0xfff4dc,
      emissive: 0xffe9b8,
      emissiveIntensity: 1.8,
      roughness: 0.2,
      metalness: 0,
    });
    this.trafficPaintMats = CAR_PAINTS.map(
      (color) =>
        new THREE.MeshPhysicalMaterial({
          color,
          metalness: 0.55,
          roughness: 0.3,
          clearcoat: 0.82,
          clearcoatRoughness: 0.06,
          envMapIntensity: 1.15,
        }),
    );

    scene.add(this.group);
  }

  update(
    dt: number,
    playerPos: THREE.Vector3,
    playerForward?: THREE.Vector3,
    playerVelocity?: THREE.Vector3,
  ): void {
    if (this.disposed) return;
    if (!this.initialized) this.tryInit(playerPos);
    if (this.cars.length === 0) return;

    const step = clamp(Number.isFinite(dt) ? dt : 0, 0, 0.05);
    if (step <= 0) return;
    const px = playerPos && Number.isFinite(playerPos.x) ? playerPos.x : 0;
    const pz = playerPos && Number.isFinite(playerPos.z) ? playerPos.z : 0;
    this.lastPlayerX = px;
    this.lastPlayerZ = pz;
    const pvx = playerVelocity && Number.isFinite(playerVelocity.x) ? playerVelocity.x : 0;
    const pvz = playerVelocity && Number.isFinite(playerVelocity.z) ? playerVelocity.z : 0;
    let pfx = playerForward && Number.isFinite(playerForward.x) ? playerForward.x : 0;
    let pfz = playerForward && Number.isFinite(playerForward.z) ? playerForward.z : 1;
    const pfLen = Math.hypot(pfx, pfz);
    if (pfLen > 1e-4) {
      pfx /= pfLen;
      pfz /= pfLen;
    } else {
      pfx = 0;
      pfz = 1;
    }

    const blockers = this.blockerList;
    const params = this.stepParams;

    for (let i = 0; i < this.cars.length; i++) {
      const car = this.cars[i];
      const st = car.laneState;
      const spline = car.spline;

      /* Moving-collider bookkeeping: previous-frame pose for swept queries. */
      const pcol = car.collider;
      pcol.prevX = pcol.x;
      pcol.prevZ = pcol.z;
      pcol.prevYaw = pcol.yaw;

      /* Open-route cars parked beyond the travel end wait for a free slot at
         the route start; closed-loop cars never park. */
      if (car.parked) {
        car.respawnTimer -= step;
        if (car.respawnTimer > 0) continue;
        if (!this.tryRespawnOpen(car, px, pz)) {
          car.respawnTimer = ROUTE_RETRY_DELAY;
          continue;
        }
      }

      const cx0 = car.group.position.x;
      const cz0 = car.group.position.z;
      const pdx0 = px - cx0;
      const pdz0 = pz - cz0;
      const pDistSq = pdx0 * pdx0 + pdz0 * pdz0;
      const visible = pDistSq <= VISIBLE_RANGE_SQ;
      if (car.group.visible !== visible) car.group.visible = visible;
      if (!visible) continue;

      if (car.visual) {
        const detailed = pDistSq < LOD_RANGE * LOD_RANGE;
        if (detailed !== car.detailed) {
          car.detailed = detailed;
          car.visual.setDetailed(detailed);
          car.visual.setWheelsVisible(detailed);
        }
      } else {
        const wheelsVisible = pDistSq < LOD_RANGE * LOD_RANGE;
        for (let w = 0; w < car.fallbackWheels.length; w++) {
          car.fallbackWheels[w].visible = wheelsVisible;
        }
      }

      /* QA staged stationary blocker (recycle occupancy probe). */
      if (car === this.stageBlockerCar) {
        car.speed = 0;
        st.lateralVel = 0;
        this.placeCar(car);
        continue;
      }

      const fx = car.fx;
      const fz = car.fz;
      const rx = car.rx;
      const rz = car.rz;
      const laneW = car.profile.laneWidth;
      const playerFollowLat = Math.min(3.0, Math.max(2.2, laneW * 0.72));
      const playerHardLat = Math.min(2.5, Math.max(1.9, laneW * 0.62));
      const followLat = Math.max(1.8, laneW * 0.58);

      /* ---------------- player contact (solid, directional) ---------------- */
      if (pDistSq < PLAYER_RANGE * PLAYER_RANGE) {
        if (pDistSq < 100) {
          const pen = this.detectPlayerContact(car, px, pz, pfx, pfz);
          if (pen > 0) {
            const localF = this.hitNx * fx + this.hitNz * fz;
            const localR = this.hitNx * rx + this.hitNz * rz;
            const impact = Math.max(
              0,
              -((pvx - fx * car.speed) * this.hitNx + (pvz - fz * car.speed) * this.hitNz),
            );
            const shove = Math.min(0.8, pen * 0.55 + 0.04);
            if (Math.abs(localF) >= Math.abs(localR)) {
              /* Longitudinal: shunt from behind pushes this car on; being hit
                 on the nose / driving into the player brakes it briefly. */
              car.s -= car.dir * (localF >= 0 ? 1 : -1) * shove;
              if (localF < 0) {
                if (car.stun <= 0) {
                  car.speed = Math.min(
                    car.cruise * 1.4,
                    Math.max(car.speed, car.speed + impact * 0.45),
                  );
                }
                car.bump = 0;
              } else {
                car.stun = Math.max(car.stun, TRAFFIC_STUN_TIME);
                car.bump = Math.max(car.bump, 0.35);
              }
            } else {
              /* Lateral: impulse in the tangent-fixed R frame, clamped to the
                 car's own side corridor, then smooth recovery to a legal
                 lane centre (never frozen off-centre, never crosses into
                 oncoming lanes). */
              const wasRecovering = st.phase === 'recover';
              applyLaneImpulse(
                st,
                car.profile,
                TRAFFIC_HALF_WIDTH,
                -car.dir * (localR >= 0 ? 1 : -1) * shove,
              );
              if (!wasRecovering) {
                car.recoveries++;
                this.recoveries++;
              }
              if (car.stun <= 0) car.speed *= 0.82;
              car.stun = Math.max(car.stun, 0.35);
              car.bump = Math.max(car.bump, 0.25);
            }
            this.npcContacts++;
            this.placeCar(car);
          } else if (pDistSq < CONTACT_RADIUS * CONTACT_RADIUS) {
            car.bump = BUMP_TIME;
          }
        }
      }

      /* ---------------- blockers / following / lane clearance ---------------- */
      blockers.reset();
      const cx = car.group.position.x;
      const cz = car.group.position.z;
      const pdx = px - cx;
      const pdz = pz - cz;
      const playerAhead = pdx * fx + pdz * fz;
      const playerLatTravel = pdx * rx + pdz * rz;
      const playerLatFixed = st.lateral + playerLatTravel * car.dir;
      const playerSpeedAlong = pvx * fx + pvz * fz;
      blockers.add(playerAhead, playerLatFixed, playerSpeedAlong, 1.0);

      let target = car.cruise;
      let advanceLimit = Infinity;

      for (let j = 0; j < this.cars.length; j++) {
        const other = this.cars[j];
        if (other === car || other.parked) continue;
        const odx = other.group.position.x - cx;
        const odz = other.group.position.z - cz;
        const d2 = odx * odx + odz * odz;
        if (d2 > BLOCKER_RANGE_SQ) continue;

        const otherSpeedAlong = (other.fx * fx + other.fz * fz) * other.speed;
        let ahead: number;
        let lateralAbs: number;
        let lateralRel: number;
        if (other.spline === spline) {
          ahead = (other.s - car.s) * car.dir;
          lateralAbs = other.laneState.lateral;
          lateralRel = Math.abs(lateralAbs - st.lateral);
        } else {
          const oh = odx * fx + odz * fz;
          const ol = odx * rx + odz * rz;
          ahead = oh;
          lateralAbs = st.lateral + ol * car.dir;
          lateralRel = Math.abs(ol);
        }
        blockers.add(ahead, lateralAbs, otherSpeedAlong, TRAFFIC_HALF_WIDTH);

        if (ahead <= 0 || ahead > LOOK_AHEAD) continue;
        if (other.spline !== spline && other.dir !== car.dir) continue;
        if (lateralRel > laneW * 0.94) continue;

        if (lateralRel < followLat) {
          const gap = ahead - TRAFFIC_FOLLOW_GAP;
          if (gap <= 0) {
            target = 0;
          } else {
            const follower = Math.min(
              otherSpeedAlong + gap * 1.2,
              otherSpeedAlong + Math.sqrt(2 * PLANNING_DECEL * gap),
            );
            if (follower < target) target = follower;
          }
          if (lateralRel < followLat * 0.9) {
            const limit = ahead > TRAFFIC_HARD_GAP ? ahead - TRAFFIC_HARD_GAP : 0;
            if (limit < advanceLimit) advanceLimit = limit;
          }
        } else {
          const limit = car.cruise * clamp((ahead - 4) / 16, 0.12, 1);
          if (limit < target) target = limit;
        }
      }

      /* Player ahead in the same lane: plan a stop and never drive through. */
      if (playerAhead > 0 && playerAhead < PLAYER_RANGE && Math.abs(playerLatTravel) < playerFollowLat) {
        const gap = playerAhead - PLAYER_STOP_GAP;
        const vAllow = gap > 0 ? Math.sqrt(2 * PLANNING_DECEL * gap) : 0;
        if (vAllow < target) target = vAllow;
      }
      if (playerAhead > 0.6 && Math.abs(playerLatTravel) < playerHardLat) {
        const limit = playerAhead > PLAYER_HARD_GAP ? playerAhead - PLAYER_HARD_GAP : 0;
        if (limit < advanceLimit) advanceLimit = limit;
      }

      /* Struck/yield reaction: planted cars brake hard for a beat. */
      const planted = car.stun > 0;
      if (planted) {
        car.stun = Math.max(0, car.stun - step);
        target = 0;
      } else if (car.bump > 0) {
        if (target > BUMP_SPEED) target = BUMP_SPEED;
        car.bump = Math.max(0, car.bump - step);
      }
      target = finite(target, 0);
      if (target < 0) target = 0;

      /* Faster player closing from behind in this lane: yield via a safe
         lane change when one is available (the blind-spot check protects
         the player during the manoeuvre). */
      const playerClosing =
        playerAhead < 0 &&
        playerAhead > -30 &&
        Math.abs(playerLatTravel) < 2.6 &&
        playerSpeedAlong > car.speed + 2.0;

      let blockedMask = 0;
      if (this.laneObstacleProbe && car.profile.lanesPerDir > 1) {
        if (st.phase === 'cruise' && st.laneCooldown <= 0) {
          for (let d = -1; d <= 1; d += 2) {
            const cand = st.lane + d;
            if (cand < 0 || cand >= car.profile.lanesPerDir) continue;
            if (this.laneBlockedAhead(car, cand)) blockedMask |= 1 << cand;
          }
        } else if (st.phase === 'signal' || st.phase === 'change') {
          if (this.laneBlockedAhead(car, st.targetLane)) blockedMask |= 1 << st.targetLane;
        }
      }

      car.wobblePhase = (car.wobblePhase + step * 1.1) % (Math.PI * 2);
      const beforePhase = st.phase;
      const beforeTarget = st.targetLane;
      params.profile = car.profile;
      params.dt = step;
      params.speed = car.speed;
      params.ownHalfWidth = TRAFFIC_HALF_WIDTH;
      params.ownHalfLength = TRAFFIC_HALF_LENGTH;
      params.blockers = blockers.items;
      params.rng = this.randRng;
      params.aggression = 0.55;
      params.allowLaneChange =
        !planted && car.bump <= 0 && car.profile.lanesPerDir > 1;
      params.cruiseOffset = computeCruiseOffset(
        car.profile,
        TRAFFIC_HALF_WIDTH,
        car.wobblePhase,
        0,
      );
      params.forceChange = playerClosing;
      params.signalTime = LANE_CONSTANTS.signalTime;
      params.blockedLaneMask = blockedMask;
      stepLane(st, params);

      if (beforePhase !== 'signal' && st.phase === 'signal') {
        car.laneChanges++;
        this.laneChanges++;
      } else if (
        (beforePhase === 'signal' || beforePhase === 'change') &&
        st.phase === 'recover' &&
        st.recoveryLane === st.lane &&
        beforeTarget !== st.targetLane
      ) {
        this.laneChangeAborts++;
      } else if (beforePhase === 'cruise' && st.phase === 'recover') {
        car.recoveries++;
        this.recoveries++;
      }

      /* Longitudinal speed + advance. */
      if (!Number.isFinite(car.speed)) car.speed = 0;
      car.speed = Math.max(0, car.speed);
      if (target < car.speed) {
        car.speed = Math.max(target, car.speed - (planted ? BRAKE * 2.0 : BRAKE) * step);
      } else {
        car.speed = Math.min(target, car.speed + ACCEL * step);
      }
      if (!Number.isFinite(car.speed)) car.speed = 0;

      let advance = car.speed * step;
      if (advance > advanceLimit) {
        advance = advanceLimit > 0 ? advanceLimit : 0;
        car.speed = step > 1e-6 ? advance / step : 0;
      }
      car.s += advance * car.dir;

      if (spline.closed) {
        if (spline.length > 0) car.s = wrapArc(car.s, spline.length);
      } else {
        const atEnd =
          car.dir === 1
            ? car.s >= spline.length - ROUTE_EDGE_MARGIN
            : car.s <= ROUTE_EDGE_MARGIN;
        if (atEnd) {
          /* Despawn at the travel end; the same direction re-enters at the
             start after a short gap (never an instant U-turn). */
          car.s = clamp(car.s, 0, spline.length);
          car.parked = true;
          car.respawnTimer =
            ROUTE_DESPAWN_MIN + this.rand() * (ROUTE_DESPAWN_MAX - ROUTE_DESPAWN_MIN);
          car.speed = car.cruise * 0.5;
          st.lateralVel = 0;
          car.group.visible = false;
          continue;
        }
      }

      this.placeCar(car);

      /* Brake / tail lamps. */
      const braking =
        planted ||
        car.bump > 0 ||
        target < car.speed - 0.15 ||
        car.speed < car.cruise * 0.86;
      if (braking !== car.brakeLit) {
        car.brakeLit = braking;
        car.fallbackBrakeMat.emissiveIntensity = braking ? 2.8 : 0.35;
        if (car.visual) car.visual.setBrakes(braking ? 1 : 0);
      }

      /* Wheel spin. */
      car.wheelSpin =
        (car.wheelSpin + (car.speed / car.wheelRadius) * step) % (Math.PI * 2);
      if (car.visual) {
        const wheels = car.visual.wheels;
        for (let w = 0; w < wheels.length; w++) wheels[w].rotation.x = car.wheelSpin;
      } else {
        const wheels = car.fallbackWheels;
        for (let w = 0; w < wheels.length; w++) wheels[w].rotation.x = car.wheelSpin;
      }
    }

    this.resolveCollisions();
  }

  /**
   * Probe a candidate lane centre ahead of the car for static obstacles.
   * Called only when a car is eligible to change lanes or is mid-change.
   */
  private laneBlockedAhead(car: TrafficCar, lane: number): boolean {
    const probe = this.laneObstacleProbe;
    if (!probe) return false;
    const spline = car.spline;
    const profile = car.profile;
    const centerLat = laneCenterOffset(profile, lane, car.dir);
    for (let k = 0; k < 3; k++) {
      const ahead = k === 0 ? 5 : k === 1 ? 16 : 29;
      let sp = car.s + car.dir * ahead;
      if (spline.closed) {
        sp = wrapArc(sp, spline.length);
      } else if (sp < 0 || sp > spline.length) {
        continue;
      }
      this.sampleAt(spline, sp, this.probePoint, this.probeTangent);
      const tx = this.probeTangent.x;
      const tz = this.probeTangent.z;
      const x = this.probePoint.x + tz * centerLat;
      const z = this.probePoint.z - tx * centerLat;
      if (probe(x, z, TRAFFIC_HALF_WIDTH + 0.4)) return true;
    }
    return false;
  }

  /**
   * Try to re-enter a parked open-route car at the route start in its
   * original direction. Picks a lane free of nearby traffic (`pickRecycleSlot`)
   * and defers when every lane is occupied.
   */
  private tryRespawnOpen(car: TrafficCar, px: number, pz: number): boolean {
    const spline = car.spline;
    if (spline.closed || spline.length <= ROUTE_EDGE_MARGIN * 2) return false;
    const spawnS = car.dir === 1 ? ROUTE_EDGE_MARGIN : spline.length - ROUTE_EDGE_MARGIN;
    this.sampleAt(spline, spawnS, this.point, this.tangent);
    const pdx = px - this.point.x;
    const pdz = pz - this.point.z;
    if (pdx * pdx + pdz * pdz < ROUTE_RESPAWN_PLAYER_CLEAR_SQ) return false;

    const blockers = this.blockerList;
    blockers.reset();
    for (let j = 0; j < this.cars.length; j++) {
      const other = this.cars[j];
      if (other === car || other.parked || other.spline !== spline) continue;
      const ahead = (other.s - spawnS) * car.dir;
      if (Math.abs(ahead) > 40) continue;
      const speedAlong = other.dir === car.dir ? other.speed : -other.speed;
      blockers.add(ahead, other.laneState.lateral, speedAlong, TRAFFIC_HALF_WIDTH);
    }
    const choice = pickRecycleSlot(
      car.profile,
      car.dir,
      TRAFFIC_HALF_WIDTH,
      blockers.items,
      car.laneState.lane,
      TRAFFIC_HALF_LENGTH,
      RECYCLE_MARGIN,
    );
    if (!choice.clear) {
      this.recycleDeferrals++;
      return false;
    }
    car.s = spawnS;
    resetLaneAt(car.laneState, car.profile, car.dir, choice.lane, 0);
    car.laneState.laneCooldown = 0.8 + this.rand() * 1.5;
    car.speed = car.cruise;
    car.stun = 0;
    car.bump = 0;
    car.parked = false;
    car.respawnTimer = 0;
    car.respawns++;
    this.respawns++;
    this.placeCar(car);
    return true;
  }

  /**
   * Deepest overlap between the player's two-circle footprint and this car's
   * oriented box. Writes the box -> player contact normal into hitNx/hitNz
   * and returns penetration depth (0 = no contact). Allocation-free.
   */
  private detectPlayerContact(
    car: TrafficCar,
    px: number,
    pz: number,
    pfx: number,
    pfz: number,
  ): number {
    const cfx = car.fx;
    const cfz = car.fz;
    const crx = car.rx;
    const crz = car.rz;
    const cx = car.group.position.x;
    const cz = car.group.position.z;
    let best = 0;
    let bestNx = 0;
    let bestNz = 0;
    for (let end = -1; end <= 1; end += 2) {
      const qx = px + pfx * PLAYER_CIRCLE_OFFSET * end;
      const qz = pz + pfz * PLAYER_CIRCLE_OFFSET * end;
      const dx = qx - cx;
      const dz = qz - cz;
      const localF = dx * cfx + dz * cfz;
      const localR = dx * crx + dz * crz;
      const nearF = clamp(localF, -TRAFFIC_HALF_LENGTH, TRAFFIC_HALF_LENGTH);
      const nearR = clamp(localR, -TRAFFIC_HALF_WIDTH, TRAFFIC_HALF_WIDTH);
      const dF = localF - nearF;
      const dR = localR - nearR;
      const d2 = dF * dF + dR * dR;
      let pen: number;
      let nF: number;
      let nR: number;
      if (d2 > 1e-8) {
        const dist = Math.sqrt(d2);
        if (dist >= PLAYER_CIRCLE_RADIUS) continue;
        pen = PLAYER_CIRCLE_RADIUS - dist;
        nF = dF / dist;
        nR = dR / dist;
      } else {
        const faceF = TRAFFIC_HALF_LENGTH - Math.abs(localF);
        const faceR = TRAFFIC_HALF_WIDTH - Math.abs(localR);
        if (faceF < faceR) {
          nF = localF >= 0 ? 1 : -1;
          nR = 0;
          pen = faceF + PLAYER_CIRCLE_RADIUS;
        } else {
          nF = 0;
          nR = localR >= 0 ? 1 : -1;
          pen = faceR + PLAYER_CIRCLE_RADIUS;
        }
      }
      if (pen > best) {
        best = pen;
        bestNx = nF * cfx + nR * crx;
        bestNz = nF * cfz + nR * crz;
      }
    }
    this.hitPen = best;
    this.hitNx = bestNx;
    this.hitNz = bestNz;
    return best;
  }

  /**
   * Hard NPC-NPC separation using real 2D orientated-box SAT contacts.
   * Longitudinal contacts push along each car's arc length; side contacts
   * become clamped lateral impulses that enter lane recovery. Runs a few
   * iterations so chain contacts settle without allocations.
   */
  private resolveCollisions(): void {
    const cars = this.cars;
    const n = cars.length;
    if (n < 2) return;
    const reach = NPC_HALF_LENGTH * 2 + 1.2;
    const reachSq = reach * reach;
    const contact = this.contact;
    let touched = false;

    for (let i = 0; i < n; i++) {
      const car = cars[i];
      if (!car.group.visible || car.parked) continue;
      const st = car.laneState;
      car.preS = car.s;
      car.preLateral = st.lateral;
      car.preLateralVel = st.lateralVel;
      car.preLane = st.lane;
      car.preTargetLane = st.targetLane;
      car.prePhase = st.phase;
      car.preTimer = st.timer;
      car.preRecoveryLane = st.recoveryLane;
      car.preChanging = st.changing;
      car.preChangeElapsed = st.changeElapsed;
      car.preChangeDuration = st.changeDuration;
      car.preLaneCooldown = st.laneCooldown;
    }

    for (let iter = 0; iter < NPC_RESOLVE_ITERATIONS; iter++) {
      let moved = false;
      for (let i = 0; i < n; i++) {
        const a = cars[i];
        if (!a.group.visible || a.parked) continue;
        const ax = a.group.position.x;
        const az = a.group.position.z;
        for (let j = i + 1; j < n; j++) {
          const b = cars[j];
          if (!b.group.visible || b.parked) continue;
          const dx = b.group.position.x - ax;
          const dz = b.group.position.z - az;
          if (dx * dx + dz * dz > reachSq) continue;

          const hit = satObbContactNumbers(
            ax,
            az,
            a.yaw,
            NPC_HALF_LENGTH,
            NPC_HALF_WIDTH,
            b.group.position.x,
            b.group.position.z,
            b.yaw,
            NPC_HALF_LENGTH,
            NPC_HALF_WIDTH,
            NPC_CONTACT_MARGIN,
            contact,
          );
          if (!hit) continue;

          const halfDepth = (contact.depth + 0.03) * 0.5;
          const nx = contact.nx;
          const nz = contact.nz;
          const nAlongA = nx * a.fx + nz * a.fz;
          const nLatA = nx * a.rx + nz * a.rz;
          const nAlongB = nx * b.fx + nz * b.fz;
          const nLatB = nx * b.rx + nz * b.rz;
          const longitudinal = Math.abs(nAlongA) >= Math.abs(nLatA) * 1.05;

          if (longitudinal) {
            a.s -= a.dir * nAlongA * halfDepth;
            b.s += b.dir * nAlongB * halfDepth;
          } else {
            const desiredA = -a.dir * nLatA * halfDepth;
            const beforeA = a.laneState.lateral;
            const wasRecoverA = a.laneState.phase === 'recover';
            applyLaneImpulse(a.laneState, a.profile, NPC_HALF_WIDTH, desiredA);
            if (!wasRecoverA) {
              a.recoveries++;
              this.recoveries++;
            }
            const residA = Math.abs(desiredA) - Math.abs(a.laneState.lateral - beforeA);

            const desiredB = b.dir * nLatB * halfDepth;
            const beforeB = b.laneState.lateral;
            const wasRecoverB = b.laneState.phase === 'recover';
            applyLaneImpulse(b.laneState, b.profile, NPC_HALF_WIDTH, desiredB);
            if (!wasRecoverB) {
              b.recoveries++;
              this.recoveries++;
            }
            const residB = Math.abs(desiredB) - Math.abs(b.laneState.lateral - beforeB);

            /* Also apply the longitudinal projection; if a side clamp ate
               part of the lateral push, add the residual along travel so the
               pair always separates. */
            a.s -= a.dir * nAlongA * halfDepth;
            b.s += b.dir * nAlongB * halfDepth;
            const resid = Math.max(residA, residB);
            if (resid > 1e-3) {
              const dirSign = nAlongA >= 0 ? 1 : -1;
              a.s -= a.dir * dirSign * resid * 0.5;
              b.s += b.dir * dirSign * resid * 0.5;
            }
          }

          const sameDir = a.dir === b.dir && a.fx * b.fx + a.fz * b.fz > 0.5;
          if (sameDir && longitudinal) {
            /* Rear car yields: match the leader's speed and plant briefly. */
            const af = dx * a.fx + dz * a.fz;
            const rear = af >= 0 ? a : b;
            const front = af >= 0 ? b : a;
            if (rear.speed > front.speed) rear.speed = front.speed;
            rear.stun = Math.max(rear.stun, 0.9);
            front.stun = Math.max(front.stun, 0.35);
            rear.bump = Math.max(rear.bump, 0.45);
            front.bump = Math.max(front.bump, 0.2);
          } else if (sameDir) {
            /* Side contact: scrub speed, short discipline hold; both lane
               states already entered recovery toward legal centres. */
            a.speed *= 0.86;
            b.speed *= 0.86;
            a.stun = Math.max(a.stun, 0.4);
            b.stun = Math.max(b.stun, 0.4);
            a.bump = Math.max(a.bump, 0.3);
            b.bump = Math.max(b.bump, 0.3);
          } else {
            /* Opposing / cross-route cut-in: brake both and recover. */
            if (a.speed > 4.5) a.speed = 4.5;
            if (b.speed > 4.5) b.speed = 4.5;
            a.stun = Math.max(a.stun, 0.85);
            b.stun = Math.max(b.stun, 0.85);
            a.bump = Math.max(a.bump, 0.5);
            b.bump = Math.max(b.bump, 0.5);
          }
          this.npcContacts++;
          moved = true;
          touched = true;
        }
      }
      if (!moved) break;
      for (let i = 0; i < n; i++) {
        const car = cars[i];
        if (!car.group.visible || car.parked) continue;
        if (car.spline.closed) {
          car.s = wrapArc(car.s, car.spline.length);
        } else {
          car.s = clamp(
            car.s,
            ROUTE_EDGE_MARGIN,
            Math.max(ROUTE_EDGE_MARGIN, car.spline.length - ROUTE_EDGE_MARGIN),
          );
        }
        this.placeCar(car);
      }
    }

    /* Static re-check: an NPC pushed by SAT separation must never end the
       frame inside a prop, tree, building or rail. Revert its pre-SAT pose
       (the next frame's lane controller recovers cleanly). */
    const probe = this.laneObstacleProbe;
    if (probe && touched) {
      const clearance = NPC_HALF_LENGTH + 0.1;
      for (let i = 0; i < n; i++) {
        const car = cars[i];
        if (!car.group.visible || car.parked) continue;
        if (probe(car.collider.x, car.collider.z, clearance)) {
          const st = car.laneState;
          car.s = car.preS;
          st.lateral = car.preLateral;
          st.lateralVel = car.preLateralVel;
          st.lane = car.preLane;
          st.targetLane = car.preTargetLane;
          st.phase = car.prePhase;
          st.timer = car.preTimer;
          st.recoveryLane = car.preRecoveryLane;
          st.changing = car.preChanging;
          st.changeElapsed = car.preChangeElapsed;
          st.changeDuration = car.preChangeDuration;
          st.laneCooldown = car.preLaneCooldown;
          this.placeCar(car);
        }
      }
    }
  }

  /* ---------------------------------------------------------------- */
  /* Dynamic colliders for the player car                              */
  /* ---------------------------------------------------------------- */

  /**
   * ColliderWorld-compatible query: appends one reusable collider per live
   * traffic car whose footprint overlaps the query circle. `kind: 'traffic'`
   * selects the car-on-car crash response in `Car`. Does not clear `out`
   * (the orchestrator runs props.queryNear first). Allocation-free.
   */
  queryNear(x: number, z: number, radius: number, out: Collider[]): Collider[] {
    if (this.disposed || this.cars.length === 0) return out;
    if (!Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(radius)) return out;
    const reach = radius > 0 ? radius : 0;
    for (let i = 0; i < this.cars.length; i++) {
      const car = this.cars[i];
      if (!car.group.visible || car.parked) continue;
      const c = car.collider;
      if (!Number.isFinite(c.x) || !Number.isFinite(c.z)) continue;
      if (colliderPointDistance(x, z, c) <= reach && !out.includes(c)) out.push(c);
    }
    return out;
  }

  /** Swept broadphase matching the player's continuous solver. */
  querySwept(
    x0: number,
    z0: number,
    x1: number,
    z1: number,
    radius: number,
    out: Collider[],
  ): Collider[] {
    if (this.disposed || this.cars.length === 0) return out;
    if (
      !Number.isFinite(x0) ||
      !Number.isFinite(z0) ||
      !Number.isFinite(x1) ||
      !Number.isFinite(z1) ||
      !Number.isFinite(radius)
    ) {
      return out;
    }
    const reach = radius > 0 ? radius : 0;
    for (let i = 0; i < this.cars.length; i++) {
      const car = this.cars[i];
      if (!car.group.visible || car.parked) continue;
      const c = car.collider;
      if (!Number.isFinite(c.x) || !Number.isFinite(c.z)) continue;
      if (segmentColliderDistance(x0, z0, x1, z1, c) <= reach && !out.includes(c)) {
        out.push(c);
      }
    }
    return out;
  }

  /* ---------------------------------------------------------------- */
  /* GLB visual upgrade                                                */
  /* ---------------------------------------------------------------- */

  private async upgradeVisuals(): Promise<void> {
    if (this.modelsRequested) return;
    this.modelsRequested = true;
    let kit: TrafficKit;
    try {
      kit = await loadTrafficKit();
    } catch {
      /* No GLB available: every car keeps its fallback visuals. */
      return;
    }
    if (this.disposed) return;
    for (let i = 0; i < this.cars.length; i++) {
      const car = this.cars[i];
      if (car.visual) continue;
      try {
        this.attachVisual(car, kit);
      } catch {
        /* keep fallback */
      }
    }
  }

  private attachVisual(car: TrafficCar, kit: TrafficKit): void {
    const root = new THREE.Group();
    const detailed = car.detailed;
    const paint = new THREE.Mesh(
      kit.paint,
      this.trafficPaintMats[((car.index % this.trafficPaintMats.length) + this.trafficPaintMats.length) % this.trafficPaintMats.length],
    );
    paint.castShadow = detailed;
    paint.receiveShadow = true;
    root.add(paint);

    const body = new THREE.Mesh(kit.bodyStatic, this.trafficStaticMat);
    body.castShadow = detailed;
    body.receiveShadow = true;
    root.add(body);

    const head = new THREE.Mesh(kit.headlights, this.trafficHeadMat);
    head.castShadow = false;
    root.add(head);

    const tailMat = new THREE.MeshStandardMaterial({
      color: 0x2a0606,
      emissive: 0xff1616,
      emissiveIntensity: car.brakeLit ? 4.3 : 0.7,
      roughness: 0.3,
      metalness: 0,
    });
    const tail = new THREE.Mesh(kit.taillights, tailMat);
    tail.castShadow = false;
    root.add(tail);

    const wheels: THREE.Mesh[] = [];
    for (let w = 0; w < kit.wheels.length; w++) {
      const wheel = new THREE.Mesh(detailed ? kit.wheels[w] : kit.lowWheel, this.trafficStaticMat);
      wheel.position.copy(kit.wheelCenters[w]);
      wheel.rotation.x = car.wheelSpin;
      wheel.castShadow = detailed;
      wheel.receiveShadow = true;
      root.add(wheel);
      wheels.push(wheel);
    }

    if (Number.isFinite(kit.wheelRadius) && kit.wheelRadius > 0.15 && kit.wheelRadius < 0.8) {
      car.wheelRadius = kit.wheelRadius;
    }
    car.visual = {
      root,
      wheels,
      setDetailed(isDetailed: boolean): void {
        paint.castShadow = isDetailed;
        body.castShadow = isDetailed;
        for (let w = 0; w < wheels.length; w++) {
          wheels[w].geometry = isDetailed ? kit.wheels[w] : kit.lowWheel;
          wheels[w].castShadow = isDetailed;
        }
      },
      setWheelsVisible(visible: boolean): void {
        for (let w = 0; w < wheels.length; w++) wheels[w].visible = visible;
      },
      setBrakes(level: number): void {
        tailMat.emissiveIntensity = 0.7 + 3.6 * level;
      },
      dispose(): void {
        root.removeFromParent();
        tailMat.dispose();
      },
    };
    car.group.add(root);
    car.fallback.visible = false;
    car.visual.setWheelsVisible(detailed);
  }

  /* ---------------------------------------------------------------- */
  /* Spawning                                                          */
  /* ---------------------------------------------------------------- */

  private tryInit(playerPos: THREE.Vector3): void {
    const all = this.roads.splines;
    if (!all || all.length === 0) return;
    let candidates: RoadSpline[] = [];
    for (let i = 0; i < all.length; i++) {
      if (all[i].id.includes('rally')) continue;
      if (all[i].samples.length >= 2 && all[i].length > 1) candidates.push(all[i]);
    }
    if (candidates.length === 0) return;

    // Every road carries traffic, including the connector spurs. Weight by
    // character and length so longer routes get proportionally more cars.
    const weight = (s: RoadSpline): number => {
      const id = s.id.toLowerCase();
      const kind = profileForRoad(s.id, s.width).kind;
      let base = 1.05;
      if (kind === 'town') base = 1.5;
      else if (kind === 'highway') base = 1.9;
      else if (kind === 'valley') base = 1.35;
      if (!s.closed || id.includes('connector')) base *= 0.62;
      return base * clamp(s.length / 1500, 0.5, 2.4);
    };
    if (candidates.length > TRAFFIC_COUNT) {
      candidates.sort((a, b) => weight(b) - weight(a));
      candidates = candidates.slice(0, TRAFFIC_COUNT);
    }

    const weights = candidates.map(weight);
    const assignments: number[][] = candidates.map(() => []);

    for (let n = 0; n < TRAFFIC_COUNT; n++) {
      let index = 0;
      if (n < candidates.length) {
        index = n;
      } else {
        let best = Infinity;
        for (let j = 0; j < candidates.length; j++) {
          const ratio = (assignments[j].length + 0.1) / weights[j];
          if (ratio < best) {
            best = ratio;
            index = j;
          }
        }
      }
      assignments[index].push(n);
    }

    /* Phase each loop so one car starts ~90 m from the player's nearest point. */
    const px = playerPos && Number.isFinite(playerPos.x) ? playerPos.x : 0;
    const pz = playerPos && Number.isFinite(playerPos.z) ? playerPos.z : 0;

    let carIndex = 0;
    for (let j = 0; j < candidates.length; j++) {
      const spline = candidates[j];
      const count = assignments[j].length;
      const anchor = this.nearestDistance(spline, px, pz);
      const spacing = spline.length / Math.max(1, count);
      const profile = profileForRoad(spline.id, spline.width);
      const kind = profile.kind;
      const perDir = Math.max(1, profile.lanesPerDir);
      const lo = ROUTE_EDGE_MARGIN;
      const hi = Math.max(lo, spline.length - ROUTE_EDGE_MARGIN);
      for (let ordinal = 0; ordinal < count; ordinal++) {
        /* Alternate directions so every loop carries two-way traffic. */
        const dir: 1 | -1 = ordinal % 2 === 0 ? 1 : -1;
        const cruise = this.cruiseFor(kind);
        const jitter = (this.rand() - 0.5) * (ordinal === 0 ? 12 : spacing * 0.14);
        let s: number;
        if (spline.closed) {
          s = wrapArc(anchor + 80 + ordinal * spacing + jitter, spline.length);
        } else {
          /* Open connectors spread along their full route (same direction
             lifecycle, never an endpoint flip). */
          s = clamp(((ordinal + 0.5) / count) * spline.length + jitter, lo, hi);
        }
        /* Spread both directions across every lane so two-way traffic is
           visible in all three highway lanes, not just the inside pair. */
        const slot = perDir <= 1 ? 0 : Math.floor(ordinal / 2) % perDir;
        const car = this.makeCar(carIndex, spline, profile, dir, s, slot, cruise);
        car.laneState.laneCooldown = 0.7 + this.rand() * 4.2;
        this.cars.push(car);
        carIndex++;
      }
    }

    this.validateLaneObstacles(candidates);
    this.initialized = true;
    void this.upgradeVisuals();
  }

  /** Init-time validation: count static colliders sitting inside any lane. */
  private validateLaneObstacles(splines: RoadSpline[]): void {
    const probe = this.laneObstacleProbe;
    if (!probe) return;
    let samples = 0;
    let hits = 0;
    for (let si = 0; si < splines.length; si++) {
      const spline = splines[si];
      const profile = profileForRoad(spline.id, spline.width);
      const lanes = Math.max(1, profile.lanesPerDir);
      const stepLen = Math.max(12, spline.length / 180);
      for (let s = 0; s < spline.length; s += stepLen) {
        this.sampleAt(spline, s, this.probePoint, this.probeTangent);
        const tx = this.probeTangent.x;
        const tz = this.probeTangent.z;
        for (let lane = 0; lane < lanes; lane++) {
          const lat = laneCenterOffset(profile, lane, 1);
          const x = this.probePoint.x + tz * lat;
          const z = this.probePoint.z - tx * lat;
          samples++;
          if (probe(x, z, TRAFFIC_HALF_WIDTH)) hits++;
        }
      }
    }
    this.laneObstacleSamples = samples;
    this.laneObstaclePoints = hits;
  }

  private nearestDistance(spline: RoadSpline, x: number, z: number): number {
    const samples = spline.samples;
    let best = Infinity;
    let bestS = 0;
    for (let i = 0; i < samples.length; i++) {
      const p = samples[i].point;
      const dx = p.x - x;
      const dz = p.z - z;
      const d = dx * dx + dz * dz;
      if (d < best) {
        best = d;
        bestS = samples[i].distance;
      }
    }
    return Number.isFinite(bestS) ? bestS : 0;
  }

  private makeCar(
    index: number,
    spline: RoadSpline,
    profile: RoadProfile,
    dir: 1 | -1,
    s: number,
    laneIndex: number,
    cruise: number,
  ): TrafficCar {
    const group = new THREE.Group();
    const fallback = new THREE.Group();
    group.add(fallback);

    const bodyMat =
      this.bodyMats[((index % this.bodyMats.length) + this.bodyMats.length) % this.bodyMats.length];
    const body = new THREE.Mesh(this.bodyGeo, bodyMat);
    body.position.y = 0.55;
    body.castShadow = true;
    fallback.add(body);

    const cabin = new THREE.Mesh(this.cabinGeo, this.glassMat);
    cabin.position.set(0, 0.93, -0.24);
    cabin.castShadow = true;
    fallback.add(cabin);

    const wheels: THREE.Mesh[] = [];
    const wx = 0.76;
    const wz = 1.25;
    for (const x of [-wx, wx]) {
      for (const z of [wz, -wz]) {
        const wheel = new THREE.Mesh(this.wheelGeo, this.wheelMat);
        wheel.position.set(x, FALLBACK_WHEEL_RADIUS, z);
        wheel.castShadow = true;
        fallback.add(wheel);
        wheels.push(wheel);
      }
    }

    for (const x of [-0.56, 0.56]) {
      const lamp = new THREE.Mesh(this.lightGeo, this.headMat);
      lamp.position.set(x, 0.62, 2.03);
      fallback.add(lamp);
    }

    const brakeMat = new THREE.MeshStandardMaterial({
      color: 0x2a0606,
      emissive: 0xff1616,
      emissiveIntensity: 0.35,
      roughness: 0.3,
    });
    for (const x of [-0.56, 0.56]) {
      const lamp = new THREE.Mesh(this.tailGeo, brakeMat);
      lamp.position.set(x, 0.62, -2.03);
      fallback.add(lamp);
    }

    this.group.add(group);

    const laneState = initLaneState(profile, dir, laneIndex, 0);
    const car: TrafficCar = {
      index,
      group,
      fallback,
      fallbackBrakeMat: brakeMat,
      fallbackWheels: wheels,
      visual: null,
      detailed: false,
      brakeLit: false,
      spline,
      profile,
      kind: profile.kind,
      s,
      dir,
      laneState,
      speed: cruise,
      cruise,
      wheelSpin: 0,
      wheelRadius: WHEEL_RADIUS,
      wobblePhase: (index % 11) * 0.57,
      fx: 0,
      fz: 1,
      rx: 1,
      rz: 0,
      yaw: 0,
      tangentYaw: 0,
      pathYaw: 0,
      collider: {
        id: `traffic-${index}`,
        x: 0,
        y: 0,
        z: 0,
        radius: TRAFFIC_COLLIDER_RADIUS,
        height: TRAFFIC_COLLIDER_HEIGHT,
        kind: 'traffic',
        halfLength: TRAFFIC_HALF_LENGTH,
        halfWidth: TRAFFIC_HALF_WIDTH,
        yaw: 0,
        vx: 0,
        vz: 0,
        prevX: 0,
        prevZ: 0,
        prevYaw: 0,
      },
      preS: s,
      preLateral: 0,
      preLateralVel: 0,
      preLane: 0,
      preTargetLane: 0,
      prePhase: 'cruise',
      preTimer: 0,
      preRecoveryLane: 0,
      preChanging: false,
      preChangeElapsed: 0,
      preChangeDuration: 0,
      preLaneCooldown: 0,
      bump: 0,
      stun: 0,
      parked: false,
      respawnTimer: 0,
      laneChanges: 0,
      respawns: 0,
      recoveries: 0,
    };
    this.placeCar(car);
    return car;
  }

  private placeCar(car: TrafficCar): void {
    const spline = car.spline;
    const st = car.laneState;
    const profile = car.profile;
    if (!Number.isFinite(car.s)) car.s = 0;
    if (spline.closed) {
      car.s = wrapArc(car.s, spline.length);
    } else {
      car.s = clamp(car.s, 0, spline.length);
    }
    if (!Number.isFinite(st.lateral)) {
      resetLaneAt(st, profile, car.dir, st.lane, 0);
    }
    if (!Number.isFinite(st.lateralVel)) st.lateralVel = 0;
    st.lateral = clampLateralToSide(profile, car.dir, st.lateral, TRAFFIC_HALF_WIDTH);
    if (!Number.isFinite(car.speed)) car.speed = 0;

    this.sampleAt(spline, car.s, this.point, this.tangent);
    const fx = this.tangent.x * car.dir;
    const fz = this.tangent.z * car.dir;
    const len = Math.hypot(fx, fz);
    if (len > 1e-5 && Number.isFinite(len)) {
      car.fx = fx / len;
      car.fz = fz / len;
    }
    if (!Number.isFinite(car.fx) || !Number.isFinite(car.fz)) {
      car.fx = 0;
      car.fz = 1;
    }
    /* Travel-right vector. */
    car.rx = car.fz;
    car.rz = -car.fx;
    /* Tangent-fixed right = dir * travel-right = (tz, -tx). */
    const rxFixed = car.rx * car.dir;
    const rzFixed = car.rz * car.dir;

    let x = this.point.x + rxFixed * st.lateral;
    let z = this.point.z + rzFixed * st.lateral;
    if (!Number.isFinite(x)) x = finite(this.point.x);
    if (!Number.isFinite(z)) z = finite(this.point.z);
    const rawY = this.world.heightAt(x, z);
    const y = Number.isFinite(rawY) ? rawY : 0;

    const tangentYaw = Math.atan2(car.fx, car.fz);
    /* Yaw follows the actual path: lateral velocity adds a heading offset so
       the car never crabs sideways during lane changes or recovery. */
    const yaw = travelPathYaw(tangentYaw, st, car.speed);
    car.tangentYaw = tangentYaw;
    car.pathYaw = yaw;
    car.yaw = yaw;

    car.group.position.set(x, y + 0.02, z);
    const col = car.collider;
    col.x = x;
    col.y = y;
    col.z = z;
    col.yaw = yaw;
    col.vx = car.fx * car.speed;
    col.vz = car.fz * car.speed;
    if (!Number.isFinite(car.bump)) car.bump = 0;
    if (!Number.isFinite(car.stun)) car.stun = 0;

    const hAhead = this.world.heightAt(x + car.fx * 1.4, z + car.fz * 1.4);
    const hBehind = this.world.heightAt(x - car.fx * 1.4, z - car.fz * 1.4);
    const pitch = clamp(
      Number.isFinite(hAhead) && Number.isFinite(hBehind)
        ? Math.atan2(hBehind - hAhead, 2.8) * 0.7
        : 0,
      -0.25,
      0.25,
    );
    car.group.rotation.set(pitch, yaw, 0, 'YXZ');
  }

  /**
   * Interpolate a point + tangent at arc length `s`. Handles closed loops
   * (wrapping the last -> first segment) and open splines.
   */
  private sampleAt(
    spline: RoadSpline,
    s: number,
    outPoint: THREE.Vector3,
    outTangent: THREE.Vector3,
  ): void {
    const samples = spline.samples;
    const n = samples.length;
    if (n === 0) {
      outPoint.set(0, 0, 0);
      outTangent.set(0, 0, 1);
      return;
    }
    if (n === 1) {
      outPoint.copy(samples[0].point);
      outTangent.copy(samples[0].tangent);
      return;
    }

    let dist = s;
    if (spline.closed) {
      if (spline.length > 0) {
        dist %= spline.length;
        if (dist < 0) dist += spline.length;
      }
    } else {
      dist = clamp(dist, 0, spline.length);
    }

    let i = 0;
    if (dist <= samples[0].distance) {
      i = 0;
    } else if (dist >= samples[n - 1].distance) {
      i = n - 1;
    } else {
      let lo = 0;
      let hi = n - 1;
      while (lo + 1 < hi) {
        const mid = (lo + hi) >> 1;
        if (samples[mid].distance <= dist) lo = mid;
        else hi = mid;
      }
      i = lo;
    }

    const p0 = samples[i];
    let p1: (typeof samples)[number];
    let span: number;
    if (i === n - 1) {
      if (!spline.closed) {
        outPoint.copy(p0.point);
        outTangent.copy(p0.tangent);
        return;
      }
      p1 = samples[0];
      span = spline.length - p0.distance + p1.distance;
    } else {
      p1 = samples[i + 1];
      span = p1.distance - p0.distance;
    }
    let t = span > 1e-6 ? (dist - p0.distance) / span : 0;
    if (i === n - 1 && spline.closed && dist < p0.distance) {
      t = span > 1e-6 ? (dist + spline.length - p0.distance) / span : 0;
    }
    t = clamp(t, 0, 1);
    outPoint.copy(p0.point).lerp(p1.point, t);
    outTangent.copy(p0.tangent).lerp(p1.tangent, t);
    if (outTangent.lengthSq() < 1e-8) outTangent.copy(p0.tangent);
    if (outTangent.lengthSq() < 1e-8 || !Number.isFinite(outTangent.x) || !Number.isFinite(outTangent.z)) {
      outTangent.set(0, 0, 1);
    }
    outTangent.normalize();
  }

  private cruiseFor(kind: RoadKind): number {
    if (kind === 'highway') return lerp(18, 24, this.rand());
    if (kind === 'town') return lerp(9, 13, this.rand());
    if (kind === 'connector') return lerp(11, 15, this.rand());
    return lerp(12, 17, this.rand());
  }

  private rand(): number {
    this.randState = (Math.imul(this.randState, 1664525) + 1013904223) >>> 0;
    return this.randState / 4294967296;
  }

  /* ---------------------------------------------------------------- */
  /* QA / debug readback + deterministic scenario staging              */
  /* ---------------------------------------------------------------- */

  /**
   * Per-car lane-AI readback. `includeHidden` also returns cars beyond the
   * readable range and parked open-route cars (needed for full-fleet QA).
   */
  mapTrafficState(includeHidden = false): TrafficCarState[] {
    const out: TrafficCarState[] = [];
    for (let i = 0; i < this.cars.length; i++) {
      const car = this.cars[i];
      if (!includeHidden && (!car.group.visible || car.parked)) continue;
      const st = car.laneState;
      const laneCenter = laneCenterOf(car.profile, st.lane, st.dir);
      out.push({
        index: car.index,
        x: car.collider.x,
        z: car.collider.z,
        yaw: car.yaw,
        speed: car.speed,
        stun: car.stun,
        spline: car.spline.id,
        splineLength: car.spline.length,
        splineClosed: car.spline.closed,
        profileKind: car.kind,
        s: car.s,
        dir: car.dir,
        lane: st.lane,
        targetLane: st.targetLane,
        recoveryLane: st.recoveryLane,
        phase: st.phase,
        timer: st.timer,
        lateral: st.lateral,
        laneCenter,
        laneOffset: st.lateral - laneCenter,
        lateralVel: st.lateralVel,
        safeMargin: Math.max(0.05, car.profile.laneWidth * 0.5 - TRAFFIC_HALF_WIDTH - 0.12),
        laneWidth: car.profile.laneWidth,
        lanesPerDir: car.profile.lanesPerDir,
        tangentYaw: car.tangentYaw,
        pathYaw: car.pathYaw,
        yawError: wrapAngle(car.yaw - car.pathYaw),
        cruise: car.cruise,
        visible: car.group.visible && !car.parked,
        parked: car.parked,
        respawnTimer: car.respawnTimer,
        laneChanges: car.laneChanges,
        recoveries: car.recoveries,
        respawns: car.respawns,
      });
    }
    return out;
  }

  /** QA readback: totals, GLB visuals, visible cars, covered routes, contacts. */
  getStats(): {
    cars: number;
    glb: number;
    visible: number;
    routes: number;
    contacts: number;
    stunned: number;
    overlaps: number;
    laneChanges: number;
    recoveries: number;
    respawns: number;
    deferred: number;
    laneChangeAborts: number;
    parked: number;
    signaling: number;
    changing: number;
    recovering: number;
    laneObstaclePoints: number;
    laneObstacleSamples: number;
  } {
    let glb = 0;
    let visible = 0;
    let stunned = 0;
    let parked = 0;
    let signaling = 0;
    let changing = 0;
    let recovering = 0;
    const routes = new Set<string>();
    for (let i = 0; i < this.cars.length; i++) {
      const c = this.cars[i];
      if (c.visual) glb++;
      if (c.group.visible && !c.parked) visible++;
      if (c.stun > 0) stunned++;
      if (c.parked) parked++;
      if (c.laneState.phase === 'signal') signaling++;
      else if (c.laneState.phase === 'change') changing++;
      else if (c.laneState.phase === 'recover') recovering++;
      routes.add(c.spline.id);
    }
    let overlaps = 0;
    for (let i = 0; i < this.cars.length; i++) {
      const a = this.cars[i];
      if (!a.group.visible || a.parked) continue;
      for (let j = i + 1; j < this.cars.length; j++) {
        const b = this.cars[j];
        if (!b.group.visible || b.parked) continue;
        const dx = b.group.position.x - a.group.position.x;
        const dz = b.group.position.z - a.group.position.z;
        if (dx * dx + dz * dz > (NPC_HALF_LENGTH * 2 + 0.5) * (NPC_HALF_LENGTH * 2 + 0.5)) continue;
        if (
          satObbOverlapNumbers(
            a.group.position.x,
            a.group.position.z,
            a.yaw,
            NPC_HALF_LENGTH,
            NPC_HALF_WIDTH,
            b.group.position.x,
            b.group.position.z,
            b.yaw,
            NPC_HALF_LENGTH,
            NPC_HALF_WIDTH,
            0,
          )
        ) {
          overlaps++;
        }
      }
    }
    return {
      cars: this.cars.length,
      glb,
      visible,
      routes: routes.size,
      contacts: this.npcContacts,
      stunned,
      overlaps,
      laneChanges: this.laneChanges,
      recoveries: this.recoveries,
      respawns: this.respawns,
      deferred: this.recycleDeferrals,
      laneChangeAborts: this.laneChangeAborts,
      parked,
      signaling,
      changing,
      recovering,
      laneObstaclePoints: this.laneObstaclePoints,
      laneObstacleSamples: this.laneObstacleSamples,
    };
  }

  /**
   * QA-only deterministic staging near the player's current position:
   *  - 'lane':     slower leader ahead on the highway so the follower must
   *                signal and change lanes with full clearance;
   *  - 'contact':  lateral contact impulse into recovery on a highway car;
   *  - 'recycle':  hold an open-route car parked at its start with a blocker
   *                in the entry lane (respawn must defer, then succeed once
   *                released via `releaseStage()`);
   *  - 'routeEnd': drive an open-route car at its travel end so it despawns
   *                and re-enters at the start in the same direction.
   */
  stageScenario(mode: TrafficScenarioMode): TrafficScenarioResult | null {
    if (this.cars.length === 0) return null;
    if (mode === 'routeEnd' || mode === 'recycle') return this.stageOpenRouteScenario(mode);
    return this.stageHighwayScenario(mode);
  }

  /** Move the staged stationary recycle blocker aside so respawn can proceed. */
  releaseStage(): boolean {
    const blocker = this.stageBlockerCar;
    const parked = this.stageRecycleCar;
    if (!blocker || !parked) return false;
    const len = blocker.spline.length;
    const target = Math.min(len - 0.5, this.stageRecycleSpawnS + Math.min(42, len * 0.5));
    blocker.s = Math.max(this.stageRecycleSpawnS + 18, target);
    blocker.speed = blocker.cruise;
    blocker.stun = 0;
    blocker.bump = 0;
    blocker.laneState.laneCooldown = 4;
    this.placeCar(blocker);
    this.stageBlockerCar = null;
    this.stageRecycleCar = null;
    return true;
  }

  private findHighwayCar(cars: TrafficCar[]): TrafficCar | null {
    for (let i = 0; i < cars.length; i++) {
      const c = cars[i];
      if (c.kind === 'highway' && c.profile.lanesPerDir >= 3 && c.spline.closed) return c;
    }
    for (let i = 0; i < this.cars.length; i++) {
      const c = this.cars[i];
      if (c.kind === 'highway' && c.profile.lanesPerDir >= 3 && c.spline.closed) return c;
    }
    return null;
  }

  private stageHighwayScenario(mode: 'lane' | 'contact'): TrafficScenarioResult | null {
    const cars = this.cars;
    const seed = this.findHighwayCar(cars);
    if (!seed) return null;
    const spline = seed.spline;
    const profile = seed.profile;
    const len = spline.length;
    const laneCount = profile.lanesPerDir;
    const nLanes = Math.max(1, laneCount);
    const laneIdx = Math.min(1, nLanes - 1);
    const laneCenter = laneCenterOf(profile, laneIdx, 1);
    const anchor = this.nearestDistance(spline, this.lastPlayerX, this.lastPlayerZ);
    const sameRoute: TrafficCar[] = [];
    for (let i = 0; i < cars.length; i++) {
      if (cars[i].spline === spline) sameRoute.push(cars[i]);
    }
    if (sameRoute.length < 2) return null;

    if (mode === 'lane') {
      /* Prefer a pair already travelling in the +s direction. */
      let follower: TrafficCar | null = null;
      let leader: TrafficCar | null = null;
      for (let i = 0; i < sameRoute.length && !leader; i++) {
        const c = sameRoute[i];
        if (c.dir !== 1 || c === this.stageBlockerCar) continue;
        if (!follower) follower = c;
        else leader = c;
      }
      if (!follower || !leader) return null;

      let chosen = NaN;
      let adjLane = -1;
      for (let off = 60; off <= 460 && !Number.isFinite(chosen); off += 8) {
        const s0 = wrapArc(anchor + off, len);
        for (let d = 1; d >= -1; d -= 2) {
          const adj = laneIdx + d;
          if (adj < 0 || adj >= nLanes) continue;
          const adjCenter = laneCenterOf(profile, adj, 1);
          let ok = true;
          for (let k = 0; k < sameRoute.length; k++) {
            const other = sameRoute[k];
            if (other === follower || other === leader || other.parked) continue;
            const rel = forwardAlong(s0, other.s, len);
            if (rel <= -26 || rel >= 54) continue;
            const lat = other.laneState.lateral;
            if (
              Math.abs(lat - laneCenter) < 2.1 ||
              Math.abs(lat - adjCenter) < 2.1
            ) {
              ok = false;
              break;
            }
          }
          if (ok) {
            chosen = s0;
            adjLane = adj;
            break;
          }
        }
      }
      if (!Number.isFinite(chosen) || adjLane < 0) return null;

      const fSpeed = Math.max(18, follower.cruise);
      follower.cruise = Math.max(follower.cruise, fSpeed);
      follower.dir = 1;
      follower.s = chosen;
      follower.speed = fSpeed;
      follower.stun = 0;
      follower.bump = 0;
      follower.parked = false;
      follower.respawnTimer = 0;
      resetLaneAt(follower.laneState, profile, 1, laneIdx, 0);
      follower.laneState.laneCooldown = 0;
      this.placeCar(follower);
      follower.group.visible = true;

      leader.dir = 1;
      leader.s = wrapArc(chosen + 30, len);
      leader.speed = Math.min(leader.cruise * 0.55, fSpeed - 6);
      leader.stun = 0;
      leader.bump = 0;
      leader.parked = false;
      leader.respawnTimer = 0;
      resetLaneAt(leader.laneState, profile, 1, laneIdx, 0);
      leader.laneState.laneCooldown = 8;
      this.placeCar(leader);
      leader.group.visible = true;

      return {
        mode,
        splineId: spline.id,
        index: follower.index,
        blockerIndex: leader.index,
        dir: 1,
        lane: laneIdx,
        targetLane: adjLane,
        recoveryLane: laneIdx,
        s: chosen,
        spawnS: 0,
        length: len,
        beforeLateral: laneCenter,
        afterLateral: laneCenter,
        laneChangeCount: this.laneChanges,
      };
    }

    /* Contact recovery: pick a clear stretch, put one car in the middle lane
       and shove it laterally toward the outer lane. */
    let car: TrafficCar | null = null;
    for (let i = 0; i < sameRoute.length; i++) {
      const c = sameRoute[i];
      if (c === this.stageBlockerCar || c.parked) continue;
      if (!car || c.dir === 1) car = c;
    }
    if (!car) return null;
    const targetLaneIdx = Math.min(laneIdx + 1, nLanes - 1);
    const targetCenter = laneCenterOf(profile, targetLaneIdx, 1);
    const impulse = Math.max(0, Math.min(2.2, (targetCenter - laneCenter) * 0.66 + 0.4));
    let chosen = NaN;
    for (let off = 50; off <= 460 && !Number.isFinite(chosen); off += 8) {
      const s0 = wrapArc(anchor + off, len);
      let ok = true;
      for (let k = 0; k < sameRoute.length; k++) {
        const other = sameRoute[k];
        if (other === car || other.parked) continue;
        const rel = forwardAlong(s0, other.s, len);
        if (rel <= -24 || rel >= 40) continue;
        const lat = other.laneState.lateral;
        if (
          Math.abs(lat - laneCenter) < 2.4 ||
          Math.abs(lat - targetCenter) < 2.4
        ) {
          ok = false;
          break;
        }
      }
      if (ok) chosen = s0;
    }
    if (!Number.isFinite(chosen)) chosen = wrapArc(anchor + 70, len);

    car.dir = 1;
    car.s = chosen;
    car.speed = Math.max(18, car.cruise);
    car.cruise = Math.max(car.cruise, car.speed);
    car.stun = 0;
    car.bump = 0;
    car.parked = false;
    car.respawnTimer = 0;
    resetLaneAt(car.laneState, profile, 1, laneIdx, 0);
    const beforeLateral = car.laneState.lateral;
    applyLaneImpulse(car.laneState, profile, TRAFFIC_HALF_WIDTH, impulse);
    car.laneState.laneCooldown = Math.max(car.laneState.laneCooldown, 4);
    car.recoveries++;
    this.recoveries++;
    this.placeCar(car);
    car.group.visible = true;
    return {
      mode,
      splineId: spline.id,
      index: car.index,
      blockerIndex: -1,
      dir: 1,
      lane: laneIdx,
      targetLane: laneIdx,
      recoveryLane: car.laneState.recoveryLane,
      s: chosen,
      spawnS: 0,
      length: len,
      beforeLateral,
      afterLateral: car.laneState.lateral,
      laneChangeCount: this.laneChanges,
    };
  }

  private stageOpenRouteScenario(mode: 'recycle' | 'routeEnd'): TrafficScenarioResult | null {
    const cars = this.cars;
    /* Group cars by open spline; prefer the longest connector with >= 2 cars. */
    let bestSpline: RoadSpline | null = null;
    const groups = new Map<RoadSpline, TrafficCar[]>();
    for (let i = 0; i < cars.length; i++) {
      const c = cars[i];
      if (c.spline.closed || c.spline.length < 40) continue;
      let g = groups.get(c.spline);
      if (!g) {
        g = [];
        groups.set(c.spline, g);
      }
      g.push(c);
    }
    for (const [spline, g] of groups) {
      if (g.length < 2) continue;
      if (!bestSpline || spline.length > bestSpline.length) bestSpline = spline;
    }
    if (!bestSpline) return null;
    const group = groups.get(bestSpline)!;
    const len = bestSpline.length;
    const spawnS = ROUTE_EDGE_MARGIN;
    const profile = group[0].profile;

    if (mode === 'recycle') {
      const car = group[0];
      const blocker = group[1];
      /* Clear other traffic away from the entry occupancy window. */
      for (let i = 2; i < group.length; i++) {
        const other = group[i];
        if (other === this.stageBlockerCar) continue;
        if (Math.abs(other.s - spawnS) < 20) {
          other.s = clamp(spawnS + 26 + i * 9, ROUTE_EDGE_MARGIN + 1, len - 1);
          this.placeCar(other);
        }
      }
      car.dir = 1;
      car.s = spawnS;
      car.speed = 0;
      car.stun = 0;
      car.bump = 0;
      car.parked = true;
      car.respawnTimer = 0;
      resetLaneAt(car.laneState, profile, 1, 0, 0);
      this.placeCar(car);
      car.group.visible = false;

      blocker.dir = 1;
      blocker.s = clamp(spawnS + 6, ROUTE_EDGE_MARGIN, len - 2);
      blocker.speed = 0;
      blocker.stun = 0;
      blocker.bump = 0;
      blocker.parked = false;
      blocker.respawnTimer = 0;
      resetLaneAt(blocker.laneState, profile, 1, 0, 0);
      this.placeCar(blocker);
      blocker.group.visible = true;
      this.stageBlockerCar = blocker;
      this.stageRecycleCar = car;
      this.stageRecycleSpawnS = spawnS;
      return {
        mode,
        splineId: bestSpline.id,
        index: car.index,
        blockerIndex: blocker.index,
        dir: 1,
        lane: 0,
        targetLane: 0,
        recoveryLane: 0,
        s: spawnS,
        spawnS,
        length: len,
        beforeLateral: 0,
        afterLateral: 0,
        laneChangeCount: this.laneChanges,
      };
    }

    /* routeEnd: pick a free car and place it just before the travel end. */
    let car: TrafficCar | null = null;
    for (let i = group.length - 1; i >= 0; i--) {
      const c = group[i];
      if (c === this.stageBlockerCar || c === this.stageRecycleCar) continue;
      if (!c.parked || c === null) {
        car = c;
        break;
      }
    }
    if (!car) car = group[group.length - 1];
    if (!car) return null;
    let s = Math.max(ROUTE_EDGE_MARGIN + 1, len - ROUTE_EDGE_MARGIN - 0.6);
    for (let attempt = 0; attempt < 12; attempt++) {
      let clear = true;
      for (let i = 0; i < group.length; i++) {
        const other = group[i];
        if (other === car) continue;
        if (other.parked) continue;
        if (other.s > s - 14) {
          clear = false;
          break;
        }
      }
      if (clear) break;
      s = Math.max(ROUTE_EDGE_MARGIN + 1, s - 6);
      if (s <= ROUTE_EDGE_MARGIN + 1) break;
    }
    if (this.stageBlockerCar === car) this.stageBlockerCar = null;
    if (this.stageRecycleCar === car) this.stageRecycleCar = null;
    car.dir = 1;
    car.s = s;
    car.speed = 14;
    car.stun = 0;
    car.bump = 0;
    car.parked = false;
    car.respawnTimer = 0;
    resetLaneAt(car.laneState, profile, 1, 0, 0);
    car.laneState.laneCooldown = 6;
    this.placeCar(car);
    car.group.visible = true;
    return {
      mode,
      splineId: bestSpline.id,
      index: car.index,
      blockerIndex: -1,
      dir: 1,
      lane: 0,
      targetLane: 0,
      recoveryLane: 0,
      s,
      spawnS,
      length: len,
      beforeLateral: 0,
      afterLateral: 0,
      laneChangeCount: this.laneChanges,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.scene.remove(this.group);
    this.stageBlockerCar = null;
    this.stageRecycleCar = null;

    for (let i = 0; i < this.cars.length; i++) {
      const car = this.cars[i];
      if (car.visual) car.visual.dispose();
      car.fallbackBrakeMat.dispose();
      car.visual = null;
    }
    this.cars.length = 0;

    /* Fallback template resources are owned here (shared across cars). */
    this.bodyGeo.dispose();
    this.cabinGeo.dispose();
    this.wheelGeo.dispose();
    this.lightGeo.dispose();
    this.tailGeo.dispose();
    this.glassMat.dispose();
    this.wheelMat.dispose();
    this.headMat.dispose();
    for (let i = 0; i < this.bodyMats.length; i++) this.bodyMats[i].dispose();
    this.trafficStaticMat.dispose();
    this.trafficHeadMat.dispose();
    for (let i = 0; i < this.trafficPaintMats.length; i++) this.trafficPaintMats[i].dispose();
  }
}
