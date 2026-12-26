// Driver-eye POV acceptance (W15): 4-mode camera cycle (CHASE -> FAR -> HOOD ->
// DRIVER -> CHASE) via keyboard, settings selector and the mobile camera
// button; DRIVER camera anchored at the per-spec DriverEye inside the cockpit
// with GLB interior visible, glass hidden and no boom collision; steering
// wheel node tracks steerAngle both directions; exterior modes frame the car
// per vehicle; SpeedWind suppressed + reduced FOV kick in driver; first-person
// shake toggle persisted; fallback procedural cockpit when the GLB fails;
// title orbit stays exterior-only even when DRIVER is the saved mode; chase /
// far / hood cameras stay clear of solid walls and trees (road guardrails join
// the collider world in W17); screenshots for every vehicle/mode on desktop,
// phone portrait and phone landscape.
//
//   npm run preview
//   node scripts/qa-pov.mjs [url] [outDir]
//
// Fails (exit 1) on any failed assertion or unexpected console error/warning.
import { chromium } from 'playwright-core';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const url = process.argv[2] ?? 'http://127.0.0.1:4173/';
const outDir = process.argv[3] ?? 'qa-pov';
mkdirSync(outDir, { recursive: true });

const VEHICLES = [
  { id: 'hatch', eye: [0.35, 1.11, 0.0], fov: 68, near: 0.05, hood: [0, 1.16, 0.72], paint: 0xd9dde2 },
  { id: 'gt', eye: [0.36, 1.065, -0.02], fov: 68, near: 0.05, hood: [0, 1.24, 0.82], paint: 0xc4121f },
  { id: 'muscle', eye: [0.37, 1.075, -0.02], fov: 66, near: 0.05, hood: [0, 1.3, 0.9], paint: 0xd8a018 },
  { id: 'trail', eye: [0.4, 1.55, 0.08], fov: 68, near: 0.05, hood: [0, 1.62, 0.95], paint: 0x14493c },
];
const MODES = ['chase', 'far', 'hood', 'driver'];
const STEER_RATIO = 3.6;
const EXTERIOR_NEAR = 0.1;
const SETTINGS_KEY = 'horizon-drive.settings.v1';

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
const f2 = (v) => (typeof v === 'number' && Number.isFinite(v) ? v.toFixed(2) : String(v));
/** Shape-aware 2D gap from (x,z) to a collider footprint (page-side helper source). */
const GAP_SRC = `function shapeGap(col, x, z) {
  if (col.shape === 'obb' && col.halfLength > 0 && col.halfWidth > 0) {
    const yaw = col.yaw ?? 0;
    const dx = x - col.x;
    const dz = z - col.z;
    const lf = dx * Math.sin(yaw) + dz * Math.cos(yaw);
    const lr = dx * Math.cos(yaw) - dz * Math.sin(yaw);
    const df = Math.abs(lf) - col.halfLength;
    const dr = Math.abs(lr) - col.halfWidth;
    if (df > 0 || dr > 0) return Math.hypot(Math.max(df, 0), Math.max(dr, 0));
    return Math.max(df, dr);
  }
  if (col.shape === 'capsule') {
    const ax = col.ax ?? col.x, az = col.az ?? col.z;
    const bx = col.bx ?? col.x, bz = col.bz ?? col.z;
    const abx = bx - ax, abz = bz - az;
    const len2 = abx * abx + abz * abz;
    let t = len2 > 1e-9 ? ((x - ax) * abx + (z - az) * abz) / len2 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    return Math.hypot(x - (ax + abx * t), z - (az + abz * t)) - col.radius;
  }
  return Math.hypot(x - col.x, z - col.z) - col.radius;
}`;

function watch(page, issues, ignore = null) {
  page.on('console', (m) => {
    if (m.type() !== 'error' && m.type() !== 'warning') return;
    const text = m.text();
    if (ignore && ignore(text)) return;
    issues.push(`[${m.type()}] ${text}`);
  });
  page.on('pageerror', (e) => issues.push(`[pageerror] ${e.message}`));
}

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

/* ================================================================== */
/* Desktop: cycle, per-vehicle POV, steering, speed FX, settings, save */
/* ================================================================== */
const issues = [];
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();
watch(page, issues);

const snap = () => page.evaluate(() => window.__HD__.snapshot());
const shot = async (name) => {
  await page.screenshot({ path: join(outDir, `${name}.png`) });
};
const waitPlaying = (p, timeout = 10000) =>
  p.waitForFunction(() => window.__HD__?.snapshot().mode === 'playing', null, { timeout });
const readSettings = (p) =>
  p.evaluate((key) => {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  }, SETTINGS_KEY);
const hudProbe = (p) =>
  p.evaluate(() => {
    const root = document.querySelector('.hd-root');
    const toast = document.querySelector('.hd-toast');
    const rect = root ? root.getBoundingClientRect() : null;
    return {
      visible: !!root && root.classList.contains('visible'),
      width: rect ? rect.width : 0,
      height: rect ? rect.height : 0,
      toast: toast ? toast.textContent.trim() : '',
    };
  });

await page.goto(url, { waitUntil: 'load' });
await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'title', null, { timeout: 20000 });
await sleep(600);
await shot('desktop-title');
await page.locator('button[data-action="new"]:visible').first().click();
await waitPlaying(page);
await sleep(700);
await page.evaluate(() => window.__HD__.setTrafficEnabled(false));

