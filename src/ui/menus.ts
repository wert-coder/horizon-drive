import type { GameSettings, MenuCallbacks } from '../core/types';

/**
 * Title / pause / settings menus. One persistent DOM tree, three views with
 * CSS transitions. Settings stay in a local copy and emit a complete
 * GameSettings object on every user change — persistence belongs to main.
 */

type MenuView = 'title' | 'pause' | 'settings';
type RootView = Exclude<MenuView, 'settings'>;

const VIEWS: MenuView[] = ['title', 'pause', 'settings'];

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

const MENU_HTML = `
  <div class="hd-menu" role="dialog" aria-modal="true" aria-label="Main menu" aria-hidden="true">
    <section class="hd-view hd-title" data-view="title" aria-label="Main menu">
      <div class="hd-title-bg" aria-hidden="true"></div>
      <div class="hd-title-content">
        <div class="hd-kicker hd-reveal" style="--d: 0ms">
          <span class="hd-kicker-line"></span>OPEN WORLD DRIVING
        </div>
        <h1 class="hd-title-brand hd-reveal" style="--d: 70ms">
          <span class="hd-title-brand-main">HORIZON</span>
          <span class="hd-title-brand-alt">DRIVE</span>
        </h1>
        <div class="hd-rule hd-reveal" style="--d: 140ms" aria-hidden="true"></div>
        <p class="hd-tagline hd-reveal" style="--d: 180ms">Endless roads. Zero limits.</p>
        <div class="hd-actions hd-reveal" style="--d: 240ms">
          <button type="button" class="hd-btn hd-btn-primary" data-action="continue">CONTINUE</button>
          <button type="button" class="hd-btn" data-action="new">NEW DRIVE</button>
          <button type="button" class="hd-btn hd-btn-sprint" data-action="sprint">
            <span class="hd-btn-label">HORIZON SPRINT</span><span class="hd-btn-tag">TIMED RUN</span>
          </button>
          <button type="button" class="hd-btn hd-btn-ghost" data-action="settings">SETTINGS</button>
        </div>
        <div class="hd-legend hd-reveal" style="--d: 320ms" aria-label="Controls">
          <span class="hd-legend-item"><kbd>WASD</kbd>DRIVE</span>
          <span class="hd-legend-item"><kbd>SPACE</kbd>DRIFT</span>
          <span class="hd-legend-item"><kbd>SHIFT</kbd>BOOST</span>
          <span class="hd-legend-item"><kbd>T</kbd>SPRINT</span>
          <span class="hd-legend-item"><kbd>C</kbd>CAMERA</span>
          <span class="hd-legend-item"><kbd>M</kbd>MUTE</span>
          <span class="hd-legend-item"><kbd>ESC</kbd>PAUSE</span>
        </div>
      </div>
      <div class="hd-title-footer" aria-hidden="true">
        <span>AUTOSAVE ON &middot; YOUR RUN IS KEPT</span>
        <span class="hd-footer-right">V0.1 &middot; OPEN WORLD</span>
      </div>
    </section>

    <section class="hd-view hd-pause" data-view="pause" aria-label="Pause menu">
      <div class="hd-scrim hd-pause-scrim" aria-hidden="true"></div>
      <div class="hd-pause-wrap">
        <div class="hd-pause-card">
          <div class="hd-kicker"><span class="hd-kicker-line"></span>THE ROAD WILL WAIT</div>
          <h2 class="hd-pause-title">PAUSED</h2>
          <p class="hd-pause-sub">Take a breath. Your progress is saved.</p>
          <div class="hd-actions hd-actions-compact">
            <button type="button" class="hd-btn hd-btn-primary" data-action="resume">RESUME</button>
            <button type="button" class="hd-btn hd-btn-sprint" data-action="sprint">
              <span class="hd-btn-label">HORIZON SPRINT</span><span class="hd-btn-tag">TIMED RUN</span>
            </button>
            <button type="button" class="hd-btn" data-action="restart">RESTART DRIVE</button>
            <button type="button" class="hd-btn" data-action="settings">SETTINGS</button>
            <button type="button" class="hd-btn hd-btn-ghost" data-action="quit">SAVE &amp; QUIT TO TITLE</button>
          </div>
          <div class="hd-pause-foot">ESC TO RESUME</div>
        </div>
      </div>
    </section>

    <section class="hd-view hd-settings" data-view="settings" aria-label="Settings">
      <div class="hd-scrim hd-settings-scrim" aria-hidden="true"></div>
      <div class="hd-settings-wrap">
        <div class="hd-settings-card">
          <header class="hd-settings-head">
            <button type="button" class="hd-back" data-action="back" aria-label="Back to previous menu">
              <span class="hd-back-icon" aria-hidden="true"></span>BACK
            </button>
            <div class="hd-settings-title">
              <div class="hd-kicker">TUNING</div>
              <h2>SETTINGS</h2>
            </div>
          </header>

          <div class="hd-settings-body">
            <div class="hd-setting">
              <div class="hd-setting-info">
                <span class="hd-setting-name">GRAPHICS QUALITY</span>
                <span class="hd-setting-desc">Bloom and resolution. LOW favours framerate.</span>
              </div>
              <div class="hd-setting-control">
                <div class="hd-seg" role="group" aria-label="Graphics quality">
                  <button type="button" class="hd-seg-btn" data-quality="low" aria-pressed="false">LOW</button>
                  <button type="button" class="hd-seg-btn" data-quality="high" aria-pressed="true">HIGH</button>
                </div>
              </div>
            </div>

            <div class="hd-setting">
              <div class="hd-setting-info">
                <span class="hd-setting-name">MASTER VOLUME</span>
                <span class="hd-setting-desc">Engine, tires, wind and interface.</span>
              </div>
              <div class="hd-setting-control">
                <div class="hd-slider">
                  <input class="hd-range" id="hd-volume" type="range" min="0" max="100" step="1" value="70" aria-label="Master volume">
                  <output class="hd-value" id="hd-volume-value" for="hd-volume">70%</output>
                </div>
              </div>
            </div>

            <div class="hd-setting">
              <div class="hd-setting-info">
                <span class="hd-setting-name">MUTE AUDIO</span>
                <span class="hd-setting-desc">Silence everything without losing the mix.</span>
              </div>
              <div class="hd-setting-control">
                <span class="hd-value hd-mute-value">OFF</span>
                <label class="hd-switch">
                  <input class="hd-switch-input" id="hd-mute" type="checkbox" aria-label="Mute all audio">
                  <span class="hd-switch-track" aria-hidden="true"></span>
                </label>
              </div>
            </div>

            <div class="hd-setting">
              <div class="hd-setting-info">
                <span class="hd-setting-name">STEERING SENSITIVITY</span>
                <span class="hd-setting-desc">How quickly the wheel answers your input.</span>
              </div>
              <div class="hd-setting-control">
                <div class="hd-slider">
                  <input class="hd-range" id="hd-sensitivity" type="range" min="0.5" max="1.5" step="0.05" value="1" aria-label="Steering sensitivity">
                  <output class="hd-value" id="hd-sensitivity-value" for="hd-sensitivity">1.00&times;</output>
                </div>
              </div>
            </div>

            <div class="hd-setting">
              <div class="hd-setting-info">
                <span class="hd-setting-name">DAY LENGTH</span>
                <span class="hd-setting-desc">Real minutes per in-game day. Zero freezes time.</span>
              </div>
              <div class="hd-setting-control">
                <div class="hd-slider">
                  <input class="hd-range" id="hd-day" type="range" min="0" max="60" step="1" value="24" aria-label="Day length in minutes, zero freezes time">
                  <output class="hd-value" id="hd-day-value" for="hd-day">24 MIN</output>
                </div>
              </div>
            </div>
          </div>

          <footer class="hd-settings-foot">CHANGES APPLY IMMEDIATELY &middot; SAVED AUTOMATICALLY</footer>
        </div>
      </div>
    </section>
  </div>
`;

