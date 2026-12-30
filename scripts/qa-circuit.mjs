// Horizon Ring / Time Trial acceptance (W19, v0.7.0):
// closed circuit world isolation, loop/gates/barriers, countdown lock, sector
// and lap order, shortcut rejection, best-lap/total persistence, wreck and
// restart, pause/save/exit restoring the static world, frame budget and phone fit.
//
//   npm run preview
//   node scripts/qa-circuit.mjs [url]
//
// Fails (exit 1) on any console error, rule/ordering violation, broken barrier,
// wrong persistence, leaked circuit world or overflowing phone layout.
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

const L = 2738.0805621712248;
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
const snap = () => page.evaluate(() => window.__HD__.snapshot());
const rs = () => page.evaluate(() => window.__HD__.raceState());

await page.goto(url, { waitUntil: 'load' });
await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'title', null, { timeout: 20000 });
await sleep(500);

// ── Title entry ──────────────────────────────────────────────────────────
const title = await page.evaluate(() => {
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden';
  };
  const trial = Array.from(document.querySelectorAll('.hd-title [data-action="time-trial"]')).find(visible);
  const foot = document.querySelector('.hd-title-foot-right')?.textContent ?? '';
  const meta = document.querySelector('.hd-title-meta')?.textContent ?? '';
  return {
    trial: !!trial,
    label: trial?.textContent?.replace(/\s+/g, ' ').trim() ?? '',
    foot,
    meta: meta.replace(/\s+/g, ' ').trim(),
  };
});
check(
  'title offers TIME TRIAL and v0.8 Horizon Ring copy',
  title.trial &&
    title.label.includes('TIME TRIAL') &&
    title.label.includes('3 LAPS') &&
    title.foot.includes('V0.8') &&
    title.meta.includes('HORIZON RING'),
  JSON.stringify({ label: title.label, foot: title.foot }),
);

await page.locator('.hd-title [data-action="time-trial"]').first().click();
await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'playing', null, { timeout: 8000 });
await page.evaluate(() => window.__HD__.simPause(true));
const start = await page.evaluate(() => {
  // Reset to a deterministic countdown at grid slot 0 (the live loop is paused).
  window.__HD__.raceRestart();
  window.__HD__.hudSync();
  return {
    snap: window.__HD__.snapshot(),
    race: window.__HD__.raceState(),
    circuit: window.__HD__.circuitState(),
    vis: window.__HD__.worldVisibility(),
    map: window.__HD__.mapDebug(),
    mapClass: document.querySelector('.hd-map')?.className ?? '',
    mapLabel: document.querySelector('.hd-map-mode')?.textContent ?? '',
    hud: {
      raceActive: document.querySelector('.hd-race')?.classList.contains('hd-active'),
      raceMode: document.querySelector('.hd-race-mode')?.textContent ?? '',
      raceTrack: document.querySelector('.hd-race-track')?.textContent ?? '',
      lap: document.querySelector('[data-race="lap"]')?.textContent ?? '',
      count: document.querySelector('[data-race="count"]')?.textContent ?? '',
      countShown: document.querySelector('.hd-race-count')?.classList.contains('hd-show') ?? false,
      pips: Array.from(document.querySelectorAll('.hd-race-sectors i')).map((el) =>
        el.classList.contains('hd-current') ? 'c' : el.classList.contains('hd-done') ? 'd' : '-',
      ),
      rootRace: document.querySelector('.hd-root')?.classList.contains('hd-race-active') ?? false,
    },
  };
});
await page.evaluate(() => window.__HD__.simPause(true));
const s0 = start.snap;
const c = start.circuit;
check(
  'Time Trial starts in the isolated closed Horizon Ring world',
  s0.mode === 'playing' &&
    s0.playMode === 'time-trial' &&
    s0.world === 'circuit' &&
    s0.sessionFlags?.worldKind === 'circuit' &&
    s0.sessionFlags?.mode === 'time-trial' &&
    c.active === true &&
    Math.abs(c.length - L) < 0.05 &&
    c.sampleCount === 1369 &&
    c.trackWidth === 14 &&
    c.runoffWidth === 2.5 &&
    c.corridorHalfWidth === 7 &&
    c.wallOffset === 9.5 &&
    c.wallHeight === 0.9 &&
    c.wallColliders === 1370 &&
    c.sectors === 3 &&
    c.gridSlots === 8 &&
    c.cornerSamples > 200 &&
    c.objects > 4 &&
    c.triangles > 10000 &&
    c.triangles < 250000 &&
    Math.abs(s0.timeOfDay - 10.5) < 0.01,
  JSON.stringify({
    world: s0.world,
    length: +c.length.toFixed(2),
    samples: c.sampleCount,
    walls: c.wallColliders,
    corners: c.cornerSamples,
    objects: c.objects,
    triangles: c.triangles,
  }),
);
check(
  'circuit hides the open-world static/endless groups (no ambient traffic or wildlife)',
  start.vis.circuit === true &&
    start.vis.terrain === false &&
    start.vis.roads === false &&
    start.vis.props === false &&
    start.vis.wildlife === false &&
    start.vis.traffic === false &&
    start.vis.endless === false,
  JSON.stringify({ ...start.vis, wildlifeCount: s0.wildlife?.deer, trafficVisible: s0.traffic?.visible }),
);
check(
  'race HUD + closed loop minimap activate with HORIZON RING copy',
  start.hud.raceActive &&
    start.hud.rootRace &&
    start.hud.raceMode === 'TIME TRIAL' &&
    start.hud.raceTrack === 'HORIZON RING' &&
    start.hud.lap === '1/3' &&
    start.map.endless === true &&
    start.map.circuit === true &&
    start.mapClass.includes('is-circuit') &&
    start.mapLabel === 'HORIZON RING',
  JSON.stringify({
    map: { endless: start.map.endless, circuit: start.map.circuit, label: start.mapLabel },
    hud: start.hud,
  }),
);

