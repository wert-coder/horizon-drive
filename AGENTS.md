# Agent guide — Horizon Drive

Browser open-world driving game. Vite + TypeScript strict + three.js r170.
Procedural everything: no external assets, no new dependencies. Single-player
makes no runtime network calls; the only exception is the same-origin `/ws`
multiplayer WebSocket (plus Worker-internal Durable Object routing and
`/api/health`). No third-party runtime hosts, analytics or remote assets.

## Read order

1. `docs/PLAN.md` — vision, scope, quality bar
2. `docs/ARCHITECTURE.md` — modules, frame order, conventions
3. `docs/STATE.md` — current phase, in-flight work, next actions
4. `docs/TASKS.md` — task board (claim with `[>]`)
5. `docs/SWARM.md` — ownership + rules
6. `src/core/types.ts` — frozen contracts
7. `src/main.ts` — wiring you must keep working

## Commands

```sh
npm install
npm run dev          # play at localhost:5173 (proxies /ws + /api to :8787)
npm run check        # tsc --noEmit (must pass before handoff)
npm run check:worker # worker + shared protocol strict typecheck
npm run build        # production build
npm run qa:race      # local Worker/DO raw WebSocket QA (build first; W20+)
npm run deploy       # build + check:worker + publish to Cloudflare Workers
./scripts/resume.sh [--check]
```

For local multiplayer Worker routes, run `npx --yes wrangler@4 dev --local
--port 8787` alongside `npm run dev` (or run `npm run qa:race`, which starts
`wrangler dev --local` itself). Wrangler stays an npx dev/deploy tool, never
an npm dependency. `.wrangler/` and `.dev.vars` are gitignored and never
committed.

Live site: https://horizon-drive.wert-coder.workers.dev (Cloudflare Worker +
Static Assets + Durable Object room bindings, `wrangler.jsonc`, assets from
`dist/`). Production is kept in sync with `main` at the latest verified
deploy (v0.9.0); after every user-visible change run `npm run deploy` and
confirm `qa:aaa` live. Never commit `dist/` or `.wrangler/`.

## Hard rules

- Do not edit files outside your ownership (see `docs/SWARM.md`).
- Do not change exported signatures used by `main.ts` without orchestrator
  approval. Add members, don't remove.
- Do not commit secrets, personal data, machine paths or raw logs.
- Do not add npm packages or download assets.
- Runtime network calls are limited to same-origin multiplayer `/ws`
  (WebSocket protocol) and `/api/health`; Worker code may call its own
  Durable Object bindings. Never call third-party hosts or load remote assets.
- Keep hot paths allocation-free; reuse scratch vectors.
- World units are meters; Y up; car forward is local +Z.
- Leave the tree compiling and `docs/STATE.md` accurate after each milestone.
- Keep the deploy in sync: after every user-visible change, run
  `npm run deploy` and confirm `node scripts/qa-aaa.mjs
  https://horizon-drive.wert-coder.workers.dev/` passes. Never commit
  `dist/` or `.wrangler/`.

## Definition of done

- Feature visible/audible in game, not just type-correct (backend waves such
  as W20 prove their contract through `qa:race` until UI wiring lands).
- `npm run check`, `npm run check:worker` (from W20) and `npm run build` pass.
- Relevant QA + full serial local QA matrix green on an idle machine.
- Handoff note written in `docs/handoffs/`.
- Task board and `docs/STATE.md` updated.
