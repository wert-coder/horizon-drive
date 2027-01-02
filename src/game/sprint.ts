import * as THREE from 'three';
import './sprint.css';
import type {
  CarTelemetry,
  RoadQuery,
  RoadSpline,
  SprintState,
  WorldSampler,
} from '../core/types';
import {
  laneCenterOf,
  profileForRoad,
  shoulderEdgeOffset,
  wrapArc,
  type RoadKind,
  type RoadProfile,
} from '../shared/road-profile';
import { SPRINT_FIRST_GATE_AHEAD } from '../shared/road-character';

/**
 * Horizon Sprint: timed run through ten glowing arches around the highway loop.
 *
 * - Route metadata (`SprintCourse`) is separated from visuals: explicit course
 *   selection by course id / spline id / profile kind, exact-arc gate poses,
 *   profile-derived drivable corridor and pylon offsets.
 * - Gate capture is a signed plane crossing from behind to ahead in the course
 *   direction, lateral within the drivable lane corridor, on pavement, and
 *   strictly in sector order (only the next gate can be captured).
 * - Builds reusable gate meshes + a tall additive beacon column in one group
 *   owned by this module (disposed in `dispose()`).
 * - Timing, gate checks and the DOM overlay only run while `status` is
 *   `running` (plus the ~8 s finish card countdown and pulse animation).
 * - Best time is cached in memory and persisted (guarded) under
 *   `horizon-drive.sprint.highway-sprint-v2` (RC-04). The old flat-course key
 *   (`horizon-drive.sprint.v1`) stays in localStorage untouched and is never
 *   compared against the new lifted highway course.
 */

export const SPRINT_KEY = 'horizon-drive.sprint.highway-sprint-v2';

// Course geometry
export const GATE_COUNT = 10;
/**
 * Distance from the start arc to the first gate (m). RC-04: 425 m keeps all
 * ten gate planes >= 45 m clear of every highway feature launch/landing
 * envelope while both tabletop jumps (and their landing zones) fall fully
 * between gates. The spacing stays `length / GATE_COUNT`.
 */
export const FIRST_GATE_AHEAD = SPRINT_FIRST_GATE_AHEAD;

// Gate arch dimensions (meters)
const PYLON_CLEARANCE = 0.6; // beyond shoulder edge / barrier face
const PYLON_SIZE = 0.46;
const PYLON_HEIGHT = 3.1;
const BEAM_HEIGHT = 2.6; // top beam center above the road
const BEAM_THICKNESS = 0.34;
const BEAM_DEPTH = 0.52;

// Best-time validation
const MIN_BEST_TIME = 5; // seconds
const MAX_BEST_TIME = 3600; // seconds
const FINISH_CARD_SECONDS = 8;

// Visual tuning
const ACCENT = 0xff6a3d;
const ACCENT_2 = 0x4dd8ff;
const NEXT_FRAME_EMISSIVE = 2.0;
const NEXT_BEAM_EMISSIVE = 3.8;
const UPCOMING_FRAME_EMISSIVE = 0.55;
const UPCOMING_BEAM_EMISSIVE = 1.45;
const PASSED_FRAME_EMISSIVE = 0.05;
const PASSED_BEAM_EMISSIVE = 0.16;
const PULSE_SPEED = 2.6; // rad/s next-gate glow
const BEACON_PULSE_SPEED = 3.1; // rad/s beacon
const BEACON_HEIGHT = 170; // meters, visible from far
const BEACON_CORE_RADIUS = 0.6;
const BEACON_HALO_RADIUS = 2.0;
const BEACON_CORE_OPACITY = 0.62;
const BEACON_HALO_OPACITY = 0.28;

/** Precomputed CSS transforms so the heading arrow never allocates in update. */
const ARROW_ROT: readonly string[] = Array.from(
  { length: 360 },
  (_, deg) => `rotate(${deg}deg)`,
);

type SprintStatus = SprintState['status'];

interface GateMaterials {
  frame: THREE.MeshStandardMaterial;
  beam: THREE.MeshStandardMaterial;
}

interface Gate {
  index: number;
  /** Exact arc length of the gate plane along the course spline (m). */
  arc: number;
  /** Centreline arch position (visual group origin) and yaw. */
  x: number;
  y: number;
  z: number;
  yaw: number;
  /** Unit travel-direction tangent across the gate plane (+ = ahead). */
  tx: number;
  tz: number;
  /** Unit right vector of the travel direction (+ = lateral centre side). */
  rx: number;
  rz: number;
  /** Corridor centre on the gate plane (metrics, beacon target). */
  targetX: number;
  targetY: number;
  targetZ: number;
  /** Half-width of the drivable capture corridor around `lateralCenter` (m). */
  halfWidth: number;
  /** Signed lateral offset of the corridor centre from the centerline (m). */
  lateralCenter: number;
  group: THREE.Group;
  pylonL: THREE.Mesh;
  pylonR: THREE.Mesh;
  beam: THREE.Mesh;
}

interface OverlayDom {
  time: HTMLElement;
  gate: HTMLElement;
  best: HTMLElement;
  dist: HTMLElement;
  arrow: HTMLElement;
  cardTime: HTMLElement;
  cardBest: HTMLElement;
  newBest: HTMLElement;
}

const OVERLAY_HTML = `
  <div class="sp-layer" aria-hidden="true">
    <section class="sp-run">
      <div class="sp-panel">
        <div class="sp-head">
          <span class="sp-tag">HORIZON SPRINT</span>
          <span class="sp-gate">GATE 1/${GATE_COUNT}</span>
        </div>
        <div class="sp-time">0:00.000</div>
        <div class="sp-best">BEST &mdash;</div>
        <div class="sp-next">
          <span class="sp-arrow"><svg viewBox="0 0 24 24" focusable="false"><path d="M12 2.6 19.2 20.6 12 16.4 4.8 20.6Z" fill="currentColor"/></svg></span>
          <span class="sp-next-label">NEXT GATE</span>
          <span class="sp-dist">0 m</span>
        </div>
      </div>
    </section>
    <section class="sp-finish">
      <div class="sp-card">
        <div class="sp-card-kicker">
          <span class="sp-kicker-line"></span>HORIZON SPRINT<span class="sp-kicker-line sp-kicker-line-r"></span>
        </div>
        <h2 class="sp-card-title">SPRINT COMPLETE</h2>
        <div class="sp-card-time">0:00.000</div>
        <div class="sp-card-best-row">
          <span class="sp-card-best-label">BEST</span>
          <span class="sp-card-best">0:00.000</span>
          <span class="sp-newbest" hidden>NEW BEST</span>
        </div>
        <div class="sp-card-hint">Press T or R to race again &middot; Esc for menu</div>
        <div class="sp-card-actions">
          <button type="button" class="sp-card-btn sp-card-btn-primary" data-sprint-action="restart">RACE AGAIN</button>
          <button type="button" class="sp-card-btn" data-sprint-action="menu">MENU</button>
        </div>
      </div>
    </section>
  </div>
`;

