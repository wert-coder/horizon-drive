// Damage 2.0 acceptance (solo balance): scaled solo impact formula, damage
// stages without a passive leak/wear death spiral, Game Over overlay/restart,
// R never repairs/escapes, and save/continue health rules (wrecked never
// saved, >=25% clamp on load). The shared multiplayer formula and the
// server-authoritative MP values are covered by the qa:race suites.
//
//   npm run preview
//   node scripts/qa-damage.mjs [url]
//
// Fails (exit 1) on: any console error, non-monotonic speed/direction/mass/
// kind damage, solo bracket misses, surviving fewer than four hard hits,
// wrong stage effects, any passive HP drain, Game Over not engaging, R
// repairing or escaping, a wrecked save, or a broken restart / title /
// continue flow.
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

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const round2 = (v) => Math.round(v * 100) / 100;
const SAVE_KEY = 'horizon-drive.save.v2';

const browser = await chromium.launch({
  executablePath: findChromium(),
  headless: true,
  args: ['--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist', '--mute-audio'],
});
const page = await browser.newPage({ viewport: { width: 1100, height: 720 } });
const issues = [];
page.on('console', (m) => {
  if (m.type() === 'error' || m.type() === 'warning') issues.push(`[${m.type()}] ${m.text()}`);
});
page.on('pageerror', (e) => issues.push(`[pageerror] ${e.message}`));

const snap = () => page.evaluate(() => window.__HD__.snapshot());
const probe = (spec) =>
  page.evaluate((s) => window.__HD__.collisionProbe({ yaw: 0, ...s }), spec);
const setHp = (hp) => page.evaluate((v) => window.__HD__.setHp(v), hp);
const saveNow = () => page.evaluate(() => window.__HD__.saveNow());
const readSave = () =>
  page.evaluate((key) => {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  }, SAVE_KEY);
const hudState = () =>
  page.evaluate(() => {
    const root = document.querySelector('.hd-root');
    const dmg = document.querySelector('.hd-damage');
    const lamps = {};
    for (const el of document.querySelectorAll('.hd-warn-lamp')) {
      lamps[el.dataset.warn ?? '?'] = el.classList.contains('hd-lit');
    }
    return {
      rootVisible: !!root && root.classList.contains('visible'),
      damageVisible: !!dmg && dmg.classList.contains('hd-visible'),
      healthVal: document.querySelector('.hd-health-value')?.textContent?.trim() ?? '',
      healthBar: document.querySelector('.hd-health-track i')?.style.width ?? '',
      damageVal: document.querySelector('.hd-damage-value')?.textContent?.trim() ?? '',
      lamps,
      dmgClasses: dmg ? Array.from(dmg.classList) : [],
      rootClasses: root ? Array.from(root.classList) : [],
      hitdirReady:
        !!document.querySelector('.hd-hitdir .hd-hitdir-arrow') &&
        !!document.querySelector('.hd-hitdir-text'),
    };
  });
const menuState = () =>
  page.evaluate(() => {
    const menu = document.querySelector('.hd-menu');
    const view = document.querySelector('.hd-view.hd-active');
    const text = (sel) => document.querySelector(sel)?.textContent?.trim() ?? '';
    const goView = document.querySelector('[data-view="gameover"]');
    return {
      open: !!menu && menu.classList.contains('hd-open'),
      view: view?.getAttribute('data-view') ?? null,
      cause: text('[data-go="cause"]'),
      vehicle: text('[data-go="vehicle"]'),
      distance: text('[data-go="distance"]'),
      topSpeed: text('[data-go="topSpeed"]'),
      time: text('[data-go="time"]'),
      drift: text('[data-go="drift"]'),
      gameoverVisible: !!goView && goView.classList.contains('hd-active') && goView.offsetParent !== null,
      runMode: text('[data-go="run-mode"]'),
      restartSub: text('[data-go="restart-sub"]'),
      restartBtn: document.querySelectorAll('.hd-gameover [data-action="gameover-restart"]').length,
      titleBtn: document.querySelectorAll('.hd-gameover [data-action="gameover-title"]').length,
    };
  });
const wastedState = () =>
  page.evaluate(() => {
    const root = document.querySelector('[data-wasted-root]');
    const title = document.querySelector('[data-wasted="title"]');
    const cause = document.querySelector('[data-wasted="cause"]');
    const vehicle = document.querySelector('[data-wasted="vehicle"]');
    const goView = document.querySelector('[data-view="gameover"]');
    const menu = document.querySelector('.hd-menu');
    const hud = document.querySelector('.hd-root');
    const cs = root ? getComputedStyle(root) : null;
    const ts = title ? getComputedStyle(title) : null;
    const r = root?.getBoundingClientRect();
    const tr = title?.getBoundingClientRect();
    return {
      active: !!root && root.classList.contains('hd-active'),
      leaving: !!root && root.classList.contains('hd-leaving'),
      visible:
        !!root &&
        !!cs &&
        root.classList.contains('hd-active') &&
        cs.display !== 'none' &&
        cs.visibility !== 'hidden' &&
        !!r &&
        r.width > 0 &&
        r.height > 0,
      pointerEvents: cs?.pointerEvents ?? '',
      titleText: title?.textContent?.trim() ?? '',
      titleVisible:
        !!title &&
        !!ts &&
        ts.display !== 'none' &&
        ts.visibility !== 'hidden' &&
        parseFloat(ts.opacity) > 0.9 &&
        !!tr &&
        tr.width > 0 &&
        tr.height > 0,
      cause: cause?.textContent?.trim() ?? '',
      vehicle: vehicle?.textContent?.trim() ?? '',
      buttons: root ? root.querySelectorAll('button, a, input, select, [tabindex]').length : -1,
      bodyClass: document.body.classList.contains('hd-wasted-active'),
      gameoverActive: !!goView && goView.classList.contains('hd-active'),
      menuOpen: !!menu && menu.classList.contains('hd-open'),
      hudVisible: !!hud && hud.classList.contains('visible'),
    };
  });
