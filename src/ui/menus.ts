import type { GameSettings, MenuCallbacks } from '../core/types';

/**
 * Title / pause / settings menus. Stub (swarm task UI) — real version is
 * a fully styled, animated menu system.
 */
export class Menus {
  private root: HTMLElement;
  private settings: GameSettings;

  constructor(root: HTMLElement, private cb: MenuCallbacks, settings: GameSettings) {
    this.root = root;
    this.settings = settings;
  }

  private build(html: string): void {
    this.root.innerHTML = '';
    const wrap = document.createElement('div');
    wrap.className = 'menu-overlay';
    wrap.innerHTML = html;
    this.root.appendChild(wrap);
    this.root.style.pointerEvents = 'auto';

    wrap.addEventListener('click', (e) => {
      const action = (e.target as HTMLElement).closest('button')?.dataset.action;
      if (action === 'new') this.cb.onStartNew();
      if (action === 'continue') this.cb.onContinue();
      if (action === 'resume') this.cb.onResume();
      if (action === 'restart') this.cb.onRestart();
      if (action === 'quit') this.cb.onSaveQuit();
    });
  }

  showTitle(hasSave: boolean): void {
    this.build(`
      <div class="menu-card">
        <div class="menu-kicker">OPEN WORLD DRIVING</div>
        <h1 class="menu-title">HORIZON<span>DRIVE</span></h1>
        <p class="menu-sub">Endless roads. Zero limits.</p>
        <div class="menu-actions">
          ${hasSave ? '<button data-action="continue" class="btn primary">CONTINUE</button>' : ''}
          <button data-action="new" class="btn ${hasSave ? '' : 'primary'}">NEW DRIVE</button>
        </div>
      </div>`);
  }

  showPause(): void {
    this.build(`
      <div class="menu-card">
        <div class="menu-kicker">PAUSED</div>
        <h1 class="menu-title">TAKE A<span>BREATH</span></h1>
        <p class="menu-sub">The road will wait.</p>
        <div class="menu-actions">
          <button data-action="resume" class="btn primary">RESUME</button>
          <button data-action="restart" class="btn">RESTART DRIVE</button>
          <button data-action="quit" class="btn">SAVE &amp; QUIT TO TITLE</button>
        </div>
      </div>`);
  }

  hide(): void {
    this.root.innerHTML = '';
    this.root.style.pointerEvents = 'none';
  }

  isOpen(): boolean {
    return this.root.childElementCount > 0;
  }

  getSettings(): GameSettings {
    return this.settings;
  }
}
