"""Encode synchronized RGB/matte films into a shared clock for runway-film.js.

Requires Python, Pillow, OpenCV, NumPy and FFmpeg. Run from any directory:
    python tools/pack-runway.py --ffmpeg /path/to/ffmpeg
"""

import hashlib
import json
import math
import subprocess
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

FILM = Path(__file__).resolve().parents[1] / "assets/runway/film"
LOOKS = ["walk.mp4", *(f"look-{i:02}.mp4" for i in range(2, 9))]
FRAMES = 52
PAGE_FRAMES = 7
PAGE_TILE = (156, 312)
SIZES = {"mobile": (288, 576), "desktop": (384, 768)}


def make_encoder(ffmpeg, path, tile, layout):
    width, height = tile
    atlas_width = width * layout["columns"]
    atlas_height = height * layout["colorRows"] + height // 2 * layout["matteRows"]
    return subprocess.Popen(
        [
            ffmpeg,
            "-v",
            "error",
            "-y",
            "-f",
            "rawvideo",
            "-pixel_format",
            "bgr24",
            "-video_size",
            f"{atlas_width}x{atlas_height}",
            "-framerate",
            "520/9",
            "-i",
            "pipe:0",
            "-an",
            "-c:v",
            "libx264",
            "-threads",
            "3",
            "-crf",
            "16",
            "-preset",
            "fast",
            "-pix_fmt",
            "yuv420p",
            "-vf",
            "scale=in_range=full:out_range=limited:out_color_matrix=bt709",
            "-color_range",
            "tv",
            "-colorspace",
            "bt709",
            "-color_primaries",
            "bt709",
            "-color_trc",
            "bt709",
            "-g",
            "13",
            "-keyint_min",
            "13",
            "-sc_threshold",
            "0",
            "-bf",
            "0",
            "-movflags",
            "+empty_moov+default_base_moof+frag_every_frame",
            str(path),
        ],
        stdin=subprocess.PIPE,
    )


def index_fragments(path):
    data = path.read_bytes()
    i = data.index(b"avcC")
    config = data[i + 4 : i - 4 + int.from_bytes(data[i - 4 : i], "big")]
    offsets = []
    keyframes = []
    pos = 0
    while pos + 8 <= len(data):
        size = int.from_bytes(data[pos : pos + 4], "big")
        if size < 8:
            raise ValueError("Malformed MP4 box")
        if data[pos + 4 : pos + 8] == b"mdat":
            start, end = pos + 8, pos + size
            offset = start
            while offset < end:
                length = int.from_bytes(data[offset : offset + 4], "big")
                if length < 1 or offset + 4 + length > end:
                    raise ValueError("Malformed H.264 sample")
                if data[offset + 4] & 31 == 5:
                    keyframes.append(len(offsets))
                offset += 4 + length
            offsets.append([start, end])
        pos += size
    if len(offsets) != FRAMES or keyframes != [0, 13, 26, 39]:
        raise ValueError(
            f"Unexpected encoded timeline: {len(offsets)} frames, IDRs {keyframes}"
        )
    return {
        "file": path.name,
        "codec": "avc1." + config[1:4].hex(),
        "description": list(config),
        "samples": offsets,
        "keyframes": keyframes,
    }


def write_page(path, pixels):
    Image.fromarray(cv2.cvtColor(pixels, cv2.COLOR_BGRA2RGBA)).save(
        path, "WEBP", quality=88, method=3, alpha_quality=95
    )


