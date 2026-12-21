import type * as THREE from 'three';

/** Surface types used for grip, particles and audio. */
export type SurfaceType = 'asphalt' | 'dirt' | 'grass' | 'sand';

/** Anything the simulation can ask about the ground. */
export interface WorldSampler {
  /** World is a square from -size/2..size/2 on X and Z. */
  readonly size: number;
  heightAt(x: number, z: number): number;
  normalAt(x: number, z: number, out?: THREE.Vector3): THREE.Vector3;
  surfaceAt(x: number, z: number): SurfaceType;
  /** Cheap terrain-only height for the minimap relief basemap (no road blend). */
  reliefAt?(x: number, z: number): number;
}

export interface RoadSample {
  point: THREE.Vector3;
  tangent: THREE.Vector3;
  /** Arc length from the start of the spline, in meters. */
  distance: number;
}

export interface RoadSpline {
  id: string;
  /** Full road width in meters. */
  width: number;
  closed: boolean;
  curve: THREE.CatmullRomCurve3;
  samples: RoadSample[];
  /** Total length in meters. */
  length: number;
}

export interface RoadHit {
  spline: RoadSpline;
  index: number;
  /** Lateral distance from the centerline, in meters. */
  distance: number;
  point: THREE.Vector3;
  tangent: THREE.Vector3;
}

export interface RoadQuery {
  readonly splines: RoadSpline[];
  /** Nearest road hit within maxDistance, or null. */
  closest(x: number, z: number, maxDistance?: number): RoadHit | null;
}

export type ColliderKind = 'tree' | 'rock' | 'building' | 'pole' | 'traffic';

export interface Collider {
  x: number;
  y: number;
  z: number;
  /** Bounding radius used by broad-phase queries. */
  radius: number;
  height: number;
  kind: ColliderKind;
  /**
   * Optional oriented footprint (half extents in meters, yaw around +Y).
   * Traffic cars set these so the player resolves against the real car box
   * instead of a single oversized circle. Omitted = circular collider.
   */
  halfLength?: number;
  halfWidth?: number;
  yaw?: number;
  /**
   * Optional world velocity (m/s) of a moving collider. Traffic sets this so
   * the player can exchange momentum with a moving car instead of resolving
   * against it like a static wall.
   */
  vx?: number;
  vz?: number;
}

export interface ColliderWorld {
  /** Fill `out` with colliders whose footprint overlaps the circle and return it. */
  queryNear(x: number, z: number, radius: number, out: Collider[]): Collider[];
}

export interface CarControls {
  /** -1..1 */
  steer: number;
  /** 0..1 */
  throttle: number;
  /** 0..1 */
  brake: number;
  handbrake: boolean;
  boost: boolean;
  /** Held horn (Space / gamepad B / touch). */
  horn: boolean;
}

export type ImpactKind =
  | 'tree'
  | 'rock'
  | 'building'
  | 'pole'
  | 'traffic'
  | 'boundary';

export interface CarTelemetry {
  /** 0..1 cosmetic/mechanical wear accumulated from crashes. */
  damage?: number;
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
  forward: THREE.Vector3;
  velocity: THREE.Vector3;
  speedKph: number;
  /** Normalized engine speed 0..1. */
  rpm: number;
  /** -1 reverse, 0 neutral, 1..6 forward gears. */
  gear: number;
  /** Boost reserve 0..1. */
  boost: number;
  boosting: boolean;
  drifting: boolean;
  /** 0..1 lateral slip intensity. */
  slip: number;
  surface: SurfaceType;
  /** World positions of the four wheels (front-left, front-right, rear-left, rear-right). */
  wheels: THREE.Vector3[];
  airborne: boolean;
}

export interface HudData {
  telemetry: CarTelemetry;
  fps: number;
  /** 0..24 */
  timeOfDay: number;
  distanceKm: number;
  driftScore: number;
}

export interface GameSettings {
  quality: 'low' | 'high';
  /** 0..1 */
  volume: number;
  muted: boolean;
  /** 0.5..1.5 */
  steerSensitivity: number;
  /** Real minutes for one in-game day. 0 freezes time. */
  dayCycleMinutes: number;
  /** Base chase camera field of view in degrees. 50..85. */
  fov: number;
  /** Camera shake multiplier. 0..1. */
  cameraShake: number;
}

export interface MenuCallbacks {
  onStartNew(): void;
  onContinue(): void;
  onStartEndless(): void;
  onStartSprint(): void;
  onResume(): void;
  onRestart(): void;
  onSaveQuit(): void;
  onSettingsChange(settings: GameSettings): void;
}

export interface SprintState {
  status: 'idle' | 'running' | 'finished';
  /** Elapsed race time in seconds. */
  elapsed: number;
  /** Zero-based index of the next gate. */
  gateIndex: number;
  gateCount: number;
  /** 2D meters to the next gate (Infinity when idle). */
  distanceToNext: number;
  /** World-space yaw toward the next gate (car forward convention, +Z). */
  bearingToNext: number;
  /** Best time in seconds, or null. */
  bestTime: number | null;
  /** Time of the last completed run in seconds, or null. */
  lastTime: number | null;
  newBest: boolean;
}
