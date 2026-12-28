# Broadcast Relaunch — Realism, Map, Endings & Multiplayer Plan

Status: active (branch `feat/broadcast-relaunch`). Base: the Browser GP Broadcast
overlay imported from the external zip, merged onto the repository's W20–W23
work (worker, multiplayer, QA, save rules). `main` is untouched until approval.

## Goal

Keep the Broadcast UI direction (F1-style timing strip, centre-bottom telemetry
dash, draggable/heading-up map, compact title/pause/garage/settings) and make
the underlying game hold up to it: real driving, real crashes, real endings,
a full real map, and working multiplayer — no placeholder values, no fake
landmarks, no dead-end flows.

## Pillars

### 1. Base integration (Broadcast UI on the repo)
- [ ] Remove third-party font requests (Google Fonts) — self-contained system
      font stacks; no runtime calls outside same-origin `/ws` + `/api/health`.
- [ ] Merge `fix/w23-qa-01-02` (worker alarm loop, menu focus) into the branch.
- [ ] Keep all repository-only systems: worker, wrangler, scripts, docs, saves.
- [ ] Phone layout: compact title fits all modes above the fold (portrait +
      landscape), minimap never overlaps race HUD or touch controls, touch
      controls hit-test clean on short landscape.
- [ ] Renderer budgets: program/texture/draw-call counts back inside the
      existing QA limits (`qa-garage`, `qa-circuit`) without lowering thresholds.
- [ ] Every QA regression from the import fixed in code (handling stability,
      POV look-in/FOV, road height/lane invariants, blocking props, guardrails,
      boundary data, endless bridge).

### 2. Full real map
- [x] Shared high-resolution cartographic basemap for minimap + full map
      (not a 640 px thumbnail): real Amalfi Coast geography, coastline,
      bathymetry, hillshade, land cover, urban footprints, roads, tunnels,
      bridges, railways/trails.
- [x] Full-screen interactive map (`M`): pan, zoom, reset, player centring,
      click/keyboard selection, GPS routing with distance/ETA, fast travel,
      legend, scale bar, north arrow, live coordinates.
- [x] Real place names and road numbers (Positano, Praiano, Amalfi, Atrani,
      Ravello, Scala, Minori, Maiori, Cetara, Vietri sul Mare, Furore,
      Conca dei Marini, Tramonti, Agerola, Monti Lattari, SS163, SS366, SP1,
      SP2, SP7, SP208) instead of invented arcade labels such as
      "Red-Rock Canyon" / "Eagle's Ridge Rally".
- [x] World labels/landmarks/stunt names aligned to the real geography in
      the map and HUD so map, minimap, telemetry and world agree.

### 3. Driving realism & crash logic
- [ ] Handling: stable high-speed steering (tap = clean correction, no slide),
      progressive breakaway, controllable handbrake drift, trail-braking
      rotation; qa-handling green.
- [ ] Crashes: speed/mass/direction/collider-based damage, contact-point torque,
      realistic restitution/friction per collider, traffic momentum exchange,
      guardrail scraping, impact audio/visual feedback, no double hits.
- [ ] Zone damage actually matters: front/engine damage reduces power and
      boosts heat, side damage pulls steering/brakes, rear damage affects
      traction; critical stage = leak + speed cap + fire risk.
- [ ] Wreck sequence and Game Over: engine cut, hazard lights, smoke/fire,
      Game Over summary (cause, speed, distance, run mode), restart/title,
      wrecked car never saved.
- [ ] World collisions complete: Amalfi structures, bridge parapets, tunnel
      walls, stunt ramps/barriers and village props all solid; zero props or
      colliders blocking drivable lanes.

### 4. Game endings & all game logic
- [ ] Audit every run type end-to-end: Free Roam, Endless Highway, Horizon
      Sprint (gates/time), Time Trial (3 laps, results, restart), Multiplayer
      race (finish, DNF/leave, results, rematch, lobby).
- [ ] Timeout/DNF, wreck, pause→quit and resume→continue paths are consistent;
      no dead-end overlays or lost saves.
- [ ] Sprint/endless/race results readable on desktop and phone.
- [ ] Map fast-travel obeys the active mode (not usable to cheat a timed run).

### 5. Multiplayer working
- [ ] Local Worker/DO: `npm run test:worker`, `npm run check:worker`, `qa:race`
      (raw WebSocket protocol, rooms, lobby, countdown, race, results, rematch,
      reconnect, rate limits) green.
- [ ] Browser multiplayer: lobby (quick race + private room), vehicle/paint
      sync, ready/start, countdown, positions/laps, damage/wreck/respawn,
      results/rematch, leave/back-to-title; works with the Broadcast HUD and
      compact menus on desktop and phone.
- [ ] `qa-race-browser` / `qa-race-w22-raw` green against a local worker.

### 6. Verification & handoff
- [ ] `npm run check`, `npm run check:worker`, `npm run build`.
- [ ] Serial local QA matrix green on an idle machine (all `scripts/qa-*.mjs`).
- [ ] Desktop + phone visual evidence captured outside the repo.
- [ ] `docs/STATE.md`, `docs/TASKS.md`, handoff note updated; branch pushed;
      merge/deploy only after explicit user approval.
