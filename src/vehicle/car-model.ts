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

/** Steering wheel rotation per radian of road-wheel steer angle. */
export const STEER_WHEEL_RATIO = 3.6;

export interface CarModelInfo {
  /** [width, height, length] of the body (with wheels) in metres. */
  dims: [number, number, number];
  /** Wheel centres relative to the ground-centre origin (FL/FR/RL/RR). */
  wheelCenters: [number, number, number][];
  /** Visual wheel radius derived from the front axle height (m). */
  wheelRadius: number;
  /** Front/rear axle distance (m). */
  wheelbase: number;
  /** Track width between left/right wheel centres (m). */
  track: number;
  hasInterior: boolean;
  hasSteerWheel: boolean;
  hasDriverEye: boolean;
}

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
  /** Optional GLB cockpit nodes (Interior / Steer_Wheel / DriverEye). */
  interior: THREE.Object3D | null;
  steerWheel: THREE.Object3D | null;
  driverEye: THREE.Object3D | null;
  hasInterior: boolean;
  /** Body bounds in the model's ground-centre space (after reparenting). */
  info: CarModelInfo;
  setInteriorVisible(visible: boolean): void;
  /** True while the cockpit interior is being rendered. */
  isInteriorVisible(): boolean;
  /** True while the exterior glass canopy is being rendered. */
  isGlassVisible(): boolean;
  /**
   * Rotate the steering wheel node: road-wheel steer angle in radians
   * (+ = left turn). Scaled by `STEER_WHEEL_RATIO` about the column axis.
   */
  setSteerAngle(rad: number): void;
  /** Last applied steering wheel rotation in radians (+ = left). */
  getSteerAngle(): number;
  /** Driver-eye POV: show interior, hide windshield/glass blockers. */
  setDriverView(enabled: boolean): void;
  dispose(): void;
}

interface LoadedTemplate {
  scene: THREE.Group;
  animations: THREE.AnimationClip[];
}

const templateCache = new Map<string, Promise<LoadedTemplate>>();

function loadTemplate(url: string): Promise<LoadedTemplate> {
  let pending = templateCache.get(url);
  if (!pending) {
    pending = new Promise((resolve, reject) => {
      new GLTFLoader().load(
        url,
        (gltf) => resolve({ scene: gltf.scene, animations: gltf.animations }),
        undefined,
        (err) => {
          templateCache.delete(url);
          reject(err instanceof Error ? err : new Error(String(err)));
        },
      );
    });
    templateCache.set(url, pending);
  }
  return pending;
}

function requireNode(root: THREE.Object3D, name: string): THREE.Object3D {
  const node = root.getObjectByName(name);
  if (!node) throw new Error(`car.glb: missing node "${name}"`);
  return node;
}

function asMaterial(material: THREE.Material | THREE.Material[]): THREE.Material[] {
  return Array.isArray(material) ? material : [material];
}

/** Materials whose state is mutated per car instance (paint, lamps, boosts). */
const MUTABLE_MATERIAL_NAMES = new Set([
  'Paint',
  'Taillight',
  'ReverseLight',
  'Headlight',
  'BoostGlow',
]);

/** Mark a material as shared across instances so dispose() never frees it. */
function markSharedMaterial(material: THREE.Material): void {
  material.userData.hdCarShared = true;
}

