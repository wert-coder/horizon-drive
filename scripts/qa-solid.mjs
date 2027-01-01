// Solidity & anti-phasing acceptance (W17): schema v2 colliders, swept
// two-circle body solver, guardrails, boundary barrier ring, geometry-matched
// props, moving colliders, wildlife, camera clearance, substep budget and
// long NPC-vs-static soak for both the static world and the Endless Highway.
//
//   npm run preview
//   node scripts/qa-solid.mjs [url]
import { chromium } from 'playwright-core';
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { installHelpers } from './qa-solid-lib.mjs';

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
const J = (v) => JSON.stringify(v);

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

await page.goto(url, { waitUntil: 'load' });
await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'title', null, { timeout: 20000 });
await page.locator('button[data-action="new"]:visible').first().click();
await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'playing', null, { timeout: 10000 });
await page.waitForTimeout(350);
await page.evaluate(installHelpers);
await page.evaluate(() => window.__HD__.simPause(true));

/* ====================================================================== A */
/* Static world invariants: fleets, collider census, boundary ring info,
 * guardrail capsules outside the asphalt with positive margin. */

const A = await page.evaluate(() => {
  const hd = window.__HD__;
  const s = hd.snapshot();
  const all = hd.collidersBy({ world: 'static', limit: 30000 });
  const census = {};
  for (const c of all) {
    const k = `${c.tag}|${c.kind}|${c.shape}`;
    census[k] = (census[k] || 0) + 1;
  }
  const boundary = hd.collidersBy({ world: 'static', tag: 'boundary', limit: 20 });
  const info = hd.boundaryInfo();

  // Dense road polylines (3 m samples) + spatial grid for rail clearance.
  const roads = hd.roadPoints(1);
  const CELL = 40;
  const grid = new Map();
  let segCount = 0;
  for (const r of roads) {
    const pts = r.points;
    for (let i = 0; i + 1 < pts.length; i++) {
      const ax = pts[i][0];
      const az = pts[i][1];
      const bx = pts[i + 1][0];
      const bz = pts[i + 1][1];
      const seg = [ax, az, bx, bz, r.width * 0.5];
      segCount++;
      const x0 = Math.floor(Math.min(ax, bx) / CELL);
      const x1 = Math.floor(Math.max(ax, bx) / CELL);
      const z0 = Math.floor(Math.min(az, bz) / CELL);
      const z1 = Math.floor(Math.max(az, bz) / CELL);
      for (let ix = x0; ix <= x1; ix++) {
        for (let iz = z0; iz <= z1; iz++) {
          const key = `${ix},${iz}`;
          let arr = grid.get(key);
          if (!arr) {
            arr = [];
            grid.set(key, arr);
          }
          arr.push(seg);
        }
      }
    }
  }
  const segClosest = (px, pz, ax, az, bx, bz) => {
    const abx = bx - ax;
    const abz = bz - az;
    const l2 = abx * abx + abz * abz;
    let t = l2 > 1e-9 ? ((px - ax) * abx + (pz - az) * abz) / l2 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    return [ax + abx * t, az + abz * t];
  };
  const roadClearance = (px, pz) => {
    const cx = Math.floor(px / CELL);
    const cz = Math.floor(pz / CELL);
    let best = Infinity;
    let rp = null;
    for (let ix = cx - 1; ix <= cx + 1; ix++) {
      for (let iz = cz - 1; iz <= cz + 1; iz++) {
        const arr = grid.get(`${ix},${iz}`);
        if (!arr) continue;
        for (const g of arr) {
          const c = segClosest(px, pz, g[0], g[1], g[2], g[3]);
          const d = Math.hypot(px - c[0], pz - c[1]) - g[4];
          if (d < best) {
            best = d;
            rp = c;
          }
        }
      }
    }
    return { clear: best, rx: rp ? rp[0] : 0, rz: rp ? rp[1] : 0 };
  };
  const rails = all.filter((c) => c.tag === 'guardrail' && c.shape === 'capsule');
  let minClear = Infinity;
  let minRail = null;
  let railBad = 0;
  for (const r of rails) {
    const mx = (r.ax + r.bx) * 0.5;
    const mz = (r.az + r.bz) * 0.5;
    const rc = roadClearance(mx, mz);
    const clear = rc.clear - r.radius;
    if (clear < minClear) {
      minClear = clear;
      minRail = { id: r.id, x: +mx.toFixed(1), z: +mz.toFixed(1), clear: +clear.toFixed(3), r: r.radius };
    }
    if (clear < 1.0) railBad++;
  }
  return {
    traffic: { cars: s.traffic.cars, routes: s.traffic.routes, visible: s.traffic.visible, overlaps: s.traffic.overlaps },
    wildlife: { deer: s.wildlife.deer, birds: s.wildlife.birds },
    census,
    total: all.length,
    boundary: boundary.map((c) => ({ id: c.id, x: c.x, z: c.z, ax: c.ax, az: c.az, bx: c.bx, bz: c.bz, r: c.radius, yMin: c.yMin, yMax: c.yMax, kind: c.kind, tag: c.tag, shape: c.shape })),
    info,
    blockers: hd.roadwayBlockers(),
    railCount: rails.length,
    railSample: rails.slice(0, 1).map((r) => ({ id: r.id, r: r.radius, yMin: r.yMin, yMax: r.yMax, kind: r.kind })),
    minRailClear: +minClear.toFixed(3),
    minRail,
    railBad,
    segCount,
  };
});

check('roadwayBlockers() === 0 (continuous ribbon clearance)', A.blockers === 0, `blockers=${A.blockers}`);
check('static traffic fleet preserved', A.traffic.cars === 96 && A.traffic.routes >= 8, J(A.traffic));
check('wildlife counts preserved (24 deer / 54 birds)', A.wildlife.deer === 24 && A.wildlife.birds === 54, J(A.wildlife));
const bIds = A.boundary.map((b) => b.id).sort();
const bOk =
  A.boundary.length === 4 &&
  J(bIds) === J(['boundary-+x', 'boundary-+z', 'boundary--x', 'boundary--z']) &&
  A.boundary.every((b) => b.shape === 'capsule' && b.tag === 'boundary' && b.kind === 'rock' && b.yMin <= -150 && b.yMax >= 300);
check('boundary ring: 4 visible-barrier capsules (kind rock / tag boundary, full height)', bOk, J(A.boundary.map((b) => ({ id: b.id, r: b.r, y0: b.yMin, y1: b.yMax, ax: b.ax, az: b.az }))));
const expectedInfo = { limit: 3060, playableHalf: 3058.8, innerPosX: 3060, innerNegX: -3060, innerPosZ: 3060, innerNegZ: -3060 };
check('boundaryInfo() matches barrier geometry (±3060 / playableHalf 3058.8)', J(A.info) === J(expectedInfo), J(A.info));
const boundaryFaceOk = A.boundary.every((b) => {
  if (b.id === 'boundary-+x') return Math.abs(b.ax - (3060 + b.r)) < 0.01 && Math.abs(b.bx - (3060 + b.r)) < 0.01;
  if (b.id === 'boundary--x') return Math.abs(b.ax - (-3060 - b.r)) < 0.01 && Math.abs(b.bx - (-3060 - b.r)) < 0.01;
  if (b.id === 'boundary-+z') return Math.abs(b.az - (3060 + b.r)) < 0.01 && Math.abs(b.bz - (3060 + b.r)) < 0.01;
  return Math.abs(b.az - (-3060 - b.r)) < 0.01 && Math.abs(b.bz - (-3060 - b.r)) < 0.01;
});
check('boundary capsule inner faces sit exactly on ±3060', boundaryFaceOk, `wall radii=${J([...new Set(A.boundary.map((b) => +b.r.toFixed(3)))])}`);
check(
  'static guardrail capsules (r 0.05) outside asphalt with positive margin',
  A.railCount >= 4000 && A.railSample[0]?.r === 0.05 && A.minRailClear >= 1.0 && A.railBad === 0,
  `rails=${A.railCount} minClear=${A.minRailClear} m bad=${A.railBad} (${J(A.minRail)})`,
);
const censusOk =
  (A.census['building|building|obb'] ?? 0) >= 80 &&
  (A.census['building|building|circle'] ?? 0) >= 4 &&
  (A.census['pole|pole|obb'] ?? 0) >= 3 &&
  (A.census['bench|rock|obb'] ?? 0) === 4 &&
  (A.census['wall|rock|capsule'] ?? 0) === 32 &&
  (A.census['bale|rock|circle'] ?? 0) === 26 &&
  (A.census['tree|tree|circle'] ?? 0) >= 3000 &&
  (A.census['rock|rock|circle'] ?? 0) >= 500 &&
  (A.census['guardrail|pole|capsule'] ?? 0) >= 4000;
check('static collider census uses geometry-matched shapes', censusOk, `total=${A.total} ${J(A.census)}`);

/* ====================================================================== B */
/* Body-accurate probes: nose and tail circles into tree / rock / delineator
 * (pole) / building face / building corner. Penetration <= 0.05 m, real
 * unit normal pointing obstacle -> car, kind + collider id from the impact. */

const B = await page.evaluate(() => {
  const hd = window.__HD__;
  const Q = window.__QA__;
  hd.simPause(true);
  hd.setTrafficEnabled(false);
  hd.stageMover(null);
  const all = hd.collidersBy({ world: 'static', limit: 30000 });
  const byId = (id) => all.find((c) => c.id === id) ?? null;
  const apInfo = (ap) => ({
    yaw: +ap.yaw.toFixed(4),
    startX: +ap.startX.toFixed(3),
    startZ: +ap.startZ.toFixed(3),
    spread: +ap.spread.toFixed(2),
  });
  const probe = (target, aopts) => {
    if (!target) return { ok: false };
    const ap = Q.findApproach(target, aopts ?? {});
    if (!ap.ok) return { ok: false };
    return {
      ok: true,
      id: target.id,
      shape: target.shape,
      ap: apInfo(ap),
      nose: Q.runProbe(ap, {}),
      tail: Q.runProbe(ap, { reverse: true }),
    };
  };
  const res = {};
  res.tree2 = probe(byId('tree-2'));
  res.tree3 = probe(byId('tree-3'));
  // Mountain-placed rocks/turbines sit on slopes; allow the local grade spread.
  res.rock4 = probe(byId('rock-4'), { runup: 5, spreadMax: 4 });
  res.rock5 = probe(byId('rock-5'), { runup: 5 });
  res.delineator0 = probe(byId('delineator-0'), { runup: 5 });
  const dels = hd
    .collidersBy({ world: 'static', tag: 'pole', shape: 'circle', limit: 3000 })
    .filter((c) => (c.id ?? '').startsWith('delineator-'));
  let del2 = null;
  for (let i = 5; i < dels.length && i < 500 && !del2; i += 7) {
    const ap = Q.findApproach(dels[i], { runup: 5 });
    if (!ap.ok) continue;
    const nose = Q.runProbe(ap, {});
    if (nose.first?.colliderId === dels[i].id && nose.first?.kind === 'pole') {
      del2 = {
        ok: true,
        id: dels[i].id,
        shape: dels[i].shape,
        ap: apInfo(ap),
        nose,
        tail: Q.runProbe(ap, { reverse: true }),
      };
    }
  }
  res.delineator2 = del2;
  const blds = hd.collidersBy({ world: 'static', tag: 'building', shape: 'obb', limit: 200 });
  let bld = null;
  let bldAp = null;
  for (const t of blds) {
    const yaw = t.yaw;
    const fx = Math.sin(yaw);
    const fz = Math.cos(yaw);
    const rx = Math.cos(yaw);
    const rz = -Math.sin(yaw);
    const bearings = [Math.atan2(fz, fx), Math.atan2(-fz, -fx), Math.atan2(rz, rx), Math.atan2(-rz, -rx)];
    for (const b of bearings) {
      const ap = Q.findApproach(t, { runup: 5, bearings: [b], n: 1 });
      if (ap.ok) {
        bld = t;
        bldAp = ap;
        break;
      }
    }
    if (bld) break;
  }
  if (bld) {
    res.buildingFace = {
      ok: true,
      id: null,
      shape: 'obb',
      ap: apInfo(bldAp),
      target: { x: bld.x, z: bld.z, hl: +bld.halfLength.toFixed(2), hw: +bld.halfWidth.toFixed(2), yaw: bld.yaw },
      nose: Q.runProbe(bldAp, {}),
      tail: Q.runProbe(bldAp, { reverse: true }),
    };
    let corner = null;
    const yaw = bld.yaw;
    const fx = Math.sin(yaw);
    const fz = Math.cos(yaw);
    const rx = Math.cos(yaw);
    const rz = -Math.sin(yaw);
    for (const sy of [1, -1]) {
      for (const sx of [1, -1]) {
        if (corner) continue;
        const dx = -(fx * sy + rx * sx);
        const dz = -(fz * sy + rz * sx);
        const a = Math.atan2(dz, dx);
        const ap = Q.findApproach(bld, { runup: 5, aim: 'corner', cornerS: [sy, sx], bearings: [a], n: 1 });
        if (!ap.ok) continue;
        corner = {
          ok: true,
          id: null,
          shape: 'obb',
          ap: apInfo(ap),
          corner: [sy, sx],
          cornerX: +ap.cx.toFixed(3),
          cornerZ: +ap.cz.toFixed(3),
          nose: Q.runProbe(ap, {}),
          tail: Q.runProbe(ap, { reverse: true }),
        };
      }
    }
    res.buildingCorner = corner;
  }
  return res;
});

