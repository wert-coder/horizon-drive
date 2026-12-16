// Horizon Sprint smoke test: starts a run from the title menu, verifies the
// timer, steps through all 10 gates with the debug teleport helper, finishes,
// retries with T, and confirms the best time survives a reload.
//
// Usage:
//   npm run preview        # serves dist on http://127.0.0.1:4173
//   npm run qa:sprint      # or: node scripts/qa-sprint.mjs <url> <outDir>
import { chromium } from 'playwright-core';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const url = process.argv[2] ?? 'http://127.0.0.1:4173/';
const outDir = process.argv[3] ?? 'qa-shots/sprint';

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

await page.goto(url, { waitUntil: 'load' });
await sleep(2200);

// Start from the title menu.
const sprintBtn = page.locator('button[data-action="sprint"]:visible').first();
if ((await sprintBtn.count()) === 0) throw new Error('missing visible sprint action on title');
await sprintBtn.click();
await sleep(900);
let s = await state();
if (!s || s.sprint.status !== 'running' || s.sprint.gateCount !== 10) {
  throw new Error(`sprint did not start cleanly: ${JSON.stringify(s?.sprint)}`);
}
console.log('started', JSON.stringify(s.sprint));
await shot('01-start');

// Timer must advance while playing.
const t0 = s.sprint.elapsed;
await sleep(900);
s = await state();
if (!(s.sprint.elapsed > t0 + 0.4)) throw new Error('sprint timer is not advancing');
console.log(`timer ${t0.toFixed(2)} -> ${s.sprint.elapsed.toFixed(2)}`);

// Teleport just short of each next gate, then let the frame loop detect it.
for (let i = 0; i < 10; i++) {
  s = await state();
  const sp = s.sprint;
  if (sp.status !== 'running') break;
  const [px, , pz] = s.pos; // snapshot pos is [x, y, z]
  const d = Math.max(0, sp.distanceToNext - 5);
  const x = px + Math.sin(sp.bearingToNext) * d;
  const z = pz + Math.cos(sp.bearingToNext) * d;
  await page.evaluate(([tx, tz, yaw]) => window.__HD__?.teleport(tx, tz, yaw), [
    x,
    z,
    sp.bearingToNext,
  ]);
  await sleep(350);
  const after = (await state()).sprint;
  console.log(`gate ${i + 1}: ${after.status} ${after.gateIndex}/${after.gateCount}`);
  if (i === 1) await shot('02-gates');
  if (after.status !== 'finished' && after.gateIndex !== i + 1) {
    throw new Error(`gate ${i + 1} did not register`);
  }
}

s = await state();
console.log('finished', JSON.stringify(s.sprint));
if (s.sprint.status !== 'finished' || s.sprint.gateIndex !== 10) {
  throw new Error('sprint did not finish');
}
if (s.sprint.lastTime === null || s.sprint.bestTime !== s.sprint.lastTime || !s.sprint.newBest) {
  throw new Error('best time was not recorded on first run');
}
await shot('03-finish');

// T restarts, keeping the best time.
await page.keyboard.press('KeyT');
await sleep(600);
s = await state();
if (s.sprint.status !== 'running' || s.sprint.gateIndex !== 0 || s.sprint.bestTime === null) {
  throw new Error(`retry via T failed: ${JSON.stringify(s.sprint)}`);
}
console.log('retry via T ok, best kept', s.sprint.bestTime);

// Quit to title and reload; best time must persist.
await page.keyboard.press('Escape');
await sleep(500);
const quit = page.locator('button[data-action="quit"]:visible').first();
if ((await quit.count()) === 0) throw new Error('missing visible quit action on pause');
await quit.click();
await sleep(500);
await page.reload({ waitUntil: 'load' });
await sleep(2200);
s = await state();
if (s.sprint.bestTime === null) throw new Error('best time did not persist across reload');
console.log('best after reload', s.sprint.bestTime);

await browser.close();

if (issues.length) {
  console.log(`--- ${issues.length} console issue(s) ---`);
  for (const issue of issues.slice(0, 30)) console.log(issue);
  process.exitCode = 1;
} else {
  console.log('SPRINT QA PASS — no console errors or warnings');
}
