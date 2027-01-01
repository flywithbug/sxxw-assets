"""Read-only checks for the public directory, shared by Pages and GitHub Actions."""

from html.parser import HTMLParser
from pathlib import Path
import subprocess
import sys
from urllib.parse import unquote, urlsplit


ROOT = Path(__file__).resolve().parents[1]
PUBLIC = ROOT / "public"
MAX_BYTES = 25 * 1024 * 1024


class PageLinks(HTMLParser):
    def __init__(self, page):
        super().__init__()
        self.page = page

    def handle_starttag(self, tag, attrs):
        for key, value in attrs:
            if key not in ("src", "href") or not value:
                continue
            url = urlsplit(value)
            if url.scheme or url.netloc or not url.path:
                continue
            base = PUBLIC if url.path.startswith("/") else self.page.parent
            target = (base / unquote(url.path).lstrip("/")).resolve()
            if target.is_dir():
                target = target / "index.html"
            if not target.is_relative_to(PUBLIC) or not target.is_file():
                raise SystemExit(f"{self.page.relative_to(ROOT)}:{self.getpos()[0]} 找不到站内资源 {value}")


def check_public():
    # Cached copies of the old yearbook homepage still request these two files.
    for name in ("index.html", "404.html", "_headers", "yearbook.css", "yearbook.js"):
        path = PUBLIC / name
        if not path.is_file() or not path.stat().st_size:
            raise SystemExit(f"缺少文件或文件为空 public/{name}")
    for path in PUBLIC.rglob("*"):
        if not path.is_file():
            continue
        if path.stat().st_size > MAX_BYTES:
            raise SystemExit(f"超过 Cloudflare Pages 单文件限制 25 MiB {path.relative_to(ROOT)}")
        if path.suffix == ".html":
            links = PageLinks(path)
            links.feed(path.read_text(encoding="utf-8"))
            links.close()


if __name__ == "__main__":
    check_public()
    for script in ("yearbook.mjs", "boundaries.mjs", "resources.mjs",
                   "city-guide.py", "city-districts.py", "map-data.mjs", "app-packs.py", "visit-index.py"):
        runtime = sys.executable if script.endswith(".py") else "node"
        print(f"Checking {script}", flush=True)
        subprocess.run([runtime, f"scripts/{script}", "--check"], cwd=ROOT, check=True)
