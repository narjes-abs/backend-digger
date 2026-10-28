"""Text that leaves the process (logs, run exports, error records) must not carry this machine's folders."""

import re
from pathlib import Path

from core.config import REPO_DIR

_HOME_RE = re.compile(r"/(?:Users|home)/[^/\s\"']+")


def scrub(text: str) -> str:
    """Replace the repo folder with `<repo>` and home-folder paths (this machine's and any other) with `~`."""
    text = text.replace(str(REPO_DIR), "<repo>")
    home = str(Path.home())
    if home and home != "/":
        text = text.replace(home, "~")
    return _HOME_RE.sub("~", text)
