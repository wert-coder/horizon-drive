// Roads QA (plan §8.6): static profiles + opposite-direction lanes, junction
// topology / exact trim overlap / heights / zero z-fighting / openings vs
// guardrails + props, plus gated checks for the streaming, sprint and minimap
// work that is still landing. Every gated section prints SKIP lines naming the
// missing debug fields instead of failing, so the script is useful on its own.
//
// Usage:
//   npm run preview        # serves dist on http://127.0.0.1:4173
//   npm run qa:roads       # or: node scripts/qa-roads.mjs <url> <outDir>
import { chromium } from 'playwright-core';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const url = process.argv[2] ?? 'http://127.0.0.1:4173/';
const outDir = process.argv[3] ?? 'qa-shots/roads';

// Thresholds (metres unless noted).
const TRIM_OVERLAP_MIN = 3.0; // JUNCTION_OVERLAP in src/world/roads.ts
const TRIM_OVERLAP_TOL = 0.01; // measurement tolerance on the exact trim
const CLEARANCE_DESIGN = 0.005; // JUNCTION_CLEARANCE in src/world/roads.ts
const CLEARANCE_DESIGN_TOL = 0.001; // sample-grid allowance (4 mm gate)
const ZFIGHT_MIN_GAP = 0.002; // hard depth-conflict bound between overlaps
const POKE_MAX = 0.001; // connector may never sit above loop pavement
const HEIGHT_TOL = 0.001; // heightAt() vs rendered triangle at query point
const RAIL_GAP_MAX = 20; // max gap between a mouth edge and the next rail end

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

const checks = [];
const skips = [];
function check(name, ok, detail = '') {
  checks.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
}
function skip(name, reason) {
  skips.push({ name, reason });
  console.log(`SKIP ${name} — ${reason}`);
}
const fmt = (n, digits = 3) =>
  Number.isFinite(n) ? n.toFixed(digits) : String(n);
const ms = (n) => (Number.isFinite(n) ? `${n.toFixed(2)} ms` : String(n));

