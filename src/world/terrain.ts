import * as THREE from 'three';
import type { SurfaceType, WorldSampler } from '../core/types';
import type { RoadBlendQuery, RoadHeightSample } from './roads';

/** World is a square `size × size` centered on the origin (meters). */
const WORLD_SIZE = 4000;
/** Main ground mesh resolution (kept at 384² quads for the 60 fps budget). */
const TERRAIN_SEGMENTS = 384;
/** Half extent and radial layer count of the cheap horizon backdrop. */
const FAR_HALF = 5600;
const FAR_LAYERS = 10;

// ---------------------------------------------------------------------------
// Landform tuning
// ---------------------------------------------------------------------------

const NOISE_SEED = 0x5eed1234;
const WARP_AMOUNT = 58;
const WARP_FREQ = 0.00082;

/** Broad rolling ground across the whole playfield. */
const ROLLING_AMP = 17;
const ROLLING_FREQ = 0.00108;

/** Mid-scale hills, masked away from the centre so the highway stays calm. */
const HILL_AMP = 29;
const HILL_FREQ = 0.0006;
const HILL_MASK_IN = 240;
const HILL_MASK_OUT = 1320;

/** Fine ground detail; damped on the highway shelf. */
const DETAIL_MID_AMP = 3.4;
const DETAIL_MID_FREQ = 0.0042;
const DETAIL_FINE_AMP = 0.8;
const DETAIL_FINE_FREQ = 0.017;

/** Quiet shelf under the outer highway ring (r 1140..1490 m). */
const SHELF_IN = 1140;
const SHELF_FULL = 1250;
const SHELF_FADE = 1400;
const SHELF_OUT = 1490;

/**
 * Western massif: a peak tucked inside the mountain loop, so the road wraps
 * around its base instead of climbing straight over the crags. The Gaussian is
 * modulated by ridged noise so the flanks have crests, crags and cliff bands
 * instead of reading as one smooth dome.
 */
const MASSIF_X = -580;
const MASSIF_Z = -330;
const MASSIF_SX = 230;
const MASSIF_SZ = 270;
const MASSIF_FREQ = 0.00215;
const MASSIF_CRAG_FREQ = 0.0061;
const MASSIF_BASE = 46;
const MASSIF_RIDGE = 110;
const MASSIF_CRAG = 30;

/** Secondary ridge between the mountain loop and the rim, north-west. */
const RIDGE_X = -1450;
const RIDGE_Z = -900;
const RIDGE_SX = 260;
const RIDGE_SZ = 320;
const RIDGE_FREQ = 0.0031;
const RIDGE_BASE = 32;
const RIDGE_AMP = 80;

/** Broad raised plateau under the town, so the town reads as a hill town. */
const TOWN_X = 250;
const TOWN_Z = 520;
const TOWN_PLATEAU_AMP = 7.5;
const TOWN_PLATEAU_IN = 280;
const TOWN_PLATEAU_OUT = 640;

/** Outer rim mountain range climbing toward the playfield edge. */
const MOUNTAIN_IN = 1420;
const MOUNTAIN_FULL = 2000;
const MOUNTAIN_BASE = 66;
const MOUNTAIN_RIDGE = 112;
const MOUNTAIN_CRAG = 30;
const MOUNTAIN_FREQ = 0.00185;
const MOUNTAIN_CRAG_FREQ = 0.0063;
const RIM_START = 1780;
const RIM_LIFT = 24;

/** Surface classification thresholds. */
const SAND_HEIGHT = -9.5;
const DIRT_SLOPE = 0.34; // |grad h| ≈ tan(19°)

/** Normal sampling distance (meters). */
const NORMAL_EPS = 1.5;

// ---------------------------------------------------------------------------
// Ground material textures
// ---------------------------------------------------------------------------

const DETAIL_SIZE = 512;
const DETAIL_REPEAT = 200;
const NORMAL_SIZE = 512;
const NORMAL_REPEAT = 220;
const ROUGHNESS_SIZE = 256;
const ROUGHNESS_REPEAT = 165;
const DETAIL_ANISOTROPY = 8;

