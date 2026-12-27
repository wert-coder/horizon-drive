# Mobile Touch Controls and Maps — future milestone plan

Status: **planned 2026-12-27 from the user's request** ("add proper control in
proper side in mobile and also maps in mobile device ... also add in plan
accordingly"). Planning only: no game code changed. Branch:
`docs/surroundings-overhaul`. Deliverables: this plan plus the matching
entries in `docs/PLAN.md` (PLAN M9), `docs/TASKS.md` (`MB-*`), `docs/STATE.md`,
`docs/ARCHITECTURE.md`, `docs/QA.md` and the cross-references in
`docs/plans/hud-ui-overhaul.md` (PLAN M7).

Goal: on phones and tablets every driving control sits on the **correct side
for the thumb that uses it**, at a readable and reachable size, respecting
notches/safe areas and both orientations — and a **map is always available on
mobile** in every mode, with a full map sheet for looking around.

Hard constraints:

- No new npm dependencies; no runtime network calls; procedural/vector map
  drawing only (no tiles, no downloaded assets).
- Keep every existing QA selector, aria-label, `data-touch` value, `data-tap`
  value and state class working: `.hd-touch.is-enabled/.is-live`, `.hd-tbtn`,
  `[data-touch="left|right|gas|brake|drift|boost|horn"]`,
  `[data-tap="camera|pause"]`, `body.hd-touch-enabled`,
  `body.hd-touch-live`, `.hd-bl`, `.hd-map-canvas`, `.hd-map-mode`,
  `__HD__.snapshot().touchActive` and `MapDebug`.
- No change to input **mapping** or physics: left button = steer left, right
  button = steer right, GAS/BRAKE/BOOST/DRIFT/HORN keep their actions; only
  placement, sizing, layout, map and presentation change.
- Works with the HUD/UI/UX "Pit Board" direction (flat opaque ink boards,
  hairline rules, vermilion pressed signal, no `backdrop-filter`, no glow) —
  this plan removes the glass/dark-glass styles from the touch overlay as
  part of MB-01.
- Must keep HUD/menus clear: zero overlaps between touch controls, map,
  speed/health tower, mode strip, toasts, clock and utility buttons at the
  reference viewports, both hands.

## 0. Relationship to the other plans

- **HUD/UI/UX Overhaul (M7, PLAN M7)** owns the design system, Settings,
  menus, HUD shell, minimap system and touch polish phases. This plan
  supplies the detailed touch-control and mobile-map specifications that M7
  Phase 2, 5 and 6 already point to; MB phases land inside those UIX phases
  (mapping in §8) unless UIX is split differently.
- **Surroundings Overhaul (M6, PLAN M6)** adds the region tint layer under
  the map raster and a shared palette. The mobile map reuses that cached
  layer unchanged.
- **Road Character & Air-Time (M8, PLAN M8)** adds no touch controls; the
  air-time toast uses the same reserved toast slot, never the thumb zones.
- **Performance Optimization (M10, PLAN M10)** budgets the compact map
  redraw, DPR caps, cached map rasters and CSS `backdrop-filter` removal.
- **Rendering & Visuals Overhaul (M11, PLAN M11)** is WebGL-only: it does
  not change DOM selectors, HUD layout, touch controls or the map. M9's
  reduced-motion setting is read for pulsing light effects/static grain;
  bloom, volumetric light and colour grading stay off on `mobile`.
- **W22 / multiplayer**: multiplayer is race-only on Ring; the compact map
  shows rivals, and the Map Sheet is available only before/after an active
  race (no pause while racing).

## 1. Current state (audited 2026-12-27, W22 worktree)

- `src/ui/touch.ts` builds a fixed DOM: `.hd-touch-steer` (two circle
  buttons), `.hd-touch-pedals` (aux row BOOST/DRIFT/HORN above BRAKE/GAS),
  `.hd-touch-top` (camera + pause). Detection: `?touch=1`, touch points,
  coarse pointer, hover none, or `innerWidth <= 820`.
