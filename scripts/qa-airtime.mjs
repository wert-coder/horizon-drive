// Road-character contract + airtime physics (RC-01).
//
// Part 1 (pure, Node): feature vocabulary, authoring limits, smootherstep
// envelope, landing scrub / chip damage / compression rules, landing-zone
// helpers, catalog + Endless deck skeleton determinism and pinned hashes.
// Part 2 (browser): synthetic-profile physics probes through
// `__HD__.setAirtimeProfile` / `__HD__.airtimeDebug` — vertical state machine
// (grounded -> launchPending -> airborne -> landing -> grounded), one
// landing per jump, no chatter, §2 air bands at ~160 / ~215 km/h, no air at
// low speed / roller / dip, boost gating in air, hard-drop chip damage with
// 15% floor, invulnerability suppression and teleport/respawn reset.
//
//   npm run preview
//   node scripts/qa-airtime.mjs [url]
import { chromium } from 'playwright-core';
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const QA_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
import {
  AIR_PHYSICS,
  AIR_STATES,
  AIR_TOAST_MIN_TIME,
  BALLISTIC_GRAVITY,
  BRIDGE_CLEARANCE_M,
  ENDLESS_CREST_LANDING_M,
  ENDLESS_DECK,
  ENDLESS_DECK_BRIDGE_PHASE_M,
  ENDLESS_DECK_BRIDGE_SPAN_M,
  ENDLESS_DECK_CACHE_CYCLES,
  ENDLESS_DECK_EDGE_MARGIN_M,
  ENDLESS_DECK_FIRST_FEATURE_S,
  ENDLESS_DECK_FREE_WINDOW_END_M,
  ENDLESS_DECK_FREE_WINDOW_START_M,
  ENDLESS_DECK_GENTLE_UNTIL_M,
  ENDLESS_DECK_HASH_CYCLES,
  ENDLESS_DECK_PERIOD_M,
  ENDLESS_DECK_SEED,
  ENDLESS_DECK_SLOT_A_OFFSET_M,
  ENDLESS_DECK_SLOT_B_OFFSET_M,
  ENDLESS_DECK_SLOT_JITTER_M,
  ENDLESS_DECK_VERSION,
  ENDLESS_TABLETOP_LANDING_M,
  JUMP_MIN_AIR_TIME,
  JUNCTION_CLEARANCE_M,
  LANDING_CHIP_FLOOR_HP_FRAC,
  LANDING_CHIP_MAX_HP_ABS,
  LANDING_CHIP_MAX_HP_FRAC,
  LANDING_CHIP_VY,
  LANDING_COMPRESSION_MAX_VY,
  LANDING_SCRUB_GAIN,
  LANDING_SCRUB_MAX,
  LANDING_SCRUB_START_VY,
  LANDING_STATE_HOLD,
  LANDING_VY_DAMPING,
  LANDING_ZONE_LENGTH_FACTOR,
  LANDING_ZONE_MARGIN_M,
  LANDING_ZONE_MAX_CURVATURE,
  LAND_GAP,
  LAUNCH_GAP,
  LAUNCH_GAP_HARD,
  LAUNCH_HOLD,
  MAX_APPROACH_GRADE,
  MAX_LANDING_DOWNSLOPE,
  ROAD_CATALOG,
  ROAD_CATALOG_VERSION,
  ROAD_CHARACTER_LIMITS,
  ROAD_FEATURE_KINDS,
  ROAD_FEATURE_KIND_LIMITS,
  SPRINT_FIRST_GATE_AHEAD,
  SPRINT_GATE_CLEARANCE_M,
  TABLETOP_MAX_CURVATURE,
  TOWN_ROLLER_MAX_HEIGHT_M,
  WHOOPS_MAX_WAVES,
  WHOOPS_MIN_WAVES,
  WHOOPS_WAVELENGTH_MAX_M,
  WHOOPS_WAVELENGTH_MIN_M,
  activeFeatureAt,
  airToastText,
  buildEndlessCycleFeatures,
  canonicalFeatureString,
  endlessDeck,
  endlessDeckHash,
  endlessDeckNoise,
  endlessDeckWindow,
  endlessFeatureGrade,
  endlessFeatureLandingM,
  endlessFeatureLift,
  endlessRoadCurvature,
  endlessSlotAFeature,
  endlessSlotBFeature,
  endlessSlotJitter,
  endlessStraightness,
  evaluateFeature,
  evaluateFeatureGrade,
  evaluateFeatureLift,
  evaluateRoadCharacter,
  featureEnd,
  featureFootprint,
  featureGrade,
  featureLift,
  hashString,
  landingChipDamage,
  landingCompression,
  landingScrub,
  maxAirDistance,
  minLandingZoneLength,
  profileGrade,
  profileLift,
  roadCatalogHash,
  smootherstep,
  smootherstepDerivative,
  smootherstepSecondDerivative,
  validateFeature,
} from '../src/shared/road-character.ts';
import {
  colliderVerticalSpan,
  verticalSpansOverlap,
} from '../src/shared/collision.ts';

const url = process.argv[2] ?? 'http://127.0.0.1:4173/';

