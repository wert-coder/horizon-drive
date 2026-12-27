# HUD and UI/UX Overhaul — audit and proposed direction

Status: **audit complete, proposed design direction — awaiting your approval.**
Planning only: no game/UI code has been changed. Branch
`docs/surroundings-overhaul` (from `main` at `bdf3034`, v0.7.0 + W21 merged;
W22 results/rematch UI is still in flight on `feat/v0.8-w22`).

Scope: title screen, garage, pause, settings, Game Over, Sprint finish card,
in-game HUD (speed, gear, damage, boost, timers, laps/sectors, gate arrow),
minimaps, prompts/notifications, and touch controls — plus the multiplayer
lobby and the W22 results/rematch overlay so the whole interface shares one
system.

---

## 1. How this audit was done

- Built the current `main` app (`w21-worktree` build), served it locally,
  and drove it in headless Chromium at **1440×900**, **1280×720**,
  **390×844 (touch portrait)** and **844×390 (touch landscape)**.
- Captured and reviewed: title, settings (top/bottom), garage, Free Roam
  HUD (day, night, driver camera, critical damage), pause, Game Over,
  Horizon Sprint HUD + finish + pause, Endless HUD (day/night/pause), Time
  Trial racing + pause, Multiplayer setup, plus all key menu/HUD states at
  both phone sizes.
- Measured DOM font sizes, tap-target sizes, element rectangles/overlaps,
  horizontal/vertical overflow and console state; corroborated against
  `src/ui/hud.ts`, `src/ui/menus.ts`, `src/ui/touch.ts`, `src/ui/ui.css`
  (6,273 lines), `src/game/sprint.ts`, `src/game/sprint.css` (599 lines)
  and `index.html`.
- Speedometer/minimap text is drawn on `<canvas>` (600×600 and 440×440
  backing stores), so it was reviewed visually and in source rather than by
  DOM font size.
- W22 results/rematch overlay is not in this build (separate lane); the
  proposed system includes a results pattern ready for it.

---

## 2. Scorecard

| Area | Verdict | Worst specific issues |
|---|---|---|
| Foundation (type, colour, motion, a11y) | Poor | 3 duplicated token sets; text rendered down to 5–10 px; faint text tier ≈ 2.9:1; whole HUD `aria-hidden`; canvas-only instruments; no HUD scale / contrast / reduced-motion setting; viewport blocks pinch zoom |
| Title | Mixed | 7–8 equally loud rows; badges collide with sublabels; menu clips below the fold at 1280×720; 51% of portrait phone height; 36 px rows in landscape |
| Settings | Weak | Tiny 9–10 px labels/descriptions; 14 controls under 44 px in every viewport; no section navigation; content cut under sticky footer on phone; missing accessibility options |
| Garage | Mixed | Swatches 24–26 px; Back/Select 23–24 px high; 5–7 px metadata; "SELECT" says confirm while changes apply immediately; phone preview only 270 px tall |
| In-game HUD (Free Roam/Endless) | Crowded + fragile | Permanent keyboard cheat-sheet + FPS readout; duplicate "DRIVE" hints; speed/damage split into two cards; damage card text 6.5–9 px; minimap hidden on **all** touch devices; critical state is a subtle border colour change |
| Sprint HUD + finish card | Broken on phones, keyboard-only | Portrait panel overlaps speedometer + damage card + toast host; finish card has no buttons or scrim, HUD stays bright, touch users told to "Press T / Esc"; separate style system in `sprint.css` |
| Time Trial / Ring HUD | Overlapping on phones | Measured overlaps: portrait race panel covers damage card completely; landscape race panel covers the speedometer; dense 6–6.5 px rows; start gantry text clashes with HUD |
| Multiplayer setup | Cramped | 5–6 px labels/meta; 14 targets under 44 px desktop; portrait 86 px-wide room-code field with broken placeholder + ~190 px dead gap; landscape uses only top 55% of the card |
| Pause | IA + size problems | Mixes Resume/Restart/Settings/Quit with three "jump to another mode" buttons; landscape buttons 36 px high; portrait card is 83% screen height; 5–6 px sublabels |
| Game Over | Usable, undersized | 6.5–9 px labels; no Garage/Settings path; generic cause strings; no keyboard shortcut hint; fine on phones otherwise |
| Prompts / toasts / warnings | Inconsistent | Toast host can overlap mode panels (inside Sprint panel on portrait); keyboard hints shown on touch; critical damage relies on colour and tiny text |
| Touch controls | Good base, too small | Big steering/gas targets work well, but Boost/Drift/Horn are 56×39 in landscape; no minimap on touch; 104–112 px speedometer digits unreadable at arm's length |
| Code health | Fragile | `ui.css` is a 6.2k-line cascade with 45+ media queries; HUD overlays live in `hud.ts`, `menus.ts`, `sprint.ts` (+ separate CSS); breakpoints patch overlaps per wave |

---

## 3. Screen-by-screen findings

### 3.1 Title screen

Seen: `NEW DRIVE` as the only filled orange row (when a save exists,
`CONTINUE` is inserted above and gets primary styling → 8 rows); `GARAGE`,
`ENDLESS HIGHWAY`, `HORIZON SPRINT`, `TIME TRIAL`, `MULTIPLAYER RACE`,
`SETTINGS` as numbered glass rows, each with a 1–2 line sublabel and a
circled arrow; badges on modes; keyboard legend and version footer.

Problems:

- **Hierarchy is flat.** Six of seven rows carry equal visual weight; three
  modes have different coloured glows (gold/cyan/blue) plus tags, giving a
  rainbow of accents instead of one clear primary action and calm
  secondary choices. Numbered eyebrows ("01"…"07") add decoration without
  meaning.
- **Badges collide with text.** Tags (`INFINITE`, `TIMED RUN`, `4 CARS`, …)
  sit inline at the right edge of the label line and overlap/truncate the
  sublabel underneath at 1440×900 and on phones.
- **Unreadable micro copy.** Button sublabels render at 5–7 px
  (`.hd-btn-sub`) and tags at 5.5–6.5 px (`.hd-btn-tag`) with high
  letter-spacing; footer text is 6–8 px.
- **Clips at a common laptop size.** At 1280×720, 15 elements fall below the
  viewport: the `SETTINGS` row (`y 673–731`) and the legend (`y 747–762`)
  are cut off; with a save (`CONTINUE` added) it is worse. There is no
  visible scroll cue.
- **Phones:** on 390×844 the menu block is 432 px tall (**51% of the
  screen**), hiding most of the car/scene; on 844×390 all 7 buttons are
  420×36 px (below 44 px) with 5 px sublabels. The touch legend duplicates
  words (`HORN HORN`) in 7–8 px.
- **Residual/debug vibe:** version "V0.7 · OPEN HORIZON" at 6 px and
  "AUTOSAVE ACTIVE" at 6 px; no quick mute/audio affordance; "Continue" vs
  "New Drive" difference is only the primary fill and neither explains
  what New Drive does to a save.