// ── Loop geometry, grid pose, gates ─────────────────────────────────────
const geo = await page.evaluate((L) => {
  const HD = window.__HD__;
  const outline = HD.circuitOutline();
  const gates = HD.circuitGates();
  const n = outline.length / 2;
  let gapMin = Infinity;
  let gapMax = 0;
  let span = 0;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < n; i++) {
    const x = outline[i * 2];
    const z = outline[i * 2 + 1];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
    const j = (i + 1) % n;
    const d = Math.hypot(outline[j * 2] - x, outline[j * 2 + 1] - z);
    if (i < n - 1) {
      gapMin = Math.min(gapMin, d);
      gapMax = Math.max(gapMax, d);
      span += d;
    } else {
      // Closing segment from the last reduced sample back to s=0 (~8 samples).
      gapMax = Math.max(gapMax, d);
    }
  }
  const snap = HD.snapshot();
  const c = HD.circuitState();
  const p0 = HD.circuitPose(0);
  const p1 = HD.circuitPose(L / 3);
  const p2 = HD.circuitPose((2 * L) / 3);
  const yawWrap = (a, b) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
  const forward = [Math.sin(p0.yaw), Math.cos(p0.yaw)];
  const dx = snap.pos[0] - p0.x;
  const dz = snap.pos[2] - p0.z;
  const behind = -(dx * forward[0] + dz * forward[1]);
  // Track heights: center asphalt, runoff shoulder, grass beyond wall.
  const grid = [0, 3, 6].map((s) => {
    const p = HD.circuitPose(s);
    return { s, ...p };
  });
  return {
    points: n,
    gapMin,
    gapMax,
    span,
    bounds: { minX, maxX, minZ, maxZ },
    stateBounds: c.bounds,
    gates,
    gateCount: gates.length / 2,
    gatesMatch:
      Math.hypot(gates[0] - p0.x, gates[1] - p0.z) < 0.3 &&
      Math.hypot(gates[2] - p1.x, gates[3] - p1.z) < 0.3 &&
      Math.hypot(gates[4] - p2.x, gates[5] - p2.z) < 0.3,
    gateHint: [p0, p1, p2].map((p) => [+p.x.toFixed(1), +p.z.toFixed(1)]),
    start: p0,
    gridDist: Math.hypot(dx, dz),
    gridBehind: behind,
    lapYaw: yawWrap(p0.yaw, p1.yaw),
    heights: [HD.circuitPose(50, 0), HD.circuitPose(50, 8.4), HD.circuitPose(50, 11.2)].map((p) => +p.y.toFixed(3)),
    surface: [0, 7.8, 10.5].map((lat) => {
      const p = HD.circuitPose(50, lat);
      HD.teleport(p.x, p.z, p.yaw);
      return HD.snapshot().surface;
    }),
  };
}, L);
check(
  'loop outline is a continuous closed circuit with correct bounds',
  geo.points >= 150 &&
    geo.gapMin > 3 &&
    geo.gapMax < 20 &&
    Math.abs(geo.span - L) / L < 0.03 &&
    Math.abs(geo.bounds.minX - geo.stateBounds.minX) < 2 &&
    Math.abs(geo.bounds.maxX - geo.stateBounds.maxX) < 2 &&
    Math.abs(geo.bounds.minZ - geo.stateBounds.minZ) < 2 &&
    Math.abs(geo.bounds.maxZ - geo.stateBounds.maxZ) < 2,
  JSON.stringify({
    points: geo.points,
    gap: [+geo.gapMin.toFixed(1), +geo.gapMax.toFixed(1)],
    span: +geo.span.toFixed(1),
    bounds: geo.stateBounds,
  }),
);
check(
  'three sector gates sit at s=0, L/3 and 2L/3 and the car starts on the grid behind the line',
  geo.gateCount === 3 &&
    geo.gatesMatch &&
    geo.gridDist > 7 &&
    geo.gridDist < 12 &&
    geo.gridBehind > 5 &&
    geo.gridBehind < 12 &&
    Math.abs(geo.start.x + 198) < 2 &&
    Math.abs(geo.start.z + 386) < 2,
  JSON.stringify({
    gates: geo.gateHint,
    gridDist: +geo.gridDist.toFixed(2),
    gridBehind: +geo.gridBehind.toFixed(2),
  }),
);
check(
  'track surface/runoff heights step down from asphalt to shoulder to grass',
  geo.heights[0] > geo.heights[1] &&
    geo.heights[1] > geo.heights[2] &&
    Math.abs(geo.heights[0] - 0.06) < 0.01 &&
    Math.abs(geo.heights[1] - 0.03) < 0.02 &&
    geo.surface[0] === 'asphalt' &&
    geo.surface[1] === 'asphalt',
  JSON.stringify({ heights: geo.heights, surface: geo.surface }),
);

// Restore a clean run at the grid after the surface probes.
await page.evaluate(() => window.__HD__.raceRestart());

// ── Barrier wall colliders ───────────────────────────────────────────────
const walls = await page.evaluate(() => {
  const HD = window.__HD__;
  const all = HD.collidersBy({ world: 'circuit', limit: 2000 });
  const left = all.filter((c) => c.id?.startsWith('circuit-wall-l-'));
  const right = all.filter((c) => c.id?.startsWith('circuit-wall-r-'));
  const ids = new Set(all.map((c) => c.id));
  const okShape = all.every(
    (c) =>
      c.shape === 'capsule' &&
      c.kind === 'building' &&
      c.tag === 'wall' &&
      Math.abs(c.radius - 0.18) < 0.001 &&
      Math.abs(c.height - 0.9) < 0.001,
  );
  const chainOk = (list) => {
    let gapMax = 0;
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      const b = list[(i + 1) % list.length];
      gapMax = Math.max(gapMax, Math.hypot(a.bx - b.ax, a.bz - b.az));
    }
    return gapMax;
  };
  const probe = (s, lat) => {
    const p = HD.circuitPose(s, lat);
    const near = HD.collidersBy({ world: 'circuit', kind: 'building', tag: 'wall', near: [p.x, p.z, 3], limit: 10 });
    return near.length;
  };
  return {
    count: all.length,
    left: left.length,
    right: right.length,
    unique: ids.size,
    okShape,
    leftGap: chainOk(left),
    rightGap: chainOk(right),
    nearR: probe(100, 9.5),
    nearL: probe(100, -9.5),
    center: probe(100, 0),
  };
});
check(
  'barrier walls are continuous closed solid collider chains on both sides of the track',
  walls.count === 1370 &&
    walls.left === 685 &&
    walls.right === 685 &&
    walls.unique === 1370 &&
    walls.okShape &&
    walls.leftGap < 0.05 &&
    walls.rightGap < 0.05 &&
    walls.nearR > 0 &&
    walls.nearL > 0 &&
    walls.center === 0,
  JSON.stringify({
    colliders: `${walls.left}L/${walls.right}R`,
    maxGap: +Math.max(walls.leftGap, walls.rightGap).toFixed(4),
    near: [walls.center, walls.nearL, walls.nearR],
  }),
);

// Solid low-restitution wall contact: drive into the right wall, then the left.
const wallHit = await page.evaluate(() => {
  const HD = window.__HD__;
  const runHit = (s, startLat, dir, speed) => {
    HD.clearImpactLog();
    const a = HD.circuitPose(s, startLat);
    const b = HD.circuitPose(s, startLat + dir);
    let nx = b.x - a.x;
    let nz = b.z - a.z;
    const len = Math.hypot(nx, nz) || 1;
    nx /= len;
    nz /= len;
    HD.teleport(a.x, a.z, a.yaw);
    HD.debugSetMotion(nx * speed, nz * speed);
    let maxDist = 0;
    let impactAt = -1;
    let impact = null;
    let afterSpeed = 0;
    let inwardAfter = 0;
    for (let i = 0; i < 55; i++) {
      HD.simStep(0.05, {});
      const sn = HD.snapshot();
      const pr = HD.circuitProject(sn.pos[0], sn.pos[2]);
      maxDist = Math.max(maxDist, pr.distance);
      const log = HD.impactLog();
      if (!impact && log.length > 0) {
        impact = log[0];
        impactAt = i;
        const ph = HD.carPhysics();
        const vx = ph.velocity[0];
        const vz = ph.velocity[1];
        afterSpeed = Math.hypot(vx, vz);
        inwardAfter = Math.max(0, vx * nx + vz * nz);
      }
    }
    return { impact, impactAt, maxDist, afterSpeed, inwardAfter };
  };
  const right = runHit(100, 6.3, 1, 18);
  HD.raceRestart();
  const left = runHit(300, -6.3, -1, 18);
  return { right, left, wallOffset: HD.circuitState().wallOffset };
});
const rightOk =
  wallHit.right.impact &&
  wallHit.right.impact.kind === 'wall' &&
  wallHit.right.impact.colliderId?.startsWith('circuit-wall-r-') &&
  wallHit.right.impact.closingSpeed > 8 &&
  wallHit.right.maxDist < wallHit.wallOffset;
const leftOk =
  wallHit.left.impact &&
  wallHit.left.impact.kind === 'wall' &&
  wallHit.left.impact.colliderId?.startsWith('circuit-wall-l-') &&
  wallHit.left.impact.closingSpeed > 8 &&
  wallHit.left.maxDist < wallHit.wallOffset;
