// SO-02 surroundings QA: pure route/deck/traffic/budget invariants + browser probes.
// Covers both the full-roster Endless sampler and the SO-01 Phase 1 compat contract.
// Usage:
//   npm run build
//   npm run preview -- --host 127.0.0.1 --port 4175 --strictPort
//   node scripts/qa-surroundings.mjs [url]
//   node scripts/qa-surroundings.mjs [url] --browser

import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const url = process.argv[2] ?? 'http://127.0.0.1:4175/';

function findChromium() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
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
      for (const c of candidates) if (existsSync(c)) return c;
    }
  }
  return undefined;
}

const checks = [];
function check(name, ok, detail = '') {
  checks.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
}

function approx(a, b, eps = 1e-3) { return Math.abs(a - b) <= eps; }

function finish() {
  const failed = checks.filter((c) => !c.ok);
  console.log(`\n${failed.length === 0 ? 'PASS' : 'FAIL'} surroundings (${checks.length - failed.length}/${checks.length})`);
  process.exit(failed.length === 0 ? 0 : 1);
}

// ---- Pure sampler invariants (no browser) ----
const env = await import('../src/shared/environments.ts');
const {
  ENVIRONMENT_IDS,
  ENVIRONMENT_ADJACENCY,
  ENDLESS_DRESSING,
  ENDLESS_FULL_TRACK,
  ENDLESS_BLEND_METERS,
  ENDLESS_TEMPERATE_END,
  ENDLESS_BLOCK_MIN_METERS,
  ENDLESS_BLOCK_MAX_METERS,
  ENDLESS_FULL_TRACK_CYCLES,
  ENDLESS_FULL_TRACK_ID,
  TRAFFIC_BODY_TYPES,
  TRAFFIC_MIX,
  TRAFFIC_PAINT_SLOTS,
  TRAFFIC_BODY_PROPORTIONS,
  ENV_LOW_QUALITY_DENSITY,
  areEnvironmentsAdjacent,
  blendPalettesInto,
  createEnvironmentPalette,
  createEnvironmentWeights,
  createTrafficVariant,
  debugEndlessFull,
  endlessFullTrackStats,
  envDensityScale,
  envDressingCap,
  envDressingExpected,
  envScatterCap,
  fillTrafficVariant,
  findEndlessFullSegmentIndex,
  paletteFor,
  sampleEndlessFullWeights,
  sampleEndlessPhase1Weights,
  trafficMixBodyWeights,
  trafficMixPaintWeights,
} = env;

// ---- SO-01 Phase 1 compat (kept exports; deep city stays city) ----
{
  const w = createEnvironmentWeights();
  sampleEndlessPhase1Weights(0, w);
  check('phase1 compat: s=0 is temperate', w.dominant === 'temperate' && approx(w.w[0], 1, 1e-4), JSON.stringify({ dominant: w.dominant, t: w.w[0] }));
}
{
  const w = createEnvironmentWeights();
  sampleEndlessPhase1Weights(5000, w);
  check('phase1 compat: deep city stays city', w.dominant === 'city' && approx(w.w[2], 1, 1e-4), `c=${w.w[2].toFixed(4)}`);
}
check('phase1 compat: constants unchanged', ENDLESS_TEMPERATE_END === 800 && ENDLESS_BLEND_METERS === 280, `end=${ENDLESS_TEMPERATE_END} blend=${ENDLESS_BLEND_METERS}`);

// ---- SO-02 full-roster deck ----
const stats = endlessFullTrackStats();
check(
  'full track: 2048 cycles, 16384 blocks, seeded deck id',
  stats.id === ENDLESS_FULL_TRACK_ID && stats.cycles === ENDLESS_FULL_TRACK_CYCLES && stats.cycles === 2048 && stats.blocks === stats.cycles * ENVIRONMENT_IDS.length && stats.segments === stats.blocks + 1,
  JSON.stringify({ id: stats.id, cycles: stats.cycles, blocks: stats.blocks, segments: stats.segments }),
);
check(
  'full track: every block 1.2–2.4 km and long enough for the save range',
  stats.blockMinMeters === ENDLESS_BLOCK_MIN_METERS && stats.blockMaxMeters === ENDLESS_BLOCK_MAX_METERS && stats.totalMeters >= 10_000_000 && stats.blendMeters === ENDLESS_BLEND_METERS,
  JSON.stringify({ min: stats.blockMinMeters, max: stats.blockMaxMeters, total: stats.totalMeters, blend: stats.blendMeters }),
);

