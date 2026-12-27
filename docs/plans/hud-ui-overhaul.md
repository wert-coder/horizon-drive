# HUD and UI/UX Overhaul — audit, "Pit Board" direction and rendered mockups

Status: **audit complete; answers recorded in §7; design direction revised
to "Pit Board" (orchestrator decision) and rendered mockups produced
(§7).** Planning only so far: no game/UI code has been changed. Branch
`docs/surroundings-overhaul` (from `main` at `bdf3034`, v0.7.0 + W21 merged;
W22 results/rematch UI is landing on `feat/v0.8-w22`).

**Companion plans (added 2026-12-27):** the detailed touch-control placement,
handedness, mobile map and Map Sheet specification lives in
[`docs/plans/mobile-controls-and-maps.md`](mobile-controls-and-maps.md)
(PLAN M9, tasks `MB-00…MB-05`); it lands inside Phase 1/2/5/6 below and
extends §3.10, §4.4 and Phase rows 2/5/6. Performance budgets, quality tiers
and the `qa:perf` harness live in
[`docs/plans/performance-optimization.md`](performance-optimization.md)
(PLAN M10, tasks `PF-00…PF-06`); its HUD/CSS workstream (PF-03) is aligned
with Phase 1/2. Road shape/air-time feedback for the HUD lives in
[`docs/plans/airtime-roads.md`](airtime-roads.md) (PLAN M8; air-time toast
only, Phase 5 toast rail). Rendering-only polish (procedural instancing,
PBR textures, emissive bloom, volumetric light, colour grading) lives in
[`docs/plans/rendering-visuals-overhaul.md`](rendering-visuals-overhaul.md)
(PLAN M11, tasks `RV-00…RV-06`); it is WebGL-only and leaves the DOM HUD
outside the colour grade.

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

> **Detailed spec (2026-12-27):** `docs/plans/mobile-controls-and-maps.md`
> (PLAN M9) expands this section into the full zone grid, tokenised sizes
> and spacing (portrait/landscape/tablet, right- and left-handed mirroring),
> safe-area tokens, slide-steer/release-all behaviour, always-on compact map
> + expandable Map Sheet, settings additions (`Touch layout`,
> `Touch controls`) and the `qa:ui` viewport/hand matrix. Where this document
> and M9 differ on touch layout/map details, M9 is the detailed spec.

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

## 4. Design direction — "Pit Board" (orchestrator decision)

The first draft proposed a dark-glass "Horizon Instrument" look with orange/
cyan neon accents. You asked for a different direction and left the choice
to me, so the direction is now **"Pit Board"**: **printed race programme for
menus, trackside timing board for the HUD.** It is deliberately flat,
opaque, typographic and high-contrast — a real departure from glassmorphism
and glow:

- **Menus are light editorial paper**: warm off-white sheets, black ink
  text, hairline/solid rules, near-square corners, bold uppercase display
  type, monospaced numerals, one signal colour (vermilion). No glass,
  no backdrop blur, no glow.
- **The driving HUD is a dark timing board**: opaque ink plates (not
  translucent glass), white tabular numerals, thin white rules,
  vermilion/amber/red/green used only as signals, with sector purple for
  best sectors/laps (like real timing towers). Readability does not depend
  on scenery or time of day because every text surface is opaque.
- **Numbers are the visual language**: big tabular speed, segment boost
  bar, thin health rule, timer/lap rows set in monospace. This reads at
  speed and scales cleanly from phone to desktop.
- **Cheaper on phones**: no `backdrop-filter`, fewer shadows/gradients;
  flat fills and 1 px borders.

### 4.1 Principles

1. **Road first.** No persistent tutorial or debug text. HUD lives in the
   corners; the centre of the screen is reserved for the car, gates and
   momentary alerts only.
2. **Paper vs board.** Menus (title, settings, garage, pause, game over,
   results) are ink-on-paper sheets; the driving HUD is opaque ink timing
   boards. You always know whether you are in a menu or driving.
3. **One timing board.** Speed, gear, boost and vehicle health are one
   opaque cluster (`SpeedTower` + integrated `HealthRule`), never two
   floating cards. Health is a quiet rule at 100% and expands into a
   labelled hazard banner when damaged.
4. **Only what the mode needs.** Mode-aware presets share one component
   set: Free Roam (minimal), Endless (+distance), Sprint (+timer/gate),
   Time Trial/Ring (+laps/sectors), Multiplayer (+position/standings,
   respawn/results). Unused elements are hidden, not dimmed.
5. **Colour has meaning, never alone.** Vermilion = primary action /
   boost / selected; amber = caution; red = critical/danger; green =
   go/best; purple = personal-best sector; white/ink = neutral. Every
   state also carries a word, number or icon.
