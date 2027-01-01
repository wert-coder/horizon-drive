#!/usr/bin/env node
// qa:perf — PF-00 cross-mode performance benchmark & budget gate.
//
// Measures boot/title, Free Roam (day), Endless Highway (>= 2 chunks + bridge
// with traffic), Horizon Sprint, Horizon Ring Time Trial, Garage showroom,
// Pause overlay and Game Over overlay across desktop 1440x900 / 1920x1080
// (DPR 1, high + low quality) and phone 390x844 (DPR 2, hasTouch) profiles,
// with a 4x CDP CPU throttle run and an unthrottled run. Also reads dist/ and
// public/models/*.glb sizes straight from disk.
//
// Usage:
//   npm run preview        # serves dist on http://127.0.0.1:4173
//   npm run qa:perf        # or: node scripts/qa-perf.mjs [url]
//
// Options:
//   --quick                 subset run (2 profiles, core scenarios)
//   --record[=path]         record measurements; budgets are reported but not
//                           gated (still exits non-zero on invalid scenarios
//                           or console errors); writes a JSON artifact
//   --json[=path]           write the JSON artifact (default: OS temp dir)
//   --profile=<id[,id]>     run only these profile ids
//   --scenarios=<id,...>    run only these scenarios
//   --help
//
// Exit code is non-zero on any budget failure (unless --record), scenario
// validity failure, console error/warning or page error. Written by PF-00
// (measurement only); budgets live in scripts/perf-budgets.mjs.
import { chromium } from 'playwright-core';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { cpus, homedir, loadavg, tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { BASELINE, BUDGETS, BUDGET_VERSION } from './perf-budgets.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SETTINGS_KEY = 'horizon-drive.settings.v1';
const DEFAULT_URL = 'http://127.0.0.1:4173/';

/* ------------------------------------------------------------------ */
/* CLI                                                                 */
/* ------------------------------------------------------------------ */

function printHelp() {
  console.log(`qa:perf — Horizon Drive performance benchmark (PF-00)

Usage:
  node scripts/qa-perf.mjs [url] [options]

Options:
  --quick                 subset (desktop-high-1440 + phone-throttled, core scenarios)
  --record[=path]         record mode: budgets reported, not gated; implies --json
  --json[=path]           write JSON artifact (default: OS temp dir)
  --profile=<id[,id]>     only these profiles: desktop-high-1440, desktop-high-1920,
                          desktop-low-1440, desktop-low-1920, phone-unthrottled,
                          phone-throttled
  --scenarios=<id,...>    only these scenarios: title, garage, free-roam, pause,
                          gameover, endless, sprint, ring-tt
  --help                  show this help

Default URL: ${DEFAULT_URL}`);
}

function parseArgs(argv) {
  const opts = {
    url: DEFAULT_URL,
    quick: false,
    record: false,
    json: false,
    jsonPath: null,
    profileFilter: null,
    scenarioFilter: null,
  };
  for (const arg of argv) {
    if (arg === '--help' || arg === '-h') {
      printHelp();
      process.exit(0);
    } else if (arg === '--quick') opts.quick = true;
    else if (arg === '--record') {
      opts.record = true;
      opts.json = true;
    } else if (arg.startsWith('--record=')) {
      opts.record = true;
      opts.json = true;
      opts.jsonPath = arg.slice('--record='.length);
    } else if (arg === '--json') opts.json = true;
    else if (arg.startsWith('--json=')) {
      opts.json = true;
      opts.jsonPath = arg.slice('--json='.length);
    } else if (arg.startsWith('--profile=')) {
      opts.profileFilter = arg
        .slice('--profile='.length)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (arg.startsWith('--scenarios=')) {
      opts.scenarioFilter = arg
        .slice('--scenarios='.length)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (arg.startsWith('--')) {
      console.error(`Unknown option: ${arg} (try --help)`);
      process.exit(2);
    } else {
      opts.url = arg;
    }
  }
  return opts;
}

/* ------------------------------------------------------------------ */
/* Profiles, scenarios, windows                                        */
/* ------------------------------------------------------------------ */

// v0.9 quality tier is 'low' | 'high' (default 'high'); phone profiles run the
// default persisted quality until PF-01 adds the Auto/mobile tier.
const ALL_PROFILES = [
  {
    id: 'desktop-high-1440',
    kind: 'desktop',
    width: 1440,
    height: 900,
    dpr: 1,
    hasTouch: false,
    quality: 'high',
    throttle: 1,
  },
  {
    id: 'desktop-high-1920',
    kind: 'desktop',
    width: 1920,
    height: 1080,
    dpr: 1,
    hasTouch: false,
    quality: 'high',
    throttle: 1,
  },
  {
    id: 'desktop-low-1440',
    kind: 'desktop',
    width: 1440,
    height: 900,
    dpr: 1,
    hasTouch: false,
    quality: 'low',
    throttle: 1,
  },
  {
    id: 'desktop-low-1920',
    kind: 'desktop',
    width: 1920,
    height: 1080,
    dpr: 1,
    hasTouch: false,
    quality: 'low',
    throttle: 1,
  },
  {
    id: 'phone-unthrottled',
    kind: 'phone',
    width: 390,
    height: 844,
    dpr: 2,
    hasTouch: true,
    quality: 'high',
    throttle: 1,
  },
  {
    id: 'phone-throttled',
    kind: 'phone',
    width: 390,
    height: 844,
    dpr: 2,
    hasTouch: true,
    quality: 'high',
    throttle: 4,
  },
];

const QUICK_PROFILES = ['desktop-high-1440', 'phone-throttled'];

const ALL_SCENARIOS = [
  'title',
  'garage',
  'free-roam',
  'pause',
  'gameover',
  'endless',
  'sprint',
  'ring-tt',
];
const QUICK_SCENARIOS = ['title', 'garage', 'free-roam', 'pause', 'endless'];

// Measured windows (after warm-up). Endless is always 12 s so the drive
// traverses the bridge and >= 2 streamed chunks even in --quick.
const WINDOWS = {
  title: { warmupMs: 1500, measureMs: 2500 },
  garage: { warmupMs: 1500, measureMs: 3500 },
  'free-roam': { warmupMs: 2000, measureMs: 6000 },
  pause: { warmupMs: 400, measureMs: 2500 },
  gameover: { warmupMs: 400, measureMs: 2500 },
  endless: { warmupMs: 1800, measureMs: 12000 },
  sprint: { warmupMs: 1500, measureMs: 6000 },
  'ring-tt': { warmupMs: 1500, measureMs: 6000 },
};

// Endless bridge geometry (src/shared/endless-path.ts): bridge lift runs
// s = 760..1440 (ramp 760..970, deck 970..1230, down-ramp 1230..1440).
// Starting 100 m before the ramp with full throttle + boost enters the ramp
// during the measured window and crosses the full deck inside 12 s.
const BRIDGE_RAMP_START = 760;
const BRIDGE_DECK_START = 970;
const BRIDGE_DECK_END = 1230;
const ENDLESS_START_S = 660;
const ENDLESS_START_LATERAL = undefined; // undefined -> default inner lane

// Map Sheet is an M9/M7 deliverable and does not exist in v0.9; the v0.9
// full-screen world map (KeyM, Free Roam) is a different overlay and is not
// asserted here. Annotated in every report as skipped.
const SKIPPED_SCENARIOS = [
  {
    id: 'map-sheet',
    reason: 'M9 Map Sheet not present in v0.9 (full-screen KeyM world map exists; tracked for M9/M7)',
  },
];

/* ------------------------------------------------------------------ */
/* Small utilities                                                     */
/* ------------------------------------------------------------------ */

const r1 = (v) => (Number.isFinite(v) ? Math.round(v * 10) / 10 : null);
const r2 = (v) => (Number.isFinite(v) ? Math.round(v * 100) / 100 : null);
const r3 = (v) => (Number.isFinite(v) ? Math.round(v * 1000) / 1000 : null);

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
    for (const dir of readdirSync(root)
      .filter((d) => d.startsWith('chromium-'))
      .sort()
      .reverse()) {
      const candidates = [
        join(
          root,
          dir,
          'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
        ),
        join(
          root,
          dir,
          'chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
        ),
        join(root, dir, 'chrome-linux/chrome'),
      ];
      for (const candidate of candidates) if (existsSync(candidate)) return candidate;
    }
  }
  return undefined;
}

function formatBytes(n) {
  if (!Number.isFinite(n)) return '—';
  if (n >= 1024 * 1024) return `${(n / 1048576).toFixed(2)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${n} B`;
}

function formatMetric(key, value) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  if (key.endsWith('Bytes')) return formatBytes(value);
  if (key.endsWith('Fps')) return value.toFixed(1);
  if (key.endsWith('Ms')) return value.toFixed(key.includes('Max') || key === 'maxMs' ? 1 : 2);
  if (key.endsWith('PerSec')) return `${value.toFixed(2)}/s`;
  if (key === 'renderScale') return value.toFixed(2);
  if (key === 'heapMB') return value.toFixed(1);
  if (Number.isInteger(value)) return String(value);
  return value.toFixed(2);
}