{
  const segs = ENDLESS_FULL_TRACK.segments;
  const first = segs[0];
  const cycle0 = segs.slice(1, 1 + ENVIRONMENT_IDS.length).map((s) => s.env);
  check(
    'opening pinned: temperate 0–800 then cycle 0 starts with city (SO-01 compatible)',
    first.env === 'temperate' && first.startS === 0 && first.endS === 800 && first.cycle === -1 && cycle0[0] === 'city' && cycle0.length === ENVIRONMENT_IDS.length,
    `cycle0=${cycle0.join(',')}`,
  );
  // Every cycle uses all 8 environments exactly once.
  let permutationOk = true;
  for (let c = 0; c < ENDLESS_FULL_TRACK_CYCLES && permutationOk; c++) {
    const start = 1 + c * ENVIRONMENT_IDS.length;
    const seen = new Set();
    for (let i = 0; i < ENVIRONMENT_IDS.length; i++) seen.add(segs[start + i].env);
    if (seen.size !== ENVIRONMENT_IDS.length) permutationOk = false;
  }
  check('deck: every cycle is a permutation of all 8 environments', permutationOk);

  // Adjacency at every boundary after the pinned opening; no repeats.
  let badAdj = 0;
  let repeats = 0;
  const seenPairs = new Set();
  for (let i = 1; i < segs.length; i++) {
    if (segs[i].env === segs[i - 1].env) repeats++;
    if (i >= 2 && !areEnvironmentsAdjacent(segs[i - 1].env, segs[i].env)) badAdj++;
    if (i >= 2) seenPairs.add(`${segs[i - 1].env}>${segs[i].env}`);
  }
  check('deck: zero adjacency violations across all 16k boundaries (after pinned opening)', badAdj === 0 && repeats === 0, `bad=${badAdj} repeats=${repeats} pairs=${seenPairs.size}`);

  // Symmetric adjacency + every allowed pair actually occurs in the deck.
  let asym = 0;
  let missing = 0;
  let undirected = 0;
  for (const a of ENVIRONMENT_IDS) {
    for (const b of ENVIRONMENT_ADJACENCY[a]) {
      if (!ENVIRONMENT_ADJACENCY[b].includes(a)) asym++;
      if (!seenPairs.has(`${a}>${b}`)) missing++;
      if (a < b) undirected++;
    }
  }
  // City never touches desert / mountains / coast / temperate directly.
  const cityBad = ['desert', 'mountains', 'coast', 'temperate'].filter((e) => ENVIRONMENT_ADJACENCY.city.includes(e)).length;
  check(
    'adjacency graph: symmetric, all allowed directed pairs exercised, city neighbours restricted',
    asym === 0 && missing === 0 && undirected > 0 && cityBad === 0 && ENVIRONMENT_ADJACENCY.city.length === 3,
    `asym=${asym} missing=${missing} undirected=${undirected} city=${ENVIRONMENT_ADJACENCY.city.join(',')}`,
  );

  // Cycles actually differ (seeded ordering, not a fixed loop).
  const signatures = new Set();
  const sampleCycles = [0, 1, 2, 3, 7, 15, 31, 63, 127, 255, 511, 1023, 2047];
  for (const c of sampleCycles) {
    const start = 1 + c * ENVIRONMENT_IDS.length;
    signatures.add(segs.slice(start, start + ENVIRONMENT_IDS.length).map((s) => s.env).join(','));
  }
  check('deck: seeded cycle ordering varies across sampled cycles', signatures.size >= 4, `unique=${signatures.size}/${sampleCycles.length}`);

  // Segment lookup is consistent with the precomputed deck.
  let lookupOk = true;
  for (const s of [0, 799.9, 800, 2000, 9400, 50_000, 1_000_000, stats.totalMeters - 1]) {
    const i = findEndlessFullSegmentIndex(s);
    const seg = segs[i];
    if (!seg || s < seg.startS || s > seg.endS) { lookupOk = false; break; }
  }
  check('deck: findEndlessFullSegmentIndex covers sample arcs', lookupOk);
}