function isSharedMaterial(material: THREE.Material): boolean {
  return material.userData?.hdCarShared === true;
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
 * Prepared (URL-keyed) model cache: one rebuilt hierarchy, one tuned material
 * library and computed bounds per vehicle GLB. Instances are cheap clones
 * that share static materials/geometry and clone only per-instance mutable
 * materials (paint + lamps), so live garage swaps never re-parse, re-tune or
 * recompile the shared material set.
 */
interface PreparedCarModel {
  url: string;
  root: THREE.Group;
  info: CarModelInfo;
  /** Template materials that each instance must clone. */
  mutableMaterials: Set<THREE.Material>;
  wheelSpins: string[];
  hasInterior: boolean;
}

const preparedCache = new Map<string, Promise<PreparedCarModel>>();
const preparedReady = new Map<string, PreparedCarModel>();

const WHEEL_NODE_NAMES = ['Wheel_FL', 'Wheel_FR', 'Wheel_RL', 'Wheel_RR'] as const;
const WHEEL_SPIN_NAMES = ['CarWheelSpin_0', 'CarWheelSpin_1', 'CarWheelSpin_2', 'CarWheelSpin_3'] as const;

function buildPreparedModel(url: string, tpl: LoadedTemplate): PreparedCarModel {
  const root = tpl.scene.clone(true);

  const body = requireNode(root, 'Body') as THREE.Group;
  const wheelNodes = WHEEL_NODE_NAMES.map((name) => requireNode(root, name));

  const mutableMaterials = new Set<THREE.Material>();
  const seenMaterials = new Set<THREE.Material>();

  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    for (const material of asMaterial(mesh.material)) {
      if (seenMaterials.has(material)) continue;
      seenMaterials.add(material);
      tuneMaterial(material);
      if (MUTABLE_MATERIAL_NAMES.has(material.name)) {
        mutableMaterials.add(material);
      } else {
        markSharedMaterial(material);
      }
    }
  });

  // Rebuild a clean hierarchy: body + four spin groups at the wheel centres.
  const wheels = wheelNodes.map((node, i) => {
    const centre = new THREE.Vector3();
    node.getWorldPosition(centre);
    root.worldToLocal(centre);
    const spin = new THREE.Group();
    spin.name = WHEEL_SPIN_NAMES[i];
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

  const interior = cleanRoot.getObjectByName('Interior') ?? null;
  const steerWheel = cleanRoot.getObjectByName('Steer_Wheel') ?? null;
  const driverEye = cleanRoot.getObjectByName('DriverEye') ?? null;
  const hasInterior = interior !== null || steerWheel !== null;

  // Keep the optional cockpit cheap and hidden in exterior chase views.
  if (interior) interior.visible = false;
  if (steerWheel && !interior) steerWheel.visible = false;
  const noShadow = (obj: THREE.Object3D): void => {
    obj.traverse((node) => {
      const mesh = node as THREE.Mesh;
      if (!mesh.isMesh) return;
      mesh.castShadow = false;
      mesh.receiveShadow = false;
    });
  };
  if (interior) noShadow(interior);
  if (steerWheel) noShadow(steerWheel);

  cleanRoot.updateMatrixWorld(true);
  const bounds = new THREE.Box3().setFromObject(body);
  const size = bounds.getSize(new THREE.Vector3());
  const centres = wheels.map((w) => w.position);
  const fl = centres[0];
  const fr = centres[1];
  const rl = centres[2];
  const frontAxleZ = fl && fr ? (fl.z + fr.z) * 0.5 : 0;
  const rearAxleZ = rl ? rl.z : 0;
  const info: CarModelInfo = {
    dims: [size.x, size.y, size.z],
    wheelCenters: centres.map((c) => [c.x, c.y, c.z] as [number, number, number]),
    wheelRadius: fl ? Math.abs(fl.y) : 0.34,
    wheelbase: Math.abs(frontAxleZ - rearAxleZ),
    track: fl && fr ? Math.abs(fl.x - fr.x) : 0,
    hasInterior,
    hasSteerWheel: steerWheel !== null,
    hasDriverEye: driverEye !== null,
  };

  return {
    url,
    root: cleanRoot,
    info,
    mutableMaterials,
    wheelSpins: [...WHEEL_SPIN_NAMES],
    hasInterior,
  };
}

function loadPreparedModel(url: string): Promise<PreparedCarModel> {
  let pending = preparedCache.get(url);
  if (!pending) {
    pending = loadTemplate(url)
      .then((tpl) => {
        const prepared = buildPreparedModel(url, tpl);
        preparedReady.set(url, prepared);
        return prepared;
      })
      .catch((err) => {
        preparedCache.delete(url);
        preparedReady.delete(url);
        throw err;
      });
    preparedCache.set(url, pending);
  }
  return pending;
}

/** True once the vehicle GLB template has been parsed and cached. */
export function isCarModelPrepared(url = 'models/car.glb'): boolean {
  return preparedReady.has(url);
}

/**
 * Warm the URL-keyed model cache (template parse, hierarchy and material
 * tuning) without allocating a rendered instance. Safe to call repeatedly.
 */
export function prewarmCarModel(url = 'models/car.glb'): Promise<void> {
  return loadPreparedModel(url).then(() => undefined);
}

/** Warm several vehicle models in parallel; failures are swallowed per URL. */
export function prewarmCarModels(urls: readonly string[]): Promise<void> {
  return Promise.all(
    urls.map((url) => prewarmCarModel(url).catch(() => undefined)),
  ).then(() => undefined);
}

/** Synchronous instance allocation from a warm cache (null when not ready). */
export function instantiateCarModel(url = 'models/car.glb'): CarModel | null {
  const prepared = preparedReady.get(url);
  return prepared ? instantiatePrepared(prepared) : null;
}

function instantiatePrepared(prepared: PreparedCarModel): CarModel {
  const root = prepared.root.clone(true);
  const ownedMaterials: THREE.Material[] = [];
  const clonedByTemplate = new Map<THREE.Material, THREE.Material>();
  const paintMaterials: THREE.MeshPhysicalMaterial[] = [];
  const brakeMaterials: THREE.MeshStandardMaterial[] = [];
  const reverseMaterials: THREE.MeshStandardMaterial[] = [];
  const headlightMaterials: THREE.MeshStandardMaterial[] = [];
  const boostMaterials: THREE.MeshStandardMaterial[] = [];
  const glassMeshes: THREE.Mesh[] = [];

  const instanceMaterial = (template: THREE.Material): THREE.Material => {
    if (!prepared.mutableMaterials.has(template)) return template;
    let cloned = clonedByTemplate.get(template);
    if (!cloned) {
      cloned = template.clone();
      clonedByTemplate.set(template, cloned);
      ownedMaterials.push(cloned);
    }
    return cloned;
  };

  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    if (Array.isArray(mesh.material)) {
      const next = mesh.material.map((m) => instanceMaterial(m) as typeof m);
      mesh.material = next;
    } else {
      mesh.material = instanceMaterial(mesh.material) as typeof mesh.material;
    }
    const mats = asMaterial(mesh.material);
    let hasGlass = false;
    for (const material of mats) {
      switch (material.name) {
        case 'Paint':
          if (!paintMaterials.includes(material as THREE.MeshPhysicalMaterial)) {
            paintMaterials.push(material as THREE.MeshPhysicalMaterial);
          }
          break;
        case 'Taillight':
          if (!brakeMaterials.includes(material as THREE.MeshStandardMaterial)) {
            brakeMaterials.push(material as THREE.MeshStandardMaterial);
          }
          break;
        case 'ReverseLight':
          if (!reverseMaterials.includes(material as THREE.MeshStandardMaterial)) {
            reverseMaterials.push(material as THREE.MeshStandardMaterial);
          }
          break;
        case 'Headlight':
          if (!headlightMaterials.includes(material as THREE.MeshStandardMaterial)) {
            headlightMaterials.push(material as THREE.MeshStandardMaterial);
          }
          break;
        case 'BoostGlow':
          if (!boostMaterials.includes(material as THREE.MeshStandardMaterial)) {
            boostMaterials.push(material as THREE.MeshStandardMaterial);
          }
          break;
        case 'Glass':
          hasGlass = true;
          break;
      }
    }
    if (hasGlass) glassMeshes.push(mesh);
  });

  const body = requireNode(root, 'Body') as THREE.Group;
  const wheels: THREE.Group[] = [];
  for (const name of prepared.wheelSpins) {
    const spin = root.getObjectByName(name);
    if (!spin) throw new Error(`car.glb: missing rebuilt node "${name}"`);
    wheels.push(spin as THREE.Group);
  }
  const interior = root.getObjectByName('Interior') ?? null;
  const steerWheel = root.getObjectByName('Steer_Wheel') ?? null;
  const driverEye = root.getObjectByName('DriverEye') ?? null;
  const hasInterior = prepared.hasInterior;

  // Exterior shell panels parented under Body (excluding cockpit subtrees).
  const exteriorMeshes: THREE.Object3D[] = [];
  const collectExterior = (node: THREE.Object3D): void => {
    if (node === interior || node === steerWheel || node === driverEye) return;
    if ((node as THREE.Mesh).isMesh) {
      exteriorMeshes.push(node);
      return;
    }
    for (const child of node.children) collectExterior(child);
  };
  for (const child of body.children) collectExterior(child);

  const basePaint = paintMaterials[0]?.color.clone() ?? new THREE.Color(0xc4121f);
  let driverView = false;
  let interiorShown = false;
  let steerApplied = 0;

  const syncInterior = (): void => {
    if (interior) interior.visible = interiorShown || driverView;
    if (steerWheel && !interior) steerWheel.visible = driverView;
    for (let i = 0; i < glassMeshes.length; i++) glassMeshes[i].visible = !driverView;
    for (let i = 0; i < exteriorMeshes.length; i++) {
      exteriorMeshes[i].visible = !driverView;
    }
  };

  let disposed = false;
  return {
    root,
    body,
    wheels,
    interior,
    steerWheel,
    driverEye,
    hasInterior,
    info: prepared.info,
    setInteriorVisible(visible: boolean): void {
      interiorShown = visible;
      syncInterior();
    },
    isInteriorVisible(): boolean {
      return interior ? interior.visible : !!steerWheel && steerWheel.visible;
    },
    isGlassVisible(): boolean {
      for (let i = 0; i < glassMeshes.length; i++) {
        if (glassMeshes[i].visible) return true;
      }
      return false;
    },
    setSteerAngle(rad: number): void {
      const angle = clampNum(finiteNum(rad), -1, 1) * STEER_WHEEL_RATIO;
      steerApplied = angle;
      if (steerWheel) steerWheel.rotation.y = angle;
    },
    getSteerAngle(): number {
      return steerApplied;
    },
    setDriverView(enabled: boolean): void {
      driverView = enabled;
      syncInterior();
    },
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
      // Geometry and static materials are shared through the cached
      // template; only per-instance mutable material clones are owned here.
      if (disposed) return;
      disposed = true;
      for (const m of ownedMaterials) m.dispose();
      ownedMaterials.length = 0;
    },
  };
}

