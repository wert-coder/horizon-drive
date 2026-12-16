# Handoffs

Each swarm agent writes one file here when its work is done or interrupted:

`docs/handoffs/<agent>.md` — world-core, world-dressing, vehicle, ui, systems.

Template:

```md
# Handoff — <agent>
Status: done | partial (what remains)
## Built
## Public API / signatures kept
## Key constants (tuning knobs)
## Known issues / risks
## Suggested next steps
```