6. **Readable against any scenery.** Every HUD text cluster sits on an
   opaque board (94–100% fill) or a solid dim layer; menus use paper/ink.
   Minimum 4.5:1 for normal text and 3:1 for large text/icons, measured
   against the actual token surfaces. No text below 11 px on phones /
   12 px on desktop.
7. **Input parity.** Keyboard, gamepad and touch each get their own glyph
   hints; every menu action is a real button reachable by focus/DPad and
   at least 44×44 px (48 px for primary and touch driving controls).
8. **Motion is feedback, not decoration.** 120–220 ms transitions; respect
   OS and in-game reduced motion; no flashing > 3 Hz; no information
   conveyed only by animation.
9. **One source of truth.** Tokens + components live in one CSS layer; no
   new dependencies; icons are inline SVG/procedural; QA selectors stay
   frozen.

### 4.2 Design tokens (target)

| Token family | Proposal |
|---|---|
| Type | UI stack `system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif`; mono stack `ui-monospace, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace`. Display 44–56 px weight 800 uppercase, tracking −0.02em; h1 30; h2 22; h3 17; body 14; body-sm 13; label 11–12 uppercase tracking 0.08em; numeric mono, `font-variant-numeric: tabular-nums`. Weights 500/700/800. Line height 1.05 display, 1.45 body. |
| Spacing | 4-pt grid: 4, 8, 12, 16, 20, 24, 32, 40, 48, 64. |
| Radii | 2 px (HUD boards), 3 px (buttons/inputs), 6 px (paper panels), 12 px (modal cards); pill only for status chips. |
| Paper (menus) | Panel `#faf9f5`, page/sheet `#f4f2ec`, ink `#111316`, rule `rgba(17,19,22,.16)` hairline (or solid ink for section rules). No transparency behind text, no blur. |
| Board (HUD) | Board fill `#090b0e` at 94% (visually opaque), border `rgba(255,255,255,.16)` 1 px, divider `rgba(255,255,255,.10)`. Modal dim = solid `rgba(8,9,11,.66)`, no blur. |
| Text on paper | Ink `#111316` (~16:1), secondary `#3f444b` (~9:1), tertiary `#636a73` (~5.2:1). |
| Text on board | Primary `#f5f7fa` (~18:1), secondary `#b9c0c9` (~10:1), muted `#8d96a1` (~5.4:1, large/labels only). |
| Signal | Vermilion paper `#d92d17` (~4.7:1 with white text / ~4.3:1 as text on paper — use bold/large) and board `#ff5a3c`; caution paper `#8a5a00` / board `#ffc247`; danger paper `#b91f18` / board `#ff6259`; go/best paper `#137a45` / board `#5ce08a`; best-sector purple paper `#6a31c4` / board `#c79bff`. Each paired with word/icon/number. |
| Elevation | Flat: paper card = 1.5 px ink border + hard offset `0 2px 0 rgba(17,19,22,.18)`; modal = solid dim + `0 24px 64px rgba(0,0,0,.35)`; HUD boards 1 px border only. |
| Motion | Fast 120 ms, base 180 ms, slow 240 ms; ease `cubic-bezier(.2,.7,.2,1)`; reduced motion → instant/opacity fade ≤ 80 ms. |
| Sizes | HUD scale S 0.9 / M 1.0 / L 1.15 (DOM custom property + canvas draw scale); touch targets ≥ 44 px, 48 px for primary buttons and the touch aux row; modal max-width 560–720 px desktop, `100% − 24px` phone; safe-area insets respected. |

### 4.3 Shared components

- **Button:** primary = solid ink fill, paper text, 3 px radius, 48 px
  (touch) / 44 px (desktop) height; danger = solid `#b91f18` with white
  text; secondary = paper fill + 1.5 px ink border; ghost = text + underline
  on hover/focus. On dark boards the primary uses vermilion with ink text
  only if contrast ≥ 4.5:1, otherwise white-on-ink. Sublabels are 12 px,
  single line.
- **IconButton** 44–48 px square, ink border on paper / 1 px white-16% on
  board (camera, pause, close, sound).
- **SegmentedControl** 44 px tall, active segment solid ink with paper text
  (selected state also shown with a ✓), works with arrows/DPad.
- **Slider row** 48 px hit area, 4 px ink track, 18 px square thumb, −/+
  stepper buttons 44 px, mono value chip.
- **Switch row** 52 px tall, 44×26 px ink/vermilion rocker, visible ON/OFF
  word.
- **Paper sheet / Modal:** solid dim (no blur), ink border, title, focus
  trap, restore focus; bottom sheet on portrait for results/pause if
  needed.
