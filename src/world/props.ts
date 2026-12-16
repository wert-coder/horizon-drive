import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type {
  Collider,
  ColliderKind,
  ColliderWorld,
  RoadQuery,
  RoadSpline,
  WorldSampler,
} from '../core/types';

/**
 * World dressing: instanced trees, rocks, roadside delineator posts,
 * a procedural town cluster (buildings + streetlights) and a spatial hash
 * for vehicle/world collisions.
 *
 * Everything is deterministic (mulberry32 seeds) and built once at startup.
 * `queryNear` is allocation-free apart from pushing existing collider refs.
 */

const CELL_SIZE = 24;
const CELL_OFFSET = 512;
const CELL_STRIDE = 2048;

const WORLD_MARGIN = 55;

const TREE_TARGET = 3000;
const TREE_MAX_ATTEMPTS = 24000;
const TREE_ROAD_CLEARANCE = 8;
const TREE_MAX_SLOPE_NORMAL_Y = 0.78;

const ROCK_TARGET = 380;
const ROCK_MAX_ATTEMPTS = 3200;
const ROCK_ROAD_CLEARANCE = 5;
const ROCK_MAX_SLOPE_NORMAL_Y = 0.62;

const POST_SPACING = 35;
const POST_LATERAL_OFFSET = 1.2;

const TOWN_MIN_BUILDINGS = 24;
const TOWN_MAX_BUILDINGS = 36;
const TOWN_CLEARANCE = 16;
const TOWN_LIGHT_SPACING = 42;
const TOWN_LIGHT_LATERAL = 3.4;

const SEED_TREES = 0x51ed2701;
const SEED_ROCKS = 0x9e3779b9;
const SEED_POSTS = 0x3c6ef372;
const SEED_TOWN = 0x7f4a7c15;
const SEED_LIGHTS = 0x2545f491;
const SEED_FACADE = 0x6a09e667;

const BAY_WIDTH = 3.2;
const FLOOR_HEIGHT = 3.0;
const FACADE_TILE_WIDTH = BAY_WIDTH * 2;
const FACADE_TILE_HEIGHT = FLOOR_HEIGHT * 2;

// ---------------------------------------------------------------------------
// Deterministic RNG
// ---------------------------------------------------------------------------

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

function rand(rng: () => number, min: number, max: number): number {
  return min + rng() * (max - min);
}

function cellKey(ix: number, iz: number): number {
  return (ix + CELL_OFFSET) * CELL_STRIDE + (iz + CELL_OFFSET);
}

// ---------------------------------------------------------------------------
// Geometry helpers
// ---------------------------------------------------------------------------

function mergeColored(parts: Array<[THREE.BufferGeometry, number]>): THREE.BufferGeometry {
  const geos: THREE.BufferGeometry[] = [];
  for (const [src, hex] of parts) {
    const g = src.index ? src.toNonIndexed() : src;
    if (g !== src) src.dispose();
    const color = new THREE.Color(hex);
    const count = g.attributes.position.count;
    const colors = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      colors[i * 3] = color.r;
      colors[i * 3 + 1] = color.g;
      colors[i * 3 + 2] = color.b;
    }
    g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geos.push(g);
  }
  const merged = mergeGeometries(geos, false);
  for (const g of geos) g.dispose();
  if (!merged) throw new Error('PropSystem: geometry merge failed');
  merged.computeBoundingSphere();
  return merged;
}

/** Pine: trunk cylinder + stacked cones. `tall` = 4 tiers, otherwise 3. */
function createPineGeometry(tall: boolean): THREE.BufferGeometry {
  const parts: Array<[THREE.BufferGeometry, number]> = [];

  const trunk = new THREE.CylinderGeometry(0.19, 0.34, tall ? 3.0 : 2.2, 7, 1);
  trunk.translate(0, tall ? 1.5 : 1.1, 0);
  parts.push([trunk, 0x5a3f2c]);

  const tiers: Array<[number, number, number, number]> = tall
    ? [
        [2.35, 2.9, 2.2, 0x21402a],
        [1.95, 2.7, 4.1, 0x274a30],
        [1.5, 2.4, 5.9, 0x2d5436],
        [1.0, 2.0, 7.5, 0x345e3c],
      ]
    : [
        [2.25, 2.5, 1.7, 0x23442b],
        [1.7, 2.2, 3.15, 0x2a4e33],
        [1.08, 1.8, 4.55, 0x325c3a],
      ];

  for (const [radius, height, baseY, hex] of tiers) {
    const cone = new THREE.ConeGeometry(radius, height, 9, 1);
    cone.translate(0, baseY + height / 2, 0);
    parts.push([cone, hex]);
  }

  return mergeColored(parts);
}

