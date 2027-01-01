import './ui.css';
import './broadcast.css';
import type {
  HudData,
  RaceHudData,
  RaceStandingHud,
  RoadQuery,
  RoadSpline,
  StuntRampMarker,
  WorldSampler,
} from '../core/types';
import type { GpsRoute } from '../navigation/gps';
import { SEA_LEVEL } from '../world/terrain';
import {
  bakeSatelliteBasemap,
  drawRoadNetwork,
  getSharedRelief,
  peekSharedRelief,
} from '../world/satellite-map';
import type { TunnelSegmentInfo } from '../world/amalfi';
import { formatRaceTime } from '../shared/race-rules';
import {
  barrierOffset,
  medianHalfWidth,
  openingInsideMargin,
  profileFor,
  profileForRoad,
  type JunctionOpening,
  type JunctionTopology,
  type RoadProfile,
} from '../shared/road-profile';
import { clampVehicleId, specOf } from '../shared/vehicle-specs';

/**
 * Horizon Drive — in-game HUD.
 *
 * AAA-style telemetry layer drawn with a mix of DOM glass panels and two
 * lightweight canvases:
 *  - bottom-right: circular speedometer cluster (speed sweep, RPM bar,
 *    cyan boost arc, gear badge, chassis damage strip)
 *  - bottom-left: circular north-up minimap (roads rasterised once into an
 *    offscreen world-space canvas, cropped around the player each frame)
 *  - top-left: brand, location/time pill (clock + period + surface + FPS) and
 *    fading controls hint
 *  - top-right: drift score panel that lights up while drifting
 *  - bottom-centre: toast queue
 *  - full-screen crash flash + subtle HUD kick via `crash(intensity)`
 *
 * Everything is procedural — no external assets, fonts or network calls.
 */

const ACCENT = '#ff6a3d';
const ACCENT_2 = '#4dd8ff';
const ACCENT_WARM = '#ff8a5c';
const TEXT = '#f5f7fc';
const TAU = Math.PI * 2;

/** 270° sweep from bottom-left to bottom-right, leaving the base for the gear. */
const GAUGE_START = (135 * Math.PI) / 180;
const GAUGE_SWEEP = (270 * Math.PI) / 180;
const GAUGE_MAX_KPH = 240;
const REDLINE_FRACTION = 0.86;
const TICK_COUNT = 48;
const LABEL_EVERY = 8;

const GAUGE_INTERVAL_MS = 33;
const MAP_INTERVAL_MS = 40;
const TEXT_INTERVAL_MS = 180;
const MAP_VIEW_METERS = 700;
const MAP_WORLD_RES = 2048;
/** Coarse terrain raster resolution for the minimap relief basemap. */
const MAP_RELIEF_RES = 160;
/** Shared high-resolution cartographic relief (matches the full-screen map). */
const RADAR_RELIEF_RES = 2048;
/** Quick relief used on the first frames while the shared raster bakes. */
const RADAR_RELIEF_FALLBACK_RES = 640;
/** Nice scale-bar lengths in metres (picked to suit the map width). */
const MAP_SCALE_STEPS = [50, 100, 150, 200, 250, 300, 400, 500];
const HINT_MS = 12_000;
const DRIFT_LINGER_MS = 1500;
const TOAST_HOLD_MS = 1500;
const TOAST_OUT_MS = 300;
const CRASH_FX_MS = 680;
/** Multiplayer event toast auto-expire (v0.8 W22). */
const MP_TOAST_HOLD_MS = 2500;
const MP_TOAST_OUT_MS = 260;

const FONT_STACK =
  '"SF Pro Display", "Helvetica Neue", "Segoe UI", system-ui, -apple-system, sans-serif';

/** Dynamic minimap source used by the endless procedural highway. */
export interface EndlessMapSource {
  /** World x,z pairs of the centreline around the player. */
  fillMapPolyline(out: number[], range: number): void;
  /** World x,z,dir triples of live traffic. */
  fillMapTraffic(out: number[]): void;
  /** Optional road profile; falls back to the 20 m 3+3 highway profile. */
  profile?: RoadProfile;
  /** Additive v0.7: closed circuit outline + gate points (Horizon Ring map). */
  fillMapOutline?(out: number[]): void;
  fillMapGates?(out: number[]): void;
  /** Multiplayer rivals: world x,z,yaw triples for live race opponents. */
  fillMapRivals?(out: number[]): void;
  /** True when the map should draw the whole closed loop, not a local ribbon. */
  closedLoop?: boolean;
  /** Pill label shown above the minimap ("ENDLESS" / "HORIZON RING"). */
  label?: string;
  /** SO-01: optional region tint for minimap (css color + alpha 0..1). */
  getRegionTint?(): { color: string; alpha: number } | null;
}

/** QA readback of the minimap: scale bar, focus, cache state and road detail. */
export interface MapDebug {
  viewMetres: number;
  scaleMetres: number;
  scaleBarPx: number;
  mapWidth: number;
  relief: boolean;
  endless: boolean;
  focusX: number;
  focusZ: number;
  /** Topology/profile revision the cached raster was built from. */
  revision: number;
  /** Number of world-raster builds since load. */
  builds: number;
  /** Draws served from the cached world raster. */
  cacheHits: number;
  /** Cache key of the cached raster ('' before the first build). */
  cacheKey: string;
  /** Splines rasterised into the cached image. */
  roadCount: number;
  /** Unique profile kinds drawn in the cached image. */
  profileKinds: string[];
  /** Junction openings whose road detail was masked in the cached image. */
  junctionCount: number;
  /** Additive v0.7: true while the closed Horizon Ring loop map is active. */
  circuit: boolean;
  /** Resolution of the relief raster backing the radar minimap (2048 = shared). */
  reliefRes: number;
  /** Resolution of the ready shared relief raster (0 until the bake completes). */
  sharedReliefRes: number;
  /** Additive PF-00: HUD.update() calls since load. */
  hudUpdates: number;
  /** Additive PF-00: gauge canvas redraws since load. */
  gaugeDraws: number;
  /** Additive PF-00: minimap canvas redraws since load. */
  mapDraws: number;
}

/**
 * Tone of a transient multiplayer event toast (v0.8 W22). Drives the pill
 * accent in `.hd-mp-toast[data-tone]`.
 */
export type MultiplayerToastTone = 'info' | 'good' | 'warn' | 'bad';

/**
 * Event shape accepted by `HUD.notifyMultiplayerEvent` (v0.8 W22). Matches
 * the `RaceClientEvent` discriminants without importing the net layer.
 */
export interface MultiplayerEventNotice {
  /** Event type (`wrongWay`, `lap`, `finish`, `wreck`, `respawn`, `damage`, `hit`, `raceEnd`, `playerJoined`, `playerLeft`). */
  type: string;
  /** False for remote-car events; only local events toast by default. */
  isLocal?: boolean;
  /** Driver name for join/leave notices. */
  name?: string;
  /** Completed/current lap number for `lap` events. */
  lap?: number;
  /** Configured race lap count for `lap` events. */
  totalLaps?: number;
  /** Finishing position for `finish` events. */
  position?: number;
  /** HP removed for `damage` events (drives the damage flash). */
  hpLoss?: number;
  /** Optional override for the default toast copy. */
  text?: string;
}

/**
 * Optional W18 road-network data the minimap reads when present on the
 * injected `roads` query. `Roads` exposes all of it, so the static map is
 * profile-driven with no constructor change; a bare `RoadQuery` still renders
 * via the canonical profile fallback (no junction masks or median runs).
 */
interface MapRoadSource extends RoadQuery {
  readonly revision?: number;
  readonly topology?: readonly JunctionTopology[];
  readonly medianRuns?: readonly MedianRunLike[];
  profileOf?(spline: RoadSpline): RoadProfile;
  junctionOpenings?(spline: RoadSpline): readonly JunctionOpening[];
}

interface MedianRunLike {
  spline: RoadSpline;
  points: ReadonlyArray<{ x: number; z: number }>;
  halfWidth?: number;
  thickness?: number;
}

/** Endless highway fallback profile: 20 m, 3+3 lanes, dashed white, median. */
const ENDLESS_HIGHWAY_PROFILE: RoadProfile = profileFor('highway', 20);
const NO_OPENINGS: readonly JunctionOpening[] = [];
const NO_DASH: number[] = [];
/** Extra metres of junction mouth kept clear of lane paint on each side. */
const MAP_MASK_PAD = 1.5;

/** Map-pixel transform: `origin + (world + shift) * scale`. */
interface MapXform {
  scale: number;
  originX: number;
  originY: number;
  shiftX: number;
  shiftZ: number;
}

/** Resampled centreline with unit right normals and arc lengths (metres). */
interface MapTrack {
  xs: number[];
  zs: number[];
  rx: number[];
  rz: number[];
  arcs: number[];
  closed: boolean;
  length: number;
}

interface PaintedRoadEntry {
  spline: RoadSpline;
  profile: RoadProfile;
  track: MapTrack;
  openings: readonly JunctionOpening[];
}

const MAP_GLOW = 'rgba(77, 216, 255, 0.1)';
const MAP_SHOULDER = 'rgba(176, 190, 200, 0.32)';
const MAP_OUTLINE = 'rgba(2, 5, 10, 0.9)';
/** Opaque so overlapping bodies and junction fills composite idempotently. */
const MAP_BODY = '#a4bdd2';
const MAP_LANE_WHITE = 'rgba(250, 252, 255, 0.94)';
const MAP_YELLOW = 'rgba(255, 206, 92, 0.96)';
const MAP_MEDIAN_CASING = 'rgba(5, 10, 18, 0.92)';
const MAP_MEDIAN = 'rgba(255, 190, 92, 0.96)';
const MAP_RAIL = 'rgba(34, 52, 72, 0.6)';
const MAP_WALL = 'rgba(232, 236, 242, 0.72)';

/** Sample a raw polyline (arc-monotonic) at `arc`; out = [x, z, tx, tz]. */
function evalRawArc(
  xs: number[],
  zs: number[],
  tx: number[],
  tz: number[],
  arcs: number[],
  arc: number,
  out: number[],
): void {
  const n = xs.length;
  if (n === 0) {
    out[0] = 0;
    out[1] = 0;
    out[2] = 0;
    out[3] = 1;
    return;
  }
  if (n === 1 || arc <= arcs[0]) {
    out[0] = xs[0];
    out[1] = zs[0];
    out[2] = tx[0];
    out[3] = tz[0];
    return;
  }
  if (arc >= arcs[n - 1]) {
    out[0] = xs[n - 1];
    out[1] = zs[n - 1];
    out[2] = tx[n - 1];
    out[3] = tz[n - 1];
    return;
  }
  let i = 0;
  while (i < n - 2 && arcs[i + 1] <= arc) i += 1;
  const span = Math.max(1e-6, arcs[i + 1] - arcs[i]);
  const t = clamp01((arc - arcs[i]) / span);
  out[0] = xs[i] + (xs[i + 1] - xs[i]) * t;
  out[1] = zs[i] + (zs[i + 1] - zs[i]) * t;
  let px = tx[i] + (tx[i + 1] - tx[i]) * t;
  let pz = tz[i] + (tz[i + 1] - tz[i]) * t;
  if (Math.hypot(px, pz) < 1e-6) {
    px = xs[i + 1] - xs[i];
    pz = zs[i + 1] - zs[i];
  }
  out[2] = px;
  out[3] = pz;
}

/**
 * Centreline track for the minimap. Open connectors are clipped to the drawn
 * ribbon range [trimStart, length - trimEnd]; closed loops wrap at `length`.
 * Right normals follow the road convention (t.z, -t.x).
 */
function buildSplineTrack(
  spline: RoadSpline,
  trimStart: number,
  trimEnd: number,
): MapTrack | null {
  let xs: number[] = [];
  let zs: number[] = [];
  let tx: number[] = [];
  let tz: number[] = [];
  let arcs: number[] = [];
  const samples = spline.samples;
  const useSamples = samples.length >= 2;
  if (useSamples) {
    for (let i = 0; i < samples.length; i += 1) {
      const s = samples[i];
      xs.push(s.point.x);
      zs.push(s.point.z);
      tx.push(s.tangent.x);
      tz.push(s.tangent.z);
      arcs.push(s.distance);
    }
  } else {
    const pts = spline.curve.getPoints(120);
    let acc = 0;
    for (let i = 0; i < pts.length; i += 1) {
      if (i > 0) acc += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
      if (spline.closed && i === pts.length - 1 && pts.length > 2) break;
      xs.push(pts[i].x);
      zs.push(pts[i].z);
      tx.push(0);
      tz.push(0);
      arcs.push(acc);
    }
  }
  if (xs.length < 2) return null;

  let length = arcs[arcs.length - 1];
  if (useSamples && spline.length > 0) length = spline.length;
  const closed = spline.closed;

  if (!spline.closed && (trimStart > 0 || trimEnd > 0) && length > 0) {
    const a = Math.max(0, trimStart);
    const b = Math.min(length, length - Math.max(0, trimEnd));
    if (!(b > a + 1e-3)) return null;
    const cxs: number[] = [];
    const czs: number[] = [];
    const ctxs: number[] = [];
    const ctzs: number[] = [];
    const carcs: number[] = [];
    const pos = [0, 0, 0, 0];
    evalRawArc(xs, zs, tx, tz, arcs, a, pos);
    cxs.push(pos[0]);
    czs.push(pos[1]);
    ctxs.push(pos[2]);
    ctzs.push(pos[3]);
    carcs.push(a);
    for (let i = 0; i < xs.length; i += 1) {
      if (arcs[i] > a + 1e-3 && arcs[i] < b - 1e-3) {
        cxs.push(xs[i]);
        czs.push(zs[i]);
        ctxs.push(tx[i]);
        ctzs.push(tz[i]);
        carcs.push(arcs[i]);
      }
    }
    evalRawArc(xs, zs, tx, tz, arcs, b, pos);
    cxs.push(pos[0]);
    czs.push(pos[1]);
    ctxs.push(pos[2]);
    ctzs.push(pos[3]);
    carcs.push(b);
    xs = cxs;
    zs = czs;
    tx = ctxs;
    tz = ctzs;
    arcs = carcs;
  }

  const m = xs.length;
  const rx: number[] = new Array(m);
  const rz: number[] = new Array(m);
  for (let i = 0; i < m; i += 1) {
    let nx = tx[i];
    let nz = tz[i];
    let hl = Math.hypot(nx, nz);
    if (hl < 1e-6) {
      const ia = i > 0 ? i - 1 : closed ? m - 1 : 0;
      const ib = i < m - 1 ? i + 1 : closed ? 0 : m - 1;
      nx = xs[ib] - xs[ia];
      nz = zs[ib] - zs[ia];
      hl = Math.hypot(nx, nz);
    }
    if (hl < 1e-6) {
      rx[i] = 1;
      rz[i] = 0;
    } else {
      rx[i] = nz / hl;
      rz[i] = -nx / hl;
    }
  }
  return { xs, zs, rx, rz, arcs, closed, length };
}

/** Refill `track` in place from flat world x,z pairs (endless per-frame). */
function fillTrackFromPairs(track: MapTrack, pts: readonly number[]): boolean {
  const { xs, zs, rx, rz, arcs } = track;
  xs.length = 0;
  zs.length = 0;
  rx.length = 0;
  rz.length = 0;
  arcs.length = 0;
  const n = pts.length >> 1;
  let acc = 0;
  for (let i = 0; i < n; i += 1) {
    const x = pts[i * 2];
    const z = pts[i * 2 + 1];
    if (i > 0) acc += Math.hypot(x - xs[i - 1], z - zs[i - 1]);
    xs.push(x);
    zs.push(z);
    arcs.push(acc);
    const a = i > 0 ? i - 1 : i;
    const b = i < n - 1 ? i + 1 : i;
    let tx = pts[b * 2] - pts[a * 2];
    let tz = pts[b * 2 + 1] - pts[a * 2 + 1];
    const hl = Math.hypot(tx, tz);
    if (hl > 1e-6) {
      tx /= hl;
      tz /= hl;
    } else {
      tx = 0;
      tz = 1;
    }
    rx.push(tz);
    rz.push(-tx);
  }
  track.closed = false;
  track.length = acc;
  return n >= 2;
}

/** World point on `track` at `arc` (wraps on closed loops); out = [x, z]. */
function trackPointAtArc(track: MapTrack, arc: number, out: number[]): void {
  const { xs, zs, arcs } = track;
  const n = xs.length;
  if (n === 0) {
    out[0] = 0;
    out[1] = 0;
    return;
  }
  if (n === 1) {
    out[0] = xs[0];
    out[1] = zs[0];
    return;
  }
  const total = track.length > 0 ? track.length : arcs[n - 1];
  let a = arc;
  if (track.closed && total > 0) a = ((a % total) + total) % total;
  if (a <= arcs[0]) {
    out[0] = xs[0];
    out[1] = zs[0];
    return;
  }
  if (a >= arcs[n - 1]) {
    if (track.closed && total > arcs[n - 1]) {
      const span = Math.max(1e-6, total - arcs[n - 1]);
      const t = clamp01((a - arcs[n - 1]) / span);
      out[0] = xs[n - 1] + (xs[0] - xs[n - 1]) * t;
      out[1] = zs[n - 1] + (zs[0] - zs[n - 1]) * t;
      return;
    }
    out[0] = xs[n - 1];
    out[1] = zs[n - 1];
    return;
  }
  let lo = 0;
  let hi = n - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (arcs[mid] <= a) lo = mid;
    else hi = mid;
  }
  const span = Math.max(1e-6, arcs[hi] - arcs[lo]);
  const t = clamp01((a - arcs[lo]) / span);
  out[0] = xs[lo] + (xs[hi] - xs[lo]) * t;
  out[1] = zs[lo] + (zs[hi] - zs[lo]) * t;
}

/** Connector trim arcs at each end, derived from junction topology records. */
function collectConnectorTrims(
  source: MapRoadSource,
): Map<RoadSpline, { start: number; end: number }> {
  const trims = new Map<RoadSpline, { start: number; end: number }>();
  const topo = source.topology;
  if (!topo || topo.length === 0) return trims;
  for (let i = 0; i < topo.length; i += 1) {
    const rec = topo[i];
    const conn = rec.connector;
    if (!conn) continue;
    let cur = trims.get(conn);
    if (!cur) {
      cur = { start: 0, end: 0 };
      trims.set(conn, cur);
    }
    if (rec.connectorEnd === 'start') {
      cur.start = Math.max(cur.start, finiteOr(rec.trimStart, 0));
    } else {
      cur.end = Math.max(cur.end, finiteOr(rec.trimEnd, 0));
    }
  }
  return trims;
}

