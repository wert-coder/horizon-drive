import type * as THREE from 'three';
import type { TrackId } from '../shared/track';
import type { AirState } from '../shared/road-character';

export type { AirState };

/** Surface types used for grip, particles and audio. */
export type SurfaceType = 'asphalt' | 'dirt' | 'grass' | 'sand';

/** Anything the simulation can ask about the ground. */
export interface WorldSampler {
  /** World is a square from -size/2..size/2 on X and Z. */
  readonly size: number;
  /**
   * Optional playable half-extent for resets/teleports. When set, reset poses
   * are clamped inside the physical boundary barrier before depenetration.
   */
  readonly playableHalf?: number;
  heightAt(x: number, z: number): number;
  normalAt(x: number, z: number, out?: THREE.Vector3): THREE.Vector3;
  surfaceAt(x: number, z: number): SurfaceType;
  /** Cheap terrain-only height for the minimap relief basemap (no road blend). */
  reliefAt?(x: number, z: number): number;
  /**
   * Static base-terrain height for shared cartographic relief rasters: always
   * the static island regardless of the active streaming mode (endless /
   * circuit), so a background bake never mixes geometry from two worlds.
   */
  staticReliefAt?(x: number, z: number): number;
  /** Optional geographic biome id for telemetry, grip nuance and minimap tint. */
  biomeAt?(x: number, z: number): BiomeId;
  /** Optional stunt ramp surface query for ballistic airtime launches. */
  isRampAt?(x: number, z: number): boolean;
}

/** Geographic regions across the Horizon island and game modes. */
export type BiomeId =
  | 'alpine'
  | 'canyon'
  | 'coast'
  | 'valley'
  | 'town'
  | 'highway'
  | 'circuit'
  | 'endless';

/** Speedometer display units. */
export type SpeedUnits = 'kph' | 'mph';

/** Directional chassis damage fractions (0 = pristine, 1 = destroyed). */
export interface ZoneDamage {
  front: number;
  rear: number;
  left: number;
  right: number;
  engine: number;
}

/** Map marker descriptor for an engineered stunt ramp or jump feature. */
export interface StuntRampMarker {
  id: string;
  name: string;
  kind: 'kicker' | 'mega' | 'tabletop' | 'roller' | 'step-up' | 'bank';
  x: number;
  z: number;
  yaw: number;
  length: number;
  width: number;
  height: number;
}

/** Active or completed stunt callout shown on the HUD. */
export interface StuntCallout {
  label: string;
  detail: string;
  points: number;
  tier: 'normal' | 'great' | 'epic' | 'fail';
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

/** Collider schema v2 shape discriminators (additive; omitted = circle). */
export type ColliderShapeKind = 'circle' | 'capsule' | 'obb';

/**
 * Extended semantic tags for solid props/barriers. Legacy colliders may keep
 * using `ColliderKind`; v2 producers should set both `kind` (broad category)
 * and `tag` when a more specific damage/sound response is needed.
 */
export type ColliderTag =
  | ColliderKind
  | 'guardrail'
  | 'rail'
  | 'wall'
  | 'bench'
  | 'bale'
  | 'animal'
  | 'boundary'
  | 'curb'
  | 'pier'
  | 'median';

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
  /** Optional body mass (kg) of a moving collider for damage exchange. */
  mass?: number;

  /* ---- Schema v2 additive fields ---- */
  /** Stable identity for cooldown/contact arbitration (required for moving colliders). */
  id?: string;
  /** Footprint shape; defaults to 'circle' when omitted. */
  shape?: ColliderShapeKind;
  /** Capsule segment endpoints (world XZ) when shape === 'capsule'. */
  ax?: number;
  az?: number;
  bx?: number;
  bz?: number;
  /** Vertical span of the solid volume (m). Omitted = from y to y + height. */
  yMin?: number;
  yMax?: number;
  /** Previous-frame pose for swept moving-collider resolution. */
  prevX?: number;
  prevZ?: number;
  prevYaw?: number;
  /** Semantic tag for damage response/audio; defaults to `kind`. */
  tag?: ColliderTag;
}

