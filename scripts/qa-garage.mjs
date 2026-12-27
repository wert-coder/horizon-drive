// Garage acceptance: the four-vehicle roster, paint swatches, save/reload
// persistence, GLB footprint vs spec, fallback model and phone fit.
//
//   npm run preview
//   node scripts/qa-garage.mjs [url]
//
// Fails (exit 1) on: any console error, roster/spec mismatch, model bounds
// outside the spec footprint, a garage choice that does not persist, a
// broken fallback when GLBs fail to load, or a phone layout that overflows.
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

// Mirrors src/shared/vehicle-specs.ts (roster contract for this probe).
const ROSTER = {
  hatch: {
    file: 'models/hatch.glb', cap: 145, boost: 160, mass: 1050, hp: 90, paint: 0xd9dde2,
    wheelbase: 2.5, track: 1.56, wheelRadius: 0.31, length: 3.8,
  },
  gt: {
    file: 'models/car.glb', cap: 175, boost: 195, mass: 1280, hp: 100, paint: 0xc4121f,
    wheelbase: 2.7, track: 1.71, wheelRadius: 0.36, length: 4.3,
  },
  muscle: {
    file: 'models/muscle.glb', cap: 205, boost: 225, mass: 1560, hp: 120, paint: 0xd8a018,
    wheelbase: 2.85, track: 1.66, wheelRadius: 0.36, length: 4.75,
  },
  trail: {
    file: 'models/trail.glb', cap: 125, boost: 140, mass: 1900, hp: 150, paint: 0x14493c,
    wheelbase: 3.0, track: 1.72, wheelRadius: 0.4, length: 4.9,
  },
};
const IDS = ['hatch', 'gt', 'muscle', 'trail'];

const browser = await chromium.launch({
  executablePath: findChromium(),
  headless: true,
  args: ['--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist', '--mute-audio'],
});

const issues = [];
async function openPage(context) {
  const page = await context.newPage();
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') issues.push(`[${m.type()}] ${m.text()}`);
  });
  page.on('pageerror', (e) => issues.push(`[pageerror] ${e.message}`));
  return page;
}

const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await openPage(context);
const sleep = (ms) => page.waitForTimeout(ms);
const snap = () => page.evaluate(() => window.__HD__?.snapshot() ?? null);

await page.goto(url, { waitUntil: 'load' });
await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'title', null, { timeout: 20000 });
await page.waitForFunction(() => window.__HD__.snapshot().carModel === true, null, { timeout: 10000 });

// GLB assets: all four served, each within the ~1.5 MB budget.
const assets = await page.evaluate(async (files) => {
  const out = {};
  for (const file of files) {
    const res = await fetch(file);
    out[file] = { status: res.status, bytes: (await res.arrayBuffer()).byteLength };
  }
  return out;
}, [...new Set(IDS.map((id) => ROSTER[id].file))]);
const sizes = Object.entries(assets).map(([f, a]) => `${f.replace('models/', '')}:${Math.round(a.bytes / 1024)}KB`);
check(
  'all four GLBs served within 1.5 MB each',
  Object.values(assets).every((a) => a.status === 200 && a.bytes > 500_000 && a.bytes <= 1_500_000),
  sizes.join(' '),
);

// Open the garage from the title.
await page.locator('.hd-title button[data-action="garage"]').click();
await page.waitForSelector('.hd-garage.hd-active', { timeout: 5000 });
check(
  'garage view: 4 vehicle cards + 8 swatches + 4 stats',
  (await page.locator('.hd-car-card').count()) === 4 &&
    (await page.locator('.hd-garage.hd-active .hd-paint-swatch').count()) === 8 &&
    (await page.locator('.hd-garage-stat').count()) === 4,
);

