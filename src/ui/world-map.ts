import type { RoadQuery, SpeedUnits, StuntRampMarker, WorldSampler } from '../core/types';
import { GpsRouter, type GpsRoute, type GpsWaypoint, type MapLandmark } from '../navigation/gps';
import type { TunnelSegmentInfo } from '../world/amalfi';
import { bakeSatelliteBasemap } from '../world/satellite-map';

/**
 * Interactive Full-Peninsula Satellite World Map Overlay (M key).
 *
 * Shares the realistic directional-hillshade satellite basemap, Tyrrhenian Sea
 * bathymetry, limestone cliffs, village rooftops, suspension bridge, rock
 * tunnels, and unpaved gravel rally stages with the heading-up rotating radar
 * minimap. Clicking any landmark, tunnel, stunt ramp, or arbitrary map
 * coordinate selects a target with instant Set GPS Route, Fast Travel, and
 * Clear Route controls.
 */

const MAP_RES = 640;

const KIND_COLORS: Record<MapLandmark['kind'] | 'pin', string> = {
  landmark: '#f8fafc',
  town: '#ff9f1c',
  alpine: '#93c5fd',
  canyon: '#fb923c',
  coast: '#22d3ee',
  tunnel: '#f59e0b',
  ramp: '#ff5e2b',
  pin: '#22d3ee',
};

const KIND_LABELS: Record<MapLandmark['kind'] | 'pin', string> = {
  landmark: 'POINT OF INTEREST',
  town: 'COASTAL VILLAGE',
  alpine: 'ALPINE PASS',
  canyon: 'RED-ROCK CANYON',
  coast: 'COASTAL LANDMARK',
  tunnel: 'ROCK TUNNEL',
  ramp: 'STUNT JUMP',
  pin: 'CUSTOM PIN',
};

export interface WorldMapCallbacks {
  onWaypointChange(waypoint: GpsWaypoint | null): void;
  onFastTravel(x: number, z: number): void;
  onClose(): void;
}

export class WorldMapOverlay {
  private readonly root: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly titleEl: HTMLElement;
  private readonly subEl: HTMLElement;
  private readonly btnRoute: HTMLButtonElement;
  private readonly btnTravel: HTMLButtonElement;
  private readonly btnClear: HTMLButtonElement;

  private basemap: HTMLCanvasElement | null = null;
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
    this.root.setAttribute('aria-label', 'Island World Map');
    this.root.innerHTML = /* html */ `
      <div class="hd-wmap-shell">
        <div class="hd-wmap-head">
          <div class="hd-wmap-brand">
            <strong>AMALFI COAST · 6.4 KM</strong>
            <span>Click anywhere to set a GPS route or fast travel</span>
          </div>
          <button type="button" class="hd-wmap-close" data-wmap="close">Close [M]</button>
        </div>

        <div class="hd-wmap-body">
          <canvas class="hd-wmap-canvas" width="${MAP_RES}" height="${MAP_RES}"></canvas>
          <div class="hd-wmap-legend">
            <span><i style="background:#f1f5f9"></i>Corniche Hwy</span>
            <span><i style="background:#0ea5e9"></i>Bridge</span>
            <span><i style="background:#ff9f1c"></i>Rock Tunnel</span>
            <span><i style="background:#c8925a"></i>Gravel Rally</span>
            <span><i style="background:#93c5fd"></i>Alpine Pass</span>
            <span><i style="background:#fb923c"></i>Canyon</span>
            <span><i style="background:#ff5e2b"></i>Stunt Jumps</span>
            <span><i style="background:#22d3ee"></i>GPS Route</span>
          </div>
        </div>

        <div class="hd-wmap-foot">
          <div class="hd-wmap-sel">
            <strong data-wmap="title">NO DESTINATION SELECTED</strong>
            <span data-wmap="sub">Select a landmark, stunt ramp, or road point</span>
          </div>
          <div class="hd-wmap-actions">
            <button type="button" class="hd-wmap-btn" data-wmap="clear" disabled>Clear Route</button>
            <button type="button" class="hd-wmap-btn" data-wmap="route" disabled>Set GPS Route</button>
            <button type="button" class="hd-wmap-btn hd-wmap-primary" data-wmap="travel" disabled>Fast Travel</button>
          </div>
        </div>
      </div>
    `;
    parent.appendChild(this.root);

