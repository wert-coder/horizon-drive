import * as THREE from 'three';
import type { Collider, RoadSpline, RoadQuery, WorldSampler } from '../core/types';
import { CAR_PAINTS, loadTrafficKit } from './car-model';
import type { TrafficKit } from './car-model';

const TRAFFIC_COUNT = 96;
const LOOK_AHEAD = 25;
const PLAYER_RANGE = 42;
/** Traffic farther than this from the player is hidden (beyond readable range). */
const VISIBLE_RANGE = 1050;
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

/* Following gaps (center-to-center, meters). */
const PLAYER_STOP_GAP = 3.2;
const PLAYER_HARD_GAP = 3.0;
const TRAFFIC_FOLLOW_GAP = 4.8;
const TRAFFIC_HARD_GAP = 4.0;

/* NPC-NPC collision envelope (car half-extents + a small paint gap). */
const NPC_HALF_LENGTH = 2.16;
const NPC_HALF_WIDTH = 0.98;
const NPC_CONTACT_LENGTH = NPC_HALF_LENGTH * 2 + 0.12;
const NPC_CONTACT_WIDTH = NPC_HALF_WIDTH * 2 + 0.08;
const NPC_RESOLVE_ITERATIONS = 3;

const clamp = (v: number, lo: number, hi: number): number =>
  v < lo ? lo : v > hi ? hi : v;
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const finite = (v: number, fallback = 0): number =>
  Number.isFinite(v) ? v : fallback;

type RoadKind = 'highway' | 'mountain' | 'town';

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

/** Lanes per direction and lane geometry, matching the road paint layout. */
function lanesPerDir(spline: RoadSpline, kind: RoadKind): number {
  if (kind !== 'highway') return 1;
  return Math.max(2, Math.round(spline.width / 7));
}

function laneWidthOf(spline: RoadSpline, kind: RoadKind): number {
  if (kind === 'highway') return (spline.width - 1) / (lanesPerDir(spline, kind) * 2);
  const edge = kind === 'town' ? 0.35 : 0.4;
  return (spline.width - 2 * edge) * 0.5;
}

/** Right-hand lane centre offset from the centreline (positive = right). */
function laneOffsetOf(spline: RoadSpline, kind: RoadKind, slot: number): number {
  const half = spline.width * 0.5;
  if (kind === 'highway') {
    const perDir = lanesPerDir(spline, kind);
    const laneW = laneWidthOf(spline, kind);
    const idx = perDir + (((slot % perDir) + perDir) % perDir);
    return -half + 0.5 + (idx + 0.5) * laneW;
  }
  return (spline.width - (kind === 'town' ? 0.7 : 0.8)) * 0.25;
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
  kind: RoadKind;
  s: number;
  dir: 1 | -1;
  /** Positive lane centre distance for the current direction (+dir). */
  laneOffset: number;
  laneWidth: number;
  laneBase: number;
  lane: number;
  bias: number;
  speed: number;
  cruise: number;
  wheelSpin: number;
  /** Wheel radius for spin rate (updated from the GLB wheel centre height). */
  wheelRadius: number;
  fx: number;
  fz: number;
  rx: number;
  rz: number;
  collider: Collider;
  bump: number;
  /** Post-collision plant timer (controls locked until it expires). */
  stun: number;
}

