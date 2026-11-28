import { Hono } from 'hono';
import type { AppEnv, GenerationRow, ModelRow } from '../types';
import { requireUser } from '../lib/auth';
import { spendCredits } from '../lib/credits';
import { applyStatus, cancelJob, expireStaleBridgeJobs, failGeneration, fetchStatus, submitJob } from '../lib/runpod';
import { GEN_SELECT, serializeGeneration, type GenWithAuthor } from '../lib/serialize';
import { absUrl, bad, clamp, id, json, now, snap } from '../lib/util';
import { fillWorkflow, needsInputImage, validateApiWorkflow, type ApiWorkflow } from '../comfy/render';
import { WORKFLOWS } from '../comfy/workflows';
import { bridgeOnline } from './bridge';

const gens = new Hono<AppEnv>();

interface CreateBody {
  modelId: string;
  task?: string;
  prompt: string;
  negativePrompt?: string;
  inputKey?: string;
  isPublic?: boolean;
  params?: Record<string, unknown>;
  /** 'cloud' (default): Atelier's GPUs, costs credits. 'mine': the user's own ComfyUI via their bridge, free. */
  target?: 'cloud' | 'mine';
  /** Custom ComfyUI API-format workflow (model "comfyui-custom", target "mine" only). */
  workflow?: unknown;
  /** Kind for custom workflows (image | video). */
  kind?: 'image' | 'video';
}

/** Validate & normalise user params against the model's defaults and limits. Returns params + credit cost. */
function buildParams(model: ModelRow, raw: Record<string, unknown> = {}) {
  const d = json<Record<string, number>>(model.default_params, {});
  const l = json<Record<string, number>>(model.limits, {});
  const p: Record<string, number> = {
    width: snap(clamp(raw.width, 256, l.maxWidth ?? 1024, d.width ?? 1024), 16),
    height: snap(clamp(raw.height, 256, l.maxHeight ?? 1024, d.height ?? 1024), 16),
    steps: Math.round(clamp(raw.steps, 1, l.maxSteps ?? 50, d.steps ?? 30)),
    guidance: clamp(raw.guidance, 0, 20, d.guidance ?? 5),
    seed: Math.floor(clamp(raw.seed, 0, 2 ** 32 - 1, Math.floor(Math.random() * 2 ** 32))),
  };
  let units = 1;
  if (model.kind === 'image') {
    p.numImages = Math.round(clamp(raw.numImages, 1, l.maxImages ?? 4, 1));
    if (d.strength !== undefined) p.strength = clamp(raw.strength, 0.05, 1, d.strength);
    units = p.numImages;
  } else {
    const maxFrames = l.maxFrames ?? d.frames ?? 81;
    // Video models want frame counts of the form 8k+1
    p.frames = Math.round((clamp(raw.frames, 9, maxFrames, d.frames ?? 81) - 1) / 8) * 8 + 1;
    p.fps = Math.round(clamp(raw.fps, 8, 30, d.fps ?? 24));
    units = Math.max(1, Math.ceil(p.frames / (d.frames ?? p.frames)));
  }
  // Price scales with pixel count relative to the model's default resolution.
  const pixelFactor = (p.width * p.height) / ((d.width ?? 1024) * (d.height ?? 1024));
  // 10% tolerance so aspect-ratio rounding at the default area doesn't bump the price.
  const cost = Math.max(1, Math.ceil(model.cost * units * (pixelFactor <= 1.1 ? 1 : pixelFactor)));
  return { params: p, cost };
}

gens.post('/estimate', async (c) => {
  const body = await c.req.json<CreateBody>();
  const model = await c.env.DB.prepare('SELECT * FROM models WHERE id = ? AND enabled = 1').bind(body.modelId).first<ModelRow>();
  if (!model) bad('Unknown model', 404);
  const { params, cost } = buildParams(model, body.params);
  return c.json({ params, cost });
});

