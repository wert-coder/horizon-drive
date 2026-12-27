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
 * Materials are normalized once per GLB template by role (clearcoat paint,
 * tinted glass, metals, rubber, lamps, cockpit interior). State that changes
 * per car instance (Paint, Taillight, ReverseLight, Headlight, BoostGlow and
 * optional high-mount brake accents) is cloned per instance, so traffic cars
 * can have different paint, damage and lights while sharing everything else.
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

/** Functional role of a GLB material, resolved once at template prep. */
type MaterialRole =
  | 'paint'
  | 'glass'
  | 'brakeLight'
  | 'brakeAccent'
  | 'reverseLight'
  | 'headlight'
  | 'amber'
  | 'boostGlow'
  | 'chrome'
  | 'mirror'
  | 'rim'
  | 'rimDark'
  | 'brakeDisc'
  | 'caliper'
  | 'carbon'
  | 'trim'
  | 'darkTrim'
  | 'tire'
  | 'plate'
  | 'bedLiner'
  | 'interior'
  | 'interiorAccent'
  | 'interiorScreen'
  | 'interiorGlow'
  | 'seat'
  | 'carpet'
  | 'unknown';

/** Roles whose material state is mutated per car instance (cloned on spawn). */
const MUTABLE_ROLES: ReadonlySet<MaterialRole> = new Set<MaterialRole>([
  'paint',
  'brakeLight',
  'brakeAccent',
  'reverseLight',
  'headlight',
  'boostGlow',
]);

function isMutableRole(role: MaterialRole): boolean {
  return MUTABLE_ROLES.has(role);
}

/**
 * Name -> role table. Accepts the legacy GLB names (Trim, Tire, RimDark,
 * BrakeDisc, Taillight, ...) and the newer fleet vocabulary (DarkTrim,
 * Rubber, Brake, Carpet, ...), case and punctuation insensitive.
 */
const ROLE_BY_NAME: Record<string, MaterialRole> = {
  paint: 'paint', bodypaint: 'paint', carpaint: 'paint',
  glass: 'glass', tintedglass: 'glass', windowglass: 'glass', glasscanopy: 'glass', canopyglass: 'glass', windshield: 'glass', windshieldglass: 'glass', glazing: 'glass',
  headlight: 'headlight', headlights: 'headlight', headlamp: 'headlight', headlens: 'headlight', foglight: 'headlight', foglights: 'headlight', drl: 'headlight',
  taillight: 'brakeLight', taillights: 'brakeLight', taillamp: 'brakeLight', taillamps: 'brakeLight', brakelight: 'brakeLight', brakelights: 'brakeLight', brakelamp: 'brakeLight', stoplamp: 'brakeLight', rearlight: 'brakeLight',
  highmount: 'brakeAccent', highmountlight: 'brakeAccent', highmountbrake: 'brakeAccent', highmountstop: 'brakeAccent', thirdbrake: 'brakeAccent', thirdbrakelight: 'brakeAccent', centerbrake: 'brakeAccent', centerbrakelight: 'brakeAccent', centrestop: 'brakeAccent', centerstop: 'brakeAccent', brakebar: 'brakeAccent', stopbar: 'brakeAccent', lightbar: 'brakeAccent', chmsl: 'brakeAccent',
  reverselight: 'reverseLight', reverselights: 'reverseLight', reverselamp: 'reverseLight', backup: 'reverseLight', backuplight: 'reverseLight', reverselens: 'reverseLight',
  amber: 'amber', marker: 'amber', markers: 'amber', markerlight: 'amber', sidemarker: 'amber', turn: 'amber', turnsignal: 'amber', indicator: 'amber',
  boostglow: 'boostGlow', exhaustglow: 'boostGlow', afterburner: 'boostGlow', exhaustflame: 'boostGlow', flame: 'boostGlow',
  chrome: 'chrome', chrometrim: 'chrome', brightwork: 'chrome', brightchrome: 'chrome',
  mirror: 'mirror', mirrorglass: 'mirror', sidemirror: 'mirror',
  rim: 'rim', alloy: 'rim', alloywheel: 'rim', wheelrim: 'rim', wheelface: 'rim',
  rimdark: 'rimDark', darkrim: 'rimDark', darkalloy: 'rimDark', gunmetal: 'rimDark',
  brakedisc: 'brakeDisc', brake: 'brakeDisc', brakerotor: 'brakeDisc', rotor: 'brakeDisc', disc: 'brakeDisc',
  caliper: 'caliper', brakecaliper: 'caliper',
  carbon: 'carbon', carbonfiber: 'carbon', forgedcarbon: 'carbon',
  trim: 'trim', plastictrim: 'trim', blacktrim: 'trim', cladding: 'trim', grille: 'trim', lowertrim: 'trim',
  darktrim: 'darkTrim', glossblack: 'darkTrim', pianoblack: 'darkTrim', darkchrome: 'darkTrim', glossblacktrim: 'darkTrim',
  tire: 'tire', tires: 'tire', tyre: 'tire', tyres: 'tire', rubber: 'tire', tread: 'tire', tirewall: 'tire',
  plate: 'plate', licenseplate: 'plate', numberplate: 'plate', regplate: 'plate',
  bedliner: 'bedLiner', bedrug: 'bedLiner', truckbed: 'bedLiner',
  interior: 'interior', interiorcabin: 'interior', cabin: 'interior', dash: 'interior', dashboard: 'interior', doortrim: 'interior', doorcard: 'interior', headliner: 'interior', cockpit: 'interior',
  interioraccent: 'interiorAccent', accent: 'interiorAccent', accenttrim: 'interiorAccent', interiormetal: 'interiorAccent', interiortrim: 'interiorAccent',
  interiorscreen: 'interiorScreen', screen: 'interiorScreen', screens: 'interiorScreen', display: 'interiorScreen', infotainment: 'interiorScreen', cluster: 'interiorScreen', gauge: 'interiorScreen', gauges: 'interiorScreen', instrumentcluster: 'interiorScreen',
  interiorglow: 'interiorGlow', interiorlight: 'interiorGlow', ambient: 'interiorGlow', ambientlight: 'interiorGlow', glowstrip: 'interiorGlow', accentglow: 'interiorGlow',
  seat: 'seat', seats: 'seat', leather: 'seat', seatcover: 'seat', upholstery: 'seat',
  carpet: 'carpet', floormat: 'carpet', floormats: 'carpet', rug: 'carpet',
};

