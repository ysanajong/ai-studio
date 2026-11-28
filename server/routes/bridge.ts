/**
 * ComfyUI bridge API.
 *
 * A bridge agent (public/atelier_bridge.txt, saved as atelier_bridge.py) runs next to a ComfyUI instance and *pulls* work over
 * outbound HTTPS, so ComfyUI never needs to be exposed to the internet (no port forwarding/tunnel).
 *
 *   User-facing (session auth):   GET/POST/DELETE /api/bridge/connections
 *   Agent-facing (bridge token):  POST /api/bridge/claim             long-poll for the next job
 *                                 POST /api/bridge/jobs/:id/heartbeat  -> { canceled }
 *                                 PUT  /api/bridge/jobs/:id/files/:name  raw upload of one output file
 *                                 POST /api/bridge/jobs/:id/complete | /fail
 *                                 POST /api/bridge/jobs/:id/release   hand an unfinished job back (bridge shutting down)
 */
import { Hono, type Context } from 'hono';
import type { AppEnv, Env, GenerationRow, OutputItem } from '../types';
import { requireUser } from '../lib/auth';
import { applyStatus, failGeneration } from '../lib/runpod';
import { bad, id, json, now } from '../lib/util';

export const BRIDGE_ONLINE_MS = 90_000;
const CLAIM_WAIT_MS = 25_000;
const MAX_FILE_BYTES = 95 * 1024 * 1024; // stay under the Workers request body limit
const FILE_TYPES: Record<string, { mime: string; type: 'image' | 'video' }> = {
  png: { mime: 'image/png', type: 'image' },
  jpg: { mime: 'image/jpeg', type: 'image' },
  jpeg: { mime: 'image/jpeg', type: 'image' },
  webp: { mime: 'image/webp', type: 'image' },
  gif: { mime: 'image/gif', type: 'image' },
  mp4: { mime: 'video/mp4', type: 'video' },
  webm: { mime: 'video/webm', type: 'video' },
  mov: { mime: 'video/quicktime', type: 'video' },
};

interface BridgeRow {
  id: string;
  user_id: string | null;
  name: string;
  info: string | null;
  last_seen_at: number | null;
  created_at: number;
}

