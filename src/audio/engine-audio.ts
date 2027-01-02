import type { CarTelemetry } from '../core/types';
import { clampVehicleId, specOf } from '../shared/vehicle-specs';

/**
 * Procedural WebAudio for Horizon Drive.
 *
 * The graph is built once from `init()` (a user gesture). `update()` only
 * schedules parameter ramps, never creates nodes. Crashes, the GAME OVER slow-mo
 * cue, gates, the finish sting and UI ticks are short one-shots that clean
 * themselves up via `onended`. Everything is synthesised: no samples, no network, no assets.
 *
 * Master chain: layers -> compressor/limiter -> master gain -> destination.
 * A `worldBus` fades all continuous gameplay layers on pause while one-shots
 * and the UI tick still reach the master.
 */

const ENGINE_RATIOS = [1, 1, 2] as const;
const ENGINE_MIX = [0.46, 0.3, 0.15] as const;
const ENGINE_DETUNE = [-7, 8, 5] as const;
const ENGINE_IDLE_HZ = 40;
const ENGINE_SPAN_HZ = 210;
const ENGINE_IDLE_RPM = 0.12;
const SHIFT_UP_TIME = 0.17;
const SHIFT_DOWN_TIME = 0.2;
const REV_BLIP_TIME = 0.22;
const CRUISE_DIP_TIME = 0.12;
const PAD_FREQS = [110, 164.81, 246.94] as const;
const PAD_DETUNE = [-6, 5, 9] as const;
const PAD_VOLUME = 0.02;
const DEFAULT_MAX_SPEED_KPH = 300;
const MASTER_SCALE = 0.9;
const METER_FFT_SIZE = 2048;
const CRASH_LOG_LIMIT = 12;
const CRASH_BUDGET_FREE = 0.7;
const CRASH_BUDGET_MAX = 3.2;
const CRASH_BUDGET_TAU = 0.22;
const CRASH_POLY_FLOOR = 0.42;
const CRASH_BUS_LEVEL = 0.95;

/* Crash material codes (index into the tables below). */
const CRASH_GENERIC = 0;
const CRASH_GUARDRAIL = 1;
const CRASH_MEDIAN = 2;
const CRASH_BOUNDARY = 3;
const CRASH_POLE = 4;
const CRASH_TRAFFIC = 5;
const CRASH_TREE = 6;
const CRASH_ROCK = 7;
const CRASH_BUILDING = 8;
const CRASH_SOFT = 9;
const CRASH_MATERIAL_NAMES = [
  'generic',
  'guardrail',
  'median',
  'boundary',
  'pole',
  'traffic',
  'tree',
  'rock',
  'building',
  'soft',
] as const;
const CRASH_BODY_SCALE = [1, 0.88, 0.92, 1.1, 0.84, 0.9, 0.82, 1.04, 1.16, 0.62] as const;
/** [min, max] pitch randomisation multiplier per material. */
const CRASH_PITCH: readonly (readonly [number, number])[] = [
  [0.9, 1.12],
  [0.9, 1.12],
  [0.86, 1.04],
  [0.8, 1.0],
  [0.9, 1.12],
  [0.88, 1.1],
  [0.9, 1.12],
  [0.85, 1.05],
  [0.8, 1.02],
  [0.85, 1.05],
];
const BARRIER_PARTIALS = [1, 2.08, 3.27, 4.62] as const;
const POLE_PARTIALS = [1, 2.37, 4.13, 5.91] as const;
const TRAFFIC_PARTIALS = [1, 1.83, 2.71, 3.96] as const;

export interface AudioDebugPatch {
  vehicleId?: string;
  speedKph?: number;
  rpm?: number;
  gear?: number;
  boost?: number;
  boosting?: boolean;
  drifting?: boolean;
  slip?: number;
  surface?: string;
  airborne?: boolean;
  wrecked?: boolean;
  damageStage?: string;
  /** `null` clears the field (restores the acceleration-proxy load fallback). */
  throttleInput?: number | null;
  /** `null` clears the field. */
  hp?: number | null;
  /** QA only: fire one crash through `crash()` after the step (FIFO queue). */
  crash?: { intensity: number; kind?: string; hpDelta?: number } | Array<{ intensity: number; kind?: string; hpDelta?: number }>;
  /** QA only: fire one RC-04 landing thump (0..1 strength) after the step. */
  landing?: number;
}

export interface AudioCrashLayerInfo {
  name: string;
  peak: number;
  freq: number;
}

export interface AudioCrashRecord {
  kind: string;
  material: string;
  intensity: number;
  hpDelta: number;
  weight: number;
  polyphonyScale: number;
  fatal: boolean;
  heavy: boolean;
  layers: AudioCrashLayerInfo[];
  time: number;
}

export interface AudioDebugState {
  ready: boolean;
  disposed: boolean;
  paused: boolean;
  muted: boolean;
  volume: number;
  contextState: string;
  sampleRate: number;
  baseLatency: number;
  currentTime: number;
  vehicleId: string;
  maxSpeedKph: number;
  profile: { basePitch: number; redlinePitch: number; timbre: number };
  engine: {
    rpmRaw: number;
    rpmEff: number;
    gear: number;
    load: number;
    loadSource: string;
    throttle: number;
    pitchHz: number;
    pitchScale: number;
    filterHz: number;
    level: number;
    subGain: number;
    burbleGain: number;
    burbleHz: number;
    intakeGain: number;
    exhaustGain: number;
    shiftMix: number;
    shiftDir: number;
    shiftCount: number;
    neutralRev: number;
    revBlip: number;
    overrun: number;
    rough: number;
    damageStage: string;
    damageLevel: number;
    wrecked: boolean;
  };
  motion: {
    speedKph: number;
    speedNorm: number;
    surface: string;
    airborne: boolean;
    /** RC-04 airborne wind-swell envelope (0..1). */
    airSwell: number;
    wind: number;
    windHz: number;
    windHiss: number;
    windHissHz: number;
    tyre: number;
    tyreHz: number;
    grit: number;
    gritHz: number;
    rumble: number;
    rumbleHz: number;
    whine: number;
    whineHz: number;
    boost: number;
    boostHz: number;
    boostPhase: number;
    whoosh: number;
    whooshHz: number;
    skid: number;
    skidHz: number;
    pad: number;
    horn: number;
  };
  graph: {
    persistentNodes: number;
    sources: number;
    voices: number;
    compressor: boolean;
    crashLimiter: boolean;
    analyser: boolean;
    noiseBuffer: boolean;
    masterGainTarget: number;
    worldBusLevel: number;
  };
  meter: {
    rms: number;
    peak: number;
    peakDb: number;
    outputPeak: number;
    limiterReductionDb: number;
    compressorReductionDb: number;
  };
  counters: {
    updates: number;
    shifts: number;
    pops: number;
    blowOffs: number;
    crashes: number;
    crashClamps: number;
    misfires: number;
    chimes: number;
    fireCrackles: number;
    oneShots: number;
    /** RC-04 landing thumps actually played (silent when muted/volume 0). */
    landings: number;
  };
  lastCrash: AudioCrashRecord | null;
  crashes: AudioCrashRecord[];
}

interface TelemetryView {
  vehicleId: string;
  speedKph: number;
  rpm: number;
  gear: number;
  boost: number;
  boosting: boolean;
  drifting: boolean;
  slip: number;
  surface: string;
  airborne: boolean;
  wrecked: boolean;
  damageStage: string;
  throttleInput: number;
  hp: number;
}

interface AudioReadout {
  rpmRaw: number;
  rpmEff: number;
  load: number;
  loadSource: string;
  throttle: number;
  pitchedRpm: number;
  pitchHz: number;
  pitchScale: number;
  filterHz: number;
  level: number;
  subGain: number;
  burbleGain: number;
  burbleHz: number;
  intakeGain: number;
  exhaustGain: number;
  shiftMix: number;
  shiftDir: number;
  shiftCount: number;
  neutralRev: number;
  revBlip: number;
  overrun: number;
  rough: number;
  damageStage: string;
  damageLevel: number;
  speedNorm: number;
  wind: number;
  windHz: number;
  windHiss: number;
  windHissHz: number;
  airSwell: number;
  tyre: number;
  tyreHz: number;
  grit: number;
  gritHz: number;
  rumble: number;
  rumbleHz: number;
  whine: number;
  whineHz: number;
  boostLevel: number;
  boostHz: number;
  boostPhase: number;
  whoosh: number;
  whooshHz: number;
  skid: number;
  skidHz: number;
  pad: number;
  horn: number;
}

function createReadout(): AudioReadout {
  return {
    rpmRaw: 0,
    rpmEff: 0,
    load: 0,
    loadSource: 'none',
    throttle: 0,
    pitchedRpm: 0,
    pitchHz: 0,
    pitchScale: 1,
    filterHz: 0,
    level: 0,
    subGain: 0,
    burbleGain: 0,
    burbleHz: 0,
    intakeGain: 0,
    exhaustGain: 0,
    shiftMix: 0,
    shiftDir: 0,
    shiftCount: 0,
    neutralRev: ENGINE_IDLE_RPM,
    revBlip: 0,
    overrun: 0,
    rough: 0,
    damageStage: 'healthy',
    damageLevel: 0,
    speedNorm: 0,
    wind: 0,
    windHz: 0,
    windHiss: 0,
    windHissHz: 0,
    airSwell: 0,
    tyre: 0,
    tyreHz: 0,
    grit: 0,
    gritHz: 0,
    rumble: 0,
    rumbleHz: 0,
    whine: 0,
    whineHz: 0,
    boostLevel: 0,
    boostHz: 0,
    boostPhase: 0,
    whoosh: 0,
    whooshHz: 0,
    skid: 0,
    skidHz: 0,
    pad: 0,
    horn: 0,
  };
}

function crashKindCode(kind: string): number {
  switch (kind) {
    case 'guardrail':
    case 'rail':
      return CRASH_GUARDRAIL;
    case 'median':
      return CRASH_MEDIAN;
    case 'boundary':
      return CRASH_BOUNDARY;
    case 'pole':
      return CRASH_POLE;
    case 'traffic':
      return CRASH_TRAFFIC;
    case 'tree':
      return CRASH_TREE;
    case 'rock':
      return CRASH_ROCK;
    case 'building':
    case 'wall':
    case 'pier':
      return CRASH_BUILDING;
    case 'bench':
    case 'bale':
    case 'animal':
    case 'curb':
      return CRASH_SOFT;
    default:
      return CRASH_GENERIC;
  }
}

/** Combined impact weight: 60 % normalized closing-speed intensity, 40 % HP loss. */
function crashWeight(level: number, hpLoss: number): number {
  const hpWeight = hpLoss > 0 ? clamp(hpLoss / 30, 0, 1) : level;
  return clamp(level * 0.6 + hpWeight * 0.4, 0, 1);
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function rand(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

function getAudioContextCtor(): typeof AudioContext | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
  };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
}

function createNoiseBuffer(ctx: AudioContext): AudioBuffer | null {
  try {
    const length = Math.max(1, Math.floor(ctx.sampleRate * 2.5));
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    // Deterministic LCG: one buffer shared by every noise layer.
    let seed = 0x12345678;
    for (let i = 0; i < length; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      data[i] = (seed / 0xffffffff) * 2 - 1;
    }
    return buffer;
  } catch {
    return null;
  }
}

function createSoftClipCurve(): Float32Array {
  const size = 1024;
  const curve = new Float32Array(size);
  const k = 2.4;
  const norm = Math.tanh(k);
  for (let i = 0; i < size; i++) {
    const x = (i / (size - 1)) * 2 - 1;
    curve[i] = Math.tanh(k * x) / norm;
  }
  return curve;
}

/** Pulse-ish harmonic series for the main engine voice; null if unsupported. */
function createEngineWave(ctx: AudioContext): PeriodicWave | null {
  if (typeof ctx.createPeriodicWave !== 'function') return null;
  try {
    const bins = 12;
    const real = new Float32Array(bins);
    const imag = new Float32Array(bins);
    for (let i = 1; i < bins; i++) {
      imag[i] = (i % 2 === 1 ? 1 : 0.55) / i;
    }
    return ctx.createPeriodicWave(real, imag, { disableNormalization: false });
  } catch {
    return null;
  }
}

export class EngineAudio {
  private ctx: AudioContext | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private master: GainNode | null = null;
  private worldBus: GainNode | null = null;

  private engineGain: GainNode | null = null;
  private engineFilter: BiquadFilterNode | null = null;
  private readonly engineOscs: OscillatorNode[] = [];
  private readonly engineVoiceGains: GainNode[] = [];
  private subOsc: OscillatorNode | null = null;
  private subGain: GainNode | null = null;
  private burbleOsc: OscillatorNode | null = null;
  private burbleGain: GainNode | null = null;
  private exhaustFilter: BiquadFilterNode | null = null;
  private exhaustGain: GainNode | null = null;
  private intakeFilter: BiquadFilterNode | null = null;
  private intakeGain: GainNode | null = null;

  private windGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private windHissGain: GainNode | null = null;
  private windHissFilter: BiquadFilterNode | null = null;
  private roarGain: GainNode | null = null;
  private roarFilter: BiquadFilterNode | null = null;
  private gritGain: GainNode | null = null;
  private gritFilter: BiquadFilterNode | null = null;
  private whineOsc: OscillatorNode | null = null;
  private whineFilter: BiquadFilterNode | null = null;
  private whineGain: GainNode | null = null;
  private skidGain: GainNode | null = null;
  private skidFilter: BiquadFilterNode | null = null;
  private rumbleGain: GainNode | null = null;
  private rumbleFilter: BiquadFilterNode | null = null;

  private boostGain: GainNode | null = null;
  private boostFilter: BiquadFilterNode | null = null;
  private boostOsc: OscillatorNode | null = null;
  private boostOscGain: GainNode | null = null;
  private boostNoiseGain: GainNode | null = null;
  private whooshGain: GainNode | null = null;
  private whooshFilter: BiquadFilterNode | null = null;

  private padGain: GainNode | null = null;
  private padFilter: BiquadFilterNode | null = null;

  private hornGain: GainNode | null = null;
  private hornFilter: BiquadFilterNode | null = null;
  private hornActive = false;
  private hornLevel = 0;

