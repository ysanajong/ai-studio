/**
 * Server-only: call the Hono API in-process from React Router loaders/actions.
 * No network hop, no duplicated business logic. Bindings (D1, R2) come from the Worker env.
 */
import { data, type RouterContextProvider } from 'react-router';
import { api } from '../../server';
import { cloudflareContext } from './context';

type Ctx = Readonly<RouterContextProvider>;

export async function callApi(
  ctx: Ctx,
  request: Request,
  path: string,
  init: { method?: string; json?: unknown } = {},
): Promise<Response> {
  const url = new URL(path, request.url);
  const headers = new Headers();
  const cookie = request.headers.get('Cookie');
  if (cookie) headers.set('Cookie', cookie);
  const method = init.method ?? 'GET';
  if (method !== 'GET') headers.set('Origin', url.origin); // trusted server-side call
  let body: string | undefined;
  if (init.json !== undefined) {
    headers.set('Content-Type', 'application/json');
    body = JSON.stringify(init.json);
  }
  const cf = ctx.get(cloudflareContext);
  return api.fetch(new Request(url, { method, headers, body }), cf.env, cf.ctx);
}

/** GET JSON or throw a React Router error response (rendered by the nearest ErrorBoundary). */
export async function getJson<T>(ctx: Ctx, request: Request, path: string): Promise<T> {
  const res = await callApi(ctx, request, path);
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw data(body.error ?? 'Something went wrong', { status: res.status });
  }
  return res.json() as Promise<T>;
}

/** GET JSON, returning null on any non-2xx (e.g. 401 for anonymous viewers). */
export async function tryJson<T>(ctx: Ctx, request: Request, path: string): Promise<T | null> {
  const res = await callApi(ctx, request, path);
  return res.ok ? ((await res.json()) as T) : null;
}
