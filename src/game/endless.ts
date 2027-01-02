import * as THREE from 'three';
import type { Collider, ColliderWorld, SurfaceType, WorldSampler } from '../core/types';
import type { RoadProfile } from '../shared/road-profile';
import { laneCenterOf, profileFor } from '../shared/road-profile';
import {
  applyLaneImpulse,
  clampLateralToSide,
  initLaneState,
  LANE_CONSTANTS,
  laneCenterOffset,
  pickRecycleSlot,
  resetLaneAt,
  stepLane,
  travelPathYaw,
} from '../shared/lanes';
import type { LanePhase, LaneState, LaneStepParams } from '../shared/lanes';
import {
  RAIL_CONTACT_SKIN,
  colliderVerticalSpan,
  satObbContactNumbers,
  satObbOverlapNumbers,
  verticalSpansOverlap,
} from '../shared/collision';
import {
  colliderBounds,
  colliderPointDistance,
  segmentColliderDistance,
} from '../shared/collision';
import {
  ENDLESS_DECK_PERIOD_M,
  endlessDeck,
  endlessDeckHash,
  endlessFeatureGrade,
  endlessFeatureLift,
} from '../shared/road-character';
import type { Bounds2D, ObbContactResult } from '../shared/collision';
import { computeCruiseOffset, createLaneStepParams, LaneBlockerList } from '../vehicle/lane-ai';
import { CAR_PAINTS, loadTrafficKit } from '../vehicle/car-model';
import type { TrafficKit } from '../vehicle/car-model';
import type { TrafficCarState } from '../vehicle/traffic';
import type { Roads } from '../world/roads';
import type { Terrain } from '../world/terrain';

/**
 * Endless Highway — a procedurally generated six-lane road with no finish.
 *
 * The centreline is integrated from a deterministic curvature field, so the
 * road sweeps through fresh bends and rolling hills forever. Only a window
 * around the driver is meshed:
 *
 *  - road-space strip chunks (240 m long, 640 m wide) carrying the exact same
 *    asphalt / gravel / guardrail material language as the static highway;
 *  - a world-space outer terrain ring (5x5 tiles of 800 m) around the
 *    highway that blends into the horizon;
 *  - a low-resolution distant skirt (out to 6.2 km) that fills the skyline;
 *  - a live two-way traffic fleet that recycles just outside view range.
 *
 * `heightAt` is the exact drive surface used by the car: asphalt on the
 * pavement, gravel on the shoulder, then the graded verge blending into the
 * analytic hills. The road ribbon, terrain strip and collider posts are built
 * from the same centreline samples, so wheels never float or sink.
 */

import {
  BRIDGE_HALF_SPAN,
  ENDLESS_LANES as LANES,
  ENDLESS_PROFILE,
  ENDLESS_ROAD_HALF as ROAD_HALF,
  ENDLESS_ROAD_LIFT as ROAD_LIFT,
  ENDLESS_ROAD_WIDTH as ROAD_WIDTH,
  ENDLESS_START_LATERAL,
  ENDLESS_STEP as STEP,
  bridgeDip,
  bridgeLift,
  canonicalSample,
  clamp,
  finite,
  hash3,
  landHeight,
  lerp,
  roadCurvature,
  smoothstep,
  valueNoise,
  wrapAngle,
  type EndlessAnchor,
  type EndlessCenterSample as CenterSample,
  type EndlessPoseSample as SampleOut,
  type EndlessProgress,
} from '../shared/endless-path';

import {
  ENDLESS_DRESSING,
  ENDLESS_FULL_TRACK,
  ENVIRONMENT_IDS,
  TRAFFIC_BODY_TYPES,
  TRAFFIC_PAINT_SLOTS,
  blendPalettesInto,
  createEnvironmentPalette,
  createEnvironmentWeights,
  createTrafficVariant,
  envDressingCap,
  envDressingExpected,
  envId,
  envIndex,
  envScatterCap,
  fillTrafficVariant,
  findEndlessFullSegmentIndex,
  sampleEndlessFullWeights,
  type EnvironmentId,
  type EnvironmentPalette,
  type EnvironmentQuality,
  type EnvironmentWeights,
  type TrafficVariant,
} from '../shared/environments';

export { ENDLESS_START_LATERAL } from '../shared/endless-path';
export type { EndlessAnchor, EndlessProgress } from '../shared/endless-path';

// ------------------------------------------------------------------ constants

const SHOULDER_LIFT = 0.045;
const SHOULDER_OUTER = ROAD_HALF + 1.9;
/** Vertical drop of the outer shoulder skirt sealing the pavement edge. */
const SHOULDER_SKIRT_DEPTH = 0.4;
/** Flat graded verge beyond the pavement before blending into natural land. */
const FLAT_VERGE = 20;
const FLAT_DIST = SHOULDER_OUTER + FLAT_VERGE;
const BLEND = 34;
/**
 * Lateral distance at which a feature's earth-fill embankment reaches the
 * natural verge (shoulder outer edge + 26 m). The cubic falloff keeps the
 * fill slope below ~12° at the tallest 3.4 m deck feature (plan §4.2 asks
 * for ≤ ~32°), so the merged chunk terrain itself is the embankment skirt.
 */
const FEATURE_FILL_OUTER = SHOULDER_OUTER + 26;
const STRIP_HALF = 330;

const CHUNK_LEN = 240;
const CHUNK_SEGMENTS = 24;
const CHUNK_POOL = 10;
const STRIP_BEHIND = 240;
const STRIP_AHEAD = 1440;
/** Per-frame streaming budget shared by chunk phases, tiles and skirt sectors. */
const STREAM_BUDGET_MS = 2.5;
/**
 * Chunk prefetch hysteresis: the chunks one step outside the visible window
 * are kept warm in the spare pool slots once the player is within this many
 * metres of the boundary that will bring them into view.
 */
const CHUNK_PREFETCH_HYSTERESIS = CHUNK_LEN * 1.5;

const TILE_SIZE = 800;
const TILE_SEGMENTS = 40;
const TILE_RADIUS = 2;
const TILE_POOL = (TILE_RADIUS * 2 + 1) * (TILE_RADIUS * 2 + 1);

const SKIRT_INNER = 900;
const SKIRT_OUTER = 6200;
const SKIRT_SEGMENTS = 128;
const SKIRT_RINGS = 10;
/** Quantized cell (m) the double-buffered horizon skirt ring re-centres on. */
const SKIRT_CELL = 320;
/** Angular sectors each skirt ring is split into for incremental rebuilds. */
const SKIRT_SECTORS = 16;
const SKIRT_SECTOR_SEGS = SKIRT_SEGMENTS / SKIRT_SECTORS;
/** Cap incremental skirt work so a cell crossing spreads over frames. */
const SKIRT_SECTORS_PER_FRAME = 4;
/** Spare tile slots double-buffering per-tile rebuilds beside the wanted ring. */
const TILE_SPARES = 2;

/** Arc window that can contain the nearest road point for the car / camera. */
const ROAD_QUERY_METERS = 170;

const TRAFFIC_CARS = 40;
const TRAFFIC_BEHIND = 720;
const TRAFFIC_AHEAD = 980;
const TRAFFIC_SPAN = TRAFFIC_BEHIND + TRAFFIC_AHEAD;
const TRAFFIC_VISIBLE = 760;
const TRAFFIC_LOD = 150;
const TRAFFIC_FAR_LOD = 220;
const TRAFFIC_ACCEL = 2.8;
const TRAFFIC_BRAKE = 7.5;
/** Kinematic planning decel (below braking) so AI stops short of the player. */
const TRAFFIC_PLAN_DECEL = 6;
const TRAFFIC_FOLLOW = 90;
const TRAFFIC_GAP = 8;
const TRAFFIC_PLAYER_GAP = 7;
const TRAFFIC_PLAYER_LOOK = 150;
/** Same-lane (re)spawn exclusion window around the player, in meters. */
const TRAFFIC_CLEAR_BEHIND = 95;
const TRAFFIC_CLEAR_AHEAD = 60;
const TRAFFIC_BUMP_RADIUS = 3.8;
const TRAFFIC_BUMP_TIME = 1.1;
/** Seconds a car is planted after a real collision before it drives off. */
const TRAFFIC_STUN_TIME = 1.15;
/** NPC-NPC collision envelope along the centreline / across lanes. */
const NPC_HALF_LENGTH = 2.12;
const NPC_HALF_WIDTH = 0.98;
const NPC_CONTACT_MARGIN = 0.06;
const NPC_COLLIDER_RADIUS = Math.hypot(NPC_HALF_LENGTH, NPC_HALF_WIDTH);
const NPC_RESOLVE_ITERATIONS = 4;
/* Player footprint approximation used to detect contact from the NPC side. */
const PLAYER_CIRCLE_RADIUS = 1.0;
const PLAYER_CIRCLE_OFFSET = 1.12;

/* Guardrail colliders: thin capsules along the visible rail at ±12.06 with
 * radius 0.05 and vertical span [rail base + 0.40, rail base + 0.90]. */
const RAIL_LATERAL = SHOULDER_OUTER + 0.16;
const RAIL_TUBE = 0.05;
/** Widest player body half-width (trail) used for physical lateral clamps. */
const RAIL_MAX_BODY_HALF = 1.08;
const RAIL_STOP_LATERAL =
  RAIL_LATERAL - RAIL_TUBE - RAIL_MAX_BODY_HALF - RAIL_CONTACT_SKIN;

const COLLIDER_SPACING = 2.4;
const COLLIDER_RADIUS = 1.4;
const RAIL_POST_SPACING = 12;

/* Chunk prop colliders. */
const TREE_TRUNK_BASE_RADIUS = 0.28;
const TREE_SCENERY_TOP = 6.75;
const LAMP_COLLIDER_RADIUS = 0.3;
const LAMP_COLLIDER_HEIGHT = 9.2;
const SIGN_POST_RADIUS = 0.11;
const SIGN_POST_HEIGHT = 3.5;

function pushBoxCollider(
  list: Collider[],
  x: number,
  y: number,
  z: number,
  halfLength: number,
  halfWidth: number,
  yaw: number,
  height: number,
  kind: Collider['kind'],
  tag?: Collider['tag'],
  id?: string,
): Collider {
  const c: Collider = {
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
  };
  if (tag !== undefined) c.tag = tag;
  if (id !== undefined) c.id = id;
  list.push(c);
  return c;
}

function pushCapsuleCollider(
  list: Collider[],
  ax: number,
  az: number,
  bx: number,
  bz: number,
  radius: number,
  yMin: number,
  yMax: number,
  kind: Collider['kind'],
  tag?: Collider['tag'],
  id?: string,
): Collider {
  const c: Collider = {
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
  };
  if (tag !== undefined) c.tag = tag;
  if (id !== undefined) c.id = id;
  list.push(c);
  return c;
}

function pushCircleCollider(
  list: Collider[],
  x: number,
  y: number,
  z: number,
  radius: number,
  height: number,
  kind: Collider['kind'],
  tag?: Collider['tag'],
  id?: string,
): Collider {
  const c: Collider = { x, y, z, radius, height, kind };
  if (tag !== undefined) c.tag = tag;
  if (id !== undefined) c.id = id;
  list.push(c);
  return c;
}

/* Elevated bridge sections: smooth ramps up to a concrete viaduct deck.
 * Every value is a pure function of arc length so streaming / saving / QA
 * jumps rebuild identical bridges anywhere. */
const BRIDGE_DEPTH = 1.75;
const PIER_SPACING = 34;
const PIER_CAPACITY = 36;

/* Roadside dressing: lamp masts + highway signs (instanced, deterministic). */
const LAMP_SPACING = 64;
const LAMP_CAPACITY = 12;
const SIGN_SPACING = 280;
const SIGN_CAPACITY = 3;
/**
 * Painted approach-chevron decals merged into each chunk (RC-03). A chunk
 * can contain two approach bands (80 m + 30 m before a jump feature); each
 * band is 6 lanes × 2 sides × 2 arms × 6 vertices = 144 vertices, so 512
 * vertices leaves headroom for both bands plus a boundary overlap.
 */
const DECAL_CAP_VERTS = 512;
/** Roadside jump-warning sign instances per chunk (both shoulders). */
const JUMP_SIGN_CAPACITY = 4;
/** Warning sign arc offset before a jump ramp (m). */
const JUMP_SIGN_OFFSET_M = 45;
const CHEVRON_BANDS = [80, 30] as const;
const CHEVRON_HALF_WIDTH = 0.17;
const CHEVRON_APEX_U = 0.75;
const CHEVRON_TAIL_U = -0.7;
const CHEVRON_TAIL_V = 0.62;

/* Shared lane-discipline controller drives overtaking; clearance gaps and
 * the alongside blind spot live in `src/shared/lanes.ts`. */
/** Extra recycle shifts (m) tried in the recycle direction when the nominal
 * slot is occupied; keeps the re-entered car inside the sampled window. */
const RECYCLE_EXTRA = [0, 16, 32, 48, 64, 80];
const RECYCLE_MARGIN = 8;

const MAX_SAVE_S = 10_000_000;
const WORLD_SIZE = 40_000_000;

/** Enough centreline cached behind/ahead for strips, tiles and traffic. */
const SAMPLE_BEHIND = Math.max(STRIP_BEHIND + 240, TRAFFIC_BEHIND + 180);
const SAMPLE_AHEAD = Math.max(STRIP_AHEAD + 360, TRAFFIC_AHEAD + 180);

/** Outer tile carve: every tile in the ring conforms under the road strip. */
const CARVE_REACH = 2600;
/** Tile-centre distance within which any corner can still reach the strip. */
const TILE_CARVE_RANGE = TILE_SIZE * 0.71 + STRIP_HALF + 140;
const TILE_HINT_SPAN = Math.ceil((TILE_SIZE * 0.71 + STRIP_HALF + 80) / STEP);

// ------------------------------------------------------------------- palette

const GRASS_DARK = new THREE.Color(0x33512a);
const GRASS_LIGHT = new THREE.Color(0x7f9450);
const GRASS_DRY = new THREE.Color(0xa39a5e);
const DIRT = new THREE.Color(0x8a7350);
const DIRT_LIGHT = new THREE.Color(0xa89068);
const ROCK_DARK = new THREE.Color(0x5d5a54);
const ROCK_LIGHT = new THREE.Color(0x9a958a);
const SNOW = new THREE.Color(0xe8eef4);

/* SO-02: per-environment tree/bush scatter density factors (1 = baseline cap).
 * Weighted by the active environment mix at each chunk centre; low-quality
 * caps come from `envScatterCap(kind, quality)`. */
const TREE_SCATTER_FACTOR: Record<EnvironmentId, number> = {
  temperate: 1.0,
  suburbs: 0.62,
  city: 0.25,
  forest: 1.0,
  mountains: 0.72,
  coast: 0.55,
  desert: 0.16,
  farmland: 0.46,
};
const BUSH_SCATTER_FACTOR: Record<EnvironmentId, number> = {
  temperate: 1.0,
  suburbs: 0.8,
  city: 0.25,
  forest: 1.0,
  mountains: 0.72,
  coast: 0.65,
  desert: 0.2,
  farmland: 0.6,
};

/** Themed building families per environment (props budget share + look). */
interface EnvHouseStyle {
  share: number;
  minLat: number;
  maxLat: number;
  width: readonly [number, number];
  depth: readonly [number, number];
  height: readonly [number, number];
  colors: readonly number[];
}

const ENV_HOUSE_STYLE: Partial<Record<EnvironmentId, EnvHouseStyle>> = {
  suburbs: {
    share: 1,
    minLat: 26,
    maxLat: 118,
    width: [6, 10],
    depth: [5, 8],
    height: [4, 7],
    colors: [0xe8e0d0, 0xd8c8b8, 0xcfd8dc, 0xd9a06c],
  },
  forest: {
    share: 0.35,
    minLat: 30,
    maxLat: 120,
    width: [6, 8],
    depth: [5, 7],
    height: [3.5, 5.5],
    colors: [0x7a5a3c, 0x8a6a4a, 0x6a5040],
  },
  mountains: {
    share: 0.8,
    minLat: 30,
    maxLat: 130,
    width: [6, 9],
    depth: [5, 8],
    height: [4, 6.5],
    colors: [0x7a5a3c, 0x8a6a4a, 0x9a8468, 0x6a5a4a],
  },
  coast: {
    share: 1,
    minLat: 24,
    maxLat: 110,
    width: [5, 7.5],
    depth: [4, 6.5],
    height: [3, 4.8],
    colors: [0x6ac8d8, 0xf0d8a8, 0xe88a7a, 0x88d0b8],
  },
  desert: {
    share: 1,
    minLat: 26,
    maxLat: 128,
    width: [6, 9],
    depth: [6, 9],
    height: [3.6, 5.8],
    colors: [0xd8b888, 0xc8a078, 0xe0c898, 0xc09068],
  },
  farmland: {
    share: 0.85,
    minLat: 28,
    maxLat: 130,
    width: [9, 16],
    depth: [7, 12],
    height: [5.5, 9],
    colors: [0xa83224, 0xd8c8a8, 0x8a5a3a, 0xb8a078],
  },
};
const ENV_CACTUS_COLORS = [0x4f7a3a, 0x5f8a48, 0x6b7a4a] as const;
const ENV_PALM_COLORS = [0x3f7a3a, 0x4a8a44, 0x5a8f4a] as const;
const ENV_PROP_CAP = 16;
const HOUSE_UNIT_HEIGHT = 1.06;

function envScatterWeight(weights: EnvironmentWeights, table: Record<EnvironmentId, number>): number {
  let sum = 0;
  for (let i = 0; i < ENVIRONMENT_IDS.length; i++) {
    const env = ENVIRONMENT_IDS[i];
    sum += (weights.w[envIndex(env)] ?? 0) * table[env];
  }
  return clamp(sum, 0, 1);
}

function seededCount(target: number, roll: number): number {
  if (!(target > 0)) return 0;
  const base = Math.floor(target);
  return base + (roll < target - base ? 1 : 0);
}

type EnvPaletteColors = {
  grassDark: THREE.Color;
  grassLight: THREE.Color;
  grassDry: THREE.Color;
  dirt: THREE.Color;
  dirtLight: THREE.Color;
  rockDark: THREE.Color;
  rockLight: THREE.Color;
  shoulder: THREE.Color;
};

function makeEnvPaletteColors(): EnvPaletteColors {
  return {
    grassDark: GRASS_DARK.clone(),
    grassLight: GRASS_LIGHT.clone(),
    grassDry: GRASS_DRY.clone(),
    dirt: DIRT.clone(),
    dirtLight: DIRT_LIGHT.clone(),
    rockDark: ROCK_DARK.clone(),
    rockLight: ROCK_LIGHT.clone(),
    shoulder: new THREE.Color(0x8d8a7d),
  };
}

function applyPaletteToColors(p: EnvironmentPalette, c: EnvPaletteColors): void {
  c.grassDark.setHex(p.groundGrassDark);
  c.grassLight.setHex(p.groundGrassLight);
  c.grassDry.setHex(p.groundGrassDry);
  c.dirt.setHex(p.groundDirt);
  c.rockLight.setHex(p.groundRockLight);
  // Dirt light is a gentle lift of dirt toward rock light.
  c.dirtLight.setHex(p.groundDirt).lerp(c.rockLight, 0.25);
  c.rockDark.setHex(p.groundRockDark);
  c.shoulder.setHex(p.shoulder);
}

/** Lateral offsets from the centreline; dense near the road, coarse far out. */
const LATERALS: number[] = (() => {
  const pos = [
    0, 1, 2, 3.5, 5, 6.5, 8, 9.25, 10, 11, 11.9, 12.5, 13.5, 15, 17, 20, 24, 29,
    35, 42, 50, 60, 72, 86, 102, 120, 140, 162, 186, 212, 240, 270, 300, 330,
  ];
  const neg = pos
    .slice(1)
    .reverse()
    .map((v) => -v);
  return neg.concat(pos);
})();

// -------------------------------------------------------------------- meshes

interface StripSlot {
  chunk: number;
  /** Chunk currently being built into this slot (NaN when idle). */
  building: number;
  group: THREE.Group;
  terrain: THREE.Mesh;
  road: THREE.Mesh;
  shoulder: THREE.Mesh;
  rail: THREE.Mesh;
  decals: THREE.Mesh;
  posts: THREE.InstancedMesh;
  bridge: THREE.Mesh;
  piers: THREE.InstancedMesh;
  lampPosts: THREE.InstancedMesh;
  lampHeads: THREE.InstancedMesh;
  signs: THREE.InstancedMesh;
  jumpSigns: THREE.InstancedMesh;
  trees: THREE.InstancedMesh;
  bushes: THREE.InstancedMesh;
  cityBuildings: THREE.InstancedMesh;
  /** SO-02 themed environment families (per-instance colours, collidered). */
  envHouses: THREE.InstancedMesh;
  envCacti: THREE.InstancedMesh;
  envPalms: THREE.InstancedMesh;
  railColliders: Collider[];
  propColliders: Collider[];
  railActive: boolean;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

interface TileSlot {
  key: string;
  mesh: THREE.Mesh;
  geo: THREE.BufferGeometry;
}

interface EndlessCar {
  index: number;
  group: THREE.Group;
  fallback: THREE.Group;
  visual: TrafficVisual | null;
  /** SO-02 environment traffic mix (visual body proportions + paint only). */
  variantSeed: number;
  variant: TrafficVariant;
  fallbackPaint: THREE.Mesh;
  paintMesh: THREE.Mesh | null;
  detailed: boolean;
  far: boolean;
  brakeLit: boolean;
  tailMat: THREE.MeshStandardMaterial | null;
  wheels: THREE.Mesh[];
  s: number;
  /** Shared lane state: lane index, target, signed fixed-R lateral, phase. */
  laneState: LaneState;
  dir: 1 | -1;
  cruise: number;
  speed: number;
  wheelSpin: number;
  wheelRadius: number;
  /** Deterministic phase for the tiny in-lane cruise wobble. */
  wobblePhase: number;
  /* Travel frame cached by placeCar (fx/fz = dir * tangent). */
  fx: number;
  fz: number;
  /** Travel-right unit vector (fz, -fx). */
  rx: number;
  rz: number;
  tangentYaw: number;
  pathYaw: number;
  yaw: number;
  bump: number;
  /** Post-collision plant timer (controls locked until it expires). */
  stun: number;
  /** True after a recycle attempt deferred due to occupancy (counted once). */
  recycleWait: boolean;
  /** QA instrumentation. */
  laneChanges: number;
  recoveries: number;
  respawns: number;
  collider: Collider;
}

interface TrafficVisual {
  root: THREE.Group;
  wheels: THREE.Mesh[];
  setDetailed(detailed: boolean): void;
  setWheelsVisible(visible: boolean): void;
  setBrakes(level: number): void;
  dispose(): void;
}

function makeSampleOut(): SampleOut {
  return { x: 0, y: 0, z: 0, heading: 0, s: 0, tx: 0, tz: 1, rx: 1, rz: 0 };
}

/** Result of a staged endless NPC QA scenario (`stageNpcScenario`). */
export interface EndlessNpcStageResult {
  mode: 'lane' | 'contact' | 'recover' | 'recycle' | 'blind';
  /** Staged arc length (follower/pair start, or recycle entry point). */
  s: number;
  /** Committed lane index after staging (recycle: lane the car must pick). */
  lane: number;
  dir: 1;
  index: number;
  partnerIndex: number;
  /** Signed lateral before the displacement (recover/recycle start). */
  beforeLateral: number;
  /** Signed lane centre expected after recovery / recycle (m). */
  laneCenter: number;
}

export interface EndlessState {
  active: boolean;
  /** Signed arc length of the player's projection on the centreline. */
  s: number;
  /** Lateral offset from the centreline (positive = right). */
  lateral: number;
  /** Distance driven along the highway since this run started (km). */
  runKm: number;
  /** Number of cached centreline samples. */
  samples: number;
  chunks: number;
  tiles: number;
  /** Pending outer tiles (fresh builds + re-carve rebuilds). */
  queuedTiles: number;
  /** Chunks queued or currently being built by the streamer. */
  chunkQueue: number;
  /** Completed streamed chunk builds since the session started. */
  chunkBuilds: number;
  /** Max total CPU time to build one chunk across its phases (ms). */
  chunkBuildMs: number;
  /** Max per-frame chunk streaming slice (ms). */
  chunkSliceMs: number;
  /** Pending fresh outer tiles. */
  tileQueue: number;
  /** Pending outer-tile re-carve rebuilds. */
  rebuildQueue: number;
  /** Max CPU time for one outer-tile rebuild (ms). */
  tileRebuildMaxMs: number;
  /** Frames that ended with a visible tile still awaiting a rebuild. */
  staleTileFrames: number;
  /** Visible tiles currently awaiting a rebuild. */
  staleTiles: number;
  /** Max CPU time for one horizon skirt sector rebuild (ms). */
  skirtRebuildMs: number;
  /** Horizon skirt sectors still queued for the active cell. */
  skirtQueue: number;
  /** Horizon skirt sector meshes in the double-buffered pool. */
  skirtSectors: number;
  /** Per-frame streaming budget (ms). */
  budgetMs: number;
  cars: number;
  forwardCars: number;
  backwardCars: number;
  glbCars: number;
  visibleCars: number;
  npcContacts: number;
  npcLaneChanges: number;
  npcRecoveries: number;
  npcRecycles: number;
  recycleDeferred: number;
  overlaps: number;
  stunned: number;
  /** Outer tiles rebuilt after the road strip streamed past them. */
  tileRebuilds: number;
  railColliders: number;
  /** Signed bridge lift at the player (m above grounded centreline). */
  bridgeLift: number;
  /** RC-03 seeded feature deck lift at the player (m; 0 when gated off). */
  featureLift: number;
  /** RC-03 seeded feature deck grade at the player (d lift / ds). */
  featureGrade: number;
  /** Current 1,600 m deck cycle index at the player. */
  deckCycle: number;
  /** Number of authored deck features in the current cycle. */
  deckFeatures: number;
  /** Stable hash of the generated deck (constants + first 10 cycles). */
  deckHash: string;
  /** True when the vertical feature deck is active (false = MP-flat). */
  verticalFeatures: boolean;
  /** Visible bridge infrastructure counts (QA / perf readback). */
  piers: number;
  lamps: number;
  signs: number;
  /** SO-01/SO-02 environment debug (Endless full roster). */
  envDominant: string;
  envCityBlend: number;
  envWeights: Record<string, number>;
  envQuality: EnvironmentQuality;
  envCycle: number;
  envBlockIndex: number;
  envNext: string | null;
}

// --------------------------------------------------------------------- class

export class EndlessDrive implements WorldSampler, ColliderWorld {
  readonly group = new THREE.Group();
  readonly size = WORLD_SIZE;
  readonly roadHalfWidth = ROAD_HALF;
  active = false;

  private readonly scene: THREE.Scene;
  private readonly terrain: Terrain;
  private readonly roads: Roads;