// Longest road midpoint: deterministic drive pose for every screenshot.
const pose = await page.evaluate(() => {
  const list = window.__HD__.roadPoints();
  const longest = list.slice().sort((a, b) => b.points.length - a.points.length)[0];
  const i = Math.floor(longest.points.length * 0.45);
  const p0 = longest.points[i];
  const p1 = longest.points[i + 1];
  return { x: p0[0], z: p0[1], yaw: Math.atan2(p1[0] - p0[0], p1[1] - p0[1]), road: longest.id };
});
console.log('pose', JSON.stringify(pose));

async function place(vehicleId, paint, target = pose) {
  await page.evaluate(([v, p]) => window.__HD__.garageSelect(v, p), [vehicleId, paint]);
  await page.waitForFunction(
    (id) => {
      const s = window.__HD__?.snapshot();
      return !!s && s.vehicleId === id && s.carModel === true && s.hasInterior === true;
    },
    vehicleId,
    { timeout: 8000 },
  );
  await page.evaluate(([x, z, yaw]) => window.__HD__.teleport(x, z, yaw), [target.x, target.z, target.yaw]);
  await sleep(300);
}

/* ---- 1. Keyboard cycle: chase -> far -> hood -> driver -> chase ---- */
{
  const start = await snap();
  check(
    'fresh run starts in CHASE at near 0.1',
    start.cameraMode === 'chase' && start.camera.mode === 'chase' && start.camera.near === EXTERIOR_NEAR,
    `${start.cameraMode} near=${start.camera.near}`,
  );
  const order = [];
  const toasts = [];
  const nears = [];
  const indexes = [];
  for (const expected of ['far', 'hood', 'driver', 'chase']) {
    await page.keyboard.press('KeyC');
    await sleep(380);
    const s = await snap();
    const h = await hudProbe(page);
    order.push(s.cameraMode);
    toasts.push(h.toast);
    nears.push(s.camera.near);
    indexes.push(s.camera.index);
  }
  check('KeyC cycles far,hood,driver,chase', order.join(',') === 'far,hood,driver,chase', order.join(','));
  check('camera.index runs 1,2,3,0', indexes.join(',') === '1,2,3,0', indexes.join(','));
  check(
    'near plane 0.1 exterior / 0.05 driver',
    nears.join(',') === `${EXTERIOR_NEAR},${EXTERIOR_NEAR},0.05,${EXTERIOR_NEAR}`,
    nears.join(','),
  );
  check(
    'camera mode toast names each mode',
    toasts.join('|') === 'CAMERA · FAR|CAMERA · HOOD|CAMERA · DRIVER|CAMERA · CHASE',
    toasts.join('|'),
  );
  const backToChase = await snap();
  check(
    'cycle wrap returns to CHASE with interior hidden and glass restored',
    backToChase.cameraMode === 'chase' &&
      backToChase.cockpit.driverView === false &&
      backToChase.cockpit.source === 'none' &&
      backToChase.cockpit.interiorVisible === false &&
      backToChase.cockpit.glassVisible === true &&
      backToChase.camera.cockpitActive === true,
    JSON.stringify({
      mode: backToChase.cameraMode,
      cockpit: backToChase.cockpit,
      active: backToChase.camera.cockpitActive,
    }),
  );
}