function formatBudget(spec) {
  if (!spec || (spec.min === undefined && spec.max === undefined)) return '—';
  if (spec.min !== undefined && spec.max !== undefined) {
    return `${formatMetric('', spec.min)}..${formatMetric('', spec.max)}`;
  }
  if (spec.min !== undefined) return `>= ${formatMetric('', spec.min)}`;
  return `<= ${formatMetric('', spec.max)}`;
}

function formatDelta(measured, base) {
  if (!Number.isFinite(measured) || !Number.isFinite(base) || base === 0) return '—';
  const pct = ((measured - base) / Math.abs(base)) * 100;
  const sign = pct >= 0 ? '+' : '';
  return `${sign}${pct.toFixed(1)}%`;
}

/* ------------------------------------------------------------------ */
/* Disk sizes: dist/ + public/models/*.glb                             */
/* ------------------------------------------------------------------ */

function measureBundle() {
  const distDir = join(ROOT, 'dist');
  const indexHtml = join(distDir, 'index.html');
  if (!existsSync(indexHtml)) {
    throw new Error('dist/index.html not found — run `npm run build` first');
  }
  const groups = {
    js: { rawBytes: 0, gzipBytes: 0, files: [] },
    css: { rawBytes: 0, gzipBytes: 0, files: [] },
    html: { rawBytes: 0, gzipBytes: 0, files: [] },
    other: { rawBytes: 0, gzipBytes: 0, files: [] },
  };
  const addFile = (filePath, label, group) => {
    const buf = readFileSync(filePath);
    const gz = gzipSync(buf, { level: 9 }).length;
    groups[group].rawBytes += buf.length;
    groups[group].gzipBytes += gz;
    groups[group].files.push({ name: label, rawBytes: buf.length, gzipBytes: gz });
  };
  addFile(indexHtml, 'index.html', 'html');
  const assetsDir = join(distDir, 'assets');
  if (existsSync(assetsDir)) {
    for (const name of readdirSync(assetsDir).sort()) {
      const filePath = join(assetsDir, name);
      if (!statSync(filePath).isFile()) continue;
      const ext = extname(name).toLowerCase();
      const group = ext === '.js' || ext === '.mjs' ? 'js' : ext === '.css' ? 'css' : ext === '.html' ? 'html' : 'other';
      addFile(filePath, `assets/${name}`, group);
    }
  }
  const modelsDir = join(ROOT, 'public', 'models');
  const glbFiles = [];
  if (existsSync(modelsDir)) {
    for (const name of readdirSync(modelsDir).sort()) {
      if (!name.toLowerCase().endsWith('.glb')) continue;
      const size = statSync(join(modelsDir, name)).size;
      glbFiles.push({ name, bytes: size });
    }
  }
  const glbTotalBytes = glbFiles.reduce((acc, f) => acc + f.bytes, 0);
  const glbLargestBytes = glbFiles.reduce((acc, f) => Math.max(acc, f.bytes), 0);
  return {
    measured: {
      jsRawBytes: groups.js.rawBytes,
      jsGzipBytes: groups.js.gzipBytes,
      cssRawBytes: groups.css.rawBytes,
      cssGzipBytes: groups.css.gzipBytes,
      htmlRawBytes: groups.html.rawBytes,
      htmlGzipBytes: groups.html.gzipBytes,
      otherRawBytes: groups.other.rawBytes,
      glbTotalBytes,
      glbLargestBytes,
      glbCount: glbFiles.length,
    },
    files: {
      js: groups.js.files,
      css: groups.css.files,
      html: groups.html.files,
      other: groups.other.files,
      glb: glbFiles,
    },
  };
}

/* ------------------------------------------------------------------ */
/* In-page helpers (serialized into the browser)                      */
/* ------------------------------------------------------------------ */

const INIT_SETTINGS = ({ key, quality }) => {
  try {
    window.localStorage.setItem(key, JSON.stringify({ quality }));
  } catch {
    /* storage unavailable */
  }
};

const INIT_LONG_TASKS = () => {
  window.__perfLongTasks = [];
  try {
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        window.__perfLongTasks.push({ start: entry.startTime, duration: entry.duration });
      }
    });
    observer.observe({ entryTypes: ['longtask'] });
  } catch {
    /* longtask unsupported */
  }
};