// W19b: dedicated live 3D showroom stage, beside the card (never covered),
// with the no-blur scrim so the rendered vehicle stays visible.
await page.waitForFunction(
  () => {
    const p = window.__HD__?.garagePreviewState();
    return p && p.models === 4 && p.pending === 0;
  },
  null,
  { timeout: 12000 },
);
const stage = await page.evaluate(() => {
  const active = document.querySelector('.hd-garage.hd-active');
  const sr = active.querySelector('.hd-garage-stage').getBoundingClientRect();
  const cr = active.querySelector('.hd-garage-card').getBoundingClientRect();
  const scrim = getComputedStyle(active.querySelector('.hd-garage-scrim'));
  const ix = Math.max(0, Math.min(sr.right, cr.right) - Math.max(sr.left, cr.left));
  const iy = Math.max(0, Math.min(sr.bottom, cr.bottom) - Math.max(sr.top, cr.top));
  return {
    preview: window.__HD__.garagePreviewState(),
    stageArea: sr.width * sr.height,
    viewportArea: innerWidth * innerHeight,
    overlap: ix * iy,
    inView: sr.left >= -0.5 && sr.top >= -0.5 && sr.right <= innerWidth + 0.5 && sr.bottom <= innerHeight + 0.5,
    backdrop: scrim.backdropFilter || scrim.webkitBackdropFilter || 'none',
  };
});
check(
  'title garage shows the live 3D showroom car beside the card',
  stage.preview.activeScene === 'showroom' &&
    stage.preview.enabled === true &&
    stage.preview.visible === true &&
    stage.preview.modelLoaded === true &&
    stage.preview.vehicleId === await page.evaluate(() => window.__HD__.snapshot().vehicleId) &&
    stage.preview.stageRect !== null &&
    stage.preview.models === 4 &&
    stage.preview.pending === 0 &&
    stage.inView &&
    stage.overlap < 1 &&
    stage.stageArea > stage.viewportArea * 0.16 &&
    stage.backdrop === 'none',
  JSON.stringify({
    scene: stage.preview.activeScene,
    visible: stage.preview.visible,
    stage: stage.preview.stageRect && [
      Math.round(stage.preview.stageRect.width),
      Math.round(stage.preview.stageRect.height),
    ],
    overlap: Math.round(stage.overlap),
  }),
);

// Frame-time budget in the showroom scene + renderer.info audit bounds.
const showPerf = await page.evaluate(
  () =>
    new Promise((resolve) => {
      const deltas = [];
      let last = performance.now();
      const start = last;
      const tick = (now) => {
        deltas.push(now - last);
        last = now;
        if (now - start < 1400) {
          requestAnimationFrame(tick);
          return;
        }
        const sorted = deltas.slice(1).sort((a, b) => a - b);
        const sum = sorted.reduce((a, b) => a + b, 0);
        const avg = sum / Math.max(1, sorted.length);
        resolve({
          frames: sorted.length,
          avgMs: +avg.toFixed(2),
          p95Ms: +sorted[Math.floor(sorted.length * 0.95)].toFixed(2),
          fps: +(1000 / avg).toFixed(1),
          info: window.__HD__.garagePreviewState(),
        });
      };
      requestAnimationFrame(tick);
    }),
);
check(
  'showroom holds frame budget and renderer.info bounds',
  showPerf.fps >= 45 &&
    showPerf.p95Ms <= 40 &&
    showPerf.info.calls > 0 &&
    showPerf.info.calls <= 120 &&
    showPerf.info.triangles <= 160000 &&
    showPerf.info.programs <= 48 &&
    showPerf.info.textures <= 48 &&
    showPerf.info.geometries <= 260,
  JSON.stringify({
    fps: showPerf.fps,
    p95Ms: showPerf.p95Ms,
    calls: showPerf.info.calls,
    triangles: showPerf.info.triangles,
    programs: showPerf.info.programs,
    textures: showPerf.info.textures,
    geometries: showPerf.info.geometries,
  }),
);

