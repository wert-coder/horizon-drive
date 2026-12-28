# HUD & UI/UX Overhaul — Direction C "Telemetry" (mockups + implementation plan)

Status: **full mockup set rendered and audited; awaiting explicit user
approval before any implementation.** Planning/design artifacts only — no
game, HUD or CSS code has been changed. Branch `docs/ui-hud-telemetry` (from
`main`, v0.7.0); production remains v0.7.0.

Related documents: the audit that started this work is
[`hud-ui-overhaul.md`](hud-ui-overhaul.md); the touch-control and mobile map
specification is [`mobile-controls-and-maps.md`](mobile-controls-and-maps.md);
performance budgets are in
[`performance-optimization.md`](performance-optimization.md). Mockup sources,
renders and the render script live in [`telemetry/`](telemetry/README.md).

---

## 1. Decision trail

1. The first implementation attempt (blue "clean racing-sim" styling on top
   of the existing UI) was **rejected** — the look was wrong.
2. Three complete direction boards were presented: **A Broadcast**,
   **B Sunset Arcade**, **C Telemetry**. The user chose **C — Telemetry**.
3. The user chose **"Full mockup set first"**: mock up all 9 screens plus the
   phone layout, get approval, then implement. No implementation code is
   written before sign-off.
4. This document is that mockup package. The superseded blue-direction docs
   branch is not part of this plan.

---

## 2. Direction C — Telemetry design system

Carbon void, carbon-white ink, one accent (the original Horizon orange) used
quietly as 3px edge markers and primary actions. Hairline rules, 4px corners,
dark glass panels, tabular numerals, two system sans faces. Red is reserved
for danger, amber for warnings, green for gains; colour is never the only
signal (every state also carries text and/or an icon).

### 2.1 Colour tokens (`tokens.css`)

| Token | Value | Use |
|---|---|---|
| `--c-void` / `--c-void-2` | `#0c0d0f` / `#111316` | Base carbon surfaces |
| `--c-panel` | `rgba(10, 11, 13, 0.92)` | Standard glass panel |
| `--c-panel-strong` | `rgba(9, 10, 12, 0.96)` | Modals, countdown board, toast danger |
| `--c-panel-soft` | `rgba(10, 11, 13, 0.88)` | HUD chips, secondary glass |
| `--c-border` / `--c-border-strong` | white 14% / 24% | Hairline panel edges |
| `--c-rule` / `--c-rule-soft` | white 12% / 8% | Row dividers |
| `--c-raised` / hover / press | white 5.5% / 10% / 15% | Quiet controls, segmented options |
| `--c-text` | `#f3f3f0` | Primary ink |
| `--c-text-2` | `#c9ccd0` | Secondary |
| `--c-text-3` | `#a8adb5` | Labels, hints (still ≥ 4.5:1) |
| `--c-text-inverse` | `#160805` | Ink on orange |
| `--c-accent` | `#ff6a3d` | Primary buttons, 3px markers, focus row edge |
| `--c-accent-bright` | `#ff835c` | Accent **text** on orange-tinted surfaces, selected-row accents |
| `--c-accent-press` | `#e8552a` | Pressed primary |
| `--c-accent-soft` / `--c-accent-line` | orange 16% / 55% | Toggle-on, chips, outlines |
| `--c-danger` | `#ff8a8a` | Danger text / icons |
| `--c-danger-solid` / press | `#cf2f37` / `#b2272e` | Destructive buttons |
| `--c-warning` | `#ffc56b` | Warnings, slow splits, "not ready" |
| `--c-gain` | `#55e39a` | Gains, "saved", "ready", negative split delta |

**Why panel alpha is 0.92/0.96:** contrast is verified against the worst-case
backdrop — glass composited over pure white (brightest possible frame), not
over the dark game scene. `--c-accent` (`#ff6a3d`) is only 4.6:1 on
accent-soft and 4.12:1 on accent-tint, so any accent **text** on an
orange-tinted/selected surface uses `--c-accent-bright` (`#ff835c`) instead.

### 2.2 Type

- Families: `--font-sans` **Avenir Next** (UI), `--font-data` **DIN
  Alternate** (timers, speed, numerals). System fonts only — no web fonts.
- Scale: **12 / 14 / 16 / 20 / 24 / 32 / 48**, speed **72** desktop / **40**
  phone, brand 60 desktop / 36 phone. Every token is `max(12px, …)`, so no
  text drops below 12px at any viewport.
- HUD has its own scale (`--hud-*`) driven by `--hu = --u × --hud-scale`
  (user HUD scale 80–130%).
- Weight 500 / 600 / 700; labels are uppercase 600 with 0.14em tracking;
  data uses tabular figures with 0.03em tracking.

