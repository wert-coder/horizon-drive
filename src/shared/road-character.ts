/**
 * Shared road-character contract (RC-01).
 *
 * Pure data, types and arithmetic for the vertical road-character features
 * (RC-02/RC-03) plus the car's air/landing state constants. No three.js / DOM
 * imports: safe for the client, the multiplayer Worker and Node/Playwright QA.
 *
 * Feature lift is a vertical-only delta added to the base road height at arc
 * `s`, using a quintic smootherstep envelope that starts and ends at
 * Δ = 0 and Δ′ = 0 (no horizontal geometry change). The Free Roam catalog is
 * intentionally EMPTY until RC-02; the Endless deck is a deterministic
 * skeleton (no authored features yet) until RC-03.
 */

/* ------------------------------------------------------------------ */
/* Feature vocabulary                                                  */
/* ------------------------------------------------------------------ */

export type RoadFeatureKind = 'roller' | 'dip' | 'crest' | 'tabletop' | 'whoops' | 'grade';

export const ROAD_FEATURE_KINDS: readonly RoadFeatureKind[] = Object.freeze([
  'roller',
  'dip',
  'crest',
  'tabletop',
  'whoops',
  'grade',
]);

/** Car vertical state machine phases (telemetry `airState`). */
export type AirState = 'grounded' | 'launchPending' | 'airborne' | 'landing';

export const AIR_STATES: readonly AirState[] = Object.freeze([
  'grounded',
  'launchPending',
  'airborne',
  'landing',
]);

/* ------------------------------------------------------------------ */
/* Car vertical state machine + landing response (plan §3)            */
/* ------------------------------------------------------------------ */

export const LAUNCH_GAP = 0.2;
export const LAUNCH_HOLD = 0.04;
export const LAUNCH_GAP_HARD = 0.34;
export const LAND_GAP = 0.06;
/**
 * How long the observable `landing` state is held before returning to
 * `grounded` (seconds). Physics is already grounded during this window; the
 * hold gives HUD/telemetry/camera a stable, single touchdown phase.
 */
export const LANDING_STATE_HOLD = 0.1;
/** Minimum air time (s) for a flight to count as a jump for HUD/telemetry. */
export const JUMP_MIN_AIR_TIME = 0.25;
/** Vertical velocity damping on touchdown: `vy *= 0.1`. */
export const LANDING_VY_DAMPING = 0.1;
export const LANDING_SCRUB_START_VY = 3.5;
export const LANDING_SCRUB_GAIN = 0.006;
export const LANDING_SCRUB_MAX = 0.035;
export const LANDING_CHIP_VY = 14.5;
export const LANDING_CHIP_MAX_HP_FRAC = 0.03;
export const LANDING_CHIP_MAX_HP_ABS = 4;
export const LANDING_CHIP_FLOOR_HP_FRAC = 0.15;
export const LANDING_COMPRESSION_MAX_VY = 14;

export const AIR_PHYSICS = Object.freeze({
  launchGap: LAUNCH_GAP,
  launchHold: LAUNCH_HOLD,
  launchGapHard: LAUNCH_GAP_HARD,
  landGap: LAND_GAP,
  landingStateHold: LANDING_STATE_HOLD,
  jumpMinAirTime: JUMP_MIN_AIR_TIME,
  landingVyDamping: LANDING_VY_DAMPING,
  landingScrubStartVy: LANDING_SCRUB_START_VY,
  landingScrubGain: LANDING_SCRUB_GAIN,
  landingScrubMax: LANDING_SCRUB_MAX,
  landingChipVy: LANDING_CHIP_VY,
  landingChipMaxHpFrac: LANDING_CHIP_MAX_HP_FRAC,
  landingChipMaxHpAbs: LANDING_CHIP_MAX_HP_ABS,
  landingChipFloorHpFrac: LANDING_CHIP_FLOOR_HP_FRAC,
  landingCompressionMaxVy: LANDING_COMPRESSION_MAX_VY,
});

/** Kept in sync with the car's GRAVITY (used by ballistic air estimates). */
export const BALLISTIC_GRAVITY = 9.81;

/** Fractional horizontal speed loss on touchdown (0 for soft landings). */
export function landingScrub(landingVy: number): number {
  if (!Number.isFinite(landingVy)) return 0;
  const raw = (-landingVy - LANDING_SCRUB_START_VY) * LANDING_SCRUB_GAIN;
  if (raw <= 0) return 0;
  return raw >= LANDING_SCRUB_MAX ? LANDING_SCRUB_MAX : raw;
}