check(
  'barrier walls are solid and low-restitution on both sides (no tunnelling or rebound)',
  !!rightOk &&
    !!leftOk &&
    wallHit.right.afterSpeed < wallHit.right.impact.closingSpeed * 0.35 &&
    wallHit.left.afterSpeed < wallHit.left.impact.closingSpeed * 0.35 &&
    wallHit.right.inwardAfter < wallHit.right.impact.closingSpeed * 0.15 &&
    wallHit.left.inwardAfter < wallHit.left.impact.closingSpeed * 0.15,
  JSON.stringify({
    right: {
      kind: wallHit.right.impact?.kind,
      id: wallHit.right.impact?.colliderId,
      closing: +(wallHit.right.impact?.closingSpeed ?? 0).toFixed(1),
      after: +wallHit.right.afterSpeed.toFixed(1),
      inward: +wallHit.right.inwardAfter.toFixed(2),
      maxDist: +wallHit.right.maxDist.toFixed(2),
      hp: +(wallHit.right.impact?.hpLoss ?? 0).toFixed(1),
    },
    left: {
      kind: wallHit.left.impact?.kind,
      id: wallHit.left.impact?.colliderId,
      closing: +(wallHit.left.impact?.closingSpeed ?? 0).toFixed(1),
      after: +wallHit.left.afterSpeed.toFixed(1),
      maxDist: +wallHit.left.maxDist.toFixed(2),
    },
  }),
);

// ── Countdown lock + transition to green ─────────────────────────────────
const countdown = await page.evaluate(() => {
  const HD = window.__HD__;
  HD.raceRestart();
  HD.hudSync();
  const before = HD.snapshot();
  const beforeRace = HD.raceState();
  const pipsBefore = Array.from(document.querySelectorAll('.hd-race-sectors i')).map((el) =>
    el.classList.contains('hd-current') ? 'c' : el.classList.contains('hd-done') ? 'd' : '-',
  );
  for (let i = 0; i < 22; i++) HD.simStep(0.05, { throttle: 1, steer: 0.5 });
  const mid = HD.snapshot();
  const midRace = HD.raceState();
  HD.hudSync();
  const midUi = {
    count: document.querySelector('[data-race="count"]')?.textContent ?? '',
    countShown: document.querySelector('.hd-race-count')?.classList.contains('hd-show') ?? false,
    locked: document.querySelector('.hd-root')?.classList.contains('hd-race-active') ?? false,
  };
  let steps = 0;
  while (HD.raceState().phase === 'countdown' && steps < 120) {
    HD.simStep(0.05, { throttle: 1 });
    steps++;
  }
  const goRace = HD.raceState();
  HD.hudSync();
  const goUi = {
    count: document.querySelector('[data-race="count"]')?.textContent ?? '',
    countShown: document.querySelector('.hd-race-count')?.classList.contains('hd-show') ?? false,
    go: document.querySelector('.hd-race-count')?.classList.contains('hd-go') ?? false,
    pips: Array.from(document.querySelectorAll('.hd-race-sectors i')).map((el) =>
      el.classList.contains('hd-current') ? 'c' : el.classList.contains('hd-done') ? 'd' : '-',
    ),
  };
  const goSnap = HD.snapshot();
  const goCircuit = HD.circuitState();
  return {
    before: { phase: beforeRace.phase, cd: beforeRace.countdown, locked: beforeRace.controlsLocked, pos: before.pos, hp: before.hp, lamps: before.circuit.lamps },
    mid: { phase: midRace.phase, cd: midRace.countdown, locked: midRace.controlsLocked, speed: mid.speedKph, pos: mid.pos, lamps: mid.circuit.lamps },
    midUi,
    pipsBefore,
    go: { phase: goRace.phase, cd: goRace.countdown, locked: goRace.controlsLocked, time: goRace.raceTime, lamps: goCircuit.lamps, speed: goSnap.speedKph },
    goUi,
    steps,
  };
});
check(
  'grid countdown locks controls until GO and lights the gantry red then green',
  countdown.before.phase === 'countdown' &&
    countdown.before.cd > 3.9 &&
    countdown.before.locked === true &&
    countdown.before.lamps.red === 5 &&
    countdown.before.lamps.green === false &&
    countdown.mid.phase === 'countdown' &&
    countdown.mid.cd > 2.8 &&
    countdown.mid.cd < 3.2 &&
    countdown.mid.locked === true &&
    countdown.mid.speed === 0 &&
    Math.hypot(countdown.mid.pos[0] - countdown.before.pos[0], countdown.mid.pos[2] - countdown.before.pos[2]) < 0.05 &&
    countdown.pipsBefore.join('') === 'c--' &&
    countdown.midUi.count === '3' &&
    countdown.midUi.countShown &&
    countdown.go.phase === 'racing' &&
    countdown.go.cd === 0 &&
    countdown.go.locked === false &&
    countdown.go.lamps.red === 0 &&
    countdown.go.lamps.green === true &&
    countdown.go.speed > 0 &&
    countdown.go.speed < 5 &&
    countdown.goUi.count === 'GO' &&
    countdown.goUi.countShown &&
    countdown.goUi.go &&
    countdown.goUi.pips.join('') === 'c--',
  JSON.stringify({
    before: `${countdown.before.phase}/${countdown.before.cd}/R${countdown.before.lamps.red}/${countdown.before.locked}`,
    mid: `${countdown.mid.phase}/${countdown.mid.cd}/${countdown.midUi.count}/${countdown.mid.locked}/${countdown.mid.speed}`,
    go: `${countdown.go.phase}/R${countdown.go.lamps.red}/G${countdown.go.lamps.green}/${countdown.goUi.count}/${countdown.go.locked}/${countdown.go.speed}`,
    pips: `${countdown.pipsBefore.join('')}>${countdown.goUi.pips.join('')}`,
    steps: countdown.steps,
  }),
);

// ── Shared drive helper injected per evaluate ────────────────────────────
const DRIVE_HELPER = `
  (() => {
  const HD = window.__HD__;
  const L = ${L};
  const modL = (s) => ((s % L) + L) % L;
  const drive = (fromAbs, toAbs, dt, stepM = 16) => {
    const n = Math.max(1, Math.ceil(Math.abs(toAbs - fromAbs) / stepM));
    const dir = toAbs >= fromAbs ? 1 : -1;
    for (let i = 1; i <= n; i++) {
      const abs = fromAbs + ((toAbs - fromAbs) * i) / n;
      const p = HD.circuitPose(modL(abs), 0);
      HD.teleport(p.x, p.z, p.yaw);
      HD.simStep(dt, { throttle: 0.25 });
    }
    return toAbs;
  };
  const skipCountdown = () => {
    let guard = 0;
    while (HD.raceState().phase === 'countdown' && guard++ < 120) HD.simStep(0.05, {});
  };
  const pipState = () => Array.from(document.querySelectorAll('.hd-race-sectors i')).map((el) =>
    el.classList.contains('hd-current') ? 'c' : el.classList.contains('hd-done') ? 'd' : '-',
  );
  return { HD, L, modL, drive, skipCountdown, pipState };
  })()
`;