export class Menus {
  private readonly root: HTMLElement;
  private readonly external: GameSettings;
  private settings: GameSettings;
  private readonly overlay: HTMLElement;
  private readonly views: Record<MenuView, HTMLElement>;
  private readonly continueBtn: HTMLButtonElement;
  private readonly newBtn: HTMLButtonElement;
  private readonly qualityButtons: HTMLButtonElement[];
  private readonly volumeInput: HTMLInputElement;
  private readonly volumeValue: HTMLOutputElement;
  private readonly muteInput: HTMLInputElement;
  private readonly muteValue: HTMLElement;
  private readonly sensitivityInput: HTMLInputElement;
  private readonly sensitivityValue: HTMLOutputElement;
  private readonly dayInput: HTMLInputElement;
  private readonly dayValue: HTMLOutputElement;

  private open = false;
  private current: MenuView = 'title';
  private previousView: RootView = 'title';

  constructor(root: HTMLElement, private cb: MenuCallbacks, settings: GameSettings) {
    this.root = root;
    this.external = settings;
    this.settings = { ...settings };

    root.classList.add('hd-menu-root');
    root.innerHTML = '';
    root.style.pointerEvents = 'none';

    const overlay = document.createElement('div');
    overlay.className = 'hd-menu';
    overlay.innerHTML = MENU_HTML;
    // The wrapper above is a placeholder; use the real dialog node inside it.
    const dialog = overlay.firstElementChild;
    if (!(dialog instanceof HTMLElement)) throw new Error('Menus: failed to build overlay');
    root.appendChild(dialog);
    this.overlay = dialog;

    this.views = {
      title: this.must<HTMLElement>('[data-view="title"]'),
      pause: this.must<HTMLElement>('[data-view="pause"]'),
      settings: this.must<HTMLElement>('[data-view="settings"]'),
    };
    this.continueBtn = this.must<HTMLButtonElement>('[data-action="continue"]');
    this.newBtn = this.must<HTMLButtonElement>('[data-action="new"]');
    this.qualityButtons = Array.from(
      this.overlay.querySelectorAll<HTMLButtonElement>('[data-quality]'),
    );
    this.volumeInput = this.must<HTMLInputElement>('#hd-volume');
    this.volumeValue = this.must<HTMLOutputElement>('#hd-volume-value');
    this.muteInput = this.must<HTMLInputElement>('#hd-mute');
    this.muteValue = this.must<HTMLElement>('.hd-mute-value');
    this.sensitivityInput = this.must<HTMLInputElement>('#hd-sensitivity');
    this.sensitivityValue = this.must<HTMLOutputElement>('#hd-sensitivity-value');
    this.dayInput = this.must<HTMLInputElement>('#hd-day');
    this.dayValue = this.must<HTMLOutputElement>('#hd-day-value');

    this.bind();
    this.renderAll();
    this.setClosed();
  }