async function clickAction(action) {
  await page.locator(`button[data-action="${action}"]:visible`).first().click();
}
async function waitMode(mode, timeout = 8000) {
  await page.waitForFunction((m) => window.__HD__?.snapshot().mode === m, mode, { timeout });
}
async function waitGameOver(timeout = 15000) {
  await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'gameover', null, { timeout });
  await sleep(180);
}
async function runStageAccel(hp, ms = 2200) {
  await page.evaluate(() => window.__HD__.endlessJump(0));
  await sleep(250);
  await setHp(hp);
  await sleep(120);
  await page.keyboard.down('KeyW');
  await sleep(ms);
  const s = await snap();
  await page.keyboard.up('KeyW');
  await sleep(150);
  return s;
}

await page.goto(url, { waitUntil: 'load' });
await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'title', null, { timeout: 20000 });
check('title loads with clean storage', (await readSave()) === null);

await clickAction('new');
await waitMode('playing');
await sleep(700);
let s = await snap();
check('new drive starts at full health', s.hp === 100 && s.maxHp === 100 && s.damage === 0 && s.vehicleId === 'gt', `${s.hp}/${s.maxHp}`);

/* ------------------------------------------------------------------ */
/* 1. Shared formula via side-effect-free probes                       */
/* ------------------------------------------------------------------ */

const frontAt = (speed, extra = {}) =>
  probe({ vx: 0, vz: speed, nx: 0, nz: -1, colliderVx: 0, colliderVz: 0, contactDz: 2.1, ...extra });

const slow = await frontAt(2.5);
check(
  'sub-threshold contact is cosmetic (no HP loss)',
  slow.hpLoss === 0 && slow.damage === 0 && slow.ignored !== true,
  `hpLoss=${round2(slow.hpLoss)} damage=${round2(slow.damage)}`,
);

const speeds = [4.17, 8, 14, 20, 27.78];
const speedLosses = [];
for (const v of speeds) {
  const r = await frontAt(v);
  speedLosses.push(r.hpLoss);
}
const speedMono = speedLosses.every((v, i) => i === 0 || v > speedLosses[i - 1]);
check(
  'damage rises monotonically with closing speed',
  speedMono,
  speedLosses.map((v) => round2(v)).join(' < '),
);

// Solo balance: probes run in solo (no server authority), so the shared
// formula is eased by car.ts SOLO_IMPACT_SCALE (0.55): 15 km/h ~1.36 HP,
// 50 km/h ~8.26 HP, 100 km/h ~23.36 HP.
const tap = await frontAt(15 / 3.6);
const mid = await frontAt(50 / 3.6);
const hard = await frontAt(100 / 3.6);
check(
  '15 km/h solo tap bracket (0.9–1.8 HP)',
  tap.hpLoss >= 0.9 && tap.hpLoss <= 1.8,
  `${round2(tap.hpLoss)} HP`,
);
check(
  '50 km/h solo barrier bracket (7–9.5 HP)',
  mid.hpLoss >= 7 && mid.hpLoss <= 9.5,
  `${round2(mid.hpLoss)} HP`,
);
check(
  '100 km/h solo barrier bracket (20–26 HP)',
  hard.hpLoss >= 20 && hard.hpLoss <= 26,
  `${round2(hard.hpLoss)} HP`,
);
check(
  'full-health GT survives four 100 km/h barrier hits and the fifth wrecks it',
  hard.hpLoss * 4 < 100 && hard.hpLoss * 5 >= 100,
  `4 hits = ${round2(hard.hpLoss * 4)} HP lost, 5 hits = ${round2(hard.hpLoss * 5)} HP lost`,
);

const kindSpecs = [
  ['building', 1.3],
  ['rock', 1.1],
  ['traffic', 1.0],
  ['tree', 0.9],
  ['pole', 0.7],
];
const kindLosses = {};
for (const [kind] of kindSpecs) {
  const r = await frontAt(20, { kind });
  kindLosses[kind] = r.hpLoss;
}
const kindMono = kindSpecs.every(([kind], i) => i === 0 || kindLosses[kind] < kindLosses[kindSpecs[i - 1][0]]);
const kindAccurate = kindSpecs.every(
  ([kind, factor]) => Math.abs(kindLosses[kind] / kindLosses.traffic - factor) < 0.03,
);
check(
  'collider kind scales damage (building > rock > traffic > tree > pole)',
  kindMono && kindAccurate,
  kindSpecs.map(([k]) => `${k}:${round2(kindLosses[k])}`).join(' '),
);

const dirSpecs = [
  ['side', 1.15, { vx: 20, vz: 0, nx: -1, nz: 0, contactDx: 1.0, contactDz: 0.4 }],
  ['front-corner', 1.1, { vx: 0, vz: 20, nx: 0, nz: -1, contactDx: 1.0, contactDz: 2.1 }],
  ['front', 1.0, { vx: 0, vz: 20, nx: 0, nz: -1, contactDx: 0, contactDz: 2.1 }],
  ['rear-corner', 0.95, { vx: 0, vz: -20, nx: 0, nz: 1, contactDx: -1.0, contactDz: -2.1 }],
  ['rear', 0.85, { vx: 0, vz: -20, nx: 0, nz: 1, contactDx: 0, contactDz: -2.1 }],
];
const dirLosses = {};
const dirSeen = {};
for (const [name, , spec] of dirSpecs) {
  const r = await probe(spec);
  dirSeen[name] = r.direction;
  dirLosses[name] = r.hpLoss;
}
const dirMono = dirSpecs.every(([name], i) => i === 0 || dirLosses[name] < dirLosses[dirSpecs[i - 1][0]]);
const dirAccurate = dirSpecs.every(
  ([name, factor]) =>
    dirSeen[name] === name && Math.abs(dirLosses[name] / dirLosses.front - factor) < 0.03,
);
check(
  'impact direction scales damage (side > front-corner > front > rear-corner > rear)',
  dirMono && dirAccurate,
  dirSpecs.map(([n]) => `${n}:${round2(dirLosses[n])}(${dirSeen[n]})`).join(' '),
);

