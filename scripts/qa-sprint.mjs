// Horizon Sprint smoke test: starts a run from the title menu, verifies the
// route metadata + timer, checks plane-crossing gate rules (reverse, opposite
// lane, outside-lateral, skipped gate do not advance; forward crossings do),
// steps through all 10 gates with the debug teleport helper, finishes,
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

const OLD_KEY = 'horizon-drive.sprint.v1';
const NEW_KEY = 'horizon-drive.sprint.highway-sprint-v2';

await page.goto(url, { waitUntil: 'load' });
await sleep(2200);

// RC-04 record key migration: an old flat-course best time stays in
// localStorage untouched but is never read or compared for the lifted course.
await page.evaluate(
  ([oldKey, newKey]) => {
    localStorage.removeItem(newKey);
    localStorage.setItem(oldKey, '12.34');
  },
  [OLD_KEY, NEW_KEY],
);
await page.reload({ waitUntil: 'load' });
await sleep(2200);
const seeded = await page.evaluate(
  ([oldKey, newKey]) => ({
    oldValue: localStorage.getItem(oldKey),
    newValue: localStorage.getItem(newKey),
    bestTime: window.__HD__?.snapshot().sprint.bestTime ?? null,
  }),
  [OLD_KEY, NEW_KEY],
);
if (seeded.oldValue !== '12.34' || seeded.newValue !== null || seeded.bestTime !== null) {
  throw new Error(`old sprint record leaked into the v2 course: ${JSON.stringify(seeded)}`);
}
console.log('old-key migration baseline ok', JSON.stringify(seeded));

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

// Freeze the live loop and drive deterministic sim steps for the gate checks.
await page.evaluate(() => window.__HD__?.simPause(true));
await page.evaluate(() => {
  const hd = window.__HD__;
  const QA = {
    step(dt = 1 / 60) {
      hd.simStep(dt, {});
    },
    sprint() {
      return hd.snapshot().sprint;
    },
    poseAt(i) {
      const sp = hd.snapshot().sprint;
      const p = hd.roadsDebug.poseAtArc(sp.splineId, sp.gateArcs[i]);
      const dir = sp.direction;
      const tx = p.tx * dir;
      const tz = p.tz * dir;
      return { x: p.x, z: p.z, tx, tz, rx: tz, rz: -tx, arc: sp.gateArcs[i] };
    },
    teleportGate(i, along, lateral) {
      const g = QA.poseAt(i);
      const x = g.x + g.tx * along + g.rx * lateral;
      const z = g.z + g.tz * along + g.rz * lateral;
      hd.teleport(x, z, Math.atan2(g.tx, g.tz));
    },
  };
  window.__SPRINT_QA__ = QA;
});

// Route metadata: explicit course id, exact-arc gate poses, profile corridor.
const meta = await page.evaluate(() => {
  const hd = window.__HD__;
  const sp = hd.snapshot().sprint;
  const hw = hd.roadsDebug.splines.find((x) => x.id === sp.splineId) ?? null;
  const ng = sp.nextGate;
  const at0 = ng ? hd.roadsDebug.poseAtArc(sp.splineId, sp.gateArcs[0]) : null;
  const expected = hw
    ? Array.from({ length: sp.gateCount }, (_, i) => {
        const raw = sp.startArc + sp.firstGateAhead + (i * hw.length) / sp.gateCount;
        return ((raw % hw.length) + hw.length) % hw.length;
      })
    : [];
  return {
    sp,
    length: hw?.length ?? null,
    width: hw?.width ?? null,
    lanesPerDir: hw?.profile?.lanesPerDir ?? null,
    expected,
    maxArcErr: sp.gateArcs.length === expected.length
      ? Math.max(0, ...sp.gateArcs.map((a, i) => Math.abs(a - expected[i])))
      : Infinity,
    poseErr: ng && at0 ? Math.hypot(ng.cx - at0.x, ng.cz - at0.z) : Infinity,
    tangentErr: ng && at0 ? Math.hypot(ng.tx - at0.tx, ng.tz - at0.tz) : Infinity,
  };
});
if (
  meta.sp.courseId !== 'highway-sprint' ||
  meta.sp.splineId !== 'highway' ||
  meta.sp.direction !== 1 ||
  meta.sp.firstGateAhead !== 425 ||
  meta.sp.recordKey !== NEW_KEY ||
  meta.sp.gateArcs.length !== 10 ||
  meta.sp.gateHalfWidths.length !== 10 ||
  meta.sp.finishArc !== meta.sp.gateArcs[9] ||
  !(meta.maxArcErr < 1e-6) ||
  !(meta.poseErr < 1e-6) ||
  !(meta.tangentErr < 1e-6) ||
  meta.width === null ||
  !meta.sp.gateHalfWidths.every((h) => Math.abs(h - meta.width / 4) < 1e-3) ||
  !meta.sp.gateLateralCenters.every((c) => Math.abs(c - meta.width / 4) < 1e-3)
) {
  throw new Error(`sprint route metadata invalid: ${JSON.stringify({ ...meta, sp: { ...meta.sp, nextGate: undefined } })}`);
}
console.log(
  `metadata ok: ${meta.sp.courseId} gates=${meta.sp.gateArcs.length} halfWidth=${meta.sp.gateHalfWidths[0].toFixed(2)} startLateral=${meta.sp.startLateral} poseErr=${meta.poseErr.toExponential(1)}`,
);

