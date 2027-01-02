# State — resume here

**Phase:** **v0.9.0 is the latest tagged release** (2026-12-30; tag
`v0.9.0`, release commit `8218176` `release: v0.9.0`), with the post-release
polish train merged and live (2026-12-31: `integrate/mp-ui-map-polish`
fast-forwarded to `main` at `232868e`, deployed as Worker
`ee5e003c-b943-4da6-938b-7d75afc79d43`, bundle
`assets/index-DALyHb_k.js` + `assets/index-BmC11Y7k.css`; 9 live suites
green, 0 console issues). `main` has since advanced through the road-character
train merged and deployed 2027-01-02: `main` `edba53c` (RC-01…RC-04 + SO-01),
then SO-02 merged at `b20fd66` — Worker
`73f968e0-a3e7-46f2-8492-b7c431dccbc2`, bundle
`assets/index-BPITxfFv.js` + `assets/index-BmC11Y7k.css`, 20/20 live suites
green, `qa:race` 134/134. v0.9.0 itself shipped (tag `v0.9.0`, release
commit `8218176`; Worker `370035b6-9c08-467e-8706-f7fbd1794790`, bundle
`assets/index-B5TuMcKz.js` + `assets/index-Cf9uQLX4.css`). v0.9.0 ships v0.9 (Horizon
Ring redesign, multi-track multiplayer, car-car collisions, lobby UI)
together with the fatal crash slow-motion **GAME OVER** cue + crash
audio/logic rework. `package.json` 0.9.0, boot/title footer
`V0.9 · AMALFI COAST`, bundle `assets/index-B5TuMcKz.js` +
`assets/index-Cf9uQLX4.css`. Local 17-suite serial release matrix green
(0 console issues); deployed live and live QA run recorded in `docs/QA.md`
§ Release verification — v0.9.0. Handoffs:
`docs/handoffs/v0.9.0.md`, `docs/handoffs/crash-slowmo-wasted.md`.
**Previous release (v0.8.0, 2026-12-29; tag `v0.8.0`, Worker
`493b9760-e0d6-42d4-b5d4-25ac0ca7e05e`, bundle `assets/index-BzJIOYiE.js`
+ `assets/index-D-nGPj0x.css`):** live multiplayer (W20–W23) + Broadcast
Relaunch (13/17 live browser suites green — GLB-download waits on the
slow QA link; same-commit local matrix 17/17). Earlier: **v0.7.0**
(`8c94f03`, 2026-12-26, Horizon Ring Time Trial + garage live showroom +
performance pass; Worker `bad093f9-7be2-4b6c-ab30-0605dbb51325`, bundle
`assets/index-BsVTjM0d.js` + `assets/index-mhEZ1Ohd.css`), **v0.6.0**
(`94e68f2`, bundle `assets/index-B8rQEWnG.js` + `assets/index-CMdAqdHp.css`),
**v0.5.5** (`836bf4b`), **v0.5.0** (`e04bc37`). Release history:
`docs/RELEASES.md`, `CHANGELOG.md`, `docs/QA.md`.

**v0.9.0 scope shipped:**

- **v0.9 multiplayer tracks, car-car collisions & join/lobby UI**
  (`feat/mp-v09-tracks-collisions-ui`, merged to `main` at `98f0e75`):
  redesigned Horizon Ring 2,738.08 m / 1,369 samples / 1,370-capsule
  walls; shared track catalogue + canonical Endless path; Endless Highway
  3/5 km multiplayer sprint with sprint HUD; protocol v1 track/distance
  config with host-only Worker coercion; physical remote-car colliders +
  `reportCarHit` symmetric damage; redesigned setup/lobby UI; updated
  later-milestone plan. Plan `docs/plans/v0.9-mp-tracks-collisions-ui.md`,
  handoff `docs/handoffs/v0.9.0.md`.
- **Fatal crash slow-motion GAME OVER cue + crash logic/audio**
  (`feat/crash-slowmo-wasted`, merged to `main` at `c5f929e` = `b09f569`
  feature + `c5f929e` GAME OVER title follow-up): 4.2 s real-time
  slow-motion cinematic immediately after a fatal single-player wreck
  before the Game Over menu opens (0.2× world/car simulation,
  brake-assist wreck slide, orbit/pull-back/zoom wreck camera,
  non-interactive `.hd-wasted` overlay — internal identifiers keep the
  `wasted` prefix — with letterbox/red grade/`GAME OVER` title slam/
  blackout, HUD hidden, summary + stats frozen at trigger, controls
  locked); fatal impact ordering fix so crash audio/FX still play;
  layered `audio.crash()` + `audio.wasted()` stinger; `Mode` adds
  `'wasted'`, `SessionFlags.wasted`, `snapshot().wasted`; MP still
  bypasses single-player Game Over (`mpInWorld`). The card title was
  changed from the temporary WASTED label to `GAME OVER` and retuned for
  desktop/phone/landscape after user feedback; the stale local preview on
  `:4180` was found and restarted from the current build. Plan
  `docs/plans/crash-slowmo-wasted.md`, handoff
  `docs/handoffs/crash-slowmo-wasted.md`.

**After v0.9.0 — merged and deployed 2026-12-31 (`ccbe0d8` / `3fcaf1b`), plus in-progress branches:**

- `integrate/mp-ui-map-polish` (2026-12-31, **merged to `main` `232868e`
  and deployed** — Worker `ee5e003c-b943-4da6-938b-7d75afc79d43`, bundle
  `assets/index-DALyHb_k.js` + `assets/index-BmC11Y7k.css`, 9 live suites
  green) — integrates `fix/logic-polish` (`616825d` speed-unit
  persistence), `fix/map-polish` (`9443a5d` pause world map, phone map
  layout/pinch, MP rivals + Endless arrow, GPS/route polish), `fix/ui-polish`
  (`850e8f0` touch Sprint finish card + landscape minimap column, hotkey
  guards, SPEED UNITS control), `fix/mp-polish` (`aaf82b7` results host
  migration, rematch notices, DNF overlay, driver-name lock), plus
  `5d1d2f6` broadcast restyle of inner views/race HUD/MP overlays/touch/
  sprint/world map/boot and `475ed02` solo damage balance (solo impact
  ×0.55, no passive leak/wear HP drain; shared formula + MP damage
  untouched). Verified: `check`, `check:worker`, `test:worker` 2/2,
  `build`; 16-suite browser matrix green (0 console issues, `qa:damage`
  54/54), `qa:race` 119/119, restyle computed-style checks 47/47; live
  `qa:aaa` 22/22, `qa:smoke`, `qa:damage` 54/54, `qa:mobile` 20/20,
  `qa:crash` 11/11, `qa:sprint`, `qa:garage` 20/20, `qa:circuit` 35/35,
  `qa:preview` 21/21. Handoff `docs/handoffs/mp-ui-map-polish.md`.
- `fix/player-car-glitch` (2026-12-31, **merged to `main` in `12543dc` /
  `ccbe0d8` and deployed** — Worker `7d696ebf-5f0a-4149-9cc8-184d05af494a`,
  bundle `assets/index-BbYg288j.js` + `assets/index-BmC11Y7k.css`, 10 live
  suites green) — player-car/camera glitch root cause
  was frame-loop timestamp jitter, not network: `Engine.start()` sampled
  `performance.now()` instead of the rAF `time` argument (engine dt
  alternated 13–20 ms around the 120 Hz step), which the fixed-step
  render interpolation faithfully turned into visible judder. Fix:
  `dt = clamp((time - last) / 1000, 0, 0.05)`, `last = time` in
  `src/core/engine.ts`; additive `renderPosition`/`renderYaw` in
  `getPhysicsStats()`/`carPhysics()`; new `runSmoothnessBrowser`
  (`qa:race` 119 → 125) with solo cadence/smoothness, degraded-link
  ordered WebSocket shim (70–160 ms jitter, 12% loss, 600 ms burst) and
  normal-peer checks; highway `progressM` rounding harness fix. Verified
  `check`, `check:worker`, `test:worker` 2/2, `build`
  (`assets/index-BO0btJPS.js` + `assets/index-BmC11Y7k.css`), `qa:race`
  **125/125** on idle host, smoothness standalone 8/8, 16-suite browser
  matrix green; `qa:smoke` / `qa:crash` 11/11 / `qa:damage` 54/54 on the
  combined main build (`assets/index-BbYg288j.js` +
  `assets/index-BmC11Y7k.css`). Follow-up documented: server pose-budget
  stall after a >34 m single step (long blackout at speed). Handoff
  `docs/handoffs/player-car-glitch.md`.
- `integrate/audio-v2` (2026-12-31, **merged to `main` in `ccbe0d8` and
  deployed** — Worker `7d696ebf-5f0a-4149-9cc8-184d05af494a`, bundle
  `assets/index-BbYg288j.js` + `assets/index-BmC11Y7k.css`, live
  `qa:audio` 35/35, 10 live suites green) — `feat/audio-rework`
  procedural engine rev / speed / crash audio rework rebuilt on the
  existing procedural WebAudio graph (`src/audio/engine-audio.ts`) +
  `qa:audio` (35/35, 0 console errors) and additive `__HD__.audioDebug()`
  QA hooks. Merged from `feat/audio-rework` (`f4c465a`) into local
  `integrate/audio-v2` from `main` `8c9564f` (includes mp/ui/map polish +
  broadcast restyle + solo damage tuning). Verified: `check`,
  `check:worker`, `test:worker` 2/2, `build` (`assets/index-CJfy-SHV.js` +
  `assets/index-BmC11Y7k.css`), `qa:audio` **35/35 twice**, `qa:race`
  **119/119**, 16-suite browser matrix green; combined main build
  (`ccbe0d8`, `assets/index-BbYg288j.js` + `assets/index-BmC11Y7k.css`)
  `qa:audio` **35/35**, `qa:race` **125/125**, `qa:smoke` / `qa:crash` /
  `qa:damage` green. Handoff `docs/handoffs/audio-rework.md`.
- `feat/perf-pf00` — M10 PF-00 performance baseline harness
  (`scripts/qa-perf.mjs`, `scripts/perf-budgets.mjs`, `npm run qa:perf`,
  `__HD__.perfDebug()`). Gate run still pending on a quiet host.
- M8 RC-01 shared road-character contract + car vertical state machine,
  RC-02 Free Roam catalog, RC-03 Endless deck, and M6 SO-01 environment
  phase 1 — merged to `main` `3a71bea` and deployed 2027-01-01 (Worker
  `d4476394-3ee4-4836-8a13-2b236fcbd8fe`, bundles
  `assets/index-B6JOFA7f.js` + `assets/index-BmC11Y7k.css`, 19/19 live
  suites green, `qa:race` 134/134).
- RC-04 Horizon Sprint inheritance + air-time feedback (2027-01-02,
  **merged to `main` `edba53c` and deployed** — Worker
  `2993b555-cb75-4d76-9f7c-a49babbaed1e`, bundle
  `assets/index-Q6QZtpeL.js` + `assets/index-BmC11Y7k.css`, 19/19 live
  suites green, `qa:race` 134/134) — Sprint first gate 425 m ahead with
  every highway feature launch/landing envelope ≥ 45 m clear of every gate
  plane (nearest 65 m; both tabletops between gates), best-time key
  `horizon-drive.sprint.highway-sprint-v2` (old v1 untouched/ignored),
  one-shot air-time toast (`AIR 1.42 S · 79 M`, ≥ 0.35 s), eased 0→+4°
  airborne FOV (disabled under reduced motion), quiet airborne wind swell +
  scaled landing thump (silent when muted). Pure `qa:airtime` 30/30,
  browser **76/76**, `qa:sprint` PASS, `qa:audio` 39/39. Handoff
  `docs/handoffs/road-character-rc04.md`.
