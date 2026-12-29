# Broadcast Relaunch — handoff (`feat/broadcast-relaunch`)

Status: **released in v0.8.0 (2026-12-29)** — implemented on
`feat/broadcast-relaunch` (branched from `main` at `274af5d`), merged into
`main`, tagged `v0.8.0`, deployed and live-verified. Release record:
`docs/handoffs/v0.8.0.md` and `docs/QA.md` § Release verification — v0.8.0.
Plan: `docs/plans/relaunch-realism.md`.

Commits on the branch:

- `28377e7` — import Browser GP Broadcast UI base (zip) + relaunch plan.
- `8aef887` — merge `fix/w23-qa-01-02` (worker alarm loop strictly in the
  future, menu focus never stolen from the active view).
- `f8e4c88` — realism/map/endings/multiplayer pass + docs (this note),
  including the HORIZON DRIVE rebrand.
- `release: v0.8.0` — release-prep commit (version 0.8.0, footer
  `V0.8 · AMALFI COAST`, CHANGELOG/README/STATE/QA/TASKS/RELEASES), merged to
  `main` and tagged `v0.8.0`.

## What changed

### 1. Base UI + repository integration
- Broadcast UI (F1-style timing strip, centre-bottom telemetry dash,
  draggable heading-up radar, compact title/pause/garage/settings) is the
  base shell. The zip's UI came branded for its "Browser GP" / "HORIZON GP"
  design demo (Grand Prix broadcast styling); the product name is Horizon
  Drive, so the title lockup now reads **HORIZON / DRIVE** (second word in
  the broadcast red accent) and the HUD timing strip reads **HORIZON DRIVE**.
  No visible "GP" remains; "Browser GP" only survives as provenance in docs
  and CSS identifiers. Google Fonts removed — self-contained system font stacks; no
  third-party runtime requests (single-player network scope unchanged:
  same-origin `/ws` + `/api/health` only).
- Repository systems kept intact: worker/DO, wrangler config, all QA scripts,
  docs, save/settings rules. Handling and bridge constants restored to `main`
  values so existing driving behaviour is preserved.
- Stunts disabled (`STUNT_SPECS = []`); props/boundary extended to the
  ±3060 m playable ring.
- Mobile: compact title fits all actions above the fold (portrait and
  landscape); saved-title landscape overflow fixed in `src/ui/broadcast.css`
  (`@media (max-height: 520px) and (orientation: landscape)`); touch layouts
  reflow the radar via CSS so the minimap never sits under thumb controls;
  phone results fonts raised in `src/ui/ui.css` (8 rows fit 844×390 and
  390×844, measured).

### 2. Real Amalfi map
- `src/world/satellite-map.ts`: the 2048² satellite-hillshade relief is now an
  incremental job (height grid → open-sea flood fill → per-row colour →
  decoration). `getSharedRelief()` bakes it in ~5 ms per-frame slices while the
  title screen is up (ready ~11 s after title on the reference machine);
  `getSharedRelief(..., true)` completes any remaining work synchronously for
  the world map. Sampling uses the new `WorldSampler.staticReliefAt` so a
  background bake never mixes endless/circuit geometry into the static map.
- Both the full-screen world map (`src/ui/world-map.ts`) and the driving radar
  (`src/ui/hud.ts`) read the same shared 2048² canvas. The radar keeps a 640²
  quick bake for the first frames until the shared raster is ready; once ready
  `__HD__.mapDebug().reliefRes` / `.sharedReliefRes` report 2048. First `M`
  open after preheat takes ~11 ms instead of ~3.2 s.
- Ocean flood fill from the map border: only water connected to the open sea
  is drawn as sea, enclosed low basins stay terraced valley (no inland lakes).
- 17 GPS landmarks + 3 gallerie = 20 pins with real names (Positano · Spiaggia
  Grande, Positano · Santa Maria Assunta, Praiano, Furore · Fiordo,
  Viadotto della Costiera, Conca dei Marini · Capo, Ravello · Villa Rufolo,
  Scala, Agerola · Monte Lattari, Tramonti, Valle delle Ferriere, Atrani,
  Amalfi · Cattedrale di Sant'Andrea, Minori, Maiori, Cetara, Vietri sul Mare
  + gallerie). Road shields baked along their corridors: SS163 ×3, SS366, SP1,
  SP2, SP7, SP208.
- World map overlay rebuilt: full-screen 1536 canvas over the shared basemap,
  pan/zoom 1–4.5×, keyboard (`Tab` cycle, `Enter` route, `F` fast travel,
  `X` clear, `R`/`0` reset view, `C` centre, `M`/`Esc` close), GPS route with
  distance/ETA, fast-travel locked during timed/streamed modes, legend, scale
  bar, north arrow, live coordinates. Responsive phone layout.