/**
 * HP loss for a hard landing: only when `-landingVy > 14.5 m/s`, capped at
 * `min(maxHp * 0.03, 4)` and floored at 15 % of maxHp. Never returns enough
 * to reach 0 HP, so a landing alone can never wreck the car.
 */
export function landingChipDamage(maxHp: number, hp: number, landingVy: number): number {
  if (!Number.isFinite(landingVy) || !(-landingVy > LANDING_CHIP_VY)) return 0;
  if (!Number.isFinite(maxHp) || !Number.isFinite(hp) || maxHp <= 0 || hp <= 0) return 0;
  const floor = maxHp * LANDING_CHIP_FLOOR_HP_FRAC;
  if (hp <= floor) return 0;
  const cap = Math.min(maxHp * LANDING_CHIP_MAX_HP_FRAC, LANDING_CHIP_MAX_HP_ABS);
  const next = Math.max(floor, hp - cap);
  const loss = hp - next;
  return loss > 0 ? loss : 0;
}

/** Landing suspension compression magnitude (m/s), 0..14. */
export function landingCompression(landingVy: number): number {
  if (!Number.isFinite(landingVy)) return 0;
  const c = -landingVy;
  if (c <= 0) return 0;
  return c >= LANDING_COMPRESSION_MAX_VY ? LANDING_COMPRESSION_MAX_VY : c;
}

/* ------------------------------------------------------------------ */
/* Authoring limits (plan §2)                                          */
/* ------------------------------------------------------------------ */

export const MAX_APPROACH_GRADE = 0.14;
export const MAX_LANDING_DOWNSLOPE = 0.12;
export const LANDING_ZONE_MAX_CURVATURE = 0.0022;
export const TABLETOP_MAX_CURVATURE = 0.0015;
export const LANDING_ZONE_MAX_HEADING_DEG = 8;
export const LANDING_ZONE_LENGTH_FACTOR = 1.4;
export const LANDING_ZONE_MARGIN_M = 25;
export const JUNCTION_CLEARANCE_M = 120;
export const BRIDGE_CLEARANCE_M = 80;
export const SPRINT_GATE_CLEARANCE_M = 45;
export const TOWN_ROLLER_MAX_HEIGHT_M = 0.5;
export const WHOOPS_MIN_WAVES = 3;
export const WHOOPS_MAX_WAVES = 5;
export const WHOOPS_WAVELENGTH_MIN_M = 14;
export const WHOOPS_WAVELENGTH_MAX_M = 22;

export const ROAD_CHARACTER_LIMITS = Object.freeze({
  maxApproachGrade: MAX_APPROACH_GRADE,
  maxLandingDownslope: MAX_LANDING_DOWNSLOPE,
  landingZoneCurvatureMax: LANDING_ZONE_MAX_CURVATURE,
  tabletopCurvatureMax: TABLETOP_MAX_CURVATURE,
  landingZoneMaxHeadingDeg: LANDING_ZONE_MAX_HEADING_DEG,
  landingZoneLengthFactor: LANDING_ZONE_LENGTH_FACTOR,
  landingZoneMarginM: LANDING_ZONE_MARGIN_M,
  junctionClearanceM: JUNCTION_CLEARANCE_M,
  bridgeClearanceM: BRIDGE_CLEARANCE_M,
  sprintGateClearanceM: SPRINT_GATE_CLEARANCE_M,
  townRollerMaxHeightM: TOWN_ROLLER_MAX_HEIGHT_M,
  whoopsMinWaves: WHOOPS_MIN_WAVES,
  whoopsMaxWaves: WHOOPS_MAX_WAVES,
  whoopsWavelengthMinM: WHOOPS_WAVELENGTH_MIN_M,
  whoopsWavelengthMaxM: WHOOPS_WAVELENGTH_MAX_M,
});

export interface RoadFeatureKindLimits {
  minHeight: number;
  maxHeight: number;
  minFootprintM: number;
  maxFootprintM: number;
  minRampM?: number;
  maxRampM?: number;
  maxTopM?: number;
  minDownM?: number;
  maxDownM?: number;
  townMaxHeightM?: number;
}

export const ROAD_FEATURE_KIND_LIMITS: Readonly<
  Record<RoadFeatureKind, RoadFeatureKindLimits>