function mustQuery<T extends Element>(root: ParentNode, selector: string): T {
  const el = root.querySelector<T>(selector);
  if (!el) throw new Error(`SprintMode: overlay is missing ${selector}`);
  return el;
}

function buildOverlayDom(root: HTMLElement): OverlayDom {
  root.classList.add('sp-root');
  root.setAttribute('aria-hidden', 'true');
  root.innerHTML = OVERLAY_HTML;
  return {
    time: mustQuery(root, '.sp-time'),
    gate: mustQuery(root, '.sp-gate'),
    best: mustQuery(root, '.sp-best'),
    dist: mustQuery(root, '.sp-dist'),
    arrow: mustQuery(root, '.sp-arrow'),
    cardTime: mustQuery(root, '.sp-card-time'),
    cardBest: mustQuery(root, '.sp-card-best'),
    newBest: mustQuery(root, '.sp-newbest'),
  };
}

/** `M:SS.mmm` with display truncation to whole milliseconds. */
function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0:00.000';
  const totalMs = Math.floor(seconds * 1000 + 1e-6);
  const ms = totalMs % 1000;
  const totalSeconds = Math.floor(totalMs / 1000);
  const s = totalSeconds % 60;
  const m = Math.floor(totalSeconds / 60);
  const ss = s < 10 ? `0${s}` : `${s}`;
  const mmm = ms < 10 ? `00${ms}` : ms < 100 ? `0${ms}` : `${ms}`;
  return `${m}:${ss}.${mmm}`;
}

function isUsableSpline(spline: RoadSpline | null | undefined): spline is RoadSpline {
  if (!spline) return false;
  if (!Array.isArray(spline.samples) || spline.samples.length < 2) return false;
  return (
    typeof spline.length === 'number' &&
    Number.isFinite(spline.length) &&
    spline.length > 0
  );
}

// ----------------------------------------------------------- route metadata

/** Exact-arc centerline pose (same shape as `Roads.centerlinePose`). */
export interface SprintArcPose {
  x: number;
  y: number;
  z: number;
  tx: number;
  tz: number;
  s: number;
}

/**
 * Declarative course definition: which road to pick (explicit spline id and
 * profile kind, never id substring matching) and how the sprint is laid out.
 */
export interface SprintCourseSelector {
  courseId: string;
  /** Exact spline id of the host road in the static network. */
  splineId: string;
  /** Required `RoadProfile.kind` of the selected spline. */
  profileKind: RoadKind;
  /** Exact arc length where the run starts (m). */
  startArc: number;
  /** Arc distance from `startArc` to the first gate (m). */
  firstGateAhead: number;
  /** Number of gates; the last gate is also the finish line. */
  gateCount: number;
  /** +1 = along the spline tangent, -1 = against it. */
  direction: 1 | -1;
}

export const SPRINT_COURSE_ID = 'highway-sprint';

export const SPRINT_COURSE_SPEC: SprintCourseSelector = Object.freeze({
  courseId: SPRINT_COURSE_ID,
  splineId: 'highway',
  profileKind: 'highway',
  startArc: 0,
  firstGateAhead: FIRST_GATE_AHEAD,
  gateCount: GATE_COUNT,
  direction: 1,
});

/**
 * Pure sprint route metadata, independent of three.js meshes. Lateral values
 * (`startLateral`, `gateLateralCenters`, `corridor`) are signed offsets from
 * the centerline along the course-direction right vector (+ = right of travel);
 * the capture corridor for a gate is
 * `|lateral - gateLateralCenters[i]| <= gateHalfWidths[i]`.
 */
export interface SprintCourse {
  courseId: string;
  /** Spline id of the resolved road (e.g. `highway`). */
  splineId: string;
  /** Profile kind of the resolved road (e.g. `highway`). */
  profileKind: RoadKind;
  /** Exact arc length where the run starts (m, wrapped to [0, length)). */
  startArc: number;
  /** Start lateral offset (+ = right of travel direction, m). */
  startLateral: number;
  /** +1 = gates run along spline tangent, -1 = against it. */
  direction: 1 | -1;
  /** Exact gate arcs in order; the last entry is the finish gate. */
  gateArcs: readonly number[];
  /** Half-width of the drivable capture corridor at each gate (m). */
  gateHalfWidths: readonly number[];
  /** Lateral centre of each gate's capture corridor (+ = right of travel, m). */
  gateLateralCenters: readonly number[];
  /** Exact finish-line arc (equals the last entry of `gateArcs`). */
  finishArc: number;
  /** Loop length of the course spline (m). */
  length: number;
  /** Profile-derived drivable corridor in the travel frame (m). */
  corridor: { readonly inner: number; readonly outer: number };
}

/** Alias matching the plan's `SprintRouteMetadata` name. */
export type SprintRouteMetadata = SprintCourse;

/** Additive snapshot fields exposing route metadata and the next gate plane. */
export interface SprintNextGateState {
  index: number;
  arc: number;
  /** Corridor centre on the gate plane (metrics target / teleport anchor). */
  x: number;
  z: number;
  /** Centerline arch position. */
  cx: number;
  cz: number;
  /** Unit tangent in the course direction across the gate plane. */
  tx: number;
  tz: number;
  /** Unit right vector of the course direction. */
  rx: number;
  rz: number;
  halfWidth: number;
  lateralCenter: number;
}

export interface SprintSnapshotState extends SprintState {
  courseId: string | null;
  splineId: string | null;
  direction: 1 | -1;
  startArc: number;
  startLateral: number;
  /** Arc distance from `startArc` to the first gate (m). */
  firstGateAhead: number;
  /** Versioned localStorage key for the best time on this course. */
  recordKey: string;
  finishArc: number;
  gateArcs: number[];
  gateHalfWidths: number[];
  gateLateralCenters: number[];
  nextGate: SprintNextGateState | null;
}

