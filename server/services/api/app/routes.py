"""HTTP routes for api. This file is yours: Covise created it once and never overwrites it.

Dependencies come from gen/deps.py and publishers from gen/messaging.py; both
update automatically when you change connections on the diagram.
"""
import secrets
from datetime import datetime
from typing import Annotated

from argon2 import PasswordHasher
from argon2.exceptions import VerifyMismatchError
from fastapi import APIRouter, HTTPException, Path, Query, Request, Response, status
from pydantic import BaseModel, ConfigDict, EmailStr, Field
from sqlalchemy import column, func, select, table, text
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import IntegrityError

from app import multipart
from app.models import Account, Comment, Like, UploadPart, Video
from gen.auth import create_token
from gen.deps import CacheRedis, CurrentUser, DbSession, VideosBucket
from gen.messaging import publish_transcode
from gen.resources import resources

router = APIRouter()
hasher = PasswordHasher()

CHUNK_BYTES = 8 * 1024 * 1024  # under the gateway's 10 MB body limit, over S3's 5 MiB part minimum
MAX_VIDEO_BYTES = 200 * 1024 * 1024
# This runs on one laptop with a nearly full disk and open signup: stop accepting
# uploads once the originals reach this much. Renditions need a few times more.
MAX_LIBRARY_BYTES = 2 * 1024 * 1024 * 1024
VideoId = Annotated[str, Path(pattern=r"^[A-Za-z0-9_-]{11}$")]

# The transcoder's table, which api only reads: a shared-database coupling, kept on purpose.
transcoder_jobs = table("jobs", column("video_id"), column("status"), column("duration_s"), schema="transcoder")


def no_store(response: Response) -> None:
    """Tell the gateway's cache (and browsers) never to keep this response."""
    response.headers["Cache-Control"] = "no-store"


@router.get("/")
async def index() -> dict[str, str]:
    return {"service": "api", "status": "ok"}


# ---------------------------------------------------------------- accounts


class SignupIn(BaseModel):
    email: EmailStr
    handle: str = Field(pattern=r"^[a-z0-9_]{3,40}$")
    password: str = Field(min_length=8, max_length=200)


class LoginIn(BaseModel):
    email: EmailStr
    password: str


# covise: public
@router.post("/signup", status_code=status.HTTP_201_CREATED)
async def signup(body: SignupIn, session: DbSession) -> dict[str, str]:
    account = Account(email=body.email.lower(), handle=body.handle, password_hash=hasher.hash(body.password))
    session.add(account)
    try:
        await session.commit()
    except IntegrityError:
        raise HTTPException(status.HTTP_409_CONFLICT, "email or handle already taken") from None
    return {"token": create_token(account.id, email=account.email), "handle": account.handle}


# covise: public
@router.post("/login")
async def login(body: LoginIn, session: DbSession) -> dict[str, str]:
    account = await session.scalar(select(Account).where(Account.email == body.email.lower()))
    try:
        if account is None:
            raise VerifyMismatchError
        hasher.verify(account.password_hash, body.password)
    except VerifyMismatchError:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "wrong email or password") from None
    return {"token": create_token(account.id, email=account.email), "handle": account.handle}


# ---------------------------------------------------------------- upload, in chunks