> = Object.freeze({
  roller: {
    minHeight: 0.4,
    maxHeight: 1.0,
    minFootprintM: 70,
    maxFootprintM: 120,
    townMaxHeightM: TOWN_ROLLER_MAX_HEIGHT_M,
  },
  dip: {
    minHeight: -1.5,
    maxHeight: -0.6,
    minFootprintM: 40,
    maxFootprintM: 70,
  },
  crest: {
    minHeight: 1.5,
    maxHeight: 4.0,
    minFootprintM: 60,
    maxFootprintM: 100,
  },
  tabletop: {
    minHeight: 2.0,
    maxHeight: 5.0,
    minFootprintM: 85,
    maxFootprintM: 155,
    minRampM: 30,
    maxRampM: 45,
    maxTopM: 10,
    minDownM: 55,
    maxDownM: 100,
  },
  whoops: {
    minHeight: 0.5,
    maxHeight: 1.0,
    minFootprintM: 60,
    maxFootprintM: 110,
  },
  grade: {
    minHeight: -3.0,
    maxHeight: 3.0,
    minFootprintM: 200,
    maxFootprintM: 100000,
  },
});

/* ------------------------------------------------------------------ */
/* Quintic smootherstep envelope                                       */
/* ------------------------------------------------------------------ */

/** 6t^5 - 15t^4 + 10t^3: S(0)=0, S(1)=1, S′(0)=S′(1)=0. */
export function smootherstep(t: number): number {
  if (!(t > 0)) return 0;
  if (t >= 1) return 1;
  return t * t * t * (t * (t * 6 - 15) + 10);
}

/** d/dt smootherstep: 30 t² (1 - t)² (0 at both ends). */
export function smootherstepDerivative(t: number): number {
  if (!(t > 0) || t >= 1) return 0;
  const inv = 1 - t;
  return 30 * t * t * inv * inv;
}

/** d²/dt² smootherstep: 60 t (1 - t) (1 - 2t). */
export function smootherstepSecondDerivative(t: number): number {
  if (!(t > 0) || t >= 1) return 0;
  return 60 * t * (1 - t) * (1 - 2 * t);
}

/* ------------------------------------------------------------------ */
/* Feature data + pure evaluators                                      */
/* ------------------------------------------------------------------ */

export interface RoadFeature {
  id: string;
  kind: RoadFeatureKind;
  /** Spline id in Free Roam; '' for Endless deck features. */
  splineId: string;
  /** Arc length (m) where the footprint starts. */
  start: number;
  /** Rising side length (m). */
  ramp: number;
  /** Flat top / lip deck length (m; 0 allowed). */
  top: number;
  /** Descending/landing side length (m). */
  down: number;
  /** Signed peak lift (m); negative for dips. */
  height: number;
  /** Whoops only: crest count (3..5). Ignored by other kinds. */
  waves?: number;
  source?: 'free-roam' | 'endless';
}

export interface RoadFeatureSample {
  lift: number;
  grade: number;
  active: boolean;
}

export function featureFootprint(feature: {
  ramp: number;
  top: number;
  down: number;
}): number {
  const r = feature.ramp > 0 ? feature.ramp : 0;
  const t = feature.top > 0 ? feature.top : 0;
  const d = feature.down > 0 ? feature.down : 0;
  return r + t + d;
}

export function featureEnd(feature: { start: number; ramp: number; top: number; down: number }): number {
  return feature.start + featureFootprint(feature);
}

/**
 * Envelope lift at local offset `u` (0..ramp+top+down) into the footprint.
 * `waves > 0` selects the whoops pattern (crest train under the same
 * smootherstep envelope); otherwise ramp/top/down shape the lift.
 */
export function profileLift(
  height: number,
  ramp: number,
  top: number,
  down: number,
  u: number,
  waves = 0,
): number {
  const L = featureFootprint({ ramp, top, down });
  if (!(L > 0) || !(u > 0) || u >= L || !Number.isFinite(height)) return 0;
  if (waves > 0) {
    const x = u / L;
    return height * smootherstep(x) * (0.5 - 0.5 * Math.cos(Math.PI * 2 * waves * x));
  }
  const r = ramp > 0 ? ramp : 0;
  if (u < r) return height * smootherstep(u / r);
  const t = top > 0 ? top : 0;
  if (u < r + t) return height;
  const d = down > 0 ? down : 0;
  const x = d > 0 ? (u - r - t) / d : 1;
  return height * (1 - smootherstep(x));
}

