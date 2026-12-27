# W22 handoff — UI (results overlay, MP race overlays, toasts, mobile layout)

Status: implemented on branch `feat/v0.8-w22` (awaiting merge approval; final
combined status, verification and limits in `docs/handoffs/W22.md`).
Owned files changed: `src/ui/hud.ts`, `src/ui/menus.ts`, `src/ui/ui.css`,
`docs/handoffs/W22-ui.md`. The `src/main.ts` wiring described in §5 is now
implemented by the orchestrator and covered by `qa:race` 102/102 (incl. the
W22 browser damage/wreck/respawn flow).

Verification (UI scope): `npm run check` (`tsc --noEmit`) exits 0 with no
diagnostics; see `docs/handoffs/W22.md` for full build/QA/matrix results.

## 1. Results view (`src/ui/menus.ts`)

New `MenuView` member `'results'` added to the union, `VIEWS`, and the
`showView` label map (`'Race results'`). The overlay root's `aria-label`
switches to `Race results` while active; the section carries
`aria-label="Race results"`.

```ts
import type { RacerResult } from '../shared/protocol';

export interface MultiplayerResultsOptions {
  /** Local player id (string or numeric); defaults to the lobby view's localId. */
  localId?: string | number | null;
  /** Host flag (enables REMATCH); defaults to isMpHost() on the latest lobby view. */
  host?: boolean;
}

// Menus public methods
showMultiplayerResults(
  results: readonly RacerResult[],
  opts: MultiplayerResultsOptions = {},
): void;
hideMultiplayerResults(): void;
isResultsOpen(): boolean; // this.open && this.current === 'results'
```

### Markup (in `MENU_HTML`, after the `gameover` view)

```html
<section class="hd-view hd-results" data-view="results" aria-label="Race results">
  <div class="hd-scrim hd-results-scrim" aria-hidden="true"></div>
  <div class="hd-results-wrap">
    <div class="hd-results-card" role="document">
      <header class="hd-results-head">… kicker + <h2>RACE RESULTS</h2>
        <div class="hd-results-summary" data-results="summary">…</div>
      </header>
      <div class="hd-results-scroll">
        <div class="hd-results-table">
          <div class="hd-results-headrow" aria-hidden="true">
            <span>POS</span><span>DRIVER</span><span>TIME</span><span>BEST LAP</span><span>STATUS</span>
          </div>
          <ol class="hd-results-list" data-results="list" aria-label="Final standings"></ol>
          <p class="hd-results-empty" data-results="empty">WAITING FOR FINAL RESULTS</p>
        </div>
      </div>
      <div class="hd-results-note" data-results="note" role="status" aria-live="polite"></div>
      <div class="hd-results-actions">
        <button data-action="mp-rematch" data-results="rematch">… REMATCH / <span data-results="rematch-sub">…</span></button>
        <button data-action="mp-leave">… LEAVE ROOM</button>
      </div>
      <footer class="hd-results-foot">V0.8 · HORIZON RING CIRCUIT</footer>
    </div>
  </div>
</section>
```

`[data-action="mp-rematch"]` and `[data-action="mp-leave"]` now exist twice in
the document (lobby first, results second). The constructor's existing
`mpRematchBtn` / `mpLeaveBtn` lookups were scoped to `this.views.multiplayer`
so document order no longer matters; the results rematch button is looked up
inside `this.views.results`. `must<T>(selector, root = this.overlay)` gained
the optional root parameter for these scoped lookups.

### Behaviour

- **Normalization** (`showMultiplayerResults`): accepts `readonly RacerResult[]`
  (defensive; non-array/non-object entries skipped). Per row:
  - `id`: finite number → string (`Math.trunc`), otherwise `''`; local row
    matches `String(row.id) === String(opts.localId ?? lobbyView.localId)`.
  - `name`: trimmed, capped at 24 chars, fallback `RACER`; rendered with
    `textContent` only.
  - `vehicle`: `clampVehicleId(raw.vehicle, 'gt')`; shown as
    `specOf(id).name.toUpperCase()`.
  - `position`: finite number rounded, min 1; rows sorted by `position` asc.
  - `timeMs` / `bestLapMs`: finite `> 0` kept else `0`.
  - `status`: `'finished'` only when the server row says `'finished'`; every
    other value (`'abandoned'`, missing) renders as `DNF`.
  - Rows are rebuilt as `<li class="hd-results-row">` with
    `data-position` / `data-status`; local row adds `.hd-local` and
    `data-local="true"` plus a `.hd-results-you` `YOU` badge.
  - Cell hooks: `.hd-results-pos`, `.hd-results-driver` (`.hd-results-driver-top`,
    `.hd-results-name`, `.hd-results-vehicle`), `.hd-results-time`,
    `.hd-results-best`, `.hd-results-badge.hd-fin` (`FINISHED`) or
    `.hd-results-badge.hd-dnf` (`DNF`, `title="DID NOT FINISH"`).
  - Time formatting `m:ss.mmm` (minutes may exceed 59); DNF / unset values
    show an em dash (`—`).
  - Summary: `${n} DRIVER(S) · FINAL` or `FINAL CLASSIFICATION` when empty;
    empty placeholder shows only when `n === 0`.
