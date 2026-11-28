/** Browser-side API client. Same origin, so the HttpOnly session cookie is sent automatically. */
export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export async function api<T>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const headers = new Headers(init.headers);
  let body = init.body;
  if (init.json !== undefined) {
    headers.set('Content-Type', 'application/json');
    body = JSON.stringify(init.json);
  }
  const res = await fetch(`/api${path}`, { ...init, headers, body, credentials: 'same-origin' });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, (data as { error?: string }).error || res.statusText);
  return data as T;
}

export async function uploadImage(file: File): Promise<{ key: string; url: string }> {
  const fd = new FormData();
  fd.append('file', file);
  return api('/uploads', { method: 'POST', body: fd });
}

// ---------------------------------------------------------------- types
export type Kind = 'image' | 'video';

export interface Model {
  id: string;
  name: string;
  author: string;
  kind: Kind;
  tasks: string[];
  description: string;
  license: string;
  hfRepo: string | null;
  tags: string[];
  cost: number;
  defaults: Record<string, number>;
  limits: Record<string, number>;
  coverUrl: string | null;
  runCount: number;
  backend: 'runpod' | 'comfyui';
  /** Tasks runnable through ComfyUI (e.g. on the user's own machine). */
  comfyTasks: string[];
}

export interface BridgeConnection {
  id: string;
  name: string;
  platform: boolean;
  online: boolean;
  lastSeenAt: number | null;
  createdAt: number;
  info: { comfyui?: string; device?: string; vram_gb?: number; bridge?: string } | null;
}

export interface Output {
  type: Kind;
  url: string;
  thumbUrl: string | null;
  width?: number;
  height?: number;
}

export interface Generation {
  id: string;
  modelId: string;
  modelName?: string;
  kind: Kind;
  task: string;
  status: 'queued' | 'running' | 'completed' | 'failed' | 'canceled';
  prompt: string;
  negativePrompt: string;
  params: Record<string, number>;
  inputUrl: string | null;
  outputs: Output[];
  cost?: number;
  error?: string | null;
  isPublic: boolean;
  backend: 'runpod' | 'comfyui';
  onOwnHardware: boolean;
  likeCount: number;
  liked: boolean;
  createdAt: number;
  completedAt: number | null;
  author?: { username: string; displayName: string; avatarUrl: string | null };
}

export interface Me {
  id: string;
  email: string;
  username: string;
  displayName: string | null;
  bio: string | null;
  avatarUrl: string | null;
  credits: number;
  isAdmin: boolean;
}

export interface Profile {
  username: string;
  displayName: string;
  bio: string | null;
  avatarUrl: string | null;
  createdAt: number;
  stats: { works: number; likes: number };
}

export interface Page<T> {
  items: T[];
  nextCursor: string | number | null;
}

export interface Pack {
  id: string;
  name: string;
  credits: number;
  priceCents: number;
  popular?: boolean;
}

export function timeAgo(ts: number): string {
  const s = Math.floor((Date.now() - ts) / 1000);
  if (s < 60) return 'just now';
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  if (d < 30) return `${d}d ago`;
  return new Date(ts).toLocaleDateString('en-US');
}