/** Analytic d(lift)/ds (grade) at local offset `u`. */
export function profileGrade(
  height: number,
  ramp: number,
  top: number,
  down: number,
  u: number,
  waves = 0,
): number {
  const L = featureFootprint({ ramp, top, down });
  if (!(L > 0) || !(u > 0) || u >= L || !Number.isFinite(height)) return 0;
  if (waves > 0) {
    const x = u / L;
    const env = smootherstep(x);
    const envD = smootherstepDerivative(x) / L;
    const phase = Math.PI * 2 * waves * x;
    const wave = 0.5 - 0.5 * Math.cos(phase);
    const waveD = (Math.PI * waves * Math.sin(phase)) / L;
    return height * (envD * wave + env * waveD);
  }
  const r = ramp > 0 ? ramp : 0;
  if (u < r) {
    return r > 0 ? (height * smootherstepDerivative(u / r)) / r : 0;
  }
  const t = top > 0 ? top : 0;
  if (u < r + t) return 0;
  const d = down > 0 ? down : 0;
  const x = d > 0 ? (u - r - t) / d : 1;
  return d > 0 ? (-height * smootherstepDerivative(x)) / d : 0;
}

export function evaluateFeatureLift(feature: RoadFeature, s: number): number {
  return profileLift(
    feature.height,
    feature.ramp,
    feature.top,
    feature.down,
    s - feature.start,
    feature.waves ?? 0,
  );
}

export function evaluateFeatureGrade(feature: RoadFeature, s: number): number {
  return profileGrade(
    feature.height,
    feature.ramp,
    feature.top,
    feature.down,
    s - feature.start,
    feature.waves ?? 0,
  );
}

/** Evaluate lift + grade + active flag into `out` (or a fresh object). */
export function evaluateFeature(
  feature: RoadFeature,
  s: number,
  out?: RoadFeatureSample,
): RoadFeatureSample {
  const target = out ?? { lift: 0, grade: 0, active: false };
  const u = s - feature.start;
  const L = featureFootprint(feature);
  const active = u > 0 && u < L;
  target.active = active;
  target.lift = active
    ? profileLift(
        feature.height,
        feature.ramp,
        feature.top,
        feature.down,
        u,
        feature.waves ?? 0,
      )
    : 0;
  target.grade = active
    ? profileGrade(
        feature.height,
        feature.ramp,
        feature.top,
        feature.down,
        u,
        feature.waves ?? 0,
      )
    : 0;
  return target;
}

/** Summed lift of all `splineId` features at arc `s` (allocation-free). */
export function featureLift(
  catalog: readonly RoadFeature[],
  splineId: string,
  s: number,
): number {
  let sum = 0;
  for (let i = 0; i < catalog.length; i++) {
    const f = catalog[i];
    if (f.splineId !== splineId) continue;
    const u = s - f.start;
    const L = featureFootprint(f);
    if (u <= 0 || u >= L) continue;
    sum += profileLift(f.height, f.ramp, f.top, f.down, u, f.waves ?? 0);
  }
  return sum;
}

/** Summed grade of all `splineId` features at arc `s` (allocation-free). */
export function featureGrade(
  catalog: readonly RoadFeature[],
  splineId: string,
  s: number,
): number {
  let sum = 0;
  for (let i = 0; i < catalog.length; i++) {
    const f = catalog[i];
    if (f.splineId !== splineId) continue;
    const u = s - f.start;
    const L = featureFootprint(f);
    if (u <= 0 || u >= L) continue;
    sum += profileGrade(f.height, f.ramp, f.top, f.down, u, f.waves ?? 0);
  }
  return sum;
}

/** First feature on `splineId` whose footprint contains `s`, or null. */
export function activeFeatureAt(
  catalog: readonly RoadFeature[],
  splineId: string,
  s: number,
): RoadFeature | null {
  for (let i = 0; i < catalog.length; i++) {
    const f = catalog[i];
    if (f.splineId !== splineId) continue;
    const u = s - f.start;
    if (u > 0 && u < featureFootprint(f)) return f;
  }
  return null;
}

/** Combined lift/grade/active read for debug hooks (optional `out`). */
export function evaluateRoadCharacter(
  catalog: readonly RoadFeature[],
  splineId: string,
  s: number,
  out?: RoadFeatureSample,
): RoadFeatureSample {
  const target = out ?? { lift: 0, grade: 0, active: false };
  const feature = activeFeatureAt(catalog, splineId, s);
  target.active = feature !== null;
  target.lift = featureLift(catalog, splineId, s);
  target.grade = featureGrade(catalog, splineId, s);
  return target;
}

/**
 * Ballistic air distance at `topSpeedKph` launching from the maximum legal
 * approach grade: `v² sin(2θ) / g` with θ = atan(0.14). At 216 km/h ≈ 100 m.
 */
export function maxAirDistance(topSpeedKph: number): number {
  const kph = Number.isFinite(topSpeedKph) ? Math.max(0, topSpeedKph) : 0;
  const v = kph / 3.6;
  if (v <= 0) return 0;
  const theta = Math.atan(MAX_APPROACH_GRADE);
  return (v * v * Math.sin(2 * theta)) / BALLISTIC_GRAVITY;
}

