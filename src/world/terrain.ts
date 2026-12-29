import * as THREE from 'three';
import type { BiomeId, SurfaceType, WorldSampler } from '../core/types';
import type { RoadBlendQuery, RoadHeightSample } from './roads';

/** World is a square `size × size` centered on the origin (meters). */
const WORLD_SIZE = 6400;
/** Coastal ocean sea level along the southern Tyrrhenian bay & harbor. */
export const SEA_LEVEL = -10.5;
/** Main ground mesh resolution (384² quads keeps 60 fps across 6.4 km). */
const TERRAIN_SEGMENTS = 384;
/** Half extent and radial layer count of the cheap horizon backdrop. */
const FAR_HALF = 8800;
const FAR_LAYERS = 10;

// ---------------------------------------------------------------------------
// Landform tuning
// ---------------------------------------------------------------------------

const NOISE_SEED = 0x5eed1234;
const WARP_AMOUNT = 58;
const WARP_FREQ = 0.00082;

/** Broad rolling ground across the whole peninsula. */
const ROLLING_AMP = 22;
const ROLLING_FREQ = 0.00078;

/** Mid-scale hills, masked away from the center so the harbor stays calm. */
const HILL_AMP = 38;
const HILL_FREQ = 0.00046;
const HILL_MASK_IN = 340;
const HILL_MASK_OUT = 2150;

/** Fine ground detail; damped on the outer highway shelf. */
const DETAIL_MID_AMP = 4.2;
const DETAIL_MID_FREQ = 0.0036;
const DETAIL_FINE_AMP = 0.9;
const DETAIL_FINE_FREQ = 0.015;

/** Quiet shelf under the outer coastal corniche ring. */
const SHELF_IN = 1880;
const SHELF_FULL = 2060;
const SHELF_FADE = 2240;
const SHELF_OUT = 2380;

/**
 * NW Amalfi Limestone Massif (Ravello Alpine Switchbacks wrap around its flanks).
 */
const MASSIF_X = -1120;
const MASSIF_Z = -720;
const MASSIF_SX = 420;
const MASSIF_SZ = 460;
const MASSIF_FREQ = 0.00175;
const MASSIF_CRAG_FREQ = 0.0052;
const MASSIF_BASE = 72;
const MASSIF_RIDGE = 175;
const MASSIF_CRAG = 44;

/** Secondary dramatic limestone pinnacle NW of the switchbacks. */
const RIDGE_X = -2220;
const RIDGE_Z = -1480;
const RIDGE_SX = 410;
const RIDGE_SZ = 470;
const RIDGE_FREQ = 0.0024;
const RIDGE_BASE = 54;
const RIDGE_AMP = 132;

/** NE Red-Rock & Terracotta Canyon stepped mesa. */
const MESA_X = 1140;
const MESA_Z = -680;
const MESA_SX = 360;
const MESA_SZ = 320;

/** Central terraced cliffside plateau for the Positano-inspired harbor village. */
const TOWN_X = 0;
const TOWN_Z = 380;
const TOWN_PLATEAU_AMP = 18;
const TOWN_PLATEAU_IN = 320;
const TOWN_PLATEAU_OUT = 780;

