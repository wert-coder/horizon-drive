/**
 * Runtime environment state for the Surroundings Overhaul (SO-02: Endless
 * full roster). Holds sampled weights/palette for the active player position
 * and exposes a small stable object for QA/debug. No per-frame allocations
 * in the update path.
 */
import {
  blendPalettesInto,
  createEnvironmentPalette,
  createEnvironmentWeights,
  debugEndlessFull,
  envId,
  sampleEndlessFullWeights,
  type EnvironmentId,
  type EnvironmentPalette,
  type EnvironmentWeights,
} from '../shared/environments';

export interface EnvironmentRuntimeState {
  active: boolean;
  mode: 'none' | 'endless-full';
  s: number;
  dominant: EnvironmentId;
  weights: EnvironmentWeights;
  palette: EnvironmentPalette;
  /** 0 = fully temperate, 1 = fully city (kept for Phase 1 QA/back-compat). */
  cityBlend: number;
  /** Dominant block environment at `s` (SO-02). */
  env: EnvironmentId;
  nextEnv: EnvironmentId | null;
  cycle: number;
  blockIndex: number;
  blockStartS: number;
  blockEndS: number;
}

export function createEnvironmentRuntimeState(): EnvironmentRuntimeState {
  const weights = createEnvironmentWeights();
  const palette = createEnvironmentPalette();
  sampleEndlessFullWeights(0, weights);
  blendPalettesInto(weights, palette);
  return {
    active: false,
    mode: 'none',
    s: 0,
    dominant: weights.dominant,
    weights,
    palette,
    cityBlend: 0,
    env: 'temperate',
    nextEnv: 'city',
    cycle: -1,
    blockIndex: -1,
    blockStartS: 0,
    blockEndS: 800,
  };
}

export function resetEnvironmentRuntime(state: EnvironmentRuntimeState): void {
  state.active = false;
  state.mode = 'none';
  state.s = 0;
  sampleEndlessFullWeights(0, state.weights);
  blendPalettesInto(state.weights, state.palette);
  state.dominant = state.weights.dominant;
  state.cityBlend = 0;
  state.env = 'temperate';
  state.nextEnv = 'city';
  state.cycle = -1;
  state.blockIndex = -1;
  state.blockStartS = 0;
  state.blockEndS = 800;
}

export function updateEndlessEnvironmentRuntime(state: EnvironmentRuntimeState, s: number): void {
  state.active = true;
  state.mode = 'endless-full';
  state.s = Number.isFinite(s) ? s : 0;
  sampleEndlessFullWeights(state.s, state.weights);
  state.dominant = state.weights.dominant;
  blendPalettesInto(state.weights, state.palette);
  state.cityBlend = state.weights.w[2] ?? 0; // city index
  const dbg = debugEndlessFull(state.s);
  state.env = dbg.env;
  state.nextEnv = dbg.nextEnv;
  state.cycle = dbg.cycle;
  state.blockIndex = dbg.blockIndex;
  state.blockStartS = dbg.blockStartS;
  state.blockEndS = dbg.blockEndS;
}

export function snapshotEnvironmentRuntime(state: EnvironmentRuntimeState) {
  const w: Record<string, number> = {};
  for (let i = 0; i < state.weights.count; i++) {
    const idx = state.weights.active[i];
    if (idx < 0) continue;
    w[envId(idx)] = +state.weights.w[idx].toFixed(4);
  }
  return {
    active: state.active,
    mode: state.mode,
    s: +state.s.toFixed(2),
    dominant: state.dominant,
    cityBlend: +state.cityBlend.toFixed(4),
    env: state.env,
    nextEnv: state.nextEnv,
    cycle: state.cycle,
    blockIndex: state.blockIndex,
    blockStartS: state.blockStartS,
    blockEndS: state.blockEndS,
    weights: w,
    palette: {
      fogDensityMul: +state.palette.fogDensityMul.toFixed(4),
      mapTintAlpha: +state.palette.mapTintAlpha.toFixed(4),
      mapTint: state.palette.mapTint,
      mapTintHex: `#${state.palette.mapTint.toString(16).padStart(6, '0')}`,
      shoulder: state.palette.shoulder,
    },
    debug: debugEndlessFull(state.s),
  };
}
