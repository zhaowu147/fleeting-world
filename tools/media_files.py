"""File operations for the local catalog and runway media preparation."""
import hashlib
from pathlib import Path


def digest_file(path):
    with Path(path).open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def ffmpeg_binary(executable=None):
    if executable:
        return str(executable)
    from imageio_ffmpeg import get_ffmpeg_exe

    return get_ffmpeg_exe()