function probeSide(entry, side, expect) {
  const r = entry?.[side];
  if (!r) return { ok: false, detail: `${side}: missing` };
  const dx = Math.sin(entry.ap.yaw);
  const dz = Math.cos(entry.ap.yaw);
  const f = r.first;
  const dot = f ? f.nx * dx + f.nz * dz : 0;
  const unitLen = f ? Math.hypot(f.nx, f.nz) : 0;
  const hitOk =
    r.impacts >= 1 && f && f.kind === expect.kind && (expect.id === null || f.colliderId === expect.id);
  const sideOk = f && f.direction === (side === 'tail' ? 'rear' : 'front');
  const normalOk = f && Math.abs(unitLen - 1) <= 0.03 && dot < -0.3;
  const gapOk =
    r.targetMinGap !== null &&
    r.targetMinGap >= -0.05 &&
    r.endTargetGap !== null &&
    r.endTargetGap >= -0.015 &&
    r.endTargetGap <= 0.08;
  const ok = !!(hitOk && sideOk && normalOk && gapOk && r.hp === 100 && r.mode === 'playing');
  return {
    ok,
    detail: `${side}: ${f?.kind}/${f?.colliderId ?? 'building'} dir=${f?.direction} n=(${f?.nx?.toFixed(2)},${f?.nz?.toFixed(2)}) n·travel=${dot.toFixed(2)} minGap=${r.targetMinGap} endGap=${r.endTargetGap} hits=${r.impacts}`,
  };
}
function checkProbe(label, entry, expect) {
  if (!entry?.ok) {
    check(`body probe ${label} (nose+tail)`, false, 'no clear approach found');
    return;
  }
  const n = probeSide(entry, 'nose', expect);
  const t = probeSide(entry, 'tail', expect);
  check(`body probe ${label} (nose+tail)`, n.ok && t.ok, `${n.detail} | ${t.detail}`);
}
checkProbe('tree-2 (circle)', B.tree2, { kind: 'tree', id: 'tree-2' });
checkProbe('tree-3 (circle)', B.tree3, { kind: 'tree', id: 'tree-3' });
checkProbe('rock-4 (circle)', B.rock4, { kind: 'rock', id: 'rock-4' });
checkProbe('rock-5 (circle)', B.rock5, { kind: 'rock', id: 'rock-5' });
checkProbe('delineator-0 (pole r0.11)', B.delineator0, { kind: 'pole', id: 'delineator-0' });
checkProbe('delineator #2 (pole r0.11)', B.delineator2, { kind: 'pole', id: B.delineator2?.id ?? '?' });
checkProbe('building facade OBB', B.buildingFace, { kind: 'building', id: null });
checkProbe('building corner OBB', B.buildingCorner, { kind: 'building', id: null });

/* ====================================================================== C */
/* Static guardrails: thin capsules aligned with the visible rail. Approach
 * perpendicular from the asphalt side; body stops with a 0.02–0.12 m gap. */

const C = await page.evaluate(() => {
  const hd = window.__HD__;
  const Q = window.__QA__;
  hd.simPause(true);
  hd.setTrafficEnabled(false);
  hd.stageMover(null);
  const roads = hd.roadPoints(1);
  const CELL = 40;
  const grid = new Map();
  for (const r of roads) {
    const pts = r.points;
    for (let i = 0; i + 1 < pts.length; i++) {
      const seg = [pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], r.width * 0.5];
      const x0 = Math.floor(Math.min(seg[0], seg[2]) / CELL);
      const x1 = Math.floor(Math.max(seg[0], seg[2]) / CELL);
      const z0 = Math.floor(Math.min(seg[1], seg[3]) / CELL);
      const z1 = Math.floor(Math.max(seg[1], seg[3]) / CELL);
      for (let ix = x0; ix <= x1; ix++) {
        for (let iz = z0; iz <= z1; iz++) {
          const key = `${ix},${iz}`;
          let arr = grid.get(key);
          if (!arr) {
            arr = [];
            grid.set(key, arr);
          }
          arr.push(seg);
        }
      }
    }
  }
  const nearest = (px, pz) => {
    const cx = Math.floor(px / CELL);
    const cz = Math.floor(pz / CELL);
    let best = Infinity;
    let bx = 0;
    let bz = 0;
    let hw = 0;
    for (let ix = cx - 1; ix <= cx + 1; ix++) {
      for (let iz = cz - 1; iz <= cz + 1; iz++) {
        const arr = grid.get(`${ix},${iz}`);
        if (!arr) continue;
        for (const g of arr) {
          const abx = g[2] - g[0];
          const abz = g[3] - g[1];
          const l2 = abx * abx + abz * abz;
          let t = l2 > 1e-9 ? ((px - g[0]) * abx + (pz - g[1]) * abz) / l2 : 0;
          t = t < 0 ? 0 : t > 1 ? 1 : t;
          const qx = g[0] + abx * t;
          const qz = g[1] + abz * t;
          const d = Math.hypot(px - qx, pz - qz);
          if (d < best) {
            best = d;
            bx = qx;
            bz = qz;
            hw = g[4];
          }
        }
      }
    }
    return { dist: best, rx: bx, rz: bz, hw };
  };
  const rails = hd.collidersBy({ world: 'static', tag: 'guardrail', shape: 'capsule', limit: 9000 });
  const out = [];
  for (let i = 17; i < rails.length && out.length < 3; i += 37) {
    const r = rails[i];
    const mx = (r.ax + r.bx) * 0.5;
    const mz = (r.az + r.bz) * 0.5;
    const nr = nearest(mx, mz);
    if (!(nr.dist > 0.5)) continue;
    const dx = (mx - nr.rx) / nr.dist;
    const dz = (mz - nr.rz) / nr.dist;
    const bearing = Math.atan2(dz, dx);
    const ap = Q.findApproach(r, {
      runup: 5,
      bearings: [bearing],
      ignoreIdPrefix: 'guardrail-',
      n: 1,
      spreadMax: 1.3,
    });
    if (!ap.ok) continue;
    const slow = Q.runProbe(ap, { speed: 14, maxT: 1.6, settleT: 1.0 });
    const fast = Q.runProbe(ap, { speed: 25, maxT: 1.3, settleT: 1.0 });
    out.push({
      id: r.id,
      lateral: +(nr.dist - r.radius - nr.hw).toFixed(2),
      shape: r.shape,
      kind: r.kind,
      tag: r.tag,
      tx: r.x,
      tz: r.z,
      startX: +ap.startX.toFixed(2),
      startZ: +ap.startZ.toFixed(2),
      yaw: +ap.yaw.toFixed(3),
      slow,
      fast,
    });
  }
  return out;
});

function railProbeOk(r, expectId) {
  if (!r || r.impacts < 1 || !r.first) return false;
  const gap = r.endTargetGap;
  return (
    r.first.kind === 'guardrail' &&
    r.first.colliderId === expectId &&
    r.targetMinGap !== null &&
    r.targetMinGap >= -0.05 &&
    gap !== null &&
    gap >= 0.015 &&
    gap <= 0.12 &&
    r.hp === 100 &&
    r.mode === 'playing'
  );
}
check(
  'static guardrail approach found with visible-rail offset',
  C.length >= 1 && C.every((r) => r.shape === 'capsule' && r.kind === 'pole' && r.tag === 'guardrail' && r.lateral > 2.0 && r.lateral < 2.6),
  C.map((r) => `${r.id} lateral=${r.lateral} m`).join(', ') || 'none',
);
for (const r of C.slice(0, 2)) {
  check(
    `static guardrail ${r.id} body-gap 0.02–0.12 m (50 & 90 km/h)`,
    railProbeOk(r.slow, r.id) && railProbeOk(r.fast, r.id),
    `50: kind=${r.slow.first?.kind}/${r.slow.first?.colliderId} minGap=${r.slow.targetMinGap} endGap=${r.slow.endTargetGap} | 90: kind=${r.fast.first?.kind}/${r.fast.first?.colliderId} minGap=${r.fast.targetMinGap} endGap=${r.fast.endTargetGap}`,
  );
}
check('static guardrail probes ran', C.length >= 1, `rails probed=${C.length}`);

/* ====================================================================== D */
/* Drive-through / geometry-matched regressions (static world): hay bale,
 * plaza bench, billboard post contact at the post + clear drive under the
 * panel, turbine plinth + tower, radio-mast plinth. */

const D = await page.evaluate(() => {
  const hd = window.__HD__;
  const Q = window.__QA__;
  hd.simPause(true);
  hd.setTrafficEnabled(false);
  hd.stageMover(null);
  const all = hd.collidersBy({ world: 'static', limit: 30000 });
  const byId = (id) => all.find((c) => c.id === id) ?? null;
  const probe = (target, aopts) => {
    if (!target) return { ok: false };
    const ap = Q.findApproach(target, aopts ?? {});
    if (!ap.ok) return { ok: false };
    return {
      ok: true,
      id: target.id,
      kind: target.kind,
      tag: target.tag,
      x: target.x,
      z: target.z,
      radius: target.radius,
      nose: Q.runProbe(ap, {}),
    };
  };
  const d = {};
  d.bale0 = probe(byId('bale-0'), { runup: 5 });
  d.bench0 = probe(byId('bench-0'), { runup: 5 });
  d.billboardPostA = probe(byId('billboard-post-1-a'), { runup: 5 });
  d.billboardPostB = probe(byId('billboard-post-1-b'), { runup: 5 });
  d.turbinePlinth = probe(byId('turbine-plinth-2'), { runup: 5, spreadMax: 4 });
  d.turbineTower = probe(byId('turbine-tower-2'), { runup: 5 });
  d.mastPlinth = probe(byId('mast-plinth'), { runup: 5 });

  // Drive under a billboard panel midway between its posts: no contact.
  const gapDrives = [];
  for (let k = 0; k < 4 && gapDrives.length < 1; k++) {
    const a = byId(`billboard-post-${k}-a`);
    const b = byId(`billboard-post-${k}-b`);
    const panel = byId(`billboard-panel-${k}`);
    if (!a || !b || !panel) continue;
    const mx = (a.x + b.x) * 0.5;
    const mz = (a.z + b.z) * 0.5;
    // Panel OBB: halfLength 0.08 along local forward (thin axis), halfWidth
    // 6.0 along local right (posts sit at local right +-4.6). Cross under the
    // panel along its thin axis, midway between the posts.
    const tx = Math.sin(panel.yaw);
    const tz = Math.cos(panel.yaw);
    for (const sign of [1, -1]) {
      if (gapDrives.length) break;
      const dx = tx * sign;
      const dz = tz * sign;
      const startX = mx - dx * 7.6;
      const startZ = mz - dz * 7.6;
      if (Math.abs(startX) > 3022 || Math.abs(startZ) > 3022) continue;
      let hMin = Infinity;
      let hMax = -Infinity;
      let clear = true;
      for (let s = 0; s <= 7.5 + 0.01 && clear; s += 0.5) {
        const px = startX + dx * (s - 1.2);
        const pz = startZ + dz * (s - 1.2);
        for (const side of [-1.2, 0, 1.2]) {
          const h = hd.heightAt(px - dz * side, pz + dx * side);
          if (h < hMin) hMin = h;
          if (h > hMax) hMax = h;
        }
        const py = hd.heightAt(px, pz) + 0.62;
        for (const c of hd.collidersNear(px, pz, 4)) {
          if ((c.id ?? '').startsWith('billboard-')) continue;
          if (!Q.vertOverlap(c, py)) continue;
          if (Q.shapeGap(c, px, pz) < 1.25) {
            clear = false;
            break;
          }
        }
      }
      if (!clear || hMax - hMin > 1.0) continue;
      const yaw = Math.atan2(dx, dz);
      hd.setInvuln(999);
      hd.setHp(100);
      hd.teleport(startX, startZ, yaw);
      hd.clearImpactLog();
      const p0 = hd.physics();
      if (Math.hypot(p0.x - startX, p0.z - startZ) > 0.05) continue;
      const dt = 1 / 60;
      const driveSteps = Math.round(1.2 / dt);
      const total = driveSteps + Math.round(0.5 / dt);
      let minGap = Infinity;
      let minId = null;
      let hitStep = -1;
      for (let i = 0; i < total; i++) {
        if (hitStep < 0 && i < driveSteps) hd.debugSetMotion(dx * 14, dz * 14);
        hd.simStep(dt, {});
        const py = hd.physics().y;
        const f = hd.bodyFootprint();
        for (const c of hd.collidersNear(f.x, f.z, 9)) {
          const g = Q.bodyGapTo(c, f, py);
          if (g < minGap) {
            minGap = g;
            minId = c.id;
          }
        }
        if (hitStep < 0 && hd.impactLog().length > 0) hitStep = i;
      }
      const f = hd.bodyFootprint();
      const passed = (f.x - mx) * dx + (f.z - mz) * dz;
      gapDrives.push({
        billboard: k,
        sign,
        impacts: hd.impactLog().length,
        minGap: Number.isFinite(minGap) ? +minGap.toFixed(3) : null,
        minId,
        passed: +passed.toFixed(2),
        endX: +f.x.toFixed(2),
        endZ: +f.z.toFixed(2),
      });
    }
  }
  d.billboardGap = gapDrives[0] ?? null;
  d.billboardPostCount = all.filter((c) => (c.id ?? '').startsWith('billboard-post-')).length;
  const tw = byId('turbine-tower-2');
  d.turbineTowerInfo = tw ? { id: tw.id, kind: tw.kind, shape: tw.shape, radius: tw.radius, x: tw.x, y: tw.y, z: tw.z, height: tw.height } : null;
  const pl = byId('turbine-plinth-2');
  d.turbinePlinthInfo = pl ? { id: pl.id, kind: pl.kind, shape: pl.shape, radius: pl.radius, x: pl.x, y: pl.y, z: pl.z, height: pl.height } : null;
  return d;
});

