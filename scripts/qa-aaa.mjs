// AAA acceptance checks: the things a player feels, asserted in a browser.
//
//   npm run preview
//   node scripts/qa-aaa.mjs [url]
//
// Fails (exit 1) on: console errors, missing GLB, wrong steering direction,
// a crash that bounces or fails to stop the car, or a missing title/sprint.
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

await page.goto(url, { waitUntil: 'load' });
// Cold CDN loads of the ~880 kB bundle can take several seconds.
await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'title', null, { timeout: 20000 });
await page.locator('button[data-action="new"]').first().waitFor({ state: 'visible', timeout: 10000 });

const glb = await page.evaluate(async () => {
  const res = await fetch('models/car.glb');
  return { status: res.status, bytes: (await res.arrayBuffer()).byteLength };
});
check('car.glb served (≤ 1.5 MB)', glb.status === 200 && glb.bytes > 500_000 && glb.bytes <= 1_500_000, `${glb.bytes} bytes`);
check('title actions visible', (await page.locator('button[data-action]:visible').count()) >= 4);

await page.locator('button[data-action="new"]:visible').first().click();
await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'playing', null, { timeout: 12000 });
await sleep(900);
let s = await snap();
check('GLB model attached', s.carModel === true, JSON.stringify({ carModel: s.carModel }));
{
  const mi = s.modelInfo;
  const footprintOk =
    !!mi &&
    Math.abs(mi.wheelbase - 2.7) <= 0.06 &&
    Math.abs(mi.track - 1.71) <= 0.06 &&
    Math.abs(mi.wheelRadius - 0.36) <= 0.03 &&
    mi.dims[2] >= 4.3 - 0.1 &&
    mi.dims[2] <= 4.3 + 0.75;
  const cockpitOk = mi?.hasInterior && mi?.hasSteerWheel && mi?.hasDriverEye && s.hasInterior;
  check(
    'GLB footprint matches GT spec + cockpit nodes present',
    footprintOk && cockpitOk,
    JSON.stringify({
      wheelbase: mi && +mi.wheelbase.toFixed(2),
      track: mi && +mi.track.toFixed(2),
      radius: mi && +mi.wheelRadius.toFixed(2),
      length: mi && +mi.dims[2].toFixed(2),
      cockpit: !!cockpitOk,
    }),
  );
}

// Steering: W then A must move the car to the left of its initial heading.
const p0 = await page.evaluate(() => window.__HD__.snapshot().pos);
await page.keyboard.down('KeyW');
await sleep(1400);
const p1 = await page.evaluate(() => window.__HD__.snapshot().pos);
const h1 = await page.evaluate(() => window.__HD__.snapshot().heading);
await page.keyboard.down('KeyA');
await sleep(700);
const p2 = await page.evaluate(() => window.__HD__.snapshot().pos);
await page.keyboard.up('KeyA');
await page.keyboard.up('KeyW');
const leftX = Math.cos(h1);
const leftZ = -Math.sin(h1);
const leftDot = (p2[0] - p1[0]) * leftX + (p2[2] - p1[2]) * leftZ;
const forwardDot = (p1[0] - p0[0]) * Math.sin(h1) + (p1[2] - p0[2]) * Math.cos(h1);
check('W accelerates forward', forwardDot > 4, `${forwardDot.toFixed(1)} m`);
check('A steers left', leftDot > 0.35, `${leftDot.toFixed(2)} m left`);

// New bindings: X handbrake/drift, Shift boost, Space horn.
// State flips once the next rAF tick samples the key, so wait for it instead
// of sleeping a fixed number of ms (host load can stretch frames).
const waitCtl = (key, want) =>
  page
    .waitForFunction(
      ([k, w]) => window.__HD__?.snapshot().controls[k] === w,
      [key, want],
      { timeout: 3000 },
    )
    .catch(() => {});
