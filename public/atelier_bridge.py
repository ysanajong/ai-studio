#!/usr/bin/env python3
"""
Atelier ⇄ ComfyUI bridge.

Runs next to a ComfyUI instance and connects it to Atelier. It *pulls* jobs over outbound HTTPS,
so ComfyUI never needs to be reachable from the internet (no port forwarding, no tunnel).

    python atelier_bridge.py --server https://your-atelier.com --token atb_xxx
    python atelier_bridge.py --server http://localhost:5173 --token atb_xxx --comfy http://127.0.0.1:8188

Standard library only (Python 3.9+). If Pillow / PyAV are importable (they are inside ComfyUI's own
Python environment) the bridge also reports image sizes and makes video thumbnails.

Flow per job:  claim -> (upload input image to ComfyUI) -> POST /prompt -> poll /history while
heartbeating -> download outputs via /view -> upload each to Atelier -> complete (or fail).
A cancel in Atelier is seen on the next heartbeat and interrupts ComfyUI.
"""
from __future__ import annotations

import argparse
import io
import json
import os
import signal
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid

VERSION = "1.0.0"
HEARTBEAT_EVERY = 10  # seconds
IMAGE_EXT = {"png", "jpg", "jpeg", "webp", "gif"}
VIDEO_EXT = {"mp4", "webm", "mov"}
MIME = {
    "png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg", "webp": "image/webp", "gif": "image/gif",
    "mp4": "video/mp4", "webm": "video/webm", "mov": "video/quicktime",
}

stop = False


class Released(Exception):
    """The bridge is stopping: hand the job back to Atelier's queue instead of failing it."""


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


class HttpError(Exception):
    def __init__(self, status: int, body: str):
        super().__init__(f"HTTP {status}: {body[:300]}")
        self.status = status
        self.body = body


def http(method: str, url: str, *, data: bytes | None = None, headers: dict | None = None, timeout: float = 60):
    req = urllib.request.Request(url, data=data, method=method, headers={"User-Agent": f"atelier-bridge/{VERSION}", **(headers or {})})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, r.read(), r.headers
    except urllib.error.HTTPError as e:
        raise HttpError(e.code, e.read().decode("utf-8", "replace")) from None


# ---------------------------------------------------------------- Atelier API
class Atelier:
    def __init__(self, server: str, token: str):
        self.base = server.rstrip("/") + "/api/bridge"
        self.auth = {"Authorization": f"Bearer {token}"}

    def _json(self, method, path, body=None, timeout=60):
        data = json.dumps(body).encode() if body is not None else None
        hdrs = {**self.auth, **({"Content-Type": "application/json"} if data else {})}
        status, raw, _ = http(method, self.base + path, data=data, headers=hdrs, timeout=timeout)
        return status, (json.loads(raw) if raw else None)

    def claim(self, info):
        status, body = self._json("POST", "/claim", {"info": info}, timeout=45)
        return body["job"] if status == 200 and body else None

    def heartbeat(self, job_id) -> bool:
        """Returns True if the job was canceled in Atelier."""
        _, body = self._json("POST", f"/jobs/{job_id}/heartbeat", {})
        return bool(body and body.get("canceled"))

    def upload(self, job_id, name, data: bytes, mime: str):
        _, raw, _ = http("PUT", f"{self.base}/jobs/{job_id}/files/{name}", data=data,
                         headers={**self.auth, "Content-Type": mime}, timeout=600)
        return json.loads(raw)

    def complete(self, job_id, outputs):
        self._json("POST", f"/jobs/{job_id}/complete", {"outputs": outputs})

    def release(self, job_id):
        try:
            self._json("POST", f"/jobs/{job_id}/release", {})
        except Exception as e:  # noqa: BLE001
            log("could not release job:", e)

    def fail(self, job_id, error: str):
        try:
            self._json("POST", f"/jobs/{job_id}/fail", {"error": error[:480]})
        except Exception as e:  # noqa: BLE001
            log("could not report failure:", e)