/**
 * Spline-following AI traffic. Cars are distributed across the closed road
 * loops, keep to a lane, slow for the player / other cars ahead, bias
 * sideways when the player is close and yield after contact.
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

  private readonly cars: TrafficCar[] = [];
  private initialized = false;
  private modelsRequested = false;
  private disposed = false;
  private randState = 0x9e3779b9;
  /** NPC-NPC contacts resolved since start (QA/perf readback). */
  private npcContacts = 0;

  private readonly point = new THREE.Vector3();
  private readonly tangent = new THREE.Vector3();
  private hitPen = 0;
  private hitNx = 0;
  private hitNz = 0;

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

  constructor(scene: THREE.Scene, world: WorldSampler, roads: RoadQuery) {
    this.scene = scene;
    this.world = world;
    this.roads = roads;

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

    for (let i = 0; i < this.cars.length; i++) {
      const car = this.cars[i];
      let target = car.cruise;
      /** Max meters the car may advance this step (hard no-penetration guard). */
      let advanceLimit = Infinity;
      let biasTarget = 0;
      const fx = car.fx;
      const fz = car.fz;
      const rx = car.rx;
      const rz = car.rz;
      const cx = car.group.position.x;
      const cz = car.group.position.z;
      const laneW = car.laneWidth;
      const playerFollowLat = Math.min(3.0, Math.max(2.2, laneW * 0.72));
      const playerHardLat = Math.min(2.5, Math.max(1.9, laneW * 0.62));
      const followLat = Math.max(1.8, laneW * 0.58);
      const biasLimit = Math.min(1.7, laneW * 0.45);

      /* Player avoidance: plan a stop before the player, bias away, and
         never drive through them even if they appear right in front. */
      const pdx = px - cx;
      const pdz = pz - cz;
      const pDistSq = pdx * pdx + pdz * pdz;
      if (pDistSq > VISIBLE_RANGE * VISIBLE_RANGE) {
        car.group.visible = false;
        continue;
      }
      car.group.visible = true;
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
      if (pDistSq < PLAYER_RANGE * PLAYER_RANGE) {
        const ahead = pdx * fx + pdz * fz;
        const lateral = pdx * rx + pdz * rz;
        const absLat = Math.abs(lateral);
        if (pDistSq < 100) {
          const pen = this.detectPlayerContact(car, px, pz, pfx, pfz);
          if (pen > 0) {
            /* Direction-aware bodywork contact: a shunt from behind pushes
               this car forward and lets it drive on; being hit at the nose or
               the door brakes it briefly. Position is always separated so the
               pair cannot phase through. */
            const nfx = this.hitNx * fx + this.hitNz * fz;
            const nrx = this.hitNx * rx + this.hitNz * rz;
            const impact = Math.max(
              0,
              -((pvx - fx * car.speed) * this.hitNx + (pvz - fz * car.speed) * this.hitNz),
            );
            const shove = Math.min(0.8, pen * 0.55 + 0.04);
            if (Math.abs(nfx) >= Math.abs(nrx)) {
              car.s -= car.dir * (nfx >= 0 ? 1 : -1) * shove;
              if (nfx < 0) {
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
              car.bias = clamp(
                car.bias - (nrx >= 0 ? 1 : -1) * shove,
                -biasLimit,
                biasLimit,
              );
              if (car.stun <= 0) car.speed *= 0.82;
              car.stun = Math.max(car.stun, 0.35);
              car.bump = Math.max(car.bump, 0.25);
            }
            this.placeCar(car);
          } else if (pDistSq < CONTACT_RADIUS * CONTACT_RADIUS) {
            car.bump = BUMP_TIME;
          }
        }
        if (ahead > 0 && ahead < PLAYER_RANGE && absLat < playerFollowLat) {
          /* Speed from which BRAKE can still stop within (ahead - stopGap). */
          const gap = ahead - PLAYER_STOP_GAP;
          const vAllow = gap > 0 ? Math.sqrt(2 * PLANNING_DECEL * gap) : 0;
          if (vAllow < target) target = vAllow;
        }
        /* Bias aside for a player alongside/ahead, and also for a faster
           player closing from behind so the car yields instead of blocking. */
        if (ahead > -30 && ahead < 18 && absLat < playerFollowLat) {
          biasTarget = (lateral >= 0 ? -1 : 1) * biasLimit;
        }
        if (ahead > 0.6 && absLat < playerHardLat) {
          /* Hard guard for a player genuinely in front of the car. */
          const limit = ahead > PLAYER_HARD_GAP ? ahead - PLAYER_HARD_GAP : 0;
          if (limit < advanceLimit) advanceLimit = limit;
        }
      }

      /* Struck/yield reaction: after a real hit the car is planted briefly
         (zero drive, hard brake), then resumes cruise once clear. */
      const planted = car.stun > 0;
      if (planted) {
        car.stun = Math.max(0, car.stun - step);
        target = 0;
        biasTarget = 0;
      } else if (car.bump > 0) {
        if (target > BUMP_SPEED) target = BUMP_SPEED;
        car.bump = Math.max(0, car.bump - step);
      }

      /* Traffic ahead: follow the same lane, bias around others. */
      for (let j = 0; j < this.cars.length; j++) {
        if (j === i) continue;
        const other = this.cars[j];
        const odx = other.group.position.x - cx;
        const odz = other.group.position.z - cz;
        if (odx * odx + odz * odz > LOOK_AHEAD * LOOK_AHEAD) continue;
        const ahead = odx * fx + odz * fz;
        if (ahead <= 0 || ahead > LOOK_AHEAD) continue;
        const lateral = odx * rx + odz * rz;
        if (Math.abs(lateral) > laneW * 0.94) continue;
        const sameDir = other.fx * fx + other.fz * fz > 0;
        const absLat = Math.abs(lateral);
        if (sameDir) {
          if (absLat < followLat) {
            const gap = ahead - TRAFFIC_FOLLOW_GAP;
            if (gap <= 0) {
              target = 0;
            } else {
              /* Match the leader and only close the gap gently. */
              const follow = Math.min(
                other.speed + gap * 1.2,
                other.speed + Math.sqrt(2 * PLANNING_DECEL * gap),
              );
              if (follow < target) target = follow;
            }
            if (absLat < followLat * 0.9) {
              const limit = ahead > TRAFFIC_HARD_GAP ? ahead - TRAFFIC_HARD_GAP : 0;
              if (limit < advanceLimit) advanceLimit = limit;
            }
          } else {
            const limit = car.cruise * clamp((ahead - 4) / 16, 0.12, 1);
            if (limit < target) target = limit;
          }
          if (ahead < 12) {
            biasTarget += (lateral >= 0 ? -1 : 1) * biasLimit * 0.5;
          }
        } else if (ahead < 18) {
          biasTarget += (lateral >= 0 ? -1 : 1) * biasLimit * 0.65;
        }
      }

      target = finite(target, 0);
      if (target < 0) target = 0;

      /* Lateral bias only shifts while rolling (no strafing on the spot). */
      const laneMove = clamp(car.speed / 2.5, 0, 1);
      const biasStep = Math.min(1, 2.2 * step) * laneMove;
      car.bias = clamp(
        car.bias + (biasTarget - car.bias) * biasStep,
        -biasLimit,
        biasLimit,
      );

      if (!Number.isFinite(car.speed)) car.speed = 0;
      car.speed = Math.max(0, car.speed);
      if (target < car.speed) {
        car.speed = Math.max(target, car.speed - (planted ? BRAKE * 2.0 : BRAKE) * step);
      } else {
        car.speed = Math.min(target, car.speed + ACCEL * step);
      }
      if (!Number.isFinite(car.speed)) car.speed = 0;

      /* Advance along the spline, honoring the hard gap guard. */
      let advance = car.speed * step;
      if (advance > advanceLimit) {
        advance = advanceLimit > 0 ? advanceLimit : 0;
        car.speed = advance / step;
      }
      const spline = car.spline;
      car.s += advance * car.dir;
      if (spline.closed) {
        if (spline.length > 0) {
          car.s %= spline.length;
          if (car.s < 0) car.s += spline.length;
        }
      } else if (car.s < 0) {
        car.s = 0;
        car.dir = 1;
        car.laneBase = car.laneOffset;
      } else if (car.s > spline.length) {
        car.s = spline.length;
        car.dir = -1;
        car.laneBase = -car.laneOffset;
      }

      const desiredLane = car.laneBase + car.bias;
      car.lane += (desiredLane - car.lane) * Math.min(1, 4 * step) * laneMove;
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
   * Hard NPC-NPC separation. The follow logic above keeps same-lane cars
   * apart in normal flow; this pass catches spawn overlaps, lane changes and
   * opposing traffic that would otherwise interpenetrate. Cars are treated as
   * oriented boxes, pushed back along their own spline and, when side-by-side,
   * biased apart. Runs a few iterations so chain contacts settle without
   * allocations.
   */
  private resolveCollisions(): void {
    const cars = this.cars;
    const n = cars.length;
    if (n < 2) return;
    const halfF = NPC_CONTACT_LENGTH * 0.5;
    const halfL = NPC_CONTACT_WIDTH * 0.5;
    const reach = NPC_CONTACT_LENGTH + 1.0;
    const reachSq = reach * reach;

    for (let iter = 0; iter < NPC_RESOLVE_ITERATIONS; iter++) {
      let moved = false;
      for (let i = 0; i < n; i++) {
        const a = cars[i];
        if (!a.group.visible) continue;
        const ax = a.group.position.x;
        const az = a.group.position.z;
        for (let j = i + 1; j < n; j++) {
          const b = cars[j];
          if (!b.group.visible) continue;
          const dx = b.group.position.x - ax;
          const dz = b.group.position.z - az;
          if (dx * dx + dz * dz > reachSq) continue;

          const af = dx * a.fx + dz * a.fz;
          const al = dx * a.rx + dz * a.rz;
          if (Math.abs(af) >= halfF || Math.abs(al) >= halfL) continue;
          const bf = dx * b.fx + dz * b.fz;
          const bl = dx * b.rx + dz * b.rz;
          if (Math.abs(bf) >= halfF || Math.abs(bl) >= halfL) continue;

          const sameDir = a.fx * b.fx + a.fz * b.fz > 0.5;
          if (sameDir) {
            /* Rear car yields: push it back, nudge the leader forward, then
               match speeds so the pair cannot tunnel on the next frame. */
            const aIsRear = af > 0;
            const rear = aIsRear ? a : b;
            const front = aIsRear ? b : a;
            const along = af > 0 ? af : -af;
            const overlap = halfF * 2 - along;
            if (overlap > 0) {
              rear.s -= rear.dir * overlap * 0.55;
              front.s += front.dir * overlap * 0.45;
              if (rear.speed > front.speed) rear.speed = front.speed;
              rear.stun = Math.max(rear.stun, 0.9);
              front.stun = Math.max(front.stun, 0.35);
              rear.bump = Math.max(rear.bump, 0.45);
              front.bump = Math.max(front.bump, 0.2);
              this.npcContacts++;
              moved = true;
            }
            const lateral = Math.abs(al);
            if (lateral < halfL) {
              const side = al >= 0 ? 1 : -1;
              const push = (halfL - lateral) * 0.55;
              a.bias = clamp(a.bias - side * push, -1.7, 1.7);
              b.bias = clamp(b.bias + side * push, -1.7, 1.7);
              moved = true;
            }
          } else {
            /* Opposing directions should never share a lane, but if a
               junction / bias brings them together, separate them on both
               axes (never just brake and let them overlap). */
            const side = al >= 0 ? 1 : -1;
            a.bias = clamp(a.bias - side * 0.75, -1.7, 1.7);
            b.bias = clamp(b.bias + side * 0.75, -1.7, 1.7);
            const alongOverlap = halfF * 2 - Math.abs(af);
            if (alongOverlap > 0) {
              const sgn = af >= 0 ? -1 : 1;
              a.s += sgn * a.dir * alongOverlap * 0.5;
              b.s += sgn * b.dir * alongOverlap * 0.5;
            }
            a.speed = Math.min(a.speed, 4.5);
            b.speed = Math.min(b.speed, 4.5);
            a.stun = Math.max(a.stun, 0.85);
            b.stun = Math.max(b.stun, 0.85);
            a.bump = Math.max(a.bump, 0.5);
            b.bump = Math.max(b.bump, 0.5);
            this.npcContacts++;
            moved = true;
          }
        }
      }
      if (!moved) break;
      for (let i = 0; i < n; i++) {
        const car = cars[i];
        if (!car.group.visible) continue;
        if (car.spline.closed) {
          if (car.spline.length > 0) {
            car.s %= car.spline.length;
            if (car.s < 0) car.s += car.spline.length;
          }
        } else {
          car.s = clamp(car.s, 0, car.spline.length);
        }
        this.placeCar(car);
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
    const reach = Math.max(0, radius) + TRAFFIC_COLLIDER_RADIUS;
    const reachSq = reach * reach;
    for (let i = 0; i < this.cars.length; i++) {
      const c = this.cars[i].collider;
      if (!Number.isFinite(c.x) || !Number.isFinite(c.z)) continue;
      const dx = c.x - x;
      const dz = c.z - z;
      if (dx * dx + dz * dz > reachSq) continue;
      if (!out.includes(c)) out.push(c);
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
      if (all[i].samples.length >= 2 && all[i].length > 1) candidates.push(all[i]);
    }
    if (candidates.length === 0) return;

    // Every road carries traffic, including the connector spurs. Weight by
    // character and length so longer routes get proportionally more cars.
    const weight = (s: RoadSpline): number => {
      const id = s.id.toLowerCase();
      const kind = this.kindOf(s);
      let base = 1.05;
      if (kind === 'town') base = 1.5;
      else if (kind === 'highway') base = 1.9;
      else if (id.includes('valley')) base = 1.35;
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
      const kind = this.kindOf(spline);
      const perDir = lanesPerDir(spline, kind);
      for (let ordinal = 0; ordinal < count; ordinal++) {
        /* Alternate directions so every loop carries two-way traffic. */
        const dir: 1 | -1 = ordinal % 2 === 0 ? 1 : -1;
        const cruise = this.cruiseFor(kind);
        const jitter =
          (this.rand() - 0.5) * (ordinal === 0 ? 12 : spacing * 0.14);
        let s = anchor + 80 + ordinal * spacing + jitter;
        if (spline.closed) {
          s = ((s % spline.length) + spline.length) % spline.length;
        } else {
          s = clamp(s, 0, spline.length);
        }
        /* Spread both directions across every lane so two-way traffic is
           visible in all three highway lanes, not just the inside pair. */
        const slot =
          perDir <= 1 ? 0 : Math.floor(ordinal / 2) % perDir;
        const laneOffset = laneOffsetOf(spline, kind, slot);
        const laneBase = dir * laneOffset;
        const car = this.makeCar(carIndex, spline, kind, dir, s, laneBase, cruise, laneOffset);
        this.cars.push(car);
        carIndex++;
      }
    }

    this.initialized = true;
    void this.upgradeVisuals();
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
    kind: RoadKind,
    dir: 1 | -1,
    s: number,
    laneBase: number,
    cruise: number,
    laneOffset: number,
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
      kind,
      s,
      dir,
      laneOffset,
      laneWidth: laneWidthOf(spline, kind),
      laneBase,
      lane: laneBase,
      bias: 0,
      speed: cruise,
      cruise,
      wheelSpin: 0,
      wheelRadius: WHEEL_RADIUS,
      fx: 0,
      fz: 1,
      rx: 1,
      rz: 0,
      collider: {
        x: 0,
        y: 0,
        z: 0,
        radius: TRAFFIC_COLLIDER_RADIUS,
        height: TRAFFIC_COLLIDER_HEIGHT,
        kind: 'traffic',
        halfLength: TRAFFIC_HALF_LENGTH,
        halfWidth: TRAFFIC_HALF_WIDTH,
        yaw: 0,
      },
      bump: 0,
      stun: 0,
    };
    this.placeCar(car);
    return car;
  }

  private placeCar(car: TrafficCar): void {
    const spline = car.spline;
    if (!Number.isFinite(car.s)) car.s = this.rand() * spline.length;
    if (!Number.isFinite(car.speed)) car.speed = car.cruise * 0.6;
    if (!Number.isFinite(car.lane)) car.lane = car.laneBase;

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
    car.rx = car.fz;
    car.rz = -car.fx;

    let x = this.point.x + car.rx * car.lane;
    let z = this.point.z + car.rz * car.lane;
    if (!Number.isFinite(x)) x = finite(this.point.x);
    if (!Number.isFinite(z)) z = finite(this.point.z);
    const rawY = this.world.heightAt(x, z);
    const y = Number.isFinite(rawY) ? rawY : 0;
    car.group.position.set(x, y + 0.02, z);
    const col = car.collider;
    col.x = x;
    col.y = y;
    col.z = z;
    col.yaw = Math.atan2(car.fx, car.fz);
    col.vx = car.fx * car.speed;
    col.vz = car.fz * car.speed;
    if (!Number.isFinite(car.bump)) car.bump = 0;
    if (!Number.isFinite(car.stun)) car.stun = 0;

    const yaw = col.yaw;
    const hAhead = this.world.heightAt(
      x + car.fx * 1.4,
      z + car.fz * 1.4,
    );
    const hBehind = this.world.heightAt(
      x - car.fx * 1.4,
      z - car.fz * 1.4,
    );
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

  private kindOf(spline: RoadSpline): RoadKind {
    const id = spline.id.toLowerCase();
    if (id.includes('highway') || id.includes('freeway') || id.includes('motorway')) {
      return 'highway';
    }
    if (id.includes('town') || id.includes('city') || id.includes('urban')) {
      return 'town';
    }
    if (id.includes('mountain') || id.includes('hill')) return 'mountain';
    if (id.includes('valley') || id.includes('forest') || id.includes('rural')) return 'mountain';
    if (spline.width >= 14 || spline.length > 3200) return 'highway';
    if (spline.width <= 8.2) return 'town';
    return 'mountain';
  }

  private cruiseFor(kind: RoadKind): number {
    if (kind === 'highway') return lerp(18, 24, this.rand());
    if (kind === 'town') return lerp(9, 13, this.rand());
    return lerp(12, 17, this.rand());
  }

  private rand(): number {
    this.randState = (Math.imul(this.randState, 1664525) + 1013904223) >>> 0;
    return this.randState / 4294967296;
  }


  /** QA/debug readback of the live fleet (positions, headings, stun state). */
  mapTrafficState(): Array<{
    x: number;
    z: number;
    yaw: number;
    speed: number;
    stun: number;
  }> {
    const out: Array<{ x: number; z: number; yaw: number; speed: number; stun: number }> = [];
    for (let i = 0; i < this.cars.length; i++) {
      const car = this.cars[i];
      if (!car.group.visible) continue;
      out.push({
        x: car.collider.x,
        z: car.collider.z,
        yaw: car.collider.yaw ?? 0,
        speed: car.speed,
        stun: car.stun,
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
  } {
    let glb = 0;
    let visible = 0;
    let stunned = 0;
    const routes = new Set<string>();
    for (let i = 0; i < this.cars.length; i++) {
      const c = this.cars[i];
      if (c.visual) glb++;
      if (c.group.visible) visible++;
      if (c.stun > 0) stunned++;
      routes.add(c.spline.id);
    }
    let overlaps = 0;
    for (let i = 0; i < this.cars.length; i++) {
      const a = this.cars[i];
      if (!a.group.visible) continue;
      for (let j = i + 1; j < this.cars.length; j++) {
        const b = this.cars[j];
        if (!b.group.visible) continue;
        const dx = b.group.position.x - a.group.position.x;
        const dz = b.group.position.z - a.group.position.z;
        if (dx * dx + dz * dz > NPC_CONTACT_LENGTH * NPC_CONTACT_LENGTH) continue;
        const af = dx * a.fx + dz * a.fz;
        const al = dx * a.rx + dz * a.rz;
        if (Math.abs(af) < NPC_HALF_LENGTH && Math.abs(al) < NPC_HALF_WIDTH) overlaps++;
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
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.scene.remove(this.group);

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