// Roster mass ratio x durability (damageTaken): hatch 1050kg/1.15,
// gt 1280kg/1.0, muscle 1560kg/0.92, trail 1900kg/0.82.
const massOrder = [
  ['hatch', Math.pow(1280 / 1050, 0.6) * 1.15],
  ['gt', 1.0],
  ['muscle', Math.pow(1280 / 1560, 0.6) * 0.92],
  ['trail', Math.pow(1280 / 1900, 0.6) * 0.82],
];
const massLosses = {};
let massOk = true;
for (const [id] of massOrder) {
  const ok = await page.evaluate((v) => window.__HD__.garageSelect(v), id);
  if (!ok) massOk = false;
  const r = await frontAt(20);
  massLosses[id] = { loss: r.hpLoss, factor: r.hpLoss / dirLosses.front };
}
await page.evaluate(() => window.__HD__.garageSelect('gt'));
const massMono = massOrder.every(([id], i) => i === 0 || massLosses[id].loss < massLosses[massOrder[i - 1][0]].loss);
const massAccurate = massOrder.every(
  ([id, factor]) => Math.abs(massLosses[id].factor - factor) < 0.03,
);
check(
  'mass + roster durability scales damage (hatch hurt most, trail least)',
  massOk && massMono && massAccurate,
  massOrder.map(([id]) => `${id}:${round2(massLosses[id].factor)}x`).join(' '),
);

s = await snap();
check(
  'collision probes are side-effect free',
  s.hp === 100 && s.damage === 0 && !s.wrecked && s.mode === 'playing',
  `hp=${s.hp} damage=${s.damage} mode=${s.mode}`,
);

/* ------------------------------------------------------------------ */
/* 2. Stages, mechanical effects, HUD vitals                           */
/* ------------------------------------------------------------------ */

const boundaries = [
  [75, 'light'],
  [74, 'moderate'],
  [50, 'moderate'],
  [49, 'heavy'],
  [25, 'heavy'],
  [24, 'critical'],
];
let boundsOk = true;
for (const [hp, expected] of boundaries) {
  await setHp(hp);
  const cur = await snap();
  if (cur.damageStage !== expected) boundsOk = false;
}
check('HP band boundaries map to the right stage', boundsOk);

await setHp(15);
await sleep(480);
s = await snap();
let h = await hudState();
check(
  'critical stage caps speed and flags critical/vitals',
  s.damageStage === 'critical' &&
    Math.abs(s.speedCapKph - 175 * 0.75) < 0.6 &&
    s.leakRate === 0 &&
    h.healthVal === '15 / 100 HP' &&
    Math.abs(parseFloat(h.healthBar) - 15) < 0.11 &&
    h.lamps.engine === true &&
    h.lamps.temp === true &&
    h.lamps.oil === false &&
    h.dmgClasses.includes('hd-stage-critical') &&
    h.dmgClasses.includes('hd-hp-crit') &&
    h.rootClasses.includes('hd-state-critical') &&
    h.damageVisible &&
    h.hitdirReady,
  JSON.stringify({ cap: s.speedCapKph, leak: s.leakRate, hp: h.healthVal, bar: h.healthBar, lamps: h.lamps }),
);

await setHp(40);
await sleep(480);
s = await snap();
h = await hudState();
check(
  'heavy stage cuts top speed 12% and lights the engine warning',
  s.damageStage === 'heavy' &&
    Math.abs(s.speedCapKph - 175 * 0.88) < 0.6 &&
    h.lamps.engine === true &&
    h.lamps.temp === false &&
    h.lamps.oil === false &&
    h.healthVal === '40 / 100 HP',
  JSON.stringify({ cap: s.speedCapKph, lamps: h.lamps, hp: h.healthVal }),
);

await setHp(70);
await sleep(480);
s = await snap();
h = await hudState();
check(
  'moderate/light stages keep the top-speed cap and stay quiet on lamps',
  s.damageStage === 'moderate' &&
    Math.abs(s.speedCapKph - 175) < 0.6 &&
    Object.values(h.lamps).every((lit) => lit === false) &&
    h.healthVal === '70 / 100 HP',
  JSON.stringify({ cap: s.speedCapKph, lamps: h.lamps, hp: h.healthVal }),
);
await setHp(100);

/* ------------------------------------------------------------------ */
/* 3. Power by stage, healthy tarmac wear, damaged-only wear           */
/* ------------------------------------------------------------------ */

await page.evaluate(() => window.__HD__.setTrafficEnabled(false));
await page.evaluate(() => window.__HD__.endlessStart(0));
await sleep(700);
const healthyRun = await runStageAccel(100);
const heavyRun = await runStageAccel(40);
const criticalRun = await runStageAccel(15);
check(
  'stage power loss slows real acceleration (healthy > heavy > critical)',
  healthyRun.speedKph > heavyRun.speedKph + 2 &&
    heavyRun.speedKph > criticalRun.speedKph + 2 &&
    healthyRun.surface === 'asphalt' &&
    heavyRun.surface === 'asphalt' &&
    criticalRun.surface === 'asphalt',
  `healthy ${healthyRun.speedKph.toFixed(1)} > heavy ${heavyRun.speedKph.toFixed(1)} > critical ${criticalRun.speedKph.toFixed(1)} km/h`,
);

/* Zone damage refines the stage-wide effects by where impacts landed:
   engine bay -> less power + lower top speed; front bodywork ->
   less steering lock + pull; side panels -> pull toward the weaker flank +
   drag; rear -> looser rear axle. Deterministic fixed-step simulation. */
await page.evaluate(() => window.__HD__.simPause(true));
const zoneAccel = (zones) =>
  page.evaluate((z) => {
    const hd = window.__HD__;
    hd.endlessJump(0);
    hd.setHp(100);
    hd.setZoneDamage(z);
    for (let i = 0; i < 300; i++) hd.simStep(1 / 60, { throttle: 1 });
    const out = hd.snapshot();
    return { speedKph: out.speedKph, speedCapKph: out.speedCapKph, surface: out.surface };
  }, zones);