/** Minimum landing-zone length: `maxAirDistance(topSpeed) * 1.4 + 25 m`. */
export function minLandingZoneLength(topSpeedKph: number): number {
  return maxAirDistance(topSpeedKph) * LANDING_ZONE_LENGTH_FACTOR + LANDING_ZONE_MARGIN_M;
}

/**
 * Pure authoring check for one feature. Returns human-readable violations
 * (empty array = valid) covering kind/shape limits, smootherstep endpoint
 * values/derivatives and the peak approach/landing grade caps.
 */
export function validateFeature(feature: RoadFeature): string[] {
  const errors: string[] = [];
  if (!ROAD_FEATURE_KINDS.includes(feature.kind)) {
    return [`unknown kind: ${String(feature.kind)}`];
  }
  const nums = [feature.start, feature.ramp, feature.top, feature.down, feature.height];
  for (let i = 0; i < nums.length; i++) {
    if (!Number.isFinite(nums[i])) return ['non-finite numeric field'];
  }
  const limits = ROAD_FEATURE_KIND_LIMITS[feature.kind];
  const L = featureFootprint(feature);
  if (!(L > 0)) errors.push('empty footprint');
  if (feature.height < limits.minHeight || feature.height > limits.maxHeight) {
    errors.push(`height ${feature.height} outside ${limits.minHeight}..${limits.maxHeight}`);
  }
  if (L < limits.minFootprintM || L > limits.maxFootprintM) {
    errors.push(`footprint ${L} outside ${limits.minFootprintM}..${limits.maxFootprintM}`);
  }
  if (feature.ramp < 0 || feature.top < 0 || feature.down < 0) {
    errors.push('negative segment length');
  }
  if (feature.kind === 'tabletop') {
    if (
      limits.minRampM !== undefined &&
      (feature.ramp < limits.minRampM || feature.ramp > (limits.maxRampM ?? Infinity))
    ) {
      errors.push(`ramp ${feature.ramp} outside ${limits.minRampM}..${limits.maxRampM}`);
    }
    if (limits.maxTopM !== undefined && feature.top > limits.maxTopM) {
      errors.push(`top ${feature.top} exceeds ${limits.maxTopM}`);
    }
    if (
      limits.minDownM !== undefined &&
      (feature.down < limits.minDownM || feature.down > (limits.maxDownM ?? Infinity))
    ) {
      errors.push(`down ${feature.down} outside ${limits.minDownM}..${limits.maxDownM}`);
    }
  } else if (feature.kind === 'whoops') {
    const waves = feature.waves ?? 4;
    if (!Number.isInteger(waves) || waves < WHOOPS_MIN_WAVES || waves > WHOOPS_MAX_WAVES) {
      errors.push(`whoops waves ${waves} outside ${WHOOPS_MIN_WAVES}..${WHOOPS_MAX_WAVES}`);
    } else {
      const wavelength = L / waves;
      if (wavelength < WHOOPS_WAVELENGTH_MIN_M || wavelength > WHOOPS_WAVELENGTH_MAX_M) {
        errors.push(
          `whoops wavelength ${wavelength.toFixed(1)} outside ${WHOOPS_WAVELENGTH_MIN_M}..${WHOOPS_WAVELENGTH_MAX_M}`,
        );
      }
    }
    if (!(feature.ramp > 0 && feature.down > 0)) {
      errors.push('whoops footprint needs ramp > 0 and down > 0');
    }
  } else if (!(feature.ramp > 0 && feature.down > 0)) {
    errors.push('ramp and down must be > 0');
  }

  if (L > 0) {
    const eps = 1e-4;
    if (Math.abs(evaluateFeatureLift(feature, feature.start)) > 1e-6) {
      errors.push('start lift is not zero');
    }
    if (Math.abs(evaluateFeatureLift(feature, feature.start + L)) > 1e-6) {
      errors.push('end lift is not zero');
    }
    if (Math.abs(evaluateFeatureGrade(feature, feature.start + eps)) > 2e-3) {
      errors.push('start derivative is not zero');
    }
    if (Math.abs(evaluateFeatureGrade(feature, feature.start + L - eps)) > 2e-3) {
      errors.push('end derivative is not zero');
    }
    let maxUp = 0;
    let maxDown = 0;
    const samples = 512;
    for (let i = 0; i <= samples; i++) {
      const s = feature.start + (L * i) / samples;
      const g = evaluateFeatureGrade(feature, s);
      if (g > maxUp) maxUp = g;
      if (-g > maxDown) maxDown = -g;
    }
    if (maxUp > MAX_APPROACH_GRADE + 1e-4) {
      errors.push(`peak approach grade ${maxUp.toFixed(4)} exceeds ${MAX_APPROACH_GRADE}`);
    }
    const jumpKind = feature.kind === 'crest' || feature.kind === 'tabletop';
    const downCap = jumpKind ? MAX_LANDING_DOWNSLOPE : MAX_APPROACH_GRADE;
    if (maxDown > downCap + 1e-4) {
      errors.push(`descent grade ${maxDown.toFixed(4)} exceeds ${downCap}`);
    }
  }
  return errors;
}