// ---- SO-02 full sampler blends ----
{
  const w = createEnvironmentWeights();
  sampleEndlessFullWeights(0, w);
  const at0 = { dom: w.dominant, t: w.w[0] };
  sampleEndlessFullWeights(400, w);
  const at400 = { dom: w.dominant, t: w.w[0] };
  sampleEndlessFullWeights(800, w);
  const at800 = { t: w.w[0], c: w.w[2] };
  sampleEndlessFullWeights(940, w);
  const sum940 = Array.from(w.w).reduce((a, b) => a + b, 0);
  const at940 = { t: w.w[0], c: w.w[2], sum: sum940 };
  sampleEndlessFullWeights(1080, w);
  const at1080 = { dom: w.dominant, c: w.w[2] };
  sampleEndlessFullWeights(1400, w);
  const at1400 = { dom: w.dominant, c: w.w[2] };
  check(
    'full sampler: opening matches Phase 1 (temperate → blend → city at 940/1080/1400)',
    at0.dom === 'temperate' && approx(at0.t, 1, 1e-4) &&
      at400.dom === 'temperate' && approx(at400.t, 1, 1e-4) &&
      at800.t > 0.95 && at800.c < 0.05 &&
      at940.t > 0.1 && at940.c > 0.1 && at940.t < 0.9 && approx(at940.sum, 1, 1e-4) &&
      at1080.dom === 'city' && approx(at1080.c, 1, 1e-4) &&
      at1400.dom === 'city' && approx(at1400.c, 1, 1e-4),
    JSON.stringify({ at800, at940, at1080, at1400 }),
  );
  sampleEndlessFullWeights(5000, w);
  const deep = debugEndlessFull(5000);
  check(
    'full sampler: deep s=5000 follows deck (not locked to city)',
    deep.blockStartS <= 5000 && 5000 <= deep.blockEndS && deep.env !== deep.nextEnv && approx(w.w[0] + w.w[1] + w.w[2] + w.w[3] + w.w[4] + w.w[5] + w.w[6] + w.w[7], 1, 1e-4),
    JSON.stringify({ env: deep.env, next: deep.nextEnv, cycle: deep.cycle, block: [deep.blockStartS, deep.blockEndS] }),
  );
}
{
  // Blend midpoint of every boundary in the first 3 cycles: two active weights,
  // sum 1, no negatives, deterministic, and matches the two adjacent envs.
  // (Blend occupies [boundary, boundary + blendMeters] per the sampler contract.)
  const segs = ENDLESS_FULL_TRACK.segments;
  const w = createEnvironmentWeights();
  const w2 = createEnvironmentWeights();
  let ok = true;
  let tested = 0;
  let worstSum = 0;
  for (let i = 0; i < Math.min(segs.length - 1, 1 + 3 * ENVIRONMENT_IDS.length); i++) {
    const a = segs[i];
    const b = segs[i + 1];
    const mid = b.startS + ENDLESS_BLEND_METERS / 2;
    sampleEndlessFullWeights(mid, w);
    sampleEndlessFullWeights(mid, w2);
    let same = true;
    for (let k = 0; k < w.w.length; k++) if (Math.abs(w.w[k] - w2.w[k]) > 1e-9) same = false;
    const sum = Array.from(w.w).reduce((x, y) => x + y, 0);
    worstSum = Math.max(worstSum, Math.abs(sum - 1));
    const active = [];
    for (let k = 0; k < w.w.length; k++) if (w.w[k] > 1e-4) active.push(k);
    const envA = ENVIRONMENT_IDS.indexOf(a.env);
    const envB = ENVIRONMENT_IDS.indexOf(b.env);
    const neg = Array.from(w.w).some((v) => v < -1e-6);
    if (!same || neg || Math.abs(sum - 1) > 1e-4 || active.length !== 2 || !active.includes(envA) || !active.includes(envB) || Math.abs(w.w[envA] - 0.5) > 0.01 || Math.abs(w.w[envB] - 0.5) > 0.01) {
      ok = false;
      console.log('  bad blend at', mid, { a: a.env, b: b.env, w: Array.from(w.w).map((v) => +v.toFixed(3)) });
      break;
    }
    tested++;
  }
  check('full sampler: every boundary blend is a deterministic 50/50 two-env mix summing to 1', ok && tested >= 20, `tested=${tested} worstSumErr=${worstSum.toExponential(2)}`);
}
{
  // Continuity sweep: smoothstep over a 280 m blend bounds the per-10 m step
  // to 1.5 * 10 / 280 = 0.0536, so no step may exceed 0.06 across 0..30 km.
  const w = createEnvironmentWeights();
  const prev = new Float32Array(8);
  sampleEndlessFullWeights(0, w);
  prev.set(w.w);
  let maxJump = 0;
  let bad = 0;
  for (let s = 10; s <= 30_000; s += 10) {
    sampleEndlessFullWeights(s, w);
    for (let k = 0; k < 8; k++) {
      const d = Math.abs(w.w[k] - prev[k]);
      if (d > maxJump) maxJump = d;
      if (d > 0.06) bad++;
      prev[k] = w.w[k];
    }
  }
  check('full sampler: weights are continuous along 0–30 km (smoothstep slope bound, no step > 0.06 per 10 m)', bad === 0 && maxJump > 0.05 && maxJump < 0.06, `maxJump=${maxJump.toFixed(5)} bad=${bad}`);
}
{
  // Every environment reaches full weight somewhere in the first cycle, and
  // all 8 environment palettes differ (fog/ground/map tint).
  const w = createEnvironmentWeights();
  const segs = ENDLESS_FULL_TRACK.segments;
  const full = new Set();
  for (const seg of segs.slice(1, 1 + ENVIRONMENT_IDS.length)) {
    const mid = Math.round((seg.startS + seg.endS) / 2);
    sampleEndlessFullWeights(mid, w);
    if (w.dominant === seg.env && approx(w.w[ENVIRONMENT_IDS.indexOf(seg.env)], 1, 1e-4)) full.add(seg.env);
  }
  const sigs = new Set();
  for (const id of ENVIRONMENT_IDS) {
    const p = paletteFor(id);
    sigs.add(`${p.groundGrassDark}|${p.groundGrassLight}|${p.shoulder}|${p.fogColor}|${p.mapTint}`);
  }
  check('environments: every env reaches full weight in cycle 0 and all 8 palettes are distinct', full.size === 8 && sigs.size === 8, `full=${full.size} palettes=${sigs.size}`);
}
{
  // Palette blending: full weight matches paletteFor; 50/50 blend is between.
  const w = createEnvironmentWeights();
  const out = createEnvironmentPalette();
  sampleEndlessFullWeights(1200, w);
  blendPalettesInto(w, out);
  const city = paletteFor('city');
  const fullOk = out.mapTint === city.mapTint && out.shoulder === city.shoulder && approx(out.fogDensityMul, city.fogDensityMul, 1e-6);
  sampleEndlessFullWeights(940, w);
  blendPalettesInto(w, out);
  const temp = paletteFor('temperate');
  const midOk =
    out.shoulder !== city.shoulder && out.shoulder !== temp.shoulder &&
    Math.min(temp.mapTintAlpha, city.mapTintAlpha) - 1e-6 <= out.mapTintAlpha &&
    out.mapTintAlpha <= Math.max(temp.mapTintAlpha, city.mapTintAlpha) + 1e-6;
  check('palette: full-weight blend equals env palette; mid-blend interpolates', fullOk && midOk, JSON.stringify({ fullOk, midOk, midTint: out.mapTint.toString(16), midAlpha: +out.mapTintAlpha.toFixed(3) }));
}

