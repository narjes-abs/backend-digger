The product logic, pure Python. No web or UI imports. Single entry point: chat(session_id, message) yielding events (see docs/contract.md).

Subfolders: ingest/ (loaders per channel, chunking, embedding), storage/ (generic CRUD over the stores), retrieval/ (hybrid search), tools/, agent/, guards/.