/* ---- 2. Per-vehicle modes: driver POV + exterior framing + shots ---- */
const vehicleSummary = [];
for (const v of VEHICLES) {
  await place(v.id, v.paint);
  const perMode = {};
  for (const mode of MODES) {
    await page.evaluate((m) => window.__HD__.setCameraMode(m), mode);
    await sleep(mode === 'driver' ? 420 : 300);
    const s = await snap();
    await shot(`desktop-${v.id}-${mode}`);
    perMode[mode] = s;
    check(
      `${v.id} ${mode}: mode + near plane`,
      s.cameraMode === mode && s.camera.mode === mode &&
        s.camera.near === (mode === 'driver' ? v.near : EXTERIOR_NEAR),
      `${s.cameraMode} near=${s.camera.near}`,
    );
    if (mode === 'driver') {
      const cam = s.camera;
      const p = s.pos;
      const yaw = s.heading;
      const dx = cam.position[0] - p[0];
      const dz = cam.position[2] - p[2];
      const localFwd = dx * Math.sin(yaw) + dz * Math.cos(yaw);
      const localLat = dx * Math.cos(yaw) - dz * Math.sin(yaw);
      const localUp = cam.position[1] - p[1];
      // Snapshot pos is the car origin just above the ground; the GLB
      // DriverEye sits forward at spec eye[2]. Assert the camera is at the
      // anchor (eyeDistance) and inside the car's body envelope.
      const inside =
        Math.abs(localFwd - v.eye[2]) < 0.06 &&
        Math.abs(localLat - v.eye[0]) < 0.08 &&
        localFwd > -0.6 &&
        localFwd < 0.9 &&
        localUp > 0.45 &&
        localUp < 1.9;
      check(
        `${v.id} driver: camera inside car bounds at DriverEye`,
        inside && cam.eyeDistance <= 0.02 && cam.eye !== null,
        `local=(lat ${f2(localLat)}, up ${f2(localUp)}, fwd ${f2(localFwd)}) eyeDist=${cam.eyeDistance}`,
      );
      check(
        `${v.id} driver: GLB cockpit visible, glass hidden, no fallback`,
        s.cockpit.driverView === true &&
          s.cockpit.source === 'glb' &&
          s.cockpit.interiorVisible === true &&
          s.cockpit.glassVisible === false &&
          s.cockpit.fallbackCockpitVisible === false &&
          s.cockpit.steersWheel === true &&
          s.carModel === true,
        JSON.stringify(s.cockpit),
      );
      check(
        `${v.id} driver: cockpit FOV ${v.fov} at idle, no boom collision`,
        Math.abs(cam.fov - v.fov) <= 0.6 &&
          cam.fov === cam.cameraFov &&
          cam.boomCollision === false &&
          cam.cockpitActive === true,
        `fov=${cam.fov} cameraFov=${cam.cameraFov} boom=${cam.boomCollision}`,
      );
      check(
        `${v.id} driver: steering wheel centred, wind suppressed, HUD visible`,
        Math.abs(s.cockpit.steerWheelRotation) < 0.02 &&
          s.cockpit.steerAngle === 0 &&
          s.wind.suppressed === true &&
          s.wind.active === false &&
          s.wind.opacity <= 0.02,
        `wheel=${s.cockpit.steerWheelRotation} wind=${JSON.stringify(s.wind)}`,
      );
    } else {
      check(
        `${v.id} ${mode}: exterior only (glass visible, interior hidden)`,
        s.cockpit.driverView === false &&
          s.cockpit.interiorVisible === false &&
          s.cockpit.glassVisible === true &&
          s.cockpit.fallbackCockpitVisible === false &&
          s.cockpit.steersWheel === false,
        JSON.stringify(s.cockpit),
      );
    }
  }
  const driver = perMode.driver;
  const chase = perMode.chase;
  const far = perMode.far;
  const hood = perMode.hood;
  const dist = (s) => Math.hypot(s.camera.position[0] - s.pos[0], s.camera.position[2] - s.pos[2]);
  const chaseDist = dist(chase);
  const farDist = dist(far);
  const hoodDx = hood.camera.position[0] - hood.pos[0];
  const hoodDz = hood.camera.position[2] - hood.pos[2];
  const hoodFwd = hoodDx * Math.sin(hood.heading) + hoodDz * Math.cos(hood.heading);
  const hoodUp = hood.camera.position[1] - hood.pos[1];
  const expectedHoodFwd = v.hood[2] + 0.18;
  vehicleSummary.push({
    id: v.id,
    chase: +chaseDist.toFixed(2),
    far: +farDist.toFixed(2),
    hoodFwd: +hoodFwd.toFixed(2),
    hoodUp: +hoodUp.toFixed(2),
    driverFov: driver.camera.fov,
    eyeDist: driver.camera.eyeDistance,
  });
  check(
    `${v.id} chase framing`,
    chaseDist > 5.0 && chaseDist < 9.2 && chase.camera.position[1] > chase.pos[1] + 0.8,
    `dist=${f2(chaseDist)} y=${f2(chase.camera.position[1] - chase.pos[1])}`,
  );
  check(
    `${v.id} far framing`,
    farDist > chaseDist + 2.2 && far.camera.position[1] > chase.camera.position[1],
    `chase=${f2(chaseDist)} far=${f2(farDist)}`,
  );
  check(
    `${v.id} hood framing`,
    Math.abs(hoodFwd - expectedHoodFwd) < 0.12 &&
      hoodUp > 0.35 &&
      hoodUp < 1.45,
    `fwd=${f2(hoodFwd)} expected=${f2(expectedHoodFwd)} up=${f2(hoodUp)}`,
  );
}
console.log('vehicles', JSON.stringify(vehicleSummary));

/* ---- 3. Steering wheel tracks steer both directions (all vehicles) ---- */
for (const v of VEHICLES) {
  await place(v.id, v.paint);
  await page.evaluate(() => window.__HD__.setCameraMode('driver'));
  await sleep(300);
  await page.keyboard.down('KeyW');
  await sleep(850);
  await page.keyboard.down('KeyA');
  await sleep(320);
  const left = await snap();
  if (v.id === 'gt') await shot('desktop-driver-gt-steer-left');
  await page.keyboard.up('KeyA');
  await page.keyboard.up('KeyW');
  await sleep(120);
  // Fresh road pose for the right-hand run so neither maneuver can crash.
  await page.evaluate(([x, z, yaw]) => window.__HD__.teleport(x, z, yaw), [pose.x, pose.z, pose.yaw]);
  await sleep(250);
  await page.evaluate(() => window.__HD__.setCameraMode('driver'));
  await page.keyboard.down('KeyW');
  await sleep(850);
  await page.keyboard.down('KeyD');
  await sleep(320);
  const right = await snap();
  if (v.id === 'gt') await shot('desktop-driver-gt-steer-right');
  await page.keyboard.up('KeyD');
  await page.keyboard.up('KeyW');
  await sleep(150);

  const ratioL = left.cockpit.steerWheelRotation / left.cockpit.steerAngle;
  const ratioR = right.cockpit.steerWheelRotation / right.cockpit.steerAngle;
  check(
    `${v.id} steer left: wheel turns + (left) with steerAngle`,
    left.cockpit.steerAngle > 0.15 &&
      left.cockpit.steerWheelRotation > 0.5 &&
      Math.abs(ratioL - STEER_RATIO) < 0.02,
    `angle=${left.cockpit.steerAngle} wheel=${left.cockpit.steerWheelRotation} ratio=${f2(ratioL)}`,
  );
  check(
    `${v.id} steer right: wheel turns - (right) with steerAngle`,
    right.cockpit.steerAngle < -0.15 &&
      right.cockpit.steerWheelRotation < -0.5 &&
      Math.abs(ratioR - STEER_RATIO) < 0.02,
    `angle=${right.cockpit.steerAngle} wheel=${right.cockpit.steerWheelRotation} ratio=${f2(ratioR)}`,
  );
  check(
    `${v.id} driver look-into-corner yaw + head lean follow steering`,
    left.camera.lookYaw > 0.005 &&
      right.camera.lookYaw < -0.005 &&
      Math.abs(left.camera.lookYaw) <= 0.12 &&
      left.camera.headRoll * right.camera.headRoll < 0 &&
      Math.abs(left.camera.headRoll - right.camera.headRoll) > 0.002,
    `lookL=${left.camera.lookYaw} lookR=${right.camera.lookYaw} rollL=${left.camera.headRoll} rollR=${right.camera.headRoll}`,
  );
  check(
    `${v.id} driver camera stays anchored while steering`,
    left.camera.eyeDistance <= 0.02 && right.camera.eyeDistance <= 0.02 &&
      left.camera.near === v.near && right.camera.near === v.near,
    `eyeL=${left.camera.eyeDistance} eyeR=${right.camera.eyeDistance}`,
  );
  if (v.id === 'gt') {
    check(
      'gt driver speed FOV kick <= +4 deg',
      left.camera.fov <= v.fov + 4.25 && right.camera.fov <= v.fov + 4.25,
      `left=${left.camera.fov} right=${right.camera.fov} base=${v.fov}`,
    );
  }
}

