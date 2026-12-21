// Direction-aware crash response: side swipes shove the car sideways, rear
// impacts add forward momentum, front impacts match the struck car's speed and
// head-ons rebound, while static obstacles still pause the car before it can
// drive off. Runs against the deterministic collision probe so the numbers are
// not at the mercy of traffic staging.
//
//   npm run preview
//   node scripts/qa-crash.mjs [url]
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
const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
const issues = [];
page.on('console', (m) => {
  if (m.type() === 'error' || m.type() === 'warning') issues.push(`[${m.type()}] ${m.text()}`);
});
page.on('pageerror', (e) => issues.push(`[pageerror] ${e.message}`));

await page.goto(url, { waitUntil: 'load' });
await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'title', null, { timeout: 20000 });

const probe = (spec) =>
  page.evaluate((s) => window.__HD__.collisionProbe({ yaw: 0, ...s }), spec);
const r2 = (v) => Math.round(v * 100) / 100;

/* The car faces +z: a collider ahead pushes with n=-z, one behind with n=+z,
   one on the right with n=-x. */
const front = await probe({ vx: 0, vz: 30, nx: 0, nz: -1, colliderVx: 0, colliderVz: 10, contactDz: 2.1 });
check(
  'rear-ending a moving car keeps the player rolling',
  front.vz > 5 && front.vz < 9 && front.speed > 5 && front.hold > 0.3 && front.hold < 0.6,
  JSON.stringify({ v: r2(front.vz), speed: r2(front.speed), hold: r2(front.hold), dmg: r2(front.damage) }),
);
check('rear-ending a moving car trades paint', front.damage > 0.01, r2(front.damage).toString());

const frontStopped = await probe({ vx: 0, vz: 20, nx: 0, nz: -1, colliderVx: 0, colliderVz: 0, contactDz: 2.1 });
check(
  'rear-ending a stopped car does not teleport through it',
  Math.abs(frontStopped.vz) < 0.05 && frontStopped.hold > 0.3,
  JSON.stringify({ v: r2(frontStopped.vz), hold: r2(frontStopped.hold) }),
);

const frontOffset = await probe({ vx: 0, vz: 30, nx: -0.2, nz: -0.9799, colliderVx: 0, colliderVz: 10, contactDz: 2.05, contactDx: 0.8 });
check(
  'an offset front hit deflects the car and spins the nose',
  Math.abs(frontOffset.vx) > 2 && Math.abs(frontOffset.impactYawRate) > 0.05,
  JSON.stringify({ vx: r2(frontOffset.vx), yaw: r2(frontOffset.impactYawRate) }),
);

const rear = await probe({ vx: 0, vz: 10, nx: 0, nz: 1, colliderVx: 0, colliderVz: 20, contactDz: -2.1 });
check(
  'being rear-ended shoves the player forward',
  rear.vz > 14 && rear.speed > 14 && rear.hold > 0 && rear.hold <= 0.15,
  JSON.stringify({ v: r2(rear.vz), hold: r2(rear.hold), dmg: r2(rear.damage) }),
);

const side = await probe({ vx: 2, vz: 25, nx: -1, nz: 0, colliderVx: 0, colliderVz: 15, contactDz: 0.8, contactDx: 1.0 });
check(
  'a side swipe keeps forward speed and shoves sideways',
  side.vz > 23 && side.vx < -0.5 && side.hold <= 0.12,
  JSON.stringify({ vx: r2(side.vx), vz: r2(side.vz), hold: r2(side.hold) }),
);

const sideBig = await probe({ vx: 12, vz: 25, nx: -1, nz: 0, colliderVx: 0, colliderVz: 15, contactDz: 0.5, contactDx: 1.0 });
check(
  'a hard side hit throws the car clear without stopping it',
  sideBig.vx < -4 && sideBig.vz > 22 && sideBig.hold <= 0.15,
  JSON.stringify({ vx: r2(sideBig.vx), vz: r2(sideBig.vz), hold: r2(sideBig.hold) }),
);

const headOn = await probe({ vx: 0, vz: 25, nx: 0, nz: -1, colliderVx: 0, colliderVz: -25, contactDz: 2.1 });
check(
  'a head-on rebounds the player backward and pauses longer',
  headOn.vz < -5 && headOn.hold > 0.6 && headOn.hold < 0.9,
  JSON.stringify({ v: r2(headOn.vz), hold: r2(headOn.hold), dmg: r2(headOn.damage) }),
);

const headOnOffset = await probe({ vx: 0, vz: 25, nx: -0.35, nz: -0.937, colliderVx: 0, colliderVz: -25, contactDz: 2.0, contactDx: 0.9 });
check(
  'an offset head-on deflects sideways instead of a clean stop',
  Math.abs(headOnOffset.vx) > 2 && headOnOffset.hold > 0.6,
  JSON.stringify({ vx: r2(headOnOffset.vx), vz: r2(headOnOffset.vz), hold: r2(headOnOffset.hold) }),
);

const tree = await probe({ vx: 0, vz: 20, nx: 0, nz: -1, kind: 'tree', contactDz: 2.1 });
check(
  'a static obstacle still stops the car for a real pause',
  tree.speed < 0.1 && tree.hold > 0.8 && tree.hold < 1.2,
  JSON.stringify({ speed: r2(tree.speed), hold: r2(tree.hold) }),
);

const graze = await probe({ vx: 0.02, vz: 25, nx: -1, nz: 0, colliderVx: 0, colliderVz: 15, contactDz: 0.5, contactDx: 1.0 });
check(
  'paint-level grazes do not trigger a crash',
  Math.abs(graze.speed - 25) < 0.05 && graze.hold === 0 && graze.damage === 0,
  JSON.stringify({ speed: r2(graze.speed), hold: graze.hold, dmg: graze.damage }),
);

await browser.close();

const failed = checks.filter((c) => !c.ok);
if (issues.length) {
  console.log(`--- ${issues.length} console issue(s) ---`);
  for (const issue of issues.slice(0, 30)) console.log(issue);
}
if (failed.length || issues.length) {
  console.log(`CRASH QA FAIL — ${failed.length} check(s), ${issues.length} console issue(s)`);
  process.exitCode = 1;
} else {
  console.log(`CRASH QA PASS — ${checks.length} checks, 0 console issues`);
}