# ---------------------------------------------------------------- ComfyUI API
class Comfy:
    def __init__(self, base: str):
        self.base = base.rstrip("/")
        self.client_id = str(uuid.uuid4())

    def system_stats(self):
        _, raw, _ = http("GET", self.base + "/system_stats", timeout=5)
        return json.loads(raw)

    def upload_image(self, data: bytes, filename: str) -> str:
        boundary = uuid.uuid4().hex
        body = io.BytesIO()
        for name, value in (("overwrite", "true"), ("type", "input")):
            body.write(f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"\r\n\r\n{value}\r\n'.encode())
        body.write(f'--{boundary}\r\nContent-Disposition: form-data; name="image"; filename="{filename}"\r\n'
                   f"Content-Type: application/octet-stream\r\n\r\n".encode())
        body.write(data)
        body.write(f"\r\n--{boundary}--\r\n".encode())
        _, raw, _ = http("POST", self.base + "/upload/image", data=body.getvalue(),
                         headers={"Content-Type": f"multipart/form-data; boundary={boundary}"})
        res = json.loads(raw)
        return f"{res['subfolder']}/{res['name']}" if res.get("subfolder") else res["name"]

    def queue(self, workflow) -> str:
        try:
            _, raw, _ = http("POST", self.base + "/prompt", data=json.dumps({"prompt": workflow, "client_id": self.client_id}).encode(),
                             headers={"Content-Type": "application/json"})
        except HttpError as e:
            raise RuntimeError(describe_prompt_error(e.body)) from None
        return json.loads(raw)["prompt_id"]

    def history(self, prompt_id):
        _, raw, _ = http("GET", f"{self.base}/history/{prompt_id}", timeout=15)
        return json.loads(raw).get(prompt_id)

    def interrupt(self, prompt_id):
        for path, body in (("/queue", {"delete": [prompt_id]}), ("/interrupt", {"prompt_id": prompt_id})):
            try:
                http("POST", self.base + path, data=json.dumps(body).encode(), headers={"Content-Type": "application/json"}, timeout=10)
            except Exception:  # noqa: BLE001
                pass

    def view(self, f) -> bytes:
        q = urllib.parse.urlencode({"filename": f["filename"], "subfolder": f.get("subfolder", ""), "type": f.get("type", "output")})
        _, raw, _ = http("GET", f"{self.base}/view?{q}", timeout=300)
        return raw


def describe_prompt_error(body: str) -> str:
    """Turn ComfyUI's validation error JSON into one readable line."""
    try:
        err = json.loads(body)
    except ValueError:
        return body[:400]
    parts = [err.get("error", {}).get("message", "Invalid workflow")]
    for node_id, ne in (err.get("node_errors") or {}).items():
        for e in ne.get("errors", [])[:2]:
            parts.append(f"node {node_id} ({ne.get('class_type')}): {e.get('message')} {e.get('details', '')}".strip())
    return " | ".join(parts)[:480]


def replace_placeholder(obj, placeholder: str, value):
    if isinstance(obj, str):
        return value if obj == placeholder else obj.replace(placeholder, str(value))
    if isinstance(obj, list):
        return [replace_placeholder(x, placeholder, value) for x in obj]
    if isinstance(obj, dict):
        return {k: replace_placeholder(v, placeholder, value) for k, v in obj.items()}
    return obj


def image_size(data: bytes):
    try:
        from PIL import Image  # available in ComfyUI's environment
        with Image.open(io.BytesIO(data)) as im:
            return im.width, im.height
    except Exception:  # noqa: BLE001
        return None, None


def video_thumb(data: bytes):
    """First frame as JPEG via PyAV (bundled with ComfyUI). Returns (jpeg_bytes, w, h) or None."""
    try:
        import av  # noqa: PLC0415
        with av.open(io.BytesIO(data)) as container:
            frame = next(container.decode(video=0))
            img = frame.to_image().convert("RGB")
            buf = io.BytesIO()
            img.save(buf, format="JPEG", quality=85)
            return buf.getvalue(), img.width, img.height
    except Exception:  # noqa: BLE001
        return None


# ---------------------------------------------------------------- job runner
def run_job(atelier: Atelier, comfy: Comfy, job):
    jid = job["id"]
    log(f"job {jid}: {job.get('model')} / {job.get('task')}")
    workflow = job["workflow"]

    if job.get("input_image_url"):
        _, data, _ = http("GET", job["input_image_url"], timeout=60)
        name = comfy.upload_image(data, f"atelier_{jid}.png")
        workflow = replace_placeholder(workflow, "{{input_image}}", name)

    prompt_id = comfy.queue(workflow)
    last_beat = 0.0
    while True:
        if stop:
            comfy.interrupt(prompt_id)
            raise Released()
        if time.time() - last_beat > HEARTBEAT_EVERY:
            last_beat = time.time()
            if atelier.heartbeat(jid):
                log(f"job {jid}: canceled in Atelier, interrupting ComfyUI")
                comfy.interrupt(prompt_id)
                return
        entry = comfy.history(prompt_id)
        if entry and entry.get("status", {}).get("completed") is not None and (
            entry["status"].get("completed") or entry["status"].get("status_str") == "error"
        ):
            break
        time.sleep(1)

    status = entry.get("status", {})
    if status.get("status_str") == "error":
        msg = "Workflow failed"
        for event, data in status.get("messages", []):
            if event == "execution_error":
                msg = f"{data.get('node_type')}: {data.get('exception_message', '').strip()}"
        raise RuntimeError(msg)

    files = []
    for node_out in entry.get("outputs", {}).values():
        for items in node_out.values():
            if isinstance(items, list):
                files += [f for f in items if isinstance(f, dict) and f.get("filename") and f.get("type") == "output"]

    outputs = []
    for i, f in enumerate(files[:16]):
        ext = f["filename"].rsplit(".", 1)[-1].lower()
        if ext not in IMAGE_EXT | VIDEO_EXT:
            continue
        data = comfy.view(f)
        kind = "video" if ext in VIDEO_EXT else "image"
        up = atelier.upload(jid, f"{i}.{ext}", data, MIME[ext])
        out = {"key": up["key"], "type": kind}
        if kind == "image":
            out["width"], out["height"] = image_size(data)
        else:
            thumb = video_thumb(data)
            if thumb:
                t = atelier.upload(jid, f"{i}_thumb.jpg", thumb[0], "image/jpeg")
                out.update(thumbKey=t["key"], width=thumb[1], height=thumb[2])
        outputs.append(out)
        atelier.heartbeat(jid)

    atelier.complete(jid, outputs)
    log(f"job {jid}: done ({len(outputs)} output{'s' if len(outputs) != 1 else ''})")


def main():
    global stop
    ap = argparse.ArgumentParser(description="Connect a local ComfyUI to Atelier")
    ap.add_argument("--server", default=os.getenv("ATELIER_SERVER"), help="Atelier URL, e.g. https://atelier.example.com")
    ap.add_argument("--token", default=os.getenv("ATELIER_BRIDGE_TOKEN"), help="bridge token (atb_...) from Atelier → Settings")
    ap.add_argument("--comfy", default=os.getenv("COMFYUI_URL", "http://127.0.0.1:8188"), help="ComfyUI URL")
    args = ap.parse_args()
    if not args.server or not args.token:
        ap.error("--server and --token are required (or set ATELIER_SERVER / ATELIER_BRIDGE_TOKEN)")

    def on_signal(*_):
        global stop
        stop = True
        log("stopping after the current step…")

    signal.signal(signal.SIGINT, on_signal)
    signal.signal(signal.SIGTERM, on_signal)

    atelier, comfy = Atelier(args.server, args.token), Comfy(args.comfy)
    log(f"atelier-bridge {VERSION}: {args.comfy} ⇄ {args.server}")
    backoff, comfy_was_up = 2, None
    while not stop:
        # Only ask for work while ComfyUI is actually up, so Atelier shows us offline otherwise.
        try:
            stats = comfy.system_stats()
            dev = (stats.get("devices") or [{}])[0]
            info = {"bridge": VERSION, "comfyui": stats.get("system", {}).get("comfyui_version"),
                    "device": dev.get("name"), "vram_gb": round((dev.get("vram_total") or 0) / 2**30, 1)}
            if comfy_was_up is not True:
                log(f"ComfyUI is up ({info['device']})")
            comfy_was_up = True
        except Exception as e:  # noqa: BLE001
            if comfy_was_up is not False:
                log(f"waiting for ComfyUI at {args.comfy} ({e})")
            comfy_was_up = False
            time.sleep(5)
            continue

        try:
            job = atelier.claim(info)
            backoff = 2
        except HttpError as e:
            if e.status == 401:
                sys.exit("Atelier rejected the token (revoked or wrong). Create a new one in Settings.")
            log("claim failed:", e)
            time.sleep(backoff)
            backoff = min(backoff * 2, 60)
            continue
        except Exception as e:  # noqa: BLE001 - network blips
            log("server unreachable:", e)
            time.sleep(backoff)
            backoff = min(backoff * 2, 60)
            continue

        if not job:
            continue
        if stop:  # shutdown began while we were long-polling
            atelier.release(job["id"])
            break
        try:
            run_job(atelier, comfy, job)
        except Released:
            log(f"job {job['id']}: returned to the queue")
            atelier.release(job["id"])
        except Exception as e:  # noqa: BLE001
            log(f"job {job['id']} failed: {e}")
            atelier.fail(job["id"], str(e))


if __name__ == "__main__":
    main()