### 3.2 Settings

Seen: centered 600 px glass card (900 px tall viewport), header with
BACK + "SETTINGS" + round X, four numbered sections (Display & Graphics,
Audio, Handling & Camera, World), rows with label + one-line description on
the left and sliders/toggles/segmented controls/values on the right, sticky
footer "Changes apply immediately · saved automatically" + "Reset to
defaults". 1280×720 tightens rows to fit; 390×844 scrolls; 844×390 shows
only ~2.5 sections.

Problems (measured):

- **Text too small:** setting names 9 px, descriptions 10 px in the muted
  58%-white tier; section eyebrows ~6–7 px. Descriptions are secondary
  helper text but still need to be readable.
- **Controls below touch minimums everywhere:** 14 interactive controls
  under 44×44 px in every measured viewport:
  - segmented buttons `LOW/HIGH` 60×27 and 63×27, camera `CHASE/FAR/HOOD/
    DRIVER` 81×27 (phone); ~22–27 px tall on desktop;
  - range inputs 283×24 with a small custom thumb (hard to grab, no −/+
    steppers for precision or touch);
  - BACK 56×23 (portrait), close 30×30, RESET 117×24, switches ~30×18 track.
- **Vertical clipping/scroll UX:** on 390×844 the `CAMERA VIEW` row is cut
  mid-row beneath the sticky footer; fade + custom scrollbar exist but the
  cutoff still reads as broken. On 844×390 only the first two sections are
  visible; there is no section index.
- **Two close affordances** (BACK top-left and X top-right, plus Escape)
  with no clear difference.
- **Missing options for the new goals:** no HUD scale, no high-contrast
  mode, no reduced-motion override (only OS media queries in 3 CSS spots),
  no speed units or colour-blind-friendly warning option, no per-section
  reset. Audio is master volume + mute only.

### 3.3 Garage

Seen: 3D turntable stage left with "LIVE 3D PREVIEW" chip; right glass
card with BACK, "GARAGE", current vehicle, 4-row roster (colour strip,
name, 5–7 px class, speed on the right), 2×2 stats grid, one-line
description, 8 paint swatches, note, footer with "SELECT".

Problems:

- **Targets:** paint swatches measured 24×24 px on desktop, 26×26 on
  portrait, 38×38 in the mobile multiplayer picker; BACK is 56×23,
  SELECT is 57×24 — 10–14 undersized targets per view. Swatches have no
  visible names and ARIA labels are raw hex strings (`Paint #c4121f`).
- **Type:** stage tag 5.5 px, class/meta ~6–7 px, speed unit ~6 px,
  description/note ~8–9 px, footer hint 6.5 px.
- **Model of interaction is confusing:** "Changes apply immediately ·
  saved automatically" is contradicted by a button labelled `SELECT`;
  there is no "currently equipped" indicator, no stat delta / comparison
  against the current car, and no feedback when paint/vehicle changes.
- **Layout:** desktop card is 471×326 px with spare space while text is
  tiny; portrait gives the 3D car only 270 px of height (32% of screen)
  while the list + stats + swatches consume 550 px; landscape uses a narrow
  300 px stage (car looks small) and 536 px card with 14 tiny targets.

### 3.4 In-game HUD — shared shell, Free Roam, Endless

Seen on desktop: top-left brand + status pill (clock, period, surface, and
**60 FPS**), two-row permanent keyboard hint block (`WASD DRIVE · X DRIFT ·
SHIFT BOOST · SPACE HORN` / `C CAMS · T SPRINT · R RESET · ESC PAUSE`);
bottom-left 210 px minimap + "DISTANCE 0.0 KM" pill; bottom-centre
`• DRIVE` hint pill; bottom-right 192 px chassis card (chassis %, integrity
bar, ENG/OIL/TEMP lamps) stacked on a 300 px canvas speedometer (0–260,
gear, BOOST %). Driver camera draws the same HUD over the cockpit; night
darkens the world but not the HUD hierarchy.

Problems:

- **Too much permanent chrome.** Brand + status + cheat sheet + minimap +
  distance + drive hint + chassis card + speedometer = 8 clusters. The
  keyboard legend is a tutorial that never leaves, occupies the top-left
  corner in every mode, and repeats what Pause already lists. An FPS
  counter at 7.5 px / 36%-white is shown to every player.
- **Damage is split from the car and hard to read.** The chassis card is
  detached from the speedometer (`x 1220–1412 / y 472–562` above
  `x 1112–1412 / y 572–872`) and its labels are 6.5–9 px. At 18/100 HP the
  only change is an orange border/bar and orange numbers ("18 / 100 HP"),
  no icon, no word like CRITICAL, no non-colour cue; lamp chips read
  `ENG OIL TEMP` at 6.5 px.
- **Duplicate prompts:** bottom-centre `• DRIVE` pill plus default
  `DRIVE` hint; no clear separation between tutorial, status and toast.
- **Canvas instruments:** speedometer (600×600 canvas) digits and dial
  numbers are painted in canvas, not DOM; at 112 px (phone) the gear,
  speed and BOOST text are unreadable at arm's length; they cannot scale
  with text zoom or be read by assistive tech.
- **Touch hides the minimap.** `body.hd-touch-live .hd-bl` is
  `display: none`, so phones have **no minimap and no distance readout** in
  Free Roam, Endless and Sprint (only `.hd-race-active` restores it for
  Ring). Portrait HUD instead shows clock, camera/pause buttons (44 px
  circles), 112 px speedo top-right, 134×81 damage chip, and touch pedals.
- **Driver camera:** the same corner HUD overlays the dashboard (speedo
  sits on the right dashboard/cluster, chassis card over the windscreen
  corner, minimap over the door); it works but crowds the cockpit and
  duplicates the car's own dials.
- **Night:** minimap roads are dim/low contrast against the dark disc;
  top-left text has no local scrim beyond translucent chips.

### 3.5 Horizon Sprint HUD + finish card

Seen: top-centre glass panel (HORIZON SPRINT · GATE 1/10 · big timer
0:02.381 · BEST — · arrow + NEXT GATE 251 m) styled from `sprint.css`
with its own tokens; horn/timer/rpm in the HUD corners; finish overlay
floating card `SPRINT COMPLETE` / time / BEST + NEW BEST / "Press T to
race again · Esc for menu" with no scrim and no buttons.

Problems:

- **Separate visual language:** sprint panel uses `--sp-*` tokens and its
  own border/glow/arrow motif, not the HUD's card system; timer text is
  good (38–52 px) but labels are 7–8 px.