// Open/close cycles must not leak GPU resources or leave the showroom scene
// active behind a closed garage.
let cyclesOk = true;
let cycleBase = null;
let lastOpen = null;
for (let i = 0; i < 4; i++) {
  await page.locator('.hd-garage.hd-active [data-action="garage-back"]').first().click();
  await page.waitForSelector('.hd-title.hd-active', { timeout: 5000 });
  await sleep(140);
  const closed = await page.evaluate(() => window.__HD__.garagePreviewState());
  await page.locator('.hd-title.hd-active button[data-action="garage"]').click();
  await page.waitForSelector('.hd-garage.hd-active', { timeout: 5000 });
  await page.waitForFunction(() => window.__HD__.garagePreviewState().visible === true, null, {
    timeout: 5000,
  });
  await sleep(180);
  const open = await page.evaluate(() => window.__HD__.garagePreviewState());
  if (i === 0) cycleBase = open;
  lastOpen = open;
  if (
    closed.activeScene !== 'game' ||
    closed.visible !== false ||
    open.activeScene !== 'showroom' ||
    open.visible !== true ||
    open.models !== 4 ||
    open.geometries > cycleBase.geometries + 1 ||
    open.textures > cycleBase.textures + 1 ||
    open.programs > cycleBase.programs + 1
  ) {
    cyclesOk = false;
  }
}
check(
  'garage open/close cycles restore the game view and leak no GPU resources',
  cyclesOk,
  JSON.stringify({
    models: lastOpen?.models,
    geometries: `${cycleBase?.geometries}->${lastOpen?.geometries}`,
    textures: `${cycleBase?.textures}->${lastOpen?.textures}`,
    programs: `${cycleBase?.programs}->${lastOpen?.programs}`,
  }),
);

// Remember the card DOM node: live swaps must never remount the garage UI.
await page.evaluate(() => {
  window.__garageCardRef = document.querySelector('.hd-garage-card');
});
const previewPrograms = new Set();
let previewSwapsOk = true;
let lastPreview = null;

const seen = { caps: new Set(), hp: new Set(), mass: new Set(), paint: new Set() };
const rows = [];
let allOk = true;
for (const id of IDS) {
  const spec = ROSTER[id];
  await page.locator(`.hd-car-card[data-vehicle="${id}"]`).click();
  const loaded = await page
    .waitForFunction(
      (v) => {
        const s = window.__HD__?.snapshot();
        return s && s.vehicleId === v && s.carModel === true;
      },
      id,
      { timeout: 10000 },
    )
    .then(() => true)
    .catch(() => false);
  await sleep(350);
  const s = await snap();
  const pv = await page.evaluate(() => window.__HD__.garagePreviewState());
  const sameCard = await page.evaluate(
    () => window.__garageCardRef === document.querySelector('.hd-garage-card'),
  );
  previewPrograms.add(pv.programs);
  lastPreview = pv;
  if (
    pv.activeScene !== 'showroom' ||
    pv.enabled !== true ||
    pv.visible !== true ||
    pv.modelLoaded !== true ||
    pv.vehicleId !== id ||
    pv.models !== 4 ||
    !sameCard ||
    pv.calls <= 0 ||
    pv.calls > 120 ||
    pv.triangles > 160000
  ) {
    previewSwapsOk = false;
  }
  const mi = s.modelInfo;
  const cardSel = await page.locator(`.hd-car-card[data-vehicle="${id}"]`).getAttribute('aria-selected');
  const stats = await page.evaluate(() =>
    Object.fromEntries(
      Array.from(document.querySelectorAll('.hd-garage-stat')).map((el) => [
        el.dataset.stat,
        el.querySelector('.hd-garage-stat-value')?.textContent?.trim() ?? '',
      ]),
    ),
  );
  const footprintOk =
    !!mi &&
    Math.abs(mi.wheelbase - spec.wheelbase) <= 0.06 &&
    Math.abs(mi.track - spec.track) <= 0.06 &&
    Math.abs(mi.wheelRadius - spec.wheelRadius) <= 0.03 &&
    mi.dims[2] >= spec.length - 0.1 &&
    mi.dims[2] <= spec.length + 0.75 &&
    mi.dims[0] >= 1.6 &&
    mi.dims[0] <= 2.45;
  const cockpitOk =
    s.hasInterior === true && mi?.hasInterior === true && mi?.hasSteerWheel === true && mi?.hasDriverEye === true;
  const statsOk =
    stats.topSpeed === `${spec.cap} KM/H` &&
    stats.boost === `${spec.boost} KM/H` &&
    stats.mass === `${spec.mass} KG` &&
    stats.hp === `${spec.hp} HP`;
  const stateOk =
    s.vehicleId === id &&
    s.speedCapKph === spec.cap &&
    s.maxHp === spec.hp &&
    s.hp === spec.hp &&
    s.paint === spec.paint &&
    cardSel === 'true';
  const rowOk = loaded && stateOk && statsOk && footprintOk && cockpitOk;
  if (!rowOk) allOk = false;
  seen.caps.add(s.speedCapKph);
  seen.hp.add(s.maxHp);
  seen.mass.add(spec.mass);
  seen.paint.add(s.paint);
  rows.push(
    `${id}:${s.speedCapKph}kph/${spec.mass}kg/${s.maxHp}hp paint=${s.paint.toString(16)} ` +
      `wb=${mi?.wheelbase.toFixed(2)} trk=${mi?.track.toFixed(2)} r=${mi?.wheelRadius.toFixed(2)} L=${mi?.dims[2].toFixed(2)}`,
  );
}
check('all 4 vehicles select, load GLB and match roster', allOk, rows.join(' | '));
check(
  'roster has distinct caps, HP, mass and default paint',
  seen.caps.size === 4 && seen.hp.size === 4 && seen.mass.size === 4 && seen.paint.size === 4,
  `caps=${[...seen.caps].join('/')} hp=${[...seen.hp].join('/')} mass=${[...seen.mass].join('/')}`,
);
check(
  'vehicle swaps update the live preview without remounting UI or recompiling shaders',
  previewSwapsOk && previewPrograms.size === 1,
  JSON.stringify({
    last: lastPreview && {
      id: lastPreview.vehicleId,
      visible: lastPreview.visible,
      calls: lastPreview.calls,
      triangles: lastPreview.triangles,
    },
    programSets: [...previewPrograms].join('/'),
  }),
);

