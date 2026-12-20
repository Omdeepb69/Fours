"""S3 multipart upload: a big file sent as numbered parts, stitched together by S3 at the end.

gen/storage.py's Bucket covers whole objects. These calls use its boto3 client and
wrap each one in a client span, so they show on the api -> media connection live.
"""
import asyncio
from collections.abc import Callable
from typing import Any

from gen.storage import Bucket
from gen.telemetry import client_span

MIN_PART_BYTES = 5 * 1024 * 1024  # S3's rule: every part except the last is at least 5 MiB


async def _call(bucket: Bucket, operation: str, method: Callable[..., Any], **kwargs: Any) -> Any:
    attributes = {"rpc.system": "aws-api", "rpc.service": "S3", "rpc.method": operation, "aws.s3.bucket": bucket.name}
    with client_span(f"S3.{operation}", bucket.peer, attributes):
        return await asyncio.to_thread(method, Bucket=bucket.name, **kwargs)


async def start(bucket: Bucket, key: str, content_type: str) -> str:
    response = await _call(
        bucket, "CreateMultipartUpload", bucket.client.create_multipart_upload, Key=key, ContentType=content_type
    )
    return str(response["UploadId"])


async def put_part(bucket: Bucket, key: str, upload_id: str, number: int, data: bytes) -> str:
    response = await _call(
        bucket, "UploadPart", bucket.client.upload_part, Key=key, UploadId=upload_id, PartNumber=number, Body=data
    )
    return str(response["ETag"])


async def complete(bucket: Bucket, key: str, upload_id: str, parts: list[tuple[int, str]]) -> None:
    await _call(
        bucket,
        "CompleteMultipartUpload",
        bucket.client.complete_multipart_upload,
        Key=key,
        UploadId=upload_id,
        MultipartUpload={"Parts": [{"PartNumber": n, "ETag": etag} for n, etag in parts]},
    )


async def abort(bucket: Bucket, key: str, upload_id: str) -> None:
    await _call(bucket, "AbortMultipartUpload", bucket.client.abort_multipart_upload, Key=key, UploadId=upload_id)
