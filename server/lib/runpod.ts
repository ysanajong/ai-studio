import type { Env, GenerationRow, ModelRow, OutputItem } from '../types';
import { refundGeneration } from './credits';
import { absUrl, hmacHex, json, now } from './util';

const RUNPOD_API = 'https://api.runpod.ai/v2';

export interface RunpodStatus {
  id: string;
  status: 'IN_QUEUE' | 'IN_PROGRESS' | 'COMPLETED' | 'FAILED' | 'CANCELLED' | 'TIMED_OUT';
  output?: { outputs?: OutputItem[]; error?: string } | null;
  error?: string;
}

function endpointFor(env: Env, model: Pick<ModelRow, 'endpoint'>): string {
  const ep = env[`RUNPOD_ENDPOINT_${model.endpoint.toUpperCase()}`];
  if (!ep || ep === 'REPLACE_ME') throw new Error(`No RunPod endpoint configured for "${model.endpoint}"`);
  return ep;
}

async function rp(env: Env, path: string, init?: RequestInit): Promise<Response> {
  return fetch(`${RUNPOD_API}/${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${env.RUNPOD_API_KEY}`, 'Content-Type': 'application/json', ...init?.headers },
  });
}

export async function webhookUrl(env: Env, genId: string): Promise<string> {
  const sig = await hmacHex(env.WEBHOOK_SECRET, genId);
  return absUrl(env.APP_URL, `/api/webhooks/runpod/${genId}?sig=${sig}`);
}

/**
 * Local-dev mode (RUNPOD_API_KEY=mock): render a placeholder SVG into R2 and complete instantly,
 * so the full product loop works without a GPU.
 */
