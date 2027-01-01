/**
 * PF-00 performance instrumentation (measurement only).
 *
 * Keeps boot marks and a preallocated ring buffer of engine frame deltas so
 * `__HD__.perfDebug()` can report timing/counter data without touching
 * gameplay, rendering or scheduling. The hot path (`onFrame`) is
 * allocation-free: it only writes numbers into a fixed Float32Array.
 *
 * Nothing in the game loop reads these counters; only QA / the debug hook
 * does. `performance.memory` is Chromium-only and may be absent elsewhere.
 */

/** Number of recent frame deltas retained in the ring buffer (~8.5 s at 60 fps). */
export const PERF_FRAME_WINDOW = 512;

export interface PerfBootMarks {
  /** performance.now() when the main module started evaluating (ms since time origin). */
  scriptStart: number | null;
  /** Synchronous world construction finished, right before engine.start(). */
  worldReady: number | null;
  /** First engine frame callback. */
  firstFrame: number | null;
  /** First frame after the title menu became live (second rendered frame). */
  titleInteractive: number | null;
}

export interface PerfFrameSummary {
  /** Engine frames seen since load. */
  total: number;
  /** Deltas currently in the ring buffer (<= PERF_FRAME_WINDOW). */
  window: number;
  avgMs: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
  avgFps: number;
}

export interface PerfRenderInfo {
  calls: number;
  triangles: number;
  programs: number;
  textures: number;
  geometries: number;
  renderScale: number;
}

export interface PerfHudInfo {
  updates: number;
  gaugeDraws: number;
  mapDraws: number;
  mapBuilds: number;
  mapCacheHits: number;
}

export interface PerfEndlessInfo {
  active: boolean;
  s: number;
  chunks: number;
  chunkBuilds: number;
  chunkQueue: number;
  tileQueue: number;
  queuedTiles: number;
  chunkSliceMs: number;
  chunkBuildMs: number;
  budgetMs: number;
  tileRebuildMaxMs: number;
  staleTiles: number;
  cars: number;
  visibleCars: number;
}

export interface PerfHeapInfo {
  usedMB: number;
  totalMB: number;
  limitMB: number;
}

export interface PerfDebugSnapshot {
  /** performance.now() when the snapshot was taken. */
  now: number;
  boot: PerfBootMarks;
  frames: PerfFrameSummary;
  render: PerfRenderInfo;
  hud: PerfHudInfo;
  /** Endless streaming counters, or null when Endless Highway is not active. */
  endless: PerfEndlessInfo | null;
  memory: PerfHeapInfo | null;
  /** Active persisted graphics quality ('low' | 'high' in v0.9). */
  quality: string;
}

export interface PerfDebugInput {
  render: PerfRenderInfo;
  hud: PerfHudInfo;
  endless: PerfEndlessInfo | null;
  quality: string;
}

interface PerformanceMemoryLike {
  usedJSHeapSize: number;
  totalJSHeapSize: number;
  jsHeapSizeLimit: number;
}

/** Read Chromium's JS heap counters (quantised unless launched with --enable-precise-memory-info). */
export function readHeapInfo(): PerfHeapInfo | null {
  const mem = (performance as unknown as { memory?: PerformanceMemoryLike }).memory;
  if (!mem) return null;
  const used = mem.usedJSHeapSize;
  const total = mem.totalJSHeapSize;
  const limit = mem.jsHeapSizeLimit;
  if (!Number.isFinite(used) || !Number.isFinite(total) || !Number.isFinite(limit) || limit <= 0) {
    return null;
  }
  const mb = (bytes: number): number => Math.round((bytes / 1048576) * 100) / 100;
  return { usedMB: mb(used), totalMB: mb(total), limitMB: mb(limit) };
}

export class PerfDebug {
  private readonly frameDeltas = new Float32Array(PERF_FRAME_WINDOW);
  private readonly sortScratch = new Float64Array(PERF_FRAME_WINDOW);
  private frameWrite = 0;
  private framesSeen = 0;
  private lastFrameMs = 0;