function simpleHit(p, expectKind, expectId, endMax = 0.08) {
  if (!p?.ok) return { ok: false, detail: 'no approach' };
  const r = p.nose;
  const f = r.first;
  const ok =
    r.impacts >= 1 &&
    f &&
    f.kind === expectKind &&
    f.colliderId === expectId &&
    r.targetMinGap !== null &&
    r.targetMinGap >= -0.05 &&
    r.endTargetGap !== null &&
    r.endTargetGap >= -0.02 &&
    r.endTargetGap <= endMax &&
    r.hp === 100;
  return {
    ok,
    detail: `${r.first?.kind}/${r.first?.colliderId} minGap=${r.targetMinGap} endGap=${r.endTargetGap} hits=${r.impacts} n=(${f?.nx?.toFixed(2)},${f?.nz?.toFixed(2)})`,
  };
}
{
  const b = simpleHit(D.bale0, 'bale', 'bale-0');
  check('hay bale is solid (circle, kind bale)', b.ok, b.detail);
  const bench = simpleHit(D.bench0, 'bench', 'bench-0', 0.25);
  check('plaza bench is solid (OBB, kind bench)', bench.ok, bench.detail);
  const pA = simpleHit(D.billboardPostA, 'pole', 'billboard-post-1-a');
  const pB = simpleHit(D.billboardPostB, 'pole', 'billboard-post-1-b');
  check('billboard posts are solid (2 posts, r 0.26 m)', pA.ok && pB.ok && D.billboardPostCount >= 4, `${pA.detail} | ${pB.detail}`);
  const r = D.billboardPostA?.nose?.first;
  const contactDist = r && D.billboardPostA ? Math.hypot(r.x - D.billboardPostA.x, r.z - D.billboardPostA.z) : 999;
  check(
    'billboard contact happens at the post, not a 6 m drum',
    contactDist <= 0.26 + 0.5 && contactDist >= 0.1,
    `contact-to-post=${contactDist.toFixed(3)} m (post r=${D.billboardPostA?.radius})`,
  );
  check(
    'billboard panel overhead is non-solid: clear drive between posts',
    D.billboardGap && D.billboardGap.impacts === 0 && D.billboardGap.minGap !== null && D.billboardGap.minGap >= 0.9 && D.billboardGap.passed > 3,
    J(D.billboardGap),
  );
  const tp = simpleHit(D.turbinePlinth, 'pole', 'turbine-plinth-2');
  check('wind-turbine plinth is solid (r 3.4 m)', tp.ok, tp.detail);
  const tw = D.turbineTowerInfo;
  const pl = D.turbinePlinthInfo;
  check(
    'wind-turbine tower collider is concentric with its solid plinth: r 2.25 m, full height',
    tw &&
      pl &&
      tw.id === 'turbine-tower-2' &&
      Math.abs(tw.radius - 2.25) < 1e-6 &&
      tw.kind === 'pole' &&
      tw.shape === 'circle' &&
      tw.height >= 20 &&
      Math.abs(tw.x - pl.x) < 1e-6 &&
      Math.abs(tw.z - pl.z) < 1e-6 &&
      Math.abs(tw.y - pl.y) < 1e-6 &&
      Math.abs(pl.radius - 3.4) < 1e-6 &&
      Math.abs(pl.height - 0.6) < 1e-6,
    `${J(tw)} plinth=${J(pl)}`,
  );
  const mp = simpleHit(D.mastPlinth, 'pole', 'mast-plinth');
  check('radio-mast plinth is solid (r 4.2 m)', mp.ok, mp.detail);
}

/* ====================================================================== E */
/* World boundary: visible barrier ring at ±3060. Drive outward at all four
 * sides -> body stops on the barrier face (<= 0.25 m), never crosses the
 * mesh, real inward normals (never zero). Teleports beyond the ring clamp to
 * playableHalf and depenetrate without damage. */

const E = await page.evaluate(() => {
  const hd = window.__HD__;
  const Q = window.__QA__;
  hd.simPause(true);
  hd.setTrafficEnabled(false);
  hd.stageMover(null);
  const info = hd.boundaryInfo();
  const boundary = hd.collidersBy({ world: 'static', tag: 'boundary', limit: 10 });
  const boundaryById = (id) => boundary.find((c) => c.id === id) ?? null;
  const idOf = (side) => `boundary-${side}`;

  const poseOn = (side, depth, t, lat) => {
    if (side === '+x') return [info.innerPosX - depth, t + lat];
    if (side === '-x') return [info.innerNegX + depth, t + lat];
    if (side === '+z') return [t + lat, info.innerPosZ - depth];
    return [t + lat, info.innerNegZ + depth];
  };
  const startPose = (side, t) => {
    if (side === '+x') return { x: info.innerPosX - 30, z: t, yaw: Math.PI / 2 };
    if (side === '-x') return { x: info.innerNegX + 30, z: t, yaw: -Math.PI / 2 };
    if (side === '+z') return { x: t, z: info.innerPosZ - 30, yaw: 0 };
    return { x: t, z: info.innerNegZ + 30, yaw: Math.PI };
  };
  const findLane = (side) => {
    /* The outer world is a hilly mountain rim, so pick the smoothest
       collider-free straight run-up per side (lowest terrain spread). */
    let best = null;
    for (let off = 0; off <= 1700; off += 20) {
      for (const sgn of off === 0 ? [1] : [1, -1]) {
        const t = off * sgn;
        let hMin = Infinity;
        let hMax = -Infinity;
        for (let depth = 0; depth <= 30; depth += 1.5) {
          for (const lat of [-1.2, 0, 1.2]) {
            const [x, z] = poseOn(side, depth, t, lat);
            const h = hd.heightAt(x, z);
            if (h < hMin) hMin = h;
            if (h > hMax) hMax = h;
          }
        }
        const spread = hMax - hMin;
        if (best && spread >= best.spread) continue;
        let clear = true;
        for (let depth = 0.5; depth <= 30.5 && clear; depth += 1.0) {
          for (const lat of [-1.2, 0, 1.2]) {
            const [x, z] = poseOn(side, depth, t, lat);
            const py = hd.heightAt(x, z) + 0.62;
            const need = Math.abs(lat) < 1e-6 ? 1.3 : 1.05;
            for (const c of hd.collidersNear(x, z, 4)) {
              if (c.tag === 'boundary') continue;
              if (!Q.vertOverlap(c, py)) continue;
              if (Q.shapeGap(c, x, z) < need) {
                clear = false;
                break;
              }
            }
            if (!clear) break;
          }
        }
        if (!clear || spread > 14) continue;
        best = { side, t, ...startPose(side, t), spread: +spread.toFixed(2) };
      }
    }
    return best;
  };
  const outwardBody = (side, f) => {
    // Furthest point of the two-circle body along the outward axis, as a
    // signed coordinate (for -x / -z return the negated coordinate).
    if (side === '+x') return Math.max(f.frontX, f.rearX) + f.bodyRadius;
    if (side === '-x') return -(Math.min(f.frontX, f.rearX) - f.bodyRadius);
    if (side === '+z') return Math.max(f.frontZ, f.rearZ) + f.bodyRadius;
    return -(Math.min(f.frontZ, f.rearZ) - f.bodyRadius);
  };
  const innerCoord = (side) =>
    side === '+x' ? info.innerPosX : side === '-x' ? -info.innerNegX : side === '+z' ? info.innerPosZ : -info.innerNegZ;
  const run = (lane, opts = {}) => {
    const side = lane.side;
    const speed = opts.speed ?? 35;
    const dt = opts.dt ?? 1 / 60;
    const maxT = opts.maxT ?? 1.8;
    const settleT = opts.settleT ?? 0.9;
    const col = boundaryById(idOf(side));
    const fx = Math.sin(lane.yaw);
    const fz = Math.cos(lane.yaw);
    hd.stageMover(null);
    hd.setInvuln(999);
    hd.setHp(100);
    hd.teleport(lane.x, lane.z, lane.yaw);
    hd.clearImpactLog();
    const driveSteps = Math.round(maxT / dt);
    const total = driveSteps + Math.round(settleT / dt);
    let hitStep = -1;
    let minGapAll = Infinity;
    let minGapId = null;
    let worstCross = -Infinity;
    let worstBBoxCross = -Infinity;
    for (let i = 0; i < total; i++) {
      if (hitStep < 0 && i < driveSteps) hd.debugSetMotion(fx * speed, fz * speed);
      hd.simStep(dt, {});
      const py = hd.physics().y;
      const f = hd.bodyFootprint();
      for (const c of hd.collidersNear(f.x, f.z, 9)) {
        const g = Q.bodyGapTo(c, f, py);
        if (g < minGapAll) {
          minGapAll = g;
          minGapId = c.id;
        }
      }
      const cross = outwardBody(side, f) - innerCoord(side);
      if (cross > worstCross) worstCross = cross;
      const bboxCross = (side === '+x' ? f.maxX - info.innerPosX : side === '-x' ? info.innerNegX - f.minX : side === '+z' ? f.maxZ - info.innerPosZ : info.innerNegZ - f.minZ);
      if (bboxCross > worstBBoxCross) worstBBoxCross = bboxCross;
      if (hitStep < 0 && hd.impactLog().length > 0) hitStep = i;
    }
    const log = hd.impactLog();
    const f = hd.bodyFootprint();
    const py = hd.physics().y;
    const endGap = Q.bodyGapTo(col, f, py);
    const endCross = outwardBody(side, f) - innerCoord(side);
    return {
      side,
      speedKph: Math.round(speed * 3.6),
      dt: +dt.toFixed(4),
      hitStep,
      impacts: log.length,
      first: log[0] ?? null,
      allBoundaryNormalsNonZero: log.every((e) => Math.hypot(e.nx, e.nz) > 0.5),
      minGapAll: +minGapAll.toFixed(4),
      minGapId,
      worstCross: +worstCross.toFixed(4),
      worstBBoxCross: +worstBBoxCross.toFixed(4),
      endGap: endGap === null ? null : +endGap.toFixed(4),
      endCross: +endCross.toFixed(4),
      hp: hd.snapshot().hp,
      mode: hd.snapshot().mode,
    };
  };

  const lanes = {};
  for (const side of ['+x', '-x', '+z', '-z']) lanes[side] = findLane(side);
  const normalRuns = {};
  for (const side of ['+x', '-x', '+z', '-z']) {
    if (!lanes[side]) continue;
    normalRuns[side] = run(lanes[side], { speed: 35, dt: 1 / 60 });
  }
  // High-speed sweep stress into the barrier at 300 / 400 km/h across dt.
  const stress = [];
  for (const side of ['+x', '-z']) {
    if (!lanes[side]) continue;
    for (const speed of [300 / 3.6, 400 / 3.6]) {
      for (const dt of [1 / 240, 1 / 120, 1 / 60, 1 / 30, 1 / 20, 0.05]) {
        stress.push(run(lanes[side], { speed, dt, maxT: 0.6, settleT: 0.4 }));
      }
    }
  }

  // Teleport beyond the ring: clamp to playableHalf, depenetrate, no damage.
  const depen = {};
  const teleportCase = (label, x, z, yaw) => {
    hd.stageMover(null);
    hd.setInvuln(0);
    hd.setHp(100);
    hd.clearImpactLog();
    hd.teleport(x, z, yaw);
    const p = hd.physics();
    const f = hd.bodyFootprint();
    const g = Q.bodyMinGap();
    const snap = hd.snapshot();
    depen[label] = {
      x: +p.x.toFixed(3),
      z: +p.z.toFixed(3),
      yaw: +p.yaw.toFixed(3),
      minGap: g.gap === null ? null : +g.gap.toFixed(4),
      minGapId: g.id,
      impacts: hd.impactLog().length,
      hp: snap.hp,
      mode: snap.mode,
      frontX: +f.frontX.toFixed(3),
      rearX: +f.rearX.toFixed(3),
      minX: +f.minX.toFixed(3),
      maxX: +f.maxX.toFixed(3),
      maxZ: +f.maxZ.toFixed(3),
      minZ: +f.minZ.toFixed(3),
    };
  };
  teleportCase('beyondPosX_yaw0', 3100, 0, 0);
  teleportCase('beyondPosX_yawHalfPi', 3100, 0, Math.PI / 2);
  teleportCase('beyondNegCorner', -3100, -3100, 0.7);
  teleportCase('beyondPosZ_yaw0', 0, 3100, 0);
  return { info, lanes, normalRuns, stress, depen };
});

{
  const inward = { '+x': [-1, 0], '-x': [1, 0], '+z': [0, -1], '-z': [0, 1] };
  for (const side of ['+x', '-x', '+z', '-z']) {
    const r = E.normalRuns[side];
    if (!r) {
      check(`boundary ${side}: stop on visible barrier`, false, 'no flat clear approach lane found');
      continue;
    }
    const f = r.first;
    const n = inward[side];
    const normalOk =
      f &&
      f.kind === 'boundary' &&
      f.colliderId === `boundary-${side}` &&
      Math.abs(Math.hypot(f.nx, f.nz) - 1) <= 0.03 &&
      f.nx * n[0] + f.nz * n[1] >= 0.9;
    const ok =
      r.impacts >= 1 &&
      normalOk &&
      r.allBoundaryNormalsNonZero &&
      r.minGapAll >= -0.05 &&
      r.worstCross <= 0.05 &&
      r.endGap !== null &&
      r.endGap >= -0.02 &&
      r.endGap <= 0.25 &&
      r.hp === 100 &&
      r.mode === 'playing';
    check(
      `boundary ${side}: body stops on barrier (gap <= 0.25 m), never crosses, inward normal`,
      ok,
      `kind=${f?.kind}/${f?.colliderId} n=(${f?.nx?.toFixed(2)},${f?.nz?.toFixed(2)}) minGap=${r.minGapAll} worstCross=${r.worstCross} endGap=${r.endGap} hits=${r.impacts}`,
    );
  }
  const sOk = E.stress.every(
    (r) =>
      r.impacts >= 1 &&
      r.first?.kind === 'boundary' &&
      r.first?.colliderId === `boundary-${r.side}` &&
      r.allBoundaryNormalsNonZero &&
      r.minGapAll >= -0.05 &&
      r.worstCross <= 0.05 &&
      r.hp === 100,
  );
  check(
    'boundary sweep stress 300/400 km/h across dt 1/240…0.05: contact, no cross-through, pen <= 0.05',
    E.stress.length === 24 && sOk,
    `runs=${E.stress.length} worstMinGap=${Math.min(...E.stress.map((r) => r.minGapAll))} worstCross=${Math.max(...E.stress.map((r) => r.worstCross))} maxHits=${Math.max(...E.stress.map((r) => r.impacts))}`,
  );
  const dp = E.depen;
  check(
    'teleport beyond ±X ring clamps to playableHalf and depenetrates (yaw 0)',
    dp.beyondPosX_yaw0.x <= 3058.81 && dp.beyondPosX_yaw0.x >= 3058.7 && dp.beyondPosX_yaw0.minGap >= -0.02 && dp.beyondPosX_yaw0.impacts === 0 && dp.beyondPosX_yaw0.hp === 100,
    J(dp.beyondPosX_yaw0),
  );
  check(
    'teleport beyond ±X ring (yaw π/2) depenetrates the nose to the barrier face, no damage/impact',
    dp.beyondPosX_yawHalfPi.x <= 3057.96 && dp.beyondPosX_yawHalfPi.x >= 3057.78 && Math.abs(dp.beyondPosX_yawHalfPi.maxX - 3060) <= 0.05 && dp.beyondPosX_yawHalfPi.minGap >= -0.02 && dp.beyondPosX_yawHalfPi.impacts === 0 && dp.beyondPosX_yawHalfPi.hp === 100,
    J(dp.beyondPosX_yawHalfPi),
  );
  check(
    'teleport into the -X/-Z corner depenetrates both axes, no damage/impact',
    dp.beyondNegCorner.x >= -3058.81 && dp.beyondNegCorner.z >= -3058.81 && dp.beyondNegCorner.minGap >= -0.02 && dp.beyondNegCorner.impacts === 0 && dp.beyondNegCorner.hp === 100,
    J(dp.beyondNegCorner),
  );
  check(
    'teleport beyond +Z ring depenetrates, no damage/impact',
    dp.beyondPosZ_yaw0.z <= 3057.96 && dp.beyondPosZ_yaw0.z >= 3057.78 && Math.abs(dp.beyondPosZ_yaw0.maxZ - 3060) <= 0.05 && dp.beyondPosZ_yaw0.minGap >= -0.02 && dp.beyondPosZ_yaw0.impacts === 0 && dp.beyondPosZ_yaw0.hp === 100,
    J(dp.beyondPosZ_yaw0),
  );
}