export interface ColliderWorld {
  /** Fill `out` with colliders whose footprint overlaps the circle and return it. */
  queryNear(x: number, z: number, radius: number, out: Collider[]): Collider[];
  /**
   * Optional swept broadphase: fill `out` with colliders overlapping the
   * capsule swept by the circle from (x0,z0) to (x1,z1). Implementations that
   * omit it remain valid; the solver falls back to `queryNear` around the path.
   */
  querySwept?(
    x0: number,
    z0: number,
    x1: number,
    z1: number,
    radius: number,
    out: Collider[],
  ): Collider[];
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

  /* ---- Additive v0.6 contracts (optional until all producers migrate) ---- */
  vehicleId?: string;
  /** Current hit points; 0 = wrecked. */
  hp?: number;
  maxHp?: number;
  /** 'healthy' | 'light' | 'moderate' | 'heavy' | 'critical' | 'wrecked'. */
  damageStage?: string;
  wrecked?: boolean;
  /** HP/s currently being lost to critical leak / wear. */
  leakRate?: number;
  /** Current effective top speed after damage caps (km/h). */
  speedCapKph?: number;
  /** Current steering wheel angle (radians, + = right). */
  steerAngle?: number;
  /** Seconds of respawn invulnerability remaining (multiplayer). */
  invulnSeconds?: number;
  /** Live driver throttle input (0..1) for broadcast telemetry pedal bars. */
  throttleInput?: number;
  /** Live driver brake input (0..1) for broadcast telemetry pedal bars. */
  brakeInput?: number;

  /* ---- Overhaul telemetry: physics, stunts, aero & diagnostics ---- */
  /** Lateral G-force (Gs, + = cornering right). */
  gLat?: number;
  /** Longitudinal G-force (Gs, + = accelerating, - = braking). */
  gLong?: number;
  /** Dynamic turbo boost pressure (PSI, 0..24). */
  turboPsi?: number;
  /** Normalized rotor/pad brake temperature (0..1). */
  brakeTemp?: number;
  /** Signed body drift slip angle in degrees. */
  driftAngleDeg?: number;
  /** Active electronic driving aid flags. */
  absActive?: boolean;
  tcsActive?: boolean;
  escActive?: boolean;
  /** Directional chassis zone damage (0..1 each). */
  zoneDamage?: ZoneDamage;
  /** True when currently driving on an engineered stunt launch ramp. */
  onRamp?: boolean;
  /** RC-01 vertical state machine phase; `airborne` is `airState === 'airborne'`. */
  airState?: AirState;
  /** Live airtime duration in seconds (0 while grounded / in landing hold). */
  airTime?: number;
  /** Horizontal jump distance integrated during the current flight (m). */
  airDistance?: number;
  /** Peak clearance height above ground during current/last jump (m). */
  airPeakHeight?: number;
  /** Air time of the last counted jump (airTime >= 0.25 s). */
  lastAirTime?: number;
  /** Horizontal distance of the last counted jump (airTime >= 0.25 s, m). */
  lastAirDistance?: number;
  /** Signed vertical velocity at the last touchdown (negative = descending, m/s). */
  lastLandingVy?: number;
  /** Fractional horizontal speed scrub applied at the last touchdown (0..0.035). */
  lastLandingScrub?: number;
  /** Cumulative stunt & trick score for the run. */
  stuntScore?: number;
  /** Active trick combo multiplier (1..10). */
  stuntCombo?: number;
  /** Remaining combo window 0..1. */
  stuntComboTimer?: number;
  /** Active tricks performed during the current jump. */
  activeTricks?: readonly string[];
  /** Latest landed/failed stunt callout event. */
  lastStunt?: StuntCallout | null;
  /** Monotonic counter incremented when a new stunt callout fires. */
  stuntEventId?: number;
  /** Current world biome identifier. */
  biome?: BiomeId;
  /** Total best jump distance achieved this session (m). */
  bestJumpM?: number;
}

export interface HudData {
  telemetry: CarTelemetry;
  fps: number;
  /** 0..24 */
  timeOfDay: number;
  distanceKm: number;
  driftScore: number;
  /** Additive: active camera mode label for HUD/gamepad helpers. */
  cameraMode?: CameraMode;
  /** Additive: race / Time Trial overlay state. */
  race?: RaceHudData | null;
  /** Additive: true while the player car is wrecked (game over / respawn beat). */
  wrecked?: boolean;
}