// QA driving aid: hold the lane the car starts in, follow the road and keep
// a safe gap behind traffic using synthetic keyboard events (the real Input
// path, like a player driving). Keeps the benchmark car on asphalt and out
// of crashes so every recorded run measures the same driving workload.
const AUTODRIVE_START = ({ mode, boost }) => {
  const hd = window.__HD__;
  if (!hd) return false;
  if (window.__perfAutoDrive) window.__perfAutoDrive.stop();
  const keys = { KeyW: false, KeyS: false, KeyA: false, KeyD: false, ShiftLeft: false };
  const setKey = (code, down) => {
    if (keys[code] === down) return;
    keys[code] = down;
    window.dispatchEvent(new KeyboardEvent(down ? 'keydown' : 'keyup', { code }));
  };
  const releaseAll = () => {
    for (const code of Object.keys(keys)) setKey(code, false);
  };
  const wrap = (a) => {
    while (a > Math.PI) a -= Math.PI * 2;
    while (a < -Math.PI) a += Math.PI * 2;
    return a;
  };
  // lateral offset (m) of the car from the centerline, positive to the right
  const laneOf = (px, pz, cx, cz, tx, tz) => (px - cx) * tz + (pz - cz) * -tx;
  let splineId = null;
  let lastArc = 0;
  let laneOffset = 0;
  const p0 = hd.physics();
  if (mode === 'endless') {
    const road = hd.endlessRoad(120);
    let best = 0;
    let bestD = Infinity;
    for (let i = 0; i + 1 < road.length; i += 2) {
      const d = (road[i] - p0.x) ** 2 + (road[i + 1] - p0.z) ** 2;
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    const i0 = Math.max(0, best - 2);
    const i1 = Math.min(road.length - 2, best + 2);
    const dx = road[i1] - road[i0];
    const dz = road[i1 + 1] - road[i0 + 1];
    const l = Math.hypot(dx, dz) || 1;
    laneOffset = laneOf(p0.x, p0.z, road[best], road[best + 1], dx / l, dz / l);
  } else {
    const hit = hd.roadsDebug.surfaces(p0.x, p0.z, 60)[0];
    if (hit) {
      splineId = hit.splineId;
      lastArc = hit.arc;
      laneOffset = hit.lateral;
      // Spawned on the centerline (Free Roam): pick the right-hand lane.
      if (Math.abs(laneOffset) < 0.6) laneOffset = 1.75;
    }
  }
  // Endless Highway: same-direction lane centres for overtaking lane changes.
  let lanes = null;
  if (mode === 'endless') {
    const set = new Set();
    for (const c of hd.trafficCars(true)) {
      if (c.dir === 1 && Number.isFinite(c.laneCenter)) set.add(c.laneCenter);
    }
    lanes = Array.from(set).sort((a, b) => a - b);
    if (lanes.length === 0) lanes = [2.08, 5.25, 8.42];
  }
  let laneTarget = laneOffset;
  let laneCur = laneOffset;
  const target = () => {
    const p = hd.physics();
    if (mode === 'endless') {
      const road = hd.endlessRoad(160);
      let best = 0;
      let bestD = Infinity;
      for (let i = 0; i + 1 < road.length; i += 2) {
        const d = (road[i] - p.x) ** 2 + (road[i + 1] - p.z) ** 2;
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      }
      const ahead = best + 6; // 6 * 14 m = 84 m polyline lookahead
      if (ahead + 1 >= road.length) return null;
      const i0 = Math.max(0, best - 2);
      const i1 = Math.min(road.length - 2, best + 2);
      const dx = road[i1] - road[i0];
      const dz = road[i1 + 1] - road[i0 + 1];
      const l = Math.hypot(dx, dz) || 1;
      return { x: road[ahead] + laneCur * (dz / l), z: road[ahead + 1] + laneCur * (-dx / l) };
    }
    if (!splineId) return null;
    const hits = hd.roadsDebug.surfaces(p.x, p.z, 80);
    for (const h of hits) {
      if (h.splineId === splineId && h.onPavement) {
        lastArc = h.arc;
        break;
      }
    }
    const pose = hd.roadsDebug.poseAtArc(splineId, lastArc + 26);
    if (!pose) return null;
    return { x: pose.x + laneOffset * pose.tz, z: pose.z + laneOffset * -pose.tx };
  };
  let steerDir = 0;
  const tick = () => {
    const s = hd.snapshot();
    if (s.mode !== 'playing' || !window.__perfAutoDrive) {
      releaseAll();
      steerDir = 0;
      return;
    }
    const p = hd.physics();
    const t = target();
    if (t) {
      const desired = Math.atan2(t.x - p.x, t.z - p.z);
      const err = wrap(desired - p.yaw);
      // Hysteresis: press past 0.05 rad, release under 0.025 rad or on flip.
      if (err > 0.05) steerDir = 1;
      else if (err < -0.05) steerDir = -1;
      else if (Math.abs(err) < 0.025) steerDir = 0;
    } else {
      steerDir = 0;
    }
    setKey('KeyA', steerDir > 0);
    setKey('KeyD', steerDir < 0);

    // Traffic ahead: close the throttle and brake if closing fast. On the
    // Endless Highway also change to a free lane when one is available.
    const fx = Math.sin(p.yaw);
    const fz = Math.cos(p.yaw);
    const rx = fz;
    const rz = -fx;
    const v = s.speedKph / 3.6;
    let hazard = false;
    let hard = false;
    const cars = hd.trafficCars(false);
    if (mode === 'endless') {
      const blocked = (L, horizon) => {
        for (let i = 0; i < cars.length; i++) {
          const c = cars[i];
          if (c.dir !== 1 || Math.abs(c.lateral - L) > 2.35) continue;
          const dx = c.x - p.x;
          const dz = c.z - p.z;
          const fwd = dx * fx + dz * fz;
          if (fwd < -9 || fwd > 95) continue;
          if (fwd < 0) return true;
          const closing = Math.max(0, v - c.speed * Math.cos(c.yaw - p.yaw));
          if (fwd < 8 + closing * horizon) return true;
        }
        return false;
      };
      if (blocked(laneTarget, 1.7)) {
        let bestL = null;
        for (const L of lanes) {
          if (blocked(L, 1.4)) continue;
          if (bestL === null || Math.abs(L - laneCur) < Math.abs(bestL - laneCur)) bestL = L;
        }
        if (bestL !== null) laneTarget = bestL;
      }
      if (blocked(laneTarget, 1.2)) {
        hazard = true;
        let gap = Infinity;
        let close = 0;
        for (let i = 0; i < cars.length; i++) {
          const c = cars[i];
          if (c.dir !== 1 || Math.abs(c.lateral - laneTarget) > 2.35) continue;
          const dx = c.x - p.x;
          const dz = c.z - p.z;
          const fwd = dx * fx + dz * fz;
          if (fwd < 0 || fwd > 120) continue;
          const cl = Math.max(0, v - c.speed * Math.cos(c.yaw - p.yaw));
          if (fwd < gap) {
            gap = fwd;
            close = cl;
          }
        }
        if (gap < 8 + close * 1.0) hard = true;
      }
      const dLane = laneTarget - laneCur;
      laneCur += Math.max(-0.09, Math.min(0.09, dLane));
    } else {
      for (let i = 0; i < cars.length; i++) {
        const c = cars[i];
        const dx = c.x - p.x;
        const dz = c.z - p.z;
        const fwd = dx * fx + dz * fz;
        if (fwd < 1 || fwd > 90) continue;
        const lat = dx * rx + dz * rz;
        if (Math.abs(lat) > 2.35) continue;
        const closing = Math.max(0, v - c.speed * Math.cos(c.yaw - p.yaw));
        if (fwd < 14 + closing * 1.8) {
          hazard = true;
          if (fwd < 9 + closing * 1.1) hard = true;
        }
      }
    }
    setKey('KeyW', !hazard);
    setKey('KeyS', hard);
    setKey('ShiftLeft', !!boost && !hazard);
  };
  const timer = setInterval(tick, 25);
  window.__perfAutoDrive = {
    laneOffset,
    stop() {
      clearInterval(timer);
      releaseAll();
      window.__perfAutoDrive = null;
    },
  };
  tick();
  return true;
};

const AUTODRIVE_STOP = () => {
  if (window.__perfAutoDrive) window.__perfAutoDrive.stop();
};

async function measureWindow(page, durationMs) {
  return page.evaluate(async (duration) => {
    const hd = window.__HD__;
    if (!hd) throw new Error('__HD__ missing');
    if (Array.isArray(window.__perfLongTasks)) window.__perfLongTasks.length = 0;
    const pre = hd.perfDebug();
    return await new Promise((resolve, reject) => {
      try {
        const deltas = [];
        let start = 0;
        let last = 0;
        const tick = (now) => {
          if (start === 0) {
            start = now;
            last = now;
            requestAnimationFrame(tick);
            return;
          }
          deltas.push(now - last);
          last = now;
          if (now - start < duration) {
            requestAnimationFrame(tick);
            return;
          }
          const post = hd.perfDebug();
          const measuredMs = now - start;
          const n = deltas.length;
          const sorted = deltas.slice().sort((a, b) => a - b);
          const rank = (q) => sorted[Math.min(n - 1, Math.max(0, Math.ceil(q * n) - 1))];
          let sum = 0;
          let over33 = 0;
          let over50 = 0;
          for (let i = 0; i < n; i++) {
            const d = deltas[i];
            sum += d;
            if (d > 33) over33++;
            if (d > 50) over50++;
          }
          const avgMs = n > 0 ? sum / n : 0;
          const p50Ms = n > 0 ? rank(0.5) : 0;
          const p95Ms = n > 0 ? rank(0.95) : 0;
          const p99Ms = n > 0 ? rank(0.99) : 0;
          const maxMs = n > 0 ? sorted[n - 1] : 0;
          const rawLong = Array.isArray(window.__perfLongTasks) ? window.__perfLongTasks : [];
          let long50 = 0;
          let long100 = 0;
          let longMaxMs = 0;
          for (const lt of rawLong) {
            if (lt.duration > 50) long50++;
            if (lt.duration > 100) long100++;
            if (lt.duration > longMaxMs) longMaxMs = lt.duration;
          }
          resolve({
            pre,
            post,
            measuredMs,
            frames: n,
            avgMs,
            p50Ms,
            p95Ms,
            p99Ms,
            maxMs,
            avgFps: avgMs > 0 ? 1000 / avgMs : 0,
            p50Fps: p50Ms > 0 ? 1000 / p50Ms : 0,
            over33,
            over50,
            longTasks: { count: rawLong.length, over50: long50, over100: long100, maxMs: longMaxMs },
          });
        };
        requestAnimationFrame(tick);
      } catch (err) {
        reject(err);
      }
    });
  }, durationMs);
}

function buildMetrics(m, probes) {
  const observed = [m.pre, m.post, ...probes].filter(Boolean);
  const maxOf = (pick) => {
    let best = 0;
    for (const p of observed) {
      const v = pick(p);
      if (typeof v === 'number' && Number.isFinite(v) && v > best) best = v;
    }
    return best;
  };
  const minOf = (pick, fallback) => {
    let best = fallback;
    for (const p of observed) {
      const v = pick(p);
      if (typeof v === 'number' && Number.isFinite(v)) best = Math.min(best, v);
    }
    return best;
  };
  const heapSamples = observed.map((p) => p.memory?.usedMB).filter((v) => Number.isFinite(v));
  const heapMB = heapSamples.length > 0 ? Math.max(...heapSamples) : null;
  const seconds = Math.max(0.001, m.measuredMs / 1000);
  const hudDelta = (field) => (m.post?.hud?.[field] ?? 0) - (m.pre?.hud?.[field] ?? 0);
  const hudUpdates = hudDelta('updates');
  const gaugeDraws = hudDelta('gaugeDraws');
  const mapDraws = hudDelta('mapDraws');
  const preEndless = m.pre?.endless ?? null;
  const postEndless = m.post?.endless ?? null;
  const endlessActive = !!(postEndless && postEndless.active);
  return {
    frames: m.frames,
    measuredMs: r1(m.measuredMs),
    avgFps: r1(m.avgFps),
    p50Fps: r1(m.p50Fps),
    p95Ms: r2(m.p95Ms),
    p99Ms: r2(m.p99Ms),
    maxMs: r2(m.maxMs),
    over33: m.over33,
    over50: m.over50,
    calls: maxOf((p) => p.render?.calls),
    triangles: maxOf((p) => p.render?.triangles),
    programs: maxOf((p) => p.render?.programs),
    textures: maxOf((p) => p.render?.textures),
    geometries: maxOf((p) => p.render?.geometries),
    renderScale: r2(minOf((p) => p.render?.renderScale, 1)),
    long50: m.longTasks.over50,
    long100: m.longTasks.over100,
    longMaxMs: r1(m.longTasks.maxMs),
    heapMB: heapMB === null ? null : r1(heapMB),
    hudUpdates,
    hudPerSec: r2(hudUpdates / seconds),
    gaugeDraws,
    gaugePerSec: r2(gaugeDraws / seconds),
    mapDraws,
    mapPerSec: r2(mapDraws / seconds),
    mapBuildsDelta: hudDelta('mapBuilds'),
    mapCacheHitsDelta: hudDelta('mapCacheHits'),
    chunkSliceMs: endlessActive ? postEndless.chunkSliceMs : null,
    chunkOverBudgetMs: endlessActive ? r2(postEndless.chunkSliceMs - postEndless.budgetMs) : null,
    chunkBudgetMs: endlessActive ? postEndless.budgetMs : null,
    tileRebuildMaxMs: endlessActive ? postEndless.tileRebuildMaxMs : null,
    chunks: endlessActive ? postEndless.chunks : null,
    chunkBuildsDelta:
      endlessActive && preEndless ? postEndless.chunkBuilds - preEndless.chunkBuilds : null,
    sStart: preEndless ? preEndless.s : null,
    sEnd: postEndless ? postEndless.s : null,
    sTravelM:
      preEndless && postEndless ? r1(postEndless.s - preEndless.s) : null,
    visibleCars: endlessActive ? postEndless.visibleCars : null,
    cars: endlessActive ? postEndless.cars : null,
  };
}

async function measureScenario(page, win) {
  await page.waitForTimeout(win.warmupMs);
  const m = await measureWindow(page, win.measureMs);
  const probes = [];
  for (let i = 0; i < 2; i++) {
    await page.waitForTimeout(150);
    const probe = await page.evaluate(() => window.__HD__?.perfDebug?.() ?? null);
    if (probe) probes.push(probe);
  }
  return { m, probes, metrics: buildMetrics(m, probes) };
}

/* ------------------------------------------------------------------ */
/* Page interaction helpers                                            */
/* ------------------------------------------------------------------ */

async function clickAction(page, action, view, timeout = 10000) {
  const selector = `[data-view="${view}"] button[data-action="${action}"]:visible`;
  const button = page.locator(selector).first();
  await button.waitFor({ state: 'visible', timeout });
  await button.click({ timeout });
}

async function viewIsActive(page, view) {
  return page.evaluate(
    (v) => {
      const el = document.querySelector(`[data-view="${v}"]`);
      return !!el && el.classList.contains('hd-active');
    },
    view,
  );
}

async function waitTitleInteractive(page, timeout = 45000) {
  await page.waitForFunction(
    () => {
      const hd = window.__HD__;
      const title = document.querySelector('[data-view="title"]');
      return (
        !!hd &&
        !!title &&
        title.classList.contains('hd-active') &&
        hd.perfDebug().boot.titleInteractive !== null
      );
    },
    null,
    { timeout },
  );
}

async function reloadToTitle(page) {
  await page.reload({ waitUntil: 'load', timeout: 60000 });
  await waitTitleInteractive(page);
}

async function ensureTitle(page) {
  const state = await page.evaluate(() => {
    const s = window.__HD__?.snapshot?.();
    if (!s) return null;
    const active = (v) => {
      const el = document.querySelector(`[data-view="${v}"]`);
      return !!el && el.classList.contains('hd-active');
    };
    return {
      mode: s.mode,
      titleActive: active('title'),
      garageActive: active('garage'),
      pauseActive: active('pause'),
      gameoverActive: active('gameover'),
    };
  });
  if (state && state.mode === 'title' && state.titleActive) return;
  try {
    if (state && state.garageActive) {
      await clickAction(page, 'garage-back', 'garage', 5000);
      await page.waitForFunction(
        () => !!document.querySelector('[data-view="title"].hd-active'),
        null,
        { timeout: 6000 },
      );
    } else if (state && state.gameoverActive) {
      await clickAction(page, 'gameover-title', 'gameover', 5000);
      await page.waitForFunction(
        () => !!document.querySelector('[data-view="title"].hd-active'),
        null,
        { timeout: 6000 },
      );
    } else if (state && (state.mode === 'playing' || state.mode === 'paused')) {
      if (state.mode === 'playing') {
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'paused', null, {
          timeout: 4000,
        });
      }
      if (!(await viewIsActive(page, 'pause'))) {
        // Settings or another sub-view is open: fall back to a reload.
        await reloadToTitle(page);
        return;
      }
      await clickAction(page, 'quit', 'pause', 5000);
      await page.waitForFunction(
        () => !!document.querySelector('[data-view="title"].hd-active'),
        null,
        { timeout: 6000 },
      );
    } else if (state && state.mode === 'wasted') {
      await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'gameover', null, {
        timeout: 8000,
      });
      await clickAction(page, 'gameover-title', 'gameover', 6000);
      await page.waitForFunction(
        () => !!document.querySelector('[data-view="title"].hd-active'),
        null,
        { timeout: 6000 },
      );
    } else {
      await reloadToTitle(page);
    }
  } catch {
    await reloadToTitle(page);
  }
}