/** Periodic lattice cells + weight per octave (all divide the texture size). */
const DETAIL_OCTAVES: ReadonlyArray<readonly [number, number]> = [
  [8, 0.4],
  [16, 0.26],
  [32, 0.18],
  [64, 0.11],
  [128, 0.05],
];

const NORMAL_OCTAVES: ReadonlyArray<readonly [number, number]> = [
  [8, 0.5],
  [16, 0.26],
  [32, 0.15],
  [64, 0.09],
];

const ROUGH_OCTAVES: ReadonlyArray<readonly [number, number]> = [
  [6, 0.55],
  [12, 0.3],
  [24, 0.15],
];

// sRGB palette (converted to linear working space by THREE.Color).
const GRASS_DARK = new THREE.Color(0x33512a);
const GRASS_LIGHT = new THREE.Color(0x7f9450);
const GRASS_LUSH = new THREE.Color(0x2f5d2a);
const GRASS_DRY = new THREE.Color(0xa39a5e);
const GRASS_DRY_DEEP = new THREE.Color(0x8d844d);
const DIRT_COLOR = new THREE.Color(0x8a7350);
const DIRT_LIGHT = new THREE.Color(0xa89068);
const DUST_COLOR = new THREE.Color(0x9b8d6c);
const SAND_COLOR = new THREE.Color(0xcbbd93);
const ROCK_DARK = new THREE.Color(0x5d5a54);
const ROCK_LIGHT = new THREE.Color(0x9a958a);
const ROCK_WARM = new THREE.Color(0x8a7a64);
const SNOW_COLOR = new THREE.Color(0xe8eef4);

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

/** Tiny deterministic PRNG (mulberry32) used only for procedural textures. */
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

function makeCanvas(width: number, height: number): {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
} {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Terrain: 2D canvas context unavailable');
  return { canvas, ctx };
}

/**
 * Sample a seamless periodic value-noise lattice. `u`/`v` are in [0, 1); the
 * lattice wraps at `cells`, so the resulting image tiles in both directions.
 */
function periodicNoise(
  u: number,
  v: number,
  cells: number,
  values: Float32Array,
): number {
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
  return top + (bot - top) * sy;
}

function buildLattices(
  rand: () => number,
  octaves: ReadonlyArray<readonly [number, number]>,
): Float32Array[] {
  return octaves.map(([cells]) => {
    const values = new Float32Array(cells * cells);
    for (let i = 0; i < values.length; i++) values[i] = rand();
    return values;
  });
}

/**
 * Ground albedo detail map. Mostly a luminance multiplier with a faint warm
 * tint, so it adds close-up grain without fighting the vertex-colour palette.
 * `NoColorSpace` keeps it linear: the map is a multiplier, not a colour.
 */
function createGroundAlbedoTexture(): THREE.CanvasTexture {
  const size = DETAIL_SIZE;
  const { canvas, ctx } = makeCanvas(size, size);
  const image = ctx.createImageData(size, size);
  const data = image.data;
  const rand = seededRandom(0x7e11a5);
  const lattices = buildLattices(rand, DETAIL_OCTAVES);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      let n = 0;
      for (let o = 0; o < DETAIL_OCTAVES.length; o++) {
        n += periodicNoise(u, v, DETAIL_OCTAVES[o][0], lattices[o]) * DETAIL_OCTAVES[o][1];
      }
      // Per-pixel grain breaks up the lattice at close range.
      const grain = (rand() - 0.5) * 0.045;
      const shade = 0.81 + 0.19 * n;
      const warm = (n - 0.5) * 0.035;
      const moss = Math.max(0, n - 0.58) * 0.05;
      const r = clamp01(shade + warm + grain);
      const g = clamp01(shade * 1.004 + moss + grain);
      const b = clamp01(shade * 0.965 - warm * 0.6 + grain);
      const o = (y * size + x) * 4;
      data[o] = Math.round(r * 255);
      data[o + 1] = Math.round(g * 255);
      data[o + 2] = Math.round(b * 255);
      data[o + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);

  const texture = new THREE.CanvasTexture(canvas);
  texture.name = 'terrain-albedo-detail';
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(DETAIL_REPEAT, DETAIL_REPEAT);
  texture.colorSpace = THREE.NoColorSpace;
  texture.anisotropy = DETAIL_ANISOTROPY;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = true;
  return texture;
}

