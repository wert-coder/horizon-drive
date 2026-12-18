// Mobile acceptance: touch controls drive the car, steer, drift, sound the
// horn and pause, while staying hidden on the title screen.
//
//   npm run preview
//   node scripts/qa-mobile.mjs [url]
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
const ctx = await browser.newContext({
  viewport: { width: 844, height: 390 },
  hasTouch: true,
  isMobile: true,
  deviceScaleFactor: 1,
});
const page = await ctx.newPage();
const issues = [];
page.on('console', (m) => {
  if (m.type() === 'error' || m.type() === 'warning') issues.push(`[${m.type()}] ${m.text()}`);
});
page.on('pageerror', (e) => issues.push(`[pageerror] ${e.message}`));

const sleep = (ms) => page.waitForTimeout(ms);
const snap = () => page.evaluate(() => window.__HD__?.snapshot() ?? null);
const touchClass = () => page.evaluate(() => document.querySelector('.hd-touch')?.className ?? '');
const hold = (action, id, down) =>
  page.locator(`[data-touch="${action}"]`).dispatchEvent(down ? 'pointerdown' : 'pointerup', {
    pointerId: id,
    isPrimary: true,
    pointerType: 'touch',
    button: 0,
    buttons: down ? 1 : 0,
  });
const tap = (action, id) =>
  page.locator(`[data-tap="${action}"]`).dispatchEvent('pointerdown', {
    pointerId: id,
    isPrimary: true,
    pointerType: 'touch',
    button: 0,
    buttons: 1,
  });

await page.goto(url, { waitUntil: 'load' });
// Cold loads on the live CDN can take a few seconds for the ~880 kB bundle.
await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'title', null, { timeout: 20000 });
await page.waitForFunction(() => document.querySelector('.hd-touch')?.classList.contains('is-enabled'), null, { timeout: 5000 });
check('touch layer enabled on phone', (await touchClass()).includes('is-enabled'));
check('touch controls hidden on title', !(await touchClass()).includes('is-live') && (await snap()).touchActive === false);
const titleActions = await page.locator('.hd-title button[data-action]:visible').evaluateAll((nodes) =>
  nodes.map((n) => {
    const r = n.getBoundingClientRect();
    return { action: n.dataset.action, top: r.top, bottom: r.bottom, left: r.left, right: r.right };
  }),
);
const viewport = page.viewportSize();
const endlessBtn = titleActions.find((a) => a.action === 'endless');
const settingsBtn = titleActions.find((a) => a.action === 'settings');
const inView = (b) =>
  !!b && b.top >= 0 && b.left >= 0 && b.bottom <= viewport.height && b.right <= viewport.width;
check('Endless Highway fits on the phone title', inView(endlessBtn), JSON.stringify(endlessBtn));
check('all title actions fit above the fold', titleActions.length >= 4 && titleActions.every(inView), `${titleActions.length} actions`);
await page.screenshot({ path: 'qa-shots/mobile-01-title.png' });

await page.locator('button[data-action="new"]:visible').first().click();
await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'playing', null, { timeout: 5000 });
await sleep(1200);
check('touch controls live while driving', (await touchClass()).includes('is-live') && (await snap()).touchActive === true);
const visibleButtons = await page.locator('.hd-touch.is-live .hd-tbtn:visible').count();
check('all touch buttons visible', visibleButtons >= 9, `${visibleButtons} buttons`);
await page.screenshot({ path: 'qa-shots/mobile-02-drive.png' });

// Throttle: hold GAS and expect real acceleration.
await hold('gas', 11, true);
await sleep(1500);
let s = await snap();
check('GAS accelerates', s.speedKph > 12, `${s.speedKph.toFixed(1)} km/h`);

// Steering: keep GAS, hold LEFT; heading must swing left (positive yaw).
const h0 = s.heading;
await hold('left', 12, true);
await sleep(900);
s = await snap();
await hold('left', 12, false);
let dh = s.heading - h0;
while (dh > Math.PI) dh -= Math.PI * 2;
while (dh < -Math.PI) dh += Math.PI * 2;
check('LEFT steers left', dh > 0.12, `${(dh * (180 / Math.PI)).toFixed(1)}°`);

// Drift while rolling.
await hold('drift', 13, true);
await page
  .waitForFunction(() => window.__HD__?.snapshot().controls.handbrake === true, null, { timeout: 3000 })
  .catch(() => {});
s = await snap();
check('DRIFT engages handbrake', s.controls.handbrake === true);
await hold('drift', 13, false);

// Horn.
await hold('horn', 14, true);
await page
  .waitForFunction(() => window.__HD__?.snapshot().controls.horn === true, null, { timeout: 3000 })
  .catch(() => {});
s = await snap();
check('HORN sounds', s.controls.horn === true);
await hold('horn', 14, false);
await hold('gas', 11, false);
await sleep(150);

// Pause button opens the pause menu and hides the driving controls.
await tap('pause', 15);
await page
  .waitForFunction(() => window.__HD__?.snapshot().mode === 'paused', null, { timeout: 3000 })
  .catch(() => {});
await sleep(250);
s = await snap();
const open = await page.evaluate(() => !!document.querySelector('.hd-menu.hd-open'));
check('pause button pauses', s.mode === 'paused' && open, s.mode);
check('touch controls hide on pause', !(await touchClass()).includes('is-live') && s.touchActive === false);
await page.screenshot({ path: 'qa-shots/mobile-03-pause.png' });

await page.locator('button[data-action="resume"]:visible').first().click();
await sleep(700);
s = await snap();
check('resume restores touch controls', s.mode === 'playing' && (await touchClass()).includes('is-live'));

await browser.close();

const failed = checks.filter((c) => !c.ok);
if (issues.length) {
  console.log(`--- ${issues.length} console issue(s) ---`);
  for (const issue of issues.slice(0, 30)) console.log(issue);
}
if (failed.length || issues.length) {
  console.log(`MOBILE QA FAIL — ${failed.length} check(s), ${issues.length} console issue(s)`);
  process.exitCode = 1;
} else {
  console.log(`MOBILE QA PASS — ${checks.length} checks, 0 console issues`);
}
