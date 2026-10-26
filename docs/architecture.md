# Architecture and working rules

## Layers

```
frontend (React + TypeScript)  --JSON events-->  backend/api (FastAPI, thin)  -->  backend/core (pure Python)
        |                                                                               |
        +-- api client: mock OR real (one switch)                              ingest / retrieval / tools / agent / guards
                |
              mocks/ (sample data, same shapes as docs/contract.md)
```

- `backend/core` knows nothing about the web or any UI. Its one entry point is `chat(session_id, message)`, which
  yields the events in `docs/contract.md`.
- `backend/api` only turns those events into a streaming HTTP response. No logic.
- `frontend` only consumes events. It never imports anything from the backend.
- `mocks/` holds sample data. The backend core never imports it. Tests and the demo UI do.

## Rules (reusability and decoupling)

1. **One contract.** If the UI or the core needs something new, change `docs/contract.md` first, then both sides.
2. **Mock data is separate.** All sample data lives in `mocks/`, in contract shapes. No fake data inside components
   or core code.
3. **One switch.** `frontend/src/api` exports one client; an environment variable chooses mock or real. Components
   never check which.
4. **Small pieces.** UI components take plain props and render them; no data fetching inside components.
   Features (screens) compose components and read from the api client.
5. **Tools are plugins.** One file per tool in `backend/core/tools/`: schema, pure function, test. Adding a tool
   means adding a file and one line to a registry.
6. **Config from the environment.** No keys in code; an `.env.example` lists the names, never the values.
7. **Tests next to behaviour.** Each stage's acceptance test is written first and lives in `backend/tests/`.
8. **Storage is its own layer.** `backend/core/storage/` offers generic CRUD (create, read, update, delete, query,
   batch) that knows nothing about its callers; database files live in `data/db/`. Safe for parallel use. See
   `rag-pipeline.md`.
9. **Polish later.** First make it work, then make it good. Styling comes from `design/` prototypes after the
   behaviour is right.

## Naming

- Python: `snake_case`, one responsibility per module.
- React: `PascalCase` components, one component per file, hooks start with `use`.
- Events and fields: exactly as in `docs/contract.md`.
