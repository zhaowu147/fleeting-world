"""Files shared by the static preview and the local collection builder."""
import json
import zipfile
from pathlib import Path

RUNTIME_FILES = (
    "index.html",
    "styles.css",
    "scene.js",
    "showroom.js",
    "runway-film.js",
    "vendor/three.module.js",
    "vendor/three.core.js",
)


def load(path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def resolve_local(root, relative):
    root = Path(root).resolve()
    path = (root / relative).resolve()
    if not path.is_relative_to(root):
        raise ValueError(f"素材路径超出目录：{relative}")
    return path


def export_site(site, destination):
    """Archive the finished staging directory, preserving its relative asset URLs."""
    site = Path(site)
    with zipfile.ZipFile(destination, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=3) as archive:
        for file in sorted(site.rglob("*")):
            if file.is_file():
                archive.write(file, file.relative_to(site))
