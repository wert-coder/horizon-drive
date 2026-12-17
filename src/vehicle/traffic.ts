import * as THREE from 'three';
import type { Collider, RoadSpline, RoadQuery, WorldSampler } from '../core/types';
import { CAR_PAINTS, loadCarModel, paintForIndex } from './car-model';
import type { CarModel } from './car-model';

const TRAFFIC_COUNT = 10;
const LANE_FRACTION = 0.22;
const LOOK_AHEAD = 25;
const PLAYER_RANGE = 42;
const ACCEL = 4.5;
const BRAKE = 10;
/** Deceleration the AI plans with (< BRAKE so it always stops in time). */
const PLANNING_DECEL = 8;
const WHEEL_RADIUS = 0.33;
const FALLBACK_WHEEL_RADIUS = 0.3;
const HEADLIGHT_LEVEL = 0.3;

/* Dynamic collider presented to the player car. */
const TRAFFIC_COLLIDER_RADIUS = 1.35;
const TRAFFIC_COLLIDER_HEIGHT = 1.45;
const CONTACT_RADIUS = 2.75;
const BUMP_TIME = 1.1;
const BUMP_SPEED = 3.5;

/* Following gaps (center-to-center, meters). */
const PLAYER_STOP_GAP = 3.2;
const PLAYER_HARD_GAP = 3.0;
const PLAYER_LATERAL = 4.6;
const PLAYER_HARD_LATERAL = 2.2;
const TRAFFIC_FOLLOW_GAP = 4.8;
const TRAFFIC_HARD_GAP = 4.0;
const TRAFFIC_HARD_LATERAL = 1.7;

const clamp = (v: number, lo: number, hi: number): number =>
  v < lo ? lo : v > hi ? hi : v;
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const finite = (v: number, fallback = 0): number =>
  Number.isFinite(v) ? v : fallback;

type RoadKind = 'highway' | 'mountain' | 'town';

interface TrafficCar {
  index: number;
  group: THREE.Group;
  /** Low-poly placeholder, hidden once the GLB coupe attaches. */
  fallback: THREE.Group;
  fallbackBrakeMat: THREE.MeshStandardMaterial;
  fallbackWheels: THREE.Mesh[];
  /** Real GLB coupe visuals (null until loaded or when loading failed). */
  model: CarModel | null;
  brakeLit: boolean;
  spline: RoadSpline;
  kind: RoadKind;
  s: number;
  dir: 1 | -1;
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
}