  private scriptStart: number | null = null;
  private worldReady: number | null = null;
  private firstFrame: number | null = null;
  private titleInteractive: number | null = null;

  /** Mark the start of main-module evaluation. */
  markScriptStart(): void {
    if (this.scriptStart === null) this.scriptStart = performance.now();
  }

  /** Mark completion of synchronous world construction (before engine.start()). */
  markWorldReady(): void {
    if (this.worldReady === null) this.worldReady = performance.now();
  }

  /** Mark the first engine frame callback. */
  markFirstFrame(): void {
    if (this.firstFrame === null) this.firstFrame = performance.now();
  }

  /** Mark the first frame rendered after the title menu became live. */
  markTitleInteractive(): void {
    if (this.titleInteractive === null) this.titleInteractive = performance.now();
  }

  /** Engine frames observed since load. */
  get frameCount(): number {
    return this.framesSeen;
  }

  /** Most recent engine frame delta in ms. */
  get lastFrameDeltaMs(): number {
    return this.lastFrameMs;
  }

  /**
   * Record one engine frame delta. Allocation-free: one typed-array write.
   * `dtSeconds` is the value handed to `engine.onFrame` (already clamped by
   * the engine loop to 50 ms).
   */
  onFrame(dtSeconds: number): void {
    const ms = Number.isFinite(dtSeconds) && dtSeconds > 0 ? dtSeconds * 1000 : 0;
    this.frameDeltas[this.frameWrite] = ms;
    this.frameWrite = (this.frameWrite + 1) % PERF_FRAME_WINDOW;
    this.framesSeen += 1;
    this.lastFrameMs = ms;
  }

  bootMarks(): PerfBootMarks {
    return {
      scriptStart: this.scriptStart,
      worldReady: this.worldReady,
      firstFrame: this.firstFrame,
      titleInteractive: this.titleInteractive,
    };
  }

  /** Nearest-rank percentiles over the current ring-buffer window. */
  frameSummary(): PerfFrameSummary {
    const n = Math.min(this.framesSeen, PERF_FRAME_WINDOW);
    if (n <= 0) {
      return {
        total: this.framesSeen,
        window: 0,
        avgMs: 0,
        p50Ms: 0,
        p95Ms: 0,
        p99Ms: 0,
        maxMs: 0,
        avgFps: 0,
      };
    }
    const scratch = this.sortScratch;
    let sum = 0;
    for (let i = 0; i < n; i++) {
      // Oldest sample is at `frameWrite` when the ring wrapped, else index 0.
      const idx = (this.frameWrite - n + i + PERF_FRAME_WINDOW) % PERF_FRAME_WINDOW;
      const v = this.frameDeltas[idx];
      scratch[i] = v;
      sum += v;
    }
    const sorted = scratch.subarray(0, n);
    sorted.sort();
    const rank = (q: number): number => sorted[Math.min(n - 1, Math.max(0, Math.ceil(q * n) - 1))];
    const round = (v: number): number => Math.round(v * 1000) / 1000;
    const avgMs = sum / n;
    return {
      total: this.framesSeen,
      window: n,
      avgMs: round(avgMs),
      p50Ms: round(rank(0.5)),
      p95Ms: round(rank(0.95)),
      p99Ms: round(rank(0.99)),
      maxMs: round(sorted[n - 1]),
      avgFps: avgMs > 0 ? Math.round((1000 / avgMs) * 100) / 100 : 0,
    };
  }

  /** Build the `__HD__.perfDebug()` payload (allocates; QA-only path). */
  snapshot(input: PerfDebugInput): PerfDebugSnapshot {
    return {
      now: Math.round(performance.now() * 100) / 100,
      boot: this.bootMarks(),
      frames: this.frameSummary(),
      render: input.render,
      hud: input.hud,
      endless: input.endless,
      memory: readHeapInfo(),
      quality: input.quality,
    };
  }
}
