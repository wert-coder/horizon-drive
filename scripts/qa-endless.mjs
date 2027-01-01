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
  s.endless.cars === 40 &&
  s.endless.forwardCars === 20 &&
  s.endless.backwardCars === 20 &&
  s.endless.visibleCars >= 20 &&
  s.endless.chunks >= 6 &&
  s.endless.tiles >= 20 &&
  s.endless.railColliders > 0 &&
  s.endless.lamps > 0 &&
  s.endless.signs > 0 &&
  s.wind.active === false &&
  s.wind.opacity === 0 &&
  s.damage === 0;
check(
  'Endless Highway enters in the inner lane with a 40-car two-way fleet',
  startOk,
  JSON.stringify({
    world: s.world,
    surface: s.surface,
    lateral: s.endless.lateral,
    cars: s.endless.cars,
    twoWay: `${s.endless.forwardCars}/${s.endless.backwardCars}`,
    visibleCars: s.endless.visibleCars,
    chunks: s.endless.chunks,
    tiles: s.endless.tiles,
    rails: s.endless.railColliders,
    lamps: s.endless.lamps,
    signs: s.endless.signs,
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
  jump.endless.cars === 40 &&
  jump.endless.visibleCars >= 12 &&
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

// NPC-vs-NPC behaviour: stage a slower leader in the middle lane so the
// follower must signal and move over, then stage a tail-to-tail overlap so the
// pairwise resolver has to separate real contact without leaving a ghost.
const laneBefore = await snap();
const laneStage = await page.evaluate(() => window.__HD__.endlessStageNpcScenario('lane'));
check('NPC overtaking scenario staged', !!laneStage, JSON.stringify(laneStage));
let laneSeen = laneBefore;
for (let t = 0; t < 20; t++) {
  await sleep(150);
  laneSeen = await snap();
  if (laneSeen.endless.npcLaneChanges > laneBefore.endless.npcLaneChanges) break;
}
check(
  'NPC traffic signals and changes lanes to overtake',
  laneSeen.endless.npcLaneChanges > laneBefore.endless.npcLaneChanges,
  JSON.stringify({
    before: laneBefore.endless.npcLaneChanges,
    after: laneSeen.endless.npcLaneChanges,
    cars: laneSeen.endless.cars,
  }),
);

const contactBefore = await snap();
const contactStage = await page.evaluate(() => window.__HD__.endlessStageNpcScenario('contact'));
check('NPC contact scenario staged', !!contactStage, JSON.stringify(contactStage));
await sleep(150);
let contactSeen = await snap();
let maxContacts = contactSeen.endless.npcContacts - contactBefore.endless.npcContacts;
let maxOverlaps = contactSeen.endless.overlaps;
for (let t = 0; t < 20 && contactSeen.endless.npcContacts <= contactBefore.endless.npcContacts; t++) {
  await sleep(100);
  contactSeen = await snap();
  maxContacts = Math.max(
    maxContacts,
    contactSeen.endless.npcContacts - contactBefore.endless.npcContacts,
  );
  maxOverlaps = Math.max(maxOverlaps, contactSeen.endless.overlaps);
}
check(
  'NPC-NPC contacts resolve without overlap',
  maxContacts >= 1 && maxOverlaps === 0 && contactSeen.endless.overlaps === 0,
  JSON.stringify({
    contacts: maxContacts,
    overlaps: maxOverlaps,
    cars: contactSeen.endless.cars,
    visibleCars: contactSeen.endless.visibleCars,
  }),
);

// Elevated bridges: a jump onto the deck must put the player 13 m above the
// grounded centreline with concrete piers underneath, and back to grade past
// the span. The road stays continuous asphalt throughout.
await page.evaluate(() => window.__HD__.endlessJump(1090, 1.583));
await sleep(900);
const deck = await snap();
await page.evaluate(() => window.__HD__.endlessJump(1500, 1.583));
await sleep(700);
const grade = await snap();
const bridgeOk =
  deck.world === 'endless' &&
  deck.surface === 'asphalt' &&
  Math.abs(deck.endless.s - 1090) < 3 &&
  Math.abs(deck.endless.bridgeLift - 13) < 0.2 &&
  deck.endless.piers >= 24 &&
  deck.endless.lamps >= 10 &&
  deck.damage === 0 &&
  grade.world === 'endless' &&
  grade.surface === 'asphalt' &&
  Math.abs(grade.endless.bridgeLift) < 0.05;
check(
  'elevated bridge deck carries the highway on piers and returns to grade',
  bridgeOk,
  JSON.stringify({
    deckLift: deck.endless.bridgeLift,
    piers: deck.endless.piers,
    lamps: deck.endless.lamps,
    gradeLift: grade.endless.bridgeLift,
    surface: deck.surface,
  }),
);

// Long stream: deterministic full-throttle run across a chunk boundary so the
// chunk/tile pools recycle while the body-accurate collision solver is live.
// Traffic is paused for the scripted run so NPCs cannot perturb the line.
await page.evaluate(() => {
  const hd = window.__HD__;
  hd.setTrafficEnabled(false);
  hd.simPause(true);
});
await page.evaluate(() => window.__HD__.endlessJump(6180));
const sBefore = (await snap()).endless.s;
const long = await page.evaluate(() => {
  const hd = window.__HD__;
  for (let i = 0; i < 360; i++) hd.simStep(1 / 60, { throttle: 1 });
  return hd.snapshot();
});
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
  }),
);

