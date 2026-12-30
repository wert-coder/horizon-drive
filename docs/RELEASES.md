# Release management — Horizon Drive

This file is the single reference for **how versions are named, tracked,
verified and shipped**. Every release follows it; the plan
(`docs/plans/multiplayer-v2.md` §1/§14/§17) and `CHANGELOG.md` are kept in
sync with it.

## Version train (decided 2026-12-26)

The original two-release split (v0.6.0 single-player mega-release / v0.7.0
multiplayer) was re-cut into three independently verifiable checkpoints so
W18 road/streaming work ships without waiting on the circuit or backend.

| Version | Waves | Theme | Highlights | Status |
|---|---|---|---|---|
| **v0.6.0** | W12–W18 + W18b–W18f | Single-player foundation + release polish | Shared contracts, 4 vehicles + caps + garage, damage 2.0 + wear + Game Over, driver-eye POV with LHD cockpit, lane discipline, solidity/borders, roads/junctions/median/guardrails, budgeted endless streaming, plane-crossing sprint gates, profile-driven minimap; damage pace `k=0.29`, mode-aware restart, title/settings/HUD UX polish; W18e/W18f `qa:lanes` harness fixes | **Released** 2026-12-26 — tag `v0.6.0` (`94e68f2`), `main` + production synced, live QA green (Worker `94de786c-e64c-42db-965b-3dbc97574568`, bundle `assets/index-B8rQEWnG.js` + `assets/index-CMdAqdHp.css`) |
| **v0.7.0** | W19, W19b | Horizon Ring circuit, Time Trial & performance | Closed `Horizon Ring` circuit world, solo Time Trial (countdown, laps/sectors, best lap, game over/restart/exit), race HUD/circuit map, garage live 3D vehicle preview on every vehicle/paint change (title + pause), rendering/performance pass with frame-time budgets | **Released** 2026-12-26 — tag `v0.7.0` (`8c94f03`), `main` + production synced, live QA green (Worker `bad093f9-7be2-4b6c-ab30-0605dbb51325`, bundle `assets/index-BsVTjM0d.js` + `assets/index-mhEZ1Ohd.css`) |
| **v0.8.0** | W20–W23 + Broadcast Relaunch | Live multiplayer race + Broadcast relaunch | Same-origin Worker + Durable Object rooms, quick + private code rooms (2–8 players), lobby/ready/laps, netcode, server-authoritative race rules/damage/respawn, results/rematch/reconnect; Broadcast UI (HORIZON DRIVE branding, system fonts), real Amalfi Coast map with shared 2048² relief + full-screen map, per-zone crash damage, Sprint finish-state fix, phone layout/results polish | **Released** 2026-12-29 — release `release: v0.8.0`, merged to `main` + annotated tag `v0.8.0`, deployed; Worker `493b9760-e0d6-42d4-b5d4-25ac0ca7e05e`, bundles `assets/index-BzJIOYiE.js` + `assets/index-D-nGPj0x.css`; live QA 13/17 green (3 GLB-load timeouts on slow link; local 17/17 green) — details in `docs/QA.md` § Release verification — v0.8.0 |
| **v0.9.0** | V09-01…V09-07 + CS-01…CS-09 (+ v0.9 fixes) | Multiplayer tracks, car-car collisions & lobby UI + fatal crash slow-motion cue | Redesigned Horizon Ring (2,738.08 m), shared track catalogue + canonical Endless path, Endless Highway 3/5 km multiplayer sprint with sprint HUD, protocol v1 track/distance config with host-only Worker coercion, physical remote-car colliders + `reportCarHit` symmetric damage, redesigned setup/lobby UI (quick race, room-code join card, track/distance/laps controls); 4.2 s slow-motion **GAME OVER** cue before the Game Over menu (`.hd-wasted`, internal `wasted` ids, wreck camera, layered crash + cue audio, frozen summary), crash logic/audio rework; updated later-milestone plan | **Released** 2026-12-30 — release `release: v0.9.0` (`8218176`), merged to `main` + annotated tag `v0.9.0`, deployed; Worker `370035b6-9c08-467e-8706-f7fbd1794790`, bundles `assets/index-B5TuMcKz.js` + `assets/index-Cf9uQLX4.css`; local 17/17 suite matrix green, live QA green — details in `docs/QA.md` § Release verification — v0.9.0 |

**Included in v0.9.0** `feat/crash-slowmo-wasted` (from `main` `98f0e75`):
fatal crash slow-motion **GAME OVER** cue before the Game Over menu plus
crash audio/logic improvements (`docs/plans/crash-slowmo-wasted.md`,
`docs/handoffs/crash-slowmo-wasted.md`). Merged to `main` at `c5f929e`
(`b09f569` feature + `c5f929e` GAME OVER title follow-up), shipped in the
v0.9.0 release (bundle `assets/index-B5TuMcKz.js` + `assets/index-Cf9uQLX4.css`).

`package.json` `version` always equals the **latest released tag** (`0.9.0`
= tag `v0.9.0` on the `release: v0.9.0` commit `8218176`; v0.8.0: release
`release: v0.8.0` merged to `main` and tagged `v0.8.0`, commit `2237443`;
v0.7.0: release commit `8c94f03`; v0.6.0: release prep `8a052d5`, tag
`v0.6.0` on the README/link-copy release commit `94e68f2`). It is bumped
once in the release-prep commit, never during feature waves, and the tag
matches the merged release commit.