const cleanAccel = await zoneAccel({});
const engineAccel = await zoneAccel({ engine: 1 });
check(
  'engine zone damage cuts top speed (-14%) and real acceleration',
  Math.abs(engineAccel.speedCapKph - 175 * 0.86) < 0.6 &&
    engineAccel.speedKph < cleanAccel.speedKph - 6 &&
    engineAccel.surface === 'asphalt',
  JSON.stringify({ clean: round2(cleanAccel.speedKph), engine: round2(engineAccel.speedKph), cap: engineAccel.speedCapKph }),
);
const critEngineCap = await page.evaluate(() => {
  const hd = window.__HD__;
  hd.setHp(15);
  hd.setZoneDamage({ engine: 1 });
  return hd.snapshot().speedCapKph;
});
check(
  'stage and engine-zone speed caps compose (critical stage + engine zone)',
  Math.abs(critEngineCap - 175 * 0.75 * 0.86) < 0.6,
  `cap=${critEngineCap} (expected ${round2(175 * 0.75 * 0.86)})`,
);
const steerAfter = (zones, input) =>
  page.evaluate(([z, steer]) => {
    const hd = window.__HD__;
    hd.endlessJump(0);
    hd.setHp(100);
    hd.setZoneDamage(z);
    for (let i = 0; i < 45; i++) hd.simStep(1 / 60, { steer });
    return hd.snapshot().cockpit.steerAngle;
  }, [zones, input]);
const steerClean = await steerAfter({}, 0);
const steerFront = await steerAfter({ front: 1 }, 0);
const steerLeft = await steerAfter({ left: 1 }, 0);
const steerRight = await steerAfter({ right: 1 }, 0);
check(
  'front zone damage pulls the steering and side zones pull toward the damaged flank',
  Math.abs(steerClean) < 0.002 &&
    Math.abs(steerFront) > 0.006 &&
    steerRight > 0.004 &&
    steerLeft < -0.004 &&
    steerRight - steerLeft > 0.01,
  JSON.stringify({
    clean: +steerClean.toFixed(4),
    front: +steerFront.toFixed(4),
    left: +steerLeft.toFixed(4),
    right: +steerRight.toFixed(4),
  }),
);
const lockClean = await steerAfter({}, 1);
const lockFront = await steerAfter({ front: 1 }, 1);
check(
  'front zone damage reduces steering lock by ~22%',
  Math.abs(lockClean) > 0.05 && Math.abs(lockFront) < Math.abs(lockClean) * 0.85,
  `clean=${lockClean.toFixed(4)} front=${lockFront.toFixed(4)} ratio=${(Math.abs(lockFront / lockClean)).toFixed(3)}`,
);
const coastSpeed = (zones) =>
  page.evaluate((z) => {
    const hd = window.__HD__;
    hd.endlessJump(0);
    hd.setHp(100);
    hd.setZoneDamage(z);
    const s0 = hd.snapshot();
    hd.debugSetMotion(Math.sin(s0.heading) * 25, Math.cos(s0.heading) * 25);
    for (let i = 0; i < 90; i++) hd.simStep(1 / 60, {});
    return hd.snapshot().speedKph;
  }, zones);
const coastClean = await coastSpeed({});
const coastSide = await coastSpeed({ left: 1, right: 1 });
check(
  'side zone damage adds coasting drag',
  coastClean - coastSide > 0.3,
  `clean=${round2(coastClean)} km/h side=${round2(coastSide)} km/h over 1.5 s`,
);
await page.evaluate(() => {
  window.__HD__.setHp(100);
  window.__HD__.setZoneDamage({});
  window.__HD__.simPause(false);
});
await sleep(200);

// Healthy car on tarmac under boost: zero passive wear.
await page.evaluate(() => window.__HD__.endlessJump(0));
await sleep(250);
await setHp(100);
await page.keyboard.down('KeyW');
await page.keyboard.down('ShiftLeft');
await sleep(2300);
const cleanDrive = await snap();
await page.keyboard.up('ShiftLeft');
await page.keyboard.up('KeyW');
await sleep(180);
check(
  'no passive wear on a healthy car on tarmac (even boosting)',
  cleanDrive.surface === 'asphalt' &&
    cleanDrive.crashHold === 0 &&
    cleanDrive.hp === 100 &&
    cleanDrive.damage === 0 &&
    cleanDrive.leakRate === 0 &&
    cleanDrive.speedKph > 35,
  JSON.stringify({ speed: cleanDrive.speedKph, surface: cleanDrive.surface, hp: cleanDrive.hp, leak: cleanDrive.leakRate }),
);

// Heavy damage on tarmac under sustained boost: solo has no passive wear,
// HP stays put instead of bleeding out on its own.
await page.evaluate(() => window.__HD__.endlessJump(0));
await sleep(250);
await setHp(40);
await page.keyboard.down('KeyW');
await page.keyboard.down('ShiftLeft');
await sleep(1600);
const wearMid = await snap();
await sleep(800);
const wearEnd = await snap();
await page.keyboard.up('ShiftLeft');
await page.keyboard.up('KeyW');
await sleep(180);
check(
  'heavy damage under sustained boost has no passive HP drain',
  wearMid.leakRate === 0 &&
    wearEnd.leakRate === 0 &&
    wearMid.hp === 40 &&
    wearEnd.hp === 40 &&
    wearEnd.speedKph > 35 &&
    wearEnd.surface === 'asphalt' &&
    wearEnd.crashHold === 0 &&
    wearEnd.mode === 'playing',
  JSON.stringify({
    rate: wearEnd.leakRate,
    hp: `${round2(wearMid.hp)} → ${round2(wearEnd.hp)}`,
    speed: wearEnd.speedKph,
  }),
);

/* ------------------------------------------------------------------ */
/* 4. Baseline save, critical car stays drivable (no leak), fatal      */
/*    wreck -> GAME OVER cue -> Game Over overlay                      */
/* ------------------------------------------------------------------ */

await setHp(62);
const baselineOk = await saveNow();
await sleep(120);
const baselineSave = await readSave();
check(
  'solo run saves its current HP',
  baselineOk && baselineSave?.hp === 62 && baselineSave?.version === 2,
  `ok=${baselineOk} hp=${baselineSave?.hp}`,
);