- **HUD primitives:** `TimingBoard` (opaque plate), `SpeedTower` (large
  mono speed + `KM/H` + gear chip + segmented boost bar + health rule),
  `HealthRule` (thin bar +%; expands to hazard banner at critical),
  `RoadbookMap` (square map plate: white roads, vermilion route, numbered
  gate ticks / sector pips), `ModeStrip` (timer / gates / laps / position),
  `ResultSheet` (paper modal for finish/game over/results/rematch),
  `ToastRail` (one slot, ink plate with icon + message), `AlertBanner`
  (critical, wrong-way, respawned).
- **Icon set:** one inline SVG family, 20 px stroke, square caps (technical
  drawing feel) plus numbered badges for gates (1–10) and sectors (1–3).

### 4.4 In-game HUD layout sketches

**Desktop Free Roam / Endless (1440×900, safe inset 24 px):**

```
┌────────────────────────────────────────────────────────────────────────┐
│ ┌──────────────┐                                                       │
│ │ 10:31 · DAY  │   (small opaque timing chip; no FPS, no cheat-sheet) │
│ └──────────────┘                                                       │
│                                                                        │
│                                                                        │
│                                                                        │
│                                                                        │
│ ┌────────────────┐                    ┌───────────────────────────────┐ │
│ │ ROADBOOK MAP   │                    │ HEALTH ▓▓▓▓▓▓▓▓▓▓▓▓▓▓ 100%   │ │
│ │  (square 180)  │                    ├───────────────────────────────┤ │
│ │  white roads   │                    │  140              GEAR 4      │ │
│ │  vermilion YOU │                    │  KM/H   BOOST [####------] 62%│ │
│ └────────────────┘                    └───────────────────────────────┘ │
│  DIST 12.4 KM                                                          │
│                     [ toast rail: single line, icon + message ]        │
└────────────────────────────────────────────────────────────────────────┘
```

- Health: at 100% just a 4 px rule + `100%`; below 65% the rule thickens
  and turns amber with `HEALTH 48% · ENGINE`; critical adds a full-width
  hazard banner above the board (`▲ CRITICAL · 18% · ENGINE`), a solid
  vermilion strip on the board edge, the existing audio chime and a
  vignette pulse (pulse disabled in reduced motion; banner and words
  remain). Lamps become words (`ENGINE · OIL · TEMP`) with icons.
- Boost is a 10-segment bar + percentage; the boost colour is the board
  vermilion. Speed uses tabular monospace digits that never reflow.
- Keyboard cheat-sheet and FPS readout are removed from the driving HUD
  (controls move to Pause; FPS becomes an optional setting, default off).

**Mobile HUD — portrait 390×844 (touch):**

```
┌────────────────────────────────┐
│ 10:31              [cam] [⏸]   │   ← top row, 48px targets
│ ┌────────┐  ┌────────────────┐ │
│ │  MAP   │  │ HEALTH ▓▓▓ 100%│ │   ← square map (96px) under clock
│ │ 96px   │  │  0 KM/H  N     │ │   ← SpeedTower top-right (136×96)
│ └────────┘  │ BOOST [####--] │ │
│             └────────────────┘ │
│          [ toast rail ]        │
│                                │
│                        [BOOST] │
│                        [DRIFT] │
│                        [HORN ] │   ← aux row ≥48px high
│  (◀)  (▶)              (GAS)   │
│                  (BRAKE)       │
└────────────────────────────────┘
```

- Map is **always available** on touch (compact 96 px square under the
  clock), never hidden and never overlapping another cluster. Tapping it opens
  the Map Sheet (single-player pauses; disabled during an active MP race);
  see `docs/plans/mobile-controls-and-maps.md` §3 for the full map spec.
  The default handedness is right-handed (steer bottom-left, pedals+aux
  bottom-right); Settings → Controls → Touch layout mirrors the two thumb
  clusters for left-handed play.
- Portrait mode panels (Sprint timer / Ring laps): one full-width
  `ModeStrip` `x 12 → 378` between the top row and the map/tower grid
  (height 64–72 px); grid zones guarantee zero overlap with the map, tower,
  toasts or controls.

**Mobile HUD — landscape 844×390 (touch):**

```
┌─────────────────────────────────────────────────────────────┐
│ 10:31 [cam][⏸]  [ 0:02.381 · GATE 4/10 · → 251 m ]  [TOWER] │
│ ┌──────┐                                      HEALTH ▓▓ 100%│
│ │ MAP  │                                       140 KM/H N   │
│ └──────┘                                      BOOST [###--] │
│ (◀)(▶)              [BOOST][DRIFT][HORN]                    │
│                        [BRAKE] [GAS]                        │
└─────────────────────────────────────────────────────────────┘
```