/* ====================================================================== F */
/* Sweep stress (static): 300 & 400 km/h into the thin delineator post and a
 * thin guardrail capsule across dt 1/240 … 0.05. Contact must occur, the car
 * must never pass through, penetration <= 0.05 m, and the contact point /
 * end pose stay consistent across step rates. */

const F = await page.evaluate((railInfo) => {
  const hd = window.__HD__;
  const Q = window.__QA__;
  hd.simPause(true);
  hd.setTrafficEnabled(false);
  hd.stageMover(null);
  const all = hd.collidersBy({ world: 'static', limit: 30000 });
  const byId = (id) => all.find((c) => c.id === id) ?? null;
  const dts = [1 / 240, 1 / 120, 1 / 60, 1 / 30, 1 / 20, 0.05];
  const speeds = [300 / 3.6, 400 / 3.6];
  const out = [];
  {
    const t = byId('delineator-0');
    const ap = Q.findApproach(t, { runup: 5 });
    if (ap.ok) {
      for (const speed of speeds) {
        for (const dt of dts) {
          const r = Q.runProbe(ap, { speed, dt, maxT: 0.45, settleT: 0.75 });
          out.push({
            label: 'delineator-0',
            expectKind: 'pole',
            expectId: 'delineator-0',
            speedKph: Math.round(speed * 3.6),
            dt,
            impacts: r.impacts,
            first: r.first,
            targetMinGap: r.targetMinGap,
            endTargetGap: r.endTargetGap,
            endX: r.endX,
            endZ: r.endZ,
            hp: r.hp,
            mode: r.mode,
          });
        }
      }
    }
  }
  if (railInfo) {
    const t = byId(railInfo.id);
    if (t) {
      const ap = {
        startX: railInfo.startX,
        startZ: railInfo.startZ,
        yaw: railInfo.yaw,
        targetId: t.id,
        kind: t.kind,
        shape: t.shape,
        tx: t.x,
        tz: t.z,
      };
      for (const speed of speeds) {
        for (const dt of dts) {
          const r = Q.runProbe(ap, { speed, dt, maxT: 0.45, settleT: 0.75 });
          out.push({
            label: railInfo.id,
            expectKind: 'guardrail',
            expectId: railInfo.id,
            speedKph: Math.round(speed * 3.6),
            dt,
            impacts: r.impacts,
            first: r.first,
            targetMinGap: r.targetMinGap,
            endTargetGap: r.endTargetGap,
            endX: r.endX,
            endZ: r.endZ,
            hp: r.hp,
            mode: r.mode,
          });
        }
      }
    }
  }
  return out;
}, C[0] ? { id: C[0].id, startX: C[0].startX, startZ: C[0].startZ, yaw: C[0].yaw } : null);

{
  const labels = [...new Set(F.map((r) => r.label))];
  for (const label of labels) {
    for (const kph of [300, 400]) {
      const runs = F.filter((r) => r.label === label && r.speedKph === kph).sort((a, b) => a.dt - b.dt);
      if (runs.length === 0) {
        check(`sweep ${label} @ ${kph} km/h`, false, 'no runs');
        continue;
      }
      const exp = runs[0];
      const hitOk = runs.every(
        (r) =>
          r.impacts >= 1 &&
          r.first?.kind === exp.expectKind &&
          r.first?.colliderId === exp.expectId &&
          r.targetMinGap !== null &&
          r.targetMinGap >= -0.05 &&
          r.hp === 100 &&
          r.mode === 'playing',
      );
      const pts = runs.map((r) => [r.first?.x ?? 0, r.first?.z ?? 0]);
      let contactSpread = 0;
      for (let i = 0; i < pts.length; i++) {
        for (let j = i + 1; j < pts.length; j++) {
          contactSpread = Math.max(contactSpread, Math.hypot(pts[i][0] - pts[j][0], pts[i][1] - pts[j][1]));
        }
      }
      let endSpread = 0;
      for (let i = 0; i < runs.length; i++) {
        for (let j = i + 1; j < runs.length; j++) {
          endSpread = Math.max(endSpread, Math.hypot(runs[i].endX - runs[j].endX, runs[i].endZ - runs[j].endZ));
        }
      }
      const worstGap = Math.min(...runs.map((r) => r.targetMinGap));
      check(
        `sweep ${label} @ ${kph} km/h into ${exp.expectKind} across dt 1/240…0.05`,
        hitOk && runs.length === 6 && contactSpread <= 0.35 && endSpread <= 0.6,
        `runs=${runs.length} worstMinGap=${worstGap} contactSpread=${contactSpread.toFixed(3)} m endSpread=${endSpread.toFixed(3)} m ids=${J([...new Set(runs.map((r) => r.first?.colliderId))])}`,
      );
    }
  }
}

/* ====================================================================== G */
/* Moving-collider ordering: kinematic `qa-mover` OBB crossing the player's
 * path at 30 m/s (stationary player) or timed against a player moving +Z at
 * 20 m/s. Contact iff swept paths intersect; no ghost hits; body never ends
 * up inside the mover OBB; consistent across step rates. */

const G = await page.evaluate(() => {
  const hd = window.__HD__;
  const Q = window.__QA__;
  hd.simPause(true);
  hd.setTrafficEnabled(false);
  hd.stageMover(null);
  const spot = Q.clearSpot();
  if (!spot) return { error: 'no clear spot' };
  const sx = spot.x;
  const sz = spot.z;
  const groundY = hd.heightAt(sx, sz);

  const run = (cfg) => {
    const dt = cfg.dt;
    hd.stageMover(null);
    hd.setInvuln(999);
    hd.setHp(100);
    hd.teleport(sx, sz - (cfg.playerVz ? 25 : 0), 0);
    hd.clearImpactLog();
    const mvx = cfg.mvx ?? 30;
    hd.stageMover({
      x: sx - 30 - (cfg.lead ?? 0),
      z: sz + (cfg.zOff ?? 0),
      y: groundY,
      yaw: Math.PI / 2,
      vx: mvx,
      vz: 0,
      halfLength: 2.2,
      halfWidth: 1.0,
      height: 1.45,
      kind: 'traffic',
    });
    const T = cfg.T ?? 2.0;
    const steps = Math.round(T / dt);
    let firstHitT = -1;
    let maxPen = 0;
    let maxPenFree = 0; // penetration outside any impact window
    let lastLen = 0;
    let hitPose = null;
    let normal = null;
    for (let i = 0; i < steps; i++) {
      if (cfg.playerVz && i * dt < (cfg.cutoff ?? 99)) hd.debugSetMotion(0, cfg.playerVz);
      hd.simStep(dt, {});
      const log = hd.impactLog();
      if (log.length > lastLen) {
        if (firstHitT < 0) {
          firstHitT = (i + 1) * dt;
          const f = hd.bodyFootprint();
          hitPose = { x: +f.x.toFixed(2), z: +f.z.toFixed(2) };
          normal = { nx: log[0].nx, nz: log[0].nz, id: log[0].colliderId, kind: log[0].kind, dir: log[0].direction };
        }
        lastLen = log.length;
      }
      const m = hd.moverState();
      const f = hd.bodyFootprint();
      const py = hd.physics().y;
      const asCol = {
        shape: 'obb',
        x: m.x,
        z: m.z,
        yaw: m.yaw,
        halfLength: m.halfLength,
        halfWidth: m.halfWidth,
        yMin: groundY,
        yMax: groundY + 1.45,
      };
      const g = Q.bodyGapTo(asCol, f, py);
      if (Number.isFinite(g)) {
        const pen = -g;
        if (pen > maxPen) maxPen = pen;
      }
      if (hd.snapshot().mode !== 'playing') break;
    }
    const log = hd.impactLog();
    const s = hd.snapshot();
    const m = hd.moverState();
    const f = hd.bodyFootprint();
    return {
      label: cfg.label,
      dt: +dt.toFixed(4),
      impacts: log.length,
      firstHitT: +firstHitT.toFixed(3),
      hitPose,
      first: log[0] ?? null,
      normal,
      endX: +f.x.toFixed(2),
      endZ: +f.z.toFixed(2),
      moverX: +m.x.toFixed(2),
      moverZ: +m.z.toFixed(2),
      maxPen: +maxPen.toFixed(4),
      hp: s.hp,
      mode: s.mode,
    };
  };
  const dts = [1 / 240, 1 / 120, 1 / 60, 1 / 30];
  const out = { spot: { x: sx, z: sz }, staticHit: [], staticGhost: [], moveHit: [], moveLate: [] };
  for (const dt of dts) out.staticHit.push(run({ label: 'static', dt, T: 1.6 }));
  for (const dt of [1 / 120, 1 / 60, 1 / 30]) out.staticGhost.push(run({ label: 'ghost', dt, T: 1.6, zOff: 3.8 }));
  for (const dt of dts) out.moveHit.push(run({ label: 'move', dt, playerVz: 20, T: 2.4, lead: 7.5, cutoff: 0.95 }));
  for (const dt of [1 / 120, 1 / 60, 1 / 30]) out.moveLate.push(run({ label: 'late', dt, playerVz: 20, T: 1.5, lead: -90, cutoff: 0.95 }));
  return out;
});

if (G.error) {
  check('moving collider ordering tests', false, G.error);
} else {
  const hitOk = (r) =>
    r.impacts >= 1 &&
    r.first?.colliderId === 'qa-mover' &&
    r.first?.kind === 'traffic' &&
    r.maxPen <= 0.05 &&
    r.firstHitT > 0 &&
    r.hp === 100 &&
    r.mode === 'playing' &&
    Math.abs(Math.hypot(r.first.nx, r.first.nz) - 1) <= 0.03;
  const st = G.staticHit;
  const stT = st.map((r) => r.firstHitT);
  check(
    'mover crosses stationary player at 30 m/s → hit across dt 1/240…1/30 (no ghost)',
    st.every((r) => hitOk(r) && r.first.nx > 0.8) && Math.max(...stT) - Math.min(...stT) <= 0.05,
    `hitT=${J(stT)} maxPen=${J(st.map((r) => r.maxPen))} n=${J(st[0].normal)} end=${J(st.map((r) => [r.endX, r.endZ]))}`,
  );
  check(
    'mover with lateral offset clears the body → 0 impacts (no ghost hit)',
    G.staticGhost.every((r) => r.impacts === 0 && r.maxPen <= 0.05),
    `impacts=${J(G.staticGhost.map((r) => r.impacts))} maxPen=${Math.max(...G.staticGhost.map((r) => r.maxPen))}`,
  );
  const mh = G.moveHit;
  const mhT = mh.map((r) => r.firstHitT);
  check(
    'mover crosses moving player (20 m/s +Z) at the crossing instant → hit across dt',
    mh.every((r) => hitOk(r)) && Math.max(...mhT) - Math.min(...mhT) <= 0.05,
    `hitT=${J(mhT)} maxPen=${Math.max(...mh.map((r) => r.maxPen))} end=${J(mh.map((r) => [r.endX, r.endZ]))}`,
  );
  check(
    'mover arriving after the player passed → 0 impacts (ordering, no late hit)',
    G.moveLate.every((r) => r.impacts === 0),
    `impacts=${J(G.moveLate.map((r) => r.impacts))} end=${J(G.moveLate.map((r) => [r.endX, r.endZ]))}`,
  );
  check(
    'mover tests ran at the flat open spot',
    true,
    `spot=(${G.spot.x}, ${G.spot.z}) runs=${st.length + G.staticGhost.length + mh.length + G.moveLate.length}`,
  );
}

/* ====================================================================== I */
/* Wildlife: deer carry one persistent collider discoverable only through the
 * live collider query (not the static prop list). Driving into a deer (which
 * bolts on approach) produces a single `animal` response even though the car
 * keeps pressing into it well inside the 0.25 s crash cooldown. */

