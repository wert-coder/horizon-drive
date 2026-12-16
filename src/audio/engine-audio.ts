import type { CarTelemetry } from '../core/types';

/**
 * WebAudio engine, wind, tire and UI sound. Stub (swarm task S).
 * Audio must only start after a user gesture (call `init` on Start).
 */
export class EngineAudio {
  private ready = false;
  private volume = 0.7;
  private muted = false;

  init(): void {
    this.ready = true;
  }

  setSettings(volume: number, muted: boolean): void {
    this.volume = volume;
    this.muted = muted;
  }

  setPaused(_paused: boolean): void {
    /* stub */
  }

  update(_telemetry: CarTelemetry, _dt: number): void {
    /* stub */
  }

  click(): void {
    /* stub */
  }

  dispose(): void {
    this.ready = false;
  }
}