// Plane-crossing + sector rules (deterministic, simulated steps).
const rules = await page.evaluate(() => {
  const QA = window.__SPRINT_QA__;
  const sp0 = window.__HD__.snapshot().sprint;
  const center = sp0.gateLateralCenters[0];
  const outside = center + sp0.gateHalfWidths[0] + 1.0; // dirt shoulder beyond pavement
  const opposite = -center; // oncoming carriageway
  const index = () => window.__HD__.snapshot().sprint.gateIndex;

  // Forward crossing outside the lateral corridor / off pavement: no advance.
  QA.teleportGate(0, -4, outside);
  QA.step();
  QA.teleportGate(0, 3, outside);
  QA.step();
  const outsideForward = index();

  // Forward crossing on the opposite lane: no advance.
  QA.teleportGate(0, -4, opposite);
  QA.step();
  QA.teleportGate(0, 3, opposite);
  QA.step();
  const oppositeLane = index();

  // Crossing gate 3's plane while gate 0 is expected: no advance.
  QA.teleportGate(3, -4, center);
  QA.step();
  QA.teleportGate(3, 3, center);
  QA.step();
  const skipped = index();

  // Reverse crossing (ahead -> behind) of gate 0 inside the corridor: no advance.
  QA.teleportGate(0, 3, outside);
  QA.step();
  QA.teleportGate(0, -4, center);
  QA.step();
  const reverse = index();

  // Proper forward crossing at the expected gate advances.
  QA.teleportGate(0, -4, center);
  QA.step();
  QA.teleportGate(0, 3, center);
  QA.step();
  const forward = index();
  return { outsideForward, oppositeLane, skipped, reverse, forward };
});
console.log('rules', JSON.stringify(rules));
if (
  rules.outsideForward !== 0 ||
  rules.oppositeLane !== 0 ||
  rules.skipped !== 0 ||
  rules.reverse !== 0 ||
  rules.forward !== 1
) {
  throw new Error(`sprint gate rules failed: ${JSON.stringify(rules)}`);
}

// Snapshot of the next gate arch with the live loop rendering for one beat.
await page.evaluate(() => {
  const QA = window.__SPRINT_QA__;
  const sp = window.__HD__.snapshot().sprint;
  QA.teleportGate(1, -16, sp.gateLateralCenters[1]);
  QA.step();
  return window.__HD__.simPause(false);
});
await sleep(260);
await shot('02-gates');
await page.evaluate(() => window.__HD__.simPause(true));

// Step through the remaining gates in order; larger sim steps keep the run
// above the minimum valid best time (5 s) without waiting in real time.
for (let i = 1; i < 10; i++) {
  await page.evaluate((gate) => {
    const QA = window.__SPRINT_QA__;
    const sp = window.__HD__.snapshot().sprint;
    const lat = sp.gateLateralCenters[gate];
    QA.teleportGate(gate, -4, lat);
    QA.step();
    QA.teleportGate(gate, 3, lat);
    QA.step(0.55);
  }, i);
  const after = (await state()).sprint;
  console.log(`gate ${i + 1}: ${after.status} ${after.gateIndex}/${after.gateCount}`);
  if (i < 9) {
    if (after.status !== 'running' || after.gateIndex !== i + 1) {
      throw new Error(`gate ${i + 1} did not register: ${JSON.stringify(after)}`);
    }
  } else if (after.status !== 'finished' || after.gateIndex !== 10) {
    throw new Error(`finish gate did not complete the run: ${JSON.stringify(after)}`);
  }
}

await page.evaluate(() => window.__HD__.simPause(false));
await sleep(200);

s = await state();
console.log('finished', JSON.stringify(s.sprint));
if (s.sprint.status !== 'finished' || s.sprint.gateIndex !== 10) {
  throw new Error('sprint did not finish');
}
if (
  s.sprint.lastTime === null ||
  s.sprint.bestTime !== s.sprint.lastTime ||
  !s.sprint.newBest ||
  !(s.sprint.elapsed >= 5)
) {
  throw new Error(`best time was not recorded on first run: ${JSON.stringify(s.sprint)}`);
}
const storedAfterRun = await page.evaluate(
  ([oldKey, newKey]) => ({
    oldValue: localStorage.getItem(oldKey),
    newValue: localStorage.getItem(newKey),
  }),
  [OLD_KEY, NEW_KEY],
);
if (
  storedAfterRun.oldValue !== '12.34' ||
  storedAfterRun.newValue === null ||
  Math.abs(Number(storedAfterRun.newValue) - s.sprint.bestTime) > 1e-6
) {
  throw new Error(
    `v2 best-time persistence/migration invalid: ${JSON.stringify({ ...storedAfterRun, bestTime: s.sprint.bestTime })}`,
  );
}
console.log(
  `best-time key ok: ${NEW_KEY}=${storedAfterRun.newValue} · old key untouched (${storedAfterRun.oldValue})`,
);
await shot('03-finish');

