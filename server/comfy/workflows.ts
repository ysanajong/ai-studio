/**
 * Built-in ComfyUI workflow templates (API format), keyed by Atelier model id and task.
 * They only use ComfyUI core nodes, so no custom nodes are needed.
 *
 * Expected model files in ComfyUI/models/… (the Comfy-Org repackaged files on Hugging Face):
 *   sdxl          checkpoints/sd_xl_base_1.0.safetensors
 *   flux-schnell  checkpoints/flux1-schnell-fp8.safetensors            (all-in-one fp8 checkpoint)
 *   ltx-video     checkpoints/ltx-video-2b-v0.9.5.safetensors + text_encoders/t5xxl_fp16.safetensors
 *   wan 2.1 1.3B  diffusion_models/wan2.1_t2v_1.3B_fp16.safetensors
 *                 text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors + vae/wan_2.1_vae.safetensors
 * If your files are named differently, edit the names below (or use a custom workflow).
 *
 * Placeholders are documented in ./render.ts.
 */
import type { ApiWorkflow } from './render';

const n = (class_type: string, inputs: Record<string, unknown>) => ({ class_type, inputs });

/** Shared tail: decode frames → mp4. */
const videoOut = (samplesFrom: [string, number], vaeFrom: [string, number]): ApiWorkflow => ({
  decode: n('VAEDecode', { samples: samplesFrom, vae: vaeFrom }),
  video: n('CreateVideo', { images: ['decode', 0], fps: '{{fps}}' }),
  save: n('SaveVideo', { video: ['video', 0], filename_prefix: '{{filename_prefix}}', format: 'mp4', codec: 'h264' }),
});

// ---------------------------------------------------------------- SDXL
const sdxlBase: ApiWorkflow = {
  ckpt: n('CheckpointLoaderSimple', { ckpt_name: 'sd_xl_base_1.0.safetensors' }),
  pos: n('CLIPTextEncode', { text: '{{prompt}}', clip: ['ckpt', 1] }),
  neg: n('CLIPTextEncode', { text: '{{negative_prompt}}', clip: ['ckpt', 1] }),
  decode: n('VAEDecode', { samples: ['sampler', 0], vae: ['ckpt', 2] }),
  save: n('SaveImage', { images: ['decode', 0], filename_prefix: '{{filename_prefix}}' }),
};
const sdxlSampler = (latent: [string, number], denoise: string | number) =>
  n('KSampler', {
    model: ['ckpt', 0],
    positive: ['pos', 0],
    negative: ['neg', 0],
    latent_image: latent,
    seed: '{{seed}}',
    steps: '{{steps}}',
    cfg: '{{cfg}}',
    sampler_name: 'dpmpp_2m',
    scheduler: 'karras',
    denoise,
  });

// ---------------------------------------------------------------- LTX-Video
/** LTX graph; `latent` and `cond` are where the latent / conditioning come from (differs for img2vid). */
const ltx = (latent: [string, number], cond: string, extra: ApiWorkflow): ApiWorkflow => ({
  ckpt: n('CheckpointLoaderSimple', { ckpt_name: 'ltx-video-2b-v0.9.5.safetensors' }),
  t5: n('CLIPLoader', { clip_name: 't5xxl_fp16.safetensors', type: 'ltxv' }),
  pos: n('CLIPTextEncode', { text: '{{prompt}}', clip: ['t5', 0] }),
  neg: n('CLIPTextEncode', {
    text: '{{negative_prompt}}, worst quality, inconsistent motion, blurry, jittery, distorted',
    clip: ['t5', 0],
  }),
  ksel: n('KSamplerSelect', { sampler_name: 'euler' }),
  sched: n('LTXVScheduler', { steps: '{{steps}}', max_shift: 2.05, base_shift: 0.95, stretch: true, terminal: 0.1, latent }),
  sample: n('SamplerCustom', {
    model: ['ckpt', 0],
    add_noise: true,
    noise_seed: '{{seed}}',
    cfg: '{{cfg}}',
    positive: [cond, 0],
    negative: [cond, 1],
    sampler: ['ksel', 0],
    sigmas: ['sched', 0],
    latent_image: latent,
  }),
  ...videoOut(['sample', 0], ['ckpt', 2]),
  ...extra,
});