/** Camera modes. Index order is the cycle used by KeyC / touch camera button. */
export type CameraMode = 'chase' | 'far' | 'hood' | 'driver';

/** Active world simulation backing the player. */
export type WorldKind = 'static' | 'endless' | 'circuit';

/** High-level play activities routed by main.ts. */
export type PlayMode = 'free' | 'sprint' | 'endless' | 'time-trial' | 'race';

export interface RaceStandingHud {
  id: string;
  name: string;
  position: number;
  lap: number;
  /** Gap to leader in seconds (estimated) or metres when no clock available. */
  gap?: number;
  finished?: boolean;
  finishTime?: number;
  bestLap?: number | null;
  isLocal?: boolean;
  vehicleId?: string;
  connected?: boolean;
}

export interface RaceHudData {
  mode: 'time-trial' | 'race';
  phase: 'lobby' | 'countdown' | 'racing' | 'finished';
  lap: number;
  totalLaps: number;
  position: number;
  totalRacers: number;
  raceTime: number;
  lapTime: number;
  lastLap: number | null;
  bestLap: number | null;
  /** Seconds remaining on the start countdown (0 when racing). */
  countdown: number;
  wrongWay: boolean;
  finished: boolean;
  finishTime: number;
  /** Additive v0.9 multiplayer: local racer was classified abandoned/DNF. */
  abandoned?: boolean;
  /** 0..2 current sector. */
  sector?: number;
  /** Seconds of respawn invulnerability remaining. */
  invulnSeconds?: number;
  /** True while waiting to auto-respawn after a multiplayer wreck. */
  respawning?: boolean;
  standings?: readonly RaceStandingHud[];
  /** Additive v0.7: saved time-trial records + new-record flags for the HUD. */
  recordBestLap?: number | null;
  recordBestTotal?: number | null;
  newBestLap?: boolean;
  newBestTotal?: boolean;
  /** Additive v0.8 multiplayer race: connection + latency telemetry. */
  connection?: 'connected' | 'reconnecting' | 'offline';
  latencyMs?: number;
  /** Additive v0.8 multiplayer race: 5-char room code for the HUD chip. */
  roomCode?: string;
  /** Additive v0.9 multiplayer: active track id and distance/progress. */
  track?: TrackId;
  distanceM?: number;
  progressM?: number;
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
  /** Additive v0.6: preferred camera mode (persisted; defaults to chase). */
  cameraMode?: CameraMode;
  /** Additive v0.6: reduced first-person head shake. */
  driverShake?: boolean;
  /** Speed display units ('kph' or 'mph'). */
  speedUnits?: SpeedUnits;
  /** Dynamic stunt / airtime camera widening. */
  stuntCam?: boolean;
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
  /** Additive v0.6: Horizon Ring solo Time Trial. */
  onStartTimeTrial?(): void;
  /** Additive v0.7: Multiplayer lobby entry. */
  onStartMultiplayer?(): void;
  /** Additive: quit to title from game over / results. */
  onQuitToTitle?(): void;
  /** Additive: leave the active multiplayer race. */
  onLeaveRace?(): void;
  /** Additive v0.6 garage: vehicle or paint selection changed (live preview). */
  onVehicleChange?(vehicleId: string, paint: number): void;
  /** Additive v0.7 garage: the garage sub-view opened/closed over a root view. */
  onGarageViewChange?(open: boolean, from: 'title' | 'pause'): void;
  /** Additive v0.6 camera settings: 4-mode selector. */
  onCameraModeChange?(mode: CameraMode): void;
  /** Additive v0.7 multiplayer: quick/create/join request from the lobby UI. */
  onRaceConnect?(request: RaceConnectRequest): void;
  /** Additive v0.7 multiplayer: local ready state / vehicle / paint (and host room config) changed in lobby. */
  onRaceReady?(
    ready: boolean,
    vehicleId: string,
    paint: number,
    laps?: number,
    track?: TrackId,
    distanceM?: number,
  ): void;
  /** Additive v0.7 multiplayer: host starts the race with selected laps (v0.9 track/distance). */
  onRaceStart?(laps: number, track?: TrackId, distanceM?: number): void;
  /** Additive v0.7 multiplayer: rematch from results (host); false when not sent. */
  onRaceRematch?(): boolean | void;
  /** Additive v0.7 multiplayer: leave room / disconnect from lobby or race. */
  onRaceLeave?(): void;
  /** Additive v0.8 multiplayer: lobby display-name edited locally. */
  onPlayerNameChange?(name: string): void;
  /** Additive: open the full-screen world map from the pause menu. */
  onOpenMap?(): void;
}

