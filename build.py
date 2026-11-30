#!/usr/bin/env python3
"""Build a static runway showroom from local garment images and matching dressed videos."""
import argparse
import hashlib
import json
import re
import shutil
import sys
import tempfile
import tomllib
from functools import cache
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT / "tools"))

from media_files import digest_file
from release_builder import build_release, register_sample
from site_files import RUNTIME_FILES, export_site, load

IMAGES = {".png", ".jpg", ".jpeg", ".webp"}
VIDEOS = {".mp4", ".webm", ".mov", ".m4v"}
BUILD_TOOLS = ("release_builder.py", "prepare_collection.py", "runway_processing.py",
               "runway_atlas.py", "media_files.py", "site_files.py")


def garment_order(path):
    number = re.match(r"^(\d+)[-_ ]", path.stem)
    return (int(number[1]) if number else float("inf"), path.name.casefold())


def read_catalog(catalog, videos=None):
    config_file = catalog / "catalog.toml"
    if not catalog.is_dir():
        raise ValueError(f"未找到商品目录：{catalog}")
    config = tomllib.loads(config_file.read_text(encoding="utf-8")) if config_file.exists() else {}
    unknown = config.keys() - {"videos", "looks"}
    if unknown:
        raise ValueError("未知 catalog.toml 字段：" + ", ".join(sorted(unknown)))

    if videos is not None:
        directory = Path(videos).expanduser().resolve()
    else:
        setting = config.get("videos", "videos")
        if not isinstance(setting, str) or not setting.strip():
            raise ValueError("videos 需要填写本地视频目录")
        directory = (catalog / Path(setting).expanduser()).resolve()

    pieces = sorted((p for p in (catalog / "garments").glob("*") if p.is_file() and p.suffix.lower() in IMAGES),
                    key=garment_order)
    if not 1 <= len(pieces) <= 128:
        raise ValueError(f"请在 {catalog / 'garments'} 放入 1 至 128 张商品图")
    piece_names = {p.relative_to(catalog).as_posix() for p in pieces}
    if len({p.stem.casefold() for p in pieces}) != len(pieces):
        raise ValueError("商品图主文件名重复，请让每款使用独立文件名")

    metadata = {}
    details = config.get("looks", [])
    if not isinstance(details, list):
        raise ValueError("衣款设置需要使用 [[looks]] 列表")
    for look in details:
        if not isinstance(look, dict) or not isinstance(look.get("piece"), str):
            raise ValueError("每个 [[looks]] 需要填写商品图的相对路径 piece")
        if look.keys() - {"piece", "id", "name", "fog"}:
            raise ValueError("[[looks]] 仅支持 piece、id、name 和 fog")
        piece = Path(look["piece"]).as_posix()
        if piece not in piece_names or piece in metadata:
            raise ValueError(f"商品图不存在或重复配置：{piece}")
        metadata[piece] = look

    candidates = {}
    for path in directory.glob("*"):
        if path.is_file() and path.suffix.lower() in VIDEOS:
            candidates.setdefault(path.stem.casefold(), []).append(path)
    rows, ids, problems = [], set(), []
    for index, piece in enumerate(pieces, 1):
        look = metadata.get(piece.relative_to(catalog).as_posix(), {})
        uid = look.get("id", f"look-{index:02d}")
        name = look.get("name", re.sub(r"^\d+[-_ ]+", "", piece.stem))
        if not isinstance(uid, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,80}", uid) or uid in ids:
            raise ValueError(f"衣款 id 重复或格式有误：{uid}")
        if not isinstance(name, str) or not name.strip() or len(name) > 120:
            raise ValueError(f"衣款名称应有 1 至 120 个字符：{piece.name}")
        ids.add(uid)
        row = {"id": uid, "name": name.strip(), "piece": piece}
        if "fog" in look:
            if not isinstance(look["fog"], str) or not re.fullmatch(r"#[0-9a-fA-F]{6}", look["fog"]):
                raise ValueError(f"fog 需要使用六位十六进制颜色：{piece.name}")
            row["fogHex"] = look["fog"]
        films = candidates.get(piece.stem.casefold(), [])
        if not films:
            problems.append(f"缺少 {piece.stem}.mp4（对应 {piece.name}）")
        elif len(films) > 1:
            problems.append(f"{piece.name} 匹配多个视频：" + ", ".join(sorted(p.name for p in films)))
        else:
            row["video"] = films[0]
        rows.append(row)
    if problems:
        raise ValueError(f"请检查所选视频目录 {directory}\n" + "\n".join(problems))
    return directory, rows


def complete_release(path):
    return (path / "site/showroom.json").is_file() and (path / "showroom.zip").is_file()


def stage(catalog, output, cache_dir, *, plan=False, videos=None):
    directory, rows = read_catalog(catalog, videos)
    reference = rows[0]["video"]
    digest = cache(digest_file)
    sample_files = register_sample(ROOT, rows, digest)
    runtime = [ROOT / p for p in RUNTIME_FILES] + sorted((ROOT / "vendor").glob("*LICENSE*"))
    code = [Path(__file__)] + [ROOT / "tools" / name for name in BUILD_TOOLS]
    # Paths and file modification times do not change the contents of an exported site.
    inputs = [
        [r["id"], r["name"], r.get("fogHex"), digest(r["piece"]), digest(r["video"]),
         digest(r["packed"]) if "packed" in r else None]
        for r in rows
    ]
    snapshot = [digest(reference), inputs, [digest(p) for p in runtime + code],
                {name: digest(p) for name, p in sample_files.items()}]
    identity = json.dumps(snapshot, sort_keys=True, ensure_ascii=False).encode("utf-8")
    final = output / hashlib.sha256(identity).hexdigest()[:24]

    if plan:
        print(f"上身视频目录  {directory}\n步态参考  {reference}")
        for row in rows:
            source = "已登记步态" if "packed" in row else "对齐本地上身片"
            print(f'{row["id"]}  {row["name"]} · {row["piece"].name} → {row["video"].name} · {source}')
    elif complete_release(final):
        print("已复用完整构建")
    else:
        output.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(prefix=".building-", dir=output) as work:
            release = Path(work) / "release"
            site = release / "site"
            build_release(reference, rows, site, cache_dir / "media", sample_files)
            for source in runtime:
                target = site / source.relative_to(ROOT)
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(source, target)
            export_site(site, release / "showroom.zip")
            try:
                release.rename(final)
            except OSError:
                if not complete_release(final):
                    raise
    if not plan:
        for warning in load(final / "site/showroom.json").get("warnings", []):
            print(f"需复核  {warning}", file=sys.stderr)
    print(f"网站目录  {final / 'site'}\n静态 ZIP  {final / 'showroom.zip'}")
    return final


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--catalog", type=Path, default=ROOT / "catalog", help="含 garments/ 的商品目录")
    parser.add_argument("--videos", type=Path, help="使用这个目录下的整组同名上身影片")
    parser.add_argument("--output", type=Path, default=ROOT / "dist", help="独立网站和静态 ZIP 输出目录")
    parser.add_argument("--cache", type=Path, default=Path.home() / ".cache/fleeting-world", help="保留已处理的素材")
    parser.add_argument("--plan", action="store_true", help="检查所有商品图与视频的配对，不写入输出")
    args = parser.parse_args()
    try:
        stage(args.catalog.resolve(), args.output.resolve(), args.cache.resolve(),
              plan=args.plan, videos=args.videos)
    except (OSError, RuntimeError, ValueError) as exc:
        parser.exit(1, f"构建未完成：{exc}\n")


if __name__ == "__main__":
    main()
