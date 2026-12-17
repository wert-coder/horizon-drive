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
await sleep(2200);

const glb = await page.evaluate(async () => {
  const res = await fetch('models/car.glb');
  return { status: res.status, bytes: (await res.arrayBuffer()).byteLength };
});
check('car.glb served', glb.status === 200 && glb.bytes > 500_000, `${glb.bytes} bytes`);
check('title actions visible', (await page.locator('button[data-action]:visible').count()) >= 3);

await page.locator('button[data-action="new"]:visible').first().click();
await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'playing', null, { timeout: 5000 });
await sleep(900);
let s = await snap();
check('GLB model attached', s.carModel === true, JSON.stringify({ carModel: s.carModel }));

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

// Crash: face the highway guardrail and boost; the car must stop, not bounce.
const roads = await page.evaluate(() => window.__HD__.roadPoints().map((r) => ({ id: r.id, pts: r.points })));
const hw = roads.find((r) => r.id === 'highway') ?? roads[0];
const i = Math.floor(hw.pts.length * 0.45);
const a = hw.pts[i];
const b = hw.pts[i + 1];
const roadYaw = Math.atan2(b[0] - a[0], b[1] - a[1]);
await page.evaluate(([x, z, y]) => window.__HD__.teleport(x, z, y), [a[0], a[1], roadYaw + Math.PI / 2]);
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