interface SprintRoads extends RoadQuery {
  profileOf?(spline: RoadSpline): RoadProfile;
  centerlinePoseById?(id: string, arc: number): SprintArcPose | null;
  centerlinePose?(spline: RoadSpline, arc: number): SprintArcPose;
}

/**
 * Drivable lateral corridor on the course-direction side of `profile`, in the
 * travel frame (+ = right of travel). Derived from the lane centres, lane
 * width and paved edge margin, clamped to the paved half-width and never
 * crossing to the oncoming side of the centerline.
 */
export function corridorForProfile(profile: RoadProfile): { inner: number; outer: number } {
  const half = profile.width * 0.5;
  const lanes = Math.max(1, Math.floor(profile.lanesPerDir));
  const laneWidth = profile.laneWidth > 0 ? profile.laneWidth : profile.width / (lanes * 2);
  // `laneCentersByDir` are right-side offsets for one direction of travel, so
  // the drivable corridor is the same in the travel frame for either direction.
  let lo = Number.POSITIVE_INFINITY;
  let hi = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < lanes; i++) {
    const c = laneCenterOf(profile, i, 1);
    lo = Math.min(lo, c - laneWidth * 0.5);
    hi = Math.max(hi, c + laneWidth * 0.5);
  }
  const edgeMargin = Math.max(0, profile.edgeMargin || 0);
  // Expand outward on the direction side, never across the centerline.
  lo = Math.max(0, Math.min(lo, half));
  hi = Math.min(half, hi + edgeMargin);
  if (!(hi - lo > 0.5) || !Number.isFinite(lo) || !Number.isFinite(hi)) {
    return { inner: 0, outer: half };
  }
  return { inner: lo, outer: hi };
}

/** Start lateral: lane centre nearest the corridor midpoint (m, travel frame). */
function startLateralFor(profile: RoadProfile, corridor: { inner: number; outer: number }): number {
  const mid = (corridor.inner + corridor.outer) * 0.5;
  const lanes = Math.max(1, Math.floor(profile.lanesPerDir));
  let best = mid;
  let bestDiff = Number.POSITIVE_INFINITY;
  for (let i = 0; i < lanes; i++) {
    const c = laneCenterOf(profile, i, 1);
    if (c < corridor.inner - 1e-6 || c > corridor.outer + 1e-6) continue;
    const diff = Math.abs(c - mid);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = c;
    }
  }
  return Math.min(corridor.outer, Math.max(corridor.inner, best));
}

/**
 * Gate arch pylon offset from the centerline: outside the gravelt shoulder
 * edge and any barrier, plus a fixed clearance. Profile-driven (no hardcoded
 * lane count or width).
 */
export function pylonOffsetFor(profile: RoadProfile): number {
  const half = profile.width * 0.5;
  let offset = shoulderEdgeOffset(profile);
  if (profile.barrier) {
    const barrierOuter = half + profile.barrier.offsetFromEdge + profile.barrier.thickness * 0.5;
    if (barrierOuter > offset) offset = barrierOuter;
  }
  if (profile.curb) {
    const curbOuter = half + profile.curb.width;
    if (curbOuter > offset) offset = curbOuter;
  }
  return offset + PYLON_CLEARANCE;
}

function profileOfSpline(roads: RoadQuery, spline: RoadSpline): RoadProfile {
  const hook = roads as SprintRoads;
  if (typeof hook.profileOf === 'function') {
    try {
      const profile = hook.profileOf(spline);
      if (profile && Array.isArray(profile.laneCentersByDir)) return profile;
    } catch {
      /* fall back to the shared profile factory */
    }
  }
  return profileForRoad(spline.id, spline.width);
}

/**
 * Explicit course selection: exact spline id + profile kind, then the longest
 * closed loop of the requested profile kind, then the longest closed loop.
 */
export function selectSprintSpline(
  roads: RoadQuery | null | undefined,
  spec: SprintCourseSelector = SPRINT_COURSE_SPEC,
): RoadSpline | null {
  const splines = roads?.splines;
  if (!roads || !Array.isArray(splines) || splines.length === 0) return null;
  const usable: RoadSpline[] = [];
  for (const spline of splines) if (isUsableSpline(spline)) usable.push(spline);
  if (usable.length === 0) return null;

  for (const spline of usable) {
    if (spline.id === spec.splineId && profileOfSpline(roads, spline).kind === spec.profileKind) {
      return spline;
    }
  }

  let best: RoadSpline | null = null;
  for (const spline of usable) {
    if (!spline.closed) continue;
    if (profileOfSpline(roads, spline).kind !== spec.profileKind) continue;
    if (!best || spline.length > best.length) best = spline;
  }
  if (best) return best;

  for (const spline of usable) {
    if (!spline.closed) continue;
    if (!best || spline.length > best.length) best = spline;
  }
  return best ?? usable[0];
}

/**
 * Exact-arc centerline pose interpolated from the committed spline samples
 * (fallback when the road network does not expose `centerlinePoseById`).
 */
export function interpolateCenterlinePose(
  spline: RoadSpline,
  arc: number,
  out?: SprintArcPose,
): SprintArcPose {
  const pose: SprintArcPose = out ?? { x: 0, y: 0, z: 0, tx: 0, tz: 1, s: 0 };
  const samples = spline.samples;
  const n = samples.length;
  const length = spline.length;
  const target = spline.closed && length > 0 ? wrapArc(arc, length) : Math.min(Math.max(arc, 0), length);
  pose.s = target;
  if (n === 0) {
    pose.x = pose.y = pose.z = 0;
    pose.tx = 0;
    pose.tz = 1;
    return pose;
  }
  if (n === 1) {
    const p = samples[0].point;
    const t = samples[0].tangent;
    pose.x = p.x;
    pose.y = p.y;
    pose.z = p.z;
    pose.tx = t.x;
    pose.tz = t.z;
    return pose;
  }
  let lo = 0;
  let hi = spline.closed ? n : n - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (samples[mid].distance <= target) lo = mid;
    else hi = mid;
  }
  const ia = Math.min(lo, n - 1);
  const ib = (ia + 1) % n;
  const a = samples[ia].point;
  const b = samples[ib].point;
  const segLen = Math.hypot(b.x - a.x, b.z - a.z);
  const segStart = samples[ia].distance;
  const segSpan =
    ib === 0
      ? Math.max(1e-6, length - segStart)
      : Math.max(1e-6, samples[ib].distance - segStart);
  const t = Math.min(1, Math.max(0, (target - segStart) / segSpan));
  pose.x = a.x + (b.x - a.x) * t;
  pose.y = a.y + (b.y - a.y) * t;
  pose.z = a.z + (b.z - a.z) * t;
  const a2 = samples[ia].tangent;
  const b2 = samples[ib].tangent;
  let tx = a2.x + (b2.x - a2.x) * t;
  let tz = a2.z + (b2.z - a2.z) * t;
  const hl = Math.hypot(tx, tz);
  if (hl > 1e-6) {
    tx /= hl;
    tz /= hl;
  } else if (segLen > 1e-6) {
    tx = (b.x - a.x) / segLen;
    tz = (b.z - a.z) / segLen;
  } else {
    tx = 0;
    tz = 1;
  }
  pose.tx = tx;
  pose.tz = tz;
  return pose;
}

