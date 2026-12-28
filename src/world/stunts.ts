import * as THREE from 'three';
import type { StuntRampMarker } from '../core/types';
import type { RoadQuery } from '../core/types';
import type { Terrain } from './terrain';

/**
 * Engineered Stunt Park & Airtime Ramp System.
 *
 * Places composite PBR jump ramps, mega kickers, rhythm rollers, tabletops,
 * canyon gap launchers, and banked corkscrew decks flush onto the island
 * terrain and aligned to real road tangents.
 *
 * Every ramp provides exact analytical height & surface-normal queries so
 * the vehicle physics solver launches cars along the true cubic-eased launch
 * lip without snagging or popping.
 */

export type RampProfileKind =
  | 'kicker'
  | 'mega'
  | 'tabletop'
  | 'roller'
  | 'step-up'
  | 'bank';

export interface RampSpec {
  id: string;
  name: string;
  kind: RampProfileKind;
  /** Anchor world coordinates (center of ramp toe start, or center if centered). */
  x: number;
  z: number;
  /** Heading direction along +forward (radians, yaw = atan2(dx, dz)). */
  yaw: number;
  /** If true, auto-align yaw & base height to the closest road spline. */
  alignToRoad?: boolean;
  /** Optional flip of road tangent direction (1 = follow spline, -1 = opposite). */
  roadDir?: 1 | -1;
  /** Total deck length along forward axis (m). */
  length: number;
  /** Total deck width across lateral axis (m). */
  width: number;
  /** Peak deck rise above base ground at anchor (m). */
  height: number;
  /** Extra banking angle across width (radians, + tilts right edge up). */
  bank?: number;
  /** Accent stripe hue for beacon & chevron theme. */
  accent?: 'amber' | 'cyan' | 'crimson';
  /** Distance from lip to place painted landing zone apron (m; 0 = none). */
  landingDist?: number;
  /** Optional lateral offset from road centerline when aligned (m). */
  roadOffset?: number;
}

interface BuiltRamp {
  spec: RampSpec;
  /** World origin at base-center of the ramp toe (s = 0, u = 0). */
  originX: number;
  originZ: number;
  baseY: number;
  /** Forward unit vector (dx, dz). */
  fx: number;
  fz: number;
  /** Right unit vector (rx, rz) = (fz, -fx). */
  rx: number;
  rz: number;
  /** Bounding circle center & radius for fast rejection. */
  cx: number;
  cz: number;
  boundR: number;
  /** Maximum height of deck relative to baseY. */
  height: number;
  /** Computed launch exit pitch angle (radians). */
  exitSlope: number;
  group: THREE.Group;
}