gens.post('/', async (c) => {
  const user = requireUser(c);
  const body = await c.req.json<CreateBody>();
  const prompt = body.prompt?.trim() ?? '';
  if (!prompt || prompt.length > 2000) bad('Prompt must be 1-2000 characters');

  const model = await c.env.DB.prepare('SELECT * FROM models WHERE id = ? AND enabled = 1').bind(body.modelId).first<ModelRow>();
  if (!model) bad('Unknown model', 404);
  const target = body.target === 'mine' ? 'mine' : 'cloud';
  const isCustom = model.id === 'comfyui-custom';
  const tasks = json<string[]>(model.tasks, []);
  const task = isCustom
    ? 'custom'
    : (body.task ?? (body.inputKey ? tasks.find((t) => t.startsWith('img2')) : tasks.find((t) => t.startsWith('txt2'))));
  if (!task || !tasks.includes(task)) bad(`Model does not support ${body.task ?? 'this task'}`);

  // Route: RunPod, the operator's ComfyUI pool, or the user's own ComfyUI.
  const useComfy = target === 'mine' || model.backend === 'comfyui';
  let workflow: ApiWorkflow | null = null;
  if (useComfy) {
    if (isCustom) {
      if (target !== 'mine') bad('Custom workflows can only run on your own ComfyUI');
      if (JSON.stringify(body.workflow ?? null).length > 512_000) bad('Workflow is too large (max 512KB)', 413);
      const err = validateApiWorkflow(body.workflow);
      if (err) bad(err);
      workflow = body.workflow as ApiWorkflow;
    } else {
      workflow = WORKFLOWS[model.id]?.[task] ?? null;
      if (!workflow) bad(`${model.name} can't run ${task} on ComfyUI yet`);
    }
    if (!(await bridgeOnline(c.env, target === 'mine' ? user.id : null))) {
      bad(
        target === 'mine'
          ? 'Your ComfyUI is not connected. Start atelier_bridge.py on your machine and try again.'
          : 'The GPU pool is offline right now, please try again shortly.',
        503,
      );
    }
  }

  const wantsInput = task.startsWith('img2') || (!!workflow && needsInputImage(workflow));
  if (wantsInput) {
    if (!body.inputKey?.startsWith(`uploads/${user.id}/`)) bad('An uploaded input image is required');
    if (!(await c.env.MEDIA.head(body.inputKey))) bad('Input image not found');
  }

  // No cron needed: clear this user's dead ComfyUI jobs before counting active ones.
  await expireStaleBridgeJobs(c.env, user.id);
  const active = await c.env.DB.prepare(
    "SELECT COUNT(*) AS n FROM generations WHERE user_id = ? AND status IN ('queued','running')",
  )
    .bind(user.id)
    .first<{ n: number }>();
  if ((active?.n ?? 0) >= Number(c.env.MAX_ACTIVE_JOBS || 4)) bad('Too many jobs in progress, wait for one to finish', 429);

  const built = buildParams(model, body.params);
  const params = built.params;
  const cost = target === 'mine' ? 0 : built.cost; // own hardware is free
  const genId = id('g_');
  if (cost > 0 && !(await spendCredits(c.env, user.id, cost, genId))) bad(`Not enough credits (${cost} required)`, 402);

  const kind = isCustom ? (body.kind === 'video' ? 'video' : 'image') : model.kind;
  const inputKey = wantsInput ? body.inputKey! : null;
  let jobPayload: string | null = null;
  if (workflow) {
    jobPayload = JSON.stringify({
      workflow: fillWorkflow(workflow, {
        prompt,
        negative_prompt: body.negativePrompt?.trim().slice(0, 2000) ?? '',
        seed: params.seed,
        steps: params.steps,
        cfg: params.guidance,
        width: params.width,
        height: params.height,
        batch_size: params.numImages ?? 1,
        denoise: params.strength ?? 1,
        frames: params.frames ?? 1,
        fps: params.fps ?? 24,
        filename_prefix: `atelier/${genId}`,
      }),
      input_image_url: inputKey ? absUrl(c.env.APP_URL, `/media/${inputKey}`) : null,
      output_prefix: `gen/${genId}/`,
    });
  }

  const gen: GenerationRow = {
    id: genId,
    user_id: user.id,
    model_id: model.id,
    kind,
    task,
    status: 'queued',
    prompt,
    negative_prompt: body.negativePrompt?.trim().slice(0, 2000) ?? '',
    params: JSON.stringify(params),
    input_key: inputKey,
    outputs: '[]',
    runpod_job_id: null,
    cost,
    refunded: 0,
    error: null,
    is_public: body.isPublic === false ? 0 : 1,
    like_count: 0,
    created_at: now(),
    started_at: null,
    completed_at: null,
    backend: useComfy ? 'comfyui' : 'runpod',
    bridge_user_id: target === 'mine' ? user.id : null,
    bridge_id: null,
    job_payload: jobPayload,
    heartbeat_at: null,
  };
  await c.env.DB.prepare(
    `INSERT INTO generations (id,user_id,model_id,kind,task,status,prompt,negative_prompt,params,input_key,cost,is_public,created_at,
                              backend,bridge_user_id,job_payload)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  )
    .bind(gen.id, gen.user_id, gen.model_id, gen.kind, gen.task, gen.status, gen.prompt, gen.negative_prompt, gen.params, gen.input_key, gen.cost, gen.is_public, gen.created_at,
      gen.backend, gen.bridge_user_id, gen.job_payload)
    .run();

  // ComfyUI jobs stay queued; a bridge agent pulls them (see routes/bridge.ts).
  if (useComfy) return c.json(await loadGen(c.env, genId, user.id, true), 201);

  try {
    const jobId = await submitJob(c.env, gen, model);
    await c.env.DB.prepare('UPDATE generations SET runpod_job_id = ? WHERE id = ?').bind(jobId, genId).run();
  } catch (e) {
    console.error('submit failed', e);
    await failGeneration(c.env, genId, 'Could not reach the GPU backend');
    bad('GPU backend unavailable, please try again', 503);
  }

  return c.json(await loadGen(c.env, genId, user.id, true), 201);
});

async function loadGen(env: AppEnv['Bindings'], genId: string, viewerId: string | null, owner = false) {
  const g = await env.DB.prepare(`${GEN_SELECT} WHERE g.id = ?2`).bind(viewerId ?? '', genId).first<GenWithAuthor>();
  if (!g) bad('Not found', 404);
  return serializeGeneration(g, { owner: owner || g.user_id === viewerId });
}

/** Current user's library. ?status=active returns only in-flight jobs (for the studio's live queue). */
gens.get('/', async (c) => {
  const user = requireUser(c);
  await expireStaleBridgeJobs(c.env, user.id);
  const limit = clamp(c.req.query('limit'), 1, 100, 40);
  const before = Number(c.req.query('before')) || Number.MAX_SAFE_INTEGER;
  const kind = c.req.query('kind');
  let sql = `${GEN_SELECT} WHERE g.user_id = ?1 AND g.created_at < ?2`;
  if (c.req.query('status') === 'active') sql += " AND g.status IN ('queued','running')";
  if (kind === 'image' || kind === 'video') sql += ` AND g.kind = '${kind}'`;
  sql += ' ORDER BY g.created_at DESC LIMIT ?3';
  const { results } = await c.env.DB.prepare(sql).bind(user.id, before, limit).all<GenWithAuthor>();
  return c.json({
    items: results.map((g) => serializeGeneration(g, { owner: true })),
    nextCursor: results.length === limit ? results[results.length - 1].created_at : null,
  });
});

gens.get('/:id', async (c) => {
  const viewer = c.get('user');
  const genId = c.req.param('id');
  const row = await c.env.DB.prepare(
    'SELECT g.user_id, g.is_public, g.status, g.runpod_job_id, g.created_at, g.backend, m.endpoint FROM generations g JOIN models m ON m.id = g.model_id WHERE g.id = ?',
  )
    .bind(genId)
    .first<{ user_id: string; is_public: number; status: string; runpod_job_id: string | null; created_at: number; backend: string; endpoint: string }>();
  if (!row) bad('Not found', 404);
  const isOwner = viewer?.id === row.user_id;
  if (!isOwner && !(row.is_public && row.status === 'completed')) bad('Not found', 404);

  // Owner polling an in-flight job that's been running a while: check RunPod directly (webhook fallback).
  if (isOwner && row.backend === 'runpod' && row.runpod_job_id && (row.status === 'queued' || row.status === 'running') && now() - row.created_at > 20_000) {
    try {
      const st = await fetchStatus(c.env, { endpoint: row.endpoint } as ModelRow, row.runpod_job_id);
      await applyStatus(c.env, genId, st);
    } catch (e) {
      console.warn('status poll failed', e);
    }
  }
  return c.json(await loadGen(c.env, genId, viewer?.id ?? null, isOwner));
});

gens.patch('/:id', async (c) => {
  const user = requireUser(c);
  const { isPublic } = await c.req.json<{ isPublic?: boolean }>();
  const res = await c.env.DB.prepare('UPDATE generations SET is_public = ? WHERE id = ? AND user_id = ?')
    .bind(isPublic ? 1 : 0, c.req.param('id'), user.id)
    .run();
  if (!res.meta.changes) bad('Not found', 404);
  return c.json(await loadGen(c.env, c.req.param('id'), user.id, true));
});

gens.post('/:id/cancel', async (c) => {
  const user = requireUser(c);
  const g = await c.env.DB.prepare(
    "SELECT g.id, g.runpod_job_id, g.backend, m.endpoint FROM generations g JOIN models m ON m.id = g.model_id WHERE g.id = ? AND g.user_id = ? AND g.status IN ('queued','running')",
  )
    .bind(c.req.param('id'), user.id)
    .first<{ id: string; runpod_job_id: string | null; backend: string; endpoint: string }>();
  if (!g) bad('Nothing to cancel', 404);
  // ComfyUI jobs: the bridge sees the cancel on its next heartbeat and interrupts ComfyUI.
  if (g.backend === 'runpod' && g.runpod_job_id) await cancelJob(c.env, { endpoint: g.endpoint } as ModelRow, g.runpod_job_id);
  await failGeneration(c.env, g.id, 'Canceled by user', 'canceled');
  return c.json({ ok: true });
});

gens.delete('/:id', async (c) => {
  const user = requireUser(c);
  const g = await c.env.DB.prepare('SELECT id, status, outputs FROM generations WHERE id = ? AND user_id = ?')
    .bind(c.req.param('id'), user.id)
    .first<{ id: string; status: string; outputs: string }>();
  if (!g) bad('Not found', 404);
  if (g.status === 'queued' || g.status === 'running') bad('Cancel the job before deleting it', 409);
  const listed = await c.env.MEDIA.list({ prefix: `gen/${g.id}/` });
  if (listed.objects.length) await c.env.MEDIA.delete(listed.objects.map((o) => o.key));
  await c.env.DB.prepare('DELETE FROM generations WHERE id = ?').bind(g.id).run();
  return c.json({ ok: true });
});

gens.post('/:id/like', async (c) => {
  const user = requireUser(c);
  const genId = c.req.param('id');
  const g = await c.env.DB.prepare("SELECT id FROM generations WHERE id = ? AND is_public = 1 AND status = 'completed'")
    .bind(genId)
    .first();
  if (!g) bad('Not found', 404);
  const ins = await c.env.DB.prepare('INSERT OR IGNORE INTO likes (user_id, generation_id, created_at) VALUES (?,?,?)')
    .bind(user.id, genId, now())
    .run();
  if (ins.meta.changes) await c.env.DB.prepare('UPDATE generations SET like_count = like_count + 1 WHERE id = ?').bind(genId).run();
  return c.json({ liked: true });
});

gens.delete('/:id/like', async (c) => {
  const user = requireUser(c);
  const genId = c.req.param('id');
  const del = await c.env.DB.prepare('DELETE FROM likes WHERE user_id = ? AND generation_id = ?').bind(user.id, genId).run();
  if (del.meta.changes)
    await c.env.DB.prepare('UPDATE generations SET like_count = MAX(0, like_count - 1) WHERE id = ?').bind(genId).run();
  return c.json({ liked: false });
});

export default gens;
