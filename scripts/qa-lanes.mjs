// Lane-discipline acceptance (W16): static and endless fleets keep to their
// own side of the road, stay inside their lane's safe margin, only change
// lanes with full clearance (speed-scaled gaps + blind spot + static lane
// obstacles), align yaw to the actual travel path (no crabbing), recover to a
// legal lane centre after contact, recycle into free slots without overlap,
// and never flip direction at route ends or closed-loop seams.
//
//   npm run preview
//   node scripts/qa-lanes.mjs [url]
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

/* Shared constants from src/vehicle/traffic.ts, src/game/endless.ts and the
   lane contract in docs/plans/multiplayer-v2.md §4.4 / §6. */
const HALF_L = 2.12;
const HALF_W = 0.98;
const BLIND_SPOT = HALF_L * 2 + 2.0;
const SIDE_MARGIN = 0.55;
const FRONT_CLEAR = 18;
const BEHIND_CLEAR = 11;
const STATIC_CARS = 96;
const ENDLESS_CARS = 40;
const ENDLESS_LANES = [1.5833333333333333, 4.75, 7.916666666666667];
const EPS = 1e-6;

const n3 = (v) => Number(v).toFixed(3);
const wrapAngle = (a) => {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
};

/* Independent 2D SAT for two NPC boxes (same half extents). */
function satOverlap(a, b) {
  const afx = Math.sin(a.yaw);
  const afz = Math.cos(a.yaw);
  const arx = afz;
  const arz = -afx;
  const bfx = Math.sin(b.yaw);
  const bfz = Math.cos(b.yaw);
  const brx = bfz;
  const brz = -bfx;
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const axes = [
    [afx, afz],
    [arx, arz],
    [bfx, bfz],
    [brx, brz],
  ];
  for (const [ux, uz] of axes) {
    const dist = Math.abs(dx * ux + dz * uz);
    const ra = HALF_L * Math.abs(afx * ux + afz * uz) + HALF_W * Math.abs(arx * ux + arz * uz);
    const rb = HALF_L * Math.abs(bfx * ux + bfz * uz) + HALF_W * Math.abs(brx * ux + brz * uz);
    if (dist >= ra + rb) return false;
  }
  return true;
}

function countOverlaps(cars) {
  let overlaps = 0;
  const active = cars.filter((c) => c.visible && !c.parked);
  for (let i = 0; i < active.length; i++) {
    const a = active[i];
    for (let j = i + 1; j < active.length; j++) {
      const b = active[j];
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      if (dx * dx + dz * dz > 36) continue;
      if (satOverlap(a, b)) overlaps++;
    }
  }
  return overlaps;
}

/* Full-clearance test for a lane change from `car`'s current position into
   `targetLane`, independently re-derived from the plan contract:
   - alongside blind spot: |ahead| < 2*halfLength + 2 m inside the lateral
     sweep (current lateral -> target centre, widened by body half width +
     0.55 m side margin);
   - target-lane front/behind gaps scaled by closing speed and own speed. */
function laneDeficit(car, cars, targetLane, blindTol = 0, gapTol = 0) {
  if (targetLane < 0 || targetLane >= car.lanesPerDir) return { worst: 0, kind: 'none' };
  const targetCenter = car.dir * (targetLane + 0.5) * car.laneWidth;
  const ownSpeed = Math.max(0, car.speed);
  const moveMin = Math.min(car.lateral, targetCenter) - HALF_W - SIDE_MARGIN;
  const moveMax = Math.max(car.lateral, targetCenter) + HALF_W + SIDE_MARGIN;
  let worst = 0;
  let kind = '';
  const bump = (v, k) => {
    if (v > worst) {
      worst = v;
      kind = k;
    }
  };
  for (const b of cars) {
    if (b.index === car.index || b.parked) continue;
    if (b.spline !== car.spline) continue;
    let ahead = (b.s - car.s) * car.dir;
    if (car.splineClosed && car.splineLength > 0) {
      const len = car.splineLength;
      ahead = (((ahead % len) + len * 1.5) % len) - len * 0.5;
    }
    const sweepHit = b.lateral + HALF_W > moveMin && b.lateral - HALF_W < moveMax;
    if (Math.abs(ahead) < BLIND_SPOT - blindTol && sweepHit) {
      bump(BLIND_SPOT - blindTol - Math.abs(ahead), 'blind');
    }
    const laneHit = Math.abs(b.lateral - targetCenter) < HALF_W + HALF_W + SIDE_MARGIN;
    if (!laneHit) continue;
    const bs = b.dir === car.dir ? b.speed : -b.speed;
    if (ahead >= 0) {
      const closing = Math.max(0, ownSpeed - bs);
      const required = Math.max(FRONT_CLEAR, 8 + 0.55 * closing + 0.25 * ownSpeed) - gapTol;
      if (ahead < required) bump(required - ahead, 'front');
    } else {
      const closingBehind = Math.max(0, bs - ownSpeed);
      const required = Math.max(BEHIND_CLEAR, 6 + 0.5 * closingBehind + 0.15 * ownSpeed) - gapTol;
      if (-ahead < required) bump(required + ahead, 'behind');
    }
  }
  return { worst, kind };
}

function clearanceDeficit(car, cars, blindTol = 0, gapTol = 0) {
  return laneDeficit(car, cars, car.targetLane, blindTol, gapTol);
}

function makeAcc() {
  return {
    samples: 0,
    cars: 0,
    maxCruiseOff: 0,
    maxCruiseOffInfo: null,
    minSafeMargin: Infinity,
    maxFormulaErr: 0,
    maxTiltChange: 0,
    maxTiltRecover: 0,
    overlaps: 0,
    nan: 0,
    violations: [],
  };
}

function note(acc, msg) {
  if (acc.violations.length < 20) acc.violations.push(msg);
}

/* Validate every car in a fleet sample against the lane contract. */
function validateFleet(cars, tag, acc) {
  acc.samples++;
  for (const c of cars) {
    acc.cars++;
    const nums = [c.x, c.z, c.yaw, c.speed, c.s, c.lateral, c.laneCenter, c.laneOffset, c.lateralVel, c.tangentYaw, c.pathYaw, c.safeMargin, c.laneWidth];
    if (!nums.every(Number.isFinite) || !Number.isFinite(c.dir) || !Number.isFinite(c.lane) || !Number.isFinite(c.targetLane) || !Number.isFinite(c.recoveryLane) || !Number.isFinite(c.lanesPerDir)) {
      acc.nan++;
      note(acc, `${tag} non-finite #${c.index} ${c.spline}`);
      continue;
    }
    if (c.dir !== 1 && c.dir !== -1) note(acc, `${tag} bad dir ${c.dir} #${c.index}`);
    const lpd = c.lanesPerDir;
    if (!Number.isInteger(lpd) || lpd < 1) note(acc, `${tag} bad lanesPerDir ${lpd} #${c.index}`);
    for (const [k, v] of [['lane', c.lane], ['target', c.targetLane], ['recovery', c.recoveryLane]]) {
      if (!Number.isInteger(v) || v < 0 || v >= lpd) {
        note(acc, `${tag} ${k} out of range #${c.index} ${v}/${lpd} ph ${c.phase}`);
      }
    }
    const expectedCenter = c.dir * (c.lane + 0.5) * c.laneWidth;
    if (Math.abs(c.laneCenter - expectedCenter) > 0.002) {
      note(acc, `${tag} lane center #${c.index} ${n3(c.laneCenter)} != ${n3(expectedCenter)} (${c.spline})`);
    }
    if (Math.abs(c.laneOffset - (c.lateral - c.laneCenter)) > 0.002) {
      note(acc, `${tag} laneOffset mismatch #${c.index}`);
    }
    if (c.safeMargin < acc.minSafeMargin) acc.minSafeMargin = c.safeMargin;
    if (!c.parked) {
      if (!(c.dir * c.lateral > 0.45)) {
        note(acc, `${tag} wrong side #${c.index} ${c.spline} dir ${c.dir} lat ${n3(c.lateral)} ph ${c.phase}`);
      }
      if (Math.abs(c.lateral) > lpd * c.laneWidth + 0.06) {
        note(acc, `${tag} lateral out of corridor #${c.index} lat ${n3(c.lateral)}`);
      }
      const phaseOk = c.phase === 'cruise' || c.phase === 'signal' || c.phase === 'change' || c.phase === 'recover';
      if (!phaseOk) note(acc, `${tag} bad phase #${c.index} ${c.phase}`);
      if (c.phase === 'cruise' || c.phase === 'signal') {
        const off = Math.abs(c.laneOffset);
        if (c.safeMargin < 0.45) note(acc, `${tag} tiny safeMargin #${c.index} ${n3(c.safeMargin)}`);
        if (off > c.safeMargin + 0.02) {
          note(acc, `${tag} lane offset ${n3(off)} > ${n3(c.safeMargin)} #${c.index} ${c.phase} ${c.spline}`);
        }
        if (off > acc.maxCruiseOff) {
          acc.maxCruiseOff = off;
          acc.maxCruiseOffInfo = { i: c.index, spline: c.spline, off: +off.toFixed(3), margin: +c.safeMargin.toFixed(3) };
        }
        if (c.phase === 'signal') {
          if (Math.abs(c.lateralVel) > 0.6) note(acc, `${tag} signal moving #${c.index} lv ${n3(c.lateralVel)}`);
          if (c.targetLane === c.lane) note(acc, `${tag} signal without target #${c.index}`);
        }
      }
      if (c.phase === 'change') {
        if (c.targetLane === c.lane) note(acc, `${tag} change same lane #${c.index}`);
        if (Math.abs(c.targetLane - c.lane) !== 1) note(acc, `${tag} change jump ${c.lane}->${c.targetLane} #${c.index}`);
        // Compare own-side signed distance (dir * lateral) with own-side lane
        // offsets, so backward-traffic (-1) lane changes validate the same way.
        const a = (c.lane + 0.5) * c.laneWidth;
        const b = (c.targetLane + 0.5) * c.laneWidth;
        const lo = Math.min(a, b) - 0.3;
        const hi = Math.max(a, b) + 0.3;
        if (c.dir * c.lateral < lo || c.dir * c.lateral > hi) {
          note(acc, `${tag} change sweep #${c.index} lat ${n3(c.dir * c.lateral)} outside [${n3(lo)},${n3(hi)}]`);
        }
        const tilt = Math.abs(wrapAngle(c.yaw - c.tangentYaw));
        if (tilt > acc.maxTiltChange) acc.maxTiltChange = tilt;
      }
      if (c.phase === 'recover') {
        const tilt = Math.abs(wrapAngle(c.yaw - c.tangentYaw));
        if (tilt > acc.maxTiltRecover) acc.maxTiltRecover = tilt;
      }
      const v = Math.max(Math.abs(c.speed), 1.5);
      const expectedYaw = c.tangentYaw + Math.atan2(c.lateralVel * c.dir, v);
      const ferr = Math.abs(wrapAngle(c.yaw - expectedYaw));
      if (ferr > acc.maxFormulaErr) acc.maxFormulaErr = ferr;
      if (ferr > 0.02) note(acc, `${tag} yaw formula #${c.index} err ${ferr.toFixed(4)} ph ${c.phase}`);
      if (Math.abs(wrapAngle(c.yaw - c.pathYaw)) > 0.003) note(acc, `${tag} pathYaw != yaw #${c.index}`);
      if (Math.abs(wrapAngle(c.pathYaw - expectedYaw)) > 0.02) note(acc, `${tag} pathYaw formula #${c.index}`);
      if (c.splineClosed) {
        if (!(c.splineLength > 0) || c.s < -0.06 || c.s > c.splineLength + 0.06) {
          note(acc, `${tag} closed s out of range #${c.index} ${n3(c.s)}/${n3(c.splineLength)}`);
        }
      } else if (c.splineLength > 0) {
        if (c.s < -0.06 || c.s > c.splineLength + 0.06) {
          note(acc, `${tag} open s out of range #${c.index} ${n3(c.s)}/${n3(c.splineLength)}`);
        }
      }
    }
  }
  const ov = countOverlaps(cars);
  acc.overlaps += ov;
  if (ov > 0) note(acc, `${tag} SAT overlaps ${ov}`);
  return ov;
}