- SO-02 Endless full roster (2027-01-02, **merged to `main` `b20fd66` and
  deployed** — Worker `73f968e0-a3e7-46f2-8492-b7c431dccbc2`, bundle
  `assets/index-BPITxfFv.js` + `assets/index-BmC11Y7k.css`, 20/20 live
  suites green, `qa:race` 134/134) — seeded 2,048-cycle
  `ENDLESS_FULL_TRACK` deck (`endless-full-v1`; 16,384 blocks of
  1.2–2.4 km, 280 m blends, SO-01 opening pinned; every cycle a
  permutation of all 8 environments with 0 adjacency violations),
  per-row terrain palette, instanced houses/cacti/palms with OBB/circle
  colliders, per-env tree/bush scatter + 0.55× low-quality caps,
  deterministic traffic body/paint variants (counts/lanes/speeds/AI/
  collisions unchanged), palette-minimap tint, `__HD__.environments()
  .trafficMix`. `qa:surroundings` 25 pure + 10 browser = **35/35**;
  full serial matrix + `qa:race` 134/134. Handoff
  `docs/handoffs/surroundings-so02.md`.

**Last updated:** 2027-01-02.

## Active expansion — three-version train (v0.6.0 / v0.7.0 / v0.8.0)

Master plan: `docs/plans/multiplayer-v2.md` (defaults approved: roster/caps,
damage/respawn tuning, circuit-only MP, curbs/foliage exception). **Release
train (2026-12-26):** `v0.6.0` = W12–W18 + W18b–W18d polish + W18e/W18f harness fixes (shipped
2026-12-26, tag `v0.6.0`, `main` + live),
`v0.7.0` = W19 + W19b (Horizon Ring circuit + solo Time Trial, garage live
preview, rendering/perf pass; shipped 2026-12-26, tag `v0.7.0`, `main` +
live), `v0.8.0` = W20–W23 (live multiplayer; **DO eligibility confirmed
2026-12-26** with a SQLite-backed `new_sqlite_classes` migration probe that
deployed and was removed cleanly). Process: `docs/RELEASES.md`, history:
`CHANGELOG.md`. Work happens on feature branches; `main` holds the latest
released tag (`v0.7.0`, head `a5147d9`). W20 is merged to `main` (`a5147d9`)
and not deployed to production. The driver windscreen view fix is done on
`fix/driver-view` (`88a7b50`; `main` at `e81652c` records it merged, live
remains v0.7.0). W21 is merged to `main` (`248c34e`, `docs/handoffs/W21.md`;
not deployed — production stays v0.7.0 until the v0.8.0 release).

- **W12 done** on `feat/v0.6-foundation` (`docs/handoffs/W12.md`): pure
  `src/shared/*` contracts + additive `src/core/types.ts`. No runtime
  behaviour changed yet.
- **W13 done + deployed** on `feat/v0.6-foundation` (`docs/handoffs/W13.md`,
  commit `4b90e3d`): 4-vehicle roster + caps, garage/paint UI, save/settings
  v2, spec-scaled HUD/audio/wind/camera, four new GLB exteriors with cockpit
  nodes (`public/models/{gt,hatch,muscle,trail}.glb`, `car.glb` = GT),
  spec-driven `Car`, `qa:garage` + retuned QA. Live Worker version
  `b18d919a-b8cf-4d4d-92cc-a6568d2fa45e`, bundle `assets/index-RRYPNf1n.js`
  + `assets/index-BgNZp526.css`; live `qa:garage` 10/10, `qa:aaa` 20/20,
  `qa:handling` 9/9, `qa:smoke` pass, 0 console issues. Driver-eye POV rig is
  still W15; `KeyC` cycles the original 3 exterior modes until then.
- **W14 done** on `feat/v0.6-foundation` (`docs/handoffs/W14.md`):
  damage 2.0 (tuned formula, stages, critical leak, damaged-only wear),
  staged smoke/fire/sparks/lamps/hazards, staged audio, always-on HUD
  integrity + warning lamps + directional hit popup, Game Over overlay with
  RESTART/TITLE, R never repairs/escapes, save/continue HP rules (wrecked
  never saved, low saves load clamped ≥25%), `qa:damage` (36 checks).
  Deployed: Worker version `6832fb5d-b4e8-42f6-9d61-4c269a320b7c`, bundle
  `assets/index-BLEWG1rX.js` + `assets/index-zZx2reA9.css`. Live QA:
  `qa:damage` 36/36, `qa:crash` 11/11, `qa:aaa` 20/20, `qa:handling` 9/9,
  `qa:garage` 10/10, `qa:smoke` pass, `qa:preview` 21/21; 0 console issues.
- **W15 done** on `feat/v0.6-foundation` (`docs/handoffs/W15.md`):
  driver-eye POV as 4th camera mode (`CHASE/FAR/HOOD/DRIVER`, `KeyC` modulo
  4) with cockpit visibility (shell + glass hidden, interior shown), fallback
  procedural cockpit, GLB steering wheel tracking `steerAngle × 3.6` both
  ways, look-into-corner + head lean, FOV kick ≤ +4°, shake ×0.35 +
  `driverShake` toggle, wind muted + speed FX ×0.35 in driver, near plane
  0.05/0.1, settings camera selector + first-person shake persisted, instant
  `CAMERA · <MODE>` toasts on keyboard/touch/settings, title orbit stays
  exterior-only with saved DRIVER, solid-prop boom clearance for
  chase/far/hood (early W17 slice), `qa:pov` (106 checks, 65 shots),
  `qa:smoke`/`qa:visual` updated. Deployed: Worker version
  `c4c601ae-03cb-4558-88b0-e2ee7b5b285c`, bundle `assets/index-C_QhVweo.js`
  + `assets/index-DzFokzJr.css`. Live QA (0 console issues): `qa:pov`
  106/106, `qa:smoke` pass, `qa:visual` pass, `qa:mobile` 20/20, `qa:garage`
  10/10, `qa:damage` 36/36, `qa:crash` 11/11, `qa:aaa` 20/20,
  `qa:handling` 9/9, `qa:preview` 21/21.
- **W16 done** on `feat/v0.6-foundation` (`docs/handoffs/W16.md`):
  shared lane state machine (`src/shared/lanes.ts`: `LaneState`,
  `cruise → signal → change → cruise` + `recover`, blind-spot 6.24 m +
  speed-scaled gap clearance, `blockedLaneMask`, `pickRecycleSlot`,
  `travelPathYaw`) and allocation-free 2D SAT (`satObbContactNumbers`/
  `satObbOverlapNumbers`); `src/vehicle/lane-ai.ts` pooled `LaneBlockerList`,
  preallocated params, cruise wobble; static traffic (96 cars / 10 routes /
  own-side profile lane centres, static lane-obstacle probe via
  `props.queryNear` validated 1403 samples / 0 blocked, SAT contacts +
  recovery, open-route end despawn + same-direction free-slot respawn with
  60 m player / 40 m spawn-window deferral, staged `'lane'|'contact'|
  'recycle'|'routeEnd'` + `releaseStage()`); endless traffic (40 cars 20/20
  on shared lane AI, blind-spot overtakes, impulse recovery, free-slot
  recycle, SAT separation + SAT `overlaps`, staged `'lane'|'contact'|
  'recover'|'recycle'|'blind'`); `qa:lanes` (27 checks, 38.8 s combined
  soak, 0 overlaps/console issues). Deployed: Worker version
  `e21f5b8f-46fe-4d69-b9ad-19d54d6f083e`, bundle `assets/index-DO_CZBg2.js`
  + `assets/index-DzFokzJr.css`. Live QA (0 console issues): `qa:lanes`
  27/27, `qa:aaa` 20/20, `qa:endless` 18/18, `qa:smoke` pass, `qa:visual`
  pass, `qa:handling` 9/9, `qa:crash` 11/11, `qa:damage` 36/36, `qa:garage`
  10/10, `qa:mobile` 20/20, `qa:sprint` pass, `qa:preview` 21/21, `qa:pov`
  106/106.
- **W17 done** on `feat/v0.6-foundation` (`docs/handoffs/W17.md`):
  collider schema v2 + allocation-free shape helpers (`colliderBounds`,
  `colliderPointDistance`, `colliderCircleContact`,
  `segmentColliderDistance`, `sweepCircleCollider`, shared
  `RAIL_CONTACT_SKIN 0.04`); two-circle player body for static + traffic
  with vertical span, `1/120 s` fixed step, dt clamp 0.05 s, `MAX_SUBSTEPS
  12`, adaptive ≤0.25 m swept substeps with relative velocity, deepest-first
  12-pass `resolveCollisions` (+ `hullEscape` shortest-exit for deep
  resets), 0.25 s per-collider crash cooldown, rail response, real
  tag/id/normal impact events, reset/teleport depenetration via
  `playableHalf`; geometry-matched static colliders (88 OBBs, trunk/rock
  radii, bales, benches, billboard posts, turbine/mast plinths, 4,480 thin
  capsule guardrails); visible boundary barrier ring at ±1908 m with 4
  full-height capsules (inner face exactly ±1908, `playableHalf 1906.8`) +
  `getBoundaryInfo()`; endless 1,280 capsule rails + pier/lamp/sign/tree
  colliders; traffic prev-pose + post-SAT static re-check; persistent deer
  colliders; swept camera boom + `cameraClearance()`; `qa:solid` 79 checks
  (0 console issues), `qa:aaa` 22/22, `qa:endless` 18/18, `qa:pov` 106/106,
  `qa:lanes` 27/27. Deployed: Worker version
  `519a8c8b-68fc-40f7-9cda-e93b1098ed51`, bundle `assets/index-Coyi5P8T.js`
  + `assets/index-DzFokzJr.css`. Live QA (0 console issues): `qa:solid`
  79/79, `qa:lanes` 27/27, `qa:aaa` 22/22, `qa:endless` 18/18, `qa:smoke`
  pass, `qa:visual` pass, `qa:handling` 9/9, `qa:crash` 11/11, `qa:damage`
  36/36, `qa:garage` 10/10, `qa:mobile` 20/20, `qa:sprint` pass,
  `qa:preview` 21/21, `qa:pov` 106/106.
