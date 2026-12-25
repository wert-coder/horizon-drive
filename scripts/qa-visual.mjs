// Visual QA: captures the hero states used for look review — title orbit,
// settings, day drive, night drive, hood cam, drift, and sprint.
//
// Usage:
//   npm run preview                 # serve dist on http://127.0.0.1:4173
//   node scripts/qa-visual.mjs [url] [outDir]
import { chromium } from 'playwright-core';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const url = process.argv[2] ?? 'http://127.0.0.1:4173/';
const outDir = process.argv[3] ?? 'qa-visual';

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

mkdirSync(outDir, { recursive: true });
const browser = await chromium.launch({
  executablePath: findChromium(),
  headless: true,
  args: [
    '--use-angle=metal',
    '--enable-webgl',
    '--ignore-gpu-blocklist',
    '--enable-gpu-rasterization',
    '--autoplay-policy=no-user-gesture-required',
    '--mute-audio',
  ],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const issues = [];
page.on('console', (m) => {
  if (m.type() === 'error' || m.type() === 'warning') issues.push(`[${m.type()}] ${m.text()}`);
});
page.on('pageerror', (e) => issues.push(`[pageerror] ${e.message}`));

const sleep = (ms) => page.waitForTimeout(ms);
const shot = async (name) => {
  await page.screenshot({ path: `${outDir}/${name}.png` });
  console.log('shot', name);
};
const click = async (action) => {
  const btn = page.locator(`button[data-action="${action}"]:visible`).first();
  if ((await btn.count()) === 0) throw new Error(`missing visible action: ${action}`);
  await btn.click();
};
const snap = () => page.evaluate(() => window.__HD__?.snapshot() ?? null);
const teleport = (x, z, yaw) =>
  page.evaluate(([px, pz, py]) => window.__HD__.teleport(px, pz, py), [x, z, yaw]);
const setTime = (h) => page.evaluate((hours) => window.__HD__.setTime(hours), h);
const roads = () =>
  page.evaluate(() => window.__HD__.roadPoints().map((r) => ({ id: r.id, pts: r.points })));

await page.goto(url, { waitUntil: 'load' });
await sleep(2400);
await shot('01-title-a');
await sleep(2200);
await shot('02-title-b');

await click('settings');
await sleep(600);
await shot('03-settings');
await page.keyboard.press('Escape');
await sleep(400);

// Garage: roster cards, live model preview while switching vehicles.
await click('garage');
await sleep(700);
await shot('03b-garage-gt');
await page.locator('.hd-car-card[data-vehicle="trail"]').click();
await sleep(900);
await shot('03c-garage-trail');
await page.locator('.hd-car-card[data-vehicle="gt"]').click();
await sleep(700);
await page.locator('.hd-garage [data-action="garage-back"]').first().click();
await sleep(500);

await click('new');
await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'playing', null, { timeout: 5000 });
await sleep(900);
await shot('04-day-drive');

// Teleport onto the longest road, midway, facing along it.
const list = await roads();
const longest = list.slice().sort((a, b) => b.pts.length - a.pts.length)[0];
const p0 = longest.pts[Math.floor(longest.pts.length * 0.45)];
const p1 = longest.pts[Math.floor(longest.pts.length * 0.45) + 1];
const yaw = Math.atan2(p1[0] - p0[0], p1[1] - p0[1]);
await teleport(p0[0], p0[1], yaw);
await sleep(700);
await page.keyboard.down('KeyW');
await sleep(2600);
await shot('05-road-speed');
await page.keyboard.down('ShiftLeft');
await sleep(1200);
await shot('05b-boost');
await page.keyboard.up('ShiftLeft');
await page.keyboard.up('KeyW');

await page.keyboard.press('KeyC');
await sleep(500);
await shot('06-far-cam');
await page.keyboard.press('KeyC');
await sleep(700);
await shot('06b-hood-cam');
await page.keyboard.press('KeyC');
await sleep(700);
await shot('06c-driver-cam');
const driverMode = await page.evaluate(() => window.__HD__.snapshot().cameraMode);
if (driverMode !== 'driver') issues.push(`[camera] expected driver got ${driverMode}`);
await page.keyboard.press('KeyC');
await sleep(300);
const backToChase = await page.evaluate(() => window.__HD__.snapshot().cameraMode);
if (backToChase !== 'chase') issues.push(`[camera] expected chase wrap got ${backToChase}`);

await setTime(21.6);
await sleep(900);
await shot('07-night');
await page.keyboard.down('KeyW');
await sleep(1500);
await shot('08-night-drive');
await page.keyboard.up('KeyW');

await setTime(10.5);
await teleport(p0[0], p0[1], yaw);
await sleep(600);
await page.keyboard.down('KeyW');
await sleep(2400);
await page.keyboard.down('KeyX');
await page.keyboard.down('KeyA');
await sleep(900);
await shot('09-drift');
await page.keyboard.up('KeyX');
await page.keyboard.up('KeyA');
await page.keyboard.up('KeyW');

// Crash test: face the guardrail broadside and boost into it.
await teleport(p0[0], p0[1], yaw + Math.PI / 2);
await sleep(500);
await page.keyboard.down('KeyW');
await page.keyboard.down('ShiftLeft');
await sleep(2200);
await shot('09b-crash');
await page.keyboard.up('ShiftLeft');
await page.keyboard.up('KeyW');
const crashState = await snap();
console.log('crash', JSON.stringify({ speed: crashState.speedKph, damage: crashState.damage }));

// Sunset highway run.
await setTime(17.25);
await teleport(p0[0], p0[1], yaw);
await sleep(700);
await page.keyboard.down('KeyW');
await sleep(1800);
await shot('10-sunset');
await page.keyboard.up('KeyW');

// Town loop: the town spline threads the building cluster.
const town = list.find((r) => r.id === 'town');
if (town) {
  const t0 = town.pts[Math.floor(town.pts.length * 0.5)];
  const t1 = town.pts[Math.floor(town.pts.length * 0.5) + 1];
  const townYaw = Math.atan2(t1[0] - t0[0], t1[1] - t0[1]);
  await setTime(16.4);
  await teleport(t0[0], t0[1], townYaw);
  await sleep(700);
  await page.keyboard.down('KeyW');
  await sleep(1400);
  await shot('11-town');
  await page.keyboard.up('KeyW');
}

await page.keyboard.press('Escape');
await sleep(500);
await click('quit');
await sleep(800);
await click('sprint');
await sleep(1400);
await shot('12-sprint-start');
console.log('state', JSON.stringify(await snap()));

// Endless Highway: streamed six-lane freeway + local minimap.
await page.keyboard.press('Escape');
await sleep(500);
await click('quit');
await sleep(800);
await click('endless');
await page.waitForFunction(() => window.__HD__?.snapshot().world === 'endless', null, { timeout: 8000 });
await sleep(900);
await page.keyboard.down('KeyW');
await sleep(2600);
await shot('13-endless');
await page.keyboard.up('KeyW');
await page.keyboard.press('Escape');
await sleep(500);
await shot('14-endless-pause');

await browser.close();

if (issues.length) {
  console.log(`--- ${issues.length} console issue(s) ---`);
  for (const issue of issues.slice(0, 30)) console.log(issue);
  process.exitCode = 1;
} else {
  console.log('VISUAL QA PASS — no console errors or warnings');
}
