import type { CarControls } from './types';

const LEFT = ['KeyA', 'ArrowLeft'];
const RIGHT = ['KeyD', 'ArrowRight'];
const PREVENT = ['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'];

/** True when a key event originates from a text field or contenteditable. */
export function isEditableTarget(target: EventTarget | null): boolean {
  const el = target instanceof HTMLElement ? target : null;
  if (!el) return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

/** Touch state written by the on-screen controls (0 when not touched). */
export interface TouchState {
  steer: number;
  throttle: number;
  brake: number;
  handbrake: boolean;
  boost: boolean;
  horn: boolean;
}

/**
 * Keyboard + gamepad + touch input. Controls are polled once per frame into
 * `controls`, with analog steering smoothing.
 *
 * Bindings: WASD/arrows drive, X handbrake/drift, Shift boost, Space horn,
 * C camera, T sprint, R reset, M world map, N mute, U units, Esc pause.
 * Gamepad: left stick steer, RT/LT throttle/brake, A handbrake, B horn,
 * X boost, Start pause.
 */
export class Input {
  readonly controls: CarControls = {
    steer: 0,
    throttle: 0,
    brake: 0,
    handbrake: false,
    boost: false,
    horn: false,
  };

  /** On-screen touch overrides, merged with keyboard/gamepad each frame. */
  readonly touch: TouchState = {
    steer: 0,
    throttle: 0,
    brake: 0,
    handbrake: false,
    boost: false,
    horn: false,
  };

  steerSensitivity = 1;

  /**
   * When true, keyboard driving/action keys are ignored (the full-screen
   * world map owns the keyboard while open: M closes it, C centres, R resets
   * the view, Escape closes without also pausing or muting).
   */
  blocked = false;

  onPause: (() => void) | null = null;
  onReset: (() => void) | null = null;
  onCamera: (() => void) | null = null;
  onMute: (() => void) | null = null;
  onSprint: (() => void) | null = null;
  /** Rising edge of the horn + current held state (for wildlife/UI). */
  onHorn: ((held: boolean) => void) | null = null;

  private keys = new Set<string>();
  private steerValue = 0;
  private padPrevPause = false;
  private touchSteerValue = 0;
  private hornHeld = false;

  constructor(private target: Window) {
    target.addEventListener('keydown', this.onKeyDown);
    target.addEventListener('keyup', this.onKeyUp);
    target.addEventListener('blur', this.onBlur);
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    if (this.blocked) return;
    // Never steal keystrokes (or fire drive hotkeys) while typing in a field.
    if (isEditableTarget(e.target)) return;
    if (PREVENT.includes(e.code)) e.preventDefault();
    if (e.repeat) return;
    this.keys.add(e.code);
    if (e.code === 'Escape') this.onPause?.();
    if (e.code === 'KeyR') this.onReset?.();
    if (e.code === 'KeyC') this.onCamera?.();
    if (e.code === 'KeyN') this.onMute?.();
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
    let handbrake = k.has('KeyX');
    let boost = k.has('ShiftLeft') || k.has('ShiftRight');
    let horn = k.has('Space');

    const pad = navigator.getGamepads?.().find((p) => p && p.connected) ?? null;
    if (pad) {
      const ax = pad.axes[0] ?? 0;
      if (Math.abs(ax) > 0.12) steerTarget = Math.max(-1, Math.min(1, -ax * 1.15));
      const rt = pad.buttons[7]?.value ?? 0;
      const lt = pad.buttons[6]?.value ?? 0;
      if (rt > 0.04) throttle = Math.max(throttle, rt);
      if (lt > 0.04) brake = Math.max(brake, lt);
      if (pad.buttons[0]?.pressed) handbrake = true;
      if (pad.buttons[1]?.pressed) horn = true;
      if (pad.buttons[2]?.pressed) boost = true;
      const paused = pad.buttons[9]?.pressed ?? false;
      if (paused && !this.padPrevPause) this.onPause?.();
      this.padPrevPause = paused;
    }

    // Touch controls: steering pads act as analog keys and go through the
    // same smoothing ramp as the keyboard; pedals merge with digital input.
    const t = this.touch;
    if (t.steer > 0.01 || t.steer < -0.01) steerTarget = Math.max(-1, Math.min(1, t.steer));
    if (t.throttle > 0) throttle = Math.max(throttle, Math.min(1, t.throttle));
    if (t.brake > 0) brake = Math.max(brake, Math.min(1, t.brake));
    if (t.handbrake) handbrake = true;
    if (t.boost) boost = true;
    if (t.horn) horn = true;

    // Analog-feeling keyboard steering: crisp initial turn-in, fast recentre.
    const delta = steerTarget - this.steerValue;
    const rate = steerTarget === 0 ? 18 : Math.sign(delta) === Math.sign(steerTarget) ? 11 : 16;
    this.steerValue += delta * Math.min(1, rate * dt);
    this.controls.steer = Math.max(-1, Math.min(1, this.steerValue * this.steerSensitivity));
    this.controls.throttle = throttle;
    this.controls.brake = brake;
    this.controls.handbrake = handbrake;
    this.controls.boost = boost;
    this.controls.horn = horn;
    if (horn !== this.hornHeld) {
      this.hornHeld = horn;
      this.onHorn?.(horn);
    }
  }

  dispose(): void {
    this.target.removeEventListener('keydown', this.onKeyDown);
    this.target.removeEventListener('keyup', this.onKeyUp);
    this.target.removeEventListener('blur', this.onBlur);
  }
}
