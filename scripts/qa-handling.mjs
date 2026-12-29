// Handling acceptance: the grip and response a player feels, measured on a
// clear stretch of the static highway (traffic paused via the QA hook).
//
//   npm run preview
//   node scripts/qa-handling.mjs [url]
//
// Fails (exit 1) on: a slow launch, a steering tap that slides or over-rotates,
// full-grip cornering that scrubs speed or slips, a twitchy/high-speed swerve,
// weak brakes, or a handbrake drift that does not catch again.
import { chromium } from 'playwright-core';
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const url = process.argv[2] ?? 'http://127.0.0.1:4173/';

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

const checks = [];
function check(name, ok, detail = '') {
  checks.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
}

const browser = await chromium.launch({
  executablePath: findChromium(),
  headless: true,
  args: ['--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist', '--mute-audio'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const issues = [];
page.on('console', (m) => {
  if (m.type() === 'error' || m.type() === 'warning') issues.push(`[${m.type()}] ${m.text()}`);
});
page.on('pageerror', (e) => issues.push(`[pageerror] ${e.message}`));

const sleep = (ms) => page.waitForTimeout(ms);
const snap = () => page.evaluate(() => window.__HD__?.snapshot() ?? null);
const keysUp = async () => {
  for (const key of ['KeyW', 'KeyA', 'KeyD', 'KeyS', 'KeyX', 'ShiftLeft']) {
    await page.keyboard.up(key).catch(() => {});
  }
};

await page.goto(url, { waitUntil: 'load' });
await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'title', null, { timeout: 20000 });
await page.locator('button[data-action="new"]').first().waitFor({ state: 'visible', timeout: 10000 });
await page.locator('button[data-action="new"]:visible').first().click();
await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'playing', null, { timeout: 12000 });
await sleep(500);

// QA-only: pause traffic so every probe runs on an empty road.
const trafficOff = await page.evaluate(() => window.__HD__.setTrafficEnabled(false));
check('traffic paused for the handling probe', trafficOff === false);

/* Pick a long, gentle highway arc and start centred on it: the chord the car
 * drives deviates from the road centreline, so offset the start to keep the
 * whole run inside the 20 m carriageway. */
const arc = await page.evaluate(() => {
  const roads = window.__HD__.roadPoints();
  const road = roads.find((r) => r.id === 'highway') ?? roads[0];
  let best = null;
  for (let i = 0; i + 4 < road.points.length; i++) {
    const a = road.points[i];
    const c = road.points[i + 4];
    const dx = c[0] - a[0];
    const dz = c[1] - a[1];
    const length = Math.hypot(dx, dz);
    if (length < 380) continue;
    const yaw = Math.atan2(dx, dz);
    const lx = Math.cos(yaw);
    const lz = -Math.sin(yaw);
    const devs = [];
    for (let k = i; k <= i + 4; k++) {
      devs.push((road.points[k][0] - a[0]) * lx + (road.points[k][1] - a[1]) * lz);
    }
    const spread = Math.max(...devs) - Math.min(...devs);
    /* Steering probes hold full lock for 300 ms, which sweeps the car toward
     * the outside of the lane. Pick a gentle single left-hand bend whose edge
     * opens outward with the car (the same shape as the original outer ring);
     * the straightest segment on the 14 km corniche runs tight against a
     * delineator and guardrail within 30 m, so it cannot host the probe. */
    const bend = spread >= 7.5 && spread <= 8.7 && devs[2] >= 0.95 * spread;
    const score = bend ? 0 : 1 + Math.abs(spread - 8.2);
    if (!best || score < best.score) best = { a, yaw, devs, spread, length, score };
  }
  const offset = (Math.max(...best.devs) + Math.min(...best.devs)) / 2;
  return { a: best.a, yaw: best.yaw, offset, spread: best.spread, length: best.length };
});
check(
  'clear highway arc found',
  arc && arc.spread < 9 && arc.length >= 380,
  JSON.stringify({ spread: +arc.spread.toFixed(1), length: Math.round(arc.length) }),
);

const lx = Math.cos(arc.yaw);
const lz = -Math.sin(arc.yaw);
/* Highway W18 profile: 3+3 lanes with a raised median barrier at the
 * centreline and guardrails at +/-12.3 m. Driving straight along the chord
 * drifts left of the centreline by up to `arc.offset`, so offset the spawn to
 * put the car at LANE_START (+7.2 m, outer lane) at the start. Steering probes
 * turn outward (KeyA, positive lateral) with room to the guardrail; the
 * high-speed probe starts nearer the pavement edge and the drift starts
 * inboard so the slide stays on the carriageway. */
const LANE_START = 7.2;
const LANE_LAT = LANE_START - arc.offset;
const reset = () =>
  page.evaluate(
    ([x, z, yaw]) => window.__HD__.teleport(x, z, yaw),
    [arc.a[0] + lx * (arc.offset + LANE_LAT), arc.a[1] + lz * (arc.offset + LANE_LAT), arc.yaw],
  );

// Accelerate from rest and time 0–100 km/h. The default GT is the handling
// baseline (175 km/h cap); roster-wide caps are covered by qa:garage.
const capKph = (await snap()).speedCapKph;
const highKph = Math.max(120, capKph - 10);
await reset();
await sleep(250);
let t0 = Date.now();
await page.keyboard.down('KeyW');
await page.waitForFunction(() => window.__HD__.snapshot().speedKph >= 100, null, {
  timeout: 20000,
  polling: 16,
});
const launch = (Date.now() - t0) / 1000;
check('0–100 km/h under 6.0 s (GT baseline)', launch < 6.0, `${launch.toFixed(2)} s`);

/* Drive to a target speed, run a steering input, and sample the settle.
 * `run` returns the samples plus the start snapshot. */
async function run({ speed, steerMs, key = 'KeyA', postMs = 1000, handbrake = false, bias = 0 }) {
  await keysUp();
  await page.evaluate(
    ([x, z, yaw]) => window.__HD__.teleport(x, z, yaw),
    [arc.a[0] + lx * (arc.offset + LANE_LAT + bias), arc.a[1] + lz * (arc.offset + LANE_LAT + bias), arc.yaw],
  );
  await sleep(250);
  await page.keyboard.down('KeyW');
  await page.waitForFunction((sp) => window.__HD__.snapshot().speedKph >= sp, speed, {
    timeout: 25000,
    polling: 16,
  });
  await sleep(60);
  const start = await snap();
  const samples = [];
  const mark = performance.now();
  const sample = async () => {
    const s = await snap();
    samples.push({
      t: (performance.now() - mark) / 1000,
      h: s.heading,
      slip: s.slip,
      drifting: s.drifting,
      dmg: s.damage,
      kph: s.speedKph,
      surface: s.surface,
      pos: s.pos,
    });
  };
  await page.keyboard.down(key);
  if (handbrake) await page.keyboard.down('KeyX');
  // Hold the input for the exact wall-clock window: sampling inside the hold
  // loop would stretch it by the round-trip time and make probes drift.
  await sleep(steerMs);
  await page.keyboard.up(key);
  if (handbrake) await page.keyboard.up('KeyX');
  const releaseAt = (performance.now() - mark) / 1000;
  await sample();
  const postStart = performance.now();
  while (performance.now() - postStart < postMs) {
    await sample();
    await sleep(25);
  }
  await keysUp();
  const end = await snap();
  const maxSlip = Math.max(...samples.map((s) => s.slip));
  const damage = Math.max(...samples.map((s) => s.dmg));
  const driftSeen = samples.some((s) => s.drifting);
  const at = (dt) => samples.find((s) => s.t - releaseAt >= dt);
  const unwrap = (h) => {
    let d = h - start.heading;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    return (d * 180) / Math.PI;
  };
  const lat = (s) =>
    (s.pos[0] - start.pos[0]) * Math.cos(start.heading) -
    (s.pos[2] - start.pos[2]) * Math.sin(start.heading);
  return { start, end, samples, releaseAt, maxSlip, damage, driftSeen, at, unwrap, lat };
}

// A short tap must make a tidy correction, not a slide or a swerve.
let r = await run({ speed: 98, steerMs: 150, postMs: 1000 });
let settle = r.at(1.0) ?? r.samples[r.samples.length - 1];
let heading = r.unwrap(settle.h);
check(
  '100 km/h tap steers precisely',
  heading >= 4 && heading <= 12 && r.maxSlip <= 0.15 && Math.abs(r.lat(settle)) <= 6,
  JSON.stringify({
    heading: +heading.toFixed(1),
    slip: +r.maxSlip.toFixed(2),
    lateral: +r.lat(settle).toFixed(1),
  }),
);

// A full-lock corner must hold the road, keep its speed and stay hooked up.
r = await run({ speed: 98, steerMs: 300, postMs: 1000 });
settle = r.at(1.0) ?? r.samples[r.samples.length - 1];
heading = r.unwrap(settle.h);
check(
  '100 km/h full lock stays planted',
  heading >= 10 &&
    heading <= 22 &&
    r.maxSlip <= 0.15 &&
    r.end.speedKph >= r.start.speedKph - 1 &&
    r.damage < 0.001 &&
    settle.surface === 'asphalt',
  JSON.stringify({
    heading: +heading.toFixed(1),
    slip: +r.maxSlip.toFixed(2),
    kph: [+r.start.speedKph.toFixed(0), +r.end.speedKph.toFixed(0)],
  }),
);

// Releasing the wheel must stop the rotation promptly, not leave it drifting.
const quarter = r.at(0.25);
const full = r.at(0.5);
check(
  'steering release settles within 0.5 s',
  !!quarter && !!full && Math.abs(r.unwrap(full.h) - r.unwrap(quarter.h)) <= 1.5,
  JSON.stringify({
    at025: quarter ? +r.unwrap(quarter.h).toFixed(1) : null,
    at05: full ? +r.unwrap(full.h).toFixed(1) : null,
  }),
);

// High-speed lane change (top speed − 10 km/h): planted, no snap or slide.
r = await run({ speed: highKph, steerMs: 200, postMs: 900, bias: 2.1 });
settle = r.at(0.5) ?? r.samples[r.samples.length - 1];
heading = r.unwrap(settle.h);
check(
  `${highKph} km/h steering stays stable`,
  heading >= 3 && heading <= 12 && r.maxSlip <= 0.15 && r.damage < 0.001 && settle.surface === 'asphalt',
  JSON.stringify({
    heading: +heading.toFixed(1),
    slip: +r.maxSlip.toFixed(2),
    kph: [+r.start.speedKph.toFixed(0), +r.end.speedKph.toFixed(0)],
  }),
);

// Straight-line braking: strong, straight and drama-free.
await keysUp();
await reset();
await sleep(250);
await page.keyboard.down('KeyW');
await page.waitForFunction(() => window.__HD__.snapshot().speedKph >= 100, null, {
  timeout: 20000,
  polling: 16,
});
await page.keyboard.up('KeyW');
t0 = Date.now();
await page.keyboard.down('KeyS');
await page.waitForFunction(() => window.__HD__.snapshot().speedKph <= 1, null, {
  timeout: 8000,
  polling: 16,
});
const stop = (Date.now() - t0) / 1000;
await page.keyboard.up('KeyS');
const braked = await snap();
check(
  '100–0 km/h under 2.4 s',
  stop < 2.4 && braked.damage < 0.001 && braked.slip <= 0.15,
  JSON.stringify({ stop: +stop.toFixed(2), slip: +braked.slip.toFixed(2) }),
);

// Handbrake drift: it should rotate, then catch again when X is released.
// The window stops at 0.8 s: the car is left pointing at the corner exit and
// reaches the guardrail if held straight any longer.
r = await run({ speed: 70, steerMs: 300, postMs: 800, handbrake: true, bias: 4.0 - LANE_START });
const driftSeen = r.driftSeen;
const caught = r.at(0.7);
check(
  'handbrake drift catches on release',
  driftSeen &&
    r.maxSlip >= 0.3 &&
    !!caught &&
    caught.slip <= 0.1 &&
    r.damage < 0.001 &&
    caught.surface === 'asphalt',
  JSON.stringify({
    drifting: driftSeen,
    maxSlip: +r.maxSlip.toFixed(2),
    caughtSlip: caught ? +caught.slip.toFixed(2) : null,
    caughtHeading: caught ? +r.unwrap(caught.h).toFixed(1) : null,
    surface: caught?.surface,
    damage: +r.damage.toFixed(3),
  }),
);

await browser.close();

const failed = checks.filter((c) => !c.ok);
if (issues.length) {
  console.log(`--- ${issues.length} console issue(s) ---`);
  for (const issue of issues.slice(0, 30)) console.log(issue);
}
if (failed.length || issues.length) {
  console.log(`HANDLING QA FAIL — ${failed.length} check(s), ${issues.length} console issue(s)`);
  process.exitCode = 1;
} else {
  console.log(`HANDLING QA PASS — ${checks.length} checks, 0 console issues`);
}
