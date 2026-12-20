import type { TouchState } from '../core/input';

/**
 * On-screen driving controls for phones and tablets. Writes into the shared
 * `TouchState` merged by `Input`; all buttons are multi-touch pointer-capture
 * surfaces so steering + throttle + drift can be held at once.
 */

type HoldAction = 'left' | 'right' | 'gas' | 'brake' | 'drift' | 'boost' | 'horn';
type TapAction = 'camera' | 'pause';

const CHEVRON_LEFT = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M15 4.5 7.5 12 15 19.5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const CHEVRON_RIGHT = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M9 4.5 16.5 12 9 19.5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const CAM_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M4 8.5h3l1.6-2.2h6.8L17 8.5h3v10H4z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><circle cx="12" cy="13.2" r="3" fill="none" stroke="currentColor" stroke-width="1.7"/></svg>`;
const PAUSE_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><rect x="7" y="5.5" width="3.4" height="13" rx="1" fill="currentColor"/><rect x="13.6" y="5.5" width="3.4" height="13" rx="1" fill="currentColor"/></svg>`;

export class TouchControls {
  readonly root: HTMLElement;

  private readonly hold: Record<HoldAction, Set<number>> = {
    left: new Set(),
    right: new Set(),
    gas: new Set(),
    brake: new Set(),
    drift: new Set(),
    boost: new Set(),
    horn: new Set(),
  };
  private readonly buttons = new Map<string, HTMLElement>();
  private enabled = false;
  private active = false;
  private resizeRaf = 0;

