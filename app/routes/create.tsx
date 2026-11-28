import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams, type ShouldRevalidateFunctionArgs } from 'react-router';
import type { Route } from './+types/create';
import { api, uploadImage, type BridgeConnection, type Generation, type Kind, type Model, type Page } from '~/lib/api';
import { getJson, tryJson } from '~/lib/api.server';
import { useMe, useRefresh } from '~/lib/auth';

export const meta: Route.MetaFunction = () => [{ title: 'Create — Atelier' }];

export async function loader({ request, context }: Route.LoaderArgs) {
  const url = new URL(request.url);
  const remixId = url.searchParams.get('remix');
  const [models, custom, jobs, remix, bridges] = await Promise.all([
    getJson<{ items: Model[] }>(context, request, '/api/models'),
    tryJson<Model>(context, request, '/api/models/comfyui-custom'),
    tryJson<Page<Generation>>(context, request, '/api/generations?limit=24'),
    remixId ? tryJson<Generation>(context, request, `/api/generations/${encodeURIComponent(remixId)}`) : null,
    tryJson<{ items: BridgeConnection[] }>(context, request, '/api/bridge/connections'),
  ]);
  return {
    models: models.items,
    customModel: custom,
    jobs: jobs?.items ?? [],
    remix,
    bridges: (bridges?.items ?? []).filter((b) => !b.platform),
  };
}

/** Credit refreshes (revalidate) shouldn't refetch the studio's own data. */
export function shouldRevalidate({ currentUrl, nextUrl, formMethod, defaultShouldRevalidate }: ShouldRevalidateFunctionArgs) {
  if (formMethod) return defaultShouldRevalidate;
  return currentUrl.search !== nextUrl.search;
}

const RATIOS: { label: string; w: number; h: number }[] = [
  { label: '1:1', w: 1, h: 1 },
  { label: '4:5', w: 4, h: 5 },
  { label: '3:2', w: 3, h: 2 },
  { label: '2:3', w: 2, h: 3 },
  { label: '16:9', w: 16, h: 9 },
  { label: '9:16', w: 9, h: 16 },
];

const IDEAS = [
  'A lighthouse made of stained glass at dusk, volumetric light, 35mm film',
  'Isometric cozy ramen shop on a rainy night, neon signs, highly detailed',
  'Portrait of an elderly sailor, Rembrandt lighting, oil painting texture',
  'A paper-craft dragon unfolding over a desk, macro photography',
  'Slow dolly shot through a misty bamboo forest at sunrise',
];

/** Compute width/height for an aspect ratio, keeping roughly the model's default pixel area. */
function dims(model: Model, r: { w: number; h: number }) {
  const area = (model.defaults.width ?? 1024) * (model.defaults.height ?? 1024);
  const maxW = model.limits.maxWidth ?? 1536;
  const maxH = model.limits.maxHeight ?? 1536;
  let w = Math.sqrt((area * r.w) / r.h);
  let h = w * (r.h / r.w);
  const scale = Math.min(1, maxW / w, maxH / h);
  w = Math.round((w * scale) / 32) * 32;
  h = Math.round((h * scale) / 32) * 32;
  return { width: w, height: h };
}

export default function CreateRoute({ loaderData }: Route.ComponentProps) {
  const [sp] = useSearchParams();
  // Remount the studio when arriving with a different ?remix / ?model so initial state re-derives.
  return <Studio key={`${sp.get('remix') ?? ''}|${sp.get('model') ?? ''}`} {...loaderData} presetModel={sp.get('model')} presetPrompt={sp.get('prompt')} />;
}

const CUSTOM_ID = 'comfyui-custom';
const WORKFLOW_HINT = `Paste a workflow exported with ComfyUI → Workflow → Export (API).
Optional placeholders: {{prompt}} {{negative_prompt}} {{seed}} {{steps}} {{cfg}}
{{width}} {{height}} {{batch_size}} {{denoise}} {{frames}} {{fps}} {{input_image}}`;

