import { sign, verify } from 'hono/jwt';
import type { Context, MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { AppEnv, AuthUser } from '../types';
import { bad, timingSafeEqual } from './util';

const ITERATIONS = 100_000; // workerd's PBKDF2 maximum
const enc = new TextEncoder();
const b64 = (buf: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function derive(password: string, salt: Uint8Array<ArrayBuffer>, iterations: number): Promise<ArrayBuffer> {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  return crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256);
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await derive(password, salt, ITERATIONS);
  return `pbkdf2$${ITERATIONS}$${b64(salt)}$${b64(hash)}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, iter, salt, hash] = stored.split('$');
  if (scheme !== 'pbkdf2' || !salt || !hash) return false;
  const computed = await derive(password, unb64(salt), Number(iter));
  return timingSafeEqual(b64(computed), hash);
}

export async function issueToken(secret: string, user: AuthUser): Promise<string> {
  const exp = Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 30;
  return sign({ sub: user.id, u: user.username, adm: user.isAdmin ? 1 : 0, exp }, secret, 'HS256');
}

export const SESSION_COOKIE = 'atelier_session';
const SESSION_MAX_AGE = 60 * 60 * 24 * 30;

/** Browser sessions use an HttpOnly cookie so SSR loaders know who is viewing. */
export function setSession(c: Context<AppEnv>, token: string) {
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    secure: new URL(c.req.url).protocol === 'https:',
    sameSite: 'Lax',
    path: '/',
    maxAge: SESSION_MAX_AGE,
  });
}

export function clearSession(c: Context<AppEnv>) {
  deleteCookie(c, SESSION_COOKIE, { path: '/' });
}

/**
 * Populates c.var.user from the session cookie, or from `Authorization: Bearer <token>` for
 * programmatic API clients. Never rejects.
 */
export const optionalAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  c.set('user', null);
  const header = c.req.header('Authorization');
  const token = header?.startsWith('Bearer ') ? header.slice(7) : getCookie(c, SESSION_COOKIE);
  if (token) {
    try {
      const p = await verify(token, c.env.JWT_SECRET, 'HS256');
      c.set('user', { id: String(p.sub), username: String(p.u), isAdmin: p.adm === 1 });
    } catch {
      /* invalid/expired token -> anonymous */
    }
  }
  await next();
};

/**
 * CSRF guard: a state-changing request that carries the session cookie must come from our own
 * origin. Bearer-token requests aren't sent automatically by browsers, so they're exempt.
 */
export const sameOrigin: MiddlewareHandler<AppEnv> = async (c, next) => {
  const m = c.req.method;
  if (m !== 'GET' && m !== 'HEAD' && m !== 'OPTIONS' && !c.req.header('Authorization') && getCookie(c, SESSION_COOKIE)) {
    const origin = c.req.header('Origin');
    if (origin !== new URL(c.req.url).origin) bad('Cross-site request blocked', 403);
  }
  await next();
};

export function requireUser(c: { get: (k: 'user') => AuthUser | null }): AuthUser {
  const u = c.get('user');
  if (!u) bad('Authentication required', 401);
  return u;
}