  private readonly groundMat: THREE.MeshStandardMaterial;
  private readonly asphaltMat: THREE.MeshStandardMaterial;
  private readonly gravelMat: THREE.MeshStandardMaterial;
  private readonly metalMat: THREE.MeshStandardMaterial;
  private readonly railPostMat: THREE.MeshStandardMaterial;
  private readonly treeMat: THREE.MeshStandardMaterial;
  private readonly bushMat: THREE.MeshStandardMaterial;
  private readonly treeGeo: THREE.BufferGeometry;
  private readonly bushGeo: THREE.BufferGeometry;
  private readonly postGeo: THREE.BoxGeometry;
  private readonly cityMat: THREE.MeshStandardMaterial;
  private readonly cityGeo: THREE.BoxGeometry;
  /** SO-02 themed environment prop families (shared vertex-colour material). */
  private readonly envPropMat: THREE.MeshStandardMaterial;
  private readonly envHouseGeo: THREE.BufferGeometry;
  private readonly envCactusGeo: THREE.BufferGeometry;
  private readonly envPalmGeo: THREE.BufferGeometry;
  private readonly bridgeMat: THREE.MeshStandardMaterial;
  private readonly fixtureMat: THREE.MeshStandardMaterial;
  private readonly lampGlowMat: THREE.MeshStandardMaterial;
  private readonly unitBoxGeo: THREE.BoxGeometry;
  private readonly lampPostGeo: THREE.BufferGeometry;
  private readonly lampHeadGeo: THREE.BoxGeometry;
  private readonly signGeo: THREE.BufferGeometry;
  private readonly jumpSignGeo: THREE.BufferGeometry;
  /** Shared painted-chevron material (polygon-offset, no new shader program). */
  private readonly decalMat: THREE.MeshStandardMaterial;

  private samples: CenterSample[] = [];
  private firstIndex = 0;
  private playerS = 0;
  private playerLat = 0;
  private runStartS = 0;

  // SO-01 environment (Phase 1): sampled at player progress, blended into terrain/props.
  private readonly envWeights: EnvironmentWeights = createEnvironmentWeights();
  private readonly envScratchWeights: EnvironmentWeights = createEnvironmentWeights();
  private readonly envPaletteColors: EnvPaletteColors = makeEnvPaletteColors();
  private readonly envPalette: EnvironmentPalette = createEnvironmentPalette();
  private envCityBlend = 0;
  private envDominant: string = 'temperate';
  private envCycle = -1;
  private envBlockIndex = -1;
  private envNextEnv: string | null = null;
  private quality: EnvironmentQuality = 'high';

  private readonly sampleOut = makeSampleOut();
  private readonly sampleOut2 = makeSampleOut();
  private readonly neighborAhead = makeSampleOut();
  private readonly neighborBehind = makeSampleOut();

  private nrDist = Number.POSITIVE_INFINITY;
  private nrS = 0;
  private nrY = 0;
  private nrIndex = 0;

  private readonly stripSlots: StripSlot[] = [];
  /** Streamed chunk build in flight (phased across frames within budget). */
  private buildSlot: StripSlot | null = null;
  private buildChunkNo = Number.NaN;
  private buildPhase = 0;
  private buildWorkMs = 0;
  /** Chunk numbers waiting for a phased build, nearest first. */
  private readonly chunkQueue: number[] = [];
  /** Visible window of 8 chunks `[playerS-240, playerS+1440]`. */
  private readonly wantedChunks = new Set<number>();
  /** Adjacent chunks kept warm in the spare pool slots (hidden). */
  private readonly prefetchChunks = new Set<number>();
  private chunkTargetFirst = Number.NaN;
  private chunkTargetLast = Number.NaN;
  private prefetchAhead = Number.NaN;
  private prefetchBehind = Number.NaN;
  private readonly missingWantedScratch: number[] = [];
  private readonly missingPrefetchScratch: number[] = [];
  private readonly markedTilesScratch: string[] = [];
  private stripReady = false;
  private chunkBuilds = 0;
  private chunkBuildMs = 0;
  private chunkSliceMs = 0;

  private readonly tiles = new Map<string, TileSlot>();
  private readonly freeTiles: TileSlot[] = [];
  private readonly wantedTiles = new Set<string>();
  private readonly tileQueue: string[] = [];
  private readonly rebuildQueue: string[] = [];
  private readonly tileQueued = new Set<string>();
  private readonly rebuildQueued = new Set<string>();
  private lastTileKey = '';
  private tilesRebuilt = 0;
  private tileRebuildMaxMs = 0;
  private staleTileFrames = 0;
  private trafficDisabled = false;
  /**
   * RC-03 seeded vertical feature deck gate. Solo Endless Highway runs the
   * deck; the multiplayer highway sprint (shared canonical path) disables it
   * so the sprint stays flat without protocol/worker/race-rules changes.
   */
  private verticalFeatures = true;

  /** Double-buffered horizon skirt: two rings of SKIRT_SECTORS meshes. */
  private readonly skirtGroups: THREE.Group[] = [];
  private readonly skirtSectorMeshes: THREE.Mesh[] = [];
  private skirtVisibleBuf = -1;
  private skirtBuildBuf = -1;
  private skirtVisible = false;
  private skirtActiveCx = Number.NaN;
  private skirtActiveCz = Number.NaN;
  private skirtTargetCx = Number.NaN;
  private skirtTargetCz = Number.NaN;
  private skirtNextSector = 0;
  private skirtQueue = 0;
  private skirtSectorCount = 0;
  private skirtRebuildMs = 0;

  private readonly cars: EndlessCar[] = [];
  private trafficReady = false;
  private modelsRequested = false;
  private randState = 0x51ed270b;
  /** NPC-NPC contacts resolved since start (QA/perf readback). */
  private npcContacts = 0;
  /** NPC overtaking lane changes signalled since start (QA readback). */
  private npcLaneChanges = 0;
  private npcRecoveries = 0;
  private npcRecycles = 0;
  private recycleDeferred = 0;
  private hitPen = 0;
  private hitNx = 0;
  private hitNz = 0;
  private readonly blockerList = new LaneBlockerList();
  private stepParams: LaneStepParams = createLaneStepParams(
    ENDLESS_PROFILE,
    NPC_HALF_WIDTH,
    NPC_HALF_LENGTH,
  );
  private readonly contact: ObbContactResult = { hit: false, nx: 0, nz: 0, depth: 0 };
  private readonly randRng = (): number => this.rand();

  private readonly trafficStaticMat: THREE.MeshStandardMaterial;
  private readonly trafficHeadMat: THREE.MeshStandardMaterial;
  private readonly trafficPaintMats: THREE.MeshPhysicalMaterial[];
  private readonly fallbackGeo: THREE.BoxGeometry;
  private readonly fallbackCabinGeo: THREE.BoxGeometry;
  private readonly fallbackWheelGeo: THREE.CylinderGeometry;

  private readonly colorScratch = new THREE.Color();
  private readonly pointScratch = new THREE.Vector3();
  private readonly boundsScratch: Bounds2D = { minX: 0, minZ: 0, maxX: 0, maxZ: 0 };
  private readonly normalScratch = new THREE.Vector3();
  private readonly matrixScratch = new THREE.Matrix4();
  private readonly quatScratch = new THREE.Quaternion();
  private readonly scaleScratch = new THREE.Vector3(1, 1, 1);
  private readonly posScratch = new THREE.Vector3();