// Paint: choose the third swatch on the muscle car.
await page.locator('.hd-car-card[data-vehicle="muscle"]').click();
await sleep(300);
const swatches = page.locator('.hd-paint-swatch');
const swatchAttr = await swatches.nth(2).getAttribute('data-paint');
const swatchVal = Number(swatchAttr);
await swatches.nth(2).click();
await sleep(350);
let s = await snap();
const pvPaint = await page.evaluate(() => window.__HD__.garagePreviewState());
const sameCardPaint = await page.evaluate(
  () => window.__garageCardRef === document.querySelector('.hd-garage-card'),
);
check(
  'paint swatch applies live and updates the garage selection',
  s.paint === swatchVal &&
    s.vehicleId === 'muscle' &&
    pvPaint.vehicleId === 'muscle' &&
    pvPaint.paint === swatchVal &&
    pvPaint.visible === true &&
    pvPaint.modelLoaded === true &&
    pvPaint.activeScene === 'showroom' &&
    sameCardPaint &&
    (await swatches.nth(2).getAttribute('aria-checked')) === 'true' &&
    (await page.locator('.hd-car-card[data-vehicle="muscle"] .hd-car-card-swatch').evaluate((el) => el.style.getPropertyValue('--swatch'))).toLowerCase() ===
      `#${swatchVal.toString(16).padStart(6, '0')}`,
  `paint ${s.paint.toString(16)} preview=${pvPaint.paint.toString(16)}`,
);
// __HD__.garageSelect hook drives the showroom too (trail -> back to muscle).
const hookPreview = await page.evaluate((paint) => {
  window.__HD__.garageSelect('trail', 0x14493c);
  const trail = window.__HD__.garagePreviewState();
  const trailSnap = window.__HD__.snapshot();
  window.__HD__.garageSelect('muscle', paint);
  const back = window.__HD__.garagePreviewState();
  return { trail, trailVeh: trailSnap.vehicleId, back };
}, swatchVal);
check(
  '__HD__.garageSelect updates the live preview and parked car together',
  hookPreview.trail.vehicleId === 'trail' &&
    hookPreview.trail.paint === 0x14493c &&
    hookPreview.trail.visible === true &&
    hookPreview.trailVeh === 'trail' &&
    hookPreview.back.vehicleId === 'muscle' &&
    hookPreview.back.paint === swatchVal,
  JSON.stringify({
    trail: hookPreview.trail.vehicleId,
    trailPaint: hookPreview.trail.paint.toString(16),
    back: hookPreview.back.vehicleId,
  }),
);

