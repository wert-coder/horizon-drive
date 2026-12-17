import type { CarControls } from './types';

const LEFT = ['KeyA', 'ArrowLeft'];
const RIGHT = ['KeyD', 'ArrowRight'];
const PREVENT = ['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'];

/**
 * Keyboard + gamepad input. Controls are polled once per frame into
 * `controls`, with analog steering smoothing.
 */
export class Input {
  readonly controls: CarControls = {
    steer: 0,
    throttle: 0,
    brake: 0,
    handbrake: false,
    boost: false,
  };

  steerSensitivity = 1;

  onPause: (() => void) | null = null;
  onReset: (() => void) | null = null;
  onCamera: (() => void) | null = null;
  onMute: (() => void) | null = null;
  onSprint: (() => void) | null = null;

  private keys = new Set<string>();
  private steerValue = 0;
  private padPrevPause = false;

  constructor(private target: Window) {
    target.addEventListener('keydown', this.onKeyDown);
    target.addEventListener('keyup', this.onKeyUp);
    target.addEventListener('blur', this.onBlur);
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    if (PREVENT.includes(e.code)) e.preventDefault();
    if (e.repeat) return;
    this.keys.add(e.code);
    if (e.code === 'Escape') this.onPause?.();
    if (e.code === 'KeyR') this.onReset?.();
    if (e.code === 'KeyC') this.onCamera?.();
    if (e.code === 'KeyM') this.onMute?.();
    if (e.code === 'KeyT') this.onSprint?.();
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    this.keys.delete(e.code);
  };

  private onBlur = (): void => {
    this.keys.clear();
  };

  update(dt: number): void {
    const k = this.keys;
    // Positive steer turns LEFT (yaw increases toward +X while forward is +Z).
    let steerTarget = 0;
    if (LEFT.some((c) => k.has(c))) steerTarget += 1;
    if (RIGHT.some((c) => k.has(c))) steerTarget -= 1;
    let throttle = k.has('KeyW') || k.has('ArrowUp') ? 1 : 0;
    let brake = k.has('KeyS') || k.has('ArrowDown') ? 1 : 0;
    let handbrake = k.has('Space');
    let boost = k.has('ShiftLeft') || k.has('ShiftRight');

    const pad = navigator.getGamepads?.().find((p) => p && p.connected) ?? null;
    if (pad) {
      const ax = pad.axes[0] ?? 0;
      if (Math.abs(ax) > 0.12) steerTarget = Math.max(-1, Math.min(1, -ax * 1.15));
      const rt = pad.buttons[7]?.value ?? 0;
      const lt = pad.buttons[6]?.value ?? 0;
      if (rt > 0.04) throttle = Math.max(throttle, rt);
      if (lt > 0.04) brake = Math.max(brake, lt);
      if (pad.buttons[0]?.pressed) handbrake = true;
      if (pad.buttons[2]?.pressed) boost = true;
      const paused = pad.buttons[9]?.pressed ?? false;
      if (paused && !this.padPrevPause) this.onPause?.();
      this.padPrevPause = paused;
    }

    // Analog-feeling keyboard steering: quick initial turn-in, smooth recentre.
    const delta = steerTarget - this.steerValue;
    const rate = steerTarget === 0 ? 9 : Math.sign(delta) === Math.sign(steerTarget) ? 4.2 : 10;
    this.steerValue += delta * Math.min(1, rate * dt);
    this.controls.steer = Math.max(-1, Math.min(1, this.steerValue * this.steerSensitivity));
    this.controls.throttle = throttle;
    this.controls.brake = brake;
    this.controls.handbrake = handbrake;
    this.controls.boost = boost;
  }

  dispose(): void {
    this.target.removeEventListener('keydown', this.onKeyDown);
    this.target.removeEventListener('keyup', this.onKeyUp);
    this.target.removeEventListener('blur', this.onBlur);
  }
}
