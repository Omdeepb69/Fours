"""Thin async wrappers around the ffmpeg binary. This file is yours.

Every call uses asyncio.create_subprocess_exec, never subprocess.run: a blocking
call would freeze the event loop, RabbitMQ heartbeats would stop, the broker would
drop the connection, and the message would be redelivered mid-transcode.
"""
import asyncio
import re
import socket
from dataclasses import dataclass
from urllib.parse import urlsplit

import imageio_ffmpeg

FFMPEG = imageio_ffmpeg.get_ffmpeg_exe()

_DURATION = re.compile(r"Duration: (\d+):(\d+):(\d+(?:\.\d+)?)")
_VIDEO = re.compile(r"Stream #\S+.*Video: .*?, (\d{2,5})x(\d{2,5})")
_AUDIO = re.compile(r"Stream #\S+.*Audio: ")


class FfmpegError(RuntimeError):
    pass


@dataclass(frozen=True)
class Probe:
    duration_s: float
    width: int
    height: int
    has_audio: bool


async def http_input(url: str) -> list[str]:
    """ffmpeg arguments that read url, with the host name resolved here, in Python.

    The wheel's ffmpeg is a fully static build, and static glibc cannot look up host
    names: ffmpeg crashes (SIGSEGV) on "http://media:8333/...". So connect to the IP
    and send the original Host header, which the URL's signature was computed for.
    """
    parts = urlsplit(url)
    infos = await asyncio.get_running_loop().getaddrinfo(parts.hostname, parts.port, family=socket.AF_INET)
    ip = infos[0][4][0]
    return ["-headers", f"Host: {parts.netloc}\r\n", "-i", parts._replace(netloc=f"{ip}:{parts.port}").geturl()]


async def run(*args: str, timeout_s: float = 1500) -> str:
    """Run ffmpeg and return its stderr (where it writes all its diagnostics)."""
    process = await asyncio.create_subprocess_exec(
        FFMPEG, "-hide_banner", "-nostdin", *args,
        stdout=asyncio.subprocess.DEVNULL,
        stderr=asyncio.subprocess.PIPE,
    )
    try:
        _, stderr = await asyncio.wait_for(process.communicate(), timeout_s)
    except TimeoutError:
        process.kill()
        await process.wait()
        raise FfmpegError(f"ffmpeg took longer than {timeout_s}s") from None
    text = stderr.decode(errors="replace")
    if process.returncode != 0:
        raise FfmpegError(text[-2000:])
    return text


async def probe(source: list[str]) -> Probe:
    """Read duration and size. The wheel ships no ffprobe, so parse `ffmpeg -i` instead."""
    process = await asyncio.create_subprocess_exec(
        FFMPEG, "-hide_banner", "-nostdin", *source,
        stdout=asyncio.subprocess.DEVNULL,
        stderr=asyncio.subprocess.PIPE,
    )
    _, stderr = await asyncio.wait_for(process.communicate(), 60)
    text = stderr.decode(errors="replace")  # exit code is 1 here: no output file was given
    if process.returncode is not None and process.returncode < 0:
        raise FfmpegError(f"ffmpeg was killed by signal {-process.returncode}")
    duration, video = _DURATION.search(text), _VIDEO.search(text)
    if not duration or not video:
        raise FfmpegError(f"not a video file: {text[-500:]}")
    hours, minutes, seconds = duration.groups()
    return Probe(
        duration_s=int(hours) * 3600 + int(minutes) * 60 + float(seconds),
        width=int(video.group(1)),
        height=int(video.group(2)),
        has_audio=bool(_AUDIO.search(text)),
    )
