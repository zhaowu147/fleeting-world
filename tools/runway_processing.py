"""Create registered 52-frame runway loops from ordinary, full-body walking footage.

A pose tracker locates the same heel strike and facial anchor in every take.
Images are scaled and translated as one piece, so collars and necks stay together.
No part of the buyer's film is sent to a server by this processing stage.
"""

import hashlib
import itertools
import json
import shutil
import subprocess
import tempfile
from pathlib import Path
from urllib.request import urlopen

import cv2
import numpy as np
from PIL import Image
from media_files import digest_file, ffmpeg_binary
from runway_atlas import FRAMES
from scipy.ndimage import (
    gaussian_filter1d,
    maximum_filter1d,
    median_filter,
    minimum_filter1d,
)
from scipy.signal import find_peaks
from scipy.spatial.distance import cdist

TRACK_VERSION = "pose-full-6"
PROCESS_VERSION = "sole-phase-12"
MODEL_URL = "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task"
MODEL_HASH = "5134a3aad27a58b93da0088d431f366da362b44e3ccfbe3462b3827a839011b1"
SIZE = (512, 1024)
SAMPLE_FPS = 24
ANALYSIS_SECONDS = 10


def cached_directory(parent, key, build):
    """Commit only a complete result. Simultaneous builds can share the winner."""
    parent = Path(parent)
    parent.mkdir(parents=True, exist_ok=True)
    result = parent / key
    if result.is_dir():
        return result
    with tempfile.TemporaryDirectory(dir=parent, prefix=".building-") as temp:
        stage = Path(temp) / "result"
        stage.mkdir()
        build(stage)
        try:
            stage.rename(result)
        except OSError:
            if not result.is_dir():
                raise
    return result


def model_weights(cache):
    def download(stage):
        destination = stage / "pose.task"
        with (
            urlopen(MODEL_URL, timeout=90) as response,
            destination.open("wb") as stream,
        ):
            shutil.copyfileobj(response, stream)
        if digest_file(destination) != MODEL_HASH:
            raise ValueError("Google Pose Landmarker download failed its SHA-256 check")

    return cached_directory(Path(cache) / "models", MODEL_HASH, download) / "pose.task"


def decode_frames(source, ffmpeg):
    cap = cv2.VideoCapture(str(source))
    try:
        width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
        height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    finally:
        cap.release()
    if width < 32 or height < 32:
        raise ValueError(f"无法读取走台视频：{source.name}")
    scale = min(1, 1280 / max(width, height))
    width, height = max(2, round(width * scale)), max(2, round(height * scale))
    command = [
        ffmpeg,
        "-v",
        "error",
        "-i",
        str(source),
        "-an",
        "-t",
        str(ANALYSIS_SECONDS),
        "-vf",
        f"fps={SAMPLE_FPS},scale={width}:{height}",
        "-pix_fmt",
        "bgra",
        "-f",
        "rawvideo",
        "pipe:1",
    ]
    with subprocess.Popen(
        command, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL
    ) as decoder:
        try:
            frame_bytes = width * height * 4
            while True:
                raw = decoder.stdout.read(frame_bytes)
                if not raw:
                    break
                if len(raw) != frame_bytes:
                    raise ValueError(f"走台视频中途解码失败：{source.name}")
                yield np.frombuffer(raw, dtype=np.uint8).reshape(height, width, 4)
            if decoder.wait():
                raise ValueError(f"FFmpeg 无法完整读取：{source.name}")
        finally:
            decoder.stdout.close()
            if decoder.poll() is None:
                decoder.kill()