// Leave the garage, start a drive and save+quit so the choice persists.
await page.locator('.hd-garage [data-action="garage-back"]').first().click();
await sleep(350);
await page.locator('.hd-title button[data-action="new"]:visible').first().click();
await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'playing', null, { timeout: 8000 });
await sleep(700);
s = await snap();
check(
  'new drive uses the garage vehicle on the road',
  s.vehicleId === 'muscle' && s.paint === swatchVal && s.carModel === true,
  JSON.stringify({ vehicleId: s.vehicleId, paint: s.paint }),
);
await page.keyboard.press('Escape');
await sleep(450);
await page.locator('.hd-pause button[data-action="quit"]:visible').first().click();
await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'title', null, { timeout: 5000 });
await sleep(400);

// Reload: the title should show the saved vehicle, and Continue restores it.
await page.reload({ waitUntil: 'load' });
await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'title', null, { timeout: 20000 });
await page.waitForFunction(() => window.__HD__.snapshot().carModel === true, null, { timeout: 10000 });
s = await snap();
const continueVisible = await page.locator('.hd-title button[data-action="continue"]:visible').count();
check(
  'reload restores saved vehicle + paint + Continue',
  s.hasSave === true && s.vehicleId === 'muscle' && s.paint === swatchVal && continueVisible === 1,
  JSON.stringify({ hasSave: s.hasSave, vehicleId: s.vehicleId, paint: s.paint, continueVisible }),
);
await page.locator('.hd-title button[data-action="continue"]:visible').first().click();
await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'playing', null, { timeout: 8000 });
await sleep(600);
s = await snap();
check(
  'Continue resumes in the saved vehicle',
  s.vehicleId === 'muscle' && s.paint === swatchVal && s.carModel === true,
  JSON.stringify({ vehicleId: s.vehicleId, paint: s.paint }),
);

// W19b pause preview: pending selection never mutates the active run; exiting
// restores the exact paused game view; restart applies the pending choice.
await page.keyboard.press('Escape');
await page.waitForSelector('.hd-pause.hd-active', { timeout: 5000 });
await sleep(450);
const camBefore = await page.evaluate(() => JSON.stringify(window.__HD__.snapshot().camera));
await page.locator('.hd-pause button[data-action="garage"]:visible').first().click();
await page.waitForSelector('.hd-garage.hd-active', { timeout: 5000 });
await page.waitForFunction(() => window.__HD__.garagePreviewState().visible === true, null, {
  timeout: 5000,
});
await sleep(300);
const pauseOpen = await page.evaluate(() => ({
  preview: window.__HD__.garagePreviewState(),
  snap: window.__HD__.snapshot(),
  hud: document.querySelector('.hd-root')?.classList.contains('visible'),
}));
await page.locator('.hd-car-card[data-vehicle="hatch"]').click();
await sleep(250);
const hatchPaint = Number(await page.locator('.hd-paint-swatch').nth(0).getAttribute('data-paint'));
await page.locator('.hd-paint-swatch').nth(0).click();
await sleep(350);
const pausePick = await page.evaluate(() => ({
  preview: window.__HD__.garagePreviewState(),
  snap: window.__HD__.snapshot(),
}));
check(
  'pause garage previews the pending vehicle without mutating the run',
  pauseOpen.preview.activeScene === 'showroom' &&
    pauseOpen.preview.visible === true &&
    pauseOpen.preview.vehicleId === 'muscle' &&
    pauseOpen.preview.paint === swatchVal &&
    pauseOpen.snap.mode === 'paused' &&
    pauseOpen.hud === false &&
    pausePick.preview.vehicleId === 'hatch' &&
    pausePick.preview.paint === hatchPaint &&
    pausePick.preview.modelLoaded === true &&
    pausePick.preview.visible === true &&
    pausePick.snap.vehicleId === 'muscle' &&
    pausePick.snap.paint === swatchVal &&
    pausePick.snap.mode === 'paused',
  JSON.stringify({
    open: `${pauseOpen.preview.vehicleId}/${pauseOpen.preview.paint.toString(16)}`,
    pick: `${pausePick.preview.vehicleId}/${pausePick.preview.paint.toString(16)}`,
    active: `${pausePick.snap.vehicleId}/${pausePick.snap.paint.toString(16)}`,
  }),
);
await page.locator('.hd-garage.hd-active [data-action="garage-back"]').first().click();
await page.waitForSelector('.hd-pause.hd-active', { timeout: 5000 });
await sleep(450);
const pauseClosed = await page.evaluate(() => ({
  preview: window.__HD__.garagePreviewState(),
  snap: window.__HD__.snapshot(),
  camera: JSON.stringify(window.__HD__.snapshot().camera),
  hud: document.querySelector('.hd-root')?.classList.contains('visible'),
}));
await page.locator('.hd-pause button[data-action="resume"]:visible').first().click();
await sleep(400);
const afterResume = await snap();
check(
  'closing the pause garage restores the game view and camera; selection stays pending',
  pauseClosed.preview.activeScene === 'game' &&
    pauseClosed.preview.enabled === false &&
    pauseClosed.preview.visible === false &&
    pauseClosed.snap.mode === 'paused' &&
    pauseClosed.camera === camBefore &&
    pauseClosed.hud === true &&
    afterResume.mode === 'playing' &&
    afterResume.vehicleId === 'muscle' &&
    afterResume.paint === swatchVal,
  JSON.stringify({
    closedScene: pauseClosed.preview.activeScene,
    cameraRestored: pauseClosed.camera === camBefore,
    resumed: `${afterResume.mode}/${afterResume.vehicleId}`,
  }),
);
await page.keyboard.press('Escape');
await page.waitForSelector('.hd-pause.hd-active', { timeout: 5000 });
await sleep(350);
await page.locator('.hd-pause button[data-action="restart"]:visible').first().click();
await page.waitForFunction(() => window.__HD__.snapshot().mode === 'playing', null, { timeout: 8000 });
await sleep(600);
const afterRestart = await snap();
check(
  'restart applies the pending vehicle selected in the pause garage',
  afterRestart.vehicleId === 'hatch' && afterRestart.paint === hatchPaint && afterRestart.carModel === true,
  JSON.stringify({ vehicleId: afterRestart.vehicleId, paint: afterRestart.paint }),
);
await page.close();
await context.close();