- **W18 done** on `feat/v0.6-foundation` (`docs/handoffs/W18.md`; commits
  `874913f`, `87d37f8`, `e11681e`, `78b395b`, `c693d0b`, `78330cd`,
  `284e284`, `3ce8b1c`, `76ce857`):
  - `src/shared/road-profile.ts` `RoadProfile` source of truth (+
    `JunctionTopology` openings, `profileFor`, lane/barrier helpers);
    highway 3+3 lanes (3.167 m) with raised median barrier, two-lane 1+1
    double-yellow roads, town curbs, connector profiles;
  - `src/world/roads.ts`: profile-driven lanes/paint/shoulders/curbs/
    guardrails/median runs, props/collider mouth exclusion, exact trim
    crossings (`JUNCTION_TRIM_INSET 0.02`, overlap 3.020–3.025 m), subdivided
    connector aprons (52 m fine zone, 0.8 m columns, 6 lateral strips)
    clamped to the host surface field (`JUNCTION_APRON_REACH 9`, clearance
    5 mm, hidden underlay ≤ 0.15 m), strict triangle-only pavement resolver,
    exact-arc `centerlinePose`/`centerlinePoseById`; `__HD__.roadsDebug`
    object (`splines`, `topology`, `medianRuns`, `surfaces`, `nearby`,
    `nearest`, `poseAtArc`, `openingMargin`, `nearJunction`, `revision`);
  - `src/game/endless.ts`: budgeted phased chunk queue (2.5 ms slice),
    welded seam normals, 25 outer tiles + 2 spare double buffers with atomic
    swap (tile rebuild ≤ 10 ms gate), 32-sector incremental horizon skirt
    (900–6,200 m), occupancy-checked recycle, deterministic centreline
    resume, streaming telemetry in `getState()`;
  - `src/game/sprint.ts`: route metadata (`SprintCourse`/
    `SprintRouteMetadata`, `SPRINT_COURSE_ID 'highway-sprint'`, exact gates
    +260 m then 9 × 833.16 m, finish 7758.47 m, corridor [0, 10]),
    exact-arc interpolated gate poses, signed plane-crossing capture (next
    gate only, corridor + asphalt), additive `SprintSnapshotState` +
    `getCourse()`, pylons at 13.1 m;
  - `src/ui/hud.ts` + `src/main.ts`: profile-driven minimap raster with
    junction masks, median runs, trimmed connectors, revision-keyed cache
    (`MapDebug.revision/builds/cacheHits/cacheKey/roadCount/profileKinds/
    junctionCount`) and endless ribbon from `profileFor('highway', 20)`;
  - `scripts/qa-roads.mjs` (`qa:roads`, 97 checks), rewritten
    `qa-sprint.mjs`, `qa-solid` lane update, `qa-handling`/`qa-aaa` highway
    lane spawns; full local matrix green (details `docs/QA.md`).
- **W18b done** on `feat/v0.6-foundation` (`45ee50a`,
  `docs/handoffs/W18b.md`): `DAMAGE_RULES.k` 0.48 → 0.29 (brackets 15 km/h
  1.5–3 / 50 km/h 10–16 / 100 km/h 35–48 HP), mode-aware restart/respawn
  (`activeRunMode()`/`restartGame()`, `GameOverSummary.runMode`, snapshot
  `playMode`, mode-aware pause/Game Over labels, `R` restarts sprint,
  `startSprint` resets run stats); `qa:damage` 43 checks, `qa:endless` 19,
  `qa:sprint` updated.
- **W18c done** on `feat/v0.6-foundation` (`48d1f92`,
  `docs/handoffs/W18b.md`): LHD cockpit redesign across all four cars
  (`build_interior` rebuilt with tucked header/visors/mirror, slim A/B
  pillars, compact hooded gauge cluster + centre screen, slim 3-spoke wheel,
  dark cabin materials; `driverEye` hatch `[0.35,1.11,0.0]` / gt
  `[0.36,1.065,-0.02]` / muscle `[0.37,1.075,-0.02]` / trail
  `[0.40,1.55,0.08]`; recursive `exteriorMeshes` hides nested exterior
  accessories in driver view); GLBs rebuilt; `qa:pov` 106/106.
- **W18d done** on `feat/v0.6-foundation` (`ef2df64`,
  `docs/handoffs/W18b.md`): title/settings/HUD UX polish — boot footer
  `V0.6 · OPEN HORIZON`; settings fit 1280×720 and scrollable settings get a
  bottom fade + `hd-scrollable`/`hd-scroll-end` state (`syncSettingsScroll`);
  short-landscape pause menu fits all 7 actions + touch legend at 844×390;
  touch chassis/integrity chip nowrap (134 px); reviewed at 1440×900 /
  1280×720 / 390×844 / 844×390; `qa:mobile` 20/20, `qa:garage` 10/10,
  `qa:visual` pass.
- **W18e done** on `feat/v0.6-foundation` (`f78c43f`,
  `docs/handoffs/W18b.md`): `qa:lanes` natural-soak lane-change sweep now
  validates backward traffic on the own-side frame (`dir * lateral` vs
  own-side lane offsets, catching signed-centre mismatch); rerun 27/27.
- **W18f done** (`4c6560d`, post-tag harness fix on `main`):
  `qa:lanes` reads recycle blockers and blind-spot initial deficits from the
  synchronous post-stage fleet snapshot and keeps sampling the blind-spot hold
  until 10 samples; fixes two remote-latency staging flakes. Local and live
  `qa:lanes` 27/27.
- **v0.6.0 released** (2026-12-26): release prep `8a052d5`, README/link-copy
  refresh `94e68f2` = release commit + annotated tag `v0.6.0`; fast-forward
  merged to `main` and pushed with tag + feature branch. Deployed Worker
  version `94de786c-e64c-42db-965b-3dbc97574568`, bundle
  `assets/index-B8rQEWnG.js` + `assets/index-CMdAqdHp.css`; live QA matrix
  green (0 console issues): smoke PASS, mobile 20/20, garage 10/10, visual
  PASS, pov 106/106 + 65 shots, preview 21/21, crash 11/11, aaa 22/22,
  handling 9/9, lanes 27/27 (after W18f harness fix), solid 79/79, roads
  97/97, damage 43/43, endless 19/19, sprint PASS; recorded in `docs/QA.md`
  and `docs/handoffs/v0.6.0.md`.
- **v0.7.0 (W19 + W19b) released 2026-12-26** (`docs/handoffs/W19.md`,
  `docs/handoffs/W19b.md`, `docs/handoffs/v0.7.0.md`; commits `f9c1853`,
  `9b0dd73`, `8c94f03` release prep = release commit + tag `v0.7.0`):
  - **Horizon Ring circuit** (`src/game/circuit.ts`): standalone closed
    2,795.89 m circuit (1,398 samples @ 2 m), 14 m asphalt (`CIRCUIT_WIDTH
    14`) + 2.5 m shoulder/runoff + low-restitution barrier walls
    (`offsetFromEdge 2.5` → wall centreline ±9.5 m, 0.9 m high, 1,398
    capsule colliders = 699/side, ids `circuit-wall-l/r-###`), 8 staggered
    grid slots behind the start line, 3 sector gates (s = 0, L/3, 2L/3),
    start/finish gantry with 5 red lamps / green start, red-white kerbs,
    tire stacks, grandstand, marshal posts, light masts, procedural
    grass/terrain patch, fixed 10:30 time of day. Static/endless groups
    (terrain/roads/props/wildlife/traffic/endless) hidden; collider/sampler
    facades route to the circuit; own closed-loop minimap outline + racer
    dots + `HORIZON RING` badge; dark asphalt ribbon + continuous white edge
    lines.
  - **Solo Time Trial** (`src/game/race-session.ts`): shared
    `circuit-path.ts` + `race-rules.ts`; 4 s countdown with control lock and
    red→green gantry lights, 3 laps, ordered sector pips, implausible jumps
    rejected (`maxForwardStepMeters 34`, shortcut/teleport rejection),
    wrong-way detection, lap/total timing with best lap/total saved under
    `horizon-drive.circuit.v1`; wreck opens Game Over with `runMode
    'time-trial'` and fresh-car Time Trial restart; `R` restarts a run;
    Save & Quit / Continue / circuit exit restore the static world; title
    `TIME TRIAL` entry (`3 LAPS`) and mode-aware pause menu; phone race HUD
    + circuit minimap fit (touch minimap pinned in the open top-left column,
    distance pill hidden during touch race, portrait race toast moved below
    the HUD/minimap); `qa:circuit` 34/34 checks, 0 console issues.
  - **W19b garage live showroom preview**: garage sub-view (title + pause)
    renders the selected vehicle on a dedicated showroom scene/camera/
    turntable/lights beside the card grid (`src/vehicle/showroom.ts`,
    `src/core/engine.ts`), reusing the main PMREM environment; live vehicle
    and paint swaps update the preview without remounting UI or recompiling
    shaders; pause selection previews pending vehicle/paint without mutating
    the active run and applies on restarted drive; closing restores the
    exact game view/camera; scrim is a vignette only (no card blur);
    shared non-mutable materials + URL-keyed prepared model cache with
    clone-only mutable materials (Paint/Taillight/ReverseLight/Headlight/
    BoostGlow) and 650 ms idle prewarm; open/close leaves renderer
    geometries/textures/programs unchanged; desktop/landscape/portrait
    layouts reviewed; `qa:garage` 20 checks, 0 console issues.
  - **QA matrix on final build** (bundle `assets/index-BsVTjM0d.js` +
    `assets/index-mhEZ1Ohd.css`, JS 1,160.50 kB / 335.45 kB gzip, CSS
    89.83 kB / 17.23 kB gzip): `npm run check` + `npm run build` pass;
    `qa:smoke` PASS, `qa:mobile` 20/20, `qa:garage` 20/20, `qa:circuit`
    34/34, `qa:visual` PASS, `qa:pov` 106/106, `qa:preview` 21/21,
    `qa:crash` 11/11, `qa:aaa` 22/22, `qa:handling` 9/9 (serial rerun after a
    host-load flake), `qa:lanes` 27/27, `qa:solid` 79/79, `qa:roads` 97/97,
    `qa:damage` 43/43, `qa:endless` 19/19, `qa:sprint` PASS; 0 console
    issues. Released 2026-12-26: tag `v0.7.0` (`8c94f03`), `main` + production
    synced; Worker version `bad093f9-7be2-4b6c-ab30-0605dbb51325`, bundle
    `assets/index-BsVTjM0d.js` + `assets/index-mhEZ1Ohd.css`; live QA matrix
    green (0 console issues): smoke PASS, mobile 20/20, garage 20/20,
    circuit 34/34, visual PASS, pov 106/106, preview 21/21, crash 11/11,
    aaa 22/22, handling 9/9, lanes 27/27, solid 79/79, roads 97/97, damage
    43/43, endless 19/19, sprint PASS (timing/perf checks flaked only under
    the parallel live-QA swarm and passed on serial rerun; post-tag harness
    waits added for remote GLB/model attach in `qa:garage` phone landscape
    and `qa:lanes` static fleet, harness-only, app bundle unchanged).
- **W20 done** on `feat/v0.8-mp` (`docs/handoffs/W20.md`, code commit
  `5312f43`; docs commit follows): Worker + DO backend skeleton with feature
  flag off and no UI exposure. `wrangler.jsonc` adds `main:
  worker/index.ts`, `assets.binding: ASSETS`, `run_worker_first: ["/ws",
  "/api/*"]`, `RACE_ROOM`/`MATCHMAKER` bindings and `migrations: [{ tag:
  "v1", new_sqlite_classes: ["RaceRoom", "Matchmaker"] }]`; `worker/index.ts`
  routes `/ws?room=CODE` / `/ws?quick=1` to DO rooms (400 invalid room,
  426 upgrade required, 405 method, JSON 404 unknown `/api/*`), serves
  `/api/health` with `cache-control: no-store`, else `ASSETS.fetch`; local
  `qa:race` confirms `/`, `/og.jpg`, assets and full UI QA still pass through
  Worker assets routing. `RaceRoom` (SQLite DO, Hibernation WebSockets via
  `acceptWebSocket`/`webSocketMessage`/`webSocketClose`) supports 8 players,
  5-char unambiguous room codes, hello/roster/welcome, lobby ready/vehicle/
  paint broadcast, host migration, 15 s reconnect-token grace, explicit
  leave, 4 KB/120 msg-per-s guards, duplicate-hello rejection and 30 Hz
  tick / 20 Hz placeholder snapshots (1/2 alternating tick gaps, 504 B
  8-car snapshot). `Matchmaker` serializes `/quick` allocations, checks
  `RaceRoom` status, prunes stale/full rooms and mints fresh codes.
  `src/shared/protocol.ts` defines protocol v1 wire types, 14-number
  snapshot tuples, sanitization/clamps (laps 2–5, vehicle/paint whitelists,
  1–14-char names); `src/net/protocol.ts` adds encode/decode helpers and
  `src/net/room-client.ts` the WebSocket transport with token resume, fresh
  15 s grace after a seated drop, retry backoff and ping/latency.
  `worker/tsconfig.json` + `worker/types.d.ts` give strict typechecking with
  no `@cloudflare/workers-types`/new npm deps (`npm run check:worker`);
  Vite proxies `/ws` + `/api` to `127.0.0.1:8787`; `scripts/qa-race.mjs`
  bootstraps `wrangler@4 dev --local` and passes 31/31 checks. Full serial
  local QA matrix (all 17 suites) green against Worker routing with 0 console
  issues. Not deployed; production stays v0.7.0. W20 merged to `main`
  (`a5147d9`).