const I = await page.evaluate(() => {
  const hd = window.__HD__;
  const Q = window.__QA__;
  hd.simPause(true);
  hd.setTrafficEnabled(false);
  hd.stageMover(null);
  const spot = Q.clearSpot();
  hd.teleport(spot.x, spot.z, 0);
  const s0 = hd.snapshot();
  const at = s0.wildlife.nearestDeerAt;
  const deer = { x: at[0], z: at[1] };
  let chosen = null;
  for (let k = 0; k < 12 && !chosen; k++) {
    const a = (k / 12) * Math.PI * 2;
    const dx = Math.cos(a);
    const dz = Math.sin(a);
    const startX = deer.x - dx * 4.2;
    const startZ = deer.z - dz * 4.2;
    if (Math.abs(startX) > 1850 || Math.abs(startZ) > 1850) continue;
    let hMin = Infinity;
    let hMax = -Infinity;
    let clear = true;
    for (let s = -1.5; s <= 4.5 && clear; s += 0.5) {
      for (const side of [-1.0, 0, 1.0]) {
        const h = hd.heightAt(startX + dx * s - dz * side, startZ + dz * s + dx * side);
        if (h < hMin) hMin = h;
        if (h > hMax) hMax = h;
      }
      const px = startX + dx * s;
      const pz = startZ + dz * s;
      const py = hd.heightAt(px, pz) + 0.62;
      for (const c of hd.collidersNear(px, pz, 4)) {
        if (c.tag === 'animal') continue;
        if (!Q.vertOverlap(c, py)) continue;
        if (Q.shapeGap(c, px, pz) < 1.35) {
          clear = false;
          break;
        }
      }
    }
    if (!clear || hMax - hMin > 1.2) continue;
    chosen = { dx, dz, startX, startZ, yaw: Math.atan2(dx, dz) };
  }
  if (!chosen) return { error: 'no deer approach' };
  hd.setInvuln(999);
  hd.setHp(100);
  hd.teleport(chosen.startX, chosen.startZ, chosen.yaw);
  hd.clearImpactLog();
  const p0 = hd.physics();
  if (Math.hypot(p0.x - chosen.startX, p0.z - chosen.startZ) > 0.05) return { error: 'teleport moved' };
  const deerCol = hd.collidersNear(deer.x, deer.z, 6).find((c) => c.tag === 'animal') ?? null;
  const nearbyDeerIds = hd
    .collidersNear(chosen.startX, chosen.startZ, 14)
    .filter((c) => c.tag === 'animal')
    .map((c) => c.id);
  const dt = 1 / 60;
  const driveSteps = Math.round(0.45 / dt);
  const total = driveSteps + Math.round(0.6 / dt);
  let hitStep = -1;
  let minGap = Infinity;
  let targetId = deerCol?.id ?? null;
  let contacts = 0;
  let prevHit = false;
  for (let i = 0; i < total; i++) {
    if (hitStep < 0 && i < driveSteps) hd.debugSetMotion(chosen.dx * 22, chosen.dz * 22);
    hd.simStep(dt, {});
    const log = hd.impactLog();
    if (hitStep < 0 && log.length > 0) {
      hitStep = i;
      targetId = log[0].colliderId ?? targetId;
    }
    const f = hd.bodyFootprint();
    const py = hd.physics().y;
    let col = null;
    for (const c of hd.collidersNear(f.x, f.z, 6)) {
      if (c.tag === 'animal' && (targetId === null || c.id === targetId)) {
        col = c;
        break;
      }
    }
    if (col) {
      const g = Q.bodyGapTo(col, f, py);
      if (g < minGap) minGap = g;
      const touching = g < 0.02;
      if (touching && !prevHit) contacts++;
      prevHit = touching;
    }
  }
  const log = hd.impactLog();
  const s = hd.snapshot();
  return {
    ok: true,
    deer,
    initialDeer: deerCol ? { id: deerCol.id, x: +deerCol.x.toFixed(2), z: +deerCol.z.toFixed(2), r: deerCol.radius, h: deerCol.height } : null,
    nearbyDeerIds,
    approach: { startX: +chosen.startX.toFixed(2), startZ: +chosen.startZ.toFixed(2) },
    impacts: log.length,
    first: log[0] ?? null,
    kinds: [...new Set(log.map((e) => e.kind))],
    ids: [...new Set(log.map((e) => e.colliderId))],
    hitStep,
    contacts,
    minGap: Number.isFinite(minGap) ? +minGap.toFixed(4) : null,
    hp: s.hp,
    mode: s.mode,
    propsAnimalCount: hd.collidersBy({ world: 'static', tag: 'animal', limit: 5 }).length,
  };
});

if (I.error) {
  check('deer double-hit within 0.25 s produces a single animal response', false, I.error);
} else {
  const f = I.first;
  const ok =
    I.initialDeer !== null &&
    I.propsAnimalCount === 0 &&
    I.impacts === 1 &&
    f?.kind === 'animal' &&
    /^deer-\d+$/.test(f?.colliderId ?? '') &&
    I.nearbyDeerIds.includes(f.colliderId) &&
    I.hitStep >= 0 &&
    I.minGap !== null &&
    I.minGap >= -0.05 &&
    I.hp === 100 &&
    I.mode === 'playing';
  check(
    'deer double-hit within 0.25 s produces a single animal response',
    ok,
    `deer=${J(I.initialDeer)} contacts=${I.contacts} impacts=${I.impacts} kind=${f?.kind} id=${f?.colliderId} n=(${f?.nx?.toFixed(2)},${f?.nz?.toFixed(2)}) minGap=${I.minGap} hp=${I.hp}`,
  );
}

/* ====================================================================== K */
/* Reset / teleport depenetration into solid props (no damage, no impact)
 * and the adaptive substep budget at 400 km/h with clamped dt = 0.05. */

const K = await page.evaluate(() => {
  const hd = window.__HD__;
  const Q = window.__QA__;
  hd.simPause(true);
  hd.setTrafficEnabled(false);
  hd.stageMover(null);
  const all = hd.collidersBy({ world: 'static', limit: 30000 });
  const out = {};
  const caseTp = (label, x, z, yaw, targetDesc) => {
    hd.setInvuln(0);
    hd.setHp(100);
    hd.clearImpactLog();
    hd.teleport(x, z, yaw);
    const p = hd.physics();
    const f = hd.bodyFootprint();
    const g = Q.bodyMinGap();
    const s = hd.snapshot();
    let targetGap = null;
    for (const c of hd.collidersNear(f.x, f.z, 14)) {
      if (Q.matchTarget(c, targetDesc)) {
        targetGap = Q.bodyGapTo(c, f, p.y);
        break;
      }
    }
    out[label] = {
      x: +p.x.toFixed(3),
      z: +p.z.toFixed(3),
      moved: +Math.hypot(p.x - x, p.z - z).toFixed(2),
      minGap: g.gap === null ? null : +g.gap.toFixed(4),
      minGapId: g.id,
      targetGap: targetGap === null ? null : +targetGap.toFixed(4),
      impacts: hd.impactLog().length,
      hp: s.hp,
      mode: s.mode,
    };
  };
  const tree = all.find((c) => c.id === 'tree-2');
  caseTp('intoTree', tree.x, tree.z, 0, { id: 'tree-2' });
  caseTp('intoTreeYaw', tree.x, tree.z, 1.2, { id: 'tree-2' });
  const bld = all.find((c) => c.tag === 'building' && c.shape === 'obb');
  caseTp('intoBuilding', bld.x, bld.z, 0, { id: null, kind: 'building', shape: 'obb', x: bld.x, z: bld.z });

  const spot = Q.clearSpot();
  let corridor = null;
  for (let k = 0; k < 12 && !corridor; k++) {
    const a = (k / 12) * Math.PI * 2;
    const dx = Math.sin(a);
    const dz = Math.cos(a);
    const len = 62;
    const ex = spot.x + dx * len;
    const ez = spot.z + dz * len;
    if (Math.abs(ex) > 1850 || Math.abs(ez) > 1850) continue;
    let blocked = false;
    for (let t = 0; t <= len && !blocked; t += 2.5) {
      const px = spot.x + dx * t;
      const pz = spot.z + dz * t;
      for (const c of hd.collidersNear(px, pz, 4)) {
        if (Q.shapeGap(c, px, pz) < 1.2) {
          blocked = true;
          break;
        }
      }
    }
    if (!blocked) corridor = { dx, dz, ex, ez };
  }
  const budget = (speedKph, dt, steps) => {
    const speed = speedKph / 3.6;
    hd.setInvuln(999);
    hd.setHp(100);
    hd.teleport(spot.x, spot.z, Math.atan2(corridor.dx, corridor.dz));
    hd.clearImpactLog();
    const p0 = hd.physics();
    const acc0 = hd.carPhysics().accumulator;
    let maxAcc = 0;
    let exhausted = 0;
    let maxSub = 0;
    let minFixed = Infinity;
    let maxFixed = 0;
    let totalFixed = 0;
    let totalSweeps = 0;
    let maxPasses = 0;
    let residualMax = 0;
    for (let i = 0; i < steps; i++) {
      hd.debugSetMotion(corridor.dx * speed, corridor.dz * speed);
      hd.simStep(dt, {});
      const ps = hd.carPhysics();
      if (ps.accumulator > maxAcc) maxAcc = ps.accumulator;
      if (ps.accumulatorExhausted) exhausted++;
      if (ps.substeps > maxSub) maxSub = ps.substeps;
      if (ps.fixedSteps < minFixed) minFixed = ps.fixedSteps;
      if (ps.fixedSteps > maxFixed) maxFixed = ps.fixedSteps;
      totalFixed += ps.fixedSteps;
      totalSweeps += ps.sweeps;
      if (ps.passes > maxPasses) maxPasses = ps.passes;
      if (ps.residual > residualMax) residualMax = ps.residual;
    }
    const p1 = hd.physics();
    const accEnd = hd.carPhysics().accumulator;
    const travelled = Math.hypot(p1.x - p0.x, p1.z - p0.z);
    const expected = steps * dt * speed;
    /* Total simulated time accounted for by the accumulator: every fixed
       step actually executed plus whatever is still banked. */
    const simulated = totalFixed * (1 / 120) + accEnd - acc0;
    const wanted = steps * dt;
    return {
      speedKph,
      dt: +dt.toFixed(4),
      steps,
      maxAcc: +maxAcc.toFixed(5),
      accEnd: +accEnd.toFixed(5),
      exhausted,
      maxSub,
      fixedSteps: [minFixed, maxFixed],
      totalFixed,
      simulated: +simulated.toFixed(4),
      wanted: +wanted.toFixed(4),
      timeError: +(wanted - simulated).toFixed(5),
      totalSweeps,
      maxPasses,
      residualMax: +residualMax.toFixed(4),
      travelled: +travelled.toFixed(2),
      expected: +expected.toFixed(2),
      travelRatio: +(travelled / expected).toFixed(3),
      impacts: hd.impactLog().length,
      hp: hd.snapshot().hp,
      mode: hd.snapshot().mode,
    };
  };
  if (corridor) {
    out.budget400 = budget(400, 0.05, 10);
    out.budget300 = budget(300, 0.05, 10);
    out.budgetClamped = budget(400, 0.2, 1);
    out.budget120 = budget(120, 1 / 120, 30);
  }
  out.maxSubstepsLimit = hd.carPhysics().maxSubsteps;
  return out;
});

{
  const t = K.intoTree;
  check(
    'teleport into tree centre depenetrates without damage or impact',
    t.moved >= 1.2 && t.minGap >= -0.02 && t.targetGap !== null && t.targetGap >= -0.02 && t.impacts === 0 && t.hp === 100 && t.mode === 'playing',
    J(t),
  );
  const ty = K.intoTreeYaw;
  check('teleport into tree centre at arbitrary yaw depenetrates', ty.moved >= 1.2 && ty.minGap >= -0.02 && ty.impacts === 0 && ty.hp === 100, J(ty));
  const b = K.intoBuilding;
  check(
    'teleport into building OBB centre depenetrates to outside the footprint without damage',
    b.moved >= 2.0 && b.minGap >= -0.02 && b.targetGap !== null && b.targetGap >= -0.02 && b.impacts === 0 && b.hp === 100 && b.mode === 'playing',
    J(b),
  );
  for (const [label, b] of [['400 km/h dt 0.05', K.budget400], ['300 km/h dt 0.05', K.budget300], ['120 km/h dt 1/120', K.budget120]]) {
    if (!b) {
      check(`substep budget ${label}: no dropped time`, false, 'no clear corridor');
      continue;
    }
    /* Adaptive substepping (<= 0.25 m per collision substep) must engage at
       speed: several sweeps per fixed 1/120 s step at 300 / 400 km/h. */
    const minSweepRatio = b.speedKph >= 400 ? 3 : b.speedKph >= 300 ? 2.5 : 1.5;
    const ok =
      b.exhausted === 0 &&
      b.maxAcc < 1 / 120 + 1e-6 &&
      b.accEnd < 1 / 120 &&
      Math.abs(b.timeError) <= 0.002 &&
      b.totalFixed * (1 / 120) >= b.wanted - 1 / 120 - 1e-6 &&
      b.totalSweeps >= b.totalFixed * minSweepRatio &&
      b.impacts === 0 &&
      b.travelRatio >= 0.75 &&
      b.hp === 100 &&
      b.mode === 'playing';
    check(
      `substep budget ${label}: accumulator never exhausts, adaptive substeps engage, no dropped time`,
      ok,
      `maxAcc=${b.maxAcc} accEnd=${b.accEnd} exhausted=${b.exhausted} maxSub=${b.maxSub} fixedSteps=${J(b.fixedSteps)} simulated=${b.simulated}/${b.wanted}s (err ${b.timeError}) sweeps=${b.totalSweeps} (${(b.totalSweeps / b.totalFixed).toFixed(2)}/step, need ${minSweepRatio}) travelled=${b.travelled}/${b.expected} m (${b.travelRatio})`,
    );
  }
  const bc = K.budgetClamped;
  check(
    'substep budget clamp: dt 0.2 s clamps to 0.05 s, accumulator never exhausts, no dropped time',
    bc && bc.exhausted === 0 && Math.abs(bc.simulated - 0.05) <= 1 / 120 + 1e-4 && bc.totalFixed === 6 && bc.accEnd < 1 / 120 && bc.impacts === 0 && bc.hp === 100 && bc.mode === 'playing',
    bc ? `simulated=${bc.simulated}s fixedSteps=${J(bc.fixedSteps)} accEnd=${bc.accEnd} exhausted=${bc.exhausted} sweeps=${bc.totalSweeps}` : 'no corridor',
  );
  check('adaptive substep cap readable', K.maxSubstepsLimit >= 8, `MAX_SUBSTEPS=${K.maxSubstepsLimit}`);
}

/* ====================================================================== J1 */
/* Camera clearance (static): boom pulled in when a wall or tree trunk sits
 * behind the car; scripted autopilot drives along town / forest / highway
 * roads sampling `cameraClearance()` every frame. */