function Studio({
  models,
  customModel,
  bridges: initialBridges,
  jobs: initialJobs,
  remix,
  presetModel,
  presetPrompt,
}: Route.ComponentProps['loaderData'] & { presetModel: string | null; presetPrompt: string | null }) {
  const me = useMe();
  const refresh = useRefresh();
  const nav = useNavigate();

  const preset = [...models, ...(customModel ? [customModel] : [])].find((m) => m.id === (remix?.modelId ?? presetModel));
  const remixRatio = remix ? RATIOS.find((r) => Math.abs(r.w / r.h - remix.params.width / remix.params.height) < 0.05) : undefined;

  const [kind, setKind] = useState<Kind>(remix?.kind ?? preset?.kind ?? 'image');
  const [modelId, setModelId] = useState(preset?.id ?? '');
  const [prompt, setPrompt] = useState(remix?.prompt ?? presetPrompt ?? '');
  const [negative, setNegative] = useState(remix?.negativePrompt ?? '');
  const [ratio, setRatio] = useState(remixRatio ?? RATIOS[0]);
  const [numImages, setNumImages] = useState(1);
  const [frames, setFrames] = useState<number | null>(remix?.params.frames ?? null);
  const [steps, setSteps] = useState<number | null>(remix?.params.steps ?? null);
  const [guidance, setGuidance] = useState<number | null>(remix?.params.guidance ?? null);
  const [strength, setStrength] = useState(0.6);
  const [seed, setSeed] = useState('');
  const [isPublic, setIsPublic] = useState(true);
  const [advanced, setAdvanced] = useState(false);
  const [input, setInput] = useState<{ key: string; url: string } | null>(null);
  const [uploading, setUploading] = useState(false);
  const [cost, setCost] = useState<number | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [jobs, setJobs] = useState(initialJobs);
  const [bridges, setBridges] = useState(initialBridges);
  const [target, setTarget] = useState<'cloud' | 'mine'>(remix?.onOwnHardware && initialBridges.length ? 'mine' : 'cloud');
  const [workflowText, setWorkflowText] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  const mine = target === 'mine';
  const myBridgeOnline = bridges.some((b) => b.online);
  // Refresh the "is my ComfyUI connected" status while on the My ComfyUI tab.
  useEffect(() => {
    if (!mine || !me) return;
    const iv = setInterval(() => {
      api<{ items: BridgeConnection[] }>('/bridge/connections')
        .then((r) => setBridges(r.items.filter((b) => !b.platform)))
        .catch(() => {});
    }, 15_000);
    return () => clearInterval(iv);
  }, [mine, me]);

  const kindModels = useMemo(() => {
    if (!mine) return models.filter((m) => m.kind === kind);
    const comfy = models.filter((m) => m.kind === kind && m.comfyTasks.length);
    return customModel ? [...comfy, customModel] : comfy;
  }, [models, kind, mine, customModel]);
  const model = kindModels.find((m) => m.id === modelId) ?? kindModels[0];
  const isCustom = model?.id === CUSTOM_ID;
  const runnable = mine ? (model?.comfyTasks ?? []) : (model?.tasks ?? []);
  const parsedWorkflow = useMemo(() => {
    if (!isCustom || !workflowText.trim()) return { value: null, error: '' };
    try {
      return { value: JSON.parse(workflowText) as unknown, error: '' };
    } catch {
      return { value: null, error: 'Workflow is not valid JSON' };
    }
  }, [isCustom, workflowText]);
  const supportsInput = isCustom ? workflowText.includes('{{input_image}}') : runnable.some((t) => t.startsWith('img2'));
  const textTask = isCustom ? 'custom' : runnable.find((t) => t.startsWith('txt2'));
  const task = isCustom ? 'custom' : input && supportsInput ? runnable.find((t) => t.startsWith('img2')) : textTask;

  // Reset per-model knobs when the user switches models (not on first render, which may carry remix values).
  const prevModel = useRef(model?.id);
  useEffect(() => {
    if (prevModel.current === model?.id) return;
    prevModel.current = model?.id;
    setSteps(null);
    setGuidance(null);
    setFrames(null);
    if (!supportsInput) setInput(null);
  }, [model?.id, supportsInput]);

  const params = useMemo(() => {
    if (!model) return {};
    const p: Record<string, number> = { ...dims(model, ratio) };
    p.steps = steps ?? model.defaults.steps;
    p.guidance = guidance ?? model.defaults.guidance;
    if (seed) p.seed = Number(seed);
    if (model.kind === 'image') p.numImages = numImages;
    else p.frames = frames ?? model.defaults.frames;
    if (task === 'img2img') p.strength = strength;
    return p;
  }, [model, ratio, steps, guidance, seed, numImages, frames, task, strength]);

  // Live price estimate (own hardware is always free)
  useEffect(() => {
    if (!model) return;
    if (mine) {
      setCost(0);
      return;
    }
    const t = setTimeout(() => {
      api<{ cost: number }>('/generations/estimate', { method: 'POST', json: { modelId: model.id, params } })
        .then((r) => setCost(r.cost))
        .catch(() => setCost(null));
    }, 150);
    return () => clearTimeout(t);
  }, [model, params, mine]);

  // Poll in-flight jobs
  const activeIds = jobs.filter((j) => j.status === 'queued' || j.status === 'running').map((j) => j.id).join(',');
  useEffect(() => {
    if (!activeIds) return;
    const iv = setInterval(async () => {
      const updated = await Promise.all(activeIds.split(',').map((id) => api<Generation>(`/generations/${id}`).catch(() => null)));
      setJobs((prev) => prev.map((j) => updated.find((u) => u?.id === j.id) ?? j));
      if (updated.some((u) => u && (u.status === 'failed' || u.status === 'canceled'))) refresh(); // refunds
    }, 3000);
    return () => clearInterval(iv);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeIds]);

  const onFile = async (f: File | undefined) => {
    if (!f) return;
    if (!me) return nav('/login?next=/create');
    setUploading(true);
    setError('');
    try {
      setInput(await uploadImage(f));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setUploading(false);
    }
  };

  const generate = async () => {
    if (!me) return nav('/signup?next=/create');
    if (!model || !prompt.trim()) return;
    if (isCustom && !parsedWorkflow.value) return setError(parsedWorkflow.error || 'Paste a ComfyUI workflow first');
    setSubmitting(true);
    setError('');
    try {
      const g = await api<Generation>('/generations', {
        method: 'POST',
        json: {
          modelId: model.id,
          task,
          prompt,
          negativePrompt: negative,
          params,
          isPublic,
          inputKey: task?.startsWith('img2') || (isCustom && supportsInput) ? input?.key : undefined,
          target,
          kind,
          workflow: isCustom ? parsedWorkflow.value : undefined,
        },
      });
      setJobs((prev) => [g, ...prev]);
      refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const cancel = async (id: string) => {
    await api(`/generations/${id}/cancel`, { method: 'POST' }).catch(() => {});
    setJobs((prev) => prev.map((j) => (j.id === id ? { ...j, status: 'canceled' } : j)));
    refresh();
  };

  const insufficient = !mine && !!me && cost !== null && me.credits < cost;
  const bridgeBlocked = mine && !myBridgeOnline;

  return (
    <div className="studio">
      <aside className="studio-panel">
        {me && (
          <>
            <label className="field-label">Run on</label>
            <div className="seg full">
              <button className={!mine ? 'on' : ''} onClick={() => setTarget('cloud')}>Atelier cloud</button>
              <button className={mine ? 'on' : ''} onClick={() => setTarget('mine')}>
                <span className={`dot ${myBridgeOnline ? 'online' : ''}`} /> My ComfyUI
              </button>
            </div>
            {mine && (
              <p className="hint">
                {bridges.length === 0 ? (
                  <>Run jobs free on your own GPU. <Link to="/settings#comfyui">Connect your ComfyUI</Link> first.</>
                ) : myBridgeOnline ? (
                  <>Connected: {bridges.find((b) => b.online)?.info?.device ?? 'your machine'}. Free, runs on your GPU.</>
                ) : (
                  <>Your ComfyUI is offline. Start <code>atelier_bridge.py</code> on your machine. <Link to="/settings#comfyui">Setup</Link></>
                )}
              </p>
            )}
          </>
        )}
        <div className="seg full">
          <button className={kind === 'image' ? 'on' : ''} onClick={() => setKind('image')}>Image</button>
          <button className={kind === 'video' ? 'on' : ''} onClick={() => setKind('video')}>Video</button>
        </div>

        <label className="field-label">Model</label>
        <div className="model-pick">
          {kindModels.map((m) => (
            <button key={m.id} className={m.id === model?.id ? 'on' : ''} onClick={() => setModelId(m.id)}>
              <strong>{m.name}</strong>
              <span>{m.id === CUSTOM_ID ? 'Any ComfyUI graph · free' : `${m.author} · ${mine ? 'free' : `${m.cost} cr`}`}</span>
            </button>
          ))}
        </div>

        <label className="field-label" htmlFor="prompt">
          Prompt
          <button className="link-btn" onClick={() => setPrompt(IDEAS[Math.floor(Math.random() * IDEAS.length)])}>
            Surprise me
          </button>
        </label>
        <textarea
          id="prompt"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder={kind === 'video' ? 'Describe the scene and the motion…' : 'Describe what you want to see…'}
          rows={5}
          maxLength={2000}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) generate();
          }}
        />

        {isCustom && (
          <>
            <label className="field-label" htmlFor="workflow">Workflow (API format)</label>
            <textarea
              id="workflow"
              className="mono"
              rows={8}
              value={workflowText}
              onChange={(e) => setWorkflowText(e.target.value)}
              placeholder={WORKFLOW_HINT}
              spellCheck={false}
            />
            {parsedWorkflow.error && <div className="alert">{parsedWorkflow.error}</div>}
          </>
        )}

        {supportsInput && (
          <>
            <label className="field-label">{kind === 'video' ? 'Start image (optional)' : 'Reference image (optional)'}</label>
            {input ? (
              <div className="input-preview">
                <img src={input.url} alt="" />
                <button className="btn ghost sm" onClick={() => setInput(null)}>Remove</button>
              </div>
            ) : (
              <button
                className="dropzone"
                onClick={() => fileRef.current?.click()}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  onFile(e.dataTransfer.files[0]);
                }}
              >
                {uploading ? 'Uploading…' : 'Drop an image or click to upload'}
              </button>
            )}
            <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(e) => onFile(e.target.files?.[0])} />
            {task === 'img2img' && <Range label="Strength" value={strength} min={0.05} max={1} step={0.05} onChange={setStrength} />}
          </>
        )}

        <label className="field-label">Aspect ratio</label>
        <div className="ratios">
          {RATIOS.map((r) => (
            <button key={r.label} className={r.label === ratio.label ? 'on' : ''} onClick={() => setRatio(r)}>
              <span className="ratio-box" style={{ aspectRatio: `${r.w}/${r.h}` }} />
              {r.label}
            </button>
          ))}
        </div>

        {model?.kind === 'image' ? (
          <>
            <label className="field-label">Images</label>
            <div className="seg full">
              {[1, 2, 3, 4].slice(0, model.limits.maxImages ?? 4).map((n) => (
                <button key={n} className={numImages === n ? 'on' : ''} onClick={() => setNumImages(n)}>{n}</button>
              ))}
            </div>
          </>
        ) : model ? (
          <Range
            label={`Length · ${(((frames ?? model.defaults.frames) - 1) / (model.defaults.fps || 24)).toFixed(1)}s`}
            value={frames ?? model.defaults.frames}
            min={25}
            max={model.limits.maxFrames ?? model.defaults.frames}
            step={8}
            onChange={setFrames}
          />
        ) : null}

        <button className="link-btn adv" onClick={() => setAdvanced((a) => !a)}>
          {advanced ? '− Hide' : '+ Show'} advanced
        </button>
        {advanced && model && (
          <div className="advanced">
            <label className="field-label">Negative prompt</label>
            <textarea rows={2} value={negative} onChange={(e) => setNegative(e.target.value)} placeholder="What to avoid…" />
            <Range label="Steps" value={steps ?? model.defaults.steps} min={1} max={model.limits.maxSteps ?? 50} step={1} onChange={setSteps} />
            {model.id !== 'flux-schnell' && (
              <Range label="Guidance" value={guidance ?? model.defaults.guidance} min={0} max={15} step={0.5} onChange={setGuidance} />
            )}
            <label className="field-label">Seed</label>
            <input value={seed} onChange={(e) => setSeed(e.target.value.replace(/\D/g, ''))} placeholder="Random" />
          </div>
        )}

        <label className="toggle">
          <input type="checkbox" checked={isPublic} onChange={(e) => setIsPublic(e.target.checked)} />
          <span>Share to Explore</span>
        </label>

        {error && <div className="alert">{error}</div>}
        {insufficient && (
          <div className="alert">
            Not enough credits. <Link to="/pricing">Top up</Link>
          </div>
        )}
        <button
          className="btn lg block generate"
          disabled={!prompt.trim() || submitting || !model || insufficient || bridgeBlocked}
          onClick={generate}
        >
          {submitting
            ? 'Submitting…'
            : !me
              ? 'Sign up to generate'
              : mine
                ? 'Generate · free on your GPU'
                : `Generate${cost !== null ? ` · ${cost} credits` : ''}`}
        </button>
        <p className="muted small center">⌘/Ctrl + Enter to generate</p>
      </aside>

      <section className="studio-results">
        {!me ? (
          <div className="empty big">
            <h2>Your creations will appear here</h2>
            <p className="muted">Create a free account to get 50 credits.</p>
            <Link to="/signup?next=/create" className="btn">Sign up free</Link>
          </div>
        ) : jobs.length === 0 ? (
          <div className="empty big">
            <h2>Nothing yet</h2>
            <p className="muted">Write a prompt and hit Generate.</p>
          </div>
        ) : (
          <div className="jobs">
            {jobs.map((j) => (
              <JobRow key={j.id} job={j} onCancel={() => cancel(j.id)} />
            ))}
            <Link to="/library" className="btn ghost block">View full library</Link>
          </div>
        )}
      </section>
    </div>
  );
}