export const WORKFLOWS: Record<string, Partial<Record<string, ApiWorkflow>>> = {
  sdxl: {
    txt2img: {
      ...sdxlBase,
      latent: n('EmptyLatentImage', { width: '{{width}}', height: '{{height}}', batch_size: '{{batch_size}}' }),
      sampler: sdxlSampler(['latent', 0], 1),
    },
    img2img: {
      ...sdxlBase,
      load: n('LoadImage', { image: '{{input_image}}' }),
      scale: n('ImageScale', { image: ['load', 0], upscale_method: 'lanczos', width: '{{width}}', height: '{{height}}', crop: 'center' }),
      encode: n('VAEEncode', { pixels: ['scale', 0], vae: ['ckpt', 2] }),
      latent: n('RepeatLatentBatch', { samples: ['encode', 0], amount: '{{batch_size}}' }),
      sampler: sdxlSampler(['latent', 0], '{{denoise}}'),
    },
  },

  'flux-schnell': {
    txt2img: {
      ckpt: n('CheckpointLoaderSimple', { ckpt_name: 'flux1-schnell-fp8.safetensors' }),
      pos: n('CLIPTextEncode', { text: '{{prompt}}', clip: ['ckpt', 1] }),
      neg: n('CLIPTextEncode', { text: '', clip: ['ckpt', 1] }),
      latent: n('EmptySD3LatentImage', { width: '{{width}}', height: '{{height}}', batch_size: '{{batch_size}}' }),
      sampler: n('KSampler', {
        model: ['ckpt', 0],
        positive: ['pos', 0],
        negative: ['neg', 0],
        latent_image: ['latent', 0],
        seed: '{{seed}}',
        steps: '{{steps}}',
        cfg: 1, // schnell is guidance-distilled
        sampler_name: 'euler',
        scheduler: 'simple',
        denoise: 1,
      }),
      decode: n('VAEDecode', { samples: ['sampler', 0], vae: ['ckpt', 2] }),
      save: n('SaveImage', { images: ['decode', 0], filename_prefix: '{{filename_prefix}}' }),
    },
  },

  'ltx-video': {
    txt2vid: ltx(['latent', 0], 'cond', {
      latent: n('EmptyLTXVLatentVideo', { width: '{{width}}', height: '{{height}}', length: '{{frames}}', batch_size: 1 }),
      cond: n('LTXVConditioning', { positive: ['pos', 0], negative: ['neg', 0], frame_rate: '{{fps}}' }),
    }),
    img2vid: ltx(['i2v', 2], 'cond', {
      load: n('LoadImage', { image: '{{input_image}}' }),
      i2v: n('LTXVImgToVideo', {
        positive: ['pos', 0],
        negative: ['neg', 0],
        vae: ['ckpt', 2],
        image: ['load', 0],
        width: '{{width}}',
        height: '{{height}}',
        length: '{{frames}}',
        batch_size: 1,
        strength: 1,
      }),
      cond: n('LTXVConditioning', { positive: ['i2v', 0], negative: ['i2v', 1], frame_rate: '{{fps}}' }),
    }),
  },

  'wan-2.1-t2v-1.3b': {
    txt2vid: {
      unet: n('UNETLoader', { unet_name: 'wan2.1_t2v_1.3B_fp16.safetensors', weight_dtype: 'default' }),
      shift: n('ModelSamplingSD3', { model: ['unet', 0], shift: 8 }),
      clip: n('CLIPLoader', { clip_name: 'umt5_xxl_fp8_e4m3fn_scaled.safetensors', type: 'wan' }),
      vae: n('VAELoader', { vae_name: 'wan_2.1_vae.safetensors' }),
      pos: n('CLIPTextEncode', { text: '{{prompt}}', clip: ['clip', 0] }),
      neg: n('CLIPTextEncode', { text: '{{negative_prompt}}', clip: ['clip', 0] }),
      latent: n('EmptyHunyuanLatentVideo', { width: '{{width}}', height: '{{height}}', length: '{{frames}}', batch_size: 1 }),
      sampler: n('KSampler', {
        model: ['shift', 0],
        positive: ['pos', 0],
        negative: ['neg', 0],
        latent_image: ['latent', 0],
        seed: '{{seed}}',
        steps: '{{steps}}',
        cfg: '{{cfg}}',
        sampler_name: 'uni_pc',
        scheduler: 'simple',
        denoise: 1,
      }),
      ...videoOut(['sampler', 0], ['vae', 0]),
    },
  },
};