async function mockJob(env: Env, gen: GenerationRow): Promise<string> {
  const p = json<Record<string, number>>(gen.params, {});
  const n = gen.kind === 'image' ? p.numImages || 1 : 1;
  const outputs: OutputItem[] = [];
  for (let i = 0; i < n; i++) {
    const hue = (p.seed + i * 47) % 360;
    const esc = gen.prompt.slice(0, 80).replace(/[<&>"]/g, '');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${p.width}" height="${p.height}" viewBox="0 0 ${p.width} ${p.height}">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue},70%,55%)"/><stop offset="1" stop-color="hsl(${(hue + 120) % 360},70%,25%)"/></linearGradient></defs>
<rect width="100%" height="100%" fill="url(#g)"/><text x="50%" y="50%" fill="#fff" font-family="sans-serif" font-size="${Math.round(p.width / 28)}" text-anchor="middle">${esc}</text>
<text x="50%" y="58%" fill="#fffa" font-family="monospace" font-size="${Math.round(p.width / 48)}" text-anchor="middle">mock · ${gen.model_id} · seed ${p.seed}</text></svg>`;
    const key = `gen/${gen.id}/${i}.svg`;
    await env.MEDIA.put(key, svg, { httpMetadata: { contentType: 'image/svg+xml' } });
    outputs.push({ key, type: 'image', width: p.width, height: p.height });
  }
  await applyStatus(env, gen.id, { id: `mock-${gen.id}`, status: 'COMPLETED', output: { outputs } });
  return `mock-${gen.id}`;
}

/** Submit a generation to the RunPod serverless queue. */
export async function submitJob(env: Env, gen: GenerationRow, model: ModelRow): Promise<string> {
  if (env.RUNPOD_API_KEY === 'mock') return mockJob(env, gen);
  const params = json<Record<string, unknown>>(gen.params, {});
  const input = {
    generation_id: gen.id,
    model: model.id,
    task: gen.task,
    prompt: gen.prompt,
    negative_prompt: gen.negative_prompt,
    params,
    input_image_url: gen.input_key ? absUrl(env.APP_URL, `/media/${gen.input_key}`) : null,
    // The GPU worker uploads results to R2 under this prefix and returns the keys.
    output_prefix: `gen/${gen.id}/`,
  };
  const res = await rp(env, `${endpointFor(env, model)}/run`, {
    method: 'POST',
    body: JSON.stringify({
      input,
      webhook: await webhookUrl(env, gen.id),
      policy: { executionTimeout: model.kind === 'video' ? 900_000 : 180_000, ttl: 3_600_000 },
    }),
  });
  if (!res.ok) throw new Error(`RunPod submit failed: ${res.status} ${await res.text()}`);
  const body = (await res.json()) as { id: string };
  return body.id;
}

export async function fetchStatus(env: Env, model: ModelRow, jobId: string): Promise<RunpodStatus> {
  if (jobId.startsWith('mock-')) return { id: jobId, status: 'IN_PROGRESS' };
  const res = await rp(env, `${endpointFor(env, model)}/status/${jobId}`);
  if (!res.ok) throw new Error(`RunPod status failed: ${res.status}`);
  return res.json();
}

export async function cancelJob(env: Env, model: ModelRow, jobId: string): Promise<void> {
  if (jobId.startsWith('mock-')) return;
  try {
    await rp(env, `${endpointFor(env, model)}/cancel/${jobId}`, { method: 'POST' });
  } catch (e) {
    console.warn('cancel failed', e);
  }
}

/**
 * Apply a RunPod status update to a generation. Idempotent: terminal generations are never modified,
 * so webhook retries, polling and cron reconciliation can all call this safely.
 */
export async function applyStatus(env: Env, genId: string, st: RunpodStatus): Promise<void> {
  const t = now();
  if (st.status === 'IN_PROGRESS') {
    await env.DB.prepare(
      "UPDATE generations SET status='running', started_at=COALESCE(started_at, ?) WHERE id=? AND status IN ('queued','running')",
    )
      .bind(t, genId)
      .run();
    return;
  }
  if (st.status === 'IN_QUEUE') return;

  const workerError = st.output?.error;
  if (st.status === 'COMPLETED' && !workerError) {
    const prefix = `gen/${genId}/`;
    // Only accept keys inside this generation's prefix - the worker can't point at arbitrary objects.
    const outputs = (st.output?.outputs ?? []).filter(
      (o) => typeof o.key === 'string' && o.key.startsWith(prefix) && (!o.thumbKey || o.thumbKey.startsWith(prefix)),
    );
    if (outputs.length) {
      const res = await env.DB.prepare(
        "UPDATE generations SET status='completed', outputs=?, completed_at=?, error=NULL WHERE id=? AND status IN ('queued','running')",
      )
        .bind(JSON.stringify(outputs), t, genId)
        .run();
      if (res.meta.changes) {
        await env.DB.prepare(
          'UPDATE models SET run_count = run_count + 1 WHERE id = (SELECT model_id FROM generations WHERE id = ?)',
        )
          .bind(genId)
          .run();
      }
      return;
    }
  }
  const error = workerError || st.error || (st.status === 'COMPLETED' ? 'Worker returned no outputs' : st.status);
  await failGeneration(env, genId, String(error).slice(0, 500));
}

export async function failGeneration(env: Env, genId: string, error: string, status: 'failed' | 'canceled' = 'failed') {
  const res = await env.DB.prepare(
    "UPDATE generations SET status=?, error=?, completed_at=? WHERE id=? AND status IN ('queued','running')",
  )
    .bind(status, error, now(), genId)
    .run();
  if (res.meta.changes) await refundGeneration(env, genId);
}

/** Cron: poll RunPod for jobs whose webhook may have been lost, and time out zombies. */
export async function reconcile(env: Env): Promise<void> {
  const staleBefore = now() - 60_000;
  const { results } = await env.DB.prepare(
    `SELECT g.*, m.endpoint AS m_endpoint, m.kind AS m_kind FROM generations g JOIN models m ON m.id = g.model_id
     WHERE g.backend = 'runpod' AND g.status IN ('queued','running') AND g.created_at < ? ORDER BY g.created_at LIMIT 50`,
  )
    .bind(staleBefore)
    .all<GenerationRow & { m_endpoint: string; m_kind: string }>();

  for (const g of results) {
    const maxAge = g.m_kind === 'video' ? 45 * 60_000 : 15 * 60_000;
    try {
      if (!g.runpod_job_id) {
        await failGeneration(env, g.id, 'Job was never submitted');
        continue;
      }
      const st = await fetchStatus(env, { endpoint: g.m_endpoint } as ModelRow, g.runpod_job_id);
      await applyStatus(env, g.id, st);
      if ((st.status === 'IN_QUEUE' || st.status === 'IN_PROGRESS') && now() - g.created_at > maxAge) {
        await cancelJob(env, { endpoint: g.m_endpoint } as ModelRow, g.runpod_job_id);
        await failGeneration(env, g.id, 'Timed out');
      }
    } catch (e) {
      console.error('reconcile', g.id, e);
    }
  }

  await expireStaleBridgeJobs(env);
}

/**
 * Fail (and refund) ComfyUI jobs whose bridge died (no heartbeat for 3 min) or that no bridge
 * picked up within 20 min. Runs from the cron when enabled, and lazily per user on request
 * (see routes/generations.ts), so it stays correct even with the cron turned off.
 */
export async function expireStaleBridgeJobs(env: Env, userId?: string): Promise<void> {
  const t = now();
  const { results: stale } = await env.DB.prepare(
    `SELECT id, status FROM generations WHERE backend = 'comfyui' AND (?3 IS NULL OR user_id = ?3) AND (
       (status = 'running' AND heartbeat_at < ?1) OR (status = 'queued' AND created_at < ?2)) LIMIT 100`,
  )
    .bind(t - 3 * 60_000, t - 20 * 60_000, userId ?? null)
    .all<{ id: string; status: string }>();
  for (const g of stale) {
    await failGeneration(
      env,
      g.id,
      g.status === 'running' ? 'ComfyUI bridge stopped responding' : 'No ComfyUI bridge picked up this job',
    );
  }
}