// Critical car: holding full throttle must not leak HP away or wreck itself.
await page.evaluate(() => window.__HD__.endlessJump(0));
await sleep(250);
await setHp(4.5);
await sleep(120);
await page.keyboard.down('KeyW');
let maxLeak = 0;
let maxWreckSpeed = 0;
for (let i = 0; i < 22; i++) {
  await sleep(110);
  const cur = await snap();
  maxLeak = Math.max(maxLeak, cur.leakRate);
  maxWreckSpeed = Math.max(maxWreckSpeed, cur.speedKph);
}
await page.keyboard.up('KeyW');
await sleep(150);
const criticalEnd = await snap();
check(
  'critical car drives at speed with no passive leak or wear drain',
  maxLeak === 0 &&
    maxWreckSpeed > 15 &&
    criticalEnd.hp === 4.5 &&
    criticalEnd.wrecked === false &&
    criticalEnd.leakRate === 0 &&
    criticalEnd.damageStage === 'critical' &&
    criticalEnd.mode === 'playing',
  JSON.stringify({ maxLeak: round2(maxLeak), maxSpeed: round2(maxWreckSpeed), hp: criticalEnd.hp }),
);

// Fatal wreck for the Game Over flow: solo HP only reaches 0 through impacts
// (or the explicit QA hook), which reports CHASSIS FAILURE.
await setHp(0);
const wreckSnap = await snap();
check(
  'direct wreck zeroes HP, sets the wrecked state and clears leak telemetry',
  wreckSnap.hp === 0 &&
    wreckSnap.wrecked === true &&
    wreckSnap.damage === 1 &&
    wreckSnap.leakRate === 0,
  JSON.stringify({ hp: wreckSnap.hp, wrecked: wreckSnap.wrecked, leak: wreckSnap.leakRate }),
);

const wastedStart = wreckSnap;
const wastedUi = await wastedState();
check(
  'fatal wreck starts the slow-motion GAME OVER cue immediately with the run summary frozen',
  !!wastedStart &&
    wastedStart.mode === 'wasted' &&
    wastedStart.gameOver === false &&
    wastedStart.wasted?.active === true &&
    wastedStart.wasted?.overlayVisible === true &&
    wastedStart.wasted?.timeScale === 0.2 &&
    wastedStart.wasted?.duration === 4.2 &&
    wastedStart.wasted?.elapsed < 0.5 &&
    wastedStart.sessionFlags?.wasted === true &&
    wastedStart.sessionFlags?.gameOver === false &&
    wastedStart.controlsLocked === true &&
    wastedStart.gameOverSummary?.vehicleId === 'gt' &&
    wastedStart.gameOverSummary?.cause === 'damage' &&
    wastedStart.gameOverSummary?.distanceKm > 0.01 &&
    wastedStart.gameOverSummary?.topSpeedKph > 15 &&
    wastedStart.gameOverSummary?.playTime > 0.5 &&
    (wastedStart.gameOverSummary?.driftScore ?? -1) >= 0 &&
    wastedUi.active &&
    wastedUi.visible &&
    !wastedUi.leaving &&
    wastedUi.titleText === 'GAME OVER' &&
    wastedUi.cause === 'CHASSIS FAILURE' &&
    wastedUi.vehicle === 'HORIZON GT' &&
    wastedUi.buttons === 0 &&
    wastedUi.pointerEvents === 'none' &&
    wastedUi.bodyClass &&
    wastedUi.gameoverActive === false &&
    wastedUi.menuOpen === false &&
    wastedUi.hudVisible === false,
  JSON.stringify({ mode: wastedStart?.mode, wasted: wastedStart?.wasted, ui: wastedUi }),
);

// Mid-cue: the GAME OVER title slams in while the car is still in slow motion
// and Game Over stays hidden.
await page.waitForFunction(
  () => {
    const el = document.querySelector('[data-wasted="title"]');
    if (!el) return false;
    const cs = getComputedStyle(el);
    const elapsed = window.__HD__?.snapshot().wasted?.elapsed ?? 0;
    return elapsed > 0.85 && cs.visibility !== 'hidden' && parseFloat(cs.opacity) > 0.9;
  },
  null,
  { timeout: 6000 },
);
const wastedMid = await snap();
const wastedMidUi = await wastedState();
check(
  'GAME OVER title reveals mid-cue while Game Over and controls stay locked out',
  wastedMid.mode === 'wasted' &&
    wastedMid.gameOver === false &&
    wastedMid.wasted?.active === true &&
    wastedMid.wasted?.elapsed > 0.8 &&
    wastedMid.wasted?.elapsed < 3.8 &&
    wastedMid.controlsLocked === true &&
    Math.abs(wastedMid.sessionTime - wastedStart.sessionTime) < 0.05 &&
    wastedMid.distanceKm === wastedStart.distanceKm &&
    wastedMid.topSpeedKph === wastedStart.topSpeedKph &&
    wastedMidUi.titleVisible &&
    wastedMidUi.gameoverActive === false &&
    wastedMidUi.menuOpen === false &&
    wastedMidUi.hudVisible === false,
  JSON.stringify({ elapsed: wastedMid.wasted?.elapsed, session: wastedMid.sessionTime, ui: wastedMidUi }),
);

await waitGameOver();
s = await snap();
let menu = await menuState();
h = await hudState();
const wastedAfter = await wastedState();
check(
  'GAME OVER hands off to Game Over and clears the cinematic overlay',
  s.mode === 'gameover' &&
    s.gameOver === true &&
    s.wasted?.active === false &&
    s.wasted?.overlayVisible === false &&
    s.sessionFlags?.wasted === false &&
    s.sessionFlags?.gameOver === true &&
    wastedAfter.active === false &&
    wastedAfter.titleVisible === false &&
    !wastedAfter.bodyClass &&
    wastedAfter.gameoverActive === true &&
    wastedAfter.menuOpen === true &&
    wastedAfter.hudVisible === true,
  JSON.stringify({ mode: s.mode, wasted: s.wasted, after: wastedAfter }),
);
const summary = s.gameOverSummary;
const summaryOk =
  s.mode === 'gameover' &&
  s.gameOver === true &&
  s.controlsLocked === true &&
  s.sessionFlags?.gameOver === true &&
  summary?.vehicleId === 'gt' &&
  summary?.cause === 'damage' &&
  summary.distanceKm > 0.01 &&
  summary.topSpeedKph > 15 &&
  summary.playTime > 0.5 &&
  (summary.driftScore ?? -1) >= 0;
