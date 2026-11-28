import { Hono } from 'hono';
import type { AppEnv } from '../types';
import { clearSession, hashPassword, issueToken, requireUser, setSession, verifyPassword } from '../lib/auth';
import { grantCredits } from '../lib/credits';
import { bad, id, mediaUrl, now } from '../lib/util';

const auth = new Hono<AppEnv>();

const USERNAME_RE = /^[a-z0-9_]{3,24}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

auth.post('/signup', async (c) => {
  const body = await c.req.json<{ email?: string; username?: string; password?: string }>();
  const email = body.email?.trim().toLowerCase() ?? '';
  const username = body.username?.trim().toLowerCase() ?? '';
  const password = body.password ?? '';
  if (!EMAIL_RE.test(email)) bad('Invalid email');
  if (!USERNAME_RE.test(username)) bad('Username must be 3-24 chars: a-z, 0-9, _');
  if (password.length < 8) bad('Password must be at least 8 characters');

  const exists = await c.env.DB.prepare('SELECT email, username FROM users WHERE email = ? OR username = ?')
    .bind(email, username)
    .first<{ email: string; username: string }>();
  if (exists) bad(exists.email === email ? 'Email already registered' : 'Username taken', 409);

  const userId = id('u_');
  await c.env.DB.prepare(
    'INSERT INTO users (id,email,username,password_hash,display_name,credits,created_at) VALUES (?,?,?,?,?,0,?)',
  )
    .bind(userId, email, username, await hashPassword(password), username, now())
    .run();
  await grantCredits(c.env, userId, Number(c.env.SIGNUP_CREDITS || 0), 'signup', `signup:${userId}`);

  const token = await issueToken(c.env.JWT_SECRET, { id: userId, username, isAdmin: false });
  setSession(c, token);
  // The token is also returned for programmatic API clients (Authorization: Bearer).
  return c.json({ token });
});

auth.post('/login', async (c) => {
  const { login, password } = await c.req.json<{ login?: string; password?: string }>();
  const ident = login?.trim().toLowerCase() ?? '';
  const user = await c.env.DB.prepare(
    'SELECT id, username, password_hash, is_admin FROM users WHERE email = ? OR username = ?',
  )
    .bind(ident, ident)
    .first<{ id: string; username: string; password_hash: string; is_admin: number }>();
  if (!user || !(await verifyPassword(password ?? '', user.password_hash))) bad('Invalid credentials', 401);
  const token = await issueToken(c.env.JWT_SECRET, { id: user.id, username: user.username, isAdmin: !!user.is_admin });
  setSession(c, token);
  return c.json({ token });
});

auth.post('/logout', (c) => {
  clearSession(c);
  return c.json({ ok: true });
});

auth.get('/me', async (c) => {
  const u = requireUser(c);
  const row = await c.env.DB.prepare(
    'SELECT id, email, username, display_name, bio, avatar_key, credits, is_admin, created_at FROM users WHERE id = ?',
  )
    .bind(u.id)
    .first<Record<string, any>>();
  if (!row) bad('User not found', 401);
  return c.json({
    id: row.id,
    email: row.email,
    username: row.username,
    displayName: row.display_name,
    bio: row.bio,
    avatarUrl: mediaUrl(row.avatar_key),
    credits: row.credits,
    isAdmin: !!row.is_admin,
    createdAt: row.created_at,
  });
});

auth.patch('/me', async (c) => {
  const u = requireUser(c);
  const body = await c.req.json<{ displayName?: string; bio?: string; avatarKey?: string }>();
  const displayName = body.displayName?.trim().slice(0, 48);
  const bio = body.bio?.trim().slice(0, 280);
  let avatarKey = body.avatarKey;
  if (avatarKey !== undefined && avatarKey !== null && !avatarKey.startsWith(`uploads/${u.id}/`)) bad('Invalid avatar');
  await c.env.DB.prepare(
    'UPDATE users SET display_name = COALESCE(?, display_name), bio = COALESCE(?, bio), avatar_key = COALESCE(?, avatar_key) WHERE id = ?',
  )
    .bind(displayName ?? null, bio ?? null, avatarKey ?? null, u.id)
    .run();
  return c.json({ ok: true });
});

auth.get('/me/ledger', async (c) => {
  const u = requireUser(c);
  const { results } = await c.env.DB.prepare(
    'SELECT amount, reason, ref, created_at AS createdAt FROM credit_ledger WHERE user_id = ? ORDER BY created_at DESC LIMIT 100',
  )
    .bind(u.id)
    .all();
  return c.json({ items: results });
});

export default auth;
