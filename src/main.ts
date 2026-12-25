import * as THREE from 'three';
import { Engine } from './core/engine';
import { Input } from './core/input';
import type {
  CameraMode,
  CarControls,
  Collider,
  ColliderKind,
  ColliderWorld,
  GameOverSummary,
  GameSettings,
  HudData,
  SessionFlags,
  WorldSampler,
} from './core/types';
import { Terrain } from './world/terrain';
import { Roads } from './world/roads';
import { PropSystem } from './world/props';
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
import { Menus } from './ui/menus';
import { TouchControls } from './ui/touch';
import { EngineAudio } from './audio/engine-audio';
import { SaveSystem } from './save/save';
import type { SaveData } from './save/save';
import { SprintMode } from './game/sprint';
import { EndlessDrive, ENDLESS_START_LATERAL } from './game/endless';
import type { EndlessNpcStageResult } from './game/endless';
import { SpeedWind } from './fx/speed-wind';
import {
  DEFAULT_VEHICLE_ID,
  clampVehicleId,
  specOf,
  type VehicleId,
} from './shared/vehicle-specs';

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

/**
 * World sampler router: the endless highway owns the ground while active,
 * otherwise the static terrain answers exactly as before.
 */
const world: WorldSampler = {
  get size() {
    return endless.active ? endless.size : terrain.size;
  },
  heightAt(x, z) {
    return endless.active ? endless.heightAt(x, z) : terrain.heightAt(x, z);
  },
  normalAt(x, z, out) {
    return endless.active ? endless.normalAt(x, z, out) : terrain.normalAt(x, z, out);
  },
  surfaceAt(x, z) {
    return endless.active ? endless.surfaceAt(x, z) : terrain.surfaceAt(x, z);
  },
  reliefAt(x, z) {
    return endless.active ? endless.heightAt(x, z) : terrain.baseHeightAt(x, z);
  },
};

// Static props + dynamic traffic + grazing deer colliders. While the endless
// highway is active the hidden static world contributes no colliders at all.
// `trafficEnabled` is a QA-only switch used by `qa:handling` so grip probes
// run on an empty road instead of colliding with random AI cars.
let trafficEnabled = true;
const carColliders: ColliderWorld = {
  queryNear(x, z, radius, out) {
    if (endless.active) return endless.queryNear(x, z, radius, out);
    props.queryNear(x, z, radius, out);
    if (trafficEnabled) traffic.queryNear(x, z, radius, out);
    wildlife.queryNear(x, z, radius, out);
    return out;
  },
};

