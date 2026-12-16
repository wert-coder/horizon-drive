import * as THREE from 'three';
import { Engine } from './core/engine';
import { Input } from './core/input';
import type { GameSettings, HudData } from './core/types';
import { Terrain } from './world/terrain';
import { Roads } from './world/roads';
import { PropSystem } from './world/props';
import { SkySystem } from './world/sky';
import { Car } from './vehicle/car';
import { TrafficSystem } from './vehicle/traffic';
import { ChaseCamera } from './camera/chase';
import { HUD } from './ui/hud';
import { Menus } from './ui/menus';
import { EngineAudio } from './audio/engine-audio';
import { SaveSystem } from './save/save';
import type { SaveData } from './save/save';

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
};
const settings: GameSettings = { ...defaultSettings, ...(save.loadSettings() ?? {}) };

const terrain = new Terrain(scene);
const roads = new Roads(scene, terrain);
terrain.setRoads(roads);
const props = new PropSystem(scene, terrain, roads);
const sky = new SkySystem(scene);
const car = new Car(scene, terrain, roads, props);
const traffic = new TrafficSystem(scene, terrain, roads);
const chase = new ChaseCamera(camera, car, terrain);
const input = new Input(window);
const hud = new HUD(hudRoot, roads, terrain);
const audio = new EngineAudio();
const menus = new Menus(
  menuRoot,
  {
    onStartNew: () => startNew(),
    onContinue: () => continueGame(),
    onResume: () => resumeGame(),
    onRestart: () => restartGame(),
    onSaveQuit: () => saveAndQuit(),
    onSettingsChange: (updated) => applySettings(updated),
  },
  settings,
);

type Mode = 'title' | 'playing' | 'paused';
let mode: Mode = 'title';
let stats = { distanceKm: 0, topSpeedKph: 0, driftScore: 0 };
let autosaveTimer = 20;
let fps = 60;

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

function applySettings(updated: GameSettings): void {
  Object.assign(settings, updated);
  save.saveSettings(settings);
  engine.setQuality(settings.quality);
  audio.setSettings(settings.volume, settings.muted);
  input.steerSensitivity = settings.steerSensitivity;
  sky.setDayLength(settings.dayCycleMinutes * 60);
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
  sky.setDayLength(settings.dayCycleMinutes * 60);
  chase.snap();
  autosaveTimer = 20;
  hud.toast('DRIVE');
}

function startNew(): void {
  const s = findSpawn();
  car.reset(s.position, s.yaw);
  stats = { distanceKm: 0, topSpeedKph: 0, driftScore: 0 };
  sky.setTime(10.5);
  beginDrive();
}

function applySave(data: SaveData): void {
  const p = data.player.position;
  const q = data.player.quaternion;
  const quat = new THREE.Quaternion(q[0], q[1], q[2], q[3]);
  const yaw = new THREE.Euler().setFromQuaternion(quat, 'YXZ').y;
  car.reset(new THREE.Vector3(p[0], p[1], p[2]), yaw);
  sky.setTime(data.timeOfDay);
  stats = { ...data.stats };
}

function continueGame(): void {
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
  menus.showPause();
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

function saveAndQuit(): void {
  saveGame(true);
  mode = 'title';
  hud.setVisible(false);
  audio.setPaused(true);
  menus.showTitle(save.hasSave());
}

function saveGame(silent: boolean): boolean {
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
  const s = findSpawn();
  car.reset(s.position, s.yaw);
  chase.snap();
  hud.toast('RESET');
};
input.onCamera = () => {
  if (mode !== 'title') chase.toggle();
};
input.onMute = () => {
  settings.muted = !settings.muted;
  audio.setSettings(settings.volume, settings.muted);
  save.saveSettings(settings);
  hud.toast(settings.muted ? 'MUTED' : 'SOUND ON');
};

car.reset(spawn.position, spawn.yaw);
chase.snap();
hud.setVisible(false);
menus.showTitle(save.hasSave());
engine.setQuality(settings.quality);
sky.setDayLength(settings.dayCycleMinutes * 60);

engine.onFrame((dt) => {
  fps = fps * 0.92 + (1 / Math.max(dt, 1e-4)) * 0.08;
  input.update(dt);

  if (mode === 'playing') {
    car.update(dt, input.controls);
    traffic.update(dt, car.telemetry.position);
    sky.update(dt, car.telemetry.position);
    chase.update(dt);

    const speed = Math.max(0, car.telemetry.speedKph);
    stats.distanceKm += (speed * dt) / 3600;
    stats.topSpeedKph = Math.max(stats.topSpeedKph, speed);
    if (car.telemetry.drifting) {
      stats.driftScore += car.telemetry.slip * speed * dt * 0.25;
    }

    audio.update(car.telemetry, dt);

    const data: HudData = {
      telemetry: car.telemetry,
      fps,
      timeOfDay: sky.timeOfDay,
      distanceKm: stats.distanceKm,
      driftScore: stats.driftScore,
    };
    hud.update(data);

    autosaveTimer -= dt;
    if (autosaveTimer <= 0) {
      autosaveTimer = 20;
      saveGame(true);
    }
  } else {
    sky.update(mode === 'paused' ? 0 : dt, camera.position);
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

  engine.render();
});

engine.start();

const boot = document.getElementById('boot');
boot?.classList.add('done');
setTimeout(() => boot?.remove(), 700);