- **Cockpit windscreen fix** (`fix/driver-view`, commit `88a7b50`,
  `docs/handoffs/cockpit-view-fix.md`): driver view on GT and Muscle still
  had the roof header, visors and mirror cutting across the top of the
  frame. Moved driver eye forward per vehicle, lowered resting pitch to
  2.0°, thinned header/A-pillars, tucked visors, turned mirror off by
  default, rebuilt `gt/car/hatch/muscle/trail` GLBs, updated `driverEye`
  specs + `qa:pov`, removed the fallback overhead slab. `check`,
  `check:worker`, `build`, `qa:pov` 106/106 and all 17 local suites green.
  Awaiting approval to merge/deploy.
- **W21 done** on `feat/v0.8-w21` (`docs/handoffs/W21.md`, branched from
  `e81652c`): Worker `RaceRoom` lobby laps 2–5 (host), host `start` →
  `countdown` (4 s) → `go`/`race`, input acks + clamped state apply with
  monotonic `seq`, server-side `advanceRacerProgress` in snapshot tuples,
  busy-join close `4004 room_in_progress`, `returnLobby`/`clearRoom`,
  1 Hz race persistence; protocol `laps?` + `RACE_COUNTDOWN_MS` +
  `CAR_FLAG_*` + `CIRCUIT_ASPHALT_ELEVATION`; new `src/net/race-client.ts`
  (20 Hz input/state streaming, 64-entry prediction history, >3 m or
  countdown snap, 32-slot snapshot ring interpolated at 110 ms with
  ≤150 ms extrapolation, exterior-only remote cars with wheel spin/steer,
  allocation-free `update()`/`getHudData()`); `MULTIPLAYER_FEATURE_ENABLED
  = true` (branch only); title `MULTIPLAYER RACE` → setup view (QUICK
  RACE, CREATE ROOM, JOIN ROOM code input, display name, vehicle/paint
  picker) → lobby (room code + copy, roster badges, host laps 2–5, READY,
  host START, LEAVE ROOM, inline errors/retry) → in-race HUD
  `MULTIPLAYER` + `ROOM <code> · N MS` + pos/lap/standings (`.hd-race.hd-
  race-online`) with no pause — Esc opens KEEP RACING / LEAVE RACE without
  pausing; mobile 844×390 / 390×844 controls ≥38 px, no overlap/overflow.
  `scripts/qa-race-browser.mjs` (Chromium 3–4 clients, throttled remote,
  CREATE/JOIN/QUICK, host laps, roster/vehicle/paint match, countdown lock
  + GO, input streaming, interpolation, HUD DOM, 25 m snap, Esc/leave
  flow, mobile) wired into `qa:race` → **63/63 checks**. Full serial
  matrix (16 suites, Vite preview, idle machine) green, 0 console issues.
  Not deployed; production stays v0.7.0.
- **W22 done** on `feat/v0.8-w22` (`docs/handoffs/W22.md`, branched from
  `main` at `bdf3034`; awaiting merge approval): shared `race-rules`
  respawn/finish/arbitration constants + `RACE_ARBITRATION` + pose budget +
  two-circle `carBodyGap` + `carContactDamage` / `wallContactDamage` +
  `selectRespawnPose`; server authority in `RaceRoom` (speed clamp,
  corridor, pose budget, sector/lap/finish/wrong-way, reported car/wall
  hits validated by gap/point/speed window/cooldowns with symmetric damage,
  30 Hz overlap-scan fallback, lethal wreck → 1.6 s frozen beat → 14 m
  upstream respawn at 60% HP with 1.5 s invuln in a free lane + reliable
  `respawn` resends until `respawnAck`, reconnect position resync, 60 s
  finish timeout, abandoned/DNF records, ordered `results`, reconnect into
  results, host `returnLobby` + rematch); `RaceClient` events ring /
  `onEvent`/`onRespawn`/`onResults`, `sendHit`/`reportCarHit`/
  `reportWallHit`/`sendWreckHint`, wreck hold, respawn dedupe, resync vs
  wreck, authoritative HP/flags, additive `getHudData()`/`getState()`/`__HD__`
  `multiplayer.resultsOpen|resultsActive`; `car.ts` server-damage
  authority + `applyServerHp` + `setServerInvuln` + `setBoost`; UI results
  view `[data-view="results"]` (`data-results` hooks, host-only
  `mp-rematch`), HUD `.hd-race-wreck`, `[data-mp-race="invuln"]`,
  `[data-mp-race="await"]`, `.hd-mp-toast`, `flashMultiplayerDamage`,
  standings `hd-finished`/`hd-away`; `main.ts` wiring (wall-hit reports,
  event toasts/HP, respawn boost 0.5, results non-driving overlay, MP
  Game Over suppressed). `qa:race` **102/102** (63 W21 + 31 raw W22 + 8
  browser W22 checks); full 17-suite serial matrix green, 0 console
  issues. Known limits: no server physics (client-reported poses within
  budget), wall damage report-driven, browser `reportCarHit` not wired
  (live car-car damage relies on server overlap scan), invuln is a flag +
  HUD chip not a ghost material. Not deployed; production stays v0.7.0.
- **v0.8.0 released** (2026-12-29): W20–W23 live multiplayer + Broadcast
  Relaunch + fleet realism/speed FX, merged to `main` at `2237443` and
  tagged `v0.8.0`; deployed (Worker
  `493b9760-e0d6-42d4-b5d4-25ac0ca7e05e`, bundles
  `assets/index-BzJIOYiE.js` + `assets/index-D-nGPj0x.css`); post-release
  docs commit `d468a75`. Details in top paragraph, `docs/QA.md` and
  `docs/handoffs/v0.8.0.md`.
- **v0.9.0 implemented on `feat/mp-v09-tracks-collisions-ui`** (base
  `d468a75`; awaiting approval, not released): Horizon Ring redesign (41
  control points w1, `CIRCUIT_LENGTH = 2738.0805621712248`, 1,369 samples,
  min radius 31.36 m, bounds x −400.03..446.42 / z −389.77..361.94;
  `circuit.ts` barriers wrap last odd sample → 1,370 colliders, 685/side);
  shared `src/shared/track.ts` catalogue + `src/shared/endless-path.ts`
  canonical highway path (`endless.ts` aliases it, identical behavior);
  highway sprint 3/5 km (default 3 km, 20 m corridor, 16 negative-`s` grid
  slots, no NPC traffic); protocol v1 stays with optional
  `track`/`distanceM` and `RoomConfig {laps,track,distanceM}` (old configs
  parse); Worker host-only coercion (highway laps 1 + distance snap
  3/5 km; ring laps 2–5 + distance 0; guest config ignored); shared
  race-rules per-track progress/respawn/corridor (ring-default signatures
  preserved); `RaceClient` remote-car colliders (`mp-remote-<id>`,
  `queryNear`/`querySwept`) appended to `carColliders`, `onImpact` routes
  remote ids to `reportCarHit` (server `hit`/`damage` symmetric, overlap
  scan fallback), `car.reset` ground sampling; highway MP enters endless
  world with traffic disabled at local grid pose, sprint HUD
  `.hd-race-sprint` (`ENDLESS HIGHWAY`, `MULTIPLAYER SPRINT`,
  `DISTANCE`/`TIME`/`TO GO`, `x.x/5.0 KM`, `SPRINT COMPLETE · n.n KM`);
  setup/lobby UI redesign (numbered steps, QUICK RACE primary, room-code
  join card, CREATE ROOM divider, host track selector + laps/distance row,
  guest-disabled controls, results kicker) keeping all QA selectors and
  mobile fit; title footer `V0.8` on the branch, `V0.9` at release. QA:
  `qa:race` **119/119** (7 v0.9
  raw protocol checks, highway 2-client browser flow, car-car collision
  browser flow, mobile highway-lobby fit), `qa:circuit` 34/34, `qa:roads`
  113/113, `qa:solid` 79/79, `qa:aaa` 22/22, `qa:sprint` PASS, `qa:preview`
  21/21, `qa:endless` 19/19, `qa:damage` 48/48, `qa:mobile` 20/20,
  `qa:lanes` 27/27, `qa:smoke` PASS; `check`/`check:worker`/`test:worker`
  2/2/build pass. Plan `docs/plans/v0.9-mp-tracks-collisions-ui.md`,
  handoff `docs/handoffs/v0.9.0.md`. Not re-run on branch: `qa:garage`,
  `qa:pov`, `qa:visual`, `qa:crash`, `qa:handling` (full 17-suite matrix
  in release prep). Next: user approval → release prep (`0.9.0`, footer
  `V0.9`) → merge/tag/deploy/live QA.

## How to resume in a fresh session

1. `cd horizon-drive && npm install`
2. Read `docs/STATE.md` (this file), then `docs/TASKS.md`, then `docs/SWARM.md`.
3. Run `./scripts/resume.sh` — prints git log, dirty files, open tasks, state.
4. Run `npm run check` (+ `npm run check:worker` from W20); fix any red
   before new work. Claim open tasks in `docs/TASKS.md` (`[>]`), implement,
   verify (`npm run check`, `npm run check:worker`, `npm run build`, relevant
   QA + serial full local QA matrix), update state.

## Current status

- Game is fully playable: title → garage (4 vehicles + paints, live 3D
  showroom preview) → free roam / Endless Highway / Horizon Sprint /
  Horizon Ring Time Trial → drift/boost → damage → crash → Game
  Over/restart → pause → save & quit → reload → continue, with four camera
  modes incl. driver-eye POV and touch controls.
- Vehicles: four hand-modelled Blender GLBs (`public/models/{gt,hatch,muscle,
  trail}.glb`; `car.glb` = GT, built by `tools/blender/build_fleet.py` +
  `fleet_lib.py` + `fleet_cars.py`), loaded through `src/vehicle/car-model.ts`
  with per-instance paint, cockpit nodes, brake/reverse/boost lights,
  headlight glow and crash wear. Procedural fallback stays if a GLB is
  missing. The same fleet powers traffic cars with distinct paints.
- Damage & POV: `DAMAGE_RULES.k` 0.29 with staged effects, wear, critical leak
  and mode-aware Game Over/restart; `CHASE/FAR/HOOD/DRIVER` cameras with LHD
  cockpit interiors and persisted camera settings.