  /* Crash limiter + metering (pre-master analyser tap for headroom checks). */
  private crashBus: GainNode | null = null;
  private crashLimiter: DynamicsCompressorNode | null = null;
  private meter: AnalyserNode | null = null;
  private meterScratch: Float32Array | null = null;

  private noiseBuffer: AudioBuffer | null = null;
  private readonly sources: AudioScheduledSourceNode[] = [];
  private readonly persistentNodes: AudioNode[] = [];

  private ready = false;
  private disposed = false;
  private paused = false;
  private volume = 0.7;
  private muted = false;
  private masterTarget = 0;
  private worldBusTarget = 1;

  private engineLevel = 0;
  private prevSpeedKph = 0;
  private smoothedLoad = 0;
  private lastGear: number | null = null;
  private shiftTimer = 0;
  private shiftDuration = SHIFT_UP_TIME;
  private shiftDir = 0;
  private revBlip = 0;
  private neutralRev = ENGINE_IDLE_RPM;
  private launchRev = ENGINE_IDLE_RPM;
  private prevBoosting = false;
  /** Per-vehicle audio scaling refreshed whenever telemetry changes vehicle. */
  private audioVehicleId = '';
  private maxSpeedKph = DEFAULT_MAX_SPEED_KPH;
  private pitchBase = 1;
  private pitchRedline = 1;
  private timbre = 0;
  private boostPhase = 0;
  private airSwell = 0;
  private popCooldown = 0;
  /** Damage-layer state driven by telemetry (rough idle, misfires, fire). */
  private elapsed = 0;
  private damageStageKey = 'healthy';
  private misfireCooldown = 0;
  private warnCooldown = 0;
  private fireCooldown = 0;
  /** Last HP seen via telemetry; lets crash() recognise a fatal blow. */
  private lastKnownHp = NaN;

  /* Crash polyphony budget: decays with real context time between calls. */
  private crashBudget = 0;
  private crashStamp = 0;
  private readonly crashLog: AudioCrashRecord[] = [];

  /* Scratch views for update()/debug (never allocated inside the hot path). */
  private readonly tm: TelemetryView = {
    vehicleId: '',
    speedKph: 0,
    rpm: NaN,
    gear: NaN,
    boost: 0,
    boosting: false,
    drifting: false,
    slip: 0,
    surface: 'asphalt',
    airborne: false,
    wrecked: false,
    damageStage: 'healthy',
    throttleInput: NaN,
    hp: NaN,
  };
  private readonly ro: AudioReadout = createReadout();
  private readonly counters = {
    updates: 0,
    shifts: 0,
    pops: 0,
    blowOffs: 0,
    crashes: 0,
    crashClamps: 0,
    misfires: 0,
    chimes: 0,
    fireCrackles: 0,
    oneShots: 0,
    landings: 0,
  };

  private visibilityAttached = false;
  private uiAttached = false;
  private resumePending = false;
  private lastResumeAttempt = -1e9;

  private readonly onVisibilityChange = (): void => {
    if (typeof document === 'undefined') return;
    if (document.visibilityState === 'visible') {
      this.resumePending = true;
      this.tryResume();
    }
  };