### 2.3 Layout, spacing, motion

- Desktop reference **1920×1080**; `--u = clamp(min(w/1920, h/1080), 0.75,
  1.5)`; 8px grid with 4px fine steps; 32px page margins (`--margin`).
- Radii: 4px panels/controls, 3px chips, 2px details, round only for toggles.
- Motion: 150ms fast (hover/press), 200ms medium (toggles), 250ms slow
  (panels, sheets); one ease `cubic-bezier(0.2, 0.7, 0.2, 1)`.
  `prefers-reduced-motion: reduce` collapses durations and pulses to instant
  fades.
- Focus: 2px white ring with a 2px carbon gap (`--focus-ring`); accent variant
  `--focus-ring-accent` on orange-tinted rows. The same model for mouse,
  keyboard, gamepad and touch.
- Z layers: backdrop 0, screen 1, HUD 10, overlay 20, toast 30, modal 40.

---

## 3. Mockup set

All 9 screens + phone layout + a component/state sheet, rendered at
**1280×720, 1920×1080, 2560×1440 and 844×390**. The 844×390 view switches to
the phone layout automatically (landscape, `max-height: 520px`).

| # | Screen | Desktop (1920) | Phone (844×390) |
|---|---|---|---|
| 1 | **Title** | Brand block + wordmark top-left, version/build tag, 8-item menu (Continue first, 2-col groups for secondary actions and modes), current-vehicle card bottom-right, hint legend bottom-left | Brand + 2-col menu grid, 3-col action row, 2-col mode grid; vehicle card hidden |
| 2 | **Mode select** | Left list of 4 modes + selected-mode detail panel (description, laps/circuit stats, Start + Change vehicle) | List + detail stacked; stats wrap |
| 3 | **Garage** | Left vehicle list (4 cars, top speed), centre 3D car hero on a turntable, right panel (name, class, stats bars, paint swatches, Drive button), Saved chip | Vehicle list above/left, selected car panel with paint swatches (4×48px grid) and Drive; hero backdrop |
| 4 | **Lobby** | Room code + copy, 8-driver grid (You/Host/Ready/Not ready/Open seats), paint swatches, Your setup (name field, laps segmented, circuit card, Leave/Ready/Start race), connection chip | Room panel left, setup panel right (no name/paint/car fields, laps + circuit + actions) |
| 5 | **Settings** | 3 columns: Display (Quality, Camera, HUD scale, FOV, Day cycle), Accessibility (Reduced motion, High-contrast HUD, Hold to boost, Audio: volume/effects/music), Controls (Units, Steering sensitivity, Camera shake, Racing line + Good to know); footer: Clear save data, Nav hints, Reset defaults, Done | Display (left) + Accessibility (right); **Audio and Controls panels hidden**; footer actions move to the top-right bar: **Clear save data**, Reset defaults (icon), **Done** — all 48px |
| 6 | **HUD (race)** | Corners: top-left Position/Lap/Checkpoint, top-centre Timer + split delta, top-right Minimap + Pause, bottom-right Speed 72px / Gear / Boost / Damage (hidden until damaged), bottom-centre one notification at a time | Position/Lap top-left, timer top-centre, minimap 128px + pause top-right, notification below timer, speed cluster bottom-centre (40px speed, gear, Boost + Damage meters), Boost + Drift stacked above steering bottom-left, Brake + Gas bottom-right |
| 6a–d | **HUD states** | Free roam (`hud-free`: Top speed/Distance + minimap + speed + toast), Endless (`hud-endless`: Distance/Score/Best), Danger (`hud-danger`: critical warning + slow split + damage), Countdown (`hud-countdown`: dark glass board with 72px+ numeral + "GET READY") | All four rendered at 844×390 |
| 7 | **Pause** | Overlay: pause card (Resume focused, Restart run, Settings, Quit to title) + Current run card (position, lap, best lap, elapsed) + footnote that quitting asks for confirmation | Compact stacked pause card, Resume 48px, buttons 2-up |
| 8 | **Results** | Header (mode · circuit · laps, Race Complete, Results saved chip), 8-driver table with You row, summary panel (New best total, position, total time, best lap, previous best, improvement, Race again, Garage, Title) | Table + compact summary (previous-best row hidden), Race again full width, Garage + Title 2-up |
| 9 | **Game Over** | Danger-accented panel: Run Over, cause line, 4 stats (Distance, Score, Top speed, Near misses), personal best note, Retry run (primary, focused), Garage, Title | Same, compact; stats 2×2; actions stacked/2-up with 48px targets |
| — | **Dialogs** | Quit to title and Clear save data confirmations with safe action focused first, warning strip, Cancel + destructive action | Same, phone sized |
| — | **Components & states** | One 1920×1080 review sheet: type & colour tokens, buttons (primary/secondary/danger × default/hover/focus/pressed/disabled/loading, icon buttons), chips & meters, HUD corners, inputs (default/hover/focus/disabled/error + retry/loading), selection controls (segmented, slider, switch, swatches + disabled), selection & navigation rows (default/hover/focus/disabled + input hint legend), toggle/ghost/danger buttons, notifications, confirm dialogs, shape/spacing/motion, state & layout rules | — |

