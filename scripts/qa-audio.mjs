// Headless audio QA: boots the built game in Chromium (real WebAudio graph),
// drives EngineAudio through real gameplay plus deterministic telemetry
// patches, and asserts engine pitch / gear shifts / motion layers / crash
// material stacks / metering / pause & mute silence with 0 console errors.
//
// Usage:
//   npm run build
//   npx vite preview --port 4185 --strictPort --host 127.0.0.1
//   node scripts/qa-audio.mjs http://127.0.0.1:4185/ [outDir]
//
// Requires a Chromium that Playwright can launch (see scripts/qa-smoke.mjs).
import { chromium } from 'playwright-core';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const url = process.argv[2] ?? 'http://127.0.0.1:4173/';
const outDir = process.argv[3] ?? 'qa-audio';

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

const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const errors = [];
const warnings = [];
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(`[error] ${m.text()}`);
  else if (m.type() === 'warning') warnings.push(`[warning] ${m.text()}`);
});
page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`));

const sleep = (ms) => page.waitForTimeout(ms);
const checks = [];
const check = (name, cond, detail) => {
  checks.push({ name, ok: !!cond, detail });
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${detail !== undefined ? ' :: ' + JSON.stringify(detail) : ''}`);
};
const round = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 1000) / 1000 : v);
const state = () => page.evaluate(() => window.__HD__?.snapshot() ?? null);

// In-page deterministic feeder/sampler. debugStep runs the same audio path as
// update() on a real-time 16 ms cadence; an 8 ms sampler tracks the analyser.
const installAudioHelpers = () => page.evaluate(() => {
  window.__qa = {
    patch: {},
    reset(patch) {
      this.patch = { ...(patch || {}) };
    },
    set(patch) {
      Object.assign(this.patch, patch || {});
    },
    feed(patch, ms) {
      if (patch) Object.assign(this.patch, patch);
      const p = { ...this.patch };
      const hd = window.__HD__;
      const sample = (s, acc) => {
        if (s.meter.peak > acc.peak) acc.peak = s.meter.peak;
        acc.sumSq += s.meter.rms * s.meter.rms;
        acc.n++;
        if (s.meter.limiterReductionDb < acc.minLimiter) acc.minLimiter = s.meter.limiterReductionDb;
      };
      const acc = { peak: 0, sumSq: 0, n: 0, minLimiter: 0, frames: 0 };
      return new Promise((resolve) => {
        let end = hd.audioDebug(p, 1 / 60);
        sample(end, acc);
        const feedTimer = setInterval(() => {
          acc.frames++;
          end = hd.audioDebug(p, 1 / 60);
        }, 16);
        const meterTimer = setInterval(() => {
          const s = hd.audioDebug();
          sample(s, acc);
        }, 8);
        setTimeout(() => {
          clearInterval(feedTimer);
          clearInterval(meterTimer);
          const final = hd.audioDebug();
          sample(final, acc);
          resolve({
            peak: acc.peak,
            rms: Math.sqrt(acc.sumSq / Math.max(1, acc.n)),
            frames: acc.frames,
            minLimiter: acc.minLimiter,
            end: final,
          });
        }, ms);
      });
    },
    crashAndSample(telemetry, crash, ms) {
      if (telemetry) Object.assign(this.patch, telemetry);
      const base = { ...this.patch };
      const hd = window.__HD__;
      const acc = { peak: 0, sumSq: 0, n: 0, minLimiter: 0, frames: 0 };
      const sample = (s) => {
        if (s.meter.peak > acc.peak) acc.peak = s.meter.peak;
        acc.sumSq += s.meter.rms * s.meter.rms;
        acc.n++;
        if (s.meter.limiterReductionDb < acc.minLimiter) acc.minLimiter = s.meter.limiterReductionDb;
      };
      const first = hd.audioDebug({ ...base, crash });
      const lastCrash = first.lastCrash;
      sample(first);
      return new Promise((resolve) => {
        let end = first;
        const feedTimer = setInterval(() => {
          acc.frames++;
          end = hd.audioDebug(base, 1 / 60);
        }, 16);
        const meterTimer = setInterval(() => sample(hd.audioDebug()), 8);
        setTimeout(() => {
          clearInterval(feedTimer);
          clearInterval(meterTimer);
          end = hd.audioDebug();
          sample(end);
          resolve({
            peak: acc.peak,
            rms: Math.sqrt(acc.sumSq / Math.max(1, acc.n)),
            frames: acc.frames,
            minLimiter: acc.minLimiter,
            lastCrash,
            end,
          });
        }, ms);
      });
    },
  };
});

const feed = (patch, ms) =>
  page.evaluate(([p, t]) => window.__qa.feed(p, t), [patch, ms]);
const crashAndSample = (telemetry, crash, ms) =>
  page.evaluate(([t, c, d]) => window.__qa.crashAndSample(t, c, d), [telemetry, crash, ms]);
const audio = (patch, dt) =>
  page.evaluate(([p, d]) => window.__HD__.audioDebug(p, d), [patch, dt]);
const layerNames = (record) => (record && record.layers ? record.layers.map((l) => l.name) : []);
const hasLayers = (record, names) => {
  const have = layerNames(record);
  return names.every((n) => have.includes(n));
};
const layerPeakSum = (record) =>
  record && record.layers ? record.layers.reduce((sum, l) => sum + l.peak, 0) : 0;