  constructor(scene: THREE.Scene, terrain: Terrain, roads: Roads) {
    this.scene = scene;
    this.terrain = terrain;
    this.roads = roads;
    this.group.name = 'endless-highway';
    this.group.visible = false;
    scene.add(this.group);

    this.groundMat = terrain.groundMaterial;
    this.asphaltMat = roads.highwayAsphaltMaterial(ROAD_WIDTH);
    this.gravelMat = roads.gravelMaterial;

    this.metalMat = new THREE.MeshStandardMaterial({
      color: 0x9aa4ad,
      metalness: 0.72,
      roughness: 0.34,
      side: THREE.DoubleSide,
    });
    this.metalMat.name = 'endless-guardrail';
    this.railPostMat = new THREE.MeshStandardMaterial({
      color: 0x4c535a,
      metalness: 0.55,
      roughness: 0.5,
    });
    this.treeMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.92,
      metalness: 0,
      flatShading: true,
    });
    this.treeMat.name = 'endless-trees';
    this.bushMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.95,
      metalness: 0,
      flatShading: true,
    });
    this.bushMat.name = 'endless-bushes';

    this.treeGeo = buildTreeGeometry();
    this.bushGeo = buildBushGeometry();
    this.postGeo = new THREE.BoxGeometry(0.12, 0.74, 0.12);

    // SO-01 city prop family (procedural, material/transform only).
    this.cityMat = new THREE.MeshStandardMaterial({
      color: 0x9aa3ad,
      roughness: 0.72,
      metalness: 0.18,
      flatShading: true,
    });
    this.cityMat.name = 'endless-city-buildings';
    // Unit box pivot at base centre (y from 0..1).
    this.cityGeo = new THREE.BoxGeometry(1, 1, 1);
    this.cityGeo.translate(0, 0.5, 0);

    // SO-02 environment prop families: houses/barns/cabins/huts, cacti, palms.
    this.envPropMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.88,
      metalness: 0.02,
      flatShading: true,
    });
    this.envPropMat.name = 'endless-env-props';
    this.envHouseGeo = buildHouseGeometry();
    this.envCactusGeo = buildCactusGeometry();
    this.envPalmGeo = buildPalmGeometry();

    this.bridgeMat = roads.concreteMaterial.clone();
    this.bridgeMat.name = 'endless-bridge';
    this.bridgeMat.side = THREE.DoubleSide;
    this.bridgeMat.color.setHex(0xcfccc2);
    this.bridgeMat.roughness = 0.89;
    this.fixtureMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.5,
      metalness: 0.3,
    });
    this.fixtureMat.name = 'endless-roadside';
    this.lampGlowMat = new THREE.MeshStandardMaterial({
      color: 0xfff3d6,
      emissive: 0xffd79a,
      emissiveIntensity: 0.9,
      roughness: 0.32,
      metalness: 0,
    });
    this.lampGlowMat.name = 'endless-lamp-glow';
    this.unitBoxGeo = new THREE.BoxGeometry(1, 1, 1);
    this.lampPostGeo = buildLampPostGeometry();
    this.lampHeadGeo = new THREE.BoxGeometry(0.62, 0.16, 0.34);
    this.lampHeadGeo.translate(1.46, 8.98, 0);
    this.signGeo = buildSignGeometry();
    this.jumpSignGeo = buildJumpSignGeometry();
    this.decalMat = new THREE.MeshStandardMaterial({
      color: 0xf2e8c6,
      roughness: 0.62,
      metalness: 0,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    this.decalMat.name = 'endless-chevron-paint';

    this.trafficStaticMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      metalness: 0.35,
      roughness: 0.42,
      envMapIntensity: 1.05,
    });
    this.trafficHeadMat = new THREE.MeshStandardMaterial({
      color: 0xfff4dc,
      emissive: 0xffe9b8,
      emissiveIntensity: 1.8,
      roughness: 0.2,
      metalness: 0,
    });
    this.trafficPaintMats = CAR_PAINTS.map(
      (color) =>
        new THREE.MeshPhysicalMaterial({
          color,
          metalness: 0.55,
          roughness: 0.3,
          clearcoat: 0.82,
          clearcoatRoughness: 0.06,
          envMapIntensity: 1.15,
        }),
    );
    this.fallbackGeo = new THREE.BoxGeometry(1.8, 0.55, 4.2);
    this.fallbackCabinGeo = new THREE.BoxGeometry(1.5, 0.42, 1.9);
    this.fallbackWheelGeo = new THREE.CylinderGeometry(0.32, 0.32, 0.2, 10);
    this.fallbackWheelGeo.rotateZ(Math.PI / 2);

    this.buildSkirtPool();
    this.buildStripPool();
    this.buildTilePool();
  }

  // -------------------------------------------------------------- lifecycle

  /**
   * Enter the endless highway and return the start pose for the car. Pass a
   * saved anchor + arc length to resume mid-run without rebuilding the whole
   * centreline from zero.
   */
  start(
    atS = 0,
    lateral = ENDLESS_START_LATERAL,
    anchor: EndlessAnchor | null = null,
  ): { position: THREE.Vector3; yaw: number } {
    this.active = true;
    this.group.visible = true;

    const s0 = anchor && this.validAnchor(anchor) ? finite(anchor.s) : 0;
    this.resetCenterline(anchor && this.validAnchor(anchor) ? anchor : null);
    const startS = clamp(finite(atS, s0), -MAX_SAVE_S, MAX_SAVE_S);
    this.ensureRange(startS - SAMPLE_BEHIND, startS + SAMPLE_AHEAD);
    this.playerS = startS;
    this.playerLat = clamp(finite(lateral), -RAIL_STOP_LATERAL, RAIL_STOP_LATERAL);
    this.runStartS = startS;

    // Capture the start pose before chunk/tile/skirt builds reuse sampleOut.
    const smp = this.sampleAt(startS, this.sampleOut);
    const startX = smp.x;
    const startY = smp.y;
    const startZ = smp.z;
    const startLift = bridgeLift(startS) + this.deckLift(startS);
    const startTx = smp.tx;
    const startTz = smp.tz;
    const startRx = smp.rx;
    const startRz = smp.rz;
    this.resetTraffic();
    this.rebuildStreaming(startX, startZ);

    const lat = this.playerLat;
    return {
      position: new THREE.Vector3(
        startX + startRx * lat,
        startY + startLift + ROAD_LIFT,
        startZ + startRz * lat,
      ),
      yaw: Math.atan2(startTx, startTz),
    };
  }

  /** Leave the endless highway (static world becomes visible again). */
  stop(): void {
    this.active = false;
    this.group.visible = false;
  }

  /**
   * Reset pose into the default inner lane at the current progress.
   * Nearby traffic in the player's lane is shifted clear first so a reset
   * does not drop the car into an oncoming/rear-ending collision.
   */
  resetPose(): { position: THREE.Vector3; yaw: number } {
    const lat = ENDLESS_START_LATERAL;
    this.playerLat = lat;
    this.clearPlayerLane();
    const smp = this.sampleAt(this.playerS, this.sampleOut);
    return {
      position: new THREE.Vector3(
        smp.x + smp.rx * lat,
        smp.y + bridgeLift(this.playerS) + this.deckLift(this.playerS) + ROAD_LIFT,
        smp.z + smp.rz * lat,
      ),
      yaw: Math.atan2(smp.tx, smp.tz),
    };
  }

  /**
   * Progress + welded centreline anchor for saving. `s` is quantised to the
   * 3 m integration grid and the anchor is sampled at exactly that arc length,
   * so resuming rebuilds the identical road from the anchor onward.
   */
  /** Exact (unrounded) player arc for live debug/readback sampling. */
  playerArc(): number {
    return this.playerS;
  }

  getProgress(): EndlessProgress {
    const s = Math.round(clamp(this.playerS, -MAX_SAVE_S, MAX_SAVE_S) / STEP) * STEP;
    const smp = this.sampleAt(s, this.sampleOut);
    return {
      s,
      lateral: Math.round(this.playerLat * 100) / 100,
      anchor: {
        x: smp.x,
        y: smp.y,
        z: smp.z,
        heading: smp.heading,
        s,
      },
    };
  }

  /**
   * QA helper: jump within the cached centreline window (about 1.1 km behind
   * and 1.8 km ahead) while keeping chunks, tiles and traffic streaming.
   */
  teleportTo(s: number, lateral = ENDLESS_START_LATERAL): { position: THREE.Vector3; yaw: number } {
    /* Canonical centreline: any arc length can be jumped to and rebuilt from
       the shared deterministic pages, so the clamp is the save limit. */
    this.playerS = clamp(finite(s, this.playerS), -MAX_SAVE_S, MAX_SAVE_S);
    this.playerLat = clamp(finite(lateral), -RAIL_STOP_LATERAL, RAIL_STOP_LATERAL);
    this.resetCenterline(null);
    this.ensureRange(this.playerS - SAMPLE_BEHIND, this.playerS + SAMPLE_AHEAD);
    const smp = this.sampleAt(this.playerS, this.sampleOut);
    const x = smp.x;
    const y = smp.y;
    const z = smp.z;
    const tx = smp.tx;
    const tz = smp.tz;
    const rx = smp.rx;
    const rz = smp.rz;
    this.resetTraffic();
    this.rebuildStreaming(x, z);
    return {
      position: new THREE.Vector3(
        x + rx * this.playerLat,
        y + bridgeLift(this.playerS) + this.deckLift(this.playerS) + ROAD_LIFT,
        z + rz * this.playerLat,
      ),
      yaw: Math.atan2(tx, tz),
    };
  }

  private validAnchor(a: EndlessAnchor): boolean {
    return (
      Number.isFinite(a.x) &&
      Number.isFinite(a.y) &&
      Number.isFinite(a.z) &&
      Number.isFinite(a.heading) &&
      Number.isFinite(a.s)
    );
  }

  // ------------------------------------------------------------- per frame

  update(
    dt: number,
    playerPos: THREE.Vector3,
    playerForward?: THREE.Vector3,
    playerVelocity?: THREE.Vector3,
  ): void {
    if (!this.active) return;
    const step = clamp(finite(dt, 0), 0, 0.05);
    if (step <= 0) return;
    this.projectPlayer(playerPos.x, playerPos.z);
    this.updateEnvironmentState();
    const deadline = performance.now() + STREAM_BUDGET_MS;

    /* Chunk streaming: reconcile the prefetch window first, then advance the
       phased chunk build within this frame's slice (at least one phase when
       work is queued so progress is guaranteed). */
    const sliceStart = performance.now();
    this.syncChunkTargets();
    this.runChunkSlice(deadline);
    const sliceMs = performance.now() - sliceStart;
    if (sliceMs > this.chunkSliceMs) this.chunkSliceMs = sliceMs;

    this.trimSamples();

    /* Outer tiles: window shifts queue fresh tiles, centreline growth marks
       only the affected tiles for double-buffered re-carve. */
    this.ensureTiles(playerPos.x, playerPos.z, false);
    this.drainTiles(playerPos.x, playerPos.z, deadline);

    /* Horizon skirt: re-centre on the quantized player cell and rebuild a few
       sectors per frame into the hidden buffer, swapping when complete. */
    this.skirtTarget(playerPos.x, playerPos.z);
    this.drainSkirt(deadline);

    if (this.countStaleTiles() > 0) this.staleTileFrames++;

    this.updateTraffic(step, playerPos, playerForward, playerVelocity);
  }

  private projectPlayer(x: number, z: number): void {
    this.nearestRoad(x, z, 650);
    if (this.nrDist < 620) {
      this.playerS = this.nrS;
      const smp = this.samples[this.nrIndex];
      const lat =
        (x - smp.x) * Math.cos(smp.heading) + (z - smp.z) * -Math.sin(smp.heading);
      this.playerLat = clamp(lat, -RAIL_STOP_LATERAL, RAIL_STOP_LATERAL);
    } else {
      this.playerLat = 0;
    }
  }

  // ------------------------------------------------------------ world query

  heightAt(x: number, z: number): number {
    this.nearestRoad(x, z, ROAD_QUERY_METERS);
    const d = this.nrDist;
    const s = this.nrS;
    /* Viaduct lift only applies over the bridge carriageway itself; terrain
       beneath the span drops away so the bridge reads as truly elevated.
       RC-03 feature lift instead follows the embankment fill profile across
       the pavement, shoulder and graded verge. */
    const bridge = d <= SHOULDER_OUTER ? bridgeLift(s) : 0;
    const fill = this.featureFill(this.deckLift(s), d);
    if (d <= ROAD_HALF) return this.nrY + bridge + fill + ROAD_LIFT;
    if (d <= ROAD_HALF + 0.6) {
      return (
        this.nrY +
        bridge +
        fill +
        lerp(ROAD_LIFT, SHOULDER_LIFT, smoothstep(ROAD_HALF, ROAD_HALF + 0.6, d))
      );
    }
    if (d <= SHOULDER_OUTER) return this.nrY + bridge + fill + SHOULDER_LIFT;
    if (d <= FLAT_DIST) {
      const t = smoothstep(SHOULDER_OUTER, SHOULDER_OUTER + 1.2, d);
      if (d <= SHOULDER_OUTER + 1.2) {
        return this.nrY + fill + SHOULDER_LIFT * (1 - t);
      }
      return this.nrY + fill;
    }
    if (d >= FLAT_DIST + BLEND) return landHeight(x, z) + fill;
    const base = landHeight(x, z);
    const w = 1 - smoothstep(FLAT_DIST, FLAT_DIST + BLEND, d);
    return base + (this.nrY - base) * w + fill;
  }

  surfaceAt(x: number, z: number): SurfaceType {
    this.nearestRoad(x, z, ROAD_QUERY_METERS);
    if (this.nrDist <= ROAD_HALF) return 'asphalt';
    if (this.nrDist <= SHOULDER_OUTER + 2.5) return 'dirt';
    const e = 1.5;
    const dx = landHeight(x + e, z) - landHeight(x - e, z);
    const dz = landHeight(x, z + e) - landHeight(x, z - e);
    const slope = Math.hypot(dx, dz) / (2 * e);
    if (slope > 0.34) return 'dirt';
    return 'grass';
  }

  normalAt(x: number, z: number, out = this.normalScratch): THREE.Vector3 {
    const e = 1.2;
    const hl = this.heightAt(x - e, z);
    const hr = this.heightAt(x + e, z);
    const hd = this.heightAt(x, z - e);
    const hu = this.heightAt(x, z + e);
    return out.set(hl - hr, 2 * e, hd - hu).normalize();
  }

  // ----------------------------------------------------------- centreline

  private resetCenterline(_anchor: EndlessAnchor | null): void {
    /* The canonical centreline is anchored at the origin: discarding the
       window lets ensureRange refill it from the deterministic pages, so the
       road shape at arc length s never depends on the resume anchor. */
    this.samples = [];
    this.firstIndex = 0;
  }

  private ensureRange(minS: number, maxS: number): void {
    const needFirst = Math.floor(minS / STEP);
    const needLast = Math.ceil(maxS / STEP);
    const n = this.samples.length;
    if (n === 0) {
      this.firstIndex = needFirst;
      const out: CenterSample[] = new Array(needLast - needFirst + 1);
      for (let i = needFirst; i <= needLast; i++) out[i - needFirst] = canonicalSample(i);
      this.samples = out;
      return;
    }
    const lastIdx = this.firstIndex + n - 1;
    if (lastIdx < needLast) {
      for (let i = lastIdx + 1; i <= needLast; i++) this.samples.push(canonicalSample(i));
    }
    if (this.firstIndex > needFirst) {
      const count = this.firstIndex - needFirst;
      const prefix: CenterSample[] = new Array(count);
      for (let k = 0; k < count; k++) prefix[k] = canonicalSample(needFirst + k);
      this.samples = prefix.concat(this.samples);
      this.firstIndex = needFirst;
    }
  }

  /** Drop samples far behind the player so memory stays bounded on long runs. */
  private trimSamples(): void {
    const n = this.samples.length;
    if (n < 2400) return;
    const firstS = this.firstIndex * STEP;
    const keepS = this.playerS - (TRAFFIC_BEHIND + 420);
    const drop = Math.floor((keepS - firstS) / STEP);
    if (drop > 600 && drop < n - 200) {
      this.samples.splice(0, drop);
      this.firstIndex += drop;
    }
  }

  /** Interpolated centreline sample at arc length `s`. */
  private sampleAt(s: number, out: SampleOut): SampleOut {
    const n = this.samples.length;
    const firstS = this.firstIndex * STEP;
    if (n === 0) {
      out.x = out.y = out.z = out.s = 0;
      out.heading = 0;
      out.tx = 0;
      out.tz = 1;
      out.rx = 1;
      out.rz = 0;
      return out;
    }
    if (n === 1) {
      const p = this.samples[0];
      out.x = p.x;
      out.y = p.y;
      out.z = p.z;
      out.heading = p.heading;
      out.s = p.s;
      out.tx = Math.sin(p.heading);
      out.tz = Math.cos(p.heading);
      out.rx = out.tz;
      out.rz = -out.tx;
      return out;
    }
    const f = (s - firstS) / STEP;
    if (f <= 0) {
      const p = this.samples[0];
      out.x = p.x;
      out.y = p.y;
      out.z = p.z;
      out.heading = p.heading;
      out.s = p.s;
    } else if (f >= n - 1) {
      const p = this.samples[n - 1];
      out.x = p.x;
      out.y = p.y;
      out.z = p.z;
      out.heading = p.heading;
      out.s = p.s;
    } else {
      const i = Math.floor(f);
      const t = f - i;
      const a = this.samples[i];
      const b = this.samples[i + 1];
      out.x = a.x + (b.x - a.x) * t;
      out.y = a.y + (b.y - a.y) * t;
      out.z = a.z + (b.z - a.z) * t;
      out.heading = a.heading + (b.heading - a.heading) * t;
      out.s = s;
    }
    out.tx = Math.sin(out.heading);
    out.tz = Math.cos(out.heading);
    out.rx = out.tz;
    out.rz = -out.tx;
    return out;
  }

  /**
   * Nearest centreline point around an arc-length hint; writes nr* fields.
   * `nrY` is interpolated between the two surrounding integration samples so
   * the drive surface is continuous across sample boundaries.
   */
  private nearestRoad(
    x: number,
    z: number,
    scanMeters: number,
    hintS = this.playerS,
  ): void {
    const n = this.samples.length;
    if (n === 0) {
      this.nrDist = Number.POSITIVE_INFINITY;
      this.nrIndex = 0;
      return;
    }
    const firstS = this.firstIndex * STEP;
    const center = Math.round((hintS - firstS) / STEP);
    const span = Math.max(2, Math.ceil(scanMeters / STEP));
    const lo = Math.max(0, center - span);
    const hi = Math.min(n - 1, center + span);
    let bestD2 = Number.POSITIVE_INFINITY;
    let best = clamp(center, 0, n - 1);
    /* Far scans (tiles, horizon sectors) cover hundreds of samples; a coarse
       stride over the same window followed by an exact refinement around the
       best coarse sample finds the same minimum for a fraction of the work. */
    if (hi - lo > 32) {
      for (let i = lo; i <= hi; i += 8) {
        const p = this.samples[i];
        const dx = p.x - x;
        const dz = p.z - z;
        const d2 = dx * dx + dz * dz;
        if (d2 < bestD2) {
          bestD2 = d2;
          best = i;
        }
      }
      const rlo = Math.max(lo, best - 8);
      const rhi = Math.min(hi, best + 8);
      for (let i = rlo; i <= rhi; i++) {
        const p = this.samples[i];
        const dx = p.x - x;
        const dz = p.z - z;
        const d2 = dx * dx + dz * dz;
        if (d2 < bestD2) {
          bestD2 = d2;
          best = i;
        }
      }
    } else {
      for (let i = lo; i <= hi; i++) {
        const p = this.samples[i];
        const dx = p.x - x;
        const dz = p.z - z;
        const d2 = dx * dx + dz * dz;
        if (d2 < bestD2) {
          bestD2 = d2;
          best = i;
        }
      }
    }
    const p = this.samples[best];
    const tx = Math.sin(p.heading);
    const tz = Math.cos(p.heading);
    const along = clamp((x - p.x) * tx + (z - p.z) * tz, -STEP, STEP);
    const px = p.x + tx * along;
    const pz = p.z + tz * along;
    const dx = x - px;
    const dz = z - pz;
    this.nrDist = Math.hypot(dx, dz);
    this.nrS = p.s + along;
    const t = along / STEP;
    if (t > 0 && best + 1 < n) {
      const next = this.samples[best + 1];
      this.nrY = p.y + (next.y - p.y) * Math.min(1, t);
    } else if (t < 0 && best > 0) {
      const prev = this.samples[best - 1];
      this.nrY = p.y + (prev.y - p.y) * Math.min(1, -t);
    } else {
      this.nrY = p.y;
    }
    this.nrIndex = best;
  }

  // ------------------------------------------------------------- strip pool

  private buildStripPool(): void {
    const rows = CHUNK_SEGMENTS + 1;
    const cols = LATERALS.length;
    const roadRows = Math.round(CHUNK_LEN / STEP) + 1;
    const postsCap = Math.ceil(CHUNK_LEN / RAIL_POST_SPACING) * 2 + 4;
    const treesCap = 48;
    const bushesCap = 40;

    for (let slot = 0; slot < CHUNK_POOL; slot++) {
      const group = new THREE.Group();
      group.visible = false;

      const terrainGeo = new THREE.BufferGeometry();
      const tPos = new Float32Array(rows * cols * 3);
      const tCol = new Float32Array(rows * cols * 3);
      const tUv = new Float32Array(rows * cols * 2);
      const tIdx: number[] = [];
      for (let r = 0; r < CHUNK_SEGMENTS; r++) {
        for (let c = 0; c < cols - 1; c++) {
          const a = r * cols + c;
          const b = a + 1;
          const d = a + cols;
          const e = d + 1;
          tIdx.push(a, d, b, b, d, e);
        }
      }
      terrainGeo.setAttribute('position', new THREE.BufferAttribute(tPos, 3));
      terrainGeo.setAttribute('color', new THREE.BufferAttribute(tCol, 3));
      terrainGeo.setAttribute('uv', new THREE.BufferAttribute(tUv, 2));
      terrainGeo.setIndex(tIdx);
      const terrain = new THREE.Mesh(terrainGeo, this.groundMat);
      terrain.name = 'endless-terrain';
      terrain.receiveShadow = true;
      terrain.castShadow = false;
      terrain.matrixAutoUpdate = false;
      terrain.updateMatrix();
      group.add(terrain);

      const roadGeo = new THREE.BufferGeometry();
      const rPos = new Float32Array(roadRows * 2 * 3);
      const rUv = new Float32Array(roadRows * 2 * 2);
      const rIdx: number[] = [];
      for (let i = 0; i < roadRows - 1; i++) {
        const a = i * 2;
        const b = a + 1;
        const c = a + 2;
        const d = a + 3;
        rIdx.push(a, c, b, b, c, d);
      }
      roadGeo.setAttribute('position', new THREE.BufferAttribute(rPos, 3));
      roadGeo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(roadRows * 2 * 3), 3));
      roadGeo.setAttribute('uv', new THREE.BufferAttribute(rUv, 2));
      roadGeo.setIndex(rIdx);
      const road = new THREE.Mesh(roadGeo, this.asphaltMat);
      road.name = 'endless-asphalt';
      road.receiveShadow = true;
      road.castShadow = false;
      road.matrixAutoUpdate = false;
      road.updateMatrix();
      group.add(road);

      /* Shoulder rows carry 4 top vertices (outer/inner left, inner/outer
         right) plus 2 outer skirt vertices dropping below the outer edge. */
      const shoulderGeo = new THREE.BufferGeometry();
      const sPos = new Float32Array(roadRows * 6 * 3);
      const sUv = new Float32Array(roadRows * 6 * 2);
      const sIdx: number[] = [];
      for (let i = 0; i < roadRows - 1; i++) {
        const a = i * 6;
        const b = a + 1;
        const c = a + 2;
        const d = a + 3;
        const e = a + 4;
        const f = a + 5;
        const na = a + 6;
        const nb = b + 6;
        const nc = c + 6;
        const nd = d + 6;
        const ne = e + 6;
        const nf = f + 6;
        sIdx.push(a, na, b, b, na, nb);
        sIdx.push(c, nc, d, d, nc, nd);
        sIdx.push(a, e, na, e, ne, na);
        sIdx.push(d, nd, f, f, nd, nf);
      }
      shoulderGeo.setAttribute('position', new THREE.BufferAttribute(sPos, 3));
      shoulderGeo.setAttribute(
        'normal',
        new THREE.BufferAttribute(new Float32Array(roadRows * 6 * 3), 3),
      );
      shoulderGeo.setAttribute('uv', new THREE.BufferAttribute(sUv, 2));
      shoulderGeo.setIndex(sIdx);
      const shoulder = new THREE.Mesh(shoulderGeo, this.gravelMat);
      shoulder.name = 'endless-shoulder';
      shoulder.receiveShadow = true;
      shoulder.castShadow = false;
      shoulder.matrixAutoUpdate = false;
      shoulder.updateMatrix();
      group.add(shoulder);

      const railGeo = new THREE.BufferGeometry();
      const railPos = new Float32Array(roadRows * 4 * 3);
      const railIdx: number[] = [];
      for (let i = 0; i < roadRows - 1; i++) {
        const a = i * 4;
        const b = a + 1;
        const c = a + 2;
        const d = a + 3;
        const e = a + 4;
        const f = a + 5;
        const g = a + 6;
        const h = a + 7;
        railIdx.push(a, e, b, b, e, f);
        railIdx.push(c, g, d, d, g, h);
      }
      railGeo.setAttribute('position', new THREE.BufferAttribute(railPos, 3));
      railGeo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(roadRows * 4 * 3), 3));
      railGeo.setIndex(railIdx);
      const rail = new THREE.Mesh(railGeo, this.metalMat);
      rail.name = 'endless-guardrail';
      rail.castShadow = false;
      rail.receiveShadow = false;
      rail.matrixAutoUpdate = false;
      rail.updateMatrix();
      group.add(rail);

      const posts = new THREE.InstancedMesh(this.postGeo, this.railPostMat, postsCap);
      posts.name = 'endless-rail-posts';
      posts.castShadow = false;
      posts.receiveShadow = false;
      posts.frustumCulled = false;
      posts.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      group.add(posts);

      const bridgeGeo = new THREE.BufferGeometry();
      const bPos = new Float32Array(roadRows * 6 * 3);
      const bUv = new Float32Array(roadRows * 6 * 2);
      const bIdx: number[] = [];
      for (let i = 0; i < roadRows - 1; i++) {
        for (let face = 0; face < 3; face++) {
          const a = i * 6 + face * 2;
          const b = a + 1;
          const c = a + 6;
          const d = c + 1;
          bIdx.push(a, c, b, b, c, d);
        }
      }
      bridgeGeo.setAttribute('position', new THREE.BufferAttribute(bPos, 3));
      bridgeGeo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(roadRows * 6 * 3), 3));
      bridgeGeo.setAttribute('uv', new THREE.BufferAttribute(bUv, 2));
      bridgeGeo.setIndex(bIdx);
      const bridge = new THREE.Mesh(bridgeGeo, this.bridgeMat);
      bridge.name = 'endless-bridge';
      bridge.castShadow = false;
      bridge.receiveShadow = true;
      bridge.matrixAutoUpdate = false;
      bridge.updateMatrix();
      group.add(bridge);

      const piers = new THREE.InstancedMesh(this.unitBoxGeo, this.bridgeMat, PIER_CAPACITY);
      piers.name = 'endless-bridge-piers';
      piers.castShadow = true;
      piers.receiveShadow = true;
      piers.frustumCulled = false;
      piers.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      group.add(piers);

      const lampPosts = new THREE.InstancedMesh(this.lampPostGeo, this.fixtureMat, LAMP_CAPACITY);
      lampPosts.name = 'endless-lamp-posts';
      lampPosts.castShadow = true;
      lampPosts.receiveShadow = false;
      lampPosts.frustumCulled = false;
      lampPosts.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      group.add(lampPosts);

      const lampHeads = new THREE.InstancedMesh(this.lampHeadGeo, this.lampGlowMat, LAMP_CAPACITY);
      lampHeads.name = 'endless-lamp-heads';
      lampHeads.castShadow = false;
      lampHeads.receiveShadow = false;
      lampHeads.frustumCulled = false;
      lampHeads.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      group.add(lampHeads);

      const signs = new THREE.InstancedMesh(this.signGeo, this.fixtureMat, SIGN_CAPACITY);
      signs.name = 'endless-signs';
      signs.castShadow = true;
      signs.receiveShadow = false;
      signs.frustumCulled = false;
      signs.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      group.add(signs);

      const jumpSigns = new THREE.InstancedMesh(
        this.jumpSignGeo,
        this.fixtureMat,
        JUMP_SIGN_CAPACITY,
      );
      jumpSigns.name = 'endless-jump-signs';
      jumpSigns.castShadow = true;
      jumpSigns.receiveShadow = false;
      jumpSigns.frustumCulled = false;
      jumpSigns.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      jumpSigns.count = 0;
      group.add(jumpSigns);

      /* RC-03 painted approach chevrons: merged non-indexed quads, rebuilt
         per chunk; invisible until a chunk contains a warning band. */
      const decalGeo = new THREE.BufferGeometry();
      const decalPos = new Float32Array(DECAL_CAP_VERTS * 3);
      const decalNrm = new Float32Array(DECAL_CAP_VERTS * 3);
      for (let vi = 0; vi < DECAL_CAP_VERTS; vi++) decalNrm[vi * 3 + 1] = 1;
      decalGeo.setAttribute('position', new THREE.BufferAttribute(decalPos, 3));
      decalGeo.setAttribute('normal', new THREE.BufferAttribute(decalNrm, 3));
      decalGeo.setDrawRange(0, 0);
      const decals = new THREE.Mesh(decalGeo, this.decalMat);
      decals.name = 'endless-chevron-decals';
      decals.receiveShadow = true;
      decals.castShadow = false;
      decals.frustumCulled = false;
      decals.visible = false;
      decals.matrixAutoUpdate = false;
      decals.updateMatrix();
      group.add(decals);

      const trees = new THREE.InstancedMesh(this.treeGeo, this.treeMat, treesCap);
      trees.name = 'endless-trees';
      trees.castShadow = true;
      trees.receiveShadow = false;
      trees.frustumCulled = false;
      trees.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      group.add(trees);

      const bushes = new THREE.InstancedMesh(this.bushGeo, this.bushMat, bushesCap);
      bushes.name = 'endless-bushes';
      bushes.castShadow = false;
      bushes.receiveShadow = false;
      bushes.frustumCulled = false;
      bushes.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      group.add(bushes);

      const cityCap = 18;
      const cityBuildings = new THREE.InstancedMesh(this.cityGeo, this.cityMat, cityCap);
      cityBuildings.name = 'endless-city-buildings';
      cityBuildings.castShadow = true;
      cityBuildings.receiveShadow = true;
      cityBuildings.frustumCulled = false;
      cityBuildings.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      cityBuildings.count = 0;
      group.add(cityBuildings);

      const envHouses = new THREE.InstancedMesh(this.envHouseGeo, this.envPropMat, ENV_PROP_CAP);
      envHouses.name = 'endless-env-houses';
      envHouses.castShadow = true;
      envHouses.receiveShadow = true;
      envHouses.frustumCulled = false;
      envHouses.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      envHouses.count = 0;
      envHouses.visible = false;
      group.add(envHouses);

      const envCacti = new THREE.InstancedMesh(this.envCactusGeo, this.envPropMat, ENV_PROP_CAP);
      envCacti.name = 'endless-env-cacti';
      envCacti.castShadow = true;
      envCacti.receiveShadow = true;
      envCacti.frustumCulled = false;
      envCacti.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      envCacti.count = 0;
      envCacti.visible = false;
      group.add(envCacti);

      const envPalms = new THREE.InstancedMesh(this.envPalmGeo, this.envPropMat, ENV_PROP_CAP);
      envPalms.name = 'endless-env-palms';
      envPalms.castShadow = true;
      envPalms.receiveShadow = true;
      envPalms.frustumCulled = false;
      envPalms.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      envPalms.count = 0;
      envPalms.visible = false;
      group.add(envPalms);

      const slotObj: StripSlot = {
        chunk: Number.NaN,
        building: Number.NaN,
        group,
        terrain,
        road,
        shoulder,
        rail: rail,
        decals,
        posts,
        bridge,
        piers,
        lampPosts,
        lampHeads,
        signs,
        jumpSigns,
        trees,
        bushes,
        cityBuildings,
        envHouses,
        envCacti,
        envPalms,
        railColliders: [],
        propColliders: [],
        railActive: true,
        minX: Number.POSITIVE_INFINITY,
        maxX: Number.NEGATIVE_INFINITY,
        minZ: Number.POSITIVE_INFINITY,
        maxZ: Number.NEGATIVE_INFINITY,
      };
      this.stripSlots.push(slotObj);
      this.group.add(group);
    }
  }

  /** Hard reset of the streamed strip, tile and horizon pools (jump/start). */
  private resetStreaming(): void {
    for (const slot of this.stripSlots) {
      slot.chunk = Number.NaN;
      slot.building = Number.NaN;
      slot.group.visible = false;
      slot.railColliders.length = 0;
      slot.propColliders.length = 0;
      slot.minX = Number.POSITIVE_INFINITY;
      slot.maxX = Number.NEGATIVE_INFINITY;
      slot.minZ = Number.POSITIVE_INFINITY;
      slot.maxZ = Number.NEGATIVE_INFINITY;
    }
    this.buildSlot = null;
    this.buildChunkNo = Number.NaN;
    this.buildPhase = 0;
    this.buildWorkMs = 0;
    this.chunkQueue.length = 0;
    this.wantedChunks.clear();
    this.prefetchChunks.clear();
    this.chunkTargetFirst = Number.NaN;
    this.chunkTargetLast = Number.NaN;
    this.prefetchAhead = Number.NaN;
    this.prefetchBehind = Number.NaN;
    this.stripReady = true;
    for (const slot of this.tiles.values()) {
      slot.mesh.visible = false;
      slot.key = '';
      this.freeTiles.push(slot);
    }
    this.tiles.clear();
    this.tileQueue.length = 0;
    this.rebuildQueue.length = 0;
    this.tileQueued.clear();
    this.rebuildQueued.clear();
    this.wantedTiles.clear();
    this.lastTileKey = '';
    for (const g of this.skirtGroups) g.visible = false;
    this.skirtVisibleBuf = -1;
    this.skirtBuildBuf = -1;
    this.skirtVisible = false;
    this.skirtActiveCx = Number.NaN;
    this.skirtActiveCz = Number.NaN;
    this.skirtTargetCx = Number.NaN;
    this.skirtTargetCz = Number.NaN;
    this.skirtNextSector = 0;
    this.skirtQueue = 0;
  }

  /** Priority of a missing chunk relative to the player (smaller first). */
  private chunkPriority(chunk: number): number {
    const start = chunk * CHUNK_LEN;
    const end = start + CHUNK_LEN;
    if (this.playerS < start) return start - this.playerS + 0.01;
    if (this.playerS > end) return this.playerS - end + 0.02;
    return 0;
  }

  private isChunkComplete(chunk: number): boolean {
    for (let i = 0; i < this.stripSlots.length; i++) {
      if (this.stripSlots[i].chunk === chunk) return true;
    }
    return false;
  }

  private isChunkKnown(chunk: number): boolean {
    if (this.buildChunkNo === chunk) return true;
    return this.isChunkComplete(chunk);
  }

  private allWantedChunksComplete(): boolean {
    for (const c of this.wantedChunks) {
      if (!this.isChunkComplete(c)) return false;
    }
    return true;
  }

  /** Queue every missing wanted chunk (nearest from the player first), then
   * the prefetched neighbours. Reuses scratch arrays; no per-frame churn. */
  private fillChunkQueue(): void {
    const missingWanted = this.missingWantedScratch;
    missingWanted.length = 0;
    for (const c of this.wantedChunks) {
      if (!this.isChunkKnown(c)) missingWanted.push(c);
    }
    missingWanted.sort((a, b) => this.chunkPriority(a) - this.chunkPriority(b));
    const missingPrefetch = this.missingPrefetchScratch;
    missingPrefetch.length = 0;
    for (const c of this.prefetchChunks) {
      if (this.wantedChunks.has(c) || this.isChunkKnown(c)) continue;
      missingPrefetch.push(c);
    }
    missingPrefetch.sort((a, b) => this.chunkPriority(a) - this.chunkPriority(b));
    this.chunkQueue.length = 0;
    for (let i = 0; i < missingWanted.length; i++) {
      this.chunkQueue.push(missingWanted[i]);
    }
    for (let i = 0; i < missingPrefetch.length; i++) {
      this.chunkQueue.push(missingPrefetch[i]);
    }
  }

  /** Abandon an in-flight chunk build whose chunk is no longer targeted. */
  private cancelBuild(): void {
    const slot = this.buildSlot;
    if (slot) {
      slot.building = Number.NaN;
      slot.group.visible = false;
      slot.railColliders.length = 0;
      slot.propColliders.length = 0;
      slot.minX = Number.POSITIVE_INFINITY;
      slot.maxX = Number.NEGATIVE_INFINITY;
      slot.minZ = Number.POSITIVE_INFINITY;
      slot.maxZ = Number.NEGATIVE_INFINITY;
    }
    this.buildSlot = null;
    this.buildChunkNo = Number.NaN;
    this.buildPhase = 0;
    this.buildWorkMs = 0;
  }

  /**
   * Reconcile the desired strip window with the loaded/building slots:
   * the 8 visible chunks follow the player window while the two adjacent
   * chunks stay warm (hidden) in the spare CHUNK_POOL slots. Target-set
   * changes are rare (chunk boundaries); centreline growth is checked every
   * frame so newly appended arcs only mark nearby tiles for rebuild.
   */
  private syncChunkTargets(): void {
    if (!this.stripReady) return;
    const first = Math.floor((this.playerS - STRIP_BEHIND) / CHUNK_LEN);
    const last = Math.floor((this.playerS + STRIP_AHEAD) / CHUNK_LEN);
    let targetsChanged = false;
    if (first !== this.chunkTargetFirst || last !== this.chunkTargetLast) {
      this.chunkTargetFirst = first;
      this.chunkTargetLast = last;
      this.wantedChunks.clear();
      for (let c = first; c <= last; c++) this.wantedChunks.add(c);
      targetsChanged = true;
    }

    /* Hysteresis: prefetch starts within 1.5 chunk lengths of the window
       boundary and is kept until well past it (1.5 * CHUNK_LEN > the full
       window-edge span of one chunk, so both neighbours remain resident). */
    const wantAhead =
      (last + 1) * CHUNK_LEN - (this.playerS + STRIP_AHEAD) <= CHUNK_PREFETCH_HYSTERESIS
        ? last + 1
        : Number.NaN;
    const wantBehind =
      this.playerS - (first + 1) * CHUNK_LEN <= CHUNK_PREFETCH_HYSTERESIS
        ? first - 1
        : Number.NaN;
    if (wantAhead !== this.prefetchAhead || wantBehind !== this.prefetchBehind) {
      this.prefetchAhead = wantAhead;
      this.prefetchBehind = wantBehind;
      this.prefetchChunks.clear();
      if (Number.isFinite(wantAhead)) this.prefetchChunks.add(wantAhead);
      if (Number.isFinite(wantBehind) && wantBehind !== wantAhead) {
        this.prefetchChunks.add(wantBehind);
      }
      targetsChanged = true;
    }

    if (targetsChanged) {
      if (
        this.buildSlot &&
        !this.wantedChunks.has(this.buildChunkNo) &&
        !this.prefetchChunks.has(this.buildChunkNo)
      ) {
        this.cancelBuild();
      }
      for (const slot of this.stripSlots) {
        if (Number.isFinite(slot.chunk) && this.wantedChunks.has(slot.chunk)) {
          slot.group.visible = true;
        }
      }
      if (this.allWantedChunksComplete()) this.retireLingeringChunks();
      this.fillChunkQueue();
    }

    const oldLastS =
      this.samples.length > 0
        ? this.firstIndex * STEP + (this.samples.length - 1) * STEP
        : Number.NaN;
    this.ensureRange((first - 1) * CHUNK_LEN - 80, (last + 2) * CHUNK_LEN + 80);
    const newLastS = this.firstIndex * STEP + (this.samples.length - 1) * STEP;
    if (Number.isFinite(oldLastS) && newLastS > oldLastS + 0.5) {
      this.markTilesForArc(oldLastS, newLastS);
    }
  }

  /**
   * Pick a slot for a new chunk build: an empty slot first, otherwise a cached
   * chunk that is neither wanted nor a prefetch neighbour (farthest first).
   * Existing wanted chunks are never overwritten; their replacement is built
   * in another slot and only retired once the new chunk is complete.
   */
  private acquireSlotForBuild(): StripSlot | null {
    for (const slot of this.stripSlots) {
      if (!Number.isFinite(slot.chunk) && !Number.isFinite(slot.building)) return slot;
    }
    let best: StripSlot | null = null;
    let bestScore = Number.NEGATIVE_INFINITY;
    for (const slot of this.stripSlots) {
      if (!Number.isFinite(slot.chunk) || Number.isFinite(slot.building)) continue;
      if (slot === this.buildSlot) continue;
      if (this.wantedChunks.has(slot.chunk) || this.prefetchChunks.has(slot.chunk)) continue;
      const score = Math.abs((slot.chunk + 0.5) * CHUNK_LEN - this.playerS);
      if (score > bestScore) {
        bestScore = score;
        best = slot;
      }
    }
    if (!best) {
      for (const slot of this.stripSlots) {
        if (!Number.isFinite(slot.chunk) || Number.isFinite(slot.building)) continue;
        if (this.wantedChunks.has(slot.chunk)) continue;
        const score = Math.abs((slot.chunk + 0.5) * CHUNK_LEN - this.playerS);
        if (score > bestScore) {
          bestScore = score;
          best = slot;
        }
      }
    }
    if (!best) return null;
    best.chunk = Number.NaN;
    best.group.visible = false;
    best.railColliders.length = 0;
    best.propColliders.length = 0;
    return best;
  }

  /** Hide every complete out-of-window chunk once replacements are ready. */
  private retireLingeringChunks(): void {
    for (const slot of this.stripSlots) {
      if (Number.isFinite(slot.chunk) && !this.wantedChunks.has(slot.chunk)) {
        slot.group.visible = false;
      }
    }
  }

  private beginBuild(slot: StripSlot, chunk: number): void {
    slot.building = chunk;
    slot.group.visible = false;
    slot.railColliders.length = 0;
    slot.propColliders.length = 0;
    slot.minX = Number.POSITIVE_INFINITY;
    slot.maxX = Number.NEGATIVE_INFINITY;
    slot.minZ = Number.POSITIVE_INFINITY;
    slot.maxZ = Number.NEGATIVE_INFINITY;
    this.buildSlot = slot;
    this.buildChunkNo = chunk;
    this.buildPhase = 0;
    this.buildWorkMs = 0;
  }

  private finishBuild(slot: StripSlot, chunk: number): void {
    slot.building = Number.NaN;
    slot.chunk = chunk;
    this.updateSlotBounds(slot);
    slot.group.visible = this.wantedChunks.has(chunk);
    if (slot.group.visible && this.allWantedChunksComplete()) {
      this.retireLingeringChunks();
    }
    this.chunkBuilds++;
    if (this.buildWorkMs > this.chunkBuildMs) this.chunkBuildMs = this.buildWorkMs;
    this.buildSlot = null;
    this.buildChunkNo = Number.NaN;
    this.buildPhase = 0;
    this.buildWorkMs = 0;
  }

  /**
   * Begin a budgeted chunk build. Phase 0 runs on the next streaming slice;
   * phases cover terrain, road/shoulder/viaduct, structures, guardrails and
   * scenery. Returns true when work was started.
   */
  private startNextBuild(): boolean {
    while (this.chunkQueue.length > 0) {
      const chunk = this.chunkQueue.shift() as number;
      if (this.isChunkKnown(chunk)) continue;
      const slot = this.acquireSlotForBuild();
      if (!slot) {
        this.chunkQueue.unshift(chunk);
        return false;
      }
      this.beginBuild(slot, chunk);
      return true;
    }
    return false;
  }

  private runBuildPhase(): void {
    const slot = this.buildSlot;
    if (!slot) return;
    const chunk = this.buildChunkNo;
    const phase = this.buildPhase;
    const t0 = performance.now();
    let finished = false;
    switch (phase) {
      case 0:
        this.buildChunkTerrain(slot, chunk);
        this.buildPhase = 1;
        break;
      case 1:
        this.buildChunkRoad(slot, chunk);
        this.buildPhase = 2;
        break;
      case 2:
        this.buildChunkStructures(slot, chunk);
        this.buildPhase = 3;
        break;
      case 3:
        this.buildChunkRails(slot, chunk);
        this.buildPhase = 4;
        break;
      default:
        this.buildChunkScenery(slot, chunk);
        finished = true;
        break;
    }
    const phaseMs = performance.now() - t0;
    this.buildWorkMs += phaseMs;
    if (finished) this.finishBuild(slot, chunk);
  }

  /** Process chunk phases within the frame budget, always starting work. */
  private runChunkSlice(deadline: number): void {
    let didPhase = false;
    for (;;) {
      if (!this.buildSlot) {
        if (!this.startNextBuild()) break;
      }
      if (didPhase && performance.now() >= deadline) break;
      this.runBuildPhase();
      didPhase = true;
      if (performance.now() >= deadline) break;
    }
  }

  /** Complete one chunk synchronously (start/teleport: all phases, no budget). */
  private buildChunkSync(chunk: number): boolean {
    const slot = this.acquireSlotForBuild();
    if (!slot) return false;
    this.beginBuild(slot, chunk);
    while (this.buildSlot && this.buildChunkNo === chunk) this.runBuildPhase();
    return true;
  }

  /** Synchronous streaming rebuild for start(), teleportTo() and jumps. */
  private rebuildStreaming(px: number, pz: number): void {
    this.resetStreaming();
    this.syncChunkTargets();
    const wanted = Array.from(this.wantedChunks);
    wanted.sort((a, b) => this.chunkPriority(a) - this.chunkPriority(b));
    for (let i = 0; i < wanted.length; i++) {
      if (!this.isChunkComplete(wanted[i])) this.buildChunkSync(wanted[i]);
    }
    this.fillChunkQueue();
    this.ensureTiles(px, pz, true);
    this.forceSkirt(px, pz);
  }

  /** Chunk phase 0: terrain strip with seam-continuous boundary normals. */
  private buildChunkTerrain(slot: StripSlot, chunk: number): void {
    const startS = chunk * CHUNK_LEN;
    const smp = this.sampleOut;
    const cols = LATERALS.length;
    const rows = CHUNK_SEGMENTS + 1;
    const terrainGeo = slot.terrain.geometry;
    const tPos = terrainGeo.getAttribute('position') as THREE.BufferAttribute;
    const tUv = terrainGeo.getAttribute('uv') as THREE.BufferAttribute;
    for (let r = 0; r < rows; r++) {
      const s = startS + (r / CHUNK_SEGMENTS) * CHUNK_LEN;
      this.sampleAt(s, smp);
      for (let c = 0; c < cols; c++) {
        const lat = LATERALS[c];
        const x = smp.x + smp.rx * lat;
        const z = smp.z + smp.rz * lat;
        const y = this.stripHeight(smp, lat, x, z);
        const i = r * cols + c;
        tPos.setXYZ(i, x, y, z);
        tUv.setXY(i, x / 4000, z / 4000);
      }
    }
    tPos.needsUpdate = true;
    tUv.needsUpdate = true;
    terrainGeo.computeVertexNormals();
    const tNrm = terrainGeo.getAttribute('normal') as THREE.BufferAttribute;

    /* Seam normals: interior normals come from the mesh; boundary rows and
       columns use the shared strip height sampled one step outside the chunk,
       so both sides of every 240 m seam (and the lateral edges) get identical
       central-difference normals. */
    const rowStep = CHUNK_LEN / CHUNK_SEGMENTS;
    const smp2 = this.sampleOut2;
    const outStart = new Float32Array(cols);
    const outEnd = new Float32Array(cols);
    for (let c = 0; c < cols; c++) {
      const lat = LATERALS[c];
      this.sampleAt(startS - rowStep, smp2);
      let x = smp2.x + smp2.rx * lat;
      let z = smp2.z + smp2.rz * lat;
      outStart[c] = this.stripHeight(smp2, lat, x, z);
      this.sampleAt(startS + CHUNK_LEN + rowStep, smp2);
      x = smp2.x + smp2.rx * lat;
      z = smp2.z + smp2.rz * lat;
      outEnd[c] = this.stripHeight(smp2, lat, x, z);
    }
    const dLatL = LATERALS[1] - LATERALS[0];
    const dLatR = LATERALS[cols - 1] - LATERALS[cols - 2];
    const latL = LATERALS[0] - dLatL;
    const latR = LATERALS[cols - 1] + dLatR;
    const outL = new Float32Array(rows);
    const outR = new Float32Array(rows);
    for (let r = 0; r < rows; r++) {
      const s = startS + (r / CHUNK_SEGMENTS) * CHUNK_LEN;
      this.sampleAt(s, smp2);
      let x = smp2.x + smp2.rx * latL;
      let z = smp2.z + smp2.rz * latL;
      outL[r] = this.stripHeight(smp2, latL, x, z);
      x = smp2.x + smp2.rx * latR;
      z = smp2.z + smp2.rz * latR;
      outR[r] = this.stripHeight(smp2, latR, x, z);
    }
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (r > 0 && r < rows - 1 && c > 0 && c < cols - 1) continue;
        const i = r * cols + c;
        const s = startS + (r / CHUNK_SEGMENTS) * CHUNK_LEN;
        this.sampleAt(s, smp2);
        let dhds: number;
        if (r === 0) dhds = (tPos.getY(i + cols) - outStart[c]) / (2 * rowStep);
        else if (r === rows - 1) dhds = (outEnd[c] - tPos.getY(i - cols)) / (2 * rowStep);
        else dhds = (tPos.getY(i + cols) - tPos.getY(i - cols)) / (2 * rowStep);
        let dhdl: number;
        if (c === 0) dhdl = (tPos.getY(i + 1) - outL[r]) / (2 * dLatL);
        else if (c === cols - 1) dhdl = (outR[r] - tPos.getY(i - 1)) / (2 * dLatR);
        else dhdl = (tPos.getY(i + 1) - tPos.getY(i - 1)) / (LATERALS[c + 1] - LATERALS[c - 1]);
        const nx = -dhds * smp2.tx - dhdl * smp2.rx;
        const ny = 1;
        const nz = -dhds * smp2.tz - dhdl * smp2.rz;
        const len = Math.hypot(nx, ny, nz) || 1;
        tNrm.setXYZ(i, nx / len, ny / len, nz / len);
      }
    }
    tNrm.needsUpdate = true;

    const tCol = terrainGeo.getAttribute('color') as THREE.BufferAttribute;
    for (let r = 0; r < rows; r++) {
      // SO-02: per-row environment palette so blends run smoothly along s.
      this.setEnvPaletteForS(startS + (r / CHUNK_SEGMENTS) * CHUNK_LEN);
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        const lat = LATERALS[c];
        const x = tPos.getX(i);
        const y = tPos.getY(i);
        const z = tPos.getZ(i);
        this.terrainColor(x, z, y, Math.abs(lat), tNrm.getY(i), tCol, i);
      }
    }
    tCol.needsUpdate = true;
    terrainGeo.computeBoundingSphere();
  }

  /** Chunk phase 1: asphalt, shoulders + outer skirt, viaduct deck. */
  private buildChunkRoad(slot: StripSlot, chunk: number): void {
    const startS = chunk * CHUNK_LEN;
    const smp = this.sampleOut;
    const nb = this.neighborBehind;
    const na = this.neighborAhead;
    const roadRows = Math.round(CHUNK_LEN / STEP) + 1;

    // --- asphalt -----------------------------------------------------------
    const roadGeo = slot.road.geometry;
    const rPos = roadGeo.getAttribute('position') as THREE.BufferAttribute;
    const rNrm = roadGeo.getAttribute('normal') as THREE.BufferAttribute;
    const rUv = roadGeo.getAttribute('uv') as THREE.BufferAttribute;
    for (let i = 0; i < roadRows; i++) {
      const s = startS + i * STEP;
      this.sampleAt(s, smp);
      const y = smp.y + bridgeLift(s) + this.deckLift(s) + ROAD_LIFT;
      rPos.setXYZ(i * 2, smp.x - smp.rx * ROAD_HALF, y, smp.z - smp.rz * ROAD_HALF);
      rPos.setXYZ(i * 2 + 1, smp.x + smp.rx * ROAD_HALF, y, smp.z + smp.rz * ROAD_HALF);
      const v = s / 12;
      rUv.setXY(i * 2, 0, v);
      rUv.setXY(i * 2 + 1, 1, v);

      /* Seam-continuous normals: tangents sample the canonical centreline
         one step before/after the row, so rows on shared chunk boundaries
         evaluate the exact same normal on both sides. */
      this.sampleAt(s - STEP, nb);
      this.sampleAt(s + STEP, na);
      const y0 = nb.y + bridgeLift(s - STEP) + this.deckLift(s - STEP) + ROAD_LIFT;
      const y1 = na.y + bridgeLift(s + STEP) + this.deckLift(s + STEP) + ROAD_LIFT;
      const tx = na.x - nb.x;
      const ty = y1 - y0;
      const tz = na.z - nb.z;
      let nx = ty * smp.rz;
      let ny = tz * smp.rx - tx * smp.rz;
      let nz = -ty * smp.rx;
      const len = Math.hypot(nx, ny, nz) || 1;
      nx /= len;
      ny /= len;
      nz /= len;
      rNrm.setXYZ(i * 2, nx, ny, nz);
      rNrm.setXYZ(i * 2 + 1, nx, ny, nz);
    }
    rPos.needsUpdate = true;
    rNrm.needsUpdate = true;
    rUv.needsUpdate = true;
    roadGeo.computeBoundingSphere();

    // --- gravel shoulders + outer skirt ------------------------------------
    const shoulderGeo = slot.shoulder.geometry;
    const sPos = shoulderGeo.getAttribute('position') as THREE.BufferAttribute;
    const sNrm = shoulderGeo.getAttribute('normal') as THREE.BufferAttribute;
    const sUv = shoulderGeo.getAttribute('uv') as THREE.BufferAttribute;
    const offs = [-SHOULDER_OUTER, -ROAD_HALF, ROAD_HALF, SHOULDER_OUTER];
    const uSkirt = SHOULDER_OUTER / 4 + 0.12;
    for (let i = 0; i < roadRows; i++) {
      const s = startS + i * STEP;
      this.sampleAt(s, smp);
      const y = smp.y + bridgeLift(s) + this.deckLift(s) + SHOULDER_LIFT;
      for (let k = 0; k < 4; k++) {
        const lat = offs[k];
        const idx = i * 6 + k;
        sPos.setXYZ(idx, smp.x + smp.rx * lat, y, smp.z + smp.rz * lat);
        sUv.setXY(idx, lat / 4, s / 4);
      }
      const dropY = y - SHOULDER_SKIRT_DEPTH;
      const lx = smp.x - smp.rx * SHOULDER_OUTER;
      const lz = smp.z - smp.rz * SHOULDER_OUTER;
      const rx = smp.x + smp.rx * SHOULDER_OUTER;
      const rz = smp.z + smp.rz * SHOULDER_OUTER;
      sPos.setXYZ(i * 6 + 4, lx, dropY, lz);
      sUv.setXY(i * 6 + 4, uSkirt, s / 4);
      sPos.setXYZ(i * 6 + 5, rx, dropY, rz);
      sUv.setXY(i * 6 + 5, uSkirt, s / 4);

      this.sampleAt(s - STEP, nb);
      this.sampleAt(s + STEP, na);
      for (let k = 0; k < 4; k++) {
        const lat = offs[k];
        const p0y = nb.y + bridgeLift(s - STEP) + this.deckLift(s - STEP) + SHOULDER_LIFT;
        const p1y = na.y + bridgeLift(s + STEP) + this.deckLift(s + STEP) + SHOULDER_LIFT;
        const tx = na.x + na.rx * lat - (nb.x + nb.rx * lat);
        const ty = p1y - p0y;
        const tz = na.z + na.rz * lat - (nb.z + nb.rz * lat);
        let nx = ty * smp.rz;
        let ny = tz * smp.rx - tx * smp.rz;
        let nz = -ty * smp.rx;
        const len = Math.hypot(nx, ny, nz) || 1;
        nx /= len;
        ny /= len;
        nz /= len;
        sNrm.setXYZ(i * 6 + k, nx, ny, nz);
      }
      /* Outer skirt faces: vertical drops, outward normals from the lateral
         tangent at the outer shoulder edge. */
      let tx = na.x - na.rx * SHOULDER_OUTER - (nb.x - nb.rx * SHOULDER_OUTER);
      let tz = na.z - na.rz * SHOULDER_OUTER - (nb.z - nb.rz * SHOULDER_OUTER);
      let len = Math.hypot(tx, tz) || 1;
      sNrm.setXYZ(i * 6 + 4, -tz / len, 0, tx / len);
      tx = na.x + na.rx * SHOULDER_OUTER - (nb.x + nb.rx * SHOULDER_OUTER);
      tz = na.z + na.rz * SHOULDER_OUTER - (nb.z + nb.rz * SHOULDER_OUTER);
      len = Math.hypot(tx, tz) || 1;
      sNrm.setXYZ(i * 6 + 5, tz / len, 0, -tx / len);
    }
    sPos.needsUpdate = true;
    sNrm.needsUpdate = true;
    sUv.needsUpdate = true;
    shoulderGeo.computeBoundingSphere();

    // --- bridge deck: concrete fascia + underside --------------------------
    // Buried beneath the verge when grounded; rises smoothly with the ramps
    // into a thick concrete box girder under the elevated pavement.
    const bridgeGeo = slot.bridge.geometry;
    const bPos = bridgeGeo.getAttribute('position') as THREE.BufferAttribute;
    const bNrm = bridgeGeo.getAttribute('normal') as THREE.BufferAttribute;
    const bUv = bridgeGeo.getAttribute('uv') as THREE.BufferAttribute;
    for (let i = 0; i < roadRows; i++) {
      const s = startS + i * STEP;
      this.sampleAt(s, smp);
      const lift = bridgeLift(s);
      const emerge = smoothstep(0, 0.6, lift);
      const topY = smp.y + lift + SHOULDER_LIFT - 0.004 - (1 - emerge) * 1.1;
      const botY = topY - BRIDGE_DEPTH;
      const base = i * 6;
      const write = (off: number, lat: number, yy: number): void => {
        bPos.setXYZ(off, smp.x + smp.rx * lat, yy, smp.z + smp.rz * lat);
        bUv.setXY(off, lat / 4, s / 6);
      };
      write(base, -BRIDGE_HALF_SPAN, topY);
      write(base + 1, -BRIDGE_HALF_SPAN, botY);
      write(base + 2, -BRIDGE_HALF_SPAN, botY);
      write(base + 3, BRIDGE_HALF_SPAN, botY);
      write(base + 4, BRIDGE_HALF_SPAN, botY);
      write(base + 5, BRIDGE_HALF_SPAN, topY);

      this.sampleAt(s - STEP, nb);
      this.sampleAt(s + STEP, na);
      let tx = na.x - na.rx * BRIDGE_HALF_SPAN - (nb.x - nb.rx * BRIDGE_HALF_SPAN);
      let tz = na.z - na.rz * BRIDGE_HALF_SPAN - (nb.z - nb.rz * BRIDGE_HALF_SPAN);
      let len = Math.hypot(tx, tz) || 1;
      const nlX = -tz / len;
      const nlZ = tx / len;
      tx = na.x + na.rx * BRIDGE_HALF_SPAN - (nb.x + nb.rx * BRIDGE_HALF_SPAN);
      tz = na.z + na.rz * BRIDGE_HALF_SPAN - (nb.z + nb.rz * BRIDGE_HALF_SPAN);
      len = Math.hypot(tx, tz) || 1;
      const nrX = tz / len;
      const nrZ = -tx / len;
      const yb0 = nb.y + bridgeLift(s - STEP) + SHOULDER_LIFT - 0.004 -
        (1 - smoothstep(0, 0.6, bridgeLift(s - STEP))) * 1.1 - BRIDGE_DEPTH;
      const yb1 = na.y + bridgeLift(s + STEP) + SHOULDER_LIFT - 0.004 -
        (1 - smoothstep(0, 0.6, bridgeLift(s + STEP))) * 1.1 - BRIDGE_DEPTH;
      const tbx = na.x - nb.x;
      const tby = yb1 - yb0;
      const tbz = na.z - nb.z;
      let nbX = -smp.rz * tby;
      let nbY = smp.rz * tbx - smp.rx * tbz;
      let nbZ = smp.rx * tby;
      const blen = Math.hypot(nbX, nbY, nbZ) || 1;
      nbX /= blen;
      nbY /= blen;
      nbZ /= blen;
      bNrm.setXYZ(base, nlX, 0, nlZ);
      bNrm.setXYZ(base + 1, nlX, 0, nlZ);
      bNrm.setXYZ(base + 2, nbX, nbY, nbZ);
      bNrm.setXYZ(base + 3, nbX, nbY, nbZ);
      bNrm.setXYZ(base + 4, nrX, 0, nrZ);
      bNrm.setXYZ(base + 5, nrX, 0, nrZ);
    }
    bPos.needsUpdate = true;
    bNrm.needsUpdate = true;
    bUv.needsUpdate = true;
    bridgeGeo.computeBoundingSphere();

    // RC-03 painted approach-chevron bands (merged decal mesh, same phase).
    this.buildChunkDecals(slot, chunk);
  }

  /**
   * RC-03 warning dressing: merge painted approach-chevron bands (80 m and
   * 30 m before every jump-grade feature) into this chunk's decal mesh.
   * Non-solid quads sitting just above the asphalt with polygon offset.
   * Placement is a pure function of the seeded deck; chunks without a band
   * hide the mesh. Allocation-free apart from the fixed reusable buffers.
   */
  private buildChunkDecals(slot: StripSlot, chunk: number): void {
    const geo = slot.decals.geometry;
    const posAttr = geo.getAttribute('position') as THREE.BufferAttribute;
    const arr = posAttr.array as Float32Array;
    const startS = chunk * CHUNK_LEN;
    const endS = startS + CHUNK_LEN;
    let verts = 0;

    const writeVertex = (sArc: number, lat: number): void => {
      if (verts >= DECAL_CAP_VERTS) return;
      this.sampleAt(sArc, this.sampleOut2);
      const p = this.sampleOut2;
      const y = p.y + bridgeLift(sArc) + this.deckLift(sArc) + ROAD_LIFT + 0.035;
      const i3 = verts * 3;
      arr[i3] = p.x + p.rx * lat;
      arr[i3 + 1] = y;
      arr[i3 + 2] = p.z + p.rz * lat;
      verts++;
    };

    const addQuad = (
      s0: number, l0: number,
      s1: number, l1: number,
      s2: number, l2: number,
      s3: number, l3: number,
    ): void => {
      if (verts + 6 > DECAL_CAP_VERTS) return;
      writeVertex(s0, l0);
      writeVertex(s1, l1);
      writeVertex(s2, l2);
      writeVertex(s0, l0);
      writeVertex(s2, l2);
      writeVertex(s3, l3);
    };

    const addChevron = (bandS: number, laneLat: number, dirSign: 1 | -1): void => {
      const apexU = CHEVRON_APEX_U * dirSign;
      const tailU = CHEVRON_TAIL_U * dirSign;
      for (const tailV of [-CHEVRON_TAIL_V, CHEVRON_TAIL_V]) {
        const du = tailU - apexU;
        const dv = tailV;
        const len = Math.hypot(du, dv) || 1;
        const pu = (-dv / len) * CHEVRON_HALF_WIDTH;
        const pv = (du / len) * CHEVRON_HALF_WIDTH;
        addQuad(
          bandS + apexU + pu, laneLat + pv,
          bandS + tailU + pu, laneLat + tailV + pv,
          bandS + tailU - pu, laneLat + tailV - pv,
          bandS + apexU - pu, laneLat - pv,
        );
      }
    };

    const cycleLo = Math.floor((startS - 90) / ENDLESS_DECK_PERIOD_M);
    const cycleHi = Math.floor((endS + 1) / ENDLESS_DECK_PERIOD_M);
    for (let c = cycleLo; c <= cycleHi; c++) {
      const features = endlessDeck.cycleFeatures(c);
      for (let fi = 0; fi < features.length; fi++) {
        const f = features[fi];
        if (f.kind !== 'crest' && f.kind !== 'tabletop') continue;
        for (let bi = 0; bi < CHEVRON_BANDS.length; bi++) {
          const bandS = f.start - CHEVRON_BANDS[bi];
          if (bandS < startS || bandS >= endS) continue;
          for (let li = 0; li < LANES.length; li++) {
            const lat = LANES[li];
            addChevron(bandS, lat, 1);
            addChevron(bandS, -lat, -1);
          }
        }
      }
    }

    posAttr.needsUpdate = true;
    geo.setDrawRange(0, verts);
    slot.decals.visible = verts > 0;
  }

  /** Chunk phase 2: bridge piers, lamp masts and highway signs. */
  private buildChunkStructures(slot: StripSlot, chunk: number): void {
    const startS = chunk * CHUNK_LEN;
    const smp = this.sampleOut;

    // --- bridge piers: twin columns + cap beam every 34 m ----------------
    let pierCount = 0;
    const pierFirst = Math.ceil((startS - 20) / PIER_SPACING) * PIER_SPACING + 20;
    for (
      let s = pierFirst;
      s < startS + CHUNK_LEN - 2 && pierCount <= PIER_CAPACITY - 3;
      s += PIER_SPACING
    ) {
      if (s < startS) continue;
      const lift = bridgeLift(s);
      if (lift < 0.9) continue;
      this.sampleAt(s, smp);
      const topY = smp.y + lift + 0.02;
      const botY = topY - BRIDGE_DEPTH;
      const capH = 1.0;
      this.quatScratch.setFromAxisAngle(this.pointScratch.set(0, 1, 0), smp.heading);
      this.matrixScratch.compose(
        this.posScratch.set(smp.x, botY - capH * 0.5, smp.z),
        this.quatScratch,
        this.scaleScratch.set(14.4, capH, 2.1),
      );
      slot.piers.setMatrixAt(pierCount++, this.matrixScratch);
      pushBoxCollider(
        slot.propColliders,
        smp.x,
        botY - capH,
        smp.z,
        1.05,
        7.2,
        smp.heading,
        capH,
        'building',
        'pier',
        `pier-cap-${s}`,
      );
      for (const side of [-1, 1]) {
        const lat = side * 5.4;
        const cx = smp.x + smp.rx * lat;
        const cz = smp.z + smp.rz * lat;
        const groundY = this.stripHeight(smp, lat, cx, cz);
        const topCol = botY - capH;
        const height = topCol - groundY;
        if (height < 0.6) continue;
        this.matrixScratch.compose(
          this.posScratch.set(cx, groundY + height * 0.5, cz),
          this.quatScratch,
          this.scaleScratch.set(1.7, height, 1.9),
        );
        slot.piers.setMatrixAt(pierCount++, this.matrixScratch);
        pushBoxCollider(
          slot.propColliders,
          cx,
          groundY,
          cz,
          0.95,
          0.85,
          smp.heading,
          height,
          'building',
          'pier',
          `pier-col-${s}-${side < 0 ? 'l' : 'r'}`,
        );
      }
    }
    slot.piers.count = pierCount;
    slot.piers.instanceMatrix.needsUpdate = true;

    // --- lamp masts along both verges -------------------------------------
    let lampCount = 0;
    for (const side of [-1, 1]) {
      const offset = side > 0 ? 22 : 54;
      let s = Math.ceil((startS - offset) / LAMP_SPACING) * LAMP_SPACING + offset;
      if (s < startS) s += LAMP_SPACING;
      for (; s < startS + CHUNK_LEN && lampCount < LAMP_CAPACITY; s += LAMP_SPACING) {
        this.sampleAt(s, smp);
        const lift = bridgeLift(s);
        const onBridge = lift > 0.45;
        const lat = side * (SHOULDER_OUTER + (onBridge ? 0.45 : 2.6));
        const x = smp.x + smp.rx * lat;
        const z = smp.z + smp.rz * lat;
        const baseY = onBridge
          ? smp.y + lift + SHOULDER_LIFT - 0.004
          : this.stripHeight(smp, lat, x, z);
        const yaw = smp.heading + (side > 0 ? Math.PI : 0);
        this.quatScratch.setFromAxisAngle(this.pointScratch.set(0, 1, 0), yaw);
        this.matrixScratch.compose(
          this.posScratch.set(x, baseY, z),
          this.quatScratch,
          this.scaleScratch.set(1, 1, 1),
        );
        slot.lampPosts.setMatrixAt(lampCount, this.matrixScratch);
        slot.lampHeads.setMatrixAt(lampCount, this.matrixScratch);
        lampCount++;
        pushCircleCollider(
          slot.propColliders,
          x,
          baseY,
          z,
          LAMP_COLLIDER_RADIUS,
          LAMP_COLLIDER_HEIGHT,
          'pole',
          'pole',
          `lamp-${Math.round(s)}-${side < 0 ? 'l' : 'r'}`,
        );
      }
    }
    slot.lampPosts.count = lampCount;
    slot.lampHeads.count = lampCount;
    slot.lampPosts.instanceMatrix.needsUpdate = true;
    slot.lampHeads.instanceMatrix.needsUpdate = true;

    // --- highway signs (green boards on twin posts) -----------------------
    let signCount = 0;
    const signFirst = Math.ceil((startS - 40) / SIGN_SPACING) * SIGN_SPACING + 40;
    for (let s = signFirst; s < startS + CHUNK_LEN && signCount < SIGN_CAPACITY; s += SIGN_SPACING) {
      if (s < startS || bridgeLift(s) > 0.05) continue;
      const ordinal = Math.round((s - 40) / SIGN_SPACING);
      const side = ordinal % 2 === 0 ? -1 : 1;
      this.sampleAt(s, smp);
      const lat = side * (SHOULDER_OUTER + 3.1);
      const x = smp.x + smp.rx * lat;
      const z = smp.z + smp.rz * lat;
      const groundY = this.stripHeight(smp, lat, x, z);
      this.quatScratch.setFromAxisAngle(
        this.pointScratch.set(0, 1, 0),
        smp.heading + (side > 0 ? Math.PI : 0),
      );
      this.matrixScratch.compose(
        this.posScratch.set(x, groundY, z),
        this.quatScratch,
        this.scaleScratch.set(1, 1, 1),
      );
      slot.signs.setMatrixAt(signCount++, this.matrixScratch);
      const signYaw = smp.heading + (side > 0 ? Math.PI : 0);
      const postCos = Math.cos(signYaw);
      const postSin = Math.sin(signYaw);
      for (const lx of [-0.95, 0.95]) {
        pushCircleCollider(
          slot.propColliders,
          x + lx * postCos,
          groundY,
          z - lx * postSin,
          SIGN_POST_RADIUS,
          SIGN_POST_HEIGHT,
          'pole',
          'pole',
          `sign-post-${Math.round(s)}-${lx < 0 ? 'a' : 'b'}`,
        );
      }
    }
    slot.signs.count = signCount;
    slot.signs.instanceMatrix.needsUpdate = true;

    this.buildChunkJumpSigns(slot, chunk);
  }

  /**
   * RC-03 roadside jump-warning signs: one yellow chevron board on each
   * shoulder ~45 m before every jump-grade feature, outside the guardrail
   * (non-solid). Deterministic from the deck; instances are merged into the
   * chunk's instanced mesh.
   */
  private buildChunkJumpSigns(slot: StripSlot, chunk: number): void {
    const startS = chunk * CHUNK_LEN;
    const endS = startS + CHUNK_LEN;
    const smp = this.sampleOut;
    let count = 0;
    const cycleLo = Math.floor((startS - 90) / ENDLESS_DECK_PERIOD_M);
    const cycleHi = Math.floor((endS + 1) / ENDLESS_DECK_PERIOD_M);
    for (let c = cycleLo; c <= cycleHi && count < JUMP_SIGN_CAPACITY - 1; c++) {
      const features = endlessDeck.cycleFeatures(c);
      for (let fi = 0; fi < features.length; fi++) {
        const f = features[fi];
        if (f.kind !== 'crest' && f.kind !== 'tabletop') continue;
        const sSign = f.start - JUMP_SIGN_OFFSET_M;
        if (sSign < startS || sSign >= endS) continue;
        for (const side of [-1, 1]) {
          if (count >= JUMP_SIGN_CAPACITY) break;
          this.sampleAt(sSign, smp);
          const lat = side * (SHOULDER_OUTER + 2.6);
          const x = smp.x + smp.rx * lat;
          const z = smp.z + smp.rz * lat;
          const groundY = this.stripHeight(smp, lat, x, z);
          const yaw = smp.heading + (side > 0 ? Math.PI : 0);
          this.quatScratch.setFromAxisAngle(this.pointScratch.set(0, 1, 0), yaw);
          this.matrixScratch.compose(
            this.posScratch.set(x, groundY, z),
            this.quatScratch,
            this.scaleScratch.set(1, 1, 1),
          );
          slot.jumpSigns.setMatrixAt(count++, this.matrixScratch);
        }
      }
    }
    slot.jumpSigns.count = count;
    slot.jumpSigns.instanceMatrix.needsUpdate = true;
  }

  /** Chunk phase 3: guardrail ribbons, posts and thin rail capsule colliders. */
  private buildChunkRails(slot: StripSlot, chunk: number): void {
    const startS = chunk * CHUNK_LEN;
    const smp = this.sampleOut;
    const nb = this.neighborBehind;
    const na = this.neighborAhead;
    const roadRows = Math.round(CHUNK_LEN / STEP) + 1;
    slot.railActive = true;
    slot.rail.visible = true;
    slot.posts.visible = true;
    const railGeo = slot.rail.geometry;
    const railPos = railGeo.getAttribute('position') as THREE.BufferAttribute;
    const railNrm = railGeo.getAttribute('normal') as THREE.BufferAttribute;
    const off = SHOULDER_OUTER + 0.16;
    for (let i = 0; i < roadRows; i++) {
      const s = startS + i * STEP;
      this.sampleAt(s, smp);
      const lift = bridgeLift(s) + this.deckLift(s);
      for (let k = 0; k < 4; k++) {
        const side = k < 2 ? -1 : 1;
        const top = k % 2 === 1;
        const lat = side * off;
        const idx = i * 4 + k;
        railPos.setXYZ(
          idx,
          smp.x + smp.rx * lat,
          smp.y + lift + (top ? 0.84 : 0.46),
          smp.z + smp.rz * lat,
        );
      }
      this.sampleAt(s - STEP, nb);
      this.sampleAt(s + STEP, na);
      let tx = na.x - na.rx * off - (nb.x - nb.rx * off);
      let tz = na.z - na.rz * off - (nb.z - nb.rz * off);
      let len = Math.hypot(tx, tz) || 1;
      railNrm.setXYZ(i * 4, -tz / len, 0, tx / len);
      railNrm.setXYZ(i * 4 + 1, -tz / len, 0, tx / len);
      tx = na.x + na.rx * off - (nb.x + nb.rx * off);
      tz = na.z + na.rz * off - (nb.z + nb.rz * off);
      len = Math.hypot(tx, tz) || 1;
      railNrm.setXYZ(i * 4 + 2, tz / len, 0, -tx / len);
      railNrm.setXYZ(i * 4 + 3, tz / len, 0, -tx / len);
    }
    railPos.needsUpdate = true;
    railNrm.needsUpdate = true;
    railGeo.computeBoundingSphere();

    let postCount = 0;
    for (let side = -1; side <= 1; side += 2) {
      for (
        let s = startS + 6;
        s < startS + CHUNK_LEN && postCount < slot.posts.instanceMatrix.count;
        s += RAIL_POST_SPACING
      ) {
        this.sampleAt(s, smp);
        const lat = side * off;
        const x = smp.x + smp.rx * lat;
        const z = smp.z + smp.rz * lat;
        this.quatScratch.setFromAxisAngle(this.pointScratch.set(0, 1, 0), smp.heading);
        this.matrixScratch.compose(
          this.posScratch.set(x, smp.y + bridgeLift(s) + this.deckLift(s) + 0.37, z),
          this.quatScratch,
          this.scaleScratch.set(1, 1, 1),
        );
        slot.posts.setMatrixAt(postCount++, this.matrixScratch);
      }
    }
    slot.posts.count = postCount;
    slot.posts.instanceMatrix.needsUpdate = true;

    /* Thin capsules following the visible rail polyline vertex-for-vertex
       (3 m segments). Inner face sits 0.05 m inside the rail line; the
       vertical span [base+0.40, base+0.90] matches the visible beam. */
    for (let side = -1; side <= 1; side += 2) {
      const vertexBase = side < 0 ? 0 : 2;
      for (let i = 0; i < roadRows - 1; i++) {
        const ia = i * 4 + vertexBase;
        const ib = (i + 1) * 4 + vertexBase;
        const ax = railPos.getX(ia);
        const az = railPos.getZ(ia);
        const bx = railPos.getX(ib);
        const bz = railPos.getZ(ib);
        const ya = railPos.getY(ia) - 0.46;
        const yb = railPos.getY(ib) - 0.46;
        const lo = (ya < yb ? ya : yb) + 0.4;
        const hi = (ya > yb ? ya : yb) + 0.9;
        pushCapsuleCollider(
          slot.railColliders,
          ax,
          az,
          bx,
          bz,
          RAIL_TUBE,
          lo,
          hi,
          'pole',
          'rail',
          `rail-${chunk}-${side < 0 ? 'l' : 'r'}-${i}`,
        );
      }
    }
  }

  /** Chunk phase 4: trees and bushes. */
  private buildChunkScenery(slot: StripSlot, chunk: number): void {
    const centerS = chunk * CHUNK_LEN + CHUNK_LEN * 0.5;
    sampleEndlessFullWeights(centerS, this.envScratchWeights);
    const treeFactor = envScatterWeight(this.envScratchWeights, TREE_SCATTER_FACTOR);
    const bushFactor = envScatterWeight(this.envScratchWeights, BUSH_SCATTER_FACTOR);
    slot.trees.count = this.placeInstances(
      slot.trees,
      chunk,
      envScatterCap('trees', this.quality),
      23,
      290,
      slot.trees.instanceMatrix.count,
      slot.propColliders,
      treeFactor,
    );
    slot.bushes.count = this.placeInstances(
      slot.bushes,
      chunk,
      envScatterCap('bushes', this.quality),
      14.5,
      210,
      slot.bushes.instanceMatrix.count,
      undefined,
      bushFactor,
    );
    this.buildChunkCity(slot, chunk);
    this.buildChunkEnvProps(slot, chunk);
  }

  /** SO-01: deterministic city buildings behind the guardrails (no road intrusion). */
  private buildChunkCity(slot: StripSlot, chunk: number): void {
    const smp = this.sampleOut;
    const centerS = chunk * CHUNK_LEN + CHUNK_LEN * 0.5;
    sampleEndlessFullWeights(centerS, this.envScratchWeights);
    const city = this.envScratchWeights.w[envIndex('city')] ?? 0;

    const cap = slot.cityBuildings.instanceMatrix.count;
    let placed = 0;
    if (city <= 0.001) {
      slot.cityBuildings.count = 0;
      slot.cityBuildings.instanceMatrix.needsUpdate = true;
      return;
    }
    // Density ramps with blend; capped for perf and low-quality tier.
    const qualityCap = envScatterCap('city', this.quality);
    const maxBuildings = Math.min(cap, qualityCap, 4 + Math.floor(city * 12));
    for (let i = 0; i < maxBuildings; i++) {
      const r0 = hash3(chunk, i, 31);
      const r1 = hash3(chunk, i, 32);
      const r2 = hash3(chunk, i, 33);
      const r3 = hash3(chunk, i, 34);
      const r4 = hash3(chunk, i, 35);
      // Keep some sparse buildings during blend for gradual transition.
      if (r0 > 0.25 + city * 0.85) continue;
      const s = chunk * CHUNK_LEN + r1 * CHUNK_LEN;
      this.sampleAt(s, smp);
      const side = r2 < 0.5 ? -1 : 1;
      // Behind guardrail/shoulder; never in corridor.
      const lateral = side * lerp(24, 118, r3);
      const x = smp.x + smp.rx * lateral;
      const z = smp.z + smp.rz * lateral;
      const y = this.stripHeight(smp, lateral, x, z);
      const w = lerp(8, 18, r4);
      const d = lerp(8, 16, hash3(chunk, i, 36));
      const h = lerp(10, 24 + city * 34, hash3(chunk, i, 37));
      const yaw = smp.heading + (hash3(chunk, i, 38) - 0.5) * 0.35;
      // Safety: never intrude into drivable corridor / shoulder clear zone.
      if (Math.abs(lateral) < ROAD_HALF + 5 + Math.max(w, d) * 0.5) continue;
      this.quatScratch.setFromAxisAngle(this.pointScratch.set(0, 1, 0), yaw);
      this.matrixScratch.compose(
        this.posScratch.set(x, y, z),
        this.quatScratch,
        this.scaleScratch.set(w, h, d),
      );
      slot.cityBuildings.setMatrixAt(placed, this.matrixScratch);

      // Solid collider matched to the same transform (OBB footprint, full height).
      pushBoxCollider(
        slot.propColliders,
        x,
        y,
        z,
        d * 0.5,
        w * 0.5,
        yaw,
        h,
        'building',
        'building',
        `endless-city-${chunk}-${placed}-${side < 0 ? 'l' : 'r'}`,
      );
      placed++;
      if (placed >= cap) break;
    }
    slot.cityBuildings.count = placed;
    slot.cityBuildings.instanceMatrix.needsUpdate = true;
  }

  /**
   * SO-02: themed environment prop families per chunk, weighted by the
   * active mix at the chunk centre:
   * - houses/barns/cabins/huts/adobe blocks (themed buildings, OBB collider)
   * - desert cacti and coast palms (solid trunks, circle collider)
   * Counts follow ENDLESS_DRESSING budgets × weight × quality density scale,
   * capped per slot; all transforms are deterministic (hash3 of chunk/seed).
   */
  private buildChunkEnvProps(slot: StripSlot, chunk: number): void {
    const smp = this.sampleOut;
    const centerS = chunk * CHUNK_LEN + CHUNK_LEN * 0.5;
    sampleEndlessFullWeights(centerS, this.envScratchWeights);
    const w = this.envScratchWeights;
    const houseCap = Math.min(slot.envHouses.instanceMatrix.count, envDressingCap(ENV_PROP_CAP, this.quality));
    const cactusCap = Math.min(slot.envCacti.instanceMatrix.count, envDressingCap(ENV_PROP_CAP, this.quality));
    const palmCap = Math.min(slot.envPalms.instanceMatrix.count, envDressingCap(ENV_PROP_CAP, this.quality));
    let houses = 0;
    let cacti = 0;
    let palms = 0;

    for (let ei = 0; ei < ENVIRONMENT_IDS.length; ei++) {
      const env = ENVIRONMENT_IDS[ei];
      const ew = w.w[ei] ?? 0;
      if (ew <= 0.02) continue;
      const seedBase = chunk * 8191 + ei * 997;

      // --- themed buildings (suburbs, forest cabins, mountains, coast, desert, farmland)
      const style = ENV_HOUSE_STYLE[env];
      if (style) {
        const target = envDressingExpected(env, 'props', ew, this.quality, style.share);
        const want = seededCount(target, hash3(chunk, ei + 1201, 17));
        for (let i = 0; i < want && houses < houseCap; i++) {
          const seed = seedBase + i;
          const s = chunk * CHUNK_LEN + hash3(seed, 1, 201) * CHUNK_LEN;
          this.sampleAt(s, smp);
          const side = hash3(seed, 2, 202) < 0.5 ? -1 : 1;
          const lat = side * lerp(style.minLat, style.maxLat, hash3(seed, 3, 203));
          const width = lerp(style.width[0], style.width[1], hash3(seed, 4, 204));
          const depth = lerp(style.depth[0], style.depth[1], hash3(seed, 5, 205));
          // Gallery safety: never intrude into the drivable corridor/shoulder.
          if (Math.abs(lat) < ROAD_HALF + 6 + Math.max(width, depth) * 0.5) continue;
          const height = lerp(style.height[0], style.height[1], hash3(seed, 6, 206));
          const x = smp.x + smp.rx * lat;
          const z = smp.z + smp.rz * lat;
          const y = this.stripHeight(smp, lat, x, z);
          const yaw = smp.heading + (hash3(seed, 7, 207) - 0.5) * 0.5;
          this.quatScratch.setFromAxisAngle(this.pointScratch.set(0, 1, 0), yaw);
          this.matrixScratch.compose(
            this.posScratch.set(x, y, z),
            this.quatScratch,
            this.scaleScratch.set(width, height / HOUSE_UNIT_HEIGHT, depth),
          );
          slot.envHouses.setMatrixAt(houses, this.matrixScratch);
          this.colorScratch.setHex(style.colors[Math.min(style.colors.length - 1, Math.floor(hash3(seed, 8, 208) * style.colors.length))]);
          slot.envHouses.setColorAt(houses, this.colorScratch);
          pushBoxCollider(
            slot.propColliders,
            x,
            y,
            z,
            depth * 0.5,
            width * 0.5,
            yaw,
            height,
            'building',
            'building',
            `endless-envhouse-${env}-${chunk}-${houses}-${side < 0 ? 'l' : 'r'}`,
          );
          houses++;
        }
      }

      // --- desert cacti (foliage budget)
      if (env === 'desert') {
        const target = envDressingExpected('desert', 'foliage', ew, this.quality, 1);
        const want = seededCount(target, hash3(chunk, 1321, 18));
        for (let i = 0; i < want && cacti < cactusCap; i++) {
          const seed = seedBase * 3 + i;
          const s = chunk * CHUNK_LEN + hash3(seed, 1, 211) * CHUNK_LEN;
          this.sampleAt(s, smp);
          const side = hash3(seed, 2, 212) < 0.5 ? -1 : 1;
          const lat = side * lerp(17, 108, hash3(seed, 3, 213));
          if (Math.abs(lat) < ROAD_HALF + 4) continue;
          const x = smp.x + smp.rx * lat;
          const z = smp.z + smp.rz * lat;
          const y = this.stripHeight(smp, lat, x, z);
          const height = lerp(1.6, 4.2, hash3(seed, 4, 214));
          const width = lerp(0.75, 1.25, hash3(seed, 5, 215));
          const yaw = hash3(seed, 6, 216) * Math.PI * 2;
          this.quatScratch.setFromAxisAngle(this.pointScratch.set(0, 1, 0), yaw);
          this.matrixScratch.compose(
            this.posScratch.set(x, y, z),
            this.quatScratch,
            this.scaleScratch.set(width, height, width),
          );
          slot.envCacti.setMatrixAt(cacti, this.matrixScratch);
          this.colorScratch.setHex(ENV_CACTUS_COLORS[Math.min(ENV_CACTUS_COLORS.length - 1, Math.floor(hash3(seed, 7, 217) * ENV_CACTUS_COLORS.length))]);
          slot.envCacti.setColorAt(cacti, this.colorScratch);
          pushCircleCollider(
            slot.propColliders,
            x,
            y,
            z,
            0.2 * width + 0.05,
            height,
            'tree',
            'tree',
            `endless-cactus-${chunk}-${cacti}`,
          );
          cacti++;
        }
      }

      // --- coast palms (foliage budget)
      if (env === 'coast') {
        const target = envDressingExpected('coast', 'foliage', ew, this.quality, 1);
        const want = seededCount(target, hash3(chunk, 1331, 19));
        for (let i = 0; i < want && palms < palmCap; i++) {
          const seed = seedBase * 5 + i;
          const s = chunk * CHUNK_LEN + hash3(seed, 1, 221) * CHUNK_LEN;
          this.sampleAt(s, smp);
          const side = hash3(seed, 2, 222) < 0.5 ? -1 : 1;
          const lat = side * lerp(15, 102, hash3(seed, 3, 223));
          if (Math.abs(lat) < ROAD_HALF + 4) continue;
          const x = smp.x + smp.rx * lat;
          const z = smp.z + smp.rz * lat;
          const y = this.stripHeight(smp, lat, x, z);
          const height = lerp(4.5, 8.2, hash3(seed, 4, 224));
          const width = lerp(0.85, 1.3, hash3(seed, 5, 225));
          const yaw = hash3(seed, 6, 226) * Math.PI * 2;
          this.quatScratch.setFromAxisAngle(this.pointScratch.set(0, 1, 0), yaw);
          this.matrixScratch.compose(
            this.posScratch.set(x, y, z),
            this.quatScratch,
            this.scaleScratch.set(width, height, width),
          );
          slot.envPalms.setMatrixAt(palms, this.matrixScratch);
          this.colorScratch.setHex(ENV_PALM_COLORS[Math.min(ENV_PALM_COLORS.length - 1, Math.floor(hash3(seed, 7, 227) * ENV_PALM_COLORS.length))]);
          slot.envPalms.setColorAt(palms, this.colorScratch);
          pushCircleCollider(
            slot.propColliders,
            x,
            y,
            z,
            0.14 * width + 0.05,
            height,
            'tree',
            'tree',
            `endless-palm-${chunk}-${palms}`,
          );
          palms++;
        }
      }
    }

    slot.envHouses.count = houses;
    slot.envHouses.visible = houses > 0;
    slot.envHouses.instanceMatrix.needsUpdate = true;
    if (houses > 0) slot.envHouses.instanceColor!.needsUpdate = true;
    slot.envCacti.count = cacti;
    slot.envCacti.visible = cacti > 0;
    slot.envCacti.instanceMatrix.needsUpdate = true;
    if (cacti > 0) slot.envCacti.instanceColor!.needsUpdate = true;
    slot.envPalms.count = palms;
    slot.envPalms.visible = palms > 0;
    slot.envPalms.instanceMatrix.needsUpdate = true;
    if (palms > 0) slot.envPalms.instanceColor!.needsUpdate = true;
  }

  /** Recompute a strip slot's collider AABB for query early-out. */
  private updateSlotBounds(slot: StripSlot): void {
    const b: Bounds2D = this.boundsScratch;
    for (let pass = 0; pass < 2; pass++) {
      const list = pass === 0 ? slot.railColliders : slot.propColliders;
      for (let i = 0; i < list.length; i++) {
        colliderBounds(list[i], b);
        if (b.minX < slot.minX) slot.minX = b.minX;
        if (b.maxX > slot.maxX) slot.maxX = b.maxX;
        if (b.minZ < slot.minZ) slot.minZ = b.minZ;
        if (b.maxZ > slot.maxZ) slot.maxZ = b.maxZ;
      }
    }
  }

  private stripHeight(smp: SampleOut, lat: number, x: number, z: number): number {
    const d = Math.abs(lat);
    const base = landHeight(x, z);
    const w = d <= FLAT_DIST ? 1 : 1 - smoothstep(FLAT_DIST, FLAT_DIST + BLEND, d);
    let h = base + (smp.y - base) * w;
    h -= bridgeDip(smp.s, d);
    /* RC-03 embankment fill: the merged terrain strip rises with the deck
       feature under the road/shoulder and slopes back to the natural verge. */
    h += this.featureFill(this.deckLift(smp.s), d);
    if (d <= ROAD_HALF + 0.9) {
      h -= 0.11 * (1 - smoothstep(ROAD_HALF, ROAD_HALF + 0.9, d));
    }
    return h;
  }

  private terrainColor(
    x: number,
    z: number,
    y: number,
    d: number,
    normalY: number,
    attr: THREE.BufferAttribute,
    index: number,
  ): void {
    const n = valueNoise(x * 0.055 + 3.1, z * 0.055 - 7.4);
    const macro = valueNoise(x * 0.006 - 2.2, z * 0.006 + 4.8);
    const c = this.envPaletteColors;
    this.colorScratch.copy(c.grassDark).lerp(c.grassLight, clamp(0.3 + n * 0.7, 0, 1));
    if (macro > 0.58) {
      this.colorScratch.lerp(c.grassDry, (macro - 0.58) * 1.6);
    }
    if (d < 24) {
      const t = 1 - smoothstep(12, 24, d);
      this.colorScratch.lerp(c.dirt, t * 0.7);
      if (d < 14) this.colorScratch.lerp(c.dirtLight, 0.35);
    }
    const rock = clamp((0.9 - normalY) / 0.32, 0, 1);
    if (rock > 0) {
      this.colorScratch.lerp(c.rockDark, rock * 0.85);
      this.colorScratch.lerp(c.rockLight, rock * 0.25);
    }
    if (y > 52) {
      this.colorScratch.lerp(c.rockDark, smoothstep(52, 68, y) * 0.8);
    }
    if (y > 72) {
      this.colorScratch.lerp(SNOW, smoothstep(72, 86, y) * 0.75);
    }
    attr.setXYZ(index, this.colorScratch.r, this.colorScratch.g, this.colorScratch.b);
  }

  private placeInstances(
    mesh: THREE.InstancedMesh,
    chunk: number,
    count: number,
    minLat: number,
    maxLat: number,
    capacity: number,
    treeColliders?: Collider[],
    acceptDensity = 1,
  ): number {
    const smp = this.sampleOut;
    const limit = Math.min(count, capacity);
    let placed = 0;
    // SO-02: environment-weighted density (forest full, desert sparse), with
    // `count` already capped by the low/high quality scatter budget.
    for (let i = 0; i < limit; i++) {
      if (hash3(chunk, i, 9) > acceptDensity) continue;
      const r0 = hash3(chunk, i, 1);
      const r1 = hash3(chunk, i, 2);
      const r2 = hash3(chunk, i, 3);
      const r3 = hash3(chunk, i, 4);
      const s = chunk * CHUNK_LEN + r0 * CHUNK_LEN;
      this.sampleAt(s, smp);
      const side = r1 < 0.5 ? -1 : 1;
      const lat = side * lerp(minLat, maxLat, r2 * r2);
      const x = smp.x + smp.rx * lat;
      const z = smp.z + smp.rz * lat;
      const y = this.stripHeight(smp, lat, x, z);
      const scale = lerp(0.72, 1.6, r3);
      const yaw = r0 * Math.PI * 2;
      this.quatScratch.setFromAxisAngle(this.pointScratch.set(0, 1, 0), yaw);
      this.matrixScratch.compose(
        this.posScratch.set(x, y, z),
        this.quatScratch,
        this.scaleScratch.set(scale, scale, scale),
      );
      mesh.setMatrixAt(placed++, this.matrixScratch);
      if (treeColliders) {
        /* Trunk-only collider: 0.28 m base radius + 5 cm skin, full height. */
        pushCircleCollider(
          treeColliders,
          x,
          y,
          z,
          TREE_TRUNK_BASE_RADIUS * scale + 0.05,
          TREE_SCENERY_TOP * scale,
          'tree',
          'tree',
          `endless-tree-${chunk}-${placed}`,
        );
      }
    }
    mesh.instanceMatrix.needsUpdate = true;
    return placed;
  }

  // -------------------------------------------------------------- outer ring

  private buildTilePool(): void {
    const rows = TILE_SEGMENTS + 1;
    for (let i = 0; i < TILE_POOL + TILE_SPARES; i++) {
      const geo = new THREE.BufferGeometry();
      const pos = new Float32Array(rows * rows * 3);
      const col = new Float32Array(rows * rows * 3);
      const uv = new Float32Array(rows * rows * 2);
      const idx: number[] = [];
      for (let r = 0; r < TILE_SEGMENTS; r++) {
        for (let c = 0; c < TILE_SEGMENTS; c++) {
          const a = r * rows + c;
          const b = a + 1;
          const d = a + rows;
          const e = d + 1;
          idx.push(a, d, b, b, d, e);
        }
      }
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
      geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
      geo.setIndex(idx);
      const mesh = new THREE.Mesh(geo, this.groundMat);
      mesh.name = 'endless-outer-terrain';
      mesh.receiveShadow = true;
      mesh.castShadow = false;
      mesh.matrixAutoUpdate = false;
      mesh.visible = false;
      mesh.updateMatrix();
      this.group.add(mesh);
      const slot: TileSlot = { key: '', mesh, geo };
      this.freeTiles.push(slot);
    }
  }

  /**
   * Mark only the resident outer tiles touched by a newly appended centreline
   * arc: their cell AABB enlarged by the carve radius is tested against the
   * arc AABB. Rebuilds are queued nearest-first and double-buffered later.
   */
  private markTilesForArc(s0: number, s1: number): void {
    if (this.tiles.size === 0 || s1 <= s0) return;
    const smp = this.sampleOut2;
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minZ = Number.POSITIVE_INFINITY;
    let maxZ = Number.NEGATIVE_INFINITY;
    const firstIdx = Math.ceil(s0 / STEP);
    const lastIdx = Math.floor(s1 / STEP);
    for (let idx = firstIdx; idx <= lastIdx; idx++) {
      this.sampleAt(idx * STEP, smp);
      if (smp.x < minX) minX = smp.x;
      if (smp.x > maxX) maxX = smp.x;
      if (smp.z < minZ) minZ = smp.z;
      if (smp.z > maxZ) maxZ = smp.z;
    }
    if (!Number.isFinite(minX)) return;
    const radius = STRIP_HALF + 30;
    const half = TILE_SIZE * 0.5;
    const marked = this.markedTilesScratch;
    marked.length = 0;
    for (const key of this.tiles.keys()) {
      if (this.rebuildQueued.has(key)) continue;
      const comma = key.indexOf(',');
      const cx = Number(key.slice(0, comma)) * TILE_SIZE;
      const cz = Number(key.slice(comma + 1)) * TILE_SIZE;
      if (cx + half < minX - radius || cx - half > maxX + radius) continue;
      if (cz + half < minZ - radius || cz - half > maxZ + radius) continue;
      marked.push(key);
    }
    if (marked.length === 0) return;
    this.sampleAt(this.playerS, smp);
    const px = smp.x;
    const pz = smp.z;
    const dist2 = (key: string): number => {
      const comma = key.indexOf(',');
      const dx = Number(key.slice(0, comma)) * TILE_SIZE - px;
      const dz = Number(key.slice(comma + 1)) * TILE_SIZE - pz;
      return dx * dx + dz * dz;
    };
    for (let i = 0; i < marked.length; i++) {
      this.rebuildQueue.push(marked[i]);
      this.rebuildQueued.add(marked[i]);
    }
    /* Existing rebuilds and the newly marked arc tiles stay nearest-first. */
    this.rebuildQueue.sort((a, b) => dist2(a) - dist2(b));
  }

  private ensureTiles(px: number, pz: number, force: boolean): void {
    const tx = Math.floor(px / TILE_SIZE + 0.5);
    const tz = Math.floor(pz / TILE_SIZE + 0.5);
    const key = `${tx},${tz}`;
    if (!force && key === this.lastTileKey) return;
    this.lastTileKey = key;

    this.wantedTiles.clear();
    for (let dx = -TILE_RADIUS; dx <= TILE_RADIUS; dx++) {
      for (let dz = -TILE_RADIUS; dz <= TILE_RADIUS; dz++) {
        this.wantedTiles.add(`${tx + dx},${tz + dz}`);
      }
    }

    for (const [k, slot] of this.tiles) {
      if (!this.wantedTiles.has(k)) {
        slot.mesh.visible = false;
        slot.key = '';
        this.tiles.delete(k);
        this.freeTiles.push(slot);
        this.rebuildQueued.delete(k);
        this.tileQueued.delete(k);
      }
    }
    for (let i = this.rebuildQueue.length - 1; i >= 0; i--) {
      const k = this.rebuildQueue[i];
      if (!this.wantedTiles.has(k) || !this.tiles.has(k)) {
        this.rebuildQueued.delete(k);
        this.rebuildQueue.splice(i, 1);
      }
    }
    for (let i = this.tileQueue.length - 1; i >= 0; i--) {
      const k = this.tileQueue[i];
      if (!this.wantedTiles.has(k) || this.tiles.has(k)) {
        this.tileQueued.delete(k);
        this.tileQueue.splice(i, 1);
      }
    }

    if (force) {
      this.rebuildQueue.length = 0;
      this.tileQueue.length = 0;
      this.rebuildQueued.clear();
      this.tileQueued.clear();
      const missing: string[] = [];
      for (const k of this.wantedTiles) if (!this.tiles.has(k)) missing.push(k);
      const cx = px;
      const cz = pz;
      const dist2 = (k: string): number => {
        const comma = k.indexOf(',');
        const dx = Number(k.slice(0, comma)) * TILE_SIZE - cx;
        const dz = Number(k.slice(comma + 1)) * TILE_SIZE - cz;
        return dx * dx + dz * dz;
      };
      missing.sort((a, b) => dist2(a) - dist2(b));
      for (let i = 0; i < missing.length; i++) {
        const slot = this.freeTiles.pop();
        if (!slot) break;
        this.buildTile(slot, missing[i], px, pz);
        this.tiles.set(missing[i], slot);
      }
      return;
    }

    /* Spread fresh tiles over a few frames so crossing a tile edge does not
       stall the frame; the far edge is beyond the readable horizon anyway. */
    const fresh: string[] = [];
    for (const k of this.wantedTiles) {
      if (this.tiles.has(k) || this.tileQueued.has(k)) continue;
      fresh.push(k);
    }
    if (fresh.length > 0) {
      const cx = px;
      const cz = pz;
      const dist2 = (k: string): number => {
        const comma = k.indexOf(',');
        const dx = Number(k.slice(0, comma)) * TILE_SIZE - cx;
        const dz = Number(k.slice(comma + 1)) * TILE_SIZE - cz;
        return dx * dx + dz * dz;
      };
      fresh.sort((a, b) => dist2(a) - dist2(b));
      for (let i = 0; i < fresh.length; i++) {
        this.tileQueue.push(fresh[i]);
        this.tileQueued.add(fresh[i]);
      }
    }
  }

  /** Count visible/resident tiles still awaiting a replacement carve. */
  private countStaleTiles(): number {
    let stale = 0;
    for (let i = 0; i < this.rebuildQueue.length; i++) {
      const slot = this.tiles.get(this.rebuildQueue[i]);
      if (slot && slot.mesh.visible) stale++;
    }
    return stale;
  }

  /**
   * Drain rebuild and fresh tile queues inside the remaining frame budget.
   * Rebuilds build into a spare slot first and only then hide/release the old
   * mesh, so a stale trench is replaced in one atomic swap.
   */
  private drainTiles(px: number, pz: number, deadline: number): void {
    while (this.rebuildQueue.length > 0) {
      if (performance.now() >= deadline) break;
      const key = this.rebuildQueue[0];
      if (!this.wantedTiles.has(key) || !this.tiles.has(key)) {
        this.rebuildQueue.shift();
        this.rebuildQueued.delete(key);
        continue;
      }
      const spare = this.freeTiles.pop();
      if (!spare) break;
      this.rebuildQueue.shift();
      this.rebuildQueued.delete(key);
      const t0 = performance.now();
      this.buildTile(spare, key, px, pz);
      const ms = performance.now() - t0;
      if (ms > this.tileRebuildMaxMs) this.tileRebuildMaxMs = ms;
      const old = this.tiles.get(key);
      if (old) {
        old.mesh.visible = false;
        old.key = '';
        this.freeTiles.push(old);
      }
      this.tiles.set(key, spare);
      this.tilesRebuilt++;
    }
    while (this.tileQueue.length > 0) {
      if (performance.now() >= deadline) break;
      const key = this.tileQueue.shift() as string;
      this.tileQueued.delete(key);
      if (!this.wantedTiles.has(key) || this.tiles.has(key)) continue;
      const slot = this.freeTiles.pop();
      if (!slot) {
        this.tileQueue.unshift(key);
        this.tileQueued.add(key);
        break;
      }
      this.buildTile(slot, key, px, pz);
      this.tiles.set(key, slot);
    }
  }

  private buildTile(slot: TileSlot, key: string, px: number, pz: number): void {
    const comma = key.indexOf(',');
    const tx = Number(key.slice(0, comma));
    const tz = Number(key.slice(comma + 1));
    const rows = TILE_SEGMENTS + 1;
    const geo = slot.geo;
    const pos = geo.getAttribute('position') as THREE.BufferAttribute;
    const uv = geo.getAttribute('uv') as THREE.BufferAttribute;
    const startX = tx * TILE_SIZE - TILE_SIZE * 0.5;
    const startZ = tz * TILE_SIZE - TILE_SIZE * 0.5;
    const step = TILE_SIZE / TILE_SEGMENTS;

    // Nearest centreline sample to the tile centre seeds the carve scan.
    let hintS = this.playerS;
    let hintD2 = Number.POSITIVE_INFINITY;
    const centerX = tx * TILE_SIZE;
    const centerZ = tz * TILE_SIZE;
    for (let i = 0; i < this.samples.length; i++) {
      const p = this.samples[i];
      const dx = p.x - centerX;
      const dz = p.z - centerZ;
      const d2 = dx * dx + dz * dz;
      if (d2 < hintD2) {
        hintD2 = d2;
        hintS = p.s;
      }
    }
    const canCarve = Math.sqrt(hintD2) <= TILE_CARVE_RANGE;
    // SO-01: tint terrain tile by environment at nearest road arc to this tile.
    this.setEnvPaletteForS(Number.isFinite(hintS) ? hintS : this.playerS);

    for (let r = 0; r < rows; r++) {
      const z = startZ + r * step;
      for (let c = 0; c < rows; c++) {
        const x = startX + c * step;
        const i = r * rows + c;
        const baseY = landHeight(x, z);
        const carve = canCarve ? this.carveAt(x, z, px, pz, hintS, baseY) : 0;
        pos.setXYZ(i, x, baseY - carve, z);
        uv.setXY(i, x / 4000, z / 4000);
      }
    }
    pos.needsUpdate = true;
    uv.needsUpdate = true;
    geo.computeVertexNormals();
    const nrm = geo.getAttribute('normal') as THREE.BufferAttribute;

    /* Edge normals: the mesh is split into 800 m tiles, so computeVertexNormals
       only sees half the neighbourhood on the outer rows/columns. Recompute
       boundary normals from the shared surface function so adjacent tiles
       meet with identical shading (no tile-grid lighting seams). */
    const surfaceY = (sx: number, sz: number): number => {
      const baseY = landHeight(sx, sz);
      const carve = canCarve ? this.carveAt(sx, sz, px, pz, hintS, baseY) : 0;
      return baseY - carve;
    };
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < rows; c++) {
        if (r > 0 && r < rows - 1 && c > 0 && c < rows - 1) continue;
        const i = r * rows + c;
        const x = pos.getX(i);
        const z = pos.getZ(i);
        const hl = c > 0 ? pos.getY(i - 1) : surfaceY(x - step, z);
        const hr = c < rows - 1 ? pos.getY(i + 1) : surfaceY(x + step, z);
        const hd = r > 0 ? pos.getY(i - rows) : surfaceY(x, z - step);
        const hu = r < rows - 1 ? pos.getY(i + rows) : surfaceY(x, z + step);
        let nx = hl - hr;
        let ny = 2 * step;
        let nz = hd - hu;
        const len = Math.hypot(nx, ny, nz) || 1;
        nx /= len;
        ny /= len;
        nz /= len;
        nrm.setXYZ(i, nx, ny, nz);
      }
    }
    nrm.needsUpdate = true;

    const col = geo.getAttribute('color') as THREE.BufferAttribute;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < rows; c++) {
        const i = r * rows + c;
        const x = pos.getX(i);
        const y = pos.getY(i);
        const z = pos.getZ(i);
        this.terrainColor(x, z, y, 999, nrm.getY(i), col, i);
      }
    }
    col.needsUpdate = true;
    geo.computeBoundingSphere();
    slot.key = key;
    slot.mesh.visible = true;
  }

  /**
   * Sink the coarse outer terrain beneath the detailed road strip so it never
   * pokes through fills, hillside cuts, bridge dips or bridge decks. The
   * outer surface is conformed to the strip's actual ground profile plus a
   * safety margin, fading to zero at the strip edge; without this, the coarse
   * 20 m tile grid reads as ghost ground floating through the corridor.
   */
  private carveAt(
    x: number,
    z: number,
    px: number,
    pz: number,
    hintS: number,
    base: number,
  ): number {
    const dx = x - px;
    const dz = z - pz;
    if (dx * dx + dz * dz > CARVE_REACH * CARVE_REACH) return 0;
    this.nearestRoad(x, z, TILE_HINT_SPAN * STEP, hintS);
    const d = this.nrDist;
    if (d > STRIP_HALF) return 0;
    const w = d <= FLAT_DIST ? 1 : 1 - smoothstep(FLAT_DIST, FLAT_DIST + BLEND, d);
    let stripGround = base + (this.nrY - base) * w;
    stripGround -= bridgeDip(this.nrS, d);
    stripGround += this.featureFill(this.deckLift(this.nrS), d);
    if (d <= ROAD_HALF + 0.9) {
      stripGround -= 0.11 * (1 - smoothstep(ROAD_HALF, ROAD_HALF + 0.9, d));
    }
    const need = Math.max(0, base - stripGround) + 18;
    const fade = 1 - smoothstep(STRIP_HALF - 64, STRIP_HALF, d);
    return need * fade;
  }

  // ------------------------------------------------------------- horizon ring

  /**
   * Height of the distant horizon backdrop. Inside the road corridor it
   * follows the strip's ground profile (minus a margin) instead of the raw
   * landform, so the skirt can never poke through a hillside cut, bridge dip
   * or the streamed strip as the player drives. Outside the strip it sits just
   * under the outer tiles.
   */
  private skirtHeight(x: number, z: number): number {
    this.nearestRoad(x, z, 2200, this.playerS);
    const d = this.nrDist;
    const base = landHeight(x, z);
    if (d > STRIP_HALF + 40) return base - 2.4;
    const w = d <= FLAT_DIST ? 1 : 1 - smoothstep(FLAT_DIST, FLAT_DIST + BLEND, d);
    let h = base + (this.nrY - base) * w;
    h -= bridgeDip(this.nrS, d);
    h += this.featureFill(this.deckLift(this.nrS), d);
    if (d <= ROAD_HALF + 0.9) {
      h -= 0.11 * (1 - smoothstep(ROAD_HALF, ROAD_HALF + 0.9, d));
    }
    return h - 2.4;
  }

  /** Double-buffered pool: two rings of SKIRT_SECTORS sector meshes. */
  private buildSkirtPool(): void {
    for (let buf = 0; buf < 2; buf++) {
      const group = new THREE.Group();
      group.name = `endless-horizon-${buf}`;
      group.visible = false;
      for (let sec = 0; sec < SKIRT_SECTORS; sec++) {
        const geo = buildSkirtSectorGeometry();
        const mesh = new THREE.Mesh(geo, this.groundMat);
        mesh.name = 'endless-horizon';
        mesh.receiveShadow = false;
        mesh.castShadow = false;
        mesh.matrixAutoUpdate = false;
        mesh.frustumCulled = false;
        mesh.updateMatrix();
        group.add(mesh);
        this.skirtSectorMeshes.push(mesh);
      }
      this.group.add(group);
      this.skirtGroups.push(group);
    }
    this.skirtSectorCount = SKIRT_SECTORS * 2;
    this.skirtQueue = 0;
  }

  /** Rebuild one angular sector of the horizon ring around (cx, cz). */
  private buildSkirtSector(buf: number, sector: number, cx: number, cz: number): void {
    const mesh = this.skirtSectorMeshes[buf * SKIRT_SECTORS + sector];
    const geo = mesh.geometry;
    const pos = geo.getAttribute('position') as THREE.BufferAttribute;
    const uv = geo.getAttribute('uv') as THREE.BufferAttribute;
    const col = geo.getAttribute('color') as THREE.BufferAttribute;
    const nrm = geo.getAttribute('normal') as THREE.BufferAttribute;
    const rings = SKIRT_RINGS + 1;
    const cols = SKIRT_SECTOR_SEGS + 3;
    const segStart = sector * SKIRT_SECTOR_SEGS - 1;
    for (let r = 0; r < rings; r++) {
      const t = r / SKIRT_RINGS;
      const radius = SKIRT_INNER + (SKIRT_OUTER - SKIRT_INNER) * Math.pow(t, 1.62);
      for (let c = 0; c < cols; c++) {
        const a = ((segStart + c) / SKIRT_SEGMENTS) * Math.PI * 2;
        const x = cx + Math.cos(a) * radius;
        const z = cz + Math.sin(a) * radius;
        const y = this.skirtHeight(x, z);
        const i = r * cols + c;
        pos.setXYZ(i, x, y, z);
        uv.setXY(i, x / 4000, z / 4000);
      }
    }
    pos.needsUpdate = true;
    uv.needsUpdate = true;
    /* Normals from neighbour grid positions (ghost columns at sector edges
       match adjacent sectors, so sector seams shade continuously). */
    for (let r = 0; r < rings; r++) {
      for (let c = 1; c <= SKIRT_SECTOR_SEGS + 1; c++) {
        const i = r * cols + c;
        const iL = i - 1;
        const iR = i + 1;
        const iD = r > 0 ? i - cols : i;
        const iU = r < rings - 1 ? i + cols : i;
        const tX = pos.getX(iR) - pos.getX(iL);
        const tY = pos.getY(iR) - pos.getY(iL);
        const tZ = pos.getZ(iR) - pos.getZ(iL);
        const rX = pos.getX(iU) - pos.getX(iD);
        const rY = pos.getY(iU) - pos.getY(iD);
        const rZ = pos.getZ(iU) - pos.getZ(iD);
        let nx = tY * rZ - tZ * rY;
        let ny = tZ * rX - tX * rZ;
        let nz = tX * rY - tY * rX;
        const len = Math.hypot(nx, ny, nz) || 1;
        nx /= len;
        ny /= len;
        nz /= len;
        nrm.setXYZ(i, nx, ny, nz);
      }
    }
    nrm.needsUpdate = true;
    for (let r = 0; r < rings; r++) {
      for (let c = 1; c <= SKIRT_SECTOR_SEGS + 1; c++) {
        const i = r * cols + c;
        this.terrainColor(pos.getX(i), pos.getZ(i), pos.getY(i), 999, nrm.getY(i), col, i);
      }
    }
    col.needsUpdate = true;
    geo.computeBoundingSphere();
  }

  /** Re-centre the horizon ring on the quantized player cell. */
  private skirtTarget(px: number, pz: number): void {
    if (this.skirtBuildBuf >= 0) return;
    const cx = Math.round(px / SKIRT_CELL) * SKIRT_CELL;
    const cz = Math.round(pz / SKIRT_CELL) * SKIRT_CELL;
    this.skirtTargetCx = cx;
    this.skirtTargetCz = cz;
    if (this.skirtVisible && cx === this.skirtActiveCx && cz === this.skirtActiveCz) {
      this.skirtQueue = 0;
      return;
    }
    this.skirtBuildBuf = this.skirtVisibleBuf >= 0 ? 1 - this.skirtVisibleBuf : 0;
    this.skirtNextSector = 0;
    this.skirtQueue = SKIRT_SECTORS;
    this.skirtGroups[this.skirtBuildBuf].visible = false;
  }

  /** Build queued sectors within the remaining frame budget (a few per
   * frame), then swap the completed hidden buffer into view. */
  private drainSkirt(deadline: number): void {
    const buf = this.skirtBuildBuf;
    if (buf < 0) return;
    const cx = this.skirtTargetCx;
    const cz = this.skirtTargetCz;
    let built = 0;
    while (
      this.skirtNextSector < SKIRT_SECTORS &&
      built < SKIRT_SECTORS_PER_FRAME &&
      performance.now() < deadline
    ) {
      const sec = this.skirtNextSector;
      const t0 = performance.now();
      this.buildSkirtSector(buf, sec, cx, cz);
      const ms = performance.now() - t0;
      if (ms > this.skirtRebuildMs) this.skirtRebuildMs = ms;
      this.skirtNextSector++;
      built++;
      this.skirtQueue = SKIRT_SECTORS - this.skirtNextSector;
    }
    if (this.skirtNextSector >= SKIRT_SECTORS) {
      const prev = this.skirtVisibleBuf;
      if (prev >= 0) this.skirtGroups[prev].visible = false;
      this.skirtGroups[buf].visible = true;
      this.skirtVisibleBuf = buf;
      this.skirtActiveCx = cx;
      this.skirtActiveCz = cz;
      this.skirtVisible = true;
      this.skirtBuildBuf = -1;
      this.skirtQueue = 0;
    }
  }

  /** Synchronous full horizon build for start()/teleportTo() (no budget). */
  private forceSkirt(px: number, pz: number): void {
    const cx = Math.round(px / SKIRT_CELL) * SKIRT_CELL;
    const cz = Math.round(pz / SKIRT_CELL) * SKIRT_CELL;
    this.skirtTargetCx = cx;
    this.skirtTargetCz = cz;
    this.skirtBuildBuf = -1;
    this.skirtVisibleBuf = 0;
    this.skirtVisible = false;
    this.skirtGroups[0].visible = false;
    this.skirtGroups[1].visible = false;
    for (let sec = 0; sec < SKIRT_SECTORS; sec++) {
      const t0 = performance.now();
      this.buildSkirtSector(0, sec, cx, cz);
      const ms = performance.now() - t0;
      if (ms > this.skirtRebuildMs) this.skirtRebuildMs = ms;
    }
    this.skirtGroups[0].visible = true;
    this.skirtVisible = true;
    this.skirtActiveCx = cx;
    this.skirtActiveCz = cz;
    this.skirtNextSector = 0;
    this.skirtQueue = 0;
  }

  // ---------------------------------------------------------------- traffic

  /** SO-02: quality tier for environment dressing caps (low/high). */
  setQuality(quality: EnvironmentQuality): void {
    this.quality = quality === 'low' ? 'low' : 'high';
  }

  /** SO-02: update runtime palette/deck state for the player's progress. */
  private updateEnvironmentState(): void {
    sampleEndlessFullWeights(this.playerS, this.envWeights);
    this.envDominant = this.envWeights.dominant;
    this.envCityBlend = this.envWeights.w[envIndex('city')] ?? 0;
    const segIdx = findEndlessFullSegmentIndex(this.playerS);
    const seg = ENDLESS_FULL_TRACK.segments[segIdx];
    this.envCycle = seg ? (seg.cycle ?? -1) : -1;
    this.envBlockIndex = seg ? (seg.blockIndex ?? -1) : -1;
    const next = segIdx + 1 < ENDLESS_FULL_TRACK.segments.length ? ENDLESS_FULL_TRACK.segments[segIdx + 1] : null;
    this.envNextEnv = next ? next.env : null;
    const p = blendPalettesInto(this.envWeights, this.envPalette);
    applyPaletteToColors(p, this.envPaletteColors);
    // Shared shoulder material follows current player environment.
    this.gravelMat.color.copy(this.envPaletteColors.shoulder);
  }

  /** SO-02: set palette colors for a specific route arc (chunk/tile builds). */
  private setEnvPaletteForS(s: number): void {
    sampleEndlessFullWeights(s, this.envScratchWeights);
    const p = blendPalettesInto(this.envScratchWeights, this.envPalette);
    applyPaletteToColors(p, this.envPaletteColors);
  }

  private resetTraffic(): void {
    if (!this.trafficReady) {
      this.buildTraffic();
      this.trafficReady = true;
    }
    const span = TRAFFIC_SPAN;
    this.npcContacts = 0;
    this.npcLaneChanges = 0;
    this.npcRecoveries = 0;
    this.npcRecycles = 0;
    this.recycleDeferred = 0;
    for (let i = 0; i < this.cars.length; i++) {
      const car = this.cars[i];
      const dir: 1 | -1 = i % 2 === 0 ? 1 : -1;
      const slot = (i >> 1) % LANES.length;
      car.dir = dir;
      resetLaneAt(car.laneState, ENDLESS_PROFILE, dir, slot, 0);
      car.laneState.laneCooldown = 0.8 + this.rand() * 4.5;
      car.s =
        this.playerS - TRAFFIC_BEHIND + (i / this.cars.length) * span + (this.rand() - 0.5) * 10;
      car.cruise = dir > 0 ? lerp(28, 39, this.rand()) : lerp(26, 37, this.rand());
      car.speed = car.cruise;
      car.bump = 0;
      car.stun = 0;
      car.recycleWait = false;
      car.laneChanges = 0;
      car.recoveries = 0;
      car.respawns = 0;
      car.wobblePhase = (i % 11) * 0.57;
      car.brakeLit = false;
      car.far = false;
      car.detailed = false;
      car.group.visible = true;
      // SO-02: deterministic environment traffic mix per vehicle spawn slot.
      this.applyTrafficVariant(car, car.s);
      if (car.visual) {
        car.visual.setWheelsVisible(true);
        car.visual.setDetailed(false);
      }
      for (const w of car.wheels) w.visible = true;
      if (car.tailMat) {
        car.tailMat.color.setHex(0x2a0606);
        car.tailMat.emissiveIntensity = 0.7;
      }
    }
    this.clearPlayerLane();
    if (this.trafficDisabled) {
      for (const car of this.cars) car.group.visible = false;
    }
  }

  /**
   * Shift traffic in the player's lane that is already inside the stopping
   * window back along its own travel direction, so the player never spawns
   * or resets directly into a car (stationary start / reset included).
   */
  private clearPlayerLane(): void {
    const n = this.cars.length;
    if (n === 0) return;
    for (const car of this.cars) {
      const st = car.laneState;
      const targetCenter = laneCenterOf(ENDLESS_PROFILE, st.targetLane, car.dir);
      if (
        Math.abs(st.lateral - this.playerLat) <= 2.6 ||
        Math.abs(targetCenter - this.playerLat) <= 2.6
      ) {
        const ahead = (car.s - this.playerS) * car.dir;
        if (ahead > -TRAFFIC_CLEAR_BEHIND && ahead < TRAFFIC_CLEAR_AHEAD) {
          /* Push cars ahead forward and cars behind backward — never through
             the player — so the clear window stays populated but safe. */
          if (ahead >= 0) {
            car.s = this.playerS + car.dir * (TRAFFIC_CLEAR_AHEAD + 8);
          } else {
            car.s = this.playerS - car.dir * (TRAFFIC_CLEAR_BEHIND + 10);
          }
        }
      }
      this.placeCar(car);
    }
  }

  private buildTraffic(): void {
    for (let i = 0; i < TRAFFIC_CARS; i++) {
      const group = new THREE.Group();
      const fallback = new THREE.Group();
      const bodyMat =
        this.trafficPaintMats[
          ((i % this.trafficPaintMats.length) + this.trafficPaintMats.length) %
            this.trafficPaintMats.length
        ];
      const body = new THREE.Mesh(this.fallbackGeo, bodyMat);
      body.position.y = 0.56;
      fallback.add(body);
      const cabin = new THREE.Mesh(this.fallbackCabinGeo, this.trafficStaticMat);
      cabin.position.set(0, 0.94, -0.25);
      fallback.add(cabin);
      const wheels: THREE.Mesh[] = [];
      for (const x of [-0.78, 0.78]) {
        for (const z of [1.3, -1.3]) {
          const wheel = new THREE.Mesh(this.fallbackWheelGeo, this.trafficStaticMat);
          wheel.position.set(x, 0.32, z);
          fallback.add(wheel);
          wheels.push(wheel);
        }
      }
      group.add(fallback);
      group.visible = false;
      this.group.add(group);
      this.cars.push({
        index: i,
        group,
        fallback,
        visual: null,
        variantSeed: (Math.imul(i + 1, 0x9e3779b1) ^ 0x51ed270b) >>> 0,
        variant: createTrafficVariant(),
        fallbackPaint: body,
        paintMesh: body,
        detailed: false,
        far: false,
        brakeLit: false,
        tailMat: null,
        wheels,
        s: 0,
        laneState: initLaneState(ENDLESS_PROFILE, 1, 0, 0),
        dir: 1,
        cruise: 30,
        speed: 30,
        wheelSpin: 0,
        wheelRadius: 0.32,
        wobblePhase: 0,
        fx: 0,
        fz: 1,
        rx: 1,
        rz: 0,
        tangentYaw: 0,
        pathYaw: 0,
        yaw: 0,
        bump: 0,
        stun: 0,
        recycleWait: false,
        laneChanges: 0,
        recoveries: 0,
        respawns: 0,
        collider: {
          id: `endless-${i}`,
          x: 0,
          y: 0,
          z: 0,
          radius: NPC_COLLIDER_RADIUS,
          height: 1.45,
          kind: 'traffic',
          halfLength: NPC_HALF_LENGTH,
          halfWidth: NPC_HALF_WIDTH,
          yaw: 0,
          vx: 0,
          vz: 0,
          prevX: 0,
          prevZ: 0,
          prevYaw: 0,
        },
      });
    }
    void this.upgradeTrafficVisuals();
  }

  private async upgradeTrafficVisuals(): Promise<void> {
    if (this.modelsRequested) return;
    this.modelsRequested = true;
    let kit: TrafficKit;
    try {
      kit = await loadTrafficKit();
    } catch {
      return;
    }
    for (const car of this.cars) {
      if (car.visual) continue;
      try {
        this.attachTrafficVisual(car, kit);
      } catch {
        /* keep the fallback */
      }
    }
  }

  private attachTrafficVisual(car: EndlessCar, kit: TrafficKit): void {
    const root = new THREE.Group();
    const paint = new THREE.Mesh(
      kit.paint,
      this.trafficPaintMats[
        ((car.variant.paintIndex % this.trafficPaintMats.length) + this.trafficPaintMats.length) %
          this.trafficPaintMats.length
      ],
    );
    paint.castShadow = false;
    paint.receiveShadow = true;
    root.add(paint);

    const body = new THREE.Mesh(kit.bodyStatic, this.trafficStaticMat);
    body.castShadow = false;
    body.receiveShadow = true;
    root.add(body);

    const head = new THREE.Mesh(kit.headlights, this.trafficHeadMat);
    root.add(head);

    const tailMat = new THREE.MeshStandardMaterial({
      color: 0x2a0606,
      emissive: 0xff1616,
      emissiveIntensity: 0.7,
      roughness: 0.3,
      metalness: 0,
    });
    const tail = new THREE.Mesh(kit.taillights, tailMat);
    root.add(tail);

    const wheels: THREE.Mesh[] = [];
    for (let w = 0; w < kit.wheels.length; w++) {
      const wheel = new THREE.Mesh(kit.lowWheel, this.trafficStaticMat);
      wheel.position.copy(kit.wheelCenters[w]);
      wheel.castShadow = false;
      wheel.receiveShadow = true;
      root.add(wheel);
      wheels.push(wheel);
    }
    if (
      Number.isFinite(kit.wheelRadius) &&
      kit.wheelRadius > 0.15 &&
      kit.wheelRadius < 0.8
    ) {
      car.wheelRadius = kit.wheelRadius;
    }

    car.visual = {
      root,
      wheels,
      setDetailed(isDetailed: boolean): void {
        paint.castShadow = isDetailed;
        body.castShadow = isDetailed;
        for (let w = 0; w < wheels.length; w++) {
          wheels[w].geometry = isDetailed ? kit.wheels[w] : kit.lowWheel;
          wheels[w].castShadow = isDetailed;
        }
      },
      setWheelsVisible(visible: boolean): void {
        for (let w = 0; w < wheels.length; w++) wheels[w].visible = visible;
      },
      setBrakes(level: number): void {
        tailMat.emissiveIntensity = 0.7 + 3.6 * level;
      },
      dispose(): void {
        root.removeFromParent();
        tailMat.dispose();
      },
    };
    car.tailMat = tailMat;
    car.paintMesh = paint;
    car.group.add(root);
    car.fallback.visible = false;
    // Keep the SO-02 visual proportions/paint identical on the GLB visual.
    this.applyTrafficVariant(car, car.s);
  }

  /**
   * SO-02 traffic mix: visual body proportions + paint only. Counts, lanes,
   * spacing, speeds, AI and colliders are untouched; the variant is derived
   * deterministically from the environment weights at the car's route arc and
   * its stable per-vehicle seed, refreshed on spawn/recycle.
   */
  private applyTrafficVariant(car: EndlessCar, atS: number): void {
    sampleEndlessFullWeights(atS, this.envScratchWeights);
    fillTrafficVariant(this.envScratchWeights, car.variantSeed, car.variant);
    const mats = this.trafficPaintMats;
    const mat = mats[((car.variant.paintIndex % mats.length) + mats.length) % mats.length];
    car.fallbackPaint.material = mat;
    if (car.paintMesh && car.paintMesh !== car.fallbackPaint) car.paintMesh.material = mat;
    const sx = car.variant.scaleX;
    const sy = car.variant.scaleY;
    const sz = car.variant.scaleZ;
    car.fallback.scale.set(sx, sy, sz);
    if (car.visual) car.visual.root.scale.set(sx, sy, sz);
  }

  /** SO-02 QA debug: deterministic traffic visual mix summary. */
  trafficMixDebug(): {
    cars: number;
    visible: number;
    dominant: string;
    quality: EnvironmentQuality;
    bodyCounts: Record<string, number>;
    paintCounts: number[];
    variants: Array<{
      index: number;
      s: number;
      dir: number;
      body: string;
      paintIndex: number;
      env: string;
      scale: [number, number, number];
    }>;
  } {
    const bodyCounts: Record<string, number> = {};
    for (let i = 0; i < TRAFFIC_BODY_TYPES.length; i++) bodyCounts[TRAFFIC_BODY_TYPES[i]] = 0;
    const paintCounts: number[] = [];
    for (let i = 0; i < TRAFFIC_PAINT_SLOTS; i++) paintCounts.push(0);
    let visible = 0;
    const variants = [];
    for (let i = 0; i < this.cars.length; i++) {
      const car = this.cars[i];
      bodyCounts[car.variant.body] = (bodyCounts[car.variant.body] ?? 0) + 1;
      paintCounts[car.variant.paintIndex] = (paintCounts[car.variant.paintIndex] ?? 0) + 1;
      if (car.group.visible) visible++;
      variants.push({
        index: car.index,
        s: Math.round(car.s * 10) / 10,
        dir: car.dir,
        body: car.variant.body,
        paintIndex: car.variant.paintIndex,
        env: car.variant.env,
        scale: [+car.variant.scaleX.toFixed(3), +car.variant.scaleY.toFixed(3), +car.variant.scaleZ.toFixed(3)] as [number, number, number],
      });
    }
    return {
      cars: this.cars.length,
      visible,
      dominant: this.envDominant,
      quality: this.quality,
      bodyCounts,
      paintCounts,
      variants,
    };
  }

  /**
   * Enable/disable the RC-03 seeded vertical feature deck. Solo Endless
   * Highway keeps it enabled; the multiplayer highway sprint disables it so
   * the shared sprint stays flat. Toggling affects live height/lift lookups
   * immediately; streamed meshes converge as chunks/tiles rebuild.
   */
  setVerticalFeatures(enabled: boolean): void {
    this.verticalFeatures = !!enabled;
  }

  verticalFeaturesEnabled(): boolean {
    return this.verticalFeatures;
  }

  /** Seeded deck lift (m) at arc `s`, gated off for the flat MP sprint. */
  private deckLift(s: number): number {
    return this.verticalFeatures ? endlessFeatureLift(s) : 0;
  }

  /** Seeded deck grade d(lift)/ds at arc `s`, gated with the lift. */
  private deckGrade(s: number): number {
    return this.verticalFeatures ? endlessFeatureGrade(s) : 0;
  }

  /**
   * Lateral earth-fill contribution of a feature at centreline distance `d`:
   * the full lift across carriageway/shoulder, then a smooth embankment
   * falloff to zero at `FEATURE_FILL_OUTER`. For dips the same profile is a
   * shallow cut. The merged chunk terrain uses this as its skirt/fill.
   */
  private featureFill(lift: number, d: number): number {
    if (lift === 0 || d >= FEATURE_FILL_OUTER) return 0;
    if (d <= SHOULDER_OUTER) return lift;
    const t = smoothstep(SHOULDER_OUTER, FEATURE_FILL_OUTER, d);
    return lift * (1 - t);
  }

  /**
   * QA/debug: deck lift/grade at an arc through the active gate plus the
   * canonical (ungated) deck values and the pinned deck hash.
   */
  deckDebugAt(s: number): {
    enabled: boolean;
    lift: number;
    grade: number;
    canonicalLift: number;
    canonicalGrade: number;
    hash: string;
  } {
    return {
      enabled: this.verticalFeatures,
      lift: this.deckLift(s),
      grade: this.deckGrade(s),
      canonicalLift: endlessFeatureLift(s),
      canonicalGrade: endlessFeatureGrade(s),
      hash: endlessDeckHash(),
    };
  }

  /**
   * QA-only: remove the fleet from the endless highway (hidden + no colliders)
   * so handling/streaming probes can drive a clear road. Re-enabling restores
   * the same 40 cars on their next update.
   */
  setTrafficEnabled(enabled: boolean): void {
    this.trafficDisabled = !enabled;
    if (this.trafficDisabled) {
      for (const car of this.cars) car.group.visible = false;
    }
  }

  private updateTraffic(
    step: number,
    playerPos: THREE.Vector3,
    playerForward?: THREE.Vector3,
    playerVelocity?: THREE.Vector3,
  ): void {
    if (this.trafficDisabled) return;
    const px = finite(playerPos.x, 0);
    const pz = finite(playerPos.z, 0);
    const pvx = playerVelocity ? finite(playerVelocity.x, 0) : 0;
    const pvz = playerVelocity ? finite(playerVelocity.z, 0) : 0;
    let pfx = playerForward ? finite(playerForward.x, 0) : 0;
    let pfz = playerForward ? finite(playerForward.z, 1) : 1;
    const pfLen = Math.hypot(pfx, pfz);
    if (pfLen > 1e-4) {
      pfx /= pfLen;
      pfz /= pfLen;
    } else {
      pfx = 0;
      pfz = 1;
    }
    const playerS = this.playerS;
    const playerLat = this.playerLat;
    const profile = ENDLESS_PROFILE;
    const blockers = this.blockerList;
    const params = this.stepParams;

    for (let i = 0; i < this.cars.length; i++) {
      const car = this.cars[i];
      const st = car.laneState;

      /* Moving-collider bookkeeping: previous-frame pose for schema v2
         interpolation/diagnostics (the player solver also uses vx/vz). */
      const pcol = car.collider;
      pcol.prevX = pcol.x;
      pcol.prevZ = pcol.z;
      pcol.prevYaw = pcol.yaw;

      /* Advance along the highway, then recycle outside the window through
         an occupancy-safe slot (deferring when every lane is occupied). */
      if (!Number.isFinite(car.speed) || car.speed < 0) car.speed = 0;
      car.s += car.speed * step * car.dir;

      if (car.s - playerS > TRAFFIC_AHEAD) {
        this.tryRecycleCar(car, car.s - TRAFFIC_SPAN, 1, playerS);
      } else if (car.s - playerS < -TRAFFIC_BEHIND) {
        this.tryRecycleCar(car, car.s + TRAFFIC_SPAN, -1, playerS);
      }

      /* ---------------- player gap / lane blockers ---------------- */
      let target = car.cruise;
      const relPlayer = (playerS - car.s) * car.dir;
      const playerInLane = Math.abs(playerLat - st.lateral) < 2.6;
      /* Faster player closing from behind: signal out of the way instead of
         becoming a moving wall the player has to ram. */
      const yieldToPlayer = relPlayer < 0 && -relPlayer < 46 && playerInLane;

      if (relPlayer > 0 && relPlayer < TRAFFIC_PLAYER_LOOK && playerInLane) {
        const gap = relPlayer - TRAFFIC_PLAYER_GAP;
        const allow = gap > 0 ? Math.sqrt(2 * TRAFFIC_PLAN_DECEL * gap) : 0;
        if (allow < target) target = allow;
      }

      blockers.reset();
      const playerSpeedAlong = pvx * car.fx + pvz * car.fz;
      blockers.add(relPlayer, playerLat, playerSpeedAlong, 1.0);
      for (let j = 0; j < this.cars.length; j++) {
        if (j === i) continue;
        const other = this.cars[j];
        const ahead = (other.s - car.s) * car.dir;
        if (Math.abs(ahead) > 200) continue;
        const speedAlong = other.dir === car.dir ? other.speed : -other.speed;
        blockers.add(ahead, other.laneState.lateral, speedAlong, NPC_HALF_WIDTH);
        /* Car ahead in the same lane and direction: follow at a safe gap. */
        if (other.dir !== car.dir) continue;
        if (ahead <= 0 || ahead > TRAFFIC_FOLLOW) continue;
        if (Math.abs(other.laneState.lateral - st.lateral) > 2.3) continue;
        const gap = ahead - TRAFFIC_GAP;
        const follow =
          gap > 0
            ? Math.min(
                other.speed + gap * 1.3,
                other.speed + Math.sqrt(2 * TRAFFIC_PLAN_DECEL * gap),
              )
            : 0;
        if (follow < target) target = follow;
      }

      /* Planted after a real hit: zero drive and a hard stop for a beat,
         then resume cruise. Gentle proximity only lifts off. */
      const planted = car.stun > 0;
      if (planted) {
        car.stun = Math.max(0, car.stun - step);
        target = 0;
      } else if (car.bump > 0) {
        if (target > 5) target = 5;
        car.bump = Math.max(0, car.bump - step);
      }

      if (target < car.speed) {
        car.speed = Math.max(
          target,
          car.speed - (planted ? TRAFFIC_BRAKE * 2 : TRAFFIC_BRAKE) * step,
        );
      } else {
        car.speed = Math.min(target, car.speed + TRAFFIC_ACCEL * step);
      }
      if (!Number.isFinite(car.speed) || car.speed < 0) car.speed = 0;

      /* Shared lane discipline: in-lane cruise offset, overtaking signal and
         clearance-swept lane change, or recovery to the nearest legal lane
         centre after lateral contact. */
      car.wobblePhase = (car.wobblePhase + step * 1.1) % (Math.PI * 2);
      const beforePhase = st.phase;
      params.profile = profile;
      params.dt = step;
      params.speed = car.speed;
      params.ownHalfWidth = NPC_HALF_WIDTH;
      params.ownHalfLength = NPC_HALF_LENGTH;
      params.blockers = blockers.items;
      params.rng = this.randRng;
      params.aggression = 0.55;
      params.allowLaneChange = !planted && car.bump <= 0;
      params.cruiseOffset = computeCruiseOffset(profile, NPC_HALF_WIDTH, car.wobblePhase, 0);
      params.forceChange = yieldToPlayer;
      params.signalTime = LANE_CONSTANTS.signalTime;
      params.blockedLaneMask = 0;
      stepLane(st, params);
      if (beforePhase !== 'signal' && st.phase === 'signal') {
        car.laneChanges++;
        this.npcLaneChanges++;
      } else if (beforePhase === 'cruise' && st.phase === 'recover') {
        car.recoveries++;
        this.npcRecoveries++;
      }

      this.placeCar(car);

      /* ---------------- player contact (solid, directional) ---------------- */
      const dx = car.group.position.x - px;
      const dz = car.group.position.z - pz;
      const d2 = dx * dx + dz * dz;
      if (d2 < 100) {
        /* RC-03 airborne-over-traffic rule (shared span predicate with the
           player solver): NPC-side shove/stun only applies when the player's
           body span overlaps this car's roof span. A player well above the
           roof on a jump is ignored; landing into the car overlaps and takes
           the normal collision path. */
        const trafficSpan = colliderVerticalSpan(car.collider);
        const verticalContact = verticalSpansOverlap(
          playerPos.y,
          trafficSpan.min,
          trafficSpan.max,
        );
        const pen = verticalContact
          ? this.detectPlayerContact(car, px, pz, pfx, pfz)
          : 0;
        if (pen > 0) {
          const cfx = car.fx;
          const cfz = car.fz;
          const crx = car.rx;
          const crz = car.rz;
          const localF = this.hitNx * cfx + this.hitNz * cfz;
          const localR = this.hitNx * crx + this.hitNz * crz;
          const impact = Math.max(
            0,
            -((pvx - cfx * car.speed) * this.hitNx + (pvz - cfz * car.speed) * this.hitNz),
          );
          const shove = Math.min(0.8, pen * 0.55 + 0.04);
          if (Math.abs(localF) >= Math.abs(localR)) {
            /* Longitudinal impulse along travel. */
            car.s -= car.dir * (localF >= 0 ? 1 : -1) * shove;
            if (localF < 0) {
              /* The player ran into this car's tail: shunt it forward. It
                 keeps driving (speed eases back to cruise) instead of
                 braking to a stop in front of the player. */
              if (car.stun <= 0) {
                car.speed = Math.min(
                  car.cruise * 1.4,
                  Math.max(car.speed, car.speed + impact * 0.45),
                );
              }
              car.bump = 0;
            } else {
              /* This car ran into the player: brake hard, it was the hitter. */
              car.stun = Math.max(car.stun, TRAFFIC_STUN_TIME);
              car.bump = Math.max(car.bump, 0.35);
            }
          } else {
            /* Lateral contact: tangent-fixed R impulse into the car's own
               side corridor, then smooth recovery to a legal lane centre. */
            const wasRecovering = car.laneState.phase === 'recover';
            applyLaneImpulse(
              car.laneState,
              profile,
              NPC_HALF_WIDTH,
              -car.dir * (localR >= 0 ? 1 : -1) * shove,
            );
            if (!wasRecovering) {
              car.recoveries++;
              this.npcRecoveries++;
            }
            if (car.stun <= 0) car.speed *= 0.82;
            car.stun = Math.max(car.stun, 0.35);
            car.bump = Math.max(car.bump, 0.25);
          }
          this.placeCar(car);
        } else if (
          verticalContact &&
          d2 < TRAFFIC_BUMP_RADIUS * TRAFFIC_BUMP_RADIUS &&
          car.speed > 6
        ) {
          car.bump = TRAFFIC_BUMP_TIME;
        }
      }

      const visible = Math.abs(car.s - playerS) < TRAFFIC_VISIBLE;
      if (car.group.visible !== visible) car.group.visible = visible;

      const far = d2 > TRAFFIC_FAR_LOD * TRAFFIC_FAR_LOD;
      if (far !== car.far) {
        car.far = far;
        if (car.visual) car.visual.setWheelsVisible(!far);
        else for (const w of car.wheels) w.visible = !far;
      }
      if (car.visual) {
        const detailed = !far && d2 < TRAFFIC_LOD * TRAFFIC_LOD;
        if (detailed !== car.detailed) {
          car.detailed = detailed;
          car.visual.setDetailed(detailed);
        }
      }

      const braking =
        planted || car.bump > 0 || target < car.speed - 0.4 || car.speed < car.cruise * 0.86;
      if (braking !== car.brakeLit) {
        car.brakeLit = braking;
        if (car.tailMat) car.tailMat.emissiveIntensity = braking ? 4.3 : 0.7;
        if (car.visual) car.visual.setBrakes(braking ? 1 : 0);
      }

      car.wheelSpin = (car.wheelSpin + (car.speed / car.wheelRadius) * step) % (Math.PI * 2);
      if (!far) {
        if (car.visual) {
          for (let w = 0; w < car.visual.wheels.length; w++) {
            car.visual.wheels[w].rotation.x = car.wheelSpin;
          }
        } else {
          for (let w = 0; w < car.wheels.length; w++) {
            car.wheels[w].rotation.x = car.wheelSpin;
          }
        }
      }
    }

    this.resolveTrafficCollisions();
  }

  /**
   * Occupancy-safe recycle across the endless window boundary. Tries the
   * nominal wrapped slot plus a few shifted slots inside the visible span;
   * picks a lane free of nearby traffic via `pickRecycleSlot` and defers
   * (leaving the car where it is) when every candidate lane is occupied.
   */
  private tryRecycleCar(
    car: EndlessCar,
    baseS: number,
    shiftDir: 1 | -1,
    playerS: number,
  ): boolean {
    const extraSpan = RECYCLE_EXTRA[RECYCLE_EXTRA.length - 1];
    const minS = playerS - TRAFFIC_BEHIND + 1;
    const maxS = playerS + TRAFFIC_AHEAD - 1;
    let base = baseS;
    if (shiftDir > 0) {
      base = clamp(base, minS, Math.max(minS, maxS - extraSpan));
    } else {
      base = clamp(base, Math.min(maxS, minS + extraSpan), maxS);
    }
    const blockers = this.blockerList;
    for (let k = 0; k < RECYCLE_EXTRA.length; k++) {
      const cand = base + shiftDir * RECYCLE_EXTRA[k];
      if (cand < minS || cand > maxS) continue;
      blockers.reset();
      for (let j = 0; j < this.cars.length; j++) {
        const other = this.cars[j];
        if (other === car) continue;
        const ahead = (other.s - cand) * car.dir;
        if (Math.abs(ahead) > 80) continue;
        blockers.add(
          ahead,
          other.laneState.lateral,
          other.dir === car.dir ? other.speed : -other.speed,
          NPC_HALF_WIDTH,
        );
      }
      const pick = pickRecycleSlot(
        ENDLESS_PROFILE,
        car.dir,
        NPC_HALF_WIDTH,
        blockers.items,
        car.laneState.lane,
        NPC_HALF_LENGTH,
        RECYCLE_MARGIN,
      );
      if (!pick.clear) continue;
      car.s = cand;
      resetLaneAt(car.laneState, ENDLESS_PROFILE, car.dir, pick.lane, 0);
      car.laneState.laneCooldown = 0.8 + this.rand() * 1.5;
      /* Preserve speed continuity across the wrap (only guard bad values). */
      if (!Number.isFinite(car.speed) || car.speed < 0) car.speed = car.cruise;
      car.stun = 0;
      car.bump = 0;
      car.recycleWait = false;
      car.respawns++;
      this.npcRecycles++;
      this.applyTrafficVariant(car, car.s);
      return true;
    }
    if (!car.recycleWait) {
      car.recycleWait = true;
      this.recycleDeferred++;
    }
    return false;
  }

  /**
   * Deepest overlap between the player's two-circle footprint and this car's
   * oriented box. Writes the box -> player contact normal into hitNx/hitNz
   * and returns penetration depth (0 = no contact). Allocation-free.
   */
  private detectPlayerContact(
    car: EndlessCar,
    px: number,
    pz: number,
    pfx: number,
    pfz: number,
  ): number {
    const sinYaw = Math.sin(car.group.rotation.y);
    const cosYaw = Math.cos(car.group.rotation.y);
    const cx = car.group.position.x;
    const cz = car.group.position.z;
    let best = 0;
    let bestNx = 0;
    let bestNz = 0;
    for (let end = -1; end <= 1; end += 2) {
      const qx = px + pfx * PLAYER_CIRCLE_OFFSET * end;
      const qz = pz + pfz * PLAYER_CIRCLE_OFFSET * end;
      const dx = qx - cx;
      const dz = qz - cz;
      const localF = dx * sinYaw + dz * cosYaw;
      const localR = dx * cosYaw - dz * sinYaw;
      const nearF = clamp(localF, -NPC_HALF_LENGTH, NPC_HALF_LENGTH);
      const nearR = clamp(localR, -NPC_HALF_WIDTH, NPC_HALF_WIDTH);
      const dF = localF - nearF;
      const dR = localR - nearR;
      const d2 = dF * dF + dR * dR;
      let pen: number;
      let nF: number;
      let nR: number;
      if (d2 > 1e-8) {
        const dist = Math.sqrt(d2);
        if (dist >= PLAYER_CIRCLE_RADIUS) continue;
        pen = PLAYER_CIRCLE_RADIUS - dist;
        nF = dF / dist;
        nR = dR / dist;
      } else {
        const faceF = NPC_HALF_LENGTH - Math.abs(localF);
        const faceR = NPC_HALF_WIDTH - Math.abs(localR);
        if (faceF < faceR) {
          nF = localF >= 0 ? 1 : -1;
          nR = 0;
          pen = faceF + PLAYER_CIRCLE_RADIUS;
        } else {
          nF = 0;
          nR = localR >= 0 ? 1 : -1;
          pen = faceR + PLAYER_CIRCLE_RADIUS;
        }
      }
      if (pen > best) {
        best = pen;
        bestNx = nF * sinYaw + nR * cosYaw;
        bestNz = nF * cosYaw - nR * sinYaw;
      }
    }
    this.hitPen = best;
    this.hitNx = bestNx;
    this.hitNz = bestNz;
    return best;
  }

  /**
   * Hard NPC-NPC separation on the endless road using real 2D oriented-box
   * SAT contacts. Longitudinal contacts push along each car's arc length
   * with the rear car yielding and matching the leader's speed; side contacts
   * become clamped lateral impulses that enter lane recovery. Running the
   * resolver after the per-car update keeps the streamed world and colliders
   * in agreement with visible car positions. Allocation-free.
   */
  private resolveTrafficCollisions(): void {
    const cars = this.cars;
    const n = cars.length;
    if (n < 2) return;
    const reach = NPC_HALF_LENGTH * 2 + 1.2;
    const reachSq = reach * reach;
    const contact = this.contact;
    for (let iter = 0; iter < NPC_RESOLVE_ITERATIONS; iter++) {
      let moved = false;
      for (let i = 0; i < n; i++) {
        const a = cars[i];
        if (!a.group.visible) continue;
        const ax = a.group.position.x;
        const az = a.group.position.z;
        for (let j = i + 1; j < n; j++) {
          const b = cars[j];
          if (!b.group.visible) continue;
          const dx = b.group.position.x - ax;
          const dz = b.group.position.z - az;
          if (dx * dx + dz * dz > reachSq) continue;
          const hit = satObbContactNumbers(
            ax,
            az,
            a.yaw,
            NPC_HALF_LENGTH,
            NPC_HALF_WIDTH,
            b.group.position.x,
            b.group.position.z,
            b.yaw,
            NPC_HALF_LENGTH,
            NPC_HALF_WIDTH,
            NPC_CONTACT_MARGIN,
            contact,
          );
          if (!hit) continue;

          const halfDepth = (contact.depth + 0.03) * 0.5;
          const nx = contact.nx;
          const nz = contact.nz;
          const nAlongA = nx * a.fx + nz * a.fz;
          const nLatA = nx * a.rx + nz * a.rz;
          const nAlongB = nx * b.fx + nz * b.fz;
          const nLatB = nx * b.rx + nz * b.rz;
          const longitudinal = Math.abs(nAlongA) >= Math.abs(nLatA) * 1.05;

          if (longitudinal) {
            a.s -= a.dir * nAlongA * halfDepth;
            b.s += b.dir * nAlongB * halfDepth;
          } else {
            const desiredA = -a.dir * nLatA * halfDepth;
            const beforeA = a.laneState.lateral;
            const wasRecoverA = a.laneState.phase === 'recover';
            applyLaneImpulse(a.laneState, ENDLESS_PROFILE, NPC_HALF_WIDTH, desiredA);
            if (!wasRecoverA) {
              a.recoveries++;
              this.npcRecoveries++;
            }
            const residA = Math.abs(desiredA) - Math.abs(a.laneState.lateral - beforeA);

            const desiredB = b.dir * nLatB * halfDepth;
            const beforeB = b.laneState.lateral;
            const wasRecoverB = b.laneState.phase === 'recover';
            applyLaneImpulse(b.laneState, ENDLESS_PROFILE, NPC_HALF_WIDTH, desiredB);
            if (!wasRecoverB) {
              b.recoveries++;
              this.npcRecoveries++;
            }
            const residB = Math.abs(desiredB) - Math.abs(b.laneState.lateral - beforeB);

            /* Also apply the longitudinal projection; if a side clamp ate
               part of the lateral push, add the residual along travel so the
               pair always separates. */
            a.s -= a.dir * nAlongA * halfDepth;
            b.s += b.dir * nAlongB * halfDepth;
            const resid = Math.max(residA, residB);
            if (resid > 1e-3) {
              const dirSign = nAlongA >= 0 ? 1 : -1;
              a.s -= a.dir * dirSign * resid * 0.5;
              b.s += b.dir * dirSign * resid * 0.5;
            }
          }

          const sameDir = a.dir === b.dir;
          if (sameDir && longitudinal) {
            /* Rear car yields: match the leader's speed and plant briefly. */
            const af = dx * a.fx + dz * a.fz;
            const rear = af >= 0 ? a : b;
            const front = af >= 0 ? b : a;
            if (rear.speed > front.speed) rear.speed = front.speed;
            rear.stun = Math.max(rear.stun, 0.9);
            front.stun = Math.max(front.stun, 0.35);
            rear.bump = Math.max(rear.bump, 0.45);
            front.bump = Math.max(front.bump, 0.2);
          } else if (sameDir) {
            /* Side contact: scrub speed; both lane states already entered
               recovery toward their legal lane centres. */
            a.speed *= 0.86;
            b.speed *= 0.86;
            a.stun = Math.max(a.stun, 0.4);
            b.stun = Math.max(b.stun, 0.4);
            a.bump = Math.max(a.bump, 0.3);
            b.bump = Math.max(b.bump, 0.3);
          } else {
            /* Mirrored lanes should keep opposing cars apart; if contact
               still happens, separate on both axes and plant both. */
            a.speed = Math.min(a.speed, 4.5);
            b.speed = Math.min(b.speed, 4.5);
            a.stun = Math.max(a.stun, 0.85);
            b.stun = Math.max(b.stun, 0.85);
            a.bump = Math.max(a.bump, 0.5);
            b.bump = Math.max(b.bump, 0.5);
          }
          this.npcContacts++;
          moved = true;
        }
      }
      if (!moved) break;
      for (let i = 0; i < n; i++) {
        const car = cars[i];
        if (car.group.visible) this.placeCar(car);
      }
    }
  }

  private placeCar(car: EndlessCar): void {
    const st = car.laneState;
    if (!Number.isFinite(car.s)) car.s = 0;
    if (!Number.isFinite(st.lateral)) st.lateral = 0;
    st.lateral = clampLateralToSide(ENDLESS_PROFILE, car.dir, st.lateral, NPC_HALF_WIDTH);
    if (!Number.isFinite(st.lateralVel)) st.lateralVel = 0;

    const smp = this.sampleAt(car.s, this.sampleOut);
    const lift = bridgeLift(car.s) + this.deckLift(car.s);
    const x = smp.x + smp.rx * st.lateral;
    const z = smp.z + smp.rz * st.lateral;
    const y = smp.y + lift + ROAD_LIFT;
    car.group.position.set(x, y, z);

    /* Travel frame: forward = dir * tangent, right = (fz, -fx). */
    const fx = smp.tx * car.dir;
    const fz = smp.tz * car.dir;
    car.fx = fx;
    car.fz = fz;
    car.rx = fz;
    car.rz = -fx;
    car.tangentYaw = Math.atan2(fx, fz);
    /* Yaw follows the actual path: lateral velocity tilts the nose into the
       lane change/recovery so the car never crabs sideways. */
    const yaw = travelPathYaw(car.tangentYaw, st, car.speed);
    car.pathYaw = yaw;
    car.yaw = yaw;

    const aheadS = car.s + car.dir * 1.5;
    const behindS = car.s - car.dir * 1.5;
    const ahead = this.sampleAt(aheadS, this.neighborAhead);
    const behind = this.sampleAt(behindS, this.neighborBehind);
    const aheadY = ahead.y + bridgeLift(aheadS) + this.deckLift(aheadS);
    const behindY = behind.y + bridgeLift(behindS) + this.deckLift(behindS);
    const pitch = clamp(Math.atan2(behindY - aheadY, 3) * 0.65, -0.2, 0.2);
    car.group.rotation.set(pitch, yaw, 0, 'YXZ');

    const col = car.collider;
    col.x = x;
    col.y = y;
    col.z = z;
    col.yaw = yaw;
    col.vx = fx * car.speed;
    col.vz = fz * car.speed;
  }

  // --------------------------------------------------------------- colliders

  queryNear(x: number, z: number, radius: number, out: Collider[]): Collider[] {
    out.length = 0;
    if (!this.active) return out;
    const reach = radius > 0 ? radius : 0;
    for (let i = 0; i < this.cars.length; i++) {
      const car = this.cars[i];
      if (!car.group.visible) continue;
      const c = car.collider;
      const dx = c.x - x;
      const dz = c.z - z;
      const lim = reach + c.radius;
      if (dx * dx + dz * dz > lim * lim) continue;
      if (colliderPointDistance(x, z, c) <= reach) out.push(c);
    }
    for (let s = 0; s < this.stripSlots.length; s++) {
      const slot = this.stripSlots[s];
      if (!slot.railActive || !slot.group.visible) continue;
      if (slot.minX === Number.POSITIVE_INFINITY) continue;
      if (
        x < slot.minX - reach ||
        x > slot.maxX + reach ||
        z < slot.minZ - reach ||
        z > slot.maxZ + reach
      ) {
        continue;
      }
      for (let pass = 0; pass < 2; pass++) {
        const colliders = pass === 0 ? slot.railColliders : slot.propColliders;
        for (let i = 0; i < colliders.length; i++) {
          const c = colliders[i];
          if (colliderPointDistance(x, z, c) <= reach) out.push(c);
        }
      }
    }
    return out;
  }

  /** Swept broadphase for the player's continuous solver: every NPC, rail
   * capsule and chunk prop whose footprint comes within `radius` of the path. */
  querySwept(
    x0: number,
    z0: number,
    x1: number,
    z1: number,
    radius: number,
    out: Collider[],
  ): Collider[] {
    out.length = 0;
    if (!this.active) return out;
    const reach = radius > 0 ? radius : 0;
    for (let i = 0; i < this.cars.length; i++) {
      const car = this.cars[i];
      if (!car.group.visible) continue;
      const c = car.collider;
      if (segmentColliderDistance(x0, z0, x1, z1, c) <= reach) out.push(c);
    }
    const minX = (x0 < x1 ? x0 : x1) - reach;
    const maxX = (x0 > x1 ? x0 : x1) + reach;
    const minZ = (z0 < z1 ? z0 : z1) - reach;
    const maxZ = (z0 > z1 ? z0 : z1) + reach;
    for (let s = 0; s < this.stripSlots.length; s++) {
      const slot = this.stripSlots[s];
      if (!slot.railActive || !slot.group.visible) continue;
      if (slot.minX === Number.POSITIVE_INFINITY) continue;
      if (
        maxX < slot.minX ||
        minX > slot.maxX ||
        maxZ < slot.minZ ||
        minZ > slot.maxZ
      ) {
        continue;
      }
      for (let pass = 0; pass < 2; pass++) {
        const colliders = pass === 0 ? slot.railColliders : slot.propColliders;
        for (let i = 0; i < colliders.length; i++) {
          const c = colliders[i];
          if (segmentColliderDistance(x0, z0, x1, z1, c) <= reach) out.push(c);
        }
      }
    }
    return out;
  }

  /** QA readback: every collider currently live on the endless strip. */
  colliderList(out: Collider[]): Collider[] {
    out.length = 0;
    if (!this.active) return out;
    for (let i = 0; i < this.cars.length; i++) {
      const car = this.cars[i];
      if (car.group.visible) out.push(car.collider);
    }
    for (let s = 0; s < this.stripSlots.length; s++) {
      const slot = this.stripSlots[s];
      if (!slot.railActive || !slot.group.visible) continue;
      for (let i = 0; i < slot.railColliders.length; i++) out.push(slot.railColliders[i]);
      for (let i = 0; i < slot.propColliders.length; i++) out.push(slot.propColliders[i]);
    }
    return out;
  }

  // ------------------------------------------------------------------- map

  /** Fill `out` with world x,z pairs of the centreline around the player. */
  fillMapPolyline(out: number[], range: number): void {
    out.length = 0;
    if (!this.active || this.samples.length === 0) return;
    const spanS = Math.max(80, finite(range, 500));
    const stepS = 14;
    const lo = Math.floor((this.playerS - spanS) / stepS) * stepS;
    const hi = this.playerS + spanS;
    const smp = this.sampleOut;
    for (let s = lo; s <= hi; s += stepS) {
      this.sampleAt(s, smp);
      out.push(smp.x, smp.z);
    }
  }

  /** Fill `out` with world x,z,dir triples of visible traffic for the minimap. */
  fillMapTraffic(out: number[]): void {
    out.length = 0;
    if (!this.active) return;
    for (const car of this.cars) {
      if (!car.group.visible) continue;
      out.push(car.collider.x, car.collider.z, car.dir);
    }
  }

  /**
   * QA-only: stage a deterministic scenario on the endless highway.
   *  'lane'    — slower leader ahead in the middle lane with a clear adjacent
   *              lane; the follower must signal and move over.
   *  'contact' — two same-direction cars overlapping tail-to-tail; the SAT
   *              resolver must separate them without leaving an overlap.
   *  'recover' — a middle-lane car shoved laterally off-centre; the shared
   *              lane controller must recover it to the legal lane centre.
   *  'recycle' — the recycled car wraps from just past the ahead boundary
   *              onto an entry spot whose lanes 0/1 are occupied; recycle
   *              must pick the free lane 2 (never a spot inside traffic).
   *  'blind'   — slower leader ahead while both adjacent lanes hold cars
   *              alongside inside the blind spot; the follower must NOT
   *              signal or commit into either occupied lane.
   * Returns the staged arc length / target lane, or null if unavailable.
   */
  stageNpcScenario(
    mode: 'lane' | 'contact' | 'recover' | 'recycle' | 'blind',
  ): EndlessNpcStageResult | null {
    const forward: EndlessCar[] = [];
    for (const car of this.cars) if (car.dir === 1) forward.push(car);
    if (forward.length < 2) return null;
    if (mode === 'recycle') return this.stageRecycleScenario(forward);
    if (mode === 'blind') return this.stageBlindScenario(forward);
    const follower = forward[0];
    const leader = forward[1];
    const lo = this.playerS + 90;
    const hi = this.playerS + 720;
    const slot = 1;
    const lane = LANES[slot];
    let chosen = NaN;
    for (let s = lo; s <= hi; s += 8) {
      let ok = true;
      if (mode === 'lane') {
        /* At least one adjacent lane must be clear around the follower so
           the overtaking signal has a safe place to move. */
        let targetClear = false;
        for (let k = 0; k < 2 && !targetClear; k++) {
          const target = LANES[k === 0 ? 0 : 2];
          let clear = true;
          for (const other of this.cars) {
            if (other === follower || other === leader || other.dir !== 1) continue;
            const rel = other.s - s;
            if (rel < -34 || rel > 30) continue;
            if (Math.abs(other.laneState.lateral - target) < 2.6) {
              clear = false;
              break;
            }
          }
          if (clear) targetClear = true;
        }
        if (!targetClear) ok = false;
      }
      if (ok) {
        /* Keep the pair clear of other cars in the middle lane. */
        for (const other of this.cars) {
          if (other === follower || other === leader) continue;
          if (Math.abs(other.laneState.lateral - lane) > 2.3) continue;
          const rel = other.s - s;
          if (rel > -14 && rel < 24) {
            ok = false;
            break;
          }
        }
      }
      if (ok) {
        chosen = s;
        break;
      }
    }
    if (!Number.isFinite(chosen)) return null;

    follower.dir = 1;
    resetLaneAt(follower.laneState, ENDLESS_PROFILE, 1, slot, 0);
    follower.s = chosen;
    follower.cruise = Math.max(follower.cruise, 18);
    follower.speed = Math.max(18, follower.cruise);
    follower.stun = 0;
    follower.bump = 0;
    follower.recycleWait = false;
    follower.laneState.laneCooldown = mode === 'lane' ? 0 : 8;

    if (mode === 'lane' || mode === 'contact') {
      leader.dir = 1;
      resetLaneAt(leader.laneState, ENDLESS_PROFILE, 1, slot, 0);
      leader.s = chosen + (mode === 'lane' ? 30 : 3);
      leader.speed =
        mode === 'lane'
          ? Math.max(6, Math.min(leader.cruise * 0.55, follower.speed - 6))
          : Math.max(8, follower.speed - 8);
      leader.stun = 0;
      leader.bump = 0;
      leader.recycleWait = false;
      leader.laneState.laneCooldown = 8;
      this.placeCar(leader);
    }
    if (mode === 'recover') {
      /* Shove the middle-lane car laterally toward the outer lane, then let
         the lane controller bring it back to the lane-1 centre. */
      applyLaneImpulse(follower.laneState, ENDLESS_PROFILE, NPC_HALF_WIDTH, 0.95);
      follower.recoveries++;
      this.npcRecoveries++;
    }
    this.placeCar(follower);
    return {
      mode,
      s: chosen,
      lane: slot,
      dir: 1,
      index: follower.index,
      partnerIndex: mode === 'contact' ? leader.index : mode === 'lane' ? leader.index : -1,
      beforeLateral: lane,
      laneCenter: lane,
    };
  }

  /**
   * Stage a blind-spot refusal: the follower sits in lane 1 with a barely
   * slower leader 30 m ahead, while two same-speed cars travel alongside in
   * lanes 2 and 0 inside the blind spot. Neither adjacent lane is safe, so
   * the lane controller must hold its lane and never signal/commit.
   */
  private stageBlindScenario(forward: EndlessCar[]): EndlessNpcStageResult | null {
    if (forward.length < 4) return null;
    const follower = forward[0];
    const leader = forward[1];
    const blockA = forward[2];
    const blockB = forward[3];
    const lo = this.playerS + 90;
    const hi = this.playerS + 720;
    const slot = 1;
    const lane = LANES[slot];
    let chosen = NaN;
    for (let s = lo; s <= hi; s += 8) {
      let ok = true;
      for (const other of this.cars) {
        if (other === follower || other === leader || other === blockA || other === blockB) {
          continue;
        }
        if (other.dir === 1 && other.s > s - 30 && other.s < s + 42) {
          ok = false;
          break;
        }
      }
      if (ok) {
        chosen = s;
        break;
      }
    }
    if (!Number.isFinite(chosen)) return null;
    const speed = Math.max(22, follower.cruise);

    follower.dir = 1;
    resetLaneAt(follower.laneState, ENDLESS_PROFILE, 1, slot, 0);
    follower.s = chosen;
    follower.cruise = speed;
    follower.speed = speed;
    follower.stun = 0;
    follower.bump = 0;
    follower.recycleWait = false;
    follower.laneState.laneCooldown = 0;

    leader.dir = 1;
    resetLaneAt(leader.laneState, ENDLESS_PROFILE, 1, slot, 0);
    leader.s = chosen + 30;
    leader.cruise = speed - 0.6;
    leader.speed = speed - 0.6;
    leader.stun = 0;
    leader.bump = 0;
    leader.recycleWait = false;
    leader.laneState.laneCooldown = 8;
    this.placeCar(leader);

    const blockers: Array<[EndlessCar, number, number]> = [
      [blockA, 2, 2],
      [blockB, 0, -2],
    ];
    for (let k = 0; k < blockers.length; k++) {
      const car = blockers[k][0];
      const laneSlot = blockers[k][1];
      car.dir = 1;
      resetLaneAt(car.laneState, ENDLESS_PROFILE, 1, laneSlot, 0);
      car.s = chosen + blockers[k][2];
      car.cruise = speed;
      car.speed = speed;
      car.stun = 0;
      car.bump = 0;
      car.recycleWait = false;
      car.laneState.laneCooldown = 8;
      this.placeCar(car);
    }
    this.placeCar(follower);
    return {
      mode: 'blind',
      s: chosen,
      lane: slot,
      dir: 1,
      index: follower.index,
      partnerIndex: leader.index,
      beforeLateral: lane,
      laneCenter: lane,
    };
  }

  /**
   * Stage an occupancy-safe recycle: two same-direction cars occupy lanes 0
   * and 1 around a clear entry point, while the recycled car sits just past
   * the ahead boundary in lane 0 so the next update wraps it onto that point
   * and `pickRecycleSlot` must choose the free lane 2.
   */
  private stageRecycleScenario(forward: EndlessCar[]): EndlessNpcStageResult | null {
    if (forward.length < 3) return null;
    const car = forward[0];
    const blockA = forward[1];
    const blockB = forward[2];
    const lo = this.playerS - TRAFFIC_BEHIND + 120;
    const hi = this.playerS + TRAFFIC_AHEAD - 280;
    let base = NaN;
    for (let s = lo; s <= hi; s += 8) {
      let ok = true;
      for (const other of this.cars) {
        if (other === car || other === blockA || other === blockB) continue;
        if (Math.abs(other.s - s) < 30) {
          ok = false;
          break;
        }
      }
      if (ok) {
        base = s;
        break;
      }
    }
    if (!Number.isFinite(base)) return null;

    blockA.dir = 1;
    resetLaneAt(blockA.laneState, ENDLESS_PROFILE, 1, 0, 0);
    blockA.s = base + 4;
    blockA.cruise = Math.max(blockA.cruise, 24);
    blockA.speed = blockA.cruise;
    blockA.stun = 0;
    blockA.bump = 0;
    blockA.recycleWait = false;
    blockA.laneState.laneCooldown = 8;
    this.placeCar(blockA);

    blockB.dir = 1;
    resetLaneAt(blockB.laneState, ENDLESS_PROFILE, 1, 1, 0);
    blockB.s = base - 2;
    blockB.cruise = Math.max(blockB.cruise, 24);
    blockB.speed = blockB.cruise;
    blockB.stun = 0;
    blockB.bump = 0;
    blockB.recycleWait = false;
    blockB.laneState.laneCooldown = 8;
    this.placeCar(blockB);

    car.dir = 1;
    resetLaneAt(car.laneState, ENDLESS_PROFILE, 1, 0, 0);
    car.cruise = Math.max(car.cruise, 24);
    car.speed = car.cruise;
    car.stun = 0;
    car.bump = 0;
    car.recycleWait = false;
    car.laneState.laneCooldown = 8;
    car.s = base + TRAFFIC_SPAN + 0.4;
    this.placeCar(car);

    return {
      mode: 'recycle',
      s: base,
      lane: 2,
      dir: 1,
      index: car.index,
      partnerIndex: blockA.index,
      beforeLateral: LANES[0],
      laneCenter: LANES[2],
    };
  }

  /** QA/debug readback of the live fleet (position, lane state, path yaw). */
  mapTrafficState(includeHidden = false): TrafficCarState[] {
    const out: TrafficCarState[] = [];
    for (const car of this.cars) {
      if (!includeHidden && !car.group.visible) continue;
      const st = car.laneState;
      const laneCenter = laneCenterOf(ENDLESS_PROFILE, st.lane, car.dir);
      out.push({
        index: car.index,
        x: car.collider.x,
        z: car.collider.z,
        y: car.group.position.y,
        yaw: car.group.rotation.y,
        speed: car.speed,
        stun: car.stun,
        spline: 'endless',
        splineLength: 0,
        splineClosed: false,
        profileKind: 'highway',
        s: car.s,
        dir: car.dir,
        lane: st.lane,
        targetLane: st.targetLane,
        recoveryLane: st.recoveryLane,
        phase: st.phase,
        timer: st.timer,
        lateral: st.lateral,
        laneCenter,
        laneOffset: st.lateral - laneCenter,
        lateralVel: st.lateralVel,
        safeMargin: Math.max(0.05, ENDLESS_PROFILE.laneWidth * 0.5 - NPC_HALF_WIDTH - 0.12),
        laneWidth: ENDLESS_PROFILE.laneWidth,
        lanesPerDir: ENDLESS_PROFILE.lanesPerDir,
        tangentYaw: car.tangentYaw,
        pathYaw: car.pathYaw,
        yawError: wrapAngle(car.group.rotation.y - car.pathYaw),
        cruise: car.cruise,
        visible: car.group.visible,
        parked: false,
        respawnTimer: 0,
        laneChanges: car.laneChanges,
        recoveries: car.recoveries,
        respawns: car.respawns,
      });
    }
    return out;
  }

  // ------------------------------------------------------------------- state

  getState(): EndlessState {
    let glb = 0;
    let visible = 0;
    let stunned = 0;
    let forwardCars = 0;
    let backwardCars = 0;
    let railColliders = 0;
    let piers = 0;
    let lamps = 0;
    let signs = 0;
    for (const car of this.cars) {
      if (car.visual) glb++;
      if (car.group.visible) visible++;
      if (car.stun > 0) stunned++;
      if (car.dir > 0) forwardCars++;
      else backwardCars++;
    }
    let chunks = 0;
    for (const slot of this.stripSlots) {
      if (slot.group.visible) {
        chunks++;
        railColliders += slot.railColliders.length;
        piers += slot.piers.count;
        lamps += slot.lampPosts.count;
        signs += slot.signs.count;
      }
    }
    let overlaps = 0;
    for (let i = 0; i < this.cars.length; i++) {
      const a = this.cars[i];
      if (!a.group.visible) continue;
      for (let j = i + 1; j < this.cars.length; j++) {
        const b = this.cars[j];
        if (!b.group.visible) continue;
        const dx = b.group.position.x - a.group.position.x;
        const dz = b.group.position.z - a.group.position.z;
        if (dx * dx + dz * dz > (NPC_HALF_LENGTH * 2 + 0.5) * (NPC_HALF_LENGTH * 2 + 0.5)) {
          continue;
        }
        if (
          satObbOverlapNumbers(
            a.group.position.x,
            a.group.position.z,
            a.yaw,
            NPC_HALF_LENGTH,
            NPC_HALF_WIDTH,
            b.group.position.x,
            b.group.position.z,
            b.yaw,
            NPC_HALF_LENGTH,
            NPC_HALF_WIDTH,
            0,
          )
        ) {
          overlaps++;
        }
      }
    }
    const envWeights: Record<string, number> = {};
    for (let i = 0; i < this.envWeights.count; i++) {
      const idx = this.envWeights.active[i];
      if (idx < 0) continue;
      const names = ['temperate','suburbs','city','forest','mountains','coast','desert','farmland'];
      envWeights[names[idx] ?? 'temperate'] = +this.envWeights.w[idx].toFixed(4);
    }
    return {
      active: this.active,
      s: Math.round(this.playerS * 10) / 10,
      lateral: Math.round(this.playerLat * 100) / 100,
      runKm: Math.round(((this.playerS - this.runStartS) / 1000) * 100) / 100,
      samples: this.samples.length,
      chunks,
      tiles: this.tiles.size,
      queuedTiles: this.tileQueue.length + this.rebuildQueue.length,
      chunkQueue: this.chunkQueue.length + (this.buildSlot ? 1 : 0),
      chunkBuilds: this.chunkBuilds,
      chunkBuildMs: Math.round(this.chunkBuildMs * 1000) / 1000,
      chunkSliceMs: Math.round(this.chunkSliceMs * 1000) / 1000,
      tileQueue: this.tileQueue.length,
      rebuildQueue: this.rebuildQueue.length,
      tileRebuildMaxMs: Math.round(this.tileRebuildMaxMs * 1000) / 1000,
      staleTileFrames: this.staleTileFrames,
      staleTiles: this.countStaleTiles(),
      skirtRebuildMs: Math.round(this.skirtRebuildMs * 1000) / 1000,
      skirtQueue: this.skirtQueue,
      skirtSectors: this.skirtSectorCount,
      budgetMs: STREAM_BUDGET_MS,
      cars: this.cars.length,
      forwardCars,
      backwardCars,
      glbCars: glb,
      visibleCars: visible,
      npcContacts: this.npcContacts,
      npcLaneChanges: this.npcLaneChanges,
      npcRecoveries: this.npcRecoveries,
      npcRecycles: this.npcRecycles,
      recycleDeferred: this.recycleDeferred,
      overlaps,
      stunned,
      tileRebuilds: this.tilesRebuilt,
      railColliders,
      bridgeLift: Math.round(bridgeLift(this.playerS) * 100) / 100,
      featureLift: Math.round(this.deckLift(this.playerS) * 1000) / 1000,
      featureGrade: Math.round(this.deckGrade(this.playerS) * 100000) / 100000,
      deckCycle: Math.floor(this.playerS / 1600),
      deckFeatures: endlessDeck.cycleFeatures(Math.floor(this.playerS / 1600)).length,
      deckHash: endlessDeckHash(),
      verticalFeatures: this.verticalFeatures,
      piers,
      lamps,
      signs,
      envDominant: this.envDominant,
      envCityBlend: +this.envCityBlend.toFixed(4),
      envWeights,
      envQuality: this.quality,
      envCycle: this.envCycle,
      envBlockIndex: this.envBlockIndex,
      envNext: this.envNextEnv,
    };
  }

  /** Deterministic 0..1 generator for scenery/traffic ordering. */
  private rand(): number {
    this.randState = (Math.imul(this.randState, 1664525) + 1013904223) >>> 0;
    return this.randState / 4294967296;
  }
}