  private must<T extends Element = HTMLElement>(selector: string): T {
    const el = this.overlay.querySelector<T>(selector);
    if (!el) throw new Error(`Menus: missing ${selector}`);
    return el;
  }

  private bind(): void {
    this.overlay.addEventListener('click', (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const button = target.closest<HTMLButtonElement>('button[data-action]');
      if (!button || button.disabled) return;
      switch (button.dataset.action) {
        case 'continue':
          this.cb.onContinue();
          break;
        case 'new':
          this.cb.onStartNew();
          break;
        case 'sprint':
          this.cb.onStartSprint();
          break;
        case 'settings':
          this.openSettings();
          break;
        case 'resume':
          this.cb.onResume();
          break;
        case 'restart':
          this.cb.onRestart();
          break;
        case 'quit':
          this.cb.onSaveQuit();
          break;
        case 'back':
          this.backFromSettings();
          break;
        default:
          break;
      }
    });

    for (const button of this.qualityButtons) {
      button.addEventListener('click', () => {
        const quality = button.dataset.quality === 'low' ? 'low' : 'high';
        if (this.settings.quality === quality) return;
        this.settings.quality = quality;
        this.renderQuality();
        this.emit();
      });
    }

    this.volumeInput.addEventListener('input', () => {
      const value = clamp(Number(this.volumeInput.value), 0, 100);
      this.settings.volume = value / 100;
      this.renderVolume();
      this.emit();
    });

    this.muteInput.addEventListener('change', () => {
      this.settings.muted = this.muteInput.checked;
      this.renderMute();
      this.emit();
    });

    this.sensitivityInput.addEventListener('input', () => {
      const value = clamp(Number(this.sensitivityInput.value), 0.5, 1.5);
      this.settings.steerSensitivity = value;
      this.renderSensitivity();
      this.emit();
    });

    this.dayInput.addEventListener('input', () => {
      const value = clamp(Number(this.dayInput.value), 0, 60);
      this.settings.dayCycleMinutes = Math.round(value);
      this.renderDayLength();
      this.emit();
    });

    this.overlay.addEventListener('keydown', this.onKeyDown);
  }

  private onKeyDown = (event: KeyboardEvent): void => {
    if (!this.open || event.key !== 'Tab') return;
    const view = this.views[this.current];
    const focusables = Array.from(
      view.querySelectorAll<HTMLElement>(
        'button:not([disabled]):not([hidden]), input:not([disabled]):not([hidden]), [tabindex]:not([tabindex="-1"])',
      ),
    ).filter((el) => el.offsetParent !== null);
    if (focusables.length === 0) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement;
    if (event.shiftKey) {
      if (active === first || !view.contains(active)) {
        event.preventDefault();
        last.focus();
      }
    } else if (active === last || !view.contains(active)) {
      event.preventDefault();
      first.focus();
    }
  };

