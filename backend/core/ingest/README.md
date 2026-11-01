Load sources, split into chunks, embed, store. Run once, offline.

## Merge two documents

`POST /ingest/documents/merge` (developer only) keeps one document and drops the other without re-embedding. Chunks of the dropped document with cosine >= 0.97 to a kept chunk are deleted; its other chunks move to the kept document (new id `<keep>:<n>`, metadata follows). `dry_run` (default) returns the counts; a real call must send them back as `expected`. Refused (409) while either file is being indexed. Originals on disk stay; a crash leaves the dropped document listed, and running the merge again finishes it.

`POST /ingest/flags/release` and `POST /ingest/flags/delete` (developer only, body `{file, chunk_index}`) act on one flagged chunk (`core/ingest/flags.py`). Release re-chunks the kept original, embeds the chunk with that index, adds it to the vector and keyword indexes, raises the document's chunk count and clears the flag; it answers 409 when the file no longer has that chunk (re-index it) and 422 when no original is kept. Delete only clears the flag; the chunk was never indexed. Both are refused (409) while the file is being indexed.
