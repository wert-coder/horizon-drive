import type { RaceHudData } from '../core/types';
import type { CircuitRecords, SaveSystem } from '../save/save';
import { CIRCUIT_GRID_SLOTS, CIRCUIT_SECTOR_COUNT } from '../shared/circuit-path';
import {
  RACE_RULES,
  advanceRacerProgress,
  clampLaps,
  createRacerProgress,
  updateWrongWayDt,
  type RaceEventType,
  type RacerProgress,
} from '../shared/race-rules';
import type { CircuitWorld } from './circuit';

export type RacePhase = 'idle' | 'countdown' | 'racing' | 'finished';

export interface RaceState {
  active: boolean;
  mode: 'time-trial';
  phase: RacePhase;
  lap: number;
  totalLaps: number;
  sector: number;
  sectors: number;
  started: boolean;
  finished: boolean;
  s: number;
  distance: number;
  raceTime: number;
  lapTime: number;
  lastLap: number | null;
  bestLap: number | null;
  finishTime: number;
  countdown: number;
  wrongWay: boolean;
  controlsLocked: boolean;
  records: CircuitRecords;
  newBestLap: boolean;
  newBestTotal: boolean;
  rejectedSteps: number;
  lapTimes: number[];
  events: {
    sector: number;
    lap: number;
    finish: number;
    invalid: number;
    last: RaceEventType | null;
  };
}

const r3 = (v: number): number => Math.round(v * 1000) / 1000;
const r3OrNull = (v: number | null): number | null =>
  v === null || !Number.isFinite(v) ? null : r3(v);

/**
 * Solo Time Trial session for the Horizon Ring circuit (v0.7.0).
 *
 * Uses the shared `race-rules.ts` progress machine for gate/lap ordering and
 * plausibility (shortcut rejection), owns the countdown/start-light sequence
 * and persists best lap / best total locally under `horizon-drive.circuit.v1`.
 * Allocation-free per frame: `getHudData()` writes into a reused object and
 * `update()` reuses one event scratch array.
 */
export class RaceSession {
  private phase: RacePhase = 'idle';
  private progress: RacerProgress;
  private readonly events: RaceEventType[] = [];
  private records: CircuitRecords = { bestLap: null, bestTotal: null };
  private raceTime = 0;
  private countdown = 0;
  private newBestLap = false;
  private newBestTotal = false;
  private lastEvent: RaceEventType | null = null;
  private sectorEvents = 0;
  private lapEvents = 0;
  private finishEvents = 0;
  private invalidEvents = 0;
  private readonly hud: RaceHudData;

  constructor(
    private readonly circuit: CircuitWorld,
    private readonly save: SaveSystem,
  ) {
    this.progress = createRacerProgress(
      CIRCUIT_GRID_SLOTS[0].s,
      RACE_RULES.defaultLaps,
      'player',
      'YOU',
    );
    this.hud = {
      mode: 'time-trial',
      phase: 'countdown',
      lap: 1,
      totalLaps: RACE_RULES.defaultLaps,
      position: 1,
      totalRacers: 1,
      raceTime: 0,
      lapTime: 0,
      lastLap: null,
      bestLap: null,
      countdown: 0,
      wrongWay: false,
      finished: false,
      finishTime: 0,
      sector: 0,
      recordBestLap: null,
      recordBestTotal: null,
      newBestLap: false,
      newBestTotal: false,
    };
  }

  /** Begin a fresh Time Trial: 3 laps (or `laps`), countdown, saved records. */
  start(laps = RACE_RULES.defaultLaps, gridIndex = 0): void {
    const idx = Math.max(0, Math.min(CIRCUIT_GRID_SLOTS.length - 1, Math.floor(gridIndex)));
    const total = clampLaps(laps);
    this.progress = createRacerProgress(
      CIRCUIT_GRID_SLOTS[idx].s,
      total,
      'player',
      'YOU',
    );
    this.phase = 'countdown';
    this.raceTime = 0;
    this.countdown = RACE_RULES.countdownSeconds;
    this.newBestLap = false;
    this.newBestTotal = false;
    this.lastEvent = null;
    this.sectorEvents = 0;
    this.lapEvents = 0;
    this.finishEvents = 0;
    this.invalidEvents = 0;
    this.events.length = 0;
    this.records = this.save.loadCircuitRecords();
    this.updateLamps();
  }

  /** Deactivate the session (leaving the circuit world). */
  stop(): void {
    this.phase = 'idle';
    this.countdown = 0;
    this.raceTime = 0;
    this.events.length = 0;
    this.circuit.setStartLights(0, false);
  }

  isActive(): boolean {
    return this.phase !== 'idle';
  }

  getPhase(): RacePhase {
    return this.phase;
  }

  /** True while player controls must be ignored (grid countdown / finish). */
  controlsLocked(): boolean {
    return this.phase !== 'racing';
  }

