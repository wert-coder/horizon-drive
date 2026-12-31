import type {
  CameraMode,
  GameOverSummary,
  GameSettings,
  LobbyView,
  MenuCallbacks,
  PlayMode,
  SpeedUnits,
} from '../core/types';
import {
  VEHICLES,
  VEHICLE_IDS,
  VEHICLE_PAINTS,
  clampVehicleId,
  specOf,
  type VehicleId,
  type VehicleSpec,
} from '../shared/vehicle-specs';
import { normalizeRoomCode, sanitizeName, type RacerResult } from '../shared/protocol';
import {
  HIGHWAY_DEFAULT_DISTANCE,
  clampHighwayDistance,
  normalizeTrackId,
  type TrackId,
} from '../shared/track';

/**
 * Horizon Drive — title, pause and settings menus.
 *
 * One persistent DOM tree, three views with CSS transitions. Settings live in
 * a local copy and emit a complete `GameSettings` object on every user change;
 * persistence belongs to `main.ts`.
 *
 * QA contract (kept from wave 1/2 and extended):
 *  - `button[data-action]`: new, continue, endless, sprint, time-trial,
 *    garage, multiplayer, resume, restart, quit, save-quit (compatibility
 *    alias), settings, back, close-settings, reset-settings, mp-back,
 *    mp-quick, mp-create, mp-join, mp-copy, mp-laps, mp-ready, mp-start,
 *    mp-rematch, mp-leave, mp-vehicle, mp-paint, leave-cancel,
 *    leave-confirm
 *  - `[data-wasted-root]` / `.hd-wasted.hd-active`: fatal slow-motion GAME OVER
 *    cinematic shown before Game Over (`showWasted` / `hideWasted`), with
 *    `[data-wasted="cause|vehicle|title"]` readouts. Not a menu view and
 *    never focusable / interactive.
 *  - `[data-view="results"]`: W22 multiplayer results overlay, driven by
 *    `showMultiplayerResults` / `hideMultiplayerResults`; reuses
 *    `mp-rematch` (host, scoped to the results view) and `mp-leave`, with
 *    `[data-results="summary|list|empty|note|rematch|rematch-sub"]` hooks.
 *  - `[data-setting]`: quality (native <select> mirror), volume,
 *    steerSensitivity, dayCycleMinutes, fov, cameraShake, cameraMode
 *    (`button[data-camera="chase|far|hood|driver"]`), driverShake, muted,
 *    speedUnits (`button[data-units="kph|mph"]`)
 */

type MenuView =
  | 'title'
  | 'pause'
  | 'leave'
  | 'settings'
  | 'garage'
  | 'multiplayer'
  | 'gameover'
  | 'results';
type RootView = 'title' | 'pause';

const VIEWS: MenuView[] = [
  'title',
  'pause',
  'leave',
  'settings',
  'garage',
  'multiplayer',
  'gameover',
  'results',
];

/** Display-only row normalized from a server `RacerResult`. */
interface StoredResultRow {
  id: string;
  name: string;
  vehicleId: VehicleId;
  position: number;
  timeMs: number;
  bestLapMs: number;
  status: 'finished' | 'abandoned';
}

/** Optional identity overrides for the multiplayer results view. */
export interface MultiplayerResultsOptions {
  /** Local player id (string or numeric); defaults to the lobby view's localId. */
  localId?: string | number | null;
  /** Host flag (enables the REMATCH button); defaults to the lobby host check. */
  host?: boolean;
}

const RUN_MODE_LABELS: Readonly<Record<PlayMode, string>> = {
  free: 'FREE ROAM',
  endless: 'ENDLESS HIGHWAY',
  sprint: 'HORIZON SPRINT',
  'time-trial': 'HORIZON RING TIME TRIAL',
  race: 'HORIZON RING RACE',
};

const GAMEOVER_CAUSES: Readonly<Record<string, string>> = {
  traffic: 'COLLISION WITH TRAFFIC',
  vehicle: 'COLLISION WITH TRAFFIC',
  building: 'COLLISION WITH A BUILDING',
  rock: 'COLLISION WITH A ROCK',
  tree: 'COLLISION WITH A TREE',
  pole: 'COLLISION WITH A POLE',
  guardrail: 'GUARDRAIL IMPACT',
  rail: 'GUARDRAIL IMPACT',
  wall: 'WALL IMPACT',
  bench: 'COLLISION WITH STREET FURNITURE',
  bale: 'COLLISION WITH A HAY BALE',
  animal: 'ANIMAL STRIKE',
  boundary: 'HIT THE WORLD BOUNDARY',
  leak: 'CRITICAL ENGINE LEAK',
  wear: 'ENGINE FAILURE',
  damage: 'CHASSIS FAILURE',
};

function gameOverCauseLabel(cause: string): string {
  const key = typeof cause === 'string' ? cause.toLowerCase() : '';
  const known = GAMEOVER_CAUSES[key];
  if (known) return known;
  if (!key) return 'CHASSIS FAILURE';
  return key.replace(/[_-]+/g, ' ').toUpperCase();
}

function formatRunTime(seconds: number): string {
  const total = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** Race result time from milliseconds: m:ss.mmm (minutes may exceed 59). */
function formatResultMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '\u2014';
  const totalMs = Math.round(ms);
  const millis = totalMs % 1000;
  const totalSec = Math.floor(totalMs / 1000);
  const s = totalSec % 60;
  const m = Math.floor(totalSec / 60);
  return `${m}:${String(s).padStart(2, '0')}.${String(millis).padStart(3, '0')}`;
}

/** Mirrors the defaults in `src/save/save.ts`. */
const DEFAULTS: Readonly<GameSettings> = {
  quality: 'high',
  volume: 0.7,
  muted: false,
  steerSensitivity: 1,
  dayCycleMinutes: 24,
  fov: 62,
  cameraShake: 0.6,
  cameraMode: 'chase',
  driverShake: true,
  speedUnits: 'kph',
};

function speedUnitLabel(units: SpeedUnits | undefined): 'KM/H' | 'MPH' {
  return units === 'mph' ? 'MPH' : 'KM/H';
}

/** Convert a speed in km/h for display under the current units preference. */
function speedValue(kph: number, units: SpeedUnits | undefined): number {
  const value = Number.isFinite(kph) ? Math.max(0, kph) : 0;
  return Math.round(units === 'mph' ? value * 0.621371 : value);
}

const GO_SVG = `
  <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
    <path d="M3.5 8h8.6M8.6 4.4 12.2 8l-3.6 3.6" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>
`;