const NON_ALNUM = /[^a-z0-9]/g;

/** Map a GLB material name (legacy or fleet) to a tuning role. */
function materialRole(name: string): MaterialRole {
  if (!name) return 'unknown';
  const norm = name.toLowerCase().replace(NON_ALNUM, '');
  const exact: MaterialRole | undefined = ROLE_BY_NAME[norm];
  if (exact) return exact;
  // Tolerant fallbacks for prefixed/suffixed variant names.
  if (norm.includes('highmount') || norm.includes('thirdbrake') || norm.includes('centerbrake') || norm.includes('centrestop') || norm.includes('centerstop') || norm.includes('brakebar') || norm.includes('stopbar') || norm.includes('lightbar') || norm.includes('chmsl')) return 'brakeAccent';
  if (norm.includes('revers') || norm.includes('backup')) return 'reverseLight';
  if (norm.includes('taillight') || norm.includes('taillamp') || norm.includes('brakelight') || norm.includes('stoplamp') || norm.includes('rearlight') || norm.includes('tail')) return 'brakeLight';
  if (norm.includes('headlight') || norm.includes('headlamp') || norm.includes('headlens') || norm.includes('foglight')) return 'headlight';
  if (norm.includes('boost') || norm.includes('exhaust') || norm.includes('afterburn')) return 'boostGlow';
  if (norm.includes('amber') || norm.includes('sidemarker') || norm.includes('turnsignal') || norm.includes('indicator')) return 'amber';
  if (norm.includes('interiorscreen') || norm.includes('screen') || norm.includes('display') || norm.includes('infotain') || norm.includes('cluster') || norm.includes('gauge') || norm.includes('instrument')) return 'interiorScreen';
  if (norm.includes('interiorglow') || norm.includes('interiorlight') || norm.includes('ambient') || norm.includes('accentglow')) return 'interiorGlow';
  if (norm.includes('interioraccent') || norm.includes('accenttrim') || norm.includes('interiortrim') || norm.includes('interiormetal')) return 'interiorAccent';
  if (norm.includes('seat') || norm.includes('leather') || norm.includes('upholst')) return 'seat';
  if (norm.includes('carpet') || norm.includes('floormat')) return 'carpet';
  if (norm.includes('mirror')) return 'mirror';
  if (norm.includes('glass') || norm.includes('windshield') || norm.includes('window') || norm.includes('canopy') || norm.includes('glazing')) return 'glass';
  if (norm.includes('paint')) return 'paint';
  if (norm.includes('chrome') || norm.includes('brightwork')) return 'chrome';
  if (norm.includes('carbon')) return 'carbon';
  if (norm.includes('caliper')) return 'caliper';
  if (norm.includes('disc') || norm.includes('rotor')) return 'brakeDisc';
  if (norm.includes('rimdark') || norm.includes('darkrim') || norm.includes('darkalloy')) return 'rimDark';
  if (norm.includes('rim') || norm.includes('alloy')) return 'rim';
  if (norm.includes('tire') || norm.includes('tyre') || norm.includes('rubber') || norm.includes('tread')) return 'tire';
  if (norm.includes('plate')) return 'plate';
  if (norm.includes('bedliner') || norm.includes('bedrug')) return 'bedLiner';
  if (norm.includes('darktrim') || norm.includes('glossblack') || norm.includes('pianoblack')) return 'darkTrim';
  if (norm.includes('trim') || norm.includes('cladding') || norm.includes('grille')) return 'trim';
  if (norm.includes('interior') || norm.includes('cabin') || norm.includes('dash') || norm.includes('cockpit')) return 'interior';
  return 'unknown';
}

