import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type {
  Collider,
  ColliderKind,
  ColliderShapeKind,
  ColliderTag,
  ColliderWorld,
  RoadQuery,
  RoadSpline,
  WorldSampler,
} from '../core/types';
import {
  colliderBounds,
  colliderCircleContact,
  colliderPointDistance,
  segmentColliderDistance,
  sweepCircleCollider,
  type Bounds2D,
  type CircleContact,
  type SweepHit,
} from '../shared/collision';
import { environmentState, registerWorldTick, type EnvironmentState } from './sky';
import type { Roads } from './roads';
import { isBridgeCoord } from './roads';
import { SEA_LEVEL } from './terrain';

/**
 * World dressing: layered instanced forests and shrubs, boulder outcrops,
 * a proper town (varied houses/shops/mid-rises, plaza with fountain, town hall
 * with clock tower, church, gas station, water tower), guardrails, power lines,
 * highway gantries, billboards, wind turbines, radio mast and a spatial hash
 * of accurate colliders.
 *
 * Everything is deterministic (mulberry32 seeds) and built once at startup.
 * Night lighting (window/neon emissives + a pool of street PointLights) is
 * driven through the shared tick registered with `sky.ts`, so `main.ts` needs
 * no extra wiring. `queryNear` is allocation-free apart from pushing collider
 * refs into `out`.
 */

const CELL_SIZE = 24;
const CELL_OFFSET = 512;
const CELL_STRIDE = 2048;

const WORLD_MARGIN = 55;

const TREE_TARGET = 3400;
const TREE_MAX_ATTEMPTS = 36000;
const TREE_ROAD_CLEARANCE = 8.5;
const TREE_MAX_SLOPE_NORMAL_Y = 0.74;

const BUSH_TARGET = 900;
const BUSH_MAX_ATTEMPTS = 7000;

/* Roadside ground detail. Tufts are solid low-poly blades (no alpha cards),
 * matching the faceted art direction and costing no transparency sorting. */
const GRASS_TARGET = 9000;
const GRASS_STEP = 2.4;
const FLOWER_TARGET = 1600;
const HAY_TARGET = 26;

const ROCK_TARGET = 540;
const ROCK_MAX_ATTEMPTS = 5000;
const ROCK_ROAD_CLEARANCE = 5.5;

const POST_SPACING = 32;
const POST_LATERAL_OFFSET = 1.25;

const TOWN_MIN_BUILDINGS = 40;
const TOWN_MAX_BUILDINGS = 72;
const TOWN_CLEARANCE = 18;
const TOWN_LIGHT_SPACING = 31;
const TOWN_LIGHT_LATERAL = 3.55;

const POOL_LIGHT_COUNT = 6;
const POOL_LIGHT_INTENSITY = 24;
const POOL_LIGHT_DISTANCE = 26;

const SEED_TREES = 0x51ed2701;
const SEED_ROCKS = 0x9e3779b9;
const SEED_POSTS = 0x3c6ef372;
const SEED_TOWN = 0x7f4a7c15;
const SEED_LIGHTS = 0x2545f491;
const SEED_FACADE = 0x6a09e667;
const SEED_BOUNDARY = 0x9e3779b1;

/* Visible world boundary barrier ring (schema v2). The concrete barrier's
 * inner face sits exactly at ±BOUNDARY_LIMIT; boulder cliffs stack behind it.
 * Matching thin capsule colliders run along the inner face so boundary
 * contacts carry real inward normals instead of the old invisible center
 * clamp. PLAYABLE_HALF keeps resets/teleports just inside the visible wall. */
const BOUNDARY_LIMIT = 3060;
const BOUNDARY_TUBE = 0.05;
const BOUNDARY_PLAYABLE_HALF = BOUNDARY_LIMIT - 1.2;

/* Guardrail (static road furniture) tuning. */
const GUARDRAIL_STEP = 6;
const GUARDRAIL_LATERAL = 2.3;
const GUARDRAIL_TUBE = 0.05;

// ---------------------------------------------------------------------------
// Deterministic RNG / noise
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

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function hash01(x: number, y: number, z: number): number {
  const s = Math.sin(x * 12.9898 + y * 78.233 + z * 37.719) * 43758.5453;
  return s - Math.floor(s);
}

function cellKey(ix: number, iz: number): number {
  return (ix + CELL_OFFSET) * CELL_STRIDE + (iz + CELL_OFFSET);
}

// ---------------------------------------------------------------------------
// Geometry helpers
// ---------------------------------------------------------------------------

type ColoredPart = [THREE.BufferGeometry, number, number?];

function toNonIndexed(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  if (!geo.index) return geo;
  const out = geo.toNonIndexed();
  geo.dispose();
  return out;
}

/** Bake a flat vertex colour into a geometry (drops UVs so merges line up). */
function colorize(geo: THREE.BufferGeometry, hex: number, jitter = 0): THREE.BufferGeometry {
  const g = toNonIndexed(geo);
  g.deleteAttribute('uv');
  const pos = g.getAttribute('position') as THREE.BufferAttribute;
  const count = pos.count;
  const colors = new Float32Array(count * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < count; i++) {
    let k = 1;
    if (jitter > 0) {
      k = 1 + (hash01(pos.getX(i), pos.getY(i), pos.getZ(i)) - 0.5) * jitter;
    }
    colors[i * 3] = c.r * k;
    colors[i * 3 + 1] = c.g * k;
    colors[i * 3 + 2] = c.b * k;
  }
  g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return g;
}

function mergeColored(parts: ColoredPart[]): THREE.BufferGeometry {
  if (parts.length === 0) throw new Error('PropSystem: empty colored merge');
  const geos = parts.map(([src, hex, jitter]) => colorize(src, hex, jitter ?? 0));
  const merged = mergeGeometries(geos, false);
  for (const g of geos) g.dispose();
  if (!merged) throw new Error('PropSystem: colored merge failed');
  merged.computeBoundingSphere();
  return merged;
}

function mergeIndexed(geos: THREE.BufferGeometry[]): THREE.BufferGeometry | null {
  if (geos.length === 0) return null;
  const merged = mergeGeometries(geos, false);
  for (const g of geos) g.dispose();
  if (merged) merged.computeBoundingSphere();
  return merged;
}

function mergePlain(geos: THREE.BufferGeometry[]): THREE.BufferGeometry | null {
  if (geos.length === 0) return null;
  const nonIdx = geos.map((g) => toNonIndexed(g));
  const merged = mergeGeometries(nonIdx, false);
  for (const g of nonIdx) g.dispose();
  if (merged) merged.computeBoundingSphere();
  return merged;
}

function makeBoxPart(
  w: number,
  h: number,
  d: number,
  x: number,
  y: number,
  z: number,
  hex: number,
  ry = 0,
  rx = 0,
): ColoredPart {
  const g = new THREE.BoxGeometry(w, h, d);
  if (rx !== 0) g.rotateX(rx);
  if (ry !== 0) g.rotateY(ry);
  g.translate(x, y, z);
  return [g, hex];
}

function makeCylPart(
  rTop: number,
  rBottom: number,
  h: number,
  seg: number,
  x: number,
  y: number,
  z: number,
  hex: number,
  rx = 0,
  rz = 0,
): ColoredPart {
  const g = new THREE.CylinderGeometry(rTop, rBottom, h, seg, 1);
  if (rx !== 0) g.rotateX(rx);
  if (rz !== 0) g.rotateZ(rz);
  g.translate(x, y, z);
  return [g, hex];
}

function cylinderBetween(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  rBottom: number,
  rTop: number,
  seg: number,
  hex: number,
): ColoredPart {
  const dx = bx - ax;
  const dy = by - ay;
  const dz = bz - az;
  const len = Math.max(0.001, Math.hypot(dx, dy, dz));
  const g = new THREE.CylinderGeometry(rTop, rBottom, len, seg, 1);
  g.translate(0, len * 0.5, 0);
  const q = new THREE.Quaternion().setFromUnitVectors(
    new THREE.Vector3(0, 1, 0),
    new THREE.Vector3(dx / len, dy / len, dz / len),
  );
  const m = new THREE.Matrix4().makeRotationFromQuaternion(q);
  m.setPosition(ax, ay, az);
  g.applyMatrix4(m);
  return [g, hex];
}

function makeCanvas(w: number, h: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('PropSystem: 2D canvas context unavailable');
  return { canvas, ctx };
}

function canvasTexture(canvas: HTMLCanvasElement, repeat = false, anisotropy = 8): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  if (repeat) {
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
  }
  tex.anisotropy = anisotropy;
  tex.needsUpdate = true;
  return tex;
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rr = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.closePath();
}

interface UVRect {
  u0: number;
  v0: number;
  u1: number;
  v1: number;
}

function uvRectFromPixels(
  x: number,
  y: number,
  w: number,
  h: number,
  texW: number,
  texH: number,
): UVRect {
  return {
    u0: x / texW,
    v0: 1 - (y + h) / texH,
    u1: (x + w) / texW,
    v1: 1 - y / texH,
  };
}

/** A +Z-facing quad with a UV window into an atlas. */
function makeSignQuad(w: number, h: number, rect: UVRect): THREE.BufferGeometry {
  const hw = w * 0.5;
  const hh = h * 0.5;
  const positions = new Float32Array([
    -hw, -hh, 0, hw, -hh, 0, hw, hh, 0,
    -hw, -hh, 0, hw, hh, 0, -hw, hh, 0,
  ]);
  const uvs = new Float32Array([
    rect.u0, rect.v0, rect.u1, rect.v0, rect.u1, rect.v1,
    rect.u0, rect.v0, rect.u1, rect.v1, rect.u0, rect.v1,
  ]);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.computeVertexNormals();
  return geo;
}

// ---------------------------------------------------------------------------
// Procedural facade textures
// ---------------------------------------------------------------------------

interface FacadePalette {
  wall: string;
  shade: string;
  trim: string;
  shutter: string;
  lit: string;
  shutters: boolean;
}

const FACADE_PALETTES: FacadePalette[] = [
  { wall: '#b89a7a', shade: '#96795c', trim: '#3a2f26', shutter: '#5d6b52', lit: '#ffcf8a', shutters: true },
  { wall: '#a66c54', shade: '#855442', trim: '#33241d', shutter: '#3f4a3a', lit: '#ffc27a', shutters: false },
  { wall: '#8d99a6', shade: '#727e8b', trim: '#262d36', shutter: '#2f3a46', lit: '#ffd79a', shutters: false },
  { wall: '#c8b48e', shade: '#a5916c', trim: '#3d3423', shutter: '#6b5a3f', lit: '#ffe0a0', shutters: true },
  { wall: '#7f8f84', shade: '#66766c', trim: '#232b26', shutter: '#3e4a40', lit: '#ffd28c', shutters: true },
  { wall: '#9e5a4a', shade: '#7e4438', trim: '#2e1e1a', shutter: '#3a2a24', lit: '#ffca80', shutters: false },
];

/**
 * One bay x one floor tile (256²). The albedo shows dark reflective glass by
 * day; the emissive map lights a random subset warm at night. Geometry UVs
 * repeat this at ~6.6 m x ~6.2 m so floors line up on every building.
 */
function makeFacadeTexture(
  palette: FacadePalette,
  variant: number,
  emissive: boolean,
  seed: number,
): THREE.CanvasTexture {
  const size = 256;
  const { canvas, ctx } = makeCanvas(size, size);
  const rng = mulberry32(seed);

  const wide = variant === 1;
  const wx = wide ? 48 : 62;
  const wy = wide ? 54 : 40;
  const ww = wide ? 160 : 132;
  const wh = wide ? 128 : 150;

  ctx.fillStyle = emissive ? '#000000' : palette.wall;
  ctx.fillRect(0, 0, size, size);

  if (!emissive) {
    // Wall grain / weathering.
    for (let i = 0; i < 340; i++) {
      const a = 0.02 + rng() * 0.05;
      ctx.fillStyle = rng() < 0.5 ? `rgba(0,0,0,${a})` : `rgba(255,255,255,${a * 0.7})`;
      const s = 1 + rng() * 5;
      ctx.fillRect(rng() * size, rng() * size, s, s * (0.4 + rng()));
    }
    // Floor cornice + plinth.
    ctx.fillStyle = palette.shade;
    ctx.fillRect(0, 0, size, 11);
    ctx.fillStyle = 'rgba(0,0,0,0.18)';
    ctx.fillRect(0, 11, size, 3);
    ctx.fillRect(0, size - 9, size, 9);

    if (palette.shutters) {
      ctx.fillStyle = palette.shutter;
      ctx.fillRect(wx - 30, wy + 2, 22, wh - 4);
      ctx.fillRect(wx + ww + 8, wy + 2, 22, wh - 4);
      ctx.strokeStyle = 'rgba(0,0,0,0.28)';
      ctx.lineWidth = 2;
      for (let y = wy + 8; y < wy + wh - 4; y += 10) {
        ctx.beginPath();
        ctx.moveTo(wx - 28, y);
        ctx.lineTo(wx - 10, y);
        ctx.moveTo(wx + ww + 10, y);
        ctx.lineTo(wx + ww + 28, y);
        ctx.stroke();
      }
    }

    // Frame + lintel + sill.
    ctx.fillStyle = palette.trim;
    ctx.fillRect(wx - 9, wy - 9, ww + 18, wh + 18);
    ctx.fillStyle = 'rgba(255,255,255,0.09)';
    ctx.fillRect(wx - 9, wy - 9, ww + 18, 3);
    ctx.fillStyle = palette.shade;
    ctx.fillRect(wx - 13, wy + wh + 9, ww + 26, 7);

    // Glass: cool sky reflection by day.
    const grad = ctx.createLinearGradient(0, wy, 0, wy + wh);
    grad.addColorStop(0, '#8ea9c0');
    grad.addColorStop(0.45, '#5a7186');
    grad.addColorStop(1, '#263544');
    ctx.fillStyle = grad;
    ctx.fillRect(wx, wy, ww, wh);

    // Reflection streak.
    ctx.fillStyle = 'rgba(255,255,255,0.14)';
    ctx.beginPath();
    ctx.moveTo(wx + ww * 0.12, wy + wh);
    ctx.lineTo(wx + ww * 0.48, wy);
    ctx.lineTo(wx + ww * 0.66, wy);
    ctx.lineTo(wx + ww * 0.3, wy + wh);
    ctx.closePath();
    ctx.fill();

    // Mullions.
    ctx.fillStyle = palette.trim;
    ctx.fillRect(wx + ww * 0.5 - 3, wy, 6, wh);
    ctx.fillRect(wx, wy + wh * 0.42 - 3, ww, 6);
    ctx.fillStyle = 'rgba(0,0,0,0.24)';
    ctx.fillRect(wx, wy, ww, 12);
  } else {
    const lit = rng() < 0.66;
    if (lit) {
      const grad = ctx.createLinearGradient(0, wy, 0, wy + wh);
      grad.addColorStop(0, '#fff3cf');
      grad.addColorStop(0.55, palette.lit);
      grad.addColorStop(1, '#e07a2e');
      ctx.fillStyle = grad;
      ctx.fillRect(wx, wy, ww, wh);

      // Curtains / blinds break up the repeat.
      if (rng() < 0.4) {
        ctx.fillStyle = 'rgba(30,18,8,0.35)';
        ctx.fillRect(wx, wy, ww, wh * (0.18 + rng() * 0.3));
      }
      ctx.fillStyle = '#1a120b';
      ctx.fillRect(wx + ww * 0.5 - 2, wy, 4, wh);
      ctx.fillRect(wx, wy + wh * 0.42 - 2, ww, 4);
      // Window frame silhouette.
      ctx.strokeStyle = '#120d08';
      ctx.lineWidth = 8;
      ctx.strokeRect(wx - 2, wy - 2, ww + 4, wh + 4);
    }
  }

  return canvasTexture(canvas, true, 8);
}
// ---------------------------------------------------------------------------
// Road-sign atlas, shop-sign atlas and unique billboard / landmark textures
// ---------------------------------------------------------------------------

interface SignAtlas {
  texture: THREE.CanvasTexture;
  city: UVRect;
  pass: UVRect;
  town: UVRect;
  welcome: UVRect;
  fuel: UVRect;
  speed90: UVRect;
  speed60: UVRect;
}

function drawArrowRight(ctx: CanvasRenderingContext2D, cx: number, cy: number, s: number): void {
  ctx.beginPath();
  ctx.moveTo(cx - s, cy);
  ctx.lineTo(cx + s * 0.35, cy);
  ctx.lineTo(cx + s * 0.35, cy - s * 0.55);
  ctx.lineTo(cx + s, cy);
  ctx.lineTo(cx + s * 0.35, cy + s * 0.55);
  ctx.lineTo(cx + s * 0.35, cy);
  ctx.stroke();
}

function drawArrowUp(ctx: CanvasRenderingContext2D, cx: number, cy: number, s: number): void {
  ctx.beginPath();
  ctx.moveTo(cx, cy + s);
  ctx.lineTo(cx, cy - s * 0.3);
  ctx.moveTo(cx - s * 0.55, cy + s * 0.15);
  ctx.lineTo(cx, cy - s);
  ctx.lineTo(cx + s * 0.55, cy + s * 0.15);
  ctx.stroke();
}