// ── Shortcut / teleport rejection ────────────────────────────────────────
const shortcuts = await page.evaluate((helper) => {
  const { HD, L, drive, skipCountdown, pipState } = eval(helper);
  // 1) Implausible jump: teleport from the start straight to past sector 2.
  HD.raceRestart();
  skipCountdown();
  let abs = drive(L - 9, L + 11, 0.04);
  const beforeJump = HD.raceState();
  const target = HD.circuitPose((2 * L) / 3 + 100, 0);
  HD.teleport(target.x, target.z, target.yaw);
  HD.simStep(0.04, {});
  const afterJump = HD.raceState();
  const distAfter = afterJump.distance;

  // 2) Infield/backtrack shortcut: after starting, reverse along the grid
  //    straight and cross the finish line without passing sector gates 1/2.
  HD.raceRestart();
  skipCountdown();
  abs = drive(L - 9, L + 120, 0.04);
  abs = drive(abs, L + 4, 0.04); // backwards along the straight
  abs = drive(abs, L + 300, 0.04); // forward across start/finish again
  const afterShortcut = HD.raceState();
  HD.hudSync();
  const uiAfterShortcut = {
    lap: document.querySelector('[data-race="lap"]')?.textContent ?? '',
    pips: pipState(),
  };

  // 3) Real Level 1: cross start forward, teleport forward > 34 m to next gate.
  HD.raceRestart();
  skipCountdown();
  abs = drive(L - 9, L + 40, 0.04);
  const p = HD.circuitPose(L + 900, 0);
  HD.teleport(p.x, p.z, p.yaw);
  HD.simStep(0.04, {});
  const afterGateSkip = HD.raceState();
  return {
    beforeJump,
    afterJump,
    distAfter,
    afterShortcut,
    uiAfterShortcut,
    afterGateSkip,
  };
}, DRIVE_HELPER);
check(
  'implausible progress jumps are rejected without advancing gates or laps',
  shortcuts.beforeJump.started === true &&
    shortcuts.beforeJump.lap === 1 &&
    shortcuts.afterJump.rejectedSteps === 1 &&
    shortcuts.afterJump.events.invalid === 1 &&
    shortcuts.afterJump.events.last === 'invalid' &&
    shortcuts.afterJump.lap === 1 &&
    shortcuts.afterJump.lastLap === null &&
    Math.abs(shortcuts.afterJump.distance - shortcuts.beforeJump.distance) < 0.2,
  JSON.stringify({
    rejected: shortcuts.afterJump.rejectedSteps,
    last: shortcuts.afterJump.events.last,
    distance: [shortcuts.beforeJump.distance, shortcuts.afterJump.distance],
  }),
);
check(
  'crossing the finish without the sector gates does not count a lap',
  shortcuts.afterShortcut.started === true &&
    shortcuts.afterShortcut.lap === 1 &&
    shortcuts.afterShortcut.finished === false &&
    shortcuts.afterShortcut.lastLap === null &&
    shortcuts.afterShortcut.events.lap === 0 &&
    shortcuts.afterShortcut.events.finish === 0 &&
    shortcuts.afterShortcut.events.sector === 0 &&
    shortcuts.uiAfterShortcut.lap === '1/3' &&
    shortcuts.uiAfterShortcut.pips.join('') === 'c--',
  JSON.stringify({
    lap: shortcuts.afterShortcut.lap,
    events: shortcuts.afterShortcut.events,
    pips: shortcuts.uiAfterShortcut.pips.join(''),
  }),
);
check(
  'teleporting past a sector gate is rejected as an invalid step',
  shortcuts.afterGateSkip.rejectedSteps === 1 &&
    shortcuts.afterGateSkip.events.invalid === 1 &&
    shortcuts.afterGateSkip.events.sector === 0 &&
    shortcuts.afterGateSkip.lap === 1 &&
    shortcuts.afterGateSkip.finished === false,
  JSON.stringify({ rejected: shortcuts.afterGateSkip.rejectedSteps, events: shortcuts.afterGateSkip.events }),
);

// ── Wrong-way detection + warning ────────────────────────────────────────
const wrongWay = await page.evaluate((helper) => {
  const { HD, L, drive, skipCountdown, pipState } = eval(helper);
  HD.raceRestart();
  skipCountdown();
  drive(L - 9, L + 180, 0.04);
  const p = HD.circuitPose(180, 0);
  for (let i = 0; i < 15; i++) {
    HD.teleport(p.x, p.z, p.yaw + Math.PI);
    HD.simStep(0.05, {});
  }
  const half = HD.raceState();
  for (let i = 0; i < 18; i++) {
    HD.teleport(p.x, p.z, p.yaw + Math.PI);
    HD.simStep(0.05, {});
  }
  HD.hudSync();
  const on = HD.raceState();
  const warnOn = document.querySelector('.hd-race-wrong')?.classList.contains('hd-show') ?? false;
  HD.teleport(p.x, p.z, p.yaw);
  HD.simStep(0.05, {});
  HD.hudSync();
  const off = HD.raceState();
  const warnOff = document.querySelector('.hd-race-wrong')?.classList.contains('hd-show') ?? false;
  return { half: half.wrongWay, on: on.wrongWay, warnOn, off: off.wrongWay, warnOff };
}, DRIVE_HELPER);
check(
  'wrong-way heading is detected after the grace window and clears on recovery',
  wrongWay.half === false &&
    wrongWay.on === true &&
    wrongWay.warnOn === true &&
    wrongWay.off === false &&
    wrongWay.warnOff === false,
  JSON.stringify(wrongWay),
);

