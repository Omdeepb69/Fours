"""Message handlers for transcoder. This file is yours: Covise created it once and never overwrites it.

Delivery is at-least-once: after a crash or retry the same message can arrive
again, so every handler must be idempotent. Use ctx.message_id to detect repeats,
or make the work naturally repeatable (upserts, "set" rather than "increment").
Use connections from gen.resources, for example: async with resources.db_sessions() as session.
"""
import asyncio
import shutil
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from sqlalchemy import func
from sqlalchemy.dialects.postgresql import insert

from app import ffmpeg
from app.models import Job
from gen.context import MessageContext
from gen.logging import get_logger
from gen.resources import resources

log = get_logger(__name__)

MAX_RETRIES = 2  # keep equal to "Max retries" on the transcoder -> mq connection
SEGMENT_SECONDS = 4
# One rendition sits in /tmp (RAM) before upload: 10 min of 720p at 2.9 Mb/s is about 220 MB,
# inside memoryMb 1024. There is no 1080p rung here: the tunnel's free plan sends 1 GB a month.
MAX_DURATION_S = 10 * 60
WORK_DIR = Path("/tmp/transcode")  # tmpfs: every byte here counts against memoryMb


class Rejected(Exception):
    """The upload itself is unacceptable (too long, say). Unlike a crash or timeout, not worth retrying."""


@dataclass(frozen=True)
class Rung:
    """One step of the bitrate ladder: the player picks a rung to match the viewer's bandwidth."""

    name: str
    height: int
    video_kbps: int
    audio_kbps: int


LADDER = (
    Rung("720p", 720, 2800, 128),
    Rung("480p", 480, 1400, 128),
    Rung("360p", 360, 800, 96),
    Rung("240p", 240, 400, 64),
)

CONTENT_TYPES = {".m3u8": "application/vnd.apple.mpegurl", ".ts": "video/mp2t", ".jpg": "image/jpeg"}


async def handle_transcode(payload: dict[str, Any], ctx: MessageContext) -> None:
    """One message from queue "transcode" on mq, published by api: {"video_id": "..."}.

    Raise to retry (with backoff, up to 2 times) and then dead-letter.
    """
    video_id = str(payload["video_id"])
    await save_job(video_id, status="processing", attempt=ctx.attempt, error=None)
    try:
        result = await transcode(video_id)
    except Rejected as exc:
        # A permanent error: retrying cannot help, so record it and return (the message is acked).
        await save_job(video_id, status="failed", attempt=ctx.attempt, error=str(exc))
        log.info("video rejected", video_id=video_id, reason=str(exc))
        return
    except Exception as exc:
        if ctx.attempt >= MAX_RETRIES:  # this was the last try: the message goes to transcode.dlq next
            await save_job(video_id, status="failed", attempt=ctx.attempt, error=str(exc)[-1000:])
        raise
    finally:
        shutil.rmtree(WORK_DIR / video_id, ignore_errors=True)
    await save_job(video_id, status="ready", attempt=ctx.attempt, error=None, **result)
    log.info("video ready", video_id=video_id, renditions=result["renditions"], duration_s=result["duration_s"])


async def transcode(video_id: str) -> dict[str, Any]:
    bucket = resources.media_videos
    # ffmpeg reads the original straight from object storage over HTTP, so it never
    # lands on this container's disk (which is RAM). The URL is signed, valid 1 hour.
    source = await ffmpeg.http_input(bucket.presigned_get_url(f"{video_id}/source", expires_in=3600))
    info = await ffmpeg.probe(source)
    log.info("probed", video_id=video_id, duration_s=info.duration_s, width=info.width, height=info.height)
    if info.duration_s > MAX_DURATION_S:
        raise Rejected(f"videos can be at most {MAX_DURATION_S // 60} minutes long")

    # Never upscale: a 480p upload gets 480p and below. Always produce at least one rung.
    rungs = [r for r in LADDER if r.height <= info.height] or [LADDER[-1]]

    work = WORK_DIR / video_id
    shutil.rmtree(work, ignore_errors=True)  # leftovers from a crashed earlier attempt
    work.mkdir(parents=True)

    thumb = work / "thumb.jpg"
    await ffmpeg.run(
        "-ss", f"{info.duration_s * 0.1:.2f}", *source,
        "-frames:v", "1", "-vf", "scale=640:-2", "-q:v", "4", "-y", str(thumb),
    )
    await upload(f"{video_id}/thumb.jpg", thumb)

    # One rung at a time: encode it, upload it, delete it. Peak tmpfs use is one
    # rendition, not all of them.
    for rung in rungs:
        out = work / rung.name
        out.mkdir()
        await ffmpeg.run(*encode_args(source, rung, info.has_audio, out))
        files = sorted(out.iterdir())
        await upload_all([(f"{video_id}/{rung.name}/{f.name}", f) for f in files])
        shutil.rmtree(out)
        log.info("rendition uploaded", video_id=video_id, rendition=rung.name, files=len(files))

    # The master playlist goes last: once it exists, every rendition it lists exists too.
    master = work / "master.m3u8"
    master.write_text(master_playlist(rungs, info.has_audio, info.width, info.height))
    await upload(f"{video_id}/master.m3u8", master)
    return {
        "duration_s": info.duration_s,
        "width": info.width,
        "height": info.height,
        "renditions": [r.name for r in rungs],
    }


