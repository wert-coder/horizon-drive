// Endless Highway acceptance: the procedural freeway streams without end,
// carries a populated two-way fleet, keeps the car in-lane, crashes into
// guardrails, and round-trips through Save & Quit / Continue.
//
//   npm run preview
//   node scripts/qa-endless.mjs [url]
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
const click = async (action) => {
  const btn = page.locator(`button[data-action="${action}"]:visible`).first();
  if ((await btn.count()) === 0) throw new Error(`missing visible action: ${action}`);
  await btn.click();
};

await page.goto(url, { waitUntil: 'load' });
await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'title', null, { timeout: 20000 });
check(
  'title offers Endless Highway',
  (await page.locator('button[data-action="endless"]:visible').count()) >= 1,
);

await click('endless');
await page.waitForFunction(() => window.__HD__?.snapshot().world === 'endless', null, { timeout: 12000 });
await sleep(900);
let s = await snap();
const startOk =
  s.mode === 'playing' &&
  s.world === 'endless' &&
  s.endless.active === true &&
  s.surface === 'asphalt' &&
  Math.abs(s.endless.lateral - 1.58) < 0.15 &&
  s.endless.cars >= 48 &&
  s.endless.visibleCars >= 20 &&
  s.endless.chunks >= 6 &&
  s.endless.tiles >= 20 &&
  s.endless.railColliders > 0 &&
  s.damage === 0;
check(
  'Endless Highway enters in the inner lane on asphalt',
  startOk,
  JSON.stringify({
    world: s.world,
    surface: s.surface,
    lateral: s.endless.lateral,
    cars: s.endless.cars,
    visibleCars: s.endless.visibleCars,
    chunks: s.endless.chunks,
    tiles: s.endless.tiles,
    rails: s.endless.railColliders,
  }),
);
const mapOk = await page.evaluate(() => {
  const map = document.querySelector('.hd-map');
  const badge = document.querySelector('.hd-map-mode');
  return !!map && map.classList.contains('is-endless') && !!badge && /ENDLESS/i.test(badge.textContent ?? '');
});
check('minimap switches to local ENDLESS ribbon', mapOk);

// Drive: from rest in-lane the car must accelerate cleanly and cover ground.
await page.keyboard.down('KeyW');
await sleep(3400);
const drive = await snap();
await page.keyboard.up('KeyW');
const driveOk =
  drive.speedKph > 40 &&
  drive.endless.s > 22 &&
  drive.endless.runKm > 0.02 &&
  drive.surface === 'asphalt' &&
  drive.damage < 0.1;
check(
  'W accelerates along the endless road',
  driveOk,
  JSON.stringify({
    speed: drive.speedKph.toFixed(1),
    s: drive.endless.s.toFixed(1),
    runKm: drive.endless.runKm,
    damage: drive.damage,
  }),
);

// Jump ahead: streaming must rebuild chunks/tiles/traffic around the new s.
await page.evaluate(() => window.__HD__.endlessJump(6000));
await sleep(900);
const jump = await snap();
const jumpOk =
  jump.world === 'endless' &&
  Math.abs(jump.endless.s - 6000) < 3 &&
  jump.surface === 'asphalt' &&
  jump.endless.queuedTiles === 0 &&
  jump.endless.cars >= 48 &&
  jump.endless.visibleCars >= 20 &&
  jump.speedKph === 0;
check(
  'jump to s=6000 streams a fresh road and fleet',
  jumpOk,
  JSON.stringify({
    s: jump.endless.s,
    surface: jump.surface,
    chunks: jump.endless.chunks,
    tiles: jump.endless.tiles,
    queuedTiles: jump.endless.queuedTiles,
    cars: jump.endless.cars,
    visibleCars: jump.endless.visibleCars,
  }),
);

// Long stream: keep moving so the chunk/tile pools recycle across a boundary.
await page.evaluate(() => window.__HD__.endlessJump(6180));
await sleep(700);
const sBefore = (await snap()).endless.s;
await page.keyboard.down('KeyW');
await sleep(8000);
await page.keyboard.up('KeyW');
const long = await snap();
const longOk =
  long.world === 'endless' &&
  long.endless.s > sBefore + 90 &&
  long.endless.chunks === 8 &&
  long.endless.tiles === 25 &&
  long.endless.queuedTiles === 0 &&
  long.endless.railColliders > 0 &&
  long.endless.railColliders <= 1600 &&
  long.surface === 'asphalt';
check(
  'endless chunks recycle while driving',
  longOk,
  JSON.stringify({
    s: long.endless.s.toFixed(1),
    chunks: long.endless.chunks,
    tiles: long.endless.tiles,
    queuedTiles: long.endless.queuedTiles,
    rails: long.endless.railColliders,
    fps: Math.round(long.fps),
  }),
);