- Lighting: procedural PMREM studio-sky IBL feeds clearcoat paint and glass;
  paint/glass tuned for the game's tone mapping.
- **Broadcast Relaunch — released in v0.8.0 (`feat/broadcast-relaunch`)**:
  Broadcast UI base (zip design-system origin "Browser GP" rebranded on
  screen to HORIZON DRIVE — title lockup and HUD timing strip; system fonts,
  no remote requests, worker/wrangler/QA/saves kept, handling + bridge
  constants restored from `main`, stunts disabled, ±3060 boundary). Real
  Amalfi Coast naming/cartography: 17 GPS landmarks + 3 gallerie pins (20),
  SS163 ×3 / SS366 / SP1 / SP2 / SP7 / SP208 shields, real biome + HUD
  labels, rebuilt full-screen map (`M`, pan/zoom 1–4.5×, Tab/Enter/F/X/R/0/C
  keyboard, GPS route + ETA, mode-gated fast travel, legend, scale, north,
  live coordinates) and a shared 2048² satellite-hillshade relief
  (incremental slice-baked job on the title screen, open-sea flood fill, no
  inland lakes) read by both the world map and the driving radar. Zone
  damage (engine/front/rear/left/right) cuts power, top speed, steering
  lock, brakes, axle grip and adds drag/pull, cleared on fresh runs;
  `qa-damage` 48 checks. Endings audit: sprint `isEngaged()` finish-state
  context, `R`/`T` retry, `M` map / `N` mute / `U` units (map owns keys while
  open), phone results fonts raised and verified. `check`, `check:worker`,
  `test:worker` 2/2, `build`, serial matrix and `qa:race` 102/102 green;
  `qa-race.mjs` untouched. Released 2026-12-29 as v0.8.0.
- **v0.9 multiplayer tracks, car-car collisions & lobby UI (merged to
  `main` `98f0e75`, deployed with the crash cue `c5f929e`; untagged /
  unreleased)**: redesigned Horizon Ring (2,738.08 m), shared track
  catalogue/canonical Endless path, Endless Highway 3/5 km multiplayer
  sprint with sprint HUD and traffic-free endless world, physical
  remote-car colliders (`mp-remote-<id>`) with `reportCarHit` symmetric
  server damage, redesigned setup/lobby UI (quick race, room-code join
  card, host track/laps/distance controls), title footer still `V0.8`;
  `qa:race` 119/119, `qa:circuit` 34/34, plus regression suites green
  (record in `docs/QA.md`).
- **Fatal crash slow-motion GAME OVER cue (merged to `main` `c5f929e`,
  deployed live 2026-12-30; untagged / unreleased)**: 4.2 s real-time
  slow-motion GAME OVER cinematic before the Game Over menu, wreck camera,
  non-interactive `.hd-wasted` overlay, crash logic/audio rework; final
  build `assets/index-DTMn_nWo.js` + `assets/index-Cf9uQLX4.css`; local
  and live QA green; title changed from WASTED to `GAME OVER` for desktop
  and phone (record in `docs/QA.md`).
- World: 6.4 km square terrain (±3060 m playable boundary ring) with carved
  road beds, 12 splines — 3+3-lane highway
  (20 m) with raised median barrier and profile-driven guardrails, mountain
  pass with double yellow (12 m), town loop with curbs (11 m), valley forest
  loop (11 m) + 8 two-way connectors — procedural
  asphalt/lane textures driven by shared `RoadProfile` tables (3.167 m
  highway lanes, 1+1 double-yellow two-lane roads, town curbs), 3.4k trees, shrubs, rocks, 40–72 building town with
  landmark set (Amalfi Coast landmarks + 3 gallerie on the relaunch branch),
  valley ranger cabin + fire lookout, guardrails, power lines,
  sign gantries, billboards, wind turbines, radio mast, night lights, clouds,
  day/night cycle, stars, bloom. Nature is chunk-instanced (trees/rocks 900 m,
  grass/flowers 1200 m) so far chunks leave the main pass.
- **Endless Highway** (`src/game/endless.ts`): deterministic
  curvature-integrated centreline at 3 m steps, 6 lanes / 20 m asphalt with
  median, 240 m road-space chunk pool (10 slots, 1.4 km ahead / 240 m behind,
  phased builds under a 2.5 ms/frame slice budget), 25 outer
  terrain tiles (800 m, 2-tile radius, 2 spare double buffers for atomic
  rebuilds), horizon skirt to 6.2 km (900–6,200 m, 16 sectors × 2 buffers,
  ≤ 4 sectors/frame), continuous
  guardrails with 1,280 capsule colliders, 40-car two-way fleet (20 + 20 over
  720 m behind / 980 m ahead, ~35 visible), and a local north-up HUD minimap
  ribbon. The
  road is infinite up to a 10,000 km save clamp; saves store `s`, lateral and
  a welded centreline anchor so Continue resumes the identical road. Static
  world (terrain/roads/props/wildlife/traffic/sprint gates) is hidden and its
  colliders skipped while endless is active. Streamed outer tiles rebuild
  into spare buffers whenever a 240 m strip chunk is added or removed
  (`stripVersion` → rebuild queue, atomic swap, no half-rebuilt visible tile),
  weld edge normals from the shared surface
  function, and the horizon skirt follows the corridor ground in incremental
  sectors, so the outer terrain stays seamless across chunk boundaries.
- **Elevated viaducts**: deterministic periodic bridges every 1600 m (phase
  760 m): 210 m ramps, 260 m deck, 13 m above grade, 1.75 m concrete box
  girder with fascia + underside, twin-column piers every 34 m, deck lamps
  every 64 m, highway signs on the approaches. The terrain strip and outer
  tiles dip 4.6 m under the span; rails, colliders, traffic, pose, save and
  `heightAt` all follow `bridgeLift`.
- **Sealed terrain**: outer terrain tiles conform to the strip's actual
  ground profile plus an 18 m safety margin (`carveAt`), fading over the last
  64 m to the 330 m strip edge. Coarse tile triangles can no longer rise
  through asphalt, fills, hillside cuts or bridge dips; `CARVE_REACH` 2600 m
  covers every tile in the ring.
- Driving feel: raycast-suspension car with ground-relative damping and
  frame-rate-independent tilt/heave smoothing, 6-speed auto, drift +
  countersteer, boost, terrain-aware grip, static crash impacts that stop the
  car (no bounce) with damage, camera shake, HUD crash banner, audio crash,
  smoke/dust, skid marks. **Damage 2.0 (W14)**: HP/stages (healthy ≥100%,
  light ≥75%, moderate ≥50%, heavy ≥25%, critical >0, wrecked 0) per vehicle
  spec; `ΔHP = 0.29·v^1.5·massFactor·dirFactor·kindFactor·damageTaken` (lowered
  from 0.48 in W18b; 15 km/h ≈ 2.5 HP, 50 ≈ 15 HP, 100 ≈ 42.5 HP) with a
  3 m/s cosmetic floor; stage power/top-speed/brake/steer-pull effects;
  critical leak 0.75–1.5 HP/s while moving; damaged-only wear (redline/boost
  0.4 HP/s, offroad 0.3 HP/s, cap 0.6); wreck locks controls; `R` in
  Horizon Sprint restarts the sprint, `R` in Endless/Free Roam repositions
  in-lane without repairing, and `R` never escapes Game Over; pause restart
  and Game Over RESTART resume the active mode (Free Roam / Endless /
  Sprint) with mode-aware labels. Handling pass v0.5.3: proportional steering
  authority (yaw limit scales with wheel angle so taps make tidy corrections
  and full lock reaches the grip limit), 25 m/s² lateral grip (+5 m/s²
  downforce to 30 at 70 m/s, 2.6–3.1 g), 20/s lateral bleed, 24/s yaw
  response with 6/s idle damping, crisp 24/26 steering ramp, handbrake
  0.55× lateral rate / 0.72× limit / 1.95× yaw, traction cap 7.6, brakes
  15 m/s², off-road drag 0.72 and softer surface grip penalties. 0–100
  4.4 s, 100 km/h 0.15 s tap = 6.6–8.3° / 3.2–4.1 m at 0.03 slip, full-lock
  0.30 s = ~15° at 0.05 slip while accelerating (old: 18–25°, 0.84 slip,
  speed bled 100→65 and hit the rail), 180 km/h 0.20 s = 5.6°, brake
  100→0 in 1.74 s, handbrake drift catches to 0 slip within 0.7 s.
- **Solid traffic + crash hold (v0.5.4)**: every static and endless traffic
  car exposes an oriented box (`halfLength 2.12`, `halfWidth 0.98`, yaw) and
  the player resolves its two-circle body against that box in up to five
  passes, so bumpers and doors stop on the real bodywork and pile-ups do not
  leave residual overlap. Static obstacles keep the lossy inelastic response
  (inward velocity removed, no bounce), damage and feedback, and the
  `0.42 + 0.72·intensity` s plant (0.42–1.14 s) with neutral controls, lit
  brake lights and a physics-snapped render pose. NPC-NPC same-direction
  contacts separate with a 5 cm margin and opposing overlaps push apart on
  both axes. Telemetry: `crashHold`, traffic/endless `stunned`, endless
  `tileRebuilds`, `__HD__.physics()` for exact-pose probes.
- **Direction-aware crashes (v0.5.5)**: traffic contacts now exchange
  momentum instead of handbrake-stopping the car. `Collider.vx/vz` carries
  the other car's world velocity; a side swipe keeps 94–100% of the forward
  roll and adds a lateral impulse plus yaw torque; being rear-ended adds a
  forward shove (0.1 s jolt); running into a car ahead is inelastic against
  its speed with a small rebound, so a stopped car stops the player but a
  moving one carries them; head-ons crush the closing speed, rebound up to
  7 m/s, scrub the tangent and hold 0.2–0.82 s. Off-centre hits add a
  decaying `impactYawRate` so the nose spins even with neutral steering.
  Static obstacles still stop the car for the full pause. Player rear-ends
  an NPC: the NPC is shunted forward instead of full-stunned; an NPC
  rear-ends the player: hard brake + 1.15 s stun; NPC side contact: lane
  shove + 0.35 s stun. `qa:crash` covers 11 deterministic contact cases.
- **Touch layer (v0.5.5)**: the closed menu is fully out of the hit-test
  tree. `Menus.hide()` marks every view inert immediately, removes `hd-open`
  (CSS also forces `pointer-events: none` on non-open views and their
  descendants) and defers `deactivateViews()` for the 0.34 s fade; `showView`
  cancels that timer and clears inert on the active view. `qa:mobile` now
  asserts zero active views while driving, checks every control with
  `elementFromPoint`, and drives GAS/LEFT/DRIFT/HORN/pause/resume with real
  hit-tested mouse input instead of synthetic `dispatchEvent`.
- **Minimap (v0.5.4, v0.6.0)**: static map draws a 160×160 hillshaded
  biome/relief raster (terrain only) under the road network rasterised from
  the shared `RoadProfile`/topology tables (lanes, dividers, centre paint,
  median runs, shoulders, curbs, junction mouth masks, trimmed connectors),
  a scale bar that snaps to a nice metre value and derives the exact pixel
  width, and a clamped crop with a focused player arrow; the cached map is
  keyed on topology revision + junction/spline profile signatures; the
  endless ribbon adds terrain relief built from `profileFor('highway', 20)`,
  decluttered traffic dots (x,z,dir triples, two warm tints) and a local
  north-up view. `__HD__.mapDebug()` reports scale/focus/relief plus
  `revision/builds/cacheHits/cacheKey/roadCount/profileKinds/junctionCount`.