async function ensurePrewarm(page, ctx) {
  if (ctx.prewarm) return ctx.prewarm;
  let result;
  try {
    await page.waitForFunction(
      () => {
        const g = window.__HD__?.garagePreviewState?.();
        return !!g && g.models >= 4 && g.pending === 0;
      },
      null,
      { timeout: 45000 },
    );
    await page.waitForTimeout(400); // debounce: compileShowroom runs 90 ms after last attach
    const g = await page.evaluate(() => window.__HD__.garagePreviewState());
    result = { models: g.models, pending: g.pending, timedOut: false };
  } catch {
    const g = await page.evaluate(
      () => window.__HD__?.garagePreviewState?.() ?? { models: 0, pending: 0 },
    );
    result = { models: g.models, pending: g.pending, timedOut: true };
  }
  ctx.prewarm = result;
  return result;
}

/* ------------------------------------------------------------------ */
/* Scenario runners                                                    */
/* ------------------------------------------------------------------ */

async function runTitle(page, profile, win, ctx) {
  await ensurePrewarm(page, ctx);
  const { metrics } = await measureScenario(page, win);
  const end = await page.evaluate(() => {
    const s = window.__HD__.snapshot();
    const title = document.querySelector('[data-view="title"]');
    const btn = document.querySelector('[data-view="title"] button[data-action="new"]');
    return {
      mode: s.mode,
      titleActive: !!title && title.classList.contains('hd-active'),
      newVisible: !!btn && btn.offsetParent !== null,
    };
  });
  const boot = ctx.bootInfo;
  const valid =
    !!boot &&
    boot.titleVisible &&
    end.mode === 'title' &&
    end.titleActive &&
    end.newVisible &&
    boot.marks.titleInteractive !== null;
  return {
    metrics: {
      ...metrics,
      bootTitleMs: r1(boot?.marks?.titleInteractive ?? NaN),
    },
    valid,
    validity: `mode=${end.mode} title=${end.titleActive} newBtn=${end.newVisible} prewarm=${ctx.prewarm.models}/${ctx.prewarm.pending}${ctx.prewarm.timedOut ? ' (timeout)' : ''}`,
    detail: {
      boot: boot?.marks ?? null,
      externalTitleMs: boot?.externalTitleMs ?? null,
      navigation: boot?.navigation ?? null,
      prewarm: ctx.prewarm,
    },
  };
}

async function runGarage(page, profile, win, ctx) {
  await ensureTitle(page);
  await ensurePrewarm(page, ctx);
  await clickAction(page, 'garage', 'title');
  await page.waitForFunction(
    () => {
      const g = window.__HD__?.garagePreviewState?.();
      const view = document.querySelector('[data-view="garage"]');
      return (
        !!g &&
        g.activeScene === 'showroom' &&
        g.modelLoaded === true &&
        !!view &&
        view.classList.contains('hd-active')
      );
    },
    null,
    { timeout: 20000 },
  );
  const { metrics } = await measureScenario(page, win);
  const end = await page.evaluate(() => {
    const s = window.__HD__.snapshot();
    const g = s.garagePreview;
    const view = document.querySelector('[data-view="garage"]');
    return {
      activeScene: g.activeScene,
      visible: g.visible,
      modelLoaded: g.modelLoaded,
      models: g.models,
      pending: g.pending,
      garageView: !!view && view.classList.contains('hd-active'),
      vehicleId: g.vehicleId,
      calls: g.calls,
      triangles: g.triangles,
    };
  });
  const valid =
    end.activeScene === 'showroom' &&
    end.garageView &&
    end.modelLoaded === true &&
    end.visible === true;
  await clickAction(page, 'garage-back', 'garage');
  await page.waitForFunction(
    () => !!document.querySelector('[data-view="title"].hd-active'),
    null,
    { timeout: 8000 },
  );
  return {
    metrics,
    valid,
    validity: `scene=${end.activeScene} view=${end.garageView} model=${end.modelLoaded} visible=${end.visible} models=${end.models} pending=${end.pending}`,
    detail: end,
  };
}