check(
  'wreck enters Game Over with a populated run summary',
  summaryOk,
  JSON.stringify({ mode: s.mode, cause: summary?.cause, dist: round2(summary?.distanceKm ?? 0), top: round2(summary?.topSpeedKph ?? 0), time: round2(summary?.playTime ?? 0) }),
);

check(
  'Game Over overlay shows cause, vehicle, stats and both actions',
  menu.open &&
    menu.view === 'gameover' &&
    menu.gameoverVisible &&
    menu.cause === 'CHASSIS FAILURE' &&
    menu.vehicle === 'HORIZON GT' &&
    /^\d+\.\d{2} KM$/.test(menu.distance) &&
    /^\d+ KM\/H$/.test(menu.topSpeed) &&
    /^\d{2}:\d{2}$/.test(menu.time) &&
    /^\d{1,3}(,\d{3})*$/.test(menu.drift) &&
    menu.restartBtn === 1 &&
    menu.titleBtn === 1,
  JSON.stringify(menu),
);
check(
  'wrecked HUD shows 0 HP, all warning lamps and the wrecked state',
  h.rootVisible &&
    h.healthVal === '0 / 100 HP' &&
    h.healthBar !== '' && Math.abs(parseFloat(h.healthBar)) < 0.11 &&
    h.lamps.engine === true &&
    h.lamps.temp === true &&
    h.lamps.oil === true &&
    h.dmgClasses.includes('hd-wrecked') &&
    h.rootClasses.includes('hd-state-wrecked'),
  JSON.stringify({ hp: h.healthVal, bar: h.healthBar, lamps: h.lamps }),
);

// Wreck effects: fire + smoke + blinking hazards keep running during Game Over.
let sawFire = 0;
let sawSmoke = 0;
let sawHazard = false;
for (let i = 0; i < 12; i++) {
  await sleep(110);
  const fx = (await snap()).effects;
  sawFire = Math.max(sawFire, fx.fire);
  sawSmoke = Math.max(sawSmoke, fx.smoke);
  if (fx.hazards) sawHazard = true;
}
check(
  'wreck burns with fire, smoke and blinking hazards',
  sawFire >= 2 && sawSmoke >= 2 && sawHazard,
  JSON.stringify({ fire: sawFire, smoke: sawSmoke, hazards: sawHazard }),
);

// Wrecked lockout: throttle/steer ignored, session clock frozen.
const frozenA = await snap();
await page.keyboard.down('KeyW');
await page.keyboard.down('KeyA');
await sleep(800);
const frozenB = await snap();
await page.keyboard.up('KeyW');
await page.keyboard.up('KeyA');
const posDelta = Math.hypot(
  frozenB.pos[0] - frozenA.pos[0],
  frozenB.pos[2] - frozenA.pos[2],
);
check(
  'wrecked car locks controls and freezes run stats',
  frozenB.mode === 'gameover' &&
    frozenB.controlsLocked === true &&
    frozenB.speedKph < 0.5 &&
    posDelta < 0.4 &&
    Math.abs(frozenB.sessionTime - frozenA.sessionTime) < 0.05,
  JSON.stringify({ speed: frozenB.speedKph, posDelta: round2(posDelta), dt: frozenB.sessionTime - frozenA.sessionTime }),
);

// R never repairs or escapes a wreck; Escape does not dismiss Game Over.
await page.keyboard.press('KeyR');
await sleep(350);
await page.keyboard.press('Escape');
await sleep(350);
s = await snap();
menu = await menuState();
check(
  'R and Escape cannot repair or escape Game Over',
  s.mode === 'gameover' && s.wrecked === true && s.hp === 0 && menu.view === 'gameover',
  `mode=${s.mode} hp=${s.hp} view=${menu.view}`,
);

// Autosave may persist a still-alive damaged car, but a wrecked car is never
// persisted: HP stays > 0 and saveNow() cannot overwrite the stored run.
const savedDuringRun = await readSave();
const wreckedSave = await saveNow();
await sleep(120);
const afterWreckSave = await readSave();
check(
  'wrecked car is never saved and cannot overwrite the stored run',
  wreckedSave === false &&
    savedDuringRun?.version === 2 &&
    savedDuringRun.hp > 0 &&
    savedDuringRun.hp <= 62 &&
    afterWreckSave?.savedAt === savedDuringRun?.savedAt &&
    afterWreckSave?.hp === savedDuringRun?.hp,
  `saveNow=${wreckedSave} hp=${round2(savedDuringRun?.hp ?? 0)} savedAtStable=${afterWreckSave?.savedAt === savedDuringRun?.savedAt}`,
);

// Game Over -> Title: fresh orbit car, save preserved, HUD hidden.
await clickAction('gameover-title');
await waitMode('title');
await sleep(600);
s = await snap();
menu = await menuState();
h = await hudState();
const afterTitleSave = await readSave();
check(
  'Game Over TITLE returns to menu with a fresh car and intact save',
  s.mode === 'title' &&
    !s.wrecked &&
    s.hp === s.maxHp &&
    s.gameOverSummary === null &&
    menu.open &&
    menu.view === 'title' &&
    !h.rootVisible &&
    afterTitleSave?.savedAt === savedDuringRun?.savedAt &&
    afterTitleSave?.hp === savedDuringRun?.hp &&
    afterTitleSave?.hp > 0,
  JSON.stringify({ mode: s.mode, hp: s.hp, view: menu.view, saveHp: round2(afterTitleSave?.hp ?? 0) }),
);

// Continue restores the saved run (low HP is clamped up to 25% on load).
const expectedContinueHp = Math.max(25, Math.min(100, Math.ceil(savedDuringRun?.hp ?? 100)));
const expectedContinueStage =
  expectedContinueHp >= 50 ? 'moderate' : expectedContinueHp >= 25 ? 'heavy' : 'critical';