/**
 * Load (and cache) the car GLB, returning an independent instance.
 * Safe to call repeatedly; geometry is shared and static materials are
 * reused across instances, while Paint/light materials are cloned per car.
 */
export async function loadCarModel(url = 'models/car.glb'): Promise<CarModel> {
  const prepared = await loadPreparedModel(url);
  return instantiatePrepared(prepared);
}

/** Dispose only per-instance materials; shared template materials survive. */
export function disposeCarModelInstance(model: CarModel): void {
  model.dispose();
}

function finiteNum(v: number): number {
  return Number.isFinite(v) ? v : 0;
}
function clampNum(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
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

const trafficKitCache = new Map<string, Promise<TrafficKit>>();

/** Load + merge the traffic kit once per model URL; shared geometry across every NPC. */
export function loadTrafficKit(url = 'models/car.glb'): Promise<TrafficKit> {
  let pending = trafficKitCache.get(url);
  if (!pending) {
    pending = buildTrafficKit(url).catch((err) => {
      trafficKitCache.delete(url);
      throw err;
    });
    trafficKitCache.set(url, pending);
  }
  return pending;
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
  const inCockpit = (obj: THREE.Object3D): boolean => {
    let cur: THREE.Object3D | null = obj;
    while (cur && cur !== body) {
      const n = cur.name;
      if (n === 'Interior' || n === 'Steer_Wheel' || n === 'DriverEye') return true;
      cur = cur.parent;
    }
    return false;
  };
  body?.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    if (inCockpit(mesh)) return;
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
