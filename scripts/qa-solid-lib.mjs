// Browser-side helpers for `qa:solid` (injected with `page.evaluate(installHelpers)`).
// `installHelpers` must stay fully self-contained: it is serialized and run
// inside the page, where it installs `window.__QA__`.

export function installHelpers() {
  const hd = window.__HD__;
  const BODY_TOP = 0.85;
  const BODY_BOT = 0.95;
  const VSKIN = 0.02;
  const Q = {};

  Q.BODY_TOP = BODY_TOP;
  Q.BODY_BOT = BODY_BOT;
  Q.wrap = (a) => {
    while (a > Math.PI) a -= Math.PI * 2;
    while (a < -Math.PI) a += Math.PI * 2;
    return a;
  };
  Q.segClosest = (px, pz, ax, az, bx, bz) => {
    const abx = bx - ax;
    const abz = bz - az;
    const len2 = abx * abx + abz * abz;
    let t = len2 > 1e-9 ? ((px - ax) * abx + (pz - az) * abz) / len2 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    return [ax + abx * t, az + abz * t];
  };
  Q.segDist = (px, pz, ax, az, bx, bz) => {
    const c = Q.segClosest(px, pz, ax, az, bx, bz);
    return Math.hypot(px - c[0], pz - c[1]);
  };
  /** Signed distance from a point to a collider surface (>0 outside). */
  Q.shapeGap = (c, x, z) => {
    if (c.shape === 'obb' && c.halfLength > 0 && c.halfWidth > 0) {
      const yaw = c.yaw ?? 0;
      const dx = x - c.x;
      const dz = z - c.z;
      const lf = dx * Math.sin(yaw) + dz * Math.cos(yaw);
      const lr = dx * Math.cos(yaw) - dz * Math.sin(yaw);
      const df = Math.abs(lf) - c.halfLength;
      const dr = Math.abs(lr) - c.halfWidth;
      if (df > 0 || dr > 0) return Math.hypot(Math.max(df, 0), Math.max(dr, 0));
      return Math.max(df, dr);
    }
    if (c.shape === 'capsule') {
      return Q.segDist(x, z, c.ax, c.az, c.bx, c.bz) - c.radius;
    }
    return Math.hypot(x - c.x, z - c.z) - c.radius;
  };
  Q.support = (c, ux, uz) => {
    if (c.shape === 'obb' && c.halfLength > 0) {
      const fx = Math.sin(c.yaw ?? 0);
      const fz = Math.cos(c.yaw ?? 0);
      const rx = Math.cos(c.yaw ?? 0);
      const rz = -Math.sin(c.yaw ?? 0);
      return (
        Math.abs(fx * ux + fz * uz) * c.halfLength +
        Math.abs(rx * ux + rz * uz) * c.halfWidth
      );
    }
    if (c.shape === 'capsule') {
      const da = (c.ax - c.x) * ux + (c.az - c.z) * uz;
      const db = (c.bx - c.x) * ux + (c.bz - c.z) * uz;
      return Math.max(da, db) + c.radius;
    }
    return c.radius;
  };
  Q.vertOverlap = (c, posY) => {
    const cMin = c.yMin ?? c.y;
    const cMax = c.yMax ?? c.y + c.height;
    return posY - BODY_BOT < cMax - VSKIN && posY + BODY_TOP > cMin + VSKIN;
  };
  /** Gap from the two-circle player body to a collider (Infinity if no vertical overlap). */
  Q.bodyGapTo = (c, f, posY) => {
    if (!Q.vertOverlap(c, posY)) return Infinity;
    return (
      Math.min(Q.shapeGap(c, f.frontX, f.frontZ), Q.shapeGap(c, f.rearX, f.rearZ)) -
      f.bodyRadius
    );
  };
  Q.bodyMinGap = (excludeId = null) => {
    const f = hd.bodyFootprint();
    const py = hd.physics().y;
    const list = hd.collidersNear(f.x, f.z, 9);
    let best = Infinity;
    let id = null;
    let tag = null;
    let shape = null;
    for (const c of list) {
      if (excludeId !== null && c.id === excludeId) continue;
      const g = Q.bodyGapTo(c, f, py);
      if (g < best) {
        best = g;
        id = c.id;
        tag = c.tag;
        shape = c.shape;
      }
    }
    return { gap: Number.isFinite(best) ? best : null, id, tag, shape };
  };
  Q.matchTarget = (c, d) => {
    if (d.id != null) return c.id === d.id;
    return (
      c.kind === d.kind &&
      c.shape === d.shape &&
      Math.abs(c.x - d.x) < 0.02 &&
      Math.abs(c.z - d.z) < 0.02
    );
  };
  const ignoredId = (c, target, prefix) => {
    if (target.id != null && c.id === target.id) return true;
    if (prefix && (c.id ?? '').startsWith(prefix)) return true;
    if (target.id == null && Q.matchTarget(c, target)) return true;
    return false;
  };

  /**
   * Search bearings around `target` for a flat, collider-free straight
   * run-up `runup` metres long whose final teleport is accepted unmodified.
   */
  Q.findApproach = (target, opts = {}) => {
    const runup = opts.runup ?? 6;
    const reach = 2.12; // gt bodyOffset + bodyRadius
    const margin = opts.margin ?? 0.42;
    const spreadMax = opts.spreadMax ?? 0.95;
    const ignorePrefix = opts.ignoreIdPrefix ?? null;
    const n = opts.n ?? 12;
    const list = [];
    if (opts.bearings) for (const b of opts.bearings) list.push(b);
    else for (let i = 0; i < n; i++) list.push((i / n) * Math.PI * 2);
    for (const a of list) {
      const dx = Math.cos(a);
      const dz = Math.sin(a);
      const sup = Q.support(target, -dx, -dz);
      let cx;
      let cz;
      if (opts.aim === 'corner') {
        const yaw = target.yaw ?? 0;
        const sy = opts.cornerS?.[0] ?? 1;
        const sx = opts.cornerS?.[1] ?? 1;
        const fx = Math.sin(yaw);
        const fz = Math.cos(yaw);
        const rx = Math.cos(yaw);
        const rz = -Math.sin(yaw);
        cx = target.x + fx * target.halfLength * sy + rx * target.halfWidth * sx;
        cz = target.z + fz * target.halfLength * sy + rz * target.halfWidth * sx;
      } else {
        cx = target.x - dx * sup;
        cz = target.z - dz * sup;
      }
      const startX = cx - dx * (runup + reach + 0.02);
      const startZ = cz - dz * (runup + reach + 0.02);
      const bound = typeof hd.boundaryInfo === 'function' ? hd.boundaryInfo() : null;
      const edge = bound ? bound.playableHalf : 3058.8;
      const maxStart = opts.allowEdge ? edge - 6 : edge - 38;
      if (Math.abs(startX) > maxStart || Math.abs(startZ) > maxStart) {
        continue;
      }
      const yaw = Math.atan2(dx, dz);
      let hMin = Infinity;
      let hMax = -Infinity;
      const perpX = -dz;
      const perpZ = dx;
      for (let s = -1.6; s <= runup + 1.2; s += 0.7) {
        for (const side of [-1.25, 0, 1.25]) {
          const px = startX + dx * s + perpX * side;
          const pz = startZ + dz * s + perpZ * side;
          const h = hd.heightAt(px, pz);
          if (h < hMin) hMin = h;
          if (h > hMax) hMax = h;
        }
      }
      const spread = hMax - hMin;
      if (spread > spreadMax) continue;
      let clear = true;
      for (let s = -1.3; s <= runup - 0.12 && clear; s += 0.45) {
        const px = startX + dx * s;
        const pz = startZ + dz * s;
        const py = hd.heightAt(px, pz) + 0.62;
        const near = hd.collidersNear(px, pz, 5);
        for (const c of near) {
          if (ignoredId(c, target, ignorePrefix)) continue;
          if (!Q.vertOverlap(c, py)) continue;
          if (Q.shapeGap(c, px, pz) < 1.0 + margin) {
            clear = false;
            break;
          }
        }
      }
      if (!clear) continue;
      hd.teleport(startX, startZ, yaw);
      const phys = hd.physics();
      if (Math.hypot(phys.x - startX, phys.z - startZ) > 0.05) continue;
      const f = hd.bodyFootprint();
      const py = phys.y;
      const tg = Q.bodyGapTo(target, f, py);
      if (!(tg >= runup - 0.12 && tg <= runup + 0.18)) continue;
      const fList = hd.collidersNear(f.x, f.z, 7);
      let otherMin = Infinity;
      for (const c of fList) {
        if (ignoredId(c, target, ignorePrefix)) continue;
        const g = Q.bodyGapTo(c, f, py);
        if (g < otherMin) otherMin = g;
      }
      if (otherMin < 0.35) continue;
      const cpy = hd.heightAt(cx, cz) + 0.62;
      if (!Q.vertOverlap(target, cpy)) continue;
      return {
        ok: true,
        targetId: target.id,
        kind: target.kind,
        tag: target.tag ?? target.kind,
        shape: target.shape,
        tx: target.x,
        tz: target.z,
        startX,
        startZ,
        yaw,
        cx,
        cz,
        runup,
        spread,
        otherMin: otherMin === Infinity ? null : otherMin,
        targetGap: tg,
      };
    }
    return { ok: false };
  };

  /**
   * Drive straight from the approach start pose into the target. `reverse`
   * turns the car around and reverses into the target (tail probe).
   */
  Q.runProbe = (ap, opts = {}) => {
    const dt = opts.dt ?? 1 / 60;
    const speed = opts.speed ?? 14;
    const maxT = opts.maxT ?? 2.2;
    const settleT = opts.settleT ?? 0.9;
    const reverse = !!opts.reverse;
    const desc = opts.target ?? {
      id: ap.targetId,
      kind: ap.kind,
      shape: ap.shape,
      x: ap.tx,
      z: ap.tz,
    };
    const dx = Math.sin(ap.yaw);
    const dz = Math.cos(ap.yaw);
    hd.stageMover(null);
    hd.simPause(true);
    hd.setInvuln(999);
    hd.setHp(100);
    hd.teleport(ap.startX, ap.startZ, reverse ? ap.yaw + Math.PI : ap.yaw);
    hd.clearImpactLog();
    const vx = dx * speed;
    const vz = dz * speed;
    const driveSteps = Math.max(1, Math.round(maxT / dt));
    const total = driveSteps + Math.round(settleT / dt);
    let minGap = Infinity;
    let minId = null;
    let targetMinGap = Infinity;
    let hitStep = -1;
    for (let i = 0; i < total; i++) {
      if (hitStep < 0 && i < driveSteps) hd.debugSetMotion(vx, vz);
      hd.simStep(dt, {});
      const py = hd.physics().y;
      const f = hd.bodyFootprint();
      const near = hd.collidersNear(f.x, f.z, 9);
      for (const c of near) {
        const g = Q.bodyGapTo(c, f, py);
        if (g < minGap) {
          minGap = g;
          minId = c.id;
        }
        if (Q.matchTarget(c, desc) && g < targetMinGap) targetMinGap = g;
      }
      const log = hd.impactLog();
      if (hitStep < 0 && log.length > 0) hitStep = i;
    }
    const log = hd.impactLog();
    const end = Q.bodyMinGap();
    const f = hd.bodyFootprint();
    const py = hd.physics().y;
    const near = hd.collidersNear(f.x, f.z, 10);
    let endTargetGap = null;
    for (const c of near) {
      if (Q.matchTarget(c, desc)) {
        endTargetGap = Q.bodyGapTo(c, f, py);
        break;
      }
    }
    const first = log[0] ?? null;
    const snap = hd.snapshot();
    return {
      hitStep,
      hitT: hitStep >= 0 ? +((hitStep + 1) * dt).toFixed(3) : null,
      impacts: log.length,
      first,
      kinds: [...new Set(log.map((e) => e.kind))],
      ids: [...new Set(log.map((e) => e.colliderId))],
      minGap: Number.isFinite(minGap) ? +minGap.toFixed(4) : null,
      minId,
      targetMinGap: Number.isFinite(targetMinGap) ? +targetMinGap.toFixed(4) : null,
      endGap: end.gap === null ? null : +end.gap.toFixed(4),
      endGapId: end.id,
      endTargetGap: endTargetGap === null ? null : +endTargetGap.toFixed(4),
      endX: +f.x.toFixed(3),
      endZ: +f.z.toFixed(3),
      endYaw: +f.yaw.toFixed(3),
      endFrontX: +f.frontX.toFixed(3),
      endFrontZ: +f.frontZ.toFixed(3),
      endRearX: +f.rearX.toFixed(3),
      endRearZ: +f.rearZ.toFixed(3),
      speedKph: snap.speedKph,
      hp: snap.hp,
      mode: snap.mode,
    };
  };
  Q.probeTarget = (target, opts = {}) => {
    const ap = Q.findApproach(target, opts.approach ?? {});
    if (!ap.ok) return { ok: false, ap };
    const res = Q.runProbe(ap, opts.run ?? {});
    return { ok: true, ap, res };
  };

  /** First flat, collider-free open field spot (away from roads) for parking the player. */
  Q.clearSpot = () => {
    const roads = hd.roadPoints(2);
    for (let gx = -1600; gx <= 1600; gx += 80) {
      for (let gz = -1600; gz <= 1600; gz += 80) {
        if (hd.collidersNear(gx, gz, 28).length > 0) continue;
        const h = hd.heightAt(gx, gz);
        let mn = h;
        let mx = h;
        for (const [dx, dz] of [[18, 0], [-18, 0], [0, 18], [0, -18]]) {
          const hh = hd.heightAt(gx + dx, gz + dz);
          if (hh < mn) mn = hh;
          if (hh > mx) mx = hh;
        }
        if (mx - mn > 2.2) continue;
        let nearRoad = false;
        for (const r of roads) {
          for (const [rx, rz] of r.points) {
            if (Math.hypot(rx - gx, rz - gz) < 60) {
              nearRoad = true;
              break;
            }
          }
          if (nearRoad) break;
        }
        if (nearRoad) continue;
        return { x: gx, z: gz };
      }
    }
    return null;
  };

  window.__QA__ = Q;
}