const MENU_HTML = `
  <section class="hd-wasted" data-wasted-root data-view="wasted" aria-hidden="true">
    <div class="hd-wasted-grade" aria-hidden="true"></div>
    <div class="hd-wasted-bars" aria-hidden="true"><i></i><i></i></div>
    <div class="hd-wasted-vignette" aria-hidden="true"></div>
    <div class="hd-wasted-stack">
      <div class="hd-wasted-kicker"><span class="hd-wasted-kicker-line"></span>RUN TERMINATED<span class="hd-wasted-kicker-line"></span></div>
      <div class="hd-wasted-title" data-wasted="title" data-text="GAME OVER">GAME OVER</div>
      <div class="hd-wasted-rule" aria-hidden="true"></div>
      <div class="hd-wasted-cause" data-wasted="cause">CHASSIS FAILURE</div>
    </div>
    <div class="hd-wasted-foot" aria-hidden="true">
      <span data-wasted="vehicle">HORIZON GT</span><i></i><span>IMPACT FATAL</span>
    </div>
    <div class="hd-wasted-fade" aria-hidden="true"></div>
  </section>
  <div class="hd-menu" role="dialog" aria-modal="true" aria-label="Main menu" aria-hidden="true">
    <section class="hd-view hd-title" data-view="title" aria-label="Main menu">
      <div class="hd-title-scrim" aria-hidden="true"></div>
      <div class="hd-title-bars" aria-hidden="true"><i></i><i></i></div>

      <div class="hd-title-content">
        <div class="hd-title-lockup">
          <div class="hd-kicker hd-reveal" style="--d: 0ms">
            <span class="hd-kicker-line"></span>AMALFI COAST &middot; 6.4 KM
          </div>
          <h1 class="hd-title-brand hd-reveal" style="--d: 70ms">
            <span class="hd-title-brand-main">HORIZON</span>
            <span class="hd-title-brand-alt">DRIVE</span>
          </h1>
          <p class="hd-tagline hd-reveal" style="--d: 130ms">Cliffside switchbacks, tunnels, bridges, and pure speed.</p>
          <div class="hd-title-meta hd-reveal" style="--d: 180ms" aria-hidden="true">
            <span>PROCEDURAL WORLD</span><i></i>
            <span>ENDLESS HIGHWAY</span><i></i>
            <span>HORIZON RING</span>
          </div>
        </div>

        <nav class="hd-actions hd-reveal" style="--d: 240ms" aria-label="Main actions">
          <button type="button" class="hd-btn hd-btn-primary" data-action="continue">
            <span class="hd-btn-index">01</span>
            <span class="hd-btn-body">
              <span class="hd-btn-label">CONTINUE</span>
              <span class="hd-btn-sub">PICK UP WHERE YOU LEFT OFF</span>
            </span>
            <span class="hd-btn-go" aria-hidden="true">${GO_SVG}</span>
          </button>
          <button type="button" class="hd-btn" data-action="new">
            <span class="hd-btn-index">02</span>
            <span class="hd-btn-body">
              <span class="hd-btn-label">NEW DRIVE</span>
              <span class="hd-btn-sub">START A FRESH RUN</span>
            </span>
            <span class="hd-btn-go" aria-hidden="true">${GO_SVG}</span>
          </button>
          <button type="button" class="hd-btn hd-btn-garage" data-action="garage">
            <span class="hd-btn-index">03</span>
            <span class="hd-btn-body">
              <span class="hd-btn-label">GARAGE <span class="hd-btn-tag">4 CARS</span></span>
              <span class="hd-btn-sub">VEHICLES &middot; PAINT &middot; STATS</span>
            </span>
            <span class="hd-btn-go" aria-hidden="true">${GO_SVG}</span>
          </button>
          <button type="button" class="hd-btn hd-btn-endless" data-action="endless">
            <span class="hd-btn-index">04</span>
            <span class="hd-btn-body">
              <span class="hd-btn-label">ENDLESS HIGHWAY <span class="hd-btn-tag">INFINITE</span></span>
              <span class="hd-btn-sub">NO FINISH LINE &middot; INFINITE PROCEDURAL ROAD</span>
            </span>
            <span class="hd-btn-go" aria-hidden="true">${GO_SVG}</span>
          </button>
          <button type="button" class="hd-btn hd-btn-sprint" data-action="sprint">
            <span class="hd-btn-index">05</span>
            <span class="hd-btn-body">
              <span class="hd-btn-label">HORIZON SPRINT <span class="hd-btn-tag">TIMED RUN</span></span>
              <span class="hd-btn-sub">10 GATES &middot; HIGHWAY LOOP</span>
            </span>
            <span class="hd-btn-go" aria-hidden="true">${GO_SVG}</span>
          </button>
          <button type="button" class="hd-btn hd-btn-trial" data-action="time-trial">
            <span class="hd-btn-index">06</span>
            <span class="hd-btn-body">
              <span class="hd-btn-label">TIME TRIAL <span class="hd-btn-tag">3 LAPS</span></span>
              <span class="hd-btn-sub">HORIZON RING &middot; CLOSED CIRCUIT</span>
            </span>
            <span class="hd-btn-go" aria-hidden="true">${GO_SVG}</span>
          </button>
          <button type="button" class="hd-btn hd-btn-mp" data-action="multiplayer">
            <span class="hd-btn-index">07</span>
            <span class="hd-btn-body">
              <span class="hd-btn-label">MULTIPLAYER RACE <span class="hd-btn-tag">LIVE</span></span>
              <span class="hd-btn-sub">QUICK RACE &middot; PRIVATE ROOM &middot; UP TO 8</span>
            </span>
            <span class="hd-btn-go" aria-hidden="true">${GO_SVG}</span>
          </button>
          <button type="button" class="hd-btn hd-btn-ghost" data-action="settings">
            <span class="hd-btn-index">08</span>
            <span class="hd-btn-body">
              <span class="hd-btn-label">SETTINGS</span>
              <span class="hd-btn-sub">DISPLAY &middot; AUDIO &middot; HANDLING</span>
            </span>
            <span class="hd-btn-go" aria-hidden="true">${GO_SVG}</span>
          </button>
        </nav>

        <div class="hd-legend hd-legend-desktop hd-reveal" style="--d: 320ms" aria-label="Controls">
          <span class="hd-legend-item"><kbd>WASD</kbd>DRIVE</span>
          <span class="hd-legend-item"><kbd>X</kbd>DRIFT</span>
          <span class="hd-legend-item"><kbd>SHIFT</kbd>BOOST</span>
          <span class="hd-legend-item"><kbd>SPACE</kbd>HORN</span>
          <span class="hd-legend-item"><kbd>C</kbd>CAMERA</span>
          <span class="hd-legend-item"><kbd>T</kbd>SPRINT</span>
          <span class="hd-legend-item"><kbd>M</kbd>MAP</span>
          <span class="hd-legend-item"><kbd>ESC</kbd>PAUSE</span>
        </div>
        <div class="hd-legend hd-legend-touch" aria-label="Touch controls">
          <span class="hd-legend-item"><kbd>&#9664; &#9654;</kbd>STEER</span>
          <span class="hd-legend-item"><kbd>GAS</kbd>THROTTLE</span>
          <span class="hd-legend-item"><kbd>BRAKE</kbd>SLOW</span>
          <span class="hd-legend-item"><kbd>DRIFT</kbd>HANDBRAKE</span>
          <span class="hd-legend-item"><kbd>BOOST</kbd>NITRO</span>
          <span class="hd-legend-item"><kbd>HORN</kbd>SOUND HORN</span>
        </div>
      </div>

      <div class="hd-title-footer" aria-hidden="true">
        <span class="hd-title-foot-left"><i class="hd-live-dot"></i>AUTOSAVE ACTIVE</span>
        <span class="hd-title-foot-right">V0.9 &middot; AMALFI COAST</span>
      </div>
    </section>

    <section class="hd-view hd-pause" data-view="pause" aria-label="Pause menu">
      <div class="hd-scrim hd-pause-scrim" aria-hidden="true"></div>
      <div class="hd-pause-wrap">
        <div class="hd-pause-card">
          <div class="hd-pause-main">
            <div class="hd-pause-glyph" aria-hidden="true"><i></i><i></i></div>
            <div class="hd-kicker"><span class="hd-kicker-line"></span>THE ROAD WILL WAIT</div>
            <h2 class="hd-pause-title">PAUSED</h2>
            <p class="hd-pause-sub">Catch your breath. Your run is saved automatically.</p>

            <div class="hd-cheats hd-cheats-desktop" aria-label="Controls">
              <span class="hd-cheats-title">CONTROLS</span>
              <div class="hd-cheats-grid">
                <span><kbd>WASD</kbd>DRIVE</span>
                <span><kbd>X</kbd>DRIFT</span>
                <span><kbd>SHIFT</kbd>BOOST</span>
                <span><kbd>SPACE</kbd>HORN</span>
                <span><kbd>C</kbd>CAMERA</span>
                <span><kbd>T</kbd>SPRINT</span>
                <span><kbd>R</kbd>RESET</span>
                <span><kbd>M</kbd>MAP</span>
                <span><kbd>N</kbd>MUTE</span>
                <span><kbd>ESC</kbd>RESUME</span>
              </div>
            </div>
            <div class="hd-cheats hd-cheats-touch" aria-label="Touch controls">
              <span class="hd-cheats-title">TOUCH CONTROLS</span>
              <div class="hd-cheats-grid">
                <span><kbd>&#9664; &#9654;</kbd>STEER</span>
                <span><kbd>GAS</kbd>THROTTLE</span>
                <span><kbd>BRAKE</kbd>SLOW</span>
                <span><kbd>DRIFT</kbd>HANDBRAKE</span>
                <span><kbd>BOOST</kbd>NITRO</span>
                <span><kbd>HORN</kbd>SOUND HORN</span>
              </div>
            </div>
          </div>

          <div class="hd-pause-side">
            <div class="hd-actions hd-actions-compact">
              <button type="button" class="hd-btn hd-btn-primary" data-action="resume">
                <span class="hd-btn-body">
                  <span class="hd-btn-label">RESUME</span>
                  <span class="hd-btn-sub">BACK TO THE ROAD</span>
                </span>
                <span class="hd-btn-go" aria-hidden="true">${GO_SVG}</span>
              </button>
              <button type="button" class="hd-btn" data-action="map">
                <span class="hd-btn-body">
                  <span class="hd-btn-label">MAP</span>
                  <span class="hd-btn-sub">AMALFI COAST &middot; FAST TRAVEL</span>
                </span>
                <span class="hd-btn-go" aria-hidden="true">${GO_SVG}</span>
              </button>
              <button type="button" class="hd-btn hd-btn-endless" data-action="endless">
                <span class="hd-btn-body">
                  <span class="hd-btn-label">ENDLESS HIGHWAY</span>
                  <span class="hd-btn-sub">NO FINISH LINE &middot; INFINITE ROAD</span>
                </span>
                <span class="hd-btn-go" aria-hidden="true">${GO_SVG}</span>
              </button>
              <button type="button" class="hd-btn hd-btn-sprint" data-action="sprint">
                <span class="hd-btn-body">
                  <span class="hd-btn-label">HORIZON SPRINT</span>
                  <span class="hd-btn-sub">10 GATES &middot; TIMED RUN</span>
                </span>
                <span class="hd-btn-go" aria-hidden="true">${GO_SVG}</span>
              </button>
              <button type="button" class="hd-btn hd-btn-trial" data-action="time-trial">
                <span class="hd-btn-body">
                  <span class="hd-btn-label">TIME TRIAL</span>
                  <span class="hd-btn-sub">HORIZON RING &middot; 3 LAPS</span>
                </span>
                <span class="hd-btn-go" aria-hidden="true">${GO_SVG}</span>
              </button>
              <button type="button" class="hd-btn" data-action="restart">
                <span class="hd-btn-body">
                  <span class="hd-btn-label">RESTART DRIVE</span>
                  <span class="hd-btn-sub" data-pause="restart-sub">RESET TO THE COAST ROAD</span>
                </span>
                <span class="hd-btn-go" aria-hidden="true">${GO_SVG}</span>
              </button>
              <button type="button" class="hd-btn hd-btn-garage" data-action="garage">
                <span class="hd-btn-body">
                  <span class="hd-btn-label">GARAGE</span>
                  <span class="hd-btn-sub">VEHICLE &middot; PAINT &middot; NEXT RUN</span>
                </span>
                <span class="hd-btn-go" aria-hidden="true">${GO_SVG}</span>
              </button>
              <button type="button" class="hd-btn" data-action="settings">
                <span class="hd-btn-body">
                  <span class="hd-btn-label">SETTINGS</span>
                  <span class="hd-btn-sub">DISPLAY &middot; AUDIO &middot; HANDLING</span>
                </span>
                <span class="hd-btn-go" aria-hidden="true">${GO_SVG}</span>
              </button>
              <button type="button" class="hd-btn hd-btn-ghost" data-action="quit">
                <span class="hd-btn-body">
                  <span class="hd-btn-label">SAVE &amp; QUIT TO TITLE</span>
                  <span class="hd-btn-sub">RETURN TO THE MAIN MENU</span>
                </span>
                <span class="hd-btn-go" aria-hidden="true">${GO_SVG}</span>
              </button>
            </div>
            <div class="hd-pause-foot"><kbd>ESC</kbd> TO RESUME</div>
          </div>

          <!-- Compatibility alias for QA/automation that targets save-quit. -->
          <button type="button" class="hd-quit-alias" data-action="save-quit" tabindex="-1" aria-hidden="true"></button>
        </div>
      </div>
    </section>

    <section class="hd-view hd-pause hd-leave" data-view="leave" aria-label="Leave race">
      <div class="hd-scrim hd-pause-scrim" aria-hidden="true"></div>
      <div class="hd-pause-wrap">
        <div class="hd-pause-card hd-leave-card">
          <div class="hd-pause-main">
            <div class="hd-kicker"><span class="hd-kicker-line"></span>HORIZON RING &middot; MULTIPLAYER RACE</div>
            <h2 class="hd-pause-title">LEAVE RACE?</h2>
            <p class="hd-pause-sub">The race keeps running while this is open. Leaving forfeits your grid slot and returns to the title.</p>
            <div class="hd-cheats hd-cheats-desktop" aria-label="Multiplayer rules">
              <span class="hd-cheats-title">MULTIPLAYER</span>
              <div class="hd-cheats-grid">
                <span><kbd>ESC</kbd>KEEP RACING</span>
                <span><kbd>ENTER</kbd>NO PAUSE IN RACE</span>
                <span><kbd>LEAVE</kbd>FORFEIT GRID SLOT</span>
                <span><kbd>ROOM</kbd>RACE CONTINUES FOR OTHERS</span>
              </div>
            </div>
          </div>
          <div class="hd-pause-side">
            <div class="hd-actions hd-actions-compact">
              <button type="button" class="hd-btn hd-btn-primary" data-action="leave-cancel">
                <span class="hd-btn-body">
                  <span class="hd-btn-label">KEEP RACING</span>
                  <span class="hd-btn-sub">BACK TO THE CIRCUIT</span>
                </span>
                <span class="hd-btn-go" aria-hidden="true">${GO_SVG}</span>
              </button>
              <button type="button" class="hd-btn hd-btn-ghost" data-action="leave-confirm">
                <span class="hd-btn-body">
                  <span class="hd-btn-label">LEAVE RACE</span>
                  <span class="hd-btn-sub">FORFEIT &middot; RETURN TO TITLE</span>
                </span>
                <span class="hd-btn-go" aria-hidden="true">${GO_SVG}</span>
              </button>
            </div>
            <div class="hd-pause-foot"><kbd>ESC</kbd> TO KEEP RACING</div>
          </div>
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
              <div class="hd-kicker">SYSTEM</div>
              <h2>SETTINGS</h2>
            </div>
            <button type="button" class="hd-close" data-action="close-settings" aria-label="Close settings">
              <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                <path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>
              </svg>
            </button>
          </header>

          <div class="hd-settings-body">
            <section class="hd-setting-group" aria-labelledby="hd-group-display">
              <header class="hd-group-head">
                <span class="hd-group-index">01</span>
                <h3 id="hd-group-display">DISPLAY &amp; GRAPHICS</h3>
                <span class="hd-group-line"></span>
              </header>

              <div class="hd-setting">
                <div class="hd-setting-info">
                  <span class="hd-setting-name">GRAPHICS QUALITY</span>
                  <span class="hd-setting-desc">Bloom and render resolution. Low favours framerate.</span>
                </div>
                <div class="hd-setting-control">
                  <div class="hd-seg" role="group" aria-label="Graphics quality">
                    <button type="button" class="hd-seg-btn" data-quality="low" aria-pressed="false">LOW</button>
                    <button type="button" class="hd-seg-btn" data-quality="high" aria-pressed="true">HIGH</button>
                  </div>
                  <select class="hd-quality-native" data-setting="quality" tabindex="-1" aria-hidden="true">
                    <option value="low">LOW</option>
                    <option value="high">HIGH</option>
                  </select>
                </div>
              </div>

              <div class="hd-setting">
                <div class="hd-setting-info">
                  <span class="hd-setting-name">FIELD OF VIEW</span>
                  <span class="hd-setting-desc">Camera lens width. Wider shows more road and scenery.</span>
                </div>
                <div class="hd-setting-control">
                  <div class="hd-slider">
                    <input class="hd-range" id="hd-fov" data-setting="fov" type="range" min="50" max="85" step="1" value="62" aria-label="Field of view in degrees">
                    <output class="hd-value" id="hd-fov-value" for="hd-fov">62&deg;</output>
                  </div>
                </div>
              </div>

              <div class="hd-setting">
                <div class="hd-setting-info">
                  <span class="hd-setting-name">SPEED UNITS</span>
                  <span class="hd-setting-desc">Speedometer, map and garage figures. U toggles live.</span>
                </div>
                <div class="hd-setting-control">
                  <div class="hd-seg hd-seg-units" data-setting="speedUnits" role="group" aria-label="Speed units">
                    <button type="button" class="hd-seg-btn" data-units="kph" aria-pressed="true">KM/H</button>
                    <button type="button" class="hd-seg-btn" data-units="mph" aria-pressed="false">MPH</button>
                  </div>
                </div>
              </div>
            </section>

            <section class="hd-setting-group" aria-labelledby="hd-group-audio">
              <header class="hd-group-head">
                <span class="hd-group-index">02</span>
                <h3 id="hd-group-audio">AUDIO</h3>
                <span class="hd-group-line"></span>
              </header>

              <div class="hd-setting">
                <div class="hd-setting-info">
                  <span class="hd-setting-name">MASTER VOLUME</span>
                  <span class="hd-setting-desc">Engine, tires, wind and interface.</span>
                </div>
                <div class="hd-setting-control">
                  <div class="hd-slider">
                    <input class="hd-range" id="hd-volume" data-setting="volume" type="range" min="0" max="100" step="1" value="70" aria-label="Master volume">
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
                    <input class="hd-switch-input" id="hd-mute" data-setting="muted" type="checkbox" aria-label="Mute all audio">
                    <span class="hd-switch-track" aria-hidden="true"></span>
                  </label>
                </div>
              </div>
            </section>

            <section class="hd-setting-group" aria-labelledby="hd-group-handling">
              <header class="hd-group-head">
                <span class="hd-group-index">03</span>
                <h3 id="hd-group-handling">HANDLING &amp; CAMERA</h3>
                <span class="hd-group-line"></span>
              </header>

              <div class="hd-setting">
                <div class="hd-setting-info">
                  <span class="hd-setting-name">STEERING SENSITIVITY</span>
                  <span class="hd-setting-desc">How quickly the wheel answers your input.</span>
                </div>
                <div class="hd-setting-control">
                  <div class="hd-slider">
                    <input class="hd-range" id="hd-sensitivity" data-setting="steerSensitivity" type="range" min="0.5" max="1.5" step="0.05" value="1" aria-label="Steering sensitivity">
                    <output class="hd-value" id="hd-sensitivity-value" for="hd-sensitivity">1.00&times;</output>
                  </div>
                </div>
              </div>

              <div class="hd-setting">
                <div class="hd-setting-info">
                  <span class="hd-setting-name">CAMERA SHAKE</span>
                  <span class="hd-setting-desc">Impact and speed shake. Zero is perfectly stable.</span>
                </div>
                <div class="hd-setting-control">
                  <div class="hd-slider">
                    <input class="hd-range" id="hd-shake" data-setting="cameraShake" type="range" min="0" max="1" step="0.05" value="0.6" aria-label="Camera shake">
                    <output class="hd-value" id="hd-shake-value" for="hd-shake">60%</output>
                  </div>
                </div>
              </div>

              <div class="hd-setting">
                <div class="hd-setting-info">
                  <span class="hd-setting-name">CAMERA VIEW</span>
                  <span class="hd-setting-desc">Chase, far, hood or driver eye. C cycles live.</span>
                </div>
                <div class="hd-setting-control">
                  <div class="hd-seg hd-seg-camera" data-setting="cameraMode" role="group" aria-label="Camera view">
                    <button type="button" class="hd-seg-btn" data-camera="chase" aria-pressed="true">CHASE</button>
                    <button type="button" class="hd-seg-btn" data-camera="far" aria-pressed="false">FAR</button>
                    <button type="button" class="hd-seg-btn" data-camera="hood" aria-pressed="false">HOOD</button>
                    <button type="button" class="hd-seg-btn" data-camera="driver" aria-pressed="false">DRIVER</button>
                  </div>
                </div>
              </div>

              <div class="hd-setting">
                <div class="hd-setting-info">
                  <span class="hd-setting-name">FIRST-PERSON SHAKE</span>
                  <span class="hd-setting-desc">Head vibration and impact kicks in driver view.</span>
                </div>
                <div class="hd-setting-control">
                  <span class="hd-value hd-driver-shake-value">ON</span>
                  <label class="hd-switch">
                    <input class="hd-switch-input" id="hd-driver-shake" data-setting="driverShake" type="checkbox" aria-label="First-person shake" checked>
                    <span class="hd-switch-track" aria-hidden="true"></span>
                  </label>
                </div>
              </div>
            </section>

            <section class="hd-setting-group" aria-labelledby="hd-group-world">
              <header class="hd-group-head">
                <span class="hd-group-index">04</span>
                <h3 id="hd-group-world">WORLD</h3>
                <span class="hd-group-line"></span>
              </header>

              <div class="hd-setting">
                <div class="hd-setting-info">
                  <span class="hd-setting-name">DAY LENGTH</span>
                  <span class="hd-setting-desc">Real minutes per in-game day. Zero freezes time.</span>
                </div>
                <div class="hd-setting-control">
                  <div class="hd-slider">
                    <input class="hd-range" id="hd-day" data-setting="dayCycleMinutes" type="range" min="0" max="60" step="1" value="24" aria-label="Day length in minutes, zero freezes time">
                    <output class="hd-value" id="hd-day-value" for="hd-day">24 MIN</output>
                  </div>
                </div>
              </div>
            </section>
          </div>

          <footer class="hd-settings-foot">
            <span class="hd-settings-note">CHANGES APPLY IMMEDIATELY &middot; SAVED AUTOMATICALLY</span>
            <button type="button" class="hd-reset" data-action="reset-settings">RESET TO DEFAULTS</button>
          </footer>
        </div>
      </div>
    </section>

    <section class="hd-view hd-garage" data-view="garage" aria-label="Garage">
      <div class="hd-scrim hd-garage-scrim" aria-hidden="true"></div>
      <div class="hd-garage-wrap">
        <div class="hd-garage-stage" aria-hidden="true">
          <span class="hd-garage-stage-tag">DRAG TO ORBIT &middot; SCROLL TO ZOOM</span>
          <span class="hd-garage-stage-frame"></span>
        </div>
        <div class="hd-garage-card">
          <header class="hd-garage-head">
            <button type="button" class="hd-back" data-action="garage-back" aria-label="Back to previous menu">
              <span class="hd-back-icon" aria-hidden="true"></span>BACK
            </button>
            <div class="hd-garage-title">
              <div class="hd-kicker">FOUR CARS &middot; ONE ROAD</div>
              <h2>GARAGE</h2>
            </div>
            <div class="hd-garage-current">
              <span class="hd-garage-current-name" data-garage="name">HORIZON GT</span>
              <span class="hd-garage-current-meta" data-garage="meta">SPORTS COUPE</span>
            </div>
          </header>
          <div class="hd-garage-body">
            <div class="hd-garage-cards" role="listbox" aria-label="Select vehicle"></div>
            <div class="hd-garage-detail">
              <div class="hd-garage-stats" data-garage="stats"></div>
              <p class="hd-garage-desc" data-garage="desc"></p>
              <div class="hd-garage-paints">
                <span class="hd-garage-paints-label">PAINT</span>
                <div class="hd-garage-swatches" role="radiogroup" aria-label="Paint colour"></div>
              </div>
              <p class="hd-garage-note" data-garage="note"></p>
            </div>
          </div>
          <footer class="hd-garage-foot">
            <span class="hd-garage-hint">CHANGES APPLY IMMEDIATELY &middot; SAVED AUTOMATICALLY</span>
            <button type="button" class="hd-reset hd-garage-done" data-action="garage-back">SELECT</button>
          </footer>
        </div>
      </div>
    </section>

    <section class="hd-view hd-multiplayer" data-view="multiplayer" aria-label="Multiplayer race">
      <div class="hd-scrim hd-mp-scrim" aria-hidden="true"></div>
      <div class="hd-mp-wrap">
        <div class="hd-mp-card">
          <header class="hd-mp-head">
            <button type="button" class="hd-back" data-action="mp-back" aria-label="Back">
              <span class="hd-back-icon" aria-hidden="true"></span>BACK
            </button>
            <div class="hd-mp-title">
              <div class="hd-kicker">LIVE RACE &middot; UP TO 8 DRIVERS</div>
              <h2>MULTIPLAYER</h2>
            </div>
            <div class="hd-mp-conn" data-mp="conn" data-state="offline">OFFLINE</div>
          </header>
          <div class="hd-mp-body">
            <section class="hd-mp-pane hd-mp-driver" aria-label="Driver setup">
              <div class="hd-mp-step">
                <span class="hd-mp-step-num">1</span>
                <span class="hd-mp-step-title">YOUR DRIVER</span>
                <span class="hd-mp-step-hint">NAME &middot; CAR &middot; PAINT</span>
              </div>
              <div class="hd-mp-field">
                <label class="hd-mp-label" for="hd-mp-name">DRIVER NAME</label>
                <input class="hd-mp-input" id="hd-mp-name" data-mp="name" type="text" maxlength="14" placeholder="RACER" autocomplete="off" spellcheck="false" aria-label="Driver name">
              </div>
              <div class="hd-mp-field">
                <span class="hd-mp-label">VEHICLE</span>
                <div class="hd-mp-cars" role="listbox" aria-label="Vehicle"></div>
              </div>
              <div class="hd-mp-field">
                <span class="hd-mp-label">PAINT</span>
                <div class="hd-mp-swatches" role="radiogroup" aria-label="Paint colour"></div>
              </div>
            </section>
            <section class="hd-mp-pane hd-mp-room" aria-label="Room">
              <div class="hd-mp-setup" data-mp="setup-actions">
                <div class="hd-mp-step">
                  <span class="hd-mp-step-num">2</span>
                  <span class="hd-mp-step-title">HOW DO YOU WANT TO RACE?</span>
                </div>
                <button type="button" class="hd-btn hd-btn-primary hd-mp-btn hd-mp-quick" data-action="mp-quick">
                  <span class="hd-btn-body">
                    <span class="hd-btn-label">QUICK RACE</span>
                    <span class="hd-btn-sub">AUTO-MATCH &middot; JUMP INTO AN OPEN ROOM</span>
                  </span>
                  <span class="hd-btn-go" aria-hidden="true">${GO_SVG}</span>
                </button>
                <div class="hd-mp-join-box">
                  <div class="hd-mp-join-head">
                    <label class="hd-mp-label" for="hd-mp-code">HAVE A ROOM CODE?</label>
                    <span class="hd-mp-join-hint">ASK THE HOST FOR THEIR 5-CHARACTER CODE</span>
                  </div>
                  <div class="hd-mp-join-row">
                    <input class="hd-mp-input hd-mp-code" id="hd-mp-code" data-mp="code" type="text" maxlength="5" placeholder="CODE" autocomplete="off" spellcheck="false" autocapitalize="characters" aria-label="Room code">
                    <button type="button" class="hd-btn hd-mp-btn" data-action="mp-join">
                      <span class="hd-btn-body">
                        <span class="hd-btn-label">JOIN ROOM</span>
                        <span class="hd-btn-sub">ENTER 5-CHAR CODE</span>
                      </span>
                      <span class="hd-btn-go" aria-hidden="true">${GO_SVG}</span>
                    </button>
                  </div>
                </div>
                <div class="hd-mp-or" aria-hidden="true"><span>OR HOST YOUR OWN ROOM</span></div>
                <button type="button" class="hd-btn hd-btn-mp hd-mp-btn" data-action="mp-create">
                  <span class="hd-btn-body">
                    <span class="hd-btn-label">CREATE ROOM</span>
                    <span class="hd-btn-sub">PICK TRACK &amp; LAPS &middot; SHARE YOUR CODE</span>
                  </span>
                  <span class="hd-btn-go" aria-hidden="true">${GO_SVG}</span>
                </button>
                <p class="hd-mp-note" data-mp="setup-note">HORIZON RING 2&ndash;5 LAPS &middot; ENDLESS HIGHWAY 3 OR 5 KM SPRINT &middot; NO PAUSE IN MULTIPLAYER</p>
              </div>
              <div class="hd-mp-lobby" data-mp="lobby" hidden>
                <div class="hd-mp-roombar">
                  <div class="hd-mp-code-wrap">
                    <span class="hd-mp-label">ROOM CODE</span>
                    <b class="hd-mp-room-code" data-mp="room" tabindex="-1">-----</b>
                  </div>
                  <button type="button" class="hd-mp-copy" data-action="mp-copy" aria-label="Copy room code">COPY</button>
                  <span class="hd-mp-count" data-mp="count">1/8</span>
                </div>
                <div class="hd-mp-roster" data-mp="roster" role="list" aria-label="Room roster"></div>
                <div class="hd-mp-config" data-mp="config">
                  <div class="hd-mp-config-row hd-mp-track-row">
                    <span class="hd-mp-label">TRACK</span>
                    <div class="hd-mp-track" data-mp="track" role="group" aria-label="Race track">
                      <button type="button" data-action="mp-track" data-track="ring">
                        <b>HORIZON RING</b><i>CIRCUIT &middot; 2&ndash;5 LAPS</i>
                      </button>
                      <button type="button" data-action="mp-track" data-track="highway">
                        <b>ENDLESS HIGHWAY</b><i>SPRINT &middot; 3 OR 5 KM</i>
                      </button>
                    </div>
                  </div>
                  <div class="hd-mp-config-row hd-mp-laps-row" data-mp="laps-row">
                    <span class="hd-mp-label">LAPS</span>
                    <div class="hd-mp-laps" data-mp="laps" role="group" aria-label="Race laps">
                      <button type="button" data-action="mp-laps" data-laps="2">2</button>
                      <button type="button" data-action="mp-laps" data-laps="3">3</button>
                      <button type="button" data-action="mp-laps" data-laps="4">4</button>
                      <button type="button" data-action="mp-laps" data-laps="5">5</button>
                    </div>
                    <span class="hd-mp-laps-note" data-mp="laps-note">HOST SETS LAPS</span>
                  </div>
                  <div class="hd-mp-config-row hd-mp-distance-row" data-mp="distance-row" hidden>
                    <span class="hd-mp-label">DISTANCE</span>
                    <div class="hd-mp-laps hd-mp-distance" data-mp="distance" role="group" aria-label="Sprint distance">
                      <button type="button" data-action="mp-distance" data-distance="3000">3 KM</button>
                      <button type="button" data-action="mp-distance" data-distance="5000">5 KM</button>
                    </div>
                    <span class="hd-mp-laps-note" data-mp="distance-note">HOST SETS DISTANCE</span>
                  </div>
                </div>
                <div class="hd-mp-status" data-mp="status" role="status">WAITING IN LOBBY</div>
              </div>
              <div class="hd-mp-error" data-mp="error" role="status" aria-live="polite" hidden></div>
              <div class="hd-mp-cta" data-mp="lobby-actions" hidden>
                <button type="button" class="hd-btn hd-btn-primary hd-mp-btn" data-action="mp-ready">
                  <span class="hd-btn-body">
                    <span class="hd-btn-label" data-mp="ready-label">READY</span>
                    <span class="hd-btn-sub" data-mp="ready-sub">LOCK IN YOUR GRID SLOT</span>
                  </span>
                  <span class="hd-btn-go" aria-hidden="true">${GO_SVG}</span>
                </button>
                <button type="button" class="hd-btn hd-btn-mp hd-mp-btn" data-action="mp-start" data-mp="start" hidden>
                  <span class="hd-btn-body">
                    <span class="hd-btn-label">START RACE</span>
                    <span class="hd-btn-sub" data-mp="start-sub">LAUNCH COUNTDOWN &middot; 3 LAPS</span>
                  </span>
                  <span class="hd-btn-go" aria-hidden="true">${GO_SVG}</span>
                </button>
                <button type="button" class="hd-btn hd-btn-mp hd-mp-btn" data-action="mp-rematch" data-mp="rematch" hidden>
                  <span class="hd-btn-body">
                    <span class="hd-btn-label">RETURN TO LOBBY</span>
                    <span class="hd-btn-sub">SET UP A REMATCH</span>
                  </span>
                  <span class="hd-btn-go" aria-hidden="true">${GO_SVG}</span>
                </button>
                <button type="button" class="hd-btn hd-btn-ghost hd-mp-btn" data-action="mp-leave">
                  <span class="hd-btn-body">
                    <span class="hd-btn-label">LEAVE ROOM</span>
                    <span class="hd-btn-sub">DISCONNECT &middot; BACK TO TITLE</span>
                  </span>
                  <span class="hd-btn-go" aria-hidden="true">${GO_SVG}</span>
                </button>
              </div>
            </section>
          </div>
          <footer class="hd-mp-foot">
            <span class="hd-mp-hint">NO PAUSE IN MULTIPLAYER &middot; <kbd>ESC</kbd> CLOSE / LEAVE</span>
            <span class="hd-mp-foot-code">V0.9 &middot; HORIZON RING + ENDLESS HIGHWAY</span>
          </footer>
        </div>
      </div>
    </section>

    <section class="hd-view hd-gameover" data-view="gameover" aria-label="Game over">
      <div class="hd-scrim hd-gameover-scrim" aria-hidden="true"></div>
      <div class="hd-gameover-wrap">
        <div class="hd-gameover-card">
          <div class="hd-gameover-head">
            <div class="hd-kicker"><span class="hd-kicker-line"></span>RUN TERMINATED</div>
            <h2 class="hd-gameover-title">GAME OVER</h2>
            <p class="hd-gameover-cause" data-go="cause">CHASSIS FAILURE</p>
          </div>
          <div class="hd-gameover-vehicle">
            <span class="hd-gameover-vehicle-label">VEHICLE</span>
            <span class="hd-gameover-vehicle-name" data-go="vehicle">HORIZON GT</span>
            <span class="hd-gameover-mode" data-go="run-mode">FREE ROAM</span>
          </div>
          <div class="hd-gameover-stats">
            <div class="hd-gameover-stat">
              <span class="hd-gameover-stat-label">DISTANCE</span>
              <span class="hd-gameover-stat-value" data-go="distance">0.00 KM</span>
            </div>
            <div class="hd-gameover-stat">
              <span class="hd-gameover-stat-label">TOP SPEED</span>
              <span class="hd-gameover-stat-value" data-go="topSpeed">0 KM/H</span>
            </div>
            <div class="hd-gameover-stat">
              <span class="hd-gameover-stat-label">RUN TIME</span>
              <span class="hd-gameover-stat-value" data-go="time">00:00</span>
            </div>
            <div class="hd-gameover-stat">
              <span class="hd-gameover-stat-label">DRIFT SCORE</span>
              <span class="hd-gameover-stat-value" data-go="drift">0</span>
            </div>
          </div>
          <div class="hd-actions hd-actions-compact hd-gameover-actions">
            <button type="button" class="hd-btn hd-btn-primary" data-action="gameover-restart">
              <span class="hd-btn-body">
                <span class="hd-btn-label">RESTART</span>
                <span class="hd-btn-sub" data-go="restart-sub">FRESH CAR &middot; FULL INTEGRITY</span>
              </span>
              <span class="hd-btn-go" aria-hidden="true">${GO_SVG}</span>
            </button>
            <button type="button" class="hd-btn" data-action="gameover-title">
              <span class="hd-btn-body">
                <span class="hd-btn-label">TITLE</span>
                <span class="hd-btn-sub">RETURN TO THE MAIN MENU</span>
              </span>
              <span class="hd-btn-go" aria-hidden="true">${GO_SVG}</span>
            </button>
          </div>
          <div class="hd-gameover-foot">RESTART STARTS A FRESH RUN WITH FULL HEALTH</div>
        </div>
      </div>
    </section>

    <section class="hd-view hd-results" data-view="results" aria-label="Race results">
      <div class="hd-scrim hd-results-scrim" aria-hidden="true"></div>
      <div class="hd-results-wrap">
        <div class="hd-results-card" role="document">
          <header class="hd-results-head">
            <div class="hd-results-title">
              <div class="hd-kicker"><span class="hd-kicker-line"></span><span data-results="kicker">HORIZON RING &middot; MULTIPLAYER</span></div>
              <h2>RACE RESULTS</h2>
            </div>
            <div class="hd-results-summary" data-results="summary">FINAL CLASSIFICATION</div>
          </header>
          <div class="hd-results-scroll">
            <div class="hd-results-table">
              <div class="hd-results-headrow" aria-hidden="true">
                <span>POS</span>
                <span>DRIVER</span>
                <span>TIME</span>
                <span>BEST LAP</span>
                <span>STATUS</span>
              </div>
              <ol class="hd-results-list" data-results="list" aria-label="Final standings"></ol>
              <p class="hd-results-empty" data-results="empty">WAITING FOR FINAL RESULTS</p>
            </div>
          </div>
          <div class="hd-results-note" data-results="note" role="status" aria-live="polite"></div>
          <div class="hd-results-actions">
            <button type="button" class="hd-btn hd-btn-primary hd-results-btn" data-action="mp-rematch" data-results="rematch">
              <span class="hd-btn-body">
                <span class="hd-btn-label">REMATCH</span>
                <span class="hd-btn-sub" data-results="rematch-sub">HOST &middot; BACK TO LOBBY</span>
              </span>
              <span class="hd-btn-go" aria-hidden="true">${GO_SVG}</span>
            </button>
            <button type="button" class="hd-btn hd-btn-ghost hd-results-btn" data-action="mp-leave">
              <span class="hd-btn-body">
                <span class="hd-btn-label">LEAVE ROOM</span>
                <span class="hd-btn-sub">DISCONNECT &middot; BACK TO TITLE</span>
              </span>
              <span class="hd-btn-go" aria-hidden="true">${GO_SVG}</span>
            </button>
          </div>
          <footer class="hd-results-foot">
            <span class="hd-mp-foot-code">V0.9 &middot; HORIZON RING + ENDLESS HIGHWAY</span>
          </footer>
        </div>
      </div>
    </section>
  </div>
`;

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