const J1 = await page.evaluate((bld) => {
  const hd = window.__HD__;
  const Q = window.__QA__;
  hd.simPause(true);
  hd.setTrafficEnabled(false);
  hd.stageMover(null);
  const behind = {};
  const sampleSteps = (label, x, z, yaw, steps) => {
    hd.teleport(x, z, yaw);
    hd.clearImpactLog();
    const p = hd.physics();
    const moved = Math.hypot(p.x - x, p.z - z);
    let maxPen = 0;
    let minClear = 99;
    let blocked = 0;
    let last = null;
    for (let i = 0; i < steps; i++) {
      hd.simStep(1 / 60, {});
      const cc = hd.cameraClearance();
      if (cc.penetration > maxPen) maxPen = cc.penetration;
      if (cc.clearance < minClear) minClear = cc.clearance;
      if (cc.boomBlocked) blocked++;
      last = cc;
    }
    behind[label] = {
      moved: +moved.toFixed(3),
      maxPen,
      minClear,
      blocked,
      steps,
      last,
      impacts: hd.impactLog().length,
      mode: hd.snapshot().mode,
    };
  };
  if (bld) {
    hd.setInvuln(999);
    hd.setHp(100);
    const dx = Math.sin(bld.ap.yaw);
    const dz = Math.cos(bld.ap.yaw);
    // 3.5 m in front of the wall, facing away: the boom would cross the facade.
    sampleSteps('building', bld.ap.startX + dx * 1.5, bld.ap.startZ + dz * 1.5, bld.ap.yaw + Math.PI, 10);
  }
  {
    const tree = hd.collidersBy({ world: 'static', idPrefix: 'tree-2', limit: 5 }).find((c) => c.id === 'tree-2');
    if (tree) {
      hd.setInvuln(999);
      hd.setHp(100);
      sampleSteps('tree', tree.x, tree.z - 2.8, Math.PI, 10);
    }
  }
  const roads = hd.roadPoints(1);
  const driveRoad = (roadId, frac, seconds, lat = 0) => {
    const road = roads.find((r) => r.id === roadId);
    if (!road) return { error: 'no road ' + roadId };
    const pts = road.points;
    const n = pts.length;
    // Right vector (t.z, -t.x) matches roads.ts RibbonPoint / lateral sign:
    // positive `lat` is right of the direction of travel.
    const roadRight = (i) => {
      const a = pts[Math.max(0, i - 1)];
      const b = pts[Math.min(n - 1, i + 1)];
      const dx = b[0] - a[0];
      const dz = b[1] - a[1];
      const len = Math.hypot(dx, dz) || 1;
      return [dz / len, -dx / len];
    };
    const roadOffset = (i, lateral) => {
      if (lateral === 0) return pts[i];
      const r = roadRight(i);
      return [pts[i][0] + r[0] * lateral, pts[i][1] + r[1] * lateral];
    };
    let idx = Math.round(frac * (n - 3));
    const la0 = Math.min(n - 1, idx + 8);
    const start = roadOffset(idx, lat);
    const ahead0 = roadOffset(la0, lat);
    const yaw0 = Math.atan2(ahead0[0] - start[0], ahead0[1] - start[1]);
    hd.setInvuln(999);
    hd.setHp(100);
    hd.teleport(start[0], start[1], yaw0);
    hd.clearImpactLog();
    const dt = 1 / 60;
    const steps = Math.round(seconds / dt);
    let maxPen = 0;
    let minClear = 99;
    let minTerrain = 99;
    let blocked = 0;
    let travelled = 0;
    let maxOff = 0;
    let minSpeed = 999;
    let maxSpeed = 0;
    let prevX = hd.physics().x;
    let prevZ = hd.physics().z;
    for (let i = 0; i < steps; i++) {
      const p = hd.physics();
      let bi = idx;
      let bd = Infinity;
      for (let j = Math.max(0, idx - 6); j <= Math.min(n - 1, idx + 24); j++) {
        const dx = pts[j][0] - p.x;
        const dz = pts[j][1] - p.z;
        const d = dx * dx + dz * dz;
        if (d < bd) {
          bd = d;
          bi = j;
        }
      }
      idx = bi;
      const la = Math.min(n - 1, idx + 8);
      const ahead = roadOffset(la, lat);
      const des = Math.atan2(ahead[0] - p.x, ahead[1] - p.z);
      const err = Q.wrap(des - p.yaw);
      const steer = Math.max(-1, Math.min(1, err * 2.4));
      const sp = hd.snapshot().speedKph;
      const ctrl = { throttle: sp > 72 ? 0.1 : 0.75, steer };
      if (sp > 86) ctrl.brake = 0.2;
      hd.simStep(dt, ctrl);
      const cc = hd.cameraClearance();
      if (cc.penetration > maxPen) maxPen = cc.penetration;
      if (cc.clearance < minClear) minClear = cc.clearance;
      if (cc.terrainGap < minTerrain) minTerrain = cc.terrainGap;
      if (cc.boomBlocked) blocked++;
      const q = hd.physics();
      travelled += Math.hypot(q.x - prevX, q.z - prevZ);
      prevX = q.x;
      prevZ = q.z;
      const off = Math.sqrt(bd);
      if (off > maxOff) maxOff = off;
      if (sp < minSpeed) minSpeed = sp;
      if (sp > maxSpeed) maxSpeed = sp;
      if (hd.snapshot().mode !== 'playing') break;
    }
    return {
      road: roadId,
      lat,
      maxPen,
      minClear,
      minTerrain: +minTerrain.toFixed(3),
      blocked,
      travelled: +travelled.toFixed(1),
      maxOff: +maxOff.toFixed(2),
      impacts: hd.impactLog().length,
      minSpeed: Math.round(minSpeed),
      maxSpeed: Math.round(maxSpeed),
      hp: hd.snapshot().hp,
      mode: hd.snapshot().mode,
    };
  };
  const drives = {
    town: driveRoad('town', 0.28, 2.4),
    town2: driveRoad('town', 0.6, 2.4),
    mountain: driveRoad('mountain', 0.3, 2.4),
    valley: driveRoad('valley', 0.35, 2.4),
    highway: driveRoad('highway', 0.3, 2.4, 4.75),
  };
  return { behind, drives };
}, B.buildingFace ? { ap: B.buildingFace.ap } : null);

{
  const b = J1.behind.building;
  check(
    'camera boom pulls in for a building wall behind the car (boomBlocked, pen <= 0.15)',
    b && b.blocked >= 1 && b.maxPen <= 0.15 && b.minClear >= -0.15 && b.moved <= 0.05 && b.impacts === 0,
    J(b),
  );
  const t = J1.behind.tree;
  check(
    'camera boom pulls in for a tree trunk behind the car (boomBlocked, pen <= 0.15)',
    t && t.blocked >= 1 && t.maxPen <= 0.15 && t.minClear >= -0.15 && t.moved <= 0.05 && t.impacts === 0,
    J(t),
  );
  for (const [id, d] of Object.entries(J1.drives)) {
    check(
      `camera clearance on ${id} drive (pen <= 0.15, terrain gap > 0.1)`,
      !d.error && d.travelled >= 12 && d.maxPen <= 0.15 && d.minTerrain >= 0.1 && d.hp === 100 && d.mode === 'playing',
      J(d),
    );
  }
}

/* ====================================================================== H1 */
/* NPC-vs-static soak, static world: 120 s at 60 Hz with traffic + wildlife
 * live and the player parked in an open field. Every 0.25 s: traffic
 * overlaps === 0, zero 2D SAT overlap between visible NPC OBBs and every
 * solid prop (vertical range checked), zero player-vs-NPC penetration. */

const H1 = await page.evaluate(() => {
  const hd = window.__HD__;
  const Q = window.__QA__;
  hd.simPause(true);
  hd.stageMover(null);
  const spot = Q.clearSpot();
  hd.setTrafficEnabled(true);
  hd.setInvuln(99999);
  hd.setHp(100);
  hd.teleport(spot.x, spot.z, 0);
  for (let i = 0; i < 60; i++) hd.simStep(1 / 60, {});
  const NPC_HL = 2.12;
  const NPC_HW = 0.98;
  const pointObbPen = (cx, cz, yaw, hl, hw, px, pz) => {
    const s = Math.sin(yaw);
    const c = Math.cos(yaw);
    const dx = px - cx;
    const dz = pz - cz;
    const lf = dx * s + dz * c;
    const lr = dx * c - dz * s;
    const df = hl - Math.abs(lf);
    const dr = hw - Math.abs(lr);
    if (df > 0 && dr > 0) return Math.min(df, dr);
    return -Math.hypot(Math.max(0, -df), Math.max(0, -dr));
  };
  const obbPen = (cx, cz, yaw, hl, hw, col) => {
    if (col.shape === 'circle') {
      const s = Math.sin(yaw);
      const c = Math.cos(yaw);
      const dx = col.x - cx;
      const dz = col.z - cz;
      const lf = dx * s + dz * c;
      const lr = dx * c - dz * s;
      const qf = Math.max(-hl, Math.min(hl, lf));
      const qr = Math.max(-hw, Math.min(hw, lr));
      return col.radius - Math.hypot(lf - qf, lr - qr);
    }
    if (col.shape === 'obb') {
      const ax = [Math.sin(yaw), Math.cos(yaw)];
      const az = [Math.cos(yaw), -Math.sin(yaw)];
      const ay = col.yaw ?? 0;
      const bx = [Math.sin(ay), Math.cos(ay)];
      const bz = [Math.cos(ay), -Math.sin(ay)];
      let minOv = Infinity;
      for (let i = 0; i < 8; i++) {
        const ux = i < 4 ? ax[i % 2] : bx[i % 2];
        const uz = i < 4 ? az[i % 2] : bz[i % 2];
        const ra = hl * Math.abs(ax[0] * ux + az[0] * uz) + hw * Math.abs(ax[1] * ux + az[1] * uz);
        const rb = col.halfLength * Math.abs(bx[0] * ux + bz[0] * uz) + col.halfWidth * Math.abs(bx[1] * ux + bz[1] * uz);
        const dist = Math.abs((col.x - cx) * ux + (col.z - cz) * uz);
        const ov = ra + rb - dist;
        if (ov < minOv) minOv = ov;
        if (ov <= 0) return 0;
      }
      return minOv;
    }
    let best = Infinity;
    for (let i = 0; i <= 12; i++) {
      const t = i / 12;
      const sx = col.ax + (col.bx - col.ax) * t;
      const sz = col.az + (col.bz - col.az) * t;
      const s = Math.sin(yaw);
      const c = Math.cos(yaw);
      const dx = sx - cx;
      const dz = sz - cz;
      const lf = dx * s + dz * c;
      const lr = dx * c - dz * s;
      const qf = Math.max(-hl, Math.min(hl, lf));
      const qr = Math.max(-hw, Math.min(hw, lr));
      const d = Math.hypot(lf - qf, lr - qr) - col.radius;
      if (d < best) best = d;
    }
    return -best;
  };
  const agg = { samples: 0, maxOverlaps: 0, staticHits: 0, maxStaticPen: 0, worstStatic: null, maxCarOffset: 0, maxCarOffsetRatio: 0, maxYawErr: 0, maxPlayerPen: 0, maxPlayerPenId: null, cars: 0, offRoute: 0 };
  const t0 = performance.now();
  for (let i = 0; i < 7200; i++) {
    hd.simStep(1 / 60, {});
    if (i % 15 !== 14) continue;
    const s = hd.snapshot();
    agg.samples++;
    if (s.traffic.overlaps > agg.maxOverlaps) agg.maxOverlaps = s.traffic.overlaps;
    if (s.mode !== 'playing') {
      agg.aborted = s.mode;
      break;
    }
    const cars = hd.trafficCars(true).filter((c) => c.visible && !c.parked);
    agg.cars = Math.max(agg.cars, cars.length);
    const seen = new Set();
    for (const c of cars) {
      seen.add(c.index);
      const gY = hd.heightAt(c.x, c.z);
      const yLo = gY + 0.1;
      const yHi = gY + 1.42;
      for (const col of hd.collidersNear(c.x, c.z, 3.6)) {
        if (col.kind === 'traffic') continue;
        if (col.shape === 'obb' && col.halfLength > 3.5) {
          // Skip transverse billboard/rail-style spans only if clearly far in Y.
        }
        const top = col.yMax ?? col.y + col.height;
        const bot = col.yMin ?? col.y;
        if (bot >= yHi || top <= yLo) continue;
        const pen = obbPen(c.x, c.z, c.yaw, NPC_HL, NPC_HW, col);
        if (pen > 0.05) {
          agg.staticHits++;
          if (pen > agg.maxStaticPen) {
            agg.maxStaticPen = pen;
            agg.worstStatic = {
              j: c.index,
              x: +c.x.toFixed(1),
              z: +c.z.toFixed(1),
              yaw: +c.yaw.toFixed(2),
              col: { id: col.id, tag: col.tag, shape: col.shape, x: +col.x.toFixed(1), z: +col.z.toFixed(1), r: col.radius },
            };
          }
        }
      }
      const off = Math.abs(c.laneOffset ?? 0);
      if (off > agg.maxCarOffset) agg.maxCarOffset = off;
      const ratio = off / Math.max(0.1, c.laneWidth ?? 3);
      if (ratio > agg.maxCarOffsetRatio) agg.maxCarOffsetRatio = ratio;
      if (Math.abs(c.yawError ?? 0) > agg.maxYawErr) agg.maxYawErr = Math.abs(c.yawError ?? 0);
      // player vs NPC, two-circle body vs NPC OBB
      const pf = hd.bodyFootprint();
      for (const [qx, qz] of [[pf.frontX, pf.frontZ], [pf.rearX, pf.rearZ]]) {
        const sn = Math.sin(c.yaw);
        const cs = Math.cos(c.yaw);
        const dx = qx - c.x;
        const dz = qz - c.z;
        const lf = dx * sn + dz * cs;
        const lr = dx * cs - dz * sn;
        const df = Math.abs(lf) - NPC_HL;
        const dr = Math.abs(lr) - NPC_HW;
        /* Signed gap between the body circle and the NPC OBB (>0 apart). */
        const gap = Math.hypot(Math.max(df, 0), Math.max(dr, 0)) - pf.bodyRadius;
        const pen = -gap;
        if (pen > agg.maxPlayerPen) {
          agg.maxPlayerPen = pen;
          agg.maxPlayerPenId = c.index;
        }
      }
    }
    agg.offRoute += Math.max(0, cars.length - seen.size);
  }
  agg.ms = Math.round(performance.now() - t0);
  agg.finalTraffic = hd.snapshot().traffic;
  agg.hp = hd.snapshot().hp;
  return agg;
});

check(
  'static soak 120 s: NPC-vs-static zero overlaps, traffic.overlaps === 0',
  H1.samples >= 470 && H1.aborted === undefined && H1.maxOverlaps === 0 && H1.staticHits === 0 && H1.maxStaticPen <= 0.05 && H1.finalTraffic.cars === 96 && H1.finalTraffic.routes >= 8,
  `samples=${H1.samples} cars≤${H1.cars} staticHits=${H1.staticHits} maxPen=${H1.maxStaticPen} worst=${J(H1.worstStatic)} overlaps=${H1.maxOverlaps} laneOffsetMax=${H1.maxCarOffset.toFixed(2)} (${(H1.maxCarOffsetRatio * 100).toFixed(0)}% lane) yawErr=${H1.maxYawErr} ${H1.ms}ms`,
);
check(
  'static soak: player-vs-NPC penetration <= 0.05 m each sample',
  H1.maxPlayerPen <= 0.05,
  `maxPlayerPen=${H1.maxPlayerPen.toFixed(4)} m (npc ${H1.maxPlayerPenId})`,
);

/* ====================================================================== F2 */
/* Sweep stress at 300 & 400 km/h into an oncoming moving NPC (`qa-mover`
 * travelling toward the player at 25 m/s head-on, plus a lateral-offset
 * ghost control) across dt 1/240 … 0.05. Contact must occur, the player must
 * never pass through the mover, penetration <= 0.05 m, and the outcome stays
 * consistent across step rates. */

