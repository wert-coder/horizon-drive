/**
 * Runtime environment state for SO-01 (Phase 1 Endless only).
 * Holds sampled weights/palette for the active player position and exposes
 * a small stable object for QA/debug. No per-frame allocations.
 */
import {
  blendPalettes,
  createEnvironmentWeights,
  debugEndlessPhase1,
  paletteFor,
  sampleEndlessPhase1Weights,
  type EnvironmentId,
  type EnvironmentPalette,
  type EnvironmentWeights,
} from '../shared/environments';

export interface EnvironmentRuntimeState {
  active: boolean;
  mode: 'none' | 'endless-phase1';
  s: number;
  dominant: EnvironmentId;
  weights: EnvironmentWeights;
  palette: EnvironmentPalette;
  /** 0 = fully temperate, 1 = fully city (Phase 1 convenience scalar). */
  cityBlend: number;
}

export function createEnvironmentRuntimeState(): EnvironmentRuntimeState {
  const weights = createEnvironmentWeights();
  return {
    active: false,
    mode: 'none',
    s: 0,
    dominant: 'temperate',
    weights,
    palette: paletteFor('temperate'),
    cityBlend: 0,
  };
}

export function resetEnvironmentRuntime(state: EnvironmentRuntimeState): void {
  state.active = false;
  state.mode = 'none';
  state.s = 0;
  state.dominant = 'temperate';
  sampleEndlessPhase1Weights(0, state.weights);
  state.palette = paletteFor('temperate');
  state.cityBlend = 0;
}

export function updateEndlessEnvironmentRuntime(state: EnvironmentRuntimeState, s: number): void {
  state.active = true;
  state.mode = 'endless-phase1';
  state.s = Number.isFinite(s) ? s : 0;
  sampleEndlessPhase1Weights(state.s, state.weights);
  state.dominant = state.weights.dominant;
  state.palette = blendPalettes(state.weights);
  state.cityBlend = state.weights.w[2] ?? 0; // city index
}

export function snapshotEnvironmentRuntime(state: EnvironmentRuntimeState) {
  const w: Record<string, number> = {};
  for (let i = 0; i < state.weights.count; i++) {
    const idx = state.weights.active[i];
    if (idx < 0) continue;
    const names = ['temperate', 'suburbs', 'city', 'forest', 'mountains', 'coast', 'desert', 'farmland'] as const;
    w[names[idx] ?? 'temperate'] = +state.weights.w[idx].toFixed(4);
  }
  return {
    active: state.active,
    mode: state.mode,
    s: +state.s.toFixed(2),
    dominant: state.dominant,
    cityBlend: +state.cityBlend.toFixed(4),
    weights: w,
    palette: {
      fogDensityMul: +state.palette.fogDensityMul.toFixed(4),
      mapTintAlpha: +state.palette.mapTintAlpha.toFixed(4),
      mapTint: state.palette.mapTint,
      shoulder: state.palette.shoulder,
    },
    debug: debugEndlessPhase1(state.s),
  };
}
