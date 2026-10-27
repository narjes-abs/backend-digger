
#! not polished for presentation yet 
# Backend Digger

Status: **research and exploration**. No product code yet. This folder holds the early notes and the UI
exploration so the real project can be defined from them.

## What the product is (first overview)

A RAG app that imports backend documents and searches them for different purposes.

1. **APIs a feature uses.** Answer "which APIs does this feature call?" from existing docs, or from a
   scraped git repo of that product.
2. **APIs a feature needs.** Given an idea (text or a design image someone drew), propose which APIs
   are needed, which already exist and which are missing.
3. Supporting parts: reports, logs, a view of each pipeline stage, and a developer menu.

More detail will be added later.

## Open questions (to define the project)

- Which sources first: docs sites, OpenAPI files, wikis, git repos?
- Vector store, embedding model and chunking rules (split by heading / endpoint?).
- How designs (images) are read: a vision model, or a text description supplied by the requester?
- Who uses it: only developers, or also product people?
- Auth: password plus SSO?
- Where it runs: hosted, or self-hosted next to the docs?

## What is in this folder

| Path | What it is |
| --- | --- |
| `docs/status.md` | **Start here**: status, decisions, open questions, handoff. |
| `docs/diagrams/model/system.yaml` | The one model of the system; every diagram is built from it. |
| `docs/diagrams/views/` | System map and journey (interactive HTML), PNG views. Rebuild: `./scripts/build_views.sh`. |
| `docs/project-plan.md`, `docs/architecture.md`, `docs/contract.md`, `docs/rag-pipeline.md` | Plan, layers, event contract, pipeline. |
| `design/` | UI prototypes (dashboard, login themes) and the graph-view reference. |
| `backend/`, `frontend/`, `mocks/`, `data/` | Project skeleton. |

## Decisions so far

- Theme: **dark "Data terminal"** is the working choice (long sessions reading logs and reports).
  Not yet confirmed by the owner; the light themes remain as alternatives.
- All demo data is made up. Project name: **Backend Digger**.

## Next steps

1. Write the project definition: goals, users, first release scope.
2. Pick the first data sources and try one import by hand.
3. Decide the theme, then build the remaining screens (search, pipeline, logs, feature requests).