// ── Full 3-lap Time Trial: gates, sectors, lap times, finish, persistence ─
const fullRun = await page.evaluate((helper) => {
  const { HD, L, drive, skipCountdown, pipState } = eval(helper);
  HD.raceRestart();
  skipCountdown();
  let abs = drive(L - 9, L + 11, 0.04);
  const crossedStart = HD.raceState();
  HD.hudSync();
  const uiStart = { lap: document.querySelector('[data-race="lap"]')?.textContent, pips: pipState() };

  // Sector 1 gate (L/3).
  abs = drive(abs, L + L / 3 + 8, 0.04);
  const gate1 = HD.raceState();
  HD.hudSync();
  const uiGate1 = { pips: pipState() };

  // Sector 2 gate (2L/3).
  abs = drive(abs, L + (2 * L) / 3 + 8, 0.04);
  const gate2 = HD.raceState();
  HD.hudSync();
  const uiGate2 = { pips: pipState() };

  // Finish of lap 1.
  abs = drive(abs, 2 * L + 10, 0.04);
  const lap1 = HD.raceState();
  HD.hudSync();
  const uiLap1 = {
    lap: document.querySelector('[data-race="lap"]')?.textContent,
    last: document.querySelector('[data-race="last"]')?.textContent,
    best: document.querySelector('[data-race="best"]')?.textContent,
    record: document.querySelector('[data-race="record"]')?.textContent,
    pips: pipState(),
    stored: JSON.parse(localStorage.getItem('horizon-drive.circuit.v1') ?? 'null'),
  };

  // Laps 2 and 3.
  abs = drive(abs, 3 * L + 10, 0.04);
  const lap2 = HD.raceState();
  abs = drive(abs, 4 * L + 10, 0.04);
  const finished = HD.raceState();
  HD.hudSync();
  const uiFinish = {
    finishShown: document.querySelector('.hd-race-finish')?.classList.contains('hd-show') ?? false,
    finishText: (document.querySelector('.hd-race-finish')?.textContent ?? '').replace(/\s+/g, ' ').trim(),
    lap: document.querySelector('[data-race="lap"]')?.textContent,
    last: document.querySelector('[data-race="last"]')?.textContent,
    best: document.querySelector('[data-race="best"]')?.textContent,
    total: document.querySelector('[data-race="total"]')?.textContent,
    finishTotal: document.querySelector('[data-race="finish-total"]')?.textContent,
    finishBest: document.querySelector('[data-race="finish-best"]')?.textContent,
    finishNote: document.querySelector('[data-race="finish-note"]')?.textContent,
    pips: pipState(),
  };
  const snapFin = HD.snapshot();
  return {
    crossedStart,
    uiStart,
    gate1,
    uiGate1,
    gate2,
    uiGate2,
    lap1,
    uiLap1,
    lap2,
    finished,
    uiFinish,
    snapFin: {
      mode: snapFin.mode,
      playMode: snapFin.playMode,
      world: snapFin.world,
      controlsLocked: snapFin.controlsLocked,
      won: snapFin.gameOver,
    },
    stored: JSON.parse(localStorage.getItem('horizon-drive.circuit.v1') ?? 'null'),
  };
}, DRIVE_HELPER);
check(
  'crossing the start line from the grid starts lap 1 and sector 1',
  fullRun.crossedStart.started === true &&
    fullRun.crossedStart.lap === 1 &&
    fullRun.crossedStart.sector === 0 &&
    fullRun.crossedStart.events.last === 'start' &&
    fullRun.crossedStart.events.sector === 0 &&
    fullRun.crossedStart.events.lap === 0 &&
    fullRun.uiStart.lap === '1/3' &&
    fullRun.uiStart.pips.join('') === 'c--',
  JSON.stringify({
    started: fullRun.crossedStart.started,
    last: fullRun.crossedStart.events.last,
    pips: fullRun.uiStart.pips.join(''),
  }),
);
check(
  'sector gates advance in order and update the HUD sector pips',
  fullRun.gate1.events.sector === 1 &&
    fullRun.gate1.events.last === 'sector' &&
    fullRun.gate1.sector === 1 &&
    fullRun.gate1.lap === 1 &&
    fullRun.uiGate1.pips.join('') === 'dc-' &&
    fullRun.gate2.events.sector === 2 &&
    fullRun.gate2.events.last === 'sector' &&
    fullRun.gate2.sector === 2 &&
    fullRun.gate2.lap === 1 &&
    fullRun.uiGate2.pips.join('') === 'ddc',
  JSON.stringify({
    gate1: fullRun.uiGate1.pips.join(''),
    gate2: fullRun.uiGate2.pips.join(''),
    sectorEvents: fullRun.gate2.events.sector,
  }),
);
check(
  'lap 1 completes at the finish line and records best lap in state, HUD and storage',
  fullRun.lap1.lap === 2 &&
    fullRun.lap1.finished === false &&
    fullRun.lap1.events.lap === 1 &&
    fullRun.lap1.events.last === 'lap' &&
    fullRun.lap1.lastLap > 1 &&
    Math.abs(fullRun.lap1.bestLap - fullRun.lap1.lastLap) < 0.01 &&
    fullRun.lap1.newBestLap === true &&
    fullRun.lap1.newBestTotal === false &&
    fullRun.lap1.records.bestLap === fullRun.lap1.bestLap &&
    fullRun.lap1.records.bestTotal === null &&
    fullRun.uiLap1.lap === '2/3' &&
    fullRun.uiLap1.pips.join('') === 'c--' &&
    fullRun.uiLap1.stored &&
    Math.abs(fullRun.uiLap1.stored.bestLap - fullRun.lap1.bestLap) < 0.02 &&
    fullRun.uiLap1.stored.bestTotal === null,
  JSON.stringify({
    lap: fullRun.lap1.lap,
    lastLap: fullRun.lap1.lastLap,
    bestLap: fullRun.lap1.bestLap,
    records: fullRun.lap1.records,
    stored: fullRun.uiLap1.stored,
    pips: fullRun.uiLap1.pips.join(''),
  }),
);
const run3LapsValid =
  fullRun.lap2.lap === 3 &&
  fullRun.lap2.finished === false &&
  fullRun.lap2.events.lap === 2 &&
  fullRun.lap2.lastLap > 1 &&
  fullRun.lap2.bestLap <= fullRun.lap1.bestLap + 1e-6 &&
  fullRun.finished.phase === 'finished' &&
  fullRun.finished.finished === true &&
  fullRun.finished.started === true &&
  fullRun.finished.lap === 3 &&
  fullRun.finished.lapTimes.length === 3 &&
  fullRun.finished.events.lap === 3 &&
  fullRun.finished.events.finish === 1 &&
  fullRun.finished.events.sector === 6 &&
  fullRun.finished.finishTime > 4 &&
  fullRun.finished.newBestTotal === true &&
  Math.abs(fullRun.finished.bestLap - Math.min(...fullRun.finished.lapTimes)) < 0.01 &&
  Math.abs(fullRun.finished.records.bestTotal - fullRun.finished.finishTime) < 0.01 &&
  Math.abs(fullRun.finished.records.bestLap - fullRun.finished.bestLap) < 0.01 &&
  fullRun.snapFin.mode === 'playing' &&
  fullRun.snapFin.playMode === 'time-trial' &&
  fullRun.snapFin.world === 'circuit' &&
  fullRun.snapFin.controlsLocked === true &&
  fullRun.snapFin.won === false &&
  fullRun.uiFinish.finishShown &&
  fullRun.uiFinish.finishText.includes('FINISHED') &&
  fullRun.uiFinish.finishText.includes('TOTAL TIME') &&
  fullRun.uiFinish.finishText.includes('BEST LAP') &&
  fullRun.uiFinish.finishNote.includes('NEW BEST TOTAL') &&
  fullRun.uiFinish.lap === '3/3' &&
  fullRun.uiFinish.pips.join('') === 'c--' &&
  fullRun.stored &&
  Math.abs(fullRun.stored.bestLap - fullRun.finished.bestLap) < 0.02 &&
  Math.abs(fullRun.stored.bestTotal - fullRun.finished.finishTime) < 0.02;
check(
  '3-lap Time Trial finishes in order, records best total/lap and shows the finish card',
  run3LapsValid,
  JSON.stringify({
    phase: fullRun.finished.phase,
    lapTimes: fullRun.finished.lapTimes,
    finishTime: fullRun.finished.finishTime,
    bestLap: fullRun.finished.bestLap,
    records: fullRun.finished.records,
    stored: fullRun.stored,
    events: fullRun.finished.events,
    finishShown: fullRun.uiFinish.finishShown,
    finishNote: fullRun.uiFinish.finishNote,
  }),
);

// ── R restarts a finished run from the grid, keeping records ─────────────
const beforeR = await snap();
await page.keyboard.press('r');
await sleep(120);
const afterR = await page.evaluate(() => {
  window.__HD__.simPause(true);
  return { snap: window.__HD__.snapshot(), race: window.__HD__.raceState() };
});
check(
  'keyboard R restarts the Time Trial run from the grid with a fresh car and saved records',
  afterR.snap.mode === 'playing' &&
    afterR.race.phase === 'countdown' &&
    afterR.race.countdown > 3 &&
    afterR.race.controlsLocked === true &&
    afterR.race.started === false &&
    afterR.race.lap === 1 &&
    afterR.race.finished === false &&
    afterR.snap.hp === afterR.snap.maxHp &&
    afterR.snap.world === 'circuit' &&
    afterR.race.records.bestLap === fullRun.finished.records.bestLap &&
    afterR.race.records.bestTotal === fullRun.finished.records.bestTotal &&
    Math.hypot(afterR.snap.pos[0] - beforeR.pos[0], afterR.snap.pos[2] - beforeR.pos[2]) > 5,
  JSON.stringify({
    before: `${beforeR.mode}/${beforeR.race?.phase ?? 'fin'}`,
    after: `${afterR.race.phase}/${afterR.race.countdown}/${afterR.race.controlsLocked}/${afterR.snap.hp}`,
    records: afterR.race.records,
  }),
);

// ── Reload restores saved Time Trial records ─────────────────────────────
const savedBeforeReload = fullRun.stored;
await page.reload({ waitUntil: 'load' });
await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'title', null, { timeout: 20000 });
await sleep(500);
const afterReload = await page.evaluate(() => {
  window.__HD__.simPause(true);
  window.__HD__.timeTrialStart();
  window.__HD__.raceRestart();
  const r = window.__HD__.raceState();
  return { records: r.records, phase: r.phase, stored: JSON.parse(localStorage.getItem('horizon-drive.circuit.v1') ?? 'null') };
});
check(
  'best lap and best total survive a page reload from horizon-drive.circuit.v1',
  afterReload.records.bestLap !== null &&
    afterReload.records.bestTotal !== null &&
    savedBeforeReload &&
    Math.abs(afterReload.records.bestLap - savedBeforeReload.bestLap) < 0.02 &&
    Math.abs(afterReload.records.bestTotal - savedBeforeReload.bestTotal) < 0.02,
  JSON.stringify({ records: afterReload.records, stored: afterReload.stored }),
);