function traceTrackPath(
  ctx: CanvasRenderingContext2D,
  track: MapTrack,
  xf: MapXform,
  closePath: boolean,
): void {
  const { xs, zs } = track;
  ctx.beginPath();
  for (let i = 0; i < xs.length; i += 1) {
    const x = xf.originX + (xs[i] + xf.shiftX) * xf.scale;
    const y = xf.originY + (zs[i] + xf.shiftZ) * xf.scale;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  if (closePath) ctx.closePath();
}

/**
 * Trace one lane line at lateral offset `lateral`, breaking the path wherever
 * the arc falls inside a junction opening (plus `maskPad`). Returns false when
 * the whole line is masked.
 */
function traceOffsetLine(
  ctx: CanvasRenderingContext2D,
  track: MapTrack,
  lateral: number,
  xf: MapXform,
  openings: readonly JunctionOpening[],
  totalLength: number,
  maskPad: number,
): boolean {
  const { xs, zs, rx, rz, arcs } = track;
  const n = xs.length;
  if (n < 2) return false;
  const closed = track.closed;
  const segs = closed ? n : n - 1;
  const masked = openings.length > 0 && totalLength > 0;
  ctx.beginPath();
  let pen = false;
  let traced = false;
  for (let i = 0; i < segs; i += 1) {
    const j = i + 1 === n ? 0 : i + 1;
    const a0 = arcs[i];
    const a1 = i + 1 === n ? totalLength : arcs[j];
    if (masked) {
      const mid = (a0 + a1) * 0.5;
      let hide = false;
      for (let k = 0; k < openings.length; k += 1) {
        if (openingInsideMargin(mid, openings[k], totalLength) >= -maskPad) {
          hide = true;
          break;
        }
      }
      if (hide) {
        pen = false;
        continue;
      }
    }
    const x0 = xf.originX + (xs[i] + rx[i] * lateral + xf.shiftX) * xf.scale;
    const y0 = xf.originY + (zs[i] + rz[i] * lateral + xf.shiftZ) * xf.scale;
    const x1 = xf.originX + (xs[j] + rx[j] * lateral + xf.shiftX) * xf.scale;
    const y1 = xf.originY + (zs[j] + rz[j] * lateral + xf.shiftZ) * xf.scale;
    if (!pen) {
      ctx.moveTo(x0, y0);
      pen = true;
    }
    ctx.lineTo(x1, y1);
    traced = true;
  }
  return traced;
}

function strokeOffsetDetail(
  ctx: CanvasRenderingContext2D,
  track: MapTrack,
  lateral: number,
  xf: MapXform,
  openings: readonly JunctionOpening[],
  totalLength: number,
  maskPad: number,
  lineWidth: number,
  color: string,
  dash: number[],
): boolean {
  if (!traceOffsetLine(ctx, track, lateral, xf, openings, totalLength, maskPad)) return false;
  ctx.lineWidth = lineWidth;
  ctx.strokeStyle = color;
  ctx.setLineDash(dash);
  ctx.stroke();
  if (dash.length > 0) ctx.setLineDash(NO_DASH);
  return true;
}

/** Shoulder hint, dark casing and cyan glow under every road body. */
function paintRoadBase(
  ctx: CanvasRenderingContext2D,
  track: MapTrack,
  profile: RoadProfile,
  xf: MapXform,
): void {
  const bodyPx = Math.max(2, profile.width * xf.scale);
  const shoulderPx = Math.max(0, profile.shoulderWidth) * 2 * xf.scale;
  // Shoulder hint stays visible outside the pavement casing at any map scale.
  const shoulderOuter = bodyPx + shoulderPx + 2.6;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.setLineDash(NO_DASH);
  traceTrackPath(ctx, track, xf, track.closed);
  ctx.lineWidth = shoulderOuter + 4.2;
  ctx.strokeStyle = MAP_GLOW;
  ctx.stroke();
  if (shoulderPx > 0.2) {
    ctx.lineWidth = shoulderOuter;
    ctx.strokeStyle = MAP_SHOULDER;
    ctx.stroke();
  }
  ctx.lineWidth = bodyPx + 1.8;
  ctx.strokeStyle = MAP_OUTLINE;
  ctx.stroke();
}

/** Paved body at the exact profile width. */
function paintRoadBody(
  ctx: CanvasRenderingContext2D,
  track: MapTrack,
  profile: RoadProfile,
  xf: MapXform,
): void {
  ctx.setLineDash(NO_DASH);
  traceTrackPath(ctx, track, xf, track.closed);
  ctx.lineWidth = Math.max(2, profile.width * xf.scale);
  ctx.strokeStyle = MAP_BODY;
  ctx.stroke();
}

/** Median barrier mark along the centreline (fallback when no runs exist). */
function strokeMedianTrack(
  ctx: CanvasRenderingContext2D,
  track: MapTrack,
  lateral: number,
  xf: MapXform,
  openings: readonly JunctionOpening[],
  totalLength: number,
  maskPad: number,
  medianMeters: number,
): void {
  if (!traceOffsetLine(ctx, track, lateral, xf, openings, totalLength, maskPad)) return;
  const casingW = Math.max(1, (medianMeters + 0.9) * xf.scale + 0.55);
  ctx.setLineDash(NO_DASH);
  ctx.lineWidth = casingW;
  ctx.strokeStyle = MAP_MEDIAN_CASING;
  ctx.stroke();
  ctx.lineWidth = Math.max(0.6, casingW * 0.62);
  ctx.strokeStyle = MAP_MEDIAN;
  ctx.stroke();
}

/** Draw one pre-broken median barrier run (already split at junction mouths). */
function strokeMedianRun(
  ctx: CanvasRenderingContext2D,
  run: MedianRunLike,
  xf: MapXform,
): void {
  const pts = run.points;
  if (pts.length < 2) return;
  ctx.beginPath();
  for (let i = 0; i < pts.length; i += 1) {
    const x = xf.originX + (pts[i].x + xf.shiftX) * xf.scale;
    const y = xf.originY + (pts[i].z + xf.shiftZ) * xf.scale;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  const meters = typeof run.halfWidth === 'number' ? run.halfWidth * 2 : 0.6;
  const casingW = Math.max(1, (meters + 0.9) * xf.scale + 0.55);
  ctx.setLineDash(NO_DASH);
  ctx.lineWidth = casingW;
  ctx.strokeStyle = MAP_MEDIAN_CASING;
  ctx.stroke();
  ctx.lineWidth = Math.max(0.6, casingW * 0.62);
  ctx.strokeStyle = MAP_MEDIAN;
  ctx.stroke();
}

/**
 * Lane paint from the road profile: dashed/solid lane dividers, double-yellow
 * or dashed centre, highway median mark and barrier hints. Lines break inside
 * junction openings so intersections stay clean.
 */
function paintRoadDetail(
  ctx: CanvasRenderingContext2D,
  track: MapTrack,
  profile: RoadProfile,
  xf: MapXform,
  openings: readonly JunctionOpening[],
  totalLength: number,
  medianFromRuns: boolean,
): void {
  const halfWpx = profile.width * 0.5 * xf.scale;
  const lanePx = Math.max(0.01, profile.laneWidth) * xf.scale;
  // Detail widths follow the lane spacing so 3+3 lanes never merge at the
  // endless map's display scale nor vanish in the 2048 px world raster.
  const laneW = Math.min(1.3, Math.max(0.55, lanePx * 0.5));
  const dash: number[] = [Math.max(2, 9 * xf.scale), Math.max(2, 13 * xf.scale)];
  const medianHalf = medianHalfWidth(profile);
  const center = profile.paint.center;
  const dividerStyle = profile.paint.laneDivider;

  // Interior lane dividers (the centre slot is handled by the centre rule).
  if (dividerStyle !== 'none') {
    const lineDash = dividerStyle === 'dashed-white' ? dash : NO_DASH;
    for (let i = 0; i < profile.dividers.length; i += 1) {
      const off = profile.dividers[i];
      if (Math.abs(off) <= Math.max(medianHalf, 0.05) + 1e-6) continue;
      strokeOffsetDetail(
        ctx,
        track,
        off,
        xf,
        openings,
        totalLength,
        MAP_MASK_PAD,
        laneW,
        MAP_LANE_WHITE,
        lineDash,
      );
    }
  }

  if (center === 'double-yellow' || (center === 'median' && profile.median?.kind === 'painted')) {
    const sep = Math.min(halfWpx * 0.55, Math.max(0.75, lanePx * 0.62));
    const yellowW = Math.max(0.55, laneW * 0.9);
    strokeOffsetDetail(
      ctx, track, sep, xf, openings, totalLength, MAP_MASK_PAD, yellowW, MAP_YELLOW, NO_DASH,
    );
    strokeOffsetDetail(
      ctx, track, -sep, xf, openings, totalLength, MAP_MASK_PAD, yellowW, MAP_YELLOW, NO_DASH,
    );
  } else if (center === 'dashed-white') {
    strokeOffsetDetail(
      ctx, track, 0, xf, openings, totalLength, MAP_MASK_PAD, laneW, MAP_LANE_WHITE, dash,
    );
  } else if (center === 'median' && !medianFromRuns) {
    strokeMedianTrack(
      ctx,
      track,
      0,
      xf,
      openings,
      totalLength,
      MAP_MASK_PAD,
      profile.median ? profile.median.width : 0.6,
    );
  }

  // Barrier / rail hint along the shoulder edge (opens at junction mouths).
  const railOff = barrierOffset(profile);
  if (profile.barrier && railOff !== null) {
    const color = profile.barrier.kind === 'wall' ? MAP_WALL : MAP_RAIL;
    const railW = Math.min(1.05, Math.max(0.55, profile.barrier.thickness * xf.scale + 0.5));
    strokeOffsetDetail(
      ctx, track, railOff, xf, openings, totalLength, MAP_MASK_PAD, railW, color, NO_DASH,
    );
    strokeOffsetDetail(
      ctx, track, -railOff, xf, openings, totalLength, MAP_MASK_PAD, railW, color, NO_DASH,
    );
  }
}

interface GaugeMetrics {
  w: number;
  h: number;
  cx: number;
  cy: number;
  r: number;
  s: number;
}

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function finiteOr(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function smooth01(edge0: number, edge1: number, value: number): number {
  const t = clamp01((value - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function mixChannel(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function formatClock(timeOfDay: number): string {
  const safe = finiteOr(timeOfDay, 0);
  const wrapped = ((safe % 24) + 24) % 24;
  const hours = Math.floor(wrapped);
  const minutes = Math.floor((wrapped - hours) * 60);
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

/** Short cinematic label for the time of day, used beside the clock. */
function periodLabel(timeOfDay: number): string {
  const wrapped = ((finiteOr(timeOfDay, 0) % 24) + 24) % 24;
  if (wrapped < 5) return 'NIGHT';
  if (wrapped < 7.5) return 'DAWN';
  if (wrapped < 11) return 'MORNING';
  if (wrapped < 15) return 'MIDDAY';
  if (wrapped < 18) return 'AFTERNOON';
  if (wrapped < 20.5) return 'GOLDEN HOUR';
  if (wrapped < 22.5) return 'DUSK';
  return 'NIGHT';
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

const MARK_SVG = `
  <svg viewBox="0 0 28 28" focusable="false">
    <circle cx="14" cy="14" r="11.5" fill="none" stroke="currentColor" stroke-width="1.1" opacity="0.32"/>
    <circle cx="14" cy="14" r="8" fill="none" stroke="currentColor" stroke-width="0.9" opacity="0.14"/>
    <path d="M5 16.5h18" stroke="currentColor" stroke-width="1.3" opacity="0.55"/>
    <path d="M9 19.5h10" stroke="${ACCENT}" stroke-width="1.7" stroke-linecap="round"/>
    <circle cx="14" cy="13.5" r="3.1" fill="${ACCENT}"/>
  </svg>
`;

export class HUD {
  private visible = false;
  private readonly reducedMotion =
    typeof matchMedia === 'function' &&
    matchMedia('(prefers-reduced-motion: reduce)').matches;

  private lastUpdate = 0;
  private lastGaugeDraw = 0;
  private lastMapDraw = 0;
  private lastTextUpdate = 0;
  private lastResizeCheck = 0;
  private needleKph = 0;
  private shownRpm = 0;
  /** Active speedometer scale (km/h), driven by the vehicle spec. */
  private gaugeMaxKph = GAUGE_MAX_KPH;
  private gaugeVehicleId = 'gt';

  private hintStart = 0;
  private hintFaded = false;

  private toastQueue: string[] = [];
  private toastEl: HTMLElement | null = null;
  private toastTimer = 0;
  private toastOutTimer = 0;

  private lastClock = '';
  private lastPeriod = '';
  private lastFps = '';
  private lastSurface = '';
  private lastDistance = '';
  private lastDriftScore = '';
  private lastDamagePct = -1;
  private lastHpKey = '';
  private lastStageKey = '';
  private lastWarnKey = '';
  private lastSlipPct = -1;
  private drifting = false;
  private boosting = false;
  private driftHideAt = 0;
  private crashTimer = 0;
  private hitDirTimer = 0;

  // DOM
  private readonly hintEl: HTMLElement;
  private readonly clockEl: HTMLElement;
  private readonly periodEl: HTMLElement;
  private readonly fpsEl: HTMLElement;
  private readonly surfaceEl: HTMLElement;
  private readonly surfaceLabelEl: HTMLElement;
  private readonly distanceEl: HTMLElement;
  private readonly driftEl: HTMLElement;
  private readonly driftScoreEl: HTMLElement;
  private readonly driftBarEl: HTMLElement;
  private readonly damageEl: HTMLElement;
  private readonly damageValueEl: HTMLElement;
  private readonly damageBarEl: HTMLElement;
  private readonly healthValueEl: HTMLElement;
  private readonly healthBarEl: HTMLElement;
  private readonly warnLampEls: Record<string, HTMLElement>;
  private readonly hitDirEl: HTMLElement;
  private readonly hitDirTextEl: HTMLElement;
  private readonly toastHost: HTMLElement;
  private readonly flashEl: HTMLElement;
  private readonly gaugeCanvas: HTMLCanvasElement;
  private readonly mapCanvas: HTMLCanvasElement;
  private readonly mapEl: HTMLElement;
  private readonly mapModeEl: HTMLElement;

  // Race overlay (v0.7 Time Trial)
  private readonly raceEl: HTMLElement;
  private readonly raceLapEl: HTMLElement;
  private readonly raceLapTimeEl: HTMLElement;
  private readonly raceTotalEl: HTMLElement;
  private readonly raceLastEl: HTMLElement;
  private readonly raceBestEl: HTMLElement;
  private readonly raceRecordEl: HTMLElement;
  private readonly raceSectorEls: HTMLElement[];
  private readonly raceCountWrap: HTMLElement;
  private readonly raceCountEl: HTMLElement;
  private readonly raceWrongEl: HTMLElement;
  private readonly raceFinishEl: HTMLElement;
  private readonly raceFinishTotalEl: HTMLElement;
  private readonly raceFinishBestEl: HTMLElement;
  private readonly raceFinishNoteEl: HTMLElement;
  private readonly raceModeEl: HTMLElement;
  private readonly raceTrackEl: HTMLElement;
  private readonly raceLapLabelEl: HTMLElement;
  private readonly raceLapTimeLabelEl: HTMLElement;
  private readonly raceTotalLabelEl: HTMLElement;
  private readonly raceSubEl: HTMLElement;
  private readonly raceFinishTotalLabelEl: HTMLElement;
  private readonly raceFinishBestLabelEl: HTMLElement;
  private readonly raceNetEl: HTMLElement;
  private readonly racePosEl: HTMLElement;
  private readonly raceStandingsEl: HTMLElement;
  private readonly raceStandingRows: Array<{
    row: HTMLElement;
    pos: HTMLElement;
    name: HTMLElement;
    meta: HTMLElement;
  }> = [];
  private readonly raceFinishKickerEl: HTMLElement;
  private readonly raceFinishTitleEl: HTMLElement;
  private readonly raceFinishHintEl: HTMLElement;
  // Multiplayer in-race overlays + event toast (v0.8 W22)
  private readonly raceWreckEl: HTMLElement;
  private readonly raceInvulnEl: HTMLElement;
  private readonly raceAwaitEl: HTMLElement;
  private readonly mpToastEl: HTMLElement;
  private readonly mpToastTextEl: HTMLElement;
  private mpToastTimer = 0;
  private mpToastOutTimer = 0;
  private lastRaceInvulnKey = '';
  private raceShown = false;
  private raceMode: 'time-trial' | 'race' = 'time-trial';
  private lastRaceLapKey = '';
  private lastRaceLapTime = '';
  private lastRaceTotal = '';
  private lastRaceLast = '';
  private lastRaceBest = '';
  private lastRaceRecord = '';
  private lastRaceSecKey = '';
  private lastCountKey = '';
  private lastFinishKey = '';
  private lastRaceModeKey = '';
  private lastRaceNetKey = '';
  private lastRacePosKey = '';
  private lastStandingsKey = '';

  // Speedometer state
  private gaugeCtx: CanvasRenderingContext2D | null = null;
  private gaugeStatic: HTMLCanvasElement | null = null;
  private gaugeDpr = 1;
  private gauge: GaugeMetrics = { w: 300, h: 300, cx: 150, cy: 150, r: 102, s: 1 };
  private speedGradient: CanvasGradient | null = null;
  private rpmGradient: CanvasGradient | null = null;
  private boostGradient: CanvasGradient | null = null;
  private fontSpeed = '';
  private fontUnit = '';
  private fontGear = '';
  private fontMicro = '';

  // Minimap state
  private mapCtx: CanvasRenderingContext2D | null = null;
  private mapDpr = 1;
  private mapW = 210;
  private mapH = 210;
  private mapImage: HTMLCanvasElement | null = null;
  private mapChrome: HTMLCanvasElement | null = null;
  private mapScale = 0;
  private mapWorldSize = 0;
  private mapCacheKey = '';
  private mapRevision = 0;
  private mapBuilds = 0;
  private mapCacheHits = 0;
  private hudUpdates = 0;
  private gaugeDraws = 0;
  private mapDraws = 0;
  private mapRoadCount = 0;
  private mapJunctionCount = 0;
  private mapProfileKinds: string[] = [];
  private mapScaleMetres = 0;
  private mapScaleBarPx = 0;
  private mapFocusX = 0;
  private mapFocusZ = 0;
  private rampMarkers: readonly StuntRampMarker[] = [];
  private tunnelInfos: ReadonlyArray<TunnelSegmentInfo> = [];
  private radarReliefCanvas: HTMLCanvasElement | null = null;
  private radarFallbackRelief: HTMLCanvasElement | null = null;
  private radarHeading = 0;
  private radarViewMeters = 280;
  private gpsRoute: GpsRoute | null = null;
  private trafficProvider: ((out: number[]) => void) | null = null;
  private readonly radarTrafficScratch: number[] = [];
  private lastSpeedKph = 0;
  private lastBiomeLabel = 'POSITANO';
  private mapDragMoved = false;
  private mapPeekOpen = false;
  private mapPeekEl: HTMLElement | null = null;
  private mapPeekCanvas: HTMLCanvasElement | null = null;
  private mapPeekCtx: CanvasRenderingContext2D | null = null;
  private mapCornerEl: HTMLElement | null = null;
  private mapSizePx = 184;
  private mapLeftPx = 18;
  private mapBottomPx = 18;
  private applyMapLayout: (() => void) | null = null;
  private onKeyDownPeek: ((e: KeyboardEvent) => void) | null = null;
  private onKeyUpPeek: ((e: KeyboardEvent) => void) | null = null;
  private endlessMap: EndlessMapSource | null = null;
  private readonly endlessRoad: number[] = [];
  private readonly endlessTraffic: number[] = [];
  private readonly endlessRivals: number[] = [];
  private readonly endlessTrack: MapTrack = {
    xs: [],
    zs: [],
    rx: [],
    rz: [],
    arcs: [],
    closed: false,
    length: 0,
  };
  private readonly endlessXform: MapXform = {
    scale: 1,
    originX: 0,
    originY: 0,
    shiftX: 0,
    shiftZ: 0,
  };

  constructor(
    private root: HTMLElement,
    private roads: RoadQuery,
    private world: WorldSampler,
  ) {
    this.root.classList.add('hd-root', 'bgp-mode');
    this.root.setAttribute('aria-hidden', 'true');
    this.root.innerHTML = `
      <div class="hd-vignette" aria-hidden="true"></div>

      <header class="hd-corner hd-tl">
        <div class="hd-brand">
          <span class="hd-brand-mark" aria-hidden="true">${MARK_SVG}</span>
          <span class="hd-brand-text"><b>HORIZON</b><span>DRIVE</span></span>
        </div>

        <div class="hd-status">
          <span class="hd-clock-wrap">
            <svg class="hd-status-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
              <circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" stroke-width="1.25"/>
              <path d="M8 4.6V8l2.2 1.4" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
            <span class="hd-clock">00:00</span>
            <span class="hd-period">DAY</span>
          </span>
          <span class="hd-status-divider" aria-hidden="true"></span>
          <span class="hd-surface" data-surface="asphalt">
            <i class="hd-surface-dot" aria-hidden="true"></i>
            <span class="hd-surface-label">ASPHALT</span>
          </span>
          <span class="hd-status-divider hd-status-divider-fps" aria-hidden="true"></span>
          <span class="hd-fps">60 FPS</span>
        </div>

        <div class="hd-hint">
          <div class="hd-hint-row"><kbd>WASD</kbd><span>DRIVE</span><kbd>X</kbd><span>DRIFT</span><kbd>SHIFT</kbd><span>BOOST</span><kbd>SPACE</kbd><span>HORN</span></div>
          <div class="hd-hint-row"><kbd>C</kbd><span>CAMERA</span><kbd>T</kbd><span>SPRINT</span><kbd>R</kbd><span>RESET</span><kbd>ESC</kbd><span>PAUSE</span></div>
        </div>
      </header>

      <aside class="hd-drift" aria-hidden="true">
        <div class="hd-drift-head">
          <span class="hd-drift-tag">DRIFT</span>
          <span class="hd-drift-unit">SCORE</span>
        </div>
        <div class="hd-drift-score">0</div>
        <div class="hd-drift-bar"><i></i></div>
      </aside>

      <section class="hd-race" aria-hidden="true">
        <header class="hd-race-head">
          <span class="hd-race-mode" data-race="mode">TIME TRIAL</span>
          <span class="hd-race-track">HORIZON RING</span>
          <span class="hd-race-net" data-mp-race="net"></span>
        </header>
        <div class="hd-race-mp">
          <div class="hd-race-pos">
            <span class="hd-race-label">POSITION</span>
            <b class="hd-race-pos-value" data-mp-race="pos">1/1</b>
          </div>
          <div class="hd-race-standings" data-mp-race="standings" aria-hidden="true"></div>
        </div>
        <div class="hd-race-grid">
          <div class="hd-race-cell">
            <span class="hd-race-label" data-race-label="lap">LAP</span>
            <span class="hd-race-lap" data-race="lap">1/3</span>
          </div>
          <div class="hd-race-cell hd-race-time-cell">
            <span class="hd-race-label" data-race-label="laptime">LAP TIME</span>
            <span class="hd-race-time" data-race="laptime">0:00.000</span>
          </div>
          <div class="hd-race-cell">
            <span class="hd-race-label" data-race-label="total">TOTAL</span>
            <span class="hd-race-total" data-race="total">0:00.000</span>
          </div>
        </div>
        <div class="hd-race-sub" data-race="sub">
          <span class="hd-race-stat">LAST <b data-race="last">--:--.---</b></span>
          <span class="hd-race-stat">BEST <b data-race="best">--:--.---</b></span>
          <span class="hd-race-sectors" aria-hidden="true"><i></i><i></i><i></i></span>
        </div>
        <div class="hd-race-record" data-race="record">RECORD LAP --:--.---</div>
      </section>
      <div class="hd-race-count" aria-hidden="true"><span data-race="count"></span></div>
      <div class="hd-race-wrong" aria-hidden="true">WRONG WAY</div>
      <div class="hd-race-finish" aria-hidden="true">
        <div class="hd-kicker" data-race="finish-kicker">HORIZON RING &middot; TIME TRIAL</div>
        <h3 data-race="finish-title">FINISHED</h3>
        <div class="hd-race-finish-rows">
          <div><span data-race-label="finish-total">TOTAL TIME</span><b data-race="finish-total">0:00.000</b></div>
          <div><span data-race-label="finish-best">BEST LAP</span><b data-race="finish-best">0:00.000</b></div>
        </div>
        <p class="hd-race-finish-note" data-race="finish-note"></p>
        <p class="hd-race-finish-hint" data-race="finish-hint"><kbd>R</kbd> RESTART &middot; <kbd>ESC</kbd> PAUSE</p>
      </div>

      <div class="hd-race-wreck" role="status" aria-live="polite">
        <span class="hd-race-wreck-title">WRECKED</span>
        <span class="hd-race-wreck-sub">RECOVERING &middot; HOLD POSITION</span>
      </div>
      <div class="hd-race-invuln" data-mp-race="invuln" aria-hidden="true"></div>
      <div class="hd-race-await" data-mp-race="await" role="status" aria-live="polite">FINISHED &middot; WAITING FOR RESULTS</div>
      <div class="hd-mp-toasts" role="status" aria-live="polite">
        <div class="hd-mp-toast" data-tone="info">
          <span class="hd-mp-toast-dot" aria-hidden="true"></span>
          <span class="hd-mp-toast-text"></span>
        </div>
      </div>

      <div class="hd-corner hd-bl">
        <div class="hd-map">
          <span class="hd-map-mode" aria-hidden="true">ENDLESS</span>
          <canvas class="hd-map-canvas" width="440" height="440"></canvas>
          <button type="button" class="bgp-map-resize" title="Drag to resize map" aria-label="Resize map">↘</button>
        </div>
        <div class="hd-distance">
          <span class="hd-distance-label">MAP [M] &middot; HOLD [B]</span>
          <span class="hd-distance-value">0.0 <i>KM</i></span>
        </div>
      </div>
      <div class="bgp-map-peek" aria-hidden="true">
        <canvas width="640" height="640"></canvas>
        <div class="bgp-map-peek-cap">RELEASE [B] TO CLOSE &middot; [M] FULL MAP &amp; FAST TRAVEL</div>
      </div>

      <div class="hd-corner hd-br">
        <div class="hd-damage" aria-hidden="true">
          <div class="hd-damage-top">
            <span class="hd-damage-label">CHASSIS</span>
            <span class="hd-damage-value">0%</span>
          </div>
          <div class="hd-damage-track"><i></i></div>
          <div class="hd-health-top">
            <span class="hd-health-label">INTEGRITY</span>
            <span class="hd-health-value">100 / 100 HP</span>
          </div>
          <div class="hd-health-track"><i></i></div>
          <div class="hd-warn" aria-hidden="true">
            <span class="hd-warn-lamp" data-warn="engine">ENG</span>
            <span class="hd-warn-lamp" data-warn="oil">OIL</span>
            <span class="hd-warn-lamp" data-warn="temp">TEMP</span>
          </div>
        </div>
        <div class="hd-speedo">
          <canvas class="hd-speedo-canvas" width="600" height="600"></canvas>
        </div>
      </div>

      <div class="hd-hitdir" aria-hidden="true">
        <i class="hd-hitdir-arrow"></i>
        <span class="hd-hitdir-text"></span>
      </div>
      <div class="hd-toasts" role="status" aria-live="polite"></div>
      <div class="hd-flash" aria-hidden="true"></div>
    `;

    this.hintEl = this.must('.hd-hint');
    this.clockEl = this.must('.hd-clock');
    this.periodEl = this.must('.hd-period');
    this.fpsEl = this.must('.hd-fps');
    this.surfaceEl = this.must('.hd-surface');
    this.surfaceLabelEl = this.must('.hd-surface-label');
    this.distanceEl = this.must('.hd-distance-value');
    this.driftEl = this.must('.hd-drift');
    this.driftScoreEl = this.must('.hd-drift-score');
    this.driftBarEl = this.must('.hd-drift-bar i');
    this.damageEl = this.must('.hd-damage');
    this.damageValueEl = this.must('.hd-damage-value');
    this.damageBarEl = this.must('.hd-damage-track i');
    this.healthValueEl = this.must('.hd-health-value');
    this.healthBarEl = this.must('.hd-health-track i');
    this.warnLampEls = {
      engine: this.must('.hd-warn-lamp[data-warn="engine"]'),
      oil: this.must('.hd-warn-lamp[data-warn="oil"]'),
      temp: this.must('.hd-warn-lamp[data-warn="temp"]'),
    };
    this.hitDirEl = this.must('.hd-hitdir');
    this.hitDirTextEl = this.must('.hd-hitdir-text');
    this.toastHost = this.must('.hd-toasts');
    this.flashEl = this.must('.hd-flash');
    this.gaugeCanvas = this.must<HTMLCanvasElement>('.hd-speedo-canvas');
    this.mapCanvas = this.must<HTMLCanvasElement>('.hd-map-canvas');
    this.mapEl = this.must<HTMLElement>('.hd-map');
    this.mapModeEl = this.must<HTMLElement>('.hd-map-mode');
    this.raceEl = this.must<HTMLElement>('.hd-race');
    this.raceLapEl = this.must<HTMLElement>('[data-race="lap"]');
    this.raceLapTimeEl = this.must<HTMLElement>('[data-race="laptime"]');
    this.raceTotalEl = this.must<HTMLElement>('[data-race="total"]');
    this.raceLastEl = this.must<HTMLElement>('[data-race="last"]');
    this.raceBestEl = this.must<HTMLElement>('[data-race="best"]');
    this.raceRecordEl = this.must<HTMLElement>('[data-race="record"]');
    this.raceSectorEls = Array.from(
      this.root.querySelectorAll<HTMLElement>('.hd-race-sectors i'),
    );
    this.raceCountWrap = this.must<HTMLElement>('.hd-race-count');
    this.raceCountEl = this.must<HTMLElement>('[data-race="count"]');
    this.raceWrongEl = this.must<HTMLElement>('.hd-race-wrong');
    this.raceFinishEl = this.must<HTMLElement>('.hd-race-finish');
    this.raceFinishTotalEl = this.must<HTMLElement>('[data-race="finish-total"]');
    this.raceFinishBestEl = this.must<HTMLElement>('[data-race="finish-best"]');
    this.raceFinishNoteEl = this.must<HTMLElement>('[data-race="finish-note"]');
    this.raceModeEl = this.must<HTMLElement>('[data-race="mode"]');
    this.raceTrackEl = this.must<HTMLElement>('.hd-race-track');
    this.raceLapLabelEl = this.must<HTMLElement>('[data-race-label="lap"]');
    this.raceLapTimeLabelEl = this.must<HTMLElement>('[data-race-label="laptime"]');
    this.raceTotalLabelEl = this.must<HTMLElement>('[data-race-label="total"]');
    this.raceSubEl = this.must<HTMLElement>('[data-race="sub"]');
    this.raceFinishTotalLabelEl = this.must<HTMLElement>('[data-race-label="finish-total"]');
    this.raceFinishBestLabelEl = this.must<HTMLElement>('[data-race-label="finish-best"]');
    this.raceNetEl = this.must<HTMLElement>('[data-mp-race="net"]');
    this.racePosEl = this.must<HTMLElement>('[data-mp-race="pos"]');
    this.raceStandingsEl = this.must<HTMLElement>('[data-mp-race="standings"]');
    this.raceFinishKickerEl = this.must<HTMLElement>('[data-race="finish-kicker"]');
    this.raceFinishTitleEl = this.must<HTMLElement>('[data-race="finish-title"]');
    this.raceFinishHintEl = this.must<HTMLElement>('[data-race="finish-hint"]');
    this.raceWreckEl = this.must<HTMLElement>('.hd-race-wreck');
    this.raceInvulnEl = this.must<HTMLElement>('[data-mp-race="invuln"]');
    this.raceAwaitEl = this.must<HTMLElement>('[data-mp-race="await"]');
    this.mpToastEl = this.must<HTMLElement>('.hd-mp-toast');
    this.mpToastTextEl = this.must<HTMLElement>('.hd-mp-toast-text');
    for (let i = 0; i < 8; i++) {
      const row = document.createElement('div');
      row.className = 'hd-race-standing';
      row.hidden = true;
      const pos = document.createElement('span');
      pos.className = 'hd-race-standing-pos';
      const name = document.createElement('span');
      name.className = 'hd-race-standing-name';
      const meta = document.createElement('span');
      meta.className = 'hd-race-standing-meta';
      row.append(pos, name, meta);
      this.raceStandingsEl.appendChild(row);
      this.raceStandingRows.push({ row, pos, name, meta });
    }

    this.gaugeCtx = this.gaugeCanvas.getContext('2d');
    this.mapCtx = this.mapCanvas.getContext('2d');
    this.mapCornerEl = this.root.querySelector<HTMLElement>('.hd-corner.hd-bl');
    this.mapPeekEl = this.root.querySelector<HTMLElement>('.bgp-map-peek');
    this.mapPeekCanvas = this.root.querySelector<HTMLCanvasElement>('.bgp-map-peek canvas');
    this.mapPeekCtx = this.mapPeekCanvas?.getContext('2d') ?? null;
    this.initDraggableResizableMap();
    this.ensureGauge();
    this.ensureMap();
    // Preheat the shared 2048² static relief in small per-frame slices while
    // the title screen is up so the minimap and full map rarely have to bake.
    getSharedRelief(RADAR_RELIEF_RES, this.world, SEA_LEVEL, false);
  }

  private must<T extends Element = HTMLElement>(selector: string): T {
    const el = this.root.querySelector<T>(selector);
    if (!el) throw new Error(`HUD: missing ${selector}`);
    return el;
  }

  /**
   * Switch the minimap between the static world raster and a live local
   * ribbon. Passing null restores the static map on the next frame.
   */
  setEndlessMap(source: EndlessMapSource | null): void {
    this.endlessMap = source;
    this.mapEl.classList.toggle('is-endless', source !== null);
    this.mapEl.classList.toggle('is-circuit', source?.closedLoop === true);
    this.mapModeEl.textContent = source?.label ?? 'ENDLESS';
  }

  /**
   * QA readback: scale-bar accuracy, basemap/relief presence and W18 cache
   * state (revision, build/cache-hit counters, profile kinds, junction masks).
   */
  getMapDebug(): MapDebug {
    return {
      viewMetres: MAP_VIEW_METERS,
      scaleMetres: this.mapScaleMetres,
      scaleBarPx: +this.mapScaleBarPx.toFixed(2),
      mapWidth: +this.mapW.toFixed(1),
      relief: this.mapImage !== null,
      endless: this.endlessMap !== null,
      focusX: +this.mapFocusX.toFixed(1),
      focusZ: +this.mapFocusZ.toFixed(1),
      revision: this.mapRevision,
      builds: this.mapBuilds,
      cacheHits: this.mapCacheHits,
      cacheKey: this.mapCacheKey,
      roadCount: this.mapRoadCount,
      profileKinds: [...this.mapProfileKinds],
      junctionCount: this.mapJunctionCount,
      circuit: this.endlessMap?.closedLoop === true,
      reliefRes: this.radarReliefCanvas?.width ?? this.radarFallbackRelief?.width ?? 0,
      sharedReliefRes: peekSharedRelief()?.width ?? 0,
      hudUpdates: this.hudUpdates,
      gaugeDraws: this.gaugeDraws,
      mapDraws: this.mapDraws,
    };
  }

  setVisible(visible: boolean): void {
    // `#hud` ships aria-hidden in index.html; only expose the live layer while
    // it is actually on screen so the toast live region can be announced.
    this.root.setAttribute('aria-hidden', visible ? 'false' : 'true');
    if (this.visible === visible) {
      this.root.classList.toggle('visible', visible);
      return;
    }
    this.visible = visible;
    this.root.classList.toggle('visible', visible);
    this.damageEl.classList.toggle('hd-visible', visible);
    if (visible) {
      this.hintStart = performance.now();
      this.hintFaded = false;
      this.hintEl.classList.remove('hd-faded');
      this.lastUpdate = performance.now();
      this.lastGaugeDraw = 0;
      this.lastMapDraw = 0;
      this.lastTextUpdate = 0;
      this.lastResizeCheck = 0;
      this.lastHpKey = '';
      this.lastStageKey = '';
      this.lastWarnKey = '';
      this.lastDamagePct = -1;
      this.ensureGauge();
      this.ensureMap();
      this.pumpToasts();
    } else {
      this.clearToasts();
      this.clearMultiplayerToast();
      this.resetCrashFx();
      this.clearHitDir();
      this.setStage('');
      this.drifting = false;
      this.boosting = false;
      this.root.classList.remove('hd-boosting');
      this.driftHideAt = 0;
      this.driftEl.classList.remove('hd-active', 'hd-hot');
      this.updateRace(null);
    }
  }

  update(data: HudData): void {
    if (!this.visible || !data || !data.telemetry) return;
    this.hudUpdates += 1;
    const now = performance.now();
    const dt = this.lastUpdate === 0 ? 1 / 60 : Math.min(0.1, (now - this.lastUpdate) / 1000);
    this.lastUpdate = now;

    const telemetry = data.telemetry;
    const vehicleId = clampVehicleId(telemetry.vehicleId, 'gt');
    if (vehicleId !== this.gaugeVehicleId) {
      this.gaugeVehicleId = vehicleId;
      const max = specOf(vehicleId).hudMaxKph;
      if (Number.isFinite(max) && max >= 100) {
        this.gaugeMaxKph = max;
        this.gaugeStatic = null;
        this.ensureGauge();
      }
    }
    const speedKph = Math.abs(finiteOr(telemetry.speedKph, 0));
    const targetKph = Math.min(this.gaugeMaxKph, speedKph);
    const targetRpm = clamp01(finiteOr(telemetry.rpm, 0));
    const boost = clamp01(finiteOr(telemetry.boost, 0));
    const boosting = telemetry.boosting === true;
    const driftingNow = telemetry.drifting === true;

    if (boosting !== this.boosting) {
      this.boosting = boosting;
      this.root.classList.toggle('hd-boosting', boosting);
    }

    if (this.reducedMotion) {
      this.needleKph = targetKph;
      this.shownRpm = targetRpm;
    } else {
      this.needleKph += (targetKph - this.needleKph) * Math.min(1, dt * 8);
      this.shownRpm += (targetRpm - this.shownRpm) * Math.min(1, dt * 10);
    }

    if (now - this.lastResizeCheck >= 1000) {
      this.lastResizeCheck = now;
      this.ensureGauge();
      this.ensureMap();
    }

    if (!this.hintFaded && now - this.hintStart >= HINT_MS) {
      this.hintFaded = true;
      this.hintEl.classList.add('hd-faded');
    }

    // Drift panel: lights up while drifting, lingers briefly so the score
    // reads after the slide finishes.
    if (driftingNow) {
      this.driftHideAt = 0;
      if (!this.drifting) {
        this.drifting = true;
        this.driftEl.classList.add('hd-active');
      }
    } else if (this.drifting && this.driftHideAt === 0) {
      this.driftHideAt = now + DRIFT_LINGER_MS;
    }
    if (this.driftHideAt !== 0 && now >= this.driftHideAt) {
      this.driftHideAt = 0;
      this.drifting = false;
      this.driftEl.classList.remove('hd-active', 'hd-hot');
    }

    const slipPct = Math.round(clamp01(finiteOr(telemetry.slip, 0)) * 100);
    if (slipPct !== this.lastSlipPct) {
      this.lastSlipPct = slipPct;
      this.driftBarEl.style.transform = `scaleX(${(slipPct / 100).toFixed(2)})`;
    }
    // Kept outside the change guard so re-entering a drift at the same slip
    // value still restores the "hot" glow removed when the panel hid.
    this.driftEl.classList.toggle('hd-hot', slipPct >= 60);

    this.updateRace(data.race ?? null);

    if (now - this.lastTextUpdate >= TEXT_INTERVAL_MS) {
      this.lastTextUpdate = now;
      this.updateTexts(data);
    }

    if (now - this.lastGaugeDraw >= GAUGE_INTERVAL_MS) {
      this.lastGaugeDraw = now;
      this.gaugeDraws += 1;
      this.drawGauge(speedKph, telemetry.gear, boost, boosting);
    }

    if (now - this.lastMapDraw >= MAP_INTERVAL_MS) {
      this.lastMapDraw = now;
      this.mapDraws += 1;
      this.lastSpeedKph = speedKph;
      const b = telemetry.biome ?? 'valley';
      this.lastBiomeLabel =
        b === 'alpine'
          ? 'MONTI LATTARI'
          : b === 'canyon'
            ? 'VALLE DI TRAMONTI'
            : b === 'coast'
              ? 'AMALFI COAST'
              : b === 'town'
                ? 'POSITANO'
                : b === 'highway'
                  ? 'SS163 AMALFI DRIVE'
                  : b === 'circuit'
                    ? 'HORIZON RING'
                    : b === 'endless'
                      ? 'ENDLESS HIGHWAY'
                      : 'VALLE DELLE FERRIERE';
      const px = finiteOr(telemetry.position?.x, 0);
      const pz = finiteOr(telemetry.position?.z, 0);
      const fx = finiteOr(telemetry.forward?.x, 0);
      const fz = finiteOr(telemetry.forward?.z, 1);
      this.drawMinimap(px, pz, fx, fz, this.drifting);
      if (this.mapPeekOpen) this.drawPeekMap(px, pz, fx, fz);
    }
  }

  /**
   * Time Trial / multiplayer race overlay: lap counter, live lap/total
   * clocks, last/best lap, sector pips, saved records, start countdown,
   * wrong-way warning and the finish summary. Multiplayer race adds the
   * position/standings panel and connection/latency chip. Writes only
   * changed text nodes.
   */
  private updateRace(race: RaceHudData | null): void {
    const on = race !== null && (race.mode === 'time-trial' || race.mode === 'race');
    if (on !== this.raceShown) {
      this.raceShown = on;
      this.raceEl.classList.toggle('hd-active', on);
      this.root.classList.toggle('hd-race-active', on);
    }
    const mp = on && race !== null && race.mode === 'race';
    if (mp !== (this.raceMode === 'race')) {
      this.raceMode = mp ? 'race' : 'time-trial';
      this.raceEl.classList.toggle('hd-race-online', mp);
      this.root.classList.toggle('hd-race-mp-active', mp);
      this.lastRaceModeKey = '';
      this.lastRacePosKey = '';
      this.lastRaceNetKey = '';
      this.lastStandingsKey = '';
      this.lastFinishKey = '';
    }
    if (!on || !race) {
      this.raceCountWrap.classList.remove('hd-show', 'hd-go');
      this.raceWrongEl.classList.remove('hd-show');
      this.raceFinishEl.classList.remove('hd-show');
      this.raceWreckEl.classList.remove('hd-show');
      this.raceInvulnEl.classList.remove('hd-show');
      this.raceAwaitEl.classList.remove('hd-show');
      this.lastRaceInvulnKey = '';
      this.lastCountKey = '';
      this.lastFinishKey = '';
      this.lastRaceLapKey = '';
      this.lastRaceLapTime = '';
      this.lastRaceTotal = '';
      this.lastRaceLast = '';
      this.lastRaceBest = '';
      this.lastRaceRecord = '';
      this.lastRaceSecKey = '';
      this.lastRaceModeKey = '';
      this.lastRaceNetKey = '';
      this.lastRacePosKey = '';
      this.lastStandingsKey = '';
      return;
    }

    const sprint = mp && race.track === 'highway';
    const modeKey = sprint ? 'race-highway' : mp ? 'race' : 'time-trial';
    if (modeKey !== this.lastRaceModeKey) {
      this.lastRaceModeKey = modeKey;
      this.lastFinishKey = '';
      this.raceEl.classList.toggle('hd-race-sprint', sprint);
      this.raceTrackEl.textContent = sprint ? 'ENDLESS HIGHWAY' : 'HORIZON RING';
      this.raceModeEl.textContent = mp ? (sprint ? 'MULTIPLAYER SPRINT' : 'MULTIPLAYER') : 'TIME TRIAL';
      this.raceLapLabelEl.textContent = sprint ? 'DISTANCE' : 'LAP';
      this.raceLapTimeLabelEl.textContent = sprint ? 'TIME' : 'LAP TIME';
      this.raceTotalLabelEl.textContent = sprint ? 'TO GO' : 'TOTAL';
      this.raceSubEl.hidden = sprint;
      this.raceFinishTotalLabelEl.textContent = 'TOTAL TIME';
      this.raceFinishBestLabelEl.textContent = sprint ? 'DISTANCE' : 'BEST LAP';
      this.raceFinishKickerEl.textContent = sprint
        ? 'ENDLESS HIGHWAY \u00b7 MULTIPLAYER SPRINT'
        : mp
          ? 'HORIZON RING \u00b7 MULTIPLAYER RACE'
          : 'HORIZON RING \u00b7 TIME TRIAL';
      this.raceFinishHintEl.innerHTML = mp
        ? '<kbd>ESC</kbd> LEAVE RACE'
        : '<kbd>R</kbd> RESTART &middot; <kbd>ESC</kbd> PAUSE';
    }

    if (mp) {
      const totalRacers = Math.max(1, Math.round(finiteOr(race.totalRacers, 1)));
      const pos = Math.max(1, Math.min(totalRacers, Math.round(finiteOr(race.position, 1))));
      const posKey = `${pos}/${totalRacers}`;
      if (posKey !== this.lastRacePosKey) {
        this.lastRacePosKey = posKey;
        this.racePosEl.textContent = posKey;
      }
      const conn = race.connection ?? 'connected';
      const lat = Math.max(0, Math.round(finiteOr(race.latencyMs, 0)));
      const code = (race.roomCode ?? '').toUpperCase();
      const netKey = `${code}|${conn}|${lat}`;
      if (netKey !== this.lastRaceNetKey) {
        this.lastRaceNetKey = netKey;
        const state =
          conn === 'connected' ? `${lat} MS` : conn === 'reconnecting' ? 'RECONNECTING' : 'OFFLINE';
        this.raceNetEl.textContent = code ? `ROOM ${code} \u00b7 ${state}` : state;
        this.raceNetEl.classList.toggle('hd-net-warn', conn === 'reconnecting');
        this.raceNetEl.classList.toggle('hd-net-off', conn === 'offline');
      }
      this.updateRaceStandings(race.standings, pos, sprint === true);
    } else if (this.lastStandingsKey !== '') {
      this.lastStandingsKey = '';
      for (let i = 0; i < this.raceStandingRows.length; i++) {
        const r = this.raceStandingRows[i];
        r.row.hidden = true;
        r.row.classList.remove('hd-local', 'hd-finished', 'hd-away');
      }
    }

    const total = Math.max(1, Math.round(finiteOr(race.totalLaps, 3)));
    const lap = Math.max(1, Math.min(total, Math.round(finiteOr(race.lap, 1))));
    const sprintDistanceM = Math.max(1, finiteOr(race.distanceM, 3000));
    const sprintProgressM = Math.min(sprintDistanceM, Math.max(0, finiteOr(race.progressM, 0)));
    const lapKey = sprint
      ? `s|${sprintProgressM.toFixed(1)}|${sprintDistanceM.toFixed(0)}`
      : `${lap}/${total}`;
    if (lapKey !== this.lastRaceLapKey) {
      this.lastRaceLapKey = lapKey;
      this.raceLapEl.textContent = sprint
        ? `${(sprintProgressM / 1000).toFixed(1)}/${(sprintDistanceM / 1000).toFixed(1)} KM`
        : `${lap}/${total}`;
    }

    const lapT = formatRaceTime(race.lapTime);
    if (lapT !== this.lastRaceLapTime) {
      this.lastRaceLapTime = lapT;
      this.raceLapTimeEl.textContent = lapT;
    }
    const totalT = sprint
      ? `${(Math.max(0, sprintDistanceM - sprintProgressM) / 1000).toFixed(1)} KM`
      : formatRaceTime(race.raceTime);
    if (totalT !== this.lastRaceTotal) {
      this.lastRaceTotal = totalT;
      this.raceTotalEl.textContent = totalT;
    }
    const lastT = race.lastLap == null ? '--:--.---' : formatRaceTime(race.lastLap);
    if (lastT !== this.lastRaceLast) {
      this.lastRaceLast = lastT;
      this.raceLastEl.textContent = lastT;
    }
    const bestT = race.bestLap == null ? '--:--.---' : formatRaceTime(race.bestLap);
    if (bestT !== this.lastRaceBest) {
      this.lastRaceBest = bestT;
      this.raceBestEl.textContent = bestT;
    }

    const sec = Math.max(0, Math.min(2, Math.floor(finiteOr(race.sector, 0))));
    const secKey = `${sec}|${lap}|${race.phase}`;
    if (secKey !== this.lastRaceSecKey) {
      this.lastRaceSecKey = secKey;
      for (let i = 0; i < this.raceSectorEls.length; i++) {
        this.raceSectorEls[i].classList.toggle('hd-done', i < sec);
        this.raceSectorEls[i].classList.toggle('hd-current', i === sec);
      }
    }

    let recKey: string;
    if (mp) {
      recKey = sprint
        ? `SPRINT ${(sprintDistanceM / 1000).toFixed(1)} KM`
        : `GRID ${this.racePosEl.textContent ?? ''} \u00b7 ${race.totalLaps ?? total} LAPS`;
      this.raceRecordEl.hidden = true;
    } else {
      const recLap =
        race.recordBestLap == null ? '--:--.---' : formatRaceTime(race.recordBestLap);
      const recTotal =
        race.recordBestTotal == null ? '' : `  \u00b7  TOTAL ${formatRaceTime(race.recordBestTotal)}`;
      recKey = `RECORD LAP ${recLap}${recTotal}`;
      this.raceRecordEl.hidden = false;
    }
    if (recKey !== this.lastRaceRecord) {
      this.lastRaceRecord = recKey;
      this.raceRecordEl.textContent = recKey;
    }

    let countKey = '';
    let countText = '';
    if (race.phase === 'countdown') {
      countKey = `n${Math.max(1, Math.min(5, Math.ceil(finiteOr(race.countdown, 0))))}`;
      countText = countKey.slice(1);
    } else if (
      race.phase === 'racing' &&
      race.raceTime >= 0 &&
      race.raceTime < 0.9 &&
      !race.finished
    ) {
      countKey = 'go';
      countText = 'GO';
    }
    if (countKey !== this.lastCountKey) {
      this.lastCountKey = countKey;
      this.raceCountEl.textContent = countText;
      this.raceCountWrap.classList.toggle('hd-show', countKey !== '');
      this.raceCountWrap.classList.toggle('hd-go', countKey === 'go');
    }

    this.raceWrongEl.classList.toggle(
      'hd-show',
      race.wrongWay === true && race.phase === 'racing',
    );

    // W22 multiplayer overlays: wreck hold, respawn invulnerability chip and
    // the post-finish "awaiting results" banner (solo Time Trial hides all).
    this.raceWreckEl.classList.toggle('hd-show', mp && race.respawning === true);
    const invulnLeft = mp ? Math.max(0, finiteOr(race.invulnSeconds, 0)) : 0;
    const invulnKey = invulnLeft > 0.05 ? invulnLeft.toFixed(1) : '';
    if (invulnKey !== this.lastRaceInvulnKey) {
      this.lastRaceInvulnKey = invulnKey;
      if (invulnKey) {
        this.raceInvulnEl.textContent = `INVULNERABLE \u00b7 ${invulnKey}S`;
      }
      this.raceInvulnEl.classList.toggle('hd-show', invulnKey !== '');
    }
    this.raceAwaitEl.classList.toggle(
      'hd-show',
      mp && race.finished === true && race.phase !== 'finished',
    );

    const fin = race.finished === true || race.phase === 'finished';
    if (fin) {
      const abandoned = mp && race.abandoned === true;
      let finKey: string;
      if (mp) {
        finKey = `mp|${sprint ? `s${sprintDistanceM}` : 'r'}|${abandoned ? 'dnf' : 'fin'}|${race.finishTime}|${race.bestLap ?? ''}|${race.position}|${race.totalRacers}`;
      } else {
        const notes: string[] = [];
        if (race.newBestTotal) notes.push('NEW BEST TOTAL');
        if (race.newBestLap) notes.push('NEW BEST LAP');
        finKey = `tt|${race.finishTime}|${race.bestLap ?? ''}|${notes.join('|')}`;
      }
      if (finKey !== this.lastFinishKey) {
        this.lastFinishKey = finKey;
        this.raceFinishTotalEl.textContent = formatRaceTime(race.finishTime);
        this.raceFinishBestEl.textContent =
          race.bestLap == null ? '--:--.---' : formatRaceTime(race.bestLap);
        if (mp) {
          const totalRacers = Math.max(1, Math.round(finiteOr(race.totalRacers, 1)));
          const pos = Math.max(1, Math.min(totalRacers, Math.round(finiteOr(race.position, 1))));
          if (abandoned) {
            this.raceFinishTitleEl.textContent = 'DID NOT FINISH';
            this.raceFinishTotalEl.textContent = '--:--.---';
            this.raceFinishBestEl.textContent = '--:--.---';
            this.raceFinishNoteEl.textContent = `P${pos} OF ${totalRacers}`;
          } else {
            this.raceFinishTitleEl.textContent = `P${pos} OF ${totalRacers}`;
            if (sprint) {
              this.raceFinishNoteEl.textContent = `SPRINT COMPLETE \u00b7 ${(sprintDistanceM / 1000).toFixed(1)} KM`;
              this.raceFinishBestEl.textContent = `${(sprintDistanceM / 1000).toFixed(1)} KM`;
            } else {
              this.raceFinishNoteEl.textContent =
                race.bestLap == null
                  ? 'RACE COMPLETE'
                  : `RACE COMPLETE \u00b7 BEST LAP ${formatRaceTime(race.bestLap)}`;
            }
          }
        } else {
          const notes: string[] = [];
          if (race.newBestTotal) notes.push('NEW BEST TOTAL');
          if (race.newBestLap) notes.push('NEW BEST LAP');
          this.raceFinishTitleEl.textContent = 'FINISHED';
          this.raceFinishNoteEl.textContent = notes.length
            ? notes.join(' \u00b7 ')
            : 'TIME TRIAL COMPLETE';
        }
      }
    }
    this.raceFinishEl.classList.toggle('hd-show', fin);
  }

  /**
   * Multiplayer standings rows: position, name (textContent only) and
   * lap/gap or finish/away state (W22: finished rows show their finish time,
   * disconnected/abandoned racers show AWAY).
   */
  private updateRaceStandings(
    standings: readonly RaceStandingHud[] | undefined,
    localPos: number,
    sprint = false,
  ): void {
    const list = standings ?? [];
    const rows = this.raceStandingRows;
    const n = Math.min(list.length, rows.length);
    let key = (sprint ? 's|' : 'r|') + String(n) + '|';
    for (let i = 0; i < n; i++) {
      const s = list[i];
      key += `${s.position}:${s.lap}:${Math.round(s.gap ?? 0)}:${s.connected === false ? 0 : 1}:${s.isLocal ? 1 : 0}:${s.finished ? 1 : 0}:${Math.round(s.finishTime ?? 0)}:${s.name};`;
    }
    if (key === this.lastStandingsKey) return;
    this.lastStandingsKey = key;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (i >= n) {
        r.row.hidden = true;
        r.row.classList.remove('hd-local', 'hd-finished', 'hd-away');
        continue;
      }
      const s = list[i];
      r.row.hidden = false;
      const pos = Math.max(1, Math.round(finiteOr(s.position, i + 1)));
      const posT = `${pos}`;
      if (r.pos.textContent !== posT) r.pos.textContent = posT;
      const nameT = s.name || 'RACER';
      if (r.name.textContent !== nameT) r.name.textContent = nameT;
      const gap = s.gap;
      const lap = Math.max(1, Math.round(finiteOr(s.lap, 1)));
      const away = s.connected === false;
      const finished = !away && s.finished === true;
      let metaT: string;
      if (away) {
        metaT = 'AWAY';
      } else if (finished) {
        const ft = s.finishTime;
        metaT = ft != null && Number.isFinite(ft) && ft > 0 ? `FIN ${formatRaceTime(ft)}` : 'FINISHED';
      } else if (gap != null && gap > 0.5 && i > 0) {
        metaT = `+${Math.round(gap)} M`;
      } else {
        metaT = sprint ? 'SPRINT' : `LAP ${lap}`;
      }
      if (r.meta.textContent !== metaT) r.meta.textContent = metaT;
      r.row.classList.toggle('hd-local', s.isLocal === true);
      r.row.classList.toggle('hd-finished', finished);
      r.row.classList.toggle('hd-away', away);
    }
    this.raceStandingsEl.classList.toggle('hd-show', n > 0);
  }

  toast(message: string): void {
    const text = message.trim();
    if (!text || !this.visible) return;
    this.toastQueue.push(text);
    this.pumpToasts();
  }

  /**
   * Replace whatever toast is showing/queued and show this one right away.
   * Used for live mode switches (camera cycle) so rapid presses update one
   * toast instead of building a backlog.
   */
  toastInstant(message: string): void {
    const text = message.trim();
    if (!text || !this.visible) return;
    this.clearToasts();
    this.toastQueue.push(text);
    this.pumpToasts();
  }

  /**
   * Transient multiplayer event toast (wrong way, lap, finish, wreck, join /
   * leave). Single slot: a newer event replaces the visible text and restarts
   * the ~2.5 s auto-expire. The text is written with `textContent` only.
   */
  showMultiplayerToast(text: string, tone: MultiplayerToastTone = 'info'): void {
    const clean = (text || '').trim();
    if (!clean || !this.visible) return;
    window.clearTimeout(this.mpToastTimer);
    window.clearTimeout(this.mpToastOutTimer);
    this.mpToastTimer = 0;
    this.mpToastOutTimer = 0;
    const el = this.mpToastEl;
    const nextTone: MultiplayerToastTone =
      tone === 'good' || tone === 'warn' || tone === 'bad' ? tone : 'info';
    if (el.dataset.tone !== nextTone) el.dataset.tone = nextTone;
    if (this.mpToastTextEl.textContent !== clean) {
      this.mpToastTextEl.textContent = clean;
    }
    el.classList.add('hd-show');
    this.mpToastTimer = window.setTimeout(() => {
      this.mpToastTimer = 0;
      el.classList.remove('hd-show');
      this.mpToastOutTimer = window.setTimeout(() => {
        this.mpToastOutTimer = 0;
        if (el.classList.contains('hd-show')) return;
        this.mpToastTextEl.textContent = '';
      }, MP_TOAST_OUT_MS);
    }, MP_TOAST_HOLD_MS);
  }

  /** Hide the multiplayer event toast immediately (HUD hidden / race exit). */
  clearMultiplayerToast(): void {
    window.clearTimeout(this.mpToastTimer);
    window.clearTimeout(this.mpToastOutTimer);
    this.mpToastTimer = 0;
    this.mpToastOutTimer = 0;
    this.mpToastEl.classList.remove('hd-show');
    this.mpToastEl.dataset.tone = 'info';
    this.mpToastTextEl.textContent = '';
  }

  /**
   * Map a normalized race event (`RaceClientEvent`-like) to a HUD toast
   * and/or the damage flash. Purely remote/unknown events are ignored.
   * Returns true when a toast was shown.
   */
  notifyMultiplayerEvent(notice: MultiplayerEventNotice | string): boolean {
    const n: MultiplayerEventNotice =
      typeof notice === 'string' ? { type: notice } : (notice ?? { type: '' });
    const type = (n.type || '').trim();
    const local = n.isLocal !== false;
    const name = (n.name || '').trim() || 'RACER';
    const custom = (n.text || '').trim();
    switch (type) {
      case 'wrongWay':
        if (!local) return false;
        return this.mpToastWith(custom || 'WRONG WAY \u00b7 TURN AROUND', 'warn');
      case 'lap': {
        if (!local) return false;
        const lap = Math.max(1, Math.round(finiteOr(n.lap, 1)));
        const total = Math.max(0, Math.round(finiteOr(n.totalLaps, 0)));
        if (custom) return this.mpToastWith(custom, 'good');
        const label =
          total > 0
            ? lap >= total
              ? `FINAL LAP \u00b7 ${lap}/${total}`
              : `LAP ${lap}/${total}`
            : `LAP ${lap}`;
        return this.mpToastWith(label, 'good');
      }
      case 'finish': {
        if (!local) return false;
        const pos = Math.max(0, Math.round(finiteOr(n.position, 0)));
        return this.mpToastWith(
          custom || (pos > 0 ? `FINISHED \u00b7 P${pos}` : 'FINISHED'),
          'good',
        );
      }
      case 'wreck':
        if (!local) return false;
        return this.mpToastWith(custom || 'WRECKED \u00b7 RECOVERING', 'bad');
      case 'respawn':
        if (!local) return false;
        return this.mpToastWith(custom || 'BACK ON TRACK', 'info');
      case 'damage':
        if (local) {
          const loss = Math.max(0, finiteOr(n.hpLoss, 0));
          if (loss > 0) this.flashMultiplayerDamage(loss);
        }
        return false;
      case 'playerJoined':
        return this.mpToastWith(custom || `${name} JOINED`, 'info');
      case 'playerLeft':
        return this.mpToastWith(custom || `${name} LEFT`, 'info');
      default:
        return custom ? this.mpToastWith(custom, 'info') : false;
    }
  }

  private mpToastWith(text: string, tone: MultiplayerToastTone): boolean {
    if (!this.visible) return false;
    this.showMultiplayerToast(text, tone);
    return true;
  }

  /**
   * Server-authoritative multiplayer damage feedback: screen-edge flash,
   * HUD kick and optional directional HP popup. Never mutates local car HP.
   */
  flashMultiplayerDamage(
    hpLoss = 0,
    direction?: string,
    side?: 'left' | 'right',
  ): void {
    if (!this.visible) return;
    const loss = Number.isFinite(hpLoss) ? Math.max(0, hpLoss) : 0;
    const intensity = Math.min(1, 0.3 + (loss / 40) * 0.7);
    this.crash(intensity, loss, direction, side);
  }

  /**
   * Impact feedback. `intensity` is 0..1 and scales the screen-edge flash and
   * the HUD kick. Optional `hpLoss` + `direction`/`side` drive the directional
   * damage popup and heavy-hit flash. Repeated calls restart the FX.
   */
  crash(
    intensity: number,
    hpLoss = 0,
    direction?: string,
    side?: 'left' | 'right',
  ): void {
    if (!this.visible) return;
    const amount = clamp01(finiteOr(intensity, 0.5));
    const loss = Number.isFinite(hpLoss) ? Math.max(0, hpLoss) : 0;
    if (amount < 0.02) return;
    const lossBoost = clamp01(loss / 40);

    window.clearTimeout(this.crashTimer);

    this.flashEl.style.setProperty('--hd-crash', clamp01(amount * 0.72 + lossBoost * 0.45).toFixed(3));
    this.flashEl.classList.remove('hd-impact');
    // Restart the CSS animations.
    void this.flashEl.offsetWidth;
    this.flashEl.classList.add('hd-impact');

    this.damageEl.classList.remove('hd-hit');
    void this.damageEl.offsetWidth;
    this.damageEl.classList.add('hd-hit');

    if (direction) this.showHitDirection(direction, side, loss);

    if (!this.reducedMotion) {
      this.root.style.setProperty('--hd-shake', (0.35 + amount * 0.65).toFixed(3));
      this.root.classList.remove('hd-shake');
      void this.root.offsetWidth;
      this.root.classList.add('hd-shake');
    }

    this.crashTimer = window.setTimeout(() => this.resetCrashFx(), CRASH_FX_MS);
  }

  /** Directional damage popup around the centre reticle. */
  private showHitDirection(
    direction: string,
    side: 'left' | 'right' | undefined,
    hpLoss: number,
  ): void {
    let dir = 'front';
    const s = side === 'left' ? 'left' : side === 'right' ? 'right' : '';
    switch (direction) {
      case 'rear':
        dir = 'rear';
        break;
      case 'side':
        dir = s || 'left';
        break;
      case 'front-corner':
        dir = s ? `front-${s}` : 'front';
        break;
      case 'rear-corner':
        dir = s ? `rear-${s}` : 'rear';
        break;
      default:
        dir = 'front';
        break;
    }
    this.clearHitDir();
    this.hitDirTextEl.textContent =
      hpLoss >= 0.5 ? `-${Math.max(1, Math.round(hpLoss))} HP` : 'IMPACT';
    this.hitDirEl.dataset.dir = dir;
    this.hitDirEl.classList.add('hd-show', `hd-dir-${dir}`);
    const timer = window.setTimeout(() => this.clearHitDir(), 1150);
    this.hitDirTimer = timer;
  }

  private clearHitDir(): void {
    if (this.hitDirTimer) {
      window.clearTimeout(this.hitDirTimer);
      this.hitDirTimer = 0;
    }
    this.hitDirEl.classList.remove(
      'hd-show',
      'hd-dir-front',
      'hd-dir-rear',
      'hd-dir-left',
      'hd-dir-right',
      'hd-dir-front-left',
      'hd-dir-front-right',
      'hd-dir-rear-left',
      'hd-dir-rear-right',
    );
    this.hitDirEl.removeAttribute('data-dir');
  }

  /** Apply a damage-stage class to the HUD root and vitals card. */
  private setStage(stage: string): void {
    if (stage === this.lastStageKey) return;
    const stages = ['light', 'moderate', 'heavy', 'critical', 'wrecked'];
    for (const s of stages) {
      this.root.classList.remove(`hd-state-${s}`);
      this.damageEl.classList.remove(`hd-stage-${s}`);
    }
    this.lastStageKey = stage;
    if (stage && stages.includes(stage)) {
      this.root.classList.add(`hd-state-${stage}`);
      this.damageEl.classList.add(`hd-stage-${stage}`);
    }
  }

  private resetCrashFx(): void {
    window.clearTimeout(this.crashTimer);
    this.crashTimer = 0;
    this.flashEl.classList.remove('hd-impact');
    this.root.classList.remove('hd-shake');
    this.damageEl.classList.remove('hd-hit');
  }

  private updateTexts(data: HudData): void {
    const clock = formatClock(data.timeOfDay);
    if (clock !== this.lastClock) {
      this.lastClock = clock;
      this.clockEl.textContent = clock;
    }

    const period = periodLabel(data.timeOfDay);
    if (period !== this.lastPeriod) {
      this.lastPeriod = period;
      this.periodEl.textContent = period;
    }

    const fps = `${Math.max(1, Math.round(finiteOr(data.fps, 60)))} FPS`;
    if (fps !== this.lastFps) {
      this.lastFps = fps;
      this.fpsEl.textContent = fps;
    }

    const surfaceRaw = data.telemetry.surface;
    const surface = typeof surfaceRaw === 'string' && surfaceRaw.length > 0 ? surfaceRaw : 'asphalt';
    if (surface !== this.lastSurface) {
      this.lastSurface = surface;
      this.surfaceEl.dataset.surface = surface;
      this.surfaceLabelEl.textContent = surface.toUpperCase();
    }

    const distance = finiteOr(data.distanceKm, 0).toFixed(1);
    if (distance !== this.lastDistance) {
      this.lastDistance = distance;
      this.distanceEl.innerHTML = `${distance} <i>KM</i>`;
    }

    if (this.drifting) {
      const rawScore = finiteOr(data.driftScore, 0);
      const score = Math.max(0, Math.round(rawScore)).toLocaleString('en-US');
      if (score !== this.lastDriftScore) {
        this.lastDriftScore = score;
        this.driftScoreEl.textContent = score;
      }
    }

    // Vehicle damage strip + integrity + warning lamps.
    const telemetry = data.telemetry;
    const rawDamage = telemetry.damage;
    const vehicleId = clampVehicleId(telemetry.vehicleId, 'gt');
    const spec = specOf(vehicleId);
    const maxHp = Math.max(1, finiteOr(telemetry.maxHp, spec.maxHp));
    const hp = Math.max(
      0,
      Math.min(maxHp, finiteOr(telemetry.hp, maxHp * (1 - clamp01(finiteOr(rawDamage, 0))))),
    );
    const wrecked = data.wrecked === true || telemetry.wrecked === true || hp <= 0;
    const damage = wrecked ? 1 : Math.max(0, Math.min(1, 1 - hp / maxHp));
    const pct = Math.round(damage * 100);
    if (pct !== this.lastDamagePct) {
      this.lastDamagePct = pct;
      this.damageValueEl.textContent = `${pct}%`;
      this.damageBarEl.style.width = `${pct}%`;
      this.damageEl.classList.toggle('hd-critical', pct >= 65);
      this.damageEl.classList.toggle('hd-damaged', pct > 2);
    }
    const hpShown = Math.max(0, Math.ceil(hp - 1e-6));
    const hpKey = `${hpShown}/${Math.round(maxHp)}`;
    if (hpKey !== this.lastHpKey) {
      this.lastHpKey = hpKey;
      this.healthValueEl.textContent = `${hpShown} / ${Math.round(maxHp)} HP`;
      const frac = Math.max(0, Math.min(1, hp / maxHp));
      this.healthBarEl.style.width = `${(frac * 100).toFixed(1)}%`;
    }
    const stageRaw = typeof telemetry.damageStage === 'string' ? telemetry.damageStage : '';
    const stage = wrecked
      ? 'wrecked'
      : stageRaw === 'light' ||
          stageRaw === 'moderate' ||
          stageRaw === 'heavy' ||
          stageRaw === 'critical'
        ? stageRaw
        : damage >= 0.75
          ? 'critical'
          : damage >= 0.5
            ? 'heavy'
            : damage >= 0.25
              ? 'moderate'
              : damage > 0
                ? 'light'
                : 'healthy';
    this.setStage(stage === 'healthy' ? '' : stage);
    this.damageEl.classList.toggle('hd-hp-warn', damage >= 0.5);
    this.damageEl.classList.toggle('hd-hp-crit', damage >= 0.75 || wrecked);
    this.damageEl.classList.toggle('hd-wrecked', wrecked);
    const warnKey = `${stage === 'heavy' || stage === 'critical' || stage === 'wrecked' ? 'E' : ''}${stage === 'critical' || stage === 'wrecked' ? 'T' : ''}${stage === 'wrecked' ? 'O' : ''}`;
    if (warnKey !== this.lastWarnKey) {
      this.lastWarnKey = warnKey;
      this.warnLampEls.engine.classList.toggle('hd-lit', warnKey.includes('E'));
      this.warnLampEls.temp.classList.toggle('hd-lit', warnKey.includes('T'));
      this.warnLampEls.oil.classList.toggle('hd-lit', warnKey.includes('O'));
    }
  }

  // ── Speedometer ────────────────────────────────────────────────────────

  private ensureGauge(): void {
    const canvas = this.gaugeCanvas;
    const cssW = canvas.clientWidth || 300;
    const cssH = canvas.clientHeight || 300;
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    const bw = Math.max(1, Math.round(cssW * dpr));
    const bh = Math.max(1, Math.round(cssH * dpr));
    if (canvas.width === bw && canvas.height === bh && this.gaugeStatic) return;

    canvas.width = bw;
    canvas.height = bh;
    this.gaugeCtx = canvas.getContext('2d');
    this.gaugeDpr = dpr;
    const size = Math.min(cssW, cssH);
    const s = size / 300;
    this.gauge = {
      w: cssW,
      h: cssH,
      cx: cssW / 2,
      cy: cssH / 2,
      r: size * 0.34,
      s,
    };
    this.fontSpeed = `800 ${58 * s}px ${FONT_STACK}`;
    this.fontUnit = `700 ${8.5 * s}px ${FONT_STACK}`;
    this.fontGear = `800 ${13 * s}px ${FONT_STACK}`;
    this.fontMicro = `700 ${7.2 * s}px ${FONT_STACK}`;
    this.buildGaugeStatic();
  }

  private buildGaugeStatic(): void {
    const ctx = this.gaugeCtx;
    const { w, h, cx, cy, r, s } = this.gauge;
    if (!ctx) return;

    const canvas = document.createElement('canvas');
    canvas.width = this.gaugeCanvas.width;
    canvas.height = this.gaugeCanvas.height;
    const c = canvas.getContext('2d');
    if (!c) return;
    c.setTransform(this.gaugeDpr, 0, 0, this.gaugeDpr, 0, 0);
    c.clearRect(0, 0, w, h);

    // Outer hairline rings.
    c.beginPath();
    c.arc(cx, cy, r + 17 * s, 0, TAU);
    c.strokeStyle = 'rgba(245, 247, 252, 0.055)';
    c.lineWidth = 1;
    c.stroke();

    c.beginPath();
    c.arc(cx, cy, r - 40 * s, 0, TAU);
    c.strokeStyle = 'rgba(245, 247, 252, 0.035)';
    c.lineWidth = 1;
    c.stroke();

    // Speed track.
    c.beginPath();
    c.arc(cx, cy, r, GAUGE_START, GAUGE_START + GAUGE_SWEEP);
    c.strokeStyle = 'rgba(245, 247, 252, 0.085)';
    c.lineWidth = 3.6 * s;
    c.lineCap = 'round';
    c.stroke();

    // Redline arc.
    c.beginPath();
    c.arc(
      cx,
      cy,
      r,
      GAUGE_START + GAUGE_SWEEP * REDLINE_FRACTION,
      GAUGE_START + GAUGE_SWEEP,
    );
    c.strokeStyle = 'rgba(255, 92, 48, 0.5)';
    c.lineWidth = 4.2 * s;
    c.stroke();

    // Tick marks.
    c.lineCap = 'round';
    for (let i = 0; i <= TICK_COUNT; i += 1) {
      const angle = GAUGE_START + (i / TICK_COUNT) * GAUGE_SWEEP;
      const major = i % 4 === 0;
      const half = i % 2 === 0;
      const outer = r - 5 * s;
      const inner = outer - (major ? 12 * s : half ? 8 * s : 5 * s);
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      c.beginPath();
      c.moveTo(cx + cos * outer, cy + sin * outer);
      c.lineTo(cx + cos * inner, cy + sin * inner);
      c.strokeStyle = major
        ? 'rgba(245, 247, 252, 0.56)'
        : half
          ? 'rgba(245, 247, 252, 0.24)'
          : 'rgba(245, 247, 252, 0.12)';
      c.lineWidth = major ? 1.6 * s : 1 * s;
      c.stroke();
    }

    // Scale labels every 40 km/h.
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.font = `600 ${9 * s}px ${FONT_STACK}`;
    for (let i = 0; i <= TICK_COUNT; i += LABEL_EVERY) {
      const angle = GAUGE_START + (i / TICK_COUNT) * GAUGE_SWEEP;
      const radius = r - 27 * s;
      const value = Math.round((i / TICK_COUNT) * this.gaugeMaxKph);
      c.fillStyle =
        value >= this.gaugeMaxKph * 0.8 ? 'rgba(255, 138, 92, 0.9)' : 'rgba(245, 247, 252, 0.42)';
      c.fillText(String(value), cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius);
    }

    // Boost track (outer ring).
    c.beginPath();
    c.arc(cx, cy, r + 9 * s, GAUGE_START, GAUGE_START + GAUGE_SWEEP);
    c.strokeStyle = 'rgba(245, 247, 252, 0.06)';
    c.lineWidth = 2.4 * s;
    c.lineCap = 'round';
    c.stroke();

    this.gaugeStatic = canvas;

    // Gradients are tied to the live context; rebuild whenever the canvas resizes.
    const speed = ctx.createLinearGradient(cx - r, cy + r, cx + r, cy - r);
    speed.addColorStop(0, '#ffd0a6');
    speed.addColorStop(0.45, ACCENT_WARM);
    speed.addColorStop(0.82, ACCENT);
    speed.addColorStop(1, '#ff3d2e');
    this.speedGradient = speed;

    const rpm = ctx.createLinearGradient(cx - 46 * s, cy, cx + 46 * s, cy);
    rpm.addColorStop(0, ACCENT_2);
    rpm.addColorStop(0.5, '#9fe8ff');
    rpm.addColorStop(0.8, ACCENT);
    rpm.addColorStop(1, '#ff3d2e');
    this.rpmGradient = rpm;

    const boost = ctx.createLinearGradient(cx - 56 * s, cy, cx + 56 * s, cy);
    boost.addColorStop(0, ACCENT_2);
    boost.addColorStop(0.6, '#8fe6ff');
    boost.addColorStop(1, '#ffb46e');
    this.boostGradient = boost;
  }

  private drawGauge(
    speedKph: number,
    gear: number,
    boost: number,
    boosting: boolean,
  ): void {
    const ctx = this.gaugeCtx;
    if (!ctx) return;
    const { cx, cy, r, s } = this.gauge;
    const dpr = this.gaugeDpr;
    const frac = clamp01(this.needleKph / this.gaugeMaxKph);

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.gaugeCanvas.width, this.gaugeCanvas.height);
    if (this.gaugeStatic) ctx.drawImage(this.gaugeStatic, 0, 0);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Ticks brighten as the needle sweeps past them.
    ctx.lineCap = 'round';
    const litTicks = Math.floor(frac * TICK_COUNT);
    for (let i = 0; i <= litTicks; i += 1) {
      const angle = GAUGE_START + (i / TICK_COUNT) * GAUGE_SWEEP;
      const major = i % 4 === 0;
      const half = i % 2 === 0;
      const outer = r - 5 * s;
      const inner = outer - (major ? 12 * s : half ? 8 * s : 5 * s);
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      ctx.beginPath();
      ctx.moveTo(cx + cos * outer, cy + sin * outer);
      ctx.lineTo(cx + cos * inner, cy + sin * inner);
      ctx.strokeStyle = major
        ? 'rgba(255, 206, 170, 0.82)'
        : half
          ? 'rgba(255, 196, 156, 0.42)'
          : 'rgba(255, 190, 150, 0.24)';
      ctx.lineWidth = major ? 1.6 * s : 1 * s;
      ctx.stroke();
    }

    // Speed sweep.
    if (frac > 0.002 && this.speedGradient) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, r, GAUGE_START, GAUGE_START + GAUGE_SWEEP * frac);
      ctx.strokeStyle = this.speedGradient;
      ctx.lineWidth = (3.6 + 1.2 * frac) * s;
      ctx.lineCap = 'round';
      if (frac > 0.35) {
        ctx.shadowColor = frac > 0.78 ? 'rgba(255, 92, 48, 0.9)' : 'rgba(255, 190, 150, 0.55)';
        ctx.shadowBlur = (8 + 26 * frac) * s;
      }
      ctx.stroke();
      ctx.restore();

      const tipAngle = GAUGE_START + GAUGE_SWEEP * frac;
      ctx.save();
      ctx.shadowColor = ACCENT;
      ctx.shadowBlur = (10 + 16 * frac) * s;
      ctx.beginPath();
      ctx.arc(cx + Math.cos(tipAngle) * r, cy + Math.sin(tipAngle) * r, (3.2 + 1.6 * frac) * s, 0, TAU);
      ctx.fillStyle = '#fff5ec';
      ctx.fill();
      ctx.restore();
    }

    // Boost arc (outer).
    const b = clamp01(boost);
    if (b > 0.004 && this.boostGradient) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, r + 9 * s, GAUGE_START, GAUGE_START + GAUGE_SWEEP * b);
      ctx.strokeStyle = this.boostGradient;
      ctx.lineWidth = 2.4 * s;
      ctx.lineCap = 'round';
      if (boosting) {
        ctx.shadowColor = ACCENT_2;
        ctx.shadowBlur = 12 * s;
      }
      ctx.stroke();
      ctx.restore();
    }

    // RPM bar inside the top of the dial.
    const rpmClamped = clamp01(this.shownRpm);
    const barW = 92 * s;
    const barH = 3.2 * s;
    const barX = cx - barW / 2;
    const barY = cy - 54 * s;
    roundRect(ctx, barX, barY, barW, barH, barH / 2);
    ctx.fillStyle = 'rgba(245, 247, 252, 0.1)';
    ctx.fill();
    if (rpmClamped > 0.004 && this.rpmGradient) {
      ctx.save();
      if (rpmClamped > 0.86) {
        ctx.shadowColor = ACCENT;
        ctx.shadowBlur = 10 * s;
      }
      roundRect(ctx, barX, barY, Math.max(barH, barW * rpmClamped), barH, barH / 2);
      ctx.fillStyle = this.rpmGradient;
      ctx.fill();
      ctx.restore();
    }
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = this.fontMicro;
    ctx.fillStyle = 'rgba(245, 247, 252, 0.36)';
    ctx.fillText('R P M', cx, cy - 63 * s);

    // Digital speed: digits swell and glow as the needle climbs, so the
    // readout itself feels faster rather than only reporting a bigger number.
    ctx.save();
    ctx.textBaseline = 'alphabetic';
    ctx.font = this.fontSpeed;
    ctx.fillStyle = '#f8faff';
    ctx.shadowColor = frac > 0.7 ? 'rgba(255, 112, 58, 0.85)' : 'rgba(255, 106, 61, 0.34)';
    ctx.shadowBlur = (18 + 30 * frac * frac) * s;
    const grow = 1 + 0.085 * frac * frac;
    ctx.translate(cx, cy + 6 * s);
    ctx.scale(grow, grow);
    ctx.fillText(String(Math.round(speedKph)), 0, 0);
    ctx.restore();

    ctx.font = this.fontUnit;
    ctx.fillStyle = 'rgba(245, 247, 252, 0.5)';
    ctx.fillText('K M / H', cx, cy + 23 * s);

    // Gear badge.
    const safeGear = Number.isFinite(gear) ? Math.floor(gear) : 0;
    const gearLabel = safeGear < 0 ? 'R' : safeGear === 0 ? 'N' : String(Math.min(6, safeGear));
    const gw = 46 * s;
    const gh = 22 * s;
    const gx = cx - gw / 2;
    const gy = cy + 38 * s;
    roundRect(ctx, gx, gy, gw, gh, 6 * s);
    ctx.fillStyle = 'rgba(7, 11, 19, 0.72)';
    ctx.fill();
    ctx.strokeStyle =
      safeGear < 0 ? 'rgba(255, 106, 61, 0.75)' : 'rgba(245, 247, 252, 0.16)';
    ctx.lineWidth = 1 * s;
    ctx.stroke();
    ctx.font = this.fontGear;
    ctx.fillStyle = safeGear < 0 ? ACCENT : '#f8faff';
    ctx.textBaseline = 'middle';
    ctx.fillText(gearLabel, cx, gy + gh / 2 + 0.8 * s);

    // Boost readout under the gear.
    ctx.font = this.fontMicro;
    const boostPct = Math.round(clamp01(boost) * 100);
    ctx.fillStyle = boosting
      ? 'rgba(77, 216, 255, 0.95)'
      : boost > 0.02
        ? 'rgba(245, 247, 252, 0.46)'
        : 'rgba(245, 247, 252, 0.24)';
    ctx.fillText(`BOOST ${boostPct}%`, cx, cy + 74 * s);
    ctx.textBaseline = 'alphabetic';
  }

  // ── Minimap ────────────────────────────────────────────────────────────

  private ensureMap(): void {
    const canvas = this.mapCanvas;
    const cssW = canvas.clientWidth || 210;
    const cssH = canvas.clientHeight || 210;
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    const bw = Math.max(1, Math.round(cssW * dpr));
    const bh = Math.max(1, Math.round(cssH * dpr));
    if (canvas.width === bw && canvas.height === bh && this.mapChrome) return;

    canvas.width = bw;
    canvas.height = bh;
    this.mapCtx = canvas.getContext('2d');
    this.mapDpr = dpr;
    this.mapW = cssW;
    this.mapH = cssH;
    this.buildMapChrome();
  }

  /**
   * Hillshaded biome raster for the static world map. Sampled on a coarse grid
   * (reliefAt = terrain only, no road blending) then upscaled with smoothing,
   * so it stays a one-off ~30 ms build instead of touching the frame budget.
   */
  private buildReliefCanvas(size: number): HTMLCanvasElement | null {
    const n = MAP_RELIEF_RES;
    const canvas = document.createElement('canvas');
    canvas.width = n;
    canvas.height = n;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    const heights = new Float32Array(n * n);
    const step = size / (n - 1);
    const half = size / 2;
    const reliefAt = this.world.reliefAt;
    for (let r = 0; r < n; r += 1) {
      const z = -half + r * step;
      for (let c = 0; c < n; c += 1) {
        const x = -half + c * step;
        heights[r * n + c] = reliefAt
          ? reliefAt.call(this.world, x, z)
          : this.world.heightAt(x, z);
      }
    }

    const image = ctx.createImageData(n, n);
    const data = image.data;
    // Light from the north-west, matching the map's upper-left readability.
    const lx = -0.5;
    const ly = 0.66;
    const lz = -0.56;
    for (let r = 0; r < n; r += 1) {
      const z = -half + r * step;
      for (let c = 0; c < n; c += 1) {
        const i = r * n + c;
        const x = -half + c * step;
        const h = heights[i];
        const hl = heights[r * n + (c > 0 ? c - 1 : c)];
        const hr = heights[r * n + (c < n - 1 ? c + 1 : c)];
        const hd = heights[(r > 0 ? r - 1 : r) * n + c];
        const hu = heights[(r < n - 1 ? r + 1 : r) * n + c];
        let nx = (hl - hr) / (2 * step);
        let nz = (hd - hu) / (2 * step);
        const len = Math.hypot(nx, 1, nz);
        nx /= len;
        nz /= len;
        const ny = 1 / len;
        const slope = 1 - ny;
        const shade = 0.6 + 0.62 * Math.max(0, nx * lx + ny * ly + nz * lz);

        // Dry pasture vs. lush grass, driven by a cheap broad sine patchwork.
        const patch =
          0.5 +
          0.5 *
            Math.sin(x * 0.0039 + z * 0.0023) *
            Math.cos(x * 0.0019 - z * 0.0031);
        let cr = mixChannel(44, 102, patch * 0.78);
        let cg = mixChannel(72, 96, patch * 0.78);
        let cb = mixChannel(48, 62, patch * 0.78);
        // Steep faces turn to rock; low basins pick up sand; high peaks snow.
        const rock = smooth01(0.24, 0.62, slope);
        cr = mixChannel(cr, 96, rock);
        cg = mixChannel(cg, 91, rock);
        cb = mixChannel(cb, 82, rock);
        const sand = 1 - smooth01(-11, -5, h);
        cr = mixChannel(cr, 128, sand * 0.9);
        cg = mixChannel(cg, 114, sand * 0.9);
        cb = mixChannel(cb, 86, sand * 0.9);
        const snow = smooth01(88, 140, h);
        cr = mixChannel(cr, 205, snow * 0.9);
        cg = mixChannel(cg, 212, snow * 0.9);
        cb = mixChannel(cb, 218, snow * 0.9);

        const o = i * 4;
        data[o] = Math.max(0, Math.min(255, cr * shade));
        data[o + 1] = Math.max(0, Math.min(255, cg * shade));
        data[o + 2] = Math.max(0, Math.min(255, cb * shade));
        data[o + 3] = 255;
      }
    }
    ctx.putImageData(image, 0, 0);
    return canvas;
  }

  private roadRevision(source: MapRoadSource): number {
    const rev = source.revision;
    return typeof rev === 'number' && Number.isFinite(rev) ? rev : 0;
  }

  private profileForSpline(source: MapRoadSource, spline: RoadSpline): RoadProfile {
    return source.profileOf ? source.profileOf(spline) : profileForRoad(spline.id, spline.width);
  }

  /**
   * World-raster cache key: world size, topology/profile revision, junction
   * topology and a per-spline signature (profile kind/paint/width, sample
   * count, length, opening count). Any profile or topology change misses.
   */
  private mapCacheSignature(source: MapRoadSource, size: number): string {
    const splines = source.splines ?? [];
    let key = `${size}|r${this.roadRevision(source)}|t${source.topology?.length ?? 0}|m${source.medianRuns?.length ?? 0}`;
    const topo = source.topology;
    if (topo && topo.length > 0) {
      for (let i = 0; i < topo.length; i += 1) {
        const rec = topo[i];
        key += `|j${rec.connector.id}:${rec.host.id}:${Math.round(rec.trimStart)}:${Math.round(rec.trimEnd)}:${Math.round(rec.hostArc)}`;
      }
    }
    for (let i = 0; i < splines.length; i += 1) {
      const spline = splines[i];
      const profile = this.profileForSpline(source, spline);
      const openings = source.junctionOpenings ? source.junctionOpenings(spline).length : 0;
      key += `|${spline.id}:${spline.width}:${spline.closed ? 'c' : 'o'}:${profile.kind}:${profile.laneCount}:${profile.width}:${profile.paint.center}/${profile.paint.laneDivider}:${spline.samples.length}:${Math.round(spline.length)}:${openings}`;
    }
    return key;
  }

  private rebuildMapImage(): void {
    const size = Math.max(1, this.world.size || 4000);
    const source = this.roads as MapRoadSource;
    const revision = this.roadRevision(source);
    const key = this.mapCacheSignature(source, size);
    if (this.mapImage && this.mapWorldSize === size && this.mapCacheKey === key) {
      this.mapCacheHits += 1;
      return;
    }
    const res = MAP_WORLD_RES;
    const canvas = document.createElement('canvas');
    canvas.width = res;
    canvas.height = res;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const scale = res / size;
    this.mapScale = scale;
    this.mapWorldSize = size;

    const bg = ctx.createRadialGradient(res / 2, res / 2, 0, res / 2, res / 2, res * 0.72);
    bg.addColorStop(0, '#0a1420');
    bg.addColorStop(0.62, '#070d16');
    bg.addColorStop(1, '#04080e');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, res, res);

    /* Terrain relief: a soft hillshaded biome raster under the road network,
       so the map reads as a place instead of a void. Built once per world. */
    const relief = this.buildReliefCanvas(size);
    if (relief) {
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(relief, 0, 0, res, res);
      // Navy grade keeps the terrain dark enough for bright HUD chrome.
      ctx.fillStyle = 'rgba(6, 15, 26, 0.36)';
      ctx.fillRect(0, 0, res, res);
      const edge = ctx.createRadialGradient(
        res / 2,
        res / 2,
        res * 0.3,
        res / 2,
        res / 2,
        res * 0.74,
      );
      edge.addColorStop(0, 'rgba(4, 8, 14, 0)');
      edge.addColorStop(1, 'rgba(4, 8, 14, 0.62)');
      ctx.fillStyle = edge;
      ctx.fillRect(0, 0, res, res);
    }

    // World-space grid: 100 m minor, 500 m major.
    const half = size / 2;
    ctx.lineWidth = 1;
    for (let m = -half; m <= half; m += 100) {
      const p = (m + half) * scale;
      const major = Math.round(m) % 500 === 0;
      ctx.strokeStyle = major
        ? 'rgba(120, 190, 220, 0.085)'
        : 'rgba(140, 190, 220, 0.03)';
      ctx.beginPath();
      ctx.moveTo(p, 0);
      ctx.lineTo(p, res);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, p);
      ctx.lineTo(res, p);
      ctx.stroke();
    }

    // Profile-driven geometry: connectors are clipped to their drawn ribbon
    // range from topology trims; loops carry junction openings for masking.
    const xf: MapXform = {
      scale,
      originX: 0,
      originY: 0,
      shiftX: size / 2,
      shiftZ: size / 2,
    };
    const splines = source.splines ?? [];
    const trims = collectConnectorTrims(source);
    const entries: PaintedRoadEntry[] = [];
    const kinds = new Set<string>();
    const halfById = new Map<string, number>();
    for (let i = 0; i < splines.length; i += 1) halfById.set(splines[i].id, splines[i].width * 0.5);
    for (let i = 0; i < splines.length; i += 1) {
      const spline = splines[i];
      const profile = this.profileForSpline(source, spline);
      const trim = trims.get(spline);
      const track = buildSplineTrack(spline, trim ? trim.start : 0, trim ? trim.end : 0);
      if (!track) continue;
      const openings = source.junctionOpenings ? source.junctionOpenings(spline) : NO_OPENINGS;
      entries.push({ spline, profile, track, openings });
      kinds.add(profile.kind);
    }
    // Connectors before loops so host pavement always sits on top at joins.
    entries.sort((a, b) => Number(a.spline.closed) - Number(b.spline.closed));

    for (let i = 0; i < entries.length; i += 1) {
      paintRoadBase(ctx, entries[i].track, entries[i].profile, xf);
    }
    for (let i = 0; i < entries.length; i += 1) {
      paintRoadBody(ctx, entries[i].track, entries[i].profile, xf);
    }

    // Junction pavement fill: a body-coloured patch at each host opening so
    // connector and host pavement meet with no seam (counted for mapDebug).
    let junctionCount = 0;
    const point = [0, 0];
    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i];
      const ops = entry.openings;
      if (ops.length === 0 || !(entry.spline.length > 0)) continue;
      for (let k = 0; k < ops.length; k += 1) {
        const op = ops[k];
        trackPointAtArc(entry.track, op.hostArc, point);
        const connHalf = halfById.get(op.connectorId) ?? 0;
        const radius = Math.max(entry.profile.width * 0.5, connHalf) * scale + 0.35;
        const x = xf.originX + (point[0] + xf.shiftX) * scale;
        const y = xf.originY + (point[1] + xf.shiftZ) * scale;
        ctx.beginPath();
        ctx.arc(x, y, radius, 0, TAU);
        ctx.fillStyle = MAP_BODY;
        ctx.fill();
        junctionCount += 1;
      }
    }

    // Median barrier runs (already broken at junction mouths); splines with a
    // median paint rule but no runs fall back to a masked centreline mark.
    const runsBySpline = new Map<RoadSpline, MedianRunLike[]>();
    const medianRuns = source.medianRuns;
    if (medianRuns && medianRuns.length > 0) {
      for (let i = 0; i < medianRuns.length; i += 1) {
        const run = medianRuns[i];
        if (!run || !run.spline || !run.points || run.points.length < 2) continue;
        let list = runsBySpline.get(run.spline);
        if (!list) {
          list = [];
          runsBySpline.set(run.spline, list);
        }
        list.push(run);
      }
    }

    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i];
      const runs = runsBySpline.get(entry.spline);
      const hasRuns = runs !== undefined && runs.length > 0;
      paintRoadDetail(
        ctx,
        entry.track,
        entry.profile,
        xf,
        entry.openings,
        entry.spline.length,
        hasRuns,
      );
      if (runs) {
        for (let k = 0; k < runs.length; k += 1) strokeMedianRun(ctx, runs[k], xf);
      }
    }
    ctx.setLineDash(NO_DASH);

    this.mapImage = canvas;
    this.mapCacheKey = key;
    this.mapRevision = revision;
    this.mapBuilds += 1;
    this.mapRoadCount = entries.length;
    this.mapJunctionCount = junctionCount;
    this.mapProfileKinds = Array.from(kinds).sort();
  }

  private buildMapChrome(): void {
    const canvas = document.createElement('canvas');
    canvas.width = this.mapCanvas.width;
    canvas.height = this.mapCanvas.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const { mapW: w, mapH: h } = this;
    const dpr = this.mapDpr;
    const cx = w / 2;
    const cy = h / 2;
    const radius = Math.min(w, h) / 2;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    // Inner vignette so the map reads as a lens.
    const vignette = ctx.createRadialGradient(cx, cy, radius * 0.48, cx, cy, radius);
    vignette.addColorStop(0, 'rgba(4, 7, 12, 0)');
    vignette.addColorStop(0.78, 'rgba(4, 7, 12, 0.25)');
    vignette.addColorStop(1, 'rgba(4, 7, 12, 0.78)');
    ctx.fillStyle = vignette;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, TAU);
    ctx.fill();

    // Rim.
    ctx.beginPath();
    ctx.arc(cx, cy, radius - 1.5, 0, TAU);
    ctx.strokeStyle = 'rgba(245, 247, 252, 0.2)';
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy, radius - 8, 0, TAU);
    ctx.strokeStyle = 'rgba(245, 247, 252, 0.055)';
    ctx.lineWidth = 1;
    ctx.stroke();

    // Tick ring.
    for (let i = 0; i < 72; i += 1) {
      const angle = (i / 72) * TAU - Math.PI / 2;
      const major = i % 6 === 0;
      const outer = radius - 4;
      const inner = outer - (major ? 6 : 3);
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(angle) * outer, cy + Math.sin(angle) * outer);
      ctx.lineTo(cx + Math.cos(angle) * inner, cy + Math.sin(angle) * inner);
      ctx.strokeStyle = major ? 'rgba(245, 247, 252, 0.36)' : 'rgba(245, 247, 252, 0.11)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    // North marker.
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `700 9px ${FONT_STACK}`;
    ctx.fillStyle = 'rgba(245, 247, 252, 0.88)';
    ctx.fillText('N', cx, 15);
    ctx.beginPath();
    ctx.moveTo(cx, 21);
    ctx.lineTo(cx - 3, 26);
    ctx.lineTo(cx + 3, 26);
    ctx.closePath();
    ctx.fillStyle = ACCENT;
    ctx.fill();

    // Scale bar: pick a nice round distance, then derive its exact pixel
    // length from the map scale so the label and the drawn bar always agree.
    const targetW = w * 0.28;
    let metres = MAP_SCALE_STEPS[0];
    for (let i = 0; i < MAP_SCALE_STEPS.length; i += 1) {
      const candidate = MAP_SCALE_STEPS[i];
      if (candidate * (w / MAP_VIEW_METERS) <= targetW * 1.02) metres = candidate;
    }
    const barW = (metres * w) / MAP_VIEW_METERS;
    const barY = h - 19;
    const barX = cx - barW / 2;
    ctx.strokeStyle = 'rgba(245, 247, 252, 0.5)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(barX, barY);
    ctx.lineTo(barX + barW, barY);
    ctx.moveTo(barX, barY - 3);
    ctx.lineTo(barX, barY + 2);
    ctx.moveTo(barX + barW, barY - 3);
    ctx.lineTo(barX + barW, barY + 2);
    ctx.stroke();
    ctx.font = `600 7.5px ${FONT_STACK}`;
    ctx.fillStyle = 'rgba(245, 247, 252, 0.55)';
    ctx.fillText(`${metres} M`, cx, barY - 8);
    this.mapScaleMetres = metres;
    this.mapScaleBarPx = barW;

    this.mapChrome = canvas;
  }

  private ensureRadarRelief(): HTMLCanvasElement {
    // Once the shared 2048² relief finishes its sliced bake, the driving radar
    // and the full-screen map read the exact same high-resolution raster.
    const shared = peekSharedRelief();
    if (shared) {
      this.radarReliefCanvas = shared;
      return shared;
    }
    if (this.radarReliefCanvas) return this.radarReliefCanvas;
    // First frames only: keep the radar populated with a quick 640² bake while
    // the shared high-resolution raster (preheated in the constructor) slices
    // in the background.
    if (!this.radarFallbackRelief) {
      this.radarFallbackRelief = bakeSatelliteBasemap(RADAR_RELIEF_FALLBACK_RES, this.world, SEA_LEVEL);
    }
    return this.radarFallbackRelief;
  }

  private drawMinimap(px: number, pz: number, fx: number, fz: number, drifting: boolean): void {
    const ctx = this.mapCtx;
    if (!ctx) return;
    const endless = this.endlessMap;

    const { mapW: w, mapH: h, mapDpr: dpr } = this;
    const cx = w / 2;
    const cy = h / 2;
    const radius = Math.min(w, h) / 2;

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.mapCanvas.width, this.mapCanvas.height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, radius - 2, 0, TAU);
    ctx.clip();
    ctx.fillStyle = '#090e16';
    ctx.fillRect(0, 0, w, h);

    if (endless && endless.closedLoop && endless.fillMapOutline) {
      this.drawCircuitMap(ctx, endless, px, pz, fx, fz, w, h);
      ctx.restore();
      return;
    }
    if (endless) {
      this.drawEndlessMap(ctx, endless, px, pz, fx, fz, w, h);
      ctx.restore();
      if (this.mapChrome) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.drawImage(this.mapChrome, 0, 0, w, h);
      }
      return;
    }

    // Static profile map raster: built once per topology/profile revision from
    // the shared road tables, then served from cache on every redraw (the
    // full-screen map and QA metrics read this same cached raster).
    this.rebuildMapImage();

    // ── Heading-Up Rotating Topographic GPS Radar ──
    const targetHeading = Math.atan2(fx, -fz);
    let dh = targetHeading - this.radarHeading;
    while (dh > Math.PI) dh -= TAU;
    while (dh < -Math.PI) dh += TAU;
    this.radarHeading += dh * 0.22;

    // Speed-scaled radar range: tighter at low speed, wider on expressway
    const targetView = 250 + Math.min(260, Math.max(0, this.lastSpeedKph) * 1.15);
    this.radarViewMeters += (targetView - this.radarViewMeters) * 0.14;

    const pxPerM = w / this.radarViewMeters;
    const worldSize = this.world.size || 4000;
    const halfWorld = worldSize * 0.5;
    const relief = this.ensureRadarRelief();
    const reliefScale = relief.width / worldSize;

    // Place player slightly below center so more road ahead is visible
    const playerScreenY = cy + radius * 0.22;
    this.mapFocusX = px;
    this.mapFocusZ = pz;

    ctx.save();
    ctx.translate(cx, playerScreenY);
    ctx.rotate(-this.radarHeading);

    // 1) Topographic ocean + contour basemap rotated smoothly with heading
    ctx.imageSmoothingEnabled = true;
    const drawW = worldSize * pxPerM;
    const drawH = worldSize * pxPerM;
    ctx.drawImage(
      relief,
      0,
      0,
      relief.width,
      relief.height,
      (-halfWorld - px) * pxPerM,
      (-halfWorld - pz) * pxPerM,
      drawW,
      drawH,
    );
    void reliefScale;

    // 2) Crisp live vector road network (bridges, rock tunnels, gravel rally stages)
    drawRoadNetwork(
      ctx,
      this.roads,
      this.tunnelInfos,
      worldSize,
      halfWorld,
      w,
      (wx, wz) => [(wx - px) * pxPerM, (wz - pz) * pxPerM],
      Math.max(0.85, Math.min(1.65, pxPerM * 1.45)),
      2,
    );

    // 3) Active GPS route ribbon (Horizon Cyan)
    const route = this.gpsRoute;
    if (route && route.points.length >= 2) {
      ctx.beginPath();
      for (let i = 0; i < route.points.length; i++) {
        const rx = (route.points[i][0] - px) * pxPerM;
        const ry = (route.points[i][1] - pz) * pxPerM;
        if (i === 0) ctx.moveTo(rx, ry);
        else ctx.lineTo(rx, ry);
      }
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.setLineDash(route.offRoad ? [8, 6] : []);
      ctx.strokeStyle = 'rgba(34, 211, 238, 0.35)';
      ctx.lineWidth = 8.5;
      ctx.stroke();
      ctx.strokeStyle = '#22d3ee';
      ctx.lineWidth = 3.6;
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // 4) Live traffic blips
    if (this.trafficProvider) {
      this.radarTrafficScratch.length = 0;
      this.trafficProvider(this.radarTrafficScratch);
      ctx.fillStyle = 'rgba(248, 250, 252, 0.78)';
      for (let i = 0; i < this.radarTrafficScratch.length; i += 4) {
        const tx = (this.radarTrafficScratch[i] - px) * pxPerM;
        const tz = (this.radarTrafficScratch[i + 1] - pz) * pxPerM;
        if (Math.hypot(tx, tz) > radius * 1.4) continue;
        ctx.beginPath();
        ctx.arc(tx, tz, 2.3, 0, TAU);
        ctx.fill();
      }
    }

    // 5) Stunt jump ramp chevrons
    if (this.rampMarkers.length > 0) {
      for (let i = 0; i < this.rampMarkers.length; i++) {
        const rm = this.rampMarkers[i];
        const rx = (rm.x - px) * pxPerM;
        const ry = (rm.z - pz) * pxPerM;
        if (Math.hypot(rx, ry) > radius * 1.45) continue;
        ctx.save();
        ctx.translate(rx, ry);
        ctx.rotate(Math.atan2(Math.sin(rm.yaw), -Math.cos(rm.yaw)));
        ctx.beginPath();
        ctx.moveTo(0, -6);
        ctx.lineTo(5, 4);
        ctx.lineTo(0, 1.5);
        ctx.lineTo(-5, 4);
        ctx.closePath();
        ctx.fillStyle = rm.kind === 'mega' || rm.kind === 'step-up' ? '#ff5e2b' : '#ff9f1c';
        ctx.fill();
        ctx.strokeStyle = '#05070c';
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.restore();
      }
    }

    // 6) Active GPS destination pin
    if (route?.waypoint) {
      const wx = (route.waypoint.x - px) * pxPerM;
      const wy = (route.waypoint.z - pz) * pxPerM;
      ctx.save();
      ctx.translate(wx, wy);
      ctx.fillStyle = '#22d3ee';
      ctx.strokeStyle = '#05070c';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(0, -7);
      ctx.lineTo(6, 0);
      ctx.lineTo(0, 7);
      ctx.lineTo(-6, 0);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    ctx.restore(); // undo radar rotation

    // Fixed forward-pointing player chevron & FOV cone
    ctx.save();
    ctx.translate(cx, playerScreenY);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.arc(0, 0, 34, -Math.PI / 2 - 0.38, -Math.PI / 2 + 0.38);
    ctx.closePath();
    ctx.fillStyle = 'rgba(34, 211, 238, 0.11)';
    ctx.fill();

    if (drifting) {
      ctx.beginPath();
      ctx.arc(0, 0, 14, 0, TAU);
      ctx.strokeStyle = 'rgba(255, 94, 43, 0.65)';
      ctx.lineWidth = 1.4;
      ctx.stroke();
    }

    ctx.beginPath();
    ctx.moveTo(0, -9.5);
    ctx.lineTo(6.5, 6.5);
    ctx.lineTo(0, 3.2);
    ctx.lineTo(-6.5, 6.5);
    ctx.closePath();
    ctx.fillStyle = '#f8fafc';
    ctx.fill();
    ctx.strokeStyle = '#ff5e2b';
    ctx.lineWidth = 1.8;
    ctx.stroke();
    ctx.restore();

    // Subtle radial bezel vignette & crisp border ring
    const vig = ctx.createRadialGradient(cx, cy, radius * 0.62, cx, cy, radius);
    vig.addColorStop(0, 'rgba(6, 10, 18, 0)');
    vig.addColorStop(1, 'rgba(6, 10, 18, 0.72)');
    ctx.fillStyle = vig;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, TAU);
    ctx.fill();

    ctx.restore(); // undo circle clip

    // Outer metallic compass bezel + orbiting North indicator
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.beginPath();
    ctx.arc(cx, cy, radius - 1.5, 0, TAU);
    ctx.strokeStyle = 'rgba(248, 250, 252, 0.22)';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Orbiting North badge matching radar rotation
    const nAng = -Math.PI / 2 - this.radarHeading;
    const nx = cx + Math.cos(nAng) * (radius - 10);
    const ny = cy + Math.sin(nAng) * (radius - 10);
    ctx.fillStyle = '#ff5e2b';
    ctx.beginPath();
    ctx.arc(nx, ny, 7.5, 0, TAU);
    ctx.fill();
    ctx.font = `700 8px ${FONT_STACK}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#ffffff';
    ctx.fillText('N', nx, ny + 0.5);

    // Compact bottom radar label: GPS distance or current biome
    ctx.font = `700 8px ${FONT_STACK}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    if (route?.waypoint) {
      const dm = route.distanceM;
      const dTxt = dm < 1000 ? `${Math.round(dm)} M` : `${(dm / 1000).toFixed(1)} KM`;
      ctx.fillStyle = '#22d3ee';
      ctx.fillText(`${route.offRoad ? 'DIRECT' : 'GPS'} · ${dTxt}`, cx, h - 13);
    } else {
      ctx.fillStyle = 'rgba(248, 250, 252, 0.68)';
      ctx.fillText(`${this.lastBiomeLabel}`, cx, h - 13);
    }
    this.mapScaleMetres = Math.round(this.radarViewMeters / 4);
    this.mapScaleBarPx = w / 4;
  }

  /** Register engineered stunt ramp markers for minimap rendering. */
  setRampMarkers(markers: readonly StuntRampMarker[]): void {
    this.rampMarkers = markers;
  }

  /** Supply rock tunnel centerline segments for radar map overlay. */
  setTunnels(tunnels: ReadonlyArray<TunnelSegmentInfo>): void {
    this.tunnelInfos = tunnels;
  }

  /** Supply active GPS route polyline for cyan radar navigation ribbon. */
  setGpsRoute(route: GpsRoute | null): void {
    this.gpsRoute = route;
  }

  /** Dismiss the hold-to-peek tactical map (e.g. when the full map opens). */
  closeMapPeek(): void {
    this.mapPeekOpen = false;
    this.mapPeekEl?.classList.remove('is-open');
  }

  /** Supply live traffic positions `(x, z, yaw, kind)` packed into scratch array. */
  setTrafficProvider(fn: ((out: number[]) => void) | null): void {
    this.trafficProvider = fn;
  }

  /** Clickable radar affordance opens the full-screen interactive World Map (M). */
  setOnMapClick(fn: (() => void) | null): void {
    this.mapEl.style.pointerEvents = fn ? 'auto' : 'none';
    this.mapEl.style.cursor = fn ? 'grab' : 'default';
    this.mapEl.title = fn ? 'Drag to move · Click for Full Map [M]' : '';
    this.mapEl.onclick = fn
      ? () => {
          if (this.mapDragMoved) {
            this.mapDragMoved = false;
            return;
          }
          fn();
        }
      : null;
  }

  private initDraggableResizableMap(): void {
    const corner = this.mapCornerEl;
    const resizeBtn = this.root.querySelector<HTMLButtonElement>('.bgp-map-resize');
    if (!corner) return;

    const applyLayout = () => {
      // On touch devices the Broadcast HUD reflows via CSS media queries so the
      // minimap never owns the thumb-control corners; drop any saved desktop
      // inline geometry so the stylesheet stays in charge.
      if (document.body.classList.contains('hd-touch-enabled')) {
        corner.style.left = '';
        corner.style.bottom = '';
        this.mapEl.style.width = '';
        this.mapEl.style.height = '';
        return;
      }
      const maxLeft = Math.max(12, window.innerWidth - this.mapSizePx - 16);
      const maxBottom = Math.max(12, window.innerHeight - this.mapSizePx - 40);
      this.mapLeftPx = Math.max(12, Math.min(maxLeft, this.mapLeftPx));
      this.mapBottomPx = Math.max(12, Math.min(maxBottom, this.mapBottomPx));
      this.mapSizePx = Math.max(150, Math.min(340, this.mapSizePx));
      corner.style.left = `${this.mapLeftPx}px`;
      corner.style.bottom = `${this.mapBottomPx}px`;
      this.mapEl.style.width = `${this.mapSizePx}px`;
      this.mapEl.style.height = `${this.mapSizePx}px`;
    };

    try {
      const raw = localStorage.getItem('hd_map_layout');
      if (raw) {
        const parsed = JSON.parse(raw) as { x?: number; y?: number; size?: number };
        if (typeof parsed.x === 'number') this.mapLeftPx = parsed.x;
        if (typeof parsed.y === 'number') this.mapBottomPx = parsed.y;
        if (typeof parsed.size === 'number') this.mapSizePx = parsed.size;
      }
    } catch {
      /* ignore storage errors */
    }
    applyLayout();
    this.applyMapLayout = applyLayout;
    window.addEventListener('resize', applyLayout);

    const saveLayout = () => {
      try {
        localStorage.setItem(
          'hd_map_layout',
          JSON.stringify({ x: Math.round(this.mapLeftPx), y: Math.round(this.mapBottomPx), size: Math.round(this.mapSizePx) }),
        );
      } catch {
        /* ignore */
      }
    };

    // Drag to reposition map anywhere on screen
    let dragging = false;
    let startX = 0;
    let startY = 0;
    let origLeft = 0;
    let origBottom = 0;

    corner.addEventListener('pointerdown', (e) => {
      if (document.body.classList.contains('hd-touch-enabled')) return;
      if ((e.target as HTMLElement)?.closest('.bgp-map-resize')) return;
      dragging = true;
      this.mapDragMoved = false;
      startX = e.clientX;
      startY = e.clientY;
      origLeft = this.mapLeftPx;
      origBottom = this.mapBottomPx;
      corner.classList.add('is-dragging');
      corner.setPointerCapture(e.pointerId);
    });

    corner.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      if (Math.hypot(dx, dy) > 5) this.mapDragMoved = true;
      this.mapLeftPx = origLeft + dx;
      this.mapBottomPx = origBottom - dy;
      applyLayout();
    });

    const endDrag = () => {
      if (!dragging) return;
      dragging = false;
      corner.classList.remove('is-dragging');
      if (this.mapDragMoved) saveLayout();
    };
    corner.addEventListener('pointerup', endDrag);
    corner.addEventListener('pointercancel', endDrag);

    // Resize handle (100%..200% scale)
    if (resizeBtn) {
      let resizing = false;
      let rStartX = 0;
      let rStartY = 0;
      let rOrigSize = 184;
      resizeBtn.addEventListener('pointerdown', (e) => {
        e.stopPropagation();
        resizing = true;
        rStartX = e.clientX;
        rStartY = e.clientY;
        rOrigSize = this.mapSizePx;
        resizeBtn.setPointerCapture(e.pointerId);
      });
      resizeBtn.addEventListener('pointermove', (e) => {
        if (!resizing) return;
        const delta = Math.max(e.clientX - rStartX, -(e.clientY - rStartY));
        this.mapSizePx = rOrigSize + delta;
        applyLayout();
      });
      const endResize = () => {
        if (!resizing) return;
        resizing = false;
        saveLayout();
      };
      resizeBtn.addEventListener('pointerup', endResize);
      resizeBtn.addEventListener('pointercancel', endResize);
    }

    // Hold B or N to pop open centered tactical full-track map overlay
    this.onKeyDownPeek = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if ((e.code === 'KeyB' || e.code === 'KeyN') && !e.repeat) {
        if (!this.root.classList.contains('visible')) return;
        if (document.querySelector('.hd-wmap.is-open')) return;
        this.mapPeekOpen = true;
        this.mapPeekEl?.classList.add('is-open');
        this.drawPeekMap(
          this.mapFocusX,
          this.mapFocusZ,
          Math.sin(this.radarHeading),
          -Math.cos(this.radarHeading),
        );
      }
    };
    this.onKeyUpPeek = (e: KeyboardEvent) => {
      if (e.code === 'KeyB' || e.code === 'KeyN') this.closeMapPeek();
    };
    window.addEventListener('keydown', this.onKeyDownPeek);
    window.addEventListener('keyup', this.onKeyUpPeek);
  }

  private drawPeekMap(px: number, pz: number, fx: number, fz: number): void {
    const ctx = this.mapPeekCtx;
    const c = this.mapPeekCanvas;
    if (!ctx || !c) return;
    // Match the backing store to the displayed CSS box × capped DPR so the
    // map stays crisp without a fixed 640² bitmap and draws in CSS pixels.
    const rect = c.getBoundingClientRect();
    const size = rect.width > 1 ? Math.min(rect.width, rect.height) : 560;
    const dpr = Math.min(Math.max(window.devicePixelRatio || 1, 1), 2);
    const backing = Math.max(1, Math.round(size * dpr));
    if (c.width !== backing || c.height !== backing) {
      c.width = backing;
      c.height = backing;
    }
    ctx.setTransform(c.width / size, 0, 0, c.height / size, 0, 0);
    const worldSize = this.world.size || 6400;
    const half = worldSize * 0.5;
    const relief = this.ensureRadarRelief();
    const wToPx = (wx: number, wz: number): [number, number] => [
      ((wx + half) / worldSize) * size,
      ((wz + half) / worldSize) * size,
    ];

    ctx.clearRect(0, 0, size, size);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(relief, 0, 0, size, size);
    drawRoadNetwork(ctx, this.roads, this.tunnelInfos, worldSize, half, size, wToPx, 1.05, 1);

    // Active GPS route ribbon
    const route = this.gpsRoute;
    if (route && route.points.length >= 2) {
      ctx.save();
      ctx.beginPath();
      for (let i = 0; i < route.points.length; i++) {
        const [rx, ry] = wToPx(route.points[i][0], route.points[i][1]);
        if (i === 0) ctx.moveTo(rx, ry);
        else ctx.lineTo(rx, ry);
      }
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.setLineDash(route.offRoad ? [8, 6] : []);
      ctx.strokeStyle = 'rgba(34,211,238,0.38)';
      ctx.lineWidth = 8;
      ctx.stroke();
      ctx.strokeStyle = '#22d3ee';
      ctx.lineWidth = 3.5;
      ctx.stroke();
      ctx.restore();
    }

    // Stunt jumps
    for (let i = 0; i < this.rampMarkers.length; i++) {
      const rm = this.rampMarkers[i];
      const [rx, ry] = wToPx(rm.x, rm.z);
      ctx.fillStyle = '#ff5e2b';
      ctx.beginPath();
      ctx.arc(rx, ry, 4.5, 0, TAU);
      ctx.fill();
    }

    // Active GPS destination pin
    if (route?.waypoint) {
      const [wx, wy] = wToPx(route.waypoint.x, route.waypoint.z);
      ctx.save();
      ctx.translate(wx, wy);
      ctx.fillStyle = '#22d3ee';
      ctx.strokeStyle = '#05070c';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(0, -8);
      ctx.lineTo(7, 0);
      ctx.lineTo(0, 8);
      ctx.lineTo(-7, 0);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    // Player chevron
    const [sx, sy] = wToPx(px, pz);
    ctx.save();
    ctx.translate(sx, sy);
    ctx.rotate(Math.atan2(fx, -fz));
    ctx.beginPath();
    ctx.moveTo(0, -10);
    ctx.lineTo(7, 7);
    ctx.lineTo(0, 3.5);
    ctx.lineTo(-7, 7);
    ctx.closePath();
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.strokeStyle = '#ef4444';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();
  }

  /**
   * Whole-loop Horizon Ring minimap (v0.7): closed circuit outline fitted to
   * the round map, sector gate markers + start/finish bar, and the racer
   * arrow at its actual position on the loop. No world raster is built.
   */
  private drawCircuitMap(
    ctx: CanvasRenderingContext2D,
    source: EndlessMapSource,
    px: number,
    pz: number,
    fx: number,
    fz: number,
    w: number,
    h: number,
  ): void {
    const pts = this.endlessRoad;
    ctx.fillStyle = '#070c14';
    ctx.fillRect(0, 0, w, h);
    if (!source.fillMapOutline) return;
    source.fillMapOutline(pts);
    const n = pts.length >> 1;
    if (n < 3) return;

    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let i = 0; i < n; i += 1) {
      const x = pts[i * 2];
      const z = pts[i * 2 + 1];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    const cx = w / 2;
    const cy = h / 2;
    const radius = Math.min(w, h) / 2;
    const midX = (minX + maxX) / 2;
    const midZ = (minZ + maxZ) / 2;
    const halfDiag = Math.max(1, Math.hypot(maxX - minX, maxZ - minZ) / 2);
    const scale = (radius * 0.74) / halfDiag;
    const toX = (x: number): number => cx + (x - midX) * scale;
    const toY = (z: number): number => cy + (z - midZ) * scale;
    this.mapFocusX = midX;
    this.mapFocusZ = midZ;

    // Ground dots: subtle 200 m world grid anchored to the loop centre.
    const grid = 200 * scale;
    if (grid > 6) {
      ctx.fillStyle = 'rgba(120, 190, 220, 0.16)';
      const gx0 = Math.floor(minX / 200) * 200;
      const gz0 = Math.floor(minZ / 200) * 200;
      for (let gx = gx0; gx <= maxX + 200; gx += 200) {
        for (let gz = gz0; gz <= maxZ + 200; gz += 200) {
          const x = toX(gx);
          const y = toY(gz);
          if (Math.hypot(x - cx, y - cy) > radius * 0.9) continue;
          ctx.beginPath();
          ctx.arc(x, y, 0.9, 0, TAU);
          ctx.fill();
        }
      }
    }

    // Track ribbon: dark casing, young asphalt body, faint centre line.
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (let i = 0; i < n; i += 1) {
      const x = toX(pts[i * 2]);
      const y = toY(pts[i * 2 + 1]);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.strokeStyle = 'rgba(2, 5, 10, 0.85)';
    ctx.lineWidth = Math.max(6, 14 * scale + 3.5);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(164, 178, 198, 0.9)';
    ctx.lineWidth = Math.max(3, 14 * scale);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
    ctx.lineWidth = 1;
    ctx.setLineDash([Math.max(2, 6 * scale), Math.max(2, 8 * scale)]);
    ctx.stroke();
    ctx.setLineDash([]);

    // Sector gates + start/finish bar (outline, sector gates, sector gates,
    // start/finish — source supplies the gate centre points in that order).
    const gates: number[] = [];
    if (source.fillMapGates) source.fillMapGates(gates);
    const gateCount = gates.length >> 1;
    for (let g = 0; g < gateCount; g += 1) {
      const gx = toX(gates[g * 2]);
      const gy = toY(gates[g * 2 + 1]);
      if (g === 0) {
        ctx.save();
        ctx.translate(gx, gy);
        ctx.fillStyle = '#ff6a3d';
        ctx.shadowColor = 'rgba(255, 106, 61, 0.8)';
        ctx.shadowBlur = 8;
        ctx.beginPath();
        ctx.arc(0, 0, Math.max(2.6, 14 * scale * 0.42), 0, TAU);
        ctx.fill();
        ctx.shadowBlur = 0;
        ctx.fillStyle = '#070c14';
        ctx.beginPath();
        ctx.arc(0, 0, Math.max(1, 14 * scale * 0.18), 0, TAU);
        ctx.fill();
        ctx.restore();
      } else {
        ctx.fillStyle = 'rgba(77, 216, 255, 0.85)';
        ctx.beginPath();
        ctx.arc(gx, gy, Math.max(1.6, 3.2), 0, TAU);
        ctx.fill();
      }
    }

    // Multiplayer rivals: warm arrows so opponents read apart from the
    // white player chevron and cyan gates.
    if (source.fillMapRivals) {
      this.endlessRivals.length = 0;
      source.fillMapRivals(this.endlessRivals);
      const rs = this.endlessRivals;
      for (let i = 0; i + 2 < rs.length; i += 3) {
        ctx.save();
        ctx.translate(toX(rs[i]), toY(rs[i + 1]));
        ctx.rotate(Math.PI - rs[i + 2]);
        ctx.beginPath();
        ctx.moveTo(0, -5.5);
        ctx.lineTo(4, 4.2);
        ctx.lineTo(0, 2);
        ctx.lineTo(-4, 4.2);
        ctx.closePath();
        ctx.fillStyle = '#ff6a3d';
        ctx.fill();
        ctx.strokeStyle = 'rgba(5, 7, 12, 0.9)';
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.restore();
      }
    }

    // Racer arrow (north = -Z, screen up = -Z).
    const ax = toX(px);
    const ay = toY(pz);
    const heading = Math.atan2(fx, -fz);
    ctx.save();
    ctx.translate(ax, ay);
    ctx.rotate(heading);
    ctx.shadowColor = 'rgba(77, 216, 255, 0.95)';
    ctx.shadowBlur = 9;
    ctx.beginPath();
    ctx.moveTo(0, -7.5);
    ctx.lineTo(5, 5);
    ctx.lineTo(0, 2.4);
    ctx.lineTo(-5, 5);
    ctx.closePath();
    ctx.fillStyle = '#f8faff';
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = ACCENT_2;
    ctx.lineWidth = 1.1;
    ctx.stroke();
    ctx.restore();
  }

  /**
   * Local north-up map for the endless highway: a live road ribbon plus
   * traffic dots around the player, drawn without a world-sized raster.
   */
  private drawEndlessMap(
    ctx: CanvasRenderingContext2D,
    source: EndlessMapSource,
    px: number,
    pz: number,
    fx: number,
    fz: number,
    w: number,
    h: number,
  ): void {
    const cx = w / 2;
    const cy = h / 2;
    const scale = w / MAP_VIEW_METERS;
    this.mapFocusX = px;
    this.mapFocusZ = pz;

    // Soft ground grid, 100 m cells anchored to the world.
    const grid = 100 * scale;
    if (grid > 3) {
      ctx.strokeStyle = 'rgba(120, 190, 220, 0.05)';
      ctx.lineWidth = 1;
      const offX = (((cx - px * scale) % grid) + grid) % grid;
      const offZ = (((cy - pz * scale) % grid) + grid) % grid;
      ctx.beginPath();
      for (let x = offX; x < w; x += grid) {
        ctx.moveTo(x, 0);
        ctx.lineTo(x, h);
      }
      for (let y = offZ; y < h; y += grid) {
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
      }
      ctx.stroke();
    }

    // Endless ribbon: same profile pipeline as the static map, using the
    // source's profile when provided (else the canonical 20 m 3+3 highway).
    const profile = source.profile ?? ENDLESS_HIGHWAY_PROFILE;
    source.fillMapPolyline(this.endlessRoad, MAP_VIEW_METERS * 0.85);
    const track = this.endlessTrack;
    if (fillTrackFromPairs(track, this.endlessRoad)) {
      const xf = this.endlessXform;
      xf.scale = scale;
      xf.originX = cx;
      xf.originY = cy;
      xf.shiftX = -px;
      xf.shiftZ = -pz;
      paintRoadBase(ctx, track, profile, xf);
      paintRoadBody(ctx, track, profile, xf);
      paintRoadDetail(ctx, track, profile, xf, NO_OPENINGS, track.length, false);
      ctx.setLineDash(NO_DASH);
    }

    // SO-01: subtle environment region tint under/over ribbon context.
    const tint = source.getRegionTint?.();
    if (tint && tint.alpha > 0.001) {
      ctx.save();
      ctx.fillStyle = tint.color;
      ctx.globalAlpha = Math.max(0, Math.min(0.35, tint.alpha));
      ctx.fillRect(0, 0, w, h);
      ctx.restore();
    }

    // Live traffic: small warm dots (x,z,dir triples) so the ribbon stays the
    // dominant read instead of being buried under oversized markers.
    source.fillMapTraffic(this.endlessTraffic);
    const cars = this.endlessTraffic;
    if (cars.length >= 3) {
      const r2 = (Math.min(w, h) / 2 - 4) * (Math.min(w, h) / 2 - 4);
      for (let i = 0; i < cars.length; i += 3) {
        const x = cx + (cars[i] - px) * scale;
        const y = cy + (cars[i + 1] - pz) * scale;
        const dx = x - cx;
        const dy = y - cy;
        if (dx * dx + dy * dy > r2) continue;
        ctx.fillStyle = cars[i + 2] > 0 ? 'rgba(255, 196, 122, 0.88)' : 'rgba(255, 138, 106, 0.88)';
        ctx.beginPath();
        ctx.arc(x, y, 1.35, 0, TAU);
        ctx.fill();
      }
    }

    // Multiplayer rivals on the highway ribbon (x,z,yaw triples).
    if (source.fillMapRivals) {
      this.endlessRivals.length = 0;
      source.fillMapRivals(this.endlessRivals);
      const rs = this.endlessRivals;
      const r2 = (Math.min(w, h) / 2 - 4) * (Math.min(w, h) / 2 - 4);
      for (let i = 0; i + 2 < rs.length; i += 3) {
        const x = cx + (rs[i] - px) * scale;
        const y = cy + (rs[i + 1] - pz) * scale;
        const dx = x - cx;
        const dy = y - cy;
        if (dx * dx + dy * dy > r2) continue;
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(Math.PI - rs[i + 2]);
        ctx.beginPath();
        ctx.moveTo(0, -5.5);
        ctx.lineTo(4, 4.2);
        ctx.lineTo(0, 2);
        ctx.lineTo(-4, 4.2);
        ctx.closePath();
        ctx.fillStyle = '#ff6a3d';
        ctx.fill();
        ctx.strokeStyle = 'rgba(5, 7, 12, 0.9)';
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.restore();
      }
    }

    // Player heading arrow at the map centre (the map is centred on the car
    // and north-up, so the arrow alone conveys heading).
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(Math.atan2(fx, -fz));
    ctx.shadowColor = 'rgba(255, 106, 61, 0.9)';
    ctx.shadowBlur = 8;
    ctx.beginPath();
    ctx.moveTo(0, -8.5);
    ctx.lineTo(5.5, 5.5);
    ctx.lineTo(0, 2.6);
    ctx.lineTo(-5.5, 5.5);
    ctx.closePath();
    ctx.fillStyle = '#f8faff';
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = '#ff6a3d';
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.restore();
  }

  // ── Toasts ─────────────────────────────────────────────────────────────

  private pumpToasts(): void {
    if (this.toastEl || this.toastQueue.length === 0 || !this.visible) return;
    const text = this.toastQueue.shift();
    if (!text) return;
    const el = document.createElement('div');
    el.className = 'hd-toast';
    el.textContent = text;
    this.toastHost.appendChild(el);
    this.toastEl = el;
    requestAnimationFrame(() => el.classList.add('hd-in'));

    this.toastTimer = window.setTimeout(() => {
      el.classList.remove('hd-in');
      this.toastOutTimer = window.setTimeout(() => {
        el.remove();
        this.toastEl = null;
        this.pumpToasts();
      }, TOAST_OUT_MS);
    }, TOAST_HOLD_MS);
  }

  private clearToasts(): void {
    window.clearTimeout(this.toastTimer);
    window.clearTimeout(this.toastOutTimer);
    this.toastTimer = 0;
    this.toastOutTimer = 0;
    this.toastQueue.length = 0;
    if (this.toastEl) {
      this.toastEl.remove();
      this.toastEl = null;
    }
    this.toastHost.textContent = '';
  }
}