function Range(props: { label: string; value: number; min: number; max: number; step: number; onChange: (v: number) => void }) {
  return (
    <div className="range">
      <div className="field-label">
        {props.label}
        <span className="muted">{props.value}</span>
      </div>
      <input
        type="range"
        min={props.min}
        max={props.max}
        step={props.step}
        value={props.value}
        aria-label={props.label}
        onChange={(e) => props.onChange(Number(e.target.value))}
      />
    </div>
  );
}

function JobRow({ job, onCancel }: { job: Generation; onCancel: () => void }) {
  const pending = job.status === 'queued' || job.status === 'running';
  const n = job.kind === 'image' ? job.params.numImages || 1 : 1;
  const ratio = `${job.params.width} / ${job.params.height}`;
  return (
    <div className="job">
      <div className="job-head">
        <p className="job-prompt">{job.prompt}</p>
        <div className="job-meta">
          <span className="chip">{job.modelName}</span>
          {job.onOwnHardware && <span className="chip">your GPU</span>}
          <span className={`status ${job.status}`}>{job.status}</span>
          {pending ? (
            <button className="link-btn" onClick={onCancel}>Cancel</button>
          ) : (
            <Link className="link-btn" to={`/create?remix=${job.id}`}>Remix</Link>
          )}
        </div>
      </div>
      <div className="job-outputs">
        {pending &&
          Array.from({ length: n }).map((_, i) => (
            <div key={i} className="skeleton" style={{ aspectRatio: ratio }}>
              <span className="spinner" />
              <span className="muted small">
                {job.status === 'queued' ? (job.backend === 'comfyui' ? 'Waiting for ComfyUI…' : 'Waiting for GPU…') : 'Generating…'}
              </span>
            </div>
          ))}
        {job.status === 'completed' &&
          job.outputs.map((o, i) => (
            <Link key={i} to={`/g/${job.id}`} className="job-output" style={{ aspectRatio: `${o.width} / ${o.height}` }}>
              {o.type === 'video' ? <video src={o.url} poster={o.thumbUrl ?? undefined} autoPlay muted loop playsInline /> : <img src={o.url} alt="" />}
            </Link>
          ))}
        {(job.status === 'failed' || job.status === 'canceled') && (
          <div className="job-failed">
            {(job.error || job.status).replace(/\.+$/, '')}.{job.onOwnHardware ? '' : ' Credits refunded.'}
          </div>
        )}
      </div>
    </div>
  );
}