async function runFreeRoam(page, profile, win, ctx) {
  await ensureTitle(page);
  await clickAction(page, 'new', 'title');
  await page.waitForFunction(
    () => {
      const s = window.__HD__?.snapshot?.();
      return !!s && s.mode === 'playing' && s.world === 'static';
    },
    null,
    { timeout: 12000 },
  );
  await page.evaluate(() => window.__HD__.setTime(10.5));
  await page.waitForTimeout(200);
  const start = await page.evaluate(() => {
    const s = window.__HD__.snapshot();
    return { pos: s.pos, distanceKm: s.distanceKm, hp: s.hp };
  });
  await page.evaluate(AUTODRIVE_START, { mode: 'road', boost: false });
  const { metrics } = await measureScenario(page, win);
  const end = await page.evaluate(() => {
    const s = window.__HD__.snapshot();
    return {
      mode: s.mode,
      world: s.world,
      playMode: s.playMode,
      speedKph: s.speedKph,
      distanceKm: s.distanceKm,
      hp: s.hp,
      wrecked: s.wrecked,
      damage: s.damage,
      pos: s.pos,
      timeOfDay: s.timeOfDay,
      sessionTime: s.sessionTime,
      cameraMode: s.cameraMode,
    };
  });
  await page.evaluate(AUTODRIVE_STOP);
  const movedM = Math.hypot(end.pos[0] - start.pos[0], end.pos[2] - start.pos[2]);
  const valid =
    end.mode === 'playing' &&
    end.world === 'static' &&
    end.playMode === 'free' &&
    movedM > 20 &&
    end.speedKph > 10;
  const notes = [];
  if (end.mode !== 'playing') notes.push(`run left playing (mode=${end.mode})`);
  return {
    metrics,
    valid,
    validity: `mode=${end.mode} world=${end.world} speed=${end.speedKph} km/h moved=${r1(movedM)} m hp=${end.hp} time=${end.timeOfDay}`,
    detail: {
      ...end,
      movedM: r1(movedM),
      hpStart: start.hp,
      sessionTimeStart: undefined,
    },
    note: notes.join('; '),
  };
}

async function runPause(page, profile, win, ctx) {
  let state = await page.evaluate(() => {
    const s = window.__HD__?.snapshot?.();
    return s ? { mode: s.mode, wrecked: s.wrecked, hp: s.hp } : null;
  });
  if (!state || state.mode !== 'playing') {
    await ensureTitle(page);
    await clickAction(page, 'new', 'title');
    await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'playing', null, {
      timeout: 12000,
    });
    await page.waitForTimeout(300);
  }
  await page.keyboard.press('Escape');
  await page.waitForFunction(
    () => {
      const s = window.__HD__?.snapshot?.();
      const pause = document.querySelector('[data-view="pause"]');
      return !!s && s.mode === 'paused' && !!pause && pause.classList.contains('hd-active');
    },
    null,
    { timeout: 8000 },
  );
  const { metrics } = await measureScenario(page, win);
  const end = await page.evaluate(() => {
    const s = window.__HD__.snapshot();
    const pause = document.querySelector('[data-view="pause"]');
    const hud = document.getElementById('hud');
    return {
      mode: s.mode,
      paused: s.sessionFlags?.paused === true,
      pauseView: !!pause && pause.classList.contains('hd-active'),
      hudVisible: !!hud && hud.classList.contains('visible'),
      runMode: s.playMode,
    };
  });
  const valid = end.mode === 'paused' && end.pauseView === true;
  try {
    await clickAction(page, 'resume', 'pause', 5000);
  } catch {
    await page.keyboard.press('Escape');
  }
  await page
    .waitForFunction(() => window.__HD__?.snapshot().mode === 'playing', null, { timeout: 8000 })
    .catch(() => {});
  return {
    metrics,
    valid,
    validity: `mode=${end.mode} pauseView=${end.pauseView} hud=${end.hudVisible} run=${end.runMode}`,
    detail: end,
  };
}

async function runGameover(page, profile, win, ctx) {
  let state = await page.evaluate(() => {
    const s = window.__HD__?.snapshot?.();
    return s ? { mode: s.mode, wrecked: s.wrecked, hp: s.hp } : null;
  });
  const knownModes = ['playing', 'paused', 'wasted', 'gameover'];
  if (!state || !knownModes.includes(state.mode)) {
    await ensureTitle(page);
    await clickAction(page, 'new', 'title');
    await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'playing', null, {
      timeout: 12000,
    });
    state = await page.evaluate(() => {
      const s = window.__HD__.snapshot();
      return { mode: s.mode, wrecked: s.wrecked, hp: s.hp };
    });
  }
  let trigger = 'existing';
  if (state.mode === 'paused') {
    await page.keyboard.press('Escape');
    await page
      .waitForFunction(() => window.__HD__?.snapshot().mode === 'playing', null, { timeout: 5000 })
      .catch(() => {});
    state = await page.evaluate(() => {
      const s = window.__HD__.snapshot();
      return { mode: s.mode, wrecked: s.wrecked, hp: s.hp };
    });
  }
  if (state.mode === 'playing' && !state.wrecked) {
    trigger = 'setHp(0)';
    await page.evaluate(() => {
      window.__HD__.setHp(0);
    });
  }
  await page.waitForFunction(
    () => {
      const s = window.__HD__?.snapshot?.();
      const view = document.querySelector('[data-view="gameover"]');
      return !!s && s.mode === 'gameover' && !!view && view.classList.contains('hd-active');
    },
    null,
    { timeout: 15000 },
  );
  const { metrics } = await measureScenario(page, win);
  const end = await page.evaluate(() => {
    const s = window.__HD__.snapshot();
    const view = document.querySelector('[data-view="gameover"]');
    const hud = document.getElementById('hud');
    return {
      mode: s.mode,
      gameOver: s.gameOver === true,
      gameOverView: !!view && view.classList.contains('hd-active'),
      wastedActive: s.wasted?.active === true,
      hasSummary: !!s.gameOverSummary,
      hudVisible: !!hud && hud.classList.contains('visible'),
      runMode: s.gameOverSummary?.runMode ?? null,
    };
  });
  const valid =
    end.mode === 'gameover' &&
    end.gameOver &&
    end.gameOverView &&
    end.hasSummary &&
    !end.wastedActive;
  await clickAction(page, 'gameover-title', 'gameover', 6000);
  await page.waitForFunction(
    () => !!document.querySelector('[data-view="title"].hd-active'),
    null,
    { timeout: 8000 },
  );
  return {
    metrics,
    valid,
    validity: `mode=${end.mode} view=${end.gameOverView} summary=${end.hasSummary} wasted=${end.wastedActive} hud=${end.hudVisible} trigger=${trigger}`,
    detail: { ...end, trigger },
  };
}

async function runEndless(page, profile, win, ctx) {
  await ensureTitle(page);
  await clickAction(page, 'endless', 'title');
  await page.waitForFunction(
    () => {
      const s = window.__HD__?.snapshot?.();
      return !!s && s.mode === 'playing' && s.world === 'endless' && s.endless?.active === true;
    },
    null,
    { timeout: 12000 },
  );
  await page.evaluate(
    ({ s, lateral }) => {
      if (lateral === undefined || lateral === null) window.__HD__.endlessStart(s);
      else window.__HD__.endlessStart(s, lateral);
    },
    { s: ENDLESS_START_S, lateral: ENDLESS_START_LATERAL },
  );
  await page.waitForTimeout(200);
  await page.evaluate(AUTODRIVE_START, { mode: 'endless', boost: true });
  const { m, metrics } = await measureScenario(page, win);
  const endSnap = await page.evaluate(() => {
    const s = window.__HD__.snapshot();
    return {
      mode: s.mode,
      world: s.world,
      active: s.endless?.active === true,
      s: s.endless?.s,
      chunks: s.endless?.chunks,
      chunkSliceMs: s.endless?.chunkSliceMs,
      budgetMs: s.endless?.budgetMs,
      cars: s.endless?.cars,
      visibleCars: s.endless?.visibleCars,
      speedKph: s.speedKph,
      hp: s.hp,
      damage: s.damage,
      wrecked: s.wrecked,
      surface: s.surface,
      lateral: s.endless?.lateral,
    };
  });
  await page.evaluate(AUTODRIVE_STOP);
  const sStart = m.pre?.endless?.s ?? null;
  const sEnd = m.post?.endless?.s ?? null;
  const chunksBuilt = metrics.chunkBuildsDelta ?? 0;
  const enteredBridge = sStart !== null && sStart <= BRIDGE_RAMP_START;
  const crossedDeck =
    sStart !== null && sEnd !== null && sEnd >= BRIDGE_DECK_END && sStart <= BRIDGE_DECK_START;
  const valid =
    endSnap.mode === 'playing' &&
    endSnap.world === 'endless' &&
    endSnap.active &&
    (endSnap.chunks ?? 0) >= 2 &&
    chunksBuilt >= 2 &&
    crossedDeck &&
    enteredBridge;
  const notes = [];
  if (!enteredBridge) notes.push(`window started at s=${sStart} (after bridge ramp ${BRIDGE_RAMP_START})`);
  if (!crossedDeck) notes.push(`did not traverse full bridge deck ${BRIDGE_DECK_START}..${BRIDGE_DECK_END} (s ${sStart} -> ${sEnd})`);
  if (endSnap.mode !== 'playing') notes.push(`run left playing (mode=${endSnap.mode}, hp=${endSnap.hp})`);
  let leftToTitle = false;
  if (endSnap.mode === 'playing' || endSnap.mode === 'paused') {
    await ensureTitle(page).catch(() => {});
    leftToTitle = true;
  } else {
    await ensureTitle(page).catch(() => {});
  }
  return {
    metrics,
    valid,
    validity: `mode=${endSnap.mode} s ${sStart} -> ${sEnd} (${metrics.sTravelM} m) chunks=${endSnap.chunks} built=${chunksBuilt} cars=${endSnap.visibleCars}/${endSnap.cars} speed=${endSnap.speedKph} km/h hp=${endSnap.hp} slice=${metrics.chunkSliceMs}/${metrics.chunkBudgetMs} ms${leftToTitle ? '' : ''}`,
    detail: {
      ...endSnap,
      sStart,
      sEnd,
      enteredBridge,
      crossedDeck,
      chunksBuilt,
      damage: endSnap.damage,
    },
    note: notes.join('; '),
  };
}