/* ---- 4. Speed FOV / wind suppression at speed, restored in chase ---- */
{
  await place('gt', 0xc4121f);
  await page.evaluate(() => window.__HD__.setCameraMode('driver'));
  await sleep(300);
  await page.keyboard.down('KeyW');
  await page.keyboard.down('ShiftLeft');
  await sleep(3000);
  const fastDriver = await snap();
  await shot('desktop-driver-gt-speed');
  await page.keyboard.up('ShiftLeft');
  await page.keyboard.press('KeyC');
  await sleep(750);
  const fastChase = await snap();
  await page.keyboard.up('KeyW');
  check(
    'driver at speed: wind suppressed and FOV kick <= +4 deg',
    fastDriver.speedKph > 70 &&
      fastDriver.wind.suppressed === true &&
      fastDriver.wind.active === false &&
      fastDriver.wind.opacity <= 0.02 &&
      fastDriver.camera.fov <= 68 + 4.3 &&
      fastDriver.camera.fov > 68,
    `speed=${fastDriver.speedKph} fov=${fastDriver.camera.fov} wind=${JSON.stringify(fastDriver.wind)}`,
  );
  check(
    'chase at speed: wind returns and FOV kick is larger than driver',
    fastChase.cameraMode === 'chase' &&
      fastChase.wind.suppressed === false &&
      fastChase.wind.active === true &&
      fastChase.wind.opacity > 0.05 &&
      fastChase.camera.fov - 62 > fastDriver.camera.fov - 68,
    `speed=${fastChase.speedKph} fov=${fastChase.camera.fov} wind=${JSON.stringify(fastChase.wind)}`,
  );
  await sleep(1200);
}

/* ---- 5. Settings selector + first-person shake toggle + persistence ---- */
{
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'paused', null, { timeout: 5000 });
  await sleep(400);
  await page.locator('.hd-menu.hd-open button[data-action="settings"]:visible').first().click();
  await sleep(600);
  const settingsInfo = await page.evaluate(() => {
    const card = document.querySelector('.hd-settings-card');
    const buttons = [...document.querySelectorAll('button[data-camera]')];
    const r = card ? card.getBoundingClientRect() : null;
    return {
      buttons: buttons.map((b) => ({
        camera: b.dataset.camera,
        pressed: b.getAttribute('aria-pressed'),
        w: Math.round(b.getBoundingClientRect().width),
      })),
      cardInView: !!r && r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight,
      shakeValue: document.querySelector('.hd-driver-shake-value')?.textContent?.trim() ?? '',
      shakeChecked: document.querySelector('#hd-driver-shake')?.checked ?? null,
    };
  });
  await shot('desktop-settings-camera');
  check(
    'settings shows 4 camera buttons + first-person shake toggle',
    settingsInfo.buttons.map((b) => b.camera).join(',') === 'chase,far,hood,driver' &&
      settingsInfo.buttons.every((b) => b.w >= 40) &&
      settingsInfo.shakeValue === 'ON' &&
      settingsInfo.shakeChecked === true,
    JSON.stringify(settingsInfo),
  );
  await page.locator('button[data-camera="driver"]').click();
  await sleep(450);
  const afterDriver = await snap();
  const h = await hudProbe(page);
  const cfg = await readSettings(page);
  const pressed = await page.evaluate(() =>
    [...document.querySelectorAll('button[data-camera]')]
      .filter((b) => b.getAttribute('aria-pressed') === 'true')
      .map((b) => b.dataset.camera),
  );
  check(
    'settings camera selector switches to DRIVER (rig + pressed + toast + saved)',
    afterDriver.cameraMode === 'driver' &&
      afterDriver.cockpit.driverView === true &&
      afterDriver.camera.near === 0.05 &&
      pressed.join(',') === 'driver' &&
      h.toast === 'CAMERA · DRIVER' &&
      cfg?.cameraMode === 'driver',
    `mode=${afterDriver.cameraMode} pressed=${pressed} toast=${h.toast} saved=${cfg?.cameraMode}`,
  );
  await page.locator('#hd-driver-shake').click();
  await sleep(300);
  const off = await snap();
  const cfgOff = await readSettings(page);
  const offUi = await page.evaluate(() => ({
    value: document.querySelector('.hd-driver-shake-value')?.textContent?.trim(),
    checked: document.querySelector('#hd-driver-shake')?.checked,
  }));
  await page.locator('#hd-driver-shake').click();
  await sleep(300);
  const on = await snap();
  check(
    'first-person shake toggle off/on updates rig, label and saved setting',
    off.driverShake === false &&
      off.camera.driverShake === false &&
      cfgOff?.driverShake === false &&
      offUi.value === 'OFF' &&
      offUi.checked === false &&
      on.driverShake === true &&
      on.camera.driverShake === true,
    `off=${off.driverShake}/${offUi.value} on=${on.driverShake}`,
  );
  // Persist DRIVER + shake OFF for the reload test.
  await page.locator('#hd-driver-shake').click();
  await sleep(350);
  const cfgPersist = await readSettings(page);
  check(
    'camera preferences persisted to settings storage',
    cfgPersist?.cameraMode === 'driver' && cfgPersist?.driverShake === false,
    JSON.stringify({ cameraMode: cfgPersist?.cameraMode, driverShake: cfgPersist?.driverShake }),
  );
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'title', null, { timeout: 15000 });
  await sleep(900);
  const title = await snap();
  await shot('desktop-title-saved-driver');
  check(
    'title with saved DRIVER stays exterior-only (no cockpit shell hidden)',
    title.mode === 'title' &&
      title.cameraMode === 'driver' &&
      title.camera.cockpitActive === false &&
      title.cockpit.driverView === false &&
      title.cockpit.source === 'none' &&
      title.cockpit.interiorVisible === false &&
      title.cockpit.glassVisible === true &&
      title.cockpit.fallbackCockpitVisible === false &&
      title.driverShake === false,
    JSON.stringify({ mode: title.cameraMode, active: title.camera.cockpitActive, cockpit: title.cockpit }),
  );
  await page.locator('button[data-action="new"]:visible').first().click();
  await waitPlaying(page);
  await sleep(700);
  await page.evaluate(() => window.__HD__.setTrafficEnabled(false));
  await page.evaluate(([x, z, yaw]) => window.__HD__.teleport(x, z, yaw), [pose.x, pose.z, pose.yaw]);
  await sleep(500);
  const resumed = await snap();
  await shot('desktop-resume-driver');
  check(
    'new run restores saved DRIVER mode + shake OFF on the cockpit',
    resumed.cameraMode === 'driver' &&
      resumed.cockpit.driverView === true &&
      resumed.cockpit.source === 'glb' &&
      resumed.camera.near === 0.05 &&
      resumed.camera.eyeDistance <= 0.02 &&
      resumed.camera.cockpitActive === true &&
      resumed.driverShake === false &&
      resumed.camera.driverShake === false,
    JSON.stringify({ mode: resumed.cameraMode, cockpit: resumed.cockpit.source, shake: resumed.driverShake }),
  );
}