function firstIssues(acc) {
  return acc.violations.length ? acc.violations.slice(0, 3).join('; ') : '';
}

function accDetail(acc) {
  const bits = [`samples ${acc.samples}`, `cars ${acc.cars}`, `maxCruiseOff ${n3(acc.maxCruiseOff)}`];
  if (acc.maxCruiseOffInfo) bits.push(`(${acc.maxCruiseOffInfo.spline} #${acc.maxCruiseOffInfo.i} margin ${n3(acc.maxCruiseOffInfo.margin)})`);
  bits.push(`maxFormulaErr ${acc.maxFormulaErr.toExponential(1)}`, `tiltChange ${n3(acc.maxTiltChange)}`, `tiltRecover ${n3(acc.maxTiltRecover)}`, `overlaps ${acc.overlaps}`);
  return bits.join(', ');
}

function roadSidePoint(road, idx, side) {
  const pts = road.points;
  const i = Math.max(0, Math.min(pts.length - 2, idx));
  const a = pts[i];
  const b = pts[i + 1];
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  const L = Math.hypot(dx, dz) || 1;
  return [a[0] + (dz / L) * side, a[1] - (dx / L) * side];
}

function anchorOffRoad(road, frac, side) {
  const pts = road.points;
  const i = Math.max(0, Math.min(pts.length - 2, Math.floor((pts.length - 1) * frac)));
  return roadSidePoint(road, i, side);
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
const teleport = (x, z) => page.evaluate(([tx, tz]) => window.__HD__.teleport(tx, tz, 0), [x, z]);
const fleet = () => page.evaluate(() => window.__HD__.trafficLaneState(true));
const trafficStats = () => page.evaluate(() => window.__HD__.snapshot().traffic);
const endlessState = () => page.evaluate(() => window.__HD__.snapshot().endless);

async function stageEndless(mode) {
  return page.evaluate((m) => {
    const before = window.__HD__.snapshot().endless;
    const cars = window.__HD__.trafficLaneState(true);
    const per = {};
    for (const c of cars) {
      per[c.index] = { laneChanges: c.laneChanges, recoveries: c.recoveries, respawns: c.respawns, s: c.s, lane: c.lane, x: c.x, z: c.z };
    }
    const res = window.__HD__.endlessStageNpcScenario(m);
    const after = window.__HD__.trafficLaneState(true);
    const me = res ? after.find((c) => c.index === res.index) ?? null : null;
    return { before, res, beforeCar: res ? per[res.index] ?? null : null, afterStage: me, cars: res ? after : null };
  }, mode);
}

let soakMs = 0;

try {
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'title', null, { timeout: 20000 });
  await page.locator('button[data-action="new"]:visible').first().click();
  await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'playing', null, { timeout: 12000 });
  await page.waitForFunction(() => window.__HD__?.snapshot().traffic.cars === 96, null, { timeout: 10000 });
  // Remote GLB fetches can outlast the car-fleet spawn; wait for the static
  // fleet's GLB attachments before asserting the fleet census.
  await page
    .waitForFunction(() => window.__HD__?.snapshot().traffic.glb === 96, null, { timeout: 15000 })
    .catch(() => {});
  await sleep(160);

  /* ------------------------------------------------ initial static fleet */
  const init = await page.evaluate(() => ({
    cars: window.__HD__.trafficLaneState(true),
    traffic: window.__HD__.snapshot().traffic,
    roads: window.__HD__.roadPoints().map((r) => ({ id: r.id, width: r.width })),
  }));
  const roads = await page.evaluate(() => window.__HD__.roadPoints());
  const byId = Object.fromEntries(roads.map((r) => [r.id, r]));

  check(
    'static fleet preserved (96 cars, 96 GLB, 10 routes)',
    init.cars.length === STATIC_CARS &&
      init.traffic.cars === STATIC_CARS &&
      init.traffic.glb === STATIC_CARS &&
      init.traffic.routes === 10,
    `cars ${init.traffic.cars}, glb ${init.traffic.glb}, routes ${init.traffic.routes}, visible ${init.traffic.visible}`,
  );
  check(
    'static lane-obstacle probe validated clear lanes',
    init.traffic.laneObstacleSamples > 0 && init.traffic.laneObstaclePoints === 0,
    `samples ${init.traffic.laneObstacleSamples}, blocked points ${init.traffic.laneObstaclePoints}`,
  );

  const initialAcc = makeAcc();
  validateFleet(init.cars, 'static-spawn', initialAcc);
  check(
    'static fleet spawn: lane centres, own sides, profile kinds, no overlaps',
    initialAcc.violations.length === 0 && initialAcc.nan === 0 && initialAcc.overlaps === 0 && init.traffic.overlaps === 0,
    initialAcc.violations.length ? firstIssues(initialAcc) : accDetail(initialAcc),
  );

  /* Opposite directions on opposite signed sides for every route; no
     head-on physical-lane sharing; lane centres + profiles match. */
  const routes = new Map();
  for (const c of init.cars) {
    let r = routes.get(c.spline);
    if (!r) {
      const road = byId[c.spline];
      r = {
        width: road?.width ?? 0,
        n: 0,
        plus: 0,
        minus: 0,
        minPlus: Infinity,
        maxMinus: -Infinity,
        lanes: { 1: new Set(), [-1]: new Set() },
        clsd: c.splineClosed,
        len: c.splineLength,
        lpd: c.lanesPerDir,
        lw: c.laneWidth,
        closedSet: new Set(),
        profileOk: true,
      };
      routes.set(c.spline, r);
    }
    r.n++;
    if (c.dir === 1) {
      r.plus++;
      r.minPlus = Math.min(r.minPlus, c.lateral);
    } else {
      r.minus++;
      r.maxMinus = Math.max(r.maxMinus, c.lateral);
    }
    r.lanes[c.dir].add(c.lane);
    r.closedSet.add(c.splineClosed);
    const id = c.spline;
    const width = r.width;
    const expect =
      id === 'highway'
        ? { lpd: 3, lw: (width - 1) / 6, closed: true }
        : id === 'town'
          ? { lpd: 1, lw: (width - 0.7) / 2, closed: true }
          : id.startsWith('connector')
            ? { lpd: 1, lw: (width - 0.8) / 2, closed: false }
            : { lpd: 1, lw: (width - 0.8) / 2, closed: true };
    if (c.lanesPerDir !== expect.lpd || Math.abs(c.laneWidth - expect.lw) > 0.003 || c.splineClosed !== expect.closed) {
      r.profileOk = false;
    }
  }
  const routeList = [...routes.entries()];
  let routeOk = routeList.length === 10;
  const routeProblems = [];
  let minOppositeGap = Infinity;
  for (const [id, r] of routeList) {
    const plus = init.cars.filter((c) => c.spline === id && c.dir === 1).map((c) => c.lateral);
    const minus = init.cars.filter((c) => c.spline === id && c.dir === -1).map((c) => c.lateral);
    for (const a of plus) for (const b of minus) minOppositeGap = Math.min(minOppositeGap, Math.abs(a - b));
    const lanesOk = r.lanes[1].size === r.lpd && r.lanes[-1].size === r.lpd;
    const ok =
      r.plus > 0 &&
      r.minus > 0 &&
      r.minPlus > 0.5 &&
      r.maxMinus < -0.5 &&
      r.profileOk &&
      r.closedSet.size === 1 &&
      r.len > 100 &&
      lanesOk;
    if (!ok) {
      routeOk = false;
      routeProblems.push(`${id}(+${r.plus}/-${r.minus}, min+${n3(r.minPlus)}, max-${n3(r.maxMinus)}, lpd ${r.lpd}, lw ${n3(r.lw)}, ok ${r.profileOk}, lanes ${lanesOk})`);
    }
  }
  check(
    'opposite-direction cars on opposite sides and profile lane centres for every route',
    routeOk && minOppositeGap > HALF_W * 2,
    routeOk
      ? `10 routes, +dir lateral >= ${n3(Math.min(...routeList.map(([, r]) => r.minPlus)))}, -dir lateral <= ${n3(Math.max(...routeList.map(([, r]) => r.maxMinus)))}, min opposite lateral gap ${n3(minOppositeGap)} m`
      : routeProblems.join('; '),
  );

  /* ----------------------------------------------------------- static soak */
  const staticAcc = makeAcc();
  const soakAnchors = [
    ['highway', 0.1, 14],
    ['highway', 0.42, 14],
    ['mountain', 0.4, 14],
    ['town', 0.5, 14],
    ['valley', 0.4, 14],
    ['connector-east', 0.5, 14],
  ];
  const staticSoakStart = Date.now();
  for (let a = 0; a < soakAnchors.length; a++) {
    const [id, frac, side] = soakAnchors[a];
    const [ax, az] = anchorOffRoad(byId[id], frac, side);
    await teleport(ax, az);
    await sleep(400);
    for (let k = 0; k < 10; k++) {
      await sleep(250);
      const cars = await fleet();
      validateFleet(cars, `static-soak-${a}-${k}`, staticAcc);
    }
    const st = await trafficStats();
    if (st.overlaps !== 0) note(staticAcc, `traffic stats overlaps ${st.overlaps} after ${id}`);
  }
  soakMs += Date.now() - staticSoakStart;
  check(
    'static soak clean: 0 lane violations, 0 SAT overlaps, 0 NaN, cruise inside safe margin',
    staticAcc.violations.length === 0 &&
      staticAcc.nan === 0 &&
      staticAcc.overlaps === 0 &&
      staticAcc.maxCruiseOff <= staticAcc.minSafeMargin + 0.02,
    staticAcc.violations.length ? firstIssues(staticAcc) : accDetail(staticAcc),
  );
  check(
    'static soak yaw follows path (formula error, no crabbing)',
    staticAcc.maxFormulaErr <= 0.02,
    `max yaw/path formula error ${staticAcc.maxFormulaErr.toExponential(2)}; cruise max offset ${n3(staticAcc.maxCruiseOff)} m <= margin`,
  );

  /* ------------------------------------------------- closed-loop seam wrap */
  const seamPick = await page.evaluate(() => {
    const cars = window.__HD__.trafficLaneState(true);
    let best = null;
    let bestT = Infinity;
    for (const c of cars) {
      if (!c.splineClosed || c.parked || c.speed < 5) continue;
      const rem = c.dir === 1 ? c.splineLength - c.s : c.s;
      if (rem < 4) continue;
      const es = rem / c.speed;
      if (es < bestT) {
        bestT = es;
        best = { index: c.index, spline: c.spline, rem, speed: c.speed, dir: c.dir, len: c.splineLength, x: c.x, z: c.z, yaw: c.yaw };
      }
    }
    return best;
  });
  let wrap = null;
  let seamMs = 0;
  if (seamPick) {
    const seamStart = Date.now();
    const rx = Math.cos(seamPick.yaw);
    const rz = -Math.sin(seamPick.yaw);
    await teleport(seamPick.x + rx * 15, seamPick.z + rz * 15);
    let prev = null;
    let prevT = Date.now();
    const limit = Math.max(6000, Math.min(16000, (seamPick.rem / Math.max(seamPick.speed, 5)) * 1000 + 5500));
    while (Date.now() - seamStart < limit) {
      await sleep(140);
      const cars = await fleet();
      validateFleet(cars, 'seam-watch', staticAcc);
      const cur = cars.find((c) => c.index === seamPick.index);
      const now = Date.now();
      if (!cur) break;
      if (prev && prev.visible && cur.visible && !prev.parked && !cur.parked && prev.dir === seamPick.dir && cur.dir === seamPick.dir) {
        const wrappedFwd = cur.dir === 1 && prev.s > cur.s + 100 && cur.s < 60;
        const wrappedBack = cur.dir === -1 && cur.s > prev.s + 100 && prev.s < 60;
        if (wrappedFwd || wrappedBack) {
          const dt = Math.max(1, now - prevT) / 1000;
          const jump = Math.hypot(cur.x - prev.x, cur.z - prev.z);
          const yawJump = Math.abs(wrapAngle(cur.yaw - prev.yaw));
          const expected = cur.speed * dt;
          wrap = {
            index: cur.index,
            spline: cur.spline,
            dir: cur.dir,
            sBefore: +prev.s.toFixed(1),
            sAfter: +cur.s.toFixed(1),
            jump: +jump.toFixed(2),
            expected: +expected.toFixed(2),
            yawJump: +yawJump.toFixed(3),
            ok:
              jump > 0.05 &&
              jump < expected * 1.8 + 2.0 &&
              yawJump < 0.4 &&
              cur.dir === seamPick.dir &&
              Math.abs(cur.laneOffset) <= cur.safeMargin + 0.02,
          };
          break;
        }
      }
      prev = cur;
      prevT = now;
    }
    seamMs = Date.now() - seamStart;
  }
  soakMs += seamMs;
  check(
    'closed-loop cars wrap the seam continuously (no teleport jump, no U-turn)',
    !!seamPick && !!wrap && wrap.ok,
    wrap
      ? `${wrap.spline} #${wrap.index} dir ${wrap.dir}, s ${wrap.sBefore} → ${wrap.sAfter}, world step ${wrap.jump} m (expected ~${wrap.expected} m), yaw jump ${wrap.yawJump} rad`
      : `no seam wrap observed in ${Math.round(seamMs)} ms (candidate ${seamPick ? `${seamPick.spline} rem ${seamPick.rem.toFixed(1)} m` : 'none'})`,
  );

  /* ------------------------------------------- static staged lane change */
  const [hwAnchorX, hwAnchorZ] = anchorOffRoad(byId['highway'], 0.42, 14);
  await teleport(hwAnchorX, hwAnchorZ);
  await sleep(300);
  const laneWrap = await page.evaluate(() => {
    const cars = window.__HD__.trafficLaneState(true);
    const before = {};
    for (const c of cars) before[c.index] = c.laneChanges;
    const res = window.__HD__.trafficStageScenario('lane');
    return { res, before: res ? before[res.index] ?? 0 : 0 };
  });
  const laneStage = laneWrap.res;
  const laneAcc = makeAcc();
  const lanePhases = [];
  let lanePrevPhase = '';
  let laneClearWorst = 0;
  let laneClearKind = '';
  let laneTilt = 0;
  let laneFormula = 0;
  let laneMotion = 0;
  let laneContacts = 0;
  let lanePrev = null;
  let laneDone = false;
  let laneLast = null;
  let laneFinalTraffic = null;
  if (laneStage) {
    const t0 = Date.now();
    while (Date.now() - t0 < 4200) {
      await sleep(70);
      const sample = await page.evaluate(() => ({
        cars: window.__HD__.trafficLaneState(true),
        traffic: window.__HD__.snapshot().traffic,
      }));
      const cars = sample.cars;
      const traffic = sample.traffic;
      laneFinalTraffic = traffic;
      validateFleet(cars, 'static-lane', laneAcc);
      if (traffic.overlaps !== 0) note(laneAcc, `traffic overlaps ${traffic.overlaps} in static lane stage`);
      const c = cars.find((x) => x.index === laneStage.index);
      if (!c) break;
      laneLast = c;
      if (traffic.contacts !== 0) laneContacts = Math.max(laneContacts, traffic.contacts);
      if (c.phase !== lanePrevPhase) {
        lanePhases.push(c.phase);
        lanePrevPhase = c.phase;
      }
      if (c.phase === 'signal' || c.phase === 'change') {
        const d = clearanceDeficit(c, cars, 0, 0);
        if (d.worst > laneClearWorst) {
          laneClearWorst = d.worst;
          laneClearKind = `${d.kind}@${c.phase}`;
        }
      }
      if (c.phase === 'change') {
        laneTilt = Math.max(laneTilt, Math.abs(wrapAngle(c.yaw - c.tangentYaw)));
        const v = Math.max(Math.abs(c.speed), 1.5);
        laneFormula = Math.max(
          laneFormula,
          Math.abs(wrapAngle(c.yaw - (c.tangentYaw + Math.atan2(c.lateralVel * c.dir, v)))),
        );
        if (lanePrev && lanePrev.phase === 'change' && Math.abs(c.s - lanePrev.s) > 0.02 && Math.abs(c.s - lanePrev.s) < 14) {
          const heading = Math.atan2(c.x - lanePrev.x, c.z - lanePrev.z);
          laneMotion = Math.max(laneMotion, Math.abs(wrapAngle(c.yaw - heading)));
        }
      }
      lanePrev = c;
      if (lanePhases.includes('change') && c.phase === 'cruise' && c.lane === laneStage.targetLane) {
        laneDone = true;
        break;
      }
    }
  }
  const laneOk =
    !!laneStage &&
    laneStage.mode === 'lane' &&
    laneStage.splineId === 'highway' &&
    laneStage.dir === 1 &&
    Math.abs(laneStage.targetLane - laneStage.lane) === 1 &&
    laneDone &&
    !!laneLast &&
    laneLast.phase === 'cruise' &&
    laneLast.lane === laneStage.targetLane &&
    laneLast.targetLane === laneStage.targetLane &&
    Math.abs(laneLast.laneOffset) < 0.12 &&
    !!laneFinalTraffic &&
    laneFinalTraffic.laneChanges > laneStage.laneChangeCount &&
    laneLast.laneChanges > laneWrap.before;
  check(
    'static staged lane change: signal → change → cruise into target lane',
    laneOk,
    laneLast
      ? `lane ${laneStage.lane}→${laneLast.lane} (target ${laneStage.targetLane}), phases ${lanePhases.join('→')}, final offset ${n3(laneLast.laneOffset)}, laneChanges +${laneLast.laneChanges - laneWrap.before}`
      : `stage ${laneStage ? 'found' : 'unavailable'}`,
  );
  check(
    'static staged lane change: full clearance, no contact/overlap, yaw follows path',
    !!laneStage &&
      lanePhases.includes('signal') &&
      lanePhases.includes('change') &&
      laneClearWorst <= 1e-6 &&
      laneTilt > 0.03 &&
      laneFormula <= 0.02 &&
      laneMotion <= 0.15 &&
      laneContacts === 0 &&
      laneAcc.violations.length === 0 &&
      laneAcc.overlaps === 0 &&
      laneAcc.nan === 0,
    `worst clearance deficit ${n3(laneClearWorst)}${laneClearKind ? ` (${laneClearKind})` : ''}, tilt Δyaw ${n3(laneTilt)}, yaw formula err ${laneFormula.toExponential(1)}, motion-yaw err ${n3(laneMotion)}, ${accDetail(laneAcc)}${laneAcc.violations.length ? ` | ${firstIssues(laneAcc)}` : ''}`,
  );

  /* ------------------------------------------ static staged contact recover */
  const contactWrap = await page.evaluate(() => {
    const cars = window.__HD__.trafficLaneState(true);
    const before = {};
    for (const c of cars) before[c.index] = { recoveries: c.recoveries, laneChanges: c.laneChanges };
    const trafficBefore = window.__HD__.snapshot().traffic;
    const res = window.__HD__.trafficStageScenario('contact');
    return { res, before: res ? before[res.index] ?? null : null, trafficBefore };
  });
  const contactStage = contactWrap.res;
  const contactAcc = makeAcc();
  const contactPhases = [];
  let contactPrevPhase = '';
  let contactTilt = 0;
  let contactFormula = 0;
  let contactMotion = 0;
  let contactContacts = 0;
  let contactPrev = null;
  let contactDone = false;
  let contactLast = null;
  let contactLateralMax = 0;
  let contactFinalTraffic = null;
  if (contactStage) {
    const t0 = Date.now();
    while (Date.now() - t0 < 3400) {
      await sleep(70);
      const sample = await page.evaluate(() => ({
        cars: window.__HD__.trafficLaneState(true),
        traffic: window.__HD__.snapshot().traffic,
      }));
      const cars = sample.cars;
      const traffic = sample.traffic;
      contactFinalTraffic = traffic;
      validateFleet(cars, 'static-contact', contactAcc);
      if (traffic.overlaps !== 0) note(contactAcc, `traffic overlaps ${traffic.overlaps} in static contact stage`);
      const c = cars.find((x) => x.index === contactStage.index);
      if (!c) break;
      contactLast = c;
      if (traffic.contacts !== 0) contactContacts = Math.max(contactContacts, traffic.contacts);
      if (c.phase !== contactPrevPhase) {
        contactPhases.push(c.phase);
        contactPrevPhase = c.phase;
      }
      contactLateralMax = Math.max(contactLateralMax, c.lateral);
      if (c.phase === 'recover') {
        contactTilt = Math.max(contactTilt, Math.abs(wrapAngle(c.yaw - c.tangentYaw)));
        const v = Math.max(Math.abs(c.speed), 1.5);
        contactFormula = Math.max(
          contactFormula,
          Math.abs(wrapAngle(c.yaw - (c.tangentYaw + Math.atan2(c.lateralVel * c.dir, v)))),
        );
        if (contactPrev && Math.abs(c.s - contactPrev.s) > 0.02 && Math.abs(c.s - contactPrev.s) < 14) {
          const heading = Math.atan2(c.x - contactPrev.x, c.z - contactPrev.z);
          contactMotion = Math.max(contactMotion, Math.abs(wrapAngle(c.yaw - heading)));
        }
      }
      contactPrev = c;
      if (
        contactPhases.includes('recover') &&
        c.phase === 'cruise' &&
        c.lane === contactStage.recoveryLane &&
        Math.abs(c.laneOffset) < 0.08
      ) {
        contactDone = true;
        break;
      }
    }
  }
  const contactOk =
    !!contactStage &&
    contactStage.mode === 'contact' &&
    contactStage.splineId === 'highway' &&
    contactStage.recoveryLane === 2 &&
    contactStage.recoveryLane !== contactStage.lane &&
    contactStage.afterLateral > contactStage.beforeLateral + 1.2 &&
    contactDone &&
    !!contactLast &&
    contactLast.phase === 'cruise' &&
    contactLast.lane === contactStage.recoveryLane &&
    contactLast.targetLane === contactStage.recoveryLane &&
    contactLast.recoveryLane === contactStage.recoveryLane &&
    Math.abs(contactLast.laneOffset) < 0.08 &&
    contactLast.recoveries > (contactWrap.before?.recoveries ?? 0) &&
    !!contactFinalTraffic &&
    contactFinalTraffic.recoveries > contactWrap.trafficBefore.recoveries &&
    contactFinalTraffic.laneChangeAborts >= contactWrap.trafficBefore.laneChangeAborts;
  check(
    'static staged contact: displaced car recovers to legal lane centre (lane/slot consistent)',
    contactOk,
    contactStage && contactLast
      ? `lateral ${n3(contactStage.beforeLateral)}→${n3(contactStage.afterLateral)} (peak ${n3(contactLateralMax)}), phases ${contactPhases.join('→')}, final lane ${contactLast.lane} offset ${n3(contactLast.laneOffset)}, recoveries +${contactLast.recoveries - (contactWrap.before?.recoveries ?? 0)}`
      : `stage ${contactStage ? 'found' : 'unavailable'}`,
  );
  check(
    'static staged contact: recovery yaw follows path, 0 overlaps/contacts',
    !!contactStage &&
      contactPhases.includes('recover') &&
      contactTilt > 0.02 &&
      contactFormula <= 0.02 &&
      contactMotion <= 0.15 &&
      contactContacts === 0 &&
      contactAcc.violations.length === 0 &&
      contactAcc.overlaps === 0 &&
      contactAcc.nan === 0,
    `tilt Δyaw ${n3(contactTilt)}, yaw formula err ${contactFormula.toExponential(1)}, motion-yaw err ${n3(contactMotion)}, contacts ${contactContacts}, ${accDetail(contactAcc)}${contactAcc.violations.length ? ` | ${firstIssues(contactAcc)}` : ''}`,
  );

  /* ------------------------------- open-route recycle + route-end (connector) */
  const conn = byId['connector-origin'];
  const openAcc = makeAcc();
  const connStart = roadSidePoint(conn, 1, 20);
  await teleport(connStart[0], connStart[1]);
  await sleep(280);
  const recWrap = await page.evaluate(() => {
    const s = window.__HD__.snapshot().traffic;
    const res = window.__HD__.trafficStageScenario('recycle');
    return { res, before: { deferred: s.deferred, respawns: s.respawns, contacts: s.contacts, overlaps: s.overlaps } };
  });
  const recStage = recWrap.res;
  let recCar0 = null;
  if (recStage) {
    const staged = await fleet();
    validateFleet(staged, 'recycle-stage', openAcc);
    recCar0 = staged.find((c) => c.index === recStage.index) ?? null;
  }
  const spawnS = recStage?.spawnS ?? 0;
  check(
    'static open-route recycle: car parked hidden at spawn while single-lane entry is occupied',
    !!recStage &&
      recStage.mode === 'recycle' &&
      recStage.splineId === 'connector-origin' &&
      recStage.length > 1000 &&
      recStage.dir === 1 &&
      Math.abs(recStage.spawnS - 3) < 1e-6 &&
      Math.abs(recStage.s - recStage.spawnS) < 1e-4 &&
      !!recCar0 &&
      recCar0.parked === true &&
      recCar0.visible === false &&
      Math.abs(recCar0.s - recStage.spawnS) < 0.01,
    recStage
      ? `${recStage.splineId} len ${n3(recStage.length)} spawnS ${recStage.spawnS} car #${recStage.index} parked ${recCar0?.parked} visible ${recCar0?.visible} s ${n3(recCar0?.s ?? NaN)}`
      : 'stage unavailable',
  );

  let deferDelta = 0;
  let stayedParked = false;
  let blockerPresent = false;
  if (recStage) {
    await sleep(1700);
    const cars = await fleet();
    validateFleet(cars, 'recycle-defer', openAcc);
    const st = await trafficStats();
    const c = cars.find((x) => x.index === recStage.index);
    const blocker = cars.find(
      (x) => x.spline === recStage.splineId && !x.parked && Math.abs(x.s - (recStage.spawnS + 6)) < 1.2,
    );
    deferDelta = st.deferred - recWrap.before.deferred;
    blockerPresent = !!blocker;
    stayedParked =
      !!c &&
      c.parked === true &&
      c.visible === false &&
      Math.abs(c.s - recStage.spawnS) < 0.05 &&
      c.respawns === (recCar0?.respawns ?? 0);
  }
  const released = recStage ? await page.evaluate(() => window.__HD__.trafficReleaseStage()) : false;
  let relElapsed = 0;
  let relCar = null;
  let relStats = null;
  let relBlockerMoved = false;
  if (recStage && released) {
    const t0 = Date.now();
    while (Date.now() - t0 < 2500) {
      await sleep(70);
      const sample = await page.evaluate(() => ({
        cars: window.__HD__.trafficLaneState(true),
        traffic: window.__HD__.snapshot().traffic,
      }));
      validateFleet(sample.cars, 'recycle-release', openAcc);
      const c = sample.cars.find((x) => x.index === recStage.index);
      if (c && !c.parked && c.respawns > (recCar0?.respawns ?? 0)) {
        relCar = c;
        relStats = sample.traffic;
        relElapsed = Date.now() - t0;
        const blocker = sample.cars.find((x) => x.index === recStage.blockerIndex);
        relBlockerMoved = !!blocker && !blocker.parked && blocker.s > recStage.spawnS + 20;
        break;
      }
    }
  }
  check(
    'static open-route recycle: occupied entry defers respawn; release respawns into the free slot without overlap',
    !!recStage &&
      deferDelta >= 2 &&
      stayedParked &&
      blockerPresent &&
      released === true &&
      !!relCar &&
      !!relStats &&
      relElapsed <= 2500 &&
      relCar.visible === true &&
      relCar.dir === 1 &&
      relCar.lane === 0 &&
      relCar.s >= spawnS - 0.1 &&
      relCar.s <= spawnS + 15 &&
      relCar.lateral > 0.45 &&
      relBlockerMoved &&
      relStats.respawns > recWrap.before.respawns &&
      relStats.contacts === recWrap.before.contacts &&
      relStats.overlaps === 0,
    recStage
      ? `deferred +${deferDelta} over 1.7 s (parked ${stayedParked}, blocker ${blockerPresent}), release ${released} → respawn in ${relElapsed} ms at s ${n3(relCar?.s ?? NaN)} lane ${relCar?.lane} lateral ${n3(relCar?.lateral ?? NaN)}, blocker moved ${relBlockerMoved}`
      : 'stage unavailable',
  );

  let cleared = false;
  let clearMs = 0;
  let clearRemain = [];
  if (recStage && relCar) {
    const t0 = Date.now();
    while (Date.now() - t0 < 9000) {
      await sleep(150);
      const cars = await fleet();
      validateFleet(cars, 'spawn-clear', openAcc);
      const near = cars.filter(
        (x) => x.spline === recStage.splineId && !x.parked && x.s <= recStage.spawnS + 43.5,
      );
      clearRemain = near.map((x) => ({ i: x.index, s: +x.s.toFixed(1), dir: x.dir }));
      if (near.length === 0) {
        cleared = true;
        clearMs = Date.now() - t0;
        break;
      }
    }
  }
  check(
    'open-route released car drives off under its own power and clears the spawn window',
    !!recStage && cleared && openAcc.violations.length === 0 && openAcc.nan === 0,
    cleared
      ? `cleared in ${clearMs} ms (all non-parked cars s > ${n3(spawnS + 43.5)})`
      : `still occupied after 9 s: ${JSON.stringify(clearRemain)}`,
  );

  const connEnd = roadSidePoint(conn, conn.points.length - 3, 20);
  await teleport(connEnd[0], connEnd[1]);
  await sleep(260);
  const endWrap = await page.evaluate(() => {
    const s = window.__HD__.snapshot().traffic;
    const cars = window.__HD__.trafficLaneState(true);
    const before = {};
    for (const c of cars) before[c.index] = c.respawns;
    const res = window.__HD__.trafficStageScenario('routeEnd');
    return {
      res,
      before: res ? before[res.index] ?? 0 : 0,
      trafficBefore: { respawns: s.respawns, contacts: s.contacts, overlaps: s.overlaps },
    };
  });
  const endStage = endWrap.res;
  let seenParked = false;
  let parkedDrift = false;
  let parkedInfo = null;
  let respawnInfo = null;
  let endPrev = null;
  let endYawJumpMax = 0;
  let endMotionErr = 0;
  const endPhases = [];
  let endLast = null;
  if (endStage) {
    const t0 = Date.now();
    while (Date.now() - t0 < 15000) {
      await sleep(100);
      const cars = await fleet();
      validateFleet(cars, 'route-end', openAcc);
      const c = cars.find((x) => x.index === endStage.index);
      if (!c) break;
      endLast = c;
      const phKey = c.parked ? 'parked' : c.phase;
      if (endPhases[endPhases.length - 1] !== phKey) endPhases.push(phKey);
      if (!seenParked) {
        if (c.parked) {
          seenParked = true;
          parkedInfo = { s: c.s, yaw: c.yaw, visible: c.visible, timer: c.respawnTimer, dir: c.dir, respawns: c.respawns };
          if (endPrev && endPrev.dir === c.dir) {
            endYawJumpMax = Math.max(endYawJumpMax, Math.abs(wrapAngle(c.yaw - endPrev.yaw)));
          }
        } else if (endPrev && !endPrev.parked && endPrev.dir === c.dir && Math.abs(c.s - endPrev.s) < 6) {
          const dx = c.x - endPrev.x;
          const dz = c.z - endPrev.z;
          const dist = Math.hypot(dx, dz);
          if (dist > 0.25) {
            endMotionErr = Math.max(endMotionErr, Math.abs(wrapAngle(c.yaw - Math.atan2(dx, dz))));
          }
          if (Math.abs(c.s - endPrev.s) < 1.5) {
            endYawJumpMax = Math.max(endYawJumpMax, Math.abs(wrapAngle(c.yaw - endPrev.yaw)));
          }
        }
      } else if (!c.parked) {
        const neighbors = cars.filter(
          (x) => x.index !== c.index && x.spline === c.spline && !x.parked && Math.abs(x.s - c.s) < 40,
        ).length;
        respawnInfo = {
          s: c.s,
          visible: c.visible,
          dir: c.dir,
          yaw: c.yaw,
          tangentYaw: c.tangentYaw,
          lateralVel: c.lateralVel,
          speed: c.speed,
          lane: c.lane,
          phase: c.phase,
          respawns: c.respawns,
          neighbors,
          parkedYawDelta: Math.abs(wrapAngle(c.yaw - parkedInfo.yaw)),
        };
        break;
      } else if (
        Math.abs(c.s - parkedInfo.s) > 0.2 ||
        Math.abs(wrapAngle(c.yaw - parkedInfo.yaw)) > 0.1
      ) {
        parkedDrift = true;
      }
      endPrev = c;
    }
  }
  const endFinalTraffic = await trafficStats();
  const endYawErr = respawnInfo
    ? Math.abs(
        wrapAngle(
          respawnInfo.yaw -
            (respawnInfo.tangentYaw +
              Math.atan2(respawnInfo.lateralVel * respawnInfo.dir, Math.max(Math.abs(respawnInfo.speed), 1.5))),
        ),
      )
    : 99;
  check(
    'open-route routeEnd: car despawns at travel end without crossing lanes or U-turning in place',
    !!endStage &&
      endStage.mode === 'routeEnd' &&
      endStage.splineId === 'connector-origin' &&
      endStage.dir === 1 &&
      endStage.lane === 0 &&
      endStage.s > endStage.length - 90 &&
      endStage.s < endStage.length - 1 &&
      seenParked &&
      !!parkedInfo &&
      Math.abs(parkedInfo.s - endStage.length) < 8 &&
      parkedInfo.visible === false &&
      parkedInfo.dir === 1 &&
      !parkedDrift &&
      endYawJumpMax < 0.5,
    endStage && parkedInfo
      ? `${endStage.splineId} staged s ${n3(endStage.s)}/${n3(endStage.length)}, phases ${endPhases.join('→')}, parked s ${n3(parkedInfo.s)} hidden ${!parkedInfo.visible}, motion-yaw err ${n3(endMotionErr)}, yaw step max ${n3(endYawJumpMax)}, parked drift ${parkedDrift}`
      : `stage ${endStage ? 'found, no despawn seen' : 'unavailable'}`,
  );
  check(
    'open-route routeEnd: same-direction respawn at route start into the free slot (no U-turn flip)',
    !!endStage &&
      !!respawnInfo &&
      respawnInfo.dir === 1 &&
      Math.abs(respawnInfo.s - endStage.spawnS) < 2 &&
      respawnInfo.neighbors === 0 &&
      respawnInfo.lane === 0 &&
      respawnInfo.phase === 'cruise' &&
      respawnInfo.respawns === endWrap.before + 1 &&
      endYawErr <= 0.02 &&
      endFinalTraffic.respawns > endWrap.trafficBefore.respawns &&
      endFinalTraffic.contacts === endWrap.trafficBefore.contacts &&
      endFinalTraffic.overlaps === 0 &&
      openAcc.violations.length === 0 &&
      openAcc.overlaps === 0 &&
      openAcc.nan === 0,
    respawnInfo
      ? `respawn s ${n3(respawnInfo.s)} (spawnS ${endStage.spawnS}) dir ${respawnInfo.dir} lane ${respawnInfo.lane} phase ${respawnInfo.phase} visible ${respawnInfo.visible}, neighbors within 40 m: ${respawnInfo.neighbors}, yaw vs parked Δ ${n3(respawnInfo.parkedYawDelta)}, yaw formula err ${endYawErr.toExponential(1)}, open-route ${accDetail(openAcc)}${openAcc.violations.length ? ` | ${firstIssues(openAcc)}` : ''}`
      : `no respawn observed; parkedInfo ${JSON.stringify(parkedInfo)}, last ${endLast ? `s ${n3(endLast.s)} parked ${endLast.parked}` : 'none'}`,
  );

  /* ------------------------------------------------------- endless highway */
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'paused', null, { timeout: 3500 });
  await sleep(220);
  await page.locator('button[data-action="quit"]:visible').first().click();
  await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'title', null, { timeout: 5000 });
  await sleep(280);
  await page.locator('button[data-action="endless"]:visible').first().click();
  await page.waitForFunction(
    () => window.__HD__?.snapshot().world === 'endless' && window.__HD__.snapshot().mode === 'playing',
    null,
    { timeout: 12000 },
  );
  await page.waitForFunction(() => window.__HD__?.snapshot().endless.cars === 40, null, { timeout: 8000 });
  await sleep(700);

  const eInit = await page.evaluate(() => ({
    cars: window.__HD__.trafficLaneState(true),
    state: window.__HD__.snapshot().endless,
  }));
  const eInitAcc = makeAcc();
  validateFleet(eInit.cars, 'endless-spawn', eInitAcc);
  const eInitPlus = eInit.cars.filter((c) => c.dir === 1).length;
  const eInitMinus = eInit.cars.filter((c) => c.dir === -1).length;
  check(
    'endless fleet preserved (40 cars = 20 forward + 20 backward, 40 GLB)',
    eInit.cars.length === ENDLESS_CARS &&
      eInit.state.cars === ENDLESS_CARS &&
      eInit.state.forwardCars === 20 &&
      eInit.state.backwardCars === 20 &&
      eInit.state.glbCars === ENDLESS_CARS &&
      eInitPlus === 20 &&
      eInitMinus === 20,
    `cars ${eInit.state.cars}, forward ${eInit.state.forwardCars}, backward ${eInit.state.backwardCars}, glb ${eInit.state.glbCars}, visible ${eInit.state.visibleCars}, state lanes ${eInitPlus}/${eInitMinus}`,
  );
  const laneProfileOk = eInit.cars.every((c) => {
    const laneCenterOk = Math.abs(Math.abs(c.laneCenter) - ENDLESS_LANES[c.lane]) < 0.005;
    const widthOk = Math.abs(c.laneWidth - 19 / 6) < 0.004;
    const signOk = Math.sign(c.laneCenter) === c.dir;
    return c.lanesPerDir === 3 && c.lane >= 0 && c.lane < 3 && laneCenterOk && widthOk && signOk;
  });
  check(
    'endless lanes: 3 lanes/dir at [1.583, 4.75, 7.917] m on opposite sides, 0 overlaps/NaN',
    laneProfileOk &&
      eInitAcc.violations.length === 0 &&
      eInitAcc.overlaps === 0 &&
      eInitAcc.nan === 0 &&
      eInit.state.overlaps === 0,
    eInitAcc.violations.length ? firstIssues(eInitAcc) : accDetail(eInitAcc),
  );

  /* ------------------------------------------- endless staged lane change */
  const eLane = await stageEndless('lane');
  const eLaneAcc = makeAcc();
  const eLanePhases = [];
  let eLanePrevPhase = '';
  let eLaneWorst = 0;
  let eLaneKind = '';
  let eLaneTilt = 0;
  let eLaneFormula = 0;
  let eLaneMotion = 0;
  let eLanePrev = null;
  let eLaneDone = false;
  let eLaneLast = null;
  let eLaneContacts = 0;
  let eLaneOverlapsState = 0;
  let eLaneFinalState = null;
  if (eLane.res) {
    const res = eLane.res;
    const t0 = Date.now();
    while (Date.now() - t0 < 4500) {
      await sleep(70);
      const sample = await page.evaluate(() => ({
        cars: window.__HD__.trafficLaneState(true),
        state: window.__HD__.snapshot().endless,
      }));
      const cars = sample.cars;
      const state = sample.state;
      eLaneFinalState = state;
      validateFleet(cars, 'endless-lane', eLaneAcc);
      if (state.overlaps !== 0) eLaneOverlapsState = Math.max(eLaneOverlapsState, state.overlaps);
      if (state.npcContacts !== eLane.before.npcContacts) {
        eLaneContacts = Math.max(eLaneContacts, state.npcContacts - eLane.before.npcContacts);
      }
      const c = cars.find((x) => x.index === res.index);
      if (!c) break;
      eLaneLast = c;
      if (c.phase !== eLanePrevPhase) {
        eLanePhases.push(c.phase);
        eLanePrevPhase = c.phase;
      }
      if (c.phase === 'signal' || c.phase === 'change') {
        const d = clearanceDeficit(c, cars, 0, 0);
        if (d.worst > eLaneWorst) {
          eLaneWorst = d.worst;
          eLaneKind = `${d.kind}@${c.phase}`;
        }
      }
      if (c.phase === 'change') {
        eLaneTilt = Math.max(eLaneTilt, Math.abs(wrapAngle(c.yaw - c.tangentYaw)));
        const v = Math.max(Math.abs(c.speed), 1.5);
        eLaneFormula = Math.max(
          eLaneFormula,
          Math.abs(wrapAngle(c.yaw - (c.tangentYaw + Math.atan2(c.lateralVel * c.dir, v)))),
        );
        if (eLanePrev && eLanePrev.phase === 'change' && Math.abs(c.s - eLanePrev.s) > 0.02 && Math.abs(c.s - eLanePrev.s) < 14) {
          const heading = Math.atan2(c.x - eLanePrev.x, c.z - eLanePrev.z);
          eLaneMotion = Math.max(eLaneMotion, Math.abs(wrapAngle(c.yaw - heading)));
        }
      }
      eLanePrev = c;
      if (
        eLanePhases.includes('change') &&
        c.phase === 'cruise' &&
        c.targetLane !== res.lane &&
        c.lane === c.targetLane &&
        Math.abs(c.targetLane - res.lane) === 1
      ) {
        eLaneDone = true;
        break;
      }
    }
  }
  check(
    'endless staged lane change: signal → change → cruise into the target lane',
    !!eLane.res &&
      eLane.res.mode === 'lane' &&
      eLane.res.dir === 1 &&
      eLane.res.lane === 1 &&
      Math.abs(eLane.res.laneCenter - 4.75) < 0.01 &&
      eLaneDone &&
      !!eLaneLast &&
      eLaneLast.phase === 'cruise' &&
      eLaneLast.lane === eLaneLast.targetLane &&
      eLaneLast.recoveryLane === eLaneLast.lane &&
      Math.abs(eLaneLast.targetLane - eLane.res.lane) === 1 &&
      Math.abs(eLaneLast.laneOffset) < 0.12 &&
      !!eLaneFinalState &&
      eLaneFinalState.npcLaneChanges > eLane.before.npcLaneChanges &&
      !!eLane.beforeCar &&
      (eLaneLast?.laneChanges ?? 0) > eLane.beforeCar.laneChanges,
    eLane.res && eLaneLast
      ? `#${eLane.res.index} lane ${eLane.res.lane}→${eLaneLast.lane} (target ${eLaneLast.targetLane}), phases ${eLanePhases.join('→')}, offset ${n3(eLaneLast.laneOffset)}, npcLaneChanges +${(eLaneFinalState?.npcLaneChanges ?? 0) - eLane.before.npcLaneChanges}`
      : `stage ${eLane.res ? 'found' : 'unavailable'}`,
  );
  check(
    'endless staged lane change: full clearance, no collision/overlap, yaw follows path',
    !!eLane.res &&
      eLanePhases.includes('signal') &&
      eLanePhases.includes('change') &&
      eLaneWorst <= 1e-6 &&
      eLaneTilt > 0.03 &&
      eLaneFormula <= 0.02 &&
      eLaneMotion <= 0.15 &&
      eLaneContacts === 0 &&
      eLaneOverlapsState === 0 &&
      eLaneAcc.violations.length === 0 &&
      eLaneAcc.overlaps === 0 &&
      eLaneAcc.nan === 0,
    `worst clearance deficit ${n3(eLaneWorst)}${eLaneKind ? ` (${eLaneKind})` : ''}, tilt Δyaw ${n3(eLaneTilt)}, yaw formula err ${eLaneFormula.toExponential(1)}, motion-yaw err ${n3(eLaneMotion)}, contacts ${eLaneContacts}, ${accDetail(eLaneAcc)}${eLaneAcc.violations.length ? ` | ${firstIssues(eLaneAcc)}` : ''}`,
  );

  /* ------------------------------------------------ endless staged recover */
  const eRec = await stageEndless('recover');
  const eRecAcc = makeAcc();
  const eRecPhases = [];
  let eRecPrevPhase = '';
  let eRecTilt = 0;
  let eRecFormula = 0;
  let eRecMotion = 0;
  let eRecPrev = null;
  let eRecDone = false;
  let eRecLast = null;
  let eRecContacts = 0;
  let eRecOverlapsState = 0;
  let eRecFinalState = null;
  let eRecMaxOff = 0;
  if (eRec.res) {
    const res = eRec.res;
    const t0 = Date.now();
    while (Date.now() - t0 < 3400) {
      await sleep(70);
      const sample = await page.evaluate(() => ({
        cars: window.__HD__.trafficLaneState(true),
        state: window.__HD__.snapshot().endless,
      }));
      const cars = sample.cars;
      const state = sample.state;
      eRecFinalState = state;
      validateFleet(cars, 'endless-recover', eRecAcc);
      if (state.overlaps !== 0) eRecOverlapsState = Math.max(eRecOverlapsState, state.overlaps);
      if (state.npcContacts !== eRec.before.npcContacts) {
        eRecContacts = Math.max(eRecContacts, state.npcContacts - eRec.before.npcContacts);
      }
      const c = cars.find((x) => x.index === res.index);
      if (!c) break;
      eRecLast = c;
      eRecMaxOff = Math.max(eRecMaxOff, Math.abs(c.laneOffset));
      if (c.phase !== eRecPrevPhase) {
        eRecPhases.push(c.phase);
        eRecPrevPhase = c.phase;
      }
      if (c.phase === 'recover') {
        eRecTilt = Math.max(eRecTilt, Math.abs(wrapAngle(c.yaw - c.tangentYaw)));
        const v = Math.max(Math.abs(c.speed), 1.5);
        eRecFormula = Math.max(
          eRecFormula,
          Math.abs(wrapAngle(c.yaw - (c.tangentYaw + Math.atan2(c.lateralVel * c.dir, v)))),
        );
        if (eRecPrev && eRecPrev.phase === 'recover' && Math.abs(c.s - eRecPrev.s) > 0.02 && Math.abs(c.s - eRecPrev.s) < 14) {
          const heading = Math.atan2(c.x - eRecPrev.x, c.z - eRecPrev.z);
          eRecMotion = Math.max(eRecMotion, Math.abs(wrapAngle(c.yaw - heading)));
        }
      }
      eRecPrev = c;
      if (eRecPhases.includes('recover') && c.phase === 'cruise' && c.lane === res.lane && Math.abs(c.laneOffset) < 0.05) {
        eRecDone = true;
        break;
      }
    }
  }
  check(
    'endless staged recover: displaced car returns to its legal lane centre (lane/slot consistent)',
    !!eRec.res &&
      eRec.res.mode === 'recover' &&
      eRec.res.dir === 1 &&
      eRec.res.lane === 1 &&
      Math.abs(eRec.res.laneCenter - 4.75) < 0.01 &&
      eRecDone &&
      !!eRecLast &&
      eRecLast.phase === 'cruise' &&
      eRecLast.lane === eRec.res.lane &&
      eRecLast.targetLane === eRec.res.lane &&
      Math.abs(eRecLast.laneOffset) < 0.05 &&
      eRecMaxOff > 0.2 &&
      !!eRecFinalState &&
      eRecFinalState.npcRecoveries > eRec.before.npcRecoveries &&
      !!eRec.beforeCar &&
      (eRecLast?.recoveries ?? 0) > eRec.beforeCar.recoveries,
    eRec.res && eRecLast
      ? `#${eRec.res.index} lane ${eRecLast.lane} centre ${n3(eRecLast.laneCenter)}, phases ${eRecPhases.join('→')}, peak offset ${n3(eRecMaxOff)} → final ${n3(eRecLast.laneOffset)}, npcRecoveries +${(eRecFinalState?.npcRecoveries ?? 0) - eRec.before.npcRecoveries}`
      : `stage ${eRec.res ? 'found' : 'unavailable'}`,
  );
  check(
    'endless staged recover: yaw follows recovery path, no overlap/contact',
    !!eRec.res &&
      eRecPhases.includes('recover') &&
      eRecTilt > 0.02 &&
      eRecFormula <= 0.02 &&
      eRecMotion <= 0.15 &&
      eRecContacts === 0 &&
      eRecOverlapsState === 0 &&
      eRecAcc.violations.length === 0 &&
      eRecAcc.overlaps === 0 &&
      eRecAcc.nan === 0,
    `tilt Δyaw ${n3(eRecTilt)}, yaw formula err ${eRecFormula.toExponential(1)}, motion-yaw err ${n3(eRecMotion)}, contacts ${eRecContacts}, ${accDetail(eRecAcc)}${eRecAcc.violations.length ? ` | ${firstIssues(eRecAcc)}` : ''}`,
  );

  /* ----------------------------------------------- endless staged recycle */
  const eCyc = await stageEndless('recycle');
  const eCycAcc = makeAcc();
  let eCycSamples = 0;
  let eCycFirst = null;
  let eCycLast = null;
  let eCycFinalState = null;
  let eCycOverlapsState = 0;
  let eCycContacts = 0;
  let eCycEntered = false;
  let eCycBlockers = { lane0: false, lane1: false };
  if (eCyc.res) {
    const res = eCyc.res;
    // Capture the staged blockers from the synchronous post-stage snapshot,
    // not the first polled sample: under remote latencies the blocking cars
    // have already driven out of the +-16 m window by the time the poll runs.
    const staged = eCyc.cars ?? [];
    const near = staged.filter(
      (x) => x.index !== res.index && x.dir === 1 && !x.parked && Math.abs(x.s - res.s) < 16,
    );
    eCycBlockers = {
      lane0: near.some((x) => x.lane === 0),
      lane1: near.some((x) => x.lane === 1),
    };
    const t0 = Date.now();
    while (Date.now() - t0 < 3200) {
      await sleep(70);
      const sample = await page.evaluate(() => ({
        cars: window.__HD__.trafficLaneState(true),
        state: window.__HD__.snapshot().endless,
      }));
      const cars = sample.cars;
      const state = sample.state;
      validateFleet(cars, 'endless-recycle', eCycAcc);
      if (state.overlaps !== 0) eCycOverlapsState = Math.max(eCycOverlapsState, state.overlaps);
      if (state.npcContacts !== eCyc.before.npcContacts) {
        eCycContacts = Math.max(eCycContacts, state.npcContacts - eCyc.before.npcContacts);
      }
      eCycFinalState = state;
      const c = cars.find((x) => x.index === res.index);
      if (!c) break;
      eCycSamples++;
      eCycLast = c;
      if (eCycSamples === 1) eCycFirst = c;
      if (c.s < res.s + 40 && c.lane === 2 && c.phase === 'cruise') eCycEntered = true;
      if (eCycEntered && eCycSamples >= 6) break;
    }
  }
  check(
    'endless staged recycle: free lane picked beside occupied entry lanes, no overlap',
    !!eCyc.res &&
      eCyc.res.mode === 'recycle' &&
      eCyc.res.dir === 1 &&
      eCyc.res.lane === 2 &&
      Math.abs(eCyc.res.laneCenter - ENDLESS_LANES[2]) < 0.01 &&
      eCycEntered &&
      eCycSamples >= 6 &&
      !!eCycFirst &&
      eCycFirst.lane === 2 &&
      Math.abs(eCycFirst.laneCenter - ENDLESS_LANES[2]) < 0.01 &&
      Math.abs(eCycFirst.laneOffset) < 0.08 &&
      eCycFirst.s >= eCyc.res.s &&
      eCycFirst.s < eCyc.res.s + 40 &&
      eCycFirst.phase === 'cruise' &&
      eCycBlockers.lane0 &&
      eCycBlockers.lane1 &&
      !!eCycLast &&
      eCycLast.lane === 2 &&
      Math.abs(eCycLast.laneOffset) < 0.08 &&
      !!eCycFinalState &&
      eCycFinalState.npcRecycles > eCyc.before.npcRecycles &&
      !!eCyc.beforeCar &&
      (eCycLast?.respawns ?? 0) > eCyc.beforeCar.respawns &&
      eCycContacts === 0 &&
      eCycOverlapsState === 0 &&
      eCycAcc.violations.length === 0 &&
      eCycAcc.overlaps === 0 &&
      eCycAcc.nan === 0,
    eCyc.res && eCycFirst && eCycLast
      ? `entry base s ${n3(eCyc.res.s)}, blockers lane0 ${eCycBlockers.lane0}/lane1 ${eCycBlockers.lane1}; recycled #${eCycFirst.index} lane ${eCycFirst.lane} centre ${n3(eCycFirst.laneCenter)} offset ${n3(eCycFirst.laneOffset)} → offset ${n3(eCycLast.laneOffset)} over ${eCycSamples} samples; npcRecycles +${(eCycFinalState?.npcRecycles ?? 0) - eCyc.before.npcRecycles}; ${accDetail(eCycAcc)}${eCycAcc.violations.length ? ` | ${firstIssues(eCycAcc)}` : ''}`
      : `stage ${eCyc.res ? `${eCyc.res.spline ?? 'ok'} lane ${eCyc.res.lane}` : 'unavailable'}`,
  );

  /* ----------------------------------------------- endless staged contact */
  const eCon = await stageEndless('contact');
  const eConAcc = makeAcc();
  let eConContactsSeen = 0;
  let eConSeen = false;
  let eConSamplesAfter = 0;
  let eConFinalState = null;
  let eConOverlapsState = 0;
  let eConA = null;
  let eConB = null;
  if (eCon.res) {
    const res = eCon.res;
    const t0 = Date.now();
    while (Date.now() - t0 < 3000) {
      await sleep(70);
      const sample = await page.evaluate(() => ({
        cars: window.__HD__.trafficLaneState(true),
        state: window.__HD__.snapshot().endless,
      }));
      const cars = sample.cars;
      const state = sample.state;
      validateFleet(cars, 'endless-contact', eConAcc);
      if (state.overlaps !== 0) eConOverlapsState = Math.max(eConOverlapsState, state.overlaps);
      const delta = state.npcContacts - eCon.before.npcContacts;
      if (delta > 0) {
        eConContactsSeen = Math.max(eConContactsSeen, delta);
        eConSeen = true;
      }
      const a = cars.find((x) => x.index === res.index) ?? null;
      const b = cars.find((x) => x.index === res.partnerIndex) ?? null;
      if (a) eConA = a;
      if (b) eConB = b;
      if (eConSeen) {
        if (a && b && satOverlap(a, b)) note(eConAcc, 'staged contact pair still overlaps');
        eConSamplesAfter++;
        if (eConSamplesAfter >= 8) {
          eConFinalState = state;
          break;
        }
      }
    }
  }
  check(
    'endless staged contact: SAT resolver separates cars with no residual overlap',
    !!eCon.res &&
      eCon.res.mode === 'contact' &&
      eCon.res.dir === 1 &&
      eCon.res.partnerIndex >= 0 &&
      eConContactsSeen >= 1 &&
      eConSamplesAfter >= 8 &&
      !!eConFinalState &&
      eConOverlapsState === 0 &&
      !!eConA &&
      !!eConB &&
      eConA.dir === 1 &&
      eConB.dir === 1 &&
      eConA.lane >= 0 &&
      eConA.lane < 3 &&
      eConB.lane >= 0 &&
      eConB.lane < 3 &&
      eConAcc.violations.length === 0 &&
      eConAcc.overlaps === 0 &&
      eConAcc.nan === 0,
    eCon.res
      ? `#${eCon.res.index} + #${eCon.res.partnerIndex} at s ${n3(eCon.res.s)}, npcContacts +${eConContactsSeen}, ${eConSamplesAfter} clean samples after hit (lanes ${eConA?.lane}/${eConB?.lane}, phases ${eConA?.phase}/${eConB?.phase}), ${accDetail(eConAcc)}${eConAcc.violations.length ? ` | ${firstIssues(eConAcc)}` : ''}`
      : 'stage unavailable',
  );

  /* --------------------------------------------------- endless staged blind */
  await sleep(260);
  const eBlind = await stageEndless('blind');
  const eBlindAcc = makeAcc();
  let eBlindSamples = 0;
  let eBlindStay = false;
  let eBlindLast = null;
  let eBlindOverlapsState = 0;
  let eBlindContacts = 0;
  let eBlindInitDef = null;
  if (eBlind.res) {
    const res = eBlind.res;
    // Synchronous post-stage fleet snapshot: avoids losing the staged
    // alongside blockers to remote evaluate latency.
    const initial =
      eBlind.cars ?? (await page.evaluate(() => window.__HD__.trafficLaneState(true)));
    validateFleet(initial, 'endless-blind-init', eBlindAcc);
    const me0 = initial.find((c) => c.index === res.index);
    if (me0) {
      const d2 = laneDeficit(me0, initial, 2, 0, 0);
      const d0 = laneDeficit(me0, initial, 0, 0, 0);
      eBlindInitDef = {
        lane2: +d2.worst.toFixed(2),
        kind2: d2.kind,
        lane0: +d0.worst.toFixed(2),
        kind0: d0.kind,
      };
    }
    eBlindStay = true;
    const t0 = Date.now();
    // Hold for at least 1.8 s and at least 10 polled samples even when each
    // remote page.evaluate() round-trip is slower than the 100 ms poll.
    while (Date.now() - t0 < 1800 || eBlindSamples < 10) {
      if (Date.now() - t0 > 4500) break;
      await sleep(100);
      const sample = await page.evaluate(() => ({
        cars: window.__HD__.trafficLaneState(true),
        state: window.__HD__.snapshot().endless,
      }));
      const cars = sample.cars;
      const state = sample.state;
      validateFleet(cars, 'endless-blind', eBlindAcc);
      if (state.overlaps !== 0) eBlindOverlapsState = Math.max(eBlindOverlapsState, state.overlaps);
      if (state.npcContacts !== eBlind.before.npcContacts) {
        eBlindContacts = Math.max(eBlindContacts, state.npcContacts - eBlind.before.npcContacts);
      }
      const c = cars.find((x) => x.index === res.index);
      if (!c) {
        eBlindStay = false;
        break;
      }
      eBlindLast = c;
      eBlindSamples++;
      if (c.phase !== 'cruise' || c.lane !== 1 || c.targetLane !== 1) eBlindStay = false;
    }
  }
  check(
    'endless staged blind spot: adjacent lanes occupied alongside → holds lane, never signals or commits',
    !!eBlind.res &&
      eBlind.res.mode === 'blind' &&
      eBlind.res.dir === 1 &&
      eBlind.res.lane === 1 &&
      Math.abs(eBlind.res.laneCenter - 4.75) < 0.01 &&
      !!eBlindInitDef &&
      eBlindInitDef.lane2 > 1 &&
      eBlindInitDef.lane0 > 1 &&
      eBlindStay &&
      eBlindSamples >= 10 &&
      !!eBlindLast &&
      eBlindLast.phase === 'cruise' &&
      eBlindLast.lane === 1 &&
      eBlindLast.targetLane === 1 &&
      !!eBlind.beforeCar &&
      eBlindLast.laneChanges === eBlind.beforeCar.laneChanges &&
      eBlindContacts === 0 &&
      eBlindOverlapsState === 0 &&
      eBlindAcc.violations.length === 0 &&
      eBlindAcc.overlaps === 0 &&
      eBlindAcc.nan === 0,
    eBlind.res
      ? `initial deficits lane0 ${eBlindInitDef?.lane0} (${eBlindInitDef?.kind0}) / lane2 ${eBlindInitDef?.lane2} (${eBlindInitDef?.kind2}); held lane ${eBlindLast?.lane} target ${eBlindLast?.targetLane} phase ${eBlindLast?.phase} over ${eBlindSamples} samples, laneChanges Δ ${(eBlindLast?.laneChanges ?? 0) - (eBlind.beforeCar?.laneChanges ?? 0)}, ${accDetail(eBlindAcc)}${eBlindAcc.violations.length ? ` | ${firstIssues(eBlindAcc)}` : ''}`
      : 'stage unavailable',
  );

  /* ------------------------------------------- endless natural soak (14 s) */
  await sleep(300);
  const soakStart = await endlessState();
  const soakAcc = makeAcc();
  const soakT0 = Date.now();
  let naturalSignals = 0;
  let naturalChanges = 0;
  let naturalWorst = 0;
  let naturalKind = '';
  let soakSamples = 0;
  let soakOverlapsState = 0;
  let soakContactsState = 0;
  while (Date.now() - soakT0 < 14000) {
    await sleep(100);
    const sample = await page.evaluate(() => ({
      cars: window.__HD__.trafficLaneState(true),
      state: window.__HD__.snapshot().endless,
    }));
    const cars = sample.cars;
    const state = sample.state;
    validateFleet(cars, 'endless-soak', soakAcc);
    if (state.overlaps !== 0) soakOverlapsState = Math.max(soakOverlapsState, state.overlaps);
    if (state.npcContacts !== soakStart.npcContacts) {
      soakContactsState = Math.max(soakContactsState, state.npcContacts - soakStart.npcContacts);
    }
    for (const c of cars) {
      if (c.phase === 'signal' || c.phase === 'change') {
        if (c.phase === 'signal') naturalSignals++;
        else naturalChanges++;
        const d = clearanceDeficit(c, cars, 0, 0);
        if (d.worst > naturalWorst) {
          naturalWorst = d.worst;
          naturalKind = `${d.kind}@${c.phase}#${c.index}`;
        }
        if (d.worst > 1e-6) {
          note(soakAcc, `unsafe natural ${c.phase} #${c.index} deficit ${n3(d.worst)} (${d.kind})`);
        }
      }
    }
    soakSamples++;
  }
  const endlessSoakMs = Date.now() - soakT0;
  soakMs += endlessSoakMs;
  const soakEnd = await endlessState();
  check(
    'endless natural soak: lane changes only with full clearance, 0 overlaps/contacts, yaw follows path',
    soakSamples > 100 &&
      naturalChanges > 0 &&
      naturalWorst <= 1e-6 &&
      soakContactsState === 0 &&
      soakOverlapsState === 0 &&
      soakAcc.violations.length === 0 &&
      soakAcc.overlaps === 0 &&
      soakAcc.nan === 0 &&
      soakEnd.overlaps === 0 &&
      soakAcc.maxFormulaErr <= 0.02,
    `soak ${n3(endlessSoakMs / 1000)} s (${soakSamples} samples), natural signal samples ${naturalSignals}, change samples ${naturalChanges}, worst clearance deficit ${n3(naturalWorst)}${naturalKind ? ` (${naturalKind})` : ''}, npcLaneChanges ${soakStart.npcLaneChanges}→${soakEnd.npcLaneChanges}, contacts Δ${soakContactsState}, ${accDetail(soakAcc)}${soakAcc.violations.length ? ` | ${firstIssues(soakAcc)}` : ''}`,
  );

  check(
    'combined fleet soak ≥ 30 s: 0 SAT overlaps, 0 side/lane violations',
    soakMs >= 30000 &&
      staticAcc.violations.length === 0 &&
      staticAcc.overlaps === 0 &&
      staticAcc.nan === 0 &&
      openAcc.violations.length === 0 &&
      openAcc.overlaps === 0 &&
      soakAcc.violations.length === 0 &&
      soakAcc.overlaps === 0,
    `total soak ${n3(soakMs / 1000)} s; static ${staticAcc.samples} samples/0 overlaps, open-route ${openAcc.samples} samples/${openAcc.overlaps} overlaps, endless ${soakAcc.samples} samples/${soakAcc.overlaps} overlaps`,
  );
} catch (err) {
  console.error(err?.stack ?? String(err));
  check('qa-lanes completed without runtime error', false, String(err?.message ?? err));
} finally {
  try {
    await browser.close();
  } catch {
    /* ignore cleanup errors */
  }
}

const failed = checks.filter((c) => !c.ok);
if (issues.length > 0) console.log('console issues:', JSON.stringify(issues.slice(0, 5)));
if (failed.length > 0 || issues.length > 0 || checks.length === 0) {
  console.log(`LANES QA FAIL — ${failed.length} check(s), ${issues.length} console issue(s)`);
  process.exitCode = 1;
} else {
  console.log(`LANES QA PASS — ${checks.length} checks, 0 console issues`);
}