  private updateLamps(): void {
    if (this.phase !== 'countdown') return;
    const total = RACE_RULES.countdownSeconds;
    const red = Math.max(1, Math.min(5, Math.ceil((this.countdown / total) * 5)));
    this.circuit.setStartLights(red, false);
  }

  /**
   * Advance the session clock from the player's world pose and heading.
   * Call once per simulation step while the run is live.
   */
  update(dt: number, position: { x: number; z: number }, forward: { x: number; z: number }): void {
    if (this.phase === 'idle') return;
    const step = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.25) : 0;

    if (this.phase === 'countdown') {
      this.countdown = Math.max(0, this.countdown - step);
      if (this.countdown > 1e-9) {
        this.updateLamps();
        return;
      }
      this.countdown = 0;
      this.phase = 'racing';
      this.raceTime = 0;
      this.circuit.setStartLights(0, true);
      return;
    }

    if (this.phase !== 'racing') {
      this.progress.wrongWay = false;
      return;
    }

    this.raceTime += step;
    advanceRacerProgress(this.progress, position.x, position.z, this.raceTime, this.events);
    this.handleEvents();
    if (this.phase === 'racing') {
      updateWrongWayDt(this.progress, forward.x, forward.z, step);
    } else {
      this.progress.wrongWay = false;
    }
  }

  private handleEvents(): void {
    const events = this.events;
    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      this.lastEvent = ev;
      if (ev === 'sector') {
        this.sectorEvents++;
      } else if (ev === 'lap') {
        this.lapEvents++;
        const lap = this.progress.lastLap;
        if (
          lap !== null &&
          Number.isFinite(lap) &&
          (this.records.bestLap === null || lap < this.records.bestLap - 1e-6)
        ) {
          this.records = { ...this.records, bestLap: r3(lap) };
          this.newBestLap = true;
          this.save.saveCircuitRecords(this.records);
        }
      } else if (ev === 'finish') {
        this.finishEvents++;
        this.phase = 'finished';
        const total = this.raceTime;
        if (
          Number.isFinite(total) &&
          (this.records.bestTotal === null || total < this.records.bestTotal - 1e-6)
        ) {
          this.records = { ...this.records, bestTotal: r3(total) };
          this.newBestTotal = true;
          this.save.saveCircuitRecords(this.records);
        }
        this.progress.wrongWay = false;
      } else if (ev === 'invalid') {
        this.invalidEvents++;
      }
    }
    events.length = 0;
  }

  /** Current lap clock in seconds (0 before the start line / during countdown). */
  private lapTime(): number {
    if (this.phase === 'countdown' || this.phase === 'idle') return 0;
    if (this.phase === 'finished') return this.progress.lastLap ?? 0;
    if (!this.progress.started) return 0;
    return Math.max(0, this.raceTime - this.progress.lapStartTime);
  }

  /** Reused HUD payload (null when the session is inactive). */
  getHudData(): RaceHudData | null {
    if (this.phase === 'idle') return null;
    const p = this.progress;
    const h = this.hud;
    h.mode = 'time-trial';
    h.phase = this.phase;
    h.lap = p.lap;
    h.totalLaps = p.totalLaps;
    h.position = 1;
    h.totalRacers = 1;
    h.raceTime = this.raceTime;
    h.lapTime = this.lapTime();
    h.lastLap = p.lastLap;
    h.bestLap = p.bestLap ?? this.records.bestLap;
    h.countdown = this.countdown;
    h.wrongWay = p.wrongWay;
    h.finished = this.phase === 'finished';
    h.finishTime = p.finished ? p.finishTime : 0;
    h.sector = p.started ? p.sector : 0;
    h.recordBestLap = this.records.bestLap;
    h.recordBestTotal = this.records.bestTotal;
    h.newBestLap = this.newBestLap;
    h.newBestTotal = this.newBestTotal;
    return h;
  }

  /** QA/debug readback of the live session. */
  getState(): RaceState {
    const p = this.progress;
    return {
      active: this.phase !== 'idle' && this.circuit.active,
      mode: 'time-trial',
      phase: this.phase,
      lap: p.lap,
      totalLaps: p.totalLaps,
      sector: p.sector,
      sectors: CIRCUIT_SECTOR_COUNT,
      started: p.started,
      finished: p.finished,
      s: r3(p.s),
      distance: r3(p.distance),
      raceTime: r3(this.raceTime),
      lapTime: r3(this.lapTime()),
      lastLap: r3OrNull(p.lastLap),
      bestLap: r3OrNull(p.bestLap),
      finishTime: r3(p.finishTime),
      countdown: r3(this.countdown),
      wrongWay: p.wrongWay,
      controlsLocked: this.controlsLocked(),
      records: { ...this.records },
      newBestLap: this.newBestLap,
      newBestTotal: this.newBestTotal,
      rejectedSteps: p.rejectedSteps,
      lapTimes: p.lapTimes.map(r3),
      events: {
        sector: this.sectorEvents,
        lap: this.lapEvents,
        finish: this.finishEvents,
        invalid: this.invalidEvents,
        last: this.lastEvent,
      },
    };
  }
}