- Camera: spring-damped chase / far / hood modes with 3-axis velocity
  feed-forward (grade-stable framing), lean, speed+boost FOV kick
  (chase +11°, far +9°, boost +3°), impact-only shake scaled by settings,
  title orbit on the menu; radial speed blur + chromatic fringe + vignette
  ramping 0.03 @100 → 0.09 @200 → 0.13 @250 km/h, HUD speed arc/digits glow
  and swell with speed. Camera-space speed-wind streaks (64 additive quads,
  radial screen mask keeps the centre clear, comet tails) fade in above
  26 km/h, stretch with speed, warm under boost and read on every exterior
  mode. **W15 DRIVER mode** is the 4th mode: locked to the per-spec
  `DriverEye` anchor inside the cockpit (near 0.05, exterior 0.1), spec
  `cockpitFov` 68/68/66/68, reduced speed FOV kick ≤ +4°, shake ×0.35,
  look-into-corner yaw `steer × 0.08`, head lean, suspension pitch/roll
  follow, no boom collision; shell + glass hidden, `Interior` + `Steer_Wheel`
  shown (wheel `+steerAngle × 3.6` on local `+Y`), fallback procedural
  cockpit if the GLB fails; wind streaks muted and radial blur/vignette
  ×0.35. W18c rebuilt the cabin left-hand-drive with a clear windshield:
  slim tucked roof header/visors, compact header mirror, slim A/B pillars,
  compact hooded cluster (rings/needles/caps/glow bars) above a slim 3-spoke
  wheel with 12 o'clock accent, centre screen at x=0, dark cabin materials;
  nested exterior accessories hide recursively in driver view. Exterior
  chase/far/hood booms sweep against `carColliders` (0.32 m
  probe radius, 0.45 m steps from 0.9 m) and pull in before
  walls/trees/rocks/poles; hood pulls back toward the car anchor when
  blocked.
- Roads: procedural asphalt now carries tar seams, resurfacing patches,
  branched hairline cracks and edge dust, with a matching roughness map that
  darkens the polished wheel tracks for a sunlit sheen.
- Traffic (W16 lane discipline): 96 GLB AI coupes across all 10 static
  routes (loops, highway and open connectors, weighted by kind/length),
  placed at `profileForRoad` lane centres on the fixed right vector
  `R=(tz,-tx)` as `dir·(lane+0.5)·laneWidth` — 3 lanes each way on the
  highway (±1.583/4.75/7.917 m, width 19/6), 1 lane each way elsewhere
  (mountain ±2.8, town ±2.575, valley ±2.55, connectors ±2.3/±2.55) — so
  opposing directions always sit on opposite sides. Every car runs the shared
  `LaneState` machine: cruise within `±safeMargin` (≤0.483 m on the highway,
  1.7 m on the mountain), only signalling a lane change when full clearance
  holds (6.24 m blind spot inside the swept corridor, speed-scaled front and
  behind gaps, static lane obstacles probed via `props.queryNear` and masked
  out), cubic 1.2–1.8 s lateral moves with yaw along the real travel path
  (`tangentYaw + atan2(lateralVel·dir, max(|speed|,1.5))`, no crabbing),
  abort/recover when clearance is lost, and contact pushes via
  `applyLaneImpulse`/`enterLaneRecovery` back to the nearest legal lane
  centre. NPC-NPC/player contacts use true 2D OBB SAT (4 iterations, 6 cm
  margin) and feed recovery (no frozen off-centre lanes); `overlaps` is a
  SAT count. Open-route (`connector-*`) cars despawn at the travel end into
  a hidden parked state and re-enter at the route start in the same direction
  only with the player ≥60 m away and the spawn window free (within 40 m;
  8 m lane margin, 0.6 s deferral retries) — never a U-turn. Merged shared
  geometry with per-car paint, far-LOD wheels/shadows beyond 72 m, hidden
  beyond 1050 m. The endless highway runs its own 40-car fleet (20 forward /
  20 backward, ~35 visible) on the same 3-lane profile and lane machine
  (blind-spot-aware overtakes, impulse recovery, free-slot recycle at the
  span edge, SAT separation and SAT `overlaps`), preserving the calmer
  fleet while staged QA scenarios exercise lane changes, contact, recovery,
  recycle, blind-spot hold and route-end behaviour deterministically.
- Wildlife: 6 deer herds (24 deer, doe/buck antlers) and 6 bird flocks (54
  birds) around forest/valley; graze → alert → flee from the car, scatter at
  the horn; dynamic colliders with low damage.
- Controls: WASD/arrows drive, X handbrake/drift, Shift boost, Space horn,
  C camera (cycles CHASE → FAR → HOOD → DRIVER, toast + persisted), T
  sprint, R reset, M world map, N mute, U units, Esc pause; gamepad stick + RT/LT +
  A/B/X/Start; touch controls on phones/tablets (`?touch=1` forces the
  layer): steering bottom-left, BRAKE + GAS bottom-right with a BOOST /
  DRIFT / HORN row above them, camera + pause under the top-left status
  pill, and a soft bottom scrim for legibility. Touch devices get touch
  legends / control tips instead of keyboard hints, and narrow portrait
  screens pull the chase camera rig back proportionally so the car sits
  smaller between the thumbs.
- Horizon Sprint: 10 glowing gates on the highway loop driven by route
  metadata (`SprintCourse`: start arc 0 / lateral 4.75 m, gates +260 m then
  9 × 833.16 m, finish 7758.47 m, corridor [0, 10] / gate centres 5.0 ± 5.0 m),
  exact-arc interpolated gate poses, signed plane-crossing capture (next gate
  only, forward, inside corridor, on asphalt), live timer, next-gate arrow,
  beacon, finish card, T retry, best time persisted under
  `horizon-drive.sprint.v1`.
- HUD: speedometer with RPM/boost/gear, minimap (static raster or endless
   ribbon + traffic dots), clock/surface/FPS, drift score, toasts, crash
  damage banner. W14: always-visible damage card with chassis condition +
  integrity HP bar, `ENG`/`OIL`/`TEMP` warning lamps (engine heavy+, temp
  critical+, oil wrecked), stage/HP classes + vignette, directional hit
  popup (`-N HP`).
- **Horizon Ring Time Trial (v0.7.0)**: title `TIME TRIAL` (`3 LAPS`,
  Horizon Ring · Closed Circuit) starts the standalone circuit world with
  race HUD, closed-loop minimap and countdown; `R` restarts the time trial,
  pause adapts its restart label, Game Over carries `HORIZON RING TIME
  TRIAL`; records persist under `horizon-drive.circuit.v1`.
- Menus: cinematic title (New Drive, Continue when a save exists, Endless
  Highway, Horizon Sprint, TIME TRIAL, Garage, Settings; footer `V0.7 ·
  OPEN HORIZON`, meta `HORIZON RING`), pause (Resume, Endless Highway,
  Horizon Sprint, Restart Drive, Garage, Settings, Save & Quit;
  endless/sprint/time-trial entries hide when already active; W18b
  mode-aware restart subtitles), settings (quality, FOV, volume, mute, sensitivity, camera
  shake, day length; W15: camera view selector `CHASE/FAR/HOOD/DRIVER` +
  first-person shake toggle, both persisted; W18d `hd-scrollable`/
  `hd-scroll-end` fade cue, all sections fit 1280×720), **Game Over** (W14:
  cause, vehicle, distance, top speed, run time, drift score, run mode,
  RESTART / TITLE; W18b mode-aware restart resumes active run; autosave never
  writes a wrecked car), focus trap, responsive layout including compact
  landscape-phone title and pause menu that keep every action above the fold.
- Audio: procedural engine/wind/skid/rumble/boost + crash/gate/finish/UI ticks,
  pause bus. W14 damage layer: rough running/pitch/gain by stage, boost gain
  scaled by health, misfire pops, critical chime, fire crackle, Game Over
  stinger, crash crunch scaled by HP loss. **After v0.9.0 (`integrate/audio-v2`,
  merged to `main` in `ccbe0d8`, deployed 2026-12-31):** procedural audio rework adds neutral free-rev,
  launch clutch slip, upshift dip/pop and downshift rev-match blip,
  per-vehicle profiles, wind/tyre/surface/skid/boost/blow-off motion layers,
  full crash material matrix + crash limiter/polyphony budget, pause
  world-bus fade and mute source suppression; `qa:audio` 35/35 on the branch
  build (0 console errors).
- Save: versioned, validated, autosave every 20 s, in-memory fallback;
  optional `endless` progress (`s`, lateral, anchor) is backward compatible
  with v1 saves and sanitized/clamped on load. W14 health rules: save v2
  stores healthy HP, rejects wrecked states (≤0), never clamps upward on
  save, and clamps low HP up to ≥25% on load (Continue).
- Link previews: Open Graph + Twitter `summary_large_image` metadata,
  canonical URL, VideoGame JSON-LD (copy updated for v0.7.0: live 3D garage
  showroom, Horizon Ring time trial, damage, driver-eye POV and 96-car
  traffic), and a generated
  1200×630 `public/og.jpg`
  (title key art with the menu chrome hidden). `npm run og` regenerates it
  against a local preview; `npm run qa:preview` validates tags and image.
- QA: `npm run check`, `check:worker`, `build`, `qa`, `qa:race` (31 checks,
  W20 raw WS Worker/DO transport: health/assets, join/roster, cadence,
  reconnect, limits, quick matchmaking), `qa:sprint`, `qa:aaa` (22 checks),
  `qa:endless` (19 checks), `qa:mobile` (20 checks, incl. real hit-tested
  touch input, closed-menu/active-view assertions, layout overlap / target
  size / speedo clearance / menu hint swaps), `qa:crash` (11 deterministic
  direction-aware contact cases), `qa:handling`
  (9 checks: launch, tap precision, full-lock grip, release settle,
  180 km/h stability, braking, handbrake recovery; pauses static traffic via
  `__HD__.setTrafficEnabled(false)` so probes run on an empty road),
  `qa:garage` (20 checks, incl. live showroom preview swaps, frame/render
  budgets, open/close leak checks, pause pending preview and phone fit),
  `qa:circuit` (34 checks: isolated closed circuit, barrier chain/solidity,
  countdown/gates/laps/shortcut rejection, record persistence, Game Over/
  restart, save/exit, live frame budget and phone fit),
  `qa:damage` (43 checks, incl. tuned brackets and
  mode-aware Game Over/restart), `qa:pov` (106 checks,
  65 screenshots: 4-mode cycle, per-vehicle driver POV/steering/framing,
  speed FX, settings persistence, title/resume, wall/tree boom clearance,
  fallback cockpit, phone portrait + landscape), `qa:lanes` (27 checks:
  static spawn/soak/seam wrap/staged lane + contact/open-route recycle +
  route end/endless spawn + staged lane, recover, recycle, contact, blind +
  natural soak; 38.8 s combined soak, 0 overlaps), `qa:solid` (79 checks:
  boundary ring, geometry-matched colliders, body-accurate probes, rail
  gaps, drive-through regressions, 300/400 km/h sweeps, moving collider
  ordering, substep budget, deer cooldown, camera clearance, 120 s static
  and endless NPC soaks), `qa:roads` (97 checks: profiles/lane centres,
  highway median + guardrails, 12 junction mouth topology/trim/apron/height
  checks, endless streaming budgets/queues/stale/seams/viaduct, sprint
  metadata/plane-crossing gates, minimap profile/cache/junction/endless),
  `qa:preview` (21 checks), `qa:visual` (18 shots)
  all pass with 0 console issues; screenshots
  refreshed in `docs/screenshots/` (incl. `mobile.jpg`); log in `docs/QA.md`.