/** Never trust an external settings object: fill gaps and clamp every field. */
function normalizeSettings(input: Partial<GameSettings> | null | undefined): GameSettings {
  const source = input ?? {};
  const num = (value: unknown, fallback: number, min: number, max: number): number =>
    typeof value === 'number' && Number.isFinite(value) ? clamp(value, min, max) : fallback;
  return {
    quality: source.quality === 'low' ? 'low' : 'high',
    volume: num(source.volume, DEFAULTS.volume, 0, 1),
    muted: source.muted === true,
    steerSensitivity: num(
      source.steerSensitivity,
      DEFAULTS.steerSensitivity,
      0.5,
      1.5,
    ),
    dayCycleMinutes: Math.round(
      num(source.dayCycleMinutes, DEFAULTS.dayCycleMinutes, 0, 60),
    ),
    fov: Math.round(num(source.fov, DEFAULTS.fov, 50, 85)),
    cameraShake: num(source.cameraShake, DEFAULTS.cameraShake, 0, 1),
    cameraMode:
      source.cameraMode === 'far' ||
      source.cameraMode === 'hood' ||
      source.cameraMode === 'driver'
        ? source.cameraMode
        : 'chase',
    driverShake: source.driverShake !== false,
    speedUnits: source.speedUnits === 'mph' ? 'mph' : 'kph',
  };
}

