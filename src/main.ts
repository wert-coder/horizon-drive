import * as THREE from 'three';
import { Engine } from './core/engine';
import { Input, isEditableTarget } from './core/input';
import { PerfDebug, type PerfDebugSnapshot } from './core/perf-debug';
import type {
  CameraMode,
  CarControls,
  Collider,
  ColliderKind,
  ColliderWorld,
  GameOverSummary,
  GameSettings,
  HudData,
  RaceConnectRequest,
  RaceHudData,
  SessionFlags,
  WorldSampler,
} from './core/types';
import { Terrain } from './world/terrain';
import { Roads } from './world/roads';
import type { RoadSurfaceHit } from './world/roads';
import { profileFor, type RoadProfile } from './shared/road-profile';
import {
  ROAD_CATALOG,
  ROAD_FEATURE_KINDS,
  activeFeatureAt,
  airToastText,
  endlessActiveFeatureAt,
  endlessDeckHash,
  endlessDeckWindow,
  endlessFeatureGrade,
  endlessFeatureLift,
  evaluateFeature,
  featureEnd,
  featureFootprint,
  roadCatalogHash,
  type AirState,
  type EndlessDeckWindow,
  type RoadFeature,
  type RoadFeatureKind,
  type RoadFeatureSample,
} from './shared/road-character';
import { PropSystem } from './world/props';
import { AmalfiStructures } from './world/amalfi';
import { StuntPark, type RampSample } from './world/stunts';
import { SkySystem } from './world/sky';
import { WildlifeSystem } from './world/wildlife';
import { Car } from './vehicle/car';
import { TrafficSystem } from './vehicle/traffic';
import type {
  TrafficCarState,
  TrafficScenarioMode,
  TrafficScenarioResult,
} from './vehicle/traffic';
import { ChaseCamera } from './camera/chase';
import { HUD } from './ui/hud';
import { TelemetryOverlay } from './ui/telemetry-overlay';
import { GpsRouter } from './navigation/gps';
import { WorldMapOverlay } from './ui/world-map';
import { Menus } from './ui/menus';
import { TouchControls } from './ui/touch';
import { EngineAudio, type AudioDebugPatch, type AudioDebugState } from './audio/engine-audio';
import { SaveSystem } from './save/save';
import type { SaveData } from './save/save';
import { SprintMode } from './game/sprint';
import { EndlessDrive, ENDLESS_START_LATERAL } from './game/endless';
import type { EndlessNpcStageResult } from './game/endless';
import { CircuitWorld, type CircuitState } from './game/circuit';
import { normalizeTrackId, trackOffsetPose, type TrackId } from './shared/track';
import { RaceSession, type RaceState } from './game/race-session';
import {
  RaceClient,
  type MultiplayerPhase,
  type RaceClientEvent,
  type RaceLocalSample,
} from './net/race-client';
import { RACE_RULES } from './shared/race-rules';
import type { RoomConnectionStatus } from './net/room-client';
import { ShowroomPreview, type ShowroomState } from './vehicle/showroom';
import { SpeedWind } from './fx/speed-wind';
import {
  colliderPointDistance,
  segmentColliderDistance,
} from './shared/collision';
import {
  DEFAULT_VEHICLE_ID,
  clampVehicleId,
  specOf,
  type VehicleId,
} from './shared/vehicle-specs';
import { createEnvironmentRuntimeState, resetEnvironmentRuntime, updateEndlessEnvironmentRuntime, snapshotEnvironmentRuntime } from './world/environment-runtime';

/* PF-00 performance instrumentation (measurement only; read by qa:perf). */
const perf = new PerfDebug();
perf.markScriptStart();

const canvas = document.getElementById('game') as HTMLCanvasElement;
const hudRoot = document.getElementById('hud') as HTMLElement;
const menuRoot = document.getElementById('menu') as HTMLElement;

const engine = new Engine(canvas);
const { scene, camera } = engine;

const save = new SaveSystem();
const defaultSettings: GameSettings = {
  quality: 'high',
  volume: 0.7,
  muted: false,
  steerSensitivity: 1,
  dayCycleMinutes: 24,
  fov: 62,
  cameraShake: 0.6,
  cameraMode: 'chase',
  driverShake: true,
  speedUnits: 'kph',
};
const settings: GameSettings = { ...defaultSettings, ...(save.loadSettings() ?? {}) };

/** Persisted garage selection (save v2), used for new runs and live preview. */
const initialSave = save.load();
let garageVehicle: VehicleId = clampVehicleId(
  initialSave?.vehicleId ?? DEFAULT_VEHICLE_ID,
  DEFAULT_VEHICLE_ID,
);
let garagePaint: number =
  initialSave && initialSave.vehicleId === garageVehicle
    ? initialSave.paint
    : specOf(garageVehicle).defaultPaint;
let playerName = initialSave?.playerName ?? '';

const terrain = new Terrain(scene);
const roads = new Roads(scene, terrain);
terrain.setRoads(roads);
const props = new PropSystem(scene, terrain, roads);
const amalfi = new AmalfiStructures(scene, terrain, roads);
const stunts = new StuntPark(scene, terrain, roads);
const sky = new SkySystem(scene);
/* Static-obstacle probe for lane clearance (reuses one scratch array). */
const laneProbeScratch: Collider[] = [];
const traffic = new TrafficSystem(scene, terrain, roads, (x, z, radius) => {
  const hits = props.queryNear(x, z, radius, laneProbeScratch);
  for (let i = 0; i < hits.length; i++) {
    if (hits[i].kind !== 'traffic') return true;
  }
  return false;
});
const wildlife = new WildlifeSystem(scene, terrain, roads);
const endless = new EndlessDrive(scene, terrain, roads);
const circuit = new CircuitWorld(scene, roads);
const envRuntime = createEnvironmentRuntimeState();
const race = new RaceSession(circuit, save);
const showroom = new ShowroomPreview(engine);

/**
 * World sampler router: the active world (Horizon Ring circuit, endless
 * highway, or static terrain) owns the ground; collider/camera queries route
 * through the same facade.
 */
const rampSampleScratch: RampSample = {
  height: 0,
  nx: 0,
  ny: 1,
  nz: 0,
  onRamp: false,
  isLip: false,
  kind: 'kicker',
};

/* QA-only synthetic road-character profile (`__HD__.setAirtimeProfile`).
 * Inert unless a spec is installed: all world samplers bypass it when null.
 * Surface is `baseY + Σ feature lift` along +Z from `z0`, with an analytic
 * normal from the summed feature grade. No three.js/world mutation. */
const QA_AIRTIME_DEFAULT_BASE_Y = 600;
interface AirtimeProfileState {
  baseY: number;
  z0: number;
  features: RoadFeature[];
}
let qaAirtimeProfile: AirtimeProfileState | null = null;
const qaAirtimeFeatureSample: RoadFeatureSample = { lift: 0, grade: 0, active: false };
const qaAirtimeFeatureTmp: RoadFeatureSample = { lift: 0, grade: 0, active: false };
function qaAirtimeEval(z: number): RoadFeatureSample {
  qaAirtimeFeatureSample.lift = 0;
  qaAirtimeFeatureSample.grade = 0;
  qaAirtimeFeatureSample.active = false;
  const profile = qaAirtimeProfile;
  if (!profile) return qaAirtimeFeatureSample;
  const s = z - profile.z0;
  for (let i = 0; i < profile.features.length; i++) {
    const f = profile.features[i];
    const tmp = evaluateFeature(f, s, qaAirtimeFeatureTmp);
    if (tmp.active) {
      qaAirtimeFeatureSample.lift += tmp.lift;
      qaAirtimeFeatureSample.grade += tmp.grade;
      qaAirtimeFeatureSample.active = true;
    }
  }
  return qaAirtimeFeatureSample;
}
function qaAirtimeActiveFeature(z: number): RoadFeature | null {
  const profile = qaAirtimeProfile;
  if (!profile) return null;
  const s = z - profile.z0;
  for (let i = 0; i < profile.features.length; i++) {
    const f = profile.features[i];
    const u = s - f.start;
    if (u > 0 && u < featureFootprint(f)) return f;
  }
  return null;
}
function summarizeAirtimeFeature(f: RoadFeature): AirtimeFeatureSummary {
  return {
    id: f.id,
    kind: f.kind,
    splineId: f.splineId,
    start: f.start,
    end: featureEnd(f),
    ramp: f.ramp,
    top: f.top,
    down: f.down,
    height: f.height,
    waves: f.waves ?? 0,
  };
}
const airtimeRoadScratch: RoadSurfaceHit[] = [];

const world: WorldSampler = {
  get size() {
    return circuit.active ? circuit.size : endless.active ? endless.size : terrain.size;
  },
  get playableHalf() {
    /* Endless/circuit clamp themselves; static terrain keeps the prop bounds. */
    if (circuit.active) return undefined;
    return endless.active ? undefined : props.playableHalf;
  },
  heightAt(x, z) {
    if (qaAirtimeProfile) return qaAirtimeProfile.baseY + qaAirtimeEval(z).lift;
    if (circuit.active) return circuit.heightAt(x, z);
    if (endless.active) return endless.heightAt(x, z);
    const ground = terrain.heightAt(x, z);
    if (stunts.sampleAt(x, z, rampSampleScratch) && rampSampleScratch.height > ground) {
      return rampSampleScratch.height;
    }
    return ground;
  },
  normalAt(x, z, out) {
    if (qaAirtimeProfile) {
      /* Surface y = f(z): tangent (0, f′(z), 1), normal ∝ (0, 1, −f′(z)). */
      const grade = qaAirtimeEval(z).grade;
      const target = out ?? new THREE.Vector3();
      return target.set(0, 1, -grade).normalize();
    }
    if (circuit.active) return circuit.normalAt(x, z, out);
    if (endless.active) return endless.normalAt(x, z, out);
    const ground = terrain.heightAt(x, z);
    if (stunts.sampleAt(x, z, rampSampleScratch) && rampSampleScratch.height >= ground - 0.12) {
      const target = out ?? new THREE.Vector3();
      return target.set(rampSampleScratch.nx, rampSampleScratch.ny, rampSampleScratch.nz);
    }
    return terrain.normalAt(x, z, out);
  },
  surfaceAt(x, z) {
    if (qaAirtimeProfile) return 'asphalt';
    if (circuit.active) return circuit.surfaceAt(x, z);
    if (endless.active) return endless.surfaceAt(x, z);
    if (stunts.sampleAt(x, z, rampSampleScratch)) {
      const ground = terrain.heightAt(x, z);
      if (rampSampleScratch.height >= ground - 0.12) return 'asphalt';
    }
    return terrain.surfaceAt(x, z);
  },
  reliefAt(x, z) {
    if (qaAirtimeProfile) return qaAirtimeProfile.baseY + qaAirtimeEval(z).lift;
    if (circuit.active) return circuit.heightAt(x, z);
    return endless.active ? endless.heightAt(x, z) : terrain.baseHeightAt(x, z);
  },
  staticReliefAt(x, z) {
    return terrain.baseHeightAt(x, z);
  },
  biomeAt(x, z) {
    if (qaAirtimeProfile) return 'valley';
    if (circuit.active) return 'circuit';
    if (endless.active) return 'endless';
    return terrain.biomeAt(x, z);
  },
  isRampAt(x, z) {
    if (qaAirtimeProfile) return false;
    if (circuit.active || endless.active) return false;
    return stunts.sampleAt(x, z, rampSampleScratch);
  },
};

// Static props + dynamic traffic + grazing deer colliders. While the endless
// highway is active the hidden static world contributes no colliders at all.
// `trafficEnabled` is a QA-only switch used by `qa:handling` so grip probes
// run on an empty road instead of colliding with random AI cars.
let trafficEnabled = true;

/* QA-only kinematic collider (`stageMover`) for moving-collider solver
 * tests. It is not part of normal gameplay and must be cleared explicitly. */
let qaMover: Collider | null = null;
let qaMoverYawRate = 0;
let simPaused = false;
const qaControls: CarControls = {
  steer: 0,
  throttle: 0,
  brake: 0,
  handbrake: false,
  boost: false,
  horn: false,
};
const qaColliderScratch: Collider[] = [];
const impactLog: Array<{
  kind: string;
  colliderId: string | null;
  closingSpeed: number;
  intensity: number;
  hpLoss: number;
  direction: string;
  x: number;
  z: number;
  nx: number;
  nz: number;
}> = [];
const IMPACT_LOG_LIMIT = 96;

function advanceQaMover(dt: number): void {
  const m = qaMover;
  if (!m) return;
  m.prevX = m.x;
  m.prevZ = m.z;
  m.prevYaw = m.yaw ?? 0;
  m.x += (m.vx ?? 0) * dt;
  m.z += (m.vz ?? 0) * dt;
  if (qaMoverYawRate !== 0) m.yaw = (m.yaw ?? 0) + qaMoverYawRate * dt;
}

// Declared before the car/collider facade so the Car constructor's initial
// reset never reads these bindings in their temporal dead zone.
let mpInWorld = false;
let mpLeavePrompt = false;

const carColliders: ColliderWorld = {
  queryNear(x, z, radius, out) {
    if (circuit.active) {
      circuit.queryNear(x, z, radius, out);
    } else if (endless.active) {
      endless.queryNear(x, z, radius, out);
    } else {
      props.queryNear(x, z, radius, out);
      amalfi.queryNear(x, z, radius, out);
      if (trafficEnabled) traffic.queryNear(x, z, radius, out);
      wildlife.queryNear(x, z, radius, out);
    }
    // v0.9: live remote racers are moving colliders (both MP worlds).
    if (mpInWorld) mp.queryNear(x, z, radius, out);
    if (qaMover && colliderPointDistance(x, z, qaMover) <= radius && !out.includes(qaMover)) {
      out.push(qaMover);
    }
    return out;
  },
  querySwept(x0, z0, x1, z1, radius, out) {
    if (circuit.active) {
      circuit.querySwept(x0, z0, x1, z1, radius, out);
    } else if (endless.active) {
      endless.querySwept(x0, z0, x1, z1, radius, out);
    } else {
      props.querySwept(x0, z0, x1, z1, radius, out);
      amalfi.querySwept(x0, z0, x1, z1, radius, out);
      if (trafficEnabled) traffic.querySwept(x0, z0, x1, z1, radius, out);
      wildlife.querySwept(x0, z0, x1, z1, radius, out);
    }
    if (mpInWorld) mp.querySwept(x0, z0, x1, z1, radius, out);
    if (
      qaMover &&
      segmentColliderDistance(x0, z0, x1, z1, qaMover) <= radius &&
      !out.includes(qaMover)
    ) {
      out.push(qaMover);
    }
    return out;
  },
};

const car = new Car(scene, world, roads, carColliders);
const chase = new ChaseCamera(camera, car, world, carColliders);
const wind = new SpeedWind(scene, camera);
const input = new Input(window);
const hud = new HUD(hudRoot, roads, world);
const telemetryHud = new TelemetryOverlay(hudRoot);
telemetryHud.setUnits(settings.speedUnits ?? 'kph');
const rampMarkers = stunts.getMarkers();
hud.setRampMarkers(rampMarkers);
hud.setTunnels(amalfi.tunnelInfos);
telemetryHud.setRampMarkers(rampMarkers);

