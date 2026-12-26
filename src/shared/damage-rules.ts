/**
 * Pure damage rules shared by the client, QA probes and the multiplayer
 * Worker. No three.js / DOM imports.
 */

export type DamageStage = 'healthy' | 'light' | 'moderate' | 'heavy' | 'critical' | 'wrecked';

export type ImpactDirection = 'front' | 'front-corner' | 'side' | 'rear' | 'rear-corner';

export type DamageColliderKind =
  | 'traffic'
  | 'tree'
  | 'rock'
  | 'building'
  | 'pole'
  | 'guardrail'
  | 'rail'
  | 'wall'
  | 'bench'
  | 'bale'
  | 'animal'
  | 'boundary';

export const DAMAGE_RULES = {
  /** Impacts below this closing speed (m/s) do no HP damage (cosmetic only). */
  minClosingSpeed: 3.0,
  /**
   * ΔHP = k * closingSpeed^exponent * massFactor * dirFactor * kindFactor.
   * Tuned by qa:damage against the target brackets (15 km/h wall ~2.5 HP,
   * 50 km/h ~15 HP, 100 km/h ~42 HP). v0.6.0 lowered k from 0.48 to 0.29
   * after playtest feedback: impacts still escalate with speed and stage but
   * a full-health car survives roughly two hard hits instead of one.
   */
  k: 0.29,
  exponent: 1.5,
  massExponent: 0.6,
  massFactorMin: 0.35,
  massFactorMax: 2.5,
  /** Fraction thresholds (hp / maxHp). */
  criticalThreshold: 0.25,
  heavyThreshold: 0.5,
  moderateThreshold: 0.75,
  /** HP/s leak at critical while moving at >= 100 km/h. */
  criticalLeakPerSec: 1.5,
  /** Extra wear only when already heavy/critical. */
  redlineWearPerSec: 0.4,
  offroadWearPerSec: 0.3,
  wearCapPerSec: 0.6,
  redlineRpmFraction: 0.92,
  offroadMinSpeedKph: 15,
} as const;

const DIR_FACTORS: Readonly<Record<ImpactDirection, number>> = {
  front: 1.0,
  'front-corner': 1.1,
  side: 1.15,
  rear: 0.85,
  'rear-corner': 0.95,
};

const KIND_FACTORS: Readonly<Record<DamageColliderKind, number>> = {
  traffic: 1.0,
  building: 1.3,
  rock: 1.1,
  tree: 0.9,
  pole: 0.7,
  guardrail: 0.8,
  rail: 0.8,
  wall: 1.0,
  bench: 0.6,
  bale: 0.25,
  animal: 0.35,
  boundary: 1.0,
};

export interface ImpactDamageInput {
  /** Closing speed along the contact normal, m/s (non-negative). */
  closingSpeed: number;
  ownMass: number;
  /** Other body's mass; for static obstacles pass ownMass. */
  otherMass: number;
  colliderKind: DamageColliderKind;
  direction: ImpactDirection;
  /** True while respawn/restart invulnerability is active. */
  invulnerable?: boolean;
}

export interface ImpactDamageResult {
  /** Positive HP lost (0 when ignored). */
  hpLoss: number;
  ignored: boolean;
  reason: 'invulnerable' | 'slow' | 'none';
}

export function dirFactorFor(direction: ImpactDirection): number {
  return DIR_FACTORS[direction];
}

export function kindFactorFor(kind: DamageColliderKind): number {
  return KIND_FACTORS[kind] ?? 1;
}