await page.keyboard.down('KeyX');
await waitCtl('handbrake', true);
let ctl = await snap();
check('X engages handbrake', ctl.controls.handbrake === true);
await page.keyboard.up('KeyX');
await waitCtl('handbrake', false);
ctl = await snap();
check('X releases handbrake', ctl.controls.handbrake === false);
await page.keyboard.down('ShiftLeft');
await waitCtl('boost', true);
ctl = await snap();
check('Shift engages boost', ctl.controls.boost === true);
await page.keyboard.up('ShiftLeft');
await waitCtl('boost', false);

// Horn: Space sounds the horn and startles nearby wildlife.
await page.keyboard.down('Space');
await waitCtl('horn', true);
ctl = await snap();
check('Space sounds the horn', ctl.controls.horn === true);
await page.keyboard.up('Space');
await waitCtl('horn', false);
ctl = await snap();
check('horn releases', ctl.controls.horn === false);

// Two-way traffic fleet and the new valley route.
await page
  .waitForFunction(() => (window.__HD__?.snapshot()?.traffic?.glb ?? 0) > 0, null, { timeout: 5000 })
  .catch(() => {});
s = await snap();
check(
  'two-way traffic fleet active',
  s.traffic.cars === 96 &&
    s.traffic.glb === s.traffic.cars &&
    s.traffic.visible > 0 &&
    s.traffic.routes >= 8 &&
    s.traffic.overlaps === 0,
  JSON.stringify(s.traffic),
);
const roads = await page.evaluate(() =>
  window.__HD__.roadPoints().map((r) => ({ id: r.id, pts: r.points, width: r.width })),
);
const valley = roads.find((r) => r.id === 'valley');
const highway = roads.find((r) => r.id === 'highway');
check(
  'valley loop + wider highway built',
  !!valley && valley.pts.length >= 8 && roads.length >= 10 && highway?.width === 20,
  `${roads.length} routes, highway ${highway?.width} m`,
);
check('wildlife populated', s.wildlife.deer >= 16 && s.wildlife.birds >= 24, JSON.stringify({ deer: s.wildlife.deer, birds: s.wildlife.birds }));
const roadwayBlockers = await page.evaluate(() => window.__HD__.roadwayBlockers());
check('roadways clear of props', roadwayBlockers === 0, `${roadwayBlockers} static colliders on asphalt`);
// W17 solid world: visible boundary barrier ring + geometry-matched colliders.
const solidWorld = await page.evaluate(() => {
  const hd = window.__HD__;
  const b = hd.boundaryInfo();
  const boundary = hd.collidersBy({ world: 'static', tag: 'boundary', limit: 16 });
  const rails = hd.collidersBy({ world: 'static', tag: 'guardrail', limit: 6000 });
  const obbs = hd.collidersBy({ world: 'static', shape: 'obb', limit: 400 });
  let railMaxR = 0;
  for (const r of rails) if (r.radius > railMaxR) railMaxR = r.radius;
  return {
    b,
    boundary: boundary.length,
    boundaryMinY: Math.min(...boundary.map((c) => c.yMin)),
    boundaryMaxY: Math.max(...boundary.map((c) => c.yMax)),
    rails: rails.length,
    railMaxR: +railMaxR.toFixed(3),
    obbs: obbs.length,
  };
});
check(
  'visible boundary barrier ring: 4 full-height capsules at ±3060',
  solidWorld.boundary === 4 &&
    solidWorld.b.limit === 3060 &&
    solidWorld.b.playableHalf === 3058.8 &&
    solidWorld.boundaryMinY <= -100 &&
    solidWorld.boundaryMaxY >= 300,
  JSON.stringify(solidWorld),
);
check(
  'geometry-matched colliders: thin capsule guardrails + OBB footprints',
  solidWorld.rails >= 4000 && solidWorld.railMaxR <= 0.06 && solidWorld.obbs >= 80,
  `rails=${solidWorld.rails} maxR=${solidWorld.railMaxR} obbs=${solidWorld.obbs}`,
);