await clickAction('continue');
await waitMode('playing');
await sleep(700);
s = await snap();
check(
  'Continue restores saved HP (clamped to >=25%) and damage stage',
  s.mode === 'playing' &&
    s.hp === expectedContinueHp &&
    s.damageStage === expectedContinueStage &&
    !s.wrecked &&
    s.gameOverSummary === null,
  `hp=${s.hp} (saved ${round2(savedDuringRun?.hp ?? 0)}, expected ${expectedContinueHp}) stage=${s.damageStage}`,
);

/* ------------------------------------------------------------------ */
/* 5. R repositions but never repairs                                 */
/* ------------------------------------------------------------------ */

const beforeReset = await snap();
await page.keyboard.press('KeyR');
await sleep(650);
s = await snap();
check(
  'R repositions a damaged car without repairing HP',
  s.mode === 'playing' &&
    s.hp === beforeReset.hp &&
    s.crashHold === 0 &&
    s.damageStage === beforeReset.damageStage,
  `hp ${beforeReset.hp} → ${s.hp} (${s.damageStage})`,
);

/* ------------------------------------------------------------------ */
/* 6. Save/continue low-HP clamp to 25%                                */
/* ------------------------------------------------------------------ */

await setHp(10);
await sleep(200);
await page.keyboard.press('Escape');
await waitMode('paused');
await sleep(350);
const lowSave = await readSave();
check(
  'pausing a live critical car persists its HP (> 0)',
  lowSave && lowSave.hp > 0 && lowSave.hp < 12,
  `hp=${lowSave?.hp}`,
);

await page.reload({ waitUntil: 'load' });
await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'title', null, { timeout: 20000 });
const beforeContinue = await snap();
check('reload keeps the run available (hasSave)', beforeContinue.hasSave === true);
await clickAction('continue');
await waitMode('playing');
await sleep(650);
s = await snap();
h = await hudState();
check(
  'Continue clamps low saved HP to 25% and survives wreck rejection',
  s.hp === 25 && s.maxHp === 100 && s.damageStage === 'heavy' && !s.wrecked && !s.gameOver && s.mode === 'playing',
  `hp=${s.hp} stage=${s.damageStage}`,
);
check(
  'HUD reflects the restored 25% integrity after Continue',
  h.healthVal === '25 / 100 HP' && h.damageVisible && h.rootVisible,
  JSON.stringify({ hp: h.healthVal, visible: h.damageVisible }),
);

/* ------------------------------------------------------------------ */
/* 7. Game Over RESTART starts a fresh run with reset stats            */
/* ------------------------------------------------------------------ */

// Pause -> Restart gives a clean run; drive a little to build stats.
await page.keyboard.press('Escape');
await waitMode('paused');
await sleep(350);
await clickAction('restart');
await waitMode('playing');
await sleep(600);
await page.evaluate(() => window.__HD__.setTrafficEnabled(false));
await page.keyboard.down('KeyW');
await sleep(1200);
await page.keyboard.up('KeyW');
await sleep(120);
const preWreck = await snap();
await setHp(0);
const wastedBeforeGameOver = await snap();
const wastedBeforeUi = await wastedState();
await waitGameOver();
s = await snap();
menu = await menuState();
check(
  'direct wreck shows GAME OVER first and holds Game Over back until the cue ends',
  wastedBeforeGameOver.mode === 'wasted' &&
    wastedBeforeGameOver.gameOver === false &&
    wastedBeforeGameOver.wasted?.active === true &&
    wastedBeforeGameOver.wasted?.overlayVisible === true &&
    wastedBeforeGameOver.gameOverSummary?.cause === 'damage' &&
    wastedBeforeGameOver.controlsLocked === true &&
    wastedBeforeUi.active &&
    wastedBeforeUi.visible &&
    wastedBeforeUi.gameoverActive === false &&
    wastedBeforeUi.menuOpen === false &&
    wastedBeforeUi.cause === 'CHASSIS FAILURE' &&
    wastedBeforeUi.buttons === 0,
  JSON.stringify({ mode: wastedBeforeGameOver.mode, ui: wastedBeforeUi }),
);
check(
  'direct wreck in the resumed run opens Game Over with distance/top-speed/time, cause CHASSIS FAILURE',
  s.mode === 'gameover' &&
    s.wrecked === true &&
    s.gameOverSummary?.cause === 'damage' &&
    s.gameOverSummary?.runMode === 'endless' &&
    menu.runMode === 'ENDLESS HIGHWAY' &&
    s.gameOverSummary?.distanceKm > 0.001 &&
    s.gameOverSummary?.topSpeedKph > 5 &&
    (s.gameOverSummary?.playTime ?? 0) > 0.5 &&
    menu.cause === 'CHASSIS FAILURE' &&
    /^\d+\.\d{2} KM$/.test(menu.distance) &&
    /^\d+ KM\/H$/.test(menu.topSpeed) &&
    /^\d{2}:\d{2}$/.test(menu.time),
  JSON.stringify({ mode: s.mode, cause: menu.cause, dist: menu.distance, top: menu.topSpeed, time: menu.time, preDist: preWreck.distanceKm }),
);

const saveBeforeRestart = await readSave();
await clickAction('gameover-restart');
await waitMode('playing');
await sleep(700);
s = await snap();
menu = await menuState();
h = await hudState();
const saveAfterRestart = await readSave();
check(
  'Game Over RESTART starts fresh in the same mode: full HP, zeroed stats, HUD live, no wreck FX',
  s.mode === 'playing' &&
    s.world === 'endless' &&
    s.endless.active === true &&
    s.endless.s < 2 &&
    s.hp === 100 &&
    s.maxHp === 100 &&
    s.wrecked === false &&
    s.gameOver === false &&
    s.gameOverSummary === null &&
    s.distanceKm < 0.02 &&
    s.driftScore === 0 &&
    s.sessionTime < 1.5 &&
    s.controlsLocked === false &&
    s.effects.smoke === 0 &&
    s.effects.fire === 0 &&
    s.effects.sparks === 0 &&
    !menu.open &&
    h.rootVisible &&
    h.healthVal === '100 / 100 HP' &&
    saveAfterRestart?.hp === saveBeforeRestart?.hp &&
    (saveAfterRestart?.hp ?? 0) > 0,
  JSON.stringify({
    hp: s.hp,
    dist: s.distanceKm,
    session: s.sessionTime,
    fx: s.effects,
    menuOpen: menu.open,
    health: h.healthVal,
    saveHp: saveAfterRestart?.hp,
  }),
);
void saveBeforeRestart;

