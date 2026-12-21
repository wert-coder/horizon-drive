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
const centerOf = (sel) =>
  page.evaluate((s) => {
    const r = document.querySelector(s).getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }, sel);
const press = async (sel) => {
  const p = await centerOf(sel);
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
};
const release = () => page.mouse.up();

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
const titleHints = await page.evaluate(() => {
  const visible = (sel) => {
    const el = document.querySelector(sel);
    return !!el && getComputedStyle(el).display !== 'none';
  };
  return {
    touchLegend: visible('.hd-legend-touch'),
    keyboardLegend: visible('.hd-legend-desktop'),
    keyboardHint: visible('.hd-hint'),
    shortLandscape: innerHeight <= 520 && innerWidth > innerHeight,
  };
});
check(
  'title hides keyboard hints on touch',
  !titleHints.keyboardLegend && !titleHints.keyboardHint,
  JSON.stringify(titleHints),
);
check(
  'touch legend shows when the title has room',
  titleHints.touchLegend || titleHints.shortLandscape,
  JSON.stringify(titleHints),
);
await page.screenshot({ path: 'qa-shots/mobile-01-title.png' });

await page.locator('button[data-action="new"]:visible').first().click();
await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'playing', null, { timeout: 5000 });
await sleep(1200);
check('touch controls live while driving', (await touchClass()).includes('is-live') && (await snap()).touchActive === true);
const visibleButtons = await page.locator('.hd-touch.is-live .hd-tbtn:visible').count();
check('all touch buttons visible', visibleButtons >= 9, `${visibleButtons} buttons`);
const touchLayout = await page.evaluate(() => {
  const vw = innerWidth;
  const vh = innerHeight;
  const rect = (el) => {
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, r: r.right, b: r.bottom, w: r.width, h: r.height };
  };
  const buttons = [...document.querySelectorAll('.hd-touch.is-live .hd-tbtn')]
    .filter((el) => getComputedStyle(el).display !== 'none')
    .map((el) => ({ a: el.dataset.touch || el.dataset.tap, ...rect(el) }));
  const overlaps = [];
  for (let i = 0; i < buttons.length; i++) {
    for (let j = i + 1; j < buttons.length; j++) {
      const a = buttons[i];
      const b = buttons[j];
      if (a.x < b.r && b.x < a.r && a.y < b.b && b.y < a.b) overlaps.push(`${a.a}/${b.a}`);
    }
  }
  const offscreen = buttons
    .filter((b) => b.x < 0 || b.y < 0 || b.r > vw || b.b > vh)
    .map((b) => b.a);
  const speedo = rect(document.querySelector('.hd-speedo'));
  const utility = rect(document.querySelector('.hd-touch-top'));
  const utilityClear =
    utility.r <= speedo.x || utility.x >= speedo.r || utility.b <= speedo.y || utility.y >= speedo.b;
  return {
    overlaps,
    offscreen,
    utilityClear,
    minTarget: Math.round(Math.min(...buttons.map((b) => Math.min(b.w, b.h)))),
  };
});
check(
  'touch controls never overlap each other or leave the screen',
  touchLayout.overlaps.length === 0 && touchLayout.offscreen.length === 0,
  JSON.stringify(touchLayout),
);
check(
  'touch targets are thumb-sized (>=38px)',
  touchLayout.minTarget >= 38,
  `${touchLayout.minTarget}px`,
);
check('camera/pause cluster clears the speedometer', touchLayout.utilityClear);

/* The closed menu must be fully out of the hit-test tree. When it is not,
   the last active view sits invisibly over the canvas and eats every real
   touch, while synthetic dispatchEvent tests still pass. */
const touchHits = await page.evaluate(() => {
  const menu = document.querySelector('.hd-menu');
  const buttons = [...document.querySelectorAll('.hd-touch.is-live .hd-tbtn')].filter(
    (el) => getComputedStyle(el).display !== 'none',
  );
  const blocked = buttons
    .filter((el) => {
      const r = el.getBoundingClientRect();
      const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return !(hit === el || el.contains(hit));
    })
    .map((el) => el.dataset.touch || el.dataset.tap);
  return {
    menuClosed: !menu?.classList.contains('hd-open'),
    activeViews: document.querySelectorAll('.hd-menu .hd-view.hd-active').length,
    blocked,
    buttons: buttons.length,
  };
});
check(
  'closed menu never covers the touch controls',
  touchHits.menuClosed && touchHits.activeViews === 0 && touchHits.blocked.length === 0,
  JSON.stringify(touchHits),
);

// Real pointer input (hit-tested, not dispatched) must reach the controls.
const gasSel = '.hd-touch.is-live .hd-tbtn-gas';
const speedBefore = (await snap()).speedKph;
await press(gasSel);
await sleep(1400);
let s = await snap();
await release();
check(
  'a real press on GAS accelerates the car',
  s.speedKph > speedBefore + 12,
  `${speedBefore.toFixed(1)} → ${s.speedKph.toFixed(1)} km/h`,
);
await page.screenshot({ path: 'qa-shots/mobile-02-drive.png' });

// Steering while coasting: hold LEFT; heading must swing left (positive yaw).
const h0 = s.heading;
await press('.hd-touch.is-live .hd-tbtn-steer[data-touch="left"]');
await sleep(750);
s = await snap();
await release();
let dh = s.heading - h0;
while (dh > Math.PI) dh -= Math.PI * 2;
while (dh < -Math.PI) dh += Math.PI * 2;
check('a real hold on LEFT steers left', dh > 0.12, `${(dh * (180 / Math.PI)).toFixed(1)}°`);

// Drift while rolling.
await press('.hd-touch.is-live .hd-tbtn[data-touch="drift"]');
await page
  .waitForFunction(() => window.__HD__?.snapshot().controls.handbrake === true, null, { timeout: 3000 })
  .catch(() => {});
s = await snap();
check('DRIFT engages handbrake', s.controls.handbrake === true);
await release();

// Horn.
await press('.hd-touch.is-live .hd-tbtn[data-touch="horn"]');
await page
  .waitForFunction(() => window.__HD__?.snapshot().controls.horn === true, null, { timeout: 3000 })
  .catch(() => {});
s = await snap();
check('HORN sounds', s.controls.horn === true);
await release();
await sleep(150);

// Pause button opens the pause menu and hides the driving controls.
await press('.hd-touch.is-live .hd-tbtn[data-tap="pause"]');
await release();
await page
  .waitForFunction(() => window.__HD__?.snapshot().mode === 'paused', null, { timeout: 3000 })
  .catch(() => {});
await sleep(250);
s = await snap();
const open = await page.evaluate(() => !!document.querySelector('.hd-menu.hd-open'));
check('pause button pauses', s.mode === 'paused' && open, s.mode);
check('touch controls hide on pause', !(await touchClass()).includes('is-live') && s.touchActive === false);
const pauseHints = await page.evaluate(() => {
  const visible = (sel) => {
    const el = document.querySelector(sel);
    return !!el && getComputedStyle(el).display !== 'none';
  };
  return {
    touchCheats: visible('.hd-cheats-touch'),
    keyboardCheats: visible('.hd-cheats-desktop'),
    escFoot: visible('.hd-pause-foot'),
  };
});
check(
  'pause shows touch controls instead of keyboard keys',
  pauseHints.touchCheats && !pauseHints.keyboardCheats && !pauseHints.escFoot,
  JSON.stringify(pauseHints),
);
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