function makeSignAtlas(): SignAtlas {
  const S = 1024;
  const { canvas, ctx } = makeCanvas(S, S);
  ctx.fillStyle = '#101418';
  ctx.fillRect(0, 0, S, S);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';

  const greenBoard = (x: number, y: number, w: number, h: number): void => {
    ctx.fillStyle = '#0c5a3c';
    roundRect(ctx, x, y, w, h, 18);
    ctx.fill();
    ctx.strokeStyle = '#f2f5ee';
    ctx.lineWidth = 7;
    roundRect(ctx, x + 9, y + 9, w - 18, h - 18, 12);
    ctx.stroke();
  };

  // A: HORIZON CITY ->
  greenBoard(16, 16, 480, 168);
  ctx.fillStyle = '#f4f7f0';
  ctx.font = 'bold 62px Arial, Helvetica, sans-serif';
  ctx.fillText('HORIZON CITY', 236, 86);
  ctx.strokeStyle = '#f4f7f0';
  ctx.lineWidth = 12;
  ctx.lineCap = 'round';
  drawArrowRight(ctx, 420, 124, 32);

  // B: MOUNTAIN PASS (up arrow)
  greenBoard(16, 200, 480, 168);
  ctx.fillStyle = '#f4f7f0';
  ctx.font = 'bold 56px Arial, Helvetica, sans-serif';
  ctx.fillText('MOUNTAIN PASS', 214, 270);
  drawArrowUp(ctx, 404, 306, 30);

  // C: TOWN CENTRE 2 km
  greenBoard(16, 384, 480, 168);
  ctx.fillStyle = '#f4f7f0';
  ctx.font = 'bold 54px Arial, Helvetica, sans-serif';
  ctx.fillText('TOWN CENTRE', 226, 452);
  ctx.font = 'bold 44px Arial, Helvetica, sans-serif';
  ctx.fillStyle = '#ffd66b';
  ctx.fillText('2 km', 226, 508);

  // G: WELCOME panel
  greenBoard(16, 568, 480, 220);
  ctx.fillStyle = '#f4f7f0';
  ctx.font = 'bold 34px Arial, Helvetica, sans-serif';
  ctx.fillText('WELCOME TO', 256, 632);
  ctx.font = 'bold 64px Arial, Helvetica, sans-serif';
  ctx.fillStyle = '#ffd66b';
  ctx.fillText('HORIZON CITY', 256, 704);
  ctx.font = '24px Arial, Helvetica, sans-serif';
  ctx.fillStyle = '#e8efe6';
  ctx.fillText('POP. 12,480  ·  ELEV. 420 m', 256, 754);

  // D/E: speed limits
  const speed = (x: number, y: number, n: string): void => {
    ctx.fillStyle = '#f4f2ea';
    roundRect(ctx, x, y, 196, 196, 22);
    ctx.fill();
    ctx.strokeStyle = '#1b1e22';
    ctx.lineWidth = 6;
    roundRect(ctx, x + 5, y + 5, 186, 186, 18);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(x + 98, y + 98, 76, 0, Math.PI * 2);
    ctx.strokeStyle = '#c8202a';
    ctx.lineWidth = 20;
    ctx.stroke();
    ctx.fillStyle = '#14171b';
    ctx.font = 'bold 92px Arial, Helvetica, sans-serif';
    ctx.fillText(n, x + 98, y + 104);
  };
  speed(512, 16, '90');
  speed(728, 16, '60');

  // F: Fuel price board
  ctx.fillStyle = '#141b26';
  roundRect(ctx, 512, 232, 492, 230, 18);
  ctx.fill();
  ctx.strokeStyle = '#ffb648';
  ctx.lineWidth = 8;
  roundRect(ctx, 522, 242, 472, 210, 12);
  ctx.stroke();
  ctx.fillStyle = '#ffcf6e';
  ctx.font = 'bold 54px Arial, Helvetica, sans-serif';
  ctx.fillText('HORIZON FUEL', 758, 296);
  ctx.fillStyle = '#f4f7f0';
  ctx.font = 'bold 44px Arial, Helvetica, sans-serif';
  ctx.fillText('REG 1.62   DSL 1.79', 758, 372);
  ctx.font = '26px Arial, Helvetica, sans-serif';
  ctx.fillStyle = '#9fb3c8';
  ctx.fillText('OPEN 24 HOURS · AIR · WASH', 758, 424);

  const tex = canvasTexture(canvas, false, 8);
  return {
    texture: tex,
    city: uvRectFromPixels(16, 16, 480, 168, S, S),
    pass: uvRectFromPixels(16, 200, 480, 168, S, S),
    town: uvRectFromPixels(16, 384, 480, 168, S, S),
    welcome: uvRectFromPixels(16, 568, 480, 220, S, S),
    speed90: uvRectFromPixels(512, 16, 196, 196, S, S),
    speed60: uvRectFromPixels(728, 16, 196, 196, S, S),
    fuel: uvRectFromPixels(512, 232, 492, 230, S, S),
  };
}

const SHOP_NAMES: ReadonlyArray<readonly [string, string]> = [
  ['DINER', '#ff62a8'],
  ['MOTEL', '#5fe6ff'],
  ['CAFE', '#ffd05a'],
  ['BAR', '#ff5fe0'],
  ['AUTO', '#ff9442'],
  ['INN', '#6dff9e'],
  ['SHOP', '#70b0ff'],
  ['FUEL', '#ff6252'],
];

interface ShopAtlas {
  texture: THREE.CanvasTexture;
  rects: UVRect[];
}

function makeShopAtlas(): ShopAtlas {
  const W = 1024;
  const H = 512;
  const { canvas, ctx } = makeCanvas(W, H);
  ctx.fillStyle = '#08090f';
  ctx.fillRect(0, 0, W, H);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const rects: UVRect[] = [];
  for (let i = 0; i < SHOP_NAMES.length; i++) {
    const col = i % 2;
    const row = Math.floor(i / 2);
    const x = col * 512;
    const y = row * 128;
    const [name, color] = SHOP_NAMES[i];
    const bg = ctx.createLinearGradient(x, y, x, y + 128);
    bg.addColorStop(0, '#11131d');
    bg.addColorStop(1, '#05060b');
    ctx.fillStyle = bg;
    ctx.fillRect(x, y, 512, 128);
    ctx.strokeStyle = color;
    ctx.lineWidth = 6;
    ctx.shadowColor = color;
    ctx.shadowBlur = 18;
    roundRect(ctx, x + 10, y + 10, 492, 108, 14);
    ctx.stroke();
    ctx.fillStyle = '#fff6ea';
    ctx.font = 'bold 78px "Trebuchet MS", Arial, sans-serif';
    ctx.shadowBlur = 26;
    ctx.fillText(name, x + 256, y + 68);
    ctx.shadowBlur = 0;
    rects.push(uvRectFromPixels(x + 6, y + 6, 500, 116, W, H));
  }
  return { texture: canvasTexture(canvas, false, 8), rects };
}

function makeBillboardTexture(kind: number): THREE.CanvasTexture {
  const W = 1024;
  const H = 512;
  const { canvas, ctx } = makeCanvas(W, H);
  const rnd = mulberry32(0x51b0 + kind * 97);
  if (kind === 0) {
    // Sunset drive poster.
    const sky = ctx.createLinearGradient(0, 0, 0, H);
    sky.addColorStop(0, '#1a1746');
    sky.addColorStop(0.42, '#8a3a7a');
    sky.addColorStop(0.68, '#ff7350');
    sky.addColorStop(0.86, '#ffc46e');
    sky.addColorStop(1, '#3a2a3e');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, H);
    // Sun.
    const sun = ctx.createRadialGradient(690, 330, 10, 690, 330, 170);
    sun.addColorStop(0, 'rgba(255,244,200,0.95)');
    sun.addColorStop(0.4, 'rgba(255,190,110,0.75)');
    sun.addColorStop(1, 'rgba(255,120,80,0)');
    ctx.fillStyle = sun;
    ctx.fillRect(420, 120, 560, 420);
    ctx.fillStyle = '#ffe9b8';
    ctx.beginPath();
    ctx.arc(690, 318, 74, 0, Math.PI * 2);
    ctx.fill();
    // Ridges.
    ctx.fillStyle = '#2a1e3e';
    for (let layer = 0; layer < 2; layer++) {
      ctx.beginPath();
      ctx.moveTo(0, H);
      const base = 400 + layer * 34;
      for (let x = 0; x <= W; x += 24) {
        const y =
          base +
          Math.sin(x * 0.008 + layer * 2.1) * 26 +
          Math.sin(x * 0.021 + layer) * 12 * (0.5 + rnd());
        ctx.lineTo(x, y);
      }
      ctx.lineTo(W, H);
      ctx.closePath();
      ctx.fillStyle = layer === 0 ? '#402a52' : '#231a36';
      ctx.fill();
    }
    // Road.
    ctx.fillStyle = '#16131f';
    ctx.beginPath();
    ctx.moveTo(360, H);
    ctx.lineTo(640, H);
    ctx.lineTo(556, 400);
    ctx.lineTo(530, 400);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = '#ffd98a';
    ctx.lineWidth = 5;
    ctx.setLineDash([26, 20]);
    ctx.beginPath();
    ctx.moveTo(506, H);
    ctx.lineTo(543, 402);
    ctx.stroke();
    ctx.setLineDash([]);
    // Lettering.
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.shadowColor = 'rgba(255,90,70,0.8)';
    ctx.shadowBlur = 26;
    ctx.fillStyle = '#fff4e2';
    ctx.font = 'italic 900 108px "Arial Black", Impact, sans-serif';
    ctx.fillText('HORIZON', 54, 168);
    ctx.fillStyle = '#ffd98a';
    ctx.fillText('DRIVE', 54, 262);
    ctx.shadowBlur = 0;
    ctx.font = 'bold 27px Arial, Helvetica, sans-serif';
    ctx.fillStyle = '#ffe9d2';
    ctx.fillText('ENDLESS ROADS. ONE SUNSET.', 60, 344);
  } else {
    // Welcome to Horizon City skyline board.
    const sky = ctx.createLinearGradient(0, 0, 0, H);
    sky.addColorStop(0, '#0c1a3c');
    sky.addColorStop(0.55, '#2f5b9c');
    sky.addColorStop(0.8, '#ffb86a');
    sky.addColorStop(1, '#ff7a48');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, H);
    // Stars.
    ctx.fillStyle = 'rgba(255,255,255,0.7)';
    for (let i = 0; i < 90; i++) {
      ctx.fillRect(rnd() * W, rnd() * 190, 2, 2);
    }
    // Skyline.
    for (let i = 0; i < 36; i++) {
      const bw = 20 + rnd() * 46;
      const bh = 60 + rnd() * 150;
      const x = i * 29 - 10 + rnd() * 8;
      ctx.fillStyle = i % 3 === 0 ? '#131c36' : '#1c2646';
      ctx.fillRect(x, H - bh - 48, bw, bh + 48);
      ctx.fillStyle = 'rgba(255,220,140,0.75)';
      for (let wy = H - bh - 34; wy < H - 70; wy += 18) {
        for (let wx = x + 6; wx < x + bw - 6; wx += 12) {
          if (rnd() < 0.45) ctx.fillRect(wx, wy, 5, 7);
        }
      }
    }
    // Clock tower silhouette.
    ctx.fillStyle = '#0e1630';
    ctx.fillRect(690, 130, 58, 300);
    ctx.beginPath();
    ctx.moveTo(680, 130);
    ctx.lineTo(719, 52);
    ctx.lineTo(758, 130);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#ffe6a8';
    ctx.beginPath();
    ctx.arc(719, 172, 20, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#0e1630';
    ctx.fillRect(717, 158, 4, 16);
    ctx.fillRect(719, 170, 12, 4);
    // Text panel.
    ctx.fillStyle = 'rgba(6,10,22,0.72)';
    roundRect(ctx, 46, 66, 610, 190, 18);
    ctx.fill();
    ctx.strokeStyle = '#ffd27a';
    ctx.lineWidth = 6;
    roundRect(ctx, 56, 76, 590, 170, 12);
    ctx.stroke();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#ffe6b0';
    ctx.font = 'bold 34px Arial, Helvetica, sans-serif';
    ctx.fillText('WELCOME TO', 351, 122);
    ctx.fillStyle = '#ffffff';
    ctx.font = '900 74px "Arial Black", Impact, sans-serif';
    ctx.fillText('HORIZON CITY', 351, 186);
    ctx.fillStyle = '#ffd27a';
    ctx.font = 'bold 22px Arial, Helvetica, sans-serif';
    ctx.fillText('THE ROAD STARTS HERE', 351, 228);
  }
  return canvasTexture(canvas, false, 8);
}

function makeClockTexture(): THREE.CanvasTexture {
  const S = 256;
  const { canvas, ctx } = makeCanvas(S, S);
  ctx.fillStyle = '#1e2228';
  ctx.fillRect(0, 0, S, S);
  ctx.fillStyle = '#f0e4c6';
  ctx.beginPath();
  ctx.arc(128, 128, 112, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#3a2f24';
  ctx.lineWidth = 12;
  ctx.stroke();
  ctx.strokeStyle = '#2a221a';
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    const r0 = i % 3 === 0 ? 78 : 90;
    ctx.lineWidth = i % 3 === 0 ? 9 : 5;
    ctx.beginPath();
    ctx.moveTo(128 + Math.cos(a) * r0, 128 + Math.sin(a) * r0);
    ctx.lineTo(128 + Math.cos(a) * 102, 128 + Math.sin(a) * 102);
    ctx.stroke();
  }
  // Hands at 10:10.
  ctx.strokeStyle = '#1c1712';
  ctx.lineCap = 'round';
  ctx.lineWidth = 11;
  ctx.beginPath();
  ctx.moveTo(128, 128);
  ctx.lineTo(128 + Math.cos(-Math.PI * 0.66) * 58, 128 + Math.sin(-Math.PI * 0.66) * 58);
  ctx.stroke();
  ctx.lineWidth = 7;
  ctx.beginPath();
  ctx.moveTo(128, 128);
  ctx.lineTo(128 + Math.cos(-Math.PI * 0.18) * 86, 128 + Math.sin(-Math.PI * 0.18) * 86);
  ctx.stroke();
  ctx.fillStyle = '#8a6a2e';
  ctx.beginPath();
  ctx.arc(128, 128, 10, 0, Math.PI * 2);
  ctx.fill();
  return canvasTexture(canvas, false, 8);
}

function makePlazaTexture(): THREE.CanvasTexture {
  const S = 256;
  const { canvas, ctx } = makeCanvas(S, S);
  const rnd = mulberry32(0x91a2b3c4);
  ctx.fillStyle = '#7d6f5d';
  ctx.fillRect(0, 0, S, S);
  const cell = 64;
  for (let gy = 0; gy < 4; gy++) {
    for (let gx = 0; gx < 4; gx++) {
      const tone = 158 + Math.floor(rnd() * 34);
      ctx.fillStyle = `rgb(${tone + 20},${tone + 6},${tone - 18})`;
      ctx.fillRect(gx * cell + 3, gy * cell + 3, cell - 6, cell - 6);
      ctx.fillStyle = 'rgba(255,255,255,0.06)';
      ctx.fillRect(gx * cell + 3, gy * cell + 3, cell - 6, 3);
      ctx.fillStyle = 'rgba(0,0,0,0.10)';
      ctx.fillRect(gx * cell + 3, gy * cell + cell - 6, cell - 6, 3);
    }
  }
  for (let i = 0; i < 420; i++) {
    ctx.fillStyle = rnd() < 0.5 ? 'rgba(0,0,0,0.06)' : 'rgba(255,255,255,0.05)';
    ctx.fillRect(rnd() * S, rnd() * S, 1 + rnd() * 3, 1 + rnd() * 3);
  }
  return canvasTexture(canvas, true, 8);
}

function makeWaterTowerTexture(): THREE.CanvasTexture {
  const W = 1024;
  const H = 256;
  const { canvas, ctx } = makeCanvas(W, H);
  const rnd = mulberry32(0x77aa33cc);
  const grad = ctx.createLinearGradient(0, 0, 0, H);
  grad.addColorStop(0, '#3a6ea8');
  grad.addColorStop(0.5, '#28527f');
  grad.addColorStop(1, '#1a3857');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#e9eef2';
  ctx.fillRect(0, 30, W, 8);
  ctx.fillRect(0, H - 42, W, 8);
  ctx.fillStyle = 'rgba(0,0,0,0.18)';
  for (let y = 44; y < H - 44; y += 30) ctx.fillRect(0, y, W, 3);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '900 118px "Arial Black", Impact, sans-serif';
  ctx.fillStyle = '#f4f7fa';
  ctx.fillText('HORIZON', W * 0.5, H * 0.5 + 4);
  // Rust streaks.
  for (let i = 0; i < 40; i++) {
    ctx.fillStyle = `rgba(110,70,40,${0.06 + rnd() * 0.12})`;
    const x = rnd() * W;
    ctx.fillRect(x, 40 + rnd() * 80, 3 + rnd() * 5, 40 + rnd() * 110);
  }
  const tex = canvasTexture(canvas, false, 8);
  tex.wrapS = THREE.RepeatWrapping;
  return tex;
}

function makeFlagTexture(): THREE.CanvasTexture {
  const W = 256;
  const H = 160;
  const { canvas, ctx } = makeCanvas(W, H);
  ctx.fillStyle = '#173c78';
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#f2b84b';
  ctx.fillRect(0, H - 34, W, 18);
  ctx.fillStyle = '#f4f7fa';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '900 64px "Arial Black", Impact, sans-serif';
  ctx.fillText('HORIZON', W * 0.5, H * 0.42);
  ctx.font = 'bold 24px Arial, Helvetica, sans-serif';
  ctx.fillStyle = '#f2b84b';
  ctx.fillText('DRIVE', W * 0.5, H * 0.74);
  return canvasTexture(canvas, false, 4);
}
// ---------------------------------------------------------------------------
// Static prop geometry (trees, shrubs, rocks, buildings, roofs)
// ---------------------------------------------------------------------------

const FACADE_TILE_WIDTH = 6.6;
const FACADE_TILE_HEIGHT = 6.2;
const ROCK_MAX_SLOPE_NORMAL_Y = 0.62;
const SHRUB_MAX_SLOPE_NORMAL_Y = 0.7;

const SEED_SHRUBS = 0x1b873593;
const SEED_GRASS = 0x85ebca77;
const SEED_FLOWERS = 0xc2b2ae3d;
const SEED_HAY = 0x27d4eb2f;
const SEED_GANTRIES = 0x165667b1;
const SEED_BILLBOARDS = 0x85ebca6b;
const SEED_TURBINES = 0xc2b2ae35;

function createPineGeometry(tall: boolean): THREE.BufferGeometry {
  const parts: ColoredPart[] = [];

  const trunk = new THREE.CylinderGeometry(0.19, 0.34, tall ? 3.0 : 2.2, 7, 1);
  trunk.translate(0, tall ? 1.5 : 1.1, 0);
  parts.push([trunk, 0x5a3f2c]);

  const tiers: ReadonlyArray<readonly [number, number, number, number]> = tall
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
    cone.translate(0, baseY + height * 0.5, 0);
    parts.push([cone, hex]);
  }

  return mergeColored(parts);
}

function createBroadleafGeometry(): THREE.BufferGeometry {
  const parts: ColoredPart[] = [];

  const trunk = new THREE.CylinderGeometry(0.24, 0.42, 3.4, 7, 1);
  trunk.translate(0, 1.7, 0);
  parts.push([trunk, 0x60422e]);

  const blobs: ReadonlyArray<readonly [number, number, number, number, number, number, number]> = [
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

function createGrassTuftGeometry(): THREE.BufferGeometry {
  const rng = mulberry32(0x51ed9a31);
  const positions: number[] = [];
  const colors: number[] = [];
  const base = new THREE.Color(0x2c5124);
  const mid = new THREE.Color(0x477632);
  const tip = new THREE.Color(0x7da34e);
  const push = (x: number, y: number, z: number, c: THREE.Color): void => {
    positions.push(x, y, z);
    colors.push(c.r, c.g, c.b);
  };
  const blades = 8;
  for (let i = 0; i < blades; i++) {
    const a = (i / blades) * Math.PI * 2 + rand(rng, -0.25, 0.25);
    const dx = Math.cos(a);
    const dz = Math.sin(a);
    const sx = -dz;
    const sz = dx;
    const h = rand(rng, 0.3, 0.62);
    const w = rand(rng, 0.03, 0.055);
    const bend = rand(rng, 0.08, 0.24);
    const bx = dx * rand(rng, 0.02, 0.08);
    const bz = dz * rand(rng, 0.02, 0.08);
    const mx = bx + dx * bend * 0.55;
    const mz = bz + dz * bend * 0.55;
    const tx = bx + dx * bend;
    const tz = bz + dz * bend;
    const y1 = h * 0.55;
    push(bx + sx * w, 0, bz + sz * w, base);
    push(bx - sx * w, 0, bz - sz * w, base);
    push(mx - sx * w * 0.6, y1, mz - sz * w * 0.6, mid);
    push(bx + sx * w, 0, bz + sz * w, base);
    push(mx - sx * w * 0.6, y1, mz - sz * w * 0.6, mid);
    push(mx + sx * w * 0.6, y1, mz + sz * w * 0.6, mid);
    push(mx + sx * w * 0.6, y1, mz + sz * w * 0.6, mid);
    push(mx - sx * w * 0.6, y1, mz - sz * w * 0.6, mid);
    push(tx, h, tz, tip);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3));
  geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(colors), 3));
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
}

function createFlowerGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const colors: number[] = [];
  const stem = new THREE.Color(0x3d6b32);
  const petal = new THREE.Color(0xffffff);
  const push = (x: number, y: number, z: number, c: THREE.Color): void => {
    positions.push(x, y, z);
    colors.push(c.r, c.g, c.b);
  };
  const w = 0.012;
  push(-w, 0, 0, stem);
  push(w, 0, 0, stem);
  push(0, 0.3, 0, stem);
  push(w, 0, 0, stem);
  push(-w, 0, 0, stem);
  push(0, 0.3, 0, stem);
  const petals = 5;
  const r = 0.075;
  for (let i = 0; i < petals; i++) {
    const a0 = (i / petals) * Math.PI * 2;
    const a1 = ((i + 1) / petals) * Math.PI * 2;
    push(0, 0.3, 0, petal);
    push(Math.cos(a0) * r, 0.3, Math.sin(a0) * r, petal);
    push(Math.cos(a1) * r, 0.3, Math.sin(a1) * r, petal);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3));
  geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(colors), 3));
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
}

function createShrubGeometry(): THREE.BufferGeometry {
  const parts: ColoredPart[] = [];
  const blobs: ReadonlyArray<readonly [number, number, number, number, number, number, number]> = [
    [0.95, 0.75, 0.95, 0, 0.6, 0, 0x3f6b36],
    [0.7, 0.55, 0.7, 0.55, 0.42, 0.3, 0x4a7a3e],
    [0.62, 0.5, 0.62, -0.5, 0.38, -0.25, 0x35612e],
    [0.55, 0.45, 0.55, 0.1, 0.9, -0.35, 0x4d7f3c],
  ];
  for (const [sx, sy, sz, ox, oy, oz, hex] of blobs) {
    const blob = new THREE.IcosahedronGeometry(1, 0);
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

  geo = toNonIndexed(geo);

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

/**
 * Four outward-facing wall quads with UVs that repeat the facade tile at a
 * fixed world scale. No top/bottom faces; roofs are separate geometry.
 */
function createFacadeShell(w: number, h: number, d: number): THREE.BufferGeometry {
  const hw = w * 0.5;
  const hd = d * 0.5;
  const uW = Math.max(1, Math.round(w / FACADE_TILE_WIDTH));
  const uD = Math.max(1, Math.round(d / FACADE_TILE_WIDTH));
  const vRep = Math.max(1, Math.round(h / FACADE_TILE_HEIGHT));

  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];

  const quad = (
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
    dx: number, dy: number, dz: number,
    nx: number, ny: number, nz: number,
    uRep: number,
  ): void => {
    positions.push(ax, ay, az, bx, by, bz, cx, cy, cz, ax, ay, az, cx, cy, cz, dx, dy, dz);
    normals.push(nx, ny, nz, nx, ny, nz, nx, ny, nz, nx, ny, nz, nx, ny, nz, nx, ny, nz);
    uvs.push(0, 0, uRep, 0, uRep, vRep, 0, 0, uRep, vRep, 0, vRep);
  };

  // +Z (front), -Z (back), +X (right), -X (left).
  quad(-hw, 0, hd, hw, 0, hd, hw, h, hd, -hw, h, hd, 0, 0, 1, uW);
  quad(hw, 0, -hd, -hw, 0, -hd, -hw, h, -hd, hw, h, -hd, 0, 0, -1, uW);
  quad(hw, 0, hd, hw, 0, -hd, hw, h, -hd, hw, h, hd, 1, 0, 0, uD);
  quad(-hw, 0, -hd, -hw, 0, hd, -hw, h, hd, -hw, h, -hd, -1, 0, 0, uD);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(normals), 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(uvs), 2));
  geo.computeBoundingSphere();
  return geo;
}

/** Pitched roof with the ridge along local Z, base at y = 0. */
function createGableRoof(w: number, h: number, d: number): THREE.BufferGeometry {
  const hw = w * 0.5;
  const hd = d * 0.5;
  const positions: number[] = [];

  const tri = (
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
  ): void => {
    positions.push(ax, ay, az, bx, by, bz, cx, cy, cz);
  };

  // Left slope.
  tri(-hw, 0, -hd, -hw, 0, hd, 0, h, hd);
  tri(-hw, 0, -hd, 0, h, hd, 0, h, -hd);
  // Right slope.
  tri(hw, 0, hd, hw, 0, -hd, 0, h, -hd);
  tri(hw, 0, hd, 0, h, -hd, 0, h, hd);
  // End caps.
  tri(-hw, 0, hd, hw, 0, hd, 0, h, hd);
  tri(hw, 0, -hd, -hw, 0, -hd, 0, h, -hd);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3));
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
}

// ---------------------------------------------------------------------------
// PropSystem
// ---------------------------------------------------------------------------

interface ColliderRec extends Collider {
  queryStamp: number;
}

interface PropStats {
  trees: number;
  shrubs: number;
  rocks: number;
  posts: number;
  buildings: number;
  streetlights: number;
  guardrails: number;
  powerPoles: number;
  gantries: number;
  billboards: number;
  turbines: number;
  radioMasts: number;
  colliders: number;
}

/**
 * Collects instances into square world chunks and emits one InstancedMesh per
 * non-empty chunk, so the renderer can frustum-cull forests, grass and rock
 * fields by region instead of submitting the whole world every frame.
 */
class ChunkedInstances {
  private readonly cells = new Map<number, { matrices: number[]; colors: number[]; count: number }>();
  private totalCount = 0;

  constructor(
    private readonly name: string,
    private readonly castShadow: boolean,
    private readonly receiveShadow: boolean,
    private readonly chunkSize: number,
  ) {}

  get count(): number {
    return this.totalCount;
  }

  add(x: number, z: number, matrix: THREE.Matrix4, color: THREE.Color): void {
    const ix = Math.floor(x / this.chunkSize);
    const iz = Math.floor(z / this.chunkSize);
    const key = (ix + 512) * 4096 + (iz + 512);
    let cell = this.cells.get(key);
    if (!cell) {
      cell = { matrices: [], colors: [], count: 0 };
      this.cells.set(key, cell);
    }
    const e = matrix.elements;
    for (let i = 0; i < 16; i++) cell.matrices.push(e[i]);
    cell.colors.push(color.r, color.g, color.b);
    cell.count++;
    this.totalCount++;
  }

  build(
    parent: THREE.Group,
    geo: THREE.BufferGeometry,
    material: THREE.Material,
  ): number {
    let built = 0;
    for (const cell of this.cells.values()) {
      if (cell.count === 0) continue;
      const mesh = new THREE.InstancedMesh(geo, material, cell.count);
      const mats = mesh.instanceMatrix.array as Float32Array;
      mats.set(cell.matrices);
      mesh.instanceColor = new THREE.InstancedBufferAttribute(
        new Float32Array(cell.colors),
        3,
      );
      mesh.count = cell.count;
      mesh.castShadow = this.castShadow;
      mesh.receiveShadow = this.receiveShadow;
      mesh.name = this.name;
      mesh.instanceMatrix.needsUpdate = true;
      mesh.instanceColor.needsUpdate = true;
      mesh.computeBoundingSphere();
      parent.add(mesh);
      built += cell.count;
    }
    return built;
  }
}

interface BuildingRecord {
  x: number;
  z: number;
  baseY: number;
  yaw: number;
  w: number;
  d: number;
  h: number;
}

interface Spot {
  x: number;
  z: number;
  r: number;
}

interface LandmarkPose {
  x: number;
  y: number;
  z: number;
  yaw: number;
}

interface NightMaterial {
  material: THREE.MeshStandardMaterial;
  day: number;
  night: number;
}

interface StreetLightRecord {
  x: number;
  y: number;
  z: number;
  headX: number;
  headY: number;
  headZ: number;
  yaw: number;
}

interface Turbine {
  rotor: THREE.Group;
  speed: number;
}

export class PropSystem implements ColliderWorld {
  readonly group = new THREE.Group();
  readonly stats: PropStats = {
    trees: 0,
    shrubs: 0,
    rocks: 0,
    posts: 0,
    buildings: 0,
    streetlights: 0,
    guardrails: 0,
    powerPoles: 0,
    gantries: 0,
    billboards: 0,
    turbines: 0,
    radioMasts: 0,
    colliders: 0,
  };

  /** Outer edge of the playable area (just inside the barrier ring). */
  readonly playableHalf = BOUNDARY_PLAYABLE_HALF;
  /** Inner face coordinate of the visible boundary barrier ring. */
  readonly boundaryLimit = BOUNDARY_LIMIT;

  private readonly world: WorldSampler;
  private readonly roads: Roads;
  private readonly cells = new Map<number, ColliderRec[]>();
  /** Every registered collider once, in construction order (QA readback). */
  private readonly records: ColliderRec[] = [];
  private queryStamp = 0;
  /* Query-path scratch (single-threaded, never escapes the query calls). */
  private readonly boundsScratch: Bounds2D = { minX: 0, minZ: 0, maxX: 0, maxZ: 0 };
  private readonly contactScratch: CircleContact = { nx: 0, nz: 0, penetration: 0, cx: 0, cz: 0 };
  private readonly sweepScratch: SweepHit = { t: 0, nx: 0, nz: 0, cx: 0, cz: 0 };
  private readonly boundaryMeshInner = { px: 0, nx: 0, pz: 0, nz: 0 };

  /** QA readback: every registered static collider (no allocation per call). */
  colliderList(): readonly Collider[] {
    return this.records;
  }

  /** QA readback: measured inner faces of the visible boundary barrier mesh. */
  getBoundaryInfo(): {
    limit: number;
    playableHalf: number;
    innerPosX: number;
    innerNegX: number;
    innerPosZ: number;
    innerNegZ: number;
  } {
    return {
      limit: this.boundaryLimit,
      playableHalf: this.playableHalf,
      innerPosX: this.boundaryMeshInner.px,
      innerNegX: this.boundaryMeshInner.nx,
      innerPosZ: this.boundaryMeshInner.pz,
      innerNegZ: this.boundaryMeshInner.nz,
    };
  }

  private readonly townSpline: RoadSpline | null;
  private readonly roadQueryRadius: number;
  private readonly buildingSpots: Spot[] = [];
  private readonly buildings: BuildingRecord[] = [];
  private readonly townFacadeMats: THREE.MeshStandardMaterial[] = [];
  private readonly nightMaterials: NightMaterial[] = [];
  private readonly streetLightX: number[] = [];
  private readonly streetLightY: number[] = [];
  private readonly streetLightZ: number[] = [];
  private readonly poolLights: THREE.PointLight[] = [];
  private poolUsed = new Uint8Array(0);
  private readonly turbines: Turbine[] = [];
  private signAtlas: SignAtlas | null = null;
  private signAtlasMat: THREE.MeshStandardMaterial | null = null;
  private plazaPose: LandmarkPose | null = null;
  private unregisterTick: (() => void) | null = null;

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

  constructor(scene: THREE.Scene, world: WorldSampler, roads: Roads) {
    this.world = world;
    this.roads = roads;
    this.group.name = 'props';
    scene.add(this.group);

    let maxHalf = 0;
    for (const s of roads.splines) maxHalf = Math.max(maxHalf, s.width * 0.5);
    this.townSpline = this.pickTownSpline();
    this.roadQueryRadius = roads.splines.length > 0 ? maxHalf + TOWN_CLEARANCE + 6 : 0;

    this.signAtlas = makeSignAtlas();
    this.signAtlasMat = new THREE.MeshStandardMaterial({
      map: this.signAtlas.texture,
      emissiveMap: this.signAtlas.texture,
      emissive: 0xffffff,
      emissiveIntensity: 0.04,
      roughness: 0.58,
      metalness: 0.04,
      side: THREE.DoubleSide,
    });
    this.addNightMaterial(this.signAtlasMat, 0.04, 0.55);

    // Town and fixed infrastructure first so nature can keep clear of every
    // footprint, then forests/rocks, then the light pool.
    this.buildBoundaryRing();
    this.buildTown();
    this.buildValleyLookout();
    this.buildGuardrails();
    this.buildMedianBarriers();
    this.buildPowerLines();
    this.buildGantries();
    this.buildBillboards();
    this.buildTurbines();
    this.buildRadioMast();
    this.buildTrees();
    this.buildShrubs();
    this.buildRocks();
    this.buildGrass();
    this.buildHayBales();
    this.buildRoadsidePosts();
    this.buildPoolLights();

    this.unregisterTick = registerWorldTick((dt, focus, env) => {
      this.updateNight(dt, focus, env);
    });
    this.updateNight(0, environmentState.focus, environmentState);
  }

  // -------------------------------------------------------------------------
  // Collision queries
  // -------------------------------------------------------------------------