// ── Faster 3-lap run updates both records (newBest flags) ────────────────
const fasterRun = await page.evaluate((helper) => {
  const { HD, L, drive, skipCountdown, pipState } = eval(helper);
  HD.raceRestart();
  skipCountdown();
  // Half the dt per step = half the race clock for the same validated distance.
  let abs = drive(L - 9, L + 11, 0.02);
  abs = drive(abs, L + L / 3 + 8, 0.02);
  abs = drive(abs, L + (2 * L) / 3 + 8, 0.02);
  abs = drive(abs, 2 * L + 10, 0.02);
  abs = drive(abs, 3 * L + 10, 0.02);
  abs = drive(abs, 4 * L + 10, 0.02);
  const r = HD.raceState();
  return { r, stored: JSON.parse(localStorage.getItem('horizon-drive.circuit.v1') ?? 'null') };
}, DRIVE_HELPER);
check(
  'a faster run lowers both saved records and flags NEW BEST LAP/TOTAL',
  fasterRun.r.phase === 'finished' &&
    fasterRun.r.finished === true &&
    fasterRun.r.newBestLap === true &&
    fasterRun.r.newBestTotal === true &&
    fasterRun.r.finishTime < savedBeforeReload.bestTotal - 1 &&
    fasterRun.r.bestLap < savedBeforeReload.bestLap - 0.1 &&
    fasterRun.r.records.bestTotal === fasterRun.r.finishTime &&
    fasterRun.r.records.bestLap === fasterRun.r.bestLap &&
    fasterRun.stored &&
    Math.abs(fasterRun.stored.bestTotal - fasterRun.r.finishTime) < 0.02 &&
    Math.abs(fasterRun.stored.bestLap - fasterRun.r.bestLap) < 0.02,
  JSON.stringify({
    old: savedBeforeReload,
    records: fasterRun.r.records,
    finishTime: fasterRun.r.finishTime,
    flags: [fasterRun.r.newBestLap, fasterRun.r.newBestTotal],
  }),
);

// ── Wreck -> GAME OVER slow-mo -> Game Over -> restart Time Trial ───────────
const wreck = await page.evaluate((helper) => {
  const { HD, L, drive, skipCountdown, pipState } = eval(helper);
  HD.raceRestart();
  skipCountdown();
  drive(L - 9, L + 80, 0.04);
  const before = HD.raceState();
  HD.setHp(0);
  const snap = HD.snapshot();
  const root = document.querySelector('[data-wasted-root]');
  const title = document.querySelector('[data-wasted="title"]');
  const go = document.querySelector('.hd-gameover');
  const menu = document.querySelector('.hd-menu');
  const hud = document.querySelector('.hd-root');
  const cs = root ? getComputedStyle(root) : null;
  const titleCs = title ? getComputedStyle(title) : null;
  const ui = {
    wastedActive: !!root && root.classList.contains('hd-active'),
    wastedVisible:
      !!root &&
      !!cs &&
      root.classList.contains('hd-active') &&
      cs.display !== 'none' &&
      cs.visibility !== 'hidden',
    wastedTitle: title?.textContent?.trim() ?? '',
    wastedCause: document.querySelector('[data-wasted="cause"]')?.textContent?.trim() ?? '',
    wastedVehicle: document.querySelector('[data-wasted="vehicle"]')?.textContent?.trim() ?? '',
    wastedButtons: root ? root.querySelectorAll('button, a, input, [tabindex]').length : -1,
    wastedPointer: cs?.pointerEvents ?? '',
    active: !!go && go.classList.contains('hd-active'),
    menuOpen: !!menu && menu.classList.contains('hd-open'),
    hudVisible: !!hud && hud.classList.contains('visible'),
    modeLabel: document.querySelector('[data-go="run-mode"]')?.textContent ?? '',
    restartSub: document.querySelector('[data-go="restart-sub"]')?.textContent ?? '',
    cause: document.querySelector('[data-go="cause"]')?.textContent ?? '',
  };
  return { before, snap, ui };
}, DRIVE_HELPER);
check(
  'wrecking in Time Trial starts the GAME OVER slow-motion cue before Game Over',
  wreck.before.started === true &&
    wreck.snap.mode === 'wasted' &&
    wreck.snap.gameOver === false &&
    wreck.snap.sessionFlags?.wasted === true &&
    wreck.snap.sessionFlags?.gameOver === false &&
    wreck.snap.wasted?.active === true &&
    wreck.snap.wasted?.overlayVisible === true &&
    wreck.snap.controlsLocked === true &&
    wreck.snap.playMode === 'time-trial' &&
    wreck.snap.gameOverSummary?.runMode === 'time-trial' &&
    wreck.snap.gameOverSummary?.vehicleId === wreck.snap.vehicleId &&
    wreck.snap.circuit.active === true &&
    wreck.ui.wastedActive &&
    wreck.ui.wastedVisible &&
    wreck.ui.wastedTitle === 'GAME OVER' &&
    wreck.ui.wastedCause === 'CHASSIS FAILURE' &&
    wreck.ui.wastedVehicle === 'HORIZON GT' &&
    wreck.ui.wastedButtons === 0 &&
    wreck.ui.wastedPointer === 'none' &&
    wreck.ui.active === false &&
    wreck.ui.menuOpen === false &&
    wreck.ui.hudVisible === false,
  JSON.stringify(wreck.ui),
);
// The deterministic QA clock is paused; resume it so the real-time cue ends.
await page.evaluate(() => window.__HD__.simPause(false));
await page.waitForFunction(
  () =>
    window.__HD__?.snapshot().mode === 'gameover' &&
    window.__HD__.snapshot().wasted?.active === false,
  null,
  { timeout: 15000 },
);
await sleep(220);
const gameOver = await page.evaluate(() => {
  const snap = window.__HD__.snapshot();
  const go = document.querySelector('.hd-gameover');
  const root = document.querySelector('[data-wasted-root]');
  const title = document.querySelector('[data-wasted="title"]');
  const cs = root ? getComputedStyle(root) : null;
  const titleCs = title ? getComputedStyle(title) : null;
  return {
    snap,
    ui: {
      active: !!go && go.classList.contains('hd-active'),
      overlayGone:
        !root ||
        !root.classList.contains('hd-active') ||
        !cs ||
        cs.visibility === 'hidden' ||
        parseFloat(cs.opacity) === 0,
      titleHidden:
        !title || !titleCs || titleCs.visibility === 'hidden' || parseFloat(titleCs.opacity) === 0,
      modeLabel: document.querySelector('[data-go="run-mode"]')?.textContent ?? '',
      restartSub: document.querySelector('[data-go="restart-sub"]')?.textContent ?? '',
      cause: document.querySelector('[data-go="cause"]')?.textContent ?? '',
      menuOpen: !!document.querySelector('.hd-menu')?.classList.contains('hd-open'),
    },
  };
});
check(
  'wrecking in Time Trial opens Game Over with Time Trial mode/restart copy',
  gameOver.snap.mode === 'gameover' &&
    gameOver.snap.gameOver === true &&
    gameOver.snap.playMode === 'time-trial' &&
    gameOver.snap.gameOverSummary?.runMode === 'time-trial' &&
    gameOver.snap.gameOverSummary?.vehicleId === gameOver.snap.vehicleId &&
    gameOver.snap.circuit.active === true &&
    gameOver.snap.wasted?.overlayVisible === false &&
    gameOver.snap.sessionFlags?.gameOver === true &&
    gameOver.ui.active &&
    gameOver.ui.overlayGone &&
    gameOver.ui.titleHidden &&
    gameOver.ui.menuOpen &&
    gameOver.ui.modeLabel === 'HORIZON RING TIME TRIAL' &&
    gameOver.ui.restartSub.includes('RESTART TIME TRIAL') &&
    gameOver.ui.restartSub.includes('FRESH CAR'),
  JSON.stringify(gameOver.ui),
);
await page.locator('.hd-gameover.hd-active [data-action="gameover-restart"]').click();
await page.waitForFunction(() => window.__HD__.snapshot().mode === 'playing', null, { timeout: 8000 });
await sleep(150);
await page.evaluate(() => window.__HD__.simPause(true));
const afterWreckRestart = await page.evaluate(() => ({ snap: window.__HD__.snapshot(), race: window.__HD__.raceState() }));
check(
  'Game Over restart starts a fresh Time Trial on the grid at full HP',
  afterWreckRestart.snap.mode === 'playing' &&
    afterWreckRestart.snap.world === 'circuit' &&
    afterWreckRestart.snap.playMode === 'time-trial' &&
    afterWreckRestart.race.phase === 'countdown' &&
    afterWreckRestart.race.started === false &&
    afterWreckRestart.snap.hp === afterWreckRestart.snap.maxHp &&
    afterWreckRestart.snap.wrecked === false,
  JSON.stringify({
    mode: afterWreckRestart.snap.mode,
    phase: afterWreckRestart.race.phase,
    hp: afterWreckRestart.snap.hp,
    world: afterWreckRestart.snap.world,
  }),
);