// Speed cue: the sustained acceleration run must drive the camera-space wind
// streaks up to readable opacity/length (sampled while still at speed; the
// long straight-line run above may end on a curve or against traffic).
const windOk =
  drive.speedKph > 55 &&
  drive.wind.active === true &&
  drive.wind.streaks === 64 &&
  drive.wind.opacity >= 0.06 &&
  drive.wind.length >= 2.0 &&
  Math.abs(drive.wind.speedKph - drive.speedKph) < 8;
check(
  'speed wind streaks build with speed',
  windOk,
  JSON.stringify(drive.wind),
);

// Guardrail crash: deterministic throttle + hard steer into the right rail.
// The body-accurate solver must report a rail impact with a real inward
// normal, keep body penetration under 5 cm and settle just clear of the rail.
const crashRun = await page.evaluate(() => {
  const hd = window.__HD__;
  const segDist = (px, pz, ax, az, bx, bz) => {
    const abx = bx - ax;
    const abz = bz - az;
    const len2 = abx * abx + abz * abz;
    let t = len2 > 1e-9 ? ((px - ax) * abx + (pz - az) * abz) / len2 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    return Math.hypot(px - (ax + abx * t), pz - (az + abz * t));
  };
  const bodyGap = () => {
    const f = hd.bodyFootprint();
    const near = hd.collidersNear(f.x, f.z, 5).filter((c) => c.tag === 'rail');
    let best = 99;
    for (const c of near) {
      for (const [px, pz] of [
        [f.frontX, f.frontZ],
        [f.rearX, f.rearZ],
      ]) {
        const g = segDist(px, pz, c.ax, c.az, c.bx, c.bz) - c.radius - f.bodyRadius;
        if (g < best) best = g;
      }
    }
    return best;
  };
  hd.endlessJump(360);
  hd.clearImpactLog();
  const before = hd.snapshot();
  let maxSpeed = 0;
  let minGap = 99;
  let maxLat = 0;
  for (let i = 0; i < 600; i++) {
    const steer = i >= 150 && i < 162 ? 1 : 0;
    const controls = i < 420 ? { throttle: 1, steer } : { steer: 0 };
    hd.simStep(1 / 60, controls);
    const cur = hd.snapshot();
    if (i < 260) {
      maxSpeed = Math.max(maxSpeed, cur.speedKph);
      maxLat = Math.max(maxLat, Math.abs(cur.endless.lateral));
    }
    if (i >= 150) minGap = Math.min(minGap, bodyGap());
  }
  const end = hd.snapshot();
  const log = hd.impactLog();
  const railHits = log.filter((e) => e.kind === 'rail');
  const firstRail = railHits[0] ?? null;
  return {
    beforeDamage: before.damage,
    maxSpeed,
    maxLat,
    minGap: Number.isFinite(minGap) ? minGap : null,
    settledGap: bodyGap(),
    endSpeed: end.speedKph,
    damage: end.damage,
    surface: end.surface,
    lateral: end.endless.lateral,
    logLen: log.length,
    railHits: railHits.length,
    firstRail,
  };
});
// Resume real time so wind streaks (not stepped by simStep) settle, then read.
await page.evaluate(() => window.__HD__.simPause(false));
await sleep(350);
const crash = await snap();
const crashOk =
  crashRun.maxSpeed > 40 &&
  crashRun.endSpeed < 12 &&
  crashRun.lateral < 12 &&
  crashRun.damage > crashRun.beforeDamage + 0.004 &&
  crash.speedKph < 12 &&
  crash.wind.active === false &&
  crash.wind.opacity < 0.03 &&
  crashRun.railHits >= 1 &&
  !!crashRun.firstRail &&
  crashRun.firstRail.colliderId.startsWith('rail-') &&
  crashRun.firstRail.hpLoss > 0 &&
  Math.abs(Math.hypot(crashRun.firstRail.nx, crashRun.firstRail.nz) - 1) < 0.02 &&
  crashRun.minGap !== null &&
  crashRun.minGap >= -0.05 &&
  crashRun.settledGap >= 0 &&
  crashRun.settledGap <= 0.12;