export class Menus {
  private external: GameSettings;
  private settings: GameSettings;
  private readonly overlay: HTMLElement;
  private readonly wastedEl: HTMLElement;
  private readonly wastedCauseEl: HTMLElement;
  private readonly wastedVehicleEl: HTMLElement;
  private readonly views: Record<MenuView, HTMLElement>;
  private readonly titleActionButtons: HTMLButtonElement[];
  private readonly continueBtn: HTMLButtonElement;
  private readonly newBtn: HTMLButtonElement;
  private readonly pauseEndlessBtn: HTMLButtonElement;
  private readonly pauseSprintBtn: HTMLButtonElement;
  private readonly pauseTimeTrialBtn: HTMLButtonElement;
  private readonly pauseMapBtn: HTMLButtonElement;
  private readonly pauseRestartSub: HTMLElement;
  private readonly goRestartSub: HTMLElement;
  private readonly goRunModeEl: HTMLElement;
  private readonly qualityButtons: HTMLButtonElement[];
  private readonly qualitySelect: HTMLSelectElement;
  private readonly volumeInput: HTMLInputElement;
  private readonly volumeValue: HTMLOutputElement;
  private readonly muteInput: HTMLInputElement;
  private readonly muteValue: HTMLElement;
  private readonly sensitivityInput: HTMLInputElement;
  private readonly sensitivityValue: HTMLOutputElement;
  private readonly dayInput: HTMLInputElement;
  private readonly dayValue: HTMLOutputElement;
  private readonly fovInput: HTMLInputElement;
  private readonly fovValue: HTMLOutputElement;
  private readonly shakeInput: HTMLInputElement;
  private readonly shakeValue: HTMLOutputElement;
  private readonly cameraButtons: HTMLButtonElement[];
  private readonly unitButtons: HTMLButtonElement[];
  private readonly driverShakeInput: HTMLInputElement;
  private readonly driverShakeValue: HTMLElement;
  private readonly settingsBody: HTMLElement;
  private readonly garageCards: HTMLElement;
  private readonly garageSwatches: HTMLElement;
  private readonly garageStats: HTMLElement;
  private readonly garageName: HTMLElement;
  private readonly garageMeta: HTMLElement;
  private readonly garageDesc: HTMLElement;
  private readonly garageNote: HTMLElement;
  private readonly garageStageEl: HTMLElement;
  private readonly goCauseEl: HTMLElement;
  private readonly goVehicleEl: HTMLElement;
  private readonly goDistanceEl: HTMLElement;
  private readonly goTopSpeedEl: HTMLElement;
  private readonly goTimeEl: HTMLElement;
  private readonly goDriftEl: HTMLElement;

  // Multiplayer setup / lobby (v0.8)
  private readonly mpNameInput: HTMLInputElement;
  private readonly mpNameLabelEl: HTMLElement;
  private readonly mpCodeInput: HTMLInputElement;
  private readonly mpCarsEl: HTMLElement;
  private readonly mpSwatchesEl: HTMLElement;
  private readonly mpSetupEl: HTMLElement;
  private readonly mpLobbyEl: HTMLElement;
  private readonly mpLobbyActionsEl: HTMLElement;
  private readonly mpRoomEl: HTMLElement;
  private readonly mpCountEl: HTMLElement;
  private readonly mpRosterEl: HTMLElement;
  private readonly mpLapsNoteEl: HTMLElement;
  private readonly mpDistanceNoteEl: HTMLElement;
  private readonly mpLapsRowEl: HTMLElement;
  private readonly mpDistanceRowEl: HTMLElement;
  private readonly mpStatusEl: HTMLElement;
  private readonly mpErrorEl: HTMLElement;
  private readonly mpConnEl: HTMLElement;
  private readonly mpReadyBtn: HTMLButtonElement;
  private readonly mpReadyLabelEl: HTMLElement;
  private readonly mpReadySubEl: HTMLElement;
  private readonly mpStartBtn: HTMLButtonElement;
  private readonly mpStartSubEl: HTMLElement;
  private readonly mpRematchBtn: HTMLButtonElement;
  private readonly mpLapButtons: HTMLButtonElement[];
  private readonly mpTrackButtons: HTMLButtonElement[];
  private readonly mpDistanceButtons: HTMLButtonElement[];
  private readonly mpSetupButtons: HTMLButtonElement[];
  private readonly mpCopyBtn: HTMLButtonElement;
  private readonly mpLeaveBtn: HTMLButtonElement;

  // Multiplayer results view (v0.8 W22)
  private readonly resultsListEl: HTMLElement;
  private readonly resultsEmptyEl: HTMLElement;
  private readonly resultsNoteEl: HTMLElement;
  private readonly resultsSummaryEl: HTMLElement;
  private readonly resultsKickerEl: HTMLElement;
  private readonly resultsRematchBtn: HTMLButtonElement;
  private readonly resultsRematchSubEl: HTMLElement;
  private resultsRows: StoredResultRow[] = [];
  private resultsLocalId: string | null = null;
  private resultsHost = false;
  private resultsRematchPending = false;
  private resultsPendingTimer = 0;
  private resultsNotice = '';
  /** Set when the leave confirm was opened from results so cancel returns there. */
  private leaveReturnResults = false;

  private garageVehicle: VehicleId = 'gt';
  private garagePaint = specOf('gt').defaultPaint;

  private mpVehicle: VehicleId = 'gt';
  private mpPaint = specOf('gt').defaultPaint;
  private mpSwatchVehicle: VehicleId | null = null;
  private mpLaps = 3;
  private mpTrack: TrackId = 'ring';
  private mpDistanceM: number = HIGHWAY_DEFAULT_DISTANCE;
  private mpLocalReady = false;
  private mpConnected = false;
  private mpLobbyView: LobbyView | null = null;
  private mpErrorText = '';
  private mpConnState: 'offline' | 'connecting' | 'connected' | 'reconnecting' = 'offline';
  private mpCopyTimer = 0;
  private mpCopyNotice = '';

  private open = false;
  private current: MenuView = 'title';
  private previousView: RootView = 'title';
  /** Pending fade-out cleanup after hide(); 0 = none. */
  private closeTimer = 0;
  /** GAME OVER cinematic overlay: fade-out cleanup timer + logical open flag. */
  private wastedTimer = 0;
  private wastedOpen = false;

  constructor(root: HTMLElement, private cb: MenuCallbacks, settings: GameSettings) {
    this.external = settings;
    this.settings = normalizeSettings(settings);

    root.classList.add('hd-menu-root');
    root.innerHTML = MENU_HTML;
    root.style.pointerEvents = 'none';

    const dialog = root.querySelector('.hd-menu');
    if (!(dialog instanceof HTMLElement)) throw new Error('Menus: failed to build overlay');
    this.overlay = dialog;
    this.wastedEl = this.must<HTMLElement>('[data-wasted-root]', root);
    this.wastedCauseEl = this.must<HTMLElement>('[data-wasted="cause"]', root);
    this.wastedVehicleEl = this.must<HTMLElement>('[data-wasted="vehicle"]', root);

    this.views = {
      title: this.must<HTMLElement>('[data-view="title"]'),
      pause: this.must<HTMLElement>('[data-view="pause"]'),
      leave: this.must<HTMLElement>('[data-view="leave"]'),
      settings: this.must<HTMLElement>('[data-view="settings"]'),
      garage: this.must<HTMLElement>('[data-view="garage"]'),
      multiplayer: this.must<HTMLElement>('[data-view="multiplayer"]'),
      gameover: this.must<HTMLElement>('[data-view="gameover"]'),
      results: this.must<HTMLElement>('[data-view="results"]'),
    };
    // The active view itself receives focus when a menu opens: it is the
    // dialog surface, so Enter/Space on the title screen cannot accidentally
    // trigger the first action. Tab then walks the real controls.
    for (const key of VIEWS) this.views[key].tabIndex = -1;
    this.titleActionButtons = Array.from(
      this.views.title.querySelectorAll<HTMLButtonElement>('button[data-action]'),
    );
    this.continueBtn = this.must<HTMLButtonElement>('[data-action="continue"]');
    this.newBtn = this.must<HTMLButtonElement>('[data-action="new"]');
    this.pauseEndlessBtn = this.must<HTMLButtonElement>(
      '.hd-pause [data-action="endless"]',
    );
    this.pauseSprintBtn = this.must<HTMLButtonElement>(
      '.hd-pause [data-action="sprint"]',
    );
    this.pauseTimeTrialBtn = this.must<HTMLButtonElement>(
      '.hd-pause [data-action="time-trial"]',
    );
    this.pauseMapBtn = this.must<HTMLButtonElement>('.hd-pause [data-action="map"]');
    this.pauseRestartSub = this.must<HTMLElement>('[data-pause="restart-sub"]');
    this.goRestartSub = this.must<HTMLElement>('[data-go="restart-sub"]');
    this.goRunModeEl = this.must<HTMLElement>('[data-go="run-mode"]');
    this.qualityButtons = Array.from(
      this.overlay.querySelectorAll<HTMLButtonElement>('[data-quality]'),
    );
    this.qualitySelect = this.must<HTMLSelectElement>('select[data-setting="quality"]');
    this.volumeInput = this.must<HTMLInputElement>('#hd-volume');
    this.volumeValue = this.must<HTMLOutputElement>('#hd-volume-value');
    this.muteInput = this.must<HTMLInputElement>('#hd-mute');
    this.muteValue = this.must<HTMLElement>('.hd-mute-value');
    this.sensitivityInput = this.must<HTMLInputElement>('#hd-sensitivity');
    this.sensitivityValue = this.must<HTMLOutputElement>('#hd-sensitivity-value');
    this.dayInput = this.must<HTMLInputElement>('#hd-day');
    this.dayValue = this.must<HTMLOutputElement>('#hd-day-value');
    this.fovInput = this.must<HTMLInputElement>('#hd-fov');
    this.fovValue = this.must<HTMLOutputElement>('#hd-fov-value');
    this.shakeInput = this.must<HTMLInputElement>('#hd-shake');
    this.shakeValue = this.must<HTMLOutputElement>('#hd-shake-value');
    this.cameraButtons = Array.from(
      this.overlay.querySelectorAll<HTMLButtonElement>('button[data-camera]'),
    );
    this.unitButtons = Array.from(
      this.overlay.querySelectorAll<HTMLButtonElement>('button[data-units]'),
    );
    this.driverShakeInput = this.must<HTMLInputElement>('#hd-driver-shake');
    this.driverShakeValue = this.must<HTMLElement>('.hd-driver-shake-value');
    this.settingsBody = this.must<HTMLElement>('.hd-settings-body');
    this.settingsBody.addEventListener('scroll', () => this.syncSettingsScroll(), {
      passive: true,
    });
    window.addEventListener('resize', () => {
      if (this.current === 'settings') this.syncSettingsScroll();
    });
    this.garageCards = this.must<HTMLElement>('.hd-garage-cards');
    this.garageSwatches = this.must<HTMLElement>('.hd-garage-swatches');
    this.garageStats = this.must<HTMLElement>('[data-garage="stats"]');
    this.garageName = this.must<HTMLElement>('[data-garage="name"]');
    this.garageMeta = this.must<HTMLElement>('[data-garage="meta"]');
    this.garageDesc = this.must<HTMLElement>('[data-garage="desc"]');
    this.garageNote = this.must<HTMLElement>('[data-garage="note"]');
    this.garageStageEl = this.must<HTMLElement>('.hd-garage-stage');
    this.goCauseEl = this.must<HTMLElement>('[data-go="cause"]');
    this.goVehicleEl = this.must<HTMLElement>('[data-go="vehicle"]');
    this.goDistanceEl = this.must<HTMLElement>('[data-go="distance"]');
    this.goTopSpeedEl = this.must<HTMLElement>('[data-go="topSpeed"]');
    this.goTimeEl = this.must<HTMLElement>('[data-go="time"]');
    this.goDriftEl = this.must<HTMLElement>('[data-go="drift"]');

    this.mpNameInput = this.must<HTMLInputElement>('[data-mp="name"]');
    this.mpNameLabelEl = this.must<HTMLElement>('label[for="hd-mp-name"]');
    this.mpCodeInput = this.must<HTMLInputElement>('[data-mp="code"]');
    this.mpCarsEl = this.must<HTMLElement>('.hd-mp-cars');
    this.mpSwatchesEl = this.must<HTMLElement>('.hd-mp-swatches');
    this.mpSetupEl = this.must<HTMLElement>('[data-mp="setup-actions"]');
    this.mpLobbyEl = this.must<HTMLElement>('[data-mp="lobby"]');
    this.mpLobbyActionsEl = this.must<HTMLElement>('[data-mp="lobby-actions"]');
    this.mpRoomEl = this.must<HTMLElement>('[data-mp="room"]');
    this.mpCountEl = this.must<HTMLElement>('[data-mp="count"]');
    this.mpRosterEl = this.must<HTMLElement>('[data-mp="roster"]');
    this.mpLapsNoteEl = this.must<HTMLElement>('[data-mp="laps-note"]');
    this.mpDistanceNoteEl = this.must<HTMLElement>('[data-mp="distance-note"]');
    this.mpLapsRowEl = this.must<HTMLElement>('[data-mp="laps-row"]');
    this.mpDistanceRowEl = this.must<HTMLElement>('[data-mp="distance-row"]');
    this.mpStatusEl = this.must<HTMLElement>('[data-mp="status"]');
    this.mpErrorEl = this.must<HTMLElement>('[data-mp="error"]');
    this.mpConnEl = this.must<HTMLElement>('[data-mp="conn"]');
    this.mpReadyBtn = this.must<HTMLButtonElement>('[data-action="mp-ready"]');
    this.mpReadyLabelEl = this.must<HTMLElement>('[data-mp="ready-label"]');
    this.mpReadySubEl = this.must<HTMLElement>('[data-mp="ready-sub"]');
    this.mpStartBtn = this.must<HTMLButtonElement>('[data-action="mp-start"]');
    this.mpStartSubEl = this.must<HTMLElement>('[data-mp="start-sub"]');
    this.mpRematchBtn = this.must<HTMLButtonElement>(
      '[data-action="mp-rematch"]',
      this.views.multiplayer,
    );
    this.mpLapButtons = Array.from(
      this.overlay.querySelectorAll<HTMLButtonElement>('[data-action="mp-laps"]'),
    );
    this.mpTrackButtons = Array.from(
      this.overlay.querySelectorAll<HTMLButtonElement>('[data-action="mp-track"]'),
    );
    this.mpDistanceButtons = Array.from(
      this.overlay.querySelectorAll<HTMLButtonElement>('[data-action="mp-distance"]'),
    );
    this.mpSetupButtons = Array.from(
      this.overlay.querySelectorAll<HTMLButtonElement>(
        '[data-action="mp-quick"], [data-action="mp-create"], [data-action="mp-join"]',
      ),
    );
    this.mpCopyBtn = this.must<HTMLButtonElement>('[data-action="mp-copy"]');
    this.mpLeaveBtn = this.must<HTMLButtonElement>(
      '[data-action="mp-leave"]',
      this.views.multiplayer,
    );

    this.resultsListEl = this.must<HTMLElement>('[data-results="list"]', this.views.results);
    this.resultsEmptyEl = this.must<HTMLElement>('[data-results="empty"]', this.views.results);
    this.resultsNoteEl = this.must<HTMLElement>('[data-results="note"]', this.views.results);
    this.resultsSummaryEl = this.must<HTMLElement>('[data-results="summary"]', this.views.results);
    this.resultsKickerEl = this.must<HTMLElement>('[data-results="kicker"]', this.views.results);
    this.resultsRematchBtn = this.must<HTMLButtonElement>(
      '[data-action="mp-rematch"]',
      this.views.results,
    );
    this.resultsRematchSubEl = this.must<HTMLElement>(
      '[data-results="rematch-sub"]',
      this.views.results,
    );

    this.buildGarage();
    this.buildMultiplayer();
    this.bind();
    this.renderAll();
    this.renderGarage();
    this.setClosed();
  }

