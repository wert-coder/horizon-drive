import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/**
 * Hand-built sports coupe exported from Blender (`public/models/car.glb`).
 *
 * Convention: +Z forward, +Y up, origin on the ground under the car centre.
 *   body    group, ground-centre origin, all painted panels/glass/lights
 *   wheels  [front-left, front-right, rear-left, rear-right] groups whose
 *           origins sit at the wheel centres; rotate .x to spin them
 *   root    ready-to-use group (body + wheels) for NPC traffic
 *
 * Materials are per-instance clones for Paint/Taillight/ReverseLight/
 * Headlight/BoostGlow, so traffic cars can have different paint and lights.
 */

export const CAR_PAINTS = [
  0xc4121f, // solar red
  0x0f2a4a, // midnight blue
  0xd9dde2, // pearl white
  0x15181c, // obsidian
  0x8d9aa5, // titanium silver
  0xd8a018, // signal amber
  0x14493c, // british green
  0x4b2a7a, // violet
] as const;

export interface CarModel {
  /** Ground-centre hierarchy; safe for NPCs. */
  root: THREE.Group;
  /** Painted body shell (ground-centre origin). */
  body: THREE.Group;
  /** Wheel spin groups, FL/FR/RL/RR order (origins at wheel centres). */
  wheels: THREE.Group[];
  setPaint(color: number): void;
  /** 0 = tail lamps dim, 1 = full brake glow. */
  setBrakes(level: number): void;
  setReverse(on: boolean): void;
  /** 0..1 headlight lens glow. */
  setHeadlights(level: number): void;
  setBoost(on: boolean): void;
  /** 0..1 crash wear: darkens/scuffs the paint. */
  setDamage(level: number): void;
  dispose(): void;
}

interface LoadedTemplate {
  scene: THREE.Group;
  animations: THREE.AnimationClip[];
}

let templatePromise: Promise<LoadedTemplate> | null = null;

function loadTemplate(url: string): Promise<LoadedTemplate> {
  if (!templatePromise) {
    templatePromise = new Promise((resolve, reject) => {
      new GLTFLoader().load(
        url,
        (gltf) => resolve({ scene: gltf.scene, animations: gltf.animations }),
        undefined,
        (err) => {
          templatePromise = null;
          reject(err instanceof Error ? err : new Error(String(err)));
        },
      );
    });
  }
  return templatePromise;
}

function requireNode(root: THREE.Object3D, name: string): THREE.Object3D {
  const node = root.getObjectByName(name);
  if (!node) throw new Error(`car.glb: missing node "${name}"`);
  return node;
}

function asMaterial(material: THREE.Material | THREE.Material[]): THREE.Material[] {
  return Array.isArray(material) ? material : [material];
}

function cloneMaterials(mesh: THREE.Mesh): void {
  if (Array.isArray(mesh.material)) {
    mesh.material = mesh.material.map((m) => m.clone());
  } else {
    mesh.material = mesh.material.clone();
  }
}

function tuneMaterial(material: THREE.Material): void {
  const standard = material as THREE.MeshStandardMaterial;
  if ('envMapIntensity' in standard) standard.envMapIntensity = 1.15;
  if (material.name === 'Glass') {
    const glass = material as THREE.MeshPhysicalMaterial;
    glass.roughness = Math.max(glass.roughness, 0.1);
    glass.metalness = 0.05;
    glass.clearcoat = 0.3;
    glass.clearcoatRoughness = 0.1;
    glass.envMapIntensity = 0.85;
  }
  if (material.name === 'Paint') {
    const paint = material as THREE.MeshPhysicalMaterial;
    paint.envMapIntensity = 1.15;
    paint.roughness = Math.max(paint.roughness, 0.28);
    paint.clearcoat = Math.min(paint.clearcoat, 0.82);
    paint.clearcoatRoughness = Math.max(paint.clearcoatRoughness, 0.04);
  }
}

/**
 * Load (and cache) the car GLB, returning an independent instance.
 * Safe to call repeatedly; geometry is shared, mutable materials are cloned.
 */