// Road-graph A* GPS router + interactive full-island world map (M key).
const gps = new GpsRouter(roads);
let gpsTimer = 0;

const worldMap = new WorldMapOverlay(document.body, world, roads, gps, terrain.seaLevel, {
  onWaypointChange: (wp) => {
    const t = car.telemetry;
    const route = gps.setWaypoint(t.position.x, t.position.z, wp);
    hud.setGpsRoute(route);
    if (wp) hud.toastInstant(`GPS \u00b7 ${wp.label.toUpperCase()}`);
    else hud.toastInstant('GPS CLEARED');
  },
  onFastTravel: (x, z) => {
    if (circuit.active || endless.active || mpInWorld || sprint.isActive()) {
      hud.toastInstant('FAST TRAVEL LOCKED');
      return;
    }
    const pose = gps.nearestRoadPose(x, z);
    const y = world.heightAt(pose.x, pose.z);
    car.reset(new THREE.Vector3(pose.x, y, pose.z), pose.yaw);
    chase.snap();
    gps.update(pose.x, pose.z);
    hud.setGpsRoute(gps.getRoute());
    hud.toastInstant('FAST TRAVELED');
  },
  onClose: () => closeWorldMap(),
});
worldMap.setRampMarkers(rampMarkers);
worldMap.setTunnels(amalfi.tunnelInfos);
worldMap.setUnits(settings.speedUnits ?? 'kph');

function worldMapAllowed(): boolean {
  return (mode === 'playing' || mode === 'paused') && !mpInWorld && !endless.active && !circuit.active;
}

function openWorldMap(): void {
  if (worldMap.isOpen() || !worldMapAllowed()) return;
  const t = car.telemetry;
  const yaw = Math.atan2(t.forward.x, t.forward.z);
  // Viewing the map is allowed mid-Sprint, but fast travel would cheat the
  // timed gate run, so lock teleport travel whenever the timed run is live.
  const travelLocked = sprint.isActive();
  worldMap.setTravelAllowed(
    !travelLocked,
    travelLocked ? 'FAST TRAVEL LOCKED · HORIZON SPRINT' : 'FAST TRAVEL LOCKED',
  );
  worldMap.setOpen(true, t.position.x, t.position.z, yaw);
  hud.closeMapPeek();
  if (mode === 'paused') menus.hide();
  (document.activeElement as HTMLElement | null)?.blur?.();
  // The map overlay owns the keyboard while open (M/Esc close it, C centres
  // on the car, R resets the view) — never also pause, mute or reset the car.
  input.blocked = true;
}

function closeWorldMap(restorePauseMenu = true): void {
  if (!worldMap.isOpen()) return;
  const t = car.telemetry;
  const yaw = Math.atan2(t.forward.x, t.forward.z);
  worldMap.setOpen(false, t.position.x, t.position.z, yaw);
  input.blocked = false;
  if (!mpInWorld && !endless.active && !circuit.active) {
    const res = gps.update(t.position.x, t.position.z);
    hud.setGpsRoute(gps.getRoute());
    if (res?.arrived && res.label) worldMap.clearSelection();
  }
  worldMap.refreshRoute();
  if (restorePauseMenu && mode === 'paused') {
    menus.showPause(activeRunMode());
    audio.setPaused(true);
  }
}

function toggleWorldMap(): void {
  if (worldMap.isOpen()) closeWorldMap();
  else openWorldMap();
}

hud.setOnMapClick(() => toggleWorldMap());
hud.setTrafficProvider((out) => {
  if (endless.active || circuit.active || !trafficEnabled) return;
  const cars = traffic.mapTrafficState(false);
  for (let i = 0; i < cars.length; i++) {
    const c = cars[i];
    out.push(c.x, c.z, c.yaw, 0);
  }
});

const audio = new EngineAudio();
const neutralControls: CarControls = {
  steer: 0,
  throttle: 0,
  brake: 0,
  handbrake: false,
  boost: false,
  horn: false,
};
car.onCrash = (intensity) => {
  chase.shake(intensity);
  engine.flashImpact(intensity);
};
car.onImpact = (event) => {
  impactLog.push({
    kind: String(event.kind),
    colliderId: event.colliderId ?? null,
    closingSpeed: +event.closingSpeed.toFixed(3),
    intensity: +event.intensity.toFixed(3),
    hpLoss: +event.hpLoss.toFixed(3),
    direction: String(event.direction),
    x: +event.x.toFixed(2),
    z: +event.z.toFixed(2),
    nx: +event.nx.toFixed(3),
    nz: +event.nz.toFixed(3),
  });
  if (impactLog.length > IMPACT_LOG_LIMIT) impactLog.shift();
  const pos = car.telemetry.position;
  if (mpInWorld) {
    // W22 multiplayer: authoritative HP/damage arrives as server `damage`
    // events (-> hud.flashMultiplayerDamage), so local impacts only report
    // wall contacts / remote-car contacts and keep physical audio/shake.
    if (event.kind === 'wall') {
      mp.reportWallHit(event.closingSpeed, event.nx, event.nz, event.x, event.z);
    } else if (event.colliderId && event.colliderId.startsWith('mp-remote-')) {
      const targetId = Number.parseInt(event.colliderId.slice('mp-remote-'.length), 10);
      if (Number.isFinite(targetId)) {
        mp.reportCarHit(targetId, event.closingSpeed, event.nx, event.nz, event.x, event.z);
      }
    }
    audio.crash(event.intensity, String(event.kind), event.hpLoss);
    return;
  }
  const forward = car.telemetry.forward;
  const rightX = forward.z;
  const rightZ = -forward.x;
  const dx = event.x - pos.x;
  const dz = event.z - pos.z;
  const localLat = dx * rightX + dz * rightZ;
  const side: 'left' | 'right' | undefined =
    localLat > 0.08 ? 'left' : localLat < -0.08 ? 'right' : undefined;
  hud.crash(event.intensity, event.hpLoss, event.direction, side);
  audio.crash(event.intensity, String(event.kind), event.hpLoss);
};
car.onWreck = (cause) => {
  triggerGameOver(cause);
};
let airToastCount = 0;
let lastAirToast: string | null = null;
car.onLanding = (landingVy, airTime, airDistance) => {
  /* RC-04 landing feedback: camera thump scaled by impact (shake-off still
   * applies inside the chase camera via its shake scale), an optional landing
   * audio thump on existing buses, and one text toast per counted jump. */
  const impact = Math.max(0, Math.min(-landingVy / 14, 1));
  const strength = impact * 0.45;
  if (strength > 0) chase.shake(strength);
  if (impact > 0.04) audio.landing(impact);
  const toast = airToastText(airTime, airDistance);
  if (toast) {
    airToastCount++;
    lastAirToast = toast;
    hud.toast(toast);
  }
};

const sprintRoot = document.createElement('div');
sprintRoot.id = 'sprint';
document.body.appendChild(sprintRoot);
const sprint = new SprintMode(scene, terrain, roads, sprintRoot, {
  onRestart: () => startSprint(),
  onMenu: () => togglePause(),
});

const menus = new Menus(
  menuRoot,
  {
    onStartNew: () => startNew(),
    onContinue: () => continueGame(),
    onStartEndless: () => startEndless(),
    onStartSprint: () => startSprint(),
    onStartTimeTrial: () => startTimeTrial(),
    onRestart: () => restartGame(),
    onSaveQuit: () => saveAndQuit(),
    onQuitToTitle: () => quitToTitle(false),
    onSettingsChange: (updated) => applySettings(updated),
    onVehicleChange: (vehicleId, paint) => selectGarageVehicle(vehicleId, paint),
    onGarageViewChange: (open, from) => onGarageViewChange(open, from),
    onCameraModeChange: (cameraMode) => announceCameraMode(cameraMode),
    onStartMultiplayer: () => onMultiplayerMenuOpened(),
    onLeaveRace: () => leaveMultiplayer(),
    onRaceLeave: () => leaveMultiplayer(),
    onRaceConnect: (request) => connectMultiplayer(request),
    onRaceReady: (ready, vehicleId, paint, laps, track, distanceM) =>
      onMultiplayerReady(ready, vehicleId, paint, laps, track, distanceM),
    onRaceStart: (laps, track, distanceM) => onMultiplayerStart(laps, track, distanceM),
    onRaceRematch: () => mp.sendReturnLobby(),
    onPlayerNameChange: (name) => {
      playerName = name.slice(0, 14);
    },
    onResume: () => handleResumeRequest(),
    onOpenMap: () => openWorldMap(),
  },
  settings,
);

/**
 * Live multiplayer client (W21): lobby roster, countdown lock, 20 Hz
 * input/state streaming, remote-car interpolation and echo reconciliation.
 * Menu callbacks and the frame loop below own the world transition into the
 * Horizon Ring circuit; single-player Time Trial stays untouched.
 */
const mp = new RaceClient(scene, {
  onStatus: (status, error) => onMultiplayerStatus(status, error),
  onLobby: (view) => {
    menus.setMultiplayerLobby(view);
  },
  onPhase: (phase) => onMultiplayerPhase(phase),
  onError: (code, message) => {
    if (code === 'not_host' || code === 'bad_message' || code === 'bad_phase') {
      menus.setMultiplayerNotice(message);
    }
  },
  onSnap: (x, y, z, yaw) => snapMultiplayerLocal(x, y, z, yaw),
  onEvent: (ev) => onMultiplayerEvent(ev),
  onRespawn: (info) => {
    if (!info.isLocal) return;
    // W22: onSnap already zeroed velocity + snapped the camera; apply the
    // authoritative HP / invuln grace and restore boost after a real wreck.
    car.applyServerHp(info.hp);
    car.setServerInvuln(info.invulnSeconds);
    if (info.restoreBoost) car.setBoost(RACE_RULES.respawnBoostFraction);
    hud.clearMultiplayerToast();
  },
  onResults: (standings) => {
    menus.showMultiplayerResults(standings, { localId: mp.currentPlayerId });
  },
});

/** W22: local/remote server race events -> HUD toasts, damage flash, car HP. */
function onMultiplayerEvent(ev: RaceClientEvent): void {
  const localId = mp.currentPlayerId;
  const isLocal = 'id' in ev && localId !== null && ev.id === localId;
  switch (ev.type) {
    case 'damage':
      if (isLocal) {
        car.applyServerHp(ev.hp);
        hud.flashMultiplayerDamage(ev.amount);
      }
      break;
    case 'wreck':
      if (isLocal) {
        car.applyServerHp(0, ev.cause);
        hud.notifyMultiplayerEvent({ type: 'wreck', isLocal: true });
      }
      break;
    case 'lap':
      // Sprint finish emits a completion split alongside `finish`; only the
      // lap circuit shows the lap-count toast.
      if (isLocal && mp.currentTrack !== 'highway') {
        hud.notifyMultiplayerEvent({
          type: 'lap',
          isLocal: true,
          lap: ev.lap,
          totalLaps: mp.currentLaps,
        });
      }
      break;
    case 'finish':
      if (isLocal) {
        hud.notifyMultiplayerEvent({ type: 'finish', isLocal: true, position: ev.position });
      }
      break;
    case 'wrongWay':
      if (isLocal && ev.wrongWay) {
        hud.notifyMultiplayerEvent({ type: 'wrongWay', isLocal: true });
      }
      break;
    case 'playerJoined':
      hud.notifyMultiplayerEvent({ type: 'playerJoined', name: ev.name });
      break;
    case 'playerLeft':
      hud.notifyMultiplayerEvent({ type: 'playerLeft', name: ev.name });
      break;
    case 'hit':
      // Informational: HP/flash feedback comes from the following `damage` events.
      break;
    default:
      break; // respawn / raceEnd handled via HUD data + onRespawn/onResults
  }
}

/** Reused per-frame sample handed to the race client (allocation-free). */
const mpSample: RaceLocalSample = {
  x: 0,
  z: 0,
  y: 0,
  yaw: 0,
  vx: 0,
  vz: 0,
  steerAngle: 0,
  controls: neutralControls,
  boosting: false,
  drifting: false,
  hp: 0,
};
/** Mirrors car.ts STATIC_SAG (GRAVITY / 75) for ground-contact elevation. */
const MP_STATIC_SAG = 9.81 / 75;

type Mode = 'title' | 'playing' | 'paused' | 'wasted' | 'gameover';
let mode: Mode = 'title';
let gameOverSummary: GameOverSummary | null = null;
let sessionTime = 0;

/* Fatal crash slow-motion ("GAME OVER") cue: real-time length, simulation time
 * scale and the wreck-slide fraction the brake assist stops within. Game Over
 * opens only when this cue finishes. */
const WASTED_DURATION = 4.2;
const WASTED_TIME_SCALE = 0.2;
const WASTED_SLIDE_FRACTION = 0.72;
const WASTED_CAMERA_ORBIT = 0.34;
const WASTED_CAMERA_PULL = 1.7;
const WASTED_CAMERA_RISE = 0.65;
const WASTED_CAMERA_FOV = 52;
let wastedElapsed = 0;
let wastedStartMs = 0;
let wastedCamAzimuth = 0;
let wastedCamRadius = 7.4;
let wastedCamHeight = 2.6;
let wastedCamFovStart = 62;
let reducedMotion = false;
try {
  reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
} catch {
  reducedMotion = false;
}
const wastedAnchor = new THREE.Vector3();
const wastedLook = new THREE.Vector3();

/** Keep HUD/audio/wind specs in sync with the active car. */
function syncVehicleRefs(): void {
  const spec = car.getVehicleSpec();
  wind.setReference(spec.speedWindRefKph);
}

let garageOpenFrom: 'title' | 'pause' | null = null;

/** Frame the showroom camera to the garage stage element (CSS px). */
function updateShowroomStage(): void {
  if (!garageOpenFrom) return;
  showroom.setStageRect(menus.garageStageRect());
}

/**
 * Garage sub-view open/close (title + pause). Opening renders the dedicated
 * showroom studio with the pending selection; closing restores the exact
 * game/title view (camera untouched).
 */
function onGarageViewChange(open: boolean, from: 'title' | 'pause'): void {
  if (open) {
    garageOpenFrom = from;
    // The showroom replaces the game view: hide the driving HUD so it never
    // floats over the studio stage (the garage scrim is nearly transparent).
    if (from === 'pause') {
      hud.setVisible(false);
      telemetryHud.setVisible(false);
    }
    showroom.setSelection(garageVehicle, garagePaint);
    showroom.setActive(true);
    updateShowroomStage();
  } else {
    garageOpenFrom = null;
    showroom.setActive(false);
    showroom.setStageRect(null);
    if (from === 'pause' && mode === 'paused') {
      hud.setVisible(true);
      telemetryHud.setVisible(true);
    }
  }
}

/**
 * Garage selection callback (title/pause). In the title the parked car swaps
 * live; mid-run the change applies on restart/next drive (Menus shows a note).
 * The showroom preview always swaps immediately to the pending selection.
 */
function selectGarageVehicle(vehicleId: string, paint: number): void {
  const id = clampVehicleId(vehicleId, garageVehicle);
  const spec = specOf(id);
  garageVehicle = id;
  garagePaint =
    Number.isFinite(paint) && spec.paints.includes(paint) ? paint : spec.defaultPaint;
  if (mode === 'title') {
    car.setVehicle(garageVehicle, garagePaint);
    syncVehicleRefs();
    chase.snap();
  }
  if (garageOpenFrom) {
    showroom.setSelection(garageVehicle, garagePaint);
    updateShowroomStage();
  }
}