- Deploy (v0.7.0 live): Cloudflare Worker + Static Assets (`wrangler.jsonc`,
  `dist/`, cache rules in `public/_headers`); `npm run deploy` builds, runs
  `check:worker` and publishes. W20 Worker `/ws` + `/api/health` + DO room
  config/bindings are committed only on `feat/v0.8-mp` and not yet deployed;
  production stays v0.7.0 until the approved v0.8.0 release. Keep the deploy
  in sync after every user-visible change (rule in `AGENTS.md`).

## Completed wave 3

| Agent | Delivered | Handoff |
|-------|-----------|---------|
| orchestrator | Blender hero car + GLB loader, PMREM IBL, crash wiring, title orbit, QA, docs | `docs/handoffs/car-model.md` |
| vehicle | chase/far/hood camera rebuild, GLB traffic with paints, crash physics | `docs/handoffs/vehicle.md` |
| systems | procedural audio overhaul (crash, gates, finish, UI, pause bus) | `docs/handoffs/systems.md` |
| interface | HUD/menus/settings redesign, focus trap, responsive CSS | `docs/handoffs/ui.md` |
| world-dressing | full PropSystem rebuild (town, nature, infrastructure, night lights) | `docs/handoffs/world-dressing.md` |
| world-core | bed carve, exact ribbon heights, junction warp, procedural road textures, curbs | `docs/handoffs/world-core.md` |

## Completed wave 4 (v0.3.0)

| Area | Delivered | Handoff |
|------|-----------|---------|
| orchestrator | wider 10-route world + valley loop, 44-car two-way traffic with merged kit/LOD, deer + birds, horn + rebound to X, touch controls, chunked nature, valley lookout, speed blur + impact-only shake, QA extensions | `docs/handoffs/v0.3.0.md` |
| orchestrator | junction guardrail hotfix (v0.3.1), grip/braking/steering + speed-FX feel pass (v0.3.2) | `docs/handoffs/feel-v0.3.2.md` |

## Completed wave 5 (v0.4.0)

| Area | Delivered | Handoff |
|------|-----------|---------|
| orchestrator | infinite streamed Endless Highway (chunks, tiles, skirt, guardrails, 72-car fleet, local minimap), 72-car traffic across all 10 static routes, endless save/resume, title/pause entries, landscape-phone title compaction, `qa:endless` | `docs/handoffs/v0.4.0.md` |

## Completed wave 6 (v0.4.1)

| Area | Delivered | Handoff |
|------|-----------|---------|
| orchestrator | Open Graph/Twitter link previews, 1200×630 generated share card, canonical + VideoGame JSON-LD, `/og.jpg` cache header, `npm run og`, `qa:preview` (21 checks) | `docs/handoffs/v0.4.1.md` |

## Completed wave 7 (v0.5.0)

| Area | Delivered | Handoff |
|------|-----------|---------|
| orchestrator | real NPC-NPC collisions (static + endless), 96-car two-way fleets with lane-changing overtakes, elevated viaducts with piers/lamps/signs, sealed outer terrain (18 m conform carve), weathered asphalt + roughness map, camera-space speed wind, `qa:endless` 15 checks | `docs/handoffs/v0.5.0.md` |

## Completed wave 8 (v0.5.2)

| Area | Delivered | Handoff |
|------|-----------|---------|
| orchestrator | touch control layout overhaul, touch-aware menus, portrait chase-camera framing, `qa:mobile` 19 checks | `docs/handoffs/v0.5.0.md` |

## Completed wave 9 (v0.5.3)

| Area | Delivered | Handoff |
|------|-----------|---------|
| orchestrator | grip and handling pass: proportional steering authority, downforce lateral grip, faster yaw/lateral response, handbrake drift retune, launch/brake/off-road tuning, `qa:handling` 9 checks, `__HD__.setTrafficEnabled` QA hook | `docs/handoffs/v0.5.0.md` |

## Completed wave 10 (v0.5.4)

| Area | Delivered | Handoff |
|------|-----------|---------|
| orchestrator | solid traffic: oriented-box colliders + two-circle player body + 5-pass contact resolution; post-impact hold with neutralised controls and snapped render pose; NPC stun and 5 cm NPC-NPC separation margin; endless tile rebuild queue + welded edge normals + corridor-following skirt; minimap hillshade basemap, exact scale bar, clamped crop and endless traffic declutter; `qa:endless`/`qa:handling` probes updated | `docs/handoffs/v0.5.0.md` |

## Completed wave 11 (v0.5.5)

| Area | Delivered | Handoff |
|------|-----------|---------|
| orchestrator | playable touch overlay (closed-menu hit-test guard + immediate inert/active-view teardown), real-input `qa:mobile` with `elementFromPoint` checks, endless fleet 96 → 40 (20 + 20, ~35 visible), direction-aware crash physics (`Collider.vx/vz`, side shove, rear boost, front momentum match, head-on rebound, decaying impact yaw), NPC shove/stun reactions, deterministic `qa:crash` (11 checks) and staged `qa:endless` NPC scenarios | `docs/handoffs/v0.5.0.md` |

Orchestrator owns `src/core/types.ts`, `src/main.ts`, `src/core/engine.ts`,
`src/vehicle/car-model.ts`, `public/models/*`, `tools/blender/*`, `docs/*`,
integration, QA and commits.

## Next actions

0. **v0.9.0 is released** (2026-12-30, tag `v0.9.0`, release commit
   `release: v0.9.0`) — v0.9 multiplayer tracks/collisions/lobby UI +
   fatal crash slow-motion GAME OVER cue; see `docs/QA.md` § Release
   verification — v0.9.0. **After-release wave (user-approved 2026-12-30):**
   audio rework (`feat/audio-rework`) is merged to `main` in `ccbe0d8`
   (verified on the integration build: `check`, `check:worker`,
   `test:worker` 2/2, `build`, `qa:audio` 35/35 twice, `qa:race` 119/119,
   16-suite serial matrix green; combined main build `qa:audio` 35/35,
   `qa:race` 125/125; deployed 2026-12-31 — Worker
   `7d696ebf-5f0a-4149-9cc8-184d05af494a`, bundle
   `assets/index-BbYg288j.js` + `assets/index-BmC11Y7k.css`, 10 live suites
   green), alongside the `fix/player-car-glitch` frame-pacing fix
   (`12543dc`, same deploy). **NET-01 multiplayer delivery-stall catch-up**
   is merged to `main` in `53ac968` and deployed 2027-01-01 (Worker
   `f9f9e93a-6560-4f50-856d-bb1db2385f47`; bundle
   `assets/index-C5SovrK5.js` + `assets/index-BmC11Y7k.css`; 10/10 live
   suites green, 0 console issues): `check`, `check:worker`,
   `test:worker` 2/2, `build`, `qa:race` **133/133**, `qa:smoke` /
   `qa:sprint` / `qa:circuit` 35/35 green, 1.6 s and 3 s stall probes
   track with 0 snaps; see `docs/QA.md` and
   `docs/handoffs/player-car-glitch.md`. **M8 RC-01/RC-02/RC-03 + M6
   SO-01** are merged to `main` (`3a71bea`) and deployed 2027-01-01
   (Worker `d4476394-3ee4-4836-8a13-2b236fcbd8fe`; bundle
   `assets/index-B6JOFA7f.js` + `assets/index-BmC11Y7k.css`; 19/19 live
   suites green, 0 console issues; local `qa:race` **134/134**, full
   serial matrix green): Free Roam vertical catalog (hash
   `9a83af52caf3e44c`), Endless seeded vertical deck (hash
   `b8bd7faadfba3244`), Endless `temperate -> city` environment phase 1;
   see `docs/QA.md` § Road character RC-01…RC-03 + SO-01 and handoffs.
   Remaining/next: PF-00 perf baseline harness (`feat/perf-pf00-main`,
   gate needs a quiet-host run), M8 RC-04 (now merged) / RC-05, M6
   SO-02 (now merged) → SO-03…SO-05, PF-01 tiers,
   RV-00 baseline, PF-02, RV-01…RV-06, with M7/M9 interleaved (M7
   mockups still await sign-off).
0b. **v0.8.0 is released** (release commit `release: v0.8.0`, merged to
   `main` and tagged `v0.8.0`; 2026-12-29) — live multiplayer W20–W23 +
   Broadcast Relaunch: live values and pass counts in `docs/QA.md` §
   Release verification — v0.8.0, scope in `docs/handoffs/v0.8.0.md` and
   `docs/handoffs/broadcast-relaunch.md`.
1. Release history: v0.7.0 (`8c94f03`, Horizon Ring Time Trial + garage live
   showroom + performance pass), v0.6.0 (`94e68f2`), v0.5.5 (`836bf4b`),
   v0.5.0 (`e04bc37`); see `docs/RELEASES.md` / `CHANGELOG.md`.
2. Verify gamepad on physical hardware (T32).
3. Do a real-speaker listening pass on the procedural audio (incl. horn).
4. Smooth junction texture seams; place unused speed/welcome sign rects.
5. Extend endless dressing: exits/rest stops, overhead gantries, distant
   landmarks; keep terrain colliders in reserve until off-road driving opens.
6. Tune traffic density/LOD against low-end phones now that the 40-car
   endless fleet and bridges exist.
7. Pick backlog items from `docs/TASKS.md`: photo mode, weather, radio,
   ghost replay.
