import * as THREE from 'three';
import type { Collider, SurfaceType } from '../core/types';
import { colliderPointDistance, segmentColliderDistance } from '../shared/collision';
import {
  CIRCUIT_GRID_SLOTS,
  CIRCUIT_LENGTH,
  CIRCUIT_MAX_GRID,
  CIRCUIT_RUNOFF_WIDTH,
  CIRCUIT_SAMPLE_COUNT,
  CIRCUIT_SAMPLE_STEP,
  CIRCUIT_SECTOR_COUNT,
  CIRCUIT_SECTOR_GATE_S,
  CIRCUIT_TRACK_WIDTH,
  poseAtInto,
  wrapCircuitS,
  type CircuitPose,
} from '../shared/circuit-path';
import { profileFor } from '../shared/road-profile';
import type { Roads } from '../world/roads';

/**
 * Horizon Ring — standalone closed circuit world.
 *
 * Geometry is built once from the shared `circuit-path.ts` centerline (never
 * registered in the static `Roads` network): a 14 m asphalt ribbon, 2.5 m
 * painted runoff shoulders, corner kerbs, low solid barrier walls, a
 * start/finish gantry with lamps, 8 staggered grid boxes, 3 sector gates,
 * tire stacks, light masts, marshal posts, a low-poly grandstand and pit
 * building, plus a grassy terrain patch and distant hills.
 *
 * Colliders: the barriers are capsules sampled every second centerline point
 * (~4 m) with a 0.18 m radius centered on the 9.5 m barrier line so the
 * drivable corridor matches the visible inner wall face. A uniform grid
 * buckets them for allocation-free broadphase queries.
 */

export const CIRCUIT_ASPHALT_LIFT = 0.06;
export const CIRCUIT_SHOULDER_LIFT = 0.03;
export const CIRCUIT_BARRIER_OFFSET = CIRCUIT_TRACK_WIDTH * 0.5 + CIRCUIT_RUNOFF_WIDTH;
export const CIRCUIT_BARRIER_THICKNESS = 0.35;
export const CIRCUIT_BARRIER_HEIGHT = 0.9;

const HALF = CIRCUIT_TRACK_WIDTH * 0.5;
const SHOULDER = CIRCUIT_RUNOFF_WIDTH;
const WALL_LAT = CIRCUIT_BARRIER_OFFSET;
const WALL_HALF_T = CIRCUIT_BARRIER_THICKNESS * 0.5;
const WALL_RADIUS = 0.18;
const WALL_BASE_Y = 0.02;
const WALL_TOP_Y = WALL_BASE_Y + CIRCUIT_BARRIER_HEIGHT - 0.02;
const N = CIRCUIT_SAMPLE_COUNT;
const STEP = CIRCUIT_SAMPLE_STEP;
const TAU = Math.PI * 2;

/* Per-sample frame, computed once from the shared centerline. */
const SX = new Float64Array(N);
const SZ = new Float64Array(N);
const STX = new Float64Array(N);
const STZ = new Float64Array(N);
const SRX = new Float64Array(N);
const SRZ = new Float64Array(N);
const SYAW = new Float64Array(N);
const SCURV = new Float64Array(N);
const SA = CIRCUIT_SAMPLE_STEP;
const SPOSE: CircuitPose = {
  s: 0,
  x: 0,
  z: 0,
  yaw: 0,
  tangentX: 0,
  tangentZ: 1,
  rightX: 1,
  rightZ: 0,
};

for (let i = 0; i < N; i++) {
  poseAtInto(i * STEP, SPOSE);
  SX[i] = SPOSE.x;
  SZ[i] = SPOSE.z;
  STX[i] = SPOSE.tangentX;
  STZ[i] = SPOSE.tangentZ;
  SRX[i] = SPOSE.rightX;
  SRZ[i] = SPOSE.rightZ;
  SYAW[i] = SPOSE.yaw;
}
for (let i = 0; i < N; i++) {
  const prev = (i - 1 + N) % N;
  const next = (i + 1) % N;
  let dy = SYAW[next] - SYAW[prev];
  if (dy > Math.PI) dy -= TAU;
  else if (dy < -Math.PI) dy += TAU;
  SCURV[i] = dy / (2 * SA);
}

const BOUNDS = (() => {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < N; i++) {
    if (SX[i] < minX) minX = SX[i];
    if (SX[i] > maxX) maxX = SX[i];
    if (SZ[i] < minZ) minZ = SZ[i];
    if (SZ[i] > maxZ) maxZ = SZ[i];
  }
  return { minX, maxX, minZ, maxZ };
})();

/** Closed loop outline reduced to ~14 m spacing for the minimap. */
const MAP_OUTLINE: number[] = (() => {
  const out: number[] = [];
  const stride = 7;
  for (let i = 0; i < N; i += stride) out.push(SX[i], SZ[i]);
  return out;
})();

const MAP_GATES: number[] = (() => {
  const out: number[] = [];
  poseAtInto(0, SPOSE);
  out.push(SPOSE.x, SPOSE.z);
  for (const s of CIRCUIT_SECTOR_GATE_S) {
    poseAtInto(s, SPOSE);
    out.push(SPOSE.x, SPOSE.z);
  }
  return out;
})();

/** Uniform grid over centerline samples for exact nearest-track queries. */
const GRID_CELL = 24;
const GRID_MIN_X = BOUNDS.minX - GRID_CELL * 3;
const GRID_MIN_Z = BOUNDS.minZ - GRID_CELL * 3;
const GRID_COLS = Math.ceil((BOUNDS.maxX + GRID_CELL * 3 - GRID_MIN_X) / GRID_CELL);
const GRID_ROWS = Math.ceil((BOUNDS.maxZ + GRID_CELL * 3 - GRID_MIN_Z) / GRID_CELL);
const SAMPLE_CELLS = (() => {
  const counts = new Int32Array(GRID_COLS * GRID_ROWS + 1);
  const cellOf = new Int32Array(N);
  for (let i = 0; i < N; i++) {
    const c =
      Math.floor((SZ[i] - GRID_MIN_Z) / GRID_CELL) * GRID_COLS +
      Math.floor((SX[i] - GRID_MIN_X) / GRID_CELL);
    cellOf[i] = c;
    counts[c + 1]++;
  }
  for (let c = 0; c < GRID_COLS * GRID_ROWS; c++) counts[c + 1] += counts[c];
  const items = new Int32Array(N);
  const write = counts.slice();
  for (let i = 0; i < N; i++) items[write[cellOf[i]]++] = i;
  return { start: counts, items };
})();

/* ----------------------------------------------------------- geometry utils */

function linearColor(hex: number): [number, number, number] {
  const c = new THREE.Color(hex);
  return [c.r, c.g, c.b];
}

const PALETTE = new Map<number, [number, number, number]>();
function col(hex: number): [number, number, number] {
  let c = PALETTE.get(hex);
  if (!c) {
    c = linearColor(hex);
    PALETTE.set(hex, c);
  }
  return c;
}

/** Collects vertex-colored triangles into one draw call. */
class TriBuilder {
  readonly pos: number[] = [];
  readonly colr: number[] = [];

  tri(
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    cx: number,
    cy: number,
    cz: number,
    c: [number, number, number],
  ): void {
    this.pos.push(ax, ay, az, bx, by, bz, cx, cy, cz);
    this.colr.push(c[0], c[1], c[2], c[0], c[1], c[2], c[0], c[1], c[2]);
  }

  quad(
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    cx: number,
    cy: number,
    cz: number,
    dx: number,
    dy: number,
    dz: number,
    c: [number, number, number],
    c2?: [number, number, number],
  ): void {
    const cc = c2 ?? c;
    this.pos.push(ax, ay, az, bx, by, bz, cx, cy, cz, ax, ay, az, cx, cy, cz, dx, dy, dz);
    this.colr.push(c[0], c[1], c[2], c[0], c[1], c[2], cc[0], cc[1], cc[2]);
    this.colr.push(c[0], c[1], c[2], cc[0], cc[1], cc[2], cc[0], cc[1], cc[2]);
  }