const CAMERA_LABELS: Readonly<Record<CameraMode, string>> = {
  chase: 'CHASE',
  far: 'FAR',
  hood: 'HOOD',
  driver: 'DRIVER',
};

/** Short HUD toast naming the active camera mode (keyboard C / touch / settings). */
function announceCameraMode(cameraMode: CameraMode = chase.getMode()): void {
  if (mode !== 'playing' && mode !== 'paused') return;
  hud.toastInstant(`CAMERA \u00b7 ${CAMERA_LABELS[cameraMode]}`);
}

/** Persist the chosen camera mode when the player cycles with C / touch. */
function onCameraCycled(): void {
  settings.cameraMode = chase.getMode();
  save.saveSettings(settings);
  menus.setSettings(settings);
  announceCameraMode();
}

const touch = new TouchControls(input.touch, {
  onCamera: () => {
    if (mode === 'playing' || mode === 'paused') {
      chase.toggle();
      onCameraCycled();
    }
  },
  onPause: () => togglePause(),
});
let stats = { distanceKm: 0, topSpeedKph: 0, driftScore: 0 };
let autosaveTimer = 20;
let fps = 60;
let titleOrbit = 0;
let freeCamPos: THREE.Vector3 | null = null;
let freeCamLook = new THREE.Vector3();

const spawn = findSpawn();

function findSpawn(): { position: THREE.Vector3; yaw: number } {
  const hit = roads.closest(0, 0, 6000);
  if (hit) {
    const position = hit.point.clone();
    position.y = terrain.heightAt(position.x, position.z);
    return { position, yaw: Math.atan2(hit.tangent.x, hit.tangent.z) };
  }
  return { position: new THREE.Vector3(0, terrain.heightAt(0, 0), 0), yaw: 0 };
}

/** 0 in daylight, 1 after dark, smooth through dawn and dusk. */
function nightAmount(hours: number): number {
  const elevation = Math.sin(((hours - 6) / 12) * Math.PI);
  return 1 - THREE.MathUtils.smoothstep(elevation, -0.18, 0.02);
}

function applySettings(updated: GameSettings): void {
  Object.assign(settings, updated);
  save.saveSettings(settings);
  engine.setQuality(settings.quality);
  audio.setSettings(settings.volume, settings.muted);
  input.steerSensitivity = settings.steerSensitivity;
  applyCameraSettings();
  sky.setDayLength(settings.dayCycleMinutes * 60);
  telemetryHud.setUnits(settings.speedUnits ?? 'kph');
  worldMap.setUnits(settings.speedUnits ?? 'kph');
}

/** Push persisted camera preferences into the rig (mode, FOV, shake, head shake). */
function applyCameraSettings(): void {
  chase.setBaseFov(settings.fov);
  chase.setShakeScale(settings.cameraShake);
  chase.setDriverShake(settings.driverShake !== false);
  chase.setAirFovEnabled(!reducedMotion);
  chase.setMode(settings.cameraMode ?? 'chase');
}

function beginDrive(): void {
  mode = 'playing';
  if (worldMap.isOpen()) closeWorldMap();
  wastedElapsed = 0;
  car.setWreckBrakeScale(1);
  menus.hideWasted(true);
  menus.hide();
  hud.setVisible(true);
  telemetryHud.setVisible(true);
  audio.init();
  audio.setSettings(settings.volume, settings.muted);
  audio.setPaused(false);
  input.steerSensitivity = settings.steerSensitivity;
  engine.setQuality(settings.quality);
  chase.setBaseFov(settings.fov);
  chase.setShakeScale(settings.cameraShake);
  chase.setDriverShake(settings.driverShake !== false);
  chase.setAirFovEnabled(!reducedMotion);
  chase.setCockpitActive(true);
  chase.setMode(settings.cameraMode ?? 'chase');
  sky.setDayLength(settings.dayCycleMinutes * 60);
  chase.snap();
  autosaveTimer = 20;
  hud.toast('DRIVE');
}

/** Toggle the static world so only the active world is drawn and queried. */
function setStaticWorldVisible(visible: boolean): void {
  terrain.group.visible = visible;
  roads.group.visible = visible;
  props.group.visible = visible;
  amalfi.group.visible = visible;
  stunts.setVisible(visible);
  wildlife.group.visible = visible;
  traffic.group.visible = visible && trafficEnabled;
  sprint.setWorldVisible(visible);
}

/**
 * Enter (or re-enter) the endless highway at an arc length. The static world
 * is hidden and the car is placed on the freshly streamed road.
 */
function enterEndless(
  atS = 0,
  lateral = ENDLESS_START_LATERAL,
  anchor: { x: number; y: number; z: number; heading: number; s: number } | null = null,
): void {
  if (circuit.active) exitCircuit();
  setStaticWorldVisible(false);
  // Solo Endless Highway runs the RC-03 seeded vertical feature deck.
  endless.setVerticalFeatures(true);
  endless.setTrafficEnabled(trafficEnabled);
  const pose = endless.start(atS, lateral, anchor);
  // Hand the HUD an explicit highway profile (20 m, 3+3 lanes, median
  // barrier) so the endless minimap ribbon matches the driven road.
  hud.setEndlessMap({
    fillMapPolyline: (out, range) => endless.fillMapPolyline(out, range),
    fillMapTraffic: (out) => endless.fillMapTraffic(out),
    fillMapRivals: (out) => mp.fillMapRivals(out),
    profile: profileFor('highway', 20),
    getRegionTint: () => {
      const snap = snapshotEnvironmentRuntime(envRuntime);
      if (!snap.active) return null;
      // City blend -> cool urban tint; temperate stays neutral.
      const c = snap.cityBlend;
      if (c <= 0.01) return null;
      return { color: '#6f86a8', alpha: 0.04 + c * 0.14 };
    },
  });
  updateEndlessEnvironmentRuntime(envRuntime, atS);
  sky.setEnvironmentBias(envRuntime.palette);
  car.reset(pose.position, pose.yaw);
  chase.snap();
}

/** Leave the endless highway and restore the static coast road. */
function exitEndless(): void {
  if (!endless.active) return;
  endless.stop();
  // Restore the solo vertical-feature gate (leaving an MP highway sprint
  // disables the deck while active) and NPC traffic to the persisted/QA toggle.
  endless.setVerticalFeatures(true);
  endless.setTrafficEnabled(trafficEnabled);
  hud.setEndlessMap(null);
  resetEnvironmentRuntime(envRuntime);
  sky.setEnvironmentBias(null);
  setStaticWorldVisible(true);
}

/** Leave the Horizon Ring circuit and restore the static world. */
function exitCircuit(): void {
  if (!circuit.active) return;
  race.stop();
  circuit.stop();
  hud.setEndlessMap(null);
  setStaticWorldVisible(true);
}

/* ------------------------------------------------------------------ */
/* Multiplayer session wiring (v0.8 W21)                               */
/* ------------------------------------------------------------------ */

/** Opening the multiplayer view from the title: sync the remembered name. */
function onMultiplayerMenuOpened(): void {
  if (playerName) menus.setPlayerName(playerName);
}

/** Begin a quick / create / join session from the setup view. */
function connectMultiplayer(request: RaceConnectRequest): void {
  mpLeavePrompt = false;
  if (mpInWorld) {
    mpInWorld = false;
    mp.setWorldActive(false);
    car.setServerDamageAuthority(false);
    menus.hideMultiplayerResults();
  }
  sprint.stop();
  exitEndless();
  if (circuit.active) exitCircuit();
  // Leaving a previous pending connection is handled inside connect().
  const ok = mp.connect(request);
  menus.hideMultiplayerResults();
  if (!ok) {
    menus.setMultiplayerConnection('idle');
    menus.setMultiplayerError('INVALID ROOM CODE \u00b7 CHECK THE 5 CHARACTERS');
    return;
  }
  playerName = mp.selfDisplayName;
  menus.setMultiplayerConnection('connecting');
}

/** Lobby: ready toggle or live vehicle/paint/config change. */
function onMultiplayerReady(
  ready: boolean,
  vehicleId: string,
  paint: number,
  laps?: number,
  track?: TrackId,
  distanceM?: number,
): void {
  mp.sendLobby(
    ready,
    vehicleId,
    paint,
    laps ?? menus.getMpLaps(),
    track ?? mp.currentTrack,
    distanceM ?? mp.currentDistanceM,
  );
  const id = clampVehicleId(vehicleId, garageVehicle);
  const spec = specOf(id);
  const nextPaint = spec.paints.includes(paint) ? paint : spec.defaultPaint;
  if (id !== garageVehicle || nextPaint !== garagePaint) {
    garageVehicle = id;
    garagePaint = nextPaint;
    menus.setGarage(garageVehicle, garagePaint);
  }
}

/** Lobby: host presses START RACE with the chosen track / distance / laps. */
function onMultiplayerStart(laps: number, track?: TrackId, distanceM?: number): void {
  mp.sendStart(laps, track ?? mp.currentTrack, distanceM ?? mp.currentDistanceM);
}

/** Race client connection status -> lobby chip / inline errors. */
function onMultiplayerStatus(status: RoomConnectionStatus, error: string | null): void {
  if (status === 'connecting' || status === 'connected' || status === 'reconnecting') {
    menus.setMultiplayerConnection(status);
    return;
  }
  menus.setMultiplayerConnection('idle');
  if (error) {
    menus.setMultiplayerError(error, true);
  }
}

/** Race client phase transitions own the single-player <-> MP world switch. */
function onMultiplayerPhase(phase: MultiplayerPhase): void {
  if (phase === 'countdown' || phase === 'racing' || phase === 'finished') {
    enterMultiplayerWorld();
    return;
  }
  if (phase === 'lobby') {
    if (mpInWorld) exitMultiplayerWorld();
    menus.hideMultiplayerResults();
    menus.openMultiplayerView();
    return;
  }
  // idle: session ended (deliberate leave is handled by leaveMultiplayer).
  menus.hideMultiplayerResults();
  if (mpInWorld) exitMultiplayerWorld();
}

/** Enter the Horizon Ring circuit for a multiplayer countdown / race. */
function enterMultiplayerWorld(): void {
  if (mpInWorld || !mp.isWorldPhase()) return;
  const track = normalizeTrackId(mp.currentTrack);
  const pose = mp.getLocalGridPose();
  mpLeavePrompt = false;
  sprint.stop();
  if (track === 'highway') {
    // Endless Highway sprint: reuse the streaming highway world with NPC
    // traffic disabled; the shared MP lobby/countdown/sync/damage pipeline
    // runs unchanged on top of it.
    if (circuit.active) exitCircuit();
    setStaticWorldVisible(false);
    endless.setTrafficEnabled(false);
    // Multiplayer highway sprint stays flat: gate the RC-03 vertical deck off
    // (bridges/horizontal path unchanged; no protocol/worker/rules edits).
    endless.setVerticalFeatures(false);
    // Stream the highway around the highway grid (behind the start line).
    endless.start(pose.s, ENDLESS_START_LATERAL, null);
    hud.setEndlessMap({
      fillMapPolyline: (out, range) => endless.fillMapPolyline(out, range),
      fillMapTraffic: (out) => endless.fillMapTraffic(out),
      fillMapRivals: (out) => mp.fillMapRivals(out),
      profile: profileFor('highway', 20),
    });
  } else {
    exitEndless();
    if (circuit.active) race.stop();
    else {
      setStaticWorldVisible(false);
      circuit.start(0);
    }
    hud.setEndlessMap({
      fillMapPolyline: (out) => circuit.fillMapPolyline(out, 0),
      fillMapTraffic: (out) => circuit.fillMapTraffic(out),
      fillMapOutline: (out) => circuit.fillMapOutline(out),
      fillMapGates: (out) => circuit.fillMapGates(out),
      fillMapRivals: (out) => mp.fillMapRivals(out),
      closedLoop: true,
      label: 'HORIZON RING',
    });
  }
  const vehicleId = clampVehicleId(mp.selfVehicleId, garageVehicle);
  const spec = specOf(vehicleId);
  const paint = spec.paints.includes(mp.selfPaintColor) ? mp.selfPaintColor : spec.defaultPaint;
  car.setVehicle(vehicleId, paint);
  syncVehicleRefs();
  car.setServerDamageAuthority(true);
  car.restoreForNewRun(new THREE.Vector3(pose.x, pose.y, pose.z), pose.yaw);
  mpInWorld = true;
  mp.setWorldActive(true);
  stats = { distanceKm: 0, topSpeedKph: 0, driftScore: 0 };
  sessionTime = 0;
  gameOverSummary = null;
  sky.setTime(10.5);
  if (mode !== 'playing') beginDrive();
  else {
    menus.hide();
    hud.setVisible(true);
    telemetryHud.setVisible(true);
  }
  chase.snap();
  hud.toast(
    track === 'highway'
      ? `ENDLESS HIGHWAY \u00b7 ${Math.round(mp.currentDistanceM / 100) / 10} KM SPRINT`
      : 'HORIZON RING \u00b7 MULTIPLAYER',
  );
}

/** Step out of the MP circuit world back to the title backdrop. */
function exitMultiplayerWorld(): void {
  mpLeavePrompt = false;
  mpInWorld = false;
  mp.setWorldActive(false);
  car.setServerDamageAuthority(false);
  menus.hideMultiplayerResults();
  menus.hideWasted(true);
  wastedElapsed = 0;
  if (circuit.active) exitCircuit();
  if (endless.active) exitEndless();
  car.setVehicle(garageVehicle, garagePaint);
  syncVehicleRefs();
  car.restoreForNewRun(spawn.position, spawn.yaw);
  chase.setCockpitActive(false);
  chase.snap();
  hud.setVisible(false);
  telemetryHud.setVisible(false);
  audio.setPaused(true);
  audio.setHorn(false);
  mode = 'title';
  gameOverSummary = null;
}

/** Disconnect from the room and return to the title (lobby leave / Esc). */
function leaveMultiplayer(): void {
  mpLeavePrompt = false;
  mpInWorld = false;
  mp.setWorldActive(false);
  car.setServerDamageAuthority(false);
  menus.hideMultiplayerResults();
  mp.leave();
  quitToTitle(false);
}

/** Single-player starters drop any lingering MP session first. */
function stopMultiplayerForSinglePlayer(): void {
  if (!mpInWorld && mp.currentPhase === 'idle' && mp.currentRoomCode === null) return;
  mpLeavePrompt = false;
  mpInWorld = false;
  mp.setWorldActive(false);
  car.setServerDamageAuthority(false);
  menus.hideMultiplayerResults();
  mp.leave();
}

/** Esc during a multiplayer race: leave-race confirmation, never a pause. */
function openMpLeaveConfirm(): void {
  if (!mpInWorld || mpLeavePrompt) return;
  mpLeavePrompt = true;
  menus.showLeaveConfirm();
}

function closeMpLeaveConfirm(): void {
  if (!mpLeavePrompt) return;
  mpLeavePrompt = false;
  menus.hide();
}

/** Menus RESUME / leave-cancel: close the MP prompt or resume a solo pause. */
function handleResumeRequest(): void {
  if (mpLeavePrompt) {
    closeMpLeaveConfirm();
    return;
  }
  resumeGame();
}

