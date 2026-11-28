import { HTTPException } from 'hono/http-exception';

export const now = () => Date.now();

export function id(prefix = ''): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let s = '';
  for (const b of bytes) s += b.toString(36).padStart(2, '0');
  return prefix + s.slice(0, 22);
}

type ErrStatus = 400 | 401 | 402 | 403 | 404 | 409 | 413 | 429 | 500 | 502 | 503;

export function bad(message: string, status: ErrStatus = 400): never {
  throw new HTTPException(status, { message });
}

export function json<T>(s: string | null | undefined, fallback: T): T {
  if (!s) return fallback;
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
}

export function clamp(n: unknown, min: number, max: number, fallback: number): number {
  if (n === undefined || n === null || n === '') return fallback;
  const v = typeof n === 'number' ? n : Number(n);
  if (!Number.isFinite(v)) return fallback;
  return Math.min(max, Math.max(min, v));
}

/** Round to nearest multiple (diffusion models need dims divisible by 16/32). */
export function snap(n: number, multiple: number): number {
  return Math.max(multiple, Math.round(n / multiple) * multiple);
}

const enc = new TextEncoder();

export async function hmacHex(secret: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(data));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

/** Same-origin media path; the Worker serves R2 objects under /media/*. */
export function mediaUrl(key: string | null | undefined): string | null {
  return key ? `/media/${key}` : null;
}

/** Absolute URL on the public origin (for webhooks, Stripe redirects, og:image, the GPU worker). */
export function absUrl(appUrl: string, path: string): string {
  return `${appUrl.replace(/\/$/, '')}${path}`;
}
