import * as THREE from 'three';
import type { SurfaceType, WorldSampler } from '../core/types';
import type { RoadBlendQuery, RoadHeightSample } from './roads';

/** World is a square `size × size` centered on the origin (meters). */
const WORLD_SIZE = 4000;
/** Main ground mesh resolution (required by ARCHITECTURE: 384² quads). */
const TERRAIN_SEGMENTS = 384;
/** Half extent and radial layer count of the cheap horizon backdrop. */
const FAR_HALF = 5600;
const FAR_LAYERS = 10;

/** Terrain shaping constants (tuned with a top-down slope analysis). */
const NOISE_SEED = 0x5eed1234;
const WARP_AMOUNT = 50;
const WARP_FREQ = 0.00085;
const ROLLING_AMP = 15;
const ROLLING_FREQ = 0.00105;
const HILL_AMP = 26;
const HILL_FREQ = 0.00058;
const HILL_MASK_IN = 220;
const HILL_MASK_OUT = 1400;
const DETAIL_MID_AMP = 3.2;
const DETAIL_MID_FREQ = 0.0042;
const DETAIL_FINE_AMP = 0.7;
const DETAIL_FINE_FREQ = 0.017;
const SHELF_IN = 1140;
const SHELF_FULL = 1250;
const SHELF_FADE = 1400;
const SHELF_OUT = 1490;
const MOUNTAIN_IN = 1420;
const MOUNTAIN_FULL = 2000;
const MOUNTAIN_BASE = 58;
const MOUNTAIN_RIDGE = 84;
const RIM_START = 1780;
const RIM_LIFT = 20;
const MOUNTAIN_FREQ = 0.0018;

/** Surface classification thresholds. */
const SAND_HEIGHT = -9.5;
const DIRT_SLOPE = 0.34; // |grad h| ≈ tan(19°)

/** Normal sampling distance (meters). */
const NORMAL_EPS = 1.5;

/**
 * Close-up detail map: tileable value-noise shade multiplied over the vertex
 * colors. One 512² tile covers 20 m of ground (repeat 200 across 4000 m), so
 * the grain stays visible under the car without obvious tiling at distance.
 */
const DETAIL_SIZE = 512;
const DETAIL_REPEAT = 200;
const DETAIL_MIN = 0.78;
const DETAIL_MAX = 1.0;
const DETAIL_ANISOTROPY = 8;
/** Periodic lattice cells + weight per octave (all divide the 512² image). */
const DETAIL_OCTAVES: ReadonlyArray<readonly [number, number]> = [
  [8, 0.5],
  [16, 0.27],
  [32, 0.15],
  [64, 0.08],
];

// sRGB palette (converted to linear working space by THREE.Color).
const GRASS_DARK = new THREE.Color(0x3f6230);
const GRASS_LIGHT = new THREE.Color(0x7d9550);
const GRASS_LUSH = new THREE.Color(0x3c6a2e);
const GRASS_DRY = new THREE.Color(0x99985e);
const DIRT_COLOR = new THREE.Color(0x8a7550);
const SAND_COLOR = new THREE.Color(0xc7b98d);
const ROCK_DARK = new THREE.Color(0x6e706b);
const ROCK_LIGHT = new THREE.Color(0x98988f);
const SNOW_COLOR = new THREE.Color(0xe4ecf2);

const F2 = 0.5 * (Math.sqrt(3) - 1);
const G2 = (3 - Math.sqrt(3)) / 6;

/** 12 gradient directions for 2D simplex noise. */
const GRAD2: ReadonlyArray<readonly [number, number]> = [
  [1, 1], [-1, 1], [1, -1], [-1, -1],
  [1, 0], [-1, 0], [0, 1], [0, -1],
  [1, 1], [-1, 1], [1, -1], [-1, -1],
];

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/** Hermite smoothstep; works with a > b (descending). */
function smoothstep(a: number, b: number, x: number): number {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
}

/**
 * Deterministic seeded 2D simplex noise + fbm/ridged helpers.
 * Written locally so the world has no dependency on external noise packages.
 */
class SeededSimplex {
  private readonly perm = new Uint8Array(512);