// ── Pause menu in Time Trial + Save & Quit restores static world ─────────
await page.keyboard.press('Escape');
await page.waitForSelector('.hd-pause.hd-active', { timeout: 5000 });
await sleep(300);
const pauseUi = await page.evaluate(() => {
  const vis = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden';
  };
  return {
    mode: window.__HD__.snapshot().mode,
    trialBtn: vis(document.querySelector('.hd-pause [data-action="time-trial"]')),
    endlessBtn: vis(document.querySelector('.hd-pause [data-action="endless"]')),
    restartSub: document.querySelector('[data-pause="restart-sub"]')?.textContent ?? '',
    pauseRestartLabel: document.querySelector('.hd-pause [data-action="restart"]')?.textContent?.replace(/\s+/g, ' ').trim() ?? '',
  };
});
check(
  'pause menu adapts to Time Trial (own restart, no duplicate Time Trial entry)',
  pauseUi.mode === 'paused' &&
    pauseUi.trialBtn === false &&
    pauseUi.restartSub.includes('RESTART TIME TRIAL') &&
    pauseUi.pauseRestartLabel.includes('RESTART DRIVE'),
  JSON.stringify(pauseUi),
);
await page.locator('.hd-pause.hd-active [data-action="quit"]').first().click();
await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'title', null, { timeout: 8000 });
await sleep(450);
const backTitle = await page.evaluate(() => ({
  snap: window.__HD__.snapshot(),
  vis: window.__HD__.worldVisibility(),
  map: window.__HD__.mapDebug(),
  mapClass: document.querySelector('.hd-map')?.className ?? '',
  hudVisible: document.querySelector('.hd-root')?.classList.contains('visible') ?? false,
  continueVisible: !!Array.from(document.querySelectorAll('.hd-title.hd-active [data-action="continue"]')).find((el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }),
  saveRaw: localStorage.getItem('horizon-drive.save.v2'),
}));
const saveParsed = backTitle.saveRaw ? JSON.parse(backTitle.saveRaw) : null;
check(
  'saving and quitting from Time Trial exits the circuit and restores the static world',
  backTitle.snap.mode === 'title' &&
    backTitle.snap.world === 'static' &&
    backTitle.snap.circuit.active === false &&
    backTitle.snap.endless.active === false &&
    backTitle.vis.circuit === false &&
    backTitle.vis.terrain === true &&
    backTitle.vis.roads === true &&
    backTitle.vis.props === true &&
    backTitle.vis.wildlife === true &&
    backTitle.vis.traffic === true &&
    backTitle.vis.endless === false &&
    backTitle.map.circuit === false &&
    backTitle.map.endless === false &&
    !backTitle.mapClass.includes('is-circuit') &&
    backTitle.hudVisible === false &&
    backTitle.continueVisible &&
    saveParsed &&
    !saveParsed.endless &&
    saveParsed.player &&
    Array.isArray(saveParsed.player.position),
  JSON.stringify({
    world: backTitle.snap.world,
    vis: backTitle.vis,
    map: { endless: backTitle.map.endless, circuit: backTitle.map.circuit },
    saveStatic: saveParsed ? !saveParsed.endless : null,
    continueVisible: backTitle.continueVisible,
  }),
);

// Continue lands in the static world (never back inside the closed circuit).
await page.locator('.hd-title.hd-active [data-action="continue"]').click();
await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'playing', null, { timeout: 8000 });
await sleep(250);
const continued = await page.evaluate(() => ({
  snap: window.__HD__.snapshot(),
  vis: window.__HD__.worldVisibility(),
}));
check(
  'Continue resumes in the static coast world after a Time Trial save',
  continued.snap.mode === 'playing' &&
    continued.snap.world === 'static' &&
    continued.snap.circuit.active === false &&
    continued.snap.endless.active === false &&
    continued.vis.circuit === false &&
    continued.vis.terrain === true &&
    continued.vis.roads === true,
  JSON.stringify({
    world: continued.snap.world,
    playMode: continued.snap.playMode,
    vis: continued.vis,
  }),
);

// circuitExit facade (playing) also restores the static world and HUD.
const exitHook = await page.evaluate(() => {
  const HD = window.__HD__;
  const s = HD.timeTrialStart();
  HD.simPause(true);
  HD.hudSync();
  const inCircuit = { world: HD.snapshot().world, race: s.phase, hud: document.querySelector('.hd-race')?.classList.contains('hd-active') };
  const res = HD.circuitExit();
  HD.hudSync();
  const snap = HD.snapshot();
  return {
    inCircuit,
    res,
    snap: { mode: snap.mode, world: snap.world, playMode: snap.playMode },
    race: HD.raceState().phase,
    vis: HD.worldVisibility(),
    map: HD.mapDebug(),
    hudRace: document.querySelector('.hd-race')?.classList.contains('hd-active') ?? false,
  };
});
check(
  'circuitExit restores the static world, clears the race HUD and stops the session',
  exitHook.inCircuit.world === 'circuit' &&
    exitHook.inCircuit.hud === true &&
    exitHook.res.world === 'static' &&
    exitHook.res.circuit.active === false &&
    exitHook.snap.mode === 'playing' &&
    exitHook.snap.world === 'static' &&
    exitHook.race === 'idle' &&
    exitHook.vis.circuit === false &&
    exitHook.vis.terrain === true &&
    exitHook.vis.roads === true &&
    exitHook.vis.props === true &&
    exitHook.map.circuit === false &&
    exitHook.map.endless === false &&
    exitHook.hudRace === false,
  JSON.stringify({ res: exitHook.res.world, race: exitHook.race, world: exitHook.snap.world, hud: exitHook.hudRace }),
);

