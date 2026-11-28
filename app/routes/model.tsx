import { Link } from 'react-router';
import type { Route } from './+types/model';
import Grid from '~/components/Grid';
import type { Generation, Model, Page } from '~/lib/api';
import { getJson } from '~/lib/api.server';

export async function loader({ request, context, params }: Route.LoaderArgs) {
  const apiPath = `/feed?sort=top&days=3650&model=${encodeURIComponent(params.id)}`;
  const [model, feed] = await Promise.all([
    getJson<Model>(context, request, `/api/models/${encodeURIComponent(params.id)}`),
    getJson<Page<Generation>>(context, request, `/api${apiPath}`),
  ]);
  return { model, feed, apiPath };
}

export const meta: Route.MetaFunction = ({ loaderData: data }) =>
  data
    ? [
        { title: `${data.model.name} by ${data.model.author} — Atelier` },
        { name: 'description', content: data.model.description },
        { property: 'og:title', content: `${data.model.name} — Atelier` },
        { property: 'og:description', content: data.model.description },
      ]
    : [{ title: 'Model not found — Atelier' }];

export default function ModelDetail({ loaderData: { model: m, feed, apiPath } }: Route.ComponentProps) {
  return (
    <div className="page">
      <div className="model-hero">
        <div>
          <div className="muted small">
            <Link to="/models">Models</Link> / {m.author}
          </div>
          <h1>{m.name}</h1>
          <p className="lead">{m.description}</p>
          <div className="chips">
            {m.tags.map((t) => (
              <span key={t} className="chip">#{t}</span>
            ))}
          </div>
        </div>
        <aside className="panel model-facts">
          <dl>
            <dt>Type</dt>
            <dd>{m.kind}</dd>
            <dt>Tasks</dt>
            <dd>{m.tasks.join(', ')}</dd>
            <dt>Cost</dt>
            <dd>{m.cost} credits / {m.kind === 'video' ? 'clip' : 'image'}</dd>
            <dt>Default size</dt>
            <dd>{m.defaults.width}×{m.defaults.height}</dd>
            <dt>License</dt>
            <dd>{m.license}</dd>
            {m.hfRepo && (
              <>
                <dt>Weights</dt>
                <dd>
                  <a href={`https://huggingface.co/${m.hfRepo}`} target="_blank" rel="noreferrer">{m.hfRepo}</a>
                </dd>
              </>
            )}
            <dt>Runs</dt>
            <dd>{m.runCount.toLocaleString('en-US')}</dd>
          </dl>
          <Link to={`/create?model=${m.id}`} className="btn block">Try {m.name}</Link>
        </aside>
      </div>
      <h2 className="section-title">Made with {m.name}</h2>
      <Grid key={apiPath} initial={feed} apiPath={apiPath} empty="No public creations with this model yet." />
    </div>
  );
}