Supporting mockup details: 51 review renders in `docs/plans/telemetry/review/`
(JPG q86, ~5.9 MB total) and 5 compressed real-game backdrops in
`docs/plans/telemetry/bg/` (~604 KB).

---

## 4. HUD corner map

```
┌──────────────────────────────────────────────────────────────┐
│ TOP-LEFT            TOP-CENTRE              TOP-RIGHT        │
│ Position · Lap      Timer + split delta     Minimap + Pause  │
│ Checkpoint          (split: green gain,     (220px desktop,  │
│  or Distance/Score   amber slow, red loss)   128px phone)    │
│                                                              │
│                       (centre stays clear —                  │
│                        countdown + critical warnings only)   │
│                                                              │
│                     BOTTOM-CENTRE          BOTTOM-RIGHT      │
│                     one notification       Speed 72px · Gear │
│                     (danger > race event   Boost · Damage    │
│                      > info; info 2.5s)    (damage hidden    │
│                                             until damaged)   │
└──────────────────────────────────────────────────────────────┘
```

HUD rules carried from the functional redesign spec:

- Centre stays clear except the countdown board and critical warnings.
- Notifications: one at a time, priority **danger > race event > info**;
  info fades after 2.5s; desktop bottom-centre, phone directly below the
  timer; slow splits are amber.
- Damage is hidden until the car is damaged; free roam shows Boost only.
- Boost and Drift are both on the left, stacked above steering on phone.
- Minimap is top-right with the pause button beside it (as in the spec).
- HUD scale (80–130%) multiplies HUD only via `--hu`; however HUD text never
  goes below 12px.

**Deviation from the direction board (flagged for approval):** the board
sketched the minimap at bottom-left and pause at bottom-centre. The mockups
follow the later functional corner spec — **minimap top-right, pause beside
it, notifications bottom-centre** — because it keeps the centre and bottom
racing line clear and matches the touch layout.

---

## 5. Phone layout (844×390 and similar landscape phones)

- Separate layout, not a squeeze of desktop: 16px margins with
  `env(safe-area-inset-*)`; `--u` fixed at 1; phone type floor 12px; speed 40px.
- Touch targets ≥ 48px with ≥ 8px gaps (audited; 47.5px tolerance for
  sub-pixel rendering). Steering bottom-left (two 72px buttons), pedals
  bottom-right (Brake and Gas 72×88), Boost + Drift (72×48) stacked above
  steering on the left, speed cluster bottom-centre, minimap 128px top-right
  with a 48px pause button.
- Notifications sit below the timer; speed cluster and HUD chips stay out of
  the bottom thumb zones (audited).
- Dialogs and pause keep 48px buttons; secondary actions drop key hints and
  optional copy.
- Settings on phone shows Display + Accessibility only; Audio and Controls
  stay at their saved values and are edited on desktop/tablet. Clear save
  data, Reset defaults and Done remain reachable in the top-right bar so
  save-data management is never hidden.

---

## 6. States and inputs

- Every interactive element defines default / hover / focus / pressed /
  disabled; async actions add loading (label stays, spinner shows, action
  locked) and fields add error (icon + border + message text).
- Hints use `kbd` chips for keyboard and gamepad/mouse/touch labels where
  relevant; the components sheet includes the full legend (Navigate, Enter,
  Esc, P, D-pad/A/B, Click/Tap).
- Disabled controls keep readable text (no opacity fade below contrast) and
  use background, border and text tokens instead.
- Colour never carries meaning alone: chips pair icon + text ("Saved",
  "Not ready", "Destroyed", "Wrong way"), split deltas pair arrow + value,
  meters pair icon + label + value.

---

## 7. Mockup verification (automated audit)

Run: `node docs/plans/telemetry/render.mjs --verbose` (see
[`telemetry/README.md`](telemetry/README.md)).