// Crash one-shots are synthesised noise + tones with ±6% drive jitter and a
// DynamicsCompressor limiter (threshold −3 dB, 1 ms attack) before the master
// compressor; the pre-master analyser tap legitimately touches ~0.95–1.02 on
// heavy/building/burst hits. The ceiling catches runaway/clipping-without-
// limiting, while the real no-clip proof is the post-master outputPeak checks.
const CRASH_PREMASTER_CEILING = 1.1;

try {
  await page.goto(url, { waitUntil: 'load' });
  await sleep(1400);
  await installAudioHelpers();

  // --- 1. Before init: null-safe, no context ---------------------------------
  const pre = await audio();
  check('preinit: not ready, no AudioContext', pre.ready === false && pre.contextState === 'none', {
    ready: pre.ready,
    contextState: pre.contextState,
  });

  // --- 2. Start a run (beginDrive calls audio.init) and inspect the graph ----
  const newBtn = page.locator('button[data-action="new"]:visible').first();
  await newBtn.click();
  await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'playing', null, { timeout: 8000 });
  await page.waitForFunction(
    () => {
      const a = window.__HD__?.audioDebug();
      return !!a && a.ready && a.contextState === 'running';
    },
    null,
    { timeout: 5000 },
  );
  await sleep(200);
  await page
    .waitForFunction(() => (window.__HD__?.audioDebug()?.counters?.updates ?? 0) >= 24, null, { timeout: 6000 })
    .catch(() => {});
  await sleep(120);
  const boot = await audio();
  check(
    'boot: context running + full graph built',
    boot.ready &&
      boot.contextState === 'running' &&
      boot.sampleRate >= 8000 &&
      boot.graph.compressor &&
      boot.graph.crashLimiter &&
      boot.graph.analyser &&
      boot.graph.noiseBuffer &&
      boot.graph.voices === 3 &&
      boot.graph.persistentNodes > 30 &&
      boot.graph.sources >= 8 &&
      boot.graph.masterGainTarget > 0 &&
      boot.graph.worldBusLevel === 1,
    {
      state: boot.contextState,
      sampleRate: boot.sampleRate,
      graph: boot.graph,
    },
  );

  // Real-game audio update should already be running and audible.
  const liveStart = await audio();
  check(
    'live start: updates advancing, audible, not clipping',
    liveStart.counters.updates > 20 &&
      liveStart.meter.peak > 0.005 &&
      liveStart.meter.peak < 0.95 &&
      liveStart.engine.level > 0.03,
    {
      updates: liveStart.counters.updates,
      peak: round(liveStart.meter.peak),
      rms: round(liveStart.meter.rms),
      engineLevel: round(liveStart.engine.level),
      pitchHz: round(liveStart.engine.pitchHz),
    },
  );

  // Pause the gameplay loop (audio.update stops); we drive audio deterministically.
  await page.evaluate(() => window.__HD__.simPause(true));

  const baseTelemetry = {
    vehicleId: 'gt',
    gear: 0,
    rpm: 0.12,
    throttleInput: 0,
    brakeInput: 0,
    speedKph: 0,
    boost: 0,
    boosting: false,
    slip: 0,
    drifting: false,
    surface: 'asphalt',
    airborne: false,
    wrecked: false,
    damageStage: 'healthy',
    hp: 100,
  };
  await page.evaluate((b) => window.__qa.reset(b), baseTelemetry);

  // --- 3. Idle -----------------------------------------------------------------
  const idle = await feed(null, 1000);
  check(
    'idle: warm engine level, low pitch, quiet motion layers, audible & clean',
    idle.end.engine.loadSource === 'throttle' &&
      idle.end.engine.load < 0.02 &&
      idle.end.engine.level > 0.06 &&
      idle.end.engine.level < 0.16 &&
      idle.end.engine.pitchHz > 40 &&
      idle.end.engine.pitchHz < 95 &&
      idle.end.motion.wind < 0.002 &&
      idle.end.motion.tyre < 0.002 &&
      idle.peak > 0.01 &&
      idle.peak < 0.95 &&
      idle.rms > 0.001,
    {
      level: round(idle.end.engine.level),
      pitchHz: round(idle.end.engine.pitchHz),
      filterHz: round(idle.end.engine.filterHz),
      peak: round(idle.peak),
      rms: round(idle.rms),
    },
  );

  // --- 4. Neutral free-rev -----------------------------------------------------
  const rev = await feed({ throttleInput: 1 }, 1100);
  check(
    'neutral rev: rpm/pitch/level rise with throttle while gear=0',
    rev.end.engine.neutralRev > 0.8 &&
      rev.end.engine.pitchHz > idle.end.engine.pitchHz * 1.35 &&
      rev.end.engine.level > idle.end.engine.level * 1.15 &&
      rev.end.engine.load > 0.9 &&
      rev.peak < 0.95 &&
      rev.rms > idle.rms,
    {
      neutralRev: round(rev.end.engine.neutralRev),
      pitchHz: round(rev.end.engine.pitchHz),
      idlePitch: round(idle.end.engine.pitchHz),
      level: round(rev.end.engine.level),
      peak: round(rev.peak),
      rms: round(rev.rms),
    },
  );
  const revDown = await feed({ throttleInput: 0 }, 1000);
  check(
    'neutral rev release: returns to idle rev',
    revDown.end.engine.neutralRev < 0.25 && revDown.end.engine.pitchHz < idle.end.engine.pitchHz * 1.2,
    { neutralRev: round(revDown.end.engine.neutralRev), pitchHz: round(revDown.end.engine.pitchHz) },
  );

  // --- 5. Forward gear pitch/load + shift drop & rev-match ---------------------
  const preShift = await feed({ gear: 2, rpm: 0.72, speedKph: 95, throttleInput: 1 }, 550);
  const midShift = await feed({ gear: 3, rpm: 0.5, speedKph: 102, throttleInput: 1 }, 85);
  check(
    'upshift: throttle cut dip, pitch drop, shift counted',
    midShift.end.engine.shiftDir === 1 &&
      midShift.end.engine.shiftMix > 0.25 &&
      midShift.end.engine.shiftCount === preShift.end.engine.shiftCount + 1 &&
      midShift.end.engine.pitchHz < preShift.end.engine.pitchHz * 0.85 &&
      midShift.end.engine.level < preShift.end.engine.level * 0.95 &&
      midShift.end.counters.pops >= preShift.end.counters.pops,
    {
      prePitch: round(preShift.end.engine.pitchHz),
      midPitch: round(midShift.end.engine.pitchHz),
      shiftMix: round(midShift.end.engine.shiftMix),
      shiftDir: midShift.end.engine.shiftDir,
      shiftCount: midShift.end.engine.shiftCount,
    },
  );
  const afterUp = await feed({ gear: 3, rpm: 0.68, speedKph: 120, throttleInput: 1 }, 450);
  check(
    'upshift recovery: shift mix clears and pull resumes',
    afterUp.end.engine.shiftMix === 0 &&
      afterUp.end.engine.pitchHz > midShift.end.engine.pitchHz * 1.12 &&
      afterUp.end.engine.level > midShift.end.engine.level,
    {
      pitchHz: round(afterUp.end.engine.pitchHz),
      midPitch: round(midShift.end.engine.pitchHz),
      shiftMix: afterUp.end.engine.shiftMix,
    },
  );
  const downStart = await feed({ gear: 2, rpm: 0.45, speedKph: 105, throttleInput: 0.2 }, 85);
  check(
    'downshift: rev-match blip + pitch/gain blend',
    downStart.end.engine.shiftDir === -1 &&
      downStart.end.engine.revBlip > 0.3 &&
      downStart.end.engine.shiftMix > 0.25 &&
      downStart.end.engine.shiftCount === afterUp.end.engine.shiftCount + 1,
    {
      shiftDir: downStart.end.engine.shiftDir,
      revBlip: round(downStart.end.engine.revBlip),
      shiftMix: round(downStart.end.engine.shiftMix),
    },
  );
  const downSettled = await feed({ gear: 2, rpm: 0.55, speedKph: 100, throttleInput: 0.8 }, 450);
  check(
    'downshift settles: rev blip decays, rpm pulls again',
    downSettled.end.engine.revBlip < 0.05 && downSettled.end.engine.shiftMix === 0,
    { revBlip: round(downSettled.end.engine.revBlip), shiftMix: downSettled.end.engine.shiftMix },
  );

  // --- 6. Engine pitch / brightness / level follow rpm+throttle ----------------
  const lowPull = await feed({ gear: 2, rpm: 0.32, speedKph: 42, throttleInput: 0.28 }, 550);
  const highPull = await feed({ gear: 2, rpm: 0.9, speedKph: 150, throttleInput: 1 }, 550);
  check(
    'engine pitch + brightness + level scale with rpm/throttle',
    highPull.end.engine.pitchHz > lowPull.end.engine.pitchHz * 1.5 &&
      highPull.end.engine.filterHz > lowPull.end.engine.filterHz * 1.4 &&
      highPull.end.engine.level > lowPull.end.engine.level * 1.35 &&
      highPull.end.engine.subGain > lowPull.end.engine.subGain &&
      highPull.end.engine.exhaustGain > lowPull.end.engine.exhaustGain &&
      highPull.end.engine.intakeGain > lowPull.end.engine.intakeGain &&
      highPull.peak < 0.95,
    {
      low: {
        pitch: round(lowPull.end.engine.pitchHz),
        filter: round(lowPull.end.engine.filterHz),
        level: round(lowPull.end.engine.level),
        exhaust: round(lowPull.end.engine.exhaustGain),
        intake: round(lowPull.end.engine.intakeGain),
      },
      high: {
        pitch: round(highPull.end.engine.pitchHz),
        filter: round(highPull.end.engine.filterHz),
        level: round(highPull.end.engine.level),
        exhaust: round(highPull.end.engine.exhaustGain),
        intake: round(highPull.end.engine.intakeGain),
      },
    },
  );

  // --- 7. Motion layers scale with speed ---------------------------------------
  const slowMove = await feed({ gear: 4, rpm: 0.35, speedKph: 18, throttleInput: 0.35 }, 750);
  const fastMove = await feed({ gear: 4, rpm: 0.82, speedKph: 190, throttleInput: 0.9 }, 950);
  check(
    'speed layers rise with speed (wind, hiss, tyre, grit, whine) without clipping',
    fastMove.end.motion.wind > slowMove.end.motion.wind * 4 &&
      fastMove.end.motion.windHiss > slowMove.end.motion.windHiss * 3 &&
      fastMove.end.motion.tyre > slowMove.end.motion.tyre * 2 &&
      fastMove.end.motion.whine > slowMove.end.motion.whine * 2 &&
      fastMove.end.motion.windHz > slowMove.end.motion.windHz &&
      fastMove.end.motion.windHissHz > slowMove.end.motion.windHissHz &&
      fastMove.peak < 0.95 &&
      fastMove.rms > slowMove.rms,
    {
      slow: {
        wind: round(slowMove.end.motion.wind),
        hiss: round(slowMove.end.motion.windHiss),
        tyre: round(slowMove.end.motion.tyre),
        whine: round(slowMove.end.motion.whine),
        rms: round(slowMove.rms),
      },
      fast: {
        wind: round(fastMove.end.motion.wind),
        hiss: round(fastMove.end.motion.windHiss),
        tyre: round(fastMove.end.motion.tyre),
        whine: round(fastMove.end.motion.whine),
        whineHz: round(fastMove.end.motion.whineHz),
        peak: round(fastMove.peak),
        rms: round(fastMove.rms),
      },
    },
  );

  // --- 8. Surface character ------------------------------------------------------
  const surfAsph = await feed({ gear: 3, rpm: 0.5, speedKph: 85, throttleInput: 0.5, surface: 'asphalt' }, 600);
  const surfDirt = await feed({ surface: 'dirt' }, 600);
  const surfSand = await feed({ surface: 'sand' }, 600);
  const surfGrass = await feed({ surface: 'grass' }, 600);
  const surfAir = await feed({ surface: 'asphalt', airborne: true }, 500);
  check(
    'surfaces: dirt/sand grit + rumble exceed asphalt, grass muted, airborne drops tyre/rumble',
    surfDirt.end.motion.grit > surfAsph.end.motion.grit * 2 &&
      surfDirt.end.motion.rumble > 0.06 &&
      surfDirt.end.motion.rumbleHz > 0 &&
      surfSand.end.motion.rumble > surfGrass.end.motion.rumble &&
      surfGrass.end.motion.rumble < surfDirt.end.motion.rumble &&
      surfAir.end.motion.tyre === 0 &&
      surfAir.end.motion.rumble === 0 &&
      surfAir.end.motion.grit === 0,
    {
      asphalt: round(surfAsph.end.motion.grit),
      dirt: { grit: round(surfDirt.end.motion.grit), rumble: round(surfDirt.end.motion.rumble), rumbleHz: round(surfDirt.end.motion.rumbleHz) },
      sand: round(surfSand.end.motion.rumble),
      grass: round(surfGrass.end.motion.rumble),
      air: { tyre: surfAir.end.motion.tyre, rumble: surfAir.end.motion.rumble, grit: surfAir.end.motion.grit },
    },
  );
  await feed({ airborne: false, surface: 'asphalt' }, 300);

  // --- 9. Skid -------------------------------------------------------------------
  const skid = await feed({ gear: 3, rpm: 0.55, speedKph: 80, throttleInput: 0.5, slip: 0.85 }, 400);
  const noSkid = await feed({ slip: 0 }, 400);
  check(
    'skid: tyre slip drives skid layer, clears when grip returns',
    skid.end.motion.skid > 0.09 && skid.end.motion.skidHz > 1500 && noSkid.end.motion.skid === 0,
    { skid: round(skid.end.motion.skid), skidHz: round(skid.end.motion.skidHz), cleared: noSkid.end.motion.skid },
  );

  // --- 10. Boost whoosh + blow-off ------------------------------------------------
  const boostOn = await feed({ gear: 4, rpm: 0.78, speedKph: 135, throttleInput: 1, boost: 1, boosting: true }, 900);
  const blowBefore = boostOn.end.counters.blowOffs;
  const boostOff = await feed({ boosting: false, boost: 0, throttleInput: 0.25 }, 420);
  check(
    'boost: whoosh + whistle rise with boost, blow-off fires on release',
    boostOn.end.motion.boostPhase > 0.9 &&
      boostOn.end.motion.boost > 0.85 &&
      boostOn.end.motion.whoosh > 0.06 &&
      boostOn.peak < 0.95 &&
      boostOff.end.motion.boostPhase < 0.4 &&
      boostOff.end.counters.blowOffs === blowBefore + 1,
    {
      phase: round(boostOn.end.motion.boostPhase),
      whoosh: round(boostOn.end.motion.whoosh),
      boostHz: round(boostOn.end.motion.boostHz),
      blowOffs: boostOff.end.counters.blowOffs,
    },
  );

  // --- 11. Crash matrix ----------------------------------------------------------
  const crashBase = { gear: 2, rpm: 0.42, speedKph: 62, throttleInput: 0.3, boost: 0, boosting: false, slip: 0, surface: 'asphalt', airborne: false, damageStage: 'healthy', wrecked: false, hp: 100 };
  await feed(crashBase, 450);
  const quietPeak = await feed(null, 200);
  const crashesBefore = quietPeak.end.counters.crashes;

  // 11a. Light tap on guardrail.
  const light = await crashAndSample(crashBase, { intensity: 0.12, kind: 'guardrail', hpDelta: 0.5 }, 380);
  const lc = light.lastCrash;
  check(
    'crash(light guardrail): metal ring + scrape + body layers, no heavy/fatal extras',
    lc &&
      lc.material === 'guardrail' &&
      hasLayers(lc, ['transient', 'sub', 'body', 'knock', 'barrier-ring', 'barrier-scrape', 'barrier-body', 'debris']) &&
      !lc.heavy &&
      !lc.fatal &&
      lc.polyphonyScale === 1 &&
      light.end.counters.crashes === crashesBefore + 1 &&
      light.peak > quietPeak.peak * 1.05 &&
      light.peak < CRASH_PREMASTER_CEILING,
    {
      material: lc?.material,
      layers: layerNames(lc),
      weight: round(lc?.weight),
      peak: round(light.peak),
      quietPeak: round(quietPeak.peak),
    },
  );

  // 11b. Guardrail (mid) for ring pitch comparison.
  await feed(crashBase, 850);
  const guard = await crashAndSample(crashBase, { intensity: 0.55, kind: 'guardrail', hpDelta: 6 }, 380);
  const guardRing = guard.lastCrash?.layers.find((l) => l.name === 'barrier-ring');
  // 11c. Median: lower, heavier ring.
  await feed(crashBase, 850);
  const median = await crashAndSample(crashBase, { intensity: 0.55, kind: 'median', hpDelta: 5 }, 380);
  const medianRing = median.lastCrash?.layers.find((l) => l.name === 'barrier-ring');
  check(
    'crash(median): distinct material, lower ring + scrape, ring below guardrail',
    median.lastCrash?.material === 'median' &&
      hasLayers(median.lastCrash, ['barrier-ring', 'barrier-scrape', 'barrier-body', 'sparkle']) &&
      guard.lastCrash?.material === 'guardrail' &&
      guardRing &&
      medianRing &&
      medianRing.freq < guardRing.freq &&
      median.lastCrash.polyphonyScale === 1,
    {
      guardRing: guardRing && { freq: round(guardRing.freq), peak: round(guardRing.peak) },
      medianRing: medianRing && { freq: round(medianRing.freq), peak: round(medianRing.peak) },
    },
  );

  // 11d. Pole.
  await feed(crashBase, 850);
  const pole = await crashAndSample(crashBase, { intensity: 0.6, kind: 'pole', hpDelta: 7 }, 380);
  check(
    'crash(pole): crunch + inharmonic pole ring',
    pole.lastCrash?.material === 'pole' &&
      hasLayers(pole.lastCrash, ['transient', 'crunch', 'pole-crunch', 'pole-ring', 'debris']) &&
      !hasLayers(pole.lastCrash, ['barrier-ring', 'tree-wood']) &&
      pole.peak < CRASH_PREMASTER_CEILING,
    { material: pole.lastCrash?.material, layers: layerNames(pole.lastCrash), peak: round(pole.peak) },
  );

  // 11e. Traffic.
  await feed(crashBase, 850);
  const traffic = await crashAndSample(crashBase, { intensity: 0.62, kind: 'traffic', hpDelta: 8 }, 380);
  check(
    'crash(traffic): plastic crack, low ring, glass + shatter',
    traffic.lastCrash?.material === 'traffic' &&
      hasLayers(traffic.lastCrash, ['traffic-plastic', 'traffic-ring', 'traffic-shatter', 'traffic-glass', 'debris']) &&
      traffic.peak < CRASH_PREMASTER_CEILING,
    { material: traffic.lastCrash?.material, layers: layerNames(traffic.lastCrash), peak: round(traffic.peak) },
  );

  // 11f. Tree.
  await feed(crashBase, 850);
  const tree = await crashAndSample(crashBase, { intensity: 0.5, kind: 'tree', hpDelta: 5 }, 380);
  check(
    'crash(tree): wood knock + splinter + rustle, no metal ring',
    tree.lastCrash?.material === 'tree' &&
      hasLayers(tree.lastCrash, ['tree-wood', 'tree-splinter', 'tree-rustle', 'debris']) &&
      !hasLayers(tree.lastCrash, ['barrier-ring', 'pole-ring', 'traffic-ring']) &&
      tree.peak < CRASH_PREMASTER_CEILING,
    { material: tree.lastCrash?.material, layers: layerNames(tree.lastCrash), peak: round(tree.peak) },
  );

  // 11g. Rock & building.
  await feed(crashBase, 850);
  const rock = await crashAndSample(crashBase, { intensity: 0.58, kind: 'rock', hpDelta: 7 }, 380);
  check(
    'crash(rock): structure boom + rumble + settle + grit',
    rock.lastCrash?.material === 'rock' &&
      hasLayers(rock.lastCrash, ['structure-boom', 'structure-rumble', 'structure-settle', 'rock-grit', 'debris']) &&
      rock.peak < CRASH_PREMASTER_CEILING,
    { material: rock.lastCrash?.material, layers: layerNames(rock.lastCrash), peak: round(rock.peak) },
  );
  await feed(crashBase, 850);
  const building = await crashAndSample(crashBase, { intensity: 0.62, kind: 'building', hpDelta: 8 }, 380);
  check(
    'crash(building): boom + dust + glass, tagged building',
    building.lastCrash?.material === 'building' &&
      hasLayers(building.lastCrash, ['structure-boom', 'structure-rumble', 'structure-settle', 'building-dust', 'building-glass']) &&
      building.peak < CRASH_PREMASTER_CEILING,
    { material: building.lastCrash?.material, layers: layerNames(building.lastCrash), peak: round(building.peak) },
  );

  // 11h. Soft.
  await feed(crashBase, 850);
  const soft = await crashAndSample(crashBase, { intensity: 0.45, kind: 'bench', hpDelta: 2 }, 380);
  check(
    'crash(soft): dull thump only, no metal/glass/sparkle layers',
    soft.lastCrash?.material === 'soft' &&
      hasLayers(soft.lastCrash, ['soft-thump', 'transient', 'sub', 'body']) &&
      !hasLayers(soft.lastCrash, ['sparkle', 'barrier-ring', 'traffic-glass']) &&
      !soft.lastCrash.heavy &&
      soft.peak < CRASH_PREMASTER_CEILING,
    { material: soft.lastCrash?.material, layers: layerNames(soft.lastCrash), peak: round(soft.peak) },
  );

  // 11i. Heavy vs light: heavier weight, extra layers, louder.
  await feed(crashBase, 1100);
  const heavy = await crashAndSample(crashBase, { intensity: 0.95, kind: 'rock', hpDelta: 24 }, 420);
  const heavyLc = heavy.lastCrash;
  check(
    'crash(heavy): heavier weight, crack/debris-2/settle layers, louder than light tap, no clip',
    heavyLc &&
      heavyLc.heavy === true &&
      heavyLc.fatal === false &&
      heavyLc.weight > lc.weight * 3 &&
      hasLayers(heavyLc, ['crack', 'debris', 'debris-2', 'settle', 'sparkle', 'structure-boom']) &&
      heavy.peak > light.peak * 1.5 &&
      heavy.end.meter.outputPeak < 0.95,
    {
      weight: round(heavyLc?.weight),
      lightWeight: round(lc.weight),
      heavyPeak: round(heavy.peak),
      lightPeak: round(light.peak),
      outputPeak: round(heavy.end.meter.outputPeak),
      layers: layerNames(heavyLc),
    },
  );

  // 11j. Fatal blow vs heavy: fatal extras + clearly bigger.
  await feed(crashBase, 1100);
  const fatal = await crashAndSample(crashBase, { intensity: 1, kind: 'building', hpDelta: 100 }, 500);
  const fatalLc = fatal.lastCrash;
  check(
    'crash(fatal): fatal + heavy flags, fatal-boom/tail/settle extras, louder than heavy, no clip',
    fatalLc &&
      fatalLc.fatal === true &&
      fatalLc.heavy === true &&
      hasLayers(fatalLc, ['fatal-boom', 'fatal-tail', 'fatal-settle', 'structure-boom', 'crack', 'settle']) &&
      fatalLc.weight > heavyLc.weight &&
      layerPeakSum(fatalLc) > layerPeakSum(heavyLc) * 1.15 &&
      fatal.end.meter.outputPeak < 0.95,
    {
      weight: round(fatalLc?.weight),
      heavyWeight: round(heavyLc?.weight),
      fatalLayerSum: round(layerPeakSum(fatalLc)),
      heavyLayerSum: round(layerPeakSum(heavyLc)),
      fatalPeak: round(fatal.peak),
      heavyPeak: round(heavy.peak),
      outputPeak: round(fatal.end.meter.outputPeak),
      fatalLayers: layerNames(fatalLc),
    },
  );

  // 11k. Rapid multi-crash: energy budget ducks polyphony and limiter holds.
  await feed(crashBase, 1300);
  const clampsBefore = (await audio()).counters.crashClamps;
  const burst = await page.evaluate((base) => {
    const hd = window.__HD__;
    const many = Array.from({ length: 6 }, () => ({ intensity: 1, kind: 'rock', hpDelta: 30 }));
    return window.__qa.crashAndSample(base, many, 420);
  }, crashBase);
  const burstLog = burst.end.crashes.slice(-6);
  check(
    'crash burst: energy budget ducks polyphony, clamps counted, limiter engaged, peak never clips',
    burst.end.counters.crashClamps > clampsBefore &&
      burstLog.length === 6 &&
      burstLog[5].polyphonyScale < 1 &&
      burstLog[5].polyphonyScale >= 0.42 &&
      burstLog[0].polyphonyScale > burstLog[5].polyphonyScale &&
      burst.peak < CRASH_PREMASTER_CEILING &&
      burst.end.meter.outputPeak < 0.95 &&
      burst.minLimiter < 0,
    {
      clampsBefore,
      clampsAfter: burst.end.counters.crashClamps,
      scales: burstLog.map((r) => round(r.polyphonyScale)),
      peak: round(burst.peak),
      outputPeak: round(burst.end.meter.outputPeak),
      minLimiterDb: round(burst.minLimiter),
    },
  );
  check(
    'crash log bounded to 12 records',
    burst.end.crashes.length <= 12,
    { length: burst.end.crashes.length },
  );

  // --- 12. Damage layers: rough running, critical chime, wrecked silence + fire ---
  const criticalBefore = await audio();
  const criticalFeed = await feed({ damageStage: 'critical', gear: 2, rpm: 0.55, speedKph: 70, throttleInput: 0.6 }, 1700);
  const critEnd = criticalFeed.end;
  check(
    'critical damage: rough running, chime + misfires/fire, still audible',
    critEnd.engine.damageStage === 'critical' &&
      critEnd.engine.damageLevel === 1 &&
      Math.abs(critEnd.engine.rough) > 0 &&
      critEnd.counters.chimes > criticalBefore.counters.chimes &&
      critEnd.counters.misfires > criticalBefore.counters.misfires &&
      critEnd.engine.level > 0.05 &&
      criticalFeed.peak < 0.98,
    {
      chimes: critEnd.counters.chimes,
      misfires: critEnd.counters.misfires,
      fireCrackles: critEnd.counters.fireCrackles,
      level: round(critEnd.engine.level),
      peak: round(criticalFeed.peak),
    },
  );

  const wreckStart = await audio();
  const wrecked = await feed({ wrecked: true, damageStage: 'wrecked', throttleInput: 1, rpm: 0.8, gear: 2, speedKph: 45 }, 1600);
  check(
    'wrecked: engine silent, fire crackle keeps running, speed layers may remain',
    wrecked.end.engine.wrecked === true &&
      wrecked.end.engine.level === 0 &&
      wrecked.end.engine.intakeGain === 0 &&
      wrecked.end.engine.exhaustGain === 0 &&
      wrecked.end.counters.fireCrackles > wreckStart.counters.fireCrackles &&
      wrecked.end.motion.wind > 0,
    {
      engineLevel: wrecked.end.engine.level,
      fireCrackles: wrecked.end.counters.fireCrackles,
      wind: round(wrecked.end.motion.wind),
      peak: round(wrecked.peak),
    },
  );

  // Restore healthy before pause/mute checks.
  await feed({ wrecked: false, damageStage: 'healthy', hp: 100, gear: 2, rpm: 0.6, speedKph: 95, throttleInput: 0.7 }, 700);

  // --- 13. Pause silence ----------------------------------------------------------
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'paused', null, { timeout: 5000 }).catch(() => {});
  const pausedSnap = await state();
  await sleep(1100);
  const pausedAudio = await feed({ gear: 2, rpm: 0.85, speedKph: 120, throttleInput: 1 }, 550);
  check(
    'pause: world bus faded out, played layers silent while paused, state updates continue',
    pausedSnap?.mode === 'paused' &&
      pausedSnap?.sessionFlags?.paused === true &&
      pausedAudio.end.paused === true &&
      pausedAudio.end.graph.worldBusLevel === 0 &&
      pausedAudio.end.engine.level > 0.05 &&
      pausedAudio.peak < 0.012 &&
      pausedAudio.rms < 0.003,
    {
      paused: pausedAudio.end.paused,
      worldBusLevel: pausedAudio.end.graph.worldBusLevel,
      engineLevel: round(pausedAudio.end.engine.level),
      peak: round(pausedAudio.peak),
      rms: round(pausedAudio.rms),
    },
  );

  const resumeBtn = page.locator('button[data-action="resume"]:visible').first();
  if ((await resumeBtn.count()) > 0) await resumeBtn.click();
  await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'playing', null, { timeout: 5000 });
  await sleep(700);
  const resumed = await feed({ gear: 2, rpm: 0.6, speedKph: 95, throttleInput: 0.8 }, 500);
  check(
    'resume: world bus restored, layers audible again',
    resumed.end.paused === false &&
      resumed.end.graph.worldBusLevel === 1 &&
      resumed.peak > 0.02 &&
      resumed.rms > 0.003,
    {
      worldBusLevel: resumed.end.graph.worldBusLevel,
      peak: round(resumed.peak),
      rms: round(resumed.rms),
      outputPeak: round(resumed.end.meter.outputPeak),
    },
  );

  // --- 14. Mute silence (real N key toggles settings) -----------------------------
  await page.keyboard.press('KeyN');
  await page.waitForFunction(() => window.__HD__?.audioDebug().muted === true, null, { timeout: 3000 });
  const mutedBefore = await audio();
  const mutedFeed = await feed({ gear: 2, rpm: 0.85, speedKph: 120, throttleInput: 1 }, 650);
  const mutedCrash = await crashAndSample(null, { intensity: 0.9, kind: 'rock', hpDelta: 20 }, 250);
  check(
    'mute: master target 0 -> output silent, crash one-shots suppressed at source',
    mutedBefore.muted === true &&
      mutedFeed.end.graph.masterGainTarget === 0 &&
      mutedFeed.end.meter.outputPeak < 0.004 &&
      mutedFeed.end.engine.level > 0.05 &&
      mutedCrash.lastCrash?.time === mutedBefore.lastCrash?.time &&
      mutedCrash.end.counters.crashes === mutedBefore.counters.crashes &&
      mutedCrash.end.meter.outputPeak < 0.004,
    {
      muted: mutedFeed.end.muted,
      masterTarget: mutedFeed.end.graph.masterGainTarget,
      meterPeak: round(mutedFeed.end.meter.peak),
      outputPeak: round(mutedFeed.end.meter.outputPeak),
      crashCountDelta: mutedCrash.end.counters.crashes - mutedBefore.counters.crashes,
    },
  );

  await page.keyboard.press('KeyN');
  await page.waitForFunction(() => window.__HD__?.audioDebug().muted === false, null, { timeout: 3000 });
  await sleep(500);
  const unmuted = await feed({ gear: 2, rpm: 0.65, speedKph: 100, throttleInput: 0.8 }, 450);
  check(
    'unmute: master restored, output non-silent and below clipping',
    unmuted.end.muted === false &&
      unmuted.end.graph.masterGainTarget > 0.3 &&
      unmuted.end.meter.outputPeak > 0.01 &&
      unmuted.end.meter.outputPeak < 0.98 &&
      unmuted.peak < 0.98,
    {
      masterTarget: round(unmuted.end.graph.masterGainTarget),
      meterPeak: round(unmuted.end.meter.peak),
      outputPeak: round(unmuted.end.meter.outputPeak),
    },
  );

  // --- 14b. RC-04: airborne wind swell + landing thump on existing voices --------
  await page.evaluate((b) => window.__qa.reset(b), baseTelemetry);
  const airGrounded = await feed({ gear: 4, rpm: 0.7, speedKph: 150, throttleInput: 0.8, airborne: false }, 700);
  const airBorne = await feed({ airborne: true }, 650);
  const airLanded = await feed({ airborne: false }, 500);
  check(
    'airborne wind swell: quiet lift on existing wind nodes, decays after landing, no clipping',
    airGrounded.end.motion.airSwell < 0.05 &&
      airBorne.end.motion.airSwell > 0.6 &&
      airBorne.end.motion.wind > airGrounded.end.motion.wind * 1.05 &&
      airBorne.end.motion.windHiss > airGrounded.end.motion.windHiss &&
      airBorne.end.motion.windHz > airGrounded.end.motion.windHz &&
      airBorne.peak < 0.95 &&
      airLanded.end.motion.airSwell < 0.1,
    {
      grounded: { swell: round(airGrounded.end.motion.airSwell), wind: round(airGrounded.end.motion.wind) },
      air: {
        swell: round(airBorne.end.motion.airSwell),
        wind: round(airBorne.end.motion.wind),
        hiss: round(airBorne.end.motion.windHiss),
        hz: round(airBorne.end.motion.windHz),
        peak: round(airBorne.peak),
      },
      landed: { swell: round(airLanded.end.motion.airSwell) },
    },
  );

  await page.evaluate((b) => window.__qa.reset(b), baseTelemetry);
  await feed(null, 220);
  const landBefore = await audio();
  await page.evaluate(() => window.__HD__.audioDebug({ landing: 0.85 }, 1 / 60));
  const landFeed = await feed(null, 200);
  const landAfter = landFeed.end;
  check(
    'landing thump: scaled one-shot on the existing one-shot bus, audible and bounded',
    landAfter.counters.landings === landBefore.counters.landings + 1 &&
      landAfter.counters.oneShots >= landBefore.counters.oneShots + 1 &&
      landFeed.peak > 0.02 &&
      landFeed.peak < 0.95,
    {
      landings: landAfter.counters.landings - landBefore.counters.landings,
      oneShots: landAfter.counters.oneShots - landBefore.counters.oneShots,
      peak: round(landFeed.peak),
      rms: round(landFeed.rms),
    },
  );
  const tinyBefore = await audio();
  await page.evaluate(() => window.__HD__.audioDebug({ landing: 0.01 }, 1 / 60));
  const tinyAfter = await audio();
  check(
    'landing thump: sub-threshold impact is silent',
    tinyAfter.counters.landings === tinyBefore.counters.landings &&
      tinyAfter.counters.oneShots === tinyBefore.counters.oneShots,
    { landings: tinyAfter.counters.landings - tinyBefore.counters.landings },
  );

  await page.keyboard.press('KeyN');
  await page.waitForFunction(() => window.__HD__?.audioDebug().muted === true, null, { timeout: 3000 });
  await sleep(120);
  const mutedLandBefore = await audio();
  await page.evaluate(() => window.__HD__.audioDebug({ landing: 0.9 }, 1 / 60));
  await sleep(100);
  const mutedLandAfter = await audio();
  check(
    'landing thump while muted: suppressed at source (no voice, no counter)',
    mutedLandAfter.muted === true &&
      mutedLandAfter.counters.landings === mutedLandBefore.counters.landings &&
      mutedLandAfter.counters.oneShots === mutedLandBefore.counters.oneShots &&
      mutedLandAfter.meter.outputPeak < 0.004,
    {
      landings: mutedLandAfter.counters.landings - mutedLandBefore.counters.landings,
      oneShots: mutedLandAfter.counters.oneShots - mutedLandBefore.counters.oneShots,
      outputPeak: round(mutedLandAfter.meter.outputPeak),
    },
  );
  await page.keyboard.press('KeyN');
  await page.waitForFunction(() => window.__HD__?.audioDebug().muted === false, null, { timeout: 3000 });
  await sleep(250);

  // --- 15. Live gameplay: real update loop with held throttle + boost ------------
  await page.evaluate(() => window.__HD__.simPause(false));
  await sleep(400);
  const live0 = await audio();
  await page.keyboard.down('KeyW');
  await sleep(2600);
  const mid = await audio();
  await page.keyboard.down('ShiftLeft');
  await sleep(1300);
  const boostLive = await audio();
  await page.keyboard.up('ShiftLeft');
  await page.keyboard.up('KeyW');
  const snapshot = await state();
  check(
    'live drive: updates/speed/pitch rise with throttle, boost engages, output audible & clean',
    mid.counters.updates > live0.counters.updates + 80 &&
      snapshot.speedKph > 25 &&
      mid.engine.pitchHz > 70 &&
      mid.motion.wind > 0.004 &&
      mid.meter.peak > 0.01 &&
      mid.meter.peak < 0.98 &&
      boostLive.motion.boostPhase > 0.5 &&
      boostLive.meter.peak < 0.98,
    {
      updates: mid.counters.updates - live0.counters.updates,
      speedKph: round(snapshot.speedKph),
      pitchHz: round(mid.engine.pitchHz),
      wind: round(mid.motion.wind),
      peak: round(mid.meter.peak),
      rms: round(mid.meter.rms),
      liveBoostPhase: round(boostLive.motion.boostPhase),
    },
  );
  await page.screenshot({ path: `${outDir}/audio-live-drive.png` });

  // --- 16. Console errors ----------------------------------------------------------
  check('console: 0 errors during run', errors.length === 0, { errors: errors.slice(0, 5) });

  const failed = checks.filter((c) => !c.ok);
  const summary = {
    url,
    checks: checks.length,
    passed: checks.length - failed.length,
    failed: failed.map((c) => c.name),
    warnings: warnings.length,
    consoleErrors: errors,
  };
  writeFileSync(join(outDir, 'audio-summary.json'), JSON.stringify({ summary, checks }, null, 2));
  console.log('SUMMARY', JSON.stringify(summary));
  if (failed.length > 0) process.exitCode = 1;
} catch (err) {
  console.error('QA-AUDIO FATAL', err);
  process.exitCode = 1;
} finally {
  await browser.close();
}