/* ---- 6. Exterior boom clearance: wall (building) + tree ---- */
{
  const clearance = () =>
    page.evaluate(`(() => {
      ${GAP_SRC}
      const hd = window.__HD__;
      const s = hd.snapshot();
      const c = s.camera.position;
      const cols = hd.collidersNear(c[0], c[2], 6);
      let minGap = Infinity;
      let blocker = null;
      for (const col of cols) {
        const top = col.yMax !== undefined ? col.yMax : col.y + col.height;
        const bottom = col.yMin !== undefined ? col.yMin : col.y;
        if (c[1] + 0.25 <= bottom || c[1] - 0.25 >= top) continue;
        const gap = shapeGap(col, c[0], c[2]);
        if (gap < minGap) {
          minGap = gap;
          blocker = col;
        }
      }
      return {
        cam: c,
        car: s.pos,
        distXZ: Math.hypot(c[0] - s.pos[0], c[2] - s.pos[2]),
        ground: hd.heightAt(c[0], c[2]),
        minGap: Number.isFinite(minGap) ? +minGap.toFixed(3) : null,
        blocker,
        camera: hd.cameraClearance(),
      };
    })()`);
  const candidates = await page.evaluate(() => {
    const hd = window.__HD__;
    const roads = hd.roadPoints();
    const out = [];
    for (const r of roads) {
      for (let i = 3; i < r.points.length - 3; i += 6) {
        const p = r.points[i];
        const p1 = r.points[i + 1];
        const roadYaw = Math.atan2(p1[0] - p[0], p1[1] - p[1]);
        const cols = hd.collidersNear(p[0], p[1], 42);
        for (const c of cols) {
          if ((c.kind !== 'building' && c.kind !== 'tree') || c.height < 4.5) continue;
          const dx = p[0] - c.x;
          const dz = p[1] - c.z;
          const d = Math.hypot(dx, dz);
          if (d < 1) continue;
          const ux = dx / d;
          const uz = dz / d;
          const gap = c.kind === 'building' ? 2.3 : 2.0;
          const cx = c.x + ux * (c.radius + gap);
          const cz = c.z + uz * (c.radius + gap);
          const yaw = Math.atan2(ux, uz);
          const hc = hd.heightAt(cx, cz);
          const ho = hd.heightAt(c.x, c.z);
          if (Math.abs(hc - ho) > 1.2) continue;
          const near = hd.collidersNear(cx, cz, 3.2);
          const others = near.filter(
            (n) => Math.hypot(n.x - c.x, n.z - c.z) > 0.02 || Math.abs(n.radius - c.radius) > 0.02,
          );
          if (others.length) continue;
          out.push({
            road: r.id,
            p: [p[0], p[1], roadYaw],
            c,
            cx: +cx.toFixed(2),
            cz: +cz.toFixed(2),
            yaw: +yaw.toFixed(3),
          });
        }
      }
    }
    return out;
  });
  const building = candidates.find((c) => c.c.kind === 'building');
  const tree = candidates.find((c) => c.c.kind === 'tree');
  check('found wall + tree clip-test candidates near roads', !!building && !!tree, `n=${candidates.length}`);
  for (const [label, cand] of [['wall', building], ['tree', tree]]) {
    if (!cand) continue;
    // Open-road baseline boom lengths.
    await page.evaluate(() => window.__HD__.setCameraMode('chase'));
    await page.evaluate(([x, z, yaw]) => window.__HD__.teleport(x, z, yaw), cand.p);
    await sleep(700);
    const baseChase = await clearance();
    await page.evaluate(() => window.__HD__.setCameraMode('far'));
    await sleep(800);
    const baseFar = await clearance();
    // Obstacle directly behind the car: boom must pull in and stay outside.
    await page.evaluate(() => window.__HD__.setCameraMode('chase'));
    await page.evaluate(([x, z, yaw]) => window.__HD__.teleport(x, z, yaw), [cand.cx, cand.cz, cand.yaw]);
    await sleep(900);
    const nearChase = await clearance();
    await shot(`desktop-clip-${label}-chase`);
    await page.evaluate(() => window.__HD__.setCameraMode('far'));
    await sleep(900);
    const nearFar = await clearance();
    await shot(`desktop-clip-${label}-far`);
    const gapTo = (cl) =>
      page.evaluate(
        ([col, x, z, src]) => {
          const fn = new Function('col', 'x', 'z', `${src}; return shapeGap(col, x, z);`);
          return fn(col, x, z);
        },
        [cand.c, cl.cam[0], cl.cam[2], GAP_SRC],
      );
    const chaseGap = await gapTo(nearChase);
    check(
      `${label}: chase boom pulls in from ${f2(baseChase.distXZ)} m to ${f2(nearChase.distXZ)} m and clears the collider`,
      nearChase.distXZ < baseChase.distXZ - 1.5 &&
        chaseGap >= 0.05 &&
        (nearChase.minGap === null || nearChase.minGap >= 0.05) &&
        nearChase.cam[1] >= nearChase.ground + 0.2 &&
        nearChase.camera.penetration <= 0.15,
      `dist=${f2(nearChase.distXZ)} gap=${f2(chaseGap)} minGap=${nearChase.minGap} camY=${f2(nearChase.cam[1])} ground=${f2(nearChase.ground)} clear=${nearChase.camera.clearance}/${nearChase.camera.penetration}`,
    );
    const farGap = await gapTo(nearFar);
    check(
      `${label}: far boom pulls in from ${f2(baseFar.distXZ)} m to ${f2(nearFar.distXZ)} m and clears the collider`,
      nearFar.distXZ < baseFar.distXZ - 2.0 &&
        farGap >= 0.05 &&
        (nearFar.minGap === null || nearFar.minGap >= 0.05) &&
        nearFar.camera.penetration <= 0.15,
      `dist=${f2(nearFar.distXZ)} gap=${f2(farGap)} minGap=${nearFar.minGap} clear=${nearFar.camera.clearance}/${nearFar.camera.penetration}`,
    );
    // Nose-to-obstacle hood view: hood camera stays outside the prop.
    await page.evaluate(([x, z, yaw]) => window.__HD__.teleport(x, z, yaw), [cand.cx, cand.cz, cand.yaw + Math.PI]);
    await page.evaluate(() => window.__HD__.setCameraMode('hood'));
    await sleep(750);
    await shot(`desktop-clip-${label}-hood`);
    const hood = await clearance();
    const hoodLocal = await page.evaluate(() => {
      const s = window.__HD__.snapshot();
      const c = s.camera.position;
      const dx = c[0] - s.pos[0];
      const dz = c[2] - s.pos[2];
      return {
        fwd: dx * Math.sin(s.heading) + dz * Math.cos(s.heading),
        lat: dx * Math.cos(s.heading) - dz * Math.sin(s.heading),
        up: c[1] - s.pos[1],
      };
    });
    const hoodGap = await gapTo(hood);
    check(
      `${label}: hood camera stays clear and framed at the nose`,
      hoodGap >= 0.25 &&
        (hood.minGap === null || hood.minGap >= 0.2) &&
        hoodLocal.fwd > 0.5 &&
        hoodLocal.fwd < 1.5 &&
        hoodLocal.up > 0.3 &&
        hoodLocal.up < 1.6 &&
        Math.abs(hoodLocal.lat) < 0.8,
      `gap=${f2(hoodGap)} minGap=${hood.minGap} fwd=${f2(hoodLocal.fwd)} up=${f2(hoodLocal.up)}`,
    );
  }
  await page.evaluate(() => window.__HD__.setCameraMode('chase'));
}
await ctx.close();