- **Note line** (`[data-results="note"]`), priority order:
  1. host with pending rematch request: `RETURNING TO LOBBY…`
  2. `resultsNotice` (from `setMultiplayerNotice` / `setMultiplayerError`
     while results are open)
  3. guest: `WAITING FOR HOST · REMATCH OPENS IN LOBBY`
  4. host with rows: `YOU HOST · RETURN TO LOBBY FOR A REMATCH`
  5. fallback: `WAITING FOR FINAL RESULTS`
- **Host REMATCH** (`mp-rematch` inside results): only visible for hosts
  (`button.hidden = !host`; CSS forces `[hidden]` to `display:none`). Click
  routes through `requestResultsRematch()`:
  - ignores presses when guest or already pending,
  - sets `resultsRematchPending`, clears `resultsNotice`, starts a 4 s
    client-side fallback timer that clears the pending state so a host can
    retry if the server never leaves `finished`,
  - disables the button, adds `.hd-busy`, sets `aria-busy="true"`, swaps the
    sub-label/note to `RETURNING TO LOBBY…`,
  - then calls `this.cb.onRaceRematch?.()` (main already wires that to
    `mp.sendReturnLobby()`).
  - Pending/notice clears on: `setMultiplayerLobby` (any phase / `null`),
    `setMultiplayerNotice`, `setMultiplayerError`, `hideMultiplayerResults`,
    `showMultiplayerResults`, `showTitle`, and a non-`finished` lobby update.
  - Lobby's own `mp-rematch` (in `[data-view="multiplayer"]`) still calls
    `cb.onRaceRematch()` directly with no pending state, as in W21.
- **LEAVE ROOM** (`mp-leave`): unchanged generic `cb.onRaceLeave?.()`
  (main → `leaveMultiplayer()` → `quitToTitle(false)`).
- **Lifecycle / integration**:
  - `showMultiplayerResults` clears transient state, renders rows, then calls
    `showView('results')` (overlay opens, `inert`/`aria-hidden` toggled across
    `VIEWS`, focus moves to the section, Tab trap uses the existing
    `onKeyDown` focusable query — both buttons are native buttons).
  - `hideMultiplayerResults` clears timers/notice/rows; if results are open it
    calls `hide()` (the card stays painted during the 0.34 s fade); otherwise
    it re-renders an empty hidden list so old names do not linger in the DOM.
  - `setMultiplayerLobby(view)`: when `view` is `null` it clears any pending
    rematch timer; when `view.phase !== 'finished'` it clears transient
    results state and hides the results view if it is open (a fresh lobby /
    countdown / race supersedes the classification). `phase === 'finished'`
    leaves an open results view untouched (net emits `onLobby(finished)` right
    before `onResults`).
  - `setMultiplayerNotice(message)`: while results are open writes the notice
    into the results note, cancels pending rematch, and re-renders the meta;
    existing lobby error text behaviour is unchanged.
  - `setMultiplayerError(message, focusView)`: also shows the message in the
    results note when results are open.
  - `showTitle` clears transient results state.
  - **Escape from results**: `onWindowKeyDown` deliberately does *not* capture
    Escape for `results`; it falls through to `Input.onPause` → `togglePause()`
    → `mpInWorld` branch → `openMpLeaveConfirm()` → `menus.showLeaveConfirm()`.
    `showLeaveConfirm()` records `leaveReturnResults` when opened over an open
    results view with rows; `menus.hide()` then restores `showView('results')`
    if the confirm is cancelled (`leave-cancel` / Escape → `onResume` →
    `handleResumeRequest` → `closeMpLeaveConfirm` → `menus.hide()`). Confirming
    leave goes through the normal `leaveMultiplayer()`/`quitToTitle()` path,
    which resets the flag via `showTitle` / lobby updates. If the leave flow is
    ever opened directly over results without `mpLeavePrompt`, call
    `menus.showLeaveConfirm()` rather than `showView('leave')`.