def pack(ffmpeg, files, keys, dest, soles=None):
    if not files or len(files) != len(keys) or len(set(keys)) != len(keys):
        raise ValueError("Each runway look needs a unique key and one film")
    # Above eight looks, balance the atlas dimensions for mobile GPU limits.
    columns = (
        min(4, len(files)) if len(files) <= 8 else math.ceil(math.sqrt(2 * len(files)))
    )
    color_rows = math.ceil(len(files) / columns)
    matte_rows = math.ceil(len(files) / (columns * 2))
    layout = {"columns": columns, "colorRows": color_rows, "matteRows": matte_rows}
    sizes = {}
    for key, (w, h) in SIZES.items():
        # Keep common collections full resolution and the largest supported
        # atlases within a 4096px mobile texture. Even half-tiles must align.
        factor = min(
            1.0, 4096 / (columns * w), 4096 / ((color_rows + matte_rows / 2) * h)
        )
        width = max(8, int(w * factor) // 8 * 8)
        sizes[key] = width, width * 2
    readers = [
        cv2.VideoCapture(str(path), cv2.CAP_FFMPEG, [cv2.CAP_PROP_N_THREADS, 1])
        for path in files
    ]
    if any(int(r.get(cv2.CAP_PROP_FRAME_COUNT)) != FRAMES for r in readers):
        raise ValueError("Every source film must contain exactly 52 registered frames")
    cv2.setNumThreads(2)
    encoders = {
        key: make_encoder(ffmpeg, dest / (key + ".mp4"), tile, layout)
        for key, tile in sizes.items()
    }
    page_columns = min(len(files), 16)
    page_rows = math.ceil(len(files) / page_columns)
    # A browser without hardware decoding preloads all pages. For very large
    # collections taper the fallback tile size to avoid proportional memory use.
    page_width = max(
        48, int(PAGE_TILE[0] * min(1.0, math.sqrt(12 / len(files)))) // 2 * 2
    )
    page_height = page_width * 2
    page_frames = min(PAGE_FRAMES, max(1, 4096 // (page_rows * page_height)))
    page_tile = (page_width, page_height)
    try:
        for frame in range(FRAMES):
            if frame % page_frames == 0:
                page = np.zeros(
                    (
                        page_height * page_rows * page_frames,
                        page_width * page_columns,
                        4,
                    ),
                    np.uint8,
                )
            sheets = {
                key: np.zeros(
                    (h * color_rows + h // 2 * matte_rows, w * columns, 3), np.uint8
                )
                for key, (w, h) in sizes.items()
            }
            for index, reader in enumerate(readers):
                ok, image = reader.read()
                if not ok or image.shape[:2] != (1024, 1024):
                    raise ValueError(f"Invalid packed frame {frame} in {keys[index]}")
                rgb, matte = image[:, :512], image[:, 512:, 1]
                for key, (w, h) in sizes.items():
                    sheet = sheets[key]
                    x, y = index % columns * w, index // columns * h
                    sheet[y : y + h, x : x + w] = cv2.resize(
                        rgb, (w, h), interpolation=cv2.INTER_AREA
                    )
                    half = w // 2
                    a = cv2.resize(matte, (half, h // 2), interpolation=cv2.INTER_AREA)
                    mx = (index % (2 * columns)) * half
                    my = h * color_rows + (index // (2 * columns)) * (h // 2)
                    sheet[my : my + h // 2, mx : mx + half] = a[:, :, None]
                x = (index % page_columns) * page_width
                y = (
                    (frame % page_frames) * page_rows + index // page_columns
                ) * page_height
                cell = page[y : y + page_height, x : x + page_width]
                cell[:, :, :3] = cv2.resize(
                    rgb, page_tile, interpolation=cv2.INTER_AREA
                )
                cell[:, :, 3] = cv2.resize(
                    matte, page_tile, interpolation=cv2.INTER_AREA
                )
                cell[:, :, 3][cell[:, :, 3] < 3] = 0
            for key, encoder in encoders.items():
                encoder.stdin.write(sheets[key].tobytes())
            if frame % page_frames == page_frames - 1 or frame == FRAMES - 1:
                write_page(dest / f"page-{frame // page_frames}.webp", page)
        for encoder in encoders.values():
            encoder.stdin.close()
            if encoder.wait():
                raise RuntimeError("FFmpeg could not encode the stride atlas")
    finally:
        for reader in readers:
            reader.release()
        for encoder in encoders.values():
            if encoder.poll() is None:
                encoder.kill()
                encoder.wait()
    # Rebuilding a look changes the cache key for both the native video and
    # the transparent fallback. Browsers can retain the unchanged generation.
    digest = hashlib.sha256()
    for path in sorted(dest.iterdir()):
        digest.update(hashlib.sha256(path.read_bytes()).digest())
    manifest = {
        "revision": digest.hexdigest()[:16],
        "looks": keys,
        "layout": layout,
        "frames": FRAMES,
        "pageFrames": page_frames,
        "pageColumns": page_columns,
        "pageTile": page_tile,
        "variants": {},
    }
    if soles is not None:
        manifest["soles"] = soles
    for key, tile in sizes.items():
        manifest["variants"][key] = dict(
            index_fragments(dest / (key + ".mp4")), tile=tile
        )
    (dest / "index.json").write_text(json.dumps(manifest, separators=(",", ":")) + "\n")
