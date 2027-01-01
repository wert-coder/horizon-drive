// SO-01 surroundings QA: pure route-sampler invariants + browser probes.
// Usage:
//   npm run build
//   npm run preview -- --host 127.0.0.1 --port 4175 --strictPort
//   node scripts/qa-surroundings.mjs [url]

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

// ---- Pure sampler invariants (no browser) ----
const env = await import('../src/shared/environments.ts');
const { createEnvironmentWeights, sampleEndlessPhase1Weights, ENDLESS_BLEND_METERS, ENDLESS_TEMPERATE_END } = env;

{
  const w = createEnvironmentWeights();
  sampleEndlessPhase1Weights(0, w);
  check('sampler: s=0 is temperate', w.dominant === 'temperate' && approx(w.w[0], 1, 1e-4), JSON.stringify({ dominant: w.dominant, t: w.w[0] }));
}
{
  const w = createEnvironmentWeights();
  sampleEndlessPhase1Weights(400, w);
  check('sampler: s=400 is temperate', w.dominant === 'temperate' && approx(w.w[0], 1, 1e-4), `t=${w.w[0].toFixed(4)}`);
}
{
  const w = createEnvironmentWeights();
  sampleEndlessPhase1Weights(800, w);
  check('sampler: s=800 blend starts (temperate dominant/near 1)', w.w[0] > 0.95 && w.w[2] < 0.05, `t=${w.w[0].toFixed(4)} c=${w.w[2].toFixed(4)}`);
}
{
  const w = createEnvironmentWeights();
  sampleEndlessPhase1Weights(940, w);
  const sum = Array.from(w.w).reduce((a, b) => a + b, 0);
  check('sampler: mid-blend mixes temperate+city and sums to 1', w.w[0] > 0.1 && w.w[2] > 0.1 && w.w[0] < 0.9 && approx(sum, 1, 1e-4), `t=${w.w[0].toFixed(4)} c=${w.w[2].toFixed(4)} sum=${sum.toFixed(5)}`);
}
{
  const w = createEnvironmentWeights();
  sampleEndlessPhase1Weights(1080, w);
  check('sampler: s=1080 is city', w.dominant === 'city' && approx(w.w[2], 1, 1e-4), `c=${w.w[2].toFixed(4)}`);
}
{
  const w = createEnvironmentWeights();
  sampleEndlessPhase1Weights(5000, w);
  check('sampler: deep city stays city', w.dominant === 'city' && approx(w.w[2], 1, 1e-4), `c=${w.w[2].toFixed(4)}`);
}
{
  // Monotonic city weight across the blend.
  const w = createEnvironmentWeights();
  let prev = -1;
  let mono = true;
  for (let s = 800; s <= 1080; s += 10) {
    sampleEndlessPhase1Weights(s, w);
    const c = w.w[2];
    if (c < prev - 1e-5) { mono = false; break; }
    prev = c;
  }
  check('sampler: city weight monotonic across 280m blend', mono, `end=${prev.toFixed(4)}`);
}
{
  // Determinism: same input => identical weights.
  const a = createEnvironmentWeights();
  const b = createEnvironmentWeights();
  sampleEndlessPhase1Weights(937.3, a);
  sampleEndlessPhase1Weights(937.3, b);
  let same = true;
  for (let i = 0; i < a.w.length; i++) if (Math.abs(a.w[i] - b.w[i]) > 1e-9) same = false;
  check('sampler: deterministic for same s', same);
}
{
  // No negative / max 3 active.
  const w = createEnvironmentWeights();
  let ok = true;
  for (const s of [0, 200, 800, 900, 940, 1000, 1080, 2000, 99999]) {
    sampleEndlessPhase1Weights(s, w);
    const sum = Array.from(w.w).reduce((a, v) => a + v, 0);
    const active = Array.from(w.w).filter((v) => v > 0.0005).length;
    const neg = Array.from(w.w).some((v) => v < -1e-6);
    if (neg || active > 3 || Math.abs(sum - 1) > 1e-4) { ok = false; console.log('  bad at s=', s, { neg, active, sum }); }
  }
  check('sampler: non-negative, <=3 active, sum=1 across samples', ok);
}
check('sampler: contract constants match plan', ENDLESS_TEMPERATE_END === 800 && ENDLESS_BLEND_METERS === 280, `end=${ENDLESS_TEMPERATE_END} blend=${ENDLESS_BLEND_METERS}`);

