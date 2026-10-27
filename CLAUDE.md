# Project instructions: Backend Digger

## Diagrams stay in sync without being rebuilt every time

All diagrams are built from one model: `docs/diagrams/model/system.yaml` (views: `./scripts/build_views.sh`).
Rebuilding is costly, so do NOT update the model or diagrams on your own. Instead:

1. **While documenting:** whenever you add or change something in the docs that affects structure (a new feature,
   component, flow, rule, data store, or a change of slice), append one line to `docs/diagrams/model/PENDING.md`
   in the format given there. Do this in the same turn as the doc change.
2. Tell the owner in one line how many items are pending whenever a doc change adds one.

## How work is run

- **Subagents by default.** Run implementation with subagents (pstack `/swarm`): one fresh
  agent per independent task, several at once when tasks do not depend on each other. Work inline only for small,
  quick things or when the owner asks. Give implementation subagents `model: sonnet` unless the task needs deep
  reasoning.
- **Present before implementing.** Before building anything, show the owner a short note and wait for a yes:
  1. what you will use to do it (skills, tools, libraries, agents, models);
  2. how long it takes (wall-clock minutes) and roughly what it costs (agents, tokens);
  3. what changes (files and folders).
  Double-check the tools and the estimate before presenting them.

## UI: reuse from the design system

Before writing any UI, check `docs/ui-preferences.md` and `frontend/src/design-system/README.md`. Reuse the listed component.
If none fits, add it to `frontend/src/design-system/` first (component, catalogue row in its README, block on `/dev/design-system`),
then use it. No page-local copies of tiles, grids, fields, folds, legends, callouts or delete buttons. Colours only from tokens.