  showTitle(hasSave: boolean): void {
    this.syncSettings();
    this.renderAll();
    this.continueBtn.hidden = !hasSave;
    this.continueBtn.disabled = !hasSave;
    this.continueBtn.classList.toggle('hd-btn-primary', hasSave);
    this.newBtn.classList.toggle('hd-btn-primary', !hasSave);
    this.showView('title');
  }

  showPause(): void {
    this.syncSettings();
    this.renderAll();
    this.showView('pause');
  }

  hide(): void {
    this.open = false;
    this.root.style.pointerEvents = 'none';
    this.overlay.classList.remove('hd-open');
    this.overlay.setAttribute('aria-hidden', 'true');
    const active = document.activeElement;
    if (active instanceof HTMLElement && this.overlay.contains(active)) active.blur();
  }

  isOpen(): boolean {
    return this.open;
  }

  getSettings(): GameSettings {
    return { ...this.settings };
  }

  private syncSettings(): void {
    this.settings = { ...this.external };
  }

  private openSettings(): void {
    if (!this.open) return;
    this.previousView = this.current === 'pause' ? 'pause' : 'title';
    this.syncSettings();
    this.renderAll();
    this.showView('settings');
  }

  private backFromSettings(): void {
    if (this.current !== 'settings') return;
    this.showView(this.previousView);
  }

  private showView(view: MenuView): void {
    this.current = view;
    for (const key of VIEWS) {
      const element = this.views[key];
      const active = key === view;
      element.classList.toggle('hd-active', active);
      element.setAttribute('aria-hidden', active ? 'false' : 'true');
      if (active) element.removeAttribute('inert');
      else element.setAttribute('inert', '');
    }
    const labels: Record<MenuView, string> = {
      title: 'Main menu',
      pause: 'Pause menu',
      settings: 'Settings',
    };
    this.overlay.setAttribute('aria-label', labels[view]);
    this.open = true;
    this.root.style.pointerEvents = 'auto';
    this.overlay.classList.add('hd-open');
    this.overlay.setAttribute('aria-hidden', 'false');
    this.focusActive();
  }

  private focusActive(): void {
    requestAnimationFrame(() => {
      if (!this.open) return;
      const view = this.views[this.current];
      const target =
        view.querySelector<HTMLElement>('.hd-btn-primary:not([hidden]):not([disabled])') ??
        view.querySelector<HTMLElement>('button:not([disabled]):not([hidden]), input:not([disabled])');
      target?.focus({ preventScroll: true });
    });
  }

  private setClosed(): void {
    this.open = false;
    this.root.style.pointerEvents = 'none';
    this.overlay.classList.remove('hd-open');
    this.overlay.setAttribute('aria-hidden', 'true');
  }

  private emit(): void {
    this.cb.onSettingsChange({ ...this.settings });
  }

  private renderAll(): void {
    this.renderQuality();
    this.renderVolume();
    this.renderMute();
    this.renderSensitivity();
    this.renderDayLength();
  }

  private renderQuality(): void {
    for (const button of this.qualityButtons) {
      const active = button.dataset.quality === this.settings.quality;
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
  }

  private renderVolume(): void {
    const percent = Math.round(this.settings.volume * 100);
    this.volumeInput.value = String(percent);
    this.volumeValue.textContent = `${percent}%`;
    this.setFill(this.volumeInput);
  }

  private renderMute(): void {
    this.muteInput.checked = this.settings.muted;
    this.muteValue.textContent = this.settings.muted ? 'ON' : 'OFF';
  }

  private renderSensitivity(): void {
    this.sensitivityInput.value = String(this.settings.steerSensitivity);
    this.sensitivityValue.textContent = `${this.settings.steerSensitivity.toFixed(2)}\u00d7`;
    this.setFill(this.sensitivityInput);
  }

  private renderDayLength(): void {
    const minutes = Math.round(this.settings.dayCycleMinutes);
    this.dayInput.value = String(minutes);
    this.dayValue.textContent = minutes === 0 ? 'FROZEN' : `${minutes} MIN`;
    this.setFill(this.dayInput);
  }

  private setFill(input: HTMLInputElement): void {
    const min = Number(input.min);
    const max = Number(input.max);
    const value = Number(input.value);
    const percent = max > min ? ((value - min) / (max - min)) * 100 : 0;
    input.style.setProperty('--hd-fill', `${clamp(percent, 0, 100)}%`);
  }
}