// Fallback: block every GLB and make sure the procedural car still drives.
const fbContext = await browser.newContext({ viewport: { width: 1280, height: 720 } });
const fb = await fbContext.newPage();
const fbErrors = [];
fb.on('pageerror', (e) => fbErrors.push(e.message));
await fb.route('**/models/*.glb', (route) => route.abort());
await fb.goto(url, { waitUntil: 'load' });
await fb.waitForFunction(() => window.__HD__?.snapshot().mode === 'title', null, { timeout: 20000 });
await fb.locator('.hd-title button[data-action="garage"]').click();
await fb.waitForSelector('.hd-garage.hd-active', { timeout: 5000 });
await fb.locator('.hd-car-card[data-vehicle="trail"]').click();
await fb.waitForTimeout(500);
await fb.locator('.hd-garage [data-action="garage-back"]').first().click();
await fb.waitForTimeout(300);
await fb.locator('.hd-title button[data-action="new"]:visible').first().click();
await fb.waitForFunction(() => window.__HD__?.snapshot().mode === 'playing', null, { timeout: 8000 });
await fb.keyboard.down('KeyW');
await fb.waitForTimeout(1600);
await fb.keyboard.up('KeyW');
const fs = await fb.evaluate(() => window.__HD__.snapshot());
check(
  'GLB failure falls back to the procedural car and still drives',
  fs.carModel === false && fs.vehicleId === 'trail' && fs.maxHp === 150 && fs.speedKph > 20 && fbErrors.length === 0,
  JSON.stringify({ carModel: fs.carModel, vehicleId: fs.vehicleId, speedKph: +fs.speedKph.toFixed(1), pageErrors: fbErrors.length }),
);
await fbContext.close();