/* ------------------------------------------------------------------ */
/* Free Roam catalog skeleton (RC-02 authors the real features)        */
/* ------------------------------------------------------------------ */

export const ROAD_CATALOG_VERSION = 1;

/**
 * Free Roam authored catalog (RC-02). Authored constants only; deterministic.
 * Arcs are chosen on long straights/sweepers clear of junction mouths (>=120 m)
 * and the highway bridge span (>=80 m). Runtime evaluation also suppresses lift
 * inside junction mouths / bridge clearance as a safety net.
 */
export const ROAD_CATALOG: readonly RoadFeature[] = Object.freeze([
  // Highway (closed oval loop, 12682 m, junction mouths at ~123/473/6058/8424/9593/10559):
  // 2 tabletop jumps + crest + dip + whoops + roller. All arcs >= 120 m from every
  // junction mouth and >= 80 m from the bridge span (bridge arc ~2300..4270).
  { id: 'hw-tabletop-a', kind: 'tabletop', splineId: 'highway', start: 700, ramp: 42, top: 8, down: 58, height: 3.0 },
  { id: 'hw-crest-a', kind: 'crest', splineId: 'highway', start: 1450, ramp: 28, top: 0, down: 32, height: 2.0 },
  { id: 'hw-dip-a', kind: 'dip', splineId: 'highway', start: 1760, ramp: 30, top: 0, down: 30, height: -1.1 },
  { id: 'hw-whoops-a', kind: 'whoops', splineId: 'highway', start: 1950, ramp: 40, top: 0, down: 40, height: 0.8, waves: 4 },
  { id: 'hw-tabletop-b', kind: 'tabletop', splineId: 'highway', start: 4520, ramp: 43, top: 8, down: 55, height: 3.2 },
  { id: 'hw-roller-a', kind: 'roller', splineId: 'highway', start: 5280, ramp: 45, top: 0, down: 45, height: 0.8 },

  // connector-origin (straight north leg, 2003 m): tabletop jump mid-straight +
  // dip + roller pair, >= 150 m clear of both junction mouths (trim ends).
  { id: 'cx-tabletop-a', kind: 'tabletop', splineId: 'connector-origin', start: 880, ramp: 42, top: 8, down: 58, height: 3.0 },
  { id: 'cx-dip-a', kind: 'dip', splineId: 'connector-origin', start: 1380, ramp: 30, top: 0, down: 30, height: -1.1 },
  { id: 'cx-roller-a', kind: 'roller', splineId: 'connector-origin', start: 1560, ramp: 45, top: 0, down: 45, height: 0.8 },

  // Mountain (closed switchback loop, 5658 m, junction mouths at ~880/2724/4296):
  // crest jump on the straightest high segment + 2 crests + whoops; arcs chosen
  // from the curvature profile (kappa < 0.0022 over footprint + landing run-out)
  // and >= 120 m clear of junction mouths.
  { id: 'mt-crest-a', kind: 'crest', splineId: 'mountain', start: 2222, ramp: 28, top: 0, down: 32, height: 2.0 },
  { id: 'mt-whoops-a', kind: 'whoops', splineId: 'mountain', start: 1640, ramp: 40, top: 0, down: 40, height: 0.8, waves: 4 },
  { id: 'mt-crest-b', kind: 'crest', splineId: 'mountain', start: 3505, ramp: 28, top: 0, down: 32, height: 1.8 },
  { id: 'mt-crest-c', kind: 'crest', splineId: 'mountain', start: 5320, ramp: 26, top: 0, down: 34, height: 1.6 },

  // Valley (closed loop, 3797 m, junction mouths at ~1300/2742/3644): 2 whoops +
  // roller + dip; no big jump (narrow/twisty), all >= 120 m clear of junctions.
  { id: 'vy-whoops-a', kind: 'whoops', splineId: 'valley', start: 350, ramp: 40, top: 0, down: 40, height: 0.8, waves: 4 },
  { id: 'vy-roller-a', kind: 'roller', splineId: 'valley', start: 610, ramp: 40, top: 0, down: 40, height: 0.8 },
  { id: 'vy-whoops-b', kind: 'whoops', splineId: 'valley', start: 1500, ramp: 40, top: 0, down: 40, height: 0.7, waves: 4 },
  { id: 'vy-dip-a', kind: 'dip', splineId: 'valley', start: 2320, ramp: 30, top: 0, down: 30, height: -1.0 },

  // Town and the remaining connectors stay calm (no features).
]);