async function runSprint(page, profile, win, ctx) {
  await ensureTitle(page);
  await clickAction(page, 'sprint', 'title');
  await page.waitForFunction(
    () => {
      const s = window.__HD__?.snapshot?.();
      return !!s && s.mode === 'playing' && s.sprint?.status === 'running';
    },
    null,
    { timeout: 12000 },
  );
  await page.evaluate(AUTODRIVE_START, { mode: 'road', boost: true });
  const { metrics } = await measureScenario(page, win);
  const end = await page.evaluate(() => {
    const s = window.__HD__.snapshot();
    return {
      mode: s.mode,
      world: s.world,
      status: s.sprint?.status,
      gateIndex: s.sprint?.gateIndex,
      gateCount: s.sprint?.gateCount,
      elapsed: s.sprint?.elapsed,
      courseId: s.sprint?.courseId,
      speedKph: s.speedKph,
      hp: s.hp,
      damage: s.damage,
    };
  });
  await page.evaluate(AUTODRIVE_STOP);
  const valid =
    end.mode === 'playing' &&
    end.world === 'static' &&
    end.status === 'running' &&
    end.courseId !== null;
  await ensureTitle(page).catch(() => {});
  return {
    metrics,
    valid,
    validity: `mode=${end.mode} world=${end.world} status=${end.status} gate=${end.gateIndex}/${end.gateCount} elapsed=${r1(end.elapsed)} s speed=${end.speedKph} km/h`,
    detail: end,
  };
}

async function runRingTT(page, profile, win, ctx) {
  await ensureTitle(page);
  await clickAction(page, 'time-trial', 'title');
  await page.waitForFunction(
    () => {
      const s = window.__HD__?.snapshot?.();
      return !!s && s.mode === 'playing' && s.world === 'circuit' && s.race?.phase === 'racing';
    },
    null,
    { timeout: 20000 },
  );
  await page.keyboard.down('KeyW');
  const { metrics } = await measureScenario(page, win);
  const end = await page.evaluate(() => {
    const s = window.__HD__.snapshot();
    return {
      mode: s.mode,
      world: s.world,
      phase: s.race?.phase,
      lap: s.race?.lap,
      totalLaps: s.race?.totalLaps,
      elapsed: s.race?.elapsed,
      speedKph: s.speedKph,
      hp: s.hp,
      damage: s.damage,
      surface: s.surface,
    };
  });
  await page.keyboard.up('KeyW');
  const valid =
    end.mode === 'playing' &&
    end.world === 'circuit' &&
    end.phase === 'racing';
  return {
    metrics,
    valid,
    validity: `mode=${end.mode} world=${end.world} phase=${end.phase} lap=${end.lap}/${end.totalLaps} speed=${end.speedKph} km/h`,
    detail: end,
  };
}

const SCENARIO_RUNNERS = {
  title: runTitle,
  garage: runGarage,
  'free-roam': runFreeRoam,
  pause: runPause,
  gameover: runGameover,
  endless: runEndless,
  sprint: runSprint,
  'ring-tt': runRingTT,
};

/* ------------------------------------------------------------------ */
/* Profile driver                                                      */
/* ------------------------------------------------------------------ */

function attachIssueCollectors(page, issues, profileId) {
  page.on('console', (m) => {
    if (m.type() !== 'error' && m.type() !== 'warning') return;
    issues.push({ profile: profileId, kind: m.type(), text: m.text() });
  });
  page.on('pageerror', (e) => {
    issues.push({ profile: profileId, kind: 'pageerror', text: e.message });
  });
}

async function runProfile(browser, profile, scenarioIds, quick, issues) {
  const context = await browser.newContext({
    viewport: { width: profile.width, height: profile.height },
    deviceScaleFactor: profile.dpr,
    hasTouch: profile.hasTouch,
    isMobile: profile.kind === 'phone',
  });
  await context.addInitScript(INIT_SETTINGS, { key: SETTINGS_KEY, quality: profile.quality });
  await context.addInitScript(INIT_LONG_TASKS);
  const page = await context.newPage();
  attachIssueCollectors(page, issues, profile.id);
  let cdp = null;
  if (profile.throttle > 1) {
    cdp = await context.newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: profile.throttle });
  }

  const result = {
    id: profile.id,
    kind: profile.kind,
    viewport: { width: profile.width, height: profile.height },
    dpr: profile.dpr,
    hasTouch: profile.hasTouch,
    quality: profile.quality,
    cpuThrottle: profile.throttle,
    boot: null,
    scenarios: {},
  };
  const ctx = { bootInfo: null, prewarm: null };

  // Initial load: boot timings + title interactive.
  const wallStart = performance.now();
  await page.goto(globalUrl, { waitUntil: 'load', timeout: 60000 });
  await waitTitleInteractive(page, 45000);
  const externalTitleMs = r1(performance.now() - wallStart);
  const bootRaw = await page.evaluate(() => {
    const p = window.__HD__.perfDebug();
    const nav = performance.getEntriesByType('navigation')[0];
    const timing = nav
      ? {
          responseStart: Math.round(nav.responseStart),
          responseEnd: Math.round(nav.responseEnd),
          domContentLoaded: Math.round(nav.domContentLoadedEventEnd),
          loadEventEnd: Math.round(nav.loadEventEnd),
        }
      : null;
    const titleBtn = document.querySelector('[data-view="title"] button[data-action="new"]');
    return {
      marks: p.boot,
      quality: p.quality,
      timing,
      titleVisible: !!titleBtn && titleBtn.offsetParent !== null,
      viewport: { width: window.innerWidth, height: window.innerHeight, dpr: window.devicePixelRatio },
      selectedQuality: (() => {
        try {
          const raw = localStorage.getItem('horizon-drive.settings.v1');
          return raw ? JSON.parse(raw).quality ?? null : null;
        } catch {
          return null;
        }
      })(),
    };
  });
  ctx.bootInfo = { ...bootRaw, externalTitleMs };
  result.boot = {
    marks: bootRaw.marks,
    externalTitleMs,
    navigation: bootRaw.timing,
    titleVisible: bootRaw.titleVisible,
    quality: bootRaw.quality,
    selectedQuality: bootRaw.selectedQuality,
    viewport: bootRaw.viewport,
    metrics: {
      titleInteractiveMs: r1(bootRaw.marks.titleInteractive ?? NaN),
      scriptStartMs: r1(bootRaw.marks.scriptStart ?? NaN),
      worldReadyMs: r1(bootRaw.marks.worldReady ?? NaN),
      firstFrameMs: r1(bootRaw.marks.firstFrame ?? NaN),
      navigationToScriptMs: r1(bootRaw.marks.scriptStart ?? NaN),
    },
  };
  // Stash for budget table printing.
  result.boot.metrics.bootTitleMs = result.boot.metrics.titleInteractiveMs;

  for (const scenarioId of scenarioIds) {
    const win = WINDOWS[scenarioId];
    const runner = SCENARIO_RUNNERS[scenarioId];
    const started = performance.now();
    let record;
    try {
      const out = await runner(page, profile, win, ctx);
      record = {
        profile: profile.id,
        scenario: scenarioId,
        window: win,
        valid: !!out.valid,
        validity: out.validity ?? '',
        note: out.note ?? '',
        metrics: out.metrics ?? {},
        detail: out.detail ?? {},
        durationMs: Math.round(performance.now() - started),
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      record = {
        profile: profile.id,
        scenario: scenarioId,
        window: win,
        valid: false,
        validity: `runner error: ${message}`,
        note: '',
        metrics: {},
        detail: {},
        durationMs: Math.round(performance.now() - started),
      };
      // Best-effort recovery so later scenarios can still run.
      try {
        await reloadToTitle(page);
        ctx.prewarm = null;
      } catch {
        /* ignore */
      }
    }
    result.scenarios[scenarioId] = record;
  }

  if (cdp) {
    try {
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    } catch {
      /* ignore */
    }
  }
  await context.close();
  return result;
}

/* ------------------------------------------------------------------ */
/* Budget evaluation & reporting                                       */
/* ------------------------------------------------------------------ */

function evaluateBudget(measured, budget) {
  // Returns 'PASS' | 'FAIL' | '—'. '—' means no budget is calibrated for this
  // metric yet (record runs before calibration); it is reported, not gated.
  if (!budget) return '—';
  const hasMin = budget.min !== undefined;
  const hasMax = budget.max !== undefined;
  if (!hasMin && !hasMax) return '—';
  if (measured === null || measured === undefined || !Number.isFinite(measured)) return 'FAIL';
  if (hasMin && measured < budget.min) return 'FAIL';
  if (hasMax && measured > budget.max) return 'FAIL';
  return 'PASS';
}