/* ================================================================== */
/* Fallback procedural cockpit (GLB requests blocked)                  */
/* ================================================================== */
{
  const fbIssues = [];
  const fbCtx = await browser.newContext({ viewport: { width: 1280, height: 760 } });
  const fb = await fbCtx.newPage();
  watch(fb, fbIssues, (text) => /Failed to load resource|net::ERR_FAILED/.test(text));
  await fb.route('**/models/*.glb', (route) => route.abort());
  await fb.goto(url, { waitUntil: 'load' });
  await fb.waitForFunction(() => window.__HD__?.snapshot().mode === 'title', null, { timeout: 20000 });
  await fb.locator('button[data-action="new"]:visible').first().click();
  await waitPlaying(fb);
  await sleep(700);
  await fb.evaluate(() => window.__HD__.setTrafficEnabled(false));
  await fb.evaluate(([x, z, yaw]) => window.__HD__.teleport(x, z, yaw), [pose.x, pose.z, pose.yaw]);
  await fb.evaluate(() => window.__HD__.setCameraMode('driver'));
  await sleep(600);
  const fbSnap = () => fb.evaluate(() => window.__HD__.snapshot());
  const fb0 = await fbSnap();
  await fb.screenshot({ path: join(outDir, 'fallback-driver.png') });
  check(
    'fallback: GLB failure keeps driver view with procedural cockpit',
    fb0.carModel === false &&
      fb0.hasInterior === false &&
      fb0.cockpit.driverView === true &&
      fb0.cockpit.source === 'fallback' &&
      fb0.cockpit.fallbackCockpitVisible === true &&
      fb0.cockpit.interiorVisible === true &&
      fb0.cockpit.glassVisible === false &&
      fb0.cockpit.steersWheel === true &&
      fb0.camera.near === 0.05 &&
      fb0.camera.eyeDistance <= 0.02 &&
      fb0.camera.cockpitActive === true &&
      fb0.wind.suppressed === true,
    JSON.stringify({ cockpit: fb0.cockpit, eye: fb0.camera.eyeDistance, near: fb0.camera.near }),
  );
  await fb.keyboard.down('KeyW');
  await sleep(850);
  await fb.keyboard.down('KeyA');
  await sleep(320);
  const fbLeft = await fbSnap();
  await fb.screenshot({ path: join(outDir, 'fallback-driver-steer-left.png') });
  await fb.keyboard.up('KeyA');
  await fb.keyboard.up('KeyW');
  await sleep(120);
  await fb.evaluate(([x, z, yaw]) => window.__HD__.teleport(x, z, yaw), [pose.x, pose.z, pose.yaw]);
  await sleep(250);
  await fb.evaluate(() => window.__HD__.setCameraMode('driver'));
  await fb.keyboard.down('KeyW');
  await sleep(850);
  await fb.keyboard.down('KeyD');
  await sleep(320);
  const fbRight = await fbSnap();
  await fb.screenshot({ path: join(outDir, 'fallback-driver-steer-right.png') });
  await fb.keyboard.up('KeyD');
  await fb.keyboard.up('KeyW');
  check(
    'fallback: steering wheel tracks steer left and right (driver convention)',
    fbLeft.cockpit.steerAngle > 0.15 &&
      fbLeft.cockpit.steerWheelRotation < -0.5 &&
      Math.abs(fbLeft.cockpit.steerWheelRotation + fbLeft.cockpit.steerAngle * STEER_RATIO) < 0.02 &&
      fbRight.cockpit.steerAngle < -0.15 &&
      fbRight.cockpit.steerWheelRotation > 0.5 &&
      Math.abs(fbRight.cockpit.steerWheelRotation + fbRight.cockpit.steerAngle * STEER_RATIO) < 0.02,
    `L=${fbLeft.cockpit.steerAngle}/${fbLeft.cockpit.steerWheelRotation} R=${fbRight.cockpit.steerAngle}/${fbRight.cockpit.steerWheelRotation}`,
  );
  check('fallback: no unexpected console errors', fbIssues.length === 0, fbIssues.slice(0, 4).join(' ; '));
  await fbCtx.close();
}