/** Outer rim mountain range enclosing north, west, and east flanks (natural walls). */
const MOUNTAIN_IN = 2360;
const MOUNTAIN_FULL = 3220;
const MOUNTAIN_BASE = 96;
const MOUNTAIN_RIDGE = 165;
const MOUNTAIN_CRAG = 44;
const MOUNTAIN_FREQ = 0.00135;
const MOUNTAIN_CRAG_FREQ = 0.0049;
const RIM_START = 2850;
const RIM_LIFT = 42;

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
const GRASS_DARK = new THREE.Color(0x315029);
const GRASS_LIGHT = new THREE.Color(0x7d924f);
const GRASS_LUSH = new THREE.Color(0x2d5e2b);
const LIMESTONE_LIGHT = new THREE.Color(0xd2c8b6);
const LIMESTONE_DARK = new THREE.Color(0x9a9080);
const GRASS_DRY = new THREE.Color(0xa39a5e);
const GRASS_DRY_DEEP = new THREE.Color(0x8d844d);
const DIRT_COLOR = new THREE.Color(0x8a7350);
const DIRT_LIGHT = new THREE.Color(0xa89068);
const DUST_COLOR = new THREE.Color(0x9b8d6c);
const SAND_COLOR = new THREE.Color(0xcbbd93);
const SAND_GOLDEN = new THREE.Color(0xdcb87e);
const CANYON_SAND = new THREE.Color(0x9b8f6a);
const CANYON_STRATA_A = new THREE.Color(0x877c60);
const CANYON_STRATA_B = new THREE.Color(0xa99c7a);
const CANYON_DUST = new THREE.Color(0x9a8a68);
const ALPINE_SLATE = new THREE.Color(0x6f7266);
const ALPINE_MOSS = new THREE.Color(0x465a40);
const ROCK_DARK = new THREE.Color(0x5d5a54);
const ROCK_LIGHT = new THREE.Color(0x9a958a);
const ROCK_WARM = new THREE.Color(0x8a7a64);
const SNOW_COLOR = new THREE.Color(0xc7c0ab);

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
  readonly seaLevel = SEA_LEVEL;
  readonly group = new THREE.Group();

  private readonly noise = new SeededSimplex(NOISE_SEED);
  private readonly groundGeo: THREE.PlaneGeometry;
  private readonly groundMat: THREE.MeshStandardMaterial;
  private readonly farGeo: THREE.BufferGeometry;
  private readonly oceanMesh: THREE.Mesh;
  private readonly oceanMat: THREE.ShaderMaterial;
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

    // Extended Mediterranean Tyrrhenian Sea covering the sweeping southern bay & horizon.
    const oceanGeo = new THREE.PlaneGeometry(18800, 9600, 1, 1);
    oceanGeo.rotateX(-Math.PI / 2);
    this.oceanMat = new THREE.ShaderMaterial({
      name: 'coastal-ocean',
      transparent: true,
      depthWrite: false,
      uniforms: {
        uTime: { value: 0 },
        uNight: { value: 0 },
        uFogColor: { value: new THREE.Color(0x9bc4e8) },
        uFogDensity: { value: 0.00018 },
      },
      vertexShader: /* glsl */ `
        varying vec3 vWorld;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorld = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform float uNight;
        uniform vec3 uFogColor;
        uniform float uFogDensity;
        varying vec3 vWorld;

        float wave(vec2 p, float t) {
          float w = sin(p.x * 0.036 + t * 0.85) * 0.45;
          w += sin(p.y * 0.052 - t * 0.62 + p.x * 0.015) * 0.35;
          w += sin((p.x - p.y) * 0.078 + t * 1.15) * 0.2;
          return w;
        }

        void main() {
          vec2 p = vWorld.xz;
          // Recessed central Amalfi bay so the suspension bridge crosses deep turquoise sea
          float bayIndent = -340.0 * exp(-(p.x * p.x) / (2.0 * 780.0 * 780.0));
          float coastLine = 1140.0 + bayIndent + 185.0 * sin(p.x * 0.00095 + 0.4);
          float distOut = max(0.0, p.y - coastLine);
          float shallow = 1.0 - smoothstep(0.0, 320.0, distOut);
          float w1 = wave(p, uTime);
          float w2 = wave(p * 2.1 + vec2(31.4, -17.2), uTime * 1.32);
          float ripple = (w1 + w2 * 0.5) * 0.5 + 0.5;

          vec3 dayShallow = vec3(0.07, 0.62, 0.68);
          vec3 dayMid = vec3(0.04, 0.38, 0.56);
          vec3 dayDeep = vec3(0.025, 0.17, 0.38);
          vec3 nightShallow = vec3(0.014, 0.075, 0.12);
          vec3 nightDeep = vec3(0.006, 0.028, 0.065);

          vec3 dayCol = mix(dayDeep, mix(dayMid, dayShallow, shallow), smoothstep(0.0, 0.85, shallow));
          vec3 nightCol = mix(nightDeep, nightShallow, shallow);
          vec3 col = mix(dayCol, nightCol, uNight);

          // Crisp sunlit Mediterranean shimmer across wave crests
          float glint = pow(clamp(ripple, 0.0, 1.0), 9.0) * (0.34 * (1.0 - uNight * 0.8));
          col += vec3(0.96, 0.99, 1.0) * glint;

          // Multi-band coastal surf foam wrapping the bay cliffs
          float foamBand = 1.0 - smoothstep(0.0, 58.0, abs(distOut - 22.0));
          float foamNoise = smoothstep(0.42, 0.84, sin(p.x * 0.07 + p.y * 0.065 - uTime * 1.7) * 0.5 + 0.5);
          col = mix(col, mix(vec3(0.94, 0.97, 0.99), vec3(0.28, 0.34, 0.42), uNight), foamBand * foamNoise * 0.52);

          float dist = length(vWorld - cameraPosition);
          float fogFactor = 1.0 - exp(-pow(dist * uFogDensity, 2.0));
          col = mix(col, uFogColor, clamp(fogFactor, 0.0, 1.0));

          float alpha = mix(0.86, 0.98, smoothstep(0.0, 160.0, distOut));
          gl_FragColor = vec4(col, alpha);
        }
      `,
    });
    this.oceanMesh = new THREE.Mesh(oceanGeo, this.oceanMat);
    this.oceanMesh.name = 'coastal-ocean';
    this.oceanMesh.position.set(0, SEA_LEVEL, 5560);
    this.oceanMesh.renderOrder = -1;
    this.group.add(this.oceanMesh);

    scene.add(this.group);
  }

  /** Animate ocean ripples and match atmospheric fog/day-night lighting. */
  update(dt: number, nightFactor = 0, fogColor?: THREE.Color): void {
    this.oceanMat.uniforms.uTime.value += dt;
    this.oceanMat.uniforms.uNight.value = nightFactor;
    if (fogColor) this.oceanMat.uniforms.uFogColor.value.copy(fogColor);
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

    // North-East Red-Rock Canyon flat-topped sandstone mesa (stepped terraces).
    const csx = x - MESA_X;
    const csz = z - MESA_Z;
    const mesaDist = Math.hypot(csx / MESA_SX, csz / MESA_SZ);
    if (mesaDist < 1.35) {
      const mesaRaw = clamp01(1 - smoothstep(0.45, 1.25, mesaDist + 0.14 * n.fbm(wx * 0.004, wz * 0.004, 2)));
      // Stepped plateau profile creates iconic desert canyon ledges
      const terrace = Math.min(1, mesaRaw * 1.45);
      const stepped = Math.floor(terrace * 3) / 3 + smoothstep(0.25, 0.75, (terrace * 3) % 1) / 3;
      h += stepped * 48 * (1 - 0.65 * shelf);
    }

    // Eastern cliff promontory overlooking the lighthouse headland & bay.
    const b1 = x - 1780;
    const b2 = z - 980;
    h += 28 * Math.exp(-(b1 * b1 + b2 * b2) / (2 * 440 * 440));

    // Medium and fine rolling detail (eased on the highway shelf).
    const detail =
      DETAIL_MID_AMP * n.fbm(wx * DETAIL_MID_FREQ + 7.0, wz * DETAIL_MID_FREQ - 3.0, 3) +
      DETAIL_FINE_AMP * n.fbm(wx * DETAIL_FINE_FREQ, wz * DETAIL_FINE_FREQ, 2);
    h += detail * (1 - 0.8 * shelf);

    // Sweeping Amalfi sea bay carving deeply IN around x=0 so the Bay Suspension Bridge
    // arcs over ~1.6 km of deep turquoise Tyrrhenian water while cliffside headlands frame it.
    const bayIndent = -360 * Math.exp(-(x * x) / (2 * 780 * 780));
    const coastLine = 1140 + bayIndent + 185 * Math.sin(x * 0.00095 + 0.4);
    const seaBlend = smoothstep(coastLine - 125, coastLine + 175, z);
    if (seaBlend > 0) {
      const targetBed = SEA_LEVEL - 16;
      h = h * (1 - seaBlend) + targetBed * seaBlend;
    }

    // Hold the West & East bridge abutment headlands firmly above sea level.
    const westHead = Math.exp(-(((x + 1280) ** 2) / (2 * 420 ** 2) + ((z - 1280) ** 2) / (2 * 260 ** 2)));
    const eastHead = Math.exp(-(((x - 1340) ** 2) / (2 * 440 ** 2) + ((z - 1240) ** 2) / (2 * 260 ** 2)));
    const abutment = Math.max(westHead, eastHead);
    if (abutment > 0.05 && h < 14) {
      h += (14 - h) * smoothstep(0.05, 0.72, abutment);
    }

    // Outer rim mountain range (north, west, east) — suppressed cleanly over the southern sea!
    const oceanOpen = smoothstep(1050, 1520, z);
    const mountain = smoothstep(MOUNTAIN_IN, MOUNTAIN_FULL, r) * (1 - oceanOpen);
    if (mountain > 0) {
      const ridge = n.ridged(wx * MOUNTAIN_FREQ + 5.0, wz * MOUNTAIN_FREQ - 9.0, 4);
      const crag = n.ridged(wx * MOUNTAIN_CRAG_FREQ - 2.0, wz * MOUNTAIN_CRAG_FREQ + 7.0, 3);
      h += mountain * (MOUNTAIN_BASE + ridge * MOUNTAIN_RIDGE + crag * MOUNTAIN_CRAG);
    }
    h += smoothstep(RIM_START, MOUNTAIN_FULL, r) * RIM_LIFT * (1 - oceanOpen);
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
    const biome = this.biomeAt(x, z);
    if (biome === 'canyon' && slope > 0.14) return 'dirt';
    return 'grass';
  }

  /**
   * Geographic biome region across the 6.4 km² Amalfi peninsula:
   */
  biomeAt(x: number, z: number): BiomeId {
    const r = Math.hypot(x, z);
    if (r > 1950 && r < 2360) return 'highway';
    const td = Math.hypot(x - TOWN_X, z - TOWN_Z);
    if (td < 520) return 'town';
    if (x > 460 && z < 260) return 'canyon';
    if (x < -460 && z < 340) return 'alpine';
    if (z > 820) return 'coast';
    return 'valley';
  }

  /** Release the ground mesh, far ring, material and textures. */
  dispose(): void {
    this.group.removeFromParent();
    this.groundGeo.dispose();
    this.farGeo.dispose();
    this.oceanMesh.geometry.dispose();
    this.oceanMat.dispose();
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
      if (this.roadNearActive && this.roadNear.isBridge) {
        // Keep the visual seabed deep underwater below the suspension bridge span!
        roadDist[i] = Number.POSITIVE_INFINITY;
        pos.setY(i, this.baseHeightAt(x, z));
      } else if (this.roadNearActive) {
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

    // Low basins & southern coast: golden sunlit dunes.
    const coastFactor = smoothstep(520, 1080, z) * smoothstep(-280, 420, x + 220);
    const sand = Math.max(1 - smoothstep(-11, -6.5, y), coastFactor * 0.55);
    if (sand > 0) {
      out.lerp(SAND_COLOR, sand * 0.5);
      out.lerp(SAND_GOLDEN, sand * (0.42 + coastFactor * 0.45));
    }

    // East / NE inland valley (Tramonti / Valle delle Ferriere): dry-stone
    // terraces, chestnut groves and muted limestone scree.
    const canyonMask =
      smoothstep(180, 560, x + n * 160) *
      (1 - smoothstep(-40, 320, z + patch * 140));
    if (canyonMask > 0.001) {
      const strataBand = clamp01(0.5 + 0.5 * Math.sin(y * 0.22 + n * 3.8 + macro * 4.5));
      this.rockScratch.copy(CANYON_STRATA_A).lerp(CANYON_STRATA_B, strataBand);
      out.lerp(CANYON_SAND, canyonMask * 0.65);
      out.lerp(this.rockScratch, canyonMask * clamp01(0.3 + slope * 2.1));
      if (roadDist < 14) {
        const cDust = 1 - smoothstep(2.0, 14, roadDist);
        out.lerp(CANYON_DUST, canyonMask * cDust * 0.45);
      }
    }

    // West / NW Monti Lattari highlands tint (beech forest & limestone karst).
    const alpineMask =
      smoothstep(-220, -680, x + n * 130) *
      (1 - smoothstep(140, 480, z + macro * 120));
    if (alpineMask > 0.001) {
      out.lerp(ALPINE_MOSS, alpineMask * 0.42);
      const alpineCliff = smoothstep(0.11, 0.28, slope);
      out.lerp(ALPINE_SLATE, alpineMask * alpineCliff * 0.62);
    }

    // Slopes: blend pale stratified Amalfi limestone cliff rock on steep faces
    // with warm Mediterranean earth on gentler banks.
    const dirt = smoothstep(0.055, 0.17, slope);
    if (dirt > 0) {
      const dirtCol = canyonMask > 0.35 ? CANYON_DUST : DIRT_COLOR;
      out.lerp(dirtCol, dirt * (0.58 + 0.18 * dry) * (1 - alpineMask * 0.45));
    }
    const limestoneCliff = smoothstep(0.125, 0.30, slope) * (1 - canyonMask * 0.78);
    if (limestoneCliff > 0.005) {
      const limeBand = clamp01(0.5 + 0.5 * Math.sin(y * 0.34 + n * 4.2 + macro * 3.1));
      this.rockScratch.copy(LIMESTONE_DARK).lerp(LIMESTONE_LIGHT, limeBand);
      out.lerp(this.rockScratch, limestoneCliff * 0.88);
    }

    // Worn dirt/gravel verge just outside the shoulder.
    if (roadDist < 5.6) {
      const verge = 1 - smoothstep(1.6, 5.6, roadDist);
      if (verge > 0) out.lerp(canyonMask > 0.4 ? CANYON_DUST : DIRT_LIGHT, verge * 0.72);
      const dust = 1 - smoothstep(2.4, 12, roadDist);
      if (dust > 0) out.lerp(DUST_COLOR, dust * 0.16);
    }

    // Very-low-frequency warm/cool tint for mid-distance interest.
    const warm = macro * 0.04;
    out.r = clamp01(out.r * (1 + warm));
    out.g = clamp01(out.g * (1 + warm * 0.2));
    out.b = clamp01(out.b * (1 - warm));

    // High ground and steep faces: exposed rock, with strata bands.
    const high = smoothstep(66, 122, y + n * 10);
    const steep = smoothstep(0.17, 0.34, slope);
    const rock = clamp01(Math.max(high * 0.95, steep));
    if (rock > 0) {
      const strata = clamp01(0.5 + 0.5 * Math.sin(y * 0.095 + n * 4.2 + macro * 5.5));
      if (canyonMask > 0.45) {
        this.rockScratch.copy(CANYON_STRATA_A).lerp(CANYON_STRATA_B, strata);
      } else if (alpineMask > 0.45) {
        this.rockScratch.copy(ALPINE_SLATE).lerp(ROCK_LIGHT, strata * 0.75);
      } else {
        this.rockScratch.copy(ROCK_DARK).lerp(ROCK_LIGHT, strata);
        this.rockScratch.lerp(ROCK_WARM, clamp01(0.25 + macro * 0.35));
      }
      out.lerp(this.rockScratch, rock);
    }

    // Pale weathered karst caps on the highest Monti Lattari ridges (soft
    // limestone, never snow): the Amalfi Coast has no snowline.
    const snowBase = 150 - alpineMask * 34;
    const snowLine = snowBase + n * 12 + macro * 10;
    const peak = smoothstep(snowLine, snowLine + 26, y);
    if (peak > 0 && canyonMask < 0.35) {
      const snowSlope = 1 - smoothstep(0.24, 0.44, slope);
      const snow = peak * snowSlope * (0.62 + 0.32 * clamp01(0.5 + patch));
      if (snow > 0) out.lerp(SNOW_COLOR, snow * 0.55);
    }

    // Subtle large-scale value variation keeps flat plains from looking flat.
    const shade = 0.92 + 0.08 * clamp01(0.5 + n);
    out.multiplyScalar(shade);
  }

  /** Extra mountain uplift for the distant backdrop (zero inside the playfield, ocean on south). */
  private farHeightAt(x: number, z: number): number {
    const h = this.baseHeightAt(x, z);
    const oceanOpen = smoothstep(1150, 1750, z);
    if (oceanOpen > 0.99) return SEA_LEVEL - 16;
    const d = Math.max(Math.abs(x), Math.abs(z));
    const t = smoothstep(3250, FAR_HALF, d) * (1 - oceanOpen);
    if (t <= 0) return h;
    const ridge = this.noise.ridged(x * 0.00058 + 41.7, z * 0.00058 - 23.9, 4);
    const crag = this.noise.ridged(x * 0.0024 - 7.0, z * 0.0024 + 12.0, 3);
    return h + t * (72 + ridge * 195 + crag * 28);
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