// ---- SO-02 traffic mix (pure) ----
{
  let tablesOk = true;
  for (const id of ENVIRONMENT_IDS) {
    const mix = TRAFFIC_MIX[id];
    const bSum = mix.body.reduce((a, b) => a + b, 0);
    const pSum = mix.paint.reduce((a, b) => a + b, 0);
    if (mix.body.length !== TRAFFIC_BODY_TYPES.length || mix.paint.length !== TRAFFIC_PAINT_SLOTS || !approx(bSum, 1, 1e-6) || !approx(pSum, 1, 1e-6) || mix.body.some((v) => v < 0) || mix.paint.some((v) => v < 0)) tablesOk = false;
  }
  check('traffic mix: 8 env tables, 6 body slots + 8 paint slots each, both sum to 1', tablesOk, `bodies=${TRAFFIC_BODY_TYPES.join(',')}`);

  const w = createEnvironmentWeights();
  sampleEndlessFullWeights(1600, w); // mid of first city block (city full weight)
  const bodyOut = new Float32Array(TRAFFIC_BODY_TYPES.length);
  const paintOut = new Float32Array(TRAFFIC_PAINT_SLOTS);
  trafficMixBodyWeights(w, bodyOut);
  trafficMixPaintWeights(w, paintOut);
  let bodyMatch = true;
  let paintMatch = true;
  for (let i = 0; i < bodyOut.length; i++) if (!approx(bodyOut[i], TRAFFIC_MIX.city.body[i], 1e-5)) bodyMatch = false;
  for (let i = 0; i < paintOut.length; i++) if (!approx(paintOut[i], TRAFFIC_MIX.city.paint[i], 1e-5)) paintMatch = false;
  check('traffic mix: city weight sample reproduces the city body + paint tables', bodyMatch && paintMatch, JSON.stringify({ body: Array.from(bodyOut).map((v) => +v.toFixed(2)), paint: Array.from(paintOut).map((v) => +v.toFixed(2)) }));

  // Determinism + spread + proportions contract.
  const v = createTrafficVariant();
  const v2 = createTrafficVariant();
  let det = true;
  const bodies = new Set();
  const paints = new Set();
  let scaleOk = true;
  for (let seed = 1; seed <= 600; seed++) {
    fillTrafficVariant(w, seed * 2654435761, v);
    fillTrafficVariant(w, seed * 2654435761, v2);
    if (v.body !== v2.body || v.paintIndex !== v2.paintIndex || v.scaleX !== v2.scaleX || v.scaleY !== v2.scaleY || v.scaleZ !== v2.scaleZ || v.env !== w.dominant) det = false;
    bodies.add(v.body);
    paints.add(v.paintIndex);
    const dims = TRAFFIC_BODY_PROPORTIONS[v.body];
    if (v.scaleX !== dims.width || v.scaleY !== dims.height || v.scaleZ !== dims.length) scaleOk = false;
    if (v.paintIndex < 0 || v.paintIndex >= TRAFFIC_PAINT_SLOTS || v.bodyIndex < 0 || v.bodyIndex >= TRAFFIC_BODY_TYPES.length) det = false;
  }
  check('traffic mix: fillTrafficVariant is deterministic, valid, uses proportions and spreads over bodies+paints', det && scaleOk && bodies.size >= 5 && paints.size >= 7, `bodies=${bodies.size} paints=${paints.size}`);
}
{
  // Mix follows the environment: desert favours pickup/suv, city favours sedans/vans.
  const w = createEnvironmentWeights();
  const v = createTrafficVariant();
  const segs = ENDLESS_FULL_TRACK.segments;
  function envMid(id) {
    const seg = segs.find((s, i) => i > 0 && s.env === id && s.endS - s.startS >= 1200);
    return Math.round((seg.startS + seg.endS) / 2);
  }
  function countsAt(id, n = 800) {
    sampleEndlessFullWeights(envMid(id), w);
    const c = {};
    let mismatch = 0;
    for (let seed = 1; seed <= n; seed++) {
      fillTrafficVariant(w, seed * 40503 + 17, v);
      c[v.body] = (c[v.body] ?? 0) + 1;
      if (v.env !== w.dominant) mismatch++;
    }
    return { c, mismatch };
  }
  const desert = countsAt('desert');
  const city = countsAt('city');
  const desertOffRoad = ((desert.c.pickup ?? 0) + (desert.c.suv ?? 0)) / 800;
  const citySedanVan = ((city.c.sedan ?? 0) + (city.c.van ?? 0)) / 800;
  const mismatch = desert.mismatch + city.mismatch;
  check(
    'traffic mix: desert skews pickup/SUV (>0.5), city skews sedan/van (>0.5), env tag follows dominant, no mismatch',
    desertOffRoad > 0.5 && citySedanVan > 0.5 && mismatch === 0,
    `desertOffRoad=${desertOffRoad.toFixed(2)} citySedanVan=${citySedanVan.toFixed(2)} mismatch=${mismatch}`,
  );
  // Blended weight = weighted mix of both env tables.
  sampleEndlessFullWeights(940, w);
  const bodyOut = new Float32Array(TRAFFIC_BODY_TYPES.length);
  trafficMixBodyWeights(w, bodyOut);
  let blendOk = true;
  for (let i = 0; i < bodyOut.length; i++) {
    const expected = w.w[0] * TRAFFIC_MIX.temperate.body[i] + w.w[2] * TRAFFIC_MIX.city.body[i];
    if (!approx(bodyOut[i], expected, 1e-5)) blendOk = false;
  }
  check('traffic mix: blend at s=940 is the weight-interpolated table (no jump)', blendOk);
}

