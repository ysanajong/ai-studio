"""Upload generated media straight to Cloudflare R2 via its S3-compatible API."""
from __future__ import annotations

import io
import os

import boto3
from botocore.config import Config

_client = None


def client():
    global _client
    if _client is None:
        _client = boto3.client(
            "s3",
            endpoint_url=f"https://{os.environ['R2_ACCOUNT_ID']}.r2.cloudflarestorage.com",
            aws_access_key_id=os.environ["R2_ACCESS_KEY_ID"],
            aws_secret_access_key=os.environ["R2_SECRET_ACCESS_KEY"],
            region_name="auto",
            config=Config(retries={"max_attempts": 5, "mode": "standard"}),
        )
    return _client


def bucket() -> str:
    return os.environ.get("R2_BUCKET", "ai-studio-media")


def put_bytes(key: str, data: bytes, content_type: str) -> None:
    client().put_object(Bucket=bucket(), Key=key, Body=data, ContentType=content_type)


def put_file(key: str, path: str, content_type: str) -> None:
    client().upload_file(path, bucket(), key, ExtraArgs={"ContentType": content_type})


def put_image(key: str, img, fmt: str = "WEBP", quality: int = 92) -> None:
    buf = io.BytesIO()
    img.save(buf, format=fmt, quality=quality)
    put_bytes(key, buf.getvalue(), f"image/{fmt.lower()}")