function roleOfMaterial(material: THREE.Material): MaterialRole {
  const stored = material.userData?.hdCarRole as MaterialRole | undefined;
  return stored ?? materialRole(material.name);
}

function pushUnique<T>(list: T[], item: T): void {
  if (!list.includes(item)) list.push(item);
}

/** Mark a material as shared across instances so dispose() never frees it. */
function markSharedMaterial(material: THREE.Material): void {
  material.userData.hdCarShared = true;
}

/**
 * Upgrade a Standard material to Physical so clearcoat/sheen are available.
 * One-time template prep, never called on clones or in per-frame code.
 */
function ensurePhysical(source: THREE.Material): THREE.MeshPhysicalMaterial {
  const existing = source as THREE.MeshPhysicalMaterial;
  if (existing.isMeshPhysicalMaterial) return existing;
  const src = source as THREE.MeshStandardMaterial;
  const out = new THREE.MeshPhysicalMaterial();
  out.name = source.name;
  out.side = source.side;
  out.transparent = source.transparent;
  out.forceSinglePass = source.forceSinglePass;
  out.opacity = source.opacity;
  out.depthWrite = source.depthWrite;
  out.depthTest = source.depthTest;
  out.toneMapped = source.toneMapped;
  out.fog = src.fog === true;
  out.alphaTest = source.alphaTest;
  out.vertexColors = src.vertexColors === true;
  out.flatShading = src.flatShading === true;
  out.envMapIntensity = Number.isFinite(src.envMapIntensity) ? src.envMapIntensity : 1;
  if (src.color) out.color.copy(src.color);
  out.roughness = Number.isFinite(src.roughness) ? src.roughness : 0.5;
  out.metalness = Number.isFinite(src.metalness) ? src.metalness : 0;
  if (src.emissive) out.emissive.copy(src.emissive);
  out.emissiveIntensity = Number.isFinite(src.emissiveIntensity) ? src.emissiveIntensity : 1;
  out.map = src.map ?? null;
  out.alphaMap = src.alphaMap ?? null;
  out.aoMap = src.aoMap ?? null;
  out.lightMap = src.lightMap ?? null;
  out.emissiveMap = src.emissiveMap ?? null;
  out.normalMap = src.normalMap ?? null;
  out.roughnessMap = src.roughnessMap ?? null;
  out.metalnessMap = src.metalnessMap ?? null;
  out.bumpMap = src.bumpMap ?? null;
  out.displacementMap = src.displacementMap ?? null;
  out.envMap = src.envMap ?? null;
  if (src.normalScale && out.normalScale) out.normalScale.copy(src.normalScale);
  out.userData = { ...source.userData };
  return out;
}

