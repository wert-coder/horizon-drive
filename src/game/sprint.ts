import * as THREE from 'three';
import './sprint.css';
import type {
  CarTelemetry,
  RoadQuery,
  RoadSample,
  RoadSpline,
  SprintState,
  WorldSampler,
} from '../core/types';

/**
 * Horizon Sprint: timed run through ten glowing arches around the highway loop.
 *
 * - Builds reusable gate meshes + a tall additive beacon column in one group
 *   owned by this module (disposed in `dispose()`).
 * - Timing, gate checks and the DOM overlay only run while `status` is
 *   `running` (plus the ~8 s finish card countdown and pulse animation).
 * - Best time is cached in memory and persisted (guarded) under
 *   `horizon-drive.sprint.v1`.
 */

const SPRINT_KEY = 'horizon-drive.sprint.v1';

// Course geometry
const GATE_COUNT = 10;
const FIRST_GATE_AHEAD = 260; // meters along the loop from the start sample
const MIN_CATCH_RADIUS = 13; // meters
const CATCH_RADIUS_FACTOR = 0.85; // × road width
const DEFAULT_ROAD_WIDTH = 14;

// Gate arch dimensions (meters)
const PYLON_CLEARANCE = 0.6; // beyond each asphalt edge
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

interface GatePlacement {
  x: number;
  y: number;
  z: number;
  yaw: number;
}

interface GateMaterials {
  frame: THREE.MeshStandardMaterial;
  beam: THREE.MeshStandardMaterial;
}

interface Gate {
  x: number;
  y: number;
  z: number;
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
        <div class="sp-card-hint">Press T to race again &middot; Esc for menu</div>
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

function finiteOr(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

/** Positive modulo for loop distances. */
function wrap(value: number, modulus: number): number {
  const r = value % modulus;
  return r < 0 ? r + modulus : r;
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

/** Highway loop if present, otherwise the longest usable closed spline. */
function pickCourse(roads: RoadQuery | null | undefined): RoadSpline | null {
  const splines = roads?.splines;
  if (!Array.isArray(splines) || splines.length === 0) return null;
  for (const spline of splines) {
    if (!isUsableSpline(spline)) continue;
    if (typeof spline.id === 'string' && spline.id.toLowerCase().includes('highway')) {
      return spline;
    }
  }
  let longest: RoadSpline | null = null;
  for (const spline of splines) {
    if (!isUsableSpline(spline) || !spline.closed) continue;
    if (!longest || spline.length > longest.length) longest = spline;
  }
  return longest;
}

/**
 * Nearest spline sample to an arc distance, accounting for loop wrap-around.
 * Gates snap to real samples so they sit exactly on the road centerline.
 */
function nearestSample(spline: RoadSpline, targetDistance: number): RoadSample | null {
  const samples = spline.samples;
  const n = samples.length;
  if (n === 0) return null;
  const length = spline.length;
  const target = wrap(targetDistance, length);
  let best: RoadSample | null = null;
  let bestDiff = Infinity;
  for (let i = 0; i < n; i++) {
    const sample = samples[i];
    if (!sample || !sample.point) continue;
    const d = sample.distance;
    if (!Number.isFinite(d)) continue;
    const raw = Math.abs(wrap(d - target, length));
    const diff = Math.min(raw, length - raw);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = sample;
    }
  }
  return best;
}

export class SprintMode {
  private readonly scene: THREE.Scene;
  private readonly world: WorldSampler;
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
  private startX = 0;
  private startY = 0;
  private startZ = 0;
  private startYaw = 0;
  private catchRadius = MIN_CATCH_RADIUS;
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
  ) {
    this.scene = scene;
    this.world = world;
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

    this.buildCourse(pickCourse(roads));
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
    this.animTime = 0;
    this.resetPulse();
    this.applyGateStates();
    this.overlayRoot.classList.remove('sp-running', 'sp-finished');
  }

  update(dt: number, telemetry: CarTelemetry): void {
    if (this.disposed || this.status === 'idle' || this.gates.length === 0) return;
    const step = Number.isFinite(dt) && dt > 0 ? dt : 0;

    if (this.status === 'finished') {
      if (this.cardVisible) {
        this.finishRemaining -= step;
        if (this.finishRemaining <= 0) {
          this.finishRemaining = 0;
          this.cardVisible = false;
          this.overlayRoot.classList.remove('sp-finished');
        }
      }
      return;
    }

    // Running: accumulate time, track the car and test the next gate in 2D.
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
      this.carX = px;
      this.carZ = pz;
      this.computeMetrics();
      const gate = this.gates[this.gateIndex];
      if (gate) {
        const dx = gate.x - px;
        const dz = gate.z - pz;
        if (Math.hypot(dx, dz) < this.catchRadius) this.advanceGate();
      }
    }

    this.animatePulse();
    if (this.status === 'running') this.renderRunningHud();
  }