## 2. HUD overlays, event toasts, damage flash (`src/ui/hud.ts`)

New exported types:

```ts
export type MultiplayerToastTone = 'info' | 'good' | 'warn' | 'bad';

export interface MultiplayerEventNotice {
  type: string;            // RaceClientEvent `type` (or alias)
  isLocal?: boolean;       // false = remote event (ignored by default)
  name?: string;           // playerJoined / playerLeft
  lap?: number;            // lap event
  totalLaps?: number;      // lap event
  position?: number;       // finish event
  hpLoss?: number;         // damage event (drives flash)
  text?: string;           // optional copy override
}
```

New public methods on `HUD`:

```ts
showMultiplayerToast(text: string, tone?: MultiplayerToastTone): void;
clearMultiplayerToast(): void;
notifyMultiplayerEvent(notice: MultiplayerEventNotice | string): boolean;
flashMultiplayerDamage(
  hpLoss?: number,
  direction?: string,
  side?: 'left' | 'right',
): void;
```

- **`showMultiplayerToast`**: single-slot pill (`.hd-mp-toast` inside
  `.hd-mp-toasts[role="status"][aria-live="polite"]`). Text written with
  `textContent`; a newer event replaces the copy and restarts the ~2.5 s
  auto-expire (`MP_TOAST_HOLD_MS = 2500`, exit transition
  `MP_TOAST_OUT_MS = 260`). Tone sets `data-tone` (`info|good|warn|bad`).
  No-op while the HUD is hidden.
- **`notifyMultiplayerEvent`**: maps event-like objects to toasts and returns
  `true` when a toast was shown:
  - `wrongWay` (local): `WRONG WAY · TURN AROUND` (`warn`)
  - `lap` (local): `LAP n/total`, or `FINAL LAP · n/total` when
    `lap >= totalLaps`, or `LAP n` without total (`good`)
  - `finish` (local): `FINISHED · Pn` (or `FINISHED`) (`good`)
  - `wreck` (local): `WRECKED · RECOVERING` (`bad`)
  - `respawn` (local): `BACK ON TRACK` (`info`)
  - `playerJoined` / `playerLeft`: `<NAME> JOINED` / `<NAME> LEFT` (`info`)
  - `damage` (local, `hpLoss > 0`): calls `flashMultiplayerDamage(hpLoss)`
    and returns `false` (no toast)
  - `raceEnd`, remote-only events, unknown types without `text`: ignored
    (`false`).
- **`flashMultiplayerDamage`**: calls the existing `crash()` FX path with
  intensity `min(1, 0.3 + (hpLoss / 40) * 0.7)` (screen-edge flash, damage
  card hit, HUD shake unless reduced motion, optional directional `-N HP`
  popup when `direction`/`hpLoss` are provided). Never mutates HP or car
  state.
- **`clearMultiplayerToast`**: cancels timers, hides the pill, resets tone and
  text; called from `setVisible(false)`.

### In-race overlay markup and hooks

Added inside the HUD root after `.hd-race-finish`:

| Selector | Driven by `RaceHudData` | Shown as |
|---|---|---|
| `.hd-race-wreck` (`role="status" aria-live="polite"`, title `WRECKED`, sub `RECOVERING · HOLD POSITION`) | `mode === 'race' && respawning === true` | `.hd-show` |
| `[data-mp-race="invuln"]` / `.hd-race-invuln` (`aria-hidden="true"`) | `mode === 'race'`, `invulnSeconds > 0.05` | `.hd-show`, text `INVULNERABLE · 2.4S` (one decimal + `S`, updated only when the rounded value changes) |
| `[data-mp-race="await"]` / `.hd-race-await` (`role="status"`, text `FINISHED · WAITING FOR RESULTS`) | `mode === 'race' && finished === true && phase !== 'finished'` | `.hd-show` |

All three are hidden and their cached keys reset in `updateRace(null)`
(reset path also runs from `setVisible(false)`). Solo Time Trial (`mp` false)
always hides them. The existing `.hd-race-finish` card and W21 finish copy are
unchanged and still show for both modes when finished.