// Phone fit: 844x390 landscape with touch; garage cards + swatches + SELECT fit.
const mContext = await browser.newContext({
  viewport: { width: 844, height: 390 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
});
const mp = await openPage(mContext);
await mp.goto(url, { waitUntil: 'load' });
await mp.waitForFunction(() => window.__HD__?.snapshot().mode === 'title', null, { timeout: 20000 });
await mp.waitForTimeout(500);
// On a short landscape phone the garage lives behind the title menu button.
const gbtn = mp.locator('.hd-title button[data-action="garage"]');
if (!(await gbtn.isVisible().catch(() => false))) {
  const more = mp.locator('.hd-title [data-action="more"], .hd-title .hd-more').first();
  if (await more.count()) await more.click().catch(() => {});
  await mp.waitForTimeout(300);
}
if (await gbtn.isVisible().catch(() => false)) await gbtn.click();
else await mp.evaluate(() => window.__HD__?.garageSelect?.('gt'));
await mp.waitForTimeout(400);
const garageVisible = await mp.locator('.hd-garage.hd-active').count();
if (!garageVisible) {
  // Fall back to the pause garage if the title entry is collapsed on phones.
  await mp.locator('.hd-title button[data-action="new"]:visible').first().click();
  await mp.waitForFunction(() => window.__HD__?.snapshot().mode === 'playing', null, { timeout: 8000 });
  await mp.keyboard.press('Escape');
  await mp.waitForSelector('.hd-pause.hd-active', { timeout: 5000 });
  const pg = mp.locator('.hd-pause button[data-action="garage"]:visible').first();
  if (await pg.count()) await pg.click();
  await mp.waitForTimeout(400);
}
// Remote GLB latency and slow layouts can delay the cached model attach and
// the garage entrance transition; wait for both before measuring the layout.
await mp
  .waitForFunction(
    () => {
      const prev = window.__HD__?.garagePreviewState?.();
      const backEl = document.querySelector('.hd-garage.hd-active .hd-garage-done');
      if (!prev || prev.activeScene !== 'showroom' || prev.visible !== true || !backEl) return false;
      const r = backEl.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && r.left >= -0.5 && r.top >= -0.5 && r.right <= innerWidth + 0.5 && r.bottom <= innerHeight + 0.5;
    },
    null,
    { timeout: 12000 },
  )
  .catch(() => {});
await mp.waitForTimeout(250);
const fit = await mp.evaluate(() => {
  const vis = (sel) =>
    Array.from(document.querySelectorAll(sel)).filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden';
    });
  const inView = (el) => {
    const r = el.getBoundingClientRect();
    return r.left >= -0.5 && r.top >= -0.5 && r.right <= window.innerWidth + 0.5 && r.bottom <= window.innerHeight + 0.5;
  };
  const cards = vis('.hd-garage.hd-active .hd-car-card');
  const swat = vis('.hd-garage.hd-active .hd-paint-swatch');
  const back = vis('.hd-garage.hd-active .hd-garage-done');
  const stageEl = document.querySelector('.hd-garage.hd-active .hd-garage-stage');
  const cardEl = document.querySelector('.hd-garage.hd-active .hd-garage-card');
  const stageR = stageEl?.getBoundingClientRect();
  const cardR = cardEl?.getBoundingClientRect();
  const ix = stageR && cardR ? Math.max(0, Math.min(stageR.right, cardR.right) - Math.max(stageR.left, cardR.left)) : 0;
  const iy = stageR && cardR ? Math.max(0, Math.min(stageR.bottom, cardR.bottom) - Math.max(stageR.top, cardR.top)) : 0;
  return {
    active: !!document.querySelector('.hd-garage.hd-active'),
    cards: cards.length,
    cardsIn: cards.every(inView),
    swatches: swat.length,
    swatchesIn: swat.every(inView),
    back: back.length > 0 && back.every(inView),
    overflowX: document.documentElement.scrollWidth <= window.innerWidth + 1,
    preview: window.__HD__.garagePreviewState(),
    stageW: stageR ? stageR.width : 0,
    stageH: stageR ? stageR.height : 0,
    overlap: ix * iy,
    inView: stageR ? stageR.left >= -0.5 && stageR.top >= -0.5 && stageR.right <= innerWidth + 0.5 && stageR.bottom <= innerHeight + 0.5 : false,
  };
});
check(
  'phone garage fits: 4 cards + 8 swatches + SELECT inside 844x390',
  fit.active && fit.cards === 4 && fit.cardsIn && fit.swatches === 8 && fit.swatchesIn && fit.back && fit.overflowX,
  JSON.stringify({ active: fit.active, cards: fit.cards, cardsIn: fit.cardsIn, swatches: fit.swatches, swatchesIn: fit.swatchesIn, back: fit.back, overflowX: fit.overflowX }),
);
check(
  'phone garage keeps the live preview car visible beside the card',
  fit.preview.activeScene === 'showroom' &&
    fit.preview.enabled === true &&
    fit.preview.visible === true &&
    fit.preview.modelLoaded === true &&
    fit.stageW >= 844 * 0.2 &&
    fit.stageH >= 390 * 0.5 &&
    fit.overlap < 1 &&
    fit.inView &&
    fit.preview.stageRect !== null,
  JSON.stringify({
    scene: fit.preview.activeScene,
    visible: fit.preview.visible,
    stage: [Math.round(fit.stageW), Math.round(fit.stageH)],
    overlap: Math.round(fit.overlap),
    inView: fit.inView,
  }),
);
await mp.close();
await mContext.close();