/** Reused HUD payload router for the circuit HUD (MP race or solo TT). */
function currentRaceHud(): RaceHudData | null {
  if (mpInWorld) return mp.getHudData();
  if (!circuit.active) return null;
  return race.getHudData();
}

/** Feed the race client a fresh local sample and advance prediction/interp. */
function updateMultiplayerClient(dt: number, playing: boolean): void {
  if (!playing) {
    mp.update(dt, null);
    return;
  }
  const spec = car.getVehicleSpec();
  const t = car.telemetry;
  mpSample.x = t.position.x;
  mpSample.z = t.position.z;
  // Wire y is ground-contact elevation; car.pos is ride height above ground.
  mpSample.y = t.position.y - (spec.rideHeight - MP_STATIC_SAG);
  mpSample.yaw = Math.atan2(t.forward.x, t.forward.z);
  mpSample.vx = t.velocity.x;
  mpSample.vz = t.velocity.z;
  mpSample.steerAngle = t.steerAngle ?? car.getSteerAngle();
  mpSample.boosting = t.boosting;
  mpSample.drifting = t.drifting;
  mpSample.hp = t.hp ?? car.getHp();
  mp.update(dt, mpSample);
}

/** Reconciliation snap: teleport the local car to the authoritative pose. */
function snapMultiplayerLocal(x: number, y: number, z: number, yaw: number): void {
  car.reset(new THREE.Vector3(x, y, z), yaw);
  chase.snap();
}

/** Start (or restart) the solo Horizon Ring Time Trial with a fresh car. */
function startTimeTrial(): void {
  stopMultiplayerForSinglePlayer();
  sprint.stop();
  exitEndless();
  if (circuit.active) {
    race.stop();
  } else {
    setStaticWorldVisible(false);
  }
  const pose = circuit.start(0);
  hud.setEndlessMap({
    fillMapPolyline: (out) => circuit.fillMapPolyline(out, 0),
    fillMapTraffic: (out) => circuit.fillMapTraffic(out),
    fillMapOutline: (out) => circuit.fillMapOutline(out),
    fillMapGates: (out) => circuit.fillMapGates(out),
    fillMapRivals: (out) => mp.fillMapRivals(out),
    closedLoop: true,
    label: 'HORIZON RING',
  });
  car.setVehicle(garageVehicle, garagePaint);
  syncVehicleRefs();
  car.restoreForNewRun(pose.position, pose.yaw);
  race.start();
  stats = { distanceKm: 0, topSpeedKph: 0, driftScore: 0 };
  sessionTime = 0;
  gameOverSummary = null;
  sky.setTime(10.5);
  chase.snap();
  if (mode !== 'playing') beginDrive();
  hud.toast('HORIZON RING \u00b7 TIME TRIAL');
}

function startEndless(): void {
  stopMultiplayerForSinglePlayer();
  sprint.stop();
  exitCircuit();
  car.setVehicle(garageVehicle, garagePaint);
  syncVehicleRefs();
  car.restoreForNewRun();
  enterEndless(0, ENDLESS_START_LATERAL, null);
  stats = { distanceKm: 0, topSpeedKph: 0, driftScore: 0 };
  sessionTime = 0;
  gameOverSummary = null;
  sky.setTime(10.5);
  if (mode !== 'playing') beginDrive();
  hud.toast('ENDLESS HIGHWAY');
}

function startNew(): void {
  stopMultiplayerForSinglePlayer();
  sprint.stop();
  exitEndless();
  exitCircuit();
  const s = findSpawn();
  car.setVehicle(garageVehicle, garagePaint);
  syncVehicleRefs();
  car.restoreForNewRun(s.position, s.yaw);
  stats = { distanceKm: 0, topSpeedKph: 0, driftScore: 0 };
  sessionTime = 0;
  gameOverSummary = null;
  sky.setTime(10.5);
  beginDrive();
}

/** Start (or restart) the Horizon Sprint from its highway start line. */
function startSprint(): void {
  stopMultiplayerForSinglePlayer();
  exitEndless();
  exitCircuit();
  const pose = sprint.start();
  if (!pose) {
    hud.toast('SPRINT UNAVAILABLE');
    return;
  }
  car.setVehicle(garageVehicle, garagePaint);
  syncVehicleRefs();
  car.restoreForNewRun(pose.position, pose.yaw);
  stats = { distanceKm: 0, topSpeedKph: 0, driftScore: 0 };
  sessionTime = 0;
  gameOverSummary = null;
  chase.snap();
  if (mode !== 'playing') beginDrive();
  hud.toast('HORIZON SPRINT');
}

function applySave(data: SaveData): void {
  stopMultiplayerForSinglePlayer();
  exitCircuit();
  garageVehicle = clampVehicleId(data.vehicleId, DEFAULT_VEHICLE_ID);
  garagePaint = data.paint;
  playerName = data.playerName;
  sessionTime = 0;
  gameOverSummary = null;
  menus.setGarage(garageVehicle, garagePaint);
  car.setVehicle(garageVehicle, garagePaint);
  syncVehicleRefs();
  car.setHp(data.hp);
  chase.setMode(data.cameraMode);
  if (data.endless) {
    enterEndless(data.endless.s, data.endless.lateral, data.endless.anchor);
  } else {
    exitEndless();
    const p = data.player.position;
    const q = data.player.quaternion;
    const quat = new THREE.Quaternion(q[0], q[1], q[2], q[3]);
    const yaw = new THREE.Euler().setFromQuaternion(quat, 'YXZ').y;
    car.reset(new THREE.Vector3(p[0], p[1], p[2]), yaw);
  }
  sky.setTime(data.timeOfDay);
  stats = { ...data.stats };
}

function continueGame(): void {
  sprint.stop();
  const data = save.load();
  if (!data) {
    startNew();
    return;
  }
  applySave(data);
  beginDrive();
}

/** Which run context the player is currently in (survives Game Over). */
function activeRunMode(): 'free' | 'endless' | 'sprint' | 'time-trial' | 'race' {
  if (mpInWorld) return 'race';
  // Finished sprints keep their own restart copy until another mode takes
  // over (sprint.stop()), so Esc/R after the finish card retries the sprint.
  if (sprint.isEngaged()) return 'sprint';
  if (circuit.active) return 'time-trial';
  if (endless.active) return 'endless';
  return 'free';
}

function pauseGame(): void {
  if (mode !== 'playing') return;
  if (worldMap.isOpen()) closeWorldMap();
  mode = 'paused';
  menus.showPause(activeRunMode());
  audio.setPaused(true);
  saveGame(true);
}

function resumeGame(): void {
  if (mode !== 'paused') return;
  mode = 'playing';
  if (worldMap.isOpen()) closeWorldMap(false);
  menus.hide();
  audio.setPaused(false);
}

/** Restart (or respawn) the active mode instead of dropping to free roam. */
function restartGame(): void {
  if (mpInWorld) {
    hud.toast('NO RESTART IN MULTIPLAYER');
    return;
  }
  const runMode = activeRunMode();
  if (runMode === 'sprint') startSprint();
  else if (runMode === 'time-trial') startTimeTrial();
  else if (runMode === 'endless') startEndless();
  else startNew();
}

/** Cinematic slow-motion camera for the GAME OVER cue (allocation-free). */
function applyWastedCamera(dt: number): void {
  const target = car.telemetry.position;
  const follow = reducedMotion ? 1 : 1 - Math.exp(-7 * dt);
  wastedAnchor.x += (target.x - wastedAnchor.x) * follow;
  wastedAnchor.y += (target.y - wastedAnchor.y) * follow;
  wastedAnchor.z += (target.z - wastedAnchor.z) * follow;

  const p = THREE.MathUtils.clamp(wastedElapsed / WASTED_DURATION, 0, 1);
  const ease = p * p * (3 - 2 * p);
  const az = wastedCamAzimuth + (reducedMotion ? 0 : WASTED_CAMERA_ORBIT * ease);
  const radius = wastedCamRadius + (reducedMotion ? 0 : WASTED_CAMERA_PULL * ease);
  const height = wastedCamHeight + (reducedMotion ? 0 : WASTED_CAMERA_RISE * ease);
  let cx = wastedAnchor.x + Math.sin(az) * radius;
  let cz = wastedAnchor.z + Math.cos(az) * radius;
  let cy = wastedAnchor.y + height;
  const ground = world.heightAt(cx, cz);
  if (Number.isFinite(ground) && cy < ground + 0.55) cy = ground + 0.55;

  // Short impact jitter that settles as the slow-mo takes hold.
  const kick = reducedMotion
    ? 0
    : 0.11 * Math.max(0, 1 - wastedElapsed / 0.5) ** 2;
  if (kick > 0) {
    cx += Math.sin(wastedElapsed * 53) * kick;
    cy += Math.cos(wastedElapsed * 41) * kick * 0.8;
    cz += Math.cos(wastedElapsed * 47) * kick;
  }

  camera.position.set(cx, cy, cz);
  wastedLook.set(wastedAnchor.x, wastedAnchor.y + 0.86, wastedAnchor.z);
  camera.lookAt(wastedLook);

  const targetFov = reducedMotion
    ? wastedCamFovStart
    : wastedCamFovStart + (WASTED_CAMERA_FOV - wastedCamFovStart) * ease;
  if (Math.abs(camera.fov - targetFov) > 0.01) {
    camera.fov = targetFov;
    camera.updateProjectionMatrix();
  }
}

/** The GAME OVER cue ends: plant the wreck and hand off to the Game Over view. */
function finishWasted(): void {
  if (mode !== 'wasted') return;
  wastedElapsed = WASTED_DURATION;
  car.stopWreckMotion();
  car.setWreckBrakeScale(1);
  const summary: GameOverSummary = gameOverSummary ?? {
    vehicleId: car.getVehicleId(),
    distanceKm: stats.distanceKm,
    topSpeedKph: stats.topSpeedKph,
    driftScore: stats.driftScore,
    cause: car.getWreckCause() ?? 'damage',
    playTime: sessionTime,
    runMode: activeRunMode(),
  };
  mode = 'gameover';
  chase.setCockpitActive(true);
  chase.snap();
  menus.hideWasted(true);
  hud.setVisible(true);
  telemetryHud.setVisible(false);
  menus.showGameOver(summary);
}

/**
 * Enter the single-player fatal crash sequence: populate the run summary and
 * start the slow-motion GAME OVER cue immediately. Game Over opens only when the
 * cue ends (`finishWasted`). Never saves the wrecked car.
 */
function triggerGameOver(cause: string): void {
  if (mode === 'wasted' || mode === 'gameover' || mode === 'title') return;
  if (mpInWorld) {
    // W21: respawn/results arrive in W22. Keep the multiplayer race running
    // (no single-player Game Over overlay); Esc -> leave race is available.
    return;
  }
  const runMode = activeRunMode();
  const spec = car.getVehicleSpec();
  const summary: GameOverSummary = {
    vehicleId: spec.id,
    distanceKm: stats.distanceKm,
    topSpeedKph: stats.topSpeedKph,
    driftScore: stats.driftScore,
    cause,
    playTime: sessionTime,
    runMode,
  };
  gameOverSummary = summary;
  if (mode === 'paused') menus.hide();
  mode = 'wasted';
  wastedElapsed = 0;
  wastedStartMs = performance.now();
  car.beginFatalSlowmo(WASTED_DURATION * WASTED_TIME_SCALE * WASTED_SLIDE_FRACTION);

  // Capture the camera's current framing so the cue pulls back smoothly from it.
  const pos = car.telemetry.position;
  wastedAnchor.copy(pos);
  const dx = camera.position.x - pos.x;
  const dz = camera.position.z - pos.z;
  const dist = Math.hypot(dx, dz);
  if (dist >= 3.2) {
    wastedCamAzimuth = Math.atan2(dx, dz);
    wastedCamRadius = THREE.MathUtils.clamp(dist, 4.2, 9.8);
    wastedCamHeight = THREE.MathUtils.clamp(camera.position.y - pos.y, 1.2, 5.5);
  } else {
    // Cockpit / hood: fall back to a chase-style framing behind the car.
    const fwd = car.telemetry.forward;
    wastedCamAzimuth = Math.atan2(fwd.x, fwd.z) + Math.PI;
    wastedCamRadius = 7.4;
    wastedCamHeight = 2.5;
  }
  wastedCamFovStart = THREE.MathUtils.clamp(
    Number.isFinite(camera.fov) ? camera.fov : 62,
    46,
    84,
  );

  touch.setActive(false);
  audio.setHorn(false);
  audio.setPaused(false);
  audio.wasted();
  if (worldMap.isOpen()) closeWorldMap(false);
  // Exterior view for the cinematic even if the player drove in cockpit view.
  chase.setCockpitActive(false);
  hud.setVisible(false);
  telemetryHud.setVisible(false);
  menus.showWasted(cause, spec.id);
}

/**
 * Return to the title. `saveProgress` persists a healthy run first; Game Over
 * passes false so a wrecked car is never written to storage.
 */
function quitToTitle(saveProgress = true): void {
  if (mpInWorld || mp.currentPhase !== 'idle' || mp.currentRoomCode !== null) {
    mpLeavePrompt = false;
    mpInWorld = false;
    mp.setWorldActive(false);
    car.setServerDamageAuthority(false);
    menus.hideMultiplayerResults();
    mp.leave();
  }
  if (saveProgress && (mode === 'playing' || mode === 'paused')) saveGame(true);
  if (worldMap.isOpen()) closeWorldMap(false);
  sprint.stop();
  // The title camera orbits a static-world car, so step off the endless/circuit
  // worlds after capturing progress; Continue restores from the save.
  if (garageOpenFrom) {
    garageOpenFrom = null;
    showroom.setActive(false);
    showroom.setStageRect(null);
  }
  if (circuit.active) exitCircuit();
  if (endless.active) {
    exitEndless();
  }
  const s = findSpawn();
  car.setVehicle(garageVehicle, garagePaint);
  syncVehicleRefs();
  car.reset(s.position, s.yaw);
  mode = 'title';
  wastedElapsed = 0;
  menus.hideWasted(true);
  // The title orbit is an exterior view: never keep the cockpit shell hidden.
  chase.setCockpitActive(false);
  chase.snap();
  gameOverSummary = null;
  hud.setVisible(false);
  telemetryHud.setVisible(false);
  audio.setPaused(true);
  menus.showTitle(save.hasSave());
}

function saveAndQuit(): void {
  quitToTitle(true);
}