- `src/ui/ui.css` positions: steering bottom-left
  (`left: safe-left + 16`, `bottom: safe-bottom + 20`, buttons
  `clamp(60px, 15.5vh, 76px)`); pedals bottom-right; aux buttons
  `clamp(48px, 12vw, 56px)` × `clamp(38px, 10vh, 44px)` (below 44–48 px in
  landscape); utility row **top-left at `safe-top + 92px`** (under the clock,
  not opposite it); 54 `backdrop-filter` declarations and 43 `blur()`
  usages in `ui.css` (glass styling) plus 4/4 in `src/game/sprint.css`.
- While touch driving is live, `body.hd-touch-live .hd-bl { display: none }`
  hides the minimap on **all** touch devices except Horizon Ring race;
  `.hd-drift` and `.hd-hint` are hidden too; speed/health move top-right.
- `index.html` viewport:
  `width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no,
  viewport-fit=cover` — pinch zoom is blocked everywhere.
- Minimap (`src/ui/hud.ts`): 440×440 backing canvas, static world raster
  cached by key (`MapDebug` revision/cache fields), redraw throttled at
  `MAP_INTERVAL_MS = 40` ms, gauge canvas DPR capped at 2.5; dynamic source
  hooks for Endless ribbon; Ring fills loop outline/gates.
- Safe-area insets are used in many rules via `env(safe-area-inset-*)`, but
  several fixed pixel offsets (e.g. utility top offset `92px`, toast top
  `158px`/`278px`) ignore safe areas.
- Audit measurements (`docs/plans/hud-ui-overhaul.md` §3.10): portrait
  steering 2×~78 px, GAS 92 px, BRAKE ~52 px, aux 56×44 px; landscape
  (844×390) aux 56×39 px, steering 60 px, GAS ~72 px, camera/pause 44 px;
  speedometer 104–112 px unreadable; map hidden.

## 2. Layout system — zones, sides and sizes

### 2.1 Principles

