import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Collider, ColliderWorld, RoadQuery, WorldSampler } from '../core/types';
import { colliderPointDistance, segmentColliderDistance } from '../shared/collision';

/**
 * Ambient wildlife: small deer herds grazing the meadows beside the roads and
 * flocks of birds circling above them. Everything is instanced (a handful of
 * draw calls for the whole world) and deterministic. Deer bolt when the car
 * gets close or the horn sounds, and present dynamic colliders while present.
 */

const HERD_COUNT = 6;
const DEER_PER_HERD = 4;
const FLOCK_COUNT = 6;
const BIRDS_PER_FLOCK = 9;

/** Car distance at which deer take flight. */
const DEER_FLEE_RADIUS = 34;
const DEER_ALERT_RADIUS = 46;
const DEER_BOLT_SPEED = 8.6;
const HORN_DEER_RADIUS = 130;
const HORN_BIRD_RADIUS = 160;

const COAT = 0x96714c;
const COAT_DARK = 0x7a593a;
const BELLY = 0xe3d3b5;
const HOOF = 0x34271c;
const ANTLER = 0xd9c8a2;

const DEER_COLLIDER_RADIUS = 0.78;
const DEER_COLLIDER_HEIGHT = 1.35;
/** Keep deer comfortably inside the visible boundary barrier at ±1908. */
const DEER_BOUND = 2900;

/** Candidate meadow regions (x, z); anchors are nudged beside nearby roads. */
const REGIONS: ReadonlyArray<readonly [number, number]> = [
  [-590, -340],
  [620, -570],
  [-140, -900],
  [-1020, 40],
  [960, 140],
  [140, 990],
  [1080, 880],
  [-620, 620],
];

/* ------------------------------------------------------------------ helpers */

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const clamp = (v: number, lo: number, hi: number): number =>
  v < lo ? lo : v > hi ? hi : v;

function turnToward(current: number, target: number, maxStep: number): number {
  let d = target - current;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  if (d > maxStep) d = maxStep;
  else if (d < -maxStep) d = -maxStep;
  return current + d;
}

function paint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = geo.getAttribute('position').count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    arr[i * 3] = c.r;
    arr[i * 3 + 1] = c.g;
    arr[i * 3 + 2] = c.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  geo.clearGroups();
  return geo;
}

function box(
  w: number,
  h: number,
  d: number,
  x: number,
  y: number,
  z: number,
  hex: number,
  rx = 0,
  ry = 0,
  rz = 0,
): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  if (rx) g.rotateX(rx);
  if (ry) g.rotateY(ry);
  if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  return paint(g, hex);
}

function cyl(
  rTop: number,
  rBottom: number,
  h: number,
  seg: number,
  x: number,
  y: number,
  z: number,
  hex: number,
  rx = 0,
  ry = 0,
  rz = 0,
): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(rTop, rBottom, h, seg, 1);
  if (rx) g.rotateX(rx);
  if (ry) g.rotateY(ry);
  if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  return paint(g, hex);
}

function mergeAll(parts: THREE.BufferGeometry[], label: string): THREE.BufferGeometry {
  const merged = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  if (!merged) throw new Error(`wildlife: failed to merge ${label}`);
  merged.computeBoundingSphere();
  return merged;
}

/* ---------------------------------------------------------------- geometry */

/** Torso + saddle + pale belly/rump. Origin at the ground under the body. */
function makeDeerBody(): THREE.BufferGeometry {
  return mergeAll(
    [
      box(0.5, 0.54, 1.28, 0, 0.98, -0.04, COAT),
      box(0.43, 0.2, 0.72, 0, 1.26, 0.1, COAT_DARK),
      box(0.43, 0.17, 0.86, 0, 0.75, 0.02, BELLY),
      box(0.45, 0.38, 0.16, 0, 1.02, -0.68, BELLY),
      box(0.13, 0.24, 0.12, 0, 1.07, -0.79, BELLY),
    ],
    'deer body',
  );
}