def refine_soles(color, alpha):
    """Snap the lower silhouette to a sharp shoe/floor edge on a studio floor."""
    height, width = alpha.shape
    y, _x = np.where(alpha > 96)
    if not len(y):
        return alpha
    bottom = int(y.max())
    body = int(bottom - y.min())
    top = max(0, bottom - round(body * 0.115))
    low = alpha[top : bottom + 1]
    shoe_x = np.nonzero(np.any(low > 96, axis=0))[0]
    if not len(shoe_x):
        return alpha
    image = color[top : bottom + 1, :, :3].astype(np.float32)
    # The two sides of a plain studio floor estimate its unoccluded colour.
    band = max(3, width // 24)
    edges = np.concatenate((image[:, :band], image[:, -band:]), axis=1)
    background = np.median(edges, axis=1, keepdims=True)
    if np.median(np.max(abs(edges - background), axis=2)) > 12:
        return alpha
    separation = np.linalg.norm(image - background, axis=2)
    separation = cv2.GaussianBlur(separation, (3, 3), 0.65)
    # For each column in the boots, search *below* the foot for a steep move
    # from shoe colour to the colour of the floor. A soft shadow can extend
    # past that boundary in a pose segmentation mask.
    dx0, dx1 = int(shoe_x.min()), int(shoe_x.max()) + 1
    patch = separation[:, dx0:dx1]
    mask = low[:, dx0:dx1]
    rows = np.arange(len(patch))[:, None]
    last = np.max(np.where(mask > 100, rows, -1), axis=0)
    above = np.roll(patch, 2, axis=0)
    below = np.roll(patch, -2, axis=0)
    strength = above - below
    search = (
        (rows >= last - round(body * 0.043))
        & (rows <= last - 2)
        & (rows >= 3)
        & (rows < len(patch) - 3)
    )
    search &= (below < np.maximum(28, above * 0.65)) & (strength > 25)
    # A specular band inside a shoe may create a strong but temporary edge.
    # Keep it only if every deeper sample stays closer to the studio floor.
    remaining = np.where(rows <= last, patch, 0)
    below_max = np.maximum.accumulate(remaining[::-1], axis=0)[::-1]
    search &= np.roll(below_max, -3, axis=0) < np.maximum(44, 0.78 * above)
    scores = np.where(search, strength, -1)
    strongest = scores.argmax(axis=0)
    trusted = scores.max(axis=0) > 0
    cutoff = np.where(trusted, strongest, last + 6)
    cutoff = median_filter(cutoff, size=5, mode="nearest")
    radius = max(5, round(body * 0.012) // 2 * 2 + 1)
    cutoff = minimum_filter1d(
        maximum_filter1d(cutoff, size=radius, mode="nearest"),
        size=radius,
        mode="nearest",
    )
    coverage = np.uint8(255 * np.clip(cutoff[None, :] + 1.20 - rows, 0, 1))
    alpha[top : bottom + 1, dx0:dx1] = np.minimum(mask, coverage)
    if bottom + 1 < height:
        cropped = cutoff < last - 2
        alpha[bottom + 1 :, dx0:dx1] *= (~cropped).astype(np.uint8)[None, :]
    return alpha


def person_cutout(image, probability):
    """Use recorded transparency when present. Otherwise refine the neural mask on RGB edges."""
    has_alpha = np.percentile(image[:, :, 3], 5) < 245
    if has_alpha:
        alpha = image[:, :, 3].copy()
    else:
        probability = np.asarray(probability, dtype=np.float32).reshape(image.shape[:2])
        color = np.ascontiguousarray(image[:, :, :3])
        probability = cv2.ximgproc.guidedFilter(color, probability, 5, 125)
        # Hysteresis prevents faint estimated ground shadows becoming detached spots.
        alpha = np.uint8(255 * np.clip((probability - 0.14) / 0.72, 0, 1))
    _, labels, stats, _ = cv2.connectedComponentsWithStats(np.uint8(alpha > 16))
    if len(stats) < 2:
        return None
    main = 1 + np.argmax(stats[1:, cv2.CC_STAT_AREA])
    if stats[main, cv2.CC_STAT_AREA] < 0.012 * alpha.size:
        return None
    support = cv2.dilate(np.uint8(labels == main), np.ones((5, 5), np.uint8))
    alpha *= support
    # The neural envelope is a smooth floor-contact signal. Its soft shadow can
    # lead/lag the sharp sole by a few pixels, so separate timing from rendering.
    visible_rows = np.nonzero(np.any(alpha > 160, axis=1))[0]
    if not len(visible_rows):
        return None
    return (alpha if has_alpha else refine_soles(image, alpha)), int(visible_rows[-1])


def analyze(video, cache, ffmpeg):
    import mediapipe as mp
    from mediapipe.tasks.python import vision

    def extract(stage):
        weights = model_weights(cache)
        options = vision.PoseLandmarkerOptions(
            base_options=mp.tasks.BaseOptions(model_asset_path=str(weights)),
            running_mode=vision.RunningMode.VIDEO,
            output_segmentation_masks=True,
        )
        rows = []
        with vision.PoseLandmarker.create_from_options(options) as detector:
            for i, image in enumerate(decode_frames(video, ffmpeg)):
                recorded_alpha = image[:, :, 3]
                color = image[:, :, :3]
                if recorded_alpha.min() < 180:
                    cov = recorded_alpha[:, :, None].astype(np.float32) / 255
                    color = np.uint8(color * cov + 190 * (1 - cov))
                rgb = cv2.cvtColor(color, cv2.COLOR_BGR2RGB)
                result = detector.detect_for_video(
                    mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb),
                    round(i * 1000 / SAMPLE_FPS),
                )
                if not result.pose_landmarks:
                    continue
                joints = result.pose_landmarks[0]
                matte = person_cutout(image, result.segmentation_masks[0].numpy_view())
                if matte is None:
                    continue
                alpha, contact_y = matte
                height, width = alpha.shape
                yy, _xx = np.where(alpha > 160)
                if not yy.size:
                    continue
                top, bottom = int(yy.min()), int(yy.max())
                eye = [
                    (joints[2].x + joints[5].x) * width / 2,
                    (joints[2].y + joints[5].y) * height / 2,
                ]
                body = bottom - top
                # Discard headshots and cropped feet. Allow a few boundary pixels.
                if top < 2 or bottom >= height - 2:
                    continue
                if body < 0.32 * height or not (
                    top + 0.026 * body < eye[1] < top + 0.22 * body
                ):
                    continue
                if (
                    min(joints[27].y, joints[28].y)
                    < eye[1] / height + 0.55 * body / height
                ):
                    continue
                left, right = joints[29], joints[30]
                # In a frontal take, the leading heel is lower and nearer the camera.
                heel = (left.y - right.y) * height / body - 0.32 * (
                    left.z - right.z
                ) * width / body
                bounds = cv2.boundingRect(np.uint8(alpha > 1))
                x, y, w, h = bounds
                rgba = np.dstack(
                    (image[y : y + h, x : x + w, :3], alpha[y : y + h, x : x + w])
                )
                if not cv2.imwrite(str(stage / f"{i}.png"), rgba):
                    raise OSError("无法写入走台视频缓存")
                rows.append(
                    {
                        "i": i,
                        "eye": eye,
                        "top": top,
                        "bottom": bottom,
                        "contact_y": contact_y,
                        "heel": heel,
                        "xy": [x, y],
                    }
                )
        segments = []
        for row in rows:
            if not segments or row["i"] != segments[-1][-1]["i"] + 1:
                segments.append([])
            segments[-1].append(row)
        rows = max(segments, key=len, default=[])
        if len(rows) < 19:
            raise ValueError(
                f"{video.name} 里未找到持续的正面全身走姿。请确保头和鞋底在画面内，开头已在走。"
            )
        (stage / "track.json").write_text(
            json.dumps(rows, separators=(",", ":")), encoding="utf-8"
        )

    key = TRACK_VERSION + "-" + digest_file(video)
    path = cached_directory(Path(cache) / "tracking", key, extract)
    rows = json.loads((path / "track.json").read_text(encoding="utf-8"))
    return path, rows


def gait_span(rows, master_contacts=None, master_length=None, *, include_landings=False):
    """Find one full pair of footsteps. Use the shoe silhouette even beneath a long dress."""

    def select(candidates):
        best = max(candidates)[1:]
        if include_landings:
            return best, np.unique([cycle[1:] for cycle in candidates])
        return best

    bottom = np.array([row["contact_y"] for row in rows], float)
    height = np.median(bottom - np.array([row["top"] for row in rows]))
    # Subtract the slow approach to the lens. A planted front shoe reaches a local
    # low point in the frame; both peaks and the intervening swing are observable.
    sole = gaussian_filter1d(bottom - gaussian_filter1d(bottom, 13), 1.7)
    peaks, _ = find_peaks(sole, distance=8, prominence=max(0.48, height * 0.00095))
    # Some source takes start or end on a front heel strike.
    variation = np.percentile(sole, 93) - np.percentile(sole, 7)
    ends = [
        i
        for i, partner in ((0, 4), (len(rows) - 1, -5))
        if sole[i] > sole[partner] + variation * 0.15 and sole[i] > np.median(sole)
    ]
    peaks = np.sort(np.union1d(peaks, ends)).astype(int)
    heel = gaussian_filter1d([r["heel"] for r in rows], 2)
    candidates = []
    for a, c, b in zip(peaks, peaks[1:], peaks[2:]):
        h1, h2 = c - a, b - c
        if min(h1, h2) < 7 or max(h1, h2) > 45 or min(h1, h2) / max(h1, h2) < 0.55:
            continue
        dip = min(
            min(sole[a], sole[c]) - min(sole[a:c]),
            min(sole[c], sole[b]) - min(sole[c:b]),
        )
        if dip < max(height * 0.0008, variation * 0.13):
            continue
        score = dip / max(variation, 1) - 0.65 * abs(np.log(h1 / h2))
        # A complete stride ends on the same foot. A final pivot or an idle
        # stance can mimic a planted shoe, but its heel-depth signature differs.
        heel_range = max(0.035, np.percentile(heel, 90) - np.percentile(heel, 10))
        score -= 0.42 * min(1, abs(heel[a] - heel[b]) / heel_range)
        score += 0.25 * min(1, abs((heel[a] + heel[b]) / 2 - heel[c]) / heel_range)
        score -= 0.002 * a
        if master_contacts is not None:
            normalized = np.array([a, c, b]) / (len(rows) - 1)
            expected = np.array(master_contacts) / (master_length - 1)
            score -= 3.2 * np.mean(np.abs(normalized - expected))
        else:
            score += 0.15 * np.clip(
                (heel[a] - heel[c]) / max(0.04, np.ptp(heel)), -1, 1
            )
        if a == 0 or b == len(rows) - 1:
            score -= 0.4
        candidates.append((score, int(a), int(c), int(b)))
    if candidates:
        return select(candidates)
    # A perfectly horizontal treadmill or a moving camera may suppress the
    # silhouette peaks. Recover the left/right order from 3D heel landmarks.
    values = gaussian_filter1d([r["heel"] for r in rows], 1.35)
    amplitude = float(np.percentile(values, 93) - np.percentile(values, 7))
    if amplitude < 0.022:
        raise ValueError(
            "未检测到清晰的左右交替落脚。请使用至少两轮正面走台且鞋底可见的视频。"
        )
    prominence = max(0.009, amplitude * 0.12)
    # Padding makes a contact at the very first or last input frame eligible.
    extended = np.r_[values[0] - prominence * 2, values, values[-1] - prominence * 2]
    maxima = find_peaks(extended, prominence=prominence, distance=7)[0] - 1
    minima = find_peaks(-values, prominence=prominence, distance=7)[0]
    mid = np.percentile(values, 50)
    candidates = []
    for a, b in itertools.pairwise(maxima):
        for c in minima[(minima > a) & (minima < b)]:
            h1, h2 = c - a, b - c
            if min(h1, h2) < 6 or max(h1, h2) > 46 or min(h1, h2) / max(h1, h2) < 0.52:
                continue
            contrast = min(values[a], values[b]) - values[c]
            if (
                contrast < 0.48 * amplitude
                or max(values[a], values[b]) < mid
                or values[c] > mid
            ):
                continue
            score = contrast / amplitude - 0.48 * abs(np.log(h1 / h2))
            score -= 0.45 * abs(values[a] - values[b]) / amplitude
            if a == 0 or b == len(values) - 1:
                score -= 0.6
            candidates.append((score, int(a), int(c), int(b)))
    if not candidates:
        raise ValueError(
            "视频内没有找到可循环的一整轮左右脚。请让模特从第一帧开始走，连续拍到三次以上落脚。"
        )
    return select(candidates)


def normalized_track(rows):
    """Keep the real motion; neutralize camera drift over longer timescales."""
    eyes = np.array([r["eye"] for r in rows])
    tops = np.array([r["top"] for r in rows])
    soles = np.array([r["bottom"] for r in rows])
    scale = 950 / gaussian_filter1d(soles - tops, 9)
    center = gaussian_filter1d(eyes[:, 0], 13)
    floor = gaussian_filter1d(soles.astype(float), 9)
    x = 256 + (eyes[:, 0] - center) * scale
    y = 995 + (eyes[:, 1] - floor) * scale
    foot = 995 + (soles - floor) * scale
    return np.column_stack((x, y, np.clip(foot, 966, 1006)))


def sample_sequence(contacts):
    return np.interp(np.arange(FRAMES), [0, FRAMES // 2, FRAMES], contacts)


def draw_sample(path, rows, time, reference, file_cache):
    """Map eyes and sole to the master with a single rigid camera transform."""

    def draw(index):
        row = rows[index]
        name = row["i"]
        if name not in file_cache:
            file_cache[name] = cv2.imread(
                str(path / f"{name}.png"), cv2.IMREAD_UNCHANGED
            )
            if len(file_cache) > 6:
                del file_cache[next(iter(file_cache))]
        image = file_cache[name]
        scale = (reference[2] - reference[1]) / (row["bottom"] - row["eye"][1])
        eye = np.array(row["eye"]) - row["xy"]
        tx, ty = reference[:2] - eye * scale
        matrix = np.float32([[scale, 0, tx], [0, scale, ty]])
        rgba = image.astype(np.float32)
        rgba[:, :, :3] *= rgba[:, :, 3:4] / 255
        return cv2.warpAffine(rgba, matrix, SIZE, flags=cv2.INTER_LINEAR)

    floor = int(time)
    t = time - floor
    low = draw(floor)
    if t < 0.025 or floor == len(rows) - 1:
        mixed = low
    else:
        high = draw(floor + 1)
        mixed = interpolate_motion(low, high, t)
    mixed[:, :, :3] *= 255 / np.maximum(mixed[:, :, 3:4], 0.01)
    return np.uint8(np.clip(mixed, 0, 255))


def interpolate_motion(a, b, t):
    """Bidirectional optical-flow interpolation on premultiplied foreground pixels."""
    width, height = SIZE
    mini = (width // 3, height // 3)

    def gray(im):
        flat = cv2.cvtColor(im[:, :, :3], cv2.COLOR_BGR2GRAY) + 0.7 * (
            255 - im[:, :, 3]
        )
        return cv2.resize(
            np.uint8(np.clip(flat, 0, 255)), mini, interpolation=cv2.INTER_AREA
        )

    ga, gb = gray(a), gray(b)
    estimator = cv2.DISOpticalFlow_create(cv2.DISOPTICAL_FLOW_PRESET_FAST)
    forward = estimator.calc(ga, gb, None)
    backward = estimator.calc(gb, ga, None)

    def warp(im, flow, fraction):
        flow = cv2.resize(flow, SIZE)
        flow[:, :, 0] *= -width / mini[0] * fraction
        flow[:, :, 1] *= -height / mini[1] * fraction
        flow += PIXEL_GRID
        return cv2.remap(im, flow, None, cv2.INTER_LINEAR)

    return cv2.addWeighted(warp(a, forward, t), 1 - t, warp(b, backward, 1 - t), t, 0)


PIXEL_GRID = np.dstack(
    np.meshgrid(
        np.arange(SIZE[0], dtype=np.float32), np.arange(SIZE[1], dtype=np.float32)
    )
)


def boot_signature(image, eye, bottom):
    # Angular position and projected area of the foremost boot identify the foot
    # in a cross-step, even if the tracker briefly switches left/right labels.
    height = max(1.0, bottom - eye[1])
    scale = 145 / height
    matrix = np.float32(
        [[scale, 0, 14 - eye[0] * scale], [0, scale, 16 - bottom * scale]]
    )
    grey = cv2.cvtColor(image[:, :, :3], cv2.COLOR_BGR2GRAY)
    coverage = image[:, :, 3] / 255
    composite = np.float32(grey * coverage + 190 * (1 - coverage))
    patch = cv2.warpAffine(composite, matrix, (28, 18), borderValue=190)
    patch = cv2.GaussianBlur(patch, (3, 3), 0.55)
    return ((patch - 190) * np.linspace(0.15, 1, 18)[:, None]).flatten()


def registered_guide(film, cache):
    """Read an existing approved loop as the geometric reference when replacing one SKU."""

    def build(stage):
        import mediapipe as mp
        from mediapipe.tasks.python import vision

        options = vision.PoseLandmarkerOptions(
            base_options=mp.tasks.BaseOptions(
                model_asset_path=str(model_weights(cache))
            ),
            running_mode=vision.RunningMode.VIDEO,
        )
        anchors, signatures = [], []
        video = cv2.VideoCapture(str(film))
        try:
            with vision.PoseLandmarker.create_from_options(options) as tracker:
                for i in range(FRAMES):
                    ok, frame = video.read()
                    if not ok or frame.shape[:2] != (1024, 1024):
                        raise ValueError("已有走台姿势基准损坏，请重新生成这一款")
                    alpha = frame[:, 512:, 1]
                    rgb = cv2.cvtColor(frame[:, :512], cv2.COLOR_BGR2RGB)
                    a = alpha[:, :, None].astype(np.float32) / 255
                    visible = np.uint8(rgb * a + 192 * (1 - a))
                    pose = tracker.detect_for_video(
                        mp.Image(image_format=mp.ImageFormat.SRGB, data=visible),
                        round(i * 900 / FRAMES),
                    )
                    yy, _xx = np.where(alpha > 165)
                    if not pose.pose_landmarks or not len(yy):
                        raise ValueError("已有基准视频中未能定位五官和脚底")
                    left, right = (pose.pose_landmarks[0][j] for j in (2, 5))
                    eye = [(left.x + right.x) * 256, (left.y + right.y) * 512]
                    bottom = yy.max()
                    anchors.append([*eye, bottom])
                    bgra = np.dstack((frame[:, :512], alpha))
                    signatures.append(boot_signature(bgra, eye, bottom))
        finally:
            video.release()
        np.savez(stage / "guide.npz", anchors=anchors, signatures=signatures)

    name = "guide-1-" + digest_file(film)
    directory = cached_directory(Path(cache) / "guides", name, build)
    with np.load(directory / "guide.npz") as data:
        return data["anchors"], data["signatures"]


def clip_signatures(source_path, frames, track=None):
    """Measure shoes, clothing edges and visible motion from the actual cutouts."""
    boots, bodies, mattes, camera = [], [], [], []
    for i, row in enumerate(frames):
        image = cv2.imread(str(source_path / f"{row['i']}.png"), cv2.IMREAD_UNCHANGED)
        eye = np.array(row["eye"]) - row["xy"]
        bottom = row["bottom"] - row["xy"][1]
        boots.append(boot_signature(image, eye, bottom))

        def thumbnail(reference):
            scale = (reference[2] - reference[1]) / (bottom - eye[1])
            x, y = reference[:2] - scale * eye
            transform = np.float32([[scale, 0, x], [0, scale, y]]) / 8
            small = cv2.warpAffine(image, transform, (64, 128))
            alpha = small[:, :, 3].astype(np.float32) / 255
            grey = cv2.cvtColor(small[:, :, :3], cv2.COLOR_BGR2GRAY)
            visible = grey * alpha + 225 * (1 - alpha)
            return (
                np.uint8(cv2.GaussianBlur(visible, (3, 3), 0.55)),
                np.uint8(cv2.GaussianBlur(255 * alpha, (3, 3), 0.55)),
            )

        body, matte = thumbnail(np.array([256, 104, 995]))
        bodies.append(body)
        mattes.append(matte)
        if track is not None:
            camera.append(thumbnail(track[i])[0])

    def distances(patches):
        flat = np.reshape(patches, (len(frames), -1))
        delta = cdist(flat, flat, metric="cityblock")
        return delta / max(0.001, np.median(delta.diagonal(1)))

    clothing = 0.72 * distances(bodies) + 0.28 * distances(mattes)
    change = 0.72 * clothing + 0.28 * distances(boots)
    if camera:
        change = 0.58 * change + 0.42 * distances(camera)
    # The visible join is last sample -> first sample. Compare nearby equal-phase
    # poses too, so two silhouettes moving in opposite directions don't look closed.
    indices = np.arange(len(frames))
    neighbors = [np.clip(indices + k, 0, len(frames) - 1) for k in (-2, 0, 2)]
    neighborhood = sum(change[np.ix_(t, t)] for t in neighbors) / len(neighbors)
    join = 0.56 * change[:, np.maximum(indices - 1, 0)] + 0.44 * neighborhood
    return np.asarray(boots), join


def match_reference_cycle(boots, join, initial, guide, landings):
    phases = np.arange(0, FRAMES, 4)
    distance = cdist(boots, guide[phases], metric="cityblock") / boots.shape[1]
    distance /= max(0.1, np.median(np.abs(np.diff(guide, axis=0)).mean(axis=1)))
    expected = initial[-1] - initial[0]
    frame_ids = np.arange(len(boots))
    nearest_strike = np.min(abs(frame_ids[:, None] - landings), axis=1)
    near_landing = nearest_strike <= max(2, 0.11 * expected)
    best_cost, times = np.inf, sample_sequence(initial)
    lengths = range(
        max(16, round(expected * 0.72)), min(len(boots), round(expected * 1.27) + 1)
    )
    for length in lengths:
        starts = np.arange(len(boots) - length)
        seam = join[starts, starts + length]
        for step in range(round(length * 0.40), round(length * 0.60) + 1, 2):
            elapsed = sample_sequence((0, step, length))
            # Choose the physical join anywhere in the stride. Scrolling still
            # sees the reference foot at phase zero and the opposite foot at 26.
            for cut in range(0, FRAMES, 2):
                offsets = (elapsed - elapsed[cut]) % length
                samples = np.rint(starts[:, None] + offsets[phases]).astype(int)
                phase_error = distance[samples, np.arange(len(phases))].mean(axis=1)
                costs = phase_error + 6 * seam + 0.02 * abs(length - expected)
                costs += 0.0005 * abs(starts + offsets[0] - initial[0])
                # A held pose can make a perfect visual loop. Both planted feet
                # still have to coincide with measured landings in this take.
                strikes = starts[:, None] + offsets[[0, FRAMES // 2]]
                costs[~near_landing[np.rint(strikes).astype(int)].all(axis=1)] = np.inf
                at = int(np.argmin(costs))
                if costs[at] < best_cost:
                    best_cost, times = costs[at], at + offsets
    return times


def padded_color(image):
    """Extrapolate cloth/skin under the matte for H.264 chroma and atlas resizing."""
    alpha = image[:, :, 3]
    inside = alpha >= 232
    if not np.any(inside):
        return image[:, :, :3]
    distance, nearest = cv2.distanceTransformWithLabels(
        np.uint8(~inside), cv2.DIST_L2, 5, labelType=cv2.DIST_LABEL_PIXEL
    )
    color = image[:, :, :3].copy()
    band = (~inside) & (distance <= 8)
    # Each zero pixel in the distance-map mask gets a 1-based row-major label.
    fill = color[inside][nearest[band] - 1]
    keep = np.clip((alpha[band].astype(np.float32) - 24) / 208, 0, 1)[:, None]
    color[band] = np.uint8(np.rint(color[band] * keep + fill * (1 - keep)))
    return color


def face_appearance(path, rows):
    """Describe registered head crops for a visual continuity hint, not identification."""
    shapes, colors = [], []
    yy, xx = np.mgrid[:52, :44]
    ellipse = ((xx - 22) / 14) ** 2 + ((yy - 24) / 20) ** 2 < 1
    for i in np.linspace(0, len(rows) - 1, min(12, len(rows)), dtype=int):
        row = rows[i]
        image = cv2.imread(str(path / f"{row['i']}.png"), cv2.IMREAD_UNCHANGED)
        eye = np.array(row["eye"]) - row["xy"]
        scale = 44 / ((row["bottom"] - row["top"]) * 0.115)
        transform = np.float32(
            [[scale, 0, 22 - eye[0] * scale], [0, scale, 20 - eye[1] * scale]]
        )
        patch = cv2.warpAffine(image, transform, (44, 52))
        coverage = (patch[:, :, 3] > 200) & ellipse
        if np.count_nonzero(coverage) < np.count_nonzero(ellipse) * 0.83:
            continue
        gray = cv2.cvtColor(patch[:, :, :3], cv2.COLOR_BGR2GRAY).astype(np.float32)
        filtered = cv2.GaussianBlur(gray, (5, 5), 1.1)[ellipse]
        if filtered.std() <= 2:
            continue
        shapes.append((filtered - filtered.mean()) / (filtered.std() + 1))
        lab = cv2.cvtColor(patch[:, :, :3], cv2.COLOR_BGR2LAB)
        colors.append(np.median(lab[coverage], axis=0))
    if len(shapes) < 4:
        return None
    return np.median(shapes, axis=0), np.median(colors, axis=0)


def continuity_warning(master, dressed):
    if master is None or dressed is None:
        return "脸部可比对的画面较少，建议在预览中切换查看头颈。"
    a, ac = master
    b, bc = dressed
    structure = np.corrcoef(a, b)[0, 1]
    exposure = abs(ac[0] - bc[0])
    # Conservative thresholds: a new collar or one blink alone should not warn.
    if structure < 0.58 or (structure < 0.75 and exposure > 17):
        return "与模特原片对齐后，头部外观或曝光差异较大。请在预览中切换查看脸和领口。"
    return None


def prepare_film(model_video, dressed_video, cache_dir, ffmpeg=None, *, align_to=None):
    ffmpeg = ffmpeg_binary(ffmpeg)
    model_video, dressed_video = Path(model_video), Path(dressed_video)
    model_hash = digest_file(model_video)
    dressed_hash = model_hash if model_video == dressed_video else digest_file(dressed_video)
    same_take = model_hash == dressed_hash
    key = "-".join((PROCESS_VERSION, model_hash, dressed_hash))
    if align_to is not None:
        key += "-" + digest_file(align_to)

    def render(stage):
        master_path, master = analyze(model_video, cache_dir, ffmpeg)
        source_path, frames = (
            (master_path, master)
            if same_take
            else analyze(dressed_video, cache_dir, ffmpeg)
        )
        note = None
        if not same_take:
            note = continuity_warning(
                face_appearance(master_path, master),
                face_appearance(source_path, frames),
            )
        (stage / "review.json").write_text(
            json.dumps(note, ensure_ascii=False), encoding="utf-8"
        )
        master_contacts, master_landings = gait_span(master, include_landings=True)
        contacts, landings = (
            (master_contacts, master_landings)
            if frames is master
            else gait_span(frames, master_contacts, len(master), include_landings=True)
        )
        if align_to is not None:
            ref_track, guide = registered_guide(align_to, cache_dir)
            boots, join = clip_signatures(source_path, frames)
            times = match_reference_cycle(boots, join, contacts, guide, landings)
        else:
            track = normalized_track(master)
            boots, join = clip_signatures(master_path, master, track)
            initial = sample_sequence(master_contacts)
            guide = boots[np.rint(initial).astype(int)]
            ref_times = match_reference_cycle(
                boots, join, master_contacts, guide, master_landings
            )
            ref_track = np.stack(
                [np.interp(ref_times, np.arange(len(master)), col) for col in track.T],
                axis=-1,
            )
            times = ref_times
            if not same_take:
                guide = boots[np.rint(ref_times).astype(int)]
                duration_ratio = (len(frames) - 1) / (len(master) - 1)
                normalized_master = np.asarray(master_contacts) * duration_ratio
                prior = (normalized_master + contacts) / 2
                boots, join = clip_signatures(source_path, frames)
                times = match_reference_cycle(boots, join, prior, guide, landings)
        (stage / "timing.json").write_text(
            json.dumps(
                {
                    "sourceContacts": [
                        round(float(times[0]), 2),
                        round(float(times[26]), 2),
                    ],
                    "sourceFrameRange": [frames[0]["i"], frames[-1]["i"]],
                }
            ),
            encoding="utf-8",
        )
        command = [
            ffmpeg,
            "-v",
            "error",
            "-y",
            "-f",
            "rawvideo",
            "-pix_fmt",
            "bgr24",
            "-s",
            "1024x1024",
            "-r",
            "520/9",
            "-i",
            "pipe:0",
            "-an",
            "-c:v",
            "libx264",
            "-threads",
            "3",
            "-crf",
            "15",
            "-pix_fmt",
            "yuv420p",
            "-g",
            "13",
            "-bf",
            "0",
            "-vf",
            "scale=out_color_matrix=bt709",
            "-colorspace",
            "bt709",
            "-movflags",
            "+faststart",
            str(stage / "film.mp4"),
        ]
        shoe_positions, images = [], {}
        with subprocess.Popen(command, stdin=subprocess.PIPE) as encoder:
            for i, (time, ref) in enumerate(zip(times, ref_track)):
                image = draw_sample(source_path, frames, time, ref, images)
                alpha = image[:, :, 3]
                ys, xs = np.where(alpha > 165)
                if not len(xs):
                    raise ValueError("未能生成完整人物遮罩")
                sole = int(ys.max())
                shoe_positions.append(
                    [float(np.mean(xs[ys >= sole - 3]) / SIZE[0]), sole / SIZE[1]]
                )
                if i == 0:
                    Image.fromarray(cv2.cvtColor(image, cv2.COLOR_BGRA2RGBA)).save(
                        stage / "poster.webp", quality=94
                    )
                matte = cv2.cvtColor(alpha, cv2.COLOR_GRAY2BGR)
                encoder.stdin.write(
                    np.concatenate((padded_color(image), matte), axis=1).tobytes()
                )
            encoder.stdin.close()
            if encoder.wait():
                raise ValueError("FFmpeg 编码走台动作失败")
        (stage / "soles.json").write_text(json.dumps(shoe_positions), encoding="utf-8")

    result = cached_directory(
        Path(cache_dir) / "films", hashlib.sha256(key.encode()).hexdigest(), render
    )
    return {
        "film": result / "film.mp4",
        "poster": result / "poster.webp",
        "soles": json.loads((result / "soles.json").read_text(encoding="utf-8")),
        "warning": json.loads((result / "review.json").read_text(encoding="utf-8")),
    }
