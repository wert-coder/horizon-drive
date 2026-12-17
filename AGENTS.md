# Agent guide — Horizon Drive

Browser open-world driving game. Vite + TypeScript strict + three.js r170.
Procedural everything: no external assets, no new dependencies, no runtime
network calls.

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
npm run dev      # play at localhost:5173
npm run check    # tsc --noEmit (must pass before handoff)
npm run build    # production build
npm run deploy   # build + publish to Cloudflare Workers (live site)
./scripts/resume.sh [--check]
```

Live site: https://horizon-drive.wert-coder.workers.dev (Cloudflare Workers
Static Assets, `wrangler.jsonc`, served from `dist/`).

## Hard rules

- Do not edit files outside your ownership (see `docs/SWARM.md`).
- Do not change exported signatures used by `main.ts` without orchestrator
  approval. Add members, don't remove.
- Do not commit secrets, personal data, machine paths or raw logs.
- Do not add npm packages or download assets.
- Keep hot paths allocation-free; reuse scratch vectors.
- World units are meters; Y up; car forward is local +Z.
- Leave the tree compiling and `docs/STATE.md` accurate after each milestone.
- Keep the deploy in sync: after every user-visible change, run
  `npm run deploy` and confirm `node scripts/qa-aaa.mjs
  https://horizon-drive.wert-coder.workers.dev/` passes. Never commit
  `dist/` or `.wrangler/`.

## Definition of done

- Feature visible/audible in game, not just type-correct.
- `npm run check` and `npm run build` pass.
- Handoff note written in `docs/handoffs/`.
- Task board updated.
