"""CLI: uv run python -m core.ingest <paths...> [--root DIR] [--name NAME] [--fake-embeddings] [--force] [--json]"""

import argparse
import sys

from core.contracts.ingest_events import IngestDone, IngestError, IngestProgress


def _line(event) -> str:
    d = event.data
    if isinstance(d, IngestProgress):
        extra = f" {d.done}/{d.total}" if d.total else ""
        msg = f" - {d.message}" if d.message else ""
        return f"{d.file}: {d.stage} {d.status}{extra}{msg}"
    if isinstance(d, IngestError):
        return f"ERROR {d.file}: {d.code}: {d.message}"
    assert isinstance(d, IngestDone)
    return f"done: files={d.files} chunks={d.chunks} failed={d.failed}"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m core.ingest", description="Index files into the vector store.")
    parser.add_argument("paths", nargs="+", help="files or folders")
    parser.add_argument("--root", help="folder that source names are relative to")
    parser.add_argument("--name", default="Uploaded files", help="run name")
    parser.add_argument("--fake-embeddings", action="store_true",
                        help="offline deterministic vectors, stored apart from real ones (collection chunks_fake)")
    parser.add_argument("--force", action="store_true", help="re-index files even when they are unchanged")
    parser.add_argument("--json", action="store_true", help="print events as JSON lines")
    args = parser.parse_args(argv)

    from core.ingest.pipeline import run_ingest

    kwargs = {}
    try:
        if args.fake_embeddings:
            from langchain_core.embeddings import DeterministicFakeEmbedding

            from core.config import get_settings
            from core.storage import (
                ChromaVectorStore,
                SQLiteKeywordStore,
                SQLiteRecordStore,
            )

            settings = get_settings()
            emb = DeterministicFakeEmbedding(size=256)
            kwargs = {
                "embeddings": emb,
                "vector_store": ChromaVectorStore(emb, collection_name="chunks_fake"),
                # separate records, so a fake run never makes a real run skip files as "unchanged"
                "record_store": SQLiteRecordStore(settings.db_dir / "records_fake.sqlite"),
                "keyword_store": SQLiteKeywordStore(settings.db_dir / "keywords_fake.sqlite"),
            }
        failed = 0
        for event in run_ingest(args.paths, root=args.root, name=args.name, force=args.force, **kwargs):
            print(event.model_dump_json() if args.json else _line(event), flush=True)
            if event.type == "ingest_done":
                failed = event.data.failed
    except Exception as exc:  # noqa: BLE001  e.g. missing API key
        print(f"error: {exc}", file=sys.stderr)
        return 2
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