/** Build pure route metadata for a resolved spline + profile. */
export function buildSprintCourse(
  spline: RoadSpline,
  profile: RoadProfile,
  spec: SprintCourseSelector = SPRINT_COURSE_SPEC,
): SprintCourse {
  const length = spline.length;
  const count = Math.max(1, Math.floor(spec.gateCount));
  const spacing = length / count;
  const startArc = spline.closed ? wrapArc(spec.startArc, length) : Math.min(Math.max(spec.startArc, 0), length);
  const gateArcs: number[] = [];
  const dir = spec.direction < 0 ? -1 : 1;
  for (let i = 0; i < count; i++) {
    const raw = startArc + dir * (spec.firstGateAhead + i * spacing);
    gateArcs.push(spline.closed ? wrapArc(raw, length) : Math.min(Math.max(raw, 0), length));
  }
  const corridor = corridorForProfile(profile);
  const center = (corridor.inner + corridor.outer) * 0.5;
  const half = (corridor.outer - corridor.inner) * 0.5;
  return {
    courseId: spec.courseId,
    splineId: spline.id,
    profileKind: profile.kind,
    startArc,
    startLateral: startLateralFor(profile, corridor),
    direction: spec.direction,
    gateArcs,
    gateHalfWidths: gateArcs.map(() => half),
    gateLateralCenters: gateArcs.map(() => center),
    finishArc: gateArcs[gateArcs.length - 1],
    length,
    corridor: { inner: corridor.inner, outer: corridor.outer },
  };
}

export interface SprintCallbacks {
  /** Restart the sprint (touch finish card RACE AGAIN, same as R/T). */
  onRestart?: () => void;
  /** Open the pause menu (touch finish card MENU, same as Esc). */
  onMenu?: () => void;
}

export class SprintMode {
  private readonly scene: THREE.Scene;
  private readonly world: WorldSampler;
  private readonly roads: RoadQuery;
  private readonly overlayRoot: HTMLElement;

  // Overlay DOM
  private readonly timeEl: HTMLElement;
  private readonly gateEl: HTMLElement;
  private readonly bestEl: HTMLElement;
  private readonly distEl: HTMLElement;
  private readonly arrowEl: HTMLElement;
  private readonly cardTimeEl: HTMLElement;
  private readonly cardBestEl: HTMLElement;
  private readonly newBestEl: HTMLElement;

  // DOM change caches
  private shownMs = -1;
  private shownGateIndex = -1;
  private shownMeters = NaN;
  private shownArrowDeg = -1;

  // Course
  private spline: RoadSpline | null = null;
  private profile: RoadProfile | null = null;
  private course: SprintCourse | null = null;
  private startX = 0;
  private startY = 0;
  private startZ = 0;
  private startYaw = 0;
  private gates: Gate[] = [];
  private gateGroup: THREE.Group | null = null;
  private beaconGroup: THREE.Group | null = null;
  private beaconCore: THREE.Mesh | null = null;
  private beaconHalo: THREE.Mesh | null = null;
  private nextMats: GateMaterials | null = null;
  private upcomingMats: GateMaterials | null = null;
  private passedMats: GateMaterials | null = null;
  private beaconCoreMat: THREE.MeshBasicMaterial | null = null;
  private beaconHaloMat: THREE.MeshBasicMaterial | null = null;
  private readonly ownedGeometries: THREE.BufferGeometry[] = [];
  private readonly ownedMaterials: THREE.Material[] = [];

  // Run state
  private status: SprintStatus = 'idle';
  private elapsed = 0;
  private gateIndex = 0;
  private gateCount = 0;
  private distanceToNext = Infinity;
  private bearingToNext = 0;
  private bestTime: number | null = null;
  private lastTime: number | null = null;
  private newBest = false;
  private carX = 0;
  private carZ = 0;
  /** Previous accepted car position from the last update (plane crossing). */
  private prevX = 0;
  private prevZ = 0;
  private hasPrevPos = false;
  private heading = 0;
  private animTime = 0;
  private finishRemaining = 0;
  private cardVisible = false;
  private disposed = false;

  constructor(
    scene: THREE.Scene,
    world: WorldSampler,
    roads: RoadQuery,
    overlayRoot: HTMLElement,
    private readonly callbacks: SprintCallbacks = {},
  ) {
    this.scene = scene;
    this.world = world;
    this.roads = roads;
    this.overlayRoot = overlayRoot;
    this.bestTime = this.loadBest();

    const ui = buildOverlayDom(overlayRoot);
    this.timeEl = ui.time;
    this.gateEl = ui.gate;
    this.bestEl = ui.best;
    this.distEl = ui.dist;
    this.arrowEl = ui.arrow;
    this.cardTimeEl = ui.cardTime;
    this.cardBestEl = ui.cardBest;
    this.newBestEl = ui.newBest;

    overlayRoot.addEventListener('click', (event) => {
      const target = event.target;
      if (!(target instanceof Element) || this.status !== 'finished') return;
      const button = target.closest<HTMLButtonElement>('button[data-sprint-action]');
      if (!button) return;
      if (button.dataset.sprintAction === 'restart') this.callbacks.onRestart?.();
      else if (button.dataset.sprintAction === 'menu') this.callbacks.onMenu?.();
    });

    this.buildCourse(roads);
    this.applyGateStates();
  }

  // ------------------------------------------------------------------ public