// ── Live Time Trial frame budget ─────────────────────────────────────────
await page.evaluate(() => {
  window.__HD__.simPause(false);
  window.__HD__.timeTrialStart();
});
await page.waitForFunction(() => window.__HD__.raceState().phase === 'racing', null, { timeout: 12000 });
await page.keyboard.down('KeyW');
await sleep(1100);
const livePerf = await page.evaluate(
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
        const avg = sorted.reduce((a, b) => a + b, 0) / Math.max(1, sorted.length);
        resolve({
          avgMs: +avg.toFixed(2),
          p95Ms: +sorted[Math.floor(sorted.length * 0.95)].toFixed(2),
          fps: +(1000 / avg).toFixed(1),
          snap: window.__HD__.snapshot(),
          preview: window.__HD__.garagePreviewState(),
        });
      };
      requestAnimationFrame(tick);
    }),
);
await page.keyboard.up('KeyW');
check(
  'live Time Trial holds the frame-time/render budget while driving',
  livePerf.fps >= 45 &&
    livePerf.p95Ms <= 40 &&
    livePerf.snap.world === 'circuit' &&
    livePerf.snap.race.started === true &&
    livePerf.snap.race.phase === 'racing' &&
    livePerf.snap.speedKph > 20 &&
    livePerf.snap.drawCalls > 0 &&
    livePerf.snap.drawCalls <= 160 &&
    livePerf.snap.triangles > 0 &&
    livePerf.snap.triangles <= 220000 &&
    livePerf.preview.activeScene === 'game' &&
    livePerf.preview.programs > 0 &&
    livePerf.preview.programs <= 48 &&
    livePerf.preview.textures <= 48,
  JSON.stringify({
    fps: livePerf.fps,
    p95Ms: livePerf.p95Ms,
    speed: +livePerf.snap.speedKph.toFixed(1),
    calls: livePerf.snap.drawCalls,
    triangles: livePerf.snap.triangles,
    programs: livePerf.preview.programs,
    textures: livePerf.preview.textures,
    started: livePerf.snap.race.started,
  }),
);
await page.close();
await context.close();

// ── Phone: title TIME TRIAL entry + race HUD/minimap fit ─────────────────
async function phoneCheck(name, viewport, portrait) {
  const ctx = await browser.newContext({
    viewport,
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  });
  const p = await openPage(ctx);
  await p.goto(url, { waitUntil: 'load' });
  await p.waitForFunction(() => window.__HD__?.snapshot().mode === 'title', null, { timeout: 20000 });
  await p.waitForTimeout(600);
  const titleInfo = await p.evaluate(() => {
    const inView = (el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && r.left >= -0.5 && r.top >= -0.5 && r.right <= innerWidth + 0.5 && r.bottom <= innerHeight + 0.5;
    };
    const actions = Array.from(document.querySelectorAll('.hd-title.hd-active button[data-action]')).filter(inView);
    const trial = document.querySelector('.hd-title.hd-active [data-action="time-trial"]');
    return {
      actions: actions.map((el) => el.dataset.action),
      trialIn: inView(trial),
      overflowX: document.documentElement.scrollWidth <= innerWidth + 1,
    };
  });
  await p.locator('.hd-title.hd-active [data-action="time-trial"]').first().click();
  await p.waitForFunction(() => window.__HD__?.snapshot().mode === 'playing', null, { timeout: 8000 });
  await p.evaluate(() => window.__HD__.simPause(true));
  await p.evaluate(() => window.__HD__.hudSync());
  const raceUi = await p.evaluate(() => {
    const r = document.querySelector('.hd-race.hd-active')?.getBoundingClientRect();
    const map = document.querySelector('.hd-map')?.getBoundingClientRect();
    const touchBtns = Array.from(document.querySelectorAll('.hd-touch.is-live .hd-tbtn'))
      .filter((el) => getComputedStyle(el).display !== 'none')
      .map((el) => el.getBoundingClientRect());
    const overlaps = r
      ? touchBtns.filter((b) => r.left < b.right && b.left < r.right && r.top < b.bottom && b.top < r.bottom).length
      : -1;
    const mapOverlaps = map
      ? touchBtns.filter((b) => map.left < b.right && b.left < map.right && map.top < b.bottom && b.top < map.bottom).length +
        (r && map.left < r.right && r.left < map.right && map.top < r.bottom && r.top < map.bottom ? 1 : 0)
      : -1;
    const nodes = Array.from(document.querySelectorAll('.hd-race.hd-active [data-race]'));
    const clipped = nodes.filter((el) => {
      const b = el.getBoundingClientRect();
      return !r || b.left < r.left - 0.5 || b.right > r.right + 0.5 || b.top < r.top - 0.5 || b.bottom > r.bottom + 0.5;
    }).length;
    return {
      snap: window.__HD__.snapshot(),
      race: window.__HD__.raceState(),
      rect: r ? { x: +r.x.toFixed(1), y: +r.y.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1) } : null,
      inView: !!r && r.left >= -0.5 && r.top >= -0.5 && r.right <= innerWidth + 0.5 && r.bottom <= innerHeight + 0.5,
      overlaps,
      clipped,
      lap: document.querySelector('[data-race="lap"]')?.textContent ?? '',
      mapIn: !!map && map.width > 20 && map.height > 20 && map.left >= 0 && map.top >= 0 && map.right <= innerWidth + 1 && map.bottom <= innerHeight + 1,
      mapOverlaps,
      mapRect: map ? { x: +map.x.toFixed(1), y: +map.y.toFixed(1), w: +map.width.toFixed(1), h: +map.height.toFixed(1) } : null,
      touchLive: document.querySelector('.hd-touch')?.classList.contains('is-live') ?? false,
      overflowX: document.documentElement.scrollWidth <= innerWidth + 1,
      pips: Array.from(document.querySelectorAll('.hd-race-sectors i')).map((el) =>
        el.classList.contains('hd-current') ? 'c' : el.classList.contains('hd-done') ? 'd' : '-',
      ),
    };
  });
  check(
    `phone (${name}) title offers TIME TRIAL above the fold alongside all actions`,
    titleInfo.trialIn &&
      titleInfo.actions.includes('time-trial') &&
      titleInfo.actions.length >= 5 &&
      titleInfo.overflowX,
    JSON.stringify({ actions: titleInfo.actions.length, trialIn: titleInfo.trialIn }),
  );
  check(
    `phone (${name}) race HUD, minimap and touch controls fit without overlap`,
    raceUi.snap.mode === 'playing' &&
      raceUi.snap.world === 'circuit' &&
      raceUi.race.phase === 'countdown' &&
      raceUi.race.controlsLocked === true &&
      raceUi.rect !== null &&
      raceUi.inView &&
      raceUi.overlaps === 0 &&
      raceUi.clipped === 0 &&
      raceUi.lap === '1/3' &&
      raceUi.mapIn &&
      raceUi.mapOverlaps === 0 &&
      raceUi.touchLive &&
      raceUi.overflowX &&
      raceUi.pips.join('') === 'c--',
    JSON.stringify({
      rect: raceUi.rect,
      inView: raceUi.inView,
      overlaps: raceUi.overlaps,
      clipped: raceUi.clipped,
      mapIn: raceUi.mapIn,
      mapOverlaps: raceUi.mapOverlaps,
      mapRect: raceUi.mapRect,
      touch: raceUi.touchLive,
      pips: raceUi.pips.join(''),
    }),
  );
  if (portrait) {
    // Also verify a complete 3-lap finish card fits the small screen width.
    const fin = await p.evaluate(() => {
      const el = document.querySelector('.hd-race-finish');
      const r = el.getBoundingClientRect();
      return { w: r.width, left: r.left, right: r.right, inView: r.left >= -0.5 && r.right <= innerWidth + 0.5 };
    });
    check(
      `phone (${name}) finish card is width-bounded`,
      fin.w <= viewport.width - 16 && fin.inView,
      JSON.stringify(fin),
    );
  }
  await p.close();
  await ctx.close();
}
await phoneCheck('landscape 844x390', { width: 844, height: 390 }, false);
await phoneCheck('portrait 390x844', { width: 390, height: 844 }, true);

check('no console errors or warnings during the circuit/Time Trial QA', issues.length === 0, JSON.stringify(issues.slice(0, 8)));

const failed = checks.filter((c) => !c.ok);
console.log(
  `${failed.length ? 'CIRCUIT QA FAIL' : 'CIRCUIT QA PASS'} — ${checks.length - failed.length}/${checks.length} checks, ${issues.length} console issue(s)`,
);
await browser.close();
if (failed.length) process.exit(1);