const checks = [];
function check(name, ok, detail = '') {
  checks.push({ name, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
}
const near = (a, b, eps = 1e-6) => Number.isFinite(a) && Math.abs(a - b) <= eps;
const r = (v, d = 4) => Number(v.toFixed(d));
const EPISODE = '(?:grounded>airborne|grounded>launchPending,launchPending>airborne),airborne>landing,landing>grounded';
const seqRe = new RegExp(`^${EPISODE}(?:,${EPISODE})*$`);

/* ------------------------------------------------------------------ */
/* QA synthetic profiles (all legal catalog shapes except the cliff)   */
/* ------------------------------------------------------------------ */
const QA_CREST = { id: 'qa-crest', kind: 'crest', splineId: 'qa-airtime', start: 60, ramp: 28, top: 0, down: 32, height: 2 };
const QA_CREST_C = { id: 'qa-crest-c', kind: 'crest', splineId: 'qa-airtime', start: 60, ramp: 26, top: 0, down: 34, height: 1.8 };
const QA_TABLETOP = { id: 'qa-tabletop', kind: 'tabletop', splineId: 'qa-airtime', start: 60, ramp: 43, top: 8, down: 55, height: 3.2 };
const QA_ROLLER = { id: 'qa-roller', kind: 'roller', splineId: 'qa-airtime', start: 60, ramp: 45, top: 0, down: 45, height: 0.9 };
const QA_DIP = { id: 'qa-dip', kind: 'dip', splineId: 'qa-airtime', start: 60, ramp: 30, top: 0, down: 30, height: -1.2 };
const QA_WHOOPS = { id: 'qa-whoops', kind: 'whoops', splineId: 'qa-airtime', start: 60, ramp: 40, top: 0, down: 40, height: 0.8, waves: 4 };
// Steepest legal ramps (peak approach grade ~14%) for the standstill climb.
const QA_CREEP_CREST = { id: 'qa-creep-crest', kind: 'crest', splineId: 'qa-airtime', start: 40, ramp: 26.8, top: 0, down: 33.2, height: 2 };
const QA_CREEP_TT = { id: 'qa-creep-tt', kind: 'tabletop', splineId: 'qa-airtime', start: 40, ramp: 30, top: 0, down: 55, height: 2.2 };
// Out-of-catalog stress drop for hard-landing rules (not in any catalog).
const QA_CLIFF = { id: 'qa-cliff', kind: 'dip', splineId: 'qa-airtime', start: 20, ramp: 3, top: 0, down: 200, height: -20 };

/* ------------------------------------------------------------------ */
/* Part 1 — pure contract checks                                       */
/* ------------------------------------------------------------------ */
{
  const consts = {
    LAUNCH_GAP: 0.2,
    LAUNCH_HOLD: 0.04,
    LAUNCH_GAP_HARD: 0.34,
    LAND_GAP: 0.06,
    LANDING_STATE_HOLD: 0.1,
    JUMP_MIN_AIR_TIME: 0.25,
    LANDING_VY_DAMPING: 0.1,
    LANDING_SCRUB_START_VY: 3.5,
    LANDING_SCRUB_GAIN: 0.006,
    LANDING_SCRUB_MAX: 0.035,
    LANDING_CHIP_VY: 14.5,
    LANDING_CHIP_MAX_HP_FRAC: 0.03,
    LANDING_CHIP_MAX_HP_ABS: 4,
    LANDING_CHIP_FLOOR_HP_FRAC: 0.15,
    LANDING_COMPRESSION_MAX_VY: 14,
    BALLISTIC_GRAVITY: 9.81,
  };
  const got = {
    LAUNCH_GAP,
    LAUNCH_HOLD,
    LAUNCH_GAP_HARD,
    LAND_GAP,
    LANDING_STATE_HOLD,
    JUMP_MIN_AIR_TIME,
    LANDING_VY_DAMPING,
    LANDING_SCRUB_START_VY,
    LANDING_SCRUB_GAIN,
    LANDING_SCRUB_MAX,
    LANDING_CHIP_VY,
    LANDING_CHIP_MAX_HP_FRAC,
    LANDING_CHIP_MAX_HP_ABS,
    LANDING_CHIP_FLOOR_HP_FRAC,
    LANDING_COMPRESSION_MAX_VY,
    BALLISTIC_GRAVITY,
  };
  const bad = Object.keys(consts).filter((k) => got[k] !== consts[k]);
  check('air / landing constants match plan §3', bad.length === 0, bad.join(',') || 'all 16 exact');
  const mirrored =
    Object.isFrozen(AIR_PHYSICS) &&
    AIR_PHYSICS.launchGap === LAUNCH_GAP &&
    AIR_PHYSICS.launchHold === LAUNCH_HOLD &&
    AIR_PHYSICS.launchGapHard === LAUNCH_GAP_HARD &&
    AIR_PHYSICS.landGap === LAND_GAP &&
    AIR_PHYSICS.landingStateHold === LANDING_STATE_HOLD &&
    AIR_PHYSICS.jumpMinAirTime === JUMP_MIN_AIR_TIME &&
    AIR_PHYSICS.landingVyDamping === LANDING_VY_DAMPING &&
    AIR_PHYSICS.landingScrubStartVy === LANDING_SCRUB_START_VY &&
    AIR_PHYSICS.landingScrubGain === LANDING_SCRUB_GAIN &&
    AIR_PHYSICS.landingScrubMax === LANDING_SCRUB_MAX &&
    AIR_PHYSICS.landingChipVy === LANDING_CHIP_VY &&
    AIR_PHYSICS.landingChipMaxHpFrac === LANDING_CHIP_MAX_HP_FRAC &&
    AIR_PHYSICS.landingChipMaxHpAbs === LANDING_CHIP_MAX_HP_ABS &&
    AIR_PHYSICS.landingChipFloorHpFrac === LANDING_CHIP_FLOOR_HP_FRAC &&
    AIR_PHYSICS.landingCompressionMaxVy === LANDING_COMPRESSION_MAX_VY;
  check('AIR_PHYSICS frozen mirror + state list', mirrored && Object.isFrozen(AIR_STATES) && AIR_STATES.join(',') === 'grounded,launchPending,airborne,landing', AIR_STATES.join(','));
  check(
    'feature kinds match plan §2 vocabulary',
    Object.isFrozen(ROAD_FEATURE_KINDS) && ROAD_FEATURE_KINDS.join(',') === 'roller,dip,crest,tabletop,whoops,grade',
    ROAD_FEATURE_KINDS.join(','),
  );
}

{
  const ok =
    MAX_APPROACH_GRADE === 0.14 &&
    MAX_LANDING_DOWNSLOPE === 0.12 &&
    LANDING_ZONE_MAX_CURVATURE === 0.0022 &&
    TABLETOP_MAX_CURVATURE === 0.0015 &&
    LANDING_ZONE_LENGTH_FACTOR === 1.4 &&
    LANDING_ZONE_MARGIN_M === 25 &&
    JUNCTION_CLEARANCE_M === 120 &&
    BRIDGE_CLEARANCE_M === 80 &&
    SPRINT_GATE_CLEARANCE_M === 45 &&
    TOWN_ROLLER_MAX_HEIGHT_M === 0.5 &&
    WHOOPS_MIN_WAVES === 3 &&
    WHOOPS_MAX_WAVES === 5 &&
    WHOOPS_WAVELENGTH_MIN_M === 14 &&
    WHOOPS_WAVELENGTH_MAX_M === 22 &&
    Object.isFrozen(ROAD_CHARACTER_LIMITS) &&
    Object.isFrozen(ROAD_FEATURE_KIND_LIMITS) &&
    ROAD_CHARACTER_LIMITS.maxApproachGrade === MAX_APPROACH_GRADE &&
    ROAD_CHARACTER_LIMITS.maxLandingDownslope === MAX_LANDING_DOWNSLOPE &&
    ROAD_CHARACTER_LIMITS.whoopsWavelengthMinM === WHOOPS_WAVELENGTH_MIN_M &&
    ROAD_CHARACTER_LIMITS.townRollerMaxHeightM === TOWN_ROLLER_MAX_HEIGHT_M;
  check('authoring limits match plan §2', ok, '14% approach · 12% landing · wave 14–22 m');
}

{
  const vals = [
    [0, 0],
    [1, 1],
    [0.5, 0.5],
    [0.25, 0.103515625],
    [0.75, 0.896484375],
  ];
  const sym = [0.1, 0.3, 0.4, 0.5, 0.6, 0.9].every((t) => near(smootherstep(t) + smootherstep(1 - t), 1, 1e-12));
  const clamped = smootherstep(-1) === 0 && smootherstep(2) === 1 && smootherstepDerivative(-1) === 0 && smootherstepDerivative(1) === 0 && smootherstepDerivative(2) === 0;
  const derivOk = [0.1, 0.25, 0.5, 0.75, 0.9].every((t) => {
    const h = 1e-6;
    const num = (smootherstep(t + h) - smootherstep(t - h)) / (2 * h);
    return near(num, smootherstepDerivative(t), 1e-5);
  });
  const secondOk = [0.1, 0.25, 0.75, 0.9].every((t) => {
    const h = 1e-5;
    const num = (smootherstepDerivative(t + h) - smootherstepDerivative(t - h)) / (2 * h);
    return near(num, smootherstepSecondDerivative(t), 1e-3);
  });
  const zeroEnds =
    smootherstepDerivative(0.5) === 1.875 &&
    smootherstepDerivative(0) === 0 &&
    smootherstepDerivative(1) === 0 &&
    smootherstepSecondDerivative(0) === 0 &&
    smootherstepSecondDerivative(0.5) === 0 &&
    smootherstepSecondDerivative(1) === 0;
  check(
    'smootherstep endpoints, symmetry and 1.875 peak slope',
    vals.every(([t, v]) => near(smootherstep(t), v, 1e-12)) && sym && clamped && derivOk && secondOk && zeroEnds,
    `S'(0.5)=${smootherstepDerivative(0.5)}`,
  );
}

{
  const minRamp = (h) => (1.875 * h) / MAX_APPROACH_GRADE;
  const minDown = (h) => (1.875 * h) / MAX_LANDING_DOWNSLOPE;
  const legal = [
    ['crest 2/28/32', QA_CREST],
    ['crest 1.8/26/34', QA_CREST_C],
    ['tabletop 3.2/43/8/55', QA_TABLETOP],
    ['roller 0.9/45/45', QA_ROLLER],
    ['dip -1.2/30/30', QA_DIP],
    ['whoops 0.8/40/40 w4', QA_WHOOPS],
    ['whoops 0.8/45/45 w5', { ...QA_WHOOPS, ramp: 45, down: 45, waves: 5 }],
    ['grade 3/150/0/100', { id: 'g', kind: 'grade', splineId: 'qa', start: 0, ramp: 150, top: 0, down: 100, height: 3 }],
    ['steepest crest 2/26.8/33.2', QA_CREEP_CREST],
    ['steepest tabletop 2.2/30/0/55', QA_CREEP_TT],
  ];
  const legalBad = legal.filter(([, f]) => validateFeature(f).length !== 0);
  check(
    'validateFeature accepts all legal catalog shapes',
    legalBad.length === 0,
    legalBad.length ? legalBad.map(([n, f]) => `${n}:${validateFeature(f)[0]}`).join(' | ') : `${legal.length} shapes`,
  );
  check(
    'grade caps derive ramp >= 1.875h/0.14 and down >= 1.875h/0.12',
    near(minRamp(2), 26.7857, 1e-3) && near(minDown(2), 31.25, 1e-6) && near(minRamp(QA_TABLETOP.height), 42.8571, 1e-3) && QA_CREST.ramp >= minRamp(QA_CREST.height) && QA_CREST.down >= minDown(QA_CREST.height),
    `crest ramp>=${r(minRamp(2), 2)} down>=${r(minDown(2), 2)}`,
  );
  const illegal = [
    ['crest height 1.2', { ...QA_CREST, height: 1.2 }, 'height 1.2 outside 1.5..4'],
    ['crest footprint 120', { ...QA_CREST, ramp: 60, down: 60 }, 'footprint 120 outside 60..100'],
    ['crest downslope 3/40/40', { ...QA_CREST, height: 3, ramp: 40, down: 40 }, 'descent grade'],
    ['crest approach 2/24/32', { ...QA_CREST, ramp: 24 }, 'peak approach grade'],
    ['tabletop ramp 25', { id: 't', kind: 'tabletop', splineId: 'qa', start: 0, ramp: 25, top: 8, down: 55, height: 2.5 }, 'ramp 25 outside 30..45'],
    ['tabletop top 15', { id: 't', kind: 'tabletop', splineId: 'qa', start: 0, ramp: 42, top: 15, down: 55, height: 2.5 }, 'top 15 exceeds 10'],
    ['tabletop down 40', { id: 't', kind: 'tabletop', splineId: 'qa', start: 0, ramp: 42, top: 8, down: 40, height: 2.5 }, 'down 40 outside 55..100'],
    ['roller height 0.2', { ...QA_ROLLER, height: 0.2 }, 'height 0.2 outside 0.4..1'],
    ['dip height +1.2', { ...QA_DIP, height: 1.2 }, 'height 1.2 outside -1.5..-0.6'],
    ['whoops waves 2', { ...QA_WHOOPS, waves: 2 }, 'whoops waves 2 outside 3..5'],
    ['whoops waves 6', { ...QA_WHOOPS, waves: 6 }, 'whoops waves 6 outside 3..5'],
    ['whoops wavelength 25', { ...QA_WHOOPS, ramp: 50, down: 50 }, 'whoops wavelength 25.0 outside 14..22'],
    ['whoops missing ramp', { ...QA_WHOOPS, ramp: 0 }, 'whoops footprint needs ramp > 0'],
    ['unknown kind', { ...QA_CREST, kind: 'loop' }, 'unknown kind: loop'],
    ['non-finite height', { ...QA_CREST, height: NaN }, 'non-finite numeric field'],
    ['negative ramp', { ...QA_CREST, ramp: -1 }, 'negative segment length'],
  ];
  const wrong = [];
  for (const [name, f, needle] of illegal) {
    const errs = validateFeature(f);
    if (!errs.some((e) => e.includes(needle))) wrong.push(`${name} -> ${errs.join('; ') || 'NONE'}`);
  }
  check('validateFeature rejects out-of-contract shapes', wrong.length === 0, wrong.length ? wrong.slice(0, 3).join(' | ') : `${illegal.length} negative cases`);
}

{
  const zeroAt = (f, s) => {
    const e = evaluateFeature(f, s);
    return e.lift === 0 && e.grade === 0 && e.active === false;
  };
  const crestEnd = featureEnd(QA_CREST);
  const endsOk =
    featureFootprint(QA_CREST) === 60 &&
    featureFootprint(QA_TABLETOP) === 106 &&
    featureEnd(QA_TABLETOP) === 166 &&
    zeroAt(QA_CREST, QA_CREST.start - 5) &&
    zeroAt(QA_CREST, QA_CREST.start) &&
    zeroAt(QA_CREST, crestEnd) &&
    zeroAt(QA_CREST, crestEnd + 5) &&
    zeroAt(QA_TABLETOP, QA_TABLETOP.start + 106);
  check('lift and grade are zero outside / at the footprint ends', endsOk, `crest end ${crestEnd}`);

  const mid = evaluateFeature(QA_CREST, QA_CREST.start + 14);
  const peak = evaluateFeature(QA_CREST, QA_CREST.start + 28);
  const midDown = evaluateFeature(QA_CREST, QA_CREST.start + 28 + 16);
  const crestShape =
    mid.active &&
    near(mid.lift, 1, 1e-9) &&
    near(mid.grade, (1.875 * 2) / 28, 1e-9) &&
    near(peak.lift, 2, 1e-9) &&
    near(peak.grade, 0, 1e-9) &&
    near(midDown.lift, 1, 1e-9) &&
    near(midDown.grade, -(1.875 * 2) / 32, 1e-9);
  check('crest profile: symmetric smootherstep ramp/down with analytic grade', crestShape, `mid lift ${r(mid.lift)} grade ${r(mid.grade)}`);

  const ttRamp = evaluateFeature(QA_TABLETOP, QA_TABLETOP.start + 21.5);
  const ttTopA = evaluateFeature(QA_TABLETOP, QA_TABLETOP.start + 43.001);
  const ttTopB = evaluateFeature(QA_TABLETOP, QA_TABLETOP.start + 50.999);
  const ttDown = evaluateFeature(QA_TABLETOP, QA_TABLETOP.start + 78.5);
  const ttShape =
    near(ttRamp.lift, 1.6, 1e-9) &&
    near(ttRamp.grade, (1.875 * 3.2) / 43, 1e-9) &&
    near(ttTopA.lift, 3.2, 1e-9) &&
    near(ttTopB.lift, 3.2, 1e-9) &&
    ttTopA.grade === 0 &&
    ttTopB.grade === 0 &&
    near(ttDown.lift, 1.6, 1e-9) &&
    near(ttDown.grade, -(1.875 * 3.2) / 55, 1e-9);
  check('tabletop profile: ramp + flat lip deck + landing downslope', ttShape, `deck lift ${ttTopA.lift} m grade ${ttTopA.grade}`);

  const dipTop = evaluateFeature(QA_DIP, QA_DIP.start + 30);
  const dipMid = evaluateFeature(QA_DIP, QA_DIP.start + 15);
  const rollerMid = evaluateFeature(QA_ROLLER, QA_ROLLER.start + 45);
  const dipRoller =
    near(dipTop.lift, -1.2, 1e-9) &&
    near(dipMid.lift, -0.6, 1e-9) &&
    near(dipMid.grade, -(1.875 * 1.2) / 30, 1e-9) &&
    near(rollerMid.lift, 0.9, 1e-9) &&
    near(rollerMid.grade, 0, 1e-9);
  check('dip is negative lift; roller swells and returns to zero', dipRoller, `dip ${dipTop.lift} roller ${rollerMid.lift}`);

  const L = featureFootprint(QA_WHOOPS);
  const peaks = [0, 1, 2, 3].map((k) => evaluateFeature(QA_WHOOPS, QA_WHOOPS.start + (L * (k + 0.5)) / 4).lift);
  const troughs = [1, 2, 3].map((k) => evaluateFeature(QA_WHOOPS, QA_WHOOPS.start + (L * k) / 4).lift);
  const whoopsOk =
    peaks.every((v, k) => near(v, 0.8 * smootherstep((k + 0.5) / 4), 1e-9) && v > 0) &&
    troughs.every((v) => near(v, 0, 1e-9)) &&
    zeroAt(QA_WHOOPS, QA_WHOOPS.start) &&
    zeroAt(QA_WHOOPS, QA_WHOOPS.start + L);
  check('whoops envelope carries 4 crests with zero troughs', whoopsOk, `peaks ${peaks.map((v) => r(v, 2)).join('/')}`);
}

{
  const out = { lift: 9, grade: 9, active: true };
  const same = evaluateFeature(QA_CREST, QA_CREST.start + 14, out);
  const cleared = evaluateFeature(QA_CREST, QA_CREST.start - 1, out);
  check(
    'evaluateFeature reuses its out object (allocation-free)',
    same === out && cleared === out && near(out.lift, 0, 1e-12) && out.grade === 0 && out.active === false,
    `mid ${r(1)} -> cleared ${out.lift}`,
  );

  const a = { ...QA_CREST, id: 'a', splineId: 'A', start: 0 };
  const b = { ...QA_CREST, id: 'b', splineId: 'A', start: 30, height: 1.5 };
  const c = { ...QA_CREST, id: 'c', splineId: 'B', start: 0, height: 3 };
  const cat = Object.freeze([a, b, c]);
  const sumLift = evaluateFeatureLift(a, 44) + evaluateFeatureLift(b, 44);
  const sumGrade = evaluateFeatureGrade(a, 44) + evaluateFeatureGrade(b, 44);
  const o = { lift: 0, grade: 0, active: false };
  const combined = evaluateRoadCharacter(cat, 'A', 44, o);
  const sumsOk =
    combined === o &&
    near(o.lift, sumLift, 1e-9) &&
    near(o.grade, sumGrade, 1e-9) &&
    o.active === true &&
    near(featureLift(cat, 'B', 14), evaluateFeatureLift(c, 14), 1e-9) &&
    featureLift(cat, 'C', 14) === 0 &&
    featureGrade(cat, 'C', 14) === 0 &&
    activeFeatureAt(cat, 'A', 44) === a &&
    activeFeatureAt(cat, 'A', 20) === a &&
    activeFeatureAt(cat, 'A', 65) === b &&
    activeFeatureAt(cat, 'A', 105) === null &&
    activeFeatureAt(cat, 'Z', 10) === null;
  check('catalog lift/grade sum per spline and skip inactive spans', sumsOk, `A@44 lift ${r(o.lift, 3)} active ${activeFeatureAt(cat, 'A', 44)?.id}`);

  const empty = evaluateRoadCharacter([], 'highway', 500);
  check('empty catalog evaluates to zero lift/grade/inactive', empty.lift === 0 && empty.grade === 0 && empty.active === false && activeFeatureAt([], 'highway', 500) === null);
}

{
  const scrubAt = (vy) => landingScrub(vy);
  const pts = [
    [-3.5, 0],
    [-3.4, 0],
    [0, 0],
    [5, 0],
    [-6, 0.015],
    [-9.3333333, 0.035],
    [-10, 0.035],
    [-14, 0.035],
    [-30, 0.035],
  ];
  const exact = pts.every(([vy, want]) => near(scrubAt(vy), want, 1e-9));
  let mono = true;
  let max = 0;
  for (let vy = -30; vy <= 4; vy += 0.05) {
    const v = scrubAt(vy);
    if (v < 0 || v > LANDING_SCRUB_MAX + 1e-12) mono = false;
    if (v > max) max = v;
  }
  for (let vy = -30; vy < 4; vy += 0.1) if (scrubAt(vy + 0.1) > scrubAt(vy) + 1e-12) mono = false;
  check(
    'landingScrub: zero ≤ 3.5 m/s, 0.6% per m/s, capped at 3.5%',
    exact && mono && max === LANDING_SCRUB_MAX && scrubAt(NaN) === 0 && scrubAt(Infinity) === 0 && scrubAt(-Infinity) === 0 && Number.isFinite(scrubAt(-Infinity)),
    `vy -6 → ${scrubAt(-6)} · vy -14 → ${scrubAt(-14)}`,
  );
}

{
  const chipAt = (maxHp, hp, vy) => landingChipDamage(maxHp, hp, vy);
  const cases = [
    [100, 100, -14.5, 0],
    [100, 100, -14.49, 0],
    [100, 100, -10, 0],
    [100, 100, 5, 0],
    [100, 100, NaN, 0],
    [100, 100, -14.51, 3],
    [90, 90, -20, 2.7],
    [120, 120, -20, 3.6],
    [200, 200, -20, 4],
    [100, 17, -20, 2],
    [100, 15.5, -20, 0.5],
    [100, 15, -20, 0],
    [100, 14, -20, 0],
    [100, 0, -20, 0],
    [0, 0, -20, 0],
    [100, 100, -30, 3],
  ];
  const badCases = cases.filter(([m, h, v, want]) => !near(chipAt(m, h, v), want, 1e-9));
  let floorOk = true;
  let capOk = true;
  for (const maxHp of [60, 90, 100, 120, 150, 250]) {
    const floor = maxHp * LANDING_CHIP_FLOOR_HP_FRAC;
    const cap = Math.min(maxHp * LANDING_CHIP_MAX_HP_FRAC, LANDING_CHIP_MAX_HP_ABS);
    for (let hp = 0.5; hp <= maxHp; hp += 0.5) {
      const d = chipAt(maxHp, hp, -25);
      if (d > 0) {
        if (hp - d < floor - 1e-9) floorOk = false;
        if (d > cap + 1e-9) capOk = false;
        if (hp - d <= 0) floorOk = false;
      }
    }
  }
  check(
    'landingChipDamage: >14.5 m/s only, 3%/4 HP cap, 15% floor, never lethal',
    badCases.length === 0 && floorOk && capOk,
    badCases.length ? JSON.stringify(badCases.slice(0, 3)) : `100hp -14.6 → ${chipAt(100, 100, -14.6)} · 17hp → ${chipAt(100, 17, -20)} · 120hp cap ${chipAt(120, 120, -20)}`,
  );
}

{
  const cases = [
    [-14, 14],
    [-20, 14],
    [-14.5, 14],
    [-0.5, 0.5],
    [-3, 3],
    [0, 0],
    [5, 0],
    [NaN, 0],
  ];
  const bad = cases.filter(([v, want]) => !near(landingCompression(v), want, 1e-9));
  check('landingCompression: 0..14 m/s visual suspension travel', bad.length === 0, `vy -7 → ${landingCompression(-7)} · -20 → ${landingCompression(-20)}`);
}

{
  const v = 216 / 3.6;
  const theta = Math.atan(MAX_APPROACH_GRADE);
  const expect216 = (v * v * Math.sin(2 * theta)) / BALLISTIC_GRAVITY;
  const mono = [0, 80, 120, 160, 200, 216, 260].every((k, i, arr) => i === 0 || maxAirDistance(k) > maxAirDistance(arr[i - 1]));
  const landing216 = minLandingZoneLength(216);
  const ok =
    maxAirDistance(0) === 0 &&
    near(maxAirDistance(216), expect216, 1e-9) &&
    expect216 > 95 &&
    expect216 < 105 &&
    near(landing216, expect216 * LANDING_ZONE_LENGTH_FACTOR + LANDING_ZONE_MARGIN_M, 1e-9) &&
    landing216 >= 150 &&
    landing216 <= 180 &&
    mono &&
    maxAirDistance(-5) === 0 &&
    maxAirDistance(NaN) === 0 &&
    minLandingZoneLength(216) === maxAirDistance(216) * 1.4 + 25;
  check('maxAirDistance / minLandingZoneLength ballistic landing-zone sizing', ok, `216 km/h → ${r(expect216, 1)} m air · ${r(landing216, 1)} m landing zone`);
}

{
  const catFrozen = Object.isFrozen(ROAD_CATALOG);
  const hash = roadCatalogHash();
  const sample = { id: 'rc-crest', kind: 'crest', splineId: 'highway', start: 1200, ramp: 28, top: 0, down: 32, height: 2 };
  const sampleHash = roadCatalogHash([sample]);
  const mutated = roadCatalogHash([{ ...sample, height: 2.1 }]);
  const canon = canonicalFeatureString(sample);
  const ok =
    ROAD_CATALOG_VERSION === 1 &&
    catFrozen &&
    /^[0-9a-f]{16}$/.test(hash) &&
    hash === '9a83af52caf3e44c' &&
    canon === 'rc-crest|crest|highway|1200|28|0|32|2|0|' &&
    sampleHash === '17bcc9076e8ebdeb' &&
    sampleHash === roadCatalogHash([sample]) &&
    mutated !== sampleHash &&
    hashString('horizon') === 'b78a2d1851c5cbd8' &&
    /^[0-9a-f]{16}$/.test(hashString(''));
  check('catalog is frozen + hashing stable (RC-02 authored)', ok, `catalog ${ROAD_CATALOG.length} · hash ${hash} · sample ${sampleHash}`);
}

{
  // RC-02 authored catalog invariants (static): plan §4.1 layout, all valid,
  // no overlapping footprints, town calm, all spline ids are real road splines.
  const ids = new Set();
  const bad = [];
  const bySpline = new Map();
  const allowedSplines = new Set(['highway', 'connector-origin', 'mountain', 'valley', 'town']);
  for (const f of ROAD_CATALOG) {
    if (ids.has(f.id)) bad.push(`dup:${f.id}`);
    ids.add(f.id);
    if (!allowedSplines.has(f.splineId)) bad.push(`spline:${f.id}:${f.splineId}`);
    const errs = validateFeature(f);
    if (errs.length) bad.push(`${f.id}:${errs[0]}`);
    if (f.start < 0) bad.push(`negstart:${f.id}`);
    const list = bySpline.get(f.splineId) || [];
    list.push(f);
    bySpline.set(f.splineId, list);
  }
  for (const [sid, list] of bySpline) {
    const sorted = list.slice().sort((a, b) => a.start - b.start);
    for (let i = 1; i < sorted.length; i++) {
      const prev = sorted[i - 1];
      const cur = sorted[i];
      if (featureEnd(prev) > cur.start - 1) bad.push(`overlap:${sid}:${prev.id}->${cur.id}`);
    }
  }
  const count = (sid, kind) =>
    ROAD_CATALOG.filter((f) => f.splineId === sid && (kind ? f.kind === kind : true)).length;
  const highwayOk =
    count('highway') === 6 &&
    count('highway', 'tabletop') === 2 &&
    count('highway', 'crest') === 1 &&
    count('highway', 'dip') === 1 &&
    count('highway', 'whoops') === 1 &&
    count('highway', 'roller') === 1;
  const connectorOk =
    count('connector-origin') === 3 &&
    count('connector-origin', 'tabletop') === 1 &&
    count('connector-origin', 'dip') === 1 &&
    count('connector-origin', 'roller') === 1;
  const mountainOk =
    count('mountain', 'crest') + count('mountain', 'tabletop') >= 3 &&
    count('mountain', 'whoops') === 1 &&
    count('mountain') === 4;
  const valleyOk =
    count('valley', 'whoops') === 2 &&
    count('valley', 'roller') === 1 &&
    count('valley', 'dip') === 1 &&
    count('valley', 'crest') === 0 &&
    count('valley', 'tabletop') === 0 &&
    count('valley') === 4;
  const town = ROAD_CATALOG.filter((f) => f.splineId === 'town');
  const townBad = town.filter((f) => f.kind !== 'roller' || f.height > 0.5);
  // The 4 plan §4.1 jump-grade features probed in the browser below.
  const jumpIds = ['hw-tabletop-a', 'hw-tabletop-b', 'cx-tabletop-a', 'mt-crest-a'];
  const jumpOk = jumpIds.every((id) => {
    const f = ROAD_CATALOG.find((x) => x.id === id);
    return !!f && (f.kind === 'tabletop' || f.kind === 'crest');
  });
  const ok2 =
    ROAD_CATALOG.length === 17 &&
    bad.length === 0 &&
    townBad.length === 0 &&
    highwayOk && connectorOk && mountainOk && valleyOk && jumpOk;
  check('RC-02 authored catalog: coverage, no overlaps, valid features, town calm', ok2,
    `count=${ROAD_CATALOG.length} bad=${bad.slice(0, 4).join(';') || 'none'} townBad=${townBad.length} jump=${jumpOk}`);
}

{
  const constsOk =
    ENDLESS_DECK_VERSION === 2 &&
    ENDLESS_DECK_SEED === 0x5eed1a7e &&
    ENDLESS_DECK_PERIOD_M === 1600 &&
    ENDLESS_DECK_BRIDGE_PHASE_M === 760 &&
    ENDLESS_DECK_BRIDGE_SPAN_M === 680 &&
    ENDLESS_DECK_FREE_WINDOW_START_M === 1440 &&
    ENDLESS_DECK_FREE_WINDOW_END_M === 2360 &&
    ENDLESS_DECK_EDGE_MARGIN_M === 80 &&
    ENDLESS_DECK_FIRST_FEATURE_S === 420 &&
    ENDLESS_DECK_GENTLE_UNTIL_M === 900 &&
    ENDLESS_DECK_SLOT_A_OFFSET_M === 1540 &&
    ENDLESS_DECK_SLOT_B_OFFSET_M === 1960 &&
    ENDLESS_DECK_SLOT_JITTER_M === 60 &&
    ENDLESS_CREST_LANDING_M === 110 &&
    ENDLESS_TABLETOP_LANDING_M === 150 &&
    ENDLESS_DECK_HASH_CYCLES === 10 &&
    ENDLESS_DECK_CACHE_CYCLES >= 12 &&
    Object.isFrozen(ENDLESS_DECK) &&
    ENDLESS_DECK.periodM === ENDLESS_DECK_PERIOD_M &&
    ENDLESS_DECK.seed === ENDLESS_DECK_SEED &&
    endlessDeckHash() === 'b8bd7faadfba3244';
  check(
    'Endless deck constants + RC-03 pinned deck hash',
    constsOk,
    `v${ENDLESS_DECK_VERSION} seed 0x${ENDLESS_DECK_SEED.toString(16)} · hash ${endlessDeckHash()}`,
  );
}

{
  const samples = [0, 420, 899, 900, 1000, 1599, 1600, 2360, 3456, 12345.6, 99999];
  let ok = true;
  const notes = [];
  for (const s of samples) {
    const w = endlessDeckWindow(s);
    const again = endlessDeckWindow(s);
    const cycle = Math.floor(s / ENDLESS_DECK_PERIOD_M);
    const cycleStart = cycle * ENDLESS_DECK_PERIOD_M;
    const ja = endlessSlotJitter(cycle, 0);
    const jb = endlessSlotJitter(cycle, 1);
    const cond =
      JSON.stringify(w) === JSON.stringify(again) &&
      w.s === s &&
      w.cycle === cycle &&
      w.cycleStart === cycleStart &&
      w.cycleEnd === cycleStart + ENDLESS_DECK_PERIOD_M &&
      w.freeWindowStart === cycleStart + ENDLESS_DECK_FREE_WINDOW_START_M &&
      w.freeWindowEnd === cycleStart + ENDLESS_DECK_FREE_WINDOW_END_M &&
      w.gentle === (s < ENDLESS_DECK_GENTLE_UNTIL_M) &&
      near(w.slotAArc, cycleStart + ENDLESS_DECK_SLOT_A_OFFSET_M + ja, 1e-9) &&
      near(w.slotBArc, cycleStart + ENDLESS_DECK_SLOT_B_OFFSET_M + jb, 1e-9) &&
      w.slotAArc >= cycleStart + ENDLESS_DECK_SLOT_A_OFFSET_M &&
      w.slotAArc < cycleStart + ENDLESS_DECK_SLOT_A_OFFSET_M + ENDLESS_DECK_SLOT_JITTER_M &&
      w.slotBArc >= cycleStart + ENDLESS_DECK_SLOT_B_OFFSET_M &&
      w.slotBArc < cycleStart + ENDLESS_DECK_SLOT_B_OFFSET_M + ENDLESS_DECK_SLOT_JITTER_M &&
      Array.isArray(w.features);
    if (!cond) {
      ok = false;
      notes.push(`s=${s}`);
    }
  }
  let noiseOk = true;
  for (let c = 0; c < 40; c++) {
    for (const slot of [0, 1]) {
      const n = endlessDeckNoise(c, slot);
      if (!(n >= 0 && n < 1) || n !== endlessDeckNoise(c, slot)) noiseOk = false;
    }
  }
  const window0 = endlessDeckWindow(0);
  const window1 = endlessDeckWindow(1600);
  check(
    'Endless deck window/slot arcs deterministic (RC-03 populated)',
    ok &&
      noiseOk &&
      near(window0.slotAArc, 1560.8661803789437, 1e-9) &&
      near(window0.slotBArc, 1984.7976705990732, 1e-9) &&
      near(window1.slotBArc, 3574.772044545971, 1e-6) &&
      near(endlessSlotJitter(0, 0), 20.8662, 1e-3) &&
      near(endlessSlotJitter(0, 1), 24.7977, 1e-3) &&
      near(endlessSlotJitter(5, 0), 11.3525, 1e-3) &&
      near(endlessSlotJitter(5, 1), 44.0692, 1e-3) &&
      window0.features.length >= 2,
    notes.length ? notes.join(',') : `cycle0 features ${window0.features.length}`,
  );
}

/* ---- RC-03: pure 0–15 km Endless deck sweep --------------------------- */
{
  const SWEEP_M = 15000;
  const CYCLES = Math.ceil(SWEEP_M / ENDLESS_DECK_PERIOD_M) + 1; // 0..9 + margin
  const errors = [];
  const all = [];
  const jumpStarts = [];
  const kindCounts = {};
  let fallbackCount = 0;

  for (let c = 0; c < CYCLES; c++) {
    const fs = buildEndlessCycleFeatures(c);
    const a = endlessSlotAFeature(c);
    if (a && a.fallback !== 'none') fallbackCount++;
    for (const f of fs) {
      const verr = validateFeature(f);
      if (verr.length) errors.push(`${f.id}: ${verr.join(';')}`);
      all.push(f);
      kindCounts[f.kind] = (kindCounts[f.kind] ?? 0) + 1;
      const end = featureEnd(f);
      const c0 = c * ENDLESS_DECK_PERIOD_M;
      const winLo = c0 + ENDLESS_DECK_FREE_WINDOW_START_M + ENDLESS_DECK_EDGE_MARGIN_M; // 1520
      const winHi = c0 + ENDLESS_DECK_FREE_WINDOW_END_M - ENDLESS_DECK_EDGE_MARGIN_M; // 2280
      if (f.id.endsWith('-r0')) {
        if (Math.abs(f.start - ENDLESS_DECK_FIRST_FEATURE_S) > 1e-9) {
          errors.push('intro roller not at 420');
        }
        if (end > c0 + ENDLESS_DECK_BRIDGE_PHASE_M - BRIDGE_CLEARANCE_M) {
          errors.push('intro roller violates first bridge clearance');
        }
      } else {
        if (f.start < winLo - 1e-6) errors.push(`${f.id} starts before margined window ${f.start.toFixed(1)} < ${winLo}`);
        if (end > winHi + 1e-6) errors.push(`${f.id} ends after margined window ${end.toFixed(1)} > ${winHi}`);
      }
      // Bridge span + 80 m clearance (absolute bridge interval this cycle).
      const bridgeLo = c0 + ENDLESS_DECK_BRIDGE_PHASE_M - BRIDGE_CLEARANCE_M; // 680
      const bridgeHi =
        c0 + ENDLESS_DECK_BRIDGE_PHASE_M + ENDLESS_DECK_BRIDGE_SPAN_M + BRIDGE_CLEARANCE_M; // 1520
      if (f.start < bridgeHi && end > bridgeLo) {
        errors.push(`${f.id} overlaps bridge clearance [${bridgeLo},${bridgeHi}]`);
      }
      if ((f.kind === 'crest' || f.kind === 'tabletop') && f.start < SWEEP_M) {
        jumpStarts.push({ c, start: f.start, kind: f.kind });
      }
    }
  }

  // Global footprint overlap across cycle boundaries (tails cross 1600).
  const sorted = [...all].sort((p, q) => p.start - q.start);
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    const cur = sorted[i];
    if (cur.start < featureEnd(prev) - 1e-6) {
      errors.push(`overlap ${prev.id} [${prev.start.toFixed(1)},${featureEnd(prev).toFixed(1)}] vs ${cur.id} [${cur.start.toFixed(1)},${featureEnd(cur).toFixed(1)}]`);
    }
  }

  // Exactly one guaranteed Slot A jump-grade per cycle whose slot is < 15 km.
  let guaranteed = 0;
  for (let c = 0; c < CYCLES; c++) {
    const a = endlessSlotAFeature(c);
    if (!a) {
      errors.push(`cycle ${c}: Slot A missing`);
      continue;
    }
    if (a.feature.kind !== 'crest' && a.feature.kind !== 'tabletop') {
      errors.push(`cycle ${c}: Slot A is ${a.feature.kind}, not jump-grade`);
    }
    if (a.feature.start < SWEEP_M) guaranteed++;
  }
  // Cycles 0..8 Slot A starts are < 15000 (cycle 9 starts ~15990).
  if (guaranteed !== 9) errors.push(`expected 9 guaranteed jumps <15 km, got ${guaranteed}`);

  // First 900 m: only the gentle 420 m roller; lift stays roller-sized.
  const early = all.filter((f) => f.start < ENDLESS_DECK_GENTLE_UNTIL_M);
  if (early.length !== 1 || early[0].kind !== 'roller') {
    errors.push(`first 900 m must contain only the 420 roller, got ${early.map((f) => f.id).join(',')}`);
  }
  let earlyMaxLift = 0;
  for (let s = 0; s < ENDLESS_DECK_GENTLE_UNTIL_M; s += 1) {
    const l = endlessFeatureLift(s);
    if (!Number.isFinite(l)) errors.push(`non-finite lift at ${s}`);
    if (l < -1e-9) errors.push(`negative lift before 900 at ${s}`);
    earlyMaxLift = Math.max(earlyMaxLift, l);
  }
  if (earlyMaxLift > 1.0 + 1e-6) errors.push(`early lift ${earlyMaxLift} exceeds gentle roller cap`);

  // Full 0–15 km lift/grade sweep: finite, bounded, zero inside bridge zones.
  let maxLift = 0;
  let maxGrade = 0;
  for (let s = 0; s <= SWEEP_M; s += 1) {
    const l = endlessFeatureLift(s);
    const g = endlessFeatureGrade(s);
    if (!Number.isFinite(l) || !Number.isFinite(g)) {
      errors.push(`non-finite deck value at ${s}`);
      break;
    }
    maxLift = Math.max(maxLift, Math.abs(l));
    maxGrade = Math.max(maxGrade, Math.abs(g));
    const c = Math.floor(s / ENDLESS_DECK_PERIOD_M);
    const rel = s - c * ENDLESS_DECK_PERIOD_M;
    if (rel >= 680 && rel <= 1520 && Math.abs(l) > 1e-9) {
      errors.push(`deck lift ${l} inside bridge clearance at s=${s} rel=${rel}`);
    }
  }
  if (maxLift > 5.0 + 1e-6) errors.push(`deck lift ${maxLift} exceeds 5 m vocabulary cap`);
  if (maxGrade > 0.14 + 1e-3) errors.push(`deck grade ${maxGrade} exceeds 14%`);

  check(
    'Endless 0–15 km sweep: valid features, no overlaps, bridge windows, gentle intro',
    errors.length === 0,
    errors.slice(0, 4).join(' | ') ||
      `${all.length} features · jumps ${jumpStarts.length} · kinds ${JSON.stringify(kindCounts)} · maxLift ${maxLift.toFixed(2)} · maxGrade ${maxGrade.toFixed(3)} · fallbacks ${fallbackCount}`,
  );
}

/* ---- RC-03: lift/grade match feature profiles + determinism ---------- */
{
  let ok = true;
  const notes = [];
  // Sample across several cycles including feature interiors and boundaries.
  for (let s = 0; s <= 12000; s += 0.5) {
    const c = Math.floor(s / ENDLESS_DECK_PERIOD_M);
    let expectedLift = 0;
    let expectedGrade = 0;
    for (const cc of c > 0 ? [c - 1, c] : [c]) {
      for (const f of endlessDeck.cycleFeatures(cc)) {
        const u = s - f.start;
        const L = featureFootprint(f);
        if (u > 0 && u < L) {
          expectedLift += evaluateFeatureLift(f, s);
          expectedGrade += evaluateFeatureGrade(f, s);
        }
      }
    }
    if (Math.abs(endlessFeatureLift(s) - expectedLift) > 1e-9) {
      ok = false;
      notes.push(`lift mismatch @${s}`);
      break;
    }
    if (Math.abs(endlessFeatureGrade(s) - expectedGrade) > 1e-9) {
      ok = false;
      notes.push(`grade mismatch @${s}`);
      break;
    }
  }
  const h1 = endlessDeckHash();
  const h2 = endlessDeckHash();
  const lA = endlessFeatureLift(4321.25);
  const lB = endlessFeatureLift(4321.25);
  const gA = endlessFeatureGrade(9876.5);
  const gB = endlessFeatureGrade(9876.5);
  check(
    'Endless lift/grade equal summed profiles; hash+values deterministic',
    ok && h1 === h2 && lA === lB && gA === gB && /^[0-9a-f]{16}$/.test(h1),
    notes[0] || `hash ${h1} · lift@4321 ${r(lA, 4)} · grade@9876 ${r(gA, 5)}`,
  );
}

/* ---- RC-03: deterministic curvature fallback chain -------------------- */
{
  // Harsh curvature fails every jump straightness rule -> whoops last resort.
  const harsh = endlessSlotAFeature(2, () => 0.01);
  const harshOk =
    harsh !== null &&
    harsh.feature.kind === 'whoops' &&
    harsh.fallback === 'crest-to-whoops' &&
    harsh.feature.start > 0;
  // 0.0016/m fails the tabletop 0.0015 cap and the 8°/110 m crest heading
  // check under constant curvature, so the chain still resolves to whoops.
  const mid = endlessSlotAFeature(4, () => 0.0016);
  const midOk = mid !== null && (mid.feature.kind === 'crest' || mid.feature.kind === 'whoops');
  // Same input -> same output (deterministic fallback).
  const again = endlessSlotAFeature(2, () => 0.01);
  const stable =
    harsh && again && harsh.feature.id === again.feature.id && harsh.feature.start === again.feature.start;
  // Canonical road curvature stays below the crest landing cap globally.
  let maxK = 0;
  for (let s = 0; s <= 15000; s += 2) maxK = Math.max(maxK, Math.abs(endlessRoadCurvature(s)));
  const curvatureOk = maxK < LANDING_ZONE_MAX_CURVATURE;
  // Straightness helper sanity: a long straight passes; a tight arc fails.
  const straight = endlessStraightness(0, 110, { curvatureAt: () => 0 });
  const curved = endlessStraightness(0, 110, { curvatureAt: () => 0.01 });
  check(
    'Endless curvature fallback deterministic (tabletop→crest→whoops)',
    harshOk && midOk && stable && curvatureOk && straight.straight && !curved.straight,
    `harsh=${harsh?.feature.kind}/${harsh?.fallback} mid=${mid?.feature.kind}/${mid?.fallback} maxK=${maxK.toFixed(5)}`,
  );
}

/* ---- RC-03: shared vertical-overlap rule (airborne over traffic) ------ */
{
  // Traffic car collider: y = road surface, height 1.45 -> roof y+1.45.
  const traffic = { y: 10, height: 1.45 };
  const span = colliderVerticalSpan(traffic);
  const grounded = verticalSpansOverlap(10.5, span.min, span.max); // chassis near road
  const airborneClear = verticalSpansOverlap(13.2, span.min, span.max); // body bottom 12.25 > roof 11.45
  const landingHit = verticalSpansOverlap(11.2, span.min, span.max); // descending into roof
  const explicit = colliderVerticalSpan({ yMin: 9, yMax: 12 });
  const explicitOk = explicit.min === 9 && explicit.max === 12;
  check(
    'Vertical span rule: grounded/landing collide, airborne clears roof',
    span.min === 10 && near(span.max, 11.45) && grounded && !airborneClear && landingHit && explicitOk,
    `grounded=${grounded} clear=${airborneClear} landing=${landingHit}`,
  );
}

/* ---- RC-03: multiplayer-flat shared path (esbuild-bundled) ---------- */
{
  const { build } = await import('esbuild');
  const entry = [
    "export { endlessRoadPoseAtInto, endlessProgressAtInto, endlessPathLift, bridgeLift, makeEndlessRoadPose, makeEndlessRoadProgress } from './src/shared/endless-path.ts';",
    "export { trackPoseAtInto, HIGHWAY_GRID_SLOTS } from './src/shared/track.ts';",
    "export { endlessFeatureLift } from './src/shared/road-character.ts';",
  ].join('\n');
  const out = await build({
    stdin: { contents: entry, resolveDir: QA_ROOT, loader: 'ts' },
    bundle: true,
    format: 'esm',
    write: false,
    logLevel: 'error',
  });
  const shared = await import(
    `data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString('base64')}`
  );
  let poseDelta = 0;
  let optDelta = 0;
  let trackDelta = 0;
  const pose = shared.makeEndlessRoadPose();
  for (let s = -60; s <= 5000; s += 3) {
    shared.endlessRoadPoseAtInto(s, 2.083, pose);
    const flat = shared.makeEndlessRoadPose();
    shared.endlessRoadPoseAtInto(s, 2.083, flat, { verticalFeatures: false });
    poseDelta = Math.max(poseDelta, Math.abs(pose.roadY - flat.roadY));
    const vert = shared.makeEndlessRoadPose();
    shared.endlessRoadPoseAtInto(s, 2.083, vert, { verticalFeatures: true });
    optDelta = Math.max(optDelta, Math.abs(vert.roadY - pose.roadY));
  }
  const tp = { s: 0, x: 0, y: 0, z: 0, yaw: 0, tx: 0, tz: 1, rx: 1, rz: 0 };
  for (let s = -60; s <= 5000; s += 7) {
    shared.trackPoseAtInto('highway', 3000, s, tp);
    const fp = shared.makeEndlessRoadPose();
    shared.endlessRoadPoseAtInto(s, 0, fp);
    trackDelta = Math.max(trackDelta, Math.abs(tp.y - fp.roadY));
  }
  const gridFlat = shared.HIGHWAY_GRID_SLOTS.every((g) => Number.isFinite(g.y));
  check(
    'MP highway shared path stays flat (deck opt-in only; track adapter unchanged)',
    poseDelta === 0 && trackDelta < 1e-6 && optDelta > 1.5 && gridFlat,
    `default-vs-flat Δ${poseDelta.toExponential(1)} · track Δ${trackDelta.toExponential(1)} · opt-in Δ${optDelta.toFixed(2)} m`,
  );
}

/* ---- RC-04: landing air-time toast copy (pure) ------------------------ */
{
  const exact = airToastText(0.84, 46.6);
  const boundary = airToastText(AIR_TOAST_MIN_TIME, 12.4);
  const below = airToastText(AIR_TOAST_MIN_TIME - 0.001, 12.4);
  const nonFinite = airToastText(NaN, 30);
  const clampNeg = airToastText(0.5, -5);
  check(
    'RC-04 air toast: 0.35 s threshold, one formatted line, non-finite/negative safe',
    AIR_TOAST_MIN_TIME === 0.35 &&
      exact === 'AIR 0.84 S \u00b7 47 M' &&
      boundary === 'AIR 0.35 S \u00b7 12 M' &&
      below === null &&
      nonFinite === null &&
      clampNeg === 'AIR 0.50 S \u00b7 0 M',
    JSON.stringify({ exact, boundary, below, nonFinite, clampNeg }),
  );
}

/* Pure-only gate: `QA_AIRTIME_PURE=1 node scripts/qa-airtime.mjs` runs the
   Node contract/sweep checks without launching Chromium. */
if (process.env.QA_AIRTIME_PURE === '1') {
  const pureFailed = checks.filter((c) => !c.ok);
  if (pureFailed.length) {
    console.log('--- failed pure checks ---');
    for (const c of pureFailed) console.log(`FAIL ${c.name} — ${c.detail}`);
  }
  console.log(`AIRTIME PURE QA — ${checks.length} checks, ${pureFailed.length} failed`);
  process.exit(pureFailed.length ? 1 : 0);
}

/* ------------------------------------------------------------------ */
/* Part 2 — browser synthetic-profile physics probes                   */
/* ------------------------------------------------------------------ */
function findChromium() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const bundled = chromium.executablePath();
  if (existsSync(bundled)) return bundled;
  const roots = [
    join(homedir(), 'Library/Caches/ms-playwright'),
    join(homedir(), '.cache/ms-playwright'),
  ];
  for (const root of roots) {
    if (!existsSync(root)) continue;
    for (const dir of readdirSync(root).filter((d) => d.startsWith('chromium-')).sort().reverse()) {
      const candidates = [
        join(root, dir, 'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'),
        join(root, dir, 'chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'),
        join(root, dir, 'chrome-linux/chrome'),
      ];
      for (const candidate of candidates) if (existsSync(candidate)) return candidate;
    }
  }
  return undefined;
}