const browser = await chromium.launch({
  executablePath: findChromium(),
  headless: true,
  args: ['--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist', '--mute-audio'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const issues = [];
page.on('console', (m) => {
  if (m.type() !== 'error' && m.type() !== 'warning') return;
  // Chromium's Canvas2D perf hint is triggered by this script's own minimap
  // getImageData sampling (static + endless readbacks), not by the game.
  if (m.text().includes('Multiple readback operations using getImageData')) return;
  issues.push(`[${m.type()}] ${m.text()}`);
});
page.on('pageerror', (e) => issues.push(`[pageerror] ${e.message}`));
const sleep = (msValue) => page.waitForTimeout(msValue);
const snap = () => page.evaluate(() => window.__HD__?.snapshot() ?? null);

await page.goto(url, { waitUntil: 'load' });
await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'title', null, { timeout: 20000 });
await page.locator('button[data-action="new"]:visible').first().click();
await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'playing', null, { timeout: 12000 });
await sleep(700);

// ---------------------------------------------------------------------------
// Section A + B: static world (shared single evaluation to keep runtime low)
// ---------------------------------------------------------------------------
const hasRoadsDebug = await page.evaluate(() => {
  const d = window.__HD__?.roadsDebug;
  return !!d && Array.isArray(d.splines) && Array.isArray(d.topology) && typeof d.surfaces === 'function';
});
check('roads debug hook exposed', hasRoadsDebug);

let staticData = null;
if (hasRoadsDebug) {
  staticData = await page.evaluate(
    ({ POKE_MAX: pokeMax, ZFIGHT_MIN_GAP: zfightMinGap }) => {
    const hd = window.__HD__;
    const d = hd.roadsDebug;
    const wrapArc = (a, L) => {
      const r = a % L;
      return r < 0 ? r + L : r;
    };
    const splines = d.splines.map((s) => ({
      id: s.id,
      width: s.width,
      closed: s.closed,
      length: s.length,
      kind: s.kind,
      profile: s.profile,
      openings: s.openings,
    }));
    const byId = new Map(splines.map((s) => [s.id, s]));
    const topology = d.topology.map((t) => ({ ...t }));

    // ---- A: lane centres, drivable sides, grid height query error ----
    const trimsByConn = {};
    for (const t of topology) {
      const rec = (trimsByConn[t.connectorId] ||= { start: 0, end: 0 });
      rec.start = Math.max(rec.start, t.trimStart);
      rec.end = Math.max(rec.end, t.trimEnd);
    }
    const laneStats = {};
    const gridStats = {};
    for (const sp of splines) {
      const trims = trimsByConn[sp.id];
      const lo = sp.closed ? 0 : (trims?.start ?? 0) + 1.5;
      const hi = sp.closed ? sp.length : sp.length - (trims?.end ?? 0) - 1.5;
      const lane = {
        samples: 0,
        miss: 0,
        maxLatErr: 0,
        maxHeightErr: 0,
        negHits: 0,
        posHits: 0,
        missEx: [],
      };
      const laneCount = 48;
      for (let k = 0; k < laneCount; k++) {
        const arc = wrapArc(lo + ((hi - lo) * (k + 0.5)) / laneCount, sp.length);
        const pose = d.poseAtArc(sp.id, arc);
        if (!pose) continue;
        for (const lc of sp.profile.laneCenters) {
          const x = pose.x + pose.tz * lc;
          const z = pose.z - pose.tx * lc;
          const hits = d.surfaces(x, z, 40);
          lane.samples++;
          const own = hits.find((h) => h.splineId === sp.id && h.onPavement);
          if (!own) {
            lane.miss++;
            if (lane.missEx.length < 3) {
              lane.missEx.push({
                arc: +arc.toFixed(1),
                lane: lc,
                top: hits[0] ? [hits[0].splineId, hits[0].onPavement] : null,
              });
            }
            continue;
          }
          if (lc < 0) lane.negHits++;
          else lane.posHits++;
          lane.maxLatErr = Math.max(lane.maxLatErr, Math.abs(own.lateral - lc));
          const top = hits[0];
          if (top && top.onPavement) {
            lane.maxHeightErr = Math.max(lane.maxHeightErr, Math.abs(hd.heightAt(x, z) - top.surfaceY));
          }
        }
      }
      laneStats[sp.id] = lane;

      // Grid across lane centres and pavement edges: heightAt vs rendered top.
      const half = sp.width / 2;
      const lats = [
        0,
        ...sp.profile.laneCenters,
        -half + 0.05,
        half - 0.05,
        -half + 0.3,
        half - 0.3,
      ];
      const grid = {
        samples: 0,
        misses: 0,
        maxHeightErr: 0,
        maxAt: null,
        topDisagree: 0,
      };
      for (let k = 0; k < 36; k++) {
        const arc = wrapArc(lo + ((hi - lo) * (k + 0.5)) / 36, sp.length);
        const pose = d.poseAtArc(sp.id, arc);
        if (!pose) continue;
        for (const lc of lats) {
          const x = pose.x + pose.tz * lc;
          const z = pose.z - pose.tx * lc;
          const hits = d.surfaces(x, z, 40);
          const pav = hits.filter((h) => h.onPavement);
          if (pav.length === 0) {
            grid.misses++;
            continue;
          }
          const top = hits[0];
          let highest = -Infinity;
          for (const h of pav) highest = Math.max(highest, h.surfaceY);
          if (!top.onPavement || Math.abs(top.surfaceY - highest) > 1e-6) grid.topDisagree++;
          const hy = hd.heightAt(x, z);
          const err = Math.abs(hy - top.surfaceY);
          grid.samples++;
          if (err > grid.maxHeightErr) {
            grid.maxHeightErr = err;
            grid.maxAt = {
              splineId: sp.id,
              arc: +arc.toFixed(1),
              lateral: +lc.toFixed(2),
              heightAt: +hy.toFixed(4),
              surfaceY: +top.surfaceY.toFixed(4),
            };
          }
        }
      }
      gridStats[sp.id] = grid;
    }
    const medianRuns = d.medianRuns.map((r) => ({ ...r }));
    const roadwayBlockers = hd.roadwayBlockers();

    // ---- B: openings, trims, junction overlap scan, guardrails, props ----
    const openings = topology.map((t) => {
      const host = byId.get(t.hostId);
      const o = (host.openings || []).find((x) => x.junctionId === t.id);
      const L = host.length;
      return {
        id: t.id,
        hostId: t.hostId,
        opening: o ? { ...o } : null,
        record: { ...t },
        match:
          !!o &&
          o.connectorId === t.connectorId &&
          o.connectorEnd === t.connectorEnd &&
          Math.abs(o.hostArc - t.hostArc) < 1e-6 &&
          Math.abs(o.halfSpan - t.mouthHalfWidth) < 1e-6 &&
          Math.abs(o.start - t.mouthArcStart) < 1e-6 &&
          Math.abs(o.end - t.mouthArcEnd) < 1e-6,
        centerMargin: d.openingMargin(t.hostId, t.hostArc),
        insideLo: d.openingMargin(t.hostId, wrapArc(t.hostArc - 0.9 * t.mouthHalfWidth, L)),
        insideHi: d.openingMargin(t.hostId, wrapArc(t.hostArc + 0.9 * t.mouthHalfWidth, L)),
        outsideLo: d.openingMargin(t.hostId, wrapArc(t.hostArc - t.mouthHalfWidth - 1, L)),
        outsideHi: d.openingMargin(t.hostId, wrapArc(t.hostArc + t.mouthHalfWidth + 1, L)),
        arcConsistent:
          Math.abs(wrapArc(t.hostArc - t.mouthHalfWidth, L) - t.mouthArcStart) < 1e-6 &&
          Math.abs(wrapArc(t.hostArc + t.mouthHalfWidth, L) - t.mouthArcEnd) < 1e-6,
      };
    });

    const trims = topology.map((t) => {
      const conn = byId.get(t.connectorId);
      const host = byId.get(t.hostId);
      const connHalfSpan = conn.length;
      const trimArc = t.connectorEnd === 'start' ? t.trimStart : conn.length - t.trimEnd;
      const pose = d.poseAtArc(conn.id, trimArc);
      let hostDist = NaN;
      if (pose) {
        const hits = d.surfaces(pose.x, pose.z, 45);
        const hh = hits.find((h) => h.splineId === host.id);
        if (hh) hostDist = hh.distance;
      }
      return {
        id: t.id,
        hostId: host.id,
        connectorId: conn.id,
        end: t.connectorEnd,
        trimArc,
        trimValid: trimArc >= 0 && trimArc <= connHalfSpan,
        hostDist,
        overlap: host.width / 2 - hostDist,
      };
    });

    // Junction overlap scan over host pavement only (|host lateral| <= half).
    const junctions = topology.map((t) => {
      const host = byId.get(t.hostId);
      const conn = byId.get(t.connectorId);
      const half = host.width / 2;
      const out = {
        id: t.id,
        hostId: host.id,
        connectorId: conn.id,
        both: 0,
        minGap: Infinity,
        minAt: null,
        maxAbove: -Infinity,
        maxAboveAt: null,
        abovePos: 0,
        gapLt2: 0,
        heightErr: 0,
        heightAt: null,
        topDisagree: 0,
        topSamples: 0,
      };
      for (let aOff = -t.mouthHalfWidth - 3; aOff <= t.mouthHalfWidth + 3; aOff += 0.5) {
        const arc = wrapArc(t.hostArc + aOff, host.length);
        const pose = d.poseAtArc(t.hostId, arc);
        if (!pose) continue;
        for (let l = -half; l <= half + 1e-6; l += 0.4) {
          const x = pose.x + pose.tz * l;
          const z = pose.z - pose.tx * l;
          const hits = d.surfaces(x, z, 45);
          const pav = hits.filter((h) => h.onPavement);
          if (pav.length > 0) {
            const top = hits[0];
            let highest = -Infinity;
            for (const h of pav) highest = Math.max(highest, h.surfaceY);
            out.topSamples++;
            if (!top.onPavement || Math.abs(top.surfaceY - highest) > 1e-6) out.topDisagree++;
            const hy = hd.heightAt(x, z);
            const err = Math.abs(hy - top.surfaceY);
            if (err > out.heightErr) {
              out.heightErr = err;
              out.heightAt = {
                arc: +arc.toFixed(2),
                lateral: +l.toFixed(2),
                heightAt: +hy.toFixed(4),
                surfaceY: +top.surfaceY.toFixed(4),
              };
            }
          }
          const hh = pav.find((h) => h.splineId === host.id);
          const cc = pav.find((h) => h.splineId === conn.id);
          if (!hh || !cc) continue;
          if (Math.abs(hh.lateral) > half) continue;
          out.both++;
          const delta = cc.surfaceY - hh.surfaceY;
          const gap = Math.abs(delta);
          if (delta > out.maxAbove) {
            out.maxAbove = delta;
            out.maxAboveAt = {
              arc: +arc.toFixed(2),
              lateral: +l.toFixed(2),
              hostY: +hh.surfaceY.toFixed(4),
              connectorY: +cc.surfaceY.toFixed(4),
            };
          }
          if (delta > pokeMax) out.abovePos++;
          if (gap < out.minGap) {
            out.minGap = gap;
            out.minAt = {
              arc: +arc.toFixed(2),
              lateral: +l.toFixed(2),
              delta: +delta.toFixed(5),
              hostY: +hh.surfaceY.toFixed(4),
              connectorY: +cc.surfaceY.toFixed(4),
            };
          }
          if (gap < zfightMinGap) out.gapLt2++;
        }
      }
      return out;
    });

    // Guardrail capsules: assign to barrier spline via surfaces(), verify lateral
    // offset and that both rail ends stay outside every topology opening.
    const guardrailCaps = hd.collidersBy({ world: 'static', tag: 'guardrail', limit: 100000 });
    const rail = {
      total: guardrailCaps.length,
      unassigned: 0,
      badLateral: 0,
      maxLatErr: 0,
      endpointInOpening: 0,
      maxEndpointMargin: -Infinity,
      maxEndpointMarginAt: null,
      bySpline: {},
      sides: {},
      ends: {},
    };
    for (const cap of guardrailCaps) {
      const mx = (cap.ax + cap.bx) / 2;
      const mz = (cap.az + cap.bz) / 2;
      const hits = d.surfaces(mx, mz, 30);
      let best = null;
      for (const h of hits) {
        const sp = byId.get(h.splineId);
        const barrier = sp?.profile.barrier;
        if (!barrier || barrier.kind !== 'guardrail') continue;
        const expected = sp.width / 2 + barrier.offsetFromEdge;
        const err = Math.abs(Math.abs(h.lateral) - expected);
        if (!best || err < best.err) {
          best = { sp, h, err, side: h.lateral >= 0 ? '1' : '-1' };
        }
      }
      if (!best || best.err > 0.2) {
        rail.unassigned++;
        continue;
      }
      rail.maxLatErr = Math.max(rail.maxLatErr, best.err);
      if (best.err > 0.05) rail.badLateral++;
      const ea = d.surfaces(cap.ax, cap.az, 30).find((h) => h.splineId === best.sp.id);
      const eb = d.surfaces(cap.bx, cap.bz, 30).find((h) => h.splineId === best.sp.id);
      if (!ea || !eb) {
        rail.unassigned++;
        continue;
      }
      const mA = d.openingMargin(best.sp.id, ea.arc);
      const mB = d.openingMargin(best.sp.id, eb.arc);
      const m = Math.max(mA, mB);
      if (m > rail.maxEndpointMargin) {
        rail.maxEndpointMargin = m;
        rail.maxEndpointMarginAt = {
          id: cap.id,
          splineId: best.sp.id,
          arcA: +ea.arc.toFixed(2),
          arcB: +eb.arc.toFixed(2),
          marginA: +mA.toFixed(3),
          marginB: +mB.toFixed(3),
        };
      }
      if (m >= 0 || mA > -0.05 || mB > -0.05) rail.endpointInOpening++;
      rail.bySpline[best.sp.id] = (rail.bySpline[best.sp.id] || 0) + 1;
      rail.sides[best.sp.id] ||= { '-1': 0, '1': 0 };
      rail.sides[best.sp.id][best.side]++;
      rail.ends[best.sp.id] ||= { '-1': [], '1': [] };
      rail.ends[best.sp.id][best.side].push(ea.arc, eb.arc);
    }
    const railGaps = [];
    for (const t of topology) {
      const host = byId.get(t.hostId);
      const barrier = host.profile.barrier;
      if (!barrier || barrier.kind !== 'guardrail') {
        railGaps.push({ id: t.id, hostId: host.id, noBarrier: true });
        continue;
      }
      for (const side of ['-1', '1']) {
        const arcs = rail.ends[host.id]?.[side] ?? [];
        let gapStart = Infinity;
        let gapEnd = Infinity;
        for (const a of arcs) {
          gapStart = Math.min(gapStart, wrapArc(t.mouthArcStart - a, host.length));
          gapEnd = Math.min(gapEnd, wrapArc(a - t.mouthArcEnd, host.length));
        }
        railGaps.push({
          id: t.id,
          hostId: host.id,
          side,
          gapStart,
          gapEnd,
        });
      }
    }

    // Props/median/other colliders: nothing except guardrails may sit inside a
    // mound mouth rectangle (arc within mouth, lateral within pavement+shoulder).
    const allCaps = hd.collidersBy({ world: 'static', limit: 100000 });
    let mouthBlockers = 0;
    const mouthBlockerEx = [];
    for (const cap of allCaps) {
      if (cap.tag === 'guardrail') continue;
      const hits = d.surfaces(cap.x, cap.z, 45);
      let blocked = false;
      for (const h of hits) {
        const host = byId.get(h.splineId);
        if (!host) continue;
        for (const t of topology) {
          if (t.hostId !== host.id) continue;
          const da =
            wrapArc(h.arc - t.hostArc + host.length / 2, host.length) - host.length / 2;
          if (
            Math.abs(da) <= t.mouthHalfWidth &&
            Math.abs(h.lateral) <= host.width / 2 + host.profile.shoulderWidth
          ) {
            blocked = true;
            break;
          }
        }
        if (blocked) break;
      }
      if (blocked) {
        mouthBlockers++;
        if (mouthBlockerEx.length < 5) {
          mouthBlockerEx.push({ id: cap.id, tag: cap.tag, kind: cap.kind });
        }
      }
    }

    // nearJunction must cover the full mouth width and stay false well outside.
    const nearJunction = { throughMouth: 0, totalMouth: 0, farFalse: 0, farTotal: 0 };
    for (const t of topology) {
      const host = byId.get(t.hostId);
      const pose = d.poseAtArc(t.hostId, t.hostArc);
      const span = host.width / 2 + host.profile.shoulderWidth - 0.5;
      for (let l = -span; l <= span + 1e-6; l += 2) {
        const x = pose.x + pose.tz * l;
        const z = pose.z - pose.tx * l;
        nearJunction.totalMouth++;
        if (d.nearJunction(x, z, 0)) nearJunction.throughMouth++;
      }
      const farArc = wrapArc(t.hostArc + t.mouthHalfWidth + 30, host.length);
      const farPose = d.poseAtArc(t.hostId, farArc);
      const fx = farPose.x + farPose.tz * 2;
      const fz = farPose.z - farPose.tx * 2;
      nearJunction.farTotal++;
      if (!d.nearJunction(fx, fz, 0)) nearJunction.farFalse++;
    }

    return {
      revision: d.revision,
      splines,
      topology,
      laneStats,
      gridStats,
      medianRuns,
      roadwayBlockers,
      openings,
      trims,
      junctions,
      rail,
      railGaps,
      mouthBlockers,
      mouthBlockerEx,
      nearJunction,
    };
  },
    { POKE_MAX, ZFIGHT_MIN_GAP },
  );
}

// ------------------------------- A checks ----------------------------------
if (staticData) {
  const A = staticData;
  check(
    'roads debug revision exposed',
    Number.isFinite(A.revision) && A.revision >= 1,
    `revision ${A.revision}`,
  );
  const ids = A.splines.map((s) => s.id);
  check(
    'static road network loaded (4 loops + 8 connectors)',
    A.splines.length === 12 &&
      ['highway', 'mountain', 'town', 'valley'].every(
        (id) => A.splines.find((s) => s.id === id)?.closed === true,
      ) &&
      A.splines.filter((s) => !s.closed).length === 8,
    `${A.splines.length} splines: ${ids.join(', ')}`,
  );

  let profileOkAll = true;
  let laneSidesOk = true;
  for (const sp of A.splines) {
    const p = sp.profile;
    const half = sp.width / 2;
    const centers = p.laneCenters ?? [];
    const byDir = p.laneCentersByDir ?? [];
    const symmetric = centers.every((c) => centers.some((o) => Math.abs(o + c) < 1e-6));
    let spacingOk = true;
    for (let i = 1; i < centers.length; i++) {
      if (Math.abs(centers[i] - centers[i - 1] - p.laneWidth) > 1e-4) spacingOk = false;
    }
    const edge = half - p.edgeMargin;
    const insidePavement = centers.every((c) => Math.abs(c) <= edge + 1e-6);
    const laneOk =
      centers.length === p.laneCount &&
      p.laneCount === p.lanesPerDir * 2 &&
      byDir.length === p.lanesPerDir &&
      symmetric &&
      spacingOk &&
      insidePavement &&
      (p.dividers?.length ?? 0) === p.laneCount - 1 &&
      !(p.median && centers.some((c) => Math.abs(c) < p.median.width / 2));
    if (!laneOk) profileOkAll = false;
    check(
      `profile lanes ${sp.id}`,
      laneOk,
      `${p.lanesPerDir}+${p.lanesPerDir} lanes, w ${fmt(p.laneWidth, 2)} m, centers [${centers
        .map((c) => fmt(c, 2))
        .join(', ')}], dividers ${(p.dividers ?? []).length}, half ${fmt(half, 1)}`,
    );

    const ls = A.laneStats[sp.id];
    const bothSides = ls.negHits > 0 && ls.posHits > 0;
    const laneDrivable =
      ls.miss === 0 &&
      ls.maxLatErr <= 0.02 &&
      ls.maxHeightErr <= HEIGHT_TOL &&
      bothSides;
    if (!laneDrivable) laneSidesOk = false;
    check(
      `lane centres drivable both directions ${sp.id}`,
      laneDrivable,
      `${ls.samples} samples (${ls.negHits} left / ${ls.posHits} right), miss ${ls.miss}, max lateral err ${fmt(
        ls.maxLatErr,
        4,
      )} m, max height err ${fmt(ls.maxHeightErr, 4)} m`,
    );
  }
  const highway = A.splines.find((s) => s.id === 'highway');
  check(
    'highway profile is six lanes (3+3) with median barrier',
    highway?.profile.lanesPerDir === 3 &&
      highway?.profile.laneCount === 6 &&
      highway?.profile.paint.center === 'median' &&
      highway?.profile.median?.kind === 'barrier' &&
      highway?.profile.paint.laneDivider === 'dashed-white',
    `lanes ${highway?.profile.laneCount}, center paint ${highway?.profile.paint.center}, median ${highway?.profile.median?.kind}, divider ${highway?.profile.paint.laneDivider}`,
  );
  const twoLane = A.splines.filter((s) => s.profile.lanesPerDir === 1);
  check(
    'two-lane roads are 1+1 with double yellow centreline',
    twoLane.length >= 4 &&
      twoLane.every((s) => s.profile.laneCount === 2 && s.profile.paint.center === 'double-yellow'),
    `${twoLane.length} splines: ${twoLane.map((s) => s.id).join(', ')}`,
  );
  check('all profile lane invariants hold', profileOkAll && laneSidesOk);

  // Height query vs rendered triangles across all splines.
  let gridErrMax = 0;
  let gridMaxAt = null;
  let gridDisagree = 0;
  let gridMisses = 0;
  let gridSamples = 0;
  for (const sp of A.splines) {
    const g = A.gridStats[sp.id];
    gridSamples += g.samples;
    gridMisses += g.misses;
    gridDisagree += g.topDisagree;
    if (g.maxHeightErr > gridErrMax) {
      gridErrMax = g.maxHeightErr;
      gridMaxAt = g.maxAt;
    }
  }
  check(
    'heightAt equals rendered pavement surface across grids (lane centres + edges)',
    gridSamples > 1000 && gridMisses === 0 && gridDisagree === 0 && gridErrMax <= HEIGHT_TOL,
    `${gridSamples} samples, max err ${fmt(gridErrMax, 5)} m at ${JSON.stringify(
      gridMaxAt,
    )}, top-disagree ${gridDisagree}, misses ${gridMisses}`,
  );

  // Median runs match profile geometry and appear only on median profiles.
  const medianSplines = A.splines.filter((s) => s.profile.median?.kind === 'barrier');
  const medianRunsOk =
    A.medianRuns.length > 0 &&
    A.medianRuns.every((r) => {
      const sp = A.splines.find((s) => s.id === r.splineId);
      const m = sp?.profile.median;
      return (
        !!m &&
        m.kind === 'barrier' &&
        r.points > 1 &&
        r.halfWidth * 2 <= m.width + 1e-6 &&
        Math.abs(r.height - m.height) <= 0.05
      );
    }) &&
    medianSplines.every((s) => A.medianRuns.some((r) => r.splineId === s.id));
  check(
    'median barrier runs derive from profile geometry',
    medianRunsOk,
    `${A.medianRuns.length} runs on [${[...new Set(A.medianRuns.map((r) => r.splineId))].join(
      ', ',
    )}], halfWidth ${A.medianRuns[0]?.halfWidth}, height ${A.medianRuns[0]?.height}`,
  );

  check(
    'no props/colliders block drivable lanes (roadwayBlockers)',
    A.roadwayBlockers === 0,
    `roadwayBlockers ${A.roadwayBlockers}`,
  );

  // --------------------------- B checks ------------------------------------
  const B = staticData;
  check('junction topology populated', B.topology.length === 16, `${B.topology.length} junction records`);

  const badOpen = B.openings.filter(
    (o) =>
      !o.match ||
      !o.arcConsistent ||
      !(o.record.laneLinkCount >= 1) ||
      Math.abs(o.centerMargin - o.record.mouthHalfWidth) > 1e-6 ||
      !(o.insideLo > 0 && o.insideHi > 0) ||
      !(o.outsideLo < 0 && o.outsideHi < 0),
  );
  check(
    'topology openings match host openings + openingMargin profile',
    badOpen.length === 0,
    badOpen.length === 0
      ? '12/12 records match; centre margin == halfSpan, ±0.9 halfSpan > 0, ±(halfSpan+1) < 0'
      : `bad: ${badOpen
          .slice(0, 4)
          .map(
            (o) =>
              `${o.id} match=${o.match} arc=${o.arcConsistent} center=${fmt(
                o.centerMargin,
              )}/${fmt(o.record.mouthHalfWidth)} in=${fmt(o.insideLo)}/${fmt(
                o.insideHi,
              )} out=${fmt(o.outsideLo)}/${fmt(o.outsideHi)}`,
          )
          .join('; ')}`,
  );

  for (const tr of B.trims) {
    const ok =
      tr.trimValid &&
      Number.isFinite(tr.overlap) &&
      tr.overlap >= TRIM_OVERLAP_MIN - TRIM_OVERLAP_TOL;
    check(
      `trim overlap ≥ ${TRIM_OVERLAP_MIN} m ${tr.id}`,
      ok,
      `overlap ${fmt(tr.overlap)} m (host distance ${fmt(tr.hostDist)} m at trim arc ${fmt(
        tr.trimArc,
        2,
      )} m)`,
    );
  }

  let minGapAll = Infinity;
  let minGapAt = null;
  let maxAboveAll = -Infinity;
  const clearanceOffenders = [];
  for (const j of B.junctions) {
    const overlapOk = j.both > 0;
    check(
      `no connector poke-through above loop ≤ ${POKE_MAX * 1000} mm ${j.id}`,
      overlapOk && j.maxAbove <= POKE_MAX,
      `max (connector − host) ${fmt(j.maxAbove, 4)} m over ${j.both} overlap samples${
        j.abovePos ? ` (${j.abovePos} above ${POKE_MAX * 1000} mm)` : ''
      }${j.maxAboveAt ? ` at ${JSON.stringify(j.maxAboveAt)}` : ''}`,
    );
    check(
      `overlap clear of z-fighting ≥ ${ZFIGHT_MIN_GAP * 1000} mm ${j.id}`,
      overlapOk && j.minGap >= ZFIGHT_MIN_GAP,
      `min |Δy| ${fmt(j.minGap, 5)} m, ${j.gapLt2} samples < ${ZFIGHT_MIN_GAP * 1000} mm${
        j.minAt ? ` at ${JSON.stringify(j.minAt)}` : ''
      }`,
    );
    if (j.minGap < minGapAll) {
      minGapAll = j.minGap;
      minGapAt = { id: j.id, ...j.minAt };
    }
    if (j.maxAbove > maxAboveAll) maxAboveAll = j.maxAbove;
    if (j.both === 0 || j.minGap < CLEARANCE_DESIGN - CLEARANCE_DESIGN_TOL) {
      clearanceOffenders.push(`${j.id} (${fmt(j.minGap, 4)} m)`);
    }
  }
  check(
    `junction overlap keeps designed ${CLEARANCE_DESIGN * 1000} mm clearance (≥ ${(
      CLEARANCE_DESIGN - CLEARANCE_DESIGN_TOL
    ).toFixed(3)} m)`,
    clearanceOffenders.length === 0,
    clearanceOffenders.length === 0
      ? `min gap ${fmt(minGapAll, 5)} m; max poke ${fmt(maxAboveAll, 4)} m`
      : `below gate: ${clearanceOffenders.join(', ')}`,
  );

  let jHeightErr = 0;
  let jHeightAt = null;
  let jTopDisagree = 0;
  let jTopSamples = 0;
  let jOverlapSamples = 0;
  for (const j of B.junctions) {
    if (j.heightErr > jHeightErr) {
      jHeightErr = j.heightErr;
      jHeightAt = j.heightAt;
    }
    jTopDisagree += j.topDisagree;
    jTopSamples += j.topSamples;
    jOverlapSamples += j.both;
  }
  check(
    'junction heightAt equals top rendered surface + top is highest pavement',
    jTopSamples > 0 && jTopDisagree === 0 && jHeightErr <= HEIGHT_TOL,
    `${jTopSamples} mouth samples (${jOverlapSamples} overlaps), max err ${fmt(
      jHeightErr,
      5,
    )} m at ${JSON.stringify(jHeightAt)}, top-disagree ${jTopDisagree}`,
  );

  // Guardrail openings.
  const rail = B.rail;
  const railSplines = Object.keys(rail.bySpline);
  const barrierSplines = A.splines
    .filter((s) => s.profile.barrier?.kind === 'guardrail')
    .map((s) => s.id);
  check(
    'guardrail capsules exist on every barrier spline and nowhere else',
    rail.total > 0 &&
      barrierSplines.every((id) => (rail.bySpline[id] ?? 0) > 0) &&
      railSplines.every((id) => barrierSplines.includes(id)) &&
      barrierSplines.every((id) => rail.sides[id]['-1'] > 0 && rail.sides[id]['1'] > 0),
    `total ${rail.total}: ${railSplines
      .map((id) => `${id} ${rail.bySpline[id]} (${rail.sides[id]['-1']}/${rail.sides[id]['1']})`)
      .join(', ')}`,
  );
  check(
    'every guardrail capsule ties to its profile barrier offset',
    rail.unassigned === 0 && rail.maxLatErr <= 0.15,
    `unassigned ${rail.unassigned}, max lateral offset err ${fmt(rail.maxLatErr, 4)} m (≤0.15 m), >5 cm ${rail.badLateral}`,
  );
  check(
    'guardrail ends stay outside topology mouth openings',
    rail.endpointInOpening === 0 && rail.maxEndpointMargin < 0,
    `endpoints inside opening ${rail.endpointInOpening}; max openingMargin at a rail end ${fmt(
      rail.maxEndpointMargin,
      3,
    )} m (${JSON.stringify(rail.maxEndpointMarginAt)})`,
  );
  const barrierGaps = B.railGaps.filter((g) => !g.noBarrier);
  const gapBad = barrierGaps.filter(
    (g) =>
      !Number.isFinite(g.gapStart) ||
      !Number.isFinite(g.gapEnd) ||
      g.gapStart > RAIL_GAP_MAX ||
      g.gapEnd > RAIL_GAP_MAX,
  );
  const worstGap = barrierGaps.reduce(
    (m, g) => Math.max(m, Number.isFinite(g.gapStart) ? g.gapStart : Infinity, Number.isFinite(g.gapEnd) ? g.gapEnd : Infinity),
    0,
  );
  check(
    `guardrails resume on both mouth sides within ${RAIL_GAP_MAX} m`,
    barrierGaps.length > 0 && gapBad.length === 0,
    gapBad.length === 0
      ? `${barrierGaps.length} mouth sides, max gap ${fmt(worstGap, 2)} m`
      : `bad: ${gapBad
          .map((g) => `${g.id} side ${g.side} start ${fmt(g.gapStart, 1)} end ${fmt(g.gapEnd, 1)}`)
          .join('; ')}`,
  );

  // Curb drops + prop exclusion.
  const curbed = A.splines.filter((s) => s.profile.curb);
  const curvedHosts = new Set(B.topology.map((t) => t.hostId));
  const curbOk =
    curbed.length > 0 &&
    curbed.every((s) => (s.openings?.length ?? 0) > 0 && curvedHosts.has(s.id));
  const nj = B.nearJunction;
  check(
    'curb drops derive from topology openings on curbed hosts',
    curbOk,
    curbed.length > 0
      ? `${curbed.map((s) => `${s.id}:${s.openings.length} openings`).join(', ')}`
      : 'no curbed profiles',
  );
  check(
    'props/median colliders clear of every mouth rect (topology exclusion)',
    B.mouthBlockers === 0,
    `mouth rect colliders (excl. guardrail) ${B.mouthBlockers}${
      B.mouthBlockerEx.length ? `: ${JSON.stringify(B.mouthBlockerEx)}` : ''
    }`,
  );
  check(
    'nearJunction covers each mouth across pavement + shoulder and clears 30 m beyond',
    nj.throughMouth === nj.totalMouth && nj.farFalse === nj.farTotal && nj.totalMouth > 0,
    `through mouth ${nj.throughMouth}/${nj.totalMouth}, false 30 m out ${nj.farFalse}/${nj.farTotal}`,
  );
}

// Representative static screenshots: a junction mouth and a highway lane grid.
if (hasRoadsDebug) {
  const views = await page.evaluate(() => {
    const hd = window.__HD__;
    const d = hd.roadsDebug;
    const out = [];
    const j8 = d.topology.find((t) => t.id.startsWith('junction-8'));
    if (j8) {
      const p = d.poseAtArc(j8.hostId, j8.hostArc);
      const y = d.surfaces(p.x, p.z, 45).find((h) => h.splineId === j8.hostId)?.surfaceY ?? p.y;
      out.push({
        name: 'roads-junction-8-mouth',
        pos: [p.x - p.tz * 26, y + 17, p.z + p.tx * 26],
        look: [p.x, y, p.z],
      });
    }
    const ph = d.poseAtArc('highway', 4200);
    const hy =
      d.surfaces(ph.x, ph.z, 45).find((h) => h.splineId === 'highway')?.surfaceY ?? ph.y;
    out.push({
      name: 'roads-highway-lanes',
      pos: [ph.x - ph.tx * 18 - ph.tz * 3, hy + 5.5, ph.z - ph.tz * 18 + ph.tx * 3],
      look: [ph.x + ph.tx * 30, hy, ph.z + ph.tz * 30],
    });
    return out;
  });
  for (const v of views) {
    await page.evaluate(({ pos, look }) => window.__HD__.freeCam(pos, look), v);
    await sleep(350);
    await page.screenshot({ path: `${outDir}/${v.name}.png` });
    console.log(`shot ${v.name}`);
  }
  await page.evaluate(() => window.__HD__.freeCam(null, null));
}

// ---------------------------------------------------------------------------
// Section D: sprint route metadata + gate crossing rules (gated)
// ---------------------------------------------------------------------------
await runSprintSection();

// ---------------------------------------------------------------------------
// Section E: minimap profile/cache metrics (gated)
// ---------------------------------------------------------------------------
await runMinimapSection();

// ---------------------------------------------------------------------------
// Section C: endless streaming metrics + seams (gated)
// ---------------------------------------------------------------------------
await runStreamingSection();

async function runSprintSection() {
  const info = await page.evaluate(() => {
    const hd = window.__HD__;
    if (!hd) return { present: false, keys: [], hasMeta: false, meta: null };
    const sp = hd.snapshot()?.sprint ?? {};
    const keys = Object.keys(sp);
    const d = hd.roadsDebug;
    const hasMeta =
      typeof sp.courseId === 'string' &&
      typeof sp.splineId === 'string' &&
      !!d &&
      d.splines.some((s) => s.id === sp.splineId) &&
      Number.isFinite(sp.direction) &&
      Math.abs(sp.direction) === 1 &&
      Number.isFinite(sp.startArc) &&
      Number.isFinite(sp.finishArc) &&
      Array.isArray(sp.gateArcs) &&
      sp.gateArcs.length >= 2 &&
      Array.isArray(sp.gateHalfWidths) &&
      sp.gateHalfWidths.length === sp.gateArcs.length &&
      Array.isArray(sp.gateLateralCenters) &&
      sp.gateLateralCenters.length === sp.gateArcs.length;
    let meta = null;
    if (hasMeta) {
      const spline = d.splines.find((s) => s.id === sp.splineId);
      const dir = sp.direction;
      const L = spline.length;
      const wrap = (a) => ((a % L) + L) % L;
      const steps = sp.gateArcs.map((a, i) => {
        const prev = i === 0 ? sp.startArc : sp.gateArcs[i - 1];
        return wrap((a - prev) * dir);
      });
      const sum = steps.reduce((a, b) => a + b, 0);
      // steps[0] is startArc → first gate (the start line offset); the rest
      // are gate-to-gate sectors and must be evenly spaced.
      const sectors = steps.slice(1);
      // Distance from startArc to the finish arc along the travel direction.
      const finishSpan = wrap((sp.finishArc - sp.startArc) * dir);
      meta = {
        courseId: sp.courseId,
        splineId: sp.splineId,
        direction: dir,
        startArc: sp.startArc,
        startLateral: sp.startLateral,
        finishArc: sp.finishArc,
        gateCount: sp.gateArcs.length,
        gateHalfWidths: sp.gateHalfWidths.slice(),
        gateLateralCenters: sp.gateLateralCenters.slice(),
        length: L,
        width: spline.width,
        half: spline.width / 2,
        firstGateAhead: steps[0],
        sectorMin: Math.min(...sectors),
        sectorMax: Math.max(...sectors),
        uniform: sectors.length >= 2 ? Math.max(...sectors) - Math.min(...sectors) : 0,
        stepSum: sum,
        finishSpan,
        spanErr: Math.abs(sum - finishSpan),
        finishIsLast: Math.abs(sp.finishArc - sp.gateArcs[sp.gateArcs.length - 1]) < 1e-9,
        corridorOk: sp.gateHalfWidths.every((hw, i) => {
          const c = sp.gateLateralCenters[i];
          return hw > 0 && Math.abs(c) + hw <= spline.width / 2 + 2.5 + 1e-6;
        }),
      };
    }
    return { present: true, keys, hasMeta: !!meta, meta };
  });

  if (!info.present || !info.hasMeta || !info.meta) {
    const detail = info.present
      ? `snapshot.sprint keys [${info.keys.join(', ')}]`
      : 'no __HD__ handle';
    skip(
      'sprint route metadata (courseId/startArc/direction/gateArcs/gateHalfWidths/finishArc)',
      `awaiting snapshot.sprint route fields; ${detail}`,
    );
    skip(
      'sprint: wrong-direction / opposite-lane / outside-lateral crossings ignored',
      'awaiting sprint route metadata',
    );
    skip(
      'sprint: forward in-bounds crossing advances & sector order enforced',
      'awaiting sprint route metadata',
    );
    return;
  }

  const r = info.meta;
  check(
    'sprint route metadata exposed (course, exact gates, direction, finish)',
    r.courseId.length > 0 &&
      r.gateCount >= 2 &&
      r.finishIsLast &&
      r.uniform < 1e-6 &&
      r.spanErr < 1e-3 &&
      r.corridorOk,
    `course ${r.courseId} on ${r.splineId}: first gate +${fmt(
      r.firstGateAhead,
      1,
    )} m, ${r.gateCount - 1} sectors every ${fmt(r.sectorMin, 2)} m (spread ${(
      r.uniform
    ).toExponential(1)}), span ${fmt(r.stepSum, 2)} m vs finishArc−startArc ${fmt(
      r.finishSpan,
      2,
    )} m (err ${r.spanErr.toExponential(1)}), dir ${r.direction}, startArc ${fmt(
      r.startArc,
      1,
    )}, finishArc ${fmt(r.finishArc, 1)}, halfWidth ${fmt(
      r.gateHalfWidths[0],
      2,
    )} m, centre ${fmt(r.gateLateralCenters[0], 2)} m within ±${fmt(r.half, 1)} m`,
  );

  // Freeze the live loop and start the sprint from the current run.
  await page.evaluate(() => window.__HD__.simPause(true));
  await page.keyboard.press('KeyT');
  await sleep(150);
  const s = await snap();
  const startOk =
    s?.sprint?.status === 'running' &&
    s.sprint.gateIndex === 0 &&
    s.sprint.gateCount === r.gateCount;
  check(
    `sprint starts from the route start line (gate 0 of ${r.gateCount})`,
    startOk,
    `status ${s?.sprint?.status}, gate ${s?.sprint?.gateIndex}/${s?.sprint?.gateCount}`,
  );
  if (!startOk) {
    await page.evaluate(() => window.__HD__.simPause(false));
    return;
  }

  // nextGate is populated while running: it must sit on the exact gate arc pose
  // (interpolated, not snapped to a 3 m centreline sample).
  const ng = await page.evaluate(() => {
    const hd = window.__HD__;
    const sp = hd.snapshot().sprint;
    const g = sp.nextGate;
    if (!g) return null;
    const p = hd.roadsDebug.poseAtArc(sp.splineId, sp.gateArcs[0]);
    const dir = sp.direction;
    return {
      index: g.index,
      poseErr: Math.hypot(g.cx - p.x, g.cz - p.z),
      tangentErr: Math.hypot(g.tx - p.tx * dir, g.tz - p.tz * dir),
      arcErr: Math.abs(g.arc - sp.gateArcs[0]),
      halfWidth: g.halfWidth,
      lateralCenter: g.lateralCenter,
    };
  });
  check(
    'sprint next-gate plane interpolates the exact gate arc pose (not sample-snapped)',
    !!ng &&
      ng.index === 0 &&
      ng.poseErr < 1e-3 &&
      ng.tangentErr < 1e-3 &&
      ng.arcErr < 1e-6 &&
      Math.abs(ng.halfWidth - r.gateHalfWidths[0]) < 1e-6 &&
      Math.abs(ng.lateralCenter - r.gateLateralCenters[0]) < 1e-6,
    ng
      ? `gate 0 pose err ${ng.poseErr.toExponential(1)} m, tangent err ${ng.tangentErr.toExponential(
          1,
        )}, arc err ${ng.arcErr.toExponential(1)} m, corridor ${fmt(
          ng.lateralCenter,
          2,
        )} ± ${fmt(ng.halfWidth, 2)} m`
      : 'nextGate missing while running',
  );

  const restart = async () => {
    await page.keyboard.press('KeyT');
    await sleep(80);
    const cur = (await snap()).sprint;
    if (cur.status !== 'running' || cur.gateIndex !== 0) {
      throw new Error(
        `sprint restart failed: ${JSON.stringify({ status: cur.status, gateIndex: cur.gateIndex })}`,
      );
    }
  };
  // Deterministic two-step teleport across a gate plane (same pattern as
  // qa-sprint): place on one side, step once, place on the other side, step.
  const cross = async (gateIndex, mode) =>
    page.evaluate(
      ({ gateIndex: gi, mode: m }) => {
        const hd = window.__HD__;
        const sp = hd.snapshot().sprint;
        const d = hd.roadsDebug;
        const spline = d.splines.find((x) => x.id === sp.splineId);
        const p = d.poseAtArc(sp.splineId, sp.gateArcs[gi]);
        const dir = sp.direction;
        const tx = p.tx * dir;
        const tz = p.tz * dir;
        const rx = tz;
        const rz = -tx;
        const center = sp.gateLateralCenters[gi] ?? sp.startLateral ?? 0;
        const hw = sp.gateHalfWidths[gi];
        let lateral = center;
        if (m === 'opposite') {
          const opp = spline.profile.laneCenters.filter((c) => c * Math.sign(center || 1) < 0);
          lateral = opp.length
            ? opp.reduce(
                (best, c) => (Math.abs(c - center) < Math.abs(best - center) ? c : best),
                opp[0],
              )
            : -center;
        } else if (m === 'outside') {
          lateral = center + (center >= 0 ? 1 : -1) * (hw + 3);
        }
        const put = (along, latOverride) => {
          const lat = latOverride === undefined ? lateral : latOverride;
          hd.teleport(
            p.x + tx * along + rx * lat,
            p.z + tz * along + rz * lat,
            Math.atan2(tx, tz),
          );
          hd.simStep(1 / 60, {});
        };
        if (m === 'reverse') {
          // First step ahead OUTSIDE the corridor so the restart's start-line
          // previous position cannot register as a forward crossing; then step
          // back behind the plane inside the corridor (must not advance).
          put(3, center + (center >= 0 ? 1 : -1) * (hw + 3));
          put(-4);
        } else {
          put(-4);
          put(3);
        }
        const after = hd.snapshot().sprint;
        return { status: after.status, gateIndex: after.gateIndex, lateral, center, hw };
      },
      { gateIndex, mode },
    );

  let out = await cross(0, 'forward');
  check(
    'sprint: forward in-bounds crossing advances gate',
    out.status === 'running' && out.gateIndex === 1,
    `lateral ${fmt(out.lateral, 2)} m inside corridor ${fmt(out.center, 2)} ± ${fmt(
      out.hw,
      2,
    )} → gateIndex ${out.gateIndex}`,
  );

  await restart();
  out = await cross(0, 'reverse');
  check(
    'sprint: wrong-direction crossing does not advance',
    out.status === 'running' && out.gateIndex === 0,
    `crossed gate 0 ahead→behind inside corridor → gateIndex ${out.gateIndex}`,
  );

  await restart();
  out = await cross(0, 'opposite');
  check(
    'sprint: opposite-lane crossing does not advance',
    out.status === 'running' && out.gateIndex === 0,
    `lateral ${fmt(out.lateral, 2)} m (oncoming lane) vs corridor ${fmt(out.center, 2)} ± ${fmt(
      out.hw,
      2,
    )} → gateIndex ${out.gateIndex}`,
  );

  await restart();
  out = await cross(0, 'outside');
  check(
    'sprint: outside-lateral crossing does not advance',
    out.status === 'running' && out.gateIndex === 0,
    `lateral ${fmt(out.lateral, 2)} m vs corridor ${fmt(out.center, 2)} ± ${fmt(
      out.hw,
      2,
    )} → gateIndex ${out.gateIndex}`,
  );

  const skipTo = Math.min(2, r.gateCount - 1);
  await restart();
  out = await cross(skipTo, 'forward');
  check(
    `sprint: sector order enforced (crossing gate ${skipTo + 1} while gate 1 is next does not advance)`,
    out.status === 'running' && out.gateIndex === 0,
    `crossed gate index ${skipTo} forward inside corridor while next was 0 → gateIndex ${out.gateIndex}`,
  );

  await page.evaluate(() => window.__HD__.simPause(false));
}

async function runMinimapSection() {
  const md = await page.evaluate(() => window.__HD__?.mapDebug?.() ?? null);
  const required = [
    'revision',
    'builds',
    'cacheHits',
    'cacheKey',
    'roadCount',
    'profileKinds',
    'junctionCount',
  ];
  const missing = !md ? required : required.filter((k) => !(k in md));
  if (missing.length > 0) {
    const keys = md ? Object.keys(md) : [];
    const detail = `awaiting mapDebug fields [${missing.join(', ')}]; keys [${keys.join(', ')}]`;
    skip(
      'minimap profile/cache build metrics (revision/builds/roadCount/profileKinds/junctionCount)',
      detail,
    );
    skip(
      'minimap cache key embeds topology revision + topology/spline profile signatures; redraws reuse cache',
      detail,
    );
    skip('minimap canvas painted (static profile map) + endless ribbon mode on highway profile', detail);
    return;
  }

  const meta = await page.evaluate(() => {
    const hd = window.__HD__;
    const d = hd.roadsDebug;
    const debug = hd.mapDebug();
    const canvas = document.querySelector('.hd-map-canvas');
    let nonBg = 0;
    let distinct = 0;
    if (canvas) {
      const ctx = canvas.getContext('2d');
      const img = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      const colors = new Set();
      for (let i = 0; i < img.length; i += 16) {
        colors.add((img[i] << 16) | (img[i + 1] << 8) | img[i + 2]);
        if (img[i] + img[i + 1] + img[i + 2] > 90) nonBg++;
      }
      distinct = colors.size;
    }
    const box = document.querySelector('.hd-map')?.getBoundingClientRect();
    return {
      debug,
      roadsRevision: d?.revision ?? null,
      splineIds: d ? d.splines.map((s) => s.id) : [],
      kinds: d ? [...new Set(d.splines.map((s) => s.profile.kind))].sort() : [],
      topology: d ? d.topology.map((t) => ({ connectorId: t.connectorId, hostId: t.hostId })) : [],
      openingCount: d ? d.splines.reduce((n, s) => n + s.openings.length, 0) : 0,
      topologyCount: d ? d.topology.length : 0,
      medianRuns: d ? d.medianRuns.length : 0,
      canvas: {
        present: !!canvas,
        width: canvas?.width ?? 0,
        height: canvas?.height ?? 0,
        nonBg,
        distinct,
        visible: !!box && box.width > 0 && box.height > 0,
      },
    };
  });
  const dbg = meta.debug;
  check(
    'minimap profile/cache metrics exposed by mapDebug',
    Number.isFinite(dbg.revision) &&
      dbg.revision === meta.roadsRevision &&
      dbg.revision >= 1 &&
      Number.isFinite(dbg.builds) &&
      dbg.builds >= 1 &&
      Number.isFinite(dbg.cacheHits) &&
      dbg.cacheHits >= 1 &&
      typeof dbg.cacheKey === 'string' &&
      dbg.cacheKey.length > 0,
    `revision ${dbg.revision} (roads ${meta.roadsRevision}), builds ${dbg.builds}, cacheHits ${dbg.cacheHits}, cacheKey ${dbg.cacheKey.length} chars`,
  );
  const kindsOk =
    Array.isArray(dbg.profileKinds) &&
    dbg.profileKinds.length === meta.kinds.length &&
    meta.kinds.every((k) => dbg.profileKinds.includes(k));
  check(
    'minimap draws every spline/profile/junction from the shared tables',
    dbg.roadCount === meta.splineIds.length &&
      kindsOk &&
      dbg.junctionCount === meta.openingCount &&
      dbg.junctionCount === meta.topologyCount,
    `roadCount ${dbg.roadCount}/${meta.splineIds.length}, profileKinds [${dbg.profileKinds?.join(
      ', ',
    )}] vs [${meta.kinds.join(', ')}], junctionCount ${dbg.junctionCount}/${
      meta.topologyCount
    } (host openings ${meta.openingCount}), medianRuns ${meta.medianRuns}`,
  );
  const key = String(dbg.cacheKey);
  const keyParts = [
    key.includes(`|r${dbg.revision}|`),
    key.includes(`|t${meta.topologyCount}|`),
    key.includes(`|m${meta.medianRuns}|`),
    meta.topology.every((t) => key.includes(`|j${t.connectorId}:${t.hostId}:`)),
    meta.splineIds.every((id) => key.includes(`|${id}:`)),
  ];
  const keyOk = keyParts.every(Boolean);
  check(
    'minimap cache key embeds topology revision + topology/spline profile signatures',
    keyOk,
    keyOk
      ? `key "${key.slice(0, 56)}…" (${key.length} chars: r${dbg.revision}, t${
          meta.topologyCount
        }, m${meta.medianRuns}, ${meta.topology.length} junction records, ${
          meta.splineIds.length
        } spline signatures)`
      : `key part flags [revision, topology, medians, junctions, splines] = ${JSON.stringify(
          keyParts,
        )}; key "${key.slice(0, 140)}…"`,
  );
  check(
    'minimap canvas present, visible and painted (static profile map)',
    meta.canvas.present &&
      meta.canvas.visible &&
      meta.canvas.nonBg > 50 &&
      meta.canvas.distinct >= 4,
    `canvas ${meta.canvas.width}x${meta.canvas.height}, non-bg samples ${meta.canvas.nonBg}, distinct colours ${meta.canvas.distinct}`,
  );

  // Live loop redraws must hit the cached raster (no rebuilds while topology is unchanged).
  await sleep(350);
  const later = await page.evaluate(() => window.__HD__.mapDebug());
  check(
    'minimap redraws reuse the cached raster (cacheHits rise, builds stay flat)',
    later.builds === dbg.builds &&
      later.cacheHits > dbg.cacheHits &&
      later.cacheKey === dbg.cacheKey,
    `builds ${dbg.builds} → ${later.builds}, cacheHits ${dbg.cacheHits} → ${later.cacheHits} after 350 ms`,
  );

  // Endless ribbon mode through the same profile pipeline.
  await page.evaluate(() => window.__HD__.endlessStart(0, 1.58));
  await sleep(650);
  const endInfo = await page.evaluate(() => {
    const hd = window.__HD__;
    const debug = hd.mapDebug();
    const map = document.querySelector('.hd-map');
    const badge = document.querySelector('.hd-map-mode');
    const canvas = document.querySelector('.hd-map-canvas');
    let nonBg = 0;
    if (canvas) {
      const ctx = canvas.getContext('2d');
      const img = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      for (let i = 0; i < img.length; i += 16) {
        if (img[i] + img[i + 1] + img[i + 2] > 90) nonBg++;
      }
    }
    const bs = badge ? getComputedStyle(badge) : null;
    const snap = hd.snapshot();
    return {
      endlessFlag: debug.endless === true,
      world: snap?.world,
      mode: snap?.mode,
      hasClass: !!map && map.classList.contains('is-endless'),
      badge:
        !!bs &&
        bs.display !== 'none' &&
        bs.visibility !== 'hidden' &&
        Number(bs.opacity) > 0 &&
        /ENDLESS/i.test(badge.textContent ?? ''),
      nonBg,
      builds: debug.builds,
      cacheHits: debug.cacheHits,
      revision: debug.revision,
    };
  });
  check(
    'minimap switches to live endless ribbon on the highway profile (static cache untouched)',
    endInfo.world === 'endless' &&
      endInfo.endlessFlag &&
      endInfo.hasClass &&
      endInfo.badge &&
      endInfo.nonBg > 50 &&
      endInfo.builds === later.builds &&
      endInfo.revision === dbg.revision,
    `world ${endInfo.world}, mapDebug.endless ${endInfo.endlessFlag}, .is-endless ${
      endInfo.hasClass
    }, badge visible ${endInfo.badge}, map non-bg ${endInfo.nonBg}, builds ${
      later.builds
    } → ${endInfo.builds} (cacheHits ${later.cacheHits} → ${endInfo.cacheHits})`,
  );
}

async function runStreamingSection() {
  const endlessKeys = await page.evaluate(() => Object.keys(window.__HD__?.snapshot()?.endless ?? {}));
  const required = [
    'chunkQueue',
    'chunkSliceMs',
    'tileQueue',
    'rebuildQueue',
    'tileRebuildMaxMs',
    'staleTileFrames',
    'staleTiles',
    'skirtRebuildMs',
    'budgetMs',
  ];
  const missing = required.filter((k) => !endlessKeys.includes(k));
  if (missing.length > 0) {
    const detail = `awaiting endless snapshot fields [${missing.join(', ')}]; keys [${endlessKeys.map((k) => (k === 'queuedTiles' ? `${k}(legacy)` : k)).join(', ')}]`;
    skip('streaming: per-frame chunk slice bounded + queues bounded', detail);
    skip('streaming: queues drain after teleport jump and tile rebuilds (chunks/tiles/skirt)', detail);
    skip('streaming: zero stale tile frames after settle', detail);
    skip('streaming: tile rebuild and skirt sector times instrumented and bounded', detail);
    skip('streaming: chunk-seam continuity + viaduct shoulder/fascia edge + screenshots', detail);
    return;
  }

  // Deterministic frame driving: pause the live loop and step simStep manually.
  await page.evaluate(() => {
    const hd = window.__HD__;
    hd.endlessStart(0, 1.58);
    hd.simPause(true);
  });
  const run = await page.evaluate(() => {
    const hd = window.__HD__;
    const read = () => hd.snapshot().endless;
    const stage = () => ({
      maxSlice: 0,
      maxChunkQueue: 0,
      maxTileQueue: 0,
      maxRebuildQueue: 0,
      maxQueuedTiles: 0,
      maxStaleTiles: 0,
      maxSkirtQueue: 0,
    });
    const absorb = (acc, e) => {
      acc.maxSlice = Math.max(acc.maxSlice, e.chunkSliceMs);
      acc.maxChunkQueue = Math.max(acc.maxChunkQueue, e.chunkQueue);
      acc.maxTileQueue = Math.max(acc.maxTileQueue, e.tileQueue);
      acc.maxRebuildQueue = Math.max(acc.maxRebuildQueue, e.rebuildQueue);
      acc.maxQueuedTiles = Math.max(acc.maxQueuedTiles, e.queuedTiles);
      acc.maxStaleTiles = Math.max(acc.maxStaleTiles, e.staleTiles);
      acc.maxSkirtQueue = Math.max(acc.maxSkirtQueue, e.skirtQueue);
    };
    const drained = (e) =>
      e.queuedTiles === 0 &&
      e.tileQueue === 0 &&
      e.rebuildQueue === 0 &&
      e.chunkQueue === 0 &&
      e.staleTiles === 0 &&
      e.skirtQueue === 0;
    const acc = stage();
    const settle = (maxFrames, throttle, into = acc) => {
      let frames = 0;
      for (let i = 0; i < maxFrames; i++) {
        hd.simStep(1 / 60, { throttle });
        const e = read();
        absorb(into, e);
        absorb(acc, e);
        frames = i + 1;
        if (drained(e)) break;
      }
      return frames;
    };

    // 1. Warm start: let the synchronous start build settle.
    const warmFrames = settle(240, 0);
    const start = read();
    const budget = start.budgetMs;

    // 2. Teleport jump: streaming must rebuild chunks/tiles/skirt around s=6000.
    hd.endlessJump(6000, 1.58);
    const justJumped = read();
    const jumpStage = stage();
    const jumpFrames = settle(600, 0, jumpStage);
    const afterJump = read();
    const staleBeforeIdle = afterJump.staleTileFrames;
    for (let i = 0; i < 90; i++) hd.simStep(1 / 60, { throttle: 0 });
    const idleAfterJump = read();
    const idleJumpStale = idleAfterJump.staleTileFrames - staleBeforeIdle;

    // 3. Drive across tile edges: appends centreline arc, queues/double-buffers
    //    tile rebuilds and re-centres the horizon skirt.
    const driveStage = stage();
    const beforeDrive = read();
    for (let i = 0; i < 900; i++) {
      hd.simStep(1 / 60, { throttle: 1 });
      const e = read();
      absorb(driveStage, e);
      absorb(acc, e);
    }
    const driveFrames = settle(600, 0, driveStage);
    const afterDrive = read();
    const snap = hd.snapshot();
    const staleBeforeIdle2 = afterDrive.staleTileFrames;
    for (let i = 0; i < 90; i++) hd.simStep(1 / 60, { throttle: 0 });
    const idleAfterDrive = read();
    const idleDriveStale = idleAfterDrive.staleTileFrames - staleBeforeIdle2;

    const pick = (e) => ({
      s: e.s,
      chunks: e.chunks,
      tiles: e.tiles,
      queuedTiles: e.queuedTiles,
      tileQueue: e.tileQueue,
      rebuildQueue: e.rebuildQueue,
      chunkQueue: e.chunkQueue,
      staleTiles: e.staleTiles,
      staleTileFrames: e.staleTileFrames,
      skirtQueue: e.skirtQueue,
      skirtSectors: e.skirtSectors,
      tileRebuilds: e.tileRebuilds,
      tileRebuildMaxMs: e.tileRebuildMaxMs,
      skirtRebuildMs: e.skirtRebuildMs,
      budgetMs: e.budgetMs,
    });
    return {
      budget,
      warmFrames,
      start: pick(start),
      jump: {
        justJumped: { chunkQueue: justJumped.chunkQueue, queuedTiles: justJumped.queuedTiles, staleTiles: justJumped.staleTiles },
        frames: jumpFrames,
        stage: jumpStage,
        state: pick(afterJump),
        idle: pick(idleAfterJump),
        idleStaleDelta: idleJumpStale,
      },
      drive: {
        before: pick(beforeDrive),
        frames: driveFrames,
        stage: driveStage,
        state: pick(afterDrive),
        idle: pick(idleAfterDrive),
        idleStaleDelta: idleDriveStale,
        endS: snap.endless.s,
        endLateral: snap.endless.lateral,
        maxAll: acc,
      },
    };
  });

  const budget = run.budget;
  const jump = run.jump;
  const drive = run.drive;
  const sliceLimit = Number.isFinite(budget) && budget > 0 ? budget + 3 : 0;
  const maxSlice = Math.max(jump.stage.maxSlice, drive.stage.maxSlice);
  check(
    'streaming: per-frame chunk slice bounded (single phase + queue sync, nominal budget + 3 ms)',
    Number.isFinite(budget) && budget > 0 && budget <= 5 && maxSlice <= sliceLimit,
    `max chunkSliceMs ${ms(maxSlice)} vs budget ${ms(budget)} (gate ≤ ${ms(
      sliceLimit,
    )}); jump-frame queue/chunk/stale max ${jump.stage.maxQueuedTiles}/${
      jump.stage.maxChunkQueue
    }/${jump.stage.maxStaleTiles}; drive max queues tile ${drive.stage.maxQueuedTiles} (rebuild ${
      drive.stage.maxRebuildQueue
    }, fresh ${drive.stage.maxTileQueue}), chunk ${drive.stage.maxChunkQueue}, stale tiles ${
      drive.stage.maxStaleTiles
    }, skirt ${drive.stage.maxSkirtQueue}`,
  );
  const js = jump.state;
  check(
    'streaming: queues drain after teleport jump (chunks/tiles/skirt settle)',
    jump.frames < 600 &&
      js.chunks >= 6 &&
      js.tiles >= 20 &&
      js.chunkQueue === 0 &&
      js.tileQueue === 0 &&
      js.rebuildQueue === 0 &&
      js.queuedTiles === 0 &&
      js.staleTiles === 0 &&
      js.skirtQueue === 0 &&
      js.skirtSectors > 0,
    `s=6000 settled in ${jump.frames} sim frames (just jumped queued chunk ${jump.justJumped.chunkQueue}, tiles ${
      jump.justJumped.queuedTiles
    }): chunks ${js.chunks}, tiles ${js.tiles}, staleTiles ${js.staleTiles}, queues ${
      js.chunkQueue
    }/${js.tileQueue}/${js.rebuildQueue}/${js.skirtQueue}, skirtSectors ${js.skirtSectors}`,
  );

  const ds = drive.state;
  const rebuilds = ds.tileRebuilds - drive.before.tileRebuilds;
  const staleFromRebuilds = ds.staleTileFrames - drive.before.staleTileFrames;
  check(
    'streaming: driving queues double-buffered tile rebuilds + skirt sectors and drains them',
    rebuilds > 0 &&
      drive.stage.maxRebuildQueue <= 12 &&
      drive.stage.maxQueuedTiles <= 30 &&
      ds.queuedTiles === 0 &&
      ds.tileQueue === 0 &&
      ds.rebuildQueue === 0 &&
      ds.chunkQueue === 0 &&
      ds.staleTiles === 0 &&
      ds.skirtQueue === 0,
    `drove s ${fmt(drive.before.s, 1)} → ${fmt(ds.s, 1)} m (${fmt(
      drive.endLateral,
      2,
    )} m lateral): tile rebuilds +${rebuilds} (max rebuild queue ${
      drive.stage.maxRebuildQueue
    }, max queued tiles ${drive.stage.maxQueuedTiles}), max stale visible tiles ${
      drive.stage.maxStaleTiles
    }, skirt queue max ${drive.stage.maxSkirtQueue}; drained after ${drive.frames} settle frames: queues ${
      ds.chunkQueue
    }/${ds.tileQueue}/${ds.rebuildQueue}/${ds.skirtQueue}, staleTiles ${ds.staleTiles}`,
  );
  check(
    'streaming: zero stale tile frames after settle (jump and drive)',
    js.staleTiles === 0 &&
      jump.idle.staleTiles === 0 &&
      jump.idleStaleDelta === 0 &&
      ds.staleTiles === 0 &&
      drive.idle.staleTiles === 0 &&
      drive.idleStaleDelta === 0,
    `jump: staleTiles ${js.staleTiles} → ${jump.idle.staleTiles}, new stale frames over 90 idle frames ${
      jump.idleStaleDelta
    } (transition staleTileFrames +${jump.idle.staleTileFrames - run.start.staleTileFrames}); drive: staleTiles ${
      ds.staleTiles
    } → ${drive.idle.staleTiles}, new stale frames over 90 idle frames ${
      drive.idleStaleDelta
    } (transition staleTileFrames +${staleFromRebuilds} while swapping ${rebuilds} rebuilt tile(s))`,
  );
  check(
    'streaming: tile rebuild and skirt sector times instrumented and bounded',
    Number.isFinite(ds.tileRebuildMaxMs) &&
      ds.tileRebuildMaxMs > 0 &&
      ds.tileRebuildMaxMs <= 10 &&
      Number.isFinite(ds.skirtRebuildMs) &&
      ds.skirtRebuildMs > 0 &&
      ds.skirtRebuildMs <= 10 &&
      ds.skirtSectors > 0,
    `tileRebuildMaxMs ${ms(ds.tileRebuildMaxMs)} (atomic double-buffered swap, gate ≤ 10 ms), skirtRebuildMs ${ms(
      ds.skirtRebuildMs,
    )} (one sector, gate ≤ 10 ms), skirtSectors ${ds.skirtSectors}, budget ${ms(budget)}`,
  );

  // Seam continuity via heightAt along the car heading, plus true-lateral
  // profiles (from the endlessRoad centreline polyline) on the viaduct deck
  // and on a pure grade stretch.
  const cont = await page.evaluate(() => {
    const hd = window.__HD__;
    const seams = [240, 480, 960, 1200, 6000];
    const seamRows = [];
    for (const seam of seams) {
      hd.endlessJump(seam - 8, 1.58);
      const s = hd.snapshot();
      const [px, , pz] = s.pos;
      const fx = Math.sin(s.heading);
      const fz = Math.cos(s.heading);
      const rx = fz;
      const rz = -fx;
      let maxStep = 0;
      let maxAt = null;
      for (const lat of [0, 4.75, -4.75]) {
        let prev = null;
        for (let d = -6; d <= 20 + 1e-6; d += 0.5) {
          const x = px + fx * d + rx * lat;
          const z = pz + fz * d + rz * lat;
          const y = hd.heightAt(x, z);
          if (!Number.isFinite(y)) {
            maxStep = Infinity;
            maxAt = { d, lat, y };
            continue;
          }
          if (prev !== null && Math.abs(y - prev) > maxStep) {
            maxStep = Math.abs(y - prev);
            maxAt = { d, lat, y0: +prev.toFixed(3), y1: +y.toFixed(3) };
          }
          prev = y;
        }
      }
      seamRows.push({ seam, surface: s.surface, maxStep: +maxStep.toFixed(4), maxAt });
    }

    const profileAt = (targetS) => {
      hd.endlessJump(targetS, 1.58);
      for (let i = 0; i < 5; i++) hd.simStep(1 / 60, { throttle: 0 });
      const raw = hd.endlessRoad(180);
      const pts = [];
      for (let i = 0; i + 1 < raw.length; i += 2) pts.push([raw[i], raw[i + 1]]);
      const s2 = hd.snapshot();
      let innerMax = 0;
      let innerAt = null;
      let fullMax = 0;
      let fullAt = null;
      let cliffMin = Infinity;
      let cliffMax = -Infinity;
      let cliffCount = 0;
      let cliffBothSides = 0;
      let clues = 0;
      let maxDrop = 0;
      let rows = 0;
      for (let i = 2; i < pts.length - 2; i++) {
        const p = pts[i];
        if (Math.hypot(p[0] - s2.pos[0], p[1] - s2.pos[2]) > 110) continue;
        const a = pts[i - 1];
        const b = pts[i + 1];
        const tl = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
        const tx = (b[0] - a[0]) / tl;
        const tz = (b[1] - a[1]) / tl;
        const rx = tz;
        const rz = -tx;
        rows++;
        const lats = [];
        const ys = [];
        for (let lat = -16; lat <= 16 + 1e-6; lat += 0.25) {
          lats.push(lat);
          ys.push(hd.heightAt(p[0] + rx * lat, p[1] + rz * lat));
        }
        let cl = null;
        let cr = null;
        for (let k = 1; k < ys.length; k++) {
          const lat0 = lats[k - 1];
          const lat1 = lats[k];
          const dy = ys[k] - ys[k - 1];
          const ad = Math.abs(dy);
          if (ad > fullMax) {
            fullMax = ad;
            fullAt = { lat0, lat1, dy: +dy.toFixed(3) };
          }
          if (Math.max(Math.abs(lat0), Math.abs(lat1)) <= 11.5 && ad > innerMax) {
            innerMax = ad;
            innerAt = { lat0, lat1, dy: +dy.toFixed(3) };
          }
          if (ad > 3) {
            const mid = Math.abs((lat0 + lat1) / 2);
            cliffMin = Math.min(cliffMin, mid);
            cliffMax = Math.max(cliffMax, mid);
            cliffCount++;
            maxDrop = Math.max(maxDrop, ad);
            clues++;
            if (lat0 < 0) cl = mid;
            else cr = mid;
          }
        }
        if (cl !== null && cr !== null) cliffBothSides++;
      }
      return {
        targetS,
        bridgeLift: s2.endless.bridgeLift,
        surface: s2.surface,
        piers: s2.endless.piers,
        lamps: s2.endless.lamps,
        rows,
        innerMax: +innerMax.toFixed(4),
        innerAt,
        fullMax: +fullMax.toFixed(3),
        fullAt,
        cliffCount,
        cliffBothSides,
        cliffMin: Number.isFinite(cliffMin) ? +cliffMin.toFixed(3) : null,
        cliffMax: Number.isFinite(cliffMax) ? +cliffMax.toFixed(3) : null,
        maxDrop: +maxDrop.toFixed(3),
      };
    };
    return { seamRows, deck: profileAt(1090), grade: profileAt(1900) };
  });
  const worstSeam = cont.seamRows.reduce((m, r) => Math.max(m, r.maxStep), 0);
  const seamBad = cont.seamRows.filter((r) => !(r.maxStep <= 0.12) || r.surface !== 'asphalt');
  check(
    'streaming: height field continuous across chunk seams (no steps)',
    seamBad.length === 0,
    seamBad.length === 0
      ? `${cont.seamRows.length} seams at 240 m multiples, worst 0.5 m sample step ${fmt(
          worstSeam,
          4,
        )} m, all asphalt`
      : `bad seams: ${seamBad
          .map((r) => `s=${r.seam} step=${fmt(r.maxStep, 3)} surface=${r.surface}`)
          .join('; ')}`,
  );
  const dk = cont.deck;
  const gr = cont.grade;
  check(
    'streaming: viaduct deck/shoulder edge sealed at fascia line; grade has no cliff or step',
    dk.surface === 'asphalt' &&
      dk.bridgeLift >= 10 &&
      dk.piers >= 24 &&
      dk.lamps >= 24 &&
      dk.rows > 0 &&
      dk.innerMax <= 0.05 &&
      dk.cliffCount > 0 &&
      dk.cliffMin >= 11.6 &&
      dk.cliffMax <= 12.2 &&
      dk.maxDrop >= 10 &&
      gr.surface === 'asphalt' &&
      gr.bridgeLift === 0 &&
      gr.fullMax <= 0.1 &&
      gr.cliffCount === 0,
    `deck s=1090 lift ${dk.bridgeLift} m, piers ${dk.piers}, lamps ${dk.lamps}: ${dk.rows} true-lateral rows, max 0.25 m step inside shoulder |lat| ≤ 11.5 m ${fmt(
      dk.innerMax,
      4,
    )} m; deck edge drop ${dk.maxDrop} m at |lat| ${dk.cliffMin}–${dk.cliffMax} m (both sides ${
      dk.cliffBothSides
    }/${dk.rows} rows); grade s=1900 lift ${gr.bridgeLift} m: max step across ±16 m ${fmt(
      gr.fullMax,
      3,
    )} m, cliffs ${gr.cliffCount}`,
  );

  // Screenshots at a chunk seam, the shoulder edge and the bridge deck.
  await page.evaluate(() => window.__HD__.simPause(false));
  const shot = async (name) => {
    await page.screenshot({ path: `${outDir}/${name}.png` });
    console.log(`shot ${name}`);
  };
  await page.evaluate(() => window.__HD__.endlessJump(474, 1.58));
  await sleep(500);
  await shot('roads-streaming-seam');
  await page.evaluate(() => window.__HD__.endlessJump(1090, 7.9));
  await sleep(500);
  await shot('roads-streaming-bridge-shoulder');
}

await browser.close();

const failed = checks.filter((c) => !c.ok);
const passed = checks.length - failed.length;
console.log(
  `\nRoads QA summary: ${passed} passed, ${failed.length} failed, ${skips.length} skipped (${checks.length} checks, ${issues.length} console issue(s))`,
);
if (failed.length > 0) {
  console.log('Failed checks:');
  for (const f of failed) console.log(`  - ${f.name}${f.detail ? ` — ${f.detail}` : ''}`);
}
if (skips.length > 0) {
  console.log('Skipped (feature guards):');
  for (const s of skips) console.log(`  - ${s.name}: ${s.reason}`);
}
if (issues.length) {
  console.log(`--- ${issues.length} console issue(s) ---`);
  for (const issue of issues.slice(0, 30)) console.log(issue);
}
if (failed.length > 0 || issues.length > 0) process.exitCode = 1;
else console.log('ROADS QA PASS — no failing checks, no console errors or warnings');