function saveGame(silent: boolean): boolean {
  // A wrecked car (0 HP / Game Over) is never persisted.
  if (mode === 'gameover' || car.isWrecked() || car.getHp() <= 0) {
    if (!silent) hud.toast('SAVE FAILED');
    return false;
  }
  const inCircuit = circuit.active;
  const progress = !inCircuit && endless.active ? endless.getProgress() : null;
  const saveVehicle = garageVehicle;
  const saveSpec = specOf(saveVehicle);
  const hpForSave = inCircuit
    ? saveSpec.maxHp
    : car.getVehicleId() === saveVehicle
      ? car.getHp()
      : saveSpec.maxHp;
  // A circuit run is standalone: persist the static-world spawn pose (and a
  // fresh car) so Continue/New never drops the car into the closed loop.
  const savePos = inCircuit ? spawn.position : car.telemetry.position;
  const saveQuat = inCircuit
    ? new THREE.Quaternion().setFromEuler(new THREE.Euler(0, spawn.yaw, 0))
    : car.telemetry.quaternion;
  const ok = save.save({
    player: {
      position: [savePos.x, savePos.y, savePos.z],
      quaternion: [saveQuat.x, saveQuat.y, saveQuat.z, saveQuat.w],
    },
    timeOfDay: inCircuit ? 10.5 : sky.timeOfDay,
    stats,
    vehicleId: saveVehicle,
    paint: garagePaint,
    hp: hpForSave,
    cameraMode: chase.getMode(),
    playerName,
    ...(mp.currentRoomCode ? { lastRoom: mp.currentRoomCode } : {}),
    ...(progress ? { endless: progress } : {}),
  });
  if (!silent) hud.toast(ok ? 'SAVED' : 'SAVE FAILED');
  return ok;
}

function togglePause(): void {
  if (mpInWorld) {
    // Multiplayer never pauses: Esc toggles the leave-race confirmation.
    if (mpLeavePrompt) closeMpLeaveConfirm();
    else openMpLeaveConfirm();
    return;
  }
  if (mode === 'playing') pauseGame();
  else if (mode === 'paused') resumeGame();
}

input.onPause = togglePause;
input.onReset = () => {
  if (mode !== 'playing') return;
  if (mpInWorld) {
    hud.toast('NO RESET IN MULTIPLAYER');
    return;
  }
  // R only repositions: it never repairs HP and never escapes a wreck.
  if (car.isWrecked()) {
    hud.toast('WRECKED');
    return;
  }
  if (sprint.isEngaged()) {
    startSprint();
    return;
  }
  if (circuit.active) {
    // R restarts the Time Trial run from the grid (fresh car + countdown).
    startTimeTrial();
    return;
  }
  if (endless.active) {
    const pose = endless.resetPose();
    car.reset(pose.position, pose.yaw);
    chase.snap();
    hud.toast('RESET');
    return;
  }
  sprint.stop();
  const s = findSpawn();
  car.reset(s.position, s.yaw);
  chase.snap();
  hud.toast('RESET');
};
input.onCamera = () => {
  if (mode === 'playing' || mode === 'paused') {
    chase.toggle();
    onCameraCycled();
  }
};
input.onSprint = () => {
  if (mode === 'playing' && !mpInWorld && !mpLeavePrompt) startSprint();
};
input.onHorn = (held) => {
  if (held && mode === 'playing' && !mpLeavePrompt && !endless.active && !circuit.active) {
    wildlife.startle(car.telemetry.position);
  }
};
input.onMute = () => {
  settings.muted = !settings.muted;
  audio.setSettings(settings.volume, settings.muted);
  menus.setSettings(settings);
  save.saveSettings(settings);
  hud.toast(settings.muted ? 'MUTED' : 'SOUND ON');
};
window.addEventListener('keydown', (e) => {
  if (isEditableTarget(e.target)) return;
  if (e.code === 'Escape' && worldMap.isOpen()) {
    e.preventDefault();
    closeWorldMap();
    return;
  }
  if (e.code === 'KeyM' && !e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey) {
    if ((mode !== 'playing' && mode !== 'paused') || mpInWorld) return;
    if (endless.active || circuit.active) {
      hud.toastInstant('MAP AVAILABLE IN FREE ROAM');
      return;
    }
    toggleWorldMap();
    return;
  }
  if (e.code === 'KeyU' && !e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey) {
    if (mode !== 'playing' && mode !== 'paused') return;
    const nextUnits = (settings.speedUnits ?? 'kph') === 'mph' ? 'kph' : 'mph';
    settings.speedUnits = nextUnits;
    telemetryHud.setUnits(nextUnits);
    worldMap.setUnits(nextUnits);
    save.saveSettings(settings);
    menus.setSettings(settings);
    hud.toastInstant(`UNITS \u00b7 ${nextUnits === 'mph' ? 'MPH' : 'KM/H'}`);
  }
});

// Interactive drag-to-orbit & scroll-to-zoom controls for the architectural garage studio.
let garageDragging = false;
let garageLastX = 0;
let garageLastY = 0;
window.addEventListener('pointerdown', (e) => {
  if (!showroom.isActive() || e.button !== 0) return;
  const target = e.target as HTMLElement | null;
  if (target?.closest('.hd-garage-card, button, select, input, a')) return;
  garageDragging = true;
  garageLastX = e.clientX;
  garageLastY = e.clientY;
});
window.addEventListener('pointermove', (e) => {
  if (!garageDragging || !showroom.isActive()) return;
  const dx = e.clientX - garageLastX;
  const dy = e.clientY - garageLastY;
  garageLastX = e.clientX;
  garageLastY = e.clientY;
  engine.orbitShowroom(dx, dy);
});
window.addEventListener('pointerup', () => {
  garageDragging = false;
});
window.addEventListener('pointercancel', () => {
  garageDragging = false;
});
window.addEventListener(
  'wheel',
  (e) => {
    if (!showroom.isActive()) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('.hd-garage-card')) return;
    e.preventDefault();
    engine.zoomShowroom(e.deltaY);
  },
  { passive: false },
);

car.setVehicle(garageVehicle, garagePaint);
syncVehicleRefs();
car.reset(spawn.position, spawn.yaw);
chase.setCockpitActive(false);
applyCameraSettings();
chase.snap();
menus.setGarage(garageVehicle, garagePaint);
if (playerName) menus.setPlayerName(playerName);
showroom.setSelection(garageVehicle, garagePaint);
hud.setVisible(false);
telemetryHud.setVisible(false);
menus.showTitle(save.hasSave());
engine.setQuality(settings.quality);
sky.setDayLength(settings.dayCycleMinutes * 60);
// Idle pre-warm: parse all four GLBs into the shared model cache and compile
// the showroom once so the first garage open / vehicle swap never hitches.
setTimeout(() => showroom.prewarmAll(), 650);

/**
 * World, fleet and player simulation step shared by the live loop and the
 * deterministic QA fixed-step hook. World and fleet move first, then the
 * player resolves against the colliders for this frame; this keeps solid
 * traffic truly solid (a car can never advance into the player after the
 * player has already been pushed out for the frame).
 */
function stepWorldAndCar(dt: number, controls: CarControls, playing: boolean): void {
  const mpActive = mpInWorld && mp.isWorldPhase();
  if (circuit.active) {
    if (playing && !mpInWorld) {
      race.update(dt, car.telemetry.position, car.telemetry.forward);
    }
  } else if (endless.active) {
    endless.update(
      dt,
      car.telemetry.position,
      car.telemetry.forward,
      car.telemetry.velocity,
    );
    updateEndlessEnvironmentRuntime(envRuntime, endless.getProgress().s);
    sky.setEnvironmentBias(envRuntime.palette);
  } else {
    if (playing) sprint.update(dt, car.telemetry);
    if (trafficEnabled) {
      traffic.update(
        dt,
        car.telemetry.position,
        car.telemetry.forward,
        car.telemetry.velocity,
      );
    }
    wildlife.update(dt, car.telemetry.position, playing && controls.horn);
  }
  advanceQaMover(dt);
  // Grid countdown / finish hold the car still: controls are ignored by the
  // simulation itself so both live play and QA fixed-step obey the lock.
  // Multiplayer uses the synchronized start clock instead of RaceSession.
  const locked =
    playing &&
    (mpInWorld
      ? (circuit.active || endless.active) && mp.controlsLocked()
      : circuit.active && race.controlsLocked());
  const applied = locked ? neutralControls : controls;
  if (mpInWorld) {
    // W22: authoritative server HP + respawn invulnerability drive the local
    // durability runtime/dashboard (allocation-free; no-op when unchanged).
    car.applyServerHp(mp.getLocalHp());
    car.setServerInvuln(mp.getLocalInvulnSeconds());
  }
  car.update(dt, applied);
  chase.update(dt);
  if (mpActive) {
    mpSample.controls = applied;
    updateMultiplayerClient(dt, playing);
  }
}

engine.onFrame((dt) => {
  perf.onFrame(dt);
  if (perf.frameCount === 1) perf.markFirstFrame();
  else if (perf.frameCount === 2) perf.markTitleInteractive();
  if (simPaused) return;
  fps = fps * 0.92 + (1 / Math.max(dt, 1e-4)) * 0.08;
  input.update(dt);
  // The world map is a live pause overlay: keep rendering and HUD/audio
  // updates alive, but freeze the car, traffic, clock, stats, GPS and autosave.
  const mapFreeze = worldMap.isOpen() && mode === 'playing';
  const night = nightAmount(sky.timeOfDay);
  const inTunnel =
    !endless.active &&
    !circuit.active &&
    amalfi.isInsideTunnel(car.telemetry.position.x, car.telemetry.position.z);
  const effectiveNight = inTunnel ? Math.max(night, 0.88) : night;
  if (!endless.active && !circuit.active) {
    stunts.update(dt, night);
    amalfi.update(dt, night);
    terrain.update(dt, night, scene.fog instanceof THREE.FogExp2 ? scene.fog.color : undefined);
  }
  car.setNight(effectiveNight);
  engine.setEnvironmentIntensity(0.9 - 0.62 * effectiveNight);
  const cockpitView = chase.isDriverMode() && mode !== 'wasted';
  const fxSpec = car.getVehicleSpec();
  const fxSpeedKph =
    mode === 'wasted' ? car.telemetry.speedKph * WASTED_TIME_SCALE : car.telemetry.speedKph;
  engine.setSpeedFx(
    fxSpeedKph,
    mode === 'playing' && car.telemetry.boosting,
    dt,
    fxSpec.hudMaxKph,
    cockpitView,
  );
  const fxPos = car.telemetry.position;
  const fxFwd = car.telemetry.forward;
  /* Car-shield box: model origins sit `rideHeight - sag` below the body
   * origin, and the tallest fleet GLB reaches ~2.0 m above ground. */
  engine.setSpeedFxCarPose(
    fxPos.x,
    fxPos.y - fxSpec.rideHeight - 0.35,
    fxPos.z,
    Math.atan2(fxFwd.x, fxFwd.z),
    fxSpec.bodyOffset + fxSpec.bodyRadius,
    Math.max(0.8, fxSpec.track / 2),
    2.5,
  );

  // W22: while results are open (or active) the world stays non-driving.
  const resultsOpen = mpInWorld && (mp.isResultsActive || menus.isResultsOpen());
  touch.setActive(mode === 'playing' && !mpLeavePrompt && !resultsOpen);
  audio.setHorn(mode === 'playing' && !mpLeavePrompt && !resultsOpen && input.controls.horn);

  if (mode === 'playing' || mode === 'wasted' || mode === 'gameover') {
    /* World and fleet move first, then the player resolves against the
       colliders for this frame. This keeps solid traffic truly solid: a car
       can no longer advance into the player after the player has already
       been pushed out for the frame. During the slow-motion cue the world runs at 0.2×
       while the cue plays in real time; in Game Over the wreck stays the
       star: controls are locked, the world keeps running and the car keeps
       burning/smoking while the overlay is up. */
    const playing = mode === 'playing';
    const simDt = mode === 'wasted' ? dt * WASTED_TIME_SCALE : dt;
    if (!mapFreeze) {
      // Leave-race confirmation keeps the world alive with neutral controls.
      const controls =
        playing && !mpLeavePrompt && !resultsOpen ? input.controls : neutralControls;
      stepWorldAndCar(simDt, controls, playing);
      // Circuit time of day is fixed for the race; sky still follows the car.
      sky.update(circuit.active ? 0 : simDt, car.telemetry.position);
    }

    /* onWreck flips mode to 'wasted' inside car.update; run stats freeze. */
    if (mode === 'playing') {
      if (!mapFreeze) {
        sessionTime += dt;
        const speed = Math.max(0, car.telemetry.speedKph);
        stats.distanceKm += (speed * dt) / 3600;
        stats.topSpeedKph = Math.max(stats.topSpeedKph, speed);
        if (car.telemetry.drifting) {
          stats.driftScore += car.telemetry.slip * speed * dt * 0.25;
        }
        if (!endless.active && !circuit.active) {
          gpsTimer -= dt;
          if (gpsTimer <= 0) {
            gpsTimer = 0.25;
            const res = gps.update(car.telemetry.position.x, car.telemetry.position.z);
            hud.setGpsRoute(gps.getRoute());
            if (res?.arrived && res.label) {
              worldMap.clearSelection();
              hud.toastInstant(`ARRIVED \u00b7 ${res.label.toUpperCase()}`);
            }
          }
        }
      }
    } else if (mode === 'wasted') {
      // Real-time cue (matches the CSS timeline), independent of frame dt.
      wastedElapsed = Math.min(
        WASTED_DURATION,
        Math.max(0, (performance.now() - wastedStartMs) / 1000),
      );
      applyWastedCamera(dt);
      if (wastedElapsed >= WASTED_DURATION) finishWasted();
    }

    audio.update(car.telemetry, dt);

    /* Hidden during the GAME OVER cinematic; returns for Game Over. */
    if (mode === 'playing' || mode === 'gameover') {
      const data: HudData = {
        telemetry: car.telemetry,
        fps,
        timeOfDay: sky.timeOfDay,
        distanceKm: stats.distanceKm,
        driftScore: stats.driftScore,
        cameraMode: chase.getMode(),
        wrecked: car.isWrecked(),
        race: currentRaceHud(),
      };
      hud.update(data);
      telemetryHud.setVisible(mode === 'playing' && !worldMap.isOpen());
      telemetryHud.update(dt, car.telemetry, stats.driftScore);

      if (mode === 'playing' && !mpInWorld && !mapFreeze) {
        autosaveTimer -= dt;
        if (autosaveTimer <= 0) {
          autosaveTimer = 20;
          if (!car.isWrecked()) saveGame(true);
        }
      }
    }
  } else {
    if (mode === 'title' && !showroom.isActive()) {
      titleOrbit += dt * 0.16;
      const t = car.telemetry.position;
      const yaw = Math.atan2(car.telemetry.forward.x, car.telemetry.forward.z) + Math.PI +
        Math.sin(titleOrbit) * 0.24;
      const dist = 7.6 + Math.sin(titleOrbit * 0.7) * 0.5;
      camera.position.set(t.x + Math.sin(yaw) * dist, t.y + 2.45, t.z + Math.cos(yaw) * dist);
      camera.lookAt(t.x, t.y + 0.72, t.z);
    }
    sky.update(mode === 'paused' ? 0 : dt, camera.position);
    if (!endless.active) {
      wildlife.update(mode === 'paused' ? 0 : dt, car.telemetry.position, false);
    }
    if (mode === 'paused') {
      hud.update({
        telemetry: car.telemetry,
        fps,
        timeOfDay: sky.timeOfDay,
        distanceKm: stats.distanceKm,
        driftScore: stats.driftScore,
        race: currentRaceHud(),
      });
      telemetryHud.update(dt, car.telemetry, stats.driftScore);
    }
  }

  if (showroom.isActive()) {
    updateShowroomStage();
    engine.advanceShowroom(dt);
  }

  if (freeCamPos) {
    camera.position.copy(freeCamPos);
    camera.lookAt(freeCamLook);
  }

  wind.setSuppressed(chase.isDriverMode());
  wind.update(
    dt,
    mode === 'playing'
      ? car.telemetry.speedKph
      : mode === 'wasted'
        ? car.telemetry.speedKph * WASTED_TIME_SCALE
        : 0,
    mode === 'playing' && car.telemetry.boosting,
  );
});