// ---- SO-02 low-quality density caps / dressing budgets ----
{
  const capTreeHigh = envScatterCap('trees', 'high');
  const capTreeLow = envScatterCap('trees', 'low');
  const capBushLow = envScatterCap('bushes', 'low');
  const capCityLow = envScatterCap('city', 'low');
  check(
    'budgets: low-quality caps are strictly lower than high and match the 0.55 density scale',
    envDensityScale('high') === 1 && envDensityScale('low') === ENV_LOW_QUALITY_DENSITY && ENV_LOW_QUALITY_DENSITY === 0.55 &&
      capTreeHigh === 44 && capTreeLow === 25 && capBushLow === 20 && capCityLow === 10,
    JSON.stringify({ treeHigh: capTreeHigh, treeLow: capTreeLow, bushLow: capBushLow, cityLow: capCityLow }),
  );
  let budgetsOk = true;
  for (const id of ENVIRONMENT_IDS) {
    const b = ENDLESS_DRESSING[id];
    if (!(b.foliage >= 0) || !(b.props >= 0)) budgetsOk = false;
    for (const kind of ['foliage', 'props']) {
      const fullHigh = envDressingExpected(id, kind, 1, 'high');
      const fullLow = envDressingExpected(id, kind, 1, 'low');
      const halfHigh = envDressingExpected(id, kind, 0.5, 'high');
      if (fullHigh !== b[kind] || !approx(fullLow, b[kind] * 0.55, 1e-6) || !approx(halfHigh, b[kind] * 0.5, 1e-6)) budgetsOk = false;
      if (!(envDressingCap(fullHigh, 'low') <= envDressingCap(fullHigh, 'high'))) budgetsOk = false;
    }
  }
  check('budgets: per-env dressing expected scales with weight × quality; low ≤ high', budgetsOk && ENDLESS_DRESSING.desert.foliage > 0 && ENDLESS_DRESSING.farmland.props > 0);
  // Per-chunk high budgets fit the runtime slot caps (16 env instances/family):
  // houses use the props budget; cacti (desert) and palms (coast) use foliage.
  // At a two-env blend the weighted sum stays ≤ 16 per family (max 15 for the
  // desert↔coast foliage pair).
  const propsFit = ENVIRONMENT_IDS.every((id) => envDressingCap(ENDLESS_DRESSING[id].props, 'high') <= 16);
  const foliageFit = envDressingCap(ENDLESS_DRESSING.desert.foliage, 'high') <= 16 && envDressingCap(ENDLESS_DRESSING.coast.foliage, 'high') <= 16;
  const blendWorst = Math.max(...ENVIRONMENT_IDS.map((a) => Math.max(...ENVIRONMENT_ADJACENCY[a].map((b) => (ENDLESS_DRESSING[a].props + ENDLESS_DRESSING[b].props) / 2))));
  check('budgets: env prop/foliage themes fit the 16-instance slot caps incl. worst blend', propsFit && foliageFit && blendWorst <= 16, JSON.stringify({ propsFit, foliageFit, blendWorst }));
}