const RIDE_HEIGHT = { hatch: 0.58, gt: 0.62, muscle: 0.6, trail: 0.76 };
const issues = [];
let browser;
let page;

try {
  browser = await chromium.launch({
    executablePath: findChromium(),
    headless: true,
    args: ['--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist', '--mute-audio'],
  });
  page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') issues.push(`[${m.type()}] ${m.text()}`);
  });
  page.on('pageerror', (e) => issues.push(`[pageerror] ${e.message}`));

  await page.goto(url, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'title', null, { timeout: 20000 });
  await page.locator('button[data-action="new"]').first().waitFor({ state: 'visible', timeout: 10000 });
  await page.locator('button[data-action="new"]:visible').first().click();
  await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'playing', null, { timeout: 12000 });
  await page.waitForTimeout(300);
  const trafficOff = await page.evaluate(() => {
    window.__HD__.simPause(true);
    return window.__HD__.setTrafficEnabled(false);
  });

  /* ---- Free Roam baseline: no authored features visible yet ---- */
  const base = await page.evaluate(() => {
    const HD = window.__HD__;
    const off = HD.setAirtimeProfile(null);
    const d = HD.airtimeDebug();
    const s = HD.snapshot();
    return { off, d, s };
  });
  const bd = base.d;
  check(
    'airtimeDebug: Free Roam baseline reports authored catalog (no active feature at spawn)',
    trafficOff === false &&
      base.off === false &&
      bd.world === 'free-roam' &&
      bd.catalogHash === '9a83af52caf3e44c' &&
      bd.catalogCount === 17 &&
      bd.lift === 0 &&
      bd.grade === 0 &&
      bd.feature === null &&
      bd.endlessDeck === null &&
      bd.synthetic === null &&
      bd.airState === 'grounded' &&
      bd.airborne === false &&
      bd.surface !== null &&
      typeof bd.surface.splineId === 'string' &&
      bd.surface.onPavement === true &&
      base.s.airState === 'grounded' &&
      base.s.airborne === false &&
      base.s.airTime === 0 &&
      base.s.lastAirTime === 0 &&
      base.s.lastAirDistance === 0 &&
      base.s.lastLandingVy === 0 &&
      base.s.lastLandingScrub === 0 &&
      base.s.airDistance === 0 &&
      base.s.airPeakHeight === 0,
    JSON.stringify({
      world: bd.world,
      hash: bd.catalogHash,
      count: bd.catalogCount,
      surface: bd.surface?.splineId,
      airState: bd.airState,
    }),
  );

  /* ---- RC-02 authored-arc validation against real road geometry ---- */
  const catalogCheck = await page.evaluate((cfg) => {
    const { features } = cfg;
    const HD = window.__HD__;
    const dbg = HD.roadsDebug;
    const pts = HD.roadPoints(1);
    const geo = {};
    for (const s of dbg.splines) {
      const g = pts.find((p) => p.id === s.id);
      if (!g) continue;
      const P = g.points;
      const arcs = [0];
      for (let i = 1; i < P.length; i++) {
        arcs.push(arcs[i - 1] + Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]));
      }
      const total = arcs[arcs.length - 1];
      const idxAt = (a) => {
        let lo = 0, hi = P.length - 1;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (arcs[mid] < a) lo = mid + 1; else hi = mid; }
        return lo;
      };
      const kap = [];
      const base = 21;
      for (let i = 0; i < P.length; i++) {
        const a = arcs[i];
        let ds, turn;
        if (s.closed) {
          const am = idxAt(((a - base) % total + total) % total);
          const ap = idxAt((a + base) % total);
          const pm = P[am], pp = P[ap], pc = P[i];
          const h1 = Math.atan2(pc[0] - pm[0], pc[1] - pm[1]);
          const h2 = Math.atan2(pp[0] - pc[0], pp[1] - pc[1]);
          turn = h2 - h1;
          ds = 2 * base;
        } else {
          const am = idxAt(Math.max(0, a - base));
          const ap = idxAt(Math.min(total, a + base));
          const pm = P[am], pp = P[ap], pc = P[i];
          const h1 = Math.atan2(pc[0] - pm[0], pc[1] - pm[1]);
          const h2 = Math.atan2(pp[0] - pc[0], pp[1] - pc[1]);
          turn = h2 - h1;
          ds = Math.max(1, arcs[ap] - arcs[am]);
        }
        while (turn > Math.PI) turn -= 2 * Math.PI;
        while (turn < -Math.PI) turn += 2 * Math.PI;
        kap.push({ a, k: Math.abs(turn) / ds });
      }
      geo[s.id] = { s, P, arcs, total, kap };
    }
    const wrapDist = (a, b, L) => { const d = Math.abs(a - b) % L; return Math.min(d, L - d); };
    const distToOpening = (x, o, L) => {
      const len = ((o.end - o.start) % L + L) % L;
      const rel = ((x - o.start) % L + L) % L;
      if (rel <= len) return 0;
      const after = rel - len;
      return Math.min(rel, L - rel, after, L - after);
    };
    const maxKInWindow = (g, a0, a1) => {
      let m = 0;
      for (const p of g.kap) {
        let inWin;
        if (g.s.closed) {
          const da = ((p.a - a0) % g.total + g.total) % g.total;
          inWin = da <= (a1 - a0);
        } else {
          inWin = p.a >= a0 && p.a <= a1;
        }
        if (inWin && p.k > m) m = p.k;
      }
      return m;
    };
    const clearance = [];
    const curvature = [];
    const gates = [];
    const bridge = [];
    const jumpBetween = [];
    const jumpIds = new Set(['hw-tabletop-a', 'hw-tabletop-b', 'cx-tabletop-a', 'mt-crest-a']);
    // RC-04: real sprint gate planes for the highway course (10 gates at
    // firstGateAhead + i * length / 10, wrapped on the closed loop).
    const hwGeo = geo['highway'] ?? null;
    const hwLength = hwGeo ? hwGeo.total : 0;
    const sprintGates = hwGeo
      ? Array.from({ length: cfg.gateCount }, (_, i) => {
          const raw = cfg.firstGateAhead + (i * hwLength) / cfg.gateCount;
          return ((raw % hwLength) + hwLength) % hwLength;
        })
      : [];
    const landingMargin = (f) =>
      f.kind === 'tabletop'
        ? cfg.tabletopLanding
        : f.kind === 'crest'
          ? cfg.crestLanding
          : cfg.nonJumpMargin;
    for (const f of features) {
      const g = geo[f.splineId];
      if (!g) { clearance.push({ id: f.id, minClear: -1 }); continue; }
      const L = g.total;
      const foot = f.ramp + f.top + f.down;
      const end = f.start + foot;
      const isTabletop = f.kind === 'tabletop';
      const isJump = jumpIds.has(f.id);
      const margin = isTabletop ? 150 : (f.kind === 'crest' ? 75 : 0);
      const endCheck = end + margin;
      let minClear = Infinity;
      if (g.s.openings.length === 0) {
        minClear = Math.min(f.start, L - endCheck);
      } else {
        for (const o of g.s.openings) {
          minClear = Math.min(minClear, distToOpening(f.start, o, L), distToOpening(endCheck, o, L));
        }
      }
      clearance.push({ id: f.id, splineId: f.splineId, minClear: +minClear.toFixed(1) });
      if (f.splineId === 'highway') {
        let nearest = Infinity;
        for (let i = 0; i < g.P.length; i++) {
          const [x, z] = g.P[i];
          if (!(z > 1180 && z < 1820 && Math.abs(x) < 960)) continue;
          const a = g.arcs[i];
          const da = ((a - f.start) % L + L) % L;
          const dFeat = da <= foot ? 0 : Math.min(da - foot, L - da);
          if (dFeat < nearest) nearest = dFeat;
        }
        bridge.push({ id: f.id, d: nearest === Infinity ? null : +nearest.toFixed(1) });
      }
      if (isJump) {
        const limit = isTabletop ? 0.0015 : 0.0022;
        const mk = maxKInWindow(g, f.start, endCheck);
        curvature.push({ id: f.id, kind: f.kind, maxK: +mk.toFixed(5), limit, ok: mk < limit });
      }
      if (f.splineId === 'highway') {
        const span = foot + landingMargin(f);
        let minGate = Infinity;
        for (const ga of sprintGates) {
          const rel = ((ga - f.start) % L + L) % L;
          const d = rel <= span ? 0 : Math.min(rel - span, L - rel);
          if (d < minGate) minGate = d;
        }
        gates.push({ id: f.id, minGate: +minGate.toFixed(1) });
        // Jump-grade features whose whole envelope (including landing zone)
        // sits strictly between two consecutive gates.
        if (jumpIds.has(f.id)) {
          const spacing = L / cfg.gateCount;
          for (let i = 0; i < sprintGates.length; i++) {
            const g0 = sprintGates[i];
            const g1 = i + 1 < sprintGates.length ? sprintGates[i + 1] : sprintGates[0] + L;
            const relStart = ((f.start - g0) % L + L) % L;
            const relEnd = relStart + span;
            if (relStart > 0 && relEnd < g1 - g0 && spacing > 0) {
              jumpBetween.push({
                id: f.id,
                kind: f.kind,
                gate: i + 1,
                clearanceBefore: +relStart.toFixed(1),
                clearanceAfter: +(g1 - g0 - relEnd).toFixed(1),
              });
            }
          }
        }
      }
    }
    return { clearance, curvature, gates, bridge, jumpBetween, sprintGates };
  }, {
    features: ROAD_CATALOG.map((f) => ({ ...f })),
    gateCount: 10,
    firstGateAhead: SPRINT_FIRST_GATE_AHEAD,
    tabletopLanding: ENDLESS_TABLETOP_LANDING_M,
    crestLanding: ENDLESS_CREST_LANDING_M,
    nonJumpMargin: 60,
  });
  const clearBad = catalogCheck.clearance.filter((c) => c.minClear < (c.splineId === 'connector-origin' ? 150 : 120));
  check(
    'RC-02 features clear real junction mouths (>=120 m; connector-origin >=150 m)',
    clearBad.length === 0 && catalogCheck.clearance.length === ROAD_CATALOG.length,
    clearBad.length ? clearBad.map((c) => `${c.id}@${c.minClear}`).slice(0, 4).join(' ') : `min ${Math.min(...catalogCheck.clearance.map((c) => c.minClear)).toFixed(0)} m`,
  );
  const bridgeBad = catalogCheck.bridge.filter((b) => b.d !== null && b.d < 80);
  check(
    'RC-02 highway features clear the bridge span by >=80 m',
    bridgeBad.length === 0,
    bridgeBad.length ? bridgeBad.map((b) => `${b.id}@${b.d}`).join(' ') : `nearest ${Math.min(...catalogCheck.bridge.filter((b) => b.d !== null).map((b) => b.d)).toFixed(0)} m`,
  );
  const curvBad = catalogCheck.curvature.filter((c) => !c.ok);
  check(
    'RC-02 jump-grade features sit on legal curvature (tabletop k<0.0015, crest k<0.0022)',
    curvBad.length === 0 && catalogCheck.curvature.length === 4,
    catalogCheck.curvature.map((c) => `${c.id}:${c.maxK}`).join(' '),
  );
  const gateBad = catalogCheck.gates.filter((g) => g.minGate < SPRINT_GATE_CLEARANCE_M);
  check(
    'RC-02 highway features clear Sprint gate planes by >=45 m',
    gateBad.length === 0,
    gateBad.length ? gateBad.map((g) => `${g.id}@${g.minGate}`).join(' ') : `nearest ${Math.min(...catalogCheck.gates.map((g) => g.minGate)).toFixed(0)} m`,
  );
  const betweenIds = [...new Set(catalogCheck.jumpBetween.map((j) => j.id))];
  const needBetween = ['hw-tabletop-a', 'hw-tabletop-b'];
  check(
    'RC-04 Sprint: every highway jump + landing zone lies between gates (gate 0 at 425 m)',
    catalogCheck.sprintGates.length === 10 &&
      Math.abs(catalogCheck.sprintGates[0] - SPRINT_FIRST_GATE_AHEAD) < 1e-6 &&
      catalogCheck.jumpBetween.length >= 1 &&
      needBetween.every((id) => betweenIds.includes(id)) &&
      catalogCheck.jumpBetween.every((j) => j.clearanceBefore >= SPRINT_GATE_CLEARANCE_M && j.clearanceAfter >= SPRINT_GATE_CLEARANCE_M),
    catalogCheck.jumpBetween.length
      ? catalogCheck.jumpBetween.map((j) => `${j.id}:${j.clearanceBefore}/${j.clearanceAfter}`).join(' ')
      : 'no jump-grade feature between gates',
  );

  /* ---- RC-02 real-road catalog probes (Free Roam, 4 jump-grade features) ---- */
  const jumpProbeIds = ['hw-tabletop-a', 'hw-tabletop-b', 'cx-tabletop-a', 'mt-crest-a'];
  const roadProbes = await page.evaluate((probeIds) => {
    const HD = window.__HD__;
    HD.setTrafficEnabled(false);
    HD.simPause(true);
    const out = [];
    for (const id of probeIds) {
      HD.garageSelect('muscle');
      const start = HD.roadCharacterFeaturePose(id, 0);
      if (!start) { out.push({ id, missing: true }); continue; }
      const approach = 30;
      const pose = HD.roadCharacterFeaturePose(id, -approach);
      const speed = 55.6; // m/s ~ 200 km/h (inside Ridgeback GT top speed)
      // Highway is a divided road: drive in the right lane (3 m right of the
      // median barrier) so the probe is not depenetrated by it.
      const lane = start.splineId === 'highway' ? 3.0 : 0;
      const rx = Math.cos(pose.yaw);
      const rz = -Math.sin(pose.yaw);
      HD.teleport(pose.x + rx * lane, pose.z + rz * lane, pose.yaw);
      HD.setInvuln(true);
      HD.debugSetMotion(Math.sin(pose.yaw) * speed, Math.cos(pose.yaw) * speed);
      HD.simPause(false);
      let sawAir = false;
      let maxAirTime = 0;
      let maxAirDist = 0;
      let maxLift = 0;
      let maxSpeedKph = 0;
      let landings = 0;
      let prevAir = false;
      let offPavement = 0;
      let launchKph = 0;
      let finalState = 'grounded';
      let sinceLanding = -1;
      for (let i = 0; i < 480; i++) {
        // Pure-pursuit steering keeps the car centered on the road while the
        // fixed-step probe measures launch/landing (no input drift on curves).
        const s0 = HD.snapshot();
        const dbg0 = HD.roadCharacterDebug();
        let steer = 0;
        if (dbg0.surface && dbg0.surface.splineId === start.splineId) {
          const rel = dbg0.surface.arc - start.arc + 16;
          const tgt = HD.roadCharacterFeaturePose(id, rel);
          if (tgt) {
            const tx = tgt.x + Math.cos(tgt.yaw) * lane;
            const tz = tgt.z - Math.sin(tgt.yaw) * lane;
            let err = Math.atan2(tx - s0.pos[0], tz - s0.pos[2]) - s0.heading;
            while (err > Math.PI) err -= 2 * Math.PI;
            while (err < -Math.PI) err += 2 * Math.PI;
            steer = Math.max(-0.5, Math.min(0.5, err * 2));
          }
        }
        HD.simStep(1 / 120, { throttle: prevAir ? 0 : 1, boost: !prevAir, steer });
        const d = HD.airtimeDebug();
        const s = HD.snapshot();
        const dbg = HD.roadCharacterDebug();
        if (d.airborne) sawAir = true;
        if (d.airborne && !prevAir) launchKph = s.speedKph;
        if (d.airTime > maxAirTime) maxAirTime = d.airTime;
        if (d.lastAirTime > maxAirTime) maxAirTime = d.lastAirTime;
        if (d.lastAirDistance > maxAirDist) maxAirDist = d.lastAirDistance;
        if (Math.abs(d.lift) > Math.abs(maxLift)) maxLift = d.lift;
        if (s.speedKph > maxSpeedKph) maxSpeedKph = s.speedKph;
        if (dbg.surface && !dbg.surface.onPavement) offPavement++;
        if (prevAir && !d.airborne) {
          landings++;
          if (sinceLanding < 0) sinceLanding = 0;
        }
        prevAir = d.airborne;
        finalState = d.airState;
        if (sinceLanding >= 0) {
          sinceLanding++;
          if (sinceLanding > 60) break;
        }
      }
      const end = HD.airtimeDebug();
      HD.simPause(true);
      out.push({
        id,
        pose,
        sawAir,
        maxAirTime: +maxAirTime.toFixed(3),
        maxAirDist: +maxAirDist.toFixed(2),
        maxLift: +maxLift.toFixed(2),
        maxSpeedKph: +maxSpeedKph.toFixed(1),
        launchKph: +launchKph.toFixed(1),
        landings,
        finalAirState: finalState,
        lastAirTime: end.lastAirTime,
        lastAirDist: end.lastAirDistance,
        lastVy: end.lastLandingVy,
        hp: HD.snapshot().hp,
        offPavement,
      });
    }
    HD.simPause(true);
    HD.garageSelect('gt');
    return out;
  }, jumpProbeIds);
  for (const p of roadProbes) {
    check(`RC-02 real road probe ${p.id} exists`, !p.missing, p.missing ? 'missing pose' : `arc ${r(p.pose.arc, 1)}/${r(p.pose.length, 1)}`);
    if (p.missing) continue;
    check(
      `RC-02 real road probe ${p.id} gets airtime at speed`,
      p.sawAir && p.maxAirTime >= 0.25 && p.landings >= 1,
      `air=${p.sawAir} t=${r(p.maxAirTime, 2)} d=${r(p.maxAirDist, 1)} lift=${r(p.maxLift, 2)} launch=${r(p.launchKph, 0)} kph`,
    );
    check(
      `RC-02 real road probe ${p.id} lands cleanly on pavement`,
      (p.finalAirState === 'grounded' || p.finalAirState === 'landing') &&
        p.landings >= 1 &&
        p.offPavement === 0,
      `final=${p.finalAirState} landings=${p.landings} off=${p.offPavement} hp=${p.hp} vy=${r(p.lastVy, 2)}`,
    );
  }

  /* ---- roadCharacterDebug hook presence ---- */
  const debugHook = await page.evaluate(() => {
    const HD = window.__HD__;
    const pose = HD.roadCharacterFeaturePose('hw-tabletop-a', 42);
    HD.teleport(pose.x, pose.z, pose.yaw);
    const d = HD.roadCharacterDebug();
    return {
      has: typeof HD.roadCharacterDebug === 'function',
      world: d?.world,
      catalogCount: d?.catalogCount,
      catalogHash: d?.catalogHash,
      bySpline: d?.catalogBySpline,
      hasSurface: !!d?.surface,
      surfaceSpline: d?.surface?.splineId,
      onPavement: d?.surface?.onPavement,
      featureId: d?.feature?.id,
      lift: d?.lift,
    };
  });
  check(
    'RC-02 roadCharacterDebug hook reports catalog/surface',
    debugHook.has &&
      debugHook.catalogCount === 17 &&
      debugHook.catalogHash === '9a83af52caf3e44c' &&
      debugHook.bySpline?.['connector-origin'] === 3 &&
      debugHook.bySpline?.mountain === 4 &&
      debugHook.bySpline?.valley === 4 &&
      debugHook.bySpline?.highway === 6 &&
      debugHook.hasSurface &&
      debugHook.surfaceSpline === 'highway' &&
      debugHook.onPavement === true &&
      debugHook.featureId === 'hw-tabletop-a' &&
      debugHook.lift > 0 &&
      (debugHook.world === 'free-roam' || debugHook.world === 'endless' || debugHook.world === 'circuit'),
    JSON.stringify(debugHook),
  );

  /* ---- Synthetic profile install + analytic surface ---- */
  const synth = await page.evaluate((crest) => {
    const HD = window.__HD__;
    HD.garageSelect('gt');
    const on = HD.setAirtimeProfile({ baseY: 600, z0: 0, features: [crest] });
    HD.teleport(0, crest.start + 14, 0);
    const d = HD.airtimeDebug();
    const h = HD.heightAt(0, crest.start + 14);
    const s = HD.snapshot();
    HD.setAirtimeProfile(null);
    const after = HD.airtimeDebug();
    return { on, d, h, posY: s.pos[1], world: after.world, lift: after.lift };
  }, QA_CREST);
  check(
    'setAirtimeProfile installs the synthetic surface and restores Free Roam',
    synth.on === true &&
      synth.d.world === 'synthetic' &&
      synth.d.synthetic?.baseY === 600 &&
      synth.d.synthetic?.z0 === 0 &&
      synth.d.synthetic?.features === 1 &&
      synth.d.arc === 74 &&
      synth.d.feature?.id === 'qa-crest' &&
      near(synth.d.lift, 1, 1e-4) &&
      near(synth.d.grade, 0.1339, 1e-4) &&
      near(synth.d.heightAtCar, 601, 1e-3) &&
      near(synth.h, 601, 1e-9) &&
      near(synth.posY, 601 + 0.62 - 9.81 / 75, 0.01) &&
      synth.world === 'free-roam' &&
      synth.lift === 0,
    JSON.stringify({ lift: synth.d.lift, grade: synth.d.grade, height: synth.d.heightAtCar, posY: synth.posY }),
  );

  /* ---- Probe runner (deterministic 1/120 s fixed steps via HD.simStep) ---- */
  async function probe(feature, kph, opts = {}) {
    const vehicle = opts.vehicle ?? (kph > 175 ? 'muscle' : 'gt');
    const speed = opts.speedMs ?? kph / 3.6 - (kph > 175 ? 1.0 : 0.5);
    const rideHeight = RIDE_HEIGHT[vehicle];
    const spanZ = feature.start + featureFootprint(feature) + (opts.spanExtra ?? 140);
    const mode = opts.mode ?? 'landing';
    const tailSteps = opts.tailSteps ?? (mode === 'tail' ? 60 : 12);
    return page.evaluate(
      ([feat, cfg]) => {
        const HD = window.__HD__;
        const DT = 1 / 120;
        HD.garageSelect(cfg.vehicle);
        HD.setAirtimeProfile({ baseY: cfg.baseY, z0: 0, features: [feat] });
        HD.teleport(0, feat.start - cfg.approach, 0);
        HD.setInvuln(cfg.invuln);
        HD.setHp(9999);
        if (cfg.speed !== undefined) HD.debugSetMotion(0, cfg.speed);
        const out = {
          seq: [],
          transitions: [],
          airEntries: 0,
          landingEntries: 0,
          mismatches: 0,
          debugMismatches: 0,
          n: 0,
          lastAir: 0,
          lastDist: 0,
          vy: 0,
          scrub: 0,
          hp0: HD.snapshot().hp,
          hpAtLanding: 0,
          minHp: 9999,
          launchKph: 0,
          landKph: 0,
          maxGap: -9,
          minGapAir: 9,
          airTimes: [],
          airDists: [],
          maxHopTime: 0,
          maxHopDist: 0,
          airTimeLiveMax: 0,
          boostAtLaunch: 1,
          boostMinAir: 9,
          boostMaxAir: -9,
          boostAtLanding: 1,
          boostEnd: 1,
          impactSpikes: 0,
          impactAtLanding: 0,
          maxImpact: 0,
          lateSet: false,
          steps: 0,
          final: null,
          toastDelta: 0,
          lastToast: null,
          landingAirTimes: [],
          maxAirFov: 0,
          earlyAirFov: 0,
          lateAirFov: 0,
          airFovEnabled: true,
        };
        const toastCount0 = HD.airtimeDebug().airToastCount ?? 0;
        let prev = 'grounded';
        let airStartStep = -1;
        let liveAirTime = 0;
        let liveAirDist = 0;
        let groundedAfterLanding = 0;
        let prevImpact = HD.snapshot().camera?.impact ?? 0;
        for (let i = 0; i < cfg.maxSteps; i++) {
          const airNow = prev === 'airborne' || prev === 'launchPending';
          let controls;
          if (airNow) {
            controls = cfg.holdBoostInAir ? { throttle: 1, boost: true } : { throttle: 0 };
          } else if (out.n > 0) {
            controls = { throttle: 1, boost: cfg.boostAfterLanding };
          } else {
            controls = { throttle: 1, boost: cfg.boost };
          }
          HD.simStep(DT, controls);
          const s = HD.snapshot();
          const d = HD.airtimeDebug();
          out.steps++;
          if (s.camera) {
            if (typeof s.camera.airFovEnabled === 'boolean') out.airFovEnabled = s.camera.airFovEnabled;
            if (s.airState === 'airborne') {
              const bonus = s.camera.airFovBonus ?? 0;
              if (bonus > out.maxAirFov) out.maxAirFov = bonus;
              if (s.airTime <= 0.5 && bonus > out.earlyAirFov) out.earlyAirFov = bonus;
              if (s.airTime >= 0.85 && bonus > out.lateAirFov) out.lateAirFov = bonus;
            }
          }
          const gap = s.pos[1] - d.heightAtCar - cfg.rideHeight;
          if (gap > out.maxGap) out.maxGap = gap;
          if (s.hp < out.minHp) out.minHp = s.hp;
          if (s.airState === 'airborne') {
            if (gap < out.minGapAir) out.minGapAir = gap;
            out.boostMinAir = Math.min(out.boostMinAir, s.boost);
            out.boostMaxAir = Math.max(out.boostMaxAir, s.boost);
            if (s.airTime > out.airTimeLiveMax) out.airTimeLiveMax = s.airTime;
            if (s.airTime > liveAirTime) liveAirTime = s.airTime;
            if (s.airDistance > liveAirDist) liveAirDist = s.airDistance;
          }
          if (s.airborne !== (s.airState === 'airborne')) out.mismatches++;
          if (
            s.airState !== d.airState ||
            s.airborne !== d.airborne ||
            Math.abs(s.airTime - d.airTime) > 0.0015 ||
            Math.abs(s.lastAirTime - d.lastAirTime) > 0.0015 ||
            Math.abs(s.lastLandingVy - d.lastLandingVy) > 0.011
          ) {
            out.debugMismatches++;
          }
          const impact = s.camera?.impact ?? 0;
          if (impact > prevImpact + 1e-4) {
            out.impactSpikes++;
            if (impact > out.maxImpact) out.maxImpact = impact;
          }
          prevImpact = impact;
          if (s.airState !== prev) {
            out.seq.push(`${prev}>${s.airState}`);
            out.transitions.push(`${prev}>${s.airState}@${s.pos[2].toFixed(1)}:${s.speedKph.toFixed(0)}`);
            if (s.airState === 'airborne') {
              out.airEntries++;
              out.launchKph = s.speedKph;
              out.boostAtLaunch = s.boost;
              airStartStep = out.steps;
              liveAirTime = 0;
              liveAirDist = 0;
            }
            if (prev === 'airborne') {
              out.landingEntries++;
              out.n++;
              out.lastAir = s.lastAirTime;
              out.lastDist = s.lastAirDistance;
              out.vy = s.lastLandingVy;
              out.scrub = s.lastLandingScrub;
              out.hpAtLanding = s.hp;
              out.landKph = s.speedKph;
              out.boostAtLanding = s.boost;
              out.impactAtLanding = impact;
              const hopT = +((out.steps - airStartStep) * DT).toFixed(3);
              out.airTimes.push(hopT);
              out.airDists.push(+liveAirDist.toFixed(2));
              out.landingAirTimes.push(s.lastAirTime);
              if (hopT > out.maxHopTime) out.maxHopTime = hopT;
              if (liveAirDist > out.maxHopDist) out.maxHopDist = liveAirDist;
            }
            prev = s.airState;
          }
          if (
            cfg.lateHp !== undefined &&
            s.airState === 'airborne' &&
            !out.lateSet &&
            gap < cfg.lateHpGap &&
            s.airTime >= cfg.lateHpMinAir
          ) {
            HD.setHp(cfg.lateHp);
            out.lateSet = true;
            out.lateAirTime = s.airTime;
            out.lateGap = gap;
          }
          if (out.n > 0 && s.airState === 'grounded') {
            groundedAfterLanding++;
            if (groundedAfterLanding >= cfg.tailSteps) break;
          }
          if (s.pos[2] > cfg.spanZ) break;
          if (out.n === 0 && out.steps > 400 && s.speedKph < 2) break;
        }
        const s = HD.snapshot();
        out.boostEnd = s.boost;
        const dEnd = HD.airtimeDebug();
        out.toastDelta = (dEnd.airToastCount ?? 0) - toastCount0;
        out.lastToast = dEnd.lastAirToast ?? null;
        out.final = {
          airState: s.airState,
          airborne: s.airborne,
          hp: s.hp,
          wrecked: s.wrecked,
          speedKph: s.speedKph,
          z: s.pos[2],
          y: s.pos[1],
          airTime: s.airTime,
          airDistance: s.airDistance,
          lastAirTime: s.lastAirTime,
          lastAirDistance: s.lastAirDistance,
          lastLandingVy: s.lastLandingVy,
          lastLandingScrub: s.lastLandingScrub,
        };
        return out;
      },
      [
        feature,
        {
          vehicle,
          speed,
          rideHeight,
          baseY: 600,
          approach: opts.approach ?? 8,
          spanZ,
          mode,
          boost: !!opts.boost,
          holdBoostInAir: !!opts.holdBoostInAir,
          boostAfterLanding: !!opts.boostAfterLanding,
          invuln: opts.invuln ?? 0,
          lateHp: opts.lateHp,
          lateHpGap: opts.lateHpGap ?? 0.45,
          lateHpMinAir: opts.lateHpMinAir ?? 1.0,
          tailSteps,
          maxSteps: opts.maxSteps ?? 2400,
        },
      ],
    );
  }

  const summary = (p) =>
    `${p.seq.join(',')} air=${p.lastAir}s dist=${p.lastDist}m vy=${p.vy} scrub=${p.scrub} hp=${p.hpAtLanding}/${p.hp0}`;

  /* ---- Crest 2/28/32 (~160 km/h): band 0.6–0.8 s, single landing ---- */
  const crest160 = await probe(QA_CREST, 160);
  check(
    'crest @160 km/h: one launch, one landing, 0.6–0.8 s air band, clean',
    seqRe.test(crest160.seq.join(',')) &&
      crest160.airEntries === 1 &&
      crest160.landingEntries === 1 &&
      crest160.n === 1 &&
      crest160.mismatches === 0 &&
      crest160.debugMismatches === 0 &&
      crest160.launchKph >= 155 &&
      crest160.launchKph <= 165 &&
      crest160.lastAir >= 0.6 &&
      crest160.lastAir <= 0.8 &&
      crest160.lastDist >= 25 &&
      crest160.vy < -4 &&
      crest160.vy > -9 &&
      crest160.scrub > 0 &&
      crest160.scrub <= LANDING_SCRUB_MAX &&
      near(crest160.scrub, landingScrub(crest160.vy), 0.01) &&
      crest160.hpAtLanding >= crest160.hp0 - 0.02 &&
      crest160.maxImpact > 0 &&
      crest160.minGapAir > 0.04 &&
      crest160.final.airState === 'grounded' &&
      !crest160.final.airborne &&
      crest160.final.airTime === 0 &&
      crest160.final.lastAirTime === crest160.lastAir &&
      crest160.final.lastAirDistance === crest160.lastDist &&
      !crest160.final.wrecked,
    summary(crest160) + ` launch=${crest160.launchKph.toFixed(0)} maxGap=${r(crest160.maxGap, 2)} spikes=${crest160.impactSpikes}`,
  );
  check(
    'crest @160 km/h: landing is one camera thump, no airborne chatter',
    crest160.impactSpikes === 1 && crest160.transitions.length === 4,
    crest160.transitions.join(' | '),
  );
  const toastRe = /^AIR \d+\.\d{2} S \u00b7 \d+ M$/;
  check(
    'crest @160 km/h: one air-time toast, eased airborne FOV under 4 deg after 0.5 s',
    crest160.toastDelta === 1 &&
      toastRe.test(crest160.lastToast ?? '') &&
      crest160.maxAirFov > 0 &&
      crest160.maxAirFov <= 4.0001 &&
      crest160.earlyAirFov === 0 &&
      crest160.airFovEnabled === true,
    `toast=${crest160.lastToast} delta=${crest160.toastDelta} fov max=${crest160.maxAirFov} early=${crest160.earlyAirFov}`,
  );

  /* ---- Crest 2/28/32 (~215 km/h): band 0.9–1.25 s, single landing ---- */
  const crest215 = await probe(QA_CREST, 215, { vehicle: 'muscle', boost: true });
  check(
    'crest @215 km/h: one launch, one landing, 0.9–1.25 s air band, clean',
    seqRe.test(crest215.seq.join(',')) &&
      crest215.airEntries === 1 &&
      crest215.landingEntries === 1 &&
      crest215.n === 1 &&
      crest215.mismatches === 0 &&
      crest215.debugMismatches === 0 &&
      crest215.launchKph >= 207 &&
      crest215.launchKph <= 221 &&
      crest215.lastAir >= 0.9 &&
      crest215.lastAir <= 1.25 &&
      crest215.lastDist >= 45 &&
      crest215.vy < -5 &&
      crest215.vy > -11 &&
      crest215.scrub > 0 &&
      crest215.scrub <= LANDING_SCRUB_MAX &&
      crest215.hpAtLanding >= crest215.hp0 - 0.02 &&
      crest215.maxImpact > 0 &&
      crest215.final.airState === 'grounded' &&
      !crest215.final.wrecked,
    summary(crest215) + ` launch=${crest215.launchKph.toFixed(0)} maxGap=${r(crest215.maxGap, 2)} spikes=${crest215.impactSpikes}`,
  );

  /* ---- Second legal crest (1.8/26/34) confirms the bands repeat ---- */
  const crestC160 = await probe(QA_CREST_C, 160);
  const crestC215 = await probe(QA_CREST_C, 215, { vehicle: 'muscle', boost: true });
  check(
    'crest 1.8/26/34: same §2 air bands at ~160 and ~215 km/h',
    seqRe.test(crestC160.seq.join(',')) &&
      seqRe.test(crestC215.seq.join(',')) &&
      crestC160.n === 1 &&
      crestC215.n === 1 &&
      crestC160.lastAir >= 0.6 &&
      crestC160.lastAir <= 0.8 &&
      crestC215.lastAir >= 0.9 &&
      crestC215.lastAir <= 1.25 &&
      crestC160.hpAtLanding >= crestC160.hp0 - 0.02 &&
      crestC215.hpAtLanding >= crestC215.hp0 - 0.02,
    `160: ${crestC160.lastAir}s/${crestC160.lastDist}m · 215: ${crestC215.lastAir}s/${crestC215.lastDist}m`,
  );

  /* ---- Crest stays grounded at low speed (≤ 110 km/h) ---- */
  const lowSpeeds = [60, 90, 110];
  const lowCrest = [];
  for (const kph of lowSpeeds) lowCrest.push(await probe(QA_CREST, kph, { spanExtra: 20 }));
  const lowOk = lowCrest.every(
    (p) =>
      p.seq.length === 0 &&
      p.airEntries === 0 &&
      p.landingEntries === 0 &&
      p.mismatches === 0 &&
      p.maxGap < LAUNCH_GAP &&
      p.final.airState === 'grounded' &&
      p.final.lastAirTime === 0 &&
      p.final.z > QA_CREST.start + featureFootprint(QA_CREST) + 5 &&
      p.hpAtLanding === 0,
  );
  check(
    'crest at 60/90/110 km/h never leaves the ground and drives over it',
    lowOk,
    lowCrest.map((p, i) => `${lowSpeeds[i]}:gap${r(p.maxGap, 2)}@z${r(p.final.z, 0)}`).join(' '),
  );
  check(
    'no jump -> no air-time toast, no airborne FOV widen',
    lowCrest.every((p) => p.toastDelta === 0 && p.maxAirFov === 0),
    lowCrest.map((p) => p.toastDelta).join('/'),
  );

  /* ---- Tabletop 3.2/43/8/55 (~215 km/h): 1.2–1.8 s / 75–110 m ---- */
  const tt215 = await probe(QA_TABLETOP, 215, { vehicle: 'muscle', boost: true });
  check(
    'tabletop @215 km/h: one launch, one landing, 1.2–1.8 s and 75–110 m',
    seqRe.test(tt215.seq.join(',')) &&
      tt215.airEntries === 1 &&
      tt215.landingEntries === 1 &&
      tt215.n === 1 &&
      tt215.mismatches === 0 &&
      tt215.debugMismatches === 0 &&
      tt215.launchKph >= 207 &&
      tt215.launchKph <= 221 &&
      tt215.lastAir >= 1.2 &&
      tt215.lastAir <= 1.8 &&
      tt215.lastDist >= 75 &&
      tt215.lastDist <= 110 &&
      tt215.vy < -5 &&
      tt215.scrub > 0 &&
      tt215.scrub <= LANDING_SCRUB_MAX &&
      tt215.hpAtLanding >= tt215.hp0 - 0.02 &&
      tt215.maxImpact > 0 &&
      tt215.final.airState === 'grounded' &&
      !tt215.final.wrecked,
    summary(tt215) + ` launch=${tt215.launchKph.toFixed(0)} maxGap=${r(tt215.maxGap, 2)} spikes=${tt215.impactSpikes}`,
  );
  check(
    'tabletop @215 km/h: one air-time toast, airborne FOV widens to the 4 deg cap',
    tt215.toastDelta === 1 &&
      toastRe.test(tt215.lastToast ?? '') &&
      tt215.earlyAirFov === 0 &&
      tt215.maxAirFov <= 4.0001 &&
      tt215.lateAirFov >= 3.95 &&
      tt215.airFovEnabled === true,
    `toast=${tt215.lastToast} delta=${tt215.toastDelta} fov max=${tt215.maxAirFov} late=${tt215.lateAirFov} early=${tt215.earlyAirFov}`,
  );

  /* ---- Tabletop is drivable on the ground at low speed ---- */
  const ttLow = [];
  for (const kph of [60, 110]) ttLow.push(await probe(QA_TABLETOP, kph, { spanExtra: 15 }));
  check(
    'tabletop at 60/110 km/h climbs over without air',
    ttLow.every(
      (p) =>
        p.seq.length === 0 &&
        p.airEntries === 0 &&
        p.landingEntries === 0 &&
        p.mismatches === 0 &&
        p.maxGap < LAUNCH_GAP &&
        p.final.airState === 'grounded' &&
        p.final.lastAirTime === 0 &&
        p.final.z > QA_TABLETOP.start + featureFootprint(QA_TABLETOP) + 5,
    ),
    ttLow.map((p) => `gap${r(p.maxGap, 2)}@z${r(p.final.z, 0)}`).join(' '),
  );

  /* ---- Roller / dip never produce air ---- */
  const roller160 = await probe(QA_ROLLER, 160, { spanExtra: 15 });
  const roller215 = await probe(QA_ROLLER, 215, { vehicle: 'muscle', boost: true, spanExtra: 15 });
  const dip160 = await probe(QA_DIP, 160, { spanExtra: 15 });
  const dip215 = await probe(QA_DIP, 215, { vehicle: 'muscle', boost: true, spanExtra: 15 });
  const noAir = (p, f) =>
    p.seq.length === 0 &&
    p.airEntries === 0 &&
    p.landingEntries === 0 &&
    p.mismatches === 0 &&
    p.maxGap < LAUNCH_GAP &&
    p.final.airState === 'grounded' &&
    p.final.z > f.start + featureFootprint(f) + 5;
  check(
    'roller 0.9/45/45 and dip -1.2/30/30 never launch at 160 or 215 km/h',
    noAir(roller160, QA_ROLLER) && noAir(roller215, QA_ROLLER) && noAir(dip160, QA_DIP) && noAir(dip215, QA_DIP),
    `roller gap ${r(roller160.maxGap, 2)}/${r(roller215.maxGap, 2)} · dip gap ${r(dip160.maxGap, 2)}/${r(dip215.maxGap, 2)}`,
  );

  /* ---- Slowest vehicle climbs the steepest legal ramps from a standstill ---- */
  async function creepProbe(feature, rideHeight) {
    return page.evaluate(
      ([feat, ride]) => {
        const HD = window.__HD__;
        const DT = 1 / 120;
        const end = feat.start + feat.ramp + feat.top + feat.down;
        HD.garageSelect('trail');
        HD.setAirtimeProfile({ baseY: 600, z0: 0, features: [feat] });
        HD.teleport(0, feat.start - 2, 0);
        HD.setInvuln(0);
        HD.setHp(9999);
        HD.debugSetMotion(0, 0);
        const startKph = HD.snapshot().speedKph;
        let minSpeedOnFeature = 999;
        let maxGap = -9;
        let maxLiftSeen = 0;
        let airborneSteps = 0;
        for (let i = 0; i < 1800; i++) {
          HD.simStep(DT, { throttle: 1 });
          const s = HD.snapshot();
          const d = HD.airtimeDebug();
          const z = s.pos[2];
          const gap = s.pos[1] - d.heightAtCar - ride;
          if (gap > maxGap) maxGap = gap;
          if (d.lift > maxLiftSeen) maxLiftSeen = d.lift;
          if (s.airState === 'airborne') airborneSteps++;
          if (z > feat.start && z < end) minSpeedOnFeature = Math.min(minSpeedOnFeature, s.speedKph);
          if (z > end + 8) break;
          if (i > 400 && s.speedKph < 1) break;
        }
        const f = HD.snapshot();
        return {
          startKph,
          minSpeedOnFeature,
          maxGap,
          maxLiftSeen,
          airborneSteps,
          end,
          final: {
            airState: f.airState,
            z: f.pos[2],
            speedKph: f.speedKph,
            lastAirTime: f.lastAirTime,
            wrecked: f.wrecked,
          },
        };
      },
      [feature, rideHeight],
    );
  }
  const creepCrest = await creepProbe(QA_CREEP_CREST, RIDE_HEIGHT.trail);
  const creepTT = await creepProbe(QA_CREEP_TT, RIDE_HEIGHT.trail);
  const creepOk = (p, f) =>
    p.startKph < 0.5 &&
    p.maxLiftSeen >= f.height - 0.02 &&
    p.minSpeedOnFeature > 15 &&
    p.maxGap < LAUNCH_GAP + 0.08 &&
    p.airborneSteps === 0 &&
    p.final.z > p.end + 8 &&
    p.final.lastAirTime === 0 &&
    p.final.airState === 'grounded' &&
    !p.final.wrecked;
  check(
    'slowest vehicle (trail) climbs steepest legal crest and tabletop from a standstill',
    creepOk(creepCrest, QA_CREEP_CREST) && creepOk(creepTT, QA_CREEP_TT),
    `crest: lift ${r(creepCrest.maxLiftSeen, 2)} min ${r(creepCrest.minSpeedOnFeature, 0)} km/h gap ${r(creepCrest.maxGap, 2)} · tabletop: lift ${r(creepTT.maxLiftSeen, 2)} min ${r(creepTT.minSpeedOnFeature, 0)} km/h gap ${r(creepTT.maxGap, 2)}`,
  );

  /* ---- Whoops: rhythmic double hop with clean episodes, no chatter ---- */
  const whoops160 = await probe(QA_WHOOPS, 160, { spanExtra: 60 });
  const whoops215 = await probe(QA_WHOOPS, 215, { vehicle: 'muscle', boost: true, spanExtra: 60 });
  const hoppy = (p) =>
    p.mismatches === 0 &&
    p.debugMismatches === 0 &&
    seqRe.test(p.seq.join(',')) &&
    p.airEntries >= 2 &&
    p.landingEntries === p.airEntries &&
    p.airTimes.length === p.airEntries &&
    p.maxHopTime <= 0.7 &&
    p.maxHopDist <= 30 &&
    p.final.airState === 'grounded' &&
    !p.final.airborne &&
    p.final.z > QA_WHOOPS.start + featureFootprint(QA_WHOOPS) + 5;
  check(
    'whoops: clean double hop, every hop small, back on the ground past the section',
    hoppy(whoops160) && hoppy(whoops215),
    `160: ${whoops160.airTimes.join('/')}s ${whoops160.airDists.join('/')}m · 215: ${whoops215.airTimes.join('/')}s ${whoops215.airDists.join('/')}m`,
  );

  /* ---- Teleport mid-air resets the vertical state machine ---- */
  const teleportReset = await page.evaluate(
    ([crest, rideHeight]) => {
      const HD = window.__HD__;
      const DT = 1 / 120;
      HD.garageSelect('gt');
      HD.setAirtimeProfile({ baseY: 600, z0: 0, features: [crest] });
      HD.teleport(0, crest.start - 8, 0);
      HD.setInvuln(0);
      HD.setHp(9999);
      HD.debugSetMotion(0, 160 / 3.6 - 0.5);
      let entered = false;
      for (let i = 0; i < 600; i++) {
        const st = HD.airtimeDebug().airState;
        HD.simStep(DT, st === 'airborne' || st === 'launchPending' ? { throttle: 0 } : { throttle: 1 });
        if (HD.airtimeDebug().airState === 'airborne') {
          entered = true;
          break;
        }
      }
      const midAir = HD.airtimeDebug();
      HD.teleport(0, 30, 0);
      const afterTp = HD.snapshot();
      const afterDbg = HD.airtimeDebug();
      let landed = 0;
      let maxGap = -9;
      let prev = afterDbg.airState;
      for (let i = 0; i < 90; i++) {
        HD.simStep(DT, { throttle: 0 });
        const s = HD.snapshot();
        const d = HD.airtimeDebug();
        if (s.airState === 'landing' && prev !== 'landing') landed++;
        if (s.airState !== 'grounded') landed += 0;
        prev = s.airState;
        const gap = s.pos[1] - d.heightAtCar - rideHeight;
        if (gap > maxGap) maxGap = gap;
      }
      const end = HD.snapshot();
      return { entered, midAir, afterTp, afterDbg, landed, maxGap, end };
    },
    [QA_CREST, RIDE_HEIGHT.gt],
  );
  check(
    'teleport mid-air resets vertical state, telemetry and last-jump fields',
    teleportReset.entered &&
      teleportReset.midAir.airState === 'airborne' &&
      teleportReset.afterTp.airState === 'grounded' &&
      teleportReset.afterTp.airborne === false &&
      teleportReset.afterTp.airTime === 0 &&
      teleportReset.afterTp.airDistance === 0 &&
      teleportReset.afterTp.lastAirTime === 0 &&
      teleportReset.afterTp.lastAirDistance === 0 &&
      teleportReset.afterTp.lastLandingVy === 0 &&
      teleportReset.afterTp.lastLandingScrub === 0 &&
      teleportReset.afterDbg.airState === 'grounded' &&
      teleportReset.landed === 0 &&
      teleportReset.maxGap < LAUNCH_GAP &&
      teleportReset.end.airState === 'grounded' &&
      teleportReset.end.lastAirTime === 0,
    `midAir=${teleportReset.midAir.airState} → tp=${teleportReset.afterTp.airState} landings=${teleportReset.landed} gap=${r(teleportReset.maxGap, 2)}`,
  );

  /* ---- Boost gating: drain + regen are grounded-only ---- */
  // Burn boost on the approach so it is well below 1 at launch.
  const boostA = await probe(QA_CREST, 160, {
    mode: 'tail',
    tailSteps: 70,
    approach: 170,
    boost: true,
    holdBoostInAir: true,
    boostAfterLanding: true,
  });
  // Longer boost approach leaves enough headroom for the landing reward and
  // the grounded regen tail without clipping at 1.0.
  const boostB = await probe(QA_CREST, 160, {
    mode: 'tail',
    tailSteps: 70,
    approach: 320,
    boost: true,
    holdBoostInAir: false,
    boostAfterLanding: false,
  });
  const airDeltaA = boostA.boostMaxAir - boostA.boostMinAir;
  const airDeltaB = boostB.boostMaxAir - boostB.boostMinAir;
  check(
    'boost: held boost does not drain mid-air (wantBoost gated on grounded)',
    boostA.n === 1 &&
      boostA.boostAtLaunch <= 0.9 &&
      boostA.boostAtLaunch >= 0.35 &&
      boostA.boostMinAir > 0 &&
      airDeltaA <= 0.011 &&
      boostA.boostEnd < boostA.boostAtLanding - 0.005 &&
      boostA.maxImpact > 0,
    `launch=${boostA.boostAtLaunch} air=${boostA.boostMinAir}..${boostA.boostMaxAir} land=${boostA.boostAtLanding} end=${boostA.boostEnd} air=${boostA.lastAir}s`,
  );
  check(
    'boost: no regen mid-air, regen resumes once grounded',
    boostB.n === 1 &&
      boostB.boostAtLaunch <= 0.6 &&
      boostB.boostAtLaunch >= 0.35 &&
      airDeltaB <= 0.011 &&
      boostB.boostAtLanding > boostB.boostAtLaunch + 0.2 &&
      boostB.boostAtLanding <= 0.95 &&
      boostB.boostEnd - boostB.boostAtLanding >= 0.015 &&
      boostB.boostEnd - boostB.boostAtLanding <= 0.07 &&
      boostB.boostEnd <= 0.97 &&
      boostB.hpAtLanding >= boostB.hp0 - 0.02,
    `launch=${boostB.boostAtLaunch} air=${boostB.boostMinAir}..${boostB.boostMaxAir} land=${boostB.boostAtLanding} end=${boostB.boostEnd} air=${boostB.lastAir}s`,
  );

  /* ---- Hard drop: scrub cap, chip damage, floor, invulnerability ---- */
  const cliff = await probe(QA_CLIFF, 150, { spanExtra: 40, maxSteps: 1200 });
  check(
    'hard drop: scrub clamps at 3.5% and chip deducts min(3% maxHp, 4) HP',
    seqRe.test(cliff.seq.join(',')) &&
      cliff.transitions.length <= 4 &&
      cliff.airEntries === 1 &&
      cliff.landingEntries === 1 &&
      cliff.mismatches === 0 &&
      cliff.vy < -LANDING_CHIP_VY &&
      cliff.scrub === LANDING_SCRUB_MAX &&
      near(cliff.hpAtLanding, cliff.hp0 - 3, 0.02) &&
      near(cliff.hpAtLanding, cliff.hp0 - landingChipDamage(cliff.hp0, cliff.hp0, cliff.vy), 0.02) &&
      !cliff.final.wrecked &&
      cliff.final.airState === 'grounded',
    summary(cliff) + ` air=${cliff.lastAir}s`,
  );

  const cliffFloor = await probe(QA_CLIFF, 150, {
    spanExtra: 40,
    maxSteps: 1200,
    lateHp: 17,
    lateHpGap: 0.45,
    lateHpMinAir: 1.0,
    tailSteps: 3,
  });
  check(
    'hard drop at 17 HP: chip stops at the 15% floor (15 HP), never lethal',
    cliffFloor.lateSet &&
      cliffFloor.vy < -LANDING_CHIP_VY &&
      cliffFloor.scrub === LANDING_SCRUB_MAX &&
      cliffFloor.hpAtLanding >= 14.7 &&
      cliffFloor.hpAtLanding <= 15.05 &&
      cliffFloor.hpAtLanding > 14.5 &&
      !cliffFloor.final.wrecked &&
      cliffFloor.final.airState === 'grounded',
    `late@${r(cliffFloor.lateAirTime, 2)}s gap=${r(cliffFloor.lateGap, 2)} → hp=${cliffFloor.hpAtLanding} vy=${cliffFloor.vy} scrub=${cliffFloor.scrub}`,
  );

  const cliffInvuln = await probe(QA_CLIFF, 150, {
    spanExtra: 40,
    maxSteps: 1200,
    invuln: 10,
  });
  check(
    'hard drop while respawn-invulnerable: damage suppressed, scrub still applied',
    cliffInvuln.n === 1 &&
      cliffInvuln.vy < -LANDING_CHIP_VY &&
      cliffInvuln.scrub === LANDING_SCRUB_MAX &&
      near(cliffInvuln.hpAtLanding, cliffInvuln.hp0, 0.02) &&
      cliffInvuln.impactSpikes === 0 &&
      !cliffInvuln.final.wrecked,
    `hp=${cliffInvuln.hpAtLanding}/${cliffInvuln.hp0} scrub=${cliffInvuln.scrub} spikes=${cliffInvuln.impactSpikes}`,
  );

  /* ---- RC-03: Endless seeded deck through airtimeDebug + debug hooks ---- */
  const endlessDbg = await page.evaluate(() => {
    const HD = window.__HD__;
    HD.setAirtimeProfile(null);
    HD.endlessStart(0, 5);
    const d0 = HD.airtimeDebug();
    const s = HD.snapshot();
    return {
      d0,
      world: d0.world,
      deck: d0.endlessDeck,
      deckHash: d0.endlessDeckHash,
      endless: s.endless.active,
      state: s.endless,
    };
  });
  check(
    'airtimeDebug in solo Endless reports the RC-03 deck window/hash and zero lift at s=0',
    endlessDbg.world === 'endless' &&
      endlessDbg.deck !== null &&
      endlessDbg.deck.cycle === 0 &&
      endlessDbg.deck.gentle === true &&
      endlessDbg.deck.features.length === 3 &&
      endlessDbg.deckHash === 'b8bd7faadfba3244' &&
      endlessDbg.d0.lift === 0 &&
      endlessDbg.d0.grade === 0 &&
      endlessDbg.d0.catalogHash === null &&
      endlessDbg.d0.verticalEnabled === true &&
      endlessDbg.state.verticalFeatures === true &&
      endlessDbg.state.deckHash === 'b8bd7faadfba3244' &&
      endlessDbg.state.deckFeatures === 3,
    JSON.stringify({
      deckHash: endlessDbg.deckHash,
      features: endlessDbg.deck?.features?.length,
      state: {
        deckHash: endlessDbg.state.deckHash,
        deckFeatures: endlessDbg.state.deckFeatures,
        vf: endlessDbg.state.verticalFeatures,
      },
    }),
  );

  const crestInfo = await page.evaluate(() => {
    const HD = window.__HD__;
    const d0 = HD.airtimeDebug();
    const f = d0.endlessDeck.features.find((x) => x.kind === 'crest' || x.kind === 'tabletop');
    if (!f) return null;
    const apexS = f.start + f.ramp + f.top * 0.5 + 0.01;
    // This suite runs with traffic off for the synthetic probes; turn the
    // Endless fleet back on so the traffic-height probe has cars to sample.
    HD.setTrafficEnabled(true);
    HD.endlessJump(apexS, 1.58);
    return { f, apexS };
  });
  await page.waitForTimeout(350);
  const endlessCrest = await page.evaluate((info) => {
    if (!info) return null;
    const { f, apexS } = info;
    const HD = window.__HD__;
    const d = HD.airtimeDebug();
    const sn = HD.snapshot();
    const at = HD.endlessDeckAt(apexS);
    const off = HD.endlessVerticalFeatures(false);
    const dOff = HD.airtimeDebug();
    const atOff = HD.endlessDeckAt(apexS);
    const snOff = HD.snapshot();
    const on = HD.endlessVerticalFeatures(true);
    const dOn = HD.airtimeDebug();
    const atOn = HD.endlessDeckAt(apexS);
    const cars = HD.trafficCars(false);
    const heightRows = cars
      .filter((c) => Math.abs(c.s - apexS) <= 140)
      .map((c) => ({
        s: c.s,
        dy: Math.abs((c.y ?? 0) - HD.heightAt(c.x, c.z)),
        y: c.y ?? null,
      }));
    return {
      feature: f,
      apexS,
      lift: d.lift,
      grade: d.grade,
      activeId: d.feature?.id ?? null,
      activeKind: d.feature?.kind ?? null,
      verticalEnabled: d.verticalEnabled,
      stateLift: sn.endless.featureLift,
      stateVertical: sn.endless.verticalFeatures,
      pos: sn.pos,
      heightAtCar: d.heightAtCar,
      at,
      off,
      dOffLift: dOff.lift,
      dOffGrade: dOff.grade,
      dOffActive: dOff.feature,
      dOffVertical: dOff.verticalEnabled,
      atOffLift: atOff.lift,
      atOffCanonical: atOff.canonicalLift,
      offStateLift: snOff.endless.featureLift,
      offStateVertical: snOff.endless.verticalFeatures,
      on,
      dOnLift: dOn.lift,
      atOnLift: atOn.lift,
      cars: cars.length,
      heightRows,
    };
  }, crestInfo);
  check(
    'Endless crest reports active deck feature/lift and car lands on lifted road',
    endlessCrest !== null &&
      endlessCrest.lift > 0.5 &&
      Math.abs(endlessCrest.lift - endlessCrest.at.lift) < 1e-3 &&
      Math.abs(endlessCrest.lift - endlessCrest.at.canonicalLift) < 0.08 &&
      endlessCrest.activeId === endlessCrest.feature.id &&
      endlessCrest.activeKind === endlessCrest.feature.kind &&
      endlessCrest.verticalEnabled === true &&
      endlessCrest.stateVertical === true &&
      Math.abs(endlessCrest.stateLift - endlessCrest.lift) < 0.01 &&
      Number.isFinite(endlessCrest.pos[1]) &&
      Number.isFinite(endlessCrest.heightAtCar) &&
      endlessCrest.pos.slice(0, 3).every((v) => Number.isFinite(v)),
    JSON.stringify({
      s: +(endlessCrest?.apexS ?? 0).toFixed(1),
      lift: endlessCrest?.lift,
      active: endlessCrest?.activeId,
      pos: endlessCrest?.pos,
      carY: endlessCrest?.heightAtCar,
    }),
  );
  check(
    'Endless vertical deck gate off (MP-flat path) zeroes lift/active and restores cleanly',
    endlessCrest !== null &&
      endlessCrest.off.enabled === false &&
      endlessCrest.dOffLift === 0 &&
      endlessCrest.dOffGrade === 0 &&
      endlessCrest.dOffActive === null &&
      endlessCrest.dOffVertical === false &&
      endlessCrest.atOffLift === 0 &&
      Math.abs(endlessCrest.atOffCanonical - endlessCrest.at.canonicalLift) < 1e-9 &&
      endlessCrest.offStateLift === 0 &&
      endlessCrest.offStateVertical === false &&
      endlessCrest.on.enabled === true &&
      Math.abs(endlessCrest.dOnLift - endlessCrest.lift) < 0.01 &&
      Math.abs(endlessCrest.atOnLift - endlessCrest.lift) < 0.01,
    JSON.stringify({
      off: endlessCrest?.dOffLift,
      canonical: endlessCrest?.atOffCanonical,
      on: endlessCrest?.dOnLift,
    }),
  );
  check(
    'Endless traffic y follows the lifted road height at a crest',
    endlessCrest !== null &&
      endlessCrest.cars > 0 &&
      endlessCrest.heightRows.length > 0 &&
      endlessCrest.heightRows.every((row) => Number.isFinite(row.dy) && row.dy <= 0.06),
    JSON.stringify({
      cars: endlessCrest?.cars,
      nearCrest: endlessCrest?.heightRows.length ?? 0,
      maxDy: endlessCrest && endlessCrest.heightRows.length
        ? Math.max(...endlessCrest.heightRows.map((r) => r.dy)).toFixed(4)
        : null,
    }),
  );

  const endlessSweep = await page.evaluate(() => {
    const HD = window.__HD__;
    const rows = [];
    for (let s = 1500; s <= 2350; s += 50) {
      HD.endlessJump(s, 0);
      const d = HD.airtimeDebug();
      const sn = HD.snapshot();
      const at = HD.endlessDeckAt(s);
      rows.push({
        s,
        lift: d.lift,
        grade: d.grade,
        posY: sn.pos[1],
        x: sn.pos[0],
        z: sn.pos[2],
        finite:
          Number.isFinite(d.lift) &&
          Number.isFinite(d.grade) &&
          Number.isFinite(sn.pos[1]) &&
          Number.isFinite(sn.pos[0]) &&
          Number.isFinite(sn.pos[2]) &&
          Number.isFinite(d.heightAtCar),
        active: d.feature?.id ?? null,
        canonical: at.canonicalLift,
        enabled: at.enabled,
        stateLift: sn.endless.featureLift,
        stateCycle: sn.endless.deckCycle,
        stateFeatures: sn.endless.deckFeatures,
      });
    }
    return rows;
  });
  const sweepOk =
    endlessSweep.length === 18 &&
    endlessSweep.every(
      (r) =>
        r.finite &&
        r.enabled === true &&
        Math.abs(r.lift - r.canonical) < 1e-3 &&
        Math.abs(r.lift - r.stateLift) < 0.01 &&
        r.stateFeatures >= 1,
    ) &&
    endlessSweep.some((r) => r.active !== null) &&
    endlessSweep.some((r) => r.lift > 1.5) &&
    endlessSweep.some((r) => r.lift < 0) === false;
  check(
    'Endless jump-window teleport sweep: finite pose/lift, features reported, no NaN',
    sweepOk,
    JSON.stringify({
      samples: endlessSweep.length,
      maxLift: +Math.max(...endlessSweep.map((r) => r.lift)).toFixed(2),
      active: endlessSweep.filter((r) => r.active).length,
      cycles: [...new Set(endlessSweep.map((r) => r.stateCycle))],
    }),
  );

  /* ---- RC-04: fresh-page toast DOM update + reduced-motion camera ---- */
  const page2 = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page2.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') issues.push(`[page2 ${m.type()}] ${m.text()}`);
  });
  page2.on('pageerror', (e) => issues.push(`[page2 pageerror] ${e.message}`));

  const jumpOnPage = (p, feature, kph, opts = {}) =>
    p.evaluate(
      async ([feat, cfg]) => {
        const HD = window.__HD__;
        HD.simPause(true);
        HD.setTrafficEnabled(false);
        HD.garageSelect(cfg.vehicle);
        HD.setAirtimeProfile({ baseY: 600, z0: 0, features: [feat] });
        HD.teleport(0, feat.start - 8, 0);
        HD.setInvuln(0);
        HD.setHp(9999);
        HD.debugSetMotion(0, cfg.speedMs);
        const count0 = HD.airtimeDebug().airToastCount ?? 0;
        let seenAir = false;
        let maxAir = 0;
        let maxFov = 0;
        let enabled = true;
        const DT = 1 / 120;
        for (let i = 0; i < 1400; i++) {
          const before = HD.snapshot().airState;
          const airNow = before === 'airborne' || before === 'launchPending';
          HD.simStep(DT, airNow ? { throttle: 0 } : { throttle: 1, boost: cfg.boost });
          const s = HD.snapshot();
          if (typeof s.camera?.airFovEnabled === 'boolean') enabled = s.camera.airFovEnabled;
          if (s.airState === 'airborne') {
            seenAir = true;
            if (s.airTime > maxAir) maxAir = s.airTime;
            const bonus = s.camera?.airFovBonus ?? 0;
            if (bonus > maxFov) maxFov = bonus;
          }
          if (seenAir && s.airState === 'grounded') {
            for (let j = 0; j < 12; j++) HD.simStep(DT, { throttle: 1 });
            break;
          }
        }
        await new Promise((r) => setTimeout(r, 90));
        const d = HD.airtimeDebug();
        return {
          seenAir,
          maxAir: +maxAir.toFixed(3),
          maxFov: +maxFov.toFixed(3),
          enabled,
          toastDelta: (d.airToastCount ?? 0) - count0,
          lastToast: d.lastAirToast ?? null,
        };
      },
      [
        feature,
        {
          speedMs: kph / 3.6 - (kph > 175 ? 1.0 : 0.5),
          vehicle: opts.vehicle ?? (kph > 175 ? 'muscle' : 'gt'),
          boost: !!opts.boost,
        },
      ],
    );

  try {
    await page2.goto(url, { waitUntil: 'load' });
    await page2.waitForFunction(() => window.__HD__?.snapshot().mode === 'title', null, { timeout: 20000 });
    await page2.locator('button[data-action="new"]:visible').first().click();
    await page2.waitForFunction(() => window.__HD__?.snapshot().mode === 'playing', null, { timeout: 12000 });
    await page2.waitForTimeout(2100); // let the DRIVE intro toast clear
    const observerReady = await page2.evaluate(() => {
      window.__rc04Toasts = [];
      const host = document.querySelector('.hd-toasts');
      if (!host) return false;
      const obs = new MutationObserver((muts) => {
        for (const m of muts) {
          for (const n of m.addedNodes) {
            if (n.nodeType === 1 && n.classList && n.classList.contains('hd-toast')) {
              window.__rc04Toasts.push(n.textContent ?? '');
            }
          }
        }
      });
      obs.observe(host, { childList: true });
      window.__rc04Obs = obs;
      return true;
    });
    const noJump = await jumpOnPage(page2, QA_CREST, 110);
    const afterNoJump = await page2.evaluate(() => ({
      dom: window.__rc04Toasts.slice(),
      count: window.__HD__.airtimeDebug().airToastCount,
    }));
    const counted = await jumpOnPage(page2, QA_TABLETOP, 215, { vehicle: 'muscle', boost: true });
    const afterCounted = await page2.evaluate(() => ({
      dom: window.__rc04Toasts.slice(),
      count: window.__HD__.airtimeDebug().airToastCount,
      last: window.__HD__.airtimeDebug().lastAirToast,
    }));
    check(
      'RC-04 toast DOM: no jump = 0 updates; one counted jump = 1 toast element matching copy',
      observerReady &&
        noJump.seenAir === false &&
        noJump.toastDelta === 0 &&
        afterNoJump.dom.length === 0 &&
        counted.seenAir === true &&
        counted.maxAir >= 1.2 &&
        counted.toastDelta === 1 &&
        afterCounted.count - afterNoJump.count === 1 &&
        afterCounted.dom.length === 1 &&
        afterCounted.dom[0] === counted.lastToast &&
        afterCounted.dom[0] === afterCounted.last &&
        toastRe.test(afterCounted.dom[0] ?? ''),
      JSON.stringify({ noJump, counted: { ...counted, lastToast: undefined }, afterNoJump, afterCounted }),
    );

    await page2.emulateMedia({ reducedMotion: 'reduce' });
    await page2.reload({ waitUntil: 'load' });
    await page2.waitForFunction(() => window.__HD__?.snapshot().mode === 'title', null, { timeout: 20000 });
    await page2.locator('button[data-action="new"]:visible').first().click();
    await page2.waitForFunction(() => window.__HD__?.snapshot().mode === 'playing', null, { timeout: 12000 });
    const rmInfo = await page2.evaluate(() => ({
      snapEnabled: window.__HD__.snapshot().camera?.airFovEnabled,
      camEnabled: window.__HD__.cameraClearance?.().airFovEnabled,
    }));
    const rmJump = await jumpOnPage(page2, QA_TABLETOP, 215, { vehicle: 'muscle', boost: true });
    check(
      'RC-04 reduced motion: airborne FOV widen off (flattens to 0 deg) while the jump still happens',
      rmInfo.snapEnabled === false &&
        rmInfo.camEnabled === false &&
        rmJump.seenAir === true &&
        rmJump.maxAir >= 1.2 &&
        rmJump.maxFov === 0 &&
        rmJump.enabled === false,
      JSON.stringify({ rmInfo, rmJump }),
    );
    await page2.evaluate(() => window.__rc04Obs?.disconnect?.());
  } finally {
    await page2.close().catch(() => {});
  }
} catch (err) {
  check('browser probe run completed', false, String(err?.message ?? err).split('\n')[0]);
  if (page) await page.close().catch(() => {});
} finally {
  if (browser) await browser.close().catch(() => {});
}

const failed = checks.filter((c) => !c.ok);
if (issues.length) {
  console.log(`--- ${issues.length} console issue(s) ---`);
  for (const issue of issues.slice(0, 30)) console.log(issue);
}
if (failed.length || issues.length) {
  console.log(`AIRTIME QA FAIL — ${failed.length} check(s), ${issues.length} console issue(s)`);
  process.exitCode = 1;
} else {
  console.log(`AIRTIME QA PASS — ${checks.length} checks, 0 console issues`);
}