check(
  'guardrail crash stops the car without tunneling',
  crashOk,
  JSON.stringify({
    maxSpeed: crashRun.maxSpeed.toFixed(0),
    endSpeed: crashRun.endSpeed.toFixed(1),
    maxLat: crashRun.maxLat.toFixed(2),
    damage: `${(crashRun.beforeDamage * 100).toFixed(0)}% → ${(crashRun.damage * 100).toFixed(0)}%`,
    wind: crash.wind.opacity,
    railHits: crashRun.railHits,
    colliderId: crashRun.firstRail?.colliderId ?? null,
    normal: crashRun.firstRail
      ? [crashRun.firstRail.nx.toFixed(3), crashRun.firstRail.nz.toFixed(3)]
      : null,
    maxPen: crashRun.minGap === null ? null : (-crashRun.minGap).toFixed(4),
    settledGap: crashRun.settledGap.toFixed(4),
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
// Restore the endless NPC fleet for the remaining save/restart checks.
await page.evaluate(() => window.__HD__.setTrafficEnabled(true));
await sleep(250);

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

// Pause -> Restart resumes the active mode: Endless Highway from s=0 with
// full health instead of dropping back to free roam.
await page.keyboard.press('Escape');
await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'paused', null, { timeout: 3000 });
await sleep(350);
await click('restart');
await page.waitForFunction(
  () => {
    const q = window.__HD__?.snapshot();
    return q?.mode === 'playing' && q?.endless?.active && q.endless.s < 2;
  },
  null,
  { timeout: 8000 },
);
await sleep(700);
const resumedRestart = await snap();
const restartLabel = await page.locator('[data-pause="restart-sub"]').first().textContent();
check(
  'Pause Restart resumes Endless Highway from a fresh run',
  resumedRestart.mode === 'playing' &&
    resumedRestart.world === 'endless' &&
    resumedRestart.endless.active === true &&
    resumedRestart.endless.s < 2 &&
    resumedRestart.surface === 'asphalt' &&
    resumedRestart.hp === resumedRestart.maxHp &&
    resumedRestart.playMode === 'endless' &&
    (restartLabel ?? '').includes('ENDLESS'),
  JSON.stringify({ s: resumedRestart.endless.s, hp: resumedRestart.hp, label: restartLabel?.trim() }),
);

// Leaving Endless via the title's New Drive restores the populated static world.
await page.keyboard.press('Escape');
await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'paused', null, { timeout: 3000 });
await sleep(350);
await click('quit');
await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'title', null, { timeout: 5000 });
await sleep(450);
await click('new');
await page.waitForFunction(() => window.__HD__?.snapshot().world === 'static', null, { timeout: 8000 });
await sleep(900);
const back = await snap();
const backOk =
  back.mode === 'playing' &&
  back.world === 'static' &&
  back.endless.active === false &&
  back.traffic.cars === 96 &&
  back.traffic.glb === back.traffic.cars &&
  back.traffic.visible > 0 &&
  back.traffic.routes >= 8 &&
  back.traffic.overlaps === 0 &&
  back.sprint.gateCount === 10;
check(
  'Title New Drive returns to the populated static world',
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
await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'title', null, { timeout: 5000 });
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