- ModeStrip sits top-centre between the top-left controls and the top-right
  tower, never covering either; tests at 390×844 and 844×390 assert zero
  rectangle intersections for HUD clusters.

**Sprint HUD + finish:**

- ModeStrip: `HORIZON SPRINT · GATE 4/10`, mono timer `0:02.381` (44–56
  px), 10 numbered gate ticks (done = ink/white, next = vermilion), arrow +
  `251 m` in 14 px, optional delta. Same board component as every other
  mode.
- Finish: solid dim layer (scene dimmed, HUD hidden/suspended, touch
  controls disabled) + centered paper `ResultSheet`: kicker
  `SPRINT COMPLETE`, huge ink time, `BEST` row + vermilion `NEW BEST` tag,
  small mono stat row (top speed, gates), then **real buttons**:
  `RACE AGAIN` (ink primary; `T/Enter/A`), `MENU` (outline; `Esc/B`),
  optional `GARAGE`. Touch: full-width 52 px buttons, no keyboard hint
  (`TAP`/gamepad glyph per last input device).

**Ring Time Trial / Multiplayer race HUD:**

- Desktop: paper-free dark `ModeStrip` top-left under the clock (or
  top-right when clear of the gantry): `LAP 1/3` (18 px) + `LAP 0:00.000`
  (28 px mono), `TOTAL`, `LAST`, `BEST` (13–15 px mono), 3 numbered sector
  pills with state words/colours (purple best, green personal best, amber
  slower), record row; MP adds position `P2/8` and standings. Map square
  bottom-left with start line + sector highlights; SpeedTower bottom-right.
- Finish results use the same `ResultSheet`/result table component as W22
  results (RESTART / MENU buttons, touch-friendly).
- Minimap: opaque board with white roads, vermilion route, numbered gate
  ticks, sector pips and fixed N marker; day/night does not change the
  plate (it is opaque), only the scenery behind it. Region tint layer from
  the Surroundings milestone when it lands.

### 4.5 Menu / screen layout sketches

**Title — desktop (≥ 1024 px):** paper panel 420–460 px on the left; the
world occupies the right.

```
┌──────────────────────────────────────────────────────────────┐
│ (3D scene visible)                                            │
│ ┌───────────────────────────────┐                             │
│ │ OPEN-WORLD DRIVING  (label)   │                             │
│ │ HORIZON                       │                             │
│ │ DRIVE▮   (display + vermilion)│                             │
│ │ ───────────────────────────── │                             │
│ │ [ ▶ CONTINUE / NEW DRIVE ]    │  ink primary, 56 px         │
│ │ NEW DRIVE · start fresh    →  │  (only when a save exists)  │
│ │ ───────────────────────────── │                             │
│ │ PLAY                          │                             │
│ │ ENDLESS HIGHWAY        ∞   →  │  52 px rows, hairlines      │
│ │ HORIZON SPRINT  10 GATES   →  │                             │
│ │ TIME TRIAL       3 LAPS    →  │                             │
│ │ MULTIPLAYER      UP TO 8   →  │                             │
│ │ ───────────────────────────── │                             │
│ │ GARAGE · SETTINGS          →  │                             │
│ │ footer: v0.7 · autosave       │                             │
│ └───────────────────────────────┘                             │
└──────────────────────────────────────────────────────────────┘
```

- One filled primary action (Continue when a save exists, otherwise New
  Drive); when a save exists, New Drive is a quiet secondary row that warns
  it starts fresh. Secondary rows are paper with ink hairlines: 52–56 px,
  14 px label, 12 px mono meta, right arrow only. No inline badges, no
  per-row colour glows, no numbered eyebrows. Modes are grouped under
  `PLAY`; utilities below a divider.
- Fits 1280×720 without clipping: max 8 rows × 52 px + gaps ≈ 460 px +
  brand block ≈ 190 px + footer ≈ 30 px ≈ 680 px < 720 px.

**Title — portrait 390×844:** compact brand block (~120 px), primary
button 56 px full width, then modes as a 2-column grid of paper tiles
(4 tiles) + GARAGE/SETTINGS row; total menu ≤ 360 px so the car/world
stays visible. Touch legend removed from title (contextual hints only).

**Settings — desktop / phone:**

