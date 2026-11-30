"""Prepare a complete, portable showroom from a model walk, garments and dressed clips.

The caller supplies an empty staging directory. Pose tracking, registered films
and encoded atlases are cached by content so later builds can reuse them.
"""

import hashlib
import json
import re
import shutil
import tempfile
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageOps
from runway_atlas import FRAMES, pack
from media_files import digest_file, ffmpeg_binary
from runway_processing import cached_directory, prepare_film


def product_image(source, destination):
    """Trim a garment on a plain background, keeping enclosed openings transparent."""
    with Image.open(source) as original:
        rgba = ImageOps.exif_transpose(original).convert("RGBA")
    alpha = np.asarray(rgba.getchannel("A"))
    if alpha.max() < 24:
        raise ValueError(f"商品图为空：{source.name}")
    if alpha.min() > 240:
        # Work in Lab so near-white garments can be separated by shade, too.
        rgb = np.array(rgba.convert("RGB"))
        ratio = min(1.0, 1200 / max(rgba.size))
        if ratio < 1:
            rgb = cv2.resize(
                rgb, None, fx=ratio, fy=ratio, interpolation=cv2.INTER_AREA
            )
        lab = cv2.cvtColor(rgb, cv2.COLOR_RGB2LAB).astype(np.float32)
        border = np.vstack(
            (
                lab[:2].reshape(-1, 3),
                lab[-2:].reshape(-1, 3),
                lab[:, :2].reshape(-1, 3),
                lab[:, -2:].reshape(-1, 3),
            )
        )
        color = np.median(border, axis=0)
        distance = np.linalg.norm(lab - color, axis=2)
        noise = np.percentile(np.linalg.norm(border - color, axis=1), 80)
        if noise > 22:
            raise ValueError(
                f"{source.name} 的背景变化太大，无法可靠分离。请换透明底或纯色棚拍商品图。"
            )
        threshold = max(5.0, noise * 1.8 + 2)
        foreground = np.uint8(distance > threshold)
        _, components, stats, _ = cv2.connectedComponentsWithStats(foreground)
        kept = np.where(stats[:, cv2.CC_STAT_AREA] > max(12, 0.0008 * foreground.size))[
            0
        ]
        kept = kept[kept > 0]
        if not kept.size:
            raise ValueError(f"{source.name} 未能识别商品轮廓，请使用透明底商品图。")
        boundary = np.uint8(np.isin(components, kept)) * 255
        if np.count_nonzero(boundary) > 0.97 * boundary.size:
            raise ValueError(f"{source.name} 需要在商品四周保留背景或透明留白。")
        # A one-pixel uncertainty band keeps a soft, antialiased edge.
        soft = cv2.GaussianBlur(boundary, (3, 3), 0.55)
        mask = Image.fromarray(soft).resize(rgba.size, Image.Resampling.LANCZOS)
        rgba.putalpha(mask)
    elif rgba.size == (420, 560):
        # Preserve existing stage-ready framing, including padding.
        if source.suffix.lower() == ".webp":
            shutil.copyfile(source, destination)
        else:
            rgba.save(destination, quality=91, method=6)
        return
    box = rgba.getchannel("A").point(lambda v: 255 if v > 16 else 0).getbbox()
    if not box:
        raise ValueError(f"商品图为空：{source.name}")
    cropped = rgba.crop(box).convert("RGBa")
    scale = min(390 / cropped.width, 534 / cropped.height)
    size = (max(1, round(cropped.width * scale)), max(1, round(cropped.height * scale)))
    cropped = cropped.resize(size, Image.Resampling.LANCZOS).convert("RGBA")
    canvas = Image.new("RGBA", (420, 560))
    canvas.alpha_composite(cropped, ((420 - size[0]) // 2, (560 - size[1]) // 2))
    canvas.save(destination, quality=91, method=6)


def sample_packed(path):
    frames = cv2.VideoCapture(str(path))
    samples, poster = [], None
    try:
        for index in range(FRAMES):
            ok, image = frames.read()
            if not ok or image.shape[:2] != (1024, 1024):
                raise ValueError(f"{path.name} 不是已登记的 52 帧走台素材")
            alpha = image[:, 512:, 1]
            yy, xx = np.where(alpha > 165)
            if not yy.size:
                raise ValueError(f"{path.name} 第 {index} 帧没有人物")
            sole = int(yy.max())
            samples.append([float(np.mean(xx[yy >= sole - 3]) / 512), sole / 1024])
            if poster is None:
                poster = Image.fromarray(np.dstack((image[:, :512, 2::-1], alpha)))
        if frames.read()[0]:
            raise ValueError(f"{path.name} 超过 {FRAMES} 帧")
    finally:
        frames.release()
    return poster, samples


def prepare_collection(
    model_video,
    looks,
    output,
    cache,
    ffmpeg=None,
    progress=None,
    *,
    poster=None,
    soles=None,
):
    """Return the path to showroom.json. Input-look keys: id, name, piece, video or packed."""
    model_video, output, cache = Path(model_video), Path(output), Path(cache)
    ffmpeg = ffmpeg_binary(ffmpeg)
    notify = progress or (lambda _message: None)
    if not looks:
        raise ValueError("请添加至少一款服装")
    ids = [str(look["id"]) for look in looks]
    if len(ids) != len(set(ids)) or not all(ids):
        raise ValueError("每款服装需要独立编号")
    output.mkdir(parents=True, exist_ok=True)
    if any(output.iterdir()):
        raise ValueError("走台输出目录应为空；发布后通过切换目录保留上一版")
    # A compact high-quality default avoids oversubscribing OpenCV video workers.
    cv2.setNumThreads(2)
    with tempfile.TemporaryDirectory(dir=output.parent, prefix=".showroom-") as staging:
        stage = Path(staging)
        (stage / "pieces").mkdir()
        films, catalog, warnings = [], [], []
        registered = next(
            (look["packed"] for look in looks if look.get("packed")), None
        )
        for index, look in enumerate(looks):
            name = str(look["name"])
            notify(f"处理第 {index + 1}/{len(looks)} 款 · {name}")
            piece = Path(look["piece"])
            art_key = "piece-1-" + digest_file(piece)
            art = cached_directory(
                cache / "products",
                art_key,
                lambda d, source=piece: product_image(source, d / "piece.webp"),
            )
            piece_url = f"pieces/{art_key}.webp"
            shutil.copyfile(art / "piece.webp", stage / piece_url)
            if look.get("packed"):
                film = Path(look["packed"])
                if index == 0 and (poster is None or soles is None):
                    image, measured = sample_packed(film)
                    if poster is None:
                        image.save(stage / "poster.webp", quality=93)
                    if soles is None:
                        soles = measured
            else:
                result = prepare_film(
                    model_video, Path(look["video"]), cache, ffmpeg, align_to=registered
                )
                film = result["film"]
                if result["warning"]:
                    warnings.append(f"{name}：{result['warning']}")
                if index == 0:
                    if poster is None:
                        shutil.copyfile(result["poster"], stage / "poster.webp")
                    if soles is None:
                        soles = result["soles"]
            films.append(film)
            entry = {
                "id": ids[index],
                "name": name,
                "piece": piece_url,
                "film": ids[index],
            }
            fog = look.get("fogHex") or look.get("fog")
            if fog and re.fullmatch(r"#[a-fA-F0-9]{6}", fog):
                entry["fogHex"] = fog
            catalog.append(entry)
        if poster is not None:
            with Image.open(poster) as im:
                im.convert("RGBA").save(stage / "poster.webp", lossless=True)
        positions = np.asarray(soles, dtype=float)
        if (
            positions.shape != (FRAMES, 2)
            or not np.isfinite(positions).all()
            or (positions < 0).any()
            or (positions > 1).any()
        ):
            raise ValueError("鞋底轨迹应包含 52 个归一化坐标")
        notify("打包桌面、手机和备用动画")
        identity = json.dumps(
            ["atlas-3", ids, [digest_file(f) for f in films], soles], ensure_ascii=False
        )
        key = hashlib.sha256(identity.encode()).hexdigest()
        atlas = cached_directory(
            cache / "atlases", key, lambda d: pack(ffmpeg, films, ids, d, soles)
        )
        shutil.copytree(atlas, stage / "stride")
        manifest = {
            "poster": "poster.webp",
            "stride": "stride/index.json",
            "looks": catalog,
        }
        if warnings:
            manifest["warnings"] = warnings
        (stage / "showroom.json").write_text(
            json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )
        # The caller supplies an empty staging directory. A manifest only appears
        # once every file it references is visible; the active site is independent.
        for child in sorted(stage.iterdir(), key=lambda f: f.name == "showroom.json"):
            child.replace(output / child.name)
    return output / "showroom.json"
