"""Prepare the showroom media for a local collection of paired garments and films."""
import json
import shutil
from pathlib import Path

from site_files import load, resolve_local


def register_sample(root, rows, digest):
    """Reuse curated loops only when both the product image and original video match."""
    index = root / "tools/sample-showroom.json"
    if not index.is_file():
        return {}
    sample = load(index)
    originals = sample["looks"]
    stride = resolve_local(root, sample["stride"])
    by_pair = {(look["pieceSha256"], look["videoSha256"]): look for look in originals}
    for row in rows:
        look = by_pair.get((digest(row["piece"]), digest(row["video"])))
        if look is None:
            continue
        packed = resolve_local(stride.parent.parent, look["film"])
        if packed.is_file():
            row["packed"] = packed
            row.setdefault("fogHex", look["fogHex"])

    # Keep the exact original poster and atlas when all eight tiles are in order.
    tiles = [row["packed"].name for row in rows if "packed" in row]
    if len(tiles) != len(rows) or tiles != [look["film"] for look in originals] or not stride.is_file():
        return {}
    layout = load(stride)
    files = {"poster.webp": resolve_local(root, sample["poster"]), "stride/index.json": stride}
    names = [variant["file"] for variant in layout["variants"].values()]
    pages = (layout["frames"] + layout["pageFrames"] - 1) // layout["pageFrames"]
    names.extend(f"page-{i}.webp" for i in range(pages))
    for name in names:
        files["stride/" + name] = resolve_local(stride.parent, name)
    return files if all(path.is_file() for path in files.values()) else {}


def build_release(reference, rows, output, cache, sample_files=None):
    """Write a collection into the caller's empty staging directory."""
    if not sample_files:
        from prepare_collection import prepare_collection
        return prepare_collection(reference, rows, output, cache, progress=print)

    output = Path(output)
    (output / "pieces").mkdir(parents=True)
    for relative, source in sample_files.items():
        destination = output / relative
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, destination)
    looks = []
    for row in rows:
        piece = f'pieces/{row["id"]}.webp'
        shutil.copyfile(row["piece"], output / piece)
        looks.append({"id": row["id"], "name": row["name"], "piece": piece,
                      "film": row["packed"].name, "fogHex": row["fogHex"]})
    manifest = output / "showroom.json"
    manifest.write_text(json.dumps({"poster": "poster.webp", "stride": "stride/index.json", "looks": looks},
                                   ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print("已复用八款样板的原始走台图集")
    return manifest