const F2 = await page.evaluate(() => {
  const hd = window.__HD__;
  const Q = window.__QA__;
  hd.simPause(true);
  hd.setTrafficEnabled(false);
  hd.stageMover(null);
  const spot = Q.clearSpot();
  if (!spot) return { error: 'no clear spot' };
  /* Longest straight collider-free corridor from the open spot. */
  let corridor = null;
  for (let k = 0; k < 24; k++) {
    const a = (k / 24) * Math.PI * 2;
    const dx = Math.sin(a);
    const dz = Math.cos(a);
    let len = 0;
    for (let t = 0; t <= 110; t += 2.5) {
      const px = spot.x + dx * t;
      const pz = spot.z + dz * t;
      if (Math.abs(px) > 1850 || Math.abs(pz) > 1850) break;
      let blocked = false;
      for (const c of hd.collidersNear(px, pz, 4)) {
        if (Q.shapeGap(c, px, pz) < 1.3) {
          blocked = true;
          break;
        }
      }
      if (blocked) break;
      len = t;
    }
    if (!corridor || len > corridor.len) corridor = { dx, dz, len };
  }
  if (!corridor || corridor.len < 85) return { error: 'no corridor', spot, corridor };
  const dx = corridor.dx;
  const dz = corridor.dz;
  const px0 = spot.x + dx * 2;
  const pz0 = spot.z + dz * 2;
  const yaw = Math.atan2(dx, dz);
  const groundY = hd.heightAt(px0, pz0);
  const D0 = 60;
  const MOVER_V = 25;
  const dts = [1 / 240, 1 / 120, 1 / 60, 1 / 30, 1 / 20, 0.05];
  const run = (cfg) => {
    const dt = cfg.dt;
    const speed = cfg.speedKph / 3.6;
    const zx = -dz;
    const zz = dx;
    hd.stageMover(null);
    hd.setInvuln(999);
    hd.setHp(100);
    hd.teleport(px0, pz0, yaw);
    hd.clearImpactLog();
    const mx0 = px0 + dx * D0 + zx * (cfg.latOff ?? 0);
    const mz0 = pz0 + dz * D0 + zz * (cfg.latOff ?? 0);
    hd.stageMover({
      x: mx0,
      z: mz0,
      y: groundY,
      yaw: yaw + Math.PI,
      vx: -dx * MOVER_V,
      vz: -dz * MOVER_V,
      halfLength: 2.2,
      halfWidth: 1.0,
      height: 1.45,
      kind: 'traffic',
    });
    const steps = Math.ceil(1.05 / dt);
    let hitStep = -1;
    let minGap = Infinity;
    let maxRel = -Infinity;
    let prevLen = 0;
    for (let i = 0; i < steps; i++) {
      if (hitStep < 0) hd.debugSetMotion(dx * speed, dz * speed);
      hd.simStep(dt, {});
      const log = hd.impactLog();
      if (hitStep < 0 && log.length > 0) hitStep = i;
      const m = hd.moverState();
      const f = hd.bodyFootprint();
      const py = hd.physics().y;
      const asCol = {
        shape: 'obb',
        x: m.x,
        z: m.z,
        yaw: m.yaw,
        halfLength: m.halfLength,
        halfWidth: m.halfWidth,
        yMin: groundY,
        yMax: groundY + 1.45,
      };
      const g = Q.bodyGapTo(asCol, f, py);
      if (g < minGap) minGap = g;
      const rel = (f.x - m.x) * dx + (f.z - m.z) * dz;
      if (rel > maxRel) maxRel = rel;
      if (hd.snapshot().mode !== 'playing') break;
    }
    const log = hd.impactLog();
    const s = hd.snapshot();
    const m = hd.moverState();
    const f = hd.bodyFootprint();
    return {
      label: cfg.label,
      dt: +dt.toFixed(4),
      speedKph: cfg.speedKph,
      hitStep,
      hitT: hitStep >= 0 ? +((hitStep + 1) * dt).toFixed(3) : null,
      impacts: log.length,
      first: log[0] ?? null,
      minGap: Number.isFinite(minGap) ? +minGap.toFixed(4) : null,
      maxRel: +maxRel.toFixed(3),
      endAlong: +((f.x - px0) * dx + (f.z - pz0) * dz).toFixed(2),
      endX: +f.x.toFixed(2),
      endZ: +f.z.toFixed(2),
      moverAlong: +((m.x - px0) * dx + (m.z - pz0) * dz).toFixed(2),
      hp: s.hp,
      mode: s.mode,
    };
  };
  const out = { corridor: { len: +corridor.len.toFixed(1), spot }, hit: {}, ghost: [] };
  for (const kph of [300, 400]) {
    out.hit[kph] = [];
    for (const dt of dts) out.hit[kph].push(run({ label: 'oncoming', speedKph: kph, dt }));
    out.ghost.push(run({ label: 'ghost', speedKph: kph, dt: 1 / 60, latOff: 3.6 }));
  }
  return out;
});

if (F2.error) {
  check('sweep 300/400 km/h into oncoming NPC across dt', false, J(F2));
} else {
  for (const kph of [300, 400]) {
    const runs = F2.hit[kph];
    const ok = runs.every(
      (r) =>
        r.hitStep >= 0 &&
        r.impacts >= 1 &&
        r.first?.colliderId === 'qa-mover' &&
        r.first?.kind === 'traffic' &&
        r.minGap !== null &&
        r.minGap >= -0.05 &&
        r.maxRel < 0 &&
        r.endAlong > 0 &&
        r.endAlong < 58 &&
        r.hp === 100 &&
        r.mode === 'playing',
    );
    const tSpread = Math.max(...runs.map((r) => r.hitT)) - Math.min(...runs.map((r) => r.hitT));
    const endAlongSpread = Math.max(...runs.map((r) => r.endAlong)) - Math.min(...runs.map((r) => r.endAlong));
    const worstGap = Math.min(...runs.map((r) => r.minGap));
    check(
      `sweep oncoming mover @ ${kph} km/h across dt 1/240…0.05: contact, no pass-through, pen <= 0.05`,
      ok && runs.length === 6 && tSpread <= 0.09 && endAlongSpread <= 1.8,
      `hitT=${J(runs.map((r) => r.hitT))} spread=${tSpread.toFixed(3)}s endAlong=${J(runs.map((r) => r.endAlong))} spread=${endAlongSpread.toFixed(2)}m gaps=${J(runs.map((r) => r.minGap))} maxRel=${J(runs.map((r) => r.maxRel))} impacts=${J(runs.map((r) => r.impacts))} kinds=${J(runs.map((r) => r.first?.kind))} ids=${J(runs.map((r) => r.first?.colliderId))} hp=${J(runs.map((r) => r.hp))} mode=${J(runs.map((r) => r.mode))}`,
    );
  }
  check(
    'oncoming mover with lateral offset ghost control → 0 impacts',
    F2.ghost.every((r) => r.impacts === 0 && r.hitStep < 0),
    `impacts=${J(F2.ghost.map((r) => r.impacts))} corridor=${J(F2.corridor)}`,
  );
}


/* ================================================================ ENDLESS */
/* Endless Highway: fleet + chunk collider census, thin rail capsules, rail
 * body-gap 0.02–0.12 m, bridge piers below the deck (no pier contact while
 * crossing), high-speed sweep into rail + oncoming NPC, camera drives, soak. */

const E1 = await page.evaluate(() => {
  const hd = window.__HD__;
  hd.simPause(true);
  hd.stageMover(null);
  hd.setTrafficEnabled(true);
  hd.setInvuln(999);
  hd.setHp(100);
  hd.endlessStart(0, 1.58);
  const s = hd.snapshot();
  const rails = hd.collidersBy({ world: 'endless', tag: 'rail', limit: 2500 });
  const piers = hd.collidersBy({ world: 'endless', tag: 'pier', limit: 600 });
  const lamps = hd.collidersBy({ world: 'endless', idPrefix: 'lamp-', limit: 300 });
  const signs = hd.collidersBy({ world: 'endless', idPrefix: 'sign-post-', limit: 300 });
  const trees = hd.collidersBy({ world: 'endless', idPrefix: 'endless-tree-', limit: 2500 });
  const railBad = rails.filter(
    (r) =>
      r.shape !== 'capsule' ||
      Math.abs(r.radius - 0.05) > 1e-6 ||
      r.kind !== 'pole' ||
      !(r.id ?? '').startsWith('rail-') ||
      !(r.yMax - r.yMin >= 0.2 && r.yMax - r.yMin <= 1.6),
  ).length;
  const pierIds = piers.map((p) => p.id ?? '');
  return {
    fleet: {
      active: s.endless.active,
      cars: s.endless.cars,
      forwardCars: s.endless.forwardCars,
      backwardCars: s.endless.backwardCars,
      railColliders: s.endless.railColliders,
      piers: s.endless.piers,
      lamps: s.endless.lamps,
      signs: s.endless.signs,
      overlaps: s.endless.overlaps,
    },
    rails: rails.length,
    railBad,
    railSample: rails.slice(0, 2).map((r) => ({ id: r.id, r: r.radius, yMin: r.yMin, yMax: r.yMax, kind: r.kind, tag: r.tag, shape: r.shape })),
    piers: piers.length,
    pierKinds: [...new Set(piers.map((p) => `${p.kind}|${p.tag}|${p.shape}`))],
    hasCap: pierIds.some((id) => /^pier-cap-/.test(id)),
    hasColL: pierIds.some((id) => /^pier-col-.*-l$/.test(id)),
    hasColR: pierIds.some((id) => /^pier-col-.*-r$/.test(id)),
    pierIds: pierIds.slice(0, 6),
    lamps: lamps.length,
    signs: signs.length,
    trees: trees.length,
  };
});

check(
  'endless fleet preserved (40 cars = 20 forward + 20 backward)',
  E1.fleet.active && E1.fleet.cars === 40 && E1.fleet.forwardCars === 20 && E1.fleet.backwardCars === 20,
  J(E1.fleet),
);
check(
  'endless rails are thin capsule chains along the visible rail (r 0.05)',
  E1.fleet.railColliders === 1280 && E1.rails >= 1200 && E1.railBad === 0,
  `snapshot railColliders=${E1.fleet.railColliders} capsules=${E1.rails} bad=${E1.railBad} sample=${J(E1.railSample[0])}`,
);
check(
  'endless chunk colliders: bridge pier caps + twin columns, lamps, sign posts, trees',
  E1.hasCap && E1.hasColL && E1.hasColR && E1.pierKinds.length === 1 && E1.pierKinds[0] === 'building|pier|obb' && E1.lamps >= 4 && E1.signs >= 2 && E1.trees >= 20,
  `piers=${E1.piers} ids=${J(E1.pierIds)} lamps=${E1.lamps} signs=${E1.signs} trees=${E1.trees}`,
);

/* C2 + D2: endless rail body-gap replay + bridge pier drive-over. */
const C2 = await page.evaluate(() => {
  const hd = window.__HD__;
  const Q = window.__QA__;
  hd.simPause(true);
  hd.stageMover(null);
  hd.setTrafficEnabled(false);
  const out = {};
  // --- rail crash replay (steer into the right rail from s=360)
  {
    hd.setInvuln(999);
    hd.setHp(100);
    hd.endlessJump(360, 1.58);
    hd.clearImpactLog();
    const dt = 1 / 60;
    let minGap = Infinity;
    let minId = null;
    let hitStep = -1;
    for (let i = 0; i < 600; i++) {
      const ctrl = { throttle: i <= 420 ? 1 : 0, steer: i >= 150 && i <= 161 ? 1 : 0 };
      hd.simStep(dt, ctrl);
      const f = hd.bodyFootprint();
      const py = hd.physics().y;
      for (const c of hd.collidersNear(f.x, f.z, 6)) {
        if (c.tag !== 'rail') continue;
        const g = Q.bodyGapTo(c, f, py);
        if (g < minGap) {
          minGap = g;
          minId = c.id;
        }
      }
      if (hitStep < 0 && hd.impactLog().length > 0) hitStep = i;
    }
    const f = hd.bodyFootprint();
    const py = hd.physics().y;
    let endGap = null;
    let endId = null;
    for (const c of hd.collidersNear(f.x, f.z, 6)) {
      if (c.tag !== 'rail') continue;
      const g = Q.bodyGapTo(c, f, py);
      if (endGap === null || g < endGap) {
        endGap = g;
        endId = c.id;
      }
    }
    const log = hd.impactLog();
    const s = hd.snapshot();
    out.rail = {
      hitStep,
      impacts: log.length,
      kinds: [...new Set(log.map((e) => e.kind))],
      ids: [...new Set(log.map((e) => e.colliderId))],
      first: log[0] ?? null,
      minGap: Number.isFinite(minGap) ? +minGap.toFixed(4) : null,
      minId,
      endGap: endGap === null ? null : +endGap.toFixed(4),
      endId,
      endSpeedKph: s.speedKph,
      endS: +s.endless.s.toFixed(1),
      hp: s.hp,
      mode: s.mode,
    };
  }
  // --- bridge drive-over: piers sit below the deck, no contact crossing
  {
    hd.setInvuln(999);
    hd.setHp(100);
    hd.endlessJump(1090, 1.58);
    hd.clearImpactLog();
    const dt = 1 / 60;
    let minPierGap = Infinity;
    let minPierId = null;
    let maxLift = 0;
    let minOtherGap = Infinity;
    let minOtherId = null;
    let pierSeen = 0;
    let minPierVert = Infinity;
    for (let i = 0; i < 200; i++) {
      hd.simStep(dt, { throttle: 1 });
      const f = hd.bodyFootprint();
      const py = hd.physics().y;
      for (const c of hd.collidersNear(f.x, f.z, 12)) {
        if (c.kind === 'traffic') continue;
        const g = Q.bodyGapTo(c, f, py);
        if (c.tag === 'pier') {
          pierSeen++;
          const vg = py - 0.95 - c.yMax;
          if (vg < minPierVert) minPierVert = vg;
          if (g < minPierGap) {
            minPierGap = g;
            minPierId = c.id;
          }
        } else if (g < minOtherGap) {
          minOtherGap = g;
          minOtherId = c.id;
        }
      }
      const lift = hd.snapshot().endless.bridgeLift;
      if (lift > maxLift) maxLift = lift;
    }
    const log = hd.impactLog();
    const s = hd.snapshot();
    out.bridge = {
      startS: 1090,
      endS: +s.endless.s.toFixed(1),
      maxLift,
      pierSeen,
      minPierVert: Number.isFinite(minPierVert) ? +minPierVert.toFixed(3) : null,
      minPierGap: Number.isFinite(minPierGap) ? +minPierGap.toFixed(3) : null,
      minPierId,
      minOtherGap: Number.isFinite(minOtherGap) ? +minOtherGap.toFixed(3) : null,
      minOtherId,
      pierImpacts: log.filter((e) => e.kind === 'pier' || e.colliderId?.startsWith('pier-')).length,
      impacts: log.length,
      hp: s.hp,
      mode: s.mode,
    };
  }
  return out;
});

