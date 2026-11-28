export interface Env {
  DB: D1Database;
  MEDIA: R2Bucket;
  APP_URL: string;
  SIGNUP_CREDITS: string;
  MAX_ACTIVE_JOBS: string;
  JWT_SECRET: string;
  WEBHOOK_SECRET: string;
  RUNPOD_API_KEY: string;
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  [key: `RUNPOD_ENDPOINT_${string}`]: string | undefined;
}

export interface AuthUser {
  id: string;
  username: string;
  isAdmin: boolean;
}

export type AppEnv = { Bindings: Env; Variables: { user: AuthUser | null } };

export interface ModelRow {
  id: string;
  name: string;
  author: string;
  kind: 'image' | 'video';
  tasks: string;
  description: string;
  license: string;
  hf_repo: string | null;
  tags: string;
  endpoint: string;
  cost: number;
  default_params: string;
  limits: string;
  cover_key: string | null;
  run_count: number;
  enabled: number;
  sort_order: number;
  created_at: number;
  backend: 'runpod' | 'comfyui';
  listed: number;
}

export interface GenerationRow {
  id: string;
  user_id: string;
  model_id: string;
  kind: 'image' | 'video';
  task: string;
  status: 'queued' | 'running' | 'completed' | 'failed' | 'canceled';
  prompt: string;
  negative_prompt: string;
  params: string;
  input_key: string | null;
  outputs: string;
  runpod_job_id: string | null;
  cost: number;
  refunded: number;
  error: string | null;
  is_public: number;
  like_count: number;
  created_at: number;
  started_at: number | null;
  completed_at: number | null;
  backend: 'runpod' | 'comfyui';
  bridge_user_id: string | null;
  bridge_id: string | null;
  job_payload: string | null;
  heartbeat_at: number | null;
}

export interface OutputItem {
  key: string;
  type: 'image' | 'video';
  width?: number;
  height?: number;
  thumbKey?: string;
}
