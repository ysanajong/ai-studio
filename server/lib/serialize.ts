import type { GenerationRow, ModelRow, OutputItem } from '../types';
import { json, mediaUrl } from './util';
import { WORKFLOWS } from '../comfy/workflows';

export function serializeModel(m: ModelRow) {
  return {
    id: m.id,
    name: m.name,
    author: m.author,
    kind: m.kind,
    tasks: json<string[]>(m.tasks, []),
    description: m.description,
    license: m.license,
    hfRepo: m.hf_repo,
    tags: json<string[]>(m.tags, []),
    cost: m.cost,
    defaults: json<Record<string, number>>(m.default_params, {}),
    limits: json<Record<string, number>>(m.limits, {}),
    coverUrl: mediaUrl(m.cover_key),
    runCount: m.run_count,
    backend: m.backend,
    /** Tasks this model can run through ComfyUI (built-in templates), e.g. on the user's own machine. */
    comfyTasks: m.id === 'comfyui-custom' ? ['custom'] : Object.keys(WORKFLOWS[m.id] ?? {}),
  };
}

export type GenWithAuthor = GenerationRow & {
  username?: string;
  display_name?: string | null;
  avatar_key?: string | null;
  model_name?: string;
  liked?: number;
};

export function serializeGeneration(g: GenWithAuthor, opts: { owner?: boolean } = {}) {
  const outputs = json<OutputItem[]>(g.outputs, []).map((o) => ({
    type: o.type,
    width: o.width,
    height: o.height,
    url: mediaUrl(o.key)!,
    thumbUrl: mediaUrl(o.thumbKey ?? (o.type === 'image' ? o.key : null)),
  }));
  return {
    id: g.id,
    modelId: g.model_id,
    modelName: g.model_name,
    kind: g.kind,
    task: g.task,
    status: g.status,
    prompt: g.prompt,
    negativePrompt: g.negative_prompt,
    params: json<Record<string, unknown>>(g.params, {}),
    inputUrl: mediaUrl(g.input_key),
    outputs,
    cost: opts.owner ? g.cost : undefined,
    error: opts.owner ? g.error : undefined,
    isPublic: !!g.is_public,
    backend: g.backend,
    onOwnHardware: !!g.bridge_user_id,
    likeCount: g.like_count,
    liked: !!g.liked,
    createdAt: g.created_at,
    completedAt: g.completed_at,
    author: g.username
      ? { username: g.username, displayName: g.display_name ?? g.username, avatarUrl: mediaUrl(g.avatar_key) }
      : undefined,
  };
}

/** SELECT fragment joining author + model name + "liked by viewer" flag. Bind viewer id as ?1. */
export const GEN_SELECT = `
  SELECT g.*, u.username, u.display_name, u.avatar_key, m.name AS model_name,
         EXISTS(SELECT 1 FROM likes l WHERE l.generation_id = g.id AND l.user_id = ?1) AS liked
  FROM generations g
  JOIN users u ON u.id = g.user_id
  JOIN models m ON m.id = g.model_id`;