- **Phone overlap (measured, 390×844):** sprint panel occupies
  `x 55–335, y 84–209`; it overlaps the speedometer (`x 266–378,
  y 12–124`), the damage card (`x 244–378, y 132–213`) and the toast host
  (`x 120–270, y 158–187`) — visible in the screenshot as the chassis card
  peeking out behind the timer. The camera button touches its left edge.
- **No minimap on touch** in Sprint (hidden with `.hd-bl`), so only the
  arrow/distance inside the panel tells the player where to go.
- **Finish card has no actions and no modal treatment:** no scrim, no
  dimming, HUD + toasts + touch controls remain live behind it at full
  brightness; auto-dismiss after 8 s with no countdown; only a 7–8 px
  keyboard hint — shown even on touch (`Press T … Esc for menu`). No
  results breakdown (top speed, gates, best delta) and no buttons for Race
  Again / Menu / Next.

### 3.6 Horizon Ring — Time Trial and race HUD

Seen: top-right 268×110 px glass race panel (TIME TRIAL · HORIZON RING ·
LAP 1/3 · LAP TIME 0:00.000 · TOTAL 0:02.617 · LAST/BEST `--:--.---` ·
three sector pips · RECORD LAP row), 210 px minimap, distance pill,
chassis+speedo; on phones the race panel, speedo, damage chip and minimap
are all pushed to the top.

Problems:

- **Dense micro-typography:** labels 6 px (`.hd-race-label`,
  `.hd-race-record`), stats 6.5 px, mode/track 6.5 px; current lap time
  is 22 px but total/last/best hierarchy is unclear; sector pips have no
  icons/text and are `aria-hidden`.
- **Phone portrait (measured, 390×844):** `.hd-race` (`x 146–378,
  y 120–220`) sits **on top of the damage card** (`x 244–378,
  y 132–213`) — damage information is completely hidden during a race;
  `.hd-bl` minimap is moved to `x 12–121, y 154–263`; with the speedo at
  `x 266–378, y 12–124` and camera/pause above the map, the top 263 px
  holds four crowded clusters.
- **Phone landscape (measured, 844×390):** `.hd-race` (`x 589–825,
  y 18.6–107.6`) overlaps the speedometer (`x 721–825, y 18.6–122.6`) —
  the speedometer is not visible in the screenshot at all; the minimap
  sits directly below the camera/pause buttons.
- **Sightline clash with scenery:** the giant "HORIZON RING" gantry lettering
  and checkered start band fill the top ~25% of the frame; the HUD panels
  draw directly over the gantry text with no scrim, and the gantry blocks
  the view ahead at a critical moment.
- **Irrelevant chrome:** `DISTANCE 0.0 KM` is shown in Time Trial; the
  keyboard legend overlaps the gantry; the finish panel reuses
  `<kbd>R</kbd> RESTART · <kbd>ESC</kbd> PAUSE` with no buttons.
- **Minimap readability:** circuit outline is thin white on dark disc,
  low contrast in daylight; no sector or start markers highlighted.

### 3.7 Multiplayer setup (W21) and W22 results

Seen: centered 920×334 px card, header (BACK, LIVE RACE · UP TO 8 DRIVERS,
MULTIPLAYER, OFFLINE chip), left column driver name + 2×2 vehicle cards +
8 paint swatches, right column CODE field + JOIN ROOM, QUICK RACE (filled
orange), CREATE ROOM, note + footer "NO PAUSE IN MULTIPLAYER · ESC CLOSE /
LEAVE".

Problems (measured):

- 14 targets under 44 px at 1440×900: BACK 64×26, driver-name input
  394×40, 4 vehicle cards 193×40, 8 paint swatches 24×24; the JOIN ROOM /
  QUICK RACE / CREATE ROOM buttons meet the 44 px minimum but their
  sublabels render at 6 px (`.hd-mp-btn .hd-btn-sub`).
- Labels 5.5–6.5 px, car meta 5–5.5 px, note/hint 5–6.5 px.
- Visual hierarchy: QUICK RACE dominates; "CODE" field and "JOIN ROOM" are
  visually disconnected (field ~86–110 px wide, button 375 px); JOIN ROOM
  and CREATE ROOM are both outlined while only Quick Race is filled; the
  vehicle grid hides stats.
- Portrait 390×844: card 374×828 fills the screen; room-code input is
  86 px wide with the placeholder truncated to "CODE"; swatches 38×38;
  there is a ~190 px empty vertical gap between paint and room actions;
  footer hint is 5 px and still references `ESC` on touch.
- Landscape 844×390: card 828×378 but content ends around y 215 — the
  lower ~160 px is empty; 18 targets under 44 px; text 5 px.
- **W22 (in flight):** results, standings, respawn/rematch/leave overlays
  are not in this audit build; they must be included in Phase 4 using the
  same tokens/result-table/button components, preserving all W21/W22
  selectors and test hooks.

### 3.8 Pause

Seen: centered 550×302 px card, left column "PAUSED", copy, keyboard
controls grid; right column 8 stacked rows: RESUME (primary), ENDLESS
HIGHWAY, HORIZON SPRINT, TIME TRIAL, RESTART DRIVE, GARAGE, SETTINGS,
SAVE & QUIT TO TITLE, each with a 5–7 px sublabel; footer "ESC TO RESUME".

Problems:

- **IA confusion:** three mode-switch actions are mixed into the pause
  list without explaining that they abandon the current run; the player
  cannot tell the difference between Restart Drive, switching mode and
  Save & Quit to Title. There is no confirmation for mode switching and no
  current-mode/session summary (time, distance, HP, best).
- **Sizes:** landscape 844×390 buttons are 312×36 px (8 targets under
  44 px) and the card covers 810×351 px; portrait card is 366×702 px
  (83% of height) with 5–6 px sublabels; the touch controls legend adds
  ~120 px of key-chip grid ("STEER STEER", "HORN HORN" style duplication).
- **Controls legend** is static per input type, not context-aware; no
  gamepad glyph variants were found.
- On touch there is no explicit close/back button (resume only), and the
  pause overlay does not show which mode is active beyond the blurred
  scene.

### 3.9 Game Over

Seen: 400 px card: `RUN TERMINATED`, "GAME OVER", cause line, vehicle /
mode strip, 2×2 stats (distance, top speed, run time, drift score),
RESTART (primary) + TITLE buttons.