export interface RampSample {
  height: number;
  nx: number;
  ny: number;
  nz: number;
  onRamp: boolean;
  isLip: boolean;
  kind: RampProfileKind;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/**
 * Normalized longitudinal height profile h(t) for t in [0, 1].
 * Returns { h, dh } where dh = d(h)/dt.
 * All profiles start with C1 zero slope at t = 0 so cars roll onto the ramp
 * smoothly without bumper snagging.
 */
function evalRampProfile(kind: RampProfileKind, t: number): { h: number; dh: number } {
  const u = clamp01(t);
  switch (kind) {
    case 'kicker':
    case 'mega': {
      // Smooth concave ski-jump lip: rises slowly then kicks sharply at t=1.
      // h(u) = 0.25*u^2 + 0.75*u^3  -> h'(0) = 0, h(1) = 1, h'(1) = 2.75
      const h = 0.25 * u * u + 0.75 * u * u * u;
      const dh = 0.5 * u + 2.25 * u * u;
      return { h, dh };
    }
    case 'step-up': {
      // Aggressive progressive arc with sustained high-angle launch.
      const h = u * u * (1.2 - 0.2 * u);
      const dh = 2.4 * u - 0.6 * u * u;
      return { h, dh };
    }
    case 'tabletop': {
      // Up-ramp (0..0.34), flat deck (0.34..0.66), down-slope catcher (0.66..1.0).
      if (u < 0.34) {
        const s = u / 0.34;
        return { h: s * s * (3 - 2 * s), dh: (6 * s * (1 - s)) / 0.34 };
      }
      if (u <= 0.66) return { h: 1, dh: 0 };
      const s = (1 - u) / 0.34;
      return { h: s * s * (3 - 2 * s), dh: (-6 * s * (1 - s)) / 0.34 };
    }
    case 'roller': {
      // Smooth sinusoidal double-crest rhythm bump.
      const phase = u * Math.PI;
      const s = Math.sin(phase);
      return { h: s * s, dh: 2 * Math.PI * s * Math.cos(phase) };
    }
    case 'bank': {
      // Sweeping launch curve paired with cross-bank tilt.
      const h = 0.5 - 0.5 * Math.cos(u * Math.PI * 0.78);
      const dh = 0.5 * Math.PI * 0.78 * Math.sin(u * Math.PI * 0.78);
      return { h, dh };
    }
  }
}

/** Procedural high-contrast chevron launch deck texture. */
function createDeckTexture(accent: 'amber' | 'cyan' | 'crimson'): THREE.CanvasTexture {
  const w = 512;
  const h = 1024;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  // Dark weathered asphalt-steel grip deck
  ctx.fillStyle = '#1b1f27';
  ctx.fillRect(0, 0, w, h);

  // Subtle surface grit & tire rubber tracks
  for (let i = 0; i < 4200; i++) {
    const px = (i * 197) % w;
    const py = (i * 613) % h;
    const v = 22 + ((i * 29) % 24);
    ctx.fillStyle = `rgb(${v},${v + 2},${v + 5})`;
    ctx.fillRect(px, py, 2, 2);
  }
  // Faint rubber streaks
  ctx.fillStyle = 'rgba(8, 10, 14, 0.32)';
  ctx.fillRect(w * 0.24, 0, w * 0.14, h);
  ctx.fillRect(w * 0.62, 0, w * 0.14, h);

  // Diagonal hazard edge curbs
  const stripeCol =
    accent === 'cyan' ? '#38bdf8' : accent === 'crimson' ? '#ff3b30' : '#ff9f1c';
  ctx.save();
  for (let y = -64; y < h + 64; y += 64) {
    ctx.fillStyle = stripeCol;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(34, y);
    ctx.lineTo(34, y + 32);
    ctx.lineTo(0, y + 32);
    ctx.closePath();
    ctx.fill();

    ctx.beginPath();
    ctx.moveTo(w - 34, y);
    ctx.lineTo(w, y);
    ctx.lineTo(w, y + 32);
    ctx.lineTo(w - 34, y + 32);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();

  // Centerline launch chevrons pointing toward top (t = 1 lip)
  ctx.strokeStyle = stripeCol;
  ctx.lineWidth = 22;
  ctx.lineCap = 'butt';
  for (let i = 0; i < 5; i++) {
    const cy = h - 140 - i * 185;
    const alpha = 0.42 + (i / 4) * 0.56;
    ctx.globalAlpha = alpha;
    ctx.beginPath();
    ctx.moveTo(w * 0.22, cy + 56);
    ctx.lineTo(w * 0.5, cy - 36);
    ctx.lineTo(w * 0.78, cy + 56);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;

  // Crisp bright launch lip strip at t = 1 (top edge y = 0..28)
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(34, 0, w - 68, 18);
  ctx.fillStyle = stripeCol;
  ctx.fillRect(34, 18, w - 68, 12);

  // Subtle plate seam lines
  ctx.strokeStyle = 'rgba(255,255,255,0.08)';
  ctx.lineWidth = 2;
  for (let y = 128; y < h; y += 128) {
    ctx.beginPath();
    ctx.moveTo(34, y);
    ctx.lineTo(w - 34, y);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

/** Procedural landing zone target apron texture. */
function createLandingTexture(accent: 'amber' | 'cyan' | 'crimson'): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const col = accent === 'cyan' ? '#38bdf8' : accent === 'crimson' ? '#ff3b30' : '#ff9f1c';

  ctx.clearRect(0, 0, size, size);
  ctx.strokeStyle = col;
  ctx.lineWidth = 10;
  ctx.globalAlpha = 0.72;
  ctx.strokeRect(18, 18, size - 36, size - 36);

  ctx.globalAlpha = 0.45;
  ctx.beginPath();
  ctx.moveTo(size * 0.25, size * 0.3);
  ctx.lineTo(size * 0.5, size * 0.55);
  ctx.lineTo(size * 0.75, size * 0.3);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(size * 0.25, size * 0.55);
  ctx.lineTo(size * 0.5, size * 0.8);
  ctx.lineTo(size * 0.75, size * 0.55);
  ctx.stroke();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/**
 * Curated stunt layout placed across every biome and major road corridor.
 * Spawn is at (0, 0) on `connector-origin` facing -Z (yaw = PI).
 */
const STUNT_SPECS: ReadonlyArray<RampSpec> = [
  // 1) Immediate gateway launch straight ahead of spawn on connector-origin!
  {
    id: 'gateway-kicker',
    name: 'Harbor Gateway Kicker',
    kind: 'kicker',
    x: -2,
    z: -135,
    yaw: Math.PI,
    length: 22,
    width: 9.2,
    height: 3.1,
    accent: 'amber',
    landingDist: 38,
  },
  // 2) Blind roller-coaster crest rhythm double along the main spine
  {
    id: 'straight-roller-1',
    name: 'Spine Crest I',
    kind: 'roller',
    x: 0,
    z: -480,
    yaw: Math.PI,
    length: 38,
    width: 9.8,
    height: 3.6,
    accent: 'cyan',
  },
  {
    id: 'straight-roller-2',
    name: 'Spine Crest II',
    kind: 'roller',
    x: 0,
    z: -620,
    yaw: Math.PI,
    length: 38,
    width: 9.8,
    height: 4.1,
    accent: 'cyan',
  },
  // 3) Mega Launch near the northern corniche junction
  {
    id: 'north-mega',
    name: 'Amalfi Mega Launch',
    kind: 'mega',
    x: 0,
    z: -1360,
    yaw: Math.PI,
    length: 36,
    width: 10.6,
    height: 6.8,
    accent: 'crimson',
    landingDist: 72,
  },
  // 4) Bay Suspension Bridge West Approach Kicker
  {
    id: 'bridge-west-kicker',
    name: 'Bridge Approach Kicker',
    kind: 'kicker',
    x: -1240,
    z: 1320,
    yaw: 0,
    alignToRoad: true,
    roadDir: -1,
    length: 26,
    width: 9.0,
    height: 3.9,
    accent: 'amber',
    landingDist: 48,
    roadOffset: -4.2,
  },
  // 5) East Coastal Headland Corniche Bank
  {
    id: 'highway-east-table',
    name: 'Headland Ridge Tabletop',
    kind: 'tabletop',
    x: 2140,
    z: 240,
    yaw: 0,
    alignToRoad: true,
    roadDir: 1,
    length: 54,
    width: 9.6,
    height: 4.4,
    accent: 'cyan',
    roadOffset: 4.2,
  },
  // 6) Red-Rock Canyon Mesa Gap Jump (eastern gorge sweep)
  {
    id: 'canyon-gap',
    name: 'Canyon Gorge Launcher',
    kind: 'step-up',
    x: 1620,
    z: -620,
    yaw: 0,
    alignToRoad: true,
    roadDir: 1,
    length: 30,
    width: 9.8,
    height: 5.8,
    accent: 'crimson',
    landingDist: 56,
  },
  // 7) Canyon Mesa Tabletop (western mesa rim)
  {
    id: 'canyon-table',
    name: 'Red-Rock Tabletop',
    kind: 'tabletop',
    x: 640,
    z: -820,
    yaw: 0,
    alignToRoad: true,
    roadDir: 1,
    length: 48,
    width: 9.8,
    height: 4.6,
    accent: 'amber',
  },
  // 8) Ravello Alpine Switchback Step-Up
  {
    id: 'alpine-step-up',
    name: 'Ravello Summit Jump',
    kind: 'step-up',
    x: -1780,
    z: -740,
    yaw: 0,
    alignToRoad: true,
    roadDir: 1,
    length: 28,
    width: 9.2,
    height: 4.8,
    accent: 'cyan',
    landingDist: 44,
  },
  // 9) Positano Harbor Promenade Show Kicker
  {
    id: 'town-kicker',
    name: 'Promenade Show Ramp',
    kind: 'kicker',
    x: 380,
    z: 240,
    yaw: 0,
    alignToRoad: true,
    roadDir: 1,
    length: 24,
    width: 8.8,
    height: 3.4,
    accent: 'amber',
    landingDist: 38,
  },
  // 10) Eagle's Ridge Unpaved Rally Crest Jump (NW gravel stage)
  {
    id: 'rally-west-crest',
    name: 'Eagle Ridge Rally Jump',
    kind: 'bank',
    x: -1920,
    z: -410,
    yaw: 0,
    alignToRoad: true,
    roadDir: 1,
    length: 26,
    width: 8.6,
    height: 3.8,
    bank: 0.16,
    accent: 'amber',
    landingDist: 44,
  },
  // 11) Red-Rock Dust Pass Rally Jump (NE gravel stage)
  {
    id: 'rally-east-mega',
    name: 'Dust Pass Mega Jump',
    kind: 'mega',
    x: 1880,
    z: -600,
    yaw: 0,
    alignToRoad: true,
    roadDir: 1,
    length: 28,
    width: 8.6,
    height: 4.8,
    accent: 'crimson',
    landingDist: 50,
  },
];

export class StuntPark {
  readonly group = new THREE.Group();
  private readonly ramps: BuiltRamp[] = [];
  private readonly markers: StuntRampMarker[] = [];
  private readonly beaconMats: THREE.MeshStandardMaterial[] = [];
  private readonly deckTextures: Record<'amber' | 'cyan' | 'crimson', THREE.CanvasTexture>;
  private readonly landingTextures: Record<'amber' | 'cyan' | 'crimson', THREE.CanvasTexture>;
  private readonly steelMat: THREE.MeshStandardMaterial;
  private readonly concreteMat: THREE.MeshStandardMaterial;
  private readonly deckMats: Record<'amber' | 'cyan' | 'crimson', THREE.MeshStandardMaterial>;
  private readonly landingMats: Record<'amber' | 'cyan' | 'crimson', THREE.MeshBasicMaterial>;
  private beaconTime = 0;

  constructor(scene: THREE.Scene, terrain: Terrain, roads: RoadQuery) {
    this.group.name = 'stunt-park';

    this.deckTextures = {
      amber: createDeckTexture('amber'),
      cyan: createDeckTexture('cyan'),
      crimson: createDeckTexture('crimson'),
    };
    this.landingTextures = {
      amber: createLandingTexture('amber'),
      cyan: createLandingTexture('cyan'),
      crimson: createLandingTexture('crimson'),
    };

    this.steelMat = new THREE.MeshStandardMaterial({
      color: 0x2a313c,
      metalness: 0.72,
      roughness: 0.42,
    });
    this.concreteMat = new THREE.MeshStandardMaterial({
      color: 0x62676f,
      metalness: 0.05,
      roughness: 0.88,
    });

    this.deckMats = {
      amber: new THREE.MeshStandardMaterial({
        map: this.deckTextures.amber,
        roughness: 0.76,
        metalness: 0.08,
      }),
      cyan: new THREE.MeshStandardMaterial({
        map: this.deckTextures.cyan,
        roughness: 0.76,
        metalness: 0.08,
      }),
      crimson: new THREE.MeshStandardMaterial({
        map: this.deckTextures.crimson,
        roughness: 0.76,
        metalness: 0.08,
      }),
    };

    this.landingMats = {
      amber: new THREE.MeshBasicMaterial({
        map: this.landingTextures.amber,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      }),
      cyan: new THREE.MeshBasicMaterial({
        map: this.landingTextures.cyan,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      }),
      crimson: new THREE.MeshBasicMaterial({
        map: this.landingTextures.crimson,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      }),
    };

    const beaconColors: Record<'amber' | 'cyan' | 'crimson', number> = {
      amber: 0xff9f1c,
      cyan: 0x38bdf8,
      crimson: 0xff3b30,
    };

    for (const spec of STUNT_SPECS) {
      let x = spec.x;
      let z = spec.z;
      let yaw = spec.yaw;

      if (spec.alignToRoad) {
        const hit = roads.closest(spec.x, spec.z, 260);
        if (hit) {
          const dir = spec.roadDir ?? 1;
          const tx = hit.tangent.x * dir;
          const tz = hit.tangent.z * dir;
          const rx = tz;
          const rz = -tx;
          const lat = spec.roadOffset ?? 0;
          x = hit.point.x + rx * lat;
          z = hit.point.z + rz * lat;
          yaw = Math.atan2(tx, tz);
        }
      }

      const fx = Math.sin(yaw);
      const fz = Math.cos(yaw);
      const rx = Math.cos(yaw);
      const rz = -Math.sin(yaw);
      const baseY = terrain.heightAt(x, z);

      const accent = spec.accent ?? 'amber';
      const beaconMat = new THREE.MeshStandardMaterial({
        color: beaconColors[accent],
        emissive: beaconColors[accent],
        emissiveIntensity: 1.5,
        roughness: 0.25,
        metalness: 0.1,
      });
      this.beaconMats.push(beaconMat);

      const exitDeriv = evalRampProfile(spec.kind, 0.99).dh;
      const exitSlope = Math.atan((exitDeriv * spec.height) / spec.length);

      const rampGroup = this.buildRampMesh(spec, x, z, baseY, fx, fz, rx, rz, terrain, accent, beaconMat);
      this.group.add(rampGroup);

      const cx = x + fx * spec.length * 0.5;
      const cz = z + fz * spec.length * 0.5;
      const boundR = Math.hypot(spec.length * 0.55, spec.width * 0.65) + 4;

      this.ramps.push({
        spec,
        originX: x,
        originZ: z,
        baseY,
        fx,
        fz,
        rx,
        rz,
        cx,
        cz,
        boundR,
        height: spec.height,
        exitSlope,
        group: rampGroup,
      });

      this.markers.push({
        id: spec.id,
        name: spec.name,
        kind: spec.kind,
        x: cx,
        z: cz,
        yaw,
        length: spec.length,
        width: spec.width,
        height: spec.height,
      });
    }

    scene.add(this.group);
  }

  /** Build a composite multi-part PBR ramp with truss supports and LED beacons. */
  private buildRampMesh(
    spec: RampSpec,
    ox: number,
    oz: number,
    baseY: number,
    fx: number,
    fz: number,
    rx: number,
    rz: number,
    terrain: Terrain,
    accent: 'amber' | 'cyan' | 'crimson',
    beaconMat: THREE.MeshStandardMaterial,
  ): THREE.Group {
    const group = new THREE.Group();
    group.name = `ramp-${spec.id}`;
    const lenSegs = spec.kind === 'tabletop' || spec.kind === 'roller' ? 28 : 20;
    const hw = spec.width * 0.5;
    const bank = spec.bank ?? 0;

    // 1) Top curved driving deck + beveled underside apron
    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];

    const addVert = (x: number, y: number, z: number, u: number, v: number): number => {
      positions.push(x, y, z);
      uvs.push(u, v);
      return positions.length / 3 - 1;
    };

    const topLeft: number[] = [];
    const topRight: number[] = [];
    const botLeft: number[] = [];
    const botRight: number[] = [];

    for (let i = 0; i <= lenSegs; i++) {
      const t = i / lenSegs;
      const dist = t * spec.length;
      const { h } = evalRampProfile(spec.kind, t);
      const lift = h * spec.height;
      const bankOff = Math.sin(t * Math.PI) * hw * Math.sin(bank);
      const px = ox + fx * dist;
      const pz = oz + fz * dist;
      // Blend base smoothly with local ground near entry toe so zero lip pop
      const localG = terrain.heightAt(px, pz);
      const toeBlend = clamp01(t / 0.16);
      const refY = localG + (baseY - localG) * toeBlend;
      const yL = refY + lift - bankOff + 0.04;
      const yR = refY + lift + bankOff + 0.04;
      const groundL = terrain.heightAt(px - rx * hw, pz - rz * hw);
      const groundR = terrain.heightAt(px + rx * hw, pz + rz * hw);
      const skirtL = Math.min(groundL - 1.2, yL - 0.65);
      const skirtR = Math.min(groundR - 1.2, yR - 0.65);

      topLeft.push(addVert(px - rx * hw, yL, pz - rz * hw, 0, t));
      topRight.push(addVert(px + rx * hw, yR, pz + rz * hw, 1, t));
      botLeft.push(addVert(px - rx * hw, skirtL, pz - rz * hw, 0, 0));
      botRight.push(addVert(px + rx * hw, skirtR, pz + rz * hw, 1, 0));
    }

    for (let i = 0; i < lenSegs; i++) {
      // Top surface
      indices.push(topLeft[i], topRight[i], topLeft[i + 1]);
      indices.push(topRight[i], topRight[i + 1], topLeft[i + 1]);
    }

    const deckGeo = new THREE.BufferGeometry();
    deckGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    deckGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    deckGeo.setIndex(indices);
    deckGeo.computeVertexNormals();
    const deckMesh = new THREE.Mesh(deckGeo, this.deckMats[accent]);
    deckMesh.castShadow = true;
    deckMesh.receiveShadow = true;
    group.add(deckMesh);

    // 2) Concrete/steel structural side skirts & back wall (solid silhouette)
    const wallPos: number[] = [];
    const wallIdx: number[] = [];
    const pushQuad = (
      a: [number, number, number],
      b: [number, number, number],
      c: [number, number, number],
      d: [number, number, number],
    ): void => {
      const base = wallPos.length / 3;
      wallPos.push(...a, ...b, ...c, ...d);
      wallIdx.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
    };

    const getP = (idx: number): [number, number, number] => [
      positions[idx * 3],
      positions[idx * 3 + 1],
      positions[idx * 3 + 2],
    ];

    for (let i = 0; i < lenSegs; i++) {
      // Left side wall
      pushQuad(getP(topLeft[i]), getP(topLeft[i + 1]), getP(botLeft[i]), getP(botLeft[i + 1]));
      // Right side wall
      pushQuad(getP(topRight[i + 1]), getP(topRight[i]), getP(botRight[i + 1]), getP(botRight[i]));
    }
    // Exit back face at t = 1
    pushQuad(
      getP(topLeft[lenSegs]),
      getP(topRight[lenSegs]),
      getP(botLeft[lenSegs]),
      getP(botRight[lenSegs]),
    );
    const wallGeo = new THREE.BufferGeometry();
    wallGeo.setAttribute('position', new THREE.Float32BufferAttribute(wallPos, 3));
    wallGeo.setIndex(wallIdx);
    wallGeo.computeVertexNormals();
    const wallMesh = new THREE.Mesh(wallGeo, this.concreteMat);
    wallMesh.castShadow = true;
    wallMesh.receiveShadow = true;
    group.add(wallMesh);

    // 3) Side steel edge guardrails + illuminated chevron bollards + piers
    const postCount = spec.kind === 'tabletop' || spec.kind === 'roller' ? 6 : 4;
    const postGeo = new THREE.BoxGeometry(0.28, 0.9, 0.28);
    const capGeo = new THREE.BoxGeometry(0.32, 0.22, 0.42);
    const trussGeo = new THREE.BoxGeometry(0.42, 1, 0.42);

    for (let i = 0; i <= postCount; i++) {
      const t = 0.2 + (i / postCount) * 0.8;
      const dist = t * spec.length;
      const { h } = evalRampProfile(spec.kind, t);
      const lift = h * spec.height;
      const bankOff = Math.sin(t * Math.PI) * hw * Math.sin(bank);
      const px = ox + fx * dist;
      const pz = oz + fz * dist;
      const localG = terrain.heightAt(px, pz);
      const refY = localG + (baseY - localG) * clamp01(t / 0.16);

      for (const side of [-1, 1] as const) {
        const edgeX = px + rx * (hw + 0.16) * side;
        const edgeZ = pz + rz * (hw + 0.16) * side;
        const deckY = refY + lift + bankOff * side + 0.04;

        const post = new THREE.Mesh(postGeo, this.steelMat);
        post.position.set(edgeX, deckY + 0.35, edgeZ);
        post.rotation.y = Math.atan2(fx, fz);
        post.castShadow = true;
        group.add(post);

        const cap = new THREE.Mesh(capGeo, beaconMat);
        cap.position.set(edgeX, deckY + 0.86, edgeZ);
        cap.rotation.y = Math.atan2(fx, fz);
        group.add(cap);

        // Exposed structural steel pier on tall ramps
        if (lift > 2.2) {
          const gY = terrain.heightAt(edgeX, edgeZ) - 0.5;
          const pierH = Math.max(0.5, deckY - gY);
          const pier = new THREE.Mesh(trussGeo, this.steelMat);
          pier.scale.y = pierH;
          pier.position.set(edgeX, gY + pierH * 0.5, edgeZ);
          pier.castShadow = true;
          group.add(pier);
        }
      }
    }

    // 4) Painted Landing Zone Apron ahead of launch lip
    if (spec.landingDist && spec.landingDist > 0) {
      const lx = ox + fx * (spec.length + spec.landingDist);
      const lz = oz + fz * (spec.length + spec.landingDist);
      const ly = terrain.heightAt(lx, lz) + 0.16;
      const apronGeo = new THREE.PlaneGeometry(spec.width * 1.45, spec.width * 1.45);
      apronGeo.rotateX(-Math.PI / 2);
      const apron = new THREE.Mesh(apronGeo, this.landingMats[accent]);
      apron.position.set(lx, ly, lz);
      apron.rotation.y = Math.atan2(fx, fz);
      group.add(apron);
    }

    return group;
  }

  /** Fast analytical height & surface normal sample if (x, z) is on a stunt ramp. */
  sampleAt(x: number, z: number, out: RampSample): boolean {
    for (let i = 0; i < this.ramps.length; i++) {
      const r = this.ramps[i];
      const dxC = x - r.cx;
      const dzC = z - r.cz;
      if (dxC * dxC + dzC * dzC > r.boundR * r.boundR) continue;

      const dx = x - r.originX;
      const dz = z - r.originZ;
      const along = dx * r.fx + dz * r.fz;
      const across = dx * r.rx + dz * r.rz;
      const hw = r.spec.width * 0.5;
      if (along < -0.5 || along > r.spec.length + 0.35 || Math.abs(across) > hw + 0.35) {
        continue;
      }

      const t = clamp01(along / r.spec.length);
      const { h, dh } = evalRampProfile(r.spec.kind, t);
      const bank = r.spec.bank ?? 0;
      const bankFactor = Math.sin(t * Math.PI) * Math.sin(bank);
      const lift = h * r.height + across * bankFactor;
      const y = r.baseY + lift;

      // Exact tangent vectors for normal:
      // dP/dalong = (fx, slopeF, fz)
      // dP/dacross = (rx, slopeR, rz)
      const slopeF = (dh * r.height) / r.spec.length + across * (Math.PI / r.spec.length) * Math.cos(t * Math.PI) * Math.sin(bank);
      const slopeR = bankFactor;
      // Normal = (-slopeF*fx - slopeR*rx, 1, -slopeF*fz - slopeR*rz) normalized
      let nx = -slopeF * r.fx - slopeR * r.rx;
      let ny = 1;
      let nz = -slopeF * r.fz - slopeR * r.rz;
      const inv = 1 / Math.hypot(nx, ny, nz);
      nx *= inv;
      ny *= inv;
      nz *= inv;

      out.height = y;
      out.nx = nx;
      out.ny = ny;
      out.nz = nz;
      out.onRamp = true;
      out.isLip = t > 0.88 && (r.spec.kind === 'kicker' || r.spec.kind === 'mega' || r.spec.kind === 'step-up' || r.spec.kind === 'bank');
      out.kind = r.spec.kind;
      return true;
    }
    out.onRamp = false;
    out.isLip = false;
    return false;
  }

  /** Lightweight query used by minimap & world facade. */
  getMarkers(): readonly StuntRampMarker[] {
    return this.markers;
  }

  /** Animate launch beacons cleanly with day/night awareness. */
  update(dt: number, nightFactor = 0): void {
    this.beaconTime += dt;
    const base = 1.2 + nightFactor * 2.2;
    for (let i = 0; i < this.beaconMats.length; i++) {
      const wave = 0.75 + 0.35 * Math.sin(this.beaconTime * 4.5 + i * 0.9);
      this.beaconMats[i].emissiveIntensity = base * wave;
    }
  }

  /** Toggle visibility when switching into Endless / Horizon Ring circuit. */
  setVisible(visible: boolean): void {
    this.group.visible = visible;
  }

  dispose(): void {
    this.group.removeFromParent();
    this.steelMat.dispose();
    this.concreteMat.dispose();
    for (const m of this.beaconMats) m.dispose();
    for (const k of ['amber', 'cyan', 'crimson'] as const) {
      this.deckTextures[k].dispose();
      this.landingTextures[k].dispose();
      this.deckMats[k].dispose();
      this.landingMats[k].dispose();
    }
  }
}