check(
  'endless rail replay: body stops clear of the visible rail (0.01–0.12 m gap, no phasing)',
  C2.rail.hitStep >= 0 && C2.rail.impacts >= 1 && C2.rail.kinds.length === 1 && C2.rail.kinds[0] === 'rail' && C2.rail.minGap !== null && C2.rail.minGap >= -0.05 && C2.rail.endGap !== null && C2.rail.endGap >= 0.01 && C2.rail.endGap <= 0.12 && C2.rail.hp === 100,
  `hits=${C2.rail.impacts} ids=${J(C2.rail.ids.slice(0, 3))} minGap=${C2.rail.minGap} (${C2.rail.minId}) endGap=${C2.rail.endGap} (${C2.rail.endId}) endS=${C2.rail.endS} speed=${C2.rail.endSpeedKph}`,
);
check(
  'endless bridge drive-over: deck lift 13 m, piers sit ≥ 0.6 m below the body and never touch',
  C2.bridge.maxLift === 13 && C2.bridge.endS - C2.bridge.startS >= 25 && C2.bridge.pierImpacts === 0 && C2.bridge.pierSeen > 20 && C2.bridge.minPierGap === null && C2.bridge.minPierVert !== null && C2.bridge.minPierVert >= 0.6 && C2.bridge.hp === 100,
  `s ${C2.bridge.startS}→${C2.bridge.endS} lift=${C2.bridge.maxLift} pierCollidersSeen=${C2.bridge.pierSeen} minPierVertGap=${C2.bridge.minPierVert} minOtherGap=${C2.bridge.minOtherGap} (${C2.bridge.minOtherId}) impacts=${C2.bridge.impacts}`,
);
/* ====================================================================== J2 */
/* Endless camera clearance: bridge deck run, shoulder hugging the rail and
 * the rail crash/slide; camera penetration must stay <= 0.15 m. */

const J2 = await page.evaluate(() => {
  const hd = window.__HD__;
  hd.simPause(true);
  hd.stageMover(null);
  hd.setTrafficEnabled(false);
  const drive = (label, s0, lateral, seconds, script) => {
    hd.setInvuln(999);
    hd.setHp(100);
    hd.endlessJump(s0, lateral);
    hd.clearImpactLog();
    const dt = 1 / 60;
    const steps = Math.round(seconds / dt);
    let maxPen = 0;
    let minClear = 99;
    let minTerrain = 99;
    let blocked = 0;
    let maxLift = 0;
    let tainted = 0;
    for (let i = 0; i < steps; i++) {
      hd.simStep(dt, script(i, dt));
      const cc = hd.cameraClearance();
      if (cc.penetration > maxPen) maxPen = cc.penetration;
      if (cc.clearance < minClear) minClear = cc.clearance;
      if (cc.terrainGap < minTerrain) minTerrain = cc.terrainGap;
      if (cc.boomBlocked) blocked++;
      const s = hd.snapshot();
      if (s.endless.bridgeLift > maxLift) maxLift = s.endless.bridgeLift;
      if (s.mode !== 'playing') {
        tainted++;
        break;
      }
    }
    const s = hd.snapshot();
    return {
      label,
      maxPen: +maxPen.toFixed(4),
      minClear: minClear === 99 ? null : +minClear.toFixed(3),
      minTerrain: +minTerrain.toFixed(3),
      blocked,
      maxLift,
      endS: +s.endless.s.toFixed(1),
      impacts: hd.impactLog().length,
      kinds: [...new Set(hd.impactLog().map((e) => e.kind))],
      hp: s.hp,
      mode: s.mode,
      tainted,
    };
  };
  const out = {};
  out.bridge = drive('bridge-deck', 1055, 1.58, 2.4, () => ({ throttle: 1 }));
  out.shoulder = drive('rail-shoulder', 360, 10.6, 2.2, () => ({ throttle: 1 }));
  out.railHit = drive('rail-hit', 360, 1.58, 3.2, (i) => ({
    throttle: i < 200 ? 1 : 0.3,
    steer: i >= 96 && i <= 118 ? 1 : 0,
  }));
  out.bridgeScore = drive('bridge-mid', 1090, 1.58, 1.6, () => ({ throttle: 0.7 }));
  return out;
});

for (const [id, d] of Object.entries(J2)) {
  if (!d || typeof d !== 'object' || !('maxPen' in d)) continue;
  const ok =
    d.tainted === 0 &&
    d.maxPen <= 0.15 &&
    d.minTerrain >= 0.1 &&
    d.hp === 100 &&
    d.mode === 'playing' &&
    d.endS > (id === 'bridge' ? 1060 : 300);
  check(`camera clearance on endless ${id} drive (pen <= 0.15, terrain gap > 0.1)`, ok, J(d));
}
check(
  'endless bridge camera drive actually climbs onto the deck',
  J2.bridge?.maxLift === 13 && J2.bridgeScore?.maxLift === 13,
  `bridge maxLift=${J2.bridge?.maxLift} bridgeScore maxLift=${J2.bridgeScore?.maxLift}`,
);

/* ====================================================================== H2 */
/* NPC-vs-static soak, Endless Highway: 120 s at 60 Hz with the 40-car fleet
 * live and the player parked in the start lane. Every 0.25 s: fleet 40,
 * endless.overlaps === 0, zero OBB SAT overlap between visible NPCs and any
 * rail / chunk prop / pier, zero off-corridor cars, player-vs-NPC pen <= 0.05. */

const H2 = await page.evaluate(() => {
  const hd = window.__HD__;
  const Q = window.__QA__;
  hd.simPause(true);
  hd.stageMover(null);
  hd.setTrafficEnabled(true);
  hd.setInvuln(99999);
  hd.setHp(100);
  hd.endlessJump(0, 1.58);
  for (let i = 0; i < 60; i++) hd.simStep(1 / 60, {});
  const NPC_HL = 2.12;
  const NPC_HW = 0.98;
  const obbPen = (cx, cz, yaw, hl, hw, col) => {
    if (col.shape === 'circle') {
      const s = Math.sin(yaw);
      const c = Math.cos(yaw);
      const dx = col.x - cx;
      const dz = col.z - cz;
      const lf = dx * s + dz * c;
      const lr = dx * c - dz * s;
      const qf = Math.max(-hl, Math.min(hl, lf));
      const qr = Math.max(-hw, Math.min(hw, lr));
      return col.radius - Math.hypot(lf - qf, lr - qr);
    }
    if (col.shape === 'obb') {
      const ax = [Math.sin(yaw), Math.cos(yaw)];
      const az = [Math.cos(yaw), -Math.sin(yaw)];
      const ay = col.yaw ?? 0;
      const bx = [Math.sin(ay), Math.cos(ay)];
      const bz = [Math.cos(ay), -Math.sin(ay)];
      let minOv = Infinity;
      for (let i = 0; i < 8; i++) {
        const ux = i < 4 ? ax[i % 2] : bx[i % 2];
        const uz = i < 4 ? az[i % 2] : bz[i % 2];
        const ra = hl * Math.abs(ax[0] * ux + az[0] * uz) + hw * Math.abs(ax[1] * ux + az[1] * uz);
        const rb = col.halfLength * Math.abs(bx[0] * ux + bz[0] * uz) + col.halfWidth * Math.abs(bx[1] * ux + bz[1] * uz);
        const dist = Math.abs((col.x - cx) * ux + (col.z - cz) * uz);
        const ov = ra + rb - dist;
        if (ov < minOv) minOv = ov;
        if (ov <= 0) return 0;
      }
      return minOv;
    }
    let best = Infinity;
    for (let i = 0; i <= 12; i++) {
      const t = i / 12;
      const sx = col.ax + (col.bx - col.ax) * t;
      const sz = col.az + (col.bz - col.az) * t;
      const s = Math.sin(yaw);
      const c = Math.cos(yaw);
      const dx = sx - cx;
      const dz = sz - cz;
      const lf = dx * s + dz * c;
      const lr = dx * c - dz * s;
      const qf = Math.max(-hl, Math.min(hl, lf));
      const qr = Math.max(-hw, Math.min(hw, lr));
      const d = Math.hypot(lf - qf, lr - qr) - col.radius;
      if (d < best) best = d;
    }
    return -best;
  };
  const agg = {
    samples: 0,
    maxOverlaps: 0,
    staticHits: 0,
    maxStaticPen: 0,
    worstStatic: null,
    maxAbsOffset: 0,
    maxOffsetRatio: 0,
    offCorridor: 0,
    minRailGap: 99,
    cars: 0,
    minCars: 99,
    maxPlayerPen: 0,
    maxPlayerPenId: null,
    badFleet: 0,
  };
  const t0 = performance.now();
  for (let i = 0; i < 7200; i++) {
    hd.simStep(1 / 60, {});
    if (i % 15 !== 14) continue;
    const s = hd.snapshot();
    agg.samples++;
    if (s.endless.overlaps > agg.maxOverlaps) agg.maxOverlaps = s.endless.overlaps;
    if (s.mode !== 'playing') {
      agg.aborted = s.mode;
      break;
    }
    if (s.endless.cars !== 40) agg.badFleet++;
    const cars = hd.trafficCars(true).filter((c) => c.visible && !c.parked);
    agg.cars = Math.max(agg.cars, cars.length);
    if (cars.length < agg.minCars) agg.minCars = cars.length;
    const pf = hd.bodyFootprint();
    const pPy = hd.physics().y;
    for (const c of cars) {
      const gY = c.y ?? hd.heightAt(c.x, c.z);
      const yLo = gY + 0.08;
      const yHi = gY + 1.45;
      for (const col of hd.collidersNear(c.x, c.z, 3.6)) {
        if (col.kind === 'traffic') continue;
        if (col.yMin >= yHi || col.yMax <= yLo) continue;
        const pen = obbPen(c.x, c.z, c.yaw, NPC_HL, NPC_HW, col);
        if (col.tag === 'rail') {
          const gap = -pen;
          if (gap < agg.minRailGap) agg.minRailGap = gap;
        }
        if (pen > 0.05) {
          agg.staticHits++;
          if (pen > agg.maxStaticPen) {
            agg.maxStaticPen = pen;
            agg.worstStatic = {
              j: c.index,
              x: +c.x.toFixed(1),
              z: +c.z.toFixed(1),
              yaw: +c.yaw.toFixed(2),
              col: { id: col.id, tag: col.tag, shape: col.shape, x: +col.x.toFixed(1), z: +col.z.toFixed(1), r: col.radius },
            };
          }
        }
      }
      const off = Math.abs(c.lateral ?? 0);
      if (off > agg.maxAbsOffset) agg.maxAbsOffset = off;
      const ratio = off / 11.0;
      if (ratio > agg.maxOffsetRatio) agg.maxOffsetRatio = ratio;
      if (off > 11.0) agg.offCorridor++;
      // player vs NPC
      for (const [qx, qz] of [[pf.frontX, pf.frontZ], [pf.rearX, pf.rearZ]]) {
        const sn = Math.sin(c.yaw);
        const cs = Math.cos(c.yaw);
        const dx = qx - c.x;
        const dz = qz - c.z;
        const lf = dx * sn + dz * cs;
        const lr = dx * cs - dz * sn;
        const df = Math.abs(lf) - NPC_HL;
        const dr = Math.abs(lr) - NPC_HW;
        const gap = Math.hypot(Math.max(df, 0), Math.max(dr, 0)) - pf.bodyRadius;
        const pen = -gap;
        if (pen > agg.maxPlayerPen) {
          agg.maxPlayerPen = pen;
          agg.maxPlayerPenId = c.index;
        }
      }
    }
  }
  agg.ms = Math.round(performance.now() - t0);
  agg.finalEndless = { cars: hd.snapshot().endless.cars, overlaps: hd.snapshot().endless.overlaps, npcContacts: hd.snapshot().endless.npcContacts };
  agg.hp = hd.snapshot().hp;
  agg.maxPlayerPen = +agg.maxPlayerPen.toFixed(4);
  return agg;
});

check(
  'endless soak 120 s: fleet 40, NPC-vs-rail/prop zero overlaps, overlaps === 0, zero off-corridor',
  H2.samples >= 470 &&
    H2.aborted === undefined &&
    H2.badFleet === 0 &&
    H2.maxOverlaps === 0 &&
    H2.staticHits === 0 &&
    H2.maxStaticPen <= 0.05 &&
    H2.offCorridor === 0 &&
    H2.finalEndless.cars === 40 &&
    H2.finalEndless.overlaps === 0,
  `samples=${H2.samples} cars=${H2.minCars}–${H2.cars} staticHits=${H2.staticHits} maxPen=${H2.maxStaticPen} worst=${J(H2.worstStatic)} overlaps=${H2.maxOverlaps} minRailGap=${H2.minRailGap.toFixed(3)} offCorridor=${H2.offCorridor} maxOffset=${H2.maxAbsOffset.toFixed(2)} (${(H2.maxOffsetRatio * 100).toFixed(0)}%) $${H2.ms}ms`,
);
check(
  'endless soak: player-vs-NPC penetration <= 0.05 m each sample',
  H2.maxPlayerPen <= 0.05,
  `maxPlayerPen=${H2.maxPlayerPen} m (npc ${H2.maxPlayerPenId})`,
);

await browser.close();

const failed = checks.filter((c) => !c.ok);
if (issues.length) {
  console.log(`--- ${issues.length} console issue(s) ---`);
  for (const issue of issues.slice(0, 30)) console.log(issue);
}
if (failed.length || issues.length) {
  console.log(`SOLID QA FAIL — ${failed.length} check(s), ${issues.length} console issue(s)`);
  process.exitCode = 1;
} else {
  console.log(`SOLID QA PASS — ${checks.length} checks, 0 console issues`);
}