/* ------------------------------------------------------------------ */
/* Endless feature deck skeleton (RC-03 authors the seeded features)   */
/* ------------------------------------------------------------------ */

export const ENDLESS_DECK_VERSION = 1;
export const ENDLESS_DECK_SEED = 0x5eed1a7e;
export const ENDLESS_DECK_PERIOD_M = 1600;
export const ENDLESS_DECK_BRIDGE_PHASE_M = 760;
export const ENDLESS_DECK_BRIDGE_SPAN_M = 680;
/** Free window each cycle after the bridge span: [1440, 2360] rel. cycle. */
export const ENDLESS_DECK_FREE_WINDOW_START_M = 1440;
export const ENDLESS_DECK_FREE_WINDOW_END_M = 2360;
export const ENDLESS_DECK_EDGE_MARGIN_M = 80;
/** Slot 0 only: gentle roller at ~420 m (first 900 m stays calm). */
export const ENDLESS_DECK_FIRST_FEATURE_S = 420;
export const ENDLESS_DECK_GENTLE_UNTIL_M = 900;
/** Slot A (jump-grade) and optional Slot B (character) offsets+jitter. */
export const ENDLESS_DECK_SLOT_A_OFFSET_M = 1540;
export const ENDLESS_DECK_SLOT_B_OFFSET_M = 1960;
export const ENDLESS_DECK_SLOT_JITTER_M = 60;

export const ENDLESS_DECK = Object.freeze({
  version: ENDLESS_DECK_VERSION,
  seed: ENDLESS_DECK_SEED,
  periodM: ENDLESS_DECK_PERIOD_M,
  bridgePhaseM: ENDLESS_DECK_BRIDGE_PHASE_M,
  bridgeSpanM: ENDLESS_DECK_BRIDGE_SPAN_M,
  freeWindowStartM: ENDLESS_DECK_FREE_WINDOW_START_M,
  freeWindowEndM: ENDLESS_DECK_FREE_WINDOW_END_M,
  edgeMarginM: ENDLESS_DECK_EDGE_MARGIN_M,
  firstFeatureS: ENDLESS_DECK_FIRST_FEATURE_S,
  gentleUntilM: ENDLESS_DECK_GENTLE_UNTIL_M,
  slotAOffsetM: ENDLESS_DECK_SLOT_A_OFFSET_M,
  slotBOffsetM: ENDLESS_DECK_SLOT_B_OFFSET_M,
  slotJitterM: ENDLESS_DECK_SLOT_JITTER_M,
});

const EMPTY_FEATURES: readonly RoadFeature[] = Object.freeze([]);

export interface EndlessDeckWindow {
  s: number;
  cycle: number;
  cycleStart: number;
  cycleEnd: number;
  freeWindowStart: number;
  freeWindowEnd: number;
  /** True while inside the gentle intro (s < 900 m). */
  gentle: boolean;
  /** Deterministic nominal slot start arcs for this cycle. */
  slotAArc: number;
  slotBArc: number;
  /** Authored deck features in this cycle (EMPTY until RC-03). */
  features: readonly RoadFeature[];
}

function mix32(h: number): number {
  let x = h >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x7feb352d) >>> 0;
  x = Math.imul(x ^ (x >>> 15), 0x846ca68b) >>> 0;
  return (x ^ (x >>> 16)) >>> 0;
}

/** Deterministic 0..1 deck hash for a cycle/slot (fixed seed). */
export function endlessDeckNoise(cycle: number, slot: number): number {
  const c = Math.trunc(Number.isFinite(cycle) ? cycle : 0);
  const s = Math.trunc(Number.isFinite(slot) ? slot : 0);
  const h = mix32(
    (ENDLESS_DECK_SEED ^ Math.imul(c + 1, 0x9e3779b1) ^ Math.imul(s + 1, 0x85ebca6b)) >>> 0,
  );
  return h / 4294967296;
}

/** Deterministic slot jitter in [0, 60) metres. */
export function endlessSlotJitter(cycle: number, slot: 0 | 1): number {
  return endlessDeckNoise(cycle, slot) * ENDLESS_DECK_SLOT_JITTER_M;
}