| Check | Result |
|---|---|
| Jobs rendered | **51** (9 screens × 4 viewports + 15 state renders) |
| Jobs with issues | **0** |
| Console / page / request errors | **0** |
| Text below 12px | 0 |
| Stage overflow / off-viewport elements | 0 |
| Clipped overflow | 0 |
| HUD corner cluster overlaps | 0 |
| Phone touch targets < 48px / gaps < 8px | 0 |
| Phone HUD clusters in thumb zones or colliding with touch | 0 |
| Worst-case contrast pairs ≥ 4.5:1 | **28 / 28** |

Contrast highlights (worst case = panel over pure white `#1e1f20` unless
noted):

| Pair | Ratio | Pair | Ratio |
|---|---|---|---|
| text on panel | 14.85:1 | accent-bright on panel | 6.80:1 |
| text-2 on panel | 10.24:1 | accent on panel | 5.80:1 |
| text-3 on panel | 7.32:1 | accent on accent-soft .16 | 4.60:1 |
| text-3 on white-tint .15 | 4.54:1 | accent-bright on accent-tint .22 | 4.83:1 |
| danger on panel | 7.28:1 | accent-bright on selected row | 5.41:1 |
| warning on panel | 10.57:1 | accent-ink on accent | 6.89:1 |
| gain on panel | 10.09:1 | white on danger hover | 4.91:1 |
| text on modal-warn | 14.45:1 | text on toast-danger | 14.85:1 |

Full table lives in `docs/plans/telemetry/audit.json`.

**What the audit does not cover:** these are static HTML mockups. Hover,
loading transitions, keyboard focus traversal, gamepad navigation, live
timer updates and real three.js scenes over the HUD are specified and shown
as states, not exercised interactively. The implementation phases below
verify those in the running game at the same four viewports.

---

## 8. Mockup sign-off checklist

- [ ] Direction C palette / type / density approved across all 9 screens.
- [ ] HUD corner map approved, including minimap + pause top-right and
      notifications bottom-centre (deviation from the direction board).
- [ ] Phone layout approved, including hidden Audio/Controls on phone,
      footer actions moved to top-right, and hidden Previous best row on
      phone results.
- [ ] Components & states sheet approved as the single source for controls.

Implementation starts only after explicit user approval. Any requested
mockup changes are applied to `docs/plans/telemetry/` and re-rendered first.

---

## 9. Implementation plan (draft — starts after sign-off)

No new dependencies, no new game assets, no QA threshold changes,
`scripts/qa-race.mjs` untouched. Probes, logs and full-size screenshots stay
outside the repo; docs carry only compressed review images if useful. Every
phase ends with screenshots at **1280×720, 1920×1080, 2560×1440, 844×390**
and waits for user OK before the next phase.

| Phase | Scope | Deliverables | Exit gate |
|---|---|---|---|
| **T1 — Foundation** | Token layer in game CSS (one definition per token), `--u`/`--hu` scale, type floor, focus ring, motion + reduced motion, base controls (buttons, inputs, segmented, slider, switch, swatches, chips, panels, dialogs), icon set | Tokens + primitives wired into the real app shell; a live components view or reference screen | 4-size screenshots; `npm run check`; user OK |
| **T2 — Race HUD & overlays** | HUD corner clusters, all modes (Time Trial, Sprint, Endless, Free Roam), damage/boost meters, minimap, notifications queue with priority + timings, countdown, pause, quit/clear confirmations, results, Game Over; HUD scale, high-contrast HUD, hold-to-boost | Live HUD in every mode, phone touch HUD, overlays | 4-size screenshots in each mode; user OK |
| **T3 — Menus** | Title, mode select, garage, multiplayer lobby, settings; phone menu layouts; state coverage (loading/error/disabled) | All menu screens live | 4-size screenshots; user OK |
| **T4 — Inputs, a11y & QA** | Unified focus model across keyboard, gamepad, mouse and touch; screen-reader labelling for HUD data; reduced-motion audit; contrast re-check against real overlays; QA matrix + docs (`STATE.md`, task board, handoff) | Passed `npm run check`, `npm run check:worker`, `npm run build`, local serial QA matrix; screenshots at 4 sizes | Final user OK; merge/deploy only on explicit per-branch approval |

Open implementation decisions to settle at T1 kickoff: whether the HUD moves
from canvas to DOM entirely (per the audit, screen-reader labelling and text
floors need DOM text or a parallel accessible layer), and how existing
settings storage keys map onto the new Settings screen.

---

## 10. Open items

- **Mockup approval** — required before starting T1.
- **`fix/w23-qa-01-02`** (W23-QA-01/02 verification) is complete and still
  awaits explicit approval to merge into `main`; not touched by this branch.
- **`docs/ui-hud-redesign`** — superseded blue-direction mockups branch;
  disposition (delete or archive) to be confirmed by the user.
