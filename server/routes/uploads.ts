import { Hono } from 'hono';
import type { AppEnv } from '../types';
import { requireUser } from '../lib/auth';
import { bad, id, mediaUrl } from '../lib/util';

const uploads = new Hono<AppEnv>();

const MAX_BYTES = 10 * 1024 * 1024;
const TYPES: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };

/** Upload a source image (for img2img / img2vid / avatars). Body: multipart form field "file". */
uploads.post('/', async (c) => {
  const user = requireUser(c);
  const form = await c.req.formData();
  const file = form.get('file') as unknown;
  if (!(file instanceof File)) bad('Missing file');
  const ext = TYPES[file.type];
  if (!ext) bad('Only PNG, JPEG or WebP images are allowed');
  if (file.size > MAX_BYTES) bad('File too large (max 10MB)', 413);

  const key = `uploads/${user.id}/${id()}.${ext}`;
  await c.env.MEDIA.put(key, file.stream(), { httpMetadata: { contentType: file.type } });
  return c.json({ key, url: mediaUrl(key) }, 201);
});

export default uploads;