class VideoIn(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    description: str = Field(default="", max_length=5000)
    size_bytes: int = Field(gt=0, le=MAX_VIDEO_BYTES)
    content_type: str = Field(default="video/mp4", pattern=r"^video/[a-z0-9.+-]+$")


class UploadPlan(BaseModel):
    id: str
    chunk_bytes: int
    parts: int


@router.post("/videos", status_code=status.HTTP_201_CREATED)
async def create_video(body: VideoIn, session: DbSession, bucket: VideosBucket, user: CurrentUser) -> UploadPlan:
    """Step 1 of an upload: reserve an id and open an S3 multipart upload for the original."""
    used = await session.scalar(select(func.coalesce(func.sum(Video.size_bytes), 0)).where(Video.status != "failed"))
    if int(used or 0) + body.size_bytes > MAX_LIBRARY_BYTES:
        raise HTTPException(status.HTTP_507_INSUFFICIENT_STORAGE, "the library is full")
    video_id = secrets.token_urlsafe(8)  # 11 characters, like a YouTube id: unguessable, not sequential
    upload_id = await multipart.start(bucket, f"{video_id}/source", body.content_type)
    video = Video(
        id=video_id,
        owner_id=int(user.id),
        title=body.title,
        description=body.description,
        upload_id=upload_id,
        size_bytes=body.size_bytes,
    )
    session.add(video)
    await session.commit()
    return UploadPlan(id=video_id, chunk_bytes=CHUNK_BYTES, parts=-(-body.size_bytes // CHUNK_BYTES))


async def own_upload(session: DbSession, video_id: str, user: CurrentUser) -> Video:
    video = await session.get(Video, video_id)
    if video is None or video.owner_id != int(user.id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "video not found")
    if video.status != "uploading" or video.upload_id is None:
        raise HTTPException(status.HTTP_409_CONFLICT, f"upload already {video.status}")
    return video


@router.put("/videos/{video_id}/parts/{number}")
async def upload_part(
    video_id: VideoId,
    number: Annotated[int, Path(ge=1, le=10_000)],
    request: Request,
    session: DbSession,
    bucket: VideosBucket,
    user: CurrentUser,
) -> dict[str, int]:
    """Step 2, once per chunk, in any order, retried freely: the same part twice just overwrites it."""
    video = await own_upload(session, video_id, user)
    data = await request.body()
    expected_parts = -(-video.size_bytes // CHUNK_BYTES)
    if number > expected_parts or not data or len(data) > CHUNK_BYTES:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, f"parts are 1..{expected_parts}, at most {CHUNK_BYTES} bytes")
    if number < expected_parts and len(data) != CHUNK_BYTES:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, f"every part but the last is exactly {CHUNK_BYTES} bytes")
    etag = await multipart.put_part(bucket, f"{video_id}/source", video.upload_id, number, data)
    values = {"etag": etag, "size_bytes": len(data)}
    await session.execute(
        insert(UploadPart)
        .values(video_id=video_id, part_number=number, **values)
        .on_conflict_do_update(index_elements=[UploadPart.video_id, UploadPart.part_number], set_=values)
    )
    await session.commit()
    return {"part": number, "size": len(data)}


@router.get("/videos/{video_id}/parts")
async def received_parts(video_id: VideoId, session: DbSession, user: CurrentUser, response: Response) -> list[int]:
    """Resume after a dropped connection: the client sends only the parts missing from this list."""
    no_store(response)
    await own_upload(session, video_id, user)
    rows = await session.scalars(
        select(UploadPart.part_number).where(UploadPart.video_id == video_id).order_by(UploadPart.part_number)
    )
    return list(rows)


@router.post("/videos/{video_id}/complete", status_code=status.HTTP_202_ACCEPTED)
async def complete_upload(
    video_id: VideoId, session: DbSession, bucket: VideosBucket, user: CurrentUser
) -> dict[str, str]:
    """Step 3: stitch the parts into one object, then queue the transcode. 202: the work happens later."""
    video = await own_upload(session, video_id, user)
    parts = (
        await session.execute(
            select(UploadPart.part_number, UploadPart.etag, UploadPart.size_bytes)
            .where(UploadPart.video_id == video_id)
            .order_by(UploadPart.part_number)
        )
    ).all()
    expected_parts = -(-video.size_bytes // CHUNK_BYTES)
    if [p.part_number for p in parts] != list(range(1, expected_parts + 1)):
        raise HTTPException(status.HTTP_409_CONFLICT, "some parts are missing: see GET .../parts")
    if sum(p.size_bytes for p in parts) != video.size_bytes:
        raise HTTPException(status.HTTP_409_CONFLICT, "the parts do not add up to size_bytes")
    await multipart.complete(bucket, f"{video_id}/source", video.upload_id, [(p.part_number, p.etag) for p in parts])
    video.status, video.upload_id = "processing", None
    await session.commit()
    # Dual write: if the process dies right here the video stays "processing" forever.
    # The outbox delivery option on the api -> mq connection closes that gap.
    await publish_transcode({"video_id": video_id}, message_id=f"transcode:{video_id}")
    return {"id": video_id, "status": "processing"}


# ---------------------------------------------------------------- watching


class VideoOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    title: str
    description: str
    owner: str
    status: str
    created_at: datetime
    duration_s: float | None = None
    renditions: list[str] = []
    views: int = 0
    likes: int = 0
    error: str | None = None


async def refresh_status(session: DbSession, video: Video) -> dict[str, object]:
    """Read the transcoder's job row and copy a final status into our own table.

    This reads transcoder.jobs, a table api does not own: the shared-database
    coupling, kept on purpose. The alternative is the worker calling api over HTTP.
    """
    job = (
        await session.execute(
            text("SELECT status, duration_s, renditions, error FROM transcoder.jobs WHERE video_id = :id"),
            {"id": video.id},
        )
    ).mappings().first()
    if job is None:
        return {}
    if video.status == "processing" and job["status"] in ("ready", "failed"):
        video.status = job["status"]
        await session.commit()
    return dict(job)


@router.get("/videos/{video_id}")
async def get_video(video_id: VideoId, session: DbSession, cache: CacheRedis, response: Response) -> VideoOut:
    row = (
        await session.execute(
            select(Video, Account.handle).join(Account, Account.id == Video.owner_id).where(Video.id == video_id)
        )
    ).first()
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "video not found")
    video, handle = row
    job = await refresh_status(session, video)
    likes = await session.scalar(select(func.count()).select_from(Like).where(Like.video_id == video_id))
    views = await cache.get(f"{resources.cache_key_prefix}views:{video_id}")
    if video.status != "ready":
        no_store(response)  # a status poll must never be answered from the gateway's cache
    else:
        response.headers["Cache-Control"] = "public, max-age=10"  # short: views and likes change
    return VideoOut(
        id=video.id,
        title=video.title,
        description=video.description,
        owner=handle,
        status=video.status,
        created_at=video.created_at,
        duration_s=job.get("duration_s"),
        renditions=job.get("renditions") or [],
        views=int(views or 0),
        likes=likes or 0,
        error=job.get("error") if video.status == "failed" else None,
    )


class VideoCard(BaseModel):
    id: str
    title: str
    owner: str
    created_at: datetime
    views: int
    duration_s: float


async def cards(session: DbSession, cache: CacheRedis, ids: list[str] | None = None, q: str | None = None,
                limit: int = 100) -> list[VideoCard]:
    # Ready means the transcoder says so: api.videos.status is only brought up to date when
    # someone opens the watch page, and a video must reach the feed before anyone has.
    query = (
        select(Video.id, Video.title, Video.created_at, Account.handle, transcoder_jobs.c.duration_s)
        .join(Account, Account.id == Video.owner_id)
        .join(transcoder_jobs, transcoder_jobs.c.video_id == Video.id)
        .where(transcoder_jobs.c.status == "ready")
    )
    if ids is not None:
        query = query.where(Video.id.in_(ids))
    elif q:
        document = func.to_tsvector("english", Video.title + " " + Video.description)
        search = func.websearch_to_tsquery("english", q)
        query = query.where(document.op("@@")(search)).order_by(func.ts_rank(document, search).desc())
    else:
        query = query.order_by(Video.created_at.desc())
    rows = (await session.execute(query.limit(limit))).all()
    # One round trip for every counter, not one per video.
    keys = [f"{resources.cache_key_prefix}views:{r.id}" for r in rows]
    counts = await cache.mget(keys) if keys else []
    return [
        VideoCard(
            id=r.id,
            title=r.title,
            owner=r.handle,
            created_at=r.created_at,
            views=int(c or 0),
            duration_s=r.duration_s or 0,
        )
        for r, c in zip(rows, counts, strict=True)
    ]


@router.get("/videos")
async def list_videos(
    session: DbSession,
    cache: CacheRedis,
    response: Response,
    q: Annotated[str | None, Query(max_length=200)] = None,
) -> list[VideoCard]:
    """The home feed (newest first), or search results when q is given."""
    response.headers["Cache-Control"] = "public, max-age=15"
    return await cards(session, cache, q=q)


# covise: public
@router.post("/videos/{video_id}/views", status_code=status.HTTP_204_NO_CONTENT)
async def count_view(video_id: VideoId, cache: CacheRedis) -> None:
    """Counted in Redis, not Postgres: an INCR is microseconds and never locks a row."""
    prefix = resources.cache_key_prefix
    day = datetime.now().strftime("%Y%m%d")
    async with cache.pipeline(transaction=False) as pipe:
        pipe.incr(f"{prefix}views:{video_id}")
        pipe.zincrby(f"{prefix}trending:{day}", 1, video_id)
        pipe.expire(f"{prefix}trending:{day}", 3 * 86400)
        await pipe.execute()


@router.get("/trending")
async def trending(session: DbSession, cache: CacheRedis, response: Response) -> list[VideoCard]:
    """Most viewed today, from a Redis sorted set: the ranking is kept up to date as views arrive."""
    response.headers["Cache-Control"] = "public, max-age=30"
    day = datetime.now().strftime("%Y%m%d")
    ids = await cache.zrevrange(f"{resources.cache_key_prefix}trending:{day}", 0, 23)
    found = {c.id: c for c in await cards(session, cache, ids=ids)}
    return [found[i] for i in ids if i in found]


# ---------------------------------------------------------------- likes and comments


@router.put("/videos/{video_id}/like", status_code=status.HTTP_204_NO_CONTENT)
async def like(video_id: VideoId, session: DbSession, user: CurrentUser) -> None:
    """PUT, not POST: liking twice is the same as liking once."""
    await session.execute(
        insert(Like).values(account_id=int(user.id), video_id=video_id).on_conflict_do_nothing()
    )
    await session.commit()


@router.get("/videos/{video_id}/like")
async def liked(video_id: VideoId, session: DbSession, user: CurrentUser, response: Response) -> dict[str, bool]:
    no_store(response)
    return {"liked": await session.get(Like, (int(user.id), video_id)) is not None}


@router.delete("/videos/{video_id}/like", status_code=status.HTTP_204_NO_CONTENT)
async def unlike(video_id: VideoId, session: DbSession, user: CurrentUser) -> None:
    like_row = await session.get(Like, (int(user.id), video_id))
    if like_row is not None:
        await session.delete(like_row)
        await session.commit()


class CommentIn(BaseModel):
    body: str = Field(min_length=1, max_length=2000)


class CommentOut(BaseModel):
    id: int
    author: str
    body: str
    created_at: datetime


@router.get("/videos/{video_id}/comments")
async def list_comments(
    video_id: VideoId,
    session: DbSession,
    response: Response,
    before: int | None = None,
) -> list[CommentOut]:
    """Newest first, 50 at a time. Keyset pagination (?before=<id>), not OFFSET: page 500 is as fast as page 1."""
    response.headers["Cache-Control"] = "public, max-age=5"
    query = (
        select(Comment.id, Comment.body, Comment.created_at, Account.handle)
        .join(Account, Account.id == Comment.author_id)
        .where(Comment.video_id == video_id)
    )
    if before is not None:
        query = query.where(Comment.id < before)
    rows = (await session.execute(query.order_by(Comment.id.desc()).limit(50))).all()
    return [CommentOut(id=r.id, author=r.handle, body=r.body, created_at=r.created_at) for r in rows]


@router.post("/videos/{video_id}/comments", status_code=status.HTTP_201_CREATED)
async def add_comment(video_id: VideoId, body: CommentIn, session: DbSession, user: CurrentUser) -> dict[str, int]:
    if await session.get(Video, video_id) is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "video not found")
    comment = Comment(video_id=video_id, author_id=int(user.id), body=body.body)
    session.add(comment)
    await session.commit()
    return {"id": comment.id}