`updateRaceStandings` now also keys on `finished` / `finishTime` and toggles
per-row classes:

- `.hd-race-standing.hd-finished` — row meta shows `FIN m:ss.mmm` (finish
  time via `formatRaceTime`) or `FINISHED` when no time is available.
- `.hd-race-standing.hd-away` — `connected === false`; meta `AWAY`, row
  dimmed.
- Otherwise existing `+N M` / `LAP n` behaviour. `hd-local` remains.
- Hidden/pooled rows have `hd-local`, `hd-finished`, `hd-away` removed.

`hd-race-standings` still uses the existing pooled 8 rows and `textContent`
only; `data-mp-race="net"|"pos"|"standings"` and all W21 `.hd-race-*`
selectors are untouched.

## 3. CSS (`src/ui/ui.css`, appended at end of file)

- **Results view**: `.hd-results` (centered flex + safe-area padding),
  `.hd-results-scrim`, `.hd-results-wrap` (`height:100%; max-height:100%`),
  `.hd-results-card` (flex column, `max-height:100%`, `min-height:0`,
  `overflow:hidden`, `border-radius:22px`, desktop glass blur), header,
  `.hd-results-scroll` (`flex:1 1 auto; min-height:0; overflow-y:auto;
  overscroll-behavior:contain`) with sticky `.hd-results-headrow`, rows
  (5-column grid `POS / DRIVER / TIME / BEST LAP / STATUS`), local green
  highlight + inset bar, `.hd-fin` / `.hd-dnf` badges, `.hd-results-empty[hidden]`,
  `.hd-results-note`, `.hd-results-actions` (flex row, buttons `flex:1 1 0;
  min-width:0; width:100%; min-height:48px`), `.hd-results-btn[hidden]`
  forced `display:none !important` (author display beats the `hidden`
  attribute), `.hd-results-btn.hd-busy`.
- **Mobile results**:
  - `@media (max-width: 700px)`: 8 px safe-area padding, full-width wrap,
    shorter 18 px-radius card, stacked full-width action buttons
    (`min-height:44px`), compact 5-column grid
    (`24px minmax(0,1fr) 64px 64px 62px`), ellipsized driver/time/vehicle
    cells, `overflow-wrap:anywhere` note, footer kept small.
  - `@media (max-height: 520px) and (orientation: landscape)`: 6–8 px
    safe-area padding, one-line driver cells (name + vehicle inline),
    single-row 2-column actions, `44px` button height, footer hidden, compact
    fonts/padding so the card (header + headrow + scroll list + note +
    actions) fits inside 844×390 and other short landscape viewports with the
    list scrolling internally.
  - Both blocks remove `backdrop-filter` from the scrim, card and result
    buttons (`-webkit-` prefixed too) and use near-opaque gradients so mobile
    paints stay cheap. `.hd-menu *` reduced-motion rules already zero the
    view/card transitions; an appended reduced-motion block also disables the
    new HUD overlay transitions.
- **MP HUD overlays**: `.hd-race-wreck` (center banner), `.hd-race-invuln`
  (top-center chip), `.hd-race-await` (bottom-center pill),
  `.hd-mp-toasts`/`.hd-mp-toast` (bottom-center pill with
  `[data-tone="info|good|warn|bad"]` accents and dot, hidden via
  `visibility`+`opacity` so hidden states are not read by assistive tech).
  Positioning mirrors the existing `.hd-toasts` lift at
  `(max-width:900px), (max-height:640px)` and the touch-live top column
  (`body.hd-touch-live`, with portrait offsets stacked below the standard
  toast). New `.hd-race-standing.hd-finished` / `.hd-away` styles.
- **Mobile HUD compact**: `@media (max-width:700px)` trims wreck/await/toast
  type sizes and paddings.

### Mobile QA (`scripts/qa-race-browser.mjs` `measureLayout`) notes

- Results view is only active when `showView('results')` has run; every
  visible button is a flex child of `.hd-results-actions` with
  `min-height:44px` (≥ the 38 px QA floor), `width` full card width when
  stacked or equal split when landscape; `[hidden]` rematch occupies no space.
- All interactive controls sit inside `.hd-results-card` (pinned outside the
  scroll area), inside `.hd-results-wrap` (`height:100%` of the padded view),
  so they stay inside the viewport on 844×390 and 390×844 without scrolling
  the page; long strings ellipsize or wrap so `scrollWidth <= innerWidth`.