  start(): { position: THREE.Vector3; yaw: number } | null {
    if (this.disposed || !this.spline || this.gates.length === 0) return null;

    this.status = 'running';
    if (this.gateGroup) this.gateGroup.visible = true;
    this.elapsed = 0;
    this.gateIndex = 0;
    this.newBest = false;
    this.animTime = 0;
    this.finishRemaining = 0;
    this.cardVisible = false;
    this.carX = this.startX;
    this.carZ = this.startZ;
    this.prevX = this.startX;
    this.prevZ = this.startZ;
    this.hasPrevPos = true;
    this.heading = this.startYaw;
    this.computeMetrics();

    this.resetPulse();
    this.applyGateStates();
    this.showRunningOverlay();

    return {
      position: new THREE.Vector3(this.startX, this.startY, this.startZ),
      yaw: this.startYaw,
    };
  }

  stop(): void {
    this.status = 'idle';
    this.elapsed = 0;
    this.gateIndex = 0;
    this.distanceToNext = Infinity;
    this.bearingToNext = 0;
    this.newBest = false;
    this.lastTime = null;
    this.finishRemaining = 0;
    this.cardVisible = false;
    this.hasPrevPos = false;
    this.animTime = 0;
    this.resetPulse();
    this.applyGateStates();
    this.overlayRoot.classList.remove('sp-running', 'sp-finished');
    document.body.classList.remove('hd-sprint-running');
  }

  update(dt: number, telemetry: CarTelemetry): void {
    if (this.disposed || this.status === 'idle' || this.gates.length === 0) return;
    const step = Number.isFinite(dt) && dt > 0 ? dt : 0;

    if (this.status === 'finished') {
      // Touch devices have no R/T/Esc keys: keep the finish card (with tap
      // actions) up until the player chooses what to do.
      if (this.cardVisible && !document.body.classList.contains('hd-touch-enabled')) {
        this.finishRemaining -= step;
        if (this.finishRemaining <= 0) {
          this.finishRemaining = 0;
          this.cardVisible = false;
          this.overlayRoot.classList.remove('sp-finished');
        }
      }
      return;
    }

    // Running: accumulate time, track the car and test the next gate plane.
    this.elapsed += step;
    if (!Number.isFinite(this.elapsed)) this.elapsed = 0;
    this.animTime += step;

    const position = telemetry ? telemetry.position : null;
    const px = position ? position.x : NaN;
    const pz = position ? position.z : NaN;
    const forward = telemetry ? telemetry.forward : null;
    if (forward && Number.isFinite(forward.x) && Number.isFinite(forward.z)) {
      this.heading = Math.atan2(forward.x, forward.z);
    }

    if (Number.isFinite(px) && Number.isFinite(pz)) {
      const prevValid = this.hasPrevPos;
      const fromX = this.prevX;
      const fromZ = this.prevZ;
      this.carX = px;
      this.carZ = pz;
      this.prevX = px;
      this.prevZ = pz;
      this.hasPrevPos = true;
      this.computeMetrics();
      if (prevValid && this.status === 'running') {
        const gate = this.gates[this.gateIndex];
        if (gate && this.crossedGate(gate, fromX, fromZ, px, pz, telemetry)) {
          this.advanceGate();
        }
      }
    }

    this.animatePulse();
    if (this.status === 'running') this.renderRunningHud();
  }

  isActive(): boolean {
    return this.status === 'running';
  }

  /**
   * True while the sprint owns the run: live gates or the 8 s finish card /
   * post-finish cruise. Pause copy, restart and Game Over keep the Sprint
   * context until another mode (or the title) calls stop(); the timed-run
   * fast-travel lock still keys off the stricter `isActive()`.
   */
  isEngaged(): boolean {
    return this.status === 'running' || this.status === 'finished';
  }

  /** Hide/show the gate meshes when another world mode takes over. */
  setWorldVisible(visible: boolean): void {
    if (this.gateGroup) this.gateGroup.visible = visible;
  }

  /** Current route metadata (null when no usable course was resolved). */
  getCourse(): SprintCourse | null {
    return this.course;
  }