export interface RaceConnectRequest {
  mode: 'quick' | 'create' | 'join';
  roomCode?: string;
  name: string;
  vehicleId: string;
  paint: number;
  /** Host preferences for create/quick (ignored when joining an existing room). */
  laps?: number;
  track?: TrackId;
  distanceM?: number;
}

export interface LobbyPlayerView {
  id: string;
  name: string;
  vehicleId: string;
  paint: number;
  ready: boolean;
  host: boolean;
  connected: boolean;
}

export interface LobbyView {
  roomCode: string;
  hostId: string | null;
  players: readonly LobbyPlayerView[];
  laps: number;
  /** v0.9 multi-track room config. */
  track: TrackId;
  distanceM: number;
  phase: 'lobby' | 'countdown' | 'racing' | 'finished';
  /** Seconds remaining on countdown when phase === 'countdown'. */
  countdown?: number;
  maxPlayers: number;
  /** Local player id (for host detection in UI). */
  localId?: string;
}

export interface RaceResultRow {
  position: number;
  id: string;
  name: string;
  vehicleId: string;
  bestLap: number | null;
  lastLap?: number | null;
  totalTime: number | null;
  finished: boolean;
  abandoned?: boolean;
  isLocal?: boolean;
}

export interface RaceResultsView {
  mode: 'time-trial' | 'race';
  rows: readonly RaceResultRow[];
  winnerName?: string;
  /** Time Trial only: new personal best flag. */
  newBest?: boolean;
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

/* ------------------------------------------------------------------ */
/* Additive v0.6 contracts (shared damage / race / multiplayer)        */
/* ------------------------------------------------------------------ */

/** Normalized driving command used by local input, bots and netcode. */
export interface DriveInput {
  /** -1..1 */
  steer: number;
  /** 0..1 */
  throttle: number;
  /** 0..1 */
  brake: number;
  handbrake: boolean;
  boost: boolean;
  /** Optional horn (local player only). */
  horn?: boolean;
}

export type ImpactDirectionName = 'front' | 'front-corner' | 'side' | 'rear' | 'rear-corner';

/** Structured impact emitted by the car solver once per contact event. */
export interface ImpactEvent {
  /** Semantic collider tag (or 'traffic' / 'boundary'). */
  kind: ColliderTag | ImpactKind;
  /** Stable collider id when available (traffic car / prop instance). */
  colliderId?: string;
  /** Closing speed along the contact normal (m/s, >= 0). */
  closingSpeed: number;
  /** Impact intensity 0..1 used for camera shake/FX. */
  intensity: number;
  /** Damage after invulnerability checks (HP units, >= 0). */
  hpLoss: number;
  /** Contact direction in the player's local frame. */
  direction: ImpactDirectionName;
  /** World contact point. */
  x: number;
  y: number;
  z: number;
  /** Contact normal pointing away from the obstacle toward the player body. */
  nx: number;
  nz: number;
}

/** Data shown on the single-player Game Over overlay. */
export interface GameOverSummary {
  vehicleId: string;
  distanceKm: number;
  topSpeedKph: number;
  driftScore: number;
  cause: string;
  /** Total play time in seconds when available. */
  playTime?: number;
  /** Run context the wreck happened in, so Restart resumes the same mode. */
  runMode?: PlayMode;
}

/** Windowing/game-over snapshot flags exposed by QA hooks. */
export interface SessionFlags {
  mode: PlayMode;
  worldKind: WorldKind;
  paused: boolean;
  wrecked: boolean;
  /** True during the fatal slow-motion GAME OVER cue before Game Over opens. */
  wasted: boolean;
  gameOver: boolean;
  raceActive: boolean;
}