/**
 * Pure Endless feature-deck window for arc `s`. RC-01 skeleton: computes the
 * deterministic cycle/free-window/slot positions, with no authored features
 * (and therefore zero lift/grade) until RC-03 fills the deck.
 */
export function endlessDeckWindow(s: number): EndlessDeckWindow {
  const safeS = Number.isFinite(s) ? s : 0;
  const cycle = Math.floor(safeS / ENDLESS_DECK_PERIOD_M);
  const cycleStart = cycle * ENDLESS_DECK_PERIOD_M;
  return {
    s: safeS,
    cycle,
    cycleStart,
    cycleEnd: cycleStart + ENDLESS_DECK_PERIOD_M,
    freeWindowStart: cycleStart + ENDLESS_DECK_FREE_WINDOW_START_M,
    freeWindowEnd: cycleStart + ENDLESS_DECK_FREE_WINDOW_END_M,
    gentle: safeS < ENDLESS_DECK_GENTLE_UNTIL_M,
    slotAArc: cycleStart + ENDLESS_DECK_SLOT_A_OFFSET_M + endlessSlotJitter(cycle, 0),
    slotBArc: cycleStart + ENDLESS_DECK_SLOT_B_OFFSET_M + endlessSlotJitter(cycle, 1),
    features: EMPTY_FEATURES,
  };
}

/** Skeleton Endless lift (0 until RC-03 authors the seeded deck). */
export function endlessFeatureLift(s: number): number {
  void s;
  return 0;
}

/** Skeleton Endless grade (0 until RC-03 authors the seeded deck). */
export function endlessFeatureGrade(s: number): number {
  void s;
  return 0;
}

/* ------------------------------------------------------------------ */
/* Stable hashes                                                       */
/* ------------------------------------------------------------------ */

/** Stable 16-hex-char FNV-1a digest over a canonical string. */
export function hashString(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i) & 0xff;
    h = Math.imul(h, 0x01000193);
  }
  let g = 0x9e3779b9;
  for (let i = text.length - 1; i >= 0; i--) {
    g ^= text.charCodeAt(i) & 0xff;
    g = Math.imul(g, 0x85ebca6b);
  }
  return `${(h >>> 0).toString(16).padStart(8, '0')}${(g >>> 0).toString(16).padStart(8, '0')}`;
}

function canonicalNumber(n: number): string {
  if (!Number.isFinite(n)) return 'NaN';
  const v = Math.abs(n) < 1e-12 ? 0 : n;
  return String(v);
}

/** Canonical feature serialization used for hashing (field order fixed). */
export function canonicalFeatureString(feature: RoadFeature): string {
  return [
    feature.id,
    feature.kind,
    feature.splineId,
    canonicalNumber(feature.start),
    canonicalNumber(feature.ramp),
    canonicalNumber(feature.top),
    canonicalNumber(feature.down),
    canonicalNumber(feature.height),
    canonicalNumber(feature.waves ?? 0),
    feature.source ?? '',
  ].join('|');
}

/** Stable hash of the Free Roam catalog (version + ordered features). */
export function roadCatalogHash(catalog: readonly RoadFeature[] = ROAD_CATALOG): string {
  let text = `v${ROAD_CATALOG_VERSION};`;
  for (let i = 0; i < catalog.length; i++) {
    text += canonicalFeatureString(catalog[i]);
    text += ';';
  }
  return hashString(text);
}

/** Stable hash of the Endless deck constants/version. */
export function endlessDeckHash(): string {
  const text = [
    `v${ENDLESS_DECK_VERSION}`,
    `seed=${ENDLESS_DECK_SEED}`,
    `period=${ENDLESS_DECK_PERIOD_M}`,
    `bridgePhase=${ENDLESS_DECK_BRIDGE_PHASE_M}`,
    `bridgeSpan=${ENDLESS_DECK_BRIDGE_SPAN_M}`,
    `freeWindow=${ENDLESS_DECK_FREE_WINDOW_START_M}..${ENDLESS_DECK_FREE_WINDOW_END_M}`,
    `edgeMargin=${ENDLESS_DECK_EDGE_MARGIN_M}`,
    `first=${ENDLESS_DECK_FIRST_FEATURE_S}`,
    `gentleUntil=${ENDLESS_DECK_GENTLE_UNTIL_M}`,
    `slotA=${ENDLESS_DECK_SLOT_A_OFFSET_M}`,
    `slotB=${ENDLESS_DECK_SLOT_B_OFFSET_M}`,
    `jitter=${ENDLESS_DECK_SLOT_JITTER_M}`,
  ].join('|');
  return hashString(text);
}