export async function loadCarModel(url = 'models/car.glb'): Promise<CarModel> {
  const tpl = await loadTemplate(url);
  const root = tpl.scene.clone(true);

  const body = requireNode(root, 'Body') as THREE.Group;
  const wheelNodes = ['Wheel_FL', 'Wheel_FR', 'Wheel_RL', 'Wheel_RR'].map((name) =>
    requireNode(root, name),
  );

  const paintMaterials: THREE.MeshPhysicalMaterial[] = [];
  const brakeMaterials: THREE.MeshStandardMaterial[] = [];
  const reverseMaterials: THREE.MeshStandardMaterial[] = [];
  const headlightMaterials: THREE.MeshStandardMaterial[] = [];
  const boostMaterials: THREE.MeshStandardMaterial[] = [];

  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    cloneMaterials(mesh);
    for (const material of asMaterial(mesh.material)) {
      tuneMaterial(material);
      switch (material.name) {
        case 'Paint':
          paintMaterials.push(material as THREE.MeshPhysicalMaterial);
          break;
        case 'Taillight':
          brakeMaterials.push(material as THREE.MeshStandardMaterial);
          break;
        case 'ReverseLight':
          reverseMaterials.push(material as THREE.MeshStandardMaterial);
          break;
        case 'Headlight':
          headlightMaterials.push(material as THREE.MeshStandardMaterial);
          break;
        case 'BoostGlow':
          boostMaterials.push(material as THREE.MeshStandardMaterial);
          break;
      }
    }
  });

  // Rebuild a clean hierarchy: body + four spin groups at the wheel centres.
  const wheels = wheelNodes.map((node) => {
    const centre = new THREE.Vector3();
    node.getWorldPosition(centre);
    root.worldToLocal(centre);
    const spin = new THREE.Group();
    spin.position.copy(centre);
    spin.add(node);
    node.position.set(0, 0, 0);
    node.quaternion.identity();
    node.scale.set(1, 1, 1);
    return spin;
  });

  const cleanRoot = new THREE.Group();
  cleanRoot.name = 'CarRoot';
  body.position.set(0, 0, 0);
  cleanRoot.add(body);
  for (const wheel of wheels) cleanRoot.add(wheel);

  const basePaint = paintMaterials[0]?.color.clone() ?? new THREE.Color(0xc4121f);

  return {
    root: cleanRoot,
    body,
    wheels,
    setPaint(color: number): void {
      basePaint.set(color);
      for (const m of paintMaterials) {
        m.color.set(color);
        m.needsUpdate = true;
      }
    },
    setBrakes(level: number): void {
      const l = Math.min(1, Math.max(0, level));
      for (const m of brakeMaterials) m.emissiveIntensity = 0.7 + 3.6 * l;
    },
    setReverse(on: boolean): void {
      for (const m of reverseMaterials) m.emissiveIntensity = on ? 2.8 : 0.03;
    },
    setHeadlights(level: number): void {
      const l = Math.min(1, Math.max(0, level));
      for (const m of headlightMaterials) m.emissiveIntensity = 0.9 + 3.4 * l;
    },
    setBoost(on: boolean): void {
      for (const m of boostMaterials) m.emissiveIntensity = on ? 4.5 : 0;
    },
    setDamage(level: number): void {
      const l = Math.min(1, Math.max(0, level));
      for (const m of paintMaterials) {
        m.color.copy(basePaint).multiplyScalar(1 - 0.38 * l);
        m.roughness = 0.24 + 0.45 * l;
      }
    },
    dispose(): void {
      root.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (!mesh.isMesh) return;
        mesh.geometry.dispose();
        for (const m of asMaterial(mesh.material)) m.dispose();
      });
    },
  };
}

/** Traffic paint helper (stable per index). */
export function paintForIndex(index: number): number {
  return CAR_PAINTS[index % CAR_PAINTS.length];
}

/**
 * Merged low-draw-call version of the coupe for NPC traffic: the 16 GLB
 * meshes/32 primitives collapse into 4 body meshes + 4 wheel meshes sharing
 * one kit of geometries, while keeping paints, lights and spinning wheels.
 */
export interface TrafficKit {
  /** Paint panels (ground-centre local space, no colour attribute). */
  paint: THREE.BufferGeometry;
  /** Chrome/carbon/glass/trim/tyres — vertex-coloured static body. */
  bodyStatic: THREE.BufferGeometry;
  headlights: THREE.BufferGeometry;
  taillights: THREE.BufferGeometry;
  /** Wheel-centred merged geometry per wheel (FL, FR, RL, RR). */
  wheels: THREE.BufferGeometry[];
  /** Low-detail far-LOD wheel (single merged tyre + rim, vertex-coloured). */
  lowWheel: THREE.BufferGeometry;
  wheelCenters: THREE.Vector3[];
  wheelRadius: number;
  dispose(): void;
}

/** Vertex-colour a geometry (position/normal only) for the shared traffic kit. */
function paintTrafficGeo(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo;
  if (g !== geo) geo.dispose();
  g.deleteAttribute('uv');
  const c = new THREE.Color(hex);
  const pos = g.getAttribute('position') as THREE.BufferAttribute;
  const colors = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    colors[i * 3] = c.r;
    colors[i * 3 + 1] = c.g;
    colors[i * 3 + 2] = c.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  g.clearGroups();
  return g;
}

function buildLowWheel(): THREE.BufferGeometry {
  const tyre = new THREE.CylinderGeometry(0.36, 0.36, 0.25, 14, 1);
  tyre.rotateZ(Math.PI / 2);
  const rim = new THREE.CylinderGeometry(0.225, 0.225, 0.265, 10, 1);
  rim.rotateZ(Math.PI / 2);
  const merged = mergeGeometries(
    [paintTrafficGeo(tyre, 0x14161a), paintTrafficGeo(rim, 0xa7afb8)],
    false,
  );
  if (!merged) throw new Error('traffic kit: low wheel merge failed');
  merged.computeBoundingSphere();
  return merged;
}

let trafficKitPromise: Promise<TrafficKit> | null = null;