function collectScenarioBudgets(profile, scenarioId) {
  // One effective gate per metric: profile/scenario budgets first, then
  // streaming and desktop hard ceilings are folded in by tightening the
  // bound (never loosening it), so a metric listed in more than one scope is
  // evaluated once and still honours every applicable gate.
  const merged = new Map();
  const add = (scope, key, spec) => {
    if (!spec) return;
    const existing = merged.get(key);
    if (!existing) {
      merged.set(key, { scope, key, spec: { ...spec } });
      return;
    }
    const prev = existing.spec;
    const next = { ...prev };
    if (spec.min !== undefined) next.min = prev.min === undefined ? spec.min : Math.max(prev.min, spec.min);
    if (spec.max !== undefined) next.max = prev.max === undefined ? spec.max : Math.min(prev.max, spec.max);
    const noteParts = [prev.note, spec.note ? `${scope}: ${spec.note}` : null].filter(Boolean);
    if (noteParts.length) next.note = noteParts.join(' · ');
    existing.spec = next;
    if (existing.scope !== scope && existing.scope !== 'hard+profile') {
      existing.scope = existing.scope === 'profile' && scope === 'hard' ? 'hard' : `${existing.scope}+${scope}`;
    }
  };
  const profileBudgets = BUDGETS.profiles?.[profile.id];
  const scenarioBudgets = profileBudgets?.scenarios?.[scenarioId] ?? {};
  for (const [key, spec] of Object.entries(scenarioBudgets)) {
    add('profile', key, spec);
  }
  if (scenarioId === 'endless') {
    for (const [key, spec] of Object.entries(BUDGETS.streaming?.endless ?? {})) {
      add('streaming', key, spec);
    }
  }
  if (profile.kind === 'desktop') {
    for (const [key, spec] of Object.entries(BUDGETS.hardCeilings?.desktop ?? {})) {
      add('hard', key, spec);
    }
  }
  return [...merged.values()];
}

function baselineFor(profileId, scenarioId, key) {
  return BASELINE.profiles?.[profileId]?.scenarios?.[scenarioId]?.[key] ?? null;
}

function printBootSection(profileResult) {
  const profile = ALL_PROFILES.find((p) => p.id === profileResult.id);
  const boot = profileResult.boot;
  const budget = BUDGETS.profiles?.[profileResult.id]?.boot?.titleInteractiveMs ?? null;
  const measured = boot.metrics.titleInteractiveMs;
  const base = BASELINE.profiles?.[profileResult.id]?.boot?.titleInteractiveMs ?? null;
  const status = evaluateBudget(measured, budget);
  console.log(`\n━━ ${profileResult.id} — ${profile.width}x${profile.height} DPR ${profile.dpr} ${profile.quality}${profile.throttle > 1 ? ` cpu x${profile.throttle}` : ''} ━━`);
  console.log(
    `   boot title interactive: ${formatMetric('titleInteractiveMs', measured)} (budget ${formatBudget(budget)}, vs baseline ${formatDelta(measured, base)}) ${status}` +
      ` · script ${formatMetric('titleInteractiveMs', boot.metrics.scriptStartMs)} · world ${formatMetric('titleInteractiveMs', boot.metrics.worldReadyMs)} · firstFrame ${formatMetric('titleInteractiveMs', boot.metrics.firstFrameMs)} · external ${boot.externalTitleMs} ms` +
      ` · quality=${boot.quality} (stored=${boot.selectedQuality})`,
  );
  return {
    measured,
    budget,
    base,
    status,
    key: 'titleInteractiveMs',
  };
}

function printScenarioSection(record, profile) {
  const m = record.metrics;
  console.log(
    `\n   ── ${record.scenario} — ${m.frames ?? 0} frames / ${(m.measuredMs ?? 0) / 1000} s` +
      `${record.valid ? '' : '  [INVALID]'} — ${record.validity || (record.valid ? 'ok' : 'failed')}`,
  );
  if (record.note) console.log(`      note: ${record.note}`);
  const budgets = collectScenarioBudgets(profile, record.scenario);
  if (budgets.length === 0) {
    console.log('      (no budgets defined)');
  } else {
    console.log('      metric              budget        measured      vs baseline   result');
    for (const { key, spec } of budgets) {
      const measured = m[key];
      const base = baselineFor(profile.id, record.scenario, key);
      const status = evaluateBudget(measured, spec);
      console.log(
        `      ${key.padEnd(18)}  ${formatBudget(spec).padEnd(12)}  ${formatMetric(key, measured).padEnd(12)}  ${formatDelta(measured, base).padEnd(12)}  ${status}`,
      );
    }
  }
  const info = [
    `p99 ${formatMetric('p99Ms', m.p99Ms)} ms`,
    `max ${formatMetric('maxMs', m.maxMs)} ms`,
    `>33ms ${m.over33 ?? '—'}`,
    `>50ms ${m.over50 ?? '—'}`,
    `long>50 ${m.long50 ?? '—'}`,
    `long>100 ${m.long100 ?? '—'} (max ${formatMetric('longMaxMs', m.longMaxMs)} ms)`,
    `heap ${formatMetric('heapMB', m.heapMB)} MB`,
    `hud ${formatMetric('hudPerSec', m.hudPerSec)}`,
    `gauge ${formatMetric('gaugePerSec', m.gaugePerSec)}`,
    `map ${formatMetric('mapPerSec', m.mapPerSec)}`,
  ];
  if (m.chunkSliceMs !== null && m.chunkSliceMs !== undefined) {
    info.push(
      `slice ${formatMetric('chunkSliceMs', m.chunkSliceMs)}/${m.chunkBudgetMs} ms`,
      `tileMax ${formatMetric('tileRebuildMaxMs', m.tileRebuildMaxMs)} ms`,
      `s ${m.sStart}->${m.sEnd} (${m.sTravelM} m)`,
      `chunks ${m.chunks} (+${m.chunkBuildsDelta})`,
    );
  }
  console.log(`      info: ${info.join(' · ')}`);
}

/* ------------------------------------------------------------------ */
/* Main                                                                */
/* ------------------------------------------------------------------ */

const opts = parseArgs(process.argv.slice(2));
const globalUrl = opts.url;

function pickProfiles() {
  if (opts.profileFilter) {
    const ids = new Set(opts.profileFilter);
    const unknown = opts.profileFilter.filter((id) => !ALL_PROFILES.some((p) => p.id === id));
    if (unknown.length > 0) {
      console.error(`Unknown profile(s): ${unknown.join(', ')}`);
      process.exit(2);
    }
    return ALL_PROFILES.filter((p) => ids.has(p.id));
  }
  return opts.quick ? ALL_PROFILES.filter((p) => QUICK_PROFILES.includes(p.id)) : ALL_PROFILES;
}

function pickScenarios() {
  if (opts.scenarioFilter) {
    const unknown = opts.scenarioFilter.filter((id) => !ALL_SCENARIOS.includes(id));
    if (unknown.length > 0) {
      console.error(`Unknown scenario(s): ${unknown.join(', ')}`);
      process.exit(2);
    }
    const set = new Set(opts.scenarioFilter);
    return ALL_SCENARIOS.filter((id) => set.has(id));
  }
  return opts.quick ? ALL_SCENARIOS.filter((id) => QUICK_SCENARIOS.includes(id)) : ALL_SCENARIOS;
}

const profiles = pickProfiles();
const scenarios = pickScenarios();
const loadStart = loadavg();
const startedAt = new Date();
const stamp = startedAt.toISOString().replace(/[:.]/g, '-');

console.log('qa:perf — Horizon Drive performance benchmark');
console.log(`  url: ${opts.url}`);
console.log(`  mode: ${opts.quick ? 'quick' : 'full'}${opts.record ? ' / record' : ''} · budget version ${BUDGET_VERSION}`);
console.log(`  profiles: ${profiles.map((p) => p.id).join(', ')}`);
console.log(`  scenarios: ${scenarios.join(', ')}`);
console.log(`  skipped: ${SKIPPED_SCENARIOS.map((s) => `${s.id} (${s.reason})`).join('; ')}`);
console.log(
  `  host: ${cpus().length} logical cores · load ${loadStart.map((n) => n.toFixed(2)).join(' / ')} · ${process.platform} · node ${process.version}`,
);

// Disk sizes first (fails clearly if dist/ is missing).
let bundle;
try {
  bundle = measureBundle();
} catch (err) {
  console.error(`\n${err instanceof Error ? err.message : String(err)}`);
  process.exit(2);
}

