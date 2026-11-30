"""Repack existing 52-frame RGB/matte loops. The original eight are the default."""

import argparse
import json
import shutil
import tempfile
from pathlib import Path

from media_files import ffmpeg_binary
from runway_atlas import FILM, LOOKS, pack


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, default=FILM)
    parser.add_argument("--output", type=Path, default=FILM / "stride")
    parser.add_argument("--looks", nargs="+", default=LOOKS, metavar="FILE")
    parser.add_argument(
        "--soles",
        type=Path,
        help="Optional JSON array of normalized [x,y] for each of the 52 frames",
    )
    parser.add_argument("--ffmpeg", default=shutil.which("ffmpeg"))
    args = parser.parse_args()
    files = [args.source / name for name in args.looks]
    soles = json.loads(args.soles.read_text()) if args.soles else None
    args.output.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=args.output.parent) as temp:
        staging = Path(temp)
        pack(ffmpeg_binary(args.ffmpeg), files, args.looks, staging, soles)
        for path in sorted(staging.iterdir(), key=lambda p: p.name == "index.json"):
            path.replace(args.output / path.name)


if __name__ == "__main__":
    main()