/** One leg, pivot at the hip (top of the leg). */
function makeDeerLeg(): THREE.BufferGeometry {
  return mergeAll(
    [
      box(0.115, 0.48, 0.13, 0, -0.24, 0, COAT),
      box(0.09, 0.26, 0.1, 0, -0.57, 0, COAT_DARK),
      box(0.115, 0.09, 0.15, 0, -0.72, 0.02, HOOF),
    ],
    'deer leg',
  );
}

/** Neck + head, pivot at the base of the neck. Forward is +Z. */
function makeDeerHead(withAntlers: boolean): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [
    box(0.22, 0.5, 0.27, 0, 0.2, 0.08, COAT, 0.32),
    box(0.26, 0.27, 0.4, 0, 0.5, 0.3, COAT, 0.12),
    box(0.16, 0.15, 0.17, 0, 0.43, 0.52, COAT_DARK, 0.12),
    box(0.09, 0.08, 0.07, 0, 0.45, 0.615, HOOF, 0.12),
    // ears
    box(0.1, 0.2, 0.07, 0.17, 0.66, 0.22, COAT, 0, 0, -0.38),
    box(0.1, 0.2, 0.07, -0.17, 0.66, 0.22, COAT, 0, 0, 0.38),
    // eyes
    box(0.05, 0.055, 0.035, 0.132, 0.54, 0.47, HOOF),
    box(0.05, 0.055, 0.035, -0.132, 0.54, 0.47, HOOF),
  ];
  if (withAntlers) {
    // Main beams sweep up and out; two tines on each.
    parts.push(
      cyl(0.026, 0.045, 0.62, 5, 0.2, 0.96, 0.25, ANTLER, -0.1, 0, -0.34),
      cyl(0.026, 0.045, 0.62, 5, -0.2, 0.96, 0.25, ANTLER, -0.1, 0, 0.34),
      cyl(0.02, 0.032, 0.3, 5, 0.3, 1.09, 0.34, ANTLER, -0.25, 0, -0.8),
      cyl(0.02, 0.032, 0.3, 5, -0.3, 1.09, 0.34, ANTLER, -0.25, 0, 0.8),
      cyl(0.016, 0.028, 0.3, 5, 0.42, 1.14, 0.26, ANTLER, -0.1, 0, -0.5),
      cyl(0.016, 0.028, 0.3, 5, -0.42, 1.14, 0.26, ANTLER, -0.1, 0, 0.5),
    );
  }
  return mergeAll(parts, withAntlers ? 'buck head' : 'doe head');
}

/** Right-side wing triangle for the bird; mirror in the instance matrix. */
function makeWingGeometry(): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute(
    'position',
    new THREE.BufferAttribute(
      new Float32Array([
        0, 0, 0.2, 0.64, 0.03, -0.02, 0, 0, -0.26,
      ]),
      3,
    ),
  );
  g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]), 3));
  g.computeBoundingSphere();
  return g;
}

/* ------------------------------------------------------------------- state */

interface Deer {
  slot: number;
  pos: THREE.Vector3;
  home: THREE.Vector3;
  yaw: number;
  /** 0 graze/wander, 1 alert, 2 flee */
  state: 0 | 1 | 2;
  timer: number;
  speed: number;
  speedCap: number;
  walkPhase: number;
  grazePhase: number;
  headPitch: number;
  scale: number;
  antlers: boolean;
  wanderX: number;
  wanderZ: number;
  wanderTimer: number;
  /** Persistent schema-v2 collider (stable identity, updated in place). */
  collider: Collider;
}

interface Bird {
  flock: number;
  slot: number;
  angle: number;
  radius: number;
  height: number;
  angularSpeed: number;
  flapPhase: number;
  flapRate: number;
  bobPhase: number;
}