```
Desktop                                Phone (portrait)
┌────────────────────────────────┐     ┌──────────────────────┐
│ ←  SETTINGS              (✕)  │     │ ←  SETTINGS       ✕  │
│ ┌─────────┬──────────────────┐ │     │ [Display][Audio][A11y]│ tabs (scroll)
│ │ DISPLAY │ GRAPHICS QUALITY │ │     │ ── DISPLAY ───────── │
│ │ AUDIO   │ [ LOW ][ HIGH ]  │ │     │ GRAPHICS QUALITY     │
│ │ CAMERA  │ Quality desc…    │ │     │ [ LOW ][  HIGH  ]    │
│ │ A11Y    │ FIELD OF VIEW 62°│ │     │ 44px segmented       │
│ │ WORLD   │ [−] ──●────  [+] │ │     │ FIELD OF VIEW  62°   │
│ │         │ (48px hit area)  │ │     │ [−] ──●────  [+]     │
│ │         │ …                │ │     │ …                    │
│ └─────────┴──────────────────┘ │     │ [Reset section]      │
│ Changes apply immediately      │     │ Saved automatically  │
└────────────────────────────────┘     └──────────────────────┘
```

- Add `Accessibility` group: HUD scale (S/M/L), High contrast (On/Off),
  Reduced motion (System/On/Off); FPS counter (On/Off, default Off).
- Rows: label 14 px ink + description 13 px secondary; controls 48 px
  tall; left rail/tabs eliminate scroll confusion; footer shows "Saved
  automatically". Single close affordance (back arrow = close; drop the
  redundant X on desktop, keep one button on phones).

**Garage — desktop / phone:**

```
Desktop                                    Portrait (390×844)
┌────────────────────────────────────────┐ ┌──────────────────────┐
│  LIVE 3D PREVIEW (car large, 60%)      │ │  car preview 30vh    │
│                                        │ ├──────────────────────┤
│                          ┌───────────┐ │ │ GARAGE               │
│                          │ PAPER     │ │ │ HORIZON GT  · EQUIPPED│
│                          │ ┌───────┐ │ │ │ ┌──────────────────┐ │
│                          │ │Pulse  │ │ │ │ │Pulse│GT│Ridge│Trail│
│                          │ │GT  ▮  │ │ │ │ └──────────────────┘ │
│                          │ │Ridge  │ │ │ │ stats 2×2 + bars    │ │
│                          │ │Trail  │ │ │ │ paint 44px + names  │ │
│                          │ ├───────┤ │ │ │ [ USE THIS CAR ]    │ │
│                          │ │stats  │ │ │ └──────────────────────┘ │
│                          │ │paints │ │ │                        │
│                          │ └───────┘ │ │                        │
│                          └───────────┘ │                        │
└────────────────────────────────────────┘ └──────────────────────┘
```

- Roster rows 64–72 px: ink rules, vermilion left bar + `EQUIPPED` tag on
  the current car, name 15 px, class 12 px secondary, top speed mono.
  Detail: 4 stat tiles with ink bars + delta vs current car; paint swatches
  44×44 with names (Crimson, Navy, Chalk, Graphite, Silver, Amber, Forest,
  Violet) and a check mark; one clear action (`EQUIPPED ✓` disabled state
  or `USE THIS CAR` ink primary); Back 44 px. Landscape phone: 38% stage /
  62% paper sheet, 4 rows × 48 px, swatches wrap within 390 px height.

**Pause — desktop / phone:**

```
Desktop                                           Phone portrait
┌────────────────────────────────────────────┐    ┌──────────────────┐
│  PAUSED       FREE ROAM · 12:34 · 97%      │    │ PAUSED   FREE ROAM│
│  Controls: WASD …  |  [gamepad glyphs]     │    │ 12:34 · 97% · 4.2km│
│  ─────────────────────────────────────────  │    │ ──────────────── │
│  [ ▶ RESUME                         primary ]│    │ [ ▶ RESUME       ] │
│  [ ↻ RESTART RUN                           ]│    │ [ ↻ RESTART RUN  ] │
│  [ SETTINGS        display · audio · a11y  ]│    │ [ SETTINGS       ] │
│  [ GARAGE          vehicle · paint         ]│    │ [ GARAGE         ] │
│  [ QUIT TO TITLE   saves progress          ]│    │ [ QUIT TO TITLE  ] │
│  └──────────────────────────────────────────┘    │ ▸ Controls       │
└────────────────────────────────────────────┘    └──────────────────┘
```

- **Mode switching is removed from Pause** (your answer): no Endless/
  Sprint/Time Trial rows and no Change Mode row. Modes are chosen from the
  Title screen only; changing mode means `QUIT TO TITLE` (which saves the
  current run) and picking a mode there, with the existing leave-confirm
  guarded if mid-run progress would be lost.
- Session summary line (mode · time · distance · health · best if any)
  orients the player. Controls reference is collapsible and matches the
  last input device (keyboard / gamepad / touch).
- All buttons ≥ 48 px; landscape phone uses a compact 2-column card that
  fits 390 px height with 44 px rows.

**Game Over / Results / W22 rematch:**

- Game Over: paper `ResultSheet` with vermilion cause tag + icon, 4 mono
  stat tiles, primary `RESTART` (Enter/R/A), outline `GARAGE`, ghost
  `TITLE`; solid dim layer only (no blur).