/**
 * One-time per-template material normalization. Every GLB material gets a
 * deliberate PBR look by role. Feature flags that feed three's program cache
 * (clearcoat > 0, sheen > 0, transparent, toneMapped, side, forceSinglePass)
 * are fixed here and never toggled by runtime setters, so vehicle swaps and
 * paint/damage/lamp changes reuse already-compiled programs. The live Time
 * Trial budget is <= 48 programs, so only flag combinations that share a
 * program with the rest of the fleet are enabled (paint sheen, toneMapped
 * false and the two-pass double-sided transparent glass variant are out).
 *
 * Returns the tuned material (a replacement when a Standard material had to
 * be upgraded to Physical for clearcoat/sheen).
 */
function tuneMaterial(source: THREE.Material): THREE.Material {
  const role = materialRole(source.name);
  let material = source;
  if (role === 'paint' || role === 'glass' || role === 'seat') {
    material = ensurePhysical(source);
  }
  if (!material.userData) material.userData = {};
  material.userData.hdCarRole = role;

  const std = material as THREE.MeshStandardMaterial;
  if (!std.isMeshStandardMaterial) return material;
  const phys = (std as THREE.MeshPhysicalMaterial).isMeshPhysicalMaterial
    ? (std as THREE.MeshPhysicalMaterial)
    : null;
  if (phys) {
    // Keep the physical shader predictable: blend/exporter paths such as
    // transmission, iridescence, anisotropy or dispersion never light up.
    phys.transmission = 0;
    phys.thickness = 0;
    phys.iridescence = 0;
    phys.anisotropy = 0;
    phys.dispersion = 0;
  }
  if (!Number.isFinite(std.envMapIntensity)) std.envMapIntensity = 1.15;
  std.envMapIntensity = Math.max(0.25, std.envMapIntensity);
  if (!Number.isFinite(std.roughness)) std.roughness = 0.5;
  if (!Number.isFinite(std.metalness)) std.metalness = 0;

  switch (role) {
    case 'paint':
      // Base defaults; setPaint() drives colour-dependent metallic/roughness/
      // envMapIntensity/specular while keeping clearcoat > 0. Sheen stays 0:
      // a paint-only sheen define would add two extra programs (game +
      // showroom) and push live Time Trial past the 48-program budget;
      // clearcoat + tinted specular already carry the highlight shape.
      std.color.setRGB(0.42, 0.006, 0.01);
      std.roughness = 0.3;
      std.metalness = 0.7;
      std.envMapIntensity = 1.4;
      std.emissive.setRGB(0, 0, 0);
      std.emissiveIntensity = 1;
      std.transparent = false;
      std.opacity = 1;
      std.depthWrite = true;
      if (phys) {
        phys.clearcoat = 1;
        phys.clearcoatRoughness = 0.035;
        phys.sheen = 0;
      }
      break;
    case 'glass':
      // Tinted, semi-transparent clearcoated canopy: blend (no transmission
      // pass, no depth writes); double-sided so the far side reads as tint.
      std.color.setRGB(0.018, 0.03, 0.042);
      std.roughness = 0.055;
      std.metalness = 0;
      std.envMapIntensity = 1.65;
      std.emissive.setRGB(0, 0, 0);
      std.emissiveIntensity = 1;
      std.transparent = true;
      std.opacity = 0.66;
      std.depthWrite = false;
      std.depthTest = true;
      std.side = THREE.DoubleSide;
      // three renders double-sided transparent materials in two passes
      // (BackSide then FrontSide), compiling a separate program per side and
      // lighting pass. A single double-sided pass keeps the same look with
      // one program instead of two (live TT program budget <= 48).
      std.forceSinglePass = true;
      std.alphaTest = 0;
      if (phys) {
        phys.clearcoat = 1;
        phys.clearcoatRoughness = 0.022;
        phys.sheen = 0;
      }
      break;
    case 'brakeLight':
      std.color.setRGB(0.16, 0.004, 0.007);
      std.roughness = 0.16;
      std.metalness = 0.25;
      std.envMapIntensity = 1.5;
      std.emissive.setRGB(1, 0.04, 0.02);
      std.emissiveIntensity = 0.72;
      break;
    case 'brakeAccent':
      std.color.setRGB(0.14, 0.004, 0.006);
      std.roughness = 0.2;
      std.metalness = 0.2;
      std.envMapIntensity = 1.45;
      std.emissive.setRGB(1, 0.032, 0.016);
      std.emissiveIntensity = 0.72;
      break;
    case 'reverseLight':
      std.color.setRGB(0.5, 0.54, 0.6);
      std.roughness = 0.14;
      std.metalness = 0.3;
      std.envMapIntensity = 1.5;
      std.emissive.setRGB(0.82, 0.9, 1);
      std.emissiveIntensity = 0;
      break;
    case 'headlight':
      std.color.setRGB(0.56, 0.62, 0.7);
      std.roughness = 0.065;
      std.metalness = 0.35;
      std.envMapIntensity = 1.65;
      std.emissive.setRGB(0.86, 0.93, 1);
      std.emissiveIntensity = 0.85;
      break;
    case 'amber':
      std.color.setRGB(0.48, 0.15, 0.01);
      std.roughness = 0.14;
      std.metalness = 0.15;
      std.envMapIntensity = 1.45;
      std.emissive.setRGB(1, 0.3, 0.025);
      std.emissiveIntensity = 0.8;
      break;
    case 'boostGlow':
      std.color.setRGB(0.1, 0.012, 0);
      std.roughness = 0.32;
      std.metalness = 0.3;
      std.envMapIntensity = 1.1;
      std.emissive.setRGB(1, 0.26, 0.035);
      std.emissiveIntensity = 0;
      break;
    case 'chrome':
      std.color.setRGB(0.82, 0.85, 0.9);
      std.roughness = 0.055;
      std.metalness = 1;
      std.envMapIntensity = 1.85;
      break;
    case 'mirror':
      std.color.setRGB(0.78, 0.82, 0.88);
      std.roughness = 0.03;
      std.metalness = 1;
      std.envMapIntensity = 1.95;
      break;
    case 'rim':
      std.color.setRGB(0.7, 0.72, 0.76);
      std.roughness = 0.19;
      std.metalness = 1;
      std.envMapIntensity = 1.55;
      break;
    case 'rimDark':
      std.color.setRGB(0.06, 0.065, 0.075);
      std.roughness = 0.3;
      std.metalness = 0.9;
      std.envMapIntensity = 1.45;
      break;
    case 'brakeDisc':
      std.color.setRGB(0.36, 0.37, 0.4);
      std.roughness = 0.4;
      std.metalness = 0.95;
      std.envMapIntensity = 1.35;
      break;
    case 'caliper':
      std.color.setRGB(0.52, 0.012, 0.018);
      std.roughness = 0.24;
      std.metalness = 0.45;
      std.envMapIntensity = 1.35;
      if (phys) {
        phys.clearcoat = 0.85;
        phys.clearcoatRoughness = 0.06;
        phys.sheen = 0;
      }
      break;
    case 'carbon':
      std.color.setRGB(0.018, 0.02, 0.025);
      std.roughness = 0.3;
      std.metalness = 0.5;
      std.envMapIntensity = 1.55;
      if (phys) {
        phys.clearcoat = 0.9;
        phys.clearcoatRoughness = 0.045;
        phys.sheen = 0;
      }
      break;
    case 'trim':
      std.color.setRGB(0.026, 0.028, 0.033);
      std.roughness = 0.5;
      std.metalness = 0.25;
      std.envMapIntensity = 1.15;
      break;
    case 'darkTrim':
      std.color.setRGB(0.016, 0.018, 0.022);
      std.roughness = 0.3;
      std.metalness = 0.45;
      std.envMapIntensity = 1.35;
      break;
    case 'tire':
      std.color.setRGB(0.018, 0.018, 0.021);
      std.roughness = 0.88;
      std.metalness = 0;
      std.envMapIntensity = 0.5;
      break;
    case 'plate':
      std.color.setRGB(0.8, 0.82, 0.85);
      std.roughness = 0.34;
      std.metalness = 0.65;
      std.envMapIntensity = 1.3;
      break;
    case 'bedLiner':
      std.color.setRGB(0.02, 0.021, 0.024);
      std.roughness = 0.95;
      std.metalness = 0;
      std.envMapIntensity = 0.35;
      break;
    case 'interior':
      std.color.setRGB(0.052, 0.055, 0.064);
      std.roughness = 0.74;
      std.metalness = 0;
      std.envMapIntensity = 0.65;
      break;
    case 'interiorAccent':
      std.color.setRGB(0.26, 0.27, 0.31);
      std.roughness = 0.3;
      std.metalness = 0.85;
      std.envMapIntensity = 1.45;
      break;
    case 'interiorScreen':
      // Emissive values stay below the bloom threshold so the UI reads as a
      // calm glowing display under ACES instead of a white blob.
      std.color.setRGB(0.006, 0.008, 0.012);
      std.roughness = 0.14;
      std.metalness = 0.15;
      std.envMapIntensity = 0.9;
      std.emissive.setRGB(0.1, 0.5, 0.85);
      std.emissiveIntensity = 1.35;
      // Tone-mapped like every other car material: toneMapped=false would
      // add a separate showroom/direct-render program per tone-mapping mode.
      break;
    case 'interiorGlow':
      std.color.setRGB(0.2, 0.055, 0.014);
      std.roughness = 0.4;
      std.metalness = 0.1;
      std.envMapIntensity = 0.7;
      std.emissive.setRGB(1, 0.34, 0.06);
      std.emissiveIntensity = 1.15;
      break;
    case 'seat':
      // Leather: soft satin sheen via a high-roughness clearcoat layer. This
      // keeps the same clearcoat program as Caliper/Paint baseline (no new
      // shader variant, unlike physical sheen).
      std.color.setRGB(0.088, 0.042, 0.031);
      std.roughness = 0.52;
      std.metalness = 0;
      std.envMapIntensity = 0.8;
      std.emissive.setRGB(0, 0, 0);
      if (phys) {
        phys.clearcoat = 0.32;
        phys.clearcoatRoughness = 0.42;
        phys.sheen = 0;
      }
      break;
    case 'carpet':
      std.color.setRGB(0.016, 0.017, 0.02);
      std.roughness = 0.96;
      std.metalness = 0;
      std.envMapIntensity = 0.25;
      break;
    default:
      // Unknown material: keep authored colour/roughness, ensure usable PBR defaults.
      if (std.envMapIntensity < 1) std.envMapIntensity = 1.15;
      break;
  }
  return material;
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
  const tunedBySource = new Map<THREE.Material, THREE.Material>();

  const resolveTuned = (src: THREE.Material): THREE.Material => {
    const cached = tunedBySource.get(src);
    if (cached) return cached;
    const tuned = tuneMaterial(src);
    tunedBySource.set(src, tuned);
    if (isMutableRole(roleOfMaterial(tuned))) {
      mutableMaterials.add(tuned);
    } else {
      markSharedMaterial(tuned);
    }
    return tuned;
  };

  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    const source = mesh.material;
    if (Array.isArray(source)) {
      let changed = false;
      const next = source.map((src) => {
        const tuned = resolveTuned(src);
        if (tuned !== src) changed = true;
        return tuned;
      });
      if (changed) mesh.material = next;
    } else if (source) {
      const tuned = resolveTuned(source);
      if (tuned !== source) mesh.material = tuned;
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
  const brakeAccentMaterials: THREE.MeshStandardMaterial[] = [];
  const reverseMaterials: THREE.MeshStandardMaterial[] = [];
  const headlightMaterials: THREE.MeshStandardMaterial[] = [];
  const boostMaterials: THREE.MeshStandardMaterial[] = [];
  const glassMeshes: THREE.Mesh[] = [];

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

  /** True when `node` lives inside a cockpit-only subtree. */
  const inCockpit = (node: THREE.Object3D): boolean => {
    let cur: THREE.Object3D | null = node;
    while (cur && cur !== body) {
      if (cur === interior || cur === steerWheel || cur === driverEye) return true;
      cur = cur.parent;
    }
    return false;
  };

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
      mesh.material = mesh.material.map((m) => instanceMaterial(m) as typeof m);
    } else {
      mesh.material = instanceMaterial(mesh.material) as typeof mesh.material;
    }
    const mats = asMaterial(mesh.material);
    let hasGlass = false;
    for (let i = 0; i < mats.length; i++) {
      const material = mats[i];
      switch (roleOfMaterial(material)) {
        case 'paint':
          pushUnique(paintMaterials, material as THREE.MeshPhysicalMaterial);
          break;
        case 'brakeLight':
          pushUnique(brakeMaterials, material as THREE.MeshStandardMaterial);
          break;
        case 'brakeAccent':
          pushUnique(brakeAccentMaterials, material as THREE.MeshStandardMaterial);
          break;
        case 'reverseLight':
          pushUnique(reverseMaterials, material as THREE.MeshStandardMaterial);
          break;
        case 'headlight':
          pushUnique(headlightMaterials, material as THREE.MeshStandardMaterial);
          break;
        case 'boostGlow':
          pushUnique(boostMaterials, material as THREE.MeshStandardMaterial);
          break;
        case 'glass':
          hasGlass = true;
          break;
      }
    }
    // Only exterior glass joins the driver-view toggle; cockpit glass (if a
    // GLB ever ships some) stays with the interior subtree.
    if (hasGlass && !inCockpit(mesh)) glassMeshes.push(mesh);
  });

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
  let damageLevel = 0;

  /* Per-paint inputs (computed in applyPaintColor, applied in applyPaint). */
  let paintR = 0.42;
  let paintG = 0.006;
  let paintB = 0.01;
  let paintMetal = 0.7;
  let paintRough = 0.3;
  let paintEnv = 1.4;
  let paintCcr = 0.036;
  let paintSpec = 1;
  let paintSpecR = 1;
  let paintSpecG = 1;
  let paintSpecB = 1;

  /** Push the current paint colour + crash wear to every per-instance clone. */
  const applyPaint = (): void => {
    const l = damageLevel;
    const shade = 1 - 0.34 * l;
    const scuff = 0.24 * l;
    const luma = 0.2126 * paintR + 0.7152 * paintG + 0.0722 * paintB;
    const cr = (paintR + (luma - paintR) * scuff) * shade;
    const cg = (paintG + (luma - paintG) * scuff) * shade;
    const cb = (paintB + (luma - paintB) * scuff) * shade;
    const metal = paintMetal * (1 - 0.3 * l);
    const rough = paintRough + 0.42 * l;
    const env = paintEnv * (1 - 0.36 * l);
    // clearcoat stays strictly > 0 so the compiled shader program never
    // changes (clearcoat > 0 is a define in three); sheen is never raised
    // from 0 for the same reason.
    const cc = 1 - 0.56 * l;
    const ccr = paintCcr + 0.22 * l;
    for (let i = 0; i < paintMaterials.length; i++) {
      const m = paintMaterials[i];
      m.color.setRGB(cr, cg, cb);
      m.metalness = metal;
      m.roughness = rough;
      m.envMapIntensity = env;
      m.clearcoat = cc;
      m.clearcoatRoughness = ccr;
      m.specularIntensity = Math.max(0.5, paintSpec * (1 - 0.15 * l));
      m.specularColor.setRGB(paintSpecR, paintSpecG, paintSpecB);
    }
  };

  /**
   * Colour-aware paint response: deep/obsidian/midnight paints get more
   * metallic and reflective, pearl white goes softer with a gentler specular
   * lobe, silver stays metallic, and vivid brights are deepened/saturated
   * slightly so ACES keeps their hue instead of washing them out.
   */
  const applyPaintColor = (r: number, g: number, b: number): void => {
    const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const mx = Math.max(r, g, b);
    const mn = Math.min(r, g, b);
    const sat = mx > 1e-5 ? (mx - mn) / mx : 0;
    const darkness = clampNum(1 - luma / 0.11, 0, 1);
    const pearl = clampNum((luma - 0.42) / 0.28, 0, 1) * clampNum(1 - sat / 0.3, 0, 1);
    const silver =
      clampNum((luma - 0.12) / 0.12, 0, 1) *
      clampNum((0.62 - luma) / 0.2, 0, 1) *
      clampNum(1 - sat / 0.4, 0, 1);
    const vivid =
      clampNum((sat - 0.4) / 0.45, 0, 1) * clampNum((luma - 0.06) / 0.2, 0, 1);
    const gain = 1 - 0.1 * vivid;
    const expand = 1 + 0.14 * vivid;
    // A touch of metallic-flake base lift on very dark paints: without it a
    // high-metalness obsidian/midnight paint would have almost no F0 to
    // reflect the environment and would read as a black void.
    const lift = 0.022 * darkness;
    paintR = clampNum((luma + (r - luma) * expand) * gain + lift, 0, 1);
    paintG = clampNum((luma + (g - luma) * expand) * gain + lift, 0, 1);
    paintB = clampNum((luma + (b - luma) * expand) * gain + lift, 0, 1);
    paintMetal = clampNum(
      0.62 + 0.3 * darkness + 0.2 * silver - 0.24 * pearl + 0.05 * vivid,
      0.3,
      0.94,
    );
    paintRough = clampNum(
      0.295 + 0.055 * pearl - 0.055 * darkness - 0.03 * silver - 0.015 * vivid,
      0.2,
      0.42,
    );
    paintEnv = clampNum(
      1.34 + 0.36 * darkness + 0.12 * silver - 0.14 * pearl + 0.06 * vivid,
      1.0,
      1.85,
    );
    paintCcr = clampNum(
      0.036 + 0.024 * pearl - 0.01 * darkness - 0.006 * silver,
      0.02,
      0.08,
    );
    // Pearl whites soften the dielectric specular lobe (clearcoat stays
    // glossy); vivid/dark paints tint specular slightly toward their hue.
    const inv = 1 / Math.max(mx, 1e-4);
    paintSpec = clampNum(1 - 0.32 * pearl + 0.04 * darkness, 0.62, 1.0);
    paintSpecR = clampNum(1 - 0.09 * darkness - 0.18 * vivid * (1 - r * inv), 0.72, 1);
    paintSpecG = clampNum(1 - 0.045 * darkness - 0.18 * vivid * (1 - g * inv), 0.72, 1);
    paintSpecB = clampNum(1 - 0.18 * vivid * (1 - b * inv), 0.72, 1);
    applyPaint();
  };

  const syncInterior = (): void => {
    if (interior) interior.visible = interiorShown || driverView;
    if (steerWheel && !interior) steerWheel.visible = driverView;
    for (let i = 0; i < glassMeshes.length; i++) glassMeshes[i].visible = !driverView;
    for (let i = 0; i < exteriorMeshes.length; i++) {
      exteriorMeshes[i].visible = !driverView;
    }
  };

  // Tune the initial template paint (same path as setPaint) so the instance
  // is coherent even before the first explicit setPaint call.
  applyPaintColor(basePaint.r, basePaint.g, basePaint.b);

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
      basePaint.set(Number.isFinite(color) ? color : 0xc4121f);
      applyPaintColor(basePaint.r, basePaint.g, basePaint.b);
    },
    setBrakes(level: number): void {
      const l = clampNum(finiteNum(level), 0, 1);
      // Idle tail glow → full brake glow, with the optional high-mount /
      // light-bar accent slightly hotter only while braking.
      const tail = 0.72 + 2.55 * l + 0.35 * l * l;
      const accent = tail + 0.15 * l + 0.55 * l * l;
      for (let i = 0; i < brakeMaterials.length; i++) brakeMaterials[i].emissiveIntensity = tail;
      for (let i = 0; i < brakeAccentMaterials.length; i++) {
        brakeAccentMaterials[i].emissiveIntensity = accent;
      }
    },
    setReverse(on: boolean): void {
      const e = on ? 2.15 : 0;
      for (let i = 0; i < reverseMaterials.length; i++) reverseMaterials[i].emissiveIntensity = e;
    },
    setHeadlights(level: number): void {
      const l = clampNum(finiteNum(level), 0, 1);
      // Daylight running glow at 0, a restrained LED boost at night.
      const e = 0.85 + 2.25 * l;
      for (let i = 0; i < headlightMaterials.length; i++) headlightMaterials[i].emissiveIntensity = e;
    },
    setBoost(on: boolean): void {
      const e = on ? 3.6 : 0;
      for (let i = 0; i < boostMaterials.length; i++) boostMaterials[i].emissiveIntensity = e;
    },
    setDamage(level: number): void {
      damageLevel = clampNum(finiteNum(level), 0, 1);
      applyPaint();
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