async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function newToken(): string {
  const b = crypto.getRandomValues(new Uint8Array(32));
  return 'atb_' + btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Is there an online bridge serving this pool? userId=null means the platform pool. */
export async function bridgeOnline(env: Env, userId: string | null): Promise<boolean> {
  const row = await env.DB.prepare('SELECT 1 FROM bridges WHERE user_id IS ? AND last_seen_at > ? LIMIT 1')
    .bind(userId, now() - BRIDGE_ONLINE_MS)
    .first();
  return !!row;
}

function serializeBridge(b: BridgeRow) {
  return {
    id: b.id,
    name: b.name,
    platform: b.user_id === null,
    info: json<Record<string, unknown> | null>(b.info, null),
    lastSeenAt: b.last_seen_at,
    online: !!b.last_seen_at && b.last_seen_at > now() - BRIDGE_ONLINE_MS,
    createdAt: b.created_at,
  };
}

const bridge = new Hono<AppEnv & { Variables: { bridge: BridgeRow } }>();

// ---------------------------------------------------------------- connection management (user session)
bridge.get('/connections', async (c) => {
  const user = requireUser(c);
  const sql = user.isAdmin
    ? 'SELECT * FROM bridges WHERE user_id = ? OR user_id IS NULL ORDER BY created_at DESC'
    : 'SELECT * FROM bridges WHERE user_id = ? ORDER BY created_at DESC';
  const { results } = await c.env.DB.prepare(sql).bind(user.id).all<BridgeRow>();
  return c.json({ items: results.map(serializeBridge) });
});

bridge.post('/connections', async (c) => {
  const user = requireUser(c);
  const body = await c.req.json<{ name?: string; platform?: boolean }>().catch(() => ({}) as { name?: string; platform?: boolean });
  const name = body.name?.trim().slice(0, 48) || 'My ComfyUI';
  if (body.platform && !user.isAdmin) bad('Only admins can create platform pool bridges', 403);
  const count = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM bridges WHERE user_id = ?').bind(user.id).first<{ n: number }>();
  if (!body.platform && (count?.n ?? 0) >= 5) bad('You can have at most 5 connections', 409);
  const token = newToken();
  const bridgeId = id('br_');
  await c.env.DB.prepare('INSERT INTO bridges (id,user_id,name,token_hash,created_at) VALUES (?,?,?,?,?)')
    .bind(bridgeId, body.platform ? null : user.id, name, await sha256Hex(token), now())
    .run();
  // The token is shown exactly once; only its hash is stored.
  return c.json({ id: bridgeId, name, token }, 201);
});

bridge.delete('/connections/:id', async (c) => {
  const user = requireUser(c);
  const res = await c.env.DB.prepare(
    user.isAdmin ? 'DELETE FROM bridges WHERE id = ? AND (user_id = ? OR user_id IS NULL)' : 'DELETE FROM bridges WHERE id = ? AND user_id = ?',
  )
    .bind(c.req.param('id'), user.id)
    .run();
  if (!res.meta.changes) bad('Not found', 404);
  return c.json({ ok: true });
});

// ---------------------------------------------------------------- agent endpoints (bridge token)
const agent = new Hono<AppEnv & { Variables: { bridge: BridgeRow } }>();

const bridgeAuth = async (c: Context<AppEnv & { Variables: { bridge: BridgeRow } }>, next: () => Promise<void>) => {
  const h = c.req.header('Authorization') ?? '';
  const token = h.startsWith('Bearer atb_') ? h.slice(7) : null;
  if (!token) bad('Bridge token required', 401);
  const row = await c.env.DB.prepare('SELECT id,user_id,name,info,last_seen_at,created_at FROM bridges WHERE token_hash = ?')
    .bind(await sha256Hex(token))
    .first<BridgeRow>();
  if (!row) bad('Invalid or revoked bridge token', 401);
  c.set('bridge', row);
  await next();
};
// Scoped to agent paths only: a sub-app's use('*') would otherwise also guard /connections.
agent.use('/claim', bridgeAuth);
agent.use('/jobs/*', bridgeAuth);

async function touch(env: Env, bridgeId: string, info?: unknown) {
  if (info !== undefined) {
    await env.DB.prepare('UPDATE bridges SET last_seen_at = ?, info = ? WHERE id = ?')
      .bind(now(), JSON.stringify(info).slice(0, 2000), bridgeId)
      .run();
  } else {
    await env.DB.prepare('UPDATE bridges SET last_seen_at = ? WHERE id = ?').bind(now(), bridgeId).run();
  }
}

/** Atomically claim the oldest queued job for this bridge's pool. */
async function claimOne(env: Env, b: BridgeRow) {
  const t = now();
  return env.DB.prepare(
    `UPDATE generations SET status = 'running', bridge_id = ?1, started_at = ?2, heartbeat_at = ?2
     WHERE id = (SELECT id FROM generations WHERE backend = 'comfyui' AND status = 'queued' AND bridge_user_id IS ?3
                 ORDER BY created_at LIMIT 1)
       AND status = 'queued'
     RETURNING id, job_payload, model_id, task, kind, params`,
  )
    .bind(b.id, t, b.user_id)
    .first<Pick<GenerationRow, 'id' | 'model_id' | 'task' | 'kind' | 'params'> & { job_payload: string }>();
}

/**
 * Long-poll: wait up to ~25s for a job. Waiting costs no CPU time on Workers, and an idle bridge
 * makes only ~150 requests/hour.
 */
agent.post('/claim', async (c) => {
  const b = c.get('bridge');
  const body = await c.req.json<{ info?: unknown; wait?: boolean }>().catch(() => ({}) as { info?: unknown; wait?: boolean });
  await touch(c.env, b.id, body.info);
  const deadline = Date.now() + (body.wait === false ? 0 : CLAIM_WAIT_MS);
  for (;;) {
    const job = await claimOne(c.env, b);
    if (job) {
      const payload = json<Record<string, unknown>>(job.job_payload, {});
      return c.json({ job: { id: job.id, model: job.model_id, task: job.task, kind: job.kind, params: json(job.params, {}), ...payload } });
    }
    if (Date.now() >= deadline) break;
    await new Promise((r) => setTimeout(r, 1500));
  }
  await touch(c.env, b.id);
  return c.body(null, 204);
});

async function ownedJob(c: Context<AppEnv & { Variables: { bridge: BridgeRow } }>) {
  const g = await c.env.DB.prepare('SELECT id, status, params FROM generations WHERE id = ? AND bridge_id = ?')
    .bind(c.req.param('id'), c.get('bridge').id)
    .first<{ id: string; status: string; params: string }>();
  if (!g) bad('Job not found for this bridge', 404);
  return g;
}

agent.post('/jobs/:id/heartbeat', async (c) => {
  const g = await ownedJob(c);
  await touch(c.env, c.get('bridge').id);
  if (g.status === 'running') {
    await c.env.DB.prepare('UPDATE generations SET heartbeat_at = ? WHERE id = ?').bind(now(), g.id).run();
  }
  return c.json({ canceled: g.status !== 'running' });
});

agent.put('/jobs/:id/files/:name', async (c) => {
  const g = await ownedJob(c);
  if (g.status !== 'running') bad('Job is no longer running', 409);
  const name = c.req.param('name');
  const m = name.match(/^([a-z0-9_-]{1,64})\.([a-z0-9]{2,5})$/i);
  const ft = m && FILE_TYPES[m[2].toLowerCase()];
  if (!m || !ft) bad('Unsupported file name or type');
  const len = Number(c.req.header('Content-Length') ?? 0);
  if (!len || len > MAX_FILE_BYTES) bad('File missing or too large (max 95MB)', 413);
  const listed = await c.env.MEDIA.list({ prefix: `gen/${g.id}/`, limit: 50 });
  if (listed.objects.length >= 32) bad('Too many output files', 413);
  const key = `gen/${g.id}/${name.toLowerCase()}`;
  await c.env.MEDIA.put(key, c.req.raw.body, { httpMetadata: { contentType: ft.mime } });
  return c.json({ key, type: ft.type });
});

agent.post('/jobs/:id/complete', async (c) => {
  const g = await ownedJob(c);
  const { outputs } = await c.req.json<{ outputs: OutputItem[] }>();
  const p = json<Record<string, number>>(g.params, {});
  const prefix = `gen/${g.id}/`;
  const verified: OutputItem[] = [];
  for (const o of (outputs ?? []).slice(0, 32)) {
    // Only reference files that were actually uploaded for this job.
    if (typeof o?.key !== 'string' || !o.key.startsWith(prefix) || !(await c.env.MEDIA.head(o.key))) continue;
    if (o.thumbKey && (!o.thumbKey.startsWith(prefix) || !(await c.env.MEDIA.head(o.thumbKey)))) delete o.thumbKey;
    verified.push({
      key: o.key,
      type: o.type === 'video' ? 'video' : 'image',
      width: Number(o.width) || p.width,
      height: Number(o.height) || p.height,
      thumbKey: o.thumbKey,
    });
  }
  await touch(c.env, c.get('bridge').id);
  await applyStatus(c.env, g.id, {
    id: g.id,
    status: verified.length ? 'COMPLETED' : 'FAILED',
    output: verified.length ? { outputs: verified } : { error: 'Workflow produced no saved outputs (add a Save Image / Save Video node)' },
  });
  return c.json({ ok: true, outputs: verified.length });
});

/** Return a job to the queue (e.g. the bridge is shutting down) so another bridge or a restart picks it up. */
agent.post('/jobs/:id/release', async (c) => {
  const g = await ownedJob(c);
  const res = await c.env.DB.prepare(
    "UPDATE generations SET status = 'queued', bridge_id = NULL, started_at = NULL, heartbeat_at = NULL WHERE id = ? AND status = 'running'",
  )
    .bind(g.id)
    .run();
  // Drop any partial uploads from the abandoned attempt.
  const partial = await c.env.MEDIA.list({ prefix: `gen/${g.id}/` });
  if (partial.objects.length) await c.env.MEDIA.delete(partial.objects.map((o) => o.key));
  return c.json({ released: !!res.meta.changes });
});

agent.post('/jobs/:id/fail', async (c) => {
  const g = await ownedJob(c);
  const { error } = await c.req.json<{ error?: string }>().catch(() => ({ error: undefined }));
  await failGeneration(c.env, g.id, `ComfyUI: ${String(error ?? 'unknown error').slice(0, 480)}`);
  return c.json({ ok: true });
});

bridge.route('/', agent);

export default bridge;
