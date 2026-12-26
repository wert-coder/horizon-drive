import type * as THREE from 'three';
import type { Engine } from '../core/engine';
import {
  clampVehicleId,
  specOf,
  VEHICLE_IDS,
  type VehicleId,
} from '../shared/vehicle-specs';
import {
  instantiateCarModel,
  prewarmCarModel,
  type CarModel,
} from './car-model';

export interface ShowroomState {
  vehicleId: VehicleId;
  paint: number;
  modelLoaded: boolean;
  visible: boolean;
  activeScene: 'showroom' | 'game';
  calls: number;
  triangles: number;
  programs: number;
  textures: number;
  geometries: number;
  models: number;
  pending: number;
  stageRect: { x: number; y: number; width: number; height: number } | null;
  enabled: boolean;
}

/**
 * Garage live-preview manager (W19b).
 *
 * Keeps at most one lightweight model instance per vehicle id (geometry and
 * static materials are shared through the URL-keyed prepared cache in
 * car-model.ts; only paint/lamps are cloned) and parents them under the
 * engine's showroom turntable. Switching vehicle or paint only toggles
 * visibility / updates the paint colour — no reload, no UI remount and no
 * shader recompile once the idle pre-warm has finished.
 */
export class ShowroomPreview {
  private readonly models = new Map<VehicleId, CarModel>();
  private readonly pending = new Set<VehicleId>();
  private current: VehicleId = 'gt';
  private paint = 0;
  private active = false;
  private compileTimer = 0;
  private stageRect: { x: number; y: number; width: number; height: number } | null = null;
  private lastAttached = '';

  constructor(private readonly engine: Engine) {}

  /** Is the engine currently rendering the showroom instead of the game? */
  isActive(): boolean {
    return this.active;
  }

  /**
   * Open/close the garage showroom. Opening renders the dedicated studio
   * scene (paused game camera/scene stay untouched); closing restores the
   * exact game view on the next frame.
   */
  setActive(active: boolean): void {
    const next = active === true;
    if (next === this.active) return;
    this.active = next;
    this.applyVisibility();
    this.engine.setShowroomActive(next);
    if (next) {
      this.ensureModel(this.current);
      this.applySelection();
    }
  }

  /** Show a vehicle/paint in the preview without touching the active car. */
  setSelection(vehicleId: string, paint: number): void {
    const id = clampVehicleId(vehicleId, this.current);
    const spec = specOf(id);
    this.current = id;
    this.paint =
      Number.isFinite(paint) && spec.paints.includes(paint) ? paint : spec.defaultPaint;
    this.ensureModel(id);
    this.applySelection();
  }

  /** Frame the showroom camera to the visible stage rect (CSS px). */
  setStageRect(rect: { x: number; y: number; width: number; height: number } | null): void {
    const prev = this.stageRect;
    const same =
      rect === null
        ? prev === null
        : prev !== null &&
          Math.abs(prev.x - rect.x) < 0.5 &&
          Math.abs(prev.y - rect.y) < 0.5 &&
          Math.abs(prev.width - rect.width) < 0.5 &&
          Math.abs(prev.height - rect.height) < 0.5;
    if (same) return;
    this.stageRect = rect ? { ...rect } : null;
    this.engine.setShowroomRect(rect);
  }

  getStageRect(): { x: number; y: number; width: number; height: number } | null {
    return this.stageRect ? { ...this.stageRect } : null;
  }

  /** Idle pre-warm: parse/tune all four GLBs and pre-compile the studio. */
  prewarmAll(): void {
    for (const id of VEHICLE_IDS) this.ensureModel(id);
  }

  private ensureModel(id: VehicleId): boolean {
    if (this.models.has(id)) return true;
    const url = specOf(id).modelUrl;
    const ready = instantiateCarModel(url);
    if (ready) {
      this.attach(id, ready);
      return true;
    }
    if (!this.pending.has(id)) {
      this.pending.add(id);
      prewarmCarModel(url)
        .then(() => {
          this.pending.delete(id);
          if (this.models.has(id)) return;
          const model = instantiateCarModel(url);
          if (!model) return;
          this.attach(id, model);
          if (this.current === id) {
            this.applySelection();
            this.applyVisibility();
          }
        })
        .catch(() => {
          this.pending.delete(id);
        });
    }
    return false;
  }

  private attach(id: VehicleId, model: CarModel): void {
    const root = model.root as THREE.Group;
    root.name = `showroom-car-${id}`;
    root.visible = false;
    root.position.set(0, 0, 0);
    root.rotation.set(0, 0, 0);
    model.setInteriorVisible(false);
    model.setDriverView(false);
    model.setDamage(0);
    model.setBrakes(0);
    model.setReverse(false);
    model.setHeadlights(0.45);
    model.setBoost(false);
    model.setSteerAngle(0.24);
    this.engine.showroomRoot.add(root);
    this.models.set(id, model);
    this.lastAttached = id;
    this.scheduleCompile();
  }

  /**
   * Debounced shader pre-compile: every newly attached model re-arms it, so
   * the final pre-warm pass compiles all four vehicles (and their paints,
   * lamps, glass) in one go before the player ever swaps a selection.
   */
  private scheduleCompile(): void {
    if (this.compileTimer !== 0) window.clearTimeout(this.compileTimer);
    this.compileTimer = window.setTimeout(() => {
      this.compileTimer = 0;
      this.engine.compileShowroom();
    }, 90);
  }

  private applyVisibility(): void {
    for (const [id, model] of this.models) {
      (model.root as THREE.Group).visible = this.active && id === this.current;
    }
  }

  private applySelection(): void {
    const model = this.models.get(this.current);
    if (!model) return;
    model.setPaint(this.paint);
    model.setDamage(0);
    model.setInteriorVisible(false);
    model.setDriverView(false);
    model.setBrakes(0.25);
    model.setHeadlights(0.65);
    this.applyVisibility();
  }

  /** QA/debug readback: preview vehicle/paint, load state and render audit. */
  getState(): ShowroomState {
    const info = this.engine.getRenderInfo();
    const active = this.engine.isShowroomActive();
    const model = this.models.get(this.current) ?? null;
    return {
      vehicleId: this.current,
      paint: this.paint,
      modelLoaded: model !== null,
      visible: active && model !== null && (model.root as THREE.Group).visible,
      activeScene: active ? 'showroom' : 'game',
      calls: info.calls,
      triangles: info.triangles,
      programs: info.programs,
      textures: info.textures,
      geometries: info.geometries,
      models: this.models.size,
      pending: this.pending.size,
      stageRect: this.stageRect ? { ...this.stageRect } : null,
      enabled: this.active,
    };
  }

  /** Test hook: which model ids are attached (diagnostics only). */
  getLoadedIds(): VehicleId[] {
    return Array.from(this.models.keys());
  }

  getLastAttached(): string {
    return this.lastAttached;
  }

  dispose(): void {
    if (this.compileTimer !== 0) window.clearTimeout(this.compileTimer);
    this.compileTimer = 0;
    for (const model of this.models.values()) {
      const root = model.root as THREE.Group;
      if (root.parent) root.parent.remove(root);
      model.dispose();
    }
    this.models.clear();
  }
}