/** Load + merge the traffic kit once; shared geometry across every NPC. */
export function loadTrafficKit(url = 'models/car.glb'): Promise<TrafficKit> {
  if (!trafficKitPromise) {
    trafficKitPromise = buildTrafficKit(url).catch((err) => {
      trafficKitPromise = null;
      throw err;
    });
  }
  return trafficKitPromise;
}

async function buildTrafficKit(url: string): Promise<TrafficKit> {
  const tpl = await loadTemplate(url);
  tpl.scene.updateMatrixWorld(true);

  const buckets: Record<string, THREE.BufferGeometry[]> = {
    paint: [],
    bodyStatic: [],
    headlights: [],
    taillights: [],
  };
  const wheelBuckets: THREE.BufferGeometry[][] = [[], [], [], []];

  const pushPart = (
    bucket: THREE.BufferGeometry[],
    mesh: THREE.Mesh,
    matrix: THREE.Matrix4,
    withColor: boolean,
  ): void => {
    const src = mesh.geometry;
    const g = src.index ? src.toNonIndexed() : src.clone();
    g.applyMatrix4(matrix);
    const pos = g.getAttribute('position');
    const nrm = g.getAttribute('normal');
    if (!pos || !nrm) {
      g.dispose();
      return;
    }
    const out = new THREE.BufferGeometry();
    out.setAttribute('position', pos);
    out.setAttribute('normal', nrm);
    if (withColor) {
      const mats = (Array.isArray(mesh.material) ? mesh.material : [mesh.material]) as THREE.MeshStandardMaterial[];
      const mat = mats[0];
      const base = mat?.color ?? new THREE.Color(0x808080);
      const em = mat?.emissive ?? new THREE.Color(0x000000);
      const r = Math.min(1, Math.max(base.r, em.r * 0.7));
      const gr = Math.min(1, Math.max(base.g, em.g * 0.7));
      const b = Math.min(1, Math.max(base.b, em.b * 0.7));
      const colors = new Float32Array(pos.count * 3);
      for (let i = 0; i < pos.count; i++) {
        colors[i * 3] = r;
        colors[i * 3 + 1] = gr;
        colors[i * 3 + 2] = b;
      }
      out.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    }
    // Merge requires matching attribute sets.
    for (const name of Object.keys(g.attributes)) {
      if (name !== 'position' && name !== 'normal' && name !== 'color') g.deleteAttribute(name);
    }
    g.dispose();
    bucket.push(out);
  };

  const root = tpl.scene;
  const body = root.getObjectByName('Body');
  body?.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    const name = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material)?.name ?? '';
    const matrix = mesh.matrixWorld.clone();
    if (name === 'Paint') pushPart(buckets.paint, mesh, matrix, false);
    else if (name === 'Headlight') pushPart(buckets.headlights, mesh, matrix, false);
    else if (name === 'Taillight') pushPart(buckets.taillights, mesh, matrix, false);
    else pushPart(buckets.bodyStatic, mesh, matrix, true);
  });

  const wheelNames = ['Wheel_FL', 'Wheel_FR', 'Wheel_RL', 'Wheel_RR'];
  const wheelCenters: THREE.Vector3[] = [];
  for (let w = 0; w < wheelNames.length; w++) {
    const node = root.getObjectByName(wheelNames[w]);
    const centre = new THREE.Vector3();
    if (node) node.getWorldPosition(centre);
    wheelCenters.push(centre);
    node?.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh) return;
      const matrix = mesh.matrixWorld.clone();
      const local = new THREE.Matrix4().makeTranslation(-centre.x, -centre.y, -centre.z).multiply(matrix);
      pushPart(wheelBuckets[w], mesh, local, true);
    });
  }

  const merge = (parts: THREE.BufferGeometry[], label: string): THREE.BufferGeometry => {
    if (parts.length === 0) {
      const empty = new THREE.BufferGeometry();
      empty.setAttribute('position', new THREE.BufferAttribute(new Float32Array(0), 3));
      empty.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(0), 3));
      return empty;
    }
    const merged = mergeGeometries(parts, false);
    for (const p of parts) p.dispose();
    if (!merged) throw new Error(`traffic kit: merge failed for ${label}`);
    merged.computeBoundingSphere();
    merged.computeBoundingBox();
    return merged;
  };

  const kit: TrafficKit = {
    paint: merge(buckets.paint, 'paint'),
    bodyStatic: merge(buckets.bodyStatic, 'body'),
    headlights: merge(buckets.headlights, 'headlights'),
    taillights: merge(buckets.taillights, 'taillights'),
    wheels: wheelBuckets.map((parts, i) => merge(parts, `wheel${i}`)),
    lowWheel: buildLowWheel(),
    wheelCenters,
    wheelRadius: Math.abs(wheelCenters[0]?.y ?? 0.36) || 0.36,
    dispose(): void {
      kit.paint.dispose();
      kit.bodyStatic.dispose();
      kit.headlights.dispose();
      kit.taillights.dispose();
      kit.lowWheel.dispose();
      for (const g of kit.wheels) g.dispose();
    },
  };
  return kit;
}
