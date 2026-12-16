import * as THREE from 'three';
import type { Collider, RoadSpline, RoadQuery, WorldSampler } from '../core/types';

const TRAFFIC_COUNT = 12;
const LANE_FRACTION = 0.22;
const LOOK_AHEAD = 25;
const PLAYER_RANGE = 26;
const ACCEL = 4.5;
const BRAKE = 10;
const WHEEL_RADIUS = 0.3;

/* Dynamic collider presented to the player car. */
const TRAFFIC_COLLIDER_RADIUS = 1.35;
const TRAFFIC_COLLIDER_HEIGHT = 1.45;
const CONTACT_RADIUS = 2.75;
const BUMP_TIME = 1.1;
const BUMP_SPEED = 3.5;

const clamp = (v: number, lo: number, hi: number): number =>
  v < lo ? lo : v > hi ? hi : v;
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

type RoadKind = 'highway' | 'mountain' | 'town';

interface TrafficCar {
  group: THREE.Group;
  brakeMat: THREE.MeshStandardMaterial;
  wheels: THREE.Mesh[];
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
  fx: number;
  fz: number;
  rx: number;
  rz: number;
  collider: Collider;
  bump: number;
}

/**
 * Spline-following AI traffic. Cars are distributed across the closed road
 * loops, keep to a lane, slow for the player / other cars ahead, and bias
 * sideways when the player is close. All per-frame work is allocation-free.
 */
export class TrafficSystem {
  readonly group = new THREE.Group();

  private readonly scene: THREE.Scene;
  private readonly world: WorldSampler;
  private readonly roads: RoadQuery;

  private readonly cars: TrafficCar[] = [];
  private initialized = false;
  private randState = 0x9e3779b9;

  private readonly point = new THREE.Vector3();
  private readonly tangent = new THREE.Vector3();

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
    this.wheelGeo = new THREE.CylinderGeometry(WHEEL_RADIUS, WHEEL_RADIUS, 0.2, 10);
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
    const palette = [
      0xe6e7ea, 0x1c1f26, 0x2f5f8e, 0x8d2428, 0x4d6d40,
      0xcbb04a, 0x7b8088, 0x9c5c2c, 0x37506b, 0xb8b9bd,
    ];
    this.bodyMats = palette.map(
      (color) =>
        new THREE.MeshStandardMaterial({
          color,
          metalness: 0.55,
          roughness: 0.4,
        }),
    );