  queryNear(x: number, z: number, radius: number, out: Collider[]): Collider[] {
    out.length = 0;
    const stamp = ++this.queryStamp;
    const r = radius > 0 ? radius : 0;
    const minIx = Math.floor((x - r) / CELL_SIZE);
    const maxIx = Math.floor((x + r) / CELL_SIZE);
    const minIz = Math.floor((z - r) / CELL_SIZE);
    const maxIz = Math.floor((z + r) / CELL_SIZE);

    for (let ix = minIx; ix <= maxIx; ix++) {
      for (let iz = minIz; iz <= maxIz; iz++) {
        const bucket = this.cells.get(cellKey(ix, iz));
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) {
          const c = bucket[i];
          if (c.queryStamp === stamp) continue;
          c.queryStamp = stamp;
          /* Exact footprint distance: works for circles, capsules and OBBs
             inserted by their world AABB. */
          if (colliderPointDistance(x, z, c) <= r) out.push(c);
        }
      }
    }
    return out;
  }

  /**
   * Swept broadphase: colliders whose footprint lies within `radius` of the
   * swept segment (x0,z0)-(x1,z1). Capsule/OBB aware so thin rails and long
   * walls are found along the whole move, not only near its midpoint.
   */
  querySwept(
    x0: number,
    z0: number,
    x1: number,
    z1: number,
    radius: number,
    out: Collider[],
  ): Collider[] {
    out.length = 0;
    const stamp = ++this.queryStamp;
    const r = radius > 0 ? radius : 0;
    const minX = (x0 < x1 ? x0 : x1) - r;
    const maxX = (x0 > x1 ? x0 : x1) + r;
    const minZ = (z0 < z1 ? z0 : z1) - r;
    const maxZ = (z0 > z1 ? z0 : z1) + r;
    const minIx = Math.floor(minX / CELL_SIZE);
    const maxIx = Math.floor(maxX / CELL_SIZE);
    const minIz = Math.floor(minZ / CELL_SIZE);
    const maxIz = Math.floor(maxZ / CELL_SIZE);
    for (let ix = minIx; ix <= maxIx; ix++) {
      for (let iz = minIz; iz <= maxIz; iz++) {
        const bucket = this.cells.get(cellKey(ix, iz));
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) {
          const c = bucket[i];
          if (c.queryStamp === stamp) continue;
          c.queryStamp = stamp;
          if (segmentColliderDistance(x0, z0, x1, z1, c) <= r + 1e-6) out.push(c);
        }
      }
    }
    return out;
  }

  /**
   * QA diagnostic: number of static colliders overlapping a drivable roadway.
   * Continuous shape-vs-ribbon scan across every spline (step 0.75 m) using
   * the exact footprint distance, with a 5 cm clearance margin. Must stay 0.
   */
  countRoadwayBlockers(): number {
    const seen = new Set<Collider>();
    const out: Collider[] = [];
    const p = new THREE.Vector3();
    const t = new THREE.Vector3();
    const step = 0.75;
    for (const spline of this.roads.splines) {
      if (!spline.samples || spline.samples.length === 0 || spline.length <= 0) continue;
      const profile = this.roads.profileOf(spline);
      const half = spline.width * 0.5;
      // Drivable lane spans from the shared profile. The painted median
      // buffer (profile.median) is excluded, so the raised median barrier is
      // not misreported as a lane blocker while open lanes stay scanned.
      const medianHalf = profile.median ? profile.median.width * 0.5 : 0;
      const spans: Array<{ lo: number; hi: number }> = [];
      if (medianHalf > 0) {
        const edge = half - profile.edgeMargin;
        const inner = medianHalf + 0.35;
        if (edge > inner + 0.2) {
          spans.push({ lo: -edge, hi: -inner });
          spans.push({ lo: inner, hi: edge });
        }
      }
      if (spans.length === 0) {
        spans.push({ lo: -(half - 0.05), hi: half - 0.05 });
      }
      const last = spline.closed ? spline.length - 1e-3 : spline.length;
      const samples: number[] = [];
      for (let d = 0; d <= last + 1e-6; d += step) samples.push(Math.min(d, last));
      if (!spline.closed) samples.push(spline.length);
      for (const dd of samples) {
        this.sampleSpline(spline, dd, p, t);
        const hl = Math.hypot(t.x, t.z);
        const rx = hl > 1e-5 ? t.z / hl : 1;
        const rz = hl > 1e-5 ? -t.x / hl : 0;
        for (const span of spans) {
          const c = (span.lo + span.hi) * 0.5;
          const probe = Math.max(0.05, (span.hi - span.lo) * 0.5 - 0.05);
          this.queryNear(p.x + rx * c, p.z + rz * c, probe, out);
          for (let i = 0; i < out.length; i++) seen.add(out[i]);
        }
      }
    }
    return seen.size;
  }

  /** Insert one collider into every grid cell its world AABB touches. */
  private registerCollider(rec: ColliderRec): ColliderRec {
    const b = colliderBounds(rec, this.boundsScratch);
    const minIx = Math.floor(b.minX / CELL_SIZE);
    const maxIx = Math.floor(b.maxX / CELL_SIZE);
    const minIz = Math.floor(b.minZ / CELL_SIZE);
    const maxIz = Math.floor(b.maxZ / CELL_SIZE);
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
    this.records.push(rec);
    this.stats.colliders++;
    return rec;
  }

  /** Circular collider (legacy-compatible; optional semantic tag + id). */
  private addCollider(
    x: number,
    y: number,
    z: number,
    radius: number,
    height: number,
    kind: ColliderKind,
    tag?: ColliderTag,
    id?: string,
  ): ColliderRec {
    const rec: ColliderRec = { x, y, z, radius, height, kind, queryStamp: 0 };
    if (tag !== undefined) rec.tag = tag;
    if (id !== undefined) rec.id = id;
    return this.registerCollider(rec);
  }

  /**
   * Oriented-box collider matching a mesh footprint: `halfLength` runs along
   * local +Z rotated by `yaw` (same convention as the rendered mesh, where
   * forward is +Z), `halfWidth` across. `y` is the base and `height` the span.
   */
  private addBox(
    x: number,
    y: number,
    z: number,
    halfLength: number,
    halfWidth: number,
    yaw: number,
    height: number,
    kind: ColliderKind,
    tag?: ColliderTag,
    id?: string,
  ): ColliderRec {
    const rec: ColliderRec = {
      x,
      y,
      z,
      radius: Math.hypot(halfLength, halfWidth),
      height,
      kind,
      shape: 'obb',
      halfLength,
      halfWidth,
      yaw,
      queryStamp: 0,
    };
    if (tag !== undefined) rec.tag = tag;
    if (id !== undefined) rec.id = id;
    return this.registerCollider(rec);
  }

  /**
   * Horizontal capsule collider (rails, barriers, low walls). Endpoints are
   * world XZ; the vertical span is explicit as [yMin, yMax].
   */
  private addCapsule(
    ax: number,
    az: number,
    bx: number,
    bz: number,
    radius: number,
    yMin: number,
    yMax: number,
    kind: ColliderKind,
    tag?: ColliderTag,
    id?: string,
  ): ColliderRec {
    const rec: ColliderRec = {
      x: (ax + bx) * 0.5,
      y: yMin,
      z: (az + bz) * 0.5,
      radius,
      height: yMax - yMin,
      kind,
      shape: 'capsule',
      ax,
      az,
      bx,
      bz,
      yMin,
      yMax,
      queryStamp: 0,
    };
    if (tag !== undefined) rec.tag = tag;
    if (id !== undefined) rec.id = id;
    return this.registerCollider(rec);
  }

  dispose(): void {
    if (this.unregisterTick) {
      this.unregisterTick();
      this.unregisterTick = null;
    }
    this.group.removeFromParent();

    const materials = new Set<THREE.Material>();
    if (this.signAtlasMat) materials.add(this.signAtlasMat);
    for (const m of this.townFacadeMats) materials.add(m);
    this.group.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (mesh.geometry) mesh.geometry.dispose();
      const material = mesh.material;
      if (Array.isArray(material)) {
        for (const m of material) materials.add(m);
      } else if (material) {
        materials.add(material);
      }
    });
    for (const material of materials) {
      const std = material as THREE.MeshStandardMaterial;
      std.map?.dispose();
      std.emissiveMap?.dispose();
      std.normalMap?.dispose();
      std.roughnessMap?.dispose();
      std.metalnessMap?.dispose();
      material.dispose();
    }

    this.cells.clear();
    this.buildings.length = 0;
    this.townFacadeMats.length = 0;
    this.buildingSpots.length = 0;
    this.nightMaterials.length = 0;
    this.streetLightX.length = 0;
    this.streetLightY.length = 0;
    this.streetLightZ.length = 0;
    this.poolLights.length = 0;
    this.turbines.length = 0;
    this.poolUsed = new Uint8Array(0);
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

  private overlapsSpot(x: number, z: number, radius: number, factor = 0.92): boolean {
    for (const spot of this.buildingSpots) {
      const dx = spot.x - x;
      const dz = spot.z - z;
      const minDist = (spot.r + radius) * factor;
      if (dx * dx + dz * dz < minDist * minDist) return true;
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

  /**
   * True near a junction mouth, derived from the shared topology openings so
   * furniture leaves connector mouths open without endpoint-circle guesses.
   */
  private nearOpenRoadEnd(x: number, z: number, radius: number): boolean {
    return this.roads.nearJunction(x, z, radius);
  }

  /**
   * True when (x, z) sits on any roadway (plus `pad`), including a fold of the
   * same spline on a tight bend. Keeps guardrails, delineators and other
   * roadside furniture out of junction mouths and off the asphalt.
   */
  private overRoadway(x: number, z: number, pad = 1.2): boolean {
    const hit = this.roads.closest(x, z, 32);
    if (!hit) return false;
    return hit.distance < hit.spline.width * 0.5 + pad;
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
      const f = span > 1e-5 ? clamp((distance - a.distance) / span, 0, 1) : 0;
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
  // Town
  // -------------------------------------------------------------------------

  private placeLandmark(
    spline: RoadSpline,
    t: number,
    side: number,
    offset: number,
    radius: number,
  ): LandmarkPose {
    this.sampleSpline(spline, t * spline.length, this.pointScratch, this.tangentScratch);
    const nx = -this.tangentScratch.z;
    const nz = this.tangentScratch.x;
    const x = this.pointScratch.x + nx * side * offset;
    const z = this.pointScratch.z + nz * side * offset;
    const y = this.world.heightAt(x, z);
    const yaw = Math.atan2(-nx * side, -nz * side);
    this.buildingSpots.push({ x, z, r: radius });
    return { x, y, z, yaw };
  }

  /**
   * Visible boundary barrier ring: a continuous concrete barrier plus a rock
   * cliff backdrop following the terrain at ±BOUNDARY_LIMIT. Thin capsule
   * colliders run along the inner face so boundary contacts have real inward
   * normals and contact points (the invisible centre clamp is only a
   * last-resort safety net).
   */
  private buildBoundaryRing(): void {
    const limit = BOUNDARY_LIMIT;
    const thick = 0.8;
    const cliffThick = 2.4;
    const cliffLateral = limit + thick + cliffThick * 0.5 + 0.1;
    const ext = limit + thick + cliffThick + 0.2;
    const sideLen = ext * 2;
    const segLen = 16;
    const segCount = Math.ceil(sideLen / segLen);
    const parts: ColoredPart[] = [];
    const hAt = (x: number, z: number): number => this.world.heightAt(x, z);

    for (let side = 0; side < 4; side++) {
      const alongZ = side < 2;
      const sign = side % 2 === 0 ? 1 : -1;
      for (let i = 0; i < segCount; i++) {
        const s0 = -ext + (i / segCount) * sideLen;
        const s1 = -ext + ((i + 1) / segCount) * sideLen;
        const sm = (s0 + s1) * 0.5;
        const len = s1 - s0 + 0.04;
        /* Barrier at the playable edge, terrain-following per segment. */
        let minH: number;
        let maxH: number;
        if (alongZ) {
          minH = Math.min(hAt(sign * (limit + thick * 0.5), s0), hAt(sign * (limit + thick * 0.5), s1), hAt(sign * (limit + thick * 0.5), sm));
          maxH = Math.max(hAt(sign * (limit + thick * 0.5), s0), hAt(sign * (limit + thick * 0.5), s1), hAt(sign * (limit + thick * 0.5), sm));
        } else {
          minH = Math.min(hAt(s0, sign * (limit + thick * 0.5)), hAt(s1, sign * (limit + thick * 0.5)), hAt(sm, sign * (limit + thick * 0.5)));
          maxH = Math.max(hAt(s0, sign * (limit + thick * 0.5)), hAt(s1, sign * (limit + thick * 0.5)), hAt(sm, sign * (limit + thick * 0.5)));
        }
        const base = minH - 0.8;
        const top = maxH + 2.1;
        const h = top - base;
        const cy = (base + top) * 0.5;
        const cxB = alongZ ? sign * (limit + thick * 0.5) : sm;
        const czB = alongZ ? sm : sign * (limit + thick * 0.5);
        const shade = i % 2 === 0 ? 0x9a958a : 0x928d82;
        if (alongZ) parts.push(makeBoxPart(thick, h, len, cxB, cy, czB, shade));
        else parts.push(makeBoxPart(len, h, thick, cxB, cy, czB, shade));
        /* Reflective hazard blocks along the top, every fourth segment. */
        if (i % 4 === 1) {
          const amber = side % 2 === 0 ? 0xf2a63a : 0xe8e2d2;
          parts.push(
            alongZ
              ? makeBoxPart(0.16, 0.16, 1.4, sign * (limit + 0.1), top + 0.14, sm, amber)
              : makeBoxPart(1.4, 0.16, 0.16, sm, top + 0.14, sign * (limit + 0.1), amber),
          );
        }
        /* Rock cliff backdrop rising behind the concrete barrier. */
        const cxs = alongZ ? sign * cliffLateral : sm;
        const czs = alongZ ? sm : sign * cliffLateral;
        const cx = alongZ ? sign * cliffLateral : s0;
        const cz = alongZ ? s0 : sign * cliffLateral;
        const ch0 = hAt(alongZ ? sign * cliffLateral : s0, alongZ ? s0 : sign * cliffLateral);
        const ch1 = hAt(alongZ ? sign * cliffLateral : s1, alongZ ? s1 : sign * cliffLateral);
        const cliffBase = Math.min(ch0, ch1, hAt(cxs, czs)) - 1.2;
        const cliffTop = Math.max(maxH, ch0, ch1) + 4.6 + (i % 3) * 0.9;
        const cliffH = cliffTop - cliffBase;
        const cliffY = (cliffBase + cliffTop) * 0.5;
        const cliffShade = i % 2 === 0 ? 0x6f6a61 : 0x66615a;
        if (alongZ) parts.push(makeBoxPart(cliffThick, cliffH, len + 0.3, cx, cliffY, cz, cliffShade));
        else parts.push(makeBoxPart(len + 0.3, cliffH, cliffThick, cx, cliffY, cz, cliffShade));
      }
    }

    const geo = mergeColored(parts);
    /* Measure the barrier mesh inner faces directly from vertices (QA:
       barrier geometry must sit within 0.25 m of the physical stop surface). */
    let px = Number.POSITIVE_INFINITY;
    let nx = Number.NEGATIVE_INFINITY;
    let pz = Number.POSITIVE_INFINITY;
    let nz = Number.NEGATIVE_INFINITY;
    const vpos = geo.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < vpos.count; i++) {
      const vx = vpos.getX(i);
      const vz = vpos.getZ(i);
      if (Math.abs(vz) < limit - 20) {
        if (vx > limit - 0.5 && vx < limit + 0.85 && vx < px) px = vx;
        if (vx < -limit + 0.5 && vx > -limit - 0.85 && vx > nx) nx = vx;
      }
      if (Math.abs(vx) < limit - 20) {
        if (vz > limit - 0.5 && vz < limit + 0.85 && vz < pz) pz = vz;
        if (vz < -limit + 0.5 && vz > -limit - 0.85 && vz > nz) nz = vz;
      }
    }
    this.boundaryMeshInner.px = px;
    this.boundaryMeshInner.nx = nx;
    this.boundaryMeshInner.pz = pz;
    this.boundaryMeshInner.nz = nz;
    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.94,
      metalness: 0.02,
    });
    const ring = new THREE.Mesh(geo, mat);
    ring.name = 'boundary-barrier';
    ring.castShadow = false;
    ring.receiveShadow = true;
    this.group.add(ring);

    /* Matching capsule colliders: inner face sits exactly at ±BOUNDARY_LIMIT
       (centreline half a barrier thickness outside it). Vertical span covers
       the whole terrain range because the barrier follows hills. */
    const line = limit + thick * 0.5;
    const end = limit + thick * 0.5;
    this.addCapsule(end, line, -end, line, thick * 0.5, -200, 400, 'rock', 'boundary', 'boundary-+z');
    this.addCapsule(-end, -line, end, -line, thick * 0.5, -200, 400, 'rock', 'boundary', 'boundary--z');
    this.addCapsule(line, -end, line, end, thick * 0.5, -200, 400, 'rock', 'boundary', 'boundary-+x');
    this.addCapsule(-line, -end, -line, end, thick * 0.5, -200, 400, 'rock', 'boundary', 'boundary--x');
  }

  private buildTown(): void {
    const spline = this.townSpline;
    if (!spline || spline.samples.length < 4 || spline.length <= 0) return;

    const halfW = spline.width * 0.5;
    this.plazaPose = this.placeLandmark(spline, 0.22, 1, halfW + 18, 16);
    const townHall = this.placeLandmark(spline, 0.3, -1, halfW + 16, 14);
    const church = this.placeLandmark(spline, 0.52, 1, halfW + 15, 13);
    const gas = this.placeLandmark(spline, 0.7, -1, halfW + 18, 15);
    const water = this.placeLandmark(spline, 0.86, 1, halfW + 26, 11);

    this.buildBuildings(spline);
    this.buildStreetlights(spline);
    this.buildPlaza(this.plazaPose);
    this.buildTownHall(townHall);
    this.buildChurch(church);
    this.buildGasStation(gas);
    this.buildWaterTower(water);
    this.buildShopSigns();
  }

  /** Valley forest ranger station: timber cabin + raised fire lookout tower. */
  private buildValleyLookout(): void {
    let spline: RoadSpline | null = null;
    for (const s of this.roads.splines) {
      if (s.id === 'valley' && s.closed && s.samples.length >= 4 && s.length > 0) {
        spline = s;
        break;
      }
    }
    if (!spline) return;
    const pose = this.placeLandmark(spline, 0.64, -1, spline.width * 0.5 + 21, 15);

    const parts: ColoredPart[] = [];
    const wood = 0x8a6440;
    const woodDark = 0x5f452c;
    const stone = 0x7e7a72;
    const roofGreen = 0x39463a;
    const glass = 0x2b3642;

    // Ranger cabin (front faces the road via pose.yaw).
    parts.push(makeBoxPart(8.2, 0.45, 7.2, 0, 0.2, 0, stone));
    parts.push(makeBoxPart(7.4, 3.1, 6.4, 0, 1.95, 0, wood));
    // horizontal log courses
    for (let k = 0; k < 4; k++) {
      parts.push(makeBoxPart(7.55, 0.12, 6.55, 0, 0.72 + k * 0.82, 0, woodDark));
    }
    const cabinRoof = createGableRoof(8.2, 2.2, 7.2);
    cabinRoof.translate(0, 3.5, 0);
    parts.push([cabinRoof, roofGreen]);
    parts.push(makeBoxPart(1.35, 2.3, 0.18, 0, 1.55, 3.24, 0x3a2a1c));
    parts.push(makeBoxPart(0.16, 0.16, 0.24, 0.45, 1.5, 3.32, 0xd9b25c));
    parts.push(makeBoxPart(1.3, 1.1, 0.12, 2.2, 2.05, 3.22, glass));
    parts.push(makeBoxPart(1.3, 1.1, 0.12, -2.2, 2.05, 3.22, glass));
    parts.push(makeBoxPart(0.12, 1.1, 1.4, 3.72, 2.05, -0.8, glass));
    parts.push(makeBoxPart(0.12, 1.1, 1.4, -3.72, 2.05, -0.8, glass));
    parts.push(makeBoxPart(0.8, 3.2, 0.8, 2.4, 4.6, -1.6, stone)); // chimney

    // Raised fire lookout tower behind the cabin.
    const tz = -7.6;
    const legTop = 11.2;
    const halfBase = 1.9;
    const halfTop = 1.15;
    const corners: ReadonlyArray<readonly [number, number]> = [
      [-1, -1],
      [1, -1],
      [-1, 1],
      [1, 1],
    ];
    for (const [sx, sz] of corners) {
      parts.push(
        cylinderBetween(
          sx * halfBase, 0.1, tz + sz * halfBase,
          sx * halfTop, legTop, tz + sz * halfTop,
          0.2, 0.15, 6, woodDark,
        ),
      );
    }
    // Cross braces on the two visible faces + mid landing.
    for (const level of [0.25, 0.52, 0.78]) {
      const y0 = level * legTop;
      const y1 = (level + 0.2) * legTop;
      const w0 = halfBase + (halfTop - halfBase) * level;
      const w1 = halfBase + (halfTop - halfBase) * (level + 0.2);
      parts.push(cylinderBetween(-w0, y0, tz + w0, w1, y1, tz + w1, 0.07, 0.07, 5, woodDark));
      parts.push(cylinderBetween(w0, y0, tz + w0, -w1, y1, tz + w1, 0.07, 0.07, 5, woodDark));
      parts.push(cylinderBetween(-w0, y0, tz - w0, w1, y1, tz - w1, 0.07, 0.07, 5, woodDark));
    }
    // Platform, railing, glazed cab and roof.
    parts.push(makeBoxPart(4.4, 0.32, 4.4, 0, legTop + 0.16, tz, woodDark));
    for (const [sx, sz] of corners) {
      const px = sx * 2.05;
      const pz = tz + sz * 2.05;
      parts.push(makeBoxPart(0.1, 1.05, 0.1, px, legTop + 0.85, pz, woodDark));
    }
    parts.push(makeBoxPart(4.3, 0.1, 0.1, 0, legTop + 1.3, tz + 2.05, wood));
    parts.push(makeBoxPart(4.3, 0.1, 0.1, 0, legTop + 1.3, tz - 2.05, wood));
    parts.push(makeBoxPart(0.1, 0.1, 4.3, 2.05, legTop + 1.3, tz, wood));
    parts.push(makeBoxPart(0.1, 0.1, 4.3, -2.05, legTop + 1.3, tz, wood));
    parts.push(makeBoxPart(3.1, 2.5, 3.1, 0, legTop + 1.57, tz, wood));
    parts.push(makeBoxPart(3.16, 1.05, 2.1, 0, legTop + 1.9, tz + 0.55, glass));
    parts.push(makeBoxPart(2.1, 1.05, 3.16, 0, legTop + 1.9, tz + 0.55, glass));
    const lookoutRoof = new THREE.ConeGeometry(2.65, 1.9, 4, 1);
    lookoutRoof.rotateY(Math.PI / 4);
    lookoutRoof.translate(0, legTop + 4.7, tz);
    parts.push([lookoutRoof, roofGreen]);
    parts.push(makeBoxPart(0.1, 2.2, 0.1, 0, legTop + 5.7, tz, 0x9aa0a8)); // lightning rod

    const geo = mergeColored(parts);
    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.88,
      metalness: 0.03,
    });
    const station = new THREE.Mesh(geo, mat);
    station.position.set(pose.x, pose.y, pose.z);
    station.rotation.y = pose.yaw;
    station.castShadow = true;
    station.receiveShadow = true;
    station.name = 'valley-lookout';
    this.group.add(station);

    const cos = Math.cos(pose.yaw);
    const sin = Math.sin(pose.yaw);
    const toWorld = (lx: number, lz: number): { x: number; z: number } => ({
      x: pose.x + lx * cos + lz * sin,
      z: pose.z - lx * sin + lz * cos,
    });
    const cabin = toWorld(0, 0);
    /* Cabin OBB matches the 7.4 x 6.4 timber walls on the 8.2 x 7.2 stone
       base (local +Z = depth). The roof overhang is above car height. */
    this.addBox(cabin.x, pose.y, cabin.z, 3.65, 4.15, pose.yaw, 6.0, 'building');
    /* Fire lookout tower: four splayed legs at ground level + platform/deck. */
    for (const [sx, sz] of [
      [-1, -1],
      [1, -1],
      [-1, 1],
      [1, 1],
    ] as const) {
      const leg = toWorld(sx * 1.86, tz + sz * 1.86);
      this.addCollider(leg.x, pose.y, leg.z, 0.24, legTop, 'pole');
    }
    const deck = toWorld(0, tz);
    this.addBox(deck.x, pose.y + legTop, deck.z, 2.25, 2.25, pose.yaw, 4.4, 'building');
  }

  private buildBuildings(spline: RoadSpline): void {
    const rng = mulberry32(SEED_TOWN);
    const half = this.world.size * 0.5 - 30;
    const halfW = spline.width * 0.5;

    const facadeMats: THREE.MeshStandardMaterial[] = FACADE_PALETTES.map((pal, i) => {
      const map = makeFacadeTexture(pal, i % 2, false, SEED_FACADE + i * 977);
      const emissiveMap = makeFacadeTexture(pal, i % 2, true, SEED_FACADE + i * 977);
      const mat = new THREE.MeshStandardMaterial({
        map,
        emissiveMap,
        emissive: 0xffffff,
        emissiveIntensity: 0,
        roughness: 0.86,
        metalness: 0.02,
      });
      this.addNightMaterial(mat, 0, 1.35);
      this.townFacadeMats.push(mat);
      return mat;
    });

    const shellGeos: THREE.BufferGeometry[][] = FACADE_PALETTES.map(() => []);
    const roofParts: ColoredPart[] = [];
    const roofColors = [0x33363d, 0x4a3f36];

    const count = clamp(
      Math.round(spline.length / 30),
      TOWN_MIN_BUILDINGS,
      TOWN_MAX_BUILDINGS,
    );

    // Three candidate slots per target building so slopes/overlaps can be
    // skipped without falling short of the target count.
    const maxAttempts = count * 3;
    for (let i = 0; i < maxAttempts && this.buildings.length < count; i++) {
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

      const radius = 0.5 * Math.hypot(w, depth);
      if (this.overlapsSpot(x, z, radius)) continue;
      // Never plant a building across another spline (connectors join the loop).
      const other = this.roads.closest(x, z, radius + 20);
      if (
        other &&
        other.spline !== spline &&
        other.distance < other.spline.width * 0.5 + radius + 5
      ) {
        continue;
      }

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
      const palette = Math.floor(rng() * FACADE_PALETTES.length);

      this.posScratch.set(x, baseY, z);
      this.quatScratch.setFromAxisAngle(this.upAxis, yaw);
      this.scaleScratch.set(1, 1, 1);
      this.matrixScratch.compose(this.posScratch, this.quatScratch, this.scaleScratch);

      const shell = createFacadeShell(w, h, depth);
      shell.applyMatrix4(this.matrixScratch);
      shellGeos[palette].push(shell);

      const roof = new THREE.BoxGeometry(w + 0.8, 0.35, depth + 0.8);
      roof.translate(0, h + 0.175, 0);
      roof.applyMatrix4(this.matrixScratch);
      roofParts.push([roof, roofColors[palette % roofColors.length], 0.06]);

      this.buildings.push({ x, z, baseY, yaw, w, d: depth, h });
      this.buildingSpots.push({ x, z, r: radius });

      /* One OBB matching the facade shell footprint (w across local X, depth
         along local +Z) instead of a chain of overshooting circles. */
      this.addBox(x, baseY, z, depth * 0.5 + 0.05, w * 0.5 + 0.05, yaw, h + 0.5, 'building');
    }

    for (let i = 0; i < shellGeos.length; i++) {
      const merged = mergeIndexed(shellGeos[i]);
      if (!merged) continue;
      const mesh = new THREE.Mesh(merged, facadeMats[i]);
      mesh.name = `town-facades-${i}`;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.group.add(mesh);
    }

    if (roofParts.length > 0) {
      const roofGeo = mergeColored(roofParts);
      const roofMat = new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.9,
        metalness: 0.04,
      });
      const mesh = new THREE.Mesh(roofGeo, roofMat);
      mesh.name = 'town-roofs';
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.group.add(mesh);
    }

    this.stats.buildings = this.buildings.length;
  }

  private buildShopSigns(): void {
    if (this.buildings.length === 0) return;
    const atlas = makeShopAtlas();
    const geos: THREE.BufferGeometry[] = [];
    const fullHeight = 3.35;

    for (let i = 0; i < this.buildings.length; i += 2) {
      const b = this.buildings[i];
      if (b.h < 4.6) continue;
      const w = Math.min(b.w * 0.65, 5.2);
      const h = 1.15;
      const rect = atlas.rects[(i * 3) % atlas.rects.length];
      const quad = makeSignQuad(w, h, rect);
      quad.rotateY(b.yaw);
      const lz = b.d * 0.5 + 0.08;
      const wx = b.x + lz * Math.sin(b.yaw);
      const wz = b.z + lz * Math.cos(b.yaw);
      quad.translate(wx, b.baseY + fullHeight, wz);
      geos.push(quad);
    }

    if (geos.length === 0) {
      atlas.texture.dispose();
      return;
    }

    const merged = mergePlain(geos);
    if (!merged) {
      atlas.texture.dispose();
      return;
    }
    const mat = new THREE.MeshStandardMaterial({
      map: atlas.texture,
      emissiveMap: atlas.texture,
      emissive: 0xffffff,
      emissiveIntensity: 0,
      roughness: 0.55,
      metalness: 0.05,
      side: THREE.DoubleSide,
    });
    this.addNightMaterial(mat, 0, 2.2);
    const mesh = new THREE.Mesh(merged, mat);
    mesh.name = 'shop-signs';
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    this.group.add(mesh);
  }

  private buildPlaza(pose: LandmarkPose): void {
    const plazaTex = makePlazaTexture();
    plazaTex.repeat.set(4, 4);
    const plazaMat = new THREE.MeshStandardMaterial({
      map: plazaTex,
      roughness: 0.92,
      metalness: 0.02,
    });
    const discGeo = new THREE.CircleGeometry(13, 48);
    discGeo.rotateX(-Math.PI / 2);
    const discPos = discGeo.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < discPos.count; i++) {
      const wx = pose.x + discPos.getX(i);
      const wz = pose.z + discPos.getZ(i);
      discPos.setY(i, this.world.heightAt(wx, wz) - pose.y + 0.06);
    }
    discPos.needsUpdate = true;
    discGeo.computeVertexNormals();
    discGeo.computeBoundingSphere();
    const disc = new THREE.Mesh(discGeo, plazaMat);
    disc.position.set(pose.x, pose.y, pose.z);
    disc.receiveShadow = true;
    disc.name = 'plaza';
    this.group.add(disc);

    const borderMat = new THREE.MeshStandardMaterial({
      color: 0x8f877a,
      roughness: 0.85,
      metalness: 0.02,
    });
    const borderGeo = new THREE.TorusGeometry(13, 0.32, 6, 64);
    borderGeo.rotateX(Math.PI / 2);
    const borderPos = borderGeo.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < borderPos.count; i++) {
      const wx = pose.x + borderPos.getX(i);
      const wz = pose.z + borderPos.getZ(i);
      borderPos.setY(i, this.world.heightAt(wx, wz) - pose.y + 0.18);
    }
    borderPos.needsUpdate = true;
    borderGeo.computeVertexNormals();
    borderGeo.computeBoundingSphere();
    const border = new THREE.Mesh(borderGeo, borderMat);
    border.position.set(pose.x, pose.y, pose.z);
    border.receiveShadow = true;
    this.group.add(border);

    const parts: ColoredPart[] = [];
    // Ground the basin at the lowest terrain point under its rim so the
    // downhill edge never floats; the uphill wall simply sinks a little.
    let basinY = pose.y;
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      const h = this.world.heightAt(
        pose.x + Math.cos(a) * 4.7,
        pose.z + Math.sin(a) * 4.7,
      );
      if (h < basinY) basinY = h;
    }
    const drop = basinY - pose.y;
    const basin = new THREE.CylinderGeometry(4.4, 4.7, 0.8, 24, 1);
    basin.translate(0, 0.4 + drop, 0);
    parts.push([basin, 0xb8b0a2]);
    const rim = new THREE.TorusGeometry(4.35, 0.28, 8, 32);
    rim.rotateX(Math.PI / 2);
    rim.translate(0, 0.85 + drop, 0);
    parts.push([rim, 0x9a9183]);
    const pedestal = new THREE.CylinderGeometry(0.55, 0.75, 2.6, 12, 1);
    pedestal.translate(0, 2.1 + drop, 0);
    parts.push([pedestal, 0xa89f90]);
    const bowl = new THREE.CylinderGeometry(2.1, 1.2, 0.5, 16, 1);
    bowl.translate(0, 3.3 + drop, 0);
    parts.push([bowl, 0xb8b0a2]);
    const spout = new THREE.CylinderGeometry(0.18, 0.35, 1.1, 8, 1);
    spout.translate(0, 4.0 + drop, 0);
    parts.push([spout, 0x9a9183]);

    // Benches around the rim, each grounded at its own spot height.
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + Math.PI * 0.25;
      const bx = Math.cos(a) * 9.5;
      const bz = Math.sin(a) * 9.5;
      const benchY =
        this.world.heightAt(pose.x + bx, pose.z + bz) - pose.y;
      const seat = new THREE.BoxGeometry(2.4, 0.18, 0.7);
      seat.rotateY(-a);
      seat.translate(bx, 0.48 + benchY, bz);
      parts.push([seat, 0x6b4a2e]);
      const legL = new THREE.BoxGeometry(0.14, 0.46, 0.6);
      legL.rotateY(-a);
      legL.translate(bx + Math.cos(a) * 0.9, 0.23 + benchY, bz + Math.sin(a) * 0.9);
      parts.push([legL, 0x3a3f46]);
      const legR = legL.clone();
      legR.translate(-Math.cos(a) * 1.8, 0, -Math.sin(a) * 1.8);
      parts.push([legR, 0x3a3f46]);
    }

    const stone = mergeColored(parts);
    const stoneMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.9,
      metalness: 0.02,
    });
    const fountain = new THREE.Mesh(stone, stoneMat);
    fountain.position.set(pose.x, pose.y, pose.z);
    fountain.castShadow = true;
    fountain.receiveShadow = true;
    fountain.name = 'plaza-fountain';
    this.group.add(fountain);

    const waterMat = new THREE.MeshStandardMaterial({
      color: 0x4a8fb8,
      emissive: 0x0a2a3a,
      emissiveIntensity: 0.25,
      roughness: 0.12,
      metalness: 0.1,
      transparent: true,
      opacity: 0.86,
    });
    const water = new THREE.Mesh(new THREE.CircleGeometry(3.9, 32), waterMat);
    water.rotation.x = -Math.PI / 2;
    water.position.set(pose.x, basinY + 0.98, pose.z);
    water.receiveShadow = false;
    water.name = 'plaza-water';
    this.group.add(water);

    this.addCollider(pose.x, basinY, pose.z, 4.7, 1.2, 'rock');
    /* Low torus border ring: capsule chain matching the visible rim. */
    const rimSegments = 32;
    for (let i = 0; i < rimSegments; i++) {
      const a0 = (i / rimSegments) * Math.PI * 2;
      const a1 = ((i + 1) / rimSegments) * Math.PI * 2;
      const ax = pose.x + Math.cos(a0) * 13;
      const az = pose.z + Math.sin(a0) * 13;
      const bx = pose.x + Math.cos(a1) * 13;
      const bz = pose.z + Math.sin(a1) * 13;
      const base = this.world.heightAt((ax + bx) * 0.5, (az + bz) * 0.5);
      this.addCapsule(ax, az, bx, bz, 0.32, base - 0.15, base + 0.5, 'rock', 'wall', `plaza-rim-${i}`);
    }
    /* Plaza benches: OBBs matching each 2.4 x 0.7 seat and legs. */
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + Math.PI * 0.25;
      const bx = pose.x + Math.cos(a) * 9.5;
      const bz = pose.z + Math.sin(a) * 9.5;
      const benchBase = this.world.heightAt(bx, bz);
      this.addBox(bx, benchBase, bz, 0.38, 1.22, -a, 0.62, 'rock', 'bench', `bench-${i}`);
    }
  }

  private buildTownHall(pose: LandmarkPose): void {
    const parts: ColoredPart[] = [];
    const stone = 0xb3a58f;
    const trim = 0x8d8170;

    parts.push(makeBoxPart(19, 0.8, 13, 0, 0.4, 0, trim));
    parts.push(makeBoxPart(18, 9, 12, 0, 4.9, 0, stone));
    parts.push(makeBoxPart(19, 0.6, 13, 0, 9.2, 0, trim));
    // Steps.
    parts.push(makeBoxPart(12, 0.28, 1.6, 0, 0.14, 7.2, 0x9a9183));
    parts.push(makeBoxPart(11, 0.28, 1.2, 0, 0.42, 6.8, 0x9a9183));
    // Portico columns and canopy.
    for (const cx of [-6, -2, 2, 6]) {
      parts.push(makeCylPart(0.32, 0.38, 8, 10, cx, 4.6, 6.7, 0xc8bba4));
    }
    parts.push(makeBoxPart(12, 0.6, 2.8, 0, 8.8, 6.8, trim));
    // Clock tower + pyramidal roof.
    parts.push(makeBoxPart(6, 14, 6, 0, 16.4, -1, stone));
    parts.push(makeBoxPart(6.7, 0.5, 6.7, 0, 23.3, -1, trim));
    const towerRoof = new THREE.ConeGeometry(4.8, 3.4, 4, 1);
    towerRoof.rotateY(Math.PI / 4);
    towerRoof.translate(0, 25.2, -1);
    parts.push([towerRoof, 0x3a4048]);
    // Flag pole (the flag itself is a textured quad below).
    parts.push(makeCylPart(0.06, 0.08, 5, 6, 0, 29.0, -1, 0x8a8f96));

    const geo = mergeColored(parts);
    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.9,
      metalness: 0.02,
    });
    const hall = new THREE.Mesh(geo, mat);
    hall.position.set(pose.x, pose.y, pose.z);
    hall.rotation.y = pose.yaw;
    hall.castShadow = true;
    hall.receiveShadow = true;
    hall.name = 'town-hall';
    this.group.add(hall);

    // Clock faces on all four sides of the tower.
    const clockTex = makeClockTexture();
    const clockMat = new THREE.MeshStandardMaterial({
      map: clockTex,
      emissiveMap: clockTex,
      emissive: 0xffffff,
      emissiveIntensity: 0.12,
      roughness: 0.62,
      metalness: 0.02,
    });
    this.addNightMaterial(clockMat, 0.12, 0.85);
    const clockGeos: THREE.BufferGeometry[] = [];
    // Tower is 6x6 centred at local z = -1: front face z = 2, back z = -4.
    const faces: ReadonlyArray<readonly [number, number, number]> = [
      [0, 2.05, 0],
      [0, -4.05, Math.PI],
      [3.05, -1, Math.PI / 2],
      [-3.05, -1, -Math.PI / 2],
    ];
    const cos = Math.cos(pose.yaw);
    const sin = Math.sin(pose.yaw);
    for (const [lx, lz, faceYaw] of faces) {
      const quad = makeSignQuad(4.2, 4.2, { u0: 0, v0: 0, u1: 1, v1: 1 });
      quad.rotateY(pose.yaw + faceYaw);
      const wx = pose.x + lx * cos + lz * sin;
      const wz = pose.z - lx * sin + lz * cos;
      quad.translate(wx, pose.y + 21.4, wz);
      clockGeos.push(quad);
    }
    const clockMerged = mergePlain(clockGeos);
    if (clockMerged) {
      const clocks = new THREE.Mesh(clockMerged, clockMat);
      clocks.name = 'town-hall-clock';
      clocks.castShadow = false;
      clocks.receiveShadow = false;
      this.group.add(clocks);
    }

    const flagTex = makeFlagTexture();
    const flagMat = new THREE.MeshStandardMaterial({
      map: flagTex,
      side: THREE.DoubleSide,
      roughness: 0.85,
      metalness: 0,
    });
    const flagGeo = makeSignQuad(2.6, 1.6, { u0: 0, v0: 0, u1: 1, v1: 1 });
    flagGeo.rotateY(pose.yaw);
    const flagLx = 1.35;
    const flagLz = -1;
    flagGeo.translate(
      pose.x + flagLx * cos + flagLz * sin,
      pose.y + 30.6,
      pose.z - flagLx * sin + flagLz * cos,
    );
    const flag = new THREE.Mesh(flagGeo, flagMat);
    flag.name = 'town-hall-flag';
    flag.castShadow = false;
    this.group.add(flag);

    /* OBBs matching the mesh local layout (local +Z faces the road): main
       hall, steps, portico columns, canopy slab and clock tower. */
    const hallLocal = (lx: number, lz: number): { x: number; z: number } => ({
      x: pose.x + lx * cos + lz * sin,
      z: pose.z - lx * sin + lz * cos,
    });
    this.addBox(pose.x, pose.y, pose.z, 6.55, 9.55, pose.yaw, 9.5, 'building');
    const hallSteps = hallLocal(0, 7.2);
    this.addBox(hallSteps.x, pose.y, hallSteps.z, 0.85, 6.05, pose.yaw, 0.56, 'building');
    for (const cx of [-6, -2, 2, 6]) {
      const col = hallLocal(cx, 6.7);
      this.addCollider(col.x, pose.y, col.z, 0.42, 8.8, 'building');
    }
    const canopy = hallLocal(0, 6.8);
    this.addBox(canopy.x, pose.y + 8.5, canopy.z, 1.4, 6.0, pose.yaw, 0.6, 'building');
    const tower = hallLocal(0, -1);
    this.addBox(tower.x, pose.y + 9.4, tower.z, 3.1, 3.1, pose.yaw, 14, 'building');
  }

  private buildChurch(pose: LandmarkPose): void {
    const parts: ColoredPart[] = [];
    const stone = 0xa89a86;
    const roof = 0x4a3f3a;

    parts.push(makeBoxPart(10, 0.5, 19, 0, 0.25, 0, 0x8d8170));
    parts.push(makeBoxPart(9, 8, 18, 0, 4.25, 0, stone));
    const gable = createGableRoof(10.5, 3.5, 18.8);
    gable.translate(0, 8.5, 0);
    parts.push([gable, roof]);
    parts.push(makeBoxPart(5, 14, 5, 0, 7, 6.5, stone));
    const spire = new THREE.ConeGeometry(3.4, 7, 8, 1);
    spire.translate(0, 17.5, 6.5);
    parts.push([spire, 0x3a4048]);
    parts.push(makeBoxPart(0.18, 2.4, 0.18, 0, 22.2, 6.5, 0x8a8f96));
    parts.push(makeBoxPart(1.4, 0.18, 0.18, 0, 22.7, 6.5, 0x8a8f96));
    parts.push(makeBoxPart(2, 3, 0.25, 0, 1.5, 9.05, 0x2e241e));
    for (const z of [-6, 0, 6]) {
      parts.push(makeBoxPart(0.5, 4, 0.8, -4.75, 2.2, z, 0x8d8170));
      parts.push(makeBoxPart(0.5, 4, 0.8, 4.75, 2.2, z, 0x8d8170));
    }

    const geo = mergeColored(parts);
    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.9,
      metalness: 0.02,
    });
    const church = new THREE.Mesh(geo, mat);
    church.position.set(pose.x, pose.y, pose.z);
    church.rotation.y = pose.yaw;
    church.castShadow = true;
    church.receiveShadow = true;
    church.name = 'church';
    this.group.add(church);

    const winMat = new THREE.MeshStandardMaterial({
      color: 0x2a2340,
      emissive: 0x7a4ad0,
      emissiveIntensity: 0.3,
      roughness: 0.35,
      metalness: 0.1,
    });
    this.addNightMaterial(winMat, 0.25, 0.9);
    const winGeos: THREE.BufferGeometry[] = [];
    const cos = Math.cos(pose.yaw);
    const sin = Math.sin(pose.yaw);
    const addWindow = (lx: number, ly: number, lz: number, faceYaw: number, w: number, h: number): void => {
      const plane = new THREE.PlaneGeometry(w, h);
      plane.rotateY(pose.yaw + faceYaw);
      const wx = pose.x + lx * cos + lz * sin;
      const wz = pose.z - lx * sin + lz * cos;
      plane.translate(wx, pose.y + ly, wz);
      winGeos.push(plane);
    };
    for (const z of [-4, 0, 4]) {
      addWindow(-4.56, 4.5, z, -Math.PI / 2, 1.2, 3.0);
      addWindow(4.56, 4.5, z, Math.PI / 2, 1.2, 3.0);
    }
    addWindow(0, 5.1, 9.06, 0, 1.4, 3.4);
    const winMerged = mergePlain(winGeos);
    if (winMerged) {
      const windows = new THREE.Mesh(winMerged, winMat);
      windows.name = 'church-windows';
      windows.castShadow = false;
      this.group.add(windows);
    }

    const cosC = Math.cos(pose.yaw);
    const sinC = Math.sin(pose.yaw);
    const local = (lx: number, lz: number): { x: number; z: number } => ({
      x: pose.x + lx * cosC + lz * sinC,
      z: pose.z - lx * sinC + lz * cosC,
    });
    /* Base plinth, nave, front tower and buttresses are solid OBBs matching
       the mesh (the gable roof and spire are above car height). */
    this.addBox(pose.x, pose.y, pose.z, 9.55, 5.05, pose.yaw, 0.5, 'building');
    this.addBox(pose.x, pose.y, pose.z, 9.1, 4.6, pose.yaw, 8.5, 'building');
    const steeple = local(0, 6.5);
    this.addBox(steeple.x, pose.y, steeple.z, 2.6, 2.6, pose.yaw, 14.2, 'building');
    for (const bz of [-6, 0, 6]) {
      for (const bx of [-4.78, 4.78]) {
        const b = local(bx, bz);
        this.addBox(b.x, pose.y, b.z, 0.45, 0.3, pose.yaw, 4.2, 'building');
      }
    }
  }

  private buildGasStation(pose: LandmarkPose): void {
    const parts: ColoredPart[] = [];
    // Shop at the back of the lot.
    parts.push(makeBoxPart(10, 3.6, 6, 0, 1.8, -8, 0xc8c2b4));
    parts.push(makeBoxPart(10.6, 0.3, 6.6, 0, 3.75, -8, 0x4a4f56));
    parts.push(makeBoxPart(10.2, 0.35, 0.4, 0, 3.1, -5, 0xd8d2c4));
    // Canopy and columns.
    parts.push(makeBoxPart(16, 0.7, 10, 0, 5.6, 0, 0xe8e4dc));
    for (const cx of [-6, 6]) {
      for (const cz of [-3.5, 3.5]) {
        parts.push(makeCylPart(0.26, 0.3, 5.6, 10, cx, 2.8, cz, 0x8a9098));
      }
    }
    // Pumps.
    for (const px of [-3, 3]) {
      parts.push(makeBoxPart(0.9, 1.6, 0.5, px, 0.8, 0, 0xc8402e));
      parts.push(makeBoxPart(0.95, 0.25, 0.55, px, 1.72, 0, 0xe8e4dc));
    }
    // Price-board support post (the board itself is a textured quad below).
    parts.push(makeCylPart(0.12, 0.16, 4.9, 8, -10, 2.45, 7, 0x8a9098));

    const geo = mergeColored(parts);
    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.82,
      metalness: 0.05,
    });
    const station = new THREE.Mesh(geo, mat);
    station.position.set(pose.x, pose.y, pose.z);
    station.rotation.y = pose.yaw;
    station.castShadow = true;
    station.receiveShadow = true;
    station.name = 'gas-station';
    this.group.add(station);

    // Canopy downlights (emissive at night).
    const lightGeos: THREE.BufferGeometry[] = [];
    for (const lx of [-4, 4]) {
      for (const lz of [-2.5, 2.5]) {
        const box = new THREE.BoxGeometry(1.2, 0.12, 0.5);
        box.translate(lx, 5.18, lz);
        lightGeos.push(box);
      }
    }
    const lightMerged = mergePlain(lightGeos);
    if (lightMerged) {
      const lightMat = new THREE.MeshStandardMaterial({
        color: 0xfff0cf,
        emissive: 0xffc27a,
        emissiveIntensity: 0.1,
        roughness: 0.4,
      });
      this.addNightMaterial(lightMat, 0.1, 2.6);
      const lights = new THREE.Mesh(lightMerged, lightMat);
      lights.position.set(pose.x, pose.y, pose.z);
      lights.rotation.y = pose.yaw;
      lights.name = 'gas-canopy-lights';
      lights.castShadow = false;
      this.group.add(lights);
    }

    // Price board faces the road.
    if (this.signAtlas && this.signAtlasMat) {
      const sign = makeSignQuad(4.8, 2.2, this.signAtlas.fuel);
      sign.rotateY(pose.yaw);
      const lx = -10;
      const lz = 7;
      const cos = Math.cos(pose.yaw);
      const sin = Math.sin(pose.yaw);
      sign.translate(pose.x + lx * cos + lz * sin, pose.y + 4.8, pose.z - lx * sin + lz * cos);
      const signMesh = new THREE.Mesh(sign, this.signAtlasMat);
      signMesh.name = 'gas-price-sign';
      signMesh.castShadow = false;
      this.group.add(signMesh);
    }

    const cos = Math.cos(pose.yaw);
    const sin = Math.sin(pose.yaw);
    const toWorld = (lx: number, lz: number): { x: number; z: number } => ({
      x: pose.x + lx * cos + lz * sin,
      z: pose.z - lx * sin + lz * cos,
    });
    /* Geometry-matched colliders: shop block, canopy columns, pump islands
       and the price-board post. The canopy slab itself is overhead. */
    const shop = toWorld(0, -8);
    this.addBox(shop.x, pose.y, shop.z, 3.35, 5.35, pose.yaw, 3.95, 'building');
    for (const cx of [-6, 6]) {
      for (const cz of [-3.5, 3.5]) {
        const p = toWorld(cx, cz);
        this.addCollider(p.x, pose.y, p.z, 0.34, 5.6, 'pole');
      }
    }
    for (const px of [-3, 3]) {
      const p = toWorld(px, 0);
      this.addBox(p.x, pose.y, p.z, 0.3, 0.5, pose.yaw, 1.9, 'pole');
    }
    const price = toWorld(-10, 7);
    this.addCollider(price.x, pose.y, price.z, 0.2, 4.9, 'pole');
  }

  private buildWaterTower(pose: LandmarkPose): void {
    const parts: ColoredPart[] = [];
    const baseY = 0.4;
    const tankBottom = 12;
    const legs: ReadonlyArray<readonly [number, number]> = [
      [-4, -4],
      [4, -4],
      [4, 4],
      [-4, 4],
    ];
    for (const [lx, lz] of legs) {
      parts.push(
        cylinderBetween(
          lx, baseY, lz,
          lx * 0.62, tankBottom, lz * 0.62,
          0.24, 0.18, 6, 0x6b7078,
        ),
      );
    }
    const legRadius = (y: number): number => {
      const t = (y - baseY) / (tankBottom - baseY);
      return 1 + (0.62 - 1) * t;
    };
    for (let i = 0; i < 4; i++) {
      const a = legs[i];
      const b = legs[(i + 1) % 4];
      for (const y of [5.5, 10.5]) {
        const f = legRadius(y);
        parts.push(
          cylinderBetween(
            a[0] * f, y, a[1] * f,
            b[0] * f, y, b[1] * f,
            0.1, 0.1, 5, 0x5a6068,
          ),
        );
      }
    }
    const rail = new THREE.TorusGeometry(5.1, 0.09, 5, 32);
    rail.rotateX(Math.PI / 2);
    rail.translate(0, 19.2, 0);
    parts.push([rail, 0x6b7078]);
    const ladder = new THREE.BoxGeometry(0.5, 11.5, 0.12);
    ladder.translate(4.6, 6.4, 0);
    parts.push([ladder, 0x5a6068]);

    const legsGeo = mergeColored(parts);
    const legsMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.72,
      metalness: 0.28,
    });
    const legsMesh = new THREE.Mesh(legsGeo, legsMat);
    legsMesh.position.set(pose.x, pose.y, pose.z);
    legsMesh.rotation.y = pose.yaw;
    legsMesh.castShadow = true;
    legsMesh.receiveShadow = true;
    legsMesh.name = 'water-tower-legs';
    this.group.add(legsMesh);

    const tankTex = makeWaterTowerTexture();
    tankTex.repeat.set(2, 1);
    const tankMat = new THREE.MeshStandardMaterial({
      map: tankTex,
      roughness: 0.7,
      metalness: 0.2,
    });
    const tankGeo = new THREE.CylinderGeometry(5, 5, 7, 20, 1);
    tankGeo.translate(0, 15.5, 0);
    const tank = new THREE.Mesh(tankGeo, tankMat);
    tank.position.set(pose.x, pose.y, pose.z);
    tank.rotation.y = pose.yaw;
    tank.castShadow = true;
    tank.receiveShadow = true;
    tank.name = 'water-tower-tank';
    this.group.add(tank);

    const capGeo = new THREE.ConeGeometry(5.2, 2, 20, 1);
    capGeo.translate(0, 20, 0);
    const cap = new THREE.Mesh(capGeo, tankMat);
    cap.position.set(pose.x, pose.y, pose.z);
    cap.rotation.y = pose.yaw;
    cap.castShadow = true;
    cap.name = 'water-tower-cap';
    this.group.add(cap);

    /* Water tower: the tank (y 12..21) is overhead and non-solid for the car;
       the four splayed legs and the ladder meet the ground and are solid. */
    const wcos = Math.cos(pose.yaw);
    const wsin = Math.sin(pose.yaw);
    const wLocal = (lx: number, lz: number): { x: number; z: number } => ({
      x: pose.x + lx * wcos + lz * wsin,
      z: pose.z - lx * wsin + lz * wcos,
    });
    for (const lx of [-4, 4]) {
      for (const lz of [-4, 4]) {
        const leg = wLocal(lx, lz);
        this.addCollider(leg.x, pose.y, leg.z, 0.32, 12, 'pole');
      }
    }
    const ladderPos = wLocal(4.6, 0);
    this.addBox(ladderPos.x, pose.y + 0.5, ladderPos.z, 0.09, 0.28, pose.yaw, 11.6, 'pole');
    this.addCollider(pose.x, pose.y + 12, pose.z, 5.2, 9, 'building');
  }

  private buildStreetlights(spline: RoadSpline): void {
    const rng = mulberry32(SEED_LIGHTS);
    const lights: StreetLightRecord[] = [];
    const halfW = spline.width * 0.5;
    const count = clamp(Math.floor(spline.length / TOWN_LIGHT_SPACING), 8, 80);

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
      if (this.nearOpenRoadEnd(x, z, 10)) continue;
      if (this.overRoadway(x, z, 0.8)) continue;
      const y = this.world.heightAt(x, z);
      const faceX = -nx * side;
      const faceZ = -nz * side;
      const yaw = Math.atan2(faceX, faceZ);
      lights.push({
        x,
        y,
        z,
        headX: x + faceX * 0.72,
        headY: y + 6.35,
        headZ: z + faceZ * 0.72,
        yaw,
      });
    }

    if (this.plazaPose) {
      const plaza = this.plazaPose;
      for (let i = 0; i < 4; i++) {
        const a = (i / 4) * Math.PI * 2 + Math.PI * 0.25;
        const dx = Math.cos(a);
        const dz = Math.sin(a);
        const x = plaza.x + dx * 11.2;
        const z = plaza.z + dz * 11.2;
        const y = this.world.heightAt(x, z);
        const faceX = -dx;
        const faceZ = -dz;
        lights.push({
          x,
          y,
          z,
          headX: x + faceX * 0.72,
          headY: y + 6.35,
          headZ: z + faceZ * 0.72,
          yaw: Math.atan2(faceX, faceZ),
        });
      }
    }

    if (lights.length === 0) return;

    const poleParts: ColoredPart[] = [];
    const shaft = new THREE.CylinderGeometry(0.09, 0.15, 6.4, 6, 1);
    shaft.translate(0, 3.2, 0);
    poleParts.push([shaft, 0x2c3038]);
    const arm = new THREE.BoxGeometry(0.08, 0.08, 0.9);
    arm.translate(0, 6.35, 0.45);
    poleParts.push([arm, 0x2c3038]);
    const base = new THREE.CylinderGeometry(0.22, 0.28, 0.4, 8, 1);
    base.translate(0, 0.2, 0);
    poleParts.push([base, 0x3a3f46]);
    const poleGeo = mergeColored(poleParts);
    const poleMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.55,
      metalness: 0.45,
    });
    const poles = new THREE.InstancedMesh(poleGeo, poleMat, lights.length);
    poles.name = 'streetlight-poles';
    poles.castShadow = true;
    poles.receiveShadow = true;
    this.group.add(poles);

    const headGeo = new THREE.SphereGeometry(0.4, 10, 8);
    const headMat = new THREE.MeshStandardMaterial({
      color: 0xfff0cf,
      emissive: 0xffb352,
      emissiveIntensity: 0.1,
      roughness: 0.35,
      metalness: 0,
    });
    this.addNightMaterial(headMat, 0.1, 3.2);
    const heads = new THREE.InstancedMesh(headGeo, headMat, lights.length);
    heads.name = 'streetlight-heads';
    heads.castShadow = false;
    heads.receiveShadow = false;
    this.group.add(heads);

    for (let i = 0; i < lights.length; i++) {
      const light = lights[i];
      this.quatScratch.setFromAxisAngle(this.upAxis, light.yaw);
      this.posScratch.set(light.x, light.y, light.z);
      this.scaleScratch.set(1, 1, 1);
      this.matrixScratch.compose(this.posScratch, this.quatScratch, this.scaleScratch);
      poles.setMatrixAt(i, this.matrixScratch);

      this.quatScratch.identity();
      this.posScratch.set(light.headX, light.headY, light.headZ);
      this.scaleScratch.set(1, 0.72, 1);
      this.matrixScratch.compose(this.posScratch, this.quatScratch, this.scaleScratch);
      heads.setMatrixAt(i, this.matrixScratch);

      this.streetLightX.push(light.headX);
      this.streetLightY.push(light.headY);
      this.streetLightZ.push(light.headZ);
      /* Shaft r 0.15 + base flange r 0.28 -> 0.27 circle covers the base. */
      this.addCollider(light.x, light.y, light.z, 0.27, 6.4, 'pole');
    }

    poles.instanceMatrix.needsUpdate = true;
    heads.instanceMatrix.needsUpdate = true;
    poles.computeBoundingSphere();
    heads.computeBoundingSphere();
    this.poolUsed = new Uint8Array(this.streetLightX.length);
    this.stats.streetlights = lights.length;
  }

  private buildPoolLights(): void {
    for (let i = 0; i < POOL_LIGHT_COUNT; i++) {
      const light = new THREE.PointLight(0xffc27a, 0, POOL_LIGHT_DISTANCE, 2);
      light.castShadow = false;
      light.visible = false;
      this.group.add(light);
      this.poolLights.push(light);
    }
  }

  // -------------------------------------------------------------------------
  // Nature: forests, shrubs, rocks, roadside delineators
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
      { geo: createPineGeometry(true), capacity: 1500 },
      { geo: createPineGeometry(false), capacity: 1050 },
      { geo: createBroadleafGeometry(), capacity: 1200 },
    ];
    const builders = specs.map(
      (s, i) => new ChunkedInstances(`trees-${i}`, false, true, 900),
    );
    const filled = specs.map(() => 0);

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
      if (y < SEA_LEVEL + 1.2 || isBridgeCoord(x, z)) continue;

      // Denser at mid elevations, sparse above y > 70.
      const elevT = (y - minH) / span;
      let density = 1 - Math.abs(elevT - 0.42) * 0.7;
      if (y > 70) density *= 0.12;
      else if (y > 45) density *= 0.12 + 0.88 * (1 - (y - 45) / 25);
      if (density < 0.05) density = 0.05;
      if (rng() > density) continue;

      if (this.world.normalAt(x, z, this.normalScratch).y < TREE_MAX_SLOPE_NORMAL_Y) continue;
      if (!this.isClearOfRoads(x, z, TREE_ROAD_CLEARANCE)) continue;
      if (this.overlapsSpot(x, z, 2)) continue;

      const roll = rng();
      const desired = roll < 0.42 ? 0 : roll < 0.68 ? 1 : 2;
      let idx = -1;
      for (let k = 0; k < builders.length; k++) {
        const j = (desired + k) % builders.length;
        if (filled[j] < specs[j].capacity) {
          idx = j;
          break;
        }
      }
      if (idx < 0) break;

      const scale = rand(rng, 0.75, 1.35);
      const yaw = rng() * Math.PI * 2;
      const squash = rand(rng, 0.86, 1.18);
      this.quatScratch.setFromAxisAngle(this.upAxis, yaw);
      this.posScratch.set(x, y - 0.15 * scale, z);
      this.scaleScratch.set(scale * squash, scale, scale * squash);
      this.matrixScratch.compose(this.posScratch, this.quatScratch, this.scaleScratch);

      // Subtle green/gold tint around white; multiplies vertex colors.
      this.colorScratch.setHSL(rand(rng, 0.2, 0.33), 0.22, rand(rng, 0.78, 1.0));
      builders[idx].add(x, z, this.matrixScratch, this.colorScratch);
      filled[idx]++;
      placed++;

      /* Trunk-only collider: base radius + 5 cm skin x uniform XZ scale;
         canopy tiers and branches are above car height (non-solid). */
      const trunkBase = idx === 2 ? 0.42 : 0.34;
      const speciesTop = idx === 0 ? 9.5 : idx === 1 ? 6.35 : 6.65;
      const trunkR = trunkBase * scale * squash + 0.05;
      const treeBase = y - 0.15 * scale;
      this.addCollider(
        x,
        treeBase,
        z,
        trunkR,
        (speciesTop + 0.15) * scale,
        'tree',
        'tree',
        `tree-${placed}`,
      );
    }

    let built = 0;
    for (let i = 0; i < builders.length; i++) {
      built += builders[i].build(this.group, specs[i].geo, material);
    }
    this.stats.trees = built;
  }

  private buildShrubs(): void {
    const rng = mulberry32(SEED_SHRUBS);
    const geo = createShrubGeometry();
    const material = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.95,
      metalness: 0,
      flatShading: true,
    });
    const builder = new ChunkedInstances('shrubs', false, true, 1000);

    const half = this.world.size * 0.5 - WORLD_MARGIN;
    let placed = 0;
    for (let attempt = 0; attempt < BUSH_MAX_ATTEMPTS && placed < BUSH_TARGET; attempt++) {
      const x = rand(rng, -half, half);
      const z = rand(rng, -half, half);
      const y = this.world.heightAt(x, z);
      if (y < SEA_LEVEL + 1.0 || isBridgeCoord(x, z)) continue;
      if (this.world.normalAt(x, z, this.normalScratch).y < SHRUB_MAX_SLOPE_NORMAL_Y) continue;
      if (!this.isClearOfRoads(x, z, 4.5)) continue;
      if (this.overlapsSpot(x, z, 1.5)) continue;
      if (rng() < 0.2) continue;

      const scale = rand(rng, 0.55, 1.3);
      this.quatScratch.setFromAxisAngle(this.upAxis, rng() * Math.PI * 2);
      this.posScratch.set(x, y - 0.06 * scale, z);
      this.scaleScratch.set(scale * rand(rng, 0.85, 1.2), scale, scale * rand(rng, 0.85, 1.2));
      this.matrixScratch.compose(this.posScratch, this.quatScratch, this.scaleScratch);
      this.colorScratch.setHSL(rand(rng, 0.22, 0.36), 0.3, rand(rng, 0.72, 1.0));
      builder.add(x, z, this.matrixScratch, this.colorScratch);
      placed++;
    }

    this.stats.shrubs = builder.build(this.group, geo, material);
  }

  private buildRocks(): void {
    const rng = mulberry32(SEED_ROCKS);
    const material = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.96,
      metalness: 0.02,
      flatShading: true,
    });

    const specs: Array<{ geo: THREE.BufferGeometry; capacity: number }> = [
      { geo: createRockGeometry(0), capacity: 200 },
      { geo: createRockGeometry(1), capacity: 170 },
      { geo: createRockGeometry(2), capacity: 170 },
    ];
    const builders = specs.map((_, i) => new ChunkedInstances(`rocks-${i}`, true, true, 1000));
    const filled = specs.map(() => 0);

    const half = this.world.size * 0.5 - WORLD_MARGIN;
    let placed = 0;
    for (let attempt = 0; attempt < ROCK_MAX_ATTEMPTS && placed < ROCK_TARGET; attempt++) {
      const x = rand(rng, -half, half);
      const z = rand(rng, -half, half);
      const y = this.world.heightAt(x, z);
      if (y < SEA_LEVEL + 0.6 || isBridgeCoord(x, z)) continue;
      const ny = this.world.normalAt(x, z, this.normalScratch).y;
      if (ny < ROCK_MAX_SLOPE_NORMAL_Y) continue;
      if (!this.isClearOfRoads(x, z, ROCK_ROAD_CLEARANCE)) continue;
      if (this.overlapsSpot(x, z, 0.5)) continue;

      const boulder = rng() < 0.12 && ny < 0.94;
      const sBase = boulder ? rand(rng, 1.6, 3.0) : rand(rng, 0.35, 1.25);
      const desired = Math.floor(rng() * builders.length);
      let idx = -1;
      for (let k = 0; k < builders.length; k++) {
        const j = (desired + k) % builders.length;
        if (filled[j] < specs[j].capacity) {
          idx = j;
          break;
        }
      }
      if (idx < 0) break;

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

      const tone = rand(rng, 0.32, 0.62);
      const warm = rand(rng, 0.92, 1.08);
      this.colorScratch.setRGB(tone * warm, tone, tone / warm);
      builders[idx].add(x, z, this.matrixScratch, this.colorScratch);
      filled[idx]++;
      placed++;

      /* Conservative radius from the transformed mesh extent (icosahedron
         radius 1 with radial noise up to 1.26 x scale, plus tilt). Vertical
         span accounts for the ground sink (centre sits at y - 0.28*sy). */
      const radius = Math.max(sx, sz) * 1.26 + 0.04;
      this.addCollider(
        x,
        y - sy * 1.54,
        z,
        radius,
        sy * 2.52,
        'rock',
        'rock',
        `rock-${placed}`,
      );
    }

    let built = 0;
    for (let i = 0; i < builders.length; i++) {
      built += builders[i].build(this.group, specs[i].geo, material);
    }
    this.stats.rocks = built;
  }

  private buildGrass(): void {
    const splines = this.roads.splines;
    if (splines.length === 0) return;
    const rng = mulberry32(SEED_GRASS);
    const flowerRng = mulberry32(SEED_FLOWERS);
    const totalLength = splines.reduce((sum, sp) => sum + Math.max(0, sp.length), 0);
    if (totalLength <= 0) return;

    const grassMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 1,
      metalness: 0,
      side: THREE.DoubleSide,
    });
    const grassGeo = createGrassTuftGeometry();
    const grass = new ChunkedInstances('grass', false, true, 1200);

    const flowerMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.9,
      metalness: 0,
      side: THREE.DoubleSide,
    });
    const flowerGeo = createFlowerGeometry();
    const flowers = new ChunkedInstances('wildflowers', false, true, 1200);

    const lim = this.world.size * 0.5 - 4;
    let placed = 0;
    let flowerCount = 0;

    /* Every spline gets a quota proportional to its length so the whole
     * network (not just the first road) is dressed. Tufts grow in clumps just
     * outside the guardrail line, with a few dry weeds on the gravel shoulder
     * for close-up detail. */
    for (const spline of splines) {
      if (placed >= GRASS_TARGET) break;
      if (spline.samples.length === 0 || spline.length <= 0) continue;
      const share = Math.min(
        GRASS_TARGET - placed,
        Math.ceil((GRASS_TARGET * spline.length) / totalLength),
      );
      const halfW = spline.width * 0.5;
      let splinePlaced = 0;
      for (let d = 0; d < spline.length && splinePlaced < share; d += GRASS_STEP) {
        for (let side = -1; side <= 1 && splinePlaced < share; side += 2) {
          if (rng() > 0.84) continue;
          const shoulderWeeds = rng() < 0.12;
          const clumpN = shoulderWeeds
            ? 1 + Math.floor(rng() * 2)
            : 2 + Math.floor(rng() * 4);
          const center = shoulderWeeds
            ? halfW + 0.55 + rng() * 1.45
            : halfW + 2.55 + Math.pow(rng(), 1.45) * 12;
          this.sampleSpline(
            spline,
            d + rand(rng, -1.1, 1.1),
            this.pointScratch,
            this.tangentScratch,
          );
          const nx = -this.tangentScratch.z;
          const nz = this.tangentScratch.x;
          for (let k = 0; k < clumpN && splinePlaced < share && placed < GRASS_TARGET; k++) {
            const off = center + rand(rng, -1.45, 1.45);
            const along = rand(rng, -1.2, 1.2);
            const x =
              this.pointScratch.x +
              nx * side * off +
              this.tangentScratch.x * along;
            const z =
              this.pointScratch.z +
              nz * side * off +
              this.tangentScratch.z * along;
            if (Math.abs(x) > lim || Math.abs(z) > lim) continue;
            if (this.overlapsSpot(x, z, 0.45)) continue;
            if (this.roads.closest(x, z, halfW + (shoulderWeeds ? 0.35 : 2.38))) {
              continue;
            }
            if (this.world.surfaceAt(x, z) === 'asphalt') continue;
            if (this.world.normalAt(x, z, this.normalScratch).y < 0.68) continue;
            const y = this.world.heightAt(x, z);
            if (y < SEA_LEVEL + 1.0 || isBridgeCoord(x, z)) continue;
            const scale = shoulderWeeds
              ? rand(rng, 0.45, 0.78)
              : rand(rng, 0.85, 1.6);
            this.quatScratch.setFromAxisAngle(this.upAxis, rng() * Math.PI * 2);
            this.posScratch.set(x, y - 0.03, z);
            this.scaleScratch.set(
              scale * rand(rng, 0.8, 1.25),
              scale,
              scale * rand(rng, 0.8, 1.25),
            );
            this.matrixScratch.compose(
              this.posScratch,
              this.quatScratch,
              this.scaleScratch,
            );
            if (shoulderWeeds) {
              this.colorScratch.setHSL(
                rand(rng, 0.1, 0.17),
                rand(rng, 0.2, 0.34),
                rand(rng, 0.42, 0.58),
              );
            } else {
              this.colorScratch.setHSL(
                rand(rng, 0.2, 0.32),
                rand(rng, 0.28, 0.48),
                rand(rng, 0.48, 0.86),
              );
            }
            grass.add(x, z, this.matrixScratch, this.colorScratch);
            placed++;
            splinePlaced++;

            if (
              !shoulderWeeds &&
              flowerCount < FLOWER_TARGET &&
              flowerRng() < 0.17
            ) {
              const fx = x + rand(flowerRng, -0.8, 0.8);
              const fz = z + rand(flowerRng, -0.8, 0.8);
              if (Math.abs(fx) > lim || Math.abs(fz) > lim) continue;
              if (this.roads.closest(fx, fz, halfW + 2.35)) continue;
              if (this.overlapsSpot(fx, fz, 0.3)) continue;
              const fy = this.world.heightAt(fx, fz);
              const fs = rand(flowerRng, 0.95, 1.6);
              this.quatScratch.setFromAxisAngle(
                this.upAxis,
                flowerRng() * Math.PI * 2,
              );
              this.posScratch.set(fx, fy - 0.01, fz);
              this.scaleScratch.set(fs, fs, fs);
              this.matrixScratch.compose(
                this.posScratch,
                this.quatScratch,
                this.scaleScratch,
              );
              const roll = flowerRng();
              if (roll < 0.5) this.colorScratch.setHSL(0.13, 0.85, 0.66);
              else if (roll < 0.76) this.colorScratch.setHSL(0.78, 0.55, 0.72);
              else if (roll < 0.9) this.colorScratch.setHSL(0.58, 0.5, 0.68);
              else this.colorScratch.setHSL(0.12, 0.15, 0.95);
              flowers.add(fx, fz, this.matrixScratch, this.colorScratch);
              flowerCount++;
            }
          }
        }
      }
    }

    grass.build(this.group, grassGeo, grassMat);
    flowers.build(this.group, flowerGeo, flowerMat);
  }

  private buildHayBales(): void {
    const splines = this.roads.splines;
    if (splines.length === 0) return;
    const rng = mulberry32(SEED_HAY);
    const geo = new THREE.CylinderGeometry(0.62, 0.62, 1.2, 10, 1);
    geo.rotateZ(Math.PI / 2);
    const mat = new THREE.MeshStandardMaterial({
      color: 0xc9a45c,
      roughness: 0.95,
      metalness: 0,
    });
    const mesh = new THREE.InstancedMesh(geo, mat, HAY_TARGET);
    mesh.count = 0;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.name = 'hayBales';
    this.group.add(mesh);

    let filled = 0;
    for (const spline of splines) {
      if (filled >= HAY_TARGET) break;
      if (spline.samples.length === 0 || spline.length <= 0) continue;
      for (let d = 0; d < spline.length; d += 17) {
        if (filled >= HAY_TARGET) break;
        if (rng() > 0.32) continue;
        this.sampleSpline(spline, d, this.pointScratch, this.tangentScratch);
        const nx = -this.tangentScratch.z;
        const nz = this.tangentScratch.x;
        const side = rng() < 0.5 ? -1 : 1;
        const offset = spline.width * 0.5 + rand(rng, 12, 28);
        const x = this.pointScratch.x + nx * side * offset;
        const z = this.pointScratch.z + nz * side * offset;
        if (this.world.surfaceAt(x, z) !== 'grass') continue;
        if (this.world.normalAt(x, z, this.normalScratch).y < 0.9) continue;
        if (this.overlapsSpot(x, z, 1.2)) continue;
        const y = this.world.heightAt(x, z);
        const s = rand(rng, 0.85, 1.15);
        this.quatScratch.setFromAxisAngle(this.upAxis, rng() * Math.PI * 2);
        this.posScratch.set(x, y + 0.62 * s, z);
        this.scaleScratch.set(s, s, s);
        this.matrixScratch.compose(
          this.posScratch,
          this.quatScratch,
          this.scaleScratch,
        );
        mesh.setMatrixAt(filled, this.matrixScratch);
        /* Round bale: radius 0.62*s, length 1.2*s lying on its side. */
        this.addCollider(x, y, z, 0.62 * s, 1.24 * s, 'rock', 'bale', `bale-${filled}`);
        filled++;
      }
    }
    mesh.count = filled;
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
  }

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
    this.addNightMaterial(reflMat, 0.35, 2.8);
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
        const nx = -tz;
        const nz = tx;
        const yaw = Math.atan2(tx, tz);

        for (let s = -1; s <= 1; s += 2) {
          if (filled >= capacity) break;
          const x = this.pointScratch.x + nx * s * lateral + rand(rng, -0.15, 0.15);
          const z = this.pointScratch.z + nz * s * lateral + rand(rng, -0.15, 0.15);
          if (this.nearOpenRoadEnd(x, z, 12)) continue;
          if (this.overRoadway(x, z, 0.6)) continue;
          const y = this.world.heightAt(x, z);

          this.quatScratch.setFromAxisAngle(this.upAxis, yaw);
          this.posScratch.set(x, y, z);
          this.scaleScratch.set(1, 1, 1);
          this.matrixScratch.compose(this.posScratch, this.quatScratch, this.scaleScratch);
          posts.setMatrixAt(filled, this.matrixScratch);

          // Reflector sits near the top on the road-facing side.
          const faceX = -nx * s;
          const faceZ = -nz * s;
          const rYaw = Math.atan2(faceX, faceZ);
          this.quatScratch.setFromAxisAngle(this.upAxis, rYaw);
          this.posScratch.set(x + faceX * 0.09, y + 0.95, z + faceZ * 0.09);
          this.matrixScratch.compose(this.posScratch, this.quatScratch, this.scaleScratch);
          reflectors.setMatrixAt(filled, this.matrixScratch);

          /* Slender post: 0.14 x 0.14 x 1.15 box -> 0.11 m circle. */
          this.addCollider(x, y, z, 0.11, 1.15, 'pole', 'pole', `delineator-${filled}`);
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
  // Infrastructure: guardrails, power lines, gantries, billboards, turbines,
  // radio mast
  // -------------------------------------------------------------------------

  private buildGuardrails(): void {
    const postMatrices: THREE.Matrix4[] = [];
    const railMatrices: THREE.Matrix4[] = [];
    const zAxis = new THREE.Vector3(0, 0, 1);
    const p0 = new THREE.Vector3();
    const p1 = new THREE.Vector3();
    const t0 = new THREE.Vector3();
    const t1 = new THREE.Vector3();
    const dir = new THREE.Vector3();
    const pos = new THREE.Vector3();
    const scl = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    const termScale = new THREE.Vector3(1.45, 1.12, 1.45);
    let guardrailIndex = 0;

    for (let si = 0; si < this.roads.splines.length; si++) {
      const spline = this.roads.splines[si];
      const profile = this.roads.profileOf(spline);
      const barrier = profile.barrier;
      // Guardrails follow the shared profile: highway, mountain, valley and
      // any other profile with a guardrail barrier section.
      if (!barrier || barrier.kind !== 'guardrail') continue;
      if (!spline.samples || spline.samples.length < 2 || spline.length < 20) continue;
      const halfW = spline.width * 0.5;
      const lateral = halfW + barrier.offsetFromEdge;
      const railLift = barrier.height * 0.72;
      const step = GUARDRAIL_STEP;
      const count = Math.floor(spline.length / step);
      for (let side = -1; side <= 1; side += 2) {
        let lastPostIndex = -1;
        let prevActive = false;
        for (let i = 0; i < count; i++) {
          const d0 = i * step;
          const d1 = Math.min((i + 1) * step, spline.length);
          const midArc = (d0 + d1) * 0.5;
          // Topology openings: break the rail across every connector mouth
          // (wrapped intervals handled by openingMargin), with a small pad.
          const open =
            this.roads.openingMargin(spline, d0) > -0.6 ||
            this.roads.openingMargin(spline, d1) > -0.6 ||
            this.roads.openingMargin(spline, midArc) > -0.6;
          this.sampleSpline(spline, d0, p0, t0);
          this.sampleSpline(spline, d1, p1, t1);
          const n0x = -t0.z;
          const n0z = t0.x;
          const n1x = -t1.z;
          const n1z = t1.x;
          const ax = p0.x + n0x * side * lateral;
          const az = p0.z + n0z * side * lateral;
          const bx = p1.x + n1x * side * lateral;
          const bz = p1.z + n1z * side * lateral;
          const mx = (ax + bx) * 0.5;
          const mz = (az + bz) * 0.5;
          const skip =
            open ||
            isBridgeCoord(ax, az) ||
            isBridgeCoord(bx, bz) ||
            isBridgeCoord(mx, mz) ||
            this.nearOpenRoadEnd(mx, mz, 6) ||
            this.overRoadway(ax, az, 1) ||
            this.overRoadway(bx, bz, 1) ||
            this.overRoadway(mx, mz, 1);
          if (skip) {
            // Terminal anchor: thicken the last post before a gap.
            if (lastPostIndex >= 0) postMatrices[lastPostIndex].scale(termScale);
            prevActive = false;
            lastPostIndex = -1;
            continue;
          }
          const yA = this.world.heightAt(ax, az);
          const yB = this.world.heightAt(bx, bz);

          quat.setFromAxisAngle(this.upAxis, Math.atan2(t0.x, t0.z));
          pos.set(ax, yA, az);
          scl.set(1, 1, 1);
          const m = new THREE.Matrix4().compose(pos, quat, scl);
          if (!prevActive) m.scale(termScale);
          lastPostIndex = postMatrices.length;
          postMatrices.push(m);
          prevActive = true;

          dir.set(bx - ax, yB - yA, bz - az);
          const len = dir.length();
          if (len > 0.05) {
            dir.divideScalar(len);
            quat.setFromUnitVectors(zAxis, dir);
            pos.set((ax + bx) * 0.5, (yA + yB) * 0.5 + railLift, (az + bz) * 0.5);
            scl.set(1, 1, len);
            railMatrices.push(new THREE.Matrix4().compose(pos, quat, scl));
            /* Thin capsule along the visible rail (half-thickness 0.05 m,
               vertical span matching the 0.3 m beam) so the body stops with a
               0.02–0.12 m gap instead of metres short of the metal. */
            this.addCapsule(
              ax,
              az,
              bx,
              bz,
              GUARDRAIL_TUBE,
              Math.min(yA, yB) + railLift - 0.2,
              Math.max(yA, yB) + railLift + 0.2,
              'pole',
              'guardrail',
              `guardrail-${guardrailIndex++}`,
            );
          }
        }
        if (lastPostIndex >= 0) postMatrices[lastPostIndex].scale(termScale);
      }
    }

    if (postMatrices.length === 0) return;

    const postGeo = new THREE.BoxGeometry(0.12, 0.9, 0.12);
    postGeo.translate(0, 0.45, 0);
    const railGeo = new THREE.BoxGeometry(0.08, 0.3, 1);
    const mat = new THREE.MeshStandardMaterial({
      color: 0x9aa0a8,
      roughness: 0.5,
      metalness: 0.55,
    });

    const posts = new THREE.InstancedMesh(postGeo, mat, postMatrices.length);
    for (let i = 0; i < postMatrices.length; i++) posts.setMatrixAt(i, postMatrices[i]);
    posts.instanceMatrix.needsUpdate = true;
    posts.castShadow = false;
    posts.receiveShadow = true;
    posts.name = 'guardrail-posts';
    posts.computeBoundingSphere();
    this.group.add(posts);

    if (railMatrices.length > 0) {
      const rails = new THREE.InstancedMesh(railGeo, mat, railMatrices.length);
      for (let i = 0; i < railMatrices.length; i++) rails.setMatrixAt(i, railMatrices[i]);
      rails.instanceMatrix.needsUpdate = true;
      rails.castShadow = false;
      rails.receiveShadow = true;
      rails.name = 'guardrail-rails';
      rails.computeBoundingSphere();
      this.group.add(rails);
    } else {
      railGeo.dispose();
    }
    this.stats.guardrails = postMatrices.length;
  }

  /**
   * Solid capsule colliders mirroring the raised highway median barrier runs
   * generated by `Roads` from the shared profile (tag 'median').
   */
  private buildMedianBarriers(): void {
    let medianIndex = 0;
    for (const run of this.roads.medianRuns) {
      const pts = run.points;
      for (let i = 0; i + 1 < pts.length; i++) {
        const a = pts[i];
        const b = pts[i + 1];
        const dx = b.x - a.x;
        const dz = b.z - a.z;
        if (dx * dx + dz * dz < 1e-6) continue;
        this.addCapsule(
          a.x,
          a.z,
          b.x,
          b.z,
          run.halfWidth,
          Math.min(a.y, b.y) + 0.015,
          Math.max(a.y, b.y) + run.height,
          'pole',
          'median',
          `median-${medianIndex++}`,
        );
      }
    }
  }

  private buildPowerLines(): void {
    const splines = this.roads.splines;
    let spline: RoadSpline | null = null;
    for (const s of splines) {
      if (s.id === 'connector-origin') {
        spline = s;
        break;
      }
    }
    if (!spline) {
      for (const s of splines) {
        if (s.id.includes('connector')) {
          spline = s;
          break;
        }
      }
    }
    if (!spline || spline.length < 80) return;

    const count = Math.max(2, Math.floor(spline.length / 55));
    const px: number[] = [];
    const py: number[] = [];
    const pz: number[] = [];
    const nx: number[] = [];
    const nz: number[] = [];
    const side = 1;
    const offset = 16;

    for (let i = 0; i < count; i++) {
      const d = ((i + 0.5) / count) * spline.length;
      this.sampleSpline(spline, d, this.pointScratch, this.tangentScratch);
      const nX = -this.tangentScratch.z;
      const nZ = this.tangentScratch.x;
      const x = this.pointScratch.x + nX * side * offset;
      const z = this.pointScratch.z + nZ * side * offset;
      if (this.overlapsSpot(x, z, 1.5)) continue;
      if (this.nearOpenRoadEnd(x, z, 12)) continue;
      px.push(x);
      pz.push(z);
      py.push(this.world.heightAt(x, z));
      nx.push(nX);
      nz.push(nZ);
      this.buildingSpots.push({ x, z, r: 3 });
    }
    if (px.length < 2) return;

    // Utility easement: keep trees/shrubs out from under the conductor spans.
    for (let i = 0; i < px.length - 1; i++) {
      for (let k = 1; k < 5; k++) {
        const t = k / 5;
        this.buildingSpots.push({
          x: px[i] + (px[i + 1] - px[i]) * t,
          z: pz[i] + (pz[i + 1] - pz[i]) * t,
          r: 5,
        });
      }
    }

    const parts: ColoredPart[] = [];
    for (let i = 0; i < px.length; i++) {
      parts.push(makeCylPart(0.18, 0.28, 11, 8, px[i], py[i] + 5.5, pz[i], 0x4a4038));
      parts.push(
        cylinderBetween(
          px[i] - nx[i] * 2.4, py[i] + 10.3, pz[i] - nz[i] * 2.4,
          px[i] + nx[i] * 2.4, py[i] + 10.3, pz[i] + nz[i] * 2.4,
          0.08, 0.08, 6, 0x3a332c,
        ),
      );
      for (const off of [-1.8, 0, 1.8]) {
        parts.push(
          makeCylPart(
            0.07, 0.07, 0.35, 5,
            px[i] + nx[i] * off, py[i] + 10.48, pz[i] + nz[i] * off,
            0x9aa0a8,
          ),
        );
      }
      /* Pole shaft r 0.18..0.28 -> 0.3 m circle; crossarm at y+10.3 is
         overhead and non-solid. */
      this.addCollider(px[i], py[i], pz[i], 0.3, 11, 'pole');
    }

    for (let i = 0; i < px.length - 1; i++) {
      for (const off of [-1.8, 0, 1.8]) {
        const ax = px[i] + nx[i] * off;
        const ay = py[i] + 10.75;
        const az = pz[i] + nz[i] * off;
        const bx = px[i + 1] + nx[i + 1] * off;
        const by = py[i + 1] + 10.75;
        const bz = pz[i + 1] + nz[i + 1] * off;
        const mx = (ax + bx) * 0.5;
        const my = (ay + by) * 0.5 - 1.25;
        const mz = (az + bz) * 0.5;
        parts.push(cylinderBetween(ax, ay, az, mx, my, mz, 0.03, 0.03, 4, 0x1c1c1c));
        parts.push(cylinderBetween(mx, my, mz, bx, by, bz, 0.03, 0.03, 4, 0x1c1c1c));
      }
    }

    const geo = mergeColored(parts);
    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.78,
      metalness: 0.12,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = 'power-lines';
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    this.group.add(mesh);
    this.stats.powerPoles = px.length;
  }

  private buildGantries(): void {
    const atlas = this.signAtlas;
    const signMat = this.signAtlasMat;
    if (!atlas || !signMat) return;

    let highway: RoadSpline | null = null;
    for (const s of this.roads.splines) {
      if (s.id === 'highway') {
        highway = s;
        break;
      }
    }
    if (!highway || highway.samples.length < 2 || highway.length < 200) return;

    const rng = mulberry32(SEED_GANTRIES);
    const parts: ColoredPart[] = [];
    const signGeos: THREE.BufferGeometry[] = [];
    const rects = [atlas.city, atlas.pass, atlas.town];
    const ts = [0.18, 0.46, 0.74];

    for (let g = 0; g < ts.length; g++) {
      const d = ts[g] * highway.length;
      this.sampleSpline(highway, d, this.pointScratch, this.tangentScratch);
      const tx = this.tangentScratch.x;
      const tz = this.tangentScratch.z;
      const nx = -tz;
      const nz = tx;
      const halfW = highway.width * 0.5;
      const lateral = halfW + 1.8;
      const ax = this.pointScratch.x + nx * lateral;
      const az = this.pointScratch.z + nz * lateral;
      const bx = this.pointScratch.x - nx * lateral;
      const bz = this.pointScratch.z - nz * lateral;
      const yA = this.world.heightAt(ax, az);
      const yB = this.world.heightAt(bx, bz);
      const kind = (g + Math.floor(rng() * rects.length)) % rects.length;
      const rect = rects[kind];

      parts.push(makeBoxPart(0.38, 7.6, 0.38, ax, yA + 3.8, az, 0x5a6068, Math.atan2(tx, tz)));
      parts.push(makeBoxPart(0.38, 7.6, 0.38, bx, yB + 3.8, bz, 0x5a6068, Math.atan2(tx, tz)));
      const beamY = Math.max(yA, yB) + 7.2;
      const ry = Math.atan2(-nz, nx);
      parts.push(makeBoxPart(lateral * 2, 0.45, 0.5, this.pointScratch.x, beamY, this.pointScratch.z, 0x5a6068, ry));

      const signYaw = Math.atan2(-tx, -tz);
      const offsets = [-3.3, 3.3];
      for (let k = 0; k < offsets.length; k++) {
        const off = offsets[k];
        const q = makeSignQuad(5.4, 1.9, k === 0 ? rect : rects[(kind + 1) % rects.length]);
        q.rotateY(signYaw);
        const sx = this.pointScratch.x + nx * off;
        const sz = this.pointScratch.z + nz * off;
        q.translate(sx, beamY - 1.35, sz);
        signGeos.push(q);
      }

      /* Gantry legs are 0.38 m square -> 0.27 m circle; the beam and sign
         panels at y+7.2 are overhead and non-solid. */
      this.addCollider(ax, yA, az, 0.27, 7.6, 'pole', 'pole', `gantry-leg-${g}-a`);
      this.addCollider(bx, yB, bz, 0.27, 7.6, 'pole', 'pole', `gantry-leg-${g}-b`);
    }

    const frameGeo = mergeColored(parts);
    const frameMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.55,
      metalness: 0.5,
    });
    const frame = new THREE.Mesh(frameGeo, frameMat);
    frame.name = 'gantries';
    frame.castShadow = true;
    frame.receiveShadow = true;
    this.group.add(frame);

    const signsMerged = mergePlain(signGeos);
    if (signsMerged) {
      const signs = new THREE.Mesh(signsMerged, signMat);
      signs.name = 'gantry-signs';
      signs.castShadow = false;
      signs.receiveShadow = false;
      this.group.add(signs);
    }
    this.stats.gantries = ts.length;
  }

  private buildBillboards(): void {
    let highway: RoadSpline | null = null;
    for (const s of this.roads.splines) {
      if (s.id === 'highway') {
        highway = s;
        break;
      }
    }
    if (!highway || highway.samples.length < 2 || highway.length < 200) return;

    const rng = mulberry32(SEED_BILLBOARDS);
    const configs: ReadonlyArray<readonly [number, number, number]> = [
      [0.28, 1, 0],
      [0.62, -1, 1],
    ];
    const frameParts: ColoredPart[] = [];
    const panelGeo = new THREE.PlaneGeometry(12, 5);
    let placed = 0;

    for (const [t, side, kind] of configs) {
      const d = t * highway.length;
      this.sampleSpline(highway, d, this.pointScratch, this.tangentScratch);
      const tx = this.tangentScratch.x;
      const tz = this.tangentScratch.z;
      const nx = -tz;
      const nz = tx;
      const halfW = highway.width * 0.5;
      const offset = halfW + 20 + rand(rng, -2, 2);
      const x = this.pointScratch.x + nx * side * offset;
      const z = this.pointScratch.z + nz * side * offset;
      const y = this.world.heightAt(x, z);
      const faceX = -nx * side;
      const faceZ = -nz * side;
      const yaw = Math.atan2(faceX, faceZ) + rand(rng, -0.05, 0.05);
      const cos = Math.cos(yaw);
      const sin = Math.sin(yaw);

      for (const lx of [-4.6, 4.6]) {
        const wx = x + lx * cos;
        const wz = z - lx * sin;
        frameParts.push(makeBoxPart(0.36, 8.6, 0.36, wx, y + 4.3, wz, 0x3a3f46));
        /* Two 0.36 m square posts only (shared with the world collision
           props so vehicle and camera treat them identically). */
        this.addCollider(
          wx,
          y,
          wz,
          0.26,
          8.6,
          'pole',
          'pole',
          `billboard-post-${placed}-${lx < 0 ? 'a' : 'b'}`,
        );
      }
      frameParts.push(makeBoxPart(9.8, 0.25, 0.3, x, y + 6.2, z, 0x3a3f46, yaw));

      const tex = makeBillboardTexture(kind);
      const mat = new THREE.MeshStandardMaterial({
        map: tex,
        emissiveMap: tex,
        emissive: 0xffffff,
        emissiveIntensity: 0,
        roughness: 0.82,
        metalness: 0,
        side: THREE.DoubleSide,
      });
      this.addNightMaterial(mat, 0, 0.4);
      const panel = new THREE.Mesh(panelGeo, mat);
      panel.position.set(x, y + 6.45, z);
      panel.rotation.y = yaw;
      panel.castShadow = true;
      panel.receiveShadow = false;
      panel.name = 'billboard';
      this.group.add(panel);
      /* Overhead panel is non-solid for the car (bottom edge 3.95 m up) but
         still blocks the chase camera; contacts happen at the two posts. */
      this.addBox(x, y + 3.95, z, 0.08, 6.0, yaw, 5.0, 'pole', 'pole', `billboard-panel-${placed}`);
      this.buildingSpots.push({ x, z, r: 7 });
      placed++;
    }

    const frameGeo = mergeColored(frameParts);
    const frameMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.6,
      metalness: 0.4,
    });
    const frame = new THREE.Mesh(frameGeo, frameMat);
    frame.name = 'billboard-frames';
    frame.castShadow = true;
    frame.receiveShadow = true;
    this.group.add(frame);
    this.stats.billboards = placed;
  }

  private buildTurbines(): void {
    const rng = mulberry32(SEED_TURBINES);
    const candidates: ReadonlyArray<readonly [number, number]> = [
      [-820, -520],
      [-980, -160],
      [-700, -900],
      [-560, -720],
      [760, -780],
      [900, -300],
      [900, 520],
    ];
    const towerMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.55,
      metalness: 0.25,
    });
    const rotorMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.45,
      metalness: 0.15,
    });
    const towerHeight = 52;
    let placed = 0;

    for (const [x, z] of candidates) {
      if (placed >= 3) break;
      if (!this.isClearOfRoads(x, z, 12)) continue;
      if (this.world.normalAt(x, z, this.normalScratch).y < 0.68) continue;
      const y = this.world.heightAt(x, z);

      const parts: ColoredPart[] = [];
      parts.push(makeCylPart(3.2, 3.4, 0.5, 16, x, y + 0.25, z, 0x9a9a92));
      parts.push(makeCylPart(1.1, 2.2, towerHeight, 12, x, y + towerHeight * 0.5, z, 0xe8e8e8));
      parts.push(makeBoxPart(3.2, 1.8, 2.2, x, y + towerHeight + 0.5, z, 0xd8dadd));
      const towerGeo = mergeColored(parts);
      const tower = new THREE.Mesh(towerGeo, towerMat);
      tower.name = 'wind-turbine-tower';
      tower.castShadow = true;
      tower.receiveShadow = true;
      this.group.add(tower);

      const rotorParts: ColoredPart[] = [];
      for (let k = 0; k < 3; k++) {
        const blade = new THREE.BoxGeometry(0.9, 17, 0.35);
        blade.translate(0, 8.5, 0);
        blade.rotateZ((k / 3) * Math.PI * 2);
        rotorParts.push([blade, 0xf2f4f6]);
      }
      const hub = new THREE.CylinderGeometry(0.8, 0.8, 1.2, 12, 1);
      hub.rotateX(Math.PI / 2);
      rotorParts.push([hub, 0xd0d4d8]);
      const rotorGeo = mergeColored(rotorParts);
      const rotorMesh = new THREE.Mesh(rotorGeo, rotorMat);
      rotorMesh.castShadow = true;
      rotorMesh.name = 'wind-turbine-rotor';
      const rotor = new THREE.Group();
      rotor.position.set(x, y + towerHeight + 0.6, z);
      rotor.rotation.y = rand(rng, 0, Math.PI * 2);
      rotor.rotation.z = rand(rng, 0, Math.PI * 2);
      rotor.add(rotorMesh);
      this.group.add(rotor);

      this.turbines.push({ rotor, speed: rand(rng, 0.38, 0.58) });
      /* Plinth r 3.4 x 0.5 m slab, plus the 2.2 m tower base behind it. */
      this.addCollider(x, y, z, 3.4, 0.6, 'pole', 'pole', `turbine-plinth-${placed}`);
      this.addCollider(x, y, z, 2.25, towerHeight, 'pole', 'pole', `turbine-tower-${placed}`);
      this.buildingSpots.push({ x, z, r: 16 });
      placed++;
    }
    if (placed === 0) {
      towerMat.dispose();
      rotorMat.dispose();
    }
    this.stats.turbines = placed;
  }

  private buildRadioMast(): void {
    const candidates: ReadonlyArray<readonly [number, number]> = [
      [620, -960],
      [900, -600],
      [-300, 980],
      [1050, 400],
      [-1200, 200],
    ];
    let chosen: readonly [number, number] | null = null;
    for (const c of candidates) {
      const x = c[0];
      const z = c[1];
      if (!this.isClearOfRoads(x, z, 10)) continue;
      if (this.world.normalAt(x, z, this.normalScratch).y < 0.68) continue;
      chosen = c;
      break;
    }
    if (!chosen) chosen = candidates[0];
    const x = chosen[0];
    const z = chosen[1];
    const y = this.world.heightAt(x, z);

    const parts: ColoredPart[] = [];
    parts.push(makeCylPart(4, 4.2, 0.6, 16, x, y + 0.3, z, 0x8a8f96));
    const baseR = 3.2;
    const topR = 0.5;
    const height = 58;
    const levels = 9;

    const corner = (k: number, level: number): [number, number, number] => {
      const t = level / levels;
      const r = baseR + (topR - baseR) * t;
      const a = (k / 3) * Math.PI * 2 + 0.4;
      return [x + Math.cos(a) * r, y + 0.3 + height * t, z + Math.sin(a) * r];
    };

    for (let k = 0; k < 3; k++) {
      const b = corner(k, 0);
      const t = corner(k, levels);
      parts.push(cylinderBetween(b[0], b[1], b[2], t[0], t[1], t[2], 0.16, 0.09, 6, 0x9aa0a8));
    }
    for (let l = 1; l <= levels; l++) {
      for (let k = 0; k < 3; k++) {
        const a = corner(k, l);
        const b = corner((k + 1) % 3, l);
        parts.push(cylinderBetween(a[0], a[1], a[2], b[0], b[1], b[2], 0.055, 0.055, 5, 0x8a9098));
      }
    }
    for (let l = 0; l < levels; l++) {
      for (let k = 0; k < 3; k++) {
        const a = corner(k, l);
        const b = corner((k + 1) % 3, l + 1);
        parts.push(cylinderBetween(a[0], a[1], a[2], b[0], b[1], b[2], 0.045, 0.045, 4, 0x7a8088));
      }
    }
    parts.push(makeBoxPart(2.4, 0.3, 2.4, x, y + height + 0.5, z, 0x6a7078));
    parts.push(makeCylPart(0.08, 0.12, 6, 6, x, y + height + 3.6, z, 0xb0b4ba));

    const geo = mergeColored(parts);
    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.62,
      metalness: 0.42,
    });
    const mast = new THREE.Mesh(geo, mat);
    mast.name = 'radio-mast';
    mast.castShadow = true;
    mast.receiveShadow = true;
    this.group.add(mast);

    const beaconMat = new THREE.MeshStandardMaterial({
      color: 0x3a0a0a,
      emissive: 0xff2a1a,
      emissiveIntensity: 3.0,
      roughness: 0.4,
      metalness: 0,
    });
    const beaconGeo = new THREE.SphereGeometry(0.38, 10, 8);
    const topBeacon = new THREE.Mesh(beaconGeo, beaconMat);
    topBeacon.position.set(x, y + height + 6.8, z);
    topBeacon.name = 'radio-mast-beacon';
    this.group.add(topBeacon);
    const midBeacon = new THREE.Mesh(beaconGeo, beaconMat);
    midBeacon.position.set(x, y + height + 1.2, z);
    midBeacon.name = 'radio-mast-beacon-mid';
    this.group.add(midBeacon);

    /* Plinth slab r 4.2 x 0.6 m (legs sit inside it; the mast itself is above
       car height beyond the plinth). */
    this.addCollider(x, y, z, 4.2, 0.6, 'pole', 'pole', 'mast-plinth');
    this.buildingSpots.push({ x, z, r: 6 });
    this.stats.radioMasts = 1;
  }

  // -------------------------------------------------------------------------
  // Night lighting driven by SkySystem's tick
  // -------------------------------------------------------------------------

  private addNightMaterial(material: THREE.MeshStandardMaterial, day: number, night: number): void {
    this.nightMaterials.push({ material, day, night });
  }

  private updateNight(dt: number, focus: THREE.Vector3, env: EnvironmentState): void {
    const night = clamp(env.night, 0, 1);

    for (let i = 0; i < this.nightMaterials.length; i++) {
      const entry = this.nightMaterials[i];
      entry.material.emissiveIntensity = entry.day + (entry.night - entry.day) * night;
    }

    for (let i = 0; i < this.turbines.length; i++) {
      const t = this.turbines[i];
      t.rotor.rotation.z += t.speed * dt;
    }

    const lights = this.poolLights;
    if (lights.length === 0) return;

    if (night < 0.02) {
      for (let i = 0; i < lights.length; i++) {
        lights[i].intensity = 0;
        lights[i].visible = false;
      }
      return;
    }

    const count = this.streetLightX.length;
    if (count === 0) return;
    if (this.poolUsed.length !== count) this.poolUsed = new Uint8Array(count);
    this.poolUsed.fill(0);

    for (let k = 0; k < lights.length; k++) {
      let best = -1;
      let bestD = Infinity;
      for (let i = 0; i < count; i++) {
        if (this.poolUsed[i]) continue;
        const dx = this.streetLightX[i] - focus.x;
        const dz = this.streetLightZ[i] - focus.z;
        const d2 = dx * dx + dz * dz;
        if (d2 < bestD) {
          bestD = d2;
          best = i;
        }
      }
      const light = lights[k];
      if (best < 0) {
        light.intensity = 0;
        light.visible = false;
        continue;
      }
      this.poolUsed[best] = 1;
      light.position.set(
        this.streetLightX[best],
        this.streetLightY[best],
        this.streetLightZ[best],
      );
      light.intensity = night * POOL_LIGHT_INTENSITY;
      light.visible = true;
    }
  }
}
