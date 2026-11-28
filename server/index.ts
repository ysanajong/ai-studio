import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { AppEnv } from './types';
import { optionalAuth, sameOrigin } from './lib/auth';
import { applyStatus, type RunpodStatus } from './lib/runpod';
import { hmacHex, timingSafeEqual } from './lib/util';
import auth from './routes/auth';
import models from './routes/models';
import generations from './routes/generations';
import feed from './routes/feed';
import uploads from './routes/uploads';
import billing from './routes/billing';
import bridge from './routes/bridge';

/**
 * The JSON API, mounted at /api/*, plus media at /media/*.
 * The Worker entry (workers/app.ts) routes those prefixes here. React Router loaders also call
 * this app in-process (app/lib/api.server.ts), so there's one implementation of every rule.
 */
export const api = new Hono<AppEnv>();

const v1 = new Hono<AppEnv>();
v1.use('*', optionalAuth);
v1.use('*', sameOrigin);
v1.get('/', (c) => c.json({ name: 'atelier', ok: true }));
v1.route('/auth', auth);
v1.route('/models', models);
v1.route('/generations', generations);
v1.route('/uploads', uploads);
v1.route('/billing', billing);
v1.route('/bridge', bridge);
v1.route('/', feed);

/** RunPod calls this when a job finishes. The URL carries an HMAC of the generation id. */
v1.post('/webhooks/runpod/:genId', async (c) => {
  const genId = c.req.param('genId');
  const sig = c.req.query('sig') ?? '';
  if (!timingSafeEqual(sig, await hmacHex(c.env.WEBHOOK_SECRET, genId))) return c.json({ error: 'bad signature' }, 401);
  const status = await c.req.json<RunpodStatus>();
  await applyStatus(c.env, genId, status);
  return c.json({ ok: true });
});

api.route('/api', v1);

/** Serve media from R2 with HTTP range support (needed for video seeking) and long-lived caching. */
api.get('/media/*', async (c) => {
  const key = decodeURIComponent(c.req.path.slice('/media/'.length));
  if (!key || key.includes('..')) return c.notFound();
  const obj = await c.env.MEDIA.get(key, { range: c.req.raw.headers, onlyIf: c.req.raw.headers });
  if (!obj) return c.notFound();
  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  headers.set('ETag', obj.httpEtag);
  headers.set('Cache-Control', 'public, max-age=31536000, immutable');
  headers.set('Accept-Ranges', 'bytes');
  headers.set('X-Content-Type-Options', 'nosniff');
  // User uploads are served same-origin: forbid scripts in anything rendered directly (e.g. SVG).
  headers.set('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; media-src 'self'; sandbox");
  if (!('body' in obj)) return new Response(null, { status: 304, headers });
  const range = obj.range as { offset?: number; length?: number } | undefined;
  if (range && c.req.header('Range')) {
    const offset = range.offset ?? 0;
    const length = range.length ?? obj.size - offset;
    headers.set('Content-Range', `bytes ${offset}-${offset + length - 1}/${obj.size}`);
    headers.set('Content-Length', String(length));
    return new Response(obj.body, { status: 206, headers });
  }
  headers.set('Content-Length', String(obj.size));
  return new Response(obj.body, { headers });
});

api.onError((err, c) => {
  if (err instanceof HTTPException) return c.json({ error: err.message }, err.status);
  console.error(err);
  return c.json({ error: 'Internal error' }, 500);
});
api.notFound((c) => c.json({ error: 'Not found' }, 404));

export { reconcile } from './lib/runpod';
