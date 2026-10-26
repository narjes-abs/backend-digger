"""Generate the PDF fixtures (valid, no text, encrypted). Run: uv run python tests/fixtures/ingest/make_pdfs.py"""

from pathlib import Path

from pypdf import PdfReader, PdfWriter

HERE = Path(__file__).parent


def write_pdf(path: Path, pages: list[str]) -> None:
    """Write a minimal PDF by hand; an empty string makes a page with no text."""
    objs: list[bytes] = []
    n_pages = len(pages)
    kids = " ".join(f"{3 + 2 * i} 0 R" for i in range(n_pages))
    objs.append(b"<< /Type /Catalog /Pages 2 0 R >>")
    objs.append(f"<< /Type /Pages /Kids [{kids}] /Count {n_pages} >>".encode())
    font_id = 3 + 2 * n_pages
    for i, text in enumerate(pages):
        content_id = 4 + 2 * i
        objs.append(
            f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents {content_id} 0 R "
            f"/Resources << /Font << /F1 {font_id} 0 R >> >> >>".encode()
        )
        stream = b""
        if text:
            safe = text.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
            lines = safe.split("\n")
            ops = ["BT", "/F1 11 Tf", "14 TL", "50 740 Td"] + [f"({ln}) '" for ln in lines] + ["ET"]
            stream = "\n".join(ops).encode("latin-1", "replace")
        objs.append(b"<< /Length %d >>\nstream\n" % len(stream) + stream + b"\nendstream")
    objs.append(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")
    out = bytearray(b"%PDF-1.4\n")
    offsets = []
    for i, body in enumerate(objs, start=1):
        offsets.append(len(out))
        out += f"{i} 0 obj\n".encode() + body + b"\nendobj\n"
    xref = len(out)
    out += f"xref\n0 {len(objs) + 1}\n0000000000 65535 f \n".encode()
    for off in offsets:
        out += f"{off:010d} 00000 n \n".encode()
    out += f"trailer\n<< /Size {len(objs) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()
    path.write_bytes(bytes(out))


def main() -> None:
    write_pdf(HERE / "sample.pdf", ["Refund policy page one", "Second page about webhooks"])
    write_pdf(HERE / "no_text.pdf", [""])
    writer = PdfWriter(clone_from=PdfReader(str(HERE / "sample.pdf")))
    writer.encrypt("secret-for-tests")
    with open(HERE / "encrypted.pdf", "wb") as fh:
        writer.write(fh)


if __name__ == "__main__":
    main()