def encode_args(source: list[str], rung: Rung, has_audio: bool, out: Path) -> list[str]:
    kbps = rung.video_kbps
    args = [
        *source,
        "-map", "0:v:0",
        "-vf", f"scale=-2:{rung.height}",
        "-c:v", "libx264", "-preset", "veryfast", "-profile:v", "main",
        # Capped bitrate: the player plans on BANDWIDTH, so the stream must not exceed it for long.
        "-b:v", f"{kbps}k", "-maxrate", f"{int(kbps * 1.07)}k", "-bufsize", f"{kbps * 2}k",
        # A keyframe exactly every SEGMENT_SECONDS, whatever the frame rate, so every rung's
        # segments start at the same instants and the player can switch rungs between them.
        "-force_key_frames", f"expr:gte(t,n_forced*{SEGMENT_SECONDS})", "-sc_threshold", "0",
        "-pix_fmt", "yuv420p",
    ]
    if has_audio:
        args += ["-map", "0:a:0", "-c:a", "aac", "-b:a", f"{rung.audio_kbps}k", "-ac", "2", "-ar", "48000"]
    return args + [
        "-f", "hls",
        "-hls_time", str(SEGMENT_SECONDS),
        "-hls_playlist_type", "vod",
        "-hls_segment_filename", str(out / "seg_%05d.ts"),
        "-y", str(out / "index.m3u8"),
    ]


def master_playlist(rungs: list[Rung], has_audio: bool, width: int, height: int) -> str:
    lines = ["#EXTM3U", "#EXT-X-VERSION:3"]
    for rung in rungs:
        # H.264 Main profile (4d) at the level x264 picks for this height: 3.0, 3.1 or 4.0.
        level = "28" if rung.height > 720 else "1f" if rung.height > 480 else "1e"
        codecs = f"avc1.4d40{level},mp4a.40.2" if has_audio else f"avc1.4d40{level}"
        bandwidth = (rung.video_kbps + (rung.audio_kbps if has_audio else 0)) * 1000
        rung_width = round(width * rung.height / height / 2) * 2  # what scale=-2 produced
        lines.append(f'#EXT-X-STREAM-INF:BANDWIDTH={bandwidth},RESOLUTION={rung_width}x{rung.height},CODECS="{codecs}"')
        lines.append(f"{rung.name}/index.m3u8")
    return "\n".join(lines) + "\n"


async def upload(key: str, path: Path) -> None:
    content_type = CONTENT_TYPES.get(path.suffix, "application/octet-stream")
    data = await asyncio.to_thread(path.read_bytes)
    await resources.media_videos.put(key, data, content_type)


async def upload_all(items: list[tuple[str, Path]], parallel: int = 8) -> None:
    """Upload many small files, a few at a time: faster than one by one, gentler than all at once."""
    gate = asyncio.Semaphore(parallel)

    async def one(key: str, path: Path) -> None:
        async with gate:
            await upload(key, path)

    async with asyncio.TaskGroup() as group:
        for key, path in items:
            group.create_task(one(key, path))


async def save_job(video_id: str, **values: Any) -> None:
    """Upsert: running this twice for the same video leaves one row with the latest values."""
    values["updated_at"] = func.now()  # onupdate does not fire inside ON CONFLICT DO UPDATE
    statement = insert(Job).values(video_id=video_id, **values)
    statement = statement.on_conflict_do_update(index_elements=[Job.video_id], set_=values)
    async with resources.db_sessions() as session:
        await session.execute(statement)
        await session.commit()