perf.markWorldReady();
engine.start();

declare global {
  interface Window {
    __HD__?: {
      snapshot(): unknown;
      perfDebug(): PerfDebugSnapshot;
      setTime(hours: number): void;
      teleport(x: number, z: number, yaw?: number): void;
      roadPoints(stride?: number): Array<{ id: string; width: number; points: number[][] }>;
      roadwayBlockers(): number;
      roadsDebug: RoadsDebugHook;
      endlessStart(s?: number, lateral?: number): unknown;
      endlessJump(s: number, lateral?: number): unknown;
      endlessProgress(): unknown;
      endlessVerticalFeatures(enabled?: boolean): { enabled: boolean };
      endlessDeckAt(s: number): unknown;
      endlessStageNpcScenario(
        mode: 'lane' | 'contact' | 'recover' | 'recycle' | 'blind',
      ): EndlessNpcStageResult | null;
      endlessRoad(range?: number): number[];
      trafficCars(includeHidden?: boolean): TrafficCarState[];
      trafficLaneState(includeHidden?: boolean): TrafficCarState[];
      trafficStageScenario(mode: TrafficScenarioMode): TrafficScenarioResult | null;
      trafficReleaseStage(): boolean;
      physics(): { x: number; y: number; z: number; yaw: number };
      collisionProbe(spec: {
        vx: number;
        vz: number;
        nx: number;
        nz: number;
        yaw?: number;
        kind?: ColliderKind;
        colliderVx?: number;
        colliderVz?: number;
        contactDx?: number;
        contactDz?: number;
        push?: number;
      }): {
        vx: number;
        vz: number;
        speed: number;
        hold: number;
        damage: number;
        hp: number;
        maxHp: number;
        hpLoss: number;
        stage: string;
        direction: string;
        yawRate: number;
        impactYawRate: number;
      };
      setHp(hp: number): number;
      setZoneDamage(zones: {
        front?: number;
        rear?: number;
        left?: number;
        right?: number;
        engine?: number;
      }): { front: number; rear: number; left: number; right: number; engine: number };
      setInvuln(seconds: number): number;
      saveNow(): boolean;
      mapDebug(): unknown;
      environments(): unknown;
      freeCam(pos?: [number, number, number], lookAt?: [number, number, number]): void;
      setObjectVisible(name: string, visible: boolean): number;
      setTrafficEnabled(enabled: boolean): boolean;
      garageSelect(vehicleId: string, paint?: number): boolean;
      garagePreviewState(): ShowroomState;
      worldMapState(): {
        open: boolean;
        zoom: number;
        scale: number;
        cx: number;
        cy: number;
        selected: string | null;
        routeDistanceM: number;
        travelAllowed: boolean;
        pins: number;
      };
      timeTrialStart(): RaceState;
      raceRestart(): RaceState;
      raceState(): RaceState;
      multiplayer(): ReturnType<RaceClient['getState']>;
      multiplayerHud(): RaceHudData | null;
      multiplayerSnapError(dx: number, dz: number): void;
      multiplayerLeave(): boolean;
      multiplayerStart(laps: number, track?: TrackId, distanceM?: number): boolean;
      multiplayerSendLobby(
        ready: boolean,
        vehicleId: string,
        paint: number,
        laps?: number,
        track?: TrackId,
        distanceM?: number,
      ): boolean;
      multiplayerRematch(): boolean;
      circuitState(): CircuitState;
      circuitPose(s: number, lateral?: number): { x: number; y: number; z: number; yaw: number; s: number };
      circuitProject(x: number, z: number): { s: number; lateral: number; distance: number };
      circuitOutline(): number[];
      circuitGates(): number[];
      hudSync(): boolean;
      worldVisibility(): {
        terrain: boolean;
        roads: boolean;
        props: boolean;
        wildlife: boolean;
        traffic: boolean;
        circuit: boolean;
        endless: boolean;
      };
      circuitExit(): { circuit: CircuitState; world: 'static' | 'endless' | 'circuit' };
      cameraSet(mode: CameraMode): string;
      setCameraMode(mode: CameraMode): string;
      cameraMode(): string;
      cameraShake(strength: number): void;
      heightAt(x: number, z: number): number;
      setAirtimeProfile(spec: AirtimeProfileSpec | null): boolean;
      airtimeDebug(): AirtimeDebugResult;
      roadCharacterFeaturePose(featureId: string, arcOffset?: number): unknown;
      roadCharacterDebug(): unknown;
      collidersNear(x: number, z: number, radius: number): ColliderSummary[];
      collidersSwept(
        x0: number,
        z0: number,
        x1: number,
        z1: number,
        radius: number,
      ): ColliderSummary[];
      collidersBy(filter: ColliderFilter): ColliderSummary[];
      simPause(paused: boolean): boolean;
      simStep(dt: number, controls?: Partial<CarControls>): void;
      audioDebug(patch?: AudioDebugPatch | null, dt?: number): AudioDebugState;
      debugSetMotion(vx: number, vz: number): void;
      carPhysics(): CarPhysicsSummary;
      bodyFootprint(): BodyFootprintSummary;
      cameraClearance(): {
        mode: string;
        clearance: number;
        penetration: number;
        terrainGap: number;
        boomBlocked: boolean;
        fov: number;
        impact: number;
        airFovBonus: number;
        airFovEnabled: boolean;
      };
      impactLog(): ImpactLogEntry[];
      clearImpactLog(): void;
      stageMover(spec: QaMoverSpec | null): QaMoverState | null;
      moverState(): QaMoverState | null;
      boundaryInfo(): {
        limit: number;
        playableHalf: number;
        innerPosX: number;
        innerNegX: number;
        innerPosZ: number;
        innerNegZ: number;
      };
    };
  }
}

interface ColliderSummary {
  x: number;
  y: number;
  z: number;
  radius: number;
  height: number;
  kind: string;
  tag: string;
  id: string | null;
  shape: string;
  yMin: number;
  yMax: number;
  halfLength: number;
  halfWidth: number;
  yaw: number;
  ax: number;
  az: number;
  bx: number;
  bz: number;
  vx: number;
  vz: number;
  prevX: number;
  prevZ: number;
  prevYaw: number;
}