Problems: cause labels are generic ("CHASSIS FAILURE", "COLLISION WITH
TRAFFIC" even for a side-swipe); labels are 6.5–9 px while values are fine;
no Garage/Settings shortcut; no keyboard shortcut hint; auto-focus/focus
trap unverified; background blur is heavy (full-screen blur over the
frozen wreck is expensive on phones).

### 3.10 Touch controls and phone layouts

- Portrait touch controls: steering arrows 2×~78 px circles bottom-left,
  GAS 92 px circle bottom-right, BRAKE ~52 px, BOOST/DRIFT/HORN 56×44
  px above — good thumb separation, labels only 8 px.
- Landscape (844×390): Boost/Drift/Horn are **56×39 px** (below 44 px);
  steering 60 px high; GAS ~72 px; camera/pause buttons 44 px; pause
  buttons 36 px.
- Minimap hidden on touch (except Ring race) — the largest functional gap
  on phones. No distance/progress readout on touch either.
- Speedometer shrunk to 104 px (landscape) / 112 px (portrait): numbers,
  gear and BOOST are unreadable at arm's length.
- HUD overlaps on touch are listed in §3.5–3.6.
- Safe-area insets (`env(safe-area-inset-*)`) are used in many HUD/touch
  rules, and `viewport-fit=cover` is set — good — but several overlays use
  fixed pixel offsets and the viewport meta disables pinch zoom
  (`maximum-scale=1, user-scalable=no`).

### 3.11 Prompts, toasts and feedback

- Toast host (`role=status aria-live=polite`) is 9–10 px text, top-centre
  at 158 px; on portrait Sprint it sits inside the sprint panel; race
  mode moves it to y 278 on portrait, but landscape/desktop placement is
  not coordinated with the race panel or gantry.
- Critical damage has audio + orange card border/bar + tiny numbers; the
  vignette is subtle; no icon/label banner, no non-colour redundant cue.
- Hints and button sublabels often reference keyboard (`Press T`, `Esc`,
  `R`, `C`) even on touch layouts; there are no gamepad glyphs in menus.
- Wrong-way, wrecked/respawning (W22) and checkpoint toasts need one
  priority system so they never overlap mode panels.

### 3.12 Cross-cutting foundations (code + design system)

- **Three token systems:** `--hd-*` in `ui.css`, `--ht-*` touch overrides
  in the same file, `--sp-*` in `sprint.css`; the same orange/cyan/white
  literals are repeated in TS/canvas drawing code too.
- **No type/space/radius scale:** sizes are hard-coded per component;
  dozens of micro sizes between 5 and 10 px; no single focus-visible
  treatment across all controls (some exist), no unified motion spec.
- **Contrast tokens too faint:** `--hd-muted` is 58% white (~6:1 over a
  solid dark panel but less over translucent glass/bright sky),
  `--hd-faint` is 34% white (~2.9:1 over the dark panel) and is used for
  helper copy, sublabels and the FPS readout.
- **Accessibility:** the entire HUD root has `aria-hidden="true"`
  (`hud.ts`), the damage panel and race panel are also `aria-hidden`, and
  the minimap/speedometer have no text alternative. Reduced-motion rules
  exist in only three CSS blocks; there is no in-game setting. Pinch zoom
  is disabled. Touch targets frequently fall below 44 px. Menus have no
  gamepad focus/navigation layer (gamepad is only consumed while driving).
- **Cascade sprawl:** 6,273 lines of `ui.css` plus 599 lines of
  `sprint.css`, 45+ `@media` blocks applying wave-by-wave patches; the
  same layout is re-fixed per breakpoint causing the overlaps above.
- **Canvas coupling:** gauge and minimap text/geometry are painted in
  `hud.ts` with hard-coded logical units; any HUD-scale/contrast/high-DPI
  work must touch these draw routines and the map raster cache.

---

## 4. Proposed design direction — "Horizon Instrument"

A single design system for every screen: **motorsport instrument clusters
for the driving HUD, editorial cards for menus.** Warm sunset orange stays
the identity accent; cyan is reserved for telemetry/timing; everything else
is neutral dark glass with scenery-proof local scrims.

### 4.1 Principles

1. **Road first.** No persistent tutorial or debug text. HUD lives in the
   corners; the centre of the screen is reserved for the car, gates and
   momentary alerts only.
2. **One instrument cluster.** Speed, gear, boost and vehicle health are
   one visual object (dial + integrated health strip), not two cards.
   Health is quiet at 100% and expands into a clear, labelled warning
   when damaged.
3. **Only what the mode needs.** Mode-aware presets share one component
   set: Free Roam (minimal), Endless (+distance), Sprint (+timer/gate),
   Time Trial/Ring (+laps/sectors/position), Multiplayer (+standings,
   respawn/results). Unused elements are hidden, not greyed out.
4. **Colour has meaning.** Orange = primary action / boost; cyan =
   timing & telemetry; amber = caution; red = critical; green = go/ready.
   Never colour alone — pair with icon + word.
5. **Readable against any scenery.** Every text cluster has a local
   gradient/scrim behind it (not a full-screen blur); minimum 4.5:1 for
   normal text, 3:1 for large text/icons; no text below 11 px on phones,
   12 px on desktop.
6. **Input parity.** Keyboard, gamepad and touch each get their own glyph
   hints; every menu action is a real button reachable by focus/DPad and
   at least 44×44 px (48 px preferred on touch).
7. **Motion is feedback, not decoration.** 120–220 ms transform/opacity
   transitions; respect OS + in-game reduced motion; no flashing > 3 Hz;
   no information conveyed only by animation.
8. **One source of truth.** Tokens + components in one CSS layer; no new
   deps; scripts remain procedural/inline SVG; selectors required by QA
   stay frozen.

### 4.2 Design tokens (target)

| Token family | Proposal |
|---|---|
| Type | `display` 48–56 / `h1` 32 / `h2` 24 / `h3` 18 / `body` 14 / `body-sm` 13 / `label` 11 uppercase tracked ≤0.08em / `micro` 11 floor. Numeric: tabular mono, sizes 56 / 36 / 22 / 15. System UI stack (`system-ui, -apple-system, "Segoe UI", Roboto, …`) — no external fonts. Weights 500/600/700. Line heights 1.1 display, 1.45 body. |
| Spacing | 4-pt grid: 4, 8, 12, 16, 20, 24, 32, 40, 48, 64. |
| Radii | 6 (chips), 12 (controls), 18 (cards), 24 (hero/modal), pill for tags. |
| Surfaces | `ink #05070c`, card glass `rgba(10,15,24,.78)` / elevated `.88`; borders `rgba(245,247,252,.10)` normal, `.28` high contrast; local scrims as top/bottom gradients over the scene. |
| Text | primary `#f5f7fc` (~18:1 on ink), secondary `rgba(245,247,252,.80)` (~9:1), tertiary `rgba(245,247,252,.64)` (~5.4:1 on ink card). Retire the 34% tier for text. |
| Semantic | accent `#ff6a3d` (primary/boost), accent-hi `#ff8156`, cyan `#4dd8ff` (timing/telemetry), caution/amber `#ffb84d`, danger `#ff5a52`, go/green `#4ade80`; each with a 12% tint fill for banners. |
| Elevation | 1 card / 2 modal / 3 toast; shadows soft `0 18px 60px rgba(0,0,0,.45)`. No full-screen `backdrop-filter` blur on phones; modal scrim = rgba(5,7,12,.55–.72) + subtle gradient. |
| Motion | fast 120 ms, base 180 ms, slow 260 ms; ease `cubic-bezier(.2,.7,.2,1)`; reduced motion → 0 ms/opacity crossfade only. |
| Sizes | HUD scale `S 0.9 / M 1.0 / L 1.15` (DOM custom property + canvas draw scale); touch targets ≥ 44 px (48 px for main driving pedals/aux row ≥ 48 px height); modal max-width 520–720 px desktop, 100% minus 16 px margins on phones. |

### 4.3 Shared components

- **Button** (primary filled orange, secondary glass, ghost, danger),
  fixed heights 48 px (touch) / 44 px (desktop), optional leading icon,
  one-line sublabel 12 px (never 5 px), right arrow only when navigating.
- **IconButton** 44–48 px round/rounded (camera, pause, close).
- **SegmentedControl** 44 px tall with pressed state + check; used for
  quality, camera, HUD scale, contrast; works with arrows/DPad.
- **Slider row** 48 px hit area, 6 px track, 20 px thumb, −/+ steppers for
  touch/precision, value chip.
- **Switch row** 52 px tall with 44×28 track, ON/OFF label visible.
- **Modal/Card** with scrim, title, focus trap, restore focus; bottom
  sheet on portrait for results/pause if needed.
- **HUD primitives:** `InstrumentCluster`, `HealthStrip`, `MapDisc`,
  `ModePanel` (timer / gates / laps / position), `ResultCard`, `Toast`,
  `Banner` (critical, wrong way, respawned).
- **Icon set:** one inline SVG family, 20 px stroke icons, 24 px map
  markers (clock, flag, gauge, shield, boost bolt, map pin, camera, pause,
  speaker, trophy, wrench).

### 4.4 In-game HUD layout sketches

**Desktop Free Roam / Endless (1440×900, safe inset 24 px):**

```
┌────────────────────────────────────────────────────────────────────────┐
│ ◷ 10:31 · TEMPERATE                                      (no FPS)      │
│                                                                        │
│                                                                        │
│                                                                        │
│                                                                        │
│                                                                        │
│  ╭───────────╮                              ╭───────────────────────╮   │
│  │  minimap  │                              │ ⛨ HEALTH  ▓▓▓▓▓▓▓ 100%│   │
│  │  (180 px) │                              │ ╭───────────────────╮ │   │
│  ╰───────────╯                              │ │   0  km/h    N    │ │   │
│   DST 12.4 KM                                │ │  ╰───── boost ───╯│ │   │
│                                              │ ╰───────────────────╯ │   │
│                                              ╰───────────────────────╯   │
│                    [ contextual toast / hint, 12–13 px ]               │
└────────────────────────────────────────────────────────────────────────┘
```

- Health strip is collapsed at 100% (thin line inside the cluster); at
  < 65% it expands above the dial with icon + `HEALTH 82%`; at critical it
  becomes an amber/red labelled pill (`⛨ CRITICAL — 18% — ENGINE`) plus the
  existing audio chime and a thin vignette pulse (disabled in reduced
  motion). Lamps become full words (`ENGINE · OIL · TEMP`) with icons.
- At < 100% the expanded state replaces the collapsed line without moving
  the dial (reserved height).
- Keyboard cheat-sheet and FPS readout are removed from the driving HUD
  (controls move to Pause; FPS optional under Settings → Display).

**Mobile HUD — portrait 390×844 (touch):**

```
┌────────────────────────────────┐
│ ◷ 10:31          [camera] [⏸]  │   ← top row, 48px targets
│  ╭──────╮          ╭─────────╮ │
│  │ minimap │        │ HEALTH  │ │   ← compact map (96px) under clock
│  ╰──────╯          │  0 km/h │ │   ← cluster top-right, 128px
│                    │  gear N │ │
│                    ╰─────────╯ │
│                                │
│            (toast slot)        │
│                                │
│                        [BOOST] │
│                        [DRIFT] │
│  (◀)  (▶)              [HORN]  │   ← aux row ≥48px high
│                        (GAS)   │
│                  (BRAKE)       │
└────────────────────────────────┘
```

- Map is **always available** on touch (compact 96 px disc under the clock;
  race modes move it below the mode panel), never overlapping panels.
- Portrait mode panels (Sprint timer / Ring laps): one full-width bar
  `x 12 → 378` between the top row and the health/cluster block; grid
  zones guarantee no overlap with speedo, health, map or toasts (replaces
  the absolute corners that overlap today).

**Mobile HUD — landscape 844×390 (touch):**

```
┌─────────────────────────────────────────────────────────────┐
│ ◷ 10:31  [cam][⏸]      [ mode panel / timer ]    [cluster]   │
│  ╭──────╮                            [HEALTH>]              │
│  │ map  │                                                   │
│  ╰──────╯                                                   │
│  (◀)(▶)                [BOOST][DRIFT][HORN]                 │
│                           [BRAKE] [GAS]                     │
└─────────────────────────────────────────────────────────────┘
```

- Ring/Sprint panel spans the top-centre between buttons and cluster,
  never covering the speedometer or health; test at 390×844 and 844×390
  asserts zero rectangle intersections for HUD clusters.

**Sprint HUD + finish:**

- Top panel: `HORIZON SPRINT · GATE 4/10`, `0:02.381` (56 px), progress
  pips for 10 gates, next-gate arrow + `251 m` in 14 px, split/delta if
  available. Blends with the same card tokens as everything else.
- Finish: full-viewport scrim (scene dimmed, HUD hidden/suspended, touch
  controls disabled) + centered `ResultCard`: kicker, `SPRINT COMPLETE`,
  big time, BEST row + NEW BEST pill, small stat row (top speed, gates
  perfect), then **real buttons**: `RACE AGAIN` (primary; `T/Enter/A`),
  `MENU` (secondary; `Esc/B`), optional `GARAGE`. On touch both buttons
  are full-width 52 px taps. No keyboard hint on touch; hints switch to
  `TAP` / gamepad glyphs per device.

**Ring Time Trial / Multiplayer race HUD:**

- Desktop: `ModePanel` top-left under the clock (or top-right if clear of
  gantry); grid rows: `LAP 1/3` (18 px) + `LAP 0:00.000` (28 px),
  `TOTAL`, `LAST`, `BEST` (13–15 px), 3 sector pills with numbers and
  state icons, record line; position + standings (MP); minimap bottom-left
  with highlighted sector + start line; speed/health cluster bottom-right.
- Finish results use the same `ResultCard`/result-table component as W22
  results (RESTART / MENU buttons, touch-friendly).
- Minimap: night→day adaptive contrast: roads drawn with 3 px cyan-white
  casing + 1.5 px line, route highlighted, gates/sector pips pinned, N
  compass fixed; region tint layer from Surroundings milestone when it
  lands.

### 4.5 Menu / screen layout sketches

**Title — desktop (≥ 1024 px):** left column 420–460 px, world occupies
right/behind.

```
┌──────────────────────────────────────────────────────────────┐
│  — OPEN-WORLD DRIVING                                        │
│  HORIZON                                                      │
│  DRIVE                                                        │
│  Endless roads. Zero limits.                                  │
│                                                               │
│  [ ▶ CONTINUE / NEW DRIVE            primary, 60px ]          │
│                                                               │
│  PLAY                                                         │
│  [ ENDLESS HIGHWAY     ∞ endless          → ]                 │
│  [ HORIZON SPRINT      10 gates · timed   → ]                 │
│  [ TIME TRIAL          Ring · 3 laps      → ]                 │
│  [ MULTIPLAYER RACE    Live · up to 8     → ]                 │
│  [ GARAGE              4 cars · paint     → ]                 │
│  [ SETTINGS            display · audio · a11y → ]             │
│                                                               │
│  keyboard legend (context)                    v0.7 · autosave  │
└──────────────────────────────────────────────────────────────┘
```

- One filled primary action (Continue when a save exists, otherwise New
  Drive); secondary rows flat glass with 52–56 px height, 14 px label,
  12 px sublabel, no inline badges (tags become a short trailing meta
  chip or are dropped), no coloured glows per row. Modes grouped under
  `PLAY`, utilities under `SYSTEM` (or simply ordered with a divider).
- Fits 1280×720 without clipping (verified by QA): max 8 rows × 52 px +
  gaps = ~460 px + brand block ~200 px = 660 px < 720 px. Footer is single
  line 11 px.

**Title — portrait 390×844:** brand compact (~140 px), primary button
56 px full width, then a 2-column grid of compact mode tiles (4 tiles) or
6 rows × 48 px; total menu ≤ 380 px so the car/world stays visible;
touch legend removed from title (contextual hints only).

**Settings — desktop / phone:**

```
Desktop                                Phone (portrait)
┌────────────────────────────────┐     ┌──────────────────────┐
│ ←  SETTINGS                    │     │ ←  SETTINGS       ✕  │
│ ┌──────────┬─────────────────┐ │     │ [Display][Audio][A11y]│ tabs (scroll)
│ │ DISPLAY  │ GRAPHICS QUALITY│ │     │ ── DISPLAY ──        │
│ │ AUDIO    │ [ LOW ][ HIGH ] │ │     │ GRAPHICS QUALITY     │
│ │ CAMERA   │ Quality desc…   │ │     │ [ LOW ][  HIGH  ]    │
│ │ WORLD    │                 │ │     │ 44px segmented       │
│ │ A11Y     │ FIELD OF VIEW   │ │     │ FIELD OF VIEW  62°   │
│ │          │ ──●──────  62°  │ │     │ [−] ──●──────  [+]   │
│ │          │                 │ │     │ (48px hit slider)    │
│ │          │ …               │ │     │ …                    │
│ └──────────┴─────────────────┘ │     │ [Reset section]      │
│ Changes apply immediately      │     │ Saved automatically  │
└────────────────────────────────┘     └──────────────────────┘
```

- Add `Accessibility` group: HUD scale (S/M/L), High contrast (On/Off),
  Reduced motion (System/On/Off); FPS counter (On/Off, default Off).
- Rows: label 14 px + description 13 px secondary; control 48 px tall;
  tabs/rail eliminate long scroll confusion; sticky footer shows "Saved
  automatically" with a subtle check animation.

**Garage — desktop / phone:**

```
Desktop                                    Portrait (390×844)
┌────────────────────────────────────────┐ ┌──────────────────────┐
│  LIVE 3D PREVIEW (car large, 60%)      │ │  car preview 32vh    │
│                                        │ ├──────────────────────┤
│                          ┌───────────┐ │ │ GARAGE      HORIZON GT│
│                          │ GARAGE    │ │ │ [Pulse][GT][Ridge]…  │ horizontal
│                          │ ┌───┐┌───┐│ │ │ ┌──────────────────┐ │
│                          │ │Pulse││GT ││ │ │ stats + bars     │ │
│                          │ ├───┤├───┤│ │ │ │ 4 tiles          │ │
│                          │ │Ridge││Trail│ │ │ paint names +    │ │
│                          │ └───┘└───┘│ │ │ 44px swatches    │ │
│                          │ Stats 2×2  │ │ │ [ EQUIPPED / USE ] │ │
│                          │ ●●●● paint │ │ └──────────────────┘ │
│                          │ [ EQUIPPED ]│ │                      │
│                          └───────────┘ │                      │
└────────────────────────────────────────┘ └──────────────────────┘
```

- Roster cards 64–72 px with name 15 px, class 12 px, top speed and a
  "currently equipped" check; detail panel shows 4 stat tiles with bars
  and delta vs current car; paint swatches become 44×44 targets with
  names (Crimson, Navy, Chalk, Graphite, Silver, Amber, Forest, Violet)
  and check mark; single clear action (`EQUIPPED` state or `USE THIS
  CAR`), Back 44 px. Landscape phone: 38% stage / 62% card, 4 rows × 48 px
  and swatches wrap within 390 px height.

**Pause — desktop / phone:**

```
Desktop                                           Phone portrait
┌────────────────────────────────────────────┐    ┌──────────────────┐
│  ⏸ PAUSED            FREE ROAM · 12:34 · 97%│    │ PAUSED    FREE ROAM│
│  Controls: WASD …  |  [gamepad glyphs]     │    │ [ ▶ RESUME       ] │
│  ─────────────────────────────────────────  │    │ [ ↻ RESTART RUN  ] │
│  [ ▶ RESUME                         primary ]│    │ [ SETTINGS       ] │
│  [ ↻ RESTART RUN                           ]│    │ [ GARAGE         ] │
│  [ SETTINGS        display · audio · a11y  ]│    │ [ CHANGE MODE  ▸ ] │
│  [ GARAGE          vehicle · paint         ]│    │ [ QUIT TO TITLE  ] │
│  [ CHANGE MODE     endless · sprint · ring ]│    │  Controls (expand) │
│  [ QUIT TO TITLE   saves progress          ]│    └──────────────────┘
└────────────────────────────────────────────┘
```

- Switch-mode actions move behind one `CHANGE MODE` row (or are removed
  from Pause and kept on Title); if kept, choosing another mode shows the
  existing leave-confirmation pattern so runs are never silently replaced.
- Session summary line (mode · time · distance · HP) orients the player.
- All buttons ≥ 48 px; landscape phone uses a compact 2-column card that
  fits 390 px height with 44 px rows.

**Game Over / Results / W22 rematch:**

- Game Over: `ResultCard` with cause headline + icon, 4 stat tiles 18 px
  values, primary `RESTART` (Enter/R/A), secondary `GARAGE` and `TITLE`
  (buttons, 48 px), no full-screen blur (gradient scrim only).
- W22 results/rematch: same `ResultCard` + result table (position, driver,
  time/best lap/DNF, status chip), host sees filled `REMATCH`, guests see
  waiting state, `LEAVE` secondary; touch-ready 48 px rows; preserve all
  `data-mp-*` / `data-action` hooks.
- Sprint / Time Trial finish cards: same shell, single primary + secondary
  buttons, HUD suspended behind scrim.

### 4.6 Mode HUD matrix

| Element | Free Roam | Endless | Sprint | Time Trial / Ring Race | Multiplayer |
|---|---|---|---|---|---|
| Clock/time chip | ● | ● | ● | ● | ● |
| Speed/gear cluster | ● | ● | ● | ● | ● |
| Integrated health strip | ● | ● | ● | ● | ● |
| Boost gauge | ● | ● | ● | ● | ● |
| Minimap (desktop + touch) | ● | ● (+ribbon) | ● + route/gate | ● + sectors/start | ● + sector/start |
| Distance | ● | ● | — | — | — |
| Drift score (contextual) | ● when drifting | ● when drifting | — | — | — |
| Timer / gates | — | — | ● | — | — |
| Laps / sectors / last / best | — | — | — | ● | ● |
| Position / standings | — | — | — | — | ● |
| Respawn / invulnerability | — | — | — | — | ● (W22) |
| Results / rematch card | — | — | ● finish | ● finish | ● (W22) |
| Controls legend | Pause only | Pause only | Pause only | Pause only | Leave-confirm only |

### 4.7 Accessibility plan

- **HUD scale** (S/M/L) driven by a CSS custom property on `.hd-root` /
  canvas draw scale; persisted in settings (additive, migration from v2
  save settings).
- **High contrast** token set: opaque panels (`.9`), brighter borders,
  primary text pure white, secondary ≥ 80% white, thicker gauge strokes.
- **Reduced motion:** System / On / Off; when on: disable vignette pulse,
  panel slides, toast slide (fade only), speedo glow pulse and camera
  shake default? (camera shake has its own setting; leave it independent).
- **Screen readers:** remove blanket `aria-hidden` from `.hd-root`;
  expose static semantic structure (speed, gear, health, lap, position)
  in visually hidden live regions with throttled updates; announce only
  meaningful changes via `role=status` / `aria-live` (damage critical,
  wreck/respawn, lap, finish, wrong way); canvases get `role=img` +
  `aria-label` or a sibling text mirror; warning lamps use text words not
  just colour.
- **Zoom:** remove `maximum-scale=1, user-scalable=no` from the viewport
  meta (allow pinch zoom in menus; canvas game input unaffected).
- **Focus & keyboard/gamepad:** consistent visible focus ring
  (2 px accent + 2 px offset), modal focus trap + restore, Back/Escape
  semantics consistent, gamepad DPad/stick navigation + A/B for all menu
  views (switch glyph hints by last input device).
- **Touch targets:** minimum 44×44 px everywhere, 48 px for primary
  controls and driving aux row; spacing ≥ 8 px.
- **Contrast:** all text ≥ 4.5:1 (large ≥ 3:1) over its actual worst-case
  surface; local scrims behind every HUD cluster.

### 4.8 QA script map

| Script | What it guards for UI work |
|---|---|
| `qa` (smoke) | Boot, title → new drive → pause → resume, console errors, core screenshots |
| `qa:visual` | Title, settings, day/night drive, hood, drift, sprint screenshots (visual review) |
| `qa:mobile` | Touch controls (steer/gas/brake/boost/drift/horn/pause), touch layout visibility, phone viewports |
| `qa:garage` | Roster/paint persistence, model footprint, phone fit incl. swatches/cards |
| `qa:pov` | Camera selectors in settings + mobile camera button, camera cycle, HUD in driver view |
| `qa:damage` | Damage HUD, critical state, Game Over overlay/restart, HP save rules |
| `qa:sprint` | Sprint HUD/timer/gate arrow flow, finish card flow, best time persistence |
| `qa:circuit` | Time Trial countdown/HUD/laps/sectors/finish, pause/exit, phone fit |
| `qa:endless` | Endless HUD/distance/minimap ribbon, save/continue |
| `qa:roads` | Minimap profile raster/cache + map debug fields |
| `qa:race` | Multiplayer lobby/race/leave (and W22 results/rematch) desktop + mobile selectors/aria |
| `qa:aaa` | Title/sprint presence, core loop, no crash bounce |
| `qa:handling` | Regression only (no physics changes intended) |
| `qa:damage`/`qa:solid`/`qa:lanes` | Unaffected but part of the full serial matrix gate |
| new `qa:ui` (optional, recommended) | Automated layout checks: no HUD rectangle overlaps at 390×844 / 844×390 / 1280×720 / 1440×900; tap targets ≥ 44 px; min font ≥ 11 px; no overflow; HUD scale/contrast/reduced-motion computed styles; screenshot matrix day/night |

---

## 5. Phased plan (small, buildable, testable)

All phases: keep every QA selector/aria/data attribute working
(`data-action`, `data-go`, `data-pause`, `data-camera`, `data-setting`,
`data-go`, `data-touch`, `data-view`, `data-mp-*`, `#hd-*` ids and
`.hd-*` state classes used by scripts); no new dependencies; no runtime
network calls; run `npm run check`, `npm run check:worker`, `npm run build`
plus listed suites per phase, and the full serial matrix before merge
approval.

| Phase | Scope | Acceptance | QA scripts |
|---|---|---|---|
| **0 — Audit & direction approval** | This document + doc entries; choose direction/open questions | You approve direction, tokens, screen sketches, phase order | Docs only |
| **1 — Foundation, tokens, Settings, accessibility plumbing** | New token layer and shared primitives (buttons, segmented, slider, switch, modal/scrim, focus ring, safe-area frame); refactor Settings to groups/tabs + mobile sheet; add Display/Accessibility options (HUD scale, high contrast, reduced motion, FPS toggle); settings schema migration; remove zoom block; fix settings overflow | Settings fits 1280×720 + 390×844 + 844×390 with ≥ 44 px controls, readable 13–14 px text, no clipped rows, keyboard/touch usable | `qa`, `qa:mobile`, `qa:pov` (settings camera + mobile camera button), `qa:visual`, `qa:garage` (settings unaffected) |
| **2 — Core in-game HUD** | Mode-aware HUD shell; unified instrument cluster (speed/gear/boost + integrated health strip); canvas scale via HUD scale; scrims; remove keyboard cheat-sheet + FPS from default; damage/critical banner + non-colour cues; driver-view adaptation; touch layout grid zones with always-visible minimap; fix Sprint/Ring overlaps; toasts moved to collision-free slot | On desktop + both phone orientations, HUD clusters never intersect; critical damage is obvious (icon+word+colour); no text < 11 px; speed/gear readable at S/M/L; FPS off by default; all existing HUD data hooks intact | `qa`, `qa:damage`, `qa:endless`, `qa:mobile`, `qa:aaa`, `qa:visual`, `qa:pov`, `qa:roads` (minimap debug), optional new `qa:ui` |
| **3 — Menus: Title, Pause, Game Over, Garage (settings already done)** | Apply tokens/components; title hierarchy + 1280×720/phone fit; pause IA (session summary, single Change Mode path, 48 px rows, controls reference); Game Over result card; garage layout/stat bars/paint names/44 px swatches/equipped state; landscape compact cards | All targets ≥ 44 px; no viewport overflow at 1280×720, 390×844, 844×390; title menu ≤ 380 px tall on portrait; garage/stat/paint changes still persist; selectors intact | `qa`, `qa:garage`, `qa:damage`, `qa:aaa`, `qa:visual`, `qa:mobile`, `qa:pov` |
| **4 — Mode HUDs, finish cards, multiplayer & W22 results** | Sprint panel + finish `ResultCard` actions; Time Trial/Ring race panel + finish card + results; Endless extras; Multiplayer setup redesign (2-column desktop, compact phone/landscape, 44–48 px inputs/swatches, proper code field), leave confirm, W22 results/rematch/respawn overlay using shared components | Sprint/TT finish reachable by tap/click/keyboard/gamepad; HUD panels never hidden by overlaps; MP create/join/quick/vehicle/paint flows pass desktop+mobile; W22 results/rematch selectors pass | `qa:sprint`, `qa:circuit`, `qa:endless`, `qa:race`, `qa:damage`, `qa:mobile`, `qa:visual`, `qa:aaa` |
| **5 — Minimap system + notifications** | One minimap renderer (day/night adaptive contrast, route/gate/sector/start markers, pick-up Surroundings region tints when that milestone lands); toast/banner system with priority queue; wrong-way/respawn/finish/critical alerts; input-aware hints (keyboard/gamepad/touch) | Map readable day/night on all modes & devices; markers match world state; toasts never overlap mode panels; critical/wrong-way/respawn clear without colour-only | `qa:roads`, `qa:sprint`, `qa:circuit`, `qa`, `qa:visual`, `qa:mobile`, `qa:aaa` |
| **6 — Touch controls + responsive polish** | Touch layout grid both orientations; aux buttons ≥ 48 px high; GAS/BRAKE/steer sizing; safe-area insets verified; landscape menus; no pinch zoom block; tap target sweep | Tap targets ≥ 44 px everywhere; controls clear of speedo/health/map/toasts; portrait and landscape phone flows for title/settings/garage/pause/race all fit | `qa:mobile`, `qa:garage`, `qa:sprint`, `qa:circuit`, `qa:pov`, `qa:race`, `qa:visual`, `qa:ui` |
| **7 — Accessibility & final polish** | End-to-end HUD scale/high contrast/reduced motion, screen-reader live regions + canvas labels, focus traps/restoration, gamepad menu navigation, contrast audit, visual sweep day/night, docs/handoff, release prep per `docs/RELEASES.md` | Full serial QA matrix green (0 console issues) + manual checklist across 1440×900, 1280×720, 390×844, 844×390 in all modes; accessibility checks pass; release-ready docs | Full matrix: all `qa:*` incl. `qa:race`, `qa:pov`, `qa:garage`, `qa:circuit`, `qa:sprint`, `qa:endless`, `qa:mobile`, `qa:visual`, `qa:damage`, `qa:aaa`, `qa:solid`, `qa:lanes`, `qa:handling`, `qa:crash`, `qa:performance`-budget suites, `qa:preview` |

---

## 6. Risks and constraints

- **QA selector stability:** scripts drive `data-action`, `data-view`,
  `data-touch`, `data-camera`, `data-setting`, `data-go`, `data-pause`,
  `data-mp-*`, `data-race*` and state classes. Refactor CSS/components
  first, preserve all hooks; where markup moves, update the affected QA
  script in the same commit with the orchestrator/QA gate.
- **Performance:** avoid `backdrop-filter` blur over the 3D canvas on
  phones (today's modal scrims blur the full scene; replace with gradient
  scrims). Keep HUD DOM updates throttled and allocation-free; canvas
  gauges redraw only on change; HUD scale multiplies canvas draw sizes
  without reallocating canvases.
- **Settings/save compatibility:** new settings fields must be optional
  with defaults and pass existing save validation/migration (current
  save/settings schema is v2; add a v3 migration only if needed).
- **Coordination:** W22 (`feat/v0.8-w22`) touches `src/ui/menus.ts`,
  `hud.ts`, `ui.css` for results/rematch/leave; land W22 first, then base
  Phase 4 on its markup. `feat/fleet-realism` only touches camera/car/
  models, no UI collision. Surroundings Overhaul Phase 5 minimap region
  tint should feed into Phase 5 here (shared palette source) if both are
  approved.
- **No regression to gameplay:** HUD/menu work only; do not change input
  mapping, camera anchors, physics, race rules, timers or records.

---

## 7. Questions for approval (before Phase 1)

1. **Visual direction:** approve "Horizon Instrument" (instrument-cluster
   HUD + editorial dark-glass menu cards, warm orange primary + cyan
   telemetry, neutral surfaces)? Any changes to tone (e.g. lighter/less
   glass, different accent usage)?
2. **Mockups:** the layout sketches above are the approval artifact. If
   you want rendered mockups (static HTML/SVG preview images) before any
   implementation, say so and I will produce them without touching game
   code.
3. **Title menu:** OK to make Continue/New Drive the single primary action
   and group secondary items as uniform rows (drop inline badges and row
   colour glows)? OK to remove the title-page touch legend (move hints to
   onboarding toasts/Pause)?
4. **Pause:** OK to move the three mode-switch actions behind one
   `Change Mode` row with leave confirmation (or remove them from Pause
   entirely and keep mode selection on Title)?
5. **HUD content:** OK to remove the permanent keyboard cheat-sheet and
   FPS readout from the driving HUD by default (controls in Pause; FPS
   optional setting)? OK to show a compact minimap on touch in every mode?
6. **Modes HUD specifics:** approve the mode matrix in §4.6 (e.g. no
   distance in Time Trial/Sprint; health integrated in one cluster)?
7. **Accessibility settings:** approve adding HUD scale (S/M/L), High
   contrast, Reduced motion (System/On/Off), FPS toggle, and removing the
   pinch-zoom block?
8. **Phased order:** approve phases 0–7 as listed (foundation + settings →
   core HUD → menus → mode HUDs/finish/MP/W22 results → minimap +
   notifications → touch/responsive → accessibility + polish)? Each phase
   would merge only after its listed QA suites pass, and the milestone
   release would follow the normal release/approval process after v0.8.0.

No implementation starts until this direction is approved.
