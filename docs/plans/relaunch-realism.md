# Broadcast Relaunch — Realism, Map, Endings & Multiplayer Plan

Status: **released in v0.8.0** (2026-12-29, tag `v0.8.0` on release commit
`2237443`, Worker `493b9760-e0d6-42d4-b5d4-25ac0ca7e05e`; see
`docs/handoffs/v0.8.0.md` and `docs/handoffs/broadcast-relaunch.md`). Base:
the Broadcast overlay imported from the external zip, merged onto the
repository's W20–W23 work (worker, multiplayer, QA, save rules). `main` is
synced with the private remote.

## Goal

Keep the Broadcast UI direction (F1-style timing strip, centre-bottom telemetry
dash, draggable/heading-up map, compact title/pause/garage/settings) and make
the underlying game hold up to it: real driving, real crashes, real endings,
a full real map, and working multiplayer — no placeholder values, no fake
landmarks, no dead-end flows.

## Pillars

### 1. Base integration (Broadcast UI on the repo)
- [x] Rebrand: the imported zip's broadcast UI carried the design-system name
      "Browser GP" / on-screen "HORIZON GP" (F1 Grand Prix styling). The game
      is Horizon Drive — title lockup now reads HORIZON / DRIVE and the HUD
      timing strip reads HORIZON DRIVE (no "GP" left in visible UI).
- [x] Remove third-party font requests (Google Fonts) — self-contained system
      font stacks; no runtime calls outside same-origin `/ws` + `/api/health`.
- [x] Merge `fix/w23-qa-01-02` (worker alarm loop, menu focus) into the branch.
- [x] Keep all repository-only systems: worker, wrangler, scripts, docs, saves.
- [x] Phone layout: compact title fits all modes above the fold (portrait +
      landscape), minimap never overlaps race HUD or touch controls, touch
      controls hit-test clean on short landscape.
- [x] Renderer budgets: program/texture/draw-call counts back inside the
      existing QA limits (`qa-garage`, `qa-circuit`) without lowering thresholds.
- [x] Every QA regression from the import fixed in code (handling stability,
      POV look-in/FOV, road height/lane invariants, blocking props, guardrails,
      boundary data, endless bridge).

### 2. Full real map
- [x] Shared high-resolution cartographic basemap for minimap + full map
      (not a 640 px thumbnail): one 2048² satellite-hillshade raster (coastline,
      open-sea flood fill with no inland lakes, bathymetry/surf, hillshade,
      terraced valley, Monti Lattari karst, Positano rooftops) baked in ~5 ms
      slices while the title is up and read by both the driving radar and the
      world map; roads, tunnels, viaduct and shields drawn over it.
- [x] Full-screen interactive map (`M`): pan, zoom, reset, player centring,
      click/keyboard selection, GPS routing with distance/ETA, fast travel,
      legend, scale bar, north arrow, live coordinates.
- [x] Real place names and road numbers (Positano, Praiano, Amalfi, Atrani,
      Ravello, Scala, Minori, Maiori, Cetara, Vietri sul Mare, Furore,
      Conca dei Marini, Tramonti, Agerola, Monti Lattari, SS163, SS366, SP1,
      SP2, SP7, SP208) instead of invented arcade labels such as
      "Red-Rock Canyon" / "Eagle's Ridge Rally" — 17 GPS landmarks + 3 gallerie
      pins (20 pins) and road shields baked along their corridors.
- [x] World labels/landmarks/stunt names aligned to the real geography in
      the map and HUD so map, minimap, telemetry and world agree (no stunts,
      no invented display names; telemetry biomes and HUD drive labels use the
      real names).

### 3. Driving realism & crash logic
- [x] Handling: stable high-speed steering (tap = clean correction, no slide),
      progressive breakaway, controllable handbrake drift, trail-braking
      rotation; qa-handling green.
- [x] Crashes: speed/mass/direction/collider-based damage, contact-point torque,
      realistic restitution/friction per collider, traffic momentum exchange,
      guardrail scraping, impact audio/visual feedback, no double hits.
- [x] Zone damage actually matters: engine damage cuts power, top speed and
      boost and speeds the critical leak; front damage reduces steering lock
      and braking and adds pull; rear damage weakens brakes and loosens the
      rear axle; side damage adds drag and pulls toward the damaged flank;
      cleared on fresh runs/respawns; qa-damage checks every zone. Critical
      stage stays leak + speed cap + fire risk.
- [x] Wreck sequence and Game Over: engine cut, hazard lights, smoke/fire,
      Game Over summary (cause, speed, distance, run mode), restart/title,
      wrecked car never saved.
- [x] World collisions complete: Amalfi structures, bridge parapets, tunnel
      walls, stunt ramps/barriers and village props all solid; zero props or
      colliders blocking drivable lanes.

### 4. Game endings & all game logic
- [x] Audit every run type end-to-end: Free Roam, Endless Highway, Horizon
      Sprint (gates/time), Time Trial (3 laps, results, restart), Multiplayer
      race (finish, DNF/leave, results, rematch, lobby). Finished sprints stay
      engaged until another mode takes over (pause copy, Game Over label and
      `R`/`T` retry keep the Sprint context).
- [x] Timeout/DNF, wreck, pause→quit and resume→continue paths are consistent;
      no dead-end overlays or lost saves.
- [x] Sprint/endless/race results readable on desktop and phone (phone results
      fonts raised; 8 rows fit at 844×390 and 390×844; sprint finish hint lists
      `T / R` retry).
- [x] Map fast-travel obeys the active mode (not usable to cheat a timed run);
      `M`/`Esc` close the map without pausing or muting (mute is `N`).

### 5. Multiplayer working
- [x] Local Worker/DO: `npm run test:worker`, `npm run check:worker`, `qa:race`
      (raw WebSocket protocol, rooms, lobby, countdown, race, results, rematch,
      reconnect, rate limits) green.
- [x] Browser multiplayer: lobby (quick race + private room), vehicle/paint
      sync, ready/start, countdown, positions/laps, damage/wreck/respawn,
      results/rematch, leave/back-to-title; works with the Broadcast HUD and
      compact menus on desktop and phone.
- [x] `qa-race-browser` / `qa-race-w22-raw` green against a local worker
      (run through `npm run qa:race`, 102/102; `scripts/qa-race.mjs` untouched).

### 6. Verification & handoff
- [x] `npm run check`, `npm run check:worker`, `npm run build`.
- [x] Serial local QA matrix green on an idle machine (all `scripts/qa-*.mjs`).
- [x] Desktop + phone visual evidence captured outside the repo.
- [x] `docs/STATE.md`, `docs/TASKS.md`, handoff note updated; branch pushed.
- [x] Merge into `main` and deploy — **done 2026-12-29**: release commit
      `2237443` fast-forwarded into `main`, annotated tag `v0.8.0`, Worker
      version `493b9760-e0d6-42d4-b5d4-25ac0ca7e05e` deployed; live record in
      `docs/QA.md` § Release verification — v0.8.0.