// ------------------------------------------------------------- horizon mesh

/**
 * One angular sector of the horizon ring. Three ghost columns (one on each
 * side) let normals be computed with the same neighbours as the adjacent
 * sector; indices only reference the interior columns.
 */
function buildSkirtSectorGeometry(): THREE.BufferGeometry {
  const rings = SKIRT_RINGS + 1;
  const cols = SKIRT_SECTOR_SEGS + 3;
  const count = rings * cols;
  const pos = new Float32Array(count * 3);
  const nrm = new Float32Array(count * 3);
  const col = new Float32Array(count * 3);
  const uv = new Float32Array(count * 2);
  const idx: number[] = [];
  for (let r = 0; r < SKIRT_RINGS; r++) {
    for (let s = 0; s < SKIRT_SECTOR_SEGS; s++) {
      const a = r * cols + s + 1;
      const b = a + 1;
      const c = a + cols;
      const d = b + cols;
      idx.push(a, b, c, b, d, c);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setIndex(idx);
  return geo;
}

// ------------------------------------------------------------ scenery meshes

function colorGeo(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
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

function buildTreeGeometry(): THREE.BufferGeometry {
  const trunk = colorGeo(new THREE.CylinderGeometry(0.16, 0.28, 2.6, 6), 0x5a4128);
  trunk.translate(0, 1.3, 0);
  const lower = colorGeo(new THREE.ConeGeometry(1.9, 3.6, 7), 0x24451f);
  lower.translate(0, 3.2, 0);
  const upper = colorGeo(new THREE.ConeGeometry(1.35, 3.1, 7), 0x2f5a29);
  upper.translate(0, 5.2, 0);
  return mergeGeometries([trunk, lower, upper]);
}

function buildBushGeometry(): THREE.BufferGeometry {
  const rock = colorGeo(new THREE.DodecahedronGeometry(0.9, 0), 0x6f6a60);
  rock.scale(1.2, 0.65, 1.0);
  rock.translate(0, 0.32, 0);
  const bush = colorGeo(new THREE.IcosahedronGeometry(0.75, 0), 0x35522b);
  bush.scale(1.1, 0.85, 1.1);
  bush.translate(1.4, 0.46, 0.3);
  return mergeGeometries([rock, bush]);
}

/** SO-02 unit house/barn/cabin/hut: box walls + 4-sided roof, 1.06 m tall. */
function buildHouseGeometry(): THREE.BufferGeometry {
  const walls = colorGeo(new THREE.BoxGeometry(1, 0.72, 1), 0xf2f2f2);
  walls.translate(0, 0.36, 0);
  const roof = colorGeo(new THREE.ConeGeometry(0.82, 0.34, 4), 0x8c8c8c);
  roof.rotateY(Math.PI / 4);
  roof.translate(0, 0.72 + 0.17, 0);
  return mergeGeometries([walls, roof]);
}

/** SO-02 unit saguaro cactus (trunk + two arms), 1 m tall. */
function buildCactusGeometry(): THREE.BufferGeometry {
  const trunk = colorGeo(new THREE.CylinderGeometry(0.14, 0.18, 1, 6), 0xffffff);
  trunk.translate(0, 0.5, 0);
  const armL = colorGeo(new THREE.CylinderGeometry(0.085, 0.1, 0.36, 5), 0xf0f0f0);
  armL.rotateZ(Math.PI / 2);
  armL.translate(-0.28, 0.54, 0);
  const armLUp = colorGeo(new THREE.CylinderGeometry(0.075, 0.09, 0.34, 5), 0xf0f0f0);
  armLUp.translate(-0.44, 0.68, 0);
  const armR = colorGeo(new THREE.CylinderGeometry(0.085, 0.1, 0.32, 5), 0xf0f0f0);
  armR.rotateZ(Math.PI / 2);
  armR.translate(0.26, 0.42, 0);
  const armRUp = colorGeo(new THREE.CylinderGeometry(0.07, 0.085, 0.28, 5), 0xf0f0f0);
  armRUp.translate(0.4, 0.54, 0);
  return mergeGeometries([trunk, armL, armLUp, armR, armRUp]);
}

/** SO-02 unit palm: slender trunk + six drooping fronds, 1 m tall. */
function buildPalmGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const trunk = colorGeo(new THREE.CylinderGeometry(0.075, 0.12, 1, 5), 0xcfcfcf);
  trunk.translate(0, 0.5, 0);
  parts.push(trunk);
  for (let k = 0; k < 6; k++) {
    const frond = colorGeo(new THREE.BoxGeometry(1.25, 0.05, 0.24), 0xffffff);
    frond.translate(0.56, 0, 0);
    frond.rotateZ(-0.38);
    frond.rotateY((k * Math.PI) / 3);
    frond.translate(0, 1.0, 0);
    parts.push(frond);
  }
  return mergeGeometries(parts);
}

function buildLampPostGeometry(): THREE.BufferGeometry {
  const base = colorGeo(new THREE.BoxGeometry(0.46, 0.5, 0.46), 0x3a4047);
  base.translate(0, 0.25, 0);
  const pole = colorGeo(new THREE.BoxGeometry(0.16, 9.2, 0.16), 0x4a525b);
  pole.translate(0, 4.6, 0);
  const arm = colorGeo(new THREE.BoxGeometry(1.78, 0.12, 0.12), 0x4a525b);
  arm.translate(0.82, 9.08, 0);
  const brace = colorGeo(new THREE.BoxGeometry(0.92, 0.08, 0.08), 0x3f464e);
  brace.rotateZ(0.62);
  brace.translate(0.36, 8.5, 0);
  return mergeGeometries([base, pole, arm, brace]);
}

function buildSignGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  for (const sx of [-0.95, 0.95]) {
    const post = colorGeo(new THREE.BoxGeometry(0.14, 3.5, 0.14), 0x697078);
    post.translate(sx, 1.75, 0);
    parts.push(post);
  }
  const panel = colorGeo(new THREE.BoxGeometry(2.6, 1.25, 0.09), 0x1c6b3d);
  panel.translate(0, 3.05, -0.02);
  parts.push(panel);
  for (const sy of [-0.6, 0.6]) {
    const edge = colorGeo(new THREE.BoxGeometry(2.68, 0.09, 0.1), 0xe9e7dd);
    edge.translate(0, 3.05 + sy, -0.02);
    parts.push(edge);
  }
  for (const sx of [-1.3, 1.3]) {
    const edge = colorGeo(new THREE.BoxGeometry(0.09, 1.25, 0.1), 0xe9e7dd);
    edge.translate(sx, 3.05, -0.02);
    parts.push(edge);
  }
  const lineA = colorGeo(new THREE.BoxGeometry(1.55, 0.16, 0.11), 0xe9e7dd);
  lineA.translate(-0.3, 3.3, -0.02);
  parts.push(lineA);
  const lineB = colorGeo(new THREE.BoxGeometry(1.05, 0.13, 0.11), 0xe9e7dd);
  lineB.translate(-0.55, 2.92, -0.02);
  parts.push(lineB);
  return mergeGeometries(parts);
}

/**
 * RC-03 roadside jump-warning sign: a yellow diamond board with a black
 * upward chevron on a single post. Vertex-coloured so it reuses the shared
 * fixture material (no new shader program). Faces the approaching traffic.
 */
function buildJumpSignGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const post = colorGeo(new THREE.BoxGeometry(0.12, 2.7, 0.12), 0x5b626a);
  post.translate(0, 1.35, 0);
  parts.push(post);
  const board = colorGeo(new THREE.BoxGeometry(1.42, 1.42, 0.08), 0xf4c21d);
  board.rotateZ(Math.PI / 4);
  board.translate(0, 2.95, 0);
  parts.push(board);
  // Black chevron (∧) on the traffic-facing side of the diamond.
  for (const tilt of [-0.62, 0.62]) {
    const arm = colorGeo(new THREE.BoxGeometry(0.13, 0.82, 0.1), 0x1c1c1c);
    arm.rotateZ(tilt);
    arm.translate(tilt < 0 ? -0.2 : 0.2, 2.98, 0.07);
    parts.push(arm);
  }
  return mergeGeometries(parts);
}

/**
 * Minimal geometry merge for the two scenery kits above; all inputs are
 * non-indexed and carry position/normal/color.
 */
function mergeGeometries(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  let count = 0;
  for (const part of parts) {
    const pos = part.getAttribute('position');
    if (!pos) continue;
    count += pos.count;
  }
  const position = new Float32Array(count * 3);
  const normal = new Float32Array(count * 3);
  const color = new Float32Array(count * 3);
  let offset = 0;
  for (const part of parts) {
    const pos = part.getAttribute('position') as THREE.BufferAttribute;
    const nrm = part.getAttribute('normal') as THREE.BufferAttribute;
    const col = part.getAttribute('color') as THREE.BufferAttribute;
    position.set(pos.array as Float32Array, offset * 3);
    normal.set(nrm.array as Float32Array, offset * 3);
    color.set(col.array as Float32Array, offset * 3);
    offset += pos.count;
    part.dispose();
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(position, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normal, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(color, 3));
  geo.computeBoundingSphere();
  return geo;
}