  constructor(seed: number) {
    let state = seed >>> 0;
    const rand = (): number => {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const p = new Uint8Array(256);
    for (let i = 0; i < 256; i++) p[i] = i;
    for (let i = 255; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      const tmp = p[i];
      p[i] = p[j];
      p[j] = tmp;
    }
    for (let i = 0; i < 512; i++) this.perm[i] = p[i & 255];
  }

  /** 2D simplex noise, roughly in [-1, 1]. */
  noise2(xin: number, yin: number): number {
    const perm = this.perm;
    const s = (xin + yin) * F2;
    const i = Math.floor(xin + s);
    const j = Math.floor(yin + s);
    const t = (i + j) * G2;
    const x0 = xin - (i - t);
    const y0 = yin - (j - t);
    let i1: number;
    let j1: number;
    if (x0 > y0) {
      i1 = 1;
      j1 = 0;
    } else {
      i1 = 0;
      j1 = 1;
    }
    const x1 = x0 - i1 + G2;
    const y1 = y0 - j1 + G2;
    const x2 = x0 - 1 + 2 * G2;
    const y2 = y0 - 1 + 2 * G2;
    const ii = i & 255;
    const jj = j & 255;
    let n = 0;

    let t0 = 0.5 - x0 * x0 - y0 * y0;
    if (t0 > 0) {
      const g = GRAD2[perm[ii + perm[jj]] % 12];
      t0 *= t0;
      n += t0 * t0 * (g[0] * x0 + g[1] * y0);
    }
    let t1 = 0.5 - x1 * x1 - y1 * y1;
    if (t1 > 0) {
      const g = GRAD2[perm[ii + i1 + perm[jj + j1]] % 12];
      t1 *= t1;
      n += t1 * t1 * (g[0] * x1 + g[1] * y1);
    }
    let t2 = 0.5 - x2 * x2 - y2 * y2;
    if (t2 > 0) {
      const g = GRAD2[perm[ii + 1 + perm[jj + 1]] % 12];
      t2 *= t2;
      n += t2 * t2 * (g[0] * x2 + g[1] * y2);
    }
    return 70 * n;
  }

  /** Fractal Brownian motion built from simplex noise, normalized. */
  fbm(x: number, y: number, octaves: number): number {
    let amp = 1;
    let freq = 1;
    let sum = 0;
    let norm = 0;
    for (let o = 0; o < octaves; o++) {
      sum += amp * this.noise2(x * freq + o * 17.31, y * freq - o * 9.73);
      norm += amp;
      amp *= 0.5;
      freq *= 2;
    }
    return sum / norm;
  }

  /** Ridged multifractal (sharp crests), in [0, 1]. */
  ridged(x: number, y: number, octaves: number): number {
    let amp = 1;
    let freq = 1;
    let sum = 0;
    let norm = 0;
    for (let o = 0; o < octaves; o++) {
      const n = 1 - Math.abs(this.noise2(x * freq + o * 13.17, y * freq + o * 7.91));
      sum += amp * n * n;
      norm += amp;
      amp *= 0.5;
      freq *= 2.05;
    }
    return sum / norm;
  }
}

/** Tiny deterministic PRNG (mulberry32) used only for the detail texture. */
function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Seamless multi-octave value-noise detail texture in [0.78, 1.0].
 *
 * Each octave samples a periodic lattice, so the 512² image tiles in both
 * directions. The map is a linear multiplier, not a colour: `NoColorSpace`
 * skips the sRGB decode that would otherwise darken every texel (0.89 sRGB
 * would become ~0.77 linear). Mipmaps keep distant ground from shimmering.
 */
function createDetailTexture(): THREE.CanvasTexture {
  const size = DETAIL_SIZE;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Terrain: 2D canvas context unavailable');

  const image = ctx.createImageData(size, size);
  const data = image.data;

  // One periodic random lattice per octave; wrapping happens at `cells`.
  const rand = seededRandom(0x7e11a5);
  const lattices = DETAIL_OCTAVES.map(([cells]) => {
    const values = new Float32Array(cells * cells);
    for (let i = 0; i < values.length; i++) values[i] = rand();
    return values;
  });

  // First pass: evaluate the octave sum. The theoretical [0, 1] range is
  // rarely reached by fbm, so normalize the actual min/max afterwards to use
  // the full DETAIL_MIN..DETAIL_MAX range.
  const noise = new Float32Array(size * size);
  let nMin = Number.POSITIVE_INFINITY;
  let nMax = Number.NEGATIVE_INFINITY;
  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      let n = 0;
      for (let o = 0; o < DETAIL_OCTAVES.length; o++) {
        const cells = DETAIL_OCTAVES[o][0];
        const values = lattices[o];
        const fx = u * cells;
        const fy = v * cells;
        const x0 = Math.floor(fx);
        const y0 = Math.floor(fy);
        const tx = fx - x0;
        const ty = fy - y0;
        const sx = tx * tx * (3 - 2 * tx);
        const sy = ty * ty * (3 - 2 * ty);
        const ix0 = x0 % cells;
        const iy0 = y0 % cells;
        const ix1 = (ix0 + 1) % cells;
        const iy1 = (iy0 + 1) % cells;
        const a = values[iy0 * cells + ix0];
        const b = values[iy0 * cells + ix1];
        const c = values[iy1 * cells + ix0];
        const d = values[iy1 * cells + ix1];
        const top = a + (b - a) * sx;
        const bot = c + (d - c) * sx;
        n += (top + (bot - top) * sy) * DETAIL_OCTAVES[o][1];
      }
      const idx = y * size + x;
      noise[idx] = n;
      nMin = Math.min(nMin, n);
      nMax = Math.max(nMax, n);
    }
  }

  const span = Math.max(1e-6, nMax - nMin);
  const scale = (DETAIL_MAX - DETAIL_MIN) / span;
  for (let i = 0; i < noise.length; i++) {
    const value = Math.round((DETAIL_MIN + (noise[i] - nMin) * scale) * 255);
    const o = i * 4;
    data[o] = value;
    data[o + 1] = value;
    data[o + 2] = value;
    data[o + 3] = 255;
  }
  ctx.putImageData(image, 0, 0);

  const texture = new THREE.CanvasTexture(canvas);
  texture.name = 'terrain-detail';
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(DETAIL_REPEAT, DETAIL_REPEAT);
  texture.colorSpace = THREE.NoColorSpace; // linear multiply mask, not colour
  texture.anisotropy = DETAIL_ANISOTROPY;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = true;
  return texture;
}