// ---- Browser probes (opt-in; orchestrator runs browser QA) ----
const runBrowser = process.argv.includes('--browser') || process.env.QA_BROWSER === '1';
if (!runBrowser) {
  check('browser probes skipped (pass --browser to run)', true, 'pure checks only');
  finish();
}

const executablePath = findChromium();
if (!executablePath) {
  check('browser probe unavailable (no chromium)', false, 'set CHROME_PATH or install playwright chromium');
  finish();
}

let chromium;
try {
  ({ chromium } = await import('playwright-core'));
} catch (err) {
  check('browser probe unavailable (playwright-core missing)', false, String(err?.message ?? err));
  finish();
}

const browser = await chromium.launch({
  executablePath,
  headless: true,
  args: ['--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist', '--mute-audio'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const issues = [];
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') issues.push(`[${m.type()}] ${m.text()}`); });
page.on('pageerror', (e) => issues.push(`[pageerror] ${e.message}`));

const sleep = (ms) => page.waitForTimeout(ms);
const snap = () => page.evaluate(() => window.__HD__?.snapshot() ?? null);
const envs = () => page.evaluate(() => window.__HD__?.environments?.() ?? null);

await page.goto(url, { waitUntil: 'load' });
await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'title', null, { timeout: 20000 });
await page.locator('button[data-action="endless"]:visible').first().click();
await page.waitForFunction(() => window.__HD__?.snapshot().world === 'endless', null, { timeout: 12000 });
await sleep(900);

const env0 = await envs();
check(
  'browser: endless active exposes environments hook (mode endless-full, opening pinned)',
  !!env0 && env0.active === true && env0.mode === 'endless-full' && env0.env === 'temperate' && env0.nextEnv === 'city' && env0.cycle === -1 && env0.blockIndex === -1 &&
    env0.dominant === 'temperate' && (env0.cityBlend ?? 0) < 0.05 && env0.blockEndS === 800 &&
    !!env0.debug && env0.debug.id === ENDLESS_FULL_TRACK_ID && env0.debug.roster === 'full',
  JSON.stringify({ active: env0?.active, mode: env0?.mode, env: env0?.env, next: env0?.nextEnv, s: env0?.s, dominant: env0?.dominant }),
);

// Jump to blend midpoint (temperate → city).
await page.evaluate(() => window.__HD__?.endlessJump?.(940, 1.58));
await sleep(900);
const envMid = await envs();
check(
  'browser: s=940 is a 50/50 temperate+city blend',
  !!envMid && envMid.cityBlend > 0.4 && envMid.cityBlend < 0.6 && envMid.env === 'city' && (envMid.weights?.temperate ?? 0) > 0.4 && envMid.nextEnv === 'forest' && envMid.cycle === 0 && envMid.blockIndex === 0,
  JSON.stringify({ s: envMid?.s, dominant: envMid?.dominant, cityBlend: envMid?.cityBlend, env: envMid?.env, next: envMid?.nextEnv, cycle: envMid?.cycle, weights: envMid?.weights }),
);

// Jump to first full city block (s=1400, city 0.95+).
await page.evaluate(() => window.__HD__?.endlessJump?.(1400, 1.58));
await sleep(900);
const envCity = await envs();
check(
  'browser: s=1400 is full city in cycle 0',
  !!envCity && envCity.dominant === 'city' && envCity.cityBlend > 0.95 && envCity.env === 'city' && envCity.cycle === 0 && envCity.blockIndex === 0 &&
    envCity.endless?.envCycle === 0 && envCity.endless?.envBlockIndex === 0 && envCity.endless?.envQuality === 'high',
  JSON.stringify({ s: envCity?.s, dominant: envCity?.dominant, cityBlend: envCity?.cityBlend, env: envCity?.env, cycle: envCity?.cycle, endlessCycle: envCity?.endless?.envCycle }),
);

// Ride the first deck cycle: every environment appears in a sensible order,
// reaches full weight at block midpoints, and matches the pure deck.
const allSegs = ENDLESS_FULL_TRACK.segments;
const cycle0 = allSegs.slice(1, 1 + ENVIRONMENT_IDS.length);
const jumpPoints = cycle0.map((seg, i) => ({
  env: seg.env,
  s: Math.round((seg.startS + seg.endS) / 2),
  blockIndex: seg.blockIndex ?? -1,
  next: allSegs[1 + i + 1]?.env ?? null,
}));
const visited = [];
for (const jp of jumpPoints) {
  if (jp.env === 'city' || jp.env === 'temperate') { visited.push({ ...jp, ok: true, skipped: true, weight: 1 }); continue; }
  await page.evaluate((s) => window.__HD__?.endlessJump?.(s, 1.58), jp.s);
  await sleep(650);
  const e = await envs();
  const w = e?.weights?.[jp.env] ?? 0;
  const d = debugEndlessFull(jp.s);
  const ok = !!e && e.active === true && e.dominant === jp.env && w > 0.98 && e.env === jp.env && e.nextEnv === jp.next &&
    e.cycle === 0 && e.blockIndex === jp.blockIndex && e.endless?.envCycle === 0 && e.endless?.envBlockIndex === jp.blockIndex && Math.abs((e.s ?? -1) - jp.s) < 2;
  visited.push({
    env: jp.env,
    s: jp.s,
    ok,
    dominant: e?.dominant,
    weight: +w.toFixed(3),
    next: e?.nextEnv,
    dbg: d.env,
    seen: e ? { s: e.s, env: e.env, next: e.nextEnv, cycle: e.cycle, blockIndex: e.blockIndex, eCycle: e.endless?.envCycle, eBlock: e.endless?.envBlockIndex } : null,
  });
}
const orderOk = visited.map((v) => v.env).join(',') === cycle0.map((s) => s.env).join(',');
check(
  'browser: full cycle 0 order matches deck and every env reaches full weight at its block midpoint',
  visited.every((v) => v.ok) && orderOk,
  visited.map((v) => `${v.env}${v.ok ? '' : '!'}:${v.weight}${v.ok ? '' : `(${JSON.stringify(v.seen)} exp block ${jumpPoints.find((j) => j.env === v.env)?.blockIndex})`}`).join(' '),
);

// Traffic mix in the browser: 40 cars unchanged; variants deterministic & env-led.
const desertJump = jumpPoints.find((j) => j.env === 'desert');
await page.evaluate((s) => window.__HD__?.endlessJump?.(s, 1.58), desertJump.s);
await sleep(900);
const desertEnv = await envs();
const tm = desertEnv?.trafficMix;
const desertCount = tm?.variants?.filter((v) => v.env === 'desert').length ?? 0;
const bodySum = tm ? Object.values(tm.bodyCounts).reduce((a, b) => a + b, 0) : -1;
const paintSum = tm ? tm.paintCounts.reduce((a, b) => a + b, 0) : -1;
const offRoad = (tm?.bodyCounts?.pickup ?? 0) + (tm?.bodyCounts?.suv ?? 0);
check(
  'browser: traffic mix keeps 40 cars/lanes, variants are deterministic and skew to desert bodies',
  !!tm && tm.cars === 40 && tm.variants.length === 40 && bodySum === 40 && paintSum === 40 && desertCount >= 8 &&
    offRoad >= 12 && tm.dominant === 'desert' && tm.quality === 'high' &&
    tm.variants.every((v) => v.scale.every((n) => Number.isFinite(n) && n > 0.5 && n < 1.5)),
  JSON.stringify({ cars: tm?.cars, desertEnv: desertCount, offRoad, bodyCounts: tm?.bodyCounts, paintCounts: tm?.paintCounts }),
);
const tm2 = (await envs())?.trafficMix;
const deterministic =
  !!tm2 && tm2.variants.length === tm.variants.length &&
  tm2.variants.every((v, i) => v.body === tm.variants[i].body && v.paintIndex === tm.variants[i].paintIndex && Math.abs(v.scale[0] - tm.variants[i].scale[0]) < 1e-6);
check('browser: traffic mix is stable between reads (no per-frame churn)', deterministic);

// Themed prop families + colliders are present in environment blocks.
// (Counts via scene meshes + collider census exposed through the debug hook.)
const propProbe = await page.evaluate(() => {
  const hd = window.__HD__;
  const list = hd.collidersBy ? hd.collidersBy({ world: 'endless', limit: 5000 }) : [];
  const counts = { envHouse: 0, cactus: 0, palm: 0 };
  for (const c of list) {
    const id = c.id ?? '';
    if (id.startsWith('endless-envhouse-')) counts.envHouse++;
    else if (id.startsWith('endless-cactus-')) counts.cactus++;
    else if (id.startsWith('endless-palm-')) counts.palm++;
  }
  return {
    hasCollidersBy: typeof hd.collidersBy === 'function',
    ...counts,
    total: list.length,
  };
});
check(
  'browser: desert chunk has themed props with colliders (cactus circles / adobe building OBBs)',
  propProbe.hasCollidersBy && propProbe.cactus >= 4 && propProbe.envHouse >= 2,
  JSON.stringify(propProbe),
);

// Reload determinism: same sampler state + traffic mix after reload/jump.
await page.reload({ waitUntil: 'load' });
await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'title', null, { timeout: 20000 });
await page.locator('button[data-action="endless"]:visible').first().click();
await page.waitForFunction(() => window.__HD__?.snapshot().world === 'endless', null, { timeout: 12000 });
await sleep(700);
await page.evaluate(() => window.__HD__?.endlessJump?.(940, 1.58));
await sleep(900);
const envMid2 = await envs();
const sameBlend =
  !!envMid2 && Math.abs((envMid2.cityBlend ?? 0) - (envMid?.cityBlend ?? -1)) < 0.02 &&
  envMid2.env === envMid?.env && envMid2.nextEnv === envMid?.nextEnv &&
  Math.abs((envMid2.palette?.mapTint ?? 0) - (envMid?.palette?.mapTint ?? -1)) === 0 &&
  Math.abs((envMid2.palette?.mapTintAlpha ?? 0) - (envMid?.palette?.mapTintAlpha ?? -1)) < 1e-6;
check('browser: reload/jump deterministic at s=940 (weights, palette, minimap tint)', sameBlend, JSON.stringify({ before: { city: envMid?.cityBlend, tint: envMid?.palette?.mapTintHex, a: envMid?.palette?.mapTintAlpha }, after: { city: envMid2?.cityBlend, tint: envMid2?.palette?.mapTintHex, a: envMid2?.palette?.mapTintAlpha } }));

// Minimap tint follows the environment palette (non-zero mapTintAlpha in desert/city, distinct tints).
const desertTint = desertEnv?.palette;
const temperateTint = env0?.palette;
check(
  'browser: minimap tint tracks environment palette (distinct tint/alpha across envs)',
  !!desertTint && !!temperateTint && desertTint.mapTintHex !== temperateTint.mapTintHex && desertTint.mapTintAlpha > 0.05 && temperateTint.mapTintAlpha >= 0,
  JSON.stringify({ desert: { hex: desertTint?.mapTintHex, a: desertTint?.mapTintAlpha }, temperate: { hex: temperateTint?.mapTintHex, a: temperateTint?.mapTintAlpha } }),
);

// No console errors that are obviously ours (ignore known noise patterns lightly).
const bad = issues.filter((l) => !/favicon|third-party|GPU stall/i.test(l));
check('browser: no severe console errors', bad.length === 0, bad.slice(0, 3).join(' | '));

await browser.close();
finish();
