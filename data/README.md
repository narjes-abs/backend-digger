Knowledge-base inputs and runtime data. Large files stay out of version control.

- `raw/sample/` = made-up sample documents used as ingest inputs (checked in).
- `raw/<run_id>/<name>` = the original of every successfully ingested file, one folder per run (written by the
  ingest pipeline, git-ignored). `<name>` is the file's path relative to the ingest root with "/" turned into "__".
- `failed/<run_id>/<name>/` = failed and flagged files with `error.json` / `flagged.json` (git-ignored).
- `mock/<YYYYmmdd-HHMMSS>/` = a generated mock corpus with `EXPECTED.txt` and `manifest.json` (Feed mock, git-ignored).
- `processed/` = not used. Chunks live in the databases, not as files.
- `db/` = database files owned by the storage layer; `logs/` = one log file per area (both git-ignored).
