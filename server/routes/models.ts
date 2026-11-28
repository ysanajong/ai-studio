import { Hono } from 'hono';
import type { AppEnv, ModelRow } from '../types';
import { serializeModel } from '../lib/serialize';
import { bad } from '../lib/util';

const models = new Hono<AppEnv>();

models.get('/', async (c) => {
  const kind = c.req.query('kind');
  const q = c.req.query('q')?.trim().toLowerCase();
  let sql = 'SELECT * FROM models WHERE enabled = 1 AND listed = 1';
  const binds: unknown[] = [];
  if (kind === 'image' || kind === 'video') {
    sql += ' AND kind = ?';
    binds.push(kind);
  }
  if (q) {
    sql += ' AND (lower(name) LIKE ? OR lower(author) LIKE ? OR lower(tags) LIKE ?)';
    binds.push(`%${q}%`, `%${q}%`, `%${q}%`);
  }
  sql += c.req.query('sort') === 'popular' ? ' ORDER BY run_count DESC' : ' ORDER BY sort_order, name';
  const { results } = await c.env.DB.prepare(sql).bind(...binds).all<ModelRow>();
  c.header('Cache-Control', 'public, max-age=60');
  return c.json({ items: results.map((m) => serializeModel(m)) });
});

models.get('/:id', async (c) => {
  const m = await c.env.DB.prepare('SELECT * FROM models WHERE id = ? AND enabled = 1').bind(c.req.param('id')).first<ModelRow>();
  if (!m) bad('Model not found', 404);
  return c.json(serializeModel(m));
});

export default models;