    scene.add(this.group);
  }

  update(dt: number, playerPos: THREE.Vector3): void {
    if (!this.initialized) this.tryInit(playerPos);
    if (this.cars.length === 0) return;

    const step = clamp(Number.isFinite(dt) ? dt : 0, 0, 0.05);
    if (step <= 0) return;
    const px = Number.isFinite(playerPos.x) ? playerPos.x : 0;
    const pz = Number.isFinite(playerPos.z) ? playerPos.z : 0;

    for (let i = 0; i < this.cars.length; i++) {
      const car = this.cars[i];
      let target = car.cruise;
      let biasTarget = 0;
      const fx = car.fx;
      const fz = car.fz;
      const rx = car.rx;
      const rz = car.rz;
      const cx = car.group.position.x;
      const cz = car.group.position.z;

      /* Player avoidance + lateral bias. */
      const pdx = px - cx;
      const pdz = pz - cz;
      const pDistSq = pdx * pdx + pdz * pdz;
      if (pDistSq < PLAYER_RANGE * PLAYER_RANGE) {
        const ahead = pdx * fx + pdz * fz;
        const lateral = pdx * rx + pdz * rz;
        if (pDistSq < CONTACT_RADIUS * CONTACT_RADIUS) {
          car.bump = BUMP_TIME;
        }
        if (ahead > -5 && Math.abs(lateral) < 4.6) {
          if (ahead > 0 && ahead < 24) {
            const limit = car.cruise * clamp((ahead - 3) / 16, 0.08, 1);
            if (limit < target) target = limit;
          }
          if (ahead > -1) {
            const side = lateral >= 0 ? -1 : 1;
            biasTarget = side * car.spline.width * 0.14;
            if (ahead > 0 && ahead < 12) {
              target = Math.min(target, Math.max(2.5, ahead * 0.7));
            }
          }
        }
      }

      /* Struck/yield reaction: slow and brake, keep the lane so the player
         can steer around; resumes cruise shortly after contact ends. */
      if (car.bump > 0) {
        target = Math.min(target, BUMP_SPEED);
        car.bump = Math.max(0, car.bump - step);
      }

      /* Traffic ahead in the same lane / oncoming bias. */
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
        if (sameDir) {
          const limit = car.cruise * clamp((ahead - 4) / 16, 0.12, 1);
          if (limit < target) target = limit;
          if (ahead < 12) {
            biasTarget += (lateral >= 0 ? -1 : 1) * car.spline.width * 0.05;
          }
        } else if (ahead < 18) {
          biasTarget += (lateral >= 0 ? -1 : 1) * car.spline.width * 0.07;
        }
      }

      const biasLimit = car.spline.width * 0.17;
      car.bias = clamp(
        car.bias + (biasTarget - car.bias) * Math.min(1, 2.2 * step),
        -biasLimit,
        biasLimit,
      );

      target = Math.max(2, target);
      if (target < car.speed) {
        car.speed = Math.max(target, car.speed - BRAKE * step);
      } else {
        car.speed = Math.min(target, car.speed + ACCEL * step);
      }

      /* Advance along the spline. */
      const spline = car.spline;
      car.s += car.speed * car.dir * step;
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
      car.lane += (desiredLane - car.lane) * Math.min(1, 4 * step);
      this.placeCar(car);

      /* Brake lights + wheel spin. */
      const braking = target < car.speed - 0.15 || car.speed < car.cruise * 0.86;
      car.brakeMat.emissiveIntensity = braking ? 2.8 : 0.35;
      car.wheelSpin += (car.speed / WHEEL_RADIUS) * step;
      for (let w = 0; w < car.wheels.length; w++) {
        car.wheels[w].rotation.x = car.wheelSpin;
      }
    }
  }

  /* ---------------------------------------------------------------- */
  /* Dynamic colliders for the player car                              */
  /* ---------------------------------------------------------------- */

  /**
   * ColliderWorld-compatible query: appends one reusable collider per live
   * traffic car whose footprint overlaps the query circle. `kind: 'rock'`
   * gives a solid, heavy-feeling hit (strong speed loss, no light-prop
   * deflection) without the harsher building response. Does not clear `out`
   * (the orchestrator runs props.queryNear first). Allocation-free.
   */
  queryNear(x: number, z: number, radius: number, out: Collider[]): Collider[] {
    if (this.cars.length === 0) return out;
    const reach = radius + TRAFFIC_COLLIDER_RADIUS;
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
  /* Spawning                                                         */
  /* ---------------------------------------------------------------- */

  private tryInit(playerPos: THREE.Vector3): void {
    const all = this.roads.splines;
    if (all.length === 0) return;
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
    const px = Number.isFinite(playerPos.x) ? playerPos.x : 0;
    const pz = Number.isFinite(playerPos.z) ? playerPos.z : 0;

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
        const car = this.makeCar(spline, kind, dir, s, laneBase, cruise);
        this.cars.push(car);
      }
    }

    this.initialized = true;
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
    spline: RoadSpline,
    kind: RoadKind,
    dir: 1 | -1,
    s: number,
    laneBase: number,
    cruise: number,
  ): TrafficCar {
    const group = new THREE.Group();
    const body = new THREE.Mesh(
      this.bodyGeo,
      this.bodyMats[Math.floor(this.rand() * this.bodyMats.length)],
    );
    body.position.y = 0.55;
    body.castShadow = true;
    group.add(body);

    const cabin = new THREE.Mesh(this.cabinGeo, this.glassMat);
    cabin.position.set(0, 0.93, -0.24);
    cabin.castShadow = true;
    group.add(cabin);

    const wheels: THREE.Mesh[] = [];
    const wx = 0.76;
    const wz = 1.25;
    for (const x of [-wx, wx]) {
      for (const z of [wz, -wz]) {
        const wheel = new THREE.Mesh(this.wheelGeo, this.wheelMat);
        wheel.position.set(x, WHEEL_RADIUS, z);
        group.add(wheel);
        wheels.push(wheel);
      }
    }

    const headMat = this.headMat;
    for (const x of [-0.56, 0.56]) {
      const lamp = new THREE.Mesh(this.lightGeo, headMat);
      lamp.position.set(x, 0.62, 2.03);
      group.add(lamp);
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
      group.add(lamp);
    }

    this.group.add(group);

    const car: TrafficCar = {
      group,
      brakeMat,
      wheels,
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
        kind: 'rock',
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
    if (len > 1e-5) {
      car.fx = fx / len;
      car.fz = fz / len;
    }
    car.rx = car.fz;
    car.rz = -car.fx;

    const x = this.point.x + car.rx * car.lane;
    const z = this.point.z + car.rz * car.lane;
    const y = this.world.heightAt(x, z);
    car.group.position.set(x, y + 0.02, z);
    const col = car.collider;
    col.x = Number.isFinite(x) ? x : 0;
    col.y = Number.isFinite(y) ? y : 0;
    col.z = Number.isFinite(z) ? z : 0;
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
    const pitch = clamp(Math.atan2(hBehind - hAhead, 2.8) * 0.7, -0.25, 0.25);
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

    let p0 = samples[i];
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
    this.scene.remove(this.group);
    this.group.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry.dispose();
        const mat = obj.material;
        if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
        else mat.dispose();
      }
    });
  }
}