- The list itself scrolls inside `.hd-results-scroll` (`min-height:0`), not
  the page/view.
- No `position: fixed` or viewport-escaping decorations are used in the
  results view; safe-area insets are applied via `env()`.
- Transitions on the results card are opacity/translate/scale only
  (0.34–0.46 s); once `settle()` finishes, layout is at final geometry and
  buttons measure at their full 44–48 px height.

## 4. Accessibility / safety

- No `innerHTML` with dynamic data: results rows, standings, toasts and
  overlay text use `textContent` / DOM creation only. The only static
  `innerHTML` touched in `hud.ts` remains `raceFinishHintEl` (`<kbd>` markup
  with fixed strings) and the constructor template.
- New dialog carries `aria-label="Race results"`, list has
  `aria-label="Final standings"`, note is `role="status" aria-live="polite"`.
- Rematch button uses native `disabled` + `aria-busy` while pending; hidden
  for guests via `hidden` + CSS `display:none`.
- Focus trap (`Menus.onKeyDown`) and `inert`/`aria-hidden` toggles iterate
  `VIEWS`, so `results` is covered automatically.
- W21 selectors/views/actions remain intact: `data-view="title|pause|leave|settings|garage|multiplayer|gameover"`
  (plus `results`), `.hd-race.hd-active.hd-race-online`, `data-mp-race="net"|"pos"|"standings"`,
  solo `data-race` hooks, `data-action` values (`mp-rematch`, `mp-leave`,
  `leave-cancel`, `leave-confirm`, etc.).

## 5. Wiring main.ts must add (not edited here)

Per `docs/handoffs/W22-backend.md` §9 and `docs/handoffs/W22-net.md` §8:

1. **Results overlay** — add `onResults` to the `new RaceClient(...)`
   callbacks:
   ```ts
   onResults: (standings) => {
     menus.showMultiplayerResults(standings, { localId: mp.currentPlayerId });
   },
   ```
   Net calls `onLobby(finished)` immediately before `onResults`, so the host
   default (`isMpHost()` on `mpLobbyView`) and `localId` default are already
   correct; passing `localId` explicitly is still recommended. If main tracks
   host state itself, pass `host: <boolean>` instead.
2. **Hiding results** — call `menus.hideMultiplayerResults()` from
   `leaveMultiplayer()` / `quitToTitle()` / `onMultiplayerPhase('idle')` (and
   the `mpInWorld` exits) as a defensive clear; `setMultiplayerLobby` with a
   non-`finished` phase and `showTitle` already clear it. Do **not** call
   `hideMultiplayerResults()` on `onResults`/`getHudData()` updates.
3. **Leave / rematch buttons** — no change needed: results `mp-leave` uses
   `cb.onRaceLeave` (already `leaveMultiplayer()`), and results `mp-rematch`
   calls `cb.onRaceRematch` (already `mp.sendReturnLobby()`). Lobby `mp-rematch`
   is unchanged.
4. **Escape / leave confirm** — keep `input.onPause = togglePause` and
   `togglePause`'s `mpInWorld → openMpLeaveConfirm()` branch; do not open pause
   for results. The cancel path (`handleResumeRequest` → `closeMpLeaveConfirm`
   → `menus.hide()`) returns to results automatically. While
   `menus.isResultsOpen()` the world must stay non-driving: `mp.controlsLocked()`
   already returns `true` in results (and `mp.isResultsActive` is exposed); if
   main gates touch/input explicitly, use `menus.isResultsOpen() || mp.isResultsActive`.
5. **HUD feed** — keep calling `hud.update(...)` with `race: currentRaceHud()`
   (`mp.getHudData()` while `mpInWorld`) every frame/during the overlay;
   `getHudData()` now supplies `respawning`, `invulnSeconds`, `finished`,
   `finishTime`, `connection`, `latencyMs`, `roomCode` and result-aware
   `standings`, which drive the new HUD overlays/rows with no extra wiring.
   `hud.setVisible(false)` (`exitMultiplayerWorld`) clears them.