  build(): THREE.BufferGeometry {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(this.colr, 3));
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    return geo;
  }
}

function addGroundRect(
  b: TriBuilder,
  originX: number,
  originZ: number,
  yaw: number,
  forwardOff: number,
  lateralOff: number,
  halfAlong: number,
  halfAcross: number,
  y: number,
  hex: number,
): void {
  const fx = Math.sin(yaw);
  const fz = Math.cos(yaw);
  const rx = Math.cos(yaw);
  const rz = -Math.sin(yaw);
  const cx = originX + fx * forwardOff + rx * lateralOff;
  const cz = originZ + fz * forwardOff + rz * lateralOff;
  const c = col(hex);
  // p0 rear-left, p1 front-left, p2 front-right, p3 rear-right (normal +Y).
  const x0 = cx - fx * halfAlong - rx * halfAcross;
  const z0 = cz - fz * halfAlong - rz * halfAcross;
  const x1 = cx + fx * halfAlong - rx * halfAcross;
  const z1 = cz + fz * halfAlong - rz * halfAcross;
  const x2 = cx + fx * halfAlong + rx * halfAcross;
  const z2 = cz + fz * halfAlong + rz * halfAcross;
  const x3 = cx - fx * halfAlong + rx * halfAcross;
  const z3 = cz - fz * halfAlong + rz * halfAcross;
  b.quad(x0, y, z0, x1, y, z1, x2, y, z2, x3, y, z3, c);
}

function addBoxLocal(
  b: TriBuilder,
  originX: number,
  originZ: number,
  yaw: number,
  forwardOff: number,
  lateralOff: number,
  centerY: number,
  lengthAlong: number,
  height: number,
  widthAcross: number,
  hex: number,
): void {
  const fx = Math.sin(yaw);
  const fz = Math.cos(yaw);
  const rx = Math.cos(yaw);
  const rz = -Math.sin(yaw);
  const cx = originX + fx * forwardOff + rx * lateralOff;
  const cz = originZ + fz * forwardOff + rz * lateralOff;
  const hl = lengthAlong * 0.5;
  const hw = widthAcross * 0.5;
  const hy = height * 0.5;
  const c = col(hex);
  const px = (sf: number, sr: number): number =>
    cx + fx * sf * hl + rx * sr * hw;
  const pz = (sf: number, sr: number): number =>
    cz + fz * sf * hl + rz * sr * hw;
  const yBot = centerY - hy;
  const yTop = centerY + hy;
  // 8 corners: per-end (front/back) x per-side (-1/+1) x y.
  // +f / -f ends.
  for (const sf of [-1, 1]) {
    b.quad(
      px(sf, -1), yBot, pz(sf, -1),
      px(sf, 1), yBot, pz(sf, 1),
      px(sf, 1), yTop, pz(sf, 1),
      px(sf, -1), yTop, pz(sf, -1),
      c,
    );
  }
  // +r / -r sides.
  for (const sr of [-1, 1]) {
    b.quad(
      px(-1, sr), yBot, pz(-1, sr),
      px(1, sr), yBot, pz(1, sr),
      px(1, sr), yTop, pz(1, sr),
      px(-1, sr), yTop, pz(-1, sr),
      c,
    );
  }
  // Top.
  b.quad(
    px(-1, -1), yTop, pz(-1, -1),
    px(1, -1), yTop, pz(1, -1),
    px(1, 1), yTop, pz(1, 1),
    px(-1, 1), yTop, pz(-1, 1),
    c,
  );
}

function addCylinder(
  b: TriBuilder,
  cx: number,
  cz: number,
  yBottom: number,
  yTop: number,
  radius: number,
  sides: number,
  hex: number,
  topHex = hex,
): void {
  const c = col(hex);
  const ct = col(topHex);
  const yaw0 = 0;
  for (let k = 0; k < sides; k++) {
    const a0 = (k / sides) * TAU + yaw0;
    const a1 = ((k + 1) / sides) * TAU + yaw0;
    const x0 = cx + Math.cos(a0) * radius;
    const z0 = cz + Math.sin(a0) * radius;
    const x1 = cx + Math.cos(a1) * radius;
    const z1 = cz + Math.sin(a1) * radius;
    b.quad(x0, yBottom, z0, x1, yBottom, z1, x1, yTop, z1, x0, yTop, z0, c);
    // Top fan (fan triangles share the center; flat cap).
    b.tri(cx, yTop, cz, x0, yTop, z0, x1, yTop, z1, ct);
  }
}

/** Collects textured banner quads into one mesh (one atlas texture). */
class BannerBuilder {
  readonly pos: number[] = [];
  readonly uv: number[] = [];

  add(
    cx: number,
    cy: number,
    cz: number,
    viewFx: number,
    viewFz: number,
    width: number,
    height: number,
    u0: number,
    v0: number,
    u1: number,
    v1: number,
  ): void {
    // Viewer looks along (viewFx, viewFz); screen right = (-fz, fx).
    const srx = -viewFz;
    const srz = viewFx;
    const hw = width * 0.5;
    const hh = height * 0.5;
    const blx = cx - srx * hw;
    const blz = cz - srz * hw;
    const brx = cx + srx * hw;
    const brz = cz + srz * hw;
    const yb = cy - hh;
    const yt = cy + hh;
    // Front and back faces are baked into the geometry so the banner mesh can
    // stay single-sided (shares the terrain standard+map shader program).
    this.pos.push(
      blx, yb, blz, brx, yb, brz, brx, yt, brz,
      blx, yb, blz, brx, yt, brz, blx, yt, blz,
      brx, yb, brz, blx, yb, blz, brx, yt, brz,
      brx, yt, brz, blx, yb, blz, blx, yt, blz,
    );
    this.uv.push(
      u0, v0, u1, v0, u1, v1,
      u0, v0, u1, v1, u0, v1,
      u1, v0, u0, v0, u1, v1,
      u1, v1, u0, v0, u0, v1,
    );
  }

  build(): THREE.BufferGeometry {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    geo.computeBoundingSphere();
    return geo;
  }
}