/* ------------------------------------------------------------------ */
/* 8. Game Over Restart resumes the active mode (Endless / Sprint)     */
/* ------------------------------------------------------------------ */

// Free-roam context: quit to title, start a fresh drive, wreck and restart.
await page.keyboard.press('Escape');
await waitMode('paused');
await sleep(350);
await clickAction('quit');
await waitMode('title');
await sleep(450);
await clickAction('new');
await waitMode('playing');
await sleep(600);
await page.keyboard.down('KeyW');
await sleep(900);
await page.keyboard.up('KeyW');
await sleep(120);
await setHp(0);
await waitGameOver();
s = await snap();
menu = await menuState();
check(
  'Game Over during Free Roam records the mode and offers a Free Roam Restart',
  s.mode === 'gameover' &&
    s.playMode === 'free' &&
    s.world === 'static' &&
    s.gameOverSummary?.runMode === 'free' &&
    menu.view === 'gameover' &&
    menu.runMode === 'FREE ROAM' &&
    menu.restartSub.includes('FRESH CAR'),
  JSON.stringify({ runMode: s.gameOverSummary?.runMode, label: menu.runMode, sub: menu.restartSub }),
);
await clickAction('gameover-restart');
await waitMode('playing');
await sleep(550);
s = await snap();
check(
  'Game Over Restart resumes Free Roam on the static coast road with a full car',
  s.mode === 'playing' &&
    s.playMode === 'free' &&
    s.world === 'static' &&
    s.endless.active === false &&
    s.sprint.status === 'idle' &&
    s.hp === s.maxHp &&
    !s.wrecked &&
    s.distanceKm < 0.02 &&
    s.gameOverSummary === null,
  JSON.stringify({ playMode: s.playMode, world: s.world, hp: s.hp, sprint: s.sprint.status }),
);

// Endless context.
await page.evaluate(() => window.__HD__.endlessStart(0));
await waitMode('playing');
await sleep(650);
await setHp(0);
await waitGameOver();
s = await snap();
menu = await menuState();
check(
  'Game Over during Endless records the mode and offers a mode-aware Restart',
  s.mode === 'gameover' &&
    s.playMode === 'endless' &&
    s.gameOverSummary?.runMode === 'endless' &&
    menu.view === 'gameover' &&
    menu.runMode === 'ENDLESS HIGHWAY' &&
    menu.restartSub.includes('ENDLESS HIGHWAY'),
  JSON.stringify({ runMode: s.gameOverSummary?.runMode, label: menu.runMode, sub: menu.restartSub }),
);
await clickAction('gameover-restart');
await waitMode('playing');
await sleep(700);
s = await snap();
check(
  'Game Over Restart resumes Endless Highway from s=0 with full health',
  s.mode === 'playing' &&
    s.playMode === 'endless' &&
    s.world === 'endless' &&
    s.endless.active === true &&
    s.endless.s < 2 &&
    s.surface === 'asphalt' &&
    s.hp === s.maxHp &&
    !s.wrecked &&
    s.gameOverSummary === null &&
    s.distanceKm < 0.02 &&
    s.sessionTime < 1.5,
  JSON.stringify({ playMode: s.playMode, s: s.endless.s, hp: s.hp, dist: s.distanceKm, session: s.sessionTime }),
);

// Enter Sprint from the in-run pause menu, then wreck it.
await page.keyboard.press('Escape');
await waitMode('paused');
await sleep(350);
await clickAction('sprint');
await waitMode('playing');
await sleep(650);
s = await snap();
check(
  'Sprint can be entered from the Endless pause menu and runs on the highway',
  s.playMode === 'sprint' &&
    s.mode === 'playing' &&
    s.endless.active === false &&
    s.sprint.status === 'running' &&
    s.sprint.gateIndex === 0 &&
    s.hp === s.maxHp,
  JSON.stringify({ playMode: s.playMode, sprint: s.sprint.status, gate: s.sprint.gateIndex }),
);
await setHp(0);
await waitGameOver();
s = await snap();
menu = await menuState();
check(
  'Game Over during Sprint records the mode and offers a Sprint Restart',
  s.mode === 'gameover' &&
    s.playMode === 'sprint' &&
    s.gameOverSummary?.runMode === 'sprint' &&
    menu.view === 'gameover' &&
    menu.runMode === 'HORIZON SPRINT' &&
    menu.restartSub.includes('SPRINT'),
  JSON.stringify({ runMode: s.gameOverSummary?.runMode, label: menu.runMode, sub: menu.restartSub }),
);
await clickAction('gameover-restart');
await waitMode('playing');
await sleep(700);
s = await snap();
check(
  'Game Over Restart resumes Horizon Sprint from gate 1 with a fresh car',
  s.mode === 'playing' &&
    s.playMode === 'sprint' &&
    s.world === 'static' &&
    s.endless.active === false &&
    s.sprint.status === 'running' &&
    s.sprint.gateIndex === 0 &&
    s.hp === s.maxHp &&
    !s.wrecked &&
    s.gameOverSummary === null &&
    s.sessionTime < 1.5,
  JSON.stringify({ playMode: s.playMode, sprint: s.sprint.status, gate: s.sprint.gateIndex, hp: s.hp, session: s.sessionTime }),
);

await browser.close();

const failed = checks.filter((c) => !c.ok);
if (issues.length) {
  console.log(`--- ${issues.length} console issue(s) ---`);
  for (const issue of issues.slice(0, 30)) console.log(issue);
}
if (failed.length || issues.length) {
  console.log(`DAMAGE QA FAIL — ${failed.length} check(s), ${issues.length} console issue(s)`);
  process.exitCode = 1;
} else {
  console.log(`DAMAGE QA PASS — ${checks.length} checks, 0 console issues`);
}