// Portrait phone: stacked stage above the card, all controls still visible.
const pContext = await browser.newContext({
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
});
const pp = await openPage(pContext);
await pp.goto(url, { waitUntil: 'load' });
await pp.waitForFunction(() => window.__HD__?.snapshot().mode === 'title', null, { timeout: 20000 });
await pp.waitForTimeout(1300);
await pp.locator('.hd-title button[data-action="garage"]:visible').first().click();
await pp.waitForSelector('.hd-garage.hd-active', { timeout: 5000 });
await pp.waitForFunction(() => window.__HD__.garagePreviewState().visible === true, null, { timeout: 8000 });
await pp.waitForTimeout(400);
const pfit = await pp.evaluate(() => {
  const inView = (el) => {
    const r = el.getBoundingClientRect();
    return r.left >= -0.5 && r.top >= -0.5 && r.right <= innerWidth + 0.5 && r.bottom <= innerHeight + 0.5;
  };
  const cards = Array.from(document.querySelectorAll('.hd-garage.hd-active .hd-car-card'));
  const swat = Array.from(document.querySelectorAll('.hd-garage.hd-active .hd-paint-swatch'));
  const done = document.querySelector('.hd-garage.hd-active .hd-garage-done');
  const stageR = document.querySelector('.hd-garage.hd-active .hd-garage-stage')?.getBoundingClientRect();
  const cardR = document.querySelector('.hd-garage.hd-active .hd-garage-card')?.getBoundingClientRect();
  return {
    cards: cards.length,
    cardsIn: cards.every(inView),
    swatches: swat.length,
    swatchesIn: swat.every(inView),
    done: !!done && inView(done),
    stageAboveCard: !!stageR && !!cardR && stageR.bottom <= cardR.top + 1,
    stageW: stageR?.width ?? 0,
    stageH: stageR?.height ?? 0,
    preview: window.__HD__.garagePreviewState(),
    overflowX: document.documentElement.scrollWidth <= innerWidth + 1,
  };
});
check(
  'portrait phone garage stacks the preview above a fitting card',
  pfit.cards === 4 &&
    pfit.cardsIn &&
    pfit.swatches === 8 &&
    pfit.swatchesIn &&
    pfit.done &&
    pfit.stageAboveCard &&
    pfit.stageW >= 390 * 0.8 &&
    pfit.stageH >= 844 * 0.2 &&
    pfit.preview.activeScene === 'showroom' &&
    pfit.preview.visible === true &&
    pfit.overflowX,
  JSON.stringify({
    stage: [Math.round(pfit.stageW), Math.round(pfit.stageH)],
    cardsIn: pfit.cardsIn,
    swatchesIn: pfit.swatchesIn,
    done: pfit.done,
  }),
);
await pp.close();
await pContext.close();

await browser.close();

const failed = checks.filter((c) => !c.ok);
if (issues.length) {
  console.log(`--- ${issues.length} console issue(s) ---`);
  for (const issue of issues.slice(0, 30)) console.log(issue);
}
if (failed.length || issues.length) {
  console.log(`GARAGE QA FAIL — ${failed.length} check(s), ${issues.length} console issue(s)`);
  process.exitCode = 1;
} else {
  console.log(`GARAGE QA PASS — ${checks.length} checks, 0 console issues`);
}