interface Flock {
  cx: number;
  cz: number;
  y: number;
  fleeTimer: number;
  lift: number;
}

interface RingState {
  herd: number;
}

export class WildlifeSystem implements ColliderWorld {
  readonly group = new THREE.Group();

  private readonly terrain: WorldSampler;
  private readonly roads: RoadQuery;
  private readonly rng = mulberry32(0x51f15e5d);
  private readonly deer: Deer[] = [];
  private readonly birds: Bird[] = [];
  private readonly flocks: Flock[] = [];

  private readonly bodyMesh: THREE.InstancedMesh;
  private readonly doeHeadMesh: THREE.InstancedMesh;
  private readonly buckHeadMesh: THREE.InstancedMesh;
  private readonly legMesh: THREE.InstancedMesh;
  private readonly wingMesh: THREE.InstancedMesh;
  private readonly birdBodyMesh: THREE.InstancedMesh;
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];

  private readonly doeCount: number;
  private readonly buckCount: number;

  private time = 0;

  /* Scratch */
  private readonly _n = new THREE.Vector3();
  private readonly _root = new THREE.Matrix4();
  private readonly _local = new THREE.Matrix4();
  private readonly _out = new THREE.Matrix4();
  private readonly _mirror = new THREE.Matrix4().makeScale(-1, 1, 1);
  private readonly _quat = new THREE.Quaternion();
  private readonly _pos = new THREE.Vector3();
  private readonly _scale = new THREE.Vector3();
  private readonly _yAxis = new THREE.Vector3(0, 1, 0);
  private readonly _zAxis = new THREE.Vector3(0, 0, 1);
  private readonly _rot = new THREE.Matrix4();

  private readonly colliderScratch: Collider[] = [];

  constructor(scene: THREE.Scene, terrain: WorldSampler, roads: RoadQuery) {
    this.terrain = terrain;
    this.roads = roads;
    this.group.name = 'wildlife';
    this.group.matrixAutoUpdate = false;

    const bodyGeo = makeDeerBody();
    const legGeo = makeDeerLeg();
    const doeGeo = makeDeerHead(false);
    const buckGeo = makeDeerHead(true);
    const wingGeo = makeWingGeometry();
    const birdBodyGeo = mergeAll([box(0.11, 0.09, 0.46, 0, 0, 0, 0x1d222b)], 'bird body');
    this.geometries.push(bodyGeo, legGeo, doeGeo, buckGeo, wingGeo, birdBodyGeo);

    const deerMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.92,
      metalness: 0,
      flatShading: true,
    });
    const birdMat = new THREE.MeshStandardMaterial({
      color: 0x242a34,
      roughness: 0.85,
      metalness: 0,
      side: THREE.DoubleSide,
      flatShading: true,
    });
    this.materials.push(deerMat, birdMat);

    this.placeDeer();
    this.placeBirds();

    this.doeCount = this.deer.filter((d) => !d.antlers).length;
    this.buckCount = this.deer.length - this.doeCount;

    const makeInstanced = (
      geo: THREE.BufferGeometry,
      mat: THREE.Material,
      count: number,
      name: string,
      shadows: boolean,
    ): THREE.InstancedMesh => {
      const mesh = new THREE.InstancedMesh(geo, mat, Math.max(1, count));
      mesh.name = name;
      mesh.count = count;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.castShadow = shadows;
      mesh.receiveShadow = shadows;
      mesh.frustumCulled = false;
      this.group.add(mesh);
      return mesh;
    };

    this.bodyMesh = makeInstanced(bodyGeo, deerMat, this.deer.length, 'deer-body', true);
    this.doeHeadMesh = makeInstanced(doeGeo, deerMat, this.doeCount, 'deer-doe-heads', true);
    this.buckHeadMesh = makeInstanced(buckGeo, deerMat, this.buckCount, 'deer-buck-heads', true);
    this.legMesh = makeInstanced(legGeo, deerMat, this.deer.length * 4, 'deer-legs', true);
    const totalBirds = this.birds.length;
    this.wingMesh = makeInstanced(wingGeo, birdMat, totalBirds * 2, 'bird-wings', false);
    this.birdBodyMesh = makeInstanced(birdBodyGeo, birdMat, totalBirds, 'bird-bodies', false);

    this.group.updateMatrixWorld(true);
    scene.add(this.group);
    this.writeDeerMatrices();
    this.writeBirdMatrices();
  }

  /* ---------------------------------------------------------------- placement */

  private placeDeer(): void {
    const anchors: Array<{ x: number; z: number }> = [];
    const regions = REGIONS.slice();

    // Fisher-Yates with seeded rng so screenshots are stable.
    for (let i = regions.length - 1; i > 0; i--) {
      const j = Math.floor(this.rng() * (i + 1));
      const t = regions[i];
      regions[i] = regions[j];
      regions[j] = t;
    }

    for (let r = 0; r < regions.length && anchors.length < HERD_COUNT; r++) {
      const [rx, rz] = regions[r];
      let best: { x: number; z: number } | null = null;
      for (let attempt = 0; attempt < 260; attempt++) {
        const a = this.rng() * Math.PI * 2;
        const rad = 30 + this.rng() * 250;
        const x = rx + Math.cos(a) * rad;
        const z = rz + Math.sin(a) * rad;
        if (Math.abs(x) > 1850 || Math.abs(z) > 1850) continue;
        const hit = this.roads.closest(x, z, 90);
        if (!hit || hit.distance < 17 || hit.distance > 62) continue;
        const ny = this.terrain.normalAt(x, z, this._n).y;
        if (ny < 0.955) continue;
        const y = this.terrain.heightAt(x, z);
        if (y > 72) continue;
        if (anchors.some((p) => Math.hypot(p.x - x, p.z - z) < 190)) continue;
        best = { x, z };
        break;
      }
      if (best) anchors.push(best);
    }

    for (let h = 0; h < anchors.length; h++) {
      const anchor = anchors[h];
      for (let k = 0; k < DEER_PER_HERD; k++) {
        let px = anchor.x;
        let pz = anchor.z;
        for (let attempt = 0; attempt < 30; attempt++) {
          const a = this.rng() * Math.PI * 2;
          const rad = 1.8 + this.rng() * 7.5;
          const x = anchor.x + Math.cos(a) * rad;
          const z = anchor.z + Math.sin(a) * rad;
          const hit = this.roads.closest(x, z, 14);
          if (hit && hit.distance < 11) continue;
          if (this.terrain.normalAt(x, z, this._n).y < 0.9) continue;
          px = x;
          pz = z;
          break;
        }
        const y = this.terrain.heightAt(px, pz);
        const antlers = this.rng() < 0.42;
        const yaw = this.rng() * Math.PI * 2;
        const scale = antlers ? 0.98 + this.rng() * 0.1 : 0.82 + this.rng() * 0.12;
        const slot = this.deer.length;
        const collider: Collider = {
          id: `deer-${slot}`,
          x: px,
          y,
          z: pz,
          radius: DEER_COLLIDER_RADIUS * scale,
          height: DEER_COLLIDER_HEIGHT * scale,
          kind: 'traffic',
          tag: 'animal',
          yaw,
          vx: 0,
          vz: 0,
          prevX: px,
          prevZ: pz,
          prevYaw: yaw,
        };
        const d: Deer = {
          slot,
          pos: new THREE.Vector3(px, y, pz),
          home: new THREE.Vector3(px, y, pz),
          yaw,
          state: 0,
          timer: 0,
          speed: 0,
          speedCap: DEER_BOLT_SPEED,
          walkPhase: this.rng() * Math.PI * 2,
          grazePhase: this.rng() * Math.PI * 2,
          headPitch: 0.45,
          scale,
          antlers,
          wanderX: px,
          wanderZ: pz,
          wanderTimer: 1 + this.rng() * 5,
          collider,
        };
        this.deer.push(d);
      }
    }
  }

  private placeBirds(): void {
    // Flocks use the same meadow regions (independent of where deer landed).
    const used: Array<{ x: number; z: number }> = [];
    for (let f = 0; f < FLOCK_COUNT; f++) {
      const [rx, rz] = REGIONS[(f * 3 + 1) % REGIONS.length];
      let cx = rx;
      let cz = rz;
      for (let attempt = 0; attempt < 120; attempt++) {
        const a = this.rng() * Math.PI * 2;
        const rad = 40 + this.rng() * 300;
        const x = rx + Math.cos(a) * rad;
        const z = rz + Math.sin(a) * rad;
        if (Math.abs(x) > 1800 || Math.abs(z) > 1800) continue;
        const hit = this.roads.closest(x, z, 40);
        if (hit && hit.distance < 14) continue;
        const y = this.terrain.heightAt(x, z);
        if (y > 85) continue;
        if (used.some((p) => Math.hypot(p.x - x, p.z - z) < 160)) continue;
        cx = x;
        cz = z;
        break;
      }
      used.push({ x: cx, z: cz });
      const y = this.terrain.heightAt(cx, cz);
      this.flocks.push({ cx, cz, y, fleeTimer: 0, lift: 0 });
      for (let b = 0; b < BIRDS_PER_FLOCK; b++) {
        const dir = this.rng() < 0.5 ? 1 : -1;
        this.birds.push({
          flock: f,
          slot: this.birds.length,
          angle: this.rng() * Math.PI * 2,
          radius: 14 + this.rng() * 38,
          height: 15 + this.rng() * 14,
          angularSpeed: dir * (0.18 + this.rng() * 0.16),
          flapPhase: this.rng() * Math.PI * 2,
          flapRate: 5.5 + this.rng() * 2.5,
          bobPhase: this.rng() * Math.PI * 2,
        });
      }
    }
  }

  /* ---------------------------------------------------------------- reactions */

  /** Horn / backfire: everything within `radius` bolts. Returns # startled deer. */
  startle(from: THREE.Vector3, radius = HORN_DEER_RADIUS): number {
    let count = 0;
    for (const d of this.deer) {
      const dist = Math.hypot(d.pos.x - from.x, d.pos.z - from.z);
      if (dist > radius) continue;
      if (d.state !== 2) count++;
      this.bolt(d, from, 1);
    }
    for (const flock of this.flocks) {
      const dist = Math.hypot(flock.cx - from.x, flock.cz - from.z);
      if (dist > HORN_BIRD_RADIUS) continue;
      flock.fleeTimer = Math.max(flock.fleeTimer, 4.5 + this.rng() * 2);
    }
    return count;
  }

  private bolt(d: Deer, from: THREE.Vector3, boost: number): void {
    let dx = d.pos.x - from.x;
    let dz = d.pos.z - from.z;
    const len = Math.hypot(dx, dz);
    if (len < 1e-4) {
      dx = Math.sin(d.yaw);
      dz = Math.cos(d.yaw);
    } else {
      dx /= len;
      dz /= len;
    }
    const away = Math.atan2(dx, dz);
    d.yaw = turnToward(d.yaw, away + (this.rng() - 0.5) * 0.35, Math.PI * 0.85);
    d.state = 2;
    d.timer = 4.2 + this.rng() * 2.6;
    d.speedCap = DEER_BOLT_SPEED * boost + this.rng() * 1.2;
    d.home.copy(d.pos);
  }

  /* ------------------------------------------------------------------- update */

  update(dt: number, carPos: THREE.Vector3, hornHeld: boolean): void {
    const step = Math.min(dt, 0.05);
    this.time += step;

    const carX = carPos.x;
    const carZ = carPos.z;

    for (let i = 0; i < this.deer.length; i++) {
      const d = this.deer[i];
      const col = d.collider;
      const ox = d.pos.x;
      const oz = d.pos.z;
      const oyaw = d.yaw;
      const dxc = d.pos.x - carX;
      const dzc = d.pos.z - carZ;
      const distCar = Math.hypot(dxc, dzc);

      if (d.state === 0) {
        // Graze / idle, with slow wandering around the home patch.
        d.wanderTimer -= step;
        if (d.wanderTimer <= 0) {
          d.wanderTimer = 3.5 + this.rng() * 6;
          const a = this.rng() * Math.PI * 2;
          const rad = this.rng() * 5;
          d.wanderX = d.home.x + Math.cos(a) * rad;
          d.wanderZ = d.home.z + Math.sin(a) * rad;
        }
        const wdx = d.wanderX - d.pos.x;
        const wdz = d.wanderZ - d.pos.z;
        const wdist = Math.hypot(wdx, wdz);
        let targetSpeed = 0;
        if (wdist > 0.5) {
          const desired = Math.atan2(wdx, wdz);
          d.yaw = turnToward(d.yaw, desired, 1.3 * step);
          targetSpeed = 0.65;
        }
        d.speed += (targetSpeed - d.speed) * Math.min(1, 2.2 * step);
        // Grazing cycle: head dips for a few seconds, lifts to look around.
        const g = Math.sin(this.time * 0.42 + d.grazePhase * 3.1);
        const targetPitch = g > -0.15 ? 0.62 + Math.max(0, Math.sin(this.time * 1.1 + d.grazePhase * 2.3)) * 0.14 : -0.05;
        d.headPitch += (targetPitch - d.headPitch) * Math.min(1, 2.4 * step);

        if (distCar < DEER_FLEE_RADIUS || (hornHeld && distCar < HORN_DEER_RADIUS)) {
          this.bolt(d, carPos, hornHeld && distCar > DEER_FLEE_RADIUS ? 1.06 : 1);
        } else if (distCar < DEER_ALERT_RADIUS) {
          d.state = 1;
          d.timer = 1.6 + this.rng() * 1.4;
          d.speed = 0;
        }
      } else if (d.state === 1) {
        // Alert: freeze, look toward the car.
        d.timer -= step;
        d.speed *= Math.max(0, 1 - 6 * step);
        d.headPitch += (-0.14 - d.headPitch) * Math.min(1, 6 * step);
        const look = Math.atan2(carX - d.pos.x, carZ - d.pos.z);
        d.yaw = turnToward(d.yaw, look, 2.4 * step);
        if (distCar < DEER_FLEE_RADIUS || (hornHeld && distCar < HORN_DEER_RADIUS)) {
          this.bolt(d, carPos, 1.05);
        } else if (d.timer <= 0) {
          d.state = 0;
          d.wanderTimer = 0;
        }
      } else {
        // Flee: sprint directly away; veer if the car closes in.
        d.timer -= step;
        if (distCar < DEER_FLEE_RADIUS * 0.75) {
          const away = Math.atan2(dxc, dzc);
          d.yaw = turnToward(d.yaw, away, 3.2 * step);
        }
        d.speed += (d.speedCap - d.speed) * Math.min(1, 4.5 * step);
        d.headPitch += (-0.2 - d.headPitch) * Math.min(1, 8 * step);
        if (d.timer <= 0) {
          d.state = 1;
          d.timer = 2.2 + this.rng() * 1.5;
          d.home.copy(d.pos);
          d.wanderX = d.pos.x;
          d.wanderZ = d.pos.z;
        }
      }

      if (d.speed > 0.01) {
        d.pos.x += Math.sin(d.yaw) * d.speed * step;
        d.pos.z += Math.cos(d.yaw) * d.speed * step;
        d.walkPhase += d.speed * step * (d.speed > 3 ? 1.65 : 5.2);
      }
      d.pos.x = clamp(d.pos.x, -DEER_BOUND, DEER_BOUND);
      d.pos.z = clamp(d.pos.z, -DEER_BOUND, DEER_BOUND);
      const ground = this.terrain.heightAt(d.pos.x, d.pos.z);
      d.pos.y += (ground - d.pos.y) * Math.min(1, 12 * step);

      /* Moving-collider bookkeeping: stable object, previous pose for swept
         interpolation and world velocity for momentum exchange. */
      col.prevX = ox;
      col.prevZ = oz;
      col.prevYaw = oyaw;
      col.vx = (d.pos.x - ox) / step;
      col.vz = (d.pos.z - oz) / step;
      col.x = d.pos.x;
      col.y = d.pos.y;
      col.z = d.pos.z;
      col.yaw = d.yaw;
    }

    for (const flock of this.flocks) {
      flock.fleeTimer = Math.max(0, flock.fleeTimer - step);
      const targetLift = flock.fleeTimer > 0 ? 26 : 0;
      flock.lift += (targetLift - flock.lift) * Math.min(1, (flock.fleeTimer > 0 ? 1.4 : 0.55) * step);
    }
    for (const bird of this.birds) {
      const flock = this.flocks[bird.flock];
      const speedMul = flock.fleeTimer > 0 ? 2.2 : 1;
      bird.angle += bird.angularSpeed * speedMul * step;
    }

    this.writeDeerMatrices();
    this.writeBirdMatrices();
  }

  private writeDeerMatrices(): void {
    let doeSlot = 0;
    let buckSlot = 0;
    for (let i = 0; i < this.deer.length; i++) {
      const d = this.deer[i];
      const s = d.scale;
      const root = this._root.compose(
        this._pos.set(d.pos.x, d.pos.y, d.pos.z),
        this._quat.setFromAxisAngle(this._yAxis, d.yaw),
        this._scale.set(s, s, s),
      );
      this.bodyMesh.setMatrixAt(d.slot, root);

      // Head / neck around the pivot at the shoulders.
      this._local
        .makeTranslation(0, 1.12, 0.5)
        .multiply(this._rot.makeRotationX(d.headPitch));
      this._out.multiplyMatrices(root, this._local);
      if (d.antlers) this.buckHeadMesh.setMatrixAt(buckSlot++, this._out);
      else this.doeHeadMesh.setMatrixAt(doeSlot++, this._out);

      // Four legs (diagonal pairs swing together, like a trot/gallop).
      const amp = clamp(d.speed / DEER_BOLT_SPEED, 0, 1) * 0.72;
      const hips = LEG_HIPS;
      for (let l = 0; l < 4; l++) {
        const pair = l === 0 || l === 3 ? 0 : Math.PI;
        const swing = d.speed > 0.02 ? Math.sin(d.walkPhase + pair) * amp : 0;
        this._local
          .makeTranslation(hips[l][0], hips[l][1], hips[l][2])
          .multiply(this._rot.makeRotationX(swing));
        this._out.multiplyMatrices(root, this._local);
        this.legMesh.setMatrixAt(d.slot * 4 + l, this._out);
      }
    }
    this.bodyMesh.instanceMatrix.needsUpdate = true;
    this.doeHeadMesh.instanceMatrix.needsUpdate = true;
    this.buckHeadMesh.instanceMatrix.needsUpdate = true;
    this.legMesh.instanceMatrix.needsUpdate = true;
  }

  private writeBirdMatrices(): void {
    const t = this.time;
    for (let i = 0; i < this.birds.length; i++) {
      const b = this.birds[i];
      const flock = this.flocks[b.flock];
      const a = b.angle;
      const spread = 1 + flock.lift * 0.02;
      const x = flock.cx + Math.cos(a) * b.radius * spread;
      const z = flock.cz + Math.sin(a) * b.radius * spread;
      const y =
        flock.y +
        b.height +
        flock.lift +
        Math.sin(t * 0.7 + b.bobPhase) * 1.1;
      const dir = Math.sign(b.angularSpeed);
      const yaw = Math.atan2(-Math.sin(a) * dir, Math.cos(a) * dir);
      const fleeing = flock.fleeTimer > 0 ? 1 : 0;
      const flapAmp = fleeing ? 0.8 : 0.55;
      const flapRate = b.flapRate * (fleeing ? 1.45 : 1);
      const flap = Math.sin(t * flapRate + b.flapPhase) * flapAmp + 0.12;
      const bank = -dir * 0.22;

      const root = this._root.compose(
        this._pos.set(x, y, z),
        this._quat.setFromAxisAngle(this._yAxis, yaw),
        this._scale.set(1.25, 1.25, 1.25),
      );
      this.birdBodyMesh.setMatrixAt(b.slot, root);

      // Right wing (+X): flap about the forward axis, plus a gentle bank.
      this._local
        .makeRotationZ(bank)
        .multiply(this._rot.makeRotationZ(flap));
      this._out.multiplyMatrices(root, this._local);
      this.wingMesh.setMatrixAt(b.slot * 2, this._out);

      // Left wing: mirror in X after the same rotation so both tips rise.
      this._out.multiplyMatrices(root, this._local).premultiply(this._mirror);
      this.wingMesh.setMatrixAt(b.slot * 2 + 1, this._out);
    }
    this.wingMesh.instanceMatrix.needsUpdate = true;
    this.birdBodyMesh.instanceMatrix.needsUpdate = true;
  }

  /* --------------------------------------------------------------- collision */

  queryNear(x: number, z: number, radius: number, out: Collider[]): Collider[] {
    const reach = radius > 0 ? radius : 0;
    for (let i = 0; i < this.deer.length; i++) {
      const c = this.deer[i].collider;
      if (colliderPointDistance(x, z, c) <= reach) out.push(c);
    }
    return out;
  }

  querySwept(
    x0: number,
    z0: number,
    x1: number,
    z1: number,
    radius: number,
    out: Collider[],
  ): Collider[] {
    const reach = radius > 0 ? radius : 0;
    for (let i = 0; i < this.deer.length; i++) {
      const c = this.deer[i].collider;
      if (segmentColliderDistance(x0, z0, x1, z1, c) <= reach) out.push(c);
    }
    return out;
  }

  /** QA / HUD readback. */
  getStats(carPos: THREE.Vector3): {
    deer: number;
    birds: number;
    fleeing: number;
    nearestDeer: number;
    nearestDeerAt: number[];
  } {
    let nearest = Infinity;
    let nearestAt: number[] = [];
    let fleeing = 0;
    for (const d of this.deer) {
      if (d.state === 2) fleeing++;
      const dist = Math.hypot(d.pos.x - carPos.x, d.pos.z - carPos.z);
      if (dist < nearest) {
        nearest = dist;
        nearestAt = [+d.pos.x.toFixed(1), +d.pos.z.toFixed(1)];
      }
    }
    return {
      deer: this.deer.length,
      birds: this.birds.length,
      fleeing,
      nearestDeer: Number.isFinite(nearest) ? +nearest.toFixed(1) : -1,
      nearestDeerAt: nearestAt,
    };
  }

  dispose(): void {
    this.group.removeFromParent();
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
    this.bodyMesh.dispose();
    this.doeHeadMesh.dispose();
    this.buckHeadMesh.dispose();
    this.legMesh.dispose();
    this.wingMesh.dispose();
    this.birdBodyMesh.dispose();
  }
}

const LEG_HIPS: ReadonlyArray<readonly [number, number, number]> = [
  [0.17, 0.76, 0.46],
  [-0.17, 0.76, 0.46],
  [0.17, 0.76, -0.46],
  [-0.17, 0.76, -0.46],
];
