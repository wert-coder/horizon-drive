import type { RoadQuery, SpeedUnits, StuntRampMarker, WorldSampler } from '../core/types';
import { GpsRouter, type GpsRoute, type GpsWaypoint, type MapLandmark } from '../navigation/gps';
import type { TunnelSegmentInfo } from '../world/amalfi';
import { bakeSatelliteBasemap, drawRoadNetwork, getSharedRelief } from '../world/satellite-map';

/**
 * Full-screen interactive Amalfi Coast map (M key).
 *
 * Built on the shared high-resolution satellite-hillshade basemap (2048²,
 * coastline, bathymetry, terraced slopes and Monti Lattari karst) with the
 * vector road network, tunnels and viaduct drawn over it. Supports drag-pan,
 * wheel/button/keyboard zoom, reset, centre-on-player, click and keyboard
 * selection, GPS routing with road distance + ETA, and mode-gated fast travel.
 */

const CANVAS_RES = 1536;
const BASEMAP_RES = 2048;
const MIN_ZOOM_FACTOR = 1;
const MAX_ZOOM_FACTOR = 4.5;

const KIND_COLORS: Record<MapLandmark['kind'] | 'pin', string> = {
  landmark: '#f8fafc',
  town: '#ff9f1c',
  alpine: '#93c5fd',
  canyon: '#fcd34d',
  coast: '#22d3ee',
  tunnel: '#fb923c',
  ramp: '#ff5e2b',
  pin: '#22d3ee',
};

const KIND_LABELS: Record<MapLandmark['kind'] | 'pin', string> = {
  landmark: 'LANDMARK',
  town: 'AMALFI COAST TOWN',
  alpine: 'MONTI LATTARI',
  canyon: 'INLAND VALLEY',
  coast: 'COASTAL LANDMARK',
  tunnel: 'TUNNEL',
  ramp: 'STUNT JUMP',
  pin: 'CUSTOM PIN',
};

/** Amalfi Coast geographic bounds used for the live WGS84 readout. */
const GEO_WEST = 14.425;
const GEO_EAST = 14.675;
const GEO_SOUTH = 40.575;
const GEO_NORTH = 40.705;
const AVG_ROAD_KPH = 42;
const BASE_OVERHEAD_SEC = 18;

let sharedBasemap: { key: string; canvas: HTMLCanvasElement } | null = null;

