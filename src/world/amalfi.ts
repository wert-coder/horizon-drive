import * as THREE from 'three';
import type { Collider, ColliderWorld, RoadQuery, RoadSpline } from '../core/types';
import { SEA_LEVEL } from './terrain';
import { isBridgeCoord } from './roads';

/**
 * Amalfi Coast Architectural Landmarks, Bridges, Tunnels & Harbor Marina.
 *
 * All structures align directly against the sampled road splines and terrain
 * heights so nothing floats or intersects the drivable lane:
 *  - Grand Bay Suspension Bridge (twin arched concrete H-towers, catenary
 *    cables, vertical hangers, steel deck truss, piers into the seabed,
 *    parapet walls & aviation beacons)
 *  - 3 Carved Limestone Rock Tunnels (vaulted stone portals, ribbed arch
 *    liners, warm sodium-amber overhead light strips, interior darkness zone)
 *  - Terraced Pastel Cliffside Village (Positano-inspired stucco villas with
 *    terracotta tile roofs, shutters, deep hillside foundation plinths,
 *    campanile bell tower landmark)
 *  - Harbor Marina Piers & 14 Gently Bobbing Sailboats/Yachts
 *  - East Headland Lighthouse with Rotating Lantern Beacon
 *  - Instanced Slender Mediterranean Cypress Groves
 */

export interface TunnelSpec {
  id: string;
  name: string;
  splineId: string;
  /** Fraction of spline length [0..1] where the rock tunnel spans. */
  startFrac: number;
  endFrac: number;
}

export const TUNNEL_SPECS: ReadonlyArray<TunnelSpec> = [
  {
    id: 'tunnel-west',
    name: 'Capo West Rock Tunnel',
    splineId: 'highway',
    startFrac: 0.455,
    endFrac: 0.492,
  },
  {
    id: 'tunnel-north',
    name: 'Monte Alto Tunnel',
    splineId: 'highway',
    startFrac: 0.725,
    endFrac: 0.768,
  },
  {
    id: 'tunnel-alpine',
    name: 'Ravello Cliff Tunnel',
    splineId: 'mountain',
    startFrac: 0.52,
    endFrac: 0.585,
  },
];

export interface TunnelSegmentInfo {
  id: string;
  name: string;
  points: Array<[number, number]>;
}

const STUCCO_PALETTE = [
  0xe8d9c5, // warm cream
  0xdca17d, // sunlit terracotta
  0xe3bd7e, // lemon ochre
  0xd99e94, // Amalfi blush
  0xc9d6dc, // coastal sea-wash
  0xdfccb4, // travertine
];

const ROOF_COLORS = [0x9e4c35, 0xad5b3c, 0x8d412d, 0xb86a43];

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

function createWindowTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, 256, 256);

  // Subtle horizontal stucco grain
  for (let y = 0; y < 256; y += 3) {
    ctx.fillStyle = y % 6 === 0 ? 'rgba(0,0,0,0.035)' : 'rgba(255,255,255,0.03)';
    ctx.fillRect(0, y, 256, 2);
  }

  // Mediterranean shuttered windows (3×3 grid)
  const cols = 3;
  const rows = 3;
  const cw = 256 / cols;
  const ch = 256 / rows;
  for (let r = 0; r < rows; r++) {
    for (let col = 0; col < cols; col++) {
      const cx = col * cw + cw * 0.5;
      const cy = r * ch + ch * 0.48;
      // Dark green/slate shutters flanking each window
      ctx.fillStyle = '#3b4f4a';
      ctx.fillRect(cx - 24, cy - 20, 10, 40);
      ctx.fillRect(cx + 14, cy - 20, 10, 40);
      // Recessed glass pane
      ctx.fillStyle = '#1b2634';
      ctx.fillRect(cx - 12, cy - 18, 24, 36);
      // Warm glass highlight
      ctx.fillStyle = 'rgba(255,232,190,0.18)';
      ctx.fillRect(cx - 10, cy - 16, 10, 16);
      // Stone sill
      ctx.fillStyle = '#cbc1b4';
      ctx.fillRect(cx - 16, cy + 18, 32, 4);
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

function createTunnelStoneTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#534f4a';
  ctx.fillRect(0, 0, 256, 256);

  const rng = mulberry32(0x123456);
  for (let row = 0; row < 12; row++) {
    const y = row * (256 / 12);
    const offset = (row % 2) * 24;
    for (let col = -1; col < 6; col++) {
      const x = col * 52 + offset;
      const v = 62 + Math.floor(rng() * 34);
      ctx.fillStyle = `rgb(${v + 4}, ${v + 1}, ${v - 2})`;
      ctx.fillRect(x + 2, y + 2, 48, 256 / 12 - 3);
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(4, 2);
  return tex;
}

export class AmalfiStructures implements ColliderWorld {
  readonly group = new THREE.Group();
  readonly tunnelInfos: TunnelSegmentInfo[] = [];

  private readonly colliders: Collider[] = [];
  private readonly boats: Array<{ mesh: THREE.Group; baseY: number; phase: number }> = [];
  private readonly beaconLights: THREE.MeshBasicMaterial[] = [];
  private readonly tunnelLampMats: THREE.MeshBasicMaterial[] = [];
  private readonly tunnelVolumes: Array<{ x: number; z: number; r: number }> = [];
  private lighthouseBeam: THREE.Group | null = null;
  private lighthouseBulbMat: THREE.MeshBasicMaterial | null = null;
  private animTime = 0;

  private readonly disposables: Array<{ dispose(): void }> = [];

  constructor(
    scene: THREE.Scene,
    private readonly terrain: { baseHeightAt(x: number, z: number): number; heightAt(x: number, z: number): number },
    private readonly roads: RoadQuery,
  ) {
    this.group.name = 'amalfi-structures';

    const windowTex = createWindowTexture();
    const stoneTex = createTunnelStoneTexture();
    this.disposables.push(windowTex, stoneTex);

    this.buildSuspensionBridge();
    this.buildRockTunnels(stoneTex);
    this.buildTerracedVillageAndMarina(windowTex);
    this.buildLighthouse();
    this.buildCypressGroves();

    scene.add(this.group);
  }

  /** Returns true when a world position lies inside any vaulted rock tunnel. */
  isInsideTunnel(x: number, z: number): boolean {
    for (let i = 0; i < this.tunnelVolumes.length; i++) {
      const v = this.tunnelVolumes[i];
      const dx = x - v.x;
      const dz = z - v.z;
      if (dx * dx + dz * dz < v.r * v.r) return true;
    }
    return false;
  }

  update(dt: number, nightFactor: number): void {
    this.animTime += dt;
    const t = this.animTime;

    // Gentle Mediterranean wave bobbing on moored yachts & sailboats
    for (let i = 0; i < this.boats.length; i++) {
      const b = this.boats[i];
      b.mesh.position.y = b.baseY + Math.sin(t * 1.15 + b.phase) * 0.24;
      b.mesh.rotation.z = Math.sin(t * 0.92 + b.phase * 1.3) * 0.04;
      b.mesh.rotation.x = Math.cos(t * 0.78 + b.phase) * 0.025;
    }

    // Rotate headland lighthouse beacon slowly
    if (this.lighthouseBeam) {
      this.lighthouseBeam.rotation.y += dt * 0.85;
      this.lighthouseBeam.visible = nightFactor > 0.15;
    }
    if (this.lighthouseBulbMat) {
      this.lighthouseBulbMat.color.setHex(nightFactor > 0.15 ? 0xffe49a : 0xd4ccb8);
    }

    // Subtle aviation red beacon pulse on bridge towers
    const pulse = 0.6 + 0.4 * Math.sin(t * 3.0);
    for (let i = 0; i < this.beaconLights.length; i++) {
      this.beaconLights[i].color.setRGB(0.95 * (0.55 + 0.45 * pulse), 0.18, 0.14);
    }

    // Warm sodium-amber tunnel strips stay bright during day & glow stronger at night
    for (let i = 0; i < this.tunnelLampMats.length; i++) {
      const k = 0.88 + 0.12 * nightFactor;
      this.tunnelLampMats[i].color.setRGB(1.0 * k, 0.72 * k, 0.34 * k);
    }
  }

  // ------------------------------------------------------- Suspension Bridge

  private buildSuspensionBridge(): void {
    const highway = this.roads.splines.find((s) => s.id === 'highway');
    if (!highway) return;

    const spanPts: THREE.Vector3[] = [];
    const spanTans: THREE.Vector3[] = [];
    const pts = highway.samples;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i].point;
      if (isBridgeCoord(p.x, p.z)) {
        spanPts.push(p);
        spanTans.push(pts[i].tangent);
      }
    }
    if (spanPts.length < 10) return;

    // Sort strictly west -> east so continuous cables & trusses never cross
    const pairs = spanPts.map((p, i) => ({ p, t: spanTans[i] }));
    pairs.sort((a, b) => a.p.x - b.p.x);

    const concreteMat = new THREE.MeshStandardMaterial({
      color: 0xe2dfd8,
      roughness: 0.78,
      metalness: 0.05,
    });
    const steelMat = new THREE.MeshStandardMaterial({
      color: 0x3b4854,
      roughness: 0.44,
      metalness: 0.68,
    });
    const cableMat = new THREE.MeshStandardMaterial({
      color: 0xc8cdd4,
      roughness: 0.36,
      metalness: 0.78,
    });
    const beaconMat = new THREE.MeshBasicMaterial({ color: 0xff3b30 });
    this.beaconLights.push(beaconMat);
    this.disposables.push(concreteMat, steelMat, cableMat, beaconMat);

    const bridgeGroup = new THREE.Group();
    bridgeGroup.name = 'grand-bay-suspension-bridge';
    const deckHalfW = highway.width * 0.5 + 1.4;

    // Deck underside steel box girder skirt + side concrete parapets
    const skirtGeo = new THREE.BoxGeometry(10.5, 2.2, deckHalfW * 2 + 1.4);
    const parapetGeo = new THREE.BoxGeometry(10.5, 1.35, 0.9);
    const skirtCount = Math.ceil(pairs.length / 2);
    const skirtMesh = new THREE.InstancedMesh(skirtGeo, steelMat, skirtCount);
    const paraL = new THREE.InstancedMesh(parapetGeo, concreteMat, skirtCount);
    const paraR = new THREE.InstancedMesh(parapetGeo, concreteMat, skirtCount);
    const dummy = new THREE.Object3D();
    let idx = 0;

    for (let i = 0; i < pairs.length && idx < skirtCount; i += 2) {
      const { p, t } = pairs[i];
      const yaw = Math.atan2(t.x, t.z);
      dummy.position.set(p.x, p.y - 1.25, p.z);
      dummy.rotation.set(0, yaw + Math.PI / 2, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      skirtMesh.setMatrixAt(idx, dummy.matrix);

      const rx = t.z;
      const rz = -t.x;
      const rl = Math.hypot(rx, rz) || 1;
      const nx = rx / rl;
      const nz = rz / rl;

      dummy.position.set(p.x + nx * (deckHalfW + 0.1), p.y + 0.65, p.z + nz * (deckHalfW + 0.1));
      dummy.updateMatrix();
      paraL.setMatrixAt(idx, dummy.matrix);

      dummy.position.set(p.x - nx * (deckHalfW + 0.1), p.y + 0.65, p.z - nz * (deckHalfW + 0.1));
      dummy.updateMatrix();
      paraR.setMatrixAt(idx, dummy.matrix);

      // Solid thin barrier collider along outer bridge parapet so cars stay on the span
      if (i > 0 && i + 2 < pairs.length) {
        this.colliders.push({
          x: p.x + nx * (deckHalfW + 0.1),
          y: p.y + 0.65,
          z: p.z + nz * (deckHalfW + 0.1),
          radius: 0.7,
          height: 2.0,
          kind: 'rock',
          tag: 'guardrail',
        });
        this.colliders.push({
          x: p.x - nx * (deckHalfW + 0.1),
          y: p.y + 0.65,
          z: p.z - nz * (deckHalfW + 0.1),
          radius: 0.7,
          height: 2.0,
          kind: 'rock',
          tag: 'guardrail',
        });
      }
      idx++;
    }
    skirtMesh.count = idx;
    paraL.count = idx;
    paraR.count = idx;
    skirtMesh.computeBoundingSphere();
    paraL.computeBoundingSphere();
    paraR.computeBoundingSphere();
    bridgeGroup.add(skirtMesh, paraL, paraR);
    this.disposables.push(skirtGeo, parapetGeo);

    // Pick West & East main H-tower indices (~24% and ~76% across span)
    const westI = Math.floor(pairs.length * 0.24);
    const eastI = Math.floor(pairs.length * 0.76);
    const towerIndices = [westI, eastI];
    const towerHeightAboveDeck = 64;
    const saddleTops: { left: THREE.Vector3[]; right: THREE.Vector3[] } = { left: [], right: [] };

    const legGeo = new THREE.BoxGeometry(4.2, towerHeightAboveDeck + 48, 3.6);
    const beamGeo = new THREE.BoxGeometry(3.2, 3.4, deckHalfW * 2 + 4.4);
    const pierGeo = new THREE.BoxGeometry(11, 22, deckHalfW * 2 + 9);
    const beaconGeo = new THREE.SphereGeometry(1.15, 8, 8);
    this.disposables.push(legGeo, beamGeo, pierGeo, beaconGeo);

    for (const ti of towerIndices) {
      const { p, t } = pairs[ti];
      const yaw = Math.atan2(t.x, t.z);
      const rx = t.z;
      const rz = -t.x;
      const rl = Math.hypot(rx, rz) || 1;
      const nx = rx / rl;
      const nz = rz / rl;

      const tower = new THREE.Group();
      tower.position.set(p.x, p.y, p.z);
      tower.rotation.y = yaw + Math.PI / 2;

      const legL = new THREE.Mesh(legGeo, concreteMat);
      legL.position.set(0, towerHeightAboveDeck * 0.5 - 24, deckHalfW + 1.8);
      legL.castShadow = true;
      const legR = legL.clone();
      legR.position.z = -(deckHalfW + 1.8);

      const upperBeam = new THREE.Mesh(beamGeo, concreteMat);
      upperBeam.position.set(0, towerHeightAboveDeck - 5, 0);
      const midBeam = new THREE.Mesh(beamGeo, concreteMat);
      midBeam.position.set(0, towerHeightAboveDeck * 0.56, 0);
      const deckBeam = new THREE.Mesh(beamGeo, concreteMat);
      deckBeam.position.set(0, -1.8, 0);

      // Massive concrete caisson footing descending cleanly below the waves
      const pier = new THREE.Mesh(pierGeo, concreteMat);
      pier.position.set(0, SEA_LEVEL - p.y - 4, 0);

      const bL = new THREE.Mesh(beaconGeo, beaconMat);
      bL.position.set(0, towerHeightAboveDeck + 1.4, deckHalfW + 1.8);
      const bR = bL.clone();
      bR.position.z = -(deckHalfW + 1.8);

      tower.add(legL, legR, upperBeam, midBeam, deckBeam, pier, bL, bR);
      bridgeGroup.add(tower);

      saddleTops.left.push(
        new THREE.Vector3(
          p.x + nx * (deckHalfW + 1.8),
          p.y + towerHeightAboveDeck - 1.5,
          p.z + nz * (deckHalfW + 1.8),
        ),
      );
      saddleTops.right.push(
        new THREE.Vector3(
          p.x - nx * (deckHalfW + 1.8),
          p.y + towerHeightAboveDeck - 1.5,
          p.z - nz * (deckHalfW + 1.8),
        ),
      );
    }

    // Build graceful catenary suspension cables & vertical hanger ropes on both sides
    const buildCableRun = (sideSign: 1 | -1, towers: THREE.Vector3[]) => {
      const startPt = pairs[0];
      const endPt = pairs[pairs.length - 1];
      const getEdge = (pair: { p: THREE.Vector3; t: THREE.Vector3 }, extraY = 0) => {
        const rl = Math.hypot(pair.t.z, pair.t.x) || 1;
        const nx = (pair.t.z / rl) * sideSign;
        const nz = (-pair.t.x / rl) * sideSign;
        return new THREE.Vector3(
          pair.p.x + nx * (deckHalfW + 1.8),
          pair.p.y + extraY,
          pair.p.z + nz * (deckHalfW + 1.8),
        );
      };

      const a0 = getEdge(startPt, 2.2);
      const a1 = getEdge(endPt, 2.2);
      const t0 = towers[0];
      const t1 = towers[1];
      const cableCtrl: THREE.Vector3[] = [];

      // West backspan sag
      for (let k = 0; k <= 8; k++) {
        const u = k / 8;
        const p = new THREE.Vector3().lerpVectors(a0, t0, u);
        p.y -= Math.sin(u * Math.PI) * 10;
        cableCtrl.push(p);
      }
      // Heroic main center catenary sag down near mid-span deck
      for (let k = 1; k <= 16; k++) {
        const u = k / 16;
        const p = new THREE.Vector3().lerpVectors(t0, t1, u);
        const sag = 4 * u * (1 - u);
        p.y -= sag * 54;
        cableCtrl.push(p);
      }
      // East backspan sag
      for (let k = 1; k <= 8; k++) {
        const u = k / 8;
        const p = new THREE.Vector3().lerpVectors(t1, a1, u);
        p.y -= Math.sin(u * Math.PI) * 10;
        cableCtrl.push(p);
      }

      const curve = new THREE.CatmullRomCurve3(cableCtrl);
      const tubeGeo = new THREE.TubeGeometry(curve, 96, 0.55, 7, false);
      const tube = new THREE.Mesh(tubeGeo, cableMat);
      bridgeGroup.add(tube);
      this.disposables.push(tubeGeo);

      // Vertical suspender hanger cables every few segments
      const hangerGeo = new THREE.CylinderGeometry(0.11, 0.11, 1, 5);
      const hangers = new THREE.InstancedMesh(hangerGeo, cableMat, Math.floor(pairs.length / 4) + 2);
      let hIdx = 0;
      for (let i = 4; i < pairs.length - 4; i += 4) {
        const pair = pairs[i];
        const frac = i / (pairs.length - 1);
        const top = curve.getPointAt(frac);
        const bot = getEdge(pair, 0.5);
        const len = Math.max(1, top.y - bot.y);
        dummy.position.set(bot.x, bot.y + len * 0.5, bot.z);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1, len, 1);
        dummy.updateMatrix();
        hangers.setMatrixAt(hIdx++, dummy.matrix);
      }
      hangers.count = hIdx;
      hangers.computeBoundingSphere();
      bridgeGroup.add(hangers);
      this.disposables.push(hangerGeo);
    };

    buildCableRun(1, saddleTops.left);
    buildCableRun(-1, saddleTops.right);

    this.group.add(bridgeGroup);
  }

  // ------------------------------------------------------- Carved Rock Tunnels

  private buildRockTunnels(stoneTex: THREE.CanvasTexture): void {
    const linerMat = new THREE.MeshStandardMaterial({
      color: 0x3b3b40,
      map: stoneTex,
      roughness: 0.92,
      metalness: 0.05,
      side: THREE.DoubleSide,
    });
    const portalMat = new THREE.MeshStandardMaterial({
      color: 0xa69c8e,
      map: stoneTex,
      roughness: 0.9,
      metalness: 0.02,
    });
    const rockCapMat = new THREE.MeshStandardMaterial({
      color: 0x7e766b,
      roughness: 0.95,
      metalness: 0,
    });
    const lampMat = new THREE.MeshBasicMaterial({ color: 0xffb85c });
    this.tunnelLampMats.push(lampMat);
    this.disposables.push(linerMat, portalMat, rockCapMat, lampMat);

    const lampGeo = new THREE.BoxGeometry(0.65, 0.25, 3.8);
    const dummy = new THREE.Object3D();

    for (const spec of TUNNEL_SPECS) {
      const spline = this.roads.splines.find((s) => s.id === spec.splineId);
      if (!spline) continue;
      const n = spline.samples.length;
      const iStart = Math.max(0, Math.floor(spec.startFrac * n));
      const iEnd = Math.min(n - 1, Math.ceil(spec.endFrac * n));
      if (iEnd - iStart < 6) continue;

      const tGroup = new THREE.Group();
      tGroup.name = spec.id;
      const halfW = spline.width * 0.5 + 1.8;
      const archR = halfW;
      const infoPts: Array<[number, number]> = [];

      // Create semi-cylindrical vaulted tunnel segments along the spline
      const archGeo = new THREE.CylinderGeometry(
        archR,
        archR,
        1,
        14,
        1,
        true,
        0,
        Math.PI,
      );
      archGeo.rotateX(Math.PI / 2);
      archGeo.rotateZ(Math.PI / 2);

      // Rock cliff mound cap enveloping the top of each tunnel so it feels carved out
      const rockGeo = new THREE.DodecahedronGeometry(archR * 1.48, 0);
      const count = Math.ceil((iEnd - iStart) / 3);
      const arches = new THREE.InstancedMesh(archGeo, linerMat, count);
      const rocks = new THREE.InstancedMesh(rockGeo, rockCapMat, count);
      const lamps = new THREE.InstancedMesh(lampGeo, lampMat, count);
      let idx = 0;

      for (let i = iStart; i < iEnd && idx < count; i += 3) {
        const a = spline.samples[i];
        const b = spline.samples[Math.min(iEnd, i + 3)];
        const midX = (a.point.x + b.point.x) * 0.5;
        const midY = (a.point.y + b.point.y) * 0.5;
        const midZ = (a.point.z + b.point.z) * 0.5;
        const segLen = Math.max(6, a.point.distanceTo(b.point) + 1.6);
        const yaw = Math.atan2(b.point.x - a.point.x, b.point.z - a.point.z);

        dummy.position.set(midX, midY + 0.1, midZ);
        dummy.rotation.set(0, yaw, 0);
        dummy.scale.set(1, 0.88, segLen);
        dummy.updateMatrix();
        arches.setMatrixAt(idx, dummy.matrix);

        // Draped limestone boulder cap riding over the vaulted arch
        dummy.position.set(midX, midY + archR * 0.88, midZ);
        dummy.scale.set(1.38, 0.72, segLen / (archR * 1.4) + 0.35);
        dummy.updateMatrix();
        rocks.setMatrixAt(idx, dummy.matrix);

        // Glowing warm sodium-amber overhead ceiling light strips
        dummy.position.set(midX, midY + archR * 0.8, midZ);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        lamps.setMatrixAt(idx, dummy.matrix);

        this.tunnelVolumes.push({ x: midX, z: midZ, r: halfW + 4 });
        infoPts.push([midX, midZ]);
        idx++;
      }
      arches.count = idx;
      rocks.count = idx;
      lamps.count = idx;
      arches.computeBoundingSphere();
      rocks.computeBoundingSphere();
      lamps.computeBoundingSphere();
      tGroup.add(arches, rocks, lamps);
      this.disposables.push(archGeo, rockGeo);

      // Build monumental carved stone portal walls at both tunnel entrances
      const portalGeo = new THREE.BoxGeometry(halfW * 2 + 12, archR * 1.65, 2.8);
      this.disposables.push(portalGeo);
      for (const endIdx of [iStart, iEnd]) {
        const s = spline.samples[endIdx];
        const yaw = Math.atan2(s.tangent.x, s.tangent.z);
        const portal = new THREE.Group();
        portal.position.set(s.point.x, s.point.y, s.point.z);
        portal.rotation.y = yaw;

        // Flanking stone pilasters framing the portal cleanly outside lane width
        const sideGeo = new THREE.BoxGeometry(6.5, archR * 1.45, 3.8);
        const pilL = new THREE.Mesh(sideGeo, portalMat);
        pilL.position.set(halfW + 3.2, archR * 0.65, 0);
        const pilR = pilL.clone();
        pilR.position.x = -(halfW + 3.2);
        // Lintel beam high above lane clearance
        const lintel = new THREE.Mesh(
          new THREE.BoxGeometry(halfW * 2 + 12.8, 4.4, 4.2),
          portalMat,
        );
        lintel.position.set(0, archR * 1.05, 0);
        portal.add(pilL, pilR, lintel);
        tGroup.add(portal);
      }

      this.tunnelInfos.push({ id: spec.id, name: spec.name, points: infoPts });
      this.group.add(tGroup);
    }
    this.disposables.push(lampGeo);
  }

  // -------------------------------------- Terraced Village & Harbor Marina

  private buildTerracedVillageAndMarina(windowTex: THREE.CanvasTexture): void {
    const rng = mulberry32(0xa4a1f1);
    const villageGroup = new THREE.Group();
    villageGroup.name = 'amalfi-terraced-village';

    const villaGeo = new THREE.BoxGeometry(1, 1, 1);
    const roofGeo = new THREE.ConeGeometry(0.76, 0.42, 4);
    roofGeo.rotateY(Math.PI / 4);
    const plinthGeo = new THREE.BoxGeometry(1.06, 1, 1.06);

    const villaMat = new THREE.MeshStandardMaterial({
      map: windowTex,
      roughness: 0.88,
      metalness: 0.02,
    });
    const roofMat = new THREE.MeshStandardMaterial({
      roughness: 0.82,
      metalness: 0.04,
    });
    const stoneMat = new THREE.MeshStandardMaterial({
      color: 0x9b9286,
      roughness: 0.92,
      metalness: 0.02,
    });
    this.disposables.push(villaGeo, roofGeo, plinthGeo, villaMat, roofMat, stoneMat);

    // Scatter pastel Mediterranean houses in scenic tiers inside & overlooking the town plateau
    const placements: Array<{ x: number; y: number; z: number; w: number; h: number; d: number; yaw: number }> = [];
    for (let attempt = 0; attempt < 420 && placements.length < 96; attempt++) {
      const ang = rng() * Math.PI * 2;
      const rad = 75 + rng() * 640;
      const x = Math.cos(ang) * rad;
      const z = 440 + Math.sin(ang) * rad * 0.72;
      if (z > 980 || z < 110) continue;
      const hit = this.roads.closest(x, z, 28);
      if (hit && hit.distance < 19) continue;
      const y = this.terrain.heightAt(x, z);
      if (y < SEA_LEVEL + 6) continue;
      if (placements.some((p) => Math.hypot(p.x - x, p.z - z) < 24)) continue;

      const w = 11 + rng() * 11;
      const d = 10 + rng() * 10;
      const h = 11 + rng() * 16;
      const yaw = Math.atan2(-x, 1200 - z) + (rng() - 0.5) * 0.35;
      placements.push({ x, y, z, w, h, d, yaw });
    }

    const vMesh = new THREE.InstancedMesh(villaGeo, villaMat, placements.length);
    const rMesh = new THREE.InstancedMesh(roofGeo, roofMat, placements.length);
    const pMesh = new THREE.InstancedMesh(plinthGeo, stoneMat, placements.length);
    const dummy = new THREE.Object3D();
    const col = new THREE.Color();

    placements.forEach((p, i) => {
      // Main pastel stucco body
      dummy.position.set(p.x, p.y + p.h * 0.5, p.z);
      dummy.rotation.set(0, p.yaw, 0);
      dummy.scale.set(p.w, p.h, p.d);
      dummy.updateMatrix();
      vMesh.setMatrixAt(i, dummy.matrix);
      col.setHex(STUCCO_PALETTE[Math.floor(rng() * STUCCO_PALETTE.length)]);
      vMesh.setColorAt(i, col);

      // Pitched terracotta roof
      dummy.position.set(p.x, p.y + p.h + p.w * 0.16, p.z);
      dummy.scale.set(p.w * 1.06, p.w * 0.85, p.d * 1.06);
      dummy.updateMatrix();
      rMesh.setMatrixAt(i, dummy.matrix);
      col.setHex(ROOF_COLORS[Math.floor(rng() * ROOF_COLORS.length)]);
      rMesh.setColorAt(i, col);

      // Deep stone foundation plinth rooting the cliff house solidly into slopes
      const pDepth = 18;
      dummy.position.set(p.x, p.y - pDepth * 0.5 + 0.6, p.z);
      dummy.scale.set(p.w, pDepth, p.d);
      dummy.updateMatrix();
      pMesh.setMatrixAt(i, dummy.matrix);

      this.colliders.push({
        x: p.x,
        y: p.y + p.h * 0.5,
        z: p.z,
        radius: Math.max(p.w, p.d) * 0.55,
        height: p.h,
        kind: 'building',
        tag: 'building',
      });
    });

    vMesh.computeBoundingSphere();
    rMesh.computeBoundingSphere();
    pMesh.computeBoundingSphere();
    if (vMesh.instanceColor) vMesh.instanceColor.needsUpdate = true;
    if (rMesh.instanceColor) rMesh.instanceColor.needsUpdate = true;
    villageGroup.add(vMesh, rMesh, pMesh);

    // Iconic Whitewashed Campanile Bell Tower overlooking the harbor square
    const towerX = 115;
    const towerZ = 560;
    const towerY = this.terrain.heightAt(towerX, towerZ);
    const campanile = new THREE.Group();
    campanile.position.set(towerX, towerY, towerZ);
    const campMat = new THREE.MeshStandardMaterial({ color: 0xf4eee4, roughness: 0.82 });
    const domeMat = new THREE.MeshStandardMaterial({ color: 0x2b7e86, roughness: 0.32, metalness: 0.25 });
    const shaft = new THREE.Mesh(new THREE.BoxGeometry(10.5, 44, 10.5), campMat);
    shaft.position.y = 20;
    const belfry = new THREE.Mesh(new THREE.BoxGeometry(9.2, 8, 9.2), stoneMat);
    belfry.position.y = 45;
    const dome = new THREE.Mesh(new THREE.SphereGeometry(5.2, 16, 12, 0, Math.PI * 2, 0, Math.PI * 0.55), domeMat);
    dome.position.y = 49;
    campanile.add(shaft, belfry, dome);
    villageGroup.add(campanile);
    this.disposables.push(campMat, domeMat);

    // Harbor Marina Stone Piers & 14 Gently Bobbing Sailboats/Yachts in the Cove
    const pierMat = new THREE.MeshStandardMaterial({ color: 0x9b8f7e, roughness: 0.88 });
    const woodMat = new THREE.MeshStandardMaterial({ color: 0x7c5a3c, roughness: 0.85 });
    const hullMat = new THREE.MeshStandardMaterial({ color: 0xf6f8fb, roughness: 0.28, metalness: 0.12 });
    const sailMat = new THREE.MeshStandardMaterial({ color: 0xfffaf0, roughness: 0.72, side: THREE.DoubleSide });
    const stripeMat = new THREE.MeshStandardMaterial({ color: 0x1d4e89, roughness: 0.45 });
    this.disposables.push(pierMat, woodMat, hullMat, sailMat, stripeMat);

    const pierGeo = new THREE.BoxGeometry(14, 4.5, 195);
    const pierL = new THREE.Mesh(pierGeo, pierMat);
    pierL.position.set(-140, SEA_LEVEL + 0.6, 1065);
    const pierR = new THREE.Mesh(pierGeo, pierMat);
    pierR.position.set(160, SEA_LEVEL + 0.6, 1085);
    villageGroup.add(pierL, pierR);
    this.disposables.push(pierGeo);

    const hullGeo = new THREE.BoxGeometry(4.6, 1.9, 13.5);
    const cabinGeo = new THREE.BoxGeometry(3.3, 1.4, 5.2);
    const mastGeo = new THREE.CylinderGeometry(0.11, 0.14, 15.5, 6);
    const sailShape = new THREE.Shape();
    sailShape.moveTo(0, 0);
    sailShape.lineTo(0, 13);
    sailShape.lineTo(6.2, 0.8);
    sailShape.closePath();
    const sailGeo = new THREE.ShapeGeometry(sailShape);
    this.disposables.push(hullGeo, cabinGeo, mastGeo, sailGeo);

    for (let i = 0; i < 14; i++) {
      const boat = new THREE.Group();
      const bx = (i < 7 ? -260 + i * 36 : 240 + (i - 7) * 44) + (rng() - 0.5) * 18;
      const bz = 1090 + rng() * 240;
      const hull = new THREE.Mesh(hullGeo, hullMat);
      hull.position.y = 0.6;
      const trim = new THREE.Mesh(new THREE.BoxGeometry(4.8, 0.45, 13.6), stripeMat);
      trim.position.y = 1.05;
      const cabin = new THREE.Mesh(cabinGeo, hullMat);
      cabin.position.set(0, 2.0, -0.6);
      const mast = new THREE.Mesh(mastGeo, woodMat);
      mast.position.set(0, 8.2, 0.8);
      const sail = new THREE.Mesh(sailGeo, sailMat);
      sail.position.set(0, 2.4, 0.8);
      sail.rotation.y = Math.PI * 0.5;
      boat.add(hull, trim, cabin, mast);
      if (i % 2 === 0) boat.add(sail);
      const s = 0.85 + rng() * 0.65;
      boat.scale.setScalar(s);
      boat.position.set(bx, SEA_LEVEL + 0.1, bz);
      boat.rotation.y = rng() * Math.PI * 2;
      villageGroup.add(boat);
      this.boats.push({ mesh: boat, baseY: SEA_LEVEL + 0.1, phase: rng() * Math.PI * 2 });
    }

    this.group.add(villageGroup);
  }

  // --------------------------------------------------- East Headland Lighthouse

  private buildLighthouse(): void {
    const lx = 1780;
    const lz = 980;
    const ly = this.terrain.heightAt(lx, lz);
    const group = new THREE.Group();
    group.name = 'east-headland-lighthouse';
    group.position.set(lx, ly, lz);

    const whiteMat = new THREE.MeshStandardMaterial({ color: 0xf4f1ea, roughness: 0.72 });
    const redMat = new THREE.MeshStandardMaterial({ color: 0xb93b2a, roughness: 0.68 });
    const ironMat = new THREE.MeshStandardMaterial({ color: 0x262c34, roughness: 0.4, metalness: 0.78 });
    const bulbMat = new THREE.MeshBasicMaterial({ color: 0xffe49a });
    const beamMat = new THREE.MeshBasicMaterial({
      color: 0xfff0c2,
      transparent: true,
      opacity: 0.16,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.lighthouseBulbMat = bulbMat;
    this.disposables.push(whiteMat, redMat, ironMat, bulbMat, beamMat);

    const base = new THREE.Mesh(new THREE.CylinderGeometry(6.8, 8.2, 6, 16), whiteMat);
    base.position.y = 2;
    const stripe1 = new THREE.Mesh(new THREE.CylinderGeometry(5.6, 6.7, 13, 16), redMat);
    stripe1.position.y = 11.5;
    const mid = new THREE.Mesh(new THREE.CylinderGeometry(4.7, 5.6, 13, 16), whiteMat);
    mid.position.y = 24.5;
    const stripe2 = new THREE.Mesh(new THREE.CylinderGeometry(4.1, 4.7, 10, 16), redMat);
    stripe2.position.y = 36;
    const gallery = new THREE.Mesh(new THREE.CylinderGeometry(5.4, 5.0, 1.4, 16), ironMat);
    gallery.position.y = 41.4;
    const lantern = new THREE.Mesh(new THREE.CylinderGeometry(3.2, 3.2, 5.6, 12), bulbMat);
    lantern.position.y = 44.8;
    const cap = new THREE.Mesh(new THREE.ConeGeometry(4.2, 4.6, 16), redMat);
    cap.position.y = 49.5;

    const beamGroup = new THREE.Group();
    beamGroup.position.y = 44.8;
    const coneGeo = new THREE.ConeGeometry(28, 220, 16, 1, true);
    coneGeo.rotateZ(-Math.PI / 2);
    coneGeo.translate(110, 0, 0);
    const beam1 = new THREE.Mesh(coneGeo, beamMat);
    const beam2 = beam1.clone();
    beam2.rotation.y = Math.PI;
    beamGroup.add(beam1, beam2);
    this.lighthouseBeam = beamGroup;

    group.add(base, stripe1, mid, stripe2, gallery, lantern, cap, beamGroup);
    this.group.add(group);
  }

  // ------------------------------------------------ Mediterranean Cypress Groves

  private buildCypressGroves(): void {
    const rng = mulberry32(0xc196e5);
    const trunkGeo = new THREE.CylinderGeometry(0.28, 0.42, 4.2, 6);
    const crownGeo = new THREE.ConeGeometry(1.65, 16.5, 7);
    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x4f3d2d, roughness: 0.94 });
    const crownMat = new THREE.MeshStandardMaterial({ color: 0x2f4e2a, roughness: 0.88 });
    this.disposables.push(trunkGeo, crownGeo, trunkMat, crownMat);

    const pts: Array<{ x: number; y: number; z: number; s: number }> = [];
    for (let i = 0; i < 650 && pts.length < 260; i++) {
      const x = (rng() - 0.5) * 4400;
      const z = -1800 + rng() * 2900;
      if (isBridgeCoord(x, z)) continue;
      const y = this.terrain.heightAt(x, z);
      if (y < SEA_LEVEL + 4 || y > 135) continue;
      const hit = this.roads.closest(x, z, 26);
      if (hit && hit.distance < hit.spline.width * 0.5 + 8) continue;
      // Favor clustering near the terraced village, headlands & alpine slopes
      const villageBias = Math.hypot(x, z - 440) < 920;
      const headBias = Math.hypot(x - 1780, z - 980) < 420;
      if (!villageBias && !headBias && rng() > 0.45) continue;
      pts.push({ x, y, z, s: 0.8 + rng() * 0.65 });
    }

    const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, pts.length);
    const crowns = new THREE.InstancedMesh(crownGeo, crownMat, pts.length);
    const dummy = new THREE.Object3D();
    const col = new THREE.Color();

    pts.forEach((p, i) => {
      dummy.position.set(p.x, p.y + 1.8 * p.s, p.z);
      dummy.rotation.set(0, rng() * Math.PI * 2, 0);
      dummy.scale.setScalar(p.s);
      dummy.updateMatrix();
      trunks.setMatrixAt(i, dummy.matrix);

      dummy.position.set(p.x, p.y + 10.6 * p.s, p.z);
      dummy.updateMatrix();
      crowns.setMatrixAt(i, dummy.matrix);
      col.setHex(i % 3 === 0 ? 0x264222 : i % 3 === 1 ? 0x34572c : 0x3f6132);
      crowns.setColorAt(i, col);
    });

    trunks.computeBoundingSphere();
    crowns.computeBoundingSphere();
    if (crowns.instanceColor) crowns.instanceColor.needsUpdate = true;
    this.group.add(trunks, crowns);
  }

  // ----------------------------------------------------------- ColliderWorld

  queryNear(x: number, z: number, radius: number, out: Collider[]): Collider[] {
    for (let i = 0; i < this.colliders.length; i++) {
      const c = this.colliders[i];
      const dx = c.x - x;
      const dz = c.z - z;
      if (dx * dx + dz * dz <= (radius + c.radius) * (radius + c.radius)) {
        out.push(c);
      }
    }
    return out;
  }

  querySwept(x0: number, z0: number, x1: number, z1: number, radius: number, out: Collider[]): Collider[] {
    const minX = Math.min(x0, x1) - radius - 20;
    const maxX = Math.max(x0, x1) + radius + 20;
    const minZ = Math.min(z0, z1) - radius - 20;
    const maxZ = Math.max(z0, z1) + radius + 20;
    for (let i = 0; i < this.colliders.length; i++) {
      const c = this.colliders[i];
      if (c.x < minX || c.x > maxX || c.z < minZ || c.z > maxZ) continue;
      out.push(c);
    }
    return out;
  }

  dispose(): void {
    this.group.removeFromParent();
    for (const d of this.disposables) d.dispose();
    this.group.clear();
  }
}
