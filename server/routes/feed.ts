import { Hono } from 'hono';
import type { AppEnv } from '../types';
import { GEN_SELECT, serializeGeneration, type GenWithAuthor } from '../lib/serialize';
import { bad, clamp, mediaUrl } from '../lib/util';

const feed = new Hono<AppEnv>();

/**
 * Public explore feed.
 *   sort=new  -> cursor = created_at of last item
 *   sort=top  -> cursor = offset (likes change too often for keyset pagination)
 *   kind=image|video, model=<id>, q=<prompt search>, user=<username>
 */
feed.get('/feed', async (c) => {
  const viewer = c.get('user');
  const limit = clamp(c.req.query('limit'), 1, 60, 30);
  const sort = c.req.query('sort') === 'top' ? 'top' : 'new';
  const cursor = c.req.query('cursor');
  const where: string[] = ["g.is_public = 1", "g.status = 'completed'"];
  const binds: unknown[] = [viewer?.id ?? ''];
  const add = (cond: string, v: unknown) => {
    binds.push(v);
    where.push(cond.replace('?', `?${binds.length}`));
  };

  const kind = c.req.query('kind');
  if (kind === 'image' || kind === 'video') add('g.kind = ?', kind);
  const model = c.req.query('model');
  if (model) add('g.model_id = ?', model);
  const q = c.req.query('q')?.trim();
  if (q) add('g.prompt LIKE ?', `%${q}%`);
  const user = c.req.query('user');
  if (user) add('u.username = ?', user.toLowerCase());
  if (sort === 'top') {
    const days = clamp(c.req.query('days'), 1, 3650, 30);
    add('g.created_at > ?', Date.now() - days * 86_400_000);
  }
  if (sort === 'new' && cursor) add('g.created_at < ?', Number(cursor));

  const order = sort === 'top' ? 'g.like_count DESC, g.created_at DESC' : 'g.created_at DESC';
  const offset = sort === 'top' ? Number(cursor) || 0 : 0;
  binds.push(limit, offset);
  const sql = `${GEN_SELECT} WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ?${binds.length - 1} OFFSET ?${binds.length}`;
  const { results } = await c.env.DB.prepare(sql).bind(...binds).all<GenWithAuthor>();

  const items = results.map((g) => serializeGeneration(g));
  let nextCursor: string | null = null;
  if (results.length === limit) nextCursor = sort === 'top' ? String(offset + limit) : String(results[results.length - 1].created_at);
  if (!viewer) c.header('Cache-Control', 'public, max-age=15');
  return c.json({ items, nextCursor });
});

feed.get('/users/:username', async (c) => {
  const u = await c.env.DB.prepare(
    `SELECT u.id, u.username, u.display_name, u.bio, u.avatar_key, u.created_at,
       (SELECT COUNT(*) FROM generations g WHERE g.user_id = u.id AND g.is_public = 1 AND g.status = 'completed') AS works,
       (SELECT COALESCE(SUM(like_count),0) FROM generations g WHERE g.user_id = u.id AND g.is_public = 1) AS likes
     FROM users u WHERE u.username = ?`,
  )
    .bind(c.req.param('username').toLowerCase())
    .first<Record<string, any>>();
  if (!u) bad('User not found', 404);
  return c.json({
    username: u.username,
    displayName: u.display_name ?? u.username,
    bio: u.bio,
    avatarUrl: mediaUrl(u.avatar_key),
    createdAt: u.created_at,
    stats: { works: u.works, likes: u.likes },
  });
});

export default feed;