const car = new Car(scene, world, roads, carColliders);
const chase = new ChaseCamera(camera, car, world, carColliders);
const wind = new SpeedWind(scene, camera);
const input = new Input(window);
const hud = new HUD(hudRoot, roads, world);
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
};
car.onImpact = (event) => {
  const pos = car.telemetry.position;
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

const sprintRoot = document.createElement('div');
sprintRoot.id = 'sprint';
document.body.appendChild(sprintRoot);
const sprint = new SprintMode(scene, terrain, roads, sprintRoot);

const menus = new Menus(
  menuRoot,
  {
    onStartNew: () => startNew(),
    onContinue: () => continueGame(),
    onStartEndless: () => startEndless(),
    onStartSprint: () => startSprint(),
    onResume: () => resumeGame(),
    onRestart: () => restartGame(),
    onSaveQuit: () => saveAndQuit(),
    onQuitToTitle: () => quitToTitle(false),
    onSettingsChange: (updated) => applySettings(updated),
    onVehicleChange: (vehicleId, paint) => selectGarageVehicle(vehicleId, paint),
    onCameraModeChange: (cameraMode) => announceCameraMode(cameraMode),
  },
  settings,
);

type Mode = 'title' | 'playing' | 'paused' | 'gameover';
let mode: Mode = 'title';
let gameOverSummary: GameOverSummary | null = null;
let sessionTime = 0;

/** Keep HUD/audio/wind specs in sync with the active car. */
function syncVehicleRefs(): void {
  const spec = car.getVehicleSpec();
  wind.setReference(spec.speedWindRefKph);
}

/**
 * Garage selection callback (title/pause). In the title the parked car swaps
 * live; mid-run the change applies on restart/next drive (Menus shows a note).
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
}

/** Push persisted camera preferences into the rig (mode, FOV, shake, head shake). */
function applyCameraSettings(): void {
  chase.setBaseFov(settings.fov);
  chase.setShakeScale(settings.cameraShake);
  chase.setDriverShake(settings.driverShake !== false);
  chase.setMode(settings.cameraMode ?? 'chase');
}

function beginDrive(): void {
  mode = 'playing';
  menus.hide();
  hud.setVisible(true);
  audio.init();
  audio.setSettings(settings.volume, settings.muted);
  audio.setPaused(false);
  input.steerSensitivity = settings.steerSensitivity;
  engine.setQuality(settings.quality);
  chase.setBaseFov(settings.fov);
  chase.setShakeScale(settings.cameraShake);
  chase.setDriverShake(settings.driverShake !== false);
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
  setStaticWorldVisible(false);
  const pose = endless.start(atS, lateral, anchor);
  hud.setEndlessMap(endless);
  car.reset(pose.position, pose.yaw);
  chase.snap();
}

/** Leave the endless highway and restore the static coast road. */
function exitEndless(): void {
  if (!endless.active) return;
  endless.stop();
  hud.setEndlessMap(null);
  setStaticWorldVisible(true);
}

function startEndless(): void {
  sprint.stop();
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
  sprint.stop();
  exitEndless();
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
  exitEndless();
  const pose = sprint.start();
  if (!pose) {
    hud.toast('SPRINT UNAVAILABLE');
    return;
  }
  car.setVehicle(garageVehicle, garagePaint);
  syncVehicleRefs();
  car.restoreForNewRun(pose.position, pose.yaw);
  sessionTime = 0;
  gameOverSummary = null;
  chase.snap();
  if (mode !== 'playing') beginDrive();
  hud.toast('HORIZON SPRINT');
}

function applySave(data: SaveData): void {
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

function pauseGame(): void {
  if (mode !== 'playing') return;
  mode = 'paused';
  menus.showPause(endless.active);
  audio.setPaused(true);
  saveGame(true);
}

function resumeGame(): void {
  if (mode !== 'paused') return;
  mode = 'playing';
  menus.hide();
  audio.setPaused(false);
}

function restartGame(): void {
  startNew();
}

/** Enter the single-player Game Over state. Never saves the wrecked car. */
function triggerGameOver(cause: string): void {
  if (mode === 'gameover' || mode === 'title') return;
  mode = 'gameover';
  const spec = car.getVehicleSpec();
  gameOverSummary = {
    vehicleId: spec.id,
    distanceKm: stats.distanceKm,
    topSpeedKph: stats.topSpeedKph,
    driftScore: stats.driftScore,
    cause,
    playTime: sessionTime,
  };
  touch.setActive(false);
  audio.setHorn(false);
  audio.setPaused(false);
  audio.gameOver();
  hud.toast('WRECKED');
  menus.showGameOver(gameOverSummary);
}

/**
 * Return to the title. `saveProgress` persists a healthy run first; Game Over
 * passes false so a wrecked car is never written to storage.
 */
function quitToTitle(saveProgress = true): void {
  if (saveProgress && (mode === 'playing' || mode === 'paused')) saveGame(true);
  sprint.stop();
  // The title camera orbits a static-world car, so step off the endless road
  // after capturing its progress; Continue restores it from the save.
  if (endless.active) {
    exitEndless();
  }
  const s = findSpawn();
  car.setVehicle(garageVehicle, garagePaint);
  syncVehicleRefs();
  car.reset(s.position, s.yaw);
  mode = 'title';
  // The title orbit is an exterior view: never keep the cockpit shell hidden.
  chase.setCockpitActive(false);
  chase.snap();
  gameOverSummary = null;
  hud.setVisible(false);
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
  const progress = endless.active ? endless.getProgress() : null;
  const saveVehicle = garageVehicle;
  const saveSpec = specOf(saveVehicle);
  const hpForSave =
    car.getVehicleId() === saveVehicle
      ? car.getHp()
      : saveSpec.maxHp;
  const ok = save.save({
    player: {
      position: [
        car.telemetry.position.x,
        car.telemetry.position.y,
        car.telemetry.position.z,
      ],
      quaternion: [
        car.telemetry.quaternion.x,
        car.telemetry.quaternion.y,
        car.telemetry.quaternion.z,
        car.telemetry.quaternion.w,
      ],
    },
    timeOfDay: sky.timeOfDay,
    stats,
    vehicleId: saveVehicle,
    paint: garagePaint,
    hp: hpForSave,
    cameraMode: chase.getMode(),
    playerName,
    ...(progress ? { endless: progress } : {}),
  });
  if (!silent) hud.toast(ok ? 'SAVED' : 'SAVE FAILED');
  return ok;
}

function togglePause(): void {
  if (mode === 'playing') pauseGame();
  else if (mode === 'paused') resumeGame();
}

input.onPause = togglePause;
input.onReset = () => {
  if (mode !== 'playing') return;
  // R only repositions: it never repairs HP and never escapes a wreck.
  if (car.isWrecked()) {
    hud.toast('WRECKED');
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
  if (mode === 'playing') startSprint();
};
input.onHorn = (held) => {
  if (held && mode === 'playing' && !endless.active) {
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

car.setVehicle(garageVehicle, garagePaint);
syncVehicleRefs();
car.reset(spawn.position, spawn.yaw);
chase.setCockpitActive(false);
applyCameraSettings();
chase.snap();
menus.setGarage(garageVehicle, garagePaint);
hud.setVisible(false);
menus.showTitle(save.hasSave());
engine.setQuality(settings.quality);
sky.setDayLength(settings.dayCycleMinutes * 60);

engine.onFrame((dt) => {
  fps = fps * 0.92 + (1 / Math.max(dt, 1e-4)) * 0.08;
  input.update(dt);
  const night = nightAmount(sky.timeOfDay);
  car.setNight(night);
  engine.setEnvironmentIntensity(0.9 - 0.62 * night);
  const cockpitView = chase.isDriverMode();
  engine.setSpeedFx(
    car.telemetry.speedKph,
    car.telemetry.boosting,
    dt,
    car.getVehicleSpec().hudMaxKph,
    cockpitView,
  );

  touch.setActive(mode === 'playing');
  audio.setHorn(mode === 'playing' && input.controls.horn);

  if (mode === 'playing' || mode === 'gameover') {
    /* World and fleet move first, then the player resolves against the
       colliders for this frame. This keeps solid traffic truly solid: a car
       can no longer advance into the player after the player has already
       been pushed out for the frame. In Game Over the wreck stays the star:
       controls are locked, the world keeps running and the car keeps
       burning/smoking while the overlay is up. */
    const playing = mode === 'playing';
    const controls = playing ? input.controls : neutralControls;
    if (endless.active) {
      endless.update(
        dt,
        car.telemetry.position,
        car.telemetry.forward,
        car.telemetry.velocity,
      );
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
      wildlife.update(dt, car.telemetry.position, playing && input.controls.horn);
    }
    car.update(dt, controls);
    sky.update(dt, car.telemetry.position);
    chase.update(dt);

    /* onWreck may have flipped mode to 'gameover' inside car.update. */
    if (mode === 'playing') {
      sessionTime += dt;
      const speed = Math.max(0, car.telemetry.speedKph);
      stats.distanceKm += (speed * dt) / 3600;
      stats.topSpeedKph = Math.max(stats.topSpeedKph, speed);
      if (car.telemetry.drifting) {
        stats.driftScore += car.telemetry.slip * speed * dt * 0.25;
      }
    }

    audio.update(car.telemetry, dt);

    const data: HudData = {
      telemetry: car.telemetry,
      fps,
      timeOfDay: sky.timeOfDay,
      distanceKm: stats.distanceKm,
      driftScore: stats.driftScore,
      cameraMode: chase.getMode(),
      wrecked: car.isWrecked(),
    };
    hud.update(data);

    if (mode === 'playing') {
      autosaveTimer -= dt;
      if (autosaveTimer <= 0) {
        autosaveTimer = 20;
        if (!car.isWrecked()) saveGame(true);
      }
    }
  } else {
    if (mode === 'title') {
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
      });
    }
  }

  if (freeCamPos) {
    camera.position.copy(freeCamPos);
    camera.lookAt(freeCamLook);
  }

  wind.setSuppressed(chase.isDriverMode());
  wind.update(
    dt,
    mode === 'playing' ? car.telemetry.speedKph : 0,
    mode === 'playing' && car.telemetry.boosting,
  );
  engine.render();
});

engine.start();

declare global {
  interface Window {
    __HD__?: {
      snapshot(): unknown;
      setTime(hours: number): void;
      teleport(x: number, z: number, yaw?: number): void;
      roadPoints(): Array<{ id: string; width: number; points: number[][] }>;
      roadwayBlockers(): number;
      endlessStart(s?: number, lateral?: number): unknown;
      endlessJump(s: number, lateral?: number): unknown;
      endlessProgress(): unknown;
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
      saveNow(): boolean;
      mapDebug(): unknown;
      freeCam(pos?: [number, number, number], lookAt?: [number, number, number]): void;
      setObjectVisible(name: string, visible: boolean): number;
      setTrafficEnabled(enabled: boolean): boolean;
      garageSelect(vehicleId: string, paint?: number): boolean;
      cameraSet(mode: CameraMode): string;
      setCameraMode(mode: CameraMode): string;
      cameraMode(): string;
      cameraShake(strength: number): void;
      heightAt(x: number, z: number): number;
      collidersNear(
        x: number,
        z: number,
        radius: number,
      ): Array<{ x: number; y: number; z: number; radius: number; height: number; kind: string }>;
    };
  }
}

// Debug/QA handle (read-only snapshot of live game state + QA helpers).
window.__HD__ = {
  snapshot: () => {
    const sessionFlags: SessionFlags = {
      mode: endless.active ? 'endless' : sprint.isActive() ? 'sprint' : 'free',
      worldKind: endless.active ? 'endless' : 'static',
      paused: mode === 'paused',
      wrecked: car.isWrecked(),
      gameOver: mode === 'gameover',
      raceActive: false,
    };
    return {
    mode,
    world: endless.active ? 'endless' : 'static',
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
    sessionTime: +sessionTime.toFixed(2),
    sessionFlags,
    controlsLocked: mode !== 'playing' || car.isWrecked(),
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
    timeOfDay: +sky.timeOfDay.toFixed(2),
    distanceKm: +stats.distanceKm.toFixed(3),
    driftScore: Math.round(stats.driftScore),
    splines: roads.splines.length,
    hasSave: save.hasSave(),
    sprint: sprint.getState(),
    endless: endless.getState(),
    wind: wind.getState(),
    fov: +camera.fov.toFixed(1),
    renderScale: +engine.getRenderScale().toFixed(2),
    drawCalls: engine.getRenderInfo().calls,
    triangles: engine.getRenderInfo().triangles,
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
  setHp: (hp) => {
    car.setHp(hp);
    return car.getHp();
  },
  saveNow: () => saveGame(true),
  setTime: (hours) => sky.setTime(hours),
  teleport: (x, z, yaw = 0) => {
    car.reset(new THREE.Vector3(x, world.heightAt(x, z), z), yaw);
    chase.snap();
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
    car.reset(pose.position, pose.yaw);
    chase.snap();
    return endless.getState();
  },
  endlessProgress: () => endless.getProgress(),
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
    traffic.group.visible = trafficEnabled && !endless.active;
    endless.setTrafficEnabled(trafficEnabled);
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
    if (mode === 'title') chase.snap();
    return car.getVehicleId() === garageVehicle;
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
    return out.map((c) => ({
      x: +c.x.toFixed(2),
      y: +c.y.toFixed(2),
      z: +c.z.toFixed(2),
      radius: +c.radius.toFixed(2),
      height: +c.height.toFixed(2),
      kind: c.kind,
    }));
  },
  roadPoints: () =>
    roads.splines.map((s) => ({
      id: s.id,
      width: s.width,
      points: s.samples
        .filter((_, i) => i % 40 === 0)
        .map((p) => [+p.point.x.toFixed(1), +p.point.z.toFixed(1)]),
    })),
  roadwayBlockers: () => props.countRoadwayBlockers(),
};

const boot = document.getElementById('boot');
boot?.classList.add('done');
setTimeout(() => boot?.remove(), 700);