- Telemetry biome labels and HUD drive labels use real names (MONTI LATTARI,
  VALLE DI TRAMONTI, AMALFI COAST, POSITANO, SS163 AMALFI DRIVE, HORIZON RING,
  ENDLESS HIGHWAY, VALLE DELLE FERRIERE; the old invented labels are gone from
  displayed strings).

### 3. Crash logic & zone damage (`src/vehicle/car.ts`)
- Zone damage refines stage effects by where impacts landed:
  - engine: power ×(1 − 0.22·z), top speed ×(1 − 0.14·z), leak rate ×(1 + 0.8·z);
  - front: steering lock ×(1 − 0.22·z), brake ×(1 − 0.12·z), extra steer pull;
  - rear: brake ×(1 − 0.1·z), rear lateral grip cap ×(1 − 0.16·z);
  - left/right: side drag + steer pull `0.028 · (right − left)`.
- Zone damage clears on fresh runs/restarts (`restoreForNewRun`, `setHp`,
  healing `applyServerHp`). `debugContact` (`collisionProbe`) is now fully
  side-effect free for zones too; QA-only `__HD__.setZoneDamage()` added.
- `scripts/qa-damage.mjs` gained check for engine power/top speed, stage+zone
  cap composition, steering pull/lock, and side drag (48 checks total).
- Existing crash/damage systems verified unchanged: shared impact formula,
  direction/mass/kind scaling, contact torque, restitution/friction, guardrail
  scraping, no double hits, wreck sequence, Game Over flows, save rules.

### 4. Endings & game logic
- `SprintMode.isEngaged()` (`running || finished`) keeps pause copy, Game Over
  label and `R` retry in Sprint context after the finish card; `isActive()`
  still governs the fast-travel lock. `scripts/qa-sprint.mjs` added a
  post-finish check (pause shows Sprint restart copy, no duplicate Sprint
  button, `R` retries with best time kept). Finish-card hint now `T` or `R`.
- Pause/title legends list `M MAP`; mute moved to `N`; `U` toggles units;
  world map owns the keyboard while open (`Input.blocked`) and `Esc` closes
  it without pausing/muting.
- Audited: Free Roam, Endless Highway, Horizon Sprint, Time Trial (finish,
  records, restart), Multiplayer (finish/DNF/leave/results/rematch/lobby),
  Game Over in every mode, pause→save & quit / continue rules, fast-travel
  guards — no dead-end overlays or lost saves found beyond the sprint gap.

### 5. Multiplayer
- Worker/DO + protocol + browser clients unchanged in contract; verified by
  `npm run check:worker`, `npm run test:worker` (2/2) and `npm run qa:race`
  (102/102, includes `qa-race-w22-raw` and `qa-race-browser`; script
  untouched). Browser flows (quick/private lobby, vehicle/paint sync,
  ready/start, countdown, sync, contact damage/respawn, results/rematch,
  leave, mobile layouts) pass on the Broadcast shell.

## QA script updates (structural expectations only, no threshold lowered)
- `qa-aaa.mjs`: boundary ring capsules at ±3060 / playable half 3058.8.
- `qa-roads.mjs`: 12 splines (4 loops + 8 connectors), 16 junction records.
- `qa-solid*.mjs`: boundary/collider expectations for the extended map.
- `qa-handling.mjs`: arc/telemetry adjustments for the restored constants.
- `qa-damage.mjs`: zone-damage checks (see above).
- `qa-sprint.mjs`: post-finish pause context + `R` retry check.
- `qa-race.mjs` untouched.

## Verification
- `npm run check`, `npm run check:worker`, `npm run test:worker` (2/2),
  `npm run build` pass.
- Serial local QA matrix (`http://127.0.0.1:4180/`, preview of `dist/`):
  smoke PASS; aaa 22, lanes 27, crash 11, damage 48, handling 9, endless 19,
  sprint PASS, garage 20, circuit 34/34, pov 106, mobile 20, roads PASS,
  solid 79, preview 21, visual PASS; race 102/102. (Logs kept outside the
  repo under the QA cache directory.)
- Evidence (outside repo, QA cache `shots/`): `relaunch-desktop-{title,drive,
  map,pause,garage}.png`, `relaunch-phone-{title,drive,map}.png`,
  `relaunch-drive-hires-radar.png`, `relaunch-map-shared.png`,
  `desk-results.png`, `phone-land-results.png`, `phone-port-results.png`,
  `brand-{desktop,phone-port,phone-land}-title.png`,
  `brand-desktop-drive.png`.

## Known limitations / notes
- The map is a stylized procedural island using real Amalfi Coast names,
  road numbers and relative geography; it is not a survey-accurate GIS replica
  (real satellite imagery would be a remote asset, which the repo rules
  forbid without approval).
- The shared 2048² relief preheats in the background for ~11 s after the title
  appears; until then the radar shows a 640² relief (and a first `M` press
  finishes the remaining bake synchronously). The job allocates ~50 MB
  transient buffers during the bake, released once finished.
- `main` stays at `274af5d`; live production stays v0.7.0. Deploy and the W23
  release remain open pending approval.