- W22 results/rematch: same paper sheet + result table (position, driver,
  time/best lap/DNF, status chip), host sees ink-filled `REMATCH`, guests
  see waiting note, outline `LEAVE`; 48 px rows on touch; preserve all
  `data-mp-*` / `data-action` hooks.
- Sprint / Time Trial finish cards: same sheet, primary + secondary
  buttons, HUD suspended behind the dim layer.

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
- **High contrast** token set: pure black boards / near-white paper with
  full ink text, borders ≥ 50% white or solid ink, thicker health/boost
  bars and map lines, vermilion shifted to a higher-contrast variant.
- **Reduced motion:** System / On / Off; when on: disable vignette pulse,
  panel slides, toast slide (short fade only), boost-bar pulse/animation
  and gauge sweeps (camera shake has its own setting; leave it independent).
- **Screen readers:** remove blanket `aria-hidden` from `.hd-root`;
  expose static semantic structure (speed, gear, health, lap, position)
  in visually hidden live regions with throttled updates; announce only
  meaningful changes via `role=status` / `aria-live` (damage critical,
  wreck/respawn, lap, finish, wrong way); canvases get `role=img` +
  `aria-label` or a sibling text mirror; warning lamps use text words not
  just colour.
- **Zoom:** remove `maximum-scale=1, user-scalable=no` from the viewport
  meta (allow pinch zoom in menus; canvas game input unaffected).
- **Focus & keyboard/gamepad:** consistent visible focus ring (2–3 px
  solid ink outline + 2 px paper gap on paper; 3 px vermilion/white double
  ring on boards), modal focus trap + restore, Back/Escape semantics
  consistent, gamepad DPad/stick navigation + A/B for all menu views
  (switch glyph hints by last input device).
- **Touch targets:** minimum 44×44 px everywhere, 48 px for primary
  controls and driving aux row; spacing ≥ 8 px.