/** Free per-instance GLB materials only — template geometry is shared. */
function disposeModelMaterials(model: CarModel): void {
  model.root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    const mat = mesh.material;
    if (Array.isArray(mat)) {
      for (let i = 0; i < mat.length; i++) mat[i].dispose();
    } else if (mat) {
      mat.dispose();
    }
  });
  model.root.removeFromParent();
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

  private readonly point = new THREE.Vector3();
  private readonly tangent = new THREE.Vector3();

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

    scene.add(this.group);
  }

  update(dt: number, playerPos: THREE.Vector3): void {
    if (this.disposed) return;
    if (!this.initialized) this.tryInit(playerPos);
    if (this.cars.length === 0) return;

    const step = clamp(Number.isFinite(dt) ? dt : 0, 0, 0.05);
    if (step <= 0) return;
    const px = playerPos && Number.isFinite(playerPos.x) ? playerPos.x : 0;
    const pz = playerPos && Number.isFinite(playerPos.z) ? playerPos.z : 0;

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

      /* Player avoidance: plan a stop before the player, bias away, and
         never drive through them even if they appear right in front. */
      const pdx = px - cx;
      const pdz = pz - cz;
      const pDistSq = pdx * pdx + pdz * pdz;
      if (pDistSq < PLAYER_RANGE * PLAYER_RANGE) {
        const ahead = pdx * fx + pdz * fz;
        const lateral = pdx * rx + pdz * rz;
        const absLat = Math.abs(lateral);
        if (pDistSq < CONTACT_RADIUS * CONTACT_RADIUS) {
          car.bump = BUMP_TIME;
        }
        if (ahead > 0 && ahead < PLAYER_RANGE && absLat < PLAYER_LATERAL) {
          /* Speed from which BRAKE can still stop within (ahead - stopGap). */
          const gap = ahead - PLAYER_STOP_GAP;
          const vAllow = gap > 0 ? Math.sqrt(2 * PLANNING_DECEL * gap) : 0;
          if (vAllow < target) target = vAllow;
        }
        if (ahead > -1 && ahead < 18 && absLat < PLAYER_LATERAL) {
          biasTarget = (lateral >= 0 ? -1 : 1) * car.spline.width * 0.14;
        }
        if (ahead > 0.6 && absLat < PLAYER_HARD_LATERAL) {
          /* Hard guard for a player genuinely in front of the car. */
          const limit = ahead > PLAYER_HARD_GAP ? ahead - PLAYER_HARD_GAP : 0;
          if (limit < advanceLimit) advanceLimit = limit;
        }
      }

      /* Struck/yield reaction: slow and brake after contact, keep the lane so
         the player can steer around, then resume cruise once clear. */
      if (car.bump > 0) {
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
        if (Math.abs(lateral) > 3.1) continue;
        const sameDir = other.fx * fx + other.fz * fz > 0;
        const absLat = Math.abs(lateral);
        if (sameDir) {
          if (absLat < 2.3) {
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
            if (absLat < TRAFFIC_HARD_LATERAL) {
              const limit = ahead > TRAFFIC_HARD_GAP ? ahead - TRAFFIC_HARD_GAP : 0;
              if (limit < advanceLimit) advanceLimit = limit;
            }
          } else {
            const limit = car.cruise * clamp((ahead - 4) / 16, 0.12, 1);
            if (limit < target) target = limit;
          }
          if (ahead < 12) {
            biasTarget += (lateral >= 0 ? -1 : 1) * car.spline.width * 0.05;
          }
        } else if (ahead < 18) {
          biasTarget += (lateral >= 0 ? -1 : 1) * car.spline.width * 0.07;
        }
      }

      target = finite(target, 0);
      if (target < 0) target = 0;

      /* Lateral bias only shifts while rolling (no strafing on the spot). */
      const laneMove = clamp(car.speed / 2.5, 0, 1);
      const biasLimit = car.spline.width * 0.17;
      const biasStep = Math.min(1, 2.2 * step) * laneMove;
      car.bias = clamp(
        car.bias + (biasTarget - car.bias) * biasStep,
        -biasLimit,
        biasLimit,
      );

      if (!Number.isFinite(car.speed)) car.speed = 0;
      car.speed = Math.max(0, car.speed);
      if (target < car.speed) {
        car.speed = Math.max(target, car.speed - BRAKE * step);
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
        car.laneBase = spline.width * LANE_FRACTION;
      } else if (car.s > spline.length) {
        car.s = spline.length;
        car.dir = -1;
        car.laneBase = -spline.width * LANE_FRACTION;
      }

      const desiredLane = car.laneBase + car.bias;
      car.lane += (desiredLane - car.lane) * Math.min(1, 4 * step) * laneMove;
      this.placeCar(car);

      /* Brake / tail lamps. */
      const braking =
        car.bump > 0 ||
        target < car.speed - 0.15 ||
        car.speed < car.cruise * 0.86;
      if (braking !== car.brakeLit) {
        car.brakeLit = braking;
        car.fallbackBrakeMat.emissiveIntensity = braking ? 2.8 : 0.35;
        if (car.model) car.model.setBrakes(braking ? 1 : 0);
      }

      /* Wheel spin. */
      car.wheelSpin =
        (car.wheelSpin + (car.speed / car.wheelRadius) * step) % (Math.PI * 2);
      if (car.model) {
        const wheels = car.model.wheels;
        for (let w = 0; w < wheels.length; w++) wheels[w].rotation.x = car.wheelSpin;
      } else {
        const wheels = car.fallbackWheels;
        for (let w = 0; w < wheels.length; w++) wheels[w].rotation.x = car.wheelSpin;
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
    const cars = this.cars;
    for (let i = 0; i < cars.length; i++) {
      if (this.disposed) return;
      let model: CarModel;
      try {
        model = await loadCarModel();
      } catch {
        /* No GLB available: every car keeps its fallback visuals. */
        return;
      }
      if (this.disposed) {
        disposeModelMaterials(model);
        return;
      }
      try {
        this.attachModel(cars[i], model);
      } catch {
        cars[i].model = null;
        disposeModelMaterials(model);
      }
    }
  }

  private attachModel(car: TrafficCar, model: CarModel): void {
    const root = model.root;
    root.position.set(0, 0, 0);
    root.rotation.set(0, 0, 0);
    root.scale.set(1, 1, 1);

    const glbRadius = Math.abs(model.wheels[0]?.position.y ?? 0);
    if (Number.isFinite(glbRadius) && glbRadius > 0.15 && glbRadius < 0.8) {
      car.wheelRadius = glbRadius;
    }

    model.setPaint(paintForIndex(car.index));
    model.setDamage(0);
    model.setReverse(false);
    model.setBoost(false);
    model.setHeadlights(HEADLIGHT_LEVEL);
    model.setBrakes(car.brakeLit ? 1 : 0);
    for (let w = 0; w < model.wheels.length; w++) {
      model.wheels[w].rotation.x = car.wheelSpin;
    }

    car.model = model;
    car.group.add(root);
    car.fallback.visible = false;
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
    const closed = candidates.filter((s) => s.closed);
    if (closed.length > 0) candidates = closed;

    const weight = (s: RoadSpline): number => {
      const kind = this.kindOf(s);
      return kind === 'town' ? 1.6 : kind === 'highway' ? 1.1 : 1;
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
      for (let ordinal = 0; ordinal < count; ordinal++) {
        const dir: 1 | -1 = this.rand() < 0.5 ? -1 : 1;
        const kind = this.kindOf(spline);
        const cruise = this.cruiseFor(kind);
        const jitter =
          (this.rand() - 0.5) * (ordinal === 0 ? 12 : spacing * 0.12);
        let s = anchor + 90 + ordinal * spacing + jitter;
        if (spline.closed) {
          s = ((s % spline.length) + spline.length) % spline.length;
        } else {
          s = clamp(s, 0, spline.length);
        }
        const laneBase = dir * spline.width * LANE_FRACTION;
        const car = this.makeCar(carIndex, spline, kind, dir, s, laneBase, cruise);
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
      model: null,
      brakeLit: false,
      spline,
      kind,
      s,
      dir,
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
      },
      bump: 0,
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
    if (!Number.isFinite(car.bump)) car.bump = 0;

    const yaw = Math.atan2(car.fx, car.fz);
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
    if (spline.width >= 10.5 || spline.length > 2600) return 'highway';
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

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.scene.remove(this.group);

    for (let i = 0; i < this.cars.length; i++) {
      const car = this.cars[i];
      if (car.model) disposeModelMaterials(car.model);
      car.fallbackBrakeMat.dispose();
      car.model = null;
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
  }
}
