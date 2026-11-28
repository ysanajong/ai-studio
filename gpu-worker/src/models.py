"""
Model registry for the GPU worker.

Each entry maps an Atelier model id (models.id in D1) to a loader + runner.
Pipelines are loaded lazily and cached; only one heavy pipeline stays resident at a
time so a single image can serve several models on one GPU.

To add a model: add a loader function, register it in REGISTRY, and insert a matching
row into the `models` table (apps/api/migrations).
"""
from __future__ import annotations

import gc
import os
from dataclasses import dataclass
from typing import Any, Callable

import torch
from PIL import Image

DEVICE = "cuda" if torch.cuda.is_available() else "cpu"
DTYPE = torch.bfloat16 if DEVICE == "cuda" else torch.float32
# Offload to CPU between layers on smaller GPUs (set ENABLE_CPU_OFFLOAD=1).
CPU_OFFLOAD = os.getenv("ENABLE_CPU_OFFLOAD", "0") == "1"


@dataclass
class Result:
    kind: str  # "image" | "video"
    images: list[Image.Image] | None = None  # for kind == image
    frames: list[Image.Image] | None = None  # for kind == video
    fps: int = 24


def _place(pipe):
    if CPU_OFFLOAD and DEVICE == "cuda":
        pipe.enable_model_cpu_offload()
    else:
        pipe.to(DEVICE)
    return pipe


def _gen(seed: int) -> torch.Generator:
    return torch.Generator(device="cpu").manual_seed(int(seed))


def _fit(img: Image.Image, w: int, h: int) -> Image.Image:
    """Center-crop & resize an input image to the requested size."""
    img = img.convert("RGB")
    src_ratio, dst_ratio = img.width / img.height, w / h
    if src_ratio > dst_ratio:
        nw = int(img.height * dst_ratio)
        left = (img.width - nw) // 2
        img = img.crop((left, 0, left + nw, img.height))
    else:
        nh = int(img.width / dst_ratio)
        top = (img.height - nh) // 2
        img = img.crop((0, top, img.width, top + nh))
    return img.resize((w, h), Image.LANCZOS)


# ---------------------------------------------------------------- FLUX.1 schnell
def load_flux_schnell():
    from diffusers import FluxPipeline

    return {"t2i": _place(FluxPipeline.from_pretrained("black-forest-labs/FLUX.1-schnell", torch_dtype=DTYPE))}


def run_flux_schnell(pipes, task, prompt, negative, p, image):
    out = pipes["t2i"](
        prompt=prompt,
        width=p["width"],
        height=p["height"],
        num_inference_steps=p["steps"],
        guidance_scale=0.0,
        max_sequence_length=256,
        num_images_per_prompt=p.get("numImages", 1),
        generator=_gen(p["seed"]),
    )
    return Result(kind="image", images=out.images)


# ---------------------------------------------------------------- SDXL
def load_sdxl():
    from diffusers import AutoPipelineForImage2Image, StableDiffusionXLPipeline

    t2i = StableDiffusionXLPipeline.from_pretrained(
        "stabilityai/stable-diffusion-xl-base-1.0", torch_dtype=torch.float16, variant="fp16", use_safetensors=True
    )
    t2i = _place(t2i)
    i2i = AutoPipelineForImage2Image.from_pipe(t2i)  # shares weights, no extra VRAM
    return {"t2i": t2i, "i2i": i2i}


def run_sdxl(pipes, task, prompt, negative, p, image):
    common = dict(
        prompt=prompt,
        negative_prompt=negative or None,
        num_inference_steps=p["steps"],
        guidance_scale=p["guidance"],
        num_images_per_prompt=p.get("numImages", 1),
        generator=_gen(p["seed"]),
    )
    if task == "img2img":
        out = pipes["i2i"](image=_fit(image, p["width"], p["height"]), strength=p.get("strength", 0.6), **common)
    else:
        out = pipes["t2i"](width=p["width"], height=p["height"], **common)
    return Result(kind="image", images=out.images)


# ---------------------------------------------------------------- Wan 2.1 T2V 1.3B
def load_wan_t2v_1_3b():
    from diffusers import AutoencoderKLWan, WanPipeline

    repo = "Wan-AI/Wan2.1-T2V-1.3B-Diffusers"
    vae = AutoencoderKLWan.from_pretrained(repo, subfolder="vae", torch_dtype=torch.float32)
    return {"t2v": _place(WanPipeline.from_pretrained(repo, vae=vae, torch_dtype=DTYPE))}


def run_wan_t2v_1_3b(pipes, task, prompt, negative, p, image):
    out = pipes["t2v"](
        prompt=prompt,
        negative_prompt=negative or None,
        width=p["width"],
        height=p["height"],
        num_frames=p["frames"],
        num_inference_steps=p["steps"],
        guidance_scale=p["guidance"],
        generator=_gen(p["seed"]),
        output_type="pil",
    )
    return Result(kind="video", frames=out.frames[0], fps=p.get("fps", 16))


# ---------------------------------------------------------------- LTX-Video
def load_ltx_video():
    from diffusers import LTXImageToVideoPipeline, LTXPipeline

    t2v = _place(LTXPipeline.from_pretrained("Lightricks/LTX-Video", torch_dtype=DTYPE))
    i2v = LTXImageToVideoPipeline.from_pipe(t2v)
    return {"t2v": t2v, "i2v": i2v}


LTX_NEGATIVE = "worst quality, inconsistent motion, blurry, jittery, distorted"


def run_ltx_video(pipes, task, prompt, negative, p, image):
    common = dict(
        prompt=prompt,
        negative_prompt=negative or LTX_NEGATIVE,
        width=p["width"],
        height=p["height"],
        num_frames=p["frames"],
        num_inference_steps=p["steps"],
        guidance_scale=p["guidance"],
        generator=_gen(p["seed"]),
        output_type="pil",
    )
    if task == "img2vid":
        out = pipes["i2v"](image=_fit(image, p["width"], p["height"]), **common)
    else:
        out = pipes["t2v"](**common)
    return Result(kind="video", frames=out.frames[0], fps=p.get("fps", 24))


# ---------------------------------------------------------------- registry
REGISTRY: dict[str, tuple[Callable[[], dict], Callable[..., Result]]] = {
    "flux-schnell": (load_flux_schnell, run_flux_schnell),
    "sdxl": (load_sdxl, run_sdxl),
    "wan-2.1-t2v-1.3b": (load_wan_t2v_1_3b, run_wan_t2v_1_3b),
    "ltx-video": (load_ltx_video, run_ltx_video),
}

_loaded: dict[str, Any] = {"id": None, "pipes": None}


def get_pipes(model_id: str):
    if model_id not in REGISTRY:
        raise ValueError(f"Unknown model '{model_id}'")
    if _loaded["id"] != model_id:
        # Evict whatever is resident to free VRAM before loading the next model.
        _loaded["id"], _loaded["pipes"] = None, None
        gc.collect()
        if torch.cuda.is_available():
            torch.cuda.empty_cache()
        _loaded["pipes"] = REGISTRY[model_id][0]()
        _loaded["id"] = model_id
    return _loaded["pipes"]


def run(model_id: str, task: str, prompt: str, negative: str, params: dict, image: Image.Image | None) -> Result:
    pipes = get_pipes(model_id)
    with torch.inference_mode():
        return REGISTRY[model_id][1](pipes, task, prompt, negative, params, image)