/* ---- RC-03: save/reload determinism at a lifted crest and in a dip ---- */
async function saveReloadAtFeature(kindWanted) {
  const target = await page.evaluate((kind) => {
    const HD = window.__HD__;
    for (let c = 0; c <= 5; c++) {
      HD.endlessJump(c * 1600 + 10, 1.58);
      const d = HD.airtimeDebug();
      const f = (d.endlessDeck?.features ?? []).find((x) => x.kind === kind);
      if (f) {
        const mid =
          kind === 'crest' || kind === 'tabletop'
            ? f.start + f.ramp + f.top * 0.5 + 0.01
            : f.start + (f.end - f.start) * 0.5;
        return { ...f, mid };
      }
    }
    return null;
  }, kindWanted);
  if (!target) return null;
  const before = await page.evaluate((s) => {
    const HD = window.__HD__;
    HD.endlessJump(s, 1.58);
    const sn = HD.snapshot();
    const d = HD.airtimeDebug();
    return {
      s: sn.endless.s,
      pos: sn.pos,
      lift: sn.endless.featureLift,
      active: d.feature?.id ?? null,
      surface: sn.surface,
      vertical: sn.endless.verticalFeatures,
    };
  }, target.mid);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'paused', null, { timeout: 3000 });
  await sleep(350);
  await click('quit');
  await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'title', null, { timeout: 5000 });
  await sleep(450);
  await click('continue');
  await page.waitForFunction(() => window.__HD__?.snapshot().world === 'endless', null, { timeout: 8000 });
  await sleep(700);
  const after = await page.evaluate(() => {
    const HD = window.__HD__;
    const sn = HD.snapshot();
    const d = HD.airtimeDebug();
    return {
      s: sn.endless.s,
      pos: sn.pos,
      lift: sn.endless.featureLift,
      active: d.feature?.id ?? null,
      surface: sn.surface,
      vertical: sn.endless.verticalFeatures,
    };
  });
  return { target, before, after };
}
const crestReload = await saveReloadAtFeature('crest');
const dipReload = await saveReloadAtFeature('dip');
const reloadOk = (r, sign) =>
  r !== null &&
  r.before.vertical === true &&
  r.after.vertical === true &&
  r.before.surface === 'asphalt' &&
  r.after.surface === 'asphalt' &&
  r.before.active === r.target.id &&
  r.after.active === r.target.id &&
  sign * r.before.lift > 0.5 &&
  Math.abs(r.after.s - r.before.s) <= 3.2 &&
  Math.abs(r.after.lift - r.before.lift) <= 0.06 &&
  Math.abs(r.after.pos[1] - r.before.pos[1]) <= 0.25 &&
  Math.hypot(r.after.pos[0] - r.before.pos[0], r.after.pos[2] - r.before.pos[2]) <= 2.5;
check(
  'Save & Quit → Continue restores the same pose/lift on an Endless crest (deterministic deck)',
  reloadOk(crestReload, 1),
  JSON.stringify(
    crestReload
      ? {
          id: crestReload.target.id,
          lift: `${crestReload.before.lift}→${crestReload.after.lift}`,
          s: `${crestReload.before.s}→${crestReload.after.s}`,
          y: `${crestReload.before.pos[1]}→${crestReload.after.pos[1]}`,
          active: `${crestReload.before.active}→${crestReload.after.active}`,
          surface: `${crestReload.before.surface}→${crestReload.after.surface}`,
          vertical: `${crestReload.before.vertical}→${crestReload.after.vertical}`,
        }
      : null,
  ),
);
check(
  'Save & Quit → Continue restores the same pose/lift in an Endless dip (deterministic deck)',
  reloadOk(dipReload, -1),
  JSON.stringify(
    dipReload
      ? {
          id: dipReload.target.id,
          lift: `${dipReload.before.lift}→${dipReload.after.lift}`,
          s: `${dipReload.before.s}→${dipReload.after.s}`,
          y: `${dipReload.before.pos[1]}→${dipReload.after.pos[1]}`,
          active: `${dipReload.before.active}→${dipReload.after.active}`,
          surface: `${dipReload.before.surface}→${dipReload.after.surface}`,
          vertical: `${dipReload.before.vertical}→${dipReload.after.vertical}`,
        }
      : null,
  ),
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