// Post-finish: the run stays engaged — Pause keeps the Sprint context (no
// duplicate Sprint entry) and R retries from gate 1 with the best kept.
await page.keyboard.press('Escape');
await sleep(450);
const finishedPause = await page.evaluate(() => {
  const pause = document.querySelector('[data-view="pause"]');
  const sprintBtn = pause?.querySelector('[data-action="sprint"]');
  return {
    active: pause?.classList.contains('hd-active') ?? false,
    sub: document.querySelector('[data-pause="restart-sub"]')?.textContent ?? '',
    sprintHidden: !sprintBtn || sprintBtn.hidden || getComputedStyle(sprintBtn).display === 'none',
  };
});
if (
  !finishedPause.active ||
  !finishedPause.sub.includes('SPRINT') ||
  !finishedPause.sprintHidden
) {
  throw new Error(
    `finished-sprint pause did not keep Sprint context: ${JSON.stringify(finishedPause)}`,
  );
}
await page.keyboard.press('Escape');
await sleep(350);
await page.keyboard.press('KeyR');
await sleep(650);
s = await state();
if (
  s.mode !== 'playing' ||
  s.playMode !== 'sprint' ||
  s.sprint.status !== 'running' ||
  s.sprint.gateIndex !== 0 ||
  s.sprint.bestTime === null
) {
  throw new Error(`R did not retry the finished sprint: ${JSON.stringify(s.sprint)}`);
}
console.log('post-finish pause context + R retry ok');

// T restarts, keeping the best time.
await page.keyboard.press('KeyT');
await sleep(600);
s = await state();
if (s.sprint.status !== 'running' || s.sprint.gateIndex !== 0 || s.sprint.bestTime === null) {
  throw new Error(`retry via T failed: ${JSON.stringify(s.sprint)}`);
}
console.log('retry via T ok, best kept', s.sprint.bestTime);

// R (reset/respawn) restarts the sprint instead of dropping to free roam.
await sleep(350);
await page.keyboard.press('KeyR');
await sleep(450);
s = await state();
console.log('reset via R', JSON.stringify({ playMode: s.playMode, status: s.sprint.status, gate: s.sprint.gateIndex }));
if (
  s.playMode !== 'sprint' ||
  s.world !== 'static' ||
  s.sprint.status !== 'running' ||
  s.sprint.gateIndex !== 0 ||
  s.sprint.bestTime === null ||
  s.mode !== 'playing'
) {
  throw new Error(`R did not resume sprint: ${JSON.stringify(s.sprint)}`);
}

// Pause -> Restart also resumes the sprint with a fresh car.
await page.keyboard.press('Escape');
await sleep(450);
const pauseRestartSub = await page.locator('[data-pause="restart-sub"]').first().textContent();
await page.locator('button[data-action="restart"]:visible').first().click();
await sleep(550);
s = await state();
if (
  s.playMode !== 'sprint' ||
  s.mode !== 'playing' ||
  s.sprint.status !== 'running' ||
  s.sprint.gateIndex !== 0 ||
  s.hp !== s.maxHp ||
  !(pauseRestartSub ?? '').includes('SPRINT')
) {
  throw new Error(`Pause Restart did not resume sprint: ${JSON.stringify({ playMode: s.playMode, sprint: s.sprint, hp: s.hp })}`);
}
console.log('pause restart resumes sprint ok');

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
const storedAfterReload = await page.evaluate(
  ([oldKey, newKey]) => ({
    oldValue: localStorage.getItem(oldKey),
    newValue: localStorage.getItem(newKey),
    recordKey: window.__HD__?.snapshot().sprint.recordKey ?? null,
  }),
  [OLD_KEY, NEW_KEY],
);
if (
  storedAfterReload.oldValue !== '12.34' ||
  storedAfterReload.newValue === null ||
  storedAfterReload.recordKey !== NEW_KEY
) {
  throw new Error(`best-time reload/migration invalid: ${JSON.stringify(storedAfterReload)}`);
}
console.log('best after reload', s.sprint.bestTime, '· old key still', storedAfterReload.oldValue);

await browser.close();

if (issues.length) {
  console.log(`--- ${issues.length} console issue(s) ---`);
  for (const issue of issues.slice(0, 30)) console.log(issue);
  process.exitCode = 1;
} else {
  console.log('SPRINT QA PASS — no console errors or warnings');
}