console.log('\n── Bundle & asset sizes ───────────────────────────────────────────');
const bundleRows = [
  ['js', 'JS'],
  ['css', 'CSS'],
  ['html', 'HTML'],
];
let bundleFailures = 0;
for (const [key, label] of bundleRows) {
  const rawKey = `${key}RawBytes`;
  const gzKey = `${key}GzipBytes`;
  const raw = bundle.measured[rawKey];
  const gz = bundle.measured[gzKey];
  const rawSpec = BUDGETS.bundle?.[rawKey] ?? null;
  const gzSpec = BUDGETS.bundle?.[gzKey] ?? null;
  const rawStatus = evaluateBudget(raw, rawSpec);
  const gzStatus = evaluateBudget(gz, gzSpec);
  const rawBase = BASELINE.bundle?.[rawKey] ?? null;
  const gzBase = BASELINE.bundle?.[gzKey] ?? null;
  console.log(
    `  ${label.padEnd(5)} raw ${formatMetric(rawKey, raw).padStart(10)} (budget ${formatBudget(rawSpec)}, ${formatDelta(raw, rawBase)}, ${rawStatus})` +
      ` · gzip ${formatMetric(gzKey, gz).padStart(10)} (budget ${formatBudget(gzSpec)}, ${formatDelta(gz, gzBase)}, ${gzStatus})`,
  );
  for (const file of bundle.files[key]) {
    console.log(`        ${file.name}: ${formatBytes(file.rawBytes)} / ${formatBytes(file.gzipBytes)} gzip`);
  }
  if (rawStatus === 'FAIL') bundleFailures++;
  if (gzStatus === 'FAIL') bundleFailures++;
}
{
  const total = bundle.measured.glbTotalBytes;
  const largest = bundle.measured.glbLargestBytes;
  const spec = BUDGETS.bundle?.glbTotalBytes ?? null;
  const status = evaluateBudget(total, spec);
  const base = BASELINE.bundle?.glbTotalBytes ?? null;
  console.log(
    `  GLB   total ${formatMetric('glbTotalBytes', total)} in ${bundle.measured.glbCount} files (budget ${formatBudget(spec)}, ${formatDelta(total, base)}, ${status}) · largest ${formatBytes(largest)}`,
  );
  for (const file of bundle.files.glb) {
    console.log(`        public/models/${file.name}: ${formatBytes(file.bytes)}`);
  }
  if (status === 'FAIL') bundleFailures++;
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
    '--enable-precise-memory-info',
  ],
});

const profileResults = {};
const issues = [];

for (const profile of profiles) {
  let profileResult;
  try {
    profileResult = await runProfile(browser, profile, scenarios, opts.quick, issues);
  } catch (err) {
    profileResult = {
      id: profile.id,
      error: err instanceof Error ? err.message : String(err),
      boot: { marks: {}, metrics: {}, externalTitleMs: null, navigation: null, quality: profile.quality, selectedQuality: null },
      scenarios: {},
    };
  }
  profileResults[profile.id] = profileResult;
  const bootCheck = printBootSection(profileResult);
  profileResult.boot.check = bootCheck;
  for (const scenarioId of scenarios) {
    const record = profileResult.scenarios[scenarioId];
    if (!record) continue;
    printScenarioSection(record, profile);
  }
}

await browser.close();

// Summary accounting.
let bootFailures = 0;
let scenarioValidityFailures = 0;
let budgetChecks = 0;
let budgetFailures = 0;
const budgetRows = [];
for (const profile of profiles) {
  const pr = profileResults[profile.id];
  if (!pr) continue;
  const bootCheck = pr.boot?.check;
  if (bootCheck) {
    if (bootCheck.status !== '—') {
      budgetChecks++;
      if (bootCheck.status === 'FAIL') bootFailures++;
    }
    budgetRows.push({
      profile: profile.id,
      scenario: 'boot',
      metric: 'titleInteractiveMs',
      budget: formatBudget(bootCheck.budget),
      measured: bootCheck.measured,
      delta: formatDelta(bootCheck.measured, bootCheck.base),
      status: bootCheck.status,
      scope: 'boot',
    });
  }
  for (const scenarioId of scenarios) {
    const record = pr.scenarios?.[scenarioId];
    if (!record) continue;
    if (!record.valid) scenarioValidityFailures++;
    for (const { key, spec, scope } of collectScenarioBudgets(profile, scenarioId)) {
      const measured = record.metrics?.[key];
      const status = evaluateBudget(measured, spec);
      if (status !== '—') {
        budgetChecks++;
        if (status === 'FAIL') budgetFailures++;
      }
      budgetRows.push({
        profile: profile.id,
        scenario: scenarioId,
        metric: key,
        budget: formatBudget(spec),
        measured: formatMetric(key, measured),
        delta: formatDelta(measured, baselineFor(profile.id, scenarioId, key)),
        status,
        scope,
      });
    }
  }
}

const loadEnd = loadavg();
const finishedAt = new Date();
const consoleIssueCount = issues.length;
const recordMode = opts.record;
const gatingFailures =
  scenarioValidityFailures +
  consoleIssueCount +
  (recordMode ? 0 : bundleFailures + budgetFailures + bootFailures);
const gatingBudgetReportedFailures = budgetFailures + bootFailures;

console.log('\n── Summary ────────────────────────────────────────────────────────');
console.log(
  `  budget checks: ${budgetChecks} · failed: ${gatingBudgetReportedFailures}${recordMode ? ' (record mode: not gated)' : ''}` +
    ` · bundle failures: ${bundleFailures} · scenario validity failures: ${scenarioValidityFailures}` +
    ` · console/page issues: ${consoleIssueCount}`,
);
console.log(`  skipped: ${SKIPPED_SCENARIOS.map((s) => s.id).join(', ')}`);
console.log(
  `  load start ${loadStart.map((n) => n.toFixed(2)).join('/')} -> end ${loadEnd.map((n) => n.toFixed(2)).join('/')} · elapsed ${((finishedAt - startedAt) / 1000).toFixed(1)} s`,
);

if (consoleIssueCount > 0) {
  console.log('\n── Console / page issues ──────────────────────────────────────────');
  for (const issue of issues.slice(0, 30)) {
    console.log(`  [${issue.profile}] [${issue.kind}] ${issue.text}`);
  }
  if (issues.length > 30) console.log(`  … and ${issues.length - 30} more`);
}

if (scenarioValidityFailures > 0) {
  console.log('\n── Invalid scenarios ──────────────────────────────────────────────');
  for (const pr of Object.values(profileResults)) {
    for (const [id, rec] of Object.entries(pr.scenarios ?? {})) {
      if (!rec.valid) console.log(`  ${pr.id} · ${id}: ${rec.validity}${rec.note ? ` — ${rec.note}` : ''}`);
    }
  }
}

if (!recordMode && (budgetFailures > 0 || bundleFailures > 0 || bootFailures > 0)) {
  console.log('\n── Failed budgets ────────────────────────────────────────────────');
  for (const row of budgetRows) {
    if (row.status === 'FAIL') {
      console.log(
        `  ${row.profile} · ${row.scenario} · ${row.metric}: measured ${row.measured}, budget ${row.budget}${row.scope !== 'profile' ? ` [${row.scope}]` : ''}`,
      );
    }
  }
  if (bundleFailures > 0) console.log(`  bundle: ${bundleFailures} budget check(s) failed (see table above)`);
}

// JSON artifact (OS temp dir by default; never inside the repo unless asked).
if (opts.json) {
  const artifactPath =
    opts.jsonPath ??
    join(tmpdir(), `horizon-drive-perf-${opts.quick ? 'quick-' : ''}${stamp}.json`);
  const artifact = {
    meta: {
      tool: 'qa:perf',
      budgetVersion: BUDGET_VERSION,
      url: opts.url,
      startedAt: startedAt.toISOString(),
      finishedAt: finishedAt.toISOString(),
      elapsedSeconds: r1((finishedAt - startedAt) / 1000),
      quick: opts.quick,
      record: opts.record,
      platform: process.platform,
      arch: process.arch,
      logicalCores: cpus().length,
      loadStart,
      loadEnd,
      node: process.version,
      chromium: findChromium() ?? null,
    },
    bundle: { ...bundle, budgetFailures: bundleFailures },
    profiles: profileResults,
    summary: {
      budgetChecks,
      budgetFailures: gatingBudgetReportedFailures,
      bootFailures,
      bundleFailures,
      scenarioValidityFailures,
      consoleIssues: issues,
      elapsedSeconds: r1((finishedAt - startedAt) / 1000),
      gatingFailed: gatingFailures > 0,
      recordMode,
      skippedScenarios: SKIPPED_SCENARIOS,
      budgetRows,
    },
  };
  try {
    writeFileSync(artifactPath, JSON.stringify(artifact, null, 2));
    console.log(`\nJSON artifact: ${artifactPath}`);
  } catch (err) {
    console.error(`Failed to write JSON artifact: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  }
}

const passed = gatingFailures === 0;
console.log(`\nRESULT: ${passed ? 'PASS' : 'FAIL'}${recordMode && gatingBudgetReportedFailures > 0 ? ` (record mode; ${gatingBudgetReportedFailures} budget misses recorded, not gated)` : ''}`);
process.exit(passed ? 0 : 1);