/**
 * Tangent-space normal map generated from a seamless heightfield. Adds the
 * close-up micro-relief that a 10.4 m terrain grid cannot carry.
 */
function createGroundNormalTexture(): THREE.CanvasTexture {
  const size = NORMAL_SIZE;
  const rand = seededRandom(0x3a71c9);
  const lattices = buildLattices(rand, NORMAL_OCTAVES);
  const height = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      let n = 0;
      for (let o = 0; o < NORMAL_OCTAVES.length; o++) {
        n += periodicNoise(u, v, NORMAL_OCTAVES[o][0], lattices[o]) * NORMAL_OCTAVES[o][1];
      }
      n += (rand() - 0.5) * 0.035;
      height[y * size + x] = n;
    }
  }

  const { canvas, ctx } = makeCanvas(size, size);
  const image = ctx.createImageData(size, size);
  const data = image.data;
  const strength = 5.2;
  for (let y = 0; y < size; y++) {
    const ym = (y - 1 + size) % size;
    const yp = (y + 1) % size;
    for (let x = 0; x < size; x++) {
      const xm = (x - 1 + size) % size;
      const xp = (x + 1) % size;
      const hl = height[y * size + xm];
      const hr = height[y * size + xp];
      const hd = height[ym * size + x];
      const hu = height[yp * size + x];
      const dx = (hr - hl) * strength;
      const dy = (hu - hd) * strength;
      const nx = -dx;
      const ny = -dy;
      const nz = 1;
      const inv = 1 / Math.hypot(nx, ny, nz);
      const o = (y * size + x) * 4;
      data[o] = Math.round((nx * inv * 0.5 + 0.5) * 255);
      data[o + 1] = Math.round((ny * inv * 0.5 + 0.5) * 255);
      data[o + 2] = Math.round((nz * inv * 0.5 + 0.5) * 255);
      data[o + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);

  const texture = new THREE.CanvasTexture(canvas);
  texture.name = 'terrain-normal-detail';
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(NORMAL_REPEAT, NORMAL_REPEAT);
  texture.colorSpace = THREE.NoColorSpace;
  texture.anisotropy = DETAIL_ANISOTROPY;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = true;
  return texture;
}

/** Subtle roughness variation so the ground catches the sun in patches. */
function createGroundRoughnessTexture(): THREE.CanvasTexture {
  const size = ROUGHNESS_SIZE;
  const { canvas, ctx } = makeCanvas(size, size);
  const image = ctx.createImageData(size, size);
  const data = image.data;
  const rand = seededRandom(0x51ab7e);
  const lattices = buildLattices(rand, ROUGH_OCTAVES);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      let n = 0;
      for (let o = 0; o < ROUGH_OCTAVES.length; o++) {
        n += periodicNoise(u, v, ROUGH_OCTAVES[o][0], lattices[o]) * ROUGH_OCTAVES[o][1];
      }
      const value = Math.round((0.74 + 0.24 * n) * 255);
      const o = (y * size + x) * 4;
      data[o] = value;
      data[o + 1] = value;
      data[o + 2] = value;
      data[o + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);

  const texture = new THREE.CanvasTexture(canvas);
  texture.name = 'terrain-roughness-detail';
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(ROUGHNESS_REPEAT, ROUGHNESS_REPEAT);
  texture.colorSpace = THREE.NoColorSpace;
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
 * - One 384² ground mesh with height/slope vertex colours multiplied by a
 *   procedural albedo/normal/roughness detail set, plus a cheap square-annulus
 *   backdrop so the horizon does not end at the edge of the playfield.
 */
export class Terrain implements WorldSampler {
  readonly size = WORLD_SIZE;
  readonly group = new THREE.Group();

  private readonly noise = new SeededSimplex(NOISE_SEED);
  private readonly groundGeo: THREE.PlaneGeometry;
  private readonly groundMat: THREE.MeshStandardMaterial;
  private readonly farGeo: THREE.BufferGeometry;
  private readonly albedoTexture: THREE.CanvasTexture;
  private readonly normalTexture: THREE.CanvasTexture;
  private readonly roughnessTexture: THREE.CanvasTexture;

  private roads: RoadBlendQuery | null = null;
  private readonly roadNear: RoadHeightSample = {
    height: 0,
    weight: 0,
    distance: 0,
    halfWidth: 0,
    bedCarve: 0,
  };
  private roadNearActive = false;
  private roadDist: Float32Array | null = null;

  private readonly colorScratch = new THREE.Color();
  private readonly rockScratch = new THREE.Color();

  constructor(scene: THREE.Scene) {
    this.group.name = 'terrain';

    this.albedoTexture = createGroundAlbedoTexture();
    this.normalTexture = createGroundNormalTexture();
    this.roughnessTexture = createGroundRoughnessTexture();

    // Main ground: PlaneGeometry rotated flat, displaced analytically below.
    this.groundGeo = new THREE.PlaneGeometry(
      WORLD_SIZE,
      WORLD_SIZE,
      TERRAIN_SEGMENTS,
      TERRAIN_SEGMENTS,
    );
    this.groundGeo.rotateX(-Math.PI / 2);
    this.groundMat = new THREE.MeshStandardMaterial({
      map: this.albedoTexture,
      normalMap: this.normalTexture,
      normalScale: new THREE.Vector2(0.55, 0.55),
      roughnessMap: this.roughnessTexture,
      roughness: 1,
      metalness: 0,
      vertexColors: true,
      dithering: true,
    });
    this.groundMat.name = 'terrain-ground';
    const ground = new THREE.Mesh(this.groundGeo, this.groundMat);
    ground.name = 'terrain-ground';
    ground.receiveShadow = true;
    ground.matrixAutoUpdate = false;
    this.group.add(ground);

    // Displace with the base terrain (no roads yet; main.ts calls setRoads next).
    this.rebuildGround();

    // Cheap low-res horizon backdrop outside the 4 km playfield.
    this.farGeo = this.buildFarRing();
    const far = new THREE.Mesh(this.farGeo, this.groundMat);
    far.name = 'terrain-far';
    far.receiveShadow = false;
    far.castShadow = false;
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
    this.roadNearActive = false;
    this.rebuildGround();
  }

  /** Shared ground material (procedural textures + vertex colours). */
  get groundMaterial(): THREE.MeshStandardMaterial {
    return this.groundMat;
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
    let h =
      ROLLING_AMP * n.fbm(wx * ROLLING_FREQ, wz * ROLLING_FREQ, 3) * (1 - 0.45 * shelf);
    h +=
      hillMask *
      HILL_AMP *
      n.fbm(wx * HILL_FREQ + 31.0, wz * HILL_FREQ - 17.0, 3) *
      (1 - 0.62 * shelf);

    // Town plateau: a broad, gently raised table under the town loop.
    const tdx = x - TOWN_X;
    const tdz = z - TOWN_Z;
    const townD = Math.hypot(tdx, tdz);
    h += TOWN_PLATEAU_AMP * (1 - smoothstep(TOWN_PLATEAU_IN, TOWN_PLATEAU_OUT, townD));

    // Western massif: a peak inside the mountain loop (the road wraps it).
    const mdx = x - MASSIF_X;
    const mdz = z - MASSIF_Z;
    const massif = Math.exp(
      -((mdx * mdx) / (2 * MASSIF_SX * MASSIF_SX) +
        (mdz * mdz) / (2 * MASSIF_SZ * MASSIF_SZ)),
    );
    if (massif > 0.002) {
      const mask = massif * (1 - shelf);
      const ridge = n.ridged(wx * MASSIF_FREQ + 5.0, wz * MASSIF_FREQ - 9.0, 4);
      const crag = n.ridged(wx * MASSIF_CRAG_FREQ - 13.0, wz * MASSIF_CRAG_FREQ + 21.0, 3);
      h += mask * (MASSIF_BASE + MASSIF_RIDGE * ridge + MASSIF_CRAG * (crag - 0.5));
    }

    // Secondary north-west ridge, tucked between the loop and the rim.
    const sdx = x - RIDGE_X;
    const sdz = z - RIDGE_Z;
    const ridgeMass = Math.exp(
      -((sdx * sdx) / (2 * RIDGE_SX * RIDGE_SX) +
        (sdz * sdz) / (2 * RIDGE_SZ * RIDGE_SZ)),
    );
    if (ridgeMass > 0.002) {
      const ridge = n.ridged(wx * RIDGE_FREQ - 4.0, wz * RIDGE_FREQ + 8.0, 4);
      h += ridgeMass * (1 - 0.7 * shelf) * (RIDGE_BASE + RIDGE_AMP * ridge);
    }

    // Eastern rise and a shallow south-east meadow dip.
    const b1 = x - 900;
    const b2 = z + 700;
    h += 13 * Math.exp(-(b1 * b1 + b2 * b2) / (2 * 330 * 330));
    const c1 = x - 780;
    const c2 = z - 940;
    h -= 5 * Math.exp(-(c1 * c1 + c2 * c2) / (2 * 300 * 300));

    // Medium and fine rolling detail (eased on the highway shelf).
    const detail =
      DETAIL_MID_AMP * n.fbm(wx * DETAIL_MID_FREQ + 7.0, wz * DETAIL_MID_FREQ - 3.0, 3) +
      DETAIL_FINE_AMP * n.fbm(wx * DETAIL_FINE_FREQ, wz * DETAIL_FINE_FREQ, 2);
    h += detail * (1 - 0.82 * shelf);

    // Outer rim: ridged mountains with secondary crags climbing to the edge.
    const mountain = smoothstep(MOUNTAIN_IN, MOUNTAIN_FULL, r);
    if (mountain > 0) {
      const ridge = n.ridged(wx * MOUNTAIN_FREQ + 5.0, wz * MOUNTAIN_FREQ - 9.0, 4);
      const crag = n.ridged(wx * MOUNTAIN_CRAG_FREQ - 2.0, wz * MOUNTAIN_CRAG_FREQ + 7.0, 3);
      h += mountain * (MOUNTAIN_BASE + ridge * MOUNTAIN_RIDGE + crag * MOUNTAIN_CRAG);
    }
    h += smoothstep(RIM_START, MOUNTAIN_FULL, r) * RIM_LIFT;
    return h;
  }

  /**
   * Ground height at (x, z): the drive surface. Natural terrain blended toward
   * the nearest road's graded cross-section (asphalt top, gravel shoulder,
   * flat verge, then a smooth blend back to natural terrain). The rendered
   * ground mesh is carved slightly below this value under the road ribbons
   * (`bedCarve`), so the car drives on the visible pavement while coarse
   * terrain triangles stay hidden beneath it.
   */
  heightAt(x: number, z: number): number {
    let h = this.baseHeightAt(x, z);
    this.roadNearActive = false;
    const roads = this.roads;
    if (roads !== null) {
      const near = roads.roadHeightNear(x, z, this.roadNear);
      if (near !== null && near.weight > 0) {
        this.roadNearActive = true;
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
   * Surface classification: asphalt on the paved width, a dirt shoulder just
   * outside it, dirt on steep slopes, sand in low basins, grass otherwise.
   */
  surfaceAt(x: number, z: number): SurfaceType {
    const roads = this.roads;
    if (roads !== null) {
      const near = roads.roadHeightNear(x, z, this.roadNear);
      if (near !== null) {
        // Profile + multi-spline resolver classification: asphalt on drawn
        // pavement/aprons, dirt across the profile's gravel shoulder, grass
        // on the graded verge (which then falls through to slope/sand tests).
        if (near.surface === 'asphalt') return 'asphalt';
        if (near.surface === 'dirt') return 'dirt';
        if (near.surface === 'grass') {
          const h = this.heightAt(x, z);
          const e = 1.5;
          const dx = this.heightAt(x + e, z) - this.heightAt(x - e, z);
          const dz = this.heightAt(x, z + e) - this.heightAt(x, z - e);
          const slope = Math.hypot(dx, dz) / (2 * e);
          if (slope > DIRT_SLOPE) return 'dirt';
          if (h < SAND_HEIGHT) return 'sand';
          return 'grass';
        }
      }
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

  /** Release the ground mesh, far ring, material and textures. */
  dispose(): void {
    this.group.removeFromParent();
    this.groundGeo.dispose();
    this.farGeo.dispose();
    this.groundMat.dispose();
    this.albedoTexture.dispose();
    this.normalTexture.dispose();
    this.roughnessTexture.dispose();
  }

  // ---------------------------------------------------------------- internals

  /**
   * Re-displace the main mesh from heightAt, then refresh normals + colors.
   * The rendered mesh sits `bedCarve` below the drive surface under roads; the
   * asphalt/shoulder ribbons cover that hidden bed so the car drives exactly on
   * the visible pavement while coarse terrain triangles cannot poke through it.
   */
  private rebuildGround(): void {
    const geo = this.groundGeo;
    const pos = geo.getAttribute('position') as THREE.BufferAttribute;
    const count = pos.count;
    if (this.roadDist === null || this.roadDist.length !== count) {
      this.roadDist = new Float32Array(count);
    }
    const roadDist = this.roadDist;

    for (let i = 0; i < count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      const h = this.heightAt(x, z);
      if (this.roadNearActive) {
        // Store distance from the asphalt edge (not the centerline) so the
        // dirt verge paint follows the physical shoulder of every road width.
        roadDist[i] = this.roadNear.distance - this.roadNear.halfWidth;
        pos.setY(i, h - this.roadNear.bedCarve);
      } else {
        roadDist[i] = Number.POSITIVE_INFINITY;
        pos.setY(i, h);
      }
    }
    pos.needsUpdate = true;
    geo.computeVertexNormals();
    this.paintGeometryColors(geo, roadDist);
    geo.computeBoundingSphere();
  }

  /**
   * Vertex colours from height, slope, aspect and noise: lush vs. dry grass,
   * dust near roads, dirt on slopes, stratified rock on steep/high ground,
   * sand in low basins and snow on the high peaks.
   */
  private paintGeometryColors(
    geo: THREE.BufferGeometry,
    roadDist: Float32Array | null,
  ): void {
    const pos = geo.getAttribute('position') as THREE.BufferAttribute;
    const nrm = geo.getAttribute('normal') as THREE.BufferAttribute | undefined;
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
      const nx = nrm ? nrm.getX(i) : 0;
      const ny = nrm ? nrm.getY(i) : 1;
      const nz = nrm ? nrm.getZ(i) : 0;
      const rd = roadDist ? roadDist[i] : Number.POSITIVE_INFINITY;
      this.groundColor(x, y, z, nx, ny, nz, rd, c);
      const o = i * 3;
      colors[o] = c.r;
      colors[o + 1] = c.g;
      colors[o + 2] = c.b;
    }
    attr.needsUpdate = true;
  }

  private groundColor(
    x: number,
    y: number,
    z: number,
    nx: number,
    ny: number,
    nz: number,
    roadDist: number,
    out: THREE.Color,
  ): void {
    const n = this.noise.fbm(x * 0.0034 + 13.1, z * 0.0034 - 7.7, 2);
    const patch = this.noise.fbm(x * 0.00105 + 41.7, z * 0.00105 - 29.3, 2);
    const macro = this.noise.fbm(x * 0.00042 - 18.3, z * 0.00042 + 27.1, 2);
    const slope = 1 - ny;

    // Grass base: mid-frequency mottling, then ~1 km lush/dry patches so
    // plains read as green pasture vs. sun-bleached golden grass.
    const grassMix = clamp01(0.5 + n * 1.1);
    out.copy(GRASS_DARK).lerp(GRASS_LIGHT, grassMix);
    const lush = smoothstep(0.02, 0.56, patch + macro * 0.45);
    const dry = smoothstep(0.02, 0.56, -patch + macro * 0.3);
    if (lush > 0) out.lerp(GRASS_LUSH, lush * 0.55);
    if (dry > 0) {
      out.lerp(GRASS_DRY, dry * 0.5);
      out.lerp(GRASS_DRY_DEEP, dry * 0.18);
    }

    // Sun-facing slopes bleach a little warmer; shaded faces stay greener.
    const aspect = clamp01(0.5 + 0.5 * (nx * 0.55 + nz * 0.84));
    if (dry > 0.1) out.lerp(GRASS_DRY, dry * aspect * 0.12);

    // Low basins: sandy.
    const sand = 1 - smoothstep(-11, -7, y);
    if (sand > 0) out.lerp(SAND_COLOR, sand * 0.88);

    // Slopes: dry dirt, a little stronger on the dry patches.
    const dirt = smoothstep(0.055, 0.17, slope);
    if (dirt > 0) out.lerp(DIRT_COLOR, dirt * (0.68 + 0.2 * dry));

    // Worn dirt/gravel verge just outside the shoulder. `roadDist` is measured
    // from the asphalt edge, so this band follows every road's physical width.
    if (roadDist < 5.6) {
      const verge = 1 - smoothstep(1.6, 5.6, roadDist);
      if (verge > 0) out.lerp(DIRT_LIGHT, verge * 0.72);
      const dust = 1 - smoothstep(2.4, 12, roadDist);
      if (dust > 0) out.lerp(DUST_COLOR, dust * 0.16);
    }

    // Very-low-frequency warm/cool tint for mid-distance interest.
    const warm = macro * 0.04;
    out.r = clamp01(out.r * (1 + warm));
    out.g = clamp01(out.g * (1 + warm * 0.2));
    out.b = clamp01(out.b * (1 - warm));

    // High ground and steep faces: exposed rock, with strata so cliffs do not
    // read as one flat gray. The banding is deliberately low-frequency so the
    // 10.4 m vertex grid can resolve it.
    const high = smoothstep(70, 126, y + n * 10);
    const steep = smoothstep(0.17, 0.34, slope);
    const rock = clamp01(Math.max(high * 0.95, steep));
    if (rock > 0) {
      const strata = clamp01(0.5 + 0.5 * Math.sin(y * 0.085 + n * 4.2 + macro * 5.5));
      this.rockScratch.copy(ROCK_DARK).lerp(ROCK_LIGHT, strata);
      this.rockScratch.lerp(ROCK_WARM, clamp01(0.25 + macro * 0.35));
      out.lerp(this.rockScratch, rock);
    }

    // Snow caps: high ground with moderate slope, broken up by large patches
    // so the snow line does not read as a hard contour.
    const snowLine = 126 + n * 12 + macro * 10;
    const peak = smoothstep(snowLine, snowLine + 26, y);
    if (peak > 0) {
      const snowSlope = 1 - smoothstep(0.22, 0.42, slope);
      const snow = peak * snowSlope * (0.65 + 0.35 * clamp01(0.5 + patch));
      if (snow > 0) out.lerp(SNOW_COLOR, snow * 0.92);
    }

    // Subtle large-scale value variation keeps flat plains from looking flat.
    const shade = 0.92 + 0.08 * clamp01(0.5 + n);
    out.multiplyScalar(shade);
  }

  /** Extra mountain uplift for the distant backdrop (zero inside the playfield). */
  private farHeightAt(x: number, z: number): number {
    const h = this.baseHeightAt(x, z);
    const d = Math.max(Math.abs(x), Math.abs(z));
    const t = smoothstep(2100, FAR_HALF, d);
    if (t <= 0) return h;
    const ridge = this.noise.ridged(x * 0.00082 + 41.7, z * 0.00082 - 23.9, 4);
    const crag = this.noise.ridged(x * 0.0034 - 7.0, z * 0.0034 + 12.0, 3);
    return h + t * (52 + ridge * 138 + crag * 22);
  }

  /**
   * Square annulus from the edge of the 4 km playfield (±2000) out to ±5600.
   * Its inner edge uses the same boundary vertices as the main plane, so there
   * is no seam; four sides with their own winding avoid index headaches.
   * World-space UVs let the annulus share the ground material and detail maps.
   */
  private buildFarRing(): THREE.BufferGeometry {
    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];
    const segs = TERRAIN_SEGMENTS;
    const inner = WORLD_SIZE / 2;
    const row = segs + 1;
    const invWorld = 1 / WORLD_SIZE;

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
          uvs.push(x * invWorld + 0.5, 0.5 - z * invWorld);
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
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    this.paintGeometryColors(geo, null);
    geo.computeBoundingSphere();
    return geo;
  }
}
