/**
 * Pure vehicle registry shared by the client, QA probes and (later) the
 * multiplayer Worker. No three.js / DOM imports allowed here.
 */

export type VehicleId = 'hatch' | 'gt' | 'muscle' | 'trail';

export interface EngineProfile {
  /** Base engine pitch multiplier at idle. */
  basePitch: number;
  /** Extra pitch multiplier added near redline. */
  redlinePitch: number;
  /** 0..1 timbre hint (0 = smooth six, 1 = lumpy V8 / diesel). */
  timbre: number;
}

export interface VehicleSpec {
  id: VehicleId;
  name: string;
  className: string;
  description: string;

  /* ---- physics (SI units; speeds in m/s internally) ---- */
  mass: number;
  topSpeedKph: number;
  boostSpeedKph: number;
  engineAccel: number;
  tractionCap: number;
  torqueBase: number;
  torquePeak: number;
  brakeAccel: number;
  reverseAccel: number;
  drag: number;
  rolling: number;
  engineBrake: number;
  coastDrag: number;
  offroadDrag: number;
  boostAccel: number;
  boostTraction: number;
  boostDrain: number;
  boostRegen: number;
  latAccelMax: number;
  downforceAccel: number;
  downforceRefSpeed: number;
  latRate: number;
  maxYawRate: number;
  yawResponse: number;
  maxSteer: number;
  steerRate: number;
  steerReturn: number;
  handbrakeLatRate: number;
  handbrakeLatLimit: number;
  handbrakeYawMult: number;
  handbrakeResponse: number;
  handbrakeDecel: number;
  wheelbase: number;
  track: number;
  wheelRadius: number;
  rideHeight: number;
  bodyRadius: number;
  bodyOffset: number;
  gears: readonly number[];
  reverseRatio: number;
  finalDrive: number;
  redlineRpm: number;
  shiftUp: number;
  shiftDown: number;
  shiftTime: number;

  /* ---- durability ---- */
  maxHp: number;
  /** Multiplier on incoming damage (>1 = more fragile). */
  damageTaken: number;
  /** Multiplier on critical leak rate. */
  leakRate: number;

  /* ---- camera ---- */
  chaseDistance: number;
  chaseHeight: number;
  farDistance: number;
  hoodOffset: readonly [number, number, number];
  driverEye: readonly [number, number, number];
  cockpitFov: number;
  nearPlane: number;

  /* ---- HUD / audio / FX ---- */
  hudMaxKph: number;
  audioMaxSpeedKph: number;
  engineProfile: EngineProfile;
  speedWindRefKph: number;

  /* ---- model ---- */
  modelUrl: string;
  fallbackDims: readonly [number, number, number];
  paints: readonly number[];
  defaultPaint: number;
}

/** Shared paint palette (matches the existing coupe palette). */
export const VEHICLE_PAINTS: readonly number[] = [
  0xc4121f, // solar red
  0x0f2a4a, // midnight blue
  0xd9dde2, // pearl white
  0x15181c, // obsidian
  0x8d9aa5, // titanium silver
  0xd8a018, // signal amber
  0x14493c, // british green
  0x4b2a7a, // violet
];

const BASE_GEARS: readonly number[] = [3.2, 2.35, 1.85, 1.5, 1.27, 1.1];

