import type { HudData, RoadQuery, WorldSampler } from '../core/types';

/**
 * In-game HUD: speed, gear, boost, minimap, clock, drift score.
 * Stub (swarm task UI) — real version is a rich canvas + DOM overlay.
 */
export class HUD {
  private visible = false;

  constructor(
    private root: HTMLElement,
    private roads: RoadQuery,
    private world: WorldSampler,
  ) {
    this.root.innerHTML = '';
  }

  setVisible(visible: boolean): void {
    this.visible = visible;
    this.root.classList.toggle('visible', visible);
  }

  update(data: HudData): void {
    if (!this.visible) return;
    this.root.textContent = `${Math.round(data.telemetry.speedKph)} KM/H`;
  }

  toast(_message: string): void {
    /* stub */
  }
}