function makeBannerAtlas(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  // Top row (v 0.5..1): main "HORIZON RING" banner (1024x128).
  ctx.fillStyle = '#070b13';
  ctx.fillRect(0, 0, 1024, 128);
  const grad = ctx.createLinearGradient(0, 0, 1024, 0);
  grad.addColorStop(0, 'rgba(255,106,61,0.28)');
  grad.addColorStop(0.3, 'rgba(255,106,61,0.02)');
  grad.addColorStop(0.72, 'rgba(77,216,255,0.02)');
  grad.addColorStop(1, 'rgba(77,216,255,0.24)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 1024, 128);
  ctx.fillStyle = '#ff6a3d';
  ctx.fillRect(26, 24, 8, 80);
  ctx.fillStyle = '#4dd8ff';
  ctx.fillRect(990, 24, 8, 80);
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  ctx.font = '900 82px "Helvetica Neue", "Arial Black", Arial, sans-serif';
  ctx.fillStyle = '#f8faff';
  ctx.fillText('HORIZON RING', 512, 68);
  // Bottom row (v 0..0.5): four 256x128 cells.
  const cells = ['START / FINISH', 'SECTOR 2', 'SECTOR 3', 'HORIZON DRIVE'];
  const accents = ['#ff6a3d', '#4dd8ff', '#4dd8ff', '#ff6a3d'];
  for (let i = 0; i < 4; i++) {
    const x = i * 256;
    ctx.fillStyle = '#0a111c';
    ctx.fillRect(x, 128, 256, 128);
    ctx.fillStyle = accents[i];
    ctx.fillRect(x + 10, 128, 256 - 20, 5);
    ctx.fillStyle = '#eef3fb';
    ctx.font = `${i === 0 ? 34 : 40}px "Helvetica Neue", "Arial Black", Arial, sans-serif`;
    ctx.fillText(cells[i], x + 128, 198);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

/** Continuous corner runs (where |curvature| exceeds the kerb threshold). */
function cornerSamples(): Uint8Array {
  const flags = new Uint8Array(N);
  for (let i = 0; i < N; i++) {
    const c = Math.abs(SCURV[i]);
    if (c > 0.0095) {
      // Mark a small neighbourhood so corner runs read as full kerb strips.
      for (let k = -2; k <= 2; k++) flags[(i + k + N) % N] = 1;
    }
  }
  return flags;
}

interface WallGrid {
  minX: number;
  minZ: number;
  cell: number;
  cols: number;
  rows: number;
  buckets: number[][];
}

export interface CircuitState {
  active: boolean;
  length: number;
  sampleCount: number;
  trackWidth: number;
  runoffWidth: number;
  corridorHalfWidth: number;
  wallOffset: number;
  wallHeight: number;
  wallColliders: number;
  sectors: number;
  gridSlots: number;
  cornerSamples: number;
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  lamps: { red: number; green: boolean };
  objects: number;
  triangles: number;
}

export class CircuitWorld {
  readonly group = new THREE.Group();
  /** Kept large so `Car.reset` never clamps the circuit bounds. */
  readonly size = 4000;

  active = false;

  private readonly colliders: Collider[] = [];
  private readonly wallGrid: WallGrid;
  private readonly stamp: Int32Array;
  private stampId = 0;

  private readonly ownedGeometries: THREE.BufferGeometry[] = [];
  private readonly ownedMaterials: THREE.Material[] = [];
  private readonly ownedTextures: THREE.Texture[] = [];

  private readonly asphaltMesh: THREE.Mesh;
  private readonly shoulderMesh: THREE.Mesh;
  private readonly terrainMesh: THREE.Mesh;
  private readonly propsMesh: THREE.Mesh;
  private readonly bannerMesh: THREE.Mesh | null = null;
  private readonly lampMats: THREE.MeshBasicMaterial[] = [];
  private lampRed = 0;
  private lampGreen = false;

  private prDist = 0;
  private prLat = 0;
  private prS = 0;
  private prIdx = 0;
  private readonly normalScratch = new THREE.Vector3(0, 1, 0);

  private readonly cornerCount: number;
  private readonly meshCount: number;
  private readonly triEstimate: number;

  private disposed = false;

  constructor(scene: THREE.Scene, roads: Roads) {
    this.group.name = 'circuit';
    this.group.visible = false;
    this.group.matrixAutoUpdate = false;

    const profile = profileFor('circuit', CIRCUIT_TRACK_WIDTH);
    void profile;

    // ── Asphalt ribbon ────────────────────────────────────────────────
    const asphaltMat = roads.circuitAsphaltMaterial(CIRCUIT_TRACK_WIDTH);
    const asphaltGeo = this.buildRibbonGeometry(-HALF, HALF, CIRCUIT_ASPHALT_LIFT, CIRCUIT_ASPHALT_LIFT, true);
    this.asphaltMesh = new THREE.Mesh(asphaltGeo, asphaltMat);
    this.asphaltMesh.name = 'circuit-asphalt';
    this.asphaltMesh.receiveShadow = true;
    this.group.add(this.asphaltMesh);
    this.ownedGeometries.push(asphaltGeo);

    // ── Runoff / shoulder ribbon ──────────────────────────────────────
    const shoulderGeo = this.buildRibbonGeometry(
      HALF,
      HALF + SHOULDER,
      CIRCUIT_ASPHALT_LIFT - 0.004,
      CIRCUIT_SHOULDER_LIFT,
      false,
    );
    const shoulderMat = new THREE.MeshStandardMaterial({
      color: 0x565b63,
      roughness: 0.94,
      metalness: 0,
    });
    shoulderMat.name = 'circuit-runoff';
    this.shoulderMesh = new THREE.Mesh(shoulderGeo, shoulderMat);
    this.shoulderMesh.name = 'circuit-runoff';
    this.shoulderMesh.receiveShadow = true;
    this.group.add(this.shoulderMesh);
    this.ownedGeometries.push(shoulderGeo);
    this.ownedMaterials.push(shoulderMat);

    // ── Grass / terrain patch ─────────────────────────────────────────
    const terrainGeo = this.buildTerrainGeometry();
    const terrainMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 1,
      metalness: 0,
      side: THREE.DoubleSide,
    });
    terrainMat.name = 'circuit-terrain';
    this.terrainMesh = new THREE.Mesh(terrainGeo, terrainMat);
    this.terrainMesh.name = 'circuit-terrain';
    this.terrainMesh.receiveShadow = true;
    this.group.add(this.terrainMesh);
    this.ownedGeometries.push(terrainGeo);
    this.ownedMaterials.push(terrainMat);

    // ── Walls + props + painted markings (one vertex-colored mesh) ────
    const b = new TriBuilder();
    const corners = cornerSamples();
    this.cornerCount = corners.reduce((a, v) => a + v, 0);
    this.buildWalls(b);
    this.buildKerbs(b, corners);
    this.buildMarkings(b);
    this.buildGantryStructure(b);
    this.buildSectorGates(b);
    this.buildGrandstand(b);
    this.buildPitBuilding(b);
    this.buildMarshalPosts(b);
    this.buildLightMasts(b);
    this.buildTireStacks(b, corners);
    const propsGeo = b.build();
    const propsMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.82,
      metalness: 0.08,
      side: THREE.DoubleSide,
    });
    propsMat.name = 'circuit-props';
    this.propsMesh = new THREE.Mesh(propsGeo, propsMat);
    this.propsMesh.name = 'circuit-props';
    this.propsMesh.receiveShadow = true;
    this.group.add(this.propsMesh);
    this.ownedGeometries.push(propsGeo);
    this.ownedMaterials.push(propsMat);

    // ── Banner atlas (gantry, sector gates, grandstand) ───────────────
    const atlas = makeBannerAtlas();
    if (atlas) {
      const bb = new BannerBuilder();
      this.buildBanners(bb);
      const bannerGeo = bb.build();
      const bannerMat = new THREE.MeshStandardMaterial({
        map: atlas,
        roughness: 0.92,
        metalness: 0,
        emissive: 0x3a3a3a,
        emissiveIntensity: 0.55,
      });
      bannerMat.name = 'circuit-banners';
      this.bannerMesh = new THREE.Mesh(bannerGeo, bannerMat);
      this.bannerMesh.name = 'circuit-banners';
      this.group.add(this.bannerMesh);
      this.ownedGeometries.push(bannerGeo);
      this.ownedMaterials.push(bannerMat);
      this.ownedTextures.push(atlas);
    }

    // ── Start lamps (five shared-geometry bulbs; colors updated from race state) ──
    {
      const lampGeo = new THREE.BoxGeometry(0.42, 0.42, 0.2);
      poseAtInto(0, SPOSE);
      for (let k = 0; k < 5; k++) {
        const lat = -2.8 + k * 1.4;
        const lampMat = new THREE.MeshBasicMaterial({ color: 0x260b09 });
        lampMat.name = 'circuit-start-lamps';
        const lamp = new THREE.Mesh(lampGeo, lampMat);
        lamp.name = `circuit-start-lamp-${k}`;
        lamp.position.set(
          SPOSE.x + SPOSE.tangentX * -0.62 + SPOSE.rightX * lat,
          4.15,
          SPOSE.z + SPOSE.tangentZ * -0.62 + SPOSE.rightZ * lat,
        );
        lamp.rotation.set(0, SPOSE.yaw, 0);
        lamp.frustumCulled = false;
        this.group.add(lamp);
        this.lampMats.push(lampMat);
        this.ownedMaterials.push(lampMat);
      }
      this.ownedGeometries.push(lampGeo);
    }

    // ── Barrier colliders + uniform broadphase grid ───────────────────
    this.buildWallColliders();
    this.wallGrid = this.buildWallGrid();
    this.stamp = new Int32Array(this.colliders.length);

    let triangles = 0;
    this.group.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh) return;
      const g = mesh.geometry as THREE.BufferGeometry;
      if (g.index) triangles += g.index.count / 3;
      else {
        const pos = g.getAttribute('position');
        if (pos) triangles += pos.count / 3;
      }
      if (mesh instanceof THREE.InstancedMesh) triangles *= 1;
    });
    this.triEstimate = Math.round(triangles);
    let objects = 0;
    this.group.traverse(() => {
      objects++;
    });
    this.meshCount = objects;

    scene.add(this.group);
  }

  // -------------------------------------------------------------- lifecycle

  /** Activate the circuit and return the grid pose for `gridIndex` (0..7). */
  start(gridIndex = 0): { position: THREE.Vector3; yaw: number } {
    this.active = true;
    this.group.visible = true;
    this.setStartLights(0, false);
    return this.gridPose(gridIndex);
  }

  /** Leave the circuit (the static world becomes visible again). */
  stop(): void {
    this.active = false;
    this.group.visible = false;
  }

  /** Restart pose for `gridIndex` (same as the start pose). */
  resetPose(gridIndex = 0): { position: THREE.Vector3; yaw: number } {
    return this.gridPose(gridIndex);
  }

  /** Neutral fallback spawn: the final grid slot. */
  placeholderSpawn(): { position: THREE.Vector3; yaw: number } {
    return this.gridPose(CIRCUIT_MAX_GRID - 1);
  }

  gridPose(gridIndex = 0): { position: THREE.Vector3; yaw: number } {
    const idx = Math.max(0, Math.min(CIRCUIT_GRID_SLOTS.length - 1, Math.floor(gridIndex)));
    const slot = CIRCUIT_GRID_SLOTS[idx];
    return {
      position: new THREE.Vector3(slot.x, this.heightAt(slot.x, slot.z), slot.z),
      yaw: slot.yaw,
    };
  }

  /** Pose helper returning world position + yaw for an arc length/lateral. */
  poseAt(s: number, lateral = 0): { position: THREE.Vector3; yaw: number; s: number } {
    poseAtInto(s, SPOSE);
    const x = SPOSE.x + SPOSE.rightX * lateral;
    const z = SPOSE.z + SPOSE.rightZ * lateral;
    return {
      position: new THREE.Vector3(x, this.heightAt(x, z), z),
      yaw: SPOSE.yaw,
      s: wrapCircuitS(s),
    };
  }

  /** Update the five start gantry lamps from the race countdown. */
  setStartLights(redCount: number, green: boolean): void {
    const red = Math.max(0, Math.min(5, Math.floor(Number.isFinite(redCount) ? redCount : 0)));
    const gr = green === true;
    if (red === this.lampRed && gr === this.lampGreen) return;
    this.lampRed = red;
    this.lampGreen = gr;
    if (this.lampMats.length === 0) return;
    for (let i = 0; i < 5; i++) {
      const mat = this.lampMats[i];
      if (!mat) continue;
      if (gr) mat.color.setHex(0x2dff7a);
      else if (i < red) mat.color.setHex(0xff2f1f);
      else mat.color.setHex(0x260b09);
    }
  }

  // -------------------------------------------------------- world sampler

  heightAt(x: number, z: number): number {
    const d = this.project(x, z);
    if (d <= HALF) return CIRCUIT_ASPHALT_LIFT;
    if (d <= WALL_LAT) {
      const t = (d - HALF) / (WALL_LAT - HALF);
      const edge = Math.min(1, t * 3.2);
      const s = edge * edge * (3 - 2 * edge);
      return CIRCUIT_ASPHALT_LIFT + (CIRCUIT_SHOULDER_LIFT - CIRCUIT_ASPHALT_LIFT) * s;
    }
    if (d <= WALL_LAT + 1.6) {
      const t = (d - WALL_LAT) / 1.6;
      const s = t * t * (3 - 2 * t);
      return CIRCUIT_SHOULDER_LIFT * (1 - s);
    }
    return 0;
  }

  normalAt(_x: number, _z: number, out = this.normalScratch): THREE.Vector3 {
    return out.copy(this.normalScratch.set(0, 1, 0));
  }

  surfaceAt(x: number, z: number): SurfaceType {
    return this.project(x, z) <= WALL_LAT ? 'asphalt' : 'grass';
  }

  /** Projected track info for QA/debug (no allocation in gameplay paths). */
  projectInfo(x: number, z: number): { s: number; lateral: number; distance: number } {
    this.project(x, z);
    return { s: this.prS, lateral: this.prLat, distance: this.prDist };
  }

  // ------------------------------------------------------------ collision

  queryNear(x: number, z: number, radius: number, out: Collider[]): Collider[] {
    out.length = 0;
    if (!this.active) return out;
    const g = this.wallGrid;
    const reach = radius > 0 ? radius : 0;
    const pad = reach + WALL_RADIUS + 0.5;
    const c0x = Math.max(0, Math.floor((x - pad - g.minX) / g.cell));
    const c1x = Math.min(g.cols - 1, Math.floor((x + pad - g.minX) / g.cell));
    const c0z = Math.max(0, Math.floor((z - pad - g.minZ) / g.cell));
    const c1z = Math.min(g.rows - 1, Math.floor((z + pad - g.minZ) / g.cell));
    const id = ++this.stampId;
    for (let cz = c0z; cz <= c1z; cz++) {
      const row = cz * g.cols;
      for (let cx = c0x; cx <= c1x; cx++) {
        const bucket = g.buckets[row + cx];
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) {
          const idx = bucket[i];
          if (this.stamp[idx] === id) continue;
          this.stamp[idx] = id;
          const c = this.colliders[idx];
          if (colliderPointDistance(x, z, c) <= reach) out.push(c);
        }
      }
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
    out.length = 0;
    if (!this.active) return out;
    const g = this.wallGrid;
    const reach = radius > 0 ? radius : 0;
    const pad = reach + WALL_RADIUS + 0.5;
    const minX = Math.min(x0, x1) - pad;
    const maxX = Math.max(x0, x1) + pad;
    const minZ = Math.min(z0, z1) - pad;
    const maxZ = Math.max(z0, z1) + pad;
    const c0x = Math.max(0, Math.floor((minX - g.minX) / g.cell));
    const c1x = Math.min(g.cols - 1, Math.floor((maxX - g.minX) / g.cell));
    const c0z = Math.max(0, Math.floor((minZ - g.minZ) / g.cell));
    const c1z = Math.min(g.rows - 1, Math.floor((maxZ - g.minZ) / g.cell));
    const id = ++this.stampId;
    for (let cz = c0z; cz <= c1z; cz++) {
      const row = cz * g.cols;
      for (let cx = c0x; cx <= c1x; cx++) {
        const bucket = g.buckets[row + cx];
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) {
          const idx = bucket[i];
          if (this.stamp[idx] === id) continue;
          this.stamp[idx] = id;
          const c = this.colliders[idx];
          if (segmentColliderDistance(x0, z0, x1, z1, c) <= reach) out.push(c);
        }
      }
    }
    return out;
  }

  /** QA readback: every barrier collider on the circuit. */
  colliderList(out: Collider[]): Collider[] {
    out.length = 0;
    if (!this.active) return out;
    for (let i = 0; i < this.colliders.length; i++) out.push(this.colliders[i]);
    return out;
  }

  // ------------------------------------------------------------------ map

  /** World x,z pairs of the closed circuit outline (for the local minimap). */
  fillMapOutline(out: number[]): void {
    out.length = 0;
    for (let i = 0; i < MAP_OUTLINE.length; i++) out.push(MAP_OUTLINE[i]);
  }

  /** World x,z pairs of the start/finish + two sector gates. */
  fillMapGates(out: number[]): void {
    out.length = 0;
    for (let i = 0; i < MAP_GATES.length; i++) out.push(MAP_GATES[i]);
  }

  /** Compatibility with EndlessMapSource: full loop ribbon (unused by circuit map). */
  fillMapPolyline(out: number[], _range: number): void {
    this.fillMapOutline(out);
  }

  /** Compatibility with EndlessMapSource: single racer is drawn by the HUD. */
  fillMapTraffic(out: number[]): void {
    out.length = 0;
  }

  // -------------------------------------------------------------- queries

  private nearestSampleIndex(x: number, z: number): number {
    let cx = Math.floor((x - GRID_MIN_X) / GRID_CELL);
    let cz = Math.floor((z - GRID_MIN_Z) / GRID_CELL);
    cx = Math.max(0, Math.min(GRID_COLS - 1, cx));
    cz = Math.max(0, Math.min(GRID_ROWS - 1, cz));
    const { start, items } = SAMPLE_CELLS;
    let best = 0;
    let bestD = Infinity;
    const maxRing = Math.max(GRID_COLS, GRID_ROWS);
    for (let r = 0; r <= maxRing; r++) {
      if (bestD < Infinity && (r - 1) * GRID_CELL > Math.sqrt(bestD) + GRID_CELL) break;
      const zLo = cz - r;
      const zHi = cz + r;
      const xLo = cx - r;
      const xHi = cx + r;
      for (let gz = Math.max(0, zLo); gz <= Math.min(GRID_ROWS - 1, zHi); gz++) {
        const onZEdge = gz === zLo || gz === zHi;
        const gxStart = onZEdge ? Math.max(0, xLo) : Math.max(0, cx - r);
        const gxEnd = onZEdge ? Math.min(GRID_COLS - 1, xHi) : Math.min(GRID_COLS - 1, cx + r);
        if (!onZEdge && r > 0) {
          // Only the two vertical sides of the ring.
          for (let side = 0; side < 2; side++) {
            const gx = side === 0 ? xLo : xHi;
            if (gx < 0 || gx >= GRID_COLS) continue;
            const cell = gz * GRID_COLS + gx;
            for (let k = start[cell]; k < start[cell + 1]; k++) {
              const i = items[k];
              const dx = SX[i] - x;
              const dz = SZ[i] - z;
              const d = dx * dx + dz * dz;
              if (d < bestD) {
                bestD = d;
                best = i;
              }
            }
          }
          continue;
        }
        for (let gx = gxStart; gx <= gxEnd; gx++) {
          const cell = gz * GRID_COLS + gx;
          for (let k = start[cell]; k < start[cell + 1]; k++) {
            const i = items[k];
            const dx = SX[i] - x;
            const dz = SZ[i] - z;
            const d = dx * dx + dz * dz;
            if (d < bestD) {
              bestD = d;
              best = i;
            }
          }
        }
      }
    }
    return best;
  }

  /** Distance from the centerline, signed lateral and arc length into scratch. */
  private project(x: number, z: number): number {
    const i = this.nearestSampleIndex(x, z);
    let bestD2 = Infinity;
    let bestS = i * STEP;
    let bestTx = STX[i];
    let bestTz = STZ[i];
    let bestRx = SRX[i];
    let bestRz = SRZ[i];
    let bestLat = 0;
    for (let seg = -1; seg <= 0; seg++) {
      const a = (i + seg + N) % N;
      const b = (a + 1) % N;
      const ax = SX[a];
      const az = SZ[a];
      const ex = SX[b] - ax;
      const ez = SZ[b] - az;
      const lenSq = ex * ex + ez * ez;
      let t = lenSq > 1e-12 ? ((x - ax) * ex + (z - az) * ez) / lenSq : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const qx = ax + ex * t;
      const qz = az + ez * t;
      const dx = x - qx;
      const dz = z - qz;
      const d2 = dx * dx + dz * dz;
      if (d2 < bestD2) {
        bestD2 = d2;
        bestS = ((a + t) * STEP) % CIRCUIT_LENGTH;
        const tx = STX[a];
        const tz = STZ[a];
        bestTx = tx;
        bestTz = tz;
        bestRx = tz;
        bestRz = -tx;
        bestLat = dx * bestRx + dz * bestRz;
      }
    }
    void bestTx;
    void bestTz;
    this.prDist = Math.sqrt(bestD2);
    this.prLat = bestLat;
    this.prS = bestS;
    this.prIdx = i;
    return this.prDist;
  }

  // ------------------------------------------------------------- geometry

  private buildRibbonGeometry(
    innerLat: number,
    outerLat: number,
    yInner: number,
    yOuter: number,
    withUv: boolean,
  ): THREE.BufferGeometry {
    const rows = N + 1;
    const pos = new Float32Array(rows * 2 * 3);
    const nrm = new Float32Array(rows * 2 * 3);
    const uv = withUv ? new Float32Array(rows * 2 * 2) : null;
    const index = new Uint32Array(N * 6);
    for (let r = 0; r < rows; r++) {
      const i = r % N;
      const s = r * STEP;
      // Inner edge (closer to the centerline), outer edge.
      const inX = SX[i] + SRX[i] * innerLat;
      const inZ = SZ[i] + SRZ[i] * innerLat;
      const outX = SX[i] + SRX[i] * outerLat;
      const outZ = SZ[i] + SRZ[i] * outerLat;
      const o = r * 6;
      pos[o] = inX;
      pos[o + 1] = yInner;
      pos[o + 2] = inZ;
      pos[o + 3] = outX;
      pos[o + 4] = yOuter;
      pos[o + 5] = outZ;
      nrm[o + 1] = 1;
      nrm[o + 4] = 1;
      if (uv) {
        const uo = r * 4;
        uv[uo] = 0;
        uv[uo + 1] = s / 12;
        uv[uo + 2] = 1;
        uv[uo + 3] = s / 12;
      }
      if (i === N - 1 || r === rows - 1) continue;
    }
    for (let i = 0; i < N; i++) {
      const a = i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      const o = i * 6;
      // Upward-facing winding: inner_i -> inner_next -> outer_next, inner_i -> outer_next -> outer_i.
      index[o] = a;
      index[o + 1] = c;
      index[o + 2] = d;
      index[o + 3] = a;
      index[o + 4] = d;
      index[o + 5] = b;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
    if (uv) geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setIndex(new THREE.BufferAttribute(index, 1));
    geo.computeBoundingSphere();
    return geo;
  }

  private buildTerrainGeometry(): THREE.BufferGeometry {
    const width = 1700;
    const depth = 1400;
    const segX = 54;
    const segZ = 44;
    const cx = (BOUNDS.minX + BOUNDS.maxX) * 0.5;
    const cz = (BOUNDS.minZ + BOUNDS.maxZ) * 0.5;
    const geo = new THREE.PlaneGeometry(width, depth, segX, segZ);
    geo.rotateX(-Math.PI / 2);
    const pos = geo.getAttribute('position') as THREE.BufferAttribute;
    const colors = new Float32Array(pos.count * 3);
    const greenDark = col(0x2a4d2c);
    const greenMid = col(0x3d6a34);
    const greenLight = col(0x567d3f);
    const dry = col(0x6f7a45);
    for (let i = 0; i < pos.count; i++) {
      const lx = pos.getX(i);
      const lz = pos.getZ(i);
      const x = cx + lx;
      const z = cz + lz;
      this.project(x, z);
      const d = this.prDist;
      const far = Math.max(0, Math.min(1, (d - 24) / 220));
      const smooth = far * far * (3 - 2 * far);
      const n1 = Math.sin(x * 0.0061 + z * 0.0043);
      const n2 = Math.sin(x * 0.0137 - z * 0.0091 + 2.1);
      const n3 = Math.cos(x * 0.0029 + z * 0.0037 - 0.8);
      const hill = smooth * (5.5 + 4.2 * n1 + 2.3 * n2 + 2.4 * n3);
      pos.setY(i, -0.04 + Math.max(0, hill));
      const tone = 0.5 + 0.5 * (0.55 * n1 + 0.3 * n2 + 0.15 * n3);
      const t1 = Math.max(0, Math.min(1, tone));
      const t2 = Math.max(0, Math.min(1, (tone - 0.55) / 0.45));
      const r = greenDark[0] + (greenMid[0] - greenDark[0]) * t1 + (greenLight[0] - greenMid[0]) * t2;
      const g = greenDark[1] + (greenMid[1] - greenDark[1]) * t1 + (greenLight[1] - greenMid[1]) * t2;
      const b = greenDark[2] + (greenMid[2] - greenDark[2]) * t1 + (greenLight[2] - greenMid[2]) * t2;
      const dryMix = smooth * 0.22 * (0.5 + 0.5 * n2);
      colors[i * 3] = r + (dry[0] - r) * dryMix;
      colors[i * 3 + 1] = g + (dry[1] - g) * dryMix;
      colors[i * 3 + 2] = b + (dry[2] - b) * dryMix;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    pos.needsUpdate = true;
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    return geo;
  }

  private buildWalls(b: TriBuilder): void {
    const yBot = WALL_BASE_Y;
    const yTop = WALL_TOP_Y;
    const white = col(0xe6e9ee);
    const red = col(0xd23a2c);
    const top = col(0xf0f2f5);
    const outer = col(0x7d838c);
    for (const sign of [-1, 1]) {
      const latInner = sign * (WALL_LAT - WALL_HALF_T);
      const latOuter = sign * (WALL_LAT + WALL_HALF_T);
      for (let i = 0; i < N; i++) {
        const j = (i + 1) % N;
        const band = Math.floor(i / 4) % 2 === 0;
        const innerC = band ? white : red;
        const outerC = band ? outer : col(0x5c6169);
        const ix0 = SX[i] + SRX[i] * latInner;
        const iz0 = SZ[i] + SRZ[i] * latInner;
        const ix1 = SX[j] + SRX[j] * latInner;
        const iz1 = SZ[j] + SRZ[j] * latInner;
        const ox0 = SX[i] + SRX[i] * latOuter;
        const oz0 = SZ[i] + SRZ[i] * latOuter;
        const ox1 = SX[j] + SRX[j] * latOuter;
        const oz1 = SZ[j] + SRZ[j] * latOuter;
        // Inner face (toward the track).
        b.quad(ix0, yBot, iz0, ix1, yBot, iz1, ix1, yTop, iz1, ix0, yTop, iz0, innerC);
        // Outer face.
        b.quad(ox0, yBot, oz0, ox1, yBot, oz1, ox1, yTop, oz1, ox0, yTop, oz0, outerC);
        // Top cap.
        b.quad(ix0, yTop, iz0, ix1, yTop, iz1, ox1, yTop, oz1, ox0, yTop, oz0, top);
      }
    }
  }

  private buildKerbs(b: TriBuilder, corners: Uint8Array): void {
    const y = CIRCUIT_ASPHALT_LIFT + 0.045;
    const white = col(0xf2f4f8);
    const red = col(0xd83a2a);
    const inLat = HALF + 0.02;
    const outLat = HALF + 1.26;
    for (let i = 0; i < N; i++) {
      if (!corners[i]) continue;
      const j = (i + 1) % N;
      const band = Math.floor((i * STEP) / 1.5) % 2 === 0;
      const c = band ? white : red;
      for (const sign of [-1, 1]) {
        const l0 = sign * inLat;
        const l1 = sign * outLat;
        const a0x = SX[i] + SRX[i] * l0;
        const a0z = SZ[i] + SRZ[i] * l0;
        const a1x = SX[i] + SRX[i] * l1;
        const a1z = SZ[i] + SRZ[i] * l1;
        const b0x = SX[j] + SRX[j] * l0;
        const b0z = SZ[j] + SRZ[j] * l0;
        const b1x = SX[j] + SRX[j] * l1;
        const b1z = SZ[j] + SRZ[j] * l1;
        // Use consistent upward winding regardless of side.
        if (sign < 0) {
          b.quad(a0x, y, a0z, b0x, y, b0z, b1x, y, b1z, a1x, y, a1z, c);
        } else {
          b.quad(a1x, y, a1z, b1x, y, b1z, b0x, y, b0z, a0x, y, a0z, c);
        }
      }
    }
  }

  private buildMarkings(b: TriBuilder): void {
    // Continuous white edge lines just inside the 14 m track edge.
    const edgeY = CIRCUIT_ASPHALT_LIFT + 0.012;
    const edgeWhite = col(0xeef1f5);
    for (const sign of [-1, 1]) {
      const latIn = sign * (HALF - 0.26);
      const latOut = sign * (HALF - 0.14);
      for (let i = 0; i < N; i++) {
        const j = (i + 1) % N;
        const i0x = SX[i] + SRX[i] * latIn;
        const i0z = SZ[i] + SRZ[i] * latIn;
        const i1x = SX[j] + SRX[j] * latIn;
        const i1z = SZ[j] + SRZ[j] * latIn;
        const o0x = SX[i] + SRX[i] * latOut;
        const o0z = SZ[i] + SRZ[i] * latOut;
        const o1x = SX[j] + SRX[j] * latOut;
        const o1z = SZ[j] + SRZ[j] * latOut;
        if (sign > 0) {
          b.quad(i0x, edgeY, i0z, i1x, edgeY, i1z, o1x, edgeY, o1z, o0x, edgeY, o0z, edgeWhite);
        } else {
          b.quad(o0x, edgeY, o0z, o1x, edgeY, o1z, i1x, edgeY, i1z, i0x, edgeY, i0z, edgeWhite);
        }
      }
    }
    // Start/finish chequered band.
    poseAtInto(0, SPOSE);
    const cellW = 1.0;
    const cellL = 0.75;
    for (let r = 0; r < 2; r++) {
      for (let c = 0; c < 14; c++) {
        const lat = -HALF + cellW * (c + 0.5);
        const fwd = (r - 0.5) * cellL;
        addGroundRect(
          b, SPOSE.x, SPOSE.z, SPOSE.yaw, fwd, lat, cellL * 0.5, cellW * 0.5,
          CIRCUIT_ASPHALT_LIFT + 0.024, (r + c) % 2 === 0 ? 0xf4f6fa : 0x15171c,
        );
      }
    }
    // Grid boxes.
    for (const slot of CIRCUIT_GRID_SLOTS) {
      const y = CIRCUIT_ASPHALT_LIFT + 0.022;
      const paint = slot.index === 0 ? 0xffc44d : 0xe9edf4;
      // Side bars (parallel to travel).
      addGroundRect(b, slot.x, slot.z, slot.yaw, 0.1, -1.18, 2.25, 0.065, y, paint);
      addGroundRect(b, slot.x, slot.z, slot.yaw, 0.1, 1.18, 2.25, 0.065, y, paint);
      // Front bar.
      addGroundRect(b, slot.x, slot.z, slot.yaw, 2.4, 0, 0.075, 1.245, y, paint);
    }
    // Sector lines.
    for (const s of CIRCUIT_SECTOR_GATE_S) {
      poseAtInto(s, SPOSE);
      addGroundRect(
        b, SPOSE.x, SPOSE.z, SPOSE.yaw, 0, 0, 0.12, HALF, CIRCUIT_ASPHALT_LIFT + 0.022, 0x42d6ff,
      );
      addGroundRect(
        b, SPOSE.x, SPOSE.z, SPOSE.yaw, -0.3, 0, 0.05, HALF, CIRCUIT_ASPHALT_LIFT + 0.022, 0xffffff,
      );
    }
  }

  private buildGantryStructure(b: TriBuilder): void {
    poseAtInto(0, SPOSE);
    const ox = SPOSE.x;
    const oz = SPOSE.z;
    const yaw = SPOSE.yaw;
    const steel = 0x232833;
    const accent = 0xff6a3d;
    const light = 0xcfd4dc;
    // Posts.
    for (const lat of [-11.3, 11.3]) {
      addBoxLocal(b, ox, oz, yaw, 0, lat, 3.55, 0.62, 7.1, 0.62, steel);
      addBoxLocal(b, ox, oz, yaw, 0, lat, 0.55, 0.95, 1.1, 0.95, light);
      addBoxLocal(b, ox, oz, yaw, 0, lat, 2.4, 0.68, 0.28, 0.68, accent);
    }
    // Top truss beam.
    addBoxLocal(b, ox, oz, yaw, 0, 0, 6.9, 1.0, 0.95, 23.4, steel);
    addBoxLocal(b, ox, oz, yaw, 0, 0, 7.42, 1.08, 0.14, 23.6, accent);
    addBoxLocal(b, ox, oz, yaw, 0, 0, 6.38, 1.06, 0.14, 23.6, accent);
    // Lamp housing bar.
    addBoxLocal(b, ox, oz, yaw, -0.55, 0, 4.32, 0.32, 0.5, 7.2, 0x14171d);
    // Small side tags.
    addBoxLocal(b, ox, oz, yaw, 0, -7.4, 6.25, 0.5, 0.5, 1.4, accent);
    addBoxLocal(b, ox, oz, yaw, 0, 7.4, 6.25, 0.5, 0.5, 1.4, 0x4dd8ff);
  }

  private buildSectorGates(b: TriBuilder): void {
    const steel = 0x232833;
    const cyan = 0x4dd8ff;
    for (const s of CIRCUIT_SECTOR_GATE_S) {
      poseAtInto(s, SPOSE);
      const ox = SPOSE.x;
      const oz = SPOSE.z;
      const yaw = SPOSE.yaw;
      for (const lat of [-11.2, 11.2]) {
        addBoxLocal(b, ox, oz, yaw, 0, lat, 2.7, 0.42, 5.4, 0.42, steel);
        addBoxLocal(b, ox, oz, yaw, 0, lat, 0.6, 0.68, 1.2, 0.68, 0xcfd4dc);
        addBoxLocal(b, ox, oz, yaw, 0, lat, 3.2, 0.48, 0.22, 0.48, cyan);
      }
      addBoxLocal(b, ox, oz, yaw, 0, 0, 5.4, 0.55, 0.42, 22.9, steel);
      addBoxLocal(b, ox, oz, yaw, 0, 0, 5.62, 0.6, 0.1, 23.0, cyan);
    }
  }

  private buildGrandstand(b: TriBuilder): void {
    // Along the start straight, outside the right-hand wall.
    poseAtInto(190, SPOSE);
    const ox = SPOSE.x;
    const oz = SPOSE.z;
    const yaw = SPOSE.yaw;
    const conc = 0x8d939c;
    const seat = 0x1d3f5e;
    const roof = 0x252a33;
    const length = 142;
    for (let tier = 0; tier < 6; tier++) {
      const top = 1.25 + tier * 0.82;
      const lat = 18 + tier * 2.05;
      addBoxLocal(b, ox, oz, yaw, 0, lat, top * 0.5, length, top, 2.05, conc);
      addBoxLocal(b, ox, oz, yaw, 0, lat, top + 0.07, length - 2, 0.14, 1.6, seat);
    }
    // Crowd colour flecks on a few tiers (low-poly blocks).
    const flecks = [0xff6a3d, 0xf5f7fc, 0x4dd8ff, 0xffc44d];
    for (let tier = 0; tier < 4; tier++) {
      const top = 1.25 + tier * 0.82 + 0.22;
      const lat = 18 + tier * 2.05;
      for (let k = 0; k < 12; k++) {
        const fwd = -length * 0.45 + k * (length * 0.9 / 11);
        const hex = flecks[(k + tier * 3) % flecks.length];
        addBoxLocal(b, ox, oz, yaw, fwd + ((k % 3) - 1) * 1.6, lat, top + 0.08, 0.8, 0.5, 0.62, hex);
      }
    }
    // Roof canopy + columns + back wall.
    addBoxLocal(b, ox, oz, yaw, 0, 25.5, 11.4, length + 6, 0.36, 16, roof);
    addBoxLocal(b, ox, oz, yaw, 0, 18.0, 11.58, length + 6, 0.16, 0.5, 0xff6a3d);
    for (let k = -3; k <= 3; k++) {
      const fwd = k * (length / 6.4);
      addBoxLocal(b, ox, oz, yaw, fwd, 31.8, 5.4, 0.42, 10.8, 0.42, 0x353b45);
    }
    addBoxLocal(b, ox, oz, yaw, 0, 32.4, 2.1, length, 4.2, 0.5, 0x5e646e);
  }

  private buildPitBuilding(b: TriBuilder): void {
    // Left side of the start straight, facing the track.
    poseAtInto(140, SPOSE);
    const ox = SPOSE.x;
    const oz = SPOSE.z;
    const yaw = SPOSE.yaw;
    const wall = 0xe2e5eb;
    const dark = 0x1b2430;
    const lat = -25;
    addBoxLocal(b, ox, oz, yaw, 0, lat, 2.9, 92, 5.8, 9.2, wall);
    addBoxLocal(b, ox, oz, yaw, 0, lat, 5.95, 94, 0.35, 11, 0x2b303a);
    addBoxLocal(b, ox, oz, yaw, 0, lat + 4.72, 5.05, 92.4, 0.32, 0.28, 0xff6a3d);
    // Garage doors along the track-facing side.
    for (let k = 0; k < 8; k++) {
      const fwd = -36 + k * 10.2;
      addBoxLocal(b, ox, oz, yaw, fwd, lat + 4.64, 1.95, 6.6, 3.5, 0.16, dark);
      addBoxLocal(b, ox, oz, yaw, fwd, lat + 4.72, 3.85, 6.9, 0.22, 0.16, 0x4dd8ff);
    }
  }

  private buildMarshalPosts(b: TriBuilder): void {
    const base = 0xd6dae1;
    const red = 0xd23a2c;
    const glass = 0x172130;
    let side = 1;
    for (let s = 100; s < CIRCUIT_LENGTH; s += 200) {
      poseAtInto(s, SPOSE);
      const lat = side * 12.6;
      side = -side;
      addBoxLocal(b, SPOSE.x, SPOSE.z, SPOSE.yaw, 0, lat, 1.35, 2.3, 2.7, 2.3, base);
      addBoxLocal(b, SPOSE.x, SPOSE.z, SPOSE.yaw, 0, lat, 2.82, 2.9, 0.24, 2.9, red);
      // Window facing the track.
      const inLat = lat - Math.sign(lat) * 1.17;
      addBoxLocal(b, SPOSE.x, SPOSE.z, SPOSE.yaw, 0, inLat, 1.75, 1.5, 0.9, 0.08, glass);
    }
  }

  private buildLightMasts(b: TriBuilder): void {
    const pole = 0x5b626d;
    const head = 0x2f343d;
    const lamp = 0xfff1cf;
    let side = -1;
    for (let s = 40; s < CIRCUIT_LENGTH; s += 165) {
      poseAtInto(s, SPOSE);
      const lat = side * 13.2;
      side = -side;
      addBoxLocal(b, SPOSE.x, SPOSE.z, SPOSE.yaw, 0, lat, 5.5, 0.24, 11, 0.24, pole);
      addBoxLocal(b, SPOSE.x, SPOSE.z, SPOSE.yaw, 0, lat - Math.sign(lat) * 0.7, 11.05, 0.3, 0.18, 2.2, head);
      for (let k = -1; k <= 1; k++) {
        addBoxLocal(
          b, SPOSE.x, SPOSE.z, SPOSE.yaw, 0,
          lat - Math.sign(lat) * (0.7 + k * 0.55), 10.9, 0.36, 0.2, 0.4, lamp,
        );
      }
    }
  }

  private buildTireStacks(b: TriBuilder, corners: Uint8Array): void {
    let count = 0;
    for (let i = 0; i < N; i++) {
      if (!corners[i] || i % 7 !== 0) continue;
      const curv = SCURV[i];
      // Outside of the corner is the opposite side of the turn direction.
      const side = curv > 0 ? -1 : 1;
      const lat = side * 11.3;
      const cx = SX[i] + SRX[i] * lat;
      const cz = SZ[i] + SRZ[i] * lat;
      const stack = 2 + (count % 2);
      for (let k = 0; k < stack; k++) {
        const y0 = 0.02 + k * 0.34;
        const top = k === stack - 1 && count % 3 === 0 ? 0xd23a2c : 0x17191d;
        addCylinder(b, cx, cz, y0, y0 + 0.34, 0.58, 9, 0x17191d, top);
      }
      count++;
    }
  }

  private buildBanners(bb: BannerBuilder): void {
    // Start/finish gantry main banner (viewer approaches along +tangent).
    poseAtInto(0, SPOSE);
    bb.add(
      SPOSE.x + SPOSE.tangentX * -0.62,
      5.52,
      SPOSE.z + SPOSE.tangentZ * -0.62,
      SPOSE.tangentX,
      SPOSE.tangentZ,
      15.8,
      1.95,
      0, 0.5, 1, 1,
    );
    bb.add(
      SPOSE.x + SPOSE.tangentX * -0.62,
      6.86,
      SPOSE.z + SPOSE.tangentZ * -0.62,
      SPOSE.tangentX,
      SPOSE.tangentZ,
      2.6,
      1.0,
      0, 0, 0.25, 0.5,
    );
    // Sector arches.
    for (let k = 0; k < CIRCUIT_SECTOR_GATE_S.length; k++) {
      poseAtInto(CIRCUIT_SECTOR_GATE_S[k], SPOSE);
      const u0 = 0.25 + k * 0.25;
      bb.add(
        SPOSE.x + SPOSE.tangentX * -0.34,
        4.42,
        SPOSE.z + SPOSE.tangentZ * -0.34,
        SPOSE.tangentX,
        SPOSE.tangentZ,
        7.0,
        1.85,
        u0, 0, u0 + 0.25, 0.5,
      );
    }
    // Grandstand roof fascia (viewer on track looks toward the stand = +right).
    poseAtInto(190, SPOSE);
    const rx = SPOSE.rightX;
    const rz = SPOSE.rightZ;
    bb.add(
      SPOSE.x + rx * 18.0,
      10.0,
      SPOSE.z + rz * 18.0,
      rx,
      rz,
      13.5,
      2.4,
      0.75, 0, 1, 0.5,
    );
  }

  // ------------------------------------------------------------ colliders

  private buildWallColliders(): void {
    let idBase = 0;
    for (const sign of [-1, 1]) {
      const prefix = sign < 0 ? 'l' : 'r';
      const lat = sign * WALL_LAT;
      let n = 0;
      for (let i = 0; i < N; i += 2) {
        // Odd sample counts end on the last sample: close directly to s=0 so
        // the chain wraps without a gap (even counts wrap i+2 -> 0).
        const j = i + 2 >= N ? 0 : i + 2;
        const ax = SX[i] + SRX[i] * lat;
        const az = SZ[i] + SRZ[i] * lat;
        const bx = SX[j] + SRX[j] * lat;
        const bz = SZ[j] + SRZ[j] * lat;
        const c: Collider = {
          x: (ax + bx) * 0.5,
          y: WALL_BASE_Y,
          z: (az + bz) * 0.5,
          radius: WALL_RADIUS,
          height: CIRCUIT_BARRIER_HEIGHT,
          kind: 'building',
          tag: 'wall',
          shape: 'capsule',
          ax,
          az,
          bx,
          bz,
          yMin: WALL_BASE_Y,
          yMax: WALL_TOP_Y,
          id: `circuit-wall-${prefix}-${String(idBase + n).padStart(3, '0')}`,
        };
        this.colliders.push(c);
        n++;
      }
      idBase += n;
    }
  }

  private buildWallGrid(): WallGrid {
    const cell = 24;
    let minX = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxZ = -Infinity;
    for (const c of this.colliders) {
      const lo = (c.ax as number) < (c.bx as number) ? (c.ax as number) : (c.bx as number);
      const hi = (c.ax as number) > (c.bx as number) ? (c.ax as number) : (c.bx as number);
      const zlo = (c.az as number) < (c.bz as number) ? (c.az as number) : (c.bz as number);
      const zhi = (c.az as number) > (c.bz as number) ? (c.az as number) : (c.bz as number);
      if (lo - 1 < minX) minX = lo - 1;
      if (zlo - 1 < minZ) minZ = zlo - 1;
      if (hi + 1 > maxX) maxX = hi + 1;
      if (zhi + 1 > maxZ) maxZ = zhi + 1;
    }
    const cols = Math.ceil((maxX - minX) / cell) + 1;
    const rows = Math.ceil((maxZ - minZ) / cell) + 1;
    const buckets: number[][] = new Array(cols * rows);
    for (let i = 0; i < this.colliders.length; i++) {
      const c = this.colliders[i];
      const lo = Math.min(c.ax as number, c.bx as number) - WALL_RADIUS;
      const hi = Math.max(c.ax as number, c.bx as number) + WALL_RADIUS;
      const zlo = Math.min(c.az as number, c.bz as number) - WALL_RADIUS;
      const zhi = Math.max(c.az as number, c.bz as number) + WALL_RADIUS;
      const cx0 = Math.max(0, Math.floor((lo - minX) / cell));
      const cx1 = Math.min(cols - 1, Math.floor((hi - minX) / cell));
      const cz0 = Math.max(0, Math.floor((zlo - minZ) / cell));
      const cz1 = Math.min(rows - 1, Math.floor((zhi - minZ) / cell));
      for (let cz = cz0; cz <= cz1; cz++) {
        for (let cx = cx0; cx <= cx1; cx++) {
          const key = cz * cols + cx;
          let bucket = buckets[key];
          if (!bucket) {
            bucket = [];
            buckets[key] = bucket;
          }
          bucket.push(i);
        }
      }
    }
    return { minX, minZ, cell, cols, rows, buckets };
  }

  // ---------------------------------------------------------------- state

  getState(): CircuitState {
    return {
      active: this.active,
      length: CIRCUIT_LENGTH,
      sampleCount: N,
      trackWidth: CIRCUIT_TRACK_WIDTH,
      runoffWidth: CIRCUIT_RUNOFF_WIDTH,
      corridorHalfWidth: HALF,
      wallOffset: WALL_LAT,
      wallHeight: CIRCUIT_BARRIER_HEIGHT,
      wallColliders: this.colliders.length,
      sectors: CIRCUIT_SECTOR_COUNT,
      gridSlots: CIRCUIT_GRID_SLOTS.length,
      cornerSamples: this.cornerCount,
      bounds: { ...BOUNDS },
      lamps: { red: this.lampRed, green: this.lampGreen },
      objects: this.meshCount,
      triangles: this.triEstimate,
    };
  }

  /** Map outline world points (QA helper; copy). */
  getOutlinePoints(): number[] {
    return MAP_OUTLINE.slice();
  }

  /** Map gate world points (QA helper; copy). */
  getGatePoints(): number[] {
    return MAP_GATES.slice();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.group.parent?.remove(this.group);
    for (const g of this.ownedGeometries) g.dispose();
    for (const m of this.ownedMaterials) m.dispose();
    for (const t of this.ownedTextures) t.dispose();
    this.lampMats.length = 0;
    this.ownedGeometries.length = 0;
    this.ownedMaterials.length = 0;
    this.ownedTextures.length = 0;
  }
}