/** Broadleaf: trunk cylinder + overlapping icosahedron blobs. */
function createBroadleafGeometry(): THREE.BufferGeometry {
  const parts: Array<[THREE.BufferGeometry, number]> = [];

  const trunk = new THREE.CylinderGeometry(0.24, 0.42, 3.4, 7, 1);
  trunk.translate(0, 1.7, 0);
  parts.push([trunk, 0x60422e]);

  const blobs: Array<[number, number, number, number, number, number, number]> = [
    // sx, sy, sz, ox, oy, oz, color
    [2.3, 2.0, 2.3, 0, 3.9, 0, 0x3c6b33],
    [1.75, 1.55, 1.75, 1.2, 3.3, 0.4, 0x48793a],
    [1.65, 1.45, 1.65, -1.05, 3.55, -0.5, 0x35612e],
    [1.85, 1.55, 1.85, 0.15, 5.1, 0.25, 0x4d7f3c],
    [1.4, 1.25, 1.4, -0.35, 4.0, 1.15, 0x437337],
  ];
  for (const [sx, sy, sz, ox, oy, oz, hex] of blobs) {
    const blob = new THREE.IcosahedronGeometry(1, 1);
    blob.scale(sx, sy, sz);
    blob.translate(ox, oy, oz);
    parts.push([blob, hex]);
  }

  return mergeColored(parts);
}

/** Distorted low-poly rocks. kind 0 = icosahedron(1), 1 = dodecahedron, 2 = flat icosahedron. */
function createRockGeometry(kind: number): THREE.BufferGeometry {
  let geo: THREE.BufferGeometry;
  if (kind === 0) geo = new THREE.IcosahedronGeometry(1, 1);
  else if (kind === 1) geo = new THREE.DodecahedronGeometry(1, 0);
  else geo = new THREE.IcosahedronGeometry(1, 0);

  if (geo.index) {
    const nonIndexed = geo.toNonIndexed();
    geo.dispose();
    geo = nonIndexed;
  }

  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const phase = kind * 2.17 + 0.7;
  const squashY = kind === 2 ? 0.72 : 1.0;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const n =
      Math.sin(x * 3.7 + phase) * 0.5 +
      Math.sin(y * 5.1 + z * 2.3 + phase * 1.7) * 0.3 +
      Math.sin(z * 4.3 - x * 2.1 + phase) * 0.2;
    const k = 1 + n * 0.26;
    pos.setXYZ(i, x * k, y * k * squashY, z * k);
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
}

// ---------------------------------------------------------------------------
// Procedural facade textures
// ---------------------------------------------------------------------------

interface FacadePalette {
  wall: string;
  wallShade: string;
  trim: string;
}

const FACADE_PALETTES: FacadePalette[] = [
  { wall: '#b89a7a', wallShade: '#9c8263', trim: '#3a2f26' }, // warm stone
  { wall: '#a66c54', wallShade: '#8a5843', trim: '#33241d' }, // terracotta
  { wall: '#8d99a6', wallShade: '#76828f', trim: '#262d36' }, // cool slate
  { wall: '#c8b48e', wallShade: '#af9c76', trim: '#3d3423' }, // sand
  { wall: '#7f8f84', wallShade: '#6b7a70', trim: '#232b26' }, // sage
];

/**
 * 128x128 tile holding a 2x2 grid of windows (one bay wide, two floors tall
 * per repeat). `emissive` renders only the lit windows on black.
 */