  isActive(): boolean {
    return this.status === 'running';
  }

  /** Hide/show the gate meshes when another world mode takes over. */
  setWorldVisible(visible: boolean): void {
    if (this.gateGroup) this.gateGroup.visible = visible;
  }

  getState(): SprintState {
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

  private buildCourse(spline: RoadSpline | null): void {
    if (!spline) return;

    const startSample = spline.samples[0];
    if (!startSample || !startSample.point) return;
    const startX = startSample.point.x;
    const startZ = startSample.point.z;
    if (!Number.isFinite(startX) || !Number.isFinite(startZ)) return;
    const startY = this.safeHeight(startX, startZ, startSample.point.y);
    const st = startSample.tangent;
    const startYaw =
      st && Number.isFinite(st.x) && Number.isFinite(st.z) ? Math.atan2(st.x, st.z) : 0;

    const length = spline.length;
    const spacing = length / GATE_COUNT;
    const rawWidth = finiteOr(spline.width, DEFAULT_ROAD_WIDTH);
    const width = rawWidth > 0 ? rawWidth : DEFAULT_ROAD_WIDTH;
    const halfWidth = width * 0.5;

    const placements: GatePlacement[] = [];
    for (let i = 0; i < GATE_COUNT; i++) {
      const sample = nearestSample(spline, FIRST_GATE_AHEAD + i * spacing);
      if (!sample) return;
      const p = sample.point;
      const t = sample.tangent;
      if (
        !p ||
        !t ||
        !Number.isFinite(p.x) ||
        !Number.isFinite(p.z) ||
        !Number.isFinite(t.x) ||
        !Number.isFinite(t.z)
      ) {
        return;
      }
      placements.push({
        x: p.x,
        y: this.safeHeight(p.x, p.z, p.y),
        z: p.z,
        yaw: Math.atan2(t.x, t.z),
      });
    }

    // Shared resources: geometry per part, materials per gate state.
    const offset = halfWidth + PYLON_CLEARANCE;
    const span = offset * 2 + PYLON_SIZE;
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
    for (let i = 0; i < placements.length; i++) {
      const p = placements[i];
      const group = new THREE.Group();
      group.name = `sprint-gate-${i}`;
      group.position.set(p.x, p.y, p.z);
      group.rotation.y = p.yaw;

      const pylonL = new THREE.Mesh(pylonGeo, upcomingMats.frame);
      pylonL.name = `sprint-gate-${i}-pylon-l`;
      pylonL.position.set(-offset, PYLON_HEIGHT * 0.5, 0);

      const pylonR = new THREE.Mesh(pylonGeo, upcomingMats.frame);
      pylonR.name = `sprint-gate-${i}-pylon-r`;
      pylonR.position.set(offset, PYLON_HEIGHT * 0.5, 0);

      const beam = new THREE.Mesh(beamGeo, upcomingMats.beam);
      beam.name = `sprint-gate-${i}-beam`;
      beam.position.set(0, BEAM_HEIGHT, 0);

      group.add(pylonL, pylonR, beam);
      gateGroup.add(group);
      gates.push({ x: p.x, y: p.y, z: p.z, group, pylonL, pylonR, beam });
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
    this.startX = startX;
    this.startY = startY;
    this.startZ = startZ;
    this.startYaw = startYaw;
    this.catchRadius = Math.max(MIN_CATCH_RADIUS, width * CATCH_RADIUS_FACTOR);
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
    const dx = gate.x - this.carX;
    const dz = gate.z - this.carZ;
    const dist = Math.hypot(dx, dz);
    this.distanceToNext = dist;
    this.bearingToNext = dist > 1e-9 ? Math.atan2(dx, dz) : 0;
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