- **Contrast:** all text ≥ 4.5:1 (large ≥ 3:1) over its actual surface;
  every HUD cluster sits on an opaque board so scenery can never lower the
  contrast.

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
| **0 — Audit, direction & mockups** | This document + decisions in §7 + rendered mockups in `docs/plans/mockups/` | Mockups reviewed/signed off (direction already chosen by orchestrator per user's "use different, decide") | Docs only |
| **1 — Foundation, tokens, Settings, accessibility plumbing** | New "Pit Board" token layer (paper/board/signal/type/space) and shared primitives (paper buttons, ink-bordered inputs, segmented, slider, switch, paper sheet + solid dim, focus ring, safe-area frame); refactor Settings to paper sheet with category rail/tabs + mobile sheet; add Display/Accessibility options (HUD scale, high contrast, reduced motion, FPS toggle); settings schema migration; remove zoom block; fix settings overflow | Settings fits 1280×720 + 390×844 + 844×390 with ≥ 44 px controls, readable 13–14 px text, no clipped rows, keyboard/touch usable | `qa`, `qa:mobile`, `qa:pov` (settings camera + mobile camera button), `qa:visual`, `qa:garage` (settings unaffected) |
| **2 — Core in-game HUD** | Mode-aware HUD shell; opaque timing-board cluster (`SpeedTower`: tabular speed + gear + segmented boost + `HealthRule`); canvas scale via HUD scale; remove keyboard cheat-sheet + FPS from default; damage/critical hazard banner + non-colour cues; driver-view adaptation; touch layout grid zones with always-visible map (detailed in M9 `MB-01`/`MB-02`); fix Sprint/Ring overlaps; toasts moved to collision-free slot | On desktop + both phone orientations, HUD clusters never intersect; every HUD text sits on an opaque board; critical damage is obvious (icon+word+colour); no text < 11 px; speed/gear readable at S/M/L; FPS off by default; all existing HUD data hooks intact | `qa`, `qa:damage`, `qa:endless`, `qa:mobile`, `qa:aaa`, `qa:visual`, `qa:pov`, `qa:roads` (minimap debug), new `qa:ui` (M9 `MB-01`/`MB-02`), `qa:perf` when available |
| **3 — Menus: Title, Pause, Game Over, Garage (settings already done)** | Apply paper tokens/components; title hierarchy + 1280×720/phone fit; pause IA (session summary, **mode switching removed from Pause** — modes only on Title after Quit to Title, 48 px rows, controls reference); Game Over paper sheet; garage layout/stat bars/paint names/44 px swatches/equipped state; landscape compact cards | All targets ≥ 44 px; no viewport overflow at 1280×720, 390×844, 844×390; title menu ≤ 380 px tall on portrait; Pause has no mode-switch entries; garage/stat/paint changes still persist; selectors intact | `qa`, `qa:garage`, `qa:damage`, `qa:aaa`, `qa:visual`, `qa:mobile`, `qa:pov` |
| **4 — Mode HUDs, finish cards, multiplayer & W22 results** | Sprint panel + finish `ResultCard` actions; Time Trial/Ring race panel + finish card + results; Endless extras; Multiplayer setup redesign (2-column desktop, compact phone/landscape, 44–48 px inputs/swatches, proper code field), leave confirm, W22 results/rematch/respawn overlay using shared components | Sprint/TT finish reachable by tap/click/keyboard/gamepad; HUD panels never hidden by overlaps; MP create/join/quick/vehicle/paint flows pass desktop+mobile; W22 results/rematch selectors pass | `qa:sprint`, `qa:circuit`, `qa:endless`, `qa:race`, `qa:damage`, `qa:mobile`, `qa:visual`, `qa:aaa` |
| **5 — Minimap system + notifications** | One minimap renderer (day/night adaptive contrast, route/gate/sector/start markers, pick-up Surroundings region tints when that milestone lands) shared by desktop, compact touch map and Map Sheet (M9 `MB-03`: pan/zoom/recenter, single-player pause, MP race disabled); toast/banner system with priority queue; wrong-way/respawn/finish/critical alerts; input-aware hints (keyboard/gamepad/touch) | Map readable day/night on all modes & devices; markers match world state; toasts never overlap mode panels; critical/wrong-way/respawn clear without colour-only | `qa:roads`, `qa:sprint`, `qa:circuit`, `qa`, `qa:visual`, `qa:mobile`, `qa:aaa`, `qa:ui` (M9 `MB-03`), `qa:perf` |
| **6 — Touch controls + responsive polish** | Touch layout grid both orientations (M9 `MB-01`/`MB-02`/`MB-04`: hand setting/mirroring, token sizes/floors, slide-steer, release-all, safe-area tokens, tablet sizes); aux buttons ≥ 48 px high; GAS/BRAKE/steer sizing; safe-area insets verified; landscape menus; no pinch zoom block; tap target sweep | Tap targets ≥ 44 px everywhere; controls clear of speedo/health/map/toasts; portrait and landscape phone flows for title/settings/garage/pause/race all fit | `qa:mobile`, `qa:garage`, `qa:sprint`, `qa:circuit`, `qa:pov`, `qa:race`, `qa:visual`, `qa:ui`, `qa:perf` |
| **7 — Accessibility & final polish** | End-to-end HUD scale/high contrast/reduced motion, screen-reader live regions + canvas labels, focus traps/restoration, gamepad menu navigation, contrast audit, visual sweep day/night, docs/handoff, release prep per `docs/RELEASES.md` | Full serial QA matrix green (0 console issues) + manual checklist across 1440×900, 1280×720, 390×844, 844×390 in all modes; accessibility checks pass; release-ready docs | Full matrix: all `qa:*` incl. `qa:race`, `qa:pov`, `qa:garage`, `qa:circuit`, `qa:sprint`, `qa:endless`, `qa:mobile`, `qa:visual`, `qa:damage`, `qa:aaa`, `qa:solid`, `qa:lanes`, `qa:handling`, `qa:crash`, `qa:performance`-budget suites, `qa:preview` |

---

## 6. Risks and constraints

- **QA selector stability:** scripts drive `data-action`, `data-view`,
  `data-touch`, `data-camera`, `data-setting`, `data-go`, `data-pause`,
  `data-mp-*`, `data-race*` and state classes. Refactor CSS/components
  first, preserve all hooks; where markup moves, update the affected QA
  script in the same commit with the orchestrator/QA gate.
- **Performance:** "Pit Board" uses no `backdrop-filter` at all (today's
  glass cards blur up to 24 px and the Game Over scrim blurs 9 px over the
  full scene); moving to flat paper/board surfaces removes that cost.
  Keep HUD DOM updates throttled and allocation-free; canvas gauges redraw
  only on change; HUD scale multiplies canvas draw sizes without
  reallocating canvases.
- **Settings/save compatibility:** new settings fields must be optional
  with defaults and pass existing save validation/migration (current
  save/settings schema is v2; add a v3 migration only if needed).
- **Coordination:** W22 (`feat/v0.8-w22`, both net and UI handoffs now
  complete) touches `src/ui/menus.ts`, `hud.ts`, `ui.css` for results/
  rematch/leave; land W22 first, then base Phase 4 on its markup.
  `feat/fleet-realism` only touches camera/car/models, no UI collision.
  Surroundings Overhaul is approved; its minimap region tint feeds into
  Phase 5 here from a shared palette source.
- **No regression to gameplay:** HUD/menu work only; do not change input
  mapping, camera anchors, physics, race rules, timers or records.

---

## 7. Decisions (answered 2026-12-27)

1. **Visual direction** (user: "use different, decide"): the first draft's
   "Horizon Instrument" (dark glass, orange/cyan glow) is dropped. New
   direction chosen by the orchestrator: **"Pit Board"** — flat ink-on-paper
   menus and opaque dark timing-board HUD, vermilion signal colour, tabular
   monospace numerals, no blur/glass/glow (§4).
2. **Mockups** (user: "try render"): rendered static mockups were produced
   without touching game code — see `docs/plans/mockups/` (HTML source +
   rendered PNGs: title, settings, garage, HUD desktop/phone, Sprint,
   Ring, Pause, Game Over, results, phone layouts). Review artifact for
   Phase 1 start.
3. **Title menu** (user: sounds good): approved — Continue/New Drive is the
   single primary action, secondary rows uniform, inline badges and per-row
   colour glows dropped, title-page touch legend removed.
4. **Pause** (user: remove from pause; only show new game mode options on
   main menu or reset): **mode-switching actions are removed from Pause
   entirely.** Pause keeps Resume, Restart Run, Settings, Garage and Quit
   to Title (saves). New modes are chosen only from the Title screen
   (reached via Quit to Title), guarded by the existing leave-confirm when
   a run would be lost.
5. **HUD content** (user: ok for now): approved — remove the permanent
   keyboard cheat-sheet and the default FPS readout; show a compact map on
   touch in every mode.
6. **Mode HUD specifics** (user: ok): approved — mode matrix §4.6 (no
   distance in Sprint/Time Trial, health integrated in the timing-board
   cluster).
7. **Accessibility settings** (user: ok): approved — HUD scale (S/M/L),
   High contrast, Reduced motion (System/On/Off), FPS toggle, and removing
   the pinch-zoom block.
8. **Phased order** (user: ok): approved — phases 0–7 as listed; each phase
   merges only after its listed QA suites plus the full serial matrix pass;
   milestone release follows the normal approval process after v0.8.0.

**Approval status:** answers recorded; rendered mockups in
`docs/plans/mockups/` are ready for a look. No game code has been changed
yet; Phase 1 starts on a feature branch once you give the go-ahead on the
rendered mockups.

### Rendered mockups (`docs/plans/mockups/`)

Static HTML/CSS source (`index.html`, `style.css`, `render.mjs`; no game
code, no external assets or fonts) rendered with the repo's existing
`playwright-core` Chromium into `png/`. Each artboard is a full viewport
size (1440×900 desktop, 390×844 portrait phone, 844×390 landscape phone);
scenery behind the panels is a flat CSS stand-in for the 3D world.

| PNG | Screen | Viewport |
|---|---|---|
| `title-desktop.png` | Title menu — Continue primary, uniform rows, no legend | 1440×900 |
| `title-mobile.png` | Title menu — bottom paper sheet, 2×2 mode tiles | 390×844 |
| `settings-desktop.png` | Settings — category rail, segmented/slider/switch rows | 1440×900 |
| `settings-mobile.png` | Settings — tabbed sheet, full-width controls | 390×844 |
| `garage-desktop.png` | Garage — live preview + roster/stats/paint sheet | 1440×900 |
| `hud-desktop-day.png` | Free Roam / Endless HUD — opaque timing board, Roadbook map, distance, toast | 1440×900 |
| `hud-desktop-critical.png` | HUD — critical damage hazard banner + lamps on board | 1440×900 |
| `hud-mobile-portrait.png` | Touch HUD — clock, camera/pause, always-on map, tower, aux row + pedals | 390×844 |
| `hud-mobile-landscape-sprint.png` | Touch HUD landscape — Sprint gate strip between controls and tower | 844×390 |
| `ring-hud-desktop.png` | Time Trial / Ring HUD — lap/sector board + circuit map + tower | 1440×900 |
| `pause-desktop.png` | Pause — session summary, controls reference, no mode switching | 1440×900 |
| `pause-mobile.png` | Pause — portrait paper card | 390×844 |
| `gameover-desktop.png` | Game Over — cause tag + stat tiles + Restart/Garage/Title | 1440×900 |
| `sprint-finish-desktop.png` | Sprint finish — big time, best row, stat tiles, Race Again/Menu | 1440×900 |
| `results-desktop.png` | W22 multiplayer results — table, status chips, Rematch/Leave | 1440×900 |
| `mp-setup-desktop.png` | Multiplayer setup — driver/vehicle/paint + room code/actions | 1440×900 |

Re-render locally with `node docs/plans/mockups/render.mjs` from a checkout
that has `playwright-core` installed (writes to `docs/plans/mockups/out/`).