6. **Event toasts / damage flash** — add `onEvent` to the `RaceClient`
   callbacks and forward local events; one compact pattern:
   ```ts
   onEvent: (ev) => {
     const localId = mp.currentPlayerId;
     const isLocal = 'id' in ev && localId !== null && ev.id === localId;
     switch (ev.type) {
       case 'damage':
         if (isLocal) hud.flashMultiplayerDamage(ev.amount);
         break;
       case 'wreck':
         if (isLocal) hud.notifyMultiplayerEvent({ type: 'wreck', isLocal: true });
         break;
       case 'lap':
         if (isLocal) {
           hud.notifyMultiplayerEvent({
             type: 'lap',
             isLocal: true,
             lap: ev.lap,
             totalLaps: menus.getMpLaps(),
           });
         }
         break;
       case 'finish':
         if (isLocal) {
           hud.notifyMultiplayerEvent({ type: 'finish', isLocal: true, position: ev.position });
         }
         break;
       case 'wrongWay':
         if (isLocal && ev.wrongWay) {
           hud.notifyMultiplayerEvent({ type: 'wrongWay', isLocal: true });
         }
         break;
       case 'playerJoined':
         hud.notifyMultiplayerEvent({ type: 'playerJoined', name: ev.name });
         break;
       case 'playerLeft':
         hud.notifyMultiplayerEvent({ type: 'playerLeft', name: ev.name });
         break;
       case 'hit':
         // optional impact sparks/audio; server follows with `damage` events —
         // do not flash twice (HP/flash feedback comes from `damage`).
         break;
       default:
         break; // respawn / raceEnd handled by HUD data + onRespawn/onResults
     }
   },
   ```
   `RaceHitEvent` has no `id` (it uses `attacker`/`target`), so the
   `'id' in ev` guard above keeps `isLocal` false for hits; adapt if you
   drive directional flashes from hit/attacker offsets (`ev.nx`/`ev.nz`).
   If `onEvent` is also used for `raceEnd`, ignore it in the UI layer —
   `onResults` already opens the results view.
7. **Respawn** — `onRespawn(info)` needs no UI call: the invuln chip and wreck
   banner are driven by `getHudData()` (`invulnSeconds`, `respawning`). Main
   still owns the pose snap, velocity zeroing and `restoreBoost` handling
   (W22-net §8). Optional: call `hud.clearMultiplayerToast()` if a stale wreck
   toast should disappear immediately on respawn.
8. **Solo Time Trial** — unchanged: `race.getHudData()` never sets `mode:'race'`,
   so all W22 MP overlays/toasts stay hidden and W21 solo selectors behave as
   before.

## 6. Limitations / open items

- No browser QA or visual run was performed in this scope; CSS layout was
  reasoned against `scripts/qa-race-browser.mjs` (`measureLayout` thresholds,
  844×390 and 390×844 viewports, `settle()` animations). Run the mobile and
  race QA suites after main wiring lands to confirm real rendering.
- **main.ts wiring (§5) is pending** — until it lands, `onResults`/`onEvent`
  never fire and the results view/MP overlays will not appear in a live
  session (all methods/selectors exist and type-check).
- The results REMATCH pending fallback (4 s) is a client-side retry guard only;
  the server remains authoritative (`not_host` / `bad_message` errors surface
  through `onError` → `setMultiplayerNotice`/results note). No results-reason
  copy (`resultsReason`) is shown in the results view.
- Guest "waiting for host" is passive copy only; there is no auto-close timer
  — the lobby/phase update (`setMultiplayerLobby` with `lobby`/`countdown`)
  closes results and returns to the lobby flow.
- `notifyMultiplayerEvent` does not debounce repeated `wrongWay` events; main
  should only forward the `wrongWay: true` edge (RaceClient already emits
  state changes).
- Results list renders all rows returned (server cap ≤ `MAX_PLAYERS`); the HUD
  standings panel keeps its existing 8-row pool. Very long names are capped at
  24 chars in the results view and visually ellipsized in the HUD.
- Ghost/translucent car rendering, wreck smoke/fire, impact sparks/audio,
  authoritative HP feeding the car durability runtime, collision reporting,
  and boost restore remain main/world/net responsibilities (see
  `docs/handoffs/W22-net.md` §8). The UI provides only the GUI overlays,
  standings/status badges, toasts and screen/card damage FX.
- Worktree contains concurrent uncommitted W22 changes from other agents
  (`src/net/**`, `src/shared/race-rules.ts`, `worker/race-room.ts`,
  `docs/TASKS.md`, other handoffs); this work did not modify or revert them.