interface BodyFootprintSummary {
  x: number;
  z: number;
  yaw: number;
  frontX: number;
  frontZ: number;
  rearX: number;
  rearZ: number;
  bodyOffset: number;
  bodyRadius: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

interface CarPhysicsSummary {
  accumulator: number;
  accumulatorExhausted: boolean;
  maxSubsteps: number;
  substeps: number;
  fixedSteps: number;
  sweeps: number;
  sweepHits: number;
  passes: number;
  residual: number;
  velocity: [number, number];
  renderPosition: [number, number, number];
  renderYaw: number;
  footprint: BodyFootprintSummary;
}

interface ImpactLogEntry {
  kind: string;
  colliderId: string | null;
  closingSpeed: number;
  intensity: number;
  hpLoss: number;
  direction: string;
  x: number;
  z: number;
  nx: number;
  nz: number;
}

interface AirtimeFeatureSummary {
  id: string;
  kind: RoadFeatureKind;
  splineId: string;
  start: number;
  end: number;
  ramp: number;
  top: number;
  down: number;
  height: number;
  waves: number;
}

interface AirtimeProfileSpec {
  baseY?: number;
  z0?: number;
  features?: Array<Partial<RoadFeature> & { kind: RoadFeatureKind }>;
}

interface AirtimeDebugBase {
  airState: AirState;
  airborne: boolean;
  airTime: number;
  lastAirTime: number;
  lastAirDistance: number;
  lastLandingVy: number;
  lastLandingScrub: number;
  heightAtCar: number;
  /** RC-04: last air-time toast text shown (null before any counted jump). */
  lastAirToast: string | null;
  /** RC-04: number of air-time toasts issued (one per counted jump). */
  airToastCount: number;
}

interface AirtimeDebugSurface {
  splineId: string;
  arc: number;
  lateral: number;
  distance: number;
  onPavement: boolean;
}

interface AirtimeDebugResult extends AirtimeDebugBase {
  world: 'synthetic' | 'endless' | 'circuit' | 'free-roam';
  arc: number;
  splineId: string | null;
  lift: number;
  grade: number;
  feature: AirtimeFeatureSummary | null;
  catalogHash: string | null;
  catalogCount: number;
  endlessDeck: (Omit<EndlessDeckWindow, 'features'> & { features: AirtimeFeatureSummary[] }) | null;
  endlessDeckHash: string | null;
  /** Whether the live Endless world has the vertical deck enabled (MP off). */
  verticalEnabled?: boolean;
  surface: AirtimeDebugSurface | null;
  synthetic: { baseY: number; z0: number; s: number; features: number } | null;
}

interface QaMoverSpec {
  x: number;
  z: number;
  yaw?: number;
  halfLength?: number;
  halfWidth?: number;
  radius?: number;
  height?: number;
  y?: number;
  vx?: number;
  vz?: number;
  yawRate?: number;
  kind?: ColliderKind;
}

interface QaMoverState {
  x: number;
  z: number;
  yaw: number;
  vx: number;
  vz: number;
  prevX: number;
  prevZ: number;
  prevYaw: number;
  halfLength: number;
  halfWidth: number;
  radius: number;
  height: number;
}

interface ColliderFilter {
  world?: 'static' | 'endless' | 'circuit';
  kind?: string;
  tag?: string;
  shape?: string;
  idPrefix?: string;
  near?: [number, number, number];
  limit?: number;
}

function summarizeCollider(c: Collider): ColliderSummary {
  const num = (v: number, fallback = 0): number =>
    Number.isFinite(v) ? v : fallback;
  const r3 = (v: number): number => +num(v).toFixed(3);
  const x = r3(c.x);
  const y = r3(c.y);
  const z = r3(c.z);
  const height = r3(c.height);
  return {
    x,
    y,
    z,
    radius: r3(c.radius),
    height,
    kind: c.kind,
    tag: c.tag ?? c.kind,
    id: c.id ?? null,
    shape: c.shape ?? 'circle',
    yMin: r3(c.yMin ?? c.y),
    yMax: r3(c.yMax ?? c.y + c.height),
    halfLength: r3(c.halfLength ?? 0),
    halfWidth: r3(c.halfWidth ?? 0),
    yaw: r3(c.yaw ?? 0),
    ax: r3(c.ax ?? c.x),
    az: r3(c.az ?? c.z),
    bx: r3(c.bx ?? c.x),
    bz: r3(c.bz ?? c.z),
    vx: r3(c.vx ?? 0),
    vz: r3(c.vz ?? 0),
    prevX: r3(c.prevX ?? c.x),
    prevZ: r3(c.prevZ ?? c.z),
    prevYaw: r3(c.prevYaw ?? c.yaw ?? 0),
  };
}

interface RoadsDebugHook {
  revision: number;
  splines: Array<{
    id: string;
    width: number;
    closed: boolean;
    length: number;
    kind: RoadProfile['kind'];
    profile: RoadProfile;
    openings: Array<{
      junctionId: string;
      connectorId: string;
      connectorEnd: 'start' | 'end';
      hostArc: number;
      halfSpan: number;
      start: number;
      end: number;
    }>;
  }>;
  topology: Array<{
    id: string;
    connectorId: string;
    hostId: string;
    hostArc: number;
    connectorEnd: 'start' | 'end';
    mouthHalfWidth: number;
    mouthArcStart: number;
    mouthArcEnd: number;
    trimStart: number;
    trimEnd: number;
    priority: 'host' | 'connector';
    laneLinkCount: number;
  }>;
  medianRuns: Array<{
    splineId: string;
    halfWidth: number;
    height: number;
    thickness: number;
    points: number;
  }>;
  surfaces(
    x: number,
    z: number,
    radius?: number,
  ): Array<{
    splineId: string;
    kind: RoadProfile['kind'];
    distance: number;
    lateral: number;
    arc: number;
    onPavement: boolean;
    onApron: boolean;
    surfaceY: number;
    priority: number;
  }>;
  nearby(
    x: number,
    z: number,
    radius?: number,
  ): Array<{
    splineId: string;
    kind: RoadProfile['kind'];
    distance: number;
    lateral: number;
    arc: number;
  }>;
  nearest(
    x: number,
    z: number,
    maxDistance?: number,
  ): {
    splineId: string;
    index: number;
    distance: number;
    x: number;
    y: number;
    z: number;
    tx: number;
    tz: number;
  } | null;
  poseAtArc(
    splineId: string,
    arc: number,
  ): { x: number; y: number; z: number; tx: number; tz: number; s: number } | null;
  openingMargin(splineId: string, arc: number): number | null;
  nearJunction(x: number, z: number, margin?: number): boolean;
}

function createRoadsDebug(roads: Roads): RoadsDebugHook {
  const splineById = (id: string) => roads.splines.find((s) => s.id === id) ?? null;
  const mapSurface = (h: RoadSurfaceHit) => ({
    splineId: h.spline.id,
    kind: h.profile.kind,
    distance: h.distance,
    lateral: h.lateral,
    arc: h.arc,
    onPavement: h.onPavement,
    onApron: h.onApron,
    surfaceY: h.surfaceY,
    priority: h.priority,
  });
  return {
    get revision() {
      return roads.revision;
    },
    get splines() {
      return roads.splines.map((spline) => ({
        id: spline.id,
        width: spline.width,
        closed: spline.closed,
        length: spline.length,
        kind: roads.profileOf(spline).kind,
        profile: roads.profileOf(spline),
        openings: roads.junctionOpenings(spline).map((o) => ({
          junctionId: o.junctionId,
          connectorId: o.connectorId,
          connectorEnd: o.connectorEnd,
          hostArc: o.hostArc,
          halfSpan: o.halfSpan,
          start: o.start,
          end: o.end,
        })),
      }));
    },
    get topology() {
      return roads.topology.map((t) => ({
        id: t.id,
        connectorId: t.connector.id,
        hostId: t.host.id,
        hostArc: t.hostArc,
        connectorEnd: t.connectorEnd,
        mouthHalfWidth: t.mouthHalfWidth,
        mouthArcStart: t.mouthArcStart,
        mouthArcEnd: t.mouthArcEnd,
        trimStart: t.trimStart,
        trimEnd: t.trimEnd,
        priority: t.priority,
        laneLinkCount: t.laneLinks?.length ?? 0,
      }));
    },
    get medianRuns() {
      return roads.medianRuns.map((r) => ({
        splineId: r.spline.id,
        halfWidth: r.halfWidth,
        height: r.height,
        thickness: r.thickness,
        points: r.points.length,
      }));
    },
    surfaces: (x, z, radius = 30) => roads.querySurfaces(x, z, radius).map(mapSurface),
    nearby: (x, z, radius = 30) =>
      roads.nearbyRoads(x, z, radius).map((h) => ({
        splineId: h.spline.id,
        kind: h.profile.kind,
        distance: h.distance,
        lateral: h.lateral,
        arc: h.arc,
      })),
    nearest: (x, z, maxDistance = 50) => {
      const hit = roads.closest(x, z, maxDistance);
      if (!hit) return null;
      return {
        splineId: hit.spline.id,
        index: hit.index,
        distance: hit.distance,
        x: hit.point.x,
        y: hit.point.y,
        z: hit.point.z,
        tx: hit.tangent.x,
        tz: hit.tangent.z,
      };
    },
    poseAtArc: (splineId, arc) => roads.centerlinePoseById(splineId, arc),
    openingMargin: (splineId, arc) => {
      const spline = splineById(splineId);
      return spline ? roads.openingMargin(spline, arc) : null;
    },
    nearJunction: (x, z, margin = 0) => roads.nearJunction(x, z, margin),
  };
}

// Debug/QA handle (read-only snapshot of live game state + QA helpers).
window.__HD__ = {
  snapshot: () => {
    const wastedLive =
      mode === 'wasted'
        ? Math.min(WASTED_DURATION, Math.max(0, (performance.now() - wastedStartMs) / 1000))
        : wastedElapsed;
    const sessionFlags: SessionFlags = {
      mode: activeRunMode(),
      worldKind: circuit.active ? 'circuit' : endless.active ? 'endless' : 'static',
      paused: mode === 'paused',
      wrecked: car.isWrecked(),
      wasted: mode === 'wasted',
      gameOver: mode === 'gameover',
      raceActive: circuit.active && (mpInWorld ? mp.isWorldPhase() : race.isActive()),
    };
    const renderInfo = engine.getRenderInfo();
    return {
    mode,
    playMode: activeRunMode(),
    world: circuit.active ? 'circuit' : endless.active ? 'endless' : 'static',
    fps: Math.round(fps),
    vehicleId: car.getVehicleId(),
    vehicleName: car.getVehicleSpec().name,
    paint: car.getPaintColor(),
    hp: +car.getHp().toFixed(2),
    maxHp: car.getMaxHp(),
    damageStage: car.getDamageStage(),
    wrecked: car.isWrecked(),
    wreckCause: car.getWreckCause(),
    leakRate: +car.getLeakRate().toFixed(3),
    invulnSeconds: +car.getInvulnSeconds().toFixed(2),
    gameOver: mode === 'gameover',
    gameOverSummary: gameOverSummary ? { ...gameOverSummary } : null,
    wasted: {
      active: mode === 'wasted',
      elapsed: +wastedLive.toFixed(2),
      duration: WASTED_DURATION,
      remaining: +Math.max(0, WASTED_DURATION - wastedLive).toFixed(2),
      timeScale: WASTED_TIME_SCALE,
      overlayVisible: menus.isWastedOpen(),
    },
    sessionTime: +sessionTime.toFixed(2),
    sessionFlags,
    controlsLocked:
      mode !== 'playing' ||
      car.isWrecked() ||
      (circuit.active &&
        (mpInWorld ? mp.controlsLocked() : race.controlsLocked())),
    effects: car.getEffectCounts(),
    cameraMode: chase.getMode(),
    camera: chase.getState(),
    cockpit: car.getCockpitState(),
    driverShake: settings.driverShake !== false,
    speedCapKph: +car.getSpeedCapKph().toFixed(1),
    garage: { vehicleId: garageVehicle, paint: garagePaint },
    pos: car.telemetry.position.toArray().map((n) => +n.toFixed(2)),
    speedKph: +car.telemetry.speedKph.toFixed(1),
    heading: +Math.atan2(car.telemetry.forward.x, car.telemetry.forward.z).toFixed(3),
    damage: +(car.telemetry.damage ?? 0).toFixed(3),
    crashHold: +car.getCrashHold().toFixed(2),
    carModel: car.usesGlb,
    hasInterior: car.hasGlbInterior,
    modelInfo: car.modelInfo,
    gear: car.telemetry.gear,
    rpm: +car.telemetry.rpm.toFixed(2),
    surface: car.telemetry.surface,
    drifting: car.telemetry.drifting,
    slip: +car.telemetry.slip.toFixed(2),
    boost: +car.telemetry.boost.toFixed(2),
    airborne: car.telemetry.airborne,
    airState: car.telemetry.airState ?? 'grounded',
    airTime: +(car.telemetry.airTime ?? 0).toFixed(3),
    airDistance: +(car.telemetry.airDistance ?? 0).toFixed(2),
    airPeakHeight: +(car.telemetry.airPeakHeight ?? 0).toFixed(2),
    lastAirTime: +(car.telemetry.lastAirTime ?? 0).toFixed(3),
    lastAirDistance: +(car.telemetry.lastAirDistance ?? 0).toFixed(2),
    lastLandingVy: +(car.telemetry.lastLandingVy ?? 0).toFixed(2),
    lastLandingScrub: +(car.telemetry.lastLandingScrub ?? 0).toFixed(4),
    timeOfDay: +sky.timeOfDay.toFixed(2),
    distanceKm: +stats.distanceKm.toFixed(3),
    driftScore: Math.round(stats.driftScore),
    splines: roads.splines.length,
    hasSave: save.hasSave(),
    sprint: sprint.getState(),
    endless: endless.getState(),
    circuit: circuit.getState(),
    race: race.getState(),
    multiplayer: {
      phase: mp.currentPhase,
      roomCode: mp.currentRoomCode,
      connected: mp.isConnected,
      inWorld: mpInWorld,
      track: mp.currentTrack,
      distanceM: mp.currentDistanceM,
      leavePrompt: mpLeavePrompt,
      playerName: mp.selfDisplayName,
      vehicleId: mp.selfVehicleId,
      paint: mp.selfPaintColor,
      resultsOpen: menus.isResultsOpen(),
      resultsActive: mp.isResultsActive,
    },
    garagePreview: showroom.getState(),
    wind: wind.getState(),
    fov: +camera.fov.toFixed(1),
    renderScale: +engine.getRenderScale().toFixed(2),
    drawCalls: renderInfo.calls,
    triangles: renderInfo.triangles,
    renderInfo: {
      programs: renderInfo.programs,
      textures: renderInfo.textures,
      geometries: renderInfo.geometries,
    },
    frameCount: perf.frameCount,
    wildlife: wildlife.getStats(car.telemetry.position),
    traffic: traffic.getStats(),
    controls: {
      horn: input.controls.horn,
      handbrake: input.controls.handbrake,
      boost: input.controls.boost,
    },
    touchActive: touch.isLive(),
    carScreenY: +(0.5 -
      car.telemetry.position
        .clone()
        .add(new THREE.Vector3(0, 0.7, 0))
        .project(camera).y *
        0.5).toFixed(3),
    };
  },
  perfDebug: () => {
    const renderInfo = engine.getRenderInfo();
    const mapDebug = hud.getMapDebug();
    const endlessState = endless.active ? endless.getState() : null;
    return perf.snapshot({
      render: {
        calls: renderInfo.calls,
        triangles: renderInfo.triangles,
        programs: renderInfo.programs,
        textures: renderInfo.textures,
        geometries: renderInfo.geometries,
        renderScale: +engine.getRenderScale().toFixed(3),
      },
      hud: {
        updates: mapDebug.hudUpdates,
        gaugeDraws: mapDebug.gaugeDraws,
        mapDraws: mapDebug.mapDraws,
        mapBuilds: mapDebug.builds,
        mapCacheHits: mapDebug.cacheHits,
      },
      endless: endlessState
        ? {
            active: endlessState.active,
            s: endlessState.s,
            chunks: endlessState.chunks,
            chunkBuilds: endlessState.chunkBuilds,
            chunkQueue: endlessState.chunkQueue,
            tileQueue: endlessState.tileQueue,
            queuedTiles: endlessState.queuedTiles,
            chunkSliceMs: endlessState.chunkSliceMs,
            chunkBuildMs: endlessState.chunkBuildMs,
            budgetMs: endlessState.budgetMs,
            tileRebuildMaxMs: endlessState.tileRebuildMaxMs,
            staleTiles: endlessState.staleTiles,
            cars: endlessState.cars,
            visibleCars: endlessState.visibleCars,
          }
        : null,
      quality: settings.quality,
    });
  },
  setHp: (hp) => {
    car.setHp(hp);
    return car.getHp();
  },
  setZoneDamage: (zones) => {
    car.debugSetZoneDamage(zones);
    const z = car.telemetry.zoneDamage;
    return {
      front: z?.front ?? 0,
      rear: z?.rear ?? 0,
      left: z?.left ?? 0,
      right: z?.right ?? 0,
      engine: z?.engine ?? 0,
    };
  },
  setInvuln: (seconds) => {
    car.setInvulnerable(seconds);
    return car.getInvulnSeconds();
  },
  saveNow: () => saveGame(true),
  setTime: (hours) => sky.setTime(hours),
  teleport: (x, z, yaw = 0) => {
    car.reset(new THREE.Vector3(x, world.heightAt(x, z), z), yaw);
    chase.snap();
  },
  setAirtimeProfile: (spec) => {
    if (!spec) {
      qaAirtimeProfile = null;
      return false;
    }
    const baseY =
      typeof spec.baseY === 'number' && Number.isFinite(spec.baseY)
        ? spec.baseY
        : QA_AIRTIME_DEFAULT_BASE_Y;
    const z0 = typeof spec.z0 === 'number' && Number.isFinite(spec.z0) ? spec.z0 : 0;
    const features: RoadFeature[] = [];
    const rawList = Array.isArray(spec.features) ? spec.features : [];
    for (let i = 0; i < rawList.length; i++) {
      const raw = rawList[i];
      if (!raw || typeof raw !== 'object') continue;
      const kind = raw.kind as RoadFeatureKind;
      if (!ROAD_FEATURE_KINDS.includes(kind)) continue;
      const num = (v: unknown, fallback = 0): number =>
        typeof v === 'number' && Number.isFinite(v) ? v : fallback;
      const feature: RoadFeature = {
        id: typeof raw.id === 'string' && raw.id ? raw.id : `qa-${i}`,
        kind,
        splineId: typeof raw.splineId === 'string' ? raw.splineId : 'qa-airtime',
        start: num(raw.start),
        ramp: num(raw.ramp),
        top: num(raw.top),
        down: num(raw.down),
        height: num(raw.height),
      };
      if (typeof raw.waves === 'number' && Number.isFinite(raw.waves)) {
        feature.waves = raw.waves;
      }
      features.push(feature);
    }
    qaAirtimeProfile = { baseY, z0, features };
    return true;
  },
  roadCharacterFeaturePose: (featureId: string, arcOffset = 0) => {
    const f = ROAD_CATALOG.find((x) => x.id === featureId);
    if (!f) return null;
    const spline = roads.splines.find((s) => s.id === f.splineId);
    if (!spline) return null;
    const samples = spline.samples;
    if (samples.length < 2) return null;
    let arc = f.start + arcOffset;
    if (spline.closed) arc = ((arc % spline.length) + spline.length) % spline.length;
    else arc = Math.max(0, Math.min(spline.length, arc));
    // Interpolate between the two samples bracketing the requested arc.
    let hi = 1;
    while (hi < samples.length - 1 && samples[hi].distance < arc) hi++;
    let lo = hi - 1;
    let aLo = samples[lo].distance;
    let aHi = samples[hi].distance;
    if (spline.closed && aHi < aLo) {
      // Wrap segment across the loop seam.
      if (arc >= aLo) aHi += spline.length;
      else aLo -= spline.length;
    }
    const span = aHi - aLo;
    const t = span > 1e-6 ? Math.max(0, Math.min(1, (arc - aLo) / span)) : 0;
    const p0 = samples[lo].point;
    const p1 = samples[hi].point;
    const t0 = samples[lo].tangent;
    const t1 = samples[hi].tangent;
    const tx = t0.x + (t1.x - t0.x) * t;
    const ty = t0.y + (t1.y - t0.y) * t;
    const tz = t0.z + (t1.z - t0.z) * t;
    const tl = Math.hypot(tx, ty, tz) || 1;
    return {
      featureId: f.id,
      splineId: f.splineId,
      arc,
      x: p0.x + (p1.x - p0.x) * t,
      y: p0.y + (p1.y - p0.y) * t,
      z: p0.z + (p1.z - p0.z) * t,
      yaw: Math.atan2(tx / tl, tz / tl),
      length: spline.length,
    };
  },
  roadCharacterDebug: () => {
    const pos = car.telemetry.position;
    const x = pos.x;
    const z = pos.z;
    const hits = roads.querySurfaces(x, z, 30, airtimeRoadScratch);
    const hit = hits.length > 0 ? hits[0] : null;
    const splineId = hit?.spline.id ?? null;
    const arc = hit?.arc ?? 0;
    const lift = hit ? roads.roadCharacterLiftAt(hit.spline, arc) : 0;
    const grade = hit ? roads.roadCharacterGradeAt(hit.spline, arc) : 0;
    const feature = hit ? roads.roadCharacterFeatureAt(hit.spline, arc) : null;
    // Also provide catalog summary (static) for QA.
    const bySpline: Record<string, number> = {};
    for (const f of roads.roadFeatures) bySpline[f.splineId] = (bySpline[f.splineId] ?? 0) + 1;
    return {
      world: circuit.active ? 'circuit' : (endless.active ? 'endless' : 'free-roam'),
      x: +x.toFixed(2),
      z: +z.toFixed(2),
      splineId,
      arc: +arc.toFixed(2),
      lift: +lift.toFixed(4),
      grade: +grade.toFixed(5),
      feature: feature ? { id: feature.id, kind: feature.kind, splineId: feature.splineId, start: feature.start, ramp: feature.ramp, top: feature.top, down: feature.down, height: feature.height, waves: feature.waves ?? null } : null,
      catalogHash: roadCatalogHash(),
      catalogCount: roads.roadFeatures.length,
      catalogBySpline: bySpline,
      surface: hit ? { splineId: hit.spline.id, arc: +hit.arc.toFixed(2), lateral: +hit.lateral.toFixed(2), distance: +hit.distance.toFixed(2), onPavement: hit.onPavement } : null,
    };
  },
  airtimeDebug: () => {
    const pos = car.telemetry.position;
    const x = pos.x;
    const z = pos.z;
    const base: AirtimeDebugBase = {
      airState: car.telemetry.airState ?? 'grounded',
      airborne: car.telemetry.airborne,
      airTime: +(car.telemetry.airTime ?? 0).toFixed(3),
      lastAirTime: +(car.telemetry.lastAirTime ?? 0).toFixed(3),
      lastAirDistance: +(car.telemetry.lastAirDistance ?? 0).toFixed(2),
      lastLandingVy: +(car.telemetry.lastLandingVy ?? 0).toFixed(2),
      lastLandingScrub: +(car.telemetry.lastLandingScrub ?? 0).toFixed(4),
      heightAtCar: +world.heightAt(x, z).toFixed(3),
      lastAirToast,
      airToastCount,
    };
    const profile = qaAirtimeProfile;
    if (profile) {
      const s = z - profile.z0;
      const sample = qaAirtimeEval(z);
      const lift = sample.lift;
      const grade = sample.grade;
      const active = qaAirtimeActiveFeature(z);
      return {
        ...base,
        world: 'synthetic',
        arc: +s.toFixed(2),
        splineId: null,
        lift: +lift.toFixed(4),
        grade: +grade.toFixed(5),
        feature: active ? summarizeAirtimeFeature(active) : null,
        catalogHash: roadCatalogHash(),
        catalogCount: ROAD_CATALOG.length,
        endlessDeck: null,
        endlessDeckHash: null,
        surface: null,
        synthetic: {
          baseY: profile.baseY,
          z0: profile.z0,
          s: +s.toFixed(2),
          features: profile.features.length,
        },
      };
    }
    if (endless.active) {
      const s = endless.playerArc();
      const deck = endlessDeckWindow(s);
      const enabled = endless.verticalFeaturesEnabled();
      const active = enabled ? endlessActiveFeatureAt(s) : null;
      return {
        ...base,
        world: 'endless',
        arc: +s.toFixed(2),
        splineId: null,
        lift: +(enabled ? endlessFeatureLift(s) : 0).toFixed(4),
        grade: +(enabled ? endlessFeatureGrade(s) : 0).toFixed(5),
        feature: active ? summarizeAirtimeFeature(active) : null,
        catalogHash: null,
        catalogCount: 0,
        endlessDeck: {
          ...deck,
          features: deck.features.map(summarizeAirtimeFeature),
        },
        endlessDeckHash: endlessDeckHash(),
        verticalEnabled: endless.verticalFeaturesEnabled(),
        surface: null,
        synthetic: null,
      };
    }
    let surface: AirtimeDebugSurface | null = null;
    let feature: AirtimeFeatureSummary | null = null;
    let arc = 0;
    let splineId: string | null = null;
    let lift = 0;
    let grade = 0;
    if (!circuit.active) {
      const hits = roads.querySurfaces(x, z, 30, airtimeRoadScratch);
      if (hits.length > 0) {
        const hit = hits[0];
        splineId = hit.spline.id;
        arc = hit.arc;
        lift = roads.roadCharacterLiftAt(hit.spline, arc);
        grade = roads.roadCharacterGradeAt(hit.spline, arc);
        const active = roads.roadCharacterFeatureAt(hit.spline, arc);
        feature = active ? summarizeAirtimeFeature(active) : null;
        surface = {
          splineId,
          arc: +arc.toFixed(2),
          lateral: +hit.lateral.toFixed(2),
          distance: +hit.distance.toFixed(2),
          onPavement: hit.onPavement,
        };
      }
    }
    return {
      ...base,
      world: circuit.active ? 'circuit' : 'free-roam',
      arc: +arc.toFixed(2),
      splineId,
      lift: +lift.toFixed(4),
      grade: +grade.toFixed(5),
      feature,
      catalogHash: roadCatalogHash(),
      catalogCount: ROAD_CATALOG.length,
      endlessDeck: null,
      endlessDeckHash: null,
      surface,
      synthetic: null,
    };
  },
  endlessStart: (s = 0, lateral = ENDLESS_START_LATERAL) => {
    sprint.stop();
    enterEndless(s, lateral, null);
    if (mode === 'paused') resumeGame();
    else if (mode !== 'playing') beginDrive();
    chase.snap();
    return endless.getState();
  },
  endlessJump: (s, lateral = ENDLESS_START_LATERAL) => {
    if (!endless.active) {
      return window.__HD__?.endlessStart(s, lateral) ?? null;
    }
    const anchor = endless.getProgress().anchor;
    const pose = endless.start(s, lateral, anchor);
    updateEndlessEnvironmentRuntime(envRuntime, s);
    sky.setEnvironmentBias(envRuntime.palette);
    car.reset(pose.position, pose.yaw);
    chase.snap();
    return endless.getState();
  },
  endlessProgress: () => endless.getProgress(),
  endlessVerticalFeatures: (enabled?: boolean) => {
    if (typeof enabled === 'boolean') endless.setVerticalFeatures(enabled);
    return { enabled: endless.verticalFeaturesEnabled() };
  },
  endlessDeckAt: (s: number) => endless.deckDebugAt(Number.isFinite(s) ? s : 0),
  endlessStageNpcScenario: (mode) => endless.stageNpcScenario(mode),
  freeCam: (pos, lookAt) => {
    if (!pos || !lookAt) {
      freeCamPos = null;
      return;
    }
    freeCamPos = new THREE.Vector3(pos[0], pos[1], pos[2]);
    freeCamLook = new THREE.Vector3(lookAt[0], lookAt[1], lookAt[2]);
  },
  setObjectVisible: (name, visible) => {
    let count = 0;
    scene.traverse((obj) => {
      if (obj.name === name) {
        obj.visible = visible;
        count++;
      }
    });
    return count;
  },
  setTrafficEnabled: (enabled) => {
    trafficEnabled = !!enabled;
    traffic.group.visible = trafficEnabled && !endless.active && !circuit.active;
    // Multiplayer Endless Highway always runs traffic-free.
    endless.setTrafficEnabled(
      trafficEnabled && !(mpInWorld && mp.currentTrack === 'highway'),
    );
    return trafficEnabled;
  },
  endlessRoad: (range = 800) => {
    const out: number[] = [];
    endless.fillMapPolyline(out, range);
    return out;
  },
  trafficCars: (includeHidden = false) => {
    if (endless.active) return endless.mapTrafficState(includeHidden);
    return traffic.mapTrafficState(includeHidden);
  },
  trafficLaneState: (includeHidden = false) => {
    if (endless.active) return endless.mapTrafficState(includeHidden);
    return traffic.mapTrafficState(includeHidden);
  },
  trafficStageScenario: (mode) => traffic.stageScenario(mode),
  trafficReleaseStage: () => traffic.releaseStage(),
  physics: () => car.getPhysicsState(),
  collisionProbe: (spec) => car.debugContact(spec),
  mapDebug: () => hud.getMapDebug(),
  environments: () => ({
    ...snapshotEnvironmentRuntime(envRuntime),
    endless: endless.active ? endless.getState() : null,
  }),
  garageSelect: (vehicleId, paint) => {
    const id = clampVehicleId(vehicleId, garageVehicle);
    const spec = specOf(id);
    garageVehicle = id;
    garagePaint =
      typeof paint === 'number' && Number.isFinite(paint) && spec.paints.includes(paint)
        ? paint
        : spec.defaultPaint;
    menus.setGarage(garageVehicle, garagePaint);
    car.setVehicle(garageVehicle, garagePaint);
    syncVehicleRefs();
    showroom.setSelection(garageVehicle, garagePaint);
    if (garageOpenFrom) updateShowroomStage();
    if (mode === 'title') chase.snap();
    return car.getVehicleId() === garageVehicle;
  },
  garagePreviewState: () => showroom.getState(),
  worldMapState: () => worldMap.getDebugState(),
  timeTrialStart: () => {
    startTimeTrial();
    return race.getState();
  },
  raceRestart: () => {
    startTimeTrial();
    return race.getState();
  },
  raceState: () => race.getState(),
  multiplayer: () => mp.getState(),
  multiplayerHud: () => mp.getHudData(),
  multiplayerSnapError: (dx, dz) => {
    mp.debugInjectEchoError(dx, dz);
  },
  multiplayerLeave: () => {
    leaveMultiplayer();
    return true;
  },
  multiplayerStart: (laps, track, distanceM) => mp.sendStart(laps, track, distanceM),
  multiplayerSendLobby: (ready, vehicleId, paint, laps, track, distanceM) =>
    mp.sendLobby(ready, vehicleId, paint, laps, track, distanceM),
  multiplayerRematch: () => mp.sendReturnLobby(),
  circuitState: () => circuit.getState(),
  circuitPose: (s, lateral = 0) => {
    const p = circuit.poseAt(s, lateral);
    return {
      x: +p.position.x.toFixed(3),
      y: +p.position.y.toFixed(3),
      z: +p.position.z.toFixed(3),
      yaw: +p.yaw.toFixed(4),
      s: +p.s.toFixed(3),
    };
  },
  circuitProject: (x, z) => {
    const p = circuit.projectInfo(x, z);
    return { s: +p.s.toFixed(3), lateral: +p.lateral.toFixed(3), distance: +p.distance.toFixed(3) };
  },
  circuitOutline: () => circuit.getOutlinePoints(),
  circuitGates: () => circuit.getGatePoints(),
  worldVisibility: () => ({
    terrain: terrain.group.visible,
    roads: roads.group.visible,
    props: props.group.visible,
    wildlife: wildlife.group.visible,
    traffic: traffic.group.visible,
    circuit: circuit.group.visible,
    endless: endless.group.visible,
  }),
  hudSync: () => {
    hud.update({
      telemetry: car.telemetry,
      fps,
      timeOfDay: sky.timeOfDay,
      distanceKm: stats.distanceKm,
      driftScore: stats.driftScore,
      cameraMode: chase.getMode(),
      wrecked: car.isWrecked(),
      race: currentRaceHud(),
    });
    return true;
  },
  circuitExit: () => {
    exitCircuit();
    if (mode !== 'title') {
      const s = findSpawn();
      car.setVehicle(garageVehicle, garagePaint);
      syncVehicleRefs();
      car.reset(s.position, s.yaw);
      chase.snap();
    }
    return {
      circuit: circuit.getState(),
      world: circuit.active ? 'circuit' : endless.active ? 'endless' : 'static',
    };
  },
  setCameraMode: (modeName) => {
    if (
      modeName === 'chase' ||
      modeName === 'far' ||
      modeName === 'hood' ||
      modeName === 'driver'
    ) {
      chase.setMode(modeName);
    }
    settings.cameraMode = chase.getMode();
    save.saveSettings(settings);
    menus.setSettings(settings);
    return chase.getMode();
  },
  cameraSet: (modeName) => window.__HD__?.setCameraMode(modeName) ?? chase.getMode(),
  cameraMode: () => chase.getMode(),
  cameraShake: (strength) => {
    chase.shake(strength);
  },
  heightAt: (x, z) => {
    const h = world.heightAt(x, z);
    return Number.isFinite(h) ? h : 0;
  },
  collidersNear: (x, z, radius) => {
    const out: Collider[] = [];
    carColliders.queryNear(x, z, radius, out);
    return out.map(summarizeCollider);
  },
  collidersSwept: (x0, z0, x1, z1, radius) => {
    const out: Collider[] = [];
    carColliders.querySwept!(x0, z0, x1, z1, radius, out);
    return out.map(summarizeCollider);
  },
  collidersBy: (filter) => {
    const out: ColliderSummary[] = [];
    const limit = Number.isFinite(filter.limit) ? Math.max(1, filter.limit as number) : 64;
    const near = filter.near;
    const match = (c: Collider): boolean => {
      if (filter.kind !== undefined && c.kind !== filter.kind) return false;
      if (filter.tag !== undefined && (c.tag ?? c.kind) !== filter.tag) return false;
      if (filter.shape !== undefined && (c.shape ?? 'circle') !== filter.shape) return false;
      if (filter.idPrefix !== undefined && !(c.id ?? '').startsWith(filter.idPrefix)) {
        return false;
      }
      if (near) {
        if (!Number.isFinite(c.x) || !Number.isFinite(c.z)) return false;
        const dx = c.x - near[0];
        const dz = c.z - near[1];
        if (dx * dx + dz * dz > near[2] * near[2]) return false;
      }
      return true;
    };
    if (filter.world === 'endless') {
      const list = endless.colliderList(qaColliderScratch);
      for (let i = 0; i < list.length && out.length < limit; i++) {
        if (match(list[i])) out.push(summarizeCollider(list[i]));
      }
      return out;
    }
    if (filter.world === 'circuit') {
      const list = circuit.colliderList(qaColliderScratch);
      for (let i = 0; i < list.length && out.length < limit; i++) {
        if (match(list[i])) out.push(summarizeCollider(list[i]));
      }
      return out;
    }
    const list = props.colliderList();
    for (let i = 0; i < list.length && out.length < limit; i++) {
      if (match(list[i])) out.push(summarizeCollider(list[i]));
    }
    return out;
  },
  simPause: (paused) => {
    simPaused = !!paused;
    return simPaused;
  },
  simStep: (dt, controls) => {
    if (mode !== 'playing') return;
    qaControls.steer = controls?.steer ?? 0;
    qaControls.throttle = controls?.throttle ?? 0;
    qaControls.brake = controls?.brake ?? 0;
    qaControls.handbrake = controls?.handbrake ?? false;
    qaControls.boost = controls?.boost ?? false;
    qaControls.horn = controls?.horn ?? false;
    stepWorldAndCar(dt, qaControls, true);
  },
  audioDebug: (patch, dt) => {
    if (patch && typeof patch === 'object') audio.debugStep(patch, dt ?? 1 / 60);
    return audio.getDebugState();
  },
  debugSetMotion: (vx, vz) => {
    car.debugSetMotion(vx, vz);
  },
  carPhysics: () => ({
    ...car.getPhysicsStats(),
    footprint: car.getBodyFootprint(),
  }),
  bodyFootprint: () => car.getBodyFootprint(),
  cameraClearance: () => chase.cameraClearance(),
  impactLog: () => impactLog.map((e) => ({ ...e })),
  clearImpactLog: () => {
    impactLog.length = 0;
  },
  stageMover: (spec) => {
    if (!spec) {
      qaMover = null;
      qaMoverYawRate = 0;
      return null;
    }
    const halfLength = spec.halfLength ?? 2.2;
    const halfWidth = spec.halfWidth ?? 1.0;
    const baseY = Number.isFinite(spec.y)
      ? (spec.y as number)
      : world.heightAt(spec.x, spec.z);
    qaMover = {
      id: 'qa-mover',
      x: spec.x,
      y: baseY,
      z: spec.z,
      radius: spec.radius ?? Math.hypot(halfLength, halfWidth),
      height: spec.height ?? 1.45,
      kind: spec.kind ?? 'traffic',
      halfLength,
      halfWidth,
      yaw: spec.yaw ?? 0,
      vx: spec.vx ?? 0,
      vz: spec.vz ?? 0,
      prevX: spec.x,
      prevZ: spec.z,
      prevYaw: spec.yaw ?? 0,
      mass: 1280,
    };
    qaMoverYawRate = spec.yawRate ?? 0;
    return window.__HD__?.moverState() ?? null;
  },
  moverState: () => {
    const m = qaMover;
    if (!m) return null;
    return {
      x: m.x,
      z: m.z,
      yaw: m.yaw ?? 0,
      vx: m.vx ?? 0,
      vz: m.vz ?? 0,
      prevX: m.prevX ?? m.x,
      prevZ: m.prevZ ?? m.z,
      prevYaw: m.prevYaw ?? m.yaw ?? 0,
      halfLength: m.halfLength ?? 2.2,
      halfWidth: m.halfWidth ?? 1.0,
      radius: m.radius,
      height: m.height,
    };
  },
  boundaryInfo: () => props.getBoundaryInfo(),
  roadPoints: (stride = 40) => {
    const step = Math.max(1, Math.floor(stride));
    return roads.splines.map((s) => ({
      id: s.id,
      width: s.width,
      points: s.samples
        .filter((_, i) => i % step === 0)
        .map((p) => [+p.point.x.toFixed(1), +p.point.z.toFixed(1)]),
    }));
  },
  roadwayBlockers: () => props.countRoadwayBlockers(),
  roadsDebug: createRoadsDebug(roads),
};

const boot = document.getElementById('boot');
boot?.classList.add('done');
setTimeout(() => boot?.remove(), 700);
