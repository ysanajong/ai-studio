/**
 * ComfyUI workflow helpers.
 *
 * Workflows are ComfyUI "API format" graphs: { "<node id>": { "class_type": "...", "inputs": {...} } }.
 * Templates and user workflows may contain placeholders such as "{{prompt}}" or "{{seed}}".
 * A string that is *exactly* one placeholder is replaced with the typed value (number stays a number).
 * Placeholders inside longer strings are interpolated as text. Replacement is single-pass, so a user
 * prompt containing "{{seed}}" is never expanded.
 */
export type ApiWorkflow = Record<string, { class_type: string; inputs: Record<string, unknown>; _meta?: unknown }>;

const WHOLE = /^\{\{\s*([a-z_]+)\s*\}\}$/;
const ANY = /\{\{\s*([a-z_]+)\s*\}\}/g;

/** Placeholders the bridge resolves itself (it must first upload the input image to ComfyUI). */
const BRIDGE_SIDE = new Set(['input_image']);

export function fillWorkflow(wf: ApiWorkflow, vars: Record<string, string | number>): ApiWorkflow {
  const sub = (v: unknown): unknown => {
    if (typeof v === 'string') {
      const whole = v.match(WHOLE);
      if (whole) {
        const name = whole[1];
        return name in vars && !BRIDGE_SIDE.has(name) ? vars[name] : v;
      }
      return v.replace(ANY, (m, name: string) => (name in vars && !BRIDGE_SIDE.has(name) ? String(vars[name]) : m));
    }
    if (Array.isArray(v)) return v.map(sub);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, sub(x)]));
    return v;
  };
  return sub(wf) as ApiWorkflow;
}

/** Validate a user-supplied workflow. Returns an error message, or null when it looks like a valid API-format graph. */
export function validateApiWorkflow(raw: unknown): string | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'Workflow must be a JSON object';
  const obj = raw as Record<string, unknown>;
  if (Array.isArray(obj.nodes) && Array.isArray(obj.links)) {
    return 'This is the UI format. In ComfyUI use Workflow → Export (API) and paste that instead.';
  }
  const nodes = Object.values(obj);
  if (!nodes.length) return 'Workflow is empty';
  if (nodes.length > 500) return 'Workflow has too many nodes (max 500)';
  for (const n of nodes) {
    if (!n || typeof n !== 'object' || typeof (n as { class_type?: unknown }).class_type !== 'string') {
      return 'Every node needs a "class_type" (use Export (API) in ComfyUI)';
    }
    if (typeof (n as { inputs?: unknown }).inputs !== 'object') return 'Every node needs an "inputs" object';
  }
  return null;
}

/** Whether a workflow needs an input image (contains the {{input_image}} placeholder). */
export function needsInputImage(wf: ApiWorkflow): boolean {
  return JSON.stringify(wf).includes('{{input_image}}');
}