/* ================================================================== */
/* Phone portrait + landscape: camera button cycle, POV + screenshots  */
/* ================================================================== */
{
  const mIssues = [];
  const mCtx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 1,
  });
  const mp = await mCtx.newPage();
  watch(mp, mIssues);
  const mSnap = () => mp.evaluate(() => window.__HD__.snapshot());
  await mp.goto(`${url}${url.includes('?') ? '&' : '?'}touch=1`, { waitUntil: 'load' });
  await mp.waitForFunction(() => window.__HD__?.snapshot().mode === 'title', null, { timeout: 20000 });
  await mp.waitForFunction(() => document.querySelector('.hd-touch')?.classList.contains('is-enabled'), null, {
    timeout: 5000,
  });
  await mp.locator('button[data-action="new"]:visible').first().click();
  await waitPlaying(mp);
  await sleep(700);
  await mp.evaluate(() => window.__HD__.setTrafficEnabled(false));
  await mp.evaluate(([x, z, yaw]) => window.__HD__.teleport(x, z, yaw), [pose.x, pose.z, pose.yaw]);
  await sleep(350);
  const touchLive = () =>
    mp.evaluate(() => {
      const root = document.querySelector('.hd-touch');
      const btn = document.querySelector('.hd-touch .hd-tbtn[data-tap="camera"]');
      const r = btn ? btn.getBoundingClientRect() : null;
      const hud = document.querySelector('.hd-root');
      const toast = document.querySelector('.hd-toast');
      return {
        live: !!root && root.classList.contains('is-live'),
        btnVisible: !!r && r.width > 0 && r.height > 0,
        btnSize: r ? Math.min(r.width, r.height) : 0,
        hud: !!hud && hud.classList.contains('visible'),
        toast: toast ? toast.textContent.trim() : '',
      };
    });
  const camButton = mp.locator('.hd-touch.is-live .hd-tbtn[data-tap="camera"]');
  const tl0 = await touchLive();
  check(
    'phone: touch layer live with thumb-sized camera button and HUD',
    tl0.live && tl0.btnVisible && tl0.btnSize >= 38 && tl0.hud,
    JSON.stringify(tl0),
  );
  const mOrder = [];
  const mToasts = [];
  let mDriver = null;
  for (const expected of ['far', 'hood', 'driver', 'chase']) {
    await camButton.click();
    await sleep(380);
    const s = await mSnap();
    const ui = await touchLive();
    mOrder.push(s.cameraMode);
    mToasts.push(ui.toast);
    if (expected === 'driver') {
      mDriver = { s, ui };
      await mp.screenshot({ path: join(outDir, 'phone-portrait-touch-driver.png') });
    }
  }
  check('phone camera button cycles far,hood,driver,chase', mOrder.join(',') === 'far,hood,driver,chase', mOrder.join(','));
  check(
    'phone camera button shows mode toast and keeps HUD + touch controls',
    mToasts.join('|') === 'CAMERA · FAR|CAMERA · HOOD|CAMERA · DRIVER|CAMERA · CHASE' &&
      !!mDriver &&
      mDriver.ui.hud &&
      mDriver.ui.live,
    mToasts.join('|'),
  );
  check(
    'phone DRIVER: cockpit active in bounds with glass hidden and wind suppressed',
    !!mDriver &&
      mDriver.s.cameraMode === 'driver' &&
      mDriver.s.cockpit.driverView === true &&
      mDriver.s.cockpit.source === 'glb' &&
      mDriver.s.cockpit.interiorVisible === true &&
      mDriver.s.cockpit.glassVisible === false &&
      mDriver.s.camera.near === 0.05 &&
      mDriver.s.camera.eyeDistance <= 0.02 &&
      mDriver.s.camera.boomCollision === false &&
      mDriver.s.wind.suppressed === true,
    mDriver ? JSON.stringify({ cockpit: mDriver.s.cockpit, eye: mDriver.s.camera.eyeDistance }) : 'no driver',
  );

  const matrix = async (prefix) => {
    let ok = true;
    const detail = [];
    for (const v of VEHICLES) {
      await mp.evaluate(([id, paint]) => window.__HD__.garageSelect(id, paint), [v.id, v.paint]);
      await mp.waitForFunction(
        (id) => {
          const s = window.__HD__?.snapshot();
          return !!s && s.vehicleId === id && s.carModel === true && s.hasInterior === true;
        },
        v.id,
        { timeout: 8000 },
      );
      await mp.evaluate(([x, z, yaw]) => window.__HD__.teleport(x, z, yaw), [pose.x, pose.z, pose.yaw]);
      await sleep(250);
      for (const mode of MODES) {
        await mp.evaluate((m) => window.__HD__.setCameraMode(m), mode);
        await sleep(mode === 'driver' ? 380 : 260);
        await mp.screenshot({ path: join(outDir, `${prefix}-${v.id}-${mode}.png`) });
        const s = await mSnap();
        const ui = await touchLive();
        const good =
          s.cameraMode === mode &&
          s.camera.near === (mode === 'driver' ? v.near : EXTERIOR_NEAR) &&
          ui.hud &&
          ui.live;
        if (mode === 'driver') {
          const eyeOk =
            s.cockpit.driverView === true &&
            s.cockpit.source === 'glb' &&
            s.cockpit.glassVisible === false &&
            s.camera.eyeDistance <= 0.02 &&
            Math.abs(s.camera.fov - v.fov) <= 0.7;
          if (!(good && eyeOk)) {
            ok = false;
            detail.push(`${v.id}:${mode} fov=${s.camera.fov} eye=${s.camera.eyeDistance} src=${s.cockpit.source}`);
          }
        } else if (!good) {
          ok = false;
          detail.push(`${v.id}:${mode} mode=${s.cameraMode} near=${s.camera.near}`);
        }
      }
    }
    return { ok, detail };
  };

  const portrait = await matrix('phone-portrait');
  check('phone portrait: all 16 vehicle/mode views render (driver POV per spec)', portrait.ok, portrait.detail.join('; '));

  await mp.setViewportSize({ width: 844, height: 390 });
  await sleep(800);
  const land = await touchLive();
  check('phone landscape resize keeps touch controls live + HUD', land.live && land.btnVisible && land.hud, JSON.stringify(land));
  const landscape = await matrix('phone-landscape');
  check('phone landscape: all 16 vehicle/mode views render (driver POV per spec)', landscape.ok, landscape.detail.join('; '));

  // Camera button still cycles from the last matrix state (driver -> chase).
  const beforeTap = await mSnap();
  await mp.locator('.hd-touch.is-live .hd-tbtn[data-tap="camera"]').click();
  await sleep(420);
  const afterTap = await mSnap();
  const afterUi = await touchLive();
  check(
    'phone landscape: camera button wraps driver -> chase with toast',
    beforeTap.cameraMode === 'driver' &&
      afterTap.cameraMode === 'chase' &&
      afterUi.toast === 'CAMERA · CHASE' &&
      afterTap.cockpit.glassVisible === true,
    `${beforeTap.cameraMode} -> ${afterTap.cameraMode} toast=${afterUi.toast}`,
  );
  check('phone: no console errors or warnings', mIssues.length === 0, mIssues.slice(0, 4).join(' ; '));
  await mCtx.close();
}

await browser.close();

const failed = checks.filter((c) => !c.ok);
if (issues.length) {
  console.log(`--- ${issues.length} desktop console issue(s) ---`);
  for (const issue of issues.slice(0, 30)) console.log(issue);
}
const allOk = failed.length === 0 && issues.length === 0;
if (!allOk) {
  console.log(`POV QA FAIL — ${failed.length} failed check(s), ${issues.length} desktop console issue(s)`);
  if (failed.length) console.log(failed.map((c) => `  x ${c.name}${c.detail ? ` — ${c.detail}` : ''}`).join('\n'));
  process.exitCode = 1;
} else {
  console.log(`POV QA PASS — ${checks.length} checks, 0 console issues, shots in ${outDir}`);
}