function makeFacadeTexture(palette: FacadePalette, variant: number, emissive: boolean): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('PropSystem: 2D canvas context unavailable');
  const rng = mulberry32(SEED_FACADE + variant * 977);

  ctx.fillStyle = emissive ? '#000000' : palette.wall;
  ctx.fillRect(0, 0, size, size);

  if (!emissive) {
    // Floor bands + subtle panel seams.
    ctx.fillStyle = palette.wallShade;
    for (let row = 0; row < 2; row++) ctx.fillRect(0, row * 64, size, 4);
    ctx.fillStyle = 'rgba(0,0,0,0.08)';
    for (let col = 0; col < 2; col++) ctx.fillRect(col * 64, 0, 2, size);
    ctx.fillStyle = 'rgba(255,255,255,0.05)';
    for (let col = 0; col < 2; col++) ctx.fillRect(col * 64 + 2, 0, 1, size);
  }

  for (let row = 0; row < 2; row++) {
    for (let col = 0; col < 2; col++) {
      const x = col * 64 + 14;
      const y = row * 64 + 17;
      const w = 36;
      const h = 38;
      const off = rng() < 0.14;

      if (emissive) {
        if (off) continue;
        const grad = ctx.createLinearGradient(0, y, 0, y + h);
        grad.addColorStop(0, '#ffe4ae');
        grad.addColorStop(1, '#ff9a48');
        ctx.fillStyle = grad;
        ctx.fillRect(x, y, w, h);
        ctx.fillStyle = '#160f08';
        ctx.fillRect(x + w / 2 - 1, y, 2, h);
        ctx.fillRect(x, y + h * 0.45, w, 2);
      } else {
        ctx.fillStyle = palette.trim;
        ctx.fillRect(x - 4, y - 4, w + 8, h + 8);
        if (off) {
          ctx.fillStyle = '#27313d';
          ctx.fillRect(x, y, w, h);
        } else {
          const grad = ctx.createLinearGradient(0, y, 0, y + h);
          grad.addColorStop(0, '#ffe0a0');
          grad.addColorStop(1, '#f39a4a');
          ctx.fillStyle = grad;
          ctx.fillRect(x, y, w, h);
        }
        ctx.fillStyle = 'rgba(12,9,6,0.85)';
        ctx.fillRect(x + w / 2 - 1, y, 2, h);
        ctx.fillRect(x, y + h * 0.45, w, 2);
        // Sill.
        ctx.fillStyle = palette.wallShade;
        ctx.fillRect(x - 5, y + h + 4, w + 10, 3);
      }
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Box geometry whose side UVs repeat facade tiles at a fixed world scale.
 * Indices are regrouped into [4 walls] + [roof/bottom] so a building costs
 * two draw calls instead of six.
 */
function createBuildingGeometry(w: number, h: number, d: number): THREE.BufferGeometry {
  const geo = new THREE.BoxGeometry(w, h, d);
  const uv = geo.getAttribute('uv') as THREE.BufferAttribute;
  // BoxGeometry groups: 4 vertices per face, order px, nx, py, ny, pz, nz.
  // Integer repeats keep window bays from being sliced at the corners.
  const vRepeat = Math.max(1, Math.round(h / FACADE_TILE_HEIGHT));
  for (let i = 0; i < uv.count; i++) {
    const face = Math.floor(i / 4);
    const span = face === 0 || face === 1 ? d : w;
    const uRepeat = Math.max(1, Math.round(span / FACADE_TILE_WIDTH));
    uv.setXY(i, uv.getX(i) * uRepeat, uv.getY(i) * vRepeat);
  }
  uv.needsUpdate = true;

  const src = geo.index;
  if (src) {
    const sides: number[] = [];
    const caps: number[] = [];
    for (const g of geo.groups) {
      const target = g.materialIndex === 2 || g.materialIndex === 3 ? caps : sides;
      for (let i = g.start; i < g.start + g.count; i++) target.push(src.getX(i));
    }
    const combined = new Uint16Array(sides.length + caps.length);
    combined.set(sides, 0);
    combined.set(caps, sides.length);
    geo.setIndex(new THREE.BufferAttribute(combined, 1));
    geo.clearGroups();
    geo.addGroup(0, sides.length, 0);
    geo.addGroup(sides.length, caps.length, 1);
  }
  return geo;
}

// ---------------------------------------------------------------------------
// Collider records
// ---------------------------------------------------------------------------

interface ColliderRec extends Collider {
  queryStamp: number;
}

interface PropStats {
  trees: number;
  rocks: number;
  posts: number;
  buildings: number;
  streetlights: number;
  colliders: number;
}

interface InstancedVariant {
  mesh: THREE.InstancedMesh;
  capacity: number;
  filled: number;
}

// ---------------------------------------------------------------------------
// PropSystem
// ---------------------------------------------------------------------------

export class PropSystem implements ColliderWorld {
  readonly group = new THREE.Group();
  readonly stats: PropStats = {
    trees: 0,
    rocks: 0,
    posts: 0,
    buildings: 0,
    streetlights: 0,
    colliders: 0,
  };

  private readonly world: WorldSampler;
  private readonly roads: RoadQuery;
  private readonly cells = new Map<number, ColliderRec[]>();
  private queryStamp = 0;

  private readonly townSpline: RoadSpline | null;
  private readonly roadQueryRadius: number;
  private readonly buildingSpots: Array<{ x: number; z: number; r: number }> = [];

  // Scratch objects (construction + query path only; no per-frame work here).
  private readonly normalScratch = new THREE.Vector3();
  private readonly pointScratch = new THREE.Vector3();
  private readonly tangentScratch = new THREE.Vector3();
  private readonly matrixScratch = new THREE.Matrix4();
  private readonly quatScratch = new THREE.Quaternion();
  private readonly tiltQuat = new THREE.Quaternion();
  private readonly posScratch = new THREE.Vector3();
  private readonly scaleScratch = new THREE.Vector3();
  private readonly colorScratch = new THREE.Color();
  private readonly upAxis = new THREE.Vector3(0, 1, 0);

  constructor(scene: THREE.Scene, world: WorldSampler, roads: RoadQuery) {
    this.world = world;
    this.roads = roads;
    scene.add(this.group);

    let maxHalf = 0;
    for (const s of roads.splines) maxHalf = Math.max(maxHalf, s.width * 0.5);
    this.townSpline = this.pickTownSpline();
    this.roadQueryRadius = roads.splines.length > 0 ? maxHalf + TOWN_CLEARANCE + 6 : 0;

    // Town first so trees/rocks can keep clear of building footprints.
    this.buildTown();
    this.buildTrees();
    this.buildRocks();
    this.buildRoadsidePosts();
  }

  // -------------------------------------------------------------------------
  // Collision queries
  // -------------------------------------------------------------------------

  queryNear(x: number, z: number, radius: number, out: Collider[]): Collider[] {
    out.length = 0;
    const stamp = ++this.queryStamp;
    const minIx = Math.floor((x - radius) / CELL_SIZE);
    const maxIx = Math.floor((x + radius) / CELL_SIZE);
    const minIz = Math.floor((z - radius) / CELL_SIZE);
    const maxIz = Math.floor((z + radius) / CELL_SIZE);

    for (let ix = minIx; ix <= maxIx; ix++) {
      for (let iz = minIz; iz <= maxIz; iz++) {
        const bucket = this.cells.get(cellKey(ix, iz));
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) {
          const c = bucket[i];
          if (c.queryStamp === stamp) continue;
          c.queryStamp = stamp;
          const dx = c.x - x;
          const dz = c.z - z;
          const rr = c.radius + radius;
          if (dx * dx + dz * dz <= rr * rr) out.push(c);
        }
      }
    }
    return out;
  }

  private addCollider(
    x: number,
    y: number,
    z: number,
    radius: number,
    height: number,
    kind: ColliderKind,
  ): void {
    const rec: ColliderRec = { x, y, z, radius, height, kind, queryStamp: 0 };
    const minIx = Math.floor((x - radius) / CELL_SIZE);
    const maxIx = Math.floor((x + radius) / CELL_SIZE);
    const minIz = Math.floor((z - radius) / CELL_SIZE);
    const maxIz = Math.floor((z + radius) / CELL_SIZE);
    for (let ix = minIx; ix <= maxIx; ix++) {
      for (let iz = minIz; iz <= maxIz; iz++) {
        const key = cellKey(ix, iz);
        let bucket = this.cells.get(key);
        if (!bucket) {
          bucket = [];
          this.cells.set(key, bucket);
        }
        bucket.push(rec);
      }
    }
    this.stats.colliders++;
  }

  // -------------------------------------------------------------------------
  // Road helpers
  // -------------------------------------------------------------------------

  private pickTownSpline(): RoadSpline | null {
    const splines = this.roads.splines;
    if (!splines || splines.length === 0) return null;
    for (const s of splines) {
      if (s.id.toLowerCase().includes('town')) return s;
    }
    let best: RoadSpline | null = null;
    let bestD = Infinity;
    for (const s of splines) {
      for (const sample of s.samples) {
        const d = sample.point.x * sample.point.x + sample.point.z * sample.point.z;
        if (d < bestD) {
          bestD = d;
          best = s;
        }
      }
    }
    return best;
  }

  private overlapsBuilding(x: number, z: number, margin: number): boolean {
    for (const b of this.buildingSpots) {
      const dx = b.x - x;
      const dz = b.z - z;
      const rr = b.r + margin;
      if (dx * dx + dz * dz < rr * rr) return true;
    }
    return false;
  }

  private isClearOfRoads(x: number, z: number, clearance: number): boolean {
    if (this.roadQueryRadius <= 0) return true;
    const hit = this.roads.closest(x, z, this.roadQueryRadius);
    if (!hit) return true;
    const halfW = hit.spline.width * 0.5;
    if (hit.distance < halfW + clearance) return false;
    if (hit.spline === this.townSpline && hit.distance < halfW + TOWN_CLEARANCE) return false;
    return true;
  }

  /** Interpolate a spline at arc length `distance`; tangent is normalized in XZ. */
  private sampleSpline(
    spline: RoadSpline,
    distance: number,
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
    } else {
      let lo = 0;
      let hi = n - 1;
      while (lo + 1 < hi) {
        const mid = (lo + hi) >> 1;
        if (samples[mid].distance <= distance) lo = mid;
        else hi = mid;
      }
      const a = samples[lo];
      const b = samples[hi];
      const span = b.distance - a.distance;
      const f = span > 1e-5 ? THREE.MathUtils.clamp((distance - a.distance) / span, 0, 1) : 0;
      outPoint.lerpVectors(a.point, b.point, f);
      outTangent.lerpVectors(a.tangent, b.tangent, f);
    }
    const len = Math.hypot(outTangent.x, outTangent.z);
    if (len > 1e-5) {
      outTangent.x /= len;
      outTangent.y = 0;
      outTangent.z /= len;
    } else {
      outTangent.set(0, 0, 1);
    }
  }

  // -------------------------------------------------------------------------
  // Trees
  // -------------------------------------------------------------------------

  private buildTrees(): void {
    const rng = mulberry32(SEED_TREES);
    const material = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.93,
      metalness: 0,
      flatShading: true,
    });

    const specs: Array<{ geo: THREE.BufferGeometry; capacity: number }> = [
      { geo: createPineGeometry(true), capacity: 1450 },
      { geo: createPineGeometry(false), capacity: 950 },
      { geo: createBroadleafGeometry(), capacity: 1150 },
    ];
    const variants: InstancedVariant[] = specs.map((s) => {
      const mesh = new THREE.InstancedMesh(s.geo, material, s.capacity);
      mesh.count = 0;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.name = 'trees';
      this.group.add(mesh);
      return { mesh, capacity: s.capacity, filled: 0 };
    });

    // Coarse elevation sweep to know the terrain's height range.
    const half = this.world.size * 0.5 - WORLD_MARGIN;
    let minH = Infinity;
    let maxH = -Infinity;
    const sweep = 24;
    for (let i = 0; i < sweep; i++) {
      const sx = -half + ((i + 0.5) / sweep) * half * 2;
      for (let j = 0; j < sweep; j++) {
        const sz = -half + ((j + 0.5) / sweep) * half * 2;
        const h = this.world.heightAt(sx, sz);
        if (h < minH) minH = h;
        if (h > maxH) maxH = h;
      }
    }
    const span = Math.max(1, maxH - minH);

    let placed = 0;
    for (let attempt = 0; attempt < TREE_MAX_ATTEMPTS && placed < TREE_TARGET; attempt++) {
      const x = rand(rng, -half, half);
      const z = rand(rng, -half, half);
      const y = this.world.heightAt(x, z);

      // Denser at mid elevations, sparse above y > 70.
      const elevT = (y - minH) / span;
      let density = 1 - Math.abs(elevT - 0.42) * 0.7;
      if (y > 70) density *= 0.12;
      else if (y > 45) density *= 0.12 + 0.88 * (1 - (y - 45) / 25);
      if (density < 0.05) density = 0.05;
      if (rng() > density) continue;

      if (this.world.normalAt(x, z, this.normalScratch).y < TREE_MAX_SLOPE_NORMAL_Y) continue;
      if (!this.isClearOfRoads(x, z, TREE_ROAD_CLEARANCE)) continue;
      if (this.overlapsBuilding(x, z, 2)) continue;

      const roll = rng();
      const desired = roll < 0.42 ? 0 : roll < 0.68 ? 1 : 2;
      let idx = -1;
      for (let k = 0; k < variants.length; k++) {
        const j = (desired + k) % variants.length;
        if (variants[j].filled < variants[j].capacity) {
          idx = j;
          break;
        }
      }
      if (idx < 0) break;

      const v = variants[idx];
      const scale = rand(rng, 0.75, 1.35);
      const yaw = rng() * Math.PI * 2;
      const squash = rand(rng, 0.86, 1.18);
      this.quatScratch.setFromAxisAngle(this.upAxis, yaw);
      this.posScratch.set(x, y - 0.15 * scale, z);
      this.scaleScratch.set(scale * squash, scale, scale * squash);
      this.matrixScratch.compose(this.posScratch, this.quatScratch, this.scaleScratch);
      v.mesh.setMatrixAt(v.filled, this.matrixScratch);

      // Subtle green/gold tint around white; multiplies vertex colors.
      this.colorScratch.setHSL(rand(rng, 0.2, 0.33), 0.22, rand(rng, 0.78, 1.0));
      v.mesh.setColorAt(v.filled, this.colorScratch);
      v.filled++;
      placed++;

      this.addCollider(x, y, z, rand(rng, 0.7, 1.2), 9.6 * scale, 'tree');
    }

    for (const v of variants) {
      v.mesh.count = v.filled;
      v.mesh.instanceMatrix.needsUpdate = true;
      if (v.mesh.instanceColor) v.mesh.instanceColor.needsUpdate = true;
      v.mesh.computeBoundingSphere();
    }
    this.stats.trees = placed;
  }

  // -------------------------------------------------------------------------
  // Rocks
  // -------------------------------------------------------------------------

  private buildRocks(): void {
    const rng = mulberry32(SEED_ROCKS);
    const material = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.96,
      metalness: 0.02,
      flatShading: true,
    });

    const specs: Array<{ geo: THREE.BufferGeometry; capacity: number }> = [
      { geo: createRockGeometry(0), capacity: 180 },
      { geo: createRockGeometry(1), capacity: 150 },
      { geo: createRockGeometry(2), capacity: 150 },
    ];
    const variants: InstancedVariant[] = specs.map((s) => {
      const mesh = new THREE.InstancedMesh(s.geo, material, s.capacity);
      mesh.count = 0;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.name = 'rocks';
      this.group.add(mesh);
      return { mesh, capacity: s.capacity, filled: 0 };
    });

    const half = this.world.size * 0.5 - WORLD_MARGIN;
    let placed = 0;
    for (let attempt = 0; attempt < ROCK_MAX_ATTEMPTS && placed < ROCK_TARGET; attempt++) {
      const x = rand(rng, -half, half);
      const z = rand(rng, -half, half);
      const y = this.world.heightAt(x, z);
      const ny = this.world.normalAt(x, z, this.normalScratch).y;
      if (ny < ROCK_MAX_SLOPE_NORMAL_Y) continue;
      if (!this.isClearOfRoads(x, z, ROCK_ROAD_CLEARANCE)) continue;
      if (this.overlapsBuilding(x, z, 0.5)) continue;

      // Prefer rocky/steeper ground for larger boulders.
      const boulder = rng() < 0.12 && ny < 0.94;
      const sBase = boulder ? rand(rng, 1.6, 3.0) : rand(rng, 0.35, 1.25);
      const desired = Math.floor(rng() * variants.length);
      let idx = -1;
      for (let k = 0; k < variants.length; k++) {
        const j = (desired + k) % variants.length;
        if (variants[j].filled < variants[j].capacity) {
          idx = j;
          break;
        }
      }
      if (idx < 0) break;

      const v = variants[idx];
      const yaw = rng() * Math.PI * 2;
      const tilt = rand(rng, -0.25, 0.25);
      this.quatScratch.setFromAxisAngle(this.upAxis, yaw);
      this.posScratch.set(1, 0, 0);
      this.tiltQuat.setFromAxisAngle(this.posScratch, tilt);
      this.quatScratch.premultiply(this.tiltQuat);

      const sx = sBase * rand(rng, 0.8, 1.35);
      const sy = sBase * rand(rng, 0.6, 1.15);
      const sz = sBase * rand(rng, 0.8, 1.35);
      this.posScratch.set(x, y - sy * 0.28, z);
      this.scaleScratch.set(sx, sy, sz);
      this.matrixScratch.compose(this.posScratch, this.quatScratch, this.scaleScratch);
      v.mesh.setMatrixAt(v.filled, this.matrixScratch);

      const tone = rand(rng, 0.32, 0.62);
      const warm = rand(rng, 0.92, 1.08);
      this.colorScratch.setRGB(tone * warm, tone, tone / warm);
      v.mesh.setColorAt(v.filled, this.colorScratch);
      v.filled++;
      placed++;

      const radius = Math.max(sx, sz) * 0.85;
      this.addCollider(x, y, z, radius, sy * 1.5, 'rock');
    }

    for (const v of variants) {
      v.mesh.count = v.filled;
      v.mesh.instanceMatrix.needsUpdate = true;
      if (v.mesh.instanceColor) v.mesh.instanceColor.needsUpdate = true;
      v.mesh.computeBoundingSphere();
    }
    this.stats.rocks = placed;
  }

  // -------------------------------------------------------------------------
  // Roadside delineator posts
  // -------------------------------------------------------------------------

  private buildRoadsidePosts(): void {
    const splines = this.roads.splines;
    if (!splines || splines.length === 0) return;

    const rng = mulberry32(SEED_POSTS);
    let capacity = 0;
    for (const s of splines) capacity += Math.floor(s.length / POST_SPACING) * 2 + 2;
    if (capacity <= 0) return;

    const postGeo = new THREE.BoxGeometry(0.14, 1.15, 0.14);
    postGeo.translate(0, 0.575, 0);
    const postMat = new THREE.MeshStandardMaterial({ color: 0xf1efe4, roughness: 0.7, metalness: 0 });
    const posts = new THREE.InstancedMesh(postGeo, postMat, capacity);
    posts.count = 0;
    posts.castShadow = false;
    posts.receiveShadow = true;
    posts.name = 'delineators';
    this.group.add(posts);

    const reflGeo = new THREE.BoxGeometry(0.19, 0.2, 0.06);
    const reflMat = new THREE.MeshStandardMaterial({
      color: 0xffc27a,
      emissive: 0xff7d22,
      emissiveIntensity: 2.4,
      roughness: 0.3,
      metalness: 0,
    });
    const reflectors = new THREE.InstancedMesh(reflGeo, reflMat, capacity);
    reflectors.count = 0;
    reflectors.castShadow = false;
    reflectors.receiveShadow = false;
    reflectors.name = 'delineatorReflectors';
    this.group.add(reflectors);

    let filled = 0;
    for (const spline of splines) {
      if (!spline.samples || spline.samples.length === 0 || spline.length <= 0) continue;
      const count = Math.floor(spline.length / POST_SPACING);
      const lateral = spline.width * 0.5 + POST_LATERAL_OFFSET;
      for (let i = 0; i < count; i++) {
        const d = (i + 0.5) * POST_SPACING;
        if (d > spline.length) break;
        this.sampleSpline(spline, d, this.pointScratch, this.tangentScratch);
        const tx = this.tangentScratch.x;
        const tz = this.tangentScratch.z;
        // Left normal in XZ.
        const nx = -tz;
        const nz = tx;
        const yaw = Math.atan2(tx, tz);

        for (let s = -1; s <= 1; s += 2) {
          if (filled >= capacity) break;
          const x = this.pointScratch.x + nx * s * lateral + rand(rng, -0.15, 0.15);
          const z = this.pointScratch.z + nz * s * lateral + rand(rng, -0.15, 0.15);
          const y = this.world.heightAt(x, z);

          this.quatScratch.setFromAxisAngle(this.upAxis, yaw);
          this.posScratch.set(x, y, z);
          this.scaleScratch.set(1, 1, 1);
          this.matrixScratch.compose(this.posScratch, this.quatScratch, this.scaleScratch);
          posts.setMatrixAt(filled, this.matrixScratch);

          // Reflector sits near the top on the road-facing side, +Z aimed at the road.
          const faceX = -nx * s;
          const faceZ = -nz * s;
          const rYaw = Math.atan2(faceX, faceZ);
          this.quatScratch.setFromAxisAngle(this.upAxis, rYaw);
          this.posScratch.set(x + faceX * 0.09, y + 0.95, z + faceZ * 0.09);
          this.matrixScratch.compose(this.posScratch, this.quatScratch, this.scaleScratch);
          reflectors.setMatrixAt(filled, this.matrixScratch);

          this.addCollider(x, y, z, 0.3, 1.15, 'pole');
          filled++;
        }
      }
    }

    posts.count = filled;
    reflectors.count = filled;
    posts.instanceMatrix.needsUpdate = true;
    reflectors.instanceMatrix.needsUpdate = true;
    posts.computeBoundingSphere();
    reflectors.computeBoundingSphere();
    this.stats.posts = filled;
  }

  // -------------------------------------------------------------------------
  // Town: buildings + streetlights
  // -------------------------------------------------------------------------

  private buildTown(): void {
    const spline = this.townSpline;
    if (!spline || spline.samples.length < 4 || spline.length <= 0) return;

    this.buildBuildings(spline);
    this.buildStreetlights(spline);
  }

  private buildBuildings(spline: RoadSpline): void {
    const rng = mulberry32(SEED_TOWN);
    const half = this.world.size * 0.5 - 30;
    const halfW = spline.width * 0.5;

    const facadeMats: THREE.MeshStandardMaterial[] = FACADE_PALETTES.map((pal, i) => {
      const map = makeFacadeTexture(pal, i, false);
      const emissiveMap = makeFacadeTexture(pal, i, true);
      return new THREE.MeshStandardMaterial({
        map,
        emissiveMap,
        emissive: 0xffffff,
        emissiveIntensity: 0.8,
        roughness: 0.86,
        metalness: 0.02,
      });
    });
    const roofMats: THREE.MeshStandardMaterial[] = [
      new THREE.MeshStandardMaterial({ color: 0x33363d, roughness: 0.9, metalness: 0.05 }),
      new THREE.MeshStandardMaterial({ color: 0x4a3f36, roughness: 0.92, metalness: 0.02 }),
    ];
    const roofMatA = roofMats[0];
    const roofMatB = roofMats[1];

    const count = THREE.MathUtils.clamp(
      Math.round(spline.length / 30),
      TOWN_MIN_BUILDINGS,
      TOWN_MAX_BUILDINGS,
    );

    const placed = this.buildingSpots;

    // Two candidate slots per target building so slopes/overlaps can be skipped
    // without falling short of the target count.
    const maxAttempts = count * 2;
    for (let i = 0; i < maxAttempts && placed.length < count; i++) {
      const d = ((i + 0.5) / maxAttempts) * spline.length;
      this.sampleSpline(spline, d, this.pointScratch, this.tangentScratch);
      const tx = this.tangentScratch.x;
      const tz = this.tangentScratch.z;
      const nx = -tz;
      const nz = tx;

      const side = rng() < 0.5 ? -1 : 1;
      const h = rng() < 0.22 ? rand(rng, 15, 26) : rand(rng, 6, 15);

      // Road-facing facade sits width/2 + 7..14 m from the centerline, so the
      // building centre is pushed back by half its depth. This keeps the
      // verge clear for delineator posts and streetlights.
      const setback = rand(rng, 7, 14);
      const w = rand(rng, 8, 18); // along the road
      const depth = rand(rng, 8, 18); // toward the road
      const centerOffset = halfW + setback + depth * 0.5;
      const along = rand(rng, -2, 2);
      const across = side * rand(rng, -0.3, 0.3);
      const x = this.pointScratch.x + tx * along + nx * (side * centerOffset + across);
      const z = this.pointScratch.z + tz * along + nz * (side * centerOffset + across);
      if (Math.abs(x) > half || Math.abs(z) > half) continue;

      const ny = this.world.normalAt(x, z, this.normalScratch).y;
      if (ny < 0.78) continue;

      const radius = 0.8 * 0.5 * Math.hypot(w, depth);
      let blocked = false;
      for (const other of placed) {
        const dx = other.x - x;
        const dz = other.z - z;
        const minDist = (other.r + radius) * 0.9;
        if (dx * dx + dz * dz < minDist * minDist) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;

      // Yaw so local +Z faces the road (i.e. points from building to centerline).
      const faceX = -nx * side;
      const faceZ = -nz * side;
      const yaw = Math.atan2(faceX, faceZ) + rand(rng, -0.06, 0.06);
      const cos = Math.cos(yaw);
      const sin = Math.sin(yaw);

      // Ground the building at the lowest footprint corner.
      let minY = Infinity;
      let maxY = -Infinity;
      for (let cx = -1; cx <= 1; cx += 2) {
        for (let cz = -1; cz <= 1; cz += 2) {
          const lx = cx * w * 0.5;
          const lz = cz * depth * 0.5;
          const wx = x + lx * cos + lz * sin;
          const wz = z - lx * sin + lz * cos;
          const hh = this.world.heightAt(wx, wz);
          if (hh < minY) minY = hh;
          if (hh > maxY) maxY = hh;
        }
      }
      if (maxY - minY > 4.0) continue;

      const baseY = minY - 0.45;
      const geo = createBuildingGeometry(w, h + 0.45, depth);
      const mat = facadeMats[Math.floor(rng() * facadeMats.length)];
      const roof = rng() < 0.5 ? roofMatA : roofMatB;
      const mesh = new THREE.Mesh(geo, [mat, roof]);
      mesh.position.set(x, baseY + (h + 0.45) * 0.5, z);
      mesh.rotation.y = yaw;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.name = 'building';
      this.group.add(mesh);

      placed.push({ x, z, r: radius });
      this.addCollider(x, baseY, z, radius, h + 0.45, 'building');
    }

    this.stats.buildings = placed.length;
  }

  private buildStreetlights(spline: RoadSpline): void {
    const rng = mulberry32(SEED_LIGHTS);
    const count = THREE.MathUtils.clamp(Math.floor(spline.length / TOWN_LIGHT_SPACING), 6, 48);
    const poleH = 6.4;

    const poleGeo = new THREE.CylinderGeometry(0.08, 0.14, poleH, 6, 1);
    poleGeo.translate(0, poleH * 0.5, 0);
    const poleMat = new THREE.MeshStandardMaterial({
      color: 0x2c3038,
      roughness: 0.55,
      metalness: 0.45,
    });
    const poles = new THREE.InstancedMesh(poleGeo, poleMat, count);
    poles.count = 0;
    poles.castShadow = true;
    poles.receiveShadow = true;
    poles.name = 'streetlightPoles';
    this.group.add(poles);

    const headGeo = new THREE.SphereGeometry(0.42, 10, 8);
    const headMat = new THREE.MeshStandardMaterial({
      color: 0xfff0cf,
      emissive: 0xffb352,
      emissiveIntensity: 3.0,
      roughness: 0.35,
      metalness: 0,
    });
    const heads = new THREE.InstancedMesh(headGeo, headMat, count);
    heads.count = 0;
    heads.castShadow = false;
    heads.receiveShadow = false;
    heads.name = 'streetlightHeads';
    this.group.add(heads);

    const halfW = spline.width * 0.5;
    let filled = 0;
    for (let i = 0; i < count; i++) {
      const d = ((i + 0.5) / count) * spline.length;
      this.sampleSpline(spline, d, this.pointScratch, this.tangentScratch);
      const tx = this.tangentScratch.x;
      const tz = this.tangentScratch.z;
      const nx = -tz;
      const nz = tx;
      const side = i % 2 === 0 ? 1 : -1;
      const off = halfW + TOWN_LIGHT_LATERAL + rand(rng, -0.2, 0.2);
      const x = this.pointScratch.x + nx * side * off;
      const z = this.pointScratch.z + nz * side * off;
      const y = this.world.heightAt(x, z);

      this.quatScratch.setFromAxisAngle(this.upAxis, Math.atan2(tx, tz));
      this.posScratch.set(x, y, z);
      this.scaleScratch.set(1, 1, 1);
      this.matrixScratch.compose(this.posScratch, this.quatScratch, this.scaleScratch);
      poles.setMatrixAt(filled, this.matrixScratch);

      // Lamp globe hangs slightly toward the road.
      this.quatScratch.identity();
      this.posScratch.set(x - nx * side * 0.42, y + poleH + 0.05, z - nz * side * 0.42);
      this.scaleScratch.set(1, 0.72, 1);
      this.matrixScratch.compose(this.posScratch, this.quatScratch, this.scaleScratch);
      heads.setMatrixAt(filled, this.matrixScratch);

      this.addCollider(x, y, z, 0.3, poleH, 'pole');
      filled++;
    }

    poles.count = filled;
    heads.count = filled;
    poles.instanceMatrix.needsUpdate = true;
    heads.instanceMatrix.needsUpdate = true;
    poles.computeBoundingSphere();
    heads.computeBoundingSphere();
    this.stats.streetlights = filled;
  }
}
