// W22 raw WebSocket checks for `qa:race`: contact-damage arbitration (wall +
// car-car reports and the overlap-scan fallback), wreck beat / upstream
// respawn / invulnerability, reliable respawn delivery, state validation,
// wrong-way events, reconnect position resync and host-only return-to-lobby.
//
// Expected damage values are derived from the shared pure rules bundled with
// esbuild; the four gt wall-direction results are also asserted as literals.

async function loadSharedRules(root) {
  const { build } = await import('esbuild');
  const entry = [
    "export * from './src/shared/race-rules.ts';",
    "export * from './src/shared/damage-rules.ts';",
    "export * from './src/shared/circuit-path.ts';",
    "export * from './src/shared/track.ts';",
    "export * from './src/shared/vehicle-specs.ts';",
    "export * from './src/shared/protocol.ts';",
  ].join('\n');
  const out = await build({
    stdin: { contents: entry, resolveDir: root, loader: 'ts' },
    bundle: true,
    format: 'esm',
    write: false,
    logLevel: 'error',
  });
  return import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString('base64')}`);
}

const r1 = (v) => Math.round(v * 10) / 10;
const r2 = (v) => Math.round(v * 100) / 100;
const r3 = (v) => Math.round(v * 1000) / 1000;
const near = (a, b, eps = 0.02) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= eps;

function tupleOf(snap, id) {
  const t = snap?.cars?.find((row) => row[0] === id);
  if (!t) return null;
  return {
    id: t[0],
    seq: t[1],
    x: t[2],
    y: t[3],
    z: t[4],
    yaw: t[5],
    vx: t[6],
    vz: t[7],
    steer: t[8],
    flags: t[9],
    hp: t[10],
    lap: t[11],
    sector: t[12],
    progress: t[13],
  };
}

function lastSnap(c, from = 0) {
  for (let i = c.messages.length - 1; i >= from; i--) if (c.messages[i].t === 'snapshot') return c.messages[i];
  return null;
}

// gt wall damage literal expectations: 0.29 * v^1.5 * directionFactor.
const WALL_LIT = {
  front12: 0.29 * Math.pow(12, 1.5) * 1.0,
  side10: 0.29 * Math.pow(10, 1.5) * 1.15,
  rear10: 0.29 * Math.pow(10, 1.5) * 0.85,
  corner15: 0.29 * Math.pow(15, 1.5) * 1.1,
};

export async function runW22RawQa(ctx) {
  const { wsBase, root, createClient, check, fmt, sleep } = ctx;
  const rules = await loadSharedRules(root);
  const {
    offsetPose,
    wrapCircuitS,
    progressAt,
    specOf,
    maxPlausibleSpeedMs,
    carContactDamage,
    selectRespawnPose,
    CIRCUIT_GRID_SLOTS,
    CIRCUIT_ASPHALT_ELEVATION,
    trackGridSlot,
    trackOffsetPose,
    HIGHWAY_DEFAULT_DISTANCE,
    RACE_RULES,
    RACE_GATE_S,
    RACE_COUNTDOWN_MS,
    CAR_FLAG_WRECKED,
    CAR_FLAG_INVULN,
    RACE_ARBITRATION,
    CIRCUIT_LENGTH,
    createRacerProgress,
    advanceRacerProgress,
    advanceRacerProgressCatchUp,
    refillPoseBudget,
    grantPoseStallCredit,
    activePoseStallCredit,
    poseStepAllowedWithCatchUp,
    spendPoseWallet,
    maxPoseStallCreditMeters,
  } = rules;
  const CLIENT_FLAGS = 2 | 4 | 8;

  const dmgSpec = (id) => {
    const sp = specOf(id);
    return { mass: sp.mass, maxHp: sp.maxHp, damageTaken: sp.damageTaken, track: sp.track };
  };

  async function waitNew(c, from, pred, label, timeoutMs = 8000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      for (let i = from; i < c.messages.length; i++) {
        if (pred(c.messages[i])) return c.messages[i];
      }
      if (Date.now() > deadline) {
        const tail = c.messages
          .slice(from)
          .slice(-8)
          .map((m) => (m.t === 'event' ? `event:${m.type}${m.id !== undefined ? `:${m.id}` : ''}` : m.t))
          .join(',');
        throw new Error(`timeout waiting for ${label} (${c.label}) after [${tail}]`);
      }
      await sleep(12);
    }
  }

  async function join(label, room, helloMsg) {
    const c = createClient(label);
    await c.connect(`${wsBase}ws?room=${room}`);
    c.send({ t: 'hello', v: 1, ...helloMsg });
    const welcome = await waitNew(c, 0, (m) => m.t === 'welcome', `${label} welcome`);
    return { c, welcome };
  }

  async function startAndGo(host, all, laps, duringCountdown) {
    const marks = all.map((c) => c.messages.length);
    const startSentAt = Date.now();
    host.send({ t: 'start', laps });
    await Promise.all(all.map((c, i) => waitNew(c, marks[i], (m) => m.t === 'countdown', 'countdown', 6000)));
    if (duringCountdown) await duringCountdown(marks);
    await Promise.all(all.map((c, i) => waitNew(c, marks[i], (m) => m.t === 'go', 'go', 9000)));
    const go = await waitNew(host, marks[0], (m) => m.t === 'go', 'go');
    const countdown = await waitNew(host, marks[0], (m) => m.t === 'countdown', 'countdown');
    return { countdown, go, goAt: Date.now(), startSentAt, marks };
  }

  function stateMsg(seq, pose, opts = {}) {
    return {
      t: 'state',
      seq,
      x: r3(pose.x),
      y: opts.y ?? CIRCUIT_ASPHALT_ELEVATION,
      z: r3(pose.z),
      yaw: pose.yaw,
      vx: opts.vx ?? 0,
      vz: opts.vz ?? 0,
      steer: opts.steer ?? 0,
      flags: opts.flags ?? 0,
    };
  }

  function wallHitMsg(closingSpeed, pose, forwardMeters, rightMeters) {
    const fx = Math.sin(pose.yaw);
    const fz = Math.cos(pose.yaw);
    const rx = Math.cos(pose.yaw);
    const rz = -Math.sin(pose.yaw);
    return {
      t: 'hit',
      kind: 'wall',
      target: 0,
      closingSpeed,
      nx: 0,
      nz: 0,
      pointX: r3(pose.x + fx * forwardMeters + rx * rightMeters),
      pointZ: r3(pose.z + fz * forwardMeters + rz * rightMeters),
    };
  }

  const carHitMsg = (target, closingSpeed) => ({
    t: 'hit',
    kind: 'car',
    target,
    closingSpeed,
    nx: 0,
    nz: 0,
    pointX: 0,
    pointZ: 0,
  });

  const eventsSince = (c, from, type, id = null) =>
    c.messages
      .slice(from)
      .filter((m) => m.t === 'event' && m.type === type && (id === null || m.id === id));
  const allEventsSince = (c, from) => c.messages.slice(from).filter((m) => m.t === 'event');
  const respawnMsgs = (c, from, id) =>
    c.messages.slice(from).filter((m) => m.t === 'respawn' && m.id === id);

  // ======================================================================
  // Room W22AA: damage arbitration, overlap scan, double wreck, respawn,
  // invulnerability, wall factors and state validation.
  // ======================================================================
  const ROOM_A = 'W22AA';
  const a = await join('W22-A', ROOM_A, { name: 'Apex', vehicle: 'gt', paint: 0xc4121f });
  const b = await join('W22-B', ROOM_A, { name: 'Bolt', vehicle: 'hatch', paint: 0xd9dde2 });
  await waitNew(a.c, 0, (m) => m.t === 'lobby' && m.roster?.length === 2, 'A lobby 2');
  {
    const s = lastSnap(a.c);
    const ta = tupleOf(s, a.welcome.playerId);
    const tb = tupleOf(s, b.welcome.playerId);
    check(
      'w22 raw: lobby snapshot carries W22 tuple fields (hp, lap, sector, progress, grid pose)',
      !!ta &&
        !!tb &&
        s.cars.every((t) => t.length === 14) &&
        ta.hp === 100 &&
        tb.hp === 90 &&
        ta.lap === 1 &&
        tb.lap === 1 &&
        ta.sector === 2 &&
        tb.sector === 2 &&
        ta.progress === 0 &&
        tb.progress === 0 &&
        ta.y === 0.06 &&
        near(ta.x, CIRCUIT_GRID_SLOTS[0].x, 0.02) &&
        near(tb.x, CIRCUIT_GRID_SLOTS[1].x, 0.02) &&
        ta.flags === 0 &&
        tb.flags === 0,
      fmt({ a: ta, b: tb }),
    );
  }

  const s0 = CIRCUIT_GRID_SLOTS[0].s;
  const gridA = offsetPose(s0, CIRCUIT_GRID_SLOTS[0].lateral);
  const poseB0 = offsetPose(s0, CIRCUIT_GRID_SLOTS[0].lateral + 3.0);
  const poseOv = offsetPose(s0, CIRCUIT_GRID_SLOTS[0].lateral + 1.0);
  const A = a.c;
  const B = b.c;
  const idA = a.welcome.playerId;
  const idB = b.welcome.playerId;

  // Countdown state: advances ackSeq but pose/hp stay on the grid.
  const cdPose = offsetPose(wrapCircuitS(s0 + 100), 0);
  const go1 = await startAndGo(A, [A, B], 2, async (marks) => {
    A.send(stateMsg(1, cdPose));
    await sleep(160);
  });
  const snapAtGo = await waitNew(
    A,
    go1.marks[0],
    (m) => m.t === 'snapshot' && m.ackSeq >= 1,
    'snap at go',
  );
  {
    const ta = tupleOf(snapAtGo, idA);
    check(
      'w22 raw: countdown state is acked but pose/hp/progress stay on the grid; go matches countdown startAt',
      go1.countdown.startAt === go1.go.startAt &&
        go1.go.startAt - Date.now() <= 10 &&
        go1.go.startAt - Date.now() >= -500 &&
        go1.goAt - go1.startSentAt >= RACE_COUNTDOWN_MS - 500 &&
        snapAtGo.ackSeq >= 1 &&
        ta.seq === 0 &&
        near(ta.x, gridA.x, 0.02) &&
        near(ta.z, gridA.z, 0.02) &&
        ta.hp === 100 &&
        ta.lap === 1 &&
        ta.progress === 0,
      fmt({ ap: ta, ack: snapAtGo.ackSeq, startToGoMs: go1.goAt - go1.startSentAt }),
    );
  }

  // ---- car-car report: validation, acceptance, symmetry, cooldown --------
  await sleep(340);
  let mark = A.messages.length;
  B.send(stateMsg(1, poseB0));
  const snapB = await waitNew(A, mark, (m) => m.t === 'snapshot' && tupleOf(m, idB)?.seq === 1, 'B contact pose');
  {
    const tb = tupleOf(snapB, idB);
    const gap = rules.carBodyGap(
      { ...gridA, bodyOffset: specOf('gt').bodyOffset, bodyRadius: specOf('gt').bodyRadius },
      { ...poseB0, bodyOffset: specOf('hatch').bodyOffset, bodyRadius: specOf('hatch').bodyRadius },
    );
    check(
      'w22 raw: adjacent car state accepted; two-circle body gap sits inside report tolerance',
      near(tb.x, r3(poseB0.x), 0.02) &&
        near(tb.z, r3(poseB0.z), 0.02) &&
        gap > 0 &&
        gap <= rules.RACE_ARBITRATION.hitContactToleranceMeters,
      fmt({ tb, gap: +gap.toFixed(3) }),
    );
  }

  mark = A.messages.length;
  A.send(carHitMsg(idA, 10));
  A.send(carHitMsg(idB, 2.5));
  A.send(carHitMsg(idB, 91));
  A.send({ ...wallHitMsg(10, gridA, 3, 0), kind: 'tree' });
  await sleep(180);
  check(
    'w22 raw: self-target, out-of-window car hits and unknown kinds are rejected silently',
    allEventsSince(A, mark).filter((e) => e.type === 'hit' || e.type === 'damage' || e.type === 'wreck').length === 0,
    fmt(allEventsSince(A, mark).map((e) => e.type)),
  );

  const gtDmg = dmgSpec('gt');
  const hatchDmg = dmgSpec('hatch');
  const exp1 = carContactDamage(gtDmg, gridA, hatchDmg, poseB0, 10);
  let hpA = 100;
  let hpB = 90;
  mark = A.messages.length;
  const markB = B.messages.length;
  const tHit1 = Date.now();
  A.send(carHitMsg(idB, 10));
  const hit1 = await waitNew(A, mark, (m) => m.t === 'event' && m.type === 'hit', 'car hit event A->B');
  await waitNew(A, mark, (m) => m.t === 'event' && m.type === 'damage' && m.id === idB, 'damage B');
  await waitNew(A, mark, (m) => m.t === 'event' && m.type === 'damage' && m.id === idA, 'damage A');
  const bHit1 = await waitNew(B, markB, (m) => m.t === 'event' && m.type === 'hit', 'B sees car hit event');
  {
    const evs = allEventsSince(A, mark).filter((e) => ['hit', 'damage', 'wreck', 'respawn'].includes(e.type));
    const hitIdx = evs.findIndex((e) => e.type === 'hit');
    const dIdxB = evs.findIndex((e) => e.type === 'damage' && e.id === idB);
    const dIdxA = evs.findIndex((e) => e.type === 'damage' && e.id === idA);
    const dmgB = evs.find((e) => e.type === 'damage' && e.id === idB);
    const dmgA = evs.find((e) => e.type === 'damage' && e.id === idA);
    hpA -= exp1.attackerHpLoss;
    hpB -= exp1.targetHpLoss;
    const midX = r2((gridA.x + poseB0.x) / 2);
    const midZ = r2((gridA.z + poseB0.z) / 2);
    const dx = poseB0.x - gridA.x;
    const dz = poseB0.z - gridA.z;
    const dist = Math.hypot(dx, dz);
    const snapAfter = await waitNew(
      A,
      mark,
      (m) =>
        m.t === 'snapshot' &&
        near(tupleOf(m, idA)?.hp ?? -1, r1(hpA), 0.11) &&
        near(tupleOf(m, idB)?.hp ?? -1, r1(hpB), 0.11),
      'snapshot hp after hit',
      2500,
    );
    check(
      'w22 raw: accepted car hit emits hit before symmetric server-derived damage (report)',
      hit1.attacker === idA &&
        hit1.target === idB &&
        hit1.kind === 'car' &&
        hit1.source === 'report' &&
        hit1.closingSpeed === 10 &&
        near(hit1.amount, exp1.targetHpLoss, 0.011) &&
        near(hit1.hp, hpB, 0.011) &&
        hit1.targetHp === hit1.hp &&
        near(hit1.attackerDamage, exp1.attackerHpLoss, 0.011) &&
        near(hit1.attackerHp, hpA, 0.011) &&
        near(hit1.nx, dx / dist, 0.002) &&
        near(hit1.nz, dz / dist, 0.002) &&
        near(hit1.pointX, midX, 0.011) &&
        near(hit1.pointZ, midZ, 0.011) &&
        bHit1.attacker === idA &&
        hitIdx === 0 &&
        dIdxB > hitIdx &&
        dIdxA > hitIdx &&
        evs.filter((e) => e.type === 'damage').length === 2 &&
        dmgB.by === idA &&
        dmgB.kind === 'car' &&
        dmgB.maxHp === 90 &&
        near(dmgB.amount, exp1.targetHpLoss, 0.011) &&
        near(dmgB.hp, hpB, 0.011) &&
        near(dmgB.x, midX, 0.011) &&
        near(dmgB.z, midZ, 0.011) &&
        dmgA.by === idB &&
        dmgA.kind === 'car' &&
        dmgA.maxHp === 100 &&
        near(dmgA.amount, exp1.attackerHpLoss, 0.011) &&
        near(dmgA.hp, hpA, 0.011) &&
        near(tupleOf(snapAfter, idA).hp, r1(hpA), 0.11) &&
        near(tupleOf(snapAfter, idB).hp, r1(hpB), 0.11),
      fmt({
        hit1,
        exp1: { a: exp1.attackerHpLoss, b: exp1.targetHpLoss, dirs: [exp1.attackerDirection, exp1.targetDirection] },
        order: evs.map((e) => (e.type === 'damage' ? `damage:${e.id}` : e.type)),
      }),
    );
  }

  // Pair cooldown: immediate reciprocal report rejected.
  {
    const markCd = A.messages.length;
    B.send(carHitMsg(idA, 10));
    await sleep(150);
    check(
      'w22 raw: shared pair cooldown rejects an immediate reciprocal car hit',
      allEventsSince(A, markCd).filter((e) => e.type === 'hit' || e.type === 'damage').length === 0,
      fmt(allEventsSince(A, markCd).map((e) => e.type)),
    );
  }

  // After cooldown: B -> A accepted with swapped mass/damageTaken.
  await sleep(Math.max(0, tHit1 + 380 - Date.now()));
  const exp2 = carContactDamage(hatchDmg, poseB0, gtDmg, gridA, 10);
  let mark2 = A.messages.length;
  const tHit2 = Date.now();
  B.send(carHitMsg(idA, 10));
  const hit2 = await waitNew(A, mark2, (m) => m.t === 'event' && m.type === 'hit', 'reciprocal hit event');
  const dmg2A = await waitNew(A, mark2, (m) => m.t === 'event' && m.type === 'damage' && m.id === idA, 'reciprocal damage A');
  await waitNew(A, mark2, (m) => m.t === 'event' && m.type === 'damage' && m.id === idB, 'reciprocal damage B');
  hpA -= exp2.targetHpLoss;
  hpB -= exp2.attackerHpLoss;
  check(
    'w22 raw: reciprocal car hit after cooldown is accepted with swapped masses/damageTaken',
    hit2.attacker === idB &&
      hit2.target === idA &&
      hit2.source === 'report' &&
      near(hit2.amount, exp2.targetHpLoss, 0.011) &&
      near(hit2.hp, hpA, 0.011) &&
      near(hit2.attackerDamage, exp2.attackerHpLoss, 0.011) &&
      near(hit2.attackerHp, hpB, 0.011) &&
      near(dmg2A.amount, exp2.targetHpLoss, 0.011) &&
      near(dmg2A.hp, hpA, 0.011),
    fmt({ hit2, exp2: { bAtt: exp2.attackerHpLoss, aTgt: exp2.targetHpLoss }, hp: { hpA, hpB } }),
  );

  // ---- overlap scan fallback --------------------------------------------
  await sleep(Math.max(0, tHit2 + 390 - Date.now()));
  const distOv = Math.hypot(poseOv.x - gridA.x, poseOv.z - gridA.z);
  const ux = (poseOv.x - gridA.x) / distOv;
  const uz = (poseOv.z - gridA.z) / distOv;
  const expOv = carContactDamage(gtDmg, gridA, hatchDmg, poseOv, 10);
  const markOv = A.messages.length;
  B.send(stateMsg(2, poseOv, { vx: -ux * 10, vz: -uz * 10 }));
  const hitOv = await waitNew(A, markOv, (m) => m.t === 'event' && m.type === 'hit', 'overlap hit event', 2500);
  const dmgOvA = await waitNew(A, markOv, (m) => m.t === 'event' && m.type === 'damage' && m.id === idA, 'overlap damage A');
  const dmgOvB = await waitNew(A, markOv, (m) => m.t === 'event' && m.type === 'damage' && m.id === idB, 'overlap damage B');
  hpA -= expOv.attackerHpLoss;
  hpB -= expOv.targetHpLoss;
  const tOvHit = Date.now();
  check(
    'w22 raw: interpenetrating approaching cars trigger symmetric overlap-scan contact damage',
    hitOv.attacker === idA &&
      hitOv.target === idB &&
      hitOv.kind === 'car' &&
      hitOv.source === 'overlap' &&
      near(hitOv.closingSpeed, 10, 0.05) &&
      near(hitOv.amount, expOv.targetHpLoss, 0.02) &&
      near(hitOv.attackerDamage, expOv.attackerHpLoss, 0.02) &&
      near(hitOv.hp, hpB, 0.02) &&
      near(hitOv.attackerHp, hpA, 0.02) &&
      near(dmgOvA.amount, expOv.attackerHpLoss, 0.02) &&
      near(dmgOvB.amount, expOv.targetHpLoss, 0.02),
    fmt({ hitOv, expOv: { a: expOv.attackerHpLoss, b: expOv.targetHpLoss }, hp: { hpA, hpB } }),
  );

  // Stationary interpenetration never triggers. Send seq 3 immediately so
  // the approaching seq 2 state is replaced before the 350 ms per-pair
  // cooldown from the overlap hit can expire (otherwise the scan could
  // legitimately re-fire once before seq 3 lands and refresh the cooldown).
  {
    const markStill = A.messages.length;
    B.send(stateMsg(3, poseOv, { vx: 0, vz: 0 }));
    await waitNew(A, markStill, (m) => m.t === 'snapshot' && tupleOf(m, idB)?.seq === 3, 'stationary overlap state');
    await sleep(420);
    check(
      'w22 raw: stationary overlap (closing speed < 3 m/s) never triggers the overlap scan',
      eventsSince(A, markStill, 'hit').length === 0 && eventsSince(A, markStill, 'damage').length === 0,
      fmt(allEventsSince(A, markStill).map((e) => e.type)),
    );
  }

  // ---- one lethal car hit wrecks both -----------------------------------
  await sleep(Math.max(0, tOvHit + 430 - Date.now()));
  const expW = carContactDamage(gtDmg, gridA, hatchDmg, poseOv, 90);
  const markW = A.messages.length;
  const tWreckHit = Date.now();
  A.send(carHitMsg(idB, 90));
  const hitW = await waitNew(A, markW, (m) => m.t === 'event' && m.type === 'hit', 'lethal hit event');
  const wreckA = await waitNew(A, markW, (m) => m.t === 'event' && m.type === 'wreck' && m.id === idA, 'wreck A');
  const wreckB = await waitNew(A, markW, (m) => m.t === 'event' && m.type === 'wreck' && m.id === idB, 'wreck B');
  const snapWreck = await waitNew(
    A,
    markW,
    (m) =>
      m.t === 'snapshot' &&
      ((tupleOf(m, idA)?.flags ?? 0) & CAR_FLAG_WRECKED) !== 0 &&
      ((tupleOf(m, idB)?.flags ?? 0) & CAR_FLAG_WRECKED) !== 0,
    'snapshot wrecked flags',
    2000,
  );
  const allEvW = allEventsSince(A, markW);
  const dmgWA = eventsSince(A, markW, 'damage', idA)[0];
  const dmgWB = eventsSince(A, markW, 'damage', idB)[0];
  const expSW = r2(wrapCircuitS(s0));
  {
    const ta = tupleOf(snapWreck, idA);
    const tb = tupleOf(snapWreck, idB);
    const hitIdx = allEvW.findIndex((e) => e.type === 'hit');
    const dmgIdxA = allEvW.findIndex((e) => e.type === 'damage' && e.id === idA);
    const dmgIdxB = allEvW.findIndex((e) => e.type === 'damage' && e.id === idB);
    check(
      'w22 raw: one lethal car hit wrecks both cars (clamped damage, hit -> damage, cause car, same beat)',
      expW.attackerHpLoss > hpA &&
        expW.targetHpLoss > hpB &&
        hitW.attacker === idA &&
        hitW.target === idB &&
        hitW.closingSpeed === 90 &&
        near(hitW.amount, hpB, 0.011) &&
        near(hitW.attackerDamage, hpA, 0.011) &&
        hitW.hp === 0 &&
        hitW.targetHp === 0 &&
        hitW.attackerHp === 0 &&
        dmgIdxA > hitIdx &&
        dmgIdxB > hitIdx &&
        near(dmgWA.amount, hpA, 0.011) &&
        dmgWA.hp === 0 &&
        near(dmgWB.amount, hpB, 0.011) &&
        dmgWB.hp === 0 &&
        wreckA.hp === 0 &&
        wreckB.hp === 0 &&
        wreckA.cause === 'car' &&
        wreckB.cause === 'car' &&
        wreckA.at === wreckB.at &&
        wreckA.at - tWreckHit >= RACE_RULES.wreckBeatSeconds * 1000 - 150 &&
        wreckA.at - tWreckHit <= RACE_RULES.wreckBeatSeconds * 1000 + 150 &&
        wreckA.name === 'Apex' &&
        wreckB.name === 'Bolt' &&
        near(wreckA.s, expSW, 0.02) &&
        near(wreckB.s, expSW, 0.02) &&
        ta.hp === 0 &&
        tb.hp === 0 &&
        (ta.flags & CAR_FLAG_WRECKED) !== 0 &&
        (tb.flags & CAR_FLAG_WRECKED) !== 0 &&
        (ta.flags & CAR_FLAG_INVULN) === 0 &&
        (tb.flags & CAR_FLAG_INVULN) === 0 &&
        ta.vx === 0 &&
        ta.vz === 0 &&
        ta.seq === 0 &&
        near(ta.x, gridA.x, 0.02) &&
        near(ta.z, gridA.z, 0.02),
      fmt({
        hitW,
        wreckA,
        wreckB,
        ta: { flags: ta.flags, hp: ta.hp, seq: ta.seq },
        tb: { flags: tb.flags, hp: tb.hp },
        hp: { hpA, hpB },
        beatMs: wreckA.at - tWreckHit,
      }),
    );
  }

  // State during wreck beat: acked, pose frozen.
  {
    const markHold = A.messages.length;
    const holdSeq = 3;
    A.send(stateMsg(holdSeq, offsetPose(wrapCircuitS(s0 + 40), 0)));
    const snapHold = await waitNew(A, markHold, (m) => m.t === 'snapshot' && m.ackSeq >= holdSeq, 'wreck hold ack');
    const taHold = tupleOf(snapHold, idA);
    check(
      'w22 raw: state sent during the wreck beat is acked but pose/seq stay frozen',
      taHold.seq === 0 && near(taHold.x, gridA.x, 0.02) && near(taHold.z, gridA.z, 0.02) && snapHold.ackSeq >= holdSeq,
      fmt({ seq: taHold.seq, ack: snapHold.ackSeq, x: taHold.x, z: taHold.z }),
    );
  }

  // ---- respawn after the 1.6 s beat -------------------------------------
  {
    const markResp = A.messages.length;
    const respA = await waitNew(A, markResp, (m) => m.t === 'respawn' && m.id === idA, 'respawn A', 3000);
    const respAt = Date.now();
    const respB = await waitNew(A, markResp, (m) => m.t === 'respawn' && m.id === idB, 'respawn B', 1500);
    const evRespA = await waitNew(A, markResp, (m) => m.t === 'event' && m.type === 'respawn' && m.id === idA, 'event respawn A');
    const evRespB = await waitNew(A, markResp, (m) => m.t === 'event' && m.type === 'respawn' && m.id === idB, 'event respawn B');
    const expRespA = selectRespawnPose(expSW, []);
    const expRespB = selectRespawnPose(expSW, [{ s: expRespA.s, lateral: expRespA.lateral }]);
    const poseRespA = offsetPose(respA.s, respA.lateral);
    const poseRespB = offsetPose(respB.s, respB.lateral);
    check(
      'w22 raw: auto-respawn ~14 m upstream at 60% HP with 1.5 s invulnerability (free lane)',
      respAt - tWreckHit >= 1500 &&
        respAt - tWreckHit <= 2500 &&
        respA.hp === 60 &&
        respB.hp === 54 &&
        respA.y === CIRCUIT_ASPHALT_ELEVATION &&
        respB.y === CIRCUIT_ASPHALT_ELEVATION &&
        respB.y === 0.06 &&
        near(respA.s, expRespA.s, 0.01) &&
        near(respB.s, expRespB.s, 0.01) &&
        near(respA.s, wrapCircuitS(s0 - 14), 0.02) &&
        respA.lateral === expRespA.lateral &&
        respB.lateral === expRespB.lateral &&
        near(respA.x, r3(poseRespA.x), 0.01) &&
        near(respA.z, r3(poseRespA.z), 0.01) &&
        near(respA.yaw, poseRespA.yaw, 0.001) &&
        near(respB.x, r3(poseRespB.x), 0.01) &&
        near(respB.z, r3(poseRespB.z), 0.01) &&
        near(respB.yaw, poseRespB.yaw, 0.001) &&
        respA.invulnUntil - respAt >= 1300 &&
        respA.invulnUntil - respAt <= 1550 &&
        evRespA.hp === 60 &&
        evRespB.hp === 54 &&
        evRespA.lateral === respA.lateral &&
        evRespB.lateral === respB.lateral &&
        near(evRespA.x, respA.x, 0.011) &&
        near(evRespA.invulnUntil, respA.invulnUntil, 1) &&
        /* `at` is the server tick time when the beat elapsed: on/after the
           scheduled wreck beat (`wreckA.at` = wreckedAt + beat) within a tick. */
        evRespA.at >= wreckA.at &&
        evRespA.at - wreckA.at <= 150 &&
        evRespB.at === evRespA.at,
      fmt({ respA, respB, expRespA, expRespB, respDelayMs: respAt - tWreckHit, invulnMs: respA.invulnUntil - respAt }),
    );

    const snapResp = await waitNew(
      A,
      markResp,
      (m) => m.t === 'snapshot' && ((tupleOf(m, idA)?.flags ?? 0) & CAR_FLAG_INVULN) !== 0,
      'snapshot invuln flags',
      1500,
    );
    const taR = tupleOf(snapResp, idA);
    const tbR = tupleOf(snapResp, idB);
    check(
      'w22 raw: respawn snapshot shows y 0.06, restored HP, INVULN flag, no WRECKED flag, progress not advanced',
      taR.hp === 60 &&
        tbR.hp === 54 &&
        taR.y === 0.06 &&
        tbR.y === 0.06 &&
        (taR.flags & CAR_FLAG_INVULN) !== 0 &&
        (tbR.flags & CAR_FLAG_INVULN) !== 0 &&
        (taR.flags & CAR_FLAG_WRECKED) === 0 &&
        (tbR.flags & CAR_FLAG_WRECKED) === 0 &&
        near(taR.x, respA.x, 0.02) &&
        near(taR.z, respA.z, 0.02) &&
        taR.lap === 1 &&
        taR.sector === expRespA.sector &&
        taR.progress === 0,
      fmt({ taR, tbR }),
    );

    // B acks; A withholds to observe exactly one resend; invuln blocks a hit.
    B.send({ t: 'respawnAck' });
    const markInv = A.messages.length;
    const invHit = wallHitMsg(20, poseRespA, 3, 0);
    A.send(invHit);
    await sleep(140);
    const blockedByInvuln = eventsSince(A, markInv, 'damage').length === 0;
    const respA2 = await waitNew(A, markInv, (m) => m.t === 'respawn' && m.id === idA, 'respawn resend to A', 1500);
    const resendGapMs = Date.now() - respAt;
    const respBTotal = respawnMsgs(A, markResp, idB).length;
    const respATotal = respawnMsgs(A, markResp, idA).length;
    check(
      'w22 raw: un-acked respawn is resent to the owner only; invulnerability blocks wall hit reports',
      blockedByInvuln &&
        respA2.x === respA.x &&
        respA2.z === respA.z &&
        respA2.hp === 60 &&
        respA2.invulnUntil === respA.invulnUntil &&
        resendGapMs >= 450 &&
        resendGapMs <= 1050 &&
        respBTotal === 1 &&
        respATotal === 2,
      fmt({ blockedByInvuln, resendGapMs, respBTotal, respATotal }),
    );

    // A acks: resends stop; invuln window expires and flags clear.
    const markAck = A.messages.length;
    A.send({ t: 'respawnAck' });
    await sleep(980);
    const snapExp = lastSnap(A, markAck);
    const taE = tupleOf(snapExp, idA);
    const tbE = tupleOf(snapExp, idB);
    check(
      'w22 raw: respawnAck stops reliable resends and INVULN flags clear after 1.5 s',
      respawnMsgs(A, markAck, idA).length === 0 &&
        respawnMsgs(A, markAck, idB).length === 0 &&
        Date.now() - respAt >= 1500 &&
        (taE.flags & (CAR_FLAG_INVULN | CAR_FLAG_WRECKED)) === 0 &&
        (tbE.flags & (CAR_FLAG_INVULN | CAR_FLAG_WRECKED)) === 0 &&
        taE.hp === 60 &&
        tbE.hp === 54,
      fmt({ sinceRespawnMs: Date.now() - respAt, flags: [taE.flags, tbE.flags] }),
    );

    // Post-respawn state accepted from the respawn pose; flags masked.
    const markPs = A.messages.length;
    A.send(stateMsg(4, poseRespA, { flags: 63 }));
    const snapPs = await waitNew(A, markPs, (m) => m.t === 'snapshot' && tupleOf(m, idA)?.seq === 4, 'post-respawn state');
    const taPs = tupleOf(snapPs, idA);
    check(
      'w22 raw: state after respawn is accepted from the respawn pose; server masks client flags',
      taPs.flags === (63 & CLIENT_FLAGS) &&
        taPs.flags === 14 &&
        near(taPs.x, poseRespA.x, 0.02) &&
        near(taPs.z, poseRespA.z, 0.02) &&
        taPs.hp === 60 &&
        taPs.lap === 1,
      fmt({ taPs }),
    );

    // Submitted velocity is clamped to the per-vehicle plausible cap.
    const maxGt = maxPlausibleSpeedMs(specOf('gt').boostSpeedKph);
    const markV = A.messages.length;
    A.send(stateMsg(5, poseRespA, { vx: 0, vz: 200 }));
    const snapV = await waitNew(A, markV, (m) => m.t === 'snapshot' && tupleOf(m, idA)?.seq === 5, 'velocity clamp snapshot');
    const taV = tupleOf(snapV, idA);
    check(
      'w22 raw: submitted velocity magnitude is clamped to maxPlausibleSpeedMs (gt 61.58 m/s)',
      near(maxGt, 61.5833, 0.001) && taV.vx === 0 && near(taV.vz, r2(maxGt), 0.02),
      fmt({ vx: taV.vx, vz: taV.vz, maxGt }),
    );

    // Wall hit validation rejections.
    const markRej = A.messages.length;
    A.send(wallHitMsg(1.5, poseRespA, 3, 0));
    A.send(wallHitMsg(50, poseRespA, 3, 0));
    A.send(wallHitMsg(10, poseRespA, 10, 0));
    A.send(carHitMsg(idB, 10)); // far target: gap > 2.5 m (5.2 m apart laterally)
    await sleep(180);
    check(
      'w22 raw: invalid wall/car hit reports are rejected (speed window, 7 m point radius, far target)',
      allEventsSince(A, markRej).filter((e) => e.type === 'damage' || e.type === 'hit' || e.type === 'wreck').length === 0,
      fmt(allEventsSince(A, markRej).map((e) => e.type)),
    );

    // Wall damage: direction factors, closing speed, point echo, no hit event.
    let hpWall = 60;
    const wallStep = async (closing, fwd, right, expectedLoss, label) => {
      const markW2 = A.messages.length;
      const msg = wallHitMsg(closing, poseRespA, fwd, right);
      A.send(msg);
      const dmg = await waitNew(A, markW2, (m) => m.t === 'event' && m.type === 'damage' && m.id === idA, `wall damage ${label}`, 2500);
      const before = hpWall;
      hpWall = r3(Math.max(0, before - expectedLoss));
      return {
        ok:
          dmg.kind === 'wall' &&
          dmg.by === null &&
          dmg.maxHp === 100 &&
          dmg.closingSpeed === closing &&
          near(dmg.amount, Math.min(expectedLoss, before), 0.011) &&
          near(dmg.hp, hpWall, 0.011) &&
          near(dmg.hp, before - dmg.amount, 0.002) &&
          near(dmg.x, msg.pointX, 0.011) &&
          near(dmg.z, msg.pointZ, 0.011) &&
          eventsSince(A, markW2, 'hit').length === 0,
        dmg,
      };
    };

    const wFront = await wallStep(12, 3, 0, WALL_LIT.front12, 'front');
    const markCd = A.messages.length;
    A.send(wallHitMsg(12, poseRespA, 3, 0));
    await sleep(140);
    const cooldownBlocked = eventsSince(A, markCd, 'damage').length === 0;
    await sleep(200);
    const wSide = await wallStep(10, 0, 3, WALL_LIT.side10, 'side');
    await sleep(330);
    const wRear = await wallStep(10, -3, 0, WALL_LIT.rear10, 'rear');
    await sleep(330);
    const markSlow = A.messages.length;
    A.send(wallHitMsg(2.5, poseRespA, 3, 0));
    await sleep(140);
    const slowNoDamage = eventsSince(A, markSlow, 'damage').length === 0;
    await sleep(200);
    const wCorner = await wallStep(15, 2, 2, WALL_LIT.corner15, 'front-corner');
    check(
      'w22 raw: wall damage matches 0.29*v^1.5*dirFactor (front/side/rear/corner) with a 300 ms cooldown',
      wFront.ok &&
        wSide.ok &&
        wRear.ok &&
        wCorner.ok &&
        cooldownBlocked &&
        slowNoDamage &&
        near(hpWall, 11.071, 0.01),
      fmt({
        amounts: [wFront.dmg.amount, wSide.dmg.amount, wRear.dmg.amount, wCorner.dmg.amount],
        lit: WALL_LIT,
        cooldownBlocked,
        slowNoDamage,
        hpWall,
      }),
    );

    // Lethal wall hit -> wreck cause wall -> respawn 14 m upstream at 60 HP.
    await sleep(330);
    const sRespA = wrapCircuitS(respA.s);
    const markWw = A.messages.length;
    const remaining = hpWall;
    const tWallLethal = Date.now();
    A.send(wallHitMsg(44, poseRespA, 3, 0));
    const dmgLethal = await waitNew(A, markWw, (m) => m.t === 'event' && m.type === 'damage' && m.id === idA, 'lethal wall damage', 2500);
    const wreckWall = await waitNew(A, markWw, (m) => m.t === 'event' && m.type === 'wreck' && m.id === idA, 'wall wreck event', 2500);
    const respWall = await waitNew(A, markWw, (m) => m.t === 'respawn' && m.id === idA, 'wall respawn', 3500);
    const respWallAt = Date.now();
    const expRespWall = selectRespawnPose(sRespA, [{ s: respB.s, lateral: respB.lateral }]);
    const poseRespWall = offsetPose(respWall.s, respWall.lateral);
    check(
      'w22 raw: lethal wall hit clamps damage, wrecks with cause wall and respawns 14 m upstream at 60 HP',
      near(dmgLethal.amount, remaining, 0.011) &&
        dmgLethal.hp === 0 &&
        dmgLethal.kind === 'wall' &&
        dmgLethal.by === null &&
        wreckWall.cause === 'wall' &&
        wreckWall.hp === 0 &&
        wreckWall.name === 'Apex' &&
        near(wreckWall.s, sRespA, 0.02) &&
        respWall.hp === 60 &&
        near(respWall.s, expRespWall.s, 0.02) &&
        near(respWall.s, wrapCircuitS(sRespA - 14), 0.02) &&
        respWall.lateral === expRespWall.lateral &&
        respWall.y === 0.06 &&
        near(respWall.yaw, poseRespWall.yaw, 0.001) &&
        near(respWall.x, poseRespWall.x, 0.011) &&
        near(respWall.z, poseRespWall.z, 0.011) &&
        /* `wreckWall.at` is the scheduled respawn time (wreck + 1.6 s beat);
           the respawn arrives on the first server tick at/after it. */
        wreckWall.at - tWallLethal >= RACE_RULES.wreckBeatSeconds * 1000 - 150 &&
        wreckWall.at - tWallLethal <= RACE_RULES.wreckBeatSeconds * 1000 + 150 &&
        respWallAt >= wreckWall.at &&
        respWallAt - wreckWall.at <= 200,
      fmt({ dmgLethal, wreckWall, respWall, expRespWall, sRespA, beatMs: wreckWall.at - tWallLethal, tickMs: respWallAt - wreckWall.at }),
    );
  }

  // Clean up room A seats.
  for (const c of [A, B]) {
    if (!c.closed && c.ws && c.ws.readyState === 1) c.send({ t: 'leave' });
  }
  await sleep(150);

  // ======================================================================
  // Room W22BB: lobby authority, wrong-way events, reconnect position
  // resync, host returnLobby reset + countdown abort.
  // ======================================================================
  const ROOM_B = 'W22BB';
  const h = await join('W22-H', ROOM_B, { name: 'Hank', vehicle: 'gt', paint: 0xc4121f });
  const g = await join('W22-G', ROOM_B, { name: 'Gina', vehicle: 'hatch', paint: 0xd9dde2 });
  await waitNew(h.c, 0, (m) => m.t === 'lobby' && m.roster?.length === 2, 'H lobby 2');
  const H = h.c;
  let G = g.c;
  const idH = h.welcome.playerId;
  const idG = g.welcome.playerId;
  const gToken = g.welcome.token;

  let markG = G.messages.length;
  G.send({ t: 'start', laps: 2 });
  const errStart = await waitNew(G, markG, (m) => m.t === 'error', 'guest start error');
  G.send({ t: 'returnLobby' });
  const errReturn = await waitNew(G, markG, (m) => m.t === 'error' && m.code === 'not_host', 'guest returnLobby error');
  check(
    'w22 raw: non-host start and returnLobby are rejected with not_host',
    errStart.code === 'not_host' && errReturn.code === 'not_host',
    fmt({ start: errStart.code, returnLobby: errReturn.code }),
  );

  let markH = H.messages.length;
  H.send({ t: 'lobby', ready: false, vehicle: 'gt', paint: 0xc4121f, laps: 2 });
  const lobLaps = await waitNew(G, markG, (m) => m.t === 'lobby' && m.config?.laps === 2, 'G sees laps 2');
  const markG2 = G.messages.length;
  G.send({ t: 'lobby', ready: true, vehicle: 'hatch', paint: 0xd9dde2 });
  const lobReady = await waitNew(
    H,
    markH,
    (m) => m.t === 'lobby' && m.roster?.some((p) => p.id === idG && p.ready === true),
    'H sees G ready',
  );
  check(
    'w22 raw: host lobby message owns lap count; guest ready/vehicle updates broadcast',
    lobLaps.config.laps === 2 &&
      markG2 > 0 &&
      lobReady.config.laps === 2 &&
      lobReady.roster.find((p) => p.id === idG)?.ready === true &&
      lobReady.roster.find((p) => p.id === idG)?.vehicle === 'hatch' &&
      lobReady.roster.find((p) => p.id === idH)?.host === true,
    fmt({ laps: lobLaps.config.laps, guest: lobReady.roster.find((p) => p.id === idG) }),
  );

  // Start; both cross the start line (G 20 m, H 12 m).
  const go2 = await startAndGo(H, [H, G], 2);
  await sleep(340);
  const s1 = CIRCUIT_GRID_SLOTS[1].s;
  const poseG = offsetPose(wrapCircuitS(s1 + 20), 2.6);
  const poseH = offsetPose(wrapCircuitS(s0 + 12), -2.6);
  markG = G.messages.length;
  G.send(stateMsg(1, poseG));
  H.send(stateMsg(1, poseH));
  const snapStart = await waitNew(
    G,
    markG,
    (m) =>
      m.t === 'snapshot' &&
      tupleOf(m, idG)?.seq === 1 &&
      tupleOf(m, idH)?.seq === 1 &&
      (tupleOf(m, idG)?.progress ?? 0) > 19 &&
      (tupleOf(m, idH)?.progress ?? 0) > 11,
    'start-line crossing snapshot',
    3000,
  );
  {
    const tg = tupleOf(snapStart, idG);
    const th = tupleOf(snapStart, idH);
    check(
      'w22 raw: crossing the start line after GO starts lap 1 with net distance',
      tg.lap === 1 &&
        th.lap === 1 &&
        tg.sector === 0 &&
        th.sector === 0 &&
        near(tg.progress, 20, 0.15) &&
        near(th.progress, 12, 0.15),
      fmt({ g: { lap: tg.lap, sector: tg.sector, progress: tg.progress }, h: { lap: th.lap, sector: th.sector, progress: th.progress } }),
    );
  }

  // Wrong-way: face against the tangent for >= 1.2 s, then recover.
  const tWwSend = Date.now();
  H.send(stateMsg(2, { ...poseH, yaw: poseH.yaw + Math.PI }));
  const wwOn = await waitNew(
    G,
    markG,
    (m) => m.t === 'event' && m.type === 'wrongWay' && m.id === idH && m.wrongWay === true,
    'wrongWay true',
    2600,
  );
  const wwElapsed = Date.now() - tWwSend;
  H.send(stateMsg(3, poseH));
  const wwOff = await waitNew(
    G,
    markG,
    (m) => m.t === 'event' && m.type === 'wrongWay' && m.id === idH && m.wrongWay === false,
    'wrongWay false',
    1200,
  );
  check(
    'w22 raw: wrongWay toggles true after 1.2 s against the tangent and clears on recovery',
    wwOn.wrongWay === true &&
      wwOff.wrongWay === false &&
      near(wwOn.s, wrapCircuitS(s0 + 12), 0.2) &&
      wwElapsed >= 1180 &&
      wwElapsed <= 2400,
    fmt({ wwOn, wwOff, wwElapsed }),
  );

  // Reconnect mid-race: token reconnect gets go + position-resync respawn.
  const g1LastHp = 90;
  markH = H.messages.length;
  G.close();
  await waitNew(H, markH, (m) => m.t === 'lobby' && m.roster?.some((p) => p.id === idG && p.connected === false), 'G offline roster');
  G = createClient('W22-G2');
  await G.connect(`${wsBase}ws?room=${ROOM_B}`);
  G.send({ t: 'hello', v: 1, name: 'Gina', vehicle: 'hatch', paint: 0xd9dde2, token: gToken });
  const welcomeG2 = await waitNew(G, 0, (m) => m.t === 'welcome', 'G2 welcome');
  const goG2 = await waitNew(G, 0, (m) => m.t === 'go', 'G2 go');
  const resync = await waitNew(G, 0, (m) => m.t === 'respawn' && m.id === idG, 'G2 position resync', 3000);
  await sleep(140);
  const g2Events = allEventsSince(G, 0);
  const markGState = G.messages.length;
  G.send(stateMsg(1, poseG, { flags: 2 }));
  const snapG2 = await waitNew(
    G,
    markGState,
    (m) => m.t === 'snapshot' && m.ackSeq >= 1 && tupleOf(m, idG)?.seq === 1,
    'G2 state accepted',
    2500,
  );
  const tg2 = tupleOf(snapG2, idG);
  check(
    'w22 raw: token reconnect mid-race gets welcome, go and a respawn-shaped position resync (seq window reopened)',
    welcomeG2.playerId === idG &&
      welcomeG2.token === gToken &&
      goG2.startAt === go2.go.startAt &&
      resync.id === idG &&
      resync.hp === g1LastHp &&
      resync.invulnUntil === 0 &&
      resync.y === 0.06 &&
      near(resync.s, wrapCircuitS(s1 + 20), 0.05) &&
      near(resync.lateral, 2.6, 0.05) &&
      near(resync.x, r3(poseG.x), 0.01) &&
      near(resync.z, r3(poseG.z), 0.01) &&
      g2Events.filter((e) => e.type === 'respawn' || e.type === 'wreck').length === 0 &&
      tg2.seq === 1 &&
      tg2.flags === 2 &&
      near(tg2.progress, 20, 0.2),
    fmt({ resync, events: g2Events.map((e) => e.type), tg2: { seq: tg2.seq, flags: tg2.flags, progress: tg2.progress } }),
  );

  // Host returnLobby mid-race resets the room.
  const markG3 = G.messages.length;
  H.send({ t: 'returnLobby' });
  const lobReset = await waitNew(
    G,
    markG3,
    (m) => m.t === 'lobby' && m.roster?.every((p) => p.status === 'lobby' && p.ready === false),
    'lobby reset broadcast',
    3000,
  );
  const snapReset = await waitNew(
    G,
    markG3,
    (m) =>
      m.t === 'snapshot' &&
      tupleOf(m, idH)?.progress === 0 &&
      tupleOf(m, idG)?.progress === 0 &&
      tupleOf(m, idH)?.hp === 100 &&
      tupleOf(m, idG)?.hp === 90,
    'snapshot reset',
    3000,
  );
  {
    const th = tupleOf(snapReset, idH);
    const tg = tupleOf(snapReset, idG);
    check(
      'w22 raw: host returnLobby resets room to lobby (statuses, ready, HP, grid poses, lap/progress)',
      lobReset.config.laps === 2 &&
        lobReset.roster.length === 2 &&
        lobReset.roster.find((p) => p.id === idH)?.host === true &&
        lobReset.roster.find((p) => p.id === idH)?.status === 'lobby' &&
        lobReset.roster.find((p) => p.id === idG)?.status === 'lobby' &&
        lobReset.roster.find((p) => p.id === idG)?.ready === false &&
        th.seq === 0 &&
        tg.seq === 0 &&
        th.hp === 100 &&
        tg.hp === 90 &&
        th.flags === 0 &&
        tg.flags === 0 &&
        th.lap === 1 &&
        tg.lap === 1 &&
        th.progress === 0 &&
        tg.progress === 0 &&
        near(th.x, CIRCUIT_GRID_SLOTS[0].x, 0.02) &&
        near(tg.x, CIRCUIT_GRID_SLOTS[1].x, 0.02) &&
        near(th.z, CIRCUIT_GRID_SLOTS[0].z, 0.02),
      fmt({ roster: lobReset.roster, th, tg }),
    );
  }

  // Rematch start works; returnLobby aborts countdown before GO.
  markG = G.messages.length;
  H.send({ t: 'start', laps: 2 });
  const cdRematch = await waitNew(G, markG, (m) => m.t === 'countdown', 'rematch countdown', 2500);
  const cdRemaining = cdRematch.startAt - Date.now();
  const markAbort = G.messages.length;
  H.send({ t: 'returnLobby' });
  const lobAbort = await waitNew(
    G,
    markAbort,
    (m) => m.t === 'lobby' && m.roster?.every((p) => p.status === 'lobby' && p.ready === false),
    'countdown abort lobby',
    2500,
  );
  check(
    'w22 raw: rematch start re-enters countdown and returnLobby aborts countdown back to lobby',
    cdRemaining >= RACE_COUNTDOWN_MS - 600 &&
      cdRemaining <= RACE_COUNTDOWN_MS + 100 &&
      lobAbort.roster.every((p) => p.status === 'lobby'),
    fmt({ cdRemaining, roster: lobAbort.roster.map((p) => `${p.name}:${p.status}`) }),
  );

  // ======================================================================
  // Room W22FF: finish order → results → reconnect into results → rematch.
  // Two `muscle` cars (highest plausible speed → fastest legal pose-budget
  // refill) walk the full 2-lap circuit in 30 m steps paced to that refill;
  // Fin (grid slot 0) finishes before Gale (slot 1).
  // ======================================================================
  const ROOM_F = 'W22FF';
  const F1 = await join('W22-Fin', ROOM_F, { name: 'Fin', vehicle: 'muscle', paint: 0xc4121f });
  const F2 = await join('W22-Gale', ROOM_F, { name: 'Gale', vehicle: 'muscle', paint: 0xd9dde2 });
  const idF1 = F1.welcome.playerId;
  const idF2 = F2.welcome.playerId;
  const tokenF2 = F2.welcome.token;
  await Promise.all([
    waitNew(F1.c, 0, (m) => m.t === 'lobby' && m.roster?.length === 2, 'F1 lobby 2'),
    waitNew(F2.c, 0, (m) => m.t === 'lobby' && m.roster?.length === 2, 'F2 lobby 2'),
  ]);
  await startAndGo(F1.c, [F1.c, F2.c], 2);

  async function driveTwoLaps(player, id, slotIndex, stepMs) {
    const c = player.c;
    const STEP = 30;
    let s = CIRCUIT_GRID_SLOTS[slotIndex].s;
    let seq = 1;
    let steps = 0;
    let rejected = 0;
    const finishMark = c.messages.length;
    const finishEvent = () =>
      c.messages.slice(finishMark).find((m) => m.t === 'event' && m.type === 'finish' && m.id === id) ?? null;
    for (let guard = 0; guard < 700 && !finishEvent(); guard++) {
      const target = wrapCircuitS(s + STEP);
      const mySeq = seq++;
      const mark = c.messages.length;
      const sentAt = Date.now();
      c.send(stateMsg(mySeq, offsetPose(target, 0)));
      const snap = await waitNew(
        c,
        mark,
        (m) => m.t === 'snapshot' && m.ackSeq >= mySeq,
        `finish-drive ack ${mySeq}`,
        2500,
      ).catch(() => null);
      if (snap && tupleOf(snap, id)?.seq === mySeq) {
        s = target;
        steps++;
        const wait = stepMs - (Date.now() - sentAt);
        if (wait > 0) await sleep(wait);
      } else {
        rejected++;
        await sleep(35);
      }
    }
    const fin = finishEvent();
    if (!fin) throw new Error(`${c.label} never finished (steps=${steps}, rejected=${rejected})`);
    return { fin, steps, rejected };
  }

  const [finRun1, finRun2] = await Promise.all([
    driveTwoLaps(F1, idF1, 0, 280),
    driveTwoLaps(F2, idF2, 1, 300),
  ]);
  const f1RaceEnd = await waitNew(F1.c, 0, (m) => m.t === 'event' && m.type === 'raceEnd', 'F1 raceEnd', 5000);
  const f1Results = await waitNew(F1.c, 0, (m) => m.t === 'results', 'F1 results', 5000);
  const f1Finish = finRun1.fin;
  const f2Finish = finRun2.fin;
  const f1Standings = f1RaceEnd.standings ?? [];
  check(
    'w22 raw: first finisher takes P1 on lap 2, second finisher takes P2 (legal 2-lap drive)',
    f1Finish.position === 1 &&
      f2Finish.position === 2 &&
      f1Finish.lap === 2 &&
      f2Finish.lap === 2 &&
      f1Finish.id === idF1 &&
      f2Finish.id === idF2 &&
      f1Finish.timeMs > 0 &&
      f2Finish.timeMs > f1Finish.timeMs &&
      f1Finish.bestLapMs > 0 &&
      f2Finish.bestLapMs > 0 &&
      finRun1.rejected <= 8 &&
      finRun2.rejected <= 8,
    fmt({
      f1: { ...f1Finish },
      f2: { ...f2Finish },
      steps: [finRun1.steps, finRun2.steps],
      rejected: [finRun1.rejected, finRun2.rejected],
    }),
  );

  check(
    'w22 raw: allFinished raceEnd + results carry ordered standings with matching times and best laps',
    f1RaceEnd.reason === 'allFinished' &&
      f1Standings.length === 2 &&
      f1Standings[0].id === idF1 &&
      f1Standings[0].position === 1 &&
      f1Standings[0].status === 'finished' &&
      f1Standings[0].name === 'Fin' &&
      f1Standings[0].vehicle === 'muscle' &&
      f1Standings[0].timeMs === f1Finish.timeMs &&
      f1Standings[0].bestLapMs === f1Finish.bestLapMs &&
      f1Standings[1].id === idF2 &&
      f1Standings[1].position === 2 &&
      f1Standings[1].status === 'finished' &&
      f1Standings[1].timeMs === f2Finish.timeMs &&
      f1Standings[1].bestLapMs === f2Finish.bestLapMs &&
      JSON.stringify(f1Results.standings) === JSON.stringify(f1Standings),
    fmt({ reason: f1RaceEnd.reason, standings: f1Standings }),
  );

  // Reconnect into results: seat kept, standings replayed, no respawn resync.
  const markF1Offline = F1.c.messages.length;
  F2.c.close();
  await waitNew(
    F1.c,
    markF1Offline,
    (m) => m.t === 'lobby' && m.roster?.some((p) => p.id === idF2 && p.connected === false),
    'F2 offline roster in results',
    3000,
  );
  const F2b = createClient('W22-Gale2');
  await F2b.connect(`${wsBase}ws?room=${ROOM_F}`);
  F2b.send({ t: 'hello', v: 1, name: 'Gale', vehicle: 'muscle', paint: 0xd9dde2, token: tokenF2 });
  const f2Welcome = await waitNew(F2b, 0, (m) => m.t === 'welcome', 'F2b welcome');
  const f2Results = await waitNew(F2b, 0, (m) => m.t === 'results', 'F2b results');
  const f2Roster = await waitNew(F2b, 0, (m) => m.t === 'lobby' && m.roster?.length === 2, 'F2b lobby');
  check(
    'w22 raw: reconnect into results replays the standings and keeps the finished seat',
    f2Welcome.playerId === idF2 &&
      JSON.stringify(f2Results.standings) === JSON.stringify(f1Standings) &&
      f2Roster.roster.find((p) => p.id === idF2)?.status === 'finished' &&
      f2Roster.roster.find((p) => p.id === idF2)?.connected === true &&
      f2Roster.roster.find((p) => p.id === idF1)?.host === true &&
      !F2b.messages.some((m) => m.t === 'respawn'),
    fmt({ playerId: f2Welcome.playerId, roster: f2Roster.roster.map((p) => `${p.name}:${p.status}:${p.connected}`) }),
  );

  // Host returnLobby from results, then rematch start broadcasts one countdown.
  const markF1Lobby = F1.c.messages.length;
  const markF2bLobby = F2b.messages.length;
  F1.c.send({ t: 'returnLobby' });
  const lobFromResults1 = await waitNew(
    F1.c,
    markF1Lobby,
    (m) => m.t === 'lobby' && m.roster?.every((p) => p.status === 'lobby'),
    'F1 lobby from results',
    3000,
  );
  const lobFromResults2 = await waitNew(
    F2b,
    markF2bLobby,
    (m) => m.t === 'lobby' && m.roster?.every((p) => p.status === 'lobby'),
    'F2b lobby from results',
    3000,
  );
  const cdMark1 = F1.c.messages.length;
  const cdMark2 = F2b.messages.length;
  F1.c.send({ t: 'start', laps: 2 });
  const cdF1 = await waitNew(F1.c, cdMark1, (m) => m.t === 'countdown', 'F1 rematch countdown', 3000);
  const cdF2b = await waitNew(F2b, cdMark2, (m) => m.t === 'countdown', 'F2b rematch countdown', 3000);
  check(
    'w22 raw: host returnLobby from results resets both racers; rematch start re-enters countdown',
    lobFromResults1.roster.every((p) => p.status === 'lobby' && p.ready === false) &&
      lobFromResults2.roster.every((p) => p.status === 'lobby' && p.ready === false) &&
      cdF1.startAt === cdF2b.startAt &&
      cdF1.startAt - Date.now() > 2000 &&
      cdF1.startAt - Date.now() <= RACE_COUNTDOWN_MS + 100,
    fmt({ roster: lobFromResults1.roster.map((p) => `${p.name}:${p.status}`), countdownIn: cdF1.startAt - Date.now() }),
  );

  // ======================================================================
  // Room V09HW: Endless Highway multiplayer sprint. Host-owned track +
  // distance config (guest ignored, laps forced 1, distance snapped), grid
  // at negative s on the canonical highway, legal 3 km sprint finish →
  // results → return to lobby keeps the highway config.
  // ======================================================================
  const ROOM_H = 'HWY99';
  const HW_DIST = 3000;
  const H1 = await join('V09-SprintAce', ROOM_H, { name: 'SprintAce', vehicle: 'muscle', paint: 0xc4121f });
  const H2 = await join('V09-SprintBolt', ROOM_H, { name: 'SprintBolt', vehicle: 'muscle', paint: 0xd9dde2 });
  const idH1 = H1.welcome.playerId;
  const idH2 = H2.welcome.playerId;
  const h1Lobby2 = await waitNew(
    H1.c,
    0,
    (m) => m.t === 'lobby' && m.roster?.length === 2,
    'H1 lobby 2',
  );
  await waitNew(H2.c, 0, (m) => m.t === 'lobby' && m.roster?.length === 2, 'H2 lobby 2');
  check(
    'v09 raw: new rooms still default to the Horizon Ring 3-lap lobby config',
    h1Lobby2.config?.track === 'ring' &&
      h1Lobby2.config?.laps === 3 &&
      h1Lobby2.config?.distanceM === 0,
    fmt(h1Lobby2.config),
  );

  // Guest lobby updates cannot change the room config; only marks itself ready.
  let markHg = H2.c.messages.length;
  let markHh = H1.c.messages.length;
  H2.c.send({
    t: 'lobby',
    ready: true,
    vehicle: 'muscle',
    paint: 0xd9dde2,
    laps: 5,
    track: 'highway',
    distanceM: 5000,
  });
  const guestIgnored = await waitNew(
    H2.c,
    markHg,
    (m) => m.t === 'lobby' && m.roster?.find((p) => p.id === idH2)?.ready === true,
    'H2 ready lobby',
  );
  const hostSawGuest = await waitNew(
    H1.c,
    markHh,
    (m) => m.t === 'lobby' && m.roster?.find((p) => p.id === idH2)?.ready === true,
    'H1 saw guest ready',
  );
  check(
    'v09 raw: guest lobby updates cannot change track, distance or laps',
    guestIgnored.config?.track === 'ring' &&
      guestIgnored.config?.laps === 3 &&
      guestIgnored.config?.distanceM === 0 &&
      hostSawGuest.config?.track === 'ring' &&
      hostSawGuest.config?.laps === 3 &&
      hostSawGuest.config?.distanceM === 0,
    fmt({ guest: guestIgnored.config, host: hostSawGuest.config }),
  );

  // Host selects highway: laps coerce to 1 and a bogus distance snaps to 3 km.
  markHh = H1.c.messages.length;
  markHg = H2.c.messages.length;
  H1.c.send({
    t: 'lobby',
    ready: false,
    vehicle: 'muscle',
    paint: 0xc4121f,
    laps: 5,
    track: 'highway',
    distanceM: 1234,
  });
  const hwSnap1 = await waitNew(
    H1.c,
    markHh,
    (m) => m.t === 'lobby' && m.config?.track === 'highway',
    'H1 highway lobby',
  );
  const hwSnap2 = await waitNew(
    H2.c,
    markHg,
    (m) => m.t === 'lobby' && m.config?.track === 'highway',
    'H2 highway lobby',
  );
  check(
    'v09 raw: host highway selection forces laps to 1 and snaps the distance to 3/5 km',
    hwSnap1.config?.laps === 1 &&
      hwSnap1.config?.distanceM === HIGHWAY_DEFAULT_DISTANCE &&
      hwSnap2.config?.laps === 1 &&
      hwSnap2.config?.distanceM === HIGHWAY_DEFAULT_DISTANCE,
    fmt({ host: hwSnap1.config, guest: hwSnap2.config }),
  );

  // 5 km option syncs to both clients, then back to 3 km for a shorter drive.
  markHh = H1.c.messages.length;
  markHg = H2.c.messages.length;
  H1.c.send({ t: 'lobby', ready: false, vehicle: 'muscle', paint: 0xc4121f, track: 'highway', distanceM: 5000 });
  const hw5a = await waitNew(
    H1.c,
    markHh,
    (m) => m.t === 'lobby' && m.config?.distanceM === 5000,
    'H1 5km lobby',
  );
  const hw5b = await waitNew(
    H2.c,
    markHg,
    (m) => m.t === 'lobby' && m.config?.distanceM === 5000,
    'H2 5km lobby',
  );
  markHh = H1.c.messages.length;
  markHg = H2.c.messages.length;
  H1.c.send({ t: 'lobby', ready: true, vehicle: 'muscle', paint: 0xc4121f, track: 'highway', distanceM: 3000 });
  const hw3a = await waitNew(
    H1.c,
    markHh,
    (m) => m.t === 'lobby' && m.config?.distanceM === 3000 && m.config?.laps === 1,
    'H1 3km lobby',
  );
  const hw3b = await waitNew(
    H2.c,
    markHg,
    (m) => m.t === 'lobby' && m.config?.distanceM === 3000 && m.config?.laps === 1,
    'H2 3km lobby',
  );
  check(
    'v09 raw: 5 km option syncs to all clients and back to a 1-lap 3 km sprint',
    hw5a.config?.distanceM === 5000 &&
      hw5b.config?.distanceM === 5000 &&
      hw5a.config?.laps === 1 &&
      hw5b.config?.laps === 1 &&
      hw3a.config?.distanceM === 3000 &&
      hw3b.config?.distanceM === 3000 &&
      hw3a.config?.laps === 1 &&
      hw3b.config?.laps === 1,
    fmt({ five: hw5b.config, three: hw3b.config }),
  );

  // Start the 3 km sprint (host sends explicit track/distance/laps).
  markHh = H1.c.messages.length;
  markHg = H2.c.messages.length;
  H1.c.send({ t: 'start', laps: 5, track: 'highway', distanceM: 3000 });
  const hCount1 = await waitNew(
    H1.c,
    markHh,
    (m) => m.t === 'countdown',
    'H1 highway countdown',
    4000,
  );
  const hCount2 = await waitNew(
    H2.c,
    markHg,
    (m) => m.t === 'countdown',
    'H2 highway countdown',
    4000,
  );
  await Promise.all([
    waitNew(H1.c, markHh, (m) => m.t === 'go', 'H1 highway go', 9000),
    waitNew(H2.c, markHg, (m) => m.t === 'go', 'H2 highway go', 9000),
  ]);
  const hSnap1 = await waitNew(
    H1.c,
    markHh,
    (m) => m.t === 'snapshot' && m.cars?.length === 2,
    'H1 highway snapshot',
  );
  const hSnap2 = await waitNew(
    H2.c,
    markHg,
    (m) => m.t === 'snapshot' && m.cars?.length === 2,
    'H2 highway snapshot',
  );
  const hGrid0 = trackGridSlot('highway', HW_DIST, 0);
  const hGrid1 = trackGridSlot('highway', HW_DIST, 1);
  const hT0 = tupleOf(hSnap1, idH1);
  const hT1 = tupleOf(hSnap1, idH2);
  check(
    'v09 raw: highway start locks both racers onto the negative-s sprint grid',
    hCount1.startAt === hCount2.startAt &&
      hSnap1.cars.length === 2 &&
      tupleOf(hSnap2, idH1) !== null &&
      tupleOf(hSnap2, idH2) !== null &&
      Math.abs(hT0.x - hGrid0.x) <= 0.02 &&
      Math.abs(hT0.z - hGrid0.z) <= 0.02 &&
      Math.abs(hT1.x - hGrid1.x) <= 0.02 &&
      Math.abs(hT1.z - hGrid1.z) <= 0.02 &&
      hGrid0.s < 0 &&
      hGrid1.s < 0 &&
      hGrid0.lateral !== hGrid1.lateral,
    fmt({
      host: { x: hT0.x, z: hT0.z, gx: +hGrid0.x.toFixed(2), gz: +hGrid0.z.toFixed(2), s: hGrid0.s, lateral: +hGrid0.lateral.toFixed(2) },
      guest: { x: hT1.x, z: hT1.z, gx: +hGrid1.x.toFixed(2), gz: +hGrid1.z.toFixed(2), s: hGrid1.s, lateral: +hGrid1.lateral.toFixed(2) },
    }),
  );

  async function driveSprint(player, id, slotIndex, stepMs) {
    const c = player.c;
    const STEP = 30;
    let s = trackGridSlot('highway', HW_DIST, slotIndex).s;
    let seq = 1;
    let steps = 0;
    let rejected = 0;
    const finishMark = c.messages.length;
    const finishEvent = () =>
      c.messages.slice(finishMark).find((m) => m.t === 'event' && m.type === 'finish' && m.id === id) ?? null;
    for (let guard = 0; guard < 140 && !finishEvent(); guard++) {
      const target = Math.min(HW_DIST, s + STEP);
      const pose = trackOffsetPose('highway', HW_DIST, target, 0);
      const mySeq = seq++;
      const mark = c.messages.length;
      const sentAt = Date.now();
      c.send(stateMsg(mySeq, pose, { y: pose.y }));
      const snap = await waitNew(
        c,
        mark,
        (m) => m.t === 'snapshot' && m.ackSeq >= mySeq,
        `sprint-drive ack ${mySeq}`,
        2500,
      ).catch(() => null);
      if (snap && tupleOf(snap, id)?.seq === mySeq) {
        s = target;
        steps++;
        const wait = stepMs - (Date.now() - sentAt);
        if (wait > 0) await sleep(wait);
      } else {
        rejected++;
        await sleep(35);
      }
    }
    const fin = finishEvent();
    if (!fin) throw new Error(`${c.label} never finished the sprint (steps=${steps}, rejected=${rejected})`);
    return { fin, steps, rejected };
  }

  const [hwRun1, hwRun2] = await Promise.all([
    driveSprint(H1, idH1, 0, 280),
    driveSprint(H2, idH2, 1, 300),
  ]);
  const hRaceEnd = await waitNew(
    H1.c,
    0,
    (m) => m.t === 'event' && m.type === 'raceEnd',
    'H1 highway raceEnd',
    6000,
  );
  const hResults = await waitNew(H1.c, 0, (m) => m.t === 'results', 'H1 highway results', 6000);
  const hFinish1 = hwRun1.fin;
  const hFinish2 = hwRun2.fin;
  const hStandings = hRaceEnd.standings ?? [];
  check(
    'v09 raw: legal 3 km highway drive finishes P1/P2 with single-lap sprint times',
    hFinish1.id === idH1 &&
      hFinish2.id === idH2 &&
      hFinish1.position === 1 &&
      hFinish2.position === 2 &&
      hFinish1.lap === 1 &&
      hFinish2.lap === 1 &&
      hFinish1.timeMs > 0 &&
      hFinish2.timeMs > hFinish1.timeMs &&
      hFinish1.bestLapMs > 0 &&
      hwRun1.rejected <= 8 &&
      hwRun2.rejected <= 8 &&
      hwRun1.steps >= 100 &&
      hwRun2.steps >= 100,
    fmt({
      p1: { ...hFinish1 },
      p2: { ...hFinish2 },
      steps: [hwRun1.steps, hwRun2.steps],
      rejected: [hwRun1.rejected, hwRun2.rejected],
    }),
  );

  check(
    'v09 raw: highway allFinished raceEnd + results keep ordered sprint standings',
    hRaceEnd.reason === 'allFinished' &&
      hStandings.length === 2 &&
      hStandings[0].id === idH1 &&
      hStandings[0].position === 1 &&
      hStandings[0].status === 'finished' &&
      hStandings[0].name === 'SprintAce' &&
      hStandings[0].timeMs === hFinish1.timeMs &&
      hStandings[1].id === idH2 &&
      hStandings[1].position === 2 &&
      hStandings[1].status === 'finished' &&
      hStandings[1].name === 'SprintBolt' &&
      hStandings[1].timeMs === hFinish2.timeMs &&
      JSON.stringify(hResults.standings) === JSON.stringify(hStandings),
    fmt({
      reason: hRaceEnd.reason,
      standings: hStandings.map((r) => `${r.name}:P${r.position}:${r.status}:${r.timeMs}`),
    }),
  );

  // Return to lobby keeps the highway track/distance config for a rematch.
  markHh = H1.c.messages.length;
  markHg = H2.c.messages.length;
  H1.c.send({ t: 'returnLobby' });
  const hLob1 = await waitNew(
    H1.c,
    markHh,
    (m) => m.t === 'lobby' && m.roster?.every((p) => p.status === 'lobby'),
    'H1 returnLobby',
    4000,
  );
  const hLob2 = await waitNew(
    H2.c,
    markHg,
    (m) => m.t === 'lobby' && m.roster?.every((p) => p.status === 'lobby'),
    'H2 returnLobby',
    4000,
  );
  check(
    'v09 raw: return to lobby after a highway sprint keeps track/distance for the rematch',
    hLob1.config?.track === 'highway' &&
      hLob1.config?.distanceM === HW_DIST &&
      hLob1.config?.laps === 1 &&
      hLob2.config?.track === 'highway' &&
      hLob2.config?.distanceM === HW_DIST &&
      hLob2.config?.laps === 1 &&
      hLob1.roster.every((p) => p.status === 'lobby' && p.ready === false),
    fmt({ host: hLob1.config, guest: hLob2.config, roster: hLob1.roster.map((p) => `${p.name}:${p.status}`) }),
  );

  // ======================================================================
  // Room NET01: NET-01 delivery-stall catch-up. Burst-flushed states after a
  // 1.6 s blackout and a single long plausible catch-up must be accepted at
  // the pose-rate bound with progress advancing; jumps beyond the wallet
  // still reject and the anchor never freezes. Highway catch-up exercises
  // the widened projection scan; pure helper checks cover gate/lap order.
  // ======================================================================
  const ROOM_N = 'NTQAA';
  const N1 = await join('NET-Runner', ROOM_N, { name: 'Runner', vehicle: 'muscle', paint: 0xc4121f });
  const idN = N1.welcome.playerId;
  const N = N1.c;
  const maxMuscle = maxPlausibleSpeedMs(specOf('muscle').boostSpeedKph);

  await startAndGo(N, [N], 2);
  {
    const RING_L = CIRCUIT_LENGTH;
    const sGrid = CIRCUIT_GRID_SLOTS[0].s;
    const SPEED = 38;
    const STEP_S = 1 / 30;
    let seq = 0;
    const sendRing = (s, opts) => {
      seq++;
      N.send(stateMsg(seq, offsetPose(wrapCircuitS(s), 0), opts));
      return seq;
    };
    await sleep(120);
    let markN = N.messages.length;
    let sNow = sGrid + 1.5;
    const firstSeq = sendRing(sNow, { vz: SPEED });
    const snapFirst = await waitNew(N, markN, (m) => m.t === 'snapshot' && tupleOf(m, idN)?.seq === firstSeq, 'net01 first state');
    const tFirst = tupleOf(snapFirst, idN);

    // Hold 48 generated states (1.6 s at 30 Hz) and flush them at once.
    const held = [];
    let sHeld = sNow;
    for (let i = 0; i < 48; i++) {
      sHeld += SPEED * STEP_S;
      seq++;
      held.push(stateMsg(seq, offsetPose(wrapCircuitS(sHeld), 0), { vz: SPEED }));
    }
    const lastBurstSeq = seq;
    const burstDistance = 48 * SPEED * STEP_S;
    await sleep(1600);
    markN = N.messages.length;
    for (const m of held) N.send(m);
    const snapBurst = await waitNew(
      N,
      markN,
      (m) => m.t === 'snapshot' && tupleOf(m, idN)?.seq === lastBurstSeq,
      'net01 burst flush accepted',
      4000,
    );
    const tBurst = tupleOf(snapBurst, idN);
    const burstPose = offsetPose(wrapCircuitS(sHeld), 0);
    const burstRel = wrapCircuitS(sHeld);
    check(
      'net01 raw: 1.6 s of burst-flushed states at speed is accepted and advances progress past the 34 m cap',
      firstSeq === 1 &&
        tFirst.seq === 1 &&
        tFirst.progress === 0 &&
        tBurst.seq === lastBurstSeq &&
        near(tBurst.x, burstPose.x, 0.03) &&
        near(tBurst.z, burstPose.z, 0.03) &&
        burstRel > 50 &&
        near(tBurst.progress, burstDistance, 0.5) &&
        tBurst.progress > 50,
      fmt({
        first: { seq: tFirst.seq, progress: tFirst.progress },
        burst: { seq: tBurst.seq, progress: tBurst.progress, rel: +burstRel.toFixed(2), burstDistance: +burstDistance.toFixed(2) },
        lastBurstSeq,
      }),
    );

    // A fresh state after the flush still advances the accepted anchor.
    await sleep(40);
    markN = N.messages.length;
    sNow = sHeld + SPEED * STEP_S;
    const freshSeq = sendRing(sNow, { vz: SPEED });
    const snapFresh = await waitNew(N, markN, (m) => m.t === 'snapshot' && tupleOf(m, idN)?.seq === freshSeq, 'net01 fresh after burst');
    const tFresh = tupleOf(snapFresh, idN);
    check(
      'net01 raw: state stream after a burst flush keeps advancing (anchor not frozen)',
      tFresh.seq === freshSeq && near(tFresh.progress - tBurst.progress, SPEED * STEP_S, 0.2),
      fmt({ seq: tFresh.seq, dProgress: +(tFresh.progress - tBurst.progress).toFixed(3) }),
    );

    // One long plausible catch-up jump across sector gate 1 (s = 912.69).
    const gate1 = RACE_GATE_S[0];
    const jumpTargetS = gate1 + 3.3;
    await sleep(8200);
    markN = N.messages.length;
    const jumpSeq = sendRing(jumpTargetS, { vz: SPEED });
    const snapJump = await waitNew(N, markN, (m) => m.t === 'snapshot' && tupleOf(m, idN)?.seq === jumpSeq, 'net01 long catch-up', 4000);
    const tJump = tupleOf(snapJump, idN);
    const jumpPose = offsetPose(wrapCircuitS(jumpTargetS), 0);
    const jumpDelta = wrapCircuitS(jumpTargetS) - wrapCircuitS(sNow);
    check(
      'net01 raw: single long plausible catch-up after a silent gap is accepted with sub-stepped progress',
      tJump.seq === jumpSeq &&
        near(tJump.x, jumpPose.x, 0.03) &&
        near(tJump.z, jumpPose.z, 0.03) &&
        near(tJump.progress - tFresh.progress, jumpDelta, 1.5) &&
        tJump.lap === 1 &&
        tJump.progress > gate1 &&
        maxMuscle > 70 && maxMuscle < 72,
      fmt({ seq: tJump.seq, progress: tJump.progress, expected: +(tFresh.progress + jumpDelta).toFixed(2), maxMuscle }),
    );

    // A jump far beyond the remaining wallet is rejected without poisoning the anchor.
    markN = N.messages.length;
    const badSeq = sendRing(jumpTargetS + 300, { vz: SPEED });
    const snapRej = await waitNew(N, markN, (m) => m.t === 'snapshot' && m.ackSeq >= badSeq, 'net01 rejected jump ack');
    const tRej = tupleOf(snapRej, idN);
    const tRejSnap = lastSnap(N, markN);
    const tRejLater = tupleOf(tRejSnap, idN);
    await sleep(160);
    const tRejSettled = tupleOf(lastSnap(N), idN);
    check(
      'net01 raw: implausible jump beyond the pose wallet is rejected (ack advances, pose/progress stay)',
      tRej.seq === jumpSeq &&
        near(tRej.x, tJump.x, 0.001) &&
        near(tRej.z, tJump.z, 0.001) &&
        tRejLater.seq === jumpSeq &&
        tRejSettled.seq === jumpSeq &&
        near(tRejSettled.progress, tJump.progress, 0.001),
      fmt({ seq: tRej.seq, settled: tRejSettled.seq, progress: tRejSettled.progress, badSeq }),
    );

    markN = N.messages.length;
    const recoverSeq = sendRing(jumpTargetS + 1.3, { vz: SPEED });
    const snapRecover = await waitNew(N, markN, (m) => m.t === 'snapshot' && tupleOf(m, idN)?.seq === recoverSeq, 'net01 recovery state');
    const tRecover = tupleOf(snapRecover, idN);
    check(
      'net01 raw: normal state after a rejected jump is accepted from the old anchor',
      tRecover.seq === recoverSeq && near(tRecover.progress - tJump.progress, 1.3, 0.15),
      fmt({ seq: tRecover.seq, dProgress: +(tRecover.progress - tJump.progress).toFixed(3) }),
    );
  }

  // Return to lobby, switch to a highway sprint, and verify a long single
  // catch-up jump finds the true road position beyond the default scan.
  const nLobbyMark = N.messages.length;
  N.send({ t: 'returnLobby' });
  await waitNew(
    N,
    nLobbyMark,
    (m) => m.t === 'lobby' && m.roster?.every((p) => p.status === 'lobby'),
    'net01 returnLobby',
    4000,
  );
  const nHwMark = N.messages.length;
  N.send({ t: 'start', laps: 1, track: 'highway', distanceM: 3000 });
  await waitNew(N, nHwMark, (m) => m.t === 'countdown', 'net01 highway countdown', 4000);
  await waitNew(N, nHwMark, (m) => m.t === 'go', 'net01 highway go', 9000);
  {
    const hGrid = trackGridSlot('highway', 3000, 0);
    let seqH = 0;
    const sendHw = (s, lateral, opts) => {
      seqH++;
      N.send(
        stateMsg(seqH, trackOffsetPose('highway', 3000, s, lateral), {
          ...opts,
          y: trackOffsetPose('highway', 3000, s, lateral).y,
        }),
      );
      return seqH;
    };
    await sleep(120);
    let markH = N.messages.length;
    const hFirstSeq = sendHw(hGrid.s + 1.0, hGrid.lateral, { vz: 40 });
    const hSnapFirst = await waitNew(
      N,
      markH,
      (m) => m.t === 'snapshot' && tupleOf(m, idN)?.seq === hFirstSeq,
      'net01 hw first state',
    );
    const hFirst = tupleOf(hSnapFirst, idN);
    await sleep(1700);
    const hTargetS = hGrid.s + 121;
    const hTarget = trackOffsetPose('highway', 3000, hTargetS, 0);
    markH = N.messages.length;
    const hJumpSeq = sendHw(hTargetS, 0, { vz: 40 });
    const hSnapJump = await waitNew(
      N,
      markH,
      (m) => m.t === 'snapshot' && tupleOf(m, idN)?.seq === hJumpSeq,
      'net01 hw catch-up',
      4000,
    );
    const hJump = tupleOf(hSnapJump, idN);
    await sleep(40);
    markH = N.messages.length;
    const hFreshSeq = sendHw(hTargetS + 1.3, 0, { vz: 40 });
    const hSnapFresh = await waitNew(
      N,
      markH,
      (m) => m.t === 'snapshot' && tupleOf(m, idN)?.seq === hFreshSeq,
      'net01 hw fresh state',
    );
    const hFresh = tupleOf(hSnapFresh, idN);
    check(
      'net01 raw: highway catch-up beyond the default 60 m scan is accepted with sprint progress',
      hFirst.seq === hFirstSeq &&
        hFirst.progress === 0 &&
        hJump.seq === hJumpSeq &&
        near(hJump.x, hTarget.x, 0.05) &&
        near(hJump.z, hTarget.z, 0.05) &&
        near(hJump.progress, hTargetS, 0.6) &&
        hJump.progress > 100 &&
        hFresh.seq === hFreshSeq &&
        near(hFresh.progress - hJump.progress, 1.3, 0.2),
      fmt({
        jump: { seq: hJump.seq, progress: hJump.progress, x: hJump.x, z: hJump.z },
        target: { s: +hTargetS.toFixed(2), x: +hTarget.x.toFixed(2), z: +hTarget.z.toFixed(2) },
        fresh: { seq: hFresh.seq, progress: hFresh.progress },
      }),
    );
  }
  const nCloseMark = N.messages.length;
  N.send({ t: 'returnLobby' });
  await waitNew(
    N,
    nCloseMark,
    (m) => m.t === 'lobby' && m.roster?.every((p) => p.status === 'lobby'),
    'net01 cleanup lobby',
    4000,
  ).catch(() => null);
  N.close();

  // ---- NET-01 pure helper checks (credit wallet + sub-stepped progress) ---
  {
    const budget = { meters: 0, atMs: 1000 };
    const credit = { meters: 0, untilMs: 0 };
    refillPoseBudget(budget, 3400, maxMuscle);
    const refilled = budget.meters;
    grantPoseStallCredit(budget, credit, 0, 2400, 3400, maxMuscle);
    const live = activePoseStallCredit(credit, 3400);
    const expectedCredit = maxMuscle * RACE_ARBITRATION.poseRateFactor * 2.4 - RACE_RULES.maxForwardStepMeters;
    const allowBig = poseStepAllowedWithCatchUp(budget, credit, 100, 3400);
    const rejectHuge = poseStepAllowedWithCatchUp(budget, credit, 100 + live + 34, 3400);
    const spent = spendPoseWallet(budget, credit, 100, 3400);
    const left = activePoseStallCredit(credit, 3400);
    const expired = activePoseStallCredit(credit, credit.untilMs + 1);
    const capped = maxPoseStallCreditMeters(maxMuscle);
    check(
      'net01 unit: clipped stall refill is credited at the pose rate, spent after the bucket, and expires by TTL',
      near(refilled, RACE_RULES.maxForwardStepMeters, 0.001) &&
        near(live, expectedCredit, 0.02) &&
        allowBig === true &&
        rejectHuge === false &&
        near(spent, 100 - RACE_RULES.maxForwardStepMeters, 0.01) &&
        near(left, live - spent, 0.02) &&
        expired === 0 &&
        near(capped, maxMuscle * RACE_ARBITRATION.poseRateFactor * (RACE_ARBITRATION.poseStallMaxGapMs / 1000), 0.02),
      fmt({ refilled, live, expectedCredit, spent, left, capped }),
    );
  }
  {
    const gridS = CIRCUIT_GRID_SLOTS[0].s;
    const p = createRacerProgress(gridS, 2, 'u', 'Unit', 'ring', 0);
    const pose60 = offsetPose(wrapCircuitS(gridS + 60), 0);
    advanceRacerProgress(p, pose60.x, pose60.z, 1);
    const rejectedDelta =
      p.rejectedSteps === 1 &&
      p.events.includes('invalid') &&
      near(p.prevS, gridS, 0.001) &&
      p.started === false;
    // Realistic catch-up steps stay below half the circuit (and inside the
    // 10 s stall-credit cap), so the ring's shortest-path projection is exact.
    advanceRacerProgressCatchUp(p, pose60.x, pose60.z, 1);
    const startOk =
      p.started === true &&
      p.rejectedSteps === 1 &&
      p.events.includes('start') &&
      near(p.prevS, wrapCircuitS(gridS + 60), 0.05) &&
      near(p.distance, 60, 0.3) &&
      p.lap === 1;
    const hop = (fromS, dist, now) => {
      const target = wrapCircuitS(fromS + dist);
      const pose = offsetPose(target, 0);
      advanceRacerProgressCatchUp(p, pose.x, pose.z, now);
      return target;
    };
    let sTrack = wrapCircuitS(gridS + 60);
    sTrack = hop(sTrack, 1100, 2); // crosses sector 1 (912.69)
    const gate1Ok =
      p.lap === 1 &&
      p.nextGate === 1 &&
      p.events.filter((e) => e === 'sector').length === 1 &&
      near(p.distance, 1160, 0.6) &&
      near(p.prevS, 1151, 0.05);
    sTrack = hop(sTrack, 1100, 3); // crosses sector 2 (1825.39)
    const gate2Ok =
      p.lap === 1 &&
      p.nextGate === 2 &&
      p.events.filter((e) => e === 'sector').length === 1 &&
      near(p.distance, 2260, 0.6);
    sTrack = hop(sTrack, 600, 4); // crosses the finish line: lap 2
    const lapOk =
      p.lap === 2 &&
      p.lapTimes.length === 1 &&
      p.nextGate === 0 &&
      p.finished === false &&
      p.events.filter((e) => e === 'lap').length === 1 &&
      near(p.lastEventLapTime, 3, 0.001) &&
      near(p.distance, 2860, 0.6);
    const lapPosOk = near(p.prevS, wrapCircuitS(wrapCircuitS(wrapCircuitS(gridS + 60) + 1100) + 1100 + 600), 0.05);
    sTrack = hop(sTrack, 1100, 5); // crosses sector 1 on lap 2
    const lap2Gate1Ok = p.lap === 2 && p.nextGate === 1 && p.events.includes('sector');
    sTrack = hop(sTrack, 1100, 6); // crosses sector 2 on lap 2
    const lap2Gate2Ok = p.lap === 2 && p.nextGate === 2 && p.events.includes('sector');
    sTrack = hop(sTrack, 500, 7); // crosses the finish line: finish
    const finishOk =
      p.finished === true &&
      p.lapTimes.length === 2 &&
      p.events.includes('lap') &&
      p.events.includes('finish') &&
      near(p.finishTime, 7, 0.001) &&
      near(p.lastEventLapTime, 3, 0.001);
    const creditUnderHalfLap =
      maxPoseStallCreditMeters(maxMuscle) + RACE_RULES.maxForwardStepMeters < CIRCUIT_LENGTH / 2;
    check(
      'net01 unit: >34 m progress jumps stay rejected by advanceRacerProgress; catch-up walks gates, laps and finish in order',
      rejectedDelta && startOk && gate1Ok && gate2Ok && lapOk && lapPosOk && lap2Gate1Ok && lap2Gate2Ok && finishOk && creditUnderHalfLap,
      fmt({
        rejectedDelta,
        startOk,
        gate1Ok,
        gate2Ok,
        lapOk,
        lapPosOk,
        lap2Gate1Ok,
        lap2Gate2Ok,
        finishOk,
        creditUnderHalfLap,
        lap: p.lap,
        events: p.events,
        distance: +p.distance.toFixed(2),
      }),
    );
  }
}