  private must<T extends Element = HTMLElement>(
    selector: string,
    root: ParentNode = this.overlay,
  ): T {
    const el = root.querySelector<T>(selector);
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
        case 'endless':
          this.cb.onStartEndless();
          break;
        case 'sprint':
          this.cb.onStartSprint();
          break;
        case 'time-trial':
          this.cb.onStartTimeTrial?.();
          break;
        case 'settings':
          this.openSettings();
          break;
        case 'garage':
          this.openGarage();
          break;
        case 'garage-back':
          this.backFromGarage();
          break;
        case 'garage-vehicle':
          this.chooseGarageVehicle(button.dataset.vehicle);
          break;
        case 'garage-paint':
          this.chooseGaragePaint(button.dataset.paint);
          break;
        case 'multiplayer':
          this.openMultiplayer();
          break;
        case 'mp-back':
          this.backFromMultiplayer();
          break;
        case 'mp-quick':
          this.attemptConnect('quick');
          break;
        case 'mp-create':
          this.attemptConnect('create');
          break;
        case 'mp-join':
          this.attemptConnect('join');
          break;
        case 'mp-copy':
          this.copyRoomCode();
          break;
        case 'mp-laps':
          this.chooseMpLaps(button.dataset.laps);
          break;
        case 'mp-track':
          this.chooseMpTrack(button.dataset.track);
          break;
        case 'mp-distance':
          this.chooseMpDistance(button.dataset.distance);
          break;
        case 'mp-ready':
          this.toggleMpReady();
          break;
        case 'mp-start':
          if (this.mpLobbyView && this.isMpHost()) {
            this.cb.onRaceStart?.(this.mpEffectiveLaps(), this.mpTrack, this.mpDistanceM);
          }
          break;
        case 'mp-rematch':
          if (this.current === 'results' && this.views.results.contains(button)) {
            this.requestResultsRematch();
            break;
          }
          this.cb.onRaceRematch?.();
          break;
        case 'mp-leave':
          this.cb.onRaceLeave?.();
          break;
        case 'mp-vehicle':
          this.chooseMpVehicle(button.dataset.vehicle);
          break;
        case 'mp-paint':
          this.chooseMpPaint(button.dataset.paint);
          break;
        case 'leave-cancel':
          this.cb.onResume?.();
          break;
        case 'leave-confirm':
          this.cb.onLeaveRace?.();
          break;
        case 'resume':
          this.cb.onResume();
          break;
        case 'map':
          this.cb.onOpenMap?.();
          break;
        case 'restart':
          this.cb.onRestart();
          break;
        case 'gameover-restart':
          this.cb.onRestart();
          break;
        case 'gameover-title':
          this.cb.onQuitToTitle?.();
          break;
        case 'quit':
        case 'save-quit':
          this.cb.onSaveQuit();
          break;
        case 'back':
        case 'close-settings':
          this.backFromSettings();
          break;
        case 'reset-settings':
          this.resetSettings();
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

    const onQuality = (): void => {
      const quality = this.qualitySelect.value === 'low' ? 'low' : 'high';
      if (this.settings.quality === quality) return;
      this.settings.quality = quality;
      this.renderQuality();
      this.emit();
    };
    this.qualitySelect.addEventListener('change', onQuality);
    this.qualitySelect.addEventListener('input', onQuality);

    const onVolume = (): void => {
      const value = clamp(Number(this.volumeInput.value), 0, 100) / 100;
      if (Math.abs(value - this.settings.volume) < 1e-6) return;
      this.settings.volume = value;
      this.renderVolume();
      this.emit();
    };
    this.volumeInput.addEventListener('input', onVolume);
    this.volumeInput.addEventListener('change', onVolume);

    const onMute = (): void => {
      const muted = this.muteInput.checked;
      if (this.settings.muted === muted) return;
      this.settings.muted = muted;
      this.renderMute();
      this.emit();
    };
    this.muteInput.addEventListener('change', onMute);
    this.muteInput.addEventListener('input', onMute);

    const onSensitivity = (): void => {
      const value = clamp(Number(this.sensitivityInput.value), 0.5, 1.5);
      if (Math.abs(value - this.settings.steerSensitivity) < 1e-6) return;
      this.settings.steerSensitivity = value;
      this.renderSensitivity();
      this.emit();
    };
    this.sensitivityInput.addEventListener('input', onSensitivity);
    this.sensitivityInput.addEventListener('change', onSensitivity);

    const onDayLength = (): void => {
      const value = Math.round(clamp(Number(this.dayInput.value), 0, 60));
      if (value === this.settings.dayCycleMinutes) return;
      this.settings.dayCycleMinutes = value;
      this.renderDayLength();
      this.emit();
    };
    this.dayInput.addEventListener('input', onDayLength);
    this.dayInput.addEventListener('change', onDayLength);

    const onFov = (): void => {
      const value = Math.round(clamp(Number(this.fovInput.value), 50, 85));
      if (value === this.settings.fov) return;
      this.settings.fov = value;
      this.renderFov();
      this.emit();
    };
    this.fovInput.addEventListener('input', onFov);
    this.fovInput.addEventListener('change', onFov);

    const onShake = (): void => {
      const value = clamp(Number(this.shakeInput.value), 0, 1);
      if (Math.abs(value - this.settings.cameraShake) < 1e-6) return;
      this.settings.cameraShake = value;
      this.renderShake();
      this.emit();
    };
    this.shakeInput.addEventListener('input', onShake);
    this.shakeInput.addEventListener('change', onShake);

    for (const button of this.cameraButtons) {
      button.addEventListener('click', () => {
        const camera = button.dataset.camera;
        const mode: CameraMode =
          camera === 'far' || camera === 'hood' || camera === 'driver' ? camera : 'chase';
        if (this.settings.cameraMode === mode) return;
        this.settings.cameraMode = mode;
        this.renderCameraMode();
        this.emit();
        this.cb.onCameraModeChange?.(mode);
      });
    }

    for (const button of this.unitButtons) {
      button.addEventListener('click', () => {
        const units: SpeedUnits = button.dataset.units === 'mph' ? 'mph' : 'kph';
        if (this.settings.speedUnits === units) return;
        this.settings.speedUnits = units;
        this.renderUnits();
        this.emit();
      });
    }

    const onDriverShake = (): void => {
      const enabled = this.driverShakeInput.checked;
      if (this.settings.driverShake !== false === enabled) return;
      this.settings.driverShake = enabled;
      this.renderDriverShake();
      this.emit();
    };
    this.driverShakeInput.addEventListener('input', onDriverShake);
    this.driverShakeInput.addEventListener('change', onDriverShake);

    this.mpNameInput.addEventListener('input', () => {
      const clean = this.mpNameInput.value.replace(/[^A-Za-z0-9 _-]/g, '').slice(0, 14);
      if (clean !== this.mpNameInput.value) this.mpNameInput.value = clean;
      this.cb.onPlayerNameChange?.(clean.trim());
    });
    this.mpCodeInput.addEventListener('input', () => {
      const clean = this.mpCodeInput.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5);
      if (clean !== this.mpCodeInput.value) this.mpCodeInput.value = clean;
      if (this.mpErrorText) this.setMpError('');
    });
    this.mpCodeInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        this.attemptConnect('join');
      }
    });
    this.mpNameInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') event.preventDefault();
    });

    // Window capture keeps Tab inside the modal even if a click on a card
    // background moves focus to the document body.
    window.addEventListener('keydown', this.onKeyDown, true);

    // Clicking the dimmed area outside the settings card closes it. The scrim
    // is pointer-events:none, so the click lands on the view element itself.
    // Require the press to start there too: releasing a slider drag outside
    // the card must not dismiss the whole panel.
    let settingsPressOnScrim = false;
    this.views.settings.addEventListener('pointerdown', (event) => {
      settingsPressOnScrim = event.target === this.views.settings;
    });
    this.views.settings.addEventListener('click', (event) => {
      const onScrim = settingsPressOnScrim && event.target === this.views.settings;
      settingsPressOnScrim = false;
      if (onScrim) this.backFromSettings();
    });

    // Capture Escape for the settings view before `Input` (window bubble) can
    // interpret it as a pause/resume toggle. Other views stay owned by main.ts.
    window.addEventListener('keydown', this.onWindowKeyDown, true);

    // `Input` listens on window bubble and preventDefaults Space/Arrows for
    // driving. Stop those events once they have bubbled through the dialog so
    // buttons, the mute checkbox and range sliders keep native keyboard
    // behaviour while menus are open (default actions still run).
    this.overlay.addEventListener('keydown', (event) => {
      if (!this.open) return;
      if (
        event.code === 'Space' ||
        event.key === ' ' ||
        event.key === 'Spacebar' ||
        event.key.startsWith('Arrow')
      ) {
        event.stopPropagation();
      }
    });
  }

  private onWindowKeyDown = (event: KeyboardEvent): void => {
    if (!this.open) return;
    if (
      this.current !== 'settings' &&
      this.current !== 'garage' &&
      this.current !== 'multiplayer' &&
      this.current !== 'leave'
    ) {
      return;
    }
    if (event.key !== 'Escape' && event.code !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    if (this.current === 'settings') this.backFromSettings();
    else if (this.current === 'garage') this.backFromGarage();
    else if (this.current === 'multiplayer') this.backFromMultiplayer();
    else this.cb.onResume?.();
  };

  private onKeyDown = (event: KeyboardEvent): void => {
    if (!this.open || event.key !== 'Tab') return;
    const view = this.views[this.current];
    const focusables = Array.from(
      view.querySelectorAll<HTMLElement>(
        'button:not([disabled]):not([hidden]):not([tabindex="-1"]), input:not([disabled]):not([hidden]):not([tabindex="-1"]), select:not([disabled]):not([tabindex="-1"]), [tabindex]:not([tabindex="-1"])',
      ),
    ).filter(
      (el) => el.offsetParent !== null && el.getAttribute('aria-hidden') !== 'true',
    );
    if (focusables.length === 0) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement;
    // The view container is the initial focus target and therefore the trap
    // boundary: Tab leaves it forward to the first control, Shift+Tab to last.
    if (active === view) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
      return;
    }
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
    this.clearResultsTransient();
    this.continueBtn.hidden = !hasSave;
    this.continueBtn.disabled = !hasSave;
    this.continueBtn.classList.toggle('hd-btn-primary', hasSave);
    this.newBtn.classList.toggle('hd-btn-primary', !hasSave);
    this.renumberTitleActions();
    this.showView('title');
  }

  /** Open the single-player Game Over overlay with the run summary. */
  showGameOver(summary: GameOverSummary): void {
    const spec = specOf(clampVehicleId(summary.vehicleId, 'gt'));
    this.goCauseEl.textContent = gameOverCauseLabel(summary.cause);
    this.goVehicleEl.textContent = spec.name.toUpperCase();
    const distance = Number.isFinite(summary.distanceKm)
      ? Math.max(0, summary.distanceKm)
      : 0;
    this.goDistanceEl.textContent = `${distance.toFixed(2)} KM`;
    const top = Number.isFinite(summary.topSpeedKph)
      ? Math.max(0, summary.topSpeedKph)
      : 0;
    const units = this.settings.speedUnits ?? 'kph';
    this.goTopSpeedEl.textContent = `${speedValue(top, units)} ${speedUnitLabel(units)}`;
    this.goTimeEl.textContent = formatRunTime(summary.playTime ?? 0);
    const drift = Number.isFinite(summary.driftScore)
      ? Math.max(0, Math.round(summary.driftScore))
      : 0;
    this.goDriftEl.textContent = drift.toLocaleString('en-US');
    const runMode: PlayMode =
      summary.runMode === 'endless' ||
      summary.runMode === 'sprint' ||
      summary.runMode === 'time-trial' ||
      summary.runMode === 'race'
        ? summary.runMode
        : 'free';
    this.goRunModeEl.textContent = RUN_MODE_LABELS[runMode];
    this.goRestartSub.innerHTML =
      runMode === 'endless'
        ? 'RESTART ENDLESS HIGHWAY &middot; FULL INTEGRITY'
        : runMode === 'sprint'
          ? 'RESTART HORIZON SPRINT &middot; FRESH CAR'
          : runMode === 'time-trial'
            ? 'RESTART TIME TRIAL &middot; FRESH CAR'
            : runMode === 'race'
              ? 'RESTART HORIZON RING RACE'
              : 'FRESH CAR &middot; FULL INTEGRITY';
    this.showView('gameover');
  }

  /**
   * Fatal crash cinematic: the slow-motion GAME OVER card shown before Game
   * Over. It is a sibling of `.hd-menu` (never a focusable menu view) and
   * cuts to black before Game Over opens. Re-triggering restarts the CSS
   * timeline.
   */
  showWasted(cause: string, vehicleId = 'gt'): void {
    if (this.wastedTimer) {
      window.clearTimeout(this.wastedTimer);
      this.wastedTimer = 0;
    }
    const spec = specOf(clampVehicleId(vehicleId, 'gt'));
    this.wastedCauseEl.textContent = gameOverCauseLabel(cause);
    this.wastedVehicleEl.textContent = spec.name.toUpperCase();
    this.wastedEl.classList.remove('hd-active', 'hd-leaving');
    // Force a reflow so the CSS keyframes restart on a repeat wreck.
    void this.wastedEl.offsetWidth;
    this.wastedOpen = true;
    this.wastedEl.classList.add('hd-active');
    document.body.classList.add('hd-wasted-active');
  }

  /** Clear the GAME OVER overlay (instant at handoff; optional 0.6 s fade). */
  hideWasted(immediate = false): void {
    if (this.wastedTimer) {
      window.clearTimeout(this.wastedTimer);
      this.wastedTimer = 0;
    }
    this.wastedOpen = false;
    document.body.classList.remove('hd-wasted-active');
    if (!this.wastedEl.classList.contains('hd-active')) {
      this.wastedEl.classList.remove('hd-leaving');
      return;
    }
    if (immediate) {
      this.wastedEl.classList.remove('hd-active', 'hd-leaving');
      return;
    }
    this.wastedEl.classList.add('hd-leaving');
    this.wastedTimer = window.setTimeout(() => {
      this.wastedTimer = 0;
      if (this.wastedOpen) return;
      this.wastedEl.classList.remove('hd-active', 'hd-leaving');
    }, 600);
  }

  /** True while the GAME OVER cinematic is active (not leaving). */
  isWastedOpen(): boolean {
    return (
      this.wastedOpen &&
      this.wastedEl.classList.contains('hd-active') &&
      !this.wastedEl.classList.contains('hd-leaving')
    );
  }

  showPause(runMode: PlayMode = 'free'): void {
    this.syncSettings();
    this.renderAll();
    const endlessActive = runMode === 'endless';
    const sprintActive = runMode === 'sprint';
    const trialActive = runMode === 'time-trial';
    // Already in a mode that has its own restart: hide duplicate entries.
    this.pauseEndlessBtn.hidden = endlessActive;
    this.pauseEndlessBtn.disabled = endlessActive;
    this.pauseSprintBtn.hidden = sprintActive;
    this.pauseSprintBtn.disabled = sprintActive;
    this.pauseTimeTrialBtn.hidden = trialActive;
    this.pauseTimeTrialBtn.disabled = trialActive;
    const mapLocked = runMode === 'endless' || runMode === 'time-trial' || runMode === 'race';
    this.pauseMapBtn.hidden = mapLocked;
    this.pauseMapBtn.disabled = mapLocked;
    this.pauseRestartSub.innerHTML = endlessActive
      ? 'RESTART ENDLESS HIGHWAY'
      : sprintActive
        ? 'RESTART HORIZON SPRINT'
        : trialActive
          ? 'RESTART TIME TRIAL &middot; FRESH CAR'
          : 'RESET TO THE COAST ROAD';
    this.showView('pause');
  }

  /** Multiplayer only: Esc opens the leave-race confirmation (no pause). */
  showLeaveConfirm(): void {
    this.syncSettings();
    this.renderAll();
    this.leaveReturnResults =
      this.open && this.current === 'results' && this.resultsRows.length > 0;
    this.showView('leave');
  }

  hide(): void {
    if (this.leaveReturnResults && this.open && this.current === 'leave') {
      // Cancelled the leave confirm that was opened over the results view.
      this.leaveReturnResults = false;
      this.showView('results');
      return;
    }
    this.leaveReturnResults = false;
    if (this.current === 'garage' && this.open) {
      this.cb.onGarageViewChange?.(false, this.previousView);
    }
    // Blur before aria-hidden: Chrome logs a warning (and QA fails) when an
    // aria-hidden ancestor still contains the focused element.
    this.blurActive();
    this.open = false;
    this.rootPointerEvents(false);
    this.overlay.classList.remove('hd-open');
    this.overlay.setAttribute('aria-hidden', 'true');
    /* Kill focus/activation immediately, then keep the last view painted for
       the 0.34s opacity fade. CSS already disables hit-testing the moment
       `hd-open` is removed. */
    this.setViewsInert();
    if (this.closeTimer !== 0) clearTimeout(this.closeTimer);
    this.closeTimer = window.setTimeout(() => {
      this.closeTimer = 0;
      if (!this.open) this.deactivateViews();
    }, 360);
  }

  isOpen(): boolean {
    return this.open;
  }

  getSettings(): GameSettings {
    return { ...this.settings };
  }

  /** Sync the visible controls with an externally changed settings object. */
  setSettings(settings: GameSettings): void {
    this.external = settings;
    this.settings = normalizeSettings(settings);
    this.renderAll();
  }

  private blurActive(): void {
    const active = document.activeElement;
    if (active instanceof HTMLElement && this.overlay.contains(active)) active.blur();
  }

  private rootPointerEvents(enabled: boolean): void {
    const root = this.overlay.parentElement;
    if (root instanceof HTMLElement) root.style.pointerEvents = enabled ? 'auto' : 'none';
  }

  private syncSettings(): void {
    this.settings = normalizeSettings(this.external);
  }

  private renumberTitleActions(): void {
    let index = 0;
    for (const button of this.titleActionButtons) {
      const indexEl = button.querySelector<HTMLElement>('.hd-btn-index');
      if (!indexEl) continue;
      if (button.hidden) {
        indexEl.textContent = '';
        continue;
      }
      index += 1;
      indexEl.textContent = String(index).padStart(2, '0');
    }
  }

  private openSettings(): void {
    if (!this.open || this.current === 'settings') return;
    if (this.current === 'title' || this.current === 'pause') this.previousView = this.current;
    this.syncSettings();
    this.renderAll();
    this.settingsBody.scrollTop = 0;
    this.showView('settings');
    this.syncSettingsScroll();
    requestAnimationFrame(() => {
      if (this.current === 'settings') this.syncSettingsScroll();
    });
  }

  /** Fade the settings list's bottom edge only while more rows sit below. */
  private syncSettingsScroll(): void {
    const body = this.settingsBody;
    const scrollable = body.scrollHeight > body.clientHeight + 2;
    const atEnd = body.scrollTop + body.clientHeight >= body.scrollHeight - 4;
    body.classList.toggle('hd-scrollable', scrollable);
    body.classList.toggle('hd-scroll-end', !scrollable || atEnd);
  }

  private backFromSettings(): void {
    if (this.current !== 'settings') return;
    this.showView(this.previousView);
  }

  /** Open the garage from the title or pause menu. */
  private openGarage(): void {
    if (!this.open || this.current === 'garage') return;
    if (this.current === 'title' || this.current === 'pause') this.previousView = this.current;
    this.showView('garage');
    this.renderGarage();
    this.cb.onGarageViewChange?.(true, this.previousView);
  }

  private backFromGarage(): void {
    if (this.current !== 'garage') return;
    const from = this.previousView;
    this.cb.onGarageViewChange?.(false, from);
    this.showView(from);
  }

  /** True while the garage sub-view is the visible view. */
  isGarageOpen(): boolean {
    return this.open && this.current === 'garage';
  }

  /** Visible stage rectangle (CSS px) for the live showroom preview framing. */
  garageStageRect(): { x: number; y: number; width: number; height: number } | null {
    if (!this.open || this.current !== 'garage') return null;
    const r = this.garageStageEl.getBoundingClientRect();
    if (!(r.width > 2) || !(r.height > 2)) return null;
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  }

  private chooseGarageVehicle(id: string | undefined): void {
    const next = clampVehicleId(id, this.garageVehicle);
    if (next === this.garageVehicle) return;
    const spec = specOf(next);
    this.garageVehicle = next;
    this.garagePaint = spec.defaultPaint;
    this.renderGarage();
    this.cb.onVehicleChange?.(next, this.garagePaint);
  }

  private chooseGaragePaint(value: string | undefined): void {
    const paint = Number(value);
    const spec = specOf(this.garageVehicle);
    if (!Number.isFinite(paint) || !spec.paints.includes(paint)) return;
    if (paint === this.garagePaint) return;
    this.garagePaint = paint;
    this.renderGarage();
    this.cb.onVehicleChange?.(this.garageVehicle, paint);
  }

  /** Sync the garage selection (from save / settings / multiplayer lobby). */
  setGarage(vehicleId: string, paint?: number): void {
    const id = clampVehicleId(vehicleId, 'gt');
    const spec = specOf(id);
    this.garageVehicle = id;
    this.garagePaint =
      typeof paint === 'number' && Number.isFinite(paint) && spec.paints.includes(paint)
        ? paint
        : spec.defaultPaint;
    if (!this.mpConnected) {
      this.mpVehicle = this.garageVehicle;
      this.mpPaint = this.garagePaint;
      this.renderMultiplayer();
    }
    this.renderGarage();
  }

  getGarage(): { vehicleId: VehicleId; paint: number } {
    return { vehicleId: this.garageVehicle, paint: this.garagePaint };
  }

  /* ------------------------------------------------------------------ */
  /* Multiplayer setup + lobby (v0.8)                                    */
  /* ------------------------------------------------------------------ */

  private buildMultiplayer(): void {
    this.mpCarsEl.textContent = '';
    for (const id of VEHICLE_IDS) {
      const spec: VehicleSpec = VEHICLES[id];
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'hd-mp-car';
      card.dataset.action = 'mp-vehicle';
      card.dataset.vehicle = id;
      card.setAttribute('role', 'option');
      card.setAttribute('aria-selected', 'false');
      const name = document.createElement('span');
      name.className = 'hd-mp-car-name';
      name.textContent = spec.name;
      const meta = document.createElement('span');
      meta.className = 'hd-mp-car-meta';
      const units = this.settings.speedUnits ?? 'kph';
      meta.textContent = `${spec.className} · ${speedValue(spec.topSpeedKph, units)} ${speedUnitLabel(units)}`;
      card.append(name, meta);
      this.mpCarsEl.appendChild(card);
    }
    this.renderMpSwatches();
  }

  private renderMpSwatches(): void {
    if (this.mpSwatchVehicle === this.mpVehicle) return;
    this.mpSwatchVehicle = this.mpVehicle;
    const spec = specOf(this.mpVehicle);
    this.mpSwatchesEl.textContent = '';
    for (const paint of spec.paints) {
      const swatch = document.createElement('button');
      swatch.type = 'button';
      swatch.className = 'hd-paint-swatch';
      swatch.dataset.action = 'mp-paint';
      swatch.dataset.paint = String(paint);
      swatch.setAttribute('role', 'radio');
      swatch.setAttribute('aria-checked', 'false');
      const hex = `#${paint.toString(16).padStart(6, '0')}`;
      swatch.style.setProperty('--swatch', hex);
      swatch.setAttribute('aria-label', `Paint ${hex}`);
      this.mpSwatchesEl.appendChild(swatch);
    }
  }

  /** Prefill the driver name (remembered locally between sessions). */
  setPlayerName(name: string): void {
    if (document.activeElement === this.mpNameInput) return;
    const clean = typeof name === 'string' ? name.replace(/[^A-Za-z0-9 _-]/g, '').slice(0, 14) : '';
    if (this.mpNameInput.value !== clean) this.mpNameInput.value = clean;
  }

  /** Host-selected lap count currently shown in the lobby (2..5). */
  getMpLaps(): number {
    return this.mpLaps;
  }

  /** Selected room track in the lobby (Horizon Ring / Endless Highway). */
  getMpTrack(): TrackId {
    return this.mpTrack;
  }

  /** Selected Endless Highway sprint distance in metres (3000/5000). */
  getMpDistance(): number {
    return this.mpDistanceM;
  }

  /** Wire lap count: 1 for a sprint, the ring lap choice otherwise. */
  private mpEffectiveLaps(): number {
    return this.mpTrack === 'highway' ? 1 : this.mpLaps;
  }

  getPlayerNameInput(): string {
    return sanitizeName(this.mpNameInput.value);
  }

  /** Open the multiplayer setup / lobby view from the title. */
  private openMultiplayer(): void {
    if (!this.open || this.current === 'multiplayer') return;
    if (this.current === 'title' || this.current === 'pause') this.previousView = this.current;
    this.mpCopyNotice = '';
    if (!this.mpConnected) {
      this.mpVehicle = this.garageVehicle;
      this.mpPaint = this.garagePaint;
      this.mpSwatchVehicle = null;
      this.mpErrorText = '';
      this.mpConnState = 'offline';
    }
    this.renderMultiplayer();
    this.showView('multiplayer');
    this.cb.onStartMultiplayer?.();
  }

  private backFromMultiplayer(): void {
    if (this.mpConnected && this.mpLobbyView) {
      if (this.mpLobbyView.phase === 'lobby') {
        this.cb.onRaceLeave?.();
        return;
      }
      // In-race overlay: close and resume driving (the race keeps running).
      this.cb.onResume?.();
      return;
    }
    if (this.mpConnState === 'connecting') {
      this.cb.onRaceLeave?.();
      return;
    }
    this.showView(this.previousView);
  }

  private attemptConnect(mode: 'quick' | 'create' | 'join'): void {
    if (this.mpConnected || this.mpConnState === 'connecting') return;
    const name = sanitizeName(this.mpNameInput.value);
    if (this.mpNameInput.value !== name) this.mpNameInput.value = name;
    let roomCode: string | undefined;
    if (mode === 'join') {
      const code = normalizeRoomCode(this.mpCodeInput.value);
      if (!code) {
        this.setMpError('ENTER A 5-CHARACTER ROOM CODE');
        this.renderMultiplayer();
        return;
      }
      roomCode = code;
      this.mpCodeInput.value = code;
    }
    this.setMpError('');
    this.mpConnState = 'connecting';
    this.cb.onPlayerNameChange?.(name);
    this.renderMultiplayer();
    this.cb.onRaceConnect?.({
      mode,
      roomCode,
      name,
      vehicleId: this.mpVehicle,
      paint: this.mpPaint,
      ...(mode === 'join'
        ? {}
        : {
            laps: this.mpEffectiveLaps(),
            track: this.mpTrack,
            distanceM: this.mpDistanceM,
          }),
    });
  }

  private isMpHost(): boolean {
    const view = this.mpLobbyView;
    return !!view && !!view.localId && view.hostId === view.localId;
  }

  private isMpLocal(playerId: string): boolean {
    const view = this.mpLobbyView;
    return !!view && !!view.localId && view.localId === playerId;
  }

  private chooseMpVehicle(id: string | undefined): void {
    const next = clampVehicleId(id, this.mpVehicle);
    if (next === this.mpVehicle) return;
    const spec = specOf(next);
    this.mpVehicle = next;
    this.mpPaint = spec.defaultPaint;
    this.mpSwatchVehicle = null;
    this.renderMultiplayer();
    this.notifyMpPick();
  }

  private chooseMpPaint(value: string | undefined): void {
    const paint = Number(value);
    const spec = specOf(this.mpVehicle);
    if (!Number.isFinite(paint) || !spec.paints.includes(paint)) return;
    if (paint === this.mpPaint) return;
    this.mpPaint = paint;
    this.renderMultiplayer();
    this.notifyMpPick();
  }

  private notifyMpPick(): void {
    const view = this.mpLobbyView;
    if (this.mpConnected && view && view.phase === 'lobby') {
      this.cb.onRaceReady?.(
        this.mpLocalReady,
        this.mpVehicle,
        this.mpPaint,
        this.mpEffectiveLaps(),
        this.mpTrack,
        this.mpDistanceM,
      );
    }
  }

  private toggleMpReady(): void {
    const view = this.mpLobbyView;
    if (!this.mpConnected || !view || view.phase !== 'lobby') return;
    this.mpLocalReady = !this.mpLocalReady;
    this.renderMultiplayer();
    this.cb.onRaceReady?.(
      this.mpLocalReady,
      this.mpVehicle,
      this.mpPaint,
      this.mpEffectiveLaps(),
      this.mpTrack,
      this.mpDistanceM,
    );
  }

  private chooseMpLaps(value: string | undefined): void {
    const view = this.mpLobbyView;
    if (!view || view.phase !== 'lobby' || !this.isMpHost()) return;
    if (this.mpTrack === 'highway') return;
    const n = Number(value);
    if (!Number.isFinite(n)) return;
    const laps = Math.max(2, Math.min(5, Math.round(n)));
    if (laps === this.mpLaps) return;
    this.mpLaps = laps;
    this.renderMultiplayer();
    this.notifyMpPick();
  }

  private chooseMpTrack(value: string | undefined): void {
    const view = this.mpLobbyView;
    if (!view || view.phase !== 'lobby' || !this.isMpHost()) return;
    const track = normalizeTrackId(value);
    if (track === this.mpTrack) return;
    this.mpTrack = track;
    this.renderMultiplayer();
    this.notifyMpPick();
  }

  private chooseMpDistance(value: string | undefined): void {
    const view = this.mpLobbyView;
    if (!view || view.phase !== 'lobby' || !this.isMpHost()) return;
    if (this.mpTrack !== 'highway') return;
    const n = Number(value);
    if (!Number.isFinite(n)) return;
    const distanceM = clampHighwayDistance(n);
    if (distanceM === this.mpDistanceM) return;
    this.mpDistanceM = distanceM;
    this.renderMultiplayer();
    this.notifyMpPick();
  }

  private copyRoomCode(): void {
    const view = this.mpLobbyView;
    if (!view) return;
    const code = view.roomCode;
    if (this.mpCopyNotice) {
      this.mpCopyNotice = '';
      this.renderMultiplayer();
    }
    const label = (text: string, ms: number): void => {
      this.mpCopyBtn.textContent = text;
      if (this.mpCopyTimer) window.clearTimeout(this.mpCopyTimer);
      this.mpCopyTimer = window.setTimeout(() => {
        this.mpCopyTimer = 0;
        this.mpCopyBtn.textContent = 'COPY';
      }, ms);
    };
    const done = (): void => label('COPIED', 1300);
    const fail = (): void => {
      this.selectRoomCode();
      this.mpCopyNotice = 'COPY BLOCKED · ROOM CODE SELECTED — COPY IT MANUALLY';
      label('COPY FAILED', 1800);
      this.renderMultiplayer();
    };
    try {
      const clip = navigator.clipboard;
      if (clip && typeof clip.writeText === 'function') {
        void clip.writeText(code).then(done, fail);
        return;
      }
    } catch {
      /* clipboard unavailable (non-secure context) */
    }
    fail();
  }

  /** Focus and highlight the visible room code for manual copying. */
  private selectRoomCode(): void {
    const el = this.mpRoomEl;
    try {
      el.focus({ preventScroll: true });
      const range = document.createRange();
      range.selectNodeContents(el);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    } catch {
      /* selection/focus unavailable */
    }
  }

  private setMpError(message: string): void {
    this.mpErrorText = message;
  }

  /** Show a connection failure in the setup pane (opens the view if needed). */
  setMultiplayerError(message: string, focusView = false): void {
    this.mpErrorText = message || 'MULTIPLAYER UNAVAILABLE — CHECK CONNECTION';
    this.mpConnected = false;
    this.mpLobbyView = null;
    this.mpLocalReady = false;
    this.mpConnState = 'offline';
    this.clearResultsTransient();
    if (this.open && this.current === 'results') {
      this.resultsNotice = this.mpErrorText;
      this.renderResultsMeta();
    }
    if (focusView && (!this.open || this.current !== 'multiplayer')) {
      if (this.current === 'title' || this.current === 'pause') this.previousView = this.current;
      this.renderMultiplayer();
      this.showView('multiplayer');
      return;
    }
    this.renderMultiplayer();
  }

  /** Transient in-lobby notice (e.g. only the host can start); keeps session. */
  setMultiplayerNotice(message: string): void {
    this.mpErrorText = message || '';
    if (this.open && this.current === 'results') {
      this.resultsNotice = message || '';
      if (this.resultsRematchPending) {
        this.clearResultsPending();
        this.resultsRematchPending = false;
      }
      this.renderResultsMeta();
    }
    if (this.current === 'multiplayer' || this.open) this.renderMultiplayer();
  }

  /** Update the connection chip (driven by RaceClient.onStatus). */
  setMultiplayerConnection(status: string): void {
    if (status === 'connecting') this.mpConnState = 'connecting';
    else if (status === 'connected') this.mpConnState = 'connected';
    else if (status === 'reconnecting') this.mpConnState = 'reconnecting';
    else if (status === 'closed' || status === 'error' || status === 'idle') {
      if (!this.mpConnected) this.mpConnState = 'offline';
    }
    this.renderMpConn();
    if (!this.mpConnected) this.renderMpSetupState();
  }

  /** Show the multiplayer view (lobby or in-race overlay), opening the menu if closed. */
  openMultiplayerView(): void {
    if (this.current === 'multiplayer' && this.open) {
      this.renderMultiplayer();
      return;
    }
    if (this.open && (this.current === 'title' || this.current === 'pause')) {
      this.previousView = this.current;
    }
    this.renderMultiplayer();
    this.showView('multiplayer');
  }

  getPlayerName(): string {
    return sanitizeName(this.mpNameInput.value);
  }

  /** Update the lobby roster / phase (or null when the room is left). */
  setMultiplayerLobby(view: LobbyView | null): void {
    if (!view) {
      this.mpConnected = false;
      this.mpLobbyView = null;
      this.mpLocalReady = false;
      this.mpCopyNotice = '';
      if (this.resultsRematchPending) {
        this.clearResultsPending();
        this.resultsRematchPending = false;
        if (this.open && this.current === 'results') this.renderResultsMeta();
      }
      this.renderMultiplayer();
      return;
    }
    // A fresh lobby / countdown / race supersedes any finished-race results.
    if (view.phase !== 'finished') {
      this.clearResultsTransient();
      if (this.open && this.current === 'results') this.hide();
    }
    const first = !this.mpConnected || this.mpLobbyView === null;
    this.mpConnected = true;
    this.mpLobbyView = view;
    if (this.mpConnState !== 'reconnecting') this.mpConnState = 'connected';
    let localReady = false;
    let foundLocal = false;
    for (const p of view.players) {
      if (p.id === view.localId) {
        localReady = p.ready;
        foundLocal = true;
        break;
      }
    }
    if (foundLocal) this.mpLocalReady = localReady;
    this.mpTrack = normalizeTrackId(view.track);
    this.mpDistanceM = clampHighwayDistance(
      view.distanceM > 0 ? view.distanceM : HIGHWAY_DEFAULT_DISTANCE,
    );
    if (this.mpTrack === 'ring' && view.laps !== this.mpLaps) this.mpLaps = view.laps;
    if (first && this.mpTrack === 'ring') this.mpLaps = view.laps;
    if (this.mpErrorText) this.mpErrorText = '';
    // Host migration while the classification is open: refresh who may
    // return the room to the lobby instead of keeping the stale snapshot.
    if (view.phase === 'finished' && this.open && this.current === 'results') {
      const host = this.isMpHost();
      const hostChanged = host !== this.resultsHost;
      this.resultsHost = host;
      if (!host) {
        this.resultsRematchPending = false;
        this.clearResultsPending();
      }
      if (hostChanged) {
        this.resultsNotice = '';
        this.renderResults();
      } else {
        this.renderResultsMeta();
      }
    }
    this.renderMultiplayer();
  }

  /* ------------------------------------------------------------------ */
  /* Multiplayer results (v0.8 W22)                                      */
  /* ------------------------------------------------------------------ */

  /** True while the race results view is on screen (non-driving overlay). */
  isResultsOpen(): boolean {
    return this.open && this.current === 'results';
  }

  /**
   * Show the final multiplayer classification. `results` rows come from the
   * server (`RacerResult[]`); every name is rendered with textContent only.
   * Hosts get REMATCH (`onRaceRematch` → `returnLobby`); guests see a waiting
   * state; LEAVE always calls `onRaceLeave`.
   */
  showMultiplayerResults(
    results: readonly RacerResult[],
    opts: MultiplayerResultsOptions = {},
  ): void {
    const view = this.mpLobbyView;
    const localRaw = opts.localId !== undefined ? opts.localId : view?.localId;
    this.resultsLocalId =
      localRaw !== null && localRaw !== undefined && String(localRaw) !== ''
        ? String(localRaw)
        : null;
    this.resultsHost = opts.host !== undefined ? opts.host === true : this.isMpHost();
    this.clearResultsTransient();
    const rows: StoredResultRow[] = [];
    const list: readonly unknown[] = Array.isArray(results) ? results : [];
    for (let i = 0; i < list.length; i++) {
      const raw = list[i] as Partial<RacerResult> | null | undefined;
      if (!raw || typeof raw !== 'object') continue;
      const idNum = typeof raw.id === 'number' && Number.isFinite(raw.id) ? raw.id : NaN;
      const posRaw =
        typeof raw.position === 'number' && Number.isFinite(raw.position)
          ? raw.position
          : i + 1;
      const rawName = typeof raw.name === 'string' ? raw.name.trim().slice(0, 24) : '';
      const timeMs =
        typeof raw.timeMs === 'number' && Number.isFinite(raw.timeMs) && raw.timeMs > 0
          ? raw.timeMs
          : 0;
      const bestLapMs =
        typeof raw.bestLapMs === 'number' &&
        Number.isFinite(raw.bestLapMs) &&
        raw.bestLapMs > 0
          ? raw.bestLapMs
          : 0;
      rows.push({
        id: Number.isFinite(idNum) ? String(Math.trunc(idNum)) : '',
        name: rawName || 'RACER',
        vehicleId: clampVehicleId(raw.vehicle, 'gt'),
        position: Math.max(1, Math.round(posRaw)),
        timeMs,
        bestLapMs,
        status: raw.status === 'finished' ? 'finished' : 'abandoned',
      });
    }
    rows.sort((a, b) => a.position - b.position);
    this.resultsRows = rows;
    this.renderResults();
    this.showView('results');
  }

  /** Clear and dismiss the results view (also called when a lobby/race starts). */
  hideMultiplayerResults(): void {
    this.clearResultsTransient();
    this.resultsRows = [];
    this.resultsLocalId = null;
    this.resultsHost = false;
    if (this.open && this.current === 'results') {
      // Keep the last rendered card painted during the overlay fade-out.
      this.hide();
      return;
    }
    this.renderResults();
  }

  private renderResults(): void {
    const list = this.resultsListEl;
    list.textContent = '';
    if (this.resultsKickerEl) {
      const trackLabel =
        normalizeTrackId(this.mpLobbyView?.track ?? this.mpTrack) === 'highway'
          ? 'ENDLESS HIGHWAY \u00b7 MULTIPLAYER SPRINT'
          : 'HORIZON RING \u00b7 MULTIPLAYER';
      if (this.resultsKickerEl.textContent !== trackLabel) {
        this.resultsKickerEl.textContent = trackLabel;
      }
    }
    const rows = this.resultsRows;
    const n = rows.length;
    for (let i = 0; i < n; i++) {
      const r = rows[i];
      const local = this.resultsLocalId !== null && r.id === this.resultsLocalId;
      const finished = r.status === 'finished';

      const li = document.createElement('li');
      li.className = 'hd-results-row';
      li.dataset.position = String(r.position);
      li.dataset.status = r.status;
      if (local) {
        li.classList.add('hd-local');
        li.dataset.local = 'true';
      }

      const pos = document.createElement('span');
      pos.className = 'hd-results-pos';
      pos.textContent = String(r.position);

      const driver = document.createElement('span');
      driver.className = 'hd-results-driver';
      const driverTop = document.createElement('span');
      driverTop.className = 'hd-results-driver-top';
      const name = document.createElement('span');
      name.className = 'hd-results-name';
      name.textContent = r.name;
      driverTop.appendChild(name);
      if (local) {
        const you = document.createElement('span');
        you.className = 'hd-results-you';
        you.textContent = 'YOU';
        driverTop.appendChild(you);
      }
      const vehicle = document.createElement('span');
      vehicle.className = 'hd-results-vehicle';
      vehicle.textContent = specOf(r.vehicleId).name.toUpperCase();
      driver.append(driverTop, vehicle);

      const time = document.createElement('span');
      time.className = 'hd-results-time';
      time.textContent = finished && r.timeMs > 0 ? formatResultMs(r.timeMs) : '\u2014';

      const best = document.createElement('span');
      best.className = 'hd-results-best';
      best.textContent = r.bestLapMs > 0 ? formatResultMs(r.bestLapMs) : '\u2014';

      const status = document.createElement('span');
      status.className = `hd-results-badge ${finished ? 'hd-fin' : 'hd-dnf'}`;
      status.textContent = finished ? 'FINISHED' : 'DNF';
      if (!finished) status.title = 'DID NOT FINISH';

      li.append(pos, driver, time, best, status);
      list.appendChild(li);
    }
    this.resultsEmptyEl.hidden = n > 0;
    this.resultsSummaryEl.textContent =
      n > 0 ? `${n} DRIVER${n === 1 ? '' : 'S'} \u00b7 FINAL` : 'FINAL CLASSIFICATION';
    this.renderResultsMeta();
  }

  private renderResultsMeta(): void {
    const host = this.resultsHost;
    const pending = host && this.resultsRematchPending;
    let note = '';
    if (pending) note = 'RETURNING TO LOBBY\u2026';
    else if (this.resultsNotice) note = this.resultsNotice;
    else if (!host) note = 'WAITING FOR HOST \u00b7 REMATCH OPENS IN LOBBY';
    else if (this.resultsRows.length > 0) note = 'YOU HOST \u00b7 RETURN TO LOBBY FOR A REMATCH';
    else note = 'WAITING FOR FINAL RESULTS';
    if (this.resultsNoteEl.textContent !== note) this.resultsNoteEl.textContent = note;
    this.resultsRematchBtn.hidden = !host;
    this.resultsRematchBtn.disabled = !host || pending;
    this.resultsRematchBtn.classList.toggle('hd-busy', pending);
    this.resultsRematchBtn.setAttribute('aria-busy', pending ? 'true' : 'false');
    const sub = pending ? 'RETURNING TO LOBBY\u2026' : 'HOST \u00B7 BACK TO LOBBY';
    if (this.resultsRematchSubEl.textContent !== sub) this.resultsRematchSubEl.textContent = sub;
  }

  private requestResultsRematch(): void {
    if (this.resultsRematchPending) return;
    this.clearResultsPending();
    this.resultsNotice = '';
    const submitted = this.resultsHost ? this.cb.onRaceRematch?.() === true : false;
    if (!submitted) {
      this.resultsRematchPending = false;
      const connected =
        this.mpConnected && this.mpLobbyView !== null && this.mpConnState === 'connected';
      if (!connected) this.resultsNotice = 'RECONNECTING — TRY AGAIN';
      else if (!this.resultsHost) this.resultsNotice = 'ONLY THE HOST CAN RETURN TO THE LOBBY';
      else this.resultsNotice = "CAN'T RETURN TO LOBBY RIGHT NOW";
      this.renderResultsMeta();
      return;
    }
    this.resultsRematchPending = true;
    // If the server never answers (or the request is rejected), let the host retry.
    this.resultsPendingTimer = window.setTimeout(() => {
      this.resultsPendingTimer = 0;
      if (!this.resultsRematchPending) return;
      this.resultsRematchPending = false;
      this.renderResultsMeta();
    }, 4000);
    this.renderResultsMeta();
  }

  private clearResultsPending(): void {
    if (this.resultsPendingTimer) {
      window.clearTimeout(this.resultsPendingTimer);
      this.resultsPendingTimer = 0;
    }
  }

  private clearResultsTransient(): void {
    this.clearResultsPending();
    this.resultsRematchPending = false;
    this.resultsNotice = '';
    this.leaveReturnResults = false;
  }

  private renderMpSetupState(): void {
    const busy = this.mpConnState === 'connecting' || this.mpConnState === 'reconnecting';
    for (let i = 0; i < this.mpSetupButtons.length; i++) {
      this.mpSetupButtons[i].disabled = busy || this.mpConnected;
    }
    // Driver name is submitted with the join request; lock it once a session
    // is being opened or live so the field never implies an unsent rename.
    const locked = busy || this.mpConnected;
    this.mpNameInput.disabled = locked;
    this.mpNameInput.setAttribute('aria-disabled', locked ? 'true' : 'false');
    const nameLabel = locked ? 'DRIVER NAME \u00b7 LOCKED' : 'DRIVER NAME';
    if (this.mpNameLabelEl.textContent !== nameLabel) this.mpNameLabelEl.textContent = nameLabel;
    this.mpConnEl.classList.toggle('hd-busy', busy);
  }

  private renderMpConn(): void {
    const state = this.mpConnState;
    this.mpConnEl.dataset.state = state;
    let text = 'OFFLINE';
    if (state === 'connecting') text = 'CONNECTING';
    else if (state === 'reconnecting') text = 'RECONNECTING';
    else if (state === 'connected') {
      const phase = this.mpLobbyView?.phase ?? 'lobby';
      text =
        phase === 'lobby'
          ? 'IN LOBBY'
          : phase === 'countdown'
            ? 'COUNTDOWN'
            : phase === 'racing'
              ? 'RACE LIVE'
              : 'FINISHED';
    }
    if (this.mpConnEl.textContent !== text) this.mpConnEl.textContent = text;
    this.mpConnEl.classList.toggle('hd-busy', state === 'connecting' || state === 'reconnecting');
  }

  private renderMultiplayer(): void {
    const view = this.mpLobbyView;
    const connected = this.mpConnected && view !== null;

    this.renderMpSetupState();
    const notice = this.mpErrorText || this.mpCopyNotice;
    if (this.mpErrorEl.textContent !== notice) this.mpErrorEl.textContent = notice;
    this.mpErrorEl.hidden = notice === '';

    const id = this.mpVehicle;
    for (const card of Array.from(this.mpCarsEl.querySelectorAll<HTMLButtonElement>('.hd-mp-car'))) {
      const selected = card.dataset.vehicle === id;
      card.classList.toggle('hd-selected', selected);
      card.setAttribute('aria-selected', selected ? 'true' : 'false');
    }
    this.renderMpSwatches();
    for (const swatch of Array.from(
      this.mpSwatchesEl.querySelectorAll<HTMLButtonElement>('.hd-paint-swatch'),
    )) {
      const active = Number(swatch.dataset.paint) === this.mpPaint;
      swatch.classList.toggle('hd-selected', active);
      swatch.setAttribute('aria-checked', active ? 'true' : 'false');
    }

    this.renderMpConn();

    if (!connected || !view) {
      this.mpSetupEl.hidden = false;
      this.mpLobbyEl.hidden = true;
      this.mpLobbyActionsEl.hidden = true;
      return;
    }

    this.mpSetupEl.hidden = true;
    this.mpLobbyEl.hidden = false;
    this.mpLobbyActionsEl.hidden = false;
    const host = this.isMpHost();

    if (this.mpRoomEl.textContent !== view.roomCode) this.mpRoomEl.textContent = view.roomCode;
    const countT = `${view.players.length}/${view.maxPlayers}`;
    if (this.mpCountEl.textContent !== countT) this.mpCountEl.textContent = countT;

    // Roster rows (textContent only: names come from other players).
    this.mpRosterEl.textContent = '';
    for (const p of view.players) {
      const row = document.createElement('div');
      row.className = 'hd-mp-player';
      row.setAttribute('role', 'listitem');
      if (this.isMpLocal(p.id)) row.classList.add('hd-local');
      if (!p.connected) row.classList.add('hd-away');

      const swatch = document.createElement('span');
      swatch.className = 'hd-mp-player-swatch';
      swatch.style.setProperty('--swatch', `#${(p.paint >>> 0).toString(16).padStart(6, '0')}`);
      swatch.setAttribute('aria-hidden', 'true');

      const body = document.createElement('span');
      body.className = 'hd-mp-player-body';
      const name = document.createElement('span');
      name.className = 'hd-mp-player-name';
      name.textContent = p.name;
      const meta = document.createElement('span');
      meta.className = 'hd-mp-player-meta';
      const spec = specOf(clampVehicleId(p.vehicleId, 'gt'));
      meta.textContent = spec.name.toUpperCase();
      body.append(name, meta);

      const badges = document.createElement('span');
      badges.className = 'hd-mp-player-badges';
      if (!p.connected) {
        const away = document.createElement('span');
        away.className = 'hd-mp-badge hd-badge-away';
        away.textContent = 'AWAY';
        badges.appendChild(away);
      }
      if (p.host) {
        const hostBadge = document.createElement('span');
        hostBadge.className = 'hd-mp-badge hd-badge-host';
        hostBadge.textContent = 'HOST';
        badges.appendChild(hostBadge);
      }
      if (this.isMpLocal(p.id)) {
        const you = document.createElement('span');
        you.className = 'hd-mp-badge hd-badge-you';
        you.textContent = 'YOU';
        badges.appendChild(you);
      }
      const ready = document.createElement('span');
      ready.className = `hd-mp-badge hd-badge-ready${p.ready && p.connected ? ' hd-on' : ''}`;
      ready.textContent = p.ready ? 'READY' : 'NOT READY';
      badges.appendChild(ready);

      row.append(swatch, body, badges);
      this.mpRosterEl.appendChild(row);
    }

    // Room settings: host picks track (ring / highway), laps (2..5) or
    // sprint distance (3/5 km) while in the lobby.
    const inLobby = view.phase === 'lobby';
    const canConfigure = host && inLobby;
    const track = this.mpTrack;
    const isHighway = track === 'highway';
    const km = Math.round(this.mpDistanceM / 100) / 10;
    const canPickLaps = canConfigure && !isHighway;
    const canPickDistance = canConfigure && isHighway;
    for (const button of this.mpTrackButtons) {
      const active = normalizeTrackId(button.dataset.track) === track;
      button.classList.toggle('hd-selected', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
      button.disabled = !canConfigure;
    }
    for (const button of this.mpLapButtons) {
      const laps = Number(button.dataset.laps);
      const active = laps === this.mpLaps;
      button.classList.toggle('hd-selected', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
      button.disabled = !canPickLaps;
    }
    for (const button of this.mpDistanceButtons) {
      const distanceM = Number(button.dataset.distance);
      const active = distanceM === this.mpDistanceM;
      button.classList.toggle('hd-selected', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
      button.disabled = !canPickDistance;
    }
    if (this.mpLapsRowEl.hidden !== isHighway) this.mpLapsRowEl.hidden = isHighway;
    if (this.mpDistanceRowEl.hidden !== !isHighway) this.mpDistanceRowEl.hidden = !isHighway;
    const lapsNote = host
      ? inLobby
        ? 'YOU CHOOSE 2–5 LAPS'
        : `${view.laps} LAPS THIS RACE`
      : `HOST SETS LAPS · ${view.laps}`;
    if (this.mpLapsNoteEl.textContent !== lapsNote) this.mpLapsNoteEl.textContent = lapsNote;
    const distanceNote = host
      ? inLobby
        ? 'YOU CHOOSE 3 OR 5 KM'
        : `${km} KM SPRINT THIS RACE`
      : `HOST SETS DISTANCE · ${km} KM`;
    if (this.mpDistanceNoteEl.textContent !== distanceNote) {
      this.mpDistanceNoteEl.textContent = distanceNote;
    }
    const readyCount = view.players.filter((p) => p.ready && p.connected).length;

    let status = 'WAITING IN LOBBY';
    if (view.phase === 'lobby') {
      status = host
        ? `WAITING FOR DRIVERS · ${readyCount}/${view.players.length} READY · PRESS START`
        : 'WAITING FOR HOST TO START';
    } else if (view.phase === 'countdown') {
      status = `GRID LOCKED · STARTING IN ${Math.max(0, Math.ceil(view.countdown ?? 0))}`;
    } else if (view.phase === 'racing') {
      status = 'RACE IN PROGRESS · ESC CLOSES THIS PANEL';
    } else if (view.phase === 'finished') {
      status = host ? 'RACE FINISHED · RETURN TO LOBBY FOR A REMATCH' : 'RACE FINISHED · WAITING FOR HOST';
    }
    if (this.mpStatusEl.textContent !== status) this.mpStatusEl.textContent = status;

    this.mpReadyBtn.hidden = !inLobby;
    this.mpReadyBtn.disabled = !inLobby;
    const readyLabel = this.mpLocalReady ? 'CANCEL READY' : 'READY';
    if (this.mpReadyLabelEl.textContent !== readyLabel) {
      this.mpReadyLabelEl.textContent = readyLabel;
    }
    const readySub = this.mpLocalReady ? 'READY · WAITING FOR HOST' : 'LOCK IN YOUR GRID SLOT';
    if (this.mpReadySubEl.textContent !== readySub) this.mpReadySubEl.textContent = readySub;
    this.mpReadyBtn.classList.toggle('hd-btn-primary', !this.mpLocalReady);
    this.mpReadyBtn.setAttribute('aria-pressed', this.mpLocalReady ? 'true' : 'false');

    this.mpStartBtn.hidden = !(host && inLobby);
    this.mpStartBtn.disabled = !(host && inLobby);
    const startSub = isHighway
      ? `LAUNCH COUNTDOWN · ${km} KM SPRINT`
      : `LAUNCH COUNTDOWN · ${this.mpLaps} LAPS`;
    if (this.mpStartSubEl.textContent !== startSub) this.mpStartSubEl.textContent = startSub;

    this.mpRematchBtn.hidden = !(host && view.phase === 'finished');
    this.mpRematchBtn.disabled = !(host && view.phase === 'finished');
  }

  private resetSettings(): void {
    this.settings = normalizeSettings(DEFAULTS);
    this.renderAll();
    this.emit();
  }

  private showView(view: MenuView): void {
    // Move focus out of any view that is about to become aria-hidden/inert.
    this.blurActive();
    if (this.closeTimer !== 0) {
      clearTimeout(this.closeTimer);
      this.closeTimer = 0;
    }
    if (view !== 'leave' && view !== 'results') this.leaveReturnResults = false;
    this.current = view;
    for (const key of VIEWS) {
      const element = this.views[key];
      const active = key === view;
      element.classList.toggle('hd-active', active);
      if (active) {
        element.removeAttribute('inert');
        element.setAttribute('aria-hidden', 'false');
      } else {
        element.setAttribute('inert', '');
        element.setAttribute('aria-hidden', 'true');
      }
    }
    const labels: Record<MenuView, string> = {
      title: 'Main menu',
      pause: 'Pause menu',
      leave: 'Leave race',
      settings: 'Settings',
      garage: 'Garage',
      multiplayer: 'Multiplayer race',
      gameover: 'Game over',
      results: 'Race results',
    };
    this.overlay.setAttribute('aria-label', labels[view]);
    this.open = true;
    this.rootPointerEvents(true);
    this.overlay.classList.add('hd-open');
    this.overlay.setAttribute('aria-hidden', 'false');
    this.focusActive();
  }

  private focusActive(): void {
    requestAnimationFrame(() => {
      if (!this.open) return;
      const view = this.views[this.current];
      // Focus may already have moved into this view (for example an input
      // focused right as the view opened). Don't steal it back to the view
      // container and drop the user's keystrokes.
      const active = document.activeElement;
      if (active && view.contains(active)) return;
      view.focus({ preventScroll: true });
    });
  }

  private setClosed(): void {
    this.blurActive();
    this.deactivateViews();
    this.open = false;
    this.rootPointerEvents(false);
    this.overlay.classList.remove('hd-open');
    this.overlay.setAttribute('aria-hidden', 'true');
  }

  /** Make every view inert/hidden so nothing in a closed menu can focus or
   *  receive pointer input while the game is running. */
  private deactivateViews(): void {
    for (const key of VIEWS) {
      const element = this.views[key];
      element.classList.remove('hd-active');
      element.setAttribute('inert', '');
      element.setAttribute('aria-hidden', 'true');
    }
  }

  /** Accessibility-only pass for the fade-out window. */
  private setViewsInert(): void {
    for (const key of VIEWS) {
      const element = this.views[key];
      element.setAttribute('inert', '');
      element.setAttribute('aria-hidden', 'true');
    }
  }

  private emit(): void {
    this.cb.onSettingsChange({ ...this.settings });
  }

  private buildGarage(): void {
    this.garageCards.textContent = '';
    for (const id of VEHICLE_IDS) {
      const spec: VehicleSpec = VEHICLES[id];
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'hd-car-card';
      card.dataset.action = 'garage-vehicle';
      card.dataset.vehicle = id;
      card.setAttribute('role', 'option');
      card.setAttribute('aria-selected', 'false');
      card.innerHTML = `
        <span class="hd-car-card-swatch" aria-hidden="true"></span>
        <span class="hd-car-card-body">
          <span class="hd-car-card-name">${spec.name}</span>
          <span class="hd-car-card-class">${spec.className}</span>
        </span>
        <span class="hd-car-card-speed"><b>${spec.topSpeedKph}</b><i>KM/H</i></span>
      `;
      this.garageCards.appendChild(card);
    }
    this.garageSwatches.textContent = '';
    for (const paint of VEHICLE_PAINTS) {
      const swatch = document.createElement('button');
      swatch.type = 'button';
      swatch.className = 'hd-paint-swatch';
      swatch.dataset.action = 'garage-paint';
      swatch.dataset.paint = String(paint);
      swatch.setAttribute('role', 'radio');
      swatch.setAttribute('aria-checked', 'false');
      const hex = `#${paint.toString(16).padStart(6, '0')}`;
      swatch.style.setProperty('--swatch', hex);
      swatch.setAttribute('aria-label', `Paint ${hex}`);
      this.garageSwatches.appendChild(swatch);
    }
  }

  private renderGarage(): void {
    const spec = specOf(this.garageVehicle);
    this.garageName.textContent = spec.name.toUpperCase();
    this.garageMeta.textContent = spec.className.toUpperCase();
    this.garageDesc.textContent = spec.description;

    for (const card of Array.from(this.garageCards.querySelectorAll<HTMLButtonElement>('.hd-car-card'))) {
      const id = card.dataset.vehicle;
      const selected = id === this.garageVehicle;
      card.classList.toggle('hd-selected', selected);
      card.setAttribute('aria-selected', selected ? 'true' : 'false');
      const swatch = card.querySelector<HTMLElement>('.hd-car-card-swatch');
      if (swatch && id && (VEHICLE_IDS as readonly string[]).includes(id)) {
        const cardSpec = specOf(id as VehicleId);
        swatch.style.setProperty(
          '--swatch',
          `#${(id === this.garageVehicle ? this.garagePaint : cardSpec.defaultPaint)
            .toString(16)
            .padStart(6, '0')}`,
        );
      }
    }
    for (const swatch of Array.from(this.garageSwatches.querySelectorAll<HTMLButtonElement>('.hd-paint-swatch'))) {
      const active = Number(swatch.dataset.paint) === this.garagePaint;
      swatch.classList.toggle('hd-selected', active);
      swatch.setAttribute('aria-checked', active ? 'true' : 'false');
    }

    const units = this.settings.speedUnits ?? 'kph';
    const unitLabel = speedUnitLabel(units);
    const stats: Array<[string, string, string]> = [
      ['topSpeed', 'TOP SPEED', `${speedValue(spec.topSpeedKph, units)} ${unitLabel}`],
      ['boost', 'BOOST', `${speedValue(spec.boostSpeedKph, units)} ${unitLabel}`],
      ['mass', 'MASS', `${spec.mass} KG`],
      ['hp', 'DURABILITY', `${spec.maxHp} HP`],
    ];
    this.garageStats.textContent = '';
    for (const [key, label, value] of stats) {
      const cell = document.createElement('div');
      cell.className = 'hd-garage-stat';
      cell.dataset.stat = key;
      const name = document.createElement('span');
      name.className = 'hd-garage-stat-label';
      name.textContent = label;
      const val = document.createElement('span');
      val.className = 'hd-garage-stat-value';
      val.textContent = value;
      cell.append(name, val);
      this.garageStats.appendChild(cell);
    }

    const midRun = this.previousView === 'pause' && this.current === 'garage';
    this.garageNote.textContent = midRun
      ? 'PAUSED MID-RUN: NEW CAR APPLIES ON RESTART OR NEXT DRIVE'
      : 'LIVE PREVIEW IN THE BACKGROUND · CAR SAVED WITH YOUR RUN';
  }

  private renderAll(): void {
    this.renderQuality();
    this.renderVolume();
    this.renderMute();
    this.renderSensitivity();
    this.renderDayLength();
    this.renderFov();
    this.renderShake();
    this.renderCameraMode();
    this.renderDriverShake();
    this.renderUnits();
  }

  private renderUnits(): void {
    const units = this.settings.speedUnits ?? 'kph';
    const unitLabel = speedUnitLabel(units);
    for (const button of this.unitButtons) {
      button.setAttribute('aria-pressed', button.dataset.units === units ? 'true' : 'false');
    }
    for (const card of Array.from(this.garageCards.querySelectorAll<HTMLButtonElement>('.hd-car-card'))) {
      const id = card.dataset.vehicle;
      if (!id || !(VEHICLE_IDS as readonly string[]).includes(id)) continue;
      const spec = specOf(id as VehicleId);
      const speed = card.querySelector<HTMLElement>('.hd-car-card-speed b');
      const label = card.querySelector<HTMLElement>('.hd-car-card-speed i');
      if (speed) speed.textContent = String(speedValue(spec.topSpeedKph, units));
      if (label) label.textContent = unitLabel;
    }
    for (const card of Array.from(this.mpCarsEl.querySelectorAll<HTMLButtonElement>('.hd-mp-car'))) {
      const id = card.dataset.vehicle;
      if (!id || !(VEHICLE_IDS as readonly string[]).includes(id)) continue;
      const spec = specOf(id as VehicleId);
      const meta = card.querySelector<HTMLElement>('.hd-mp-car-meta');
      if (meta) meta.textContent = `${spec.className} · ${speedValue(spec.topSpeedKph, units)} ${unitLabel}`;
    }
    this.renderGarage();
  }

  private renderQuality(): void {
    for (const button of this.qualityButtons) {
      const active = button.dataset.quality === this.settings.quality;
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    this.qualitySelect.value = this.settings.quality;
  }

  private renderVolume(): void {
    const percent = Math.round(clamp(this.settings.volume, 0, 1) * 100);
    this.volumeInput.value = String(percent);
    this.volumeValue.textContent = `${percent}%`;
    this.setFill(this.volumeInput);
  }

  private renderMute(): void {
    this.muteInput.checked = this.settings.muted;
    this.muteValue.textContent = this.settings.muted ? 'ON' : 'OFF';
    this.muteValue.classList.toggle('hd-on', this.settings.muted);
  }

  private renderSensitivity(): void {
    const value = clamp(this.settings.steerSensitivity, 0.5, 1.5);
    this.sensitivityInput.value = String(value);
    this.sensitivityValue.textContent = `${value.toFixed(2)}\u00d7`;
    this.setFill(this.sensitivityInput);
  }

  private renderDayLength(): void {
    const minutes = Math.round(clamp(this.settings.dayCycleMinutes, 0, 60));
    this.dayInput.value = String(minutes);
    this.dayValue.textContent = minutes === 0 ? 'FROZEN' : `${minutes} MIN`;
    this.setFill(this.dayInput);
  }

  private renderFov(): void {
    const fov = Math.round(clamp(this.settings.fov, 50, 85));
    this.fovInput.value = String(fov);
    this.fovValue.textContent = `${fov}\u00b0`;
    this.setFill(this.fovInput);
  }

  private renderShake(): void {
    const shake = clamp(this.settings.cameraShake, 0, 1);
    this.shakeInput.value = String(shake);
    this.shakeValue.textContent = `${Math.round(shake * 100)}%`;
    this.setFill(this.shakeInput);
  }

  private renderCameraMode(): void {
    const mode = this.settings.cameraMode;
    for (const button of this.cameraButtons) {
      button.setAttribute('aria-pressed', button.dataset.camera === mode ? 'true' : 'false');
    }
  }

  private renderDriverShake(): void {
    const on = this.settings.driverShake !== false;
    this.driverShakeInput.checked = on;
    this.driverShakeValue.textContent = on ? 'ON' : 'OFF';
    this.driverShakeValue.classList.toggle('hd-on', on);
  }

  private setFill(input: HTMLInputElement): void {
    const min = Number(input.min);
    const max = Number(input.max);
    const value = Number(input.value);
    const percent = max > min ? ((value - min) / (max - min)) * 100 : 0;
    input.style.setProperty('--hd-fill', `${clamp(percent, 0, 100)}%`);
  }
}