export const VEHICLES: Readonly<Record<VehicleId, VehicleSpec>> = {
  hatch: {
    id: 'hatch',
    name: 'Pulse Hatch',
    className: 'Compact hatchback',
    description: 'Light and eager to turn in; low top speed and thin panels.',
    mass: 1050,
    topSpeedKph: 145,
    boostSpeedKph: 160,
    engineAccel: 7.4,
    tractionCap: 6.3,
    torqueBase: 0.78,
    torquePeak: 0.22,
    brakeAccel: 13.5,
    reverseAccel: 5.4,
    drag: 0.00048,
    rolling: 0.5,
    engineBrake: 3.2,
    coastDrag: 0.085,
    offroadDrag: 0.72,
    boostAccel: 4.4,
    boostTraction: 1.5,
    boostDrain: 0.075,
    boostRegen: 0.045,
    latAccelMax: 24.0,
    downforceAccel: 4.4,
    downforceRefSpeed: 60,
    latRate: 20,
    maxYawRate: 3.8,
    yawResponse: 25,
    maxSteer: 0.66,
    steerRate: 24,
    steerReturn: 26,
    handbrakeLatRate: 0.55,
    handbrakeLatLimit: 0.72,
    handbrakeYawMult: 2.0,
    handbrakeResponse: 20,
    handbrakeDecel: 7.0,
    wheelbase: 2.5,
    track: 1.56,
    wheelRadius: 0.31,
    rideHeight: 0.58,
    bodyRadius: 0.96,
    bodyOffset: 1.05,
    gears: BASE_GEARS,
    reverseRatio: 3.4,
    finalDrive: 3.75,
    redlineRpm: 7200,
    shiftUp: 0.92,
    shiftDown: 0.46,
    shiftTime: 0.13,
    maxHp: 90,
    damageTaken: 1.15,
    leakRate: 1.1,
    chaseDistance: 5.6,
    chaseHeight: 2.0,
    farDistance: 8.5,
    hoodOffset: [0, 1.16, 0.72],
    driverEye: [0.35, 1.11, 0.0],
    cockpitFov: 68,
    nearPlane: 0.05,
    hudMaxKph: 180,
    audioMaxSpeedKph: 160,
    engineProfile: { basePitch: 1.1, redlinePitch: 0.55, timbre: 0.1 },
    speedWindRefKph: 145,
    modelUrl: 'models/hatch.glb',
    fallbackDims: [1.72, 1.42, 3.8],
    paints: VEHICLE_PAINTS,
    defaultPaint: 0xd9dde2,
  },
  gt: {
    id: 'gt',
    name: 'Horizon GT',
    className: 'Sports coupe',
    description: 'Balanced default coupe; the handling baseline for the roster.',
    mass: 1280,
    topSpeedKph: 175,
    boostSpeedKph: 195,
    engineAccel: 9.4,
    tractionCap: 6.9,
    torqueBase: 0.78,
    torquePeak: 0.22,
    brakeAccel: 15.0,
    reverseAccel: 5.8,
    drag: 0.00045,
    rolling: 0.55,
    engineBrake: 3.4,
    coastDrag: 0.08,
    offroadDrag: 0.72,
    boostAccel: 5.0,
    boostTraction: 1.6,
    boostDrain: 0.075,
    boostRegen: 0.04,
    latAccelMax: 25.0,
    downforceAccel: 5.0,
    downforceRefSpeed: 70,
    latRate: 20,
    maxYawRate: 3.6,
    yawResponse: 24,
    maxSteer: 0.60,
    steerRate: 24,
    steerReturn: 26,
    handbrakeLatRate: 0.55,
    handbrakeLatLimit: 0.72,
    handbrakeYawMult: 1.95,
    handbrakeResponse: 20,
    handbrakeDecel: 7.0,
    wheelbase: 2.7,
    track: 1.71,
    wheelRadius: 0.36,
    rideHeight: 0.62,
    bodyRadius: 1.0,
    bodyOffset: 1.12,
    gears: BASE_GEARS,
    reverseRatio: 3.4,
    finalDrive: 3.6,
    redlineRpm: 7800,
    shiftUp: 0.92,
    shiftDown: 0.46,
    shiftTime: 0.14,
    maxHp: 100,
    damageTaken: 1.0,
    leakRate: 1.0,
    chaseDistance: 6.4,
    chaseHeight: 2.25,
    farDistance: 9.6,
    hoodOffset: [0, 1.24, 0.82],
    driverEye: [0.36, 1.065, -0.02],
    cockpitFov: 68,
    nearPlane: 0.05,
    hudMaxKph: 220,
    audioMaxSpeedKph: 195,
    engineProfile: { basePitch: 1.0, redlinePitch: 0.6, timbre: 0.2 },
    speedWindRefKph: 175,
    modelUrl: 'models/car.glb',
    fallbackDims: [1.9, 1.28, 4.3],
    paints: VEHICLE_PAINTS,
    defaultPaint: 0xc4121f,
  },
  muscle: {
    id: 'muscle',
    name: 'Ridgeback GT',
    className: 'Muscle coupe',
    description: 'Highest top speed, heavy and stable; slower to rotate, strong in shoves.',
    mass: 1560,
    topSpeedKph: 205,
    boostSpeedKph: 225,
    engineAccel: 10.2,
    tractionCap: 7.0,
    torqueBase: 0.8,
    torquePeak: 0.24,
    brakeAccel: 14.0,
    reverseAccel: 5.4,
    drag: 0.00042,
    rolling: 0.58,
    engineBrake: 3.2,
    coastDrag: 0.075,
    offroadDrag: 0.76,
    boostAccel: 5.4,
    boostTraction: 1.55,
    boostDrain: 0.08,
    boostRegen: 0.038,
    latAccelMax: 22.5,
    downforceAccel: 4.2,
    downforceRefSpeed: 70,
    latRate: 18,
    maxYawRate: 3.2,
    yawResponse: 21,
    maxSteer: 0.54,
    steerRate: 22,
    steerReturn: 24,
    handbrakeLatRate: 0.52,
    handbrakeLatLimit: 0.68,
    handbrakeYawMult: 1.9,
    handbrakeResponse: 18,
    handbrakeDecel: 7.2,
    wheelbase: 2.85,
    track: 1.66,
    wheelRadius: 0.36,
    rideHeight: 0.6,
    bodyRadius: 1.02,
    bodyOffset: 1.18,
    gears: [3.0, 2.2, 1.72, 1.4, 1.18, 1.0],
    reverseRatio: 3.2,
    finalDrive: 3.45,
    redlineRpm: 7000,
    shiftUp: 0.92,
    shiftDown: 0.45,
    shiftTime: 0.16,
    maxHp: 120,
    damageTaken: 0.92,
    leakRate: 0.95,
    chaseDistance: 6.8,
    chaseHeight: 2.35,
    farDistance: 10.2,
    hoodOffset: [0, 1.3, 0.9],
    driverEye: [0.37, 1.075, -0.02],
    cockpitFov: 66,
    nearPlane: 0.05,
    hudMaxKph: 240,
    audioMaxSpeedKph: 230,
    engineProfile: { basePitch: 0.82, redlinePitch: 0.5, timbre: 0.85 },
    speedWindRefKph: 205,
    modelUrl: 'models/muscle.glb',
    fallbackDims: [1.94, 1.3, 4.75],
    paints: VEHICLE_PAINTS,
    defaultPaint: 0xd8a018,
  },
  trail: {
    id: 'trail',
    name: 'Trailhawk 4x4',
    className: 'Pickup / SUV',
    description: 'Slow but toughest; best off-road grip and shoves smaller cars.',
    mass: 1900,
    topSpeedKph: 125,
    boostSpeedKph: 140,
    engineAccel: 6.8,
    tractionCap: 7.6,
    torqueBase: 0.8,
    torquePeak: 0.2,
    brakeAccel: 13.0,
    reverseAccel: 5.8,
    drag: 0.0005,
    rolling: 0.62,
    engineBrake: 3.8,
    coastDrag: 0.09,
    offroadDrag: 0.45,
    boostAccel: 4.0,
    boostTraction: 1.75,
    boostDrain: 0.07,
    boostRegen: 0.04,
    latAccelMax: 20.0,
    downforceAccel: 2.5,
    downforceRefSpeed: 60,
    latRate: 18,
    maxYawRate: 3.0,
    yawResponse: 20,
    maxSteer: 0.58,
    steerRate: 22,
    steerReturn: 24,
    handbrakeLatRate: 0.5,
    handbrakeLatLimit: 0.65,
    handbrakeYawMult: 1.75,
    handbrakeResponse: 18,
    handbrakeDecel: 7.5,
    wheelbase: 3.0,
    track: 1.72,
    wheelRadius: 0.40,
    rideHeight: 0.76,
    bodyRadius: 1.08,
    bodyOffset: 1.28,
    gears: [3.4, 2.5, 1.95, 1.55, 1.25, 1.05],
    reverseRatio: 3.5,
    finalDrive: 3.9,
    redlineRpm: 6200,
    shiftUp: 0.9,
    shiftDown: 0.44,
    shiftTime: 0.18,
    maxHp: 150,
    damageTaken: 0.82,
    leakRate: 0.8,
    chaseDistance: 7.4,
    chaseHeight: 2.7,
    farDistance: 10.8,
    hoodOffset: [0, 1.62, 0.95],
    driverEye: [0.4, 1.55, 0.08],
    cockpitFov: 68,
    nearPlane: 0.05,
    hudMaxKph: 160,
    audioMaxSpeedKph: 150,
    engineProfile: { basePitch: 0.72, redlinePitch: 0.45, timbre: 0.6 },
    speedWindRefKph: 125,
    modelUrl: 'models/trail.glb',
    fallbackDims: [2.0, 1.85, 4.9],
    paints: VEHICLE_PAINTS,
    defaultPaint: 0x14493c,
  },
};

export const DEFAULT_VEHICLE_ID: VehicleId = 'gt';

export const VEHICLE_IDS: readonly VehicleId[] = ['hatch', 'gt', 'muscle', 'trail'];

export function isVehicleId(value: unknown): value is VehicleId {
  return value === 'hatch' || value === 'gt' || value === 'muscle' || value === 'trail';
}

export function clampVehicleId(value: unknown, fallback: VehicleId = DEFAULT_VEHICLE_ID): VehicleId {
  return isVehicleId(value) ? value : fallback;
}

export function specOf(id: VehicleId): VehicleSpec {
  return VEHICLES[id];
}

/** Top speed in m/s. */
export function topSpeedMs(spec: VehicleSpec): number {
  return spec.topSpeedKph / 3.6;
}

/** Boost cap in m/s. */
export function boostSpeedMs(spec: VehicleSpec): number {
  return spec.boostSpeedKph / 3.6;
}