8. **Future milestone plans** (docs only, no code yet; branch
   `docs/surroundings-overhaul`):
   - `docs/plans/surroundings-overhaul.md` (PLAN M6) — **approved
     2026-12-27**: one shared deterministic environment system across every
     mode (current look, suburbs, city, forest, mountains, coast, desert,
     farmland) + environment-specific traffic mixes, solid scenery with
     colliders; Phase 1 = Endless `temperate` 0–800 m → 280 m blend →
     `city`; phases `SO-01…SO-06` in `docs/TASKS.md`. Phase 1 may start on
     a feature branch.
   - `docs/plans/hud-ui-overhaul.md` (PLAN M7) — audit complete; decisions
     recorded 2026-12-27 and **direction changed to \"Pit Board\"** (flat
     ink-on-paper menus + opaque dark timing-board HUD, vermilion signal
     colour, no glass/glow); rendered mockups in `docs/plans/mockups/`
     (16 PNGs + HTML source) awaiting mockup sign-off before Phase 1.
     Pause has no mode switching (modes only on Title); HUD scale S/M/L,
     High contrast, Reduced motion, FPS toggle approved. Phases `UIX-01…07`
     in `docs/TASKS.md` (land W22 first).
   - `docs/plans/airtime-roads.md` (PLAN M8) — **planned 2026-12-27**:
     vertically interesting roads with real geometry-driven air time.
     Free Roam 4 jump-grade features (highway ×2 incl. Sprint, connector-
     origin, mountain) + ~9 character features (dips/whoops/rollers);
     Endless seeded deterministic feature deck (one jump-grade feature per
     1,600 m bridge cycle from 1,520 m, first 900 m gentle, typical spacing
     480–800 m); Sprint inherits highway features with ≥ 45 m gate/landing
     clearance and best-time key `highway-sprint-v2`; **Ring TT + MP stay
     flat** (no worker/net/rules changes). Vertical only — horizontal
     splines, widths, paint, junctions/landmarks unchanged; M6's road freeze
     remains for M6. RC-01 car vertical state machine (no chatter, single
     landing event, landing scrub ≤ 3.5%, chip damage only > 14.5 m/s
     vertical capped/floored, boost gated in air, body jolt), RC-02 Free
     Roam features + embankments + chevrons/signs, RC-03 Endless deck,
     RC-04 Sprint/feedback, RC-05 sweep. New `qa:airtime`; tasks `RC-00…05`.
     Planning only.
   - `docs/plans/mobile-controls-and-maps.md` (PLAN M9) — **planned
     2026-12-27**: proper mobile touch-control placement (tokenised zone
     grid, default right-handed steering bottom-left / pedals+aux
     bottom-right / camera+pause top-right / clock top-left / compact map
     top-left under clock / tower top-right; left-handed mirror setting;
     size floors aux ≥ 52×48, GAS ≥ 64, BRAKE ≥ 50, camera/pause ≥ 48, map
     ≥ 88; ≥ 8 px gaps; `--hd-safe-*` tokens; slide-steer, release-all on
     blur/cancel/orientationchange, `visualViewport` handling; flat Pit
     Board touch styling, no blur/glass) + maps on mobile (always-visible
     compact map tile in every driving mode replacing hide-on-touch, tap
     opens full Map Sheet with pan/pinch/+/−/recenter/close; single-player
     pauses, MP race tile disabled; pinch zoom re-enabled in menus/sheet,
     never on driving controls). Settings `Touch layout`, `Touch controls`;
     hooks `data-touch-hand`, `__HD__.touchLayout()`, snapshot
     `touchHand`/`touchMapVisible`/`mapExpanded`. Lands inside UIX phases
     (`MB-01…05` ≈ UIX-01/02/03/05/06/07); new `qa:ui`; tasks `MB-00…05`.
     Planning only.
   - `docs/plans/performance-optimization.md` (PLAN M10) — **planned
     2026-12-27**: measure first with new `qa:perf` + `scripts/perf-budgets.mjs`
     (desktop 1440×900/1920×1080 high+low; phone 390×844 DPR 2 4× CPU
     throttle auto), then `high`/`standard`/`mobile` tiers with Auto
     detection, composer/bloom/speed-pass/shadow/DPR changes, adaptive
     resolution with recovery, traffic/static prop batching + LOD, material/
     program consolidation, FX pools + allocation-free hot paths, tiered
     streaming slices, deferred boot, zero `backdrop-filter`, DOM/canvas
     write gating, CSS and GLB diet. Budget ceilings: ≤ 400 calls / ≤ 2.2M
     tris / p95 ≤ 20 ms desktop high (hard 450 / 2.5M); ≤ 180 calls /
     ≤ 1.2M tris / ≥ 45 fps throttled / bloom off phone; JS gzip ≤ 330 KB,
     CSS gzip ≤ 16 KB, GLBs ≤ 5.6 MB. Gameplay/handling/rules unchanged.
     Phases `PF-00…06`; `qa:perf` becomes a required gate for every later
     milestone. Planning only.
   - `docs/plans/rendering-visuals-overhaul.md` (PLAN M11) — **planned
     2026-12-27**: visual-only rendering upgrade built on the approved
     speed FX fix (depth-aware background motion blur + reworked wind
     streaks) and M10 tiers/budgets. `src/render/*` modules: procedural
     instancing (deterministic descriptors/layers, instanceMatrix/
     instanceColor variation, chunk rebuilds, tier density/LOD, near-solid
     parity), procedural PBR textures (seeded tileable albedo + normal +
     packed ORM sets, shared material library with M6 palette tint and
     disposal, tier caps), emissive bloom (registry/clamps + day/dusk/night
     + environment schedule reusing half-res bloom, Sprint beacon night
     tune), volumetric light (high-tier half-res ≤ 12-tap sun/fog scatter
     + bounded additive headlight/lamp beam pool, zero-fade), colour
     grading (bounded environment/time-of-day LUT presets, cached textures,
     merged `OutputGradePass` replacing `OutputPass`, neutral parity).
     No new npm deps/network assets; `standard`/`mobile` stay direct-render
     (bloom/volumetric/grade off); max +1 high-tier pass inside M10 §2.2
     budgets; world layout/colliders/physics/rules untouched (M6/M8 own
     world geometry; M11 consumes environment ids/weights/descriptors).
     New `qa:render` + `scripts/render-budgets.mjs` + additive
     `__HD__.renderDebug()`; phases `RV-00…06` in `docs/TASKS.md`; qa:perf +
     qa:render gate every phase. Planning only.
   - Recommended order after **v0.9.0 lands** (speed FX fix already shipped
     pre-v0.8.0): **PF-00 baseline → M8 core (RC-01…RC-03) → M6 Phase 1 →
     PF-01 tiers → RV-00 baseline → PF-02 batching → RV-01…RV-06** (remaining
     M6 phases with M7/M9/PF workstreams interleaved; SO-01 starts after M8
     core so the unchanged-road baseline is final; M9 MB-01/02 land with
     UIX-01/02; PF-03 aligns with UIX-01/02). v0.9 compatibility: **M8 must
     keep the Endless Highway multiplayer sprint flat** (gate vertical
     Endless features off in MP or version the shared path without protocol
     changes); **M6 environments/minimap key off canonical `s` in
     `src/shared/endless-path.ts`** (shared by solo Endless + MP highway
     sprint), and **SO-05 ring sections use the redesigned 2,738.08 m /
     1,369-sample ring outline**. M10/M11 perf/render sweeps should include
     the highway sprint multiplayer world.

## Known issues

- **v0.8.0 limits:** the Amalfi map is a stylized procedural island using
  real names, road numbers and relative geography — not survey GIS or
  photographic imagery (remote assets are forbidden). Shared 2048² relief
  preheats in the background for ~11 s after the title appears; until then
  the radar uses the 640² fallback and a first `M` press finishes any
  remaining bake synchronously (~50 MB transient buffers released on
  finish). Multiplayer (v0.9 branch): no server physics (client-reported
  poses within cap/corridor/pose budget); wall and car-car damage are
  report-driven with the server's 30 Hz overlap scan as fallback; the
  browser now wires both `reportWallHit` and `reportCarHit` (remote cars
  are physical `mp-remote-<id>` colliders since v0.9); invulnerability is
  a flag + HUD chip (no ghost material); multiplayer highway sprint is
  traffic-free; later M8 air-time must keep the MP highway sprint flat.
  `qa:race` bootstraps local `wrangler@4` via npx on port 8787; one
  full-matrix run during relaunch QA hit a 15 s browser quick-race pairing
  timeout and two clean reruns passed 102/102 (v0.9 branch `qa:race`
  119/119).
- Gamepad path unverified on physical hardware.
- Audio verified against a mocked WebAudio graph; needs a listening pass.
- Sprint beacon blooms strongly within ~50 m of a gate at night; tune
  `BEACON_*` in `src/game/sprint.ts` if it feels too hot.
- Traffic and wildlife are solid against the player, each other and static
  colliders (W17): two-circle player body with swept/adaptive solver,
  geometry-matched OBB/capsule/circle colliders, post-SAT NPC static
  re-checks, persistent deer colliders. Curbs, grass, flowers, shrubs and
  tree canopies are visual-only by design.
- Endless off-road terrain is scenery: trees/rocks on the outer tiles are
  visual only, and continuous guardrails keep the car on the highway.
- The endless minimap is a local north-up ribbon with terrain relief; it is
  not a full-world map.
- Nature is chunk-instanced; draw calls sit ~215–330 with traffic, ~330 on
  the endless highway with bridges and the 40-car fleet (1.24M triangles).
  FPS is 60 on the test machine, 44–52 on a heavily loaded host.
- Wildlife flee steering is straight-line (can clip trees during long chases).
- Touch controls are verified with real hit-tested pointer input in mobile
  emulation; a physical iOS/Android pass is still pending.
- Guardrails/delineators/streetlights are now kept off all roadways and stop
  short of junction mouths; `qa:aaa` asserts 0 static colliders on asphalt.
- W17 camera boom clearance covers all colliders (buildings, trees, rocks,
  rails, piers, billboards, boundary) in static and endless worlds via
  swept queries + `cameraClearance()`.
- Junction mouths can show a mild asphalt-tone seam where two road styles
  meet (visual only; no height pokes — `qa:roads` asserts connector − host
  ≤ 1 mm, designed ≥ 4 mm clearance and ≥ 2 mm z-fight gap).
- Timing-sensitive QA (`qa:roads` per-frame streaming slice, `qa:damage`
  real-time acceleration, `qa:aaa` crash deceleration, `qa:handling`
  steering sweeps) must run serially on an idle machine; under heavy
  parallel host load they can report marginal failures and pass on rerun
  (W19 local matrix: `qa:handling` full-lock heading 15.3° flaked once after
  `qa:aaa`, then passed 9/9 isolated; live swarm run: concurrent Chromium
  instances made `qa:garage`/`qa:circuit` perf budgets, `qa:handling`,
  `qa:lanes` soak and `qa:roads` streaming slice fail, then all passed on
  serial rerun). Remote GLB model attach can also outlast early DOM/state
  assertions; `qa:garage` phone-landscape and `qa:lanes` static-fleet checks
  now wait for model attach/settle before measuring (post-tag harness-only).
- Mountain loop grade maxes at 9.0%.
- High quality starts at native CSS pixels and steps the render scale down to
  0.85 / 0.75 on slower GPUs when a window stays under 48 fps.

## Commands

```sh
npm install
npm run dev       # local play
npm run check     # typecheck
npm run check:worker # strict Worker + shared protocol typecheck (W20+)
npm run build     # production build
npm run qa:race   # local Worker/DO raw WebSocket QA (after build; W20+)
npm run preview   # serve dist on :4173 (proxies /ws + /api to :8787)
npm run qa        # headless smoke test (needs Chromium)
npm run qa:sprint # headless Sprint test
npm run qa:aaa    # acceptance checks: GLB, steering, horn, traffic, wildlife, crash, sprint
npm run qa:audio  # headless WebAudio audio QA: rev/shift/speed/crash matrix, pause/mute, live drive
npm run qa:endless # endless streaming, traffic, crash, save/resume
npm run qa:lanes # lane discipline: own-sided traffic, clearance, recovery, recycle, SAT
npm run qa:mobile # touch controls on an emulated phone
npm run qa:crash  # deterministic direction-aware crash physics probe
npm run qa:handling # grip, steering precision and handbrake recovery probe
npm run qa:garage # roster, live 3D showroom, GLB footprints and fallback
npm run qa:circuit # Horizon Ring world, barriers, countdown, laps, records, exit, phone fit
npm run qa:damage # damage 2.0, leak/wear, Game Over, save health rules
npm run qa:pov    # 4-mode camera, driver POV, steering wheel, settings, clearance, phone
npm run qa:solid  # solidity, boundary ring, rails, sweeps, moving colliders, soaks, camera
npm run qa:roads  # profiles, junction trims/aprons, streaming budgets, sprint gates, minimap
npm run qa:preview # link-preview metadata + share image checks
npm run qa:visual # hero-state screenshot set
npm run og        # regenerate public/og.jpg from a local preview
npm run deploy    # build + publish to Cloudflare Workers
./scripts/resume.sh --check
```