export function clampNum(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Classify a contact by where it lands in the car's local frame. */
export function directionFromLocalContact(localX: number, localZ: number, halfLength: number, halfWidth: number): ImpactDirection {
  const zAbs = Math.abs(localZ);
  const xAbs = Math.abs(localX);
  if (zAbs > halfWidth && xAbs > halfLength * 0.55) {
    return localZ >= 0 ? 'front-corner' : 'rear-corner';
  }
  if (zAbs > halfWidth) {
    return localZ >= 0 ? 'front' : 'rear';
  }
  return 'side';
}

export function computeImpactDamage(input: ImpactDamageInput): ImpactDamageResult {
  if (input.invulnerable) return { hpLoss: 0, ignored: true, reason: 'invulnerable' };
  const v = Number.isFinite(input.closingSpeed) ? Math.max(0, input.closingSpeed) : 0;
  if (v < DAMAGE_RULES.minClosingSpeed) {
    return { hpLoss: 0, ignored: true, reason: 'slow' };
  }
  const own = Number.isFinite(input.ownMass) && input.ownMass > 0 ? input.ownMass : 1;
  const other = Number.isFinite(input.otherMass) && input.otherMass > 0 ? input.otherMass : own;
  const massFactor = clampNum(
    Math.pow(other / own, DAMAGE_RULES.massExponent),
    DAMAGE_RULES.massFactorMin,
    DAMAGE_RULES.massFactorMax,
  );
  const dir = dirFactorFor(input.direction);
  const kind = kindFactorFor(input.colliderKind);
  const hpLoss = DAMAGE_RULES.k * Math.pow(v, DAMAGE_RULES.exponent) * massFactor * dir * kind;
  return { hpLoss, ignored: false, reason: 'none' };
}

export function stageFor(hp: number, maxHp: number): DamageStage {
  if (!(maxHp > 0) || !Number.isFinite(hp)) return 'wrecked';
  if (hp <= 0) return 'wrecked';
  const frac = hp / maxHp;
  if (frac >= 1) return 'healthy';
  if (frac >= 0.75) return 'light';
  if (frac >= 0.5) return 'moderate';
  if (frac >= 0.25) return 'heavy';
  return 'critical';
}

export interface StageEffects {
  /** Multiplier on engine acceleration/power. */
  power: number;
  /** Multiplier on top speed. */
  topSpeed: number;
  /** Multiplier on brake acceleration. */
  brake: number;
  /** Steering pull magnitude in radians (sign chosen by damage side). */
  steerPull: number;
  /** Critical leak HP/s at full speed (0 when not critical). */
  leakBase: number;
}

const STAGE_EFFECTS: Readonly<Record<DamageStage, StageEffects>> = {
  healthy: { power: 1, topSpeed: 1, brake: 1, steerPull: 0, leakBase: 0 },
  light: { power: 0.96, topSpeed: 1, brake: 1, steerPull: 0, leakBase: 0 },
  moderate: { power: 0.88, topSpeed: 1, brake: 0.92, steerPull: 0.025, leakBase: 0 },
  heavy: { power: 0.75, topSpeed: 0.88, brake: 0.85, steerPull: 0.035, leakBase: 0 },
  critical: { power: 0.6, topSpeed: 0.75, brake: 0.85, steerPull: 0.045, leakBase: 1.5 },
  wrecked: { power: 0, topSpeed: 0, brake: 0, steerPull: 0, leakBase: 0 },
};

export function stageEffects(stage: DamageStage): StageEffects {
  return STAGE_EFFECTS[stage];
}

/** Normalized cosmetic damage 0..1 (0 fresh, 1 wrecked). */
export function damageFraction(hp: number, maxHp: number): number {
  if (!(maxHp > 0)) return 1;
  return clampNum(1 - hp / maxHp, 0, 1);
}

/**
 * Critical-state damage over time in HP/s (positive drains HP). Moving at
 * >= 100 km/h gives the full 1.5 HP/s; slower movement scales down to 0.75;
 * stationary cars do not leak.
 */
export function leakRate(hp: number, maxHp: number, speedKph: number, leakMultiplier = 1): number {
  if (stageFor(hp, maxHp) !== 'critical') return 0;
  if (!(speedKph > 0.5)) return 0;
  const speedFactor = clampNum(speedKph / 100, 0, 1);
  return DAMAGE_RULES.criticalLeakPerSec * (0.5 + 0.5 * speedFactor) * Math.max(0, leakMultiplier);
}

/**
 * Extra wear from sustained redline/boost abuse and heavy off-road pounding.
 * Only applies once the car is already heavy or critical, so a healthy car on
 * tarmac never loses HP passively.
 */
export function wearRate(
  hp: number,
  maxHp: number,
  rpmNorm: number,
  throttle: number,
  boosting: boolean,
  onAsphalt: boolean,
  speedKph: number,
): number {
  const stage = stageFor(hp, maxHp);
  if (stage !== 'heavy' && stage !== 'critical') return 0;
  let rate = 0;
  if ((rpmNorm >= DAMAGE_RULES.redlineRpmFraction && throttle > 0.5) || boosting) {
    rate += DAMAGE_RULES.redlineWearPerSec;
  }
  if (!onAsphalt && speedKph > DAMAGE_RULES.offroadMinSpeedKph) {
    rate += DAMAGE_RULES.offroadWearPerSec;
  }
  return Math.min(rate, DAMAGE_RULES.wearCapPerSec);
}

/** Convenience helper used by QA to verify target brackets. */
export function stageSummary(hp: number, maxHp: number): { stage: DamageStage; frac: number } {
  return { stage: stageFor(hp, maxHp), frac: maxHp > 0 ? hp / maxHp : 0 };
}