1. **Thumbs own the bottom corners.** Steering is bottom-left and pedals
   bottom-right in the default **right-handed** layout (left thumb steers,
   right thumb accelerates/brakes like a gamepad's triggers). Aux driving
   buttons (BOOST, DRIFT, HORN) sit in the right thumb's upward arc directly
   above the pedals. A **Left-handed** setting mirrors the two thumb clusters
   horizontally (steering bottom-right, pedals+aux bottom-left); info
   clusters never move.
2. **Glanceable info owns the top.** Clock top-left; camera + pause utility
   pair top-right; compact map top-left directly under the clock; speed/
   health tower top-right directly under the utility pair. Mode strip sits
   top-centre between the left and right top clusters in landscape and as a
   full-width row under the top row in portrait.
3. **The centre stays open.** No persistent HUD element and no touch control
   in the central driving band; only a momentary toast/alert line in its
   reserved slot beneath the map/tower block.
4. **Every measurement is a token**, not a breakpoint patch: `--hd-safe-*`,
   `--touch-gutter`, `--touch-steer`, `--touch-gas`, `--touch-brake`,
   `--touch-aux-w/h`, `--touch-util`, `--touch-map`. HUD scale S/M/L scales
   the tokens, floored at the minimum target sizes in §2.3.
5. **Safe-area tokens are testable.** Define `--hd-safe-top/right/bottom/left`
   defaulting to `env(safe-area-inset-*)`; every HUD/touch/map offset
   consumes the tokens. QA can simulate notched devices by overriding the
   four custom properties.

### 2.2 Zone grid (reference 390×844 portrait, 844×390 landscape)

Portrait (390×844, right-handed):

```
┌──────────────────────────────────────────┐ ← --hd-safe-top
│ [10:31]                    [cam 48][⏸ 48]│  top row (y = safe+8..+56)
│ ┌────────┐        ┌────────────────────┐ │
│ │  MAP   │        │ HEALTH ▓▓▓▓▓▓ 100% │ │  map 104×104 left, under clock
│ │ 104    │        │  0 KM/H        N   │ │  tower right, under utility
│ │  tap ⤢ │        │ BOOST [####----]   │ │  (both start top row + 8)
│ └────────┘        └────────────────────┘ │
│       (ModeStrip full-width row only in  │  Sprint/Ring/MP: y = top+8,
│        Sprint / Ring / MP modes)         │  height 64–72, full width
│            [ toast / alert slot ]        │  info block bottom + 8..+40
│                                          │
│          open road / car view            │  no persistent HUD here
│                                          │
│                   [BOOST][DRIFT][HORN]   │  aux 56×48 ×3, gap 8, right
│  (◀)  (▶)          (BRAKE)   (GAS)       │  steer 72×72 ×2 left; brake 60,
│                                          │  gas 88 right (bottoms = safe+12)
└──────────────────────────────────────────┘ ← --hd-safe-bottom
```

Landscape (844×390, right-handed, iPhone-class side insets 47 px):

```
┌───────────────────────────────────────────────────────────────┐
│ [10:31]        [ SPRINT STRIP 64–72 ][center]      [cam 48][⏸ 48]│  top row 8..56
│ ┌─────┐                                           ┌───────────┐ │
│ │ MAP │                                           │  TOWER    │ │  map 96 left,
│ │ 96  │                                           │  ~150×92  │ │  top 64..160
│ └─────┘                                           └───────────┘ │
│                                        [BOOST][DRIFT][HORN]    │  aux 56×48, gap 8
│  (◀) (▶)                               (BRAKE)  (GAS)          │  steer 60×60 left;
│                                                                │  brake 56, gas 76 right
└───────────────────────────────────────────────────────────────┘
```

- Left-handed (`body[data-touch-hand="left"]`): the steering cluster and the
  pedals+aux cluster swap horizontal sides; map left/tower right stay put
  (map bottom 160 vs pedals top ≥ 227 gives ≥ 67 px clearance in landscape;
  in portrait the swap has > 300 px vertical separation).
- Small landscape (667×375, safe 0): map 88, tower ~140×84, aux 52×48 ×3,
  gas 72, brake 52, steer 56 ×2 — all zones still clear (verified by
  `qa:ui`).
- Tablet portrait 768×1024: M tokens scale up one step (L) capped so thumb
  clusters stay within the bottom ~30% and the map ≤ 128 px; tablet landscape
  1024×768: gas 88, brake 64, steer 72, aux 60×52, map 116, tower 168.

### 2.3 Size and spacing tokens

| Element | S | M (default) | L | Floor rule |
|---|---|---|---|---|
| Steering (each circle) | 60 portrait / 56 landscape | 72 / 60 | 82 / 68 | ≥ 56 visual, full circle tappable |
| GAS | 68 / 64 | 88 / 76 | 100 / 88 | ≥ 64 circle |
| BRAKE | 54 / 50 | 60 / 56 | 68 / 62 | ≥ 50 circle |
| BOOST / DRIFT / HORN | 52×48 | 56×48 | 64×52 | width ≥ 52, **height ≥ 48**, gap ≥ 8 |
| Camera / Pause | 48×48 | 48×48 | 52×52 | **≥ 48×48** |
| Map tile | 88×88 (short landscape) / 96 portrait | 96 landscape / 104 portrait | 112 | ≥ 88 visual; whole tile is one tap target |
| Tap target floor | — | — | — | any interactive element ≥ 44×44 CSS px; driving primaries ≥ 48×48 |
| Spacing | 8 | 8–10 | 10–12 | ≥ 8 px between target edges; optional invisible hit padding ≤ 4 px without overlapping the neighbour |

Portrait clusters (M): steering 72+10+72 = 154 wide; pedals row 60+8+88 =
156 wide; aux row 3×56 + 2×8 = 184 wide right-aligned above the pedals. On a
360 px-wide phone reduce aux width to 52 (3×52 + 16 = 172) and steering to
64 (64+8+64 = 136): 136 + 172 + 2×12 gutters = 332 ≤ 360, 16 px centre gap.

Landscape clusters (M): steering 60+8+60 = 128; aux 56×3 + 16 = 184; pedals
56+8+76 = 140. Bottom insets: `10 px + --hd-safe-bottom`; gutter:
`--hd-safe-left/right + 10 px`.

### 2.4 Touch DOM and class contract

Keep the existing DOM hooks and add semantic structure:

- `.hd-touch` root carries `data-hand="right|left"` (mirrors
  `body[data-touch-hand]`), and `.hd-touch-steer`, `.hd-touch-pedals`,
  `.hd-touch-aux`, `.hd-touch-pedals-row`, `.hd-touch-top` keep their class
  names (CSS rewrites positions/sizes; QA selectors stay valid).
- Add `.hd-touch-map` tile wrapper around the compact map canvas (may live
  in the HUD map board `.hd-bl` with a touch modifier, or as a sibling that
  mirrors it; `qa:roads` `MapDebug` reads `.hd-map-canvas` so the canvas
  keeps `.hd-map-canvas`). The tile is a `<button data-action="map-open">`
  in the DOM order after the utility buttons, aria-label "Open map".
- `data-touch` and `data-tap` values are unchanged. The touch overlay is
  flat Pit Board ink boards (opaque `#090b0e` at ≥ 94%, 1 px white hairline
  border, vermilion pressed fill) — no `backdrop-filter`, no gradients, no
  glow; pressed scale 0.94 removed under reduced motion.

### 2.5 Behavior improvements (MB-01 / MB-04)

- **Slide-steer**: pointerdown on either steering button captures the
  pointer on the steering cluster; sliding across the cluster midpoint
  switches to the other direction without lifting (geometric hit test
  against cached layout rects; release/cancel always clears both). Touch QA
  adds a real pointer slide left→right.
- **Per-pointer ownership**: existing Sets per action stay; add
  `pointercancel`/`lostpointercapture` cleanup (exists), plus
  `visibilitychange`, window `blur` and `orientationchange` release-all so
  no input sticks when the app backgrounds or rotates.
- **Orientation & browser chrome**: use `100dvh`/`--vh` fallback, listen to
  `visualViewport` resize for URL-bar collapse and iOS toolbars; cache rects
  on resize via rAF and re-run overlap-free layout; nothing assumes a fixed
  `innerHeight`.
- **Touch detection**: keep current heuristic + `?touch=1`; add Settings →
  Controls → "Touch controls: Auto / On / Off" (default Auto) for hybrid
  tablets; changing it rebuilds/reflows immediately (`body` class + debug).
- **Gestures & scroll**: `touch-action: none` on driving controls and the
  driving canvas; `overscroll-behavior: none` on `html, body`;
  `user-select: none`, `-webkit-touch-callout: none`; context menu and
  double-tap zoom suppressed on controls. Pinch zoom is **enabled** in menus
  and on the Map Sheet (viewport meta drops `maximum-scale=1,
  user-scalable=no` in UIX-01/MB-01) — the game canvas does not consume
  two-finger gestures.
- **Haptics**: keep the existing short press buzz (≤ 10 ms on primary
  buttons, none on holds), no new APIs beyond `navigator.vibrate` when
  present; silently skipped when unsupported.

## 3. Maps on mobile

### 3.1 Always-on compact map (every mode, both orientations, both hands)

Replace the current hide-on-touch rule with a single touch map board
(top-left under the clock, §2.2):

| Mode | Compact map content |
|---|---|
| Free Roam | North-up island crop around the player; cached road raster + region tint (M6 when available); player arrow; N marker |
| Endless Highway | Local north-up ribbon of the streamed highway samples + player arrow; mode caption `ENDLESS`; M6 region tint |
| Horizon Sprint | Route + 10 gate ticks (done/next/future), next gate highlighted vermilion, player arrow, route crop so next gate is visible |
| Horizon Ring TT / MP race | Whole closed loop fitted to the tile, start line + sector pips, player arrow, rivals in MP (distinct tag), position chip remains in the tower |
| Menus / pause / title | Map tile hidden with the HUD mic (not live) |

- Sizes: 104 px portrait, 96 px landscape (88 px on short landscape), one
  opaque board with a hairline border; tapping opens the Map Sheet (§3.2).
- Rendering: reuse the existing cached world/route rasterisation (`hud.ts`
  `MapDebug` cache keyed by topology/profile/region revision) into a new
  **compact map painter** shared by desktop minimap, touch tile and Map
  Sheet. Static chrome and marker sprites are pre-rendered once to offscreen
  canvases (no per-frame `shadowBlur`, gradients created once, no string
  building beyond cached labels). Backing store = CSS size × `min(DPR, 2)`
  (≈ 192–208 px). Redraw only when driving is live and at most every 80 ms
  and only if the player moved > 1 m, heading turned > 2°, the next gate/
  sector changed or a rival moved > its quantisation; zero draws while
  paused/menu/map sheet closed. No per-frame allocations in the draw path.
- Mode-aware layers draw from the same shared metadata as the desktop
  minimap (`Roads`/`Circuit`/`Sprint` course/Ring outline/Endless samples)
  so gates/sectors/markers never disagree between tile and sheet.

### 3.2 Map Sheet (expand)

- **Open**: tap the map tile (or `M`? not needed on touch) — the sheet
  replaces the driving HUD with a large opaque map sheet over a solid dim
  layer, sized inside the safe frame (`min(92vw, 720px)` ×
  `min(84dvh, 720px)`), with a 48×48 close button top-right, the mode
  caption, a scale bar, north marker and a compact legend.
- **Single-player modes**: opening the sheet pauses the simulation (same
  pause state as the Pause menu, but showing the map sheet instead of the
  Pause card: Resume/close returns to driving; no mode switching here).
  Touch controls are hidden while the sheet is open.
- **Multiplayer**: during an active race the compact tile is visible but
  not expandable (`aria-disabled="true"`, no sheet); the Map Sheet is
  available in lobby/pre-race/waiting states (and after results), never
  pausing a live race.
- **Content**: the same map as the compact tile at a larger crop — Free Roam
  island crop, Endless ribbon around a pinned player, Sprint route + gates,
  Ring loop + sectors/start, MP loop + all cars; M6 region tint when
  available.
- **Interaction**: pan by drag (single pointer) or one-finger drag with
  inertia off; pinch zoom (two pointers) and +/− buttons; double-tap zoom ×2
  around the point; recenter button; zoom range 0.6×–4× of the fitted view;
  pinch/scroll never leaks to the page; keyboard `Esc` closes and `+/-/0`
  work when a keyboard is attached; focus returns to the map tile on close.
- **Pause menu entry**: Pause → Map opens the same sheet (single-player and
  MP pre-race).
- **Performance**: the sheet draws from the same cached rasters (crop +
  transform, no re-rasterisation per frame); pan/zoom redraws at pointer
  rate but ≤ 30 Hz and allocates nothing; sheet closed → no drawing.

### 3.3 Map data/debug hooks and QA selectors

- Keep `.hd-bl`, `.hd-map-canvas`, `.hd-map-mode` and `getMapDebug()`
  (`MapDebug`) semantics; add `mapSurface: 'desktop' | 'touch-tile' |
  'sheet'`, `compactDraws`, `sheetOpen`.
- Add `__HD__.touchLayout()` returning
  `{ hand, orientation, viewport: {w,h}, safe: {t,r,b,l}, targets:
  [{ id, x, y, w, h, hitW, hitH }], overlaps: [{ a, b, area }], map:
  { visible, x, y, w, h, expanded, draws }, errors: [] }`.
- Snapshot additions: `touchHand`, `touchMapVisible`, `mapExpanded`.
- New settings keys are additive with defaults (existing v2 settings
  migrate; add v3 only if a structural change is needed): `touchHand:
  'right' | 'left'` (default `'right'`), `touchControls: 'auto' | 'on' |
  'off'` (default `'auto'`).

## 4. Settings additions (Controls section)

| Setting | Options | Default | Notes |
|---|---|---|---|
| Touch layout | Right-handed / Left-handed | Right-handed | Mirrors steering ↔ pedals+aux; live preview thumbnails in Settings (paper cards) |
| Touch controls | Auto / On / Off | Auto | Auto = current detection; On forces for hybrid tablets; Off hides even with touch |
| HUD scale (M7) | S / M / L | M | Applies to touch tokens and map/board sizes with §2.3 floors |

High contrast and reduced motion (M7) apply to touch buttons and the map
(static chevrons/colors, no pulse).

## 5. Modules

| Module | Ownership | Change | Risk |
|---|---|---|---|
| `src/ui/touch.ts` | UI | Zone-based DOM (keep hooks), `data-hand`, slide-steer on the steering cluster, release-all on blur/visibility/orientation, touchControls override, calls map tile open callback, layout cache + debug report | Medium |
| `src/ui/ui.css` | UI | Replace touch block with tokenised zone layout (no `backdrop-filter`/blur/glow), safe-area tokens `--hd-safe-*`, orientation/hand rules, map tile + sheet styles | Medium–High (touch CSS still shares ui.css; old selectors preserved) |
| `src/ui/hud.ts` | UI | Compact map painter (shared with sheet/desktop), map tile canvas DPR cap/redraw gating, Map Sheet overlay (pan/zoom/recenter/close), `MapDebug` additions, touch layout hook pass-through | Medium–High |
| `src/ui/menus.ts` | UI | Settings → Controls rows (Touch layout, Touch controls) + Pause → Map entry; sheet focus management | Low–Medium |
| `index.html` | shell | Remove `maximum-scale=1, user-scalable=no` from viewport meta (with UIX-01); add `overscroll-behavior` via CSS | Low |
| `src/save/save.ts` | systems | Additive settings fields + defaults/migration | Low |
| `src/main.ts`, `src/core/types.ts` | orchestrator | Wire settings → body attributes/classes (`data-touch-hand`), map sheet pause semantics (single-player pause only; never in MP race), `__HD__.touchLayout()`, snapshot fields | Medium |
| `scripts/qa-mobile.mjs`, `scripts/qa-ui.mjs` (new), `package.json` `qa:ui` | QA | Update touch assertions (map visible, target sizes, hand swap, slide-steer, resets), new layout matrix suite, screenshots | Medium |
| `src/game/sprint.css`, `src/ui/ui.css` remaining blur filters | UI/perf | Remove glass/blur from overlays (shared with UIX/PF) | Low |

No changes in `src/vehicle/*`, `src/camera/*`, `src/world/*`, `worker/*`,
`src/net/*` or `src/shared/race-rules.ts`.

## 6. QA plan

Extend `qa:mobile` and add `qa:ui` (Node + Chromium via Playwright, like
`qa:garage`/`qa:circuit`; no new deps):

**Viewports**: 360×640, 390×844, 414×896 (portrait); 667×375, 844×390
(landscape); 768×1024, 1024×768 (tablet). Run driving layouts with simulated
safe-area tokens for notch (top 47, bottom 34 portrait; left/right 47, bottom
21 landscape) and with zero insets.

**Checks (per viewport × hand × mode where relevant)**:

1. Sizes: every visible driving button meets the §2.3 floor (steer ≥ 56,
   GAS ≥ 64, BRAKE ≥ 50, aux height ≥ 48, camera/pause ≥ 48, map tile ≥ 88);
   spacing ≥ 8 px; no target exits the safe frame.
2. Sides: right-handed → steering cluster bottom-left, pedals+aux
   bottom-right, utility pair top-right, map top-left under clock, tower
   top-right under utility; left-handed → the two thumb clusters swap and
   nothing else moves; both orientations verified. Controls stay in the
   bottom reach band (steer/pedal bottoms within safe-bottom + 24; no driving
   button above 60% viewport height in portrait / 78% in landscape).
3. Overlaps: rectangle intersections = 0 (≥ 4 px clearance) among clock,
   utility, map tile, tower, mode strip, toast/alert slot, steering cluster,
   aux row, pedals; and between HUD clusters and touch controls.
4. Map: visible (`display !== none`, pixel sample non-blank, ≥ 88 px) in
   Free Roam, Endless, Sprint, Ring TT and MP race in both orientations and
   both hands; backing store ≤ `CSS × min(DPR, 2)`; draw counter increases ≤
   throttle while driving and stays 0 while paused/sheet closed.
5. Map Sheet: tap tile opens sheet in single-player → sim pauses
   (`mode === 'paused'` semantics), sheet inside safe frame, close (48×48)
   resumes; pan/zoom/recenter/+− change the view and recenter restores;
   legend + scale + north present; `Esc` closes and focus returns to tile;
   in MP race tile is `aria-disabled` and does not open; Pause → Map opens
   the same sheet; pinch zoom works in Settings and the sheet (viewport meta
   allows zoom).
6. Input: real pointer holds on left/right/gas/brake/boost/drift/horn and
   camera/pause still drive the same telemetry; simultaneous
   left+gas+drift+boost; slide-steer left→right swaps steering without
   releasing; `pointercancel`, `blur`, `visibilitychange` and orientation
   change clear all holds and `is-down`; rotating portrait↔landscape three
   times leaves no overlap/stuck input.
7. Debug/hooks: `__HD__.touchLayout().errors.length === 0`; snapshot
   `touchHand`/`touchMapVisible`; `getMapDebug()` cache fields stable and
   region-mode rendering still passes `qa:roads`.
8. Screenshots: 390×844 right/left, 844×390 right/left, Map Sheet, Sprint
   and Ring TT portrait/landscape, MP race portrait.
9. Existing suites: `qa:mobile` (updated assertions), `qa:pov` (camera
   button), `qa:race` (MP mobile flow), `qa:circuit`, `qa:sprint`,
   `qa:endless`, `qa:roads` (map debug/cache), `qa:visual`, `qa`: all pass
   with 0 console issues.

## 7. Risks and mitigations

| Risk | Why it hurts | Mitigation | Verification |
|---|---|---|---|
| CSS edits break existing touch QA selectors | `qa:mobile`/`qa:pov`/`qa:race` fail | Keep DOM hooks/classes/attributes; rewrite layout via tokens/classes, not renamed hooks | `qa:mobile`, `qa:pov`, `qa:race` every phase |
| Overlaps return at new viewports/notches | Buttons unreachable or HUD hidden | Single zone-grid layout + safe-area tokens; no per-breakpoint patches; layout debug report; automated intersection check | `qa:ui` matrix + screenshots |
| Landscape height too small (375–390 px) | Tower/aux/pedals collide | Token floors & compact landscape sizes (§2.2), ModeStrip width clamp, short-height media only tweaks tokens | `qa:ui` 667×375 + 844×390 (notch) |
| Map rendering cost / battery | Canvas redraw every frame hurts phones | Cached rasters + offscreen sprites, 80 ms throttle, movement threshold, DPR cap 2, zero draws when hidden | `qa:perf`, map draw counters in `qa:ui` |
| Map Sheet pauses/changes MP flow | Could desync or stall a race | Sheet never pauses/suspends an active MP race (disabled tile); single-player uses existing pause state | `qa:race`, `qa:ui` |
| Left-handed mirroring confuses hit testing | Wrong button pressed | Mirror only via CSS/rect cache recompute; geometric slide-steer uses cached rects; buttons keep `data-touch` identity | slide-steer + hand swap checks |
| Pinch zoom re-enabled breaks driving | Page zoom during steering | `touch-action: none` on controls/canvas, zoom only in menus/sheet | gesture checks in `qa:ui`/`qa:mobile` |
| Orientation/background leaves stuck inputs | Car keeps steering/throttling | Release-all on blur/visibility/orientationchange + pointercancel; rebuild on resize | automated reset checks |
| Vision/accessibility regressions | Unreachable controls or unlabeled map | aria labels on all buttons + map tile/sheet, focus restore, contrast tokens, reduced motion removes scale animation; no colour-only state for gates | `qa:ui`, `qa:pov`, manual pass |

## 8. Phases (mapped to UIX phases where they overlap)

Each phase runs `npm run check`, `npm run check:worker`, `npm run build`, the
listed QA suites and the full serial matrix before merge approval; docs and
handoff updated. Where a phase lands inside a UIX phase, the combined change
still passes both lists.

| Phase | Lands with | Scope | Exit criteria | Required QA |
|---|---|---|---|---|
| **MB-00 — Planning approval** | UIX-00 | This plan + cross-links (docs only) | Decisions recorded, plan approved with mockup sign-off | Docs only |
| **MB-01 — Layout tokens, hand setting, always-on compact map** | UIX-01 / UIX-02 | `--hd-safe-*` and touch size tokens; `touch.ts` zone DOM + `data-touch-hand` + slide-steer + release-all + touchControls setting; flat Pit Board touch CSS (remove blur/gradients); utility pair top-right; map tile always visible on touch with shared compact map painter (DPR cap, throttle); remove viewport zoom block; `__HD__.touchLayout()`, `qa:mobile` updates, `qa:ui` skeleton | Controls on the correct sides with sizes ≥ floors and zero overlap on 390×844 and 844×390 (both hands); map visible and live in every driving mode; hand swap works and persists; no blur in touch overlay | `qa:mobile`, `qa:ui` (initial), `qa:roads`, `qa:pov`, `qa`, `qa:visual`, `qa:aaa`; full matrix |
| **MB-02 — Full HUD grid + mode panels on touch** | UIX-02 / UIX-03 | Mode-aware grid: ModeStrip (portrait row / landscape centre), tower top-right under utility, toast/alert reserved slot; HUD scale S/M/L on touch; safe-area notch simulation; portrait/landscape tablet tokens; complete overlap matrix | Zero overlaps across 6 viewports × 2 hands × Free Roam/Endless/Sprint/Ring TT/MP; min font 11 px on HUD; target floors hold at S/M/L | `qa:ui`, `qa:mobile`, `qa:damage`, `qa:endless`, `qa:sprint`, `qa:circuit`, `qa:race` (mobile), `qa:visual`, `qa:pov`; full matrix |
| **MB-03 — Map Sheet + mode map layers** | UIX-05 | Map Sheet (open from tile / Pause → Map), pan/zoom/recenter/legend/scale/north, single-player pause semantics, MP race disabled; map layers for all modes incl. MP rivals; M6 region tint hook; cached raster reuse and draw counters | Sheet fits every viewport/safe area; pause/resume correct; MP race unaffected; map layers match desktop minimap markers; draw budget holds | `qa:ui`, `qa:mobile`, `qa:roads`, `qa:sprint`, `qa:circuit`, `qa:endless`, `qa:race`, `qa:visual`, `qa:perf`; full matrix |
| **MB-04 — Touch feel & device polish** | UIX-06 | Hit padding, slide-steer tuning, haptics, URL-bar/visualViewport handling, orientation/background resets, hybrid touch toggle, tablet sizes, landscape/short viewport polish, physical-device checklist (iOS Safari + Android Chrome) recorded in handoff | Real-input checks pass on all viewports; no stuck inputs after rotation/background; physical device pass notes recorded | `qa:mobile`, `qa:ui`, `qa:pov`, `qa:garage`, `qa:race`, `qa:sprint`, `qa:circuit`, `qa:visual`, `qa:perf`; full matrix |
| **MB-05 — Accessibility, final polish, release prep** | UIX-07 | Map tile/sheet keyboard/gamepad activation + focus restore, aria labels/live text for next gate/sector, contrast/high-contrast verified on touch, reduced motion removes press scale/animations, final screenshots, docs/handoff/release prep per `docs/RELEASES.md` | Full serial matrix green with 0 console issues; accessibility + layout checks green; manual device checklist signed off; live QA green after approved deploy | Full serial matrix incl. `qa:ui`, `qa:mobile`, `qa:perf`, `qa:race`; live QA after approval |

---

## 9. Decisions recorded (2026-12-27)

1. **Default sides**: right-handed layout = steering bottom-left, pedals +
   aux (BOOST/DRIFT/HORN) bottom-right, camera + pause top-right, clock
   top-left, compact map top-left under the clock, speed/health tower
   top-right under the utility pair, mode strip top-centre (landscape) or
   full-width row under the top row (portrait). **Left-handed setting**
   mirrors only the two thumb clusters.
2. **Touch sizes**: primary steering/pedals ≥ 56 px (GAS ≥ 64/BRAKE ≥ 50),
   aux row ≥ 52×48, utility ≥ 48×48, map tile ≥ 88 visual; ≥ 8 px spacing;
   every target ≥ 44×44 CSS px. HUD scale S/M/L scales tokens with these
   floors.
3. **Map always on mobile**: compact map visible in every driving mode and
   both orientations (replaces the hide-on-touch rule); tap opens a
   full Map Sheet. Single-player sheet pauses; multiplayer race tile is
   disabled (no pause during race); Pause → Map opens the sheet.
4. **Map rendering**: reuse cached world/route rasters + pre-rendered
   offscreen sprites, DPR cap 2, 80 ms throttle with movement threshold, zero
   draws when hidden — no per-frame allocations.
5. **Keep all existing selectors/hooks** (`data-touch`, `data-tap`,
   `.hd-*` classes, `MapDebug`); new hooks are additive (`data-touch-hand`,
   `__HD__.touchLayout()`, snapshot fields).
6. **Pinch zoom is re-enabled** (viewport meta) in menus and the Map Sheet;
   driving controls/canvas stay `touch-action: none`.
7. **Touch overlay adopts the Pit Board styles** and drops all
   `backdrop-filter`/blur/gradients; shares the UIX token layer.
8. **Testing**: extend `qa:mobile`, add `qa:ui` layout matrix with safe-area
   simulation and both hands; all phases pass the full serial matrix before
   merge approval.
9. **Approval status**: planning only; implementation starts with the UIX
   mockup sign-off (MB-01 lands with UIX-01/02). No new dependencies.
