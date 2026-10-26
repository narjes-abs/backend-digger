"""Minimal PDF writer (text only, Helvetica, no dependencies) and a corrupter for the bad-xref defect."""

import re
import textwrap

LINES_PER_PAGE = 48
WRAP = 92


def _esc(line: str) -> bytes:
    raw = line.encode("latin-1", "replace")
    return raw.replace(b"\\", b"\\\\").replace(b"(", b"\\(").replace(b")", b"\\)")


def make_pdf(text: str) -> bytes:
    """A valid PDF with a text layer: the text wrapped at ~92 characters, 48 lines per page."""
    lines: list[str] = []
    for para in text.replace("\r", "").split("\n"):
        lines.extend(textwrap.wrap(para.expandtabs(4), WRAP, replace_whitespace=False) or [""])
    pages = [lines[i:i + LINES_PER_PAGE] for i in range(0, len(lines), LINES_PER_PAGE)] or [[""]]
    objs: list[bytes] = [b"", b"", b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"]  # 1 catalog, 2 pages, 3 font
    kids: list[int] = []
    for page in pages:
        stream = b"BT /F1 10 Tf 12 TL 50 800 Td\n" + b"".join(b"(" + _esc(ln) + b") Tj T*\n" for ln in page) + b"ET"
        objs.append(b"<< /Length " + str(len(stream)).encode() + b" >>\nstream\n" + stream + b"\nendstream")
        content_no = len(objs)
        objs.append(
            b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents "
            + str(content_no).encode() + b" 0 R >>")
        kids.append(len(objs))
    objs[0] = b"<< /Type /Catalog /Pages 2 0 R >>"
    objs[1] = b"<< /Type /Pages /Kids [" + b" ".join(f"{k} 0 R".encode() for k in kids) + b"] /Count " + str(len(kids)).encode() + b" >>"
    out = bytearray(b"%PDF-1.4\n")
    offsets = []
    for i, body in enumerate(objs, start=1):
        offsets.append(len(out))
        out += f"{i} 0 obj\n".encode() + body + b"\nendobj\n"
    xref_at = len(out)
    out += f"xref\n0 {len(objs) + 1}\n".encode() + b"0000000000 65535 f \n"
    for off in offsets:
        out += f"{off:010d} 00000 n \n".encode()
    out += f"trailer\n<< /Size {len(objs) + 1} /Root 1 0 R >>\nstartxref\n{xref_at}\n%%EOF\n".encode()
    return bytes(out)


def corrupt_pdf(data: bytes) -> bytes:
    """Break the cross-reference table: wrong startxref offset, mangled xref keyword, shifted object offsets."""
    data = re.sub(rb"startxref\n\d+", b"startxref\n999999", data)
    data = data.replace(b"\nxref\n", b"\nxrfe\n")
    return re.sub(rb"(\d{10}) 00000 n", lambda m: f"{int(m.group(1)) + 37:010d} 00000 n".encode(), data)