  constructor(
    private readonly input: TouchState,
    private readonly ops: { onCamera: () => void; onPause: () => void },
  ) {
    this.root = document.createElement('div');
    this.root.className = 'hd-touch';
    this.root.setAttribute('role', 'group');
    this.root.setAttribute('aria-label', 'Touch driving controls');
    this.root.innerHTML = `
      <div class="hd-touch-steer">
        <button type="button" class="hd-tbtn hd-tbtn-steer" data-touch="left" aria-label="Steer left">${CHEVRON_LEFT}</button>
        <button type="button" class="hd-tbtn hd-tbtn-steer" data-touch="right" aria-label="Steer right">${CHEVRON_RIGHT}</button>
      </div>
      <div class="hd-touch-pedals">
        <div class="hd-touch-aux">
          <button type="button" class="hd-tbtn hd-tbtn-aux hd-tbtn-boost" data-touch="boost" aria-label="Boost">BOOST</button>
          <button type="button" class="hd-tbtn hd-tbtn-aux hd-tbtn-drift" data-touch="drift" aria-label="Handbrake drift">DRIFT</button>
          <button type="button" class="hd-tbtn hd-tbtn-aux hd-tbtn-horn" data-touch="horn" aria-label="Horn">HORN</button>
        </div>
        <div class="hd-touch-pedals-row">
          <button type="button" class="hd-tbtn hd-tbtn-brake" data-touch="brake" aria-label="Brake"><span>BRAKE</span></button>
          <button type="button" class="hd-tbtn hd-tbtn-gas" data-touch="gas" aria-label="Accelerate"><span>GAS</span></button>
        </div>
      </div>
      <div class="hd-touch-top">
        <button type="button" class="hd-tbtn hd-tbtn-round" data-tap="camera" aria-label="Camera">${CAM_ICON}</button>
        <button type="button" class="hd-tbtn hd-tbtn-round" data-tap="pause" aria-label="Pause">${PAUSE_ICON}</button>
      </div>
    `;
    document.body.appendChild(this.root);

    this.root.querySelectorAll<HTMLElement>('[data-touch]').forEach((el) => {
      const action = el.dataset.touch as HoldAction;
      this.buttons.set(action, el);
      el.addEventListener('pointerdown', (e) => this.onHoldDown(e, action, el));
      const release = (e: PointerEvent): void => this.onHoldUp(e, action, el);
      el.addEventListener('pointerup', release);
      el.addEventListener('pointercancel', release);
      el.addEventListener('lostpointercapture', release);
      el.addEventListener('contextmenu', (e) => e.preventDefault());
    });

    this.root.querySelectorAll<HTMLElement>('[data-tap]').forEach((el) => {
      const action = el.dataset.tap as TapAction;
      el.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        try {
          el.setPointerCapture(e.pointerId);
        } catch {
          /* synthetic event */
        }
        el.classList.add('is-down');
        this.buzz(6);
        if (action === 'camera') this.ops.onCamera();
        else this.ops.onPause();
      });
      const up = (): void => el.classList.remove('is-down');
      el.addEventListener('pointerup', up);
      el.addEventListener('pointercancel', up);
      el.addEventListener('lostpointercapture', up);
      el.addEventListener('contextmenu', (e) => e.preventDefault());
    });

    this.root.addEventListener('contextmenu', (e) => e.preventDefault());

    this.enabled = this.detect();
    if (!this.enabled) {
      window.addEventListener(
        'touchstart',
        () => {
          this.enabled = true;
          this.refresh();
        },
        { once: true, passive: true },
      );
    }
    window.addEventListener('resize', this.onResize);
    this.refresh();
  }

  /** Coarse pointer / touch-capable / phone-sized viewport, or `?touch=1`. */
  private detect(): boolean {
    if (new URLSearchParams(window.location.search).has('touch')) return true;
    if (navigator.maxTouchPoints > 0) return true;
    if (window.matchMedia('(pointer: coarse)').matches) return true;
    if (window.matchMedia('(hover: none)').matches) return true;
    return window.innerWidth <= 820;
  }

  private onResize = (): void => {
    if (this.resizeRaf) return;
    this.resizeRaf = requestAnimationFrame(() => {
      this.resizeRaf = 0;
      const next = this.detect() || this.enabled;
      if (next !== this.enabled) {
        this.enabled = next;
        this.refresh();
      }
    });
  };

  /** Called every frame with the game mode; only live while driving. */
  setActive(active: boolean): void {
    const next = active && this.enabled;
    if (next === this.active) return;
    this.active = next;
    if (!next) this.clearHeld();
    this.refresh();
  }

  isLive(): boolean {
    return this.active;
  }

  private refresh(): void {
    this.root.classList.toggle('is-enabled', this.enabled);
    this.root.classList.toggle('is-live', this.active);
    document.body.classList.toggle('hd-touch-enabled', this.enabled);
    document.body.classList.toggle('hd-touch-live', this.active);
  }

  private buzz(ms: number): void {
    try {
      navigator.vibrate?.(ms);
    } catch {
      /* haptics unavailable */
    }
  }

  private onHoldDown(e: PointerEvent, action: HoldAction, el: HTMLElement): void {
    e.preventDefault();
    e.stopPropagation();
    try {
      el.setPointerCapture(e.pointerId);
    } catch {
      /* synthetic event without an active pointer */
    }
    const set = this.hold[action];
    if (!set.has(e.pointerId)) {
      set.add(e.pointerId);
      this.buzz(5);
    }
    el.classList.add('is-down');
    this.sync();
  }

  private onHoldUp(e: PointerEvent, action: HoldAction, el: HTMLElement): void {
    const set = this.hold[action];
    if (!set.delete(e.pointerId)) return;
    if (set.size === 0) el.classList.remove('is-down');
    this.sync();
  }

  private down(action: HoldAction): boolean {
    return this.hold[action].size > 0;
  }

  private clearHeld(): void {
    for (const action of Object.keys(this.hold) as HoldAction[]) {
      this.hold[action].clear();
      this.buttons.get(action)?.classList.remove('is-down');
    }
    this.sync();
  }

  private sync(): void {
    this.input.steer = this.down('left') ? 1 : this.down('right') ? -1 : 0;
    this.input.throttle = this.down('gas') ? 1 : 0;
    this.input.brake = this.down('brake') ? 1 : 0;
    this.input.handbrake = this.down('drift');
    this.input.boost = this.down('boost');
    this.input.horn = this.down('horn');
  }

  dispose(): void {
    window.removeEventListener('resize', this.onResize);
    if (this.resizeRaf) cancelAnimationFrame(this.resizeRaf);
    this.clearHeld();
    document.body.classList.remove('hd-touch-live');
    this.root.remove();
  }
}