  private readonly onPointerDown = (event: Event): void => {
    if (!this.ready || this.disposed || this.muted) return;
    try {
      const pointer = event as PointerEvent;
      if (typeof pointer.button === 'number' && pointer.button !== 0) return;
      const target = event.target;
      if (typeof Element === 'undefined' || !(target instanceof Element)) return;
      const el = target.closest('button, [role="button"], input[type="range"], select');
      if (!el) return;
      if (el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true') return;
      this.click();
    } catch {
      /* never let UI sound break input */
    }
  };

  /** Create/resume the context and build the graph. Safe to call repeatedly. */
  init(): void {
    if (this.disposed) return;
    try {
      if (this.ctx && this.ctx.state === 'closed') this.teardownGraph(false);
      if (!this.ctx) {
        const Ctor = getAudioContextCtor();
        if (!Ctor) return;
        let ctx: AudioContext;
        try {
          ctx = new Ctor({ latencyHint: 'interactive' });
        } catch {
          try {
            ctx = new Ctor();
          } catch {
            return;
          }
        }
        this.ctx = ctx;
        if (!this.buildGraph(ctx)) {
          this.teardownGraph(true);
          return;
        }
        this.attachVisibility();
        this.attachUiListener();
      }
      this.ready = true;
      this.resumePending = true;
      this.tryResume();
      this.applyMaster();
      this.applyPauseState(0.08);
      this.applyEngineGain();
      this.setParam(this.padGain?.gain ?? null, PAD_VOLUME, 1.2);
    } catch {
      this.ready = false;
    }
  }

  /** Master volume 0..1 and mute flag. Smoothed; safe before `init()`. */
  setSettings(volume: number, muted: boolean): void {
    this.volume = Number.isFinite(volume) ? clamp(volume, 0, 1) : 0.7;
    this.muted = muted === true;
    this.applyMaster();
  }

  /** Fade gameplay layers out on pause; restore smoothly on resume. */
  setPaused(paused: boolean): void {
    this.paused = paused === true;
    if (this.paused) this.hornActive = false;
    this.applyPauseState(0.15);
    if (!this.paused) this.tryResume();
  }

  /** Hold/release the dual-tone horn. Safe before `init()`; ramped in update. */
  setHorn(active: boolean): void {
    this.hornActive = active === true && !this.paused;
  }

  private buildGraph(ctx: AudioContext): boolean {
    try {
      this.sources.length = 0;
      this.persistentNodes.length = 0;
      this.engineOscs.length = 0;
      this.engineVoiceGains.length = 0;

      const noise = createNoiseBuffer(ctx);
      if (!noise) return false;
      this.noiseBuffer = noise;

      // --- master: layers -> worldBus -> compressor -> meter -> master -> out
      let compressor: DynamicsCompressorNode | null = null;
      if (typeof ctx.createDynamicsCompressor === 'function') {
        try {
          compressor = this.track(ctx.createDynamicsCompressor());
          compressor.threshold.value = -14;
          compressor.knee.value = 18;
          compressor.ratio.value = 5;
          compressor.attack.value = 0.003;
          compressor.release.value = 0.18;
        } catch {
          compressor = null;
        }
      }
      const master = this.track(ctx.createGain());
      master.gain.value = 0;
      const worldBus = this.track(ctx.createGain());
      worldBus.gain.value = this.paused ? 0 : 1;

      // Analyser sits post-compressor / pre-master so debug meters see the
      // internal bus headroom (outputPeak = peak * master gain).
      let meter: AnalyserNode | null = null;
      let meterScratch: Float32Array | null = null;
      if (typeof ctx.createAnalyser === 'function') {
        try {
          meter = this.track(ctx.createAnalyser());
          meter.fftSize = METER_FFT_SIZE;
          meter.smoothingTimeConstant = 0;
          meterScratch = new Float32Array(METER_FFT_SIZE);
        } catch {
          meter = null;
          meterScratch = null;
        }
      }
      const dynamicsIn: AudioNode = compressor ?? meter ?? master;
      if (compressor) {
        worldBus.connect(compressor);
        if (meter) {
          compressor.connect(meter);
          meter.connect(master);
        } else {
          compressor.connect(master);
        }
      } else if (meter) {
        worldBus.connect(meter);
        meter.connect(master);
      } else {
        worldBus.connect(master);
      }
      master.connect(ctx.destination);
      this.compressor = compressor;
      this.master = master;
      this.worldBus = worldBus;
      this.meter = meter;
      this.meterScratch = meterScratch;

      // --- crash one-shot bus: crashBus -> crashLimiter -> master compressor
      const crashBus = this.track(ctx.createGain());
      crashBus.gain.value = CRASH_BUS_LEVEL;
      let crashLimiter: DynamicsCompressorNode | null = null;
      if (typeof ctx.createDynamicsCompressor === 'function') {
        try {
          crashLimiter = this.track(ctx.createDynamicsCompressor());
          crashLimiter.threshold.value = -3;
          crashLimiter.knee.value = 6;
          crashLimiter.ratio.value = 12;
          crashLimiter.attack.value = 0.001;
          crashLimiter.release.value = 0.12;
        } catch {
          crashLimiter = null;
        }
      }
      if (crashLimiter) {
        crashBus.connect(crashLimiter);
        crashLimiter.connect(dynamicsIn);
      } else {
        crashBus.connect(dynamicsIn);
      }
      this.crashBus = crashBus;
      this.crashLimiter = crashLimiter;

      // --- one shared noise source feeds every noise layer ------------------
      const noiseSource = this.track(ctx.createBufferSource());
      noiseSource.buffer = noise;
      noiseSource.loop = true;
      noiseSource.start();
      this.sources.push(noiseSource);

      // --- engine: 3 detuned harmonic voices + sub + combustion burble ----
      const engineGain = this.track(ctx.createGain());
      engineGain.gain.value = 0;
      engineGain.connect(worldBus);
      const engineFilter = this.track(ctx.createBiquadFilter());
      engineFilter.type = 'lowpass';
      engineFilter.frequency.value = 320;
      engineFilter.Q.value = 1.1;
      engineFilter.connect(engineGain);
      const shaper = this.track(ctx.createWaveShaper());
      shaper.curve = createSoftClipCurve();
      shaper.oversample = '2x';
      shaper.connect(engineFilter);
      const mix = this.track(ctx.createGain());
      mix.gain.value = 0.55;
      mix.connect(shaper);
      const engineWave = createEngineWave(ctx);
      for (let i = 0; i < ENGINE_RATIOS.length; i++) {
        const osc = this.track(ctx.createOscillator());
        if (i === 0 && engineWave) {
          try {
            osc.setPeriodicWave(engineWave);
          } catch {
            osc.type = 'sawtooth';
          }
        } else {
          osc.type = i === 2 ? 'square' : 'sawtooth';
        }
        osc.frequency.value = 50;
        osc.detune.value = ENGINE_DETUNE[i];
        const voiceGain = this.track(ctx.createGain());
        voiceGain.gain.value = ENGINE_MIX[i];
        osc.connect(voiceGain);
        voiceGain.connect(mix);
        osc.start();
        this.sources.push(osc);
        this.engineOscs.push(osc);
        this.engineVoiceGains.push(voiceGain);
      }
      const subOsc = this.track(ctx.createOscillator());
      subOsc.type = 'sine';
      subOsc.frequency.value = 25;
      const subGain = this.track(ctx.createGain());
      subGain.gain.value = 0.2;
      subOsc.connect(subGain);
      subGain.connect(mix);
      subOsc.start();
      this.sources.push(subOsc);

      const burbleOsc = this.track(ctx.createOscillator());
      burbleOsc.type = 'sine';
      burbleOsc.frequency.value = 12;
      const burbleGain = this.track(ctx.createGain());
      burbleGain.gain.value = 0.015;
      burbleOsc.connect(burbleGain);
      try {
        burbleGain.connect(engineGain.gain);
      } catch {
        /* mock context without AudioParam connections */
      }
      burbleOsc.start();
      this.sources.push(burbleOsc);

      // Exhaust rasp: bandpassed noise into the engine mix (pre-shaper growl).
      const exhaustFilter = this.track(ctx.createBiquadFilter());
      exhaustFilter.type = 'bandpass';
      exhaustFilter.frequency.value = 210;
      exhaustFilter.Q.value = 0.9;
      const exhaustGain = this.track(ctx.createGain());
      exhaustGain.gain.value = 0;
      noiseSource.connect(exhaustFilter);
      exhaustFilter.connect(exhaustGain);
      exhaustGain.connect(mix);

      // Intake roar: bandpassed noise straight to the world bus so the engine
      // lowpass does not swallow the induction hiss.
      const intakeFilter = this.track(ctx.createBiquadFilter());
      intakeFilter.type = 'bandpass';
      intakeFilter.frequency.value = 900;
      intakeFilter.Q.value = 0.7;
      const intakeGain = this.track(ctx.createGain());
      intakeGain.gain.value = 0;
      noiseSource.connect(intakeFilter);
      intakeFilter.connect(intakeGain);
      intakeGain.connect(worldBus);

      this.engineGain = engineGain;
      this.engineFilter = engineFilter;
      this.subOsc = subOsc;
      this.subGain = subGain;
      this.burbleOsc = burbleOsc;
      this.burbleGain = burbleGain;
      this.exhaustFilter = exhaustFilter;
      this.exhaustGain = exhaustGain;
      this.intakeFilter = intakeFilter;
      this.intakeGain = intakeGain;

      // --- wind: low body buffeting + airy high-speed hiss -----------------
      const windFilter = this.track(ctx.createBiquadFilter());
      windFilter.type = 'lowpass';
      windFilter.frequency.value = 260;
      windFilter.Q.value = 0.4;
      const windGain = this.track(ctx.createGain());
      windGain.gain.value = 0;
      noiseSource.connect(windFilter);
      windFilter.connect(windGain);
      windGain.connect(worldBus);
      this.windFilter = windFilter;
      this.windGain = windGain;

      const windHissFilter = this.track(ctx.createBiquadFilter());
      windHissFilter.type = 'bandpass';
      windHissFilter.frequency.value = 1100;
      windHissFilter.Q.value = 0.55;
      const windHissGain = this.track(ctx.createGain());
      windHissGain.gain.value = 0;
      noiseSource.connect(windHissFilter);
      windHissFilter.connect(windHissGain);
      windHissGain.connect(worldBus);
      this.windHissFilter = windHissFilter;
      this.windHissGain = windHissGain;

      const roarFilter = this.track(ctx.createBiquadFilter());
      roarFilter.type = 'bandpass';
      roarFilter.frequency.value = 420;
      roarFilter.Q.value = 0.7;
      const roarGain = this.track(ctx.createGain());
      roarGain.gain.value = 0;
      noiseSource.connect(roarFilter);
      roarFilter.connect(roarGain);
      roarGain.connect(worldBus);
      this.roarFilter = roarFilter;
      this.roarGain = roarGain;

      const skidFilter = this.track(ctx.createBiquadFilter());
      skidFilter.type = 'bandpass';
      skidFilter.frequency.value = 1000;
      skidFilter.Q.value = 6;
      const skidGain = this.track(ctx.createGain());
      skidGain.gain.value = 0;
      noiseSource.connect(skidFilter);
      skidFilter.connect(skidGain);
      skidGain.connect(worldBus);
      this.skidFilter = skidFilter;
      this.skidGain = skidGain;

      const rumbleFilter = this.track(ctx.createBiquadFilter());
      rumbleFilter.type = 'lowpass';
      rumbleFilter.frequency.value = 140;
      rumbleFilter.Q.value = 0.8;
      const rumbleGain = this.track(ctx.createGain());
      rumbleGain.gain.value = 0;
      noiseSource.connect(rumbleFilter);
      rumbleFilter.connect(rumbleGain);
      rumbleGain.connect(worldBus);
      this.rumbleFilter = rumbleFilter;
      this.rumbleGain = rumbleGain;

      // Surface grit: gravel/sand/grass spray + faint top-end tyre hiss.
      const gritFilter = this.track(ctx.createBiquadFilter());
      gritFilter.type = 'bandpass';
      gritFilter.frequency.value = 2600;
      gritFilter.Q.value = 0.65;
      const gritGain = this.track(ctx.createGain());
      gritGain.gain.value = 0;
      noiseSource.connect(gritFilter);
      gritFilter.connect(gritGain);
      gritGain.connect(worldBus);
      this.gritFilter = gritFilter;
      this.gritGain = gritGain;

      // Drivetrain whine: a narrow resonant saw that tracks road speed.
      const whineOsc = this.track(ctx.createOscillator());
      whineOsc.type = 'sawtooth';
      whineOsc.frequency.value = 120;
      const whineFilter = this.track(ctx.createBiquadFilter());
      whineFilter.type = 'bandpass';
      whineFilter.frequency.value = 120;
      whineFilter.Q.value = 2.6;
      const whineGain = this.track(ctx.createGain());
      whineGain.gain.value = 0;
      whineOsc.connect(whineFilter);
      whineFilter.connect(whineGain);
      whineGain.connect(worldBus);
      whineOsc.start();
      this.sources.push(whineOsc);
      this.whineOsc = whineOsc;
      this.whineFilter = whineFilter;
      this.whineGain = whineGain;

      // --- boost: bandpassed noise + swept saw ----------------------------
      const boostNoiseGain = this.track(ctx.createGain());
      boostNoiseGain.gain.value = 0.5;
      const boostFilter = this.track(ctx.createBiquadFilter());
      boostFilter.type = 'bandpass';
      boostFilter.frequency.value = 380;
      boostFilter.Q.value = 1.4;
      const boostOsc = this.track(ctx.createOscillator());
      boostOsc.type = 'sawtooth';
      boostOsc.frequency.value = 90;
      const boostOscGain = this.track(ctx.createGain());
      boostOscGain.gain.value = 0.35;
      const boostGain = this.track(ctx.createGain());
      boostGain.gain.value = 0;
      noiseSource.connect(boostNoiseGain);
      boostNoiseGain.connect(boostFilter);
      boostOsc.connect(boostOscGain);
      boostOscGain.connect(boostFilter);
      boostFilter.connect(boostGain);
      boostGain.connect(worldBus);
      boostOsc.start();
      this.sources.push(boostOsc);
      this.boostNoiseGain = boostNoiseGain;
      this.boostFilter = boostFilter;
      this.boostOsc = boostOsc;
      this.boostOscGain = boostOscGain;
      this.boostGain = boostGain;

      // Boost whoosh: broad low-mid air rush under the jet-like whistle.
      const whooshFilter = this.track(ctx.createBiquadFilter());
      whooshFilter.type = 'bandpass';
      whooshFilter.frequency.value = 280;
      whooshFilter.Q.value = 0.7;
      const whooshGain = this.track(ctx.createGain());
      whooshGain.gain.value = 0;
      noiseSource.connect(whooshFilter);
      whooshFilter.connect(whooshGain);
      whooshGain.connect(worldBus);
      this.whooshFilter = whooshFilter;
      this.whooshGain = whooshGain;

      // --- ambient pad: three detuned voices, slow filter LFO -------------
      const padFilter = this.track(ctx.createBiquadFilter());
      padFilter.type = 'lowpass';
      padFilter.frequency.value = 520;
      padFilter.Q.value = 0.7;
      const padGain = this.track(ctx.createGain());
      padGain.gain.value = 0;
      padFilter.connect(padGain);
      padGain.connect(worldBus);
      for (let i = 0; i < PAD_FREQS.length; i++) {
        const osc = this.track(ctx.createOscillator());
        osc.type = i === 2 ? 'triangle' : 'sawtooth';
        osc.frequency.value = PAD_FREQS[i];
        osc.detune.value = PAD_DETUNE[i];
        osc.connect(padFilter);
        osc.start();
        this.sources.push(osc);
      }
      const padLfo = this.track(ctx.createOscillator());
      padLfo.type = 'sine';
      padLfo.frequency.value = 0.045;
      const padLfoGain = this.track(ctx.createGain());
      padLfoGain.gain.value = 140;
      padLfo.connect(padLfoGain);
      try {
        padLfoGain.connect(padFilter.frequency);
      } catch {
        /* mock context without AudioParam connections */
      }
      padLfo.start();
      this.sources.push(padLfo);
      this.padFilter = padFilter;
      this.padGain = padGain;

      // --- horn: two detuned saw reeds through a brassy lowpass ----------
      const hornFilter = this.track(ctx.createBiquadFilter());
      hornFilter.type = 'lowpass';
      hornFilter.frequency.value = 1700;
      hornFilter.Q.value = 0.9;
      const hornGain = this.track(ctx.createGain());
      hornGain.gain.value = 0;
      hornFilter.connect(hornGain);
      hornGain.connect(worldBus);
      const hornFreqs = [392, 494];
      const hornDetune = [-4, 5];
      for (let i = 0; i < hornFreqs.length; i++) {
        const osc = this.track(ctx.createOscillator());
        osc.type = 'sawtooth';
        osc.frequency.value = hornFreqs[i];
        osc.detune.value = hornDetune[i];
        const voice = this.track(ctx.createGain());
        voice.gain.value = i === 0 ? 0.55 : 0.45;
        osc.connect(voice);
        voice.connect(hornFilter);
        osc.start();
        this.sources.push(osc);
      }
      this.hornFilter = hornFilter;
      this.hornGain = hornGain;

      return true;
    } catch {
      return false;
    }
  }

  /** Drive all continuous layers from telemetry. No node creation or allocation here. */
  update(telemetry: CarTelemetry, dt: number): void {
    if (!this.ready || this.disposed) return;
    const ctx = this.ctx;
    if (!ctx) return;
    if (ctx.state === 'closed') {
      this.teardownGraph(false);
      return;
    }
    if (ctx.state === 'suspended') this.tryResume();
    const tm = this.tm;
    tm.vehicleId = typeof telemetry.vehicleId === 'string' ? telemetry.vehicleId : '';
    tm.speedKph = Number.isFinite(telemetry.speedKph) ? telemetry.speedKph : 0;
    tm.rpm = typeof telemetry.rpm === 'number' && Number.isFinite(telemetry.rpm) ? telemetry.rpm : NaN;
    tm.gear = typeof telemetry.gear === 'number' && Number.isFinite(telemetry.gear) ? telemetry.gear : NaN;
    tm.boost = typeof telemetry.boost === 'number' && Number.isFinite(telemetry.boost) ? telemetry.boost : 0;
    tm.boosting = telemetry.boosting === true;
    tm.drifting = telemetry.drifting === true;
    tm.slip = typeof telemetry.slip === 'number' && Number.isFinite(telemetry.slip) ? telemetry.slip : 0;
    tm.surface = typeof telemetry.surface === 'string' ? telemetry.surface : 'asphalt';
    tm.airborne = telemetry.airborne === true;
    tm.wrecked = telemetry.wrecked === true;
    tm.damageStage = typeof telemetry.damageStage === 'string' ? telemetry.damageStage : 'healthy';
    tm.throttleInput =
      typeof telemetry.throttleInput === 'number' && Number.isFinite(telemetry.throttleInput)
        ? telemetry.throttleInput
        : NaN;
    tm.hp = typeof telemetry.hp === 'number' && Number.isFinite(telemetry.hp) ? telemetry.hp : NaN;
    this.stepAudio(dt);
  }

  /**
   * QA/debug only: patch the telemetry view and run one audio step through the
   * same path as `update()` (no game loop required).
   */
  debugStep(patch: AudioDebugPatch, dt: number = 1 / 60): void {
    if (!this.ready || this.disposed || !this.ctx) return;
    const tm = this.tm;
    if (patch.vehicleId !== undefined) tm.vehicleId = typeof patch.vehicleId === 'string' ? patch.vehicleId : '';
    if (patch.speedKph !== undefined) tm.speedKph = Number.isFinite(patch.speedKph) ? patch.speedKph : 0;
    if (patch.rpm !== undefined) tm.rpm = Number.isFinite(patch.rpm) ? patch.rpm : NaN;
    if (patch.gear !== undefined) tm.gear = Number.isFinite(patch.gear) ? patch.gear : NaN;
    if (patch.boost !== undefined) tm.boost = Number.isFinite(patch.boost) ? patch.boost : 0;
    if (patch.boosting !== undefined) tm.boosting = patch.boosting === true;
    if (patch.drifting !== undefined) tm.drifting = patch.drifting === true;
    if (patch.slip !== undefined) tm.slip = Number.isFinite(patch.slip) ? patch.slip : 0;
    if (patch.surface !== undefined) tm.surface = typeof patch.surface === 'string' ? patch.surface : 'asphalt';
    if (patch.airborne !== undefined) tm.airborne = patch.airborne === true;
    if (patch.wrecked !== undefined) tm.wrecked = patch.wrecked === true;
    if (patch.damageStage !== undefined) {
      tm.damageStage = typeof patch.damageStage === 'string' ? patch.damageStage : 'healthy';
    }
    if (patch.throttleInput !== undefined) {
      tm.throttleInput =
        typeof patch.throttleInput === 'number' && Number.isFinite(patch.throttleInput)
          ? patch.throttleInput
          : NaN;
    }
    if (patch.hp !== undefined) {
      tm.hp = typeof patch.hp === 'number' && Number.isFinite(patch.hp) ? patch.hp : NaN;
    }
    this.stepAudio(Number.isFinite(dt) ? dt : 1 / 60);
    const pending = patch.crash;
    if (pending) {
      if (Array.isArray(pending)) {
        for (let i = 0; i < pending.length; i++) {
          const c = pending[i];
          if (c) this.crash(c.intensity, c.kind, c.hpDelta);
        }
      } else {
        this.crash(pending.intensity, pending.kind, pending.hpDelta);
      }
    }
    if (patch.landing !== undefined) this.landing(patch.landing);
  }

  private stepAudio(dt: number): void {
    const tm = this.tm;
    const ro = this.ro;
    const step = Number.isFinite(dt) ? clamp(dt, 0, 0.1) : 0;
    this.counters.updates++;

    const vehicleId = clampVehicleId(tm.vehicleId, 'gt');
    if (vehicleId !== this.audioVehicleId) {
      this.audioVehicleId = vehicleId;
      const spec = specOf(vehicleId);
      this.maxSpeedKph = Math.max(1, spec.audioMaxSpeedKph);
      this.pitchBase = spec.engineProfile.basePitch;
      this.pitchRedline = spec.engineProfile.redlinePitch;
      this.timbre = clamp(spec.engineProfile.timbre, 0, 1);
    }
    const timbre = this.timbre;
    const speed = Number.isFinite(tm.speedKph) ? Math.abs(tm.speedKph) : 0;
    const speedNorm = clamp(speed / this.maxSpeedKph, 0, 1);
    const surface = tm.surface;
    const grounded = !tm.airborne;
    this.elapsed += step;
    const elapsed = this.elapsed;

    // Damage stage: drives rough running, boost loss, misfires and warnings.
    const stageRaw = tm.damageStage;
    const stage =
      stageRaw === 'light' ||
      stageRaw === 'moderate' ||
      stageRaw === 'heavy' ||
      stageRaw === 'critical' ||
      stageRaw === 'wrecked'
        ? stageRaw
        : 'healthy';
    const wrecked = tm.wrecked === true || stage === 'wrecked';
    if (stage !== this.damageStageKey) {
      if (stage === 'critical' && this.damageStageKey !== 'wrecked') this.warnCooldown = 0.2;
      this.damageStageKey = stage;
    }
    if (Number.isFinite(tm.hp)) this.lastKnownHp = Math.max(0, tm.hp);
    const dmgLevel =
      stage === 'light'
        ? 0.25
        : stage === 'moderate'
          ? 0.5
          : stage === 'heavy'
            ? 0.78
            : stage === 'critical' || stage === 'wrecked'
              ? 1
              : 0;
    const roughAmt = wrecked
      ? 0
      : stage === 'critical'
        ? 0.17
        : stage === 'heavy'
          ? 0.08
          : stage === 'moderate'
            ? 0.035
            : 0;
    const rough =
      roughAmt > 0
        ? Math.sin(elapsed * 23.3) * 0.55 + Math.sin(elapsed * 37.7 + 1.1) * 0.45
        : 0;

    // Telemetry rpm is normalized 0..1; speed fallback keeps stubs audible.
    const gear = Number.isFinite(tm.gear) ? Math.round(tm.gear) : 0;
    let rawRpm = Number.isFinite(tm.rpm) ? clamp(tm.rpm, 0, 1) : 0;
    if (rawRpm <= 0.001) {
      rawRpm = speed > 3 ? clamp(speed / (this.maxSpeedKph * 0.8), 0.05, 0.8) : 0;
    }

    // Gear changes: forward upshift = cut + dip, downshift = rev-match blip.
    if (this.lastGear === null) {
      this.lastGear = gear;
    } else if (gear !== this.lastGear) {
      const prevGear = this.lastGear;
      this.lastGear = gear;
      if (prevGear >= 1 && gear >= 1) {
        if (gear > prevGear) {
          this.shiftTimer = SHIFT_UP_TIME;
          this.shiftDuration = SHIFT_UP_TIME;
          this.shiftDir = 1;
          this.counters.shifts++;
          ro.shiftCount = this.counters.shifts;
          // Fuel-cut brap on a high-rpm upshift (event one-shot, not per frame).
          if (rawRpm > 0.62 && !wrecked && !this.paused && speed > 8) {
            this.exhaustPop(0.42 + timbre * 0.28);
            this.counters.pops++;
          }
        } else {
          this.shiftTimer = SHIFT_DOWN_TIME;
          this.shiftDuration = SHIFT_DOWN_TIME;
          this.shiftDir = -1;
          this.revBlip = 1;
          this.counters.shifts++;
          ro.shiftCount = this.counters.shifts;
        }
      } else if (prevGear >= 1 && gear <= 0) {
        // Clutch-in while rolling to a stop: brief unload dip, not a gear shift.
        this.shiftTimer = CRUISE_DIP_TIME;
        this.shiftDuration = CRUISE_DIP_TIME;
        this.shiftDir = 0;
      }
    }
    if (this.shiftTimer > 0) this.shiftTimer = Math.max(0, this.shiftTimer - step);
    if (this.revBlip > 0) this.revBlip = Math.max(0, this.revBlip - step / REV_BLIP_TIME);
    const shiftMix =
      this.shiftTimer > 0 ? clamp(this.shiftTimer / Math.max(0.01, this.shiftDuration), 0, 1) : 0;
    const shiftDir = this.shiftDir;
    const revBlip = this.revBlip;

    // Load: real throttle input when telemetry provides it, acceleration proxy otherwise.
    let targetLoad = 0;
    if (Number.isFinite(tm.throttleInput)) {
      targetLoad = clamp(tm.throttleInput, 0, 1);
      if (tm.boosting) targetLoad = 1;
      ro.loadSource = 'throttle';
    } else {
      const accel = clamp((speed - this.prevSpeedKph) / Math.max(step, 0.001) / 30, -1, 1);
      targetLoad = tm.boosting ? 1 : clamp(accel, 0, 1);
      ro.loadSource = tm.boosting ? 'boost' : 'accel';
    }
    this.prevSpeedKph = speed;
    const loadRising = targetLoad > this.smoothedLoad;
    this.smoothedLoad +=
      (targetLoad - this.smoothedLoad) * Math.min(1, step * (loadRising ? 14 : 6));
    if (this.smoothedLoad < 0.0005 && targetLoad <= 0) this.smoothedLoad = 0;
    const load = this.smoothedLoad;

    // Effective rpm: neutral free-rev, launch clutch slip, then telemetry rpm.
    if (gear === 0) {
      const neutralTarget = ENGINE_IDLE_RPM + clamp(load, 0, 1) * 0.8;
      this.neutralRev +=
        (neutralTarget - this.neutralRev) *
        Math.min(1, step * (neutralTarget > this.neutralRev ? 11 : 5.5));
    } else {
      this.neutralRev += (ENGINE_IDLE_RPM - this.neutralRev) * Math.min(1, step * 7);
    }
    const launchWindow =
      gear !== 0 ? clamp(1 - speed / Math.max(8, this.maxSpeedKph * 0.22), 0, 1) : 0;
    const launchTarget =
      gear !== 0
        ? ENGINE_IDLE_RPM + clamp(load, 0, 1) * (gear === -1 ? 0.42 : 0.6) * launchWindow
        : ENGINE_IDLE_RPM;
    this.launchRev +=
      (launchTarget - this.launchRev) *
      Math.min(1, step * (launchTarget > this.launchRev ? 8 : 4.5));
    const drivenRpm = Math.max(rawRpm, this.launchRev);
    const rpmEff = clamp(
      wrecked ? ENGINE_IDLE_RPM : Math.max(drivenRpm, this.neutralRev, 0.04),
      0.04,
      1,
    );

    // Pitch: vehicle profile x rpm, reverse/gear trim, shift cut, rev-match.
    const pitchScale = this.pitchBase + (this.pitchRedline - this.pitchBase) * rpmEff;
    const gearTrim = gear < 0 ? 0.86 : gear > 0 ? 1 - (gear - 1) * 0.006 : 1;
    const shiftCut = shiftDir >= 0 ? shiftMix : shiftMix * 0.3;
    const idleWobble =
      (1 - rpmEff) * (Math.sin(elapsed * 5.3) * 0.6 + Math.sin(elapsed * 8.1 + 0.7) * 0.4);
    const baseHz =
      (ENGINE_IDLE_HZ + rpmEff * ENGINE_SPAN_HZ) *
        pitchScale *
        gearTrim *
        (1 + revBlip * 0.055) *
        (1 - shiftCut * 0.11) *
        (1 + rough * roughAmt * (0.35 + rpmEff)) +
      idleWobble +
      revBlip * 7;
    const base = Math.max(20, baseHz);
    const shiftGain = shiftDir < 0 ? 0.22 : 0.4;
    this.engineLevel = wrecked
      ? 0
      : (0.078 + rpmEff * 0.165 + load * 0.082 + (tm.boosting ? 0.02 : 0) + timbre * 0.012) *
        (1 - shiftMix * shiftGain) *
        (1 + revBlip * 0.12) *
        (1 - dmgLevel * 0.18) *
        (1 - Math.max(0, rough) * roughAmt * 0.55);
    this.applyEngineGain();

    for (let i = 0; i < this.engineOscs.length; i++) {
      this.setParam(this.engineOscs[i].frequency, base * ENGINE_RATIOS[i], 0.028);
    }
    // Voice mix + sub + burble shift with vehicle timbre (refined vs muscle).
    if (this.engineVoiceGains.length === 3) {
      this.setParam(this.engineVoiceGains[0].gain, 0.46 - timbre * 0.08, 0.12);
      this.setParam(this.engineVoiceGains[1].gain, 0.3 + timbre * 0.02, 0.12);
      this.setParam(this.engineVoiceGains[2].gain, 0.14 + timbre * 0.16, 0.12);
    }
    const overrun =
      !wrecked && !tm.boosting
        ? clamp(rpmEff - 0.35, 0, 1) * clamp(1 - load * 3, 0, 1)
        : 0;
    const subGainHz = 0.14 + rpmEff * 0.1 + timbre * 0.08 + (1 - rpmEff) * timbre * 0.045;
    const burbleFreq = Math.max(4, base * 0.25);
    const burbleGainAmt =
      0.009 + load * 0.013 + timbre * 0.018 + (1 - rpmEff) * timbre * 0.016 + overrun * 0.022;
    const filterHz = clamp(
      260 + Math.pow(rpmEff, 1.15) * 2500 + load * 900 + speedNorm * 180 + revBlip * 320,
      220,
      7200,
    );
    const filterQ = 0.9 + load * 0.7 + timbre * 0.35;
    const intakeGainHz = load * (0.028 + rpmEff * 0.03) + rpmEff * 0.008;
    const intakeHz = 700 + rpmEff * 1900 + load * 500;
    const exhaustGainHz = (0.012 + load * 0.05 * (0.5 + rpmEff * 0.5)) * (0.55 + timbre * 0.5);
    const exhaustHz = 170 + rpmEff * 190 + load * 60;
    this.setParam(this.subOsc?.frequency ?? null, base * 0.5, 0.04);
    this.setParam(this.subGain?.gain ?? null, subGainHz, 0.08);
    this.setParam(this.burbleOsc?.frequency ?? null, burbleFreq, 0.08);
    this.setParam(this.burbleGain?.gain ?? null, burbleGainAmt, 0.1);
    this.setParam(this.engineFilter?.frequency ?? null, filterHz, 0.05);
    this.setParam(this.engineFilter?.Q ?? null, filterQ, 0.1);
    this.setParam(this.intakeFilter?.frequency ?? null, intakeHz, 0.07);
    this.setParam(this.intakeGain?.gain ?? null, wrecked ? 0 : intakeGainHz, 0.07);
    this.setParam(this.exhaustFilter?.frequency ?? null, exhaustHz, 0.08);
    this.setParam(this.exhaustGain?.gain ?? null, wrecked ? 0 : exhaustGainHz, 0.08);

    // --- motion / speed layers -------------------------------------------
    let boostHealth = 1;
    if (wrecked) boostHealth = 0;
    else if (stage === 'critical') boostHealth = 0.3;
    else if (stage === 'heavy') boostHealth = 0.55;
    else if (stage === 'moderate') boostHealth = 0.85;
    if (tm.boosting && !wrecked) this.boostPhase = Math.min(1, this.boostPhase + step / 0.5);
    else this.boostPhase = Math.max(0, this.boostPhase - step / 0.3);
    const boost = this.boostPhase * boostHealth;
    if (this.prevBoosting && !tm.boosting && !wrecked && !this.paused && boost > 0.22) {
      this.blowOff(boost);
      this.counters.blowOffs++;
    }
    this.prevBoosting = tm.boosting && !wrecked;

    /* RC-04: quiet wind swell while airborne, reusing the existing wind nodes. */
    const airSwellTarget = tm.airborne && !wrecked ? 1 : 0;
    this.airSwell += (airSwellTarget - this.airSwell) * Math.min(1, step * 6);
    const airSwell = this.airSwell;
    const wind = Math.pow(speedNorm, 1.55) * 0.185 * (1 + airSwell * 0.18) + airSwell * 0.012;
    const windHz = 220 + Math.pow(speedNorm, 1.1) * 2800 + airSwell * 240;
    const windHiss =
      Math.pow(speedNorm, 2.1) * (0.055 + boost * 0.028) + airSwell * (0.016 + speedNorm * 0.02);
    const windHissHz = 950 + speedNorm * 3300 + airSwell * 380;
    this.setParam(this.windGain?.gain ?? null, wind, 0.12);
    this.setParam(this.windFilter?.frequency ?? null, windHz, 0.1);
    this.setParam(this.windHissGain?.gain ?? null, windHiss, 0.12);
    this.setParam(this.windHissFilter?.frequency ?? null, windHissHz, 0.1);

    let tyre = 0;
    let tyreHz = 360;
    let tyreQ = 0.65;
    let grit = 0;
    let gritHz = 2600;
    let rumbleSurface = 0;
    let rumbleCutoff = 140;
    if (grounded) {
      if (surface === 'dirt') {
        tyre = Math.pow(speedNorm, 1.12) * 0.088;
        tyreHz = 430 + speedNorm * 900;
        tyreQ = 0.8;
        grit = Math.pow(speedNorm, 1.05) * 0.07;
        gritHz = 1500 + speedNorm * 1700;
        rumbleSurface = 1;
        rumbleCutoff = 145;
      } else if (surface === 'sand') {
        tyre = Math.pow(speedNorm, 1.08) * 0.068;
        tyreHz = 250 + speedNorm * 480;
        grit = Math.pow(speedNorm, 1.1) * 0.045;
        gritHz = 2000 + speedNorm * 1500;
        rumbleSurface = 1.25;
        rumbleCutoff = 185;
      } else if (surface === 'grass') {
        tyre = Math.pow(speedNorm, 1.18) * 0.055;
        tyreHz = 220 + speedNorm * 400;
        grit = Math.pow(speedNorm, 1.2) * 0.028;
        gritHz = 1300 + speedNorm * 1000;
        rumbleSurface = 0.55;
        rumbleCutoff = 105;
      } else {
        tyre = Math.pow(speedNorm, 1.25) * 0.082;
        tyreHz = 300 + speedNorm * 760;
        grit = Math.pow(speedNorm, 2.0) * 0.02;
        gritHz = 2400 + speedNorm * 1600;
      }
    }
    const rumble =
      grounded && speed > 3 && rumbleSurface > 0
        ? Math.pow(speedNorm, 0.85) * 0.135 * rumbleSurface
        : 0;
    this.setParam(this.roarGain?.gain ?? null, tyre, 0.1);
    this.setParam(this.roarFilter?.frequency ?? null, tyreHz, 0.1);
    this.setParam(this.roarFilter?.Q ?? null, tyreQ, 0.12);
    this.setParam(this.gritGain?.gain ?? null, grit, 0.09);
    this.setParam(this.gritFilter?.frequency ?? null, gritHz, 0.09);
    this.setParam(this.rumbleGain?.gain ?? null, rumble, 0.09);
    this.setParam(this.rumbleFilter?.frequency ?? null, rumbleCutoff, 0.1);

    const whineHz =
      (tm.boosting ? 135 : 112) +
      speedNorm * 1350 * (gear === -1 ? 0.8 : 1) * (0.9 + timbre * 0.2);
    const whine = wrecked
      ? 0
      : Math.pow(speedNorm, 1.6) * (0.018 + timbre * 0.012) + boost * 0.012;
    this.setParam(this.whineOsc?.frequency ?? null, whineHz, 0.08);
    this.setParam(this.whineFilter?.frequency ?? null, whineHz, 0.08);
    this.setParam(this.whineGain?.gain ?? null, whine, 0.1);

    const boostHz = 340 + boost * 1750;
    const whooshHz = 240 + boost * 900 + speedNorm * 300;
    const whoosh = boost * (0.085 + speedNorm * 0.05);
    this.setParam(this.boostGain?.gain ?? null, boost * 0.14, 0.06);
    this.setParam(this.boostFilter?.frequency ?? null, boostHz, 0.07);
    this.setParam(this.boostFilter?.Q ?? null, 1.2 + boost * 2.2, 0.1);
    this.setParam(this.boostOsc?.frequency ?? null, 85 + boost * 760, 0.07);
    this.setParam(this.boostNoiseGain?.gain ?? null, 0.4 + boost * 0.45, 0.08);
    this.setParam(this.whooshFilter?.frequency ?? null, whooshHz, 0.08);
    this.setParam(this.whooshGain?.gain ?? null, whoosh, 0.07);

    const slip = Number.isFinite(tm.slip) ? clamp(tm.slip, 0, 1) : 0;
    const surfaceSkid = surface === 'asphalt' ? 1 : surface === 'grass' ? 0.42 : 0.65;
    const skid =
      grounded && slip > 0.16 && speed > 6
        ? Math.pow((slip - 0.16) / 0.84, 1.1) * Math.min(1, speed / 50) * 0.17 * surfaceSkid
        : 0;
    const skidHz = 820 + slip * 1500 + (surface === 'asphalt' ? 0 : -160);
    this.setParam(this.skidGain?.gain ?? null, skid, 0.05);
    this.setParam(this.skidFilter?.frequency ?? null, skidHz, 0.07);

    const pad = PAD_VOLUME * (1 - speedNorm * 0.2);
    const padHz = 500 + speedNorm * 140;
    this.setParam(this.padGain?.gain ?? null, pad, 0.5);
    this.setParam(this.padFilter?.frequency ?? null, padHz, 0.5);

    // Horn: fast attack so a tap speaks immediately, short noisy release.
    const hornTarget = this.hornActive ? 1 : 0;
    this.hornLevel +=
      (hornTarget - this.hornLevel) * Math.min(1, step * (hornTarget > this.hornLevel ? 34 : 16));
    const hornGainHz = this.hornLevel * 0.075;
    const hornHz = 1550 + this.hornLevel * 750;
    this.setParam(this.hornGain?.gain ?? null, hornGainHz, 0.02);
    this.setParam(this.hornFilter?.frequency ?? null, hornHz, 0.03);

    // --- readout for getDebugState() (plain field writes, no allocation) --
    ro.rpmRaw = rawRpm;
    ro.rpmEff = rpmEff;
    ro.load = load;
    ro.throttle = targetLoad;
    ro.pitchedRpm = rpmEff;
    ro.pitchScale = pitchScale;
    ro.pitchHz = base;
    ro.filterHz = filterHz;
    ro.level = this.engineLevel;
    ro.subGain = subGainHz;
    ro.burbleGain = burbleGainAmt;
    ro.burbleHz = burbleFreq;
    ro.intakeGain = wrecked ? 0 : intakeGainHz;
    ro.exhaustGain = wrecked ? 0 : exhaustGainHz;
    ro.shiftMix = shiftMix;
    ro.shiftDir = shiftDir;
    ro.shiftCount = this.counters.shifts;
    ro.neutralRev = this.neutralRev;
    ro.revBlip = revBlip;
    ro.overrun = overrun;
    ro.rough = rough;
    ro.damageStage = stage;
    ro.damageLevel = dmgLevel;
    ro.speedNorm = speedNorm;
    ro.wind = wind;
    ro.windHz = windHz;
    ro.windHiss = windHiss;
    ro.windHissHz = windHissHz;
    ro.airSwell = airSwell;
    ro.tyre = tyre;
    ro.tyreHz = tyreHz;
    ro.grit = grit;
    ro.gritHz = gritHz;
    ro.rumble = rumble;
    ro.rumbleHz = grounded && speed > 3 && rumbleSurface > 0 ? rumbleCutoff : 0;
    ro.whine = whine;
    ro.whineHz = whineHz;
    ro.boostLevel = boost;
    ro.boostHz = boostHz;
    ro.boostPhase = this.boostPhase;
    ro.whoosh = whoosh;
    ro.whooshHz = whooshHz;
    ro.skid = skid;
    ro.skidHz = skidHz;
    ro.pad = pad;
    ro.horn = hornGainHz;

    // Off-throttle exhaust pops at high rpm; rare, self-cleaning one-shots.
    this.popCooldown = Math.max(0, this.popCooldown - step);
    if (
      !this.paused &&
      !wrecked &&
      this.popCooldown <= 0 &&
      rpmEff > 0.55 &&
      load < 0.14 &&
      speed > 30 &&
      grounded
    ) {
      if (Math.random() < step * (2.2 + timbre * 2.2)) {
        this.exhaustPop(0.3 + rpmEff * 0.45 + timbre * 0.12);
        this.counters.pops++;
        this.popCooldown = 0.09 + Math.random() * (0.26 - timbre * 0.1);
      }
    }

    // Damage layer: misfires on heavy/critical engines, a critical klaxon and
    // fire crackle from burning wrecks. Timers are independent of timeScale.
    this.misfireCooldown = Math.max(0, this.misfireCooldown - step);
    this.warnCooldown = Math.max(0, this.warnCooldown - step);
    this.fireCooldown = Math.max(0, this.fireCooldown - step);
    if (!this.paused) {
      const misfireRate = wrecked
        ? 0
        : stage === 'critical'
          ? 3.2
          : stage === 'heavy'
            ? 1.4
            : stage === 'moderate'
              ? 0.35
              : 0;
      if (misfireRate > 0 && this.misfireCooldown <= 0 && Math.random() < step * misfireRate) {
        this.exhaustPop(stage === 'critical' ? 0.6 : 0.42);
        this.counters.misfires++;
        this.misfireCooldown = 0.16 + Math.random() * 0.32;
      }
      if (stage === 'critical' && this.warnCooldown <= 0) {
        this.criticalChime();
        this.counters.chimes++;
        this.warnCooldown = 2.1;
      }
      if ((stage === 'critical' || wrecked) && this.fireCooldown <= 0) {
        const fireRate = wrecked ? 7.5 : 4.5;
        if (Math.random() < step * fireRate) {
          this.fireCrackle(wrecked ? 0.8 : 0.5);
          this.counters.fireCrackles++;
          this.fireCooldown = 0.04 + Math.random() * 0.15;
        }
      }
    }
  }

  /**
   * Impact one-shot. `intensity` 0..1 scales loudness/brightness; `kind`
   * matches ImpactKind ('traffic', 'building', 'rock', 'tree', 'pole',
   * 'boundary') or ColliderTag ('guardrail', 'rail', 'median', 'wall',
   * 'bench', 'bale', 'animal', ...) and selects the material stack. Optional
   * `hpDelta` scales the crunch with actual HP loss so light taps sound
   * lighter than wrecking blows. Routes through the crash limiter and a short
   * energy budget so rapid multi-crashes cannot clip. Never throws,
   * self-cleaning.
   */
  crash(intensity: number, kind?: string, hpDelta?: number): void {
    const dest = this.crashTarget();
    if (!dest) return;
    const level = clamp(Number.isFinite(intensity) ? intensity : 0.5, 0, 1);
    if (level < 0.03) return;
    const ctx = this.ctx;
    if (!ctx) return;
    const now = this.now() + 0.004;
    const k = typeof kind === 'string' ? kind.toLowerCase() : '';
    const code = crashKindCode(k);
    const hpLoss =
      typeof hpDelta === 'number' && Number.isFinite(hpDelta) ? Math.max(0, hpDelta) : 0;
    const weight = crashWeight(level, hpLoss);
    const fatal =
      hpLoss > 0 &&
      ((Number.isFinite(this.lastKnownHp) && this.lastKnownHp > 0 && hpLoss >= this.lastKnownHp - 0.01) ||
        hpLoss >= 45);
    const heavy = weight >= 0.52 || hpLoss >= 16 || fatal;

    // Short polyphony budget: rapid heavy hits duck to CRASH_POLY_FLOOR.
    if (this.crashStamp > 0) {
      const gap = Math.max(0, now - this.crashStamp);
      this.crashBudget *= Math.exp(-gap / CRASH_BUDGET_TAU);
    }
    const prior = this.crashBudget;
    const projected = prior + weight;
    let polyphonyScale = 1;
    if (projected > CRASH_BUDGET_FREE) {
      const over = (projected - CRASH_BUDGET_FREE) / (CRASH_BUDGET_MAX - CRASH_BUDGET_FREE);
      polyphonyScale = clamp(1 - over * (1 - CRASH_POLY_FLOOR), CRASH_POLY_FLOOR, 1);
      this.counters.crashClamps++;
    }
    this.crashBudget = Math.min(CRASH_BUDGET_MAX, projected);
    this.crashStamp = now;

    const pitchRange = CRASH_PITCH[code];
    const pitch = rand(pitchRange[0], pitchRange[1]);
    const crunchScale = hpLoss > 0 ? clamp(0.72 + hpLoss / 26, 0.72, 1.48) : 1;
    const drive = clamp(level * rand(0.94, 1.06) * crunchScale, 0, 1.45) * polyphonyScale;
    const bodyScale = CRASH_BODY_SCALE[code];
    const bright = code === CRASH_SOFT ? 0.45 : 1;
    const layers: AudioCrashLayerInfo[] = [];
    const layered = (name: string, peak: number, freq: number): void => {
      layers.push({ name, peak, freq });
    };
    const clipPeak = (v: number): number => clamp(v, 0.0005, 0.98);

    // 0. Leading-edge transient: sharp sheet-metal / stone / bark crack.
    {
      const decay = 0.03 + level * 0.038 + (heavy ? 0.018 : 0);
      const peak = clipPeak((0.3 + level * 0.2) * drive * bright * (code === CRASH_TREE ? 0.72 : 1) * (heavy ? 1.1 : 1));
      const freq = rand(2800, 4600);
      this.playNoise({
        start: now,
        attack: 0.0008,
        decay,
        peak,
        filterType: 'highpass',
        freq,
        endFreq: rand(900, 1400),
        q: 0.7,
        destination: dest,
        rate: rand(0.9, 1.3),
      });
      layered('transient', peak, freq);
    }
    if (heavy) {
      // Second micro-crack gives heavy impacts a harder leading edge.
      const peak = clipPeak(0.16 * drive);
      const freq = rand(1800, 2600);
      this.playNoise({
        start: now + 0.011,
        attack: 0.001,
        decay: 0.055 + level * 0.03,
        peak,
        filterType: 'bandpass',
        freq,
        endFreq: rand(600, 900),
        q: 1.1,
        destination: dest,
        rate: rand(0.85, 1.2),
      });
      layered('crack', peak, freq);
    }

    // 1. Sub-bass punch: the mass of the car stopping against something solid.
    {
      const decay = 0.38 + level * 0.55 + (heavy ? 0.16 : 0);
      const peak = clipPeak(0.38 * drive * bodyScale * (fatal ? 1.12 : 1));
      const freq = (68 + level * 20) * pitch;
      this.playTone({
        type: 'sine',
        freq,
        endFreq: (21 + level * 6) * pitch,
        start: now,
        attack: 0.004,
        decay,
        peak,
        destination: dest,
      });
      layered('sub', peak, freq);
    }
    // 2. Low body thud + mid knock (the audible weight of the hit).
    {
      const decay = 0.26 + level * 0.3;
      const peak = clipPeak(0.42 * drive * bodyScale);
      const freq = (92 + level * 22) * pitch;
      this.playTone({
        type: 'sine',
        freq,
        endFreq: (30 + level * 8) * pitch,
        start: now,
        attack: 0.004,
        decay,
        peak,
        destination: dest,
      });
      layered('body', peak, freq);
    }
    {
      const peak = clipPeak(0.2 * drive * bodyScale);
      const freq = (150 + level * 34) * pitch;
      this.playTone({
        type: 'triangle',
        freq,
        endFreq: (52 + level * 10) * pitch,
        start: now + 0.002,
        attack: 0.003,
        decay: 0.15 + level * 0.2,
        peak,
        destination: dest,
      });
      layered('knock', peak, freq);
    }

    // 3. Material-specific crunch + structural layers.
    if (code === CRASH_TREE) {
      // Woody splintering knock + bark/leaf rustle.
      {
        const peak = clipPeak(0.2 * drive * bodyScale);
        const freq = rand(170, 230) * pitch;
        this.playTone({
          type: 'triangle',
          freq,
          endFreq: 64,
          start: now + 0.004,
          attack: 0.003,
          decay: 0.17 + level * 0.13,
          peak,
          destination: dest,
        });
        layered('tree-wood', peak, freq);
      }
      {
        const peak = clipPeak(0.31 * drive);
        const freq = rand(900, 1400);
        this.playNoise({
          start: now,
          attack: 0.001,
          decay: 0.09 + level * 0.085,
          peak,
          filterType: 'bandpass',
          freq,
          endFreq: 520,
          q: 3.4,
          destination: dest,
        });
        layered('tree-splinter', peak, freq);
      }
      {
        const peak = clipPeak(0.072 * drive);
        const freq = 2600;
        this.playNoise({
          start: now + 0.03,
          attack: 0.03,
          decay: 0.6 + level * 0.45,
          peak,
          filterType: 'highpass',
          freq,
          endFreq: 5400,
          q: 0.6,
          destination: dest,
          rate: rand(0.9, 1.15),
        });
        layered('tree-rustle', peak, freq);
      }
    } else if (code === CRASH_SOFT) {
      // Dull low-energy thump for bales / benches / light obstacles.
      const peak = clipPeak(0.22 * drive);
      const freq = rand(380, 520);
      this.playNoise({
        start: now,
        attack: 0.008,
        decay: 0.19 + level * 0.15,
        peak,
        filterType: 'lowpass',
        freq,
        endFreq: 150,
        q: 0.8,
        destination: dest,
        rate: rand(0.8, 1.05),
      });
      layered('soft-thump', peak, freq);
    } else {
      // Hard material: mid/high crunch shared by metal, traffic and stone.
      {
        const peak = clipPeak((0.23 + level * 0.14) * drive);
        const freq = code === CRASH_ROCK || code === CRASH_BUILDING ? rand(1500, 2400) : rand(1900, 2800);
        this.playNoise({
          start: now,
          attack: 0.002,
          decay: 0.17 + level * 0.2,
          peak,
          filterType: 'highpass',
          freq,
          endFreq: rand(900, 1300),
          q: 0.75,
          destination: dest,
          rate: rand(0.85, 1.2),
        });
        layered('crunch', peak, freq);
      }
    }

    // 4. Barrier family: guardrail / median / boundary -> ring + scrape + body.
    if (
      code === CRASH_GUARDRAIL ||
      code === CRASH_MEDIAN ||
      code === CRASH_BOUNDARY
    ) {
      const base =
        code === CRASH_MEDIAN
          ? rand(360, 460)
          : code === CRASH_BOUNDARY
            ? rand(300, 420)
            : rand(520, 760);
      const ringFreq = base * pitch;
      const partials = BARRIER_PARTIALS;
      const ringBase =
        code === CRASH_MEDIAN ? 0.5 : code === CRASH_BOUNDARY ? 0.55 : 0.44;
      const ringLevel =
        code === CRASH_MEDIAN ? 1.18 : code === CRASH_BOUNDARY ? 0.9 : 1;
      let firstPeak = 0;
      for (let i = 0; i < partials.length; i++) {
        const peak = clipPeak(Math.max(0.02, (0.092 - i * 0.014) * drive * ringLevel));
        if (i === 0) firstPeak = peak;
        this.playTone({
          type: 'sine',
          freq: ringFreq * partials[i],
          endFreq: ringFreq * partials[i] * 0.993,
          start: now + 0.002 + i * 0.0015,
          attack: 0.002,
          decay: Math.max(0.18, ringBase + level * 0.55 - i * 0.06),
          peak,
          destination: dest,
        });
      }
      layered('barrier-ring', firstPeak, ringFreq);

      {
        // Sustained metallic scrape as the body drags along the rail.
        const peak = clipPeak((0.085 + level * 0.05) * drive);
        const freq = rand(2600, 3600);
        this.playNoise({
          start: now + 0.014,
          attack: 0.012,
          decay: 0.3 + level * 0.34,
          peak,
          filterType: 'bandpass',
          freq,
          endFreq: rand(700, 1100),
          q: 1.6,
          destination: dest,
          rate: rand(0.75, 1.05),
        });
        layered('barrier-scrape', peak, freq);
      }
      {
        const peak = clipPeak(0.14 * drive * bodyScale);
        const freq = 380;
        this.playNoise({
          start: now + 0.01,
          attack: 0.006,
          decay: 0.38 + level * 0.28,
          peak,
          filterType: 'lowpass',
          freq,
          endFreq: 135,
          q: 0.8,
          destination: dest,
        });
        layered('barrier-body', peak, freq);
      }
    }

    // 5. Pole: tall inharmonic clang + panel crunch.
    if (code === CRASH_POLE) {
      {
        const peak = clipPeak(0.12 * drive);
        const freq = rand(1800, 2500);
        this.playNoise({
          start: now + 0.003,
          attack: 0.004,
          decay: 0.15 + level * 0.18,
          peak,
          filterType: 'bandpass',
          freq,
          endFreq: rand(600, 900),
          q: 2.2,
          destination: dest,
          rate: rand(0.85, 1.15),
        });
        layered('pole-crunch', peak, freq);
      }
      const ringFreq = rand(430, 560) * pitch;
      const partials = POLE_PARTIALS;
      let firstPeak = 0;
      for (let i = 0; i < partials.length; i++) {
        const peak = clipPeak(Math.max(0.02, (0.095 - i * 0.015) * drive));
        if (i === 0) firstPeak = peak;
        this.playTone({
          type: 'sine',
          freq: ringFreq * partials[i],
          endFreq: ringFreq * partials[i] * 0.993,
          start: now + 0.002 + i * 0.0015,
          attack: 0.002,
          decay: Math.max(0.18, 0.68 + level * 0.55 - i * 0.07),
          peak,
          destination: dest,
        });
      }
      layered('pole-ring', firstPeak, ringFreq);
    }

    // 6. Traffic: crumpled panels + plastic crack + low ring + glass.
    if (code === CRASH_TRAFFIC) {
      {
        const peak = clipPeak((0.18 + level * 0.12) * drive);
        const freq = rand(1100, 1700);
        this.playNoise({
          start: now + 0.003,
          attack: 0.003,
          decay: 0.14 + level * 0.16,
          peak,
          filterType: 'bandpass',
          freq,
          endFreq: rand(380, 560),
          q: 1.3,
          destination: dest,
          rate: rand(0.8, 1.1),
        });
        layered('traffic-plastic', peak, freq);
      }
      const ringFreq = rand(300, 430) * pitch;
      const partials = TRAFFIC_PARTIALS;
      let firstPeak = 0;
      for (let i = 0; i < partials.length; i++) {
        const peak = clipPeak(Math.max(0.016, (0.072 - i * 0.012) * drive * 1.05));
        if (i === 0) firstPeak = peak;
        this.playTone({
          type: 'sine',
          freq: ringFreq * partials[i],
          endFreq: ringFreq * partials[i] * 0.993,
          start: now + 0.002 + i * 0.0015,
          attack: 0.002,
          decay: Math.max(0.16, 0.32 + level * 0.5 - i * 0.06),
          peak,
          destination: dest,
        });
      }
      layered('traffic-ring', firstPeak, ringFreq);
      {
        const peak = clipPeak(0.086 * drive);
        const freq = rand(3100, 4200);
        this.playNoise({
          start: now + 0.024,
          attack: 0.012,
          decay: 0.17 + level * 0.19,
          peak,
          filterType: 'bandpass',
          freq,
          endFreq: rand(1300, 1900),
          q: 2.4,
          destination: dest,
          rate: rand(0.9, 1.2),
        });
        layered('traffic-shatter', peak, freq);
      }
      if (level > 0.2 || heavy) {
        const peak = clipPeak(0.075 * drive);
        const freq = 5200;
        this.playNoise({
          start: now + 0.036 + level * 0.02,
          attack: 0.006,
          decay: 0.26 + level * 0.2,
          peak,
          filterType: 'highpass',
          freq,
          endFreq: 7800,
          q: 0.65,
          destination: dest,
          rate: rand(0.95, 1.3),
        });
        layered('traffic-glass', peak, freq);
      }
    }

    // 7. Rock / building: deep boom + rumble + delayed settle thump.
    if (code === CRASH_ROCK || code === CRASH_BUILDING) {
      {
        const peak = clipPeak(0.3 * drive * bodyScale * (fatal ? 1.08 : 1));
        const freq = (54 + level * 10) * pitch;
        this.playTone({
          type: 'sine',
          freq,
          endFreq: 22,
          start: now,
          attack: 0.008,
          decay: 0.58 + level * 0.55,
          peak,
          destination: dest,
        });
        layered('structure-boom', peak, freq);
      }
      {
        const peak = clipPeak((0.18 + (fatal ? 0.03 : 0)) * drive);
        const freq = 430;
        this.playNoise({
          start: now + 0.01,
          attack: 0.006,
          decay: 0.5 + level * 0.38,
          peak,
          filterType: 'lowpass',
          freq,
          endFreq: 140,
          q: 0.8,
          destination: dest,
        });
        layered('structure-rumble', peak, freq);
      }
      {
        const peak = clipPeak(0.17 * drive);
        const freq = 76 * pitch;
        this.playTone({
          type: 'sine',
          freq,
          endFreq: 28,
          start: now + 0.055,
          attack: 0.01,
          decay: 0.36,
          peak,
          destination: dest,
        });
        layered('structure-settle', peak, freq);
      }
      if (code === CRASH_ROCK) {
        const peak = clipPeak(0.08 * drive);
        const freq = 900;
        this.playNoise({
          start: now + 0.012,
          attack: 0.01,
          decay: 0.3 + level * 0.25,
          peak,
          filterType: 'bandpass',
          freq,
          endFreq: 300,
          q: 1,
          destination: dest,
          rate: rand(0.8, 1.05),
        });
        layered('rock-grit', peak, freq);
      } else {
        const peak = clipPeak(0.05 * drive);
        const freq = 4200;
        this.playNoise({
          start: now + 0.02,
          attack: 0.012,
          decay: 0.34 + level * 0.24,
          peak,
          filterType: 'highpass',
          freq,
          endFreq: 6200,
          q: 0.65,
          destination: dest,
          rate: rand(0.9, 1.2),
        });
        layered('building-dust', peak, freq);
        if (level > 0.28) {
          const gPeak = clipPeak(0.06 * drive);
          this.playNoise({
            start: now + 0.04 + level * 0.02,
            attack: 0.006,
            decay: 0.24 + level * 0.18,
            peak: gPeak,
            filterType: 'highpass',
            freq: 5400,
            endFreq: 7600,
            q: 0.65,
            destination: dest,
            rate: rand(0.95, 1.3),
          });
          layered('building-glass', gPeak, 5400);
        }
      }
    }

    // 8. Bright sparkle on hard hits.
    if (code !== CRASH_TREE && code !== CRASH_SOFT && level > 0.3) {
      const peak = clipPeak(0.065 * drive);
      const freq = 4600;
      this.playNoise({
        start: now + 0.01,
        attack: 0.003,
        decay: 0.2 + level * 0.18,
        peak,
        filterType: 'highpass',
        freq,
        endFreq: 6800,
        q: 0.6,
        destination: dest,
        rate: rand(0.95, 1.25),
      });
      layered('sparkle', peak, freq);
    }

    // 9. Debris / gravel rattle tail, settling in two waves on heavy hits.
    {
      const peak = clipPeak(0.12 * drive);
      const freq = rand(620, 900);
      this.playNoise({
        start: now + 0.02,
        attack: 0.012,
        decay: 0.52 + level * 0.52 + (heavy ? 0.14 : 0),
        peak,
        filterType: 'bandpass',
        freq,
        endFreq: rand(260, 380),
        q: 0.9,
        destination: dest,
        rate: rand(0.75, 1.1),
      });
      layered('debris', peak, freq);
    }
    if (heavy) {
      const peak = clipPeak(0.06 * drive);
      const freq = rand(1500, 2400);
      this.playNoise({
        start: now + 0.11 + level * 0.06,
        attack: 0.01,
        decay: 0.28 + level * 0.26,
        peak,
        filterType: 'bandpass',
        freq,
        endFreq: rand(420, 620),
        q: 1.1,
        destination: dest,
        rate: rand(0.8, 1.15),
      });
      layered('debris-2', peak, freq);

      // Weighty settle: the structure/car body coming to rest.
      const sPeak = clipPeak(0.12 * drive * bodyScale);
      this.playTone({
        type: 'sine',
        freq: 58 * pitch,
        endFreq: 30,
        start: now + 0.16,
        attack: 0.012,
        decay: 0.4 + level * 0.25,
        peak: sPeak,
        destination: dest,
      });
      layered('settle', sPeak, 58 * pitch);
    }

    // 10. Fatal blows add a long low boom + collapsing tail so they read as
    // categorically bigger than ordinary heavy impacts.
    if (fatal) {
      const boomPeak = clipPeak(0.26 * polyphonyScale);
      this.playTone({
        type: 'sine',
        freq: 48,
        endFreq: 18,
        start: now + 0.02,
        attack: 0.01,
        decay: 1.1,
        peak: boomPeak,
        destination: dest,
      });
      layered('fatal-boom', boomPeak, 48);
      const tailPeak = clipPeak(0.09 * polyphonyScale);
      this.playNoise({
        start: now + 0.08,
        attack: 0.02,
        decay: 1.05,
        peak: tailPeak,
        filterType: 'lowpass',
        freq: 620,
        endFreq: 110,
        q: 0.8,
        destination: dest,
        rate: 0.7,
      });
      layered('fatal-tail', tailPeak, 620);
      const s2Peak = clipPeak(0.11 * polyphonyScale);
      this.playTone({
        type: 'sine',
        freq: 42,
        endFreq: 24,
        start: now + 0.34,
        attack: 0.014,
        decay: 0.55,
        peak: s2Peak,
        destination: dest,
      });
      layered('fatal-settle', s2Peak, 42);
    }

    const record: AudioCrashRecord = {
      kind: k || 'unknown',
      material: CRASH_MATERIAL_NAMES[code],
      intensity: clamp(level, 0, 1),
      hpDelta: hpLoss,
      weight,
      polyphonyScale,
      fatal,
      heavy,
      layers,
      time: now,
    };
    this.crashLog.push(record);
    if (this.crashLog.length > CRASH_LOG_LIMIT) this.crashLog.shift();
    this.counters.crashes++;
  }

  /** Turbo blow-off "pshh" when boost is released after spooling up. */
  private blowOff(boost: number): void {
    const dest = this.oneShotTarget();
    if (!dest) return;
    const now = this.now() + 0.004;
    const lvl = clamp(boost, 0, 1);
    this.playNoise({
      start: now,
      attack: 0.006,
      decay: 0.16 + lvl * 0.16,
      peak: 0.075 * lvl,
      filterType: 'bandpass',
      freq: 3400,
      endFreq: 1100,
      q: 0.9,
      destination: dest,
      rate: rand(1.0, 1.3),
    });
    this.playNoise({
      start: now + 0.02,
      attack: 0.01,
      decay: 0.1 + lvl * 0.08,
      peak: 0.045 * lvl,
      filterType: 'highpass',
      freq: 5600,
      endFreq: 3800,
      q: 0.7,
      destination: dest,
      rate: rand(1.1, 1.4),
    });
  }

  private exhaustPop(level: number): void {
    const dest = this.oneShotTarget();
    if (!dest) return;
    const now = this.now() + 0.003;
    const lvl = clamp(level, 0, 1);
    this.playNoise({
      start: now,
      attack: 0.001,
      decay: 0.03 + 0.03 * lvl,
      peak: 0.07 * lvl,
      filterType: 'bandpass',
      freq: rand(300, 520),
      endFreq: rand(140, 240),
      q: 1.4,
      destination: dest,
      rate: rand(0.9, 1.3),
    });
    this.playTone({
      type: 'triangle',
      freq: rand(55, 76),
      endFreq: 32,
      start: now,
      attack: 0.002,
      decay: 0.055,
      peak: 0.09 * lvl,
      destination: dest,
    });
  }

  /** Two-tone cockpit warning beep while the car is critical. */
  private criticalChime(): void {
    const dest = this.oneShotTarget();
    if (!dest) return;
    const now = this.now() + 0.008;
    for (let i = 0; i < 2; i++) {
      const f = i === 0 ? 880 : 660;
      this.playTone({
        type: 'square',
        freq: f,
        endFreq: f,
        start: now + i * 0.15,
        attack: 0.004,
        decay: 0.09,
        peak: 0.028,
        filterFreq: 1900,
        filterQ: 0.8,
        destination: dest,
      });
    }
  }

  /** Short crackle burst from an engine fire. */
  private fireCrackle(level: number): void {
    const dest = this.oneShotTarget();
    if (!dest) return;
    const now = this.now() + 0.002;
    const lvl = clamp(level, 0, 1);
    this.playNoise({
      start: now,
      attack: 0.001,
      decay: 0.025 + Math.random() * 0.04,
      peak: 0.032 * lvl,
      filterType: 'bandpass',
      freq: rand(900, 2200),
      endFreq: rand(500, 900),
      q: 1.8,
      destination: dest,
      rate: rand(0.8, 1.4),
    });
  }

  /** Power-down stinger when the car is wrecked and Game Over opens. */
  gameOver(): void {
    const dest = this.oneShotTarget();
    if (!dest) return;
    const now = this.now() + 0.02;
    this.playTone({
      type: 'sawtooth',
      freq: 180,
      endFreq: 38,
      start: now,
      attack: 0.01,
      decay: 1.15,
      peak: 0.11,
      filterFreq: 620,
      filterQ: 0.9,
      destination: dest,
    });
    this.playTone({
      type: 'sine',
      freq: 64,
      endFreq: 28,
      start: now,
      attack: 0.01,
      decay: 1.3,
      peak: 0.22,
      destination: dest,
    });
    const notes = [392, 311.13, 233.08];
    for (let i = 0; i < notes.length; i++) {
      this.playTone({
        type: 'triangle',
        freq: notes[i],
        endFreq: notes[i] * 0.97,
        start: now + 0.18 + i * 0.22,
        attack: 0.012,
        decay: 0.5,
        peak: 0.048,
        filterFreq: 1500,
        filterQ: 0.7,
        destination: dest,
      });
    }
  }

  /**
   * Fatal-crash slow-motion cue ("GAME OVER"): sub drop, inharmonic wreck ring,
   * a pressure riser, a low title-impact boom and a sparse minor-key motif
   * timed to the ~4 s cinematic. One-shot, self-cleaning, null-safe.
   */
  wasted(): void {
    const dest = this.oneShotTarget();
    if (!dest) return;
    const now = this.now() + 0.03;

    // Sub drop: the world loses speed and the engine dies.
    this.playTone({
      type: 'sine',
      freq: 86,
      endFreq: 24,
      start: now,
      attack: 0.008,
      decay: 2.2,
      peak: 0.36,
      destination: dest,
    });
    this.playTone({
      type: 'sine',
      freq: 52,
      endFreq: 21,
      start: now + 0.02,
      attack: 0.02,
      decay: 2.7,
      peak: 0.28,
      destination: dest,
    });

    // Strained metal ring left hanging in slow motion.
    const partials = [1, 2.03, 2.87, 4.19];
    for (let i = 0; i < partials.length; i++) {
      const f = 98 * partials[i];
      this.playTone({
        type: 'sine',
        freq: f,
        endFreq: f * 0.985,
        start: now + 0.01 + i * 0.006,
        attack: 0.004,
        decay: 2.4 - i * 0.35,
        peak: 0.055 - i * 0.011,
        destination: dest,
      });
    }

    // Low-passed pressure riser leading into the title slam.
    this.playNoise({
      start: now + 0.3,
      attack: 0.5,
      decay: 0.48,
      peak: 0.11,
      filterType: 'lowpass',
      freq: 180,
      endFreq: 900,
      q: 1.5,
      destination: dest,
      rate: 0.55,
    });

    // Title impact (~0.9 s): deep boom + dark minor pad hit.
    const hit = now + 0.86;
    this.playTone({
      type: 'sine',
      freq: 74,
      endFreq: 26,
      start: hit,
      attack: 0.006,
      decay: 1.65,
      peak: 0.32,
      destination: dest,
    });
    this.playTone({
      type: 'sawtooth',
      freq: 49,
      endFreq: 32,
      start: hit,
      attack: 0.03,
      decay: 1.4,
      peak: 0.075,
      filterFreq: 260,
      filterQ: 0.7,
      destination: dest,
    });
    this.playNoise({
      start: hit - 0.02,
      attack: 0.004,
      decay: 0.36,
      peak: 0.15,
      filterType: 'lowpass',
      freq: 520,
      endFreq: 120,
      q: 0.8,
      destination: dest,
      rate: 0.7,
    });
    const notes = [146.83, 110.0, 87.31];
    for (let i = 0; i < notes.length; i++) {
      const f = notes[i];
      this.playTone({
        type: 'triangle',
        freq: f,
        endFreq: f * 0.94,
        start: hit + i * 0.07,
        attack: 0.02,
        decay: 1.85 - i * 0.18,
        peak: 0.135 - i * 0.02,
        filterFreq: 900,
        filterQ: 0.8,
        destination: dest,
      });
      this.playTone({
        type: 'sine',
        freq: f * 0.5,
        endFreq: f * 0.47,
        start: hit + i * 0.07,
        attack: 0.025,
        decay: 2.1 - i * 0.18,
        peak: 0.11 - i * 0.015,
        destination: dest,
      });
    }

    // Slow heartbeat under the hold.
    for (let i = 0; i < 3; i++) {
      const t = now + 1.78 + i * 0.62;
      this.playTone({
        type: 'sine',
        freq: 58,
        endFreq: 34,
        start: t,
        attack: 0.012,
        decay: 0.34,
        peak: 0.18 - i * 0.04,
        destination: dest,
      });
      this.playTone({
        type: 'sine',
        freq: 50,
        endFreq: 30,
        start: t + 0.2,
        attack: 0.012,
        decay: 0.28,
        peak: 0.11 - i * 0.026,
        destination: dest,
      });
    }

    // Hush into the Game Over handoff.
    this.playNoise({
      start: now + 3.2,
      attack: 0.18,
      decay: 0.6,
      peak: 0.09,
      filterType: 'lowpass',
      freq: 820,
      endFreq: 90,
      q: 0.8,
      destination: dest,
      rate: 0.6,
    });
  }

  /**
   * RC-04 landing thump: a short suspension thud scaled by landing impact
   * (0..1). Reuses the existing one-shot bus/voice helpers (no new persistent
   * nodes) and stays silent when muted or volume is zero.
   */
  landing(strength: number): void {
    const level = clamp(Number.isFinite(strength) ? strength : 0.4, 0, 1);
    if (level < 0.04) return;
    const dest = this.oneShotTarget();
    if (!dest) return;
    const ctx = this.ctx;
    if (!ctx) return;
    const now = this.now() + 0.004;
    this.counters.landings++;
    this.playTone({
      type: 'sine',
      freq: 92 + level * 26,
      endFreq: 42 + level * 8,
      start: now,
      attack: 0.003,
      decay: 0.16 + level * 0.14,
      peak: 0.09 + level * 0.14,
      destination: dest,
    });
    this.playNoise({
      start: now,
      attack: 0.002,
      decay: 0.07 + level * 0.07,
      peak: 0.035 + level * 0.06,
      filterType: 'lowpass',
      freq: 260 + level * 120,
      endFreq: 90,
      q: 0.8,
      destination: dest,
      rate: 0.8,
    });
  }

  /** Bright ascending chime when passing a Horizon Sprint gate. */
  gate(): void {
    const dest = this.oneShotTarget();
    if (!dest) return;
    const now = this.now() + 0.01;
    const notes = [659.25, 987.77, 1318.51];
    for (let i = 0; i < notes.length; i++) {
      const f = notes[i];
      this.playTone({
        type: 'triangle',
        freq: f,
        endFreq: f * 1.004,
        start: now + i * 0.06,
        attack: 0.003,
        decay: 0.16 + i * 0.05,
        peak: 0.055 - i * 0.006,
        destination: dest,
      });
    }
    this.playNoise({
      start: now + 0.02,
      attack: 0.002,
      decay: 0.16,
      peak: 0.024,
      filterType: 'highpass',
      freq: 5200,
      endFreq: 6800,
      q: 0.7,
      destination: dest,
    });
  }

  /** Short rewarding synth sting when a Horizon Sprint finishes. */
  finish(): void {
    const dest = this.oneShotTarget();
    if (!dest) return;
    const now = this.now() + 0.02;
    const detune = rand(0.999, 1.001);
    this.playTone({
      type: 'sine',
      freq: 110,
      endFreq: 110,
      start: now,
      attack: 0.01,
      decay: 1.15,
      peak: 0.11,
      destination: dest,
    });
    const arp = [440, 554.37, 659.25, 880];
    for (let i = 0; i < arp.length; i++) {
      const f = arp[i] * detune;
      this.playTone({
        type: 'triangle',
        freq: f,
        endFreq: f,
        start: now + i * 0.1,
        attack: 0.004,
        decay: 0.26,
        peak: 0.06,
        destination: dest,
      });
    }
    const chord = [220, 277.18, 329.63, 440];
    const chordAt = now + 0.38;
    for (let i = 0; i < chord.length; i++) {
      const f = chord[i] * detune;
      this.playTone({
        type: i === 0 ? 'triangle' : 'sine',
        freq: f,
        endFreq: f,
        start: chordAt,
        attack: 0.03,
        decay: 0.95,
        peak: 0.045,
        filterFreq: 2400,
        filterQ: 0.6,
        destination: dest,
      });
    }
    this.playTone({
      type: 'sine',
      freq: 987.77 * detune,
      endFreq: 987.77 * detune,
      start: chordAt + 0.02,
      attack: 0.03,
      decay: 0.8,
      peak: 0.026,
      destination: dest,
    });
    this.playNoise({
      start: chordAt - 0.02,
      attack: 0.02,
      decay: 0.8,
      peak: 0.018,
      filterType: 'highpass',
      freq: 6000,
      endFreq: 8000,
      q: 0.6,
      destination: dest,
    });
  }

  /** Short UI tick. Works while paused; silent before init or when muted. */
  click(): void {
    const ctx = this.ctx;
    if (this.disposed || !this.ready || !ctx || !this.master) return;
    if (this.muted || this.volume <= 0.001) return;
    try {
      if (ctx.state === 'suspended') this.tryResume();
      const now = this.now() + 0.002;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      this.glide(osc.frequency, 1750, 1050, now, 0.045);
      this.envelope(gain.gain, now, 0.055, 0.002, 0.05);
      osc.connect(gain);
      gain.connect(this.master);
      osc.start(now);
      osc.stop(now + 0.08);
      osc.onended = (): void => {
        try {
          osc.disconnect();
          gain.disconnect();
        } catch {
          /* already gone */
        }
      };
    } catch {
      /* never let UI sound break input */
    }
  }

  /** Alias for click() so UI wiring can use an intent-revealing name. */
  uiClick(): void {
    this.click();
  }

  private oneShotTarget(): AudioNode | null {
    const ctx = this.ctx;
    if (this.disposed || !this.ready || !ctx || !this.master) return null;
    if (this.muted || this.volume <= 0.001) return null;
    if (ctx.state === 'suspended') this.tryResume();
    this.counters.oneShots++;
    return this.compressor ?? this.master;
  }

  /** Crash one-shots bypass neither master nor the crash limiter bus. */
  private crashTarget(): AudioNode | null {
    const ctx = this.ctx;
    if (this.disposed || !this.ready || !ctx || !this.master) return null;
    if (this.muted || this.volume <= 0.001) return null;
    if (ctx.state === 'suspended') this.tryResume();
    return this.crashLimiter ?? this.crashBus ?? this.compressor ?? this.master;
  }

  /**
   * Snapshot of the current audio state for QA/debugging. Never allocates
   * audio nodes; returns plain data (safe to call every frame from a probe).
   */
  getDebugState(): AudioDebugState {
    const ctx = this.ctx;
    const ro = this.ro;
    const meter = this.readMeter();
    const logs = this.crashLog;
    const crashes: AudioCrashRecord[] = [];
    for (let i = 0; i < logs.length; i++) {
      const r = logs[i];
      crashes.push({
        kind: r.kind,
        material: r.material,
        intensity: r.intensity,
        hpDelta: r.hpDelta,
        weight: r.weight,
        polyphonyScale: r.polyphonyScale,
        fatal: r.fatal,
        heavy: r.heavy,
        layers: r.layers.map((l) => ({ name: l.name, peak: l.peak, freq: l.freq })),
        time: r.time,
      });
    }
    const lastRaw = logs.length > 0 ? logs[logs.length - 1] : null;
    let lastCrash: AudioCrashRecord | null = null;
    if (lastRaw) {
      lastCrash = {
        kind: lastRaw.kind,
        material: lastRaw.material,
        intensity: lastRaw.intensity,
        hpDelta: lastRaw.hpDelta,
        weight: lastRaw.weight,
        polyphonyScale: lastRaw.polyphonyScale,
        fatal: lastRaw.fatal,
        heavy: lastRaw.heavy,
        layers: lastRaw.layers.map((l) => ({ name: l.name, peak: l.peak, freq: l.freq })),
        time: lastRaw.time,
      };
    }
    return {
      ready: this.ready,
      disposed: this.disposed,
      paused: this.paused,
      muted: this.muted,
      volume: this.volume,
      contextState: ctx ? ctx.state : 'none',
      sampleRate: ctx && Number.isFinite(ctx.sampleRate) ? ctx.sampleRate : 0,
      baseLatency: ctx && Number.isFinite(ctx.baseLatency) ? ctx.baseLatency : 0,
      currentTime: this.now(),
      vehicleId: this.audioVehicleId,
      maxSpeedKph: this.maxSpeedKph,
      profile: { basePitch: this.pitchBase, redlinePitch: this.pitchRedline, timbre: this.timbre },
      engine: {
        rpmRaw: ro.rpmRaw,
        rpmEff: ro.rpmEff,
        gear: this.lastGear === null ? 0 : this.lastGear,
        load: ro.load,
        loadSource: ro.loadSource,
        throttle: ro.throttle,
        pitchHz: ro.pitchHz,
        pitchScale: ro.pitchScale,
        filterHz: ro.filterHz,
        level: ro.level,
        subGain: ro.subGain,
        burbleGain: ro.burbleGain,
        burbleHz: ro.burbleHz,
        intakeGain: ro.intakeGain,
        exhaustGain: ro.exhaustGain,
        shiftMix: ro.shiftMix,
        shiftDir: ro.shiftDir,
        shiftCount: ro.shiftCount,
        neutralRev: ro.neutralRev,
        revBlip: ro.revBlip,
        overrun: ro.overrun,
        rough: ro.rough,
        damageStage: ro.damageStage,
        damageLevel: ro.damageLevel,
        wrecked: this.tm.wrecked === true || ro.damageStage === 'wrecked',
      },
      motion: {
        speedKph: this.tm.speedKph,
        speedNorm: ro.speedNorm,
        surface: this.tm.surface,
        airborne: this.tm.airborne,
        airSwell: ro.airSwell,
        wind: ro.wind,
        windHz: ro.windHz,
        windHiss: ro.windHiss,
        windHissHz: ro.windHissHz,
        tyre: ro.tyre,
        tyreHz: ro.tyreHz,
        grit: ro.grit,
        gritHz: ro.gritHz,
        rumble: ro.rumble,
        rumbleHz: ro.rumbleHz,
        whine: ro.whine,
        whineHz: ro.whineHz,
        boost: ro.boostLevel,
        boostHz: ro.boostHz,
        boostPhase: ro.boostPhase,
        whoosh: ro.whoosh,
        whooshHz: ro.whooshHz,
        skid: ro.skid,
        skidHz: ro.skidHz,
        pad: ro.pad,
        horn: ro.horn,
      },
      graph: {
        persistentNodes: this.persistentNodes.length,
        sources: this.sources.length,
        voices: this.engineOscs.length,
        compressor: this.compressor !== null,
        crashLimiter: this.crashLimiter !== null,
        analyser: this.meter !== null,
        noiseBuffer: this.noiseBuffer !== null,
        masterGainTarget: this.masterTarget,
        worldBusLevel: this.worldBusTarget,
      },
      meter,
      counters: {
        updates: this.counters.updates,
        shifts: this.counters.shifts,
        pops: this.counters.pops,
        blowOffs: this.counters.blowOffs,
        crashes: this.counters.crashes,
        crashClamps: this.counters.crashClamps,
        misfires: this.counters.misfires,
        chimes: this.counters.chimes,
        fireCrackles: this.counters.fireCrackles,
        oneShots: this.counters.oneShots,
        landings: this.counters.landings,
      },
      lastCrash,
      crashes,
    };
  }

  private readMeter(): {
    rms: number;
    peak: number;
    peakDb: number;
    outputPeak: number;
    limiterReductionDb: number;
    compressorReductionDb: number;
  } {
    let rms = 0;
    let peak = 0;
    const meter = this.meter;
    const scratch = this.meterScratch;
    if (meter && scratch && typeof meter.getFloatTimeDomainData === 'function') {
      try {
        meter.getFloatTimeDomainData(scratch);
        let sum = 0;
        for (let i = 0; i < scratch.length; i++) {
          const s = scratch[i];
          sum += s * s;
          const a = s < 0 ? -s : s;
          if (a > peak) peak = a;
        }
        rms = Math.sqrt(sum / scratch.length);
      } catch {
        rms = 0;
        peak = 0;
      }
    }
    let limiterReduction = 0;
    let compReduction = 0;
    try {
      const lr = this.crashLimiter
        ? (this.crashLimiter as unknown as { reduction?: number }).reduction
        : 0;
      if (typeof lr === 'number' && Number.isFinite(lr)) limiterReduction = lr;
    } catch {
      limiterReduction = 0;
    }
    try {
      const cr = this.compressor
        ? (this.compressor as unknown as { reduction?: number }).reduction
        : 0;
      if (typeof cr === 'number' && Number.isFinite(cr)) compReduction = cr;
    } catch {
      compReduction = 0;
    }
    return {
      rms,
      peak,
      peakDb: 20 * Math.log10(Math.max(peak, 1e-6)),
      outputPeak: peak * this.masterTarget,
      limiterReductionDb: limiterReduction,
      compressorReductionDb: compReduction,
    };
  }

  private playTone(opts: {
    type: OscillatorType;
    freq: number;
    endFreq: number;
    start: number;
    attack: number;
    decay: number;
    peak: number;
    destination: AudioNode | null;
    filterFreq?: number;
    filterQ?: number;
  }): void {
    const ctx = this.ctx;
    const dest = opts.destination;
    if (!ctx || !dest) return;
    try {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = opts.type;
      this.glide(osc.frequency, opts.freq, opts.endFreq, opts.start, opts.attack + opts.decay);
      let filter: BiquadFilterNode | null = null;
      if (typeof opts.filterFreq === 'number' && opts.filterFreq > 0) {
        filter = ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.value = opts.filterFreq;
        filter.Q.value = clamp(opts.filterQ ?? 0.7, 0.0001, 30);
        osc.connect(filter);
        filter.connect(gain);
      } else {
        osc.connect(gain);
      }
      gain.connect(dest);
      this.envelope(gain.gain, opts.start, opts.peak, opts.attack, opts.decay);
      const stopAt = opts.start + opts.attack + opts.decay + 0.04;
      osc.start(opts.start);
      osc.stop(stopAt);
      const nodes: AudioNode[] = filter ? [osc, filter, gain] : [osc, gain];
      osc.onended = (): void => {
        for (let i = 0; i < nodes.length; i++) {
          try {
            nodes[i].disconnect();
          } catch {
            /* already gone */
          }
        }
      };
    } catch {
      /* context closing */
    }
  }

  private playNoise(opts: {
    start: number;
    attack: number;
    decay: number;
    peak: number;
    filterType: BiquadFilterType;
    freq: number;
    endFreq: number;
    q: number;
    destination: AudioNode | null;
    rate?: number;
  }): void {
    const ctx = this.ctx;
    const buffer = this.noiseBuffer;
    const dest = opts.destination;
    if (!ctx || !buffer || !dest) return;
    try {
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.loop = true;
      if (typeof opts.rate === 'number' && Number.isFinite(opts.rate)) {
        source.playbackRate.value = clamp(opts.rate, 0.5, 2);
      }
      const filter = ctx.createBiquadFilter();
      filter.type = opts.filterType;
      const f0 = clamp(opts.freq, 20, 18000);
      const f1 = clamp(opts.endFreq, 20, 18000);
      filter.frequency.value = f0;
      try {
        if (typeof filter.frequency.setValueAtTime === 'function') {
          filter.frequency.setValueAtTime(f0, opts.start);
          if (typeof filter.frequency.exponentialRampToValueAtTime === 'function') {
            filter.frequency.exponentialRampToValueAtTime(
              f1,
              opts.start + Math.max(0.02, opts.attack + opts.decay),
            );
          }
        }
      } catch {
        /* param unavailable */
      }
      filter.Q.value = clamp(opts.q, 0.0001, 30);
      const gain = ctx.createGain();
      source.connect(filter);
      filter.connect(gain);
      gain.connect(dest);
      this.envelope(gain.gain, opts.start, opts.peak, opts.attack, opts.decay);
      const stopAt = opts.start + opts.attack + opts.decay + 0.05;
      source.start(opts.start, rand(0, 1.4));
      source.stop(stopAt);
      source.onended = (): void => {
        try {
          source.disconnect();
          filter.disconnect();
          gain.disconnect();
        } catch {
          /* already gone */
        }
      };
    } catch {
      /* context closing */
    }
  }

  private envelope(param: AudioParam, start: number, peak: number, attack: number, decay: number): void {
    const p = clamp(Number.isFinite(peak) ? peak : 0.01, 0.0002, 1);
    const a = Math.max(0.001, attack);
    const d = Math.max(0.01, decay);
    try {
      if (typeof param.setValueAtTime === 'function') {
        param.setValueAtTime(0.0001, start);
        if (typeof param.exponentialRampToValueAtTime === 'function') {
          param.exponentialRampToValueAtTime(p, start + a);
          param.exponentialRampToValueAtTime(0.0001, start + a + d);
          return;
        }
        if (typeof param.linearRampToValueAtTime === 'function') {
          param.linearRampToValueAtTime(p, start + a);
          param.linearRampToValueAtTime(0, start + a + d);
          return;
        }
      }
      param.value = p;
    } catch {
      try {
        param.value = p;
      } catch {
        /* context closing */
      }
    }
  }

  private glide(param: AudioParam, from: number, to: number, start: number, duration: number): void {
    const f0 = clamp(Number.isFinite(from) ? from : 100, 1, 18000);
    const f1 = clamp(Number.isFinite(to) ? to : f0, 1, 18000);
    try {
      if (typeof param.setValueAtTime === 'function') param.setValueAtTime(f0, start);
      if (typeof param.exponentialRampToValueAtTime === 'function') {
        param.exponentialRampToValueAtTime(f1, start + Math.max(0.01, duration));
      } else {
        param.value = f1;
      }
    } catch {
      try {
        param.value = f1;
      } catch {
        /* context closing */
      }
    }
  }

  private track<T extends AudioNode>(node: T): T {
    this.persistentNodes.push(node);
    return node;
  }

  private attachUiListener(): void {
    if (this.uiAttached || typeof document === 'undefined') return;
    try {
      document.addEventListener('pointerdown', this.onPointerDown, true);
      this.uiAttached = true;
    } catch {
      /* ignore */
    }
  }

  private detachUiListener(): void {
    if (!this.uiAttached || typeof document === 'undefined') return;
    try {
      document.removeEventListener('pointerdown', this.onPointerDown, true);
    } catch {
      /* ignore */
    }
    this.uiAttached = false;
  }

  private attachVisibility(): void {
    if (this.visibilityAttached || typeof document === 'undefined') return;
    try {
      document.addEventListener('visibilitychange', this.onVisibilityChange);
      this.visibilityAttached = true;
    } catch {
      /* ignore */
    }
  }

  private detachVisibility(): void {
    if (!this.visibilityAttached || typeof document === 'undefined') return;
    try {
      document.removeEventListener('visibilitychange', this.onVisibilityChange);
    } catch {
      /* ignore */
    }
    this.visibilityAttached = false;
  }

  /** Stop every source, detach listeners and close the context. Idempotent. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.detachVisibility();
    this.detachUiListener();
    this.teardownGraph(true);
  }

  private teardownGraph(closeContext: boolean): void {
    const ctx = this.ctx;
    for (let i = 0; i < this.sources.length; i++) {
      const source = this.sources[i];
      try {
        source.stop();
      } catch {
        /* already stopped */
      }
      try {
        source.disconnect();
      } catch {
        /* ignore */
      }
    }
    this.sources.length = 0;
    for (let i = 0; i < this.persistentNodes.length; i++) {
      try {
        this.persistentNodes[i].disconnect();
      } catch {
        /* ignore */
      }
    }
    this.persistentNodes.length = 0;
    this.engineOscs.length = 0;
    this.engineVoiceGains.length = 0;

    this.compressor = null;
    this.master = null;
    this.worldBus = null;
    this.engineGain = null;
    this.engineFilter = null;
    this.subOsc = null;
    this.subGain = null;
    this.burbleOsc = null;
    this.burbleGain = null;
    this.exhaustFilter = null;
    this.exhaustGain = null;
    this.intakeFilter = null;
    this.intakeGain = null;
    this.windGain = null;
    this.windFilter = null;
    this.windHissGain = null;
    this.windHissFilter = null;
    this.roarGain = null;
    this.roarFilter = null;
    this.gritGain = null;
    this.gritFilter = null;
    this.whineOsc = null;
    this.whineFilter = null;
    this.whineGain = null;
    this.skidGain = null;
    this.skidFilter = null;
    this.rumbleGain = null;
    this.rumbleFilter = null;
    this.boostGain = null;
    this.boostFilter = null;
    this.boostOsc = null;
    this.boostOscGain = null;
    this.boostNoiseGain = null;
    this.whooshGain = null;
    this.whooshFilter = null;
    this.padGain = null;
    this.padFilter = null;
    this.hornGain = null;
    this.hornFilter = null;
    this.hornLevel = 0;
    this.hornActive = false;
    this.crashBus = null;
    this.crashLimiter = null;
    this.meter = null;
    this.meterScratch = null;
    this.noiseBuffer = null;
    this.ctx = null;
    this.ready = false;
    this.worldBusTarget = 1;

    if (closeContext && ctx) {
      try {
        const p = ctx.close();
        if (p && typeof p.catch === 'function') {
          void p.catch(() => {
            /* already closed */
          });
        }
      } catch {
        /* ignore */
      }
    }
  }

  /**
   * Browsers may suspend the context (tab switch, OS audio suspend). Retry
   * `resume()` at most once a second; gesture failures are swallowed.
   */
  private tryResume(): void {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'suspended') {
      this.resumePending = false;
      return;
    }
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (!this.resumePending && now - this.lastResumeAttempt < 1000) return;
    this.resumePending = false;
    this.lastResumeAttempt = now;
    try {
      if (typeof ctx.resume === 'function') {
        const p = ctx.resume();
        if (p && typeof p.catch === 'function') {
          void p.catch(() => {
            /* needs a user gesture */
          });
        }
      }
    } catch {
      /* ignore */
    }
  }

  private now(): number {
    const t = this.ctx?.currentTime;
    return typeof t === 'number' && Number.isFinite(t) ? t : 0;
  }

  private setParam(param: AudioParam | null, value: number, timeConstant: number): void {
    if (!param) return;
    const ctx = this.ctx;
    if (!ctx) return;
    const safeValue = Number.isFinite(value) ? value : 0;
    const safeTime = Number.isFinite(timeConstant) && timeConstant > 0 ? timeConstant : 0.01;
    try {
      if (typeof param.setTargetAtTime === 'function') {
        param.setTargetAtTime(safeValue, this.now(), Math.max(0.005, safeTime));
      } else {
        param.value = safeValue;
      }
    } catch {
      try {
        param.value = safeValue;
      } catch {
        /* ignore */
      }
    }
  }

  private applyMaster(): void {
    const volume = Number.isFinite(this.volume) ? clamp(this.volume, 0, 1) : 0.7;
    const target = this.muted ? 0 : Math.pow(volume, 1.35) * MASTER_SCALE;
    this.masterTarget = target;
    this.setParam(this.master?.gain ?? null, target, 0.08);
  }

  private applyPauseState(timeConstant: number): void {
    this.worldBusTarget = this.paused ? 0 : 1;
    this.setParam(this.worldBus?.gain ?? null, this.worldBusTarget, timeConstant);
  }

  private applyEngineGain(): void {
    const level = Number.isFinite(this.engineLevel) ? this.engineLevel : 0;
    this.setParam(this.engineGain?.gain ?? null, level, 0.07);
  }
}