    this.canvas = this.root.querySelector('.hd-wmap-canvas') as HTMLCanvasElement;
    this.ctx = this.canvas.getContext('2d')!;
    this.titleEl = this.root.querySelector('[data-wmap="title"]') as HTMLElement;
    this.subEl = this.root.querySelector('[data-wmap="sub"]') as HTMLElement;
    this.btnRoute = this.root.querySelector('[data-wmap="route"]') as HTMLButtonElement;
    this.btnTravel = this.root.querySelector('[data-wmap="travel"]') as HTMLButtonElement;
    this.btnClear = this.root.querySelector('[data-wmap="clear"]') as HTMLButtonElement;

    this.root.querySelector('[data-wmap="close"]')!.addEventListener('click', () => {
      this.callbacks.onClose();
    });
    this.btnRoute.addEventListener('click', () => {
      if (!this.selected) return;
      this.lastRoute = this.gps.setWaypoint(this.playerX, this.playerZ, this.selected);
      this.callbacks.onWaypointChange(this.selected);
      this.syncFooter();
      this.render();
    });
    this.btnTravel.addEventListener('click', () => {
      if (!this.selected) return;
      this.callbacks.onFastTravel(this.selected.x, this.selected.z);
      this.callbacks.onClose();
    });
    this.btnClear.addEventListener('click', () => {
      this.gps.setWaypoint(this.playerX, this.playerZ, null);
      this.lastRoute = null;
      this.callbacks.onWaypointChange(null);
      this.syncFooter();
      this.render();
    });