  getState(): SprintSnapshotState {
    const course = this.course;
    const next =
      this.status === 'running' && this.gateIndex >= 0 && this.gateIndex < this.gates.length
        ? this.gates[this.gateIndex]
        : null;
    return {
      status: this.status,
      elapsed: this.elapsed,
      gateIndex: this.gateIndex,
      gateCount: this.gateCount,
      distanceToNext: this.status === 'running' ? this.distanceToNext : Infinity,
      bearingToNext: this.status === 'running' ? this.bearingToNext : 0,
      bestTime: this.bestTime,
      lastTime: this.lastTime,
      newBest: this.newBest,
      courseId: course ? course.courseId : null,
      splineId: course ? course.splineId : null,
      direction: course ? course.direction : 1,
      startArc: course ? course.startArc : 0,
      startLateral: course ? course.startLateral : 0,
      firstGateAhead: SPRINT_COURSE_SPEC.firstGateAhead,
      recordKey: SPRINT_KEY,
      finishArc: course ? course.finishArc : 0,
      gateArcs: course ? course.gateArcs.slice() : [],
      gateHalfWidths: course ? course.gateHalfWidths.slice() : [],
      gateLateralCenters: course ? course.gateLateralCenters.slice() : [],
      nextGate: next
        ? {
            index: next.index,
            arc: next.arc,
            x: next.targetX,
            z: next.targetZ,
            cx: next.x,
            cz: next.z,
            tx: next.tx,
            tz: next.tz,
            rx: next.rx,
            rz: next.rz,
            halfWidth: next.halfWidth,
            lateralCenter: next.lateralCenter,
          }
        : null,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    this.status = 'idle';
    this.elapsed = 0;
    this.gateIndex = 0;
    this.gateCount = 0;
    this.distanceToNext = Infinity;
    this.bearingToNext = 0;
    this.newBest = false;
    this.lastTime = null;
    this.cardVisible = false;
    this.finishRemaining = 0;

    if (this.gateGroup && this.gateGroup.parent) {
      this.gateGroup.parent.remove(this.gateGroup);
    }
    for (const geo of this.ownedGeometries) geo.dispose();
    for (const mat of this.ownedMaterials) mat.dispose();
    this.ownedGeometries.length = 0;
    this.ownedMaterials.length = 0;

    this.gates = [];
    this.gateGroup = null;
    this.beaconGroup = null;
    this.beaconCore = null;
    this.beaconHalo = null;
    this.nextMats = null;
    this.upcomingMats = null;
    this.passedMats = null;
    this.beaconCoreMat = null;
    this.beaconHaloMat = null;
    this.spline = null;
    this.profile = null;
    this.course = null;
    this.hasPrevPos = false;

    const root = this.overlayRoot;
    root.classList.remove('sp-running', 'sp-finished');
    root.innerHTML = '';
    root.classList.remove('sp-root');
    root.removeAttribute('aria-hidden');
  }

  // ------------------------------------------------------------------ course

  private ownMaterial<T extends THREE.Material>(material: T): T {
    this.ownedMaterials.push(material);
    return material;
  }

  private ownGeometry<T extends THREE.BufferGeometry>(geometry: T): T {
    this.ownedGeometries.push(geometry);
    return geometry;
  }

  private safeHeight(x: number, z: number, sampleY: number): number {
    if (Number.isFinite(sampleY)) return sampleY;
    try {
      const y = this.world.heightAt(x, z);
      return Number.isFinite(y) ? y : 0;
    } catch {
      return 0;
    }
  }

  private makeGatePair(
    emissiveHex: number,
    frameIntensity: number,
    beamIntensity: number,
    tintHex: number,
  ): GateMaterials {
    const frame = this.ownMaterial(
      new THREE.MeshStandardMaterial({
        color: tintHex,
        emissive: emissiveHex,
        emissiveIntensity: frameIntensity,
        roughness: 0.4,
        metalness: 0.2,
      }),
    );
    const beam = this.ownMaterial(
      new THREE.MeshStandardMaterial({
        color: tintHex,
        emissive: emissiveHex,
        emissiveIntensity: beamIntensity,
        roughness: 0.35,
        metalness: 0.15,
      }),
    );
    return { frame, beam };
  }

  private exactPose(spline: RoadSpline, arc: number): SprintArcPose {
    const hook = this.roads as SprintRoads;
    if (typeof hook.centerlinePoseById === 'function') {
      try {
        const pose = hook.centerlinePoseById(spline.id, arc);
        if (pose && Number.isFinite(pose.x) && Number.isFinite(pose.z)) return pose;
      } catch {
        /* fall through to local interpolation */
      }
    }
    if (typeof hook.centerlinePose === 'function') {
      try {
        const pose = hook.centerlinePose(spline, arc);
        if (pose && Number.isFinite(pose.x) && Number.isFinite(pose.z)) return pose;
      } catch {
        /* fall through to local interpolation */
      }
    }
    return interpolateCenterlinePose(spline, arc);
  }

  private buildCourse(roads: RoadQuery): void {
    const spline = selectSprintSpline(roads, SPRINT_COURSE_SPEC);
    if (!spline) return;
    const profile = profileOfSpline(roads, spline);
    const course = buildSprintCourse(spline, profile, SPRINT_COURSE_SPEC);
    const dir = course.direction;

    const startPose = this.exactPose(spline, course.startArc);
    if (!Number.isFinite(startPose.x) || !Number.isFinite(startPose.z)) return;
    const startLen = Math.hypot(startPose.tx, startPose.tz);
    if (!(startLen > 1e-6)) return;
    const stx = (startPose.tx / startLen) * dir;
    const stz = (startPose.tz / startLen) * dir;
    const srx = stz;
    const srz = -stx;
    const startX = startPose.x + srx * course.startLateral;
    const startZ = startPose.z + srz * course.startLateral;
    const startY = this.safeHeight(startX, startZ, startPose.y);
    const startYaw = Math.atan2(stx, stz);

    // Shared resources: geometry per part, materials per gate state.
    const pylonOffset = pylonOffsetFor(profile);
    const span = pylonOffset * 2 + PYLON_SIZE;
    const pylonGeo = this.ownGeometry(
      new THREE.BoxGeometry(PYLON_SIZE, PYLON_HEIGHT, PYLON_SIZE),
    );
    const beamGeo = this.ownGeometry(
      new THREE.BoxGeometry(span, BEAM_THICKNESS, BEAM_DEPTH),
    );
    const coreGeo = this.ownGeometry(
      new THREE.CylinderGeometry(
        BEACON_CORE_RADIUS,
        BEACON_CORE_RADIUS,
        BEACON_HEIGHT,
        10,
        1,
        true,
      ),
    );
    coreGeo.translate(0, BEACON_HEIGHT * 0.5, 0);
    const haloHeight = BEACON_HEIGHT * 0.82;
    const haloGeo = this.ownGeometry(
      new THREE.CylinderGeometry(
        BEACON_HALO_RADIUS,
        BEACON_HALO_RADIUS,
        haloHeight,
        12,
        1,
        true,
      ),
    );
    haloGeo.translate(0, haloHeight * 0.5, 0);

    const nextMats = this.makeGatePair(
      ACCENT,
      NEXT_FRAME_EMISSIVE,
      NEXT_BEAM_EMISSIVE,
      0x1c1210,
    );
    const upcomingMats = this.makeGatePair(
      ACCENT_2,
      UPCOMING_FRAME_EMISSIVE,
      UPCOMING_BEAM_EMISSIVE,
      0x0c1418,
    );
    const passedMats = this.makeGatePair(
      ACCENT_2,
      PASSED_FRAME_EMISSIVE,
      PASSED_BEAM_EMISSIVE,
      0x0a0f13,
    );

    const coreMat = this.ownMaterial(
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: BEACON_CORE_OPACITY,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
        fog: false,
        toneMapped: false,
      }),
    );
    // HDR-ish additive orange so it reads in daylight and blooms at night.
    coreMat.color.setRGB(3.0, 0.75, 0.2);
    const haloMat = this.ownMaterial(
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: BEACON_HALO_OPACITY,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
        fog: false,
        toneMapped: false,
      }),
    );
    haloMat.color.setRGB(1.2, 0.3, 0.09);

    const gateGroup = new THREE.Group();
    gateGroup.name = 'sprint-gates';

    const gates: Gate[] = [];
    const gateCount = course.gateArcs.length;
    for (let i = 0; i < gateCount; i++) {
      const arc = course.gateArcs[i];
      const pose = this.exactPose(spline, arc);
      if (!Number.isFinite(pose.x) || !Number.isFinite(pose.z)) return;
      const tl = Math.hypot(pose.tx, pose.tz);
      if (!(tl > 1e-6)) return;
      const tx = (pose.tx / tl) * dir;
      const tz = (pose.tz / tl) * dir;
      const rx = tz;
      const rz = -tx;
      const lateralCenter = course.gateLateralCenters[i];
      const halfWidth = course.gateHalfWidths[i];
      const targetX = pose.x + rx * lateralCenter;
      const targetZ = pose.z + rz * lateralCenter;
      const yaw = Math.atan2(tx, tz);
      const y = this.safeHeight(pose.x, pose.z, pose.y);
      const targetY = this.safeHeight(targetX, targetZ, pose.y);

      const group = new THREE.Group();
      group.name = `sprint-gate-${i}`;
      group.position.set(pose.x, y, pose.z);
      group.rotation.y = yaw;

      const pylonL = new THREE.Mesh(pylonGeo, upcomingMats.frame);
      pylonL.name = `sprint-gate-${i}-pylon-l`;
      pylonL.position.set(-pylonOffset, PYLON_HEIGHT * 0.5, 0);

      const pylonR = new THREE.Mesh(pylonGeo, upcomingMats.frame);
      pylonR.name = `sprint-gate-${i}-pylon-r`;
      pylonR.position.set(pylonOffset, PYLON_HEIGHT * 0.5, 0);

      const beam = new THREE.Mesh(beamGeo, upcomingMats.beam);
      beam.name = `sprint-gate-${i}-beam`;
      beam.position.set(0, BEAM_HEIGHT, 0);

      group.add(pylonL, pylonR, beam);
      gateGroup.add(group);
      gates.push({
        index: i,
        arc,
        x: pose.x,
        y,
        z: pose.z,
        yaw,
        tx,
        tz,
        rx,
        rz,
        targetX,
        targetY,
        targetZ,
        halfWidth,
        lateralCenter,
        group,
        pylonL,
        pylonR,
        beam,
      });
    }

    const beaconGroup = new THREE.Group();
    beaconGroup.name = 'sprint-beacon';
    beaconGroup.visible = false;
    const beaconHalo = new THREE.Mesh(haloGeo, haloMat);
    beaconHalo.name = 'sprint-beacon-halo';
    const beaconCore = new THREE.Mesh(coreGeo, coreMat);
    beaconCore.name = 'sprint-beacon-core';
    beaconGroup.add(beaconHalo, beaconCore);
    gateGroup.add(beaconGroup);

    this.spline = spline;
    this.profile = profile;
    this.course = course;
    this.startX = startX;
    this.startY = startY;
    this.startZ = startZ;
    this.startYaw = startYaw;
    this.gates = gates;
    this.gateCount = gates.length;
    this.gateGroup = gateGroup;
    this.beaconGroup = beaconGroup;
    this.beaconCore = beaconCore;
    this.beaconHalo = beaconHalo;
    this.nextMats = nextMats;
    this.upcomingMats = upcomingMats;
    this.passedMats = passedMats;
    this.beaconCoreMat = coreMat;
    this.beaconHaloMat = haloMat;
    this.hasPrevPos = false;

    this.scene.add(gateGroup);
  }

  // ------------------------------------------------------------------ logic

  private computeMetrics(): void {
    const gate = this.gates[this.gateIndex];
    if (!gate) {
      this.distanceToNext = Infinity;
      this.bearingToNext = 0;
      return;
    }
    const dx = gate.targetX - this.carX;
    const dz = gate.targetZ - this.carZ;
    const dist = Math.hypot(dx, dz);
    this.distanceToNext = dist;
    this.bearingToNext = dist > 1e-9 ? Math.atan2(dx, dz) : 0;
  }

  /**
   * Signed-plane gate capture: previous position strictly behind the plane
   * and current position on/ahead of it (travel direction), current lateral
   * inside the profile-derived gate corridor, and on pavement. Tested only for
   * the gate at `gateIndex`, so sector order is enforced.
   */
  private crossedGate(
    gate: Gate,
    fromX: number,
    fromZ: number,
    toX: number,
    toZ: number,
    telemetry: CarTelemetry | null | undefined,
  ): boolean {
    const dx = gate.x;
    const dz = gate.z;
    const dFrom = (fromX - dx) * gate.tx + (fromZ - dz) * gate.tz;
    const dTo = (toX - dx) * gate.tx + (toZ - dz) * gate.tz;
    if (!(dFrom < 0) || !(dTo >= 0)) return false;

    const lateral = (toX - dx) * gate.rx + (toZ - dz) * gate.rz;
    if (!(Math.abs(lateral - gate.lateralCenter) <= gate.halfWidth + 1e-6)) {
      return false;
    }
    return this.isOnPavement(toX, toZ, telemetry);
  }

  /** True when the point is classified as paved asphalt (guarded fallback). */
  private isOnPavement(x: number, z: number, telemetry?: CarTelemetry | null): boolean {
    try {
      const surface = this.world.surfaceAt(x, z);
      if (typeof surface === 'string' && surface !== 'asphalt') return false;
    } catch {
      /* world sampler has no surface classifier: rely on telemetry/corridor */
    }
    if (telemetry && typeof telemetry.surface === 'string') {
      if (telemetry.surface !== 'asphalt') return false;
    }
    return true;
  }

  private advanceGate(): void {
    if (this.gateIndex >= this.gateCount - 1) {
      this.finishRun();
      return;
    }
    this.gateIndex++;
    this.applyGateStates();
    this.computeMetrics();
  }

  private finishRun(): void {
    this.status = 'finished';
    this.gateIndex = this.gateCount;
    this.lastTime = this.elapsed;
    this.distanceToNext = Infinity;
    this.bearingToNext = 0;

    let isBest = false;
    if (this.bestTime === null || this.elapsed < this.bestTime) {
      this.bestTime = this.elapsed;
      isBest = true;
      this.saveBest(this.elapsed);
    }
    this.newBest = isBest;

    this.applyGateStates();
    this.resetPulse();

    this.cardTimeEl.textContent = formatTime(this.elapsed);
    this.cardBestEl.textContent =
      this.bestTime !== null ? formatTime(this.bestTime) : '\u2014';
    this.newBestEl.hidden = !isBest;
    this.cardVisible = true;
    this.finishRemaining = FINISH_CARD_SECONDS;

    const root = this.overlayRoot;
    root.classList.remove('sp-running');
    root.classList.add('sp-finished');
    document.body.classList.remove('hd-sprint-running');
  }

  // ------------------------------------------------------------------ visuals

  private applyGateStates(): void {
    if (!this.nextMats || !this.upcomingMats || !this.passedMats) return;
    const gates = this.gates;
    for (let i = 0; i < gates.length; i++) {
      const gate = gates[i];
      let mats: GateMaterials;
      if (this.status === 'running') {
        mats =
          i < this.gateIndex
            ? this.passedMats
            : i === this.gateIndex
              ? this.nextMats
              : this.upcomingMats;
      } else if (this.status === 'finished') {
        mats = this.passedMats;
      } else {
        mats = this.upcomingMats;
      }
      gate.pylonL.material = mats.frame;
      gate.pylonR.material = mats.frame;
      gate.beam.material = mats.beam;
    }

    const beaconGroup = this.beaconGroup;
    if (!beaconGroup) return;
    if (this.status === 'running' && this.gateIndex >= 0 && this.gateIndex < gates.length) {
      const gate = gates[this.gateIndex];
      beaconGroup.position.set(gate.x, gate.y, gate.z);
      beaconGroup.visible = true;
    } else {
      beaconGroup.visible = false;
    }
  }

  private resetPulse(): void {
    if (this.nextMats) {
      this.nextMats.frame.emissiveIntensity = NEXT_FRAME_EMISSIVE;
      this.nextMats.beam.emissiveIntensity = NEXT_BEAM_EMISSIVE;
    }
    if (this.beaconCoreMat) this.beaconCoreMat.opacity = BEACON_CORE_OPACITY;
    if (this.beaconHaloMat) this.beaconHaloMat.opacity = BEACON_HALO_OPACITY;
    if (this.beaconCore) this.beaconCore.scale.set(1, 1, 1);
    if (this.beaconHalo) this.beaconHalo.scale.set(1, 1, 1);
  }

  /** Allocation-free pulse for the next gate glow and beacon column. */
  private animatePulse(): void {
    if (this.status !== 'running') return;
    const framePulse = 0.5 + 0.5 * Math.sin(this.animTime * PULSE_SPEED);
    const beaconPulse = 0.5 + 0.5 * Math.sin(this.animTime * BEACON_PULSE_SPEED);
    if (this.nextMats) {
      this.nextMats.frame.emissiveIntensity =
        NEXT_FRAME_EMISSIVE * (0.78 + 0.34 * framePulse);
      this.nextMats.beam.emissiveIntensity =
        NEXT_BEAM_EMISSIVE * (0.8 + 0.3 * framePulse);
    }
    if (this.beaconCoreMat) {
      this.beaconCoreMat.opacity = BEACON_CORE_OPACITY * (0.6 + 0.4 * beaconPulse);
    }
    if (this.beaconHaloMat) {
      this.beaconHaloMat.opacity = BEACON_HALO_OPACITY * (0.55 + 0.45 * beaconPulse);
    }
    const coreScale = 1 + 0.18 * beaconPulse;
    if (this.beaconCore) this.beaconCore.scale.set(coreScale, 1, coreScale);
    const haloScale = 1 + 0.1 * beaconPulse;
    if (this.beaconHalo) this.beaconHalo.scale.set(haloScale, 1, haloScale);
  }

  // ------------------------------------------------------------------ overlay

  private bestText(): string {
    return this.bestTime === null
      ? 'BEST \u2014'
      : `BEST ${formatTime(this.bestTime)}`;
  }

  private showRunningOverlay(): void {
    const root = this.overlayRoot;
    root.classList.remove('sp-finished');
    root.classList.add('sp-running');
    document.body.classList.add('hd-sprint-running');
    this.shownMs = -1;
    this.shownGateIndex = -1;
    this.shownMeters = NaN;
    this.shownArrowDeg = -1;
    this.bestEl.textContent = this.bestText();
    this.renderRunningHud();
  }

  private syncGateLabel(): void {
    if (this.gateIndex === this.shownGateIndex) return;
    this.shownGateIndex = this.gateIndex;
    this.gateEl.textContent = `GATE ${this.gateIndex + 1}/${this.gateCount}`;
  }

  private renderRunningHud(): void {
    const ms = Math.floor(this.elapsed * 1000);
    if (ms !== this.shownMs) {
      this.shownMs = ms;
      this.timeEl.textContent = formatTime(this.elapsed);
    }
    this.syncGateLabel();
    const meters = Math.round(this.distanceToNext);
    if (Number.isFinite(meters) && meters !== this.shownMeters) {
      this.shownMeters = meters;
      this.distEl.textContent = `${meters} m`;
    }
    this.updateArrowDom();
  }

  private updateArrowDom(): void {
    const rel = this.bearingToNext - this.heading;
    if (!Number.isFinite(rel)) return;
    let deg = Math.round((rel * 180) / Math.PI) % 360;
    if (deg < 0) deg += 360;
    if (deg !== this.shownArrowDeg) {
      this.shownArrowDeg = deg;
      this.arrowEl.style.transform = ARROW_ROT[deg];
    }
  }

  // ------------------------------------------------------------------ storage

  /** Read and validate the persisted best time. Never throws. */
  private loadBest(): number | null {
    try {
      if (typeof localStorage === 'undefined') return null;
      const raw = localStorage.getItem(SPRINT_KEY);
      if (raw === null) return null;
      const text = raw.trim();
      if (text.length === 0) return null;

      let candidate: unknown = text;
      try {
        const parsed: unknown = JSON.parse(text);
        if (typeof parsed === 'number' || typeof parsed === 'string') {
          candidate = parsed;
        } else if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          const record = parsed as Record<string, unknown>;
          candidate = record.bestTime ?? record.best ?? record.time ?? null;
        } else {
          candidate = null;
        }
      } catch {
        // Plain numeric text that is not valid JSON: fall back to Number().
        candidate = text;
      }

      let value = NaN;
      if (typeof candidate === 'number') value = candidate;
      else if (typeof candidate === 'string' && candidate.trim().length > 0) {
        value = Number(candidate);
      }
      if (!Number.isFinite(value)) return null;
      if (value < MIN_BEST_TIME || value > MAX_BEST_TIME) return null;
      return value;
    } catch {
      return null;
    }
  }

  /** Persist a new best time. Never throws. */
  private saveBest(value: number): void {
    if (!Number.isFinite(value)) return;
    // Keep storage consistent with the loader's accepted range.
    if (value < MIN_BEST_TIME || value > MAX_BEST_TIME) return;
    try {
      if (typeof localStorage === 'undefined') return;
      localStorage.setItem(SPRINT_KEY, String(value));
    } catch {
      /* storage unavailable — the in-memory best still applies */
    }
  }
}
