// Headless smoke test: boots the built game, plays through the core loop,
// screenshots each stage, and fails on console errors.
//
// Usage:
//   npm run preview        # serves dist on http://127.0.0.1:4173
//   npm run qa             # or: node scripts/qa-smoke.mjs <url> <outDir>
//
// Requires a Chromium that Playwright can launch. If `playwright-core` cannot
// find one, set CHROME_PATH to a Chrome/Chromium binary.
import { chromium } from 'playwright-core';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const url = process.argv[2] ?? 'http://127.0.0.1:4173/';
const outDir = process.argv[3] ?? 'qa-shots';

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

const shot = async (name) => {
  await page.screenshot({ path: `${outDir}/${name}.png` });
  console.log('shot', name);
};
const sleep = (ms) => page.waitForTimeout(ms);
const state = () => page.evaluate(() => window.__HD__?.snapshot() ?? null);
const click = async (action) => {
  const btn = page.locator(`button[data-action="${action}"]:visible`).first();
  if ((await btn.count()) === 0) throw new Error(`missing visible action: ${action}`);
  await btn.click();
};

await page.goto(url, { waitUntil: 'load' });
await sleep(2200);
await shot('01-title');

await click('new');
await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'playing', null, { timeout: 5000 });
await sleep(600);
await shot('02-driving');
console.log('start', JSON.stringify(await state()));

await page.keyboard.down('KeyW');
await sleep(2000);
await shot('03-accelerating');
// Short handbrake flick to the right: reads as a real on-road drift with
// tyre smoke and drift score, and leaves the car pointing down the road.
await page.keyboard.down('KeyD');
await page.keyboard.down('KeyX');
await sleep(350);
await page.keyboard.up('KeyD');
await page.keyboard.up('KeyX');
await shot('04-drift');
console.log('drift', JSON.stringify(await state()));

await page.keyboard.down('ShiftLeft');
await sleep(1600);
await shot('05-boost');
await page.keyboard.up('ShiftLeft');
await page.keyboard.up('KeyW');

// Camera cycle: chase -> far -> hood -> driver -> chase (C cycles 4 modes).
const camCycle = [];
for (const expected of ['far', 'hood', 'driver', 'chase']) {
  await page.keyboard.press('KeyC');
  await sleep(500);
  const seen = await page.evaluate(() => window.__HD__.snapshot().cameraMode);
  camCycle.push(seen);
  if (expected === 'driver') {
    const pov = await page.evaluate(() => {
      const s = window.__HD__.snapshot();
      return { mode: s.cameraMode, near: s.camera.near, cockpit: s.cockpit.source, wind: s.wind };
    });
    console.log('driver-pov', JSON.stringify(pov));
    await shot('06-camera');
  }
}
if (camCycle.join(',') !== 'far,hood,driver,chase') {
  issues.push(`[camera] expected far,hood,driver,chase got ${camCycle.join(',')}`);
}

await page.keyboard.press('Escape');
await sleep(600);
await shot('07-pause');
await click('resume');
await sleep(400);

await page.keyboard.press('Escape');
await sleep(500);
await click('quit');
await sleep(700);
await page.reload({ waitUntil: 'load' });
await sleep(2000);
await click('continue');
await sleep(900);
await shot('08-continued');
const final = await state();
console.log('final', JSON.stringify(final));

await browser.close();

if (issues.length) {
  console.log(`--- ${issues.length} console issue(s) ---`);
  for (const issue of issues.slice(0, 30)) console.log(issue);
  process.exitCode = 1;
} else {
  console.log('QA PASS — no console errors or warnings');
}