// ---- Browser probes (opt-in; orchestrator runs browser QA) ----
const runBrowser = process.argv.includes('--browser') || process.env.QA_BROWSER === '1';
if (!runBrowser) {
  check('browser probes skipped (pass --browser to run)', true, 'pure sampler checks only');
  const failed = checks.filter((c) => !c.ok);
  console.log(`\n${failed.length === 0 ? 'PASS' : 'FAIL'} surroundings (${checks.length - failed.length}/${checks.length})`);
  process.exit(failed.length === 0 ? 0 : 1);
}

const executablePath = findChromium();
if (!executablePath) {
  check('browser probe unavailable (no chromium)', false, 'set CHROME_PATH or install playwright chromium');
  const failed = checks.filter((c) => !c.ok);
  console.log(`\n${failed.length === 0 ? 'PASS' : 'FAIL'} surroundings (${checks.length - failed.length}/${checks.length})`);
  process.exit(failed.length === 0 ? 0 : 1);
}

let chromium;
try {
  ({ chromium } = await import('playwright-core'));
} catch (err) {
  check('browser probe unavailable (playwright-core missing)', false, String(err?.message ?? err));
  const failed = checks.filter((c) => !c.ok);
  console.log(`\n${failed.length === 0 ? 'PASS' : 'FAIL'} surroundings (${checks.length - failed.length}/${checks.length})`);
  process.exit(failed.length === 0 ? 0 : 1);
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

await page.goto(url, { waitUntil: 'load' });
await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'title', null, { timeout: 20000 });
await page.locator('button[data-action="endless"]:visible').first().click();
await page.waitForFunction(() => window.__HD__?.snapshot().world === 'endless', null, { timeout: 12000 });
await sleep(900);

const s0 = await snap();
const env0 = await page.evaluate(() => window.__HD__?.environments?.() ?? null);
check('browser: endless active exposes environments hook', !!env0 && env0.active === true && env0.mode === 'endless-phase1', JSON.stringify({ active: env0?.active, mode: env0?.mode, dominant: env0?.dominant }));
check('browser: start near s=0 is temperate', !!env0 && env0.dominant === 'temperate' && (env0.cityBlend ?? 0) < 0.05, JSON.stringify({ s: env0?.s, dominant: env0?.dominant, cityBlend: env0?.cityBlend }));

// Jump to blend midpoint.
await page.evaluate(() => window.__HD__?.endlessJump?.(940, 1.58));
await sleep(900);
const envMid = await page.evaluate(() => window.__HD__?.environments?.() ?? null);
check('browser: s=940 is blended', !!envMid && envMid.cityBlend > 0.2 && envMid.cityBlend < 0.8 && envMid.dominant, JSON.stringify({ s: envMid?.s, dominant: envMid?.dominant, cityBlend: envMid?.cityBlend, weights: envMid?.weights }));

// Jump to city.
await page.evaluate(() => window.__HD__?.endlessJump?.(1400, 1.58));
await sleep(900);
const envCity = await page.evaluate(() => window.__HD__?.environments?.() ?? null);
check('browser: s=1400 is city', !!envCity && envCity.dominant === 'city' && envCity.cityBlend > 0.95, JSON.stringify({ s: envCity?.s, dominant: envCity?.dominant, cityBlend: envCity?.cityBlend }));

// Reload determinism: re-enter endless at same point.
await page.reload({ waitUntil: 'load' });
await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'title', null, { timeout: 20000 });
await page.locator('button[data-action="endless"]:visible').first().click();
await page.waitForFunction(() => window.__HD__?.snapshot().world === 'endless', null, { timeout: 12000 });
await sleep(700);
await page.evaluate(() => window.__HD__?.endlessJump?.(940, 1.58));
await sleep(900);
const envMid2 = await page.evaluate(() => window.__HD__?.environments?.() ?? null);
check('browser: reload/jump deterministic at s=940', !!envMid2 && Math.abs((envMid2.cityBlend ?? 0) - (envMid?.cityBlend ?? -1)) < 0.02, JSON.stringify({ before: envMid?.cityBlend, after: envMid2?.cityBlend }));

// No console errors that are obviously ours (ignore known noise patterns lightly).
const bad = issues.filter((l) => !/favicon|third-party|GPU stall/i.test(l));
check('browser: no severe console errors', bad.length === 0, bad.slice(0, 3).join(' | '));

await browser.close();

const failed = checks.filter((c) => !c.ok);
console.log(`\n${failed.length === 0 ? 'PASS' : 'FAIL'} surroundings (${checks.length - failed.length}/${checks.length})`);
process.exit(failed.length === 0 ? 0 : 1);
