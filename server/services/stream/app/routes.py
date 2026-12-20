"""HTTP routes for stream. This file is yours: Covise created it once and never overwrites it.

Serves HLS playlists, video segments and thumbnails out of object storage. The
gateway caches every 200 GET, so this service behaves like a CDN's origin: each
segment is fetched from S3 once per cache lifetime, not once per viewer.
"""
from typing import Annotated

from fastapi import APIRouter, HTTPException, Path, Response, status

from gen.deps import VideosBucket

router = APIRouter()

VideoId = Annotated[str, Path(pattern=r"^[A-Za-z0-9_-]{11}$")]
Rendition = Annotated[str, Path(pattern=r"^(1080|720|480|360|240)p$")]
SegmentFile = Annotated[str, Path(pattern=r"^(index\.m3u8|seg_\d{5}\.ts)$")]
VideoFile = Annotated[str, Path(pattern=r"^(master\.m3u8|thumb\.jpg)$")]

# Segments and thumbnails never change once written: cache them "forever".
IMMUTABLE = "public, max-age=31536000, immutable"
# Playlists of a finished (VOD) video never change either, but keep them shorter
# so a re-transcode shows up within a minute.
PLAYLIST = "public, max-age=60"


@router.get("/")
async def index() -> dict[str, str]:
    return {"service": "stream", "status": "ok"}


async def serve(bucket: VideosBucket, key: str) -> Response:
    found = await bucket.get(key)
    if found is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not found")
    data, content_type = found
    cache_control = PLAYLIST if key.endswith(".m3u8") else IMMUTABLE
    return Response(content=data, media_type=content_type, headers={"Cache-Control": cache_control})


@router.get("/videos/{video_id}/{name}")
async def video_file(video_id: VideoId, name: VideoFile, bucket: VideosBucket) -> Response:
    return await serve(bucket, f"{video_id}/{name}")


@router.get("/videos/{video_id}/{rendition}/{name}")
async def rendition_file(video_id: VideoId, rendition: Rendition, name: SegmentFile, bucket: VideosBucket) -> Response:
    return await serve(bucket, f"{video_id}/{rendition}/{name}")
