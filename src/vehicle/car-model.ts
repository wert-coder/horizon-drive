import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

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