/** Amalfi Coast road-number shields placed along the matching corridors (world m). */
const ROAD_SHIELDS: ReadonlyArray<{ code: string; x: number; z: number }> = [
  { code: 'SS163', x: -760, z: 1452 },
  { code: 'SS163', x: 1160, z: 1268 },
  { code: 'SS163', x: 2052, z: -430 },
  { code: 'SS366', x: -1368, z: -920 },
  { code: 'SP1', x: 1118, z: -520 },
  { code: 'SP2', x: 1548, z: -860 },
  { code: 'SP7', x: -1002, z: -1560 },
  { code: 'SP208', x: -1936, z: -246 },
];

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export interface WorldMapCallbacks {
  onWaypointChange(waypoint: GpsWaypoint | null): void;
  onFastTravel(x: number, z: number): void;
  onClose(): void;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function sameWaypoint(a: GpsWaypoint, b: GpsWaypoint): boolean {
  return a === b || (a.label === b.label && a.x === b.x && a.z === b.z);
}

export class WorldMapOverlay {
  private readonly root: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly stageEl: HTMLElement;
  private readonly titleEl: HTMLElement;
  private readonly subEl: HTMLElement;
  private readonly etaEl: HTMLElement;
  private readonly cursorEl: HTMLElement;
  private readonly scaleBarEl: HTMLElement;
  private readonly scaleTextEl: HTMLElement;
  private readonly btnRoute: HTMLButtonElement;
  private readonly btnTravel: HTMLButtonElement;
  private readonly btnClear: HTMLButtonElement;

  private basemap: HTMLCanvasElement | null = null;
  private basemapKey = '';
  private open = false;
  private units: SpeedUnits = 'kph';
  private pins: MapLandmark[] = [];
  private tunnels: ReadonlyArray<TunnelSegmentInfo> = [];
  private ramps: readonly StuntRampMarker[] = [];
  private selected: GpsWaypoint | null = null;
  private lastRoute: GpsRoute | null = null;
  private playerX = 0;
  private playerZ = 0;
  private playerYaw = 0;
  private travelAllowed = true;
  private travelReason = '';

  // View transform (basemap pixel space).
  private scale = CANVAS_RES / BASEMAP_RES;
  private cx = BASEMAP_RES * 0.5;
  private cy = BASEMAP_RES * 0.5;

  // Pointer interaction state.
  private readonly pointers = new Map<number, { x: number; y: number }>();
  private dragging = false;
  private dragMoved = false;
  private dragId = -1;
  private dragStartX = 0;
  private dragStartY = 0;
  private dragCx = 0;
  private dragCy = 0;
  private pinching = false;
  private pinchDist = 0;
  private gestureMidX = 0;
  private gestureMidY = 0;
  private lastTapTime = 0;
  private lastTapX = 0;
  private lastTapY = 0;
  private cursorX = 0;
  private cursorZ = 0;
  private cursorActive = false;
  /** Pin/label/route scale in 1536-canvas units so phone labels stay legible. */
  private uiScale = 1;

  constructor(
    parent: HTMLElement,
    private readonly world: WorldSampler,
    private readonly roads: RoadQuery,
    private readonly gps: GpsRouter,
    private readonly seaLevel: number,
    private readonly callbacks: WorldMapCallbacks,
  ) {
    this.root = document.createElement('div');
    this.root.className = 'hd-wmap';
    this.root.setAttribute('role', 'dialog');
    this.root.setAttribute('aria-modal', 'true');
    this.root.setAttribute('aria-label', 'Amalfi Coast interactive map');
    this.root.innerHTML = /* html */ `
      <div class="hd-wmap-shell">
        <div class="hd-wmap-head">
          <div class="hd-wmap-brand">
            <strong>AMALFI COAST · INTERACTIVE MAP</strong>
            <span>Positano · Praiano · Amalfi · Ravello · Tramonti · Vietri sul Mare</span>
          </div>
          <div class="hd-wmap-head-right">
            <span class="hd-wmap-cursor" data-wmap="cursor">40.6400°N · 14.5500°E</span>
            <button type="button" class="hd-wmap-close" data-wmap="close">Close [M]</button>
          </div>
        </div>

        <div class="hd-wmap-body">
          <div class="hd-wmap-stage" data-wmap="stage">
            <canvas class="hd-wmap-canvas" width="${CANVAS_RES}" height="${CANVAS_RES}"></canvas>
            <div class="hd-wmap-compass" aria-hidden="true"><span>N</span></div>
            <div class="hd-wmap-zoom">
              <button type="button" data-wmap="zoom-in" aria-label="Zoom in">+</button>
              <button type="button" data-wmap="zoom-out" aria-label="Zoom out">−</button>
              <button type="button" data-wmap="reset" aria-label="Reset view" title="Reset view [R]">⌂</button>
              <button type="button" data-wmap="centre" aria-label="Centre on player" title="Centre on car [C]">◎</button>
            </div>
            <div class="hd-wmap-scale">
              <i data-wmap="scalebar"></i>
              <span data-wmap="scaletext">1 km</span>
            </div>
          </div>

          <aside class="hd-wmap-side">
            <div class="hd-wmap-legend">
              <h4>MAP KEY</h4>
              <span><i style="background:#f1f5f9"></i>SS163 Amalfi Drive</span>
              <span><i style="background:#93c5fd"></i>SS366 Agerola–Ravello</span>
              <span><i style="background:#fcd34d"></i>SP1 / SP2 Tramonti</span>
              <span><i style="background:#c8925a"></i>SP7 / SP208 · Strade bianche</span>
              <span><i style="background:#0ea5e9"></i>Viadotto della Costiera</span>
              <span><i style="background:#ff9f1c"></i>Gallerie</span>
              <span><i style="background:#22d3ee"></i>GPS route</span>
              <span><i style="background:#ff5e2b"></i>Points of interest</span>
            </div>
            <div class="hd-wmap-hints">
              <p><b>Drag</b> to pan · <b>Wheel / + −</b> zoom · <b>R</b> reset · <b>C</b> centre car</p>
              <p><b>Click</b> a place or road point to route there · <b>Tab</b> cycles places · <b>Enter</b> routes</p>
              <p><b>F</b> fast travel · <b>X</b> clear route · <b>Esc</b> close</p>
            </div>
            <div class="hd-wmap-readout" data-wmap="readout">CAR 0 m · 0 m</div>
          </aside>
        </div>

        <div class="hd-wmap-foot">
          <div class="hd-wmap-sel">
            <strong data-wmap="title">NO DESTINATION SELECTED</strong>
            <span data-wmap="sub">Select a landmark or any road point</span>
          </div>
          <div class="hd-wmap-eta" data-wmap="eta">—</div>
          <div class="hd-wmap-actions">
            <button type="button" class="hd-wmap-btn" data-wmap="clear" disabled>Clear Route</button>
            <button type="button" class="hd-wmap-btn" data-wmap="route" disabled>Set GPS Route</button>
            <button type="button" class="hd-wmap-btn hd-wmap-primary" data-wmap="travel" disabled>Fast Travel</button>
          </div>
        </div>
      </div>
    `;
    parent.appendChild(this.root);

    this.stageEl = this.root.querySelector('[data-wmap="stage"]') as HTMLElement;
    this.canvas = this.root.querySelector('.hd-wmap-canvas') as HTMLCanvasElement;
    this.ctx = this.canvas.getContext('2d')!;
    this.titleEl = this.root.querySelector('[data-wmap="title"]') as HTMLElement;
    this.subEl = this.root.querySelector('[data-wmap="sub"]') as HTMLElement;
    this.etaEl = this.root.querySelector('[data-wmap="eta"]') as HTMLElement;
    this.cursorEl = this.root.querySelector('[data-wmap="cursor"]') as HTMLElement;
    this.scaleBarEl = this.root.querySelector('[data-wmap="scalebar"]') as HTMLElement;
    this.scaleTextEl = this.root.querySelector('[data-wmap="scaletext"]') as HTMLElement;
    this.btnRoute = this.root.querySelector('[data-wmap="route"]') as HTMLButtonElement;
    this.btnTravel = this.root.querySelector('[data-wmap="travel"]') as HTMLButtonElement;
    this.btnClear = this.root.querySelector('[data-wmap="clear"]') as HTMLButtonElement;

    this.root.querySelector('[data-wmap="close"]')!.addEventListener('click', () => {
      this.callbacks.onClose();
    });
    this.root.querySelector('[data-wmap="zoom-in"]')!.addEventListener('click', () => {
      this.zoomAt(CANVAS_RES * 0.5, CANVAS_RES * 0.5, 1.3);
    });
    this.root.querySelector('[data-wmap="zoom-out"]')!.addEventListener('click', () => {
      this.zoomAt(CANVAS_RES * 0.5, CANVAS_RES * 0.5, 1 / 1.3);
    });
    this.root.querySelector('[data-wmap="reset"]')!.addEventListener('click', () => this.resetView());
    this.root.querySelector('[data-wmap="centre"]')!.addEventListener('click', () => this.centreOnPlayer());

    this.btnRoute.addEventListener('click', () => this.applyRoute());
    this.btnTravel.addEventListener('click', () => this.fastTravel());
    this.btnClear.addEventListener('click', () => this.clearRoute());

    this.canvas.addEventListener('pointerdown', (e) => this.onPointerDown(e));
    this.canvas.addEventListener('pointermove', (e) => this.onPointerMove(e));
    this.canvas.addEventListener('pointerup', (e) => this.onPointerUp(e, false));
    this.canvas.addEventListener('pointercancel', (e) => this.onPointerUp(e, true));
    this.canvas.addEventListener('pointerleave', () => {
      this.cursorActive = false;
      this.updateCursorReadout();
    });
    this.canvas.addEventListener(
      'wheel',
      (e) => {
        if (!this.open) return;
        e.preventDefault();
        const [cxs, cys] = this.clientToCanvas(e.clientX, e.clientY);
        this.zoomAt(cxs, cys, Math.exp(-e.deltaY * 0.0014));
      },
      { passive: false },
    );
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('resize', this.onResize);
  }

  setRampMarkers(ramps: readonly StuntRampMarker[]): void {
    this.ramps = ramps;
    this.pins = this.gps.getAllPins(this.ramps, this.tunnels);
  }

  setTunnels(tunnels: ReadonlyArray<TunnelSegmentInfo>): void {
    this.tunnels = tunnels;
    this.basemap = null;
    this.basemapKey = '';
    this.pins = this.gps.getAllPins(this.ramps, this.tunnels);
  }

  setUnits(units: SpeedUnits): void {
    this.units = units;
    this.syncFooter();
    this.updateScaleBar();
  }

  /** Timed runs (Sprint, Time Trial, multiplayer) must not allow teleport travel. */
  setTravelAllowed(allowed: boolean, reason = ''): void {
    this.travelAllowed = allowed === true;
    this.travelReason = reason;
    this.syncFooter();
  }

  isOpen(): boolean {
    return this.open;
  }

  getDebugState(): {
    open: boolean;
    zoom: number;
    scale: number;
    cx: number;
    cy: number;
    selected: string | null;
    routeDistanceM: number;
    travelAllowed: boolean;
    pins: number;
  } {
    return {
      open: this.open,
      zoom: this.scale / this.minScale(),
      scale: this.scale,
      cx: this.cx,
      cy: this.cy,
      selected: this.selected?.label ?? null,
      routeDistanceM: this.lastRoute?.distanceM ?? 0,
      travelAllowed: this.travelAllowed,
      pins: this.pins.length,
    };
  }

  setOpen(open: boolean, px: number, pz: number, yaw: number): void {
    this.open = open;
    this.playerX = px;
    this.playerZ = pz;
    this.playerYaw = yaw;
    this.root.classList.toggle('is-open', open);
    this.clearPointers();
    if (open) {
      if (!this.basemap) this.bakeBasemap();
      const active = this.gps.getWaypoint();
      const route = this.gps.getRoute();
      this.selected = active;
      this.lastRoute = route && active && sameWaypoint(route.waypoint, active) ? route : null;
      this.resetView();
      this.syncFooter();
      this.updateCursorReadout();
      this.updateUiScale();
      this.render();
    } else {
      const active = this.gps.getWaypoint();
      const route = this.gps.getRoute();
      this.lastRoute = route && active && sameWaypoint(route.waypoint, active) ? route : null;
      this.syncFooter();
    }
  }

  /** Clear the selected destination (arrival / waypoint cleared while closed). */
  clearSelection(): void {
    this.selected = null;
    this.lastRoute = null;
    this.syncFooter();
    if (this.open) this.render();
  }

  /** Refresh the cached route/footer from the live GPS state (map close). */
  refreshRoute(): void {
    const active = this.gps.getWaypoint();
    const route = this.gps.getRoute();
    this.lastRoute = route && active && sameWaypoint(route.waypoint, active) ? route : null;
    if (this.selected && !active) this.selected = null;
    this.syncFooter();
    if (this.open) this.render();
  }

  // ------------------------------------------------------------ projection

  private minScale(): number {
    return CANVAS_RES / BASEMAP_RES;
  }

  private maxScale(): number {
    return this.minScale() * MAX_ZOOM_FACTOR;
  }

  private resetView(): void {
    this.scale = this.minScale();
    this.cx = BASEMAP_RES * 0.5;
    this.cy = BASEMAP_RES * 0.5;
    this.clampView();
    this.render();
  }

  private centreOnPlayer(): void {
    const [bx, by] = this.worldToBase(this.playerX, this.playerZ);
    this.scale = Math.max(this.scale, this.minScale() * 2.2);
    this.cx = bx;
    this.cy = by;
    this.clampView();
    this.render();
  }

  private clampView(): void {
    this.scale = clamp(this.scale, this.minScale(), this.maxScale());
    const halfView = CANVAS_RES * 0.5 / this.scale;
    if (halfView >= BASEMAP_RES * 0.5) {
      this.cx = BASEMAP_RES * 0.5;
      this.cy = BASEMAP_RES * 0.5;
    } else {
      this.cx = clamp(this.cx, halfView, BASEMAP_RES - halfView);
      this.cy = clamp(this.cy, halfView, BASEMAP_RES - halfView);
    }
    this.updateScaleBar();
  }

  private zoomAt(anchorX: number, anchorY: number, factor: number): void {
    const s0 = this.scale;
    const bx = (anchorX - CANVAS_RES * 0.5) / s0 + this.cx;
    const by = (anchorY - CANVAS_RES * 0.5) / s0 + this.cy;
    const s1 = clamp(s0 * factor, this.minScale(), this.maxScale());
    if (s1 === s0) return;
    this.scale = s1;
    this.cx = bx - (anchorX - CANVAS_RES * 0.5) / s1;
    this.cy = by - (anchorY - CANVAS_RES * 0.5) / s1;
    this.clampView();
    this.render();
  }

  private panByCanvas(dx: number, dy: number): void {
    this.cx -= dx / this.scale;
    this.cy -= dy / this.scale;
    this.clampView();
    this.render();
  }

  private worldToBase(x: number, z: number): [number, number] {
    const size = this.world.size || 6400;
    const half = size * 0.5;
    return [((x + half) / size) * BASEMAP_RES, ((z + half) / size) * BASEMAP_RES];
  }

  private baseToWorld(bx: number, by: number): [number, number] {
    const size = this.world.size || 6400;
    const half = size * 0.5;
    return [(bx / BASEMAP_RES) * size - half, (by / BASEMAP_RES) * size - half];
  }

  private worldToScreen(x: number, z: number): [number, number] {
    const [bx, by] = this.worldToBase(x, z);
    return [(bx - this.cx) * this.scale + CANVAS_RES * 0.5, (by - this.cy) * this.scale + CANVAS_RES * 0.5];
  }

  private screenToWorld(sx: number, sy: number): [number, number] {
    const bx = (sx - CANVAS_RES * 0.5) / this.scale + this.cx;
    const by = (sy - CANVAS_RES * 0.5) / this.scale + this.cy;
    return this.baseToWorld(bx, by);
  }

  /** Displayed CSS side of the square canvas (letterboxed inside its box). */
  private canvasCssSide(): number {
    const rect = this.canvas.getBoundingClientRect();
    return Math.max(1, Math.min(rect.width, rect.height));
  }

  private clientToCanvas(clientX: number, clientY: number): [number, number] {
    const rect = this.canvas.getBoundingClientRect();
    const side = Math.max(1, Math.min(rect.width, rect.height));
    const left = rect.left + (rect.width - side) * 0.5;
    const top = rect.top + (rect.height - side) * 0.5;
    return [
      ((clientX - left) / side) * CANVAS_RES,
      ((clientY - top) / side) * CANVAS_RES,
    ];
  }

  private updateUiScale(): void {
    const side = this.canvasCssSide();
    if (side <= 1) return;
    // Keep pin labels at >= 12 CSS px at every viewport size, including
    // phones/tablets where the square map is only a few hundred px wide.
    const cssPerLogical = side / CANVAS_RES;
    this.uiScale = clamp(12 / (21 * cssPerLogical), 1, 4);
  }

  private toLatLon(x: number, z: number): [number, number] {
    const size = this.world.size || 6400;
    const half = size * 0.5;
    const lon = GEO_WEST + ((x + half) / size) * (GEO_EAST - GEO_WEST);
    const lat = GEO_SOUTH + ((half - z) / size) * (GEO_NORTH - GEO_SOUTH);
    return [lat, lon];
  }

  // ------------------------------------------------------------ basemap

  private bakeBasemap(): void {
    const size = this.world.size || 6400;
    const key = `${size}:${this.seaLevel}:${this.roads.splines.length}:${this.tunnels.length}`;
    if (sharedBasemap && sharedBasemap.key === key) {
      this.basemap = sharedBasemap.canvas;
      this.basemapKey = key;
      return;
    }
    const canvas = document.createElement('canvas');
    canvas.width = BASEMAP_RES;
    canvas.height = BASEMAP_RES;
    const ctx = canvas.getContext('2d')!;
    // Terrain + bathymetry raster (no baked roads), then crisp vector roads.
    // Shared 2048² static relief (the same raster the driving minimap reads);
    // if the title-screen background bake is still running, finish it now.
    const relief =
      getSharedRelief(BASEMAP_RES, this.world, this.seaLevel, true) ??
      bakeSatelliteBasemap(BASEMAP_RES, this.world, this.seaLevel);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(relief, 0, 0);
    const half = size * 0.5;
    const project = (wx: number, wz: number): [number, number] => [
      ((wx + half) / size) * BASEMAP_RES,
      ((wz + half) / size) * BASEMAP_RES,
    ];
    drawRoadNetwork(ctx, this.roads, this.tunnels, size, half, BASEMAP_RES, project, 2.1, 1);

    // Real Amalfi Coast road number shields along their corridors (baked into
    // the basemap so they pan/zoom with the map).
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const shield of ROAD_SHIELDS) {
      const [px, py] = project(shield.x, shield.z);
      const label = shield.code;
      ctx.font = '800 26px "Helvetica Neue", Arial, sans-serif';
      const tw = ctx.measureText(label).width;
      const w = tw + 22;
      const h = 36;
      roundRectPath(ctx, px - w * 0.5, py - h * 0.5, w, h, 7);
      ctx.fillStyle = shield.code.startsWith('SS') ? 'rgba(13, 74, 52, 0.94)' : 'rgba(18, 52, 92, 0.94)';
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(248, 250, 252, 0.92)';
      ctx.stroke();
      ctx.fillStyle = '#f8fafc';
      ctx.fillText(label, px, py + 1);
    }
    ctx.restore();

    // Faint 500 m graticule with subtle kilometre ticks around the frame.
    ctx.save();
    ctx.strokeStyle = 'rgba(248, 250, 252, 0.07)';
    ctx.lineWidth = 1.5;
    for (let m = -half; m <= half; m += 500) {
      const p = ((m + half) / size) * BASEMAP_RES;
      ctx.beginPath();
      ctx.moveTo(p, 0);
      ctx.lineTo(p, BASEMAP_RES);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, p);
      ctx.lineTo(BASEMAP_RES, p);
      ctx.stroke();
    }
    ctx.restore();

    this.basemap = canvas;
    this.basemapKey = key;
    sharedBasemap = { key, canvas };
  }

  // ------------------------------------------------------------ interaction

  private clearPointers(): void {
    this.pointers.clear();
    this.dragging = false;
    this.pinching = false;
    this.dragId = -1;
    this.dragMoved = false;
    this.lastTapTime = 0;
    this.canvas.classList.remove('is-dragging');
  }

  /** Update gestureMidX/Y to the midpoint of the first two active pointers. */
  private gestureDistance(): number {
    let ax = 0;
    let ay = 0;
    let bx = 0;
    let by = 0;
    let n = 0;
    for (const p of this.pointers.values()) {
      if (n === 0) {
        ax = p.x;
        ay = p.y;
      } else if (n === 1) {
        bx = p.x;
        by = p.y;
      }
      n += 1;
      if (n === 2) break;
    }
    if (n < 2) return 0;
    this.gestureMidX = (ax + bx) * 0.5;
    this.gestureMidY = (ay + by) * 0.5;
    return Math.hypot(bx - ax, by - ay);
  }

  private onPointerDown(e: PointerEvent): void {
    if (!this.open || (e.pointerType === 'mouse' && e.button !== 0)) return;
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try {
      this.canvas.setPointerCapture(e.pointerId);
    } catch {
      /* synthetic pointer */
    }
    if (this.pointers.size === 1) {
      this.pinching = false;
      this.dragging = true;
      this.dragMoved = false;
      this.dragId = e.pointerId;
      this.dragStartX = e.clientX;
      this.dragStartY = e.clientY;
      this.dragCx = this.cx;
      this.dragCy = this.cy;
      this.canvas.classList.add('is-dragging');
      return;
    }
    // Second finger: switch from single-pointer drag to pinch-zoom. The
    // gesture never resolves into a tap/selection on release.
    this.dragging = false;
    this.dragId = -1;
    this.dragMoved = true;
    this.canvas.classList.remove('is-dragging');
    if (this.pointers.size === 2) {
      const dist = this.gestureDistance();
      this.pinchDist = Math.max(1, dist);
      this.pinching = true;
    }
  }

  private onPointerMove(e: PointerEvent): void {
    if (!this.open) return;
    const tracked = this.pointers.get(e.pointerId);
    if (tracked) {
      tracked.x = e.clientX;
      tracked.y = e.clientY;
    }
    const [cxs, cys] = this.clientToCanvas(e.clientX, e.clientY);
    const [wx, wz] = this.screenToWorld(cxs, cys);
    this.cursorX = wx;
    this.cursorZ = wz;
    this.cursorActive = true;
    this.updateCursorReadout();

    if (this.pinching && this.pointers.size >= 2) {
      const dist = this.gestureDistance();
      if (dist > 0 && this.pinchDist > 0) {
        const ratio = dist / this.pinchDist;
        if (Math.abs(ratio - 1) > 0.002) {
          const [mx, my] = this.clientToCanvas(this.gestureMidX, this.gestureMidY);
          this.zoomAt(mx, my, ratio);
        }
        this.pinchDist = dist;
      }
      return;
    }

    if (!this.dragging || e.pointerId !== this.dragId) return;
    const dxCss = e.clientX - this.dragStartX;
    const dyCss = e.clientY - this.dragStartY;
    if (!this.dragMoved && Math.hypot(dxCss, dyCss) > 4) this.dragMoved = true;
    if (!this.dragMoved) return;
    const k = CANVAS_RES / this.canvasCssSide();
    const halfView = CANVAS_RES * 0.5 / this.scale;
    if (halfView >= BASEMAP_RES * 0.5) return;
    this.cx = clamp(this.dragCx - (dxCss * k) / this.scale, halfView, BASEMAP_RES - halfView);
    this.cy = clamp(this.dragCy - (dyCss * k) / this.scale, halfView, BASEMAP_RES - halfView);
    this.updateScaleBar();
    this.render();
  }

  private onPointerUp(e: PointerEvent, cancelled: boolean): void {
    const tracked = this.pointers.delete(e.pointerId);
    try {
      this.canvas.releasePointerCapture(e.pointerId);
    } catch {
      /* synthetic pointer */
    }
    if (!tracked) return;

    if (this.pointers.size >= 2) {
      // One finger of a multi-touch pinch lifted; keep zooming with the rest.
      const dist = this.gestureDistance();
      if (dist > 0) this.pinchDist = dist;
      return;
    }
    if (this.pointers.size === 1) {
      if (this.pinching) {
        // Pinch reduced to one finger: continue as a drag from its position.
        this.pinching = false;
        const entry = this.pointers.entries().next().value as [number, { x: number; y: number }];
        this.dragging = true;
        this.dragMoved = true;
        this.dragId = entry[0];
        this.dragStartX = entry[1].x;
        this.dragStartY = entry[1].y;
        this.dragCx = this.cx;
        this.dragCy = this.cy;
        this.canvas.classList.add('is-dragging');
      }
      return;
    }

    // Last pointer released.
    const wasDragId = this.dragId;
    const wasDragging = this.dragging;
    const wasPinching = this.pinching;
    this.dragging = false;
    this.pinching = false;
    this.dragId = -1;
    this.canvas.classList.remove('is-dragging');
    if (wasPinching || cancelled || !wasDragging || e.pointerId !== wasDragId) {
      this.dragMoved = false;
      return;
    }
    if (this.dragMoved) {
      this.dragMoved = false;
      return;
    }

    // Tap: double-tap (touch/pen) zooms ×2 at the point, otherwise selects.
    const now = performance.now();
    const touchLike = e.pointerType !== 'mouse';
    if (
      touchLike &&
      this.lastTapTime > 0 &&
      now - this.lastTapTime <= 300 &&
      Math.hypot(e.clientX - this.lastTapX, e.clientY - this.lastTapY) <= 28
    ) {
      this.lastTapTime = 0;
      const [tx, ty] = this.clientToCanvas(e.clientX, e.clientY);
      this.zoomAt(tx, ty, 2);
      return;
    }
    this.lastTapTime = touchLike ? now : 0;
    this.lastTapX = e.clientX;
    this.lastTapY = e.clientY;
    this.selectAtClient(e.clientX, e.clientY);
  }

  private selectAtClient(clientX: number, clientY: number): void {
    const k = CANVAS_RES / this.canvasCssSide();
    const [px, py] = this.clientToCanvas(clientX, clientY);
    const hitCss = Math.min(25, 15 + 8 * Math.max(0, this.uiScale - 1));
    const hitR = hitCss * k;
    let snapped: MapLandmark | null = null;
    let best = hitR;
    for (const pin of this.pins) {
      const [sx, sy] = this.worldToScreen(pin.x, pin.z);
      const d = Math.hypot(sx - px, sy - py);
      if (d < best) {
        best = d;
        snapped = pin;
      }
    }
    if (snapped) {
      this.selected = { x: snapped.x, z: snapped.z, label: snapped.name, kind: snapped.kind };
    } else {
      const [wx, wz] = this.screenToWorld(px, py);
      const pose = this.gps.nearestRoadPose(wx, wz);
      this.selected = { x: pose.x, z: pose.z, label: 'Road waypoint', kind: 'pin' };
    }
    this.applyRoute();
  }

  private applyRoute(): void {
    if (!this.selected) return;
    this.lastRoute = this.gps.setWaypoint(this.playerX, this.playerZ, this.selected);
    this.callbacks.onWaypointChange(this.selected);
    this.syncFooter();
    this.render();
  }

  private clearRoute(): void {
    this.gps.setWaypoint(this.playerX, this.playerZ, null);
    this.lastRoute = null;
    this.callbacks.onWaypointChange(null);
    this.syncFooter();
    this.render();
  }

  private fastTravel(): void {
    if (!this.selected || !this.travelAllowed) return;
    this.callbacks.onFastTravel(this.selected.x, this.selected.z);
    this.callbacks.onClose();
  }

  private cycleSelection(dir: number): void {
    if (this.pins.length === 0) return;
    const curLabel = this.selected?.label ?? '';
    let idx = this.pins.findIndex((p) => p.name === curLabel);
    idx = idx < 0 ? (dir > 0 ? 0 : this.pins.length - 1) : (idx + dir + this.pins.length) % this.pins.length;
    const pin = this.pins[idx];
    this.selected = { x: pin.x, z: pin.z, label: pin.name, kind: pin.kind };
    if (this.lastRoute && !sameWaypoint(this.lastRoute.waypoint, this.selected)) {
      this.lastRoute = null;
    }
    const [bx, by] = this.worldToBase(pin.x, pin.z);
    this.cx = bx;
    this.cy = by;
    this.clampView();
    this.syncFooter();
    this.render();
  }

  private nudge(dx: number, dy: number): void {
    this.panByCanvas(dx * 90, dy * 90);
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    if (!this.open) return;
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (!e.metaKey && !e.ctrlKey && !e.altKey) {
      switch (e.code) {
        case 'ArrowLeft':
          e.preventDefault();
          this.nudge(-1, 0);
          return;
        case 'ArrowRight':
          e.preventDefault();
          this.nudge(1, 0);
          return;
        case 'ArrowUp':
          e.preventDefault();
          this.nudge(0, -1);
          return;
        case 'ArrowDown':
          e.preventDefault();
          this.nudge(0, 1);
          return;
        case 'Equal':
        case 'NumpadAdd':
          e.preventDefault();
          this.zoomAt(CANVAS_RES * 0.5, CANVAS_RES * 0.5, 1.3);
          return;
        case 'Minus':
        case 'NumpadSubtract':
          e.preventDefault();
          this.zoomAt(CANVAS_RES * 0.5, CANVAS_RES * 0.5, 1 / 1.3);
          return;
        case 'Digit0':
        case 'KeyR':
          e.preventDefault();
          this.resetView();
          return;
        case 'KeyC':
          e.preventDefault();
          this.centreOnPlayer();
          return;
        case 'Tab':
          e.preventDefault();
          this.cycleSelection(e.shiftKey ? -1 : 1);
          return;
        case 'Enter':
        case 'NumpadEnter':
          e.preventDefault();
          this.applyRoute();
          return;
        case 'KeyF':
          e.preventDefault();
          this.fastTravel();
          return;
        case 'KeyX':
          e.preventDefault();
          if (this.gps.getWaypoint()) this.clearRoute();
          return;
        default:
          break;
      }
    }
  };

  private onResize = (): void => {
    if (!this.open) return;
    this.updateUiScale();
    this.updateScaleBar();
    this.render();
  };

  // ------------------------------------------------------------ chrome sync

  private formatDist(meters: number): string {
    if (this.units === 'mph') {
      const mi = meters / 1609.344;
      return mi < 0.2 ? `${Math.round(meters * 3.28084)} ft` : `${mi.toFixed(1)} mi`;
    }
    return meters < 1000 ? `${Math.round(meters)} m` : `${(meters / 1000).toFixed(1)} km`;
  }

  private formatEta(meters: number): string {
    const sec = BASE_OVERHEAD_SEC + meters / (AVG_ROAD_KPH / 3.6);
    const mins = Math.max(1, Math.round(sec / 60));
    if (mins < 60) return `ETA ~${mins} min`;
    return `ETA ~${Math.floor(mins / 60)}h ${mins % 60}m`;
  }

  private updateCursorReadout(): void {
    const x = this.cursorActive ? this.cursorX : this.playerX;
    const z = this.cursorActive ? this.cursorZ : this.playerZ;
    const [lat, lon] = this.toLatLon(x, z);
    this.cursorEl.textContent = `${lat.toFixed(4)}°N · ${lon.toFixed(4)}°E`;
    const readout = this.root.querySelector('[data-wmap="readout"]');
    if (readout) {
      const [plat, plon] = this.toLatLon(this.playerX, this.playerZ);
      readout.textContent = this.cursorActive
        ? `CURSOR ${Math.round(x)} m / ${Math.round(z)} m · CAR ${plat.toFixed(4)}°N ${plon.toFixed(4)}°E`
        : `CAR ${Math.round(this.playerX)} m / ${Math.round(this.playerZ)} m · ${plat.toFixed(4)}°N ${plon.toFixed(4)}°E`;
    }
  }

  private updateScaleBar(): void {
    const rect = this.canvas.getBoundingClientRect();
    const side = Math.min(rect.width, rect.height);
    const cssW = side > 0 ? side : 560;
    const size = this.world.size || 6400;
    const cssPxPerMeter = (this.scale * (cssW / CANVAS_RES)) * (BASEMAP_RES / size);
    const candidates = [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000];
    let best = candidates[0];
    for (const m of candidates) {
      if (m * cssPxPerMeter <= 118) best = m;
    }
    this.scaleBarEl.style.width = `${Math.max(18, best * cssPxPerMeter).toFixed(1)}px`;
    this.scaleTextEl.textContent = this.units === 'mph'
      ? this.formatDist(best).replace(/\.0 /, ' ')
      : best >= 1000 ? `${best / 1000} km` : `${best} m`;
  }

  private syncFooter(): void {
    const active = this.gps.getWaypoint();
    this.btnClear.disabled = !active;
    this.btnRoute.disabled = !this.selected;
    this.btnTravel.disabled = !this.selected || !this.travelAllowed;
    this.btnTravel.textContent = this.travelAllowed ? 'Fast Travel' : 'Fast Travel locked';
    this.btnTravel.title = this.travelAllowed ? 'Teleport to the selected road point [F]' : this.travelReason || 'Fast travel is unavailable in this mode';
    const activeRoute = this.gps.getRoute();
    const route =
      this.selected && this.lastRoute && sameWaypoint(this.lastRoute.waypoint, this.selected)
        ? this.lastRoute
        : this.selected && activeRoute && sameWaypoint(activeRoute.waypoint, this.selected)
          ? activeRoute
          : null;
    if (this.selected) {
      const straight = Math.hypot(this.selected.x - this.playerX, this.selected.z - this.playerZ);
      const dist = route?.distanceM ?? straight;
      this.titleEl.textContent = this.selected.label.toUpperCase();
      if (route && !route.offRoad) {
        this.subEl.textContent = `${KIND_LABELS[this.selected.kind]} · ${this.formatDist(dist)} by road`;
        this.etaEl.textContent = `${this.formatEta(route.distanceM)} · ${this.formatDist(route.distanceM)}`;
      } else if (route?.offRoad) {
        this.subEl.textContent = `${KIND_LABELS[this.selected.kind]} · ${this.formatDist(dist)} direct · no road link`;
        this.etaEl.textContent = `DIRECT · ${this.formatDist(route.distanceM)}`;
      } else {
        this.subEl.textContent = `${KIND_LABELS[this.selected.kind]} · ${this.formatDist(straight)} direct · set route for road distance`;
        this.etaEl.textContent = `DIRECT · ${this.formatDist(straight)}`;
      }
    } else {
      this.titleEl.textContent = 'NO DESTINATION SELECTED';
      this.subEl.textContent = this.travelAllowed
        ? 'Select a landmark or any road point to route there'
        : `Map is view-only · ${this.travelReason || 'fast travel locked'}`;
      this.etaEl.textContent = '—';
    }
    if (!this.travelAllowed && this.selected) {
      this.subEl.textContent += ` · ${this.travelReason || 'FAST TRAVEL LOCKED'}`;
    }
  }

  // ------------------------------------------------------------ render

  private render(): void {
    const ctx = this.ctx;
    const C = CANVAS_RES;
    this.updateUiScale();
    const u = this.uiScale;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#06121d';
    ctx.fillRect(0, 0, C, C);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    // 1) Satellite basemap under the live view transform.
    if (this.basemap) {
      ctx.save();
      ctx.translate(C * 0.5, C * 0.5);
      ctx.scale(this.scale, this.scale);
      ctx.translate(-this.cx, -this.cy);
      ctx.drawImage(this.basemap, 0, 0);
      ctx.restore();
    } else {
      ctx.fillStyle = '#0b2233';
      ctx.fillRect(0, 0, C, C);
    }

    // Subtle vignette so pins/labels stay legible on bright water.
    const vg = ctx.createRadialGradient(C * 0.5, C * 0.5, C * 0.36, C * 0.5, C * 0.5, C * 0.72);
    vg.addColorStop(0, 'rgba(4, 9, 15, 0)');
    vg.addColorStop(1, 'rgba(4, 9, 15, 0.42)');
    ctx.fillStyle = vg;
    ctx.fillRect(0, 0, C, C);

    // 2) Active GPS route ribbon (dashed when it is a direct off-road link).
    // Hide a stale route when the inspected selection has moved to another pin.
    const liveRoute = this.gps.getRoute();
    const route =
      liveRoute && (!this.selected || sameWaypoint(liveRoute.waypoint, this.selected))
        ? liveRoute
        : null;
    if (route && route.points.length >= 2) {
      ctx.save();
      ctx.beginPath();
      for (let i = 0; i < route.points.length; i++) {
        const [rx, ry] = this.worldToScreen(route.points[i][0], route.points[i][1]);
        if (i === 0) ctx.moveTo(rx, ry);
        else ctx.lineTo(rx, ry);
      }
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.setLineDash(route.offRoad ? [15 * u, 11 * u] : []);
      ctx.strokeStyle = 'rgba(4, 12, 20, 0.72)';
      ctx.lineWidth = 13 * u;
      ctx.stroke();
      ctx.strokeStyle = 'rgba(34, 211, 238, 0.42)';
      ctx.lineWidth = 9.5 * u;
      ctx.stroke();
      ctx.strokeStyle = '#22d3ee';
      ctx.lineWidth = 4.4 * u;
      ctx.stroke();
      ctx.restore();
    }

    // 3) Pins + labels in constant screen-size typography. Icons reserve
    // their own boxes first, then labels try above/below/left/right and skip
    // when every slot collides, so dense towns and tunnels never overprint.
    const fontPx = 21 * u;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    const cullX = 80 * u;
    const cullY = 40 * u;
    const visible: Array<{ pin: MapLandmark; sx: number; sy: number }> = [];
    for (const pin of this.pins) {
      const [sx, sy] = this.worldToScreen(pin.x, pin.z);
      if (sx < -cullX || sy < -cullY || sx > C + cullX || sy > C + cullY) continue;
      visible.push({ pin, sx, sy });
      const col = KIND_COLORS[pin.kind];
      ctx.save();
      ctx.translate(sx, sy);
      if (pin.kind === 'ramp') {
        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.moveTo(0, -11 * u);
        ctx.lineTo(10 * u, 8 * u);
        ctx.lineTo(0, 3 * u);
        ctx.lineTo(-10 * u, 8 * u);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = '#05070c';
        ctx.lineWidth = 2.4 * u;
        ctx.stroke();
      } else if (pin.kind === 'tunnel') {
        ctx.fillStyle = '#141b26';
        ctx.strokeStyle = col;
        ctx.lineWidth = 3.4 * u;
        ctx.beginPath();
        ctx.arc(0, 0, 10 * u, Math.PI, 0, false);
        ctx.lineTo(10 * u, 8 * u);
        ctx.lineTo(-10 * u, 8 * u);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      } else {
        const r = (pin.kind === 'town' ? 10.5 : 8.5) * u;
        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.arc(0, 0, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#05070c';
        ctx.lineWidth = 3 * u;
        ctx.stroke();
      }
      ctx.restore();
    }

    const kindRank: Record<string, number> = {
      town: 0,
      landmark: 1,
      coast: 2,
      alpine: 3,
      canyon: 4,
      tunnel: 5,
      ramp: 6,
      pin: 7,
    };
    visible.sort((p, q) => (kindRank[p.pin.kind] ?? 8) - (kindRank[q.pin.kind] ?? 8));
    const occupied: Array<[number, number, number, number]> = [];
    for (const v of visible) {
      occupied.push([v.sx - 12 * u, v.sy - 12 * u, v.sx + 12 * u, v.sy + 12 * u]);
    }
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.lineJoin = 'round';
    for (const v of visible) {
      const { pin, sx, sy } = v;
      const isTunnel = pin.kind === 'tunnel';
      const size = isTunnel ? fontPx - 3 * u : fontPx;
      ctx.font = `700 ${size}px "Helvetica Neue", Arial, sans-serif`;
      const tw = ctx.measureText(pin.name).width;
      const slots: ReadonlyArray<[number, number]> = [
        [0, -(isTunnel ? 17 : 18) * u],
        [0, 27 * u + size * 0.72],
        [19 * u + tw * 0.5, 6 * u],
        [-(19 * u + tw * 0.5), 6 * u],
        [0, -(45 * u + size * 0.72)],
        [0, 50 * u + size * 1.44],
      ];
      for (const [ox, oy] of slots) {
        const cx = sx + ox;
        const baseline = sy + oy;
        const left = cx - tw * 0.5 - 5 * u;
        const right = cx + tw * 0.5 + 5 * u;
        const top = baseline - size - 3 * u;
        const bottom = baseline + 5 * u;
        const edge = 6 * u;
        if (left < edge || right > C - edge || top < edge || bottom > C - edge) continue;
        let collides = false;
        for (const r of occupied) {
          if (left < r[2] && right > r[0] && top < r[3] && bottom > r[1]) {
            collides = true;
            break;
          }
        }
        if (collides) continue;
        occupied.push([left, top, right, bottom]);
        ctx.textAlign = 'center';
        ctx.strokeStyle = 'rgba(4, 9, 15, 0.92)';
        ctx.lineWidth = 5.5 * u;
        ctx.strokeText(pin.name, cx, baseline);
        ctx.fillStyle = isTunnel ? '#fde68a' : pin.kind === 'town' ? '#ffd9a8' : '#f8fafc';
        ctx.fillText(pin.name, cx, baseline);
        break;
      }
    }

    // 4) Selected destination beacon.
    if (this.selected) {
      const [wx, wy] = this.worldToScreen(this.selected.x, this.selected.z);
      ctx.save();
      ctx.translate(wx, wy);
      ctx.strokeStyle = 'rgba(34, 211, 238, 0.95)';
      ctx.lineWidth = 4.5 * u;
      ctx.beginPath();
      ctx.arc(0, 0, 24 * u, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(34, 211, 238, 0.35)';
      ctx.lineWidth = 2.5 * u;
      ctx.beginPath();
      ctx.arc(0, 0, 34 * u, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = '#22d3ee';
      ctx.beginPath();
      ctx.moveTo(0, -13 * u);
      ctx.lineTo(11 * u, 0);
      ctx.lineTo(0, 13 * u);
      ctx.lineTo(-11 * u, 0);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    // 5) Player chevron (heading computed from yaw; +Z forward, +X left).
    const [px, py] = this.worldToScreen(this.playerX, this.playerZ);
    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(-this.playerYaw + Math.PI);
    ctx.beginPath();
    ctx.moveTo(0, -18 * u);
    ctx.lineTo(12 * u, 13 * u);
    ctx.lineTo(0, 6 * u);
    ctx.lineTo(-12 * u, 13 * u);
    ctx.closePath();
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.strokeStyle = '#ff5e2b';
    ctx.lineWidth = 4 * u;
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.restore();
  }

  dispose(): void {
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('resize', this.onResize);
    this.root.remove();
  }
}