## Semantic versioning policy

- **0.MINOR.0** — a user-visible feature milestone / release wave bundle
  (e.g. v0.6.0 single-player foundation, v0.7.0 circuit + performance,
  v0.8.0 multiplayer).
- **0.x.PATCH** — targeted fixes or tuning shipped after a minor release.
- Pre-1.0: breaking changes to saves/settings must ship a validated migration
  in `src/save/save.ts` and be noted in `CHANGELOG.md`.
- `localStorage` key versions (`horizon-drive.save.v2`,
  `horizon-drive.sprint.v1`, `horizon-drive.circuit.v1`, …) change only when
  the stored format changes, independent of the app version.

## What every version must update

Each version ships **as one coherent release-prep commit** on its feature
branch (after all wave commits), containing:

1. `package.json` `version` bumped to the release version.
2. `CHANGELOG.md` — `## [Unreleased]` section renamed to `## [X.Y.Z] - YYYY-MM-DD`
   (Keep a Changelog: Added / Changed / Fixed / Removed / Security; entries
   grouped by wave, user-facing language, no raw paths/captures/PII).
3. `docs/STATE.md` — active phase, release commit/tag, live Worker version +
   bundle filenames, QA result summary, pointers to handoffs.
4. `docs/QA.md` — new verification section with local + live check counts and
   what was tested.
5. `docs/TASKS.md` — wave/task checkboxes updated (`[x]` for completed waves).
6. `docs/handoffs/W<last>.md` (per wave) and a release handoff
   `docs/handoffs/vX.Y.Z.md` summarising scope, commits, checks and known
   issues.
7. `docs/ARCHITECTURE.md` — module/contract changes, if any.
8. `docs/plans/multiplayer-v2.md` — only if scope/sequencing changes.

Feature-wave commits update STATE/TASKS/QA/handoff as they land; the
release-prep commit closes the version.

## Release checklist (best practice, in order)

### 1. Prepare (feature branch)

- [ ] All waves for the version are merged into the feature branch; working
      tree clean; `npm run check` and `npm run build` green.
- [ ] New/changed QA scripts exist and run in the full local matrix.

### 2. Verify locally

- [ ] Build fresh `dist/`; serve on a local preview port.
- [ ] Run the **full** QA matrix (all `qa:*` scripts) and record exact
      pass/fail counts. Perf-sensitive runs (`qa:endless`, `qa:solid`,
      `qa:pov`, `qa:visual`) run serially on an idle machine.
- [ ] Manual/visual spot check of new UI/screens (desktop + phone viewport).
- [ ] No console errors or warnings in any QA run.

### 3. Release prep commit

- [ ] Bump `package.json` version; finalize `CHANGELOG.md` with release date.
- [ ] Update `STATE.md`, `QA.md`, `TASKS.md`, release handoff, `ARCHITECTURE.md`.
- [ ] Commit as `release: vX.Y.Z` on the feature branch; push the feature
      branch only.
- [ ] Pre-commit hygiene grep over the staged tree (pattern in `AGENTS.md`):
      no absolute user-home or machine temp paths, MAC addresses, link-local
      IPv6 addresses, process/build numbers, tokens/cookies, raw logs or
      captures.
- [ ] Re-run `npm run check` + full local QA on the release-prep commit.

### 4. Approval and landing (never before explicit approval)

- [ ] User explicitly approves landing.
- [ ] Merge feature branch into `main` (no fast-forward surprises: verify
      `main` was untouched at the previous release tag).
- [ ] Annotated tag `vX.Y.Z` on the merge/release commit with a short summary
      matching `CHANGELOG.md`; push `main` and the tag.
- [ ] Verify `main` is clean and synced.

### 5. Deploy and live verification

- [ ] `npm run deploy` from the release commit (builds + publishes Worker
      assets).
- [ ] Record Worker version and asset bundle names from the deploy output.
- [ ] Run the **live** QA matrix against
      `https://horizon-drive.wert-coder.workers.dev/` (at minimum: smoke,
      AAA, endless, lanes, solid, sprint, damage, garage, mobile, preview,
      pov, and the version's new script such as `qa:roads` or `qa:circuit`;
      also `/models/*.glb` + asset HTTP checks via the QA scripts).
- [ ] Verify no console errors/warnings live; record counts in `STATE.md`
      and `QA.md`.
- [ ] Post-release docs commit (if any live-only numbers/bundle names need
      recording) on the feature branch merged to `main` without a version
      bump; push.

### 6. Aftercare

- [ ] Update plan status/risk table.
- [ ] Start the next version only from the updated `main`; keep `main`
      stable between releases (hotfixes via patch branch → patch tag).

## Evidence and records

- Local QA result: commit SHA + script + pass/fail counts in `QA.md` and the
  wave handoff.
- Live verification: Worker version UUID, asset hashes, URL, pass/fail
  counts.
- Never commit raw logs, screenshots with device UI, network captures or
  machine-specific paths (see `AGENTS.md`).
