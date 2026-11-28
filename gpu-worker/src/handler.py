"""
RunPod serverless handler for Atelier.

Input (sent by the Cloudflare API, see apps/api/src/lib/runpod.ts):
{
  "generation_id": "g_...",
  "model": "flux-schnell",
  "task": "txt2img" | "img2img" | "txt2vid" | "img2vid",
  "prompt": "...",
  "negative_prompt": "...",
  "params": {"width":1024,"height":1024,"steps":4,"guidance":0,"seed":123,"numImages":1,"frames":97,"fps":24},
  "input_image_url": "https://api.../media/uploads/..." | null,
  "output_prefix": "gen/g_.../"
}

Output:
{"outputs": [{"key": "gen/g_.../0.webp", "type": "image", "width": 1024, "height": 1024}, ...]}
or {"outputs": [{"key": ".../0.mp4", "type": "video", "thumbKey": ".../0.jpg", ...}]}
On failure: {"error": "..."}  (the API refunds credits)
"""
from __future__ import annotations

import io
import os
import tempfile
import time
import traceback

import requests
import runpod
from PIL import Image

import models
import storage

MAX_INPUT_BYTES = 12 * 1024 * 1024


def fetch_image(url: str) -> Image.Image:
    r = requests.get(url, timeout=30, stream=True)
    r.raise_for_status()
    data = r.raw.read(MAX_INPUT_BYTES + 1, decode_content=True)
    if len(data) > MAX_INPUT_BYTES:
        raise ValueError("Input image too large")
    img = Image.open(io.BytesIO(data))
    img.load()
    return img


def save_video(frames, fps: int) -> str:
    from diffusers.utils import export_to_video

    fd, path = tempfile.mkstemp(suffix=".mp4")
    os.close(fd)
    export_to_video(frames, path, fps=fps)
    return path


def handler(job):
    inp = job["input"]
    started = time.time()
    try:
        prefix = inp["output_prefix"]
        if not prefix.startswith("gen/"):
            raise ValueError("bad output_prefix")
        params = inp.get("params", {})
        image = fetch_image(inp["input_image_url"]) if inp.get("input_image_url") else None
        if inp["task"].startswith("img2") and image is None:
            raise ValueError("This task needs an input image")

        runpod.serverless.progress_update(job, {"stage": "loading"})
        result = models.run(inp["model"], inp["task"], inp["prompt"], inp.get("negative_prompt", ""), params, image)
        runpod.serverless.progress_update(job, {"stage": "uploading"})

        outputs = []
        if result.kind == "image":
            for i, img in enumerate(result.images or []):
                key = f"{prefix}{i}.webp"
                storage.put_image(key, img)
                outputs.append({"key": key, "type": "image", "width": img.width, "height": img.height})
        else:
            frames = result.frames or []
            path = save_video(frames, result.fps)
            try:
                key = f"{prefix}0.mp4"
                storage.put_file(key, path, "video/mp4")
            finally:
                os.remove(path)
            thumb_key = f"{prefix}0.jpg"
            storage.put_image(thumb_key, frames[0].convert("RGB"), fmt="JPEG", quality=85)
            outputs.append(
                {
                    "key": key,
                    "thumbKey": thumb_key,
                    "type": "video",
                    "width": frames[0].width,
                    "height": frames[0].height,
                }
            )

        return {"outputs": outputs, "seconds": round(time.time() - started, 2)}
    except Exception as e:  # noqa: BLE001 - report every failure back to the API
        traceback.print_exc()
        return {"error": f"{type(e).__name__}: {e}"[:500]}


if __name__ == "__main__":
    # Optional warm-up: pre-load a model at container start to cut first-request latency.
    preload = os.getenv("PRELOAD_MODEL")
    if preload:
        models.get_pipes(preload)
    runpod.serverless.start({"handler": handler})