// Guardrail crash: drive up to speed, then steer hard into an active rail
// section; the car must lose speed and never tunnel through the rail line.
await page.evaluate(() => window.__HD__.endlessJump(360));
await sleep(500);
const crashBefore = await snap();
await page.keyboard.down('KeyW');
await sleep(3000);
await page.keyboard.down('KeyA');
let maxLat = 0;
let maxSpeed = 0;
for (let k = 0; k < 8; k++) {
  await sleep(150);
  const cur = await snap();
  maxSpeed = Math.max(maxSpeed, cur.speedKph);
  maxLat = Math.max(maxLat, Math.abs(cur.endless.lateral));
}
await page.keyboard.up('KeyA');
await page.keyboard.up('KeyW');
await sleep(1300);
const crash = await snap();
maxLat = Math.max(maxLat, Math.abs(crash.endless.lateral));
maxSpeed = Math.max(maxSpeed, crash.speedKph);
const crashOk =
  maxSpeed > 40 &&
  crash.speedKph < 12 &&
  maxLat < 12 &&
  crash.damage > crashBefore.damage + 0.004;
check(
  'guardrail crash stops the car without tunneling',
  crashOk,
  JSON.stringify({
    maxSpeed: maxSpeed.toFixed(0),
    endSpeed: crash.speedKph.toFixed(1),
    maxLat: maxLat.toFixed(2),
    damage: `${(crashBefore.damage * 100).toFixed(0)}% → ${(crash.damage * 100).toFixed(0)}%`,
  }),
);

// R resets the car into the default lane at the same road progress.
const sAtCrash = crash.endless.s;
await page.keyboard.press('KeyR');
await sleep(600);
const reset = await snap();
const resetOk =
  reset.speedKph === 0 &&
  reset.surface === 'asphalt' &&
  Math.abs(reset.endless.lateral - 1.58) < 0.15 &&
  Math.abs(reset.endless.s - sAtCrash) < 6;
check(
  'R resets into the default lane',
  resetOk,
  JSON.stringify({ s: reset.endless.s.toFixed(1), lateral: reset.endless.lateral, surface: reset.surface }),
);

// Pause menu while in endless: the redundant Endless entry is hidden.
await page.keyboard.press('Escape');
await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'paused', null, { timeout: 3000 });
await sleep(350);
const pauseEndlessVisible = await page.locator('.hd-pause button[data-action="endless"]:visible').count();
check('pause hides the redundant Endless button', pauseEndlessVisible === 0);

// Save & Quit captures endless progress; Continue resumes the same spot.
const sToSave = reset.endless.s;
await click('quit');
await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'title', null, { timeout: 4000 });
await sleep(500);
const savedSnap = await snap();
const continueVisible = await page.locator('button[data-action="continue"]:visible').count();
await click('continue');
await page.waitForFunction(() => window.__HD__?.snapshot().world === 'endless', null, { timeout: 8000 });
await sleep(700);
const resumed = await snap();
check(
  'Save & Quit → Continue resumes endless progress',
  savedSnap.hasSave === true &&
    continueVisible >= 1 &&
    resumed.mode === 'playing' &&
    resumed.world === 'endless' &&
    resumed.surface === 'asphalt' &&
    Math.abs(resumed.endless.s - sToSave) < 8,
  JSON.stringify({ saved: sToSave.toFixed(1), resumed: resumed.endless.s.toFixed(1) }),
);

// Restart Drive leaves endless for the open static world and its traffic.
await page.keyboard.press('Escape');
await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'paused', null, { timeout: 3000 });
await sleep(350);
await click('restart');
await page.waitForFunction(() => window.__HD__?.snapshot().world === 'static', null, { timeout: 8000 });
await sleep(900);
const back = await snap();
const backOk =
  back.mode === 'playing' &&
  back.world === 'static' &&
  back.endless.active === false &&
  back.traffic.cars >= 60 &&
  back.traffic.glb === back.traffic.cars &&
  back.traffic.visible > 0 &&
  back.traffic.routes >= 8 &&
  back.sprint.gateCount === 10;
check(
  'Restart Drive returns to the populated static world',
  backOk,
  JSON.stringify({
    world: back.world,
    traffic: back.traffic,
  }),
);

// Fresh Endless Highway entry starts again at s=0 rather than the old save.
await page.keyboard.press('Escape');
await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'paused', null, { timeout: 3000 });
await sleep(350);
await click('quit');
await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'title', null, { timeout: 4000 });
await sleep(500);
await click('endless');
await page.waitForFunction(() => window.__HD__?.snapshot().world === 'endless', null, { timeout: 8000 });
await sleep(700);
const fresh = await snap();
check(
  'title Endless Highway starts a fresh run at s=0',
  fresh.endless.s < 2 && fresh.surface === 'asphalt',
  JSON.stringify({ s: fresh.endless.s }),
);

await browser.close();

const failed = checks.filter((c) => !c.ok);
if (issues.length) {
  console.log(`--- ${issues.length} console issue(s) ---`);
  for (const issue of issues.slice(0, 30)) console.log(issue);
}
if (failed.length || issues.length) {
  console.log(`ENDLESS QA FAIL — ${failed.length} check(s), ${issues.length} console issue(s)`);
  process.exitCode = 1;
} else {
  console.log(`ENDLESS QA PASS — ${checks.length} checks, 0 console issues`);
}