// Hoot the horn from ~90 m away: deer within earshot bolt.
const deerAt = s.wildlife.nearestDeerAt;
if (deerAt && deerAt.length === 2) {
  await page.evaluate(
    ([x, z, y]) => window.__HD__.teleport(x, z, y),
    [deerAt[0] + 62, deerAt[1] + 62, Math.atan2(-62, -62)],
  );
  await sleep(350);
  const before = await snap();
  await page.keyboard.down('Space');
  await sleep(700);
  const after = await snap();
  await page.keyboard.up('Space');
  check(
    'horn startles wildlife',
    before.wildlife.nearestDeer > 34 && after.wildlife.fleeing > 0,
    `nearest ${after.wildlife.nearestDeer} m, fleeing ${before.wildlife.fleeing} → ${after.wildlife.fleeing}`,
  );
} else {
  check('horn startles wildlife', false, 'no deer located');
}

// Crash: face the highway guardrail and boost; the car must stop, not bounce.
const hw = highway ?? roads[0];
const i = Math.floor(hw.pts.length * 0.45);
const a = hw.pts[i];
const b = hw.pts[i + 1];
const roadYaw = Math.atan2(b[0] - a[0], b[1] - a[1]);
/* W18 highway: 3+3 lanes split by a raised solid median at the centreline,
 * so start in the middle lane of the travel carriageway (+4.75 m) facing the
 * outer guardrail instead of spawning on top of the median barrier. */
const laneOff = (hw.width ?? 20) >= 20 ? 4.75 : 0;
const laneX = a[0] + Math.cos(roadYaw) * laneOff;
const laneZ = a[1] - Math.sin(roadYaw) * laneOff;
await page.evaluate(([x, z, y]) => window.__HD__.teleport(x, z, y), [laneX, laneZ, roadYaw + Math.PI / 2]);
await sleep(400);
await page.keyboard.down('KeyW');
await page.keyboard.down('ShiftLeft');
let maxSpeed = 0;
let minAfter = Infinity;
let hit = false;
for (let k = 0; k < 12; k++) {
  await sleep(250);
  s = await snap();
  maxSpeed = Math.max(maxSpeed, s.speedKph);
  // Any solid hit counts (guardrail or passing traffic); gate on a sane
  // approach speed instead of a fixed 30 km/h so short run-ups still test it.
  if (s.speedKph > 18) hit = true;
  if (hit) minAfter = Math.min(minAfter, s.speedKph);
}
await page.keyboard.up('ShiftLeft');
await page.keyboard.up('KeyW');
s = await snap();
check('crash stops the car', hit && maxSpeed > 18 && minAfter < 8, `max ${maxSpeed.toFixed(0)} → min ${minAfter.toFixed(1)} km/h`);
check('crash deals damage', s.damage > 0.01, `damage ${(s.damage * 100).toFixed(0)}%`);
check('no post-crash rebound', s.speedKph < 15, `${s.speedKph.toFixed(1)} km/h`);

// Sprint entry.
await page.keyboard.press('Escape');
await sleep(500);
await page.locator('button[data-action="quit"]:visible').first().click();
await sleep(700);
await page.locator('button[data-action="sprint"]:visible').first().click();
await sleep(1200);
s = await snap();
check('sprint starts', s.sprint.status === 'running' && s.sprint.gateCount === 10, s.sprint.status);

await browser.close();

const failed = checks.filter((c) => !c.ok);
if (issues.length) {
  console.log(`--- ${issues.length} console issue(s) ---`);
  for (const issue of issues.slice(0, 30)) console.log(issue);
}
if (failed.length || issues.length) {
  console.log(`AAA QA FAIL — ${failed.length} check(s), ${issues.length} console issue(s)`);
  process.exitCode = 1;
} else {
  console.log(`AAA QA PASS — ${checks.length} checks, 0 console issues`);
}