/**
 * Procedural heightfield world.
 *
 * - 4000 × 4000 m centered on the origin, Y up.
 * - `heightAt` samples the analytic noise function directly (never mesh
 *   interpolation) and blends toward nearby leveled road surfaces.
 * - One 384² ground mesh with height/slope vertex colors multiplied by a
 *   procedural detail map, plus a cheap square-annulus backdrop so the horizon
 *   does not end at the edge of the playfield.
 */
export class Terrain implements WorldSampler {
  readonly size = WORLD_SIZE;
  readonly group = new THREE.Group();

  private readonly noise = new SeededSimplex(NOISE_SEED);
  private readonly groundGeo: THREE.PlaneGeometry;
  private readonly groundMat: THREE.MeshStandardMaterial;
  private readonly farGeo: THREE.BufferGeometry;
  private readonly farMat: THREE.MeshStandardMaterial;

  private roads: RoadBlendQuery | null = null;
  private readonly roadNear: RoadHeightSample = {
    height: 0,
    weight: 0,
    distance: 0,
    halfWidth: 0,
  };
  private readonly colorScratch = new THREE.Color();
  private readonly rockScratch = new THREE.Color();

  constructor(scene: THREE.Scene) {
    this.group.name = 'terrain';

    // Main ground: PlaneGeometry rotated flat, displaced analytically below.
    this.groundGeo = new THREE.PlaneGeometry(
      WORLD_SIZE,
      WORLD_SIZE,
      TERRAIN_SEGMENTS,
      TERRAIN_SEGMENTS,
    );
    this.groundGeo.rotateX(-Math.PI / 2);
    this.groundMat = new THREE.MeshStandardMaterial({
      map: createDetailTexture(),
      vertexColors: true,
      roughness: 0.95,
      metalness: 0,
      dithering: true,
    });
    const ground = new THREE.Mesh(this.groundGeo, this.groundMat);
    ground.name = 'terrain-ground';
    ground.receiveShadow = true;
    ground.matrixAutoUpdate = false;
    this.group.add(ground);

    // Displace with the base terrain (no roads yet; main.ts calls setRoads next).
    this.rebuildGround();

    // Cheap low-res horizon backdrop outside the 4 km playfield.
    this.farGeo = this.buildFarRing();
    this.farMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 1,
      metalness: 0,
      dithering: true,
    });
    const far = new THREE.Mesh(this.farGeo, this.farMat);
    far.name = 'terrain-far';
    far.receiveShadow = false;
    far.matrixAutoUpdate = false;
    this.group.add(far);

    scene.add(this.group);
  }

  /**
   * Register the road network used for road-surface blending. Re-displaces the
   * main ground mesh so its corridor matches the newly leveled roads.
   */
  setRoads(roads: RoadBlendQuery | null): void {
    this.roads = roads;
    this.rebuildGround();
  }

  /** Natural height without any road leveling (used to build road profiles). */
  baseHeightAt(x: number, z: number): number {
    const n = this.noise;
    const r = Math.hypot(x, z);

    // Soft domain warp avoids visibly axis-aligned noise features.
    const wx = x + WARP_AMOUNT * n.fbm(x * WARP_FREQ + 11.3, z * WARP_FREQ - 7.1, 2);
    const wz = z + WARP_AMOUNT * n.fbm(x * WARP_FREQ - 3.7, z * WARP_FREQ + 5.9, 2);

    // The outer highway ring sits on quiet rolling ground (gentler shelf).
    const shelf =
      smoothstep(SHELF_IN, SHELF_FULL, r) * (1 - smoothstep(SHELF_FADE, SHELF_OUT, r));

    const hillMask = smoothstep(HILL_MASK_IN, HILL_MASK_OUT, r);
    let h = ROLLING_AMP * n.fbm(wx * ROLLING_FREQ, wz * ROLLING_FREQ, 3) * (1 - 0.5 * shelf);
    h +=
      hillMask *
      HILL_AMP *
      n.fbm(wx * HILL_FREQ + 31.0, wz * HILL_FREQ - 17.0, 3) *
      (1 - 0.65 * shelf);

    // Hand-placed broad landforms (analytic, cheap, deterministic):
    // a ridge the mountain loop climbs, an eastern rise, and a low basin.
    const a1 = x + 900;
    const a2 = z + 650;
    h += 30 * Math.exp(-(a1 * a1 + a2 * a2) / (2 * 380 * 380));
    const b1 = x - 900;
    const b2 = z + 700;
    h += 18 * Math.exp(-(b1 * b1 + b2 * b2) / (2 * 330 * 330));
    const c1 = x - 420;
    const c2 = z - 760;
    h -= 9 * Math.exp(-(c1 * c1 + c2 * c2) / (2 * 360 * 360));

    // Medium and fine rolling detail (eased on the highway shelf).
    const detail =
      DETAIL_MID_AMP * n.fbm(wx * DETAIL_MID_FREQ + 7.0, wz * DETAIL_MID_FREQ - 3.0, 3) +
      DETAIL_FINE_AMP * n.fbm(wx * DETAIL_FINE_FREQ, wz * DETAIL_FINE_FREQ, 2);
    h += detail * (1 - 0.82 * shelf);

    // Outer ring: ridged mountains climbing toward the world edge.
    const mountain = smoothstep(MOUNTAIN_IN, MOUNTAIN_FULL, r);
    if (mountain > 0) {
      const ridge = n.ridged(wx * MOUNTAIN_FREQ + 5.0, wz * MOUNTAIN_FREQ - 9.0, 4);
      h += mountain * (MOUNTAIN_BASE + ridge * MOUNTAIN_RIDGE);
    }
    h += smoothstep(RIM_START, MOUNTAIN_FULL, r) * RIM_LIFT;
    return h;
  }

  /**
   * Ground height at (x, z): natural terrain blended toward the nearest
   * leveled road surface near roads (flat for the paved width plus a 10 m
   * graded verge, then a smooth 4.5 m shoulder falloff back to natural
   * terrain).
   */
  heightAt(x: number, z: number): number {
    let h = this.baseHeightAt(x, z);
    const roads = this.roads;
    if (roads !== null) {
      const near = roads.roadHeightNear(x, z, this.roadNear);
      if (near !== null && near.weight > 0) {
        h += (near.height - h) * near.weight;
      }
    }
    return h;
  }

  /** Analytic surface normal via central differences (no allocation when out is given). */
  normalAt(x: number, z: number, out = new THREE.Vector3()): THREE.Vector3 {
    const e = NORMAL_EPS;
    const hl = this.heightAt(x - e, z);
    const hr = this.heightAt(x + e, z);
    const hd = this.heightAt(x, z - e);
    const hu = this.heightAt(x, z + e);
    // Tangent along +X: (2e, hr - hl, 0); tangent along +Z: (0, hu - hd, 2e).
    // Their cross product is proportional to (hl - hr, 2e, hd - hu).
    return out.set(hl - hr, 2 * e, hd - hu).normalize();
  }

  /**
   * Surface classification: asphalt on the paved road width, dirt on steep
   * slopes, sand in low basins, grass otherwise.
   */
  surfaceAt(x: number, z: number): SurfaceType {
    const roads = this.roads;
    if (roads !== null) {
      const near = roads.roadHeightNear(x, z, this.roadNear);
      if (near !== null && near.distance <= near.halfWidth) return 'asphalt';
    }
    const h = this.heightAt(x, z);
    const e = 1.5;
    const dx = this.heightAt(x + e, z) - this.heightAt(x - e, z);
    const dz = this.heightAt(x, z + e) - this.heightAt(x, z - e);
    const slope = Math.hypot(dx, dz) / (2 * e);
    if (slope > DIRT_SLOPE) return 'dirt';
    if (h < SAND_HEIGHT) return 'sand';
    return 'grass';
  }

  // ---------------------------------------------------------------- internals

  /** Re-displace the main mesh from heightAt, then refresh normals + colors. */
  private rebuildGround(): void {
    const geo = this.groundGeo;
    const pos = geo.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      pos.setY(i, this.heightAt(pos.getX(i), pos.getZ(i)));
    }
    pos.needsUpdate = true;
    geo.computeVertexNormals();
    this.paintGeometryColors(geo);
    geo.computeBoundingSphere();
  }

  /**
   * Vertex colors from height, slope, and mid/low-frequency noise: lush vs.
   * dry grass patches, dirt on slopes, rock on steep/high ground, sand in low
   * basins, and subtle snow on the high peaks.
   */
  private paintGeometryColors(geo: THREE.BufferGeometry): void {
    const pos = geo.getAttribute('position') as THREE.BufferAttribute;
    const nrm = geo.getAttribute('normal') as THREE.BufferAttribute;
    const count = pos.count;
    let attr = geo.getAttribute('color') as THREE.BufferAttribute | undefined;
    if (!attr || attr.count !== count) {
      attr = new THREE.BufferAttribute(new Float32Array(count * 3), 3);
      geo.setAttribute('color', attr);
    }
    const colors = attr.array as Float32Array;
    const c = this.colorScratch;
    for (let i = 0; i < count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      this.groundColor(x, y, z, nrm.getY(i), c);
      const o = i * 3;
      colors[o] = c.r;
      colors[o + 1] = c.g;
      colors[o + 2] = c.b;
    }
    attr.needsUpdate = true;
  }

  private groundColor(x: number, y: number, z: number, ny: number, out: THREE.Color): void {
    const n = this.noise.fbm(x * 0.0032 + 13.1, z * 0.0032 - 7.7, 2);
    const patch = this.noise.fbm(x * 0.00105 + 41.7, z * 0.00105 - 29.3, 2);
    const slope = 1 - ny;

    // Grass base: mid-frequency mottling, then ~1 km lush/dry patches so
    // plains read as green pasture vs. sun-bleached grass.
    const grassMix = clamp01(0.5 + n * 0.9);
    out.copy(GRASS_DARK).lerp(GRASS_LIGHT, grassMix);
    const lush = smoothstep(0.06, 0.5, patch);
    const dry = smoothstep(0.06, 0.5, -patch);
    if (lush > 0) out.lerp(GRASS_LUSH, lush * 0.55);
    if (dry > 0) out.lerp(GRASS_DRY, dry * 0.5);

    // Low basins: sandy.
    const sand = 1 - smoothstep(-11, -7, y);
    if (sand > 0) out.lerp(SAND_COLOR, sand * 0.88);

    // Slopes: dry dirt, a little stronger on the dry patches.
    const dirt = smoothstep(0.055, 0.16, slope);
    if (dirt > 0) out.lerp(DIRT_COLOR, dirt * (0.7 + 0.18 * dry));

    // Very-low-frequency warm/cool tint for mid-distance interest.
    const warm = patch * 0.045;
    out.r = clamp01(out.r * (1 + warm));
    out.g = clamp01(out.g * (1 + warm * 0.2));
    out.b = clamp01(out.b * (1 - warm));

    // High ground and steep faces: exposed rock, with its own light/dark
    // strata so cliffs do not read as one flat gray.
    const high = smoothstep(72, 128, y + n * 10);
    const steep = smoothstep(0.18, 0.34, slope);
    const rock = clamp01(Math.max(high * 0.95, steep));
    if (rock > 0) {
      this.rockScratch
        .copy(ROCK_DARK)
        .lerp(ROCK_LIGHT, clamp01(0.5 + n * 0.7 + patch * 0.3));
      out.lerp(this.rockScratch, rock);
    }

    // Subtle snow caps: only high ground with moderate slope, broken up by
    // the large patches so it does not form a hard snow line.
    const peak = smoothstep(128, 152, y + n * 8);
    if (peak > 0) {
      const snowSlope = 1 - smoothstep(0.2, 0.36, slope);
      const snow = peak * snowSlope * (0.6 + 0.4 * clamp01(0.5 + patch));
      if (snow > 0) out.lerp(SNOW_COLOR, snow * 0.9);
    }

    // Subtle large-scale value variation keeps flat plains from looking flat.
    const shade = 0.93 + 0.07 * clamp01(0.5 + n);
    out.multiplyScalar(shade);
  }

  /** Extra mountain uplift for the distant backdrop (zero inside the playfield). */
  private farHeightAt(x: number, z: number): number {
    const h = this.baseHeightAt(x, z);
    const d = Math.max(Math.abs(x), Math.abs(z));
    const t = smoothstep(2100, FAR_HALF, d);
    if (t <= 0) return h;
    const ridge = this.noise.ridged(x * 0.00085 + 41.7, z * 0.00085 - 23.9, 3);
    return h + t * (35 + ridge * 110);
  }

  /**
   * Square annulus from the edge of the 4 km playfield (±2000) out to ±5600.
   * Its inner edge uses the same boundary vertices as the main plane, so there
   * is no seam; four sides with their own winding avoid index headaches.
   */
  private buildFarRing(): THREE.BufferGeometry {
    const positions: number[] = [];
    const indices: number[] = [];
    const segs = TERRAIN_SEGMENTS;
    const inner = WORLD_SIZE / 2;
    const row = segs + 1;

    for (let side = 0; side < 4; side++) {
      const base = positions.length / 3;
      for (let l = 0; l <= FAR_LAYERS; l++) {
        const half = inner + (FAR_HALF - inner) * (l / FAR_LAYERS);
        for (let i = 0; i < row; i++) {
          const t = i / segs;
          let x: number;
          let z: number;
          if (side === 0) {
            x = -half + 2 * half * t;
            z = half;
          } else if (side === 1) {
            x = -half + 2 * half * t;
            z = -half;
          } else if (side === 2) {
            x = half;
            z = -half + 2 * half * t;
          } else {
            x = -half;
            z = -half + 2 * half * t;
          }
          positions.push(x, this.farHeightAt(x, z), z);
        }
      }
      const flip = side === 1 || side === 2;
      for (let l = 0; l < FAR_LAYERS; l++) {
        for (let i = 0; i < segs; i++) {
          const a = base + l * row + i;
          const b = a + 1;
          const c = a + row;
          const d = c + 1;
          if (flip) {
            indices.push(a, b, c, b, d, c);
          } else {
            indices.push(a, c, b, b, c, d);
          }
        }
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    this.paintGeometryColors(geo);
    geo.computeBoundingSphere();
    return geo;
  }
}