    this.canvas.addEventListener('click', (e) => this.handleClick(e));
  }

  setRampMarkers(ramps: readonly StuntRampMarker[]): void {
    this.ramps = ramps;
    this.pins = this.gps.getAllPins(this.ramps, this.tunnels);
  }

  setTunnels(tunnels: ReadonlyArray<TunnelSegmentInfo>): void {
    this.tunnels = tunnels;
    this.basemap = null;
    this.pins = this.gps.getAllPins(this.ramps, this.tunnels);
  }

  setUnits(units: SpeedUnits): void {
    this.units = units;
    this.syncFooter();
  }

  isOpen(): boolean {
    return this.open;
  }

  setOpen(open: boolean, px: number, pz: number, yaw: number): void {
    this.open = open;
    this.playerX = px;
    this.playerZ = pz;
    this.playerYaw = yaw;
    this.root.classList.toggle('is-open', open);
    if (open) {
      if (!this.basemap) this.bakeBasemap();
      this.lastRoute = this.gps.getRoute();
      this.selected = this.gps.getWaypoint() ?? this.selected;
      this.syncFooter();
      this.render();
    }
  }

  private worldToPx(x: number, z: number): [number, number] {
    const half = this.world.size * 0.5;
    return [((x + half) / this.world.size) * MAP_RES, ((z + half) / this.world.size) * MAP_RES];
  }

  private pxToWorld(cx: number, cy: number): [number, number] {
    const half = this.world.size * 0.5;
    return [(cx / MAP_RES) * this.world.size - half, (cy / MAP_RES) * this.world.size - half];
  }

  private formatDist(meters: number): string {
    if (this.units === 'mph') {
      const mi = meters / 1609.344;
      return mi < 0.2 ? `${Math.round(meters * 3.28084)} ft` : `${mi.toFixed(1)} mi`;
    }
    return meters < 1000 ? `${Math.round(meters)} m` : `${(meters / 1000).toFixed(1)} km`;
  }

  private bakeBasemap(): void {
    this.basemap = bakeSatelliteBasemap(
      MAP_RES,
      this.world,
      this.seaLevel,
      this.roads,
      this.tunnels,
    );
  }

  private handleClick(e: MouseEvent): void {
    const rect = this.canvas.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / rect.width) * MAP_RES;
    const py = ((e.clientY - rect.top) / rect.height) * MAP_RES;

    // Snap to closest landmark / stunt ramp pin within 18 px
    let snapped: MapLandmark | null = null;
    let bestD = 18;
    for (const pin of this.pins) {
      const [sx, sy] = this.worldToPx(pin.x, pin.z);
      const d = Math.hypot(sx - px, sy - py);
      if (d < bestD) {
        bestD = d;
        snapped = pin;
      }
    }

    if (snapped) {
      this.selected = { x: snapped.x, z: snapped.z, label: snapped.name, kind: snapped.kind };
    } else {
      const [wx, wz] = this.pxToWorld(px, py);
      const pose = this.gps.nearestRoadPose(wx, wz);
      this.selected = { x: pose.x, z: pose.z, label: 'Custom Pin', kind: 'pin' };
    }

    this.lastRoute = this.gps.setWaypoint(this.playerX, this.playerZ, this.selected);
    this.callbacks.onWaypointChange(this.selected);
    this.syncFooter();
    this.render();
  }

  private syncFooter(): void {
    const active = this.gps.getWaypoint();
    this.btnClear.disabled = !active;
    this.btnRoute.disabled = !this.selected;
    this.btnTravel.disabled = !this.selected;
    if (this.selected) {
      const dist = this.lastRoute?.distanceM ?? Math.hypot(this.selected.x - this.playerX, this.selected.z - this.playerZ);
      this.titleEl.textContent = this.selected.label.toUpperCase();
      this.subEl.textContent = `${KIND_LABELS[this.selected.kind]} · ${this.formatDist(dist)} VIA ROAD`;
    } else {
      this.titleEl.textContent = 'NO DESTINATION SELECTED';
      this.subEl.textContent = 'Click any landmark, stunt jump, or road point to route';
    }
  }

  private render(): void {
    const ctx = this.ctx;
    ctx.clearRect(0, 0, MAP_RES, MAP_RES);
    if (this.basemap) ctx.drawImage(this.basemap, 0, 0);

    // Active GPS route ribbon
    const route = this.gps.getRoute();
    if (route && route.points.length >= 2) {
      ctx.save();
      ctx.beginPath();
      for (let i = 0; i < route.points.length; i++) {
        const [rx, ry] = this.worldToPx(route.points[i][0], route.points[i][1]);
        if (i === 0) ctx.moveTo(rx, ry);
        else ctx.lineTo(rx, ry);
      }
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = 'rgba(34, 211, 238, 0.38)';
      ctx.lineWidth = 8.5;
      ctx.stroke();
      ctx.strokeStyle = '#22d3ee';
      ctx.lineWidth = 3.5;
      ctx.stroke();
      ctx.restore();
    }

    // Draw landmarks & stunt ramp pins
    for (const pin of this.pins) {
      const [sx, sy] = this.worldToPx(pin.x, pin.z);
      const col = KIND_COLORS[pin.kind];
      ctx.save();
      ctx.translate(sx, sy);
      if (pin.kind === 'ramp') {
        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.moveTo(0, -6);
        ctx.lineTo(5.5, 4);
        ctx.lineTo(0, 1.5);
        ctx.lineTo(-5.5, 4);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = '#05070c';
        ctx.lineWidth = 1.2;
        ctx.stroke();
      } else if (pin.kind === 'tunnel') {
        ctx.fillStyle = '#1f2937';
        ctx.strokeStyle = col;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(0, 0, 5.2, Math.PI, 0, false);
        ctx.lineTo(5.2, 4.2);
        ctx.lineTo(-5.2, 4.2);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.font = '700 9px "Plus Jakarta Sans", sans-serif';
        ctx.textAlign = 'center';
        ctx.fillStyle = 'rgba(5, 8, 13, 0.85)';
        ctx.fillText(pin.name, 1, -9);
        ctx.fillStyle = '#fde68a';
        ctx.fillText(pin.name, 0, -10);
      } else {
        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.arc(0, 0, 6.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#05070c';
        ctx.lineWidth = 1.8;
        ctx.stroke();

        ctx.font = '700 10px "Plus Jakarta Sans", sans-serif';
        ctx.textAlign = 'center';
        ctx.fillStyle = 'rgba(5, 8, 13, 0.88)';
        ctx.fillText(pin.name, 1, -10);
        ctx.fillStyle = '#f8fafc';
        ctx.fillText(pin.name, 0, -11);
      }
      ctx.restore();
    }

    // Active waypoint pulsing-free crisp diamond beacon
    if (this.selected) {
      const [wx, wy] = this.worldToPx(this.selected.x, this.selected.z);
      ctx.save();
      ctx.translate(wx, wy);
      ctx.strokeStyle = '#22d3ee';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.arc(0, 0, 12, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = '#22d3ee';
      ctx.beginPath();
      ctx.moveTo(0, -7);
      ctx.lineTo(6, 0);
      ctx.lineTo(0, 7);
      ctx.lineTo(-6, 0);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    // Player chevron
    const [px, py] = this.worldToPx(this.playerX, this.playerZ);
    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(this.playerYaw);
    ctx.beginPath();
    ctx.moveTo(0, -9);
    ctx.lineTo(6, 6);
    ctx.lineTo(0, 3);
    ctx.lineTo(-6, 6);
    ctx.closePath();
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.strokeStyle = '#ff5e2b';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();
  }

  dispose(): void {
    this.root.remove();
  }
}
